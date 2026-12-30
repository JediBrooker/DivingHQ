const { joinNotice, noticeText, serviceText } = require('./service-copy.js');
// Federation approval of new clubs (migration 096,
// docs/club-first-onboarding.md §20).
//
// Where a real federation runs the country (claim_state 'claimed'), a club
// somebody founds at signup starts out pending. It stays out of every club
// picker, can't host a meet, can't be paid for and can't be given an admin
// until the federation's org admin (or DivingHQ) approves it. The founder
// can sign in and dive meanwhile, they just don't run anything yet.
//
// Rules in one place, same idea as lib/claims.js and lib/role-requests.js:
//
//   needsApproval    claimed org, and "join automatically" is off. An
//                    unclaimed country has nobody to ask, so its clubs join
//                    straight away (and the founder runs theirs).
//   submitForUser    the founder verified their email, so tell the
//                    federation. Until then the club sits unseen, same rule
//                    claims use: a throwaway address never reaches anyone.
//   approve          optionally fixing the name, code and region first, and
//                    by default making the founder the club's admin.
//   reject           deletes the club (the audit log keeps the history) and
//                    can move its members into a club that already exists.
//   activateAllPending
//                    a revoked claim hands the country back to its clubs,
//                    so anything still waiting joins the way it would have.
//
// Only an org admin of the club's own org, or the sysadmin, decides. The
// routes put requireOrgAdmin in front, but that lets any org's admin
// through, so the org match is checked again here.
//
// Every notice goes out in-app and by email through lib/notices.js in the recipient’s language.

const { recordAudit } = require("./audit");
const notices = require("./notices");
const { isOrgAdminOf, liveAdminIds, liveOrgAdminIds } = require("./admin-rows");
const { supportContact } = require("./support");

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Letters in any script, digits and dashes. Eight is what signup allows for
// a new club's code and about what fits in a scoreboard chip. The club
// setup route checks codes against the same thing.
const CLUB_CODE_RE = /^[\p{L}\p{N}-]{1,8}$/u;

// The club join for anything the public reads (scoreboard, recap, results
// PDFs and CSVs, public profiles, venue boards). A club waiting on its
// federation has a founder-typed name nobody has vetted, and it isn't
// public yet: the club lists and event_rep_code() already leave it out,
// so its name and code come back NULL here too rather than printed next
// to the founder. The diver's row stays (it's in the ON, not a WHERE).
// Staff screens (Control Room roster, member lists, the federation's
// Clubs page) join clubs directly and still see it.
const PUBLIC_CLUB_JOIN = "LEFT JOIN clubs cl ON cl.id = u.club_id AND cl.status = 'active'";
const NAME_MAX = 80;
const REASON_MAX = 1000;

// A pending club the federation gets to see: the founder has verified
// their email (or there's no founder on record any more). The e2e suite
// verifies by writing email_verified_at directly, and an admin can verify
// someone by hand, so this reads the column rather than trusting
// submitted_at, which only says the notice went out. `c` is whatever the
// caller aliased clubs as.
function visiblePendingSql(c = "c") {
  return `(${c}.created_by IS NULL OR EXISTS (
    SELECT 1 FROM users vf WHERE vf.id = ${c}.created_by AND vf.email_verified_at IS NOT NULL))`;
}

class ClubApprovalError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

// One rule for a club's code wherever it's set (signup, club setup, the
// approve dialog, the federation's Clubs screen): trimmed, upper case, up
// to eight letters, digits or dashes. Blank means no code. Anything else is
// refused, not trimmed to fit, so "MELBOURNE" doesn't quietly become
// "MELBOURN".
function normaliseClubCode(raw) {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "string") throw new ClubApprovalError(400, serviceText('short_code must be a string or null'));
  const code = raw.trim().toUpperCase();
  if (!code) return null;
  if (!CLUB_CODE_RE.test(code)) {
    throw new ClubApprovalError(400, serviceText('Use up to 8 letters, numbers or dashes'), "bad_short_code");
  }
  return code;
}

