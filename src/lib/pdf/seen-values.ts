import type { PdfValue } from './types';

/**
 * Records the values a walk reaches. Objects that share an offset share one value, so a value alone doesn't say which object it was
 * reached in. `owner` is the object that holds it: its own id when it's indirect, otherwise that of the nearest object around it.
 */
export const seenValues = function seenValues() {
  const byOwner = new Map<string | undefined, Set<PdfValue | PdfValue[]>>();
  let size = 0;

  return {
    /** Adds a value, and returns whether it was there before. */
    add: (value: PdfValue | PdfValue[], owner: string | undefined) => {
      const values = byOwner.get(owner) ?? new Set();

      if (values.has(value)) {
        return true;
      }

      byOwner.set(owner, values.add(value));
      size++;

      return false;
    },
    size: () => {
      return size;
    },
  };
};

export type SeenValues = ReturnType<typeof seenValues>;
