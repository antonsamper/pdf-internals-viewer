import type { SearchMatch } from '@embedpdf/engine';

import type { ContentToken } from './content-stream';
import type { ResourceScope } from './navigation';
import type { ByteRange, PdfObjectRecord, PdfValue, StreamResult } from './types';

import { contentInstructions, resolveValue } from './content-stream';
import { codeCharacters, UNKNOWN } from './font-encoding';
import { MAX_CONTENT_REFERENCES, MAX_LETTER_WIDTHS, MAX_TEXT_SOURCES, PAGE_TEXT_MAPPING_MS } from './limits';
import { property, resourceScopes } from './navigation';
import { codeWidths, TextPosition } from './text-position';
import { timeSlice } from './time-slice';
const hexStringBytes = (text: string, start: number): EncodedByte[] => {
  const digits = [...text.matchAll(/[\da-f]/gi)].map((match) => {
    return {
      at: match.index!,
      value: match[0],
    };
  });
  const bytes: EncodedByte[] = [];

  for (let i = 0; i < digits.length; i += 2) {
    bytes.push({
      end: start + (digits[i + 1]?.at ?? digits[i].at) + 1,
      start: start + digits[i].at,
      value: parseInt(digits[i].value + (digits[i + 1]?.value ?? '0'), 16),
    });
  }

  return bytes;
};

const ESCAPES: Record<string, number> = { b: 8, f: 12, n: 10, r: 13, t: 9 };
const isOctal = (char: string | undefined) => {
  return /[0-7]/.test(char ?? '');
};

const octalEscape = (text: string, first: number) => {
  let last = first;
  let octal = text[first];

  while (octal.length < 3 && isOctal(text[last + 1])) {
    octal += text[++last];
  }

  return { last, value: parseInt(octal, 8) & 255 };
};

/** Reads the escape whose backslash is at `at`: its byte (null for a line continuation) and the last index it uses. */
const literalEscape = (text: string, at: number): { last: number; value: number | null } => {
  const last = at + 1;
  const next = text[last];

  if (next === '\r' || next === '\n') {
    return { last: next === '\r' && text[last + 1] === '\n' ? last + 1 : last, value: null };
  }

  if (isOctal(next)) {
    return octalEscape(text, last);
  }

  return { last, value: ESCAPES[next] ?? next?.charCodeAt(0) ?? 0 };
};

const literalStringBytes = (text: string, start: number): EncodedByte[] => {
  const bytes: EncodedByte[] = [];

  for (let i = 1; i < text.length - 1; i++) {
    const at = i;
    let value = text.charCodeAt(i);

    if (text[i] === '\\') {
      const escape = literalEscape(text, i);

      i = escape.last;
      if (escape.value === null) {
        continue;
      }

      value = escape.value;
    }

    bytes.push({ end: start + i + 1, start: start + at, value });
  }

  return bytes;
};

/** Decode PDF string syntax while retaining the syntax range for every encoded byte. */
export const stringBytes = (text: string, start = 0): EncodedByte[] => {
  if (text[0] === '<') {
    return hexStringBytes(text, start);
  }

  if (text[0] === '(') {
    return literalStringBytes(text, start);
  }

  return [];
};

const clean = (hex: string) => {
  return hex.replace(/\s/g, '').toUpperCase();
};

/** Whitespace as JavaScript's `\s` and `trim()` define it. */
const isSpace = (char: string | undefined) => {
  return char !== undefined && /\s/.test(char);
};

const isDigit = (char: string | undefined) => {
  return char !== undefined && char >= '0' && char <= '9';
};

const isHexOrSpace = (char: string) => {
  return /[\da-f\s]/i.test(char);
};

const skipSpace = (text: string, at: number) => {
  let next = at;

  while (isSpace(text[next])) {
    next++;
  }

  return next;
};

