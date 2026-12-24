import { localEngine } from '@embedpdf/engine';
import { describe, expect, it } from 'vitest';

import type { PdfValue } from '../src/lib/pdf/types';

// @ts-expect-error Node ESM fixture generators have no declaration file.
import { KEPT_OBJECT_BODIES, keptObjectPdf } from '../scripts/fixtures/action-fixtures.mjs';
// @ts-expect-error Node ESM fixture generators have no declaration file.
import { deepKidsPdf, repeatedPagesPdf } from '../scripts/fixtures/pdf-fixtures.mjs';
import { PdfInspector } from '../src/lib/pdf/inspector';
import { pageNotLoadedMessage, previewPosition, selectedPreviewPage } from '../src/lib/pdf/preview-page';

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

const UNTYPED = '<< /MediaBox [0 0 300 200] >>';

/** The page to preview after selecting each object, by object number. */
const selectedIn = async (bytes: Uint8Array) => {
  const document = await new PdfInspector().open(bytes);
  const objects = new Map(
    document.objects.map((object) => {
      return [object.id, object];
    })
  );

  return {
    document,
    select: (number: number) => {
      return selectedPreviewPage({ id: `${number} 0` }, document, objects);
    },
  };
};

describe('the page to preview for a selected object', () => {
  it('is a page Pages lists, with its number', async () => {
    const { select } = await selectedIn(repeatedPagesPdf({ count: 3, kids: THREE }).bytes);

    expect([3, 4, 5].map(select)).toEqual([
      { id: '3 0', number: 1 },
      { id: '4 0', number: 2 },
      { id: '5 0', number: 3 },
    ]);
  });

  it('is a page object the page tree does not list', async () => {
    const nodes = [
      [6, '<< /Parent 2 0 R /MediaBox [0 0 300 200] >>'],
      [7, UNTYPED],
    ];
    const { select } = await selectedIn(repeatedPagesPdf({ count: 2, kids: '[3 0 R 4 0 R]', nodes }).bytes);

    expect([5, 6].map(select)).toEqual([{ id: '5 0' }, { id: '6 0' }]);
    // Nothing says this dictionary is a page.
    expect(select(7)).toBeUndefined();
  });

  it('is an untyped object whose /Parent is a node without /Type, or has another generation', async () => {
    const nodes = [
      [6, '<< /Parent 2 1 R /MediaBox [0 0 300 200] >>'],
      [7, '<< /Parent 8 0 R /MediaBox [0 0 300 200] >>'],
      [8, '<< /Parent 2 0 R /Kids [4 0 R] >>'],
      // A page isn't a node, so naming one as /Parent doesn't make this a page.
      [9, '<< /Parent 4 0 R >>'],
    ];
    const { document, select } = await selectedIn(repeatedPagesPdf({ count: 2, kids: '[3 0 R 8 0 R]', nodes }).bytes);

    expect(document.pages).toEqual(['3 0', '4 0']);
    expect([6, 7, 9].map(select)).toEqual([{ id: '6 0' }, { id: '7 0' }, undefined]);
  });

  it.each<[string, string, [number, string][]]>([
    ['directly', '[3 0 R 4 0 R 6 0 R 7 0 R]', []],
    ['in an inline node', '[3 0 R 4 0 R << /Type /Pages /Kids [6 0 R 7 0 R] >>]', []],
    ['in an array of its own', '8 0 R', [[8, '[3 0 R 4 0 R 6 0 R 7 0 R]']]],
    ['with another generation', '[3 0 R 4 0 R 8 1 R]', [[8, '<< /Kids [6 1 R 7 1 R] >>']]],
    ['beside a loop', '[3 0 R 4 0 R 8 0 R 6 0 R 7 0 R]', [[8, '<< /Kids [8 0 R] >>']]],
  ])('is every page Pages leaves out past the /Count, listed %s', async (_, kids, extra) => {
    const nodes = [[6, UNTYPED], [7, UNTYPED], ...extra];
    const { document, select } = await selectedIn(repeatedPagesPdf({ count: 2, kids, nodes }).bytes);

    expect(document.pages).toEqual(['3 0', '4 0']);
    expect([6, 7].map(select)).toEqual([{ id: '6 0' }, { id: '7 0' }]);
  });

  it('is found by reading a page the tree lists many times only once', async () => {
    const kids = `[3 0 R 4 0 R ${'6 0 R '.repeat(100)}]`;
    const { document, select } = await selectedIn(repeatedPagesPdf({ count: 2, kids, nodes: [[6, UNTYPED]] }).bytes);
    const page = document.objects.find(({ id }) => {
      return id === '6 0';
    })!.value as Extract<PdfValue, { type: 'dictionary' }>;
    const { entries } = page;
    let reads = 0;

    Object.defineProperty(page, 'entries', {
      get: () => {
        reads++;

        return entries;
      },
    });
    // The font isn't in the tree, so the whole tree is read.
    expect([12, 12].map(select)).toEqual([undefined, undefined]);
    expect(reads).toBe(1);
  });

  it('is not another kind of object, or no object', async () => {
    const nodes = [
      [6, UNTYPED],
      [7, '<< /Type /Pages /Parent 2 0 R /Kids [] >>'],
      [8, '<< /T (Field) /Kids [9 0 R] >>'],
      [9, '<< /Parent 8 0 R /Subtype /Widget >>'],
    ];
    const { document, select } = await selectedIn(repeatedPagesPdf({ count: 2, kids: '[3 0 R 4 0 R 7 0 R 6 0 R]', nodes }).bytes);

    expect(document.uncountedPage).toBe('6 0');
    // The catalogue, two page tree nodes, a form field, its widget, a font, a content stream and a missing object.
    expect([1, 2, 7, 8, 9, 12, 13, 99].map(select)).toEqual(Array(8).fill(undefined));
    expect(selectedPreviewPage({ id: null }, document, new Map())).toBeUndefined();
    expect(selectedPreviewPage({ id: '3 0' }, null, new Map())).toBeUndefined();
  });
});

