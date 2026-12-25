// A short-lived return link for adults. The match is scoped to one
// organisation and requires control of the same verified address.
const { createHmac } = require("node:crypto");

function recoveryTag(user, secret) {
  if (!secret || !user?.adult || !user.email || !user.email_verified_at || user.results_hidden) return null;
  return createHmac("sha256", secret)
    .update(
      JSON.stringify([
        "result-recovery-v1",
        user.org_id,
        user.email.trim().toLowerCase(),
        user.full_name.trim().normalize("NFC").toLowerCase(),
      ]),
    )
    .digest("hex");
}

async function purgeExpired(db) {
  await db.query("DELETE FROM mfa_transition WHERE expires_at <= now()");
  await db.query("DELETE FROM result_recovery WHERE expires_at <= now()");
  await db.query("DELETE FROM privacy_requests WHERE resolved_at < now() - interval '1 year'");
  // Purge entire histories only after the newest decision ages out. Never
  // delete a withdrawal while an older grant could become effective.
  await db.query(`DELETE FROM result_permissions old
    WHERE old.decided_at < now()-interval '2 years'
    AND NOT EXISTS(SELECT FROM result_permissions recent
        WHERE recent.diver_id=old.diver_id AND recent.event_id=old.event_id
          AND recent.decided_at >= now()-interval '2 years')`);
}

function startRetention(db, logger) {
  const run = () => purgeExpired(db).catch((error) => logger.error({ err: error }, "privacy retention failed"));
  run();
  setInterval(run, 24 * 60 * 60 * 1000).unref();
}
module.exports = { recoveryTag, purgeExpired, startRetention };
