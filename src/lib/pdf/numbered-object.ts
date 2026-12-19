import type { PdfObject } from '@libpdf/core';
import type { ParsedDocument } from 'pdf-internals-viewer/inspection';

import { inspectionReadIndirect } from 'pdf-internals-viewer/inspection';

/** The numbered object at an offset: its value, and its bytes after "N G obj" when its end is known. */
export interface NumberedObject {
  value: PdfObject;
  header: Uint8Array;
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

/** The "N G obj" at an offset, or undefined when there is none. */
const headerAt = (bytes: Uint8Array, offset: number) => {
  const start = tokenStart(bytes, offset);
  const number = integerAt(bytes, start);
  const generation = number && integerAt(bytes, tokenStart(bytes, number.end));
  const keyword = generation && tokenStart(bytes, generation.end);

  return number && keyword !== undefined && String.fromCharCode(...bytes.subarray(keyword, keyword + 3)) === 'obj'
    ? { end: keyword + 3, number: number.value, start }
    : undefined;
};

/**
 * Reads numbered objects at offsets a file gives, up to a total of `limit` bytes. Many entries can point at one large object, so
 * the header is checked before the object is parsed, and an object that doesn't parse counts up to the end of the file.
 */
export const numberedObjectReader = function numberedObjectReader(bytes: Uint8Array, parsed: ParsedDocument, limit = Infinity) {
  let remaining = limit;

  const lengthOf = (ref: Parameters<ParsedDocument['getObject']>[0]) => {
    const length = parsed.getObject(ref);

    return length?.type === 'number' ? length.value : null;
  };

  return {
    /** Whether the limit is used up, so what was read since may be all there is to check. */
    exhausted: () => {
      return remaining < 0;
    },
    /** The object at the offset, or undefined when it has another number or doesn't parse. */
    read: (offset: number, objectNumber: number): NumberedObject | undefined => {
      const header = headerAt(bytes, offset);

      if (header?.number !== objectNumber) {
        remaining -= (header?.end ?? offset) - offset;

        return undefined;
      }

      try {
        const { end, value } = inspectionReadIndirect(bytes, header.start, lengthOf);

        remaining -= (end ?? bytes.length) - offset;

        return {
          header: bytes.subarray(header.start, header.end),
          value,
          ...(end === undefined ? {} : { body: bytes.subarray(header.end, end) }),
        };
      } catch {
        remaining -= bytes.length - offset;

        return undefined;
      }
    },
  };
};
