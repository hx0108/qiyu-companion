'use strict';

// Offline only. No source tree copy, deployment commands or environment files.
// Never write to an existing candidate, even when its manifest looks identical.
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {isBuiltin}=require('node:module');
const {execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'../../..');
const archive='output/memory-v31-release-6cf69a0e';
const previous=fs.existsSync(path.join(root,archive)) ? archive : 'apps/api/test/fixtures/email-143';
const baselineDigest='dfa42b112f2aa0cf7507c96520813c0b50ff127e6a7628dab1926bdda45f2b22';
const prefix='/api/email-pilot/app/';
const api=prefix+'api/v1/';
const largePost=['characters/imports','role-drafts'];
const patch=/^role-drafts\/[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$/;
const scripts=['run-role-creation-cleanup.js','run-deletion-ledger-replay.js'].map(s=>'apps/api/scripts/'+s);
// The shared API now imports the domestic theater. Pin only the ESM dependencies
// reviewed in release-v7/cn-inventory.json (development/story-product/ui-release.json).
// Verification must also work in the isolated container without the archived release.
const storyModules=new Map([
  ['apps/api/src/providers/email-story-provider.mjs','78e2dcf5b9c7f865554bfdda9d7207d477016d356ea56f155edc32681db55050'],
  ['apps/api/src/domain/story-v2/bookshop.mjs','f61d3b9e81e77b1067a3e6f3f30cf210170f83d4654417727dd1fa40c1f67205'],
  ['apps/api/src/domain/story-v2/engine.mjs','4e69329143b28daa44004ed1cb11bbfef6fcb4da26757371f1ed9b3e73f08e1e'],
  ['apps/api/src/domain/story-v2/input.mjs','996dbd30187fd9c6d1f378d2f4c4eb47a3107effa2eee413a61b6fec83e30ae9'],
  ['apps/api/src/domain/story-v2/model.mjs','aa3554fdc0db8b7f7c2fa6f35c5763cca3f813724ec52208fdc47aa842baed21'],
  ['apps/api/src/domain/story-v2/persona.mjs','9d60b75e8fbdba9d804f8bb5f763d6e7c868a97ee896c362e5b60cccd3d39e13'],
  ['apps/api/src/domain/story-v2/scenes.mjs','eaf7336e0b099e023149b510969ffb67ef6cda58ad70fd100ad549550a5f19a7'],
  ['apps/api/src/domain/story-v2/ticket.mjs','1a88baa16996d720afcdbb617148bffdc822139fe118e51650bec2d862e9dad0']
]);
const digest=data=>createHash('sha256').update(data).digest('hex');
const json=value=>Buffer.from(JSON.stringify(value,null,2)+'\n');
const encoded=s=>s.replaceAll('\\','/');

function target(name) {
  assert.ok(typeof name==='string' && /^output\/role-release-candidate-[a-zA-Z0-9_-]{1,90}$/.test(encoded(name)),
    'Use a new output/role-release-candidate-<version> directory');
  const output=path.join(root,'output');
  fs.mkdirSync(output,{recursive:true});
  assert.equal(fs.realpathSync(output),output,'Unsafe candidate output');
  return path.join(root,name);
}
function read(folder,relative) {
  const file=path.join(folder,relative);
  assert.ok(file.startsWith(folder+path.sep) && fs.realpathSync(file)===file && fs.lstatSync(file).isFile(),
    'Only regular local files are allowed');
  return fs.readFileSync(file);
}
function guardPath(key) {
  assert.ok(!/(?:^|\/)(?:\.|node_modules|role-stage|test\/|demo[./-])|\.(?:env|pem|key|mp3|png|dump|log)$/i.test(key),'Unexpected release path');
}
function guard(key,bytes) {
  guardPath(key);
  if(key.endsWith('.mjs')) {
    assert.ok(storyModules.has(key),'Non-runtime dependency '+key);
    assert.equal(digest(bytes),storyModules.get(key),'Story module digest mismatch '+key);
  }
  assert.ok(!/(?:-----BEGIN (?:[A-Z ]+)?PRIVATE KEY-----|(?:postgres(?:ql)?|https?):\/\/[^\s/@:]+:[^\s/@]+@|(?:sk-|AKID|LTAI)[a-zA-Z0-9_-]{24,})/.test(bytes.toString('utf8')),
    'Review possible secret in '+key);
}
function bodyLimit(method,pathname) {
  const suffix=pathname.startsWith(api) ? pathname.slice(api.length) : '';
  return (method==='POST' && largePost.includes(suffix)) || (method==='PATCH' && patch.test(suffix)) ? 65536 : 12288;
}
function gatewayPlan(js,css,extra) {
  const template=read(root,'deploy/email-pilot/business.locations.conf').toString('utf8');
  const checks=read(root,previous+'/checks.py');
  assert.equal(digest(checks),'d7d4cd175fd9f89e5c573bf7239e8237c1d6042b388f0d6fd61bc9a412c76b35','Recheck last gateway evidence');
  assert.match(template,/location \^~ \/api\/email-pilot\/app\/ \{\s*client_max_body_size 12k;/);
  assert.match(template,/characters\/imports\|role-drafts[^\n]+\n\s*client_max_body_size 64k;/);
  const destinations=[...template.matchAll(/proxy_pass http:\/\/127\.0\.0\.1:(\d+)[/;]/g)].map(m=>Number(m[1]));
  assert.ok(destinations.includes(3302) && destinations.filter(port=>port===3326).length===2,'Recheck template before describing delta');
  const business=['general API','context image deletion','image message rewrite','realtime WebSocket upgrade'];
  return {
    verifiedAgainstProduction:false,applyAutomatically:false,templateSha256:digest(template),
    archivedProxyProofSha256:digest(checks),archivedGatewayShaPrefix:'85056f149054841d',
    templateRisk:'Repository upstreams differ from the last approved four-route switch. Do not install this template.',
    business,plannedUpstream:null,
    precondition:'Compare the current approved gateway and four business locations. Preserve all other upstreams, auth, streaming and media limits.',
    bodyBytes:{ordinary:12288,longForm:65536,POST:largePost.map(s=>api+s),PATCH:'^'+api+patch.source.slice(1),
      scope:'Only approved method/path pairs. Reserve the same business upstream. Do not broaden the prefix.'},
    aliases:{[prefix]:'web/index.html',[prefix+'index.html']:'web/index.html',[prefix+'app.js']:'web/'+js,
      [prefix+js]:'web/'+js,[prefix+css]:'web/'+css,[prefix+extra]:'web/'+extra},
    authenticatedRoot:'web/index.html',anonymousRoot:'preserve existing redirect',
    retainThroughCacheWindow:['home-5c99135934f2c3f1.js','morning-album-d25f6ebae10209e7.css',extra],
    requiredChecks:['gateway configuration syntax','both app entries and signed-in root equal candidate HTML',
      'old and new hashed resources, app.js compatibility alias and service-worker cache',
      'ordinary / long UTF-8 below, at and above limit; unrelated endpoints unchanged',
      'restricted role art and /assets/role-voices/ authorization, digest, expiry and withdrawal',
      'LOGIN / SESSION REFRESH / LOGOUT, image upload, stream and realtime WebSocket']
  };
}
function sourceGraph(entry,dependencies) {
  const esbuild=require(process.env.QIYU_ESBUILD_MODULE||'esbuild');
  assert.equal(esbuild.version,'0.25.12');
  // Both deployment entrypoints use createRequire('/app/apps/api/package.json').
  // Resolve their literal api() imports against the same directory without
  // executing the business server. Fail if a dynamic entrypoint appears.
  const calls=[...entry.matchAll(/\bapi\(\s*(['"])([^'"]+)\1\s*\)/g)];
  assert.equal(calls.length,(entry.match(/\bapi\(/g)||[]).length,'Dynamic deployment import');
  const roots=new Set(scripts);
  for(const [, ,spec] of calls) {
    if(spec.startsWith('./src/')) roots.add('apps/api/'+spec.slice(2));
    else assert.ok(isBuiltin(spec)||Object.hasOwn(dependencies,spec),'Undeclared deployment import');
  }
  const result=esbuild.buildSync({
    stdin:{contents:[...roots].map(p=>'require('+JSON.stringify('./'+p)+')').join('\n'),resolveDir:root},
    absWorkingDir:root,bundle:true,platform:'node',packages:'external',metafile:true,write:false,
    treeShaking:false,logLevel:'silent'
  });
  assert.equal(result.warnings.length,0,'Review backend dependency graph warnings');
  const paths=[];
  for(const [name,input] of Object.entries(result.metafile.inputs)) {
    if(name==='<stdin>') continue;
    const file=encoded(name);
    assert.ok(/^apps\/api\/src\/[\w/-]+\.js$/.test(file)||scripts.includes(file)||storyModules.has(file),'Non-runtime dependency '+file);
    for(const item of input.imports) if(item.external) {
      assert.ok(isBuiltin(item.path)||Object.hasOwn(dependencies,item.path),'Unpinned import '+item.path);
    }
    paths.push(file);
  }
  for(const required of ['app','production/email-session-reader','providers/email-reply-providers',
    'role-creation/formal','domain/role-intro-deletion','persistence/postgres-role-creation']) {
    assert.ok(paths.includes('apps/api/src/'+required+'.js'),'Missing '+required);
  }
  return paths.sort();
}
function inventory(dir) {
  assert.equal(fs.realpathSync(dir),dir,'Unsafe candidate directory');
  const files={};
  function walk(folder) {
    for(const name of fs.readdirSync(folder).sort()) {
      const file=path.join(folder,name),relative=encoded(path.relative(dir,file));
      guardPath(relative);
      const stat=fs.lstatSync(file);
      if(stat.isDirectory()){walk(file);continue;}
      assert.ok(stat.isFile()&&!stat.isSymbolicLink(),'Unsafe inventory entry');
      if(['manifest.json','manifest.sha256'].includes(relative))continue;
      const bytes=read(dir,relative);
      guard(relative,bytes);
      files[relative]=digest(bytes);
    }
  }
  walk(dir);
  return files;
}
function verify(name) {
  const dir=target(name);
  assert.equal(fs.realpathSync(dir),dir,'Unsafe candidate directory');
  const bytes=read(dir,'manifest.json'),sha256=digest(bytes);
  assert.equal(read(dir,'manifest.sha256').toString('utf8').trim(),sha256,'Manifest digest mismatch');
  const m=JSON.parse(bytes);
  assert.equal(m.productionReady,false);
  const files=inventory(dir);
  assert.deepEqual(Object.keys(files),Object.keys(m.files),'Unexpected package inventory');
  for(const [file,hash] of Object.entries(files)) assert.equal(hash,m.files[file],'Candidate digest mismatch '+file);
  return {sha256,count:Object.keys(files).length,productionReady:false,schema:m.schema,js:m.js,css:m.css};
}
function build(name) {
  const dir=target(name);
  assert.ok(!fs.existsSync(dir),'Candidate already exists');
  const baseline=read(root,previous+'/manifest.json');
  assert.equal(digest(baseline),baselineDigest,'Archived release manifest mismatch');
  const archived=JSON.parse(baseline);
  for (const key of Object.keys(archived).filter(k=>k.startsWith('web/'))) {
    const input=previous===archive ? read(root,previous+'/'+key) :
      require('node:zlib').gunzipSync(read(root,previous+'/'+key+'.gz'));
    assert.equal(digest(input),archived[key],'Archived web input changed');
  }
  const pkg=JSON.parse(read(root,'apps/api/package.json'));
  const lock=JSON.parse(read(root,'apps/api/package-lock.json'));
  assert.deepEqual(lock.packages[''].dependencies,pkg.dependencies);
  for(const dependency of Object.values(lock.packages)) if(dependency.resolved) {
    const u=new URL(dependency.resolved);
    assert.ok(!u.username&&!u.password&&!u.search&&!u.hash&&dependency.integrity&&
      ['https://registry.npmjs.org','https://registry.npmmirror.com'].includes(u.origin),'Review dependency origin');
  }
  const entries=['open-business.js','companion-policy.js'];
  const entry=entries.map(n=>read(root,'deploy/email-pilot/'+n).toString('utf8')).join('\n');
  const sources=sourceGraph(entry,pkg.dependencies);
  fs.mkdirSync(dir);
  const write=(file,bytes)=>{
    guard(file,bytes);
    fs.mkdirSync(path.dirname(path.join(dir,file)),{recursive:true});
    fs.writeFileSync(path.join(dir,file),bytes,{flag:'wx'});
  };
  for(const file of [...sources,'apps/api/package.json','apps/api/package-lock.json'])write(file,read(root,file));
  for(const file of entries)write('apps/api/'+file,read(root,'deploy/email-pilot/'+file));
  const migration=read(root,'infra/postgres/migrations/144_role_creation.sql');
  assert.match(migration.toString('utf8'),/^BEGIN;[\s\S]*INSERT INTO schema_migrations\(migration_id\) VALUES\('144_role_creation\.sql'\);\s*COMMIT;\s*$/);
  write('sql/144_role_creation.sql',migration);
  const env={NODE_ENV:'production'};
  for(const key of ['SystemRoot','TEMP','TMP','QIYU_ESBUILD_MODULE']) if(process.env[key])env[key]=process.env[key];
  execFileSync(process.execPath,[path.join(__dirname,'build-role-creation-web.cjs'),path.join(dir,'web')],
    {cwd:root,env,windowsHide:true,timeout:60000,stdio:['ignore','pipe','pipe']});
  const web=JSON.parse(read(dir,'web/build.json')).files;
  const js=Object.keys(web).find(s=>/^home-[a-f0-9]{16}\.js$/.test(s));
  const css=Object.keys(web).find(s=>/^morning-album-[a-f0-9]{16}\.css$/.test(s));
  assert.ok(js&&css&&Object.keys(web).length===3&&web['index.html']);
  const html=read(dir,'web/index.html').toString('utf8');
  assert.equal(html.split(js).length,3);
  assert.equal(html.split(css).length,2);
  const extra='chat-attachments-95c7a22cfc4217d0.css';
  assert.ok(html.includes(prefix+extra));
  write('web/'+extra,read(root,'deploy/email-pilot/chat-attachments.css'));
  for(const file of [js,css,extra]) assert.ok(file.includes(digest(read(dir,'web/'+file)).slice(0,16)));
  const gateway=gatewayPlan(js,css,extra);
  for(const file of Object.values(gateway.aliases))assert.ok(fs.statSync(path.join(dir,file)).isFile());
  write('review/gateway-delta.json',json(gateway));
  write('review/rollback.json',json({
    approved:false,compatibleBuildSha256:null,preMigrationBackupVerified:false,restoreReplayed:false,
    migration:{file:'sql/144_role_creation.sql',requiredPrior:'complete 001-143 including 080-111 and memory 134-143',
      transaction:'single-use BEGIN/COMMIT, no rerun against partially verified schema',
      preflight:['compare migration names, executable SQL digest and dependent objects with the approved baseline',
        'verify a new independent backup and deletion ledger, rehearse restore before the switch',
        'approve database owner, role grants, lock window, dedicated cleanup login and alerts'],
      afterCommit:'No destructive downgrade. Preserve 144 and use a tested compatible build.'},
    steps:['freeze rollout and disable every new paid and write path, including adjustments',
      'drain 202 receipts and quarantine unknown charges, no automatic retry',
      'switch only to an approved compatible build preserving schema 144, read, delete, revoke and cleanup',
      'on restore replay the independent deletion ledger before opening reads, including intro deletion and paired suppression',
      'separately verify routing, existing role style, recent and old assets, old clients and account rights']
  }));
  const files=inventory(dir);
  const priorKey=file=>file.replace(/^apps\/api\//,'');
  const comparable=Object.keys(files).filter(f=>f.startsWith('apps/api/src/')||entries.includes(priorKey(f)));
  const manifest=json({
    format:'qiyu-role-candidate-v1',productionReady:false,baselineManifestSha256:baselineDigest,
    baselineSchema:143,schema:144,js,css,entrypoint:'/app/apps/api/open-business.js',
    requiredRuntime:'Node 22, production dependencies pinned by package-lock.json, reviewed runtime image required',
    builderSha256:digest(read(root,'apps/api/scripts/build-role-release.cjs')),
    webBuilderSha256:digest(read(root,'apps/api/scripts/build-role-creation-web.cjs')),
    additions:comparable.filter(file=>!Object.hasOwn(archived,priorKey(file))),
    changed:comparable.filter(file=>archived[priorKey(file)]&&archived[priorKey(file)]!==files[file]),
    missingApprovals:['release identity and live baseline','actual gateway probes','migration recovery and compatible rollback',
      'scheduled cleanup and operator alerts','approved content, licensed assets and privacy','real delivery, provider quality, capacity, budget and sign-off'],
    files
  });
  write('manifest.json',manifest);
  write('manifest.sha256',Buffer.from(digest(manifest)+'\n'));
  return verify(name);
}

if(require.main===module) {
  try {
    const args=process.argv.slice(2);
    assert.ok(args.length===1 || (args.length===2&&args[0]==='--verify'),'Expected one candidate path or --verify and a path');
    const result=args.length===1?build(args[0]):verify(args[1]);
    console.log(JSON.stringify(result));
  } catch(error) {
    console.error('Offline role candidate failed',error.code==='ERR_ASSERTION'?error.message:'Check build inputs, pinned tools and fresh output path');
    process.exitCode=1;
  }
}
module.exports={build,verify,target,bodyLimit,sourceGraph,read,guard,gatewayPlan,inventory};
