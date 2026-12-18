import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';
export default defineConfig({
  resolve: { alias: { '@': resolve(import.meta.dirname, './src') } },
  test: {
    include: ['tests/**/*.test.ts'],
    // The heaviest walks take 1 to 3 seconds in a full parallel run and several times that on a busy machine, so the
    // default 5 seconds is too tight. Mutation testing instruments every branch and slows them further.
    testTimeout: process.env.STRYKER_MUTATOR_WORKER ? 60_000 : 30_000,
  },
});
