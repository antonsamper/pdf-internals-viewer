import { useEffect, useEffectEvent, useRef } from 'react';

import type { SitePath } from '@/lib/site-content';

import { replaceSampleParam } from '@/lib/site-route';

/**
 * Leaving for a public page cancels a sample that is still opening, because its error or its PDF would arrive on a page the
 * reader didn't open it from. The history entry left behind still names the sample, and only the current entry can be
 * changed, so its name is removed when the reader returns to it.
 */
export const useSampleNavigation = ({
  cancelSample,
  noSample,
  path,
}: {
  cancelSample: () => void;
  /** A local file is open, or no document is open or opening and no error is showing. */
  noSample: boolean;
  path: SitePath;
}) => {
  const shownPath = useRef(path);
  const navigated = useEffectEvent(() => {
    if (path !== '/') {
      cancelSample();
    } else if (noSample) {
      replaceSampleParam();
    }
  });

  useEffect(() => {
    // The first page shown may be a `?sample=` link that is about to open.
    if (shownPath.current !== path) {
      shownPath.current = path;
      // oxlint-disable-next-line react-doctor/no-pass-data-to-parent -- cancels work after browser navigation and passes no data.
      navigated();
    }
  }, [path]);
};
