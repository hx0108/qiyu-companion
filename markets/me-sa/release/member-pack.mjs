// No installs or network access. Run npm ci separately in <output>/deps between these two steps.
import {fileURLToPath} from 'node:url'
import {dirname,join,resolve} from 'node:path'
import {lstat,mkdir,readdir,writeFile} from 'node:fs/promises'
import {fingerprint,insist,readRegular,sha} from './manifest.mjs'

const [mode,output]=process.argv.slice(2)
insist(['prepare','assemble'].includes(mode)&&output&&process.argv.length===4,'USAGE')
const source=fileURLToPath(new URL('../',import.meta.url))
const base=resolve(output),cache=join(base,'deps'),root=join(base,'member')
const write=(path,data)=>writeFile(path,data,{flag:'wx'})
const load=async path=>JSON.parse(await readRegular(path,1024*1024))
const serialize=value=>JSON.stringify(value,null,2)+'\n'
const directory=async path=>insist((await lstat(path)).isDirectory(),'UNSAFE_DIRECTORY')

// Closed runtime file lists. Installing a dependency does not grant permission to ship its tree.
const dependencies={
  pg:['LICENSE','lib/client.js','lib/connection-parameters.js','lib/connection.js','lib/defaults.js',
    'lib/index.js','lib/query.js','lib/result.js','lib/stream.js','lib/type-overrides.js','lib/utils.js',
    'lib/crypto/sasl.js','lib/crypto/utils-legacy.js','lib/crypto/utils-webcrypto.js','lib/crypto/utils.js'],
  'pg-cloudflare':['LICENSE','dist/empty.js','dist/index.js','esm/index.mjs'],
  'pg-connection-string':['LICENSE','index.js','esm/index.mjs'],
  'pg-int8':['LICENSE','index.js'],
  'pg-pool':['LICENSE','index.js','esm/index.mjs'],
  'pg-protocol':['LICENSE','dist/b.js','dist/buffer-reader.js','dist/buffer-writer.js','dist/index.js',
    'dist/messages.js','dist/parser.js','dist/serializer.js','esm/index.js'],
  'pg-types':['index.js','lib/arrayParser.js','lib/binaryParsers.js','lib/builtins.js','lib/textParsers.js'],
  pgpass:['lib/helper.js','lib/index.js'],
  'postgres-array':['license','index.js'],
  'postgres-bytea':['license','index.js'],
  'postgres-date':['license','index.js'],
  'postgres-interval':['license','index.js'],
  xtend:['LICENSE','immutable.js','mutable.js'],
  svix:['dist/index.mjs'],
  standardwebhooks:['LICENSE','dist/THIRD_PARTY_LICENSES','dist/index.mjs','dist/ed25519-D7gSYHqp.mjs']
}
const project={
  release:['member-start.mjs','member-authorization.mjs','member-socket.mjs','manifest.mjs','site-host.mjs'],
  src:['activity','age-provider','age','chat-input','consent','content','data','erasure','identity','luna-chat',
    'luna-runtime','luna','mail-attempts','member-edge','member-https','member-listener','member-retention','member-site','member-transports','names',
    'outbox','pilot-disclosure','policy','preferences','registered-identity','registered-mail','resend-feedback','resend-mail','rights',
    'sa-application','sa-ingress','service','site-host','turns','verification-mail'].map(name=>name+'.mjs'),
  web:['member.html','member.css','member.mjs','samarna.png','scenes.webp','oasis.webp','welcome-scenes.webp','welcome-oasis.webp']
}

const lock=await load(join(source,'package-lock.json'))
const pkg=await load(join(source,'package.json'))
insist(pkg.dependencies.pg==='8.13.0'&&Object.keys(pkg.dependencies).length===1&&
  pkg.devDependencies.svix==='2.11.2'&&pkg.engines.node==='>=22.16.0','RUNTIME_DEPS')
const production={name:'qiyu-sa-member',private:true,version:'0.3.55',type:'module',engines:{node:pkg.engines.node},
  dependencies:{pg:pkg.dependencies.pg,svix:pkg.devDependencies.svix}}
