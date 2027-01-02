/**
 * A strict reader for PDF syntax that every parser splits the same way. Readers recover from malformed syntax in their own ways,
 * so what the inspector works out for PDFium is only certain for a file this accepts. It turns down anything unusual, including
 * syntax PDFium reads without trouble.
 *
 * It builds no values, and works within a budget of steps. Each byte it reads or compares costs one. Decoding a stream costs steps
 * for its data in the file before it starts, and for the decoded data, which can't grow past what the budget has left. It gives up on
 * a file that needs more. Only the search for the end of a stream's data is nearly free, and it passes each byte once.
 */
import { MAX_PLAIN_FILE_STEPS, MAX_PLAIN_KEYS, MAX_PLAIN_PART_STEPS } from './limits.ts';

/** PDFium's highest object number. */
const MAX_OBJECT_NUMBER = 24 * 1024 * 1024;
const MAX_GENERATION = 65_535;
const MAX_DEPTH = 30;
/** PDFium reads a larger integer as negative for some keys and as written for others. One that needs more than 32 bits is 0. */
const MAX_INTEGER = 2 ** 31 - 1;
/** The highest integer that is plain for a key whose number no check relies on, such as an encrypted file's /P without its sign. */
const MAX_UNSIGNED_INTEGER = 2 ** 32 - 1;
const MAX_DIGITS = 10;
/** The widest field of a cross-reference stream that every reader reads whole. PDFium drops the bytes before the last four of a wider one. */
const MAX_FIELD_BYTES = 4;
/** Below the lengths at which PDFium cuts words and strings. */
const MAX_WORD_BYTES = 200;
const MAX_STRING_BYTES = 30_000;
/** How far from the end of the file PDFium looks for the last `startxref`. */
const STARTXREF_SEARCH_BYTES = 4096;
/** The engine builds the whole dictionary of a stream it decodes, so a longer one isn't decoded. */
const MAX_DECODED_DICTIONARY_BYTES = 64 * 1024;
/** What decoding a stream costs besides its data. */
const DECODE_STEPS = 2000;
/** What each byte of a stream's data in the file costs to decode. Deflated data can take this much work and inflate to nothing. */
const ENCODED_BYTE_STEPS = 8;
/** What undoing the predictor costs for each row. */
const PREDICTOR_ROW_STEPS = 10;
/** What each `e` in a stream's data costs besides its byte, for a check that counts them. The search for the end stops at every one. */
const SEARCH_STOP_STEPS = 8;
/** Dictionaries with more keys than this are checked for repeated ones by sorting. */
const MAX_PAIRED_KEYS = 16;
const ROW_BYTES = 20;

/** The keys the file check reads the values of. */
const READ_KEYS = [
  'BitsPerComponent',
  'Colors',
  'Columns',
  'DecodeParms',
  'EarlyChange',
  'Encrypt',
  'Filter',
  'First',
  'Index',
  'Length',
  'N',
  'Predictor',
  'Prev',
  'Size',
  'Type',
  'W',
  'XRefStm',
] as const;

/**
 * The keys whose values PDFium looks up in a trailer or a stream while it loads the cross-references. It keeps an object such a value
 * refers to, even when it then rebuilds them.
 */
const LOADED_KEYS = ['Index', 'Prev', 'Size', 'Type', 'W', 'XRefStm'] as const;

/** The keys whose numbers a check relies on, here or in the page count, and those that say how a file is encrypted. */
const RELIED_ON_KEYS = [...READ_KEYS, 'Count', 'R', 'V'];

/** Where the values of a dictionary's `READ_KEYS` start. */
type Entries = Map<(typeof READ_KEYS)[number], number>;

/** What the file check needs from a part: the dictionary of a trailer or a stream, and where a stream's object starts. */
interface Part {
  entries?: Entries;
  stream?: { dataBytes: number; dictionaryBytes: number; objectNumber: number; offset: number };
}

/**
 * Gives the decoded data of the stream object at an offset, `limit` when it inflates to more than `maxBytes`, or undefined when the
 * inspector can't read it.
 */
