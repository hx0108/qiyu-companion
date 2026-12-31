// Paired synthetic member service checks. Never sends mail, opens network
// connections or reads environment secrets. One session role per transaction.
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {fileURLToPath} from 'node:url'
import {withStoryComparisonMembers} from './story-member-local.mjs'
import {quantiles} from './load-pairs.mjs'
import {decision} from '../src/consent.mjs'
import {createService} from '../src/service.mjs'
import {memberStories,storyReady} from '../src/story/store.mjs'
import {one,transaction} from '../src/data.mjs'

const variants=['private','shared','story']
const orders=[[0,1,2],[1,2,0],[2,0,1],[2,1,0],[0,2,1],[1,0,2]]
const inputs=[
  ['en','A calm morning.','en'],
  ['ar','صباح هادئ.','ar-SA'],
  ['mixed','صباح calm.','ar-SA']
]
const stats=xs=>({...quantiles(xs),peak:+Math.max(...xs).toFixed(3)})
const count=72
const sample=async({stores,auth,admin,sessions})=>{
  await storyReady(stores.app)
  // Count app SQL only. The total timer also includes the session lookup.
  let trace
  const statements=new Map()
  const db={async connect(){
    const t=performance.now()
    const c=await stores.app.connect()
    if(trace)trace.wait.push(performance.now()-t)
    return {release:()=>c.release(),async query(...args){
      const start=performance.now()
      const r=await c.query(...args)
      if(trace){
        trace.sql++
        const elapsed=performance.now()-start
        trace.driver+=elapsed
        trace.longest=Math.max(trace.longest,elapsed)
        if(args[0].startsWith('select p.template,p.self_style,d.')){
          trace.shared=args[0].includes('sa.story_quota')
          trace.counterMs=elapsed
          statements.set(trace.shared?'shared':'private',args)
        }
      }
      return r
    }}
  }}
  const generate=async data=>{
    trace.sends++
    assert.equal(data.preferences.length,0)
    trace.payload=data
    return {text:data.language==='ar'?'أنا أسمعك.':'I hear you.',inputTokens:200}
  }
  const channel={market:'sa',live:false,async generate(_,request){
    trace.sends++
    assert.ok(request.example?.line)
    return request.example
  }}
  const common={stores:{...stores,app:db},auth,allowAgeDeclaration:true,generate}
  const before=createService(common)
  const after=createService({...common,storyB2:{memberStories,channel}})
  const rooms=[]
  for(let i=0;i<sessions.length;i++){
    const token=sessions[i],engine=i===0?before:after
    const write=(name,body)=>engine.write(token,name,body,randomUUID())
    await write('declareAge',{version:'SA-18-v1',adult:true,locale:'en'})
    await write('consent',decision('SERVICE',true,0,'en'))
    await write('character',{template:'leen'})
    if(i<2)rooms.push((await write('thread',{mode:'NO_MEMORY'})).id)
  }
  const api=async(path,body,expected=200)=>{
    const res=await after.story({session:sessions[2],key:body?.id??randomUUID(),
      locale:'en',path,body,method:body?'POST':'GET'})
    assert.equal(res.status,expected)
    return res.body
  }
  const {version,notice}=(await api('/stories')).consent
  await api('/story-consents',{expected:0,allowed:true,locale:'en',version,notice})
  const {lineId}=await api('/story-roots',{storyKey:'star',revision:1,storyConsentRevision:1,personaVersion:1},201)
  const path='/story-lines/'+lineId
  const rows=[]
  for(let i=0;i<count;i++){
    const [language,text,locale]=inputs[(i+Math.floor(i/6))%3]
    const row={language}
    for(const j of orders[i%orders.length]){
      const id=randomUUID()
      trace={sends:0,sql:0,driver:0,wait:[],longest:0}
      const start=performance.now()
      if(j===2){
        const result=await api(path+'/turns',{id,kind:'TEXT',expectedVersion:i+1,settingsRevision:1,uiLocale:locale,text})
        trace.ms=performance.now()-start
        assert.equal(result.state,'COMMITTED')
        assert.equal(result.chargedRounds,1)
        assert.equal(result.version,i+2)
        const read=performance.now()
        const state=await api(path)
        row.read=performance.now()-read
        assert.ok(state.lines.some(l=>l.turnId===result.id&&l.who==='ta'))
        assert.equal(state.remaining,99-i)
        assert.equal(state.stage,1)
      }else{
        const result=await (j?after:before).send(sessions[j],{id,text,thread:rooms[j],language:locale})
        trace.ms=performance.now()-start
        assert.equal(result.state,'COMMITTED')
        assert.equal(result.id,id)
        assert.equal(trace.shared,!!j)
        assert.equal(trace.payload.history.length,Math.min(6,i)*2)
        assert.ok(trace.counterMs>0)
      }
      assert.equal(trace.sends,1)
      row[variants[j]]=trace
      trace=null
    }
    assert.deepEqual(row.private.payload,row.shared.payload)
    delete row.private.payload
    delete row.shared.payload
    row.delta=row.story.ms-row.shared.ms
    rows.push(row)
  }
  const ledger=await one(admin,`select
    (select count(*)::int from sa.turns where state='COMMITTED') as chats,
    count(*) filter(where charged)::int as stories,count(*) filter(where not charged)::int as holds from sa.story_quota`)
  assert.deepEqual(ledger,{chats:2*count,stories:count,holds:0})
  // Inspect the two read-only counters separately, after the timed section.
  const plans={}
  for(const [name,[sql,args]] of statements){
    assert.ok(sql.startsWith('select p.template,p.self_style,d.'))
    const session=await auth.session(sessions[name==='private'?0:1])
    const plan=await transaction(stores.app,session.owner,c=>one(c,'explain (analyze, buffers, format json) '+sql,args))
    const clean=p=>({node:p['Node Type'],relation:p['Relation Name'],index:p['Index Name'],rows:p['Actual Rows'],
      hit:p['Shared Hit Blocks'],read:p['Shared Read Blocks'],children:(p.Plans??[]).map(clean)})
    plans[name]=clean(plan['QUERY PLAN'][0].Plan)
  }
  assert.deepEqual(Object.keys(plans).sort(),['private','shared'])
  // No credentials, messages, SQL or parameters leave the sample process.
  console.log(JSON.stringify({ledger,plans,rows}))
}
if(process.argv[2]==='--sample'&&process.argv.length===3){
  await withStoryComparisonMembers(sample)
}else{
  assert.equal(process.argv.length,2)
  // Five independent stores, fresh Node process for each, never concurrent.
  const batches=Array.from({length:5},()=>JSON.parse(execFileSync(process.execPath,
    [fileURLToPath(import.meta.url),'--sample'],{encoding:'utf8',windowsHide:true})))
  const rows=batches.flatMap(x=>x.rows)
  assert.equal(rows.length,5*count)
  const summarize=list=>{
    const result={}
    for(const key of variants){
      const group=list.map(x=>x[key])
      const field=k=>stats(group.map(x=>x[k]))
      result[key]={ms:field('ms'),appSql:field('sql'),driver:field('driver'),
        slowest:field('longest'),wait:stats(group.flatMap(x=>x.wait)),
        ...(key==='story'?{read:stats(list.map(x=>x.read))}:{counter:field('counterMs')})}
    }
    return {...result,pairedDeltaMs:stats(list.map(x=>x.delta)),
      privateP95ChangePct:+((result.shared.ms.p95/result.private.ms.p95-1)*100).toFixed(3)}
  }
  console.log(JSON.stringify({batches:batches.map(b=>({ledger:b.ledger,plans:b.plans,summary:summarize(b.rows)})),
    all:summarize(rows),cold:summarize(batches.map(x=>x.rows[0])),warm:summarize(batches.flatMap(x=>x.rows.slice(1))),
    languages:Object.fromEntries(inputs.map(([lang])=>[lang,summarize(rows.filter(r=>r.language===lang))]))}))
}
