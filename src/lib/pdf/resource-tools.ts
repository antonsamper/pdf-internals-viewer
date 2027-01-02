import type { PdfDocumentInfo, PdfObjectRecord, PdfValue } from './types';

import { MAX_JPEG_PIXELS } from './limits';
import { hasSubtype, property, resolved, resourceScopes } from './navigation';

export const resourceKind = (object: PdfObjectRecord): 'Font' | 'Image' | 'Form' | undefined => {
  const type = property(object.value, 'Type');

  if (object.kind === 'Font' || (type?.type === 'name' && type.value === 'Font')) {
    return 'Font';
  }

  if (hasSubtype(object, 'Image')) {
    return 'Image';
  }

  if (hasSubtype(object, 'Form')) {
    return 'Form';
  }
};

/**
 * Following the reference lists already read and recording links is cheap next to reading values, and a file whose
 * pages each list the same shared resources repeats it for every page, so it has its own, larger cap.
 */
const MAX_PAGE_STEPS = 1_000_000;

/** A dictionary's values, without `/Parent`, which points out of resource scope and could traverse the whole page tree. */
export const scopedValues = function* scopedValues(entries: { key: string; value: PdfValue }[]) {
  for (const entry of entries) {
    if (entry.key.replace(/^\//, '') !== 'Parent') {
      yield entry.value;
    }
  }
};

/**
 * Pages exposing a resource, not proof that a drawing operator uses it.
 *
 * Each object's value is read once per pass for the references it holds, and every value read and every page-tree node
 * the inheritance walk reads costs one of 100,000 steps. Each page then follows those lists, entering each object
 * once. The resources found from a `/Resources` value that several pages share are kept, so the pages after the first
 * only record their links. Following a reference and recording a link cost a page step. The depth limit applies within
 * one object's value, so the result doesn't depend on which page reaches an object first.
 */
export const resourcePageAccess = (document: PdfDocumentInfo, objects: Map<string, PdfObjectRecord>) => {
  const pages = new Map<string, number[]>();
  let remaining = 100000;
  let pageSteps = MAX_PAGE_STEPS;
  let incomplete = false;
  let exhausted = false;
  const step = () => {
    if (remaining > 0) {
      remaining--;

      return true;
    }

    incomplete = true;
    exhausted = true;

    return false;
  };

  const pageStep = () => {
    if (pageSteps > 0) {
      pageSteps--;

      return true;
    }

    incomplete = true;

    return false;
  };

  // A long shared /Parent chain is read once and counted.
  const scopeOf = resourceScopes(objects, step);
  const found = new Map<PdfValue, string[]>();
  // Keyed by object for an indirect /Resources, since each `N 0 R` is its own value.
  const resolved = new Map<PdfValue | string, string[]>();

  const collect = (value: PdfValue, depth: number, refs: Set<string>) => {
    if (!step() || depth > 32) {
      incomplete = true;
    } else if (value.type === 'reference') {
      refs.add(value.ref);
    } else if (value.type === 'array') {
      if (value.omitted) {
        incomplete = true;
      }

      collectAll(value.items, depth, refs);
    } else if (value.type === 'dictionary' || value.type === 'stream') {
      collectAll(scopedValues(value.entries), depth, refs);
    }
  };

  const collectAll = (children: Iterable<PdfValue>, depth: number, refs: Set<string>) => {
    for (const child of children) {
      if (remaining <= 0) {
        incomplete = true;
        exhausted = true;
        break;
      }

      collect(child, depth + 1, refs);
    }
  };

  // After the step budget runs out, only lists already read are followed, so links found without reading more are kept.
  const listOf = (value: PdfValue) => {
    return exhausted ? (found.get(value) ?? []) : refsIn(value);
  };

  const refsIn = (value: PdfValue) => {
    let refs = found.get(value);

    if (!refs) {
      const unique = new Set<string>();

      collect(value, 0, unique);
      refs = [...unique];
      found.set(value, refs);
    }

    return refs;
  };

  const record = (ref: string, page: number) => {
    const list = pages.get(ref);

    if (list) {
      list.push(page);
    } else {
      pages.set(ref, [page]);
    }
  };

  /** The resources reachable from `root`, recorded for `page` as they are found. */
  const visitPage = (root: PdfValue, page: number) => {
    const seen = new Set<string>();
    const lists = [listOf(root)];
    const resources: string[] = [];

    for (const list of lists) {
      for (const ref of list) {
        if (!pageStep()) {
          return resources;
        }

        if (seen.has(ref)) {
          continue;
        }

        seen.add(ref);
        const object = objects.get(ref);

        if (!object) {
          incomplete = true;
          continue;
        }

        if (resourceKind(object)) {
          record(ref, page);
          resources.push(ref);
        }

        lists.push(listOf(object.value));
      }
    }

    return resources;
  };

  const replay = (resources: string[], page: number) => {
    for (const ref of resources) {
      if (!pageStep()) {
        return;
      }

      record(ref, page);
    }
  };

  const readPage = (id: string, page: number) => {
    const pageObject = objects.get(id);
    const root = pageObject && scopeOf(pageObject);

    if (!pageObject) {
      incomplete = true;
    }

    if (!root) {
      return;
    }

    const key = root.value.type === 'reference' ? root.value.ref : root.value;
    const known = resolved.get(key);

    if (known) {
      replay(known, page);
    } else {
      const resources = visitPage(root.value, page);

      if (!exhausted && pageSteps > 0) {
        resolved.set(key, resources);
      }
    }
  };

  // Repeats of a page come last, so they can't use up the steps before every page has been read once.
  const read = new Set<string>();
  const repeats: number[] = [];

  document.pages.forEach((id, index) => {
    if (read.has(id)) {
      repeats.push(index);
    } else {
      read.add(id);
      readPage(id, index + 1);
    }
  });

  if (!repeats.length) {
    return { incomplete, pages };
  }

  for (const index of repeats) {
    readPage(document.pages[index], index + 1);
  }

  const sorted = [...pages].map(([ref, list]): [string, number[]] => {
    return [
      ref,
      list.toSorted((a, b) => {
        return a - b;
      }),
    ];
  });

  return { incomplete, pages: new Map(sorted) };
};

const semanticValue = (value: PdfValue): unknown => {
  switch (value.type) {
    case 'dictionary':
    case 'stream':
      return [
        value.type,
        value.entries
          .map(({ key, value: entry }) => {
            return [key, semanticValue(entry)];
          })
          .toSorted((a, b) => {
            return String(a[0]).localeCompare(String(b[0]));
          }),
      ];
    case 'array':
      return [value.type, value.items.map(semanticValue), value.omitted ?? 0];
    case 'reference':
      return [value.type, value.ref];
    case 'null':
      return [value.type];
    default:
      return [value.type, value.value];
  }
};

export const samePdfValue = (left: PdfValue, right: PdfValue): boolean => {
  return JSON.stringify(semanticValue(left)) === JSON.stringify(semanticValue(right));
};

const comparisonEntries = (value: PdfValue) => {
  return value.type === 'dictionary' || value.type === 'stream' ? value.entries : [{ key: 'Value', value }];
};

const indexEntries = (root: PdfValue) => {
  const seen = new Map<string, number>();

  return new Map(
    comparisonEntries(root).map(({ key, value }) => {
      const count = (seen.get(key) ?? 0) + 1;

      seen.set(key, count);

      return [`${key}${count > 1 ? ` (occurrence ${count})` : ''}`, value] as const;
    })
  );
};

export const compareObjects = (left: PdfObjectRecord, right: PdfObjectRecord): ComparisonRow[] => {
  const l = indexEntries(left.value),
    r = indexEntries(right.value);

  return [...new Set([...l.keys(), ...r.keys()])].map((key) => {
    const a = l.get(key),
      b = r.get(key);

    return {
      key,
      left: a,
      right: b,
      status: !a ? 'added' : !b ? 'removed' : samePdfValue(a, b) ? 'same' : 'changed',
    };
  });
};

const numberOf = (value: PdfValue | undefined) => {
  return value?.type === 'number' ? value.value : NaN;
};

const CHANNELS: Record<string, number> = { CalGray: 1, CalRGB: 3, DeviceCMYK: 4, DeviceGray: 1, DeviceRGB: 3 };

const refOf = (value: PdfValue | undefined) => {
  return value?.type === 'reference' ? value.ref : '';
};

const target = (value: PdfValue | undefined, objects: Objects) => {
  return refOf(value) ? objects.get(refOf(value))?.value : value;
};

/** Every byte as the parser keeps it in a string, which is as windows-1252 text. */
const BYTE_TEXT = new TextDecoder('windows-1252').decode(new Uint8Array(new Uint8Array(256).keys()));

const itemsOf = (space: PdfValue | undefined) => {
  return space?.type === 'array' ? space.items : [space];
};

/** A colour space's channels. One with a colour profile has them in the profile. */
const plainSpace = ([family, profile]: (PdfValue | undefined)[], objects: Objects): ColourSpace => {
  const name = family?.type === 'name' ? family.value : '';
  const id = name === 'ICCBased' ? refOf(profile) : '';
  const source = objects.get(id);

  return {
    calibrated: name === 'CalRGB',
    channels: source ? numberOf(resolved(source.value, 'N', objects)) : CHANNELS[name],
    exact: ['DeviceGray', 'DeviceRGB'].includes(name),
    profile: source && id,
  };
};

/** An image's colour space. A palette's colours are in another space, which can't have a palette too. */
const colourSpace = (object: PdfObjectRecord, objects: Objects): ColourSpace => {
  const items = itemsOf(resolved(object.value, 'ColorSpace', objects));
  const [family, base, last, table] = items;

  if (family?.type !== 'name' || family.value !== 'Indexed') {
    return plainSpace(items, objects);
  }

  const colours = target(table, objects);
  // The parser keeps no bytes for a very long string, and a palette needs at most 768. An empty one is refused.
  const bytes =
    colours?.type === 'string'
      ? Uint8Array.from(colours.bytes ?? (colours.value.length > 1024 ? '' : colours.value), (text) => {
          return BYTE_TEXT.indexOf(text);
        })
      : undefined;

  return {
    ...plainSpace(itemsOf(target(base, objects)), objects),
    palette: { bytes, id: refOf(table), last: numberOf(target(last, objects)) },
  };
};

/** A value that isn't null, or a reference to an object that wasn't found, because other readers may find it. */
const given = (object: PdfObjectRecord, key: string, objects: Objects) => {
  const value = resolved(object.value, key, objects) ?? property(object.value, key);

  return value?.type === 'null' ? undefined : value;
};

/** Whether the PDF says a JPEG's colours are stored as RGB. The browser can't be told. */
const isRawJpeg = (object: PdfObjectRecord, objects: Objects) => {
  const parms = resolved(object.value, 'DecodeParms', objects);
  const last = parms?.type === 'array' ? parms.items.at(-1) : parms;
  const settings = last?.type === 'reference' ? objects.get(last.ref)?.value : last;

  return settings && numberOf(resolved(settings, 'ColorTransform', objects)) === 0;
};

/** The ranges in `/Decode`: those that leave colours as they are, those that swap each value for its opposite, and the image's own. */
const decodeRanges = (object: PdfObjectRecord, objects: Objects, { channels, palette }: ColourSpace, bits: number) => {
  const decode = given(object, 'Decode', objects);
  const top = palette ? 2 ** bits - 1 : 1;
  const [plain, opposite] = [`0,${top}`, `${top},0`].map((range) => {
    return Array.from({ length: palette ? 1 : channels! })
      .fill(range)
      .join();
  });

  return { opposite, plain, ranges: (decode?.type === 'array' ? decode.items.map(numberOf).join() : decode?.type) || plain };
};

/** Whether `/Decode` swaps each value for its opposite. The browser decodes a JPEG and can't be told to, but it inverts ink values itself. */
const isSwapped = (object: PdfObjectRecord, objects: Objects, space: ColourSpace, bits: number, jpeg: boolean) => {
  const { opposite, plain, ranges } = decodeRanges(object, objects, space, bits);
  const inks = space.channels === 4;

  if (inks && ranges !== opposite) {
    throw new Error('its colours are meant for printing, and the browser would show them wrongly.');
  }

  if (![jpeg ? '' : opposite, inks ? opposite : plain].includes(ranges) || (jpeg && isRawJpeg(object, objects))) {
    throw new Error('the PDF changes its colours when it draws it.');
  }

  return !jpeg && ranges === opposite;
};

const isShape = (object: PdfObjectRecord, objects: Objects) => {
  const stencil = resolved(object.value, 'ImageMask', objects);

  return stencil?.type === 'boolean' && stencil.value;
};

const isKnown = (space: ColourSpace, jpeg: boolean): space is ColourSpace & { channels: number } => {
  const { channels = 0, palette = { last: 0 } } = space;

  return [1, 3, jpeg ? 4 : 1].includes(channels) && !(jpeg && space.palette) && palette.last >= 0 && palette.last < 256;
};

/** PDFium converts these from `/CalRGB` and draws the others as plain RGB, so these would come out in the wrong colours. */
const isCalibrated = ({ calibrated, palette }: ColourSpace, bits: number, swapped: boolean) => {
  return calibrated && !palette && (bits < 4 || swapped);
};

const samplePlan = (object: PdfObjectRecord, objects: Objects, jpeg: boolean): SamplePlan => {
  const size = imageDimensions(object, objects, jpeg);
  const shape = isShape(object, objects);
  const space = shape ? { channels: 1, exact: true } : colourSpace(object, objects);
  const bits = jpeg ? 8 : numberOf(resolved(object.value, 'BitsPerComponent', objects)) || Number(shape);

  if (!isKnown(space, jpeg) || !(shape ? [1] : [1, 2, 4, 8]).includes(bits)) {
    throw new Error("its colours are stored in a way this app can't convert.");
  }

  const swapped = isSwapped(object, objects, space, bits, jpeg);

  if (isCalibrated(space, bits, swapped)) {
    throw new Error("its colours are stored in a way this app can't convert.");
  }

  return { ...space, ...size, bits, id: object.id, jpeg, swapped };
};

const checkSize = (width: number, height: number, jpeg = false) => {
  if (jpeg ? width * height > MAX_JPEG_PIXELS : Math.max(width, height) > 4096 || width * height > 4_000_000) {
    throw new Error("it's too large to open safely in the browser.");
  }
};

const imageDimensions = (object: PdfObjectRecord, objects: Objects, jpeg: boolean) => {
  const [width, height] = ['Width', 'Height'].map((key) => {
    return numberOf(resolved(object.value, key, objects));
  });

  if (!(Number.isSafeInteger(width) && Number.isSafeInteger(height) && Math.min(width, height) > 0)) {
    throw new Error("its size isn't given, or isn't valid.");
  }

  checkSize(width, height, jpeg);

  return { height, width };
};

/** A /Crypt filter doesn't change the image. Reading the stream fails when it names a crypt filter that isn't supported. */
const PNG_FILTERS = new Set(['FlateDecode', 'Fl', 'ASCIIHexDecode', 'AHx', 'ASCII85Decode', 'A85', 'Crypt']);

export const isConvertible = ({ stream }: PdfObjectRecord) => {
  return stream?.filters.every((filter) => {
    return PNG_FILTERS.has(filter);
  });
};

/** The image that makes another transparent, when this app can apply it. */
const maskPlan = (value: PdfValue | undefined, objects: Objects) => {
  const record = objects.get(refOf(value));

  // `/Matte` says the colours were mixed with a background, which would have to be taken out again.
  if (!record || !hasSubtype(record, 'Image') || !isConvertible(record) || given(record, 'Matte', objects)) {
    return undefined;
  }

  const plan = samplePlan(record, objects, false);

  // A shape paints where its samples are 0, and a soft mask where they are highest.
  return plan.channels === 1 && plan.exact && !plan.palette ? { ...plan, swapped: plan.swapped !== isShape(record, objects) } : undefined;
};

/** Adds what makes parts of an image transparent: another image, or a range of its own colours. Its size counts towards the limits. */
const withTransparency = (plan: ImagePlan, image: SamplePlan, value: PdfValue | undefined, objects: Objects): ImagePlan => {
  const range = target(value, objects);
  const key = range?.type === 'array' ? range.items.map(numberOf) : [];

  // A JPEG's colours aren't exact enough to compare with a range.
  if (!image.jpeg && key.length === (image.palette ? 2 : image.channels * 2) && key.every(Number.isInteger)) {
    return { ...plan, key };
  }

  const mask = maskPlan(value, objects);

  if (!mask) {
    throw new Error("parts of it are transparent in a way this app can't convert.");
  }

  const [height, width] = [Math.max(plan.height, mask.height), Math.max(plan.width, mask.width)];

  checkSize(width, height);

  return { ...plan, height, mask, note: image.jpeg ? `Only the PNG keeps the transparency. ${plan.note}`.trim() : plan.note, width };
};

/** How to show or convert an image. Throws why it can't be, in plain words. The browser decodes a JPEG, so that can be larger. `opaque` leaves out a JPEG's transparency. */
export const imagePlan = (object: PdfObjectRecord, objects: Objects, jpeg = false, opaque?: boolean): ImagePlan => {
  const image = samplePlan(object, objects, jpeg);
  const { exact, height, swapped, width } = image;
  const shape = isShape(object, objects);
  // A soft mask comes first, as in PDF readers.
  const key = ['SMask', 'Mask'].find((name) => {
    return given(object, name, objects);
  });

  if (shape && !key) {
    return {
      height,
      mask: { ...image, swapped: !swapped },
      note: 'It has no colour of its own: the page gives it one. Here it is black.',
      width,
    };
  }

  const note = exact ? '' : 'Colours may differ from the page.';
  const plan = { height, image, note, width };

  try {
    // A shape can't be transparent in a second way, and PDF readers differ on one that is.
    return key ? withTransparency(plan, image, opaque || shape ? undefined : property(object.value, key), objects) : plan;
  } catch (error) {
    if (!jpeg) {
      throw error;
    }

    return { ...plan, note: `Transparency is left out. ${note}`.trim() };
  }
};

export interface ComparisonRow {
  key: string;
  left?: PdfValue;
  right?: PdfValue;
  status: 'same' | 'added' | 'removed' | 'changed';
}
type Objects = Map<string, PdfObjectRecord>;
type ColourSpace = {
  /** Whether it's `/CalRGB`, or a palette's colours are. */
  calibrated?: boolean;
  /** How many the space has. With a palette, those of its colours. */
  channels?: number;
  /** Whether its colours need no colour profile. */
  exact?: boolean;
  /** The bytes of its colours, or the id of the stream that has them, and the last colour's number. */
  palette?: { bytes?: Uint8Array; id: string; last: number };
  /** The id of its colour profile. */
  profile?: string;
};
/** How an image or a mask is stored. */
export type SamplePlan = ColourSpace & {
  bits: number;
  channels: number;
  height: number;
  id: string;
  jpeg: boolean;
  /** Whether `/Decode` swaps each value for its opposite. */
  swapped: boolean;
  width: number;
};
export type ImagePlan = {
  /** The size of the result, which is a mask's when that is larger. */
  height: number;
  width: number;
  /** Left out for a shape. */
  image?: SamplePlan;
  /** The lowest and highest sample of each channel that stand for transparent. */
  key?: number[];
  mask?: SamplePlan;
  /** How the result differs from the image on the page, or empty. */
  note: string;
};
