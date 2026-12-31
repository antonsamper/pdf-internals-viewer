import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

// @ts-expect-error Node ESM fixture generators have no declaration file.
import { classicPdf, repeatedPagesPdf } from '../scripts/fixtures/pdf-fixtures.mjs';
import { PageTree } from '../src/components/page-tree';
import { directPageOwner } from '../src/lib/pdf/direct-page';
import { documentActions } from '../src/lib/pdf/document-actions';
import { PdfInspector } from '../src/lib/pdf/inspector';
import { documentIssues } from '../src/lib/pdf/issues';
import { MAX_DIRECT_PAGES } from '../src/lib/pdf/limits';

type Nodes = [number, string][];

const INLINE = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] >>';

const open = (bytes: Uint8Array) => {
  return new PdfInspector().open(bytes);
};

const openKids = (kids: string, nodes: Nodes = [], count = 3) => {
  return open(repeatedPagesPdf({ count, kids, nodes }).bytes);
};

const issues = (document: Awaited<ReturnType<typeof open>>) => {
  return documentIssues(document).map(({ evidence, objectId, title }) => {
    return { evidence, objectId, title };
  });
};

const objectsOf = (document: Awaited<ReturnType<typeof open>>) => {
  return new Map(
    document.objects.map((object) => {
      return [object.id, object];
    })
  );
};

