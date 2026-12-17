"""Progressive PC2 for integer-frame reviews. Publish only solved, closed prefixes."""
from contextlib import ExitStack
import hashlib
import json
import os
import shutil
import struct
import time
from zipfile import BadZipFile

import numpy as np

from deformation import Sequence, sample, metrics
from output import write_json, digest


def state(actors):
    """Topology and rest data come from pose one. Only integrator history moves."""
    for actor in actors:
        for stream in actor.streams.values():
            yield stream, 'maximum'
        for _, solver in actor.garments+actor.fibres:
            yield solver, 'position target velocity'
        if actor.layers:
            yield actor.layers, 'previous same cross before after edges'
        if actor.skin:
            yield actor.skin, 'corrected'
        if actor.locks:
            yield actor.locks, 'current velocity target pressure clearance peak cloth_hits shell_hits separation'
            if actor.locks.follow:
                yield actor.locks, 'shell'
            if actor.locks.layers:
                yield actor.locks.layers, 'fast rest drive speed offset peak'
            if actor.locks.spring:
                yield actor.locks, 'rest drive lag speed'
            if actor.locks.twist:
                yield actor.locks, 'spokes spin torsion rate twist_peak'
            yield actor.locks.contacts, 'elapsed count before after'
        if actor.fibre_contacts:
            yield actor.fibre_contacts, 'previous hits before after'


def attributes(actors):
    for i, (owner, names) in enumerate(state(actors)):
        for name in names.split():
            yield str(i)+'_'+name, owner, name


def prefix(stream, frames):
    remaining = frames*stream.size*12
    checksum = hashlib.sha256()
    with stream.path.open('rb') as source:
        # The previous writer may have appended data before publishing.
        # Validate the committed prefix independently of the current count.
        if source.read(28) != struct.pack('<12siiff', b'POINTCACHE2', 1, stream.size, 0., 1.):
            raise ValueError('无效的 PC2 文件头')
        source.seek(32)
        while remaining:
            block = source.read(min(remaining, 1024**2))
            if not block:
                raise ValueError('不完整的动态缓存')
            checksum.update(block)
            remaining -= len(block)
    return checksum


class MotionStream:
    def __init__(self, scene, root, spec, actors):
        self.scene, self.spec, self.actors = scene, spec, actors
        streams = [s for actor in actors for s in actor.streams.values()]
        self.cache = Sequence(root, 'motion', streams, spec)
        self.path = root/'motion-state.npz'
        self.modifiers = []
        self.seconds = self.ready = self.resumed = 0

    def restore(self):
        try:
            with np.load(self.path, allow_pickle=False) as archive:
                if json.loads(archive['revision'].item()) != self.cache.revision:
                    return 0
                count = int(archive['ready'].item())
                if not 1 < count < self.cache.count:
                    return 0
                hashes = [prefix(s, count) for s in self.cache.streams]
                if [h.hexdigest() for h in hashes] != archive['hashes'].tolist():
                    return 0
                fields = []
                for key, obj, name in attributes(self.actors):
                    data = archive[key]
                    if data.shape != np.shape(getattr(obj, name)) or not np.isfinite(data).all():
                        return 0
                    fields.append((obj, name, data if data.ndim else data.item()))
                for obj, name, value in fields:
                    setattr(obj, name, value)
                for stream, checksum in zip(self.cache.streams, hashes):
                    stream.checksum = checksum
                return count
        except (OSError, KeyError, ValueError, AttributeError, TypeError, EOFError, BadZipFile):
            return 0

    def publish(self):
        hashes = [s.checksum.hexdigest() for s in self.cache.streams]
        if self.ready == self.cache.count:
            stats = dict(metrics(self.actors), streamedPhysics=True)
            write_json(self.cache.proof, dict(revision=self.cache.revision, sha256=[digest(s.path) for s in self.cache.streams], stats=stats))
            self.path.unlink(missing_ok=True)
            return stats
        data = {key:getattr(obj, name) for key, obj, name in attributes(self.actors)}
        temp = self.path.with_suffix('.part')
        with temp.open('wb') as file:
            np.savez(file, revision=json.dumps(self.cache.revision), ready=self.ready, hashes=hashes, **data)
        os.replace(temp, self.path)
        return {}

    def ensure(self, frame):
        if frame <= self.ready:
            return
        start = time.monotonic()
        cache = self.cache
        # Initialize the same authored pose on both a cold start and a restart.
        if not self.ready:
            sample(self.scene, self.actors, self.spec, 0)
            self.resumed = self.ready = self.restore()
        # Advance just in time, but amortize checkpoint I/O over a segment.
        # Shutter, temporal and guide passes use the full bake.
        end = frame
        if frame > self.ready:
            pending = sum((end-self.ready)*12*s.size for s in cache.streams)
            if shutil.disk_usage(self.path.parent).free < pending+256*1024**2:
                raise OSError('模拟缓存空间不足，请释放磁盘空间')
            with ExitStack() as files:
                for s in cache.streams:
                    if self.ready:
                        s.file = files.enter_context(s.path.open('r+b'))
                        s.file.seek(32+self.ready*12*s.size)
                    else:
                        s.checksum = hashlib.sha256()
                        s.open(files, end)
                for i in range(self.ready, end):
                    if i:
                        sample(self.scene, self.actors, self.spec, i)
                    for s in cache.streams:
                        s.write()
                for s in cache.streams:
                    s.file.truncate()
                    s.file.seek(28)
                    s.file.write(struct.pack('<i', end))
            self.ready = end
            stats = self.publish() if end == cache.count or (end-2)%3 == 0 else {}
        else:
            stats = {}
        if not self.modifiers:
            self.modifiers = [m for s in cache.streams for m in s.attach(self.scene, 0)]
            # The render depsgraph reads the prefix. Simulation must only see
            # the authored pose, never the deltas it computed last time.
            for modifier in self.modifiers:
                modifier.show_viewport = False
        if self.ready == cache.count:
            for modifier in self.modifiers:
                modifier.show_viewport = True
        self.seconds += time.monotonic()-start
        stats.update(physicsReady=self.ready, physicsResumedFrames=self.resumed,
                     simulationSeconds=round(self.seconds, 3), simulationBytes=cache.bytes,
                     simulationResumed=bool(self.resumed))
        return stats
