import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Admin console SPA. Built into public/app (served by Workers Assets; see wrangler.example.toml).
export default defineConfig({
  root: 'src/console',
  base: '/app/',
  plugins: [react()],
  build: {
    outDir: '../../public/app',
    emptyOutDir: true,
  },
  server: {
    proxy: {
      '/api': 'http://localhost:8787',
      '/auth': 'http://localhost:8787',
    },
  },
});
