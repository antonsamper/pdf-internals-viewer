import { describe, expect, it } from 'vitest';

import type { PdfObjectRecord } from '../src/lib/pdf/types';

import { countObjectTypes, objectsOfType, typeLabel } from '../src/lib/object-types';

const objects = (...kinds: string[]) => {
  return kinds.map((kind, index) => {
    return { id: `${index + 1} 0`, kind } as PdfObjectRecord;
  });
};

describe('object types', () => {
  it('counts each type, the most common first and then by name', () => {
    expect(countObjectTypes(objects('Page', 'Font', 'Page', 'Catalog'))).toEqual([
      ['Page', 2],
      ['Catalog', 1],
      ['Font', 1],
    ]);
  });

  it('lists the objects of one type, or all of them', () => {
    const all = objects('Page', 'Font', 'Page');

    expect(objectsOfType(all, null)).toBe(all);
    expect(
      objectsOfType(all, 'Page').map(({ id }) => {
        return id;
      })
    ).toEqual(['1 0', '3 0']);
  });

  it('shows hidden characters and an empty name', () => {
    expect(typeLabel('A\u202EB')).toBe('A⟨U+202E⟩B');
    expect(typeLabel('')).toBe('Empty name');
  });

  it('counts long types that are shown the same as one, and lists what it counted', () => {
    const start = 'x'.repeat(300);
    const all = objects(`${start}a`, `${start}b`, 'x'.repeat(200));
    const counts = countObjectTypes(all);

    expect(
      counts.map(([, count]) => {
        return count;
      })
    ).toEqual([2, 1]);
    expect(objectsOfType(all, counts[0]![0])).toHaveLength(2);
    expect(typeLabel(counts[0]![0])).toBe(`${'x'.repeat(200)}…`);
  });
});