/** The `<…>` hex string that starts at `at`: its digits and spaces, and the index after its `>`. */
const hexAt = (text: string, at: number): { hex: string; end: number } | undefined => {
  if (text[at] !== '<') {
    return undefined;
  }

  let end = at + 1;

  while (end < text.length && isHexOrSpace(text[end])) {
    end++;
  }

  return end > at + 1 && text[end] === '>' ? { end: end + 1, hex: text.slice(at + 1, end) } : undefined;
};

/** The hex strings in `text`, or undefined unless it holds only hex strings and whitespace. */
const hexList = (text: string): string[] | undefined => {
  const list: string[] = [];

  for (let at = skipSpace(text, 0); at < text.length;) {
    const item = hexAt(text, at);

    if (!item) {
      return undefined;
    }

    list.push(item.hex);
    at = skipSpace(text, item.end);
  }

  return list;
};

interface CmapBlock {
  /** The digits before `begin`, as written. */
  count: string;
  kind: string;
  body: string;
}

/** The digits that, with whitespace after them, come right before the `begin` at `at`, and no earlier than `from`. */
const countBefore = (text: string, at: number, from: number) => {
  let spaces = at;

  while (spaces > from && isSpace(text[spaces - 1])) {
    spaces--;
  }

  let digits = spaces;

  while (digits > from && isDigit(text[digits - 1])) {
    digits--;
  }

  return spaces < at && digits < spaces ? text.slice(digits, spaces) : undefined;
};

/**
 * The `<count> begin<kind> … end<kind>` blocks in `text`, matched as `/(\d+)\s+begin(kind)([\s\S]*?)end\2/g` would match
 * them, in one pass. That pattern backtracks quadratically on a long digit run or many unterminated blocks.
 */
const cmapBlocks = (text: string, kinds: string[]): CmapBlock[] => {
  const blocks: CmapBlock[] = [];
  const unterminated = new Set<string>();
  let from = 0;

  for (let at = text.indexOf('begin'); at >= 0; at = text.indexOf('begin', at + 1)) {
    const kind = kinds.find((candidate) => {
      return text.startsWith(candidate, at + 5);
    });

    if (!kind || unterminated.has(kind)) {
      continue;
    }

    const count = countBefore(text, at, from);

    if (count === undefined) {
      continue;
    }

    const bodyStart = at + 5 + kind.length;
    const end = text.indexOf(`end${kind}`, bodyStart);

    // No later block of this kind can end either.
    if (end < 0) {
      unterminated.add(kind);
      continue;
    }

    blocks.push({ body: text.slice(bodyStart, end), count, kind });
    from = end + 3 + kind.length;
    at = from - 1;
  }

  return blocks;
};

interface CmapRow {
  first: string;
  /** The last code of a bfrange row; a bfchar row has none. */
  last?: string;
  /** A bfchar row's target, or the target of a bfrange row's first code. */
  target?: string;
  /** What a bfrange row lists between `[` and `]`. */
  targets?: string;
}

/** The `[…]` or `<…>` destination of a bfrange row that starts at `at`. */
const rangeDestination = (body: string, at: number): { row: Partial<CmapRow>; end: number } | undefined => {
  if (body[at] === '[') {
    const close = body.indexOf(']', at + 1);

    return close < 0 ? undefined : { end: close + 1, row: { targets: body.slice(at + 1, close) } };
  }

  const target = hexAt(body, at);

  return target && { end: target.end, row: { target: target.hex } };
};

/** The rows of a bfchar or bfrange block, or undefined unless the block holds only rows and whitespace. */
const blockRows = (body: string, kind: string): CmapRow[] | undefined => {
  const rows: CmapRow[] = [];

  for (let at = skipSpace(body, 0); at < body.length;) {
    const first = hexAt(body, at);
    const second = first && hexAt(body, skipSpace(body, first.end));

    if (!second) {
      return undefined;
    }

    if (kind === 'bfchar') {
      rows.push({ first: first.hex, target: second.hex });
      at = skipSpace(body, second.end);
      continue;
    }

    const destination = rangeDestination(body, skipSpace(body, second.end));

    if (!destination) {
      return undefined;
    }

    rows.push({ first: first.hex, last: second.hex, ...destination.row });
    at = skipSpace(body, destination.end);
  }

  return rows;
};

