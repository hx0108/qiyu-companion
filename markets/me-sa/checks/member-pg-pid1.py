"""Bounded PID 1 check. Run only with the dedicated 046 installation on the specified host."""
import hashlib
import os
import re
import runpy
import shlex
import stat
import subprocess
import sys
import time
from pathlib import Path

BASE=Path('/opt/qiyu-sa-admin/v0.3.46')
UNIT='qiyu-sa-member-pg.service'
PG='member-pg-service.py'
HASHES={"group":"2086587fd0381cefa8391180bdfdd2f071e1bac7fb6a153a5e0bfe81e6fd6376","member-pg-ready.sql":"7452a3d3dc0258ab5e47a21c90516fe89df96542eecdbb0ce7b3dc6fac0f752d","member-pg-service.py":"0ffa82799879c7bfad5cbe9498b505bd07360aaa816b3f68da32883a558aead3","passwd":"3675f6c56a250518947b4982ac5747b0c6f768bc9e866ff079c5ed01a0b9cc20","units/qiyu-sa-member-pg.service":"66a5777990fcc15c35a031778357dc51250f679d459564c5ac76070d55099e51"}
ENV={'PATH':'/usr/bin:/bin','HOME':'/nonexistent','LC_ALL':'C'}
LIMIT=120
assertions=('Type','NotifyAccess','MainPID','ActiveState','SubState','RuntimeMaxUSec','Restart',
            'ProtectSystem','PrivateTmp','NoNewPrivileges','RestrictAddressFamilies',
            'ControlGroup','MemoryCurrent','After','Requisite','CapabilityBoundingSet','InvocationID')


def require(ok,label):
    if not ok:
        raise RuntimeError(label)


def command(args,timeout=25):
    r=subprocess.run(args,env=ENV,capture_output=True,text=True,timeout=timeout)
    if r.returncode:
        # Keep the error class / unsupported setting, not a command or arbitrary journal text.
        message=re.search(r'(?:Failed to set property|Unknown assignment|Failed to parse|Cannot set property)[: ]+([a-zA-Z]+)',r.stderr)
        raise RuntimeError('COMMAND '+Path(args[0]).name+' '+str(r.returncode)+(' '+message[1] if message else ''))
    return r.stdout.strip()


def pin(root):
    for name,digest in HASHES.items():
        p=root/name
        s=p.lstat()
        require(p.resolve()==p and s.st_uid==s.st_gid==0 and stat.S_ISREG(s.st_mode)
                and stat.S_IMODE(s.st_mode)==0o444 and s.st_nlink==1
                and hashlib.sha256(p.read_bytes()).hexdigest()==digest,'STAGED_FILES')


def settings(text):
    out={}
    for line in text.splitlines():
        if not line or line[0] in '[#':
            continue
        name,eq,value=line.partition('=')
        require(eq and name not in out,'UNIT_FORMAT')
        out[name]=value
    require(out.pop('Description')=='Qiyu SA member existing PostgreSQL volume supervisor','DESCRIPTION')
    require(out['Type']=='notify' and out['Restart']=='no' and out['NotifyAccess']=='main'
            and out['KillSignal']=='SIGTERM' and out['RestrictAddressFamilies']=='AF_UNIX'
            and out['ProtectSystem']=='strict' and out['RuntimeDirectoryPreserve']=='yes'
            and out['Requisite']==out['After']=='docker.service','UNIT')
    return out


def properties(name):
    raw=command(['/usr/bin/systemctl','show','--no-pager',name,'--property='+','.join(assertions)])
    return dict(line.split('=',1) for line in raw.splitlines() if '=' in line)


def idle(name):
    return not command(['/usr/bin/systemctl','list-units','--all','--no-legend','--no-pager',name])


def wait_idle(name):
    deadline=time.monotonic()+15
    while not idle(name):
        require(time.monotonic()<deadline,'NOT_COLLECTED')
        time.sleep(0.2)


def diagnostic(name):
    report=command(['/usr/bin/journalctl','--unit',name,'--since','-10 minutes','--lines=20','--no-pager','-o','cat'])
    for item in re.findall(r'MEMBER_PG_REFUSED [A-Za-z_]+|status=[0-9]+/[A-Z_]+|Failed to set up [A-Za-z ]+',report):
        print('DIAGNOSTIC',item[:70],flush=True)


