import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';

import type { PdfObjectRecord, StreamResult } from '../src/lib/pdf/types';

// @ts-expect-error shared plain JS fixture generator
import { classicPdf, digitToUnicodePdf } from '../scripts/fixtures/pdf-fixtures.mjs';
import { PdfInspector } from '../src/lib/pdf/inspector';
import { PAGE_TEXT_MAPPING_MS } from '../src/lib/pdf/limits';
import { pageTextSearchState, pageTextSourceList, stringBytes, unicodeMap, pageContentIds } from '../src/lib/pdf/page-text';
const fixture = (content: string, compressed = false, font = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', cmap?: string) => {
  const data = compressed ? deflateSync(Buffer.from(content, 'latin1')) : Buffer.from(content, 'latin1');
  const stream = Buffer.concat([
    Buffer.from(`<< /Length ${data.length}${compressed ? ' /Filter /FlateDecode' : ''} >>\nstream\n`),
    data,
    Buffer.from('\nendstream'),
  ]);

  return classicPdf([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 /Resources << /Font << /F1 5 0 R >> >> >>'],
    [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>'],
    [4, stream],
    [5, font],
    ...(cmap ? [[6, Buffer.from(`<< /Length ${cmap.length} >>\nstream\n${cmap}\nendstream`)]] : []),
  ]);
};

const sources = async (content: string, term: string, compressed = false, font?: string, cmap?: string, encrypted = false) => {
  const file = fixture(content, compressed, font, cmap);
  const inspector = new PdfInspector();
  const document = await inspector.open(file.bytes);
  const objects = new Map(
    document.objects.map((object) => {
      return [object.id, object];
    })
  );
  const { sources: results } = await pageTextSourceList(
    objects.get('3 0')!,
    objects,
    term,
    async (id) => {
      return inspector.readStream(id, 'decoded');
    },
    encrypted,
    () => {
      return false;
    }
  );

  return { bytes: file.bytes, objects, results };
};

/** A page drawn by one content stream per entry, numbered from object 4, after `missing` references to absent objects. */
const streamPageSources = async (contents: string[], term: string, missing = 0) => {
  const ids = contents.map((_, index) => {
    return index + 4;
  });
  const font = ids.length + 4;
  const absent = Array.from({ length: missing }, (_, index) => {
    return `${font + 1 + index} 0 R `;
  }).join('');
  const file = classicPdf([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [
      3,
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents [${absent}${ids
        .map((id) => {
          return `${id} 0 R`;
        })
        .join(' ')}] >>`,
    ],
    ...contents.map((content, index) => {
      return [ids[index], Buffer.from(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`)];
    }),
    [font, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'],
  ]);
  const inspector = new PdfInspector();
  const document = await inspector.open(file.bytes);
  const objects = new Map(
    document.objects.map((object) => {
      return [object.id, object];
    })
  );

  return pageTextSourceList(
    objects.get('3 0')!,
    objects,
    term,
    async (id) => {
      return inspector.readStream(id, 'decoded');
    },
    false,
    () => {
      return false;
    }
  );
};

const selected = (
  bytes: Uint8Array,
  ranges: {
    start: number;
    end: number;
  }[]
) => {
  return ranges.map((range) => {
    return Buffer.from(bytes.subarray(range.start, range.end)).toString('latin1');
  });
};

/** A page whose /Contents lists `missing` references to absent objects, then object 4. */
const contentsPage = (missing: number) => {
  const refs = Array.from({ length: missing }, (_, index) => {
    return { ref: `${index + 10} 0`, text: '', type: 'reference' as const };
  });

  return {
    value: {
      entries: [
        {
          key: 'Contents',
          value: { items: [...refs, { ref: '4 0', text: '', type: 'reference' as const }], text: '', type: 'array' as const },
        },
      ],
      text: '',
      type: 'dictionary' as const,
    },
  } as PdfObjectRecord;
};