type StreamDecoder = (objectNumber: number, offset: number, maxBytes: number) => Uint8Array | 'limit' | undefined;

/** Decodes the stream being checked. `rowBytes` is the length of its rows when it has a predictor. */
type Decode = (rowBytes?: number) => Uint8Array;

/**
 * The steps a check has left, and the most dictionary keys it held at once. `countsStreamData` makes each byte of a stream's data cost a
 * step too, for checks of separate objects: their data can overlap, so the search for its end can pass the same bytes many times.
 */
export interface SyntaxBudget {
  countsStreamData: boolean;
  heldKeys: number;
  steps: number;
}

export const syntaxBudget = (steps: number, countsStreamData = false): SyntaxBudget => {
  return { countsStreamData, heldKeys: 0, steps };
};

class UnusualSyntax extends Error {}

/** Thrown when a check takes more than it may, whatever the syntax is like. */
class OverBudget extends Error {}

/** What a check finds: plain syntax, something else, or nothing for certain, as it would take too much. */
export type SyntaxFinding = 'plain' | 'unusual' | 'unchecked';

const SPACE = 1;
const DELIMITER = 2;
const REGULAR = 3;

/** What each byte is. Bytes outside printable ASCII have no kind. */
const BYTE_KINDS = Uint8Array.from({ length: 256 }, (_, byte) => {
  if ([0, 9, 10, 12, 13, 32].includes(byte)) {
    return SPACE;
  }

  if ('()<>[]{}/%'.includes(String.fromCharCode(byte))) {
    return DELIMITER;
  }

  return byte > 0x20 && byte < 0x7f ? REGULAR : 0;
});

const isDigit = (byte: number) => {
  return byte >= 0x30 && byte <= 0x39;
};

const isHexDigit = (byte: number) => {
  const lower = byte | 0x20;

  return isDigit(byte) || (lower >= 0x61 && lower <= 0x66);
};

const requireThat = (plain: boolean) => {
  if (!plain) {
    throw new UnusualSyntax();
  }
};

const requireBudget = (enough: boolean) => {
  if (!enough) {
    throw new OverBudget();
  }
};

const findingOf = (read: () => void): SyntaxFinding => {
  try {
    read();

    return 'plain';
  } catch (error) {
    if (error instanceof OverBudget) {
      return 'unchecked';
    }

    if (error instanceof UnusualSyntax) {
      return 'unusual';
    }

    throw error;
  }
};

const tokenReader = (bytes: Uint8Array, start: number, budget: SyntaxBudget) => {
  let at = start;

  const spend = (steps: number) => {
    budget.steps -= steps;
    requireBudget(budget.steps >= 0);
  };

  const skipSpace = () => {
    const from = at;

    while (at < bytes.length && BYTE_KINDS[bytes[at]] === SPACE) {
      at++;
    }

    spend(at - from);
  };

  /** Whether the bytes at an offset spell a text. */
  const spells = (text: string, offset = at) => {
    for (let index = 0; index < text.length; index++) {
      if (bytes[offset + index] !== text.charCodeAt(index)) {
        return false;
      }
    }

    return true;
  };

  /** Moves past a run of printable characters up to whitespace or a delimiter, and returns where it starts. */
  const word = () => {
    const from = at;

    while (at < bytes.length && BYTE_KINDS[bytes[at]] === REGULAR) {
      at++;
    }

    requireThat(at - from <= MAX_WORD_BYTES && (at >= bytes.length || BYTE_KINDS[bytes[at]] !== 0));
    spend(at - from);

    return from;
  };

  /** The value of the digits between two offsets, or -1 when there's anything else, nothing or too many of them. */
  const digits = (from: number, to: number) => {
    let value = to > from && to - from <= MAX_DIGITS ? 0 : -1;

    for (let offset = from; offset < to && value >= 0; offset++) {
      value = isDigit(bytes[offset]) ? value * 10 + bytes[offset] - 0x30 : -1;
    }

    return value;
  };

  const integer = (max: number) => {
    skipSpace();

    const from = word();
    const value = digits(from, at);

    requireThat(value >= 0 && value <= max);

    return value;
  };

  const keyword = (text: string) => {
    skipSpace();

    const from = word();

    requireThat(at - from === text.length && spells(text, from));
  };

  const symbol = (text: string) => {
    requireThat(spells(text));
    at += text.length;
    spend(text.length);
  };

  return {
    atEnd: () => {
      return at >= bytes.length;
    },
    bytes,
    digits,
    integer,
    keyword,
    peek: () => {
      return bytes[at];
    },
    position: () => {
      return at;
    },
    seek: (offset: number) => {
      at = offset;
    },
    skipSpace,
    spells,
    spend,
    spendData: (count: number) => {
      spend(budget.countsStreamData ? count : 0);
    },
    symbol,
    word,
  };
};

