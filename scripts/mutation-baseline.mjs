/**
 * Prepare a saved Stryker incremental result so the next run re-tests every mutant a change could affect, and run Stryker
 * with a time limit that leaves it time to save one.
 */
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// The packages that run the tests. Other dev tools, such as linters, can't change a result.
const TEST_TOOLS = ['@stryker-mutator/core', '@stryker-mutator/vitest-runner', 'vite', 'vitest'];

const normalise = function normalise(source) {
  return source.replace(/\r\n/g, '\n');
};

const readSource = function readSource(file) {
  return existsSync(file) ? readFileSync(file, 'utf8') : undefined;
};

const sourceHash = function sourceHash(source) {
  return source === undefined ? undefined : createHash('sha256').update(normalise(source)).digest('hex');
};

const changedEntries = function changedEntries(entries, read) {
  return Object.entries(entries ?? {})
    .filter(([file, { source }]) => {
      const current = read(file);

      return source === undefined || current === undefined || normalise(current) !== normalise(source);
    })
    .map(([, entry]) => {
      return entry;
    });
};

/**
 * The lines either side of the edits between two versions of a file, counting from 1 in the old version, and the
 * removed and added lines. Every change sits after line `after` and before line `before`.
 */
const editedRange = function editedRange(previous, current) {
  const old = normalise(previous).split('\n');
  const now = normalise(current).split('\n');
  let prefix = 0;
  let suffix = 0;

  while (prefix < Math.min(old.length, now.length) && old[prefix] === now[prefix]) {
    prefix += 1;
  }

  while (suffix < Math.min(old.length, now.length) - prefix && old.at(-1 - suffix) === now.at(-1 - suffix)) {
    suffix += 1;
  }

  return {
    after: prefix,
    before: old.length - suffix + 1,
    lines: [...old.slice(prefix, old.length - suffix), ...now.slice(prefix, now.length - suffix)],
  };
};

/**
 * A mutant that isn't static sits inside a function, and every test that runs that code covers it. An edit
 * inside one such mutant therefore only reaches the tests that cover the file's mutants. An edit anywhere else,
 * such as to module-level code, a constant, an import or a re-export, reaches every test that imports the file.
 */
const editStaysInFunctions = function editStaysInFunctions({ mutants, source }, current) {
  // Deleting a file means editing the files that import it, and those edits are checked in turn.
  if (current === undefined) {
    return true;
  }

  const { after, before, lines } = editedRange(source, current);

  // Oxfmt indents everything inside a function, so an unindented line is module-level code, even when the edit
  // also starts and ends inside one, as when a function is split in two around a new top-level statement.
  if (
    lines.some((line) => {
      return /^\S/.test(line);
    })
  ) {
    return false;
  }

  return mutants.some((mutant) => {
    return !mutant.static && mutant.location.start.line <= after && mutant.location.end.line >= before;
  });
};

/**
 * Stryker only stores files that have mutants, and it records which tests run each mutant, so it can't tell
 * which tests depend on a file without mutants or on code outside its functions.
 */
const changesReachEveryTest = function changesReachEveryTest(report, read, sources) {
  if (!sources?.mutate) {
    return true;
  }

  return Object.entries(sources.mutate).some(([file, hash]) => {
    const current = read(file);
    // An unfinished result lacks some of the file's mutants, so it can't show every test that runs the edited code.
    const entry = report.unfinished ? undefined : report.files?.[file];

    return sourceHash(current) !== hash && !(entry && editStaysInFunctions(entry, current));
  });
};

const staleTests = function staleTests(report, read) {
  const mutantTests = changedEntries(report.files, read).flatMap(({ mutants }) => {
    return mutants.flatMap((mutant) => {
      return [...(mutant.coveredBy ?? []), ...(mutant.killedBy ?? [])];
    });
  });
  const testFileTests = changedEntries(report.testFiles, read).flatMap(({ tests }) => {
    return tests.map((test) => {
      return test.id;
    });
  });

  return new Set([...mutantTests, ...testFileTests]);
};

