import { describe, expect, it } from 'vitest';

import type { PdfDocumentInfo, PdfObjectRecord, PdfValue } from '../src/lib/pdf/types';

import { property, resourceScopes } from '../src/lib/pdf/navigation';
import { compareObjects, imagePlan, resourcePageAccess, samePdfValue } from '../src/lib/pdf/resource-tools';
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

const list = (...items: PdfValue[]): PdfValue => {
  return { items, text: '[ ]', type: 'array' };
};

const profiled = (channels: number) => {
  return { objects: new Map([['9 0', object('9 0', { N: number(channels) })]]), space: list(name('ICCBased'), ref('9 0')) };
};

const none = new Map<string, PdfObjectRecord>();
const shape: Record<string, PdfValue> = { ImageMask: { text: 'true', type: 'boolean', value: true } };

describe('bounded image previews', () => {
  it.each([1, 3])('converts an image with a colour profile of %i channels, and says its colours may differ', (channels) => {
    const { objects, space } = profiled(channels);

    expect(imagePlan(image({ ColorSpace: space }), objects)).toMatchObject({
      height: 1,
      image: { channels, profile: '9 0' },
      note: 'Colours may differ from the page.',
      width: 2,
    });
  });

  it('follows references to the size, colours and mask of an image', () => {
    const { objects, space } = profiled(3);

    objects.set('5 0', { ...object('5 0', {}), value: number(7) });
    objects.set('6 0', { ...object('6 0', {}), value: space });
    objects.set('8 0', { ...object('8 0', {}), value: { text: 'null', type: 'null' } as PdfValue });
    expect(imagePlan(image({ ColorSpace: ref('6 0'), SMask: ref('8 0'), Width: ref('5 0') }), objects)).toMatchObject({
      image: { channels: 3 },
      width: 7,
    });
  });

  it.each<[string, PdfValue, string]>([
    ['a string', { bytes: '€\u0081ÿ', text: '<8081ff>', type: 'string', value: 'changed' }, '9 9'],
    ['a stream', ref('7 0'), '7 0'],
  ])('finds a palette in %s', (_, table, id) => {
    const space = list(name('Indexed'), name('DeviceRGB'), number(0), table);
    const plan = imagePlan(image({ BitsPerComponent: number(1), ColorSpace: space }), none).image!;

    expect(plan).toMatchObject({ bits: 1, channels: 3, palette: { last: 0 } });
    expect(plan.palette).toMatchObject(id === '7 0' ? { id } : { bytes: new Uint8Array([0x80, 0x81, 0xff]) });
  });

  const maskObject = (changes: Record<string, PdfValue> = {}, filters: string[] = []) => {
    const record = image({ ColorSpace: name('DeviceGray'), ...changes });

    return new Map([['7 0', { ...record, id: '7 0', stream: { filters, length: 1 } }]]);
  };

  it('makes the result as large as the larger of the image and its mask, side by side', () => {
    const objects = maskObject({ Height: number(273), Width: number(1) });

    expect(imagePlan(image({ SMask: ref('7 0') }), objects)).toMatchObject({ height: 273, mask: { id: '7 0', width: 1 }, width: 2 });
  });

  it('counts a mask towards the size limits before anything is read', () => {
    for (const [size, changes] of [
      [{ Height: number(1), Width: number(4097) }, {}],
      [{ Height: number(4000), Width: number(1) }, { Width: number(4000) }],
    ] as const) {
      expect(() => {
        return imagePlan(image({ ...changes, SMask: ref('7 0') }), maskObject(size));
      }).toThrow(/too large/);
    }

    // A JPEG can still be shown without its transparency.
    expect(imagePlan(image({ SMask: ref('7 0') }), maskObject({ Width: number(4097) }), true)).toMatchObject({
      note: 'Transparency is left out.',
      width: 2,
    });
  });

  it.each<[string, Record<string, PdfValue>, string[]]>([
    ['was mixed with a background', { Matte: list(number(0), number(0), number(0)) }, []],
    ['is stored as a JPEG', {}, ['DCTDecode']],
    ['is in colour', { ColorSpace: name('DeviceRGB') }, []],
    ['is not an image', { Subtype: name('Form') }, []],
  ])('refuses a mask that %s, and leaves it out of a JPEG', (_, changes, filters) => {
    const objects = maskObject(changes, filters);

    expect(() => {
      return imagePlan(image({ SMask: ref('7 0') }), objects);
    }).toThrow(/transparent in a way this app can't convert/);
    expect(imagePlan(image({ SMask: ref('7 0') }), objects, true)).toMatchObject({ note: 'Transparency is left out.' });
  });

  it('leaves out of a JPEG the colours that stand for transparent, because its colours are not exact', () => {
    const plan = imagePlan(image({ Mask: list(...[0, 0, 0, 0, 0, 0].map(number)) }), none, true);

    expect(plan.key).toBeUndefined();
    expect(plan.note).toBe('Transparency is left out.');
  });

  it('plans an image that is only a shape', () => {
    const plan = imagePlan(object('4 0', { ...shape, Height: number(3), Width: number(5) }), none);

    expect(plan).toMatchObject({ height: 3, mask: { bits: 1, swapped: true }, width: 5 });
    expect(plan.image).toBeUndefined();
    expect(plan.note).toContain('no colour of its own');
  });

  it('refuses a shape with a mask of its own', () => {
    expect(() => {
      return imagePlan(object('4 0', { ...shape, Height: number(3), SMask: ref('7 0'), Width: number(5) }), maskObject());
    }).toThrow(/transparent in a way this app can't convert/);
  });

  it('reads no colours from a palette so long that the parser keeps no bytes for it', () => {
    const colours = { text: '', type: 'string', value: 'a'.repeat(4097) } as PdfValue;
    const space = list(name('Indexed'), name('DeviceRGB'), number(1), colours);

    expect(imagePlan(image({ ColorSpace: space }), none).image?.palette?.bytes).toHaveLength(0);
  });

  it('accepts a /Decode and an /ImageMask that change nothing', () => {
    const usual = list(...[0, 1, 0, 1, 0, 1].map(number));

    expect(imagePlan(image({ Decode: usual, ImageMask: { text: 'false', type: 'boolean', value: false } }), none).note).toBe('');
  });

  it.each<[string, Record<string, PdfValue>, RegExp]>([
    ['a mask', { Mask: list(number(0), number(0)) }, /transparent/],
    ['a shape of 8 bits', shape, /can't convert/],
    ['halved colours', { Decode: list(...[0, 0.5, 0, 0.5, 0, 0.5].map(number)) }, /changes its colours/],
    ['a /Decode for another number of channels', { Decode: list(...[1, 0, 1, 0, 1, 0, 1, 0].map(number)) }, /changes its colours/],
    ['ink colours', { ColorSpace: name('DeviceCMYK') }, /can't convert/],
    ['a palette without a length', { ColorSpace: list(name('Indexed'), name('DeviceRGB')) }, /can't convert/],
    ['a palette of palettes', { ColorSpace: ref('10 0') }, /can't convert/],
    ['a palette of inks', { ColorSpace: list(name('Indexed'), name('DeviceCMYK'), number(1), ref('9 0')) }, /can't convert/],
    ['a name every object has', { ColorSpace: name('constructor') }, /can't convert/],
    ['16-bit colour', { BitsPerComponent: number(16) }, /can't convert/],
    ['no width', { Width: number(0) }, /size isn't given/],
    ['a long side', { Width: number(20_000) }, /too large/],
    ['too many pixels', { Height: number(3000), Width: number(3000) }, /too large/],
  ])('says in plain words why an image with %s is not converted', (_, changes, reason) => {
    const loop = { ...object('10 0', {}), value: list(name('Indexed'), ref('10 0'), number(1), ref('9 0')) };

    expect(() => {
      return imagePlan(image(changes), new Map([['10 0', loop]]));
    }).toThrow(reason);
  });

  it('plans a large JPEG with a mask, and says what the preview leaves out', () => {
    const { objects, space } = profiled(3);

    objects.set('5 0', object('5 0', {}));
    expect(imagePlan(image({ ColorSpace: space, Height: number(3508), SMask: ref('5 0'), Width: number(2480) }), objects, true).note).toBe(
      'Transparency is left out. Colours may differ from the page.'
    );
    expect(() => {
      return imagePlan(image({ Height: number(8001), Width: number(8000) }), none, true);
    }).toThrow(/too large/);
  });

  it('does not swap the colours of a JPEG, which the browser decodes', () => {
    expect(() => {
      return imagePlan(image({ Decode: list(...[1, 0, 1, 0, 1, 0].map(number)) }), none, true);
    }).toThrow(/changes its colours/);
  });

  it('plans a JPEG with ink colours only when the PDF says they are inverted', () => {
    const inverted = list(...[1, 0, 1, 0, 1, 0, 1, 0].map(number));

    expect(imagePlan(image({ ColorSpace: name('DeviceCMYK'), Decode: inverted }), none, true)).toMatchObject({
      image: { channels: 4 },
      note: 'Colours may differ from the page.',
    });
    expect(() => {
      return imagePlan(image({ ColorSpace: name('DeviceCMYK') }), none, true);
    }).toThrow(/meant for printing/);
  });

  it.each(['Mask', 'SMask'])('counts a /%s that was not found as transparency', (key) => {
    expect(imagePlan(image({ [key]: ref('99 0') }), none, true).note).toBe('Transparency is left out.');
    expect(() => {
      return imagePlan(image({ [key]: ref('99 0') }), none);
    }).toThrow(/transparent/);
    expect(imagePlan(image({ [key]: { text: 'null', type: 'null' } as PdfValue }), none).note).toBe('');
  });

  it('refuses an image whose /Decode was not found', () => {
    expect(() => {
      return imagePlan(image({ Decode: ref('99 0') }), none);
    }).toThrow(/changes its colours/);
  });

  it('does not plan a JPEG whose colours the PDF says are not converted', () => {
    const raw = dictionary({ ColorTransform: number(0) });
    const objects = new Map([['9 0', { ...object('9 0', {}), value: raw }]]);

    for (const parms of [raw, ref('9 0'), list(raw), list(ref('9 0')), list({ text: 'null', type: 'null' } as PdfValue, raw)]) {
      expect(() => {
        return imagePlan(image({ DecodeParms: parms }), objects, true);
      }).toThrow(/changes its colours/);
    }

    expect(imagePlan(image({ DecodeParms: dictionary({ ColorTransform: number(1) }) }), objects, true).note).toBe('');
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

  it('reads a resource that many pages share once, and lists every page', () => {
    // The font's 2,000 widths are read once, not once per page.
    const widths: PdfValue = {
      items: Array.from({ length: 2000 }, () => {
        return number(500);
      }),
      text: '[ ]',
      type: 'array',
    };
    const font = object('font', { Type: name('Font'), Widths: widths });
    const pageRecords = Array.from({ length: 206 }, (_, index) => {
      return object(`page ${index}`, { Resources: dictionary({ Font: dictionary({ F1: ref('font') }) }) });
    });
    const result = resourcePageAccess(...pdf([font, ...pageRecords], pageRecords));

    expect(result.pages.get('font')).toEqual(
      Array.from({ length: 206 }, (_, index) => {
        return index + 1;
      })
    );
    expect(result.incomplete).toBe(false);
  });

  it('reads resources that many pages inherit from one node once', () => {
    const procSet: PdfValue = {
      items: Array.from({ length: 2000 }, () => {
        return name('PDF');
      }),
      text: '[ ]',
      type: 'array',
    };
    const font = object('font', { Type: name('Font') });
    const root = object('root', { Resources: dictionary({ Font: dictionary({ F1: ref('font') }), ProcSet: procSet }) });
    const pageRecords = Array.from({ length: 206 }, (_, index) => {
      return object(`page ${index}`, { Parent: ref('root') });
    });
    const result = resourcePageAccess(...pdf([font, root, ...pageRecords], pageRecords));

    expect(result.pages.get('font')).toHaveLength(206);
    expect(result.incomplete).toBe(false);
  });

  it('gives every number of a page listed more than once, in order', () => {
    const font = object('font', { Type: name('Font') });
    const first = object('first', { Resources: dictionary({ Font: dictionary({ F1: ref('font') }) }) });
    const second = object('second', { Resources: dictionary({ Font: dictionary({ F1: ref('font') }) }) });
    const result = resourcePageAccess(...pdf([font, first, second], [first, first, second, first]));

    expect(result.pages.get('font')).toEqual([1, 2, 3, 4]);
    expect(result.incomplete).toBe(false);
  });

  it('finds the resources of a page after one listed so often that its repeats use up the steps', () => {
    const fonts = Array.from({ length: 20 }, (_, index) => {
      return object(`font ${index}`, { Type: name('Font') });
    });
    const last = object('last', { Type: name('Font') });
    const first = object('first', {
      Resources: dictionary({
        Font: dictionary(
          Object.fromEntries(
            fonts.map(({ id }) => {
              return [id, ref(id)];
            })
          )
        ),
      }),
    });
    const second = object('second', { Resources: dictionary({ Font: dictionary({ F1: ref('last') }) }) });
    const repeats = Array.from({ length: 60_000 }, () => {
      return first;
    });
    const result = resourcePageAccess(...pdf([...fonts, last, first, second], [...repeats, second]));

    expect(result.pages.get('last')).toEqual([60_001]);
    expect(result.incomplete).toBe(true);
  });

  it('gives every object in a reference cycle the resources of the whole cycle, whichever one a page reaches first', () => {
    const a = object('a', { Next: ref('b'), Type: name('Font') });
    const b = object('b', { Next: ref('a'), Type: name('Font') });
    const first = object('page 1', { Resources: dictionary({ Font: dictionary({ F1: ref('a') }) }) });
    const second = object('page 2', { Resources: dictionary({ Font: dictionary({ F1: ref('b') }) }) });
    const result = resourcePageAccess(...pdf([a, b, first, second], [first, second]));

    expect(result.pages.get('a')).toEqual([1, 2]);
    expect(result.pages.get('b')).toEqual([1, 2]);
    expect(result.incomplete).toBe(false);
  });

  it('records the links of a shared /Resources value without following its references again', () => {
    // 1,200 pages inherit 20 fonts of five objects each: following them on every page would take about 121,000 steps.
    const records = Array.from({ length: 20 }, (_, index) => {
      return [
        object(`font ${index}`, { DescendantFonts: ref(`cid ${index}`), ToUnicode: ref(`map ${index}`), Type: name('Font') }),
        object(`cid ${index}`, { FontDescriptor: ref(`descriptor ${index}`) }),
        object(`descriptor ${index}`, { FontFile2: ref(`file ${index}`) }),
        object(`file ${index}`, {}),
        object(`map ${index}`, {}),
      ];
    }).flat();
    const root = object('root', {
      Resources: dictionary({
        Font: dictionary(
          Object.fromEntries(
            Array.from({ length: 20 }, (_, index) => {
              return [`F${index}`, ref(`font ${index}`)];
            })
          )
        ),
      }),
    });
    const pageRecords = Array.from({ length: 1200 }, (_, index) => {
      return object(`page ${index}`, { Parent: ref('root') });
    });
    const result = resourcePageAccess(...pdf([...records, root, ...pageRecords], pageRecords));

    expect(result.pages.get('font 19')).toHaveLength(1200);
    expect(result.incomplete).toBe(false);
  });

  it('records the links of a shared indirect /Resources object without following its references again', () => {
    const fonts = Array.from({ length: 100 }, (_, index) => {
      return object(`font ${index}`, { Type: name('Font') });
    });
    const resources = object('resources', {
      Font: dictionary(
        Object.fromEntries(
          fonts.map((record, index) => {
            return [`F${index}`, ref(record.id)];
          })
        )
      ),
    });
    const pageRecords = Array.from({ length: 1200 }, (_, index) => {
      return object(`page ${index}`, { Resources: ref('resources') });
    });
    const result = resourcePageAccess(...pdf([...fonts, resources, ...pageRecords], pageRecords));

    expect(result.pages.get('font 99')).toHaveLength(1200);
    expect(result.incomplete).toBe(false);
  });

  it('stops following references and recording links after one million page steps', () => {
    const fonts = Array.from({ length: 1001 }, (_, index) => {
      return object(`font ${index}`, { Type: name('Font') });
    });
    const resources = object('resources', {
      Font: dictionary(
        Object.fromEntries(
          fonts.map((record, index) => {
            return [`F${index}`, ref(record.id)];
          })
        )
      ),
    });
    const pageRecords = Array.from({ length: 1000 }, (_, index) => {
      return object(`page ${index}`, { Resources: ref('resources') });
    });
    const result = resourcePageAccess(...pdf([...fonts, resources, ...pageRecords], pageRecords));
    const total = [...result.pages.values()].reduce((sum, list) => {
      return sum + list.length;
    }, 0);

    expect(total).toBeLessThan(1_000_000);
    expect(result.pages.get('font 1000')).not.toContain(1000);
    expect(result.incomplete).toBe(true);
  });

  it('follows shared fonts from each page’s own /Resources without running out of steps', () => {
    // Ten fonts of five objects each, listed by 2,000 separate page dictionaries.
    const records = Array.from({ length: 10 }, (_, index) => {
      return [
        object(`font ${index}`, {
          FontDescriptor: ref(`descriptor ${index}`),
          ToUnicode: ref(`map ${index}`),
          Type: name('Font'),
          Widths: ref(`widths ${index}`),
        }),
        object(`descriptor ${index}`, { FontFile2: ref(`file ${index}`) }),
        object(`file ${index}`, {}),
        object(`map ${index}`, {}),
        object(`widths ${index}`, {}),
      ];
    }).flat();
    const pageRecords = Array.from({ length: 2000 }, (_, index) => {
      return object(`page ${index}`, {
        Resources: dictionary({
          Font: dictionary(
            Object.fromEntries(
              Array.from({ length: 10 }, (_, slot) => {
                return [`F${slot}`, ref(`font ${slot}`)];
              })
            )
          ),
        }),
      });
    });
    const result = resourcePageAccess(...pdf([...records, ...pageRecords], pageRecords));

    expect(result.pages.get('font 9')).toHaveLength(2000);
    expect(result.incomplete).toBe(false);
  });

  it('says the result is incomplete when a page has no object', () => {
    const result = resourcePageAccess({ objects: [], pages: ['1 0'] } as unknown as PdfDocumentInfo, new Map());

    expect(result.incomplete).toBe(true);
  });

  it('enters each object once per page, however many paths lead to it', () => {
    // Ten levels of four forms, each listing all four forms on the next level: about a million paths from the top.
    const forms = Array.from({ length: 40 }, (_, index) => {
      const next = Math.floor(index / 4) + 1;
      const children =
        next < 10
          ? [0, 1, 2, 3].map((slot) => {
              return ref(`form ${next * 4 + slot}`);
            })
          : [];

      return object(`form ${index}`, {
        Resources: dictionary({ XObject: { items: children, text: '[ ]', type: 'array' } }),
        Subtype: name('Form'),
      });
    });
    const font = object('font', { Type: name('Font') });
    const first = object('page 1', { Resources: dictionary({ XObject: dictionary({ Fm0: ref('form 0') }) }) });
    const second = object('page 2', { Resources: dictionary({ Font: dictionary({ F1: ref('font') }) }) });
    const result = resourcePageAccess(...pdf([...forms, font, first, second], [first, second]));

    expect(result.pages.get('form 39')).toEqual([1]);
    expect(result.pages.get('font')).toEqual([2]);
    expect(result.incomplete).toBe(false);
  });

  it('lists every resource below one object that many others share', () => {
    const images = Array.from({ length: 1000 }, (_, index) => {
      const record = image();

      record.id = `image ${index}`;

      return record;
    });
    const shared = object('shared', {
      Resources: dictionary({
        XObject: dictionary(
          Object.fromEntries(
            images.map((record, index) => {
              return [`Im${index}`, ref(record.id)];
            })
          )
        ),
      }),
      Subtype: name('Form'),
    });
    const forms = Array.from({ length: 1000 }, (_, index) => {
      return object(`form ${index}`, { Resources: dictionary({ XObject: dictionary({ S: ref('shared') }) }), Subtype: name('Form') });
    });
    const page = object('page', {
      Resources: dictionary({
        XObject: dictionary(
          Object.fromEntries(
            forms.map((record, index) => {
              return [`Fm${index}`, ref(record.id)];
            })
          )
        ),
      }),
    });
    const result = resourcePageAccess(...pdf([...images, shared, ...forms, page], [page]));

    expect(result.pages.size).toBe(2001);
    expect(result.pages.get('image 999')).toEqual([1]);
    expect(result.incomplete).toBe(false);
  });

  it('keeps the links a page found before the step budget ran out', () => {
    const font = object('font', { Type: name('Font') });
    const big: PdfValue = {
      items: Array.from({ length: 200_000 }, () => {
        return number(0);
      }),
      text: '[ ]',
      type: 'array',
    };
    // The font comes before the array that uses up the budget.
    const resources: PdfValue = {
      entries: [
        { key: 'Font', value: dictionary({ F1: ref('font') }) },
        { key: 'Big', value: big },
      ],
      text: '<< >>',
      type: 'dictionary',
    };
    const page = object('page', { Resources: resources });
    const result = resourcePageAccess(...pdf([font, page], [page]));

    expect(result.pages.get('font')).toEqual([1]);
    expect(result.incomplete).toBe(true);
  });

  it('says the result is incomplete when one value nests past the depth limit', () => {
    const font = object('font', { Type: name('Font') });
    const deep = Array.from({ length: 40 }).reduce<PdfValue>((inner) => {
      return { items: [inner], text: '[ ]', type: 'array' };
    }, ref('font'));
    const page = object('page', { Resources: dictionary({ Deep: deep }) });
    const result = resourcePageAccess(...pdf([font, page], [page]));

    expect(result.pages.has('font')).toBe(false);
    expect(result.incomplete).toBe(true);
  });
});

const pdf = (records: PdfObjectRecord[], pageRecords: PdfObjectRecord[]) => {
  return [
    {
      objects: records,
      pages: pageRecords.map((page) => {
        return page.id;
      }),
    } as PdfDocumentInfo,
    new Map(
      records.map((record) => {
        return [record.id, record];
      })
    ),
  ] as const;
};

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
