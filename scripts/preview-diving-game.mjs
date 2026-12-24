// Local guest preview, isolated from meet APIs. No DB or server credentials.
import { createServer } from 'vite'
const server = await createServer({
  server: { host: '127.0.0.1', port: 5187, strictPort: true },
  plugins: [
    {
      name: 'guest-game-preview',
      configureServer(vite) {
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
