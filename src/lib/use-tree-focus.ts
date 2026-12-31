import type { FocusEvent, KeyboardEvent, RefObject } from 'react';

import { useLayoutEffect, useState } from 'react';
import { flushSync } from 'react-dom';

/** The row that last had focus, and what was open then. */
interface FocusedRow {
  key: string;
  open: string;
}

const LABEL = '[data-tree-label]';

/** How many pages on each side of the focused one stay drawn, which is about as far as Page Up and Page Down go. */
const NEAR_PAGES = 25;

/** A row's label, not one of a row inside it. */
const labelOf = (row: Element | null | undefined) => {
  return row?.querySelector<HTMLElement>(LABEL);
};

const rowOf = (element: Element) => {
  return element.closest<HTMLElement>('[data-tree-row]');
};

const labelsIn = (nav: Element) => {
  return Array.from(nav.querySelectorAll<HTMLElement>(LABEL));
};

/** The row itself, or the ancestor that hides it by being collapsed. */
const shownKey = (key: string, expanded: Set<string>) => {
  for (let end = key.indexOf('/'); end >= 0; end = key.indexOf('/', end + 1)) {
    if (!expanded.has(key.slice(0, end))) {
      return key.slice(0, end);
    }
  }

  return key;
};

const inView = (nav: HTMLElement, label: HTMLElement) => {
  const view = nav.getBoundingClientRect();
  const { bottom, top } = label.getBoundingClientRect();

  return bottom > view.top && top < view.bottom;
};

/** The row one view away from `from`, or the next one when that is taller than the view. */
const labelOneViewAway = (nav: HTMLElement, from: HTMLElement, down: boolean) => {
  const labels = labelsIn(nav);
  const index = labels.indexOf(from);
  const { bottom, top } = from.getBoundingClientRect();
  const near = down
    ? labels.slice(index + 1).filter((label) => {
        return label.getBoundingClientRect().bottom <= top + nav.clientHeight;
      })
    : labels.slice(0, index).filter((label) => {
        return label.getBoundingClientRect().top >= bottom - nav.clientHeight;
      });

  return (down ? near.at(-1) : near[0]) ?? labels[index + (down ? 1 : -1)];
};

/** Right opens a branch and then goes into it. Left closes it, or goes to the row it is in. Returns the label to go to, if any. */
const labelAcross = (nav: HTMLElement, from: HTMLElement, right: boolean) => {
  const row = rowOf(from)!;
  const toggle = row.firstElementChild!.querySelector<HTMLElement>('[aria-expanded]');
  const expanded = toggle?.getAttribute('aria-expanded') === 'true';

  if (toggle && expanded !== right) {
    toggle.click();

    return undefined;
  }

  if (!right) {
    return labelOf(rowOf(row.parentElement!));
  }

  const labels = labelsIn(nav);

  return expanded ? labels[labels.indexOf(from) + 1] : undefined;
};

const KEYS = new Set(['ArrowDown', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'End', 'Home', 'PageDown', 'PageUp']);

/**
 * The page tree's keys, and the one row Tab goes to: the row that has focus or had it last, until something else opens. Then
 * it's the open page's row, or the first page in view. That row and the pages beside it have to be drawn, because removing a
 * focused row drops focus and the arrow keys look for the next row on the page.
 */
export const useTreeFocus = ({
  count,
  expanded,
  focusedRef,
  navRef,
  open,
  openPage,
  topRow,
  followScroll,
}: {
  count: number;
  expanded: Set<string>;
  /** Set while a row has focus. */
  focusedRef: RefObject<boolean>;
  navRef: RefObject<HTMLElement | null>;
  /** Names the open object, and the page number it was opened under. */
  open: string;
  openPage: number | undefined;
  /** The first whole row in view. */
  topRow: string;
  /** Runs straight after a key scrolls the list. */
  followScroll: () => void;
}) => {
  const [focused, setFocused] = useState<FocusedRow | null>(null);
  const [hasFocus, setHasFocus] = useState(false);
  const heldKey = focused && (hasFocus || focused.open === open) ? focused.key : undefined;
  const tabStop = shownKey(heldKey ?? (openPage ? `page-${openPage - 1}` : topRow), expanded);

  const label = () => {
    return labelOf(navRef.current?.querySelector(`[data-tree-row="${tabStop}"]`));
  };

  useLayoutEffect(() => {
    // Assistive technology can collapse a branch without moving focus out of it.
    if (hasFocus && document.activeElement === document.body) {
      label()?.focus({ preventScroll: true });
    }
  });

  const goToPage = (index: number) => {
    flushSync(() => {
      setFocused({ key: `page-${index}`, open });
      setHasFocus(true);
    });

    return navRef.current!.querySelector<HTMLElement>(`[data-tree-row="page-${index}"]`);
  };

  /** The label a key goes to, or undefined when focus stays where it is. */
  const target = (key: string, nav: HTMLElement, from: HTMLElement) => {
    const labels = labelsIn(nav);

    switch (key) {
      case 'ArrowDown':
      case 'ArrowUp':
        return labels[labels.indexOf(from) + (key === 'ArrowDown' ? 1 : -1)];
      case 'End':
        // The last page can be expanded.
        return labelsIn(goToPage(count - 1)!).at(-1);
      case 'Home':
        return labelOf(goToPage(0));
      case 'PageDown':
      case 'PageUp':
        return labelOneViewAway(nav, from, key === 'PageDown');
      default:
        return labelAcross(nav, from, key === 'ArrowRight');
    }
  };

  return {
    /** Safari doesn't focus a button on a click, so the keys and Tab would go on from another row. */
    holdPressedRow: (key: string) => {
      if (!hasFocus) {
        setFocused({ key, open });
      }
    },
    holdRow: (key: string, nowOpen: string) => {
      setFocused({ key, open: nowOpen });
    },
    /** Pages that have to be drawn, by index. */
    kept: [-NEAR_PAGES, 0, NEAR_PAGES].map((step) => {
      return Number(tabStop.slice('page-'.length).split('/')[0]) + step;
    }),
    listProps: {
      onBlur: (event: FocusEvent) => {
        // Switching to another window also sends `blur`, but the row has focus again when the reader comes back.
        if (document.activeElement !== event.target) {
          focusedRef.current = false;
          setHasFocus(false);
        }
      },
      onFocus: (event: FocusEvent) => {
        const key = rowOf(event.target)?.dataset.treeRow;

        if (key) {
          focusedRef.current = true;
          setHasFocus(true);
          setFocused({ key, open });
        }
      },
      onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
        const from = label();

        if (event.altKey || event.ctrlKey || event.metaKey || !KEYS.has(event.key) || !from) {
          return;
        }

        // A click beside the rows focuses the list itself. The keys then scroll it, unless they can go on from a row in view.
        if (event.target === event.currentTarget && !inView(event.currentTarget, from)) {
          return;
        }

        event.preventDefault();
        const to = target(event.key, event.currentTarget, from);

        if (to) {
          // Firefox shows no outline for focus from a script after a mouse click, unless it is asked to.
          to.focus({ focusVisible: true, preventScroll: true });
          // End can go to the row that has focus already, and then there is no `focus` event.
          setFocused({ key: rowOf(to)!.dataset.treeRow!, open });
        }

        // The browser's own scroll on focus can centre the row. A row that keeps focus can be out of view too.
        (to ?? from).scrollIntoView({ block: 'nearest', inline: 'nearest' });
        followScroll();
      },
    },
    tabStop,
  };
};
