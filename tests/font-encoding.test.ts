import { describe, expect, it, vi } from 'vitest';

// @ts-expect-error shared plain JS fixture generator
import { classicPdf } from '../scripts/fixtures/pdf-fixtures.mjs';
import { glyphText } from '../src/lib/pdf/font-encoding';
import { PdfInspector } from '../src/lib/pdf/inspector';
import { pageTextSourceList } from '../src/lib/pdf/page-text';

/** An embedded font with its own codes, as LaTeX writes them. Flag 4 marks it as symbolic. */
const latexFont = (encoding: string, rest = '') => {
  return `<< /Type /Font /Subtype /Type1 /BaseFont /ABCDEF+NimbusRomNo9L-Regu /Encoding ${encoding} /FontDescriptor << /Type /FontDescriptor /Flags 4 /FontFile 7 0 R >> ${rest} >>`;
};

const helvetica = (encoding: string) => {
  return `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding ${encoding} >>`;
};

/** The bytes highlighted for each match of `term` in a page that shows `shown`. Object 6 is `extra`, for an encoding or a stream. */
const highlighted = async (shown: string, term: string, font: string, extra = 'null') => {
  const content = Buffer.from(`BT /F1 12 Tf ${shown} Tj ET`, 'latin1');
  const { bytes } = classicPdf([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>'],
    [4, Buffer.concat([Buffer.from(`<< /Length ${content.length} >>\nstream\n`), content, Buffer.from('\nendstream')])],
    [5, font],
    [6, extra],
    [7, '<< /Length 0 >>\nstream\n\nendstream'],
  ]);
  const inspector = new PdfInspector();
  const document = await inspector.open(bytes);
  const objects = new Map(
    document.objects.map((object) => {
      return [object.id, object];
    })
  );
  const { sources } = await pageTextSourceList(
    objects.get('3 0')!,
    objects,
    term,
    (id) => {
      return inspector.readStream(id, 'decoded');
    },
    false,
    () => {
      return false;
    }
  );

  return sources.flatMap((source) => {
    return source.ranges.map((range) => {
      return Buffer.from(source.bytes.subarray(range.start, range.end)).toString('latin1');
    });
  });
};

const toUnicode = (rows: string[]) => {
  const map = `${rows.length} beginbfchar ${rows.join(' ')} endbfchar`;

  return `<< /Length ${map.length} >>\nstream\n${map}\nendstream`;
};

