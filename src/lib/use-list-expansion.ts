import { useReducer, useState } from 'react';

import type { ScrollPosition } from './scroll-restoration';

/**
 * How far a view's long lists are expanded in one visit, so Back restores them with the scroll position.
 * Mutable visit-local storage, like ScrollPosition.
 */
export type ListExpansion = {
  /** Shown items of each long array, by object and path: the first `head` and the last `tail`. Paths hold document keys, hence a Map. */
  arrays: Map<string, { head: number; tail: number }>;
  /** Shown rows of each object's download list, by object id. */
  downloads: Map<string, number>;
  /** Shown page links of each resource, by object id. */
  pages: Map<string, number>;
  warnings?: number;
  /** An expanded warning list scrolls on its own, above the tabs. */
  warningsScroll: ScrollPosition;
  /** In a short pane, an object's heading and tabs scroll too, around the tab's own scroll area. */
  objectViewScroll: ScrollPosition;
};

export const newListExpansion = (): ListExpansion => {
  return { arrays: new Map(), downloads: new Map(), objectViewScroll: {}, pages: new Map(), warningsScroll: {} };
};

/** The visit's list expansion, or a component-local one when there is no visit, and a way to change it and rerender. */
export const useListExpansion = function useListExpansion(expansion: ListExpansion | undefined) {
  const [local] = useState(newListExpansion);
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
