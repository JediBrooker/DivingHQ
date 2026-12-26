// Render only at the public boundary. The cached sporting result, official
// roster and the identifiers used to submit scores must not be rewritten.
const { publicId } = require("./public-id");
const { EVENT_DATE } = require("../db/queries");
const { isUuid } = require("./uuid");

const today = "(now() AT TIME ZONE 'UTC')::date";
const age = (alias) => `extract(year FROM age(${today}, ${alias}.date_of_birth))`;
const protectedSql = (alias = "u", date = today) =>
  `protect_diver(${alias}.date_of_birth, ${alias}.deleted_at, ${alias}.results_hidden, (${date})::date)`;

// Only the latest affirmative decision can apply. Permissions lapse at
// the next authority boundary and never transfer to a new guardian link.
const permissionSql = `
  LEFT JOIN LATERAL (
    SELECT * FROM result_permissions rp
    WHERE rp.diver_id=u.id AND rp.event_id=e.id ORDER BY rp.id DESC LIMIT 1
  ) p ON true
  LEFT JOIN guardians g ON g.id=p.guardian_id AND g.status='approved'
    AND g.dependent_user_id=u.id AND g.org_id=u.org_id AND g.guardian_user_id=p.actor_id
  LEFT JOIN users a ON a.id=p.actor_id AND a.deleted_at IS NULL AND a.suspended_at IS NULL`;
const canPublishSql = `COALESCE(p.publish AND p.notice_version=1 AND p.expires_at>now()
  AND NOT u.results_hidden AND u.deleted_at IS NULL AND u.date_of_birth IS NOT NULL
  AND ((p.basis='guardian' AND ${age("u")} < 15 AND g.id IS NOT NULL AND ${age("a")}>=18)
    OR (p.basis='self' AND a.id=u.id AND ${age("u")}>=15)), false)`;

// Read the phase from the event on the primary, even for cached boards and
// socket replays. A live name never implies a public profile.
const showJuniorName = `u.date_of_birth IS NOT NULL AND NOT u.results_hidden
  AND u.deleted_at IS NULL AND NOT e.is_rehearsal
  AND (e.status='Live' OR NOT u.history_hidden)
  AND (${canPublishSql} OR (p.id IS NULL AND
       (e.status='Live' OR (e.status='Completed' AND NOT e.legacy_result_privacy))))`;

// An earlier permission covered the name alone. For new scoreboards read
// the entry, not today's club or a cached Control Room display string.
// event_rep_ids falls back to the profile for old entries, so require an
// actual entry (including a partner who has no dive-list row of their own).
const scoreboardAffiliation = `CASE WHEN NOT e.legacy_result_privacy AND p.id IS NULL
  AND ${protectedSql("u", EVENT_DATE)} THEN (
    SELECT json_build_object('club_name', c.name, 'club_code', c.short_code,
                             'country_code', event_rep_code(e.id, u.id, o.country_code))
    FROM event_rep_ids(e.id, u.id) r
    JOIN organisations o ON o.id = u.org_id
    LEFT JOIN clubs c ON c.id = r.club_id AND c.status = 'active'
    WHERE EXISTS (SELECT FROM competitor_dive_lists d WHERE d.event_id=e.id
                  AND (d.competitor_id=u.id OR d.partner_id=u.id))
  ) END`;

function key(event, id) {
  return event + "/" + id;
}
function anonymous(event, id) {
  const handle = publicId("comp", event, id) || "unlisted";
  return { id: "private-" + handle, name: "Diver " + handle.slice(0, 6).toUpperCase() };
}

