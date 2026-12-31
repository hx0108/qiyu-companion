// Entirely local. No keys from disk, no real recipient, no outbound provider or public listener.
import assert from 'node:assert/strict'
import {randomUUID,randomBytes} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {Webhook} from 'svix'
import {withPG} from './isolated-pg.mjs'
import {one} from '../src/data.mjs'
import {startLab} from '../src/lab.mjs'
import {ownerTrial} from '../src/resend-owner.mjs'
import {startResendFeedback} from '../src/resend-feedback.mjs'

const extension=await readFile(new URL('../db/resend-feedback.sql',import.meta.url),'utf8')
const email='operator+sa@example.org',issue='/auth/email-challenges',exchange='/auth/email-sessions'
const samples=[]
async function scenario(mode){
  await withPG(async(stores,admin)=>{
    const secret='whsec_'+randomBytes(32).toString('base64'),signer=new Webhook(secret)
    const provider=randomUUID()
    let receiver,lab,tag,code,calls=0,claimed=0,earlyStatus,tagged=false
    const event=(type,overrides={})=>{
      const data={email_id:provider,from:'Qiyu <verify@auth.me.qualisense.top>',to:[email],
        tags:{sa_delivery:tag},subject:'private',...overrides}
      const body=JSON.stringify({type:'email.'+type,data},null,2)
      const key='msg_'+randomBytes(10).toString('hex'),stamp=new Date()
      return {method:'POST',body,headers:{'content-type':'application/json','svix-id':key,
        'svix-timestamp':String(Math.floor(+stamp/1000)),'svix-signature':signer.sign(key,stamp,body)}}
    }
    async function submit(options){
      const start=performance.now()
      const res=await fetch(receiver.url,options)
      assert.equal((await res.text()).length,0)
      assert.ok(!res.headers.get('set-cookie'))
      samples.push(performance.now()-start)
      return res.status
    }
    const row=()=>one(admin,'select m.id,m.outcome,m.delivery_state,m.delivery_message,m.delivery_tag,c.can_verify,c.consumed,m.xmin::text as revision from sa.mail_attempts m join sa.challenges c using(id)')
    const accounts=()=>one(admin,'select (select count(*)::int from sa.members) as members,(select count(*)::int from sa.sessions where not revoked) as active')
    try{
      await admin.query(extension)
      for(const name of ['ops','worker','app'])
        await assert.rejects(startResendFeedback(stores[name],secret),/FEEDBACK_SITE|permission denied/)
      receiver=await startResendFeedback(stores.identity,secret)
      const trial=ownerTrial({recipient:email,feedback:receiver.feedback,claim:async()=>++claimed===1,
        post:async(_,options)=>{
          calls++
          const message=JSON.parse(options.body)
          tag=message.tags?.[0]?.value
          tagged=message.tags?.length===1&&message.tags[0].name==='sa_delivery'&&/^[0-9a-f]{48}$/.test(tag)
          code=message.text.match(/\u2066(\d{6})\u2069/)[1]
          if(mode==='early')earlyStatus=await submit(event('bounced'))
          if(mode==='mismatch')earlyStatus=await submit(event('delivered',{email_id:randomUUID()}))
          return Response.json({id:provider})
        }})
      lab=await startLab(stores,{ownerTrial:trial})
      const base=lab.origin+'/me/v1',headers={'x-sa-owner':trial.ticket}
      const {csrf}=await (await fetch(base+'/bootstrap',{headers})).json()
      const post=(path,body)=>fetch(base+path,{method:'POST',headers:{...headers,'content-type':'application/json',
        'x-csrf-token':csrf,origin:lab.origin,'idempotency-key':randomUUID()},body:JSON.stringify(body)})
      const start=performance.now(),challenge=await post(issue,{email,locale:'ar-SA'})
      const duration=performance.now()-start
      const result=await challenge.json(),initial=await row()
      assert.ok(tagged&&code&&calls===1&&claimed===1)
      assert.ok([provider,tag,email].every(item=>!JSON.stringify(initial).includes(item)&&!JSON.stringify(result).includes(item)))
      const redeem=()=>post(exchange,{id:initial.id,email,code})
      if(['early','mismatch'].includes(mode)){
        assert.equal(earlyStatus,204)
        assert.equal(challenge.status,503)
        assert.equal(initial.outcome,mode==='early'?'BOUNCED':'UNKNOWN')
        assert.ok(!initial.can_verify&&initial.consumed)
        assert.equal((await redeem()).status,422)
        assert.deepEqual(await accounts(),{members:0,active:0})
      }else{
        assert.equal(challenge.status,200)
        assert.equal(result.id,initial.id)
        assert.equal(initial.outcome,'ACCEPTED')
        assert.ok(initial.can_verify&&!initial.consumed&&initial.delivery_message&&initial.delivery_tag)
        const bounce=event('bounced')
        if(mode==='bounced'){
          await assert.rejects(admin.query(extension),/EMPTY_SA_FEEDBACK_REQUIRED/)
          await admin.query('rollback')
          assert.equal(await submit({...bounce,body:bounce.body+' '}),403)
          assert.equal(await submit({...bounce,headers:{...bounce.headers,origin:lab.origin}}),403)
          assert.equal(await submit({...bounce,headers:{'content-type':'application/json'}}),403)
          assert.equal(await submit({...bounce,body:'x'.repeat(65537)}),413)
          assert.equal(await submit({...bounce,headers:{...bounce.headers,'content-type':'text/plain'}}),415)
          assert.equal(await submit(event('failed',{email_id:randomUUID()})),204)
          assert.equal(await submit(event('complained',{tags:{sa_delivery:randomBytes(24).toString('hex')}})),204)
          assert.equal(await submit(event('delivery_delayed')),204)
          assert.equal((await row()).revision,initial.revision)
          // A failed transaction must neither acknowledge the event nor leave a partial revocation.
          await admin.query('revoke update(delivery_state) on sa.mail_attempts from sa_identity')
          try{assert.equal(await submit(bounce),503)}
          finally{await admin.query('grant update(delivery_state) on sa.mail_attempts to sa_identity')}
          assert.equal((await row()).revision,initial.revision)
        }
        assert.equal(await submit(event('delivered')),204)
        assert.equal((await row()).delivery_state,'DELIVERED')
        assert.deepEqual(await accounts(),{members:0,active:0})
        if(mode==='used'){
          assert.equal((await redeem()).status,201)
          assert.equal(await submit(event('complained')),204)
          assert.deepEqual(await accounts(),{members:1,active:1})
          assert.equal((await row()).delivery_state,'COMPLAINED')
        }else{
          const terminal=mode==='bounced'?bounce:event(mode)
          assert.deepEqual(await Promise.all([submit(terminal),submit(terminal),submit(event('delivered'))]),[204,204,204])
          const final=await row()
          assert.equal(final.delivery_state,mode.toUpperCase())
          assert.ok(final.outcome==='BOUNCED'&&final.consumed&&!final.can_verify)
          await receiver.close()
          receiver=await startResendFeedback(stores.identity,secret)
          assert.equal(await submit(terminal),204)
          assert.equal(await submit(event('delivered')),204)
          assert.equal((await row()).revision,final.revision)
          assert.deepEqual(await accounts(),{members:0,active:0})
        }
        assert.equal((await redeem()).status,422)
        assert.ok(calls===1&&claimed===1)
        await stores.worker.query('select sa.purge_mail_attempts($1)',[Date.now()+86401000])
        assert.equal(await submit(bounce),204)
        assert.equal((await one(admin,'select count(*)::int n from sa.mail_attempts')).n,0)
      }
      console.log('PASS',mode,'issue_ms',duration.toFixed(1))
    }finally{await lab?.close();await receiver?.close()}
  })
}
for(const mode of ['bounced','early','mismatch','failed','suppressed','complained','used'])await scenario(mode)
samples.sort((a,b)=>a-b)
console.log('local feedback',samples.length,'p95_ms',samples[Math.ceil(samples.length*.95)-1].toFixed(1),
  'max_ms',samples.at(-1).toFixed(1),'over_1s',samples.filter(t=>t>1000).length,'real emails 0')