def health(db, docker, name, original, trial):
    current=properties(name)
    require(current.get('InvocationID')==original and current['MainPID'].isdigit() and int(current['MainPID'])>1
            and current['ActiveState']=='active' and current['SubState']=='running'
            and current['Type']=='notify' and current['NotifyAccess']=='main'
            and current['Restart']=='no' and current['NoNewPrivileges']=='yes'
            and current['ProtectSystem']=='strict' and current['PrivateTmp']=='yes'
            and current['RuntimeMaxUSec']=='2min' and current['RestrictAddressFamilies']=='AF_UNIX'
            and set(current['CapabilityBoundingSet'].lower().split())=={'cap_chown','cap_dac_read_search','cap_fowner'},
            'EFFECTIVE_SETTINGS')
    require(trial or all('docker.service' in current[k].split() for k in ('After','Requisite')),'ENGINE_ORDER')
    require(Path('/proc',current['MainPID'],'stat').read_text().split(') ')[1].split()[1]=='1','PARENT')
    # The name is unique and prechecked, the full ID must be the original one once captured.
    ident=docker('ps','--no-trunc','--filter','name=^/'+db.name+'$','--format','{{.ID}}')
    require(re.fullmatch('[a-f0-9]{64}',ident),'NO_DB')
    if db.ident is None:
        db.ident=ident
        tag=docker('inspect','--format','{{index .Config.Labels "qiyu.sa.member.pg"}}',ident)
        require(re.fullmatch('[a-f0-9]{24}',tag),'NO_TAG')
        db.tag=tag
    require(ident==db.ident,'REPLACED')
    db.validate('running')
    db.sql_check()
    sql="""begin isolation level repeatable read read only;
set local statement_timeout='4s';
set local lock_timeout='1s';
set local search_path=pg_catalog;
select case when not exists(select from sa.accounts)
 and not exists(select from sa.members) and not exists(select from sa.invites)
 and not exists(select from sa.sessions) and not exists(select from sa.turns)
 and not exists(select from sa.mail_attempts) and not exists(select from sa.challenges)
 and not exists(select from sa.usage_journal)
 and not exists(select from sa.member_release) and not exists(select from sa_luna.charges)
 and (select count(*)=6 and bool_and(not rolcanlogin) from pg_roles where rolname in
 ('sa_app','sa_worker','sa_identity','sa_ops','sa_release_review','sa_safety_review'))
 then 'SEALED' else 'HOLD' end;
rollback;"""
    answer=docker('exec','-i','--user=25431:25431',ident,'/usr/bin/env','-i','LC_ALL=C','HOME=/nonexistent',
                  'PGCONNECT_TIMEOUT=4','/usr/lib/postgresql/16/bin/psql','-q','-t','-A','-X','-w',
                  '-v','ON_ERROR_STOP=1','-h','/run/qiyu-sa-member-pg','-U','postgres','-d','qiyu_sa_member',
                  data=sql,timeout=12)
    require(answer=='SEALED','MEMBER_STATE')
    usage=docker('stats','--no-stream','--format','{{.MemUsage}} {{.PIDs}}',ident)
    require(len(usage)<65 and re.fullmatch(r'[0-9. MGiKkB/b]+',usage),'METRICS')
    print('PASS PID1 notify, 6 NOLOGIN, empty accounts invites sessions turns mail challenges usage releases charges, isolated SQL,',
          'supervisor memory bytes',current.get('MemoryCurrent','unavailable'),'PG usage and tasks',usage,flush=True)


def arguments(config,name,probe=False):
    opts=dict(config)
    args=shlex.split(opts.pop('ExecStart'))
    if probe:
        args=['/usr/bin/python3','-I','-B','-c',
              'import os,socket;assert os.getppid()==1;s=socket.socket(socket.AF_UNIX,socket.SOCK_DGRAM);'
              's.sendto(b"READY=1",os.environ["NOTIFY_SOCKET"]);print("PID1_PROPERTIES_OK");import time;time.sleep(.2)']
    base=['/usr/bin/systemd-run','--unit='+name,'--quiet','--collect','--property=RuntimeMaxSec='+str(LIMIT)+'s']
    if probe:
        base+=['--pipe','--wait']
    return base+['--property='+k+'='+v for k,v in opts.items()]+['--']+args


