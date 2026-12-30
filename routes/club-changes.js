// A club decides who joins it. Federation transfers need the member's
// consent and the receiving federation's decision. Old source stamps are
// retained for history only (migrations 057 and 117).
const { joinNotice, noticeText, serviceText } = require("../lib/service-copy");
const express = require("express");
const { recordAudit, auditFromReq } = require("../lib/audit");
const notices = require("../lib/notices");
const { isOrgAdminOf, liveAdminIds, liveOrgAdminIds, orgAdminHold, lastOrgAdminRefusal } = require("../lib/admin-rows");
const { isUuid, requireUuidParam } = require("../lib/uuid");

const { ADMIN_ORG_ID } = require("../lib/admin-org");
const { INDEPENDENT_ORG_ID, membershipAdminIds, reviewers, queueClub, acceptInitial, notifyReviewers } = require("../lib/membership");

// Best-effort inbox notification, never aborts the parent tx.
// 'club_change' is the outcome (approved, declined, a link closed) and
// files under Operations in the inbox; 'club_join_request' is someone
// waiting on the reader to decide, and lands under Action required.
//
// Every call runs on the request's transaction client, where a
// try/catch alone isn't enough: one failed INSERT aborts the whole
// transaction, and the COMMIT after it quietly rolls back instead. A
// transfer used to report "approved" while nothing had moved. Hence the
// savepoint. insertInApp cuts the title to fit notifications.title as
// well, since a club's name on its own can be longer than that.
async function notify(db, userIds, { category = "club_change", ...note }) {
  if (!userIds.length) return;
  try {
    await db.query("SAVEPOINT club_change_notify");
    await notices.insertInApp(db, userIds, { category, ...note });
    await db.query("RELEASE SAVEPOINT club_change_notify");
  } catch (err) {
    await db.query("ROLLBACK TO SAVEPOINT club_change_notify");
    console.error("[club-change] notify failed:", err.message);
  }
}

// Guardian authority is scoped to one federation: guardians.org_id, and
// routes/payments.js validates the link against the caller's org before
// it will read or pay anything on a dependent's behalf. So a transfer
// has to close the links the mover leaves behind, in either role. A
// parent whose child moves federations has no standing in the new one
// until they ask for it there and an admin approves; leaving the row
// approved-but-pinned-to-the-old-org left the child sitting in the
// parent's "Paying for" picker while every action against them failed.
//
// Returns the ids of whoever lost a link, so they can be told.
async function revokeGuardianLinks(client, userId, reviewedBy) {
  const gone = await client.query(
    `UPDATE guardians
        SET status = 'revoked', reviewed_by = $2, reviewed_at = now()
      WHERE (guardian_user_id = $1 OR dependent_user_id = $1)
        AND status IN ('pending', 'approved')
      RETURNING id, guardian_user_id, dependent_user_id`,
    [userId, reviewedBy],
  );
  return gone.rows;
}

// Admin seats belong to the org they were handed out in. The checks
// that honour them (isEventDelegate, requireClubAdmin, the claim votes)
// match a seat against the club's or event's org, and both of those are
// still the old one, so someone who transferred away kept running their
// old club's meets from the new federation. Club and region seats in
// any other org go, and so do their event manager seats there.
// A club_change within one org leaves them alone: running a club has
// never depended on being a member of it.
async function dropSeatsLeftBehind(client, userId, toOrgId) {
  const clubs = await client.query(
    `DELETE FROM club_admins ca USING clubs c
      WHERE c.id = ca.club_id AND ca.user_id = $1 AND ca.org_id <> $2
      RETURNING ca.club_id AS id, c.name, ca.org_id`,
    [userId, toOrgId],
  );
  const regions = await client.query(
    `DELETE FROM region_admins ra USING regions rg
      WHERE rg.id = ra.region_id AND ra.user_id = $1 AND ra.org_id <> $2
      RETURNING ra.region_id AS id, rg.name, ra.org_id`,
    [userId, toOrgId],
  );
  const events = await client.query(
    `DELETE FROM event_managers em USING events e
      WHERE e.id = em.event_id AND em.user_id = $1 AND e.org_id <> $2
      RETURNING em.event_id AS id, e.name`,
    [userId, toOrgId],
  );
  return { clubs: clubs.rows, regions: regions.rows, events: events.rows };
}

