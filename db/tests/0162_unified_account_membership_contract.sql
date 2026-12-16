BEGIN;
DO $$
DECLARE
 e uuid := '8c1800bf-f251-4803-b321-63b2e602f001';
 t uuid := '8c1800bf-f251-4803-b321-63b2e602f002';
 x uuid := '8c1800bf-f251-4803-b321-63b2e602f003';
 z uuid := '8c1800bf-f251-4803-b321-63b2e602f004';
 o1 uuid := '8c1800bf-f251-4803-b321-63b2e602f005';
 o2 uuid := '8c1800bf-f251-4803-b321-63b2e602f006';
 a1 uuid := '8c1800bf-f251-4803-b321-63b2e602f007';
 a2 uuid := '8c1800bf-f251-4803-b321-63b2e602f008';
BEGIN
 INSERT INTO public.accounts(id,email_address,telegram_user_id) VALUES
 (e,'paired-email@example.invalid',NULL),(t,NULL,989398979590),
 (x,'second-email@example.invalid',NULL),(z,NULL,989398979591);
 INSERT INTO public.orders(id,account_id,product,amount_minor,currency,state) VALUES
 (o1,e,'vpn',100,'RUB','PAID'),(o2,t,'vpn',120,'RUB','PAID');
 INSERT INTO public.entitlements(id,account_id,source_order_id,product,state,expires_at) VALUES
 (a1,e,o1,'vpn','ACTIVE',now()+interval '10 days'),
 (a2,t,o2,'vpn','ACTIVE',now()+interval '20 days');
 IF public.mnebyvpn_account_canonical_id(t) IS DISTINCT FROM t
 OR public.mnebyvpn_account_canonical_id(o1) IS NOT NULL THEN
   RAISE EXCEPTION 'standalone account lookup failed'; END IF;
 IF public.mnebyvpn_merge_accounts(t,e) IS NOT NULL
 OR public.mnebyvpn_merge_accounts(z,t) IS NOT NULL THEN
   RAISE EXCEPTION 'incorrect provider role accepted'; END IF;
 IF public.mnebyvpn_merge_accounts(e,t) IS DISTINCT FROM e THEN
   RAISE EXCEPTION 'could not merge verified identities'; END IF;
 IF public.mnebyvpn_merge_accounts(e,t) IS DISTINCT FROM e THEN
   RAISE EXCEPTION 'merge not replayable'; END IF;
 IF public.mnebyvpn_account_canonical_id(t) IS DISTINCT FROM e
 OR public.mnebyvpn_account_canonical_id(e) IS DISTINCT FROM e
 OR public.mnebyvpn_account_telegram_id(e) IS DISTINCT FROM 989398979590::bigint
 OR public.mnebyvpn_account_telegram_id(t) IS DISTINCT FROM 989398979590::bigint
 THEN RAISE EXCEPTION 'paired canonical identity or replay failed'; END IF;
 IF (SELECT count(*) FROM public.mnebyvpn_account_member_ids(t))<>2
 OR (SELECT count(*) FROM public.mnebyvpn_account_member_ids(e))<>2
 OR public.mnebyvpn_merge_accounts(x,t) IS NOT NULL
 OR public.mnebyvpn_merge_accounts(e,z) IS NOT NULL
 THEN RAISE EXCEPTION 'membership conflict accepted'; END IF;
 IF (SELECT count(*) FROM public.entitlements WHERE account_id IN
      (SELECT public.mnebyvpn_account_member_ids(t)))<>2
 OR NOT EXISTS(SELECT 1 FROM public.entitlements
   WHERE id=a2 AND account_id=t AND source_order_id=o2 AND expires_at=now()+interval '20 days')
 OR NOT EXISTS(SELECT 1 FROM public.orders WHERE id=o1 AND account_id=e AND state='PAID')
 THEN RAISE EXCEPTION 'existing paid history was changed'; END IF;
 BEGIN
   UPDATE public.accounts SET telegram_user_id=989398979592 WHERE id=e;
   RAISE EXCEPTION 'paired Telegram identity update accepted';
 EXCEPTION WHEN check_violation THEN NULL;
 END;
 BEGIN
   UPDATE public.accounts SET email_address='takeover@example.invalid' WHERE id=t;
   RAISE EXCEPTION 'paired email identity update accepted';
 EXCEPTION WHEN check_violation THEN NULL;
 END;
END $$;
CREATE ROLE mnebyvpn_pair_ci_untrusted NOLOGIN;
SET LOCAL ROLE mnebyvpn_pair_ci_untrusted;
DO $$
BEGIN
 BEGIN
   PERFORM public.mnebyvpn_merge_accounts(NULL,NULL);
   RAISE EXCEPTION 'public can execute merge';
 EXCEPTION WHEN insufficient_privilege THEN NULL;
 END;
 BEGIN
   PERFORM public.mnebyvpn_account_member_ids(NULL);
   RAISE EXCEPTION 'public can enumerate accounts';
 EXCEPTION WHEN insufficient_privilege THEN NULL;
 END;
END $$;
ROLLBACK;
