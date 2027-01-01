-- Preserve existing canonical MTProxy credentials while a new node is staged.
-- No published route/credential changes and no actual production gate row.
BEGIN;
CREATE TABLE public.vpn_telemt_replacement_nodes(
 node_id text PRIMARY KEY REFERENCES public.vpn_node_enrollment_inventory(node_id),
 private_release_sha256 text NOT NULL CHECK(private_release_sha256 ~ '^[a-f0-9]{64}$'),
 tls_domain text NOT NULL CHECK(tls_domain ~ '^[a-z0-9][a-z0-9.-]{2,252}[a-z0-9]$'),
 enabled boolean NOT NULL DEFAULT false,
 approved_at timestamptz,
 CHECK(NOT enabled OR approved_at IS NOT NULL),
 CHECK(node_id ~ '^rebuild-(fi|de)-[a-z0-9]{4,16}$')
);
CREATE TABLE public.vpn_telemt_replacement_users(
 node_id text NOT NULL REFERENCES public.vpn_telemt_replacement_nodes(node_id),
 entitlement_id uuid NOT NULL,
 username text NOT NULL CHECK(username ~ '^dns_[0-9a-f]{24}$'),
 state text NOT NULL CHECK(state IN ('PENDING_GRANT','ACTIVE','PENDING_REVOKE','DISABLED')),
 source_updated_at timestamptz,
 source_expiry timestamptz,
 claim_id uuid,
 claim_until timestamptz,
 verified_at timestamptz,
 PRIMARY KEY(node_id,entitlement_id),
 UNIQUE(node_id,username),
 CHECK((claim_id IS NULL)=(claim_until IS NULL))
);
REVOKE ALL ON public.vpn_telemt_replacement_nodes,public.vpn_telemt_replacement_users FROM PUBLIC;

