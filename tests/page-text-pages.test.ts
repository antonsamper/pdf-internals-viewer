import { describe, expect, it } from 'vitest';

// @ts-expect-error Node ESM fixture generators have no declaration file.
import { classicPdf, olderKidsCopyPdf } from '../scripts/fixtures/pdf-fixtures.mjs';
import { runDocumentSearch } from '../src/lib/pdf/document-search';
import { PdfInspector } from '../src/lib/pdf/inspector';

const drawn = (word: string) => {
  const content = `BT /F1 12 Tf 72 700 Td (${word} term) Tj ET`;

  return `<< /Length ${content.length} >>\nstream\n${content}\nendstream`;
};

const page = (contents: number, type = '/Type /Page') => {
  return `<< ${type} /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents ${contents} 0 R >>`;
};

const pages = (kids: string, count: number) => {
  return `<< /Type /Pages /Kids [${kids}] /Count ${count} >>`;
};

/** Page object 3 draws "alpha term" and 7 draws "beta term". */
const fileWith = (objects: Record<number, string>): Uint8Array => {
  return classicPdf(
    Object.entries({
      1: '<< /Type /Catalog /Pages 2 0 R >>',
      3: page(4),
      4: drawn('alpha'),
      5: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
      6: drawn('beta'),
      7: page(6),
      ...objects,
    }).map(([number, body]) => {
      return [Number(number), body];
    })
  ).bytes;
};

/** Searches with the real PDFium, which numbers the pages itself. */
const search = async (bytes: Uint8Array, term = 'term') => {
  const inspector = new PdfInspector();
  const document = await inspector.open(bytes);
  const outcome = await runDocumentSearch({
    bytes,
    checkStream: async (id) => {
      return inspector.readStream(id, 'decoded', 'check');
    },
    document,
    isCurrent: () => {
      return true;
    },
    objectMap: new Map(
      document.objects.map((object) => {
        return [object.id, object];
      })
    ),
    objects: document.objects,
    password: undefined,
    readStream: async (id, mode) => {
      return inspector.readStream(id, mode);
    },
    scope: 'pageText',
    signal: new AbortController().signal,
    term,
  });

  return {
    found: outcome?.found.map(({ label, pageText, snippet }) => {
      return `${label}: ${pageText?.pageId} ${snippet?.before.trim()}`;
    }),
    leftOut: outcome?.leftOut,
  };
};

describe('pages that PDFium finds page text on', () => {
  it.each<[string, string, string[], number]>([
    ['lists a page without /Type', pages('3 0 R 7 0 R', 2), ['Page 1: 3 0 alpha', 'Page 2: 7 0 beta'], 0],
    ['leaves out a page written directly in /Kids', pages(`${page(4)} 7 0 R`, 2), ['Page 2: 7 0 beta'], 1],
    ['leaves out nested pages written directly in /Kids', pages(`${pages(page(4), 1)} ${page(6)} 3 0 R`, 3), ['Page 3: 3 0 alpha'], 2],
    ['still lists other pages when PDFium stops before the last one', pages(`7 0 R ${page(4)} 3 0 R`, 2), ['Page 1: 7 0 beta'], 1],
  ])('%s', async (_, root, found, leftOut) => {
    expect(await search(fileWith({ 2: root, 3: page(4, '') }))).toEqual({ found, leftOut });
  });

  it.each(['generation', 'xrefStm'])('lists no wrong page when PDFium reads an older copy of /Kids (%s)', async (kind) => {
    const { bytes } = olderKidsCopyPdf(kind);

    // Pages gives "Banana term" as page 1, while PDFium finds "Apple term" there.
    expect(await search(bytes, 'Apple')).toEqual({ found: [], leftOut: 1 });
    expect(await search(bytes)).toEqual({ found: [], leftOut: 2 });
  });
});
