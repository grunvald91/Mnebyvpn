-- Isolated replacement controller ledger. No rows inserted and no release
-- flags changed. Legacy FI217 tables, permissions and outbox stay unchanged.
BEGIN;
CREATE TABLE public.vpn_awg_replacement_releases (
  node_id text PRIMARY KEY REFERENCES public.vpn_awg_node_pools(node_id)
    CHECK(node_id ~ '^rebuild-(fi|de)-[a-z0-9]{4,16}$'),
  release_revision integer NOT NULL CHECK(release_revision BETWEEN 1 AND 1000000000),
  release_sha256 text NOT NULL UNIQUE CHECK(release_sha256 ~ '^[a-f0-9]{64}$'),
  runtime_approval_sha256 text NOT NULL CHECK(runtime_approval_sha256 ~ '^[a-f0-9]{64}$'),
  external_e2e_proof_sha256 text NOT NULL CHECK(external_e2e_proof_sha256 ~ '^[a-f0-9]{64}$'),
  production_ssh_sha256 text NOT NULL UNIQUE CHECK(production_ssh_sha256 ~ '^[a-f0-9]{64}$'),
  state text NOT NULL DEFAULT 'disabled' CHECK(state IN ('disabled','approved','revoked')),
  approved_at timestamptz,
  subscriber_publication_enabled boolean NOT NULL DEFAULT false CHECK(NOT subscriber_publication_enabled),
  CHECK(state NOT IN ('approved','revoked') OR approved_at IS NOT NULL)
);
CREATE TABLE public.vpn_awg_replacement_allocations (
  node_id text NOT NULL REFERENCES public.vpn_awg_replacement_releases(node_id),
  entitlement_id uuid NOT NULL REFERENCES public.entitlements(id) ON DELETE RESTRICT,
  peer_public_key text NOT NULL CHECK(peer_public_key ~ '^[A-Za-z0-9+/]{43}=$'),
  client_ipv4 inet NOT NULL CHECK(family(client_ipv4)=4 AND masklen(client_ipv4)=32),
  revision integer NOT NULL CHECK(revision BETWEEN 1 AND 1000000000),
  expires_at timestamptz,
  state text NOT NULL CHECK(state IN ('staged','applied','revoked','expired')),
  last_signed_at timestamptz NOT NULL,
  last_command_sha256 text NOT NULL CHECK(last_command_sha256 ~ '^[a-f0-9]{64}$'),
  applied_at timestamptz,
  PRIMARY KEY(node_id,entitlement_id),
  UNIQUE(node_id,peer_public_key),
  UNIQUE(node_id,client_ipv4),
  CHECK(state IN ('revoked','expired') OR expires_at IS NOT NULL),
  CHECK(state<>'applied' OR applied_at IS NOT NULL)
);
CREATE TABLE public.vpn_awg_replacement_outbox (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  node_id text NOT NULL,
  entitlement_id uuid NOT NULL,
  revision integer NOT NULL CHECK(revision BETWEEN 1 AND 1000000000),
  release_revision integer NOT NULL CHECK(release_revision BETWEEN 1 AND 1000000000),
  release_sha256 text NOT NULL CHECK(release_sha256 ~ '^[a-f0-9]{64}$'),
  billing_revision bigint CHECK(billing_revision>0),
  op text NOT NULL CHECK(op IN ('grant','revoke')),
  signed_command jsonb NOT NULL,
  command_sha256 text NOT NULL UNIQUE CHECK(command_sha256 ~ '^[a-f0-9]{64}$'),
  issued_at timestamptz NOT NULL,
  expires_delivery_at timestamptz NOT NULL,
  state text NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','claimed','applied','stale')),
  attempts integer NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 8),
  claimed_at timestamptz,
  applied_at timestamptz,
  node_receipt_sha256 text CHECK(node_receipt_sha256 ~ '^[a-f0-9]{64}$'),
  FOREIGN KEY(node_id,entitlement_id) REFERENCES public.vpn_awg_replacement_allocations(node_id,entitlement_id),
  UNIQUE(node_id,entitlement_id,revision),
  CHECK((op='grant')=(billing_revision IS NOT NULL)),
  CHECK(expires_delivery_at>issued_at AND expires_delivery_at<=issued_at+interval '40 seconds'),
  CHECK(state<>'applied' OR (applied_at IS NOT NULL AND node_receipt_sha256 IS NOT NULL))
);
CREATE INDEX vpn_awg_replacement_outbox_ready ON public.vpn_awg_replacement_outbox(node_id,expires_delivery_at,id)
  WHERE state IN ('queued','claimed');

