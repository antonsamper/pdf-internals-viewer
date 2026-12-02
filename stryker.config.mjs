/** @type {import('@stryker-mutator/api/core').PartialStrykerOptions} */
export default {
  // The HTML report lists each surviving mutant, so the console keeps to the score table.
  clearTextReporter: { reportMutants: false },
  coverageAnalysis: 'perTest',
  ignorePatterns: ['.context', 'dist', 'playwright-report', 'test-results', '.wrangler'],
  // Components, React hooks and DOM helpers need a browser, which the Vitest suite doesn't have.
  mutate: ['src/lib/**/*.ts', '!src/lib/use-*.ts', '!src/lib/scroll-restoration.ts', '!src/lib/save-file.ts'],
  // pnpm doesn't hoist packages, so Stryker can't discover the runner by its glob.
  plugins: ['@stryker-mutator/vitest-runner'],
  reporters: ['clear-text', 'progress', 'html'],
  testRunner: 'vitest',
  // The run fails below `break`. It sits a couple of points under the measured score because timeouts vary between machines.
  thresholds: { break: 62, high: 80, low: 65 },
  // Stryker rewrites tsconfig paths with the TypeScript 5 JS API, which TypeScript 7 no longer has.
  // Every path in the tsconfigs stays inside the sandbox, so naming a file that doesn't exist skips the rewrite.
  tsconfigFile: 'stryker-no-tsconfig.json',
};
