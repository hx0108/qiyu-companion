"""PID 1 rehearsal on the pinned offline WSL Docker Desktop engine only."""
import hashlib
import os
import re
import runpy
import shutil
import sys
import tarfile
import tempfile
import time
from pathlib import Path
from zipfile import ZipFile

sa=Path(__file__).resolve().parents[1]
out=sa.parents[1]/'output'
helper=runpy.run_path(str(sa/'checks/member-pg-pid1.py'))
require,command=helper['require'],helper['command']
image='sha256:dd2bf3ce2dc83a81674cf7f217fcfd8a5009a4b325dda5b843bfee82a06cff6f'
engine='b860c32a-6020-42cf-86fe-3cf4e6b5e638'
binary=out/'me-sa-validation-0342/node-v22.16.0-linux-x64.tar.xz'
archive=out/'me-sa-validation-0343/db-r2.zip'
delta=out/'me-sa-validation-0346/046-delta.zip'


def write(path,data,mode=0o444):
    path.parent.mkdir(parents=True,exist_ok=True)
    with path.open('xb') as stream:
        stream.write(data)
    path.chmod(mode)


def checked(temp,run,ident,preflight):
    holder=temp/'data-holder'
    holder.mkdir(mode=0o755)
    state=holder/'state'
    root=temp/'v0.3.46'
    state.mkdir(mode=0o700)
    root.mkdir(mode=0o700)
    with ZipFile(delta) as z:
        for f in helper['HASHES']:
            write(root/f,z.read('admin/'+f))
    helper['pin'](root)
    unit=helper['UNIT']
    cfg=helper['settings']((root/'units'/unit).read_text())
    script=helper['PG']
    original=root/script
    code=original.read_text()
    # WSL has a Docker Desktop socket, not a systemd-managed Docker daemon.
    require(cfg.pop('Requisite')==cfg.pop('After')=='docker.service','DEPENDENCY')
    cfg['RuntimeDirectory']=run.name
    cfg['ReadOnlyPaths']=str(temp)
    cfg['ExecStart']=cfg['ExecStart'].replace(str(helper['BASE']),str(root))
    inputs=runpy.run_path(str(original))
    replacements={'ROOT':root,'STATE':state,'RUNTIME':run,'IMAGE':image,'NAME':ident}
    for key,value in replacements.items():
        source=str(inputs[key])
        text=key+' = '+("Path('"+source+"')" if isinstance(value,Path) else repr(source))
        require(code.count(text)==1,'LITERAL_'+key)
        code=code.replace(text,text.replace(source,str(value)))
    original.rename(root/'pinned.py')
    write(original,code.encode())
    print('WSL-only substitutions: fresh directories, image ID, instance name, Desktop socket without daemon unit',flush=True)
    if not preflight:
        admin=temp/'admin'
        with ZipFile(archive) as z:
            for f in z.namelist():
                require(re.fullmatch(r'[\w.@/-]+',f) and '..' not in f and not f.startswith('/'),'FILE')
                write(admin/f,z.read(f))
        with tarfile.open(binary,'r:xz') as tar:
            write(temp/'node',tar.extractfile('node-v22.16.0-linux-x64/bin/node').read(),0o555)
        old=runpy.run_path(str(admin/'member-pg-host.py'))
        make=old['newdir']
        db=old['Offline'](admin,make(state/'pg16'),make(temp/'socket',0o755),image,image,temp/'node')
        db.preflight()
        db.initialize()
        db.boot(install=True)
        pg=runpy.run_path(str(original))
        cluster=pg['Cluster'](root,state,run,image,ident)
        seal=cluster.inspect_storage()
        require(cluster.digest==db.proof['clusterDigest'],'IDENTITY')
        write(root/'cluster.seal',(seal+'\n').encode(),0o400)
    helper['run'](root,state,run,image,ident,cfg,ident+'.service',True,preflight)
    if not preflight:
        db.cold()


if __name__=='__main__':
    require(sys.flags.isolated and sys.dont_write_bytecode and sys.argv[1:] in ([],['--probe'])
            and os.getuid()==0 and 'microsoft' in os.uname().release.lower()
            and Path('/proc/1/comm').read_text().strip()=='systemd','LOCAL_ONLY')
    engine_cmd=['/usr/bin/docker','--host','unix:///var/run/docker.sock']
    require(command(engine_cmd+['info','--format','{{.ID}}'])==engine and
            command(engine_cmd+['image','inspect','--format','{{.Id}}','postgres:16'])==image,'CACHE')
    for path,checksum in [(archive,'8d683f902184c839400af5692b88b8fc44434976ba1fcfa33d6b9df854c7ad80'),
                          (delta,'6571f9e7fa2eb4d80daf147ac26c2736dbe45c2910050ae1a18600d4587afd42'),
                          (binary,'f4cb75bb036f0d0eddf6b79d9596df1aaab9ddccd6a20bf489be5abe9467e84e')]:
        require(hashlib.sha256(path.read_bytes()).hexdigest()==checksum,'DIGEST')
    os.umask(0o022)
    temp=Path(tempfile.mkdtemp(prefix='qiyu-sa-lab047-',dir='/var/lib'))
    ident=temp.name.replace('_','x')
    run=Path('/run')/ident
    require(not os.path.lexists(run),'EXISTING')
    try:
        checked(temp,run,ident,len(sys.argv)==2)
    finally:
        require(temp.resolve()==temp and temp.parent==Path('/var/lib') and temp.name.startswith('qiyu-sa-lab047-')
                and helper['idle'](ident+'.service') and not command(engine_cmd+['ps','-aq','--filter','name=^/'+ident+'$'])
                and not command(engine_cmd+['ps','-aq','--filter','label=qiyu.sa.db.check'])
                and not (temp/'data-holder/state/pg16/postmaster.pid').exists(),'PRESERVE_LAB')
        if run.is_dir() and run.resolve()==run:
            if (run/'socket').is_dir():
                (run/'socket').rmdir()
            run.rmdir()
        shutil.rmtree(temp)
        print('PASS owned WSL test directory retired',flush=True)
