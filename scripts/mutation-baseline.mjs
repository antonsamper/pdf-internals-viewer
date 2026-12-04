/** Prepare a saved Stryker incremental result so the next run re-tests every mutant a change could affect. */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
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
 * The lines either side of the edits between two versions of a file, counting from 1 in the old version. Every
 * change sits after line `after` and before line `before`.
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

  return { after: prefix, before: old.length - suffix + 1 };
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

  const { after, before } = editedRange(source, current);

  return mutants.some((mutant) => {
    return !mutant.static && mutant.location.start.line <= after && mutant.location.end.line >= before;
  });
};

/**
 * Stryker only stores files that have mutants, and it records which tests run each mutant, so it can't tell
 * which tests depend on a file without mutants or on code outside its functions.
 */
const changesReachEveryTest = function changesReachEveryTest(report, read, sources) {
  if (!sources) {
    return true;
  }

  return Object.entries(sources).some(([file, hash]) => {
    const current = read(file);
    const entry = report.files?.[file];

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

/**
 * Stryker reuses a test's result while the lines from its start to the next test's start are unchanged, and a
 * mutant's result while its own code is unchanged. A helper above the first test, or a change elsewhere in the
 * code a test runs, slips past that. Removing a test from the saved result makes Stryker treat it as new, so it
 * re-tests every mutant the test covers.
 *
 * Removes every test in a test file that changed, and every test that covered or killed a mutant in a mutated
 * file that changed. `sources` holds the hash of every file in Stryker's `mutate` scope when the result was
 * saved. Every test is removed when `sources` is missing, or when a file without mutants changed, or a file
 * changed outside its functions. Returns the number of tests removed.
 */
export const pruneBaseline = function pruneBaseline(report, sources, read = readSource) {
  const everything = changesReachEveryTest(report, read, sources);
  const stale = everything ? undefined : staleTests(report, read);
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

/** The tracked files that Stryker's `mutate` patterns select. */
export const mutateFiles = async function mutateFiles() {
  const { mutate } = await strykerConfig();

  return trackedFiles(
    mutate.map((pattern) => {
      return pattern.startsWith('!') ? `:(exclude,glob)${pattern.slice(1)}` : `:(glob)${pattern}`;
    })
  );
};

/** Hashes every file in Stryker's `mutate` scope, for `pruneBaseline` to compare against on the next run. */
export const sourceHashes = async function sourceHashes() {
  return Object.fromEntries(
    (await mutateFiles()).map((file) => {
      return [file, sourceHash(readSource(file))];
    })
  );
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
const dependencyClosure = function dependencyClosure(names) {
  const versions = new Map();
  const queue = names.map((name) => {
    return realpathSync(join('node_modules', name));
  });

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

/** The inputs Stryker can't diff. Any change to these needs a full run. */
export const fingerprintInputs = async function fingerprintInputs() {
  const { mutate } = await strykerConfig();
  const manifest = JSON.parse(readFileSync('package.json', 'utf8'));
  const unmutated = mutate
    .filter((pattern) => {
      return pattern.startsWith('!');
    })
    .map((pattern) => {
      return `:(glob)${pattern.slice(1)}`;
    });
  const files = trackedFiles([
    ':(glob)tsconfig*.json',
    'pnpm-workspace.yaml',
    'public/samples',
    'scripts',
    // Changes to how results are pruned apply from the next run and don't invalidate a saved result.
    ':(exclude)scripts/mutation-baseline.mjs',
    'src/index.css',
    'stryker.config.mjs',
    'tests',
    ':(exclude,glob)tests/**/*.spec.ts',
    ':(exclude,glob)tests/**/*.test.ts',
    'vitest.config.ts',
    ...unmutated,
  ]);
  const settings = {
    exports: manifest.exports,
    imports: manifest.imports,
    node: process.version,
    scripts: [manifest.scripts['test:mutation'], manifest.scripts['pretest:mutation']],
    type: manifest.type,
  };

  return { files, settings, versions: dependencyClosure([...Object.keys(manifest.dependencies ?? {}), ...TEST_TOOLS]) };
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
    const removed = pruneBaseline(report, readJson(sourcesFile));

    writeFileSync(reportFile, JSON.stringify(report));
    console.log(`Marked ${removed} of ${total} saved tests as changed. Stryker re-tests every mutant they cover.`);
  } catch (error) {
    // Stryker stops on a file it can't read. Without one, it tests every mutant.
    rmSync(reportFile, { force: true, recursive: true });
    console.log(`Couldn't use the saved result at ${reportFile}, so Stryker tests every mutant: ${error.message}`);
  }
};

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, first, second] = process.argv.slice(2);

  if (command === 'fingerprint') {
    console.log(await fingerprint());
  } else if (command === 'prune' && first && second) {
    prune(first, second);
  } else if (command === 'sources' && first) {
    writeFileSync(first, JSON.stringify(await sourceHashes()));
  } else {
    console.error('Usage: mutation-baseline.mjs fingerprint | prune <result> <sources> | sources <sources>');
    process.exit(2);
  }
}
