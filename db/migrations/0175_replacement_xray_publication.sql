-- Separate Xray publication review and signed per-member snapshot ACK cache.
-- No canonical credential, order or existing subscription row is modified.
BEGIN;
CREATE TABLE public.vpn_xray_replacement_publication_reviews(
 node_id text PRIMARY KEY REFERENCES public.vpn_xray_replacement_nodes(node_id),
 release_sha256 text NOT NULL CHECK(release_sha256 ~ '^[a-f0-9]{64}$'),
 publication_sha256 text NOT NULL CHECK(publication_sha256 ~ '^[a-f0-9]{64}$'),
 external_proof_sha256 text NOT NULL CHECK(external_proof_sha256 ~ '^[a-f0-9]{64}$'),
 enabled boolean NOT NULL DEFAULT false, approved_at timestamptz,
 CHECK(NOT enabled OR approved_at IS NOT NULL)
);
CREATE TABLE public.vpn_xray_replacement_applied_snapshots(
 node_id text PRIMARY KEY REFERENCES public.vpn_xray_replacement_nodes(node_id),
 release_sha256 text NOT NULL CHECK(release_sha256 ~ '^[a-f0-9]{64}$'),
 revision bigint NOT NULL CHECK(revision BETWEEN 1 AND 1000000000),
 snapshot_sha256 text NOT NULL CHECK(snapshot_sha256 ~ '^[a-f0-9]{64}$'),
 valid_until timestamptz NOT NULL,node_receipt jsonb NOT NULL
);
CREATE TABLE public.vpn_xray_replacement_applied_members(
 node_id text NOT NULL REFERENCES public.vpn_xray_replacement_applied_snapshots(node_id) ON DELETE CASCADE,
 entitlement_id uuid NOT NULL,billing_revision bigint NOT NULL CHECK(billing_revision BETWEEN 1 AND 1000000000),
 credential_sha256 text NOT NULL CHECK(credential_sha256 ~ '^[a-f0-9]{64}$'),
 expires_at timestamptz NOT NULL,assertion jsonb NOT NULL,
 PRIMARY KEY(node_id,entitlement_id),UNIQUE(node_id,credential_sha256)
);
REVOKE ALL ON public.vpn_xray_replacement_publication_reviews,public.vpn_xray_replacement_applied_snapshots,public.vpn_xray_replacement_applied_members FROM PUBLIC;
CREATE FUNCTION public.replacement_xray_record_applied_snapshot(p_node text,p_release text,p_revision bigint,p_digest text,p_until timestamptz,p_receipt jsonb,p_members jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE g public.vpn_xray_replacement_nodes%ROWTYPE; old public.vpn_xray_replacement_applied_snapshots%ROWTYPE; v_now timestamptz; item jsonb;
BEGIN
 SELECT gate.* INTO g FROM public.vpn_xray_replacement_nodes gate JOIN public.vpn_node_enrollment_inventory n ON n.node_id=gate.node_id
 WHERE gate.node_id=p_node AND gate.private_release_sha256=p_release AND n.status='enrolled' FOR UPDATE OF gate FOR SHARE OF n;
 IF NOT FOUND THEN RETURN false; END IF;
 v_now:=clock_timestamp();
 IF p_revision IS NULL OR p_revision NOT BETWEEN 1 AND 1000000000 OR p_digest IS NULL OR p_digest !~ '^[a-f0-9]{64}$'
 OR p_until IS NULL OR p_until<=v_now OR p_until>v_now+interval '120 seconds'
 OR jsonb_typeof(p_receipt) IS DISTINCT FROM 'object' OR p_receipt->>'nodeId' IS DISTINCT FROM p_node OR p_receipt->>'privateReleaseSha256' IS DISTINCT FROM p_release OR p_receipt->>'kind' IS DISTINCT FROM 'xray'
 OR p_receipt->>'snapshotSha256' IS DISTINCT FROM p_digest OR p_receipt->>'revision' IS DISTINCT FROM p_revision::text
 OR jsonb_typeof(p_members) IS DISTINCT FROM 'array' OR jsonb_array_length(p_members)>2048 OR (NOT g.enabled AND jsonb_array_length(p_members)<>0)
 THEN RETURN false; END IF;
 SELECT * INTO old FROM public.vpn_xray_replacement_applied_snapshots WHERE node_id=p_node FOR UPDATE;
 IF FOUND AND (old.revision>=p_revision OR old.release_sha256<>p_release) THEN RETURN false; END IF;
 INSERT INTO public.vpn_xray_replacement_applied_snapshots(node_id,release_sha256,revision,snapshot_sha256,valid_until,node_receipt)
 VALUES(p_node,p_release,p_revision,p_digest,p_until,p_receipt)
 ON CONFLICT(node_id) DO UPDATE SET revision=excluded.revision,snapshot_sha256=excluded.snapshot_sha256,valid_until=excluded.valid_until,node_receipt=excluded.node_receipt;
 DELETE FROM public.vpn_xray_replacement_applied_members WHERE node_id=p_node;
 FOR item IN SELECT value FROM jsonb_array_elements(p_members) LOOP
   IF jsonb_typeof(item) IS DISTINCT FROM 'object' OR item->>'nodeId' IS DISTINCT FROM p_node OR item->>'privateReleaseSha256' IS DISTINCT FROM p_release OR item->>'revision' IS DISTINCT FROM p_revision::text
   OR item->>'snapshotSha256' IS DISTINCT FROM p_digest OR (item->>'credentialSha256') !~ '^[a-f0-9]{64}$' OR item->>'validUntil' IS DISTINCT FROM to_char(p_until AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
   THEN RAISE EXCEPTION 'Unbound Xray snapshot member'; END IF;
   INSERT INTO public.vpn_xray_replacement_applied_members(node_id,entitlement_id,billing_revision,credential_sha256,expires_at,assertion)
   VALUES(p_node,(item->>'entitlementId')::uuid,(item->>'billingRevision')::bigint,item->>'credentialSha256',(item->>'expiresAt')::timestamptz,item);
 END LOOP;
 RETURN true;
END $$;
CREATE FUNCTION public.replacement_xray_subscription_material(p_node text,p_entitlement uuid,p_token text,p_publication text,p_credential text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT jsonb_build_object('nodePublicSpki',n.identity_public_spki,'releaseSha256',g.private_release_sha256,'publicationSha256',p.publication_sha256,
 'externalProofSha256',p.external_proof_sha256,'receipt',s.node_receipt,'assertion',m.assertion)
 FROM public.vpn_xray_replacement_nodes g JOIN public.vpn_node_enrollment_inventory n ON n.node_id=g.node_id
 JOIN public.vpn_xray_replacement_publication_reviews p ON p.node_id=g.node_id AND p.release_sha256=g.private_release_sha256
 JOIN public.vpn_xray_replacement_applied_snapshots s ON s.node_id=g.node_id AND s.release_sha256=g.private_release_sha256
 JOIN public.vpn_xray_replacement_applied_members m ON m.node_id=g.node_id AND m.entitlement_id=p_entitlement
 JOIN public.entitlements e ON e.id=m.entitlement_id AND e.revision=m.billing_revision
 JOIN public.vpn_subscription_links l ON l.entitlement_id=e.id AND l.token_sha256=p_token AND l.revoked_at IS NULL
 WHERE g.node_id=p_node AND g.enabled AND n.status='enrolled' AND p.enabled AND p.publication_sha256=p_publication
 AND m.credential_sha256=p_credential AND s.valid_until>statement_timestamp() AND m.expires_at>statement_timestamp() AND m.expires_at<=e.expires_at
 AND public.awg_replacement_entitlement_current(e.id,statement_timestamp())
 LIMIT 1;
$$;
REVOKE ALL ON FUNCTION public.replacement_xray_record_applied_snapshot(text,text,bigint,text,timestamptz,jsonb,jsonb),public.replacement_xray_subscription_material(text,uuid,text,text,text) FROM PUBLIC;
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='mnebyvpn_replacement_xray_publisher') THEN
  GRANT EXECUTE ON FUNCTION public.replacement_xray_record_applied_snapshot(text,text,bigint,text,timestamptz,jsonb,jsonb) TO mnebyvpn_replacement_xray_publisher;
 END IF;
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='mnebyvpn_site_auth') THEN
  GRANT EXECUTE ON FUNCTION public.replacement_xray_subscription_material(text,uuid,text,text,text) TO mnebyvpn_site_auth;
 END IF;
END $$;
COMMIT;
