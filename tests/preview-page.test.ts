import { localEngine } from '@embedpdf/engine';
import { describe, expect, it } from 'vitest';

// @ts-expect-error Node ESM fixture generators have no declaration file.
import { deepKidsPdf, repeatedPagesPdf } from '../scripts/fixtures/pdf-fixtures.mjs';
import { PdfInspector } from '../src/lib/pdf/inspector';
import { pageNotLoadedMessage, previewPosition } from '../src/lib/pdf/preview-page';

const INLINE = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] >>';

const loadedPages = async (bytes: Uint8Array) => {
  const engine = localEngine();

  try {
    const document = await engine.open({ bytes: bytes.slice().buffer, kind: 'bytes' });

    return (await document.pages.list()).pages;
  } finally {
    await engine.destroy();
  }
};

/** PDFium's number for each page the inspector lists. */
const numbersFor = (listed: string[], loaded: Parameters<typeof previewPosition>[2]) => {
  return listed.map((id, index) => {
    return previewPosition({ id, number: index + 1 }, listed, loaded).current;
  });
};

const numbersIn = async (bytes: Uint8Array) => {
  const { pages } = await new PdfInspector().open(bytes);

  return numbersFor(pages, await loadedPages(bytes));
};

const refs = (...numbers: number[]) => {
  return numbers.map((objectNumber) => {
    return { ref: { objectNumber } };
  });
};

const THREE = '[3 0 R 4 0 R 5 0 R]';

describe('the page the preview shows', () => {
  it.each<[string, string, number | undefined, (number | undefined)[]]>([
    ['a right /Count', THREE, 3, [1, 2, 3]],
    ['a low /Count', THREE, 2, [1, 2, undefined]],
    ['a /Count of 0', THREE, 0, [1, 2, 3]],
    ['a negative /Count', THREE, -2, [1, 2, 3]],
    ['no /Count', THREE, undefined, [1, 2, 3]],
    ['a repeated page', '[3 0 R 3 0 R 5 0 R]', 3, [1, 2, 3]],
    ['a repeated page listed again past the /Count', '[3 0 R 4 0 R 3 0 R]', 2, [1, 2, undefined]],
    ['a page listed with another generation', '[3 1 R 4 0 R 5 0 R]', 2, [1, 2, undefined]],
    // PDFium reads pages 3, 4 and 3 again.
    ['a loop PDFium goes round', '[3 0 R 6 0 R 5 0 R]', 3, [1, 2, undefined]],
  ])('is the selected one or none with %s', async (_, kids, count, numbers) => {
    const nodes = [[6, '<< /Type /Pages /Parent 2 0 R /Kids [4 0 R 2 0 R] /Count 2 >>']];

    expect(await numbersIn(repeatedPagesPdf({ count, kids, nodes }).bytes)).toEqual(numbers);
  });

  it('is the page after an inline page, which PDFium gives a number of its own', async () => {
    const { bytes } = repeatedPagesPdf({ count: 3, kids: `[3 0 R ${INLINE} 5 0 R]` });
    const { pages } = await new PdfInspector().open(bytes);

    expect(previewPosition({ id: '5 0', number: 3 }, pages, await loadedPages(bytes)).current).toBe(3);
  });

  it('is every page of a deep tree PDFium still loads', async () => {
    expect(await numbersIn(deepKidsPdf(1024, [0]).bytes)).toEqual([1, 2]);
  });

  it('is found under another number when PDFium lists more pages before it', () => {
    // Pages leaves out repeats past its limit.
    expect(numbersFor(['3 0', '3 0', '4 0', '3 0', '5 0'], refs(3, 3, 3, 3, 4, 3, 5))).toEqual([1, 2, 5, 4, 7]);
  });

  it('has its neighbours either side', () => {
    expect(previewPosition({ id: '4 0', number: 2 }, ['3 0', '4 0'], refs(3, 4))).toEqual({ current: 2, next: 3, previous: 1 });
  });

  it.each([
    ['past the pages PDFium loads', 5, { next: 5, previous: 2 }],
    ['just past them', 3, { next: 3, previous: 2 }],
    ['under a number PDFium gives another page', 2, { next: 2, previous: 1 }],
    ['first', 1, { next: 1, previous: 0 }],
  ])('leads back to the pages PDFium loads from one it does not, %s', (_, number, neighbours) => {
    expect(previewPosition({ id: '9 0', number }, [], refs(3, 4))).toEqual({ current: undefined, ...neighbours });
  });

  it.each([
    [0, 1],
    [2, 2],
    [9, 3],
  ])("takes PDFium's own number %i as page %i of 3", (number, current) => {
    expect(previewPosition(number, ['9 0'], refs(3, 4, 5)).current).toBe(current);
  });

  it('is page 1 until PDFium has listed its pages', () => {
    expect(previewPosition({ id: '5 0', number: 3 }, ['3 0', '4 0', '5 0'], []).current).toBe(1);
    expect(previewPosition(3, [], []).current).toBe(1);
  });

  it('says which page PDFium does not load, and how many it does', () => {
    expect(pageNotLoadedMessage({ id: '5 0', number: 3 }, 2)).toBe(
      'PDFium doesn’t load page 3 (5 0 obj), so the preview can’t show it. PDFium loads 2 pages from this PDF. This can happen when the page tree’s /Count is lower than the number of pages it holds, when a /Kids entry leads back up the tree, or when PDFium reads another copy of the page tree.'
    );
    expect(pageNotLoadedMessage({ id: '5 0', number: 1200 }, 1)).toContain(
      'page 1,200 (5 0 obj), so the preview can’t show it. PDFium loads 1 page from'
    );
  });
});
