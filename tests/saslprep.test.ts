import { describe, expect, it } from 'vitest';

import { saslPrep } from '../src/lib/pdf/saslprep';

describe('saslPrep', () => {
  it.each([
    ['plain ASCII', 'secret', 'secret'],
    ['a non-breaking space', 'pass\u00a0word', 'pass word'],
    ['an ideographic space', 'pass\u3000word', 'pass word'],
    ['a soft hyphen', 'sec\u00adret', 'secret'],
    ['a zero-width space, which it removes rather than turning into a space', 'sec\u200bret', 'secret'],
    ['a variation selector', 'sec\ufe0fret', 'secret'],
    ['a decomposed accented letter', 'cafe\u0301', 'caf\u00e9'],
    ['fullwidth letters', '\uff53\uff45\uff43\uff52\uff45\uff54', 'secret'],
    ['a ligature', '\ufb01le', 'file'],
    ['an astral letter', 'pass\u{1d400}', 'passA'],
  ])('maps %s', (_, password, prepared) => {
    expect(saslPrep(password)).toBe(prepared);
  });

  it.each([
    ['an ASCII control character', 'sec\u0007ret'],
    ['a non-ASCII control character', 'sec\u0085ret'],
    ['a private use character', 'sec\ue000ret'],
    ['a non-character', 'sec\ufdd0ret'],
    ['a lone surrogate', 'sec\ud800ret'],
    ['a direction mark', 'sec\u200eret'],
    ['a tagging character', 'sec\u{e0041}ret'],
    ['a plane-end non-character', 'sec\u{10ffff}ret'],
  ])('rejects %s', (_, password) => {
    expect(saslPrep(password)).toBeUndefined();
  });

  it('keeps the empty password', () => {
    expect(saslPrep('')).toBe('');
  });
});
