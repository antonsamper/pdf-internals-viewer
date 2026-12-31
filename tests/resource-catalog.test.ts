import { expect, it } from 'vitest';

// @ts-expect-error shared JavaScript fixture generator
import { embeddedFilesPdf, classicPdf, minimalPdf } from '../scripts/fixtures/pdf-fixtures.mjs';
import { PdfInspector } from '../src/lib/pdf/inspector';
import { resourceCatalog } from '../src/lib/pdf/resource-catalog';

it('lists named attachments once and exposes downloads on font entries', async () => {
  const doc = await new PdfInspector().open(embeddedFilesPdf().bytes);
  const entries = resourceCatalog(
    new Map(
      doc.objects.map((object) => {
        return [object.id, object];
      })
    )
  );
  const attachments = entries.filter((entry) => {
    return entry.kind === 'Attachment';
  });

  expect(attachments).toHaveLength(1);
  expect(attachments[0].object.id).toBe('6 0');
  expect(
    attachments[0].downloads.map((asset) => {
      return asset.filename;
    })
  ).toEqual(['report.txt']);
  expect(
    entries
      .filter((entry) => {
        return entry.kind === 'Font';
      })
      .every((entry) => {
        return entry.downloads[0].subset;
      })
  ).toBe(true);
});

it('includes embedded file streams without named file specifications', async () => {
  const fixture = classicPdf([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [] /Count 0 >>'],
    [4, '<< /Type /EmbeddedFile /Length 3 >>\nstream\nabc\nendstream'],
  ]);
  const doc = await new PdfInspector().open(fixture.bytes);
  const entries = resourceCatalog(
    new Map(
      doc.objects.map((object) => {
        return [object.id, object];
      })
    )
  );

  expect(entries).toHaveLength(1);
  expect(entries[0].kind).toBe('Attachment');
  expect(entries[0].downloads[0].filename).toBe('attachment-4-0.bin');
});

it('keeps a file specification whose name was cleaned beside one that names the stream the same way', async () => {
  const fixture = classicPdf([
    [1, '<< /Type /Catalog /Pages 2 0 R /Names << /EmbeddedFiles << /Names [(a) 5 0 R (b) 6 0 R] >> >> >>'],
    [2, '<< /Type /Pages /Kids [] /Count 0 >>'],
    [4, '<< /Type /EmbeddedFile /Length 3 >>\nstream\nabc\nendstream'],
    [5, '<< /Type /Filespec /F (invoice.pdf) /EF << /F 4 0 R >> >>'],
    [6, '<< /Type /Filespec /F (invoice.pdf ) /EF << /F 4 0 R >> >>'],
    [7, '<< /Type /Filespec /F (invoice.pdf) /EF << /F 4 0 R >> >>'],
  ]);
  const doc = await new PdfInspector().open(fixture.bytes);
  const entries = resourceCatalog(
    new Map(
      doc.objects.map((object) => {
        return [object.id, object];
      })
    )
  );

  // 7 0 names the stream as 5 0 does, so it adds no row. 6 0's stored name was cleaned, so it keeps its own.
  expect(
    entries.map((entry) => {
      return [
        entry.object.id,
        entry.downloads.map((asset) => {
          return [asset.filename, asset.storedName];
        }),
      ];
    })
  ).toEqual([
    ['5 0', [['invoice.pdf', undefined]]],
    ['6 0', [['invoice.pdf', 'invoice.pdf ']]],
  ]);
});

it('retains fonts without downloadable embedded programs', async () => {
  const doc = await new PdfInspector().open(minimalPdf().bytes);
  const fonts = resourceCatalog(
    new Map(
      doc.objects.map((object) => {
        return [object.id, object];
      })
    )
  ).filter((entry) => {
    return entry.kind === 'Font';
  });

  expect(fonts).toHaveLength(1);
  expect(fonts[0].downloads).toEqual([]);
});

it.each([
  '/Names << /EmbeddedFiles << /Names [(inline.txt) << /Type /Filespec /F (inline.txt) /EF << /F 4 0 R >> >>] >> >>',
  '/AF [<< /Type /Filespec /UF (inline.txt) /EF << /UF 4 0 R >> >>]',
  '/Annots [<< /Subtype /FileAttachment /FS << /F (inline.txt) /EF << /F 4 0 R >> >> >>]',
])('finds a nested direct file specification without an EmbeddedFile type: %s', async (nested) => {
  const fixture = classicPdf([
    [1, `<< /Type /Catalog /Pages 2 0 R ${nested} >>`],
    [2, '<< /Type /Pages /Kids [] /Count 0 >>'],
    [4, '<< /Length 3 >>\nstream\nabc\nendstream'],
  ]);
  const doc = await new PdfInspector().open(fixture.bytes);
  const entries = resourceCatalog(
    new Map(
      doc.objects.map((object) => {
        return [object.id, object];
      })
    )
  );

  expect(entries).toHaveLength(1);
  expect(entries[0].kind).toBe('Attachment');
  expect(entries[0].downloads).toEqual([
    {
      filename: 'inline.txt',
      kind: 'attachment',
      streamId: '4 0',
      subset: false,
    },
  ]);
});

const composite = (list: string) => {
  return `<< /Type /Font /Subtype /Type0 /BaseFont /A /DescendantFonts ${list} >>`;
};

const inner = '<< /Type /Font /Subtype /CIDFontType2 /BaseFont /A >>';

it.each<[string, string, Record<number, string>, [string, string | undefined][]]>([
  ['one card for a composite font', '5 0 R', { 5: composite('[6 0 R]'), 6: inner }, [['5 0', '6 0']]],
  ['one card when the list is an object', '5 0 R', { 5: composite('7 0 R'), 6: inner, 7: '[6 0 R]' }, [['5 0', '6 0']]],
  [
    'a card for each composite font that shares an inner one',
    '5 0 R /F2 7 0 R',
    { 5: composite('[6 0 R]'), 6: inner, 7: composite('[6 0 R]') },
    [
      ['5 0', '6 0'],
      ['7 0', '6 0'],
    ],
  ],
  [
    'a card for an inner font that a page also lists',
    '5 0 R /F2 6 0 R',
    { 5: composite('[6 0 R]'), 6: inner },
    [
      ['5 0', '6 0'],
      ['6 0', undefined],
    ],
  ],
  ['a card for an inner font alone', '6 0 R', { 6: inner }, [['6 0', undefined]]],
  ['a card for a composite font that lists itself', '5 0 R', { 5: composite('[5 0 R]') }, [['5 0', undefined]]],
  [
    'cards for composite fonts that list each other',
    '5 0 R',
    { 5: composite('[6 0 R]'), 6: composite('[5 0 R]') },
    [
      ['5 0', undefined],
      ['6 0', undefined],
    ],
  ],
])('gives %s', async (_, fonts, objects, cards) => {
  const { bytes } = classicPdf([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 9 9] /Resources << /Font << /F1 ${fonts} >> >> >>`],
    ...Object.entries(objects).map(([id, source]) => {
      return [Number(id), source];
    }),
  ]);
  const doc = await new PdfInspector().open(bytes);
  const entries = resourceCatalog(
    new Map(
      doc.objects.map((object) => {
        return [object.id, object];
      })
    )
  );

  expect(
    entries.map((entry) => {
      return [entry.object.id, entry.inner];
    })
  ).toEqual(cards);
});
