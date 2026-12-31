import tempfile,statistics
a='6d730de0cfc7cd26'
b='5c99135934f2c3f1'
app='/api/email-pilot/app/'
host='qiyu.qualisense.top'
js='home-'+b+'.js'
html='interactions-'+b+'.html'
orig=(web/('interactions-'+a+'.html')).read_bytes()
next_html=(d/'web/index.html').read_bytes()
beforefile=d/'nginx-before.conf'
dump=d/'before-134.dump'
assert orig.replace(a.encode(),b.encode())==next_html
assert sha((d/'web'/js).read_bytes()).startswith(b)
def configuration(raw):
 assert sha(raw)==prior
 t=raw.decode()
 assert t.count('interactions-'+a+'.html')==1 and b not in t
 t=t.replace('interactions-'+a+'.html',html)
 alias,=[line for line in t.splitlines() if line.strip().startswith('location = '+app+'app.js ')]
 rule,=[line for line in t.splitlines() if line.strip().startswith('location = '+app+'home-'+a+'.js ')]
 assert alias.count(a)==1 and rule.count(a)==2
 t=t.replace(alias,alias.replace(a,b)).replace(rule,rule+'\n'+rule.replace(a,b))
 assert ':3341' not in t
 for port in [3318,3326]:
  old_proxy='proxy_pass http://127.0.0.1:'+str(port)
  assert t.count(old_proxy)==2
  t=t.replace(old_proxy,'proxy_pass http://127.0.0.1:3341')
 assert t.count('proxy_pass http://127.0.0.1:3341')==4
 return t.encode()
def save(path,content,perm=0o600):
 if path.exists():
  assert path.resolve()==path and path.read_bytes()==content and path.stat().st_mode&0o777==perm
  return
 with tempfile.NamedTemporaryFile(dir=path.parent,delete=False) as f:
  tmp=P(f.name); f.write(content); f.flush(); os.fsync(f.fileno())
 try:
  tmp.chmod(perm)
  os.link(tmp,path)
 finally:tmp.unlink()
def swap(expected,replacement):
 with tempfile.NamedTemporaryFile(dir=cfg.parent,delete=False) as f:
  tmp=P(f.name);f.write(replacement);f.flush();os.fsync(f.fileno())
 try:
  shutil.copymode(cfg,tmp)
  assert cfg.read_bytes()==expected and cfg.stat().st_uid==0
  os.replace(tmp,cfg)
 finally:tmp.unlink(missing_ok=True)
def reload():
 run('nginx','-t')
 run('nginx','-s','reload')
def fetch(path,code=200,port=None,cookie=False):
 args=['curl','--noproxy','*','--max-time','7','-sS','-w','\n%{http_code} %{time_starttransfer}']
 if port:base='http://127.0.0.1:'+str(port)
 else:
  args+=['--resolve',host+':443:127.0.0.1']
  base='https://'+host
 if cookie:args+=['-H','Cookie: qiyu_returning=1']
 body,metrics=run(*args,base+path,timeout=10).rsplit(b'\n',1)
 status,ttfb=metrics.split()
 assert int(status)==code,(path,port,status,code)
 return body,float(ttfb)*1000
def checkapi(updated,port=None):
 base=('' if port else app.rstrip('/'))+'/api/v1/'
 t=json.loads(fetch(base+'trial-access',port=port)[0])
 assert t['public_profile']=='email-companion' and t['authentication']=='email-otp' and t['payment']=='disabled'
 for path,code in [('home-bootstrap',401),('privacy/automatic-memory',401),('relationship-assets/11111111-1111-4111-8111-111111111111/deletion-impact',401 if updated else 404),('admin/accounts',404)]:
  assert 'error' in json.loads(fetch(base+path,code,port)[0])
 return {k:t[k] for k in ['public_profile','authentication','payment','voice_call_enabled','realtime_call','enabled']}
def shell(updated):
 expect=next_html if updated else orig
 for _ in range(18):
  if fetch(app)[0]==expect:break
  time.sleep(.35)
 else:raise RuntimeError('unexpected shell')
 assert fetch('/',cookie=True)[0]==fetch(app+'index.html')[0]==expect
 assert fetch('/',302)[0] is not None
 fetch('/health')
 name='home-'+(b if updated else a)+'.js'
 assert fetch(app+name)[0]==fetch(app+'app.js')[0]==(web/name).read_bytes()
 assert sha((web/name).read_bytes()).startswith(b if updated else a)
 assert fetch(app+'home-'+a+'.js')[0]==(web/('home-'+a+'.js')).read_bytes()
def measure():
 return {name:round(statistics.median(fetch(path)[1] for i in range(7)),2) for name,path in [('shell',app),('access',app+'api/v1/trial-access')]}
def mem():
 return int(re.search(r'MemAvailable:\s+(\d+)',P('/proc/meminfo').read_text())[1])//1024
def database():
 ids=inspectdb('select migration_id from schema_migrations order by migration_id').splitlines()
 assert len(ids) in (133,143) and ids[132]=='133_private_reply_reading.sql'
 if len(ids)==143:assert ids[133:]==sorted(p.name for p in (d/'sql').glob('*.sql'))
 return len(ids)
def isolation():
 receipt=json.loads((d/'isolation.json').read_bytes())
 assert receipt['passed'] and receipt['probe']==probe_sha and receipt['source']==sha((d/'manifest.json').read_bytes())
 assert receipt['flags']==flags and receipt['migration']==sha(upgrade().encode())
def ports():
 return docker('ps','-a','--format','{{.Names}}').decode().splitlines()
def checks():
 assert all(info(n)['State']['Running'] for n in [source,old])
 run('nginx','-t')
 print('resources',mem(),'MiB available',shutil.disk_usage('/').free//1024**2,'MiB disk',flush=True)
def candidate():
 c=info(new)
 assert c['State']['Running'] and c['Image']==image and c['Config']['User']=='qiyu'
 assert c['RestartCount']==0
 assert {k for k in c['NetworkSettings']['Networks']}=={'qiyu-email-private','qiyu-email-egress'}
 assert c['NetworkSettings']['Ports']['3000/tcp']==[{'HostIp':'127.0.0.1','HostPort':'3341'}]
 assert c['HostConfig']['ReadonlyRootfs'] and all(not v['RW'] for v in c['Mounts'])
 assert {v['Source'] for v in c['Mounts']}=={str(d/name) for name in ['src','open-business.js','companion-policy.js']}
 env=dict(v.split('=',1) for v in c['Config']['Env'])
 assert all(env.get(k)==v for k,v in flags.items())
 fetch('/health',port=3341)
 assert checkapi(True,3341)==checkapi(False,3318)
 print('candidate healthy, local-only; auth, payment, realtime unchanged; memory preview requires login',flush=True)
