import type { KeyboardEvent, MouseEvent } from 'react';

import { useEffectEvent, useLayoutEffect, useState } from 'react';

/**
 * Pressing a control from the keyboard can replace, reuse or disable it, which loses keyboard focus or leaves it on something
 * else. Spread the result on an element around such controls: when a press inside it changes `shown`, `moveFocus` runs once
 * the change is on the page. A pointer click never runs it, so Page Down still scrolls the view that was clicked. If that
 * click removes, disables or hides what was clicked, Page Down has nothing to scroll, so `replaceScrollTarget` runs instead.
 */
export const usePressFocus = (shown: string, moveFocus: () => void, replaceScrollTarget?: () => void) => {
  const [press, setPress] = useState<{ clicked?: Element; shown: string } | null>(null);
  const settle = useEffectEvent(({ clicked, shown: before }: { clicked?: Element; shown: string }) => {
    if (before === shown) {
      return;
    }

    if (!clicked) {
      moveFocus();
    } else if (!clicked.isConnected || clicked.closest(':disabled, [data-pane][inert]')) {
      replaceScrollTarget?.();
    }
  });

  useLayoutEffect(() => {
    if (press) {
      settle(press);
    }
  }, [press]);

  return {
    // Not `onClickCapture`: React can render between the two phases, before the pressed control has changed anything.
    onClick: (event: MouseEvent) => {
      // The browser counts pointer clicks in `detail`, so it is 0 for a press from the keyboard.
      if (event.detail === 0) {
        setPress({ shown });
      } else if (replaceScrollTarget) {
        setPress({ clicked: event.target as Element, shown });
      }
    },
    // A view that acts on the key itself prevents the default action, so no click follows. Enter on a byte in the hex view does.
    onKeyDown: (event: KeyboardEvent) => {
      if (event.defaultPrevented) {
        setPress({ shown });
      }
    },
  };
};
