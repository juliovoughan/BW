import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';
export default defineConfig({
  resolve: { alias: Object.fromEntries(['core', 'simulation', 'content'].map(p => [`@blackwater/${p}`, fileURLToPath(new URL(`./packages/${p}/src/index.ts`, import.meta.url))])) },
  test: { include: ['packages/**/*.test.ts', 'tests/**/*.test.ts'], environment: 'node' },
});
