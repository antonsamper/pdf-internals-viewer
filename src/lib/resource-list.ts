import type { DrawnSize } from '@/lib/pdf/drawn-images';
import type { ResourceCategory, ResourceEntry } from '@/lib/pdf/resource-catalog';
import type { ByteRange, PdfObjectRecord, PdfValue } from '@/lib/pdf/types';

import { MAX_STORED_NAME_LENGTH, visibleStoredName } from '@/lib/pdf/downloads';
import { glyphText, isSymbolic, UNKNOWN } from '@/lib/pdf/font-encoding';
import { hasSubtype, property, resolved } from '@/lib/pdf/navigation';
import { plural } from '@/lib/pdf/plural';
import { descendantFont } from '@/lib/pdf/resource-catalog';

type Objects = Map<string, PdfObjectRecord>;

/** A name with only spaces where a list would show it counts as none. */
export const nameText = (value: PdfValue | undefined) => {
  return (value?.type === 'name' || value?.type === 'string') && value.value.slice(0, MAX_STORED_NAME_LENGTH).trim()
    ? value.value
    : undefined;
};

/** The name a file specification gives its file. */
export const attachmentName = ({ value }: PdfObjectRecord, objects: Objects) => {
  if (resolved(value, 'EF', objects)?.type !== 'dictionary') {
    return undefined;
  }

  return ['UF', 'F']
    .map((key) => {
      return nameText(resolved(value, key, objects));
    })
    .find(Boolean);
};

/** The name as the PDF gives it, subset prefix included. Type 3 fonts have no `/BaseFont`, but their descriptor can name them. */
const fontName = ({ value }: PdfObjectRecord, objects: Objects) => {
  const descriptor = resolved(value, 'FontDescriptor', objects);

  return nameText(resolved(value, 'BaseFont', objects)) ?? nameText(descriptor && resolved(descriptor, 'FontName', objects));
};

/** An image's `/Width` and `/Height`, or why they can't be shown as a size. */
export const imageSize = ({ value }: PdfObjectRecord, objects: Objects) => {
  const sides = ['Width', 'Height'].map((key) => {
    return resolved(value, key, objects);
  });

  if (
    sides.some((side) => {
      return !side || side.type === 'null';
    })
  ) {
    return { problem: 'size not given' };
  }

  const pixels = sides.map((side) => {
    return side?.type === 'number' && Number.isSafeInteger(side.value) && side.value > 0 ? side.value : undefined;
  });

  return pixels.includes(undefined) ? { problem: 'size not valid' } : { text: pixels.join(' × ') };
};

/** Whether the image is a stencil that the page paints in its current colour, so it has no colour space of its own. */
export const isImageMask = ({ value }: PdfObjectRecord, objects: Objects) => {
  const mask = resolved(value, 'ImageMask', objects);

  return mask?.type === 'boolean' && mask.value;
};

const softMasks = new WeakMap<Objects, Set<string>>();

/** The images that other images use for their transparency. Titles are read on every render, so a document is searched for them once. */
const softMaskIds = (objects: Objects) => {
  let ids = softMasks.get(objects);

  if (!ids) {
    ids = new Set();

    for (const object of objects.values()) {
      const mask = hasSubtype(object, 'Image') ? property(object.value, 'SMask') : undefined;

      if (mask?.type === 'reference') {
        ids.add(mask.ref);
      }
    }

    softMasks.set(objects, ids);
  }

  return ids;
};

const imageTitle = (object: PdfObjectRecord, objects: Objects) => {
  const noun = isImageMask(object, objects) ? 'image mask' : softMaskIds(objects).has(object.id) ? 'soft mask' : 'image';
  const { problem, text } = imageSize(object, objects);

  return text ? `${text} ${noun}` : `${noun[0].toUpperCase()}${noun.slice(1)}, ${problem}`;
};

export const UNNAMED_FONT = 'Unnamed font';

/**
 * A key that is left out is null, as in a PDF. Undefined is a value that can't be read, which includes a null in another object: the parser
 * reads an object it can't make sense of as one.
 */
const valueOrNull = (value: PdfValue | undefined, key: string, objects: Objects): PdfValue | undefined => {
  if (value?.type !== 'dictionary') {
    return value?.type === 'null' ? value : undefined;
  }

  const found = resolved(value, key, objects);

  if (found && found.type !== 'null') {
    return found;
  }

  return property(value, key)?.type === 'reference' ? undefined : { text: 'null', type: 'null' };
};

/** Whether a font's descriptor leads to a font file. Undefined when that can't be read. */
const hasFontFile = (font: PdfValue | undefined, objects: Objects) => {
  const descriptor = valueOrNull(font, 'FontDescriptor', objects);
  const types = ['FontFile', 'FontFile2', 'FontFile3'].map((key) => {
    return valueOrNull(descriptor, key, objects)?.type;
  });

  return types.includes('stream') || (types.join() === 'null,null,null' && font?.type === 'dictionary' ? false : undefined);
};

