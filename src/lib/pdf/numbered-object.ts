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

/** The next word, which ends at whitespace or a delimiter, and is empty when a delimiter comes first. */
const wordAt = (bytes: Uint8Array, offset: number) => {
  const start = tokenStart(bytes, offset);
  let end = start;

  while (end < bytes.length && !isSpace(bytes[end]) && !isDelimiter(bytes[end])) {
    end++;
  }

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

/** Where an object packed in an object stream is, or undefined when PDFium finds another object at that index. */
export const packedLocation = (parsed: ParsedDocument, objectNumber: number, streamNumber: number, index: number) => {
  try {
    const stream = parsed.getObject(PdfRef.of(streamNumber, 0)) ?? undefined;

    const location = isStream(stream) ? inspectionCompressedLocation(stream, index, objectNumber) : undefined;

    return location?.shifted ? undefined : location;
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
