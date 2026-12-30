const { serviceText } = require('../lib/service-copy.js');
// Event-staff routes: managers (people who can drive an event)
// and judges (panel members) for a specific event, plus the
// per-judge "what events am I on?" lookup.
//
//   GET    /api/events/:id/managers             list event managers
//   POST   /api/events/:id/managers             add manager
//   DELETE /api/events/:id/managers/:userId     remove manager
//   GET    /api/events/:eventId/judges          panel for this event
//   POST   /api/events/:id/judges               replace panel (ordered)
//   GET    /api/events/:eventId/my-judge-number this judge's panel position
//   GET    /api/events/:eventId/dive-scores     scores already in for one dive
//   GET    /api/judge/my-events                 events this judge sits on
//
// Mounted via:
//   app.use(require('./routes/event-staff')({ … }))

const express = require("express");
const { PARTICIPATING_FEDERATIONS } = require("../lib/event-visibility");
const { isUuid } = require("../lib/uuid");
const { storedDiveScores } = require("../lib/dive-scores");

module.exports = function createEventStaffRouter({
  pool,
  requireOrgRole,
  requireMeetEditor,
  requireEventManager,
  ensureEventOrgGate,
  isInSameOrg,
  requireRoleOrEventDelegate,   // optional, migration 087
}) {
  if (!pool) throw new Error("createEventStaffRouter requires { pool, … }");
  const router = express.Router();

  // -------- Event managers --------
  // Event delegates (a club admin running their own club's meet) need
  // to see who else manages it, they can already add and remove people
  // through requireEventManager below.
  const requireManagerViewer = requireRoleOrEventDelegate
    ? requireRoleOrEventDelegate(["org_admin", "meet_manager"], (req) => req.params.id)
    : requireMeetEditor;

  router.get("/api/events/:id/managers", requireManagerViewer, async (req, res) => {
    try {
      if (!(await ensureEventOrgGate(req, res, "id"))) return;
      const r = await pool.query(
        `SELECT u.id, u.full_name, u.username, em.added_at
         FROM event_managers em JOIN users u ON em.user_id = u.id
         WHERE em.event_id = $1`,
        [req.params.id],
      );
      res.json(r.rows);
    } catch (err) {
      res.status(500).json({ error: serviceText('Internal server error') });
    }
  });

  router.post("/api/events/:id/managers", requireEventManager(), async (req, res) => {
    const { user_id } = req.body || {};
    try {
      // The user being added has to be in the same org as the event.
      // Stops a meet manager from elevating a foreign-org user into
      // a managerial role on this event.
      if (!(await isInSameOrg(pool, req.event.org_id, user_id, "users"))) {
        return res.status(400).json({ error: serviceText('User is not in this event\'s organisation') });
      }
      await pool.query(
        "INSERT INTO event_managers (event_id, user_id, added_by) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING",
        [req.params.id, user_id, req.user.id],
      );
      res.json({ message: serviceText('Manager added') });
    } catch (err) {
      res.status(500).json({ error: serviceText('Internal server error') });
    }
  });

  router.delete("/api/events/:id/managers/:userId", requireEventManager(), async (req, res) => {
    try {
      await pool.query(
        "DELETE FROM event_managers WHERE event_id=$1 AND user_id=$2",
        [req.params.id, req.params.userId],
      );
      res.json({ message: serviceText('Manager removed') });
    } catch (err) {
      res.status(500).json({ error: serviceText('Internal server error') });
    }
  });

  // -------- Judge panel --------
  // Tuple repeated once here, but kept explicit since we don't
  // reuse it elsewhere in this file.
  const requireMeetController = requireRoleOrEventDelegate
    ? requireRoleOrEventDelegate(["org_admin", "meet_manager", "referee"], (req) => req.params.eventId)
    : requireOrgRole(["org_admin", "meet_manager", "referee"]);

  router.get("/api/events/:eventId/judges", requireMeetController, async (req, res) => {
    try {
      if (!(await ensureEventOrgGate(req, res, "eventId"))) return;
      // Joined to users so the Control Room can label each judge
      // tile with the actual person's name (helps the meet referee
      // chase down a slow submitter without checking the org panel
      // separately).
      const r = await pool.query(
        `SELECT ej.judge_id, ej.judge_number, u.full_name
         FROM event_judges ej
         JOIN users u ON u.id = ej.judge_id
         WHERE ej.event_id = $1
         ORDER BY ej.judge_number ASC`,
        [req.params.eventId],
      );
      res.json(r.rows);
    } catch (err) {
      res.status(500).json({ error: serviceText('Internal server error') });
    }
  });

  // Replace the entire panel for an event. Body: { judgeIds: [<uuid>, …] }
  // The position of each judge in the array becomes their 1-based
  // judge_number. This is atomic, partial replacements would leave
  // the panel in an unknown shape.
  router.post("/api/events/:id/judges", requireEventManager(), async (req, res) => {
    const { judgeIds } = req.body || {};
    if (!Array.isArray(judgeIds)) {
      return res.status(400).json({ error: serviceText('judgeIds must be an array') });
    }
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      // Cache the participating-orgs list once so we're not firing
      // a query per judge. Empty result means a domestic event.
      const partOrgs = await client.query(
        `SELECT org_id FROM ${PARTICIPATING_FEDERATIONS} epo WHERE event_id = $1`,
        [req.params.id],
      );
      const allowedOrgs = new Set([
        req.event.org_id,
        ...partOrgs.rows.map(r => r.org_id),
      ]);
      // Each judge has to (1) hold the `judge` role in their home
      // org and (2) belong to the host org or a participating
      // federation. The role-row check was previously missing, so
      // a meet manager could shove any user_id from an allowed org
      // into event_judges (org_admin, diver, spectator, you name
      // it). The socket-layer score-submit handler re-checks
      // anyway, so this gap never enabled scoring fraud, but it did
      // break panel-completeness checks and audit clarity.
      //
      // Single batched query (instead of the previous N round-trips)
      // returns the org_id only for users who actually hold the
      // judge role.
      const judgeRows = await client.query(
        `SELECT u.id, u.org_id
           FROM users u
           JOIN user_org_roles r
             ON r.user_id = u.id AND r.org_id = u.org_id
            AND r.role IN ('judge','referee')
          WHERE u.id = ANY($1::uuid[])`,
        [judgeIds],
      );
      const judgeOrgs = new Map(judgeRows.rows.map(r => [r.id, r.org_id]));
      for (const jid of judgeIds) {
        const orgId = judgeOrgs.get(jid);
        if (!orgId) {
          await client.query("ROLLBACK");
          return res.status(400).json({
            error: serviceText('Each judge must hold the judge role in their federation'),
          });
        }
        if (!allowedOrgs.has(orgId)) {
          await client.query("ROLLBACK");
          return res.status(400).json({
            error: serviceText('Each judge must be from the host org or a participating federation. Add the judge\'s federation via Federations… first.'),
          });
        }
      }
      await client.query("DELETE FROM event_judges WHERE event_id = $1", [
        req.params.id,
      ]);
      for (let i = 0; i < judgeIds.length; i++) {
        await client.query(
          "INSERT INTO event_judges (event_id, judge_id, judge_number) VALUES ($1,$2,$3)",
          [req.params.id, judgeIds[i], i + 1], // 1-based judge number
        );
      }
      await client.query("COMMIT");
      res.json({ message: serviceText('Judges assigned') });
    } catch (err) {
      await client.query("ROLLBACK");
      res.status(500).json({ error: serviceText('Internal server error') });
    } finally {
      client.release();
    }
  });

  // -------- Per-judge views --------
  // Returns this judge's assigned number for a specific event.
  router.get("/api/events/:eventId/my-judge-number", requireOrgRole(["judge"]), async (req, res) => {
    try {
      const r = await pool.query(
        "SELECT judge_number FROM event_judges WHERE event_id = $1 AND judge_id = $2",
        [req.params.eventId, req.user.id],
      );
      if (!r.rows.length)
        return res.status(404).json({ error: serviceText('Not assigned to this event') });
      res.json({ judge_number: r.rows[0].judge_number });
    } catch (err) {
      res.status(500).json({ error: serviceText('Internal server error') });
    }
  });

  // The scores already in for one dive, for the judge screen to put
  // back after a reload or a reconnect. Without it a judge who'd scored
  // came back to an open keypad and an empty tile, and one tap sent a
  // second, different score over the first. Only a judge with a seat on
  // this panel gets an answer (a sysadmin too, same as submit_score). The
  // event room's score_received broadcasts carry these same numbers live,
  // so nothing new leaves here. What counts as "in" is lib/dive-scores,
  // shared with the spectator scoreboard's get_active_diver reply.
  router.get("/api/events/:eventId/dive-scores", requireOrgRole(["judge"]), async (req, res) => {
    const { eventId } = req.params;
    const competitorId = req.query.competitor_id;
    const round = Number(req.query.round_number);
    if (!isUuid(eventId)) return res.status(404).json({ error: serviceText('Not assigned to this event') });
    if (!isUuid(competitorId) || !Number.isInteger(round) || round < 1) {
      return res.status(400).json({ error: serviceText('competitor_id and round_number are required') });
    }
    try {
      const seat = await pool.query(
        "SELECT judge_number FROM event_judges WHERE event_id = $1 AND judge_id = $2",
        [eventId, req.user.id],
      );
      if (!seat.rows.length) return res.status(404).json({ error: serviceText('Not assigned to this event') });
      res.json({
        judge_number: seat.rows[0].judge_number,
        scores: await storedDiveScores(pool, { eventId, competitorId, roundNumber: round }),
      });
    } catch (err) {
      console.error("[Dive Scores Error]", err.message);
      res.status(500).json({ error: serviceText('Internal server error') });
    }
  });

  // Event-scoped judge picker: host org's judges plus every
  // participating federation's judges. The standard /api/judges
  // endpoint stays org-scoped (it's used by the legacy
  // AssignJudgesView from before international meets existed);
  // this one is the event-aware replacement that the assignment UI
  // consults when an international meet is being staffed.
  router.get("/api/events/:id/eligible-judges", requireEventManager(), async (req, res) => {
    try {
      const r = await pool.query(
        `SELECT u.id, u.full_name,
                u.org_id, o.name AS org_name, o.country_code
           FROM users u
           JOIN user_org_roles uor
             ON uor.user_id = u.id AND uor.org_id = u.org_id AND uor.role = 'judge'
           JOIN organisations o ON o.id = u.org_id
          WHERE u.org_id IN (
                  SELECT org_id FROM events WHERE id = $1
                  UNION
                  SELECT org_id FROM ${PARTICIPATING_FEDERATIONS} epo WHERE event_id = $1
                )
          ORDER BY o.name ASC, u.full_name ASC`,
        [req.params.id],
      );
      res.json(r.rows);
    } catch (err) {
      console.error("[Eligible Judges Error]", err.message);
      res.status(500).json([]);
    }
  });

  router.get("/api/judge/my-events", requireOrgRole(["judge"]), async (req, res) => {
    try {
      const r = await pool.query(
        `SELECT e.id, e.name, e.number_of_judges, e.total_rounds, e.status,
                e.meet_id, m.name AS meet_name
         FROM events e JOIN event_judges ej ON e.id = ej.event_id
         LEFT JOIN meets m ON m.id = e.meet_id
         WHERE ej.judge_id = $1 ORDER BY e.created_at DESC`,
        [req.user.id],
      );
      res.json(r.rows);
    } catch (err) {
      res.status(500).json({ error: serviceText('Internal server error') });
    }
  });

  return router;
};
