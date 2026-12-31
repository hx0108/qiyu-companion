import {decision} from '../src/consent.mjs'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {startLab} from '../src/lab.mjs'

export async function verifyWeb(stores) {
  const {origin,close}=await startLab(stores)
  try{
    const url=origin+'/me/v1'
    const init=await (await fetch(url+'/bootstrap')).json()
    assert.equal(init.environment,'SYNTHETIC')
    const headers={'Content-Type':'application/json', Origin:origin,'X-CSRF-Token':init.csrf}
    const post=async(path,body={},extra={})=>{
      const res=await fetch(url+path,{method:'POST',headers:{...headers,'Idempotency-Key':randomUUID(),...extra},body:JSON.stringify(body)})
      const cookie=res.headers.get('set-cookie')
      if(cookie){
        assert.match(cookie,/HttpOnly/)
        assert.match(cookie,/Secure/)
        assert.match(cookie,/SameSite=Strict/)
        headers.Cookie=cookie.split(';')[0]
      }
      return {code:res.status,result:await res.json()}
    }
    const email='guest1@example.invalid'
    assert.equal((await post('/auth/email-challenges',{email},{Origin:'https://foreign.invalid'})).code,403)
    assert.equal((await post('/auth/email-challenges',{email},{'X-CSRF-Token':'bad'})).code,403)
    assert.equal((await post('/auth/email-challenges',{email},{Authorization:'Bearer synthetic'})).code,403)
    assert.equal((await post('/auth/email-challenges',{email:'guest@somewhere.com'})).code,422)
    assert.equal((await post('/auth/email-challenges',{email:'guest6@example.invalid'})).result.labCode,undefined)
    const challenge=await post('/auth/email-challenges',{email})
    assert.equal(challenge.code,200)
    const login=await post('/auth/email-sessions',{email,id:challenge.result.id,code:challenge.result.labCode})
    assert.equal(login.code,201)
    assert.equal(login.result.token,undefined)
    // A page without the display binding cannot act using a cookie left by another tab.
    assert.equal((await fetch(url+'/state',{headers})).status,401)
    assert.equal((await post('/age/checks',{assertion:'fixture-adult'},{'X-SA-Display':'stale'})).code,401)
    assert.ok(typeof login.result.display==='string' && login.result.display.length>=32)
    headers['X-SA-Display']=login.result.display
    const initialCookie=headers.Cookie
    assert.equal((await post('/auth/refresh',{legacy_refresh_token:'not-accepted'})).code,422)
    assert.ok(headers.Cookie===initialCookie)
    const rotation=await post('/auth/refresh')
    assert.equal(rotation.code,201)
    assert.deepEqual(Object.keys(rotation.result).sort(),['display','next'])
    assert.ok(rotation.result.display!==login.result.display)
    assert.ok(headers.Cookie!==initialCookie)
    assert.equal((await fetch(url+'/state',{headers})).status,401)
    assert.equal((await post('/auth/refresh',{}, {Cookie:initialCookie})).code,401)
    headers['X-SA-Display']=rotation.result.display
    assert.equal((await fetch(url+'/state',{headers})).status,200)
    assert.equal((await post('/characters',{template:'leen'})).code,403)
    assert.equal((await post('/age/checks',{assertion:'fixture-adult'})).code,200)
    assert.equal((await post('/consents',decision('SERVICE',true,0,'en'))).code,200)
    assert.equal((await (await fetch(url+'/state',{headers})).json()).locale,'en')
    assert.equal((await post('/characters',{template:'leen'})).code,201)
    const get=async path=>(await fetch(url+path,{headers})).json()
    assert.equal((await get('/entitlements')).endsAt,null)
    assert.equal((await get('/auth/devices')).length,1)
    assert.equal((await post('/interaction-activity/heartbeat')).result.sequence,0)
    const activity={page:randomUUID(),tick:1,continuous:false}
    assert.equal((await post('/interaction-activity/heartbeat',{...activity,active_ms:7200000})).code,422)
    assert.equal((await post('/interaction-activity/heartbeat',activity,{'X-SA-Display':'wrong'})).code,401)
    assert.deepEqual((await post('/interaction-activity/heartbeat',activity)).result,{remind:false,sequence:0})
    assert.equal((await post('/interaction-activity/reminders/ack',{page:activity.page,sequence:1})).code,409)
    const thread=(await post('/conversations',{mode:'MANUAL'})).result.id
    assert.ok(thread)
    assert.equal(init.samples.length,15)
    assert.equal(init.starters.length,3)
    assert.equal(new Set(init.starters.flat()).size,6)
    assert.ok(init.starters.flat().every(t=>typeof t==='string'&&t.trim()&&[...t].length<=4000))
    assert.equal((await post('/conversations/'+thread+'/messages',{id:randomUUID(),text:'unapproved input'})).code,422)
    assert.equal((await post('/conversations/'+thread+'/messages',{id:randomUUID(),text:'أفضل الردود القصيرة',language:'ar'})).result.state,'COMMITTED')
    const balance=await get('/entitlements')
    assert.equal(balance.remainingRounds,99)
    assert.ok(balance.endsAt>Date.now())
    // Service consent alone must never enable the manual memory action.
    const initial=await get('/state')
    assert.equal(initial.memory,false)
    assert.equal(initial.turns[0].eligible,null)
    assert.equal((await post('/consents',decision('MEMORY',true,0,'en'))).code,200)
    assert.equal((await get('/state')).turns[0].eligible,null)
    const supported=['SHORT','DETAILED','LISTEN_FIRST','ASK_FIRST','DIRECT','FEWER','ALLOWED']
    for(const [i,position] of [0,1,2,9,10,11,12].entries()){
      for(const text of init.samples[position]){
        const answer=await post('/conversations/'+thread+'/messages',{id:randomUUID(),text})
        assert.equal(answer.result.state,'COMMITTED')
        const msg=(await get('/state')).turns.find(t=>t.id===answer.result.id)
        assert.equal(msg.eligible?.value,supported[i])
      }
    }
    for(const pair of init.starters){
      for(const [lang,text] of pair.entries()){
        const id=randomUUID(),path='/conversations/'+thread+'/messages'
        const data={id,text,language:lang?'en':'ar'}
        assert.equal((await post(path,{...data,text:text+'!'})).code,422)
        assert.equal((await post(path,data)).result.state,'COMMITTED')
        assert.equal((await post(path,data)).result.state,'COMMITTED')
        const matches=(await get('/state')).turns.filter(t=>t.id===id)
        assert.equal(matches.length,1)
        assert.equal(matches[0].eligible,null)
        assert.equal(matches[0].body,text)
        assert.equal(/[\u0600-\u06ff]/u.test(matches[0].reply),lang===0)
      }
    }
    assert.equal((await get('/entitlements')).remainingRounds,79)
    assert.equal((await post('/consents',decision('SERVICE',false,1))).code,200)
    assert.equal((await get('/state')).turns.length,0)
    assert.equal((await post('/conversations',{mode:'MANUAL'})).code,403)
    assert.equal((await post('/complaints',{category:'PRIVACY'})).code,200)
    const prior=headers['X-SA-Display']
    assert.equal((await post('/privacy/lock')).code,200)
    assert.equal((await post('/auth/refresh')).code,401)
    assert.equal((await fetch(url+'/state',{headers})).status,401)
    const next=await post('/auth/email-challenges',{email,reauth:true})
    const renewed=await post('/auth/reauth',{email,id:next.result.id,code:next.result.labCode})
    assert.equal(renewed.code,201)
    assert.ok(prior!==renewed.result.display)
    assert.equal((await fetch(url+'/state',{headers})).status,401)
    assert.equal((await post('/auth/logout',{scope:'DEVICE'})).code,401)
    headers['X-SA-Display']=renewed.result.display
    assert.equal((await fetch(url+'/state',{headers})).status,200)
    assert.equal((await post('/auth/logout',{scope:'DEVICE'})).code,200)
    assert.equal((await fetch(url+'/state',{headers})).status,401)
    assert.equal((await fetch(url+'/help/safety')).status,200)
    assert.equal((await fetch(origin+'/api/v1/auth/email-challenges')).status,404)
    console.log('Lab HTTP passed: CSRF, Origin, invitation 6 blocked, secure session, age gate, sample chat, logout, anonymous help')
  }finally{await close()}
}
