// Offline administrator operation. This file is excluded from the service artifact.
// Trusted inputs come from the same independent deployment mounts as the service.
import {createHmac,timingSafeEqual} from 'node:crypto'
import {registeredEmailIndex} from '../src/registered-identity.mjs'
import {one,transaction} from '../src/data.mjs'
import {authenticateMember} from './member-authorization.mjs'
import {decodeMemberSecrets} from './member-start.mjs'
import {sealMemberCohort} from './member-cohort.mjs'
import {insist,sha} from './manifest.mjs'
import {reviewMemberEvidence} from '../review/release.mjs'
import {hash} from '../review/evidence-key.mjs'
import {reviewPublic} from '../review/public.mjs'
import {publicPolicy} from '../src/pilot-disclosure.mjs'
import {readFile} from 'node:fs/promises'

export function memberCohort({secret,realm,emails,batch,expires}){
  insist(Array.isArray(emails)&&emails.length>=1&&emails.length<=5&&typeof batch==='string'&&
    /^SA-[A-Z0-9-]{1,40}$/.test(batch)&&Number.isSafeInteger(expires),'MEMBER_COHORT')
  const recipients=Array.from(emails,email=>registeredEmailIndex(secret,email,realm)).sort()
  insist(new Set(recipients).size===recipients.length,'MEMBER_COHORT')
  const key=createHmac('sha256',secret).update('SA:registered:v1:'+realm).digest()
  const proof=createHmac('sha256',key).update(JSON.stringify(['site','attach'])).digest('hex')
  const digest=sha(JSON.stringify({realm,proof,batch,expires,recipients}))
  return {digest,proof,recipients}
}

export function prepareMemberOpening(authorization,cohort){
  const approved=authenticateMember({...authorization,now:Date.now()})
  const {application,report}=authorization
  const manifest=JSON.parse(authorization.data)
  if(approved.publicRegistration){
    const {secret,...policy}=cohort
    insist(reviewPublic(application,manifest,report).advice==='REVIEW_PUBLIC'&&
      Buffer.isBuffer(secret)&&secret.length===32&&hash(policy)===hash(publicPolicy),'PUBLIC_PREFLIGHT')
    const key=createHmac('sha256',secret).update('SA:registered:v1:'+approved.realm).digest()
    const proof=createHmac('sha256',key).update(JSON.stringify(['site','attach'])).digest('hex')
    return {...approved,proof,expires:approved.expiresAt,recipients:[]}
  }
  // The offline checklist only vetoes a release. The separate authority is a pair of
  // signatures over this exact release, evidence, cohort, validity period and budget.
  const preflight=reviewMemberEvidence(application,manifest,report)
  insist(preflight.advice==='REVIEW_FIRST_FIVE'&&preflight.missing.length===0&&
    manifest.decisionDigest===hash(application)&&manifest.evalReport===hash(report)&&
    !(application.profile&&Object.hasOwn(application,'renewal')),'MEMBER_PREFLIGHT')
  const {realm,releaseDigest,cohortDigest,limitNano,expiresAt}=approved
  const {expires,batch}=cohort
  const {digest,proof,recipients}=memberCohort({...cohort,realm})
  insist(digest===cohortDigest&&recipients.length===application.requested&&expires>Date.now()&&expires<=expiresAt,'MEMBER_COHORT')
  return {realm,releaseDigest,cohortDigest,limitNano,expiresAt,expires,batch,proof,recipients}
}

// The administrator inspects the full sealed catalog on this same connection
// first. Re-check mutable state under lock before sending a single bind value.
const target=`select system_user='peer:root' and inet_server_addr() is null
  and current_setting('port')='5432' and current_setting('listen_addresses')=''
  and current_setting('unix_socket_directories')='/run/qiyu-sa-member-pg'
  and current_setting('data_directory')='/var/lib/postgresql/data'
  and current_setting('hba_file')='/var/lib/postgresql/data/member_hba.conf'
  and current_setting('ident_file')='/var/lib/postgresql/data/member_ident.conf'
  and current_setting('server_version_num')::int between 160000 and 169999
  and current_setting('session_replication_role')='origin' and not pg_is_in_recovery()
  and current_setting('password_encryption')='scram-sha-256'
  and current_setting('log_statement')='none' and current_setting('log_duration')='off'
  and current_setting('log_min_error_statement')='panic' and current_setting('log_error_verbosity')='terse'
  and current_setting('log_min_duration_statement')='-1' and current_setting('log_min_duration_sample')='-1'
  and current_setting('log_transaction_sample_rate')::numeric=0
  and current_setting('log_parameter_max_length')='0' and current_setting('log_parameter_max_length_on_error')='0'
  and current_setting('shared_preload_libraries')='' and current_setting('session_preload_libraries')=''
  and not exists(select from pg_stat_activity where pid<>pg_backend_pid() and backend_type='client backend')
  and not exists(select from pg_event_trigger) and not exists(select from pg_prepared_xacts)
  and not exists(select from pg_replication_slots) and not exists(select from pg_subscription)
  and pg_try_advisory_xact_lock(7182,42)
  and (select count(*)=6 and bool_and(not rolcanlogin and rolpassword is null and rolvaliduntil is null
    and not rolinherit and not rolsuper and not rolcreaterole and not rolcreatedb and not rolreplication
    and not rolbypassrls and not exists(select from pg_auth_members m where m.member=r.oid or m.roleid=r.oid)
    and rolname in ('sa_identity','sa_app','sa_ops','sa_worker','sa_safety_review','sa_release_review'))
    from pg_authid r where rolname<>'postgres' and (oid>=16384 or rolname!~'^pg_'))
  and not exists(select from sa.accounts) and not exists(select from sa.members)
  and not exists(select from sa.sessions) and not exists(select from sa.invites)
  and not exists(select from sa.registered_site) and not exists(select from sa.member_release)
  and to_regclass('sa.member_cohort') is null
  and exists(select from sa_luna.budget where not enabled and limit_nano=0 and held_nano=0 and observed_nano=0)
  as first_target`

