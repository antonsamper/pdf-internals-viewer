import { describe, expect, it } from 'vitest';

// @ts-expect-error Node ESM scripts have no declaration file.
import { pruneBaseline } from '../scripts/mutation-baseline.mjs';

type Report = {
  files: Record<string, { mutants: { coveredBy?: string[]; killedBy?: string[] }[]; source: string }>;
  testFiles: Record<string, { source?: string; tests: { id: string }[] }>;
};

const report = (): Report => {
  return {
    files: {
      'src/lib/a.ts': { mutants: [{ coveredBy: ['1', '2'], killedBy: ['1'] }], source: 'a' },
      'src/lib/b.ts': { mutants: [{ coveredBy: ['3'] }, { killedBy: ['4'] }], source: 'b' },
    },
    testFiles: {
      'tests/a.test.ts': { source: 'test a', tests: [{ id: '1' }, { id: '2' }] },
      'tests/b.test.ts': { source: 'test b', tests: [{ id: '3' }, { id: '4' }] },
    },
  };
};

const reader = (sources: Record<string, string>) => {
  return (file: string) => {
    return sources[file];
  };
};

const unchanged = { 'src/lib/a.ts': 'a', 'src/lib/b.ts': 'b', 'tests/a.test.ts': 'test a', 'tests/b.test.ts': 'test b' };

const testIds = (saved: Report) => {
  return Object.values(saved.testFiles).flatMap(({ tests }) => {
    return tests.map(({ id }) => {
      return id;
    });
  });
};

describe('mutation baseline pruning', () => {
  it('keeps every test when nothing changed, ignoring line endings', () => {
    const saved = report();

    saved.testFiles['tests/a.test.ts'].source = 'test\r\na';

    expect(pruneBaseline(saved, reader({ ...unchanged, 'tests/a.test.ts': 'test\na' }))).toBe(0);
    expect(testIds(saved)).toEqual(['1', '2', '3', '4']);
  });

  it('removes every test in a test file that changed', () => {
    const saved = report();

    expect(pruneBaseline(saved, reader({ ...unchanged, 'tests/b.test.ts': 'test b, edited' }))).toBe(2);
    expect(testIds(saved)).toEqual(['1', '2']);
  });

  it('removes the tests that covered or killed a mutant in a source file that changed', () => {
    const saved = report();

    expect(pruneBaseline(saved, reader({ ...unchanged, 'src/lib/b.ts': 'b, edited' }))).toBe(2);
    expect(testIds(saved)).toEqual(['1', '2']);
  });

  it('treats a deleted file, or one saved without its source, as changed', () => {
    const deleted = report();
    const { 'src/lib/a.ts': _, ...rest } = unchanged;

    expect(pruneBaseline(deleted, reader(rest))).toBe(2);
    expect(testIds(deleted)).toEqual(['3', '4']);

    const sourceless = report();

    delete sourceless.testFiles['tests/a.test.ts'].source;

    expect(pruneBaseline(sourceless, reader(unchanged))).toBe(2);
    expect(testIds(sourceless)).toEqual(['3', '4']);
  });
});
