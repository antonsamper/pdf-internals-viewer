import { deflateSync } from 'node:zlib';
import { inspectionPageWalk, inspectionPdfiumSafePageLevels, inspectionTakePageTreeSources } from 'pdf-internals-viewer/inspection';
import { describe, expect, it } from 'vitest';

import type { PdfIssue } from '../src/lib/pdf/issues';

// @ts-expect-error Node ESM fixture generators have no declaration file.
import { ENCRYPT_TRAILER, encryptBody } from '../scripts/fixtures/encrypt-fixture.mjs';
// @ts-expect-error Node ESM fixture generators have no declaration file.
import { classicPdf, xrefStreamPdf } from '../scripts/fixtures/pdf-fixtures.mjs';
import { PdfInspector } from '../src/lib/pdf/inspector';
import { documentIssues } from '../src/lib/pdf/issues';
import { MAX_PAGE_COUNT_WARNINGS, MAX_PAGE_TREE_ENTRIES, MAX_REPEATED_PAGE_TREE_ENTRIES, PDFIUM_PAGE_LIMIT } from '../src/lib/pdf/limits';
import { LINEAR_GROWTH, growth } from './growth';

type Nodes = [number, string][];

const PAGE = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] >>';
const UNTYPED = '<< /MediaBox [0 0 300 200] >>';

/** Pages 3, 4 and 5 under a root `2 0`, with `nodes` from object 6 on. */
const treePdf = (root: string, nodes: Nodes = [], options = {}): Uint8Array => {
  return classicPdf([[1, '<< /Type /Catalog /Pages 2 0 R >>'], [2, root], [3, PAGE], [4, PAGE], [5, PAGE], ...nodes], options).bytes;
};

/** One page, and an array of `count` numbers with no space between them. */
const numbersPdf = (count: number) => {
  return treePdf('<< /Type /Pages /Count 1 /Kids [3 0 R] >>', [[6, `[${'.1'.repeat(count)}]`]]);
};

const evidenceOf = (issues: PdfIssue[]) => {
  return issues.map(({ evidence }) => {
    return evidence;
  });
};

const open = async (root: string, nodes?: Nodes, options?: object) => {
  const document = await new PdfInspector().open(treePdf(root, nodes, options));
  const issues = documentIssues(document).filter(({ title }) => {
    return [
      "Page count doesn't match the pages found",
      'Chrome counts the pages differently',
      'Chrome may count the pages differently',
      'Page count too high for Chrome',
      'Page count may be too high for Chrome',
    ].includes(title);
  });

  return { document, evidence: evidenceOf(issues), issues };
};

