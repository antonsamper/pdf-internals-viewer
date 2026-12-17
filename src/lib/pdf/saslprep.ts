type CodePointRange = readonly [start: number, end: number];

// RFC 3454 tables, as read from Python's `stringprep` module. Each list is sorted and its ranges don't overlap.
const MAPPED_TO_NOTHING: readonly CodePointRange[] = [
  [0xad, 0xad],
  [0x34f, 0x34f],
  [0x1806, 0x1806],
  [0x180b, 0x180d],
  [0x200b, 0x200d],
  [0x2060, 0x2060],
  [0xfe00, 0xfe0f],
  [0xfeff, 0xfeff],
];

const NON_ASCII_SPACES: readonly CodePointRange[] = [
  [0xa0, 0xa0],
  [0x1680, 0x1680],
  [0x2000, 0x200b],
  [0x202f, 0x202f],
  [0x205f, 0x205f],
  [0x3000, 0x3000],
];

/** Tables C.1.2 and C.2.1 to C.9, the characters SASLprep prohibits, merged. */
const PROHIBITED: readonly CodePointRange[] = [
  [0x0, 0x1f],
  [0x7f, 0xa0],
  [0x340, 0x341],
  [0x6dd, 0x6dd],
  [0x70f, 0x70f],
  [0x1680, 0x1680],
  [0x180e, 0x180e],
  [0x2000, 0x200f],
  [0x2028, 0x202f],
  [0x205f, 0x2063],
  [0x206a, 0x206f],
  [0x2ff0, 0x2ffb],
  [0x3000, 0x3000],
  [0xd800, 0xf8ff],
  [0xfdd0, 0xfdef],
  [0xfeff, 0xfeff],
  [0xfff9, 0xffff],
  [0x1d173, 0x1d17a],
  [0x1fffe, 0x1ffff],
  [0x2fffe, 0x2ffff],
  [0x3fffe, 0x3ffff],
  [0x4fffe, 0x4ffff],
  [0x5fffe, 0x5ffff],
  [0x6fffe, 0x6ffff],
  [0x7fffe, 0x7ffff],
  [0x8fffe, 0x8ffff],
  [0x9fffe, 0x9ffff],
  [0xafffe, 0xaffff],
  [0xbfffe, 0xbffff],
  [0xcfffe, 0xcffff],
  [0xdfffe, 0xdffff],
  [0xe0001, 0xe0001],
  [0xe0020, 0xe007f],
  [0xefffe, 0x10ffff],
];

const inTable = (table: readonly CodePointRange[], codePoint: number) => {
  return table.some(([start, end]) => {
    return codePoint >= start && codePoint <= end;
  });
};

/**
 * Prepares a password for AES-256 encryption (revisions 5 and 6) with the SASLprep profile of stringprep (RFC 4013), as
 * PDF 2.0 asks. Returns `undefined` when the result holds a prohibited character, because a writer can't have prepared such
 * a password. The bidirectional and unassigned code point checks are left out: they only reject passwords, and the
 * inspector always tries the password as typed first.
 */
export const saslPrep = (password: string): string | undefined => {
  let mapped = '';

  // A lone surrogate is kept, so the prohibited check sees it (table C.5).
  for (const character of password) {
    const codePoint = character.codePointAt(0)!;

    // U+200B is in both tables. RFC 4013 maps it to nothing.
    if (inTable(MAPPED_TO_NOTHING, codePoint)) {
      continue;
    }

    mapped += inTable(NON_ASCII_SPACES, codePoint) ? ' ' : character;
  }

  const normalized = mapped.normalize('NFKC');

  for (const character of normalized) {
    if (inTable(PROHIBITED, character.codePointAt(0)!)) {
      return undefined;
    }
  }

  return normalized;
};