-- Exact release/pool/enrollment identity. Owner-held row lock serializes
-- same-node allocations; no worker receives UPDATE on enrollment/pool/release.
CREATE FUNCTION public.awg_replacement_lock_release(p_node text)
RETURNS TABLE(node_id text,endpoint_host text,listen_port integer,subnet_cidr text,
  server_public_key text,state text,verified_at timestamptz,external_e2e_proof_sha256 text,
  status text,identity_public_spki text,release_revision integer,release_sha256 text,
  runtime_approval_sha256 text,release_proof_sha256 text,production_ssh_sha256 text,
  release_state text,approved_at timestamptz,subscriber_publication_enabled boolean)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT p.node_id,p.endpoint_host,p.listen_port,p.subnet_cidr::text,p.server_public_key,
    p.state,p.verified_at,p.external_e2e_proof_sha256,i.status,i.identity_public_spki,
    r.release_revision,r.release_sha256,r.runtime_approval_sha256,r.external_e2e_proof_sha256,
    r.production_ssh_sha256,r.state,r.approved_at,r.subscriber_publication_enabled
  FROM public.vpn_awg_replacement_releases r
  JOIN public.vpn_awg_node_pools p ON p.node_id=r.node_id
  JOIN public.vpn_node_enrollment_inventory i ON i.node_id=r.node_id AND i.endpoint_host=p.endpoint_host
  WHERE r.node_id=p_node AND p_node ~ '^rebuild-(fi|de)-[a-z0-9]{4,16}$'
  FOR UPDATE OF r FOR SHARE OF p,i;
$$;
CREATE FUNCTION public.awg_replacement_lock_entitlement(p_id uuid)
RETURNS TABLE(id uuid,product text,state text,revision bigint,starts_at timestamptz,expires_at timestamptz)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT e.id,e.product,e.state,e.revision,e.starts_at,e.expires_at
  FROM public.entitlements e WHERE e.id=p_id FOR SHARE;
$$;

CREATE FUNCTION public.awg_replacement_enforce_pool()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE pool cidr;
BEGIN
  SELECT p.subnet_cidr INTO pool FROM public.vpn_awg_node_pools p WHERE p.node_id=NEW.node_id FOR SHARE;
  IF pool IS NULL OR pool=cidr '10.73.91.0/24' OR NOT NEW.client_ipv4 << pool OR
     host(NEW.client_ipv4)=host(network(pool)::inet+1) OR host(NEW.client_ipv4)=host(network(pool)::inet+253) OR
     host(NEW.client_ipv4)=host(network(pool)) OR host(NEW.client_ipv4)=host(broadcast(pool)) THEN
    RAISE EXCEPTION 'Replacement client IP outside permitted pool';
  END IF;
  IF TG_OP='UPDATE' AND (NEW.node_id IS DISTINCT FROM OLD.node_id OR
     NEW.entitlement_id IS DISTINCT FROM OLD.entitlement_id OR
     NEW.client_ipv4 IS DISTINCT FROM OLD.client_ipv4 OR NEW.peer_public_key IS DISTINCT FROM OLD.peer_public_key OR
     NEW.revision<OLD.revision) THEN
    RAISE EXCEPTION 'Replacement peer identity immutable';
  END IF;
  RETURN NEW;
END; $$;
CREATE TRIGGER awg_replacement_pool_guard BEFORE INSERT OR UPDATE ON public.vpn_awg_replacement_allocations
  FOR EACH ROW EXECUTE FUNCTION public.awg_replacement_enforce_pool();

REVOKE ALL ON public.vpn_awg_replacement_releases,public.vpn_awg_replacement_allocations,
  public.vpn_awg_replacement_outbox FROM PUBLIC;
REVOKE ALL ON FUNCTION public.awg_replacement_lock_release(text),
  public.awg_replacement_lock_entitlement(uuid),public.awg_replacement_enforce_pool() FROM PUBLIC;
-- Optional dedicated replacement-only worker. Never broaden legacy role.
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='mnebyvpn_awg_replacement_delivery') THEN
    GRANT SELECT,INSERT,UPDATE ON public.vpn_awg_replacement_allocations,public.vpn_awg_replacement_outbox
      TO mnebyvpn_awg_replacement_delivery;
    GRANT USAGE,SELECT ON SEQUENCE public.vpn_awg_replacement_outbox_id_seq TO mnebyvpn_awg_replacement_delivery;
    GRANT EXECUTE ON FUNCTION public.awg_replacement_lock_release(text),public.awg_replacement_lock_entitlement(uuid)
      TO mnebyvpn_awg_replacement_delivery;
  END IF;
END $$;
COMMIT;
