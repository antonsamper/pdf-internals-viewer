import type { PdfDict, PdfObject } from '@libpdf/core';

import { inspectionEncryptedObjectStreams, inspectionEncryptedStrings, inspectionOlderTrailers } from 'pdf-internals-viewer/inspection';

import type { ObjectIndex } from './object-records.ts';
import type { DetailKey, DetailProblem, DetailText, DocumentDetail, DocumentDetails } from './types';

import { MAX_DETAIL_LENGTH } from './limits.ts';
import { objectByNumber } from './object-records.ts';

const DETAIL_KEYS: DetailKey[] = ['Title', 'Author', 'Producer', 'CreationDate', 'ModDate'];

/** PDFDocEncoding where it differs from Latin-1, from ISO 32000-2 table D.2: bytes 0x18 to 0x1F, then 0x80 to 0xA0. */
const ACCENTS = '\u02d8\u02c7\u02c6\u02d9\u02dd\u02db\u02da\u02dc';
const PUNCTUATION =
  '\u2022\u2020\u2021\u2026\u2014\u2013\u0192\u2044\u2039\u203a\u2212\u2030\u201e\u201c\u201d\u2018\u2019\u201a\u2122\ufb01\ufb02' +
  '\u0141\u0152\u0160\u0178\u017d\u0131\u0142\u0153\u0161\u017e\ufffd\u20ac';

/** Bytes PDFDocEncoding gives no character. It leaves most control codes undefined too, and those keep their number. */
const UNDEFINED_BYTES = new Set([0x7f, 0x9f, 0xad]);

const docCharacter = (byte: number) => {
  if (UNDEFINED_BYTES.has(byte)) {
    return '\ufffd';
  }

  if (byte >= 0x18 && byte <= 0x1f) {
    return ACCENTS[byte - 0x18];
  }

  return byte >= 0x80 && byte <= 0xa0 ? PUNCTUATION[byte - 0x80] : String.fromCharCode(byte);
};

/** The standard has no little-endian mark, but PDFium and other readers accept one. */
const BYTE_ORDER_MARKS = [
  { encoding: 'UTF-16', label: 'utf-16be', mark: [0xfe, 0xff] },
  { encoding: 'UTF-16', label: 'utf-16le', mark: [0xff, 0xfe] },
  { encoding: 'UTF-8', label: 'utf-8', mark: [0xef, 0xbb, 0xbf] },
] as const;

/** How much text comes before the first bytes that aren't valid in an encoding. */
const validLength = (label: string, bytes: Uint8Array) => {
  const decoder = new TextDecoder(label, { fatal: true });
  let length = 0;

  try {
    for (const byte of bytes) {
      length += decoder.decode(Uint8Array.of(byte), { stream: true }).length;
    }
  } catch {
    // The first bytes that aren't valid end the count.
  }

  return length;
};

/**
 * Decodes the start of a string. `more` says that bytes were left out, so a character cut in half at the end isn't a fault. `fault` is
 * where the first U+FFFD that stands for bytes that aren't valid is in the text.
 */
const decode = (bytes: Uint8Array, more: boolean): { encoding: NonNullable<DetailText['invalid']>; fault?: number; text: string } => {
  const unicode = BYTE_ORDER_MARKS.find(({ mark }) => {
    return mark.every((byte, index) => {
      return bytes[index] === byte;
    });
  });

  if (!unicode) {
    const fault = bytes.findIndex((byte) => {
      return UNDEFINED_BYTES.has(byte);
    });

    return { encoding: 'PDFDocEncoding', text: Array.from(bytes, docCharacter).join(''), ...(fault < 0 ? {} : { fault }) };
  }

  const { encoding, label } = unicode;

  try {
    return { encoding, text: new TextDecoder(label, { fatal: true }).decode(bytes, { stream: more }) };
  } catch {
    return { encoding, fault: validLength(label, bytes), text: new TextDecoder(label).decode(bytes, { stream: more }) };
  }
};

/**
 * A text string, decoded from its bytes. The parser's own decoding drops control codes and doesn't know UTF-8. Only the start of a
 * long string is decoded, as no encoding takes more than four bytes for a character.
 */
