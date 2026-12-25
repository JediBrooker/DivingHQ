const { resultPolicy } = require("../lib/result-privacy");
const { serviceText } = require('./service-copy.js');
// Records: personal / club / region / federation / continental bests
// per (gender, height, dive_code, position).
//
// Factory exposes:
//   * checkAndApplyRecords({ eventId, competitorId, roundNumber })
//     called (via announceRecords below) whenever a score lands:
//     socket submit_score and the Control Room's manual entry.
//     Atomic: SELECT … FOR UPDATE on each scope's existing row,
//     archive the old holder to *_history, upsert the new best,
//     return an array describing every record this dive set so the
//     caller can fan it out as `record_broken`.
//   * recomputeRecordKeys({ eventId, competitorId, roundNumber })
//     for a dive that was already scored and then changed (referee
//     Failed / Cap / Redive, a score correction, a resolved conflict,
//     a judge or operator re-entering a score). checkAndApplyRecords
//     only ever raises a book, so a lowered dive kept its record and a
//     raised one "beat" its own earlier total. This replays each of the
//     dive's books from the scores (the rebuild's rules, one book at a
//     time) and writes whatever differs.
//   * router: Express router with the public read endpoint
//     GET /api/records?scope=…&scope_id=… or ?event_id=…, which the
//     /records page (src/views/RecordsView.vue) reads.
//
// Plain exports, no factory needed: announceRecords (the check plus
// the fan-out, shared by both score paths) and eventRecordMarks (the
// marks an event holds, for the scoreboard's record chip).
//
// Only individual events set records, and each mark goes in the
// Women's or Men's book (migration 094). A Mixed event files the
// dive under the diver's profile gender and skips it when that's
// unknown. record_gender() in SQL is the one place that rule lives.
//
// Each scope lives in its own table (records_personal /
// records_club / records_region / records_federation /
// records_continental) with proper FKs (migrations 019, 037, 091).
// The `scope` string discriminator on the wire is preserved so
// existing clients keep working unchanged.

const express = require("express");
const { perDiveSelect } = require("./scoring-sql");
const { ADMIN_ORG_ID } = require("./admin-org");

// Per-scope SQL configuration. The shape difference is small
// enough that a config table beats three near-duplicate paths.
//   personal:   user_id IS the holder (no separate holder_id col).
//   club / fed: scope-id column + a holder_id column for the user.
const RECORD_TABLES = {
  personal: {
    table: "records_personal",
    history: "records_personal_history",
    scopeCol: "user_id",
    hasHolder: false,
  },
  club: {
    table: "records_club",
    history: "records_club_history",
    scopeCol: "club_id",
    hasHolder: true,
  },
  federation: {
    table: "records_federation",
    history: "records_federation_history",
    scopeCol: "org_id",
    hasHolder: true,
  },
  // Continental records: keyed off the diver's home federation's
  // `continent` column (organisations.continent set per migration
  // 037). Federations without a continent set just skip the
  // continental check entirely. The scope-id type here is text,
  // not uuid, same handling as the rest of the config.
  continental: {
    table: "records_continental",
    history: "records_continental_history",
    scopeCol: "continent",
    hasHolder: true,
  },
  // State / provincial records (migration 091), keyed off the region the
  // diver was entered from: event_rep_ids() reads the entry snapshot
  // (migration 090, tightened in 095) and only looks at their club's
  // current region for entries that predate snapshots.
  region: {
    table: "records_region",
    history: "records_region_history",
    scopeCol: "region_id",
    hasHolder: true,
  },
};

// The books one dive belongs to, from its context row (checkAndApplyRecords
// and recomputeRecordKeys both build one): user_id, holder_name, club_*,
// region_*, org_*, continent.
function scopesFor(c) {
  return [
    { scope: "personal", scope_id: c.user_id, scope_name: c.holder_name, scope_code: null, official: true },
    // Not while the club is waiting on its federation (migration 096).
    // A record would put its unvetted name on a public book and in the
    // record_broken broadcast, and if it's rejected the book goes with
    // it anyway. The diver's own bests still count.
    ...(c.club_id && c.club_status !== "pending" ? [{
      scope: "club", scope_id: c.club_id, scope_name: c.club_name,
      scope_code: c.club_code || c.club_name, official: true,
    }] : []),
    ...(c.region_id ? [{
      scope: "region", scope_id: c.region_id, scope_name: c.region_name,
      scope_code: c.region_code || c.region_name,
      official: c.region_claim_state === "claimed",
    }] : []),
    {
      scope: "federation", scope_id: c.org_id, scope_name: c.org_name,
      scope_code: c.country_code || c.org_name,
      official: c.org_claim_state === "claimed",
    },
    // Continental: only when the federation has been
    // classified by sysadmin (organisations.continent IS NOT
    // NULL). A junior at a Pacific Junior Champs whose home
    // federation is Oceania-classified gets their dive checked
    // against the Oceania record book. scope_code stays the raw
    // continent key, the SPA names it in the viewer's language.
    ...(c.continent
      ? [{
          scope: "continental",
          scope_id: c.continent,
          scope_name: c.continent.charAt(0).toUpperCase() + c.continent.slice(1),
          scope_code: c.continent,
          official: true,
        }]
      : []),
  ];
}

