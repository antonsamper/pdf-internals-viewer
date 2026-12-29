import { byteText } from './engine-objects.ts';

/** The words that can follow a dictionary have six letters each. */
const LETTERS = 6;
/** How much of a word is compared. One more character, and `startxref` would have as many letters of `stream` as a damaged one. */
const COMPARED_CHARACTERS = LETTERS + 1;
/** The letters of a keyword that a damaged one still has, in order. No other word that belongs after a dictionary has this many. */
const MIN_LETTERS = 4;
const MAX_QUOTED_CHARACTERS = 20;
/** Enough for a damaged `endobj` and the header of the object after it. */
const TEXT_BYTES = 40;
/** How far after the place /Length gives `endstream` can be: a keyword and its line ends. */
const MAX_KEYWORD_BYTES = 24;
const END = Uint8Array.from('endstream', (character) => {
  return character.charCodeAt(0);
});
const PDF_WHITESPACE = /[\0\t\n\f\r ]+/;
/**
 * Not a damaged keyword, whatever its letters: a key or value that a dictionary closed too early has left behind, such as `/StemV`, and
 * an `endstream` without any data before it.
 */
const OTHER_WORD = /^(?:[()<>[\]{}/%]|end)/i;
/** The start of a damaged keyword with nothing else readable. Other words, such as `structure`, go on with a letter. */
const KEYWORD_START = /^str(?![a-z])/i;
/** The next object, right after the dictionary or after an `endobj` that other text comes before. */
const NEXT_OBJECT = /(?:^|\bendobj )\d+ \d+ obj/;
const EMBEDDED_PDF = /^[\0\t\n\f\r ]*%PDF-/;

/** Whether the start of a word has enough letters of a keyword, in the same order. */
const isLike = (keyword: 'endobj' | 'stream', word: string) => {
  const longest = [0, 0, 0, 0, 0, 0, 0];

  for (const character of word.slice(0, COMPARED_CHARACTERS).toLowerCase()) {
    let before = 0;

    for (let index = 1; index <= LETTERS; index++) {
      const above = longest[index];

      longest[index] = character === keyword[index - 1] ? before + 1 : Math.max(above, longest[index - 1]);
      before = above;
    }
  }

  return longest[LETTERS] >= MIN_LETTERS;
};

const isDamagedKeyword = (word: string) => {
  return !OTHER_WORD.test(word) && (KEYWORD_START.test(word) || isLike('stream', word));
};

/** Where the `endstream` is that follows the data /Length gives the size of, if it's where it should be. */
const endstreamByLength = (bytes: Uint8Array, dictionaryEnd: number, length: number | undefined) => {
  if (length === undefined || !Number.isInteger(length) || length <= 0 || length > bytes.length) {
    return undefined;
  }

  const expected = dictionaryEnd + length;

  for (let start = expected; start <= expected + MAX_KEYWORD_BYTES; start++) {
    if (
      END.every((byte, index) => {
        return bytes[start + index] === byte;
      })
    ) {
      return start;
    }
  }

  return undefined;
};

/** Where a dictionary ends, and where the first token after it starts. Comments between them aren't tokens. */
interface AfterDictionary {
  dictionaryEnd: number;
  token: number;
}

/** Whether a dictionary's object ends before an `endstream`, which then belongs to a later object. */
const endsBefore = (endstream: number, bytes: Uint8Array, { dictionaryEnd, token }: AfterDictionary) => {
  const words = byteText(bytes.subarray(token, Math.max(token, Math.min(endstream, token + TEXT_BYTES)))).split(PDF_WHITESPACE);
  const isEnd = NEXT_OBJECT.test(words.join(' ')) || isLike('endobj', words.slice(0, 2).join(''));

  // The header of an embedded PDF is a comment, and its first object comes next. Whitespace can split a damaged `endobj`.
  return isEnd && !EMBEDDED_PDF.test(byteText(bytes.subarray(dictionaryEnd, dictionaryEnd + TEXT_BYTES)));
};

/**
 * The warning for a dictionary that a stream's data seems to follow without a readable `stream` keyword. The parser reads such an object
 * as a plain dictionary and says nothing. The token after the dictionary isn't `endobj`, and `length` is the dictionary's /Length. This
 * reads a few bytes at three places, however long the data is.
 */
export const damagedKeywordWarning = (bytes: Uint8Array, place: AfterDictionary, length: number | undefined) => {
  const { dictionaryEnd, token } = place;
  const [word] = byteText(bytes.subarray(token, token + MAX_QUOTED_CHARACTERS + 1)).split(PDF_WHITESPACE, 1);

  if (isDamagedKeyword(word)) {
    const found =
      /^[!-~]+$/.test(word) && word.length <= MAX_QUOTED_CHARACTERS
        ? `is "${word}" instead of "stream"`
        : 'should be "stream" but is damaged';

    return `Damaged stream keyword: the word after the dictionary ${found}, so the inspector doesn't read the data that follows.`;
  }

  const endstream = endstreamByLength(bytes, dictionaryEnd, length);

  return endstream !== undefined && !endsBefore(endstream, bytes, place)
    ? 'Damaged stream keyword: the word after the dictionary isn\'t "stream", although data as long as /Length says follows, so the inspector doesn\'t read that data.'
    : undefined;
};
