import { describe, expect, it } from 'vitest';

import type { PdfDocumentInfo, PdfObjectRecord, PdfValue } from '../src/lib/pdf/types';

import { property, resourceScopes } from '../src/lib/pdf/navigation';
import { compareObjects, imagePlan, imageRgba, resourcePageAccess, samePdfValue } from '../src/lib/pdf/resource-tools';
const name = (value: string): PdfValue => {
  return {
    text: `/${value}`,
    type: 'name',
    value,
  };
};

const number = (value: number): PdfValue => {
  return {
    text: String(value),
    type: 'number',
    value,
  };
};

const ref = (id: string): PdfValue => {
  return {
    ref: id,
    text: `${id} R`,
    type: 'reference',
  };
};

const dictionary = (entries: Record<string, PdfValue>): PdfValue => {
  return {
    entries: Object.entries(entries).map(([key, value]) => {
      return { key, value };
    }),
    text: '<< >>',
    type: 'dictionary',
  };
};

const object = (id: string, entries: Record<string, PdfValue>): PdfObjectRecord => {
  return {
    generation: 0,
    id,
    kind: 'Dictionary',
    label: id,
    objectNumber: 1,
    provenance: { reason: 'test', type: 'unknown' },
    referencedBy: [],
    references: [],
    source: '',
    value: dictionary(entries),
    warnings: [],
  };
};

const image = (changes: Record<string, PdfValue> = {}) => {
  return object('4 0', {
    BitsPerComponent: number(8),
    ColorSpace: name('DeviceRGB'),
    Height: number(1),
    Subtype: name('Image'),
    Width: number(2),
    ...changes,
  });
};

describe('object comparison', () => {
  it('compares semantic dictionary values regardless of key order while preserving types', () => {
    expect(samePdfValue(dictionary({ A: number(1), B: name('Hi') }), dictionary({ A: number(1), B: name('Hi') }))).toBe(true);
    expect(samePdfValue(name('Hi'), { text: '(Hi)', type: 'string', value: 'Hi' })).toBe(false);
    expect(
      compareObjects(object('1 0', { A: number(1), Gone: name('old') }), object('2 0', { A: number(2), New: name('new') })).map(
        ({ key, status }) => {
          return [key, status];
        }
      )
    ).toEqual([
      ['A', 'changed'],
      ['Gone', 'removed'],
      ['New', 'added'],
    ]);
  });

  it('compares arrays cut short at different lengths as changed', () => {
    const items = [number(1)];

    expect(samePdfValue({ items, omitted: 2, text: '', type: 'array' }, { items, omitted: 3, text: '', type: 'array' })).toBe(false);
    expect(samePdfValue({ items, omitted: 2, text: '', type: 'array' }, { items, omitted: 2, text: '', type: 'array' })).toBe(true);
  });

  it('retains duplicate key occurrences', () => {
    const left = object('1 0', { A: number(1) }),
      right = object('2 0', { A: number(1) });

    if (left.value.type === 'dictionary') {
      left.value.entries.push({ key: 'A', value: number(2) });
    }

    expect(
      compareObjects(left, right).map((row) => {
        return row.status;
      })
    ).toEqual(['same', 'removed']);
  });
});

describe('bounded image previews', () => {
  it('produces accurate RGB and gray samples', () => {
    expect([...imageRgba(imagePlan(image()), new Uint8Array([255, 0, 1, 2, 3, 4]))]).toEqual([255, 0, 1, 255, 2, 3, 4, 255]);
    expect([...imageRgba(imagePlan(image({ ColorSpace: name('DeviceGray') })), new Uint8Array([10, 20]))]).toEqual([
      10, 10, 10, 255, 20, 20, 20, 255,
    ]);
  });

  it('rejects masks, alternate decode, unsupported colors, oversized images and incomplete data before rendering', () => {
    for (const changes of [
      { Mask: ref('5 0') },
      { Decode: dictionary({}) },
      {
        ImageMask: { text: 'false', type: 'boolean', value: false } as PdfValue,
      },
      { ColorSpace: name('DeviceCMYK') },
      { Width: number(20_000) },
      { Height: number(3000), Width: number(3000) },
    ]) {
      expect(() => {
        return imagePlan(image(changes));
      }).toThrow();
    }

    expect(() => {
      return imageRgba(imagePlan(image()), new Uint8Array(2));
    }).toThrow(/length/);
  });
});

