-- Container-local PG16 readiness only. No application rows, release decisions or role changes.
begin isolation level repeatable read read only;
set local search_path = pg_catalog;
set local statement_timeout = '4s';
set local lock_timeout = '1s';

with service_roles as (
  select oid,rolname,rolcanlogin,rolinherit,rolsuper,rolcreatedb,rolcreaterole,
         rolreplication,rolbypassrls,rolconfig,
         rolname in ('sa_app','sa_identity','sa_ops','sa_worker') as runtime
  from pg_roles
  where rolname <> 'postgres' and (oid >= 16384 or rolname !~ '^pg_')
), required_tables as (
  -- A signed opening can add sa.member_cohort. Do not require an empty or exact-size catalog.
  select unnest(array[
    'sa.realm','sa.invites','sa.members','sa.challenges','sa.sessions','sa.accounts',
    'sa.consents','sa.personas','sa.threads','sa.turns','sa.candidates','sa.assets',
    'sa.commands','sa.deletion_jobs','sa.tickets','sa.receipts','sa.delete_checks',
    'sa.exports','sa.switches','sa.ops_audit','sa.guest_rights','sa.erase_outbox',
    'sa.erase_events','sa.mail_attempts','sa.usage_journal','sa.activity_windows',
    'sa.restart_leases','sa.restart_cases','sa.login_site','sa.rights_limits',
    'sa.registered_site','sa.member_release','sa_luna.budget','sa_luna.charges'
  ]) as relation
)
select 'QIYU_SA_PG_READY ' || encode(sha256(convert_to(system_identifier::text,'UTF8')),'hex')
from pg_control_system()
where current_database()='qiyu_sa_member' and current_user='postgres' and session_user=current_user
  and system_user='peer:postgres' and inet_server_addr() is null and inet_client_addr() is null
  and current_setting('server_version_num')::integer between 160000 and 169999
  and current_setting('transaction_read_only')='on' and not pg_is_in_recovery()
  and current_setting('session_replication_role')='origin' and current_setting('server_encoding')='UTF8'
  and current_setting('data_checksums')='on' and current_setting('fsync')='on'
  and current_setting('full_page_writes')='on' and current_setting('synchronous_commit')='on'
  and current_setting('listen_addresses')='' and current_setting('port')='5432'
  and current_setting('data_directory')='/var/lib/postgresql/data'
  and current_setting('unix_socket_directories')='/run/qiyu-sa-member-pg'
  and current_setting('hba_file')='/var/lib/postgresql/data/member_hba.conf'
  and current_setting('ident_file')='/var/lib/postgresql/data/member_ident.conf'
  and current_setting('password_encryption')='scram-sha-256'
  and (select count(*)=4 and bool_and(datname in ('postgres','template0','template1','qiyu_sa_member')
       and datistemplate=(datname in ('template0','template1')) and datdba='postgres'::regrole
       and datcollate='C' and datctype='C') from pg_database)
  and (select bool_and(error is null) and array_agg(type||'|'||array_to_string(database,',')||'|'||
       array_to_string(user_name,',')||'|'||auth_method||'|'||coalesce(array_to_string(options,','),'')
       order by line_number)=array['local|postgres,qiyu_sa_member|postgres|peer|map=member_admin',
         'local|qiyu_sa_member|sa_identity,sa_app,sa_ops,sa_worker|scram-sha-256|',
         'local|replication|all|reject|','local|all|all|reject|','host|replication|all|reject|','host|all|all|reject|']
       from pg_hba_file_rules)
  and (select bool_and(error is null) and array_agg(map_name||'|'||sys_name||'|'||pg_username order by line_number)
       =array['member_admin|postgres|postgres','member_admin|root|postgres'] from pg_ident_file_mappings)
  and (select count(*)=6 and bool_and((runtime or rolname in ('sa_release_review','sa_safety_review'))
       and (runtime or not rolcanlogin) and not rolinherit and not rolsuper and not rolcreatedb
       and not rolcreaterole and not rolreplication and not rolbypassrls and rolconfig is null
       and has_database_privilege(oid,current_database(),'CONNECT')=runtime
       and not has_database_privilege(oid,current_database(),'CREATE,TEMP')
       and not exists(select from pg_auth_members m where m.member=r.oid or m.roleid=r.oid))
       from service_roles r)
  and not exists(
    select from required_tables t where not exists(
      select from pg_class c join pg_namespace n on n.oid=c.relnamespace
      where n.nspname in ('sa','sa_luna') and n.nspname||'.'||c.relname=t.relation
        and c.relkind='r' and c.relpersistence='p' and not c.relispartition and c.relowner='postgres'::regrole
    )
  )
  and to_regprocedure('sa.member_ready()') is not null
  and to_regprocedure('sa.member_authorized(text)') is not null
  and to_regprocedure('sa.member_release_valid(text)') is not null
  and to_regprocedure('sa_luna.available()') is not null;

rollback;
