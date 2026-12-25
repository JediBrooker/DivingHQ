// Local guest preview, isolated from meet APIs. No DB or server credentials.
import { createServer } from 'vite'
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import express from 'express'
import gameScores from '../routes/game-scores.js'

// Use the real validation and upsert locally without connecting to the
// live board. The preview keeps its own scores across server restarts.
mkdirSync('node_modules/.cache', { recursive: true })
const db = new DatabaseSync('node_modules/.cache/diving-game.sqlite')
db.exec(`CREATE TABLE IF NOT EXISTS game_high_scores (
  event TEXT, initials TEXT, total INTEGER, PRIMARY KEY (event, initials)
)`)
if (
  !db
    .prepare('PRAGMA table_info(game_high_scores)')
    .all()
    .some((c) => c.name === 'full_name')
) {
  db.exec('ALTER TABLE game_high_scores ADD COLUMN full_name TEXT')
}
// SQLite's built-in lower() only handles ASCII.
db.function('lower', { deterministic: true }, (name) => name?.toLowerCase() ?? null)
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS game_high_scores_name ON game_high_scores(event,lower(full_name))')
const pool = {
  query(sql, values) {
    const args = Object.fromEntries(values.map((v, i) => ['$' + (i + 1), v]))
    const statement = db.prepare(sql)
    return sql.startsWith('SELECT')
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
