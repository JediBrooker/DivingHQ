// History preferences and earlier event permissions are separate. No role,
// including a coaching or administration role, implies parental responsibility.
const { recordAudit } = require("../lib/audit");
const express = require("express");
const { isUuid } = require("../lib/uuid");
const { age, permissionSql, canPublishSql, protectedSql } = require("../lib/result-privacy");
const { EVENT_DATE } = require("../db/queries");

const subjects = `SELECT u.id, u.full_name, u.results_hidden, u.history_hidden,
  COALESCE(u.history_hidden_by=$1 OR (u.id=$1 AND ${age("u")}>=18),false) AS may_restore,
  ${age("u")} AS years,
  u.id=$1 AS self, link.id AS authority
  FROM users u
  LEFT JOIN guardians link ON link.guardian_user_id=$1 AND link.dependent_user_id=u.id
    AND link.status='approved' AND link.org_id=u.org_id
  WHERE u.deleted_at IS NULL AND (u.id=$1 OR (link.id IS NOT NULL AND ${age("u")}<18
    AND EXISTS(SELECT 1 FROM users parent WHERE parent.id=$1 AND ${age("parent")}>=18)))`;
const entries = `WITH permitted AS (${subjects}),
  roster AS (
    SELECT c.event_id, v.id AS diver_id,
      bool_or(NOT c.is_reserve AND c.withdrawn_at IS NULL) AS competing
    FROM permitted v JOIN competitor_dive_lists c ON (v.id=c.competitor_id OR v.id=c.partner_id)
    GROUP BY c.event_id,v.id
  )
  SELECT e.id AS event_id, e.name AS event_name, u.id AS diver_id, v.self,
     v.authority, ${canPublishSql} AS published, p.expires_at,
     CASE WHEN v.years<15 THEN (u.date_of_birth + interval '15 years') AT TIME ZONE 'UTC'
          WHEN v.years<18 THEN (u.date_of_birth + interval '18 years') AT TIME ZONE 'UTC'
     END AS authority_end,
     COALESCE(r.competing AND NOT u.results_hidden AND
       ((v.self AND v.years>=15) OR (v.authority IS NOT NULL AND v.years<15)),false) AS may_publish
  FROM roster r JOIN users u ON u.id=r.diver_id JOIN permitted v ON v.id=u.id
  JOIN events e ON e.id=r.event_id
  ${permissionSql}
  WHERE e.legacy_result_privacy AND ${protectedSql("u", EVENT_DATE)} AND NOT COALESCE(e.is_rehearsal,false)
    AND (r.competing OR ${canPublishSql})`;