/** Every `<…> <…>` pair in a code space range block, skipping anything else, as a global match would find them. */
const codeSpacePairs = (body: string): [string, string][] => {
  const pairs: [string, string][] = [];

  for (let at = body.indexOf('<'); at >= 0;) {
    const low = hexAt(body, at);
    const high = low && hexAt(body, skipSpace(body, low.end));

    if (high) {
      pairs.push([low.hex, high.hex]);
    }

    at = body.indexOf('<', high ? high.end : at + 1);
  }

  return pairs;
};

const MAX_MAPPINGS = 65536;

type CodeMap = Map<string, string>;
const isCode = (key: string) => {
  return key.length > 0 && key.length % 2 === 0 && key.length <= 8;
};

const isTarget = (target: string) => {
  return target.length > 0 && target.length % 4 === 0 && target.length <= 64;
};

const addMapping = (result: CodeMap, key: string, target: string) => {
  if (!isCode(key) || !isTarget(target)) {
    return false;
  }

  let value = '';

  for (let i = 0; i < target.length; i += 4) {
    value += String.fromCharCode(parseInt(target.slice(i, i + 4), 16));
  }

  if (result.has(key) && result.get(key) !== value) {
    return false;
  }

  result.set(key, value);

  return result.size <= MAX_MAPPINGS;
};

/** The target hex for each code in a bfrange row; undefined when the destination is malformed. */
const rangeTargets = (row: CmapRow, count: number): ((index: number) => string | undefined) | undefined => {
  if (row.targets !== undefined) {
    const array = hexList(row.targets);

    if (!array || array.length !== count) {
      return undefined;
    }

    return (index) => {
      return clean(array[index]);
    };
  }

  const base = clean(row.target!);

  if (!isTarget(base)) {
    return undefined;
  }

  return (index) => {
    const target = (BigInt(`0x${base}`) + BigInt(index)).toString(16).toUpperCase().padStart(base.length, '0');

    return target.length === base.length ? target : undefined;
  };
};

const addRange = (result: CodeMap, row: CmapRow) => {
  const first = clean(row.first);
  const last = clean(row.last!);

  if (!isCode(first) || first.length !== last.length) {
    return false;
  }

  const start = parseInt(first, 16);
  const count = parseInt(last, 16) - start + 1;

  if (count <= 0 || count > MAX_MAPPINGS || result.size + count > MAX_MAPPINGS) {
    return false;
  }

  const targets = rangeTargets(row, count);

  if (!targets) {
    return false;
  }

  for (let i = 0; i < count; i++) {
    const key = (start + i).toString(16).toUpperCase().padStart(first.length, '0');
    const target = targets(i);

    if (target === undefined || !addMapping(result, key, target)) {
      return false;
    }
  }

  return true;
};

const addBlock = (result: CodeMap, block: CmapBlock) => {
  const rows = blockRows(block.body, block.kind);

  if (!rows || rows.length !== Number(block.count)) {
    return false;
  }

  return rows.every((row) => {
    return row.last === undefined ? addMapping(result, clean(row.first), clean(row.target!)) : addRange(result, row);
  });
};

/** True when every code has one width that matches the declared code space ranges. */
const hasOneCodeWidth = (text: string, result: CodeMap) => {
  const widths = new Set(
    [...result.keys()].map((key) => {
      return key.length;
    })
  );

  if (widths.size !== 1) {
    return false;
  }

  const width = [...widths][0];

  // Never guess a shorter code or reinterpret part of an unknown multibyte glyph.
  for (const block of cmapBlocks(text, ['codespacerange'])) {
    for (const [low, high] of codeSpacePairs(block.body)) {
      if (clean(low).length !== width || clean(high).length !== width) {
        return false;
      }
    }
  }

  return true;
};

