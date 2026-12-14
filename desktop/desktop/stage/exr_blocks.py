"""Lossless scanline I/O for FrameMark's single-part float Cycles passes."""
from collections import deque
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
import ctypes as ct
import os
from pathlib import Path
import struct
import time
import zlib

import numpy as np


MAGIC = b'\x76\x2f\x31\x01'
FLOAT_CHANNEL = struct.pack('<iB3xii', 2, 0, 1, 1)
ZIP_ROWS = 16


def word(stream):
    value = bytearray()
    for _ in range(256):
        b = stream.read(1)
        if b == b'\0':
            return value
        if not b:
            break
        value.extend(b)
    raise ValueError('EXR 属性无效')


def layout(path, size):
    """Accept only uncompressed, contiguous FLOAT rows from our renderer."""
    w, h = size
    with path.open('rb') as src:
        if src.read(4) != MAGIC or src.read(4) not in (b'\x02\0\0\0', b'\x02\x04\0\0'):
            return None
        attrs = {}
        while key := word(src):
            kind = bytes(word(src))
            n, = struct.unpack('<I', src.read(4))
            if src.tell() + n > 16 * 1024**2:
                return None
            attrs[bytes(key)] = kind, src.read(n)
        window = struct.pack('<4i', 0, 0, w-1, h-1)
        if (attrs.get(b'compression') != (b'compression', b'\0')
                or attrs.get(b'dataWindow') != (b'box2i', window)
                or attrs.get(b'lineOrder') != (b'lineOrder', b'\0')):
            return None
        names = []
        data = attrs[b'channels'][1]
        while data != b'\0':
            key, _, data = data.partition(b'\0')
            if not key or data[:16] != FLOAT_CHANNEL or len(names) >= 256:
                return None
            names.append(key.decode('ascii'))
            data = data[16:]
        stride = len(names)*w*4 + 8
        start = src.tell() + h*8
        offsets = np.fromfile(src, dtype='<u8', count=h)
        if (not names or start + h*stride != path.stat().st_size
                or not np.array_equal(offsets, start + stride*np.arange(h, dtype=np.int64))):
            return None
        matte = {k: v for k, v in attrs.items() if k.startswith(b'cryptomatte/')}
        return start, names, matte


def layouts(paths, size):
    pair = [layout(path, size) for path in paths]
    return pair if all(pair) else None


def chunks(paths, size, sources, rows=128):
    # Native EXR order is row, channel, x. Keep channel views contiguous
    # along x instead of interleaving and separating 100+ planes twice.
    w, h = size
    with ExitStack() as stack:
        files = [stack.enter_context(p.open('rb')) for p in paths]
        for src, (start, _, _) in zip(files, sources):
            src.seek(start)
        for y in range(0, h, rows):
            end = min(h, y+rows)
            values = {}
            for src, (_, names, _) in zip(files, sources):
                stride = w*len(names) + 2
                block = np.fromfile(src, dtype='<i4', count=(end-y)*stride).reshape(end-y, stride)
                if not np.array_equal(block[:, 0], np.arange(y, end)) or np.any(block[:, 1] != (stride-2)*4):
                    raise ValueError('EXR 扫描行损坏')
                data = block[:, 2:].view('<f4').reshape(end-y, len(names), w)
                for i, key in enumerate(names):
                    if not key.startswith('Composite.'):
                        values[key.removeprefix('ViewLayer.')] = data[:, i]
            yield slice(y, end), values, sources[0][2]


def header(names, size, fingerprint, frame, matte):
    w, h = size
    box = b'box2i', struct.pack('<4i', 0, 0, w-1, h-1)
    channels = b''.join(k.encode('ascii') + b'\0' + FLOAT_CHANNEL for k in names) + b'\0'
    attrs = {
        b'FrameMark:fingerprint': (b'string', fingerprint.encode('ascii')),
        b'FrameMark:frame': (b'int', struct.pack('<i', frame+1)),
        b'capDate': (b'string', time.strftime('%Y:%m:%d %H:%M:%S').encode('ascii')),
        b'channels': (b'chlist', channels),
        b'compression': (b'compression', b'\x03'),
        b'dataWindow': box,
        b'displayWindow': box,
        b'lineOrder': (b'lineOrder', b'\0'),
        b'pixelAspectRatio': (b'float', struct.pack('<f', 1)),
        b'screenWindowCenter': (b'v2f', struct.pack('<ff', 0, 0)),
        b'screenWindowWidth': (b'float', struct.pack('<f', 1)),
        **matte,
    }
    version = 0x402 if any(len(k) > 31 for k in (*attrs, *names)) else 2
    data = bytearray(MAGIC + struct.pack('<I', version))
    for key, (kind, value) in sorted(attrs.items()):
        data.extend(key + b'\0' + kind + b'\0' + struct.pack('<I', len(value)) + value)
    return data + b'\0'


