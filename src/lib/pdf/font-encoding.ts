import type { PdfObjectRecord, PdfValue } from './types';

import fontEncodings from '../../generated/font-encodings.json';
import { resolveValue } from './content-stream';
import { property, resolved } from './navigation';

const ENCODINGS = new Map(Object.entries(fontEncodings.encodings));
const GLYPHS = new Map(
  Object.entries(fontEncodings.glyphs).map(([name, code]) => {
    return [name, String.fromCharCode(code)];
  })
);

/** Stands for a code whose character isn't known. */
export const UNKNOWN = '\ufffd';
const BASE_FONTS = [
  'Helvetica',
  'Helvetica-Bold',
  'Helvetica-Oblique',
  'Helvetica-BoldOblique',
  'Times-Roman',
  'Times-Bold',
  'Times-Italic',
  'Times-BoldItalic',
  'Courier',
  'Courier-Bold',
  'Courier-Oblique',
  'Courier-BoldOblique',
];

/** Symbol, SymbolMT or ZapfDingbats, also as a subset (`ABCDEF+SymbolMT`) or in another style (`SymbolMT,Bold`). */
const SYMBOL_FONT = /^(?:[A-Z]{6}\+)?(?:Symbol(?:MT)?|ZapfDingbats)(?:[,-]|$)/;

export const nameOf = (value: PdfValue | undefined) => {
  return value?.type === 'name' ? value.value : '';
};

/** The character of a name that spells out its code, such as `uni0041` or `u1F600`, or several for a longer `uni` name. */
const spelledOut = (name: string) => {
  const codes = /^uni(?:[\dA-F]{4})+$/.test(name) ? name.slice(3).match(/.{4}/g)! : [/^u([\dA-F]{4,6})$/.exec(name)?.[1] ?? ''];
  const points = codes.map((code) => {
    return parseInt(code, 16);
  });
  const valid = points.every((point) => {
    return point < 0xd800 || (point > 0xdfff && point <= 0x10ffff);
  });

  return valid ? String.fromCodePoint(...points) : UNKNOWN;
};

/** The longest glyph name a font should have. It bounds the text that one code can stand for. */
const MAX_GLYPH_NAME = 63;

/** The text a glyph name stands for: `A.sc` is a variant of `A`, and `f_i` joins `f` and `i`. */
export const glyphText = (name: string) => {
  if (name.length > MAX_GLYPH_NAME) {
    return UNKNOWN;
  }

  const parts = name
    .split('.', 1)[0]
    .split('_')
    .map((part) => {
      return GLYPHS.get(part) ?? spelledOut(part);
    });

  return parts.includes(UNKNOWN) ? UNKNOWN : parts.join('');
};

/** Gives a code the text of a glyph name. A code listed twice with different names could be either. */
const addName = (listed: Map<number, string>, code: number, name: string) => {
  // A code is one byte, and a list can go on far past the last one.
  if (code < 0 || code > 255) {
    return;
  }

  const text = glyphText(name);

  listed.set(code, (listed.get(code) ?? text) === text ? text : UNKNOWN);
};

/** What `/Differences` gives each code it lists, or undefined when it can't be read whole. */
const listedCharacters = (differences: PdfValue | undefined, objects: Map<string, PdfObjectRecord>) => {
  if (differences?.type !== 'array' || differences.omitted) {
    return undefined;
  }

  const listed = new Map<number, string>();
  let code = NaN;

  for (const entry of differences.items) {
    const item = resolveValue(entry, objects);

    if (item?.type === 'number') {
      code = item.value;
      continue;
    }

    if (item?.type !== 'name' || !Number.isInteger(code)) {
      return undefined;
    }

    addName(listed, code++, item.value);
  }

  return listed;
};

/** The characters of the codes `/Differences` leaves out. An embedded font can have an encoding of its own, which the PDF doesn't give. */
const baseCharacters = (font: PdfValue, encoding: PdfValue, objects: Map<string, PdfObjectRecord>) => {
  if (property(encoding, 'BaseEncoding')) {
    return ENCODINGS.get(nameOf(resolved(encoding, 'BaseEncoding', objects)));
  }

  return !property(font, 'FontDescriptor') && BASE_FONTS.includes(nameOf(property(font, 'BaseFont')))
    ? ENCODINGS.get('StandardEncoding')
    : undefined;
};

export const isSymbolic = (font: PdfValue, objects: Map<string, PdfObjectRecord>) => {
  const descriptor = resolved(font, 'FontDescriptor', objects);
  const flags = descriptor && resolved(descriptor, 'Flags', objects);

  return flags?.type === 'number' && (flags.value & 4) !== 0;
};

/** The characters of a font whose `/Encoding` is a dictionary. */
const customCharacters = (font: PdfValue, encoding: PdfValue, objects: Map<string, PdfObjectRecord>) => {
  // The codes of a symbolic TrueType font lead to its glyphs directly, whatever the names say.
  if (nameOf(property(font, 'Subtype')) === 'TrueType' && isSymbolic(font, objects)) {
    return undefined;
  }

  const base = baseCharacters(font, encoding, objects);
  const listed = property(encoding, 'Differences') ? listedCharacters(resolved(encoding, 'Differences', objects), objects) : new Map();

  return (
    listed &&
    Array.from({ length: 256 }, (_, code): string => {
      return listed.get(code) ?? base?.[code] ?? UNKNOWN;
    })
  );
};

/** What each character code of a Type1 or TrueType font without `/ToUnicode` stands for. */
export const codeCharacters = (font: PdfValue, objects: Map<string, PdfObjectRecord>): ArrayLike<string> | undefined => {
  const subtype = nameOf(property(font, 'Subtype'));
  const baseFont = nameOf(property(font, 'BaseFont'));

  // These fonts keep their own codes, also when the file names an encoding for letters.
  if (property(font, 'ToUnicode') || !['Type1', 'TrueType'].includes(subtype) || SYMBOL_FONT.test(baseFont)) {
    return undefined;
  }

  if (property(font, 'Encoding')) {
    const encoding = resolved(font, 'Encoding', objects);

    return encoding?.type === 'dictionary' ? customCharacters(font, encoding, objects) : ENCODINGS.get(nameOf(encoding));
  }

  if (!BASE_FONTS.includes(baseFont)) {
    return undefined;
  }

  // Without an encoding, only the ASCII codes are certain.
  return ENCODINGS.get(subtype === 'Type1' ? 'StandardEncoding' : 'WinAnsiEncoding')!.slice(0, 127);
};
