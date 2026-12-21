import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, type ProxyOptions } from 'vite'

// What is the backend's goes to a Shuttle Worker running on this machine: the default one, or
// the one `SHUTTLE_WORKER_URL` names when a second copy runs beside it.
const worker = process.env.SHUTTLE_WORKER_URL ?? 'http://127.0.0.1:8790'

const api: ProxyOptions = {
  target: worker,
  bypass: (req) => (req.headers.accept?.includes('text/html') ? '/index.html' : undefined),
}

const paths = [
  '/capabilities',
  '/definitions',
  '/operations',
  '/playbook',
  '/workspace',
  '/github',
  '/api/auth',
  '/auth',
  '/me',
  '/connections',
  '/sandbox',
  '/runners',
]

const sockets = ['/runs', '/sessions', '/firehose']

export default defineConfig({
  plugins: [react(), tailwindcss()],
  define: {
    // A sandbox preview is a subdomain of the Worker itself, so the page needs its port.
    'import.meta.env.VITE_SHUTTLE_WORKER_PORT': JSON.stringify(new URL(worker).port || '80'),
  },
  server: {
    proxy: {
      ...Object.fromEntries(paths.map((path) => [path, api])),
      ...Object.fromEntries(sockets.map((path) => [path, { ...api, ws: true }])),
    },
  },
})