// The comments and expected texts follow what PDFium does with each of these files.
describe('a /Count that changes which pages PDFium loads', () => {
  it.each<[string, string, Nodes, string[], string[]]>([
    [
      'a root that counts more pages than it has',
      '<< /Type /Pages /Count 3 /Kids [3 0 R 4 0 R] >>',
      [],
      ['3 0', '4 0'],
      [
        "Object 2 0: /Count is 3, but the page tree lists 2 pages under this node. PDFium takes this page tree to have 3 pages, so it can't load page 3.",
      ],
    ],
    [
      'a root that counts pages it has none of',
      '<< /Type /Pages /Count 1 /Kids [] >>',
      [],
      [],
      [
        "Object 2 0: /Count is 1, but the page tree lists no pages under this node. PDFium takes this page tree to have 1 page, so it can't load page 1.",
      ],
    ],
    [
      'a page without /Type left out',
      '<< /Type /Pages /Count 1 /Kids [3 0 R 6 0 R] >>',
      [[6, UNTYPED]],
      ['3 0'],
      [
        'Object 2 0: /Count is 1, but the page tree lists 2 pages under this node. PDFium takes this page tree to have 1 page, so Pages leaves out 6 0.',
      ],
    ],
    [
      'pages left out under a root without /Type',
      '<< /Count 1 /Kids [3 0 R 4 0 R] >>',
      [],
      ['3 0'],
      [
        'Object 2 0: /Count is 1, but the page tree lists 2 pages under this node. PDFium takes this page tree to have 1 page, so Pages leaves out 4 0.',
      ],
    ],
    [
      'pages listed and left out, counting an inline one and a repeated one once',
      `<< /Type /Pages /Count 1 /Kids [3 0 R 4 0 R ${UNTYPED} 6 0 R 6 0 R 5 0 R] >>`,
      [[6, UNTYPED]],
      ['3 0', '4 0', '5 0'],
      [
        "Object 2 0: /Count is 1, but the page tree lists 6 pages under this node. PDFium takes this page tree to have 1 page, so it doesn't reach page 2 in Pages (4 0) or the 1 page after it, and Pages leaves out 2 0 /Kids[2] and 1 other page.",
      ],
    ],
    [
      'an empty /Pages node that uses up a page number',
      '<< /Type /Pages /Kids [3 0 R 6 0 R 4 0 R] >>',
      [[6, '<< /Type /Pages >>']],
      ['3 0', '6 0', '4 0'],
      ["Object 2 0: PDFium takes this page tree to have 2 pages, so it doesn't reach page 3 in Pages (4 0)."],
    ],
    [
      'a node below a root without /Count that counts too many',
      '<< /Type /Pages /Kids [3 0 R 6 0 R] >>',
      [[6, '<< /Type /Pages /Count 7 /Kids [4 0 R 5 0 R] >>']],
      ['3 0', '4 0', '5 0'],
      [
        "Object 6 0: /Count is 7, but the page tree lists 2 pages under this node. PDFium takes this page tree to have 8 pages, so it can't load page 4.",
      ],
    ],
    [
      'a node below a root with a /Count of 0 that counts too few',
      '<< /Type /Pages /Count 0 /Kids [3 0 R 6 0 R 5 0 R] >>',
      [[6, '<< /Type /Pages /Count 1 /Kids [4 0 R 4 0 R] >>']],
      ['3 0', '4 0', '4 0', '5 0'],
      [
        "Object 6 0: /Count is 1, but the page tree lists 2 pages under this node. PDFium takes this page tree to have 3 pages, so it doesn't reach page 4 in Pages (5 0).",
        'Object 2 0: /Count is 0, but the page tree lists 4 pages under this node.',
      ],
    ],
    [
      'a node without /Kids that counts pages',
      '<< /Type /Pages /Kids [3 0 R 6 0 R] >>',
      [[6, '<< /Type /Pages /Count 5 >>']],
      ['3 0', '6 0'],
      ["Object 6 0: /Count is 5, but this node has no /Kids. PDFium takes this page tree to have 6 pages, so it can't load page 3."],
    ],
    [
      // PDFium loads 3 0 and 4 0 twice.
      'a page after a loop',
      '<< /Type /Pages /Count 4 /Kids [3 0 R 6 0 R 5 0 R] >>',
      [[6, '<< /Type /Pages /Kids [4 0 R 2 0 R] >>']],
      ['3 0', '4 0', '5 0'],
      ['Object 2 0: PDFium may take this page tree to have 4 pages, so it may not reach page 3 in Pages (5 0).'],
    ],
    [
      'a page after a loop when the root has no /Count',
      '<< /Type /Pages /Kids [3 0 R 6 0 R 5 0 R] >>',
      [[6, '<< /Type /Pages /Kids [4 0 R 2 0 R] >>']],
      ['3 0', '4 0', '5 0'],
      ['Object 2 0: PDFium may take this page tree to have 3 pages, so it may not reach page 3 in Pages (5 0).'],
    ],
    [
      'a root that lists itself',
      '<< /Type /Pages /Count 2 /Kids [3 0 R 2 0 R] >>',
      [],
      ['3 0'],
      [
        "Object 2 0: /Count is 2, but the page tree lists 1 page under this node. PDFium takes this page tree to have 2 pages, so it can't load page 2.",
      ],
    ],
    [
      'a /Type /Page object with an empty /Kids',
      '<< /Type /Pages /Kids [3 0 R 6 0 R] >>',
      [[6, '<< /Type /Page /Kids [] >>']],
      ['3 0'],
      ["Object 2 0: PDFium takes this page tree to have 2 pages, so it can't load page 2."],
    ],
    [
      // The walk reads 7 0 under 6 0 first, where PDFium goes by the /Count of 6 0.
      'a node PDFium counts only where the tree lists it again',
      '<< /Type /Pages /Kids [6 0 R 7 0 R] >>',
      [
        [6, '<< /Type /Pages /Count 2 /Kids [7 0 R 3 0 R] >>'],
        [7, '<< /Type /Pages /Count 9 /Kids [4 0 R] >>'],
      ],
      ['4 0', '3 0', '4 0'],
      [
        "Object 7 0: /Count is 9, but the page tree lists 1 page under this node. PDFium takes this page tree to have 11 pages, so it can't load page 4.",
      ],
    ],
    [
      'a repeat of a listed page that is left out',
      '<< /Type /Pages /Count 1 /Kids [6 0 R 6 0 R] >>',
      [[6, UNTYPED]],
      ['6 0'],
      [
        'Object 2 0: /Count is 1, but the page tree lists 2 pages under this node. PDFium takes this page tree to have 1 page, so Pages leaves out a repeat of 6 0.',
      ],
    ],
    [
      'a repeat of a listed inline page that is left out',
      '<< /Type /Pages /Count 1 /Kids [6 0 R 6 0 R] >>',
      [[6, `<< /Type /Pages /Count 1 /Kids [${UNTYPED}] >>`]],
      ['6 0 /Kids[0]'],
      [
        'Object 2 0: /Count is 1, but the page tree lists 2 pages under this node. PDFium takes this page tree to have 1 page, so Pages leaves out a repeat of 6 0 /Kids[0].',
      ],
    ],
    [
      'a page it cannot load in a file that also has an entry behind another reference',
      '<< /Type /Pages /Kids [6 0 R 7 0 R 7 0 R 3 0 R] >>',
      [
        [6, '4 0 R'],
        [7, '<< /Type /Page /Kids [] >>'],
      ],
      ['4 0', '3 0'],
      ["Object 2 0: PDFium takes this page tree to have 3 pages, so it can't load page 3."],
    ],
  ])('names %s', async (_, root, nodes, pages, evidence) => {
    const result = await open(root, nodes);

    expect(result.document.pages).toEqual(pages);
    expect(result.evidence).toEqual(evidence);
    expect(result.issues[0].severity).toBe('warning');
  });

  it('names an entry behind another reference when its page is past the count', async () => {
    const { document, evidence } = await open('<< /Type /Pages /Count 1 /Kids [3 0 R << /Kids [10 0 R] >> 10 0 R] >>', [
      [6, '4 0 R'],
      [10, '<< /Type /Pages /Kids [6 0 R] >>'],
    ]);

    expect(document.pages).toEqual(['3 0', '4 0']);
    expect(document.warnings).toContain(
      "Object 10 0 /Kids[0]: 6 0 leads to 4 0 through another reference. PDFium follows only one reference here, so it can't load any page from this entry."
    );
    expect(evidence).toEqual([
      "Object 2 0: /Count is 1, but the page tree lists 3 pages under this node. PDFium takes this page tree to have 1 page, so it doesn't reach page 2 in Pages (4 0).",
    ]);
  });

  it('names a listed page that is left out where the tree gives it again behind another reference', async () => {
    const { document, evidence } = await open('<< /Type /Pages /Count 1 /Kids [<< /Kids [4 0 R] >> 6 0 R] >>', [[6, '4 0 R']]);

    expect(document.pages).toEqual(['4 0']);
    expect(document.warnings.join()).toContain('Object 2 0 /Kids[1]: 6 0 leads to 4 0 through another reference.');
    expect(evidence).toEqual([
      'Object 2 0: /Count is 1, but the page tree lists 2 pages under this node. PDFium takes this page tree to have 1 page, so Pages leaves out a repeat of 4 0.',
    ]);
  });

  // PDFium counts the array again under 6 0, and loads all four pages.
  it('says "may" when a node lists itself through an array it shares with the node above', async () => {
    const { evidence } = await open('<< /Type /Pages /Kids 10 0 R >>', [
      [6, '<< /Type /Pages /Kids 10 0 R >>'],
      [7, '<< /Type /Pages /Count 1 /Kids [4 0 R] >>'],
      [10, '[3 0 R 6 0 R 7 0 R]'],
    ]);

    expect(evidence.join()).toContain('PDFium may take this page tree to have 2 pages');
    expect(evidence.join()).not.toContain('PDFium takes');
  });

  it.each<[string, string]>([
    ['the root', '<< /Type /Page /Kids [3 0 R 2 0 R] >>'],
    ['a node in the root', '<< /Type /Page /Kids [3 0 R << /Kids [2 0 R] >>] >>'],
  ])('counts no page for a /Type /Page root listed in %s', async (_, root) => {
    const { document, evidence } = await open(root);

    expect(document.pages).toEqual(['3 0']);
    expect(evidence).toEqual([]);
  });

  describe('in a deep page tree', () => {
    const deepest = inspectionPdfiumSafePageLevels;
    /** Nodes from object 10 on, one inside the other, with `last` in the last one. */
    const chain = (levels: number, last = '5 0 R', entries = ''): Nodes => {
      return Array.from({ length: levels }, (_, index) => {
        return [10 + index, `<< /Type /Pages ${entries} /Kids [${index + 1 < levels ? `${11 + index} 0 R` : last}] >>`];
      });
    };

    const claims = async (root: string, nodes: Nodes) => {
      const { evidence } = await open(`<< /Type /Pages ${root} >>`, nodes);

      expect(evidence).toHaveLength(1);

      return /PDFium (takes|may take)/.exec(evidence[0])?.[1];
    };

    /** Nodes around object `kid`, from object `first` on. */
    const around = (first: number, levels: number, kid: number): Nodes => {
      return Array.from({ length: levels }, (_, index) => {
        return [first + index, `<< /Type /Pages /Kids [${index + 1 < levels ? first + index + 1 : kid} 0 R] >>`];
      });
    };

    // PDFium counts one page in 6 0 and finds two, so it has all its pages before it gets to 10 0.
    const two: [number, string] = [6, '<< /Type /Page /Kids [3 0 R 4 0 R] >>'];

    it('says "may" when PDFium has to go too deep to count the pages', async () => {
      const root = '/Kids [6 0 R 10 0 R]';

      expect(await claims(root, [two, ...chain(deepest, '')])).toBe('takes');
      expect(await claims(root, [two, ...chain(deepest + 1, '')])).toBe('may take');
    });

    it('says so when only a node it has counted before is too deep', async () => {
      // Each of 10 0, 300 0 and 500 0 is right below the root too, and the next one leads to it.
      const root = '/Kids [6 0 R 10 0 R 300 0 R 500 0 R]';
      const nodes = [two, ...chain(100, ''), ...around(300, 50, 10)];

      expect(await claims(root, [...nodes, ...around(500, deepest - 150, 300)])).toBe('takes');
      expect(await claims(root, [...nodes, ...around(500, deepest - 149, 300)])).toBe('may take');
    });

    it('says "may" when PDFium has to go too deep for the pages the root counts', async () => {
      expect(await claims('/Count 2 /Kids [3 0 R 10 0 R 4 0 R]', chain(deepest))).toBe('takes');
      expect(await claims('/Count 2 /Kids [3 0 R 10 0 R 4 0 R]', chain(deepest + 1))).toBe('may take');
      expect(await claims('/Count 1 /Kids [3 0 R 10 0 R 4 0 R]', chain(deepest + 1))).toBe('takes');
    });

    it('says so when only an empty node it has read before is too deep', async () => {
      const root = '/Count 1 /Kids [10 0 R 300 0 R 500 0 R 3 0 R 4 0 R]';
      const nodes = [...chain(100, ''), ...around(300, 50, 10)];

      expect(await claims(root, [...nodes, ...around(500, deepest - 150, 300)])).toBe('takes');
      expect(await claims(root, [...nodes, ...around(500, deepest - 149, 300)])).toBe('may take');
    });

    it('does not say so for nodes behind another reference, which PDFium does not read', async () => {
      expect(await claims('/Count 2 /Kids [6 0 R 3 0 R 4 0 R]', [[6, '10 0 R'], ...chain(deepest + 1)])).toBe('takes');
    });

    // PDFium goes round a loop until it has its pages, or 1,024 levels down.
    it('says "may" when PDFium has to go into a loop for the pages the root counts', async () => {
      const loop: Nodes = [
        [6, '<< /Type /Pages /Kids [7 0 R] >>'],
        [7, '<< /Type /Pages /Kids [6 0 R] >>'],
      ];

      expect(await claims('/Count 2 /Kids [3 0 R 6 0 R 4 0 R 5 0 R]', loop)).toBe('may take');
      expect(await claims('/Count 1 /Kids [3 0 R 6 0 R 4 0 R 5 0 R]', loop)).toBe('takes');
    });
  });

  it('keeps the depth warning unless PDFium surely has its pages before it gets that deep', async () => {
    const levels = 1_030;
    const chain: Nodes = Array.from({ length: levels }, (_, index) => {
      return [10 + index, `<< /Type /Pages /Kids [${index + 1 < levels ? `${11 + index} 0 R` : '5 0 R'}] >>`];
    });
    const loop: Nodes = [
      [6, '<< /Type /Pages /Kids [7 0 R] >>'],
      [7, '<< /Type /Pages /Kids [6 0 R] >>'],
    ];
    const depthWarnings = async (count: string, before = '') => {
      const { document } = await open(`<< /Type /Pages /Kids [3 0 R ${before} 10 0 R 4 0 R] /Count ${count} >>`, [...loop, ...chain]);

      return document.warnings.filter((warning) => {
        return warning.includes('levels below the root');
      });
    };

    expect(await depthWarnings('1')).toEqual([]);
    expect(await depthWarnings('--1')).toHaveLength(1);
    expect(await depthWarnings('3')).toHaveLength(1);
    expect(await depthWarnings('3', '6 0 R')).toHaveLength(1);

    // Page 2 is so deep that PDFium may run out of stack, but it doesn't get to the limit.
    chain[250][1] = chain[250][1].replace('/Kids [', '/Kids [5 0 R ');
    expect(await depthWarnings('2')).toEqual([]);
    expect(await depthWarnings('3')).toHaveLength(1);
  });

  // PDFium reads each of these as another number, or counts the pages itself, and lists both pages.
  it.each(['--1', '+-1', '1e1'])('says "may" for a /Count of %s, which PDFium reads its own way', async (count) => {
    const { evidence } = await open(`<< /Type /Pages /Kids [3 0 R 4 0 R] /Count ${count} >>`);

    expect(evidence).toEqual([
      'Object 2 0: /Count is 1, but the page tree lists 2 pages under this node. PDFium may take this page tree to have 1 page, so it may not reach page 2 in Pages (4 0).',
    ]);
  });

  it('gives a fraction in full, so it does not look like the right number', async () => {
    const { evidence } = await open('<< /Type /Pages /Count 1.9999 /Kids [3 0 R 4 0 R] >>');

    expect(evidence[0]).toContain('/Count is 1.9999, but the page tree lists 2 pages');
  });

  // PDFium counts one page for the /Type /Page node, whatever is in it, so the root's /Count can be right.
  it.each([
    ['[3 0 R 4 0 R]', 'Pages leaves out 4 0'],
    ['[]', "it can't load page 1"],
  ])('does not say /Count is wrong when it counts a /Type /Page node with /Kids %s as one page', async (kids, effect) => {
    const { evidence } = await open('<< /Type /Pages /Count 1 /Kids [6 0 R] >>', [[6, `<< /Type /Page /Kids ${kids} >>`]]);

    expect(evidence).toEqual([`Object 2 0: PDFium takes this page tree to have 1 page, so ${effect}.`]);
  });

  it('adds no issue for the count of an entry that leads to a node through another reference', async () => {
    const { evidence } = await open('<< /Type /Pages /Count 3 /Kids [3 0 R 6 0 R] >>', [
      [6, '7 0 R'],
      [7, '<< /Type /Pages /Count 2 /Kids [4 0 R 5 0 R] >>'],
    ]);

    expect(evidence).toEqual([]);
  });

  it('says "may" when PDFium may read other copies of the page tree', async () => {
    const { evidence } = await open('<< /Type /Pages /Count 3 /Kids [3 0 R 4 0 R] >>', [], { before: 'junk junk\n', countFrom: 'file' });

    expect(evidence).toEqual([
      'Object 2 0: /Count is 3, but the page tree lists 2 pages under this node. PDFium may take this page tree to have 3 pages, so it may not load page 3.',
    ]);
  });
});

