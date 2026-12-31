"""Supervise exactly one pre-installed SA PostgreSQL cluster. No enrollment or migrations."""
import hashlib
import json
import os
import re
import secrets
import signal
import socket
import stat
import subprocess
import sys
import threading
import time
from contextlib import contextmanager
from pathlib import Path

ROOT = Path('/opt/qiyu-sa-admin/v0.3.46')
STATE = Path('/var/lib/qiyu-sa-member')
RUNTIME = Path('/run/qiyu-sa-member')
IMAGE = 'postgres@sha256:13549a9e842d6c688c77087e518976f54fa998fb961eeb642e9f86ff0af27caa'
NAME = 'qiyu-sa-member-pg16'
LABEL = 'qiyu.sa.member.pg'
UID = 25431
DATA = '/var/lib/postgresql/data'
SOCK = '/run/qiyu-sa-member-pg'
BIN = '/usr/lib/postgresql/16/bin/'
PASSWD = b'root:x:0:0:root:/root:/bin/sh\npostgres:x:25431:25431:PostgreSQL:/var/lib/postgresql:/bin/sh\n'
GROUP = b'root:x:0:\npostgres:x:25431:\n'
CONFIGS = ('PG_VERSION','postgresql.conf','postgresql.auto.conf','member_hba.conf','member_ident.conf')
ENV = ['/usr/bin/env','-i','LC_ALL=C','HOME=/nonexistent','PATH=/usr/bin:/bin']


class Rejected(Exception):
    pass


def check(value, category):
    if not value:
        raise Rejected(category)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def control_identity(report):
    def unique(key, value):
        matches = re.findall('^'+key+r':[ \t]*(.*)$', report, re.M)
        check(len(matches) == 1 and re.fullmatch(value, matches[0]), 'CONTROL')
        return matches[0]
    check('warning' not in report.lower(), 'CONTROL')
    unique('Database cluster state','shut down')
    unique('Data page checksum version','1')
    return sha(unique('Database system identifier',r'[1-9][0-9]{15,19}').encode())


def ready(reply, digest):
    return bool(re.fullmatch('[0-9a-f]{64}', digest)) and reply == 'QIYU_SA_PG_READY '+digest


def owner(info, ident, tag, name, image):
    return bool(re.fullmatch('[0-9a-f]{64}',ident) and re.fullmatch('[0-9a-f]{24}',tag)
                and info['Id'] == ident and info['Name'] == '/'+name and info['Image'] == image
                and info['Config']['Labels'].get(LABEL) == tag)


def docker(*args, data=None, timeout=35):
    result = subprocess.run(['/usr/bin/docker','--host','unix:///var/run/docker.sock',*args],
                            input=data or '', capture_output=True, text=True, timeout=timeout,
                            env={'PATH':'/usr/bin:/bin','HOME':'/nonexistent','LC_ALL':'C'})
    check(result.returncode == 0, 'ENGINE_'+args[0].upper())
    if args[0] == 'run':
        check(not result.stderr.strip(), 'CONTROL_WARNING')
    return result.stdout.removesuffix('\n')


def metadata(path, uid, modes, kind=stat.S_ISDIR):
    s = path.lstat()
    check(path.resolve(strict=True)==path and kind(s.st_mode) and s.st_uid==s.st_gid==uid
          and stat.S_IMODE(s.st_mode) in modes, 'METADATA')
    return s


def read(path, uid=0):
    s = metadata(path,uid,(0o400,0o444,0o600) if uid==0 else (0o600,),stat.S_ISREG)
    check(s.st_nlink==1 and 0<s.st_size<=131072,'FILE')
    with path.open('rb') as f:
        check(os.path.samestat(s,os.fstat(f.fileno())),'FILE_CHANGED')
        blob=f.read(131073)
        check(len(blob)==s.st_size and path.lstat().st_ctime_ns==s.st_ctime_ns,'FILE_CHANGED')
        return blob


def mount(path,target,write=False):
    check(path.resolve(strict=True)==path and ',' not in str(path),'MOUNT')
    return ['--mount','type=bind,source='+str(path)+',target='+target+('' if write else ',readonly')]


@contextmanager
def locked(state):
    import fcntl
    metadata(state,0,(0o700,))
    fd=os.open(state,os.O_DIRECTORY|os.O_RDONLY|os.O_NOFOLLOW)
    try:
        try:
            fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
        except BlockingIOError:
            raise Rejected('LOCKED') from None
        yield
    finally:
        os.close(fd)