type Tokens = ReturnType<typeof tokenReader>;

/** Reads a string, whose parentheses match apart from escaped ones. */
const readString = (tokens: Tokens) => {
  const { bytes } = tokens;
  const from = tokens.position();
  const last = Math.min(bytes.length, from + MAX_STRING_BYTES);
  let depth = 0;
  let at = from;

  do {
    requireThat(at < last);

    const byte = bytes[at];

    if (byte === 0x28) {
      depth++;
    } else if (byte === 0x29) {
      depth--;
    }

    at += byte === 0x5c ? 2 : 1;
  } while (depth > 0);

  tokens.spend(at - from);
  tokens.seek(at);
};

const readHexString = (tokens: Tokens) => {
  const from = tokens.position();

  tokens.symbol('<');

  for (tokens.skipSpace(); !tokens.spells('>'); tokens.skipSpace()) {
    const start = tokens.word();

    requireThat(tokens.position() > start && tokens.position() - from < MAX_STRING_BYTES);

    for (let at = start; at < tokens.position(); at++) {
      requireThat(isHexDigit(tokens.bytes[at]));
    }
  }

  tokens.symbol('>');
};

/** Reads a name, and returns where it starts after its slash. A `#` has to start an escape. */
const readName = (tokens: Tokens, escapes = true) => {
  const { bytes } = tokens;

  tokens.symbol('/');

  const from = tokens.word();

  requireThat(tokens.position() > from);

  for (let at = from; at < tokens.position(); at++) {
    requireThat(bytes[at] !== 0x23 || (escapes && isHexDigit(bytes[at + 1]) && isHexDigit(bytes[at + 2])));
  }

  return from;
};

/** Reads the rest of a reference after an integer, or nothing when it isn't one. */
const readReference = (tokens: Tokens, objectNumber: number) => {
  const from = tokens.position();

  tokens.skipSpace();

  const start = tokens.word();
  const generation = tokens.position() - start <= 5 ? tokens.digits(start, tokens.position()) : -1;

  if (generation >= 0) {
    tokens.skipSpace();

    const keyword = tokens.word();

    if (tokens.position() === keyword + 1 && tokens.spells('R', keyword)) {
      requireThat(objectNumber > 0 && objectNumber <= MAX_OBJECT_NUMBER && generation <= MAX_GENERATION);

      return true;
    }
  }

  tokens.seek(from);

  return false;
};

/** Whether the bytes between two offsets are a number with a sign or a decimal point. */
const isSignedOrDecimal = ({ bytes, digits }: Tokens, from: number, to: number) => {
  const start = bytes[from] === 0x2b || bytes[from] === 0x2d ? from + 1 : from;
  let point = start;

  while (point < to && bytes[point] !== 0x2e) {
    point++;
  }

  const isDigits = (first: number, last: number) => {
    return last <= first || digits(first, last) >= 0;
  };

  return (point > start || point + 1 < to) && isDigits(start, point) && isDigits(point + 1, to) && digits(start, point) < MAX_INTEGER;
};

const isNamed = (tokens: Tokens, offset: number | undefined, name: string) => {
  const end = (offset ?? 0) + 1 + name.length;

  return offset !== undefined && tokens.spells(`/${name}`, offset) && BYTE_KINDS[tokens.bytes[end]] !== REGULAR;
};