describe('page text source mapping', () => {
  for (const encoding of [undefined, 'StandardEncoding', 'WinAnsiEncoding', 'MacRomanEncoding']) {
    it(`respects quote codes in ${encoding ?? 'default Type1 encoding'}`, async () => {
      const standard = !encoding || encoding === 'StandardEncoding';
      const font = `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica${encoding ? ` /Encoding /${encoding}` : ''} >>`;
      const content = "BT /F1 12 Tf (`can't) Tj ET";
      const { results } = await sources(content, standard ? '‘can’t' : "`can't", false, font);

      expect(selected(results[0].bytes, results[0].ranges)).toEqual(["`can't"]);
      const wrong = await sources(content, standard ? "`can't" : '‘can’t', false, font);

      expect(wrong.results[0].ranges).toEqual([]);
    });
  }

  it('maps large ligature expansions without exceeding the argument stack', async () => {
    const cmap = `1 beginbfchar <41> <${'0041'.repeat(16)}> endbfchar`;
    const { results } = await sources(
      `BT /F1 12 Tf (${'A'.repeat(10000)}) Tj ET`,
      'AAAA',
      false,
      '<< /Type /Font /Subtype /Type0 /BaseFont /Custom /ToUnicode 6 0 R >>',
      cmap
    );

    expect(results[0].bytes.length).toBeGreaterThan(10000);
    expect(selected(results[0].bytes, results[0].ranges)).toEqual(['A']);
  });

  it('maps a case-insensitive split word in a compressed MacRoman subset font', async () => {
    const { results } = await sources(
      'q BT /F1 1 Tf [(Lor) 17 (em) -91 ( ) -35 (ipsum)] TJ ET Q',
      'lorem',
      true,
      '<< /Type /Font /Subtype /TrueType /BaseFont /NPPOAD+HelveticaNeue-Light /Encoding /MacRomanEncoding >>'
    );

    expect(results).toHaveLength(1);
    expect(selected(results[0].bytes, results[0].ranges)).toEqual(['Lor', 'em']);
    expect(results[0].originalRanges).toBeUndefined();
    expect(results[0].incomplete).toBe(false);
  });

  it('maps a word split across TJ strings without highlighting kerning, delimiters or operators', async () => {
    const { results, bytes } = await sources('BT /F1 12 Tf [(Hel) -20 (lo)] TJ ET', 'Hello');

    expect(results).toHaveLength(1);
    expect(selected(results[0].bytes, results[0].ranges)).toEqual(['Hel', 'lo']);
    expect(selected(bytes, results[0].originalRanges!)).toEqual(['Hel', 'lo']);
  });

  it('finds a phrase with a spacing adjustment without selecting the adjustment bytes', async () => {
    const { results } = await sources('BT /F1 12 Tf [(Hello) -250 (world)] TJ ET', 'Hello world');

    expect(selected(results[0].bytes, results[0].ranges)).toEqual(['Hello', 'world']);
  });

  it('joins consecutive text-showing operators and handles octal escapes and hex strings', async () => {
    const { results } = await sources('BT /F1 12 Tf (H\\145l) Tj <6C6F> Tj ET', 'hello');

    expect(selected(results[0].bytes, results[0].ranges)).toEqual(['H\\145l', '6C6F']);
  });

  it('provides decoded ranges and only a containing-stream link for compressed or encrypted bytes', async () => {
    for (const [compressed, encrypted] of [
      [true, false],
      [false, true],
    ]) {
      const { results } = await sources('BT /F1 12 Tf (Hello) Tj ET', 'Hello', compressed, undefined, undefined, encrypted);

      expect(results[0].ranges).toHaveLength(1);
      expect(results[0].originalRanges).toBeUndefined();
    }
  });

  it('resolves inherited fonts and maps supported ToUnicode strings, including a ligature', async () => {
    const cmap = '3 beginbfchar\n<0001> <0048>\n<0002> <0069>\n<0003> <00660069>\nendbfchar';
    const { results } = await sources(
      'BT /F1 12 Tf <000100020003> Tj ET',
      'Hifi',
      false,
      '<< /Type /Font /Subtype /Type0 /ToUnicode 6 0 R >>',
      cmap
    );

    expect(selected(results[0].bytes, results[0].ranges)).toEqual(['000100020003']);
  });

  it('does not guess at custom encodings or unsupported CMaps', async () => {
    for (const font of ['<< /Subtype /Type1 /BaseFont /Symbol >>', '<< /Subtype /TrueType /Encoding << /Differences [65 /Z] >> >>']) {
      const { results } = await sources('BT /F1 12 Tf (Hello) Tj ET', 'Hello', false, font);

      expect(results[0].ranges).toEqual([]);
      expect(results[0].originalRanges).toBeUndefined();
    }

    expect(unicodeMap('/Parent usecmap 1 beginbfchar <00> <0041> endbfchar')).toBeUndefined();
  });

  it('does not guess code widths or reinterpret partial multibyte character codes', async () => {
    expect(unicodeMap('2 beginbfchar <01> <0041> <0102> <0042> endbfchar')).toBeUndefined();
    const cmap = '1 beginbfchar <0001> <0041> endbfchar';
    const { results } = await sources('BT /F1 12 Tf <FF0001> Tj ET', 'A', false, '<< /Subtype /Type0 /ToUnicode 6 0 R >>', cmap);

    expect(results[0].ranges).toEqual([]);
  });

  it('maps sequential and explicit Unicode ranges, including ligatures and surrogate pairs', async () => {
    const map = unicodeMap(
      '1 beginbfchar <00> <0048> endbfchar 2 beginbfrange <01> <02> <0069> <03> <04> [<00660069> <D83DDE00>] endbfrange'
    )!;

    expect([...map]).toEqual([
      ['00', 'H'],
      ['01', 'i'],
      ['02', 'j'],
      ['03', 'fi'],
      ['04', '😀'],
    ]);
    const { results, bytes } = await sources(
      'BT /F1 12 Tf <000100020003> Tj ET',
      'ABC',
      false,
      '<< /Subtype /Type0 /ToUnicode 6 0 R >>',
      '1 beginbfrange <0001> <0003> <0041> endbfrange'
    );

    expect(selected(results[0].bytes, results[0].ranges)).toEqual(['000100020003']);
    expect(selected(bytes, results[0].originalRanges!)).toEqual(['000100020003']);
  });

  it('rejects malformed, overflowing, oversized and variable-width Unicode ranges', () => {
    for (const cmap of [
      '1 beginbfrange <01> <02> [<0041>] endbfrange',
      '1 beginbfrange <02> <01> <0041> endbfrange',
      '1 beginbfrange <000000> <FFFFFF> <0041> endbfrange',
      '1 beginbfrange <00> <01> <FFFF> endbfrange',
      '2 beginbfchar <01> <0041> endbfchar',
      '1 beginbfrange <00> <01> <0041> unexpected endbfrange',
      '2 begincodespacerange <00> <FF> <0000> <FFFF> endcodespacerange 1 beginbfrange <0000> <0001> <0041> endbfrange',
    ]) {
      expect(unicodeMap(cmap)).toBeUndefined();
    }

    expect(unicodeMap('1 beginbfrange <00> <01> <00FF> endbfrange')?.get('01')).toBe('Ā');
  });

  it('keeps repeated source occurrences separate and never joins across lines, text objects or unknown fonts', async () => {
    const { results } = await sources('BT /F1 12 Tf (Hello Hello) Tj ET', 'Hello');

    expect(results).toHaveLength(2);
    expect(results[0].ranges[0].start).not.toBe(results[1].ranges[0].start);
    for (const separator of ['0 -12 Td', 'ET BT', '/Unknown 12 Tf (x) Tj /F1 12 Tf']) {
      const { results: joined } = await sources(`BT /F1 12 Tf (Hel) Tj ${separator} (lo) Tj ET`, 'Hello');

      expect(joined[0].ranges).toEqual([]);
    }
  });

  it('stops at inline image data and treats malformed/truncated parsing as incomplete', async () => {
    const { results } = await sources('BT /F1 12 Tf (Hello) Tj ET BI /W 1 /H 1 ID random', 'Hello');

    expect(results[0].ranges).toHaveLength(1);
    expect(results[0].incomplete).toBe(true);
  });

  it('cancels without reading more streams and safely follows indirect Contents arrays with cycles', async () => {
    const { objects } = await sources('BT /F1 12 Tf (Hello) Tj ET', 'Hello');
    const page = objects.get('3 0')!;
    const { sources: result } = await pageTextSourceList(
      page,
      objects,
      'Hello',
      () => {
        throw new Error('Must not read');
      },
      false,
      () => {
        return true;
      }
    );

    expect(result).toEqual([]);
    expect(pageContentIds(page, objects)).toEqual({ complete: true, ids: ['4 0'] });
  });

  it('decodes escaped parentheses, continued lines and odd hex nibbles with source offsets', () => {
    expect(
      stringBytes('(a\\(b\\)\\\r\nc)').map((byte) => {
        return byte.value;
      })
    ).toEqual([97, 40, 98, 41, 99]);
    expect(stringBytes('<4 1 2>')).toEqual([
      { end: 4, start: 1, value: 65 },
      { end: 6, start: 5, value: 32 },
    ]);
  });

  it('caps a page at 100 text sources and reports the list as limited, not the fully read stream', async () => {
    const list = await streamPageSources([`BT /F1 12 Tf (${'Hi '.repeat(130)}) Tj ET`], 'Hi');

    expect(list.sources).toHaveLength(100);
    expect(
      list.sources.every((source) => {
        return source.ranges.length === 1 && !source.incomplete;
      })
    ).toBe(true);
    expect(list.limited).toBe(true);
  });

  it('reports unread content streams past the source limit without marking read sources incomplete', async () => {
    const shown = 'BT /F1 12 Tf (Hello) Tj ET';
    const list = await streamPageSources(
      [
        ...Array.from({ length: 99 }, () => {
          return '0 0 m 1 1 l S';
        }),
        shown,
        shown,
      ],
      'Hello'
    );

    expect(list.limited).toBe(true);
    expect(list.sources).toHaveLength(100);
    expect(
      list.sources
        .filter((source) => {
          return source.ranges.length;
        })
        .map((source) => {
          return source.id;
        })
    ).toEqual(['103 0']);
    expect(
      list.sources.some((source) => {
        return source.incomplete;
      })
    ).toBe(false);
  });

  it('reads content streams listed after 500 other /Contents references', async () => {
    const list = await streamPageSources(['BT /F1 12 Tf (Hello) Tj ET'], 'Hello', 500);

    expect(
      list.sources.map((source) => {
        return [source.id, source.ranges.length];
      })
    ).toEqual([['4 0', 1]]);
    expect(list.limited).toBe(false);
  });

  it('says when a page lists more /Contents references than it follows', () => {
    const stream = { id: '4 0', stream: { filters: [], length: 1 } } as PdfObjectRecord;
    const objects = new Map([['4 0', stream]]);

    expect(pageContentIds(contentsPage(9_999), objects)).toEqual({ complete: true, ids: ['4 0'], missing: true });
    expect(pageContentIds(contentsPage(10_000), objects)).toEqual({ complete: false, ids: [], missing: true });
  });

  it('says a page lists more /Contents references than it follows when the inspector cut its /Contents short', () => {
    const stream = { id: '4 0', stream: { filters: [], length: 1 } } as PdfObjectRecord;
    const page = contentsPage(0);
    const contents = page.value.entries[0].value;

    expect(
      pageContentIds(
        { ...page, value: { ...page.value, entries: [{ key: 'Contents', value: { ...contents, omitted: 1 } }] } } as PdfObjectRecord,
        new Map([['4 0', stream]])
      )
    ).toEqual({
      complete: false,
      ids: ['4 0'],
    });
  });

  it('does not report a page with exactly 100 sources as limited', async () => {
    const list = await streamPageSources(
      [
        ...Array.from({ length: 99 }, () => {
          return '0 0 m 1 1 l S';
        }),
        'BT /F1 12 Tf (Hello) Tj ET',
      ],
      'Hello'
    );

    expect(list.sources).toHaveLength(100);
    expect(
      list.sources.some((source) => {
        return source.incomplete;
      })
    ).toBe(false);
    expect(list.limited).toBe(false);
  });

  it('starts a new line for \' and " and maps the string operand of "', async () => {
    const quote = await sources("BT /F1 12 Tf 14 TL (Hel) Tj (lo) ' ET", 'Hello');

    expect(quote.results).toHaveLength(1);
    expect(quote.results[0].ranges).toEqual([]);
    const next = await sources("BT /F1 12 Tf 14 TL (Hel) Tj (lo) ' ET", 'lo');

    expect(selected(next.bytes, next.results[0].originalRanges!)).toEqual(['lo']);
    const spaced = await sources('BT /F1 12 Tf 14 TL (Hel) Tj 1 2 (lo) " ET', 'Hello');

    expect(spaced.results[0].ranges).toEqual([]);
    const { bytes, results } = await sources('BT /F1 12 Tf 14 TL 1 2 (Hello) " ET', 'Hello');

    expect(selected(bytes, results[0].originalRanges!)).toEqual(['Hello']);
  });
});

