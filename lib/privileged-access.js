// Both session transports use the same role decision. In particular, delegated
// administrators do not necessarily have an organisation role in their JWT.
function enforceMfa() {
  return process.env.NODE_ENV === "production" || process.env.TOTP_REQUIRED_FOR_ADMINS === "true";
}
// The one-time transition covers only operators already in post when
// migration 114 ran. A password sign-in consumes it before issuing a JWT.
const privilegedSql = `(u.is_system_admin
  OR EXISTS (SELECT 1 FROM user_org_roles r WHERE r.user_id=u.id AND r.org_id=u.org_id
               AND r.role IN ('org_admin','meet_manager','referee'))
  OR EXISTS (SELECT 1 FROM club_admins a WHERE a.user_id=u.id AND a.org_id=u.org_id)
  OR EXISTS (SELECT 1 FROM region_admins a WHERE a.user_id=u.id AND a.org_id=u.org_id)
  OR EXISTS (SELECT 1 FROM event_managers a JOIN events e ON e.id=a.event_id
              WHERE a.user_id=u.id AND e.org_id=u.org_id))`;

const enrolmentDueSql = `(${privilegedSql} AND NOT EXISTS (
  SELECT 1 FROM mfa_transition t WHERE t.user_id=u.id
    AND t.token_version=u.token_version AND t.expires_at>now()
))`;

// Keep only the paths needed to bootstrap the session and set up a factor.
// Logout and login with a recovery code do not use an authenticated session.
function enrolmentPath(req) {
  const path = req.originalUrl?.split("?")[0];
  if (req.method === "GET") return path === "/api/auth/me" || path === "/api/auth/2fa/status";
  return req.method === "POST" && (path === "/api/auth/2fa/setup" || path === "/api/auth/2fa/confirm");
}

module.exports = { enforceMfa, privilegedSql, enrolmentDueSql, enrolmentPath };
