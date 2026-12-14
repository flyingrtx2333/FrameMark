"""Optional OpenCL 1.2 backend for the Windows Cycles worker. No Python packages
outside Blender are required. The CPU path remains available on driver failure.
"""
import ctypes as ct
from contextlib import ExitStack, contextmanager
from pathlib import Path
import sys
import weakref

import numpy as np

Ptr, UInt, Size, Flags = ct.c_void_p, ct.c_uint, ct.c_size_t, ct.c_uint64


def checked(code):
    if code:
        raise OSError('OpenCL status %d' % code)


def driver():
    if sys.platform == 'win32':
        # LOAD_LIBRARY_SEARCH_SYSTEM32. Never look in the job directory for a DLL.
        cl = ct.WinDLL('OpenCL.dll', winmode=0x800)
    else:
        # Also exercise the portable shader on Metal development hosts.
        cl = ct.CDLL('/System/Library/Frameworks/OpenCL.framework/OpenCL')
    for name, signature in {
        'clGetPlatformIDs': (UInt, Ptr, Ptr),
        'clGetDeviceIDs': (Ptr, Flags, UInt, Ptr, Ptr),
        'clGetDeviceInfo': (Ptr, UInt, Size, Ptr, Ptr),
        'clFinish': (Ptr,),
        'clCreateContext': (Ptr, UInt, Ptr, Ptr, Ptr, Ptr),
        'clCreateCommandQueue': (Ptr, Ptr, Flags, Ptr),
        'clCreateProgramWithSource': (Ptr, UInt, Ptr, Ptr, Ptr),
        'clBuildProgram': (Ptr, UInt, Ptr, ct.c_char_p, Ptr, Ptr),
        'clCreateKernel': (Ptr, ct.c_char_p, Ptr),
        'clCreateBuffer': (Ptr, Flags, Size, Ptr, Ptr),
        'clSetKernelArg': (Ptr, UInt, Size, Ptr),
        'clEnqueueNDRangeKernel': (Ptr, Ptr, UInt, Ptr, Ptr, Ptr, UInt, Ptr, Ptr),
        'clEnqueueWriteBuffer': (Ptr, Ptr, UInt, Size, Size, Ptr, UInt, Ptr, Ptr),
        'clEnqueueReadBuffer': (Ptr, Ptr, UInt, Size, Size, Ptr, UInt, Ptr, Ptr),
    }.items():
        fn = getattr(cl, name)
        fn.argtypes = signature
        fn.restype = Ptr if name.startswith('clCreate') else ct.c_int
    return cl


def gpu_device(cl):
    count = UInt()
    checked(cl.clGetPlatformIDs(0, None, ct.byref(count)))
    platforms = (Ptr*count.value)()
    checked(cl.clGetPlatformIDs(count, platforms, None))
    for platform in platforms:
        device, vendor = Ptr(), UInt()
        if cl.clGetDeviceIDs(platform, 4, 1, ct.byref(device), None):  # CL_DEVICE_TYPE_GPU
            continue
        checked(cl.clGetDeviceInfo(device, 0x1001, ct.sizeof(vendor), ct.byref(vendor), None))
        if sys.platform != 'win32' or vendor.value == 0x10de:  # The Windows worker uses OptiX.
            return device
    raise OSError('No compatible OpenCL GPU')


