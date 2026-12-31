import type { ResourceCategory, ResourceEntry } from '@/lib/pdf/resource-catalog';
import type { PdfObjectRecord, PdfValue } from '@/lib/pdf/types';

import { MAX_STORED_NAME_LENGTH, visibleStoredName } from '@/lib/pdf/downloads';
import { hasSubtype, property } from '@/lib/pdf/navigation';

type Objects = Map<string, PdfObjectRecord>;

/** An Objects search names every object, and all of them can lead to one long chain of references. */
const MAX_REFERENCES = 16;

/** A dictionary's value for a key, through references. */
export const resolved = (value: PdfValue, key: string, objects: Objects) => {
  let found = property(value, key);

  for (let step = 0; found?.type === 'reference' && step < MAX_REFERENCES; step++) {
    found = objects.get(found.ref)?.value;
  }

  return found?.type === 'reference' ? undefined : found;
};

/** A name with only spaces where a list would show it counts as none. */
export const nameText = (value: PdfValue | undefined) => {
  return (value?.type === 'name' || value?.type === 'string') && value.value.slice(0, MAX_STORED_NAME_LENGTH).trim()
    ? value.value
    : undefined;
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

/** What a resource card is headed with: a font's name, an image's size, or the kind of resource. */
export const resourceTitle = ({ kind, object }: Pick<ResourceEntry, 'kind' | 'object'>, objects: Objects) => {
  if (kind === 'Font') {
    return visibleStoredName(fontName(object, objects) ?? UNNAMED_FONT);
  }

  return kind === 'Image' ? imageTitle(object, objects) : kind;
};

/** Lower-case text the search box looks in, kept with its entry so typing doesn't rebuild it. */
const searchTexts = new WeakMap<ResourceEntry, string>();

const searchText = (entry: ResourceEntry, objects: Objects) => {
  let text = searchTexts.get(entry);

  if (text === undefined) {
    const { downloads, kind, object } = entry;

    text = [
      object.id,
      object.label,
      property(object.value, 'BaseFont')?.text ?? '',
      kind,
      // A font's title is slower to build than its name, which is searched uncut.
      (kind === 'Font' && fontName(object, objects)) || resourceTitle(entry, objects),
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