module.exports = function privacyRoutes({ pool, verifyToken, requireSystemAdmin, onChange }) {
  const router = express.Router();
  router.use(["/api/privacy", "/api/admin/privacy"], (_req, res, next) => {
    res.set("Cache-Control", "private, no-store");
    next();
  });
  router.get("/api/privacy", verifyToken, async (req, res) => {
    const args = [req.user.id];
    const people = await pool.query(`SELECT id,full_name,results_hidden,history_hidden,
      (years<18 OR history_hidden) AS history_available, may_restore FROM (${subjects}) s`, args);
    const choices = await pool.query(
      `SELECT event_id,event_name,diver_id,published,may_publish,
      CASE WHEN published THEN expires_at END AS expires_at FROM (${entries}) choices ORDER BY event_name`,
      args,
    );
    const requests = await pool.query(
      `SELECT subject_id,kind,submitted_at,resolved_at,outcome
      FROM privacy_requests WHERE requester_id=$1 ORDER BY submitted_at DESC LIMIT 50`,
      args,
    );
    res.json({ people: people.rows, choices: choices.rows, requests: requests.rows });
  });

  router.put("/api/privacy/history/:diver", verifyToken, async (req, res) => {
    const { diver } = req.params;
    const { hidden, acknowledged } = req.body || {};
    if (!isUuid(diver) || typeof hidden !== "boolean" || (!hidden && acknowledged !== true))
      return res.sendStatus(400);
    // Don't transfer an existing hold to another caller. A parent who loses
    // their link can't lift it, and it never overrides an emergency block.
    const saved = await pool.query(
      `UPDATE users u SET history_hidden=$3,
              history_hidden_by=CASE WHEN $3 THEN $1::uuid END
         FROM (${subjects}) s
        WHERE u.id=$2 AND u.id=s.id AND NOT u.results_hidden
          AND (($3 AND s.years<18 AND NOT u.history_hidden)
            OR (NOT $3 AND u.history_hidden AND
                (u.history_hidden_by=$1 OR (s.self AND s.years>=18))))
        RETURNING u.org_id`,
      [req.user.id, diver, hidden],
    );
    if (!saved.rowCount) return res.sendStatus(403);
    await recordAudit(pool, {
      actor_id: req.user.id, org_id: saved.rows[0].org_id,
      action: hidden ? "privacy.history_hidden" : "privacy.history_restored",
      entity_type: "user", entity_id: diver,
    });
    await onChange?.(null, diver, { historyOnly: true });
    res.json({ ok: true });
  });

  router.put("/api/privacy/results/:event/:diver", verifyToken, async (req, res) => {
    const { event, diver } = req.params;
    const { publish, acknowledged } = req.body || {};
    if (!isUuid(event) || !isUuid(diver) || typeof publish !== "boolean" || (publish && acknowledged !== true))
      return res.sendStatus(400);
    // Authorisation and the new decision are one statement, including a
    // fresh check that the subject actually entered this particular event.
    const write = await pool.query(
      `
      INSERT INTO result_permissions(event_id,diver_id,actor_id,guardian_id,publish,basis,expires_at)
      SELECT event_id,diver_id,$1,authority,$4,
        CASE WHEN NOT $4 THEN 'withdrawal' WHEN self THEN 'self' ELSE 'guardian' END,
        CASE WHEN $4 THEN LEAST(now()+interval '1 year',authority_end) END
      FROM (${entries}) choices WHERE event_id=$2 AND diver_id=$3 AND (NOT $4 OR
        (may_publish AND NOT EXISTS (SELECT FROM users WHERE id=$3 AND history_hidden)))`,
      [req.user.id, event, diver, publish],
    );
    if (!write.rowCount) return res.sendStatus(403);
    await onChange?.(event, diver);
    res.json({ ok: true });
  });

  router.post("/api/privacy/requests", verifyToken, async (req, res) => {
    const { subject, kind } = req.body || {};
    if (!isUuid(subject) || !["hide", "correct", "access", "destroy"].includes(kind))
      return res.sendStatus(400);
    // A safety request immediately overrides all publication decisions.
    // Destruction and correction require review. No free text or documents.
    const record = await pool.query(
      `WITH who AS (${subjects}), eligible AS (
        SELECT id FROM who WHERE id=$2
      ), safety AS (
        UPDATE users SET results_hidden=true
        WHERE id IN (SELECT id FROM eligible) AND $3='hide'
      ), created AS (
        INSERT INTO privacy_requests(subject_id,requester_id,kind)
          SELECT id,$1,$3 FROM eligible ON CONFLICT DO NOTHING RETURNING id
      ) SELECT id FROM eligible`,
      [req.user.id, subject, kind],
    );
    if (!record.rowCount) return res.sendStatus(403);
    if (kind === "hide") await onChange?.(null, subject);
    res.status(201).json({ ok: true });
  });

  // A safeguarding officer can suppress an identity across every event.
  // Restoring normal defaults is a separate verified action. Old grants
  // were expired by the trigger and cannot be resurrected.
  router.put("/api/admin/privacy/visibility/:id", requireSystemAdmin, async (req, res) => {
    const { hidden, verified } = req.body || {};
    if (!isUuid(req.params.id) || typeof hidden !== "boolean" || verified !== true) return res.sendStatus(400);
    const updated = await pool.query(
      `UPDATE users SET results_hidden=$2
      WHERE id=$1 AND deleted_at IS NULL AND results_hidden IS DISTINCT FROM $2 RETURNING org_id`,
      [req.params.id, hidden],
    );
    if (!updated.rowCount) return res.sendStatus(409);
    await recordAudit(pool, {
      actor_id: req.user.id,
      org_id: updated.rows[0].org_id,
      action: hidden ? "privacy.suppressed" : "privacy.defaults_restored",
      entity_type: "user",
      entity_id: req.params.id,
    });
    await onChange?.(null, req.params.id);
    res.json({ ok: true });
  });

  router.get("/api/admin/privacy", requireSystemAdmin, async (req, res) => {
    const queue = await pool.query(`
      SELECT q.id,q.kind,q.subject_id,q.submitted_at,q.submitted_at+interval '30 days' AS due_at,
        u.full_name,r.full_name AS requested_by,r.email AS contact
      FROM privacy_requests q JOIN users u ON u.id=q.subject_id
      LEFT JOIN users r ON r.id=q.requester_id WHERE q.resolved_at IS NULL ORDER BY q.submitted_at`);
    if (queue.rowCount)
      await recordAudit(pool, {
        actor_id: req.user.id,
        action: "privacy.reviewed_queue",
        entity_type: "privacy",
        metadata: { count: queue.rowCount },
      });
    res.json(queue.rows);
  });
  router.post("/api/admin/privacy/:id", requireSystemAdmin, async (req, res) => {
    const { outcome, notified } = req.body || {};
    if (!isUuid(req.params.id) || !["completed", "declined"].includes(outcome) || notified !== true)
      return res.sendStatus(400);
    const done = await pool.query(
      `UPDATE privacy_requests SET outcome=$2,resolved_by=$3,resolved_at=now()
      WHERE id=$1 AND resolved_at IS NULL`,
      [req.params.id, outcome, req.user.id],
    );
    if (!done.rowCount) return res.sendStatus(404);
    res.json({ ok: true });
  });
  return router;
};
