import type { ParsedDocument } from 'pdf-internals-viewer/inspection';

import { describe, expect, it, vi } from 'vitest';

import {
  hasLaterRoot,
  hasOtherHeader,
  hasUnreadHeader,
  isReferenced,
  namesOtherRoot,
  numberedObjectReader,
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

describe('a search for a reference that is not a /Root', () => {
  it.each([
    ['<< /Length 9 0 R >>', true],
    ['<< /Prev % note\n9 0 R >>', true],
    ['[ 9 0 R ]', true],
    ['<< /Root 9 0 R >> << /Root\n9 0 R >>', false],
    ['1 1 obj\n9 0 R\nendobj', false],
    ['1 1 obj\n[ 9 0 R ]\nendobj', true],
    ['<< /Length 9 >> << /Length 8 0 R >> 9 0 obj << >> endobj 19 0 R', false],
  ])('answers for %j', (text, found) => {
    expect(isReferenced(bytesOf(text), 9)).toBe(found);
  });

  it('reads all of a file with many short streams', () => {
    const streams = '<</Length 1>>stream x endstream\n7 0 obj<</Length 8 0 R>>stream x endstream endobj 8 0 obj 1 endobj\n'.repeat(60_000);

    expect(isReferenced(bytesOf(streams), 9)).toBe(false);
    expect(isReferenced(bytesOf(`${streams}/Length 9 0 R`), 9)).toBe(true);
  });
});

describe('a search for another header', () => {
  it.each([
    ['7 0 obj 1 endobj 7 0 obj 2 endobj', true],
    ['7 0 obj 1 endobj 8 0 obj 7 0 R endobj 17 0 obj 2 endobj', false],
  ])('answers for %j', (text, found) => {
    // bytesOf puts a line break first.
    expect(hasOtherHeader(bytesOf(text), 7, 1)).toBe(found);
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
