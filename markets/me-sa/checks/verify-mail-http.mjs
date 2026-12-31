import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {withPG} from './isolated-pg.mjs'
import {startLab} from '../src/lab.mjs'
const issue='/auth/email-challenges',exchange='/auth/email-sessions'
await withPG(async(stores,admin)=>{
  const mail=[]
  const {origin,close}=await startLab(stores,{mailbox:async envelope=>{
    mail.push(envelope)
    return {id:envelope.id,state:'ACCEPTED'}
  }})
  try{
    const url=origin+'/me/v1'
    const {csrf}=await (await fetch(url+'/bootstrap')).json()
    const call=async(path,body,status=200,key=randomUUID(),extra={})=>{
      const res=await fetch(url+path,{method:'POST',body:JSON.stringify(body),
        headers:{origin,'content-type':'application/json','x-csrf-token':csrf,'idempotency-key':key,...extra}})
      assert.equal(res.status,status)
      if(path===issue)assert.ok(!res.headers.has('set-cookie'))
      if(status===201)assert.ok(res.headers.get('set-cookie')?.includes('HttpOnly'))
      return res.json()
    }
    const email='guest1@example.invalid'
    const key=randomUUID()
    const record=await call(issue,{email},200,key)
    assert.ok(!Object.hasOwn(record,'labCode'),'challenge endpoint exposed inline code in separate mailbox mode')
    assert.deepEqual(Object.keys(record).sort(),['expires','id'])
    assert.equal(mail.length,1)
    const again=await call(issue,{email},200,key)
    assert.deepEqual(again,record)
    await call(issue,{email,locale:'en'},409,key)
    await call(issue,{email:'guest2@example.invalid'},409,key)
    const other=await call(issue,{email:'guest8@example.invalid',locale:'en'})
    assert.deepEqual(Object.keys(other).sort(),['expires','id'])
    await call(issue,{email:'guest@example.com'},422)
    await call(issue,{email,locale:'zh'},422)
    await call(issue,{email,provider:'external'},422)
    await call(issue,{email},403,randomUUID(),{'x-forwarded-for':'192.0.2.3'})
    assert.equal(mail.length,1)
    const code=mail[0].message.text.match(/\u2066(\d{6})\u2069/)?.[1]
    assert.ok(code&&mail[0].message.html.includes('dir="rtl"'))
    const input={email,code,id:record.id}
    await call(exchange,{...input,email:'guest2@example.invalid'},422)
    const login=await call(exchange,input,201)
    assert.ok(login.display&&!login.token)
    await call(exchange,input,422)
    assert.deepEqual(await call(issue,{email},200,key),record)
    assert.equal(mail.length,1)
    const {rows}=await admin.query('select * from sa.mail_attempts')
    assert.ok(rows.every(row=>!JSON.stringify(row).includes('@example.invalid')))
    for(const role of ['app','ops','worker']){
      await assert.rejects(stores[role].query('select * from sa.mail_attempts'),{code:'42501'})
    }
    console.log('PASS OTP delivered only to test inbox, replay/collision, invalid input, neutral shape, trusted source, cookie and minimum read access')
  }finally{await close()}
})
