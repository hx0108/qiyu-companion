import assert from 'node:assert/strict'
import test from 'node:test'
import * as member from '../web/member.mjs'
const {digits,lengthOf,escapeText,memberView,roomFor,deletionDecision,validReceipt,
  validGuest,validLogout,exportCopy,declarationFor,declarationMatches}=member

test('member entry accepts Arabic, Persian and Latin code digits without dropping a leading zero',()=>{
  assert.equal(digits('٠۱۲ ٣45'),'012345')
  assert.equal(digits(' 000 001 '),'000001')
  assert.ok(!/^[0-9]{6}$/.test(digits('A١٢٣٤٥٦')))
})
test('only a server-recorded declaration or legacy adult status can reach the separate chat consent screen',()=>{
  for(const age of [undefined,'PENDING','MINOR','REVIEW','UNKNOWN',true,'fixture-adult','yes','adult'])
    assert.equal(memberView({age,consent:true,persona_version:1}),'age')
  for(const age of ['VERIFIED','DECLARED']){
    for(const consent of [false,undefined,'true',1])assert.equal(memberView({age,consent,persona_version:1}),'consent')
    assert.equal(memberView({age,consent:true,persona_version:0}),'choose')
    assert.equal(memberView({age,consent:true,persona_version:1}),'chat')
  }
})
test('a declaration needs a pending account, a supported notice and one explicit choice',()=>{
  const policy={minimum:18,version:'SA-18-v1'}
  for(const locale of ['ar-SA','en']){
    for(const [input,adult] of [['yes',true],['no',false]]){
      const body=declarationFor('PENDING',policy,locale,input)
      assert.deepEqual(body,{adult,locale,version:policy.version})
      for(const age of ['MINOR','REVIEW','DECLARED','VERIFIED',undefined,'UNKNOWN'])
        assert.equal(declarationFor(age,policy,locale,input),undefined)
    }
    for(const sample of [null,undefined,false,true,'',1,'18','true','adult','VERIFIED'])
      assert.equal(declarationFor('PENDING',policy,locale,sample),undefined)
    for(const stale of [null,{}, {...policy,minimum:17},{...policy,version:'SA-18-v2'}])
      assert.equal(declarationFor('PENDING',stale,locale,'yes'),undefined)
  }
  assert.equal(declarationFor('PENDING',policy,'fr','yes'),undefined)
})
test('a mismatched or incomplete declaration receipt does not authorize chat',()=>{
  for(const adult of [true,false]){
    for(const age of ['VERIFIED','REVIEW','PENDING',undefined,true,'UNKNOWN'])
      assert.equal(declarationMatches({adult},{age}),false)
    assert.equal(declarationMatches({adult},{age:'DECLARED'}),adult)
    assert.equal(declarationMatches({adult},{age:'MINOR'}),!adult)
  }
  assert.equal(declarationMatches({adult:'yes'},{age:'DECLARED'}),false)
  assert.equal(declarationMatches({adult:false},null),false)
})
test('same tab unlock restores the same mode or explicitly asks for another room',()=>{
  const privateRoom={id:'a',mode:'NO_MEMORY'},manual={id:'b',mode:'MANUAL'}
  assert.equal(roomFor([privateRoom,manual],undefined),undefined)
  assert.equal(roomFor([privateRoom,manual],privateRoom),privateRoom)
  assert.equal(roomFor([manual],privateRoom),undefined)
  assert.equal(roomFor([{...privateRoom,mode:'MANUAL'}],privateRoom),undefined)
  assert.equal(roomFor([{...privateRoom,paused:true}],privateRoom),undefined)
  assert.equal(roomFor([manual],null),undefined)
  assert.equal(roomFor([privateRoom]),privateRoom)
})
test('untrusted mixed-language turns are escaped and counted by Unicode code point',()=>{
  const input='مرحبا 😀 <b>Hi!</b> & "hello"'
  assert.equal(escapeText(input),'مرحبا 😀 &lt;b&gt;Hi!&lt;/b&gt; &amp; &quot;hello&quot;')
  assert.equal(lengthOf('😀'.repeat(4000)),4000)
  assert.equal(lengthOf('أ'.repeat(4000)+'😀'),4001)
})

