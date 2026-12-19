import type * as Inspection from 'pdf-internals-viewer/inspection';

import { beforeEach, describe, expect, it, vi } from 'vitest';

// @ts-expect-error Node ESM fixture generators have no declaration file.
import { KEPT_OBJECT_BODIES, keptObjectPdf } from '../scripts/fixtures/action-fixtures.mjs';
import { PdfInspector } from '../src/lib/pdf/inspector';

const { letterTree, uri } = KEPT_OBJECT_BODIES as Record<string, string>;
const scan = vi.hoisted(() => {
  return vi.fn();
});

vi.mock('pdf-internals-viewer/inspection', async (importOriginal) => {
  return { ...(await importOriginal<typeof Inspection>()), inspectionRebuildScan: scan };
});

const open = (sections: object[]) => {
  return new PdfInspector().open((keptObjectPdf({ sections }) as { bytes: Uint8Array }).bytes, 'scan.pdf');
};

describe('a rebuild scan that does not give every object', () => {
  beforeEach(() => {
    scan.mockReset();
  });

  it('still names the copies PDFium read before the rebuild when the scan throws', async () => {
    scan.mockImplementation(() => {
      throw new Error('boom');
    });

    const document = await open([
      {
        entries: { 1: 'kept', 2: 'empty', 4: 'uri' },
        format: 'table',
        objects: [
          ['kept', 1, '<< /Type /Catalog /Pages 2 0 R /Lang (en) >>', 1],
          ['empty', 2, '<< /Type /Pages /Kids [] /Count 0 >>', 1],
          ['uri', 4, uri],
        ],
      },
      { entries: { 1: 'catalogue', 2: 'tree' }, format: 'table', objects: [['tree', 2, letterTree]] },
    ]);

    expect(document.pdfiumRebuild).toEqual({ catalogue: '1 0', count: 1, ids: ['2 0'], limited: true, reason: 'generation-pages' });
    expect(document.warnings.at(-1)).toBe('PDFium rebuild: the check for objects that PDFium reads differently stopped: boom');
  });

  describe('that does not find the stream an object is packed in', () => {
    const sections = [
      { entries: { 2: 'stray', 6: 'stray' }, format: 'stream' },
      {
        entries: { 2: 'tree', 4: 'packed.4', 6: 'packed' },
        format: 'stream',
        objects: [
          ['tree', 2, letterTree],
          ['packed', 6, [[4, uri]]],
        ],
      },
    ];

    it.each<[string, string[], string]>([
      ['the scan read the whole file', [], "PDFium's scan accepts object headers the inspector's does not"],
      ['the scan stopped early', ['headers'], 'object headers'],
    ])('only says the check is incomplete when %s, as PDFium may find a copy', async (_, limited, reason) => {
      scan.mockReturnValue({ entries: new Map(), limited, skippedStreams: false });

      const document = await open(sections);

      expect(document.pdfiumRebuild).toEqual({ count: 0, ids: [], limited: true, reason: 'generation-pages' });
      expect(document.warnings).toEqual([expect.stringMatching(/the check for objects that PDFium reads differently is incomplete/)]);
      expect(document.warnings[0]).toContain(reason);
    });
  });
});
