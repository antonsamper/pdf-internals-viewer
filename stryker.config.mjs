/** @type {import('@stryker-mutator/api/core').PartialStrykerOptions} */
export default {
  // The HTML report lists each surviving mutant, so the console keeps to the score table.
  clearTextReporter: { reportMutants: false },
  coverageAnalysis: 'perTest',
  // Stryker copies the project into .stryker-tmp, and a failed run leaves the copy behind, so local secrets stay out.
  ignorePatterns: ['.context', '.dev.vars*', '.env*', '.wrangler', 'dist', 'playwright-report', 'test-results'],
  // Components, React hooks and DOM helpers need a browser, which the Vitest suite doesn't have.
  mutate: [
    'src/lib/**/*.ts',
    '!src/lib/use-*.ts',
    '!src/lib/image-export.ts',
    '!src/lib/save-file.ts',
    '!src/lib/scroll-restoration.ts',
    '!src/lib/site-route.ts',
  ],
  // pnpm doesn't hoist packages, so Stryker can't discover the runner by its glob.
  plugins: ['@stryker-mutator/vitest-runner'],
  reporters: ['clear-text', 'progress', 'html'],
  testRunner: 'vitest',
  // The run fails below `break`. It sits no more than 2 points under the measured score, with room for timeouts that vary between machines.
  thresholds: { break: 79, high: 80, low: 70 },
  // Stryker rewrites tsconfig paths with the TypeScript 5 JS API, which TypeScript 7 no longer has.
  // Every path in the tsconfigs stays inside the sandbox, so naming a file that doesn't exist skips the rewrite.
  tsconfigFile: 'stryker-no-tsconfig.json',
};
