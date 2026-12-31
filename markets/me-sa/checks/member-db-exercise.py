"""Offline Docker Desktop rehearsal. Only cache-pinned binaries and new empty directories."""
import hashlib
import os
import re
import runpy
import sys
import tarfile
import tempfile
from pathlib import Path
from zipfile import ZipFile

sa = Path(__file__).resolve().parents[1]
out = sa.parents[1] / 'output'
node = out / 'me-sa-validation-0342/node-v22.16.0-linux-x64.tar.xz'
archive = Path(sys.argv[1]).resolve(strict=True)
image = 'sha256:dd2bf3ce2dc83a81674cf7f217fcfd8a5009a4b325dda5b843bfee82a06cff6f'


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def file(path, data, mode=0o444):
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open('xb') as stream:
        stream.write(data)
    path.chmod(mode)


def drill(temp):
    base = temp / 'admin'
    with ZipFile(archive) as files:
        for item in files.namelist():
            if not re.fullmatch(r'[\w./-]+', item) or '..' in item or item.startswith('/'):
                raise ValueError('unsafe member')
            file(base / item, files.read(item))
    api = runpy.run_path(str(base / 'member-pg-host.py'))
    docker, mount, make, require = (api[k] for k in ('docker', 'mount', 'newdir', 'require'))
    require(docker('info', '--format', '{{.ID}}') == 'b860c32a-6020-42cf-86fe-3cf4e6b5e638', 'desktop')
    require(docker('image', 'inspect', '--format', '{{.Id}}', 'postgres:16') == image, 'local image')
    binary = temp / 'node'
    with tarfile.open(node, 'r:xz') as source:
        file(binary, source.extractfile('node-v22.16.0-linux-x64/bin/node').read(), 0o555)
    backup_sh = temp / 'backup.sh'
    file(backup_sh, (sa / 'release/member-pg-backup.sh').read_bytes().replace(b'\r\n', b'\n'))
    print('LOCAL_ADMIN', digest(archive), 'DRILL', digest(backup_sh), flush=True)
    db = api['Offline'](base, make(temp / 'db'), make(temp / 'socket', 0o755), image, image, binary)
    db.preflight()
    db.initialize()
    db.initialize('SA_MEMBER_PG_INIT_REFUSED')
    db.boot(install=True, negative=True)
    def verified_shutdown(label):
        # Only this drill owns the fresh volume. boot() returns the live closed
        # report after its finally block stopped PG and checked the empty socket.
        report = db.boot().encode()
        control = db.data / 'global/pg_control'
        stopped = digest(control)
        db.cold()
        require(digest(control) == stopped, 'changed during cold check')
        folder = make(temp / label, 0o755, 0)
        file(folder / 'closed.json', report)
        pair = ('QIYU_SA_MEMBER_CLOSED_PAIR_V1\n'
                f'PREFLIGHT={hashlib.sha256(report).hexdigest()}\nCONTROL={stopped}\n')
        file(folder / 'closed.pair', pair.encode('ascii'))
        return folder

    prior = verified_shutdown('previous-shutdown')
    proof = verified_shutdown('proof')
    require((prior / 'closed.pair').read_bytes().splitlines()[-1] !=
            (proof / 'closed.pair').read_bytes().splitlines()[-1], 'expected a different shutdown')
    require(digest(prior / 'closed.json') != digest(proof / 'closed.json'), 'expected a fresh report')
    backup = make(temp / 'archive')

    def cold(action, refused=None, *, evidence):
        binds = mount(backup_sh, '/drill.sh') + mount(evidence, '/proof')
        binds += mount(db.data, api['DATA'], action == 'restore') + mount(backup, '/backup', action == 'archive')
        return db.launch(action, binds, ['/bin/bash', '/drill.sh', '--' + action + '-closed'], refused=refused)

    mixed = make(temp / 'mixed', 0o755, 0)
    file(mixed / 'closed.json', (prior / 'closed.json').read_bytes())
    file(mixed / 'closed.pair', (proof / 'closed.pair').read_bytes())
    legacy = make(temp / 'legacy', 0o755, 0)
    file(legacy / 'closed.json', (proof / 'closed.json').read_bytes())
    for evidence in (prior, mixed, legacy):
        cold('archive', 'MEMBER_PG_BACKUP_REFUSED ARCHIVE_PAIR', evidence=evidence)
        require(not list(backup.iterdir()), 'wrote despite missing or mismatched pair')
        print('PAIR_REFUSED_EMPTY_TARGET', evidence.name, flush=True)

    receipt = cold('archive', evidence=proof)
    seal = digest(backup / 'manifest')
    require(receipt == 'MEMBER_PG_ARCHIVED ' + seal, 'bad manifest')
    db.data = make(temp / 'recovered')
    # A sealed V1 archive must still restore with the original two proof files.
    wrong = legacy / 'manifest.sha256'
    file(wrong, b'0' * 64 + b'\n')
    cold('restore', 'MEMBER_PG_BACKUP_REFUSED RESTORE_SEAL', evidence=legacy)
    require(not list(db.data.iterdir()), 'wrote despite incorrect digest')
    wrong.rename(temp / 'negative.sha256')
    file(wrong, (seal + '\n').encode())
    sample = backup / 'data/PG_VERSION'
    sample.write_bytes(b'15\n')
    cold('restore', 'MEMBER_PG_BACKUP_REFUSED RESTORE_VERIFY', evidence=legacy)
    require(not list(db.data.iterdir()), 'wrote despite corrupt file')
    sample.write_bytes(b'16\n')
    require(cold('restore', evidence=legacy) == 'MEMBER_PG_RESTORED ' + seal, 'restore')
    cold('restore', 'MEMBER_PG_BACKUP_REFUSED RESTORE_MOUNTS', evidence=legacy)
    db.boot()
    db.cold()
    print('COLD_RESTORE_MATCH_CLOSED')


if __name__ == '__main__':
    if (os.getuid() != 0 or digest(archive) != sys.argv[2]
            or digest(node) != 'f4cb75bb036f0d0eddf6b79d9596df1aaab9ddccd6a20bf489be5abe9467e84e'):
        raise SystemExit('lab inputs')
    os.umask(0o022)
    with tempfile.TemporaryDirectory(prefix='qiyu-sa-closed-') as directory:
        drill(Path(directory))