const detailText = (bytes: Uint8Array): DetailText => {
  const start = bytes.subarray(0, 4 * MAX_DETAIL_LENGTH + 8);
  const { encoding, fault = Infinity, text: decoded } = decode(start, start.length < bytes.length);
  const text = Array.from(decoded).slice(0, MAX_DETAIL_LENGTH).join('');

  return {
    text,
    ...(text.length < decoded.length ? { cut: true as const } : {}),
    // A fault past the cut doesn't show.
    ...(fault < text.length ? { invalid: encoding } : {}),
  };
};

/**
 * What a value leads to, and the last object on the way there. `value` is unset when a reference leads nowhere or in a loop. Undefined
 * for a null value, which means the same as no key.
 */
const follow = (stored: PdfObject | undefined, index: ObjectIndex): { place: { id?: string }; value?: PdfObject } | undefined => {
  const seen = new Set<string>();
  let place: { id?: string } = {};
  let value = stored;

  while (value?.type === 'ref') {
    const { id, object } = objectByNumber(index, value.objectNumber);

    value = seen.has(id) ? undefined : object;
    seen.add(id);
    place = { id };
  }

  return !stored || value?.type === 'null' ? undefined : { place, value };
};

const problemWith = (value: PdfObject | undefined): DetailProblem => {
  return value ? { found: value.type } : 'unresolved';
};

/**
 * Whether an object comes after the version of the file that gives the encryption settings. The update that saved it left them out, so it
 * probably saved the object unencrypted, and decrypting that garbles it.
 */
const isPastEncryption = ({ parsed }: ObjectIndex, id: string | undefined) => {
  const { source } = parsed.encryptEntry;
  const entry = id === undefined ? undefined : parsed.xref.get(Number.parseInt(id, 10));
  const isPacked = entry?.type === 'compressed';
  const stored = isPacked ? parsed.xref.get(entry.streamObjNum) : entry;
  // Some settings leave strings or streams unencrypted.
  const isDecrypted = isPacked ? inspectionEncryptedObjectStreams : inspectionEncryptedStrings;

  return source !== undefined && stored?.type === 'uncompressed' && stored.offset > source.end && isDecrypted(parsed.securityHandler);
};

const readDetail = (key: DetailKey, dictionary: PdfDict, index: ObjectIndex): DocumentDetail | undefined => {
  const found = follow(dictionary.get(key), index);

  if (!found) {
    return undefined;
  }

  const { place, value } = found;

  return value?.type === 'string' ? { key, ...place, ...detailText(value.bytes) } : { key, ...place, problem: problemWith(value) };
};

/**
 * The newest trailer's /Info, or that of the newest older trailer with one, as an update can leave it out when nothing in it changed.
 * PDFium does the same, and also stops at a null, empty or broken one.
 */
const infoEntry = ({ trailer }: ObjectIndex['parsed']): { from?: DocumentDetails['from']; info: PdfObject | undefined } => {
  if (trailer.has('Info')) {
    return { info: trailer.get('Info') };
  }

  const older = inspectionOlderTrailers(trailer).find((section) => {
    return section.trailer.has('Info');
  });

  return older ? { from: older.before ? 'earlier-version' : 'other-trailer', info: older.trailer.get('Info') } : { info: undefined };
};

/**
 * The title, author, producer and dates in the document information dictionary the trailers name, read as it is in the file now.
 * Undefined when there is none, or when it has none of them.
 */
export const documentDetails = (index: ObjectIndex, locked: boolean): DocumentDetails | undefined => {
  const { from, info } = infoEntry(index.parsed);
  const found = follow(info, index);

  if (!found) {
    return undefined;
  }

  if (locked) {
    return { details: [], problem: 'locked' };
  }

  const { value } = found;
  const place = { ...found.place, ...(from ? { from } : {}) };

  if (value?.type !== 'dict') {
    const mayBeGarbled = isPastEncryption(index, place.id);

    return { details: [], ...place, problem: problemWith(value), ...(mayBeGarbled ? { mayBeGarbled } : {}) };
  }

  const details = DETAIL_KEYS.flatMap((key) => {
    return readDetail(key, value, index) ?? [];
  });

  const mayBeGarbled = [place, ...details].some(({ id }) => {
    return isPastEncryption(index, id);
  });

  return details.length ? { details, ...place, ...(mayBeGarbled ? { mayBeGarbled } : {}) } : undefined;
};
