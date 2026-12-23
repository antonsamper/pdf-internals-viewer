import { useEffect, useState } from 'react';

import { bytesHaveFocus } from './focus-targets';

/** Whether the panes take turns on screen, and the one that shows when they do. */
export const useMobilePane = () => {
  // Match the build-time render; adapt after hydration on narrow screens.
  const [narrow, setNarrow] = useState(false);
  const [mobilePane, setMobilePane] = useState('inspector');

  useEffect(() => {
    // Same range as the `w900` breakpoint token: widths below 901px.
    const query = window.matchMedia('(width < 901px)');
    const update = () => {
      // The pane last chosen may be another, and hiding the bytes would drop their focus.
      if (query.matches && bytesHaveFocus()) {
        setMobilePane('bytes');
      }

      setNarrow(query.matches);
    };

    update();
    query.addEventListener('change', update);

    return () => {
      return query.removeEventListener('change', update);
    };
  }, []);

  return { mobilePane, narrow, setMobilePane };
};
