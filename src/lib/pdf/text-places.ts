import { MAX_HASHED_TEXT } from './limits.ts';

/**
 * Texts compared directly before any is numbered. Thousands of objects can share one or two strings, and the same string matches
 * itself without being read, while numbering reads all of it each time.
 */
const MAX_COMPARED = 4;

/** Numbers each piece of a text, so that the numbers stand for the whole text. */
const keyOf = (text: string, pieces: Map<string, number>) => {
  const numbers: number[] = [];

  for (let start = 0; start < text.length; start += MAX_HASHED_TEXT) {
    const piece = text.slice(start, start + MAX_HASHED_TEXT);
    const number = pieces.get(piece) ?? pieces.size;

    pieces.set(piece, number);
    numbers.push(number);
  }

  return numbers.join(' ');
};

/**
 * Where each text was first seen. Texts match only when they are the same in full. A text past `MAX_HASHED_TEXT` is never a map key:
 * newer V8 versions compare such a key with other texts of its length even when the map is empty.
 */
export class TextPlaces {
  private compared: { place: number; text: string }[] = [];
  private numbered: { pieces: Map<string, number>; places: Map<string, number> } | undefined;
  /** The place of an earlier copy of the text. Without one it returns undefined, and `place` becomes the text's place. */
  find(text: string, place: number): number | undefined {
    const same = this.compared.find((earlier) => {
      return earlier.text === text;
    });

    if (same) {
      return same.place;
    }

    if (this.compared.length < MAX_COMPARED) {
      this.compared.push({ place, text });

      return undefined;
    }

    this.numbered ??= { pieces: new Map(), places: new Map() };

    const key = keyOf(text, this.numbered.pieces);
    const earlier = this.numbered.places.get(key);

    if (earlier === undefined) {
      this.numbered.places.set(key, place);
    }

    return earlier;
  }
}