describe('fonts with their own character codes', () => {
  it('maps a word through the glyph names of an embedded font, in /Encoding or an object of its own', async () => {
    const encoding = '<< /Type /Encoding /Differences [1 /t /r 10 /a /c /e] >>';

    expect(await highlighted('<01020A0B0C>', 'Trace', latexFont(encoding))).toEqual(['01020A0B0C']);
    expect(await highlighted('<01020A0B0C>', 'trace', latexFont('6 0 R'), encoding)).toEqual(['01020A0B0C']);
  });

  it('reads the codes that /Differences leaves out with the base encoding', async () => {
    const differences = '/Differences [1 /x]';

    expect(await highlighted('(\\001caf\\351)', 'xcafé', latexFont(`<< /BaseEncoding /WinAnsiEncoding ${differences} >>`))).toEqual([
      '\\001caf\\351',
    ]);
    expect(await highlighted('(\\001caf\\216)', 'xcafé', latexFont(`<< /BaseEncoding /MacRomanEncoding ${differences} >>`))).toEqual([
      '\\001caf\\216',
    ]);
    // Without a base, a font that isn't embedded has StandardEncoding, where 0xAE is fi and 0x27 a curly quote.
    expect(await highlighted("(\\001\\256n')", 'xfin’', helvetica(`<< ${differences} >>`))).toEqual(["\\001\\256n'"]);
  });

  it('never assumes a base encoding that the file does not give', async () => {
    expect(await highlighted('(trace)', 'trace', latexFont('<< /Differences [116 /t] >>'))).toEqual([]);
    expect(await highlighted('(trace)', 't', latexFont('<< /Differences [116 /t] >>'))).toEqual(['t']);
    expect(await highlighted('(trace)', 'trace', latexFont('<< /BaseEncoding /OwnEncoding /Differences [116 /t] >>'))).toEqual([]);
    // Object 6 is null, so the encoding is missing rather than absent.
    expect(await highlighted('(trace)', 'trace', helvetica('6 0 R'))).toEqual([]);
  });

  it('matches joined letters with the letters people type, and highlights their whole code', async () => {
    const font = latexFont('<< /Differences [11 /ff /fi /fl /ffi /ffl 99 /c 101 /e 111 /o] >>');

    expect(await highlighted('(o\\016ce)', 'office', font)).toEqual(['o\\016ce']);
    expect(await highlighted('(o\\016ce)', 'of', font)).toEqual(['o\\016']);
    expect(await highlighted('(o\\016ce)', 'ice', font)).toEqual(['\\016ce']);
    expect(await highlighted('(\\013\\014\\015\\017)', 'fffiflffl', font)).toEqual(['\\013\\014\\015\\017']);
    expect(await highlighted('(o\\014)', 'oﬁ', font)).toEqual(['o\\014']);
  });

  it('matches a joined letter that /ToUnicode gives as one character', async () => {
    const font = latexFont('<< /Differences [1 /x] >>', '/ToUnicode 6 0 R');

    expect(await highlighted('<0102>', 'fin', font, toUnicode(['<01> <FB01>', '<02> <006E>']))).toEqual(['0102']);
  });

  it('leaves a word with an unknown or ambiguous code unmapped, and maps the words around it', async () => {
    for (const names of ['116 /g12', '116 /t 116 /T', '116 /t 116 /g12', '116 /g12 116 /t']) {
      const font = latexFont(`<< /BaseEncoding /WinAnsiEncoding /Differences [${names}] >>`);

      expect(await highlighted('(trace word)', 'trace', font)).toEqual([]);
      expect(await highlighted('(trace word)', 'word', font)).toEqual(['word']);
    }

    expect(await highlighted('(trace)', 'trace', helvetica('<< /Differences [116 /t 116 /t] >>'))).toEqual(['trace']);
  });

  it('maps nothing when /Differences cannot be read whole', async () => {
    for (const differences of ['[/t 1 /x]', '[1 /x (y) /z]', '[1.5 /x]', '[1 /x 9 0 R]', '/x']) {
      expect(await highlighted('(trace)', 'trace', helvetica(`<< /BaseEncoding /WinAnsiEncoding /Differences ${differences} >>`))).toEqual(
        []
      );
    }
  });

  it('skips the names of codes past one byte without reading them', async () => {
    const read = vi.spyOn(String.prototype, 'split');
    const names = '/unread'.repeat(5000);

    expect(
      await highlighted('(\\377b)', 'ab', helvetica(`<< /BaseEncoding /WinAnsiEncoding /Differences [-1 /x 255 /a ${names}] >>`))
    ).toEqual(['\\377b']);
    const unread = read.mock.contexts.filter((name) => {
      return String(name) === 'unread';
    });

    read.mockRestore();
    expect(unread).toHaveLength(0);
  });

  it('uses /ToUnicode first, also when it cannot be read', async () => {
    const font = latexFont('<< /BaseEncoding /WinAnsiEncoding /Differences [1 /a] >>', '/ToUnicode 6 0 R');

    expect(await highlighted('<01>', 'b', font, toUnicode(['<01> <0062>']))).toEqual(['01']);
    expect(await highlighted('<01>', 'a', font, toUnicode(['<01> <0062>']))).toEqual([]);
    expect(await highlighted('<01>', 'a', font, '<< /Length 7 >>\nstream\nusecmap\nendstream')).toEqual([]);
  });

  it('maps a TrueType font by its names unless it is symbolic', async () => {
    const font = (flags: number) => {
      return `<< /Type /Font /Subtype /TrueType /BaseFont /Own /Encoding << /BaseEncoding /WinAnsiEncoding /Differences [1 /a] >> /FontDescriptor << /Type /FontDescriptor /Flags ${flags} /FontFile2 7 0 R >> >>`;
    };

    expect(await highlighted('(\\001b)', 'ab', font(32))).toEqual(['\\001b']);
    expect(await highlighted('(\\001b)', 'ab', font(4))).toEqual([]);
  });

  it('never reads Symbol or ZapfDingbats codes as letters', async () => {
    for (const name of ['Symbol', 'ZapfDingbats', 'SymbolMT', 'ABCDEF+Symbol', 'ABCDEF+SymbolMT', 'SymbolMT,Bold']) {
      const font = `<< /Type /Font /Subtype /Type1 /BaseFont /${name} /Encoding << /BaseEncoding /WinAnsiEncoding /Differences [1 /x] >> >>`;

      expect(await highlighted('(abc)', 'abc', font)).toEqual([]);
    }
  });

  it('reads the second space and hyphen of an encoding as the ones people type', async () => {
    expect(await highlighted('(a\\240b\\255c)', 'a b-c', helvetica('/WinAnsiEncoding'))).toEqual(['a\\240b\\255c']);
    expect(await highlighted('(a\\312b)', 'a b', helvetica('/MacRomanEncoding'))).toEqual(['a\\312b']);
  });

  it('lists a joined letter once when the search matches it twice', async () => {
    const font = latexFont('<< /Differences [1 /ff] >>');

    expect(await highlighted('<0101>', 'f', font)).toEqual(['01', '01']);
  });

  it('highlights both codes of a character that /ToUnicode splits over two', async () => {
    const font = latexFont('/WinAnsiEncoding', '/ToUnicode 6 0 R');

    expect(await highlighted('<0102>', '😀', font, toUnicode(['<01> <D83D>', '<02> <DE00>']))).toEqual(['0102']);
  });

  it('folds the case of a character that takes two code units', async () => {
    const font = latexFont('<< /Differences [1 /u10C80] >>');

    expect(await highlighted('<01>', '\u{10c80}', font)).toEqual(['01']);
    expect(await highlighted('<01>', '\u{10cc0}', font)).toEqual(['01']);
  });
});

describe('glyph names', () => {
  it('follows the rules of the Adobe glyph list', () => {
    const names = {
      'A.sc': 'A',
      Gbreve: 'Ğ',
      'f_f_i.alt': 'ffi',
      f_i: 'fi',
      quoteright: '’',
      u1F600: '😀',
      uni0041: 'A',
      uni00410042: 'AB',
    };

    for (const [name, text] of Object.entries(names)) {
      expect(glyphText(name), name).toBe(text);
    }
  });

  it('knows no text for names that only number a glyph or break the rules', () => {
    const names = [
      '.notdef',
      '',
      'g12',
      'c45',
      'a65',
      'f_g12',
      'uni004',
      'uni00e9',
      'uniD83D',
      'u110000',
      'u41',
      'constructor',
      `uni${'0041'.repeat(200_000)}`,
    ];

    for (const name of names) {
      expect(glyphText(name), name).toBe('\ufffd');
    }
  });
});
