-- Existing adapter contracts take a validated Telegram actor. Resolve that
-- actor to a verified account row before expanding the confirmed group.
-- Keep the real entitlement owner and original DNS credential for issuance.
BEGIN;
CREATE OR REPLACE FUNCTION public.telegram_regional_dns_subscription(p_telegram_user bigint)
RETURNS uuid LANGUAGE sql STABLE
SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT e.id FROM public.accounts a
    CROSS JOIN LATERAL public.mnebyvpn_account_member_ids(a.id) member(account_id)
    JOIN public.entitlements e ON e.account_id=member.account_id
    JOIN public.orders o ON o.id=e.source_order_id AND o.account_id=e.account_id
    WHERE a.telegram_user_id=p_telegram_user AND e.product='smart_dns'
    ORDER BY CASE WHEN e.state='ACTIVE' AND e.expires_at>statement_timestamp() THEN 0 ELSE 1 END,
      o.created_at DESC,e.expires_at DESC NULLS LAST,e.id LIMIT 1;
$$;
REVOKE ALL ON FUNCTION public.telegram_regional_dns_subscription(bigint) FROM PUBLIC;
COMMIT;
