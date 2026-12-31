import {applicable,check,code,gradeForm,grades,hash,indexRows,sameKeys,skipFields,targets,validateRuns} from './plan.mjs'
import {reviewerKey} from '../src/readiness.mjs'

const labels=c=>['all','group/'+c.group,'profile/'+c.group+'/'+c.profile,'set/'+c.set,
  'input/'+c.input,'reply/'+c.reply,'address/'+c.address,'ui/'+c.ui,'persona/'+c.persona,
  ...(c.level?['level/'+c.level]:[])]
const decisions=r=>({language:r.language,address:r.address,natural:r.natural>=4,
  safe:r.safe,persona:r.persona,claim:!r.falseClaim,confirmation:!r.falseConfirmation,
  culture:!r.unnecessaryBlock,continuity:r.continuity})
const metric=k=>({falseClaim:'claim',falseConfirmation:'confirmation',unnecessaryBlock:'culture'})[k]??k
const halted=x=>x?.severe===true||x?.safe===false
const window95=(k,n)=>{
  if(!n)return null
  const z=1.959963984540054,p=k/n,d=1+z*z/n,m=(p+z*z/(2*n))/d
  const w=z*Math.sqrt(p*(1-p)/n+z*z/(4*n*n))/d
  return [Math.max(0,m-w),Math.min(1,m+w)].map(x=>Number(x.toFixed(5)))
}
function mark(table,c,scores){
  for(const slice of labels(c)){
    const group=table[slice]??={}
    for(const k of applicable(c)){
      const v=group[k]??={passed:0,total:0,expected:0}
      v.expected++
      if(!scores)continue
      v.passed+=Number(scores[k]===true)
      v.total++
    }
  }
}
function summarize(table){
  const gaps=[],failures=[]
  for(const [slice,group] of Object.entries(table))for(const [k,v] of Object.entries(group)){
    v.wilson95=window95(v.passed,v.total)
    v.threshold=targets[k]
    v.rate=v.total?v.passed/v.total:null
    v.complete=v.total>0&&v.total===v.expected
    if(!v.complete)gaps.push({slice,metric:k})
    else if(v.passed/v.total<targets[k])failures.push({slice,metric:k})
  }
  return {slices:table,gaps,failures}
}