describe('a /Count that PDFium does not use', () => {
  it.each<[string, string, Nodes, string[]]>([
    [
      'a node below a root with a right /Count',
      '<< /Type /Pages /Count 3 /Kids [3 0 R 6 0 R] >>',
      [[6, '<< /Type /Pages /Count 7 /Kids [4 0 R 5 0 R] >>']],
      ['Object 6 0: /Count is 7, but the page tree lists 2 pages under this node.'],
    ],
    [
      'two nodes whose wrong counts add up to the right number',
      '<< /Type /Pages /Kids [6 0 R 7 0 R] >>',
      [
        [6, '<< /Type /Pages /Count 1 /Kids [4 0 R 5 0 R] >>'],
        [7, '<< /Type /Pages /Count 2 /Kids [3 0 R] >>'],
      ],
      [
        'Object 6 0: /Count is 1, but the page tree lists 2 pages under this node.',
        'Object 7 0: /Count is 2, but the page tree lists 1 page under this node.',
      ],
    ],
    [
      'a negative one',
      '<< /Type /Pages /Count -2 /Kids [3 0 R 4 0 R] >>',
      [],
      ['Object 2 0: /Count is -2, but the page tree lists 2 pages under this node.'],
    ],
    [
      // PDFium counts the two pages itself.
      'one over its limit in a small file',
      '<< /Type /Pages /Count 1048575 /Kids [3 0 R 4 0 R] >>',
      [],
      ['Object 2 0: /Count is 1,048,575, but the page tree lists 2 pages under this node.'],
    ],
    [
      'one that no reading of an empty entry explains',
      '<< /Type /Pages /Count 0 /Kids [3 0 R null 4 0 R] >>',
      [],
      [
        "Object 2 0: PDFium takes this page tree to have 2 pages, so it doesn't reach page 2 in Pages (4 0).",
        'Object 2 0: /Count is 0, but the page tree lists at least 2 pages under this node.',
      ],
    ],
  ])('names the node for %s', async (_, root, nodes, evidence) => {
    expect((await open(root, nodes)).evidence).toEqual(evidence);
  });
});