// One batch on the primary, even for a programme with multiple events.
// Running after a cache hit lets a withdrawal take effect immediately.
async function resultPolicy(db, event, rows, { scoreboard = false } = {}) {
  const pairs = new Map();
  for (const row of rows) {
    const eventId = event || row.event_id;
    for (const id of [row.competitor_id, row.partner_id]) {
      if (isUuid(id) && (eventId == null || isUuid(eventId))) pairs.set(key(eventId, id), [eventId, id]);
    }
  }
  const decisions = new Map();
  if (pairs.size) {
    const list = [...pairs.values()];
    const result = await db.query(
      `SELECT ids.event_id,u.id, ${protectedSql("u", EVENT_DATE)} AS restricted,
              CASE WHEN ${showJuniorName} THEN u.full_name END AS permitted
              ${scoreboard ? ", " + scoreboardAffiliation + " AS affiliation" : ""}
       FROM unnest($1::uuid[], $2::uuid[]) ids(event_id,diver_id)
       LEFT JOIN events e ON e.id=ids.event_id JOIN users u ON u.id=ids.diver_id
       ${permissionSql}`,
      [list.map((pair) => pair[0]), list.map((pair) => pair[1])],
    );
    for (const r of result.rows) {
      const mask = anonymous(r.event_id, r.id);
      if (r.permitted) {
        mask.name = r.permitted;
        mask.affiliation = r.affiliation;
      }
      decisions.set(key(r.event_id, r.id), r.restricted ? mask : null);
    }
  }
  function lookup(eventId, id) {
    if (!id) return null;
    const k = key(eventId, id);
    return decisions.has(k) ? decisions.get(k) : anonymous(eventId, id);
  }
  function render(source) {
    const eventId = event || source.event_id;
    const lead = lookup(eventId, source.competitor_id);
    const partner = lookup(eventId, source.partner_id);
    const row = { ...source };
    if (lead) {
      row.competitor_id = lead.id;
      for (const f of ["full_name", "diver_name", "competitor_name", "diverName", "name"]) {
        if (f in row) row[f] = lead.name;
      }
      for (const f of ["club_name", "club_code", "country_code"]) {
        if (f in row) row[f] = lead.affiliation?.[f] ?? null;
      }
      for (const f of [
        "club_id",
        "country",
        "org_id",
        "org_name",
        "public_slug",
        "nationality",
        "date_of_birth",
        "gender",
        "photo_url",
      ]) {
        if (f in row) row[f] = null;
      }
    }
    if (partner) {
      row.partner_id = partner.id;
      if ("partner_name" in row) row.partner_name = partner.name;
      for (const f of ["partner_country", "partner_country_code"]) {
        if (f in row) row[f] = partner.affiliation?.country_code ?? null;
      }
      if ("partner_club" in row) row.partner_club = partner.affiliation?.club_name ?? null;
    }
    if (lead || partner) {
      for (const f of ["team_name", "team_code"]) if (f in row) row[f] = null;
    }
    return row;
  }
  return { render, lookup };
}

async function publicRows(db, event, rows) {
  const { render } = await resultPolicy(db, event, rows);
  return rows.map(render);
}
async function publicBoard(db, event, board) {
  if (board.rounds) {
    const { render } = await resultPolicy(
      db,
      event,
      board.rounds.flatMap((r) => r.rankings),
      { scoreboard: true },
    );
    return { rounds: board.rounds.map((r) => ({ ...r, rankings: r.rankings.map(render) })) };
  }
  const { render } = await resultPolicy(db, event, [
    ...board.standings,
    ...board.history,
    ...board.upcoming,
    ...board.records,
  ], { scoreboard: true });
  return {
    ...board,
    standings: board.standings.map(render),
    history: board.history.map(render),
    upcoming: board.upcoming.map(render),
    records: board.records.map(render).filter((row) => !row.competitor_id?.startsWith("private-")),
  };
}

module.exports = { protectedSql, age, permissionSql, canPublishSql, resultPolicy, publicRows, publicBoard };

