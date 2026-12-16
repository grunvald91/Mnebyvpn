-- Read-only recipient projection for the verified VPN purchase queue.
BEGIN;
CREATE FUNCTION public.mnebyvpn_purchase_notice_pair(p_email_account uuid)
RETURNS TABLE(telegram_user_id bigint,created_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path=pg_catalog,public
AS $$
  SELECT a.telegram_user_id,p.created_at
    FROM public.mnebyvpn_account_pairs p
    JOIN public.accounts a ON a.id=p.telegram_account_id
    WHERE p.email_account_id=p_email_account AND a.telegram_user_id IS NOT NULL;
$$;
REVOKE ALL ON FUNCTION public.mnebyvpn_purchase_notice_pair(uuid) FROM PUBLIC;
DO $permissions$
DECLARE r text;
BEGIN
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN
    ('mnebyvpn_stage','mnebyvpn_site_pay','mnebyvpn_bot')
  LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.mnebyvpn_purchase_notice_pair(uuid) TO %I',r);
  END LOOP;
END;
$permissions$;
COMMIT;
