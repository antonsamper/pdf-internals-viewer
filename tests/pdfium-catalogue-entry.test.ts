import { describe, expect, it } from 'vitest';

// @ts-expect-error Node ESM fixture generators have no declaration file.
import { freedCatalogPdf, hybridConflictPdf, hybridLayoutPdf } from '../scripts/fixtures/action-fixtures.mjs';
// @ts-expect-error Node ESM fixture generators have no declaration file.
import { compressedPdf, incrementalPdf, minimalPdf } from '../scripts/fixtures/pdf-fixtures.mjs';
import { documentActions } from '../src/lib/pdf/document-actions';
import { PdfInspector } from '../src/lib/pdf/inspector';
import { documentIssues } from '../src/lib/pdf/issues';

// The expectations follow what PDFium (@embedpdf/engine) does with each fixture: the page size it reports says which copy
// of the catalogue it reads, and the scripted copy's /OpenAction shows up in its document actions.

const inspect = async (bytes: Uint8Array) => {
  const document = await new PdfInspector().open(bytes, 'catalogue.pdf');
  const objects = new Map(
    document.objects.map((object) => {
      return [object.id, object];
    })
  );

  return { actions: documentActions(document, objects), document };
};

type Section = { format: 'table' | 'stream' | 'hybrid'; catalogue: string; xrefStm?: string };

const table = (catalogue: string): Section => {
  return { catalogue, format: 'table' };
};

const stream = (catalogue: string): Section => {
  return { catalogue, format: 'stream' };
};

const hybrid = (catalogue: string, xrefStm: string): Section => {
  return { catalogue, format: 'hybrid', xrefStm };
};

const REBUILD_NOTE =
  "The cross-references give the catalogue no in-use entry, so PDFium rebuilds them by scanning the file and reads an unindexed copy of object 1 as the catalogue. Actions are read from the cross-reference entries, so PDFium may run actions that are not listed. The objects PDFium reads aren't indexed, so Keys search doesn't find them either. Issues gives their offsets.";
const OLDER_NOTE =
  "The cross-references give the catalogue no in-use entry, but PDFium doesn't apply the entry that marks it free and reads an older copy of object 1 as the catalogue. Actions are read from the cross-reference entries, so PDFium may run actions that are not listed. The objects PDFium reads aren't indexed, so Keys search doesn't find them either. Issues gives their offsets.";

const rebuildWarning = (offset: number, generation = 0) => {
  const at = generation ? `offset ${offset}, generation ${generation}` : `offset ${offset}`;

  return `Object 1 ${generation}: the cross-references give the catalogue no in-use entry, so the inspector reads none. PDFium rebuilds the cross-references by scanning the file and reads the last copy, at ${at}.`;
};

const catalogueIssue = (document: Awaited<ReturnType<typeof inspect>>['document']) => {
  return documentIssues(document).find((issue) => {
    return issue.title === 'Catalogue without a cross-reference entry';
  });
};

