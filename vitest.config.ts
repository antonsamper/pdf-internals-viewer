import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';
export default defineConfig({
  resolve: { alias: { '@': resolve(import.meta.dirname, './src') } },
  test: {
    include: ['tests/**/*.test.ts'],
    // Mutation testing instruments every branch, which slows the heaviest walks past the default 5 seconds.
    testTimeout: process.env.STRYKER_MUTATOR_WORKER ? 60_000 : 5_000,
  },
});
