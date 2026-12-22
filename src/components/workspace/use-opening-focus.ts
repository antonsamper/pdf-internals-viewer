import { useEffect } from 'react';

import { inspectorTitle } from './focus-targets';

/** The toolbar, the public page or the home page. Only one of them is on the page at a time. */
const shownView = () => {
  return document.querySelector<HTMLElement>('[data-document-toolbar], [data-reading-page], [data-welcome]');
};

/** Leaves focus alone if a control has it, unless that control is in `disabledForm`. */
const recoverFocus = (target = shownView(), disabledForm?: HTMLFormElement | null) => {
  const focused = document.activeElement;

  if (focused && focused !== document.body && !disabledForm?.contains(focused)) {
    return;
  }

  target?.focus({ preventScroll: true });

  // Tabbing back to a field selects its text, so typing replaces a wrong password. Focusing it from a script doesn't.
  if (target instanceof HTMLInputElement) {
    target.select();
  }
};

/**
 * Opening a PDF replaces the home page with the workspace, a failed download brings the home page back, Cancel goes when
 * opening ends, and Dismiss error goes with its error. Whichever held keyboard focus is removed, so this moves it to what
 * is showing now. The password form loses focus too: it is disabled while a PDF unlocks and removed afterwards. Focus on a
 * control that is still there, such as the header's Close PDF button, is left alone.
 */
export const useOpeningFocus = ({
  busy,
  error,
  hasWorkspace,
  unlocking,
}: {
  busy: boolean;
  error: string | null;
  hasWorkspace: boolean;
  unlocking: boolean;
}) => {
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

  // Runs after the effect above for opening, so a PDF opened while another unlocks still moves focus to the toolbar.
  useEffect(() => {
    if (!unlocking) {
      // The field is gone once the PDF unlocks, and a phone may be showing another pane than the Inspector.
      const field = document.querySelector<HTMLInputElement>('#pdf-password');

      // Browsers take focus from a disabled control in a later frame, so a quick unlock can end with it still in the form.
      recoverFocus(field ?? inspectorTitle() ?? undefined, field?.form);
    }
  }, [unlocking]);
};
