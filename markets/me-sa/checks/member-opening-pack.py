"""Assemble the offline opening tools separately from runtime and synthetic drills."""
import hashlib
import json
import sys
from io import BytesIO
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED, ZipInfo

sa = Path(__file__).resolve().parents[1]
out = sa.parents[1] / 'output'
admin = ('review/release.mjs', 'review/evidence-key.mjs', 'src/readiness.mjs', 'release/member-cohort.mjs',
         'release/member-provision.mjs', 'release/member-opening-files.mjs', 'release/member-opening.mjs')


def archive(name, expected):
    path = out / name
    if path.resolve() != path:
        raise SystemExit('unexpected archive')
    raw = path.read_bytes()
    if hashlib.sha256(raw).hexdigest() != expected:
        raise SystemExit('pinned input changed')
    with ZipFile(BytesIO(raw)) as z:
        return {p: z.read(p) for p in z.namelist()}


def regular(path):
    meta = path.lstat()
    if path.resolve() != path or not path.is_file() or meta.st_nlink != 1 or not 0 < meta.st_size <= 4194304:
        raise SystemExit('invalid source')
    return path.read_bytes()


def candidate_052(previous, public=False):
    base = out / ('me-sa-validation-0355/runtime' if public else 'me-sa-validation-0352/runtime')
    root = base / 'member'
    allowed = set(previous) | {'src/pilot-disclosure.mjs'}
    if len(allowed) != 121 or root.resolve() != root:
        raise SystemExit('runtime layout')
    files = {}

    def visit(folder):
        for path in sorted(folder.iterdir(), key=lambda p: p.name):
            name = path.relative_to(root).as_posix()
            if path.resolve() != path:
                raise SystemExit('runtime link')
            if path.is_dir() and any(n.startswith(name + '/') for n in allowed):
                visit(path)
            elif name in allowed:
                data = regular(path)
                if name not in ('package.json', 'package-lock.json'):
                    expected = previous[name] if name.startswith('node_modules/') else regular(sa / name)
                    if data != expected:
                        raise SystemExit('runtime drift')
                files[name] = data
            else:
                raise SystemExit('unexpected runtime path')

    visit(root)
    items = [[n, hashlib.sha256(data).hexdigest()] for n, data in files.items()]

    def digest(rows):
        return hashlib.sha256(json.dumps(rows, separators=(',', ':')).encode()).hexdigest()

    inventory = {'sourceRevision': digest([row for row in items if not row[0].startswith('node_modules/')]),
                 'buildDigest': digest(items), 'entries': items}
    if files.keys() != allowed or json.loads(regular(base / 'inventory.json')) != inventory:
        raise SystemExit('candidate inventory mismatch')
    for name in ('package.json', 'package-lock.json'):
        expected = json.loads(previous[name])
        expected['version'] = '0.3.55' if public else '0.3.52'
        if name == 'package-lock.json':
            expected['packages']['']['version'] = expected['version']
        if json.loads(files[name]) != expected:
            raise SystemExit('candidate version or dependencies changed')
    return files


def assemble(mode):
    if mode in ('--candidate-052', '--candidate-055', '--candidate-050'):
        runtime = archive('me-sa-validation-0350/qiyu-sa-member-v0.3.50.zip',
                          '86b0e8e8db5f39e14d090fc8c0a1d0459522bc917d7705b6ae2b3fbda62b0ea1')
        if mode in ('--candidate-052', '--candidate-055'):
            runtime = candidate_052(runtime, mode == '--candidate-055')
            historical = None
        else:
            historical = archive('me-sa-validation-0350/first-r1.zip',
                                 'd827d366a071300e46bc5ba0cecaab2d54d80b6a2888b7105df46ecc8ad1a0da')
    elif mode is None:
        runtime = archive('me-sa-validation-0342/qiyu-sa-member-v0.3.42.zip',
                          '93d2dcc76c923a118d6f43c26979c7e6c4a525299deea76df3bc8250f8601219')
        historical = archive('me-sa-validation-0344/first-r1.zip',
                             '166c650283f40a7056420160cf1745709dfafb372c3426565d0841dcf597f95a')
    else:
        raise SystemExit('unsupported candidate')
    database = archive('me-sa-validation-0343/db-r2.zip',
                       '8d683f902184c839400af5692b88b8fc44434976ba1fcfa33d6b9df854c7ad80')
    entries = {}
    for source in (runtime, database):
        for name, data in source.items():
            member = name.removeprefix('qa/')
            if (member.startswith(('node_modules/', 'db/', 'src/')) or
                    member.startswith('release/') and member.endswith('.mjs')):
                if member in entries and entries[member] != data:
                    raise SystemExit('shared input drift')
                entries[member] = data
    extra = ('review/public.mjs', 'release/public-registration.sql') if mode == '--candidate-055' else ()
    for name in admin + extra:
        if name in entries:
            raise SystemExit('unexpected source')
        entries[name] = historical[name] if historical is not None else regular(sa / name).replace(b'\r\n', b'\n')
    if historical is not None and entries != historical:
        raise SystemExit('historical bundle mismatch')
    return runtime, entries


if __name__ == '__main__':
    if len(sys.argv) not in (2, 3):
        raise SystemExit('usage: member-opening-pack.py OUTPUT [--candidate-050|--candidate-052|--candidate-055]')
    _, entries = assemble(sys.argv[2] if len(sys.argv) == 3 else None)
    dest = Path(sys.argv[1])
    with ZipFile(dest, 'x') as z:
        for name, data in sorted(entries.items()):
            z.writestr(ZipInfo(name), data, compress_type=ZIP_DEFLATED)
    print('Opening administrator only', len(entries), 'files', dest.stat().st_size, 'bytes',
          hashlib.sha256(dest.read_bytes()).hexdigest())