/** Bounded fixed-width ToUnicode maps. Inherited/variable-width maps remain unsupported. */
export const unicodeMap = (source: string): Map<string, string> | undefined => {
  const text = source.replace(/%[^\r\n]*/g, '');

  if (text.includes('usecmap')) {
    return undefined;
  }

  const blocks = cmapBlocks(text, ['bfchar', 'bfrange']);

  if (!blocks.length || blocks.length !== (text.match(/\bbegin(?:bfchar|bfrange)\b/g) ?? []).length) {
    return undefined;
  }

  const result: CodeMap = new Map();

  if (
    !blocks.every((block) => {
      return addBlock(result, block);
    })
  ) {
    return undefined;
  }

  return hasOneCodeWidth(text, result) ? result : undefined;
};

const mapDecoder = (map: CodeMap): Decode => {
  // Every key has the same width, and a map can hold 65,536 of them.
  const width = map.keys().next().value!.length / 2;

  return (bytes) => {
    let text = '';
    const ranges: ByteRange[] = [];

    if (bytes.length % width) {
      return { ranges: [bytes[0]], text: '\ufffd' };
    }

    for (let i = 0; i < bytes.length; i += width) {
      const key = bytes
        .slice(i, i + width)
        .map((byte) => {
          return byte.value.toString(16).padStart(2, '0');
        })
        .join('')
        .toUpperCase();
      const value = map.get(key) ?? '\ufffd';
      const range = { end: bytes[i + width - 1].end, start: bytes[i].start };

      text += value;
      for (let j = 0; j < value.length; j++) {
        ranges.push(range);
      }
    }

    return { ranges, text };
  };
};

/** A font whose codes are one byte each. */
const simpleDecoder = (characters: ArrayLike<string>): Decode => {
  return (bytes) => {
    let text = '';
    const ranges: ByteRange[] = [];

    for (const { end, start, value } of bytes) {
      const character = characters[value] ?? UNKNOWN;

      text += character;
      for (let i = 0; i < character.length; i++) {
        ranges.push({ end, start });
      }
    }

    return { ranges, text };
  };
};

export const mergeRanges = (ranges: ByteRange[]): ByteRange[] => {
  const merged: ByteRange[] = [];

  for (const range of ranges) {
    if (range.end <= range.start) {
      continue;
    }

    const last = merged.at(-1);

    if (last && range.start <= last.end) {
      last.end = Math.max(last.end, range.end);
    } else {
      merged.push({ ...range });
    }
  }

  return merged;
};

/** Text with joined letters such as “ﬁ” as the separate letters people type. */
const separated = (text: string) => {
  return text.replace(/[\ufb00-\ufb06]/g, (letters) => {
    return letters.normalize('NFKC');
  });
};

/** Keep offsets stable under case folding and separated letters, which can expand a character. */
const folded = (text: string, ranges: ByteRange[]) => {
  let value = '';
  let at = 0;
  const positions: ByteRange[] = [];

  for (const char of text) {
    const letters = (char < '\ufb00' ? char : separated(char)).toLowerCase();

    value += letters;
    for (let i = 0; i < letters.length; i++) {
      positions.push(ranges[at + Math.min(i, char.length - 1)]);
    }

    at += char.length;
  }

  return { positions, value };
};

const MAX_SOURCE_MATCHES = 500;
/** Text decoded since the last text-breaking operator, with the source range of every character. */
const textRun = (term: string) => {
  const needle = separated(term).toLowerCase();
  const matches: ByteRange[][] = [];
  let run = '';
  let positions: ByteRange[] = [];

  return {
    append: (text: string, ranges: ByteRange[]) => {
      run += text;
      for (const range of ranges) {
        positions.push(range);
      }
    },
    flush: () => {
      const { value, positions: foldedPositions } = folded(run, positions);

      run = '';
      positions = [];
      if (!needle) {
        return;
      }

      for (
        let at = value.indexOf(needle);
        at >= 0 && matches.length < MAX_SOURCE_MATCHES;
        at = value.indexOf(needle, at + Math.max(1, needle.length))
      ) {
        const ranges = mergeRanges(foldedPositions.slice(at, at + needle.length));

        // Both letters of a joined “ff” are the same code.
        if (ranges[0]?.start !== matches.at(-1)?.[0]?.start) {
          matches.push(ranges);
        }
      }
    },
    matches,
  };
};

