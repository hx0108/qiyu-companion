"""Isolated system account rehearsal only. Never write the host's user database."""
import os
import subprocess
import sys
import tempfile
from pathlib import Path


def check(condition,reason):
    if not condition:
        raise RuntimeError(reason)


def rehearse():
    check(sys.flags.isolated and sys.flags.dont_write_bytecode and os.geteuid()==0 and
          'microsoft' in os.uname().release.lower() and len(sys.argv)==1,'WSL_ONLY')
    release=Path(__file__).resolve().parents[1]/'release'
    unit=(release/'qiyu-sa-member.service').read_text()
    name='qiyu-sa-member'
    check(unit.count('\nUser='+name+'\n')==unit.count('\nGroup='+name+'\n')==1,'UNIT')
    rule=(release/'qiyu-sa-member.sysusers').read_text()
    check([line for line in rule.splitlines() if line and not line.startswith('#')]==
          ['u qiyu-sa-member - "Qiyu SA member" /nonexistent /usr/sbin/nologin'],'SCOPE')
    with tempfile.TemporaryDirectory(prefix='qiyu-sa-user047-',dir='/var/tmp') as folder:
        root=Path(folder).resolve()
        check(root.parent==Path('/var/tmp') and root.name.startswith('qiyu-sa-user047-'),'ROOT')
        etc=root/'etc'
        etc.mkdir(mode=0o700)
        fixture={'passwd':'root:x:0:0:root:/root:/bin/sh\nother:x:999:999:Other:/nonexistent:/usr/sbin/nologin\n',
                 'group':'root:x:0:\nother:x:999:\ndocker:x:998:\n'}
        for filename,data in fixture.items():
            (etc/filename).write_text(data)
        def apply(dry):
            args=['/usr/bin/systemd-sysusers','--root='+str(root)]
            result=subprocess.run(args+(['--dry-run'] if dry else [])+['-'],input=rule,
                       env={'PATH':'/usr/bin:/bin','LC_ALL':'C'},text=True,capture_output=True,timeout=10)
            check(result.returncode==0,'SYSUSERS')
        apply(True)
        check(all((etc/f).read_text()==v for f,v in fixture.items()) and not (etc/'shadow').exists(),'DRY')
        apply(False)
        rows={f:(etc/f).read_text().splitlines() for f in ('group','passwd','shadow','gshadow')}
        for f,previous in fixture.items():
            check(all(line in rows[f] for line in previous.splitlines()) and
                  len(rows[f])==len(previous.splitlines())+1,'OTHER_ACCOUNTS')
        def record(key):
            matches=[row.split(':') for row in rows[key] if row.startswith(name+':')]
            check(len(matches)==1,'MISSING')
            return matches[0]
        user,group=record('passwd'),record('group')
        check(user[2]==user[3]==group[2] and 0<int(user[2])<998 and group[3]=='' and
              user[5:]==['/nonexistent','/usr/sbin/nologin'] and record('shadow')[1].startswith(('!','*')) and
              not (root/'nonexistent').exists(),'ACCOUNT')
        apply(False)
        check(all((etc/f).read_text().splitlines()==v for f,v in rows.items()),'REPEAT')
        print('PASS dry run, dedicated nonlogin user and group, locked password, no home, other accounts unchanged, repeat safe')
    check(not root.exists(),'CLEAN')
    print('PASS only the temporary WSL root was used and it was retired')


if __name__=='__main__':
    rehearse()
