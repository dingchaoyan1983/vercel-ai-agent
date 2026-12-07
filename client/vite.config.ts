import path from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const clientDir = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
  root: clientDir,
  plugins: [react()],
  resolve: {
    alias: { '@shared': path.resolve(clientDir, '../shared') },
  },
  server: {
    port: 5173,
    // Keep Host as localhost:5173 so allowLocalManagement sees a same-origin
    // request from the proxied browser.
    proxy: { '/api': { target: 'http://127.0.0.1:3001', changeOrigin: false } },
  },
  build: { outDir: path.resolve(clientDir, 'dist'), emptyOutDir: true },
});