// Refuse a code another approved club in the org already shows: two clubs
// with one label makes the label useless. Waiting clubs don't count, two
// founders from one real club often pick the same code and one of them is
// getting rejected (approval checks again). Check-then-write, so the
// per-org advisory lock serialises every path that sets a code; run it in
// the transaction that does the write. Not a unique index because live
// data already holds duplicates from before any check existed.
async function assertCodeFree(client, orgId, code, exceptId = null) {
  if (!code) return;
  await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`club-short-code:${orgId}`]);
  const clash = await client.query(
    `SELECT 1 FROM clubs
      WHERE org_id = $1 AND status = 'active' AND upper(short_code) = upper($2)
        AND ($3::uuid IS NULL OR id <> $3)
      LIMIT 1`,
    [orgId, code, exceptId],
  );
  if (clash.rows.length) {
    throw new ClubApprovalError(409, serviceText('Another club already uses that code'), "short_code_taken");
  }
}

// A directory approval takes FOR NO KEY UPDATE on the organisation before
// resolving a name. Other creation paths must wait for that transaction
// and recheck the result, or a concurrent founder can create a second club.
// Keep the existing rules for legacy names and competing pending founders.
async function checkDirectoryClub(client, orgId, name, regionId = null) {
  await client.query("SELECT id FROM organisations WHERE id=$1 FOR SHARE", [orgId]);
  const existing = await client.query(
    `SELECT 1 FROM clubs c JOIN directory_requests d ON d.club_id=c.id
      WHERE d.kind='club' AND d.status='approved' AND c.org_id=$1 AND lower(trim(c.name))=lower(trim($2))
        AND c.region_id IS NOT DISTINCT FROM $3::uuid AND c.status='active' LIMIT 1`,
    [orgId, name, regionId],
  );
  if (existing.rowCount) throw new ClubApprovalError(409,
    serviceText('Check the destination and your membership before trying again.'), "existing_club");
}

function needsApproval(org) {
  return !!org && org.claim_state === "claimed" && !org.auto_approve_clubs;
}

// Who decides new clubs for an org: its live org admins. A claimed org
// that has somehow lost all of them would leave founders waiting on
// nobody, so the sysadmins hear instead.
async function reviewerIds(db, orgId) {
  const admins = await liveOrgAdminIds(db, orgId);
  if (admins.length) return admins;
  const sys = await db.query(
    "SELECT id FROM users WHERE is_system_admin = true AND deleted_at IS NULL",
  );
  return sys.rows.map((row) => row.id);
}

// BEGIN, fn(client), COMMIT, or ROLLBACK and rethrow. lib/claims.js
// borrows this one rather than keeping its own copy.
async function withTx(pool, fn) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const out = await fn(client);
    await client.query("COMMIT");
    return out;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

function deliver(deps, notes) {
  return notices.deliver(deps || {}, notes, { path: "/clubs", tag: "club approvals" });
}

// The founder, if they're still around to hear about it.
async function liveFounder(db, userId) {
  if (!userId) return null;
  const r = await db.query(
    "SELECT id, full_name, username, email, club_id FROM users WHERE id = $1 AND deleted_at IS NULL",
    [userId],
  );
  return r.rows[0] || null;
}

// ---------------------------------------------------------------------
// Asking
// ---------------------------------------------------------------------

async function pendingNote(db, club) {
  const info = (await db.query(
    `SELECT o.name AS org_name, rg.name AS region_name,
            f.full_name, f.username, f.email
       FROM organisations o
       LEFT JOIN regions rg ON rg.id = $2
       LEFT JOIN users f ON f.id = $3
      WHERE o.id = $1`,
    [club.org_id, club.region_id || null, club.created_by || null],
  )).rows[0] || {};
  const who = info.full_name || noticeText("Someone");
  const lines = [
    noticeText('{0}{1} has started a new club on DivingHQ and asked to join {2}.', who, info.username ? ` (@${info.username}${info.email ? `, ${info.email}` : ""})` : "", info.org_name || noticeText('your federation')),
    "",
    noticeText('Club: {0}', club.name),
    noticeText('Code: {0}', club.short_code || noticeText('none given')),
  ];
  if (info.region_name) lines.push(noticeText('Region: {0}', info.region_name));
  lines.push(
    "",
    joinNotice([
      noticeText('Until you decide, the club is hidden from everyone else\'s club lists and can\'t host meets. '),
      noticeText('On the Clubs page you can approve it (fixing the name, code or region first if they need it, '),
      noticeText("and making {0} its admin) or reject it, which can move its members into a club you already have.", who),
    ]),
    "",
    noticeText('If you\'d rather new clubs joined straight away, switch "New clubs from signup" to join automatically on the same page.'),
  );
  return {
    userIds: await reviewerIds(db, club.org_id),
    category: "club_pending",
    title: noticeText('New club waiting for approval: {0}', club.name),
    body: noticeText('Started by {0}. Approve or reject it on Clubs.', who),
    action_url: "/clubs",
    data: { club_id: club.id, org_id: club.org_id },
    email: { subject: noticeText('New club waiting for your approval: {0}', club.name), body: joinNotice(lines, "\n") },
  };
}

