// Offline only. Does not create credentials, sign, transmit, enable or contact a provider.
import {lstat,readFile,writeFile,mkdir,realpath} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {installedMember} from '../release/member-start.mjs'
import {publicDisclosure,publicPolicy} from '../src/pilot-disclosure.mjs'
import {hash} from './evidence-key.mjs'
import {publicDraft,publicLimit,reviewPublic} from './public.mjs'

const check=ok=>{if(!ok)throw Error('REFUSED')}
async function parse(path){
  const stat=await lstat(path)
  check(stat.isFile()&&stat.nlink===1&&stat.size<=65536&&await realpath(path)===path)
  return JSON.parse(await readFile(path,'utf8'))
}
async function main(){
  const [mode,dir]=process.argv.slice(2)
  check(process.argv.length===4&&['init','check'].includes(mode))
  const root=resolve(dir),runtime=join(root,'runtime'),tree=join(runtime,'member'),folder=join(root,'public')
  for(const p of [root,runtime,tree])check(await realpath(p)===p)
  const installed=await installedMember(tree),inventory=await parse(join(runtime,'inventory.json'))
  check((await parse(join(tree,'package.json'))).version==='0.3.55'&&inventory.buildDigest===installed.buildDigest&&
    installed.sourceRevision===inventory.sourceRevision&&inventory.entries.length===121&&
    (await readFile(join(tree,'src/pilot-disclosure.mjs'))).equals(await readFile(new URL('../src/pilot-disclosure.mjs',import.meta.url))))
  const fixed={market:'SA',environment:'PRODUCTION',releaseId:'sa-prod-public-055',...installed,
    schemaVersion:14,providerSet:['resend','gpt-6-luna'],policyVersion:'SA-18-v1',contentPack:hash(publicDisclosure),
    cohortDigest:hash(publicPolicy)}
  const read=name=>parse(join(folder,name+'.json'))
  if(mode==='init'){
    const manifest={...fixed,limitNano:null,issuedAt:null,expiresAt:null,bindingDigest:null,decisionDigest:null,evalReport:null}
    const {application,report}=publicDraft(manifest)
    application.owner='hexing'
    await mkdir(folder,{mode:0o700})
    for(const [name,item] of Object.entries({manifest,report,application,cohort:publicPolicy}))
      await writeFile(join(folder,name+'.json'),JSON.stringify(item),{flag:'wx',mode:0o600})
    console.log('DRAFT unsigned public, zero addresses, disabled')
    return
  }
  check(await realpath(folder)===folder)
  const m=await read('manifest'),a=await read('application'),r=await read('report')
  check(hash(await read('cohort'))===hash(publicPolicy)&&Object.keys(fixed).every(k=>hash(fixed[k])===hash(m[k])))
  const review=reviewPublic(a,m,r)
  if(!/^[0-9a-f]{64}$/.test(m.bindingDigest??''))review.reasons.push('BINDING')
  if(review.reasons.length)review.advice='HOLD'
  console.log(JSON.stringify({...review,capNanoUSD:publicLimit(r.budget),signed:false,activate:false}))
  if(review.advice==='HOLD')process.exitCode=2
}
main().catch(()=>{console.error('STOP public metadata, source drift or existing output. No activation.');process.exitCode=1})
