import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// @ts-expect-error Node ESM scripts have no declaration file.
import { fingerprintInputs, importGraph, markUnfinished, mutateFiles, pruneBaseline, runWithLimit } from '../scripts/mutation-baseline.mjs';

type Location = { end: { column: number; line: number }; start: { column: number; line: number } };
type Mutant = { coveredBy?: string[]; killedBy?: string[]; location: Location; static?: boolean; status?: string };
type Report = {
  files: Record<string, { mutants: Mutant[]; source: string }>;
  testFiles: Record<string, { source?: string; tests: { id: string }[] }>;
  unfinished?: boolean;
};

const script = resolve('scripts/mutation-baseline.mjs');

// A function whose body, lines 1 to 3, is one mutant, as Stryker's block statement mutator reports it.
const fn = (body: string) => {
  return `const run = () => {\n  ${body}\n};\nexport const limit = 1;`;
};

const lines = (start: number, end: number): Location => {
  return { end: { column: 1, line: end }, start: { column: 1, line: start } };
};

const report = (): Report => {
  return {
    files: {
      'src/lib/a.ts': { mutants: [{ coveredBy: ['1', '2'], killedBy: ['1'], location: lines(1, 3) }], source: fn('return a;') },
      'src/lib/b.ts': {
        mutants: [
          { coveredBy: ['3'], location: lines(1, 3) },
          { killedBy: ['4'], location: lines(2, 2) },
        ],
        source: fn('return b;'),
      },
    },
    testFiles: {
      'tests/a.test.ts': { source: 'test a', tests: [{ id: '1' }, { id: '2' }] },
      'tests/b.test.ts': { source: 'test b', tests: [{ id: '3' }, { id: '4' }] },
    },
  };
};

const unchanged: Record<string, string> = {
  'src/lib/a.ts': fn('return a;'),
  'src/lib/b.ts': fn('return b;'),
  'src/lib/types.ts': 'types',
  'tests/a.test.ts': 'test a',
  'tests/b.test.ts': 'test b',
};

const hash = (source: string) => {
  return createHash('sha256').update(source).digest('hex');
};

const hashes = (files: string[]) => {
  return Object.fromEntries(
    files.map((file) => {
      return [file, hash(unchanged[file])];
    })
  );
};

const sources = {
  mutate: hashes(['src/lib/a.ts', 'src/lib/b.ts', 'src/lib/types.ts']),
  tests: hashes(['tests/a.test.ts', 'tests/b.test.ts']),
};

const reader = (changes: Record<string, string | undefined> = {}) => {
  const files = { ...unchanged, ...changes };

  return (file: string) => {
    return files[file];
  };
};

const testIds = (saved: Report) => {
  return Object.values(saved.testFiles).flatMap(({ tests }) => {
    return tests.map(({ id }) => {
      return id;
    });
  });
};

const staticMutants = (): Mutant[] => {
  return [
    { location: lines(4, 4), static: true, status: 'Survived' },
    { killedBy: ['3'], location: lines(4, 4), static: true, status: 'Killed' },
  ];
};

const statuses = (saved: Report) => {
  return saved.files['src/lib/b.ts'].mutants.map(({ status }) => {
    return status;
  });
};

const project = (files: Record<string, string>) => {
  const directory = mkdtempSync(join(tmpdir(), 'mutation-graph-'));

  for (const [name, source] of Object.entries(files)) {
    writeFileSync(join(directory, name), source);
  }

  return directory;
};

const run = (args: string[]) => {
  return spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
};

