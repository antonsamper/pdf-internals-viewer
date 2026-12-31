import type { PdfObject } from '@libpdf/core';
import type { ParsedDocument } from 'pdf-internals-viewer/inspection';

import { PdfRef, inspectionCompressedLocation, inspectionReadIndirect } from 'pdf-internals-viewer/inspection';

import { isStream } from './engine-objects.ts';

/** The numbered object at an offset. */
export interface NumberedObject {
  /** The value, or undefined when the inspector can't read it, although PDFium may. */
  value?: PdfObject;
  header: Uint8Array;
  /** The bytes between "N G obj" and "endobj", or what comes in its place, without the whitespace around it. */
  body?: Uint8Array;
}

/** Where an object's header starts, and its generation. */
interface Location {
  generation: number;
  offset: number;
}

/** PDFium's whitespace, which has two more bytes than the PDF specification's. */
const SPACE = Uint8Array.from({ length: 256 }, (_, byte) => {
  return Number([0, 9, 10, 12, 13, 32, 0x80, 0xff].includes(byte));
});

const isSpace = (byte: number) => {
  return SPACE[byte] === 1;
};

const DELIMITERS = new Set('()<>[]{}/%');

/** Which bytes are delimiters. A table takes less time than a search for each byte of a large file. */
const DELIMITER = Uint8Array.from({ length: 256 }, (_, byte) => {
  return Number(DELIMITERS.has(String.fromCharCode(byte)));
});

const isDelimiter = (byte: number) => {
  return DELIMITER[byte] === 1;
};

const commentEnd = (bytes: Uint8Array, offset: number) => {
  let at = offset;

  while (at < bytes.length && bytes[at] !== 10 && bytes[at] !== 13) {
    at++;
  }

  return at;
};

/** The offset of the next token, past whitespace and comments. */
const tokenStart = (bytes: Uint8Array, offset: number) => {
  let at = offset;

  while (at < bytes.length && (isSpace(bytes[at]) || bytes[at] === 0x25)) {
    at = bytes[at] === 0x25 ? commentEnd(bytes, at) : at + 1;
  }

  return at;
};

/** Which bytes end a word: whitespace and delimiters. */
const ENDS_WORD = Uint8Array.from({ length: 256 }, (_, byte) => {
  return Number(isSpace(byte) || isDelimiter(byte));
});

/** Whether a word before an offset ends there: a space, a delimiter or the end of the bytes follows it. */
export const endsWord = (bytes: Uint8Array, offset: number) => {
  return offset >= bytes.length || ENDS_WORD[bytes[offset]] === 1;
};

/** Whether a word that may be a number starts at an offset. */
const mayStartNumber = (bytes: Uint8Array, offset: number) => {
  return bytes[offset] >= 0x2b && bytes[offset] <= 0x39 && (offset === 0 || ENDS_WORD[bytes[offset - 1]] === 1);
};

/** Where the regular characters from an offset on end. */
const regularEnd = (bytes: Uint8Array, offset: number) => {
  let end = offset;

  while (end < bytes.length && !ENDS_WORD[bytes[end]]) {
    end++;
  }

  return end;
};

/** Where the next word starts and ends. It ends at whitespace or a delimiter, and is empty when a delimiter comes first. */
const wordRange = (bytes: Uint8Array, offset: number) => {
  const start = tokenStart(bytes, offset);

  return { end: regularEnd(bytes, start), start };
};

const wordAt = (bytes: Uint8Array, offset: number) => {
  const { end, start } = wordRange(bytes, offset);

  // PDFium keeps the first 256 bytes of a word.
  return { end, start, text: String.fromCharCode(...bytes.subarray(start, Math.min(end, start + 256))) };
};

/** The object number PDFium makes of digits after a minus sign. It negates within 32 bits, so -4294967295 is object 1. */
const negated = (value: number) => {
  return value > 0 && value < 2 ** 32 ? 2 ** 32 - value : value;
};

/** PDFium counts any run of digits, signs and points as a number, and reads an object number from the digits it starts with. */
const integerOf = (text: string) => {
  if (!/^[\d+\-.]+$/.test(text)) {
    return undefined;
  }

  const value = Number.parseInt(/^[+-]?(\d+)/.exec(text)?.[1] ?? '0', 10);

  return text.startsWith('-') ? negated(value) : value;
};

/** The "N G obj" at an offset, if there is one, and how far the bytes were read to find out. */
const headerAt = (bytes: Uint8Array, offset: number) => {
  const number = wordAt(bytes, offset);
  const generation = wordAt(bytes, number.end);
  const keyword = wordAt(bytes, generation.end);
  const value = integerOf(number.text);
  const generationValue = integerOf(generation.text);

  return value !== undefined && generationValue !== undefined && keyword.text === 'obj'
    ? { header: { end: keyword.end, generation: generationValue, number: value, start: number.start }, reached: keyword.end }
    : { reached: keyword.end };
};

/**
 * The header of the object at an offset, past whitespace and comments, whatever its number is, and how far that took. There is none at
 * offset 0.
 */
export const objectHeader = (bytes: Uint8Array, offset: number): ReturnType<typeof headerAt> => {
  return offset > 0 ? headerAt(bytes, offset) : { reached: offset };
};

/** A number whose whole part PDFium reads as the inspector does. */
const INDEX_NUMBER = /^[+-]?\d{1,10}(?:\.0*)?$/;

/**
 * The first `count` pairs of an object stream's index: an object number and an offset. Stops where PDFium may read something else than
 * the inspector does. `complete` says whether it got to the end instead, and `end` is where the last pair ends.
 */
