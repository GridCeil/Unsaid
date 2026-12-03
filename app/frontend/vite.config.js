import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

const apiOrigin = process.env.UNSAID_DEV_API_ORIGIN || `https://127.0.0.1:${process.env.HTTPS_PORT || 5443}`;

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  envPrefix: [],
  server: { host: '127.0.0.1', proxy: { '/api': apiOrigin } },
  build: { outDir: 'dist', emptyOutDir: true },
});