describe('mutation baseline pruning', () => {
  it('keeps every test when nothing changed, ignoring line endings', () => {
    const saved = report();

    saved.testFiles['tests/a.test.ts'].source = 'test\r\na';

    expect(pruneBaseline(saved, sources, reader({ 'tests/a.test.ts': 'test\na' })).tests).toBe(0);
    expect(testIds(saved)).toEqual(['1', '2', '3', '4']);
  });

  it('removes every test in a test file that changed', () => {
    const saved = report();

    expect(pruneBaseline(saved, sources, reader({ 'tests/b.test.ts': 'test b, edited' })).tests).toBe(2);
    expect(testIds(saved)).toEqual(['1', '2']);
  });

  it('removes the tests that covered or killed a mutant in a source file edited inside a function', () => {
    const saved = report();

    expect(pruneBaseline(saved, sources, reader({ 'src/lib/b.ts': fn('return b + 1;') })).tests).toBe(2);
    expect(testIds(saved)).toEqual(['1', '2']);
  });

  it('removes the tests that covered a deleted source file, or are in a test file saved without its source', () => {
    const deleted = report();

    expect(pruneBaseline(deleted, sources, reader({ 'src/lib/a.ts': undefined })).tests).toBe(2);
    expect(testIds(deleted)).toEqual(['3', '4']);

    const sourceless = report();

    delete sourceless.testFiles['tests/a.test.ts'].source;

    expect(pruneBaseline(sourceless, sources, reader()).tests).toBe(2);
    expect(testIds(sourceless)).toEqual(['3', '4']);
  });

  it('removes every test when a source file changes outside its functions', () => {
    const constant = report();

    expect(pruneBaseline(constant, sources, reader({ 'src/lib/b.ts': fn('return b;').replace('limit = 1', 'limit = 2') })).tests).toBe(4);
    expect(testIds(constant)).toEqual([]);

    const signature = report();

    expect(pruneBaseline(signature, sources, reader({ 'src/lib/b.ts': fn('return b;').replace('() =>', '(x) =>') })).tests).toBe(4);
  });

  it('removes every test when an edit inside a function also adds module-level code', () => {
    const saved = report();
    const split = 'const run = () => {\n  prepare();\n};\nregister(run);\nconst more = () => {\n  return b;\n};\nexport const limit = 1;';

    expect(pruneBaseline(saved, sources, reader({ 'src/lib/b.ts': split })).tests).toBe(4);
  });

  it('removes every test when an edit sits inside a module-level mutant only', () => {
    const saved = report();

    saved.files['src/lib/b.ts'].mutants = [{ location: lines(1, 3), static: true }];

    expect(pruneBaseline(saved, sources, reader({ 'src/lib/b.ts': fn('return b + 1;') })).tests).toBe(4);
  });

  it('removes every test when a source file without mutants changes', () => {
    const saved = report();

    expect(pruneBaseline(saved, sources, reader({ 'src/lib/types.ts': 'types, edited' })).tests).toBe(4);
    expect(testIds(saved)).toEqual([]);
  });

  it('removes static mutants that were not killed once anything changed, so they run again', () => {
    const unchangedRun = report();

    unchangedRun.files['src/lib/b.ts'].mutants.push(...staticMutants());

    expect(pruneBaseline(unchangedRun, sources, reader(), ['tests/a.test.ts', 'tests/b.test.ts']).mutants).toBe(0);

    const newTestFile = report();

    newTestFile.files['src/lib/b.ts'].mutants.push(...staticMutants());

    expect(
      pruneBaseline(newTestFile, sources, reader({ 'tests/c.test.ts': 'test c' }), [
        'tests/a.test.ts',
        'tests/b.test.ts',
        'tests/c.test.ts',
      ])
    ).toEqual({
      mutants: 1,
      tests: 0,
    });
    expect(statuses(newTestFile)).toEqual([undefined, undefined, 'Killed']);

    const changedTest = report();

    changedTest.files['src/lib/b.ts'].mutants.push(...staticMutants());

    expect(pruneBaseline(changedTest, sources, reader({ 'tests/a.test.ts': 'test a, edited' })).mutants).toBe(1);

    // Stryker leaves out test files whose tests cover no mutant, so only the saved hashes show this change.
    const uncoveredTest = report();

    uncoveredTest.files['src/lib/b.ts'].mutants.push(...staticMutants());
    delete uncoveredTest.testFiles['tests/b.test.ts'];

    expect(
      pruneBaseline(uncoveredTest, sources, reader({ 'tests/b.test.ts': 'test b, edited' }), ['tests/a.test.ts', 'tests/b.test.ts'])
    ).toEqual({
      mutants: 1,
      tests: 0,
    });
  });

  it('removes every test when any source file changes after a run that stopped early', () => {
    const saved = { ...report(), unfinished: true };

    // The edit sits inside a saved mutant, but tests may run it that only the missing mutants record.
    expect(pruneBaseline(saved, sources, reader({ 'src/lib/b.ts': fn('return b + 1;') })).tests).toBe(4);

    const untested = { ...report(), unfinished: true };

    delete untested.files['src/lib/b.ts'];

    expect(pruneBaseline(untested, sources, reader({ 'src/lib/b.ts': fn('return b + 1;') })).tests).toBe(4);
  });

  it('keeps the tests of a run that stopped early while the source files are unchanged', () => {
    const saved = { ...report(), unfinished: true };

    expect(pruneBaseline(saved, sources, reader()).tests).toBe(0);
    expect(pruneBaseline(saved, sources, reader({ 'tests/b.test.ts': 'test b, edited' })).tests).toBe(2);
    expect(testIds(saved)).toEqual(['1', '2']);
  });

  it('removes every test when the source hashes were not saved', () => {
    expect(pruneBaseline(report(), undefined, reader()).tests).toBe(4);
  });
});

describe('mutation baseline command', () => {
  it('deletes a saved result it cannot read, so Stryker tests every mutant', () => {
    const directory = mkdtempSync(join(tmpdir(), 'mutation-baseline-'));
    const file = join(directory, 'result.json');

    writeFileSync(file, '{');

    expect(run(['prune', file, join(directory, 'sources.json')]).status).toBe(0);
    expect(existsSync(file)).toBe(false);
  });

  it('writes the pruned result back', () => {
    const directory = mkdtempSync(join(tmpdir(), 'mutation-baseline-'));
    const file = join(directory, 'result.json');

    writeFileSync(file, JSON.stringify(report()));

    expect(run(['prune', file, join(directory, 'missing.json')]).stdout).toContain('Marked 4 of 4 saved tests');
    expect(testIds(JSON.parse(readFileSync(file, 'utf8')))).toEqual([]);
  });

  it('rejects an unknown command', () => {
    expect(run(['prune']).status).toBe(2);
  });
});