export const indexPairs = (data: Uint8Array, count: number) => {
  const pairs: { number: number; offset: number }[] = [];
  let at = 0;

  while (pairs.length < count && tokenStart(data, at) < data.length) {
    const number = wordAt(data, at);
    const offset = wordAt(data, number.end);
    const pair = { number: Number.parseInt(number.text, 10), offset: Number.parseInt(offset.text, 10) };

    // PDFium leaves out a pair whose number is 0, and the places after it move up.
    if (!INDEX_NUMBER.test(number.text) || !INDEX_NUMBER.test(offset.text) || !pair.number) {
      return { complete: false, end: at, pairs };
    }

    pairs.push(pair);
    at = offset.end;
  }

  return { complete: true, end: at, pairs };
};

/** Whether the file starts with its header. When it doesn't, the inspector and PDFium may count offsets from different places. */
export const startsWithHeader = (bytes: Uint8Array) => {
  return String.fromCharCode(...bytes.subarray(0, 4)) === '%PDF';
};

/** Whether PDFium finds an object's number at an offset. It checks only that much of the first entry in the oldest xref table. */
export const startsWithNumber = (bytes: Uint8Array, offset: number, objectNumber: number) => {
  return integerOf(wordAt(bytes, offset).text) === objectNumber;
};

/**
 * Whether PDFium reads an object from the syntax after a header. The first token decides: a string, name, array, dictionary or
 * number, or one of three keywords. Whatever follows may be malformed.
 */
const startsValue = (bytes: Uint8Array, offset: number) => {
  const { end, start, text } = wordAt(bytes, offset);

  return {
    reached: end,
    starts: text
      ? integerOf(text) !== undefined || ['true', 'false', 'null'].includes(text)
      : '(/[<'.includes(String.fromCharCode(bytes[start] ?? 0)),
  };
};

/**
 * What PDFium takes the syntax at an offset for, by its first tokens. A stream counts as a dictionary. PDFium reads a malformed
 * dictionary leniently, and follows a reference, so neither says what it ends up with.
 */
export const valueKind = (bytes: Uint8Array, offset: number): 'dictionary' | 'reference' | 'other' | undefined => {
  const { end, start, text } = wordAt(bytes, offset);

  if (!startsValue(bytes, offset).starts) {
    return undefined;
  }

  if (!text) {
    return bytes[start] === 0x3c && bytes[start + 1] === 0x3c ? 'dictionary' : 'other';
  }

  const generation = wordAt(bytes, end);

  return integerOf(text) !== undefined && integerOf(generation.text) !== undefined && wordAt(bytes, generation.end).text === 'R'
    ? 'reference'
    : 'other';
};

/** The number of the object a reference at an offset leads to, or null when there is no reference there. */
export const referencedNumber = (bytes: Uint8Array, offset: number) => {
  return valueKind(bytes, offset) === 'reference' ? (integerOf(wordAt(bytes, offset).text) ?? null) : null;
};

/** The object number a word starts with, or undefined when it starts with something else. A sign may come first. */
const leadingNumber = (bytes: Uint8Array, offset: number) => {
  const isNegative = bytes[offset] === 0x2d;
  const start = isNegative || bytes[offset] === 0x2b ? offset + 1 : offset;
  let at = start;
  let value = 0;

  while (bytes[at] >= 0x30 && bytes[at] <= 0x39) {
    value = value * 10 + bytes[at] - 0x30;
    at++;
  }

  if (at === start) {
    return undefined;
  }

  return isNegative ? negated(value) : value;
};

/** Whether the third word at an offset is "obj", as in a header, and how far the bytes were read to find out. */
const looksLikeHeader = (bytes: Uint8Array, offset: number) => {
  const { end, start } = wordRange(bytes, wordRange(bytes, wordRange(bytes, offset).end).end);

  return { header: end - start === 3 && bytes[start] === 0x6f && bytes[start + 1] === 0x62 && bytes[start + 2] === 0x6a, reached: end };
};

/** The generation in the header at an offset. PDFium keeps its low 16 bits. */
const headerGeneration = (bytes: Uint8Array, offset: number) => {
  return (integerOf(wordAt(bytes, wordRange(bytes, offset).end).text) ?? 0) & 0xffff;
};

/** Whether a scan gives a number the copy at `next` over the one at `found`: the later one, unless its generation is lower. */
const replaces = (next: Location, found: Location | undefined) => {
  return !found || next.generation > found.generation || (next.generation === found.generation && next.offset > found.offset);
};

/**
 * Whether any header the file has for a number passes a test, wherever it is. Long comments after many numbers could make each read
 * cost the whole file, so once the reads add up to the file's length, it says yes.
 */
const someHeader = (bytes: Uint8Array, objectNumber: number, test: (header: Location) => boolean) => {
  let remaining = bytes.length;

  for (let at = 0; at < bytes.length; at++) {
    if (!mayStartNumber(bytes, at) || leadingNumber(bytes, at) !== objectNumber) {
      continue;
    }

    const { header, reached } = looksLikeHeader(bytes, at);

    remaining -= reached - at;

    if (remaining < 0 || (header && test({ generation: headerGeneration(bytes, at), offset: at }))) {
      return true;
    }
  }

  return false;
};

/**
 * Whether the file has a header for a number that would replace `found`, the copy the inspector's scan ends up with, if PDFium's
 * scan reads it. The inspector's scan passes over headers in strings, comments and stream data, and those with unusual bytes.
 * PDFium may read some of them.
 */
export const hasUnreadHeader = (bytes: Uint8Array, objectNumber: number, found?: Location) => {
  return someHeader(bytes, objectNumber, (header) => {
    return replaces(header, found);
  });
};

