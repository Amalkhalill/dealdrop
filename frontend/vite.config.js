import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The browser only ever talks to THIS server (same origin), so the session cookie is a plain
// first-party cookie. Every request to /api/... is forwarded to the API with "/api" removed:
//   browser:  POST /api/auth/login   ->   API:  POST /auth/login
const apiTarget = process.env.VITE_API_PROXY_TARGET || 'http://localhost:4000';

const proxy = {
  '/api': {
    target: apiTarget,
    changeOrigin: true,
    rewrite: (path) => path.replace(/^\/api/, ''),
  },
};

export default defineConfig({
  plugins: [react()],
  server: { host: true, port: 5173, strictPort: true, proxy },
  preview: { host: true, port: 5173, strictPort: true, proxy },
});