const removeTests = function removeTests(report, stale) {
  let removed = 0;

  for (const testFile of Object.values(report.testFiles ?? {})) {
    const kept = testFile.tests.filter((test) => {
      return stale && !stale.has(test.id);
    });

    removed += testFile.tests.length - kept.length;
    testFile.tests = kept;
  }

  return removed;
};

/**
 * A static mutant runs while a module loads, so no test covers it and Stryker reuses its result unless its own
 * code changes. Only a Killed result depends on a test it can check. Removing the others makes them new mutants.
 */
const removeUncoveredStaticMutants = function removeUncoveredStaticMutants(report) {
  let removed = 0;

  for (const file of Object.values(report.files ?? {})) {
    const kept = file.mutants.filter((mutant) => {
      return !mutant.static || mutant.status === 'Killed';
    });

    removed += file.mutants.length - kept.length;
    file.mutants = kept;
  }

  return removed;
};

/**
 * Stryker reuses a test's result while the lines from its start to the next test's start are unchanged, and a
 * mutant's result while its own code is unchanged. A helper above the first test, or a change elsewhere in the
 * code a test runs, slips past that. Removing a test from the saved result makes Stryker treat it as new, so it
 * re-tests every mutant the test covers.
 *
 * Removes every test in a test file that changed, and every test that covered or killed a mutant in a mutated
 * file that changed. `sources` holds the hashes of the files in Stryker's `mutate` scope (`mutate`) and of the
 * test files (`tests`) when the result was saved. Every test is removed when `sources` is missing, or when a
 * file without mutants changed, a file changed outside its functions, or any file in the scope changed after a run
 * that stopped early. When any test is removed, or a file in `testFiles` is new or changed, static mutants that
 * weren't killed are removed too. Returns how many tests and mutants were removed.
 */
export const pruneBaseline = function pruneBaseline(report, sources, read = readSource, testFiles = []) {
  const everything = changesReachEveryTest(report, read, sources);
  const tests = removeTests(report, everything ? undefined : staleTests(report, read));
  // Stryker leaves test files whose tests cover no mutant out of the result, so compare with the saved hashes.
  const testsChanged = testFiles.some((file) => {
    return sourceHash(read(file)) !== sources?.tests?.[file];
  });
  const mutants = tests > 0 || testsChanged ? removeUncoveredStaticMutants(report) : 0;

  return { mutants, tests };
};

const strykerConfig = async function strykerConfig() {
  const { default: config } = await import(pathToFileURL(resolve('stryker.config.mjs')).href);

  return config;
};

const trackedFiles = function trackedFiles(pathspecs) {
  return execFileSync('git', ['ls-files', '-z', '--', ...pathspecs], { encoding: 'utf8' })
    .split('\0')
    .filter(Boolean)
    .toSorted();
};

const TEST_FILES = ':(glob)tests/**/*.test.ts';
const SELF = 'scripts/mutation-baseline.mjs';

/** The tracked files that Stryker's `mutate` patterns select. */
export const mutateFiles = async function mutateFiles() {
  const { mutate } = await strykerConfig();

  return trackedFiles(
    mutate.map((pattern) => {
      return pattern.startsWith('!') ? `:(exclude,glob)${pattern.slice(1)}` : `:(glob)${pattern}`;
    })
  );
};

const hashes = function hashes(files) {
  return Object.fromEntries(
    files.map((file) => {
      return [file, sourceHash(readSource(file))];
    })
  );
};

/** Hashes the files in Stryker's `mutate` scope and the test files, for `pruneBaseline` to compare against. */
export const sourceHashes = async function sourceHashes() {
  return { mutate: hashes(await mutateFiles()), tests: hashes(trackedFiles([TEST_FILES])) };
};

const packageDirectories = function packageDirectories(modules) {
  return readdirSync(modules)
    .filter((entry) => {
      return !entry.startsWith('.');
    })
    .flatMap((entry) => {
      return entry.startsWith('@')
        ? readdirSync(join(modules, entry)).map((scoped) => {
            return join(modules, entry, scoped);
          })
        : [join(modules, entry)];
    })
    .filter(existsSync);
};