describe('a page tree whose counts are right', () => {
  it.each<[string, string, Nodes]>([
    [
      'at every level',
      '<< /Type /Pages /Count 3 /Kids [3 0 R 6 0 R] >>',
      [[6, '<< /Type /Pages /Parent 2 0 R /Count 2 /Kids [4 0 R 5 0 R] >>']],
    ],
    ['with no /Count', '<< /Type /Pages /Kids [3 0 R 4 0 R] >>', []],
    ['with an empty node', '<< /Type /Pages /Count 1 /Kids [3 0 R 6 0 R] >>', [[6, '<< /Type /Pages /Count 0 /Kids [] >>']]],
    ['with a node without /Kids that counts as a page', '<< /Type /Pages /Count 2 /Kids [3 0 R 6 0 R] >>', [[6, '<< /Type /Pages >>']]],
    ['with a node without /Kids that does not', '<< /Type /Pages /Count 1 /Kids [3 0 R 6 0 R] >>', [[6, '<< /Type /Pages /Count 0 >>']]],
    ['with a missing entry that counts as a page', '<< /Type /Pages /Count 2 /Kids [3 0 R 99 0 R] >>', []],
    ['with a missing entry that does not', '<< /Type /Pages /Count 1 /Kids [3 0 R 99 0 R] >>', []],
    ['counting a page listed twice', '<< /Type /Pages /Count 3 /Kids [3 0 R 3 0 R 4 0 R] >>', []],
    ['in an empty file', '<< /Type /Pages /Count 0 /Kids [] >>', []],
    ['with a number that a 32-bit float rounds up', '<< /Type /Pages /Count 1.99999999 /Kids [3 0 R 4 0 R] >>', []],
    ['with a fraction', '<< /Type /Pages /Count 2.7 /Kids [3 0 R 4 0 R] >>', []],
    ['with a node whose /Kids cannot be read', '<< /Type /Pages /Count 3 /Kids [3 0 R 6 0 R] >>', [[6, '<< /Type /Pages /Kids null >>']]],
  ])('adds no issue %s', async (_, root, nodes) => {
    expect((await open(root, nodes)).evidence).toEqual([]);
  });

  // The first node isn't a repeat, so the walk stops in the last of 2 more.
  it.each([2, 100])('adds no issue for a right /Count when the walk leaves repeated pages out of up to %i nodes', async (more) => {
    const nodes = MAX_REPEATED_PAGE_TREE_ENTRIES / 100 + more;
    const { document, evidence } = await open(`<< /Type /Pages /Count ${nodes * 100} /Kids [${'6 0 R '.repeat(nodes)}] >>`, [
      [6, `<< /Type /Pages /Count 100 /Kids [${'3 0 R '.repeat(100)}] >>`],
    ]);

    expect(document.pages.length).toBeLessThan(nodes * 100);
    expect(evidence).toEqual([]);
  });

  it('adds no issue for a right /Count of more pages than the walk reads', async () => {
    const count = PDFIUM_PAGE_LIMIT - 1;
    const { document, evidence } = await open(`<< /Type /Pages /Count ${count} /Kids [${'3 0 R '.repeat(count)}] >>`);

    expect(document.pages).toHaveLength(MAX_PAGE_TREE_ENTRIES);
    expect(evidence).toEqual([]);
  });

  // PDFium counts the one page.
  it('adds no issue when counting the pages takes too long', async () => {
    const { document, evidence } = await open(`<< /Type /Pages /Kids [3 0 R ${'0 '.repeat(2 * MAX_PAGE_TREE_ENTRIES)}] >>`);

    expect(document.pages).toEqual(['3 0']);
    expect(evidence).toEqual([]);
  });
});