def check_resources():
    available=re.search(r'^MemAvailable:\s+(\d+) kB$',Path('/proc/meminfo').read_text(),re.M)
    free=os.statvfs('/var/lib')
    require(available and int(available[1])>1835008 and float(Path('/proc/loadavg').read_text().split()[0])<=.95
            and free.f_bavail*free.f_frsize>=10*1024**3,'RESOURCE_BUDGET')


def cold_pages(api,db):
    report=api['docker']('run',*db.base,*db.names,*api['mount'](db.data,api['DATA']),db.image,
                         *api['ENV'][1:],api['BIN']+'pg_checksums','--check','-D',api['DATA'],timeout=80)
    require(re.findall(r'^Bad checksums:\s+(\d+)$',report,re.M)==['0'],'CHECKSUM')
    print('PASS cold page checksums, no errors',flush=True)


def stop_owned(unit,own):
    require(re.fullmatch('[0-9a-f]{32}',own) and properties(unit).get('InvocationID')==own,'OTHER_INSTANCE')
    command(['/usr/bin/systemctl','stop',unit],325)


SERVICE='qiyu-sa-member'
PROFILE=Path('/etc/systemd/system/qiyu-sa-member.service.d/50-identity.conf')
POLICY=b"""[Service]
DynamicUser=yes
RemoveIPC=yes
SupplementaryGroups=
InaccessiblePaths=-/run/docker.sock
"""
CLIENT='qiyu-sa-app-check-048.service'
SOCKET_JS=r'''import assert from "node:assert/strict"
import {userInfo} from "node:os"
import {access,readFile,readdir,lstat} from "node:fs/promises"
import {constants} from "node:fs"
import {once} from "node:events"
import {createConnection} from "node:net"
import {installedMember,verifyCredentialMount} from "/tmp/sa-member/release/member-start.mjs"
const uid=process.getuid()
assert(uid>=61184&&uid<=65519&&uid===process.getgid())
assert.equal(userInfo().username,"qiyu-sa-member")
assert.deepEqual(process.getgroups().filter(n=>n!==uid),[])
assert.deepEqual(await readdir("/sys/class/net"),["lo"])
const proc=await readFile("/proc/self/status","utf8")
assert.match(proc,/^NoNewPrivs:\s+1$/m)
assert.match(proc,/^CapEff:\s+0+$/m)
await assert.rejects(access("/run/docker.sock",constants.W_OK),{code:"EACCES"})
const mounts=(await readFile("/proc/self/mountinfo","utf8")).split("\n").map(r=>r.split(" "))
for(const f of ["/tmp/sa-member","/tmp/sa-pg"])assert(mounts.some(row=>row[4]===f&&row[5].split(",").includes("ro")))
const {buildDigest,sourceRevision}=await installedMember("/tmp/sa-member")
assert.equal(buildDigest,"d6b3d8e569347ee05c141046b24ac50d9e951fbad4bb18d31ac3a1b14ab042df")
assert.equal(sourceRevision,"55178bc5df20cc80b1e069eadca3646c9c74d073a7b7fd4733a9aae1f32c0b04")
await verifyCredentialMount("/run/credentials/qiyu-sa-app-check-048.service")
console.log("PASS named dynamic identity, no external interface or Docker access, read-only mounts, app digests and two synthetic credentials")
const path="/tmp/sa-pg/.s.PGSQL.5432"
const st=await lstat(path)
assert(st.isSocket()&&st.uid===25431)
const client=createConnection({path})
client.setTimeout(3000,()=>client.destroy(Error("TIMEOUT")))
await once(client,"connect")
assert.equal(client.bytesWritten,0)
const closed=once(client,"close")
client.destroy()
await closed
console.log("PASS local Unix connection established, zero application bytes written, no role authentication")'''


def profile_fields(raw):
    require(raw==POLICY,'PROFILE')
    return raw.decode('ascii').splitlines()[1:]


def identity_free():
    import pwd,grp
    for find in (pwd.getpwnam,grp.getgrnam):
        try:
            find(SERVICE)
        except KeyError:
            continue
        return False
    return not any(SERVICE in g.gr_mem for g in grp.getgrall()) and idle(CLIENT) and not os.path.lexists('/run/credentials/'+CLIENT)


