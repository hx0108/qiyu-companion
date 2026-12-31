"""Read only the staged Saudi member tree using an offline, disposable service identity."""
import grp
import hashlib
import pwd
import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path

base=Path('/opt/qiyu-sa-releases/v0.3.46')
node=Path('/opt/qiyu-sa-node/v22.24.0/bin/node')
sock=Path('/run/qiyu-sa-member/socket')
name='qiyu-sa-nonroot-047.service'
verify=r'''import {installedMember,verifyCredentialMount} from "/tmp/sa-member/release/member-start.mjs"
import {readdir,stat,readFile,realpath} from "node:fs/promises"
import assert from "node:assert/strict"
const uid=process.getuid()
assert(uid>=61184&&uid<=65519)
assert.equal(process.getgid(),uid)
assert.deepEqual(process.getgroups().filter(n=>n!==uid),[])
assert.equal(process.version,"v22.24.0")
assert.deepEqual(await readdir("/sys/class/net"),["lo"])
const status=await readFile("/proc/self/status","utf8")
assert.match(status,/^CapEff:\s+0+$/m)
assert.match(status,/^NoNewPrivs:\s+1$/m)
const mounts=(await readFile("/proc/self/mountinfo","utf8")).split("\n").map(row=>row.split(" "))
for(const folder of ["/tmp/sa-member","/tmp/sa-pg"]){
  assert.equal(await realpath(folder),folder)
  assert(mounts.some(row=>row[4]===folder&&row[5].split(",").includes("ro")))
}
assert.deepEqual(await readdir("/tmp/sa-pg"),[])
const {buildDigest,sourceRevision}=await installedMember("/tmp/sa-member")
assert.equal(buildDigest,"d6b3d8e569347ee05c141046b24ac50d9e951fbad4bb18d31ac3a1b14ab042df")
assert.equal(sourceRevision,"55178bc5df20cc80b1e069eadca3646c9c74d073a7b7fd4733a9aae1f32c0b04")
console.log("PASS isolated dynamic UID, no privileges, no external interfaces, read-only app and empty socket directory, build and source verified")
const folder="/run/credentials/qiyu-sa-nonroot-047.service"
await verifyCredentialMount(folder)
for(const f of ["member.json","tls.key"])assert.equal((await stat(folder+"/"+f)).size,9)
console.log("PASS 2 synthetic credential ACLs using production verifier, no passwords, no TLS material or startup")'''


def check(condition,reason):
    if not condition:
        raise RuntimeError(reason)


def empty():
    for find in [pwd.getpwnam,grp.getgrnam]:
        try:
            find('qiyu-sa-check047')
            return False
        except KeyError:
            pass
    state=subprocess.check_output(['/usr/bin/systemctl','list-units','--all','--no-pager','--no-legend',name])
    return not state.strip() and not os.path.lexists('/run/credentials/'+name)


def safe_file(path,expected):
    s=path.lstat()
    check(path.is_file() and s.st_uid==s.st_gid==0 and s.st_nlink==1 and path==path.resolve() and
          not s.st_mode&0o022 and hashlib.sha256(path.read_bytes()).hexdigest()==expected,'UNTRUSTED')


def main():
    check(os.geteuid()==os.getuid()==0 and sys.flags.isolated and sys.flags.dont_write_bytecode and
          os.environ['SSH_CONNECTION'].split()[2:]==['104.233.148.6','61436'] and
          sys.argv[1:]==['--nonroot-check'] and empty(),'WRONG_TARGET')
    check(sock.resolve()==sock and not any(sock.iterdir()) and sock.stat().st_uid==25431,'DATABASE')
    safe_file(node,'72e21d4997cdf1d1b4046a02d2d8556a5efae6d1d734d077674bc6b1e83a117e')
    safe_file(base/'inventory.json','448aebcd4be98bed0ea1d7889520a1a021fff0af63c62713e84a947d7d981ed2')
    files=dict(json.loads((base/'inventory.json').read_bytes())['entries'])
    folder=base/'member'
    check(len(files)==119 and folder.resolve()==folder,'COUNT')
    for p in [folder,*folder.rglob('*')]:
        check(p.resolve()==p and not p.is_symlink(),'SYMLINK')
        if p.is_dir():
            check(p.stat().st_uid==p.stat().st_gid==0 and not p.stat().st_mode&0o022,'DIRECTORY')
        else:
            safe_file(p,files.pop(str(p.relative_to(folder))))
    check(not files,'INCOMPLETE')
    print('PASS pinned Node, 119 files and empty PG socket directory before launch',flush=True)
    properties=[
      'RuntimeMaxSec=45s','TimeoutStartSec=15s','TimeoutStopSec=10s','Restart=no',
      'DynamicUser=yes','User=qiyu-sa-check047','Group=qiyu-sa-check047','UMask=0077','NoNewPrivileges=yes','CapabilityBoundingSet=',
      'AmbientCapabilities=','ProtectSystem=strict','ProtectHome=yes','PrivateDevices=yes','PrivateNetwork=yes',
      'PrivateTmp=yes','ProtectProc=invisible','ProtectClock=yes','ProtectKernelTunables=yes','ProtectKernelModules=yes',
      'ProtectKernelLogs=yes','ProtectControlGroups=yes','RestrictNamespaces=yes','RestrictRealtime=yes',
      'RestrictSUIDSGID=yes','LockPersonality=yes','SystemCallArchitectures=native','RestrictAddressFamilies=AF_UNIX',
      'SystemCallFilter=~@clock @debug @module @mount @obsolete @raw-io @reboot @swap','SystemCallErrorNumber=EPERM',
      'LimitCORE=0','TasksMax=32','MemoryMax=192M','MemorySwapMax=0','CPUQuota=25%',
      'SetCredential=member.json:synthetic','SetCredential=tls.key:synthetic',
      'BindReadOnlyPaths='+str(folder)+':/tmp/sa-member','BindReadOnlyPaths='+str(sock)+':/tmp/sa-pg']
    run=['/usr/bin/systemd-run','--quiet','--wait','--pipe','--collect','--unit='+name]
    run+=['--property='+value for value in properties]
    start=time.monotonic()
    result=subprocess.run([*run,'--','/usr/bin/env','-i',str(node),'--input-type=module','-e',verify],
                          env={'PATH':'/usr/bin:/bin','LC_ALL':'C','HOME':'/nonexistent'},stdin=subprocess.DEVNULL,
                          capture_output=True,text=True,timeout=80)
    print('process exit',result.returncode,'total ms',round(1000*(time.monotonic()-start)),flush=True)
    for line in result.stdout.splitlines():
        if line.startswith('PASS ') and line in verify:
            print(line,flush=True)
    for error in re.findall(r'Error: CREDENTIAL|EACCES|ENOENT|ERR_[A-Z_]+|eval1\]:\d+|[0-9]+/[A-Z_]+',result.stderr):
        print('DIAGNOSTIC',error,flush=True)
    for _ in range(50):
        if empty():
            break
        time.sleep(.2)
    check(empty() and not any(sock.iterdir()),'DRAIN')
    print('PASS transient unit, dynamic identity and synthetic credential directory gone, PG socket still empty',flush=True)
    check(result.returncode==0 and not result.stderr and len(result.stdout.splitlines())==2 and
          all(line.startswith('PASS ') and line in verify for line in result.stdout.splitlines()),'NONROOT')


if __name__=='__main__':
    main()
