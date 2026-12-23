import { useEffect, useLayoutEffect, useState } from 'react';

import { focusedPane, focusPhonePane, scrollOpenedView } from './focus-targets';

/** The `w900` breakpoint token's range: widths below 901px. */
export const narrowScreen = () => {
  return window.matchMedia('(width < 901px)');
};

/** Whether the panes take turns on screen, and the one that shows when they do. */
export const useMobilePane = () => {
  // Match the build-time render; adapt after hydration on narrow screens.
  const [narrow, setNarrow] = useState(false);
  const [mobilePane, setMobilePane] = useState('inspector');

  useEffect(() => {
    const query = narrowScreen();
    const update = () => {
      const pane = query.matches && focusedPane();

      // The pane last chosen may be another, and hiding this one would drop its focus.
      if (pane) {
        setMobilePane(pane);
      }

      setNarrow(query.matches);
    };

    update();
    query.addEventListener('change', update);

    return () => {
      return query.removeEventListener('change', update);
    };
  }, []);

  useLayoutEffect(() => {
    const focusHidden = () => {
      return document.activeElement?.closest('[data-pane][inert]');
    };

    // A clicked control in a pane that is now hidden still has focus, so Page Down would have nothing to scroll.
    if (narrow && focusHidden()) {
      scrollOpenedView();

      // The Explorer has no opened view.
      if (focusHidden()) {
        focusPhonePane();
      }
    }
  }, [narrow]);

  return { mobilePane, narrow, setMobilePane };
};