def pinned_runtime():
    import json
    node=Path('/opt/qiyu-sa-node/v22.24.0/bin/node')
    release=Path('/opt/qiyu-sa-releases/v0.3.46')
    mark=release/'inventory.json'
    def trusted(p):
        s=p.lstat()
        require(p.resolve()==p and not s.st_mode&0o022 and s.st_uid==s.st_gid==0,'OWNER')
    def matches(p,digest):
        trusted(p)
        require(p.is_file() and p.stat().st_nlink==1 and hashlib.sha256(p.read_bytes()).hexdigest()==digest,'FILE')
    matches(node,'72e21d4997cdf1d1b4046a02d2d8556a5efae6d1d734d077674bc6b1e83a117e')
    matches(mark,'448aebcd4be98bed0ea1d7889520a1a021fff0af63c62713e84a947d7d981ed2')
    files=dict(json.loads(mark.read_bytes())['entries'])
    folder=release/'member'
    require(len(files)==119,'COUNT')
    trusted(folder)
    for p in folder.rglob('*'):
        if p.is_dir():
            trusted(p)
        else:
            matches(p,files.pop(str(p.relative_to(folder))))
    require(not files,'FILES')
    trusted(PROFILE.parent)
    trusted(PROFILE)
    require(PROFILE.is_file() and PROFILE.stat().st_nlink==1 and identity_free(),'BINDING')
    fields=profile_fields(PROFILE.read_bytes())
    return node,folder,fields


def exercise_socket(runtime):
    node,folder,fields=pinned_runtime()
    props=[*fields,'User='+SERVICE,'Group='+SERVICE,'RuntimeMaxSec=45s','TimeoutStopSec=10s',
           'TimeoutStartSec=15s','Restart=no','UMask=0077','NoNewPrivileges=yes','CapabilityBoundingSet=',
           'AmbientCapabilities=','ProtectSystem=strict','ProtectHome=yes','PrivateDevices=yes','PrivateNetwork=yes',
           'PrivateTmp=yes','ProtectProc=invisible','ProtectClock=yes','ProtectKernelTunables=yes','ProtectKernelModules=yes',
           'ProtectKernelLogs=yes','ProtectControlGroups=yes','RestrictNamespaces=yes','RestrictRealtime=yes',
           'RestrictSUIDSGID=yes','LockPersonality=yes','SystemCallArchitectures=native','RestrictAddressFamilies=AF_UNIX',
           'SystemCallFilter=~@clock @debug @module @mount @obsolete @raw-io @reboot @swap','SystemCallErrorNumber=EPERM',
           'LimitCORE=0','TasksMax=32','MemoryMax=192M','MemorySwapMax=0','CPUQuota=25%',
           'SetCredential=member.json:synthetic','SetCredential=tls.key:synthetic',
           'BindReadOnlyPaths='+str(folder)+':/tmp/sa-member',
           'BindReadOnlyPaths='+str(runtime/'socket')+':/tmp/sa-pg']
    args=['/usr/bin/systemd-run','--quiet','--wait','--pipe','--collect','--unit='+CLIENT]
    start=time.monotonic()
    r=subprocess.run([*args,*['--property='+v for v in props],'--','/usr/bin/env','-i',str(node),
                      '--input-type=module','-e',SOCKET_JS],stdin=subprocess.DEVNULL,capture_output=True,
                     text=True,env=ENV,timeout=80)
    print('identity probe exit',r.returncode,'total ms',round(1000*(time.monotonic()-start)),flush=True)
    for line in r.stdout.splitlines():
        if line.startswith('PASS ') and line in SOCKET_JS:
            print(line,flush=True)
    for error in re.findall(r'Error: CREDENTIAL|EACCES|ENOENT|ERR_[A-Z_]+|eval1\]:\d+|[0-9]+/[A-Z_]+',r.stderr):
        print('DIAGNOSTIC',error,flush=True)
    wait_idle(CLIENT)
    require(identity_free(),'IDENTITY_DRAIN')
    require(r.returncode==0 and not r.stderr and r.stdout.splitlines()==re.findall(r'console.log\("(PASS [^"]+)"\)',SOCKET_JS),
            'SERVICE_ACCESS')


