/** Where focus goes when the control that held it is removed, reused or disabled. The title is there for every object and section. */
export const inspectorTitle = () => {
  return document.querySelector<HTMLElement>('[data-inspector-title]');
};

export const focusInspectorTitle = () => {
  inspectorTitle()?.focus({ preventScroll: true });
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
