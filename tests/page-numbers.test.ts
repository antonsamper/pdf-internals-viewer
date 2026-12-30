import { describe, expect, it } from 'vitest';

// @ts-expect-error Node ESM fixture generators have no declaration file.
import { repeatedPagesPdf } from '../scripts/fixtures/pdf-fixtures.mjs';
import { PdfInspector } from '../src/lib/pdf/inspector';
import { documentIssues } from '../src/lib/pdf/issues';
import { PDFIUM_MAX_PAGE_DEPTH } from '../src/lib/pdf/limits';
import { objectSummary } from '../src/lib/pdf/object-context';
import { objectMarkdown } from '../src/lib/pdf/object-markdown';

type Nodes = [number, string][];

/** Page 3 listed 1,015 times, so whatever `kids` adds starts at page 1016. */
const openAfter1015 = (kids: string, count: number, nodes: Nodes = []) => {
  return new PdfInspector().open(repeatedPagesPdf({ count, kids: `[${'3 0 R '.repeat(1015)}${kids}]`, nodes }).bytes);
};

/** `/Pages` nodes from object 100 on, each inside the one before, with page 5 in the last. */
const nestedNodes = (levels: number): Nodes => {
  return Array.from({ length: levels }, (_, index) => {
    return [100 + index, `<< /Type /Pages /Count 1 /Kids [${index + 1 < levels ? 101 + index : 5} 0 R] >>`];
  });
};

describe('page numbers over 999', () => {
  it.each<[string, string, number, Nodes, string]>([
    ['a page listed again', '4 0 R 4 0 R', 1017, [], 'as pages 1016 and 1017.'],
    ['a /Count that is too high', '', 1016, [], "PDFium takes this page tree to have 1,016 pages, so it can't load page 1016."],
    ['a /Count that is too low', '4 0 R '.repeat(1002), 1015, [], "it doesn't reach page 1016 in Pages (4 0) or the 1,001 pages after it"],
    ['an entry without a page', 'null', 1016, [], "PDFium can't load page 1016, which it counts here."],
    [
      'a page written as a stream',
      '6 0 R',
      1016,
      [[6, '<< /Type /Page /Length 0 >>\nstream\n\nendstream']],
      'PDFium loads page 1016 from it',
    ],
    ['a page behind another reference', '6 0 R', 1016, [[6, '4 0 R']], '(page 1016 in Pages)'],
    [
      'a page nested too deeply',
      '100 0 R 4 0 R',
      1017,
      nestedNodes(PDFIUM_MAX_PAGE_DEPTH),
      "it doesn't load page 1016 or the 1 page after it.",
    ],
  ])('have no comma in Issues, for %s', async (_, kids, count, nodes, expected) => {
    const document = await openAfter1015(kids, count, nodes);
    const evidence = documentIssues(document)
      .map((issue) => {
        return issue.evidence;
      })
      .join('\n');

    expect(evidence).toContain(expected);
  });

  it('are the same in every line of an object copied as Markdown', async () => {
    const document = await openAfter1015('4 0 R', 1016);
    const objects = new Map(
      document.objects.map((object) => {
        return [object.id, object];
      })
    );
    const object = objects.get('4 0')!;
    const markdown = objectMarkdown({
      object,
      objects,
      pages: document.pages,
      relationships: { incoming: [], incomplete: false, outgoing: [] },
      summary: objectSummary(object, document.pages, [], objects),
    });

    expect(markdown).toContain('\nPage 1016 of 1,016. ');
    expect(markdown).toContain('\n- Page: 1016 of 1,016\n');
  });
});