/** It comes from the font, not its downloads, because the download list stops at a limit. */
const fontDetails = (object: PdfObjectRecord, objects: Objects) => {
  const subtype = nameText(resolved(object.value, 'Subtype', objects));
  const font = (subtype === 'Type0' ? descendantFont(object.value, objects) : object)?.value;

  return { embedded: hasFontFile(font, objects), font, subtype };
};

/** What a font's card starts with. */
export const fontEmbedding = (object: PdfObjectRecord, objects: Objects) => {
  const { embedded, font, subtype } = fontDetails(object, objects);

  if (subtype === 'Type3') {
    return 'Drawn by the PDF’s own instructions';
  }

  if (font && embedded) {
    const descriptor = resolved(font, 'FontDescriptor', objects) ?? font;
    const names = [
      resolved(object.value, 'BaseFont', objects),
      resolved(font, 'BaseFont', objects),
      resolved(descriptor, 'FontName', objects),
    ];
    const subset = names.some((name) => {
      return /^[A-Z]{6}\+/.test(nameText(name) ?? '');
    });

    return subset ? 'Embedded, subset' : 'Embedded';
  }

  return subtype && embedded === false
    ? 'Not embedded: readers use a substitute'
    : 'Not known if embedded: the font’s details can’t be read';
};

/** Character collections that say which letters their codes stand for. */
const KNOWN_COLLECTIONS = ['Japan1', 'GB1', 'CNS1', 'Korea1', 'KR'];

/** Whether a composite font's codes lead only to its own glyphs, not to letters. */
const hasOwnCodes = ({ value }: PdfObjectRecord, objects: Objects) => {
  const encoding = resolved(value, 'Encoding', objects);
  const inner = descendantFont(value, objects);
  const collection = inner && resolved(inner.value, 'CIDSystemInfo', objects);
  const ordering = collection && nameText(resolved(collection, 'Ordering', objects));

  return /^Identity-[HV]$/.test(nameText(encoding) ?? '') && ordering !== undefined && !KNOWN_COLLECTIONS.includes(ordering);
};

/** Whether `/Differences` names every glyph by a number, such as `g18`, which says nothing about its letter. */
const hasNumberedGlyphs = (encoding: PdfValue, objects: Objects) => {
  const differences = resolved(encoding, 'Differences', objects);
  // A font has 256 codes at most, and a list can go on far past them.
  const names = (differences?.type === 'array' ? differences.items.slice(0, 512) : []).flatMap((item) => {
    return item.type === 'name' && item.value !== '.notdef' ? [item.value] : [];
  });

  return (
    names.length > 0 &&
    names.every((name) => {
      return /^[a-z]{1,2}\d[\da-f]*$/i.test(name) && glyphText(name) === UNKNOWN;
    })
  );
};

/**
 * Whether nothing says which letters a font with one-byte codes draws. Dingbats fonts have standard names that look like numbers, such as
 * `a20`. Type 3 fonts are left out: LaTeX names their glyphs by character code, and readers copy those correctly.
 */
const hasUnnamedLetters = (object: PdfObjectRecord, encoding: PdfValue, objects: Objects) => {
  const { embedded, subtype } = fontDetails(object, objects);

  if (encoding.type === 'null') {
    return subtype === 'TrueType' && embedded === true && isSymbolic(object.value, objects);
  }

  return embedded === true && !/Dingbats/.test(fontName(object, objects) ?? '') && hasNumberedGlyphs(encoding, objects);
};

/**
 * Whether nothing in the PDF says which letters a font draws, so a reader has to guess them from the font file. Standard encodings and
 * glyph names say it, and so does a Type 1 font file.
 */
export const lacksLetters = (object: PdfObjectRecord, objects: Objects) => {
  const encoding = valueOrNull(object.value, 'Encoding', objects);

  if (valueOrNull(object.value, 'ToUnicode', objects)?.type !== 'null' || !encoding) {
    return false;
  }

  return hasSubtype(object, 'Type0') ? hasOwnCodes(object, objects) : hasUnnamedLetters(object, encoding, objects);
};

/** What a resource card is headed with: a font's name, an image's size, or the kind of resource. */
export const resourceTitle = ({ kind, object }: Pick<ResourceEntry, 'kind' | 'object'>, objects: Objects) => {
  if (kind === 'Font') {
    return visibleStoredName(fontName(object, objects) ?? UNNAMED_FONT);
  }

  return kind === 'Image' ? imageTitle(object, objects) : kind;
};