// PostgreSQL cannot bind a DDL password. Supply only a transaction-local
// parameter, quote it server-side, then clear it before writing any site data.
const activate=`do $open$
declare name_part text;
begin
  foreach name_part in array array['identity','app','ops','worker'] loop
    execute format('alter role %I login password %L','sa_'||name_part,
      current_setting('qiyu_sa.first_credentials')::jsonb->>name_part);
  end loop;
  perform set_config('qiyu_sa.first_credentials','',true);
end
$open$`

const applied=`select clock_timestamp()<to_timestamp($1::double precision/1000)
  and not exists(select from pg_stat_activity where pid<>pg_backend_pid() and backend_type='client backend')
  and (select count(*)=4 and bool_and(rolcanlogin and rolpassword is not null and rolpassword like 'SCRAM-SHA-256$%')
    from pg_authid where rolname in ('sa_identity','sa_app','sa_ops','sa_worker'))
  and (select count(*)=2 and bool_and(not rolcanlogin and rolpassword is null) from pg_authid
    where rolname in ('sa_safety_review','sa_release_review'))
  and (select count(*)=$2 and count(*) filter(where claimed)=0 from sa.invites) as first_applied`

export async function provisionMemberRelease(admin,authorization,cohort){
  return commitOpening(admin,prepareMemberOpening(authorization,cohort))
}

export async function openMemberRoles(admin,authorization,cohort,raw){
  let credentials
  try{
    const plan=prepareMemberOpening(authorization,cohort)
    insist(!Object.hasOwn(authorization.application,'renewal')&&authorization.binding.dbPort===5432&&
      Buffer.isBuffer(raw)&&raw.length<=8192&&sha(raw)===authorization.binding.credentials,'MEMBER_BINDING')
    credentials=decodeMemberSecrets(raw)
    insist(timingSafeEqual(credentials.identitySecret,cohort.secret)&&
      Object.values(credentials.passwords).every(value=>!/^(?:md5[0-9a-f]{32}$|scram-)/i.test(value)),'MEMBER_CREDENTIALS')
    return await commitOpening(admin,plan,credentials.passwords)
  }catch{throw Error('MEMBER_OPEN_REFUSED')}
  finally{credentials?.identitySecret.fill(0);credentials?.webSecret.fill(0)}
}

async function commitOpening(admin,plan,passwords){
  const {realm,releaseDigest,cohortDigest,limitNano,expiresAt,expires,batch,proof,recipients}=plan
  return transaction(admin,null,async db=>{
    if(passwords)await db.query("set local search_path=pg_catalog; set local lock_timeout='5s'")
    const state=await one(db,`select current_database()='qiyu_sa_member' and current_user='postgres'
      and session_user='postgres' and market='SA' and stage='PRODUCTION' and revision=2
      and realm_id=$1 and clock_timestamp()<to_timestamp($2::double precision/1000) as ready from sa.realm`,[realm,expires])
    insist(state?.ready,'MEMBER_STORE')
    const closed=await one(db,'select id from sa.switches where id and updated=0 and not service and not invitations for update')
    insist(closed?.id,'MEMBER_CLOSED')
    if(passwords){
      await db.query('lock table sa.accounts,sa.members,sa.sessions,sa.invites,sa.registered_site,sa.member_release,sa_luna.budget in access exclusive mode nowait')
      insist((await one(db,target))?.first_target===true,'MEMBER_ROLE_TARGET')
      await db.query("select set_config('qiyu_sa.first_credentials',$1,true) is not null",[JSON.stringify(passwords)])
      await db.query(activate)
    }
    await db.query('insert into sa.registered_site(realm_id,proof,initialized) values($1,$2,true)',[realm,proof])
    await db.query('insert into sa.member_release(realm_id,digest,expires_at) values($1,$2,to_timestamp($3::double precision/1000))',
      [realm,releaseDigest,expiresAt])
    if(plan.publicRegistration){
      await db.query(await readFile(new URL('./public-registration.sql',import.meta.url),'utf8'))
      await db.query('insert into sa.public_registration(release_digest,policy_digest) values($1,$2)',
        [releaseDigest,cohortDigest])
    }else{
      await db.query('insert into sa.invites(email_key,batch,expires) select k,$2,$3 from unnest($1::text[]) k',
        [recipients,batch,expires])
      await sealMemberCohort(db,{realm,cohortDigest,count:recipients.length})
    }
    const budget=await db.query(`update sa_luna.budget set enabled=true,limit_nano=$1
      where realm_id=$2 and not enabled and limit_nano=0 and held_nano=0 and observed_nano=0`,[limitNano,realm])
    insist(budget.rowCount===1,'MEMBER_BUDGET')
    const opened=await db.query('update sa.switches set invitations=true,service=true where id returning service and invitations as active')
    insist(opened.rowCount===1&&opened.rows[0].active===true,'MEMBER_CLOSED')
    if(passwords){
      await db.query('select pg_stat_clear_snapshot()')
      insist((await one(db,applied,[expires,plan.publicRegistration?0:5]))?.first_applied===true,'MEMBER_ROLE_STATE')
    }
    return {count:recipients.length}
  })
}