/** Whether the file has a header for a number besides the one at an offset, leaving out those where `isSame` finds the same object. */
export const hasOtherHeader = (bytes: Uint8Array, objectNumber: number, offset: number, isSame: (offset: number) => boolean) => {
  return someHeader(bytes, objectNumber, (header) => {
    return header.offset !== offset && !isSame(header.offset);
  });
};

/** The value of a hexadecimal digit, or NaN for another byte. */
const hexDigit = (byte: number) => {
  return byte >= 0x30 && byte <= 0x39 ? byte - 0x30 : (byte | 0x20) >= 0x61 && (byte | 0x20) <= 0x66 ? (byte | 0x20) - 0x57 : Number.NaN;
};

const ascending = (a: number, b: number) => {
  return a - b;
};

const bytesOfName = (name: string) => {
  return [...name].map((letter) => {
    return letter.charCodeAt(0);
  });
};

const ROOT = bytesOfName('Root');
const DECODE_PARMS = bytesOfName('DecodeParms');
const OBJECT_STREAM = bytesOfName('ObjStm');
const REFERENCE = bytesOfName('R');

/** Where the next name starts, or -1. A search is slow to start, so it isn't used for one name right after another. */
const nextName = (bytes: Uint8Array, offset: number) => {
  return bytes[offset] === 0x2f ? offset : bytes.indexOf(0x2f, offset);
};

/** Where a name at an offset ends, or undefined when there is another name. A name may spell its letters as #52. */
const afterName = (bytes: Uint8Array, offset: number, name: number[]) => {
  let at = offset;

  for (const letter of name) {
    if (bytes[at] === letter) {
      at++;
    } else if (bytes[at] === 0x23 && hexDigit(bytes[at + 1]) * 16 + hexDigit(bytes[at + 2]) === letter) {
      at += 3;
    } else {
      return undefined;
    }
  }

  return at >= bytes.length || ENDS_WORD[bytes[at]] ? at : undefined;
};

/**
 * Bytes that reading one reference counts for, besides its length, what a short file may use on top of its own length, and how many
 * bytes after a number may show for free that it starts no reference. Only comments and long gaps take more.
 */
const KEY_READ = { reference: 50, spare: 1024 * 1024, unread: 32 };

/** The bytes the words of a reference can start with. */
const REFERENCE_STARTS = ['0123456789+-.', '0123456789+-.', 'R'].map((bytes) => {
  return new Set(bytesOfName(bytes));
});

/** The object a reference at an offset leads to, or null when there is none, and what reading it counts for. */
const readReference = (bytes: Uint8Array, offset: number) => {
  let at = offset;

  for (const starts of REFERENCE_STARTS) {
    const { end, start } = wordRange(bytes, at);

    if (!starts.has(bytes[start])) {
      return { cost: end - offset, named: null };
    }

    at = end;
  }

  return { cost: at - offset + KEY_READ.reference, named: referencedNumber(bytes, offset) };
};

/**
 * Whether what any key with a name leads to passes a test, from an offset on, wherever it is. The test gets the number of the object
 * it refers to, or null when it isn't a reference. Many such names, or long comments after them, could make this take much longer
 * than a pass over the file, so past a limit it says yes.
 */
const someKey = (bytes: Uint8Array, name: number[], from: number, test: (objectNumber: number | null) => boolean) => {
  let remaining = bytes.length + KEY_READ.spare;

  for (let at = nextName(bytes, from); at !== -1; at = nextName(bytes, at + 1)) {
    const end = afterName(bytes, at + 1, name);

    if (end !== undefined) {
      const { cost, named } = readReference(bytes, end);

      remaining -= cost;

      if (remaining < 0 || test(named)) {
        return true;
      }
    }
  }

  return false;
};

/** How many times the bytes have the name of an object stream's /Type, wherever it is. */
export const countObjectStreamNames = (bytes: Uint8Array) => {
  let count = 0;

  for (let at = nextName(bytes, 0); at !== -1; at = nextName(bytes, at + 1)) {
    count += afterName(bytes, at + 1, OBJECT_STREAM) === undefined ? 0 : 1;
  }

  return count;
};

const isWord = (bytes: Uint8Array, { end, start }: { end: number; start: number }, word: number[]) => {
  return (
    end - start === word.length &&
    word.every((byte, index) => {
      return bytes[start + index] === byte;
    })
  );
};

const [OBJ, TRAILER, END_OBJECT, STREAM, ...VALUES] = ['obj', 'trailer', 'endobj', 'stream', 'true', 'false', 'null'].map(bytesOfName);

const ROOT_KEY = bytesOfName('/Root');

/** Whether the bytes before an offset, without the space there, end in a word. */
const comesAfter = (bytes: Uint8Array, offset: number, word: number[]) => {
  let end = offset;

  while (end > 0 && isSpace(bytes[end - 1])) {
    end--;
  }

  return isWord(bytes, { end, start: end - word.length }, word);
};

/** What reading a number counts for, whether a reference starts there or not. */
const readingCost = ({ cost, named }: ReturnType<typeof readReference>) => {
  return named === null ? Math.max(0, cost - KEY_READ.unread) : cost;
};

/** Where PDFium may start to read an object: after any "obj" or "trailer", as an entry can point into a string or a comment. */
const objectStarts = function* (bytes: Uint8Array) {
  for (let at = 1; at < bytes.length; at++) {
    if ((bytes[at] === OBJ[0] || bytes[at] === TRAILER[0]) && ENDS_WORD[bytes[at - 1]]) {
      const word = wordRange(bytes, at);

      if (isWord(bytes, word, OBJ) || isWord(bytes, word, TRAILER)) {
        yield word.end;
      }
    }
  }
};

