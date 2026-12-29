-- Disposable transaction: no real payments, access, or Telegram messages.
BEGIN;
DO $$
DECLARE
  p text; provider_name text; acc uuid; ord uuid; trial uuid; old_order uuid;
  plan billing_plans%ROWTYPE; idx int:=0;
BEGIN
  UPDATE public.owner_trade_notice_cutover SET since=clock_timestamp()-interval '10 minutes';
  FOREACH p IN ARRAY ARRAY['vpn','smart_dns','bundle'] LOOP
    idx:=idx+1;acc:=gen_random_uuid();ord:=gen_random_uuid();trial:=gen_random_uuid();
    SELECT * INTO plan FROM billing_plans WHERE product=p AND enabled AND rub_minor IS NOT NULL ORDER BY id LIMIT 1;
    IF NOT FOUND THEN RAISE EXCEPTION 'No fixture plan for %',p; END IF;
    provider_name:=(ARRAY['telegram_stars','prodamus','yookassa'])[idx];
    IF idx=3 THEN
      INSERT INTO accounts(id,email_address) VALUES(acc,'owner-trade-web@example.test');
    ELSE
      INSERT INTO accounts(id,telegram_user_id) VALUES(acc,899990000+idx);
    END IF;
    INSERT INTO orders(id,account_id,product,provider,amount_minor,currency)
      VALUES(ord,acc,p,provider_name,100,CASE WHEN idx=1 THEN 'XTR' ELSE 'RUB' END);
    INSERT INTO order_terms(order_id,plan_id,plan_title,duration_seconds,dns_quota_bytes,
      dns_quota_queries_per_30d,device_limit,expires_at)
      VALUES(ord,plan.id,plan.title,plan.duration_seconds,plan.dns_quota_bytes,
      plan.dns_quota_queries_per_30d,plan.device_limit,clock_timestamp()+interval '1 hour');
    INSERT INTO orders(id,account_id,product,provider,amount_minor,currency,state)
      VALUES(trial,acc,p,'internal_trial',0,'XTR','TRIAL');
    INSERT INTO trial_grants(telegram_user_id,account_id,order_id,product)
      VALUES(CASE WHEN idx=3 THEN NULL ELSE 899990000+idx END,acc,trial,p);
    IF idx=3 THEN
      UPDATE orders SET state='PAID' WHERE id=ord;
      INSERT INTO provider_captures(provider,transaction_id,order_id)
        VALUES(provider_name,'owner-trade-test-'||idx,ord);
    END IF;
  END LOOP;
  -- Historic orders must never be replayed after deployment.
  old_order:=gen_random_uuid();
  INSERT INTO orders(id,account_id,product,provider,amount_minor,currency,created_at)
    VALUES(old_order,acc,p,'yookassa',100,'RUB',clock_timestamp()-interval '1 day');
  INSERT INTO order_terms(order_id,plan_id,plan_title,duration_seconds,dns_quota_bytes,
      dns_quota_queries_per_30d,device_limit,expires_at)
    VALUES(old_order,plan.id,plan.title,plan.duration_seconds,plan.dns_quota_bytes,
      plan.dns_quota_queries_per_30d,plan.device_limit,clock_timestamp()+interval '1 hour');
  IF public.discover_owner_trade_notices()<>6 THEN RAISE EXCEPTION 'Expected two orders, one paid, three trials'; END IF;
  IF public.discover_owner_trade_notices()<>0 THEN RAISE EXCEPTION 'Duplicate notices'; END IF;
  IF (SELECT count(*) FROM public.owner_trade_notices WHERE kind='TRIAL')<>3 OR
     (SELECT count(*) FROM public.owner_trade_notices WHERE kind='PAID')<>1 OR
     EXISTS(SELECT 1 FROM public.owner_trade_notices WHERE order_id=old_order)
     THEN RAISE EXCEPTION 'Wrong event coverage'; END IF;
  -- A capture of a previously created order must be discovered independently.
  UPDATE orders SET state='PAID' WHERE id=old_order;
  INSERT INTO provider_captures(provider,transaction_id,order_id)
    VALUES('yookassa','owner-trade-test-late-capture',old_order);
  IF public.discover_owner_trade_notices()<>1 THEN RAISE EXCEPTION 'Missing late paid notice'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.owner_trade_notices WHERE order_id=old_order AND kind='PAID')
     THEN RAISE EXCEPTION 'Late capture not notified'; END IF;
END $$;
ROLLBACK;
