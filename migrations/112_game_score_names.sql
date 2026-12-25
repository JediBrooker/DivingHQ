BEGIN;

-- A guest chooses exactly one public label. Existing initials keep their
-- own best score and a name is never looked up from an account.
ALTER TABLE public.game_high_scores
    ADD COLUMN IF NOT EXISTS full_name text,
    DROP CONSTRAINT IF EXISTS game_high_scores_pkey;
ALTER TABLE public.game_high_scores
    ALTER COLUMN initials DROP NOT NULL,
    DROP CONSTRAINT IF EXISTS game_high_scores_label;
ALTER TABLE public.game_high_scores ADD CONSTRAINT game_high_scores_label
    CHECK (num_nonnulls(initials, full_name) = 1 AND char_length(full_name) BETWEEN 1 AND 64);
CREATE UNIQUE INDEX IF NOT EXISTS game_high_scores_tag ON public.game_high_scores (event, initials);
CREATE UNIQUE INDEX IF NOT EXISTS game_high_scores_name ON public.game_high_scores (event, lower(full_name));

INSERT INTO public.schema_meta (id, version, applied_at) VALUES (1, 112, now())
ON CONFLICT (id) DO UPDATE SET version = EXCLUDED.version, applied_at = EXCLUDED.applied_at;

COMMIT;