class Cluster:
    def __init__(self, root, state, runtime, image, name):
        self.root,self.state,self.runtime,self.image,self.name=root,state,runtime,image,name
        self.data,self.sock=state/'pg16',runtime/'socket'
        self.tag=secrets.token_hex(12)
        self.ident=None
        self.base=['--rm','--pull=never','--network=none','--read-only','--cap-drop=ALL',
                   '--security-opt=no-new-privileges','--user=25431:25431','--log-driver=none',
                   '--cpu-shares=64','--cpus=0.25','--memory=384m','--memory-swap=384m',
                   '--pids-limit=64','--no-healthcheck','--tmpfs=/tmp:rw,nodev,noexec,nosuid,mode=1777,size=16m',
                   '--entrypoint=/usr/bin/env']
        self.names=[]

    def inspect_storage(self):
        metadata(self.root,0,(0o700,))
        metadata(self.state,0,(0o700,))
        metadata(self.data,UID,(0o700,))
        for part in ('base','global','pg_wal','pg_tblspc'):
            metadata(self.data/part,UID,(0o700,))
        check(not any((self.data/'pg_tblspc').iterdir()),'TABLESPACE')
        for name in ('postmaster.pid','backup_label','tablespace_map','standby.signal','recovery.signal'):
            check(not os.path.lexists(self.data/name),'DATA_BUSY')
        check(not docker('ps','-aq','--filter','name=^/'+self.name+'$') and
              not docker('ps','-aq','--filter','label=qiyu.sa.db.check'),'EXISTING')
        check(read(self.root/'passwd')==PASSWD and read(self.root/'group')==GROUP,'IDENTITY_MAP')
        self.names=mount(self.root/'passwd','/etc/passwd')+mount(self.root/'group','/etc/group')
        self.sql=read(self.root/'member-pg-ready.sql').decode('ascii')
        self.image_id=docker('image','inspect','--format','{{.Os}}/{{.Architecture}} {{.Id}}',self.image)
        check(re.fullmatch('linux/amd64 sha256:[a-f0-9]{64}',self.image_id),'IMAGE')
        self.image_id=self.image_id.split(' ')[1]
        files={name:read(self.data/name,UID) for name in CONFIGS}
        check(files['PG_VERSION']==b'16\n','VERSION')
        check(not any(l.strip() and not l.lstrip().startswith(b'#')
                      for l in files['postgresql.auto.conf'].splitlines()),'OVERRIDE')
        report=docker('run',*self.base,*self.names,*mount(self.data,DATA),self.image,*ENV[1:],
                      BIN+'pg_controldata',DATA)
        self.digest=control_identity(report)
        self.fingerprint=sha((self.digest+''.join(sha(files[k]) for k in CONFIGS)).encode('ascii'))
        return self.fingerprint

    def sockets(self):
        for folder,uid,mode in [(self.runtime,0,0o700),(self.sock,UID,0o755)]:
            if not os.path.lexists(folder):
                folder.mkdir(mode=0o700)
                os.chown(folder,uid,uid)
                folder.chmod(mode)
            metadata(folder,uid,(mode,))
        check(not any(self.sock.iterdir()),'SOCKET_BUSY')

    def verify(self):
        expected=read(self.root/'cluster.seal')
        check(re.fullmatch(b'[a-f0-9]{64}\n',expected),'SEAL')
        check(self.inspect_storage().encode()+b'\n'==expected,'CLUSTER')
        self.sockets()

    def owned(self):
        check(self.ident and re.fullmatch('[0-9a-f]{64}',self.ident),'CONTAINER')
        info=json.loads(docker('inspect','--type=container',self.ident))[0]
        check(owner(info,self.ident,self.tag,self.name,self.image_id),'OWNER')
        return info

    def validate(self, status):
        info=self.owned()
        conf,host=info['Config'],info['HostConfig']
        check(info['State']['Status']==status and conf['User']=='25431:25431' and
              conf['Entrypoint']==['/usr/bin/env'] and conf['Cmd']==self.cmd and
              conf['StopSignal']=='SIGINT' and host['NetworkMode']=='none' and not host['PortBindings']
              and not host['Privileged'] and host['ReadonlyRootfs'] and host['AutoRemove']
              and host['Memory']==host['MemorySwap']==384*1024**2 and host['NanoCpus']==250000000
              and host['PidsLimit']==64 and host['LogConfig']['Type']=='none'
              and host['CapDrop']==['ALL'] and not host['CapAdd']
              and 'no-new-privileges' in host['SecurityOpt'],'ISOLATION')
        expected={(str(src),dest,rw) for src,dest,rw in [
            (self.root/'passwd','/etc/passwd',False),(self.root/'group','/etc/group',False),
            (self.data,DATA,True),(self.sock,SOCK,True)]}
        mounts=[(p['Source'],p['Destination'],p['RW']) for p in info['Mounts'] if p['Type']=='bind']
        check(len(mounts)==4 and set(mounts)==expected
              and all(p['Type'] in ('tmpfs','bind') for p in info['Mounts']),'MOUNTS')

    def sql_check(self):
        value=docker('exec','-i','--user=25431:25431',self.ident,*ENV,'PGCONNECT_TIMEOUT=4',
                     BIN+'psql','-X','-q','-w','-A','-t','-v','ON_ERROR_STOP=1',
                     '-h',SOCK,'-p','5432','-U','postgres','-d','qiyu_sa_member',data=self.sql,timeout=12)
        check(ready(value,self.digest),'SQL')

    def start(self, stop):
        self.cmd=[*ENV[1:], BIN+'postgres','-D',DATA,'-c','listen_addresses=','-c','port=5432',
                  '-c','unix_socket_directories='+SOCK]
        self.ident=docker('create',*self.base,'--name='+self.name,'--label='+LABEL+'='+self.tag,
                          '--stop-signal=SIGINT',*self.names,*mount(self.data,DATA,True),
                          *mount(self.sock,SOCK,True),self.image,*self.cmd)
        self.validate('created')
        check(not stop.is_set(),'STOPPING')
        check(docker('start',self.ident)==self.ident,'START')
        self.validate('running')
        limit=time.monotonic()+30
        while True:
            check(time.monotonic()<limit and not stop.is_set(),'STARTUP')
            try:
                pid=read(self.data/'postmaster.pid',UID).splitlines()
                if len(pid)>=8 and pid[7].strip()==b'ready':
                    check(pid[0]==b'1' and pid[1]==DATA.encode() and pid[3]==b'5432'
                          and pid[4]==SOCK.encode() and pid[5]==b'','POSTMASTER')
                    break
            except FileNotFoundError:
                pass
            stop.wait(0.2)
        metadata(self.sock/'.s.PGSQL.5432',UID,(0o777,),stat.S_ISSOCK)
        self.sql_check()

    def close(self):
        if not self.ident:
            return
        state=self.owned()['State']['Status']
        if state=='created':
            # Only this invocation's unstarted container, without its bind mounts' contents.
            check(docker('rm',self.ident)==self.ident,'RELEASE')
        else:
            check(state=='running','UNEXPECTED_EXIT')
            self.validate('running')
            check(docker('stop','--timeout=-1',self.ident,timeout=90)==self.ident,'STOP')
        end=time.monotonic()+12
        while docker('ps','-aq','--filter','label='+LABEL+'='+self.tag):
            check(time.monotonic()<end,'DRAIN')
            time.sleep(0.2)
        check(not any(self.sock.iterdir()) and not os.path.lexists(self.data/'postmaster.pid'),'DRAIN')
        self.ident=None

    def serve(self, stop, notify):
        with locked(self.state):
            self.verify()
            try:
                self.start(stop)
                check(not stop.is_set(),'STOPPING')
                notify('READY=1')
                while not stop.wait(20):
                    self.validate('running')
                    self.sql_check()
            finally:
                try:
                    notify('STOPPING=1')
                finally:
                    self.close()


