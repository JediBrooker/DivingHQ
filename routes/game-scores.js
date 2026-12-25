// Guest arcade scores never touch meet results. Keep the best verified
// final for each public name or tag in a single atomic write.
const express = require("express");

module.exports = function gameScores({ pool, gate, postLimit = (req, res, next) => next() }) {
  const router = express.Router();
  const path = "/api/game/high-scores/:event";
  async function board(req, res) {
    res.set("Cache-Control", "no-store");
    const { event } = req.params;
    const { events } = await import("../src/game/lists.js");
    const invalid = () => res.status(400).json({ code: "invalid_game_score" });
    if (!Object.hasOwn(events, event)) return invalid();
    let posted;
    if (req.method === "POST") {
      const body = req.body;
      const { scoreName } = await import("../src/game/scoreName.js");
      const named = body?.fullName !== undefined;
      const name = named ? scoreName(body.fullName) : null;
      if (
        named
          ? !name || body.initials !== undefined
          : typeof body?.initials !== "string" || !/^[A-Z]{3}$/.test(body.initials)
      )
        return invalid();
      const { verifyFinal } = await import("../src/game/highScores.js");
      const total = verifyFinal(event, body);
      if (total == null) return invalid();
      const result = await pool.query(
        `INSERT INTO game_high_scores (event, initials, full_name, total) VALUES ($1, $2, $3, $4)
         ON CONFLICT (event, ${named ? "lower(full_name)" : "initials"}) DO UPDATE
         SET total = excluded.total, full_name = excluded.full_name
         WHERE excluded.total > game_high_scores.total`,
        [event, body.initials ?? null, name, total],
      );
      posted = result.rowCount > 0;
    }
    const { rows } = await pool.query(
      "SELECT initials, full_name, total FROM game_high_scores WHERE event = $1 ORDER BY total DESC, initials, full_name LIMIT 10",
      [event],
    );
    const scores = rows.map(({ initials, full_name, total }) =>
      full_name ? { fullName: full_name, total } : { initials, total },
    );
    res.json({ scores, posted });
  }
  router.get(path, gate, board);
  router.post(path, gate, postLimit, board);
  return router;
};