/** A font whose codes 32 to 122 are all half as wide as the font size, so “Hel” ends 18 to the right at size 12. */
const evenFont = (subtype = 'Type1', width = 500, more = '') => {
  return `<< /Type /Font /Subtype /${subtype} /BaseFont /Helvetica /Encoding /WinAnsiEncoding /FirstChar 32 /LastChar 122 /Widths [${`${width} `.repeat(91)}] ${more} >>`;
};

/** The bytes “Hello” leads to on a page that draws `content`, one list for each match. */
const helloIn = async (content: string, font = evenFont(), cmap?: string) => {
  const { results } = await sources(content, 'Hello', false, font, cmap);

  return results
    .filter(({ ranges }) => {
      return ranges.length;
    })
    .map(({ bytes, ranges }) => {
      return selected(bytes, ranges);
    });
};

describe('words drawn in pieces', () => {
  it('follows a word through each operator that moves along the line', async () => {
    for (const move of [
      '17.5 0 Td',
      '17.5 0 TD',
      '1 0 0 1 117.5 700 Tm',
      '14 TL T* 17.5 14 Td',
      '0 -14 TD T* 17.5 28 Td',
      '5 0 Td 1 0 0 1 12.5 0 cm',
      '[] TJ 30 9 Td -12.5 -9 Td',
    ]) {
      expect(await helloIn(`BT /F1 12 Tf 1 0 0 1 100 700 Tm (Hel) Tj ${move} (lo) Tj ET`), move).toEqual([['Hel', 'lo']]);
    }
  });

  it('follows a word in the fonts Chrome writes', async () => {
    const cmap = '1 beginbfrange <0001> <0005> [<0048> <0065> <006C> <006C> <006F>] endbfrange';
    const composite = (widths: string, encoding = 'Identity-H') => {
      return `<< /Type /Font /Subtype /Type0 /Encoding /${encoding} /ToUnicode 6 0 R /DescendantFonts [<< /Type /Font /Subtype /CIDFontType2 ${widths} >>] >>`;
    };

    const content = 'BT /F1 16 Tf 1 0 0 -1 8 54 Tm <0001> Tj 11.2 0 Td <000200030004> Tj 16 0 Td <0005> Tj ET';
    const pieces = [['0001', '000200030004', '0005']];

    expect(await helloIn(content, composite('/W [1 [722] 2 [500 250] 4 5 250]'), cmap)).toEqual(pieces);
    expect(await helloIn(content, composite('/DW 250 /W [1 [722] 2 2 500]'), cmap)).toEqual(pieces);
    // Vertical writing, and a list that can't be read.
    expect(await helloIn(content, composite('/W [1 [722] 2 [500 250] 4 5 250]', 'Identity-V'), cmap)).toEqual([]);
    expect(await helloIn(content, composite('/DW 250 /W [1 [722] 2 [500 250] /x [250]]'), cmap)).toEqual([]);
    expect(await helloIn(content, composite('/W [0 4294967295 500]'), cmap)).toEqual([]);

    const type3 = evenFont('Type3', 1024, '/FontMatrix [0.00048828125 0 0 -0.00048828125 0 0] /ToUnicode 6 0 R');
    const letters = '4 beginbfchar <48> <0048> <65> <0065> <6C> <006C> <6F> <006F> endbfchar';

    expect(await helloIn('BT /F1 12 Tf (H) Tj 6 0 Td (ell) Tj 18 0 Td (o) Tj ET', type3, letters)).toEqual([['H', 'ell', 'o']]);
  });

  it('counts spacing, scaling and TJ numbers in the width of a piece', async () => {
    for (const [pieces, ranges] of [
      ['1 Tc (Hel) Tj 21 0 Td (lo) Tj', ['Hel', 'lo']],
      ['50 Tz (Hel) Tj 9 0 Td (lo) Tj', ['Hel', 'lo']],
      ['9 Tw (a Hel) Tj 39 0 Td (lo) Tj', ['Hel', 'lo']],
      ['[(He) 400 (l)] TJ 13.2 0 Td (lo) Tj', ['He', 'l', 'lo']],
      ['18.1 0 Td (Hel) Tj 24 0 Td [500 (lo)] TJ', ['Hel', 'lo']],
      ['(Hel) Tj 9 18 0 Td (lo) Tj', ['Hel', 'lo']],
      ['q 50 Tz Q (Hel) Tj 18 0 Td (lo) Tj', ['Hel', 'lo']],
      ['14 TL 9 1 (a Hel) " 44 0 Td (lo) Tj', ['Hel', 'lo']],
    ] as const) {
      expect(await helloIn(`BT /F1 12 Tf ${pieces} ET`), pieces).toEqual([ranges]);
    }

    for (const pieces of [
      '1 Tc (Hel) Tj 18 0 Td (lo) Tj',
      '3 Tc (Hel) Tj 27 0 Td (lo) Tj',
      '50 Tz (Hel) Tj 18 0 Td (lo) Tj',
      '(Hel) Tj 19 0 Td [-150 (lo)] TJ',
      '[(Hel) -170] TJ 21.2 0 Td (lo) Tj',
    ]) {
      expect(await helloIn(`BT /F1 12 Tf ${pieces} ET`), pieces).toEqual([]);
    }
  });

  it('never joins the end of a line to the start of the next', async () => {
    for (const move of [
      '0 -14 Td',
      '18 -14 Td',
      '18 -2 TD',
      '14 TL T*',
      '14 TL T* 18 0 Td',
      '1 0 0 1 118 686 Tm',
      '18 0 Td 1 0 0 1 0 -14 cm',
    ]) {
      expect(await helloIn(`BT /F1 12 Tf 1 0 0 1 100 700 Tm (Hel) Tj ${move} (lo) Tj ET`), move).toEqual([]);
    }
  });

  it('never joins two columns', async () => {
    const columns =
      'BT /F1 12 Tf 1 0 0 1 72 700 Tm (say Hel) Tj 1 0 0 1 120 700 Tm (lo there) Tj 1 0 0 1 72 686 Tm (Hel) Tj 1 0 0 1 120 686 Tm (lo) Tj ET';

    expect(await helloIn(columns)).toEqual([]);
  });

  it('never joins two table cells with 0.12 of the font size or more between them', async () => {
    for (const space of [1.5, 2, 3, 8]) {
      expect(await helloIn(`BT /F1 12 Tf (Hel) Tj ${18 + space} 0 Td (lo) Tj ET`), `${space}`).toEqual([]);
    }
  });

  it('never joins text set higher, in another size, drawn twice or after a piece it cannot measure', async () => {
    for (const pieces of [
      '(Hel) Tj 18 4 Td (lo) Tj',
      '(Hel) Tj 4 Ts 18 0 Td (lo) Tj',
      '(Hel) Tj /F1 8 Tf 18 0 Td (lo) Tj',
      '(Hello) Tj 0.3 0 Td (Hel) Tj 0 0 Td (lo) Tj',
      '/Unknown 12 Tf (xx) Tj /F1 12 Tf (Hel) Tj 18 0 Td (lo) Tj',
      '(Hel) Tj 18 Td (lo) Tj',
      "(Hel) Tj (lo) '",
    ]) {
      const whole = pieces.startsWith('(Hello)') ? [['Hello']] : [];

      expect(await helloIn(`BT /F1 12 Tf ${pieces} ET`), pieces).toEqual(whole);
    }
  });

  it('gives up when the font has no widths, as the standard fonts often do', async () => {
    const plain = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';

    expect(await helloIn('BT /F1 12 Tf (Hel) Tj 17.3 0 Td (lo) Tj ET', plain)).toEqual([]);
    expect(await helloIn('BT /F1 12 Tf (Hel) Tj (lo) Tj 0 -14 Td (Hello) Tj ET', plain)).toEqual([['Hel', 'lo'], ['Hello']]);
  });

  it('follows rotated, mirrored and scaled text along its own direction', async () => {
    for (const matrix of ['0 1 -1 0 300 300', '0.866 0.5 -0.5 0.866 300 300', '-1 0 0 -1 300 300', '2 0 0 -3 300 300']) {
      expect(await helloIn(`BT /F1 12 Tf ${matrix} Tm (Hel) Tj 17.5 0 Td (lo) Tj ET`), matrix).toEqual([['Hel', 'lo']]);
      // The same place on the page, but across the direction of the text.
      expect(await helloIn(`BT /F1 12 Tf ${matrix} Tm (Hel) Tj 0 17.5 Td (lo) Tj ET`), matrix).toEqual([]);
    }

    expect(await helloIn('BT /F1 12 Tf 0 1 -1 0 300 300 Tm (Hel) Tj 1 0 0 1 300 318 Tm (lo) Tj ET')).toEqual([]);
  });

  it('does not take a narrow letter drawn twice for two', async () => {
    const { results } = await sources('BT /F1 12 Tf (l) Tj 0.3 0 Td (l) Tj ET', 'll', false, evenFont('Type1', 222));

    expect(results[0].ranges).toEqual([]);
  });

  it('stops reading widths at a limit for the whole search', async () => {
    const { objects } = await sources('BT ET', 'Hello', false, evenFont());
    const state = pageTextSearchState(objects);
    const mapped = async () => {
      const { sources: results } = await pageTextSourceList(
        objects.get('3 0')!,
        objects,
        'Hello',
        async () => {
          return { bytes: new Uint8Array(), filters: [], text: 'BT /F1 12 Tf (Hel) Tj 18 0 Td (lo) Tj ET' } as unknown as StreamResult;
        },
        false,
        () => {
          return false;
        },
        state
      );

      return results[0].ranges.length;
    };

    state.widths.codes = 90;
    expect(await mapped()).toBe(0);
    state.decoders.clear();
    state.widths.codes = 91;
    expect(await mapped()).toBe(2);
    expect(state.widths.codes).toBe(0);
  });

  describe('with Hebrew letters, which Chrome draws from left to right', () => {
    // A is alef and B is lamed.
    const font = evenFont('Type1', 500, '/ToUnicode 6 0 R');
    const cmap =
      '2 beginbfchar <41> <05D0> <42> <05DC> endbfchar 1 beginbfrange <20> <39> <0020> endbfrange 1 beginbfrange <61> <7A> <0061> endbfrange';
    const found = async (content: string, term: string) => {
      const { results } = await sources(`BT /F1 12 Tf ${content} ET`, term, false, font, cmap);

      return results.flatMap(({ bytes, ranges }) => {
        return ranges.length ? [selected(bytes, ranges)] : [];
      });
    };

    it('never joins the letters, which would spell another word', async () => {
      // The page shows “אל”, drawn as lamed, then alef.
      expect(await found('(B) Tj 6 0 Td (A) Tj', 'לא')).toEqual([]);
      expect(await found('(B) Tj 6 0 Td (A) Tj', 'אל')).toEqual([]);
    });

    it('never joins them to numbers, full stops or English words on a mixed line', async () => {
      const mixed =
        '(.) Tj 3 0 Td (12) Tj 12 0 Td (A) Tj 6 0 Td (12) Tj 12 0 Td (BA) Tj 12 0 Td (.) Tj 12 0 Td (w) Tj 6 0 Td (alk) Tj 18 0 Td (A) Tj';

      for (const term of ['12א', 'א12', 'לא.', 'walkא']) {
        expect(await found(mixed, term), term).toEqual([]);
      }

      expect(await found(mixed, 'walk')).toEqual([['w', 'alk']]);
      // The letters stay known through a string that follows without a move.
      expect(await found('(A) Tj (1) Tj 12 0 Td (2) Tj', 'א12')).toEqual([]);
    });
  });

  it('never joins pieces drawn from right to left', async () => {
    expect(await helloIn('BT /F1 12 Tf 1 0 0 1 100 700 Tm (Hel) Tj -12 0 Td (lo) Tj ET')).toEqual([]);
  });
});

