-- Private pairing and checkout intents. No customer data is migrated.
BEGIN;
CREATE TABLE public.mnebyvpn_account_handoffs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  browser_hash text UNIQUE CHECK (browser_hash ~ '^[0-9a-f]{64}$'),
  confirm_hash text UNIQUE CHECK (confirm_hash ~ '^[0-9a-f]{64}$'),
  telegram_id bigint CHECK (telegram_id BETWEEN 1 AND 9007199254740991),
  purpose text NOT NULL CHECK (purpose IN ('link','checkout')),
  plan_id text CHECK (plan_id ~ '^[a-z0-9][a-z0-9_-]{0,63}$'),
  email_account_id uuid REFERENCES public.accounts(id),
  web_session_hash text CHECK (web_session_hash ~ '^[0-9a-f]{64}$'),
  telegram_confirmed_at timestamptz,
  finalized_at timestamptz,
  canonical_id uuid REFERENCES public.accounts(id),
  cancelled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL DEFAULT (clock_timestamp()+interval '15 minutes'),
  CHECK ((purpose='checkout')=(plan_id IS NOT NULL)),
  CHECK (telegram_id IS NOT NULL OR (purpose='link' AND browser_hash IS NOT NULL
    AND confirm_hash IS NOT NULL AND email_account_id IS NOT NULL AND telegram_confirmed_at IS NULL)),
  CHECK ((email_account_id IS NULL)=(web_session_hash IS NULL)),
  CHECK ((finalized_at IS NULL)=(canonical_id IS NULL))
);
CREATE INDEX mnebyvpn_handoffs_expiry ON public.mnebyvpn_account_handoffs(expires_at);
CREATE INDEX mnebyvpn_handoffs_subject ON public.mnebyvpn_account_handoffs(telegram_id,created_at);
REVOKE ALL ON public.mnebyvpn_account_handoffs FROM PUBLIC;

CREATE FUNCTION public.mnebyvpn_begin_tg_handoff(bigint,text,text,text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF $1 IS NULL OR $1 NOT BETWEEN 1 AND 9007199254740991 OR
     $2 IS NULL OR $2 !~ '^[0-9a-f]{64}$' OR $3 IS NULL OR
     $3 NOT IN ('link','checkout') OR
     (($3='checkout') IS DISTINCT FROM ($4 IS NOT NULL)) OR
     ($4 IS NOT NULL AND $4 !~ '^[a-z0-9][a-z0-9_-]{0,63}$') THEN RETURN false; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('mnebyvpn-handoff:'||$1::text,0));
  -- Small, bounded hygiene sweep. Unexpired intents and billing rows are untouched.
  DELETE FROM public.mnebyvpn_account_handoffs WHERE id IN (
    SELECT id FROM public.mnebyvpn_account_handoffs
    WHERE expires_at<clock_timestamp()-interval '2 days' ORDER BY expires_at LIMIT 50
    FOR UPDATE SKIP LOCKED
  );
  IF (SELECT count(*) FROM public.mnebyvpn_account_handoffs
      WHERE telegram_id=$1 AND created_at>clock_timestamp()-interval '15 minutes')>=8
  THEN RETURN false; END IF;
  INSERT INTO public.mnebyvpn_account_handoffs(telegram_id,token_hash,purpose,plan_id)
  VALUES($1,$2,$3,$4);
  RETURN true;
END;
$$;

CREATE FUNCTION public.mnebyvpn_confirm_tg_handoff(bigint,text)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  WITH changed AS (
    UPDATE public.mnebyvpn_account_handoffs
    SET telegram_confirmed_at=clock_timestamp(),telegram_id=COALESCE(telegram_id,$1)
    WHERE $1 BETWEEN 1 AND 9007199254740991 AND (telegram_id=$1 OR telegram_id IS NULL)
      AND confirm_hash=$2 AND email_account_id IS NOT NULL
      AND browser_hash IS NOT NULL AND cancelled_at IS NULL
      AND finalized_at IS NULL AND expires_at>clock_timestamp()
      AND telegram_confirmed_at IS NULL
    RETURNING id
  )
  SELECT EXISTS(SELECT 1 FROM changed)
$$;

