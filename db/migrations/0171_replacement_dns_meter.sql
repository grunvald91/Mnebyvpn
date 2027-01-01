-- Replacement-specific private signed RPC, sharing canonical quota windows.
BEGIN;
CREATE TABLE public.replacement_dns_meter_rpc_nonces(nonce text PRIMARY KEY CHECK(nonce ~ '^[a-f0-9]{64}$'), first_seen_at timestamptz NOT NULL DEFAULT clock_timestamp());
CREATE INDEX replacement_dns_meter_rpc_nonces_age ON public.replacement_dns_meter_rpc_nonces(first_seen_at);
CREATE TABLE public.replacement_dns_meter_requests(
 request_id uuid PRIMARY KEY,
 node_id text NOT NULL REFERENCES public.vpn_dns_replacement_snapshot_nodes(node_id),
 release_sha256 text NOT NULL CHECK(release_sha256 ~ '^[a-f0-9]{64}$'),
 entitlement_id uuid REFERENCES public.personal_dns_credentials(entitlement_id),
 token_sha256 text CHECK(token_sha256 ~ '^[a-f0-9]{64}$'),
 credential_revision bigint,
 reservation_expires_at timestamptz,
 state text NOT NULL CHECK(state IN ('RESERVED','SETTLED','RELEASED')),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 CHECK((entitlement_id IS NOT NULL AND token_sha256 IS NOT NULL AND credential_revision IS NOT NULL AND reservation_expires_at IS NOT NULL)
 OR (entitlement_id IS NULL AND token_sha256 IS NULL AND credential_revision IS NULL AND reservation_expires_at IS NULL AND state='RELEASED'))
);
REVOKE ALL ON public.replacement_dns_meter_requests,public.replacement_dns_meter_rpc_nonces FROM PUBLIC;
CREATE FUNCTION public.replacement_dns_meter_apply(p_node text,p_country text,p_release text,p_enabled boolean,p_op text,p_request uuid,p_digest text DEFAULT NULL)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  m public.replacement_dns_meter_requests%ROWTYPE;
  f public.fi_dns_regional_credentials%ROWTYPE;
  c public.personal_dns_credentials%ROWTYPE;
  e public.entitlements%ROWTYPE;
  v_e uuid;
  v_now timestamptz;
  v_period bigint;
  v_result text;
  expired record;
  v_active boolean;
  v_digest text; v_revision bigint;
