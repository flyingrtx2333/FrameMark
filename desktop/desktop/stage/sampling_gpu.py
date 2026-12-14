"""RTX sampling and variance reprojection on the render worker's OpenCL device."""
from contextlib import contextmanager
import ctypes as ct
from pathlib import Path
import threading
import time

import numpy as np

from reconstruct_gpu import Program, UInt, checked, gpu_device
from variance import planes


def layout(names):
    indices = {k: i for i, k in enumerate(names)}
    guides = [indices[k+'.'+c] for k in ('Combined', 'GlossDir', 'GlossInd', 'GlossCol') for c in 'RGB']
    guides += [indices['Depth.Z']]
    guides += [indices[k+'.'+c] for k, components in (
        ('Normal', 'XYZ'), ('Vector', 'XYZW'), ('Denoising Albedo', 'RGB')) for c in components]
    guides += [indices['Debug Sample Count.X']]
    for key in ('CryptoObject', 'CryptoMaterial'):
        ranks = [indices.get(f'{key}{rank:02d}.'+c, -1) for rank in range(2) for c in 'rgba']
        if min(ranks) < 0 <= max(ranks):
            raise ValueError('遮罩通道不完整')
        guides.extend(ranks)
    roles = []
    for key in names:
        name, channel = key.rsplit('.', 1)
        if name in ('DiffDir', 'DiffInd', 'GlossDir', 'GlossInd', 'TransDir', 'TransInd'):
            roles.append(indices[name[:-3]+'Col.'+channel])
        elif name in ('DiffCol', 'GlossCol', 'TransCol', 'Combined', 'Emit', 'Env', 'VolumeDir',
                      'VolumeInd', 'Mist', 'Denoising Albedo', 'Denoising Normal', 'Denoising Depth'):
            roles.append(-2)
        else:
            roles.append(-1)
    return np.asarray(guides+roles, dtype=np.int32)


