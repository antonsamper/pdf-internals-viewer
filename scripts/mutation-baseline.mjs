/** Prepare a saved Stryker incremental result so the next run re-tests every mutant a change could affect. */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const normalise = function normalise(source) {
  return source.replace(/\r\n/g, '\n');
};

const readSource = function readSource(file) {
  return existsSync(file) ? readFileSync(file, 'utf8') : undefined;
};

const changedFiles = function changedFiles(entries, read) {
  return Object.entries(entries ?? {})
    .filter(([file, { source }]) => {
      const current = read(file);

      return source === undefined || current === undefined || normalise(current) !== normalise(source);
    })
    .map(([, entry]) => {
      return entry;
    });
};

const staleTests = function staleTests(report, read) {
  const mutantTests = changedFiles(report.files, read).flatMap(({ mutants }) => {
    return mutants.flatMap((mutant) => {
      return [...(mutant.coveredBy ?? []), ...(mutant.killedBy ?? [])];
    });
  });
  const testFileTests = changedFiles(report.testFiles, read).flatMap(({ tests }) => {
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
 * file that changed. Returns the number of tests removed.
 */
export const pruneBaseline = function pruneBaseline(report, read = readSource) {
  const stale = staleTests(report, read);
  let removed = 0;

  for (const testFile of Object.values(report.testFiles ?? {})) {
    const kept = testFile.tests.filter((test) => {
      return !stale.has(test.id);
    });

    removed += testFile.tests.length - kept.length;
    testFile.tests = kept;
  }

  return removed;
};

const dependencyVersions = function dependencyVersions(tree, into) {
  for (const [name, dependency] of Object.entries({ ...tree.dependencies, ...tree.devDependencies })) {
    into.add(`${name}@${dependency.version}`);
    dependencyVersions(dependency, into);
  }

  return into;
};

// The production dependencies and the test tooling, with everything they pull in. Other dev tools can't change a result.
const installedVersions = function installedVersions() {
  const versions = new Set();

  for (const filter of [['--prod'], ['vitest', '@stryker-mutator/core', '@stryker-mutator/vitest-runner']]) {
    const args = ['list', '--depth', 'Infinity', '--json', ...filter];

    for (const tree of JSON.parse(execFileSync('pnpm', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }))) {
      dependencyVersions(tree, versions);
    }
  }

  return [...versions].toSorted();
};

/**
 * Hashes the inputs Stryker can't diff: its own and Vitest's configuration, the files tests read or import that
 * aren't mutated, and the versions of the packages the tests run. Any change to these needs a full run.
 */
export const fingerprint = async function fingerprint() {
  const { default: config } = await import(pathToFileURL(resolve('stryker.config.mjs')).href);
  const unmutated = config.mutate
    .filter((pattern) => {
      return pattern.startsWith('!');
    })
    .map((pattern) => {
      return `:(glob)${pattern.slice(1)}`;
    });
  const pathspecs = [
    ':(glob)tsconfig*.json',
    'pnpm-workspace.yaml',
    'public/samples',
    'scripts',
    ':(exclude)scripts/mutation-baseline.mjs',
    'src/index.css',
    'stryker.config.mjs',
    'tests',
    ':(exclude,glob)tests/**/*.spec.ts',
    ':(exclude,glob)tests/**/*.test.ts',
    'vitest.config.ts',
    ...unmutated,
  ];
  const files = execFileSync('git', ['ls-files', '-z', '--', ...pathspecs], { encoding: 'utf8' })
    .split('\0')
    .filter(Boolean)
    .toSorted();

  const hash = createHash('sha256');

  for (const file of files) {
    hash.update(`${file}\0`).update(readFileSync(file)).update('\0');
  }

  hash.update(installedVersions().join('\n'));

  return hash.digest('hex').slice(0, 16);
};

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, file] = process.argv.slice(2);

  if (command === 'fingerprint') {
    console.log(await fingerprint());
  } else if (command === 'prune' && file) {
    let report;

    try {
      report = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : undefined;
    } catch (error) {
      // Stryker stops on an unreadable file. Without one, it tests every mutant.
      rmSync(file);
      console.log(`Couldn't read the saved result at ${file}: ${error.message}`);
    }

    if (!report) {
      console.log(`No saved result at ${file}, so Stryker tests every mutant.`);
    }

    if (report) {
      const total = Object.values(report.testFiles ?? {}).reduce((sum, { tests }) => {
        return sum + tests.length;
      }, 0);
      const removed = pruneBaseline(report);

      writeFileSync(file, JSON.stringify(report));
      console.log(`Marked ${removed} of ${total} saved tests as changed. Stryker re-tests every mutant they cover.`);
    }
  } else {
    console.error('Usage: mutation-baseline.mjs fingerprint | prune <incremental file>');
    process.exit(2);
  }
}
