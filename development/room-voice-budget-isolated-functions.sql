-- Apply only in a synthetic development database by its administrator.
-- This script grants no roles and does not provision trusted prices.
BEGIN;
CREATE TABLE public.room_voice_budget_limits (
 kind text PRIMARY KEY CHECK(kind IN ('ASR','LLM','TTS','REVIEW')),
 maximum_fen integer NOT NULL CHECK(maximum_fen > 0)
);
REVOKE ALL ON public.room_voice_budget_limits FROM PUBLIC;
CREATE FUNCTION public.room_voice_budget_reserve(p_request uuid,p_kind text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE v_account uuid; v_amount integer; v_day bigint; v_month bigint;
BEGIN
 v_account:=NULLIF(current_setting('app.account_id',true),'')::uuid;
 IF v_account IS NULL THEN RAISE EXCEPTION 'BUDGET_ACCOUNT_REQUIRED'; END IF;
 SELECT maximum_fen INTO v_amount FROM public.room_voice_budget_limits WHERE kind=p_kind;
 IF v_amount IS NULL OR (SELECT count(*) FROM public.room_voice_budget_limits) <> 4 THEN RAISE EXCEPTION 'BUDGET_CONFIGURATION_REQUIRED'; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('qiyu_room_voice_budget'));
 SELECT COALESCE(sum(CASE WHEN state='CONFIRMED' THEN actual_fen ELSE reserved_fen END) FILTER (WHERE state IN ('RESERVED','UNVERIFIED') OR created_at >= date_trunc('day',now() AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai'),0),
 COALESCE(sum(CASE WHEN state='CONFIRMED' THEN actual_fen ELSE reserved_fen END) FILTER (WHERE state IN ('RESERVED','UNVERIFIED') OR created_at >= date_trunc('month',now() AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai'),0)
 INTO v_day,v_month FROM public.room_voice_cost_reservations WHERE state <> 'RELEASED';
 IF v_day+v_amount>1000 OR v_month+v_amount>10000 THEN RAISE EXCEPTION 'ROOM_VOICE_BUDGET_EXCEEDED'; END IF;
 INSERT INTO public.room_voice_cost_reservations(request_id,account_id,kind,reserved_fen,state) VALUES(p_request,v_account,p_kind,v_amount,'RESERVED');
END $$;
CREATE FUNCTION public.room_voice_budget_settle(p_request uuid,p_not_started boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE v_account uuid;
BEGIN
 v_account:=NULLIF(current_setting('app.account_id',true),'')::uuid;
 IF v_account IS NULL OR p_not_started IS NULL THEN RAISE EXCEPTION 'BUDGET_ACCOUNT_REQUIRED'; END IF;
 -- Caller cannot prove that a provider was not started: retain the maximum.
 UPDATE public.room_voice_cost_reservations SET state='UNVERIFIED' WHERE request_id=p_request AND account_id=v_account AND state='RESERVED';
 IF NOT FOUND THEN RAISE EXCEPTION 'ROOM_VOICE_BUDGET_SETTLEMENT_CONFLICT'; END IF;
END $$;
REVOKE ALL ON FUNCTION public.room_voice_budget_reserve(uuid,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.room_voice_budget_settle(uuid,boolean) FROM PUBLIC;
COMMIT;
