-- Disposable contract for two proved identities, replay, and existing custody.
BEGIN;
DO $$
DECLARE
  ea uuid:=gen_random_uuid(); ta uuid:=gen_random_uuid(); stranger uuid:=gen_random_uuid();
  web text:=repeat('1',64); browser text:=repeat('2',64); otp text:=repeat('3',64);
  token text:=repeat('4',64); tg bigint:=873151905123;
  slot uuid; kept uuid; r boolean;
BEGIN
  INSERT INTO public.accounts(id,email_address) VALUES(ea,'handoff-ci@example.invalid'),
    (stranger,'handoff-stranger-ci@example.invalid');
  INSERT INTO public.accounts(id,telegram_user_id) VALUES(ta,tg);
  INSERT INTO public.website_sessions(account_id,token_sha256,expires_at)
    VALUES(ea,web,clock_timestamp()+interval '10 minutes');
  INSERT INTO public.orders(id,account_id,product,amount_minor,currency)
    VALUES(gen_random_uuid(),ta,'vpn',300,'RUB') RETURNING id INTO kept;

  IF NOT public.mnebyvpn_begin_tg_handoff(tg,token,'checkout','vpn_30d')
  THEN RAISE EXCEPTION 'intent not created'; END IF;
  UPDATE public.mnebyvpn_account_handoffs SET browser_hash=browser,confirm_hash=otp,
    email_account_id=ea,web_session_hash=web WHERE token_hash=token RETURNING id INTO slot;
  IF public.mnebyvpn_confirm_tg_handoff(tg+1,otp)
  THEN RAISE EXCEPTION 'different Telegram actor confirmed'; END IF;
  IF public.mnebyvpn_finalize_handoff(browser,web,ea) IS NOT NULL
  THEN RAISE EXCEPTION 'no Telegram proof'; END IF;
  IF NOT public.mnebyvpn_confirm_tg_handoff(tg,otp)
  THEN RAISE EXCEPTION 'correct Telegram confirmation rejected'; END IF;
  IF public.mnebyvpn_confirm_tg_handoff(tg,otp)
  THEN RAISE EXCEPTION 'confirmation replay was not rejected'; END IF;
  IF public.mnebyvpn_finalize_handoff(browser,web,stranger) IS NOT NULL
  THEN RAISE EXCEPTION 'foreign web session finalized'; END IF;
  IF public.mnebyvpn_finalize_handoff(browser,web,ea) IS DISTINCT FROM ea
  THEN RAISE EXCEPTION 'proved identities did not pair'; END IF;
  IF public.mnebyvpn_finalize_handoff(browser,web,ea) IS DISTINCT FROM ea
  THEN RAISE EXCEPTION 'repeat finalize failed to return same canonical account'; END IF;
  IF (SELECT account_id FROM public.orders WHERE id=kept) IS DISTINCT FROM ta
  THEN RAISE EXCEPTION 'original payment ownership changed'; END IF;

  -- A second purchase gets a new immutable intent and existing linked login.
  IF NOT public.mnebyvpn_begin_tg_handoff(tg,repeat('5',64),'checkout','vpn_30d')
  THEN RAISE EXCEPTION 'new intent not created'; END IF;
  UPDATE public.mnebyvpn_account_handoffs SET browser_hash=repeat('6',64) WHERE token_hash=repeat('5',64);
  IF NOT public.mnebyvpn_resume_linked_handoff(repeat('6',64),web,ea)
  THEN RAISE EXCEPTION 'already linked user was asked to pair again'; END IF;
  SELECT count(*)=2 INTO r FROM public.mnebyvpn_account_member_ids(ea);
  IF NOT r THEN RAISE EXCEPTION 'legacy members missing'; END IF;

  -- Expiry can never authorize a checkout, even with both identifiers.
  UPDATE public.mnebyvpn_account_handoffs SET expires_at=clock_timestamp()-interval '1 second'
    WHERE id=slot;
  IF public.mnebyvpn_finalize_handoff(browser,web,ea) IS NOT NULL
  THEN RAISE EXCEPTION 'expired intent was replayable'; END IF;
END;
$$;
ROLLBACK;
