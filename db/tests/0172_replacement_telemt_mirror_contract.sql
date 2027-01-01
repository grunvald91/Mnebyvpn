BEGIN;
DO $test$
DECLARE a uuid:=gen_random_uuid();o uuid:=gen_random_uuid();e uuid:=gen_random_uuid();
 nid text:='rebuild-de-fixture172'; domain text:='example.org'; box text:=repeat('z',84); uname text;
 c jsonb; stale uuid; current_claim uuid; proof text:=repeat('a',64);
BEGIN
 INSERT INTO accounts(id) VALUES(a);
 INSERT INTO orders(id,account_id,product,provider,amount_minor,currency,state) VALUES(o,a,'smart_dns','telegram_stars',100,'XTR','PAID');
 INSERT INTO entitlements(id,account_id,source_order_id,product,state,revision,starts_at,expires_at,quota_limit_bytes)
 VALUES(e,a,o,'smart_dns','ACTIVE',1,clock_timestamp()-interval '1 minute',clock_timestamp()+interval '1 day',1073741824);
 uname:='dns_'||substr(encode(sha256(convert_to('mnebyvpn:mtproxy:entitlement:v1:'||e::text,'UTF8')),'hex'),1,24);
 INSERT INTO dns_mtproxy_bonus_credentials(entitlement_id,telemt_username,secret_box,tls_domain,state,verified_at)
 VALUES(e,uname,box,domain,'ACTIVE',clock_timestamp());
 INSERT INTO vpn_node_enrollment_inventory(node_id,endpoint_host,identity_public_spki) VALUES(nid,nid||'.mnebyvpn.site',repeat('J',59));
 UPDATE vpn_node_enrollment_inventory SET status='approved',approved_at=clock_timestamp() WHERE node_id=nid;
 INSERT INTO vpn_node_enrollment_challenges(challenge_id,node_id,nonce_sha256,issued_at,expires_at,consumed_at)
 VALUES(gen_random_uuid(),nid,repeat('c',64),clock_timestamp()-interval '1 second',clock_timestamp()+interval '2 minutes',clock_timestamp());
 UPDATE vpn_node_enrollment_inventory SET status='enrolled',enrolled_at=clock_timestamp() WHERE node_id=nid;
 INSERT INTO vpn_telemt_replacement_nodes(node_id,private_release_sha256,tls_domain) VALUES(nid,proof,domain);
 IF replacement_telemt_claim(nid,proof) IS NOT NULL THEN RAISE EXCEPTION 'Disabled private gate emitted credentials'; END IF;
 UPDATE vpn_telemt_replacement_nodes SET enabled=true,approved_at=clock_timestamp() WHERE node_id=nid;
 c:=replacement_telemt_claim(nid,proof);
 IF c->>'op'<>'grant' OR c->>'username'<>uname OR c->>'secretBox'<>box THEN RAISE EXCEPTION 'Exact legacy credential mirror missing'; END IF;
 current_claim:=(c->>'claimId')::uuid;
 IF replacement_telemt_claim(nid,proof) IS NOT NULL THEN RAISE EXCEPTION 'Claim leased twice'; END IF;
 IF NOT replacement_telemt_ack(nid,proof,current_claim,true) THEN RAISE EXCEPTION 'Verified ACK refused'; END IF;
 UPDATE vpn_telemt_replacement_users SET verified_at=clock_timestamp()-interval '6 minutes' WHERE node_id=nid AND entitlement_id=e;
 c:=replacement_telemt_claim(nid,proof);stale:=(c->>'claimId')::uuid;
 UPDATE entitlements SET expires_at=clock_timestamp()-interval '1 second' WHERE id=e;
 IF replacement_telemt_ack(nid,proof,stale,true) THEN RAISE EXCEPTION 'Expired entitlement mirror acknowledged'; END IF;
 c:=replacement_telemt_claim(nid,proof);
 IF c->>'op'<>'revoke' OR c->>'secretBox' IS NOT NULL THEN RAISE EXCEPTION 'Revocation absent or plaintext credential leaked'; END IF;
 IF NOT replacement_telemt_ack(nid,proof,(c->>'claimId')::uuid,true) THEN RAISE EXCEPTION 'Revoke ACK refused'; END IF;
 IF (SELECT state FROM dns_mtproxy_bonus_credentials WHERE entitlement_id=e)<>'ACTIVE' OR (SELECT secret_box FROM dns_mtproxy_bonus_credentials WHERE entitlement_id=e)<>box
 THEN RAISE EXCEPTION 'Canonical credential mutated'; END IF;
 IF replacement_telemt_claim(nid,proof) IS NOT NULL THEN RAISE EXCEPTION 'Revocation repeated unexpectedly'; END IF;
END $test$;
ROLLBACK;