describe('/Kids entries PDFium reads as pages', () => {
  // PDFium lists the same pages for each of these files. It gives an inline page a number the file doesn't have.
  it.each<[string, string, Nodes, string[]]>([
    ['a page dictionary written in the array', `[3 0 R ${INLINE} 5 0 R]`, [], ['3 0', '2 0 /Kids[1]', '5 0']],
    ['an inline dictionary without /Type', '[3 0 R << /MediaBox [0 0 300 200] >> 5 0 R]', [], ['3 0', '2 0 /Kids[1]', '5 0']],
    ['a page without /Type', '[3 0 R 6 0 R 5 0 R]', [[6, '<< /MediaBox [0 0 300 200] >>']], ['3 0', '6 0', '5 0']],
    ['a /Pages node without /Kids', '[3 0 R 6 0 R 5 0 R]', [[6, '<< /Type /Pages /Count 0 >>']], ['3 0', '6 0', '5 0']],
    ['a dictionary of another type', '[3 0 R 12 0 R 5 0 R]', [], ['3 0', '12 0', '5 0']],
    ['a page in a /Kids array that is an object', '6 0 R', [[6, `[3 0 R ${INLINE} 5 0 R]`]], ['3 0', '6 0 [1]', '5 0']],
    [
      'an inline page in an inline node without /Type',
      `[3 0 R << /Count 1 /Kids [${INLINE}] >> 5 0 R]`,
      [],
      ['3 0', '2 0 /Kids[1]/Kids[0]', '5 0'],
    ],
    ['a node without /Type', '[3 0 R 6 0 R 5 0 R]', [[6, '<< /Kids [4 0 R] >>']], ['3 0', '4 0', '5 0']],
  ])('lists %s', async (_, kids, nodes, pages) => {
    const document = await openKids(kids, nodes);

    expect(document.pages).toEqual(pages);
    expect(document.warnings).toEqual([]);
  });

  it.each([
    // PDFium lists it too.
    ['a root without /Type or /Kids', '<< /MediaBox [0 0 300 200] >>', ['2 0']],
    // PDFium counts one page here and can't load it.
    ['no page for a /Pages root without /Kids', '<< /Type /Pages /Count 1 >>', []],
    // PDFium doesn't follow the reference, so it doesn't see the /Pages, and lists the root.
    ['a root without /Kids whose /Type is a reference', '<< /Type 3 0 R /Count 0 >>', ['2 0']],
  ])('lists %s', async (_, root, pages) => {
    const document = await open(
      classicPdf([
        [1, '<< /Type /Catalog /Pages 2 0 R >>'],
        [2, root],
        [3, '/Pages'],
      ]).bytes
    );

    expect(document.pages).toEqual(pages);
  });

  // PDFium stops at the /Count of the root. Past it, only /Type /Page objects under /Type /Pages nodes are listed.
  it.each<[string, string, number, string[]]>([
    ['leaves out an empty /Pages node after the last page', '[3 0 R 6 0 R]', 1, ['3 0']],
    ['leaves out an empty /Pages node that is the only entry', '[6 0 R]', 0, []],
    ['lists an empty /Pages node before the last page', '[3 0 R 6 0 R 4 0 R]', 3, ['3 0', '6 0', '4 0']],
    ['leaves out an inline page after the last one', `[3 0 R ${INLINE}]`, 1, ['3 0']],
    ['lists a page once when a node without /Type gives it first', '[13 0 R 3 0 R]', 1, ['3 0']],
    ['lists a page once when a node without /Type gives it last', '[3 0 R 13 0 R]', 1, ['3 0']],
    ['lists pages once when an inline node without /Type gives them first', '[<< /Kids [3 0 R 4 0 R] >> 3 0 R 4 0 R]', 2, ['3 0', '4 0']],
    ['lists pages once when an inline node without /Type gives them last', '[3 0 R 4 0 R << /Kids [3 0 R 4 0 R] >>]', 2, ['3 0', '4 0']],
    ['leaves out a page after the last one under a node without /Type', '[3 0 R << /Kids [4 0 R] >>]', 1, ['3 0']],
    ['lists a page it left out before when a /Pages node leads to it', '[3 0 R << /Kids [10 0 R] >> 10 0 R]', 1, ['3 0', '4 0']],
    ['counts an entry behind another reference once', '[3 0 R 7 0 R << >> << >>]', 3, ['3 0', '4 0', '5 0', '2 0 /Kids[2]']],
    ['counts an entry that holds no dictionary', '[3 0 R null << >> << >>]', 3, ['3 0', '2 0 /Kids[2]']],
    ['counts them when it first reached the node through another reference', '[15 0 R 9 0 R << >> << >>]', 3, ['2 0 /Kids[2]']],
    ['counts the entries in an empty node each time', '[9 0 R 9 0 R << >> << >>]', 3, ['2 0 /Kids[2]']],
  ])('%s', async (_, kids, count, pages) => {
    const document = await openKids(
      kids,
      [
        [6, '<< /Type /Pages /Count 0 >>'],
        [7, '8 0 R'],
        [8, '<< /Type /Pages /Count 2 /Kids [4 0 R 5 0 R] >>'],
        [9, '<< /Type /Pages /Kids [null] >>'],
        [10, '<< /Type /Pages /Kids [4 0 R] >>'],
        [13, '<< /Kids [3 0 R] >>'],
        [15, '9 0 R'],
      ],
      count
    );

    expect(document.pages).toEqual(pages);
  });

  it('keeps a page it left out under an untyped node when the repeat limit is reached before a /Pages node lists it', async () => {
    const { pages } = await openKids(
      `[3 0 R << /Kids [10 0 R] >> ${'11 0 R '.repeat(1_100)} 10 0 R]`,
      [
        [10, '<< /Type /Pages /Kids [4 0 R] >>'],
        [11, `<< /Type /Pages /Kids [${'3 0 R '.repeat(100)}] >>`],
      ],
      1
    );

    expect(pages.at(-1)).toBe('4 0');
  });

  // PDFium opens these files without pages. Pages still lists the ordinary one.
  it.each([
    ['a page without /Type before the count', `6 0 R HUGE`, []],
    ['a page without /Type after the count', `HUGE 6 0 R`, []],
    ['an inline page before the count', `${INLINE} HUGE`, []],
    ['an inline page after the count', `HUGE ${INLINE}`, []],
    ['an ordinary page and an inline one before the count', `3 0 R ${INLINE} HUGE`, ['3 0']],
  ])('lists only ordinary pages when the counts add up to more than PDFium opens, with %s', async (_, kids, pages) => {
    const { bytes } = classicPdf([
      [1, '<< /Type /Catalog /Pages 2 0 R >>'],
      [
        2,
        `<< /Type /Pages /Kids [${kids.replace('HUGE', '<< /Type /Pages /Count 1048574 /Kids [] >> << /Type /Pages /Count 1 /Kids [] >>')}] >>`,
      ],
      [3, INLINE],
      [6, '<< /MediaBox [0 0 300 200] >>'],
    ]);
    const document = await open(bytes);

    expect(document.pages).toEqual(pages);
    expect(document.warnings[0]).toMatch(/so it finds no pages\. Pages leaves out \S+ \S+(?: \S+)?\.$/);
  });

  it.each([
    ['its own /Count', '/Type /Pages /Count 1', ['3 0', '2 0 /Kids[1]']],
    ['pages by /Type', '/Type /Pages', ['3 0']],
  ])('counts a node without /Kids by %s when the root has no /Count', async (_, node, pages) => {
    const { bytes } = classicPdf([
      [1, '<< /Type /Catalog /Pages 2 0 R >>'],
      [2, `<< /Type /Pages /Kids [3 0 R << ${node} >>] >>`],
      [3, INLINE],
    ]);

    expect((await open(bytes)).pages).toEqual(pages);
  });

  it('gives inline pages their own places, and names one the tree lists again', async () => {
    const document = await openKids('[6 0 R 6 0 R]', [[6, `<< /Type /Pages /Count 2 /Kids [${INLINE} ${INLINE}] >>`]], 4);

    expect(document.pages).toEqual(['6 0 /Kids[0]', '6 0 /Kids[1]', '6 0 /Kids[0]', '6 0 /Kids[1]']);
    expect(issues(document)[0]).toEqual({
      evidence: 'Object 6 0 /Kids[0]: the page tree lists this page 2 times, as pages 1 and 3.',
      objectId: '6 0',
      title: 'Page listed more than once',
    });
  });

  it('keeps the places of deeply nested pages short and different', async () => {
    const levels = 200;
    const node = `${'<< /Kids ['.repeat(levels)}${INLINE} ${INLINE}${'] >>'.repeat(levels)}`;
    const { pages } = await openKids(`[6 0 R 6 0 R ${node}]`, [[6, `<< /Kids [${node}] >>`]], 6);

    expect(new Set(pages).size).toBe(4);
    expect(pages.slice(0, 2)).toEqual(pages.slice(2, 4));
    expect(pages.map(directPageOwner)).toEqual(['6 0', '6 0', '6 0', '6 0', '2 0', '2 0']);
    expect(
      Math.max(
        ...pages.map((page) => {
          return page.length;
        })
      )
    ).toBeLessThan(40);
  });

  it('lists 100,000 inline pages, and the other pages after them', async () => {
    const document = await openKids(`[${'<<>>'.repeat(MAX_DIRECT_PAGES + 1)} 3 0 R]`, [], MAX_DIRECT_PAGES + 2);

    expect(document.pages).toHaveLength(MAX_DIRECT_PAGES + 1);
    expect(document.pages.at(-1)).toBe('3 0');
    expect(issues(document)).toEqual([
      {
        evidence:
          'Page tree: the walk reached the inspection limit of 100,000 pages written directly in /Kids arrays, so the page list leaves out the rest of them, and the pages after them may have different numbers in other readers.',
        objectId: undefined,
        title: 'Inspection limited',
      },
    ]);
  });

  it('still lists a new inline page after 100,000 repeated ones', async () => {
    const { pages } = await openKids(`[${'6 0 R '.repeat(1_000)} ${INLINE} 3 0 R]`, [[6, `<< /Kids [${'<<>>'.repeat(101)}] >>`]], 101_002);

    expect(pages.slice(-2)).toEqual(['2 0 /Kids[1000]', '3 0']);
  });

  it('shows where an inline page is written, and keeps the pages after it openable', async () => {
    const document = await openKids(`[3 0 R ${INLINE} 5 0 R]`);
    const html = renderToStaticMarkup(
      createElement(PageTree, {
        document,
        objects: objectsOf(document),
        onNavigate: () => {},
        onStateChange: () => {},
        selectedId: null,
        selectedPage: undefined,
        state: { expanded: new Set(), limits: {} },
      })
    );

    expect(html).toMatch(/<span>Page 2<\/span><code[^>]*>2 0 \/Kids\[1\]<\/code><\/span>/);
    expect(html).toContain('Written directly in 2 0 obj, so it has no object to open');
    expect(html).toMatch(/<span>Page 3<\/span><code[^>]*>5 0 obj<\/code><\/button>/);
    expect(html).not.toContain('Unavailable reference');
  });

  it("says an inline page's actions aren't listed, and doesn't take the node around it for the page", async () => {
    const document = await open(
      classicPdf([
        [1, '<< /Type /Catalog /Pages 2 0 R /OpenAction << /S /GoTo /D [2 0 R /Fit] >> >>'],
        [2, `<< /Type /Pages /Count 1 /Kids [${INLINE}] >>`],
      ]).bytes
    );
    const report = documentActions(document, objectsOf(document));

    expect(report.notes).toContain('Page 1 is written directly in 2 0 obj, not as an object of its own, so its actions are not listed.');
    expect(JSON.stringify(report)).toContain("The destination's page 2 0 R is not one of the pages read from the page tree.");
  });

  it('counts many inline pages in one Actions note, so other notes still show', async () => {
    const document = await openKids(`[${INLINE.repeat(300)} 6 0 R]`, [[6, '<< /Type /Page /Annots 7 >>']], 301);
    const { notes, partial } = documentActions(document, objectsOf(document));

    expect(partial).toBe(true);
    expect(notes).toEqual([
      'Page 1 and 299 other pages are written directly in the page tree, not as objects of their own, so their actions are not listed.',
      'Page 301 (6 0 obj): /Annots is not an array',
    ]);
  });
});

