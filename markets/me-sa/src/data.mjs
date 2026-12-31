// Every connection is explicitly supplied. Never infer a database from a process default.
export async function verifyStores(stores) {
  return inspectStores(stores,'qiyu_sa_lab','SYNTHETIC')
}

async function inspectStores(stores,database,stage,realm) {
  for (const role of ['identity','app','worker','ops']) {
    const {rows}=await stores[role].query(`select current_database() as db,current_user as actor,
      market,stage,revision,realm_id,
      to_regclass('sa.login_site') is not null and
        to_regprocedure('sa.activate_login(text,text,text[])') is not null and
        not has_any_column_privilege(current_user,to_regclass('sa.login_site'),'SELECT,INSERT,UPDATE') and
        exists(select from pg_attribute where attrelid=to_regclass('sa.members') and attname='session_version' and not attisdropped) and
        exists(select from pg_attribute where attrelid=to_regclass('sa.sessions') and attname='generation' and not attisdropped) and
        exists(select from pg_attribute where attrelid=to_regclass('sa.challenges') and attname='session_version' and not attisdropped)
        as login_ready,
      to_regclass('sa.rights_limits') is not null and
        to_regprocedure('sa.reserve_rights(text)') is not null and
        to_regprocedure('sa.exchange_receipt(text,text,bigint)') is not null and
        not has_any_column_privilege('sa_identity',to_regclass('sa.receipts'),'SELECT,UPDATE') and
        not has_table_privilege(current_user,to_regclass('sa.rights_limits'),'INSERT,UPDATE,DELETE,SELECT') as receipt_ready,
      to_regclass('sa.restart_cases') is not null and to_regclass('sa.restart_leases') is not null and
        exists(select from pg_trigger where tgrelid=to_regclass('sa.switches') and tgname='on_switch'
          and tgfoid=to_regprocedure('sa.guard_switch()') and tgenabled='O') and
        to_regprocedure('sa.restart_decide(uuid,text,text)') is not null and
        not has_function_privilege(current_user,to_regprocedure('sa.restart_decide(uuid,text,text)'),'EXECUTE') and
        not has_table_privilege(current_user,to_regclass('sa.restart_cases'),'INSERT,UPDATE,DELETE,SELECT') and
        not has_table_privilege(current_user,to_regclass('sa.restart_leases'),'INSERT,UPDATE,DELETE,SELECT') as restart_ready,
      exists(select from pg_class where oid=to_regclass('sa.activity_windows') and relrowsecurity and relforcerowsecurity)
        and exists(select from pg_trigger where tgrelid=to_regclass('sa.accounts') and tgname='on_activity_stop' and tgenabled='O')
        and to_regprocedure('sa.purge_activity(bigint)') is not null
        and not has_table_privilege('sa_ops',to_regclass('sa.activity_windows'),'SELECT')
        and not has_table_privilege('sa_identity',to_regclass('sa.activity_windows'),'SELECT')
        and not has_table_privilege('sa_worker',to_regclass('sa.activity_windows'),'SELECT') as activity_ready,
      to_regclass('sa.consent_by_purpose') is not null and
        to_regclass('sa.mail_attempts') is not null and
        exists(select from pg_constraint where conrelid=to_regclass('sa.accounts') and conname='explicit_nickname' and convalidated) and
        to_regprocedure('sa.purge_mail_attempts(bigint)') is not null and
        exists(select from pg_attribute where attrelid='sa.challenges'::regclass and attname='can_verify' and not attisdropped) and
        not has_table_privilege('sa_app',to_regclass('sa.mail_attempts'),'SELECT') and
        not has_table_privilege('sa_ops',to_regclass('sa.mail_attempts'),'SELECT') and
        not has_table_privilege('sa_worker',to_regclass('sa.mail_attempts'),'SELECT') and
        to_regprocedure('sa.verification_floor(text)') is not null and
        to_regprocedure('sa.credential_floor(uuid)') is not null and
        exists(select from pg_constraint where conrelid='sa.personas'::regclass and conname='restore_same_owner') and
        not has_table_privilege('sa_app','sa.personas','UPDATE,DELETE') and
        not has_table_privilege('sa_app','sa.consents','UPDATE,DELETE,SELECT') as consent_ready,
      to_regclass('sa.usage_journal') is not null and (select count(*)=2 from pg_trigger
        where tgrelid='sa.turns'::regclass and tgenabled='O' and tgname in ('on_turn_usage','on_unsent_hold')) as usage_ready,
      to_regclass('sa.erase_outbox') is not null and
        (select count(*)=2 from pg_trigger where tgenabled='O' and
          ((tgrelid='sa.deletion_jobs'::regclass and tgname='on_delete_job') or
           (tgrelid='sa.receipts'::regclass and tgname='on_close_receipt'))) as erasure_ready from sa.realm`)
    const r=rows[0]
    if (rows.length!==1 || r.market!=='SA' || r.stage!==stage || r.revision!==2 || !r.erasure_ready || !r.usage_ready ||
      !r.consent_ready || !r.activity_ready || !r.restart_ready || !r.receipt_ready || !r.login_ready ||
      r.db!==database || r.actor!=='sa_'+role || (realm && realm!==r.realm_id)) throw Error('STORE_MISMATCH')
    realm=r.realm_id
  }
  return realm
}