class Program:
    @contextmanager
    def build(self, source, options=b'-cl-std=CL1.2'):
        self.pending = []
        self.cl = cl = driver()
        device = gpu_device(cl)
        with ExitStack() as resources:
            def create(kind, *args):
                error = ct.c_int()
                obj = Ptr(getattr(cl, 'clCreate'+kind)(*args, ct.byref(error)))
                checked(error.value)
                if not obj:
                    raise OSError('Cannot create OpenCL '+kind)
                resource = {'Buffer': 'MemObject', 'ProgramWithSource': 'Program'}.get(kind, kind)
                release = getattr(cl, 'clRelease'+resource)
                resources.callback(release, obj)
                return obj

            ctx = create('Context', None, 1, ct.byref(device), None, None)
            self.queue = create('CommandQueue', ctx, device, 0)
            program = create('ProgramWithSource', ctx, 1, ct.byref(ct.c_char_p(source)), None)
            checked(cl.clBuildProgram(program, 1, ct.byref(device), options, None, None))
            yield create, ctx, program
            weakref.finalize(self, resources.pop_all().close)

    def transfer(self, buf, data, read=False, offset=0, wait=False):
        # The queue is in order. Retain all host storage, including temporary
        # contiguous strips, until a blocking read drains the strip.
        self.pending.append(data)
        fn = self.cl.clEnqueueReadBuffer if read else self.cl.clEnqueueWriteBuffer
        checked(fn(self.queue, buf, int(wait), offset, data.nbytes, data.ctypes.data, 0, None, None))
        if wait:
            self.pending.clear()

    def dispatch(self, fn, shape, tile, args):
        for index, arg in enumerate(args):
            checked(self.cl.clSetKernelArg(fn, index, ct.sizeof(arg), ct.byref(arg)))
        dims = len(shape)
        grid = (Size*dims)(*((a+b-1)//b*b for a, b in zip(shape, tile)))
        checked(self.cl.clEnqueueNDRangeKernel(
            self.queue, fn, dims, None, grid, (Size*dims)(*tile), 0, None, None))


class OpenCL(Program):
    def __init__(self, size, source, weights):
        self.width, self.height = size
        # Two planar guides, two float4 scratch buffers, one in-place RGBA
        # result. Larger frames run in strips while Cycles retains the scene.
        self.rows = min(self.height, (512*1024*1024)//(176*self.width))
        capacity = self.width*self.rows
        with self.build(source) as (create, ctx, program):
            self.gather = create('Kernel', program, b'gatherLight')
            self.resolve = create('Kernel', program, b'resolveLight')
            self.current, self.other = [create('Buffer', ctx, 1, capacity*64, None) for _ in range(2)]
            self.delta, self.detail, self.rgba = [create('Buffer', ctx, 1, capacity*16, None) for _ in range(3)]
            self.weights = create('Buffer', ctx, 4 | 32, weights.nbytes, weights.ctypes.data)
            self.counts = create('Buffer', ctx, 1, 256*4, None)
        self.resident = self.following = self.first = None

    def upload(self, frame, old, future, first):
        # The successor includes its sample counts in the same upload.
        # Stage can then exchange the two buffers without another transfer.
        successor = (future and isinstance(old.base, np.ndarray) and old.base.shape == frame.shape
                     and old.base.ctypes.data == old.ctypes.data and old.base.flags.c_contiguous)
        if self.following and self.following() is frame and self.resident() is old:
            self.current, self.other = self.other, self.current
        else:
            if not self.resident or self.resident() is not frame:
                self.transfer(self.current, frame)
            if old is not frame:
                self.transfer(self.other, old.base if successor else old[:15])
        self.resident = weakref.ref(frame)
        self.following = weakref.ref(old.base) if successor else None
        if first is not None and (not self.first or self.first() is not first):
            self.transfer(self.rgba, first)

    def __call__(self, frame, old, samples, future=False, first=None):
        try:
            return self.run(frame, old, samples, future, first)
        finally:
            if self.pending:
                # On dispatch failure the driver may still own host pointers.
                self.cl.clFinish(self.queue)
                self.pending.clear()
                self.resident = self.following = self.first = None

    def run(self, frame, old, samples, future, first):
        w, h = self.width, self.height
        mode = 2 if old is None else int(future)
        if old is None:
            if first is None:
                return None
            old = frame
        if (frame.shape != (16, h, w) or old.shape[0] < 15 or old.shape[1:] != (h, w)
                or (first is not None and first.shape != (h, w, 4))
                or any(a.dtype != np.float32 or not a.flags.c_contiguous
                       for a in (frame, old, first) if a is not None)):
            return None
        halo = 0
        if self.rows < h:
            # Include both the 9x9 support and the bilinear tap reached by
            # vertical motion. Leave extreme moves to the full-frame CPU path.
            halo = 1 if mode == 0 else 5
            if mode != 2:
                dy = np.abs(frame[5 if future else 7])
                halo += int(np.ceil(np.max(dy, where=dy<h, initial=0.)))
            if self.rows-2*halo < 32:
                return None
        hits = np.zeros(256, dtype=np.uint32)
        self.transfer(self.counts, hits)
        pixels = np.empty((h, w, 4), dtype=np.float32)
        step = self.rows-2*halo
        for start in range(0, h, step):
            end = min(h, start+step)
            lo, hi = max(0, start-halo), min(h, end+halo)
            if halo:
                self.transfer(self.current, np.ascontiguousarray(frame[:, lo:hi]))
                if mode != 2:
                    self.transfer(self.other, np.ascontiguousarray(old[:15, lo:hi]))
                if first is not None:
                    self.transfer(self.rgba, first[lo:hi])
            else:
                self.upload(frame, old, future, first)
            rows = hi-lo
            size = (UInt*9)(w, rows, w*rows, samples, mode, mode == 1 and first is not None, lo, start-lo, end-lo)
            # The prior and output share one buffer. Gather consumes its own
            # pixel before reusing it for the bounded spatial residual.
            self.dispatch(self.gather, (w*rows,), (128,), [
                self.current, self.other, self.delta, self.detail, size, self.rgba, self.rgba, self.counts])
            if mode != 0:
                self.dispatch(self.resolve, (w, rows), (16, 16), [
                    self.current, self.delta, self.detail, size, self.weights, self.rgba])
            self.transfer(self.rgba, pixels[start:end], read=True, offset=(start-lo)*w*16, wait=end < h)
        self.transfer(self.counts, hits, read=True, wait=True)
        self.first = weakref.ref(pixels)
        return pixels, round(int(hits.sum())/(w*h), 4)


class LinearOpenCL(Program):
    """Run revision 2 on the render node, with bounded strip storage."""
    def __init__(self, size, guided=False):
        self.width, self.height = size
        rows = min(104, self.height)
        capacity = self.width*rows
        lobes = 1 if guided else 4
        self.stride = 11+3*lobes
        ray_bytes, match_bytes = self.stride*4, (4+3*lobes)*4
        # Current image, statistics, two matches and their means, plus one
        # neighbour window. Keep the same memory limit for either layout.
        current_bytes = ray_bytes+12+64+2*(match_bytes+12)
        self.other_rows = min(self.height, (256*1024**2-current_bytes*capacity)//(ray_bytes*self.width))
        if self.other_rows < rows:
            raise OSError('HDR strip exceeds memory budget')
        source = Path(__file__).with_name('linear.cl').read_bytes()
        options = b'-cl-std=CL1.2 -cl-fp32-correctly-rounded-divide-sqrt'
        if guided:
            options += b' -DGUIDED=1'
        with self.build(source, options) as (create, ctx, program):
            def buffer(length):
                return create('Buffer', ctx, 1, length, None)

            self.moments, self.box, self.confidence, self.reproject, self.resolve = [
                create('Kernel', program, k) for k in (b'moments', b'box', b'confidence', b'reproject', b'resolve')]
            self.rays, self.image = buffer(capacity*ray_bytes), buffer(capacity*12)
            self.stats, self.scratch = buffer(capacity*32), buffer(capacity*32)
            self.matches = [buffer(capacity*match_bytes) for _ in range(2)]
            self.means = [buffer(capacity*12) for _ in range(2)]
            self.other = buffer(self.width*self.other_rows*ray_bytes)
            self.counts = buffer(512*4)

    def blur(self, data, rows, channels, radius):
        for vertical, lines, length, src, dst in (
                (1, self.width, rows, data, self.scratch),
                (0, rows, self.width, self.scratch, data)):
            self.dispatch(self.box, (lines*channels,), (64,),
                          [src, dst, UInt(lines), UInt(length), UInt(channels), UInt(vertical), UInt(radius)])

    def __call__(self, current, neighbours):
        w, h = self.width, self.height
        ray, spatial = current
        if (ray.shape != (h, w, self.stride) or spatial.shape != (h, w, 3) or len(neighbours) != 2
                or any(n is not None and n.shape != ray.shape for n in neighbours)
                or any(a.dtype != np.float32 or not a.flags.c_contiguous
                       for a in (*current, *neighbours) if a is not None)):
            return None
        sides = sum(1 << i for i, n in enumerate(neighbours) if n is not None)
        if not sides:
            return spatial.copy(), [0., 0.]
        hits = np.zeros(512, dtype=np.uint32)
        result = np.empty_like(spatial)
        try:
            self.transfer(self.counts, hits)
            for start in range(0, h, 96):
                end = min(h, start+96)
                lo, hi = max(0, start-4), min(h, end+4)
                count = w*(hi-lo)
                self.transfer(self.rays, ray[lo:hi])
                self.transfer(self.image, spatial[lo:hi])
                self.dispatch(self.moments, (count,), (128,), [self.rays, self.stats, UInt(count)])
                self.blur(self.stats, hi-lo, 8, 2)
                self.dispatch(self.confidence, (count,), (128,), [self.rays, self.image, self.stats, UInt(count)])
                for side, other in enumerate(neighbours):
                    if other is None:
                        continue
                    # Include the bilinear tap beyond the furthest vertical flow.
                    dy = np.abs(ray[lo:hi, :, 5+2*side])
                    halo = 1+int(np.ceil(np.max(dy, where=dy<h, initial=0.)))
                    a, b = max(0, lo-halo), min(h, hi+halo)
                    if b-a > self.other_rows:
                        return None
                    self.transfer(self.other, other[a:b])
                    self.dispatch(self.reproject, (count,), (128,), [
                        self.rays, self.other, self.stats, self.matches[side], self.means[side],
                        UInt(w), UInt(lo), UInt(a), UInt(b), UInt(side), UInt(count)])
                    self.blur(self.means[side], hi-lo, 3, 3)
                first = w*(start-lo)
                self.dispatch(self.resolve, (w*(end-start),), (128,), [
                    self.rays, self.image, self.stats, *self.matches, *self.means, self.counts,
                    UInt(sides), UInt(first), UInt(w*(end-lo))])
                self.transfer(self.image, result[start:end], read=True, offset=first*12)
            self.transfer(self.counts, hits, read=True, wait=True)
        finally:
            if self.pending:
                self.cl.clFinish(self.queue)
                self.pending.clear()
        return result, [int(side.sum())/(w*h) for side in hits.reshape(2, 256)]