// Called once the founder's email is verified (verify-email, and a
// password reset, which proves the inbox as well). Stamping submitted_at
// in the same statement that picks the clubs is what keeps a double click
// from sending the federation two notices. Returns how many went out.
async function submitForUser(pool, userId, deps = {}) {
  if (!userId) return 0;
  const r = await pool.query(
    `UPDATE clubs c SET submitted_at = now()
       FROM users u
      WHERE c.created_by = $1 AND u.id = c.created_by
        AND u.email_verified_at IS NOT NULL AND u.deleted_at IS NULL
        AND c.status = 'pending' AND c.submitted_at IS NULL
      RETURNING c.id, c.org_id, c.name, c.short_code, c.region_id, c.created_by`,
    [userId],
  );
  if (!r.rows.length) return 0;
  const notes = [];
  for (const club of r.rows) notes.push(await pendingNote(pool, club));
  await deliver(deps, notes);
  return r.rows.length;
}

// A club founded at signup into a region its state body has claimed asks
// to join it (routes/auth.js register), and the region's admins hear
// about it here, once the founder's email is verified, the same as
// submitForUser. Idempotent: an ask whose region_request notice has gone
// out already isn't sent again, so a second verify click or a password
// reset later doesn't repeat it. In-app only, like asking from My club.
async function askRegionsForUser(pool, userId) {
  if (!userId) return 0;
  const asks = (await pool.query(
    `SELECT c.id, c.name, rg.id AS region_id, COALESCE(rg.claimed_name, rg.name) AS region_name
       FROM clubs c
       JOIN users f ON f.id = c.created_by
       JOIN regions rg ON rg.id = c.requested_region_id
      WHERE c.created_by = $1 AND c.status = 'active'
        AND f.email_verified_at IS NOT NULL AND f.deleted_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM notifications n
                         WHERE n.category = 'region_request'
                           AND n.data->>'club_id' = c.id::text
                           AND n.data->>'region_id' = rg.id::text)`,
    [userId],
  )).rows;
  for (const a of asks) {
    await notices.insertInApp(pool, await liveAdminIds(pool, "region", a.region_id), {
      category: "region_request",
      title: noticeText('{0} wants to join {1}', a.name, a.region_name),
      body: noticeText('Accept or decline it on your region page.'),
      data: { club_id: a.id, region_id: a.region_id },
      action_url: "/region",
    }).catch((err) => console.error("[region-request] notify failed:", err.message));
  }
  return asks.length;
}

// With "join automatically" on, the club is live as soon as it's created
// and nobody approves anything, so the federation just gets a heads-up in
// the app (no email) and can appoint an admin from Clubs if it wants one.
async function announceAutoJoin(pool, { clubId }, deps = {}) {
  const c = (await pool.query(
    `SELECT c.id, c.org_id, c.name, f.full_name
       FROM clubs c LEFT JOIN users f ON f.id = c.created_by
      WHERE c.id = $1`,
    [clubId],
  )).rows[0];
  if (!c) return;
  await deliver(deps, [{
    userIds: await reviewerIds(pool, c.org_id),
    category: "club_created",
    title: noticeText('New club joined: {0}', c.name),
    body: joinNotice([
            noticeText('Started by {0}. New clubs join automatically, so it\'s already live. ', c.full_name || noticeText("someone")),
            noticeText('Appoint its admins from Clubs.'),
          ]),
    action_url: "/clubs",
    data: { club_id: c.id, org_id: c.org_id },
    email: false,
  }]);
}

// ---------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------

