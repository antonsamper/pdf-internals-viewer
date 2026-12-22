import { InspectionScanner } from 'pdf-internals-viewer/inspection';
import { vi } from 'vitest';

import { PdfInspector } from '../src/lib/pdf/inspector';

/** How many times opening a file moves a parser to an offset of the file, and to the start of an object stream's first object. */
export const countReads = async (bytes: Uint8Array, offset: number) => {
  const moveTo = vi.spyOn(InspectionScanner.prototype, 'moveTo');

  try {
    const document = await new PdfInspector().open(bytes);
    const scans = moveTo.mock.calls.map(([target], index) => {
      return { inFile: moveTo.mock.contexts[index].bytes === bytes, target };
    });

    return {
      document,
      file: scans.filter(({ inFile, target }) => {
        return inFile && target === offset;
      }).length,
      packed: scans.filter(({ inFile, target }) => {
        return !inFile && target === 0;
      }).length,
    };
  } finally {
    moveTo.mockRestore();
  }
};
