import type { SeenValues } from './seen-values';
import type { PdfObjectRecord, PdfValue } from './types';

import { MAX_DOWNLOAD_ENTRIES, NESTING_LIMIT_TEXT } from './limits';
import { property } from './navigation';
import { seenValues } from './seen-values';

/**
 * Values and depth the first attachment scan reads in one object. An object it cuts short is searched again, flat.
 * Both stay below the parser's value and nesting limits, so every object the parser cut is searched again and can be named as a gap.
 */
const SCAN_VALUES = 5000;
const SCAN_DEPTH = 32;
/** Values one font's walk reads: the font, its descriptor and its descendants. */
const MAX_FONT_VALUES = 32;

/** A value in a font's walk, and the object it's written in. */
interface FontValue {
  owner: string;
  value: PdfValue;
}

/** Loops, not `/^[.\s]+|[.\s]+$/g`: its trailing half backtracks quadratically when a long run of spaces is followed by another character. */
const trimDotsAndSpaces = (value: string) => {
  const trimmable = (char: string) => {
    return char === '.' || /\s/.test(char);
  };

  let start = 0;
  let end = value.length;

  while (start < end && trimmable(value[start])) {
    start++;
  }

  while (end > start && trimmable(value[end - 1])) {
    end--;
  }

  return value.slice(start, end);
};

/** In UTF-16 units, as NTFS counts them, so a name of astral characters can't pass the 255-unit limit. */
const MAX_FILENAME_LENGTH = 180;

/**
 * Characters a name can't show: controls, format and other default-ignorable characters (bidi marks, zero-width, U+FEFF, fillers), line and
 * paragraph separators, lone surrogates, U+2800 and characters Windows rejects in filenames. Joiners and variation selectors are left to the
 * two patterns below.
 */