// A read-only diagnostic. Passing it never grants a pool production access.
export async function verifyProductionStores(stores,realm) {
  if(typeof realm!=='string'||!realm)throw Error('STORE_MISMATCH')
  await inspectStores(stores,'qiyu_sa_member','PRODUCTION',realm)
  for(const role of ['identity','app','worker','ops']){
    const row=await one(stores[role],`select current_database()='qiyu_sa_member' and
      current_user=session_user and current_user=$1 and market='SA' and stage='PRODUCTION'
      and realm_id=$2 and revision=2 and sa.member_ready()
      and exists(select from pg_roles p where p.rolname=current_user and p.rolcanlogin
        and not p.rolsuper and not p.rolcreatedb and not p.rolcreaterole and not p.rolreplication
        and not p.rolbypassrls and not exists(select from pg_auth_members m where m.member=p.oid))
      and not has_schema_privilege(current_user,'sa','CREATE')
      and (has_schema_privilege(current_user,'sa_luna','USAGE')=(current_user='sa_worker'))
      and (has_function_privilege(current_user,'sa.activate_registered(text)','EXECUTE')=(current_user='sa_ops'))
      and (has_function_privilege(current_user,'sa.member_authorized(text)','EXECUTE')=(current_user='sa_ops'))
      and (has_function_privilege(current_user,'sa.member_release_valid(text)','EXECUTE')=(current_user='sa_ops'))
      and not has_function_privilege(current_user,'sa.activate_login(text,text,text[])','EXECUTE')
      and not has_any_column_privilege(current_user,'sa.registered_site','SELECT,UPDATE,INSERT')
      and not has_any_column_privilege(current_user,'sa.invites','INSERT')
      and (has_column_privilege(current_user,'sa.turns','body','SELECT')=(current_user='sa_app'))
      and (has_table_privilege(current_user,'sa.sessions','SELECT')=(current_user in ('sa_identity','sa_worker')))
      and (select count(*)=11 from pg_class where relnamespace='sa'::regnamespace
        and relname in ('accounts','consents','personas','threads','turns','candidates','assets','commands',
          'delete_checks','exports','deletion_jobs') and relrowsecurity and relforcerowsecurity)
      as ready from sa.realm`,['sa_'+role,realm])
    if(row?.ready!==true)throw Error('STORE_MISMATCH')
  }
  await inspectAgeDeclaration(stores,'qiyu_sa_member','PRODUCTION',realm)
  return realm
}

// Called after reserving the delivery tag, immediately before dispatch. During
// a halt only a pending challenge for an existing active member may proceed.
export async function memberMailAllowed(site,db,id){
  const active=await site.authorized()
  if(active!==false)return active===true
  const member=await one(db,`select exists(
    select from sa.challenges c join sa.members m using(email_key)
    join sa.mail_attempts a on a.id=c.id
    where c.id=$1 and c.invite_batch is null and not c.consumed and not c.can_verify
      and m.active and m.session_version=c.session_version
      and a.outcome='PENDING' and a.delivery_tag is not null and a.delivery_message is null
  ) as ok`,[id])
  return member?.ok===true&&await site.releaseValid()===true
}

// Additional startup check for sites accepting self-declarations. Legacy lab sites stay on their original contract.
export async function verifyAgeDeclaration(stores) {
  return inspectAgeDeclaration(stores,'qiyu_sa_lab','SYNTHETIC',null)
}

async function inspectAgeDeclaration(stores,database,stage,realm) {
  const result=await one(stores.app,`select current_user='sa_app' and current_database()=$1
    and exists(select from sa.realm where market='SA' and stage=$2 and revision=2
      and ($3::uuid is null or realm_id=$3))
    and exists(select from pg_class where oid=to_regclass('sa.accounts') and relrowsecurity and relforcerowsecurity)
    and exists(select from pg_constraint where conrelid=to_regclass('sa.accounts')
      and conname='age_declaration_evidence' and convalidated)
    and exists(select from pg_trigger where tgrelid=to_regclass('sa.accounts') and tgname='on_age_declaration'
      and tgfoid=to_regprocedure('sa.guard_age_declaration()') and tgenabled='O') as ready`,[database,stage,realm])
  if(!result?.ready)throw Error('STORE_MISMATCH')
}

export async function transaction(pool,owner,work) {
  const client=await pool.connect()
  try {
    await client.query('begin')
    if (owner) await client.query("select set_config('sa.actor',$1,true)",[owner])
    const value=await work(client)
    await client.query('commit')
    return value
  } catch(error) {
    await client.query('rollback')
    throw error
  } finally {
    client.release()
  }
}

export async function one(client,sql,args=[]) {
  const {rows}=await client.query(sql,args)
  if (rows.length>1) throw Error('NON_UNIQUE')
  return rows[0]
}
