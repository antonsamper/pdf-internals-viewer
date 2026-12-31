import { describe, expect, it } from 'vitest';

import { ENCRYPT_TRAILER, encryptBody } from '../scripts/fixtures/encrypt-fixture.mjs';
import { classicPdf } from '../scripts/fixtures/pdf-fixtures.mjs';
import { damagedKeywordWarning } from '../src/lib/pdf/damaged-keyword';
import { PdfInspector } from '../src/lib/pdf/inspector';
import { documentIssues } from '../src/lib/pdf/issues';

const DATA = 'BT /F1 24 Tf 72 700 Td (Hello) Tj ET';
const TITLE = 'Start of data not marked properly';
const STREXM =
  'Damaged stream keyword: the word after the dictionary is "strexm" instead of "stream", so the inspector doesn\'t read the data that follows.';
const UNREADABLE =
  'Damaged stream keyword: the word after the dictionary should be "stream" but is damaged, so the inspector doesn\'t read the data that follows.';
const BY_LENGTH =
  'Damaged stream keyword: the word after the dictionary isn\'t "stream", although data as long as /Length says follows, so the inspector doesn\'t read that data.';

const latin1 = (text: string) => {
  return Buffer.from(text, 'latin1');
};

/** What follows the dictionary, with `endstream` where a /Length of the data puts it. */
const after = (keyword: string, end = 'endstream') => {
  return `${keyword}\n${DATA}\n${end}\nendobj\n`;
};

const warningFor = (text: string, length: number | undefined) => {
  return damagedKeywordWarning(latin1(text), { dictionaryEnd: 0, token: text.search(/[^\0\t\n\f\r ]|$/) }, length);
};

/** A keyword with each byte replaced by every other one. */
const oneByteChanges = (keyword: string) => {
  return [...keyword].flatMap((character, at) => {
    return Array.from({ length: 256 }, (_, code) => {
      return String.fromCharCode(code);
    })
      .filter((other) => {
        return other !== character;
      })
      .map((other) => {
        return keyword.slice(0, at) + other + keyword.slice(at + 1);
      });
  });
};