/** Where the literal string whose content starts at an offset ends. */
const literalEnd = (bytes: Uint8Array, offset: number) => {
  let depth = 1;
  let at = offset;

  for (; at < bytes.length && depth > 0; at++) {
    if (bytes[at] === 0x5c) {
      at++;
    } else if (bytes[at] === 0x28) {
      depth++;
    } else if (bytes[at] === 0x29) {
      depth--;
    }
  }

  return at;
};

type Token = '[' | ']' | '<<' | '>>' | 'name' | 'number' | 'value' | 'endobj' | 'stream' | 'word';

interface TokenRead {
  end: number;
  token: Token;
}

const isNumber = (bytes: Uint8Array, { end, start }: { end: number; start: number }) => {
  for (let at = start; at < end; at++) {
    if (!REFERENCE_STARTS[0].has(bytes[at])) {
      return false;
    }
  }

  return true;
};

const KEYWORDS: [number[], Token][] = [
  [END_OBJECT, 'endobj'],
  [STREAM, 'stream'],
  ...VALUES.map((value): [number[], Token] => {
    return [value, 'value'];
  }),
];

/**
 * The word at an offset. The R of a reference is a value, and comes after at least two numbers. A look ahead from every number would
 * take much longer.
 */
const plainToken = (bytes: Uint8Array, start: number, numbers: number): TokenRead => {
  const word = wordRange(bytes, start);

  if (isNumber(bytes, word)) {
    return { end: word.end, token: 'number' };
  }

  if (numbers > 1 && isWord(bytes, word, REFERENCE)) {
    return { end: word.end, token: 'value' };
  }

  const keyword = KEYWORDS.find(([text]) => {
    return isWord(bytes, word, text);
  });

  return { end: word.end, token: keyword?.[1] ?? 'word' };
};

const hexEnd = (bytes: Uint8Array, offset: number) => {
  const close = bytes.indexOf(0x3e, offset);

  return close === -1 ? bytes.length : close + 1;
};

/** The string that starts at a delimiter, or the delimiter on its own. Where a dictionary has a key, PDFium doesn't read a string. */
const stringToken = (bytes: Uint8Array, start: number, atKey: boolean): TokenRead => {
  const one = bytes[start];

  if (atKey || (one !== 0x28 && one !== 0x3c)) {
    return { end: start + 1, token: 'word' };
  }

  return { end: one === 0x28 ? literalEnd(bytes, start + 1) : hexEnd(bytes, start + 1), token: 'value' };
};

/** The token that starts with a delimiter, as PDFium splits it. */
const delimiterToken = (bytes: Uint8Array, start: number, atKey: boolean): TokenRead => {
  const one = bytes[start];

  if (one === 0x5b || one === 0x5d) {
    return { end: start + 1, token: one === 0x5b ? '[' : ']' };
  }

  if (one === 0x2f) {
    return { end: regularEnd(bytes, start + 1), token: 'name' };
  }

  if ((one === 0x3c || one === 0x3e) && bytes[start + 1] === one) {
    return { end: start + 2, token: one === 0x3c ? '<<' : '>>' };
  }

  return stringToken(bytes, start, atKey);
};

/** What PDFium is reading: the items of an array, or a key, a value or the /Root of a dictionary. */
type Reading = 'item' | 'key' | 'value' | 'root';

/**
 * Changes what is open for a token PDFium reads where a dictionary has a key, and says whether it reads the token again. It passes
 * over anything but a name.
 */
const takeKey = (open: Reading[], token: Token, isRoot: boolean) => {
  if (token === '>>' || token === 'endobj') {
    open.pop();
  } else if (token === 'name') {
    open[open.length - 1] = isRoot ? 'root' : 'value';
  }

  return token === 'endobj';
};

/**
 * Changes what is open for a token PDFium reads as a value, and says whether it reads the token again. One that isn't a value ends an
 * array, but not a dictionary.
 */
const takeValue = (open: Reading[], token: Token) => {
  const last = open.length - 1;
  const inDictionary = last >= 0 && open[last] !== 'item';

  if (inDictionary) {
    open[last] = 'key';
  }

  if (token === '[' || token === '<<') {
    open.push(token === '[' ? 'item' : 'key');
  } else if (!inDictionary && !isValueToken(token)) {
    open.pop();
  }

  return token === '>>';
};

/** Changes what is open for a token PDFium reads, and says whether it reads the token again. */
const takeToken = (open: Reading[], token: Token, isRoot: () => boolean) => {
  return open.at(-1) === 'key' ? takeKey(open, token, token === 'name' && isRoot()) : takeValue(open, token);
};

/** PDFium reads no value nested deeper than this. */
const MAX_NESTED = 64;

/** Reads one token after another, and keeps count of the numbers right before each. */
const tokenReader = (bytes: Uint8Array) => {
  let numbers = 0;

  return (start: number, reading?: Reading) => {
    const read = isDelimiter(bytes[start]) ? delimiterToken(bytes, start, reading === 'key') : plainToken(bytes, start, numbers);

    numbers = read.token === 'number' ? numbers + 1 : 0;

    return read;
  };
};

/** Whether a token is a value on its own. */
const isValueToken = (token: Token) => {
  return token === 'number' || token === 'name' || token === 'value';
};

/** What opens the array or dictionary a token closes. */
const OPENERS: Partial<Record<Token, Token>> = { '>>': '<<', ']': '[' };

/** What an object is like after a token: still open, ended by its "endobj", or no longer clear. */
type WalkState = 'open' | 'ended' | 'unclear';

/** Changes what is open for a token of an object whose arrays and dictionaries all have to close, and gives the state after it. */
const walkToken = (open: Token[], token: Token): WalkState => {
  if (token === '[' || token === '<<') {
    open.push(token);

    return open.length > MAX_NESTED ? 'unclear' : 'open';
  }

  if (token === 'endobj' && !open.length) {
    return 'ended';
  }

  const opener = OPENERS[token];
  const isExpected = opener ? open.pop() === opener : isValueToken(token);

  return isExpected ? 'open' : 'unclear';
};