class Accumulator(Program):
    def __init__(self, size, required, revision=1):
        start = time.monotonic()
        self.width, self.height = w, h = size
        self.resolve = revision >= 2
        self.guard_shadows = revision >= 3
        self.lock = threading.Lock()
        self.index = None
        self.guide = np.empty(((h+1)//2, (w+1)//2, 12), dtype=np.float32)
        self.capacity = 64*1024**2
        self.resident_limit = min(640*1024**2, h*(w*88+2)*4)
        # Keep transfer pages separate from Windows file-backed mappings.
        # A mapped page fault during DMA can stall the whole command queue.
        self.staging = np.empty(self.capacity//4, dtype=np.int32)
        with self.build(Path(__file__).with_name('sampling.cl').read_bytes()) as (create, ctx, program):
            label = ct.create_string_buffer(256)
            checked(self.cl.clGetDeviceInfo(gpu_device(self.cl), 0x102b, len(label), label, None))
            self.device = label.value.decode()
            if not required or self.device != required:
                raise OSError('OpenCL 采样设备不匹配: '+self.device)
            if self.resolve:
                self.support = create('Kernel', program, b'reflectionSupport')
                self.enhanced = create('Kernel', program, b'reflectionResolve')
            self.accumulate, self.structure, self.reflect = [
                create('Kernel', program, key) for key in (b'accumulate', b'structure', b'reflectFilter')]
            try:
                self.left = create('Buffer', ctx, 1, self.resident_limit, None)
            except OSError:
                self.resident_limit = self.capacity
                self.left = create('Buffer', ctx, 1, self.capacity, None)
            self.right = create('Buffer', ctx, 1, self.capacity, None)
            self.indices = create('Buffer', ctx, 4, 4096, None)
            self.counts = create('Buffer', ctx, 1, 257*4, None)
            self.moments, self.signal = [create('Buffer', ctx, 1, 16*w*h, None) for _ in range(2)]
            self.previous, self.next = [create('Buffer', ctx, 1, self.guide.nbytes, None) for _ in range(2)]
        self.setup = round(time.monotonic()-start, 3)

    @contextmanager
    def commands(self):
        # Path sampling overlaps preparation of the previous frame. Share
        # scratch space but never interleave kernel arguments or host buffers.
        with self.lock:
            try:
                yield
            finally:
                if self.pending:
                    self.cl.clFinish(self.queue)
                    self.pending.clear()

    def restore(self, index, path):
        with np.load(path, allow_pickle=False) as saved:
            self.guide[:] = saved['guide']
        with self.commands():
            self.transfer(self.previous, self.guide, wait=True)
            self.index = index

    def begin(self, index, adjacent):
        self.history = adjacent and self.index == index-1
        self.frame = index
        self.seconds = 0.
        self.transferred = 0

    def download(self, dest, offset):
        block = self.staging[:dest.size].reshape(dest.shape)
        self.transfer(self.left, block, read=True, offset=offset, wait=True)
        dest[:] = block
        self.transferred += dest.nbytes

    def finish(self, target):
        if not self.resident:
            return
        started = time.monotonic()
        with planes(target, (self.width, self.height), True, packed=True) as (a, names), self.commands():
            if names != self.names:
                raise ValueError('累积通道不匹配')
            rows = self.capacity//a.strides[0]
            for y in range(0, self.height, rows):
                self.download(a[y:y+rows], y*a.strides[0])
        self.seconds += time.monotonic()-started

    def integrate(self, target, source, size, rect, samples, cap, pilot=None):
        started = time.monotonic()
        x, y, x1, y1 = rect
        bw, bh = x1-x, y1-y
        w, h = size
        with planes(target, size, True, packed=True) as (a, names), \
                planes(source, (bw, bh), packed=True) as (b, other), self.commands():
            if names != other:
                raise ValueError('补算光照分层不匹配')
            if pilot is not None:
                self.names = names
                self.resident = a.nbytes <= self.resident_limit
            elif names != self.names:
                raise ValueError('累积通道不匹配')
            self.transfer(self.indices, layout(names))
            counters = np.zeros(257, dtype=np.uint32)
            self.transfer(self.counts, counters)
            # Upload raw scanlines with their headers intact. There is no
            # planar conversion or per-channel host loop over the pixels.
            rows = self.capacity//a.strides[0]
            for row in range(0, bh, rows):
                n = min(rows, bh-row)
                dest, batch = a[y+row:y+row+n], b[row:row+n]
                base = y+row if self.resident else 0
                if not self.resident or pilot is not None:
                    self.transfer(self.left, dest.copy(), offset=base*a.strides[0])
                    self.transferred += dest.nbytes
                self.transfer(self.right, batch.copy())
                self.transferred += batch.nbytes
                self.dispatch(self.accumulate, (bw, n), (32, 4), [
                    self.left, self.right, self.indices, self.moments, self.signal,
                    self.previous, self.next, self.counts,
                    *map(UInt, (w, h, bw, x, y+row, n, len(names), samples, cap, pilot is not None, self.history, base))])
                if self.resident:
                    if len(self.pending) >= 4:
                        checked(self.cl.clFinish(self.queue))
                        self.pending.clear()
                else:
                    self.download(dest, 0)
            self.transfer(self.counts, counters, read=True, wait=True)
            if counters[-1]:
                raise ValueError('补算样本计数异常')
            if pilot is not None:
                variance, risk = pilot
                self.dispatch(self.structure, (w, h), (32, 4), [self.signal, self.moments, UInt(w), UInt(h)])
                result = np.empty((h, w, 4), np.float32)
                self.transfer(self.moments, result, read=True)
                self.transfer(self.next, self.guide, read=True, wait=True)
                self.transferred += result.nbytes + self.guide.nbytes
                variance[:] = result[:, :, :2].transpose(2, 0, 1)
                risk[:] = result[:, :, 2]
                self.detail = np.ascontiguousarray(result[:, :, 3])
                self.previous, self.next = self.next, self.previous
                self.index = self.frame
                self.hits = int(counters[:-1].sum())
        self.seconds += time.monotonic()-started

    def stats(self):
        return dict(device=self.device, matchedPixels=self.hits, history=self.history, resident=self.resident,
                    protectedPixels=int(np.count_nonzero(self.detail > .25)),
                    accumulateSeconds=round(self.seconds, 4), transferBytes=self.transferred)

    def stabilize(self, frame, ray, power, weight, guard, scarce):
        w, h = self.width, self.height
        rows = self.capacity//ray.strides[0]-2
        delta = np.empty_like(frame)
        with self.commands():
            if weight:
                # All four confidence channels fit the full-frame pilot
                # buffer. Measure support once, independent of stripe edges.
                self.transfer(self.moments, power)
                self.dispatch(self.support, (w, h), (32, 4), [self.moments, UInt(w), UInt(h), ct.c_float(weight)])
            for y in range(0, h, rows):
                end = min(h, y+rows)
                top, bottom = max(0, y-1), min(h, end+1)
                # left may hold a later frame between pilot and refinement.
                self.transfer(self.right, ray[top:bottom])
                args = [self.right, self.moments, self.signal, UInt(w), UInt(bottom-top), UInt(y-top), UInt(end-y)]
                if weight:
                    args.extend((UInt(top), ct.c_float(guard), ct.c_float(scarce)))
                else:
                    self.transfer(self.moments, power[top:bottom])
                self.dispatch(self.enhanced if weight else self.reflect, (w, end-y), (32, 4), args)
                self.transfer(self.signal, delta[y:end], read=True, wait=True)
        # Do not let an updated stripe affect the halo of the next stripe.
        ray[:, :, 14:17] += delta
        frame += delta
