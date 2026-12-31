// Entrypoint for the dedicated stage package only. No configuration from application .env files.
import {dirname,isAbsolute,relative,join} from 'node:path'
import {realpath,lstat} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import {insist,sha,authenticate,readRegular,fingerprint} from './manifest.mjs'

const here=dirname(fileURLToPath(import.meta.url))
async function boot(){
  insist(process.argv.length===4&&process.execArgv.length===0&&
    !Object.keys(process.env).some(k=>/^(PG|NODE_OPTIONS$|NODE_PATH$|NODE_TLS_|NODE_EXTRA_CA_CERTS$|DATABASE_URL$|OPENAI_|QIYU_)/i.test(k)),'AMBIENT')
  const dirs=await Promise.all([here,...process.argv.slice(2)].map(async dir=>{
    insist(isAbsolute(dir)&&(await lstat(dir)).isDirectory(),'PATH')
    return realpath(dir)
  }))
  for(const a of dirs)for(const b of dirs)if(a!==b){
    const d=relative(a,b)
    insist(isAbsolute(d)||d==='..'||d.startsWith('../')||d.startsWith('..\\'),'PATH')
  }
  insist(new Set(dirs).size===3,'PATH')
  const [root,trust,signatures]=dirs
  const load=(name,size=4096)=>readRegular(join(trust,name),size)
  const data=await readRegular(join(signatures,'manifest.json'),4096)
  const signature=await readRegular(join(signatures,'manifest.sig'),64)
  const key=await load('release.pub')
  const binding=JSON.parse(await load('binding.json'))
  const manifest=authenticate({data,signature,key,binding,installed:(await fingerprint(root)).buildDigest,now:Date.now()})
  const [dbCA,assetCA]=await Promise.all([load('db-ca.pem',32768),load('asset-ca.pem',32768)])
  insist(binding.dbCA===sha(dbCA)&&binding.assetCA===sha(assetCA),'TRUST')
  const path=join(trust,'db-password')
  if(process.platform!=='win32')insist(((await lstat(path)).mode&0o077)===0,'PERMISSIONS')
  const password=(await load('db-password',512)).toString('utf8').replace(/\r?\n$/,'')
  insist(/^[\x21-\x7e]{32,256}$/.test(password),'CREDENTIAL')
  const {openGateway}=await import('./gateway.mjs')
  const {close}=await openGateway({binding,manifest,stamp:sha(data),assetCA,dbCA,password})
  const stop=()=>close().catch(()=>{console.error('STAGE_SHUTDOWN_FAILED');process.exitCode=1})
  process.once('SIGINT',stop)
  process.once('SIGTERM',stop)
  if(process.send)process.on('message',async message=>{
    if(message==='STOP'){await stop();process.disconnect()}
  })
  console.log('STAGING_RESTRICTED')
}
boot().catch(()=>{
  // Never serialize provider, TLS, driver, filesystem or configuration exceptions.
  console.error('STAGE_START_REFUSED')
  process.exitCode=2
})