// PDFium's pages are all copies of 3 0 here. The walk leaves out some of them before it gets to 4 0.
it('says PDFium cannot load a page when its own count leaves out the pages behind another reference', async () => {
  const { evidence } = await open('<< /Type /Pages /Kids [6 0 R 7 0 R 7 0 R 3 0 R] >>', [
    [6, '8 0 R'],
    [7, '<< /Type /Page /Kids [] >>'],
    [8, '<< /Type /Pages /Kids [3 0 R 4 0 R 5 0 R] >>'],
  ]);

  expect(evidence).toEqual(["Object 2 0: PDFium takes this page tree to have 3 pages, so it can't load page 3."]);
});

it('says so too when a /Count above such an entry has no room for the pages behind it', async () => {
  const { evidence } = await open('<< /Type /Pages /Kids [6 0 R 7 0 R 7 0 R] >>', [
    [6, '<< /Type /Pages /Count 1 /Kids [8 0 R] >>'],
    [7, '<< /Type /Page /Kids [] >>'],
    [8, '9 0 R'],
    [9, '<< /Type /Pages /Kids [3 0 R 4 0 R 5 0 R] >>'],
  ]);

  expect(evidence).toEqual([
    "Object 2 0: PDFium takes this page tree to have 3 pages, so it can't load page 2.",
    'Object 6 0: /Count is 1, but the page tree lists 3 pages under this node.',
  ]);
});

