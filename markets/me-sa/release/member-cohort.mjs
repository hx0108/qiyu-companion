// Offline administration, in the caller's existing PG16 transaction. Never put
// an invitation key, member ID, proof, timestamp or per-person delta in the seal.
const target=`select current_database()='qiyu_sa_member' and current_user='postgres' and session_user=current_user
  and current_setting('server_version_num')::int between 160000 and 169999 and not pg_is_in_recovery()
  and current_setting('session_replication_role')='origin' and not exists(select from pg_default_acl)
  and exists(select from sa.realm r join sa.registered_site s using(realm_id)
    where r.market='SA' and r.stage='PRODUCTION' and r.revision=2 and r.realm_id=$1 and s.initialized)
  and exists(select from pg_trigger where tgrelid='sa.invites'::regclass and tgname='on_member_claim'
    and tgfoid='sa.guard_member_enrollment()'::regprocedure and tgenabled='O') as cohort_target,
  to_regclass('sa.member_cohort') is not null as sealed`

// Non-empty sets use the exact byte representation signed by memberCohort.
// The empty set retains only the realm and site proof inside the hash.
const install=`create table sa.member_cohort(
  singleton boolean primary key default true check(singleton),
  cohort_digest text not null check(cohort_digest~'^[0-9a-f]{64}$'),
  original_count integer not null check(original_count=5),
  remaining_digest text not null check(remaining_digest~'^[0-9a-f]{64}$'),
  remaining_count integer not null check(remaining_count between 0 and original_count)
);
revoke all on sa.member_cohort from public;

create function sa.cohort_measure(skip_key text) returns table(digest text,n integer)
language sql stable set search_path=pg_catalog as $$
  with cohort as (
    select min(batch) as batch,min(expires) as expires,count(*)::int as size,
      string_agg('"'||email_key||'"',',' order by email_key collate "C") as recipients
    from sa.invites where skip_key is null or email_key<>skip_key
    having count(*)=0 or (count(distinct batch)=1 and count(distinct expires)=1
      and bool_and(batch~'^SA-[A-Z0-9-]{1,40}$' and email_key~'^[0-9a-f]{64}$'))
  )
  select encode(sha256(convert_to('{"realm":"'||s.realm_id::text||'","proof":"'||s.proof||
    '","batch":'||coalesce('"'||c.batch||'"','null')||',"expires":'||coalesce(c.expires::text,'null')||
    ',"recipients":['||coalesce(c.recipients,'')||']}','UTF8')),'hex'),c.size
  from sa.registered_site s cross join cohort c where s.singleton and s.initialized
$$;
revoke all on function sa.cohort_measure(text) from public;

create function sa.guard_member_cohort() returns trigger
language plpgsql security definer set search_path=pg_catalog as $$
declare seal sa.member_cohort;
begin
  if current_database()<>'qiyu_sa_member' or tg_table_schema<>'sa' then raise exception 'COHORT'; end if;
  if tg_op='UPDATE' and tg_table_name='invites' then
    -- Keep the existing on_member_claim trigger and require a single false-to-true transition.
    if session_user='sa_identity' and not old.claimed and new.claimed and
       (new.email_key,new.batch,new.expires)=(old.email_key,old.batch,old.expires)
    then return new; end if;
  elsif tg_op='DELETE' and session_user='sa_worker' then
    if tg_table_name='invites' and tg_when='BEFORE' then
      -- The normal cleanup worker already holds this receipt and has removed
      -- the account, sessions and codes. Nothing here depends on a live permit.
      if not old.claimed or not exists(
        select from sa.members m join sa.receipts r using(owner)
        where m.email_key=old.email_key and not m.active and r.stage='ACCEPTED' and r.verified is null
          and r.submission_digest is not null and r.digest~'^[0-9a-f]{64}$'
          and not exists(select from sa.accounts where owner=m.owner)
          and not exists(select from sa.sessions where owner=m.owner)
          and not exists(select from sa.challenges where email_key=m.email_key)
          and (select count(*)=5 from sa.erase_outbox q where q.owner=m.owner and q.subject=m.owner
            and q.request_id=r.id and q.scope='account' and q.created=r.created)
        for update of m,r)
      then raise exception 'COHORT_ERASURE'; end if;
      select * into strict seal from sa.member_cohort where singleton for update;
      if not exists(select from sa.cohort_measure(null) where n=seal.remaining_count and digest=seal.remaining_digest)
      then raise exception 'COHORT_MISMATCH'; end if;
      update sa.member_cohort set remaining_count=v.n,remaining_digest=v.digest
        from sa.cohort_measure(old.email_key) v where singleton and v.n=seal.remaining_count-1;
      if not found then raise exception 'COHORT_MISMATCH'; end if;
      return old;
    elsif tg_table_name='invites' and tg_when='AFTER' then
      if not exists(select from sa.members where email_key=old.email_key) then return old; end if;
    elsif tg_table_name='members' and tg_when='AFTER' then
      -- The existing worker removes the invite first, then the inactive member,
      -- then finishes the original receipt. Check all three at COMMIT.
      if not old.active and not exists(select from sa.invites where email_key=old.email_key)
        and exists(select from sa.receipts where owner=old.owner and stage='LOCAL_ERASED'
          and submission_digest is not null and verified>=created and xmin=pg_current_xact_id()::xid)
      then return old; end if;
    end if;
  end if;
  raise exception 'COHORT_LOCKED';
end $$;
revoke all on function sa.guard_member_cohort() from public;

create trigger cohort_invitation before insert or update or delete on sa.invites
  for each row execute function sa.guard_member_cohort();
create trigger cohort_truncate before truncate on sa.invites execute function sa.guard_member_cohort();
create trigger cohort_identity before update of owner,email_key on sa.members
  for each row execute function sa.guard_member_cohort();
create constraint trigger cohort_invite_removed after delete on sa.invites
  deferrable initially deferred for each row execute function sa.guard_member_cohort();
create constraint trigger cohort_member_removed after delete on sa.members
  deferrable initially deferred for each row execute function sa.guard_member_cohort()`

