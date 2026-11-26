import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  base: './',
  plugins: [react()],
  server: {
    host: '0.0.0.0',
    port: 5174,
    proxy: {
      '/ws': {
        target: 'ws://127.0.0.1:3002',
        ws: true,
      },
      '/api': {
        target: 'http://127.0.0.1:3002',
      },
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
  },
});
