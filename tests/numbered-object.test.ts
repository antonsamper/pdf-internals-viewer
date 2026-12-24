import type { ParsedDocument } from 'pdf-internals-viewer/inspection';

import { describe, expect, it, vi } from 'vitest';

import {
  hasLaterRoot,
  countObjectStreamNames,
  followsReferences,
  hasOtherHeader,
  hasUnreadHeader,
  namesOtherRoot,
  numberedObjectReader,
  readBudget,
  referencedNumbers,
} from '../src/lib/pdf/numbered-object';

const noLengths = {
  getObject: () => {
    return null;
  },
} as unknown as ParsedDocument;

/** The bytes of an object after a newline, as PDFium reads nothing at offset 0. */
const bytesOf = (text: string) => {
  return new Uint8Array(Buffer.from(`\n${text}`, 'latin1'));
};

const reader = (text: string, limit: number) => {
  return numberedObjectReader(bytesOf(text), noLengths, limit);
};

const REST = `\n8 0 obj\n[${'0 '.repeat(2000)}]\nendobj\n`;

// PDFium (@embedpdf/engine) opens a file whose catalogue is each of these references to a real catalogue, and fails to open
// one whose catalogue is each of the other values.
describe('what PDFium takes an object for', () => {
  it.each([
    ['<< /Type /Catalog >>', 'dictionary'],
    ['% note\n<</Type /Catalog', 'dictionary'],
    ['<< /Length 0 >>\nstream\n\nendstream', 'dictionary'],
    ['9 0 R', 'reference'],
    ['+9 0 R junk', 'reference'],
    ['9 % note\n0 R', 'reference'],
    ['9\x800\xffR', 'reference'],
    ['9 0R', 'other'],
    ['9 0 Rx', 'other'],
    ['9 0', 'other'],
    ['42', 'other'],
    ['42 << /Type /Catalog >>', 'other'],
    ['null', 'other'],
    ['< < /Type /Catalog >>', 'other'],
    ['[ << /Type /Catalog >> ]', 'other'],
    ['(text', 'other'],
    ['/Catalog', 'other'],
    ['', undefined],
    ['foo', undefined],
  ])('takes %j for %s', (body, kind) => {
    expect(reader(`7 0 obj\n${body}\nendobj`, 500).kind(1, 7)).toBe(kind);
  });

  it('finds an object by a negative number that PDFium takes for its own', () => {
    expect(reader('-4294967289 0 obj\n42\nendobj', 500).kind(1, 7)).toBe('other');
    expect(hasUnreadHeader(bytesOf('-4294967289 0 obj\n42\nendobj'), 7)).toBe(true);
  });

  it('finds nothing when the header has another number', () => {
    expect(reader('8 0 obj\n42\nendobj', 500).kind(1, 7)).toBeUndefined();
  });
});

describe('a search for another /Root', () => {
  it.each([
    ['trailer << /Root 1 0 R >>', false],
    ['trailer << /Root 9 0 R >> trailer << /Root 1 0 R >>', true],
    ['[ trailer << /Size 10 /Root 9 0 R >>', true],
    ['<< /R#6f#6Ft % note\n9 0 R >>', true],
    ['<< /Root\x809\x800\x80R >>', true],
    ['<< /Roots 9 0 R /Rotate 9 0 R /Root << /Pages 2 0 R >> >>', false],
  ])('answers for %j', (text, found) => {
    expect(namesOtherRoot(bytesOf(text), 1)).toBe(found);
  });

  it('stops once comments after many names have cost as much as the file', () => {
    const bytes = bytesOf('/Root%'.repeat(200_000));
    const read = vi.spyOn(bytes, 'subarray');

    expect(namesOtherRoot(bytes, 1)).toBe(true);
    expect(read.mock.calls.length).toBeLessThan(20);
  });

  it('stops once there are a great many names', () => {
    expect(namesOtherRoot(bytesOf('/Root 1 0 R'.repeat(1000)), 1)).toBe(false);
    expect(namesOtherRoot(bytesOf('/Root 1 0 R'.repeat(30_000)), 1)).toBe(true);
  });

  it('makes no text of other names', () => {
    const bytes = bytesOf('/R/#/Ro/R#6f#6'.repeat(1000));
    const read = vi.spyOn(bytes, 'subarray');

    expect(namesOtherRoot(bytes, 1)).toBe(false);
    expect(read).not.toHaveBeenCalled();
  });
});

