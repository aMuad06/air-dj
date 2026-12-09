import { defineConfig } from 'vite';

export default defineConfig({
  base: '/air-dj/',
  build: { target: 'es2022' },
  worker: { format: 'es' },
});
