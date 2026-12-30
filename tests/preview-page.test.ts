import { localEngine } from '@embedpdf/engine';
import { describe, expect, it } from 'vitest';

import type { PreviewPage } from '../src/lib/pdf/preview-page';
import type { PdfValue } from '../src/lib/pdf/types';

// @ts-expect-error Node ESM fixture generators have no declaration file.
import { KEPT_OBJECT_BODIES, keptObjectPdf } from '../scripts/fixtures/action-fixtures.mjs';
// @ts-expect-error Node ESM fixture generators have no declaration file.
import { classicPdf, deepKidsPdf, repeatedPagesPdf } from '../scripts/fixtures/pdf-fixtures.mjs';
import { segmentValue } from '../src/lib/pdf/exploration-trail';
import { PdfInspector } from '../src/lib/pdf/inspector';
import { MAX_ARRAY_ITEMS, MIN_ARRAY_ITEMS } from '../src/lib/pdf/limits';
import { treeMembers } from '../src/lib/pdf/page-tree-members';
import {
  loadedPages,
  pageNotLoadedMessage,
  previewPageAfter,
  previewPosition,
  previewReturn,
  selectedPreviewPage,
  shownPage,
  typedPage,
} from '../src/lib/pdf/preview-page';

const INLINE = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] >>';