// Pending clubs waiting on this user, for the dashboard. The sysadmin
// sees every org's; an org admin their own; nobody else any.
async function countForUser(db, user) {
  if (!user) return 0;
  const isSys = !!user.is_system_admin;
  if (!isSys && !(user.org_roles || []).includes("org_admin")) return 0;
  const r = await db.query(
    `SELECT count(*)::int AS n FROM clubs c
      WHERE c.status = 'pending' AND ($1::boolean OR c.org_id = $2)
        AND ${visiblePendingSql("c")}`,
    [isSys, user.org_id || null],
  );
  return r.rows[0].n;
}

// The club this founder started that's still waiting, for the dashboard
// and My profile: { id, name, org_name } or null. Rides on the session
// body like club_admin_of, never the JWT, since approval can land at any
// time.
async function pendingClubFor(db, userId) {
  if (!userId) return null;
  const r = await db.query(
    `SELECT c.id, c.name, o.name AS org_name
       FROM clubs c JOIN organisations o ON o.id = c.org_id
      WHERE c.created_by = $1 AND c.status = 'pending'
      ORDER BY c.created_at DESC
      LIMIT 1`,
    [userId],
  );
  return r.rows[0] || null;
}

// ---------------------------------------------------------------------
// Deciding
// ---------------------------------------------------------------------

// Lock the club for the rest of the transaction, so two admins deciding at
// once can't both win: the second one waits here, then finds it isn't
// pending any more.
async function lockPending(client, clubId, user) {
  if (!UUID_RE.test(String(clubId || ""))) throw new ClubApprovalError(404, serviceText('Club not found'));
  const r = await client.query(
    `SELECT c.id, c.org_id, c.name, c.short_code, c.region_id, c.status, c.created_by,
            o.name AS org_name
       FROM clubs c JOIN organisations o ON o.id = c.org_id
      WHERE c.id = $1
      FOR UPDATE OF c`,
    [clubId],
  );
  const club = r.rows[0];
  if (!club) {
    // A reject deletes the row, so whoever was queued behind it on the
    // lock finds nothing at all and used to get a 404, which reads like a
    // bad link rather than "someone else just decided this". Only for
    // people who could have decided it themselves; anyone else still
    // just gets not found.
    const gone = (await client.query(
      `SELECT org_id FROM audit_log
        WHERE entity_type = 'club' AND entity_id = $1 AND action = 'club.rejected'
        LIMIT 1`,
      [clubId],
    )).rows[0];
    if (gone && isOrgAdminOf(user, gone.org_id)) {
      throw new ClubApprovalError(409, serviceText('This club has already been decided'), "club_not_pending");
    }
    throw new ClubApprovalError(404, serviceText('Club not found'));
  }
  if (!isOrgAdminOf(user, club.org_id)) {
    throw new ClubApprovalError(403, serviceText('Only this club\'s federation can decide on it'));
  }
  if (club.status !== "pending") {
    throw new ClubApprovalError(409, serviceText('This club has already been decided'), "club_not_pending");
  }
  return club;
}

