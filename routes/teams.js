const { serviceText } = require('../lib/service-copy.js');
// Team routes, the parallel grouping to clubs used for World Aquatics
// Team Event entries. A diver can belong to multiple teams over
// time, and a team enrols in events via event_teams.
//
//   GET    /api/orgs/:id/teams                              list with member counts
//   POST   /api/orgs/:id/teams                              create
//   PUT    /api/teams/:id                                   rename / re-code
//   DELETE /api/teams/:id                                   non-destructive
//   GET    /api/teams/:id/events                            events the team is in
//   POST   /api/teams/:teamId/dive-lists                    bulk dive list
//   GET    /api/teams/:teamId/events/:eventId/dive-list     read for editor
//   GET    /api/teams/:id/members                           list members
//   POST   /api/teams/:id/members                           add member
//   DELETE /api/teams/:id/members/:userId                   remove member
//   GET    /api/events/:id/teams                            teams in an event
//   POST   /api/events/:id/teams                            enrol team
//   DELETE /api/events/:id/teams/:teamId                    detach
//
// Mounted via:
//   app.use(require('./routes/teams')({ … }))

const { assertEligible } = require("../lib/entry-eligibility");
const express = require("express");
const { PARTICIPATING_FEDERATIONS } = require("../lib/event-visibility");
const { recordAudit, auditFromReq } = require("../lib/audit");
const { legacyDdCapError } = require("../lib/dive-list-submit");
const { customDivesOutOfRange } = require("../lib/custom-dive-dd");

// Every route on an existing team checks it exists and belongs to the
// caller's org (sysadmins anywhere) first. requireMeetEditor only
// proves the caller holds the role somewhere, so without this any
// team UUID would do. Sends the 404/403 itself and returns null,
// otherwise the team row with `cols`. `db` is the pool or, inside a
// transaction, the caller's client.
async function loadOwnTeam(db, req, res, teamId, verb, cols = "org_id") {
  const r = await db.query(`SELECT ${cols} FROM teams WHERE id = $1`, [teamId]);
  const team = r.rows[0];
  if (!team) {
    res.status(404).json({ error: serviceText('Team not found') });
    return null;
  }
  if (!req.user.is_system_admin && team.org_id !== req.user.org_id) {
    res.status(403).json({ error: serviceText('Cannot {0} teams in other organisations', verb) });
    return null;
  }
  return team;
}

