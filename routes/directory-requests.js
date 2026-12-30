// Reporting a missing destination never grants the applicant authority.
// Only an independent, live reviewer can grant (or revoke) a club seat.
const express = require("express");
const { withTx } = require("../lib/club-approvals");
const { recordAudit, auditFromReq } = require("../lib/audit");
const { ADMIN_ORG_ID, INDEPENDENT_ORG_ID } = require("../lib/admin-org");
const { safeText } = require("../lib/account-rules");
const { countryByCode } = require("../lib/countries");
const { isUuid, requireUuidParam } = require("../lib/uuid");
const { insertInApp } = require("../lib/notices");
const { noticeText, serviceText } = require("../lib/service-copy");
const { resolveCountryOrg } = require("./auth");
const { member, startMove } = require("./club-changes");

function refuse(status, error = serviceText('Check the destination and your membership before trying again.')) {
  throw Object.assign(new Error(error), { status, refusal: { error } });
}

const unmanaged = `NOT EXISTS (SELECT 1 FROM club_admins ca JOIN users a ON a.id=ca.user_id
  WHERE ca.club_id=c.id AND a.deleted_at IS NULL AND a.suspended_at IS NULL)`;

async function claimTarget(db, user, id) {
  if (user.club_id !== id) refuse(403, serviceText('Forbidden'));
  const { rows: [club] } = await db.query(
    `SELECT c.id, c.name, c.region_id, c.org_id, o.country_code FROM clubs c
       JOIN organisations o ON o.id=c.org_id AND o.status='active'
      WHERE c.id=$1 AND c.org_id=$2 AND c.status='active' FOR UPDATE OF c`,
    [id, user.org_id],
  );
  if (!club) refuse(409);
  // Check in a fresh statement after locking the club. A concurrent seat
  // insert needs a foreign key lock on that row before it can commit.
  if (!(await db.query(`SELECT 1 FROM clubs c WHERE c.id=$1 AND ${unmanaged}`, [id])).rowCount)
    refuse(409, serviceText('This club already has an administrator.'));
  return club;
}

async function clubTarget(db, orgId, regionId, name, create, matchId) {
  // Serialise approvals for the same organisation, including when two
  // members independently report the same missing club.
  const { rows: [org] } = await db.query(
    `SELECT country_code FROM organisations WHERE id=$1 AND id NOT IN ($2,$3)
       AND status='active' FOR NO KEY UPDATE`, [orgId, ADMIN_ORG_ID, INDEPENDENT_ORG_ID],
  );
  if (!org) refuse(400);
  const regions = await db.query("SELECT id FROM regions WHERE org_id=$1 FOR SHARE", [orgId]);
  if ((regionId || regions.rowCount) && !regions.rows.some(r => r.id === regionId)) refuse(400);
  if (matchId != null) {
    if (!isUuid(matchId)) refuse(400);
    const { rows: [existing] } = await db.query(
      `SELECT id FROM clubs WHERE id=$1 AND org_id=$2 AND region_id IS NOT DISTINCT FROM $3::uuid
         AND status='active' FOR SHARE`, [matchId, orgId, regionId],
    );
    if (!existing) refuse(409);
    return existing;
  }
  const match = await db.query(
    `SELECT id, region_id, status FROM clubs WHERE org_id=$1 AND lower(trim(name))=lower($2) FOR SHARE`,
    [orgId, name],
  );
  if (match.rows.some(c => c.status !== "active")) refuse(409, serviceText('A matching club is awaiting approval.'));
  if (match.rowCount) {
    if (!create || match.rowCount !== 1 || match.rows[0].region_id !== regionId) refuse(409);
    return match.rows[0];
  }
  if (!create) return org;
  return (await db.query(
    "INSERT INTO clubs (org_id, name, region_id, status) VALUES ($1,$2,$3,'active') RETURNING id",
    [orgId, name, regionId],
  )).rows[0];
}

async function notify(db, ids, row, title, task = false) {
  await insertInApp(db, ids, {
    category: task ? "club_join_request" : "club_change", title,
    body: noticeText('Review the request on My Profile.'), action_url: "/profile",
    data: { request_id: row.id, kind: row.kind },
  });
}

async function log(db, req, row) {
  await recordAudit(db, {
    ...auditFromReq(req), org_id: row.org_id || row.from_org_id,
    entity_type: "directory_request", entity_id: row.id, action: `directory.${row.kind}.${row.status}`,
    metadata: { user_id: row.user_id, club_id: row.club_id, seat_id: row.seat_id, country_code: row.country_code },
  });
}

