BEGIN;

-- Snapshot current operators only once. Do not interrupt an existing
-- meet when the application restarts. The first new login, revocation,
-- or the maximum session lifetime ends the transition.
DO $$
BEGIN
  IF to_regclass('public.mfa_transition') IS NULL THEN
    CREATE TABLE public.mfa_transition (
      user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      token_version integer NOT NULL,
      expires_at timestamptz NOT NULL
    );
    INSERT INTO public.mfa_transition(user_id,token_version,expires_at)
      SELECT u.id,u.token_version,now()+interval '90 days' FROM users u
      WHERE u.deleted_at IS NULL AND u.suspended_at IS NULL AND u.totp_enabled_at IS NULL
        AND (u.is_system_admin
  OR EXISTS (SELECT 1 FROM user_org_roles r WHERE r.user_id=u.id AND r.org_id=u.org_id
               AND r.role IN ('org_admin','meet_manager','referee'))
  OR EXISTS (SELECT 1 FROM club_admins a WHERE a.user_id=u.id AND a.org_id=u.org_id)
  OR EXISTS (SELECT 1 FROM region_admins a WHERE a.user_id=u.id AND a.org_id=u.org_id)
  OR EXISTS (SELECT 1 FROM event_managers a JOIN events e ON e.id=a.event_id
              WHERE a.user_id=u.id AND e.org_id=u.org_id));
  END IF;
END $$;

-- Keep the history of an optional disclosure separate from the sporting
-- result. Never copy names, birth dates, or identity documents into it.
CREATE TABLE IF NOT EXISTS public.result_permissions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  event_id uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  diver_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  actor_id uuid REFERENCES users(id) ON DELETE SET NULL,
  guardian_id uuid REFERENCES guardians(id) ON DELETE SET NULL,
  publish boolean NOT NULL,
  basis text NOT NULL CHECK (basis IN ('guardian','self','withdrawal')),
  notice_version integer NOT NULL DEFAULT 1,
  decided_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  CHECK (NOT publish OR (basis <> 'withdrawal' AND expires_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS result_permissions_latest ON result_permissions(event_id, diver_id, id DESC);
CREATE INDEX IF NOT EXISTS result_permissions_actor ON result_permissions(actor_id);
CREATE INDEX IF NOT EXISTS result_permissions_guardian ON result_permissions(guardian_id);
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS results_hidden boolean NOT NULL DEFAULT false;

-- A withdrawal, expiry or loss of authority never revives a prior grant.
-- Two different clocks matter. Is the subject a child today or were
-- they a child at the meet? Who may give permission today?
CREATE OR REPLACE FUNCTION public.protect_diver(dob date, removed timestamptz, hidden boolean, competed date)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT hidden OR removed IS NOT NULL OR dob IS NULL OR
    dob > LEAST((now() AT TIME ZONE 'UTC')::date, competed) - interval '18 years'
$$;

CREATE TABLE IF NOT EXISTS public.result_recovery (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  tag text NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS result_recovery_tag ON result_recovery(tag);
CREATE TABLE IF NOT EXISTS public.privacy_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subject_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  requester_id uuid REFERENCES users(id) ON DELETE SET NULL,
  kind text NOT NULL CHECK (kind IN ('access','correct','destroy','hide')),
  submitted_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  resolved_by uuid REFERENCES users(id) ON DELETE SET NULL,
  outcome text CHECK (outcome IN ('completed','declined'))
);
CREATE UNIQUE INDEX IF NOT EXISTS privacy_requests_pending ON privacy_requests(subject_id,kind,requester_id)
  WHERE resolved_at IS NULL;
CREATE INDEX IF NOT EXISTS privacy_requests_review ON privacy_requests(submitted_at) WHERE resolved_at IS NULL;

-- If details are corrected, require a new decision rather than applying an
-- old permission to a different name or an age no one has checked yet.
CREATE OR REPLACE FUNCTION public.expire_result_permissions()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE result_permissions SET expires_at = now()
    WHERE (diver_id = NEW.id OR actor_id = NEW.id) AND expires_at > now();
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS expire_result_permissions ON public.users;
CREATE TRIGGER expire_result_permissions AFTER UPDATE OF date_of_birth,full_name,deleted_at,results_hidden ON public.users
FOR EACH ROW WHEN (OLD.date_of_birth IS DISTINCT FROM NEW.date_of_birth OR OLD.full_name IS DISTINCT FROM NEW.full_name
  OR OLD.deleted_at IS DISTINCT FROM NEW.deleted_at OR OLD.results_hidden IS DISTINCT FROM NEW.results_hidden)
EXECUTE FUNCTION public.expire_result_permissions();

INSERT INTO public.schema_meta(id, version, applied_at) VALUES(1,114,now())
ON CONFLICT(id) DO UPDATE SET version=EXCLUDED.version, applied_at=EXCLUDED.applied_at;
COMMIT;
