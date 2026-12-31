"""One-shot offline install. Never enroll, start a listener, or adopt prior storage."""
import json
import os
import re
import secrets
import stat
import subprocess
import sys
import time
from pathlib import Path

DATA = '/var/lib/postgresql/data'
SOCKET = '/run/qiyu-sa-member-pg'
UID = 25431
PG = 'postgres@sha256:13549a9e842d6c688c77087e518976f54fa998fb961eeb642e9f86ff0af27caa'
NODE = 'node@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e'
PLAN = '291826bbb858fba61fdbc6b1c8af518e141213546bd9b97345bc609f820135c6'
BASE = Path('/opt/qiyu-sa-admin/v0.3.43')
STATE = Path('/var/lib/qiyu-sa-member')
RUN = Path('/run/qiyu-sa-member')
LIMIT = ['--network=none', '--no-healthcheck', '--read-only', '--cap-drop=ALL',
         '--security-opt=no-new-privileges', '--cpu-shares=64', '--log-driver=none',
         '--tmpfs=/tmp:rw,nodev,noexec,nosuid,mode=1777,size=16m']
LABEL = 'qiyu.sa.db.check'


def require(ok, message):
    if not ok:
        raise RuntimeError(message)


def docker(*args, refused=None):
    cmd = ['docker', '--host', 'unix:///var/run/docker.sock', *args]
    result = subprocess.run(cmd, timeout=120, capture_output=True, text=True, stdin=subprocess.DEVNULL,
                            env={'PATH': '/usr/local/bin:/usr/bin:/bin', 'HOME': '/root'})
    if refused:
        require(result.returncode in (1, 2) and refused in result.stderr, 'unexpected rejection')
        print('REFUSAL_OK', refused, flush=True)
    elif result.returncode:
        # Only emit public failure categories. No statements, data or environment.
        phases = re.findall(r'MEMBER_DATABASE_[A-Z]+|MEMBER_PG_BACKUP_REFUSED [A-Z_]+|SA_MEMBER_PG_INIT_REFUSED',
                            result.stderr)
        raise RuntimeError(f'docker {args[0]} {result.returncode} {phases[-1:]}')
    return result.stdout.strip()


def directory(path, uid, mode):
    require(path.resolve() == path and path.is_dir(), 'unexpected path')
    s = path.stat()
    require((s.st_uid, s.st_gid, stat.S_IMODE(s.st_mode)) == (uid, uid, mode), 'directory mode')


def newdir(path, mode=0o700, uid=UID):
    path.mkdir(mode=mode)
    path.chmod(mode)
    os.chown(path, uid, uid)
    directory(path, uid, mode)
    return path


def mount(path, target, rw=False):
    require(path.resolve(strict=True) == path and ',' not in str(path), 'unsafe mount')
    return ['--mount', f'type=bind,source={path},target={target}' + ('' if rw else ',readonly')]


