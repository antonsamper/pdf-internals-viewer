import type { RefObject } from 'react';

import { useLayoutEffect, useRef, useState } from 'react';

/**
 * A "Show more" button disappears after its last click. Without this, keyboard focus falls back to the page body and
 * keyboard users start again from the top. Call `expectFocus` in the click handler; once the list is complete, the element on `ref` gets focus.
 */
export const useListFocus = function useListFocus<T extends HTMLElement>(complete: boolean, target?: RefObject<T | null>) {
  const own = useRef<T>(null);
  const ref = target ?? own;
  const pending = useRef(false);

  useLayoutEffect(() => {
    if (pending.current && complete) {
      // Focus must not scroll the pane away from what the user was reading.
      ref.current?.focus({ preventScroll: true });
    }

    pending.current = false;
  });

  return {
    expectFocus: () => {
      pending.current = true;
    },
    ref,
  };
};

/**
 * `useListFocus` for a list that shows its first `shown` of `total` items: the last click moves focus to the first item it revealed.
 * Call `showMore` with the new count before applying it, and spread `itemProps(index)` on each item.
 */
export const useRevealedItemFocus = function useRevealedItemFocus<T extends HTMLElement>(shown: number, total: number) {
  const focus = useListFocus<T>(shown >= total);
  const [revealed, setRevealed] = useState<number>();

  return {
    itemProps: (index: number) => {
      return index === revealed ? { ref: focus.ref, tabIndex: -1 } : {};
    },
    showMore: (next: number) => {
      if (next >= total) {
        setRevealed(shown);
        focus.expectFocus();
      }
    },
  };
};
