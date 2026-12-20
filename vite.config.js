import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { apiMiddleware } from './server/devAdapter.mjs'

// In development the API runs inside the Vite server, so one command (npm run dev) gives both.
// In production the same code runs as a Cloudflare Worker (server/worker.mjs).
const api = {
  name: 'studio-api',
  configureServer(server) { server.middlewares.use(apiMiddleware()) },
}

export default defineConfig({
  plugins: [react(), api],
  server: { host: '127.0.0.1', port: 5300, strictPort: true },
})