describe('a page object Pages does not list', () => {
  it('is shown when PDFium loads it from the page tree it reads', async () => {
    const { bytes } = keptObjectPdf({
      sections: [
        { entries: { 2: 'older' }, format: 'table', objects: [['older', 2, KEPT_OBJECT_BODIES.smallTree, 1]] },
        { entries: { 2: 'newer' }, format: 'table', objects: [['newer', 2, KEPT_OBJECT_BODIES.letterTree]] },
      ],
    });
    const { document, select } = await selectedIn(bytes);
    const loaded = await loadedPages(bytes);

    expect(document.pages).toEqual(['5 0']);
    expect(select(3)).toEqual({ id: '3 0' });
    expect(previewPosition(select(3)!, document.pages, loaded).current).toBe(1);
    expect(previewPosition(select(5)!, document.pages, loaded).current).toBeUndefined();
  });

  it('comes after the last page when PDFium does not load it', () => {
    expect(previewPosition({ id: '9 0' }, ['3 0', '4 0'], refs(3, 4))).toEqual({ current: undefined, next: 3, previous: 2 });
  });

  it('is page 1 until PDFium has listed its pages', () => {
    expect(previewPosition({ id: '9 0' }, ['3 0'], []).current).toBe(1);
  });

  it('is named in the message', () => {
    expect(pageNotLoadedMessage({ id: '5 0' }, 2)).toBe(
      'Pages doesn’t list 5 0 obj and PDFium doesn’t load it as a page, so the preview can’t show it. PDFium loads 2 pages from this PDF. This can happen when no /Kids entry in the page tree leads to the page, when the page comes after the number of pages in the page tree’s /Count, or when it has /Kids of its own.'
    );
  });
});
