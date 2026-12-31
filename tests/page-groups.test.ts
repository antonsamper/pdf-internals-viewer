import { describe, expect, it } from 'vitest';

import { drawnGroups, groupAt, groupsHeight, pagesInGroup } from '../src/lib/page-groups';

const heights = (groups: [number, number][] = [], row = 30) => {
  return { groups: new Map(groups), row };
};

describe('groups of the page list', () => {
  it.each([
    [0, [0]],
    [1, [1, 0]],
    [49, [49, 0]],
    [50, [50, 0]],
    [51, [50, 1, 0]],
  ])('splits %i pages', (count, sizes) => {
    expect(
      sizes.map((_, group) => {
        return pagesInGroup(count, group);
      })
    ).toEqual(sizes);
  });

  it('adds up the usual rows and the groups that measured something else', () => {
    expect(groupsHeight(120, heights(), 0, Infinity)).toBe(3600);
    expect(groupsHeight(120, heights([[1, 1800]]), 0, Infinity)).toBe(3900);
    expect(groupsHeight(120, heights([[1, 1800]]), 0, 1)).toBe(1500);
    expect(groupsHeight(120, heights([[2, 700]]), 2, 3)).toBe(700);
    // Nothing comes after the last group.
    expect(groupsHeight(120, heights(), 3, Infinity)).toBe(0);
  });

  it('finds the group at a position, whatever the groups above it measure', () => {
    const expanded = heights([[0, 9000]]);

    expect(groupAt(5000, heights(), 0)).toBe(0);
    expect(groupAt(5000, heights(), 1499)).toBe(0);
    expect(groupAt(5000, heights(), 1500)).toBe(1);
    expect(groupAt(5000, expanded, 8999)).toBe(0);
    expect(groupAt(5000, expanded, 9000)).toBe(1);
    // A browser can scroll past either end for a moment.
    expect(groupAt(5000, heights(), -200)).toBe(0);
    expect(groupAt(5000, heights(), 1e9)).toBe(99);
    expect(groupAt(0, heights(), 500)).toBe(0);
  });

  it('draws the groups in view, the kept pages and the first group, once each and in order', () => {
    expect(drawnGroups(5000, { first: 40, last: 41 }, [4999, 2010, 60])).toEqual([0, 1, 40, 41, 99]);
    expect(drawnGroups(51, { first: 0, last: 0 }, [-25, 0, 75])).toEqual([0]);
    expect(drawnGroups(0, { first: 0, last: 0 }, [0])).toEqual([]);
  });
});