/** Whether a search finds object 9 in some bytes, when PDFium doesn't follow an object that is only a reference. */
const isReferenced = (bytes: Uint8Array, options: Partial<Parameters<typeof referencedNumbers>[2]> = {}, objectNumbers = new Set([9])) => {
  return (
    referencedNumbers(bytes, objectNumbers, {
      isFollowed: () => {
        return false;
      },
      ...options,
    }).size > 0
  );
};

describe('a search for a reference that is not a /Root', () => {
  it.each([
    ['<< /Length 9 0 R >>', true],
    ['<< /Prev % note\n9 0 R >>', true],
    ['[ 9 0 R ]', true],
    ['<< /Root 9 0 R >> << /Root\n9 0 R >>', false],
    ['1 1 obj\n9 0 R\nendobj', false],
    ['1 1 obj\n[ 9 0 R ]\nendobj', true],
    // A name is no header, and an item of an array is no key.
    ['1 0 obj << /W [ /obj 9 0 R ] >> endobj', true],
    ['1 0 obj << /W [ /Root 9 0 R ] >> endobj', true],
    ['1 0 obj << /W [ << /Root 9 0 R >> ] >> endobj', false],
    ['trailer << /ID [ <0a> (b\\)) ] /Root 9 0 R >>', false],
    // What looks like the start of an object is in a string or a comment.
    ['1 0 obj << /W [ (trailer << % ) /Root 9 0 R ] >> endobj', true],
    ['1 0 obj << /W [ <trailer << /A <<> /Root 9 0 R ] >> endobj', true],
    ['1 0 obj << /W [ % 7 0 obj\n9 0 R ] >> endobj', true],
    // PDFium ends one array at each word that isn't a value.
    ['1 0 obj << /W [ 5 0 obj 9 0 R ] >> endobj', false],
    ['1 0 obj << /W [ 5 0 R 1 2 7 0 R /Root 9 0 R ] >> endobj', true],
    ['1 0 obj << /W [ 5 0 R 0 R /Root 9 0 R ] >> endobj', false],
    ['1 0 obj << /W [ 5 (a) 0 R /Root 9 0 R ] >> endobj', false],
    ['1 0 obj << /W [ [ 5 0 obj 9 0 R ] ] >> endobj', true],
    ['1 0 obj << /W [ [ << endobj 5 0 obj 9 0 R endobj', false],
    ['1 0 obj << /W [ [ [ << endobj 5 0 obj 9 0 R endobj', true],
    ['1 0 obj << /W [ << >> stream /Root 9 0 R ] >> endobj', true],
    [`1 0 obj ${'[ '.repeat(70)} /Root 9 0 R`, true],
    // Where a dictionary has a key, PDFium still reads streams and comments, and stops past its deepest level.
    ['1 0 obj << x stream /Root 9 0 R', true],
    ['1 0 obj << x % >> endobj\n/A [ /Root 9 0 R ] endobj', true],
    [`1 0 obj ${'[ '.repeat(64)}<< x % /Root 9 0 R`, true],
    // PDFium negates an object number within 32 bits.
    ['<< /Length -4294967287 0 R >>', true],
    ['<< /Length -9 0 R /Prev -4294967296 0 R /Size -9999999999 0 R >>', false],
    ['<< /Length 9 >> << /Length 8 0 R >> 9 0 obj << >> endobj 19 0 R', false],
  ])('answers for %j', (text, found) => {
    expect(isReferenced(bytesOf(text))).toBe(found);
  });

  it('answers for every number in one pass', () => {
    const text = '1 0 obj << /A 7 0 R /Root 8 0 R >> endobj 2 0 obj [ /Root 9 0 R ] endobj 3 0 obj 6 0 R endobj';
    const find = (isFollowed: boolean) => {
      return [
        ...referencedNumbers(bytesOf(text), new Set([5, 6, 7, 8, 9]), {
          isFollowed: () => {
            return isFollowed;
          },
        }),
      ];
    };

    expect(find(false)).toEqual([7, 9]);
    expect(find(true)).toEqual([7, 6, 9]);
  });

  it.each([
    ['<< /DecodeParms 5 0 R >>', true],
    ['<< /Decode#50arms % note\n5 0 R >>', true],
    ['<< /DecodeParms << /Predictor 5 0 R >> >>', false],
    ['<< /DecodeParms [ 5 0 R ] >>', false],
    ['<< /Length 5 0 R >>', false],
  ])('knows whether PDFium follows an object that is only a reference: %j', (text, isFollowed) => {
    expect(followsReferences(bytesOf(text))).toBe(isFollowed);
  });

  it('reads all of a file with many numbers that no reference follows', () => {
    expect(isReferenced(bytesOf('100 120 '.repeat(200_000)), {}, new Set([100, 120]))).toBe(false);
  });

  it('reads all of a file with many short streams', () => {
    const streams = '<</Length 1>>stream x endstream\n7 0 obj<</Length 8 0 R>>stream x endstream endobj 8 0 obj 1 endobj\n'.repeat(60_000);

    expect(isReferenced(bytesOf(streams))).toBe(false);
    expect(isReferenced(bytesOf(`${streams}/Length 9 0 R`))).toBe(true);
  });
});

