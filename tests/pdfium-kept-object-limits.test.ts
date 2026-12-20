import { expect, it, vi } from 'vitest';

import type * as Limits from '../src/lib/pdf/limits';

// @ts-expect-error Node ESM fixture generators have no declaration file.
import { KEPT_OBJECT_BODIES, keptObjectPdf } from '../scripts/fixtures/action-fixtures.mjs';
import { PdfInspector } from '../src/lib/pdf/inspector';

// Reading up to the real limit of 32 MiB takes most of a minute under mutation testing.
vi.mock('../src/lib/pdf/limits', async (importOriginal) => {
  return { ...(await importOriginal<typeof Limits>()), MAX_KEPT_OBJECT_BYTES: 1024 * 1024 };
});

it('stops and says so when many older entries point into one long run of whitespace', async () => {
  const numbers = Array.from({ length: 20 }, (_, index) => {
    return 100 + index;
  });
  const fixture = keptObjectPdf({
    sections: [
      {
        entries: {
          2: 'tree',
          4: 'uri',
          ...Object.fromEntries(
            numbers.map((number) => {
              return [number, ['run', 1]];
            })
          ),
        },
        format: 'table',
        objects: [
          ['tree', 2, KEPT_OBJECT_BODIES.letterTree],
          ['uri', 4, KEPT_OBJECT_BODIES.uri],
          ['run', 9, `[${' '.repeat(150_000)}]`],
        ],
      },
      {
        entries: Object.fromEntries(
          numbers.map((number) => {
            return [number, `new${number}`];
          })
        ),
        format: 'table',
        objects: numbers.map((number) => {
          return [`new${number}`, number, 'null'];
        }),
      },
    ],
  }) as { bytes: Uint8Array; offsets: Record<string, number> };
  const entry = (offset: number) => {
    return `${String(offset).padStart(10, '0')} 00001 n`;
  };

  // Ten bytes in, past "9 0 obj" and the bracket, is the run itself.
  const text = Buffer.from(fixture.bytes)
    .toString('latin1')
    .replaceAll(entry(fixture.offsets.run), entry(fixture.offsets.run + 10));
  const document = await new PdfInspector().open(new Uint8Array(Buffer.from(text, 'latin1')), 'run.pdf');

  expect(document.pdfiumRebuild?.limited).toBe(true);
  expect(document.warnings.at(-1)).toContain('1 MiB of the objects they lead to');
});
