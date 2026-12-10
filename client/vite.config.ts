import { defineConfig } from 'vite';

const SERVER = process.env.HEARTHGUARD_SERVER ?? 'http://localhost:8080';

export default defineConfig({
  server: {
    port: 5173,
    host: true,
    proxy: { '/ws': { target: SERVER, ws: true } },
  },
  build: { target: 'es2022', chunkSizeWarningLimit: 1000 },
});
