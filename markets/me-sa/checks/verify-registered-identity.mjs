// Local empty PG16 only. The only mail transport here is an in-memory stub.
import assert from 'node:assert/strict'
import {randomBytes,randomUUID} from 'node:crypto'
import {withPG} from './isolated-pg.mjs'
import {one} from '../src/data.mjs'
import {activateLogin} from '../src/login-site.mjs'
import {canonicalEmail,registeredEmailIndex,provisionRegisteredIdentity,createRegisteredIdentity} from '../src/registered-identity.mjs'

await withPG(async(stores,admin)=>{
  const secret=randomBytes(32)
  const first='Noor+one@example.org',second='second@مثال.السعودية',refused='third@example.net',later='late@example.org'
  const emails=[first,second,refused,later]
  const messages=new Map()
  let clock=Date.now(),calls=0
  const now=()=>clock
  const expires=now()+300000
  const profile={secret,admin,emails,batch:'SA-01',expires,now}
  const context=(key=randomUUID())=>({source:'192.0.2.3',key,locale:'ar-SA'})
  const mailbox=async({id,to,message},signal)=>{
    calls++
    if(to===refused)return {id,state:'REJECTED'}
    const code=message.text.match(/\u2066(\d{6})\u2069/)?.[1]
    assert.ok(code&&signal instanceof AbortSignal)
    messages.set(id,{to,code})
    return {id,state:'ACCEPTED'}
  }
  const getCounts=()=>one(admin,'select (select count(*)::int from sa.invites) invites,(select count(*)::int from sa.members) members,(select count(*)::int from sa.sessions where not revoked) active')
  const realmId=(await one(admin,'select realm_id from sa.realm')).realm_id
  const create=(extra={})=>createRegisteredIdentity({secret,stores,realm:realmId,mailbox,now,...extra})
  await assert.rejects(create(),/REGISTRATION_BINDING/)
  // Rollback must undo the permission changes as well as inserted rows and schema.
  await admin.query("create function sa.fail_provision_test() returns trigger language plpgsql as $$ begin raise exception 'STOP_BEFORE_INVITES'; end $$; create trigger test_rollback before insert on sa.invites for each row execute function sa.fail_provision_test()")
  await assert.rejects(provisionRegisteredIdentity(profile),/STOP_BEFORE_INVITES/)
  assert.equal((await one(admin,"select to_regclass('sa.registered_site') site")).site,null)
  assert.equal((await one(stores.identity,"select has_table_privilege(current_user,'sa.invites','INSERT') ok")).ok,true)
  await admin.query('drop trigger test_rollback on sa.invites; drop function sa.fail_provision_test()')
  const {realm}=await provisionRegisteredIdentity(profile)
  assert.equal(realm,realmId)
  await assert.rejects(provisionRegisteredIdentity(profile),/EMPTY_REGISTRATION_SITE_REQUIRED/)
  await assert.rejects(create({secret:randomBytes(32)}),/REGISTRATION_BINDING/)
  await assert.rejects(create({realm:randomUUID()}),/REGISTRATION_BINDING/)
  await assert.rejects(create({stores:{...stores,identity:stores.app}}),/STORE_MISMATCH/)
  await assert.rejects(activateLogin(stores,realm,'MAIL'),{code:'42501'})
  await assert.rejects(stores.identity.query("insert into sa.invites(email_key,batch,expires) values(repeat('a',64),'SA-02',1)"),{code:'42501'})
  for(const role of Object.values(stores))await assert.rejects(role.query('select proof from sa.registered_site'),{code:'42501'})
  const [auth,replica]=await Promise.all([create(),create()])
  assert.ok(!Object.hasOwn(auth,'invite'))
  assert.deepEqual(await getCounts(),{invites:4,members:0,active:0})
  console.log('PASS atomic provisioning rollback, no demo reactivation or runtime invitation imports, wrong key, realm and store denied')
  const issue=(actor,email,key)=>actor.challenge(email,undefined,context(key))
  const input=(email,id)=>({id,email,code:messages.get(id).code})
  const unknown=await issue(auth,'other@example.org')
  assert.equal(calls,0)
  const retry=randomUUID(),start=performance.now()
  const [a,b]=await Promise.all([issue(auth,first,retry),issue(replica,first.toLowerCase(),retry)])
  const elapsed=performance.now()-start
  assert.deepEqual(a,b)
  assert.deepEqual(Object.keys(a),Object.keys(unknown))
  assert.equal(calls,1)
  assert.ok(messages.get(a.id)?.to===canonicalEmail(first))
  await assert.rejects(issue(auth,second,retry),/KEY_CONFLICT/)
  await assert.rejects(auth.login(input(second,a.id)),/INVALID/)
  const login=input(first,a.id)
  login.code=login.code.replace(/\d/g,d=>String.fromCharCode(0x660+Number(d)))
  const attempts=await Promise.allSettled([auth.login(login),replica.login(login)])
  assert.equal(attempts.filter(r=>r.status==='fulfilled').length,1)
  assert.ok(attempts.some(r=>r.status==='rejected'&&r.reason.message==='INVALID'))
  const token=attempts.find(r=>r.status==='fulfilled').value.token
  const user=await auth.session(token)
  assert.ok(user?.email_key===registeredEmailIndex(secret,first,realm))
  const next=await issue(replica,second)
  assert.ok(messages.get(next.id)?.to===canonicalEmail(second))
  const peerToken=(await auth.login(input(second,next.id))).token
  const peer=await auth.session(peerToken)
  assert.ok(peer&&peer.owner!==user.owner)
  const rejected=await issue(auth,refused)
  await assert.rejects(auth.login({id:rejected.id,email:refused,code:'000000'}),/INVALID/)
  assert.deepEqual(await getCounts(),{invites:4,members:2,active:2})
  console.log('PASS two independent accounts, paired send once, login once, Arabic digits and IDN, refusal blocked. Paired challenge ms',elapsed.toFixed(1))
  const pending=await issue(replica,later)
  clock=expires
  await assert.rejects(auth.login(input(later,pending.id)),/INVALID/)
  const before=calls
  await issue(auth,later)
  assert.equal(calls,before)
  await stores.ops.query('update sa.switches set service=false,invitations=false')
  const reopened=await create()
  assert.deepEqual(await one(stores.ops,'select invitations,service from sa.switches'),{invitations:false,service:false})
  await assert.rejects(provisionRegisteredIdentity({...profile,expires:now()+86400000}),/EMPTY_REGISTRATION_SITE_REQUIRED/)
  clock+=86400000
  const returnCode=await issue(reopened,first)
  const returning=await reopened.login(input(first,returnCode.id))
  assert.ok((await reopened.session(returning.token)).owner===user.owner)
  assert.equal((await getCounts()).members,2)
  const storage=await admin.query("select row_to_json(t) as record from sa.members t union all select row_to_json(t) from sa.challenges t union all select row_to_json(t) from sa.mail_attempts t union all select row_to_json(t) from sa.invites t union all select row_to_json(t) from sa.sessions t union all select row_to_json(t) from sa.registered_site t")
  const raw=JSON.stringify(storage.rows)
  assert.ok(!raw.includes('@')&&![token,peerToken,returning.token,secret.toString('hex')].some(x=>raw.includes(x)))
  for(const {code} of messages.values())assert.ok(!raw.includes('"'+code+'"'))
  console.log('PASS deadline at exact boundary, next-day return retains owner, no reseeding or reopening after halt, no address, raw token or code in identity rows. Real email 0')
})
