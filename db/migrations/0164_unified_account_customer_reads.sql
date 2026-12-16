-- Preserve initial ownership when serving joined account groups.
-- CREATE OR REPLACE preserves the grants of these existing RPCs.
BEGIN;

CREATE OR REPLACE FUNCTION public.website_personal_dns_status(p_session_sha text,p_entitlement uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER
SET search_path=pg_catalog,public AS $$
  SELECT jsonb_build_object(
    'issued',c.credential_revision IS NOT NULL AND c.revoked_at IS NULL,
    'revision',c.credential_revision,
    'revoked',c.revoked_at IS NOT NULL
  )
  FROM public.website_sessions s
  JOIN public.entitlements e ON e.account_id IN (SELECT public.mnebyvpn_account_member_ids(s.account_id)) AND e.id=p_entitlement
  JOIN public.orders o ON o.id=e.source_order_id AND o.account_id=e.account_id
  LEFT JOIN public.personal_dns_credentials c ON c.entitlement_id=e.id
  WHERE s.token_sha256=p_session_sha AND s.revoked_at IS NULL
    AND s.expires_at>clock_timestamp()
    AND e.product='smart_dns' AND e.state='ACTIVE'
    AND e.starts_at<=clock_timestamp() AND e.expires_at>clock_timestamp()
    AND o.state IN ('PAID','TRIAL') AND o.product IN ('smart_dns','bundle')
  LIMIT 1
$$;

CREATE OR REPLACE FUNCTION public.website_issue_personal_dns_credential(
  p_session_sha text,p_entitlement uuid,p_label text,p_token_sha text
) RETURNS text LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,public AS $$
BEGIN
  PERFORM 1 FROM public.website_sessions s
    JOIN public.entitlements e ON e.account_id IN (SELECT public.mnebyvpn_account_member_ids(s.account_id)) AND e.id=p_entitlement
    JOIN public.orders o ON o.id=e.source_order_id AND o.account_id=e.account_id
    WHERE s.token_sha256=p_session_sha AND s.revoked_at IS NULL
      AND s.expires_at>clock_timestamp()
      AND e.product='smart_dns' AND e.state='ACTIVE'
      AND e.starts_at<=clock_timestamp() AND e.expires_at>clock_timestamp()
      AND o.state IN ('PAID','TRIAL') AND o.product IN ('smart_dns','bundle');
  IF NOT FOUND THEN RETURN 'DENY_OWNER'; END IF;
  RETURN public.issue_personal_dns_credential(
    p_entitlement,p_label,p_token_sha,1000000);
END;
$$;

CREATE OR REPLACE FUNCTION public.website_rotate_personal_dns_credential(
  p_session_sha text,p_entitlement uuid,p_expected bigint,
  p_label text,p_token_sha text
) RETURNS text LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,public AS $$
DECLARE v_owner uuid;
BEGIN
  SELECT e.account_id INTO v_owner FROM public.website_sessions s
    JOIN public.entitlements e ON e.account_id IN (SELECT public.mnebyvpn_account_member_ids(s.account_id)) AND e.id=p_entitlement
    JOIN public.orders o ON o.id=e.source_order_id AND o.account_id=e.account_id
    WHERE s.token_sha256=p_session_sha AND s.revoked_at IS NULL
      AND s.expires_at>clock_timestamp()
      AND e.product='smart_dns' AND e.state='ACTIVE'
      AND e.starts_at<=clock_timestamp() AND e.expires_at>clock_timestamp()
      AND o.state IN ('PAID','TRIAL') AND o.product IN ('smart_dns','bundle');
  IF NOT FOUND THEN RETURN 'DENY_OWNER'; END IF;
  RETURN public.rotate_personal_dns_credential(
    v_owner,p_entitlement,p_expected,p_label,p_token_sha);
END;
$$;

CREATE OR REPLACE FUNCTION public.website_regional_dns_status(p_session_sha text,p_entitlement uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT jsonb_build_object('issued',f.credential_revision IS NOT NULL AND f.revoked_at IS NULL,
   'revision',f.credential_revision,'revoked',f.revoked_at IS NOT NULL)
 FROM public.website_sessions s
 JOIN public.entitlements e ON e.account_id IN (SELECT public.mnebyvpn_account_member_ids(s.account_id)) AND e.id=p_entitlement
 JOIN public.orders o ON o.id=e.source_order_id AND o.account_id=e.account_id
 JOIN public.personal_dns_credentials c ON c.entitlement_id=e.id AND c.revoked_at IS NULL
 LEFT JOIN public.fi_dns_regional_credentials f ON f.entitlement_id=e.id
 WHERE s.token_sha256=p_session_sha AND s.revoked_at IS NULL AND s.expires_at>statement_timestamp()
 AND public.fi_dns_entitlement_eligible(e.id,statement_timestamp())
 AND EXISTS(SELECT 1 FROM public.fi_dns_meter_gate WHERE singleton AND enabled)
 LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.website_issue_regional_dns_credential(
 p_session_sha text,p_entitlement uuid,p_label text,p_expected bigint
) RETURNS text LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE v_owner uuid;
BEGIN
 SELECT e.account_id INTO v_owner FROM public.website_sessions s
 JOIN public.entitlements e ON e.account_id IN (SELECT public.mnebyvpn_account_member_ids(s.account_id)) AND e.id=p_entitlement
 JOIN public.orders o ON o.id=e.source_order_id AND o.account_id=e.account_id
 WHERE s.token_sha256=p_session_sha AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp()
 AND public.fi_dns_entitlement_eligible(e.id,clock_timestamp());
 IF NOT FOUND THEN RETURN 'DENY_OWNER'; END IF;
 RETURN public.issue_regional_dns_credential(v_owner,p_entitlement,'FI',p_label,p_expected);
END;
$$;

CREATE OR REPLACE FUNCTION public.website_belarus_dns_paid(p_session text,p_entitlement uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT EXISTS(
    SELECT 1 FROM public.website_sessions s
    JOIN public.entitlements e ON e.account_id IN (SELECT public.mnebyvpn_account_member_ids(s.account_id)) AND e.id=p_entitlement
    WHERE s.token_sha256=p_session AND s.revoked_at IS NULL
      AND s.expires_at>statement_timestamp()
      AND public.belarus_dns_paid_entitlement(e.id,statement_timestamp())
  );
$$;

COMMIT;
