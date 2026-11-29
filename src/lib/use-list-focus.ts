import type { RefObject } from 'react';

import { useLayoutEffect, useRef } from 'react';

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
