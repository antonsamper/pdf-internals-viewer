# Browser tests

The browser suite is a single Playwright file, `tests/e2e.spec.ts`, configured in `playwright.config.ts`. It runs in Chromium, Firefox and WebKit; choose engines with `--browser=chromium`, `--browser=firefox`, `--browser=webkit` or `--browser=all`. Playwright's WebKit is the engine Safari is built on, not the Safari application, and nothing runs on iOS or iPadOS.

Every engine uses Playwright's Desktop Chrome device settings with a 1440 × 1000 viewport. Many tests resize the page to phone or tablet widths, such as 390 × 844, for their mobile checks. Each test has 45 seconds, and each assertion waits up to 12 seconds.

## What the suite covers

- Opening documents: the home page, its starter samples and the invoice sample, drag and drop, uploading and replacing files, keeping the open PDF when the next file is empty, too large, unreadable or not a PDF, cancelling a slow open, leaving for a public page while a sample opens, failed sample downloads, parse failures, and encrypted PDFs with and without a password. Tests of what is announced watch the page's live regions for changes; none uses a screen reader.
- Navigation: following references, Back and Forward history across sections and exact byte ranges, and restoring inspector tabs, hex-pane positions and list scroll positions. The browser's own Back and Forward are checked against the workspace's, also when both are pressed quickly, when the browser takes over a second to move, after another PDF opens and past the number of entries Chromium and Firefox keep. One case skips Firefox: a browser Back pressed soon after the browser dropped one of the app's moves. On CI the app undid that press, most likely because Firefox doesn't mark a Back from Playwright as the reader's. Firefox's own button hasn't been checked.
- Inspection: raw and decoded streams, `TJ` explanations, compressed-object provenance, hex offsets and keyboard controls, exploration trails, cyclic references, the page tree, the Issues panel and the Actions panel.
- Search: key, hex and page-text search, result stepping, preview highlights that follow rotation and zoom, and the results popover at several widths.
- Resources: fonts, image thumbnails, PNG and JPEG export, and attachment and embedded-font downloads.
- Saved places, notes and comparison, including blocked browser storage and synchronisation between two tabs.
- The local EmbedPDF preview, which must make no external requests and raise no runtime errors, and must keep each render within its pixel budget.
- Lost connections and removed releases: trying the page preview and page-text search again after each of their files fails to load, and the reload that is offered once a deploy has removed the files. Playwright's browsers are recent, so these tests don't show how Firefox before 155 remembers a failed import.
- The security headers from `public/_headers`, `security.txt`, copying from the hex view under the Permissions-Policy, and no Content Security Policy violation while walking every public page, opening every sample, rendering a preview, searching page text, exporting an image and downloading an attachment. These run only against `wrangler pages dev` or `PLAYWRIGHT_BASE_URL`.
- Public pages: reading them with JavaScript disabled, grouped navigation, sample links, the worked examples, keeping the open PDF while moving between content pages, keeping keyboard focus when a resize swaps the navigation, and keeping the scroll position while tabbing through the header.
- Appearance: the theme button, persistence, blocked storage and syncing between tabs.
- Narrow screens: pane navigation without horizontal overflow, and compact headers.
- Short windows: the room the page preview gets, its controls, and keeping the page, zoom, place and focus when the height changes.
- Touch: dragging the pane dividers, scrolling the views beside them and pinch zoom on every pane, on wide and narrow screens. Playwright can only tap, so these tests send touches through Chromium's own protocol and skip Firefox and WebKit, which only check that the divider is what a touch beside it lands on and that no `touch-action` on a pane rules out zooming.

## Server modes

`playwright.config.ts` picks the server from environment variables:

| Mode                        | Server                                                    | Address                 |
| --------------------------- | --------------------------------------------------------- | ----------------------- |
| Default                     | `pnpm run dev` (Vite development server)                  | `http://127.0.0.1:9500` |
| `PLAYWRIGHT_PREVIEW=1`      | `pnpm run preview` (Vite preview of `dist/`)              | `http://127.0.0.1:9500` |
| `PLAYWRIGHT_CLOUDFLARE=1`   | `pnpm exec wrangler pages dev dist` (local Pages runtime) | `http://127.0.0.1:8787` |
| `PLAYWRIGHT_BASE_URL=<url>` | None; tests use the given site                            | `<url>`                 |

The preview and Cloudflare modes serve `dist/`, so run `pnpm run build` first. `PLAYWRIGHT_BASE_URL` takes precedence over the other variables and is the way to test a separately running server or production.

The test `prerenders home and About for readers without JavaScript` is skipped in the default development mode, because the development server does not serve prerendered HTML for those routes. It runs in the other three modes.

## Running locally

```sh
pnpm run build
pnpm exec playwright install chromium firefox webkit

# All engines against a local Pages server, as CI does
PLAYWRIGHT_CLOUDFLARE=1 pnpm run test:e2e --browser=all

# One engine against the Vite preview of dist/
PLAYWRIGHT_PREVIEW=1 pnpm run test:e2e --browser=webkit

# Production
PLAYWRIGHT_BASE_URL=https://pdfinternals.com pnpm run test:e2e --browser=all
```

