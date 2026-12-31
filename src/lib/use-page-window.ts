import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';

import type { GroupRange, PageHeights } from './page-groups';

import { groupAt, groupOf, pagesInGroup } from './page-groups';

/** A row's height above 900px, until the first rows are measured. */
const ROW_HEIGHT = 30;

/**
 * Browsers cut an element off at about 17.9 million pixels in Firefox and 33.5 million in the others, and a small file can list a
 * million pages. Past this height, pages that aren't drawn are given less room than their rows take.
 */
const MAX_LIST_HEIGHT = 15_000_000;

/** Heights and positions this close are the same. Browsers round them differently. */
const TOLERANCE = 0.5;

/**
 * Drawing a group can change a height, and a height can change which groups to draw. That settles in two or three renders. If it
 * ever didn't, React would stop the whole explorer at 50, so the list stops here and can be a few pixels off instead.
 */
const MAX_PASSES = 10;

/** How long the list rests before Tab's way in moves to the first row in view. */
const REST_MS = 100;

/** The row at the top of the view, how far down the view it is, and how far the list was scrolled then. */
interface Place {
  offset: number;
  row: Element;
  scroll: number;
}

const pageIndex = (row: Element) => {
  return Number(row.getAttribute('aria-posinset')) - 1;
};

/** The first row that ends below `top`. Rows are in order, so this doesn't read the position of each. */
const firstRowBelow = (list: Element, top: number): Element | undefined => {
  const rows = list.children;
  let first = 0;
  let last = rows.length;

  while (first < last) {
    const middle = Math.floor((first + last) / 2);

    if (rows[middle].getBoundingClientRect().bottom > top) {
      last = middle;
    } else {
      first = middle + 1;
    }
  }

  return rows[first];
};

/** As `firstRowBelow`, but a row inside an expanded page when the page's own line is above `top`. */
const rowAtTop = (list: Element, top: number): Element | undefined => {
  const row = firstRowBelow(list, top);

  // "Show more" moves down when it is pressed, and the reader wants to see the rows that take its place.
  if (row?.matches('[data-tree-row$="/more"]')) {
    return row.previousElementSibling!;
  }

  const branches = row?.querySelector(':scope > ul');

  return (branches && row!.firstElementChild!.getBoundingClientRect().bottom <= top && rowAtTop(branches, top)) || row;
};

const averageRow = (list: Element) => {
  const rows = Array.from(list.children).filter((row) => {
    return !row.querySelector('ul');
  });
  const total = rows.reduce((sum, row) => {
    return sum + row.getBoundingClientRect().height;
  }, 0);

  return rows.length && total ? total / rows.length : ROW_HEIGHT;
};

/** `heights` with the groups on the page as they measure now, or `heights` itself when nothing changed. */
const measureGroups = (list: Element, count: number, heights: PageHeights): PageHeights => {
  const groups = new Map(heights.groups);
  const rows = list.children;
  let changed = false;

  for (let start = 0; start < rows.length;) {
    const group = groupOf(pageIndex(rows[start]));
    const size = pagesInGroup(count, group);
    const height = rows[start + size - 1].getBoundingClientRect().bottom - rows[start].getBoundingClientRect().top;
    const usual = size * heights.row;

    if (Math.abs(height - (groups.get(group) ?? usual)) >= TOLERANCE) {
      changed = true;

      if (Math.abs(height - usual) < TOLERANCE) {
        groups.delete(group);
      } else {
        groups.set(group, height);
      }
    }

    start += size;
  }

  return changed ? { ...heights, groups } : heights;
};

/** What is drawn, and the heights that decide where it goes. */
interface PageWindow {
  heights: PageHeights;
  view: GroupRange;
}

type Scrolled = Pick<Element, 'clientHeight' | 'scrollTop'>;

/** The groups within `views` view heights of the reader. */
const groupsWithin = (count: number, heights: PageHeights, { clientHeight, scrollTop }: Scrolled, views: number): GroupRange => {
  return {
    first: groupAt(count, heights, scrollTop - views * clientHeight),
    last: groupAt(count, heights, scrollTop + (views + 1) * clientHeight),
  };
};

/**
 * Draws a view's height above and below the view too, so that Tab, screen readers and small scrolls find rows there. A group
 * goes only when it is two views away. If its height is off by a little, the correction then can't bring it straight back.
 */
const viewAt = (count: number, { heights, view }: PageWindow, nav: Scrolled): GroupRange => {
  const near = groupsWithin(count, heights, nav, 1);
  const far = groupsWithin(count, heights, nav, 2);
  const first = Math.min(near.first, Math.max(view.first, far.first));
  const last = Math.max(near.last, Math.min(view.last, far.last));

  return first === view.first && last === view.last ? view : { first, last };
};

/**
 * Which groups of a long page list are in or near the view. Rows differ in height, so the space kept for a group that isn't
 * drawn can be wrong until it is. The row at the top of the view stays where it is when that is put right, and when the pane
 * changes width. The browser's own scroll anchoring would correct it a second time, so the scroll area turns that off.
 */
