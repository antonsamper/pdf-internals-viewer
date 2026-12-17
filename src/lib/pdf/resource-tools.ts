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

/** What a walk below one object or page found: resource ids, the lowest DFS index it reached that is still on the stack, and whether it was cut short. */
type WalkFrame = { ids: Set<string>; low: number; cut: boolean };

/**
 * Pages exposing a resource, not proof that a drawing operator uses it.
 *
 * Every value the walk reads, every resource id it copies and every link it records costs a step. The resources
 * reachable from each referenced object are found once per pass and shared by every page that reaches it. Objects that
 * reach each other (a form whose `/Resources` lists the form again) form one strongly connected component, found with
 * Tarjan's algorithm, and share one result. A result cut short by the depth limit or the budget isn't kept, so a page
 * that reaches the object by a shorter path reads it again.
 */
export const resourcePageAccess = (document: PdfDocumentInfo, objects: Map<string, PdfObjectRecord>) => {
  const pages = new Map<string, number[]>();
  let remaining = 100000;
  let incomplete = false;
  const step = () => {
    if (remaining > 0) {
      remaining--;

      return true;
    }

    incomplete = true;

    return false;
  };

  // Each page-tree node the inheritance walk reads costs a step, so a long shared /Parent chain is read once and counted.
  const scopeOf = resourceScopes(objects, step);
  const reachable = new Map<string, readonly string[]>();
  const scopes = new Map<PdfValue, readonly string[]>();
  /** Objects whose component is still open, by DFS index. */
  const onStack = new Map<string, number>();
  const stack: string[] = [];
  let counter = 0;

  const merge = (ids: Iterable<string>, frame: WalkFrame) => {
    for (const id of ids) {
      if (!step()) {
        frame.cut = true;

        return;
      }

      frame.ids.add(id);
    }
  };

  const walk = (value: PdfValue, depth: number, frame: WalkFrame) => {
    if (!step() || depth > 32) {
      incomplete = true;
      frame.cut = true;
    } else if (value.type === 'reference') {
      follow(value.ref, depth, frame);
    } else if (value.type === 'array') {
      if (value.omitted) {
        incomplete = true;
      }

      walkAll(value.items, depth, frame);
    } else if (value.type === 'dictionary' || value.type === 'stream') {
      walkAll(
        value.entries
          .filter((entry) => {
            // Parent points out of resource scope and could traverse the whole page tree.
            return entry.key.replace(/^\//, '') !== 'Parent';
          })
          .map((entry) => {
            return entry.value;
          }),
        depth,
        frame
      );
    }
  };

  const walkAll = (children: PdfValue[], depth: number, frame: WalkFrame) => {
    for (const child of children) {
      if (remaining <= 0) {
        incomplete = true;
        frame.cut = true;
        break;
      }

      walk(child, depth + 1, frame);
    }
  };

  const follow = (ref: string, depth: number, frame: WalkFrame) => {
    const known = reachable.get(ref);
    const open = onStack.get(ref);
    const object = objects.get(ref);

    if (known) {
      merge(known, frame);
    } else if (open !== undefined) {
      frame.low = Math.min(frame.low, open);
    } else if (object) {
      const own = enter(object, depth);

      frame.low = Math.min(frame.low, own.low);
      frame.cut ||= own.cut;
      merge(own.ids, frame);
    } else {
      incomplete = true;
    }
  };

  const enter = (object: PdfObjectRecord, depth: number) => {
    const index = counter++;
    const own: WalkFrame = { cut: false, ids: new Set(resourceKind(object) ? [object.id] : []), low: index };

    onStack.set(object.id, index);
    stack.push(object.id);
    walk(object.value, depth + 1, own);

    // The first object of its component to be entered closes it; everything in a component reaches the same resources.
    if (own.low === index) {
      const ids = [...own.ids];

      for (const member of stack.splice(stack.lastIndexOf(object.id))) {
        onStack.delete(member);

        if (!own.cut) {
          reachable.set(member, ids);
        }
      }
    }

    return own;
  };

  document.pages.forEach((id, index) => {
    const page = objects.get(id);
    const root = page && scopeOf(page);

    if (!root) {
      return;
    }

    let ids = scopes.get(root.value);

    if (!ids) {
      const frame: WalkFrame = { cut: false, ids: new Set(), low: Infinity };

      walk(root.value, 0, frame);
      ids = [...frame.ids];

      if (!frame.cut) {
        scopes.set(root.value, ids);
      }
    }

    for (const ref of ids) {
      if (!step()) {
        break;
      }

      const list = pages.get(ref);

      if (list) {
        list.push(index + 1);
      } else {
        pages.set(ref, [index + 1]);
      }
    }
  });

  return { incomplete, pages };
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
