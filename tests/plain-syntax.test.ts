import { inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';

import { MAX_PLAIN_FILE_STEPS, MAX_PLAIN_KEYS } from '../src/lib/pdf/limits';
import { checkPlainFile, checkPlainPart, syntaxBudget } from '../src/lib/pdf/plain-syntax';

const bytesOf = (text: string) => {
  return new Uint8Array(Buffer.from(text, 'latin1'));
};

/** Reads each stream's data as it is in the file, without a filter. */
const check = (text: string, budget = syntaxBudget(MAX_PLAIN_FILE_STEPS)) => {
  return checkPlainFile(
    bytesOf(text),
    (_objectNumber, offset) => {
      const from = text.indexOf('stream\n', offset) + 'stream\n'.length;

      return bytesOf(text.slice(from, text.indexOf('\nendstream', from)));
    },
    budget
  );
};

const END = 'startxref\n0\n%%EOF\n';
const fileOf = (parts: string) => {
  return `%PDF-1.7\n%\xe2\xe3\xcf\xd3\n${parts}${END}`;
};

const stream = (keys: string, data: string, length: number | string = data.length) => {
  return `5 0 obj\n<< ${keys} /Length ${length} >>\nstream\n${data}\nendstream\nendobj\n`;
};

const PACKED = '/Type /ObjStm /N 2 /First 8';
const ROWS = '/Type /XRef /Size 2 /W [1 2 1]';
const WIDE_ROW = '1\0\x0023451';

describe('checkPlainFile', () => {
  it.each([
    ['objects', '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj 42 endobj\n'],
    ['values of every type', '1 0 obj [ 1 -2 +3.5 .5 4. true false null /A#20B (a (b) \\) c) <4 1> << /K [ 1 2 3 0 R ] >> ] endobj\n'],
    ['an empty object', '1 0 obj\nendobj\n'],
    ['an xref table', 'xref\n0 2\n0000000000 65535 f \n0000000015 00000 n\r\n4 0\ntrailer\n<< /Size 2 /Root 1 0 R >>\n'],
    ['several trailers', `trailer\n<< /Root 1 0 R >>\n${END}trailer <</Root 5>>\n`],
    ['a comment between objects', '1 0 obj 1 endobj\n% 2 0 obj << (\n'],
    ['a comment between the entries of a trailer', 'trailer\n<< /ID [ <41> ]\n% ReportLab (opensource)\n\n/Size 11 >>\n'],
    ['comments at the start and the end of a trailer', 'trailer\n<<% one\n/Size 11% two\n  %\n>>\n'],
    ['a trailer comment with syntax in it', 'trailer\n<< /Size 2 % >> trailer << /Size [ ( \x80\n/Root 1 0 R % startxref 5\n>>\n'],
    ['a trailer comment that ends in a carriage return', 'trailer\n<< /Size 2 % >>\r/Root 1 0 R >>\n'],
    ['unsigned integers', 'trailer\n<< /P 2147483648 /X [ 4294967295 << /P 4294967292 >> 4294967292 ] >>\n'],
    ['a stream', stream('/Filter /DCTDecode', 'any ) data >>')],
    ['an object stream', stream(PACKED, '7 0 8 3 42 << /A 7 0 R >>')],
    ['a cross-reference stream', stream(ROWS, '12341234')],
    ['a cross-reference stream with a wide field that starts with zeros', stream('/Type /XRef /Size 2 /W [1 6 1]', WIDE_ROW.repeat(2))],
    ['a cross-reference stream PDFium cannot load', stream('/Type /XRef /Size 2 /W [1 2]', '12341234')],
  ])('accepts %s', (_, parts) => {
    expect(check(fileOf(parts))).toBe('plain');
  });

  it.each([
    ['a dictionary that ends in one bracket', 'trailer\n<< /Root 1 0 R >\n'],
    ['a dictionary that never ends', 'trailer\n<< /Root 1 0 R\n'],
    ['a dictionary with a repeated key', 'trailer\n<< /Root 1 0 R /Root 2 0 R >>\n'],
    ['a dictionary with an escaped key', 'trailer\n<< /R#6fot 1 0 R >>\n'],
    ['a dictionary with a key that is no name', 'trailer\n<< /Root 1 0 R 5 >>\n'],
    ['a bad hex string', 'trailer\n<< /X <41 >>\n'],
    ['a string that never ends', '1 0 obj (a ( b) endobj\n'],
    ['an unknown keyword', 'trailer\n<< /X nul >>\n'],
    ['a reference without spaces', 'trailer\n<< /Root 9R >>\n'],
    ['a number with a sign inside', 'trailer\n<< /X 1-30 >>\n'],
    ['an integer of more than 32 bits', 'trailer\n<< /Size 9999999999 >>\n'],
    ['a negative integer of more than 32 bits', 'trailer\n<< /X -9999999999 >>\n'],
    ['a reference to object 0', 'trailer\n<< /Root 0 0 R >>\n'],
    ['a reference to an object number above the highest', 'trailer\n<< /Root 4294967295 0 R >>\n'],
    ['a reference with a generation above the highest', 'trailer\n<< /Root 1 65536 R >>\n'],
    ['a comment inside an object', '1 0 obj % note\n42 endobj\n'],
    ['a comment in the dictionary of an object', '1 0 obj << /A 1 % note\n/B 2 >> endobj\n'],
    ['a comment before the dictionary of a trailer', 'trailer % note\n<< /Root 1 0 R >>\n'],
    ['a comment between a key and its value', 'trailer\n<< /Root % note\n1 0 R >>\n'],
    ['a comment in a reference', 'trailer\n<< /Root 1 % note\n0 R >>\n'],
    ['a comment in an array of a trailer', 'trailer\n<< /X [ 1 % note\n2 ] >>\n'],
    ['a comment in a dictionary of a trailer', 'trailer\n<< /X << /A 1 % note\n/B 2 >> >>\n'],
    ['a comment in a hex string, which PDFium reads digits from', 'trailer\n<< /X <41 % 42\n43> >>\n'],
    ['a trailer comment that hides the end of the dictionary', 'trailer\n<< /Root 1 0 R % >>\n'],
    ['a trailer comment that ends in a form feed', 'trailer\n<< /Root 1 0 R % note\f>>\n'],
    ['a repeated key after a comment', 'trailer\n<< /Root 1 0 R % note\n/Root 2 0 R >>\n'],
    ['an unrelated integer of more than 32 bits', 'trailer\n<< /P 4294967296 >>\n'],
    ['an unsigned integer outside a dictionary', '1 0 obj 4294967292 endobj\n'],
    ['an unsigned /Size', 'trailer\n<< /Size 4294967292 >>\n'],
    ['an unsigned /Prev', 'trailer\n<< /Prev 2147483648 >>\n'],
    ['an unsigned /Count', '1 0 obj << /P 1 /Count 4294967295 >> endobj\n'],
    ['an unsigned /Length in a dictionary of another key', 'trailer\n<< /X << /Length 4294967295 >> >>\n'],
    ['an unsigned encryption revision', 'trailer\n<< /X << /R 4294967295 >> >>\n'],
    ['an unsigned encryption version', 'trailer\n<< /X << /V 4294967295 >> >>\n'],
    ['an unsigned item of /W', 'trailer\n<< /W [ 1 4294967295 ] >>\n'],
    ['an unsigned object number', 'trailer\n<< /X 4294967292 0 R >>\n'],
    ['an unsigned number with a decimal point', 'trailer\n<< /X 4294967292.0 >>\n'],
    ['a sign in an object header', '+1 0 obj 42 endobj\n'],
    ['a stray parenthesis in an object header', '1 0 ) obj 42 endobj\n'],
    ['a stray brace in an object header', '1 { 0 obj 42 endobj\n'],
    ['a high byte in an object header', '1\x800 obj 42 endobj\n'],
    ['an object without endobj', '1 0 obj 42\n2 0 obj 42 endobj\n'],
    ['an object with two values', '1 0 obj 42 43 endobj\n'],
    ['a trailer inside an object', '1 0 obj trailer << /Root 1 0 R >> endobj\n'],
    ['a trailer keyword twice', 'trailer trailer << /Root 1 0 R >>\n'],
    ['text between objects', '1 0 obj 42 endobj\nfoo\n'],
    ['an xref row that is too short', 'xref\n0 1\n000000000 65535 f \ntrailer\n<< >>\n'],
    ['fewer xref rows than announced', 'xref\n0 2\n0000000000 65535 f \ntrailer\n<< >>\n'],
    ['a startxref without %%EOF', 'startxref\n0\n'],
    ['an object on the same line as %%EOF', 'startxref\n0\n%%EOF1 0 obj 42 endobj\n'],
    ['a stream with a length that is too short', stream('', 'data', 2)],
    ['a stream with a length that is too long', stream('', 'data', 40)],
    ['a stream with a referenced length', stream('', 'data', '6 0 R')],
    ['a stream without a length', '5 0 obj\n<< >>\nstream\ndata\nendstream\nendobj\n'],
    ['a stream whose data holds endstream', stream('', 'a endstream b')],
    ['a stream whose data holds endobj', stream('', 'a endobj b')],
    ['a stream without endobj', '5 0 obj\n<< /Length 4 >>\nstream\ndata\nendstream\n'],
    ['an object stream with a predictor', stream(`${PACKED} /DecodeParms << >>`, '7 0 8 3 42 43')],
    ['an object stream with an unusual number', stream(PACKED, '7 0 8 3 42 1+  0 R')],
    ['an object stream with fewer objects than it announces', stream(PACKED, '7 0 42')],
    ['an object stream that lists a number twice', stream(PACKED, '7 0 7 3 42 43')],
    ['an object stream with data after its last object', stream(PACKED, '7 0 8 3 42 43 44')],
    ['an object stream without a /Type', stream('/N 2 /First 8', '7 0 8 3 42 43')],
    ['a cross-reference stream with less data than it announces', stream(ROWS, '1234')],
    ['a cross-reference stream whose /Prev is a reference', stream(`${ROWS} /Prev 9 0 R`, '12341234')],
    ['a cross-reference stream whose /XRefStm is a reference', stream(`${ROWS} /XRefStm 9 0 R`, '12341234')],
    ['a stream with a referenced /Index and no /W', stream('/Index 9 0 R', 'data')],
    ['a stream with a referenced /Type', stream('/Type 9 0 R', 'data')],
    ['a trailer whose /XRefStm is a reference', 'trailer\n<< /XRefStm 9 0 R >>\n'],
    [
      'a predictor with a referenced /EarlyChange',
      stream(`${ROWS} /DecodeParms << /Predictor 12 /Columns 4 /EarlyChange 9 0 R >>`, '12341234'),
    ],
    ['a cross-reference stream with a wide field', stream('/Type /XRef /Size 1 /W [1 5 1]', '1234567')],
    ['a cross-reference stream with a wide field in its last row', stream('/Type /XRef /Size 2 /W [1 6 1]', `${WIDE_ROW}1\0\x0123451`)],
    ['a cross-reference stream with a very long /W', stream(`/Type /XRef /Size 1 /W [${'1 '.repeat(150_000)}]`, '1')],
    ['a cross-reference stream with half a range', stream(`${ROWS} /Index [0 2 5]`, '12341234')],
    ['a cross-reference stream without a /Type', stream('/Size 2 /W [1 2 1]', '12341234')],
    ['encryption', 'trailer\n<< /Encrypt 5 0 R >>\n'],
  ])('turns down %s', (_, parts) => {
    expect(check(fileOf(parts))).toBe('unusual');
  });

  it.each([
    ['has no header at its start', `\n${fileOf('')}`],
    ['has no startxref', '%PDF-1.7\n1 0 obj 42 endobj\n'],
    ['has a later startxref in a comment', `${fileOf('')}% startxref\n`],
    ['has its last startxref too far from the end', `${fileOf('')}${' '.repeat(5000)}`],
  ])('turns down a file that %s', (_, text) => {
    expect(check(text)).toBe('unusual');
  });

  it('turns down a file with an object stream the inspector cannot read', () => {
    const text = fileOf(stream(PACKED, '7 0 8 3 42 43'));

    expect(check(text)).toBe('plain');
    expect(
      checkPlainFile(bytesOf(text), () => {
        return undefined;
      })
    ).toBe('unusual');
  });
});

describe('checkPlainPart', () => {
  it('checks only the trailer or the object at the offset', () => {
    const text = 'junk ( trailer\n<< /Root 1 0 R /Encrypt 5 0 R >>\n5 0 obj 42 endobj ) trailer << /Root 1 0 R >';

    expect(checkPlainPart(bytesOf(text), text.indexOf('trailer'))).toBe('plain');
    expect(checkPlainPart(bytesOf(text), text.indexOf('5 0 obj'))).toBe('plain');
    expect(checkPlainPart(bytesOf(text), text.lastIndexOf('trailer'))).toBe('unusual');
  });
});

describe('the cost of a check', () => {
  const NESTED = `${'['.repeat(25)}${']'.repeat(25)} `;

  /** Checks a file with far more steps than it needs, and gives those it took. */
  const costOf = (text: string) => {
    const budget = syntaxBudget(Number.MAX_SAFE_INTEGER);

    expect(check(text, budget)).toBe('plain');

    return { heldKeys: budget.heldKeys, steps: Number.MAX_SAFE_INTEGER - budget.steps };
  };

  const keysOf = (count: number) => {
    return Array.from({ length: count }, (_, index) => {
      return `/K${index} 1`;
    }).join(' ');
  };

  it.each([
    ['nested arrays', `1 0 obj [ ${NESTED.repeat(4000)}] endobj\n`],
    ['integers', `1 0 obj [ ${'1 '.repeat(100_000)}] endobj\n`],
    ['references', `1 0 obj [ ${'9 0 R '.repeat(30_000)}] endobj\n`],
    ['empty dictionaries', `1 0 obj [ ${'<<>>'.repeat(50_000)}] endobj\n`],
    ['small dictionaries', `1 0 obj [ ${'<</A 1/B 2>>'.repeat(20_000)}] endobj\n`],
    ['names', `1 0 obj [ ${'/A '.repeat(60_000)}] endobj\n`],
    ['strings', `1 0 obj [ ${'(text)'.repeat(30_000)}] endobj\n`],
    ['spaces between two integers', `1 0 obj [ 1${' '.repeat(200_000)}1 ] endobj\n`],
    ['short comments', '%x\n'.repeat(60_000)],
    ['short comments in a trailer', `trailer\n<< ${'%x\n'.repeat(60_000)} >>\n`],
    ['unsigned integers', `1 0 obj << /X [ ${'4294967292 '.repeat(20_000)}] >> endobj\n`],
    ['objects', '1 0 obj 42 endobj\n'.repeat(12_000)],
    ['an xref table', `xref\n0 9000\n${'0000000015 00000 n \n'.repeat(9000)}trailer\n<< /Root 1 0 R >>\n`],
    ['stream data that looks like its end', stream('', 'endstrea '.repeat(20_000))],
  ])('is at most a few steps for each byte of %s, however many there are', (_, parts) => {
    const text = fileOf(parts);
    const { heldKeys, steps } = costOf(text);

    expect(steps).toBeLessThan(text.length * 4);
    expect(heldKeys).toBeLessThanOrEqual(2);
  });

  it('is one step more than a budget that turns the file down', () => {
    const text = fileOf(`1 0 obj [ ${NESTED.repeat(20)}] endobj\n`);
    const { steps } = costOf(text);

    expect(check(text, syntaxBudget(steps))).toBe('plain');
    expect(check(text, syntaxBudget(steps - 1))).toBe('unchecked');
  });

  it('stays within the budget when the file needs more', () => {
    const budget = syntaxBudget(1000);

    expect(check(fileOf(`1 0 obj [ ${NESTED.repeat(100_000)}] endobj\n`), budget)).toBe('unchecked');
    expect(budget.steps).toBeGreaterThanOrEqual(-1);
  });

  it('stops at the most keys it holds, in one dictionary or in several around each other', () => {
    const nested = `<< ${keysOf(MAX_PLAIN_KEYS / 2)} /X << ${keysOf(MAX_PLAIN_KEYS / 2)} >> >>`;

    expect(costOf(fileOf(`1 0 obj << ${keysOf(MAX_PLAIN_KEYS)} >> endobj\n`)).heldKeys).toBe(MAX_PLAIN_KEYS);
    expect(check(fileOf(`1 0 obj << ${keysOf(MAX_PLAIN_KEYS + 1)} >> endobj\n`))).toBe('unchecked');
    expect(check(fileOf(`1 0 obj ${nested} endobj\n`))).toBe('unchecked');
  });

  it('counts the bytes compared to find a repeated key among many', () => {
    const long = `1 0 obj << ${keysOf(5000).replaceAll('/K', `/${'x'.repeat(180)}`)} >> endobj\n`;
    const { steps } = costOf(fileOf(long));

    expect(steps).toBeGreaterThan(long.length * 2);
    expect(check(fileOf(`1 0 obj << ${keysOf(100)} /K42 1 >> endobj\n`))).toBe('unusual');
  });

  describe('of decoding streams', () => {
    const decodedBy = (text: string, steps: number, data = '12341234') => {
      const decoded: number[] = [];
      const finding = checkPlainFile(
        bytesOf(text),
        (_, offset) => {
          decoded.push(offset);

          return bytesOf(data);
        },
        syntaxBudget(steps)
      );

      return { decoded: decoded.length, finding };
    };

    it('counts each stream', () => {
      const { decoded, finding } = decodedBy(fileOf(stream(ROWS, '12341234').repeat(500)), 100_000);

      expect(finding).toBe('unchecked');
      expect(decoded).toBeGreaterThan(0);
      expect(decoded).toBeLessThanOrEqual(50);
    });

    it('counts the decoded data', () => {
      const text = fileOf(stream('/Type /XRef /Size 10000 /W [1 4 2] /Filter /FlateDecode', 'short').repeat(500));

      expect(decodedBy(text, 1_000_000, '1234567'.repeat(10_000))).toEqual({ decoded: 14, finding: 'unchecked' });
    });

    // Deflated data can be made of empty blocks only, which take work to read and inflate to nothing.
    describe('that inflate to nothing', () => {
      const emptyBlocks = (count: number) => {
        return `\x78\x9c${'\0\0\0\xff\xff'.repeat(count)}\x01\0\0\xff\xff\0\0\0\x01`;
      };

      const checkBlocks = (keys: string, count: number, steps = MAX_PLAIN_FILE_STEPS) => {
        const data = emptyBlocks(count);
        const budget = syntaxBudget(steps);
        let decoded = 0;
        const finding = checkPlainFile(
          bytesOf(fileOf(stream(`${keys} /Filter /FlateDecode`, data))),
          () => {
            decoded++;

            return new Uint8Array(inflateSync(bytesOf(data)));
          },
          budget
        );

        return { decoded, finding, steps: steps - budget.steps };
      };

      const EMPTY_ROWS = '/Type /XRef /Size 0 /W [1 4 2]';

      it('counts their data in the file', () => {
        const few = checkBlocks(EMPTY_ROWS, 1000);
        const many = checkBlocks(EMPTY_ROWS, 101_000);

        expect(few).toMatchObject({ decoded: 1, finding: 'plain' });
        expect(many).toMatchObject({ decoded: 1, finding: 'plain' });
        expect(many.steps - few.steps).toBeGreaterThanOrEqual(8 * 500_000);
      });

      it.each([
        ['cross-reference stream', EMPTY_ROWS],
        ['object stream', '/Type /ObjStm /N 1 /First 4'],
      ])('decodes no %s with too much of it', (_, keys) => {
        expect(checkBlocks(keys, 250_000)).toMatchObject({ decoded: 0, finding: 'unchecked' });
      });
    });

    it('lets no stream inflate to more than the steps left', () => {
      const limits: number[] = [];
      const limitFor = (keys: string) => {
        const budget = syntaxBudget(1_000_000);
        const finding = checkPlainFile(
          bytesOf(fileOf(stream(`${ROWS} /Filter /FlateDecode ${keys}`, 'data'))),
          (_objectNumber, _offset, maxBytes) => {
            limits.push(maxBytes);

            return 'limit';
          },
          budget
        );

        return { finding, left: budget.steps };
      };

      const plain = limitFor('');
      const predicted = limitFor('/DecodeParms << /Predictor 12 /Columns 4 >>');

      expect(plain.finding).toBe('unchecked');
      expect(predicted.finding).toBe('unchecked');
      // Each row of four bytes costs ten steps more.
      expect(limits).toEqual([plain.left, Math.floor(predicted.left / 3.5)]);
    });

    it('counts the rows of a predictor', () => {
      const text = (keys: string) => {
        return fileOf(stream(`/Type /XRef /Size 10000 /W [0 1 0] /Filter /FlateDecode ${keys}`, 'data'));
      };

      const rows = '1'.repeat(10_000);
      const predictor = '/DecodeParms << /Predictor 12 /Columns 1 >>';

      expect(decodedBy(text(''), 50_000, rows)).toEqual({ decoded: 1, finding: 'plain' });
      expect(decodedBy(text(predictor), 50_000, rows)).toEqual({ decoded: 1, finding: 'unchecked' });
      expect(decodedBy(text(predictor), 150_000, rows)).toEqual({ decoded: 1, finding: 'plain' });
    });

    it('leaves out a stream with a very long dictionary', () => {
      const text = fileOf(stream(`${ROWS} /X [ ${'1 '.repeat(40_000)}]`, '12341234'));

      expect(decodedBy(text, MAX_PLAIN_FILE_STEPS)).toEqual({ decoded: 0, finding: 'unchecked' });
    });

    // Each of these can take much work to decode and leave little data.
    it.each([
      ['a chain of filters', '/Filter [ /FlateDecode /ASCIIHexDecode ]'],
      ['another filter', '/Filter /LZWDecode'],
      ['a predictor with rows of another length', '/Filter /FlateDecode /DecodeParms << /Predictor 12 /Columns 99999999 >>'],
      ['a predictor without a row length', '/Filter /FlateDecode /DecodeParms << /Predictor 12 >>'],
      ['a TIFF predictor', '/Filter /FlateDecode /DecodeParms << /Predictor 2 /Columns 4 >>'],
      ['a predictor with several colours', '/Filter /FlateDecode /DecodeParms << /Predictor 12 /Columns 4 /Colors 3 >>'],
      ['a predictor with wide samples', '/Filter /FlateDecode /DecodeParms << /Predictor 12 /Columns 4 /BitsPerComponent 16 >>'],
    ])('decodes no cross-reference stream with %s', (_, keys) => {
      expect(decodedBy(fileOf(stream(`${ROWS} ${keys}`, 'data')), MAX_PLAIN_FILE_STEPS)).toEqual({ decoded: 0, finding: 'unusual' });
    });

    it('decodes no cross-reference stream with a predictor for empty rows', () => {
      const keys = '/Type /XRef /Size 0 /W [0 0 0] /Filter /FlateDecode /DecodeParms << /Predictor 12 /Columns 0 >>';

      expect(decodedBy(fileOf(stream(keys, 'data')), MAX_PLAIN_FILE_STEPS)).toEqual({ decoded: 0, finding: 'unusual' });
    });

    it('decodes a cross-reference stream with the usual predictor', () => {
      const keys = '/Filter /FlateDecode /DecodeParms << /Predictor 12 /Columns 4 /Colors 1 /BitsPerComponent 8 /EarlyChange 1 >>';

      expect(decodedBy(fileOf(stream(`${ROWS} ${keys}`, 'data')), MAX_PLAIN_FILE_STEPS)).toEqual({ decoded: 1, finding: 'plain' });
    });
  });

  it('counts the data of streams checked one by one, as they can share it', () => {
    const head = '1 0 obj << /Length 0 >> stream\n';
    const file = bytesOf(`${head.repeat(100)}${'x'.repeat(100_000)}\nendstream endobj\n`);
    const spentOn = (countsStreamData: boolean) => {
      const budget = syntaxBudget(Number.MAX_SAFE_INTEGER, countsStreamData);

      for (let index = 0; index < 100; index++) {
        checkPlainPart(file, index * head.length, budget);
      }

      return Number.MAX_SAFE_INTEGER - budget.steps;
    };

    expect(spentOn(false)).toBeLessThan(100_000);
    expect(spentOn(true)).toBeGreaterThan(10_000_000);
  });

  it('takes more for data the search for its end keeps stopping in, only when it counts the data', () => {
    const spentOn = (byte: string, countsStreamData: boolean) => {
      const budget = syntaxBudget(Number.MAX_SAFE_INTEGER, countsStreamData);

      checkPlainPart(bytesOf(`1 0 obj << /Length 100000 >> stream\n${byte.repeat(100_000)}\nendstream endobj\n`), 0, budget);

      return Number.MAX_SAFE_INTEGER - budget.steps;
    };

    expect(spentOn('e', true) - spentOn('x', true)).toBe(900_000);
    expect(spentOn('e', false) - spentOn('x', false)).toBe(100_000);
  });

  it('is limited for one trailer too', () => {
    const trailer = bytesOf(`trailer\n<< /Root 1 0 R /X [ ${NESTED.repeat(30_000)}] >>\n`);

    expect(checkPlainPart(trailer, 0)).toBe('unchecked');
    expect(checkPlainPart(trailer, 0, syntaxBudget(MAX_PLAIN_FILE_STEPS))).toBe('plain');
  });
});