type TextRun = ReturnType<typeof textRun>;
const TEXT_SHOWING = ['Tj', 'TJ', "'", '"'];
const TEXT_BREAKING = ['BT', 'ET', 'Do', 'BI'];
/** The tokens a text-showing operator draws. TJ arrays reuse the PDF lexer for their string and numeric members. */
const shownParts = (operator: string, token: ContentToken): ContentToken[] => {
  return operator === 'TJ'
    ? contentInstructions(token.text.slice(1, -1))
        .instructions.flatMap((row) => {
          return row.tokens;
        })
        .map((part) => {
          return { ...part, start: part.start + token.start + 1 };
        })
    : [token];
};

/** Hebrew, Arabic and other scripts read from right to left. Chrome draws their letters from left to right, so joined pieces would spell the word backwards. */
const RIGHT_TO_LEFT = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff\u{10800}-\u{10fff}\u{1e800}-\u{1efff}]/u;
const appendShown = (run: TextRun, position: TextPosition, { decode, widths }: Decoder, parts: ContentToken[]) => {
  for (const part of parts) {
    position.advance(part.kind === 'number' ? -Number(part.text) / 1000 : 0);
    if (part.text[0] === '(' || part.text[0] === '<') {
      const bytes = stringBytes(part.text, part.start);
      const decoded = decode(bytes);

      if (!position.draw(bytes, widths, RIGHT_TO_LEFT.test(decoded.text))) {
        run.flush();
      }

      run.append(decoded.text, decoded.ranges);
    } else if (part.kind === 'number' && Number(part.text) <= -180) {
      // The inferred space has no text-string byte of its own.
      run.append(' ', [{ end: part.start, start: part.start }]);
    }
  }
};

const showText = (run: TextRun, position: TextPosition, current: Decoder | undefined, operator: string, tokens: ContentToken[]) => {
  const token = tokens[operator === '"' ? 2 : 0];

  if (!token || !current) {
    run.flush();
    position.advance(NaN);
  } else {
    appendShown(run, position, current, shownParts(operator, token));
  }
};

export const sourceTextMatches = (text: string, fonts: Map<string, Decoder | undefined>, term: string): ByteRange[][] => {
  const parsed = contentInstructions(text);
  const run = textRun(term);
  const position = new TextPosition();
  let current: Decoder | undefined;
  const stack: (Decoder | undefined)[] = [];

  for (const { operator, tokens } of parsed.instructions) {
    position.read(operator, tokens);
    if (operator === 'q') {
      stack.push(current);
    } else if (operator === 'Q') {
      run.flush();
      current = stack.pop();
    } else if (operator === 'Tf') {
      current = fonts.get(tokens[0]?.text);
    } else if (operator && TEXT_SHOWING.includes(operator)) {
      showText(run, position, current, operator, tokens);
    } else if (operator && TEXT_BREAKING.includes(operator)) {
      run.flush();
    }
  }

  run.flush();

  return run.matches;
};

interface PageContents {
  ids: string[];
  /** False when /Contents has more than MAX_CONTENT_REFERENCES references or was cut short by the value limits. */
  complete: boolean;
  /** Dictionaries that seem to be content streams with a damaged `stream` keyword. */
  damaged?: string[];
  /** True when a reference leads to no indexed object, such as one that couldn't be parsed. */
  missing?: true;
  /** True when something is listed more than once. PDFium draws it each time, and `ids` has it once. */
  repeated?: true;
  /**
   * True when /Contents leads to something PDFium reads no content from: anything but a stream, null or one array of streams. It follows
   * one reference to each, so an array in the array counts, and so does a reference to an object that is only another reference.
   */
  unread?: true;
}