/** Whether no check relies on the number of a key, which starts at an offset after its slash. */
const isUnrelatedKey = (tokens: Tokens, key: number | undefined) => {
  return (
    key !== undefined &&
    !RELIED_ON_KEYS.some((name) => {
      return isNamed(tokens, key - 1, name);
    })
  );
};

/** Reads a number, a reference or a literal. `key` is where the key it belongs to starts, if it is in a dictionary. */
const readWord = (tokens: Tokens, key?: number) => {
  const from = tokens.word();
  const to = tokens.position();
  const value = tokens.digits(from, to);

  if (value >= 0) {
    requireThat(value <= MAX_INTEGER || (value <= MAX_UNSIGNED_INTEGER && isUnrelatedKey(tokens, key)));
    readReference(tokens, value);

    return;
  }

  requireThat(
    isSignedOrDecimal(tokens, from, to) ||
      ['true', 'false', 'null'].some((literal) => {
        return to - from === literal.length && tokens.spells(literal, from);
      })
  );
};

/** Orders two names by their bytes, and gives 0 when they're the same. Each byte compared costs a step. */
const compareNames = ({ bytes, spend }: Tokens, a: number, b: number) => {
  let length = 0;

  while (BYTE_KINDS[bytes[a + length]] === REGULAR && bytes[a + length] === bytes[b + length]) {
    length++;
  }

  spend(length + 1);

  const nextA = BYTE_KINDS[bytes[a + length]] === REGULAR ? bytes[a + length] : 0;
  const nextB = BYTE_KINDS[bytes[b + length]] === REGULAR ? bytes[b + length] : 0;

  return nextA - nextB;
};

/** Requires the names from an index on to differ. */
const requireDistinct = (tokens: Tokens, names: number[], first: number) => {
  if (names.length - first > MAX_PAIRED_KEYS) {
    const sorted = names.slice(first).toSorted((a, b) => {
      return compareNames(tokens, a, b);
    });

    for (let index = 1; index < sorted.length; index++) {
      requireThat(compareNames(tokens, sorted[index - 1], sorted[index]) !== 0);
    }

    return;
  }

  for (let a = first; a < names.length; a++) {
    for (let b = a + 1; b < names.length; b++) {
      requireThat(compareNames(tokens, names[a], names[b]) !== 0);
    }
  }
};

/** Moves to the end of the comment that starts here. */
const skipComment = (tokens: Tokens) => {
  const { bytes } = tokens;
  const from = tokens.position();
  let at = from;

  while (at < bytes.length && bytes[at] !== 0x0a && bytes[at] !== 0x0d) {
    at++;
  }

  tokens.spend(at - from);
  tokens.seek(at);
};

/** Reads values, whose dictionaries share one list of where the keys start in those still open. */
const valueReader = (tokens: Tokens, budget: SyntaxBudget) => {
  const keys: number[] = [];

  const readArray = (depth: number) => {
    tokens.symbol('[');

    for (tokens.skipSpace(); !tokens.spells(']'); tokens.skipSpace()) {
      readValue(depth + 1);
    }

    tokens.symbol(']');
  };

  const readDictionary = (depth: number, visit?: (key: number, keyEnd: number) => void, skip = tokens.skipSpace) => {
    const first = keys.length;

    tokens.symbol('<<');

    for (skip(); !tokens.spells('>>'); skip()) {
      keys.push(readName(tokens, false));
      budget.heldKeys = Math.max(budget.heldKeys, keys.length);
      requireBudget(keys.length <= MAX_PLAIN_KEYS);

      const keyEnd = tokens.position();

      tokens.skipSpace();
      visit?.(keys[keys.length - 1], keyEnd);
      readValue(depth + 1);
    }

    tokens.symbol('>>');
    requireDistinct(tokens, keys, first);
    keys.length = first;
  };

  const readValue = (depth: number) => {
    requireThat(depth < MAX_DEPTH);

    const byte = tokens.peek();

    if (byte === 0x5b) {
      readArray(depth);
    } else if (byte === 0x2f) {
      readName(tokens);
    } else if (byte === 0x28) {
      readString(tokens);
    } else if (byte !== 0x3c) {
      readWord(tokens, keys.at(-1));
    } else if (tokens.spells('<<')) {
      readDictionary(depth);
    } else {
      readHexString(tokens);
    }
  };

  /** Reads a dictionary that isn't inside another value. `skip` moves past what may come before a key. */
  const readEntries = (skip?: () => void) => {
    const entries: Entries = new Map();

    const visit = (from: number, end: number) => {
      const key = READ_KEYS.find((name) => {
        return name.length === end - from && tokens.spells(name, from);
      });

      if (key) {
        entries.set(key, tokens.position());
      }
    };

    readDictionary(0, visit, skip);

    return entries;
  };

  return { readEntries, readValue };
};

