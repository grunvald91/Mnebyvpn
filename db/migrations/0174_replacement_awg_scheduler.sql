-- Replacement-only scheduler. Read intentions from current paid/trial
-- entitlement and unrevoked opaque subscription; existing old worker untouched.
BEGIN;
CREATE FUNCTION public.awg_replacement_entitlement_current(p_id uuid,p_at timestamptz)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT EXISTS(SELECT 1 FROM public.entitlements e JOIN public.orders o ON o.id=e.source_order_id AND o.account_id=e.account_id
 WHERE e.id=p_id AND e.product='vpn' AND e.state='ACTIVE' AND e.starts_at<=p_at AND e.expires_at>p_at AND o.product IN ('vpn','bundle')
 AND (o.state='PAID' OR (o.state='TRIAL' AND o.provider='internal_trial' AND o.amount_minor=0 AND EXISTS(
 SELECT 1 FROM public.trial_grants t WHERE t.order_id=o.id AND t.account_id=e.account_id AND t.product=o.product
 AND t.activated_at=e.starts_at AND t.access_expires_at=e.expires_at AND t.access_expires_at=t.activated_at+interval '24 hours' AND t.access_expires_at>p_at))));
$$;
-- Strengthen transactional stage, claim and ACK; status alone was insufficient
-- for refunded or invalid trial source orders.
CREATE OR REPLACE FUNCTION public.awg_replacement_lock_entitlement(p_id uuid)
RETURNS TABLE(id uuid,product text,state text,revision bigint,starts_at timestamptz,expires_at timestamptz)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT e.id,e.product,e.state,e.revision,e.starts_at,e.expires_at
 FROM public.entitlements e JOIN public.orders o ON o.id=e.source_order_id AND o.account_id=e.account_id
 WHERE e.id=p_id AND public.awg_replacement_entitlement_current(e.id,clock_timestamp()) FOR SHARE OF e,o;
$$;
CREATE FUNCTION public.awg_replacement_next_intent(p_node text,p_release text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE g public.vpn_awg_replacement_releases%ROWTYPE; v_now timestamptz; candidate record;
BEGIN
 SELECT r.* INTO g FROM public.vpn_awg_replacement_releases r JOIN public.vpn_node_enrollment_inventory n ON n.node_id=r.node_id
 WHERE r.node_id=p_node AND r.release_sha256=p_release AND n.status='enrolled' AND r.subscriber_publication_enabled=false;
 IF NOT FOUND THEN RAISE EXCEPTION 'Replacement worker release unavailable'; END IF;
 v_now:=clock_timestamp();
 -- Current canceled/refunded/expired/unlinked allocations or an operator
 -- revoked release take precedence over any additional grant.
 SELECT a.entitlement_id,a.revision,a.state INTO candidate FROM public.vpn_awg_replacement_allocations a
 LEFT JOIN public.vpn_awg_replacement_outbox o ON o.node_id=a.node_id AND o.entitlement_id=a.entitlement_id AND o.revision=a.revision
 WHERE a.node_id=p_node AND (a.state<>'revoked' OR a.applied_at IS NULL)
 AND (g.state='revoked' OR NOT public.awg_replacement_entitlement_current(a.entitlement_id,v_now)
 OR NOT EXISTS(SELECT 1 FROM public.vpn_subscription_links l WHERE l.entitlement_id=a.entitlement_id AND l.revoked_at IS NULL))
 AND (a.state<>'revoked' OR NOT COALESCE(o.state IN ('queued','claimed') AND o.expires_delivery_at>v_now,false))
 ORDER BY a.entitlement_id LIMIT 1;
 IF FOUND THEN RETURN jsonb_build_object('op','revoke','entitlementId',candidate.entitlement_id::text,'allocationRevision',candidate.revision,'allocationState',candidate.state,'billingRevision',NULL); END IF;
 IF g.state<>'approved' THEN RETURN NULL; END IF;
 SELECT e.id entitlement_id,e.revision billing_revision,COALESCE(a.revision,0) revision,COALESCE(a.state,'missing') state INTO candidate
 FROM public.entitlements e LEFT JOIN public.vpn_awg_replacement_allocations a ON a.node_id=p_node AND a.entitlement_id=e.id
 LEFT JOIN public.vpn_awg_replacement_outbox o ON o.node_id=a.node_id AND o.entitlement_id=a.entitlement_id AND o.revision=a.revision
 WHERE public.awg_replacement_entitlement_current(e.id,v_now)
 AND EXISTS(SELECT 1 FROM public.vpn_subscription_links l WHERE l.entitlement_id=e.id AND l.revoked_at IS NULL)
 AND (a.entitlement_id IS NULL OR (NOT COALESCE(o.state IN ('queued','claimed') AND o.expires_delivery_at>v_now,false)
 AND (a.state<>'applied' OR o.billing_revision IS DISTINCT FROM e.revision OR
    (a.expires_at<v_now+interval '30 minutes' AND a.expires_at<e.expires_at-interval '1 minute'))))
 ORDER BY a.expires_at NULLS FIRST,e.id LIMIT 1;
 IF NOT FOUND THEN RETURN NULL; END IF;
 RETURN jsonb_build_object('op','grant','entitlementId',candidate.entitlement_id::text,'allocationRevision',candidate.revision,'allocationState',candidate.state,'billingRevision',candidate.billing_revision);
END $$;
REVOKE ALL ON FUNCTION public.awg_replacement_entitlement_current(uuid,timestamptz),public.awg_replacement_next_intent(text,text) FROM PUBLIC;
DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='mnebyvpn_awg_replacement_delivery') THEN
 GRANT EXECUTE ON FUNCTION public.awg_replacement_next_intent(text,text) TO mnebyvpn_awg_replacement_delivery;
END IF; END $$;
COMMIT;
