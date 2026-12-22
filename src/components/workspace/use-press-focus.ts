import type { MouseEvent } from 'react';

import { useEffectEvent, useLayoutEffect, useState } from 'react';

/**
 * Pressing a control from the keyboard can replace, reuse or disable it, which loses keyboard focus or leaves it on something
 * else. Spread the result on an element around such controls: when a press inside it changes `shown`, `moveFocus` runs once
 * the change is on the page. A pointer click never moves focus, so Page Down still scrolls the view that was clicked.
 */
export const usePressFocus = (shown: string, moveFocus: () => void) => {
  const [press, setPress] = useState<{ shown: string } | null>(null);
  const settle = useEffectEvent((before: string) => {
    if (before !== shown) {
      moveFocus();
    }
  });

  useLayoutEffect(() => {
    if (press) {
      settle(press.shown);
    }
  }, [press]);

  return {
    // Not `onClickCapture`: React can render between the two phases, before the pressed control has changed anything.
    onClick: (event: MouseEvent) => {
      // The browser counts pointer clicks in `detail`, so it is 0 for a press from the keyboard.
      if (event.detail === 0) {
        setPress({ shown });
      }
    },
  };
};

/** The Inspector's title takes focus because it is there for every object and section. */
export const focusInspectorTitle = () => {
  document.querySelector<HTMLElement>('[data-inspector-title]')?.focus({ preventScroll: true });
};

export const focusToolbar = () => {
  document.querySelector<HTMLElement>('[data-document-toolbar]')?.focus({ preventScroll: true });
};