it('gives the root an issue of its own when a wrong /Count cannot cause what PDFium does', async () => {
  const { evidence } = await open('<< /Type /Pages /Kids [6 0 R 7 0 R 7 0 R 7 0 R] >>', [
    [6, '<< /Type /Pages /Count 1 /Kids [3 0 R 4 0 R] >>'],
    [7, '<< /Type /Page /Kids [] >>'],
  ]);

  expect(evidence).toEqual([
    "Object 2 0: PDFium takes this page tree to have 4 pages, so it can't load page 3.",
    'Object 6 0: /Count is 1, but the page tree lists 2 pages under this node.',
  ]);
});

// PDFium reads each of these another way than the inspector does.
it.each<[string, string, string]>([
  ['an unclosed string', '/Kids [3 0 R 6 0 R]', '<< /Type /Pages /Count 5 /Kids [4 0 R 5 0 R] /T (abc >>'],
  ['a stray keyword', '/Kids [3 0 R foo 6 0 R 5 0 R]', '<< /Type /Pages /Count 1 /Kids [4 0 R 4 0 R] >>'],
  ['a number of more than 256 digits', `/Kids [3 0 R 4 0 R 5 0 R] /Count ${'0'.repeat(256)}2`, 'null'],
  [
    'nodes inside each other 32 levels deep',
    '/Kids [4 0 R 6 0 R 5 0 R] /Count 2',
    `${'<< /Type /Pages /Kids ['.repeat(32)}3 0 R${'] >>'.repeat(32)}`,
  ],
  ['a byte PDFium takes as whitespace', '/Count\u0080 3 /Kids [3 0 R 6 0 R 4 0 R]', '<< /Type /Pages >>'],
])('says "may" when a page tree object has %s', async (_, entries, node) => {
  const { evidence } = await open(`<< /Type /Pages ${entries} >>`, [[6, node]]);

  expect(evidence.join()).toContain('PDFium may take this page tree to have');
  expect(evidence.join()).not.toContain('PDFium takes');
});

