# Mutation testing

[StrykerJS](https://stryker-mutator.io/docs/stryker-js/introduction/) checks whether the unit tests fail when the code's behaviour changes. It makes thousands of small edits (mutants) to the source, such as flipping a comparison or emptying a block, and runs the tests that cover each one. A mutant that makes a test fail is killed. A mutant the tests still pass with has survived, which usually means an assertion is missing or too loose.

## Running it

```sh
pnpm run test:mutation
```

A full run takes about 25 minutes on an 8-core laptop. It writes an HTML report to `reports/mutation/mutation.html` (gitignored) that lists each surviving mutant against its source line. To try a single file, pass `--mutate`:

```sh
pnpm run test:mutation --mutate src/lib/pdf/issues.ts
```

The threshold applies to whatever was mutated, so a single weak file exits with an error even when the full run would pass.

To reuse the result of your last local run, add `--incremental`. Stryker keeps it in `reports/stryker-incremental.json` (gitignored). Stryker alone misses some changes that CI catches, as [Incremental runs](#incremental-runs) explains, so add `--force` when in doubt.

## Scope

`stryker.config.mjs` mutates `src/lib/**/*.ts` and runs the Vitest suite. It leaves out components and the React hooks and DOM helpers in `src/lib`, because they need a browser and the Vitest suite runs in Node.

Under Stryker every branch is instrumented, so the heaviest walks run several times slower. While `STRYKER_MUTATOR_WORKER` is set, the default Vitest timeout rises from 30 to 60 seconds and the shared-`/Annots` test in `tests/document-actions.test.ts` skips its 5-second CPU budget and stops at 10,000 steps instead of 500,000. Tests that set their own timeout, such as the 30-second parser tests, keep it. Normal runs keep every limit.

Stryker stops testing a mutant at the first test that fails. Vitest normally runs the slowest test files first, so `vitest.config.ts` reverses that under Stryker: files that failed for the last mutant come first, then the rest from quickest to slowest. Every file still runs for a mutant that survives, so a slow test costs the most on static mutants, which run every test file that imports their module.

To check that code runs in linear time, use `growth` from `tests/growth.ts` instead of a time limit. It compares the CPU time for one input with the time for an input four times the size. Instrumentation slows both, so the check gives the same answer under Stryker as in a normal run.

## Score and threshold

The run fails when the score drops below `thresholds.break` in `stryker.config.mjs`. Set it to a whole number no more than 2 points under the latest full score. Timeouts vary between machines, so it doesn't sit right at the score. Raise it as the tests improve. Mutants in files with no unit tests count as undetected, so they pull the score down until those files get tests.

## CI

The `Mutation testing` workflow runs daily at 05:00 UTC, on demand from the Actions tab, and on pull requests that change `stryker.config.mjs`, `vitest.config.ts`, `scripts/mutation-baseline.mjs` or the workflow itself. It uploads the HTML report as the `mutation-report` artefact. It isn't part of the required checks, so it never blocks a merge or a deploy. Runs on the same branch queue rather than cancel each other.

## Incremental runs

A CI run starts from the result the last run saved and tests only the mutants a change could affect. A run with nothing to re-test takes a few minutes. A full one takes about 3.5 hours. One that reaches the time limit continues in the next run, as [Time limit](#time-limit) explains.

In each run:

1. `node scripts/mutation-baseline.mjs fingerprint` hashes the inputs Stryker can't diff:
   - the Stryker, Vitest and TypeScript configs and `pnpm-workspace.yaml`
   - everything under `scripts/fixtures/` and `public/samples/`, which tests read from disk
   - the files under `tests/` that aren't test files, and `src/index.css`
   - the files the tests import that Stryker doesn't mutate, found by following imports from the test files and the Stryker and Vitest configs, including the parser adapter that `prepare:deps` generates in `src/generated/`. An import the script can't resolve stops the run, so nothing drops out of the fingerprint unnoticed.
   - the `type`, `exports` and `imports` fields and the `test:mutation` scripts in `package.json`, and the Node version
   - the installed versions of the packages those files import, of Vitest, Vite and Stryker, and of everything they depend on
2. The workflow restores the newest result saved under that fingerprint in the current month from the Actions cache. A pull request or branch looks at its own saved results first, then at those from `main`. When a fingerprinted input has changed, or the month has turned, nothing matches and the run tests every mutant. Updates to packages only the app or the tooling uses, such as UI libraries and lint tools, keep the saved result.
3. `node scripts/mutation-baseline.mjs prune` marks tests as changed in the saved result: every test in a test file that changed, and every test that covered or killed a mutant in a source file that changed. Stryker on its own treats a test as unchanged while the lines from its start to the next test's start are unchanged, so it misses an edit to a helper at the top of a test file or to other code the test runs.
4. Stryker records which tests run each mutant, but not which tests depend on a file with no mutants, such as a file of constants, or on code outside a file's functions, which runs when any test imports the file. When a file in the `mutate` scope changes and the edit doesn't sit inside a mutant within a function, `prune` marks every test as changed and the run comes close to a full one. That covers edits to constants, imports, re-exports and function signatures. It compares the files against the hashes of the `mutate` scope and the test files saved with the result in `reports/stryker-incremental-sources.json`.
5. A static mutant runs while its module loads, so no test covers it and Stryker would reuse its result whenever its own code is unchanged. When it marks any test as changed, or a test file is new or differs from the hash saved with the result, `prune` also removes the static mutants that weren't killed, so Stryker tests them again. Each one runs the whole suite, so this adds time to any run with changes.
6. `node scripts/mutation-baseline.mjs run` starts Stryker with `--incremental` and a time limit. It re-tests new mutants, mutants whose code changed, mutants killed by a test that changed, and surviving mutants that a new or changed test covers. It reuses every other result.
7. When Stryker ran and wrote a result, even an unfinished one or one below the threshold, the workflow saves it to the cache with the source hashes. If Stryker didn't run or left the restored file untouched, nothing is saved.

A change to a file most tests run, such as `src/lib/pdf/inspector.ts`, marks most tests as changed, so that run also comes close to a full one.

GitHub deletes a cache entry that hasn't been read for 7 days. The daily schedule keeps the saved result in use. If it lapses, the next run tests every mutant and saves a new result.

### Time limit

A full run takes about 3.5 hours on a GitHub runner, and the job has 5 hours. When GitHub cancels a job at its limit, it signals only the step's shell, so Stryker never hears of it, and the steps that save the result are skipped. The `run` command therefore interrupts Stryker after 285 minutes. Stryker then writes the mutants it has tested and exits.

A run stopped this way fails with "No mutation score" and says how many mutants have a result. It prints no score and uploads no report. The next run continues from the saved result, and the run that tests the last mutant gives the score for all of them.

The script marks such a result as unfinished. The mutants missing from it may be the only record that a test runs some piece of code, so when any file in the `mutate` scope has changed since, `prune` marks every test as changed. An edit to a test file still affects only that file's tests.

### Forcing a full run

Run the workflow from the Actions tab with "Test every mutant instead of reusing the last saved result" ticked, or with `gh workflow run mutation.yml -f full=true`. The run ignores the saved result and saves a fresh one. Force a full run:

- before you change `thresholds.break`, so the score you set it from doesn't include timeouts measured on earlier runners or kills by a flaky test
- after a change to a file the tests read from disk that the fingerprint doesn't list, such as a new fixture folder outside `tests/`, `scripts/fixtures/` and `public/samples/`
- when a reused result looks wrong, for example a mutant reported as killed that the tests no longer catch

## Configuration notes

- pnpm doesn't hoist packages, so the config lists `@stryker-mutator/vitest-runner` under `plugins` instead of relying on Stryker's discovery.
- `ignorePatterns` keeps `.env*` and `.dev.vars*` out of the `.stryker-tmp` copy, which a failed run leaves behind.
- Stryker rewrites tsconfig paths with the TypeScript 5 JavaScript API, which TypeScript 7 no longer has. Every path in the tsconfigs stays inside Stryker's sandbox, so the config names a tsconfig that doesn't exist and the rewrite is skipped.
- Keep Stryker options in `stryker.config.mjs` rather than on the workflow's command line. The fingerprint covers the config, so a changed option starts a full run.
- The Vitest runner requires the exact same version of `@stryker-mutator/core`, so Dependabot updates the `@stryker-mutator/*` packages as one group, for security updates too.
