import { useReducer, useState } from 'react';

/**
 * How far the object inspector's long lists are expanded in one visit, so Back restores them with the scroll position.
 * Mutable visit-local storage, like ScrollPosition.
 */
export type ListExpansion = {
  /** Shown items of each long array, by object and path: the first `head` and the last `tail`. */
  arrays: Record<string, { head: number; tail: number }>;
  warnings?: number;
};

/** The visit's list expansion, or a component-local one when there is no visit, and a way to change it and rerender. */
export const useListExpansion = function useListExpansion(expansion: ListExpansion | undefined) {
  const [local] = useState<ListExpansion>(() => {
    return { arrays: {} };
  });
  const [, rerender] = useReducer((count: number) => {
    return count + 1;
  }, 0);
  const store = expansion ?? local;

  return {
    store,
    update: (change: (target: ListExpansion) => void) => {
      change(store);
      rerender();
    },
  };
};
