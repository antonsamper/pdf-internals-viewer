/** Where focus goes when the control that held it is removed, reused or disabled. The title is there for every object and section. */
export const inspectorTitle = () => {
  return document.querySelector<HTMLElement>('[data-inspector-title]');
};

export const focusInspectorTitle = () => {
  inspectorTitle()?.focus({ preventScroll: true });
};

/**
 * Browsers scroll the focused element's scroll area on Page Down, so this focuses the open tab of the object that a click
 * opened. A control that has focus keeps it. Chromium and WebKit would outline the tab at the next key press, so
 * `data-scroll-target` hides that outline until the tab loses focus.
 */
export const scrollOpenedObject = () => {
  // While tabs change, the one being closed can still be on the page, but it is inert.
  const panel = document.querySelector<HTMLElement>('main [role="tabpanel"]:not([inert])');
  const focused = document.activeElement;

  // WebKit focuses the tab itself when a button in it is clicked.
  if (!panel || (focused && focused !== document.body && focused !== panel)) {
    return;
  }

  // In a very short window the pane can clip the whole tab. Firefox doesn't scroll it there, so this brings it into view.
  panel.focus();
  panel.dataset.scrollTarget = '';

  panel.addEventListener(
    'blur',
    () => {
      delete panel.dataset.scrollTarget;
    },
    { once: true }
  );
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
