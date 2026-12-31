'use strict';

// Called once in the email server's read-only startup transaction. Inspect the
// catalog as the API role. Never read tenant data or execute worker functions.
const readiness = `
WITH required_tables(name) AS (VALUES
  ('memory_v41_scope'),('memory_v41_modes'),('memory_v41_evidence'),('memory_v41_controls'),
  ('memory_v41_continuations'),('memory_v41_attempts'),('memory_v41_relations')
), objects AS (
  SELECT name,to_regclass('public.'||name) AS id FROM required_tables
), guards(signature,worker,volatility) AS (VALUES
  ('app.v41_legacy_summary_allowed(uuid,uuid)','qiyu_conversation_summary_worker','s'),
  ('app.v41_legacy_embedding_allowed(uuid,uuid)','qiyu_asset_embedding_worker','s'),
  ('app.v41_followup_allowed(uuid,uuid,boolean)','qiyu_followup_worker','v')
), hooks(relation,hook,handler,events,deferred) AS (VALUES
  -- pg_trigger.tgtype bits: row 1, before 2, insert 4, delete 8, update 16.
  ('memory_v41_scope','v41_scope_update','v41_guard_scope',19,false),
  ('memory_v41_scope','v41_fence','v41_touch_fence',17,false),
  ('memory_v41_scope','v41_started','v41_touch_fence',5,false),
  ('memory_v41_scope','v41_removed','v41_touch_fence',9,false),
  ('memory_v41_modes','v41_fence','v41_touch_fence',29,false),
  ('memory_v41_controls','v41_fence','v41_touch_fence',29,false),
  ('memory_v41_relations','v41_fence','v41_touch_fence',29,false),
  ('memory_v41_evidence','v41_fence','v41_touch_fence',25,false),
  ('memory_v41_continuations','v41_fence','v41_touch_fence',25,false),
  ('memory_v41_evidence','memory_v41_proof','v41_validate_proof',23,false),
  ('memory_v41_relations','memory_v41_relation_proof','v41_validate_proof',23,false),
  ('characters','v41_fence','v41_touch_fence',17,false),
  ('characters','v41_delete_role','v41_delete_role',17,false),
  ('relationship_assets','v41_identity','v41_guard_asset',23,false),
  ('relationship_assets','v41_activation','v41_validate_activation',5,true),
  ('relationship_assets','v41_rotation','v41_check_rotation',17,true)
)
SELECT
  current_user='qiyu_app' AND current_setting('transaction_read_only')='on'
    AND current_setting('row_security')='on' AND current_setting('session_replication_role')='origin'
    AND EXISTS (SELECT FROM pg_roles WHERE rolname=current_user AND NOT rolsuper AND NOT rolbypassrls)
    AND has_schema_privilege('app','USAGE') AS role_ready,
  (SELECT count(*)=3 FROM public.schema_migrations WHERE migration_id IN
    ('143_memory_rejection_clock.sql','144_role_creation.sql','145_memory_v41.sql')) AS migration_ready,
  NOT EXISTS (
    SELECT FROM objects o LEFT JOIN pg_class c ON c.oid=o.id WHERE
      (o.id=to_regclass(o.name) AND c.relkind='r' AND c.relrowsecurity AND c.relforcerowsecurity
       AND has_table_privilege(o.id,'SELECT') AND has_table_privilege(o.id,'INSERT')
       AND has_table_privilege(o.id,'UPDATE') AND has_table_privilege(o.id,'DELETE')=(o.name<>'memory_v41_scope')
       AND NOT has_table_privilege(o.id,'TRUNCATE,TRIGGER')
       AND NOT has_table_privilege('qiyu_conversation_summary_worker',o.id,'SELECT,INSERT,UPDATE,DELETE')
       AND NOT has_table_privilege('qiyu_followup_worker',o.id,'SELECT,INSERT,UPDATE,DELETE')
       AND NOT has_table_privilege('qiyu_asset_embedding_worker',o.id,'SELECT,INSERT,UPDATE,DELETE')) IS NOT TRUE
  ) AS tables_ready,
  NOT EXISTS (
    SELECT FROM objects o LEFT JOIN pg_policy p ON p.polrelid=o.id WHERE
      (p.polname='v41_owner' AND p.polpermissive AND p.polcmd='*' AND p.polroles=ARRAY['qiyu_app'::regrole::oid]
       AND regexp_replace(pg_get_expr(p.polqual,p.polrelid),'[[:space:]()]','','g')
         IN ('account_id=app.current_account_id','account_id=current_account_id')
       AND p.polwithcheck IS NOT NULL AND pg_get_expr(p.polqual,p.polrelid)=pg_get_expr(p.polwithcheck,p.polrelid)) IS NOT TRUE
  ) AS policies_ready,
  has_function_privilege(to_regprocedure('app.v41_grants_valid(bigint,text[],jsonb)'),'EXECUTE')
    AND EXISTS (SELECT FROM pg_proc WHERE oid=to_regprocedure('app.v41_touch_fence()')
      AND prosecdef AND NOT has_function_privilege(oid,'EXECUTE'))
    AND NOT EXISTS (
      SELECT FROM guards g LEFT JOIN pg_proc p ON p.oid=to_regprocedure(g.signature) WHERE
        (p.prorettype='boolean'::regtype AND p.prosecdef AND p.proisstrict AND p.provolatile::text=g.volatility
         AND p.proconfig @> ARRAY['search_path=pg_catalog','row_security=off']
         AND has_schema_privilege(g.worker::name,'app','USAGE') AND has_function_privilege(g.worker::name,p.oid,'EXECUTE')
         AND NOT EXISTS (SELECT FROM guards other WHERE other.worker<>g.worker
           AND has_function_privilege(other.worker::name,p.oid,'EXECUTE'))
         AND NOT has_function_privilege(p.oid,'EXECUTE')) IS NOT TRUE
    ) AS functions_ready,
  NOT EXISTS (
    SELECT FROM hooks h WHERE NOT EXISTS (SELECT FROM pg_trigger t
      WHERE t.tgrelid=to_regclass('public.'||h.relation) AND t.tgname=h.hook AND t.tgenabled IN ('O','A')
        AND t.tgfoid=to_regprocedure('app.'||h.handler||'()') AND t.tgtype=h.events
        AND t.tgdeferrable=h.deferred AND t.tginitdeferred=h.deferred)
  ) AS triggers_ready,
  EXISTS (SELECT FROM pg_constraint WHERE conrelid='public.relationship_assets'::regclass
    AND conname='relationship_assets_activation_origin_check' AND convalidated AND contype='c'
    AND position('v4.1' in pg_get_constraintdef(oid))>0)
    AND EXISTS (SELECT FROM pg_constraint WHERE conrelid='public.relationship_assets'::regclass
      AND conname='relationship_assets_superseded_by_fkey' AND convalidated AND contype='f'
      AND condeferrable AND NOT condeferred)
    AND EXISTS (SELECT FROM pg_constraint WHERE conrelid='public.message_feedback'::regclass
      AND conname='message_feedback_type_check' AND convalidated AND contype='c'
      AND position('PRAISE' in pg_get_constraintdef(oid))>0) AS constraints_ready`;

function unavailable(code) {
  return Object.assign(new Error(code),{code});
}

async function requireEmailMemoryV41(client,env=process.env) {
  const mode=env.QIYU_MEMORY_V41_MODE;
  if (mode===undefined || mode==='' || mode==='off') return;
  if (mode!=='rollout') throw unavailable('MEMORY_V41_MODE_INVALID');
  let result;
  try { result=await client.query(readiness); }
  catch { throw unavailable('MEMORY_V41_SCHEMA_UNAVAILABLE'); }
  if (!Array.isArray(result?.rows) || result.rows.length!==1) throw unavailable('MEMORY_V41_SCHEMA_UNAVAILABLE');
  for (const part of ['role','migration','tables','policies','functions','triggers','constraints']) {
    if (result.rows[0]?.[part+'_ready']!==true) throw unavailable('MEMORY_V41_'+part.toUpperCase()+'_UNAVAILABLE');
  }
}

module.exports={requireEmailMemoryV41};
