import { describe, expect, it, vi } from 'vitest';

import type * as Limits from '../src/lib/pdf/limits';

// @ts-expect-error Node ESM fixture generators have no declaration file.
import { KEPT_OBJECT_BODIES, hybridLayoutPdf, keptObjectPdf, xrefSectionsPdf } from '../scripts/fixtures/action-fixtures.mjs';
import { documentActions } from '../src/lib/pdf/document-actions';
import { PdfInspector } from '../src/lib/pdf/inspector';

// Small limits keep the fixtures small. The scan counts every "N G obj", including the /XRefStm stream object.
vi.mock('../src/lib/pdf/limits', async (importOriginal) => {
  return { ...(await importOriginal<typeof Limits>()), MAX_REBUILD_COMPARISONS: 1, MAX_REBUILD_HEADERS: 6 };
});

const CATALOGUE = '<< /Type /Catalog /Pages 2 0 R >>';
const SCRIPTED = '<< /Type /Catalog /Pages 2 0 R /OpenAction << /S /JavaScript /JS (app.alert\\(1\\);) >> >>';
const OBJECTS = [
  ['catalogue', 1, CATALOGUE],
  ['pages', 2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
  ['page', 3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>'],
];
const LAYOUT = { stream: { 1: 'catalogue' }, table: { 2: 'pages', 3: 'page' } };

describe('the PDFium rebuild check limit', () => {
  it('says the check is incomplete when padding headers come before the copy PDFium reads', async () => {
    const padding = Array.from({ length: 5 }, (_, index) => {
      return [`padding${index}`, 20 + index, 'null'];
    });
    const fixture = hybridLayoutPdf({ ...LAYOUT, objects: [...OBJECTS, ...padding, ['scripted', 1, SCRIPTED]] });
    const document = await new PdfInspector().open(fixture.bytes);
    const notes = documentActions(
      document,
      new Map(
        document.objects.map((object) => {
          return [object.id, object];
        })
      )
    ).notes;

    expect(document.pdfiumRebuild).toEqual({ count: 0, ids: [], limited: true, reason: 'root' });
    expect(document.warnings).toEqual([
      'PDFium rebuild: the check for objects that PDFium reads differently is incomplete, because it reached the inspection limit of 6 object headers.',
    ]);
    expect(notes[0]).toContain('The check stopped early, so other objects may differ too.');
  });

  it('says the check is incomplete when the catalogue has no in-use entry and its copy is past the header limit', async () => {
    const padding = Array.from({ length: 5 }, (_, index) => {
      return [`padding${index}`, 20 + index, 'null'];
    });
    const fixture = hybridLayoutPdf({
      objects: [...OBJECTS.slice(1), ...padding, ['scripted', 1, SCRIPTED]],
      stream: { 1: 'free' },
      table: { 2: 'pages', 3: 'page' },
    });
    const document = await new PdfInspector().open(fixture.bytes);
    const notes = documentActions(
      document,
      new Map(
        document.objects.map((object) => {
          return [object.id, object];
        })
      )
    ).notes;

    expect(document.pdfiumRebuild).toEqual({ count: 0, ids: [], limited: true, reason: 'unlisted-root' });
    expect(document.warnings).toEqual([
      'PDFium rebuild: the check for objects that PDFium reads differently is incomplete, because it reached the inspection limit of 6 object headers.',
    ]);
    expect(notes[0]).toBe(
      "The cross-references give the catalogue no in-use entry, so PDFium rebuilds them by scanning the file. Actions are read from the cross-reference entries, so PDFium may run actions that are not listed. The check stopped early, so other objects may differ too. The objects PDFium reads aren't indexed, so Keys search doesn't find them either. Issues gives their offsets."
    );
  });

  it('gives both outcomes for a packed catalogue PDFium may have read before an /XRefStm stream failed to load', async () => {
    const { bytes } = xrefSectionsPdf({
      encrypt: true,
      sections: [
        { objects: [...OBJECTS.slice(1), ['packed', 30, [[1, CATALOGUE]]]], table: { 2: 'pages', 3: 'page', 30: 'packed' } },
        { stream: { id: 11, keys: '/Size 60 /W [1 4 2]', rows: { 1: 'packed.1' } } },
        { objects: [['copy', 30, [[1, SCRIPTED]]]], stream: { id: 12, keys: '/Size 60 /W [1 4]' } },
      ],
      tail: '20 0 obj\nnull\nendobj\n',
    });
    const document = await new PdfInspector().open(bytes);

    expect(document.pdfiumRebuild).toMatchObject({ limited: true, reason: 'xrefstm-rebuild', withoutCatalogue: 'possible' });
    expect(document.warnings.join(' ')).toContain(
      "and the inspector found no copy outside an object stream for it to read. If it read the entry, index 0 of object stream 30, before the stream failed to load, it keeps that entry, which now leads to a different copy of that object stream. With neither, it has no catalogue and can't open the file."
    );
  });

  it('finds the later copy when the file stays within the limit', async () => {
    const document = await new PdfInspector().open(hybridLayoutPdf({ ...LAYOUT, objects: [...OBJECTS, ['scripted', 1, SCRIPTED]] }).bytes);

    expect(document.pdfiumRebuild).toEqual({ count: 1, ids: ['1 0'], reason: 'root' });
  });

  it('lists copies past the comparison limit without comparing them, and says so', async () => {
    const document = await new PdfInspector().open(
      hybridLayoutPdf({ ...LAYOUT, objects: [...OBJECTS, ['catalogueCopy', 1, CATALOGUE], ['pagesCopy', 2, OBJECTS[1][2]]] }).bytes
    );

    expect(document.pdfiumRebuild).toMatchObject({ count: 1, limited: true, reason: 'root' });
    expect(document.warnings.at(-1)).toBe(
      'PDFium rebuild: the check for objects that PDFium reads differently is incomplete, because it reached the inspection limit of 1 byte comparisons, or compared as many bytes as the file has, so some copies listed may be identical.'
    );
  });

  it('lists no object with a single copy past the comparison limit when the entries lead past the first digits of the objects', async () => {
    const objects = [
      ['catalogue', 1, '<< /Type /Catalog /Pages 12 0 R >>'],
      ['pages', 12, '<< /Type /Pages /Kids [13 0 R] /Count 1 >>'],
      ['page', 13, '<< /Type /Page /Parent 12 0 R /MediaBox [0 0 612 792] >>'],
      ['info', 14, '<< /Title (Single) >>'],
    ];
    const build = (at: Record<string, number>) => {
      const table = { 1: 3, 12: at.pages + 1, 13: at.page + 1, 14: at.info + 1 };

      return xrefSectionsPdf({ sections: [{ objects, table }, { table: { 1: 'catalogue' } }] });
    };

    const { offsets } = build({ info: 0, page: 0, pages: 0 });
    const document = await new PdfInspector().open(build(offsets).bytes);

    expect(document.pages).toHaveLength(1);
    expect(document.pdfiumRebuild).toBeUndefined();
  });

  it('lists nothing past the comparison limit when the rebuild finds no catalogue', async () => {
    const table = { 1: 3, 2: 'pages', 3: 'page' };
    const { bytes } = xrefSectionsPdf({
      sections: [{ objects: OBJECTS.slice(1), table }],
      tail: `2 0 obj\n${OBJECTS[1][2]}\nendobj\n3 0 obj\n${OBJECTS[2][2]}\nendobj\n`,
    });
    const document = await new PdfInspector().open(bytes);

    expect(document.pdfiumRebuild).toBeUndefined();
  });

  it('stops checking objects PDFium reads through older entries at the comparison limit, and says so', async () => {
    const document = await new PdfInspector().open(
      keptObjectPdf({
        sections: [
          {
            entries: { 2: 'small', 4: 'scripted' },
            format: 'table',
            objects: [
              ['small', 2, KEPT_OBJECT_BODIES.smallTree, 1],
              ['scripted', 4, KEPT_OBJECT_BODIES.script, 1],
            ],
          },
          {
            entries: { 2: 'letter', 4: 'uri' },
            format: 'table',
            objects: [
              ['letter', 2, KEPT_OBJECT_BODIES.letterTree],
              ['uri', 4, KEPT_OBJECT_BODIES.uri],
            ],
          },
        ],
      }).bytes
    );

    expect(document.pdfiumRebuild).toEqual({ count: 1, ids: ['2 0'], limited: true, reason: 'generation-objects' });
    expect(document.warnings.at(-1)).toBe(
      "PDFium rebuild: the check for objects that PDFium reads differently is incomplete, because it reached the inspection limit of 1 entries that PDFium keeps over the inspector's, or 32 MiB of the objects they lead to, so other objects that PDFium reads through such entries may not be listed."
    );
  });

  it('still says it left out older entries when PDFium rebuilds and may not open the file', async () => {
    const { bytes } = xrefSectionsPdf({
      sections: [
        {
          objects: [
            ['kept', 1, '42', 1],
            ['tree', 2, '<< /Type /Pages /Kids [3 0 R] >>'],
            OBJECTS[2],
            ['old20', 20, '(old)', 1],
            ['old21', 21, '(old)', 1],
          ],
          stream: { id: 11, keys: '/Size 60 /W [1 4 2]', rows: { 3: 'page' } },
          table: { 1: 'kept', 2: 'tree', 20: 'old20', 21: 'old21' },
        },
        {
          objects: [
            ['catalogue', 1, CATALOGUE],
            ['new20', 20, '(new)'],
            ['new21', 21, '(new)'],
          ],
          table: { 1: 'catalogue', 20: 'new20', 21: 'new21' },
        },
      ],
      tail: 'trailer\n<< /Root 9 0 R >>\ntrailer\n<< /Root 1 0 R >>\n',
    });
    const document = await new PdfInspector().open(bytes);

    expect(document.pdfiumRebuild).toMatchObject({ limited: true, unusableCatalogue: 'possible' });
    expect(document.warnings.join(' ')).toContain("entries that PDFium keeps over the inspector's");
  });
});
