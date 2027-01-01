import { useEffect, useLayoutEffect } from 'react';

import { inspectorTitle } from './focus-targets';

/** The toolbar, the public page or the home page. Only one of them is on the page at a time. */
const shownView = () => {
  return document.querySelector<HTMLElement>('[data-document-toolbar], [data-reading-page], [data-welcome]');
};

/** The password field, unless a phone shows another pane. */
const passwordField = () => {
  return document.querySelector<HTMLInputElement>('[data-pane]:not([inert]) #pdf-password');
};

const moveFocus = (target: HTMLElement) => {
  target.focus({ preventScroll: true });

  // Tabbing back to a field selects its text, so typing replaces a wrong password. Focusing it from a script doesn't.
  if (target instanceof HTMLInputElement) {
    target.select();
  }
};

/** Leaves focus alone if a control has it, unless that control is in `disabledForm`. */
const recoverFocus = (target = shownView(), disabledForm?: HTMLFormElement | null) => {
  const focused = document.activeElement;

  if (target && (!focused || focused === document.body || disabledForm?.contains(focused))) {
    moveFocus(target);
  }
};

/**
 * Opening a PDF replaces the home page with the workspace, a failed download brings the home page back, Cancel goes when
 * opening ends, and Dismiss error goes with its error. Whichever held keyboard focus is removed, so this moves it to what
 * is showing now. The password form loses focus too: it is disabled while a PDF unlocks and removed afterwards. Focus on a
 * control that is still there, such as the header's Open PDF button, is left alone, except when a locked PDF opens: the
 * next thing to do is to type its password.
 */
export const useOpeningFocus = ({
  busy,
  checking,
  error,
  hasWorkspace,
  unlocking,
}: {
  busy: boolean;
  /** Apart from `busy`, because the control that chose the file goes only when the check ends and the opening starts. */
  checking: boolean;
  error: string | null;
  hasWorkspace: boolean;
  unlocking: boolean;
}) => {
  // Runs before the effect below, which then finds the field in focus. A wrong password doesn't change `busy`, and neither
  // does a file that is turned away while a locked one stays open.
  useLayoutEffect(() => {
    const field = passwordField();

    if (!busy && field) {
      moveFocus(field);
      // In a short window the field can be below the fold.
      field.scrollIntoView({ block: 'nearest' });
    }
  }, [busy]);

  useEffect(() => {
    recoverFocus();
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- none is read here, but controls and pages go away when they change.
  }, [busy, checking, hasWorkspace]);

  useEffect(() => {
    // A new error removes nothing, and moving focus as it appears could interrupt its announcement.
    if (!error) {
      recoverFocus();
    }
  }, [error]);

  // A wrong password's error shows in this render. `useEffect` can run after someone has started typing again, and
  // selecting those letters would let the next one replace them.
  useLayoutEffect(() => {
    const field = passwordField();

    if (!unlocking && field) {
      // Browsers take focus from a disabled control in a later frame, so a quick unlock can end with it still in the form.
      recoverFocus(field, field.form);
    }
  }, [unlocking]);

  // Runs after the effect above for opening, so a PDF opened while another unlocks still moves focus to the toolbar.
  useEffect(() => {
    // The field is gone once the PDF unlocks, and a phone may be showing another pane than the Inspector.
    if (!unlocking && !passwordField()) {
      recoverFocus(inspectorTitle() ?? undefined);
    }
  }, [unlocking]);
};
