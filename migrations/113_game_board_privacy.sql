BEGIN;

-- One anonymous browser key per event. No account, meet, or replay data.
CREATE TABLE IF NOT EXISTS public.game_board_scores (
    id text PRIMARY KEY,
    event text NOT NULL CHECK (event IN ('w3','w10','m3','m10')),
    owner_hash text NOT NULL,
    label_key text NOT NULL,
    initials text CHECK (initials COLLATE "C" ~ '^[A-Z]{3}$'),
    nickname text CHECK (char_length(nickname) BETWEEN 1 AND 16),
    total integer NOT NULL CHECK (total BETWEEN 0 AND 70200),
    week_start text,
    week_total integer CHECK (week_total BETWEEN 0 AND total),
    month_start text,
    month_total integer CHECK (month_total BETWEEN 0 AND total),
    reported_at text,
    CHECK (num_nonnulls(initials, nickname) = 1),
    UNIQUE (event, owner_hash, label_key)
);
CREATE INDEX IF NOT EXISTS game_board_top ON public.game_board_scores (event, total DESC);
CREATE INDEX IF NOT EXISTS game_board_reports ON public.game_board_scores (reported_at) WHERE reported_at IS NOT NULL;

-- Legacy results have neither a submission time nor an owner credential.
-- Keep their all-time totals without publishing any of the former names.
-- Leave the old table available to the running process during deployment.
WITH legacy AS (
    DELETE FROM public.game_high_scores RETURNING event, initials, total
), anonymised AS (
    SELECT gen_random_uuid()::text AS id, event, initials, total FROM legacy
)
INSERT INTO public.game_board_scores (id, event, owner_hash, label_key, initials, nickname, total)
SELECT id, event, 'legacy', coalesce(lower(initials), 'diver' || left(id, 8)), initials,
       CASE WHEN initials IS NULL THEN 'Diver' || left(id, 8) END, total
FROM anonymised;

INSERT INTO public.schema_meta (id, version, applied_at) VALUES (1, 113, now())
ON CONFLICT (id) DO UPDATE SET version = EXCLUDED.version, applied_at = EXCLUDED.applied_at;

COMMIT;