// The read endpoint is public (optionalAuth), see below.
module.exports = function createRecords({ pool, readPool, optionalAuth }) {
  if (!pool) throw new Error("createRecords requires { pool }");

  // Returns an array of {scope, scope_id, scope_name, scope_code,
  // gender, height, dive_code, position, score, holder_id,
  // holder_name, prev_score, prev_holder_name, event_id,
  // round_number, official} describing every record this dive set.
  // Empty array = nothing broken.
  async function checkAndApplyRecords({ eventId, competitorId, roundNumber }) {
    // Wrap the whole flow in a single transaction. Two concurrent
    // score completions on the same (scope, gender, height,
    // dive_code, position) used to be able to both read the prior
    // row, both archive it, and both upsert. Now we acquire a row
    // lock with SELECT … FOR UPDATE on each scope's existing record
    // before deciding to write, so the second caller re-reads our
    // just-committed row and either no-ops or archives our value
    // cleanly.
    const client = await pool.connect();
    try {
      await client.query("BEGIN");

      // Single-dive scope: one (event, competitor, round) row.
      // d.dd feeds the UDF directly (it's a grouping column here,
      // so no MAX() wrapper).
      const ctx = await client.query(
        perDiveSelect({
          select: [
            "u.id  AS user_id",
            // The club they were entered from, like the region below and
            // the label the scoreboard printed. Their club today is only
            // the answer for entries from before snapshots (migration 090).
            "rep.club_id AS club_id",
            "u.org_id",
            "o.continent",
            "cl.name AS club_name",
            "cl.short_code AS club_code",
            "cl.status AS club_status",
            "o.name  AS org_name",
            "o.country_code",
            "o.claim_state AS org_claim_state",
            "rg.id   AS region_id",
            "rg.name AS region_name",
            "rg.short_code AS region_code",
            "rg.claim_state AS region_claim_state",
            "u.full_name AS holder_name",
            // Migration 094: which book (Women's / Men's) the dive
            // belongs in. NULL = a Mixed event and no profile gender,
            // so there's no fair book to put it in.
            "record_gender(e.gender, u.gender) AS gender",
            "e.height", "e.event_type", "e.number_of_judges", "e.is_rehearsal",
            "e.status::text AS event_status",
            "d.dive_code", "d.position", "d.dd", "d.description",
          ],
          dd:          "d.dd",
          pointsAlias: "dive_total",
          // A redive marks the old panel's rows 'redive' until each judge
          // scores again (routes/socket.js), so a half re-scored dive
          // isn't complete, whatever COUNT says.
          selectExtra: ["COUNT(s.score)::int AS judges_in",
                        "BOOL_AND(COALESCE(s.status, 'active') = 'active') AS all_active"],
          extraJoins: [
            "JOIN users u  ON u.id = s.competitor_id",
            "JOIN organisations o ON o.id = u.org_id",
            // Same resolution as the diver's scoreboard chip. This used
            // to fill a missing snapshot region from the current club,
            // so a replay after a move credited the new state.
            "LEFT JOIN LATERAL event_rep_ids(s.event_id, s.competitor_id) rep ON true",
            "LEFT JOIN clubs cl ON cl.id = rep.club_id",
            "LEFT JOIN regions rg ON rg.id = rep.region_id",
          ],
          where: "s.event_id = $1 AND s.competitor_id = $2 AND s.round_number = $3",
          groupBy: [
            "u.id", "rep.club_id", "u.org_id", "o.continent", "cl.name", "cl.short_code", "cl.status",
            "o.name", "o.country_code", "o.claim_state", "u.full_name", "u.gender",
            "rg.id", "rg.name", "rg.short_code", "rg.claim_state",
            "e.gender", "e.height", "e.is_rehearsal", "e.status",
            "d.dive_code", "d.position", "d.dd", "d.description",
          ],
        }),
        [eventId, competitorId, roundNumber],
      );
      if (!ctx.rows.length) {
        await client.query("ROLLBACK");
        return [];
      }
      const c = ctx.rows[0];

      // An event that hasn't started isn't a competition yet. Judges
      // can't score one (submit_score wants Live) but manual entry
      // doesn't look at the status at all, and scores typed into an
      // Upcoming event are somebody trying the Control Room out. They'd
      // land in public books pointing at a scoreboard nobody can open
      // yet. Sign-off and Completed still count, that's paper sheets
      // being typed up after an outage.
      if (c.is_rehearsal || c.event_status === "Upcoming") {
        await client.query("ROLLBACK");
        return [];
      }

      // Records are an individual-dive thing. A synchro dive is two
      // people's work credited to the lead competitor, and a team
      // round is somebody's leg of a relay, so neither says anything
      // about what one diver can score.
      if (c.event_type !== "individual" || !c.gender) {
        await client.query("ROLLBACK");
        return [];
      }

      if (c.judges_in < c.number_of_judges || !c.all_active
          || !c.dive_code || !c.position || !c.height
          || c.dive_total == null) {
        await client.query("ROLLBACK");
        return [];
      }

      const score = Number(c.dive_total);
      // A dive worth nothing is nobody's record. The referee failed it
      // (WA 8.6.6 gives it 0 points, and submit_score holds every award
      // after the call to 0) or the whole panel gave it 0. Without this
      // a first go at a dive went into the books as 0.00. Rounded the
      // way the books store it, same test as recordDivesSql.
      if (!(Math.round(score * 100) > 0)) {
        await client.query("ROLLBACK");
        return [];
      }
      const broken = [];

      const scopes = scopesFor(c);

      for (const s of scopes) {
        const cfg = RECORD_TABLES[s.scope];
        const holderCol = cfg.hasHolder ? "holder_id" : cfg.scopeCol;
        // FOR UPDATE locks the row so concurrent record-checks for
        // the same key serialise through this point. A not-yet-existing
        // row can't be locked though, so two first-time checks can
        // both pass this read and race into the upsert below. The
        // upsert's score-guard (table.score < EXCLUDED.score) is the
        // backstop for that case, just in case both slip through.
        const existing = await client.query(
          `SELECT id, score, ${holderCol} AS holder_id,
                  (SELECT full_name FROM users WHERE id = ${cfg.table}.${holderCol}) AS holder_name
           FROM ${cfg.table}
           WHERE ${cfg.scopeCol} = $1
             AND gender = $2::event_gender
             AND height = $3::board_height
             AND dive_code = $4 AND position = $5::dive_position
           FOR UPDATE`,
          [s.scope_id, c.gender, c.height, c.dive_code, c.position]);
        const prev = existing.rows[0];

        if (prev && score <= Number(prev.score)) continue;

        if (prev) {
          const cols = `${cfg.scopeCol}, ${cfg.hasHolder ? "holder_id, " : ""}gender, height, dive_code, position,
                        score, prev_score, event_id, set_at`;
          await client.query(
            `INSERT INTO ${cfg.history} (${cols})
             SELECT ${cols} FROM ${cfg.table} WHERE id = $1`,
            [prev.id]);
        }

        // DO UPDATE only fires when the incoming score actually
        // beats the stored one. When a concurrent transaction won
        // the both-saw-no-row race above and committed a higher
        // (or equal) score first, the WHERE guard makes this a
        // zero-row no-op instead of overwriting the better record.
        const prevScore = prev ? Number(prev.score) : null;
        const upsertSql = cfg.hasHolder
          ? `INSERT INTO ${cfg.table}
               (${cfg.scopeCol}, holder_id, gender, height, dive_code, position,
                score, prev_score, event_id, set_at)
             VALUES ($1, $2, $3::event_gender, $4::board_height, $5, $6::dive_position, $7, $8, $9, now())
             ON CONFLICT (${cfg.scopeCol}, gender, height, dive_code, position)
             DO UPDATE SET holder_id  = EXCLUDED.holder_id,
                           score      = EXCLUDED.score,
                           prev_score = ${cfg.table}.score,
                           event_id   = EXCLUDED.event_id,
                           set_at     = now()
             WHERE ${cfg.table}.score < EXCLUDED.score
             RETURNING id`
          : `INSERT INTO ${cfg.table}
               (${cfg.scopeCol}, gender, height, dive_code, position,
                score, prev_score, event_id, set_at)
             VALUES ($1, $2::event_gender, $3::board_height, $4, $5::dive_position, $6, $7, $8, now())
             ON CONFLICT (${cfg.scopeCol}, gender, height, dive_code, position)
             DO UPDATE SET score      = EXCLUDED.score,
                           prev_score = ${cfg.table}.score,
                           event_id   = EXCLUDED.event_id,
                           set_at     = now()
             WHERE ${cfg.table}.score < EXCLUDED.score
             RETURNING id`;
        const upsertParams = cfg.hasHolder
          ? [s.scope_id, c.user_id, c.gender, c.height, c.dive_code, c.position, score, prevScore, eventId]
          : [s.scope_id,            c.gender, c.height, c.dive_code, c.position, score, prevScore, eventId];
        const upserted = await client.query(upsertSql, upsertParams);
        // Zero rows = the guarded conflict-update was skipped: a
        // concurrent first-time check committed an equal-or-better
        // record between our FOR UPDATE read and this write. Thier
        // record stands, this dive broke nothing in this scope.
        if (upserted.rowCount === 0) continue;

        broken.push({
          scope:        s.scope,
          scope_id:     s.scope_id,
          scope_name:   s.scope_name,
          scope_code:   s.scope_code,
          official:     s.official,
          gender:       c.gender,
          height:       c.height,
          dive_code:    c.dive_code,
          position:     c.position,
          score,
          holder_id:    c.user_id,
          holder_name:  c.holder_name,
          prev_score:   prevScore,
          prev_holder_name: prev ? prev.holder_name : null,
          event_id:     eventId,
          round_number: Number(roundNumber),
        });
      }
      await client.query("COMMIT");
      return broken;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      console.error("[Records Check Error]", err.message);
      return [];
    } finally {
      client.release();
    }
  }

  // Replay the books a dive belongs to after the dive changed. Same rules
  // as scripts/rebuild-records.js: among fully scored dives in the book,
  // in the order they were scored, the record is the best score (the
  // first to reach it wins a tie) and prev_score is the best it beat.
  // Each book is compared with its stored row under FOR UPDATE and only
  // written when it differs; a replaced or removed row goes to history
  // first. A row whose event was deleted can't be checked against scores
  // and is left alone unless the replay beats it.
  //
  // Returns the marks this dive now sets that are worth announcing: the
  // dive holds the book and it went up (nothing is announced for a dive
  // that came down), shaped like checkAndApplyRecords' marks. prev_score
  // is from an earlier dive by construction, so a dive raised by a
  // correction never "beats" itself. `changed` says whether any book was
  // written, so the caller can drop the scoreboard's cached marks.
  async function recomputeRecordKeys({ eventId, competitorId, roundNumber }) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      // The dive's books, complete or not (a redive leaves it half
      // re-scored, and that's exactly when its old record has to go).
      const ctx = await client.query(
        `SELECT u.id AS user_id, u.full_name AS holder_name, u.org_id, o.continent,
                o.name AS org_name, o.country_code, o.claim_state AS org_claim_state,
                cl.id AS club_id, cl.name AS club_name, cl.short_code AS club_code, cl.status AS club_status,
                rg.id AS region_id, rg.name AS region_name, rg.short_code AS region_code,
                rg.claim_state AS region_claim_state,
                record_gender(e.gender, u.gender) AS gender, e.height, e.event_type,
                d.dive_code, d.position
           FROM competitor_dive_lists cdl
           JOIN events e ON e.id = cdl.event_id
           JOIN users u ON u.id = cdl.competitor_id
           JOIN organisations o ON o.id = u.org_id
           LEFT JOIN dive_directory d ON d.id = COALESCE(
             (SELECT s.dive_id FROM scores s
               WHERE s.event_id = cdl.event_id AND s.competitor_id = cdl.competitor_id
                 AND s.round_number = cdl.round_number AND s.dive_id IS NOT NULL LIMIT 1),
             cdl.dive_id)
           LEFT JOIN LATERAL event_rep_ids(cdl.event_id, cdl.competitor_id) rep ON true
           LEFT JOIN clubs cl ON cl.id = rep.club_id
           LEFT JOIN regions rg ON rg.id = rep.region_id
          WHERE cdl.event_id = $1 AND cdl.competitor_id = $2 AND cdl.round_number = $3`,
        [eventId, competitorId, roundNumber],
      );
      const c = ctx.rows[0];
      if (!c || c.event_type !== "individual" || !c.gender || !c.dive_code || !c.position || !c.height) {
        await client.query("ROLLBACK");
        return { broken: [], changed: false };
      }

      // Every dive that could hold one of these books, oldest first.
      const cands = (await client.query(
        `SELECT x.competitor_id, x.event_id, x.round_number, x.club_id, x.region_id,
                x.org_id, x.continent, x.set_at,
                ROUND(x.dive_total::numeric, 2)::float AS score,
                h.full_name AS holder_name
           FROM (${recordDivesSql("d.dive_code = $1 AND d.position = $2::dive_position AND e.height = $3::board_height")}) x
           JOIN users h ON h.id = x.competitor_id
          WHERE x.gender = $4::event_gender
          ORDER BY x.set_at, x.event_id, x.round_number, x.competitor_id`,
        [c.dive_code, c.position, c.height, c.gender],
      )).rows;
      const keyOf = { personal: "competitor_id", club: "club_id", region: "region_id", federation: "org_id", continental: "continent" };
      const isThisDive = (r) => r && r.event_id === eventId && r.competitor_id === competitorId
        && Number(r.round_number) === Number(roundNumber);
      const round2 = (n) => Math.round(Number(n) * 100) / 100;

      const broken = [];
      let changed = false;
      for (const s of scopesFor(c)) {
        const cfg = RECORD_TABLES[s.scope];
        const holderCol = cfg.hasHolder ? "holder_id" : cfg.scopeCol;
        // The replay. `best.beat` is what the record beat when it was set.
        let best = null;
        for (const r of cands) {
          if (r[keyOf[s.scope]] !== s.scope_id) continue;
          if (!best || r.score > best.score) best = { ...r, beat: best };
        }
        const stored = (await client.query(
          `SELECT id, score, prev_score, ${holderCol} AS holder_id, event_id
             FROM ${cfg.table}
            WHERE ${cfg.scopeCol} = $1 AND gender = $2::event_gender AND height = $3::board_height
              AND dive_code = $4 AND position = $5::dive_position
            FOR UPDATE`,
          [s.scope_id, c.gender, c.height, c.dive_code, c.position],
        )).rows[0];
        if (!best && !stored) continue;
        // A 0.00 row is never a real mark (see recordDivesSql), so it goes
        // even when its event has been deleted.
        if (stored && stored.event_id == null && round2(stored.score) > 0
            && (!best || best.score <= round2(stored.score))) continue;
        const prevScore = best?.beat ? best.beat.score : null;
        if (stored && best && stored.holder_id === best.competitor_id
            && round2(stored.score) === best.score && stored.event_id === best.event_id) {
          if ((stored.prev_score == null ? null : round2(stored.prev_score)) !== prevScore) {
            await client.query(`UPDATE ${cfg.table} SET prev_score = $2 WHERE id = $1`, [stored.id, prevScore]);
            changed = true;
          }
          continue;
        }
        if (stored) {
          const cols = `${cfg.scopeCol}, ${cfg.hasHolder ? "holder_id, " : ""}gender, height, dive_code, position,
                        score, prev_score, event_id, set_at`;
          await client.query(`INSERT INTO ${cfg.history} (${cols}) SELECT ${cols} FROM ${cfg.table} WHERE id = $1`, [stored.id]);
          await client.query(`DELETE FROM ${cfg.table} WHERE id = $1`, [stored.id]);
        }
        if (best) {
          // Dated when that dive was scored, like the rebuild does. A
          // Failed call that hands a book back to last month's mark
          // shouldn't make it look as if it was set today.
          await client.query(
            `INSERT INTO ${cfg.table}
               (${cfg.scopeCol}, ${cfg.hasHolder ? "holder_id, " : ""}gender, height, dive_code, position,
                score, prev_score, event_id, set_at)
             VALUES ($1, ${cfg.hasHolder ? "$10, " : ""}$2::event_gender, $3::board_height, $4, $5::dive_position,
                     $6, $7, $8, COALESCE($9::timestamptz, now()))`,
            [
              s.scope_id, c.gender, c.height, c.dive_code, c.position, best.score, prevScore, best.event_id,
              best.set_at || null, ...(cfg.hasHolder ? [best.competitor_id] : []),
            ],
          );
        }
        changed = true;
        if (isThisDive(best) && (!stored || best.score > round2(stored.score))) {
          broken.push({
            scope: s.scope, scope_id: s.scope_id, scope_name: s.scope_name, scope_code: s.scope_code,
            official: s.official, gender: c.gender, height: c.height, dive_code: c.dive_code,
            position: c.position, score: best.score, holder_id: c.user_id, holder_name: c.holder_name,
            prev_score: prevScore, prev_holder_name: best.beat ? best.beat.holder_name : null,
            event_id: eventId, round_number: Number(roundNumber),
          });
        }
      }
      await client.query("COMMIT");
      return { broken, changed };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      console.error("[Records Recompute Error]", err.message);
      return { broken: [], changed: false };
    } finally {
      client.release();
    }
  }

  // Read endpoint, open to anyone (scoreboards and diver profiles are
  // public, and every mark here comes from a public scoreboard). The
  // wire format mirrors the pre-migration-019 polymorphic shape: every
  // row carries a string `scope` discriminator and a generic `scope_id`
  // (user_id / club_id / region_id / org_id / continent depending on the
  // source table), so older clients keep working. Rows also carry what
  // the /records page needs to print a book without a second request:
  // scope_name, gender, prev_score, the dive's DD and description, the
  // holder's country code, holder_deleted so the page doesn't link a
  // profile that would 404, and book_org_id so a bare /records/club/:id
  // link can still fill in the country picker.
  //
  // Books of a club, region or federation whose organisation isn't
  // active (pending sign-up, suspended) or is the sysadmins' own
  // Administration org come back empty, same filter as /api/orgs/active.
  const router = express.Router();
  const reads = readPool || pool;
  const maybeAuth = optionalAuth || ((_req, _res, next) => next());
  router.get("/api/records", maybeAuth, async (req, res) => {
    try {
      const scope    = req.query.scope || null;
      const scopeId  = req.query.scope_id || null;
      const eventId  = req.query.event_id || null;
      if (!scopeId && !eventId) {
        return res.status(400).json({ error: serviceText('Pass scope+scope_id or event_id') });
      }
      const VALID_RECORD_SCOPES = new Set(["personal", "club", "region", "federation", "continental"]);
      if (scope != null && !VALID_RECORD_SCOPES.has(scope)) {
        return res.status(400).json({
          error: serviceText('Invalid scope. Valid: {0}.', [...VALID_RECORD_SCOPES].join(", ")),
        });
      }
      const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      const CONTINENT_RE = /^(africa|americas|asia|europe|oceania)$/;
      // Continental scope_id is a continent string, not a UUID, so
      // we accept both forms but validate strictly. Other scopes
      // require UUIDs as before.
      if (scopeId) {
        if (scope === "continental") {
          if (!CONTINENT_RE.test(scopeId)) {
            return res.status(400).json({
              error: serviceText('scope_id for \'continental\' must be one of: africa, americas, asia, europe, oceania'),
            });
          }
        } else if (!UUID_RE.test(scopeId)) {
          return res.status(400).json({ error: serviceText('scope_id must be a UUID') });
        }
      }
      if (eventId && !UUID_RE.test(eventId)) {
        return res.status(400).json({ error: serviceText('event_id must be a UUID') });
      }
      // scope_id is cast to text in every branch's PROJECTION so
      // the UNION can mix UUID-keyed scopes with the text-keyed
      // continental scope. The FILTERS compare natively per branch:
      // uuid-keyed branches bind $4 (the scope_id re-bound as uuid,
      // NULL when it isn't one) so their uuid indexes stay usable;
      // only the continental branch compares $2 as text. Validation
      // above guarantees a non-uuid scope_id only occurs with
      // scope = 'continental', where the uuid branches are already
      // excluded by the $1 scope predicate.
      //
      // book_org_id is the organisation a book belongs to, for the
      // active-org filter at the bottom. Personal and continental
      // books don't belong to one.
      const scopeIdUuid = scopeId && UUID_RE.test(scopeId) ? scopeId : null;
      const r = await reads.query(
        `SELECT b.id, b.scope, b.scope_id,
                COALESCE(b.scope_name, h.full_name) AS scope_name,
                b.gender::text   AS gender,
                b.height::text   AS height,
                b.dive_code,
                b.position::text AS position,
                b.score, b.prev_score, b.set_at,
                b.holder_id,
                h.full_name      AS holder_name,
                ho.country_code  AS holder_country_code,
                (h.deleted_at IS NOT NULL) AS holder_deleted,
                b.event_id,
                e.name           AS event_name,
                b.official,
                b.book_org_id,
                dir.dd, dir.description
         FROM (
           SELECT rp.id, 'personal'::text AS scope, rp.user_id::text AS scope_id,
                  NULL::text AS scope_name, rp.user_id AS holder_id,
                  NULL::uuid AS book_org_id, TRUE AS official,
                  rp.gender, rp.height, rp.dive_code, rp.position,
                  rp.score, rp.prev_score, rp.set_at, rp.event_id
           FROM records_personal rp
           WHERE ($1::text IS NULL OR $1 = 'personal')
             AND ($4::uuid IS NULL OR rp.user_id = $4::uuid)
             AND ($3::uuid IS NULL OR rp.event_id = $3::uuid)

           UNION ALL

           SELECT rc.id, 'club'::text, rc.club_id::text,
                  c.name, rc.holder_id,
                  c.org_id, TRUE,
                  rc.gender, rc.height, rc.dive_code, rc.position,
                  rc.score, rc.prev_score, rc.set_at, rc.event_id
           FROM records_club rc
           JOIN clubs c ON c.id = rc.club_id
           WHERE ($1::text IS NULL OR $1 = 'club')
             AND ($4::uuid IS NULL OR rc.club_id = $4::uuid)
             AND ($3::uuid IS NULL OR rc.event_id = $3::uuid)

           UNION ALL

           -- Unofficial until a state body has claimed the region.
           SELECT rr.id, 'region'::text, rr.region_id::text,
                  rgn.name, rr.holder_id,
                  rgn.org_id, rgn.claim_state = 'claimed',
                  rr.gender, rr.height, rr.dive_code, rr.position,
                  rr.score, rr.prev_score, rr.set_at, rr.event_id
           FROM records_region rr
           JOIN regions rgn ON rgn.id = rr.region_id
           WHERE ($1::text IS NULL OR $1 = 'region')
             AND ($4::uuid IS NULL OR rr.region_id = $4::uuid)
             AND ($3::uuid IS NULL OR rr.event_id = $3::uuid)

           UNION ALL

           -- Phase 4: a country the clubs started has no federation to
           -- ratify its national records yet, so they read as
           -- unofficial until it's claimed.
           SELECT rf.id, 'federation'::text, rf.org_id::text,
                  fo.name, rf.holder_id,
                  fo.id, fo.claim_state = 'claimed',
                  rf.gender, rf.height, rf.dive_code, rf.position,
                  rf.score, rf.prev_score, rf.set_at, rf.event_id
           FROM records_federation rf
           JOIN organisations fo ON fo.id = rf.org_id
           WHERE ($1::text IS NULL OR $1 = 'federation')
             AND ($4::uuid IS NULL OR rf.org_id = $4::uuid)
             AND ($3::uuid IS NULL OR rf.event_id = $3::uuid)

           UNION ALL

           SELECT rk.id, 'continental'::text, rk.continent::text,
                  initcap(rk.continent), rk.holder_id,
                  NULL::uuid, TRUE,
                  rk.gender, rk.height, rk.dive_code, rk.position,
                  rk.score, rk.prev_score, rk.set_at, rk.event_id
           FROM records_continental rk
           WHERE ($1::text IS NULL OR $1 = 'continental')
             AND ($2::text IS NULL OR rk.continent = $2)
             AND ($3::uuid IS NULL OR rk.event_id = $3::uuid)
         ) b
         LEFT JOIN users h          ON h.id = b.holder_id
         LEFT JOIN organisations ho ON ho.id = h.org_id
         LEFT JOIN events e         ON e.id = b.event_id
         -- Records don't keep the DD, so read it off the catalogue: the
         -- core World Aquatics row where there is one, the lowest DD
         -- custom variant otherwise.
         LEFT JOIN LATERAL (
           SELECT d.dd, d.description
             FROM dive_directory d
            WHERE d.dive_code = b.dive_code
              AND d.position  = b.position
              AND d.height    = replace(b.height::text, 'm', '')::numeric
            ORDER BY d.is_custom, d.dd
            LIMIT 1
         ) dir ON TRUE
         WHERE b.book_org_id IS NULL
            OR EXISTS (SELECT 1 FROM organisations bo
                        WHERE bo.id = b.book_org_id
                          AND bo.status = 'active'
                          AND bo.id <> $5::uuid)
         ORDER BY b.height, b.dive_code, b.position, b.gender`,
        [scope, scopeId, eventId, scopeIdUuid, ADMIN_ORG_ID],
      );
      // Do not publish a personal record book which would link a child's
      // appearances across meets. A club record can still show the mark.
      const {lookup}=await resultPolicy(pool,null,r.rows.map(r=>({event_id:r.event_id,competitor_id:r.holder_id})));
      const visible=[];
      for (const row of r.rows) {
        const mask=lookup(row.event_id,row.holder_id);
        if (!mask) visible.push(row);
        else if (row.scope!=="personal") visible.push({...row,holder_id:null,
          holder_country_code:null,holder_name:mask.name});
      }
      res.set("Cache-Control","no-store").json(visible);
    } catch (err) {
      console.error("[Records List Error]", err.message);
      res.status(500).json([]);
    }
  });

  return { checkAndApplyRecords, recomputeRecordKeys, router };
};