const seed=`insert into sa.member_cohort(cohort_digest,original_count,remaining_digest,remaining_count)
  select digest,n,digest,n from sa.cohort_measure(null) where digest=$1 and n=$2`
const verify=`select c.cohort_digest=$1 and c.original_count=$2 and c.remaining_count=m.n and c.remaining_digest=m.digest
  and (m.n<c.original_count or m.digest=c.cohort_digest)
  and exists(select from pg_class t where t.oid='sa.member_cohort'::regclass and t.relowner='postgres'::regrole
    and t.relkind='r' and t.relpersistence='p' and not t.relhastriggers and not t.relhasrules and not t.relrowsecurity
    and not exists(select from aclexplode(coalesce(t.relacl,acldefault('r',t.relowner))) a where a.grantee<>t.relowner)
    and not exists(select from pg_attribute where attrelid=t.oid and attacl is not null))
  and (select count(*)=2 from pg_proc p where p.oid in
    ('sa.guard_member_cohort()'::regprocedure,'sa.cohort_measure(text)'::regprocedure)
    and p.proowner='postgres'::regrole and not exists(
      select from aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a where a.grantee<>p.proowner))
  and (select count(*)=5 from pg_trigger t where tgfoid='sa.guard_member_cohort()'::regprocedure and tgenabled='O'
    and ((tgrelid='sa.invites'::regclass and ((tgname='cohort_invitation' and tgtype=31)
        or (tgname='cohort_truncate' and tgtype=34)
        or (tgname='cohort_invite_removed' and tgtype=9 and tgdeferrable and tginitdeferred)))
      or (tgrelid='sa.members'::regclass and ((tgname='cohort_identity' and tgtype=19)
        or (tgname='cohort_member_removed' and tgtype=9 and tgdeferrable and tginitdeferred)))))
  as cohort_valid from sa.member_cohort c cross join sa.cohort_measure(null) m where c.singleton`

export async function sealMemberCohort(db,options){
  let stage='INPUT'
  try{
    const {realm,cohortDigest,count}=options
    if(Reflect.ownKeys(options).length!==3||typeof db?.query!=='function'||count!==5||
      typeof realm!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(realm)||
      typeof cohortDigest!=='string'||!/^[a-f0-9]{64}$/.test(cohortDigest))throw Error()
    stage='TARGET'
    // LOCK outside an explicit transaction fails before any DDL.
    await db.query('lock table sa.realm,sa.registered_site,sa.invites,sa.members in access exclusive mode nowait')
    await db.query('set local search_path=pg_catalog')
    const {rows}=await db.query(target,[realm])
    if(rows.length!==1||rows[0].cohort_target!==true)throw Error()
    const values=[cohortDigest,count]
    if(rows[0].sealed===false){
      stage='INSTALL'
      await db.query(install)
      stage='SEED'
      if((await db.query(seed,values)).rowCount!==1)throw Error()
    }else{
      stage='LOCK'
      await db.query('lock table sa.member_cohort in access exclusive mode nowait')
    }
    stage='VERIFY'
    const result=await db.query(verify,values)
    if(result.rows.length!==1||result.rows[0].cohort_valid!==true)throw Error()
  }catch{throw Error('MEMBER_COHORT_'+stage)}
}
