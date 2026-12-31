"""WSL only. No existing PG cluster, no outbound calls and no credentials on disk."""
import hashlib
import http.client
import json
import os
import re
import runpy
import socket
import sys
import tempfile
import tarfile
from pathlib import Path
from zipfile import ZipFile

sa = Path(__file__).resolve().parents[1]
out = sa.parents[1] / 'output'
old = out / 'me-sa-validation-0342'
host = out / 'me-sa-validation-0343/db-r2.zip'
member = old / 'qiyu-sa-member-v0.3.42.zip'
opening = Path(sys.argv[1]).resolve(strict=True)
node = old / 'node-v22.16.0-linux-x64.tar.xz'
candidate = sys.argv[3:4] == ['--candidate-050']
candidate_052 = sys.argv[3:4] == ['--candidate-052']
if candidate:
    current = out / 'me-sa-validation-0350'
    member = current / 'qiyu-sa-member-v0.3.50.zip'
    node = current / 'node-v22.16.0-linux-x64.tar.xz'
if candidate_052:
    current = out / 'me-sa-validation-0352'
    member = current / 'qiyu-sa-member-v0.3.52.zip'
    node = current / 'node-v22.16.0-linux-x64.tar.xz'
image = 'sha256:dd2bf3ce2dc83a81674cf7f217fcfd8a5009a4b325dda5b843bfee82a06cff6f'


def require(ok, category):
    if not ok:
        raise RuntimeError(category)


def local_engine():
    # Ask only the local Unix daemon, independent of the user's Docker context.
    conn = http.client.HTTPConnection('localhost')
    conn.sock = socket.socket(socket.AF_UNIX)
    conn.sock.settimeout(12)
    conn.sock.connect('/var/run/docker.sock')
    try:
        conn.request('GET', '/info')
        res = conn.getresponse()
        require(res.status == 200 and json.load(res)['ID'] == 'b860c32a-6020-42cf-86fe-3cf4e6b5e638', 'engine')
    finally:
        conn.close()


def write(path, data, mode=0o444):
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open('xb') as stream:
        stream.write(data)
    path.chmod(mode)


def unpack(archive, target):
    with ZipFile(archive) as z:
        for p in z.namelist():
            require(re.fullmatch(r'[\w.@/-]+', p) and '..' not in p and not p.startswith('/'), 'file')
            write(target / p, z.read(p))


def compare(path, expected):
    with ZipFile(path) as z:
        names = z.namelist()
        require(len(names) == len(set(names)) and set(names) == expected.keys(), 'inventory')
        require(all(z.read(name) == expected[name] for name in names), 'package drift')


def run(temp, fixtures):
    base = temp / 'admin'
    artifact = temp / 'runtime'
    qa = temp / 'opening'
    unpack(host, base)
    unpack(member, artifact)
    unpack(opening, qa)
    # The production admin bundle has neither tests nor a fixture generator.
    qa_test = temp / 'qa-test'
    unpack(opening, qa_test)
    for name in ('member-opening-fixtures.mjs', 'member-cert.mjs', 'member-opening-rollback.mjs',
                 'member-opening-journey.mjs', 'member-linux-flow.mjs'):
        write(qa_test / 'checks' / name, (sa / 'checks' / name).read_bytes())
    if candidate_052:
        write(fixtures / 'local-only', b'qiyu-test-052\n', 0o400)
        write(qa_test / 'checks/runtime-052.json', (current / 'runtime/inventory.json').read_bytes())
    else:
        write(fixtures / 'local-only', b'qiyu-test-050\n' if candidate else b'qiyu-test-044\n', 0o400)
    binary = temp / 'node'
    with tarfile.open(node, 'r:xz') as t:
        write(binary, t.extractfile('node-v22.16.0-linux-x64/bin/node').read(), 0o555)
    api = runpy.run_path(str(base / 'member-pg-host.py'))
    docker, mount, make = (api[k] for k in ('docker', 'mount', 'newdir'))
    require(docker('image', 'inspect', '--format', '{{.Id}}', 'postgres:16') == image, 'cache')

    class First(api['Offline']):
        stage = 'closed'

        def command(self, label, mode, expected, test=False, rollback=False, deny=False):
            mounts = mount(self.sock, api['SOCKET']) + mount(artifact, '/opt/qiyu-sa-member')
            mounts += mount(qa_test if test or rollback else qa, '/qa')
            if test:
                mounts += mount(fixtures, '/fixtures', mode == '--setup')
                target = 'checks/member-opening-fixtures.mjs'
            else:
                for name, dest in [('trust', 'member'), ('opening', 'opening'), ('private', 'member-private')]:
                    mounts += mount(fixtures / name, '/etc/qiyu-sa-' + dest)
                target = 'checks/member-opening-rollback.mjs' if rollback else 'release/member-opening.mjs'
            # Emit only allowlisted diagnostic categories, even for a failed fixture.
            option = ' --candidate-050' if test and candidate else ''
            if test and candidate_052:
                option = ' --candidate-052'
            script = ('out=$(/usr/bin/env -i /usr/local/bin/node /qa/' + target + ' ' + mode + option + ' 2>&1); rc=$?; '
                      'case "$out" in MEMBER_*) printf "%s\\n%s\\n" "$rc" "$out";; *) echo INTERNAL;; esac')
            reply = self.launch(label, mounts, ['/bin/sh', '-c', script], admin=True)
            if mode == '--journey' and re.fullmatch(r'0\nMEMBER_JOURNEY_OK 18 \d+ \d+ \d+', reply):
                print('PASS loopback HTTPS count p95ms maxms over1s', reply.splitlines()[1], flush=True)
                return
            if reply != ('2' if deny else '0') + '\n' + expected:
                short = re.fullmatch(r'\d+\n(MEMBER_[A-Z_]+(?: [A-Z_]+)?)', reply)
                raise RuntimeError('unexpected ' + label + ' ' + (short[1] if short else 'INTERNAL'))
            print('PASS', label, expected, flush=True)

        def admin(self, install, refused=None):
            if self.stage == 'closed':
                return super().admin(install, refused)
            if self.stage == 'first':
                super().admin(False)
                self.command('generate', '--setup', 'MEMBER_OPENING_FIXTURES_READY', test=True)
                self.command('check', '--check', 'MEMBER_OPENING_CHECKED')
                self.command('no-receipt', '--status', 'MEMBER_OPENING_REFUSED RECEIPT', deny=True)
                seal = fixtures / 'trust/release.sig'
                original = seal.read_bytes()
                seal.write_bytes(bytes([original[0] ^ 1]) + original[1:])
                self.command('tamper', '--apply', 'MEMBER_OPENING_REFUSED FILES', deny=True)
                seal.write_bytes(original)
                cohort = fixtures / 'opening/cohort.json'
                original = cohort.read_bytes()
                altered = json.loads(original)
                altered['emails'].pop()
                cohort.write_bytes(json.dumps(altered).encode())
                self.command('recipients', '--apply', 'MEMBER_OPENING_REFUSED AUTHORIZATION', deny=True)
                cohort.write_bytes(original)
                secret = fixtures / 'private/member.json'
                secret.chmod(0o644)
                self.command('permissions', '--check', 'MEMBER_OPENING_REFUSED FILES', deny=True)
                secret.chmod(0o400)
                self.command('interrupted', '', 'MEMBER_PRECOMMIT_ROLLBACK_PROVED', rollback=True)
                super().admin(False)
                self.command('apply', '--apply', 'MEMBER_OPENING_COMMITTED')
                self.command('replay', '--apply', 'MEMBER_OPENING_REFUSED CLOSED', deny=True)
            self.command('receipt', '--status', 'MEMBER_OPENING_COMMITTED')
            self.command('login', '--prove', 'MEMBER_OPENING_ROLES_PROVED', test=True)
            if self.stage == 'first':
                self.command('journey', '--journey', 'METRICS_REQUIRED', test=True)
            else:
                self.command('persist', '--persisted', 'MEMBER_JOURNEY_PERSISTED', test=True)

    cycle = sys.argv[-1] == '--lifecycle'
    db = First(base, make(temp / ('pg16' if cycle else 'data')), make(temp / 'socket', 0o755), image, image, binary)
    db.preflight()
    db.initialize()
    db.boot(install=True)
    if cycle:
        runpy.run_path(str(sa/'checks/member-pg-cycle.py'))['exercise'](sa, temp, db, write, require)
    else:
        for phase in ('first', 'restart'):
            db.stage = phase
            db.boot()
    db.cold()
    print('FIRST_OPEN_RESTART_PROVED')