// edits: name, short_code, region_id, each only when the caller sent it
// (undefined leaves it alone, null clears the code or the region).
async function approve(pool, { clubId, user, name, shortCode, regionId, makeFounderAdmin = true, audit = {} }, deps = {}) {
  const out = await withTx(pool, async (client) => {
    const club = await lockPending(client, clubId, user);
    const edits = {};

    let newName = club.name;
    if (name !== undefined && name !== null) {
      const n = typeof name === "string" ? name.trim().slice(0, NAME_MAX) : "";
      if (!n) throw new ClubApprovalError(400, serviceText('Club name is required'));
      if (n !== club.name) {
        edits.name = { from: club.name, to: n };
        newName = n;
      }
    }

    let newCode = club.short_code || null;
    if (shortCode !== undefined) {
      const code = normaliseClubCode(shortCode);
      if (code !== newCode) {
        edits.short_code = { from: newCode, to: code };
        newCode = code;
      }
    }
    // Same clash rule and lock as club setup, so an approval can't race a
    // setup save of the same code.
    await assertCodeFree(client, club.org_id, newCode, club.id);

    let newRegion = club.region_id || null;
    if (regionId !== undefined) {
      if (regionId !== null && !UUID_RE.test(String(regionId))) {
        throw new ClubApprovalError(400, serviceText('region_id must be a region id or null'));
      }
      const rid = regionId === null ? null : String(regionId).toLowerCase();
      if (rid) {
        const rg = await client.query("SELECT 1 FROM regions WHERE id = $1 AND org_id = $2", [rid, club.org_id]);
        if (!rg.rows.length) throw new ClubApprovalError(400, serviceText('That region isn\'t in this club\'s organisation'));
      }
      if (rid !== newRegion) {
        edits.region_id = { from: newRegion, to: rid };
        newRegion = rid;
      }
    }

    await client.query(
      `UPDATE clubs SET status = 'active', approved_at = now(), name = $2, short_code = $3, region_id = $4
        WHERE id = $1`,
      [club.id, newName, newCode, newRegion],
    );

    // Only while the founder is still in the club and still around. One
    // who has left, been suspended or deleted their account doesn't get to
    // run it just because they started it.
    const founder = await liveFounder(client, club.created_by);
    let founderAdmin = false;
    if (makeFounderAdmin !== false && founder) {
      const ins = await client.query(
        `INSERT INTO club_admins (club_id, user_id, org_id)
         SELECT $1, u.id, $3 FROM users u
          WHERE u.id = $2 AND u.club_id = $1 AND u.deleted_at IS NULL AND u.suspended_at IS NULL
         ON CONFLICT (club_id, user_id) DO NOTHING
         RETURNING id`,
        [club.id, founder.id, club.org_id],
      );
      founderAdmin = ins.rows.length > 0;
    }

    await recordAudit(client, {
      ...audit,
      actor_id: user.id,
      org_id: club.org_id,
      entity_type: "club",
      entity_id: club.id,
      entity_name: newName,
      action: "club.approved",
      metadata: { edits, founder_id: club.created_by || null, founder_admin: founderAdmin },
    });

    const notes = [];
    if (founder) {
      const next = founderAdmin
        ? noticeText('You\'re its admin: sign out and back in, then open My club to invite your members and set up your first meet.')
        : noticeText('{0} appoints club admins, so they\'ll set that up with you.', club.org_name);
      const renamed = edits.name ? noticeText(' They listed it as {0}.', newName) : "";
      notes.push({
        userIds: [founder.id],
        category: "club_decision",
        title: noticeText('{0} approved {1}', club.org_name, newName),
        body: founderAdmin ? noticeText('You\'re its admin. Sign in again and open My club.') : noticeText('{0} appoints its admins.', club.org_name),
        action_url: founderAdmin ? "/club" : "/dashboard",
        data: { club_id: club.id },
        email: {
          subject: noticeText('{0} is on DivingHQ', newName),
          body: noticeText('{0} has approved the club you started, so it\'s live on DivingHQ now and your members can pick it when they sign up.{1}\n\n{2}', club.org_name, renamed, next),
        },
      });
    }
    return {
      notes,
      result: {
        id: club.id, name: newName, short_code: newCode, region_id: newRegion,
        status: "active", founder_admin: founderAdmin,
      },
    };
  });
  await deliver(deps, out.notes);
  return out.result;
}

