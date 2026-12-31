import {one,transaction} from './data.mjs'
import {idValid} from './content.mjs'
import {deliverVerification,networkSource} from './verification-mail.mjs'

const hour=3600000
// Pilot fixtures, NOT production budgets. Serialize the short reservation only, never the transport.
export async function reserveMail(c,mac,{id,emailKey,purpose,token,time,context}){
  const {key,source,locale}=context
  if(!idValid(key)||!['ar-SA','en'].includes(locale))throw Error('INVALID')
  const request=mac('mail-request',key.toLowerCase())
  const payload=mac('mail-payload',JSON.stringify([emailKey,purpose,token??null,locale]))
  const origin=mac('mail-source',networkSource(source))
  const recipient=mac('mail-recipient',emailKey)
  await c.query('select pg_advisory_xact_lock(5202,1)')
  await c.query('select sa.purge_mail_attempts($1)',[time])
  const prior=await one(c,'select id,created,payload_key from sa.mail_attempts where request_key=$1',[request])
  if(prior){
    if(prior.payload_key!==payload)throw Error('KEY_CONFLICT')
    return {previous:{id:prior.id,expires:Number(prior.created)+600000}}
  }
  const rate=await one(c,`select
      count(*) filter(where source_key=$1 and created>$3)::int as peer,
      count(*) filter(where recipient_key=$2 and outcome<>'SUPPRESSED')::int as recipient,
      count(*) filter(where outcome<>'SUPPRESSED')::int as dispatched,
      count(*)::int as requests from sa.mail_attempts`,[origin,recipient,time-hour])
  // Every well-formed request, even for an unknown address, counts against source pressure.
  if(rate.peer>=40||rate.requests>=600)throw Error('LIMIT')
  await c.query(`insert into sa.mail_attempts(id,request_key,payload_key,source_key,recipient_key,created)
    values($1,$2,$3,$4,$5,$6)`,[id,request,payload,origin,recipient,time])
  return {permitted:rate.recipient<12&&rate.dispatched<60}
}

export async function finishMail(db,envelope,mailbox,now,dispatch=deliverVerification){
  const state=await dispatch(envelope,mailbox)
  await transaction(db,null,async c=>{
    const settled=await one(c,`update sa.mail_attempts set outcome=$1
      where id=$2 and outcome='PENDING' returning created`,[state,envelope.id])
    if(!settled)return
    const elapsed=now()-Number(settled.created)
    const verified=state==='ACCEPTED'&&elapsed>=0&&elapsed<600000
    await c.query(`update sa.challenges set can_verify=$2,consumed=not $2
       where id=$1 and not consumed`,[envelope.id,verified])
  })
}

// Use the same transaction as the verified event. Never take the challenge id from the browser.
export async function invalidateMail(c,id){
  const result=await c.query(`update sa.mail_attempts set outcome='BOUNCED'
    where id=$1 and outcome in ('PENDING','ACCEPTED')`,[id])
  if(result.rowCount)await c.query('update sa.challenges set consumed=true,can_verify=false where id=$1 and not consumed',[id])
  return result.rowCount===1
}

// Only called by the local relay harness.
export async function recordLocalBounce(db,id){
  if(!idValid(id))throw Error('INVALID')
  return transaction(db,null,c=>invalidateMail(c,id))
}
