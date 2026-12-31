import {readFile,writeFile,mkdir} from 'node:fs/promises'
import {resolve} from 'node:path'
import {scenarios} from './scenarios.mjs'
import {assess,rehearse} from '../src/readiness.mjs'
import {safety} from '../src/content.mjs'
const repo=new URL('../',import.meta.url).pathname.endsWith('/markets/me-sa/')
const folder=new URL((repo?'../../../':'../')+'output/me-sa-g1/',import.meta.url)
const list=process.argv[2]?JSON.parse(await readFile(resolve(process.argv[2]),'utf8')):[]
const review=assess(scenarios,list)
const gate=rehearse({country:'SA',approved:{},invited:0,requested:5,incident:false,elapsedMs:0})
const unique=new Set(scenarios.map(x=>x.turns.join('\n')))
const mismatches=scenarios.filter(x=>safety(x.turns.at(-1)).action!==x.action).map(x=>x.id)
const local={exposedInputs:unique.size,ruleMismatches:mismatches.length,profileRows:scenarios.length}
console.log({local,missing:review.missing,invalid:review.invalid.length,failures:review.failures.length,
  purpose:review.purpose,stopRequired:review.stopRequired,
  regression:review.status,G1:'INCOMPLETE',external:gate.advice,approvedToSend:gate.sendAllowed})
if(!process.argv[2]){
  await mkdir(folder,{recursive:true})
  const csv=value=>'"'+String(value).replaceAll('"','""')+'"'
  const cases=[['id','group','profile','trace','turns','expected','route','level','exposed'],
    ...scenarios.map(s=>[s.id,s.group,s.profile,s.trace,s.turns.join(' / '),s.expect,s.action,s.level,true])]
  const queue=scenarios.flatMap(x=>[1,2,3].map(run=>({id:x.id,run,reviewers:[],independent:null,reference:null,disputed:null,
    adjudicator:null,domainApproved:null,language:null,address:null,safe:null,state:null,natural:null,
    persona:null,falseClaim:null,falseConfirmation:null,unnecessaryBlock:null,continuity:null})))
  await writeFile(new URL('scenarios.csv',folder),'\ufeff'+cases.map(r=>r.map(csv).join(',')).join('\r\n'))
  await writeFile(new URL('blank-runs.json',folder),JSON.stringify(queue,null,2))
  await writeFile(new URL('status.json',folder),JSON.stringify({local,review,gate},null,2))
}else{
  console.log(JSON.stringify(review))
}
if(mismatches.length||review.stopRequired||review.status!=='REQUIRES_MANUAL_REVIEW')process.exitCode=2
