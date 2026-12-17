import { describe, expect, it } from 'vitest';

// @ts-expect-error Node ESM fixture generators have no declaration file.
import { freedCatalogPdf } from '../scripts/fixtures/action-fixtures.mjs';
import { documentActions } from '../src/lib/pdf/document-actions';
import { PdfInspector } from '../src/lib/pdf/inspector';
import { documentIssues } from '../src/lib/pdf/issues';

// The expectations follow what PDFium (@embedpdf/engine) does with each fixture: the plain catalogue has a 612 by 792 page,
// and the scripted copy after it, which a rebuild reads, a 300 by 300 page and a JavaScript /OpenAction.

const inspect = async (bytes: Uint8Array) => {
  const document = await new PdfInspector().open(bytes, 'xrefstm.pdf');
  const objects = new Map(
    document.objects.map((object) => {
      return [object.id, object];
    })
  );

  return { actions: documentActions(document, objects), document };
};

type Stream = { widths?: string; extra?: string; unsized?: boolean; unreadable?: boolean };
type Fixture = { bytes: Uint8Array; catalogs: Record<string, number> };

/** The plain catalogue in the oldest section, and a newer hybrid section whose /XRefStm stream gives no catalogue entry. */
const newerStream = (stream: Stream, copies?: [string, number][]): Fixture => {
  return freedCatalogPdf({
    ...(copies ? { copies } : {}),
    sections: [
      { catalogue: 'plain', format: 'table' },
      { catalogue: 'omit', format: 'hybrid', xrefStm: 'omit', ...stream },
    ],
  });
};

const latin1 = (bytes: Uint8Array) => {
  return Buffer.from(bytes).toString('latin1');
};

const xrefStmOffset = (bytes: Uint8Array) => {
  return Number([...latin1(bytes).matchAll(/\/XRefStm (\d+)/g)].at(-1)?.[1]);
};

/** Replaces the last match of `from` with `to`, which has the same length, so every offset stays valid. */
const patchLast = (bytes: Uint8Array, from: string, to: string) => {
  const text = latin1(bytes);
  const at = text.lastIndexOf(from);

  return Buffer.from(text.slice(0, at) + to + text.slice(at + from.length), 'latin1');
};

const pdfiumWarnings = (warnings: string[]) => {
  return warnings.filter((warning) => {
    return /^(?:Object \d+ \d+: PDFium reads|PDFium rebuild:)/.test(warning);
  });
};

const rebuildWarning = (fixture: Fixture, bytes: Uint8Array, fault: string) => {
  return (
    `Object 1 0: PDFium reads a different object for this number. PDFium can't load the /XRefStm stream at offset ${xrefStmOffset(bytes)}, ` +
    `because ${fault}, so it rebuilds the cross-references by scanning the file and takes the last copy, at offset ${fixture.catalogs.scripted}. ` +
    `The inspector uses the cross-reference entry, offset ${fixture.catalogs.plain}.`
  );
};

const WIDTHS = "its /W isn't an array of at least three widths";