The development and preview servers use port 9500. Stop any server already listening on that port before a default or preview run. Outside CI (when `CI` is unset), Playwright reuses whatever answers on that port. A development server left running would then be tested in place of the preview build, without any warning. Cloudflare mode never reuses a server: it always starts its own Wrangler process and stops it afterwards, and it fails to start if port 8787 is already in use.

Tests run with four workers and `fullyParallel`, locally and in CI. Use `--workers=1` for serial debugging or `--workers=N` to change concurrency.

By default, pressing Tab in WebKit on macOS skips native buttons, so a test that tabs to one passes on Linux and fails on a Mac. Call `tabToNextControl` in `tests/e2e.spec.ts` instead: it presses Option+Tab there and Tab everywhere else.

Tests that take screenshots write them to `.context/<browser>/`, one directory per engine, so `--browser=all` runs do not overwrite each other. Playwright keeps a screenshot for each failed test under `test-results/`. Locally it records no trace unless you pass `--trace on`; open one with `pnpm exec playwright show-trace <path-to-trace.zip>`. Both directories are gitignored.

## Continuous integration

The Checks workflow in `.github/workflows/ci.yml` runs once for each pull request update and for each push to `main`. A new push to a pull request cancels that pull request's run if it is still going. A newer push never cancels a run on `main` that has started, so production uploads never overlap. A run still waiting for the previous one is replaced by a newer push, and the newer run deploys its commits too. The `changes` job lists the files changed by the pull request, or on `main` every file changed since the last successful run, so a merge whose run failed or was cancelled is still tested and deployed by the next one. When every one is markdown outside `public/` and `src/`, under `docs/` or under `.github/ISSUE_TEMPLATE/`, or is `LICENSE`, the `check`, `browsers` and `deploy` jobs skip. Any other file, or a diff the job cannot compute, runs everything. Later jobs skip only when `changes` explicitly reports a documentation-only change, so a missing or empty result also runs everything. The job prints the changed file names with workflow commands stopped, so a file name such as `::add-mask::true` can't change its outputs. The `secrets` scan and the `format` job, which runs `pnpm format:check`, always run.

