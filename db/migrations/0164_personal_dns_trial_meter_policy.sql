-- German ingress recognition with immutable trial policy; no public grants.
BEGIN;
CREATE FUNCTION public.personal_dns_meter_policy(p_label text)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT CASE WHEN public.recognize_personal_dns_credential(p_label) IS DISTINCT FROM true THEN 'UNKNOWN'
   WHEN EXISTS(SELECT 1 FROM public.personal_dns_credentials c
     JOIN public.entitlements e ON e.id=c.entitlement_id
     JOIN public.orders o ON o.id=e.source_order_id AND o.account_id=e.account_id
     WHERE c.token_sha256=encode(sha256(convert_to(p_label,'UTF8')),'hex')
       AND o.provider='internal_trial' AND o.product='bundle' AND o.amount_minor=0)
   THEN CASE WHEN EXISTS(SELECT 1 FROM public.personal_dns_credentials c
     JOIN public.entitlements e ON e.id=c.entitlement_id
     JOIN public.trial_grants t ON t.order_id=e.source_order_id AND t.account_id=e.account_id
     WHERE c.token_sha256=encode(sha256(convert_to(p_label,'UTF8')),'hex')
       AND c.revoked_at IS NULL AND e.state='ACTIVE' AND e.starts_at<=now() AND e.expires_at>now()
       AND t.product='bundle' AND t.activated_at=e.starts_at AND t.access_expires_at=e.expires_at
       AND t.access_expires_at=t.activated_at+interval '24 hours') THEN 'TRIAL' ELSE 'UNKNOWN' END
   ELSE 'LEGACY' END
$$;
REVOKE ALL ON FUNCTION public.personal_dns_meter_policy(text) FROM PUBLIC;
-- Reuse only existing explicit recognition callers. Do not grant to PUBLIC.
DO $roles$
DECLARE r record;
BEGIN
 FOR r IN SELECT DISTINCT pr.rolname FROM pg_proc p
   CROSS JOIN LATERAL aclexplode(p.proacl) a
   JOIN pg_roles pr ON pr.oid=a.grantee
   WHERE p.oid='public.recognize_personal_dns_credential(text)'::regprocedure
     AND a.privilege_type='EXECUTE'
 LOOP
   EXECUTE format('GRANT EXECUTE ON FUNCTION public.personal_dns_meter_policy(text) TO %I',r.rolname);
 END LOOP;
END;
$roles$;
COMMIT;