type Values = ReturnType<typeof valueReader>;

const readerAt = (bytes: Uint8Array, offset: number, budget: SyntaxBudget) => {
  const tokens = tokenReader(bytes, offset, budget);

  return { budget, tokens, values: valueReader(tokens, budget) };
};

type Reader = ReturnType<typeof readerAt>;

/** Reads the value of a key again, without moving on. It has to be there. */
const readAt = (tokens: Tokens, offset: number | undefined, read: () => void) => {
  const from = tokens.position();

  requireThat(offset !== undefined);
  tokens.seek(offset ?? from);
  read();
  tokens.seek(from);
};

const integerAt = (tokens: Tokens, offset: number | undefined) => {
  let value = 0;

  readAt(tokens, offset, () => {
    value = tokens.integer(MAX_INTEGER);
    requireThat(!readReference(tokens, value));
  });

  return value;
};

/** Requires the values PDFium looks up while it loads the cross-references not to be references. */
const requireDirectValues = (tokens: Tokens, entries: Entries) => {
  for (const key of LOADED_KEYS) {
    if (entries.has(key)) {
      readAt(tokens, entries.get(key), () => {
        tokens.skipSpace();

        if (tokens.digits(tokens.position(), tokens.position() + 1) >= 0) {
          requireThat(!readReference(tokens, tokens.integer(MAX_INTEGER)));
        }
      });
    }
  }
};

/** Visits the integers of an array, and returns how many it has. It has to have some, and nothing else. */
const visitIntegers = (tokens: Tokens, offset: number | undefined, visit: (value: number, index: number) => void) => {
  let count = 0;

  readAt(tokens, offset, () => {
    tokens.symbol('[');

    for (tokens.skipSpace(); !tokens.spells(']'); tokens.skipSpace()) {
      visit(tokens.integer(MAX_INTEGER), count);
      count++;
    }
  });

  requireThat(count > 0);

  return count;
};

/** Moves to the first `endstream` and returns where it is. */
const streamDataEnd = (tokens: Tokens) => {
  const { bytes } = tokens;
  const from = tokens.position();
  let end = bytes.indexOf(0x65, from);

  while (end !== -1 && !tokens.spells('endstream', end)) {
    // PDFium can take this for the end of the data too.
    requireThat(!tokens.spells('endobj', end));
    tokens.spend(1);
    tokens.spendData(SEARCH_STOP_STEPS);
    end = bytes.indexOf(0x65, end + 1);
  }

  tokens.spendData((end === -1 ? bytes.length : end) - from);
  requireThat(end !== -1);
  tokens.seek(end);

  return end;
};

/** Reads stream data that the first `endstream` ends, where /Length says it does, and returns how long it is up to there. */
const readStreamData = (tokens: Tokens, length: number) => {
  tokens.keyword('stream');
  tokens.symbol(tokens.spells('\r') ? '\r\n' : '\n');

  const from = tokens.position();
  const end = streamDataEnd(tokens);
  const dataEnd = from + length;
  const lineEnd = String.fromCharCode(...tokens.bytes.subarray(dataEnd, Math.min(end, dataEnd + 3)));

  requireThat(dataEnd <= end && ['', '\n', '\r', '\r\n'].includes(lineEnd));
  tokens.keyword('endstream');

  return end - from;
};

