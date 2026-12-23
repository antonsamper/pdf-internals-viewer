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
const isSpace = (byte: number) => {
  return [0, 9, 10, 12, 13, 32, 0x80, 0xff].includes(byte);
};

const isDelimiter = (byte: number) => {
  return '()<>[]{}/%'.includes(String.fromCharCode(byte));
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
const ENDS_WORD = Array.from({ length: 256 }, (_, byte) => {
  return isSpace(byte) || isDelimiter(byte);
});

/** Where the next word starts and ends. It ends at whitespace or a delimiter, and is empty when a delimiter comes first. */
const wordRange = (bytes: Uint8Array, offset: number) => {
  const start = tokenStart(bytes, offset);
  let end = start;

  while (end < bytes.length && !ENDS_WORD[bytes[end]]) {
    end++;
  }

  return { end, start };
};

const wordAt = (bytes: Uint8Array, offset: number) => {
  const { end, start } = wordRange(bytes, offset);

  // PDFium keeps the first 256 bytes of a word.
  return { end, start, text: String.fromCharCode(...bytes.subarray(start, Math.min(end, start + 256))) };
};

/** PDFium counts any run of digits, signs and points as a number, and reads an object number from the digits it starts with. */
const integerOf = (text: string) => {
  return /^[\d+\-.]+$/.test(text) ? Number.parseInt(/^\+?\d+/.exec(text)?.[0] ?? '0', 10) : undefined;
};

/** The "N G obj" at an offset, if there is one, and how far the bytes were read to find out. */
const headerAt = (bytes: Uint8Array, offset: number) => {
  const number = wordAt(bytes, offset);
  const generation = wordAt(bytes, number.end);
  const keyword = wordAt(bytes, generation.end);
  const value = integerOf(number.text);

  return value !== undefined && integerOf(generation.text) !== undefined && keyword.text === 'obj'
    ? { header: { end: keyword.end, number: value, start: number.start }, reached: keyword.end }
    : { reached: keyword.end };
};

/** Whether the file starts with its header. PDFium counts offsets from the header, and the inspector from the start of the file. */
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

/** The digits a word starts with, as a number, or undefined when it starts with something else. A plus sign may come first. */
const leadingNumber = (bytes: Uint8Array, offset: number) => {
  const start = bytes[offset] === 0x2b ? offset + 1 : offset;
  let at = start;
  let value = 0;

  while (bytes[at] >= 0x30 && bytes[at] <= 0x39) {
    value = value * 10 + bytes[at] - 0x30;
    at++;
  }

  return at === start ? undefined : value;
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
    if ((at > 0 && !ENDS_WORD[bytes[at - 1]]) || leadingNumber(bytes, at) !== objectNumber) {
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

/** Whether the file has a header for a number besides the one at an offset. */
export const hasOtherHeader = (bytes: Uint8Array, objectNumber: number, offset: number) => {
  return someHeader(bytes, objectNumber, (header) => {
    return header.offset !== offset;
  });
};

/** The value of a hexadecimal digit, or NaN for another byte. */
const hexDigit = (byte: number) => {
  return byte >= 0x30 && byte <= 0x39 ? byte - 0x30 : (byte | 0x20) >= 0x61 && (byte | 0x20) <= 0x66 ? (byte | 0x20) - 0x57 : Number.NaN;
};

const bytesOfName = (name: string) => {
  return [...name].map((letter) => {
    return letter.charCodeAt(0);
  });
};

const ROOT = bytesOfName('Root');

/** Where the name Root at an offset ends, or undefined when there is another name. A name may spell its letters as #52. */
const rootNameEnd = (bytes: Uint8Array, offset: number) => {
  let at = offset;

  for (const letter of ROOT) {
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
 * Bytes that reading one reference counts for, besides its length, and what a short file may use on top of its own length.
 */
const KEY_READ = { reference: 50, spare: 1024 * 1024 };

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
 * Whether what any /Root from an offset on leads to passes a test, in or out of a trailer. The test gets the number of the object
 * it refers to, or null when it isn't a reference. Many such names, or long comments after them, could make this take much longer
 * than a pass over the file, so past a limit it says yes.
 */
const someRoot = (bytes: Uint8Array, from: number, test: (objectNumber: number | null) => boolean) => {
  let remaining = bytes.length + KEY_READ.spare;

  for (let at = bytes.indexOf(0x2f, from); at !== -1; at = bytes.indexOf(0x2f, at + 1)) {
    const end = rootNameEnd(bytes, at + 1);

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

/** What comes before a reference that PDFium doesn't look up while it loads the cross-references: a /Root, or the start of an object. */
const PASSED_OVER = ['/Root', 'obj'].map(bytesOfName);

/** Whether the bytes before an offset, without the space there, end in one of `PASSED_OVER`. */
const isPassedOver = (bytes: Uint8Array, offset: number) => {
  let end = offset;

  while (end > 0 && isSpace(bytes[end - 1])) {
    end--;
  }

  return PASSED_OVER.some((word) => {
    return word.every((byte, index) => {
      return bytes[end - word.length + index] === byte;
    });
  });
};

/**
 * Whether PDFium may look up an object through a reference while it loads the cross-references, going by any reference wherever it is in
 * the bytes. A /Root doesn't count, and neither does an object that is only a reference: PDFium doesn't follow a reference to one
 * further. Past the same limit as for a /Root it says yes.
 */
export const isReferenced = (bytes: Uint8Array, objectNumber: number) => {
  let remaining = bytes.length + KEY_READ.spare;

  for (let at = 0; at < bytes.length; at++) {
    if ((at > 0 && !ENDS_WORD[bytes[at - 1]]) || leadingNumber(bytes, at) !== objectNumber) {
      continue;
    }

    const { cost, named } = readReference(bytes, at);

    remaining -= cost;

    if (remaining < 0 || (named === objectNumber && !isPassedOver(bytes, at))) {
      return true;
    }
  }

  return false;
};

/** Whether a /Root anywhere in the bytes refers to an object other than the numbered one. */
export const namesOtherRoot = (bytes: Uint8Array, objectNumber: number) => {
  return someRoot(bytes, 0, (named) => {
    return named !== null && named !== objectNumber;
  });
};

/**
 * Whether a /Root after the trailer at an offset could change the catalogue PDFium reads from that of the trailer, which names
 * the numbered object, or none when the number is null.
 */
export const hasLaterRoot = (bytes: Uint8Array, offset: number, objectNumber: number | null) => {
  return someRoot(bytes, offset, (named) => {
    return named !== objectNumber;
  });
};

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
 * syntax is read leniently, as PDFium does.
 */
export const numberedObjectReader = function numberedObjectReader(bytes: Uint8Array, parsed: ParsedDocument, limit = Infinity) {
  const lengthOf = lengthResolver(parsed);
  let remaining = limit;

  const parse = (start: number) => {
    const progress = { scanned: 0 };

    try {
      const object = inspectionReadIndirect(bytes, start, lengthOf, progress);

      // A string or dictionary that never closes takes in the rest of the file, and PDFium may then read no object.
      return object.end === undefined && start + progress.scanned >= bytes.length ? undefined : object;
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

      return header !== undefined && parse(header.start) !== undefined && parsesCleanly(bytes, header.start, lengthOf);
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
