import { describe, expect, it } from 'vitest';

import type { PdfObjectRecord } from '../src/lib/pdf/types';

// @ts-expect-error shared JavaScript fixtures
import { classicPdf } from '../scripts/fixtures/pdf-fixtures.mjs';
import { PdfInspector } from '../src/lib/pdf/inspector';
import { resourceCatalog } from '../src/lib/pdf/resource-catalog';
import {
  fontEmbedding,
  lacksLetters,
  largestFirst,
  matchingResources,
  resourceTitle,
  sharedWith,
  storedSize,
  storedTotals,
} from '../src/lib/resource-list';

/** The resources of a PDF with `resources` as objects 4, 5 and so on. */
const catalogOf = async (resources: string[], more: [number, string][] = []) => {
  const { bytes } = classicPdf([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [] /Count 0 >>'],
    ...resources.map((source, index) => {
      return [index + 4, source];
    }),
    ...more,
  ]);
  const { objects } = await new PdfInspector().open(bytes);
  const map = new Map<string, PdfObjectRecord>(
    objects.map((object) => {
      return [object.id, object];
    })
  );

  return { entries: resourceCatalog(map), map };
};

const titlesOf = async (resources: string[], more?: [number, string][]) => {
  const { entries, map } = await catalogOf(resources, more);

  return entries.map((entry) => {
    return resourceTitle(entry, map);
  });
};

const image = (entries: string) => {
  return `<< /Type /XObject /Subtype /Image ${entries} /Length 1 >>\nstream\nx\nendstream`;
};

describe('resource titles', () => {
  it.each([
    ['its name', '/BaseFont /Helvetica', 'Helvetica'],
    ['its subset prefix', '/BaseFont /ABCDEF+Georgia', 'ABCDEF+Georgia'],
    ['a name in another object', '/BaseFont 20 0 R', 'Indirect'],
    ['a name with escaped characters', '/BaseFont /Times#20New', 'Times New'],
    ['control characters shown as code points', '/BaseFont /A#07B', 'A⟨U+0007⟩B'],
    ['its descriptor’s name when it has no /BaseFont', '/FontDescriptor << /FontName /Drawn >>', 'Drawn'],
    ['a label when it has no name', '', 'Unnamed font'],
    ['a label when its name is blank', '/BaseFont /#20#20', 'Unnamed font'],
    ['a label when its name is not a name', '/BaseFont 12', 'Unnamed font'],
    ['a label when its name leads to a missing object', '/BaseFont 99 0 R', 'Unnamed font'],
  ])('heads a font with %s', async (_, entries, title) => {
    expect(await titlesOf([`<< /Type /Font /Subtype /Type3 ${entries} >>`], [[20, '/Indirect']])).toEqual([title]);
  });

  it('cuts a very long font name', async () => {
    const [title] = await titlesOf([`<< /Type /Font /BaseFont /${'A'.repeat(5000)} >>`]);

    expect(title).toBe(`${'A'.repeat(200)}…`);
  });

  it.each([
    ['its size', '/Width 1200 /Height 800', '1200 × 800 image'],
    ['a size past the export limits', '/Width 20000 /Height 9000', '20000 × 9000 image'],
    ['a size in another object', '/Width 21 0 R /Height 800', '640 × 800 image'],
    ['the size of a mask', '/Width 8 /Height 9 /ImageMask true', '8 × 9 image mask'],
    ['no size when a side is missing', '/Width 1200', 'Image, size not given'],
    ['no size when a side is negative', '/Width 1200 /Height -8', 'Image, size not valid'],
    ['no size when a side is a fraction', '/Width 1.5 /Height 8', 'Image, size not valid'],
    ['no size when a side is a name', '/Width /Wide /Height 8 /ImageMask true', 'Image mask, size not valid'],
  ])('heads an image with %s', async (_, entries, title) => {
    expect(await titlesOf([image(entries)], [[21, '640']])).toEqual([title]);
  });

  it('tells an image from its soft mask', async () => {
    const size = '/Width 60 /Height 40';

    expect(await titlesOf([image(`${size} /SMask 5 0 R`), image(size)])).toEqual(['60 × 40 image', '60 × 40 soft mask']);
  });
});