On `main`, `changes` also looks for a pull request run that already tested the merged code. The pushed commit must be the one GitHub recorded as the merge of a pull request from this repository, such as a squash merge or a rebase merge of a single commit. It must have one parent, its tree must match the pull request's head, and the parent must be an ancestor of the head. A pull request run builds GitHub's merge of the head into the pull request's base, and the `check` job records that tree in a `tested-tree-<tree>` artefact. `changes` takes the newest successful `pull_request` run of this workflow for the head whose recorded tree is the tree now on `main` and which has an unexpired `site` artefact with a SHA-256 digest. A run for the same head that tested a merge into another branch, or that has no record, doesn't count. Because such a run uses the other branch's workflow, `changes` also gives up on reuse when the pull request ever changed its base branch or when it finds another pull request that contains the head commit. It looks in GitHub's list of pull requests for the commit, in the commit search, and in the list of all pull requests, open or closed, from the same branch. The first list leaves out pull requests closed without merging. In the last, only the ones whose head is that commit count, because branch names get reused. None of the three finds a pull request whose branch was force-pushed away from the commit. For each other pull request from the branch, `changes` therefore reads the force-push events and gives up on reuse if a replaced commit is the head commit or descends from it. `changes` reports `reuse=true` with the run and artefact IDs, `check` and `browsers` skip, and `deploy` publishes that artefact (see [HOSTING.md](HOSTING.md#deployment)). A merge from a fork, a pull request that was behind `main` when it merged, an expired artefact or an API error runs every job as before, and later jobs skip for reuse only on an explicit `reuse=true`.

The `Checks passed` job is the required status check for `main`. It fails if `secrets`, `changes`, `format`, `check` or any `browsers` entry fails or is cancelled, if `secrets`, `changes` or `format` skips, or if `check` or `browsers` skips without a documentation-only result or, on `main`, a `reuse=true` result from `changes`. Its message lists failed jobs before the ones they stopped. Add new required jobs to its `needs` list. Make `check` and `browsers` wait for a new quick job, and give a new long one a stop job, described below. `deploy` is not in the list, because it runs only on `main` after `Checks passed` passes.

When a required job fails, the rest of the run stops, on pull requests and on `main`. `check` and `browsers` wait for `secrets`, `changes` and `format`, which take seconds, and skip if one of them fails. `check` and `browsers` run side by side, and each has a stop job, such as `Stop if check fails`, which skips unless that job failed and otherwise cancels the run. It starts once the failed job has finished, so that job keeps its logs and uploaded files. A stop job needs a runner, so when the account's limit on concurrent jobs is reached, it waits its turn. `Checks passed` still runs in a cancelled run and fails, so nothing deploys. GitHub shows a run that a stop job cancelled as cancelled, on `main` too, so the required check is what says it failed. Build reuse accepts only successful runs, so it never takes a stopped run's build. To run the stopped jobs again without a new push, use **Re-run failed jobs** on the run, which runs the cancelled jobs again too. Rerunning only one `browsers` entry isn't enough: the entries that were cancelled still count, so `Checks passed` fails until each one has passed. Cancelling a run needs the `actions: write` permission, which any step in a job could use, so only the stop jobs have it, and they run no code from the repository. A pull request from a fork gets a read-only token, so its stop jobs can't cancel anything: if `check` fails there, `browsers` runs to the end before `Checks passed` fails, and the other way round.

A pull request runs the workflows from its own branch, so it could change or remove the jobs that gate it, `Checks passed` included. The repository requires approval to run workflows from every outside contributor (the `all_external_contributors` fork pull request policy). A fork's pull request runs no workflows, required checks included, until the maintainer approves the run, so it can't merge before then. Read the pull request's whole diff before approving the run, especially `.github/workflows/`, `scripts/` and `package.json`, because an approved run executes the pull request's copy of each. If a later push asks for approval again, read what changed since the last one. To confirm the setting, run `gh api repos/antonsamper/pdf-internals-viewer/actions/permissions/fork-pr-contributor-approval`.

Dependabot's pull requests come from branches in this repository, so their workflows run without that approval. Its GitHub Actions updates and Playwright upgrades change `.github/workflows/`: read the workflow diff before merging them. `.github/CODEOWNERS` makes the maintainer the code owner of `.github/workflows/` and of the CODEOWNERS file, so GitHub asks for their review on pull requests that change them. No ruleset requires that review.

The `browsers` job in `.github/workflows/ci.yml` starts alongside the `check` job. Chromium has two matrix entries and Firefox and WebKit, which take longer, have three each. Each entry runs its share of that engine's suite, and the first entry to fail stops the others. An entry still runs its whole share after a test fails, so it reports every failure in that share. Playwright gives each shard of an engine the same number of tests, in file order, and the first shards take any remainder. It doesn't balance by time, so shard times differ with the tests each one gets. Each entry runs in the official Playwright container image for Ubuntu 26.04 (`mcr.microsoft.com/playwright:v<version>-resolute`), which ships all three engines and the system packages they need, so the job downloads no browsers or Ubuntu packages. The `container.image` line in the `browsers` job pins the image by the digest of its multi-arch index, so a re-pushed tag can't change what runs. The `changes` job reads the `@playwright/test` version in `pnpm-lock.yaml` and fails if the lockfile lists more than one version, if the image line isn't in the `<tag>@sha256:<digest>` form, or if the image tag names a different version. A Playwright upgrade therefore fails CI until the image is updated, as described below. An entry that runs longer than 20 minutes is cancelled, which fails `Checks passed` but doesn't start the stop job. Each entry:

1. installs dependencies with `pnpm install --frozen-lockfile`;
2. runs `pnpm run build`;
3. runs its share of the suite for that engine with `--shard=<shard>/<shards>` and `PLAYWRIGHT_CLOUDFLARE=1`, against the built site in the local Pages runtime;
4. on the first shard only, runs **Verify parser in native development workers**, a subset against the Vite development server:

   ```sh
   pnpm run test:e2e --browser=<engine> --grep 'follows page references|uploads and replaces|distinguishes compressed'
   ```

   The development server loads the parser worker as an unbundled module worker. This step checks that the generated parser adapter and its prebundled dependencies work there as well as in the production bundle.

`CI` is set on GitHub runners, so neither step reuses an existing server. On CI, Playwright retries a failed test once and records a trace on that retry, so passing tests skip the cost of tracing. The "opens example" tests and the tests of the browser's Back and Forward also trace their first attempt in WebKit, and keep the trace if it fails. Opening a sample can stall there, and a Back can collide with the app's own move, and then work on the retry, whose trace doesn't show the fault. The "opens example" tests wait longer than the parser's 15-second limit, so a stuck parser worker fails the test with the app's own error. A PDF that is still opening after that has stalled in a step without a time limit, such as the hash that identifies its bookmarks. A test that passes only on its retry still fails the run. When an entry fails, the job uploads its `test-results/` folder, with the screenshots and traces, as the `playwright-<engine>-<shard>` artefact on the workflow run. Production deploys only after all three engines pass; see [HOSTING.md](HOSTING.md).

### Upgrading Playwright

Dependabot raises `@playwright/test` with the other npm packages, but it doesn't update the image line. The upgrade pull request fails in the `changes` job with a message naming both versions. To fix it:

1. Get the digest of the new image's multi-arch index:

   ```sh
   docker buildx imagetools inspect mcr.microsoft.com/playwright:v<version>-resolute
   ```

   Use the `Digest:` line at the top, not the digest of one platform's manifest listed below it.

2. Set the `image:` line of the `browsers` job in `.github/workflows/ci.yml` to `mcr.microsoft.com/playwright:v<version>-resolute@sha256:<digest>`.

The `changes` job checks the version in the tag but can't tell whether the digest belongs to that tag, so copy it from the command above. The **Initialize containers** step of each `browsers` entry logs the reference it pulled.
