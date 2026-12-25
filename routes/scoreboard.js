const { publicBoard } = require("../lib/result-privacy");
// Scoreboard routes: public endpoints that drive the live
// broadcast layout and the round-by-round leaderboard.
//
// /api/scoreboard/:eventId            standings + history + up next + record marks
// /api/scoreboard/:eventId/leaderboard cumulative rank with movement
//
// Mounted via:
//     app.use(require('./routes/scoreboard')({ pool, scoreboardCache }))
//
// Caching: /api/scoreboard/:eventId is read by every connected
// spectator + judge + control room ~once per score event. The
// underlying query joins seven tables and runs the trim UDF per
// dive, ~150ms in the seeded 50-event dataset. We cache the
// rendered payload per eventId with a short TTL (~5s); the
// socket layer invalidates the bucket the moment a new score
// commits, so the first reader after each score rebuilds and
// every subsequent reader within the next 5s gets the cached
// payload. See lib/scoreboard-cache.js for the strategy.

const express = require("express");
const { publicId } = require("../lib/public-id");
const {
  perDiveSelect, perDivePointsCte, teamStandingsCte, compStandingsCte,
  eventRepCodesCte, PUBLIC_PANEL_SQL,
  ownStageScores, carriedStageScores, standingsPerDiveCte,
} = require("../lib/scoring-sql");
const { eventRecordMarks } = require("../lib/records");
const { PUBLIC_CLUB_JOIN } = require("../lib/club-approvals");
const { ensureEventVisible } = require("../lib/event-visibility");
const { uuidParams } = require("../lib/uuid-params");