describe('font embedding', () => {
  const file: [number, string] = [30, '<< /Length 1 >>\nstream\nx\nendstream'];
  const embedded = 'Embedded';
  const subset = 'Embedded, subset';
  const none = 'Not embedded: readers use a substitute';
  const unknown = 'Not known if embedded: the font’s details can’t be read';

  it.each([
    ['a standard font', '/Type1 /BaseFont /Helvetica', none],
    ['a font with an unusable descriptor', '/TrueType /FontDescriptor 12', unknown],
    ['a font whose descriptor is missing from the file', '/TrueType /FontDescriptor 99 0 R', unknown],
    ['a font whose descriptor is damaged', '/TrueType /FontDescriptor 33 0 R', unknown],
    ['a font whose descriptor names no file', '/TrueType /FontDescriptor << /FontName /A >>', none],
    ['a font whose descriptor is null', '/TrueType /FontDescriptor null', none],
    ['a TrueType font', '/TrueType /BaseFont /A /FontDescriptor << /FontFile2 30 0 R >>', embedded],
    ['a Type 1 font', '/Type1 /BaseFont /ABCDEF+A /FontDescriptor << /FontFile 30 0 R >>', subset],
    ['a Type 1C or OpenType font', '/Type1 /FontDescriptor << /FontName /ABCDEF+A /FontFile3 30 0 R >>', subset],
    [
      'a font with the subset tag only in its descriptor',
      '/TrueType /BaseFont /A /FontDescriptor << /FontName /ABCDEF+A /FontFile2 30 0 R >>',
      subset,
    ],
    ['a font whose file is missing', '/TrueType /FontDescriptor << /FontFile2 99 0 R >>', unknown],
    ['a font whose file is not a stream', '/TrueType /FontDescriptor << /FontFile2 (x) >>', unknown],
    ['a Type 3 font', '/Type3 /FontDescriptor << /FontName /A >>', 'Drawn by the PDF’s own instructions'],
    ['a composite font with a file', '/Type0 /BaseFont /A /DescendantFonts [31 0 R]', subset],
    ['a composite font without one', '/Type0 /BaseFont /ABCDEF+A /DescendantFonts [32 0 R]', none],
    ['a composite font that holds its inner font', '/Type0 /DescendantFonts [<< /FontDescriptor << /FontFile2 30 0 R >> >>]', embedded],
    ['a composite font whose inner font is missing', '/Type0 /DescendantFonts [99 0 R]', unknown],
    ['a composite font whose inner font is null', '/Type0 /DescendantFonts [null]', unknown],
    ['a composite font with two inner fonts', '/Type0 /DescendantFonts [32 0 R 31 0 R]', unknown],
    ['a composite font without an inner font', '/Type0', unknown],
    ['a font without a subtype', '99 0 R', unknown],
  ])('describes %s', async (_, entries, text) => {
    const { map } = await catalogOf(
      [`<< /Type /Font /Subtype ${entries} >>`],
      [
        file,
        [31, '<< /Type /Font /Subtype /CIDFontType2 /BaseFont /ABCDEF+A /FontDescriptor << /FontFile2 30 0 R >> >>'],
        [33, '@@@ )( >>'],
        [32, '<< /Type /Font /Subtype /CIDFontType0 /BaseFont /A /FontDescriptor << /FontName /A >> >>'],
      ]
    );

    expect(fontEmbedding(map.get('4 0')!, map)).toBe(text);
  });
});

