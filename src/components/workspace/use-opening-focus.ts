import { useEffect } from 'react';

/** Moves lost focus to the toolbar, the public page or the home page. Only one of them is on the page at a time. */
const recoverFocus = () => {
  if (document.activeElement && document.activeElement !== document.body) {
    return;
  }

  document.querySelector<HTMLElement>('[data-document-toolbar], [data-reading-page], [data-welcome]')?.focus({ preventScroll: true });
};

/**
 * Opening a PDF replaces the home page with the workspace, a failed download brings the home page back, Cancel goes when
 * opening ends, and Dismiss error goes with its error. Whichever held keyboard focus is removed, so this moves it to what
 * is showing now. Focus on a control that is still there, such as the header's Close PDF button, is left alone.
 */
export const useOpeningFocus = ({ busy, error, hasWorkspace }: { busy: boolean; error: string | null; hasWorkspace: boolean }) => {
  useEffect(() => {
    recoverFocus();
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- neither is read here, but controls and pages go away when they change.
  }, [busy, hasWorkspace]);

  useEffect(() => {
    // A new error removes nothing, and moving focus as it appears could interrupt its announcement.
    if (!error) {
      recoverFocus();
    }
  }, [error]);
};
