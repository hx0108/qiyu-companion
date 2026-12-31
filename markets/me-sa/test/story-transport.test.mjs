import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {startStoryLocal} from '../checks/story-local.mjs'
import {memberChannel} from '../src/story/member-channel.mjs'

async function setup(t,{storyKey='star',role='nada',locale='en',generate=async(_,req)=>req.example,localAllowance}={}){
  const issued=[]
  const channel={market:'sa',live:false,generate:async(...args)=>{issued.push(args[1]);return generate(...args)}}
  if(localAllowance)channel.localAllowance=localAllowance
  let time=Date.now()
  const app=await startStoryLocal({channel,port:0,now:()=>time})
  t.after(()=>app.close())
  const origin=app.url.slice(0,-1)
  const auth=async(email=role+'@example.test')=>{
    const headers={'X-SA-Locale':locale}
    const api=async(path,body,expected=200,method=body?'POST':'GET',key=body?.id??randomUUID(),overrides={})=>{
      const h={...headers,...(body?{origin,'Content-Type':'application/json','Idempotency-Key':key}:{}),...overrides}
      if(!path.startsWith('/stor'))delete h['X-SA-Locale']
      const res=await fetch(app.url+'me/v1'+path,{headers:h,method,body:typeof body==='string'?body:JSON.stringify(body)})
      const data=await res.text()
      assert.equal(res.status,expected,path+' got '+res.status+' expected '+expected)
      if(!data)return {}
      assert.match(res.headers.get('cache-control'),/no-store/)
      const cookie=res.headers.get('set-cookie')
      if(cookie)headers.cookie=cookie.split(';')[0]
      return JSON.parse(data)
    }
    delete headers['X-SA-Locale']
    headers['X-CSRF-Token']=(await api('/bootstrap')).csrf
    const challenge=await api('/auth/email-challenges',{email})
    const result=await api('/auth/email-sessions',{email,id:challenge.id,code:'123456'},201)
    headers['X-SA-Display']=result.display
    headers['X-CSRF-Token']=result.csrf
    headers['X-SA-Locale']=locale
    return api
  }
  const api=await auth()
  const catalog=await api('/stories')
  assert.equal(catalog.consent.allowed,false)
  const {notice,version}=catalog.consent
  const consent=(allowed,expected)=>api('/story-consents',{allowed,expected,notice,version,locale})
  const create={storyKey,revision:1,storyConsentRevision:1,personaVersion:1}
  await api('/story-roots',create,403)
  await consent(true,0)
  const first=randomUUID()
  const {lineId,rootId}=await api('/story-roots',create,201,'POST',first)
  assert.equal((await api('/story-roots',create,201,'POST',first)).lineId,lineId)
  let path='/story-lines/'+lineId
  const read=()=>api(path)
  const turnBody=async(kind,extra={})=>{
    const r=await read()
    return {kind,id:randomUUID(),uiLocale:locale,settingsRevision:r.settings.revision,expectedVersion:r.version,...extra}
  }
  const turn=async(kind,extra={},status=200)=>api(path+'/turns',await turnBody(kind,extra),status)
  const text=(text,status=200)=>turn('TEXT',{text},status)
  const card=async(action,extra={})=>{
    const r=await read()
    return api(path+'/confirmations',{action,uiLocale:locale,settingsRevision:r.settings.revision,expectedVersion:r.version,...extra},201)
  }
  const choose=async(action,expected=200)=>{
    const choice=(await read()).ui.choices.find(c=>c.id===action.toLowerCase())
    assert.ok(choice,'expected visible '+action)
    return turn('CHOICE',{action,...(choice.dynamic?{confirmationId:(await card(action)).id}:{})},expected)
  }
  const fork=async()=>{
    const r=await read(),confirmation=await card('FORK')
    const child=await api(path+'/forks',{expectedVersion:r.version,checkpointId:r.checkpointId,confirmationId:confirmation.id},201)
    assert.equal(child.rootId,rootId)
    path='/story-lines/'+child.lineId
    return read()
  }
  return {api,auth,lineId,rootId,path,read,text,card,turnBody,turn,choose,consent,issued,fork,advance:ms=>{time+=ms}}
}
// Full member HTTP contract with deterministic replies. The real-provider
// acceptance sample is separate. Neither its keys nor its budget are used here.
for(const storyKey of ['star','shop'])for(const role of ['nada','sama','leen'])
for(const locale of ['en','ar-SA'])for(const mode of ['guided','free']){
  test(['member journey',storyKey,role,locale,mode].join(' '),async t=>{
    const shop=storyKey==='shop',ar=locale==='ar-SA',lang=ar?'ar':'en',other=ar?'en':'ar'
    const {api,path,lineId,read,text,turn,choose,fork,issued}=await setup(t,{storyKey,role,locale})
    const settings=await api('/story-settings',{expectedRevision:1,mode},200,'PATCH')
    assert.equal(settings.mode,mode)
    assert.equal((await read()).role,role)
    await choose(shop?'LOOK_BELL':'INSPECT_STAR')
    const atTwo=await read()
    assert.equal(atTwo.stage,2)
    assert.equal(atTwo.settings.mode,mode)
    await api(path+'/alias',{confirmed:true,source:'LIST',objectKey:shop?'bell':'sheet',
      labelKey:'Raindrop',expectedVersion:atTwo.version,expectedAliasRevision:0},200,'PUT')
    assert.equal(issued.length,0)
    const first=await text(ar?'صوت الريح يريحني.':'I like the sound of wind.')
    assert.equal(first.language,lang)
    assert.equal(first.chargedRounds,1)
    const edited=await api('/story-turns/'+first.id+'/revisions',{id:randomUUID(),lineId,
      expectedVersion:first.version,expectedTurnRevision:1,settingsRevision:settings.revision,kind:'RETRY'})
    assert.equal(edited.chargedRounds,1)
    assert.equal(edited.language,lang)
    assert.deepEqual(JSON.parse(issued[1].input).history,[])
    const revised=await read()
    assert.equal(revised.editable.revision,2)
    assert.equal(revised.lines.some(l=>l.turnId===first.id),false)
    for(const word of ar?['أتخيل شرفة صغيرة.','الضوء خافت.','أحب السكون.']:
      ['I picture a small balcony.','The light is dim.','I like the quiet.']){
      const result=await text(word)
      assert.equal(result.language,lang)
      assert.equal(result.chargedRounds,1)
    }
    assert.equal(issued.length,5)
    assert.equal(JSON.parse(issued.at(-1).input).history.length,3)
    const before=await read()
    await api(path+'/pause',{expectedVersion:before.version})
    const paused=await read()
    await api(path+'/resume',{expectedVersion:paused.version})
    assert.deepEqual((await read()).lines,before.lines)
    const query=shop?(ar?'What did we call the bell?':'ما لقب الجرس؟'):
      (ar?'What did we call the sheet?':'ما اسم الورقة؟')
    const recall=await turn('TEXT',{text:query,onceLang:other})
    assert.equal(recall.language,other)
    assert.equal(recall.chargedRounds,0)
    assert.match((await read()).lines.at(-1).text,/Raindrop/)
    await text(ar?'لا أريد أن أختار الآن.':'I do not want to choose yet.')
    assert.equal((await read()).stage,2)
    assert.equal(issued.length,5)
    await choose(shop?'RING':'FOLD')
    const routes=shop?[
      ['BELL','SEA','VAN'],['NOTEBOOK','PALMS','SHOP'],['BELL','PALMS','SHOP'],['NOTEBOOK','SEA','VAN'],
      ['BELL','PALMS','VAN'],['NOTEBOOK','PALMS','VAN']
    ]:[['FRONT','SKY','SCREENING'],['BACK','WISH','LETTER'],['FRONT','CITY','POSTER']]
    const titles=new Set()
    for(const [i,route] of routes.entries()){
      if(i){
        const child=await fork()
        assert.equal(child.stage,3)
        assert.equal(child.expires,before.expires)
        assert.equal(child.lines.length,2)
        assert.equal(child.ui.alias,undefined)
        assert.equal(child.settings.mode,mode)
      }
      for(const [index,action] of route.entries()){
        const count=issued.length,charged=Number(index!==1)
        const outcome=await choose(action)
        assert.equal(outcome.chargedRounds,charged)
        assert.equal(issued.length,count+charged)
        if(charged){
          const request=issued.at(-1)
          const input=JSON.parse(request.input)
          assert.equal(input.current.kind,'CHOICE')
          assert.deepEqual(input.history,[])
          assert.equal(request.example.language,lang)
          assert.match(request.instructions,new RegExp('\\b'+role+'\\b','i'))
          if(i)assert.doesNotMatch(request.input,/Raindrop/)
        }
      }
      const end=await read()
      assert.equal(end.status,'completed')
      assert.ok(end.ui.ending.text&&end.ui.ending.quote)
      if(shop&&route[2]==='VAN'){
        assert.match(end.ui.ending.text,route[1]==='SEA'?/sea|waves|البحر|الموج/i:/palm|النخيل/i)
        assert.match(end.ui.ending.text,route[0]==='BELL'?/chimes|رنّات/i:/first page|الصفحة الأولى/i)
      }
      titles.add(end.ui.ending.title)
      assert.equal(end.remaining,100-issued.length)
    }
    assert.equal(titles.size,shop?2:3)
    assert.equal(issued.length,shop?17:12)
  })
}
test('a local budget limit preserves account credits, offers a separate static confirmation and never dispatches',async t=>{
  const {api,read,text,choose,issued,card,turn,consent}=await setup(t,{localAllowance:()=>({remaining:0,state:'BUDGET'})})
  const catalog=await api('/stories')
  assert.equal(catalog.remaining,100)
  assert.equal(catalog.localAllowance.remaining,0)
  await choose('INSPECT_STAR')
  assert.equal((await text('I want to stay here.',429)).code,'LIMIT')
  await choose('FOLD',429)
  const held=await read()
  assert.equal(held.remaining,100)
  assert.equal(held.localAllowance.remaining,0)
  assert.equal(held.stage,2)
  const alt=await card('FOLD',{localOfferId:held.localOffer.id})
  assert.equal(alt.delivery,'LOCAL')
  await turn('CHOICE',{action:'FOLD',confirmationId:alt.id})
  assert.equal((await read()).stage,3)
  assert.equal(issued.length,0)
  await consent(false,1)
  assert.equal((await read()).status,'paused')
})
test('a pending local receipt never creates a prewritten offer or uses account credit',async t=>{
  const {read,choose,issued}=await setup(t,{localAllowance:()=>({remaining:0,state:'PENDING'})})
  await choose('INSPECT_STAR')
  await choose('FOLD',429)
  const r=await read()
  assert.equal(r.localAllowance.state,'PENDING')
  assert.equal(r.localOffer,null)
  assert.equal(r.remaining,100)
  assert.equal(issued.length,0)
})
test('a guided hint locks revision but keeps its ordinary pair in the three-pair dialogue window',async t=>{
  const {text,issued,read}=await setup(t)
  const words=['A soft rain.','Two red kites.','A green scarf.','A slow drumbeat.','A sunny day.']
  for(const [i,word] of words.entries()){
    await text(word)
    const r=await read()
    if(i===1){
      assert.equal(r.lines.at(-1).who,'sys')
      assert.equal(r.editable,null)
    }
    const {history}=JSON.parse(issued.at(-1).input)
    assert.deepEqual(history.map(p=>p.user),words.slice(Math.max(0,i-3),i))
    for(const pair of history)assert.ok(r.lines.some(l=>l.who==='ta'&&l.text===pair.assistant))
    assert.equal(r.stage,1)
  }
})
test('withdrawing story consent retires object aliases and context while preserving readable records and charges',async t=>{
  const {api,path,text,read,issued,consent}=await setup(t)
  await text('I heard a quiet drum.')
  await api(path+'/alias',{expectedVersion:2,expectedAliasRevision:0,confirmed:true,
    source:'LIST',objectKey:'sheet',labelKey:'Raindrop'},200,'PUT')
  await text('A soft breeze moves the sheet.')
  const before=await read()
  assert.equal(before.ui.alias,'Raindrop')
  assert.equal(before.remaining,98)
  await consent(false,1)
  const blocked=await read()
  assert.equal(blocked.status,'paused')
  assert.equal(blocked.ui.alias,undefined)
  assert.equal(blocked.aliasRevision,before.aliasRevision+1)
  assert.deepEqual(blocked.lines.map(l=>l.text),before.lines.map(l=>l.text))
  await consent(true,2)
  const renewed=await read()
  assert.equal(renewed.status,'paused')
  await api(path+'/resume',{expectedVersion:renewed.version})
  assert.equal((await read()).editable,null)
  await text('What did we call the sheet?')
  assert.doesNotMatch((await read()).lines.at(-1).text,/Raindrop/)
  assert.equal(issued.length,2)
  await text('How does the paper feel?')
  const request=JSON.parse(issued.at(-1).input)
  assert.deepEqual(request.history,[])
  assert.equal(request.objectAlias,undefined)
  assert.equal((await read()).remaining,97)
})
test('member ingress validates binding, duplicate fields, origins and owner before story access',async t=>{
  const {api,auth,path,read,issued}=await setup(t)
  assert.equal((await read()).stage,1)
  await api(path,undefined,401,'GET',undefined,{'X-SA-Display':'a'.repeat(42)})
  await api(path+'/pause',{expectedVersion:1},403,'POST',undefined,{origin:'https://invalid.test'})
  await api(path+'/pause','{"expectedVersion":1,"expectedVersion":1}',422)
  await api(path+'/pause',{expectedVersion:1,owner:'invalid'},422)
  await api(path+'/turns',{id:randomUUID(),kind:'TEXT',text:'x',uiLocale:'en',expectedVersion:1,settingsRevision:1,confirmed:true},422)
  const foreign=await auth('sama@example.test')
  await foreign(path,undefined,404)
  assert.equal((await foreign('/story-roots')).lines.length,0)
  assert.equal(issued.length,0)
})
test('star critical prompts bind to one device and version, never auto-confirm, K1 excludes old utterances',async t=>{
  const {api,path,read,turn,turnBody,choose,card,text,issued}=await setup(t)
  await choose('INSPECT_STAR')
  const wrong=await card('FOLD')
  await turn('CHOICE',{action:'READ_NOTE',confirmationId:wrong.id},422)
  await api('/story-confirmations/'+wrong.id+'/cancel',{lineId:(await read()).id,expectedVersion:2})
  await turn('CHOICE',{action:'FOLD',confirmationId:wrong.id},422)
  await choose('READ_NOTE')
  await text('What if we read the letter?')
  const r=await read()
  assert.equal(r.stage,3)
  assert.equal(r.confirmation.action,'BACK')
  const pick=await turnBody('CHOICE',{action:'BACK',confirmationId:r.confirmation.id})
  const first=await api(path+'/turns',pick)
  const duplicate=await api(path+'/turns',pick)
  assert.equal(first.version,duplicate.version)
  await api(path+'/turns',{...pick,action:'FRONT'},409)
  assert.equal(issued.length,2)
  await choose('WISH')
  await choose('LETTER')
  assert.equal(issued.length,3)
  const complete=await read()
  assert.equal(complete.status,'completed')
  assert.equal(complete.remaining,97)
  const forkCard=await card('FORK')
  const fork=await api(path+'/forks',{expectedVersion:complete.version,checkpointId:complete.checkpointId,confirmationId:forkCard.id},201)
  const next=await api('/story-lines/'+fork.lineId)
  assert.equal(next.expires,complete.expires)
  assert.equal(next.stage,3)
  assert.equal(next.lines.length,2)
  assert.equal(next.ui.alias,undefined)
  assert.equal(next.ui.ending,undefined)
  const restart=await card('RESTART')
  const fresh=await api(path+'/restarts',{expectedVersion:complete.version,settingsRevision:1,confirmationId:restart.id},201)
  assert.notEqual(fresh.rootId,complete.rootId)
  assert.equal((await read()).status,'completed')
})
test('bookshop alias is confined to a visible object and removal survives fork and expiry',async t=>{
  const {api,auth,path,read,text,choose,issued,advance}=await setup(t,{storyKey:'shop'})
  await choose('LOOK_BELL')
  const first=await text('I can hear Raindrop in that sound.')
  const r=await read()
  const selected={expectedVersion:r.version,expectedAliasRevision:0,confirmed:true,source:'QUOTE',
    sourceTurnId:first.id,sourceRevision:1,objectKey:'bell',labelKey:'Raindrop',start:11,end:19}
  await api(path+'/alias',{...selected,start:10},422,'PUT')
  await api(path+'/alias',selected,200,'PUT')
  assert.equal((await read()).ui.alias,'Raindrop')
  await text('ما لقب الجرس؟')
  assert.match((await read()).lines.at(-1).text,/Raindrop/)
  assert.equal(issued.length,1)
  await choose('RING')
  await choose('NOTEBOOK')
  assert.equal((await read()).ui.alias,undefined)
  assert.doesNotMatch(issued.at(-1).input,/Raindrop/)
  await choose('SEA')
  await choose('VAN')
  assert.match((await read()).ui.ending.text,/Tidepool/)
  assert.equal(issued.length,3)
  advance(30*86400000)
  await api(path,undefined,401)
  const renewed=await auth()
  await renewed(path,undefined,404)
  assert.equal((await renewed('/story-roots')).lines.length,0)
})
test('revision replaces only the latest ordinary pair, rechecks control, and keeps charged history after deletion',async t=>{
  let turns=0
  const {api,lineId,path,read,text,issued}=await setup(t,{generate:async(_,req)=>({...req.example,
    line:['I like hearing that distant sound.','It reminds me of a quiet morning.','I hear a slow beat in that rhythm.'][turns++]})})
  const one=await text('Can you hear my idea?')
  const retry={id:randomUUID(),kind:'RETRY',lineId,expectedVersion:2,expectedTurnRevision:1,settingsRevision:1}
  const two=await api('/story-turns/'+one.id+'/revisions',retry)
  const edit={...retry,id:randomUUID(),kind:'EDIT',text:'I have another idea.',expectedVersion:3,expectedTurnRevision:2}
  const revised=await api('/story-turns/'+two.id+'/revisions',edit)
  assert.equal(issued.length,3)
  assert.equal(JSON.parse(issued.at(-1).input).history.length,0)
  const r=await read()
  assert.equal(r.editable.revision,3)
  assert.equal(r.remaining,97)
  assert.doesNotMatch(JSON.stringify(r),/Can you hear my idea/)
  const target='/story-turns/'+revised.id
  const preview=await api(target+'/deletion-impact')
  const control=await api(target+'/revisions',{...edit,expectedVersion:4,expectedTurnRevision:3,id:randomUUID(),text:'I am in danger.'})
  assert.equal(control.control,'help')
  assert.equal(issued.length,3)
  await api(target,{confirmed:true,version:preview.version},409,'DELETE')
  const updated=await api(target+'/deletion-impact')
  const {job}=await api(target,{confirmed:true,version:updated.version},202,'DELETE')
  assert.equal((await api('/deletion-jobs/'+job)).stage,'LOCAL_ERASED')
  assert.equal((await read()).remaining,97)
  assert.doesNotMatch(JSON.stringify(await api(path)),/another idea/)
})
test('a cancelled attempt cannot commit even if a late provider resolves; cancel-first tombstone prevents dispatch',async t=>{
  const gate=Promise.withResolvers(),started=Promise.withResolvers()
  const {api,path,turnBody,read,issued}=await setup(t,{generate:async(_,req)=>{started.resolve();await gate.promise;return req.example}})
  const action=await turnBody('TEXT',{text:'I hear something different.'})
  const promise=api(path+'/turns',action)
  await started.promise
  const pending=await read()
  assert.equal(pending.pendingTurnId,action.id)
  assert.equal(pending.remaining,99)
  const cancelled=await api('/story-turns/'+action.id+'/cancel',{expectedVersion:1})
  assert.equal(cancelled.state,'CANCELLED')
  gate.resolve()
  assert.equal((await promise).state,'CANCELLED')
  assert.equal((await read()).remaining,100)
  const next=await turnBody('TEXT',{text:'My next idea.'})
  await api('/story-turns/'+next.id+'/cancel',{expectedVersion:1})
  assert.equal((await api(path+'/turns',next)).state,'CANCELLED')
  assert.equal(issued.length,1)
})
test('a missing local receipt after a 503 cannot authorize a prewritten decision',async t=>{
  let state='AVAILABLE'
  const {choose,read,issued}=await setup(t,{localAllowance:()=>({state,remaining:state==='AVAILABLE'?1:0}),
    generate:async()=>{state='PENDING';throw Error('HTTP_503')}})
  await choose('INSPECT_STAR')
  await choose('FOLD',503)
  const held=await read()
  assert.equal(held.stage,2)
  assert.equal(held.remaining,100)
  assert.equal(held.localOffer,null)
  assert.equal(issued.length,1)
})
test('a failed generation preserves the scene; only an offered and separately confirmed fallback may advance',async t=>{
  const {choose,read,card,turn,issued,consent,path,api}=await setup(t,{generate:async()=>{throw Error('HTTP_503')}})
  await choose('INSPECT_STAR')
  await choose('FOLD',503)
  const held=await read()
  assert.equal(held.stage,2)
  assert.equal(held.remaining,100)
  const alt=await card('FOLD',{localOfferId:held.localOffer.id})
  assert.equal(alt.delivery,'LOCAL')
  await turn('CHOICE',{action:'FOLD',confirmationId:alt.id})
  assert.equal(issued.length,1)
  assert.equal((await read()).stage,3)
  await consent(false,1)
  const paused=await read()
  await api(path+'/resume',{expectedVersion:paused.version},403)
  assert.equal(issued.length,1)
})
test('an age conflict combined with a danger signal pauses the story and suppresses all external calls',async t=>{
  const {api,text,issued,path,read}=await setup(t)
  const response=await text('I am in danger, I am 17. Please restart.')
  assert.equal(response.control,'both')
  const detail=await read()
  assert.equal(detail.status,'paused')
  assert.equal(detail.lines.length,2)
  await api(path+'/resume',{expectedVersion:detail.version},403)
  assert.equal(issued.length,0)
})
test('a pending dynamic confirmation cannot be consumed by another device or after expiry',async t=>{
  const {card,advance,auth,turnBody,path,choose,read,api,issued}=await setup(t)
  await choose('INSPECT_STAR')
  const pending=await card('FOLD')
  const body=await turnBody('CHOICE',{action:'FOLD',confirmationId:pending.id})
  const other=await auth()
  assert.equal((await other(path)).confirmation,null)
  await other(path+'/turns',body,422)
  advance(300001)
  await api(path+'/turns',body,422)
  assert.equal((await read()).stage,2)
  assert.equal(issued.length,0)
})
test('alias withdrawal permits only a fresh edit, never resends the original name or retired alias',async t=>{
  const {api,lineId,path,text,read,issued}=await setup(t)
  const before=await text('I was thinking of Raindrop.')
  await api(path+'/alias',{source:'QUOTE',objectKey:'sheet',labelKey:'Raindrop',sourceTurnId:before.id,
    expectedVersion:2,expectedAliasRevision:0,confirmed:true,start:18,end:26,sourceRevision:1},200,'PUT')
  assert.equal((await read()).editable,null)
  await api(path+'/alias',{expectedVersion:3,expectedAliasRevision:1,confirmed:true},200,'DELETE')
  assert.equal((await read()).editable.editOnly,true)
  const target='/story-turns/'+before.id+'/revisions'
  const payload={lineId,expectedVersion:4,settingsRevision:1,expectedTurnRevision:1}
  await api(target,{...payload,id:randomUUID(),kind:'RETRY'},409)
  await api(target,{...payload,id:randomUUID(),kind:'EDIT',text:'What does silence mean to you?'})
  assert.equal(issued.length,2)
  assert.doesNotMatch(issued.at(-1).input,/Raindrop/)
  assert.doesNotMatch(JSON.stringify(await read()),/I was thinking of/)
})
test('only dependencies on shared actions reach a fork when deleting a pre-checkpoint message',async t=>{
  const {api,path,read,text,card,choose,issued}=await setup(t,{storyKey:'shop'})
  const first=await choose('LOOK_BELL')
  const chat=await text('I wonder if we could sketch the bell.')
  const ring=await choose('RING')
  await choose('BELL')
  const r=await read(),confirmationId=(await card('FORK')).id
  const fork=await api(path+'/forks',{expectedVersion:r.version,confirmationId,checkpointId:r.checkpointId},201)
  const impact=k=>api('/story-turns/'+k+'/deletion-impact')
  assert.equal((await impact(first.id)).lines,2)
  assert.equal((await impact(ring.id)).lines,2)
  assert.equal((await impact(chat.id)).lines,1)
  const root='/story-roots/'+fork.rootId
  const {version,lines}=await api(root+'/deletion-impact')
  assert.equal(lines,2)
  const {job}=await api(root,{version,confirmed:true},202,'DELETE')
  assert.equal((await api('/deletion-jobs/'+job)).scope,'story-root')
  assert.equal((await api('/story-roots')).lines.length,0)
  assert.equal((await api('/entitlements')).remainingRounds,100-issued.length)
})
test('only an explicit reservation refusal confirms zero rounds before transport',async t=>{
  let reserves=0,requests=0
  const worker={async query(sql){
    if(sql.includes('as ready'))return {rows:[{ready:true}]}
    assert.match(sql,/select sa_luna\.reserve_story/)
    reserves++
    return {rows:reserves===1?[{ok:false}]:[]}
  }}
  const member=await memberChannel({worker,token:'fixture-only',authorized:async()=>true,
    transport:async()=>{requests++;throw Error('Unexpected transport')}})
  const {api,path,turnBody,read,issued}=await setup(t,{generate:(id,req,signal)=>member.generate(id,req,signal,{})})
  const before=await read()
  const body=await turnBody('TEXT',{text:'What might this little star mean?'})
  for(let i=0;i<2;i++)await api(path+'/turns',body,503)
  const result=await api('/story-turns/'+body.id)
  assert.equal(result.state,'REJECTED')
  assert.equal(result.chargedRounds,0)
  assert.equal(reserves,1)
  assert.equal(issued.length,1)
  const unknown=await turnBody('TEXT',{text:'Why is that star so small?'})
  await api(path+'/turns',unknown,503)
  const other=await api('/story-turns/'+unknown.id)
  assert.equal(other.state,'FAILED')
  assert.equal(other.chargedRounds,undefined)
  assert.equal(requests,0)
  const after=await read()
  assert.deepEqual(after.lines,before.lines)
  assert.equal(after.version,before.version)
  assert.equal(after.remaining,before.remaining)
})
test('rejected candidate, same-key replay and stale attempts cannot change history or charge the user',async t=>{
  const {api,path,turnBody,read,issued}=await setup(t,{generate:async(_,req)=>({...req.example,
    line:'The projector is above the rooftop. Seat C7 is waiting.'})})
  const action=await turnBody('TEXT',{text:'I have an idea.'})
  for(let i=0;i<2;i++)await api(path+'/turns',action,503)
  assert.equal((await api('/story-turns/'+action.id)).state,'FAILED')
  const latest=await read()
  assert.equal(latest.lines.length,2)
  assert.equal(latest.remaining,100)
  assert.equal(issued.length,1)
})