describe('fonts without a record of their letters', () => {
  const file = '/FontDescriptor << /Flags 4 /FontFile2 30 0 R >>';
  const composite = (encoding: string, ordering: string) => {
    return `/Type0 /Encoding ${encoding} /DescendantFonts [<< /CIDSystemInfo << /Ordering (${ordering}) >> >>]`;
  };

  it.each([
    ['a composite font with codes of its own', composite('/Identity-H', 'Identity'), true],
    ['a vertical one', composite('/Identity-V', 'Identity'), true],
    ['an embedded TrueType font without an encoding', `/TrueType ${file}`, true],
    ['one whose codes are standard', '/TrueType /FontDescriptor << /Flags 32 /FontFile2 30 0 R >>', false],
    ['embedded dingbats', `/Type1 /BaseFont /ABCDEF+Dingbats ${file} /Encoding << /Differences [1 /a20] >>`, false],
    ['glyphs named by number', `/TrueType ${file} /Encoding << /Differences [0 /.notdef /g18 /g0A /c33] >>`, true],
    ['Type 3 glyphs named by character code', '/Type3 /Encoding << /Differences [34 /a34] >>', false],
    ['/ToUnicode', `${composite('/Identity-H', 'Identity')} /ToUnicode 30 0 R`, false],
    ['a /ToUnicode that is missing from the file', `${composite('/Identity-H', 'Identity')} /ToUnicode 99 0 R`, false],
    ['a known character collection', composite('/Identity-H', 'Japan1'), false],
    ['a known character map', composite('/90ms-RKSJ-H', 'Identity'), false],
    ['a composite font with no collection', '/Type0 /Encoding /Identity-H', false],
    ['a standard encoding', `/TrueType ${file} /Encoding /WinAnsiEncoding`, false],
    ['an encoding that is missing from the file', `/TrueType ${file} /Encoding 99 0 R`, false],
    ['glyphs named by letter', `/Type1 ${file} /Encoding << /Differences [1 /A /uni0042 /u1F600] >>`, false],
    ['some glyphs named by letter', `/Type1 ${file} /Encoding << /Differences [1 /A /g18] >>`, false],
    ['a Type 1 font file with its own encoding', '/Type1 /FontDescriptor << /FontFile 30 0 R >>', false],
    ['a standard font', '/Type1 /BaseFont /ZapfDingbats /Encoding << /Differences [1 /a109] >>', false],
    ['a font that is not embedded', '/TrueType /BaseFont /Arial', false],
    ['the inner font of a composite one', `/CIDFontType2 ${file}`, false],
  ])('tells whether the PDF leaves out the letters of %s', async (_, entries, lacks) => {
    const { map } = await catalogOf([`<< /Type /Font /Subtype ${entries} >>`], [[30, '<< /Length 1 >>\nstream\nx\nendstream']]);

    expect(lacksLetters(map.get('4 0')!, map)).toBe(lacks);
  });
});

describe('matching resources', () => {
  const resources = [
    '<< /Type /Font /BaseFont /ABCDEF+Times#20New >>',
    image('/Width 60 /Height 40'),
    '<< /Type /XObject /Subtype /Form /BBox [0 0 1 1] /Length 1 >>\nstream\nx\nendstream',
  ];

  it.each([
    ['All', '', ['4 0', '5 0', '6 0']],
    ['Image', '', ['5 0']],
    ['Form', '', ['6 0']],
    ['Attachment', '', []],
    ['All', 'times new', ['4 0']],
    ['All', '60 × 40', ['5 0']],
    ['All', '6 0', ['6 0']],
    ['Image', 'times', []],
  ] as const)('in %s with the text "%s"', async (category, filter, ids) => {
    const { entries, map } = await catalogOf(resources);

    expect(
      matchingResources(entries, map, category, filter).map(({ object }) => {
        return object.id;
      })
    ).toEqual(ids);
  });

  it('finds a composite font by the number and type of its inner font', async () => {
    const { entries, map } = await catalogOf([
      '<< /Type /Font /Subtype /Type0 /BaseFont /A /DescendantFonts [5 0 R] >>',
      '<< /Type /Font /Subtype /CIDFontType2 /BaseFont /A >>',
    ]);

    expect(matchingResources(entries, map, 'Font', '5 0')).toEqual([entries[0]]);
    expect(matchingResources(entries, map, 'Font', 'CIDFontType2')).toEqual([entries[0]]);
  });
});

