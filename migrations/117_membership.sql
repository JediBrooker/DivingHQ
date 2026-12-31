-- Separate personal access from membership. This internal account has no
-- country, administrators or member directory. Independent users only hold
-- personal roles in it, never in a federation still deciding their request.
BEGIN;
ALTER TABLE public.organisations
  ADD COLUMN IF NOT EXISTS auto_approve_registrations boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS auto_approve_transfers boolean NOT NULL DEFAULT true;
ALTER TABLE public.clubs ADD COLUMN IF NOT EXISTS auto_approve_members boolean NOT NULL DEFAULT true;

INSERT INTO public.organisations (id, name, slug, status, claim_state)
VALUES ('00000000-0000-4000-8000-000000000116', 'Independent', 'independent-members', 'active', 'unclaimed')
ON CONFLICT (id) DO NOTHING;

-- The historic three-party handshake is changing. Never turn an old
-- application into a transfer with new consequences without fresh consent.
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM information_schema.columns WHERE table_schema='public'
      AND table_name='club_change_requests' AND column_name='initial_registration') THEN
    ALTER TABLE public.club_change_requests ADD COLUMN initial_registration boolean NOT NULL DEFAULT false;
    UPDATE public.club_change_requests SET diver_confirmed_at = NULL
      WHERE status = 'pending' AND kind = 'org_transfer';
  END IF;
END $$;

INSERT INTO public.schema_meta (id, version, applied_at) VALUES (1, 117, now())
ON CONFLICT (id) DO UPDATE SET version = EXCLUDED.version, applied_at = EXCLUDED.applied_at;
COMMIT;
