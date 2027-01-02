# Cloudflare Pages hosting

PDF Internals Viewer is a static site hosted on Cloudflare Pages at https://pdfinternals.com, in the Pages project `pdf-internals-viewer`. Everything runs in the visitor's browser: there is no backend, database or server-side code, and PDFs are never uploaded.

## Deployment

Production deploys only from the `deploy` job in `.github/workflows/ci.yml`, after a merge to `main` and once `Checks passed` passes, so the `secrets`, `format`, `check` and `browsers` jobs have passed or `check` and `browsers` skipped because the pull request's run already tested the merged tree. Pull requests never deploy, and neither does a merge that only changes documentation, because `check` and `browsers` skip it (see [BROWSERS.md](BROWSERS.md#continuous-integration)). Never deploy manually, and never use `wrangler deploy`, which targets Workers rather than Pages.

The `check` job builds the site, runs the asset check on `dist/`, compares the [package notices](NOTICES.md#package-notices) with the installed packages and saves `dist/` as the `site` artefact on the workflow run. The `deploy` job downloads that artefact, runs the asset check and the native notice check on it again, and uploads it with Cloudflare's Direct Upload, so production gets the files `check` built without a second build.

When `changes` reports `reuse=true` (see [BROWSERS.md](BROWSERS.md#continuous-integration)), `deploy` instead downloads the `site` artefact of the newest successful `pull_request` run for the merged pull request's head commit and branch that recorded the tree now on `main`, by the artefact and run IDs that `changes` checked. The download fails if the file's SHA-256 differs from the digest GitHub recorded, and the asset and native notice checks then run on it as usual. That run's `check` job recorded the tree it built, and `changes` accepts the run only when that tree is the one on `main`, so the artefact is a build of the same files, made and tested by the same workflow. A run against another base uses that base's workflow and could record any tree, so `changes` also falls back when the pull request ever changed its base branch or when any other pull request contains its head commit, or did before a force-push. Reuse assumes `main` is never force-pushed, which the `Protect main` ruleset blocks. On a rewritten `main`, the parent and ancestry checks in `changes` no longer show that the pull request was up to date when it merged.

The `browsers` jobs run the browser tests against their own build of the same commit, made from the same lockfile. Every build in the workflow uses the exact Node version in `NODE_VERSION` at the top of `ci.yml`.

Cloudflare's alternative, Git integration, would rebuild every push in Cloudflare's own environment, needs Cloudflare's GitHub app on the repository and by default publishes a public preview of every branch. The project has no preview deployments. A Direct Upload project cannot be switched to Git integration in place.

The `deploy` job runs in the `production` GitHub environment. Its deployment branch rule allows only `main`, and it has no required reviewers, because every merge to `main` deploys. The job needs two secrets: `CLOUDFLARE_API_TOKEN`, an API token with the Account / Cloudflare Pages / Edit permission scoped to the hosting account, and `CLOUDFLARE_ACCOUNT_ID`. Store them as `production` environment secrets, so only jobs that pass the environment's branch rule can read them. The workflow passes them only to the step that runs `wrangler pages deploy`. The build, the dependency install and the checks run without them, and the deploy job installs dependencies with `--ignore-scripts`, so no package code runs before that step. Pull request runs never receive the secrets.

Each deployment serves only its own build, so the hashed files in `/assets/` from the previous build stop existing when a new one goes live. A tab opened before the deploy still runs the old build and fails the first time it loads a lazy part of it, such as the page preview, its PDFium worker and wasm, or page-text search. The app then offers a reload, which reopens a `?sample=` document. A local file has to be opened again.

A lost connection looks the same to the app, and there it offers to try again. To tell the two apart, it asks for its own main script. A missing file under `/assets/` gets a 404 with the site's HTML error page, so a 404 or anything that isn't JavaScript means the build is gone. Cloudflare can keep sending an old file from its cache after a deploy, so the request has a query string that no earlier request had. See `src/lib/app-files.ts`.

Rerunning an old `main` workflow run publishes that old commit again, so retry from the latest run. The `site` artefact is kept for 7 days, so after that, rerunning only the failed `deploy` job fails at the download. Rerun all jobs instead: `changes` then finds the pull request's artefact expired and runs every check and a new build. If a deploy fails to download or check a pull request's artefact, rerunning picks the same artefact again, so delete that artefact from the pull request's run first and then rerun all jobs.

`scripts/check-pages-assets.mjs` fails if the repository has a root `functions/` directory, because `wrangler pages deploy` would compile it into server-side Pages Functions.

## Analytics

Cloudflare Web Analytics is turned on in the Pages project's settings in the Cloudflare dashboard. Cloudflare adds its beacon script to each HTML page as it serves it, so the script is not in the repository or in `dist/`, and local builds and the browser tests run without it. The privacy page describes what the beacon collects; update it if this setting changes.

The beacon sends a page view when a page loads and each time the address changes through the History or Navigation API, and a web-vitals report when the reader leaves that address or hides the tab. Each report carries:

- The page address and the previous address, without the query or fragment, so `?sample=` names never reach Cloudflare. The document title is not sent.
- Load timings, JavaScript heap sizes, the browser engine and version, and the operating system version.
- Web vitals: time to first byte, first contentful paint, largest contentful paint, layout shift and the slowest interaction. The last three name an element with a selector built from its tag, `id` and classes. The largest paint also includes the element's area and, for an image, its address. The `id` values the app sets come from `useId` or a counter, never from a document.

The beacon has no setting that turns off element selectors or image addresses. Because it reports an image's address, every image the app makes from a PDF, such as a page preview or an image thumbnail, must use a `blob:` URL. A `blob:` address is random and carries nothing from the file. Chromium reports the first 100 characters of a `data:` address, which would include the image's dimensions and the start of its pixel data. `img-src` leaves out `data:` so the browser blocks any `data:` image that would break this rule.

With a page preview open, the largest paint can be the preview: the report then includes its random `blob:` address, its area and how long it took to draw, which vary with the document but contain none of it.

## Security headers

`public/_headers` sets the response headers. Cloudflare Pages applies them, and `wrangler pages dev` applies them locally. The Vite development and preview servers ignore the file. Every path gets these headers:

| Header                                             | Why                                                                                         |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `X-Content-Type-Options: nosniff`                  | Browsers use the declared content type instead of guessing it.                              |
| `Referrer-Policy: strict-origin-when-cross-origin` | Other sites see only the origin, never a full address.                                      |
| `Content-Security-Policy`                          | Limits what the pages can load and where they can connect. The directives are listed below. |
| `X-Frame-Options: DENY`                            | Stops other sites from framing the pages in older browsers that ignore `frame-ancestors`.   |
| `Cross-Origin-Opener-Policy: same-origin`          | A cross-origin page the site opens, or that opens the site, gets no handle to its window.   |
| `Strict-Transport-Security`                        | Browsers use HTTPS for the site and its subdomains for a year. Listed below.                |
| `Permissions-Policy`                               | Turns off browser features the site doesn't use. Listed below.                              |

`Strict-Transport-Security: max-age=31536000; includeSubDomains` has no `preload`, so the domain isn't in the browsers' built-in HSTS list and can leave HTTPS-only by sending a shorter `max-age`. Browsers ignore the header on plain HTTP, including `wrangler pages dev` on `http://127.0.0.1:8787`. If HSTS is also turned on in the Cloudflare dashboard (SSL/TLS, Edge Certificates, HTTP Strict Transport Security), keep it off or set it to the same value, so the two don't disagree.

`Permissions-Policy` sets these features to `()`, which blocks them for the site and for anything it might frame: `accelerometer`, `autoplay`, `bluetooth`, `camera`, `display-capture`, `encrypted-media`, `fullscreen`, `geolocation`, `gyroscope`, `hid`, `idle-detection`, `magnetometer`, `microphone`, `midi`, `payment`, `picture-in-picture`, `publickey-credentials-get`, `screen-wake-lock`, `serial`, `usb`, `xr-spatial-tracking` and `clipboard-read`. It keeps `clipboard-write=(self)`, because the hex view copies selected bytes and Copy as Markdown copies an object through the Clipboard API, and Chromium rejects those calls when the policy blocks `clipboard-write`. Chromium logs a console warning for a feature name it doesn't recognise, so add only names it knows. Playwright's Chromium, for example, doesn't recognise `web-share`. Firefox ignores the header.

The Content Security Policy also covers scripts and other assets, because a worker takes its policy from its own script's response.

| Directive                                                                    | Why                                                                                                                                                                                                                                                     |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `default-src 'self'`                                                         | Anything not listed below loads only from the site.                                                                                                                                                                                                     |
| `script-src 'self' 'wasm-unsafe-eval' https://static.cloudflareinsights.com` | The bundle, `theme.js` and the Cloudflare Web Analytics beacon. PDFium compiles WebAssembly, which needs `'wasm-unsafe-eval'`. Nothing uses `eval`.                                                                                                     |
| `style-src 'self'`                                                           | The built stylesheet only. React sets inline styles through the DOM, which the policy allows. Base UI would add `<style>` tags, so the app turns them off with `CSPProvider disableStyleElements`.                                                      |
| `img-src 'self' blob:`                                                       | Page previews and image thumbnails are `blob:` URLs. The pages use no `data:` images, so the policy blocks them (see [Analytics](#analytics)).                                                                                                          |
| `font-src 'self'`                                                            | The bundled Geist font.                                                                                                                                                                                                                                 |
| `connect-src 'self' https://cloudflareinsights.com`                          | Samples and the PDFium `.wasm` file come from the site. The beacon posts to `https://cloudflareinsights.com/cdn-cgi/rum`, or to the site's own `/cdn-cgi/rum` if Cloudflare configures it that way. Scripts can't fetch from or send to any other host. |
| `worker-src 'self'`                                                          | The parser, image and PDFium workers load from `/assets/`, not from `blob:` URLs.                                                                                                                                                                       |
| `object-src 'none'`                                                          | No plugins.                                                                                                                                                                                                                                             |
| `base-uri 'none'`                                                            | An injected `<base>` tag can't redirect relative URLs.                                                                                                                                                                                                  |
| `form-action 'none'`                                                         | Forms are handled in the page and never submit.                                                                                                                                                                                                         |
| `frame-ancestors 'none'`                                                     | No site, this one included, can frame the pages.                                                                                                                                                                                                        |

Browsers neither run the JSON-LD `<script type="application/ld+json">` block on each page nor check it against the policy. The site sends no `Cross-Origin-Embedder-Policy`: nothing needs cross-origin isolation, and turning it on would also enable high-resolution timers and `SharedArrayBuffer`. It sends no `Cross-Origin-Resource-Policy` either, because every file it serves is public.

Cloudflare injects the beacon only in production, so local runs and the browser tests don't load it. The allowed host and endpoint are the ones in the injected tag and in `beacon.min.js`. If Cloudflare moves either one, the browser blocks the beacon and analytics stop counting, but the site keeps working.

The browser tests check these headers and fail on any policy violation while they use the site (see [BROWSERS.md](BROWSERS.md#what-the-suite-covers)). They run only against `wrangler pages dev` or `PLAYWRIGHT_BASE_URL`.

### After changing the headers

Cloudflare caches scripts, stylesheets, samples and other static files together with the headers they were served with, and a deploy doesn't refresh files whose content is unchanged. Until the cache is cleared, those files, the workers included, keep the old headers. Pages aren't cached, so they change straight away. After a deploy that changes `public/_headers`, purge the cache in the Cloudflare dashboard: pdfinternals.com, Caching, Configuration, Purge Everything. Then check that a page and a worker both send the new headers, for example with `curl -sI` on `/` and on `/assets/pdf.worker-<hash>.js`, or run the policy tests against production:

```sh
PLAYWRIGHT_BASE_URL=https://pdfinternals.com pnpm exec playwright test -g policy --browser=all
```

The tests record page views in Web Analytics. Also check the browser console on https://pdfinternals.com for policy errors, and that the beacon's request to `cloudflareinsights.com/cdn-cgi/rum` returns 204.

A purge doesn't reach visitors' browsers, which cache `/assets/*` with its headers for a year. A returning visitor gets a changed policy in a worker only once that worker's file, and so its hash, changes.

## security.txt

`public/.well-known/security.txt` follows RFC 9116 and is served at https://pdfinternals.com/.well-known/security.txt. Its `Contact` is the repository's GitHub private vulnerability reporting form, the same one `SECURITY.md` names, and it lists no email address. `scripts/check-pages-assets.mjs` rejects hidden files and folders in the upload except `.well-known` at the root of `dist/`. CI uploads the build artifact with `include-hidden-files`, because `actions/upload-artifact` leaves out `.well-known/` otherwise and the deploy job then fails.

RFC 9116 requires an `Expires` field, and readers should treat the file as stale after that date. The current one is 2027-12-17. Before then, set it to a date no more than a year ahead. The browser test that checks the file starts failing 30 days before that date.

## Checking locally

After `pnpm run build`:

```sh
# Serve dist/ with the local Pages runtime on http://127.0.0.1:8787
pnpm run preview:cloudflare

# Run the browser suite against a fresh local Pages server, as CI does
PLAYWRIGHT_CLOUDFLARE=1 pnpm run test:e2e --browser=all
```