const objects = (body: Buffer | string, dictionary = ''): [number, Buffer | string][] => {
  return [
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R ${dictionary} >>`],
    [4, body],
    [5, String(DATA.length)],
  ];
};

const contents = (keyword: string, entries = `/Length ${DATA.length}`) => {
  return latin1(`<< ${entries} >>\n${keyword}${DATA}\nendstream`);
};

const open = async (body: Buffer | string, options = {}) => {
  const document = await new PdfInspector().open(classicPdf(objects(body), options).bytes);

  return {
    document,
    found: documentIssues(document)
      .filter(({ title }) => {
        return title === TITLE;
      })
      .map(({ evidence, objectId }) => {
        return [objectId, evidence];
      }),
  };
};

describe('damagedKeywordWarning', () => {
  it('finds a keyword with any one byte changed', () => {
    for (const keyword of oneByteChanges('stream')) {
      expect(warningFor(after(keyword), DATA.length), JSON.stringify(keyword)).toBeDefined();

      // Whitespace cuts the word short, and a delimiter can start a key or value, so only /Length can tell.
      if (!/[\0\t\n\f\r ]|^[()<>[\]{}/%]/.test(keyword)) {
        expect(warningFor(after(keyword), undefined), JSON.stringify(keyword)).toBeDefined();
      }
    }
  });

  it.each([
    ['strexm', STREXM],
    ['Stream', STREXM.replace('strexm', 'Stream')],
    ['steam', STREXM.replace('strexm', 'steam')],
    ['streamBT', STREXM.replace('strexm', 'streamBT')],
    ['str\xFFam', UNREADABLE],
    ['str\xA0am', UNREADABLE],
    ['s\x0Beam', UNREADABLE],
    [`stream${'x'.repeat(20)}`, UNREADABLE],
  ])('names the word in %j, without needing /Length or endstream', (keyword, warning) => {
    expect(warningFor(after(keyword, 'endstrxxx'), undefined)).toBe(warning);
  });

  it.each(['str', 'str???', 'STR\xFF\xFF\xFF'])('finds %j, a keyword with only its first three letters left', (keyword) => {
    expect(warningFor(after(keyword), undefined)).toBeDefined();
  });

  it.each(['', 'zzzzzz', '(qq', 'x stream', '>>\nstream', '>stream'])(
    'finds data after %j when endstream is where /Length puts it',
    (keyword) => {
      expect(warningFor(after(keyword), DATA.length)).toBe(BY_LENGTH);
      expect(warningFor(after(keyword), DATA.length + 100)).toBeUndefined();
      expect(warningFor(after(keyword), undefined)).toBeUndefined();
    }
  );

  it.each([-1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER])('finds nothing by a /Length of %d', (length) => {
    expect(warningFor(after('zzzzzz'), length)).toBeUndefined();
  });

  it.each(['%!PS-AdobeFont-1.0: Name', '%!PS a >> b', `%${'c'.repeat(300)}`])(
    'finds data that starts with %j, which the parser can skip as a comment',
    (start) => {
      const text = `\n${start}\n${DATA}\nendstream\nendobj\n`;
      const length = start.length + 1 + DATA.length;
      const place = { dictionaryEnd: 0, token: text.indexOf(DATA) };

      expect(damagedKeywordWarning(latin1(text), place, length)).toBe(BY_LENGTH);
      expect(damagedKeywordWarning(latin1(text), place, length - 60)).toBeUndefined();
    }
  );

  it('says nothing about a missing endobj when a comment comes before the next object', () => {
    const text = '\n% next object\n5 0 obj\n<< /Length 5 >>\nstream\nabcde\nendstream\nendobj\n';

    for (let length = 0; length < 100; length++) {
      expect(damagedKeywordWarning(latin1(text), { dictionaryEnd: 0, token: text.indexOf('5 0 obj') }, length)).toBeUndefined();
    }
  });

  it('finds data shorter than the text it reads, with another object after it', () => {
    expect(warningFor('hello\nendstream\nendobj\n5 0 obj\n<< >>\nendobj\n', 5)).toBe(BY_LENGTH);
  });

  it('finds data that holds an object header', () => {
    const data = '1 0 obj\n<< /Type /Catalog >>\nendobj';

    expect(warningFor(`zzzzzz\n${data}\nendstream\n`, data.length)).toBe(BY_LENGTH);
  });

  it('says nothing about a damaged endobj, whatever /Length is', () => {
    for (const keyword of oneByteChanges('endobj')) {
      const text = `${keyword}\n5 0 obj\n<< /Length 5 >>\nstream\nabcde\nendstream\nendobj\n`;

      for (let length = 0; length < 80; length += 8) {
        expect(warningFor(text, length), JSON.stringify([keyword, length])).toBeUndefined();
      }
    }
  });

  it.each([
    'xref\n0 5\n',
    'trailer\n<< /Size 5 >>\n',
    'startxref\n1234\n%%EOF\n',
    '',
    '/DW 1000\n>>\nendobj\n',
    '>>\nendobj\n',
    '5 0 obj\n<< /Length 3 >>\nstream\nabc\nendstream\nendobj\n',
    'endobx\n5 0 obj\n<< /Length 3 >>\nstream\nabc\nendstream\nendobj\n',
    'endobj5 0 obj\n<< /Length 3 >>\nstream\nabc\nendstream\nendobj\n',
    `endobx${' '.repeat(70)}\n5 0 obj\n<< /Length 3 >>\nstream\nabc\nendstream\nendobj\n`,
    `${' '.repeat(45)}5 0 obj\n<< /Length 3 >>\nstream\nabc\nendstream\nendobj\n`,
    'endstream\nendobj\n',
    'structure\nendobj\n',
    '/StemV 80\n>>\nendobj\n',
    '/A 1 >>\nendobj\n5 0 obj\n<< /Length 5 >>\nstream\nabcde\nendstream\nendobj\n',
    '(Street)\n>>\nendobj\n',
  ])('says nothing about a dictionary followed by %j', (text) => {
    for (let length = 0; length < 160; length++) {
      expect(warningFor(text, length)).toBeUndefined();
    }

    expect(warningFor(text, undefined)).toBeUndefined();
  });
});

describe('damaged stream keywords in a file', () => {
  it.each([
    ['content stream', ''],
    ['image', '/Type /XObject /Subtype /Image /Width 1 /Height 1'],
    ['font file', '/Length1 10'],
  ])('lists a damaged %s in Issues and marks its record', async (_, entries) => {
    const { document, found } = await open(contents('strexm\n', `/Length ${DATA.length} ${entries}`));

    expect(document.recovered).toBe(false);
    expect(found).toEqual([['4 0', STREXM]]);
    expect(
      document.objects
        .filter(({ damagedKeyword }) => {
          return damagedKeyword;
        })
        .map(({ id }) => {
          return id;
        })
    ).toEqual(['4 0']);
  });

  it('lists it in a file whose cross-references are rebuilt', async () => {
    const { document, found } = await open(contents('strexm\n'), { startXref: 5 });

    expect(document.recovered).toBe(true);
    expect(found).toEqual([['4 0', STREXM]]);
  });

  it.each(['header', 'file'])('lists it when bytes come before the header and offsets count from the %s', async (countFrom) => {
    const options = { before: 'junk before the header\n', countFrom };

    expect((await open(contents('strexm\n'), options)).found).toEqual([['4 0', STREXM]]);
    expect((await open(contents(''), options)).found).toEqual([['4 0', BY_LENGTH]]);
    expect((await open(contents('stream\n'), options)).found).toEqual([]);
  });

  it('lists it in an encrypted file', async () => {
    const body = encryptBody(4, 0, contents('stream\n').toString('latin1')).replace('\nstream\n', '\nstrexm\n');
    const { document, found } = await open(latin1(body), { trailer: ENCRYPT_TRAILER });

    expect(document).toMatchObject({ encrypted: true, locked: false });
    expect(found).toEqual([['4 0', STREXM]]);
  });

  it('measures /Length from the end of the dictionary, not of one inside it or a comment', async () => {
    const start = '%!PS << >>\n';
    // The string is longer than the 24 bytes `endstream` can be away from the place /Length gives.
    const entries = `/A << /B 1 >> /C (${'c'.repeat(100)}) /Length ${start.length + DATA.length}`;
    const { found } = await open(latin1(`<< ${entries} >>\n${start}${DATA}\nendstream`));

    expect(found).toEqual([['4 0', BY_LENGTH]]);
  });

  it('finds an embedded PDF by /Length, although its first object looks like the next one', async () => {
    const data = '%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n';
    const { document, found } = await open(`<< /Type /EmbeddedFile /Length ${data.length} >>\n${data}\nendstream`);

    expect(document.recovered).toBe(false);
    expect(found).toEqual([['4 0', BY_LENGTH]]);
  });

  it('follows a reference in /Length', async () => {
    expect((await open(contents('', '/Length 5 0 R'))).found).toEqual([['4 0', BY_LENGTH]]);
    expect((await open(contents('', '/Length 9 0 R'))).found).toEqual([]);
  });

  it('lists it once when other object numbers lead to the same object', async () => {
    const { found } = await open(contents('strexm\n'), {
      sameOffset: new Map([
        [6, 4],
        [7, 4],
      ]),
    });

    expect(found).toEqual([['4 0', STREXM]]);
  });

  it.each([
    ['a whole stream', contents('stream\n')],
    ['a dictionary with /Length and no data', '<< /Length 36 >>'],
    ['a comment before the keyword', contents('% strexm\nstream\n')],
  ])('lists nothing for %s', async (_, body) => {
    expect((await open(body)).found).toEqual([]);
  });

  it('lists nothing for a dictionary that has only lost its endobj', async () => {
    const { bytes, offsets } = classicPdf(objects(`<< /Length ${DATA.length} >>`));
    const file = Buffer.from(bytes);

    file.fill(' ', file.indexOf('endobj', offsets.get(4)), file.indexOf('endobj', offsets.get(4)) + 6);
    const document = await new PdfInspector().open(new Uint8Array(file));

    expect(document.recovered).toBe(false);
    expect(
      document.objects.some(({ damagedKeyword }) => {
        return damagedKeyword;
      })
    ).toBe(false);
  });
});
