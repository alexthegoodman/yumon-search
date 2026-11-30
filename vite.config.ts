import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'

// /monitor -> monitor.html in dev, matching what server/main.ts does for the built app.
const monitorRoute: Plugin = {
  name: 'monitor-route',
  configureServer(server) {
    server.middlewares.use((req, _res, next) => {
      if (req.url === '/monitor' || req.url === '/monitor/') req.url = '/monitor.html'
      next()
    })
  },
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), monitorRoute],
  build: {
    // Search page at /, crawler monitor at /monitor.
    rollupOptions: { input: { search: 'index.html', monitor: 'monitor.html' } },
  },
  server: {
    // The crawler API (npm run crawler).
    proxy: { '/api': { target: 'http://127.0.0.1:8787', changeOrigin: true } },
  },
})