// Check a dive that may just have completed and tell the event room
// about anything it set. Both ways a score reaches the database (a
// judge's socket submit_score, the Control Room's manual entry) finish
// through here, so the two can't drift apart on what gets announced.
// Never throws: a records hiccup mustn't fail the score that caused it.
//
// The scoreboard payload carries the event's record marks, and the
// records transaction commits after the score's own broadcast, so the
// cache a spectator's refresh rebuilt in between may be missing the
// new mark. Drop it again once the records are actually in.
//
// `recomputeRecordKeys` instead of checkAndApplyRecords when a score that
// was already there changed: the books get replayed rather than only
// ever raised (see recomputeRecordKeys).
async function announceRecords({ pool, checkAndApplyRecords, recomputeRecordKeys, io, scoreboardCache, eventId, competitorId, roundNumber }) {
  try {
    let broken;
    if (recomputeRecordKeys) {
      const out = await recomputeRecordKeys({ eventId, competitorId, roundNumber });
      broken = out.broken;
      if (out.changed) scoreboardCache?.invalidate(eventId);
    } else {
      broken = await checkAndApplyRecords({ eventId, competitorId, roundNumber });
      if (broken.length) scoreboardCache?.invalidate(eventId);
    }
    for (const b of broken) await require("./result-privacy").emitResult(io,pool,eventId,"record_broken",b);
    return broken;
  } catch (err) {
    console.error("[Records broadcast]", err.message);
    return [];
  }
}

