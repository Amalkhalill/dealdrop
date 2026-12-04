import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// In Docker, VITE_API_PROXY_TARGET is http://api:4000 (the API's compose service name).
const apiTarget = process.env.VITE_API_PROXY_TARGET || 'http://localhost:4000';

export default defineConfig({
  plugins: [react()],
  server: {
    host: true, // listen on 0.0.0.0 so Docker can publish the port
    port: 5173,
    proxy: {
      '/api': {
        target: apiTarget,
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api/, ''),
      },
    },
  },
});