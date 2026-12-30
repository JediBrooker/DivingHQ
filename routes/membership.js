// The club owns its join policy. Federation registration and transfers
// are independent of that policy and of approval for founding a club.
const express = require("express");
const { ADMIN_ORG_ID } = require("../lib/admin-org");
const { INDEPENDENT_ORG_ID } = require("../lib/membership");
const { isUuid } = require("../lib/uuid");
const { recordAudit, auditFromReq } = require("../lib/audit");
const { withTx } = require("../lib/club-approvals");
const { serviceText } = require("../lib/service-copy");

const orgScope = `o.id NOT IN ($3,$4) AND o.status = 'active' AND ($2::boolean OR EXISTS (
  SELECT 1 FROM user_org_roles r JOIN users u ON u.id = r.user_id AND u.org_id = r.org_id
  WHERE r.user_id = $1 AND r.org_id = o.id AND r.role = 'org_admin'))`;
const clubScope = `c.status = 'active' AND ($2::boolean OR EXISTS
  (SELECT 1 FROM club_admins ca WHERE ca.user_id = $1 AND ca.club_id = c.id))`;

module.exports = function membershipRouter({ pool, verifyToken, requireTotpForPrivilegedRoles }) {
  const router = express.Router();
  const path = "/api/membership/settings";
  router.get(path, verifyToken, requireTotpForPrivilegedRoles, async (req, res) => {
    const user = [req.user.id, !!req.user.is_system_admin];
    const orgs = await pool.query(
      `SELECT id, name, auto_approve_registrations, auto_approve_transfers FROM organisations o
        WHERE ${orgScope} ORDER BY name`, [...user, ADMIN_ORG_ID, INDEPENDENT_ORG_ID],
    );
    const clubs = await pool.query(
      `SELECT id, name, auto_approve_members FROM clubs c WHERE ${clubScope} ORDER BY name`, user,
    );
    res.json({ organisations: orgs.rows, clubs: clubs.rows });
  });

  router.put(path, verifyToken, requireTotpForPrivilegedRoles, async (req, res) => {
    const { org_id, club_id, auto_approve_members: members, auto_approve_registrations: registrations,
      auto_approve_transfers: transfers } = req.body || {};
    const club = club_id !== undefined;
    if (club === (org_id !== undefined) || !isUuid(club ? club_id : org_id)
      || (club ? typeof members !== "boolean" : typeof registrations !== "boolean" || typeof transfers !== "boolean")) {
      return res.status(400).json({ error: serviceText('Invalid membership settings') });
    }
    const user = [req.user.id, !!req.user.is_system_admin];
    const row = await withTx(pool, async (db) => {
      const result = club ? await db.query(
        `UPDATE clubs c SET auto_approve_members = $4 WHERE c.id = $3 AND ${clubScope}
          RETURNING id, org_id, name, auto_approve_members`, [...user, club_id, members],
      ) : await db.query(
        `UPDATE organisations o SET auto_approve_registrations = $6, auto_approve_transfers = $7
          WHERE o.id = $5 AND ${orgScope} RETURNING id, name, auto_approve_registrations, auto_approve_transfers`,
        [...user, ADMIN_ORG_ID, INDEPENDENT_ORG_ID, org_id, registrations, transfers],
      );
      const saved = result.rows[0];
      if (saved) await recordAudit(db, { ...auditFromReq(req), org_id: saved.org_id || saved.id,
        entity_type: club ? "club" : "organisation", entity_id: saved.id, entity_name: saved.name,
        action: "membership.settings_changed", metadata: saved });
      return saved;
    });
    if (!row) return res.status(403).json({ error: serviceText('Forbidden') });
    res.json(row);
  });
  return router;
};
