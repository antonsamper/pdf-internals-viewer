import { describe, expect, it } from 'vitest';

// @ts-expect-error local JavaScript fixtures have no declarations
import { classicPdf } from '../scripts/fixtures/pdf-fixtures.mjs';
import { PdfInspector } from '../src/lib/pdf/inspector';
import { documentIssues } from '../src/lib/pdf/issues';

const BOX = '/MediaBox [0 0 612 792]';

/** The page size issues of a file with objects from number 2 on, where 2 0 is the page tree root. */
const sizeIssues = async (...objects: string[]) => {
  const { bytes } = classicPdf(
    ['<< /Type /Catalog /Pages 2 0 R >>', ...objects].map((object, index) => {
      return [index + 1, object];
    })
  );
  const document = await new PdfInspector().open(bytes);

  return documentIssues(document)
    .filter(({ title }) => {
      return title === 'Page size missing';
    })
    .map(({ evidence, objectId, summary }) => {
      return { evidence, objectId, summary };
    });
};

const root = (kids: string, count: number, more = '') => {
  return `<< /Type /Pages /Kids [${kids}] /Count ${count} ${more} >>`;
};

const page = (more = '', parent = '/Parent 2 0 R') => {
  return `<< /Type /Page ${parent} ${more} >>`;
};

describe('pages without a size', () => {
  it('names the page, and leads to it', async () => {
    expect(await sizeIssues(root('3 0 R 4 0 R', 2), page(BOX), page())).toEqual([
      {
        evidence: 'Object 4 0: page 2 has no /MediaBox of its own or from the nodes its /Parent leads to.',
        objectId: '4 0',
        summary: expect.stringContaining('A page has no size'),
      },
    ]);
  });

  it('counts many pages in one issue', async () => {
    const pages = Array.from({ length: 1200 }, () => {
      return page('/MediaBox null');
    });
    const kids = pages.map((_, index) => {
      return `${index + 3} 0 R`;
    });

    expect(await sizeIssues(root(kids.join(' '), 1200), ...pages)).toEqual([
      {
        evidence:
          'Object 3 0: page 1 is the first of 1,200 pages without a /MediaBox of their own or from the nodes their /Parent leads to.',
        objectId: '3 0',
        summary: expect.stringMatching(/^1,200 pages have no size/),
      },
    ]);
  });

  it.each([
    ['its parent', [root('3 0 R', 1, BOX), page()]],
    ['a parent further up', [root('3 0 R', 1, BOX), '<< /Type /Pages /Parent 2 0 R /Kids [4 0 R] /Count 1 >>', page('', '/Parent 3 0 R')]],
    ['another object', [root('3 0 R', 1), page('/MediaBox 4 0 R'), '[0 0 612 792]']],
    ['another object, through its parent', [root('3 0 R', 1, '/MediaBox 4 0 R'), page(), '[0 0 612 792]']],
    ['the root, when it does not name a parent', [root('3 0 R', 1, BOX), page('', '')]],
  ])('says nothing about a page that gets its size from %s', async (_, objects) => {
    expect(await sizeIssues(...objects)).toEqual([]);
  });

  it.each([
    ['is missing', [root('3 0 R', 1), page('', '/Parent 9 0 R')]],
    ['is not a dictionary', [root('3 0 R', 1), page('', '/Parent 4 0 R'), '[1]']],
    ['is not a reference', [root('3 0 R', 1), page('', '/Parent 7')]],
    ['leads back to itself', [root('3 0 R', 1), page('', '/Parent 4 0 R'), '<< /Type /Pages /Parent 4 0 R >>']],
  ])('says nothing about a page whose parent %s', async (_, objects) => {
    expect(await sizeIssues(...objects)).toEqual([]);
  });

  it('reports a page without a parent when the root has no size either', async () => {
    expect(await sizeIssues(root('3 0 R', 1), page('', ''))).toHaveLength(1);
  });

  it('says nothing about a root that is listed as a page', async () => {
    expect(await sizeIssues('<< /Type /Pages >>')).toEqual([]);
    expect(await sizeIssues('<< /S /JavaScript >>')).toEqual([]);
  });
});
