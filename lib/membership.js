// Membership and role grants are separate. An independent account uses
// this internal scope for personal roles until a federation accepts it.
const { ADMIN_ORG_ID, INDEPENDENT_ORG_ID } = require("./admin-org");
const { insertInApp } = require("./notices");
const { noticeText, serviceText } = require("./service-copy");
const { recordAudit } = require("./audit");
const { reviewersFor } = require("./role-requests");

// Only an active administrator of this destination can decide. Even if
// a staff account has a legacy local seat, it cannot review membership.
async function membershipAdminIds(db, orgId, clubId = null) {
  const { rows } = await db.query(
    `SELECT u.id FROM users u
      WHERE u.org_id=$1 AND u.deleted_at IS NULL AND u.suspended_at IS NULL AND NOT u.is_system_admin
        AND CASE WHEN $2::uuid IS NULL THEN EXISTS (
          SELECT 1 FROM user_org_roles r WHERE r.user_id=u.id AND r.org_id=$1 AND r.role='org_admin'
        ) ELSE EXISTS (
          SELECT 1 FROM club_admins ca WHERE ca.user_id=u.id AND ca.club_id=$2 AND ca.org_id=$1
        ) END`, [orgId, clubId],
  );
  return rows.map(r => r.id);
}

function unavailable() {
  return Object.assign(new Error("Membership destination unavailable"), {
    status: 409, refusal: { error: serviceText('Organisation not found or not yet active') },
  });
}

// An empty list is an automatic decision only after validating the
// destination. A failed lookup must never waive an approval requirement.
async function reviewers(db, { orgId, clubId = null, initial = false, memberId }) {
  const { rows: [org] } = await db.query(
    `SELECT auto_approve_registrations, auto_approve_transfers FROM organisations
      WHERE id = $1 AND status = 'active' AND id NOT IN ($2,$3) FOR SHARE`,
    [orgId, ADMIN_ORG_ID, INDEPENDENT_ORG_ID],
  );
  if (!org) throw unavailable();
  if (clubId) {
    const { rows: [club] } = await db.query(
      "SELECT auto_approve_members FROM clubs WHERE id = $1 AND org_id = $2 AND status = 'active' FOR SHARE",
      [clubId, orgId],
    );
    if (!club) throw unavailable();
    if (club.auto_approve_members) return [];
  } else {
    if (initial ? org.auto_approve_registrations : org.auto_approve_transfers) return [];
  }
  const ids = await membershipAdminIds(db, orgId, clubId);
  const other = ids.filter((id) => id !== memberId);
  if (ids.length && !other.length) throw Object.assign(new Error("Self review"), {
    status: 409, refusal: { error: serviceText('Another administrator must review this request.') },
  });
  return other;
}

async function notifyReviewers(db, row, reviewerIds) {
  const { rows: [user] } = await db.query("SELECT full_name FROM users WHERE id = $1", [row.user_id]);
  await insertInApp(db, reviewerIds, {
    category: "club_join_request",
    title: row.kind === "club_change" ? noticeText('{0} wants to join your club', user.full_name)
      : noticeText('{0} wants to join your federation', user.full_name),
    body: noticeText('Review the membership request on your profile.'),
    action_url: "/profile", data: { request_id: row.id, kind: row.kind },
  });
}

async function queueClub(db, { userId, orgId, clubId, reviewerIds }) {
  const { rows: [request] } = await db.query(
    `INSERT INTO club_change_requests (user_id, from_org_id, to_org_id, to_club_id, requested_by, diver_confirmed_at)
     VALUES ($1,$2,$2,$3,$1,now()) RETURNING *`, [userId, orgId, clubId],
  );
  await notifyReviewers(db, request, reviewerIds);
  return request;
}

// Called once on proof of email. A waiting registration cannot be
// reviewed or generate a task before this point.
async function confirmRegistration(db, userId) {
  const { rows: [request] } = await db.query(
    `UPDATE club_change_requests SET diver_confirmed_at = now()
      WHERE initial_registration AND user_id = $1 AND status = 'pending'
        AND diver_confirmed_at IS NULL RETURNING *`, [userId],
  );
  if (!request) return;
  const ids = await membershipAdminIds(db, request.to_org_id, request.kind === "club_change" ? request.to_club_id : null);
  await notifyReviewers(db, request, ids);
}

// Pending roles live outside the destination until membership is real.
// Never carry a role application to a different country after a decline.
async function acceptInitial(db, { userId, orgId }) {
  const moved = await db.query(
    "UPDATE users SET org_id = $2, club_id = NULL WHERE id = $1 AND org_id = $3 AND email_verified_at IS NOT NULL AND deleted_at IS NULL AND suspended_at IS NULL",
    [userId, orgId, INDEPENDENT_ORG_ID],
  );
  if (!moved.rowCount) throw unavailable();
  await db.query(
    "UPDATE user_org_roles SET org_id = $2 WHERE user_id = $1 AND org_id = $3 AND role IN ('spectator','diver')",
    [userId, orgId, INDEPENDENT_ORG_ID],
  );
  const { rows } = await db.query(
    `UPDATE role_requests rr SET org_id = $2 WHERE user_id = $1 AND org_id = $3 AND status = 'pending'
       AND EXISTS (SELECT 1 FROM club_change_requests cr WHERE cr.user_id = $1 AND cr.to_org_id = $2
         AND cr.initial_registration AND cr.status = 'pending') RETURNING requested_role`,
    [userId, orgId, INDEPENDENT_ORG_ID],
  );
  for (const { requested_role: role } of rows) {
    const { recipients } = await reviewersFor(db, userId, orgId, role);
    await insertInApp(db, recipients.map((r) => r.id), {
      category: "role_request", title: noticeText('Role request awaiting review'),
      body: noticeText('A new member has requested a role.'), action_url: "/users",
    });
  }
  await recordAudit(db, { actor_id: userId, entity_id: userId, entity_type: "user", org_id: orgId,
    action: "user.membership_accepted" });
}

module.exports = { INDEPENDENT_ORG_ID, membershipAdminIds, reviewers, queueClub, notifyReviewers, confirmRegistration, acceptInitial };