def core_zip(binary):
    """Use the C API shipped with Blender. Never search a shot for DLLs."""
    if os.name != 'nt' or not Path(binary).is_absolute():
        return None
    try:
        path = Path(binary).parent / 'blender.shared' / 'OpenEXRCore.dll'
        lib = ct.CDLL(str(path), winmode=0x900)  # DLL directory and System32 only
        major, minor, patch, extra = ct.c_int(), ct.c_int(), ct.c_int(), ct.c_char_p()
        version = lib.exr_get_library_version
        version.argtypes = [ct.POINTER(ct.c_int)]*3 + [ct.POINTER(ct.c_char_p)]
        version.restype = None
        version(ct.byref(major), ct.byref(minor), ct.byref(patch), ct.byref(extra))
        if major.value != 3 or minor.value < 3:
            return None
        size, ptr = ct.c_size_t, ct.c_void_p
        bound = lib.exr_compress_max_buffer_size
        bound.argtypes = [size]
        bound.restype = size
        encode = lib.exr_compress_buffer
        encode.argtypes = [ptr, ct.c_int, ptr, size, ptr, size, ct.POINTER(size)]
        encode.restype = ct.c_int

        def pack(data):
            # Each compressor owns its output until the ordered write completes.
            dest = np.empty(bound(data.nbytes), np.uint8)
            length = size()
            status = encode(None, 1, data.ctypes.data, data.nbytes, dest.ctypes.data, dest.nbytes,
                            ct.byref(length))
            if status or not 0 < length.value <= dest.nbytes:
                raise OSError('OpenEXR ZIP status %d' % status)
            return memoryview(dest)[:length.value]

        probe = np.arange(256, dtype=np.uint8)
        if zlib.decompress(pack(probe)) == probe.tobytes():
            return pack
    except (OSError, AttributeError, zlib.error):
        pass
    return None


def compress(planes, pack=None):
    # OpenEXR ZIP reorders even/odd bytes, then differences consecutive
    # bytes modulo 256. No floating-point arithmetic touches the samples.
    block = np.ascontiguousarray(np.stack(planes, axis=1), dtype='<f4')
    pairs = block.view('uint8').reshape(-1, 2)
    # Compute both halves directly, including the predictor across the
    # even/odd seam. This avoids materializing a full reordered copy.
    split = len(pairs)
    delta = np.empty(block.nbytes, np.uint8)
    delta[0] = pairs[0, 0]
    np.subtract(pairs[1:, 0], pairs[:-1, 0], out=delta[1:split])
    delta[split] = (int(pairs[0, 1])-int(pairs[-1, 0])) % 256
    np.subtract(pairs[1:, 1], pairs[:-1, 1], out=delta[split+1:])
    delta[1:] += 128
    payload = pack(delta) if pack else zlib.compress(delta, 1)
    return payload if len(payload) < block.nbytes else block.tobytes()


def write_pair(temp, size, fingerprint, frame, blocks, pack=None):
    w, h = size
    count = (h+ZIP_ROWS-1)//ZIP_ROWS
    # Reserve room for active input planes, predictor scratch and payloads.
    limit = 12 if pack else 8
    workers = min(limit, max(1, (os.cpu_count() or 1)//2), max(1, limit*2048//w))
    queue = deque()
    names, tables, offsets = [], [], [[], []]

    def flush():
        j, y, future = queue.popleft()
        data = future.result()
        offsets[j].append(files[j].tell())
        files[j].write(struct.pack('<ii', y, len(data)))
        files[j].write(data)

    with ExitStack() as stack:
        files = [stack.enter_context(path.open('wb')) for path in temp]
        pool = stack.enter_context(ThreadPoolExecutor(max_workers=workers))
        for rows, layers, matte in blocks:
            for j, planes in enumerate(layers):
                if not rows.start:
                    names.append(sorted(planes))
                    files[j].write(header(names[j], size, fingerprint, frame, matte if j else {}))
                    tables.append(files[j].tell())
                    files[j].write(bytes(count*8))
                if len(queue) >= workers + 1:
                    flush()
                job = pool.submit(compress, [planes[k] for k in names[j]], pack)
                queue.append((j, rows.start, job))
        while queue:
            flush()
        for j, out in enumerate(files):
            if len(offsets[j]) != count:
                raise ValueError('母版扫描行不完整')
            out.seek(tables[j])
            out.write(struct.pack('<%dQ' % count, *offsets[j]))
    return workers