def main():
    os.umask(0o077)
    check(os.getuid()==os.geteuid()==0 and os.getgid()==0 and sys.platform=='linux'
          and sys.flags.isolated and sys.dont_write_bytecode and len(sys.argv)==2
          and sys.argv[0]==str(ROOT/'member-pg-service.py') and sys.argv[1] in ('--check','--serve'),'CLI')
    for parent in (ROOT.parent.parent,STATE.parent,RUNTIME.parent):
        metadata(parent,0,(0o755,))
    metadata(ROOT.parent,0,(0o700,))
    read(Path(sys.argv[0]))
    instance=Cluster(ROOT,STATE,RUNTIME,IMAGE,NAME)
    if sys.argv[1]=='--check':
        with locked(STATE):
            check(read(ROOT/'cluster.seal')==instance.inspect_storage().encode()+b'\n','CLUSTER')
        print('MEMBER_PG_COLD_OK',flush=True)
        return
    path=os.environ.get('NOTIFY_SOCKET')
    check(os.getppid()==1 and path in ('/run/systemd/notify','@/org/freedesktop/systemd1/notify'),'SUPERVISION')
    stop=threading.Event()
    for sig in (signal.SIGINT,signal.SIGTERM):
        signal.signal(sig,lambda *_: stop.set())
    def notify(message):
        with socket.socket(socket.AF_UNIX,socket.SOCK_DGRAM) as channel:
            channel.settimeout(2)
            channel.sendto(message.encode('ascii'),'\0'+path[1:] if path.startswith('@') else path)
    instance.serve(stop,notify)
    print('MEMBER_PG_STOPPED',flush=True)


if __name__=='__main__':
    try:
        main()
    except Exception as exc:
        print('MEMBER_PG_REFUSED',str(exc) if isinstance(exc,Rejected) else type(exc).__name__,flush=True)
        sys.exit(2)