// The records an event's dives currently hold, for the scoreboard's
// record chip (routes/scoreboard.js, and the recap via routes/archive.js).
// Personal bests and first marks (prev_score NULL) are left out on
// purpose: a diver's debut dive sets both, and in a new club a club
// record too, which is exactly the noise that got the old record toasts
// pulled. scope_code is what the chip prints ("NSW record", "AUS
// record"); continental sends the continent key for the SPA to name.
async function eventRecordMarks(db, eventId) {
  const r = await db.query(
    `SELECT m.scope, m.scope_id, m.scope_code, m.official, m.gender::text AS gender,
            m.height::text AS height,
            m.holder_id AS competitor_id, m.dive_code, m.position::text AS position,
            m.score, m.prev_score
       FROM (
         SELECT 'club'::text AS scope, rc.club_id::text AS scope_id,
                COALESCE(c.short_code, c.name)::text AS scope_code,
                TRUE AS official, rc.gender, rc.height, rc.holder_id, rc.dive_code, rc.position,
                rc.score, rc.prev_score, rc.event_id
           FROM records_club rc JOIN clubs c ON c.id = rc.club_id
         UNION ALL
         SELECT 'region', rr.region_id::text, g.short_code::text, g.claim_state = 'claimed', rr.gender, rr.height,
                rr.holder_id, rr.dive_code, rr.position, rr.score, rr.prev_score, rr.event_id
           FROM records_region rr JOIN regions g ON g.id = rr.region_id
         UNION ALL
         SELECT 'federation', rf.org_id::text, COALESCE(o.country_code, o.name)::text, o.claim_state = 'claimed',
                rf.gender, rf.height, rf.holder_id, rf.dive_code, rf.position, rf.score, rf.prev_score, rf.event_id
           FROM records_federation rf JOIN organisations o ON o.id = rf.org_id
         UNION ALL
         SELECT 'continental', rk.continent::text, rk.continent::text, TRUE, rk.gender, rk.height, rk.holder_id,
                rk.dive_code, rk.position, rk.score, rk.prev_score, rk.event_id
           FROM records_continental rk
       ) m
      WHERE m.event_id = $1
        AND m.prev_score IS NOT NULL
        AND m.gender IS NOT NULL`,
    [eventId],
  );
  return r.rows.map((row) => ({
    ...row,
    score: Number(row.score),
    prev_score: Number(row.prev_score),
  }));
}

