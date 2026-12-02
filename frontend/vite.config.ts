import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'node:path';

export default defineConfig({
  // The recorded demo is served from a sub-path (GitHub Pages), so its assets must be relative.
  base: process.env.VITE_DATA_MODE === 'recorded' ? './' : '/',
  plugins: [react(), tailwindcss()],
  resolve: { alias: { '@': path.resolve(import.meta.dirname, 'src') } },
  server: {
    port: 5173,
    proxy: {
      '/api': process.env.BACKEND ?? 'http://127.0.0.1:8001',
    },
  },
});