class Offline:
    def __init__(self, base, data, sock, pg=PG, node=NODE, binary=None):
        self.base, self.data, self.sock = base, data, sock
        self.pg, self.node, self.binary = pg, node, binary
        self.tag = secrets.token_hex(10)
        self.proof = None
        self.names = mount(base / 'passwd', '/etc/passwd') + mount(base / 'group', '/etc/group')
        self.qa = mount(base / 'qa', '/qa')

    def launch(self, phase, binds, arguments, *, admin=False, server=False, refused=None):
        directory(self.sock, UID, 0o755)
        directory(self.data, UID, 0o700)
        mem, cpus, pids, user = (160, '0.20', 32, '0:0') if admin else (384, '0.25', 64, '25431:25431')
        image = self.node if admin else self.pg
        options = ['--name=qiyu-sa-db-' + phase + '-' + self.tag, '--label=' + LABEL + '=' + self.tag,
                   '--user=' + user, '--cpus=' + cpus, f'--memory={mem}m', f'--memory-swap={mem}m',
                   f'--pids-limit={pids}']
        if not admin:
            options += self.names
        elif self.binary:
            # Local drill uses a pinned binary with the cached PG image. No anonymous volume.
            options += mount(self.binary, '/usr/local/bin/node') + ['--tmpfs=' + DATA + ':size=1m']
        if server:
            options += ['-d', '--stop-signal=SIGINT']
        print('START', phase, flush=True)
        start = time.monotonic()
        result = docker('run', '--rm', '--pull=never', *LIMIT, *options, *binds,
                        '--entrypoint=/usr/bin/env', image, '-i', '/usr/bin/timeout', '-k', '20',
                        '-s', 'INT', '420' if server else '90', *arguments, refused=refused)
        print('DONE', phase, round(time.monotonic() - start, 3), 's', flush=True)
        return result

    def storage(self):
        return mount(self.data, DATA, True) + mount(self.sock, SOCKET, True)

    def preflight(self):
        # Exercise the exact local binaries and mounts before issuing any DDL.
        check = ("const path='/qa/release/member-database.mjs';"
                 "if(process.execPath!='/usr/local/bin/node'||Object.keys(process.env).length||process.getuid()!==0)"
                 "process.exit(2);require('node:module').createRequire(path)('pg');"
                 "import(path).then(async x=>console.log((await x.closedInventory()).planDigest))")
        require(self.launch('node-probe', self.qa, ['/usr/local/bin/node', '-e', check], admin=True) == PLAN,
                'admin dependencies')
        probe = ('set -eu; test "$(id -un)" = postgres; test -r /qa/release/member-pg-init.sh; '
                 'test -w ' + DATA + '; test -w ' + SOCKET + '; /usr/lib/postgresql/16/bin/postgres --version')
        result = self.launch('pg-probe', self.storage() + self.qa, ['/bin/sh', '-c', probe])
        require(result.startswith('postgres (PostgreSQL) 16.'), 'pg image')
        print('PG16 binary', result.split()[2], 'admin and plan verified', flush=True)
        self.stopped()

    def initialize(self, refused=None):
        result = self.launch('init', self.storage() + self.qa, ['/bin/sh', '/qa/release/member-pg-init.sh'],
                             refused=refused)
        if not refused:
            require(result.splitlines()[-1:] == ['SA_MEMBER_PG_INITIALIZED'], 'init failed')
        self.stopped()

    def admin(self, install, refused=None):
        action = 'install' if install else 'verify'
        result = self.launch(action, self.qa + mount(self.sock, SOCKET),
                             ['/usr/local/bin/node', '/qa/release/member-database.mjs', '--' + action + '-closed'],
                             admin=True, refused=refused)
        if refused:
            return
        report = json.loads(result)
        require(report.pop('status') == ('INSTALLED_CLOSED' if install else 'VERIFIED_CLOSED'), 'status')
        require(abs(report.pop('verifiedAt') - time.time() * 1000) < 120000, 'proof time')
        require(report['planDigest'] == PLAN and all(re.fullmatch('[0-9a-f]{64}', report[k])
                for k in ['clusterDigest', 'realmDigest']), 'installation digest')
        counts = {k: v for k, v in report.items() if not k.endswith('Digest')}
        require(counts == dict(scripts=18, roles=6, tables=34, functions=49, triggers=13, users=0,
                               sessions=0, invites=0, releases=0, usage=0), 'unexpected member state')
        require(self.proof is None or self.proof == report, 'recovery mismatch')
        self.proof = report
        print('CLOSED', action, json.dumps(counts), flush=True)
        return result + '\n'

    def owned(self, ident):
        require(re.fullmatch('[a-f0-9]{64}', ident), 'container id')
        info = json.loads(docker('inspect', '--type=container', ident))[0]
        require(info['Id'] == ident and info['Config']['Labels'].get(LABEL) == self.tag, 'foreign process')
        return info

    def stopped(self):
        deadline = time.monotonic() + 10
        while docker('ps', '-aq', '--filter', 'label=' + LABEL + '=' + self.tag):
            require(time.monotonic() < deadline, 'remaining container')
            time.sleep(0.25)
        require(not any(self.sock.iterdir()) and not (self.data / 'postmaster.pid').exists(), 'running database')

    def boot(self, install=False, negative=False):
        self.stopped()
        ident = self.launch('pg', self.storage(), ['/usr/lib/postgresql/16/bin/postgres', '-D', DATA], server=True)
        try:
            config = self.owned(ident)['HostConfig']
            require(config['NetworkMode'] == 'none' and not config['PortBindings'] and config['ReadonlyRootfs']
                    and config['NanoCpus'] == 250000000 and config['Memory'] == config['MemorySwap'] == 384*1024**2
                    and config['PidsLimit'] == 64 and config['AutoRemove'], 'server isolation')
            for _ in range(200):
                if (self.sock / '.s.PGSQL.5432').is_socket() and 'ready' in (self.data / 'postmaster.pid').read_text():
                    break
                time.sleep(0.1)
            else:
                raise RuntimeError('server readiness')
            if install:
                self.admin(True)
            if negative:
                self.admin(True, 'MEMBER_DATABASE_INSTALL')
            return self.admin(False)
        finally:
            self.owned(ident)
            docker('stop', '--timeout=-1', ident)
            self.stopped()
            print('STOPPED clean socket and process', flush=True)

    def cold(self):
        result = self.launch('check', mount(self.data, DATA),
                             ['/usr/lib/postgresql/16/bin/pg_checksums', '--check', '-D', DATA])
        require(re.search(r'Bad checksums:\s+0\b', result), 'invalid checksum result')
        self.stopped()
        print('OFFLINE_CHECKSUM_OK', sum(p.stat().st_blocks for p in self.data.rglob('*')) // 2,
              'KiB allocated', flush=True)


def main():
    os.umask(0o077)
    require(os.getuid() == 0 and sys.argv == [str(BASE / 'member-pg-host.py'), '--new-closed-only']
            and Path(__file__).resolve() == BASE / 'member-pg-host.py', 'wrong host operation')
    for parent in (STATE.parent, RUN.parent, Path('/opt')):
        directory(parent, 0, 0o755)
    for parent in (BASE, BASE.parent):
        directory(parent, 0, 0o700)
    require(not any(os.path.lexists(p) for p in (STATE, RUN)), 'existing storage')
    for img in (PG, NODE):
        require(docker('image', 'inspect', '--format', '{{.Os}}/{{.Architecture}}', img) == 'linux/amd64', 'cache')
    newdir(STATE, uid=0)
    newdir(RUN, uid=0)
    db = Offline(BASE, newdir(STATE / 'pg16'), newdir(RUN / 'socket', 0o755))
    db.preflight()
    db.initialize()
    db.boot(install=True)
    db.boot()
    db.cold()
    print('NEW_CLOSED_DATABASE_STOPPED')


if __name__ == '__main__':
    main()