describe('a catalogue the cross-references give no in-use entry', () => {
  it.each<[string, Section[]]>([
    ['a classic table marks it free with generation 0', [table('free')]],
    ['a classic table marks it free with generation 1', [table('freed')]],
    ['a classic table leaves it out', [table('omit')]],
    ['a cross-reference stream marks it free with generation 0', [stream('free')]],
    ['a cross-reference stream marks it free with generation 1', [stream('freed')]],
    ['two tables mark it free', [table('freed'), table('freed')]],
    ['a table and a newer stream mark it free', [table('freed'), stream('free')]],
    ['a newer table frees the older table entry', [table('plain'), table('freed')]],
    ['a newer stream frees the older stream entry with generation 0', [stream('plain'), stream('free')]],
    ['a newer table frees the older stream entry', [stream('plain'), table('freed')]],
    ['a hybrid update leaves it out of its table and its /XRefStm marks it free', [table('plain'), hybrid('omit', 'free')]],
  ])('warns and notes the copy PDFium reads by rebuilding when %s', async (_, sections) => {
    const fixture = freedCatalogPdf({ sections });
    const { actions, document } = await inspect(fixture.bytes);

    expect(document.catalogId).toBe('1 0');
    expect(document.pages).toEqual([]);
    expect(document.pdfiumRebuild).toEqual({ catalogue: '1 0', count: 0, ids: [], reason: 'unlisted-root' });
    expect(document.warnings).toEqual([rebuildWarning(fixture.catalogs.scripted)]);
    expect(actions.actions).toEqual([]);
    expect(actions.notes[0]).toBe(REBUILD_NOTE);
    expect(catalogueIssue(document)).toMatchObject({ severity: 'warning' });
  });

  it.each(['omit', 'freed'])(
    'warns for a hybrid file whose table marks the catalogue %s and whose /XRefStm marks it free',
    async (kind) => {
      const fixture = hybridConflictPdf({ stream: 'free', table: kind });
      const { actions, document } = await inspect(fixture.bytes);

      expect(document.warnings).toEqual([rebuildWarning(fixture.catalogs.scripted)]);
      expect(actions.notes[0]).toBe(REBUILD_NOTE);
    }
  );

  it.each<[string, Section[]]>([
    ['a newer table marks it free with generation 0', [table('plain'), table('free')]],
    ['two newer tables mark it free with generation 0', [table('plain'), table('free'), table('free')]],
    ['a newer table marks the stream entry free with generation 0', [stream('plain'), table('free')]],
    ['a hybrid update marks it free in its table only', [table('plain'), hybrid('free', 'omit')]],
  ])('names the older entry PDFium keeps, without a rebuild, when %s', async (_, sections) => {
    const fixture = freedCatalogPdf({ sections });
    const { actions, document } = await inspect(fixture.bytes);

    expect(document.pdfiumRebuild).toEqual({ catalogue: '1 0', count: 0, ids: [], reason: 'older-root' });
    expect(document.warnings).toEqual([
      `Object 1 0: the cross-references give the catalogue no in-use entry, so the inspector reads none. PDFium doesn't apply the entry that marks it free and reads an older entry, at offset ${fixture.catalogs.plain}.`,
    ]);
    expect(actions.notes[0]).toBe(OLDER_NOTE);
    expect(catalogueIssue(document)).toMatchObject({ severity: 'warning' });
  });

  it('rebuilds when a free entry with generation 1 comes after the one with generation 0', async () => {
    const fixture = freedCatalogPdf({ sections: [table('plain'), table('freed'), table('free')] });
    const { document } = await inspect(fixture.bytes);

    expect(document.warnings).toEqual([rebuildWarning(fixture.catalogs.scripted)]);
  });

  it('names an earlier copy with a higher generation, which the rebuild keeps', async () => {
    const fixture = freedCatalogPdf({
      copies: [
        ['scripted', 1],
        ['plain', 0],
      ],
      sections: [table('freed')],
    });
    const { document } = await inspect(fixture.bytes);

    expect(document.warnings).toEqual([rebuildWarning(fixture.catalogs.scripted, 1)]);
  });

  it('lists the other objects the rebuild reads differently after the catalogue', async () => {
    const pages = '<< /Type /Pages /Kids [3 0 R] /Count 1 >>';
    const fixture = hybridLayoutPdf({
      objects: [
        ['catalogue', 1, '<< /Type /Catalog /Pages 2 0 R >>'],
        ['pages', 2, pages],
        ['page', 3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>'],
        ['newPages', 2, pages.replace('/Count 1', '/Count 1 /Rotate 90')],
      ],
      stream: { 1: 'free' },
      table: { 2: 'pages', 3: 'page' },
    });
    const { actions, document } = await inspect(fixture.bytes);

    expect(document.pdfiumRebuild).toEqual({ catalogue: '1 0', count: 1, ids: ['2 0'], reason: 'unlisted-root' });
    expect(document.warnings).toEqual([
      rebuildWarning(fixture.offsets.catalogue),
      `Object 2 0: PDFium reads a different object for this number. The cross-references give the catalogue no in-use entry, so PDFium rebuilds them by scanning the file and takes the last copy, at offset ${fixture.offsets.newPages}. The inspector uses the cross-reference entry, offset ${fixture.offsets.pages}.`,
    ]);
    expect(actions.notes[0]).toContain('reads an unindexed copy of object 1 as the catalogue and a different object for object number 2.');
  });

  it.each<[string, Section[]]>([
    ['a table marks it free', [table('freed')]],
    ['a cross-reference stream marks it free', [stream('free')]],
  ])('stays quiet when %s and the file holds no copy, as PDFium then fails to open it', async (_, sections) => {
    const { document } = await inspect(freedCatalogPdf({ copies: [], sections }).bytes);

    expect(document.pdfiumRebuild).toBeUndefined();
    expect(document.warnings).toEqual([]);
  });
});

describe('a catalogue with an in-use entry', () => {
  it.each<[string, Section[]]>([
    ['a classic table', [table('plain')]],
    ['a cross-reference stream', [stream('plain')]],
    ['a newer table that gives the entry an older table marks free', [table('free'), table('plain')]],
  ])('stays quiet for %s', async (_, sections) => {
    const { actions, document } = await inspect(freedCatalogPdf({ sections }).bytes);

    expect(document.pages).toEqual(['3 0']);
    expect(document.pdfiumRebuild).toBeUndefined();
    expect(document.warnings).toEqual([]);
    expect(actions.notes).toEqual([]);
  });

  it.each<[string, () => { bytes: Uint8Array }]>([
    ['a minimal file', minimalPdf],
    ['a file with object streams', compressedPdf],
    [
      'a hybrid-reference file',
      () => {
        return compressedPdf(true);
      },
    ],
    ['an incrementally updated file', incrementalPdf],
  ])('stays quiet for %s', async (_, make) => {
    const { document } = await inspect(make().bytes);

    expect(document.pdfiumRebuild).toBeUndefined();
    expect(document.warnings).toEqual([]);
  });
});