if __name__ == '__main__':
    if candidate_052:
        require(len(sys.argv) in (5, 6) and re.fullmatch('[a-f0-9]{64}', sys.argv[4])
                and sys.argv[5:] in ([], ['--lifecycle']), 'candidate 052 requires runtime SHA256')
    else:
        require(sys.argv[3:] in ([], ['--lifecycle'], ['--candidate-050'], ['--candidate-050', '--lifecycle']), 'arguments')
    sys.dont_write_bytecode = True
    require(os.getuid() == 0 and 'microsoft' in os.uname().release.lower(), 'wsl')
    local_engine()
    for path, expected in [(opening, sys.argv[2]), (node, 'f4cb75bb036f0d0eddf6b79d9596df1aaab9ddccd6a20bf489be5abe9467e84e'),
                           (host, '8d683f902184c839400af5692b88b8fc44434976ba1fcfa33d6b9df854c7ad80'),
                           (member, sys.argv[4] if candidate_052 else
                            '86b0e8e8db5f39e14d090fc8c0a1d0459522bc917d7705b6ae2b3fbda62b0ea1' if candidate else
                            '93d2dcc76c923a118d6f43c26979c7e6c4a525299deea76df3bc8250f8601219')]:
        require(hashlib.sha256(path.read_bytes()).hexdigest() == expected, 'drift')
    # Legacy checks use the archived administrator tools, never today's workspace.
    # The 052 test must also match the isolated build inventory and current modules.
    mode = sys.argv[3] if candidate or candidate_052 else None
    runtime_files, admin_files = runpy.run_path(str(sa / 'checks/member-opening-pack.py'))['assemble'](mode)
    compare(member, runtime_files)
    compare(opening, admin_files)
    if candidate_052:
        print('PASS candidate 052 runtime, 121 files and matching opening modules, synthetic dual approval only',
              sys.argv[4], flush=True)
    if candidate:
        with ZipFile(member) as runtime, ZipFile(opening) as bundle:
            names = runtime.namelist()
            require(len(names) == len(set(names)) == 120 and 'src/member-retention.mjs' in names, 'inventory')
            require(len(bundle.namelist()) == len(set(bundle.namelist())), 'duplicate')
            for name in names:
                if name.startswith(('node_modules/', 'release/', 'src/')):
                    require(runtime.read(name) == bundle.read(name), 'admin mismatch')
        print('PASS pinned 050 runtime, 120 files and matching opening modules', flush=True)
    print('WSL local-only SHA256', sys.argv[2], flush=True)
    os.umask(0o022)
    with tempfile.TemporaryDirectory(prefix='qiyu-sa-044-') as tmp, \
            tempfile.TemporaryDirectory(prefix='qiyu-sa-044-', dir='/dev/shm') as memory:
        run(Path(tmp), Path(memory))
