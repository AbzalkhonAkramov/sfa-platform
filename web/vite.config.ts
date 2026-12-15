import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';

export default defineConfig({
  plugins: [react()],
  resolve: { alias: { '@': path.resolve(__dirname, 'src') } },
  server: {
    port: 5180,
    // сервер Agentify (backend/): docker compose up -d или uvicorn на :8000
    proxy: { '/api': { target: process.env.AGENTIFY_API ?? 'http://127.0.0.1:8000', changeOrigin: false } },
  },
});
