import type { PdfObject } from '@libpdf/core';
import type { ParsedDocument } from 'pdf-internals-viewer/inspection';

import { inspectionReadIndirect } from 'pdf-internals-viewer/inspection';

/** The numbered object at an offset. */
export interface NumberedObject {
  /** The value, or undefined when it can't be read even leniently. */
  value?: PdfObject;
  header: Uint8Array;
  /** The bytes between "N G obj" and "endobj", or what comes in its place, without the whitespace at the end. */
  body?: Uint8Array;
}

const isSpace = (byte: number) => {
  return [0, 9, 10, 12, 13, 32].includes(byte);
};

/** The offset of the next token, past whitespace and comments. */
const tokenStart = (bytes: Uint8Array, offset: number) => {
  let at = offset;
  let comment = false;

  for (; at < bytes.length; at++) {
    if (comment) {
      comment = bytes[at] !== 10 && bytes[at] !== 13;
    } else if (bytes[at] === 0x25) {
      comment = true;
    } else if (!isSpace(bytes[at])) {
      break;
    }
  }

  return at;
};

/** The unsigned integer at an offset and the offset after it, or undefined when there is none. */
const integerAt = (bytes: Uint8Array, offset: number) => {
  let at = offset;
  let value = 0;

  for (; bytes[at] >= 0x30 && bytes[at] <= 0x39; at++) {
    value = value * 10 + bytes[at] - 0x30;
  }

  return at === offset ? undefined : { end: at, value };
};

/** The "N G obj" at an offset, if there is one, and how far the bytes were read to find out. */
const headerAt = (bytes: Uint8Array, offset: number) => {
  const start = tokenStart(bytes, offset);
  const number = integerAt(bytes, start);

  if (!number) {
    return { reached: start };
  }

  const second = tokenStart(bytes, number.end);
  const generation = integerAt(bytes, second);

  if (!generation) {
    return { reached: second };
  }

  const keyword = tokenStart(bytes, generation.end);
  const end = keyword + 3;

  return String.fromCharCode(...bytes.subarray(keyword, end)) === 'obj'
    ? { header: { end, number: number.value, start }, reached: end }
    : { reached: keyword };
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

const withoutTrailingSpace = (bytes: Uint8Array) => {
  let end = bytes.length;

  while (end > 0 && isSpace(bytes[end - 1])) {
    end--;
  }

  return bytes.subarray(0, end);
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
      return inspectionReadIndirect(bytes, start, lengthOf, progress);
    } catch {
      return undefined;
    } finally {
      remaining -= progress.scanned;
    }
  };

  return {
    /** Whether the limit is used up, so there may be more to check than was read. */
    exhausted: () => {
      return remaining < 0;
    },
    /** The object at the offset, or undefined when no object with this number starts there. PDFium reads nothing at offset 0. */
    read: (offset: number, objectNumber: number): NumberedObject | undefined => {
      const { header, reached } = offset > 0 ? headerAt(bytes, offset) : { reached: offset };

      remaining -= reached - offset;

      if (header?.number !== objectNumber) {
        return undefined;
      }

      const object = parse(header.start);

      return {
        header: bytes.subarray(header.start, header.end),
        ...(object && { value: object.value }),
        ...(object?.stop === undefined ? {} : { body: withoutTrailingSpace(bytes.subarray(header.end, object.stop)) }),
      };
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