async function reject(pool, { clubId, user, reason, moveMembersTo, audit = {} }, deps = {}) {
  if (reason != null && typeof reason !== "string") throw new ClubApprovalError(400, serviceText('reason must be text'));
  const why = typeof reason === "string" && reason.trim() ? reason.trim().slice(0, REASON_MAX) : null;
  const moveTo = moveMembersTo == null || moveMembersTo === "" ? null : String(moveMembersTo).toLowerCase();
  if (moveTo && !UUID_RE.test(moveTo)) throw new ClubApprovalError(400, serviceText('move_members_to must be a club id'));

  const out = await withTx(pool, async (client) => {
    const club = await lockPending(client, clubId, user);
    let target = null;
    if (moveTo) {
      target = (await client.query(
        "SELECT id, name FROM clubs WHERE id = $1 AND org_id = $2 AND status = 'active'",
        [moveTo, club.org_id],
      )).rows[0];
      if (!target) {
        throw new ClubApprovalError(400, serviceText('Move them to an approved club in the same organisation'), "bad_move_target");
      }
    }
    if (target && (await require("./membership").reviewers(client, { orgId: club.org_id, clubId: target.id })).length) {
      throw new ClubApprovalError(409, serviceText('Request membership from your profile.'), "club_review_required");
    }
    const members = (await client.query(
      "SELECT count(*)::int AS n FROM users WHERE club_id = $1 AND deleted_at IS NULL", [club.id],
    )).rows[0].n;
    if (target) {
      await client.query("UPDATE users SET club_id = $2 WHERE club_id = $1", [club.id, target.id]);
    }
    // Everything else pointing at the club is SET NULL or goes with it,
    // apart from payments, which RESTRICT. A pending club can't be paid
    // for, so this shouldn't happen, but a 409 beats a 500 if it does.
    try {
      await client.query("DELETE FROM clubs WHERE id = $1", [club.id]);
    } catch (err) {
      if (err.code === "23503") {
        throw new ClubApprovalError(
          409,
          serviceText('This club has payments on record, so it can\'t be deleted. Contact {0}.', supportContact()),
          "club_has_payments",
        );
      }
      throw err;
    }
    await recordAudit(client, {
      ...audit,
      actor_id: user.id,
      org_id: club.org_id,
      entity_type: "club",
      entity_id: club.id,
      entity_name: club.name,
      action: "club.rejected",
      note: why,
      metadata: {
        name: club.name,
        short_code: club.short_code || null,
        founder_id: club.created_by || null,
        reason: why,
        moved_to: target ? target.id : null,
        members,
      },
    });

    const founder = await liveFounder(client, club.created_by);
    const notes = [];
    if (founder) {
      const where = target
        ? noticeText('We\'ve put you in {0} instead, so you\'re a member there now.', target.name)
        : noticeText('Your account is still active, just without a club. If your club is already on DivingHQ, ask to join it from your profile (Change club).');
      notes.push({
        userIds: [founder.id],
        category: "club_decision",
        title: noticeText('{0} didn\'t approve {1}', club.org_name, club.name),
        body: why || (target ? noticeText('You\'re now in {0}.', target.name) : noticeText('Your account is still active.')),
        action_url: "/profile",
        data: { club_id: club.id, moved_to: target ? target.id : null },
        email: {
          subject: noticeText('{0} wasn\'t approved', club.name),
          body: joinNotice([
                  noticeText('{0} decided not to add {1} to DivingHQ.', club.org_name, club.name),
                  why ? noticeText('\n\nThe reason they gave: {0}', why) : "",
                  noticeText('\n\n{0}\n\nIf you think this is a mistake, reply to this email or contact {1}.', where, supportContact()),
                ]),
        },
      });
    }
    return { notes, result: { id: club.id, moved_to: target ? target.id : null, members } };
  });
  await deliver(deps, out.notes);
  return out.result;
}