def run(root, state, runtime, image, container, config, unit, trial, probe_only=False, service=False):
    if service:
        require(not trial and not probe_only,'MODE')
        pinned_runtime()
    require(idle(unit) and idle(unit.replace('.service','-probe.service')),'UNIT_EXISTS')
    probe_name=unit.replace('.service','-probe.service')
    probe=command(arguments(config,probe_name,True),75)
    require('PID1_PROPERTIES_OK' in probe,'PROBE')
    wait_idle(probe_name)
    print('PASS same service properties, notify from PID1 child, probe collected',flush=True)
    if probe_only:
        return
    api=runpy.run_path(str(root/PG))
    docker=api['docker']
    require(not docker('ps','-aq','--filter','label='+api['LABEL']),'EXISTING')
    last=None
    cycles=[1] if service else [1,2]
    for cycle in cycles:
        if not trial:
            check_resources()
        db=api['Cluster'](root,state,runtime,image,container)
        with api['locked'](state):
            db.verify()
            if cycle==1:
                cold_pages(api,db)
        db.cmd=[*api['ENV'][1:],api['BIN']+'postgres','-D',api['DATA'],'-c','listen_addresses=','-c','port=5432',
                '-c','unix_socket_directories='+api['SOCK']]
        require(idle(unit),'RACE')
        started=time.monotonic()
        own=None
        try:
            command(arguments(config,unit),325)
            own=properties(unit).get('InvocationID')
            require(own and re.fullmatch('[0-9a-f]{32}',own) and own!=last,'INSTANCE')
            print('START',cycle,'notify elapsed ms',round(1000*(time.monotonic()-started)),flush=True)
            health(db,docker,unit,own,trial)
            if service:
                exercise_socket(runtime)
                health(db,docker,unit,own,trial)
            elif cycle==1:
                time.sleep(22)
                health(db,docker,unit,own,trial)
                print('PASS still active after recurring supervisor check',flush=True)
            last=own
        except Exception:
            diagnostic(unit)
            raise
        finally:
            if own and re.fullmatch('[0-9a-f]{32}',own) and not idle(unit):
                stopped=time.monotonic()
                stop_owned(unit,own)
                print('STOP',cycle,'elapsed ms',round(1000*(time.monotonic()-stopped)),flush=True)
        wait_idle(unit)
        require(not docker('ps','-aq','--filter','label='+api['LABEL']),'NOT_DRAINED')
        with api['locked'](state):
            db.verify()
            if cycle==cycles[-1]:
                cold_pages(api,db)
        print('PASS clean stop, PID and sockets gone, cluster seal unchanged',flush=True)
    if service:
        require(identity_free(),'DRAIN')
        print('PASS service identity reclaimed, repeated SQL, no surviving service or PG container',flush=True)
    else:
        print('PASS two independent PID1 starts, repeated SQL, no surviving service or PG container',flush=True)


def host():
    require(os.getuid()==os.geteuid()==0 and sys.flags.isolated and sys.dont_write_bytecode and
            os.uname().sysname=='Linux' and 'microsoft' not in os.uname().release.lower()
            and Path('/proc/1/comm').read_text().strip()=='systemd'
            and sys.argv[1:] in (['--probe'],['--sealed-cycle'],['--service-cycle']),'HOST')
    source,port,host,server_port=os.environ['SSH_CONNECTION'].split()
    require(host=='104.233.148.6' and server_port=='61436' and source!=host,'TARGET')
    pin(BASE)
    api=runpy.run_path(str(BASE/PG))
    require(api['ROOT']==BASE and command(['systemctl','is-active','docker.service'])=='active','ENGINE')
    api['metadata'](api['RUNTIME'],0,(0o700,))
    api['metadata'](api['RUNTIME']/'socket',25431,(0o755,))
    require(not any((api['RUNTIME']/'socket').iterdir()) and not idle('docker.service'),'SOCKET')
    cfg=settings((BASE/'units'/UNIT).read_text())
    require(cfg['ExecStart']=='/usr/bin/python3 -I -B -u '+str(BASE/PG)+' --serve','EXECUTABLE')
    service=sys.argv[1:]==['--service-cycle']
    unit='qiyu-sa-pid1-048.service' if service else 'qiyu-sa-pid1-047.service'
    run(BASE,api['STATE'],api['RUNTIME'],api['IMAGE'],api['NAME'],cfg,unit,False,sys.argv[1:]==['--probe'],service)


if __name__=='__main__':
    host()
