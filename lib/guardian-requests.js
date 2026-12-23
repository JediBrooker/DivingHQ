const { joinNotice, noticeText } = require('./service-copy.js');
// Guardian link requests (migration 083): who sees them, who decides,
// and who gets told.
//
// A parent asks to be linked to a child so they can pay the child's fees
// (routes/users.js). Under a real federation (claim_state 'claimed') the
// org admins decide, same as they always have. In a country the clubs
// started themselves there are no org admins, so the child's club
// decides: the admins of the club the child belongs to (users.club_id),
// or of the region that club is in, and the sysadmin when neither has
// anybody live. That's the ladder role requests climb, and the routing is
// literally theirs (nearestReviewers in lib/role-requests.js).
//
// The child's club, not the parent's. A parent often isn't in any club,
// and the child's club is the one that knows who their family is.
//
// Nobody decides a request they're part of. A club admin who is the
// parent (or the child) doesn't see it in their queue and can't approve
// it; it goes to a co-admin, the region or DivingHQ. Org admins review
// the way they did before this, the rule only covers the club levels.
//
// Scope, for the club levels: a club admin only sees and decides
// requests for children in a club they run, a region admin for children
// in the clubs of their region, and never in another org. It follows the
// child, so a child who moves club takes their request to the new club.
//
// routes/users.js (the list + review API) is the only caller today. The
// notices go out in-app and by email through lib/notices.js in the recipient’s language.

const notices = require("./notices");
const { nearestReviewers, DELEGATE_SCOPE } = require("./role-requests");

// What a reviewer needs to recognise the family: both names, the child's
// age (not the birthday) and club. Org admins also get dependent_dob,
// which User Manager already showed them.
const COLUMNS = `
  g.id, g.status, g.requested_at, g.org_id,
  gu.id AS guardian_id, gu.full_name AS guardian_name, gu.username AS guardian_username,
  du.id AS dependent_id, du.full_name AS dependent_name, du.username AS dependent_username,
  date_part('year', age(du.date_of_birth))::int AS dependent_age,
  c.name AS club_name`;

// A parent link for a junior profile (lib/juniors.js) is listed with the
// juniors, in the queue routes/juniors.js serves, so the payments-era
// queues below leave those out. Deciding one still comes through
// POST /api/guardian-requests/:id/review, same row, same rules.
const NOT_JUNIOR = `NOT EXISTS (SELECT 1 FROM junior_profiles jp
                         WHERE jp.user_id = g.dependent_user_id AND jp.status IN ('pending', 'active'))`;

// Pending links in the caller's org, every org for the sysadmin.
async function listForOrgAdmin(db, user) {
  const r = await db.query(
    `SELECT ${COLUMNS}, du.date_of_birth AS dependent_dob
       FROM guardians g
       JOIN users gu     ON gu.id = g.guardian_user_id
       JOIN users du     ON du.id = g.dependent_user_id
       LEFT JOIN clubs c ON c.id = du.club_id
      WHERE g.status = 'pending' AND ($2::boolean OR g.org_id = $1) AND ${NOT_JUNIOR}
      ORDER BY g.requested_at ASC`,
    [user.org_id, !!user.is_system_admin],
  );
  return r.rows;
}

// Pending links a club or region admin decides: children in a club they
// run (or in their region), unclaimed org, their own org, and not a
// request they're part of.
async function listForDelegate(db, user) {
  const r = await db.query(
    `SELECT ${COLUMNS}
       FROM guardians g
       JOIN organisations o ON o.id = g.org_id AND o.claim_state = 'unclaimed'
       JOIN users du        ON du.id = g.dependent_user_id AND du.org_id = g.org_id
       JOIN clubs c         ON c.id = du.club_id AND c.org_id = g.org_id AND c.status = 'active'
       JOIN users gu        ON gu.id = g.guardian_user_id
      WHERE g.status = 'pending' AND g.org_id = $2
        AND g.guardian_user_id <> $1 AND g.dependent_user_id <> $1
        AND ${DELEGATE_SCOPE} AND ${NOT_JUNIOR}
      ORDER BY g.requested_at ASC`,
    [user.id, user.org_id],
  );
  return r.rows;
}

// Can this club or region admin decide this one? link is a guardians
// row. Same conditions as listForDelegate, checked against where the
// child is now rather than when the parent asked.
async function delegateCanReview(db, user, link) {
  if (!link || !user) return false;
  if (link.guardian_user_id === user.id || link.dependent_user_id === user.id) return false;
  if (link.org_id !== user.org_id) return false;
  const r = await db.query(
    `SELECT 1
       FROM users du
       JOIN organisations o ON o.id = $2 AND o.claim_state = 'unclaimed'
       JOIN clubs c         ON c.id = du.club_id AND c.org_id = o.id AND c.status = 'active'
      WHERE du.id = $3 AND du.org_id = o.id AND ${DELEGATE_SCOPE}`,
    [user.id, link.org_id, link.dependent_user_id],
  );
  return r.rows.length > 0;
}

// Who to tell about a new request: { via, recipients }. The parent and
// the child are both left out, so a founder asking to pay for their own
// kid goes to a co-admin, the region or DivingHQ.
function reviewersFor(db, link) {
  return nearestReviewers(db, {
    orgId: link.org_id,
    memberId: link.dependent_user_id,
    except: [link.guardian_user_id, link.dependent_user_id],
  });
}