describe('a page tree in an object stream', () => {
  /** Three pages whose /Count is packed in object stream 8. `seal` encrypts the file's stream. */
  const warningsOf = async (entries: string, data: Buffer, seal?: (stream: string) => string) => {
    const first = entries.includes('/First') ? '' : '/First 4';
    const stream = `<< /Type /ObjStm /N 1 ${first} ${entries} /Length ${data.length} >>\nstream\n${data.toString('latin1')}\nendstream`;
    const file = xrefStreamPdf(
      [
        [1, '<< /Type /Catalog /Pages 2 0 R >>'],
        [2, '<< /Type /Pages /Count 9 0 R /Kids [3 0 R 4 0 R 5 0 R] >>'],
        [3, PAGE],
        [4, PAGE],
        [5, PAGE],
        [8, seal ? seal(stream) : stream],
      ],
      new Map([[8, [9]]]),
      seal ? ENCRYPT_TRAILER : ''
    );
    const document = await new PdfInspector().open(file.bytes);

    return document.warnings.join('\n');
  };

  const encrypted = (stream: string) => {
    return encryptBody(8, 0, stream);
  };

  it.each<[string, string, Buffer, ((stream: string) => string)?]>([
    ['stored', '', Buffer.from('9 0 1')],
    ['deflated', '/Filter /FlateDecode', deflateSync(Buffer.from('9 0 1'))],
    ['encrypted', '/Filter /FlateDecode', deflateSync(Buffer.from('9 0 1')), encrypted],
  ])('is as certain as one in the file when the stream is %s', async (_, entries, data, seal) => {
    expect(await warningsOf(entries, data, seal)).toContain(
      "Object 2 0: /Count is 1, but the page tree lists 3 pages under this node. PDFium takes this page tree to have 1 page, so it doesn't reach page 2 in Pages (4 0) or the 1 page after it."
    );
  });

  it.each<[string, string, Buffer, ((stream: string) => string)?]>([
    // PDFium keeps the partial row and reads 12.
    [
      'ends partway through a predictor row',
      '/Filter /FlateDecode /DecodeParms << /Predictor 12 /Columns 5 >>',
      deflateSync(Buffer.from('\u00009 0 1\u00002')),
    ],
    [
      'has its last encrypted block cut off',
      '',
      Buffer.from(`9 0 1${' '.repeat(40)}`),
      (stream) => {
        return encryptBody(8, 0, stream, { extraStreamBytes: -16 });
      },
    ],
    // PDFium looks for 9 0 by its number, and doesn't find it.
    ['has another object where the cross-reference entry says this one is', '', Buffer.from('7 0 1')],
    // PDFium reads this offset as 0.
    ['has an offset with two signs', '/First 6', Buffer.from('9 --0 1')],
    // PDFium reads no objects from this one.
    ['has a /First with a decimal point', '/First 4.0', Buffer.from('9 0 1')],
    [
      'has a /Crypt filter',
      '/Filter /Crypt',
      Buffer.from('9 0 1'),
      (stream) => {
        return stream;
      },
    ],
  ])('says "may" when the stream %s', async (_, entries, data, seal) => {
    const warnings = await warningsOf(entries, data, seal);

    expect(warnings).toContain('PDFium may take this page tree to have 1 page');
    expect(warnings).not.toContain('PDFium takes');
  });
});

it('says "may" when a comment comes before an object at its offset', async () => {
  const file = '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count --1 >>';
  const text = Buffer.from(treePdf(`${file}\nendobj\n%c\n6 0 obj\n${file}`)).toString('latin1');
  const offset = (part: string) => {
    return String(text.indexOf(part) + 1).padStart(10, '0');
  };

  const bytes = Buffer.from(
    text.replace(`${offset('\n2 0 obj')} 00000 n`, `${offset('\n%c')} 00000 n`).replace('\n6 0 obj', '\n2 0 obj'),
    'latin1'
  );
  const document = await new PdfInspector().open(bytes);

  expect(document.warnings.join()).toContain('PDFium may take this page tree to have 1 page');
});

it('names only the object in the loop when /Pages leads to a loop of references', async () => {
  const { document } = await open('6 0 R', [
    [6, '7 0 R'],
    [7, '6 0 R'],
  ]);

  expect(document.warnings).toContain('Circular reference in page tree: 6 0');
  expect(document.warnings).not.toContain('Circular reference in page tree: 2 0');
});

it('keeps no objects of the file after it opens', async () => {
  await open('<< /Type /Pages /Count 1 /Kids [3 0 R 4 0 R] >>');

  expect(inspectionPageWalk().pageCount).not.toBeNull();
  expect([...inspectionTakePageTreeSources()]).toEqual([]);
});

it('says "may" when a cross-reference entry leads to an object with another number', async () => {
  const node = '<< /Type /Pages /Count 5 /Kids [4 0 R 5 0 R] >>';
  const text = Buffer.from(
    treePdf('<< /Type /Pages /Kids [3 0 R 7 0 R] >>', [
      [6, node],
      [7, node],
    ])
  ).toString('latin1');
  const offset = (id: string) => {
    return String(text.indexOf(`\n${id} obj`) + 1).padStart(10, '0');
  };

  const bytes = Buffer.from(text.replace(`${offset('7 0')} 00000 n`, `${offset('6 0')} 00000 n`), 'latin1');
  const document = await new PdfInspector().open(bytes);

  expect(document.warnings.join()).toContain('PDFium may take this page tree to have 6 pages, so it may not load page 4.');
});

it('opens a file full of numbers PDFium may read another way in time that grows with its size', async () => {
  expect(
    await growth(2_000_000, numbersPdf, (bytes) => {
      return new PdfInspector().open(bytes);
    })
  ).toBeLessThan(LINEAR_GROWTH);
});

it('keeps the page list when only the repeats it left out take the count past the limit', async () => {
  const { document, evidence } = await open(`<< /Type /Pages /Kids [${'7 0 R '.repeat(11_000)}] >>`, [
    [6, UNTYPED],
    [7, `<< /Type /Pages /Kids [${'6 0 R '.repeat(100)}] >>`],
  ]);

  expect(document.pages.length).toBeGreaterThan(MAX_REPEATED_PAGE_TREE_ENTRIES);
  expect(evidence).toEqual([
    "Object 2 0: PDFium's own count of the pages reaches 1,048,575, which is too many for it, so it finds no pages.",
  ]);
});