/** Where the value of the object at an offset starts, after its header. */
const afterHeader = (bytes: Uint8Array, offset: number) => {
  return wordRange(bytes, wordRange(bytes, wordRange(bytes, offset).end).end).end;
};

/**
 * Follows the syntax of the object at an offset, only as far as it is asked to. What it gives reads on to a limit, and says how far that
 * is and the state there. It is "unclear" after syntax that PDFium may take for an end elsewhere, or a stream.
 */
export const objectWalk = (bytes: Uint8Array, offset: number, value = afterHeader(bytes, offset)) => {
  const open: Token[] = [];
  let at = value;
  let state: WalkState = 'open';
  const readToken = tokenReader(bytes);

  return (limit: number) => {
    while (state === 'open' && at < limit) {
      const start = tokenStart(bytes, at);
      const { end, token }: TokenRead = start < bytes.length ? readToken(start) : { end: start, token: 'word' };

      state = walkToken(open, token);
      at = end;
    }

    return { at, state };
  };
};

/** The bytes that can start a token that matters where a dictionary has a key: a name, ">>", a comment, "endobj" or "stream". */
const KEY_STOPS = Uint8Array.from({ length: 256 }, (_, byte) => {
  return Number(bytesOfName('/>%es').includes(byte));
});

/** Where the next token that matters may start, or the limit, from the start of a token where a dictionary has a key. */
const nextKeyStop = (bytes: Uint8Array, start: number, limit: number) => {
  let at = start;

  while (at < limit && !(KEY_STOPS[bytes[at]] && (at === start || isDelimiter(bytes[at]) || ENDS_WORD[bytes[at - 1]]))) {
    at++;
  }

  return at;
};

/** The start of the space-separated text that has the byte before an offset, but no less than `from`. */
const afterSpace = (bytes: Uint8Array, from: number, offset: number) => {
  let at = offset;

  while (at > from && !isSpace(bytes[at - 1])) {
    at--;
  }

  return at;
};

/** What may still be read. Many starts can lead to the same bytes, so a small file could take much longer than a pass over it. */
export const readBudget = () => {
  let remaining = KEY_READ.spare;

  return {
    /** Allows for a pass over a number of bytes. */
    allow: (count: number) => {
      remaining += count;
    },
    /** How many bytes may still be read. */
    left: () => {
      return Math.max(0, remaining);
    },
    /** Counts bytes read, and says whether there may be more. */
    spend: (count: number) => {
      remaining -= count;

      return remaining >= 0;
    },
  };
};

type ReadBudget = ReturnType<typeof readBudget>;

/**
 * Passes over what PDFium ignores where a dictionary has a key, without splitting it into tokens. It counts the same bytes. The token
 * that takes the budget past its end is left to read as any other, so what remains of the budget is the same too.
 */
const keySkipper = (bytes: Uint8Array, budget: ReadBudget) => {
  let isWithinBudget = true;

  return (start: number, depth: number) => {
    // Past the deepest level PDFium stops at the next token, whatever that is.
    if (!isWithinBudget || depth > MAX_NESTED) {
      return start;
    }

    const limit = Math.min(bytes.length, start + budget.left());
    const stop = nextKeyStop(bytes, start, limit);

    isWithinBudget = stop < limit || limit === bytes.length;

    const end = isWithinBudget ? stop : afterSpace(bytes, start, stop);

    budget.spend(end - start);

    return end;
  };
};

/** Whether what PDFium reads next isn't clear: it stops at a depth, and passes over the data of a stream inside another object. */
const isUnclear = (open: Reading[], token: Token) => {
  return open.length > MAX_NESTED || (open.length > 0 && token === 'stream');
};

/** References that may lead PDFium to a numbered object: those that do, by the number, and the places of those yet to be settled. */
interface References {
  found: Set<number>;
  places: Map<number, number>;
}

/** Counts the reference at a place, if there is one, when PDFium takes it for an item of an array or a value besides a /Root. */
const settle = ({ found, places }: References, place: number, reading: Reading | undefined) => {
  const named = reading === 'item' || reading === 'value' ? places.get(place) : undefined;

  if (named !== undefined) {
    found.add(named);
  }
};

/**
 * Settles the references that PDFium takes for an item of an array, or for a value of a dictionary besides its /Root, when it reads the
 * object at an offset. It ends an array at any word that isn't a value, and goes on in the one around it. Gives false when that
 * isn't clear, and past the budget.
 */
const settleValues = (bytes: Uint8Array, offset: number, references: References, budget: ReadBudget) => {
  const readToken = tokenReader(bytes);
  const skipToKey = keySkipper(bytes, budget);
  const open: Reading[] = [];
  let at = offset;

  do {
    const reading = open[open.length - 1] as Reading | undefined;

    at = reading === 'key' ? skipToKey(at, open.length) : at;

    const start = tokenStart(bytes, at);

    if (start >= bytes.length) {
      return budget.spend(start - at);
    }

    const { end, token } = readToken(start, reading);

    if (token === 'number') {
      settle(references, start, reading);
    }

    if (!budget.spend(end - at) || isUnclear(open, token)) {
      return false;
    }

    const again = takeToken(open, token, () => {
      return afterName(bytes, start + 1, ROOT) !== undefined;
    });

    at = again ? start : end;
  } while (open.length);

  return true;
};

/** A stretch shorter than this saves less than it takes to find, so the next is looked for only after `pause` bytes. */
const QUIET = { pause: 1024, shortest: 64 };