describe('Actions for pages past the page count', () => {
  const PAGE = '<< /Type /Page /MediaBox [0 0 300 200] >>';
  const SCRIPT = '<< /Type /Page /AA << /O << /S /JavaScript /JS (app.alert\\(1\\)) >> >> >>';
  const report = async (root: string, nodes: Nodes = []) => {
    const document = await open(classicPdf([[1, '<< /Type /Catalog /Pages 2 0 R >>'], [2, root], [3, PAGE], [4, SCRIPT], ...nodes]).bytes);

    return { ...documentActions(document, objectsOf(document)), pages: document.pages };
  };

  const note = (page: string) => {
    return `At least one page in the page tree (${page}) is past the page count, so Pages leaves it out and its actions are not listed.`;
  };

  it.each<[string, string, Nodes, string[], string]>([
    ['under a root without /Type', '<< /Count 1 /Kids [3 0 R 4 0 R] >>', [], ['3 0'], '4 0'],
    ['without /Type', '<< /Type /Pages /Count 1 /Kids [3 0 R 6 0 R] >>', [[6, '<< /AA << >> >>']], ['3 0'], '6 0'],
    ['written directly in /Kids', `<< /Type /Pages /Count 1 /Kids [3 0 R ${SCRIPT}] >>`, [], ['3 0'], '2 0 /Kids[1]'],
    ['under an inline node', '<< /Type /Pages /Count 1 /Kids [3 0 R << /Kids [4 0 R] >>] >>', [], ['3 0'], '4 0'],
    [
      'in a tree with more pages than PDFium opens',
      `<< /Type /Pages /Kids [3 0 R ${SCRIPT} << /Type /Pages /Count 1048574 /Kids [] >>] >>`,
      [],
      ['3 0'],
      '2 0 /Kids[1]',
    ],
  ])('says the actions of a page %s are not listed', async (_, root, nodes, pages, leftOut) => {
    const { actions, notes, pages: listed, partial } = await report(root, nodes);

    expect(listed).toEqual(pages);
    expect(actions).toEqual([]);
    expect(notes).toEqual([note(leftOut)]);
    expect(partial).toBe(true);
  });

  it.each<[string, string, Nodes]>([
    ['when the count is right', '<< /Type /Pages /Count 2 /Kids [3 0 R 4 0 R] >>', []],
    ['for a root without /Type whose count is right', '<< /Count 2 /Kids [3 0 R 4 0 R] >>', []],
    ['when there is no count', '<< /Kids [3 0 R 4 0 R] >>', []],
    ['when the count is too low and every page is listed', '<< /Type /Pages /Count 1 /Kids [3 0 R 4 0 R] >>', []],
    [
      'for an empty /Pages node past the count',
      '<< /Type /Pages /Count 2 /Kids [3 0 R 4 0 R 6 0 R] >>',
      [[6, '<< /Type /Pages /Count 0 >>']],
    ],
    ['for a page listed already from another node', '<< /Type /Pages /Count 2 /Kids [<< /Kids [3 0 R 4 0 R] >> 3 0 R 4 0 R] >>', []],
    ['for a page a later node lists', '<< /Type /Pages /Count 1 /Kids [3 0 R << /Kids [4 0 R] >> 4 0 R] >>', []],
  ])('adds no note %s', async (_, root, nodes) => {
    const { notes, pages, partial, total } = await report(root, nodes);

    expect(pages).toEqual(['3 0', '4 0']);
    expect(total).toBe(1);
    expect(notes).toEqual([]);
    expect(partial).toBeUndefined();
  });
});

