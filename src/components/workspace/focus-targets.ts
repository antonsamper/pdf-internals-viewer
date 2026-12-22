/** Where focus goes when the control that held it is removed, reused or disabled. The title is there for every object and section. */
export const inspectorTitle = () => {
  return document.querySelector<HTMLElement>('[data-inspector-title]');
};

export const focusInspectorTitle = () => {
  inspectorTitle()?.focus({ preventScroll: true });
};

/**
 * Browsers scroll the focused element's scroll area on Page Down, so this focuses the view that a click opened. A control
 * that has focus keeps it. Chromium and WebKit would outline the view at the next key press, so `data-scroll-target` hides
 * that outline until the view loses focus.
 */
const focusScrollArea = (selector: string) => {
  // While tabs change, the one being closed can still be on the page, but it is inert.
  const view = document.querySelector<HTMLElement>(`main ${selector}:not([inert])`);
  const focused = document.activeElement;

  if (!view) {
    return;
  }

  // WebKit focuses the view or the toolbar itself when a button in it is clicked. A button that the click disabled can still have focus.
  if (focused && focused !== document.body && focused !== view && !focused.matches('[data-document-toolbar], :disabled')) {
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
  view.scrollIntoView({ block: 'nearest', inline: 'nearest' });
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

/** The open tab of an object. Does nothing when a section is showing. */
export const scrollOpenedObject = () => {
  focusScrollArea('[role="tabpanel"]');
};

/** The open tab of an object, or a section. */
export const scrollOpenedView = () => {
  focusScrollArea('[data-pane-scroll-area]');
};

export const focusToolbar = () => {
  document.querySelector<HTMLElement>('[data-document-toolbar]')?.focus({ preventScroll: true });
};

/** For a phone, where only one pane is on the page. A pane that failed to show has neither target, so focus goes to the toolbar. */
export const focusPhonePane = () => {
  const target = inspectorTitle() ?? document.querySelector<HTMLElement>('[data-hex-viewport]');

  if (target) {
    target.focus({ preventScroll: true });
  } else {
    focusToolbar();
  }
};
