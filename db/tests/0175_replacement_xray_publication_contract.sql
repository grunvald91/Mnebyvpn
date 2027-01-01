BEGIN;
DO $test$
DECLARE a uuid:=gen_random_uuid();o uuid:=gen_random_uuid();e uuid:=gen_random_uuid(); nid text:='rebuild-fi-fixture173'; proof text:=repeat('a',64); snap jsonb; receipt jsonb; member jsonb; until_at timestamptz; until_text text; digest text:=repeat('d',64); credential text:=repeat('c',64); token text:=repeat('7',64); publication text:=repeat('f',64);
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

 INSERT INTO vpn_subscription_links(token_sha256,entitlement_id) VALUES(token,e);
 INSERT INTO vpn_xray_replacement_publication_reviews(node_id,release_sha256,publication_sha256,external_proof_sha256) VALUES(nid,proof,publication,repeat('e',64));
 until_at:=date_trunc('milliseconds',clock_timestamp()+interval '90 seconds');
 until_text:=to_char(until_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
 receipt:=jsonb_build_object('nodeId',nid,'kind','xray','privateReleaseSha256',proof,'snapshotSha256',digest,'revision',1);
 member:=jsonb_build_object('nodeId',nid,'privateReleaseSha256',proof,'snapshotSha256',digest,'revision',1,'validUntil',until_text,
 'credentialSha256',credential,'entitlementId',e::text,'billingRevision',1,'expiresAt',to_char((SELECT expires_at FROM entitlements WHERE id=e) AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
 IF NOT replacement_xray_record_applied_snapshot(nid,proof,1,digest,until_at,receipt,jsonb_build_array(member)) THEN RAISE EXCEPTION 'Xray receipt not recorded'; END IF;
 IF replacement_xray_subscription_material(nid,e,token,publication,credential) IS NOT NULL THEN RAISE EXCEPTION 'Disabled publication exposed Xray'; END IF;
 UPDATE vpn_xray_replacement_publication_reviews SET enabled=true,approved_at=clock_timestamp() WHERE node_id=nid;
 IF replacement_xray_subscription_material(nid,e,token,publication,credential) IS NULL THEN RAISE EXCEPTION 'Applied reviewed member missing'; END IF;
 IF replacement_xray_subscription_material(nid,e,repeat('8',64),publication,credential) IS NOT NULL THEN RAISE EXCEPTION 'Wrong bearer exposed Xray'; END IF;
 IF replacement_xray_record_applied_snapshot(nid,proof,1,digest,until_at,receipt,jsonb_build_array(member)) THEN RAISE EXCEPTION 'Replay accepted'; END IF;
 UPDATE entitlements SET expires_at=clock_timestamp()-interval '1 second' WHERE id=e;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(replacement_xray_snapshot_next(nid,proof)->'grants') g WHERE g->>'entitlementId'=e::text)
 THEN RAISE EXCEPTION 'Expired entitlement leaked to Xray'; END IF;
 IF replacement_xray_subscription_material(nid,e,token,publication,credential) IS NOT NULL THEN RAISE EXCEPTION 'Expired bearer still exposed Xray'; END IF;
END $test$;
ROLLBACK;