const UNSAFE_FILENAME_CHARS =
  /(?!\u200c|\u200d|[\u180b-\u180d\u180f\ufe00-\ufe0f\u{e0100}-\u{e01ef}])[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\p{Zl}\p{Zp}\p{Cs}\u2800<>:"|?*]/gu;

/**
 * A variation selector stays only after a letter, digit, symbol or emoji outside ASCII and the Latin script, as U+2764 U+FE0F and CJK variants
 * need it, or in a keycap such as 1 U+FE0F U+20E3. No name needs one after a Latin letter, where lookalikes matter most.
 */
export const STRAY_VARIATION_SELECTORS =
  /(?<!(?![ -~]|\p{Script=Latin})[\p{L}\p{N}\p{S}\p{Extended_Pictographic}]|[0-9#*])[\u180b-\u180d\u180f\ufe00-\ufe0f\u{e0100}-\u{e01ef}]|(?<=[0-9#*])[\u180b-\u180d\u180f\ufe00-\ufe0f\u{e0100}-\u{e01ef}](?!\u20e3)/gu;

/**
 * A joiner stays only after a letter or emoji outside the Latin script, with any marks after it, and before another, as Persian, Indic and
 * emoji sequence names need it.
 */
export const STRAY_JOINERS =
  /(?<!(?!\p{Script=Latin})[\p{L}\p{Extended_Pictographic}\p{Emoji_Modifier}]\p{M}*)[\u200c\u200d]|[\u200c\u200d](?!(?!\p{Script=Latin})[\p{L}\p{M}\p{Extended_Pictographic}])/gu;

/** Windows opens a device for these stems whatever follows the first dot, so `CON.txt` and `com1.tar.gz` can't be saved. */
const WINDOWS_RESERVED_STEM = /^(?:con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])(?= ?(?:\.|$))/i;

/** In UTF-16 units. Text after the last dot that is longer, or has a space, is cut like the rest of the name. */
const MAX_EXTENSION_LENGTH = 16;

/**
 * Cuts between code points, so it never leaves half a surrogate pair. A joiner or a keycap's variation selector left at the end has lost the
 * character it needed after it, so it goes too. Trims after the cut, so the result never ends in a dot or space.
 */
const cutFilename = (value: string, limit: number) => {
  let result = '';

  for (const char of value) {
    if (result.length + char.length > limit) {
      break;
    }

    result += char;
  }

  return trimDotsAndSpaces(result.replace(/[\u200c\u200d]$|(?<=[0-9#*])[\u180b-\u180d\u180f\ufe00-\ufe0f\u{e0100}-\u{e01ef}]$/u, ''));
};

/**
 * PDF names are untrusted filenames, never paths.
 * Each step runs on the output of the one before, so a joiner or selector kept beside a replaced character is replaced too and a second pass changes nothing.
 * Space runs collapse so padding can't push a second extension out of view. A long name keeps a short final extension and loses the end of its
 * stem instead, so the saved file still opens with the right program.
 */
export const downloadFilename = (value: string, fallback: string): string => {
  const leaf = value.split(/[\\/]/).pop() ?? '';
  const clean = trimDotsAndSpaces(
    leaf.replace(UNSAFE_FILENAME_CHARS, '_').replace(STRAY_VARIATION_SELECTORS, '_').replace(STRAY_JOINERS, '_').replace(/\s+/g, ' ')
  ).replace(WINDOWS_RESERVED_STEM, '$&_');

  const dot = clean.lastIndexOf('.');
  const extension = clean.slice(dot + 1);

  if (clean.length > MAX_FILENAME_LENGTH && dot > 0 && extension.length <= MAX_EXTENSION_LENGTH && !/\s/.test(extension)) {
    const stem = cutFilename(clean.slice(0, dot), MAX_FILENAME_LENGTH - extension.length - 1);

    if (stem) {
      return `${stem}.${extension}`;
    }
  }

  return cutFilename(clean, MAX_FILENAME_LENGTH) || fallback;
};

/** In UTF-16 units, as the filename limit is. A longer stored name is shown cut short. */
export const MAX_STORED_NAME_LENGTH = 200;

/**
 * Characters a stored name can't show as they are: everything `UNSAFE_FILENAME_CHARS` and the two patterns after it can replace, apart from the
 * Windows-rejected characters, which are visible, and every whitespace character but the space. A no-break or ideographic space would
 * otherwise look like the space the cleaned name has.
 */
const HIDDEN_NAME_CHARS = /[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\p{Zl}\p{Zp}\p{Cs}\u2800]|(?! )\s/gu;

const codePointText = (char: string) => {
  return `⟨U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}⟩`;
};

/** Text from the file with its hidden characters as code points, so it can't pass for other text. */
export const visibleText = (value: string, hidden = HIDDEN_NAME_CHARS) => {
  return value.replace(hidden, codePointText);
};

/**
 * A stored filename made safe to read beside its cleaned copy: hidden characters become code points such as ⟨U+202E⟩, so the stored name
 * can't look like the cleaned one, and a long name is cut between code points and ends in `…`. Runs of spaces stay, so show the result with
 * whitespace preserved.
 */
export const visibleStoredName = (value: string, hidden = HIDDEN_NAME_CHARS): string => {
  const splitsPair = value.codePointAt(MAX_STORED_NAME_LENGTH - 1)! > 0xffff;
  const start = value.slice(0, splitsPair ? MAX_STORED_NAME_LENGTH - 1 : MAX_STORED_NAME_LENGTH);

  return visibleText(start, hidden) + (start.length < value.length ? '…' : '');
};

/** Ends one code point past `MAX_STORED_NAME_LENGTH`, so the row can still tell that the name was cut. Each row carries it to the main thread. */
const storedNameCopy = (value: string) => {
  let result = '';

  for (const char of value) {
    result += char;

    if (result.length > MAX_STORED_NAME_LENGTH) {
      break;
    }
  }

  return result;
};

/** Embedded files and fonts by the object that holds them and by their stream, and the objects where attachments may be missing. */
export const attachmentScan = (objects: Map<string, PdfObjectRecord>): AttachmentScan => {
  const index = new Map<string, EmbeddedDownload[]>();
  /** What a value leads to, and the object that is, when references lead there. */
  const locate = (value: PdfValue | undefined): { id?: string; value?: PdfValue } => {
    const seen = new Set<string>();
    let id: string | undefined;

    while (value?.type === 'reference') {
      if (seen.has(value.ref) || seen.size >= 16) {
        return {};
      }

      seen.add(value.ref);
      id = value.ref;
      value = objects.get(value.ref)?.value;
    }

    return { id, value };
  };

  const resolve = (value: PdfValue | undefined) => {
    return locate(value).value;
  };

  /** The name or string a value leads to, unless it's empty. */
  const named = (value: PdfValue | undefined) => {
    const resolved = resolve(value);

    return (resolved?.type === 'name' || resolved?.type === 'string') && resolved.value ? resolved : undefined;
  };

  const text = (value: PdfValue | undefined) => {
    return named(value)?.value;
  };

  // Keys of each list's rows, with each row's place in its list, and the lists with an attachment row, so a duplicate check doesn't scan a list. A file can name one stream
  // from tens of thousands of file specifications.
  const listed = new Map<string, Map<string, number>>();
  const withAttachment = new Set<string>();
  let rows = 0;
  let truncated = false;

  // The filename goes last: a kind or object id can't contain a colon, so no two rows share a key.
  const rowKey = (asset: EmbeddedDownload) => {
    return `${asset.kind}:${asset.streamId}:${asset.filename}`;
  };

  const add = (id: string, asset: EmbeddedDownload) => {
    const key = rowKey(asset);
    const keys = listed.get(id) ?? new Map<string, number>();
    const list = index.get(id) ?? [];
    const kept = keys.get(key);

    if (kept !== undefined) {
      // A stored name that needed no cleaning doesn't hide one that did. The row is replaced, not changed, as another list can share it.
      if (asset.storedName !== undefined && list[kept].storedName === undefined) {
        list[kept] = { ...list[kept], storedName: asset.storedName };
      }

      return;
    }

    if (rows >= MAX_DOWNLOAD_ENTRIES) {
      truncated = true;

      return;
    }

    keys.set(key, list.length);
    listed.set(id, keys);
    list.push(asset);
    index.set(id, list);
    rows++;

    if (asset.kind === 'attachment') {
      withAttachment.add(id);
    }
  };

  const hasAttachment = (id: string) => {
    return withAttachment.has(id);
  };

  /**
   * Without an owner, an attachment is listed under its stream only, and only if the stream has none yet.
   * So an object with any number of file specifications adds at most one row per stream it names.
   */
  const addAsset = (ownerId: string | undefined, asset: EmbeddedDownload) => {
    if (ownerId) {
      add(ownerId, asset);
      add(asset.streamId, asset);
    } else if (!hasAttachment(asset.streamId)) {
      add(asset.streamId, asset);
    }
  };

  /** The streams an /EF dictionary names, each once. The Unicode filename's stream comes first; alternative streams are kept. */
  const embeddedStreams = (ef: { entries: { key: string; value: PdfValue }[] }) => {
    const streams = new Map<string, PdfObjectRecord>();
    const entries = [...ef.entries].toSorted((a, b) => {
      return Number(b.key === 'UF') - Number(a.key === 'UF');
    });

    for (const { value } of entries) {
      const stream = value.type === 'reference' ? objects.get(value.ref) : undefined;

      if (stream?.stream) {
        streams.set(stream.id, stream);
      }
    }

    return [...streams.values()];
  };

  // Many objects can share one name, which can be as long as the file. The key isn't its text, which can pass
  // `MAX_HASHED_TEXT`.
  const cleanNames = new Map<StoredName, string>();
  const cleanFilename = (name: StoredName | undefined, fallback: string) => {
    if (!name) {
      return fallback;
    }

    const clean = cleanNames.get(name) ?? downloadFilename(name.value, '');

    cleanNames.set(name, clean);

    return clean || fallback;
  };

  /** The rows a file specification adds. */
  const fileSpecificationRows = (value: PdfValue): EmbeddedDownload[] => {
    const ef = resolve(property(value, 'EF'));

    // A full index adds no more rows, so the filename work is skipped.
    if (truncated || ef?.type !== 'dictionary') {
      return [];
    }

    const name = named(property(value, 'UF')) ?? named(property(value, 'F'));
    const stored = name?.value;

    return embeddedStreams(ef).map((stream) => {
      const filename = cleanFilename(name, `attachment-${stream.id.replace(/ /g, '-')}.bin`);

      return {
        filename,
        kind: 'attachment',
        // A missing or empty name gets a generated one, which has no stored name to show.
        ...(stored && stored !== filename ? { storedName: storedNameCopy(stored) } : {}),
        streamId: stream.id,
        subset: false,
      };
    });
  };

  // /EF dictionaries the second scan has read. Many file specifications can share one, and a repeat can't add a row.
  const rescanned = new Set<PdfValue>();
  const rescanFileSpecification = (value: PdfValue) => {
    const ef = resolve(property(value, 'EF'));

    if (ef && !rescanned.has(ef)) {
      rescanned.add(ef);

      for (const asset of fileSpecificationRows(value)) {
        addAsset(undefined, asset);
      }
    }
  };

  /**
   * Reads every value of an object the first scan cut short, with a stack instead of recursion, so no depth limit applies.
   * Returns whether the parser left part of the object out, where a file specification could still be hidden.
   */
  const readInFull = (value: PdfValue) => {
    const stack = [value];
    let partial = false;

    for (let next = stack.pop(); next; next = stack.pop()) {
      if (next.type === 'raw') {
        partial ||= next.value === NESTING_LIMIT_TEXT;
      } else if (next.type === 'array') {
        partial ||= Boolean(next.omitted);
        for (let i = next.items.length - 1; i >= 0; i--) {
          stack.push(next.items[i]);
        }
      } else if (next.type === 'dictionary' || next.type === 'stream') {
        rescanFileSpecification(next);

        for (let i = next.entries.length - 1; i >= 0; i--) {
          stack.push(next.entries[i].value);
        }
      }
    }

    return partial;
  };

  // Objects that share an offset share one value, and a repeat can't add a row.
  const inFull = new Map<PdfValue, boolean>();
  const rescanAttachments = (value: PdfValue) => {
    const partial = inFull.get(value) ?? readInFull(value);

    inFull.set(value, partial);

    return partial;
  };

  const addFontFiles = (ownerId: string, value: PdfValue, name: StoredName | undefined) => {
    if (truncated) {
      return;
    }

    for (const key of ['FontFile', 'FontFile2', 'FontFile3']) {
      const ref = property(value, key);

      if (ref?.type !== 'reference') {
        continue;
      }

      const stream = objects.get(ref.ref);

      if (!stream?.stream) {
        continue;
      }

      const extension = fontExtension(key, text(property(stream.value, 'Subtype')));

      addAsset(ownerId, {
        filename: `${cleanFilename(name, `font-${stream.id.replace(/ /g, '-')}`)}.${extension}`,
        kind: 'font',
        streamId: stream.id,
        subset: /^[A-Z]{6}\+/.test(name?.value ?? ''),
      });
    }
  };

  // The descendants of each /DescendantFonts array that a walk can reach. Fonts that share an offset share the array.
  const descendants = new Map<PdfValue, { id?: string; value: PdfValue }[]>();

  const readDescendants = (items: PdfValue[]) => {
    const seen = seenValues();
    const found: { id?: string; value: PdfValue }[] = [];

    for (const item of items) {
      const { id, value } = locate(item);

      if (value && !seen.add(value, id)) {
        found.push({ id, value });
      }

      // The walk skips those it has read already, at most as many as it reads, and stops once it has read that many.
      if (found.length >= 2 * MAX_FONT_VALUES) {
        break;
      }
    }

    return found;
  };

  /** A font's descriptor, then its descendant fonts. */
  const fontParts = ({ owner, value }: FontValue): FontValue[] => {
    const descriptor = locate(property(value, 'FontDescriptor'));
    const list = locate(property(value, 'DescendantFonts'));
    const parts = descriptor.value ? [{ owner: descriptor.id ?? owner, value: descriptor.value }] : [];

    if (list.value?.type !== 'array') {
      return parts;
    }

    const fonts = descendants.get(list.value) ?? readDescendants(list.value.items);

    descendants.set(list.value, fonts);

    return [
      ...parts,
      ...fonts.map((font) => {
        return { owner: font.id ?? list.id ?? owner, value: font.value };
      }),
    ];
  };

  /** Lists the font files a font leads to, through its descriptor and descendant fonts, under an object. */
  const walkFont = (object: PdfObjectRecord, font: FontValue, fontName: StoredName | undefined, seen: SeenValues) => {
    if (seen.size() >= MAX_FONT_VALUES || seen.add(font.value, font.owner)) {
      return;
    }

    const name = named(property(font.value, 'FontName')) ?? named(property(font.value, 'BaseFont')) ?? fontName;

    addFontFiles(object.id, font.value, name);

    for (const part of fontParts(font)) {
      walkFont(object, part, name, seen);
    }
  };

  const cut: PdfObjectRecord[] = [];
  const readFirstValues = (root: PdfValue): FirstValues => {
    const files: EmbeddedDownload[][] = [];
    // Whether each row has a stored name. As in `add`, a repeat matters only when it brings the first one.
    const storedNames = new Map<string, boolean>();
    let remaining = SCAN_VALUES;
    let cutShort = false;

    const addFiles = (value: PdfValue) => {
      // Listing the rows read so far fills the index, so it takes none after them.
      if (storedNames.size > MAX_DOWNLOAD_ENTRIES) {
        return;
      }

      const added = fileSpecificationRows(value).filter((asset) => {
        const key = rowKey(asset);
        const known = storedNames.get(key);
        const adds = known === undefined || (!known && asset.storedName !== undefined);

        storedNames.set(key, known || asset.storedName !== undefined);

        return adds;
      });

      if (added.length) {
        files.push(added);
      }
    };

    // Direct file specifications may live inside name trees, annotations, or /AF arrays.
    const visit = (value: PdfValue, depth: number) => {
      if (remaining-- <= 0 || depth > SCAN_DEPTH) {
        cutShort = true;

        return;
      }

      addFiles(value);
      if (value.type === 'array') {
        for (const child of value.items) {
          if (remaining <= 0) {
            cutShort = true;
            break;
          }

          visit(child, depth + 1);
        }
      } else if (value.type === 'dictionary' || value.type === 'stream') {
        for (const entry of value.entries) {
          if (remaining <= 0) {
            cutShort = true;
            break;
          }

          visit(entry.value, depth + 1);
        }
      }
    };

    visit(root, 0);

    return { cutShort, files };
  };

  // Objects that share an offset share one value, so it's read once.
  const firstValues = new Map<PdfValue, FirstValues>();

  /** Lists the attachments in an object's first values under it, and returns whether it stopped before the last one. */
  const scanAttachments = (object: PdfObjectRecord) => {
    const { cutShort, files } = firstValues.get(object.value) ?? readFirstValues(object.value);

    firstValues.set(object.value, { cutShort, files });

    for (const file of files) {
      if (truncated) {
        break;
      }

      for (const asset of file) {
        addAsset(object.id, asset);
      }
    }

    return cutShort;
  };

  for (const object of objects.values()) {
    if (scanAttachments(object)) {
      cut.push(object);
    }

    // The object can be only a reference to the font.
    const { id: owner = object.id, value } = locate(object.value);

    if (value) {
      walkFont(object, { owner, value }, undefined, seenValues());
    }
  }

  // After every first scan, so a file specification found there keeps its owner.
  const gaps = cut
    .filter((object) => {
      return rescanAttachments(object.value);
    })
    .map((object) => {
      return object.id;
    });

  for (const object of objects.values()) {
    if (object.stream && text(property(object.value, 'Type')) === 'EmbeddedFile' && !hasAttachment(object.id)) {
      add(object.id, {
        filename: `attachment-${object.id.replace(/ /g, '-')}.bin`,
        kind: 'attachment',
        streamId: object.id,
        subset: false,
      });
    }
  }

  return { downloads: index, gaps, truncated };
};

export const embeddedDownloads = (objects: Map<string, PdfObjectRecord>) => {
  return attachmentScan(objects).downloads;
};

const fontExtension = (key: string, subtype: string | undefined) => {
  if (key === 'FontFile2') {
    return 'ttf';
  }

  if (key === 'FontFile') {
    return 'type1';
  }

  if (subtype === 'OpenType') {
    return 'otf';
  }

  return subtype === 'Type1C' || subtype === 'CIDFontType0C' ? 'cff' : 'bin';
};

export interface EmbeddedDownload {
  streamId: string;
  filename: string;
  /**
   * The attachment's `/UF` or `/F` name when `filename` is a cleaned copy that differs from it, cut one code point past
   * `MAX_STORED_NAME_LENGTH`. Show it through `visibleStoredName`. Rows are keyed by `filename`, so stored names that clean to the same name
   * share a row, which keeps the first stored name that cleaning changed.
   */
  storedName?: string;
  kind: 'attachment' | 'font';
  subset: boolean;
}
type StoredName = Extract<PdfValue, { type: 'name' | 'string' }>;
/** What an object's first values hold: the rows of each file specification, and whether the scan stopped before the last value. */
interface FirstValues {
  cutShort: boolean;
  files: EmbeddedDownload[][];
}
export interface AttachmentScan {
  downloads: Map<string, EmbeddedDownload[]>;
  /** Objects with properties the parser left out, past a value or nesting limit. A file specification stored in them directly isn't listed. */
  gaps: string[];
  /** The index reached `MAX_DOWNLOAD_ENTRIES` rows, counting an object's and a stream's lists apart, and left a later download out. */
  truncated: boolean;
}
