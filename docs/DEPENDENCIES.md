# Dependencies

## Tech stack

| Area           | Packages                                                                                                        |
| -------------- | --------------------------------------------------------------------------------------------------------------- |
| App            | React 19, Vite 8, TypeScript 7                                                                                  |
| UI             | Tailwind CSS 4, shadcn/ui components on Base UI, Lucide icons, Geist font                                       |
| PDF inspection | `@libpdf/core` 0.5.4, pinned exactly                                                                            |
| Page preview   | `@embedpdf/engine` 3.6.0 (PDFium compiled to WebAssembly), pinned exactly                                       |
| Tests          | Vitest, Playwright, StrykerJS for [mutation testing](MUTATION.md)                                               |
| Sample PDFs    | `pako` 3.0.3 for the Flate streams in the sample PDFs, pinned exactly                                           |
| Code quality   | Oxlint, Oxfmt, React Doctor, Husky for the pre-commit and commit-msg hooks, lint-staged for the pre-commit hook |
| Lint plugins   | `@stylistic/eslint-plugin` 6.0.1, loaded through Oxlint's `jsPlugins`, pinned exactly                           |
| Hosting        | Wrangler 4.173.1 for Cloudflare Pages, pinned exactly                                                           |

Upgrading a package that ships in the app, or Vite or Rolldown, means [updating its notice](NOTICES.md#updating-package-notices), or CI fails.

These five packages are pinned exactly. The native notice check pins the EmbedPDF WebAssembly binary by hash, so upgrading `@embedpdf/engine` needs a [notice review](NOTICES.md#upgrading-embedpdf). The parser preparation script checks the `@libpdf/core` bundle by hash, so upgrading it needs the [instrumentation review](PARSER.md#instrumentation-and-reproducibility). Oxlint's JS plugin support is alpha and not covered by semver, so upgrade `@stylistic/eslint-plugin` on its own and check that `pnpm lint` still passes. Tests compare the thirteen samples in `public/samples/` byte for byte with their builders in `scripts/fixtures/`, so the `stream()` helpers in those builders compress with `pako` rather than Node's zlib, whose output depends on how Node was built. A Flate stream in a sample must go through one of them. Upgrading `pako` can change those bytes: regenerate the samples and check the diff.

## Package manager

Use pnpm 10.34.10 with Node.js 22.22.1 or later. `packageManager` in `package.json` pins it with the SHA-512 hash of its npm tarball, in the form Corepack writes, so Corepack refuses a pnpm download that doesn't match. `pnpm/action-setup` in CI reads only the version from that field and installs it from the npm registry. To upgrade pnpm, run `corepack use pnpm@<version>`, which writes the new version and hash. CI builds with the exact Node version in `NODE_VERSION` in `.github/workflows/ci.yml`. `pnpm-lock.yaml` is the only lockfile; CI installs with `pnpm install --frozen-lockfile`.

`pnpm-workspace.yaml` applies these settings whatever the user's own pnpm config says:

- `ignoreScripts: false` and `enablePrePostScripts: true` keep the project's own hooks running even when a user's global config disables scripts. The hooks generate the parser adapter and run the notice checks after each build. Dependency install scripts stay blocked, except the two packages allowed below.
- `strictDepBuilds: true` and `allowBuilds` allow install scripts only for Wrangler's esbuild 0.28.2 and workerd 1.20261208.1. pnpm doesn't run an unapproved script. It fails the install with `ERR_PNPM_IGNORED_BUILDS` and names the package and version. Each approval covers one exact version, so upgrading either package fails the install until the new version is approved. To approve it, read its install script, compare it with the approved version's, then update the version in `allowBuilds` and here. Don't approve a bare package name, because that covers every version. An install with `--ignore-scripts` skips this check, and so does a later install into the same `node_modules`, so delete `node_modules` to run the check again. Keep pnpm at 10.34.2 or later: earlier versions can pass the install when an approval names a version that isn't installed.
- `minimumReleaseAge: 10080` stops pnpm from resolving any version published less than 7 days ago. Compromised npm releases are usually found and pulled within a few days, and a week leaves a margin. pnpm checks the age whenever it resolves versions, so `pnpm add`, `pnpm update` or an install that changes the lockfile can fail on a young version, even one already in the lockfile. `pnpm install --frozen-lockfile` doesn't check it. Dependabot's npm updates use a matching 7-day `cooldown` in `.github/dependabot.yml`, so the version it proposes for a package is old enough. A new transitive dependency of that version can still be too young, and the cooldown doesn't apply to security updates. When a fix can't wait, add its exact version to `minimumReleaseAgeExclude`, and remove the entry once that version is older than the release age.
- `overrides` keeps three dev-only packages on patched versions: cross-spawn, minimatch and qs, all under Stryker. Each override names its parent's major version, so it stops applying when that parent moves to a new major version. Run `pnpm audit` after such an upgrade, and remove the override if nothing is flagged.

## Preparation scripts

`prepare:deps` runs `prepare:parser` (`scripts/prepare-parser.mjs`), which generates the LibPDF inspection adapter. The `postinstall`, `predev`, `prebuild`, `pretest`, `pretest:corpus` and `pretest:mutation` hooks call it. See [PARSER.md](PARSER.md).

The script checks the exact package version and SHA-256 hashes and refuses to run against anything it does not recognise. No install or build step modifies EmbedPDF or its dependencies. If you install with `--ignore-scripts`, run `pnpm run prepare:deps` afterwards.