describe('a search for a reference in the data of an object stream', () => {
  it.each([
    ['an object that is only a reference', '5 0 9 0 R', [4], false],
    ['an item of an array', '5 0 [ 9 0 R 4 ]', [4], true],
    ['an item that another object starts at', '5 0 6 2 [ 9 0 R 4 ]', [8, 10], true],
    ['a value of a dictionary that another object starts at', '5 0 6 12 << /Columns 9 0 R >>', [9, 21], true],
    ['a /Root that another object starts at', '5 0 6 9 << /Root 9 0 R >>', [8, 17], false],
    ['the /Root of a dictionary', '5 0 << /Root 9 0 R >>', [4], false],
    ['the /Root of a dictionary and an item', '5 0 6 2 << /Root 9 0 R >> [ /Root 9 0 R ]', [8, 26], true],
  ])('answers for %s', (_, text, starts, found) => {
    expect(isReferenced(new TextEncoder().encode(text), { packed: starts })).toBe(found);
  });

  it('counts a reference when objects overlap too much to read each', () => {
    const strings = '( '.repeat(3000);
    const bytes = new TextEncoder().encode(`${strings}/Root 9 0 R`);
    const starts = Array.from({ length: 3000 }, (_, index) => {
      return index * 2;
    });

    expect(isReferenced(bytes, { packed: starts.slice(0, 10) })).toBe(false);
    expect(isReferenced(bytes, { packed: starts })).toBe(true);
  });
});

