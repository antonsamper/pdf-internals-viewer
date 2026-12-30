import { useState } from 'react';

import type { PreviewPage } from '@/lib/pdf/preview-page';

/** Whether the page preview is open, and the page it shows, which going to another page changes without changing the selection. */
export const usePreviewState = () => {
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState<PreviewPage>(1);
  const [paged, setPaged] = useState(false);

  return {
    /** Closes the preview for a new selection, which can change its page. */
    arrive: (pageAfter: (earlier: PreviewPage) => PreviewPage) => {
      setOpen(false);
      setPaged(false);
      setPage(pageAfter);
    },
    /** Goes to a page the reader chose in the preview. */
    goTo: (next: number) => {
      setPage(next);
      setPaged(true);
    },
    open,
    page,
    /** Whether the reader has gone to another page of the preview since making the selection. */
    paged,
    reset: () => {
      setOpen(false);
      setPage(1);
      setPaged(false);
    },
    setOpen,
    setPage,
  };
};
