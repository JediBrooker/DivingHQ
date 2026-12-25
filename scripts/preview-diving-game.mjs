// Local guest preview, isolated from meet APIs. No DB or server credentials.
import { randomUUID } from 'node:crypto'
import { createServer } from 'vite'
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import express from 'express'
import gameScores from '../routes/game-scores.js'

// Use the real validation and upsert locally without connecting to the
// live board. The preview keeps its own scores across server restarts.
mkdirSync('node_modules/.cache', { recursive: true })
const db = new DatabaseSync('node_modules/.cache/diving-game.sqlite')
// Same portable score queries as PostgreSQL. This private preview owns
// no accounts and does not publish its scores to the website.
db.exec(`CREATE TABLE IF NOT EXISTS game_board_scores (
  id TEXT PRIMARY KEY, event TEXT, owner_hash TEXT, label_key TEXT, initials TEXT, nickname TEXT,
  total INTEGER, week_start TEXT, week_total INTEGER, month_start TEXT, month_total INTEGER,
  reported_at TEXT, UNIQUE(event, owner_hash, label_key)
)`)
if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='game_high_scores'").get()) {
  db.function('make_id', () => randomUUID())
  // Import old local scores without keeping any real names.
  db.exec(`BEGIN;
    INSERT INTO game_board_scores(id, event, owner_hash, label_key, initials, nickname, total)
    SELECT make_id(), event, 'legacy', coalesce(lower(initials), hex(randomblob(16))), initials,
      CASE WHEN initials IS NULL THEN 'Diver' || hex(randomblob(4)) END, total FROM game_high_scores;
    DROP TABLE game_high_scores;
    COMMIT;`)
}
const pool = {
  query(sql, values) {
    const args = Object.fromEntries(values.map((v, i) => ['$' + (i + 1), v]))
    const statement = db.prepare(sql)
    return sql.trimStart().startsWith('SELECT')
      ? { rows: statement.all(args) }
      : { rowCount: statement.run(args).changes }
  },
}
const scores = express()
scores.use(express.json({ limit: '256kb' }))
scores.use(gameScores({ pool, gate: (req, res, next) => next() }))

const server = await createServer({
  server: { host: '127.0.0.1', port: 5187, strictPort: true },
  plugins: [
    {
      name: 'guest-game-preview',
      configureServer(vite) {
        vite.middlewares.use((req, res, next) => scores(req, res, next))
        vite.middlewares.use('/api', (req, res) => {
          const flags = req.url === '/features'
          res.writeHead(flags ? 200 : 401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify(flags ? { diving_game: true } : {}))
        })
      },
    },
  ],
})
await server.listen()
console.log('DivingHQ practice at http://127.0.0.1:5187/game')
