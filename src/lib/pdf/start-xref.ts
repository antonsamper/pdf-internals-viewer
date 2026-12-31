import type { ByteRange } from './types';

import { byteText } from './engine-objects.ts';

const PREVIEW_BYTES = 32;
/** The lowest `startxref` offset PDFium follows. A lower one is inside the header. */
const MIN_START_XREF = 9;
/** The last offset at which PDFium looks for the header. It doesn't open a file whose header comes later. */
const MAX_HEADER_OFFSET = 1024;
/** Matched without the "-" that should follow, as PDFium does. */
const HEADER = '%PDF';
/** How much is read after any whitespace and comments, to find what an offset leads to. */
const START_BYTES = 4096;
/** How much of an object's dictionary is read. An `/Index` array with a range for each of 100,000 objects fits. */
const DICTIONARY_BYTES = 1024 * 1024;

const COMMENT = 0x25;
/** PDFium counts 0x80 and 0xFF as whitespace too. */
const SPACE = String.raw`(?:[\0\t\n\f\r \x80\xff]|%[^\r\n]*[\r\n])`;
const TABLE = /^xref\b/;
/** An object header and the start of its dictionary. */
const OBJECT = new RegExp(String.raw`^\d+${SPACE}+\d+${SPACE}+obj${SPACE}*<<`);
/** Comments, dictionary marks, hexadecimal strings, brackets, and names or other words. */
const TOKEN = /%[^\r\n]*|<<|>>|<[^<>]*>|[()[\]]|\/?[^\0\t\n\f\r ()<>[\]{}/%]+/g;

/** How each token changes the depth. A keyword that can't be in a dictionary ends it. */
const DEPTH = new Map([
  ['<<', 1],
  ['[', 1],
  ['>>', -1],
  [']', -1],
  ['stream', -Infinity],
  ['endobj', -Infinity],
]);

/** Where the cross-reference section a file names after `startxref` is. */
export interface StartXrefPlace {
  /** The first bytes of the section, or at the offset when there is none. Undefined when the offset is outside the file. */
  range?: ByteRange;
  /** What the offset was counted from. */
  from: 'file' | 'header';
  /** Bytes before the header, or undefined when there is no header where PDFium looks for one. */
  headerOffset?: number;
  /**
   * Whether a cross-reference section was found there. PDFium accepts some syntax this doesn't recognise, so false isn't proof that
   * there is none. Not checked in a file that starts with its header, where both counts agree.
   */
  section?: boolean;
  /** Where the section the other count leads to starts, when each count leads to one of its own. */
  otherSection?: number;
}

/** Whether an offset falls inside the number of an object header, or inside `startxref`, and so not where a section starts. */
const splitsWord = (bytes: Uint8Array, offset: number) => {
  return /\d\d$|startx$/.test(byteText(bytes.subarray(Math.max(0, offset - 5), offset + 1)));
};

/** Where a literal string that opens just before `from` ends. */
const stringEnd = (text: string, from: number) => {
  const mark = /\\[^]|[()]/g;
  let open = 1;

  mark.lastIndex = from;

  for (let found = mark.exec(text); found; found = mark.exec(text)) {
    if (found[0] === '(') {
      open++;
    } else if (found[0] === ')' && !--open) {
      return mark.lastIndex;
    }
  }

  return text.length;
};

/** The tokens of a dictionary, from just after its `<<`, without those inside another dictionary or an array. */
const ownTokens = function* ownTokens(text: string) {
  const tokens = new RegExp(TOKEN);
  let depth = 1;

  for (let found = tokens.exec(text); found && depth > 0; found = tokens.exec(text)) {
    const [token] = found;

    if (depth === 1 && !token.startsWith('%')) {
      yield token;
    }

    if (token === '(') {
      tokens.lastIndex = stringEnd(text, tokens.lastIndex);
    }

    depth += DEPTH.get(token) ?? 0;
  }
};

/** A name with its `#xx` escapes decoded. Most tokens have none, and a dictionary can hold hundreds of thousands. */
const plainName = (token: string) => {
  return token.includes('#')
    ? token.replaceAll(/#([\da-f]{2})/gi, (_, hex: string) => {
        return String.fromCharCode(Number.parseInt(hex, 16));
      })
    : token;
};

/**
 * Whether a dictionary is a cross-reference stream's. The parser also reads a stream without a `/Type`, so `/W` decides then. A
 * font can have a `/W` array too, but it has another type.
 */
const describesXref = (text: string) => {
  let previous = '';
  let widths = false;

  for (const token of ownTokens(text)) {
    if (previous === '/Type' && token.startsWith('/')) {
      return plainName(token) === '/XRef';
    }

    widths ||= previous === '/W' && token === '[';
    previous = plainName(token);
  }

  return widths;
};

