-- Apply as database administrator to a dedicated production cluster after 124.
-- Role membership is cluster-wide. Never run this script on a cluster shared with
-- the invite deployment, whose original operator path depends on migration 055.
BEGIN;
REVOKE qiyu_reviewer FROM qiyu_app;
REVOKE ALL ON public.reviewer_accounts, public.reviewer_sessions,
  public.dual_approval_requests, public.ops_audit_events,
  public.content_rights_reviewer_identities FROM qiyu_app;
REVOKE INSERT, UPDATE, DELETE ON public.age_review_decisions,
  public.content_rights_review_decisions FROM qiyu_app;
COMMIT;