async function submit(db, req) {
  const form = req.body || {};
  const user = await member(db, req.user.id);
  const kind = form.kind;
  const note = safeText(form.note, 1500);
  let name = safeText(form.name, 255);
  let orgId = null, regionId = null, clubId = null, code;
  if (kind === "club_claim") {
    if (!isUuid(form.club_id) || !note) refuse(400);
    clubId = form.club_id.toLowerCase();
    const club = await claimTarget(db, user, clubId);
    ({ name, org_id: orgId, region_id: regionId, country_code: code } = club);
  } else {
    if (!name || form.consent !== true) refuse(400);
    if ((await db.query("SELECT 1 FROM club_change_requests WHERE user_id=$1 AND status='pending'", [user.id])).rowCount)
      refuse(409, serviceText('This diver already has an open request'));
    if (kind === "club") {
      if (!isUuid(form.org_id) || (form.region_id != null && !isUuid(form.region_id))) refuse(400);
      orgId = form.org_id.toLowerCase();
      regionId = form.region_id?.toLowerCase() || null;
      code = (await clubTarget(db, orgId, regionId, name, false)).country_code;
    } else if (kind === "federation") {
      const country = countryByCode(form.country_code);
      if (!country) refuse(400);
      code = country.a3;
      const existing = await db.query("SELECT 1 FROM organisations WHERE country_code IN ($1,$2) AND id NOT IN ($3,$4)",
        [code, country.a2, ADMIN_ORG_ID, INDEPENDENT_ORG_ID]);
      if (existing.rowCount) refuse(409);
    } else refuse(400);
  }
  const { rows: [r] } = await db.query(
    `INSERT INTO directory_requests (user_id,from_org_id,from_club_id,kind,name,country_code,org_id,region_id,club_id,note)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT DO NOTHING RETURNING *`,
    [user.id, user.org_id, user.club_id, kind, name, code, orgId, regionId, clubId, note],
  );
  if (!r) refuse(409, serviceText('This diver already has an open request'));
  const reviewers = await db.query("SELECT directory_reviewers($1,$2,$3) AS id", [orgId, regionId, user.id]);
  await notify(db, reviewers.rows.map(a => a.id), r, kind === "club_claim"
    ? noticeText('Claim by {0} needs a decision', user.full_name)
    : kind === "club" ? noticeText('New club waiting for approval: {0}', name)
      : noticeText('New federation awaiting approval: {0}', name), true);
  await log(db, req, r);
  return r;
}

// A club may have changed regions since the claim. Always resolve today's
// reviewer for it. An uncreated club uses the region on the application.
const audience = `directory_reviewers(r.org_id,
  CASE WHEN r.kind='club_claim' THEN c.region_id ELSE r.region_id END, r.user_id)`;

