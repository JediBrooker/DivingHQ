BEGIN;

-- Existing completed results retain the publication terms under which they
-- were collected. Re-running this migration must not move the cut-off.
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid='public.events'::regclass
                 AND attname='legacy_result_privacy' AND NOT attisdropped) THEN
    ALTER TABLE public.events ADD COLUMN legacy_result_privacy boolean NOT NULL DEFAULT false;
    UPDATE public.events e SET legacy_result_privacy=true
      WHERE status='Completed' OR EXISTS (SELECT FROM result_permissions p WHERE p.event_id=e.id);
  END IF;
END $$;

-- Keep the choice in force if its maker loses their link or account. Only
-- the maker (while authorised) or the adult diver can reverse it.
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS history_hidden boolean NOT NULL DEFAULT false;
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS history_hidden_by uuid REFERENCES public.users(id) ON DELETE SET NULL;

INSERT INTO public.schema_meta(id, version, applied_at) VALUES(1,115,now())
ON CONFLICT(id) DO UPDATE SET version=EXCLUDED.version, applied_at=EXCLUDED.applied_at;
COMMIT;
