# Browser tests

The browser suite is a single Playwright file, `tests/e2e.spec.ts`, configured in `playwright.config.ts`. It runs in Chromium, Firefox and WebKit; choose engines with `--browser=chromium`, `--browser=firefox`, `--browser=webkit` or `--browser=all`. Playwright's WebKit is the engine Safari is built on, not the Safari application, and nothing runs on iOS or iPadOS.

Every engine uses Playwright's Desktop Chrome device settings with a 1440 × 1000 viewport. Many tests resize the page to phone or tablet widths, such as 390 × 844, for their mobile checks. Each test has 45 seconds, and each assertion waits up to 12 seconds.

## What the suite covers

- Opening documents: the home page, its starter samples and the invoice sample, drag and drop, uploading and replacing files, cancelling a slow open, failed sample downloads, parse failures, and encrypted PDFs with and without a password.
- Navigation: following references, Back and Forward history across sections and exact byte ranges, and restoring inspector tabs, hex-pane positions and list scroll positions.
- Inspection: raw and decoded streams, `TJ` explanations, compressed-object provenance, hex offsets and keyboard controls, exploration trails, cyclic references, the page tree, the Issues panel and the Actions panel.
- Search: key, hex and page-text search, result stepping, preview highlights that follow rotation and zoom, and the results popover at several widths.
- Resources: fonts, image thumbnails, PNG and JPEG export, and attachment and embedded-font downloads.
- Bookmarks, notes and comparison, including blocked browser storage and synchronisation between two tabs.
- The local EmbedPDF preview, which must make no external requests and raise no runtime errors, and must keep each render within its pixel budget.
- The security headers from `public/_headers`, `security.txt`, copying from the hex view under the Permissions-Policy, and no Content Security Policy violation while walking every public page, opening every sample, rendering a preview, searching page text, exporting an image and downloading an attachment. These run only against `wrangler pages dev` or `PLAYWRIGHT_BASE_URL`.
- Public pages: reading them with JavaScript disabled, grouped navigation, sample links, the worked examples, and keeping the open PDF while moving between content pages.
- Appearance: the theme button, persistence, blocked storage and syncing between tabs.
- Narrow screens: pane navigation without horizontal overflow, and compact headers.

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

The Checks workflow in `.github/workflows/ci.yml` runs once for each pull request update and for each push to `main`. Its `changes` job lists the files changed by the pull request, or on `main` every file changed since the last successful run, so a merge whose run failed or was cancelled is still tested and deployed by the next one. When every one is markdown outside `public/` and `src/`, under `docs/` or under `.github/ISSUE_TEMPLATE/`, or is `LICENSE`, the `check`, `browsers` and `deploy` jobs skip. Any other file, or a diff the job cannot compute, runs everything. Later jobs skip only when `changes` explicitly reports a documentation-only change, so a missing or empty result also runs everything. The job prints the changed file names with workflow commands stopped, so a file name such as `::add-mask::true` can't change its outputs. The `secrets` scan and the `format` job, which runs `pnpm format:check`, always run.

The `Checks passed` job is the required status check for `main`. It fails if `secrets`, `changes`, `format`, `check` or any `browsers` entry fails or is cancelled, if `secrets`, `changes` or `format` skips, or if `check` or `browsers` skips without a documentation-only result from `changes`. Add new required jobs to its `needs` list. `deploy` is not in it, because it runs only on `main` after those jobs pass.

A pull request runs the workflows from its own branch, so it could change or remove the jobs that gate it, `Checks passed` included. The repository requires approval to run workflows from every outside contributor (the `all_external_contributors` fork pull request policy). A fork's pull request runs no workflows, required checks included, until the maintainer approves the run, so it can't merge before then. Read the pull request's whole diff before approving the run, especially `.github/workflows/`, `scripts/` and `package.json`, because an approved run executes the pull request's copy of each. If a later push asks for approval again, read what changed since the last one. To confirm the setting, run `gh api repos/antonsamper/pdf-internals-viewer/actions/permissions/fork-pr-contributor-approval`.

Dependabot's pull requests come from branches in this repository, so their workflows run without that approval. Its GitHub Actions updates and Playwright upgrades change `.github/workflows/`: read the workflow diff before merging them. `.github/CODEOWNERS` makes the maintainer the code owner of `.github/workflows/` and of the CODEOWNERS file, so GitHub asks for their review on pull requests that change them. No ruleset requires that review.

The `browsers` job in `.github/workflows/ci.yml` starts alongside the `check` job. It has two matrix entries per engine, each running half of the suite, and a failing entry does not cancel the others. Each entry runs in the official Playwright container image for Ubuntu 26.04 (`mcr.microsoft.com/playwright:v<version>-resolute`), which ships all three engines and the system packages they need, so the job downloads no browsers or Ubuntu packages. The `container.image` line in the `browsers` job pins the image by the digest of its multi-arch index, so a re-pushed tag can't change what runs. The `changes` job reads the `@playwright/test` version in `pnpm-lock.yaml` and fails if the lockfile lists more than one version, if the image line isn't in the `<tag>@sha256:<digest>` form, or if the image tag names a different version. A Playwright upgrade therefore fails CI until the image is updated, as described below. An entry that runs longer than 20 minutes is cancelled. Each entry:

1. installs dependencies with `pnpm install --frozen-lockfile`;
2. runs `pnpm run build`;
3. runs its half of the suite for that engine with `--shard=<1 or 2>/2` and `PLAYWRIGHT_CLOUDFLARE=1`, against the built site in the local Pages runtime;
4. on the first shard only, runs **Verify parser in native development workers**, a subset against the Vite development server:

   ```sh
   pnpm run test:e2e --browser=<engine> --grep 'follows page references|uploads and replaces|distinguishes compressed'
   ```

   The development server loads the parser worker as an unbundled module worker. This step checks that the generated parser adapter and its prebundled dependencies work there as well as in the production bundle.

`CI` is set on GitHub runners, so neither step reuses an existing server. On CI, Playwright retries a failed test once and records a trace on that retry, so passing tests skip the cost of tracing. A test that passes only on its retry still fails the run. When an entry fails, the job uploads its `test-results/` folder, with the screenshots and traces, as the `playwright-<engine>-<shard>` artefact on the workflow run. Production deploys only after all three engines pass; see [HOSTING.md](HOSTING.md).

### Upgrading Playwright

Dependabot raises `@playwright/test` with the other npm packages, but it doesn't update the image line. The upgrade pull request fails in the `changes` job with a message naming both versions. To fix it:

1. Get the digest of the new image's multi-arch index:

   ```sh
   docker buildx imagetools inspect mcr.microsoft.com/playwright:v<version>-resolute
   ```

   Use the `Digest:` line at the top, not the digest of one platform's manifest listed below it.

2. Set the `image:` line of the `browsers` job in `.github/workflows/ci.yml` to `mcr.microsoft.com/playwright:v<version>-resolute@sha256:<digest>`.

The `changes` job checks the version in the tag but can't tell whether the digest belongs to that tag, so copy it from the command above. The **Initialize containers** step of each `browsers` entry logs the reference it pulled.
