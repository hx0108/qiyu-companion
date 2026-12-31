"""Only imported from the local WSL opening drill against its fresh temporary cluster."""
import os
import runpy
import threading
import time
from pathlib import Path


def exercise(sa, temp, db, write, require):
    require('microsoft' in os.uname().release.lower() and temp.parent==Path('/tmp')
            and temp.name.startswith('qiyu-sa-044-') and temp/'pg16'==db.data, 'fixture')
    pg = runpy.run_path(str(sa/'release/member-pg-service.py'))
    code=temp/'service'
    code.mkdir(mode=0o700)
    for name,body in [('passwd',pg['PASSWD']),('group',pg['GROUP']),
                      ('member-pg-ready.sql',(sa/'release/member-pg-ready.sql').read_bytes())]:
        write(code/name,body)
    def cluster():
        return pg['Cluster'](code,temp,temp/'run',db.pg,'qiyu-sa-test-'+db.tag)

    def denied(action,category):
        try:
            action()
        except pg['Rejected'] as error:
            require(str(error)==category,'unexpected refusal '+str(error))
            print('PASS refusal',category,flush=True)
            return
        raise RuntimeError('expected '+category)

    current=cluster()
    sealed=current.inspect_storage()
    require(db.proof['clusterDigest']==current.digest,'wrong cluster')
    seal=code/'cluster.seal'
    write(seal, b'0'*64+b'\n',0o400)
    denied(current.verify,'CLUSTER')
    seal.write_bytes((sealed+'\n').encode())
    current.verify()
    marker=current.sock/'foreign'
    write(marker,b'unrelated')
    denied(current.sockets,'SOCKET_BUSY')
    require(marker.read_bytes()==b'unrelated','must preserve foreign file')
    # Only remove the marker we created in this disposable lab.
    marker.unlink()
    for phase in ('first','restart'):
        op=cluster()
        stop=threading.Event()
        started=time.monotonic()
        events=[]
        def notify(event):
            events.append(event)
            if event!='READY=1':
                return
            print('PASS',phase,'SQL readiness ms',round((time.monotonic()-started)*1000),flush=True)
            with pg_lock_conflict(pg,temp,denied):
                op.validate('running')
            old=op.sql
            try:
                op.sql=old.replace("current_database()='qiyu_sa_member'","current_database()='other'")
                require(old!=op.sql,'negative control')
                denied(op.sql_check,'SQL')
            finally:
                op.sql=old
            db.stage=phase
            db.sock=op.sock
            db.admin(False)
            op.sql_check()
            stop.set()
        op.serve(stop,notify)
        require(events==['READY=1','STOPPING=1'] and op.ident is None,'lifecycle')
        db.stopped()
        print('PASS',phase,'owned container removed and socket drained',flush=True)
        if phase=='first':
            # Simulate a volatile /run being replaced, only in our own folder.
            op.sock.rmdir()
            op.runtime.rmdir()
    require(cluster().inspect_storage()==sealed,'cold identity changed')
    print('PASS clean shutdown, identity and configuration unchanged',flush=True)


def pg_lock_conflict(pg,temp,denied):
    from contextlib import nullcontext
    def again():
        with pg['locked'](temp):
            raise RuntimeError('concurrent service')
    denied(again,'LOCKED')
    return nullcontext()