BEGIN
  IF p_request IS NULL OR p_op IS NULL OR p_op NOT IN ('reserve','settle','release')
    OR (p_op='reserve' AND (p_digest IS NULL OR p_digest !~ '^[a-f0-9]{64}$'))
    OR (p_op<>'reserve' AND p_digest IS NOT NULL)
  THEN RETURN 'DENY_INVALID'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('replacement-dns-meter:'||p_request::text,0));
  SELECT * INTO m FROM public.replacement_dns_meter_requests WHERE request_id=p_request;
  IF FOUND AND (m.node_id<>p_node OR m.release_sha256<>p_release) THEN RETURN 'DENY_NODE'; END IF;
  IF p_op='reserve' THEN
    -- Every retry is denied, including a reserve arriving after a release.
    IF FOUND THEN RETURN 'DENY_DUPLICATE'; END IF;
    IF NOT p_enabled OR (p_country='FI' AND NOT EXISTS(SELECT 1 FROM public.fi_dns_meter_gate WHERE singleton AND enabled))
    THEN RETURN 'DENY_DISABLED'; END IF;
    IF p_country='FI' THEN
      SELECT entitlement_id INTO v_e FROM public.fi_dns_regional_credentials WHERE token_sha256=p_digest;
    ELSE
      SELECT entitlement_id INTO v_e FROM public.personal_dns_credentials WHERE token_sha256=p_digest;
    END IF;
    IF NOT FOUND THEN RETURN 'DENY_UNKNOWN'; END IF;
  ELSE
    IF NOT FOUND THEN
      IF p_op='release' THEN
        INSERT INTO public.replacement_dns_meter_requests(request_id,node_id,release_sha256,state) VALUES(p_request,p_node,p_release,'RELEASED');
        RETURN 'RELEASED';
      END IF;
      RETURN 'DENY_UNKNOWN';
    END IF;
    IF m.state <> 'RESERVED' THEN RETURN m.state; END IF;
    v_e:=m.entitlement_id;
  END IF;
  SELECT * INTO e FROM public.entitlements WHERE id=v_e FOR UPDATE;
  IF NOT FOUND THEN RETURN 'DENY_UNKNOWN'; END IF;
  SELECT * INTO c FROM public.personal_dns_credentials WHERE entitlement_id=v_e;
  SELECT * INTO f FROM public.fi_dns_regional_credentials WHERE entitlement_id=v_e;
  v_now:=clock_timestamp();
  -- Shared paid/trial policy; the canonical DE credential supplies the
  -- query allowance for existing byte-backed 24-hour trial entitlements.
  IF p_country='FI' THEN
    v_digest:=f.token_sha256; v_revision:=f.credential_revision;
    v_active:=COALESCE(p_enabled AND f.revoked_at IS NULL AND c.revoked_at IS NULL AND f.token_sha256 IS NOT NULL
      AND public.fi_dns_entitlement_eligible(e.id,v_now)
      AND EXISTS(SELECT 1 FROM public.fi_dns_meter_gate WHERE singleton AND enabled),false);
  ELSE
    v_digest:=c.token_sha256; v_revision:=c.credential_revision;
    v_active:=COALESCE(p_enabled AND c.revoked_at IS NULL AND c.token_sha256 IS NOT NULL AND e.product='smart_dns' AND e.state='ACTIVE'
       AND e.starts_at<=v_now AND e.expires_at>v_now AND EXISTS(SELECT 1 FROM public.orders o WHERE o.id=e.source_order_id AND o.account_id=e.account_id AND (o.state='PAID' OR (o.state='TRIAL' AND public.fi_dns_entitlement_eligible(e.id,v_now)))),false);
  END IF;
  IF p_op='reserve' THEN
    IF NOT v_active OR v_digest IS DISTINCT FROM p_digest THEN RETURN 'DENY_INACTIVE'; END IF;
    v_period:=floor(extract(epoch FROM(v_now-e.starts_at))/2592000)::bigint;
    -- Identical recovery semantics to the current legacy reserve function.
    FOR expired IN
      DELETE FROM public.personal_dns_query_reservations
      WHERE entitlement_id=v_e AND expires_at<=v_now RETURNING period_index
    LOOP
      UPDATE public.personal_dns_query_windows SET reserved_queries=reserved_queries-1,updated_at=v_now
      WHERE entitlement_id=v_e AND period_index=expired.period_index;
    END LOOP;
    INSERT INTO public.personal_dns_query_windows(entitlement_id,period_index)
      VALUES(v_e,v_period) ON CONFLICT DO NOTHING;
    UPDATE public.personal_dns_query_windows SET reserved_queries=reserved_queries+1,updated_at=v_now
      WHERE entitlement_id=v_e AND period_index=v_period
      AND used_queries+reserved_queries<LEAST(c.query_limit_per_30d,COALESCE(e.dns_query_quota_per_30d,c.query_limit_per_30d));
    IF NOT FOUND THEN RETURN 'DENY_QUOTA'; END IF;
    -- Keep the existing reservation table so legacy ingress also recovers
    -- expired regional holds. Store the canonical legacy digest internally.
    INSERT INTO public.personal_dns_query_reservations(request_id,entitlement_id,period_index,token_sha256,expires_at)
      VALUES(p_request,v_e,v_period,c.token_sha256,v_now+interval '15 seconds')
      ON CONFLICT DO NOTHING;
    IF NOT FOUND THEN
      UPDATE public.personal_dns_query_windows SET reserved_queries=reserved_queries-1
        WHERE entitlement_id=v_e AND period_index=v_period;
      RETURN 'DENY_DUPLICATE';
    END IF;
    INSERT INTO public.replacement_dns_meter_requests(request_id,node_id,release_sha256,entitlement_id,token_sha256,credential_revision,reservation_expires_at,state)
      VALUES(p_request,p_node,p_release,v_e,p_digest,v_revision,v_now+interval '15 seconds','RESERVED');
    RETURN 'RESERVED';
  END IF;
  -- Region revoke/rotation, expiry, gate OFF or refund blocks settlement.
  -- Existing legacy function also verifies its original credential digest.
  IF NOT EXISTS(SELECT 1 FROM public.personal_dns_query_reservations
      WHERE request_id=p_request AND entitlement_id=v_e
        AND expires_at=m.reservation_expires_at) THEN
    UPDATE public.replacement_dns_meter_requests SET state='RELEASED' WHERE request_id=p_request;
    RETURN 'RELEASED';
  END IF;
  v_result:=public.finish_personal_dns_query(p_request,
    p_op='settle' AND v_active AND v_digest IS NOT DISTINCT FROM m.token_sha256
    AND v_revision IS NOT DISTINCT FROM m.credential_revision);
  UPDATE public.replacement_dns_meter_requests SET state=CASE WHEN v_result='SETTLED' THEN 'SETTLED' ELSE 'RELEASED' END
    WHERE request_id=p_request;
  RETURN CASE WHEN v_result='SETTLED' THEN 'SETTLED' ELSE 'RELEASED' END;
