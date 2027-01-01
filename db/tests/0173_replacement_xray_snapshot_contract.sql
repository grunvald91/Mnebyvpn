BEGIN;
DO $test$
DECLARE a uuid:=gen_random_uuid();o uuid:=gen_random_uuid();e uuid:=gen_random_uuid(); nid text:='rebuild-fi-fixture173'; proof text:=repeat('a',64); snap jsonb;
BEGIN
 INSERT INTO accounts(id) VALUES(a);
 INSERT INTO orders(id,account_id,product,provider,amount_minor,currency,state) VALUES(o,a,'vpn','telegram_stars',100,'XTR','PAID');
 INSERT INTO entitlements(id,account_id,source_order_id,product,state,revision,starts_at,expires_at)
 VALUES(e,a,o,'vpn','ACTIVE',1,clock_timestamp()-interval '1 minute',clock_timestamp()+interval '1 day');
 INSERT INTO vpn_node_enrollment_inventory(node_id,endpoint_host,identity_public_spki) VALUES(nid,nid||'.mnebyvpn.site',repeat('K',59));
 UPDATE vpn_node_enrollment_inventory SET status='approved',approved_at=clock_timestamp() WHERE node_id=nid;
 INSERT INTO vpn_node_enrollment_challenges(challenge_id,node_id,nonce_sha256,issued_at,expires_at,consumed_at)
 VALUES(gen_random_uuid(),nid,repeat('c',64),clock_timestamp()-interval '1 second',clock_timestamp()+interval '2 minutes',clock_timestamp());
 UPDATE vpn_node_enrollment_inventory SET status='enrolled',enrolled_at=clock_timestamp() WHERE node_id=nid;
 INSERT INTO vpn_xray_replacement_nodes(node_id,country_code,private_release_sha256) VALUES(nid,'FI',proof);
 IF jsonb_array_length(replacement_xray_snapshot_next(nid,proof)->'grants')<>0 THEN RAISE EXCEPTION 'Disabled Xray grant publication'; END IF;
 UPDATE vpn_xray_replacement_nodes SET enabled=true,approved_at=clock_timestamp() WHERE node_id=nid;
 snap:=replacement_xray_snapshot_next(nid,proof);
 IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(snap->'grants') g WHERE g->>'entitlementId'=e::text AND g->>'billingRevision'='1' AND NOT g?'credential')
 THEN RAISE EXCEPTION 'Canonical paid Xray source missing'; END IF;
 UPDATE entitlements SET expires_at=clock_timestamp()-interval '1 second' WHERE id=e;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(replacement_xray_snapshot_next(nid,proof)->'grants') g WHERE g->>'entitlementId'=e::text)
 THEN RAISE EXCEPTION 'Expired entitlement leaked to Xray'; END IF;
END $test$;
ROLLBACK;
