import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig(({ command }) => ({
  plugins: [react(), tailwindcss()],
  optimizeDeps: { include: ['@firebase/app', '@firebase/messaging', '@firebase/messaging/sw'] },
  worker: {
    format: command === 'serve' ? 'es' : 'iife',
    rolldownOptions: { output: { entryFileNames: '[name].js' } },
  },
  server: {
    headers: { 'Service-Worker-Allowed': '/' },
    host: '127.0.0.1',
    proxy: { '/api': { target: 'http://127.0.0.1:' + (process.env.MEDSPREAD_API_PORT ?? '3000'), changeOrigin: false } },
  },
}));