END $$;

CREATE FUNCTION public.replacement_dns_meter_verified_apply(
 p_node text,p_country text,p_release text,p_op text,p_request uuid,p_digest text,p_node_pin text,p_nonce text,p_issued timestamptz
) RETURNS text LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE v_spki text; v_der bytea; v_enabled boolean;
BEGIN
 IF p_node IS NULL OR p_node !~ '^rebuild-(fi|de)-[a-z0-9]{4,16}$' OR p_country IS DISTINCT FROM upper(split_part(p_node,'-',2)) OR p_release IS NULL OR p_release !~ '^[a-f0-9]{64}$' OR p_op IS NULL OR p_op NOT IN ('reserve','settle','release')
 OR p_request IS NULL OR p_request::text !~ '^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$' OR p_node_pin IS NULL OR p_node_pin !~ '^[a-f0-9]{64}$'
 OR p_nonce IS NULL OR p_nonce !~ '^[a-f0-9]{64}$' OR p_nonce=repeat('0',64)
 OR p_issued IS NULL OR abs(extract(epoch FROM (clock_timestamp()-p_issued)))>15
 OR (p_op='reserve' AND (p_digest IS NULL OR p_digest !~ '^[a-f0-9]{64}$'))
 OR (p_op<>'reserve' AND p_digest IS NOT NULL)
 THEN RETURN 'DENY_INVALID'; END IF;
 -- Lock enrolled identity for the duration of the transaction. No VPN gate
 -- dependency: the same trusted node identity is reused, not VPN admission.
 SELECT n.identity_public_spki,g.enabled INTO v_spki,v_enabled FROM public.vpn_node_enrollment_inventory n
 JOIN public.vpn_dns_replacement_snapshot_nodes g ON g.node_id=n.node_id
 WHERE n.node_id=p_node AND n.status='enrolled' AND n.endpoint_host=p_node||'.mnebyvpn.site'
 AND g.country_code=p_country AND g.private_release_sha256=p_release FOR SHARE OF n,g;
 IF NOT FOUND OR v_spki IS NULL OR v_spki !~ '^[A-Za-z0-9_-]{59}$'
 THEN RETURN 'DENY_NODE'; END IF;
 v_der:=decode(translate(v_spki,'-_','+/')||'=','base64');
 IF octet_length(v_der)<>44 OR substring(v_der from 1 for 12)<>decode('302a300506032b6570032100','hex')
 OR encode(sha256(v_der),'hex')<>p_node_pin THEN RETURN 'DENY_NODE'; END IF;
 -- Recheck after waiting on the enrollment lock; a stale request must not
 -- enter the replay ledger or meter merely because it was fresh on arrival.
 IF abs(extract(epoch FROM (clock_timestamp()-p_issued)))>15 THEN RETURN 'DENY_INVALID'; END IF;
 -- Caller must already have verified the actual signature against the pin.
 INSERT INTO public.replacement_dns_meter_rpc_nonces(nonce) VALUES(p_nonce) ON CONFLICT DO NOTHING;
 IF NOT FOUND THEN RETURN 'DENY_REPLAY'; END IF;
 IF abs(extract(epoch FROM (clock_timestamp()-p_issued)))>15 THEN RETURN 'DENY_INVALID'; END IF;
 RETURN public.replacement_dns_meter_apply(p_node,p_country,p_release,v_enabled,p_op,p_request,p_digest);
END $$;
REVOKE ALL ON FUNCTION public.replacement_dns_meter_apply(text,text,text,boolean,text,uuid,text),public.replacement_dns_meter_verified_apply(text,text,text,text,uuid,text,text,text,timestamptz) FROM PUBLIC;
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='mnebyvpn_replacement_dns_meter') THEN
 GRANT EXECUTE ON FUNCTION public.replacement_dns_meter_verified_apply(text,text,text,text,uuid,text,text,text,timestamptz) TO mnebyvpn_replacement_dns_meter;
 END IF;
END $$;
COMMIT;