// Where each level decides, for the notice link and the email wording.
const PLACES = {
  club:     { path: "/club",   where: noticeText('on your club page (My club)') },
  region:   { path: "/region", where: noticeText('on your region page (My region)') },
  org:      { path: "/users",  where: noticeText('in the User Manager, on the Pending tab') },
  sysadmin: { path: "/users",  where: noticeText('in the User Manager, on the Pending tab') },
};

async function names(db, link) {
  const r = await db.query(
    `SELECT gu.full_name AS guardian_name, gu.username AS guardian_username,
            du.full_name AS dependent_name, c.name AS club_name,
            EXISTS (SELECT 1 FROM junior_profiles jp
                     WHERE jp.user_id = du.id AND jp.status IN ('pending', 'active')) AS is_junior
       FROM users du
       JOIN users gu     ON gu.id = $1
       LEFT JOIN clubs c ON c.id = du.club_id AND c.status = 'active'
      WHERE du.id = $2`,
    [link.guardian_user_id, link.dependent_user_id],
  );
  return r.rows[0] || {};
}

// A new request: tell the nearest level with someone live. Returns which
// level that was and how many heard, for the logs and the tests.
//
// Once a day per parent and child. Otherwise withdrawing and asking again
// would email a club admin as often as the parent felt like it, and the
// first notice already points at the queue the new request sits in.
async function notifyReviewers(db, deps, link) {
  const again = await db.query(
    `SELECT 1 FROM guardians
      WHERE org_id = $1 AND guardian_user_id = $2 AND dependent_user_id = $3
        AND id <> $4 AND requested_at > now() - interval '24 hours'
      LIMIT 1`,
    [link.org_id, link.guardian_user_id, link.dependent_user_id, link.id],
  );
  if (again.rows.length) return { via: null, notified: 0 };
  const { via, recipients } = await reviewersFor(db, link);
  if (!recipients.length) return { via, notified: 0 };
  const n = await names(db, link);
  const parent = n.guardian_name || noticeText("Someone");
  const child = n.dependent_name || noticeText("a member");
  const place = PLACES[via] || PLACES.org;
  const body = joinNotice([
    joinNotice([
      noticeText('{0}{1} asked to be linked to {2}', parent, n.guardian_username ? ` (@${n.guardian_username})` : "", child),
      noticeText('{0} as their parent or guardian on DivingHQ.', n.club_name ? noticeText(', a member of {0},', n.club_name) : ""),
    ]),
    "",
    joinNotice([
      noticeText('Once linked, {0} can pay {1}\'s entry fees, membership and other charges, and see what {2} owes and has paid. ', parent, child, child),
      noticeText('Only approve it if you know {0} really is {1}\'s parent or guardian.', parent, child),
    ]),
    "",
    noticeText('You can approve or reject it {0}.', place.where),
  ], "\n");
  await notices.deliver(deps || {}, [{
    userIds: recipients.map((x) => x.id),
    category: "guardian_request",
    title: noticeText('{0} asked to be {1}\'s guardian', parent, child),
    body: noticeText('Approve it only if you know they\'re {0}\'s parent or guardian.', child),
    action_url: place.path,
    data: { guardian_link_id: link.id, dependent_user_id: link.dependent_user_id },
    email: { subject: noticeText('Guardian link request: {0} for {1}', parent, child), body },
  }], { tag: "guardian requests" });
  return { via, notified: recipients.length };
}

// The parent hears how it went, so they aren't left refreshing
// /guardians to find out. A junior's parent link isn't about paying
// (payments may well be off), so that one says what it is for.
async function notifyDecision(db, deps, link, decision) {
  const n = await names(db, link);
  const child = n.dependent_name || noticeText('your dependent');
  const approved = decision === "approved";
  if (n.is_junior) {
    await notices.deliver(deps || {}, [{
      userIds: [link.guardian_user_id],
      category: "guardian_decision",
      title: approved ? noticeText('You\'re now linked to {0}', child) : noticeText('Your link to {0} wasn\'t approved', child),
      body: approved
        ? noticeText('You\'ll get {0}\'s meet notifications, and {1}\'s profile is on your Junior divers page.', child, child)
        : noticeText('If you think that\'s a mistake, get in touch with {0}\'s club.', child),
      action_url: "/juniors",
      data: { guardian_link_id: link.id, dependent_user_id: link.dependent_user_id, decision },
    }], { tag: "guardian requests" });
    return;
  }
  await notices.deliver(deps || {}, [{
    userIds: [link.guardian_user_id],
    category: "guardian_decision",
    title: approved
      ? noticeText('You\'re now linked to {0}', child)
      : noticeText('Your request to be linked to {0} was turned down', child),
    body: approved
      ? noticeText('You can pay for {0} now: pick them under "Paying for" on Membership or Charges.', child)
      : noticeText('If you think that\'s a mistake, get in touch with {0}\'s club.', child),
    action_url: "/guardians",
    data: { guardian_link_id: link.id, dependent_user_id: link.dependent_user_id, decision },
  }], { tag: "guardian requests" });
}

module.exports = {
  listForOrgAdmin,
  listForDelegate,
  delegateCanReview,
  reviewersFor,
  notifyReviewers,
  notifyDecision,
};
