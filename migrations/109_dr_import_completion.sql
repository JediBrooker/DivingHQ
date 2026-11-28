-- A partial DiveRecorder import must be eligible for the next sync.
-- Legacy rows already containing events keep their existing imported status.

BEGIN;

ALTER TABLE public.dr_meets ADD COLUMN IF NOT EXISTS import_complete boolean NOT NULL DEFAULT true;

UPDATE public.dr_meets m
   SET import_complete = false
 WHERE import_complete
   AND NOT EXISTS (SELECT 1 FROM public.dr_events e WHERE e.dr_meet_id = m.id);

INSERT INTO public.schema_meta (id, version, applied_at) VALUES (1, 109, now())
ON CONFLICT (id) DO UPDATE SET version = EXCLUDED.version, applied_at = EXCLUDED.applied_at;

COMMIT;
