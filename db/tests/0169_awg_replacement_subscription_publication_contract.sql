-- Disposable publication contract: same isolated fixture plus existing bearer checks.
BEGIN;
DO $fixture$
DECLARE
  aid uuid:='aaaa1680-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  oid uuid:='bbbb1680-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  eid uuid:='cccc1680-cccc-4ccc-8ccc-cccccccccccc';
  nid text:='rebuild-fi-fixture168';
  bad inet; blocked boolean;
BEGIN
  IF EXISTS(SELECT 1 FROM public.vpn_awg_replacement_releases) OR
     EXISTS(SELECT 1 FROM public.vpn_awg_replacement_allocations) OR
     EXISTS(SELECT 1 FROM public.vpn_awg_replacement_outbox)
  THEN RAISE EXCEPTION 'Migration pre-populated production state'; END IF;
  INSERT INTO accounts(id) VALUES(aid);
  INSERT INTO orders(id,account_id,product,provider,amount_minor,currency,state)
    VALUES(oid,aid,'vpn','telegram_stars',100,'XTR','PAID');
  INSERT INTO order_terms(order_id,plan_id,plan_title,duration_seconds,expires_at,device_limit)
    VALUES(oid,'vpn_30d_1device','Fixture',2592000,clock_timestamp()+interval '30 days',1);
  INSERT INTO entitlements(id,account_id,source_order_id,product,state,revision,starts_at,expires_at)
    VALUES(eid,aid,oid,'vpn','ACTIVE',1,clock_timestamp()-interval '1 minute',clock_timestamp()+interval '1 day');
  INSERT INTO vpn_node_enrollment_inventory(node_id,endpoint_host,identity_public_spki)
    VALUES(nid,nid||'.mnebyvpn.site',repeat('G',59));
  UPDATE vpn_node_enrollment_inventory SET status='approved',approved_at=clock_timestamp() WHERE node_id=nid;
  INSERT INTO vpn_node_enrollment_challenges(challenge_id,node_id,nonce_sha256,issued_at,expires_at,consumed_at)
    VALUES(gen_random_uuid(),nid,repeat('e',64),clock_timestamp()-interval '1 second',clock_timestamp()+interval '2 minutes',clock_timestamp());
  UPDATE vpn_node_enrollment_inventory SET status='enrolled',enrolled_at=clock_timestamp() WHERE node_id=nid;
  INSERT INTO vpn_awg_node_pools(node_id,endpoint_host,server_public_key,listen_port,subnet_cidr,state,external_e2e_proof_sha256,verified_at)
    VALUES(nid,nid||'.mnebyvpn.site',repeat('A',43)||'=',51821,'10.73.168.0/24','verified',repeat('a',64),clock_timestamp());
  INSERT INTO vpn_awg_replacement_releases(node_id,release_revision,release_sha256,runtime_approval_sha256,
    external_e2e_proof_sha256,production_ssh_sha256,state,approved_at)
    VALUES(nid,1,repeat('b',64),repeat('c',64),repeat('a',64),repeat('d',64),'approved',clock_timestamp());
  IF NOT EXISTS(SELECT 1 FROM awg_replacement_lock_release(nid)
    WHERE state='verified' AND release_state='approved' AND release_proof_sha256=external_e2e_proof_sha256 AND listen_port=51821)
    OR EXISTS(SELECT 1 FROM awg_replacement_lock_release('fi-test-01'))
    OR NOT EXISTS(SELECT 1 FROM awg_replacement_lock_entitlement(eid) WHERE state='ACTIVE')
  THEN RAISE EXCEPTION 'Exact release/entitlement lock failed'; END IF;
  FOREACH bad IN ARRAY ARRAY[inet '10.73.168.0',inet '10.73.168.1',inet '10.73.168.253',inet '10.73.168.255',inet '10.73.91.2'] LOOP
    blocked:=false;
    BEGIN
      INSERT INTO vpn_awg_replacement_allocations(node_id,entitlement_id,peer_public_key,client_ipv4,revision,expires_at,state,last_signed_at,last_command_sha256)
        VALUES(nid,eid,repeat('B',43)||'=',bad,1,clock_timestamp()+interval '1 hour','staged',clock_timestamp(),repeat('f',64));
    EXCEPTION WHEN raise_exception THEN blocked:=true;
    END;
    IF NOT blocked THEN RAISE EXCEPTION 'Reserved/foreign replacement address accepted: %',bad; END IF;
  END LOOP;
  INSERT INTO vpn_awg_replacement_allocations(node_id,entitlement_id,peer_public_key,client_ipv4,revision,expires_at,state,last_signed_at,last_command_sha256)
    VALUES(nid,eid,repeat('B',43)||'=',inet '10.73.168.7',1,clock_timestamp()+interval '1 hour','staged',clock_timestamp(),repeat('f',64));
  blocked:=false;
  BEGIN
    UPDATE vpn_awg_replacement_allocations SET client_ipv4='10.73.168.8' WHERE node_id=nid AND entitlement_id=eid;
  EXCEPTION WHEN raise_exception THEN blocked:=true;
  END;
  IF NOT blocked THEN RAISE EXCEPTION 'Replacement binding rotated'; END IF;
  INSERT INTO vpn_awg_replacement_outbox(node_id,entitlement_id,revision,release_revision,release_sha256,billing_revision,op,signed_command,
    command_sha256,issued_at,expires_delivery_at)
    VALUES(nid,eid,1,1,repeat('b',64),1,'grant','{}'::jsonb,repeat('f',64),now(),now()+interval '40 seconds');
  INSERT INTO provisioning_state(entitlement_id,adapter,applied_revision,last_observed_at)
    VALUES(eid,'vpn',1,clock_timestamp());
  INSERT INTO vpn_subscription_links(token_sha256,entitlement_id) VALUES(repeat('1',64),eid);
  UPDATE vpn_awg_replacement_allocations SET state='applied',applied_at=now() WHERE node_id=nid AND entitlement_id=eid;
  UPDATE vpn_awg_replacement_outbox SET state='applied',applied_at=now(),node_receipt_sha256=repeat('9',64)
    WHERE node_id=nid AND entitlement_id=eid;
  INSERT INTO vpn_awg_replacement_publication_reviews(node_id,publication_revision,publication_sha256,
    release_sha256,external_client_proof_sha256,header_sha256)
    VALUES(nid,1,repeat('2',64),repeat('b',64),repeat('3',64),repeat('4',64));
  IF EXISTS(SELECT 1 FROM awg_replacement_subscription_material(nid,eid,repeat('1',64),repeat('B',43)||'=',1,
      (SELECT expires_at FROM entitlements WHERE id=eid))) THEN RAISE EXCEPTION 'Disabled publication leaked material'; END IF;
  UPDATE vpn_awg_replacement_publication_reviews SET enabled=true,approved_at=clock_timestamp() WHERE node_id=nid;
  IF NOT EXISTS(SELECT 1 FROM awg_replacement_subscription_material(nid,eid,repeat('1',64),repeat('B',43)||'=',1,
      (SELECT expires_at FROM entitlements WHERE id=eid))) THEN RAISE EXCEPTION 'Verified existing bearer denied'; END IF;
  IF EXISTS(SELECT 1 FROM awg_replacement_subscription_material(nid,eid,repeat('5',64),repeat('B',43)||'=',1,
      (SELECT expires_at FROM entitlements WHERE id=eid))) OR
    EXISTS(SELECT 1 FROM awg_replacement_subscription_material(nid,eid,repeat('1',64),repeat('B',43)||'=',2,
      (SELECT expires_at FROM entitlements WHERE id=eid))) THEN RAISE EXCEPTION 'Wrong bearer/revision accepted'; END IF;
  UPDATE vpn_awg_replacement_publication_reviews SET external_client_proof_sha256=repeat('a',64) WHERE node_id=nid;
  IF EXISTS(SELECT 1 FROM awg_replacement_subscription_material(nid,eid,repeat('1',64),repeat('B',43)||'=',1,
      (SELECT expires_at FROM entitlements WHERE id=eid))) THEN RAISE EXCEPTION 'Reused release-only proof accepted'; END IF;
END $fixture$;
DO $acl$
BEGIN
  IF EXISTS(SELECT 1 FROM pg_class c,LATERAL aclexplode(COALESCE(c.relacl,'{}'::aclitem[])) a
    WHERE c.oid IN ('vpn_awg_replacement_releases'::regclass,'vpn_awg_replacement_allocations'::regclass,'vpn_awg_replacement_outbox'::regclass)
      AND a.grantee=0) THEN RAISE EXCEPTION 'Replacement tables exposed to PUBLIC'; END IF;
  IF EXISTS(SELECT 1 FROM pg_proc p,LATERAL aclexplode(COALESCE(p.proacl,'{}'::aclitem[])) a
    WHERE p.oid IN ('awg_replacement_lock_release(text)'::regprocedure,'awg_replacement_lock_entitlement(uuid)'::regprocedure,'awg_replacement_subscription_material(text,uuid,text,text,bigint,timestamptz)'::regprocedure)
      AND a.grantee=0) THEN RAISE EXCEPTION 'Replacement lock functions exposed to PUBLIC'; END IF;
END $acl$;
ROLLBACK;