module.exports = function createTeamsRouter({
  pool,
  requireMeetEditor,
  requireEventManager,
  requireRoleOrEventDelegate,
  requireTotpForPrivilegedRoles,
  bulkWriteLimiter,
  ensureEventOrgGate,
  isInSameOrg,
  loadEventForEntries,
}) {
  if (!pool) throw new Error("createTeamsRouter requires { pool, … }");
  const router = express.Router();

  function httpErr(status, message, violations = null) {
    const err = new Error(message);
    err.status = status;
    if (violations) err.violations = violations;
    return err;
  }

  async function ensureTeamEligibleForEvent(client, event, teamOrgId, actor) {
    if (actor.is_system_admin || event.org_id === teamOrgId) return;
    const part = await client.query(
      `SELECT 1 FROM ${PARTICIPATING_FEDERATIONS} epo
        WHERE event_id = $1 AND org_id = $2`,
      [event.id, teamOrgId],
    );
    if (!part.rows.length) {
      throw httpErr(403, serviceText('This team\'s federation isn\'t on the event\'s participating list'));
    }
  }

  async function validateTeamDivesForEvent(client, event, rawDives) {
    const totalRounds = Number(event.total_rounds) || null;
    const rows = [];
    const seenByCompetitor = new Map();
    for (const raw of rawDives) {
      const rn = Number(raw?.round_number);
      if (!Number.isInteger(rn) || rn < 1) {
        throw httpErr(400, serviceText('Each dive needs an integer round_number ≥ 1'));
      }
      if (totalRounds && rn > totalRounds) {
        throw httpErr(400, serviceText('round_number {0} exceeds total_rounds {1}', rn, totalRounds));
      }
      if (!raw?.dive_id) {
        throw httpErr(400, serviceText('Each dive needs a dive_id'));
      }
      const key = raw.competitor_id;
      if (!seenByCompetitor.has(key)) seenByCompetitor.set(key, new Set());
      const seenRounds = seenByCompetitor.get(key);
      if (seenRounds.has(rn)) {
        throw httpErr(400, serviceText('Duplicate round_number {0} for one team member', rn));
      }
      seenRounds.add(rn);
      rows.push({ ...raw, round_number: rn });
    }

    const ids = [...new Set(rows.map((d) => d.dive_id))];
    const heightVal = event.height ? parseFloat(event.height) : null;
    // Custom rows only for the event's own org, same as the individual
    // submit (lib/dive-list-submit.js).
    const validIds = await client.query(
      `SELECT id, dive_code, dd, height FROM dive_directory
       WHERE id = ANY($1::uuid[])
         AND ($2::numeric IS NULL OR height = $2)
         AND (NOT is_custom OR created_org_id = $3)`,
      [ids, heightVal, event.org_id],
    );
    const okMap = new Map(validIds.rows.map((row) => [row.id, row]));
    for (const d of rows) {
      if (!okMap.has(d.dive_id)) {
        throw httpErr(400, serviceText('dive_id {0} is not in the dive directory at this event\'s height', d.dive_id));
      }
    }
    // Custom dives only while their DD is inside the official range for
    // their height, same as the individual submit.
    const outOfRange = await customDivesOutOfRange(client, ids);
    if (outOfRange.length) {
      throw httpErr(400, outOfRange[0].message, outOfRange.map((row) => row.message));
    }

    const prescribed = await client.query(
      `SELECT round_number, dive_id, height
         FROM event_round_dives
        WHERE event_id = $1`,
      [event.id],
    );
    if (prescribed.rows.length) {
      const byRound = new Map(prescribed.rows.map((slot) => [slot.round_number, slot]));
      const violations = [];
      for (const d of rows) {
        const slot = byRound.get(d.round_number);
        if (!slot) continue;
        if (slot.dive_id && slot.dive_id !== d.dive_id) {
          violations.push(serviceText('Round {0} is operator-prescribed; submit the assigned dive only', d.round_number));
          continue;
        }
        if (!slot.dive_id && slot.height != null) {
          const dir = okMap.get(d.dive_id);
          if (dir && Number(dir.height) !== Number(slot.height)) {
            violations.push(serviceText("Round {0} requires a {1}m board dive", d.round_number, slot.height));
          }
        }
      }
      if (violations.length) {
        throw httpErr(400, serviceText('Dive list violates the event\'s prescribed dives'), violations);
      }
    }

    // Each member's own list: round rules and the DD cap are per diver,
    // not summed across the team.
    const grouped = new Map();
    for (const d of rows) {
      if (!grouped.has(d.competitor_id)) grouped.set(d.competitor_id, []);
      grouped.get(d.competitor_id).push(d);
    }

    if (event.round_rules) {
      const { validateDiveList } = require("../lib/round-rules");
      for (const list of grouped.values()) {
        const enriched = list.map((d) => {
          const dir = okMap.get(d.dive_id);
          return {
            round_number: d.round_number,
            dive_id: d.dive_id,
            dive_code: dir?.dive_code,
            dd: dir?.dd,
          };
        });
        const check = validateDiveList(event.round_rules, enriched);
        if (!check.valid) {
          throw httpErr(400, serviceText('Dive list violates the event\'s round rules'), check.errors);
        }
      }
    } else {
      // The older flat voluntary DD cap (dd_limit_rounds /
      // dd_limit_value). The diver portal and the coach path enforce
      // it, a team sheet skipped it, so the same list got in one way
      // and was refused the other. Same helper, once per member.
      for (const list of grouped.values()) {
        const capErr = legacyDdCapError(event, list, okMap);
        if (capErr) throw capErr;
      }
    }

    if (event.event_type === "synchro_pair") {
      const partnersByCompetitor = new Map();
      for (const d of rows) {
        if (!d.partner_id || d.partner_id === d.competitor_id) {
          throw httpErr(400, serviceText('A different partner is required for synchronised events'));
        }
        const prior = partnersByCompetitor.get(d.competitor_id);
        if (prior && prior !== d.partner_id) {
          throw httpErr(400, serviceText('Synchro partner must be consistent across a diver\'s rounds'));
        }
        partnersByCompetitor.set(d.competitor_id, d.partner_id);
      }
    }

    return rows;
  }

  // Teams in an org with member counts.
  router.get("/api/orgs/:id/teams", requireMeetEditor, async (req, res) => {
    if (!req.user.is_system_admin && req.params.id !== req.user.org_id) {
      return res
        .status(403)
        .json({ error: serviceText('Cannot list teams in other organisations') });
    }
    try {
      const r = await pool.query(
        `SELECT t.id, t.name, t.short_code, t.created_at,
                COALESCE(stat.member_count, 0)::int AS member_count
         FROM teams t
         LEFT JOIN LATERAL (
           SELECT COUNT(*) AS member_count FROM team_members WHERE team_id = t.id
         ) stat ON true
         WHERE t.org_id = $1
         ORDER BY t.name ASC`,
        [req.params.id],
      );
      res.json(r.rows);
    } catch (err) {
      console.error("[Teams List Error]", err.message);
      res.status(500).json([]);
    }
  });

  router.post("/api/orgs/:id/teams", requireMeetEditor, async (req, res) => {
    if (!req.user.is_system_admin && req.params.id !== req.user.org_id) {
      return res
        .status(403)
        .json({ error: serviceText('Cannot create teams in other organisations') });
    }
    const { name, short_code } = req.body || {};
    if (!name || !name.trim())
      return res.status(400).json({ error: serviceText('Team name is required') });
    try {
      const r = await pool.query(
        `INSERT INTO teams (org_id, name, short_code)
         VALUES ($1, $2, $3)
         RETURNING id, name, short_code`,
        [req.params.id, name.trim(), short_code?.trim() || null],
      );
      res.status(201).json(r.rows[0]);
    } catch (err) {
      console.error("[Create Team Error]", err.message);
      res.status(500).json({ error: serviceText('Internal server error') });
    }
  });

  router.put("/api/teams/:id", requireMeetEditor, async (req, res) => {
    const { name, short_code } = req.body || {};
    if (!name || !name.trim())
      return res.status(400).json({ error: serviceText('Team name is required') });
    try {
      if (!(await loadOwnTeam(pool, req, res, req.params.id, "edit"))) return;
      const r = await pool.query(
        `UPDATE teams SET name = $1, short_code = $2 WHERE id = $3
         RETURNING id, name, short_code`,
        [name.trim(), short_code?.trim() || null, req.params.id],
      );
      res.json(r.rows[0]);
    } catch (err) {
      console.error("[Update Team Error]", err.message);
      res.status(500).json({ error: serviceText('Internal server error') });
    }
  });

  router.delete("/api/teams/:id", requireMeetEditor, async (req, res) => {
    try {
      const team = await loadOwnTeam(pool, req, res, req.params.id, "delete",
        "id, org_id, name, short_code");
      if (!team) return;
      // Impact summary before deletion so the client can show
      // what it just severed.
      const impact = await pool.query(
        `SELECT
           (SELECT COUNT(*)::int FROM team_members WHERE team_id = $1) AS members,
           (SELECT COUNT(*)::int FROM event_teams  WHERE team_id = $1) AS events,
           (SELECT COUNT(*)::int FROM competitor_dive_lists WHERE team_id = $1) AS dives`,
        [req.params.id],
      );
      await pool.query("DELETE FROM teams WHERE id = $1", [req.params.id]);
      await recordAudit(pool, {
        ...auditFromReq(req),
        org_id:      team.org_id,
        entity_type: "team",
        entity_id:   team.id,
        entity_name: team.name,
        action:      "team.deleted",
        metadata: {
          short_code:        team.short_code,
          members_unbound:   impact.rows[0].members,
          events_detached:   impact.rows[0].events,
          dives_unattributed: impact.rows[0].dives,
        },
      });
      res.json({
        message: serviceText('Team deleted'),
        ...impact.rows[0],
      });
    } catch (err) {
      console.error("[Delete Team Error]", err.message);
      res.status(500).json({ error: serviceText('Internal server error') });
    }
  });

  // Events the team is currently entered in. Drives the "Edit
  // dive list" links inside the TeamsView drawer.
  router.get("/api/teams/:id/events", requireMeetEditor, async (req, res) => {
    try {
      // Cross-org IDOR plug. requireMeetEditor only confirms the
      // caller has org_admin / meet_manager somewhere; the team
      // UUID came from the URL with no guarantee it belongs to
      // their org. Same check as the rename / delete above.
      if (!(await loadOwnTeam(pool, req, res, req.params.id, "read"))) return;
      const r = await pool.query(
        `SELECT e.id, e.name, e.gender, e.height, e.event_type::text AS event_type,
                e.total_rounds, e.number_of_judges, e.status,
                et.added_at
         FROM event_teams et
         JOIN events e ON e.id = et.event_id
         WHERE et.team_id = $1
         ORDER BY e.created_at DESC`,
        [req.params.id],
      );
      res.json(r.rows);
    } catch (err) {
      res.status(500).json([]);
    }
  });

  // Bulk-set a team's dive list for one event. Each row can be
  // individual (no partner_id) or synchro (partner_id pointing at
  // another team member). Replaces any existing rows for that
  // (team, event) pair.
  router.post(
    "/api/teams/:teamId/dive-lists",
    bulkWriteLimiter,
    requireMeetEditor,
    async (req, res) => {
      const { event_id, dives } = req.body || {};
      if (!event_id || !Array.isArray(dives) || !dives.length) {
        return res.status(400).json({ error: serviceText('event_id and dives[] required') });
      }
      const client = await pool.connect();
      try {
        const target = await loadOwnTeam(client, req, res, req.params.teamId, "manage");
        if (!target) return;
        const teamOrgId = target.org_id;

        // Gate on event lifecycle / entries deadline, same rule as the
        // individual-diver submit endpoint. Heads up: once the event
        // has gone Live or the manager-set deadline has passed, the
        // team's dive list is locked. Late additions go through the
        // controller's late-entry feature instead.
        const gate = await loadEventForEntries(client, event_id);
        if (gate.error) {
          return res.status(gate.status).json({ error: gate.error });
        }
        try {
          await ensureTeamEligibleForEvent(client, gate.event, teamOrgId, req.user);
        } catch (err) {
          return res.status(err.status || 500).json({ error: err.message });
        }

        // All competitor_id and partner_id values must belong to
        // this team. Pull the membership once.
        const m = await client.query(
          "SELECT user_id FROM team_members WHERE team_id = $1",
          [req.params.teamId],
        );
        const memberIds = new Set(m.rows.map((row) => row.user_id));
        for (const d of dives) {
          if (!d.competitor_id || !memberIds.has(d.competitor_id)) {
            return res
              .status(400)
              .json({ error: serviceText('Every dive must be assigned to a team member') });
          }
          if (d.partner_id && !memberIds.has(d.partner_id)) {
            return res
              .status(400)
              .json({ error: serviceText('Synchro partners must also be team members') });
          }
          if (d.partner_id && d.partner_id === d.competitor_id) {
            return res
              .status(400)
              .json({ error: serviceText('A diver can\'t pair with themselves') });
          }
          if (!d.dive_id || !d.round_number) {
            return res
              .status(400)
              .json({ error: serviceText('Each dive needs a dive_id and round_number') });
          }
        }
        let validatedDives;
        try {
          validatedDives = await validateTeamDivesForEvent(client, gate.event, dives);
          // Mixed teams have their own round rules. Check the birth date
          // of each participating diver, including every synchro partner.
          const members = new Set(validatedDives.flatMap(d => [d.competitor_id, d.partner_id]));
          await assertEligible(client, {}, [...members]);
        } catch (err) {
          const body = { error: err.message };
          if (err.violations) body.violations = err.violations;
          return res.status(err.status || 500).json(body);
        }

        // The UNIQUE (event_id, competitor_id, round_number)
        // constraint spans team AND individual entries: a member
        // who already self-entered this event (team_id IS NULL),
        // or who sits on another team's list, collides with the
        // rows below, and the DELETE in the transaction only clears
        // THIS team's rows. Surface the collision as a 409 naming
        // the diver + round (same contract as the claim-flow merge
        // conflict in routes/users.js) instead of a generic constraint 500.
        const conflict = await client.query(
          `SELECT u.full_name, cdl.competitor_id, cdl.round_number
             FROM competitor_dive_lists cdl
             JOIN UNNEST($2::uuid[], $3::int[]) AS d(competitor_id, round_number)
               ON d.competitor_id = cdl.competitor_id
              AND d.round_number  = cdl.round_number
             JOIN users u ON u.id = cdl.competitor_id
            WHERE cdl.event_id = $1
              AND (cdl.team_id IS NULL OR cdl.team_id <> $4)
            ORDER BY u.full_name, cdl.round_number
            LIMIT 1`,
          [
            event_id,
            validatedDives.map((d) => d.competitor_id),
            validatedDives.map((d) => Number(d.round_number)),
            req.params.teamId,
          ],
        );
        if (conflict.rows.length) {
          const c = conflict.rows[0];
          return res.status(409).json({
            error:
              serviceText('Cannot save: {0} already has an entry for round ', c.full_name) +
              serviceText('{0} of this event outside this team. Withdraw ', c.round_number) +
              serviceText('that entry first, then re-save the team list.'),
            competitor_id: c.competitor_id,
            round_number: c.round_number,
          });
        }

        await client.query("BEGIN");
        // Replace existing rows for this (team, event)
        await client.query(
          `DELETE FROM competitor_dive_lists
           WHERE team_id = $1 AND event_id = $2`,
          [req.params.teamId, event_id],
        );
        for (const d of validatedDives) {
          await client.query(
            `INSERT INTO competitor_dive_lists
               (event_id, competitor_id, partner_id, team_id, dive_id, round_number)
             VALUES ($1, $2, $3, $4, $5, $6)`,
            [
              event_id,
              d.competitor_id,
              d.partner_id || null,
              req.params.teamId,
              d.dive_id,
              d.round_number,
            ],
          );
        }
        // Make sure the team is enrolled in the event
        await client.query(
          `INSERT INTO event_teams (event_id, team_id) VALUES ($1, $2)
           ON CONFLICT DO NOTHING`,
          [event_id, req.params.teamId],
        );
        await client.query("COMMIT");
        res.json({ message: serviceText('Team dive list saved'), count: dives.length });
      } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        // Backstop for the race the pre-check can't close: a row
        // landed between the SELECT above and the the INSERTs (e.g.
        // the diver self-submitted concurrently). Same 409
        // contract, just without the diver lookup.
        if (err.code === "23505") {
          return res.status(409).json({
            error:
              serviceText('A diver on this team already has an entry for one of these ') +
              serviceText('rounds in this event outside this team. Withdraw that entry ') +
              serviceText('first, then re-save the team list.'),
          });
        }
        console.error("[Team Dive List Error]", err);
        res.status(500).json({ error: serviceText('Failed to save team dive list') });
      } finally {
        client.release();
      }
    },
  );

  // Read the current team dive list for one event so the editor
  // can pre-populate.
  router.get(
    "/api/teams/:teamId/events/:eventId/dive-list",
    requireMeetEditor,
    async (req, res) => {
      try {
        // IDOR plug: both the team and the event must belong to
        // the caller's org. requireMeetEditor only checks that the
        // caller holds the role somewhere, not which org.
        if (!(await loadOwnTeam(pool, req, res, req.params.teamId, "read"))) return;
        const r = await pool.query(
          `SELECT cdl.round_number, cdl.competitor_id, cdl.partner_id, cdl.dive_id,
                  u.full_name AS competitor_name,
                  pu.full_name AS partner_name,
                  d.dive_code, d.position, d.height, d.dd, d.description
           FROM competitor_dive_lists cdl
           JOIN users u ON u.id = cdl.competitor_id
           LEFT JOIN users pu ON pu.id = cdl.partner_id
           LEFT JOIN dive_directory d ON d.id = cdl.dive_id
           WHERE cdl.team_id = $1 AND cdl.event_id = $2
           ORDER BY cdl.round_number ASC`,
          [req.params.teamId, req.params.eventId],
        );
        res.json(r.rows);
      } catch (err) {
        res.status(500).json([]);
      }
    },
  );

  router.get("/api/teams/:id/members", requireMeetEditor, async (req, res) => {
    try {
      if (!(await loadOwnTeam(pool, req, res, req.params.id, "view"))) return;
      const r = await pool.query(
        `SELECT u.id, u.username, u.full_name, tm.added_at
         FROM team_members tm
         JOIN users u ON u.id = tm.user_id
         WHERE tm.team_id = $1
         ORDER BY u.full_name ASC`,
        [req.params.id],
      );
      res.json(r.rows);
    } catch (err) {
      res.status(500).json([]);
    }
  });

  router.post("/api/teams/:id/members", requireMeetEditor, async (req, res) => {
    const { user_id } = req.body || {};
    try {
      const team = await loadOwnTeam(pool, req, res, req.params.id, "modify");
      if (!team) return;
      // Member must be a user in the same org as the team
      const u = await pool.query(
        "SELECT 1 FROM users WHERE id = $1 AND org_id = $2",
        [user_id, team.org_id],
      );
      if (!u.rows.length)
        return res
          .status(400)
          .json({ error: serviceText('User must belong to the team\'s organisation') });
      await pool.query(
        `INSERT INTO team_members (team_id, user_id) VALUES ($1, $2)
         ON CONFLICT DO NOTHING`,
        [req.params.id, user_id],
      );
      res.json({ message: serviceText('Member added') });
    } catch (err) {
      res.status(500).json({ error: serviceText('Internal server error') });
    }
  });

  router.delete(
    "/api/teams/:id/members/:userId",
    requireMeetEditor,
    async (req, res) => {
      try {
        if (!(await loadOwnTeam(pool, req, res, req.params.id, "modify"))) return;
        await pool.query(
          "DELETE FROM team_members WHERE team_id = $1 AND user_id = $2",
          [req.params.id, req.params.userId],
        );
        res.json({ message: serviceText('Member removed') });
      } catch (err) {
        res.status(500).json({ error: serviceText('Internal server error') });
      }
    },
  );

  // -------- Teams ↔ Events --------
  // Reading an event's teams is open to the event's delegates (host club
  // or region admins, event_managers rows) as well as the org editors.
  // They can already enrol teams (requireEventManager below) and late-add
  // team entries in the Control Room, whose team picker reads this list.
  // With the editor-only gate that picker got a 403, quietly showed no
  // teams and then refused to submit, which in an unclaimed country (no
  // org_admin at all) left team events to the sysadmin. Names and short
  // codes only, and the scoreboard shows those publicly anyway.
  const requireEventTeamsReader = requireRoleOrEventDelegate
    ? [requireRoleOrEventDelegate(["org_admin", "meet_manager"], (req) => req.params.id),
       ...(requireTotpForPrivilegedRoles ? [requireTotpForPrivilegedRoles] : [])]
    : requireMeetEditor;

  router.get("/api/events/:id/teams", requireEventTeamsReader, async (req, res) => {
    try {
      if (!(await ensureEventOrgGate(req, res, "id"))) return;
      const r = await pool.query(
        `SELECT t.id, t.name, t.short_code, et.added_at
         FROM event_teams et
         JOIN teams t ON t.id = et.team_id
         WHERE et.event_id = $1
         ORDER BY t.name ASC`,
        [req.params.id],
      );
      res.json(r.rows);
    } catch (err) {
      res.status(500).json([]);
    }
  });

  router.post("/api/events/:id/teams", requireEventManager(), async (req, res) => {
    const { team_id } = req.body || {};
    try {
      if (!(await isInSameOrg(pool, req.event.org_id, team_id, "teams"))) {
        return res.status(400).json({ error: serviceText('Team is not in this event\'s organisation') });
      }
      await pool.query(
        `INSERT INTO event_teams (event_id, team_id) VALUES ($1, $2)
         ON CONFLICT DO NOTHING`,
        [req.params.id, team_id],
      );
      res.json({ message: serviceText('Team added to event') });
    } catch (err) {
      res.status(500).json({ error: serviceText('Internal server error') });
    }
  });

  // Remove a team from an event. Doesn't touch competitor_dive_lists,
  // since the FK is ON DELETE SET NULL so historical dives stay. The
  // team just isn't an active enrolment any more.
  router.delete(
    "/api/events/:id/teams/:teamId",
    requireEventManager(),
    async (req, res) => {
      try {
        await pool.query(
          "DELETE FROM event_teams WHERE event_id = $1 AND team_id = $2",
          [req.params.id, req.params.teamId],
        );
        res.json({ message: serviceText('Team removed from event') });
      } catch (err) {
        res.status(500).json({ error: serviceText('Internal server error') });
      }
    },
  );

  return router;
};
