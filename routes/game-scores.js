// Public scores are independent of member accounts. A random browser secret
// authorises removal, even for a personal best outside the public top ten.
const express = require("express");
const { createHash, randomUUID } = require("node:crypto");
const { isUuid } = require("../lib/uuid");

function windows(now) {
  const monday = new Date(now);
  monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
  return { weekly: monday.toISOString().slice(0, 10), monthly: now.toISOString().slice(0, 7) };
}

function owner(req) {
  const key = req.body?.removalKey;
  if (typeof key !== "string" || !/^[0-9a-f]{64}$/.test(key)) return null;
  return createHash("sha256")
    .update(req.params.event + ":" + key)
    .digest("hex");
}

function publicScore({ id, initials, nickname, total }) {
  return { id, ...(nickname ? { nickname } : { initials }), total };
}

// A lower total in a new week must still qualify. An older concurrent
// submission must never move the current week or month backwards.
const upsert = `
  INSERT INTO game_board_scores
    (id, event, owner_hash, label_key, initials, nickname, total, week_start, week_total, month_start, month_total)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $7, $9, $7)
  ON CONFLICT (event, owner_hash, label_key) DO UPDATE SET
    total = CASE WHEN excluded.total > game_board_scores.total THEN excluded.total ELSE game_board_scores.total END,
    week_total = CASE WHEN excluded.week_start > game_board_scores.week_start OR
      (excluded.week_start = game_board_scores.week_start AND excluded.total > game_board_scores.week_total)
      THEN excluded.total ELSE game_board_scores.week_total END,
    week_start = CASE WHEN excluded.week_start > game_board_scores.week_start THEN excluded.week_start ELSE game_board_scores.week_start END,
    month_total = CASE WHEN excluded.month_start > game_board_scores.month_start OR
      (excluded.month_start = game_board_scores.month_start AND excluded.total > game_board_scores.month_total)
      THEN excluded.total ELSE game_board_scores.month_total END,
    month_start = CASE WHEN excluded.month_start > game_board_scores.month_start THEN excluded.month_start ELSE game_board_scores.month_start END
  WHERE excluded.total > game_board_scores.total
     OR excluded.week_start > game_board_scores.week_start
     OR (excluded.week_start = game_board_scores.week_start AND excluded.total > game_board_scores.week_total)
     OR excluded.month_start > game_board_scores.month_start
     OR (excluded.month_start = game_board_scores.month_start AND excluded.total > game_board_scores.month_total)`;

module.exports = function gameScores({
  pool,
  gate,
  postLimit = (req, res, next) => next(),
  verifyToken,
  requireSystemAdmin,
  now = () => new Date(),
}) {
  const router = express.Router();
  const path = "/api/game/high-scores/:event";
  const invalid = (res) => res.status(400).json({ code: "invalid_game_score" });
  router.param("event", async (req, res, next, event) => {
    const { events } = await import("../src/game/lists.js");
    if (!Object.hasOwn(events, event)) return invalid(res);
    res.set("Cache-Control", "no-store");
    next();
  });
  async function board(req, res) {
    const { event } = req.params;
    const period = req.query.period ?? "all";
    if (!["all", "weekly", "monthly"].includes(period)) return invalid(res);
    const start = windows(now());
    let posted;
    if (req.method === "POST") {
      const body = req.body;
      const hash = owner(req);
      if (!hash || "fullName" in body || "nickname" in body === "initials" in body) return invalid(res);
      const { scoreName } = await import("../src/game/scoreName.js");
      const initials = "initials" in body;
      const tag = scoreName(initials ? body.initials : body.nickname, initials);
      if (!tag) return invalid(res);
      const { verifyFinal } = await import("../src/game/highScores.js");
      const total = verifyFinal(event, body);
      if (total == null) return invalid(res);
      const result = await pool.query(upsert, [
        randomUUID(),
        event,
        hash,
        tag.toLowerCase(),
        initials ? tag : null,
        initials ? null : tag,
        total,
        start.weekly,
        start.monthly,
      ]);
      posted = result.rowCount > 0;
    }

    // Different browsers can share a nickname but cannot edit one another's scores.
    const column = period === "monthly" ? "month_total" : period === "weekly" ? "week_total" : "total";
    const filter =
      period === "monthly" ? "AND month_start = $2" : period === "weekly" ? "AND week_start = $2" : "";
    const { rows } = await pool.query(
      `
      SELECT id, initials, nickname, total FROM (
        SELECT id, initials, nickname, label_key, ${column} AS total,
          row_number() OVER (PARTITION BY label_key ORDER BY ${column} DESC, id) AS place
        FROM game_board_scores WHERE event = $1 ${filter}
      ) AS ranked WHERE place = 1 ORDER BY total DESC, label_key LIMIT 10`,
      period === "all" ? [event] : [event, start[period]],
    );
    res.json({ scores: rows.map(publicScore), posted });
  }
  router.get(path, gate, board);
  router.post(path, gate, postLimit, board);
  router.post(path + "/mine", gate, async (req, res) => {
    const hash = owner(req);
    if (!hash) return invalid(res);
    const { rows } = await pool.query(
      "SELECT id, initials, nickname, total FROM game_board_scores WHERE event = $1 AND owner_hash = $2 ORDER BY total DESC, label_key",
      [req.params.event, hash],
    );
    res.json({ scores: rows.map(publicScore) });
  });
  router.delete(path + "/:id", gate, postLimit, async (req, res) => {
    const hash = owner(req);
    const { event, id } = req.params;
    if (!hash || !isUuid(id)) return invalid(res);
    const result = await pool.query(
      "DELETE FROM game_board_scores WHERE event = $1 AND id = $2 AND owner_hash = $3",
      [event, id, hash],
    );
    res.sendStatus(result.rowCount ? 204 : 404);
  });
  router.post(path + "/:id/report", gate, postLimit, async (req, res) => {
    const { event, id } = req.params;
    if (!isUuid(id)) return invalid(res);
    // No reporter or free text. Repeated flags cannot flood the review queue.
    await pool.query(
      "UPDATE game_board_scores SET reported_at = $1 WHERE id = $2 AND event = $3 AND reported_at IS NULL",
      [now().toISOString(), id, event],
    );
    res.sendStatus(204);
  });

  // The standalone SQLite preview has no admin accounts. Live moderation
  // remains available to system administrators even if public play is paused.
  if (verifyToken && requireSystemAdmin) {
    const reports = "/api/admin/game-reports";
    router.get(reports, verifyToken, requireSystemAdmin, async (_req, res) => {
      const { rows } = await pool.query(
        "SELECT id, event, initials, nickname, total FROM game_board_scores WHERE reported_at IS NOT NULL ORDER BY reported_at LIMIT 100",
      );
      res
        .set("Cache-Control", "no-store")
        .json({ reports: rows.map((row) => ({ ...publicScore(row), event: row.event })) });
    });
    router.post(reports + "/:id", verifyToken, requireSystemAdmin, async (req, res) => {
      const action = req.body?.action;
      if (!isUuid(req.params.id) || !["keep", "remove"].includes(action)) return invalid(res);
      const sql =
        action === "remove"
          ? "DELETE FROM game_board_scores"
          : "UPDATE game_board_scores SET reported_at = NULL";
      const result = await pool.query(sql + " WHERE id = $1 AND reported_at IS NOT NULL", [req.params.id]);
      res.json({ resolved: result.rowCount > 0 });
    });
  }
  return router;
};