export const drawnSizeText = (size: DrawnSize | null | undefined) => {
  if (!size) {
    return size === null ? 'No page draws it on its own' : 'Drawn size not known';
  }

  const { inches, page, perInch, side } = size;
  const mm = inches * 25.4;
  const length = `${plural(Number(inches.toPrecision(3)), 'inch', 'inches')} (${Number(mm.toFixed(mm < 10 ? 1 : 0)).toLocaleString('en-US')} mm)`;
  const pixels = perInch < 1 ? 'less than 1 pixel' : plural(Math.round(perInch), 'pixel');

  return `Drawn ${length} ${side} on page ${page.toLocaleString('en-US')}, ${pixels} per inch`;
};

/**
 * Where the PDF stores a resource's data: its own stream, its font file or its attached files. A soft mask is an image of its own.
 * Undefined is data whose place isn't known. A stream's length isn't used for it, as that can be of decrypted data.
 */
const storedRanges = ({ downloads, kind, object }: ResourceEntry, objects: Objects): (ByteRange | undefined)[] => {
  const files = downloads.map((asset) => {
    return asset.streamId;
  });
  const streams = new Set(kind === 'Image' || kind === 'Form' ? [object.id] : files);

  if (!streams.size) {
    const { embedded, subtype } = fontDetails(object, objects);

    return subtype === 'Type3' || embedded === false ? [] : [undefined];
  }

  return [...streams].map((id) => {
    return objects.get(id)?.stream?.range;
  });
};

/** The size of a resource's data in the PDF, or `unknown`. Undefined is a font without a font file. */
export const storedSize = (entry: ResourceEntry, objects: Objects) => {
  return storedRanges(entry, objects).reduce<number | 'unknown' | undefined>((total, range) => {
    return range && total !== 'unknown' ? (total ?? 0) + range.end - range.start : 'unknown';
  }, undefined);
};

/** The resources by their size in the PDF. Those without a known size come last, and equal ones keep their order. */
export const largestFirst = (entries: ResourceEntry[], objects: Objects) => {
  const sizes = new Map(
    entries.map((entry) => {
      const size = storedSize(entry, objects);

      return [entry, typeof size === 'number' ? size : -1];
    })
  );

  return entries.toSorted((a, b) => {
    return sizes.get(b)! - sizes.get(a)!;
  });
};

/** The stored data of each kind of resource, and how many resources use the data at each offset. Each byte of the file counts once. */
export const storedTotals = (entries: ResourceEntry[], objects: Objects) => {
  const kinds = new Map<ResourceEntry['kind'], { bytes?: number; unknown?: boolean }>();
  const users = new Map<number, number>();
  const found: { range: ByteRange; total: { bytes?: number } }[] = [];

  for (const entry of entries) {
    const total = kinds.get(entry.kind) ?? {};

    kinds.set(entry.kind, total);

    for (const range of storedRanges(entry, objects)) {
      if (range) {
        found.push({ range, total });
        users.set(range.start, (users.get(range.start) ?? 0) + 1);
      } else {
        total.unknown = true;
      }
    }
  }

  found.sort((a, b) => {
    return a.range.start - b.range.start;
  });

  let counted = 0;

  for (const { range, total } of found) {
    total.bytes = (total.bytes ?? 0) + Math.max(0, range.end - Math.max(range.start, counted));
    counted = Math.max(counted, range.end);
  }

  return { kinds, users };
};

/** How many other resources use some of the same data. */
export const sharedWith = (entry: ResourceEntry, objects: Objects, users: Map<number, number>) => {
  return storedRanges(entry, objects).reduce((most, range) => {
    return Math.max(most, (users.get(range?.start ?? -1) ?? 1) - 1);
  }, 0);
};

/** Lower-case text the search box looks in, kept with its entry so typing doesn't rebuild it. */
const searchTexts = new WeakMap<ResourceEntry, string>();

const searchText = (entry: ResourceEntry, objects: Objects) => {
  let text = searchTexts.get(entry);

  if (text === undefined) {
    const { downloads, inner, kind, object } = entry;

    text = [
      object.id,
      inner && `${inner} ${objects.get(inner)?.label}`,
      object.label,
      property(object.value, 'BaseFont')?.text ?? '',
      kind,
      // A font's title is slower to build than its name, which is searched uncut.
      (kind === 'Font' && fontName(object, objects)) || resourceTitle(entry, objects),
      kind === 'Attachment' ? attachmentName(object, objects) : undefined,
      ...downloads.map(({ filename, storedName }) => {
        return `${filename} ${storedName ?? ''}`;
      }),
    ]
      .join(' ')
      .toLowerCase();
    searchTexts.set(entry, text);
  }

  return text;
};

/** The resources the chosen category and search text leave. The cards and the explorer's list both show these. */
export const matchingResources = (entries: ResourceEntry[], objects: Objects, category: ResourceCategory, filter: string) => {
  const wanted = filter.toLowerCase();
  const matches = (entry: ResourceEntry) => {
    return !wanted || searchText(entry, objects).includes(wanted);
  };

  return entries.filter((entry) => {
    return (category === 'All' || entry.kind === category) && matches(entry);
  });
};
