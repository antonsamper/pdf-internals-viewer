/** Whether the end of a file is missing, going by its bytes, so it also works for a file the parser can't open. */
import type { TrailingData } from './types';

import { byteText } from './engine-objects.ts';
import { plural } from './plural.ts';
import { findHeader } from './start-xref.ts';

export interface CutOff {
  /** False when nothing shows where the file stops, so it may be a complete file that was written without its end. */
  certain: boolean;
  /** The document warning. Issues tells the two levels apart by how it starts. */
  warning: string;
}

/** The numbers of an object header at the start of a line, up to `obj`. */
const HEADER_NUMBERS = /(?:^|[\r\n])[\0\t\f ]*((\d+)[\0\t\n\f\r ]+(\d+)[\0\t\n\f\r ]+)$/;
/** Room for those numbers and the whitespace around them. */
const HEADER_BYTES = 40;
/** The dictionary of a linearised file is in its first object, and gives the size of the file as `/L`. */
const LINEARIZED_SIZE = /\/Linearized\b[^>]*?\/L\s+(\d+)/;
const FIRST_OBJECT_BYTES = 1024;

/** Whether a digit and whitespace come right before an offset. It rules out most other uses of `obj` without decoding any bytes. */
const followsNumber = (bytes: Uint8Array, offset: number) => {
  let end = offset;

  while (bytes[end - 1] <= 0x20) {
    end--;
  }

  return end < offset && bytes[end - 1] >= 0x30 && bytes[end - 1] <= 0x39;
};

/** The last object that starts at or after an offset. */
export const lastObject = (bytes: Uint8Array, from: number) => {
  for (let at = bytes.length - 'obj'.length; at >= from; at--) {
    // No letter comes after the word.
    if (bytes[at] === 0x6f && bytes[at + 1] === 0x62 && bytes[at + 2] === 0x6a && !(bytes[at + 3] >= 0x61) && followsNumber(bytes, at)) {
      const header = HEADER_NUMBERS.exec(byteText(bytes.subarray(Math.max(from, at - HEADER_BYTES), at)));

      if (header) {
        return { id: `${Number(header[2])} ${Number(header[3])}`, offset: at - header[1].length };
      }
    }
  }

  return undefined;
};

/** Undefined when an `%%EOF` follows the last object, and for a file without a header or an object. */
export const cutOffFile = (bytes: Uint8Array, { eof = 0, range }: TrailingData): CutOff | undefined => {
  const header = findHeader(bytes);
  // Only the bytes after the last `%%EOF` can have an object without one after it.
  const object = header === -1 || (eof && !range) ? undefined : lastObject(bytes, eof);

  if (!object) {
    return undefined;
  }

  const size = Number(LINEARIZED_SIZE.exec(byteText(bytes.subarray(header, header + FIRST_OBJECT_BYTES)))?.[1]);

  if (size > bytes.length) {
    const present = bytes.length.toLocaleString('en-US');

    return { certain: true, warning: `File end missing: the file says it is ${plural(size, 'byte')} long, but ${present} are here.` };
  }

  const place = `object ${object.id}, which starts at offset ${object.offset}`;

  // Some complete files leave out an `endobj`, but not what comes after the objects.
  if (!/endobj|xref|trailer/.test(new TextDecoder('latin1').decode(bytes.subarray(object.offset)))) {
    return { certain: true, warning: `File end missing: the file stops inside ${place}.` };
  }

  return { certain: false, warning: `File end unclear: no %%EOF follows ${place}.` };
};