// Whoever's still running a club or region the mover just left. If
// nobody is, its federation's admins, or DivingHQ where there isn't one,
// so a club with no admin doesn't just sit there unnoticed.
async function whoIsLeft(client, scope, row) {
  const left = await liveAdminIds(client, scope, row.id);
  if (left.length) return { ids: left, orphaned: false };
  const orgAdmins = await liveOrgAdminIds(client, row.org_id);
  if (orgAdmins.length) return { ids: orgAdmins, orphaned: true };
  const sys = (await client.query(
    "SELECT id FROM users WHERE is_system_admin AND deleted_at IS NULL AND suspended_at IS NULL",
  )).rows.map((x) => x.id);
  return { ids: sys, orphaned: true };
}

// The membership helpers throw one of these to refuse a move outright. The
// route's catch has already rolled back, it just answers with the body.
function refusal(status, body) {
  const err = new Error(body.error);
  err.status = status;
  err.refusal = body;
  return err;
}

// Apply a completed move between federations. The independent account
// has no federation to leave and uses acceptInitial instead.
async function transfer(client, r, req, fullName) {
  const hold = await orgAdminHold(client, r.from_org_id, r.user_id);
  if (hold) throw refusal(409, lastOrgAdminRefusal(hold, { self: r.user_id === req.user.id }));
  await client.query("UPDATE users SET org_id = $1, club_id = NULL WHERE id = $2", [r.to_org_id, r.user_id]);
  const seats = await dropSeatsLeftBehind(client, r.user_id, r.to_org_id);
  // A stale destination grant is not proof of a role. Rebuild only the
  // portable roles the member actually held in the federation they left.
  const droppedRoles = (await client.query(
    `DELETE FROM user_org_roles WHERE user_id = $1 RETURNING org_id, role::text AS role`,
    [r.user_id],
  )).rows;
  for (const d of droppedRoles) {
    await client.query(
      `INSERT INTO role_audit_log (user_id, org_id, role, action, actor_id, note)
       VALUES ($1, $2, $3, 'revoked', $4, 'transferred to another federation')`,
      [r.user_id, d.org_id, d.role, req.user.id],
    );
  }
  // A role request still waiting back in the old org would put one of
  // those rows straight back the day an admin there approved it. They
  // go with the move, same as the roles.
  const closedRoleRequests = (await client.query(
    `UPDATE role_requests SET status = 'rejected', reviewed_by = $2, reviewed_at = now()
      WHERE user_id = $1 AND status = 'pending' AND org_id <> $3`,
    [r.user_id, req.user.id, r.to_org_id],
  )).rowCount;
  const portable = droppedRoles.filter(d => d.org_id === r.from_org_id && ["spectator", "diver"].includes(d.role));
  if (!portable.length) portable.push({ role: "spectator" });
  for (const { role } of portable) {
    await client.query(
      `WITH grant_row AS (
         INSERT INTO user_org_roles (user_id, org_id, role, granted_by)
         VALUES ($1, $2, $3, $4) RETURNING user_id, org_id, role, granted_by
       )
       INSERT INTO role_audit_log (user_id, org_id, role, action, actor_id, note)
       SELECT user_id, org_id, role, 'granted', granted_by, 'transferred from another federation' FROM grant_row`,
      [r.user_id, r.to_org_id, role, req.user.id],
    );
  }
  // The link itself grants private profile access, even after the
  // coaching role is gone. Neither side carries it to another country.
  const coachLinks = await client.query(
    "DELETE FROM coach_diver_links WHERE diver_id = $1 OR coach_id = $1", [r.user_id],
  );
  const revokedLinks = await revokeGuardianLinks(client, r.user_id, req.user.id);

  await notify(client, await membershipAdminIds(client, r.from_org_id), {
    title: noticeText('Federation transfer completed'),
    body: noticeText('{0} transferred to another federation.', fullName),
    action_url: "/profile",
    data: { request_id: r.id, kind: r.kind },
  });
  for (const [scope, list] of [["club", seats.clubs], ["region", seats.regions]]) {
    for (const row of list) {
      const { ids, orphaned } = await whoIsLeft(client, scope, row);
      await notify(client, ids.filter((id) => id !== r.user_id), {
        title: orphaned ? noticeText('{0} has no admin now', row.name) : noticeText('{0} has one admin fewer', row.name),
        body: joinNotice([
          noticeText('{0} transferred to another federation, so they no longer run {1}.', fullName || noticeText('One of its admins'), row.name),
          orphaned ? noticeText(' Appoint a new admin so someone can run its meets.') : "",
        ]),
        action_url: orphaned ? "/clubs" : (scope === "club" ? "/club" : "/region"),
        data: { request_id: r.id, kind: r.kind, [`${scope}_id`]: row.id },
      });
    }
  }

  // The mover gets a separate notification once the move is complete.
  for (const link of revokedLinks) {
    const other = link.guardian_user_id === r.user_id
      ? link.dependent_user_id
      : link.guardian_user_id;
    if (other === r.user_id) continue;
    await notify(client, [other], {
      title: noticeText('A guardian link was ended'),
      body: noticeText('{0} transferred to another federation, so the link between you was closed. You can request it again in the new federation.', fullName || noticeText('Someone you were linked to')),
      action_url: "/guardians",
      data: { request_id: r.id, kind: r.kind, guardian_link_id: link.id },
    });
  }
  return {
    revoked_guardian_links: revokedLinks.length,
    revoked_coach_links: coachLinks.rowCount,
    removed: {
      roles: droppedRoles,
      role_requests: closedRoleRequests,
      club_admins: seats.clubs.map(c => c.id),
      region_admins: seats.regions.map(g => g.id),
      event_managers: seats.events.map(e => e.id),
    },
  };
}