async function decide(db, req, deps) {
  const decision = req.body?.decision;
  if (!["approve", "reject", "cancel", "revoke"].includes(decision)) refuse(400);
  const actor = req.user.id;
  // Lock the user before the request, as on account deletion and transfers.
  await db.query(`SELECT id FROM users WHERE id=(SELECT user_id FROM directory_requests WHERE id=$1)
     FOR NO KEY UPDATE`, [req.params.id]);
  const { rows: [r] } = await db.query("SELECT * FROM directory_requests WHERE id=$1 FOR UPDATE", [req.params.id]);
  if (!r) refuse(404, serviceText('Request not found'));
  const claim = r.kind === "club_claim";
  if (decision === "revoke" ? !claim || r.status !== "approved" || !r.seat_id : r.status !== "pending")
    refuse(409, serviceText('This request has already been decided'));
  if (claim) await db.query("SELECT id FROM clubs WHERE id=$1 FOR UPDATE", [r.club_id]);
  const allowed = decision === "cancel" ? actor === r.user_id : (await db.query(
    `SELECT 1 FROM directory_requests r LEFT JOIN clubs c ON c.id=r.club_id
      WHERE r.id=$1 AND $2 IN (SELECT ${audience})`, [r.id, actor],
  )).rowCount;
  if (!allowed) refuse(403, serviceText('Forbidden'));
  const status = { approve: "approved", reject: "rejected", cancel: "cancelled", revoke: "revoked" }[decision];
  let applicant;
  if (decision === "approve") {
    applicant = await member(db, r.user_id, r.from_org_id);
    if (applicant.club_id !== r.from_club_id) refuse(409);
    if (claim) {
      await claimTarget(db, applicant, r.club_id);
      const seat = await db.query(
        "INSERT INTO club_admins (user_id,club_id,org_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING id",
        [r.user_id, r.club_id, r.org_id],
      );
      if (!seat.rowCount) refuse(409);
      r.seat_id = seat.rows[0].id;
      await deps.bumpClaimsVersion(db, r.user_id);
    } else if (r.kind === "club") {
      r.club_id = (await clubTarget(db, r.org_id, r.region_id, r.name, true, req.body.match_id)).id;
    } else {
      const org = await resolveCountryOrg(db, countryByCode(r.country_code));
      if (!org.id) refuse(409);
      r.org_id = org.id;
    }
  } else if (decision === "revoke") {
    const removed = await db.query("DELETE FROM club_admins WHERE id=$1 AND user_id=$2 AND club_id=$3",
      [r.seat_id, r.user_id, r.club_id]);
    if (!removed.rowCount) refuse(409);
    await deps.bumpClaimsVersion(db, r.user_id);
  }
  const { rows: [saved] } = await db.query(
    `UPDATE directory_requests SET status=$2, decided_by=$3, decided_at=now(), org_id=$4, club_id=$5, seat_id=$6
      WHERE id=$1 RETURNING *`, [r.id, status, actor, r.org_id, r.club_id, decision === "revoke" ? null : r.seat_id],
  );
  if (applicant && !claim) {
    // The reviewer approves the directory record only. Apply the original
    // member's consent without the reviewer's administrative privileges.
    await startMove(db, { user: applicant }, { to_org_id: r.org_id, to_club_id: r.club_id },
      { ...deps, renewConsent: r.kind === "club" && !!req.body.match_id });
  }
  await log(db, req, saved);
  if (decision !== "cancel") await notify(db, [r.user_id], saved, decision === "approve"
    ? noticeText('{0} has been approved', r.name) : decision === "revoke"
      ? noticeText('Your claim on {0} was revoked', r.name) : noticeText('{0} wasn\'t approved', r.name));
  return saved;
}

module.exports = function directoryRouter(deps) {
  const { pool, verifyToken, requireTotpForPrivilegedRoles } = deps;
  const router = express.Router();
  const path = "/api/directory-requests";
  router.param("id", requireUuidParam);
  router.get(path, verifyToken, requireTotpForPrivilegedRoles, async (req, res) => {
    const id = req.user.id;
    const { rows } = await pool.query(
      `SELECT r.id,r.kind,r.name,r.country_code,r.org_id,r.region_id,c.name AS club_name,r.status,r.note,r.user_id,u.full_name,o.name AS org_name,
              rg.name AS region_name, r.created_at
         FROM directory_requests r JOIN users u ON u.id=r.user_id
         LEFT JOIN organisations o ON o.id=r.org_id LEFT JOIN clubs c ON c.id=r.club_id
         LEFT JOIN regions rg ON rg.id=CASE WHEN r.kind='club_claim' THEN c.region_id ELSE r.region_id END
        WHERE r.user_id=$1 OR ((r.status='pending' OR (r.kind='club_claim' AND r.status='approved' AND r.seat_id IS NOT NULL))
          AND $1 IN (SELECT ${audience})) ORDER BY r.created_at DESC`, [id],
    );
    const { rows: [club] } = await pool.query(
      `SELECT c.id,c.name FROM clubs c JOIN users u ON u.club_id=c.id AND u.org_id=c.org_id
        WHERE u.id=$1 AND c.status='active' AND ${unmanaged}
          AND NOT EXISTS (SELECT 1 FROM directory_requests d WHERE d.club_id=c.id AND d.status='pending' AND d.kind='club_claim')`,
      [id],
    );
    res.json({ mine: rows.filter(r => r.user_id === id), review: rows.filter(r => r.user_id !== id), claimable: club || null });
  });
  function write(handler) {
    return async (req, res) => {
      try {
        const row = await withTx(pool, db => handler(db, req, deps));
        res.status(req.params.id ? 200 : 201).json(row);
      } catch (err) {
        if (err.refusal) return res.status(err.status).json(err.refusal);
        throw err;
      }
    };
  }
  router.post(path, verifyToken, requireTotpForPrivilegedRoles, write(submit));
  router.post(`${path}/:id/decision`, verifyToken, requireTotpForPrivilegedRoles, write(decide));
  return router;
};