it('names no first page when the walk left repeats out before the count', async () => {
  const { evidence } = await open(`<< /Type /Pages /Count 100101 /Kids [${'6 0 R '.repeat(2_000)} 4 0 R 5 0 R] >>`, [
    [6, `<< /Type /Pages /Count 100 /Kids [${'3 0 R '.repeat(100)}] >>`],
  ]);

  expect(evidence).toHaveLength(1);
  expect(evidence[0]).toMatch(/PDFium takes this page tree to have 100,101 pages, so it doesn't reach every page\.$/);
});

describe('more pages than PDFium opens', () => {
  // Each level lists the next one twice, so the file has 2 ** 20 pages.
  const doubled: Nodes = Array.from({ length: 19 }, (_, index) => {
    const kid = index === 18 ? '3 0 R' : `${11 + index} 0 R`;

    return [10 + index, `<< /Type /Pages /Kids [${kid} ${kid}] >>`];
  });

  it('does not blame a wrong /Count in a tree with too many pages without it', async () => {
    const { evidence } = await open('<< /Type /Pages /Kids [6 0 R 10 0 R 10 0 R] >>', [
      [6, '<< /Type /Pages /Count 3 /Kids [4 0 R 5 0 R] >>'],
      ...doubled,
    ]);

    expect(evidence).toEqual([
      "Object 2 0: PDFium's own count of the pages reaches 1,048,575, which is too many for it, so it finds no pages.",
      'Object 6 0: /Count is 3, but the page tree lists 2 pages under this node.',
    ]);
  });

  it('says a root /Count of 1,048,575 or more leaves PDFium without pages', async () => {
    const { issues } = await open('<< /Type /Pages /Count 1048576 /Kids [10 0 R 10 0 R] >>', doubled);

    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({
      evidence:
        "Object 2 0: /Count is 1,048,576, which PDFium ignores because it is too high. PDFium's own count of the pages reaches 1,048,575, which is too many for it, so it finds no pages.",
      objectId: '2 0',
      title: 'Page count too high for Chrome',
    });
  });

  it('says so when the root has no /Count', async () => {
    const { evidence } = await open('<< /Type /Pages /Kids [10 0 R 10 0 R] >>', doubled);

    expect(evidence).toEqual([
      "Object 2 0: PDFium's own count of the pages reaches 1,048,575, which is too many for it, so it finds no pages.",
    ]);
  });
});

describe('many nodes with a wrong /Count', () => {
  it('lists the first 100 and counts the rest, with what it means for PDFium in the first', async () => {
    const { evidence, issues } = await open(`<< /Type /Pages /Kids [${'<< /Type /Pages /Count 2 /Kids [3 0 R] >>'.repeat(130)}] >>`);

    expect(evidence).toHaveLength(MAX_PAGE_COUNT_WARNINGS + 1);
    expect(evidence[0]).toBe(
      "Object 2 0 /Kids[0]: /Count is 2, but the page tree lists 1 page under this node. PDFium takes this page tree to have 260 pages, so it can't load page 131."
    );
    expect(evidence[1]).toBe('Object 2 0 /Kids[1]: /Count is 2, but the page tree lists 1 page under this node.');
    expect(evidence.at(-1)).toBe('Wrong /Count values not listed: 30.');
    expect(
      issues.every(({ title }) => {
        return title === "Page count doesn't match the pages found";
      })
    ).toBe(true);
  });

  it('puts the /Count PDFium uses first, however many nodes below it are wrong', async () => {
    const { evidence } = await open(`<< /Type /Pages /Count 500 /Kids [${'<< /Type /Pages /Count 2 /Kids [3 0 R] >>'.repeat(130)}] >>`);

    expect(evidence[0]).toBe(
      "Object 2 0: /Count is 500, but the page tree lists 130 pages under this node. PDFium takes this page tree to have 500 pages, so it can't load page 131."
    );
    expect(evidence).toHaveLength(MAX_PAGE_COUNT_WARNINGS + 1);
  });

  it('names the /Count that causes the difference, however many come before it', async () => {
    const low = '<< /Type /Pages /Count 1 /Kids [3 0 R 4 0 R] >>'.repeat(100);
    const { evidence } = await open(`<< /Type /Pages /Kids [${low} 6 0 R] >>`, [[6, '<< /Type /Pages /Count 500 /Kids [5 0 R] >>']]);

    expect(
      evidence.filter((text) => {
        return text.includes('PDFium');
      })
    ).toEqual([
      "Object 6 0: /Count is 500, but the page tree lists 1 page under this node. PDFium takes this page tree to have 600 pages, so it can't load page 202.",
    ]);
    expect(evidence.at(-1)).toBe('Wrong /Count values not listed: 1.');
  });

  it('names a node without /Kids once, however often the tree lists it', async () => {
    const { evidence } = await open(`<< /Type /Pages /Kids [3 0 R ${'6 0 R '.repeat(150)}] >>`, [[6, '<< /Type /Pages /Count 5 >>']]);

    expect(evidence).toEqual([
      "Object 6 0: /Count is 5, but this node has no /Kids. PDFium takes this page tree to have 751 pages, so it can't load page 152.",
    ]);
  });

  it('names a node once when the tree lists it twice', async () => {
    const { evidence } = await open('<< /Type /Pages /Count 2 /Kids [6 0 R 6 0 R] >>', [[6, '<< /Type /Pages /Count 9 /Kids [3 0 R] >>']]);

    expect(evidence).toEqual(['Object 6 0: /Count is 9, but the page tree lists 1 page under this node.']);
  });
});
