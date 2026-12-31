// Offline, unsigned documentation only. Never import private agreements or credentials.
import {createHash} from 'node:crypto'
import {lstat,mkdir,readFile,realpath,writeFile} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {pathToFileURL,fileURLToPath} from 'node:url'
import {publicDisclosure,publicPolicy} from '../src/pilot-disclosure.mjs'
import {installedMember} from '../release/member-start.mjs'
import {hash} from './evidence-key.mjs'
import {publicDraft} from './public.mjs'

export const materialFiles=Object.freeze({
  operatorPrivacy:'01-运营与隐私影响评估.md',
  processorsTransfers:'02-处理方与跨境传输评估.md',
  rightsResponse:'03-用户权利与事件响应.md',
  releaseChecks:'04-发布证据与恢复.md'
})
const requireOk=v=>{if(!v)throw Error('DOSSIER_REFUSED')}
const sha=b=>createHash('sha256').update(b).digest('hex')
export function materialDraft(m,docs){
  requireOk(m.releaseId==='sa-prod-public-055'&&m.contentPack===hash(publicDisclosure)&&m.cohortDigest===hash(publicPolicy)&&
    ['bindingDigest','limitNano','decisionDigest','evalReport','issuedAt','expiresAt'].every(k=>m[k]===null))
  const {application,report}=publicDraft(m)
  for(const key of Object.keys(materialFiles)){
    const bytes=docs[key]
    requireOk(Buffer.isBuffer(bytes)&&bytes.length<=131072&&new TextDecoder('utf-8',{fatal:true}).decode(bytes).startsWith('# '))
    report.records[key]=sha(bytes)
  }
  requireOk(new Set(Object.values(report.records)).size===4)
  application.owner='hexing'
  application.revocationRef='sa-public-055-stop-01'
  application.reportHash=hash(report)
  return {manifest:{...m,evalReport:hash(report),decisionDigest:hash(application)},application,report,cohort:publicPolicy}
}
async function read(path,limit=131072){
  const st=await lstat(path)
  requireOk(st.isFile()&&st.nlink===1&&st.size<=limit&&await realpath(path)===path)
  return readFile(path)
}
async function run(){
  const [mode,dir]=process.argv.slice(2)
  requireOk(process.argv.length===4&&['prepare','verify'].includes(mode))
  const root=resolve(dir),runtime=join(root,'runtime'),out=join(root,'public')
  for(const p of [root,runtime,join(runtime,'member')])requireOk(await realpath(p)===p)
  const inventory=await read(join(runtime,'inventory.json'))
  requireOk(sha(inventory)==='b1bce4052a30be0265fef929c82c9f294b90cbc6cf684f6909ce68b9b6753302')
  const installed=await installedMember(join(runtime,'member')),spec=JSON.parse(inventory)
  requireOk(spec.entries.length===121&&spec.sourceRevision===installed.sourceRevision&&spec.buildDigest===installed.buildDigest)
  const docs={}
  for(const [k,file] of Object.entries(materialFiles))
    docs[k]=await read(fileURLToPath(new URL('../docs/公开发布055/'+file,import.meta.url)))
  const pack=materialDraft({market:'SA',environment:'PRODUCTION',releaseId:'sa-prod-public-055',...installed,
    schemaVersion:14,providerSet:['resend','gpt-6-luna'],policyVersion:'SA-18-v1',contentPack:hash(publicDisclosure),
    cohortDigest:hash(publicPolicy),limitNano:null,issuedAt:null,expiresAt:null,bindingDigest:null,decisionDigest:null,evalReport:null},docs)
  if(mode==='prepare')await mkdir(out,{mode:0o700})
  requireOk(await realpath(out)===out)
  for(const [name,data] of Object.entries(pack)){
    const file=join(out,name+'.json'),bytes=Buffer.from(JSON.stringify(data))
    if(mode==='prepare')await writeFile(file,bytes,{mode:0o600,flag:'wx'})
    requireOk(bytes.equals(await read(file)))
  }
  console.log(JSON.stringify({matchedFiles:4,report:hash(pack.report),status:'DRAFT',approved:false,signed:false,activate:false}))
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url)
  run().catch(()=>{console.error('STOP missing or modified material, candidate drift or unsafe path. No signing.');process.exitCode=1})