const nodes=Object.entries(lock.packages).filter(([name,p])=>name&&
  (!p.dev||name==='node_modules/svix'||name==='node_modules/standardwebhooks'))
insist(lock.lockfileVersion===3&&nodes.length===15&&Object.keys(dependencies).length===nodes.length,'LOCK')
for(const [path,p] of nodes){
  const name=path.slice('node_modules/'.length)
  insist(path==='node_modules/'+name&&Object.hasOwn(dependencies,name)&&
    (name==='svix'||name==='standardwebhooks'?p.dev===true:!p.dev)&&!p.hasInstallScript&&!p.link&&
    /^\d+\.\d+\.\d+$/.test(p.version)&&p.resolved==='https://registry.npmjs.org/'+name+'/-/'+name+'-'+p.version+'.tgz'&&
    /^sha512-[A-Za-z0-9+/]{86}==$/.test(p.integrity)&&
    Object.keys({...p.dependencies,...p.optionalDependencies}).every(dep=>Object.hasOwn(dependencies,dep)),'LOCK')
  if(Object.hasOwn(production.dependencies,name))insist(production.dependencies[name]===p.version,'LOCK')
  delete p.dev // In-memory subset only. The project lock remains unchanged.
}
const locked={name:production.name,version:production.version,lockfileVersion:3,requires:true,
  packages:{'':production,...Object.fromEntries(nodes)}}
const manifests=[['package.json',production],['package-lock.json',locked]]

if(mode==='prepare'){
  await mkdir(base)
  await mkdir(cache)
  for(const [name,data] of manifests)await write(join(cache,name),serialize(data))
  console.log('MEMBER_LOCK_PREPARED')
}else{
  await directory(base)
  await directory(cache)
  insist((await readdir(base)).join(',')==='deps','OUTPUT_NOT_CLEAN')
  insist((await readdir(cache)).sort().join(',')==='node_modules,package-lock.json,package.json','CACHE')
  for(const [name,data] of manifests)
    insist(serialize(await load(join(cache,name)))===serialize(data),'LOCK_CHANGED')
  const modules=join(cache,'node_modules')
  await directory(modules)
  for(const name of await readdir(modules))
    insist(name==='.package-lock.json'||Object.hasOwn(dependencies,name),'UNEXPECTED_MODULE')
  await mkdir(root)
  const expected=new Map()
  async function install(name,bytes){
    insist(!expected.has(name),'DUPLICATE_FILE')
    await mkdir(dirname(join(root,name)),{recursive:true})
    await write(join(root,name),bytes)
    expected.set(name,sha(bytes))
  }
  async function copy(origin,name){
    let parent=origin
    for(const dir of name.split('/').slice(0,-1)){
      parent=join(parent,dir)
      await directory(parent)
    }
    const bytes=await readRegular(join(origin,name),4*1024*1024)
    if(!name.endsWith('.webp'))insist(!/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(bytes.toString('utf8')),'PRIVATE_KEY')
    await install(name,bytes)
  }
  for(const [name,data] of manifests)await install(name,serialize(data))
  for(const [folder,names] of Object.entries(project))
    for(const name of names)await copy(source,folder+'/'+name)
  for(const [path,p] of nodes){
    await directory(join(cache,path))
    const pkg=await load(join(cache,path,'package.json'))
    insist('node_modules/'+pkg.name===path&&pkg.version===p.version,'DEPENDENCY_MISMATCH')
    for(const file of ['package.json',...dependencies[pkg.name]])await copy(cache,path+'/'+file)
  }
  const {buildDigest,entries}=await fingerprint(root)
  insist(entries.length===expected.size&&entries.every(([name,digest])=>expected.get(name)===digest),'ARTIFACT')
  const sourceRevision=sha(JSON.stringify(entries.filter(([name])=>!name.startsWith('node_modules/'))))
  await write(join(base,'inventory.json'),serialize({sourceRevision,buildDigest,entries}))
  console.log({sourceRevision,buildDigest,files:entries.length})
}
