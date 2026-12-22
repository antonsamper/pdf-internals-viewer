import { describe, expect, it } from 'vitest';

import { extendExplorationTrail, pageNumberOf, referencePathOwners, trailPage } from '../src/lib/pdf/exploration-trail';
import { countedList } from './counted-list';

describe('exploration trail', () => {
  it('preserves the exact key and index route across direct dictionaries', () => {
    const source = { id: '3 0', label: 'Page 1' };

    expect(extendExplorationTrail([], source, { id: '8 0', label: '8 0 obj' }, ['/Resources', '/Font', '/F1'])).toEqual([
      source,
      { id: '3 0', label: '/Resources' },
      { id: '3 0', label: '/Font' },
      { id: '3 0', label: '/F1' },
      { id: '8 0', label: '8 0 obj' },
    ]);
  });

  it('keeps repeated graph visits rather than claiming a unique parent', () => {
    const trail = [
      { id: '3 0', label: 'Page 1' },
      { id: '8 0', label: '8 0 obj' },
    ];
    const extended = extendExplorationTrail(trail, trail[1], trail[0], ['/Parent']);

    expect(
      extended.map((step) => {
        return step.id;
      })
    ).toEqual(['3 0', '8 0', '8 0', '3 0']);
    expect(trail).toHaveLength(2);
  });

  it('can branch from an earlier breadcrumb without carrying abandoned descendants', () => {
    const trail = [
      { id: '3 0', label: 'Page 1' },
      { id: '8 0', label: '8 0 obj' },
      { id: '9 0', label: '9 0 obj' },
    ];
    const extended = extendExplorationTrail(trail.slice(0, 1), trail[0], { id: '12 0', label: '12 0 obj' }, ['/Contents', '[0]']);

    expect(
      extended.map((step) => {
        return step.label;
      })
    ).toEqual(['Page 1', '/Contents', '[0]', '12 0 obj']);
  });
});

it('resolves key ownership through inline-expanded indirect dictionaries', () => {
  const map = new Map([
    [
      '4 0',
      {
        value: {
          entries: [
            {
              key: 'Font',
              value: {
                entries: [
                  {
                    key: 'F1',
                    value: { ref: '8 0', text: '8 0 R', type: 'reference' },
                  },
                ],
                text: '',
                type: 'dictionary',
              },
            },
          ],
          text: '',
          type: 'dictionary',
        },
      },
    ],
  ]);
  const root = {
    entries: [
      {
        key: 'Resources',
        value: { ref: '4 0', text: '4 0 R', type: 'reference' },
      },
    ],
    text: '',
    type: 'dictionary',
  };

  expect(
    referencePathOwners(
      root as Parameters<typeof referencePathOwners>[0],
      ['/Resources', '/Font', '/F1'],
      map as Parameters<typeof referencePathOwners>[2],
      '3 0'
    )
  ).toEqual(['3 0', '4 0', '4 0']);
});

type Value = Parameters<typeof referencePathOwners>[0];
type Objects = Parameters<typeof referencePathOwners>[2];

const ref = (id: string): Value => {
  return { ref: id, text: `${id} R`, type: 'reference' };
};

const dict = (entries: Record<string, Value>, type: 'dictionary' | 'stream' = 'dictionary'): Value => {
  return {
    entries: Object.entries(entries).map(([key, value]) => {
      return { key, value };
    }),
    text: '',
    type,
  };
};

const array = (...items: Value[]): Value => {
  return { items, text: '', type: 'array' };
};

const number = (value: number): Value => {
  return { text: String(value), type: 'number', value };
};

const objects = (entries: Record<string, Value>): Objects => {
  return new Map(
    Object.entries(entries).map(([id, value]) => {
      return [id, { value }];
    })
  ) as Objects;
};

describe('exploration trail steps', () => {
  it('goes straight from the source to the target when no keys were followed', () => {
    const source = { id: '3 0', label: 'Page 1' };
    const target = { id: '8 0', label: '8 0 obj' };

    expect(extendExplorationTrail([], source, target)).toEqual([source, target]);
  });

  it('labels each key with the object that holds it, falling back to the source', () => {
    const source = { id: '3 0', label: 'Page 1' };
    const target = { id: '8 0', label: '8 0 obj' };

    expect(extendExplorationTrail([], source, target, ['/Resources', '/Font', '/F1'], [null, '4 0', '4 0'])).toEqual([
      source,
      { id: '3 0', label: '/Resources' },
      { id: '4 0', label: '/Font' },
      { id: '4 0', label: '/F1' },
      target,
    ]);
  });
});