/** The furthest apart that words may end for three of them, the most a reference has, to take no more bytes than are free. */
const SHORT_WORD = Math.floor(KEY_READ.unread / REFERENCE_STARTS.length);

/** Where the next "R" or comment is. In V8 14.6 (Node 26), one loop for both takes less time than an `indexOf` for each. */
const nextReferenceOrComment = (bytes: Uint8Array, offset: number) => {
  let at = offset;

  while (at < bytes.length && bytes[at] !== 0x52 && bytes[at] !== 0x25) {
    at++;
  }

  return at;
};

/** Where the last word that ends within a few bytes after an offset ends, or undefined when none does. */
const shortWordEnd = (bytes: Uint8Array, offset: number, limit: number) => {
  for (let at = Math.min(offset + SHORT_WORD, limit - 1); at > offset; at--) {
    if (ENDS_WORD[bytes[at]] && !ENDS_WORD[bytes[at - 1]]) {
      return at;
    }
  }

  return undefined;
};

/**
 * Passes over stretches where no number can start a reference, without reading each number: they have no "R", and no comment or long
 * word or gap that would make reading one count for anything. It gives where the stretch at an offset ends, or the same offset.
 */
const quietSkipper = (bytes: Uint8Array, budget: ReadBudget) => {
  let limit = -1;
  // A budget that is already overspent ends at the first of the numbers, even in a quiet stretch.
  let next = budget.spend(0) ? 0 : bytes.length;

  return (offset: number) => {
    if (offset < next) {
      return offset;
    }

    // The offsets only go up, so no byte is searched twice.
    limit = limit < offset ? nextReferenceOrComment(bytes, offset) : limit;

    // Three words that end in the stretch have to follow a number in it.
    let end = offset;
    let second = offset;
    let third = offset;

    for (let word = shortWordEnd(bytes, third, limit); word !== undefined; word = shortWordEnd(bytes, third, limit)) {
      end = second;
      second = third;
      third = word;
    }

    next = end - offset < QUIET.shortest ? offset + QUIET.pause : Math.min(third + SHORT_WORD, limit) + 1;

    return end;
  };
};

/** Where the objects packed in some bytes start, if any are, and whether PDFium follows an object that is only a reference. */
interface ObjectPlaces {
  isFollowed: () => boolean;
  starts: Set<number>;
}

/**
 * The references to the numbered objects, or null past the budget. One after /Root, or that is all an object has, is left to settle, as
 * the word before it may be something else.
 */
const referencesTo = (bytes: Uint8Array, objectNumbers: Set<number>, { isFollowed, starts }: ObjectPlaces, budget: ReadBudget) => {
  const references: References = { found: new Set(), places: new Map() };

  const isValue = (at: number) => {
    return starts.has(at) || comesAfter(bytes, at, OBJ) ? isFollowed() : !comesAfter(bytes, at, ROOT_KEY);
  };

  /** The number at an offset, when it is one to look for that isn't found yet. */
  const wantedAt = (at: number) => {
    const first = mayStartNumber(bytes, at) ? leadingNumber(bytes, at) : undefined;

    return first !== undefined && objectNumbers.has(first) && !references.found.has(first) ? first : undefined;
  };

  const quietEnd = quietSkipper(bytes, budget);

  for (let at = 0; at < bytes.length && references.found.size < objectNumbers.size; at++) {
    const first = wantedAt(at);

    if (first === undefined) {
      continue;
    }

    const end = quietEnd(at);

    if (end > at) {
      at = end - 1;
      continue;
    }

    const reference = readReference(bytes, at);

    if (!budget.spend(readingCost(reference))) {
      return null;
    }

    if (reference.named === first) {
      if (isValue(at)) {
        references.found.add(first);
      } else {
        references.places.set(at, first);
      }
    }
  }

  return references;
};

/** Settles the references in every object PDFium may read from one of the offsets. What isn't clear counts as found. */
const settleAll = (bytes: Uint8Array, starts: Iterable<number>, { found, places }: References, budget: ReadBudget) => {
  // Those to a number that is found already make no difference.
  const open = new Map(
    [...places].filter(([, objectNumber]) => {
      return !found.has(objectNumber);
    })
  );
  const numbers = new Set(open.values());
  const last = [...open.keys()].at(-1) ?? -1;
  const settled = new Set<number>();

  for (const start of starts) {
    if (start > last || settled.size === numbers.size) {
      break;
    }

    if (!settleValues(bytes, start, { found: settled, places: open }, budget)) {
      return new Set([...found, ...numbers]);
    }
  }

  return new Set([...found, ...settled]);
};

/** Where the first token of each object packed in the bytes starts, or null past the budget. */
const packedStarts = (bytes: Uint8Array, packed: number[], budget: ReadBudget) => {
  const starts = new Set<number>();

  for (const offset of packed) {
    const start = tokenStart(bytes, offset);

    if (!budget.spend(start - offset)) {
      return null;
    }

    starts.add(start);
  }

  return starts;
};

/**
 * Whether PDFium follows an object that is only a reference one step further while it loads the cross-references. It does so for a
 * /DecodeParms that is a reference to such an object, and for no other key.
 */
export const followsReferences = (bytes: Uint8Array) => {
  return someKey(bytes, DECODE_PARMS, 0, (named) => {
    return named !== null;
  });
};

/**
 * Which of the numbered objects PDFium may look up through a reference while it loads the cross-references, going by any reference
 * wherever it is in the bytes. A /Root in a dictionary doesn't count, and an object that is only a reference counts when
 * `isFollowed` says so. `packed` has the offsets where the objects start in the data of an object stream. Past the budget it gives
 * them all.
 */