// The signed-in account might have changed or been deleted since filing.
// Recheck under lock before changing its federation, roles, or club.
async function member(client, userId, fromOrgId) {
  const { rows: [u] } = await client.query(
    `SELECT id, org_id, club_id, full_name, deleted_at, suspended_at, email_verified_at, is_system_admin
       FROM users WHERE id = $1 FOR NO KEY UPDATE`, [userId],
  );
  if (!u) throw refusal(404, { error: serviceText('User not found') });
  if (u.deleted_at) throw refusal(409, { error: serviceText('That account has been deleted'), code: "account_deleted" });
  if (u.suspended_at || !u.email_verified_at || u.is_system_admin || u.org_id === ADMIN_ORG_ID)
    throw refusal(409, { error: serviceText('An active, verified member account is required.') });
  if (fromOrgId !== undefined && fromOrgId !== u.org_id)
    throw refusal(409, { error: serviceText('That person has moved to another organisation') });
  return u;
}

// A pending decision stays manual even if the destination changes its
// default. Check the destination is still active without changing the policy.
async function activeDestination(client, orgId, clubId) {
  const ok = await client.query(
    `SELECT 1 FROM organisations WHERE id = $1 AND status = 'active'
       AND id NOT IN ($2, $3) FOR SHARE`,
    [orgId, ADMIN_ORG_ID, INDEPENDENT_ORG_ID],
  );
  if (!ok.rowCount) throw refusal(409, { error: serviceText('Organisation not found or not yet active') });
  if (clubId) {
    const club = await client.query(
      "SELECT 1 FROM clubs WHERE id = $1 AND org_id = $2 AND status = 'active' FOR SHARE",
      [clubId, orgId],
    );
    if (!club.rowCount) throw refusal(400, { error: serviceText('Club does not belong to the destination organisation') });
  }
}

// A pending claim requires current membership. Direct edits have no
// membership request to link, but close the claim in the same transaction.
async function cancelFormerClubClaims(client, req, userId, clubId, requestId = null) {
  const cancelled = await client.query(
    `UPDATE directory_requests SET status='cancelled', decided_at=now(), decided_by=NULL
      WHERE user_id=$1 AND kind='club_claim' AND status='pending' AND club_id IS DISTINCT FROM $2::uuid
      RETURNING id, org_id, club_id, name`,
    [userId, clubId],
  );
  for (const claim of cancelled.rows) {
    await recordAudit(client, {
      ...auditFromReq(req), org_id: claim.org_id, entity_type: "directory_request", entity_id: claim.id,
      action: "directory.club_claim.cancelled",
      metadata: { automatic: true, user_id: userId, club_id: claim.club_id, membership_change: requestId },
    });
    await notify(client, [userId], {
      title: noticeText('Your claim on {0} was withdrawn', claim.name),
      body: noticeText('The change has been applied to your profile.'),
      action_url: "/profile", data: { request_id: claim.id, membership_change: requestId },
    });
  }
}