// A revoked national claim hands the country back to its clubs
// (lib/claims.js unwindOrgClaim), and an unclaimed country approves
// nothing, so whatever was still waiting becomes a club the way it would
// have been there: active, with its founder as admin. Runs inside the
// revoke's transaction; the notes go out after it commits.
async function activateAllPending(client, orgId, { actorId = null } = {}) {
  // Waiting clubs skipped the code check at signup ("it's checked when
  // it's approved"), and nothing approves them here, so without this two
  // live clubs could end up showing the same code. Same lock every other
  // code-setting path takes. A club that was already live keeps its code;
  // among the ones joining now the oldest does, and the rest lose it and
  // their founder is asked to pick another.
  await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`club-short-code:${orgId}`]);
  const clubs = (await client.query(
    `UPDATE clubs SET status = 'active', approved_at = now()
      WHERE org_id = $1 AND status = 'pending'
      RETURNING id, name, created_by`,
    [orgId],
  )).rows;
  const ids = clubs.map((c) => c.id);
  const clashed = new Map((await client.query(
    `WITH clash AS (
       SELECT c.id, c.short_code FROM clubs c
        WHERE c.id = ANY($2::uuid[]) AND c.short_code IS NOT NULL
          AND EXISTS (SELECT 1 FROM clubs o
                       WHERE o.org_id = $1 AND o.status = 'active' AND o.id <> c.id
                         AND upper(o.short_code) = upper(c.short_code)
                         AND (NOT (o.id = ANY($2::uuid[])) OR (o.created_at, o.id) < (c.created_at, c.id))))
     UPDATE clubs c SET short_code = NULL FROM clash WHERE c.id = clash.id
     RETURNING c.id, clash.short_code AS old_code`,
    [orgId, ids],
  )).rows.map((r) => [r.id, r.old_code]));
  const notes = [];
  for (const c of clubs) {
    const lostCode = clashed.get(c.id) || null;
    const founder = await liveFounder(client, c.created_by);
    let founderAdmin = false;
    if (founder && founder.club_id === c.id) {
      // Same bar approve() sets: a suspended founder doesn't get the seat.
      const ins = await client.query(
        `INSERT INTO club_admins (club_id, user_id, org_id)
         SELECT $1, u.id, $3 FROM users u
          WHERE u.id = $2 AND u.suspended_at IS NULL
         ON CONFLICT (club_id, user_id) DO NOTHING RETURNING id`,
        [c.id, founder.id, orgId],
      );
      founderAdmin = ins.rows.length > 0;
    }
    await recordAudit(client, {
      actor_id: actorId,
      org_id: orgId,
      entity_type: "club",
      entity_id: c.id,
      entity_name: c.name,
      action: "club.approved",
      metadata: {
        via: "claim_revoked", founder_id: c.created_by || null, founder_admin: founderAdmin,
        ...(lostCode ? { short_code_cleared: lostCode } : {}),
      },
    });
    if (founder) {
      const codeNote = lostCode
        ? noticeText(' Another club there already uses the code {0}, so we\'ve cleared {1}\'s; pick a new one on My club.', String(lostCode).toUpperCase(), c.name)
        : "";
      notes.push({
        userIds: [founder.id],
        category: "club_decision",
        title: noticeText('{0} is active on DivingHQ', c.name),
        body: joinNotice([
                founderAdmin ? noticeText('You\'re its admin. Sign in again and open My club.') : noticeText('Your club no longer needs a federation\'s approval.'),
                codeNote,
              ]),
        action_url: founderAdmin ? "/club" : "/dashboard",
        data: { club_id: c.id },
        email: {
          subject: noticeText('{0} is active on DivingHQ', c.name),
          body: joinNotice([
                  noticeText('The federation your club was waiting on no longer runs the country on DivingHQ, so clubs there '),
                  noticeText("join without anyone's approval. {0} is live now", c.name),
                  founderAdmin ? noticeText(', and you\'re its admin: sign out and back in, then open My club.') : ".",
                  codeNote,
                ]),
        },
      });
    }
  }
  return { clubs, notes };
}

// ---------------------------------------------------------------------
// The federation's setting
// ---------------------------------------------------------------------

async function getSettings(db, orgId) {
  if (!UUID_RE.test(String(orgId || ""))) return null;
  const r = await db.query(
    "SELECT id, claim_state, auto_approve_clubs FROM organisations WHERE id = $1", [orgId],
  );
  return r.rows[0] || null;
}

async function setAutoApprove(db, { orgId, user, value, audit = {} }) {
  if (typeof value !== "boolean") throw new ClubApprovalError(400, serviceText('auto_approve_clubs must be true or false'));
  const org = await getSettings(db, orgId);
  if (!org) throw new ClubApprovalError(404, serviceText('Organisation not found'));
  if (!isOrgAdminOf(user, org.id)) throw new ClubApprovalError(403, serviceText('Only this organisation\'s admins can change that'));
  if (org.claim_state !== "claimed") {
    throw new ClubApprovalError(
      409,
      serviceText('Clubs in a country without a federation on DivingHQ always join straight away'),
      "org_unclaimed",
    );
  }
  if (org.auto_approve_clubs !== value) {
    await db.query("UPDATE organisations SET auto_approve_clubs = $2 WHERE id = $1", [org.id, value]);
    await recordAudit(db, {
      ...audit,
      actor_id: user.id,
      org_id: org.id,
      entity_type: "org",
      entity_id: org.id,
      action: "org.club_settings_changed",
      metadata: { auto_approve_clubs: { from: org.auto_approve_clubs, to: value } },
    });
  }
  // Clubs already waiting stay waiting: switching this on isn't a way to
  // approve a queue nobody has looked at.
  return { auto_approve_clubs: value, claim_state: org.claim_state };
}

module.exports = {
  ClubApprovalError,
  CLUB_CODE_RE,
  PUBLIC_CLUB_JOIN,
  normaliseClubCode,
  assertCodeFree,
  checkDirectoryClub,
  visiblePendingSql,
  needsApproval,
  reviewerIds,
  submitForUser,
  askRegionsForUser,
  announceAutoJoin,
  countForUser,
  pendingClubFor,
  approve,
  reject,
  activateAllPending,
  deliver,
  getSettings,
  setAutoApprove,
  withTx,
};
