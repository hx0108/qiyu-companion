import {randomBytes,randomUUID} from 'node:crypto'
import {one} from './data.mjs'
import {summarizeTargets} from './outbox.mjs'
import {idValid} from './content.mjs'
import {requireThat as check} from './identity.mjs'
import {namesFor} from './names.mjs'
const secret=()=>randomBytes(32).toString('base64url')
const notice='SA-CLOSE-1'
const valid=s=>typeof s==='string' && /^[\w-]{43}$/.test(s)
export function createRights({inside,auth,stores,now,digest,storyExport}) {
  function createExport(token,proof) {
    return inside(token,async(c,a,s)=>{
      check(auth.proofValid(s,proof,a.service_floor),'REAUTH')
      const grant=secret()
      await c.query(`insert into sa.exports(owner,digest,family,epoch,expires,cutoff)
        values(sa.actor(),$1,$2,$3,$4,$5)`,[digest(grant),s.family,a.epoch,now()+600000,now()])
      return grant
    })
  }
  function download(token,grant,{requireRecentReauth=false}={}) {
    return inside(token,async(c,a,s)=>{
      check(valid(grant),'NOT_FOUND')
      const row=await one(c,`delete from sa.exports where digest=$1 and family=$2 and epoch=$3 and expires>$4
        returning cutoff`,[digest(grant),s.family,a.epoch,now()])
      check(row,'NOT_FOUND')
      // Same transaction: an expired proof rolls back the claim before any private data is read.
      if(requireRecentReauth)check(auth.reauthCurrent(s,a),'REAUTH')
      const read=async(sql,args=[])=> (await c.query(sql,args)).rows
      return {version:'me-sa-v1',cutoff:Number(row.cutoff),locale:a.locale,style:a.style,names:namesFor(a),
        ...(storyExport?{stories:await storyExport(c,Number(row.cutoff),now())}:{}),
        manifest:{complaints:'separate_review',risk:'separate_review',settings:'included',chat:'included',
          ...(storyExport?{story:'included'}:{}),
          preferences:'included',consents:'included',personas:'included',rights:'included'},
        personas:await read('select template,version,self_style as "selfStyle",restored_from,restore_reason from sa.personas order by version'),
        turns:await read(`select body,reply,created from sa.turns where state='COMMITTED' and not erased and expires>$1
          and created<=$2 order by ordinal`,[now(),row.cutoff]),
        preferences:await read("select dimension,value,state from sa.assets where state in ('ACTIVE','PAUSED','CONFLICT')"),
        candidates:await read("select dimension,value,state from sa.candidates where state='PENDING' and expires>$1",[now()]),
        consents:await read('select purpose,allowed,version,locale,changed,revision,reason from sa.consents where changed<=$1 order by changed,revision',[row.cutoff]),
        rights:await read('select id,state from sa.tickets')}
    })
  }
  const previewClose=(token,proof,locale,{includePendingExports=false}={})=>inside(token,async(c,a,s)=>{
    check(auth.proofValid(s,proof,a.service_floor),'REAUTH')
    check(['ar-SA','en'].includes(locale))
    await c.query('delete from sa.delete_checks where family=$1',[s.family])
    const preview=await one(c,`insert into sa.delete_checks(owner,family,locale,epoch,expires,display_epoch,notice)
      values(sa.actor(),$1,$2,$3,$4,$5,$6) returning id as challenge,epoch,locale,notice`,
      [s.family,locale,a.epoch,now()+300000,s.display_epoch,notice])
    // Show the account-wide count under the same actor lock. It is never a confirmation field.
    if(includePendingExports)preview.pendingExports=(await one(c,
      'select count(*)::int as n from sa.exports where owner=sa.actor() and epoch=$1 and expires>$2',[a.epoch,now()])).n
    return preview
  })
  const close=(token,b,key=b.challenge)=>inside(token,async(c,a,s)=>{
    check(b.confirmed===true && idValid(b.challenge) && idValid(key) && b.notice===notice &&
      Object.keys(b).every(k=>['challenge','epoch','locale','notice','confirmed'].includes(k)),'CONFIRM')
    check(b.epoch===a.epoch,'IMPACT')
    const accepted=await one(c,`delete from sa.delete_checks where id=$1 and family=$2 and epoch=$3 and locale=$4
      and expires>$5 and display_epoch=$6 and notice=$7 returning id`,[b.challenge,s.family,a.epoch,b.locale,now(),s.display_epoch,notice])
    check(accepted,'CONFIRM')
    const id=randomUUID(),credential=secret()
    await c.query("update sa.accounts set status='CLOSING',epoch=epoch+1,paused=true,memory=false,consent=false,nickname_permission=false,nickname=null,character_label=null")
    await c.query("update sa.turns set state='CANCELLED' where state in ('RESERVED','DISPATCHED')")
    await c.query('delete from sa.exports')
    if(storyExport)await c.query('delete from sa.story_profiles where owner=sa.actor()')
    const time=now(),deadline=time+35*86400000
    await c.query(`insert into sa.receipts(owner,id,digest,created,deadline,submission_digest) values(sa.actor(),$1,$2,$3,$4,$5)`,
      [id,digest(credential),time,deadline,digest(['sa-close',s.family,b.challenge,key])])
    await c.query('select sa.retire()')
    return {status:202,id,credential,stage:'ACCEPTED',deadline,support:'RECEIPT_LOST',...summarizeTargets([])}
  })
  async function receiptProgress(value) {
    check(valid(value),'RECEIPT')
    const credential=secret()
    const row=await one(stores.identity,'select * from sa.exchange_receipt($1,$2,$3)',[digest(value),digest(credential),now()])
    check(row,'RECEIPT')
    return {credential,stage:row.stage,deadline:Number(row.deadline),support:'RECEIPT_LOST',...summarizeTargets(row.targets)}
  }
  async function lookup(value){
    const {credential,stage,deadline}=await receiptProgress(value)
    return {credential,stage,deadline}
  }
  async function anonymous(category) {
    check(['UNSAFE_MAIL','ACCESS_LOST','THIRD_PARTY','RECEIPT_LOST'].includes(category))
    const credential=secret()
    const result=await one(stores.identity,'select sa.submit_guest($1,$2,$3) as id',[category,digest(credential),now()])
    return {id:result.id,credential,state:'OPEN'}
  }
  async function guestStatus(value){
    check(valid(value),'RECEIPT')
    const credential=secret()
    const status=await one(stores.identity,'select * from sa.guest_status($1,$2,$3)',[digest(value),digest(credential),now()])
    check(status,'RECEIPT')
    return {...status,credential}
  }
  const ticket=(token,id)=>inside(token,async c=>{
    check(idValid(id))
    const row=await one(c,'select id,category,state,reason,detail,appealed from sa.tickets where id=$1',[id])
    check(row,'NOT_FOUND')
    return row
  })
  return {createExport,download,previewClose,close,lookup,receiptProgress,ticket,anonymous,guestStatus}
}
