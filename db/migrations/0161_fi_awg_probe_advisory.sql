-- Monitor overdue external probes separately from customer issuance.
-- Existing trusted, enrolled node and signed per-peer ACK checks stay active.
-- Replace the definitions without changing their owners or EXECUTE grants.
BEGIN;

CREATE OR REPLACE FUNCTION public.website_request_fi_awg_device(
  p_session_sha text,p_entitlement uuid,p_peer_public_key text
) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,public
AS $fi_awg$
DECLARE
  v_revision bigint;
  v_existing text;
  v_allocation text;
BEGIN
  IF p_session_sha IS NULL OR p_session_sha !~ '^[a-f0-9]{64}$'
     OR p_entitlement IS NULL OR p_peer_public_key IS NULL
     OR p_peer_public_key !~ '^[A-Za-z0-9+/]{43}=$'
     OR length(decode(p_peer_public_key,'base64'))<>32
     OR decode(p_peer_public_key,'base64')=decode(repeat('00',32),'hex') THEN
    RETURN 'DENY_INPUT';
  END IF;

  -- Cross-check real website account, live VPN entitlement, current VLESS
  -- provisioning, explicit AWG customer release and previously verified FI proof.
  SELECT e.revision INTO v_revision
    FROM public.website_sessions AS s
    JOIN public.entitlements AS e ON e.account_id=s.account_id
    JOIN public.provisioning_state AS v ON v.entitlement_id=e.id
      AND v.adapter='vpn' AND v.applied_revision=e.revision
      AND v.last_observed_at IS NOT NULL
    JOIN public.vpn_release_flags AS f
      ON f.feature='vpn_awg_clients' AND f.enabled=true
    JOIN public.vpn_awg_node_pools AS p
      ON p.node_id='fi-test-01' AND p.state='verified'
      AND p.endpoint_host='fi.mnebyvpn.site'
      AND p.subnet_cidr=cidr '10.73.91.0/24'
      AND p.verified_at<=clock_timestamp()+interval '30 seconds'
    JOIN public.vpn_node_enrollment_inventory AS n
      ON n.node_id=p.node_id AND n.status='enrolled'
      AND n.endpoint_host=p.endpoint_host
    WHERE s.token_sha256=p_session_sha AND s.revoked_at IS NULL
      AND s.expires_at>clock_timestamp()
      AND e.id=p_entitlement AND e.product='vpn'
      AND e.state='ACTIVE' AND e.expires_at>clock_timestamp()
    FOR SHARE OF e;
  IF NOT FOUND OR v_revision IS NULL THEN RETURN 'DENY_ACCESS'; END IF;

  -- An entitlement may have only ONE peer on this FI node. Public API must
  -- never replace a previously applied or queued device's key.
  SELECT a.peer_public_key INTO v_allocation
    FROM public.vpn_awg_peer_allocations AS a
    WHERE a.node_id='fi-test-01' AND a.entitlement_id=p_entitlement;
  IF v_allocation IS NOT NULL AND v_allocation<>p_peer_public_key THEN
    RETURN 'DENY_BOUND';
  END IF;

  INSERT INTO public.vpn_awg_device_requests(
    entitlement_id,node_id,peer_public_key,billing_revision
  ) VALUES (p_entitlement,'fi-test-01',p_peer_public_key,v_revision)
  ON CONFLICT DO NOTHING;

  SELECT r.peer_public_key INTO v_existing
    FROM public.vpn_awg_device_requests AS r
    WHERE r.entitlement_id=p_entitlement;
  IF v_existing=p_peer_public_key THEN RETURN 'QUEUED'; END IF;
  RETURN 'DENY_BOUND';
END;
$fi_awg$;

CREATE OR REPLACE FUNCTION public.awg_controller_enqueue_fi_subscription(
  p_entitlement uuid,p_peer_public_key text,p_revision bigint
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,public
AS $fi_enroll$
DECLARE v_count integer;
BEGIN
  IF p_entitlement IS NULL OR p_peer_public_key IS NULL
    OR p_peer_public_key !~ '^[A-Za-z0-9+/]{43}=$'
    OR length(decode(p_peer_public_key,'base64'))<>32
    OR decode(p_peer_public_key,'base64')=decode(repeat('00',32),'hex')
    OR p_revision IS NULL OR p_revision<1 OR p_revision>1000000000
  THEN RETURN false; END IF;

  INSERT INTO public.vpn_awg_device_requests(
    entitlement_id,node_id,peer_public_key,billing_revision
  )
  SELECT e.id,'fi-test-01',p_peer_public_key,e.revision
  FROM public.entitlements e
  JOIN public.provisioning_state v
    ON v.entitlement_id=e.id AND v.adapter='vpn'
    AND v.applied_revision=e.revision AND v.last_observed_at IS NOT NULL
  JOIN public.vpn_release_flags f
    ON f.feature='vpn_awg_clients' AND f.enabled=true
  JOIN public.vpn_awg_node_pools p
    ON p.node_id='fi-test-01' AND p.state='verified'
    AND p.endpoint_host='fi.mnebyvpn.site'
    AND p.listen_port=51821
    AND p.subnet_cidr=cidr '10.73.91.0/24'
    AND p.external_e2e_proof_sha256 ~ '^[a-f0-9]{64}$'
    AND p.verified_at<=clock_timestamp()+interval '30 seconds'
  JOIN public.vpn_node_enrollment_inventory n
    ON n.node_id=p.node_id AND n.status='enrolled'
    AND n.endpoint_host=p.endpoint_host
  WHERE e.id=p_entitlement AND e.revision=p_revision
    AND e.product='vpn' AND e.state='ACTIVE'
    AND e.expires_at>clock_timestamp()
    AND NOT EXISTS(
      SELECT 1 FROM public.vpn_awg_peer_allocations a
      WHERE a.entitlement_id=e.id AND a.node_id='fi-test-01'
    )
  ON CONFLICT DO NOTHING;

  GET DIAGNOSTICS v_count=ROW_COUNT;
  IF v_count NOT IN (0,1) THEN
    RAISE EXCEPTION 'unexpected FI subscriber enrollment cardinality';
  END IF;
  RETURN v_count=1;
END;
$fi_enroll$;

COMMIT;
