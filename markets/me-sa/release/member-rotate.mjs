// Offline administrator operation only. Stop the service and its socket, without
// changing the site's emergency switches. Never run this from the service process.
import {authorizeRenewal} from './member-renewal.mjs'
import {sealMemberCohort} from './member-cohort.mjs'
import {sha} from './manifest.mjs'

const check=value=>{if(!value)throw Error('REFUSED')}
const otherClients=`not exists(select from pg_stat_activity where datname=current_database()
    and backend_type='client backend' and pid<>pg_backend_pid())`
const target=`select current_database()='qiyu_sa_member' and session_user='postgres' and current_user=session_user
  and current_setting('role') in ('none','postgres') and inet_server_addr() is null
  and current_setting('port')=$1 and current_setting('server_version_num')::int between 160000 and 169999
  and current_setting('server_encoding')='UTF8' and not pg_is_in_recovery()
  and pg_try_advisory_xact_lock(7182,42) and `+otherClients+`
  and (select count(*)=4 and bool_and(datname in ('postgres','template0','template1','qiyu_sa_member')
       and datistemplate=(datname in ('template0','template1')) and datdba='postgres'::regrole) from pg_database)
  and not exists(select from pg_roles where rolname not in ('postgres','sa_identity','sa_app','sa_ops',
       'sa_worker','sa_safety_review','sa_release_review') and (oid>=16384 or rolname!~'^pg_'))
  and not exists(select from pg_prepared_xacts) and not exists(select from pg_replication_slots)
  and not exists(select from pg_subscription) and not exists(select from pg_publication)
  and not exists(select from pg_event_trigger) and not exists(select from pg_default_acl)
  and not exists(select from pg_namespace where nspname not in
       ('pg_catalog','pg_toast','information_schema','public','sa','sa_luna'))
  and (select count(*)=2 from pg_namespace where nspname in ('sa','sa_luna') and nspowner='postgres'::regrole)
  as correct_target`

// New runtimes hold the corresponding shared advisory lock. Also exclude older
// clients and concurrent administration, without waiting behind live work.
const locks=`lock table sa.switches,sa.realm,sa.member_release,sa.registered_site,sa.login_site,
  sa.ops_audit,sa.invites,sa.turns,sa.usage_journal,sa_luna.budget,sa_luna.charges,
  sa.mail_attempts in access exclusive mode nowait`

const state=`select r.realm_id=$1 and r.market='SA' and r.stage='PRODUCTION' and r.revision=2
    and s.singleton and s.initialized and not exists(select from sa.login_site)
    and p.singleton and p.digest=$2 and p.expires_at=to_timestamp($3::double precision/1000)
    and p.expires_at>clock_timestamp() and to_timestamp($5::double precision/1000)<=clock_timestamp()
    and exists(select from sa.switches where id and service and invitations and updated=0)
    and (select count(*)=1 from sa.ops_audit where event='MEMBER_OPEN')
    and not exists(select from sa.ops_audit where event='HALT')
    and b.singleton and b.enabled and b.limit_nano=$4 and b.held_nano=0
    and b.observed_nano+12627875<=b.limit_nano
    and b.observed_nano=(select coalesce(sum(amount_nano),0) from sa_luna.charges)
    and not exists(select from sa_luna.charges where receipt_hash is null or amount_nano is null)
    and not exists(select from sa.turns where state in ('RESERVED','DISPATCHED','UNKNOWN'))
    and not exists(select from sa.mail_attempts where outcome in ('PENDING','UNKNOWN'))
    and exists(select from sa.usage_alerts(0) where uncertain=0 and variance=0)
    and not exists(select from sa.usage_journal j left join sa_luna.charges x using(attempt)
      where j.delivery in ('DISPATCHED','UNKNOWN') or
        (j.delivery='COMMITTED' and (x.inputs is null or x.inputs is distinct from j.reported)))
    and `+otherClients+` as can_rotate,
    to_regclass('sa.member_renewals') is not null as has_audit
  from sa.realm r join sa.registered_site s using(realm_id) join sa.member_release p using(realm_id)
    join sa_luna.budget b using(realm_id)`

const createAudit=`create table sa.member_renewals(
  previous_digest text primary key check(previous_digest~'^[0-9a-f]{64}$'),
  release_digest text not null unique check(release_digest~'^[0-9a-f]{64}$' and release_digest<>previous_digest),
  action text not null check(action in ('RENEW','ROLLBACK')),
  issued_at timestamptz not null,expires_at timestamptz not null,rotated_at timestamptz not null,
  check(issued_at<=rotated_at and rotated_at<expires_at)
);
revoke all on sa.member_renewals from public`

