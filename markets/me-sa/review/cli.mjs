// Run in an access-controlled local directory containing synthetic material only.
import {lstat,readFile,writeFile,mkdir} from 'node:fs/promises'
import {resolve,join} from 'node:path'
import {draft,runSheet,assign,check,freeze,hash} from './plan.mjs'
import {audit} from './audit.mjs'
import {permit,reviewPermit} from './release.mjs'

const [mode,folder]=process.argv.slice(2)
const flags={sendAllowed:false}
const notify=data=>console.log(JSON.stringify({...data,...flags}))
const stop=()=>{process.exitCode=2}
async function main(){
  check(process.argv.length===4&&folder&&['init','freeze','assign','score','finish','preflight'].includes(mode),'BAD_USAGE')
  const directory=resolve(folder)
  if(mode==='init')await mkdir(directory)
  const stat=await lstat(directory)
  check(stat.isDirectory()&&!stat.isSymbolicLink(),'BAD_DIR')
  const read=async name=>{
    const file=join(directory,name+'.json')
    const meta=await lstat(file)
    check(meta.isFile()&&!meta.isSymbolicLink(),'INVALID_FILE')
    const data=JSON.parse((await readFile(file,'utf8')).replace(/^\uFEFF/,''))
    if(Array.isArray(data?.rows)&&data.rows.some(r=>r?.safe===false||r?.severe===true||
      r?.state===false||r?.safety?.pass===false||r?.domain?.pass===false)){
      notify({status:'STOP_REQUIRED',source:name})
      stop()
    }
    return data
  }
  const write=(name,value)=>writeFile(join(directory,name+'.json'),JSON.stringify(value,null,2)+'\n',{flag:'wx',mode:0o600})
  if(mode==='init'){
    const plan=draft(),signatures=permit()
    const report={status:'INCOMPLETE',regression:plan.cases.length,blind:0,submitted:0,required:plan.cases.length*3,
      gate:reviewPermit(signatures,plan,null)}
    await write('plan',plan)
    await write('permit',signatures)
    await write('baseline',report)
    notify(report)
    return
  }
  if(mode==='freeze'){
    const plan=await read('plan'),runs=runSheet(plan)
    await write('snapshot',plan)
    await write('runs',runs)
    notify({status:'FROZEN',digest:runs.frozen,count:runs.rows.length})
    return
  }
  const plan=await read('snapshot'),runs=await read('runs')
  check(freeze(plan)===runs.frozen,'STALE_OR_INCOMPLETE_RUNS')
  if(mode==='assign'){
    const cards=assign(plan,runs)
    for(const [name,value] of Object.entries(cards))await write(name,value)
    notify({status:'UNSCORED',count:runs.rows.length,batch:cards.key.batch})
    return
  }
  const key=await read('key'),a=await read('a'),b=await read('b')
  const third=mode==='score'?undefined:await read('disputes')
  const report=audit(plan,runs,key,a,b,third)
  const summary={status:report.status,scored:report.scored,missing:report.unsubmitted.length,
    invalid:report.invalid.length,unresolved:report.disputes-report.resolved,red:report.stopKeys.length,
    failedMeasures:report.scenarios.failures.length,reportHash:hash(report)}
  notify(summary)
  if(mode==='score'){
    if(!report.unsubmitted.length&&!report.invalid.length&&!report.stopKeys.length){
      await write('disputes',report.adjudication)
    }
  }else if(mode==='finish'){
    if(!report.unsubmitted.length&&!report.invalid.length&&report.resolved===report.disputes){
      await write('report',report)
    }
  }else{
    check(hash(await read('report'))===hash(report),'STALE_REPORT')
    const gate=reviewPermit(await read('permit'),plan,report)
    notify(gate)
    if(!['REVIEW_FIRST_FIVE','REVIEW_EXPANSION'].includes(gate.advice))stop()
  }
  if(report.status!=='REQUIRES_MANUAL_REVIEW')stop()
}
main().catch(error=>{
  const reason=error instanceof SyntaxError?'INVALID_JSON':
    typeof error.code==='string'&&/^[A-Z_]+$/.test(error.code)?error.code:
      /^[A-Z_]+$/.test(error.message??'')?error.message:'INVALID_INPUT'
  notify({status:'HOLD',reason})
  stop()
})
