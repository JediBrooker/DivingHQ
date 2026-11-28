-- How many times the incremental archive sync has gone back to a meet it
-- could only partly import. After a few tries it leaves the meet alone
-- (lib/diverecorder-import.js, MAX_PARTIAL_IMPORT_ATTEMPTS) so one sheet
-- that's broken at the source doesn't get the whole meet re-read on every
-- scheduled run. Everything starts at 0, so meets that 109 marked
-- incomplete get their full set of tries.

BEGIN;

ALTER TABLE public.dr_meets ADD COLUMN IF NOT EXISTS import_attempts integer NOT NULL DEFAULT 0;

INSERT INTO public.schema_meta (id, version, applied_at) VALUES (1, 110, now())
ON CONFLICT (id) DO UPDATE SET version = EXCLUDED.version, applied_at = EXCLUDED.applied_at;

COMMIT;