export const referencedNumbers = (
  bytes: Uint8Array,
  objectNumbers: Set<number>,
  { budget = readBudget(), isFollowed, packed }: { budget?: ReadBudget; isFollowed: () => boolean; packed?: number[] }
) => {
  // One pass looks for the references, and one reads the objects.
  budget.allow(2 * bytes.length);

  const starts = packedStarts(bytes, packed ?? [], budget);
  const references = starts && referencesTo(bytes, objectNumbers, { isFollowed, starts }, budget);

  return references ? settleAll(bytes, packed ? [...starts].toSorted(ascending) : objectStarts(bytes), references, budget) : objectNumbers;
};

/** Whether a /Root anywhere in the bytes refers to an object other than the numbered one. */
export const namesOtherRoot = (bytes: Uint8Array, objectNumber: number) => {
  return someKey(bytes, ROOT, 0, (named) => {
    return named !== null && named !== objectNumber;
  });
};

/**
 * Whether a /Root after the trailer at an offset could change the catalogue PDFium reads from that of the trailer, which names
 * the numbered object, or none when the number is null.
 */
export const hasLaterRoot = (bytes: Uint8Array, offset: number, objectNumber: number | null) => {
  return someKey(bytes, ROOT, offset, (named) => {
    return named !== objectNumber;
  });
};

/** What ends an object packed in an object stream when it is read as one that isn't. */
const PACKED_END = bytesOfName('\nendobj');

/** The numbers /Length references lead to, by object number, for each parsed file. */
const knownLengths = new WeakMap<ParsedDocument, Map<number, number | null>>();

/**
 * Resolves /Length references, reading each object number once. The engine keeps objects by number and generation, so
 * references that differ only in generation would parse one object again each time.
 */
export const lengthResolver = function lengthResolver(parsed: ParsedDocument) {
  const lengths = knownLengths.get(parsed) ?? new Map<number, number | null>();

  knownLengths.set(parsed, lengths);

  return (ref: Parameters<ParsedDocument['getObject']>[0]) => {
    const known = lengths.get(ref.objectNumber);

    if (known !== undefined) {
      return known;
    }

    // An object that fails to parse gives no length either, and setting it first keeps it from being read again.
    lengths.set(ref.objectNumber, null);

    const object = parsed.getObject(ref);
    const length = object?.type === 'number' ? object.value : null;

    lengths.set(ref.objectNumber, length);

    return length;
  };
};

const withoutSpaceAround = (bytes: Uint8Array) => {
  let start = 0;
  let end = bytes.length;

  while (start < end && isSpace(bytes[start])) {
    start++;
  }

  while (end > start && isSpace(bytes[end - 1])) {
    end--;
  }

  return bytes.subarray(start, end);
};

/** The offset past a string in parentheses, which may hold others. A backslash escapes the next byte. */
const stringEnd = (bytes: Uint8Array, offset: number) => {
  let at = offset;
  let depth = 0;

  do {
    if (bytes[at] === 0x5c) {
      at++;
    } else if (bytes[at] === 0x28) {
      depth++;
    } else if (bytes[at] === 0x29) {
      depth--;
    }

    at++;
  } while (depth > 0 && at < bytes.length);

  return at;
};

