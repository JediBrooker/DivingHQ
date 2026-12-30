-- A directory request is a signed-in person's instruction to join a
-- missing destination, or a separate application to administer a club.
BEGIN;
CREATE TABLE IF NOT EXISTS public.directory_requests (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES public.users ON DELETE CASCADE,
    from_org_id uuid NOT NULL REFERENCES public.organisations ON DELETE CASCADE,
    from_club_id uuid REFERENCES public.clubs ON DELETE SET NULL,
    kind text NOT NULL CHECK (kind IN ('club','federation','club_claim')),
    name varchar(255) NOT NULL,
    country_code char(3),
    org_id uuid REFERENCES public.organisations ON DELETE CASCADE,
    region_id uuid REFERENCES public.regions ON DELETE SET NULL,
    club_id uuid REFERENCES public.clubs ON DELETE CASCADE,
    seat_id uuid REFERENCES public.club_admins ON DELETE SET NULL,
    note text,
    status text NOT NULL DEFAULT 'pending'
      CHECK (status IN ('pending','approved','rejected','cancelled','revoked')),
    created_at timestamptz NOT NULL DEFAULT now(),
    decided_at timestamptz,
    decided_by uuid REFERENCES public.users ON DELETE SET NULL,
    CHECK (kind='federation' OR org_id IS NOT NULL),
    CHECK (kind<>'club_claim' OR (club_id IS NOT NULL AND note IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS directory_one_destination ON public.directory_requests(user_id)
    WHERE status='pending' AND kind <> 'club_claim';
CREATE UNIQUE INDEX IF NOT EXISTS directory_one_claim ON public.directory_requests(club_id)
    WHERE status='pending' AND kind='club_claim';
CREATE INDEX IF NOT EXISTS directory_own ON public.directory_requests(user_id, created_at DESC);

-- Resolve the same audience for the inbox, notifications, and the locked
-- decision. A suspension or change of seats immediately changes routing.
CREATE OR REPLACE FUNCTION public.directory_reviewers(org uuid, region uuid, applicant uuid)
RETURNS SETOF uuid LANGUAGE sql STABLE AS $$
    WITH candidates AS (
      SELECT ra.user_id, 1 AS priority FROM public.region_admins ra
        JOIN public.regions rg ON rg.id=ra.region_id AND rg.org_id=org
        JOIN public.users u ON u.id=ra.user_id AND u.org_id=org
       WHERE ra.region_id=region AND ra.org_id=org
      UNION ALL
      SELECT r.user_id, 2 FROM public.user_org_roles r
        JOIN public.users u ON u.id=r.user_id AND u.org_id=org
       WHERE r.org_id=org AND r.role='org_admin'
      UNION ALL
      SELECT id, 3 FROM public.users WHERE is_system_admin
    ), eligible AS (
      SELECT user_id, priority FROM candidates JOIN public.users u ON u.id=user_id
       WHERE u.id<>applicant AND u.suspended_at IS NULL AND u.deleted_at IS NULL
         AND u.email_verified_at IS NOT NULL
    )
    SELECT DISTINCT user_id FROM eligible WHERE priority=(SELECT min(priority) FROM eligible)
$$;
INSERT INTO public.schema_meta (id, version, applied_at) VALUES (1, 118, now())
ON CONFLICT (id) DO UPDATE SET version = EXCLUDED.version, applied_at = EXCLUDED.applied_at;
COMMIT;