// Never trust the controller's old display snapshot as a publication decision.
// Limit the fields on acknowledgements and nested announcements too.
async function spectatorPacket(db, event, type, source) {
  if (type === "final_score_announced") {
    // Consumers fetch current standings. A queued announcement may predate
    // a withdrawal, including nested partner and team names.
    return { event_id: event };
  }
  if (type === "conflict_pending" || type === "judge_signal") return null;
  if (type === "record_broken") {
    const { lookup } = await resultPolicy(db, event, [{ competitor_id: source.holder_id }]);
    const hidden = lookup(event, source.holder_id);
    if (hidden) return null;
    return { ...source, prev_holder_name: null };
  }
  const row = { ...source };
  if (type === "state_update") {
    // The control room starts from a full roster row. Never forward an
    // incidental private column or additional fields from a stored snapshot.
    const fields = new Set([
      "event_id",
      "eventName",
      "competitor_id",
      "full_name",
      "diverName",
      "diveCode",
      "dive_code",
      "position",
      "description",
      "round_number",
      "partner_id",
      "partner_name",
      "partner_country",
      "club_name",
      "club_code",
      "country_code",
      "status",
      "dd",
      "degree_of_difficulty",
      "height",
      "board",
      "team_id",
      "team_name",
      "team_code",
      "public_id",
      "start_order",
      "dive_number",
      "dive_id",
      "is_synchro",
    ]);
    for (const field of Object.keys(row)) if (!fields.has(field)) delete row[field];
  }
  if (type === "state_update" && isUuid(row.competitor_id)) {
    const pair = await db.query(
      `SELECT partner_id FROM competitor_dive_lists
       WHERE event_id=$1 AND competitor_id=$2 AND round_number=$3`,
      [event, row.competitor_id, row.round_number],
    );
    if (pair.rows[0]?.partner_id) row.partner_id = pair.rows[0].partner_id;
    if (!row.partner_id) {
      delete row.partner_name;
      delete row.partner_country;
    }
  }
  if (type === "score_corrected") {
    delete row.actor_user_id;
    // Referee calls are structured decisions already announced in public.
    if (!/^referee:(failed|cap\(\d+(?:\.\d+)?\))$/.test(row.reason)) delete row.reason;
  }
  const { render } = await resultPolicy(db, event, [row], { scoreboard: type === "state_update" });
  return render(row);
}

// Authorise recipients when sending, including demotion, token revocation
// and changes to the panel after the socket joined. Spectating an event or
// sharing a country account never confers access to official identities.
async function officialSockets(db, event, sockets) {
  const signed = sockets.filter((s) => isUuid(s.userId) && Number.isInteger(s.userTokenVersion));
  if (!signed.length) return [];
  const { enrolmentDueSql, enforceMfa } = require("./privileged-access");
  const { rows } = await db.query(
    `SELECT u.id,u.token_version FROM users u JOIN events e ON e.id=$1
     LEFT JOIN meets m ON m.id=e.meet_id LEFT JOIN organisations o ON o.id=u.org_id
     WHERE u.id=ANY($2::uuid[]) AND u.deleted_at IS NULL AND u.suspended_at IS NULL
       AND (u.is_system_admin OR o.status='active')
       AND (u.date_of_birth IS NULL OR ${age("u")}>=13)
       AND (${enforceMfa() ? `u.totp_enabled_at IS NOT NULL OR NOT ${enrolmentDueSql}` : "TRUE"})
       AND (u.is_system_admin OR EXISTS(SELECT 1 FROM event_judges j WHERE j.event_id=e.id AND j.judge_id=u.id)
         OR (u.org_id=e.org_id AND (
           EXISTS(SELECT 1 FROM user_org_roles r WHERE r.user_id=u.id AND r.org_id=e.org_id
             AND r.role IN ('meet_manager','referee','org_admin'))
           OR EXISTS(SELECT 1 FROM event_managers em WHERE em.event_id=e.id AND em.user_id=u.id)
           OR EXISTS(SELECT 1 FROM club_admins a WHERE a.user_id=u.id AND a.org_id=e.org_id AND a.club_id=m.host_club_id)
           OR EXISTS(SELECT 1 FROM region_admins a WHERE a.user_id=u.id AND a.org_id=e.org_id AND
             a.region_id IN (m.host_region_id,(SELECT c.region_id FROM clubs c WHERE c.id=m.host_club_id))))))`,
    [event, [...new Set(signed.map((s) => s.userId))]],
  );
  const allowed = new Map(rows.map((r) => [r.id, r.token_version]));
  return signed.filter((s) => allowed.get(s.userId) === s.userTokenVersion).map((s) => s.id);
}

async function emitResult(io, db, event, type, body) {
  try {
    const room = "event:" + event;
    const members = io.sockets?.adapter?.rooms?.get(room);
    const sockets = Array.from(members || [], (id) => io.sockets.sockets.get(id)).filter(Boolean);
    const staff = await officialSockets(db, event, sockets);
    if (staff.length) io.to(staff).emit(type, body);
    const safe = await spectatorPacket(db, event, type, body);
    if (safe) {
      const target = io.to(room);
      (staff.length ? target.except(staff) : target).emit(type, safe);
    }
  } catch (error) {
    // A committed score is still committed if the projection fails.
    // Never retry by broadcasting the unfiltered object.
    console.error("[result publication]", type, error.message);
  }
}

module.exports.spectatorPacket = spectatorPacket;
module.exports.officialSockets = officialSockets;
module.exports.emitResult = emitResult;