describe('/Kids entries behind another reference', () => {
  it('says PDFium cannot load the page, once for each entry', async () => {
    const document = await openKids('[3 0 R 6 0 R 5 0 R]', [[6, '4 0 R']]);

    expect(document.pages).toEqual(['3 0', '4 0', '5 0']);
    expect(issues(document)).toEqual([
      {
        evidence:
          "Object 2 0 /Kids[1]: 6 0 leads to 4 0 through another reference. PDFium follows only one reference here, so it can't load any page from this entry (page 2 in Pages).",
        objectId: '2 0',
        title: 'Page list entry that takes a roundabout way',
      },
    ]);
  });

  it('names the pages under a node it leads to', async () => {
    const document = await openKids('[3 0 R 6 0 R]', [
      [6, '7 0 R'],
      [7, '8 0 R'],
      [8, '<< /Type /Pages /Count 2 /Kids [4 0 R 5 0 R] >>'],
    ]);

    expect(document.pages).toEqual(['3 0', '4 0', '5 0']);
    expect(document.warnings).toEqual([
      "Object 2 0 /Kids[1]: 6 0 leads to 8 0 through another reference. PDFium follows only one reference here, so it can't load any page from this entry.",
    ]);
  });

  it('makes no claim about pages that another entry reaches directly', async () => {
    const document = await openKids(
      '[7 0 R 6 0 R]',
      [
        [6, '7 0 R'],
        [7, '<< /Type /Pages /Count 2 /Kids [4 0 R 5 0 R] >>'],
      ],
      2
    );
    const [warning] = document.warnings.filter((text) => {
      return text.includes('through another reference');
    });

    // PDFium lists 4 0 and 5 0, from the first entry.
    expect(document.pages).toEqual(['4 0', '5 0', '4 0', '5 0']);
    expect(warning).toBe(
      "Object 2 0 /Kids[1]: 6 0 leads to 7 0 through another reference. PDFium follows only one reference here, so it can't load any page from this entry."
    );
  });

  it('warns once about an entry of a node listed twice', async () => {
    const { warnings } = await openKids(
      '[7 0 R 7 0 R]',
      [
        [6, '4 0 R'],
        [7, '<< /Type /Pages /Count 1 /Kids [6 0 R] >>'],
      ],
      2
    );

    expect(
      warnings.filter((warning) => {
        return warning.includes('through another reference');
      })
    ).toHaveLength(1);
  });

  it('describes the first 100 entries and counts the rest', async () => {
    const document = await openKids(`[${'6 0 R '.repeat(102)}]`, [[6, '4 0 R']], 102);
    const behind = issues(document).filter(({ title }) => {
      return title === 'Page list entry that takes a roundabout way';
    });

    expect(behind).toHaveLength(101);
    expect(behind.at(-1)?.evidence).toBe('/Kids entries that lead through another reference not listed: 2.');
  });

  it('is not certain when bytes before the header may make PDFium rebuild the cross-references', async () => {
    const { bytes } = classicPdf(
      [
        [1, '<< /Type /Catalog /Pages 2 0 R >>'],
        [2, '<< /Type /Pages /Count 1 /Kids [6 0 R] >>'],
        [4, INLINE],
        [6, '4 0 R'],
      ],
      { before: 'junk junk\n', countFrom: 'file' }
    );
    const { recovered, warnings } = await open(bytes);

    expect(recovered).toBe(false);
    expect(warnings.at(-1)).toContain('may not load any page from this entry (page 1 in Pages).');
  });

  it('is not certain in a file the parser recovered, whose objects PDFium may read from other copies', async () => {
    const { bytes } = repeatedPagesPdf({ count: 3, kids: '[3 0 R 6 0 R 5 0 R]', nodes: [[6, '4 0 R']] });
    const document = await open(
      Buffer.from(
        Buffer.from(bytes)
          .toString('latin1')
          .replace(/startxref\n\d+/, 'startxref\n7'),
        'latin1'
      )
    );

    expect(document.recovered).toBe(true);
    expect(document.warnings).toContain(
      'Object 2 0 /Kids[1]: 6 0 leads to 4 0 through another reference. PDFium follows only one reference here, so it may not load any page from this entry (page 2 in Pages).'
    );
  });
});