// The member and request are both locked. The only callers are an
// automatic decision, a destination review, and renewed member consent.
async function approve(client, req, r, u, { bumpClaimsVersion }) {
  if (!r.diver_confirmed_at) throw refusal(409, { error: serviceText('The member must confirm this request first.') });
  const moving = r.kind === "org_transfer";
  const automatic = !r.target_approved_by;
  let changes = {};
  let clubReviewers = [];
  if (moving) {
    if (r.from_org_id === INDEPENDENT_ORG_ID) {
      await acceptInitial(client, { userId: u.id, orgId: r.to_org_id });
    } else {
      changes = await transfer(client, r, req, u.full_name);
    }
    if (bumpClaimsVersion) await bumpClaimsVersion(client, u.id);
    if (r.to_club_id) {
      clubReviewers = await reviewers(client, { orgId: r.to_org_id, clubId: r.to_club_id, memberId: u.id });
    }
  }
  await cancelFormerClubClaims(client, req, u.id, clubReviewers.length ? null : r.to_club_id, r.id);
  // Close the federation request before opening a separate club request.
  // idx_ccr_one_open only permits one pending decision per person.
  const { rows: [done] } = await client.query(
    `UPDATE club_change_requests SET status = 'approved', reviewed_by = $2, target_approved_by = $2,
       reviewed_at = now(), target_approved_at = COALESCE(target_approved_at, now())
     WHERE id = $1 AND status = 'pending' RETURNING *`, [r.id, r.target_approved_by],
  );
  if (clubReviewers.length) {
    await queueClub(client, { userId: u.id, orgId: r.to_org_id, clubId: r.to_club_id, reviewerIds: clubReviewers });
  } else {
    await client.query("UPDATE users SET club_id = $1 WHERE id = $2 AND org_id = $3", [r.to_club_id, u.id, r.to_org_id]);
  }

  await recordAudit(client, {
    ...auditFromReq(req), org_id: r.to_org_id, entity_type: "user", entity_id: u.id, entity_name: u.full_name,
    action: moving ? "user.org_transferred" : "user.club_changed",
    metadata: {
      request_id: r.id, automatic, kind: r.kind, initial_registration: r.initial_registration,
      from_org_id: r.from_org_id, to_org_id: r.to_org_id, from_club_id: u.club_id,
      to_club_id: clubReviewers.length ? null : r.to_club_id, club_pending: !!clubReviewers.length, ...changes,
    },
    note: r.note || null,
  });
  await notify(client, [u.id], {
    title: !moving ? noticeText('Your club change was approved')
      : r.from_org_id === INDEPENDENT_ORG_ID ? noticeText('Your federation membership was approved')
      : noticeText('Your transfer was approved'),
    body: clubReviewers.length ? noticeText('Your club membership is still awaiting approval.')
      : noticeText('The change has been applied to your profile.'),
    action_url: "/profile", data: { request_id: r.id, kind: r.kind },
  });
  return { ...done, finalised: true };
}

// Reused by missing-destination approvals. The caller owns the transaction
// and supplies the consenting applicant as req.user for those applications.
async function startMove(client, req, { user_id, to_org_id, to_club_id, note }, deps) {
  for (const [name, v] of Object.entries({ user_id, to_org_id, to_club_id })) {
    if (v != null && v !== "" && !isUuid(v)) throw refusal(400, { error: serviceText('{0} must be an id', name) });
  }
  const u = await member(client, user_id || req.user.id);
  const orgId = (to_org_id || u.org_id).toLowerCase();
  const clubId = to_club_id ? to_club_id.toLowerCase() : null;
  const moving = orgId !== u.org_id;
  const self = u.id === req.user.id;
  // A directory reviewer may identify a differently named existing club.
  // The member has not consented to that specific destination yet.
  const confirmed = self && !deps.renewConsent;
  if (!self && (!moving || !isOrgAdminOf(req.user, u.org_id)))
    throw refusal(403, { error: serviceText('Not allowed to request a change for this diver') });
  if (!moving && clubId === u.club_id)
    throw refusal(400, { error: serviceText('That is already the diver\'s club') });

  if ((await client.query("SELECT 1 FROM directory_requests WHERE user_id=$1 AND status='pending' AND kind<>'club_claim'", [u.id])).rowCount)
    throw refusal(409, { error: serviceText('This diver already has an open request') });
  await activeDestination(client, orgId, clubId);
  const ids = moving || clubId ? await reviewers(client, {
    orgId, clubId: moving ? null : clubId, initial: u.org_id === INDEPENDENT_ORG_ID, memberId: u.id,
  }) : [];
  const { rows: [r] } = await client.query(
    `INSERT INTO club_change_requests
       (user_id, kind, from_org_id, from_club_id, to_org_id, to_club_id, requested_by,
        note, diver_confirmed_at, target_approved_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,CASE WHEN $9 THEN now() END,CASE WHEN $10 THEN now() END)
     ON CONFLICT (user_id) WHERE status = 'pending' DO NOTHING RETURNING *`,
    [u.id, moving ? "org_transfer" : "club_change", u.org_id, u.club_id, orgId,
      clubId, req.user.id, note || null, confirmed, !ids.length],
  );
  if (!r) throw refusal(409, { error: serviceText('This diver already has an open request') });
  if (!confirmed) {
    await notify(client, [u.id], {
      category: "club_join_request", title: moving ? noticeText('Confirm your federation transfer')
        : noticeText('Review the request on My Profile.'),
      body: noticeText('Review the membership request on your profile.'),
      action_url: "/profile", data: { request_id: r.id, kind: r.kind },
    });
  } else if (ids.length) {
    await notifyReviewers(client, r, ids);
  } else {
    return approve(client, req, r, u, deps);
  }
  return { ...r, finalised: false };
}

