// Offline first-five paperwork only. No email addresses, keys or signatures.
import {lstat,mkdir,readFile,realpath,writeFile} from 'node:fs/promises'
import {resolve,join} from 'node:path'
import {hash} from './evidence-key.mjs'
import {reviewSolo,soloDraft} from './release.mjs'
import {validDisclosure,pilotDisclosure} from '../src/pilot-disclosure.mjs'
import {installedMember} from '../release/member-start.mjs'

const check=value=>{if(!value)throw Error('INPUT')}
async function main(){
  const [mode,folder]=process.argv.slice(2)
  check(process.argv.length===4&&['init','check'].includes(mode)&&folder)
  const root=resolve(folder),dir=join(root,'pilot')
  const safe=async(path,folder=false)=>{
    const stat=await lstat(path)
    check(!stat.isSymbolicLink()&&await realpath(path)===path&&
      (folder?stat.isDirectory():stat.isFile()&&stat.nlink===1&&stat.size<=65536))
  }
  await safe(root,true)
  const runtime=join(root,'runtime'),tree=join(runtime,'member')
  await safe(runtime,true)
  await safe(tree,true)
  const inventory=join(runtime,'inventory.json')
  await safe(inventory)
  const meta=JSON.parse(await readFile(inventory,'utf8'))
  const build=await installedMember(tree)
  check(build.buildDigest===meta.buildDigest&&build.sourceRevision===meta.sourceRevision&&
    validDisclosure(pilotDisclosure)&&
    (await readFile(join(tree,'src/pilot-disclosure.mjs'))).equals(await readFile(new URL('../src/pilot-disclosure.mjs',import.meta.url))))
  const contentPack=hash(pilotDisclosure)
  if(mode==='init'){
    await mkdir(dir,{mode:0o700})
    const manifest={market:'SA',environment:'PRODUCTION',releaseId:'sa-prod-solo-052',...build,
      schemaVersion:14,providerSet:['resend','gpt-6-luna'],policyVersion:'SA-18-v1',contentPack,
      evalReport:null,bindingDigest:null,decisionDigest:null,cohortDigest:null,
      limitNano:1000000000,issuedAt:null,expiresAt:null}
    const {application,report}=soloDraft(manifest)
    application.owner='hexing'
    for(const [name,data] of Object.entries({application,report,manifest}))
      await writeFile(join(dir,name+'.json'),JSON.stringify(data),{mode:0o600,flag:'wx'})
    console.log('DRAFT created, unsigned, no cohort, no approval, no delivery')
    return
  }
  await safe(dir,true)
  const read=async name=>{
    const path=join(dir,name+'.json')
    await safe(path)
    return JSON.parse(await readFile(path,'utf8'))
  }
  const m=await read('manifest'),a=await read('application'),r=await read('report')
  check(m.market==='SA'&&m.environment==='PRODUCTION'&&m.releaseId==='sa-prod-solo-052'&&
    m.schemaVersion===14&&m.policyVersion==='SA-18-v1'&&JSON.stringify(m.providerSet)==='["resend","gpt-6-luna"]'&&
    m.buildDigest===build.buildDigest&&m.sourceRevision===build.sourceRevision&&m.contentPack===contentPack)
  const result=reviewSolo(a,m,r)
  if(typeof m.bindingDigest!=='string'||!/^([0-9a-f]{64})$/.test(m.bindingDigest)){
    result.reasons.push('BINDING')
    result.advice='HOLD'
  }
  console.log(JSON.stringify(result))
  if(result.advice==='HOLD')process.exitCode=2
}
main().catch(()=>{console.error('STOP. Check the build, path and records. Existing files were not replaced.');process.exitCode=1})
