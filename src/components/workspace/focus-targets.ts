/** On a phone every pane stays on the page, but the ones that don't show are inert. */
const SHOWN_PANE = '[data-pane]:not([inert])';

/**
 * Where focus goes when the control that held it is removed, reused or disabled. The title is there for every object and
 * section, unless a phone shows another pane.
 */
export const inspectorTitle = () => {
  return document.querySelector<HTMLElement>(`${SHOWN_PANE} [data-inspector-title]`);
};

export const focusInspectorTitle = () => {
  inspectorTitle()?.focus({ preventScroll: true });
};

const SHOWN_BYTES = `${SHOWN_PANE} [data-hex-viewport]`;

/**
 * The pane to keep on screen because it has keyboard focus. In the Explorer and Inspector, a click can leave focus on the link
 * that opened another pane, and the visitor is reading that other pane, so only focus the browser would outline counts.
 */
export const focusedPane = () => {
  const focused = document.activeElement;
  const pane = focused?.closest<HTMLElement>('[data-pane]')?.dataset.pane;

  return pane === 'bytes' || focused?.matches(':focus-visible') ? pane : undefined;
};

/** The open tab of an object, a section or the page preview. The bytes count only on a phone, where they replace the Inspector. */
const openedView = () => {
  // While tabs change, the one being closed can still be on the page, but it is inert.
  return document.querySelector<HTMLElement>(
    `${SHOWN_PANE} main [data-pane-scroll-area]:not([inert]), [data-workspace="mobile"] ${SHOWN_BYTES}`
  );
};

/**
 * Browsers scroll the focused element's scroll area on Page Down, so this focuses the view that a click opened. A control
 * that has focus keeps it. Chromium and WebKit would outline the view at the next key press, so `data-scroll-target` hides
 * that outline until the view loses focus.
 */
export const scrollOpenedView = (bringIntoView = true) => {
  const view = openedView();
  const focused = document.activeElement;

  if (!view) {
    return;
  }

  // WebKit focuses the view or the toolbar itself when a button in it is clicked. A button that the click disabled, or whose
  // pane it hid, can still have focus.
  if (
    focused &&
    focused !== document.body &&
    focused !== view &&
    !focused.matches('[data-document-toolbar], :disabled, [data-pane][inert] *')
  ) {
    return;
  }

  // A section takes focus only while it is the scroll target. A permanent `tabindex` would change where Tab stops.
  const addsTabIndex = !view.hasAttribute('tabindex');

  if (addsTabIndex) {
    view.tabIndex = -1;
  }

  // In a very short window the pane can clip the whole view, and Page Down in Firefox doesn't bring it back. WebKit can skip
  // the scroll that comes with focus when the click disabled the focused button, so this scrolls separately.
  view.focus({ preventScroll: true });

  if (bringIntoView) {
    // An object opens at its heading. The first key that scrolls its tab brings the tab into view.
    (view.closest('[data-object-view]') ?? view).scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  view.dataset.scrollTarget = '';

  const release = () => {
    // Switching to another window also sends `blur`, but the view has focus again when the reader comes back.
    if (document.activeElement === view) {
      return;
    }

    view.removeEventListener('blur', release);
    delete view.dataset.scrollTarget;

    if (addsTabIndex) {
      view.removeAttribute('tabindex');
    }
  };

  view.addEventListener('blur', release);
};

/** For the browser's own Back and Forward, which replace the view's content. `scrollOpenedView` then focuses the new view. */
export const releaseOpenedView = () => {
  document.querySelector<HTMLElement>('[data-scroll-target]')?.blur();
};

/** The row of the explorer's object list that Tab goes to, when the explorer shows such a list. Returns whether it does. */
export const focusObjectList = () => {
  const row = document.querySelector<HTMLElement>(`${SHOWN_PANE} [data-object-list] [tabindex="0"]`);

  // The browser's own scroll on focus can centre the row.
  row?.focus({ preventScroll: true });
  row?.scrollIntoView({ block: 'nearest', inline: 'nearest' });

  return Boolean(row);
};

export const focusToolbar = () => {
  document.querySelector<HTMLElement>('[data-document-toolbar]')?.focus({ preventScroll: true });
};

/**
 * The Inspector's title, or the bytes when a phone shows them. The Explorer and a pane that failed to show have neither
 * target, so focus goes to the toolbar.
 */
export const focusShownPane = () => {
  const target = inspectorTitle() ?? document.querySelector<HTMLElement>(SHOWN_BYTES);

  if (target) {
    target.focus({ preventScroll: true });
  } else {
    focusToolbar();
  }
};
