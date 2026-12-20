import type { TestSpecification } from 'vitest/node';

import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';
import { BaseSequencer } from 'vitest/node';

const underStryker = Boolean(process.env.STRYKER_MUTATOR_WORKER);

/**
 * Stryker stops a mutant's run at the first test that fails. Vitest runs the slowest files first, so a mutant that a quick
 * file catches would wait for all of them. This keeps Vitest's files that failed last time at the front, as the next mutant
 * often fails the same ones, and runs the rest from quickest to slowest.
 */
class QuickestFirst extends BaseSequencer {
  async sort(files: TestSpecification[]) {
    const slowestFirst = await super.sort(files);
    const failed = (file: TestSpecification) => {
      return Boolean(this.ctx.cache.getTestSpecificationResult(file)?.failed);
    };

    return [
      ...slowestFirst.filter(failed),
      ...slowestFirst
        .filter((file) => {
          return !failed(file);
        })
        .toReversed(),
    ];
  }
}

export default defineConfig({
  resolve: { alias: { '@': resolve(import.meta.dirname, './src') } },
  test: {
    include: ['tests/**/*.test.ts'],
    sequence: underStryker ? { sequencer: QuickestFirst } : {},
    // The heaviest walks take 1 to 3 seconds in a full parallel run and several times that on a busy machine, so the
    // default 5 seconds is too tight. Mutation testing instruments every branch and slows them further.
    testTimeout: underStryker ? 60_000 : 30_000,
  },
});