// A missing or unrelated audit tail cannot become a new beginning. Both directions
// are unique and a fresh ROLLBACK must itself be signed, never reuse old bytes.
const history=`select c.relowner='postgres'::regrole and c.relkind='r' and c.relpersistence='p'
  and not c.relhastriggers and not c.relhasrules and not c.relispartition and not c.relrowsecurity
  and not exists(select from aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) a where a.grantee<>c.relowner)
  and not exists(select from pg_attribute where attrelid=c.oid and attacl is not null)
  and not exists(select from pg_inherits where inhparent=c.oid or inhrelid=c.oid)
  and not exists(select from sa.member_renewals where previous_digest in ($1,$2) or release_digest=$2)
  and case when $3::text is null then not exists(select from sa.member_renewals)
    else exists(select from sa.member_renewals where previous_digest=$3 and release_digest=$1
      and expires_at=to_timestamp($4::double precision/1000) and issued_at=to_timestamp($5::double precision/1000))
    end as valid_history from pg_class c where c.oid='sa.member_renewals'::regclass`

const swap=`with stamp as materialized (select clock_timestamp() as at), changed as (
  update sa.member_release set digest=$2,expires_at=to_timestamp($3::double precision/1000)
   from stamp where singleton and realm_id=$4 and digest=$1 and expires_at=to_timestamp($5::double precision/1000)
     and expires_at>stamp.at and stamp.at>=to_timestamp($6::double precision/1000)
     and exists(select from sa.switches where id and service and invitations and updated=0)
   returning digest,expires_at)
  insert into sa.member_renewals(previous_digest,release_digest,action,issued_at,expires_at,rotated_at)
    select $1,changed.digest,$7,to_timestamp($6::double precision/1000),changed.expires_at,stamp.at
    from changed cross join stamp`
const verify=`select digest=$1 and expires_at=to_timestamp($2::double precision/1000)
  and expires_at>clock_timestamp() and to_timestamp($3::double precision/1000)>clock_timestamp()
  and to_timestamp($4::double precision/1000)<=clock_timestamp() and sa.member_ready()
  and exists(select from sa.member_renewals where previous_digest=$5 and release_digest=$1)
  and `+otherClients+` as completed from sa.member_release where singleton`

export async function rotateMemberRelease(admin,previous,next){
  let db,phase='AUTHORIZATION',discard=false
  try{
    check(arguments.length===3)
    const {previousDigest,releaseDigest,realm,previousExpiresAt,expiresAt,issuedAt,limitNano,count,action}=
      authorizeRenewal(previous,next,Date.now())
    // Copy only the signed scalar commitments needed below, before any await.
    const old=Buffer.from(previous.data),manifest=JSON.parse(old)
    const approval=JSON.stringify(previous.application),binding=JSON.stringify(previous.binding)
    check(sha(old)===previousDigest&&sha(approval)===manifest.decisionDigest&&sha(binding)===manifest.bindingDigest)
    const predecessor=JSON.parse(approval).renewal?.from??null
    const port=JSON.parse(binding).dbPort
    phase='POOL'
    const options=admin?.options
    check(typeof admin?.connect==='function'&&options?.max===1&&options.user==='postgres'&&
      options.host==='/run/qiyu-sa-member-pg'&&options.port===port&&options.database==='qiyu_sa_member'&&
      !options.connectionString&&!options.stream&&options.ssl===false)
    phase='CONNECT'
    db=await admin.connect()
    phase='TARGET'
    await db.query('begin')
    await db.query("set local search_path=pg_catalog; set local lock_timeout='2s'; set local statement_timeout='20s'")
    const valid=async(sql,args,name)=>{
      const {rows}=await db.query(sql,args)
      check(rows.length===1&&rows[0][name]===true)
      return rows[0]
    }
    await valid(target,[String(port)],'correct_target')
    phase='STATE'
    await db.query(locks)
    await db.query('select pg_stat_clear_snapshot()')
    const {has_audit}=await valid(state,[realm,previousDigest,previousExpiresAt,limitNano,issuedAt],'can_rotate')
    phase='COHORT'
    await sealMemberCohort(db,{realm,cohortDigest:manifest.cohortDigest,count})
    phase='HISTORY'
    check(has_audit===(predecessor!==null))
    if(has_audit)await db.query('lock table sa.member_renewals in access exclusive mode nowait')
    else await db.query(createAudit)
    await valid(history,[previousDigest,releaseDigest,predecessor,previousExpiresAt,manifest.issuedAt],'valid_history')
    phase='SWAP'
    const live=()=>{
      const now=Date.now()
      check(issuedAt<=now&&now<previousExpiresAt&&now<expiresAt)
    }
    live()
    const result=await db.query(swap,[previousDigest,releaseDigest,expiresAt,realm,previousExpiresAt,issuedAt,action])
    check(result.rowCount===1)
    phase='VERIFY'
    await db.query('select pg_stat_clear_snapshot()')
    await valid(verify,[releaseDigest,expiresAt,previousExpiresAt,issuedAt,previousDigest],'completed')
    live()
    phase='COMMIT'
    await db.query('commit')
    return Object.freeze({action,count})
  }catch{
    if(db)try{await db.query('rollback')}catch{discard=true;phase='ROLLBACK'}
    throw Error('MEMBER_ROTATE_'+phase)
  }finally{db?.release(discard)}
}
