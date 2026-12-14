/**
 * The ToUnicode parser page-text search used before its regular expressions were replaced with a linear scan, kept so the
 * tests can show the scan returns the same map. Several of its patterns backtrack quadratically, so it only sees short or
 * well-formed input.
 */
const clean = (hex: string) => {
  return hex.replace(/\s/g, '').toUpperCase();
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
const rangeTargets = (row: RegExpMatchArray, count: number): ((index: number) => string | undefined) | undefined => {
  if (row[5] !== undefined) {
    const array = [...row[5].matchAll(/<([\da-f\s]+)>/gi)];

    if (array.length !== count || row[5].replace(/<([\da-f\s]+)>/gi, '').trim()) {
      return undefined;
    }

    return (index) => {
      return clean(array[index][1]);
    };
  }

  const base = clean(row[4]);

  if (!isTarget(base)) {
    return undefined;
  }

  return (index) => {
    const target = (BigInt(`0x${base}`) + BigInt(index)).toString(16).toUpperCase().padStart(base.length, '0');

    return target.length === base.length ? target : undefined;
  };
};

const addRange = (result: CodeMap, row: RegExpMatchArray) => {
  const first = clean(row[1]);
  const last = clean(row[2]);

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

const addBlock = (result: CodeMap, block: RegExpMatchArray) => {
  const chars = block[2] === 'bfchar';
  const pattern = chars ? /<([\da-f\s]+)>\s*<([\da-f\s]+)>/gi : /<([\da-f\s]+)>\s*<([\da-f\s]+)>\s*(<([\da-f\s]+)>|\[([\s\S]*?)\])/gi;
  const rows = [...block[3].matchAll(pattern)];

  if (rows.length !== Number(block[1]) || block[3].replace(pattern, '').trim()) {
    return false;
  }

  return rows.every((row) => {
    return chars ? addMapping(result, clean(row[1]), clean(row[2])) : addRange(result, row);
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
  for (const block of text.matchAll(/\d+\s+begincodespacerange([\s\S]*?)endcodespacerange/g)) {
    for (const pair of block[1].matchAll(/<([\da-f\s]+)>\s*<([\da-f\s]+)>/gi)) {
      if (clean(pair[1]).length !== width || clean(pair[2]).length !== width) {
        return false;
      }
    }
  }

  return true;
};

/** Bounded fixed-width ToUnicode maps. Inherited/variable-width maps remain unsupported. */
export const legacyUnicodeMap = (source: string): Map<string, string> | undefined => {
  const text = source.replace(/%[^\r\n]*/g, '');

  if (/usecmap/.test(text)) {
    return undefined;
  }

  const blocks = [...text.matchAll(/(\d+)\s+begin(bfchar|bfrange)([\s\S]*?)end\2/g)];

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
