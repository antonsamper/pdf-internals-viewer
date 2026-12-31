/** The page list draws whole groups of this many pages, so a scroll changes what is drawn only now and then. */
export const PAGE_GROUP = 50;

/** What a group is taken to measure while it isn't drawn. */
export interface PageHeights {
  /** The height of an ordinary row, in pixels. */
  row: number;
  /** Groups that measured something else when they were last drawn, because a page is expanded or a label wraps. */
  groups: ReadonlyMap<number, number>;
}

export interface GroupRange {
  first: number;
  last: number;
}

export const groupOf = (index: number) => {
  return Math.floor(index / PAGE_GROUP);
};

export const pagesInGroup = (count: number, group: number) => {
  return Math.max(0, Math.min(PAGE_GROUP, count - group * PAGE_GROUP));
};

/** The height of the groups from `from` up to, but not including, `to`. */
export const groupsHeight = (count: number, { groups, row }: PageHeights, from: number, to: number) => {
  let height = Math.max(0, Math.min(count, to * PAGE_GROUP) - from * PAGE_GROUP) * row;

  for (const [group, measured] of groups) {
    if (group >= from && group < to) {
      height += measured - pagesInGroup(count, group) * row;
    }
  }

  return height;
};

/** The group at a distance from the top of the list, or the nearest one. */
export const groupAt = (count: number, heights: PageHeights, top: number) => {
  let first = 0;
  let last = Math.max(0, groupOf(count - 1));

  while (first < last) {
    const middle = Math.ceil((first + last) / 2);

    if (groupsHeight(count, heights, 0, middle) <= top) {
      first = middle;
    } else {
      last = middle - 1;
    }
  }

  return first;
};

/**
 * The groups to draw, in order: those in `view`, those of the `kept` pages, and the first, which the browser's Find in page
 * should always reach.
 */
export const drawnGroups = (count: number, view: GroupRange, kept: number[]) => {
  const groups = new Set([0]);

  for (let group = view.first; group <= view.last; group++) {
    groups.add(group);
  }

  for (const index of kept) {
    if (index >= 0 && index < count) {
      groups.add(groupOf(index));
    }
  }

  return [...groups]
    .filter((group) => {
      return pagesInGroup(count, group) > 0;
    })
    .toSorted((a, b) => {
      return a - b;
    });
};
