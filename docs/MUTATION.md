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

## Scope

`stryker.config.mjs` mutates `src/lib/**/*.ts` and runs the Vitest suite. It leaves out components and the React hooks and DOM helpers in `src/lib`, because they need a browser and the Vitest suite runs in Node.

Under Stryker every branch is instrumented, so the heaviest walks run several times slower. While `STRYKER_MUTATOR_WORKER` is set, the default Vitest timeout rises from 5 to 60 seconds and the shared-`/Annots` test in `tests/document-actions.test.ts` skips its 5-second budget. Tests that set their own timeout, such as the 30-second parser tests, keep it. Normal runs keep every limit.

## Score and threshold

The run fails when the score drops below `thresholds.break` in `stryker.config.mjs`. Set it to a whole number no more than 2 points under the latest full score. Timeouts vary between machines, so it doesn't sit right at the score. Raise it as the tests improve. Mutants in files with no unit tests count as undetected, so they pull the score down until those files get tests.

## CI

The `Mutation testing` workflow runs every Monday, on demand from the Actions tab, and on pull requests that change `stryker.config.mjs`, `vitest.config.ts` or the workflow itself. It uploads the HTML report as the `mutation-report` artefact. It isn't part of the required checks, so it never blocks a merge or a deploy. Runs on the same branch queue rather than cancel each other.

## Configuration notes

- pnpm doesn't hoist packages, so the config lists `@stryker-mutator/vitest-runner` under `plugins` instead of relying on Stryker's discovery.
- `ignorePatterns` keeps `.env*` and `.dev.vars*` out of the `.stryker-tmp` copy, which a failed run leaves behind.
- Stryker rewrites tsconfig paths with the TypeScript 5 JavaScript API, which TypeScript 7 no longer has. Every path in the tsconfigs stays inside Stryker's sandbox, so the config names a tsconfig that doesn't exist and the rewrite is skipped.
- The Vitest runner requires the exact same version of `@stryker-mutator/core`, so Dependabot updates the `@stryker-mutator/*` packages as one group, for security updates too.
