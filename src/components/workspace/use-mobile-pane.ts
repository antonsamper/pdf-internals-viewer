import { useEffect, useLayoutEffect, useRef, useState } from 'react';

import { focusedPane, focusShownPane, scrollOpenedView } from './focus-targets';

/** The `w900` breakpoint token's range: widths below 901px. */
export const narrowScreen = () => {
  return window.matchMedia('(width < 901px)');
};

/** Whether the panes take turns on screen, and the one that shows when they do. */
export const useMobilePane = () => {
  // Match the build-time render; adapt after hydration on narrow screens.
  const [narrow, setNarrow] = useState(false);
  const [mobilePane, setMobilePane] = useState('inspector');
  const crossing = useRef<{ focused: Element | null; fromKeyboard: boolean } | null>(null);

  useEffect(() => {
    const query = narrowScreen();
    const update = () => {
      const pane = query.matches && focusedPane();

      // The pane last chosen may be another, and hiding this one would drop its focus.
      if (pane) {
        setMobilePane(pane);
      }

      const focused = document.activeElement;

      // The dividers and the pane buttons are each on one side of 900px only, and a removed control no longer shows how it got focus.
      // Without a workspace there are none to remove. A home page button can still go in the render that sets `narrow`, when it
      // opens a PDF as the page hydrates, and `useOpeningFocus` moves focus then.
      crossing.current = document.querySelector('[data-workspace]') && {
        focused,
        fromKeyboard: Boolean(focused?.matches(':focus-visible')),
      };
      setNarrow(query.matches);
    };

    update();
    query.addEventListener('change', update);

    return () => {
      return query.removeEventListener('change', update);
    };
  }, []);

  useLayoutEffect(() => {
    const { focused, fromKeyboard } = crossing.current ?? {};
    const focusLost = () => {
      const current = document.activeElement;

      return current?.closest('[data-pane][inert]') || (focused?.isConnected === false && (!current || current === document.body));
    };

    crossing.current = null;

    // After a click, Page Down would have nothing to scroll.
    if (focusLost() && !fromKeyboard) {
      scrollOpenedView();
    }

    // There may be no opened view: the Explorer has none.
    if (focusLost()) {
      focusShownPane();
    }
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- not read here, but panes hide and controls go away when it changes.
  }, [narrow]);

  return { inspectorShown: !narrow || mobilePane === 'inspector', mobilePane, narrow, setMobilePane };
};
