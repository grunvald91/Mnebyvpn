-- Replacement Xray controller snapshot source. No existing node, credential,
-- subscription or customer state modified. Gate defaults disabled.
BEGIN;
CREATE TABLE public.vpn_xray_replacement_nodes(
 node_id text PRIMARY KEY REFERENCES public.vpn_node_enrollment_inventory(node_id),
 country_code text NOT NULL CHECK(country_code IN ('FI','DE') AND lower(country_code)=split_part(node_id,'-',2)),
 private_release_sha256 text NOT NULL CHECK(private_release_sha256 ~ '^[a-f0-9]{64}$'),
 enabled boolean NOT NULL DEFAULT false,
 approved_at timestamptz,
 CHECK(NOT enabled OR approved_at IS NOT NULL),
 CHECK(node_id ~ '^rebuild-(fi|de)-[a-z0-9]{4,16}$')
);
CREATE SEQUENCE public.replacement_xray_snapshot_revision_seq AS bigint MINVALUE 1 MAXVALUE 1000000000 NO CYCLE;
REVOKE ALL ON public.vpn_xray_replacement_nodes FROM PUBLIC;
REVOKE ALL ON SEQUENCE public.replacement_xray_snapshot_revision_seq FROM PUBLIC;
CREATE FUNCTION public.replacement_xray_snapshot_next(p_node text,p_release text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE g public.vpn_xray_replacement_nodes%ROWTYPE; v_now timestamptz; v_revision bigint; v_count bigint; v_grants jsonb;
BEGIN
 IF current_setting('transaction_isolation')<>'read committed' THEN RAISE EXCEPTION 'Replacement Xray requires read committed'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('replacement-xray:'||p_node,0));
 SELECT gate.* INTO g FROM public.vpn_xray_replacement_nodes gate JOIN public.vpn_node_enrollment_inventory n ON n.node_id=gate.node_id
 WHERE gate.node_id=p_node AND gate.private_release_sha256=p_release AND n.status='enrolled' AND n.endpoint_host=p_node||'.mnebyvpn.site'
 FOR SHARE OF gate,n;
 IF NOT FOUND THEN RAISE EXCEPTION 'Replacement Xray not independently reviewed'; END IF;
 v_now:=clock_timestamp();
 IF g.enabled THEN
 SELECT count(*),COALESCE(jsonb_agg(grant_row ORDER BY eid),'[]'::jsonb) INTO v_count,v_grants FROM (
 SELECT e.id::text eid,jsonb_build_object('entitlementId',e.id::text,'billingRevision',e.revision,
  'expiresAt',to_char(LEAST(e.expires_at,v_now+interval '100 days') AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) grant_row
 FROM public.entitlements e JOIN public.orders o ON o.id=e.source_order_id AND o.account_id=e.account_id
 WHERE e.product='vpn' AND e.state='ACTIVE' AND e.starts_at<=v_now AND e.expires_at>v_now AND o.product IN ('vpn','bundle')
 AND (o.state='PAID' OR (o.state='TRIAL' AND o.amount_minor=0 AND o.provider='internal_trial' AND EXISTS(
 SELECT 1 FROM public.trial_grants t WHERE t.order_id=o.id AND t.account_id=e.account_id AND t.product=o.product
 AND t.activated_at=e.starts_at AND t.access_expires_at=e.expires_at AND t.access_expires_at=t.activated_at+interval '24 hours' AND t.access_expires_at>v_now)))
 ORDER BY e.id LIMIT 2049) eligible;
 ELSE v_count:=0;v_grants:='[]'::jsonb;END IF;
 IF v_count>2048 THEN RAISE EXCEPTION 'Replacement Xray capacity exceeded'; END IF;
 v_revision:=nextval('public.replacement_xray_snapshot_revision_seq'::regclass);
 RETURN jsonb_build_object('revision',v_revision,'issuedAt',to_char(v_now AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
 'validUntil',to_char((v_now+interval '90 seconds') AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'grants',v_grants);
END $$;
REVOKE ALL ON FUNCTION public.replacement_xray_snapshot_next(text,text) FROM PUBLIC;
DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='mnebyvpn_replacement_xray_publisher') THEN
 GRANT EXECUTE ON FUNCTION public.replacement_xray_snapshot_next(text,text) TO mnebyvpn_replacement_xray_publisher;
END IF; END $$;
COMMIT;
