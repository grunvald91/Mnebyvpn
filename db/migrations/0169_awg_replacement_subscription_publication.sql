-- Separate explicit publication gate. No rows inserted, no subscriptions
-- modified, no grant staging from a GET. Legacy site reader stays read-only.
BEGIN;
CREATE TABLE public.vpn_awg_replacement_publication_reviews (
  node_id text PRIMARY KEY REFERENCES public.vpn_awg_replacement_releases(node_id),
  publication_revision integer NOT NULL CHECK(publication_revision BETWEEN 1 AND 1000000000),
  publication_sha256 text NOT NULL UNIQUE CHECK(publication_sha256 ~ '^[a-f0-9]{64}$'),
  release_sha256 text NOT NULL CHECK(release_sha256 ~ '^[a-f0-9]{64}$'),
  external_client_proof_sha256 text NOT NULL CHECK(external_client_proof_sha256 ~ '^[a-f0-9]{64}$'),
  header_sha256 text NOT NULL CHECK(header_sha256 ~ '^[a-f0-9]{64}$'),
  enabled boolean NOT NULL DEFAULT false,
  approved_at timestamptz,
  CHECK(NOT enabled OR approved_at IS NOT NULL)
);
REVOKE ALL ON public.vpn_awg_replacement_publication_reviews FROM PUBLIC;

-- One exact active opaque bearer and current entitlement. Only the
-- acknowledged current replacement material is returned, no other customer
-- rows or protected keys. The website independently verifies approval and
-- signed command before rendering the on-device profile.
CREATE FUNCTION public.awg_replacement_subscription_material(
  p_node text,p_entitlement uuid,p_token_sha text,p_peer text,p_revision bigint,p_expiry timestamptz
) RETURNS SETOF jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT jsonb_build_object(
    'node_id',p.node_id,'endpoint_host',p.endpoint_host,'listen_port',p.listen_port,
    'subnet_cidr',p.subnet_cidr::text,'server_public_key',p.server_public_key,'pool_state',p.state,
    'enrollment_status',n.status,'identity_public_spki',n.identity_public_spki,'verified_at',p.verified_at,
    'release_state',r.state,'release_sha256',r.release_sha256,'release_publication_enabled',r.subscriber_publication_enabled,
    'publication_enabled',q.enabled,'publication_revision',q.publication_revision,'publication_sha256',q.publication_sha256,
    'client_proof_sha256',q.external_client_proof_sha256,'header_sha256',q.header_sha256,
    'allocation_state',a.state,'allocation_revision',a.revision,'peer_public_key',a.peer_public_key,
    'client_ipv4',host(a.client_ipv4),'expires_at',a.expires_at,'last_command_sha256',a.last_command_sha256,
    'outbox_state',o.state,'billing_revision',o.billing_revision,'command_sha256',o.command_sha256,
    'node_receipt_sha256',o.node_receipt_sha256,'signed_command',o.signed_command)
  FROM public.vpn_awg_replacement_allocations a
  JOIN public.vpn_awg_node_pools p ON p.node_id=a.node_id
  JOIN public.vpn_node_enrollment_inventory n ON n.node_id=a.node_id AND n.endpoint_host=p.endpoint_host
  JOIN public.vpn_awg_replacement_releases r ON r.node_id=a.node_id
  JOIN public.vpn_awg_replacement_publication_reviews q ON q.node_id=a.node_id AND q.release_sha256=r.release_sha256
  JOIN public.entitlements e ON e.id=a.entitlement_id
  JOIN public.provisioning_state v ON v.entitlement_id=e.id AND v.adapter='vpn' AND v.applied_revision=e.revision
  JOIN public.vpn_subscription_links l ON l.entitlement_id=e.id AND l.token_sha256=p_token_sha AND l.revoked_at IS NULL
  JOIN public.vpn_awg_replacement_outbox o ON o.node_id=a.node_id AND o.entitlement_id=a.entitlement_id AND
    o.revision=a.revision AND o.op='grant' AND o.release_sha256=r.release_sha256 AND o.release_revision=r.release_revision
  WHERE p_node ~ '^rebuild-(fi|de)-[a-z0-9]{4,16}$' AND p_token_sha ~ '^[a-f0-9]{64}$' AND
    a.node_id=p_node AND a.entitlement_id=p_entitlement AND a.peer_public_key=p_peer AND
    e.product='vpn' AND e.state='ACTIVE' AND e.revision=p_revision AND e.starts_at<=clock_timestamp() AND
    e.expires_at>clock_timestamp() AND e.expires_at BETWEEN p_expiry-interval '1 millisecond' AND p_expiry+interval '1 millisecond' AND
    v.last_observed_at IS NOT NULL AND p.state='verified' AND n.status='enrolled' AND r.state='approved' AND
    p.external_e2e_proof_sha256=r.external_e2e_proof_sha256 AND NOT r.subscriber_publication_enabled AND
    q.enabled AND q.approved_at<=clock_timestamp() AND q.external_client_proof_sha256<>r.external_e2e_proof_sha256 AND
    a.state='applied' AND a.expires_at>clock_timestamp() AND a.expires_at<=e.expires_at AND a.applied_at IS NOT NULL AND
    o.state='applied' AND o.billing_revision=e.revision AND o.command_sha256=a.last_command_sha256 AND o.node_receipt_sha256 IS NOT NULL
  LIMIT 2;
$$;
REVOKE ALL ON FUNCTION public.awg_replacement_subscription_material(text,uuid,text,text,bigint,timestamptz) FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='mnebyvpn_sub_ro') THEN
    GRANT EXECUTE ON FUNCTION public.awg_replacement_subscription_material(text,uuid,text,text,bigint,timestamptz)
      TO mnebyvpn_sub_ro;
  END IF;
END $$;
COMMIT;
