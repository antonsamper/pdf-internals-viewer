import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { PdfInspector } from '../src/lib/pdf/inspector';
import { restrictions } from '../src/lib/pdf/restrictions';

/** A `/P` value with every bit set but these, which count from 1 as in the PDF specification. */
const without = (...bits: number[]) => {
  return bits.reduce((value, bit) => {
    return value & ~(1 << (bit - 1));
  }, -1);
};

const PAGES = 'Adding, rotating or deleting pages';
const FORMS = 'Filling in or signing forms';
const SCREEN_READER = 'Reading the text with a screen reader';

describe('restrictions', () => {
  it.each([
    ['nothing', -1, []],
    ['printing, whatever the quality bit says', without(3, 12), ['Printing']],
    ['only full quality printing', without(12), ['Printing at full quality']],
    ['copying', without(5), ['Copying text and images']],
    ['changes to the content, but not to the pages', without(4), ['Changing the content']],
    ['changes to the pages, although bit 4 allows other changes', without(11), [PAGES]],
    ['changes to the content and the pages', without(4, 11), ['Changing the content', PAGES]],
    ['comments, but not forms', without(6), ['Adding comments']],
    ['comments and forms', without(6, 9), ['Adding comments', FORMS]],
    ['nothing when comments include forms', without(9), []],
    ['screen readers', without(10), [SCREEN_READER]],
  ])('reads %s at revisions 3 and 4', (_, permissions, asked) => {
    expect(restrictions(permissions, 3)).toEqual(asked);
    expect(restrictions(permissions, 4)).toEqual(asked);
  });

  it('reads only bits 3 to 6 at revision 2', () => {
    expect(restrictions(without(9, 10, 11, 12), 2)).toEqual([]);
    expect(restrictions(without(3), 2)).toEqual(['Printing']);
    expect(restrictions(without(5), 2)).toEqual(['Copying text and images', SCREEN_READER]);
    expect(restrictions(without(4), 2)).toEqual(['Changing the content', PAGES]);
    expect(restrictions(without(6), 2)).toEqual(['Adding comments', FORMS]);
  });

  it('leaves out the screen reader bit PDF 2.0 tells readers to ignore', () => {
    expect(restrictions(without(10), 5)).toEqual([SCREEN_READER]);
    expect(restrictions(without(10), 6)).toEqual([]);
  });

  it('reads an unsigned value as the signed one', () => {
    expect(restrictions(2 ** 32 - 20, 4)).toEqual(restrictions(-20, 4));
  });
});

describe('the restrictions of a file', () => {
  const open = async (name: string, password?: string) => {
    return new PdfInspector().open(new Uint8Array(readFileSync(`tests/fixtures/encryption/${name}.pdf`)), `${name}.pdf`, password);
  };

  it.each([
    ['RC4-40', ['Copying text and images', SCREEN_READER]],
    ['RC4-128', ['Copying text and images']],
    ['AES-128', ['Copying text and images']],
    ['AES-256', ['Copying text and images']],
  ])('are the same for %s with the opening and the owner password', async (algorithm, asked) => {
    for (const password of [undefined, 'owner-secret']) {
      expect((await open(`${algorithm}-empty`, password)).restrictions).toEqual(asked);
    }
  });

  it('are left out while it is locked and when it asks for nothing', async () => {
    expect(await open('AES-256-password')).toMatchObject({ encrypted: true, locked: true });
    expect(await open('AES-256-password')).not.toHaveProperty('restrictions');
    expect(await open('AES-256-password', 'secret')).not.toHaveProperty('restrictions');
  });
});
