"""Bounded, lossless Cycles inputs for overlapping takes on one render node."""
import hashlib
import json
import os
import shutil
import tempfile


LIMIT = 6 * 1024**3
RESERVE = 4 * 1024**3
FILES = ('raw.exr', 'lobe.exr')


def domain(spec, build):
    # All baked poses, camera cuts, asset hashes and renderer settings remain
    # in the key. The pass mask is added per absolute frame below. Never
    # shortcut a stateful simulation, even if its current transform matches.
    d = spec['delivery']
    if (not d.get('pathRevision') or d.get('still') or spec.get('preroll')
            or any(f.get('simulate') for n in spec['shot']['nodes'] for f in (n.get('finishes') or []))):
        return None
    # A linked rig is reconstructed and verified before hashing. Its final
    # bytes are already in build. Ignore only the transport mechanism.
    scheduling = {'fingerprint', 'only', 'outputRange', 'masterRange', 'prores', 'archiveVersion', 'linearGpu', 'linkRigs'}
    delivery = {k: v for k, v in d.items() if k not in scheduling}
    payload = json.dumps([build, {**spec, 'delivery': delivery}], separators=(',', ':'))
    return hashlib.sha256(payload.encode()).hexdigest()


class PassCache:
    def __init__(self, folder, key, digest):
        self.folder = folder
        self.key = key
        self.digest = digest
        self.invalid = 0

    def _slot(self, frame, full):
        stamp = f'{self.key}/{frame}/{int(full)}'
        return self.folder / hashlib.sha256(stamp.encode()).hexdigest()

    @staticmethod
    def _files(paths):
        names = ('guided.exr',) if len(paths) == 1 else FILES
        if len(paths) == 3:
            names = (*FILES, 'variance.npz')
        return zip(names, paths, strict=True)

    def restore(self, frame, full, paths):
        if not self.key:
            return False
        slot = self._slot(frame, full)
        if not slot.is_dir():
            return False
        try:
            meta = json.loads((slot / 'receipt.json').read_text(encoding='utf8'))
            if meta['key'] != slot.name:
                raise ValueError('wrong cache entry')
            for name, dest in self._files(paths):
                # Pin both files in the job directory. Eviction may then
                # unlink the cache copies while the compositor reads them.
                os.link(slot / name, dest)
                if self.digest(dest) != meta[name]:
                    raise ValueError('invalid cached pass')
            os.utime(slot, None)
            return True
        except (KeyError, ValueError, TypeError, OSError):
            self.invalid += 1
            for path in paths:
                path.unlink(missing_ok=True)
            return False

    def trim(self, incoming=0):
        if not self.key or not self.folder.is_dir():
            return
        entries = []
        for slot in self.folder.iterdir():
            if len(slot.name) != 64 or any(c not in '0123456789abcdef' for c in slot.name):
                continue
            if slot.is_dir() and not slot.is_symlink():
                entries.append((slot.stat().st_mtime_ns, slot, sum(p.stat().st_size for p in slot.iterdir())))
        keep = LIMIT - incoming if shutil.disk_usage(self.folder).free >= RESERVE else 0
        used = sum(size for _, _, size in entries)
        for _, slot, size in sorted(entries):
            if used <= keep:
                break
            shutil.rmtree(slot)
            used -= size

    def save(self, frame, full, paths):
        if not self.key:
            return
        try:
            size = sum(p.stat().st_size for p in paths) + 4096
            if size > LIMIT:
                return
            self.folder.mkdir(exist_ok=True)
            self.trim(size)
            if shutil.disk_usage(self.folder).free < RESERVE:
                return
            slot = self._slot(frame, full)
            if slot.is_dir():
                shutil.rmtree(slot)
            # No second EXR write. Publish only after both closed files have
            # hashes. Failure to cache must never lose a valid render.
            with tempfile.TemporaryDirectory(dir=self.folder) as tmp:
                receipt = {'key': slot.name}
                for name, src in self._files(paths):
                    os.link(src, os.path.join(tmp, name))
                    receipt[name] = self.digest(src)
                with open(os.path.join(tmp, 'receipt.json'), 'w', encoding='utf8') as f:
                    json.dump(receipt, f)
                os.rename(tmp, slot)
        except OSError:
            self.key = None
