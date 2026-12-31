import {createHmac,randomBytes,randomInt,randomUUID} from 'node:crypto'
import {one,transaction} from './data.mjs'
import {idValid} from './content.mjs'
import {reserveMail,finishMail} from './mail-attempts.mjs'
const minute=60_000
const nonce=()=>randomBytes(32).toString('base64url')
export function requireThat(ok,code='INVALID') {
  if(!ok)throw new Error(code)
}
const canon=value=>{
  requireThat(typeof value==='string' && /^[a-z0-9._+-]{1,60}@example\.invalid$/i.test(value),'SYNTHETIC_ONLY')
  return value.toLowerCase()
}
const scopedMac=(secret,purpose,value)=>createHmac('sha256',secret).update('SA:lab:'+purpose+':'+value).digest('hex')
export const emailIndex=(secret,email)=>scopedMac(secret,'email',canon(email))
function digits(value) {
  if(typeof value!=='string')return ''
  return value.replace(/[٠-٩۰-۹]/g,x=>String(x.charCodeAt(0)&15))
}
export function createIdentity(options) {
  return identityEngine(options,{canonical:canon,mac:scopedMac})
}

// Only trusted constructors supply a policy. Never take a policy from an HTTP request or site options.
export function identityEngine({stores,now=Date.now,secret,deliver,mailbox,trackDelivery},policy) {
  requireThat(trackDelivery===undefined||typeof trackDelivery==='function'&&typeof mailbox==='function')
  requireThat(Buffer.isBuffer(secret)&&secret.length>=32&&
    (mailbox===undefined?typeof deliver==='function':typeof mailbox==='function'&&deliver===undefined))
  const db=stores.identity
  const mac=(purpose,value)=>policy.mac(secret,purpose,value)
  const key=email=>mac('email',policy.canonical(email))
  async function invite(email) {
    const value=key(email)
    const {rowCount}=await db.query(`insert into sa.invites(email_key,batch,expires)
      select $1,'LAB-01',$2 from sa.switches where invitations on conflict do nothing`,[value,now()+7*86400000])
    requireThat(rowCount===1,'CLOSED')
  }
  async function find(c,token,{locked=false,refresh=false,write=false}={}) {
    if(typeof token!=='string'||!/^[\w-]{43}$/.test(token))return null
    const digest=mac('session',token)
    // Lock the member before any session row. A concurrent refresh cannot insert a successor
    // after ALL has taken its account-wide snapshot, even when called from another process.
    if(write){
      const owner=await one(c,`select owner from sa.members where active and owner=(
        select owner from sa.sessions where digest=$1 and not revoked) for update`,[digest])
      if(!owner)return null
    }
    const member=await one(c,`select s.*,m.email_key,
      case when s.reauth_digest is not null then sa.verification_floor(m.email_key) end as proof_floor
      from sa.sessions s join sa.members m using(owner)
      where s.digest=$1 and m.active and m.session_version=s.session_version and not s.revoked and s.absolute_end>$2
      and s.service_floor>=sa.credential_floor(s.owner)
      and (s.expires>$2 or $3) and (not s.locked or $4) ${write?'for update of s':''}`,
      [digest,now(),refresh,locked])
    return member??null
  }
  async function challenge(email,token,context={}) {
    const emailKey=key(email), time=now(),id=randomUUID(), purpose=token?'REAUTH':'LOGIN'
    const code=String(randomInt(1_000_000)).padStart(6,'0')
    const decision=await transaction(db,null,async c=>{
      await c.query('select pg_advisory_xact_lock(hashtext($1))',[emailKey])
      const old=await find(c,token,{locked:true,refresh:true})
      if(token && old?.email_key!==emailKey)return false
      if(mailbox){
        const reservation=await reserveMail(c,mac,{id,emailKey,purpose,token,time,context})
        if(reservation.previous)return reservation
        if(!reservation.permitted)return false
      }
      const member=await one(c,'select active,session_version from sa.members where email_key=$1',[emailKey])
      if(!member&&policy.canRegister&&!await policy.canRegister(c))return false
      // Only the authenticated public release can request a single-use eligibility
      // record. PG creates it together with this specific, rate-limited challenge.
      const allow=member?member.active:policy.publicRegistration?{batch:'SA-PUBLIC-1'}:await one(c,`select batch from sa.invites,sa.switches
        where email_key=$1 and not claimed and expires>$2 and invitations`,[emailKey,time])
      if(!allow)return false
      const recent=await one(c,`select count(*)::int as n,max(created) as last from sa.challenges
        where email_key=$1 and created>$2 and purpose=$3`,[emailKey,time-3600000,purpose])
      if(recent.n>=12 || (recent.last && time-Number(recent.last)<minute))return false
      await c.query('update sa.challenges set consumed=true where email_key=$1 and purpose=$2 and not consumed',[emailKey,purpose])
      await c.query(`insert into sa.challenges(id,email_key,digest,created,purpose,family,service_floor,invite_batch,can_verify,session_version)
        values($1,$2,$3,$4,$5,$6,sa.verification_floor($2),$7,$8,$9)`,[id,emailKey,mac(id,code),time,purpose,old?.family??null,
          member?null:allow.batch,!mailbox,member?.session_version??0])
      if(mailbox)await c.query("update sa.mail_attempts set outcome='PENDING' where id=$1",[id])
      return true
    })
    if(decision?.previous)return decision.previous
    if(decision){
      if(mailbox){
        const settlement=finishMail(db,{id,to:policy.canonical(email),locale:context.locale,code},mailbox,now,policy.send)
        if(trackDelivery)trackDelivery(settlement)
        else await settlement
      }
      else await deliver(policy.canonical(email),code)
    }
    return {id,expires:time+10*minute}
  }
  async function issue(c,owner,shared,prior,reauth=false,verifiedFloor=prior?.service_floor,version=prior?.session_version) {
    const token=nonce(), time=now(), proof=reauth?nonce():null
    const rotation=prior&&!reauth
    const end=rotation?Number(prior.absolute_end):time+86400000
    requireThat(time<end,'AUTH')
    // A cookie rotation invalidates the old digest, but does not reopen the current chat.
    // Locking and fresh authentication still invalidate an open temporary preference.
    const displayEpoch=rotation?prior.display_epoch:1+(prior?.display_epoch??0)
    if(prior)await c.query('update sa.sessions set revoked=true where digest=$1',[prior.digest])
    await c.query(`insert into sa.sessions(digest,owner,family,issued,expires,absolute_end,
      authenticated,reauth_digest,shared,display_epoch,service_floor,session_version,generation)
      values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      [mac('session',token),owner,prior?.family??randomUUID(),time,Math.min(time+15*minute,end),end,
        reauth||!prior?time:prior.authenticated,proof?mac('proof',proof):null,shared,displayEpoch,verifiedFloor,
        version,prior?prior.generation+1:0])
    return proof?{token,reauth:proof}:{token}
  }
  async function exchange(input,previous,unlock=false) {
    const {email,id,code,shared=false}=input
    requireThat(Object.keys(input).every(k=>['email','id','code','shared'].includes(k)) &&
      typeof shared==='boolean' && typeof id==='string' && /^[a-f0-9-]{36}$/.test(id))
    const emailKey=key(email)
    const result=await transaction(db,null,async c=>{
      const row=await one(c,`select * from sa.challenges where id=$1 and email_key=$2 and not consumed and can_verify
        and attempts<5 and created>$3 and purpose=$4 for update`,[id,emailKey,now()-10*minute,previous?'REAUTH':'LOGIN'])
      if(!row)return null
      // Only the account and session family that requested reauthentication can spend
      // its attempts or consume the challenge. Keep those locks through rotation.
      const old=previous?await find(c,previous,{locked:true,refresh:true,write:true}):null
      if(previous&&(!old||old.family!==row.family||old.email_key!==emailKey||
        old.session_version!==row.session_version||(unlock&&!old.locked)))return null
      if(row.digest!==mac(id,digits(code))) {
        await c.query('update sa.challenges set attempts=attempts+1 where id=$1',[id])
        return null
      }
      await c.query('update sa.challenges set consumed=true where id=$1',[id])
      if(row.service_floor!==(await one(c,'select sa.verification_floor($1) as current',[emailKey])).current)return null
      if(old)return issue(c,old.owner,old.shared,old,true,row.service_floor)
      let member=await one(c,'select * from sa.members where email_key=$1 for update',[emailKey])
      if(member&&(row.invite_batch!==null||member.session_version!==row.session_version))return null
      if(!member) {
        if(policy.canRegister&&!await policy.canRegister(c))return null
        const invite=await one(c,`update sa.invites set claimed=true where not claimed and email_key=$1 and expires>$2
          and batch=$3 and (select invitations from sa.switches) returning batch`,[emailKey,now(),row.invite_batch])
        if(!invite)return null
        member=await one(c,'insert into sa.members(email_key) values($1) returning *',[emailKey])
      }
      return member.active?issue(c,member.owner,shared,null,false,row.service_floor,member.session_version):null
    })
    requireThat(result)
    return result
  }
  async function refresh(token) {
    return transaction(db,null,async c=>{
      const s=await find(c,token,{refresh:true,write:true})
      requireThat(s,'AUTH')
      return issue(c,s.owner,s.shared,s)
    })
  }
  const recent=s=>{
    const elapsed=now()-Number(s.authenticated)
    return elapsed>=0&&elapsed<300000
  }
  const proofValid=(s,proof,floor=s.proof_floor)=>typeof proof==='string'&&s.service_floor===floor&&
    s.reauth_digest===mac('proof',proof)&&recent(s)
  const reauthCurrent=(s,a)=>Boolean(s.reauth_digest)&&s.proof_floor===a.service_floor&&
    s.service_floor===a.service_floor&&recent(s)
  const canReagree=(s,a)=>a.service_floor>0&&s.service_floor===a.service_floor&&recent(s)
  async function setShared(token,shared,proof){
    requireThat(typeof shared==='boolean')
    return transaction(db,null,async c=>{
      const s=await find(c,token,{write:true})
      requireThat(s,'AUTH')
      if(!shared)requireThat(proofValid(s,proof),'REAUTH')
      await c.query('update sa.sessions set shared=$1 where digest=$2',[shared,s.digest])
      return {shared}
    })
  }
  async function logout(token,scope,proof,request=randomUUID()) {
    requireThat(['DEVICE','ALL_MARKET_DEVICES'].includes(scope)&&idValid(request))
    return transaction(db,null,async c=>{
      const s=await find(c,token,{locked:true,refresh:true,write:true})
      requireThat(s,'AUTH')
      const operation=mac('logout',s.owner+':'+request.toLowerCase())
      requireThat(!await one(c,'select 1 from sa.sessions where owner=$1 and logout_key=$2',[s.owner,operation]),'KEY_CONFLICT')
      if(scope==='ALL_MARKET_DEVICES') {
        requireThat(!s.locked && proofValid(s,proof),'REAUTH')
        await c.query('update sa.members set session_version=session_version+1 where owner=$1',[s.owner])
        await c.query('update sa.sessions set revoked=true where owner=$1 and not revoked',[s.owner])
      } else await c.query('update sa.sessions set revoked=true where family=$1',[s.family])
      await c.query('update sa.sessions set logout_key=$1 where digest=$2',[operation,s.digest])
      return {id:randomUUID(),scope,revoked_at:now()}
    })
  }
  async function lock(token) {
    return transaction(db,null,async c=>{
      const session=await find(c,token,{locked:true,refresh:true,write:true})
      requireThat(session,'AUTH')
      await c.query('update sa.sessions set locked=true,display_epoch=display_epoch+1 where family=$1 and not revoked',[session.family])
    })
  }
  async function devices(token){
    return transaction(db,null,async c=>{
      const actor=await find(c,token,{write:true})
      requireThat(actor,'AUTH')
      const rows=await c.query(`select family=$2 as current,shared,locked,
        floor(issued/3600000.0)::bigint*3600000 as hour from sa.sessions
        where owner=$1 and not revoked and absolute_end>$3 and service_floor>=sa.credential_floor($1)
        and session_version=$4 order by issued desc`,[actor.owner,actor.family,now(),actor.session_version])
      return rows.rows
    })
  }
  return {invite,challenge,devices,login:input=>exchange(input),reauthenticate:(input,token)=>{
    requireThat(token,'AUTH')
    return exchange(input,token)
  },unlock:(input,token)=>{
    requireThat(token,'AUTH')
    return exchange(input,token,true)
  },session:token=>find(db,token),refresh,logout,lock,setShared,proofValid,reauthCurrent,canReagree}
}
