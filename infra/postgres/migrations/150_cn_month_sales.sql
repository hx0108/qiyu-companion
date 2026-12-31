BEGIN;
SET LOCAL lock_timeout = '2s';

CREATE TABLE public.cn_month_acceptances (
  order_id uuid PRIMARY KEY REFERENCES public.subscription_orders(order_id),
  account_id uuid NOT NULL REFERENCES public.accounts(account_id),
  accepted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  terms jsonb NOT NULL CHECK (jsonb_typeof(terms)='object' AND terms ? 'revision'
    AND (terms->>'revision') IS NOT NULL AND (terms->>'revision') ~ '^[0-9a-f]{64}$')
);
ALTER TABLE public.cn_month_acceptances ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cn_month_acceptances FORCE ROW LEVEL SECURITY;
CREATE POLICY cn_month_own_terms ON public.cn_month_acceptances FOR ALL TO qiyu_app
  USING (account_id=app.current_account_id()) WITH CHECK (
    account_id=app.current_account_id() AND EXISTS (
      SELECT 1 FROM public.subscription_orders o WHERE o.order_id=cn_month_acceptances.order_id
        AND o.account_id=app.current_account_id() AND o.sku='CN_MONTH_30' AND o.channel='ALIPAY_H5'
        AND o.amount_fen=1990 AND o.currency='CNY' AND o.state='PENDING_PAYMENT'
    )
  );
GRANT SELECT,INSERT ON public.cn_month_acceptances TO qiyu_app;

-- Only aggregate fen by Beijing day. No account or payment identifier in this table.
CREATE TABLE public.cn_month_daily (
  sale_day date PRIMARY KEY,
  reserved_fen integer NOT NULL CHECK(reserved_fen>0)
);
GRANT SELECT ON public.cn_month_daily TO qiyu_app;
-- Cover links issued before the upgrade without inventing historical acceptance.
-- This policy exists only inside the migration transaction, including under FORCE RLS.
CREATE POLICY cn_month_seed ON public.subscription_orders FOR SELECT TO CURRENT_USER
  USING (channel='ALIPAY_H5' AND sku='CN_MONTH_30');
INSERT INTO public.cn_month_daily(sale_day,reserved_fen)
SELECT d.sale_day,sum(o.amount_fen) FROM public.subscription_orders o
CROSS JOIN LATERAL (
  SELECT (o.created_at AT TIME ZONE 'Asia/Shanghai')::date AS sale_day
  UNION
  SELECT ((o.created_at + interval '15 minutes') AT TIME ZONE 'Asia/Shanghai')::date
) d
WHERE o.channel='ALIPAY_H5' AND o.sku='CN_MONTH_30'
  AND o.created_at >= date_trunc('day',now() AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai' - interval '15 minutes'
GROUP BY d.sale_day;
DROP POLICY cn_month_seed ON public.subscription_orders;

-- The unique day row serializes competing browser and H5 checkouts, including
-- concurrent first orders of the day. Runtime can never decrement the counter.
CREATE FUNCTION app.cn_reserve_month(day_key date, ceiling_fen integer) RETURNS boolean
LANGUAGE plpgsql VOLATILE STRICT SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF ceiling_fen NOT BETWEEN 1990 AND 100000 THEN RETURN false; END IF;
  INSERT INTO public.cn_month_daily AS d(sale_day,reserved_fen) VALUES(day_key,1990)
  ON CONFLICT (sale_day) DO UPDATE SET reserved_fen=d.reserved_fen+1990
    WHERE d.reserved_fen+1990<=ceiling_fen;
  RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION app.cn_reserve_month(date,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.cn_reserve_month(date,integer) TO qiyu_app;

INSERT INTO public.schema_migrations(migration_id) VALUES ('150_cn_month_sales.sql');
COMMIT;
