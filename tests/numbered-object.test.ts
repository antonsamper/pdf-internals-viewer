import type { ParsedDocument } from 'pdf-internals-viewer/inspection';

import { describe, expect, it, vi } from 'vitest';

import { numberedObjectReader } from '../src/lib/pdf/numbered-object';

const noLengths = {
  getObject: () => {
    return null;
  },
} as unknown as ParsedDocument;

const reader = (text: string, limit: number) => {
  return numberedObjectReader(new Uint8Array(Buffer.from(text, 'latin1')), noLengths, limit);
};

const REST = `\n8 0 obj\n[${'0 '.repeat(2000)}]\nendobj\n`;

describe('the numbered object reader limit', () => {
  it.each([
    ['has no endobj', '7 0 obj\n42', 'number'],
    ['does not parse', '7 0 obj\n<< /A [ >>\nendobj', undefined],
  ])('counts an object that %s up to where the parser stops', (_, object, type) => {
    const { exhausted, read } = reader(object + REST, 500);

    expect(read(0, 7)?.value.type).toBe(type);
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

    read(0, 7);

    expect(exhausted()).toBe(true);
  });

  it('keeps counting after a stream whose /Length is too long for a number', () => {
    const stream = `7 0 obj\n<< /Length ${'9'.repeat(400)} >>\nstream\nendstream\nendobj\n`;
    const { exhausted, read, start } = reader(stream + ' '.repeat(2000), 1000);

    read(0, 7);
    expect(exhausted()).toBe(false);
    start(stream.length);
    expect(exhausted()).toBe(true);
  });

  it('looks up a /Length object once, whatever generation the references give', () => {
    const getObject = vi.fn(() => {
      return null;
    });
    const objects = [0, 1, 2].map((generation) => {
      return `7 0 obj\n<< /Length 9 ${generation} R >>\nstream\nab\nendstream\nendobj\n`;
    });
    const { read } = numberedObjectReader(new Uint8Array(Buffer.from(objects.join(''), 'latin1')), {
      getObject,
    } as unknown as ParsedDocument);

    for (const index of objects.keys()) {
      expect(read(index * objects[0].length, 7)?.value.type).toBe('stream');
    }

    expect(getObject).toHaveBeenCalledTimes(1);
  });

  it('counts the whitespace it passes to compare two offsets', () => {
    const { exhausted, start } = reader(`${'\0'.repeat(2000)}7 0 obj`, 500);

    expect(start(0)).toBe(2000);
    expect(exhausted()).toBe(true);
  });
});