CREATE FUNCTION public.replacement_telemt_claim(p_node text,p_release text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE g public.vpn_telemt_replacement_nodes%ROWTYPE; u public.vpn_telemt_replacement_users%ROWTYPE;
 now_at timestamptz; candidate record; op text; claim uuid; box text;
BEGIN
 IF current_setting('transaction_isolation')<>'read committed' THEN RAISE EXCEPTION 'Replacement Telemt requires read committed'; END IF;
 SELECT gate.* INTO g FROM public.vpn_telemt_replacement_nodes gate JOIN public.vpn_node_enrollment_inventory n ON n.node_id=gate.node_id
 WHERE gate.node_id=p_node AND gate.private_release_sha256=p_release AND n.status='enrolled' AND n.endpoint_host=p_node||'.mnebyvpn.site'
 FOR UPDATE OF gate FOR SHARE OF n;
 IF NOT FOUND THEN RAISE EXCEPTION 'Replacement Telemt identity not reviewed'; END IF;
 now_at:=clock_timestamp();
 -- Revocation takes precedence; retains tombstones even if source row was deleted.
 SELECT r.* INTO u FROM public.vpn_telemt_replacement_users r
 WHERE r.node_id=p_node AND r.state<>'DISABLED' AND (r.claim_until IS NULL OR r.claim_until<=now_at)
 AND (NOT g.enabled OR NOT EXISTS(
 SELECT 1 FROM public.dns_mtproxy_bonus_credentials b JOIN public.entitlements e ON e.id=b.entitlement_id
 JOIN public.orders o ON o.id=e.source_order_id AND o.account_id=e.account_id
 WHERE b.entitlement_id=r.entitlement_id AND b.state='ACTIVE' AND b.telemt_username=r.username AND b.tls_domain=g.tls_domain
 AND e.product='smart_dns' AND e.state='ACTIVE' AND e.starts_at<=now_at AND e.expires_at>now_at AND o.state='PAID'))
 ORDER BY r.entitlement_id LIMIT 1;
 IF FOUND THEN op:='revoke';
 ELSIF g.enabled THEN
 SELECT b.entitlement_id,b.telemt_username,b.secret_box,b.updated_at,e.expires_at INTO candidate
 FROM public.dns_mtproxy_bonus_credentials b JOIN public.entitlements e ON e.id=b.entitlement_id
 JOIN public.orders o ON o.id=e.source_order_id AND o.account_id=e.account_id
 LEFT JOIN public.vpn_telemt_replacement_users r ON r.node_id=p_node AND r.entitlement_id=b.entitlement_id
 WHERE b.state='ACTIVE' AND b.tls_domain=g.tls_domain AND e.product='smart_dns' AND e.state='ACTIVE'
 AND e.starts_at<=now_at AND e.expires_at>now_at AND o.state='PAID'
 AND (r.entitlement_id IS NULL OR ((r.claim_until IS NULL OR r.claim_until<=now_at)
 AND (r.state<>'ACTIVE' OR r.source_updated_at IS DISTINCT FROM b.updated_at OR r.source_expiry IS DISTINCT FROM e.expires_at OR r.verified_at<now_at-interval '5 minutes')))
 ORDER BY r.verified_at NULLS FIRST,b.entitlement_id LIMIT 1;
 IF NOT FOUND THEN RETURN NULL; END IF;
 INSERT INTO public.vpn_telemt_replacement_users(node_id,entitlement_id,username,state,source_updated_at,source_expiry)
 VALUES(p_node,candidate.entitlement_id,candidate.telemt_username,'PENDING_GRANT',candidate.updated_at,candidate.expires_at)
 ON CONFLICT(node_id,entitlement_id) DO UPDATE SET state='PENDING_GRANT',source_updated_at=excluded.source_updated_at,source_expiry=excluded.source_expiry
 WHERE vpn_telemt_replacement_users.username=excluded.username RETURNING * INTO u;
 IF NOT FOUND THEN RAISE EXCEPTION 'Canonical Telemt username changed'; END IF;
 op:='grant';box:=candidate.secret_box;
 ELSE RETURN NULL; END IF;
 claim:=gen_random_uuid();
 UPDATE public.vpn_telemt_replacement_users SET state=CASE WHEN op='grant' THEN 'PENDING_GRANT' ELSE 'PENDING_REVOKE' END,
 claim_id=claim,claim_until=now_at+interval '90 seconds' WHERE node_id=p_node AND entitlement_id=u.entitlement_id;
 RETURN jsonb_build_object('op',op,'claimId',claim::text,'entitlementId',u.entitlement_id::text,'username',u.username,
 'secretBox',box,'expiresAt',CASE WHEN op='grant' THEN to_char(u.source_expiry AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') END);
END $$;

CREATE FUNCTION public.replacement_telemt_ack(p_node text,p_release text,p_claim uuid,p_confirm boolean)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE g public.vpn_telemt_replacement_nodes%ROWTYPE; u public.vpn_telemt_replacement_users%ROWTYPE; now_at timestamptz; active boolean;
BEGIN
 IF p_confirm IS DISTINCT FROM true OR p_claim IS NULL THEN RETURN false; END IF;
 SELECT gate.* INTO g FROM public.vpn_telemt_replacement_nodes gate JOIN public.vpn_node_enrollment_inventory n ON n.node_id=gate.node_id
 WHERE gate.node_id=p_node AND gate.private_release_sha256=p_release AND n.status='enrolled' FOR UPDATE OF gate FOR SHARE OF n;
 IF NOT FOUND THEN RETURN false; END IF;
 SELECT * INTO u FROM public.vpn_telemt_replacement_users WHERE node_id=p_node AND claim_id=p_claim FOR UPDATE;
 now_at:=clock_timestamp();
 IF NOT FOUND OR u.claim_until<=now_at THEN RETURN false; END IF;
 IF u.state='PENDING_REVOKE' THEN
 UPDATE public.vpn_telemt_replacement_users SET state='DISABLED',claim_id=NULL,claim_until=NULL,verified_at=now_at WHERE node_id=p_node AND entitlement_id=u.entitlement_id;
 RETURN true;
 END IF;
 IF u.state<>'PENDING_GRANT' THEN RETURN false; END IF;
 -- Current billing and exact credential/expiry recheck after the remote API.
 active:=g.enabled AND EXISTS(SELECT 1 FROM public.dns_mtproxy_bonus_credentials b JOIN public.entitlements e ON e.id=b.entitlement_id
 JOIN public.orders o ON o.id=e.source_order_id AND o.account_id=e.account_id
 WHERE b.entitlement_id=u.entitlement_id AND b.state='ACTIVE' AND b.telemt_username=u.username AND b.tls_domain=g.tls_domain
 AND b.updated_at=u.source_updated_at AND e.expires_at=u.source_expiry AND e.product='smart_dns'
 AND e.state='ACTIVE' AND e.starts_at<=now_at AND e.expires_at>now_at AND o.state='PAID');
 UPDATE public.vpn_telemt_replacement_users SET state=CASE WHEN active THEN 'ACTIVE' ELSE 'PENDING_REVOKE' END,
 claim_id=NULL,claim_until=NULL,verified_at=CASE WHEN active THEN now_at END WHERE node_id=p_node AND entitlement_id=u.entitlement_id;
 RETURN active;
END $$;
REVOKE ALL ON FUNCTION public.replacement_telemt_claim(text,text),public.replacement_telemt_ack(text,text,uuid,boolean) FROM PUBLIC;
DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='mnebyvpn_replacement_telemt') THEN
 GRANT EXECUTE ON FUNCTION public.replacement_telemt_claim(text,text),public.replacement_telemt_ack(text,text,uuid,boolean) TO mnebyvpn_replacement_telemt;
END IF; END $$;
COMMIT;