const id='aa100000-2222-4321-bbbb-888888888888',credential='A'.repeat(43)
const other='bb100000-2222-4321-bbbb-888888888888'
const impact={scope:'message',id,version:'a'.repeat(64),count:1,preferences:1}
test('chat deletion binds the complete preview to the exact intended target and explicit confirmation',()=>{
  const data={...impact,request_id:other}
  assert.deepEqual(member.chatEraseDecision(data,'message',id,true),{...impact,confirmed:true})
  for(const value of [undefined,1,'true',false,null])assert.equal(member.chatEraseDecision(data,'message',id,value),undefined)
  for(const patch of [{id:other},{scope:'thread'},{count:0},{count:2},{count:'1'},{version:'v1'},
    {version:'A'.repeat(64)},{preferences:-1},{preferences:2.5},{confirmed:true},{body:'private'}])
    assert.equal(member.chatEraseDecision({...data,...patch},'message',id,true),undefined)
  assert.equal(member.chatEraseDecision(data,'message',other,true),undefined)
  assert.equal(member.chatEraseDecision(data,'thread',id,true),undefined)
  assert.equal(member.chatEraseDecision({...data,scope:'preference'},'preference',id,true),undefined)
  assert.equal(member.chatEraseDecision({...data,id:'not-valid'},'message','not-valid',true),undefined)
})
test('a thread may retain preferences after all visible messages have expired, or be completely empty',()=>{
  for(const preferences of [0,3]){
    const preview={...impact,scope:'thread',count:0,preferences}
    assert.deepEqual(member.chatEraseDecision(preview,'thread',id,true),{...preview,confirmed:true})
    for(const count of [null,-1,1.25,'2',Number.MAX_SAFE_INTEGER+1])
      assert.equal(member.chatEraseDecision({...preview,count},'thread',id,true),undefined)
  }
})
test('erase acceptance requires a job id, and progress must match both the job and the deleted scope',()=>{
  assert.equal(member.acceptedErase({job:other,request_id:id}),other)
  for(const response of [undefined,{},null,{id:other},{job:'x'},{job:other,body:'private'}])
    assert.equal(member.acceptedErase(response),undefined)
  for(const scope of ['thread','message']){
    const response={id:other,scope,created:'1800000000000',stage:'LOCAL_ERASED',backup:'UNVERIFIED',downstream:'LAB_CHECKED'}
    assert.equal(member.deletionProgress(other,scope,response).stage,'LOCAL_ERASED')
    assert.equal(member.deletionProgress(id,scope,response),undefined)
    assert.equal(member.deletionProgress(other,scope==='thread'?'message':'thread',response),undefined)
    assert.equal(member.preferenceProgress(other,response),undefined)
    assert.equal(member.deletionProgress(other,scope,{...response,stage:'COMPLETE'}),undefined)
  }
})
const choice={dimension:'REPLY_LENGTH',value:'SHORT'}
test('a save can use only the current manual room and the committed preference enum from the server',()=>{
  const room={id:other,mode:'MANUAL',paused:false}
  const state={age:'DECLARED',consent:true,memory:true,choices:{MEMORY:{allowed:true,revision:1}},
    persona_version:1,paused:false,threads:[room],candidates:[]}
  const turn={id,thread:other,body:'I prefer short replies',reply:'Okay.',eligible:choice}
  assert.deepEqual(member.preferenceFrom(state,room,turn),{source:id,...choice})
  for(const patch of [{memory:false},{paused:true},{consent:false},{age:'MINOR'},{threads:[]},{candidates:[{source:id}]},
    {choices:{}},{choices:{MEMORY:{allowed:false,revision:2}}},{choices:{MEMORY:{allowed:true,revision:0}}}])
    assert.equal(member.preferenceFrom({...state,...patch},room,turn),undefined)
  for(const patch of [{id},{paused:true},{mode:'NO_MEMORY'}])
    assert.equal(member.preferenceFrom(state,{...room,...patch},turn),undefined)
  for(const patch of [{body:''},{reply:null},{thread:id},{id:'invalid'},{state:'RESERVED'},{erased:true},{blocked:true},
    {eligible:null},{eligible:{...choice,value:'DIRECT'}},
    {eligible:{dimension:'NAME',value:'name'}},{eligible:{...choice,body:'private'}}])
    assert.equal(member.preferenceFrom(state,room,{...turn,...patch}),undefined)
})
test('conflicting preferences need a separate positive decision for the exact previous version',()=>{
  const candidate={id,version:3,...choice,state:'PENDING'}
  const asset={id:other,version:7,...choice,value:'DETAILED',state:'CONFLICT'}
  assert.deepEqual(member.confirmPreference(candidate),{id,version:3})
  for(const accepted of [undefined,false,'true',1])assert.equal(member.confirmPreference(candidate,asset,accepted),undefined)
  assert.deepEqual(member.confirmPreference(candidate,asset,true),{id,version:3,replace:other,expected:7,accept:true})
  assert.equal(member.confirmPreference({...candidate,state:'REJECTED'},asset,true),undefined)
  for(const patch of [{dimension:'RESPONSE_STYLE'},{state:'DELETED'},{version:null}])
    assert.equal(member.confirmPreference(candidate,{...asset,...patch},true),undefined)
})
test('rejection undo counts down from server time, never resets after a rerender or clock reversal',()=>{
  const rejected={state:'REJECTED',undoRemainingMs:29050}
  assert.equal(member.undoSeconds(rejected,500,500),30)
  assert.equal(member.undoSeconds(rejected,500,29549),1)
  assert.equal(member.undoSeconds(rejected,500,29550),0)
  assert.equal(member.undoSeconds(rejected,500,499),0)
  for(const patch of [{state:'PENDING'},{undoRemainingMs:undefined},{undoRemainingMs:30001},{undoRemainingMs:-1}])
    assert.equal(member.undoSeconds({...rejected,...patch},500,501),0)
})
test('source and deletion preview must match the selected preference and current scope',()=>{
  const item={id,version:2,...choice,state:'ACTIVE',expired:false}
  assert.equal(member.sourceBody(item,{id,version:2,body:'hello'}),'hello')
  for(const patch of [{id:other},{version:1},{body:''},{body:null}])
    assert.equal(member.sourceBody(item,{id,version:2,body:'hello',...patch}),undefined)
  assert.equal(member.sourceBody({...item,expired:true},{id,version:2,body:'hello'}),undefined)
  const impact={id,epoch:3,keeps_chat:true}
  assert.deepEqual(member.preferenceDeletion(item,impact,3),{id,epoch:3})
  for(const patch of [{id:other},{epoch:4},{keeps_chat:false}])
    assert.equal(member.preferenceDeletion(item,{...impact,...patch},3),undefined)
})
test('preference deletion progress must match the receipt, scope, timestamp and both target states',()=>{
  const payload={id,scope:'preference',created:1800000000000,stage:'LOCAL_ERASED',backup:'UNVERIFIED',downstream:'REVIEW'}
  for(const downstream of ['RECONCILE','LAB_CHECKED','UNVERIFIED','REVIEW']){
    const data={...payload,request_id:other,downstream,created:String(payload.created)}
    assert.deepEqual(member.preferenceProgress(id,data),{stage:'LOCAL_ERASED',created:payload.created,backup:'UNVERIFIED',downstream})
  }
  assert.equal(member.preferenceProgress(id,payload).stage,'LOCAL_ERASED')
  for(const patch of [{id:other},{scope:'thread'},{stage:'COMPLETE'},{backup:'DONE'},{downstream:undefined},
    {created:'1.8e12'},{created:null},{created:0},{created:true},{created:Number.MAX_SAFE_INTEGER},{body:'private'}])
    assert.equal(member.preferenceProgress(id,{...payload,...patch}),undefined)
  assert.equal(member.preferenceProgress(id,null),undefined)
  assert.equal(member.preferenceProgress('invalid',{...payload,id:'invalid'}),undefined)
})
test('only verified empty evidence may claim no preferences were sent, revoked values stay hidden',()=>{
  const empty={message_id:id,evidence_state:'VERIFIED_EMPTY',references:[]}
  const item={id:other,version:3,...choice}
  const record={message_id:id,evidence_state:'RECORDED',references:[item,{unavailable:true}]}
  assert.equal(member.memoryEvidence(id,empty).status,'VERIFIED_EMPTY')
  assert.equal(member.memoryEvidence(id,{...empty,evidence_state:'UNAVAILABLE',references:null}).status,'UNAVAILABLE')
  assert.deepEqual(member.memoryEvidence(id,record),{status:'RECORDED',items:[item,{unavailable:true}]})
  for(const data of [null,{}, {...empty,message_id:other},{...empty,references:null},{...empty,references:[item]},
    {...record,references:[]},{...record,references:[{unavailable:true}]},{...record,references:[item,item]},
    {...record,references:[item,{unavailable:true,value:'DETAILED'}]},{...record,references:[{...item,version:-1}]}])
    assert.deepEqual(member.memoryEvidence(id,data),{status:'UNKNOWN'})
})
test('deletion requires an explicit choice matching the localized preview and submits only the bound fields',()=>{
  const fields={challenge:id,epoch:2,locale:'ar-SA',notice:'SA-CLOSE-1'}
  const preview={...fields,pendingExports:1,request_id:id}
  assert.deepEqual(deletionDecision(preview,'ar-SA',true),{...fields,confirmed:true})
  for(const wrong of [{notice:'v2'},{locale:'en'},{pendingExports:null},{pendingExports:-1},{epoch:'2'},{challenge:'missing'}])
    assert.equal(deletionDecision({...preview,...wrong},'ar-SA',true),undefined)
  for(const wrong of [undefined,false,1,'true'])assert.equal(deletionDecision(preview,'ar-SA',wrong),undefined)
})
test('a tracking response is scoped, has an expiry, and replaces its previous credential',()=>{
  const data={credential,stage:'ACCEPTED',deadline:1800000000000}
  assert.equal(validReceipt({...data,id},true),true)
  assert.equal(validReceipt(data,true),false)
  assert.equal(validReceipt({...data,id,stage:'LOCAL_ERASED'},true),false)
  assert.equal(validReceipt({...data,stage:'LOCAL_ERASED'},false,'B'.repeat(43)),true)
  for(const wrong of [{credential:id},{deadline:-1},{stage:'COMPLETE'},{deadline:Number.MAX_SAFE_INTEGER}])
    assert.equal(validReceipt({...data,...wrong},false),false)
  assert.equal(validReceipt(data,false,credential),false)
  assert.equal(validGuest(data,false),false)
  const guest={state:'OPEN',credential,id}
  assert.equal(validGuest(guest,true),true)
  assert.equal(validGuest({...guest,state:'CLOSED'},true),false)
  assert.equal(validGuest({state:'CLOSED',credential},false,'B'.repeat(43)),true)
  assert.equal(validGuest(guest,false,credential),false)
  assert.equal(validReceipt(guest,false),false)
})
test('a missing, mismatched or incomplete sign-out receipt cannot prove revocation',()=>{
  const result={id,scope:'ALL_MARKET_DEVICES',revoked_at:1800000000000}
  assert.equal(validLogout(result,result.scope),true)
  assert.equal(validLogout(result,'DEVICE'),false)
  for(const wrong of [null,{},'ok',{...result,id:'broken'},{...result,revoked_at:null}])
    assert.equal(validLogout(wrong,result.scope),false)
})
test('download only accepts the member export schema and omits transport metadata',()=>{
  const data={version:'me-sa-v1',cutoff:1800000000000,locale:'en',style:'FORMAL',names:{},
    manifest:{chat:'included',risk:'separate_review',complaints:'separate_review'},
    personas:[],turns:[],preferences:[],candidates:[],consents:[],rights:[]}
  assert.deepEqual(exportCopy({...data,request_id:id}),data)
  for(const wrong of [{version:'other'},{manifest:{chat:'included'}},{turns:null},{credential}])
    assert.equal(exportCopy({...data,...wrong}),undefined)
})