/** Where a name ends, or undefined when the two parsers may read it differently. */
const nameEnd = (bytes: Uint8Array, offset: number) => {
  const { end, start, text } = wordAt(bytes, offset + 1);

  return start === offset + 1 && /^([!-"$-~]|#[\da-f]{2})+$/i.test(text) ? end : undefined;
};

const PLAIN_WORD = /^([+-]?(\d{1,9}(\.\d*)?|\.\d+)|true|false|null|obj|endobj|R)$/;

const unknownEnd = () => {
  return undefined;
};

/** Where a token ends by the byte it starts with, or undefined when the two parsers may read it differently. */
const TOKEN_ENDS = new Map<number, (bytes: Uint8Array, offset: number) => number | undefined>([
  [0x80, unknownEnd],
  [0xff, unknownEnd],
  [0x7b, unknownEnd],
  [0x7d, unknownEnd],
  [0x25, commentEnd],
  [0x28, stringEnd],
  [0x2f, nameEnd],
  [
    0x3c,
    (bytes, offset) => {
      return bytes[offset + 1] === 0x3c ? offset + 2 : bytes.indexOf(0x3e, offset) + 1 || undefined;
    },
  ],
]);

/** Where the token at an offset ends, or undefined when the two parsers may read it differently. */
const plainTokenEnd = (bytes: Uint8Array, offset: number) => {
  const endOf = TOKEN_ENDS.get(bytes[offset]);

  if (typeof endOf === 'function') {
    return endOf(bytes, offset);
  }

  if (isSpace(bytes[offset]) || isDelimiter(bytes[offset])) {
    return offset + 1;
  }

  const { end, text } = wordAt(bytes, offset);

  return PLAIN_WORD.test(text) ? end : undefined;
};

/**
 * Whether PDFium certainly reads an object's bytes as the parser does: every token is an ordinary one. The two differ on
 * tokens such as `5 0R` and `--1`, and PDFium also splits tokens at 0x80, 0xFF and braces. Both read any byte alike inside a
 * string, where UTF-16 text often has those, and in a comment.
 */
export const readsAlike = (bytes: Uint8Array) => {
  let at: number | undefined = 0;

  while (at !== undefined && at < bytes.length) {
    at = plainTokenEnd(bytes, at);
  }

  return at !== undefined;
};

/**
 * Whether the inspector reads the object at an offset exactly as PDFium does: it parses without recovery, and has no bytes the
 * two split differently.
 */
const parsesCleanly = (bytes: Uint8Array, start: number, lengthOf: ReturnType<typeof lengthResolver>) => {
  try {
    const { end } = inspectionReadIndirect(bytes, start, lengthOf);

    return end !== undefined && readsAlike(bytes.subarray(start, end));
  } catch {
    return false;
  }
};

/** Where an object is in an object stream, or undefined when PDFium finds another object at that index. */
export const packedIn = (
  stream: Parameters<typeof inspectionCompressedLocation>[0],
  index: number,
  objectNumber: number,
  maxBytes?: number
) => {
  const location = inspectionCompressedLocation(stream, index, objectNumber, maxBytes);

  return location?.shifted ? undefined : location;
};

/** The value of an object packed in an object stream, from its bytes, or null when it doesn't parse. */
export const packedValue = (parsed: ParsedDocument, objectNumber: number, body: Uint8Array) => {
  const header = `${objectNumber} 0 obj\n`;
  const bytes = new Uint8Array(header.length + body.length + PACKED_END.length);

  bytes.set(bytesOfName(header));
  bytes.set(body, header.length);
  bytes.set(PACKED_END, header.length + body.length);

  try {
    return inspectionReadIndirect(bytes, 0, lengthResolver(parsed)).value;
  } catch {
    return null;
  }
};

/** Where an object packed in an object stream is, or undefined when PDFium finds another object at that index. */
export const packedLocation = (parsed: ParsedDocument, objectNumber: number, streamNumber: number, index: number, maxBytes?: number) => {
  try {
    const stream = parsed.getObject(PdfRef.of(streamNumber, 0)) ?? undefined;

    return isStream(stream) ? packedIn(stream, index, objectNumber, maxBytes) : undefined;
  } catch {
    return undefined;
  }
};

/**
 * Reads numbered objects at offsets a file gives, up to a total of `limit` bytes. Many entries can point at one large object or
 * one long run of whitespace, so every byte read counts, and the header is checked before the object is parsed. Malformed
 * syntax is read leniently, as PDFium does. An object longer than `maxObject` bytes counts as one the inspector can't read, as a value
 * can take many times its size in memory.
 */
export const numberedObjectReader = function numberedObjectReader(
  bytes: Uint8Array,
  parsed: ParsedDocument,
  limit = Infinity,
  maxObject = Infinity
) {
  const lengthOf = lengthResolver(parsed);
  /** Where the objects that were parsed start. */
  const complete = new Set<number>();
  let remaining = limit;

  /** The bytes that an object at an offset may be read from. */
  const readable = (start: number) => {
    return start + maxObject < bytes.length ? bytes.subarray(0, start + maxObject) : bytes;
  };

  const parse = (start: number) => {
    const progress = { scanned: 0 };
    const part = readable(start);

    try {
      const object = inspectionReadIndirect(part, start, lengthOf, progress);

      // A string or dictionary that never closes takes in the rest of the file, and PDFium may then read no object.
      if (object.end === undefined && start + progress.scanned >= part.length) {
        return undefined;
      }

      complete.add(start);

      return object;
    } catch {
      return undefined;
    } finally {
      remaining -= progress.scanned;
    }
  };

  /** The header of the object PDFium reads at an offset, or undefined when it reads none there. It reads nothing at offset 0. */
  const locate = (offset: number, objectNumber: number) => {
    const { header, reached } = offset > 0 ? headerAt(bytes, offset) : { reached: offset };

    remaining -= reached - offset;

    if (header?.number !== objectNumber) {
      return undefined;
    }

    const value = startsValue(bytes, header.end);

    remaining -= value.reached - header.end;

    return value.starts ? header : undefined;
  };

  return {
    /** Whether the limit is used up, so there may be more to check than was read. */
    exhausted: () => {
      return remaining < 0;
    },
    /** Whether PDFium reads an object with this number at the offset. */
    holds: (offset: number, objectNumber: number) => {
      return locate(offset, objectNumber) !== undefined;
    },
    /** Whether `read` gives the object at the offset exactly as PDFium reads it. Call it for an object `read` gave a value for. */
    isExact: (offset: number, objectNumber: number) => {
      const header = locate(offset, objectNumber);

      return (
        header !== undefined &&
        (complete.has(header.start) || parse(header.start) !== undefined) &&
        parsesCleanly(readable(header.start), header.start, lengthOf)
      );
    },
    /** What PDFium takes the object at the offset for, or undefined when it reads no object with this number there. */
    kind: (offset: number, objectNumber: number) => {
      const header = locate(offset, objectNumber);

      return header && valueKind(bytes, header.end);
    },
    /** The object at the offset, or undefined when PDFium reads no object with this number there. */
    read: (offset: number, objectNumber: number): NumberedObject | undefined => {
      const header = locate(offset, objectNumber);

      if (!header) {
        return undefined;
      }

      const object = parse(header.start);

      return {
        header: bytes.subarray(header.start, header.end),
        ...(object && { value: object.value }),
        ...(object?.stop === undefined ? {} : { body: withoutSpaceAround(bytes.subarray(header.end, object.stop)) }),
      };
    },
    /** The number of the object that a reference at the offset leads to, or null when no such object there is a reference. */
    referenced: (offset: number, objectNumber: number) => {
      const header = locate(offset, objectNumber);

      return header ? referencedNumber(bytes, header.end) : null;
    },
    /** Counts bytes read elsewhere for the same check, such as from an object stream. */
    spend: (count: number) => {
      remaining -= count;
    },
    /** Where the syntax at an offset starts, past whitespace, so two offsets can be compared. */
    start: (offset: number) => {
      let at = offset;

      while (at < bytes.length && isSpace(bytes[at])) {
        at++;
      }

      remaining -= at - offset;

      return at;
    },
  };
};
