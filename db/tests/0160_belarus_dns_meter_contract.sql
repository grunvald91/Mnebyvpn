BEGIN;
DO $$
DECLARE
  account uuid:=gen_random_uuid();
  purchase uuid:=gen_random_uuid();
  entitlement uuid:=gen_random_uuid();
  actor bigint:=9016000001;
  secret text:=repeat('a',64);
  label text:='cbyx001235ab';
  fi_label text:='fbyx001235ab';
  fi_digest text;
  req uuid:=gen_random_uuid();
  fi_req uuid:=gen_random_uuid();
  started timestamptz:=clock_timestamp()-interval '1 minute';
BEGIN
  INSERT INTO accounts(id,telegram_user_id) VALUES(account,actor);
  INSERT INTO orders(id,account_id,product,provider,amount_minor,currency,state)
  VALUES(purchase,account,'smart_dns','telegram_stars',10,'XTR','PAID');
  INSERT INTO entitlements(id,account_id,source_order_id,product,state,revision,starts_at,expires_at,dns_query_quota_per_30d)
  VALUES(entitlement,account,purchase,'smart_dns','ACTIVE',1,started,started+interval '1 day',2);
  INSERT INTO website_sessions(token_sha256,account_id,expires_at)
  VALUES(secret,account,started+interval '1 day');
  INSERT INTO personal_dns_credentials(entitlement_id,token_sha256,query_limit_per_30d)
  VALUES(entitlement,encode(sha256(convert_to(label,'UTF8')),'hex'),2);
  UPDATE fi_dns_meter_gate SET enabled=true WHERE singleton;
  IF public.issue_regional_dns_credential(account,entitlement,'FI',fi_label,0)<>'ISSUED'
    THEN RAISE EXCEPTION 'FI issue'; END IF;
  SELECT token_sha256 INTO fi_digest FROM fi_dns_regional_credentials WHERE entitlement_id=entitlement;
  IF NOT public.telegram_belarus_dns_paid(actor) OR NOT public.website_belarus_dns_paid(secret,entitlement)
     OR public.website_belarus_dns_paid(repeat('b',64),entitlement)
    THEN RAISE EXCEPTION 'paid ownership check'; END IF;
  IF public.belarus_de_dns_meter('admit',label)<>'ALLOWED'
     OR public.belarus_de_dns_meter('reserve',label,req)<>'RESERVED'
     OR public.belarus_de_dns_meter('settle','000000000000',req)<>'DENY_UNKNOWN'
     OR public.belarus_de_dns_meter('settle',label,req)<>'SETTLED'
    THEN RAISE EXCEPTION 'DE admission and settlement'; END IF;
  IF public.fi_dns_meter_apply('reserve',fi_req,fi_digest)<>'RESERVED'
     OR public.fi_dns_meter_apply('settle',fi_req)<>'SETTLED'
     OR public.belarus_de_dns_meter('reserve',label,gen_random_uuid())<>'DENY_QUOTA'
    THEN RAISE EXCEPTION 'DE and FI must share quota'; END IF;
  UPDATE orders SET state='TRIAL' WHERE id=purchase;
  IF public.telegram_belarus_dns_paid(actor) OR public.website_belarus_dns_paid(secret,entitlement)
     OR public.belarus_de_dns_meter('admit',label)<>'DENY_INACTIVE'
    THEN RAISE EXCEPTION 'inactive paid access still allowed'; END IF;
END;
$$;
ROLLBACK;
