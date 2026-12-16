-- Pair two independently authenticated existing accounts without moving billing.
BEGIN;

CREATE TABLE public.mnebyvpn_account_pairs (
  email_account_id uuid PRIMARY KEY REFERENCES public.accounts(id) ON DELETE RESTRICT,
  telegram_account_id uuid NOT NULL UNIQUE REFERENCES public.accounts(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (email_account_id <> telegram_account_id)
);
REVOKE ALL ON public.mnebyvpn_account_pairs FROM PUBLIC;

CREATE FUNCTION public.mnebyvpn_account_canonical_id(p_account uuid)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT COALESCE((SELECT p.email_account_id FROM public.mnebyvpn_account_pairs p
                    WHERE p.telegram_account_id = a.id),a.id)
    FROM public.accounts a WHERE a.id=p_account;
$$;

CREATE FUNCTION public.mnebyvpn_account_member_ids(p_account uuid)
RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT a.id FROM public.accounts a WHERE a.id=p_account
  UNION ALL
  SELECT CASE WHEN p.email_account_id=p_account THEN p.telegram_account_id
              ELSE p.email_account_id END
    FROM public.mnebyvpn_account_pairs p
   WHERE p.email_account_id=p_account OR p.telegram_account_id=p_account;
$$;

CREATE FUNCTION public.mnebyvpn_account_telegram_id(p_account uuid)
RETURNS bigint LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT a.telegram_user_id FROM public.mnebyvpn_account_member_ids(p_account) AS m(id)
    JOIN public.accounts a ON a.id=m.id
   WHERE a.telegram_user_id IS NOT NULL;
$$;

-- Only the trusted application flow may call this, after verifying both
-- identities and final consent. Never expose it as a client-invocable RPC.
CREATE FUNCTION public.mnebyvpn_merge_accounts(p_email_account uuid,p_telegram_account uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  email_row public.accounts%ROWTYPE;
  tg_row public.accounts%ROWTYPE;
BEGIN
  IF p_email_account IS NULL OR p_telegram_account IS NULL THEN RETURN NULL; END IF;
  -- Same ordering for every caller; direct identity updates take the same row locks.
  PERFORM a.id FROM public.accounts a
  WHERE a.id IN (p_email_account,p_telegram_account)
  ORDER BY a.id FOR UPDATE;
  SELECT * INTO email_row FROM public.accounts WHERE id=p_email_account;
  SELECT * INTO tg_row FROM public.accounts WHERE id=p_telegram_account;
  IF email_row.email_address IS NULL OR tg_row.telegram_user_id IS NULL
      OR tg_row.telegram_user_id <= 0
      OR EXISTS(SELECT 1 FROM public.web_review_login r WHERE
        r.account_id IN (p_email_account,p_telegram_account) OR r.email=email_row.email_address)
  THEN RETURN NULL; END IF;
  IF p_email_account=p_telegram_account THEN RETURN p_email_account; END IF;
  IF EXISTS(SELECT 1 FROM public.mnebyvpn_account_pairs p
    WHERE p.email_account_id=p_email_account AND p.telegram_account_id=p_telegram_account)
  THEN RETURN p_email_account; END IF;
  IF email_row.telegram_user_id IS NOT NULL OR tg_row.email_address IS NOT NULL
      OR EXISTS(SELECT 1 FROM public.mnebyvpn_account_pairs p
        WHERE p.email_account_id IN (p_email_account,p_telegram_account)
           OR p.telegram_account_id IN (p_email_account,p_telegram_account))
  THEN RETURN NULL; END IF;

  INSERT INTO public.mnebyvpn_account_pairs(email_account_id,telegram_account_id)
  VALUES (p_email_account,p_telegram_account);
  RETURN p_email_account;
END;
$$;

-- Prevent legacy link paths from adding a second email or Telegram identity
-- after a pair was made. Recovery must use a separate verified workflow.
CREATE FUNCTION public.mnebyvpn_keep_paired_account_identities()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF (NEW.email_address IS DISTINCT FROM OLD.email_address OR
      NEW.telegram_user_id IS DISTINCT FROM OLD.telegram_user_id)
      AND EXISTS(SELECT 1 FROM public.mnebyvpn_account_pairs p
        WHERE p.email_account_id=OLD.id OR p.telegram_account_id=OLD.id)
  THEN RAISE EXCEPTION 'Cannot change a paired account identity' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER mnebyvpn_keep_paired_account_identities
 BEFORE UPDATE OF email_address,telegram_user_id ON public.accounts
 FOR EACH ROW EXECUTE FUNCTION public.mnebyvpn_keep_paired_account_identities();

REVOKE ALL ON FUNCTION public.mnebyvpn_account_canonical_id(uuid),
 public.mnebyvpn_account_member_ids(uuid),public.mnebyvpn_account_telegram_id(uuid),
 public.mnebyvpn_merge_accounts(uuid,uuid),public.mnebyvpn_keep_paired_account_identities()
 FROM PUBLIC;

DO $permissions$
DECLARE r text;
BEGIN
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN
    ('mnebyvpn_site_auth','mnebyvpn_stage','mnebyvpn_site_pay','mnebyvpn_sub_ro','mnebyvpn_bot')
  LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.mnebyvpn_account_canonical_id(uuid),
    public.mnebyvpn_account_member_ids(uuid), public.mnebyvpn_account_telegram_id(uuid) TO %I',r);
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='mnebyvpn_site_auth') THEN
    GRANT EXECUTE ON FUNCTION public.mnebyvpn_merge_accounts(uuid,uuid) TO mnebyvpn_site_auth;
  END IF;
END;
$permissions$;

COMMIT;
