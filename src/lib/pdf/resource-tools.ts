import type { PdfDocumentInfo, PdfObjectRecord, PdfValue } from './types';

import { hasSubtype, property, resourceScopes } from './navigation';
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
const scopedValues = function* scopedValues(entries: { key: string; value: PdfValue }[]) {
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

/** Fail closed on masks, nonstandard decoding and color spaces requiring interpretation. */
export const imagePlan = (object: PdfObjectRecord): ImagePlan => {
  if (!hasSubtype(object, 'Image')) {
    throw new Error('This object is not an image XObject.');
  }

  const { height, width } = imageDimensions(object);

  if (
    ['Decode', 'ImageMask', 'Mask', 'SMask', 'SMaskInData'].some((key) => {
      return property(object.value, key) !== undefined;
    })
  ) {
    throw new Error(
      'Thumbnail unavailable: custom decoding or image masks require a full renderer. Inspect the dictionary and stream instead.'
    );
  }

  return { channels: imageChannels(object), height, width };
};

const numberProperty = (object: PdfObjectRecord, key: string) => {
  const value = property(object.value, key);

  return value?.type === 'number' ? value.value : NaN;
};

const validImageSide = (size: number) => {
  return Number.isSafeInteger(size) && size > 0 && size <= 4096;
};

const imageDimensions = (object: PdfObjectRecord) => {
  const width = numberProperty(object, 'Width'),
    height = numberProperty(object, 'Height');

  if (!validImageSide(width) || !validImageSide(height) || width * height > 4000000) {
    throw new Error('Thumbnail unavailable: image dimensions exceed the 4 megapixel / 4096 pixel safety limit or are invalid.');
  }

  return { height, width };
};

const imageChannels = (object: PdfObjectRecord): ImagePlan['channels'] => {
  const space = property(object.value, 'ColorSpace');

  if (space?.type !== 'name' || !['DeviceRGB', 'DeviceGray'].includes(space.value) || numberProperty(object, 'BitsPerComponent') !== 8) {
    throw new Error(
      'Thumbnail unavailable: only 8-bit DeviceRGB and DeviceGray images are supported here. Inspect the dictionary and stream instead.'
    );
  }

  return space.value === 'DeviceRGB' ? 3 : 1;
};

export const imageRgba = (plan: ImagePlan, bytes: Uint8Array): Uint8ClampedArray => {
  const expected = plan.width * plan.height * plan.channels;

  if (bytes.length !== expected) {
    throw new Error('Thumbnail unavailable: decoded sample length does not match the image dimensions.');
  }

  const rgba = new Uint8ClampedArray(plan.width * plan.height * 4);

  for (let i = 0, p = 0; i < bytes.length; i += plan.channels, p += 4) {
    rgba[p] = bytes[i];
    rgba[p + 1] = bytes[i + (plan.channels === 3 ? 1 : 0)];
    rgba[p + 2] = bytes[i + (plan.channels === 3 ? 2 : 0)];
    rgba[p + 3] = 255;
  }

  return rgba;
};

export interface ComparisonRow {
  key: string;
  left?: PdfValue;
  right?: PdfValue;
  status: 'same' | 'added' | 'removed' | 'changed';
}
export type ImagePlan = {
  width: number;
  height: number;
  channels: 1 | 3;
};