describe('/Kids that gives no array', () => {
  const chain: Nodes = [
    [6, '7 0 R'],
    [7, '[3 0 R 4 0 R 5 0 R]'],
  ];

  it('names a node whose /Kids leads to another reference', async () => {
    const document = await openKids('6 0 R', chain);

    expect(document.pages).toEqual([]);
    expect(issues(document)).toEqual([
      {
        evidence:
          'Object 2 0: /Kids leads to another reference instead of an array, so Pages lists no page from it. PDFium may not load it either.',
        objectId: '2 0',
        title: 'Broken part in the page list',
      },
    ]);
  });

  const root = (count: string, kids: string, type = '/Page') => {
    return open(
      classicPdf([
        [1, '<< /Type /Catalog /Pages 2 0 R >>'],
        [2, `<< /Type ${type} ${count} /Kids ${kids} /AA << /O << /S /JavaScript /JS (app.alert\\(2\\)) >> >> >>`],
        [6, '7 0 R'],
        [7, '[]'],
      ]).bytes
    );
  };

  // PDFium lists 2 0 when /Count is 1, and lists it and then fails on page 2 when /Count is 2.
  it.each(['null', '7', '99 0 R', '<< >>', '6 0 R'])('lists a /Type /Page root whose /Kids is %s, with its script', async (kids) => {
    for (const count of ['/Count 1', '/Count 2', '']) {
      const document = await root(count, kids);
      const report = documentActions(document, objectsOf(document));
      const [issue, ...others] = issues(document).filter(({ title }) => {
        return title !== "Refers to an object the inspector can't read";
      });

      expect(document.pages).toEqual(['2 0']);
      expect(report.actions).toHaveLength(1);
      expect(report.notes).toEqual([]);
      expect(others).toEqual([]);
      expect(issue).toMatchObject({ objectId: '2 0', title: 'Broken part in the page list' });
      expect(issue.evidence).toMatch(/This page tree root is a \/Type \/Page object, so Pages lists the object itself\./);
      expect(issue.evidence.includes("PDFium finds no pages, because /Count doesn't give any.")).toBe(!count);
    }
  });

  it("takes a /Count of true as 1, so it doesn't say PDFium finds no pages", async () => {
    expect((await root('/Count true', 'null')).warnings.join()).not.toContain('PDFium finds');
  });

  it('lists no page for a root of another type', async () => {
    const document = await root('/Count 1', 'null', '/Font');

    // PDFium can't load page 1.
    expect(document.pages).toEqual([]);
    expect(issues(document)[0].evidence).toContain('so Pages lists no page from it. PDFium may not load it either.');
  });

  it('has no warning for one reference to the array', async () => {
    const document = await openKids('7 0 R', chain);

    expect(document.pages).toEqual(['3 0', '4 0', '5 0']);
    expect(document.warnings).toEqual([]);
  });

  it.each([
    ['a number', '7'],
    ['null', 'null'],
    ['a missing object', '99 0 R'],
    ['a dictionary', '<< >>'],
  ])('names a node, or an inline one, whose /Kids is %s', async (_, kids) => {
    const document = await openKids(`[3 0 R 6 0 R << /Kids ${kids} >> 5 0 R]`, [[6, `<< /Type /Pages /Kids ${kids} >>`]], 2);
    const found = issues(document).filter(({ title }) => {
      return title === 'Broken part in the page list';
    });

    // PDFium lists these two pages.
    expect(document.pages).toEqual(['3 0', '5 0']);
    expect(
      found.map(({ evidence }) => {
        return evidence.split(':')[0];
      })
    ).toEqual(['Object 6 0', 'Object 2 0 /Kids[2]']);
    expect(found[0].evidence).toContain("/Kids isn't an array and doesn't lead to one");
  });
});