describe('resource page context', () => {
  it('follows inherited resources and nested forms without following Parent cycles', () => {
    const page = object('1 0', { Parent: ref('2 0') });
    const parent = object('2 0', { Resources: ref('3 0') });
    const resources = object('3 0', {
      XObject: dictionary({ Fm1: ref('4 0') }),
    });
    const form = object('4 0', {
      Parent: ref('1 0'),
      Resources: dictionary({
        XObject: dictionary({ Im1: ref('5 0'), Loop: ref('4 0') }),
      }),
      Subtype: name('Form'),
    });
    const img = image();

    img.id = '5 0';
    const objects = [page, parent, resources, form, img];
    const result = resourcePageAccess(
      { objects, pages: ['1 0'] } as PdfDocumentInfo,
      new Map(
        objects.map((record) => {
          return [record.id, record];
        })
      )
    );

    expect(result.pages.get('4 0')).toEqual([1]);
    expect(result.pages.get('5 0')).toEqual([1]);
    expect(result.incomplete).toBe(false);
  });

  it('says page context is incomplete when an array it follows was cut short', () => {
    const page = object('1 0', { Resources: { items: [], omitted: 3, text: '', type: 'array' } });
    const result = resourcePageAccess({ objects: [page], pages: ['1 0'] } as PdfDocumentInfo, new Map([['1 0', page]]));

    expect(result.incomplete).toBe(true);
  });

  it('reads a /Parent chain that thousands of pages share once, and lists every page', () => {
    const { document, objects } = chainedPages(2000, 2000);
    const result = resourcePageAccess(document, objects);

    expect(result.pages.get('font')).toHaveLength(2000);
    expect(result.incomplete).toBe(false);
  });

  it('counts the /Parent walk against the step budget', () => {
    const { document, objects } = chainedPages(1, 100_001);
    const result = resourcePageAccess(document, objects);

    expect(result.pages.has('font')).toBe(false);
    expect(result.incomplete).toBe(true);
  });

  it('stays complete when the budget runs out exactly as a walk finds no resources', () => {
    const { document, objects } = chainedPages(1, 99_999);

    objects.delete('root');

    expect(resourcePageAccess(document, objects).incomplete).toBe(false);
  });
});

/** `pages` pages whose `/Parent` leads up `depth` nodes to a root that lists font `font` in its `/Resources`. */
const chainedPages = (pages: number, depth: number) => {
  const font = object('font', { Type: name('Font') });
  const root = object('root', { Resources: dictionary({ Font: dictionary({ F1: ref('font') }) }) });
  const chain = Array.from({ length: depth }, (_, index) => {
    return object(`node ${index}`, { Parent: ref(index ? `node ${index - 1}` : 'root') });
  });
  const pageRecords = Array.from({ length: pages }, (_, index) => {
    return object(`page ${index}`, { Parent: ref(`node ${depth - 1}`) });
  });
  const records = [font, root, ...chain, ...pageRecords];

  return {
    document: {
      objects: records,
      pages: pageRecords.map((page) => {
        return page.id;
      }),
    } as PdfDocumentInfo,
    objects: new Map(
      records.map((record) => {
        return [record.id, record];
      })
    ),
  };
};

describe('inherited page resources', () => {
  it('names the node a page inherits from, and none for resources the page owns', () => {
    const { objects } = chainedPages(1, 2);
    const own = object('own', { Parent: ref('node 1'), Resources: dictionary({}) });
    const scopeOf = resourceScopes(objects);

    expect(scopeOf(objects.get('page 0')!)?.inheritedFrom).toBe('root');
    expect(scopeOf(objects.get('node 1')!)?.inheritedFrom).toBe('root');
    expect(scopeOf(objects.get('root')!)).toEqual({ value: property(objects.get('root')!.value, 'Resources') });
    expect(scopeOf(own)).toEqual({ value: dictionary({}) });
  });

  it('reads each page-tree node once however many pages share it', () => {
    const { document, objects } = chainedPages(50, 20);
    let steps = 0;
    const scopeOf = resourceScopes(objects, () => {
      steps++;

      return true;
    });

    for (const id of document.pages) {
      expect(scopeOf(objects.get(id)!)?.inheritedFrom).toBe('root');
    }

    expect(steps).toBe(50 + 20 + 1);
  });

  it('finds no resources when /Parent loops, is missing or is not a reference', () => {
    const a = object('a', { Parent: ref('b') });
    const b = object('b', { Parent: ref('a') });
    const lost = object('lost', { Parent: ref('missing') });
    const direct = object('direct', { Parent: dictionary({ Resources: dictionary({}) }) });
    const scopeOf = resourceScopes(
      new Map(
        [a, b, lost, direct].map((record) => {
          return [record.id, record];
        })
      )
    );

    expect(scopeOf(a)).toBeUndefined();
    expect(scopeOf(b)).toBeUndefined();
    expect(scopeOf(lost)).toBeUndefined();
    expect(scopeOf(direct)).toBeUndefined();
  });

  it('does not remember a walk cut short by the step budget', () => {
    const { objects } = chainedPages(1, 5);
    let allowed = 3;
    const scopeOf = resourceScopes(objects, () => {
      return allowed-- > 0;
    });

    expect(scopeOf(objects.get('page 0')!)).toBeUndefined();
    allowed = Infinity;
    expect(scopeOf(objects.get('page 0')!)?.inheritedFrom).toBe('root');
  });
});