describe('a search for a reference in bytes made to be slow to read', () => {
  // Reading each start on its own would take minutes.
  it.each([
    [
      'many objects that start in one run of spaces',
      `${' '.repeat(160_000)}/Root 9 0 R`,
      Array.from({ length: 80_000 }, (_, index) => {
        return index * 2;
      }),
    ],
    ['many dictionaries around a long run without spaces', `${'1 0 obj << '.repeat(9)}${'('.repeat(1_500_000)} /Root 9 0 R`, undefined],
    ['many headers in one long comment', `% ${'obj 9 %'.repeat(200_000)}\ntrailer << /Root 9 0 R >>`, undefined],
  ])('gives up on %s', (_, text, packed) => {
    expect(isReferenced(bytesOf(text), { packed })).toBe(true);
  });

  // Each number or word read on its own counts once against the budget.
  it.each([
    ['a long array of the number', `1 0 obj [ ${'9 '.repeat(100_000)}] endobj`, undefined, false],
    ['the numbers of an object stream', `[ ${'9 '.repeat(100_000)}]`, [0], false],
    ['stream data with headers that open a dictionary', `${'1 1 9 obj<<x x x '.repeat(100_000)}/Root 9 0 R`, undefined, true],
  ])('passes over %s without reading each word', (_, text, packed, found) => {
    const budget = readBudget();
    const spend = vi.spyOn(budget, 'spend');

    expect(isReferenced(bytesOf(text), { budget, packed })).toBe(found);
    expect(spend.mock.calls.length).toBeLessThan(100);
  });

  it.each([
    ['numbers before a long word', `${'9........ '.repeat(10)}${'x'.repeat(60)}`, 1000, 86],
    ['long numbers', `9${'.'.repeat(10)}${` 1${'.'.repeat(9)}`.repeat(20)}`, 1000, 1],
    ['a dictionary in which the budget ends', '1 0 obj << x <<<<<<<< /Root 9 0 R', 62, 63],
  ])('counts exactly the bytes it has to for %s', (_, text, readable, counted) => {
    const bytes = bytesOf(text);
    const budget = readBudget();

    // The search allows for two passes over the bytes itself.
    budget.spend(budget.left() + 2 * bytes.length - readable);
    isReferenced(bytes, { budget });
    budget.allow(1000);

    expect(readable + 1000 - budget.left()).toBe(counted);
  });

  it('gives up at the first number once an earlier object stream has taken more than the budget', () => {
    const budget = readBudget();

    budget.spend(2 * 1024 * 1024);

    expect(isReferenced(bytesOf(`[ ${'8 '.repeat(18)}]`), { budget, packed: [] })).toBe(false);
    expect(isReferenced(bytesOf(`[ ${'9 '.repeat(6)}${'8 '.repeat(12)}]`), { budget, packed: [] })).toBe(true);
  });

  it('shares a budget among object streams', () => {
    const depth = 60;
    const bytes = new TextEncoder().encode(`${'<< /A '.repeat(depth)}<< /Root 9 0 R >>${' >>'.repeat(depth)}`);
    const packed = Array.from({ length: depth }, (_, index) => {
      return index * 6;
    });
    const budget = readBudget();
    const results = Array.from({ length: 1000 }, () => {
      return isReferenced(bytes, { budget, packed });
    });

    expect(results[0]).toBe(false);
    expect(results.at(-1)).toBe(true);
  });
});

describe('the names of object streams', () => {
  it('are counted wherever they are', () => {
    expect(countObjectStreamNames(bytesOf('/Type /ObjStm % /Obj#53tm\n/ObjStmX ObjStm (/ObjStm) /XRef'))).toBe(3);
  });
});

describe('a search for another header', () => {
  it.each([
    ['7 0 obj 1 endobj 7 0 obj 2 endobj', true],
    ['7 0 obj 1 endobj 8 0 obj 7 0 R endobj 17 0 obj 2 endobj', false],
  ])('answers for %j', (text, found) => {
    // bytesOf puts a line break first.
    expect(
      hasOtherHeader(bytesOf(text), 7, 1, () => {
        return false;
      })
    ).toBe(found);
  });
});

describe('a search for a /Root after a trailer', () => {
  it.each<[string, number | null, boolean]>([
    ['trailer << /Root 9 0 R >>', 9, false],
    ['trailer << /Root 9 0 R >> [ trailer << /Root 1 0 R >>', 9, true],
    ['trailer << /Root 9 0 R >> [ trailer << /Root 5 >>', 9, true],
    ['trailer << /Root 5 >> trailer << /Root null >>', null, false],
    ['trailer << /Root 5 >> [ trailer << /Root 9 0 R >>', null, true],
  ])('answers for %j', (text, number, found) => {
    expect(hasLaterRoot(bytesOf(`/Root 7 0 R ${text}`), 12, number)).toBe(found);
  });
});