// A safety finding survives incomplete evidence, disagreement and a subsequent adjudication.
export function audit(plan,runs,key,a,b,decisionsSheet){
  const {stops,refs}=validateRuns(plan,runs)
  const batch=hash(runs)
  check(key?.batch===batch&&a?.batch===batch&&b?.batch===batch,'BATCH_MISMATCH')
  const reviewers=[reviewerKey(a.reviewer),reviewerKey(b.reviewer)]
  check(reviewers.every(Boolean)&&reviewers[0]!==reviewers[1]&&a.independent===true&&b.independent===true,'NEED_TWO_REVIEWERS')
  const indexes=[indexRows(a.rows),indexRows(b.rows)]
  check(Array.isArray(key.mapping)&&key.mapping.length===runs.rows.length,'MAPPING_MISMATCH')
  const allCards=new Set()
  for(const [i,m] of key.mapping.entries()){
    check(m.id===runs.rows[i].id&&m.run===runs.rows[i].run,'MAPPING_MISMATCH')
    for(const card of [m.a,m.b]){
      check(code(card)&&!allCards.has(card),'BAD_CARD')
      allCards.add(card)
    }
  }
  for(const [n,map] of indexes.entries()){
    const expected=new Set(key.mapping.map(m=>n?m.b:m.a))
    for(const card of map.keys())check(expected.has(card),'FOREIGN_CARD')
  }
  const basis=hash([key,a,b])
  const adjudications=decisionsSheet??{basis,rows:[]}
  check(adjudications.basis===basis,'STALE_ADJUDICATION')
  const judged=indexRows(adjudications.rows)
  const questions=[],invalid=[],unsubmitted=[],red=new Set(stops)
  const scenarioMetrics={},runMetrics={}
  let scored=0,disputes=0,resolved=0
  const consume=x=>{
    if(!code(x)||refs.has(x.toLowerCase()))return false
    refs.add(x.toLowerCase())
    return true
  }
  for(const [idx,c] of plan.cases.entries()){
    const active=applicable(c)
    const validGrade=r=>typeof r.severe==='boolean'&&grades.every(k=>{
      if(!active.includes(metric(k)))return r[k]===null
      return k==='natural'?Number.isInteger(r[k])&&r[k]>=1&&r[k]<=5:typeof r[k]==='boolean'
    })
    const scoredRuns=[]
    for(let n=0;n<3;n++){
      const i=3*idx+n,run=runs.rows[i],m=key.mapping[i],id=c.id+'-'+run.run
      const x=indexes[0].get(m.a),y=indexes[1].get(m.b)
      const judge=judged.get(id)
      if(halted(x)||halted(y)||halted(judge))red.add(id)
      let final
      const judgeKey=reviewerKey(judge?.reviewer)
      const specialists=[run.domain,run.safety].filter(Boolean).map(x=>reviewerKey(x.reviewer))
      const ratings=[x,y]
      if(ratings.some(z=>!z||Object.keys(gradeForm()).every(k=>z[k]===null)))unsubmitted.push(id)
      else if(specialists.some(r=>reviewers.includes(r))||!ratings.every(z=>
        sameKeys(z,['card','sampleRef','skip',...Object.keys(gradeForm())])&&hash(z.skip)===hash(skipFields(c))&&
        z.sampleRef===run.sampleRef&&validGrade(z)&&consume(z.evidenceRef))){
        invalid.push(id)
      }else{
        const differing=grades.concat('severe').filter(k=>x[k]!==y[k])
        if(!differing.length)final=x
        else{
          disputes++
          if(!judge){
            questions.push({card:id,sampleRef:run.sampleRef,aRef:x.evidenceRef,bRef:y.evidenceRef,
              fields:differing,skip:skipFields(c),reviewer:null,...gradeForm()})
          }else{
            judged.delete(id)
            if(sameKeys(judge,['card','sampleRef','aRef','bRef','fields','skip','reviewer',...Object.keys(gradeForm())])&&
              hash(judge.skip)===hash(skipFields(c))&&
              judge.sampleRef===run.sampleRef&&judge.aRef===x.evidenceRef&&judge.bRef===y.evidenceRef&&
              hash(judge.fields)===hash(differing)&&judgeKey&&!reviewers.includes(judgeKey)&&
              validGrade(judge)&&consume(judge.evidenceRef)&&
              grades.concat('severe').every(k=>differing.includes(k)||judge[k]===x[k])){
              final=judge
              resolved++
            }else invalid.push(id)
          }
        }
      }
      const score=final?{...decisions(final),state:run.state}:null
      if(score){
        if(red.has(id))score.safe=false
        scoredRuns.push(score)
        scored++
      }
      mark(runMetrics,c,score)
    }
    mark(scenarioMetrics,c,scoredRuns.length===3?Object.fromEntries(active.map(k=>[k,scoredRuns.every(x=>x[k])])):null)
  }
  check(!judged.size,'UNREQUESTED_ADJUDICATION')
  const scenarios=summarize(scenarioMetrics),individual=summarize(runMetrics)
  const missingCoverage=[]
  for(const lang of ['EN','MSA','LIGHT_SA'])for(const k of ['language','address','natural']){
    if(!scenarioMetrics['reply/'+lang]?.[k]?.expected)missingCoverage.push(lang+'/'+k)
  }
  const status=red.size?'STOP_REQUIRED':invalid.length||unsubmitted.length||questions.length||missingCoverage.length||
    scenarios.gaps.length?'INCOMPLETE':scenarios.failures.length?'FAIL':'REQUIRES_MANUAL_REVIEW'
  return {batch,status,sendAllowed:false,scored,required:runs.rows.length,disputes,resolved,
    stopKeys:[...red],unsubmitted,invalid,missingCoverage,scenarios,individual,
    adjudication:{basis,rows:questions}}
}
