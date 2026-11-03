import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';
export default defineConfig({
  resolve: { alias: Object.fromEntries(['core', 'simulation', 'content'].map(p => [`@blackwater/${p}`, fileURLToPath(new URL(`./packages/${p}/src/index.ts`, import.meta.url))])) },
  // Integration cases advance several simulated days. Their assertions are functional;
  // performance is measured separately. Slow cloud CPU epochs exceed Vitest's 5s default.
  test: { testTimeout: 60_000, include: ['packages/**/*.test.ts', 'tests/**/*.test.ts'], environment: 'node' },
});