/** The page of a PDF whose fonts F2 to F4 share the digit-only ToUnicode stream 6, and a reader that counts its parses. */
const digitToUnicodePage = async () => {
  const inspector = new PdfInspector();
  const document = await inspector.open(digitToUnicodePdf(3).bytes);
  const objects = new Map(
    document.objects.map((object) => {
      return [object.id, object];
    })
  );
  const reads: string[] = [];
  let parses = 0;
  const readStream = async (id: string) => {
    const stream = await inspector.readStream(id, 'decoded');

    reads.push(id);

    // The parser reads `text` once, so counting reads of it counts parses.
    return {
      ...stream,
      get text() {
        parses += id === '6 0' ? 1 : 0;

        return stream.text;
      },
    };
  };

  return {
    objects,
    page: objects.get('3 0')!,
    parses: () => {
      return parses;
    },
    readStream,
    reads,
  };
};

describe('ToUnicode maps during one search', () => {
  it('parses a map that several fonts and pages share once per search', async () => {
    const { objects, page, parses, readStream } = await digitToUnicodePage();
    const search = (state = pageTextSearchState(objects)) => {
      return pageTextSourceList(
        page,
        objects,
        'Hello',
        readStream,
        false,
        () => {
          return false;
        },
        state
      );
    };

    const state = pageTextSearchState(objects);
    const first = await search(state);

    await search(state);
    expect(parses()).toBe(1);
    expect(first.sources).toHaveLength(1);
    expect(first.sources[0].ranges).toHaveLength(1);
    await search();
    expect(parses()).toBe(2);
  });

  it('says a source may be partial when its encrypted data is cut off', async () => {
    const { objects, page, readStream } = await digitToUnicodePage();
    const cutOff = async (id: string) => {
      return { ...(await readStream(id)), incomplete: true as const };
    };

    const notCancelled = () => {
      return false;
    };

    const whole = await pageTextSourceList(page, objects, 'Hello', readStream, false, notCancelled);
    const found = await pageTextSourceList(page, objects, 'Hello', cutOff, false, notCancelled);
    const missing = await pageTextSourceList(page, objects, 'absent', cutOff, false, notCancelled);

    expect(whole.sources).toMatchObject([{ incomplete: false }]);
    expect(found.sources).toMatchObject([{ incomplete: true, ranges: [expect.anything()] }]);
    expect(missing.sources).toMatchObject([{ incomplete: true, ranges: [] }]);
  });

  it('maps the page in well under a second when its fonts share 256 KiB of digits as a ToUnicode map', async () => {
    const { objects, page, readStream } = await digitToUnicodePage();
    const started = performance.now();
    const list = await pageTextSourceList(page, objects, 'Hello', readStream, false, () => {
      return false;
    });

    // The old parser took about 33 seconds for each font.
    expect(performance.now() - started).toBeLessThan(1000);
    expect(list.sources[0].ranges).toHaveLength(1);
  });

  it('stops before the next font once a pause lets the search be cancelled', async () => {
    const { objects, page, readStream, reads } = await digitToUnicodePage();
    let pauses = 0;
    let cancelled = false;
    const list = await pageTextSourceList(
      page,
      objects,
      'Hello',
      readStream,
      false,
      () => {
        return cancelled;
      },
      {
        ...pageTextSearchState(objects),
        // The Cancel click lands during the pause before the third font, F3.
        pause: async () => {
          pauses++;
          cancelled = pauses === 3;
        },
      }
    );

    expect(list.sources).toEqual([]);
    expect(list.mappingStopped).toBe(false);
    expect(pauses).toBe(3);
    expect(reads).toEqual(['6 0']);
  });

  it('stops before the next font and marks the page once the mapping time runs out', async () => {
    const { objects, page, readStream, reads } = await digitToUnicodePage();
    let clock = 0;
    const state = pageTextSearchState(objects, () => {
      return clock;
    });
    const pause = state.pause;
    let pauses = 0;
    const list = await pageTextSourceList(
      page,
      objects,
      'Hello',
      readStream,
      false,
      () => {
        return false;
      },
      {
        ...state,
        // The budget runs out during the pause before the third font, F3.
        pause: async () => {
          pauses++;
          if (pauses === 3) {
            clock = PAGE_TEXT_MAPPING_MS;
          }

          await pause();
        },
      }
    );

    expect(list).toEqual({ contentsLimited: false, limited: false, mappingStopped: true, sources: [] });
    expect(reads).toEqual(['6 0']);
  });
});