/** The object number of each page PDFium loads, as the preview reads them. */
const loadedIn = async (bytes: Uint8Array) => {
  const engine = localEngine();

  try {
    const document = await engine.open({ bytes: bytes.slice().buffer, kind: 'bytes' });

    const nextObjectNumber = document.objectNumbers.take();

    return loadedPages((await document.pages.list()).pages, nextObjectNumber);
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

  return numbersFor(pages, await loadedIn(bytes));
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

    expect(previewPosition({ id: '5 0', number: 3 }, pages, await loadedIn(bytes)).current).toBe(3);
  });

  it('is every page of a deep tree PDFium still loads', async () => {
    expect(await numbersIn(deepKidsPdf(1024, [0]).bytes)).toEqual([1, 2]);
  });

  it('is found under another number when PDFium lists more pages before it', () => {
    // Pages leaves out repeats past its limit.
    expect(numbersFor(['3 0', '3 0', '4 0', '3 0', '5 0'], [3, 3, 3, 3, 4, 3, 5])).toEqual([1, 2, 5, 4, 7]);
  });

  it('has its neighbours either side', () => {
    expect(previewPosition({ id: '4 0', number: 2 }, ['3 0', '4 0'], [3, 4])).toEqual({ current: 2, next: 3, previous: 1 });
  });

  it.each([
    ['past the pages PDFium loads', 5, { next: 5, previous: 2 }],
    ['just past them', 3, { next: 3, previous: 2 }],
    ['under a number PDFium gives another page', 2, { next: 2, previous: 1 }],
    ['first', 1, { next: 1, previous: 0 }],
  ])('leads back to the pages PDFium loads from one it does not, %s', (_, number, neighbours) => {
    expect(previewPosition({ id: '9 0', number }, [], [3, 4])).toEqual({ current: undefined, ...neighbours });
  });

  it.each([
    [0, 1],
    [2, 2],
    [9, 3],
  ])("takes PDFium's own number %i as page %i of 3", (number, current) => {
    expect(previewPosition(number, ['9 0'], [3, 4, 5]).current).toBe(current);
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
      'page 1200 (5 0 obj), so the preview can’t show it. PDFium loads 1 page from'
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
    /** The page the preview is asked for after selecting each object in turn, starting from page 1. */
    selectAll: (...numbers: number[]) => {
      return numbers.reduce<PreviewPage>((earlier, number) => {
        return previewPageAfter(earlier, { id: `${number} 0` }, document, objects);
      }, 1);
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

describe('a page whose /Type is a reference', () => {
  const nodes = [
    [6, '<< /Type 7 0 R /MediaBox [0 0 300 200] >>'],
    [7, '/Page'],
    [8, '<< /Type 9 0 R >>'],
    [9, '/Font'],
    [10, '<< /Type 16 1 R >>'],
    [16, '7 0 R'],
    [17, '<< /Type 17 0 R >>'],
    [18, '<< /Type 99 0 R >>'],
    [19, '<< /Parent 20 0 R >>'],
    [20, '<< /Type 21 0 R >>'],
    [21, '/Pages'],
  ];
  const { bytes } = repeatedPagesPdf({ count: 2, kids: '[3 0 R 4 0 R]', nodes });

  it('is a page when the reference leads to /Page', async () => {
    const { select } = await selectedIn(bytes);

    expect([6, 10].map(select)).toEqual([{ id: '6 0' }, { id: '10 0' }]);
    expect(previewPosition(select(6)!, ['3 0', '4 0'], await loadedIn(bytes)).current).toBeUndefined();
  });

  it('is a page when its /Parent has a /Type that leads to /Pages', async () => {
    expect((await selectedIn(bytes)).select(19)).toEqual({ id: '19 0' });
  });

  it('is not one when the reference leads to another name, itself or nothing', async () => {
    const { select } = await selectedIn(bytes);

    expect([7, 8, 17, 18, 20].map(select)).toEqual(Array(5).fill(undefined));
  });
});

describe('a page tree with an array too long to show', () => {
  const LONG = `3 0 R 4 0 R ${'5 0 R '.repeat(MAX_ARRAY_ITEMS)}`;
  const nodes = [
    [6, UNTYPED],
    [7, '<< /Producer (Not a page) >>'],
  ];

  it.each<[string, string, [number, string][]]>([
    ['in the root', `[${LONG} 6 0 R]`, []],
    ['with another generation', `[${LONG} 6 1 R]`, []],
    ['in an array of its own', '8 0 R', [[8, `[${LONG} 6 0 R]`]]],
    ['in a node of its own', `[${LONG} 8 0 R]`, [[8, '<< /Type /Pages /Kids [6 0 R] >>']]],
    ['in an inline node', `[${LONG} << /Kids [6 0 R] >>]`, []],
  ])('still leads to a page left out, listed %s', async (_, kids, extra) => {
    const { bytes } = repeatedPagesPdf({ count: 2, kids, nodes: [...nodes, ...extra] });
    const { select } = await selectedIn(bytes);

    expect(select(6)).toEqual({ id: '6 0' });
    expect(select(7)).toBeUndefined();
    expect(previewPosition(select(6)!, [], await loadedIn(bytes)).current).toBeUndefined();
  });

  it('leads to a page left out because the values before it use up the limit', async () => {
    // An object that starts with 500,000 other values.
    const values = `[${`[${'0 '.repeat(MAX_ARRAY_ITEMS)}] `.repeat(2)}]`;
    const node = `<< /Type /Pages /PieceInfo ${values} /Kids [${'5 0 R '.repeat(MIN_ARRAY_ITEMS)} 6 0 R] >>`;
    const { document, select } = await selectedIn(
      repeatedPagesPdf({ count: 2, kids: '[3 0 R 4 0 R 8 0 R]', nodes: [...nodes, [8, node]] }).bytes
    );
    const { value } = document.objects.find(({ id }) => {
      return id === '8 0';
    })!;

    expect(segmentValue(value, 'Kids')).toMatchObject({ omitted: 1 });
    expect(select(6)).toEqual({ id: '6 0' });
  });

  it('does not make a page of what else its nodes and inline pages refer to', async () => {
    const inline = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources 6 0 R /PieceInfo 7 0 R >>';
    const { document, select } = await selectedIn(
      repeatedPagesPdf({ count: 2, kids: `[${LONG} ${inline}] /Metadata 8 0 R`, nodes: [...nodes, [8, UNTYPED]] }).bytes
    );
    const root = document.objects.find(({ id }) => {
      return id === '2 0';
    })!;

    // The root's references include all three.
    expect(root.references).toEqual(expect.arrayContaining(['6 0', '7 0', '8 0']));
    expect([6, 7, 8].map(select)).toEqual([undefined, undefined, undefined]);
  });

  it('still leads to its pages when the catalogue is a stream', async () => {
    const { bytes } = classicPdf([
      [1, '<< /Type /Catalog /Pages 2 0 R /Length 0 >>\nstream\n\nendstream'],
      [2, '<< /Type /Pages /Kids [3 0 R 6 0 R] /Count 1 >>'],
      [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] >>'],
      [6, UNTYPED],
      [8, `[${'0 '.repeat(MAX_ARRAY_ITEMS + 1)}]`],
    ]);
    const { document, select } = await selectedIn(bytes);

    expect(document.pages).toEqual(['3 0']);
    expect(document.pageTreeMembers).toBeDefined();
    expect(select(6)).toEqual({ id: '6 0' });
  });

  it('has a value that many object numbers share read once', () => {
    const node = {};
    let reads = 0;

    const members = treeMembers<object>(node, {
      kidsOf: (value) => {
        return value === node
          ? {
              *[Symbol.iterator]() {
                reads++;
                yield* [{ ref: 1 }, { ref: 2 }, { ref: 3 }, node];
              },
            }
          : undefined;
      },
      objects: {
        get: () => {
          return node;
        },
      },
      targetOf: (value) => {
        return 'ref' in value ? (value.ref as number) : undefined;
      },
    });

    expect([...members]).toEqual([1, 2, 3]);
    expect(reads).toBe(1);
  });

  it('is the only kind the worker reads again', async () => {
    const { document } = await selectedIn(repeatedPagesPdf({ count: 2, kids: '[3 0 R 4 0 R 6 0 R]', nodes }).bytes);

    expect(document.pageTreeMembers).toBeUndefined();
  });
});

/** A file where the inspector's page tree lists 5 0 and PDFium's lists 7 0, or the `kids`. */
const twoTreesPdf = (
  body: string,
  { extra = [], kids = [7], newer }: { extra?: [string, number, string][]; kids?: number[]; newer?: string } = {}
): Uint8Array => {
  const older = {
    2: 'older tree',
    7: 'older',
    ...Object.fromEntries(
      extra.map(([key, number]) => {
        return [number, key];
      })
    ),
  };

  return keptObjectPdf({
    sections: [
      {
        entries: older,
        format: 'table',
        objects: [
          [
            'older tree',
            2,
            `<< /Type /Pages /Kids [${kids
              .map((number) => {
                return `${number} 0 R`;
              })
              .join(' ')}] /Count ${kids.length} >>`,
            1,
          ],
          newer === undefined ? ['older', 7, body] : ['older', 7, body, 1],
          ...extra,
        ],
      },
      {
        entries: { 2: 'newer tree', ...(newer === undefined ? {} : { 7: 'newer' }) },
        format: 'table',
        objects: [['newer tree', 2, KEPT_OBJECT_BODIES.letterTree], ...(newer === undefined ? [] : [['newer', 7, newer]])],
      },
    ],
  }).bytes;
};

describe('an object only PDFium can say is a page', () => {
  const FONT = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';

  it.each([
    ['a page without /Type', '<< /MediaBox [0 0 300 300] >>'],
    ['a page with another /Type', '<< /Type /Template /MediaBox [0 0 300 300] >>'],
  ])('is shown when it is %s', async (_, body) => {
    const bytes = twoTreesPdf(body);
    const { document, select, selectAll } = await selectedIn(bytes);
    const loaded = await loadedIn(bytes);

    expect(document.pages).toEqual(['5 0']);
    expect(loaded).toEqual([7]);
    expect(select(7)).toBeUndefined();
    expect(shownPage(selectAll(5, 7), loaded)).toEqual({ id: '7 0' });
    expect(previewPosition(shownPage(selectAll(5, 7), loaded), document.pages, loaded).current).toBe(1);
  });

  it('stays the page to show after selecting an object that is not one, until another page is selected', async () => {
    const bytes = twoTreesPdf('<< /MediaBox [0 0 300 300] >>', { extra: [['unused', 8, UNTYPED]] });
    const { selectAll } = await selectedIn(bytes);
    const loaded = await loadedIn(bytes);

    expect(shownPage(selectAll(5, 7, 8), loaded)).toEqual({ id: '7 0' });
    expect(shownPage(selectAll(5, 8), loaded)).toEqual({ id: '5 0', number: 1 });
    expect(shownPage(selectAll(7, 5), loaded)).toEqual({ id: '5 0', number: 1 });
    // The preview hasn't listed PDFium's pages yet.
    expect(shownPage(selectAll(5, 7), [])).toEqual({ id: '5 0', number: 1 });
    expect(shownPage(selectAll(7, 8), [])).toBe(1);
  });

  it('is the last one selected when PDFium loads several', async () => {
    const bytes = twoTreesPdf(UNTYPED, { extra: [['other', 8, UNTYPED]], kids: [7, 8] });
    const { document, selectAll } = await selectedIn(bytes);
    const loaded = await loadedIn(bytes);

    expect(loaded).toEqual([7, 8]);
    expect(shownPage(selectAll(5, 7, 8), loaded)).toEqual({ id: '8 0' });
    expect(shownPage(selectAll(5, 8, 7), loaded)).toEqual({ id: '7 0' });
    expect(previewPosition(shownPage(selectAll(5, 7, 8), loaded), document.pages, loaded).current).toBe(2);
  });

  it('is remembered once, however often it is selected', async () => {
    const { selectAll } = await selectedIn(twoTreesPdf('<< /MediaBox [0 0 300 300] >>', { extra: [['unused', 8, UNTYPED]] }));

    expect(selectAll(5, 7, 8, 7, 8, 8)).toEqual({ ids: ['7 0', '8 0'], otherwise: { id: '5 0', number: 1 } });
  });

  it('is not shown when PDFium loads another copy of it and the one selected is not a page', async () => {
    const bytes = twoTreesPdf('<< /MediaBox [0 0 300 300] >>', { newer: FONT });
    const { document, selectAll } = await selectedIn(bytes);
    const loaded = await loadedIn(bytes);

    expect(document.pdfiumRebuild?.ids).toContain('7 0');
    expect(loaded).toEqual([7]);
    expect(shownPage(selectAll(5, 7), loaded)).toEqual({ id: '5 0', number: 1 });
  });

  it('is not shown when PDFium reads another copy of it and the inspector does not know', async () => {
    const { bytes } = keptObjectPdf({
      sections: [
        {
          entries: { 2: 'tree', 7: 'font' },
          format: 'table',
          objects: [
            ['tree', 2, KEPT_OBJECT_BODIES.letterTree],
            ['font', 7, FONT],
          ],
        },
        {
          format: 'hybrid',
          objects: [
            ['other tree', 2, '<< /Type /Pages /Kids [7 0 R] /Count 1 >>'],
            ['page', 7, '<< /MediaBox [0 0 300 300] >>'],
          ],
          unsized: true,
          xrefStm: { 2: 'other tree', 7: 'page' },
        },
      ],
    });
    const { document, selectAll } = await selectedIn(bytes);
    const loaded = await loadedIn(bytes);

    expect(document.pdfiumRebuild?.ids ?? []).not.toContain('7 0');
    expect(loaded).toEqual([7]);
    expect(shownPage(selectAll(5, 7), loaded)).toEqual({ id: '5 0', number: 1 });
  });

  it('is missed without a page size of its own, as PDFium could be reading another copy', async () => {
    const bytes = twoTreesPdf('<< /Rotate 0 >>');
    const { selectAll } = await selectedIn(bytes);
    const loaded = await loadedIn(bytes);

    expect(loaded).toEqual([7]);
    expect(shownPage(selectAll(5, 7), loaded)).toEqual({ id: '5 0', number: 1 });
  });

  it('is shown when PDFium loads another copy of it and both are pages', async () => {
    const bytes = twoTreesPdf('<< /MediaBox [0 0 300 300] >>', { newer: '<< /MediaBox [0 0 400 400] >>' });
    const { selectAll } = await selectedIn(bytes);

    expect(shownPage(selectAll(5, 7), await loadedIn(bytes))).toEqual({ id: '7 0' });
  });

  it.each([
    ['an ordinary dictionary', '<< /Producer (Not a page) >>', { id: '5 0', number: 1 }],
    // Pages doesn't list this one, so the preview says PDFium doesn't load it.
    ['a page object', '<< /Type /Page /MediaBox [0 0 300 300] >>', { id: '30 0' }],
  ])('is not %s with the number PDFium makes up for a page written directly in the tree', async (_, body, shown) => {
    const { bytes } = keptObjectPdf({
      sections: [
        {
          entries: { 2: 'tree' },
          format: 'hybrid',
          objects: [
            ['tree', 2, `<< /Type /Pages /Kids [5 0 R ${INLINE}] /Count 2 >>`],
            ['unknown', 30, body],
          ],
          xrefStm: { 30: 'unknown' },
        },
      ],
    });
    const { document, selectAll } = await selectedIn(bytes);
    const loaded = await loadedIn(bytes);
    const page = shownPage(selectAll(5, 30), loaded);

    expect(
      document.objects.map(({ id }) => {
        return id;
      })
    ).toContain('30 0');
    expect(loaded).toEqual([5, undefined]);
    expect(page).toEqual(shown);
    expect(previewPosition(page, document.pages, loaded).current).toBe('number' in (page as object) ? 1 : undefined);
  });

  it('matches every number when PDFium gives none to start from', () => {
    expect(loadedPages([{ ref: { objectNumber: 30 } }], null)).toEqual([30]);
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
    const loaded = await loadedIn(bytes);

    expect(document.pages).toEqual(['5 0']);
    expect(select(3)).toEqual({ id: '3 0' });
    expect(previewPosition(select(3)!, document.pages, loaded).current).toBe(1);
    expect(previewPosition(select(5)!, document.pages, loaded).current).toBeUndefined();
  });

  it('comes after the last page when PDFium does not load it', () => {
    expect(previewPosition({ id: '9 0' }, ['3 0', '4 0'], [3, 4])).toEqual({ current: undefined, next: 3, previous: 2 });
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

describe('a typed page number', () => {
  it.each<[string, number | undefined]>([
    ['7', 7],
    [' 07 ', 7],
    ['0', 1],
    ['62', 61],
    ['9'.repeat(400), 61],
    ['', undefined],
    [' ', undefined],
    ['-1', undefined],
    ['4.5', undefined],
    ['1e1', undefined],
    ['page 7', undefined],
  ])('%j leads to page %s of 61', (text, page) => {
    expect(typedPage(text, 61)).toBe(page);
  });

  it('can have the commas that the total is shown with', () => {
    expect(
      ['1,016', '1016', '1,234,567', '10,16', '1,'].map((text) => {
        return typedPage(text, 1200);
      })
    ).toEqual([1016, 1016, 1200, undefined, undefined]);
  });
});

describe("where the preview's button leads", () => {
  /** Reads a file with both parsers, and returns where the button leads on PDFium's page `page`. */
  const leadsFrom = async (bytes: Uint8Array) => {
    const document = await new PdfInspector().open(bytes);
    const loaded = await loadedIn(bytes);
    const objects = new Map(
      document.objects.map((object) => {
        return [object.id, object];
      })
    );

    return {
      document,
      leads: (page: PreviewPage, selection: Parameters<typeof selectedPreviewPage>[0] = { id: null }, paged = true) => {
        return previewReturn({ document, loaded, objects, page, paged, selection });
      },
      loaded,
      objects,
    };
  };

  const back = { kind: 'selection' };
  const opens = (page: number, id: string, number?: number) => {
    return { kind: 'page', listing: number === undefined ? { id } : { id, number }, page };
  };

  it('is the selected page while the preview shows it, and the shown page after that', async () => {
    const { leads } = await leadsFrom(repeatedPagesPdf({ count: 3, kids: THREE }).bytes);

    expect(leads(2, { id: '4 0' })).toEqual(back);
    expect(leads({ id: '4 0', number: 2 }, { id: '4 0' })).toEqual(back);
    expect(leads(3, { id: '4 0' })).toEqual(opens(3, '5 0', 3));
  });

  it('is an object reached from a page while the preview shows that page', async () => {
    const { leads } = await leadsFrom(repeatedPagesPdf({ count: 3, kids: THREE }).bytes);
    const selection = {
      id: '14 0',
      trail: [
        { id: '4 0', label: 'Page 2', page: 2 },
        { id: '14 0', label: '14 0 obj' },
      ],
    };

    expect(leads(2, selection)).toEqual(back);
    // The preview can still be on another page from before the object was opened.
    expect(leads(1, selection, false)).toEqual(opens(1, '3 0', 1));
  });

  it('is a selection without a page until the reader goes to another page', async () => {
    const { leads } = await leadsFrom(repeatedPagesPdf({ count: 3, kids: THREE }).bytes);

    expect(leads(2, { id: null }, false)).toEqual(back);
    expect(leads(2, { id: '12 0' }, false)).toEqual(back);
    expect(leads(2, { id: null })).toEqual(opens(2, '4 0', 2));
    expect(leads(2, { id: '12 0' })).toEqual(opens(2, '4 0', 2));
  });

  it('is the listing of a repeated page that the preview shows', async () => {
    const { leads } = await leadsFrom(repeatedPagesPdf({ count: 3, kids: '[3 0 R 3 0 R 5 0 R]' }).bytes);
    const first = { id: '3 0', trail: [{ id: '3 0', label: 'Page 1', page: 1 }] };

    expect(leads(1, first)).toEqual(back);
    expect(leads(2, first)).toEqual(opens(2, '3 0', 2));
  });

  it('is the page PDFium shows, not the one Pages has under its number, in a loop', async () => {
    const nodes = [[6, '<< /Type /Pages /Parent 2 0 R /Kids [4 0 R 2 0 R] /Count 2 >>']];
    const { document, leads, loaded } = await leadsFrom(repeatedPagesPdf({ count: 3, kids: '[3 0 R 6 0 R 5 0 R]', nodes }).bytes);

    expect(document.pages).toEqual(['3 0', '4 0', '5 0']);
    expect(loaded).toEqual([3, 4, 3]);
    expect(leads(3)).toEqual(opens(3, '3 0', 1));
    // That page is open already.
    expect(leads(3, { id: '3 0' })).toEqual(back);
  });

  it('is the selection while the preview shows no page', async () => {
    const { document, leads, objects } = await leadsFrom(repeatedPagesPdf({ count: 2, kids: THREE }).bytes);

    expect(leads({ id: '5 0', number: 3 }, { id: '5 0' })).toEqual(back);
    expect(leads(2, { id: '5 0' })).toEqual(opens(2, '4 0', 2));
    expect(previewReturn({ document, loaded: [], objects, page: 2, paged: true, selection: { id: null } })).toEqual(back);
  });

  it('is neither on a page written directly in the page tree, and the right page after it', async () => {
    const { leads } = await leadsFrom(repeatedPagesPdf({ count: 3, kids: `[${INLINE} 3 0 R 5 0 R]` }).bytes);

    expect(leads(1)).toEqual({ kind: 'unmatched', page: 1 });
    expect(leads(1, { id: '5 0' })).toEqual({ kind: 'unmatched', page: 1 });
    // The first view says so too, before the reader goes to another page.
    expect(leads(1, { id: null }, false)).toEqual({ kind: 'unmatched', page: 1 });
    expect(leads(1, { id: '12 0' }, false)).toEqual({ kind: 'unmatched', page: 1 });
    expect(leads(3)).toEqual(opens(3, '5 0', 3));
  });

  it("is an object only PDFium's copy of the page tree lists, if the inspector's copy can be a page", async () => {
    const page = await leadsFrom(twoTreesPdf('<< /MediaBox [0 0 300 300] >>'));
    const font = await leadsFrom(twoTreesPdf('<< /MediaBox [0 0 300 300] >>', { newer: '<< /Type /Font /Subtype /Type1 >>' }));

    expect(page.loaded).toEqual([7]);
    expect(page.leads(1)).toEqual(opens(1, '7 0'));
    expect(page.leads(1, { id: '7 0' })).toEqual(back);
    expect(font.loaded).toEqual([7]);
    expect(font.leads(1)).toEqual({ kind: 'unmatched', page: 1 });
  });

  it('is an object reached from a page Pages does not list, while the preview shows that page', async () => {
    const step = (id: string, page?: number) => {
      return { id, label: id, page };
    };

    const possible = await leadsFrom(twoTreesPdf('<< /MediaBox [0 0 300 300] >>'));
    const [listed] = possible.document.pages;

    // From a listed page, to the page only PDFium lists, and on to a font.
    expect(possible.leads(1, { id: '7 0', trail: [step(listed, 1), step('7 0')] })).toEqual(back);
    expect(possible.leads(1, { id: '1 0', trail: [step(listed, 1), step('7 0'), step('1 0')] })).toEqual(back);
    expect(possible.leads(1, { id: '1 0', trail: [step('7 0'), step(listed, 1), step('1 0')] })).toEqual(opens(1, '7 0'));

    const unlisted = await leadsFrom(twoTreesPdf('<< /Type /Page /MediaBox [0 0 300 300] >>'));

    expect(unlisted.leads(1, { id: '1 0', trail: [step(listed, 1), step('7 0'), step('1 0')] })).toEqual(back);
  });

  it('is neither when the inspector could not read the file', () => {
    expect(previewReturn({ document: null, loaded: [3], objects: new Map(), page: 1, paged: true, selection: { id: null } })).toEqual({
      kind: 'unmatched',
      page: 1,
    });
  });
});