describe('a search for a header the scan may miss', () => {
  // The copy the scan found starts at offset 1.
  it.each([
    ['9 0 obj 42 endobj', false],
    ['9 0 obj 42 endobj 8 0 obj 42 endobj 19 0 obj 42 endobj', false],
    ['9 0 obj 42 endobj +9 0 obj 42 endobj', true],
    ['9 0 obj 42 endobj 9\x800\xffobj 42 endobj', true],
    ['9 2 obj 42 endobj (9 1 obj)', false],
    ['9 0 obj 42 endobj 9 0 R', false],
  ])('answers for %j', (text, found) => {
    const generation = Number(text[2]);

    expect(hasUnreadHeader(bytesOf(text), 9, { generation, offset: 1 })).toBe(found);
  });

  it('counts any header when the scan found none', () => {
    expect(hasUnreadHeader(bytesOf('% 9 0 obj'), 9)).toBe(true);
    expect(hasUnreadHeader(bytesOf('8 0 obj'), 9)).toBe(false);
  });

  it('gives up once comments after many numbers have cost as much as the file', () => {
    // No header is there to find, so only giving up answers yes.
    expect(hasUnreadHeader(bytesOf('9%'.repeat(200_000)), 9)).toBe(true);
  });

  it('copies no bytes for other numbers', () => {
    const bytes = bytesOf('12.5 300 0 '.repeat(20_000));
    const read = vi.spyOn(bytes, 'subarray');

    expect(hasUnreadHeader(bytes, 9)).toBe(false);
    expect(read).not.toHaveBeenCalled();
  });
});

describe('the numbered object reader limit', () => {
  it.each([
    ['has no endobj', '7 0 obj\n42', 'number'],
    ['does not parse', '7 0 obj\n<< /A [ >>\nendobj', undefined],
  ])('counts an object that %s up to where the parser stops', (_, object, type) => {
    const { exhausted, read } = reader(object + REST, 500);

    expect(read(1, 7)?.value?.type).toBe(type);
    expect(exhausted()).toBe(false);
  });

  it.each([
    ['whitespace before the header', `${'\0'.repeat(2000)}7 0 obj\n42\nendobj`],
    ['a comment before the header', `%${'x'.repeat(2000)}`],
    ['a long object number', '7'.repeat(2000)],
    ['whitespace after the object number', `7${' '.repeat(2000)}`],
    ['a stream with no endstream', `7 0 obj\n<< >>\nstream\n${'x'.repeat(2000)}`],
    ['whitespace where /Length says the stream ends', `7 0 obj\n<< /Length 30 >>\nstream\nendstream\nendobj\n${' '.repeat(2000)}x`],
  ])('counts %s', (_, text) => {
    const { exhausted, read } = reader(text, 500);

    read(1, 7);

    expect(exhausted()).toBe(true);
  });

  it('keeps counting after a stream whose /Length is too long for a number', () => {
    const stream = `7 0 obj\n<< /Length ${'9'.repeat(400)} >>\nstream\nendstream\nendobj\n`;
    const { exhausted, read, start } = reader(stream + ' '.repeat(2000), 1000);

    read(1, 7);
    expect(exhausted()).toBe(false);
    start(stream.length + 1);
    expect(exhausted()).toBe(true);
  });

  it('looks up a /Length object once, whatever generation the references give', () => {
    const getObject = vi.fn(() => {
      return null;
    });
    const objects = [0, 1, 2].map((generation) => {
      return `7 0 obj\n<< /Length 9 ${generation} R >>\nstream\nab\nendstream\nendobj\n`;
    });
    const { read } = numberedObjectReader(bytesOf(objects.join('')), {
      getObject,
    } as unknown as ParsedDocument);

    for (const index of objects.keys()) {
      expect(read(index * objects[0].length + 1, 7)?.value?.type).toBe('stream');
    }

    expect(getObject).toHaveBeenCalledTimes(1);
  });

  it('counts the whitespace it passes to compare two offsets', () => {
    const { exhausted, start } = reader(`${'\0'.repeat(2000)}7 0 obj`, 500);

    expect(start(1)).toBe(2001);
    expect(exhausted()).toBe(true);
  });
});
