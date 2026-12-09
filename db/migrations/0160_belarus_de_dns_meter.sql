BEGIN;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='mnebyvpn_by_de_dns_meter') THEN
    CREATE ROLE mnebyvpn_by_de_dns_meter NOLOGIN NOINHERIT;
  END IF;
END $$;

CREATE FUNCTION public.belarus_dns_paid_entitlement(p_entitlement uuid,p_now timestamptz)
RETURNS boolean LANGUAGE sql STABLE
SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.entitlements e
    JOIN public.orders o ON o.id=e.source_order_id AND o.account_id=e.account_id
    WHERE e.id=p_entitlement AND e.product='smart_dns' AND e.state='ACTIVE'
      AND e.starts_at<=p_now AND e.expires_at>p_now
      AND e.dns_query_quota_per_30d IS NOT NULL AND o.state='PAID'
      AND o.product IN ('smart_dns','bundle')
  );
$$;

CREATE FUNCTION public.telegram_belarus_dns_paid(p_actor bigint)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT public.belarus_dns_paid_entitlement(
    public.telegram_regional_dns_subscription(p_actor),statement_timestamp());
$$;

CREATE FUNCTION public.website_belarus_dns_paid(p_session text,p_entitlement uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT EXISTS(
    SELECT 1 FROM public.website_sessions s
    JOIN public.entitlements e ON e.account_id=s.account_id AND e.id=p_entitlement
    WHERE s.token_sha256=p_session AND s.revoked_at IS NULL
      AND s.expires_at>statement_timestamp()
      AND public.belarus_dns_paid_entitlement(e.id,statement_timestamp())
  );
$$;

REVOKE ALL ON FUNCTION public.belarus_dns_paid_entitlement(uuid,timestamptz),
  public.telegram_belarus_dns_paid(bigint),public.website_belarus_dns_paid(text,uuid) FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='mnebyvpn_bot') THEN
    GRANT EXECUTE ON FUNCTION public.telegram_belarus_dns_paid(bigint) TO mnebyvpn_bot;
  END IF;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='mnebyvpn_site_auth') THEN
    GRANT EXECUTE ON FUNCTION public.website_belarus_dns_paid(text,uuid) TO mnebyvpn_site_auth;
  END IF;
END $$;

-- The DE Belarus alias uses the canonical DE credential. The node only
-- receives EXECUTE on these functions. It cannot read billing or grants.
CREATE FUNCTION public.belarus_de_dns_meter(
  p_op text, p_label text, p_request uuid DEFAULT NULL
) RETURNS text LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  v_digest text;
  v_entitlement uuid;
  v_now timestamptz;
  v_active boolean;
BEGIN
  IF p_op IS NULL OR p_op NOT IN ('admit','reserve','settle','release')
     OR p_label IS NULL OR p_label !~ '^[a-z0-9]{12}$'
     OR (p_op='admit') IS DISTINCT FROM (p_request IS NULL)
  THEN RETURN 'DENY_INVALID'; END IF;

  v_digest := encode(sha256(convert_to(p_label,'UTF8')),'hex');
  IF p_op IN ('settle','release') THEN
    SELECT entitlement_id INTO v_entitlement FROM public.personal_dns_query_reservations
      WHERE request_id=p_request AND token_sha256=v_digest;
  ELSE
    SELECT entitlement_id INTO v_entitlement FROM public.personal_dns_credentials
      WHERE token_sha256=v_digest;
  END IF;
  IF NOT FOUND THEN RETURN 'DENY_UNKNOWN'; END IF;

  -- Same lock order as the canonical quota functions. Prevent a concurrent
  -- credential rotation from validating one digest and reserving another.
  PERFORM 1 FROM public.entitlements WHERE id=v_entitlement FOR UPDATE;
  IF NOT FOUND THEN RETURN 'DENY_UNKNOWN'; END IF;
  v_now := clock_timestamp();
  v_active := public.belarus_dns_paid_entitlement(v_entitlement,v_now) AND EXISTS (
    SELECT 1 FROM public.personal_dns_credentials
    WHERE entitlement_id=v_entitlement AND token_sha256=v_digest AND revoked_at IS NULL
  );

  IF p_op IN ('settle','release') THEN
    -- Recheck the reservation after locking the entitlement. Request IDs are
    -- scoped to the exact digest so the node cannot settle another profile.
    IF NOT EXISTS (
      SELECT 1 FROM public.personal_dns_query_reservations
      WHERE request_id=p_request AND token_sha256=v_digest AND entitlement_id=v_entitlement
    ) THEN RETURN 'DENY_UNKNOWN'; END IF;
    RETURN public.finish_personal_dns_query(p_request,p_op='settle' AND v_active);
  END IF;
  IF NOT v_active THEN RETURN 'DENY_INACTIVE'; END IF;
  IF p_op='admit' THEN RETURN 'ALLOWED'; END IF;
  RETURN public.reserve_personal_dns_query(p_label,p_request);
END $$;

REVOKE ALL ON FUNCTION public.belarus_de_dns_meter(text,text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.belarus_de_dns_meter(text,text,uuid) TO mnebyvpn_by_de_dns_meter;
COMMIT;