CREATE FUNCTION public.mnebyvpn_finalize_handoff(text,text,uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE
  h public.mnebyvpn_account_handoffs%ROWTYPE;
  tg_account uuid;
  canonical uuid;
BEGIN
  SELECT * INTO h FROM public.mnebyvpn_account_handoffs
  WHERE browser_hash=$1 AND web_session_hash=$2 AND email_account_id=$3
    AND telegram_confirmed_at IS NOT NULL AND cancelled_at IS NULL
    AND expires_at>clock_timestamp() FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.website_sessions s
      JOIN public.accounts a ON a.id=s.account_id
      WHERE s.token_sha256=$2 AND s.account_id=$3 AND s.revoked_at IS NULL
        AND s.expires_at>clock_timestamp() AND a.email_address IS NOT NULL
        AND NOT EXISTS(SELECT 1 FROM public.web_review_login r WHERE r.account_id=a.id))
  THEN RETURN NULL; END IF;
  IF h.finalized_at IS NOT NULL THEN RETURN h.canonical_id; END IF;
  -- Verify the email is not linked to a different Telegram identity before inserting.
  IF public.mnebyvpn_account_telegram_id($3) IS DISTINCT FROM NULL AND
     public.mnebyvpn_account_telegram_id($3) IS DISTINCT FROM h.telegram_id
  THEN RETURN NULL; END IF;
  INSERT INTO public.accounts(id,telegram_user_id) VALUES(gen_random_uuid(),h.telegram_id)
    ON CONFLICT(telegram_user_id) DO NOTHING;
  SELECT id INTO tg_account FROM public.accounts WHERE telegram_user_id=h.telegram_id;
  canonical:=public.mnebyvpn_merge_accounts($3,tg_account);
  IF canonical IS NULL THEN RETURN NULL; END IF;
  UPDATE public.mnebyvpn_account_handoffs
    SET finalized_at=clock_timestamp(),canonical_id=canonical
    WHERE id=h.id;
  RETURN canonical;
END;
$$;

-- A previously verified group can resume card checkout without pairing again.
CREATE FUNCTION public.mnebyvpn_resume_linked_handoff(text,text,uuid)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  WITH changed AS (
    UPDATE public.mnebyvpn_account_handoffs h SET
      email_account_id=$3,web_session_hash=$2,telegram_confirmed_at=clock_timestamp(),
      finalized_at=clock_timestamp(),canonical_id=public.mnebyvpn_account_canonical_id($3)
    WHERE h.browser_hash=$1 AND h.purpose='checkout' AND h.email_account_id IS NULL
      AND h.cancelled_at IS NULL AND expires_at>clock_timestamp()
      AND h.telegram_id=public.mnebyvpn_account_telegram_id($3)
      AND EXISTS(SELECT 1 FROM public.website_sessions s
        JOIN public.accounts a ON a.id=public.mnebyvpn_account_canonical_id($3)
        WHERE s.token_sha256=$2 AND s.account_id=$3 AND s.revoked_at IS NULL
          AND s.expires_at>clock_timestamp() AND a.email_address IS NOT NULL
          AND NOT EXISTS(SELECT 1 FROM public.web_review_login r WHERE r.account_id IN (a.id,$3)))
    RETURNING h.id
  )
  SELECT EXISTS(SELECT 1 FROM changed)
$$;

REVOKE ALL ON FUNCTION public.mnebyvpn_begin_tg_handoff(bigint,text,text,text),
  public.mnebyvpn_confirm_tg_handoff(bigint,text),public.mnebyvpn_finalize_handoff(text,text,uuid),
  public.mnebyvpn_resume_linked_handoff(text,text,uuid) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='mnebyvpn_bot') THEN
    GRANT EXECUTE ON FUNCTION public.mnebyvpn_begin_tg_handoff(bigint,text,text,text),
      public.mnebyvpn_confirm_tg_handoff(bigint,text) TO mnebyvpn_bot;
  END IF;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='mnebyvpn_site_auth') THEN
    GRANT SELECT ON public.mnebyvpn_account_handoffs TO mnebyvpn_site_auth;
    GRANT INSERT(token_hash,browser_hash,confirm_hash,telegram_id,purpose,plan_id,email_account_id,
      web_session_hash,telegram_confirmed_at) ON public.mnebyvpn_account_handoffs TO mnebyvpn_site_auth;
    GRANT UPDATE(browser_hash,confirm_hash,email_account_id,web_session_hash,cancelled_at)
      ON public.mnebyvpn_account_handoffs TO mnebyvpn_site_auth;
    GRANT EXECUTE ON FUNCTION public.mnebyvpn_finalize_handoff(text,text,uuid),
      public.mnebyvpn_resume_linked_handoff(text,text,uuid) TO mnebyvpn_site_auth;
  END IF;
END;
$$;
COMMIT;
