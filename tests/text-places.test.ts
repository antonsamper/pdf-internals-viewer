import { expect, it } from 'vitest';

import { MAX_HASHED_TEXT } from '../src/lib/pdf/limits';
import { TextPlaces } from '../src/lib/pdf/text-places';

it('finds the first place of a text only when the whole text is the same', () => {
  const piece = 'A'.repeat(MAX_HASHED_TEXT);
  const texts = [
    `${piece}1`,
    `${piece}2`,
    `B${piece}`,
    piece,
    `${piece}${piece}`,
    `${piece}${piece}1`,
    // The same pieces in another order.
    `${piece}${'C'.repeat(MAX_HASHED_TEXT)}`,
    `${'C'.repeat(MAX_HASHED_TEXT)}${piece}`,
    'short',
    // Reads like the numbers of pieces.
    '0 1',
    '0',
    '',
  ];
  const places = new TextPlaces();

  for (const [index, text] of texts.entries()) {
    expect(places.find(text, index)).toBeUndefined();
  }

  for (const [index, text] of texts.entries()) {
    // Copied, as equal texts from a file are separate strings.
    expect(places.find([...text].join(''), 100)).toBe(index);
  }
});