describe('reference path owners', () => {
  it('matches keys among several entries, with or without a leading slash', () => {
    const page = dict({
      '/MediaBox': array(number(0), number(0), number(612), number(792)),
      Resources: dict({ ExtGState: ref('5 0'), Font: ref('4 0') }),
    });
    const map = objects({ '4 0': dict({ '/F0': ref('7 0'), '/F1': ref('8 0') }) });

    expect(referencePathOwners(page, ['/Resources', '/Font', '/F1', '/FontDescriptor'], map, '3 0')).toEqual(['3 0', '3 0', '4 0', '8 0']);
  });

  it('matches a key whose name contains a slash', () => {
    const fonts = dict({ 'A/B': ref('8 0'), AB: ref('9 0') });

    expect(referencePathOwners(fonts, ['/A/B', '/FontDescriptor'], objects({}), '4 0')).toEqual(['4 0', '8 0']);
  });

  it('reads keys inside stream dictionaries', () => {
    const form = dict({ Length: number(10), Resources: ref('11 0') }, 'stream');
    const map = objects({ '11 0': dict({ Font: dict({ F1: ref('12 0') }) }) });

    expect(referencePathOwners(form, ['/Resources', '/Font', '/F1'], map, '10 0')).toEqual(['10 0', '11 0', '11 0']);
  });

  it('follows the indexed item of an indirect array', () => {
    const page = dict({ Annots: ref('15 0') });
    const map = objects({
      '15 0': array(ref('20 0'), ref('21 0')),
      '20 0': dict({ A: dict({ URI: number(1) }) }),
      '21 0': dict({ A: ref('22 0') }),
      '22 0': dict({ URI: number(2) }),
    });

    expect(referencePathOwners(page, ['/Annots', '[1]', '/A', '/URI'], map, '3 0')).toEqual(['3 0', '15 0', '21 0', '22 0']);
  });

  it('keeps the last known owner once the route leaves the parsed values', () => {
    const page = dict({ Count: number(1) });

    expect(referencePathOwners(page, ['/Missing', '/Next'], objects({}), '3 0')).toEqual(['3 0', '3 0']);
    expect(referencePathOwners(page, ['/Count', '/Next', '[0]'], objects({}), '3 0')).toEqual(['3 0', '3 0', '3 0']);
  });

  it('credits keys behind an unloaded reference to that reference', () => {
    const page = dict({ Kids: array(ref('4 0')) });

    expect(referencePathOwners(page, ['/Kids', '[0]', '/Type'], objects({}), '3 0')).toEqual(['3 0', '3 0', '4 0']);
  });

  it('stops at a reference loop instead of hanging', () => {
    const root = dict({ A: ref('5 0') });
    const map = objects({ '5 0': ref('6 0'), '6 0': ref('5 0') });

    expect(referencePathOwners(root, ['/A', '/B', '/C'], map, '3 0')).toEqual(['3 0', '6 0', '6 0']);
  });
});

describe('page numbers on a trail', () => {
  const pages = ['4 0', '3 0', '3 0', '5 0'];
  const third = { id: '3 0', label: 'Page 3', page: 3 };

  it('takes the number a page was opened under, also from a step inside the page', () => {
    expect(pageNumberOf('3 0', pages, [third])).toBe(3);
    expect(
      pageNumberOf('3 0', pages, [{ ...third, page: 2 }, { id: '8 0', label: '8 0 obj' }, third, { id: '3 0', label: '/Annots' }])
    ).toBe(3);
  });

  it('takes the first number of a page the trail gives no usable number for', () => {
    expect(pageNumberOf('3 0', pages)).toBe(2);
    expect(pageNumberOf('3 0', pages, [{ id: '4 0', label: 'Page 1', page: 1 }])).toBe(2);
    // A bookmark saved before the page list changed.
    expect(pageNumberOf('3 0', pages, [{ ...third, page: 4 }])).toBe(2);
  });

  it('gives no number to other objects', () => {
    expect(pageNumberOf('8 0', pages, [third])).toBeUndefined();
    expect(pageNumberOf(null, pages, [{ id: null, label: 'Document' }])).toBeUndefined();
  });

  it('finds the nearest page the trail came through', () => {
    const font = { id: '8 0', label: '8 0 obj' };

    expect(trailPage(pages, [{ id: '4 0', label: 'Page 1', page: 1 }, third, font])).toEqual({ id: '3 0', number: 3 });
    expect(trailPage(pages, [{ id: null, label: 'Trailer' }, font])).toBeUndefined();
    expect(trailPage(pages)).toBeUndefined();
  });

  it('reads the page list once, however many steps of a long trail are not pages', () => {
    const counted = countedList(
      Array.from({ length: 1000 }, (_, index) => {
        return `${index + 10} 0`;
      })
    );
    const trail = Array.from({ length: 500 }, () => {
      return { id: '2 0', label: '2 0 obj' };
    });

    expect(trailPage(counted.list, trail)).toBeUndefined();
    expect(trailPage(counted.list, trail)).toBeUndefined();
    expect(pageNumberOf('1009 0', counted.list, trail)).toBe(1000);
    expect(counted.reads()).toBeLessThan(1000 * 2);
  });
});
