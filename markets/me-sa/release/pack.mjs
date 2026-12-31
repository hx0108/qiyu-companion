// Prepare a new directory. npm ci must be run separately against the locked, runtime-only subset.
import {fileURLToPath} from 'node:url'
import {join,resolve} from 'node:path'
import {mkdir,writeFile,readdir,lstat} from 'node:fs/promises'
import {fingerprint,readRegular,insist,sha} from './manifest.mjs'

const [mode,output]=process.argv.slice(2)
insist(['prepare','assemble'].includes(mode)&&output&&process.argv.length===4,'USAGE')
const base=resolve(output),cache=join(base,'deps'),root=join(base,'stage')
const src=fileURLToPath(new URL('.',import.meta.url))
const load=async p=>JSON.parse(await readRegular(p,1024*1024))
const write=(p,bytes)=>writeFile(p,bytes,{flag:'wx'})
const lock=await load(join(src,'..','package-lock.json'))
const pkg=await load(join(src,'..','package.json'))
insist(pkg.dependencies.pg==='8.13.0'&&Object.keys(pkg.dependencies).length===1,'RUNTIME_DEPS')
const production={name:'qiyu-sa-stage',private:true,version:'0.3.19',type:'module',engines:pkg.engines,dependencies:pkg.dependencies}
const nodes=Object.entries(lock.packages).filter(([name,p])=>name&&!p.dev)
insist(nodes.length===13&&nodes.every(([name,p])=>/^node_modules\/[a-z0-9-]+$/.test(name)&&
  p.resolved.startsWith('https://registry.npmjs.org/')&&p.integrity.startsWith('sha512-')&&!p.hasInstallScript),'LOCK')
const locked={name:production.name,version:production.version,lockfileVersion:3,requires:true,
  packages:{'':production,...Object.fromEntries(nodes)}}
const serialize=obj=>JSON.stringify(obj,null,2)+'\n'
if(mode==='prepare'){
  await mkdir(base)
  await mkdir(cache)
  await write(join(cache,'package.json'),serialize(production))
  await write(join(cache,'package-lock.json'),serialize(locked))
  console.log('RUNTIME_LOCK_PREPARED')
}else{
  insist((await lstat(cache)).isDirectory(),'CACHE')
  for(const [name,obj] of [['package.json',production],['package-lock.json',locked]])
    insist(serialize(await load(join(cache,name)))===serialize(obj),'LOCK_CHANGED')
  await mkdir(root)
  const files=['start.mjs','manifest.mjs','gateway.mjs','schema.sql','assets.mjs']
  for(const name of files)await write(join(root,name),await readRegular(join(src,name),1024*1024))
  await write(join(root,'site-host.mjs'),await readRegular(join(src,'..','src','site-host.mjs'),16384))
  await mkdir(join(root,'preview'))
  for(const name of ['index.html','style.css','app.mjs','samarna.png','scenes.webp','oasis.webp']){
    let bytes=await readRegular(join(src,'..','web',name),1024*1024)
    if(name==='app.mjs'){
      let code=bytes.toString('utf8')
      for(const [from,to] of [['LOCAL_SYNTHETIC','STAGING'],['qiyu-me-sa-local','qiyu-me-sa-stage'],
        ['Local preview','Private preview'],['معاينة محلية','معاينة خاصة']]){
        insist(code.split(from).length===2,'PREVIEW_SOURCE')
        code=code.replace(from,to)
      }
      bytes=Buffer.from(code)
    }
    await write(join(root,'preview',name),bytes)
  }
  await write(join(root,'package.json'),serialize(production))
  await write(join(root,'package-lock.json'),serialize(locked))
  async function copy(dir){
    const raw=join(cache,dir)
    insist((await lstat(raw)).isDirectory(),'UNSAFE_MODULE')
    for(const name of await readdir(raw)){
      if(/^(tests?|__tests__|fixtures?|examples?|docs?|benchmarks?)$/i.test(name)||/(\.|^)test\.js$/.test(name))continue
      const p=join(raw,name),stat=await lstat(p)
      insist(!stat.isSymbolicLink(),'UNSAFE_MODULE')
      if(stat.isDirectory())await copy(join(dir,name))
      else if(/^(?:license(?:\.md)?|package\.json|[a-zA-Z0-9._-]+\.m?js)$/i.test(name)){
        await mkdir(join(root,dir),{recursive:true})
        await write(join(root,dir,name),await readRegular(p,4*1024*1024))
      }
    }
  }
  insist((await lstat(join(cache,'node_modules'))).isDirectory(),'UNSAFE_MODULE')
  for(const [dir,p] of nodes){
    const module=await load(join(cache,dir,'package.json'))
    insist(module.version===p.version&&'node_modules/'+module.name===dir,'DEPENDENCY_MISMATCH')
    await copy(dir)
  }
  const {buildDigest,entries}=await fingerprint(root)
  const sourceRevision=sha(JSON.stringify(entries.filter(([name])=>!name.startsWith('node_modules/'))))
  await write(join(base,'inventory.json'),serialize({sourceRevision,buildDigest,entries}))
  console.log({sourceRevision,buildDigest,files:entries.length})
}