/**
 * Walks pnpm's layout, where a package's dependencies are links next to it in its own `node_modules`. `pnpm list`
 * marks repeated subtrees as deduped and leaves them out, so it can't list one package's full closure.
 */
const dependencyClosure = function dependencyClosure(directories) {
  const versions = new Map();
  const queue = [...directories];

  while (queue.length > 0) {
    const directory = queue.pop();

    if (!versions.has(directory)) {
      const { name, version } = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'));
      const modules = resolve(directory, name.startsWith('@') ? '../..' : '..');

      versions.set(directory, `${name}@${version}`);

      // A linked package outside pnpm's store has no sibling dependencies to follow.
      if (basename(modules) === 'node_modules') {
        queue.push(
          ...packageDirectories(modules).map((dependency) => {
            return realpathSync(dependency);
          })
        );
      }
    }
  }

  return [...new Set(versions.values())].toSorted();
};

// Import and export statements at the start of a line, including `import type` and `import 'x'`, and `import('x')`
// or `require('x')` anywhere. Anchoring statements to a line keeps example code inside test strings out.
const SPECIFIER =
  /^\s*(?:import|export)(\s+type\b)?[^'";]*?\bfrom\s*['"]([^'"]+)['"]|^\s*import\s*['"]([^'"]+)['"]|\b(?:import|require)\s*\(\s*['"]([^'"]+)['"]/gm;
const EXTENSIONS = ['', '.ts', '.tsx', '.mts', '.mjs', '.js', '.json', '/index.ts', '/index.tsx', '/index.mjs', '/index.js'];

const resolveLocal = function resolveLocal(file, specifier) {
  const path = specifier.replace(/\?.*$/, '');
  const base = path.startsWith('@/') ? join('src', path.slice(2)) : join(dirname(file), path);
  // TypeScript lets `./x.js` name `./x.ts`.
  const bases = [base, base.replace(/\.js$/, '')];

  return bases
    .flatMap((candidate) => {
      return EXTENSIONS.map((extension) => {
        return `${candidate}${extension}`;
      });
    })
    .find((candidate) => {
      return existsSync(candidate) && !statSync(candidate).isDirectory();
    });
};

// The package that a file inside `node_modules` belongs to, as pnpm stores it.
const packageRoot = function packageRoot(file) {
  const parts = realpathSync(file).split(sep);
  const modules = parts.lastIndexOf('node_modules');

  return parts.slice(0, modules + (parts[modules + 1].startsWith('@') ? 3 : 2)).join(sep);
};

const installedPackage = function installedPackage(specifier) {
  if (!/^(@[\w.-]+\/)?[\w.-]/.test(specifier) || specifier.startsWith('node:')) {
    return undefined;
  }

  const parts = specifier.split('/');
  const directory = join('node_modules', ...parts.slice(0, specifier.startsWith('@') ? 2 : 1));

  return existsSync(join(directory, 'package.json')) ? realpathSync(directory) : undefined;
};

// The local file or installed package directory an import loads, if any.
const importTarget = function importTarget(file, specifier, typeOnly) {
  if (!specifier.startsWith('.') && !specifier.startsWith('@/')) {
    const installed = installedPackage(specifier);

    return installed ? { package: installed } : undefined;
  }

  if (typeOnly) {
    return undefined;
  }

  const local = resolveLocal(file, specifier);

  if (!local) {
    throw new Error(`Can't resolve '${specifier}' from ${file}. Teach resolveLocal about it.`);
  }

  // Installed packages count by version, not by file.
  return local.split(sep).includes('node_modules') ? { package: packageRoot(local) } : { file: local };
};

/**
 * The local files and installed packages that the tests load, following imports. Following them keeps edits to
 * code only the app uses, and updates to packages only the app or other scripts use, from starting a full run.
 * An import it can't resolve stops the run, so nothing the tests load can drop out of the fingerprint unnoticed.
 */
export const importGraph = function importGraph(entries) {
  const files = new Set();
  const packages = new Set();
  const queue = [...entries];

  while (queue.length > 0) {
    const file = queue.pop();

    if (!files.has(file)) {
      files.add(file);

      for (const [, typeOnly, from, bare, call] of readFileSync(file, 'utf8').matchAll(SPECIFIER)) {
        const target = importTarget(file, from ?? bare ?? call, Boolean(typeOnly));

        if (target?.package) {
          packages.add(target.package);
        } else if (target?.file) {
          queue.push(target.file);
        }
      }
    }
  }

  return { files: [...files], packages: [...packages] };
};

/** The inputs Stryker can't diff. Any change to these needs a full run. */
export const fingerprintInputs = async function fingerprintInputs() {
  const manifest = JSON.parse(readFileSync('package.json', 'utf8'));
  const tests = trackedFiles([TEST_FILES]);
  const diffed = new Set([...tests, ...(await mutateFiles())]);
  // `prepare:deps` generates these on install, and the tested code imports them.
  const generated = existsSync('src/generated')
    ? readdirSync('src/generated').map((file) => {
        return join('src/generated', file);
      })
    : [];
  const graph = importGraph([...tests, ...generated, 'stryker.config.mjs', 'vitest.config.ts']);
  // Changes to how results are pruned apply from the next run and don't invalidate a saved result.
  const imported = graph.files.filter((file) => {
    return !diffed.has(file) && file !== SELF;
  });
  // Files the tests read at run time rather than import.
  const read = trackedFiles([
    ':(glob)tsconfig*.json',
    'pnpm-workspace.yaml',
    'public/samples',
    'scripts/fixtures',
    'src/index.css',
    'stryker.config.mjs',
    'tests',
    ':(exclude,glob)tests/**/*.spec.ts',
    ':(exclude,glob)tests/**/*.test.ts',
    'vitest.config.ts',
  ]);
  const settings = {
    exports: manifest.exports,
    imports: manifest.imports,
    node: process.version,
    scripts: [manifest.scripts['test:mutation'], manifest.scripts['pretest:mutation']],
    type: manifest.type,
  };

  return {
    files: [...new Set([...read, ...imported])].toSorted(),
    settings,
    versions: dependencyClosure([
      ...graph.packages,
      ...TEST_TOOLS.map((name) => {
        return installedPackage(name);
      }),
    ]),
  };
};

export const fingerprint = async function fingerprint() {
  const { files, settings, versions } = await fingerprintInputs();
  const hash = createHash('sha256');

  for (const file of files) {
    hash.update(`${file}\0`).update(readFileSync(file)).update('\0');
  }

  hash.update(JSON.stringify(settings)).update(versions.join('\n'));

  return hash.digest('hex').slice(0, 16);
};

const readJson = function readJson(file) {
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : undefined;
};

const prune = function prune(reportFile, sourcesFile) {
  try {
    const report = readJson(reportFile);

    if (!report) {
      console.log(`No saved result at ${reportFile}, so Stryker tests every mutant.`);

      return;
    }

    const total = Object.values(report.testFiles ?? {}).reduce((sum, { tests }) => {
      return sum + tests.length;
    }, 0);
    const removed = pruneBaseline(report, readJson(sourcesFile), readSource, trackedFiles([TEST_FILES]));

    writeFileSync(reportFile, JSON.stringify(report));
    console.log(
      `Marked ${removed.tests} of ${total} saved tests and ${removed.mutants} static mutants as changed. Stryker re-tests every mutant they cover, and those mutants.`
    );
  } catch (error) {
    // Stryker stops on a file it can't read. Without one, it tests every mutant.
    rmSync(reportFile, { force: true, recursive: true });
    console.log(`Couldn't use the saved result at ${reportFile}, so Stryker tests every mutant: ${error.message}`);
  }
};

// Writing a result of every mutant takes a few seconds. Past this, Stryker is stuck.
const SAVE_GRACE_MS = 2 * 60_000;

// Stryker logs this once it has written the full result, just before it shuts down.
const FINISHED = 'Final mutation score';

/**
 * Runs a Node script and interrupts it after `limit` ms, unless it has logged `FINISHED` by then. `stopped` is true when the
 * interrupt ended it before it finished.
 */
export const runWithLimit = function runWithLimit(args, limit, grace = SAVE_GRACE_MS) {
  return new Promise((done, fail) => {
    // Vitest's GitHub reporter adds a report to the job summary for every mutant, which passes GitHub's size limit.
    const env = { ...process.env, GITHUB_STEP_SUMMARY: '' };
    const child = spawn(process.execPath, args, { env, stdio: ['inherit', 'pipe', 'inherit'] });
    let finished = false;
    let tail = '';
    let kill;
    const interrupt = setTimeout(() => {
      // Stryker saves its result on the first signal and gives up on a second, so it only gets one.
      child.kill('SIGINT');

      kill = setTimeout(() => {
        child.kill('SIGKILL');
      }, grace);
    }, limit);

    child.stdout.on('data', (chunk) => {
      process.stdout.write(chunk);
      tail = `${tail}${chunk}`;

      if (tail.includes(FINISHED)) {
        finished = true;
        clearTimeout(interrupt);
      }

      // The text may arrive split across two chunks.
      tail = tail.slice(-FINISHED.length);
    });

    child.on('error', fail);

    // `close` comes after the last of the output, which `exit` may not.
    child.on('close', (code, signal) => {
      clearTimeout(interrupt);
      clearTimeout(kill);

      done({ code, stopped: !finished && kill !== undefined && (signal !== null || code === 130) });
    });
  });
};

/**
 * Marks the result of an interrupted run as unfinished, for `pruneBaseline`, and returns how many mutants it covers. Leaves the
 * file alone if it still holds `previous`, as Stryker then stopped before it tested anything, and the workflow saves only a
 * file that changed. Deletes a file cut off while Stryker wrote it, so it can't replace an earlier result.
 */
export const markUnfinished = function markUnfinished(reportFile, previous) {
  const written = readSource(reportFile);

  if (written === undefined) {
    return 0;
  }

  try {
    const report = JSON.parse(written);

    if (written !== previous) {
      writeFileSync(reportFile, JSON.stringify({ ...report, unfinished: true }));
    }

    return Object.values(report.files).reduce((sum, { mutants }) => {
      return sum + mutants.length;
    }, 0);
  } catch {
    rmSync(reportFile, { force: true });

    return 0;
  }
};

/**
 * Stops Stryker before the job's own limit. At that limit GitHub signals only the step's shell, which doesn't pass the signal
 * on, and skips the steps that save the result. An interrupted Stryker writes the mutants it has tested and gives no score.
 */
const runStryker = async function runStryker(reportFile, minutes) {
  const stryker = join(dirname(fileURLToPath(import.meta.resolve('@stryker-mutator/core/package.json'))), 'bin/stryker.js');
  const previous = readSource(reportFile);
  const { code, stopped } = await runWithLimit([stryker, 'run', '--incremental', '--incrementalFile', reportFile], minutes * 60_000);

  if (!stopped) {
    return code ?? 1;
  }

  const saved = markUnfinished(reportFile, previous);

  console.log(
    `::error title=No mutation score::Stryker reached its ${minutes}-minute limit before it had tested every mutant, so this run has no score. ${
      saved ? `The next run continues from the ${saved} mutants that have a result.` : 'It saved no result.'
    }`
  );

  return 1;
};

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, first, second] = process.argv.slice(2);

  if (command === 'fingerprint') {
    console.log(await fingerprint());
  } else if (command === 'prune' && first && second) {
    prune(first, second);
  } else if (command === 'sources' && first) {
    writeFileSync(first, JSON.stringify(await sourceHashes()));
  } else if (command === 'run' && first && Number(second) > 0) {
    process.exitCode = await runStryker(first, Number(second));
  } else {
    console.error('Usage: mutation-baseline.mjs fingerprint | prune <result> <sources> | run <result> <minutes> | sources <sources>');
    process.exit(2);
  }
}
