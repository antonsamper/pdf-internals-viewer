# Cloudflare Pages hosting

PDF Internals Viewer is a static site hosted on Cloudflare Pages at https://pdfinternals.com, in the Pages project `pdf-internals-viewer`. Everything runs in the visitor's browser: there is no backend, database or server-side code, and PDFs are never uploaded.

## Deployment

Production deploys only from the `deploy` job in `.github/workflows/ci.yml`, after a merge to `main` and once the `secrets`, `check` and `browsers` jobs pass. Pull requests never deploy, and neither does a merge that only changes documentation, because `check` and `browsers` skip it (see [BROWSERS.md](BROWSERS.md#continuous-integration)). Never deploy manually, and never use `wrangler deploy`, which targets Workers rather than Pages.

The `check` job builds the site, runs the asset check on `dist/` and saves it as the `site` artefact on the workflow run. The `deploy` job downloads that artefact, runs the asset check and the native notice check on it again, and uploads it with Cloudflare's Direct Upload, so production gets the files `check` built without a second build. The `browsers` jobs run the browser tests against their own build of the same commit, made from the same lockfile. Every build in the workflow uses the exact Node version in `NODE_VERSION` at the top of `ci.yml`.

Cloudflare's alternative, Git integration, would rebuild every push in Cloudflare's own environment, needs Cloudflare's GitHub app on the repository and by default publishes a public preview of every branch. The project has no preview deployments. A Direct Upload project cannot be switched to Git integration in place.

The `deploy` job runs in the `production` GitHub environment. Its deployment branch rule allows only `main`, and it has no required reviewers, because every merge to `main` deploys. The job needs two secrets: `CLOUDFLARE_API_TOKEN`, an API token with the Account / Cloudflare Pages / Edit permission scoped to the hosting account, and `CLOUDFLARE_ACCOUNT_ID`. Store them as `production` environment secrets, so only jobs that pass the environment's branch rule can read them. The workflow passes them only to the step that runs `wrangler pages deploy`. The build, the dependency install and the checks run without them, and the deploy job installs dependencies with `--ignore-scripts`, so no package code runs before that step. Pull request runs never receive the secrets.

Rerunning an old `main` workflow run publishes that old commit again, so retry from the latest run. The `site` artefact is kept for 7 days, so after that, rerunning only the failed `deploy` job fails at the download; rerun all jobs instead.

`scripts/check-pages-assets.mjs` fails if the repository has a root `functions/` directory, because `wrangler pages deploy` would compile it into server-side Pages Functions.

## Analytics

Cloudflare Web Analytics is turned on in the Pages project's settings in the Cloudflare dashboard. Cloudflare adds its beacon script to each HTML page as it serves it, so the script is not in the repository or in `dist/`, and local builds and the browser tests run without it. The privacy page describes what the beacon collects; update it if this setting changes.

## Checking locally

After `pnpm run build`:

```sh
# Serve dist/ with the local Pages runtime on http://127.0.0.1:8787
pnpm run preview:cloudflare

# Run the browser suite against a fresh local Pages server, as CI does
PLAYWRIGHT_CLOUDFLARE=1 pnpm run test:e2e --browser=all
```