describe('sizes in the PDF', () => {
  const stream = (length: number, entries = '') => {
    return `<< ${entries} /Length ${length} >>\nstream\n${'x'.repeat(length)}\nendstream`;
  };

  const picture = (length: number, entries = '') => {
    return stream(length, `/Type /XObject /Subtype /Image ${entries}`);
  };

  const font = (file: string) => {
    return `<< /Type /Font /Subtype /TrueType /BaseFont /A /FontDescriptor << /FontFile2 ${file} >> >>`;
  };

  const sizesOf = async (resources: string[], more?: [number, string][]) => {
    const { entries, map } = await catalogOf(resources, more);
    const { kinds, users } = storedTotals(entries, map);
    const cards = entries.map((entry) => {
      return [entry.object.id, storedSize(entry, map), sharedWith(entry, map, users)];
    });

    return { cards, kinds: Object.fromEntries(kinds) };
  };

  it('counts a font file that two fonts use once, and says on both that it is shared', async () => {
    const { cards, kinds } = await sizesOf(
      [font('30 0 R'), font('30 0 R'), font('31 0 R')],
      [
        [30, stream(500)],
        [31, stream(20)],
      ]
    );

    expect(cards).toEqual([
      ['4 0', 500, 1],
      ['5 0', 500, 1],
      ['6 0', 20, 0],
    ]);
    expect(kinds).toEqual({ Font: { bytes: 520 } });
  });

  it('gives a composite font the size of its font file', async () => {
    const { cards } = await sizesOf(
      ['<< /Type /Font /Subtype /Type0 /DescendantFonts [30 0 R] >>'],
      [
        [30, '<< /Type /Font /Subtype /CIDFontType2 /FontDescriptor << /FontFile2 31 0 R >> >>'],
        [31, stream(300)],
      ]
    );

    expect(cards).toEqual([['4 0', 300, 0]]);
  });

  it('counts a soft mask once, as an image of its own', async () => {
    const { cards, kinds } = await sizesOf([picture(100, '/SMask 6 0 R'), picture(200, '/SMask 6 0 R'), picture(30)]);

    expect(cards).toEqual([
      ['4 0', 100, 0],
      ['5 0', 200, 0],
      ['6 0', 30, 0],
    ]);
    expect(kinds).toEqual({ Image: { bytes: 330 } });
  });

  it('counts a file attached under two names once', async () => {
    const { cards, kinds } = await sizesOf(
      [],
      [
        [10, '<< /Type /Filespec /F (a.txt) /EF << /F 30 0 R >> >>'],
        [11, '<< /Type /Filespec /F (b.txt) /EF << /F 30 0 R >> >>'],
        [30, stream(70, '/Type /EmbeddedFile')],
      ]
    );

    expect(cards).toEqual([
      ['10 0', 70, 1],
      ['11 0', 70, 1],
    ]);
    expect(kinds).toEqual({ Attachment: { bytes: 70 } });
  });

  it('counts a stream that is both an image and an attachment in one total', async () => {
    const { kinds } = await sizesOf([picture(90)], [[10, '<< /Type /Filespec /F (a.png) /EF << /F 4 0 R >> >>']]);

    expect(kinds).toEqual({ Attachment: { bytes: 0 }, Image: { bytes: 90 } });
  });

  it('never gives data it can’t place a size', async () => {
    const { cards, kinds } = await sizesOf([
      '<< /Type /XObject /Subtype /Image /Width 1 /Height 1 >>',
      font('99 0 R'),
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
      '<< /Type /Font /Subtype /Type3 >>',
      picture(40),
    ]);

    expect(cards).toEqual([
      ['4 0', 'unknown', 0],
      ['5 0', 'unknown', 0],
      ['6 0', undefined, 0],
      ['7 0', undefined, 0],
      ['8 0', 40, 0],
    ]);
    expect(kinds).toEqual({ Font: { unknown: true }, Image: { bytes: 40, unknown: true } });
  });

  it('puts the largest first, then those without a size, and keeps the order of equal ones', async () => {
    const { entries, map } = await catalogOf([
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
      picture(20),
      picture(50),
      picture(20),
      '<< /Type /XObject /Subtype /Image >>',
      picture(0),
    ]);

    expect(
      largestFirst(entries, map).map(({ object }) => {
        return object.id;
      })
    ).toEqual(['6 0', '5 0', '7 0', '9 0', '4 0', '8 0']);
  });
});