/** How a value in /Contents was reached: from an item of an array, and from an object that a reference leads to. */
interface ContentsPath {
  inArray: boolean;
  referenced: boolean;
}

/** Whether PDFium reads no content from a value that isn't a stream, wherever the value leads. */
const isUnreadContent = ({ type }: PdfValue, { inArray, referenced }: ContentsPath) => {
  if (type === 'reference') {
    return referenced;
  }

  return type === 'array' ? inArray : type !== 'null';
};

/** An array in /Contents can list itself, so a reference already followed can lead to an array inside an array. */
const isArrayRecord = (object: PdfObjectRecord | undefined) => {
  return object?.value.type === 'array';
};

/** A page's content streams in order. */
export const pageContentIds = (page: Pick<PdfObjectRecord, 'value'>, objects: Map<string, PdfObjectRecord>): PageContents => {
  const ids: string[] = [];
  const damaged: string[] = [];
  const seen = new Set<string>();
  let complete = true;
  let missing = false;
  let repeated = false;
  let unread = false;
  const collect = (value: PdfValue | undefined, depth = 0, path: ContentsPath = { inArray: false, referenced: false }): void => {
    if (!value || depth > 32 || !complete) {
      return;
    }

    unread ||= isUnreadContent(value, path);

    if (value.type === 'reference') {
      visit(value.ref, depth, path.inArray);
    } else if (value.type === 'array') {
      value.items.forEach((item) => {
        return collect(item, depth + 1, { inArray: true, referenced: false });
      });

      if (value.omitted) {
        complete = false;
      }
    }
  };

  const visit = (ref: string, depth: number, inArray: boolean) => {
    const object = objects.get(ref);

    if (seen.has(ref)) {
      repeated = true;
      unread ||= inArray && isArrayRecord(object);

      return;
    }

    if (seen.size >= MAX_CONTENT_REFERENCES) {
      complete = false;

      return;
    }

    seen.add(ref);

    if (object) {
      read(object, depth, inArray);
    } else {
      missing = true;
    }
  };

  const read = ({ damagedKeyword, id, stream, value }: PdfObjectRecord, depth: number, inArray: boolean) => {
    if (stream) {
      ids.push(id);
    } else if (damagedKeyword) {
      damaged.push(id);
    } else {
      collect(value, depth + 1, { inArray, referenced: true });
    }
  };

  collect(property(page.value, 'Contents'));

  return {
    complete,
    ids,
    ...(damaged.length ? { damaged } : {}),
    ...(missing ? { missing } : {}),
    ...(repeated ? { repeated } : {}),
    ...(unread ? { unread } : {}),
  };
};

type ReadDecoded = (id: string, mode: 'decoded') => Promise<StreamResult>;

/** What one page-text search shares across the pages it maps. */
export interface PageTextSearchState {
  /** What each font says about its codes, so a font that several pages use is read once. */
  decoders: Map<PdfValue, Decoder | undefined>;
  /** How many more letter widths the search reads. */
  widths: { codes: number };
  /** Parsed ToUnicode maps by stream object id, so a map that several fonts or pages use is parsed once. */
  unicodeMaps: Map<string, Promise<CodeMap | undefined>>;
  /** Lets the browser handle input once the search has held the main thread for a while. */
  pause: () => Promise<void>;
  /** Each page's `/Resources`, reading a page-tree node that several pages inherit from once per search. */
  scopeOf: (page: PdfObjectRecord) => ResourceScope | undefined;
  /** True once mapping has run for PAGE_TEXT_MAPPING_MS. Pages read after that list partial or no sources. */
  outOfTime: () => boolean;
}

/**
 * Built with the objects map the search reads, because `scopeOf` keeps reading the map it was created with. The mapping
 * time budget starts here.
 */
