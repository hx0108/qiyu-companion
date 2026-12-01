BEGIN;

-- Operations installs all four verified per-request ceilings together.
CREATE TABLE public.room_voice_budget_limits (
  kind text PRIMARY KEY CHECK (kind IN ('ASR','LLM','TTS','REVIEW')),
  maximum_fen integer NOT NULL CHECK (maximum_fen BETWEEN 1 AND 1000)
);
REVOKE ALL ON public.room_voice_budget_limits FROM PUBLIC, qiyu_app;

CREATE FUNCTION app.reserve_room_voice_cost(p_request uuid, p_kind text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  caller_account uuid := app.current_account_id();
  ceiling integer;
  daily bigint;
  monthly bigint;
BEGIN
  IF caller_account IS NULL OR p_request IS NULL THEN
    RAISE EXCEPTION 'ROOM_VOICE_BUDGET_ACCOUNT_REQUIRED';
  END IF;
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'ROOM_VOICE_BUDGET_ISOLATION_REQUIRED';
  END IF;
  SELECT max(maximum_fen) FILTER (WHERE kind=p_kind) INTO ceiling
    FROM public.room_voice_budget_limits HAVING count(*)=4;
  IF ceiling IS NULL THEN RAISE EXCEPTION 'ROOM_VOICE_BUDGET_CONFIGURATION_REQUIRED'; END IF;

  PERFORM pg_advisory_xact_lock(hashtext('qiyu_room_voice_budget'));
  SELECT COALESCE(sum(amount) FILTER (WHERE outstanding OR created_at >=
           date_trunc('day', statement_timestamp() AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai'),0),
         COALESCE(sum(amount),0)
    INTO daily, monthly
    FROM (SELECT created_at, state IN ('RESERVED','UNVERIFIED') AS outstanding,
                 COALESCE(actual_fen,reserved_fen) AS amount
          FROM public.room_voice_cost_reservations
          WHERE state IN ('RESERVED','UNVERIFIED') OR
            (state='CONFIRMED' AND created_at >=
              date_trunc('month', statement_timestamp() AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai')) costs;
  IF daily+ceiling>1000 OR monthly+ceiling>10000 THEN
    RAISE EXCEPTION 'ROOM_VOICE_BUDGET_EXCEEDED';
  END IF;
  INSERT INTO public.room_voice_cost_reservations(request_id,account_id,kind,reserved_fen,state)
    VALUES(p_request,caller_account,p_kind,ceiling,'RESERVED');
END $$;

CREATE FUNCTION app.settle_room_voice_cost(p_request uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  -- Only independent provider reconciliation may free the reserved amount.
  UPDATE public.room_voice_cost_reservations SET state='UNVERIFIED'
    WHERE account_id=app.current_account_id() AND request_id=p_request AND state='RESERVED';
  IF NOT FOUND THEN RAISE EXCEPTION 'ROOM_VOICE_BUDGET_SETTLEMENT_CONFLICT'; END IF;
END $$;

REVOKE ALL ON FUNCTION app.reserve_room_voice_cost(uuid,text),app.settle_room_voice_cost(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.reserve_room_voice_cost(uuid,text),app.settle_room_voice_cost(uuid) TO qiyu_app;
INSERT INTO public.schema_migrations(migration_id) VALUES ('129_room_voice_budget_api.sql');
COMMIT;
