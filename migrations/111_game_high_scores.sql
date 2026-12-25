BEGIN;

-- Arcade tags are public, independent of DivingHQ users and meet records.
CREATE TABLE IF NOT EXISTS public.game_high_scores (
    event text NOT NULL CHECK (event IN ('w3','w10','m3','m10')),
    initials text NOT NULL CHECK (initials COLLATE "C" ~ '^[A-Z]{3}$'),
    total integer NOT NULL CHECK (total BETWEEN 0 AND 70200),
    PRIMARY KEY (event, initials)
);
CREATE INDEX IF NOT EXISTS game_high_scores_top ON public.game_high_scores (event, total DESC, initials);

INSERT INTO public.schema_meta (id, version, applied_at) VALUES (1, 111, now())
ON CONFLICT (id) DO UPDATE SET version = EXCLUDED.version, applied_at = EXCLUDED.applied_at;

COMMIT;