export const pageTextSearchState = (
  objects: Map<string, PdfObjectRecord>,
  now = () => {
    return performance.now();
  }
): PageTextSearchState => {
  const deadline = now() + PAGE_TEXT_MAPPING_MS;

  return {
    decoders: new Map(),
    outOfTime: () => {
      return now() >= deadline;
    },
    pause: timeSlice(now),
    scopeOf: resourceScopes(objects),
    unicodeMaps: new Map(),
    widths: { codes: MAX_LETTER_WIDTHS },
  };
};

const isPartial = (stream: StreamResult) => {
  return Boolean(stream.error || stream.truncated || stream.incomplete);
};

const readUnicodeMap = async (id: string, readStream: ReadDecoded) => {
  try {
    const stream = await readStream(id, 'decoded');

    return isPartial(stream) ? undefined : unicodeMap(stream.text);
  } catch {
    return undefined;
  }
};

const toUnicodeMap = (font: PdfValue, readStream: ReadDecoded, state: PageTextSearchState) => {
  const unicode = property(font, 'ToUnicode');

  if (unicode?.type !== 'reference') {
    return undefined;
  }

  if (!state.unicodeMaps.has(unicode.ref)) {
    state.unicodeMaps.set(unicode.ref, readUnicodeMap(unicode.ref, readStream));
  }

  return state.unicodeMaps.get(unicode.ref);
};

const fontDecoder = async (
  font: PdfValue | undefined,
  objects: Map<string, PdfObjectRecord>,
  readStream: ReadDecoded,
  state: PageTextSearchState
): Promise<Decoder | undefined> => {
  if (!font) {
    return undefined;
  }

  if (!state.decoders.has(font)) {
    const map = await toUnicodeMap(font, readStream, state);
    const characters = map ? undefined : codeCharacters(font, objects);
    const decode = map ? mapDecoder(map) : characters && simpleDecoder(characters);

    state.decoders.set(font, decode && { decode, widths: codeWidths(font, objects, state.widths) });
  }

  return state.decoders.get(font);
};

/** A decoder for each page font resource name; null when the search was cancelled or ran out of time. */
const pageFonts = async (
  page: PdfObjectRecord,
  objects: Map<string, PdfObjectRecord>,
  readStream: ReadDecoded,
  cancelled: () => boolean,
  state: PageTextSearchState
): Promise<Map<string, Decoder | undefined> | null> => {
  const resources = resolveValue(state.scopeOf(page)?.value, objects);
  const fontDict = resolveValue(resources && property(resources, 'Font'), objects);
  const fonts = new Map<string, Decoder | undefined>();

  if (fontDict?.type !== 'dictionary' && fontDict?.type !== 'stream') {
    return fonts;
  }

  for (const entry of fontDict.entries) {
    await state.pause();
    if (cancelled() || state.outOfTime()) {
      return null;
    }

    const font = resolveValue(entry.value, objects);

    fonts.set(`/${entry.key}`, await fontDecoder(font, objects, readStream, state));
  }

  return fonts;
};

interface StreamSearch {
  encrypted: boolean;
  fonts: Map<string, Decoder | undefined>;
  objects: Map<string, PdfObjectRecord>;
  readStream: ReadDecoded;
  term: string;
}
const shiftRanges = (ranges: ByteRange[], offset: number) => {
  return ranges.map((range) => {
    return {
      end: offset + range.end,
      start: offset + range.start,
    };
  });
};

/** Matches in one content stream, at most `limit`, or the stream itself as a candidate when nothing maps. */
const streamSources = async (id: string, search: StreamSearch, limit: number): Promise<TextSource[]> => {
  const object = search.objects.get(id)!;

  try {
    const stream = await search.readStream(id, 'decoded');
    const matches = stream.error ? [] : sourceTextMatches(stream.text, search.fonts, search.term);

    // Retain candidate streams even when font decoding / text reconstruction is unsupported.
    if (!matches.length) {
      return [{ bytes: stream.bytes, id, incomplete: isPartial(stream), ranges: [] }];
    }

    const original = !search.encrypted && !object.stream!.filters.length ? object.stream?.range : undefined;
    const incomplete = isPartial(stream) || contentInstructions(stream.text).incomplete;

    return matches.slice(0, limit).map((ranges) => {
      return {
        bytes: stream.bytes,
        id,
        incomplete,
        originalRanges: original ? shiftRanges(ranges, original.start) : undefined,
        ranges,
      };
    });
  } catch {
    return [{ bytes: new Uint8Array(), id, incomplete: true, ranges: [] }];
  }
};

