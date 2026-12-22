# Third-party notices

The project's own code is licensed under the Apache License 2.0. Dependency licences stay separate.

The page preview ships PDFium compiled to WebAssembly by EmbedPDF. That binary contains code from many native libraries (FreeType, HarfBuzz, ICU, libjpeg, Skia and others), but the supplier publishes no consolidated notice bundle for them. The project keeps its own notice inventory instead, reviewed against the exact sources and toolchain used to build the installed WASM. It covers every component in those sources, including ones that may not be linked into the binary.

The app also ships JavaScript, CSS and font packages from npm, and small helpers that Vite and Rolldown add to the JavaScript. The notices give the version and licence text of each package, including those two.

## What is distributed

- `public/THIRD-PARTY-NOTICES.txt`: all notices in one file, linked from the limitations page.
- `public/licenses/`: the individual licence texts, the native notice bundle (`embedpdf-native-notices.txt`) and the provenance records.
- `public/licenses/notice-sources.json`: the npm packages, with a hash for each licence file as the package publishes it.
- `public/licenses/native-notice-manifest.json`: the reviewed components, a hash for every notice file, and the exact WASM hash the inventory applies to.
- `public/licenses/embedpdf-runtime-provenance.json`: the commits, releases and archive hashes that tie the installed WASM to its sources.

These files are kept byte for byte as published. `.gitattributes` stops Git changing their line endings or whitespace, because the checks below pin their hashes.

## Checks

There are two checks: one for the native code in the WASM, and one for the npm packages.

### Native notices

`pnpm run check:native-notices` fails if the installed WASM hash differs from the manifest, if any notice file's hash has changed, or if `THIRD-PARTY-NOTICES.txt` is missing part of the native bundle. Every production build runs it with `--dist`, which also checks the copies in `dist/`, and the CI `deploy` job runs it with `--dist` on the downloaded build before publishing.

### Package notices

`pnpm run check:package-notices` compares the notices with the installed packages. It fails when:

- a package in the shipped app is missing from the notices, or listed at another version
- an installed licence file differs from the text in the notices, or a package has added one that says something new
- the notices list a package the app no longer ships
- `notice-sources.json` disagrees with the installed packages

The CI `check` job runs it on every change that can touch a dependency, and `Checks passed` needs that job. It isn't part of `pnpm run build`.

The check finds the shipped packages itself. It runs the production build in memory and takes the package behind every module, worker, font and other asset in the output, and behind every stylesheet Tailwind and Vite read. It then adds the packages those declare as dependencies, because a package can publish files with its dependencies already bundled in, as EmbedPDF does with its workers. Some of the packages added this way may not end up in the app. Other build tools aren't in the output, so they aren't reported. If the check can't tell where an output file or a generated module came from, it fails. It also fails if a stylesheet uses Tailwind's `@plugin` or `@config`, because it can't trace the packages those load.

Vite and Rolldown write some of the output themselves: Vite's preload helper and module preload polyfill, and Rolldown's runtime. The check knows these helpers by name, and when any of them is in the output it needs notices for both packages, because Rolldown's binary holds the code of Vite's polyfill. It leaves out the dependencies of both, which only run during the build.

- Vite's `LICENSE.md` starts with Vite's own licence and then lists the licences of the packages bundled into Vite's Node files. The app ships none of those, and the list changes in many releases, so the notices and the check stop at its `# Licenses of bundled dependencies` heading. If that heading changes, the check compares the whole file and fails. `notice-sources.json` still has the hash of the whole file.
- The notices include Rolldown's `THIRD-PARTY-LICENSE` in full. Rolldown's runtime is based on esbuild's, and that file has esbuild's licence.

It can't see:

- code a package has bundled into its own files without declaring the dependency
- code copied into this repository, such as the shadcn/ui components and styles, or files in `public/`
- the native libraries inside the WASM, which the native check covers
- packages used only to prerender the static pages
- code that Vite or Rolldown copied from another project into a helper. Vite's module preload polyfill is adapted from `es-module-shims`, and neither package publishes that licence, so its section in the notices is kept by hand
- code a build plugin adds to a file that already exists
- new licence files in a package's subfolders, because it looks only at the top level and at files the notices already name

## Updating package notices

A dependency update fails the package check until the notices are updated, and that includes Dependabot's pull requests. The failure names each package, the installed and listed versions, and the edits to make.

1. Check out the branch and run `pnpm install --frozen-lockfile`, then `pnpm run check:package-notices`.
2. If a licence text has changed, read the new one and decide whether the project can still ship the package.
3. Make the edits from the message in `public/THIRD-PARTY-NOTICES.txt` and `public/licenses/notice-sources.json`. Copy licence texts exactly, with LF line endings. For Vite, copy only the part the message names. A section can cover several packages when their texts are identical. If a package publishes no licence file, use the text from its repository at that version, with the text's `https://` address in the heading instead of a file name. The next version needs the same review again.
4. Add the packages and the date to the inventory note at the top of `public/THIRD-PARTY-NOTICES.txt`.
5. Run `pnpm run check:package-notices` again, and push the changes to the same pull request.

An EmbedPDF upgrade needs the steps below as well.

## Upgrading EmbedPDF

Any change to EmbedPDF, its PDFium fork, its toolchain or the WASM needs a fresh notice review. The check fails until it is done.

1. Identify the new runtime commit, static-library release, payload and Emscripten commit, and update `public/licenses/embedpdf-runtime-provenance.json`.
2. Gather the notice texts for the new revisions, update `public/licenses/native/`, the provenance indexes and `public/licenses/embedpdf-native-notices.txt`, and include the bundle in `public/THIRD-PARTY-NOTICES.txt`.
3. Update `public/licenses/native-notice-manifest.json`: components, file hashes, `wasmSha256`, `runtimeCommit`, `emscriptenCommit` and `bundleSha256`.
4. Run `pnpm run check:native-notices`, `pnpm run check:package-notices` and `pnpm run build`, then the browser tests.