/** Reads an object from its header to its `endobj`, and returns what it has when it's a stream. An empty object is plain. */
const readObject = (tokens: Tokens, values: Values): Part => {
  const offset = tokens.position();
  const objectNumber = tokens.integer(MAX_OBJECT_NUMBER);

  requireThat(objectNumber > 0);
  tokens.integer(MAX_GENERATION);
  tokens.keyword('obj');
  tokens.skipSpace();

  const entries = tokens.spells('<<') ? values.readEntries() : undefined;

  if (!entries && !tokens.spells('endobj')) {
    values.readValue(0);
  }

  const dictionaryBytes = tokens.position() - offset;

  tokens.skipSpace();

  if (!entries || !tokens.spells('stream')) {
    tokens.keyword('endobj');

    return {};
  }

  // PDFium's scan can't look up a /Length that is a reference, so it searches for the end of the data.
  const dataBytes = readStreamData(tokens, integerAt(tokens, entries.get('Length')));

  tokens.keyword('endobj');

  return { entries, stream: { dataBytes, dictionaryBytes, objectNumber, offset } };
};

/** Reads a trailer. ReportLab writes a comment between two of its entries, and every reader skips one there. */
const readTrailer = (tokens: Tokens, values: Values): Part => {
  const skip = () => {
    for (tokens.skipSpace(); tokens.spells('%'); tokens.skipSpace()) {
      skipComment(tokens);
    }
  };

  tokens.keyword('trailer');
  tokens.skipSpace();

  return { entries: values.readEntries(skip) };
};

/** Reads an xref table row, such as `0000000015 00000 n` and a two-byte line end. */
const readRow = (tokens: Tokens) => {
  const { bytes, digits } = tokens;
  const from = tokens.position();
  const isRow = digits(from, from + 10) >= 0 && bytes[from + 10] === 0x20 && digits(from + 11, from + 16) >= 0 && bytes[from + 16] === 0x20;

  requireThat(isRow && (tokens.spells('n', from + 17) || tokens.spells('f', from + 17)));
  requireThat(
    [' \n', ' \r', '\r\n'].some((end) => {
      return tokens.spells(end, from + 18);
    })
  );
  tokens.spend(ROW_BYTES);
  tokens.seek(from + ROW_BYTES);
};

/** Reads an xref table and its trailer. */
const readTable = (tokens: Tokens, values: Values) => {
  tokens.keyword('xref');

  for (tokens.skipSpace(); !tokens.spells('trailer'); tokens.skipSpace()) {
    tokens.integer(MAX_OBJECT_NUMBER);

    const count = tokens.integer(MAX_OBJECT_NUMBER);

    tokens.skipSpace();

    for (let row = 0; row < count; row++) {
      readRow(tokens);
    }
  }

  return readTrailer(tokens, values);
};

/** Reads one of the parts a file is made of. Comments are plain only between them, and between the entries of a trailer. */
const readPart = (tokens: Tokens, values: Values): Part => {
  if (tokens.spells('xref')) {
    return readTable(tokens, values);
  }

  if (tokens.spells('trailer')) {
    return readTrailer(tokens, values);
  }

  if (tokens.spells('%')) {
    skipComment(tokens);
  } else if (tokens.spells('startxref')) {
    tokens.keyword('startxref');
    tokens.integer(Number.MAX_SAFE_INTEGER);
    tokens.skipSpace();
    // PDFium doesn't use a last startxref without this.
    tokens.symbol('%%EOF');
    requireThat(tokens.atEnd() || BYTE_KINDS[tokens.peek()] === SPACE);
  } else {
    return readObject(tokens, values);
  }

  return {};
};