const endsLine = (byte: number) => {
  return byte === 10 || byte === 13;
};

/** Compares numbers, as a lookup in a set takes seconds for a run as long as the largest file. */
const isWhitespace = (byte: number) => {
  return byte === 32 || endsLine(byte) || byte === 0 || byte === 9 || byte === 12 || byte === 0x80 || byte === 0xff;
};

/** Where any whitespace and comments at an offset end, however long they are. */
const gapEnd = (bytes: Uint8Array, offset: number) => {
  let at = offset;

  while (at < bytes.length) {
    if (isWhitespace(bytes[at])) {
      at++;
    } else if (bytes[at] === COMMENT) {
      while (at < bytes.length && !endsLine(bytes[at])) {
        at++;
      }
    } else {
      break;
    }
  }

  return at;
};

/**
 * Where the cross-reference section `startxref` leads to starts, after any whitespace and comments, or undefined when none is found.
 * `countedFrom` is where in the file its offset counts from.
 */
const sectionStart = (bytes: Uint8Array, startXref: number, countedFrom = 0) => {
  if (startXref < MIN_START_XREF || splitsWord(bytes, countedFrom + startXref)) {
    return undefined;
  }

  const start = gapEnd(bytes, countedFrom + startXref);
  const text = byteText(bytes.subarray(start, start + START_BYTES));
  const object = OBJECT.exec(text);
  const dictionary = start + (object?.[0].length ?? 0);
  const found = object ? describesXref(byteText(bytes.subarray(dictionary, dictionary + DICTIONARY_BYTES))) : TABLE.test(text);

  return found ? start : undefined;
};

/** Where the header is, or -1 when there is none where PDFium looks for one. */
export const findHeader = (bytes: Uint8Array) => {
  return byteText(bytes.subarray(0, MAX_HEADER_OFFSET + HEADER.length)).indexOf(HEADER);
};

/** The first bytes at an offset, or undefined when the offset is outside the file. */
export const startXrefRange = (offset: number, byteCount: number): ByteRange | undefined => {
  if (offset >= byteCount) {
    return undefined;
  }

  return { end: Math.min(byteCount, offset + PREVIEW_BYTES), start: offset };
};

const likelyCount = (sections: Record<StartXrefPlace['from'], number | undefined>, prefersHeader?: boolean) => {
  if (sections.file === undefined) {
    return 'header';
  }

  return prefersHeader && sections.header !== undefined ? 'header' : 'file';
};

/**
 * Where the section the parser read by its offset from the start of the file starts, or the offset as written when it leads to none. The
 * parser skips no whitespace or comments when bytes come before the header, as PDFium doesn't look there.
 */
const fileSection = (bytes: Uint8Array, startXref: number, headerOffset: number) => {
  return (headerOffset > 0 ? undefined : sectionStart(bytes, startXref)) ?? startXref;
};

/** Where the offset leads to a section, counted from the header. The parser's place counts even when `sectionStart` doesn't recognise it. */
const headerSection = (bytes: Uint8Array, startXref: number, headerOffset: number, parsed?: boolean) => {
  if (headerOffset === -1) {
    return undefined;
  }

  return sectionStart(bytes, startXref, headerOffset) ?? (parsed ? startXref + headerOffset : undefined);
};

/**
 * Finds the section `startxref` names. PDFium counts the offset from the header, which only differs from the start of the file when
 * bytes come before the header. Writers do either, so this follows the parser when it read a section, and `fromHeader` says that it
 * counted from the header. In a `recovered` file it prefers PDFium's place unless only the other holds a section. When both do,
 * nothing shows which was meant.
 */
export const startXrefPlace = (bytes: Uint8Array, startXref: number, recovered: boolean, fromHeader?: boolean): StartXrefPlace => {
  const found = findHeader(bytes);
  const placeAt = (from: StartXrefPlace['from'], start: number, section?: boolean): StartXrefPlace => {
    return { from, headerOffset: found === -1 ? undefined : found, range: startXrefRange(start, bytes.length), section };
  };

  if (found === 0) {
    return placeAt('file', fileSection(bytes, startXref, found));
  }

  const prefersHeader = recovered || fromHeader;
  const sections = {
    file: prefersHeader ? sectionStart(bytes, startXref) : fileSection(bytes, startXref, found),
    header: headerSection(bytes, startXref, found, fromHeader),
  };
  const from = found === -1 ? 'file' : likelyCount(sections, prefersHeader);
  const start = sections[from] ?? startXref + (from === 'header' ? found : 0);
  const other = sections[from === 'file' ? 'header' : 'file'];
  const place = placeAt(from, start, sections[from] !== undefined);

  return other === undefined || other === start ? place : { ...place, otherSection: other };
};
