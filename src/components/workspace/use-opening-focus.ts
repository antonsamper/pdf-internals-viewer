import { useEffect } from 'react';

/**
 * Opening a PDF replaces the home page with the workspace, a failed download brings the home page back, and Cancel goes
 * when opening ends. Whichever held keyboard focus is removed, so this moves it to what is showing now. Focus on a
 * control that is still there, such as the header's Close PDF button, is left alone.
 */
export const useOpeningFocus = ({ busy, hasWorkspace }: { busy: boolean; hasWorkspace: boolean }) => {
  useEffect(() => {
    if (document.activeElement && document.activeElement !== document.body) {
      return;
    }

    document.querySelector<HTMLElement>(hasWorkspace ? '[data-document-toolbar]' : '[data-welcome]')?.focus({ preventScroll: true });
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- `busy` isn't read here, but Cancel goes away when it changes.
  }, [busy, hasWorkspace]);
};