export const usePageWindow = (count: number) => {
  const navRef = useRef<HTMLElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const [drawn, setDrawn] = useState<PageWindow>({ heights: { groups: new Map(), row: ROW_HEIGHT }, view: { first: 0, last: 0 } });
  const [topRow, setTopRow] = useState('page-0');
  const place = useRef<Place | null>(null);
  const width = useRef(0);
  const passes = useRef(0);
  const rest = useRef<ReturnType<typeof setTimeout>>(undefined);

  /** How far down the list the view is. `scrollTop` can be rounded, and rows aren't. */
  const listScroll = () => {
    return navRef.current!.getBoundingClientRect().top - listRef.current!.getBoundingClientRect().top;
  };

  const rememberPlace = () => {
    const { bottom, top } = navRef.current!.getBoundingClientRect();
    const row = rowAtTop(listRef.current!, top);
    const rowTop = row?.getBoundingClientRect().top ?? bottom;

    // After a long scroll, the rows in view aren't drawn yet.
    place.current = row && rowTop < bottom ? { offset: rowTop - top, row, scroll: listScroll() } : null;
  };

  const restorePlace = () => {
    const nav = navRef.current!;
    const held = place.current;

    if (!held?.row.isConnected) {
      rememberPlace();

      return;
    }

    // The reader can have scrolled on without an event yet, but the browser also scrolls up when the list gets too short.
    const scrolled = listScroll() - held.scroll;
    const kept = scrolled < 0 && nav.scrollTop >= nav.scrollHeight - nav.clientHeight - 1 ? 0 : scrolled;
    const moved = held.row.getBoundingClientRect().top - nav.getBoundingClientRect().top - held.offset + kept;

    if (Math.abs(moved) >= TOLERANCE) {
      nav.scrollTop += moved;
    }

    held.scroll = listScroll() - kept;
  };

  /** The next thing to draw, or `drawn` itself once everything on the page is where it belongs. */
  const nextWindow = (nav: Element, list: Element): PageWindow => {
    let { heights } = drawn;

    // Labels wrap at other places in another width, and rows are taller at 900px and below.
    if (nav.clientWidth !== width.current) {
      width.current = nav.clientWidth;
      const row = Math.min(averageRow(list), MAX_LIST_HEIGHT / count);

      // The first rows usually measure what was expected, and then there is nothing to draw again.
      if (heights.groups.size || Math.abs(row - heights.row) >= TOLERANCE) {
        heights = { groups: new Map(), row };
      }
    }

    heights = measureGroups(list, count, heights);

    // The scroll position is right only once these heights are drawn. Choosing groups by it now could drop the row to keep in place.
    if (heights !== drawn.heights) {
      return { ...drawn, heights };
    }

    const view = viewAt(count, drawn, nav);

    return view === drawn.view ? drawn : { ...drawn, view };
  };

  const settle = useEffectEvent(() => {
    const nav = navRef.current;
    const list = listRef.current;

    // On a phone, the list isn't on the screen while another pane is.
    if (!nav?.clientWidth || !list) {
      return;
    }

    restorePlace();
    const next = nextWindow(nav, list);

    if (next !== drawn && passes.current < MAX_PASSES) {
      passes.current++;
      setDrawn(next);
    } else {
      passes.current = 0;
    }
  });

  useLayoutEffect(() => {
    settle();
  });

  useEffect(() => {
    const observer = new ResizeObserver(() => {
      // In the same frame, or the list would show in the wrong place first.
      flushSync(settle);
    });

    observer.observe(navRef.current!);

    return () => {
      observer.disconnect();
      clearTimeout(rest.current);
    };
  }, []);

  /** Call it straight after a scroll from a script. The scroll event comes after the next render, which would undo the scroll. */
  const followScroll = () => {
    const nav = navRef.current;

    if (!nav || !listRef.current) {
      return;
    }

    rememberPlace();
    const { clientHeight, scrollTop } = nav;

    setDrawn((current) => {
      const view = viewAt(count, current, { clientHeight, scrollTop });

      return view === current.view ? current : { ...current, view };
    });

    clearTimeout(rest.current);

    rest.current = setTimeout(() => {
      const top = navRef.current!.getBoundingClientRect().top;
      const row = firstRowBelow(listRef.current!, top);

      if (row) {
        // The page can be cut off with its branches filling the view. A "Show more" row goes away once it is used.
        const rows = [row, ...row.querySelectorAll('[data-tree-row]:not([data-tree-row$="/more"])'), row.nextElementSibling ?? row];
        const whole = rows.find((item) => {
          return item.firstElementChild!.getBoundingClientRect().top >= top - TOLERANCE;
        });

        setTopRow((whole ?? row).getAttribute('data-tree-row')!);
      }
    }, REST_MS);
  };

  const onScroll = () => {
    // The pane has changed width since the scroll, so another row may be at the top now. The resize is about to put it right.
    if (navRef.current!.clientWidth === width.current) {
      followScroll();
    }
  };

  return { ...drawn, followScroll, listRef, navRef, onScroll, topRow };
};