const node = (source: string) => {
  return ['-e', source];
};

describe('the mutation run time limit', () => {
  const stayAlive = 'setInterval(() => {}, 1000);';
  // Long enough for Node to start and listen for the signal on a busy machine. The tests that wait for it run together.
  const limit = 3000;

  it.concurrent('interrupts a run that passes its limit', async () => {
    const onInterrupt = "process.on('SIGINT', () => setTimeout(() => process.exit(130), 50));";

    expect(await runWithLimit(node(`${onInterrupt}${stayAlive}`), limit)).toEqual({ code: 130, stopped: true });
  });

  it.concurrent('kills a run that ignores the interrupt', async () => {
    expect(await runWithLimit(node(`process.on('SIGINT', () => {});${stayAlive}`), limit, 100)).toEqual({ code: null, stopped: true });
  });

  it.concurrent('reports the exit code of a run that finishes by itself', async () => {
    expect(await runWithLimit(node('process.exitCode = 1;'), 60_000)).toEqual({ code: 1, stopped: false });
  });

  it.concurrent('leaves a run that has logged its score to shut down, even past the limit', async () => {
    const score = "process.stdout.write('Final muta'); setTimeout(() => process.stdout.write('tion score of 80'), 50);";
    const shutDown = `setTimeout(() => process.exit(0), ${limit + 500});`;

    expect(await runWithLimit(node(`process.on('SIGINT', () => process.exit(130));${score}${shutDown}`), limit)).toEqual({
      code: 0,
      stopped: false,
    });
  });

  it('marks the saved result as unfinished and counts its mutants', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'mutation-limit-')), 'result.json');

    expect(markUnfinished(file)).toBe(0);
    writeFileSync(file, JSON.stringify(report()));
    expect(markUnfinished(file)).toBe(3);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ ...report(), unfinished: true });
  });

  it('leaves a restored result alone when the run stopped before it tested anything', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'mutation-limit-')), 'result.json');
    const restored = JSON.stringify(report());

    writeFileSync(file, restored);

    expect(markUnfinished(file, restored)).toBe(3);
    expect(readFileSync(file, 'utf8')).toBe(restored);
  });

  it('deletes a result that was cut off while it was written', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'mutation-limit-')), 'result.json');

    writeFileSync(file, '{"files":');

    expect(markUnfinished(file)).toBe(0);
    expect(existsSync(file)).toBe(false);
  });
});

describe('mutation baseline import graph', () => {
  it('follows value imports, including `.js` names for TypeScript files, and skips type-only ones', () => {
    const directory = project({
      'a.test.ts': ["import type { Gone } from './gone';", "import { b } from './b.js';", "export * from './c';"].join('\n'),
      // Split so the fingerprint, which reads this file too, doesn't take it for an import.
      'b.ts': ['const lazy = () => import', "('./d');"].join(''),
      'c.mts': '',
      'd.tsx': '',
    });
    const { files } = importGraph([join(directory, 'a.test.ts')]);

    const names = files.map((file: string) => {
      return file.slice(directory.length + 1);
    });

    expect(names.toSorted()).toEqual(['a.test.ts', 'b.ts', 'c.mts', 'd.tsx']);
  });

  it('stops on an import it cannot resolve', () => {
    const directory = project({ 'a.test.ts': ['import { missing }', "from './missing';"].join(' ') });

    expect(() => {
      return importGraph([join(directory, 'a.test.ts')]);
    }).toThrow("Can't resolve './missing'");
  });
});

// Stryker runs the suite in a copy of the project without the Git history these read.
describe.skipIf(process.env.STRYKER_MUTATOR_WORKER)('mutation baseline fingerprint', () => {
  it('covers the inputs Stryker cannot diff and leaves out the ones it can', async () => {
    const { files, versions } = await fingerprintInputs();

    expect(files).toEqual(expect.arrayContaining(['public/samples/minimal.pdf', 'scripts/fixtures/pdf-fixtures.mjs', 'src/index.css']));
    expect(files).toContain('scripts/check-title.mjs');
    expect(files).not.toContain('scripts/check-public-pages.mjs');
    expect(files).not.toContain('scripts/mutation-baseline.mjs');
    expect(files).not.toContain('src/lib/save-file.ts');
    expect(files).not.toContain('src/lib/pdf/inspector.ts');
    expect(files).not.toContain('tests/issues.test.ts');
    const names = versions.map((version: string) => {
      return version.replace(/@[^@]+$/, '');
    });

    expect(names).toEqual(expect.arrayContaining(['@libpdf/core', 'chai', 'vite', 'vitest']));
  });

  it('lists the files Stryker mutates', async () => {
    const files = await mutateFiles();

    expect(files).toContain('src/lib/pdf/inspector.ts');
    expect(files).not.toContain('src/lib/save-file.ts');
  });
});