// A cancellation is recorded as a rejection by the applicant. The member
// remains independent if their initial federation application closes.
async function decline(client, req, r, cancelled = false) {
  await client.query(
    "UPDATE club_change_requests SET status='rejected', reviewed_by=$1, reviewed_at=now() WHERE id=$2",
    [req.user.id, r.id],
  );
  if (r.initial_registration && r.from_org_id === INDEPENDENT_ORG_ID) {
    await client.query(
      `UPDATE role_requests SET status='rejected', reviewed_by=$1, reviewed_at=now()
        WHERE user_id=$2 AND org_id=$3 AND status='pending' AND requested_role <> 'diver'`,
      [req.user.id, r.user_id, INDEPENDENT_ORG_ID],
    );
  }
  await recordAudit(client, {
    ...auditFromReq(req), org_id: r.to_org_id, entity_type: "user", entity_id: r.user_id,
    action: cancelled ? "membership.cancelled" : "membership.rejected",
    metadata: { request_id: r.id, kind: r.kind, to_club_id: r.to_club_id },
  });
  if (!cancelled) {
    await notify(client, [r.user_id], {
      title: r.kind === "club_change" ? noticeText('Your club change was declined')
        : noticeText('Your federation membership was declined'),
      body: noticeText('An administrator declined the request.'),
      action_url: "/profile", data: { request_id: r.id, kind: r.kind },
    });
  }
  return { status: cancelled ? "cancelled" : "rejected" };
}

async function review(client, req, r, deps) {
  const { decision } = req.body || {};
  if (!["approved", "rejected"].includes(decision))
    throw refusal(400, { error: serviceText('decision must be \'approved\' or \'rejected\'') });
  const actor = req.user;
  const allowed = !actor.is_system_admin && actor.org_id === r.to_org_id && (
    r.kind === "org_transfer" ? isOrgAdminOf(actor, r.to_org_id)
      : r.to_club_id && (await liveAdminIds(client, "club", r.to_club_id)).includes(actor.id)
  );
  if (!allowed || actor.id === r.user_id || actor.id === r.requested_by)
    throw refusal(403, { error: serviceText('Not allowed to review this request') });
  const u = await member(client, r.user_id, r.from_org_id);
  if (!r.diver_confirmed_at || r.target_approved_at)
    throw refusal(409, { error: serviceText('This request is not awaiting a review.') });
  if (decision === "rejected") return decline(client, req, r);

  await activeDestination(client, r.to_org_id, r.to_club_id);
  return approve(client, req, { ...r, target_approved_by: actor.id }, u, deps);
}

