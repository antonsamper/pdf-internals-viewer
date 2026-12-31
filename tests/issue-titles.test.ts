import { describe, expect, it } from 'vitest';

import { ISSUE_TEXTS, diagnosticIssue, streamIssue } from '../src/lib/pdf/issues';

/** Each title an issue can have, with the technical name that goes with it. */
const TITLES = ISSUE_TEXTS.flatMap((text) => {
  return [text, ...(text.titleVariants ?? [])].map(({ technicalName, title }) => {
    return { pdfium: text.pdfium, technicalName, title };
  });
});

const FORMAT_TERMS =
  /\/[A-Z]|PDFium|parser|xref|cross-reference|catalogue|dictionary|trailer|stream|padding|generation|page tree|unresolved|truncated|packed|offset|null|array|node|indirect/i;

describe('issue titles', () => {
  it.each(TITLES)('$title', ({ pdfium, technicalName, title }) => {
    expect(title).not.toMatch(FORMAT_TERMS);
    // Two lines in the narrowest panel.
    expect(title.length).toBeLessThanOrEqual(50);
    expect(technicalName).not.toBe(title);

    // The note that says what PDFium is shows only when an issue is marked as being about it.
    if (title.includes('Chrome')) {
      expect(pdfium).toBe(true);
    }
  });

  it('are different for different problems', () => {
    const names = new Map<string, Set<string | undefined>>();

    for (const { technicalName, title } of TITLES) {
      names.set(title, (names.get(title) ?? new Set()).add(technicalName));
    }

    const shared = [...names].filter(([, technicalNames]) => {
      return technicalNames.size > 1;
    });
    const repeated = TITLES.map(({ title }) => {
      return title;
    }).filter((title, index, titles) => {
      return titles.indexOf(title) !== index;
    });

    expect(shared).toEqual([]);
    // One rule for the check of what PDFium reads, and one for every other limit.
    expect(repeated).toEqual(['Inspection limited']);
  });

  it('carry the technical name of the issue', () => {
    expect(diagnosticIssue('Dangling or unresolved reference: 9 0 R')).toMatchObject({
      technicalName: 'Unresolved object reference',
      title: "Refers to an object the inspector can't read",
    });
    expect(streamIssue('incorrect header check', '4 0', true)).toMatchObject({
      technicalName: 'Stream could not be read',
      title: 'Data could not be read',
    });
    expect(diagnosticIssue('Encrypted document unlocked locally.').technicalName).toBeUndefined();
  });

  // The rule's own title is for the least certain evidence.
  it.each([
    ['Chrome counts the pages differently', "Object 2 0: PDFium takes this page tree to have 2 pages, so it can't load page 2."],
    [
      'Chrome counts the pages differently',
      "Object 2 0: PDFium takes this page tree to have 1 page, so it doesn't reach page 2 in Pages (3 0).",
    ],
    ['Chrome counts the pages differently', 'Object 2 0: PDFium takes this page tree to have 1 page, so Pages leaves out 4 0.'],
    ['Chrome may count the pages differently', 'Object 2 0: PDFium may take this page tree to have 2 pages, so it may not load page 2.'],
    [
      'Page count too high for Chrome',
      "Object 2 0: PDFium's own count of the pages reaches 1,048,575, which is too many for it, so it finds no pages.",
    ],
    [
      'Page count too high for Chrome',
      'PDFium rebuild: PDFium still counts too many pages after it rebuilds the cross-references, and opens the file without pages.',
    ],
    [
      'Page count may be too high for Chrome',
      "Object 2 0: PDFium's own count of the pages may reach 1,048,575, which is too many for it, and then it finds no pages.",
    ],
    [
      'Unusual object where the page list should be',
      'Object 2 0: the page tree root is a stream without /Kids, so the page preview may not work.',
    ],
    ['Nothing listed in the page list', "Object 2 0: the page tree root has no /Kids. PDFium counts it as page 1 and can't load it."],
    [
      "Chrome can't read part of the index",
      "PDFium rebuild: PDFium can't load the /XRefStm stream at offset 707, because its /Size is negative.",
    ],
  ])('says "%s" for: %s', (title, evidence) => {
    expect(diagnosticIssue(evidence).title).toBe(title);
  });
});
