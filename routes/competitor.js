const { noticeText, serviceText } = require('../lib/service-copy.js');
// Competitor self-service routes: diver submits their own dive
// list before a meet. Synchro events also resolve the partner here.
//
//   POST /api/competitor/submit-list
//
// Gated by:
//   * requireOrgRole(["diver"])     : only divers can self-submit
//   * loadEventForEntries           : event must still be Upcoming
//                                     and entries_close_at not yet
//                                     reached. Late additions are
//                                     a manager-only flow via the
//                                     Control Room late-entry add.
//   * bulkWriteLimiter              : caps abuse on the bulk write
//
// Mounted via:
//   app.use(require('./routes/competitor')({ … }))

const express = require("express");
const { perDivePointsCte } = require("../lib/scoring-sql");

module.exports = function createCompetitorRouter({
  pool,
  verifyToken,
  requireOrgRole,
  bulkWriteLimiter,
  loadEventForEntries,
  push, // optional, drives synchro consent notifications when present
}) {
  if (!pool) throw new Error("createCompetitorRouter requires { pool, … }");
  const router = express.Router();
  const submitDiveList = require("../lib/dive-list-submit");
  const { writeSynchroBothSides } = submitDiveList;

  router.post(
    "/api/competitor/submit-list",
    bulkWriteLimiter,
    requireOrgRole(["diver"]),
    async (req, res) => {
      const { event_id, dives, partner_id, actor_local_time } = req.body || {};
      const client = await pool.connect();
      try {
        await client.query("BEGIN");

        // Confirm the event exists and is still accepting entries.
        // Passes actor_local_time so the gate can return a
        // late_review verdict instead of a 409 when the outbox
        // client claims pre-deadline submission (DEC-04).
        const gate = await loadEventForEntries(client, event_id, {
          actorLocalTime: actor_local_time,
        });
        if (gate.error) {
          await client.query("ROLLBACK");
          return res.status(gate.status).json({ error: gate.error });
        }

        // All validation + insert lives in lib/dive-list-submit.js
        // so the coach-on-behalf-of endpoint can reuse it.
        const result = await submitDiveList({
          client,
          event: gate.event,
          actor: {
            id: req.user.id,
            org_id: req.user.org_id,
            is_system_admin: req.user.is_system_admin,
            full_name: req.user.full_name,
          },
          competitorId:    req.user.id,
          competitorOrgId: req.user.org_id,
          partnerId:       partner_id,
          dives,
          push,
          actorLocalTime: actor_local_time,
          lateReview:     gate.lateReview,
        });

        await client.query("COMMIT");
        // Synchro consent (migration 051): surface the
        // pending/auto-confirmed status so the SPA can switch
        // between "Submitted" and "Waiting for partner" toasts.
        if (result?.pairing?.status === "pending") {
          return res.json({
            message: serviceText('Pairing request sent — waiting for partner'),
            pairing: result.pairing,
            late_review: gate.lateReview,
          });
        }
        if (result?.pairing?.status === "auto_confirmed") {
          return res.json({
            message: serviceText('Synchro pairing confirmed'),
            pairing: result.pairing,
            late_review: gate.lateReview,
          });
        }
        // late_review=true on the response tells the SPA to show a
        // "submitted, but flagged for referee review" toast instead
        // of the plain success one.
        res.json({
          message: gate.lateReview
            ? serviceText('Dive list submitted — flagged for referee review (arrived after the entry deadline; the meet manager will confirm or deny)')
            : serviceText('Dive list submitted'),
          late_review: gate.lateReview,
        });
      } catch (err) {
        await client.query("ROLLBACK");
        if (err.status) {
          // Validation error from the shared helper, just return its
          // structured shape with optional `violations`.
          const body = { error: err.message };
          if (err.code) body.code = err.code;
          if (err.violations) body.violations = err.violations;
          return res.status(err.status).json(body);
        }
        console.error("[Submit List Error]", err.message);
        res
          .status(500)
          .json({ error: err.detail || serviceText('Failed to submit dive list') });
      } finally {
        client.release();
      }
    },
  );

  // -------------------------------------------------------------
  // GET /api/events/:id/me-meet-day
  //
  // The diver's competition-day "now" view. Composes data the
  // operator surfaces and the spectator scoreboard already have,
  // dive list + queue + standings + catch-up math, into a
  // single payload for a focused phone-deck experience:
  //
  //   { event, next_dive, queue, standing, targets }
  //
  // Auth: caller must hold a competitor_dive_lists row for this
  // event. That implicitly covers host org + every participating
  // org because the entry endpoint already gated on that.
  // -------------------------------------------------------------
  // -------------------------------------------------------------
  // POST /api/competitor/confirm-list
  //
  // Migration 041: when a diver advances to a new stage, their
  // dive list inherits from the parent event. The diver portal
  // surfaces a "Confirm or edit" prompt; this endpoint is the
  // "Confirm" path, the diver explicitly says "ride with the
  // inherited list, don't change anything".
  //
  // Stamps confirmed_at = NOW() on every row this diver has in
  // the event, so the operator can audit who actively responded
  // before the post-advance lock.
  //
  // Idempotent, safe to re-run; just re-stamps the timestamp.
  // -------------------------------------------------------------
  // -------------------------------------------------------------
  // GET /api/competitor/list-status?event_id=…
  //
  // Returns the caller's status in the given event:
  //   { entered, is_reserve, reserve_position, confirmed_at,
  //     dive_list_locks_at }
  //
  // Used by the diver portal to render the "You're a reserve"
  // banner + the post-advance lock messaging. Cheap query, one
  // event at a time.
  // -------------------------------------------------------------
  router.get("/api/competitor/list-status", verifyToken, async (req, res) => {
    const eventId = req.query.event_id;
    if (!eventId) {
      return res.status(400).json({ error: serviceText('event_id query param required') });
    }
    try {
      const [meta, divesRes] = await Promise.all([
        pool.query(
          `SELECT BOOL_OR(cdl.is_reserve)            AS is_reserve,
                  MIN(cdl.reserve_position)          AS reserve_position,
                  MAX(cdl.confirmed_at)              AS confirmed_at,
                  MAX(e.dive_list_locks_at)          AS dive_list_locks_at,
                  COUNT(*)                           AS row_count
             FROM competitor_dive_lists cdl
             JOIN events e ON e.id = cdl.event_id
            WHERE cdl.event_id = $1
              AND (cdl.competitor_id = $2 OR cdl.partner_id = $2)
              AND cdl.withdrawn_at IS NULL`,
          [eventId, req.user.id],
        ),
        // Diver's own dives by round, joined with the dive
        // directory so the diver portal can pre-fill their
        // existing list (whether they self-submitted earlier
        // or it was inherited from a prior stage).
        // A synchro pair is one row per round with the second diver in
        // partner_id, so the partner reads the same list. DISTINCT ON
        // keeps a round single if old data still has a row each side.
        pool.query(
          `SELECT DISTINCT ON (cdl.round_number)
                  cdl.round_number,
                  cdl.dive_id,
                  d.dive_code, d.position, d.dd, d.description,
                  d.height AS dive_height
             FROM competitor_dive_lists cdl
             LEFT JOIN dive_directory d ON d.id = cdl.dive_id
            WHERE cdl.event_id = $1
              AND (cdl.competitor_id = $2 OR cdl.partner_id = $2)
              AND cdl.withdrawn_at IS NULL
            ORDER BY cdl.round_number ASC, (cdl.competitor_id = $2) DESC`,
          [eventId, req.user.id],
        ),
      ]);
      const row = meta.rows[0];
      res.json({
        entered:            Number(row.row_count) > 0,
        is_reserve:         !!row.is_reserve,
        reserve_position:   row.reserve_position,
        confirmed_at:       row.confirmed_at,
        dive_list_locks_at: row.dive_list_locks_at,
        dives:              divesRes.rows,
      });
    } catch (err) {
      console.error("[List Status Error]", err.message);
      res.status(500).json({ error: serviceText('Internal server error') });
    }
  });

  router.post("/api/competitor/confirm-list", verifyToken, async (req, res) => {
    const { event_id } = req.body || {};
    if (!event_id) {
      return res.status(400).json({ error: serviceText('event_id required') });
    }
    try {
      const r = await pool.query(
        `UPDATE competitor_dive_lists
            SET confirmed_at = NOW()
          WHERE event_id = $1 AND (competitor_id = $2 OR partner_id = $2)
          RETURNING round_number`,
        [event_id, req.user.id],
      );
      if (!r.rows.length) {
        return res.status(404).json({ error: serviceText('You\'re not entered in this event') });
      }
      res.json({ confirmed: true, rounds: r.rows.length });
    } catch (err) {
      console.error("[Confirm List Error]", err.message);
      res.status(500).json({ error: serviceText('Internal server error') });
    }
  });

  router.get("/api/events/:id/me-meet-day", verifyToken, async (req, res) => {
    const eventId = req.params.id;
    const userId = req.user.id;
    try {
      // 1. Verify the caller is in this event AND pull the event.
      const evRes = await pool.query(
        `SELECT e.id, e.name, e.status, e.event_type::text AS event_type,
                e.height, e.total_rounds, e.number_of_judges,
                o.name AS org_name, o.country_code
           FROM events e
           JOIN organisations o ON o.id = e.org_id
          WHERE e.id = $1`,
        [eventId],
      );
      if (!evRes.rows.length) {
        return res.status(404).json({ error: serviceText('Event not found') });
      }
      const event = evRes.rows[0];
      // The entry the caller dives in: their own, or the synchro pair
      // they're the partner on (one row per round, lead in
      // competitor_id). Everything below reads the entry, not the
      // caller, so a partner gets the pair's list, queue and standing.
      const isMine = await pool.query(
        `SELECT competitor_id FROM competitor_dive_lists
          WHERE event_id = $1 AND (competitor_id = $2 OR partner_id = $2)
            AND withdrawn_at IS NULL
          ORDER BY (competitor_id = $2) DESC
          LIMIT 1`,
        [eventId, userId],
      );
      if (!isMine.rows.length) {
        return res.status(403).json({
          error: serviceText('You\'re not entered in this event'),
        });
      }
      const entryId = isMine.rows[0].competitor_id;

      // 2. My dive list, joined to directory, with completion flag.
      //    A dive is done once the whole panel's marks are in. Marks the
      //    referee set aside for a redive don't count: the diver goes
      //    again. The queue below reads the dive on the board the same way.
      const myDivesRes = await pool.query(
        `SELECT cdl.round_number, cdl.dive_id,
                d.dive_code, d.position::text AS position,
                d.dd, d.description, d.height::text AS dive_height,
                COALESCE(score_count.n, 0)::int AS judges_in,
                $3::int AS judges_needed
           FROM competitor_dive_lists cdl
           LEFT JOIN dive_directory d ON d.id = cdl.dive_id
           LEFT JOIN LATERAL (
             SELECT COUNT(*)::int AS n
               FROM scores s
              WHERE s.event_id = cdl.event_id
                AND s.competitor_id = cdl.competitor_id
                AND s.round_number = cdl.round_number
                AND s.status IS DISTINCT FROM 'redive'
           ) score_count ON true
          WHERE cdl.event_id = $1 AND cdl.competitor_id = $2
            AND cdl.withdrawn_at IS NULL
          ORDER BY cdl.round_number ASC`,
        [eventId, entryId, parseInt(event.number_of_judges) || 5],
      );
      const myDives = myDivesRes.rows.map(r => ({
        round_number: r.round_number,
        dive_code: r.dive_code,
        position: r.position,
        dd: r.dd != null ? Number(r.dd) : null,
        description: r.description,
        dive_height: r.dive_height,
        completed: r.judges_in >= r.judges_needed,
      }));
      const nextDive = myDives.find(d => !d.completed) || null;
      const remainingDives = myDives.filter(d => !d.completed).length;

      // 3. Standings: same per-dive math as the public scoreboard,
      //    rolled up per competitor. Rank ties share (World Aquatics practice).
      const standRes = await pool.query(
        `WITH ${perDivePointsCte()}, totals AS (
           SELECT competitor_id, SUM(dive_points)::numeric AS total
             FROM per_dive
            GROUP BY competitor_id
         )
         SELECT competitor_id, total::float AS total
           FROM totals
          ORDER BY total DESC NULLS LAST`,
        [eventId],
      );
      const standings = standRes.rows;
      // Ties share rank (World Aquatics practice).
      const ranked = standings.map((s, i) => ({ ...s, _idx: i }));
      let prevTotal = null;
      let prevRank  = 0;
      for (const s of ranked) {
        if (prevTotal !== null && Math.abs(s.total - prevTotal) < 1e-9) {
          s.rank = prevRank;
        } else {
          s.rank = s._idx + 1;
          prevRank  = s.rank;
          prevTotal = s.total;
        }
      }
      const meRow = ranked.find(s => s.competitor_id === entryId);
      const myRank  = meRow ? meRow.rank  : null;
      const myTotal = meRow ? Number(meRow.total) : 0;
      // The field, not just whoever has a total yet. Counting only the
      // ranked rows put "0 divers" on the card until the first score.
      // Reserves aren't in it; a diver who withdrew after scoring still
      // is, they keep their place in the standings.
      const fieldRes = await pool.query(
        `SELECT COUNT(DISTINCT competitor_id)::int AS n
           FROM competitor_dive_lists
          WHERE event_id = $1 AND withdrawn_at IS NULL AND NOT is_reserve`,
        [eventId],
      );
      const totalCompetitors = Math.max(ranked.length, fieldRes.rows[0]?.n || 0);
      const leaderTotal = ranked[0] ? Number(ranked[0].total) : 0;

      // Top three distinct totals: these are the gold/silver/
      // bronze targets. Tied scores at the cut share the medal so
      // the diver-facing math stays accurate even at podium edges.
      const distinctTotals = [];
      for (const s of ranked) {
        if (!distinctTotals.includes(Number(s.total))) {
          distinctTotals.push(Number(s.total));
          if (distinctTotals.length >= 3) break;
        }
      }
      const goldTotal   = distinctTotals[0] ?? null;
      const silverTotal = distinctTotals[1] ?? null;
      const bronzeTotal = distinctTotals[2] ?? null;

      // 4. Catch-up math: mirrors ScoreboardView's
      //    activeProjection. The DD proxy is the diver's NEXT
      //    dive (we know it, whereas the public scoreboard had to
      //    use the active diver's dive as a proxy).
      const numJudges = parseInt(event.number_of_judges) || 5;
      const isSynchro = event.event_type === "synchro_pair";
      // Trim count: 5j drop 1+1, 7j drop 2+2, 9j drop 2+2, 11j drop 3+3.
      function trimCount(n) {
        if (n >= 11) return 3;
        if (n >= 7)  return 2;
        if (n >= 5)  return 1;
        return 0;
      }
      function panelMultiplier(j, sync) {
        if (sync) return 9;
        const drop = trimCount(j);
        return Math.max(1, j - 2 * drop);
      }
      const mult = panelMultiplier(numJudges, isSynchro);
      const ddProxy = nextDive ? nextDive.dd : null;
      const remaining = remainingDives;

      // A place is only "achieved" by a diver with a total of their own.
      // Before the rehearsal caught it, a place nobody held yet (no
      // scores at all, or fewer distinct totals than medals) came back as
      // reached, so a diver who hadn't dived read "in the lead" with all
      // three medals "Already achieved". Now a place nobody holds is null
      // (nothing to chase yet) unless the diver has a total, in which case
      // they're one of the fewer-than-three and do hold it for now.
      function targetFor(targetTotal) {
        const achieved = { gap: 0, needs_avg: 0, possible: true, achieved: true };
        if (targetTotal == null) return meRow ? achieved : null;
        if (meRow && myTotal >= targetTotal) return achieved;
        const gap = targetTotal - myTotal;
        if (!remaining || !ddProxy) {
          return { gap, needs_avg: null, possible: null, achieved: false };
        }
        const raw = gap / (mult * ddProxy * remaining);
        const rounded = Math.ceil(raw * 2) / 2;
        return {
          gap: Number(gap.toFixed(2)),
          needs_avg: rounded,
          possible: raw <= 10,
          achieved: false,
        };
      }

      const targets = {
        gold:   targetFor(goldTotal),
        silver: targetFor(silverTotal),
        bronze: targetFor(bronzeTotal),
      };

      // 5. Queue: who's on the board now, plus how many divers until
      //    me. Pull the live state row + the dive order around me.
      const liveRes = await pool.query(
        "SELECT active_diver_payload FROM event_live_state WHERE event_id = $1",
        [eventId],
      );
      const active = liveRes.rows[0]?.active_diver_payload || null;
      let activeName = null;
      let activeRound = null;
      if (active) {
        activeName  = active.full_name || active.diverName || null;
        activeRound = active.round_number != null ? parseInt(active.round_number) : null;
      }
      // How many dives go before my next one: every dive between the one
      // on the board and mine in dive order (round, then place in the
      // round), plus the one on the board until its panel is in, unless
      // it's mine. Across a round change that's whoever is left in the
      // round on the board and whoever is ahead of me in the next. It used
      // to stop at my own place in the order once the board was a round
      // behind, so a diver 4th in the order read "4 divers" with 3 ahead,
      // and nobody left in the earlier round was counted. Without an
      // active diver it's null, so the SPA renders "Pre-event" instead of
      // a misleading 0.
      let diversUntilMe = null;
      let myPositionInRound = null;
      if (nextDive) {
        const nextRound = nextDive.round_number;
        const meOrderRes = await pool.query(
          `SELECT display_order
             FROM competitor_dive_lists
            WHERE event_id = $1 AND competitor_id = $2 AND round_number = $3`,
          [eventId, entryId, nextRound],
        );
        const myOrder = meOrderRes.rows[0]?.display_order;
        const activeId = active ? (active.competitor_id || active.id) : null;
        if (myOrder != null) {
          myPositionInRound = myOrder;
          if (activeId && activeRound != null && activeRound <= nextRound) {
            const boardRes = await pool.query(
              `SELECT a.display_order AS active_order,
                      (SELECT COUNT(*) FROM scores s
                        WHERE s.event_id = a.event_id AND s.competitor_id = a.competitor_id
                          AND s.round_number = a.round_number
                          AND s.status IS DISTINCT FROM 'redive') >= $6 AS done,
                      (SELECT COUNT(*)::int FROM competitor_dive_lists c
                        WHERE c.event_id = a.event_id
                          AND c.withdrawn_at IS NULL AND NOT c.is_reserve
                          AND c.display_order IS NOT NULL
                          AND (c.round_number, c.display_order) > (a.round_number, a.display_order)
                          AND (c.round_number, c.display_order) < ($4::int, $5::int)) AS between_n
                 FROM competitor_dive_lists a
                WHERE a.event_id = $1 AND a.competitor_id = $2 AND a.round_number = $3`,
              [eventId, activeId, activeRound, nextRound, myOrder, numJudges],
            );
            const board = boardRes.rows[0];
            if (!board || board.active_order == null) {
              // Can't place the dive on the board in the order. A round
              // behind, my own place in mine is the best guess left.
              if (activeRound < nextRound) diversUntilMe = myOrder;
            } else if (activeRound === nextRound && board.active_order >= myOrder) {
              // Mine is the one on the board, or the order's gone past it.
              diversUntilMe = 0;
            } else {
              const onBoard = !board.done && String(activeId) !== String(entryId) ? 1 : 0;
              diversUntilMe = board.between_n + onBoard;
            }
          }
        }
      }

      res.json({
        event: {
          id: event.id,
          name: event.name,
          status: event.status,
          event_type: event.event_type,
          height: event.height,
          total_rounds: event.total_rounds,
          number_of_judges: event.number_of_judges,
          org_name: event.org_name,
          country_code: event.country_code,
        },
        me: {
          competitor_id: entryId,
          full_name: req.user.full_name,
        },
        next_dive: nextDive ? {
          round_number:    nextDive.round_number,
          dive_code:       nextDive.dive_code,
          position:        nextDive.position,
          dd:              nextDive.dd,
          description:     nextDive.description,
          dive_height:     nextDive.dive_height,
        } : null,
        remaining_dives: remaining,
        completed_dives: myDives.length - remaining,
        total_dives:     myDives.length,
        queue: {
          active_diver_name:  activeName,
          active_round:       activeRound,
          divers_until_me:    diversUntilMe,
          my_position_in_round: myPositionInRound,
        },
        standing: {
          rank:               myRank,
          total:              myTotal,
          total_competitors:  totalCompetitors,
          behind_leader:      leaderTotal - myTotal,
        },
        targets,
      });
    } catch (err) {
      console.error("[Meet Day Error]", err.message);
      res.status(500).json({ error: serviceText('Internal server error') });
    }
  });

  // -------------------------------------------------------------
  // SYNCHRO PARTNER CONSENT ENDPOINTS (migration 051)
  //
  // The synchro submit path defers competitor_dive_lists writes
  // until both divers agree. These three endpoints surface the
  // pending state to the invitee and let them respond.
  // -------------------------------------------------------------

  // GET /api/competitor/pending-pairings
  // Pending synchro invites where the caller is the invitee.
  router.get(
    "/api/competitor/pending-pairings",
    verifyToken,
    async (req, res) => {
      try {
        const r = await pool.query(
          `SELECT p.id,
                  p.event_id,
                  p.requester_id,
                  p.created_at,
                  u.full_name AS requester_name,
                  e.name      AS event_name,
                  e.event_type::text AS event_type,
                  e.height    AS event_height
             FROM pending_partner_pairings p
             JOIN users  u ON u.id = p.requester_id
             JOIN events e ON e.id = p.event_id
            WHERE p.partner_id = $1
              AND p.status     = 'pending'
            ORDER BY p.created_at DESC`,
          [req.user.id],
        );
        res.json(r.rows);
      } catch (err) {
        console.error("[Pending Pairings Error]", err.message);
        res.status(500).json({ error: serviceText('Internal server error') });
      }
    },
  );

  // POST /api/competitor/pairings/:id/accept
  // Invitee accepts. Inserts competitor_dive_lists rows for BOTH
  // divers using the requester's stored proposal.
  router.post(
    "/api/competitor/pairings/:id/accept",
    verifyToken,
    requireOrgRole(["diver"]),
    async (req, res) => {
      const pairingId = req.params.id;
      const client    = await pool.connect();
      try {
        await client.query("BEGIN");
        const r = await client.query(
          `SELECT id, event_id, requester_id, partner_id, status, dives
             FROM pending_partner_pairings
            WHERE id = $1
            FOR UPDATE`,
          [pairingId],
        );
        if (!r.rows.length) {
          await client.query("ROLLBACK");
          return res.status(404).json({ error: serviceText('Pairing not found') });
        }
        const pairing = r.rows[0];
        // Only the invitee may accept.
        if (pairing.partner_id !== req.user.id) {
          await client.query("ROLLBACK");
          return res
            .status(403)
            .json({ error: serviceText('Only the invited diver can accept this pairing') });
        }
        if (pairing.status !== "pending") {
          await client.query("ROLLBACK");
          return res
            .status(409)
            .json({ error: serviceText('Pairing already {0}', pairing.status) });
        }
        // Accepting writes both divers' lists, so it has to pass the gate
        // a submit does (Upcoming, entries open, lists not locked).
        // Invites don't expire, and one accepted after the lock or once
        // the meet was Live used to rewrite both entries and delete the
        // divers' other rounds. The invite stays pending, it can still go
        // through if the meet reopens entries.
        const gate = await loadEventForEntries(client, pairing.event_id);
        if (gate.error) {
          await client.query("ROLLBACK");
          return res.status(gate.status).json({ error: gate.error });
        }

        // Flip the row and write both sides in one transaction.
        await client.query(
          `UPDATE pending_partner_pairings
              SET status       = 'accepted',
                  responded_at = NOW()
            WHERE id = $1`,
          [pairingId],
        );
        await writeSynchroBothSides(client, {
          eventId:     pairing.event_id,
          requesterId: pairing.requester_id,
          partnerId:   pairing.partner_id,
          dives:       pairing.dives || [],
        });

        await client.query("COMMIT");

        if (push && typeof push.sendNotification === "function") {
          push.sendNotification([pairing.requester_id], {
            category: "synchro.partner_invite",
            title: noticeText('Synchro partner confirmed'),
            body: noticeText('{0} accepted your pairing request', req.user.full_name || noticeText('Your partner')),
            data: {
              event_id:   pairing.event_id,
              pairing_id: pairing.id,
              kind:       "accepted",
            },
          }).catch((err) =>
            console.error("[synchro] accept push failed", err.message),
          );
        }

        res.json({ ok: true, pairing_id: pairing.id, status: "accepted" });
      } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        if (err.status) {
          return res.status(err.status).json({ error: err.message });
        }
        console.error("[Pairing Accept Error]", err.message);
        res.status(500).json({ error: serviceText('Internal server error') });
      } finally {
        client.release();
      }
    },
  );

  // POST /api/competitor/pairings/:id/decline
  // Invitee declines. No competitor_dive_lists writes; just flip
  // the row's status so the requester can be notified.
  router.post(
    "/api/competitor/pairings/:id/decline",
    verifyToken,
    requireOrgRole(["diver"]),
    async (req, res) => {
      const pairingId = req.params.id;
      try {
        const r = await pool.query(
          `SELECT id, event_id, requester_id, partner_id, status
             FROM pending_partner_pairings
            WHERE id = $1`,
          [pairingId],
        );
        if (!r.rows.length) {
          return res.status(404).json({ error: serviceText('Pairing not found') });
        }
        const pairing = r.rows[0];
        if (pairing.partner_id !== req.user.id) {
          return res
            .status(403)
            .json({ error: serviceText('Only the invited diver can decline this pairing') });
        }
        if (pairing.status !== "pending") {
          return res
            .status(409)
            .json({ error: serviceText('Pairing already {0}', pairing.status) });
        }

        await pool.query(
          `UPDATE pending_partner_pairings
              SET status       = 'declined',
                  responded_at = NOW()
            WHERE id = $1`,
          [pairingId],
        );

        if (push && typeof push.sendNotification === "function") {
          push.sendNotification([pairing.requester_id], {
            category: "synchro.partner_invite",
            title: noticeText('Synchro pairing declined'),
            body: noticeText('{0} declined the pairing', req.user.full_name || noticeText('Your partner')),
            data: {
              event_id:   pairing.event_id,
              pairing_id: pairing.id,
              kind:       "declined",
            },
          }).catch((err) =>
            console.error("[synchro] decline push failed", err.message),
          );
        }

        res.json({ ok: true, pairing_id: pairing.id, status: "declined" });
      } catch (err) {
        console.error("[Pairing Decline Error]", err.message);
        res.status(500).json({ error: serviceText('Internal server error') });
      }
    },
  );

  return router;
};