async function confirm(client, req, r, deps) {
  if (r.user_id !== req.user.id || (r.kind === "club_change" && (!r.to_club_id || r.initial_registration)))
    throw refusal(403, { error: serviceText('Only the diver can confirm their own transfer') });
  if (r.diver_confirmed_at) throw refusal(409, { error: serviceText('This request has already been confirmed.') });
  const u = await member(client, r.user_id, r.from_org_id);
  await activeDestination(client, r.to_org_id, r.to_club_id);
  // Older transfers retain a receiving administrator's decision, never a
  // self-approval. A previously manual decision stays manual, unless there
  // is nobody left to decide. No source stamp can release a transfer.
  const { rows: [confirmed] } = await client.query(
    `UPDATE club_change_requests SET diver_confirmed_at = now(),
       target_approved_at = CASE WHEN target_approved_by IS DISTINCT FROM user_id THEN target_approved_at END,
       target_approved_by = NULLIF(target_approved_by, user_id)
     WHERE id=$1 RETURNING *`, [r.id],
  );
  if (!confirmed.target_approved_at) {
    const ids = await membershipAdminIds(client, r.to_org_id, r.kind === "club_change" ? r.to_club_id : null);
    if (ids.length) {
      await notifyReviewers(client, confirmed, ids);
      return { status: "pending", finalised: false };
    }
  }
  return approve(client, req, confirmed, u, deps);
}

module.exports = function createClubChangesRouter(deps) {
  const { pool, verifyToken } = deps;
  if (!pool) throw new Error("createClubChangesRouter requires { pool }");
  const router = express.Router();
  router.param("id", requireUuidParam);

  // The same lock protects two reviewers racing and a member withdrawing
  // or confirming while a reviewer acts. Only one decision can commit.
  function write(handler) {
    return async (req, res) => {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        let row;
        if (req.params.id) {
          ({ rows: [row] } = await client.query(
            "SELECT * FROM club_change_requests WHERE id = $1 FOR UPDATE", [req.params.id],
          ));
          if (!row) throw refusal(404, { error: serviceText('Request not found') });
          if (row.status !== "pending")
            throw refusal(409, { error: serviceText('This request has already been decided'), code: "already_decided" });
        }
        const result = await handler(client, req, row, deps);
        await client.query("COMMIT");
        res.status(row ? 200 : 201).json(result);
      } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        if (err.refusal) return res.status(err.status).json(err.refusal);
        console.error("[club-change]", err.message);
        res.status(500).json({ error: serviceText('Internal server error') });
      } finally {
        client.release();
      }
    };
  }

  router.post("/api/club-change-requests", verifyToken, write((client, req) => startMove(client, req, req.body || {}, deps)));
  router.post("/api/club-change-requests/:id/review", verifyToken, write(review));
  router.post("/api/club-change-requests/:id/confirm", verifyToken, write(confirm));
  router.post("/api/club-change-requests/:id/cancel", verifyToken, write((client, req, row) => {
    if (row.user_id !== req.user.id) throw refusal(403, { error: serviceText('Not allowed to cancel this request') });
    return decline(client, req, row, true);
  }));

  // A member sees their history. The inbox contains only decisions for
  // the destination the caller runs, never the outgoing federation.
  router.get("/api/club-change-requests", verifyToken, async (req, res) => {
    const { id, org_id, org_roles = [] } = req.user;
    const { rows } = await pool.query(
      `SELECT cr.*, u.full_name AS diver_name, u.username AS diver_username,
              fo.name AS from_org_name, fc.name AS from_club_name,
              dest.name AS to_org_name, tc.name AS to_club_name
         FROM club_change_requests cr
         JOIN users u ON u.id = cr.user_id
         JOIN organisations dest ON dest.id = cr.to_org_id
         LEFT JOIN organisations fo ON fo.id = cr.from_org_id
         LEFT JOIN clubs fc ON fc.id = cr.from_club_id
         LEFT JOIN clubs tc ON tc.id = cr.to_club_id
        WHERE cr.user_id = $1
           OR (cr.status = 'pending' AND cr.diver_confirmed_at IS NOT NULL AND cr.target_approved_at IS NULL
               AND u.email_verified_at IS NOT NULL AND u.deleted_at IS NULL AND u.suspended_at IS NULL
               AND cr.from_org_id = u.org_id AND dest.status = 'active' AND cr.to_org_id = $2
               AND ((cr.kind = 'org_transfer' AND $3::boolean)
                    OR (cr.kind = 'club_change' AND tc.status = 'active' AND tc.org_id = cr.to_org_id
                        AND EXISTS (SELECT 1 FROM club_admins ca WHERE ca.club_id = tc.id AND ca.user_id = $1))))
        ORDER BY cr.created_at DESC`,
      [id, req.user.is_system_admin ? null : org_id, org_roles.includes("org_admin")],
    );
    res.json(rows);
  });
  return router;
};

module.exports.member = member;
module.exports.startMove = startMove;
module.exports.cancelFormerClubClaims = cancelFormerClubClaims;