module.exports = function createScoreboardRouter({
  pool,
  scoreboardCache,
  metrics,
  optionalAuth,
}) {
  const router = express.Router();
  // Malformed path ids fall through to a 404 (lib/uuid-params).
  uuidParams(router, "eventId");
  const maybeAuth = optionalAuth || ((req, _res, next) => next());

  // Live and Completed events are public, earlier ones only to the host
  // or a participating org (lib/event-visibility, shared with the
  // exports and the judge ranking analysis).
  const ensureScoreboardVisible = (req, res, eventId) => ensureEventVisible(pool, req, res, eventId);

  // A miss goes through getOrBuild so a burst of viewers refetching on
  // the same socket event shares one rebuild. ?cache=skip is someone
  // asking for a fresh read, so it builds on its own and still refreshes
  // the cache, same as it always has.
  async function rebuild(eventId, kind, skip, build) {
    if (!scoreboardCache) return build();
    if (!skip) return scoreboardCache.getOrBuild(eventId, kind, build);
    // Taken before the reads, so a score or record that lands while
    // they're in flight stops this payload being cached (see
    // lib/scoreboard-cache.js).
    const gen = scoreboardCache.generation(eventId);
    const payload = await build();
    if (kind) scoreboardCache.setDerived(eventId, kind, payload, gen);
    else scoreboardCache.set(eventId, payload, gen);
    return payload;
  }

  // The main scoreboard payload. Only takes the event id, never req:
  // one build can end up answering several requests at once.
  async function buildScoreboard(eventId) {
    const standingsCols = ["s.competitor_id", "cdl.team_id", "s.event_id", "s.round_number"];
    const [st, hi, up, panel, records] = await Promise.all([
      // Standings: per-dive points (trimmed × DD × scaling) summed
      // across all of a competitor's dives in the event.
      //
      // SUPER FINAL CARRY-FORWARD: when this event has a non-NULL
      // events.score_carry_from, the standings include dive points
      // from BOTH stages: the current event AND the parent stage
      // referenced in score_carry_from. This implements the
      // Diving World Cup Super Final §3.1 rule ("Head-to-Head
      // scores carry forward to Semi Final"). standingsScoreScope
      // (lib/scoring-sql) holds the rule, shared with the recap and
      // the exports so a finished stage reads the same: every dive
      // scored in this event (withdrawn divers keep theirs, reserves
      // aside), plus the parent stage's for divers who are in this one.
      //
      // standingsPerDiveCte writes the two stages as two branches of a
      // UNION, not one `own OR carried` filter. With the OR the planner
      // can't push the event id down into the cdl and event_judges
      // joins, so it hashed both tables whole and this query got slower
      // as the archive grew, whatever the event's size.
      pool.query(
        `WITH ${standingsPerDiveCte({ select: standingsCols })},
         /* Team-event branch: aggregate by team. public_id is
            computed in Node from team_id below, we expose team_id
            here so the router can hash it. The spectator-facing
            JSON drops team_id and only emits public_id, so internal
            UUIDs still aren't leaked. country_code is the code the
            team's divers share (migration 095). */
         ${teamStandingsCte()},
         /* Individual / synchro branch: aggregate by competitor.
            partner_id is exposed on the row so the spectator
            scoreboard can render the synchro partner's name as
            a profile link (parallels the lead diver's link). */
         ${compStandingsCte()},
         merged AS (
           SELECT competitor_id, NULL::uuid AS team_id,
                  full_name, country_code, club_name,
                  partner_id, partner_name, partner_country, total
           FROM comp_standings
           UNION ALL
           SELECT NULL::uuid AS competitor_id, team_id,
                  full_name, country_code, club_name,
                  partner_id, partner_name, partner_country, total
           FROM team_standings
         )
         /* World Aquatics Art 4.1.5: equal totals share a place.
            RANK() gives shared-place semantics (two divers on the
            same total both get the same rank; the next rank skips).
            is_tied_on_total flags rows sharing a place so the UI
            can mark the tie. Rows are ordered by total desc then
            name for a stable, rank-neutral display order. */
         SELECT competitor_id, team_id,
                full_name, country_code, club_name,
                partner_id, partner_name, partner_country, total,
                RANK() OVER (ORDER BY total DESC) AS rank,
                COUNT(*) OVER (PARTITION BY total) > 1 AS is_tied_on_total
         FROM merged
         ORDER BY total DESC, full_name ASC`,
        [eventId],
      ),
      // History: each row is a fully-judged dive with its
      // official dive points.
      pool.query(
        // Dive-by-dive scope: d.dd is a grouping column, so it
        // feeds the UDF directly (no MAX() wrapper).
        `${perDiveSelect({
          select: [
            "s.competitor_id", "u.full_name",
            // Representation code (migration 090), see comp_standings.
            "event_rep_code($1, s.competitor_id, o.country_code) AS country_code",
            "cl.name AS club_name",
            "pu.id AS partner_id", "pu.full_name AS partner_name",
            "event_rep_code($1, pu.id, pl.country_code) AS partner_country",
            "t.id AS team_id", "t.name AS team_name",
            "d.dive_code", "d.position", "d.description", "d.dd", "s.round_number",
          ],
          dd:          "d.dd",
          pointsAlias: "total_dive_score",
          selectExtra: [
            "STRING_AGG(s.score::text, ',' ORDER BY ej.judge_number) AS judge_array",
            `/* Parallel array, same ordering as judge_array,
                so consumers can zip score chip i with
                judge_numbers[i] then look up identity from
                the top-level panel array. Robust to panels
                with sparse judge_number sequences. */
             JSON_AGG(ej.judge_number ORDER BY ej.judge_number) AS judge_numbers`,
          ],
          extraJoins: [
            "JOIN users u ON s.competitor_id = u.id",
            "JOIN organisations o ON u.org_id = o.id",
            PUBLIC_CLUB_JOIN,
            "LEFT JOIN users pu ON pu.id = cdl.partner_id",
            "LEFT JOIN organisations pl ON pl.id = pu.org_id",
            "LEFT JOIN teams t ON t.id = cdl.team_id",
          ],
          groupBy: [
            "s.competitor_id", "u.full_name", "o.country_code", "cl.name",
            "pu.id", "pu.full_name", "pl.country_code", "t.id", "t.name",
            "d.dive_code", "d.position", "d.description", "d.dd",
            "s.round_number",
          ],
        })}
         ORDER BY MAX(s.created_at) DESC LIMIT 10`,
        [eventId],
      ),
      // Up Next: every dive list row that hasn't been scored
      // yet, earliest round first. Returns the FULL queue (no
      // LIMIT) so the scoreboard's centre column can render a
      // scrollable "what's coming" list, truncating at the
      // server would force an artificial paging UX on the
      // client. A meet's competitor_dive_lists rarely exceeds
      // 600 rows (50 divers × 12 rounds), so the payload size
      // is bounded.
      //
      // round_order is the canonical 1-based diving order
      // within the round, computed across ALL non-withdrawn
      // rows for that round (not just the remaining ones) so
      // a diver's "diver 3 of 5 in round 2" stays stable as
      // earlier divers complete their dives. Falls back to
      // alphabetical when display_order is unset (matches the
      // historical sort).
      pool.query(
        `WITH ordered AS (
           SELECT cdl.id, cdl.event_id, cdl.competitor_id,
                  cdl.round_number, cdl.display_order, cdl.dive_id,
                  cdl.partner_id, cdl.team_id,
                  ROW_NUMBER() OVER (
                    PARTITION BY cdl.round_number
                    ORDER BY cdl.display_order NULLS LAST,
                             u_inner.full_name,
                             cdl.competitor_id
                  ) AS round_order
           FROM competitor_dive_lists cdl
           JOIN users u_inner ON u_inner.id = cdl.competitor_id
           WHERE cdl.event_id = $1
             AND cdl.withdrawn_at IS NULL
             /* Migration 040: reserves don't appear in the
                upcoming-dives queue. */
             AND cdl.is_reserve = FALSE
         ),
         ${eventRepCodesCte()}
         SELECT ordered.round_number, ordered.round_order::int AS round_order,
                ordered.competitor_id, ordered.partner_id,
                u.full_name,
                rc.code AS country_code,
                cl.name AS club_name,
                pu.full_name AS partner_name,
                rp.code AS partner_country,
                t.name AS team_name,
                d.dive_code, d.position, d.description, d.dd
         FROM ordered
         JOIN users u ON u.id = ordered.competitor_id
         ${PUBLIC_CLUB_JOIN}
         LEFT JOIN users pu ON pu.id = ordered.partner_id
         LEFT JOIN teams t ON t.id = ordered.team_id
         LEFT JOIN dive_directory d ON d.id = ordered.dive_id
         /* The queue repeats each diver once per round left, so the
            rep codes come from reps, one call per person. */
         LEFT JOIN reps rc ON rc.id = ordered.competitor_id
         LEFT JOIN reps rp ON rp.id = ordered.partner_id
         WHERE NOT EXISTS (
           SELECT 1 FROM scores s
           WHERE s.event_id = $1
             AND s.competitor_id = ordered.competitor_id
             AND s.round_number = ordered.round_number
         )
         ORDER BY ordered.round_number, ordered.round_order`,
        [eventId],
      ),
      // Panel: public listing of the judges seated for this
      // event, with country + club so the scoreboard can show
      // each chip's tooltip ("J3: Maria Schmidt · GER · MDC")
      // and link the chip through to /judge-profile/<id>. Same
      // shape as /api/events/:id/judges but public-readable
      // (the scoreboard is anonymous-accessible, so the panel
      // identities have to be too, and judge profiles are
      // already public, so there's no new disclosure here).
      pool.query(PUBLIC_PANEL_SQL, [eventId]),
      // Record marks this event's dives hold, for the quiet record
      // chip on history cards (see eventRecordMarks for what's left
      // out and why). A records hiccup shouldn't cost spectators the
      // standings, so it degrades to no chips.
      eventRecordMarks(pool, eventId).catch((err) => {
        console.error("[Scoreboard Records]", err.message);
        return [];
      }),
    ]);

    // Compute the public_id hash in Node from competitor_id /
    // team_id; the Control Room matches the active diver to
    // a standings row by public_id and the SPA also uses
    // competitor_id to deep-link from a standings row to that
    // diver's profile (/profile/<id>). competitor_id was
    // previously redacted, but it's exposed in the dive history
    // payload anyway, so the redaction was inconsistent. Dropped
    // it to allow the diver-name link.
    const standings = st.rows.map(({ team_id, ...rest }) => ({
      ...rest,
      public_id:
        rest.competitor_id ? publicId("comp", eventId, rest.competitor_id) :
        team_id             ? publicId("team", eventId, team_id) :
        null,
    }));

    return {
      standings,
      history: hi.rows,
      upcoming: up.rows,
      panel: panel.rows,
      records,
    };
  }

  // Per-round leaderboard. Returns rankings for each round with
  // cumulative totals and the movement (change in rank) since the
  // previous round. Used by the scoreboard to render ↑/↓ arrows
  // next to the standings.
  //
  // Cached under the same per-event bucket as the main scoreboard
  // payload (lib/scoreboard-cache.js, derived key "leaderboard").
  // The query below re-materialises every dive's trim UDF, so the
  // post-score viewer stampede the cache header comment describes
  // hits this endpoint just as hard as the sibling. The existing
  // invalidation hooks (socket submit_score, HTTP score
  // correction) call invalidate(eventId), which clears derived
  // keys too, no new hook needed.
  async function buildLeaderboard(eventId) {
    const ev = await pool.query("SELECT event_type FROM events WHERE id = $1", [eventId]);
    if (ev.rows[0]?.event_type === "team") return buildTeamLeaderboard(eventId);
    const r = await pool.query(
      `WITH ${perDivePointsCte({
         name:        "dive_totals",
         pointsAlias: "round_total",
         where:       ownStageScores(),
       })},
       /* SUPER FINAL CARRY: when this event has score_carry_from
          set, prepend each diver's carried total as round 0 so
          the cumulative SUM OVER (ORDER BY round_number) picks
          it up before any in-stage round. The final SELECT
          filters round 0 out of the rendered leaderboard but
          its contribution to cumulative_total survives. Filter
          scoped to competitors on this event's roster so H2H
          losers don't appear in the SF's leaderboard.
          For non-super-final events (score_carry_from NULL) the
          CTE is empty and behaviour is unchanged. Same carry rule
          as the standings (carriedStageScores). */
       ${perDivePointsCte({
         name:        "carry_rounds",
         // round 0 is the synthetic carry row; grouping stays
         // per-(competitor, source round) so the UDF runs once
         // per carried dive.
         select:      ["s.competitor_id", "0 AS round_number"],
         groupBy:     ["s.competitor_id", "s.round_number"],
         pointsAlias: "round_total",
         where:       carriedStageScores(),
       })},
       carry_totals AS (
         SELECT competitor_id, 0 AS round_number,
                SUM(round_total) AS round_total
         FROM carry_rounds
         GROUP BY competitor_id
       ),
       dive_totals_with_carry AS (
         SELECT * FROM dive_totals
         UNION ALL
         SELECT * FROM carry_totals
       ),
       cumulative AS (
         SELECT competitor_id, round_number, round_total,
                SUM(round_total) OVER (
                  PARTITION BY competitor_id
                  ORDER BY round_number
                  ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
                ) AS cumulative_total
         FROM dive_totals_with_carry
       ),
       ranked AS (
         /* World Aquatics Art 4.1.5: equal cumulative totals share a
            place. RANK() over cumulative_total alone gives shared-
            place semantics, matching the standings panel beside it
            (two divers level on total both get the same rank). */
         SELECT *,
                RANK() OVER (
                  PARTITION BY round_number
                  ORDER BY cumulative_total DESC
                ) AS rnk
         FROM cumulative
       ),
       with_prev AS (
         SELECT r.*,
                LAG(r.rnk) OVER (PARTITION BY r.competitor_id ORDER BY r.round_number) AS prev_rnk
         FROM ranked r
       ),
       ${eventRepCodesCte()}
       SELECT wp.competitor_id, u.full_name,
              rc.code AS country_code,
              cl.name AS club_name,
              wp.round_number,
              wp.round_total,
              wp.cumulative_total,
              wp.rnk         AS rank,
              wp.prev_rnk    AS prev_rank,
              CASE WHEN wp.prev_rnk IS NULL THEN NULL
                   ELSE (wp.prev_rnk - wp.rnk) END AS movement
       FROM with_prev wp
       JOIN users u ON u.id = wp.competitor_id
       ${PUBLIC_CLUB_JOIN}
       /* One row per diver per round, so rep codes come from reps,
          once per diver. Carried rounds only count divers who are in
          this stage (carriedStageScores) and a withdrawn diver keeps
          their dive-list rows, so every diver here is in reps. */
       LEFT JOIN reps rc ON rc.id = wp.competitor_id
       /* Filter the synthetic carry-row (round_number=0) out of
          the rendered leaderboard. Its contribution survives in
          cumulative_total via the SUM OVER above. */
       WHERE wp.round_number > 0
       ORDER BY wp.round_number ASC, wp.rnk ASC`,
      [eventId],
    );

    return { rounds: roundsFrom(eventId, r.rows) };
  }

  // Team events rank teams, like the standings beside the By-Round tab.
  // This tab used to rank every member against the rest, so a team's
  // divers turned up as a dozen individual places. Round totals are the
  // sum of the team's dives in that round; no Super Final carry here,
  // the H2H stages are individual.
  async function buildTeamLeaderboard(eventId) {
    const r = await pool.query(
      `WITH ${perDivePointsCte({
         select:  ["cdl.team_id", "s.competitor_id", "s.round_number"],
         where:   ownStageScores(),
       })},
       round_totals AS (
         SELECT team_id, round_number, SUM(dive_points) AS round_total
         FROM per_dive
         WHERE team_id IS NOT NULL
         GROUP BY team_id, round_number
       ),
       cumulative AS (
         SELECT team_id, round_number, round_total,
                SUM(round_total) OVER (
                  PARTITION BY team_id
                  ORDER BY round_number
                  ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
                ) AS cumulative_total
         FROM round_totals
       ),
       ranked AS (
         /* WA Art 4.1.5 shared places, same as the individual branch. */
         SELECT *, RANK() OVER (PARTITION BY round_number ORDER BY cumulative_total DESC) AS rnk
         FROM cumulative
       ),
       with_prev AS (
         SELECT r.*, LAG(r.rnk) OVER (PARTITION BY r.team_id ORDER BY r.round_number) AS prev_rnk
         FROM ranked r
       )
       SELECT wp.team_id, t.name AS full_name,
              event_team_rep_code($1, t.id) AS country_code,
              t.short_code AS club_name,
              wp.round_number, wp.round_total, wp.cumulative_total,
              wp.rnk AS rank, wp.prev_rnk AS prev_rank,
              CASE WHEN wp.prev_rnk IS NULL THEN NULL
                   ELSE (wp.prev_rnk - wp.rnk) END AS movement
       FROM with_prev wp
       JOIN teams t ON t.id = wp.team_id
       ORDER BY wp.round_number ASC, wp.rnk ASC, t.name ASC`,
      [eventId],
    );
    return { rounds: roundsFrom(eventId, r.rows) };
  }

  // Shape leaderboard rows into rounds. A team row has no competitor_id
  // (nothing to link to), so every row carries a public_id the SPA keys
  // its list on, the same hash the standings use.
  function roundsFrom(eventId, rows) {
    const byRound = {};
    for (const row of rows) {
      const rn = row.round_number;
      if (!byRound[rn]) byRound[rn] = [];
      byRound[rn].push({
        competitor_id: row.competitor_id || null,
        public_id: row.competitor_id
          ? publicId("comp", eventId, row.competitor_id)
          : publicId("team", eventId, row.team_id),
        full_name: row.full_name,
        country_code: row.country_code,
        club_name: row.club_name,
        round_total: Number(row.round_total),
        cumulative_total: Number(row.cumulative_total),
        rank: Number(row.rank),
        prev_rank: row.prev_rank == null ? null : Number(row.prev_rank),
        movement: row.movement == null ? null : Number(row.movement),
      });
    }
    return Object.keys(byRound)
      .map(Number)
      .sort((a, b) => a - b)
      .map((n) => ({ round_number: n, rankings: byRound[n] }));
  }

  router.get("/api/scoreboard/:eventId", maybeAuth, async (req, res) => {
    const eventId = req.params.eventId;
    // Cache lookup. ?cache=skip forces a rebuild, handy when a
    // referee has just corrected a score via the HTTP path and
    // wants to see the result reflected immediately (the HTTP
    // correction handler also calls invalidate(), so this is
    // belt-and-braces).
    try {
      if (!(await ensureScoreboardVisible(req, res, eventId))) return;
      const skip = req.query.cache === "skip";
      if (scoreboardCache && !skip) {
        const hit = scoreboardCache.get(eventId);
        if (hit) {
          metrics?.scoreboardCacheHits.inc();
          res.set("X-Scoreboard-Cache", "hit");
          return res.set("Cache-Control", "no-store").json(await publicBoard(pool, eventId, hit));
        }
      }
      metrics?.scoreboardCacheMisses.inc();
      const payload = await rebuild(eventId, null, skip, () => buildScoreboard(eventId));
      res.set("X-Scoreboard-Cache", "miss");
      res.set("Cache-Control", "no-store").json(await publicBoard(pool, eventId, payload));
    } catch (err) {
      console.error("[Scoreboard Error]", err.message);
      res.status(500).json({ standings: [], history: [], upcoming: [], panel: [], records: [] });
    }
  });

  router.get("/api/scoreboard/:eventId/leaderboard", maybeAuth, async (req, res) => {
    const eventId = req.params.eventId;
    try {
      if (!(await ensureScoreboardVisible(req, res, eventId))) return;
      // ?cache=skip forces a rebuild, same escape hatch as the
      // main scoreboard endpoint above.
      const skip = req.query.cache === "skip";
      if (scoreboardCache && !skip) {
        const hit = scoreboardCache.getDerived(eventId, "leaderboard");
        if (hit) {
          metrics?.scoreboardCacheHits.inc();
          res.set("X-Scoreboard-Cache", "hit");
          return res.set("Cache-Control", "no-store").json(await publicBoard(pool, eventId, hit));
        }
      }
      metrics?.scoreboardCacheMisses.inc();
      const payload = await rebuild(eventId, "leaderboard", skip, () => buildLeaderboard(eventId));
      res.set("X-Scoreboard-Cache", "miss");
      res.set("Cache-Control", "no-store").json(await publicBoard(pool, eventId, payload));
    } catch (err) {
      console.error("[Leaderboard Error]", err.message);
      res.status(500).json({ rounds: [] });
    }
  });

  return router;
};
