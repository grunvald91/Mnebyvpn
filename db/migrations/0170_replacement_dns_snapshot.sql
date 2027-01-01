-- Per-node snapshot gate; no credential issuance, public activation or rows.
BEGIN;
CREATE TABLE public.vpn_dns_replacement_snapshot_nodes(
 node_id text PRIMARY KEY REFERENCES public.vpn_node_enrollment_inventory(node_id)
   CHECK(node_id ~ '^rebuild-(fi|de)-[a-z0-9]{4,16}$'),
 country_code text NOT NULL CHECK(country_code IN ('FI','DE') AND lower(country_code)=split_part(node_id,'-',2)),
 private_release_sha256 text NOT NULL CHECK(private_release_sha256 ~ '^[a-f0-9]{64}$'),
 enabled boolean NOT NULL DEFAULT false,
 approved_at timestamptz,
 CHECK(NOT enabled OR approved_at IS NOT NULL)
);
CREATE SEQUENCE public.replacement_dns_snapshot_revision_seq AS bigint MINVALUE 1 MAXVALUE 1000000000 NO CYCLE;
REVOKE ALL ON public.vpn_dns_replacement_snapshot_nodes FROM PUBLIC;
REVOKE ALL ON SEQUENCE public.replacement_dns_snapshot_revision_seq FROM PUBLIC;
CREATE FUNCTION public.replacement_dns_snapshot_next(p_node text,p_release text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE v_gate public.vpn_dns_replacement_snapshot_nodes%ROWTYPE; v_now timestamptz; v_revision bigint; v_count bigint; v_grants jsonb;
BEGIN
 IF current_setting('transaction_isolation')<>'read committed' THEN RAISE EXCEPTION 'Snapshot requires read committed'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('replacement-dns:'||p_node,0));
 SELECT g.* INTO v_gate FROM public.vpn_dns_replacement_snapshot_nodes g
 JOIN public.vpn_node_enrollment_inventory n ON n.node_id=g.node_id
 WHERE g.node_id=p_node AND g.private_release_sha256=p_release AND n.status='enrolled'
  AND n.endpoint_host=p_node||'.mnebyvpn.site' FOR SHARE OF g,n;
 IF NOT FOUND THEN RAISE EXCEPTION 'Replacement DNS snapshot identity not reviewed'; END IF;
 v_now:=clock_timestamp();
 IF v_gate.enabled AND v_gate.country_code='FI' AND EXISTS(SELECT 1 FROM public.fi_dns_meter_gate WHERE singleton AND enabled) THEN
  SELECT count(*),COALESCE(jsonb_agg(row_data ORDER BY digest),'[]'::jsonb) INTO v_count,v_grants FROM (
   SELECT f.token_sha256 digest,jsonb_build_object('entitlementId',e.id::text,'credentialRevision',f.credential_revision,
    'tokenSha256',f.token_sha256,'expiresAt',to_char(LEAST(e.expires_at,v_now+interval '365 days') AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'state',CASE WHEN o.state='TRIAL' THEN 'ACTIVE_TRIAL' ELSE 'ACTIVE' END) row_data
   FROM public.fi_dns_regional_credentials f JOIN public.personal_dns_credentials c ON c.entitlement_id=f.entitlement_id
   JOIN public.entitlements e ON e.id=f.entitlement_id JOIN public.orders o ON o.id=e.source_order_id AND o.account_id=e.account_id
   WHERE f.revoked_at IS NULL AND c.revoked_at IS NULL AND public.fi_dns_entitlement_eligible(e.id,v_now)
   ORDER BY f.token_sha256 LIMIT 2049) eligible;
 ELSIF v_gate.enabled AND v_gate.country_code='DE' THEN
  SELECT count(*),COALESCE(jsonb_agg(row_data ORDER BY digest),'[]'::jsonb) INTO v_count,v_grants FROM (
   SELECT c.token_sha256 digest,jsonb_build_object('entitlementId',e.id::text,'credentialRevision',c.credential_revision,
    'tokenSha256',c.token_sha256,'expiresAt',to_char(LEAST(e.expires_at,v_now+interval '365 days') AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'state',CASE WHEN o.state='TRIAL' THEN 'ACTIVE_TRIAL' ELSE 'ACTIVE' END) row_data
   FROM public.personal_dns_credentials c JOIN public.entitlements e ON e.id=c.entitlement_id
   JOIN public.orders o ON o.id=e.source_order_id AND o.account_id=e.account_id
   WHERE c.revoked_at IS NULL AND e.product='smart_dns' AND e.state='ACTIVE' AND e.starts_at<=v_now AND e.expires_at>v_now
    AND (o.state='PAID' OR (o.state='TRIAL' AND public.fi_dns_entitlement_eligible(e.id,v_now)))
   ORDER BY c.token_sha256 LIMIT 2049) eligible;
 ELSE v_count:=0;v_grants:='[]'::jsonb; END IF;
 IF v_count>2048 THEN RAISE EXCEPTION 'Replacement DNS snapshot capacity exceeded'; END IF;
 v_revision:=nextval('public.replacement_dns_snapshot_revision_seq'::regclass);
 RETURN jsonb_build_object('revision',v_revision,'issuedAt',to_char(v_now AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
   'validUntil',to_char((v_now+interval '90 seconds') AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'grants',v_grants);
END $$;
REVOKE ALL ON FUNCTION public.replacement_dns_snapshot_next(text,text) FROM PUBLIC;
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='mnebyvpn_replacement_dns_publisher') THEN
  GRANT EXECUTE ON FUNCTION public.replacement_dns_snapshot_next(text,text) TO mnebyvpn_replacement_dns_publisher;
 END IF;
END $$;
COMMIT;