/** Reads the numbers and offsets an object stream starts with. An entry takes three bytes at least. */
const readPackedHeader = (tokens: Tokens, count: number) => {
  requireThat(count > 0 && count * 3 <= tokens.bytes.length);

  const numbers = new Int32Array(count);
  const offsets = new Int32Array(count);

  for (let index = 0; index < count; index++) {
    numbers[index] = tokens.integer(MAX_OBJECT_NUMBER);
    offsets[index] = tokens.integer(tokens.bytes.length);
  }

  tokens.skipSpace();
  numbers.sort();
  requireThat(
    numbers.every((number, index) => {
      return number > 0 && number !== numbers[index - 1];
    })
  );

  return offsets;
};

/** Whether a stream's data is as it is in the file or only deflated. Other filters are where decoders differ. */
const isDeflatedAtMost = (tokens: Tokens, entries: Entries) => {
  return !entries.has('Filter') || isNamed(tokens, entries.get('Filter'), 'FlateDecode');
};

/**
 * Requires a stream's predictor, if it has one, to be a PNG one for rows of the given length. The decoded data then gives the number
 * of rows, so its steps cover the work of undoing the predictor.
 */
const requireRowPredictor = ({ tokens, values }: Reader, entries: Entries, rowBytes: number) => {
  if (!entries.has('DecodeParms')) {
    return;
  }

  readAt(tokens, entries.get('DecodeParms'), () => {
    const settings = values.readEntries();
    const predictor = integerAt(tokens, settings.get('Predictor'));

    requireThat(rowBytes > 0 && predictor >= 10 && predictor <= 15 && integerAt(tokens, settings.get('Columns')) === rowBytes);
    requireThat(!settings.has('Colors') || integerAt(tokens, settings.get('Colors')) === 1);
    requireThat(!settings.has('BitsPerComponent') || integerAt(tokens, settings.get('BitsPerComponent')) === 8);
    // Only LZW data uses this, but PDFium looks it up for deflated data too, and keeps an object it refers to.
    requireThat(!settings.has('EarlyChange') || integerAt(tokens, settings.get('EarlyChange')) >= 0);
  });
};

/** Checks an object stream: the numbers and offsets of its objects, and each object. */
const checkObjectStream = ({ budget, tokens: file }: Reader, entries: Entries, decode: Decode) => {
  requireThat(isDeflatedAtMost(file, entries) && !entries.has('DecodeParms'));

  const first = integerAt(file, entries.get('First'));
  const count = integerAt(file, entries.get('N'));
  const { tokens, values } = readerAt(decode(), 0, budget);
  const offsets = readPackedHeader(tokens, count);

  for (const offset of offsets) {
    requireThat(tokens.position() === first + offset && !tokens.atEnd());
    values.readValue(0);
    tokens.skipSpace();
  }

  requireThat(tokens.atEnd());
};

/** Checks that a cross-reference stream has the rows its dictionary announces, unless it lacks what it takes to know them. */
const checkCrossReferenceStream = (reader: Reader, entries: Entries, decode: Decode) => {
  const { tokens } = reader;
  const size = entries.has('Size') ? integerAt(tokens, entries.get('Size')) : undefined;
  let rowBytes = 0;
  let rows = size ?? 0;

  const dropped: { bytes: number; start: number }[] = [];

  const widths = visitIntegers(tokens, entries.get('W'), (width) => {
    if (width > MAX_FIELD_BYTES) {
      dropped.push({ bytes: width - MAX_FIELD_BYTES, start: rowBytes });
    }

    rowBytes += width;
  });

  if (entries.has('Index')) {
    rows = 0;

    const integers = visitIntegers(tokens, entries.get('Index'), (value, index) => {
      rows += index % 2 ? value : 0;
    });

    requireThat(integers % 2 === 0);
  }

  requireThat(widths <= 3 && isDeflatedAtMost(tokens, entries));
  requireRowPredictor(reader, entries, rowBytes);

  const data = decode(entries.has('DecodeParms') ? rowBytes : undefined);

  requireThat(widths < 3 || size === undefined || rows * rowBytes === data.length);

  for (const { bytes, start } of dropped) {
    tokens.spend(data.length);
    requireThat(
      data.every((byte, at) => {
        return byte === 0 || at % rowBytes < start || at % rowBytes >= start + bytes;
      })
    );
  }
};

