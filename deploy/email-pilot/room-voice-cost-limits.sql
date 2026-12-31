-- Whole fen per outbound request, reviewed 2026-11-29. These reservations
-- protect the existing CNY 10/day and CNY 100/month project caps.
-- SentenceRecognition: 3.20 yuan/1,000 requests.
-- https://cloud.tencent.com/document/product/1093/35686
-- Beijing qwen3.8-flash: model maximum 991808 input and 131072 output tokens
-- at 0.8 and 2.7 yuan/million respectively, one generateOnce invocation.
-- https://help.aliyun.com/zh/model-studio/qwen3-8-flash
-- TextModeration: 25 yuan/10,000 requests, one submission per REVIEW.
-- https://cloud.tencent.com/document/product/1124/37118
-- TextToVoice: 300 characters maximum per call at 6.5 yuan/10,000.
-- Reserve the retail upper bound even when the required free pack is used.
-- This table cannot select a payment mode or prevent Tencent postpaid use.
-- https://cloud.tencent.com/document/product/1073/34112
BEGIN;
SET LOCAL lock_timeout='3s';
LOCK TABLE public.room_voice_budget_limits IN SHARE ROW EXCLUSIVE MODE;
DO $limits$
BEGIN
  IF NOT EXISTS (SELECT FROM public.room_voice_budget_limits) THEN
    INSERT INTO public.room_voice_budget_limits(kind,maximum_fen)
      VALUES ('ASR',1),('LLM',115),('REVIEW',1),('TTS',20);
  END IF;
  IF (SELECT jsonb_object_agg(kind, maximum_fen) FROM public.room_voice_budget_limits)
    IS DISTINCT FROM '{"ASR":1,"LLM":115,"REVIEW":1,"TTS":20}'::jsonb
  THEN RAISE EXCEPTION 'ROOM_VOICE_COST_CONFIG_CHANGED'; END IF;
END $limits$;
COMMIT;
