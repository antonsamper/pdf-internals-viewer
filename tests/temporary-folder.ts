import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished } from 'vitest';

/** Call this inside a test. The folder is deleted when that test ends, whether it passes or fails. */
export const temporaryFolder = (prefix: string) => {
  const folder = mkdtempSync(join(tmpdir(), prefix));

  onTestFinished(() => {
    rmSync(folder, { force: true, recursive: true });
  });

  return folder;
};
