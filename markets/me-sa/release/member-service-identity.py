"""Install the isolated SA service identity only. No account writes, daemon reload or service activation."""
import grp
import hashlib
import os
import pwd
import stat
import subprocess
import sys
from pathlib import Path

NAME='qiyu-sa-member'
UNIT=NAME+'.service'
FOLDER=UNIT+'.d'
FILE='50-identity.conf'
ROOT=Path('/etc/systemd/system')
STAGE=Path('/opt/qiyu-sa-admin/v0.3.46/units')
DATA=b"""[Service]
DynamicUser=yes
RemoveIPC=yes
SupplementaryGroups=
InaccessiblePaths=-/run/docker.sock
"""


def check(ok,reason):
    if not ok:
        raise RuntimeError(reason)


def unused():
    for getter in (pwd.getpwnam,grp.getgrnam):
        try:
            getter(NAME)
        except KeyError:
            continue
        raise RuntimeError('OCCUPIED')
    check(not any(NAME in g.gr_mem for g in grp.getgrall()),'GROUP_MEMBERSHIP')


def directory(path):
    s=path.lstat()
    check(stat.S_ISDIR(s.st_mode) and s.st_uid==s.st_gid==0 and stat.S_IMODE(s.st_mode)==0o755
          and path.resolve()==path,'DIRECTORY')


def status(root):
    directory(root)
    folder=root/FOLDER
    check(not os.path.lexists(root/UNIT),'ACTIVE_PATH')
    if not os.path.lexists(folder):
        return 'NEW'
    directory(folder)
    path=folder/FILE
    check(list(folder.iterdir())==[path],'EXTRA_OR_PARTIAL')
    s=path.lstat()
    check(stat.S_ISREG(s.st_mode) and s.st_nlink==1 and s.st_uid==s.st_gid==0 and
          stat.S_IMODE(s.st_mode)==0o644 and s.st_size==len(DATA) and path.read_bytes()==DATA,'PROFILE')
    return 'MATCH'


def install(root):
    if status(root)=='MATCH':
        return 'MATCH'
    folder=root/FOLDER
    folder.mkdir(mode=0o755)
    folder.chmod(0o755)
    directory(folder)
    with (folder/FILE).open('xb') as output:
        output.write(DATA)
        output.flush()
        os.fchmod(output.fileno(),0o644)
        os.fsync(output.fileno())
    for item in (folder,root):
        fd=os.open(item,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)
    check(status(root)=='MATCH','POSTCHECK')
    return 'INSTALLED'


def verify_host():
    unused()
    for path in (Path('/etc'),ROOT.parent,ROOT):
        directory(path)
    staged=STAGE/UNIT
    check(staged.resolve()==staged and hashlib.sha256(staged.read_bytes()).hexdigest()==
          '157afb813a75c974f2854662cffb6968cf8e1ee383eff8a058f6b208ab52ebde','BASE_UNIT')
    check(not os.path.lexists(STAGE/FOLDER/FILE),'DUPLICATE')
    paths=subprocess.check_output(['/usr/bin/systemd-analyze','unit-paths'],text=True).splitlines()
    check(str(ROOT) in paths,'SEARCH_PATH')
    for directory_name in paths:
        folder=Path(directory_name)
        if folder!=ROOT:
            check(not any(os.path.lexists(folder/item) for item in (UNIT,FOLDER)),'SHADOW_UNIT')
        for prefix in ('qiyu-sa-.service.d','qiyu-.service.d'):
            check(not os.path.lexists(folder/prefix),'PREFIX')
    check(not subprocess.check_output(['/usr/bin/systemctl','list-units','--no-legend','--all',
          '--no-pager','qiyu-sa-member*']).strip(),'LOADED')
    r=subprocess.run(['/usr/bin/systemd-analyze','verify','--man=no',str(staged),
                      str(STAGE/'qiyu-sa-member-pg.service'),str(STAGE/'qiyu-sa-member-tls.socket')],
                     env={'PATH':'/usr/bin:/bin','LC_ALL':'C','SYSTEMD_UNIT_PATH':str(STAGE)+':'},
                     capture_output=True,timeout=20)
    check(not r.returncode and not r.stderr,'ANALYZE')
    return status(ROOT)


if __name__=='__main__':
    check(sys.platform=='linux' and sys.flags.isolated and sys.flags.dont_write_bytecode and
          os.geteuid()==os.getuid()==0 and sys.argv[0]=='-' and
          os.environ['SSH_CONNECTION'].split()[2:]==['104.233.148.6','61436'] and
          sys.argv[1:] in (['--plan'],['--install-named-identity']),'HOST')
    original=verify_host()
    print('PASS dedicated name free, original service absent, candidate set verified, profile',original,flush=True)
    if sys.argv[1]=='--install-named-identity':
        print('IDENTITY',install(ROOT),flush=True)
        check(verify_host()=='MATCH','POSTCHECK')
        print('PASS installed only identity profile, candidates verified, no activation',flush=True)
