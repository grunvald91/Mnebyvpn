BEGIN;
DO $test$
DECLARE
 a uuid:=gen_random_uuid(); o uuid:=gen_random_uuid(); e uuid:=gen_random_uuid();
 actor bigint:=930170000001; at_time timestamptz:=clock_timestamp()-interval '1 minute';
 ss text:=encode(sha256(convert_to(a::text,'UTF8')),'hex');
 de text:=substr(replace(a::text,'-',''),1,12); fi text:=substr(replace(o::text,'-',''),1,12);
 fd text; dd text; nid text; code text; proof text; snap jsonb; blocked boolean;
 rid uuid:=gen_random_uuid(); other uuid:=gen_random_uuid(); replay text:=repeat('9',64); pin text; fi_pin text; de_pin text; spki text; result text;
BEGIN
 INSERT INTO accounts(id,telegram_user_id) VALUES(a,actor);
 INSERT INTO orders(id,account_id,product,provider,amount_minor,currency,state)
 VALUES(o,a,'smart_dns','internal_trial',0,'XTR','TRIAL');
 INSERT INTO entitlements(id,account_id,source_order_id,product,state,revision,starts_at,expires_at,quota_limit_bytes)
 VALUES(e,a,o,'smart_dns','ACTIVE',1,at_time,at_time+interval '24 hours',1073741824);
 INSERT INTO website_sessions(token_sha256,account_id,expires_at) VALUES(ss,a,clock_timestamp()+interval '1 day');
 dd:=encode(sha256(convert_to(de,'UTF8')),'hex');
 IF website_issue_personal_dns_credential(ss,e,de,dd)<>'ISSUED' THEN RAISE EXCEPTION 'DE fixture issue'; END IF;
 UPDATE fi_dns_meter_gate SET enabled=true WHERE singleton;
 INSERT INTO trial_grants(account_id,order_id,product,telegram_user_id,activated_at,access_expires_at)
 VALUES(a,o,'smart_dns',actor,at_time,at_time+interval '24 hours');
 IF website_issue_regional_dns_credential(ss,e,fi,0)<>'ISSUED' THEN RAISE EXCEPTION 'FI fixture issue'; END IF;
 SELECT token_sha256 INTO fd FROM fi_dns_regional_credentials WHERE entitlement_id=e;
 FOREACH code IN ARRAY ARRAY['FI','DE'] LOOP
   spki:=rtrim(translate(encode(decode('302a300506032b6570032100'||repeat(CASE WHEN code='FI' THEN '01' ELSE '02' END,32),'hex'),'base64'),'+/','-_'),'=');
   pin:=encode(sha256(decode('302a300506032b6570032100'||repeat(CASE WHEN code='FI' THEN '01' ELSE '02' END,32),'hex')),'hex');
   IF code='FI' THEN fi_pin:=pin; ELSE de_pin:=pin; END IF;
   nid:='rebuild-'||lower(code)||'-fixture170';
   proof:=CASE WHEN code='FI' THEN repeat('a',64) ELSE repeat('b',64) END;
   INSERT INTO vpn_node_enrollment_inventory(node_id,endpoint_host,identity_public_spki)
     VALUES(nid,nid||'.mnebyvpn.site',spki);
   UPDATE vpn_node_enrollment_inventory SET status='approved',approved_at=clock_timestamp() WHERE node_id=nid;
   INSERT INTO vpn_node_enrollment_challenges(challenge_id,node_id,nonce_sha256,issued_at,expires_at,consumed_at)
     VALUES(gen_random_uuid(),nid,CASE WHEN code='FI' THEN repeat('c',64) ELSE repeat('d',64) END,
       clock_timestamp()-interval '1 second',clock_timestamp()+interval '2 minutes',clock_timestamp());
   UPDATE vpn_node_enrollment_inventory SET status='enrolled',enrolled_at=clock_timestamp() WHERE node_id=nid;
   INSERT INTO vpn_dns_replacement_snapshot_nodes(node_id,country_code,private_release_sha256) VALUES(nid,code,proof);
   IF replacement_dns_meter_verified_apply(nid,code,proof,'reserve',gen_random_uuid(),CASE WHEN code='FI' THEN fd ELSE dd END,pin,encode(sha256(convert_to(gen_random_uuid()::text,'UTF8')),'hex'),clock_timestamp())<>'DENY_DISABLED' THEN RAISE EXCEPTION 'Disabled meter accepted'; END IF;
   UPDATE vpn_dns_replacement_snapshot_nodes SET enabled=true,approved_at=clock_timestamp() WHERE node_id=nid;
   snap:=replacement_dns_snapshot_next(nid,proof);
   IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(snap->'grants') g WHERE g->>'tokenSha256'=CASE WHEN code='FI' THEN fd ELSE dd END
    AND g->>'state'='ACTIVE_TRIAL') THEN RAISE EXCEPTION 'Exact regional trial digest missing'; END IF;
   blocked:=false;
   BEGIN PERFORM replacement_dns_snapshot_next(nid,repeat('e',64));
   EXCEPTION WHEN raise_exception THEN blocked:=true; END;
   IF NOT blocked THEN RAISE EXCEPTION 'Unreviewed private release accepted'; END IF;
 END LOOP;

 IF replacement_dns_meter_verified_apply('rebuild-fi-fixture170','FI',repeat('a',64),'reserve',rid,fd,fi_pin,replay,clock_timestamp())<>'RESERVED'
 THEN RAISE EXCEPTION 'FI reserve failed'; END IF;
 IF replacement_dns_meter_verified_apply('rebuild-fi-fixture170','FI',repeat('a',64),'reserve',other,fd,fi_pin,replay,clock_timestamp())<>'DENY_REPLAY'
 THEN RAISE EXCEPTION 'Nonce replay accepted'; END IF;
 IF replacement_dns_meter_verified_apply('rebuild-de-fixture170','DE',repeat('b',64),'settle',rid,NULL,de_pin,repeat('7',64),clock_timestamp())<>'DENY_NODE'
 THEN RAISE EXCEPTION 'Wrong node settled'; END IF;
 IF replacement_dns_meter_verified_apply('rebuild-fi-fixture170','FI',repeat('a',64),'settle',rid,NULL,fi_pin,repeat('8',64),clock_timestamp())<>'SETTLED'
 THEN RAISE EXCEPTION 'FI settle failed'; END IF;
 IF replacement_dns_meter_verified_apply('rebuild-de-fixture170','DE',repeat('b',64),'reserve',other,dd,de_pin,repeat('6',64),clock_timestamp())<>'RESERVED'
 THEN RAISE EXCEPTION 'DE reserve failed'; END IF;
 UPDATE personal_dns_credentials SET revoked_at=clock_timestamp() WHERE entitlement_id=e;
 IF replacement_dns_meter_verified_apply('rebuild-de-fixture170','DE',repeat('b',64),'settle',other,NULL,de_pin,repeat('5',64),clock_timestamp())<>'RELEASED'
 THEN RAISE EXCEPTION 'Revoked DE request charged'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.personal_dns_query_windows WHERE entitlement_id=e AND used_queries=1 AND reserved_queries=0)
 THEN RAISE EXCEPTION 'Canonical shared quota mismatch'; END IF;
END $test$;
ROLLBACK;
