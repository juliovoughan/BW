import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';
export default defineConfig({
  root: 'apps/game',
  resolve: { alias: Object.fromEntries(['core', 'simulation', 'content'].map(p => [`@blackwater/${p}`, fileURLToPath(new URL(`./packages/${p}/src/index.ts`, import.meta.url))])) },
  build: { outDir: '../../dist', emptyOutDir: true, target: 'es2022' },
});
