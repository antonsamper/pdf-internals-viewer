import type { PdfObjectRecord } from '@/lib/pdf/types';

import { MAX_STORED_NAME_LENGTH, visibleStoredName } from '@/lib/pdf/downloads';

/** Types that look the same once `typeLabel` cuts them count as one. A file can hold thousands of long ones, which are slow as keys. */
export const objectType = ({ kind }: PdfObjectRecord) => {
  return kind.slice(0, MAX_STORED_NAME_LENGTH + 1);
};

/** The type as the file gives it, with hidden characters as code points. */
export const typeLabel = (type: string) => {
  return visibleStoredName(type) || 'Empty name';
};

/** Each type with how many objects have it, the most common first. */
export const countObjectTypes = (objects: PdfObjectRecord[]) => {
  const counts = new Map<string, number>();

  for (const object of objects) {
    const type = objectType(object);

    counts.set(type, (counts.get(type) ?? 0) + 1);
  }

  return [...counts].toSorted(([a, countA], [b, countB]) => {
    return countB - countA || (a < b ? -1 : 1);
  });
};

/** The objects the chosen type leaves, or all of them without one. */
export const objectsOfType = (objects: PdfObjectRecord[], type: string | null) => {
  return type === null
    ? objects
    : objects.filter((object) => {
        return objectType(object) === type;
      });
};
