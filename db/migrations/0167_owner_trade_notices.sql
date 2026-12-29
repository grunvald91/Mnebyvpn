-- Owner-only notifications are observational: no writes to orders, payments,
-- trials or entitlements, and no credentials or customer identity in the queue.
BEGIN;
CREATE TABLE public.owner_trade_notice_cutover (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  since timestamptz NOT NULL DEFAULT clock_timestamp()
);
INSERT INTO public.owner_trade_notice_cutover DEFAULT VALUES;
CREATE TABLE public.owner_trade_notices (
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE RESTRICT,
  kind text NOT NULL CHECK (kind IN ('ORDER','PAID','TRIAL')),
  event_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','SENDING','SENT')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts>=0),
  next_attempt_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  locked_until timestamptz,
  sent_at timestamptz,
  PRIMARY KEY (order_id,kind),
  CHECK ((status='SENDING')=(locked_until IS NOT NULL)),
  CHECK ((status='SENT')=(sent_at IS NOT NULL))
);
CREATE INDEX owner_trade_notices_pending_idx
  ON public.owner_trade_notices(next_attempt_at,event_at)
  WHERE status<>'SENT';
REVOKE ALL ON public.owner_trade_notice_cutover,public.owner_trade_notices FROM PUBLIC;

-- Use the committed canonical ledger; a separate poll cannot delay or fail
-- checkout, settlement or provisioning. The rollout cutoff excludes history.
-- Captures before discovery produce only a paid notice, not an unpaid duplicate.
CREATE FUNCTION public.discover_owner_trade_notices() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE n integer;
BEGIN
  WITH events AS (
    SELECT o.id AS order_id,'ORDER'::text AS kind,o.created_at AS event_at
      FROM public.orders o JOIN public.order_terms t ON t.order_id=o.id
      CROSS JOIN public.owner_trade_notice_cutover cut
      WHERE o.created_at>=cut.since AND o.amount_minor>0
        AND o.provider IN ('telegram_stars','prodamus','yookassa')
        AND o.state IN ('PENDING','CANCELLED')
        AND NOT EXISTS(SELECT 1 FROM public.provider_captures c WHERE c.order_id=o.id)
    UNION ALL
    SELECT o.id,'PAID',c.created_at
      FROM public.provider_captures c JOIN public.orders o ON o.id=c.order_id AND o.provider=c.provider
      JOIN public.order_terms t ON t.order_id=o.id
      CROSS JOIN public.owner_trade_notice_cutover cut
      WHERE c.created_at>=cut.since AND o.amount_minor>0
        AND o.provider IN ('telegram_stars','prodamus','yookassa')
        AND o.state IN ('PAID','REFUNDED')
    UNION ALL
    SELECT o.id,'TRIAL',t.reserved_at
      FROM public.trial_grants t JOIN public.orders o
        ON o.id=t.order_id AND o.account_id=t.account_id AND o.product=t.product
      CROSS JOIN public.owner_trade_notice_cutover cut
      WHERE t.reserved_at>=cut.since AND o.created_at>=cut.since
        AND o.provider='internal_trial' AND o.state='TRIAL' AND o.amount_minor=0
  ), added AS (
    INSERT INTO public.owner_trade_notices(order_id,kind,event_at)
      SELECT order_id,kind,event_at FROM events
      ON CONFLICT(order_id,kind) DO NOTHING RETURNING 1
  ) SELECT count(*)::integer INTO n FROM added;
  RETURN n;
END $$;
REVOKE ALL ON FUNCTION public.discover_owner_trade_notices() FROM PUBLIC;
DO $permissions$
BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='mnebyvpn_bot') THEN
   GRANT EXECUTE ON FUNCTION public.discover_owner_trade_notices() TO mnebyvpn_bot;
   GRANT SELECT,UPDATE(status,attempts,next_attempt_at,locked_until,sent_at)
     ON public.owner_trade_notices TO mnebyvpn_bot;
 END IF;
END $permissions$;
COMMIT;
