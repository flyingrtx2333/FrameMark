"""Publish the tested Windows installer and its update manifest to the website."""
import hashlib
import json
from pathlib import Path
import shlex
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
REMOTE = """
import datetime
import fcntl
import hashlib
import json
from pathlib import Path
import sys
import tempfile

directory = Path('/www/wwwroot/Flyingrtx/frontend/dist')
if not (directory / 'index.html').is_file():
    sys.exit('Website root not found')
directory = directory / 'downloads/framemark/windows'
directory.mkdir(parents=True, exist_ok=True)
version, digest = sys.argv[1:]
installer = directory / f'FrameMark-{version}-win-x64.exe'
manifest = directory / 'latest.json'
with tempfile.TemporaryDirectory(dir=directory) as temp:
    stage = Path(temp)
    upload = stage / installer.name
    sha = hashlib.sha256()
    with upload.open('wb') as output:
        for chunk in iter(lambda: sys.stdin.buffer.read(1024 * 1024), b''):
            output.write(chunk)
            sha.update(chunk)
        if sha.hexdigest() != digest:
            sys.exit('Upload checksum mismatch')
    with (directory / '.publish.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if manifest.exists():
            current = json.loads(manifest.read_text())
            if tuple(map(int, current['version'].split('.'))) > tuple(map(int, version.split('.'))):
                sys.exit('A newer version is already published')
            if current['version'] == version and current['sha256'] != digest:
                sys.exit('Bump the version first')
        if installer.exists() and hashlib.sha256(installer.read_bytes()).hexdigest() != digest:
            sys.exit('Installer already exists with different contents')
        upload.chmod(0o644)
        upload.replace(installer)
        latest = stage / 'FrameMark-Setup.exe'
        latest.symlink_to(installer.name)
        latest.replace(directory / latest.name)
        info = dict(version=version, size=installer.stat().st_size, sha256=digest,
                    publishedAt=datetime.datetime.now(datetime.timezone.utc).isoformat())
        new = stage / manifest.name
        new.write_text(json.dumps(info))
        new.chmod(0o644)
        new.replace(manifest)
        print(json.dumps(info))
"""

if len(sys.argv) != 2 or sys.argv[1].startswith('-'):
    sys.exit('Usage: python3 scripts/publish-windows.py <website-ssh-host>')
version = json.loads((ROOT / 'package.json').read_text())['version']
parts = version.split('.')
if len(parts) != 3 or not all(p.isdecimal() and str(int(p)) == p for p in parts):
    sys.exit('Expected a numeric x.y.z version')
installer = ROOT / 'release' / f'FrameMark-{version}-win-x64.exe'
with installer.open('rb') as source:
    if source.read(2) != b'MZ':
        sys.exit('Expected a Windows executable')
    source.seek(0)
    sha = hashlib.sha256()
    for chunk in iter(lambda: source.read(1024 * 1024), b''):
        sha.update(chunk)
    source.seek(0)
    command = shlex.join(['python3', '-c', REMOTE, version, sha.hexdigest()])
    subprocess.run(['ssh', '-T', sys.argv[1], command], stdin=source, check=True)
installer.with_suffix('.exe.sha256').write_text(f'{sha.hexdigest()}  {installer.name}\n')