describe('/Type /Page objects with /Kids', () => {
  // PDFium gives these lists.
  it.each([
    ['its pages', '[4 0 R 3 0 R]', ['3 0', '4 0', '3 0', '5 0']],
    ['nothing', '[]', ['3 0', '5 0']],
  ])('lists %s under it, and says the object is read as a node', async (_, kids, pages) => {
    const document = await openKids('[3 0 R 6 0 R 5 0 R]', [[6, `<< /Type /Page /Kids ${kids} >>`]], pages.length);

    expect(document.pages).toEqual(pages);
    expect(issues(document)).toContainEqual({
      evidence: 'Object 6 0: this /Type /Page object has /Kids, so it is read as a /Pages node and not listed as a page.',
      objectId: '6 0',
      title: 'Page with its own page list',
    });
  });

  it('says so for one written directly in a /Kids array', async () => {
    const document = await openKids('[3 0 R << /Type /Page /Kids [] >>]', [], 1);

    expect(documentActions(document, objectsOf(document)).notes).toContain(
      'A dictionary with /Type /Page and /Kids in 2 0 obj is not listed as a page, so its actions are not listed.'
    );
  });

  it.each([
    ['one', '', 'A dictionary with /Type /Page and /Kids in 6 0 obj is not listed as a page, so its actions are not listed.'],
    [
      'two',
      '7 0 R',
      '2 dictionaries with /Type /Page and /Kids, the first in 6 0 obj, are not listed as pages, so their actions are not listed.',
    ],
  ])('says in Actions that the actions of %s are not listed', async (_, second, note) => {
    const document = await openKids(
      `[3 0 R 6 0 R ${second}]`,
      [
        [6, '<< /Type /Page /Kids [] /AA << /O << /S /JavaScript /JS (app.alert\\(1\\)) >> >> >>'],
        [7, second ? '<< /Type 8 0 R /Kids null >>' : 'null'],
        [8, '/Page'],
      ],
      1
    );
    const report = documentActions(document, objectsOf(document));

    expect(report.partial).toBe(true);
    expect(report.notes).toContain(note);
  });
});