const STREAM_CHECKS = [
  { check: checkObjectStream, key: 'First', type: 'ObjStm' },
  { check: checkCrossReferenceStream, key: 'W', type: 'XRef' },
] as const;

/** Checks a stream PDFium may read objects or cross-references from, going by its /Type or by a key only such a stream has. */
const checkStream = (reader: Reader, { entries, stream }: Required<Part>, decode: StreamDecoder) => {
  const { budget, tokens } = reader;
  const decoded: Decode = (rowBytes) => {
    const byteSteps = rowBytes ? 1 + PREDICTOR_ROW_STEPS / rowBytes : 1;

    requireBudget(stream.dictionaryBytes <= MAX_DECODED_DICTIONARY_BYTES);
    tokens.spend(DECODE_STEPS + stream.dataBytes * ENCODED_BYTE_STEPS);

    const data = decode(stream.objectNumber, stream.offset, Math.floor(budget.steps / byteSteps));

    if (data === undefined) {
      throw new UnusualSyntax();
    }

    if (data === 'limit') {
      throw new OverBudget();
    }

    tokens.spend(Math.ceil(data.length * byteSteps));

    return data;
  };

  for (const { check, key, type } of STREAM_CHECKS) {
    const isTyped = isNamed(tokens, entries.get('Type'), type);

    requireThat(isTyped === entries.has(key));

    if (isTyped) {
      check(reader, entries, decoded);
    }
  }
};

/** Reads every part of a file, and returns where the last `startxref` is. */
const readParts = (bytes: Uint8Array, decode: StreamDecoder, budget: SyntaxBudget) => {
  const reader = readerAt(bytes, 0, budget);
  const { tokens, values } = reader;
  let startXref = -1;

  requireThat(tokens.spells('%PDF-'));

  for (; !tokens.atEnd(); tokens.skipSpace()) {
    startXref = tokens.spells('startxref') ? tokens.position() : startXref;

    const { entries, stream } = readPart(tokens, values);

    requireThat(!entries?.has('Encrypt'));

    if (entries) {
      requireDirectValues(tokens, entries);
    }

    if (entries && stream) {
      checkStream(reader, { entries, stream }, decode);
    }
  }

  return startXref;
};

/** Where the last `startxref` in the part of the file PDFium searches is, even inside a comment, a string or a stream. */
const lastStartXref = (bytes: Uint8Array) => {
  const from = Math.max(0, bytes.length - STARTXREF_SEARCH_BYTES);
  const at = String.fromCharCode(...bytes.subarray(from)).lastIndexOf('startxref');

  return at === -1 ? undefined : from + at;
};

/** Checks the trailer, or the object, at an offset. */
export const checkPlainPart = (bytes: Uint8Array, offset: number, budget = syntaxBudget(MAX_PLAIN_PART_STEPS)) => {
  return findingOf(() => {
    const { tokens, values } = readerAt(bytes, offset, budget);

    readPart(tokens, values);
  });
};

/** Checks the object at an offset, which has to start there. For an object stream, `decoded` is its data, which is checked too. */
export const checkPlainObject = (bytes: Uint8Array, offset: number, decoded: Uint8Array | undefined, budget: SyntaxBudget) => {
  return findingOf(() => {
    const reader = readerAt(bytes, offset, budget);
    const { entries } = readObject(reader.tokens, reader.values);

    if (decoded) {
      requireThat(entries !== undefined);

      checkObjectStream(reader, entries ?? new Map(), () => {
        return decoded;
      });
    }
  });
};

/** Checks a whole file. An encrypted one isn't plain. */
export const checkPlainFile = (bytes: Uint8Array, decode: StreamDecoder, budget = syntaxBudget(MAX_PLAIN_FILE_STEPS)) => {
  return findingOf(() => {
    requireThat(readParts(bytes, decode, budget) === lastStartXref(bytes));
  });
};