// Every dive that could hold a record, one row each, for a replay of the
// books (scripts/rebuild-records.js, and recomputeRecordKeys when a
// scored dive changes). Same gates and the same scoring SQL as
// checkAndApplyRecords, and the same books: club and region come from
// event_rep_ids() (the entry snapshot, today's club only for entries
// from before snapshots existed), and a club still waiting on its
// federation gets no club record. The replay used to fill a missing
// snapshot club from the diver's current one, crediting books the live
// path never would. `where` narrows it further ($-params are the
// caller's).
function recordDivesSql(where = "TRUE") {
  return `SELECT per.*,
                 CASE WHEN rc.status = 'active' THEN rep.club_id END AS club_id,
                 rep.region_id AS region_id
    FROM (
      ${perDiveSelect({
        select: [
          "s.event_id", "s.competitor_id", "s.round_number",
          "e.height", "d.dive_code", "d.position",
          "record_gender(e.gender, u.gender) AS gender",
          "u.org_id", "o.continent", "e.number_of_judges AS panel",
        ],
        dd:          "d.dd",
        pointsAlias: "dive_total",
        selectExtra: ["COUNT(s.score)::int AS judges_in", "MAX(s.created_at) AS set_at",
                      "BOOL_AND(COALESCE(s.status, 'active') = 'active') AS all_active"],
        extraJoins: [
          "JOIN users u ON u.id = s.competitor_id",
          "JOIN organisations o ON o.id = u.org_id",
        ],
        // Upcoming included, or a replay would promote Control Room
        // try-outs the live path skips.
        where: `e.event_type = 'individual' AND COALESCE(e.is_rehearsal, FALSE) = FALSE
                AND e.status <> 'Upcoming' AND (${where})`,
        groupBy: [
          "s.event_id", "s.competitor_id", "s.round_number",
          "e.height", "d.dive_code", "d.position", "d.dd", "e.gender", "u.gender",
          "u.org_id", "o.continent",
        ],
      })}
    ) per
    LEFT JOIN LATERAL event_rep_ids(per.event_id, per.competitor_id) rep ON true
    LEFT JOIN clubs rc ON rc.id = rep.club_id
    WHERE per.judges_in >= per.panel AND per.all_active
      AND per.gender IS NOT NULL
      AND per.dive_code IS NOT NULL AND per.position IS NOT NULL AND per.height IS NOT NULL
      AND per.dive_total IS NOT NULL
      -- A failed dive (0 points) can't hold a book, so after a Failed
      -- call the replay hands it back to whatever that dive beat, and the
      -- rebuild drops the 0.00 marks older code wrote.
      AND ROUND(per.dive_total::numeric, 2) > 0`;
}

// The books in the order checkAndApplyRecords touches them. Anything that
// locks more than one (the rebuild) takes them in this order too, so it
// can't deadlock against a live write.
const SCOPE_ORDER = ["personal", "club", "region", "federation", "continental"];

// scripts/rebuild-records.js replays the books with the same table map.
module.exports.RECORD_TABLES = RECORD_TABLES;
module.exports.recordDivesSql = recordDivesSql;
module.exports.SCOPE_ORDER = SCOPE_ORDER;
module.exports.announceRecords = announceRecords;
module.exports.eventRecordMarks = eventRecordMarks;