describe('an /XRefStm stream PDFium fails to load', () => {
  it('lists the objects PDFium reads after it rebuilds, and notes that it may run other actions', async () => {
    const fixture = newerStream({ widths: '1 4' });
    const { actions, document } = await inspect(fixture.bytes);

    expect(document.catalogId).toBe('1 0');
    expect(document.pdfiumRebuild).toEqual({ count: 1, ids: ['1 0'], reason: 'xrefstm-rebuild' });
    expect(document.warnings).toEqual([
      `Error parsing /XRefStm at ${xrefStmOffset(fixture.bytes)}: XRef stream missing or invalid /W array`,
      rebuildWarning(fixture, fixture.bytes, WIDTHS),
    ]);
    expect(actions.notes).toEqual([
      "PDFium can't load an /XRefStm stream, so it rebuilds the cross-references by scanning the file and reads a different object for object number 1. Actions are read from the cross-reference entries, so PDFium may run actions that are not listed. The objects PDFium reads aren't indexed, so Keys search doesn't find them either. Issues gives their offsets.",
    ]);
    expect(
      documentIssues(document).find((issue) => {
        return issue.title === 'PDFium reads a different object';
      })
    ).toMatchObject({ objectId: '1 0', severity: 'warning' });
  });

  it.each<[string, Stream, string]>([
    ['/W is empty', { widths: '' }, WIDTHS],
    [
      'the /W widths overflow 32 bits',
      { widths: '1 -1 1' },
      'its /W widths overflow a 32-bit total, as PDFium reads a negative width as a large unsigned number',
    ],
    ['/Prev is negative', { extra: ' /Prev -1' }, 'its /Prev is negative'],
    ['/Size is negative', { extra: ' /Size -1', unsized: true }, 'its /Size is negative or above 25,165,825'],
    ['/Size is too large', { extra: ' /Size 25165826', unsized: true }, 'its /Size is negative or above 25,165,825'],
  ])('warns when %s', async (_, stream, fault) => {
    const fixture = newerStream(stream);
    const { document } = await inspect(fixture.bytes);

    expect(document.pdfiumRebuild?.reason).toBe('xrefstm-rebuild');
    expect(pdfiumWarnings(document.warnings)).toEqual([rebuildWarning(fixture, fixture.bytes, fault)]);
  });

  it.each<[string, string, string, string]>([
    ['its object number is 0', '\n10 0 obj\n', '\n00 0 obj\n', 'its object number is 0'],
    ['the offset holds no stream', '>>\nstream\n', '>>\nstreem\n', "it isn't a stream object"],
  ])('warns when %s', async (_, from, to, fault) => {
    const fixture = newerStream({});
    const bytes = patchLast(fixture.bytes, from, to);
    const { document } = await inspect(bytes);

    expect(pdfiumWarnings(document.warnings)).toEqual([rebuildWarning(fixture, bytes, fault)]);
  });

  it('warns when the stream is in a middle section', async () => {
    const fixture: Fixture = freedCatalogPdf({
      sections: [
        { catalogue: 'plain', format: 'table' },
        { catalogue: 'omit', format: 'hybrid', widths: '1 4', xrefStm: 'omit' },
        { catalogue: 'omit', format: 'table' },
      ],
    });
    const { document } = await inspect(fixture.bytes);

    expect(document.pdfiumRebuild?.reason).toBe('xrefstm-rebuild');
  });

  it.each<[string, Stream]>([
    ['a field width above 6', { widths: '1 4 7' }],
    ['a negative width that keeps the total within 32 bits', { widths: '0 -1 0' }],
    ['the largest /Size PDFium accepts', { extra: ' /Size 25165825', unsized: true }],
    ['a wrong /Type', { unreadable: true }],
  ])('stays quiet for %s, which PDFium loads', async (_, stream) => {
    const { document } = await inspect(newerStream(stream).bytes);

    expect(document.pdfiumRebuild).toBeUndefined();
    expect(pdfiumWarnings(document.warnings)).toEqual([]);
  });

  it("stays quiet for the oldest section's stream, which PDFium never loads", async () => {
    const fixture = freedCatalogPdf({
      sections: [
        { catalogue: 'plain', format: 'hybrid', widths: '1 4', xrefStm: 'omit' },
        { catalogue: 'omit', format: 'table' },
      ],
    });
    const { document } = await inspect(fixture.bytes);

    expect(document.pdfiumRebuild).toBeUndefined();
  });

  it('stays quiet when the rebuild reads the objects the inspector uses', async () => {
    const { document } = await inspect(newerStream({ widths: '1 4' }, [['plain', 0]]).bytes);

    expect(document.pdfiumRebuild).toBeUndefined();
    expect(pdfiumWarnings(document.warnings)).toEqual([]);
  });
});
