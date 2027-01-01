BEGIN;
DO $test$
DECLARE a uuid:=gen_random_uuid();o uuid:=gen_random_uuid();e uuid:=gen_random_uuid();nid text:='rebuild-fi-fixture174'; proof text:=repeat('b',64); intent jsonb;
BEGIN
 INSERT INTO accounts(id) VALUES(a);
 INSERT INTO orders(id,account_id,product,provider,amount_minor,currency,state) VALUES(o,a,'vpn','telegram_stars',100,'XTR','PAID');
 INSERT INTO entitlements(id,account_id,source_order_id,product,state,revision,starts_at,expires_at) VALUES(e,a,o,'vpn','ACTIVE',1,clock_timestamp()-interval '1 minute',clock_timestamp()+interval '1 day');
 INSERT INTO vpn_node_enrollment_inventory(node_id,endpoint_host,identity_public_spki) VALUES(nid,nid||'.mnebyvpn.site',repeat('L',59));
 UPDATE vpn_node_enrollment_inventory SET status='approved',approved_at=clock_timestamp() WHERE node_id=nid;
 INSERT INTO vpn_node_enrollment_challenges(challenge_id,node_id,nonce_sha256,issued_at,expires_at,consumed_at)
 VALUES(gen_random_uuid(),nid,repeat('d',64),clock_timestamp()-interval '1 second',clock_timestamp()+interval '2 minutes',clock_timestamp());
 UPDATE vpn_node_enrollment_inventory SET status='enrolled',enrolled_at=clock_timestamp() WHERE node_id=nid;
 INSERT INTO vpn_awg_node_pools(node_id,endpoint_host,server_public_key,listen_port,subnet_cidr,state,external_e2e_proof_sha256,verified_at)
 VALUES(nid,nid||'.mnebyvpn.site',repeat('A',43)||'=',51821,'10.73.174.0/24','verified',repeat('a',64),clock_timestamp());
 INSERT INTO vpn_awg_replacement_releases(node_id,release_revision,release_sha256,runtime_approval_sha256,external_e2e_proof_sha256,production_ssh_sha256,state,approved_at)
 VALUES(nid,1,proof,repeat('c',64),repeat('a',64),repeat('d',64),'approved',clock_timestamp());
 INSERT INTO vpn_subscription_links(token_sha256,entitlement_id) VALUES(repeat('7',64),e);
 intent:=awg_replacement_next_intent(nid,proof);
 IF intent->>'op'<>'grant' OR intent->>'entitlementId'<>e::text OR intent->>'allocationRevision'<>'0' THEN RAISE EXCEPTION 'New eligible intent missing'; END IF;
 INSERT INTO vpn_awg_replacement_allocations(node_id,entitlement_id,peer_public_key,client_ipv4,revision,expires_at,state,last_signed_at,last_command_sha256,applied_at)
 VALUES(nid,e,repeat('B',43)||'=',inet '10.73.174.7',1,clock_timestamp()+interval '1 day','applied',clock_timestamp(),repeat('f',64),clock_timestamp());
 INSERT INTO vpn_awg_replacement_outbox(node_id,entitlement_id,revision,release_revision,release_sha256,billing_revision,op,signed_command,command_sha256,issued_at,expires_delivery_at,state,applied_at,node_receipt_sha256)
 VALUES(nid,e,1,1,proof,1,'grant','{}',repeat('f',64),clock_timestamp(),clock_timestamp()+interval '40 seconds','applied',clock_timestamp(),repeat('9',64));
 IF awg_replacement_next_intent(nid,proof) IS NOT NULL THEN RAISE EXCEPTION 'Current allocation gratuitously restaged'; END IF;
 UPDATE vpn_subscription_links SET revoked_at=clock_timestamp() WHERE entitlement_id=e;
 intent:=awg_replacement_next_intent(nid,proof);
 IF intent->>'op'<>'revoke' OR intent->>'allocationRevision'<>'1' THEN RAISE EXCEPTION 'Revoked bearer not scheduled for removal'; END IF;
 UPDATE entitlements SET expires_at=clock_timestamp()-interval '1 second' WHERE id=e;
 IF EXISTS(SELECT 1 FROM awg_replacement_lock_entitlement(e)) THEN RAISE EXCEPTION 'Expired entitlement lock allowed'; END IF;
END $test$;
ROLLBACK;
