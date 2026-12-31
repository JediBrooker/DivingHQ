const { serviceText } = require('../lib/service-copy.js');
// Meet routes: a meet bundles multiple events. Public readable
// (any spectator can browse meets) but write-restricted to
// org_admin / meet_manager.
//
//   GET    /api/orgs/:id/meets       list meets in an org (public)
//   GET    /api/meets/:id            public detail (meet + events)
//   POST   /api/meets                create
//   PUT    /api/meets/:id            update
//   DELETE /api/meets/:id            remove (events become standalone)
//   PUT    /api/events/:id/meet      assign / re-assign / detach
//
// Mounted via:
//   app.use(require('./routes/meets')({ … }))

const express = require("express");
const { PARTICIPATING_FEDERATIONS } = require("../lib/event-visibility");
const { buildReadinessFromRow } = require("../lib/workflow");
const { pendingSignoffCte } = require("../lib/signoff-sql");
const { detectConflicts } = require("../lib/schedule-conflicts");
const { retirePendingPayment } = require("../lib/payment-lifecycle");

// Render one CSV cell. Two concerns layered here:
//   1. RFC-4180 quoting: wrap in double-quotes (and double any
//      embedded quote) when the value contains a quote, comma or
//      newline.
//   2. Formula-injection neutralisation (OWASP): a cell whose
//      first character is one of = + - @ \t \r gets interpreted as
//      a formula by Excel / Google Sheets / LibreOffice on open.
//      Org / federation / diver / event names are user-controlled
//      and flow into this export, so a name like
//      `=HYPERLINK("http://evil","click")` would execute. Hacky but
//      it works: prefix a single apostrophe so the spreadsheet
//      treats it as literal text. The apostrophe itself only trips
//      the quoting rule below if other special chars are present;
//      on its own it's a harmless leading character the spreadsheet
//      strips on display.
const CSV_FORMULA_TRIGGERS = new Set(["=", "+", "-", "@", "\t", "\r"]);
function csvCell(value) {
  let s = value == null ? "" : String(value);
  if (s.length && CSV_FORMULA_TRIGGERS.has(s[0])) {
    s = `'${s}`;
  }
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

module.exports = function createMeetsRouter({
  pool,
  optionalAuth,
  requireMeetEditor,
  requireEventManager,
  payments,
  // Club-hosted meets (migration 087). Optional: without them the
  // router behaves exactly as before, org-wide editors only.
  requireMeetOrClubEditor,
  isMeetHostAdmin,
  // Optional: cleared for the meet's events when represent_as changes.
  scoreboardCache,
}) {
  if (!pool) throw new Error("createMeetsRouter requires { pool, … }");
  const router = express.Router();
  const maybeAuth = optionalAuth || ((req, _res, next) => next());

  // What divers represent on this meet's scoreboards (migration 090).
  const REPRESENT_AS = ["country", "region", "club"];

  // org_admin / meet_manager, the org-wide meet editors.
  function isOrgEditor(user) {
    const roles = user?.org_roles || [];
    return roles.includes("org_admin") || roles.includes("meet_manager");
  }

  // Org editors, or club admins (who requireEditableMeet then pins to
  // their own club's meets). req.clubAdminOf is set for the latter.
  const meetEditorGate = requireMeetOrClubEditor || requireMeetEditor;

  function hasOwn(obj, key) {
    return Object.prototype.hasOwnProperty.call(obj || {}, key);
  }

  function sendReadinessCsv(res, report) {
    const header = [
      "event",
      "status",
      "ready",
      "next_action",
      "blockers",
      "active_divers",
      "incomplete_divers",
      "missing_dive_rows",
      "judges",
      "required_judges",
      "late_arrivals_pending",
      "synchro_pairs_pending",
      "federations",
    ];
    const lines = [header.map(csvCell).join(",")];
    for (const row of report.events) {
      lines.push([
        row.event_name,
        row.status,
        row.ready ? "yes" : "no",
        row.next_action?.label || "",
        row.blockers.map((b) => b.label).join("; "),
        row.active_diver_count,
        row.incomplete_diver_count,
        row.missing_dive_rows,
        row.judge_count,
        row.required_judges,
        row.late_arrival_pending_count,
        row.synchro_pending_count,
        row.federations.map((f) =>
          serviceText("{0}{1}: {2} active, {3} incomplete", f.org_name, f.country_code ? ` (${f.country_code})` : "", f.active_diver_count, f.incomplete_diver_count)
        ).join("; "),
      ].map(csvCell).join(","));
    }
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="meet-readiness-${report.meet.id}.csv"`,
    );
    res.send(`${lines.join("\n")}\n`);
  }

  async function buildMeetReadinessReport(db, meetId, user) {
    const meetRes = await db.query(
      `SELECT m.id, m.name, m.venue, m.start_date, m.end_date,
              m.org_id, o.name AS org_name, o.country_code
         FROM meets m
         JOIN organisations o ON o.id = m.org_id
        WHERE m.id = $1
          AND ($2::boolean OR m.org_id = $3)`,
      [meetId, !!user.is_system_admin, user.org_id],
    );
    if (!meetRes.rows.length) return null;

    const rows = await db.query(
      `WITH visible_events AS (
         SELECT e.id, e.name, e.status, e.number_of_judges,
                e.total_rounds, e.event_type,
                e.scheduled_at, e.entries_close_at, e.is_rehearsal,
                e.check_in_done_at, e.dive_order_randomised_at,
                e.dive_order_signed_off_at, e.created_at
           FROM events e
          WHERE e.meet_id = $1
            AND ($2::boolean OR e.org_id = $3)
       ),
       roster AS (
         SELECT cdl.event_id,
                COUNT(DISTINCT cdl.competitor_id)
                  FILTER (WHERE cdl.withdrawn_at IS NULL AND cdl.is_reserve = FALSE)::int AS active_diver_count,
                COUNT(DISTINCT cdl.competitor_id)
                  FILTER (WHERE cdl.withdrawn_at IS NULL AND cdl.is_reserve = TRUE)::int AS reserve_count,
                COUNT(DISTINCT cdl.competitor_id)
                  FILTER (WHERE cdl.withdrawn_at IS NOT NULL)::int AS withdrawn_count,
                COUNT(*)
                  FILTER (WHERE cdl.withdrawn_at IS NULL AND cdl.is_reserve = FALSE AND cdl.dive_id IS NULL)::int AS missing_dive_rows,
                COUNT(DISTINCT cdl.competitor_id)
                  FILTER (
                    WHERE cdl.withdrawn_at IS NULL
                      AND cdl.is_reserve = FALSE
                      AND cdl.late_arrival_flag = TRUE
                      AND COALESCE(cdl.late_arrival_decision, 'pending') = 'pending'
                  )::int AS late_arrival_pending_count,
                COUNT(DISTINCT cdl.competitor_id)
                  FILTER (
                    WHERE cdl.withdrawn_at IS NULL
                      AND cdl.is_reserve = FALSE
                      AND ve.event_type::text = 'synchro_pair'
                      AND cdl.partner_id IS NULL
                  )::int AS synchro_pending_count
           FROM competitor_dive_lists cdl
           JOIN visible_events ve ON ve.id = cdl.event_id
          GROUP BY cdl.event_id
       ),
       incomplete AS (
         SELECT event_id, COUNT(*)::int AS incomplete_diver_count
           FROM (
             SELECT cdl.event_id, cdl.competitor_id
               FROM competitor_dive_lists cdl
               JOIN visible_events ve ON ve.id = cdl.event_id
              WHERE cdl.withdrawn_at IS NULL
                AND cdl.is_reserve = FALSE
              GROUP BY cdl.event_id, cdl.competitor_id, ve.total_rounds
             HAVING COUNT(*) < ve.total_rounds
                 OR COUNT(*) FILTER (WHERE cdl.dive_id IS NULL) > 0
           ) x
          GROUP BY event_id
       ),
       judges AS (
         SELECT ej.event_id, COUNT(*)::int AS judge_count
           FROM event_judges ej
           JOIN visible_events ve ON ve.id = ej.event_id
          GROUP BY ej.event_id
       ),
       ${pendingSignoffCte({ events: "visible_events" })},
       federation_rows AS (
         -- org_id is the diver's home federation. The LEFT JOINs keep a
         -- row even for an orphaned entry whose user/org is missing (a
         -- defensive case FK integrity normally prevents); such rows get
         -- org_id = NULL and bucket together under 'Unknown federation'.
         -- We emit NULL rather than a synthetic id (an earlier version
         -- substituted the event id, which read like a real org_id and
         -- could mislead a consumer). Postgres groups NULLs as one bucket,
         -- so the per-event orphan grouping is unchanged.
         SELECT cdl.event_id,
                u.org_id AS org_id,
                COALESCE(o.name, 'Unknown federation') AS org_name,
                o.country_code,
                COUNT(DISTINCT cdl.competitor_id)
                  FILTER (WHERE cdl.withdrawn_at IS NULL AND cdl.is_reserve = FALSE)::int AS active_diver_count,
                COUNT(DISTINCT cdl.competitor_id)
                  FILTER (WHERE cdl.withdrawn_at IS NULL AND cdl.is_reserve = FALSE AND cdl.dive_id IS NULL)::int AS missing_dive_rows
           FROM competitor_dive_lists cdl
           JOIN visible_events ve ON ve.id = cdl.event_id
           LEFT JOIN users u ON u.id = cdl.competitor_id
           LEFT JOIN organisations o ON o.id = u.org_id
          GROUP BY cdl.event_id, u.org_id, COALESCE(o.name, 'Unknown federation'), o.country_code
       ),
       federation_incomplete AS (
         SELECT event_id, org_id, COUNT(*)::int AS incomplete_diver_count
           FROM (
             SELECT cdl.event_id, u.org_id, cdl.competitor_id
               FROM competitor_dive_lists cdl
               JOIN visible_events ve ON ve.id = cdl.event_id
               JOIN users u ON u.id = cdl.competitor_id
              WHERE cdl.withdrawn_at IS NULL
                AND cdl.is_reserve = FALSE
              GROUP BY cdl.event_id, u.org_id, cdl.competitor_id, ve.total_rounds
             HAVING COUNT(*) < ve.total_rounds
                 OR COUNT(*) FILTER (WHERE cdl.dive_id IS NULL) > 0
           ) x
          GROUP BY event_id, org_id
       ),
       federations AS (
         SELECT fr.event_id,
                COALESCE(json_agg(json_build_object(
                  'org_id', fr.org_id,
                  'org_name', fr.org_name,
                  'country_code', fr.country_code,
                  'active_diver_count', fr.active_diver_count,
                  'missing_dive_rows', fr.missing_dive_rows,
                  'incomplete_diver_count', COALESCE(fi.incomplete_diver_count, 0)
                ) ORDER BY fr.org_name), '[]'::json) AS federation_readiness
           FROM federation_rows fr
           LEFT JOIN federation_incomplete fi
             ON fi.event_id = fr.event_id AND fi.org_id = fr.org_id
          GROUP BY fr.event_id
       )
       SELECT ve.id, ve.name, ve.status, ve.number_of_judges,
              ve.scheduled_at, ve.entries_close_at, ve.is_rehearsal,
              ve.check_in_done_at, ve.dive_order_randomised_at,
              ve.dive_order_signed_off_at,
              COALESCE(roster.active_diver_count, 0)::int AS active_diver_count,
              COALESCE(roster.reserve_count, 0)::int AS reserve_count,
              COALESCE(roster.withdrawn_count, 0)::int AS withdrawn_count,
              COALESCE(roster.missing_dive_rows, 0)::int AS missing_dive_rows,
              COALESCE(roster.late_arrival_pending_count, 0)::int AS late_arrival_pending_count,
              COALESCE(roster.synchro_pending_count, 0)::int AS synchro_pending_count,
              COALESCE(incomplete.incomplete_diver_count, 0)::int AS incomplete_diver_count,
              COALESCE(judges.judge_count, 0)::int AS judge_count,
              pending_signoff.pending_signoff_referee_name,
              COALESCE(federations.federation_readiness, '[]'::json) AS federation_readiness
         FROM visible_events ve
         LEFT JOIN roster ON roster.event_id = ve.id
         LEFT JOIN incomplete ON incomplete.event_id = ve.id
         LEFT JOIN judges ON judges.event_id = ve.id
         LEFT JOIN pending_signoff ON pending_signoff.event_id = ve.id
         LEFT JOIN federations ON federations.event_id = ve.id
        ORDER BY ve.scheduled_at NULLS LAST, ve.created_at ASC`,
      [meetId, !!user.is_system_admin, user.org_id],
    );

    const events = rows.rows.map((row) => {
      const readiness = buildReadinessFromRow(row);
      return {
        ...readiness,
        incomplete_diver_count: Number(row.incomplete_diver_count || 0),
        missing_dive_rows: Number(row.missing_dive_rows || 0),
        late_arrival_pending_count: Number(row.late_arrival_pending_count || 0),
        synchro_pending_count: Number(row.synchro_pending_count || 0),
        federations: Array.isArray(row.federation_readiness) ? row.federation_readiness : [],
      };
    });

    let conflicts = [];
    try {
      conflicts = await detectConflicts(meetId, db);
    } catch (err) {
      console.error("[Meet Readiness Conflicts Skipped]", err.message);
    }
    const hardConflicts = conflicts.filter((c) => c.severity === "hard").length;
    const softConflicts = conflicts.filter((c) => c.severity !== "hard").length;

    return {
      meet: meetRes.rows[0],
      summary: {
        event_count: events.length,
        ready_count: events.filter((event) => event.ready).length,
        blocker_count: events.reduce((sum, event) => sum + event.blockers.length, 0),
        late_arrival_pending_count: events.reduce((sum, event) => sum + event.late_arrival_pending_count, 0),
        synchro_pending_count: events.reduce((sum, event) => sum + event.synchro_pending_count, 0),
        hard_conflict_count: hardConflicts,
        soft_conflict_count: softConflicts,
      },
      events,
      conflicts,
    };
  }

  async function requireEditableMeet(db, req, res) {
    const r = await db.query(
      "SELECT id, org_id, host_club_id FROM meets WHERE id = $1",
      [req.params.id],
    );
    if (!r.rows.length) {
      res.status(404).json({ error: serviceText('Meet not found') });
      return null;
    }
    const meet = r.rows[0];
    if (!req.user?.is_system_admin && meet.org_id !== req.user?.org_id) {
      res.status(403).json({ error: serviceText('Cannot manage meets in other organisations') });
      return null;
    }
    // Got past meetEditorGate as a club or region admin: only the meets
    // they host, never a neighbour's or the org's.
    if (!req.user?.is_system_admin && !isOrgEditor(req.user)) {
      if (!isMeetHostAdmin || !(await isMeetHostAdmin(meet.id, req.user.id))) {
        res.status(403).json({ error: serviceText('You can only manage meets your club hosts') });
        return null;
      }
    }
    return meet;
  }

  // Sponsor URL hardening. The sponsor_link_url field renders into
  // a Vue :href binding on the public meet detail page, so any
  // visitor (including not-yet-signed-in spectators) clicks
  // whatever a meet manager pasted in. Reject anything that isn't
  // a parsable absolute http/https URL, this blocks javascript: /
  // data: / file: schemes that would otherwise become a one-click
  // session takeover. sponsor_logo_url is image src so we apply
  // the same allowlist for defence in depth.
  //
  // Migration 045 also writes server-relative paths into this
  // field (e.g. `/api/meets/<id>/sponsor-logos/<logo-id>/image`)
  // when an uploaded logo replaces an external URL. Accept those
  // too, they're same-origin, parsed by the browser as
  // <current-host>/api/... and can't carry a javascript: scheme.
  function safeHttpUrl(u) {
    if (u == null || u === "") return null;
    if (typeof u !== "string") return null;
    // Same-origin relative path. Must start with a single `/`
    // (not `//host`, that's a protocol-relative URL pointing
    // off-origin) and stay under /api/ to limit the surface to
    // backend-served content.
    if (/^\/api\/[^\s]+$/.test(u)) return u;
    try {
      const parsed = new URL(u);
      return ["http:", "https:"].includes(parsed.protocol) ? u : null;
    } catch { return null; }
  }
  function rejectIfUnsafeUrl(res, label, raw) {
    if (raw == null || raw === "") return null;
    const cleaned = safeHttpUrl(raw);
    if (cleaned === null) {
      res.status(400).json({
        error: serviceText('{0} must be an absolute http(s) URL or a /api/… path', label),
      });
      return false;   // sentinel: caller bails
    }
    return cleaned;
  }

  // List meets in an organisation. Public, used by the
  // Scoreboard list to group events by meet.
  router.get("/api/orgs/:id/meets", async (req, res) => {
    try {
      const r = await pool.query(
        `SELECT m.*,
                -- The host club's region, so the SPA can tell a region
                -- admin which club-hosted meets fall under them.
                (SELECT hc.region_id FROM clubs hc WHERE hc.id = m.host_club_id) AS host_club_region_id,
                COUNT(e.id)::int AS event_count,
                COUNT(e.id) FILTER (WHERE e.status = 'Live')::int      AS live_count,
                COUNT(e.id) FILTER (WHERE e.status = 'Completed')::int AS completed_count
         FROM meets m
         LEFT JOIN events e ON e.meet_id = m.id
         WHERE m.org_id = $1
         GROUP BY m.id
         ORDER BY COALESCE(m.start_date, m.created_at) DESC`,
        [req.params.id],
      );
      res.json(r.rows);
    } catch (err) {
      console.error("[List Meets Error]", err.message);
      res.status(500).json([]);
    }
  });

  // All meets across every federation: sysadmin only. Powers the
  // Meet Manager's cross-org view so a system admin sees (and can
  // open) every federation's meets, not just thier own org's. The
  // org_name / country_code let the rail label which federation
  // each meet belongs to.
  router.get("/api/meets", maybeAuth, async (req, res) => {
    if (!req.user?.is_system_admin) {
      return res.status(403).json([]);
    }
    try {
      const r = await pool.query(
        `SELECT m.*, o.name AS org_name, o.country_code,
                COUNT(e.id)::int AS event_count,
                COUNT(e.id) FILTER (WHERE e.status = 'Live')::int      AS live_count,
                COUNT(e.id) FILTER (WHERE e.status = 'Completed')::int AS completed_count
         FROM meets m
         JOIN organisations o ON o.id = m.org_id
         LEFT JOIN events e ON e.meet_id = m.id
         GROUP BY m.id, o.name, o.country_code
         ORDER BY COALESCE(m.start_date, m.created_at) DESC`,
      );
      res.json(r.rows);
    } catch (err) {
      console.error("[List All Meets Error]", err.message);
      res.status(500).json([]);
    }
  });

  // Public meet detail: meet metadata + every event nested
  // inside, in a shape suitable for the public landing page.
  router.get("/api/meets/:id", maybeAuth, async (req, res) => {
    try {
      const meetRes = await pool.query(
        `SELECT m.*, o.name AS org_name, o.country_code, o.id AS org_id
         FROM meets m
         JOIN organisations o ON o.id = m.org_id
         WHERE m.id = $1`,
        [req.params.id],
      );
      if (!meetRes.rows.length)
        return res.status(404).json({ error: serviceText('Meet not found') });
      const meetRow = meetRes.rows[0];
      const callerOrgId = req.user?.org_id || null;
      const canSeePrivate =
        !!req.user?.is_system_admin || (callerOrgId && callerOrgId === meetRow.org_id);
      const visibleSql = canSeePrivate
        ? "e.meet_id = $1"
        : callerOrgId
          ? `e.meet_id = $1
             AND (
               e.status IN ('Live','Completed')
               OR EXISTS (
                 SELECT 1 FROM ${PARTICIPATING_FEDERATIONS} epo_vis
                  WHERE epo_vis.event_id = e.id AND epo_vis.org_id = $2
               )
             )`
          : "e.meet_id = $1 AND e.status IN ('Live','Completed')";
      const visibleParams = callerOrgId && !canSeePrivate
        ? [req.params.id, callerOrgId]
        : [req.params.id];
      const eventsRes = await pool.query(
        `SELECT e.id, e.name, e.gender, e.height, e.total_rounds,
                e.number_of_judges, e.event_type, e.status, e.created_at,
                e.event_format, e.parent_event_id,
                COALESCE(stat.competitor_count, 0)::int AS competitor_count
         FROM events e
         LEFT JOIN LATERAL (
           SELECT COUNT(DISTINCT s.competitor_id) AS competitor_count
           FROM scores s WHERE s.event_id = e.id
         ) stat ON true
         WHERE ${visibleSql}
         ORDER BY
           CASE e.status
             WHEN 'Live'      THEN 0
             WHEN 'Upcoming'  THEN 1
             WHEN 'Completed' THEN 2
           END,
           e.created_at ASC`,
        visibleParams,
      );
      // Union of every other federation invited onto any event
      // in this meet, drives the "Participating: AUS NZL FIJ"
      // strip on the public landing page so spectators see at a
      // glance which countries are competing. Empty array when
      // every event in the meet is domestic-only.
      const partOrgsRes = await pool.query(
        `SELECT DISTINCT o.id AS org_id, o.name AS org_name,
                         o.country_code, o.slug AS org_slug
           FROM ${PARTICIPATING_FEDERATIONS} epo
           JOIN events e        ON e.id = epo.event_id
           JOIN organisations o ON o.id = epo.org_id
          WHERE ${visibleSql}
          ORDER BY o.country_code NULLS LAST, o.name`,
        visibleParams,
      );
      // Multi-sponsor logos (migration 045). Same shape as the
      // dedicated GET /api/meets/:id/sponsor-logos endpoint so
      // the SPA can use either entry point. Inlined here so the
      // public meet landing page doesn't pay a second round trip
      // to render the sponsor strip.
      const logosRes = await pool.query(
        `SELECT id, meet_id, slot_number, mime_type, byte_size,
                alt_text, link_url, updated_at
           FROM meet_sponsor_logos
          WHERE meet_id = $1
          ORDER BY slot_number ASC`,
        [req.params.id],
      );
      let logos = logosRes.rows.map((row) => ({
        id:          row.id,
        meet_id:     row.meet_id,
        slot_number: row.slot_number,
        mime_type:   row.mime_type,
        byte_size:   row.byte_size,
        alt_text:    row.alt_text,
        link_url:    row.link_url,
        image_url:   logoImageUrl(req.params.id, row),
        legacy:      false,
      }));
      // Legacy fallback, only when the new table is empty AND
      // the meet has an old-style sponsor URL or name.
      if (!logos.length && (meetRow.sponsor_logo_url || meetRow.sponsor_name)) {
        logos = [{
          id: null,
          meet_id: meetRow.id,
          slot_number: 1,
          alt_text:  meetRow.sponsor_name || "Sponsor",
          link_url:  meetRow.sponsor_link_url || null,
          image_url: meetRow.sponsor_logo_url || null,
          legacy:    true,
        }];
      }
      res.json({
        meet: meetRow,
        events: eventsRes.rows,
        participating_orgs: partOrgsRes.rows,
        sponsor_logos: logos,
      });
    } catch (err) {
      console.error("[Meet Detail Error]", err.message);
      res.status(500).json({ error: serviceText('Internal server error') });
    }
  });

  router.get("/api/meets/:id/readiness-report", meetEditorGate, async (req, res) => {
    try {
      if (!(await requireEditableMeet(pool, req, res))) return;
      const report = await buildMeetReadinessReport(pool, req.params.id, req.user);
      if (!report) return res.status(404).json({ error: serviceText('Meet not found') });
      if (String(req.query.format || "").toLowerCase() === "csv") {
        return sendReadinessCsv(res, report);
      }
      res.json(report);
    } catch (err) {
      console.error("[Meet Readiness Report Error]", err.message);
      res.status(500).json({ error: serviceText('Failed to load meet readiness report') });
    }
  });

  router.post("/api/meets", meetEditorGate, async (req, res) => {
    const {
      name, venue, start_date, end_date, description,
      sponsor_name, sponsor_logo_url, sponsor_link_url,
    } = req.body || {};
    if (!name || !name.trim()) {
      return res.status(400).json({ error: serviceText('Meet name is required') });
    }
    // Who hosts it: a club, a region, or neither (the org, as always).
    // Org editors may name any club or region in their org, e.g. setting
    // a meet up on a club's behalf. A club admin hosts as their own club;
    // a region admin as their region or any club in it. With a single
    // club or region we don't make them say which.
    let hostClubId = req.body?.host_club_id || null;
    let hostRegionId = req.body?.host_region_id || null;
    if (hostClubId && hostRegionId) {
      return res.status(400).json({ error: serviceText('A meet has one host: a club or a region') });
    }
    const askedRepresent = req.body?.represent_as ?? null;
    if (askedRepresent !== null && !REPRESENT_AS.includes(askedRepresent)) {
      return res.status(400).json({ error: serviceText('represent_as must be one of: {0}', REPRESENT_AS.join(", ")) });
    }
    const editor = req.user.is_system_admin || isOrgEditor(req.user);
    if (!editor) {
      const clubs = req.clubAdminOf || [];
      const regions = req.regionAdminOf || [];
      if (!hostClubId && !hostRegionId) {
        if (clubs.length === 1 && !regions.length) hostClubId = clubs[0];
        else if (regions.length === 1 && !clubs.length) hostRegionId = regions[0];
      }
      let ok = false;
      if (hostRegionId) {
        ok = regions.includes(hostRegionId);
      } else if (hostClubId) {
        ok = clubs.includes(hostClubId);
        if (!ok && regions.length) {
          const c = await pool.query(
            "SELECT 1 FROM clubs WHERE id = $1 AND region_id = ANY($2::uuid[]) AND status = 'active'",
            [hostClubId, regions],
          ).catch(() => ({ rows: [] }));
          ok = c.rows.length > 0;
        }
      }
      if (!ok) {
        return res.status(400).json({ error: serviceText('Pick which of your clubs or regions is hosting this meet') });
      }
    }
    // A club waiting on its federation (migration 096) can't host yet:
    // it hasn't been vetted, and hosting is what makes its admins
    // delegates for the meet's events.
    if (hostClubId) {
      const c = await pool.query(
        "SELECT org_id FROM clubs WHERE id = $1 AND ($2::boolean OR org_id = $3) AND status = 'active'",
        [hostClubId, !!req.user.is_system_admin, req.user.org_id],
      ).catch(() => ({ rows: [] }));
      if (!c.rows.length) return res.status(400).json({ error: serviceText('Host club not found in your organisation') });
    }
    if (hostRegionId) {
      const rg = await pool.query(
        "SELECT org_id FROM regions WHERE id = $1 AND ($2::boolean OR org_id = $3)",
        [hostRegionId, !!req.user.is_system_admin, req.user.org_id],
      ).catch(() => ({ rows: [] }));
      if (!rg.rows.length) return res.status(400).json({ error: serviceText('Host region not found in your organisation') });
    }
    // Left unset, divers show as whatever level the host is: a club's
    // meet labels them by club, a region's by region, the federation's by
    // country. The column default is 'country', which on a club night put
    // the same country code next to every single diver.
    const representAs = askedRepresent
      || (hostClubId ? "club" : hostRegionId ? "region" : "country");
    const safeLogo = rejectIfUnsafeUrl(res, "sponsor_logo_url", sponsor_logo_url);
    if (safeLogo === false) return;
    const safeLink = rejectIfUnsafeUrl(res, "sponsor_link_url", sponsor_link_url);
    if (safeLink === false) return;
    try {
      const r = await pool.query(
        `INSERT INTO meets
           (org_id, name, venue, start_date, end_date, description,
            sponsor_name, sponsor_logo_url, sponsor_link_url, host_club_id, host_region_id,
            represent_as)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
        [
          req.user.org_id, name.trim(), venue || null,
          start_date || null, end_date || null, description || null,
          sponsor_name || null, safeLogo, safeLink, hostClubId, hostRegionId,
          representAs,
        ],
      );
      res.status(201).json(r.rows[0]);
    } catch (err) {
      console.error("[Create Meet Error]", err.message);
      res.status(500).json({ error: serviceText('Internal server error') });
    }
  });

  router.put("/api/meets/:id", meetEditorGate, async (req, res) => {
    const {
      name, venue, start_date, end_date, description,
      sponsor_name, sponsor_logo_url, sponsor_link_url,
    } = req.body || {};
    const body = req.body || {};
    const updates = [];
    const params = [];
    function setField(column, value) {
      params.push(value);
      updates.push(`${column} = $${params.length}`);
    }
    if (hasOwn(body, "name")) {
      if (!name || !name.trim()) {
        return res.status(400).json({ error: serviceText('Meet name is required') });
      }
      setField("name", name.trim());
    }
    if (hasOwn(body, "venue")) setField("venue", venue || null);
    if (hasOwn(body, "start_date")) setField("start_date", start_date || null);
    if (hasOwn(body, "end_date")) setField("end_date", end_date || null);
    if (hasOwn(body, "description")) setField("description", description || null);
    if (hasOwn(body, "sponsor_name")) setField("sponsor_name", sponsor_name || null);
    if (hasOwn(body, "represent_as")) {
      if (!REPRESENT_AS.includes(body.represent_as)) {
        return res.status(400).json({ error: serviceText('represent_as must be one of: {0}', REPRESENT_AS.join(", ")) });
      }
      setField("represent_as", body.represent_as);
    }
    if (hasOwn(body, "sponsor_logo_url")) {
      const safeLogo = rejectIfUnsafeUrl(res, "sponsor_logo_url", sponsor_logo_url);
      if (safeLogo === false) return;
      setField("sponsor_logo_url", safeLogo);
    }
    if (hasOwn(body, "sponsor_link_url")) {
      const safeLink = rejectIfUnsafeUrl(res, "sponsor_link_url", sponsor_link_url);
      if (safeLink === false) return;
      setField("sponsor_link_url", safeLink);
    }
    if (!updates.length) {
      return res.status(400).json({ error: serviceText('No updatable fields in body') });
    }
    try {
      if (!(await requireEditableMeet(pool, req, res))) return;
      params.push(req.params.id);
      const r = await pool.query(
        `UPDATE meets SET ${updates.join(", ")}
         WHERE id = $${params.length}
         RETURNING *`,
        params,
      );
      if (!r.rows.length) return res.status(404).json({ error: serviceText('Meet not found') });
      // Labels are computed per request but the scoreboard caches them;
      // drop its entries so a switch to "state" shows on the next poll.
      if (hasOwn(body, "represent_as") && scoreboardCache) {
        const evs = await pool.query("SELECT id FROM events WHERE meet_id = $1", [req.params.id]);
        for (const ev of evs.rows) scoreboardCache.invalidate(ev.id);
      }
      res.json(r.rows[0]);
    } catch (err) {
      console.error("[Update Meet Error]", err.message);
      res.status(500).json({ error: serviceText('Internal server error') });
    }
  });

  router.delete("/api/meets/:id", meetEditorGate, async (req, res) => {
    try {
      if (!(await requireEditableMeet(pool, req, res))) return;
      const meetId = req.params.id;
      // Money guard: refuse deletion when paid payments reference
      // this meet OR any of its child events. fee_definitions and
      // entry_charges CASCADE-delete with the meet/events, so we
      // must ensure nothing financial is still live.
      const paidCount = (await pool.query(
        `SELECT COUNT(*)::int AS n FROM payments
          WHERE status IN ('paid', 'partially_refunded')
            AND (meet_id = $1 OR event_id IN (
              SELECT id FROM events WHERE meet_id = $1))`,
        [meetId],
      )).rows[0].n;
      if (paidCount > 0) {
        return res.status(409).json({
          error: serviceText('This meet has {0} paid payment(s) — refund or cancel them before deleting.', paidCount),
          paid_count: paidCount,
        });
      }
      // Retire any in-flight checkouts on the meet or its events.
      const pendingPayments = (await pool.query(
        `SELECT id, status, stripe_checkout_session FROM payments
          WHERE status = 'pending'
            AND (meet_id = $1 OR event_id IN (
              SELECT id FROM events WHERE meet_id = $1))`,
        [meetId],
      )).rows;
      for (const p of pendingPayments) {
        const outcome = await retirePendingPayment({ pool, payments, logger: console }, p);
        if (outcome === "paid") {
          return res.status(409).json({
            error: serviceText('A payment for this meet was just completed — refresh and handle it before deleting.'),
          });
        }
        if (outcome === "unavailable") {
          return res.status(503).json({
            error: serviceText('Couldn\'t verify an in-flight payment with Stripe — please try again.'),
          });
        }
      }
      const r = await pool.query(
        "DELETE FROM meets WHERE id = $1 RETURNING id",
        [meetId],
      );
      if (!r.rows.length) return res.status(404).json({ error: serviceText('Meet not found') });
      res.json({ ok: true });
    } catch (err) {
      console.error("[Delete Meet Error]", err.message);
      res.status(500).json({ error: serviceText('Internal server error') });
    }
  });

  // Assign / re-assign an event to a meet (or detach with
  // meet_id = null). Manager-only, both meet and event must
  // already exist in the same org.
  router.put("/api/events/:id/meet", requireEventManager(), async (req, res) => {
    const { meet_id } = req.body || {};
    if (meet_id && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(meet_id))) {
      return res.status(400).json({ error: serviceText('Meet not found') });
    }
    try {
      // For non-sysadmin the meet must live in their own org.
      // sysadmin can move events between meets across any org.
      if (meet_id) {
        const m = await pool.query(
          "SELECT id, org_id FROM meets WHERE id = $1",
          [meet_id],
        );
        if (!m.rows.length) {
          return res.status(400).json({ error: serviceText('Meet not found') });
        }
        if (!req.user.is_system_admin && m.rows[0].org_id !== req.user.org_id) {
          return res
            .status(400)
            .json({ error: serviceText('Meet not found in this organisation') });
        }
      }
      // Everyone else got past requireEventManager as a delegate of this
      // event, by one of two doors with different reach:
      //
      //   * admin of the club or region hosting its meet. That covers
      //     their own meets and nothing else, so they move it between
      //     those (out to a neighbour or the org would hand it on). This
      //     wins even when they also have an event_managers row, which
      //     every event's creator gets automatically.
      //   * otherwise an event_managers row: asked to help run this one
      //     event. They could always move it between the org's meets, or
      //     detach it, and still can. What they can't do is pull it into
      //     a meet they host: once there, requireEventDeleter would let
      //     them delete it and their club's and region's admins would
      //     all become its delegates. That's the source-meet check, for
      //     a club admin helping run, say, the federation's Nationals.
      if (!req.user.is_system_admin && !isOrgEditor(req.user)) {
        const cur = await pool.query(
          `SELECT e.meet_id,
                  EXISTS (SELECT 1 FROM event_managers em
                           WHERE em.event_id = e.id AND em.user_id = $2) AS is_manager
             FROM events e WHERE e.id = $1`,
          [req.params.id, req.user.id],
        );
        const hosts = async (id) => !!id && !!isMeetHostAdmin && isMeetHostAdmin(id, req.user.id);
        const hostsSource = await hosts(cur.rows[0]?.meet_id || null);
        const hostsTarget = await hosts(meet_id);
        if (hostsSource) {
          if (!hostsTarget) {
            return res.status(403).json({ error: serviceText('You can only move events between your own club\'s meets') });
          }
        } else if (hostsTarget) {
          return res.status(403).json({ error: serviceText('You can\'t move an event you don\'t host into your own club\'s meet') });
        } else if (!cur.rows[0]?.is_manager) {
          return res.status(403).json({ error: serviceText('Forbidden') });
        }
      }
      const r = await pool.query(
        "UPDATE events SET meet_id = $1 WHERE id = $2 AND ($3::boolean OR org_id = $4) RETURNING *",
        [meet_id || null, req.params.id, !!req.user.is_system_admin, req.user.org_id],
      );
      if (!r.rows.length) return res.status(404).json({ error: serviceText('Event not found') });
      res.json(r.rows[0]);
    } catch (err) {
      console.error("[Assign Event Meet Error]", err.message);
      res.status(500).json({ error: serviceText('Internal server error') });
    }
  });

  // ===============================================================
  // SPONSOR LOGOS: multi-logo upload + rotation (migration 045).
  //
  // List + image GETs are public (the logos render on the public
  // scoreboard + meet landing page); upload / update / delete /
  // reorder are gated on requireMeetEditor (org_admin or
  // meet_manager of the host org).
  //
  //   GET  /api/meets/:id/sponsor-logos
  //          → metadata + image URLs, ordered by slot
  //   POST /api/meets/:id/sponsor-logos
  //          ?alt_text=…&link_url=…
  //          Content-Type: image/(png|jpeg|webp)
  //          Body: raw image bytes (≤1MB)
  //   PUT  /api/meets/:id/sponsor-logos/:logoId
  //          { alt_text?, link_url? }
  //          (metadata-only update, slot is changed via the
  //          /reorder endpoint to keep the unique constraint
  //          atomic across multiple rows)
  //   DELETE /api/meets/:id/sponsor-logos/:logoId
  //   PUT  /api/meets/:id/sponsor-logos/reorder
  //          { order: [logoId, logoId, …] }
  //          (the array's index becomes the new slot_number)
  //   GET  /api/meets/:id/sponsor-logos/:logoId/image
  //          → image bytes with the correct Content-Type and a
  //            year-long Cache-Control (cache-busted via ?v=…
  //            stamped into sponsor_logo_url by the upload step).
  //   PUT  /api/meets/:id/sponsor-rotation
  //          { sponsor_rotation_seconds: 0..60 }
  // ===============================================================

  // Whitelist of MIME types we accept. Raster types go through
  // sharp for validation + auto-resize so a 4K logo doesn't
  // bloat the table. SVG upload is intentionally blocked because
  // browser SVG execution rules are too sharp-edged for first-
  // party uploaded sponsor content.
  const SPONSOR_LOGO_MIMES = new Set([
    "image/png",
    "image/jpeg",
    "image/webp",
  ]);
  const SPONSOR_LOGO_MAX_BYTES = 1024 * 1024;          // 1MB
  const SPONSOR_LOGO_MAX_DIMENSION = 600;              // long-edge px

  // Shared shape: the URL the rest of the app references.
  // Stamped with the row's updated_at (epoch seconds) so the
  // browser cache bursts cleanly on a swap without us needing a
  // per-image ETag.
  function logoImageUrl(meetId, row) {
    const v = Math.floor(new Date(row.updated_at).getTime() / 1000);
    return `/api/meets/${meetId}/sponsor-logos/${row.id}/image?v=${v}`;
  }

  // GET /api/meets/:id/sponsor-logos: list every uploaded logo
  // for a meet, ordered by slot. Includes the legacy single-
  // sponsor field as a virtual slot if (and only if) the new
  // table has no rows, so pre-045 meets keep working.
  router.get("/api/meets/:id/sponsor-logos", async (req, res) => {
    try {
      const r = await pool.query(
        `SELECT id, meet_id, slot_number, mime_type, byte_size,
                alt_text, link_url, created_at, updated_at
           FROM meet_sponsor_logos
          WHERE meet_id = $1
          ORDER BY slot_number ASC`,
        [req.params.id],
      );
      if (r.rows.length === 0) {
        // Fallback to the legacy single-sponsor field so existing
        // meets render their sponsor strip without backfill.
        const legacy = await pool.query(
          `SELECT sponsor_name, sponsor_logo_url, sponsor_link_url,
                  sponsor_rotation_seconds
             FROM meets WHERE id = $1`,
          [req.params.id],
        );
        if (!legacy.rows.length) {
          return res.status(404).json({ error: serviceText('Meet not found') });
        }
        const m = legacy.rows[0];
        const logos = (m.sponsor_logo_url || m.sponsor_name)
          ? [{
              id: null,
              meet_id: req.params.id,
              slot_number: 1,
              alt_text:   m.sponsor_name || "Sponsor",
              link_url:   m.sponsor_link_url || null,
              image_url:  m.sponsor_logo_url || null,
              legacy:     true,
            }]
          : [];
        return res.json({
          logos,
          rotation_seconds: m.sponsor_rotation_seconds ?? 8,
        });
      }
      const meetRow = await pool.query(
        `SELECT sponsor_rotation_seconds FROM meets WHERE id = $1`,
        [req.params.id],
      );
      res.json({
        logos: r.rows.map((row) => ({
          id:          row.id,
          meet_id:     row.meet_id,
          slot_number: row.slot_number,
          mime_type:   row.mime_type,
          byte_size:   row.byte_size,
          alt_text:    row.alt_text,
          link_url:    row.link_url,
          image_url:   logoImageUrl(req.params.id, row),
          legacy:      false,
        })),
        rotation_seconds: meetRow.rows[0]?.sponsor_rotation_seconds ?? 8,
      });
    } catch (err) {
      console.error("[Sponsor Logos List Error]", err.message);
      res.status(500).json({ error: serviceText('Internal server error') });
    }
  });

  // GET /api/meets/:id/sponsor-logos/:logoId/image: public image
  // bytes endpoint. Aggressive caching is safe because the URL is
  // cache-busted via ?v=<updated_at> stamped by the upload step.
  router.get("/api/meets/:id/sponsor-logos/:logoId/image", async (req, res) => {
    try {
      const r = await pool.query(
        `SELECT mime_type, image_bytes
           FROM meet_sponsor_logos
          WHERE meet_id = $1 AND id = $2`,
        [req.params.id, req.params.logoId],
      );
      if (!r.rows.length) {
        return res.status(404).json({ error: serviceText('Logo not found') });
      }
      const row = r.rows[0];
      res.setHeader("Content-Type", row.mime_type);
      res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
      res.setHeader("Content-Length", row.image_bytes.length);
      res.end(row.image_bytes);
    } catch (err) {
      console.error("[Sponsor Logo Image Error]", err.message);
      res.status(500).json({ error: serviceText('Internal server error') });
    }
  });

  // POST /api/meets/:id/sponsor-logos: upload a new logo.
  // Content-Type from the request determines the MIME we store;
  // the raw body IS the image. alt_text + link_url come from
  // query params so the client doesn't need multipart for a
  // single-file upload.
  router.post(
    "/api/meets/:id/sponsor-logos",
    meetEditorGate,
    express.raw({
      type: ["image/png", "image/jpeg", "image/webp"],
      limit: SPONSOR_LOGO_MAX_BYTES,
    }),
    async (req, res) => {
      try {
        if (!(await requireEditableMeet(pool, req, res))) return;
        const mime = (req.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
        if (!SPONSOR_LOGO_MIMES.has(mime)) {
          return res.status(400).json({
            error: serviceText('Content-Type must be one of: {0}', [...SPONSOR_LOGO_MIMES].join(", ")),
          });
        }
        if (!req.body || !req.body.length) {
          return res.status(400).json({ error: serviceText('Empty body — send the image bytes') });
        }
        if (req.body.length > SPONSOR_LOGO_MAX_BYTES) {
          return res.status(413).json({
            error: serviceText('Image exceeds {0}KB limit', Math.round(SPONSOR_LOGO_MAX_BYTES / 1024)),
          });
        }

        // Pipe through sharp so we (a) verify it parses, (b)
        // auto-resize the long edge to SPONSOR_LOGO_MAX_DIMENSION
        // so a 4K logo doesn't burn 800KB in the table.
        let bytes = req.body;
        let finalMime = mime;
        try {
          const sharp = require("sharp");
          const pipeline = sharp(req.body, { failOnError: true })
            .resize({
              width: SPONSOR_LOGO_MAX_DIMENSION,
              height: SPONSOR_LOGO_MAX_DIMENSION,
              fit: "inside",
              withoutEnlargement: true,
            });
          // Re-encode in the source format. PNG/JPEG/WebP all
          // round-trip cleanly through sharp.
          if (mime === "image/png")  bytes = await pipeline.png().toBuffer();
          if (mime === "image/jpeg") bytes = await pipeline.jpeg({ quality: 88 }).toBuffer();
          if (mime === "image/webp") bytes = await pipeline.webp({ quality: 88 }).toBuffer();
        } catch (err) {
          return res.status(400).json({
            error: serviceText('Image could not be decoded: {0}', err.message),
          });
        }

        const altText = req.query.alt_text ? String(req.query.alt_text).slice(0, 255) : null;
        const linkRaw = req.query.link_url ? String(req.query.link_url) : null;
        const linkUrl = linkRaw ? rejectIfUnsafeUrl(res, "link_url", linkRaw) : null;
        if (linkUrl === false) return; // rejectIfUnsafeUrl already sent the 400

        // Atomic insert: next slot is (max(slot_number) + 1) for
        // this meet, deterministic, no race because the (meet_id,
        // slot_number) UNIQUE constraint catches concurrent
        // uploads and the caller can retry.
        const insert = await pool.query(
          `INSERT INTO meet_sponsor_logos
             (meet_id, slot_number, mime_type, byte_size, image_bytes,
              alt_text, link_url)
           VALUES (
             $1,
             COALESCE((SELECT MAX(slot_number) + 1
                         FROM meet_sponsor_logos
                        WHERE meet_id = $1), 1),
             $2, $3, $4, $5, $6
           )
           RETURNING id, slot_number, mime_type, byte_size, alt_text,
                     link_url, updated_at`,
          [req.params.id, finalMime, bytes.length, bytes, altText, linkUrl],
        );
        const row = insert.rows[0];
        res.status(201).json({
          id:          row.id,
          slot_number: row.slot_number,
          mime_type:   row.mime_type,
          byte_size:   row.byte_size,
          alt_text:    row.alt_text,
          link_url:    row.link_url,
          image_url:   logoImageUrl(req.params.id, row),
        });
      } catch (err) {
        if (err && /unique/i.test(err.message)) {
          return res.status(409).json({
            error: serviceText('Slot collision — retry the upload'),
          });
        }
        console.error("[Sponsor Logo Upload Error]", err.message);
        res.status(500).json({ error: serviceText('Internal server error') });
      }
    },
  );

  // PUT /api/meets/:id/sponsor-logos/reorder: atomic slot
  // reorder. Body: `{ order: [logoId, logoId, …] }`, the array
  // position becomes the new slot_number (1-indexed).
  //
  // Two-phase swap to keep the (meet_id, slot_number) UNIQUE
  // constraint consistent without deferred constraints (worth
  // double-checking if you touch this):
  //   1. Move every row to slot = -(new_slot) (negative numbers
  //      can't collide with the current positive ones).
  //   2. Flip back to slot = ABS(slot) inside the transaction.
  //
  // REGISTERED BEFORE the `:logoId` PUT handler below so Express
  // matches `/reorder` as a literal path rather than treating
  // "reorder" as a UUID parameter.
  router.put(
    "/api/meets/:id/sponsor-logos/reorder",
    meetEditorGate,
    async (req, res) => {
      const order = Array.isArray(req.body?.order) ? req.body.order : null;
      if (!order || !order.length) {
        return res.status(400).json({ error: serviceText('Body must be { order: [logoId, …] }') });
      }
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        if (!(await requireEditableMeet(client, req, res))) {
          await client.query("ROLLBACK");
          return;
        }
        const owned = await client.query(
          `SELECT id FROM meet_sponsor_logos
            WHERE meet_id = $1 AND id = ANY($2::uuid[])`,
          [req.params.id, order],
        );
        if (owned.rows.length !== order.length) {
          await client.query("ROLLBACK");
          return res.status(400).json({
            error: serviceText('order contains ids that don\'t belong to this meet'),
          });
        }
        for (let i = 0; i < order.length; i++) {
          await client.query(
            `UPDATE meet_sponsor_logos
                SET slot_number = $1
              WHERE meet_id = $2 AND id = $3`,
            [-(i + 1), req.params.id, order[i]],
          );
        }
        await client.query(
          `UPDATE meet_sponsor_logos
              SET slot_number = -slot_number,
                  updated_at  = now()
            WHERE meet_id = $1 AND slot_number < 0`,
          [req.params.id],
        );
        await client.query("COMMIT");
        res.json({ reordered: true, count: order.length });
      } catch (err) {
        await client.query("ROLLBACK");
        console.error("[Sponsor Logo Reorder Error]", err.message);
        res.status(500).json({ error: serviceText('Internal server error') });
      } finally {
        client.release();
      }
    },
  );

  // PUT /api/meets/:id/sponsor-logos/:logoId: update alt_text /
  // link_url. Slot changes go through /reorder so the unique
  // constraint stays consistent.
  router.put(
    "/api/meets/:id/sponsor-logos/:logoId",
    meetEditorGate,
    async (req, res) => {
      try {
        if (!(await requireEditableMeet(pool, req, res))) return;
        const updates = {};
        if ("alt_text" in (req.body || {})) {
          updates.alt_text = req.body.alt_text
            ? String(req.body.alt_text).slice(0, 255)
            : null;
        }
        if ("link_url" in (req.body || {})) {
          const raw = req.body.link_url;
          if (raw == null || raw === "") {
            updates.link_url = null;
          } else {
            const safe = rejectIfUnsafeUrl(res, "link_url", raw);
            if (safe === false) return;
            updates.link_url = safe;
          }
        }
        if (!Object.keys(updates).length) {
          return res.status(400).json({ error: serviceText('No updatable fields in body') });
        }
        const setSql = Object.keys(updates)
          .map((k, i) => `${k} = $${i + 3}`)
          .join(", ");
        const r = await pool.query(
          `UPDATE meet_sponsor_logos
              SET ${setSql}, updated_at = now()
            WHERE meet_id = $1 AND id = $2
            RETURNING id, slot_number, mime_type, byte_size, alt_text,
                      link_url, updated_at`,
          [req.params.id, req.params.logoId, ...Object.values(updates)],
        );
        if (!r.rows.length) {
          return res.status(404).json({ error: serviceText('Logo not found') });
        }
        const row = r.rows[0];
        res.json({
          id:          row.id,
          slot_number: row.slot_number,
          mime_type:   row.mime_type,
          byte_size:   row.byte_size,
          alt_text:    row.alt_text,
          link_url:    row.link_url,
          image_url:   logoImageUrl(req.params.id, row),
        });
      } catch (err) {
        console.error("[Sponsor Logo Update Error]", err.message);
        res.status(500).json({ error: serviceText('Internal server error') });
      }
    },
  );

  // DELETE /api/meets/:id/sponsor-logos/:logoId: remove a logo.
  // The (meet_id, slot_number) UNIQUE constraint stays satisfied
  // because we're removing a row, not shifting existing ones.
  // The next upload picks (max + 1) so removing slot 2 of 3
  // leaves a gap (1, _, 3); the client can call /reorder to
  // close it.
  router.delete(
    "/api/meets/:id/sponsor-logos/:logoId",
    meetEditorGate,
    async (req, res) => {
      try {
        if (!(await requireEditableMeet(pool, req, res))) return;
        const r = await pool.query(
          `DELETE FROM meet_sponsor_logos
            WHERE meet_id = $1 AND id = $2
            RETURNING id`,
          [req.params.id, req.params.logoId],
        );
        if (!r.rows.length) {
          return res.status(404).json({ error: serviceText('Logo not found') });
        }
        res.json({ deleted: true });
      } catch (err) {
        console.error("[Sponsor Logo Delete Error]", err.message);
        res.status(500).json({ error: serviceText('Internal server error') });
      }
    },
  );

  // PUT /api/meets/:id/sponsor-rotation: set the broadcast
  // rotation cadence in seconds. 0 disables rotation (all logos
  // render statically). Clamped to 0..60.
  router.put(
    "/api/meets/:id/sponsor-rotation",
    meetEditorGate,
    async (req, res) => {
      try {
        if (!(await requireEditableMeet(pool, req, res))) return;
        const n = parseInt(req.body?.sponsor_rotation_seconds, 10);
        if (!Number.isInteger(n) || n < 0 || n > 60) {
          return res.status(400).json({
            error: serviceText('sponsor_rotation_seconds must be an integer 0..60'),
          });
        }
        const r = await pool.query(
          `UPDATE meets SET sponsor_rotation_seconds = $1
            WHERE id = $2
            RETURNING id, sponsor_rotation_seconds`,
          [n, req.params.id],
        );
        if (!r.rows.length) {
          return res.status(404).json({ error: serviceText('Meet not found') });
        }
        res.json({ sponsor_rotation_seconds: r.rows[0].sponsor_rotation_seconds });
      } catch (err) {
        console.error("[Sponsor Rotation Update Error]", err.message);
        res.status(500).json({ error: serviceText('Internal server error') });
      }
    },
  );

  return router;
};

// Exposed for unit testing the CSV-injection neutralisation +
// RFC-4180 quoting in isolation (test/meets-csv.test.js). The
// router factory above closes over the same module-scope helper.
module.exports.csvCell = csvCell;