/** A page's text sources, at most MAX_TEXT_SOURCES of them. */
export interface PageTextSourceList {
  sources: TextSource[];
  /** True when the page reached the limit, so later matches or content streams were not read. */
  limited: boolean;
  /** True when /Contents had more than MAX_CONTENT_REFERENCES references, so streams after them were not read. */
  contentsLimited: boolean;
  /** True when the search ran out of time for mapping before this page was done, so its sources may be partial or missing. */
  mappingStopped: boolean;
}
/** Sources from each content stream until the page limit, the mapping time or the list's end; null when cancelled. */
const streamSourceList = async (
  contentIds: string[],
  search: StreamSearch,
  cancelled: () => boolean,
  state: PageTextSearchState
): Promise<{ mappingStopped: boolean; read: number; sources: TextSource[] } | null> => {
  const sources: TextSource[] = [];
  let read = 0;

  for (const id of contentIds) {
    await state.pause();
    if (cancelled()) {
      return null;
    }

    if (sources.length >= MAX_TEXT_SOURCES) {
      break;
    }

    if (state.outOfTime()) {
      return { mappingStopped: true, read, sources };
    }

    // One more than fits shows whether this stream had matches past the limit.
    sources.push(...(await streamSources(id, search, MAX_TEXT_SOURCES + 1 - sources.length)));
    read++;
  }

  return { mappingStopped: false, read, sources };
};

export const pageTextSourceList = async (
  page: PdfObjectRecord,
  objects: Map<string, PdfObjectRecord>,
  term: string,
  readStream: ReadDecoded,
  encrypted: boolean,
  cancelled: () => boolean,
  state = pageTextSearchState(objects)
): Promise<PageTextSourceList> => {
  const empty: PageTextSourceList = { contentsLimited: false, limited: false, mappingStopped: false, sources: [] };
  const fonts = state.outOfTime() ? null : await pageFonts(page, objects, readStream, cancelled, state);

  if (!fonts) {
    return { ...empty, mappingStopped: !cancelled() };
  }

  const { complete, ids: contentIds } = pageContentIds(page, objects);
  const list = await streamSourceList(contentIds, { encrypted, fonts, objects, readStream, term }, cancelled, state);

  if (!list) {
    return empty;
  }

  const { mappingStopped, read, sources } = list;
  const limited = sources.length > MAX_TEXT_SOURCES || (!mappingStopped && read < contentIds.length);

  return { contentsLimited: !complete && !limited, limited, mappingStopped, sources: sources.slice(0, MAX_TEXT_SOURCES) };
};

export interface TextSource {
  id: string;
  bytes: Uint8Array;
  /** Exact syntax bytes that encode the matching text, excluding kerning/operators. */
  ranges: ByteRange[];
  originalRanges?: ByteRange[];
  incomplete: boolean;
}
export interface PageTextLocation {
  pageId: string;
  pageNumber: number;
  count: number;
  snippet: string;
  sources: TextSource[];
  /** True when the source list stopped at MAX_TEXT_SOURCES. */
  sourcesLimited: boolean;
  /** True when streams after the first MAX_CONTENT_REFERENCES /Contents references were not read. */
  contentsLimited: boolean;
  /** True when mapping ran out of time before this page was done. */
  mappingStopped: boolean;
  matches: SearchMatch[];
}
type EncodedByte = {
  value: number;
  start: number;
  end: number;
};
type Decode = (bytes: EncodedByte[]) => {
  text: string;
  ranges: ByteRange[];
};
type Decoder = { decode: Decode; widths: ReturnType<typeof codeWidths> };
