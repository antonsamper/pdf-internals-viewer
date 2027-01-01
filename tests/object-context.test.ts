import { describe, expect, it } from 'vitest';

import type { PdfObjectRecord, PdfValue } from '../src/lib/pdf/types';

// @ts-expect-error shared JavaScript fixture generator
import { minimalPdf, repeatedPagesPdf, resourcesPdf, classicPdf } from '../scripts/fixtures/pdf-fixtures.mjs';
// @ts-expect-error shared JavaScript fixture generator
import { wideKidsPdf } from '../scripts/fixtures/relationship-fixtures.mjs';
import { PdfInspector } from '../src/lib/pdf/inspector';
import { objectName, objectRelationships, objectSummary, referencePaths } from '../src/lib/pdf/object-context';
const inspect = async function inspect(bytes: Uint8Array) {
  const document = await new PdfInspector().open(bytes);
  const objects = new Map(
    document.objects.map((object) => {
      return [object.id, object];
    })
  );

  return { document, objects };
};

const reference = function reference(id: string): PdfValue {
  return { ref: id, text: `${id} R`, type: 'reference' };
};

const num = function num(value: number): PdfValue {
  return { text: String(value), type: 'number', value };
};

const list = function list(items: PdfValue[]): PdfValue {
  return { items, text: '', type: 'array' };
};

const dict = function dict(entries: [string, PdfValue][]): PdfValue {
  return {
    entries: entries.map(([key, value]) => {
      return { key, value };
    }),
    text: '',
    type: 'dictionary',
  };
};

const record = function record(id: string, value: PdfValue, referencedBy: string[] = []): PdfObjectRecord {
  return { id, kind: value.type, referencedBy, value } as PdfObjectRecord;
};

const byId = function byId(...records: PdfObjectRecord[]) {
  return new Map(
    records.map((object) => {
      return [object.id, object];
    })
  );
};

const nestInDictionaries = function nestInDictionaries(value: PdfValue, levels: number) {
  let result = value;

  for (let i = 0; i < levels; i++) {
    result = dict([['Next', result]]);
  }

  return result;
};

const summaryOf = async function summaryOf(bytes: Uint8Array, id: string) {
  const { document, objects } = await inspect(bytes);
  const object = objects.get(id)!;

  return objectSummary(object, document.pages, objectRelationships(object, objects).incoming, objects);
};

const pageTree = function pageTree(count: number, page = '<< /Type /Page /Parent 2 0 R >>') {
  const ids = Array.from({ length: count }, (_, i) => {
    return 10 + i;
  });

  return [
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [
      2,
      `<< /Type /Pages /Kids [${ids
        .map((id) => {
          return `${id} 0 R`;
        })
        .join(' ')}] /Count ${count} >>`,
    ],
    ...ids.map((id) => {
      return [id, page];
    }),
  ];
};

/** Each of `count` referencing objects links to the target once. */
const relationshipsWithReferrers = function relationshipsWithReferrers(count: number) {
  const ids = Array.from({ length: count }, (_, i) => {
    return `${i + 1} 0`;
  });
  const target = record('999 0', dict([]), ids);
  const sources = ids.map((id) => {
    return record(id, dict([['A', reference('999 0')]]));
  });

  return objectRelationships(target, byId(target, ...sources));
};

const contentStream = '<< /Length 2 >>\nstream\nBT\nendstream';

const imageStream = function imageStream(id: number, size: string) {
  return [id, `<< /Type /XObject /Subtype /Image ${size} /Length 1 >>\nstream\nx\nendstream`];
};

const sharedContentPdf = function sharedContentPdf(count: number, contents: string) {
  return classicPdf([...pageTree(count, `<< /Type /Page /Parent 2 0 R /Contents ${contents} >>`), [3, contentStream]]).bytes;
};

describe('object explanations and labelled relationships', () => {
  it('preserves nested key and array paths, without following cycles', async () => {
    const { objects } = await inspect(
      classicPdf([
        [1, '<< /Type /Catalog /Pages 2 0 R >>'],
        [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
        [3, '<< /Type /Page /Parent 2 0 R /Contents [4 0 R 4 0 R] /Resources << /Font << /F1 5 0 R >> >> >>'],
        [4, '<< /Back 3 0 R >>'],
        [5, '<< /Type /Font >>'],
      ]).bytes
    );
    const links = referencePaths(objects.get('3 0')!).links;

    expect(
      links
        .filter((link) => {
          return link.targetId === '4 0';
        })
        .map((link) => {
          return link.path;
        })
    ).toEqual([
      ['/Contents', '[0]'],
      ['/Contents', '[1]'],
    ]);
    expect(
      links.find((link) => {
        return link.targetId === '5 0';
      })?.path
    ).toEqual(['/Resources', '/Font', '/F1']);
    expect(objectRelationships(objects.get('4 0')!, objects).incoming).toHaveLength(2);
  });

  it('explains a known content stream and links back through /Contents', async () => {
    const { document, objects } = await inspect(minimalPdf().bytes);
    const stream = objects.get('4 0')!;
    const relationships = objectRelationships(stream, objects);

    expect(relationships.incoming).toEqual([{ path: ['/Contents'], sourceId: '3 0', targetId: '4 0' }]);
    expect(objectSummary(stream, document.pages, relationships.incoming, objects)).toContain('content stream referenced by Page 1');
    // The inherited font belongs to the actual ancestor dictionary, not the leaf page.
    expect(objectRelationships(objects.get('5 0')!, objects).incoming).toEqual([
      {
        path: ['/Resources', '/Font', '/F1'],
        sourceId: '2 0',
        targetId: '5 0',
      },
    ]);
  });

  it('describes images without claiming they are drawn', async () => {
    const { document, objects } = await inspect(resourcesPdf().bytes);
    const image = objects.get('6 0')!;
    const summary = objectSummary(image, document.pages, [], objects);

    expect(summary).toContain('1 × 1 pixels');
    expect(summary).toContain('does not prove the image is drawn');
    expect(objectSummary(objects.get('5 0')!, document.pages, [], objects)).toContain('font dictionary');
  });

  it('bounds wide and deeply nested values with an explicit incomplete result', () => {
    const ref: PdfValue = { ref: '2 0', text: '2 0 R', type: 'reference' };
    const object = {
      id: '1 0',
      value: {
        items: Array.from({ length: 1000 }, () => {
          return ref;
        }),
        text: '',
        type: 'array',
      },
    } as PdfObjectRecord;
    const wide = referencePaths(object);

    expect(wide.links).toHaveLength(200);
    expect(wide.incomplete).toBe(true);
    let value: PdfValue = ref;

    for (let i = 0; i < 40; i++) {
      value = { items: [value], text: '', type: 'array' };
    }

    expect(referencePaths({ ...object, value }).incomplete).toBe(true);
  });
});

describe('reference paths', () => {
  it('lists every outgoing reference with its path and reports a full walk as complete', async () => {
    const { objects } = await inspect(
      classicPdf([
        [1, '<< /Type /Catalog /Pages 2 0 R /Names << /Dests [3 0 R] >> >>'],
        [2, '<< /Type /Pages /Kids [] /Count 0 >>'],
        [3, '<< /X 1 >>'],
      ]).bytes
    );

    expect(referencePaths(objects.get('1 0')!)).toEqual({
      incomplete: false,
      links: [
        { path: ['/Pages'], sourceId: '1 0', targetId: '2 0' },
        { path: ['/Names', '/Dests', '[0]'], sourceId: '1 0', targetId: '3 0' },
      ],
    });
  });

  it('follows the entries of a stream dictionary', async () => {
    const { objects } = await inspect(
      classicPdf([
        [1, '<< /Type /Catalog /Pages 2 0 R >>'],
        [2, '<< /Type /Pages /Kids [] /Count 0 >>'],
        [3, '<< /X 1 >>'],
        [4, '<< /Length 3 /Resources 3 0 R >>\nstream\nabc\nendstream'],
      ]).bytes
    );

    expect(referencePaths(objects.get('4 0')!).links).toEqual([{ path: ['/Resources'], sourceId: '4 0', targetId: '3 0' }]);
  });

  it('keeps a slash that is part of a decoded key name', async () => {
    const { objects } = await inspect(
      classicPdf([
        [1, '<< /Type /Catalog /Pages 2 0 R /A#2FB 3 0 R >>'],
        [2, '<< /Type /Pages /Kids [] /Count 0 >>'],
        [3, '<< /X 1 >>'],
      ]).bytes
    );

    expect(referencePaths(objects.get('1 0')!).links.at(-1)?.path).toEqual(['/A/B']);
  });

  it('keeps a decoded leading slash apart from an ordinary key', async () => {
    const { objects } = await inspect(
      classicPdf([
        [1, '<< /Type /Catalog /Pages 2 0 R /#2FA 3 0 R /A 3 0 R >>'],
        [2, '<< /Type /Pages /Kids [] /Count 0 >>'],
        [3, '<< /X 1 >>'],
      ]).bytes
    );
    const paths = referencePaths(objects.get('1 0')!)
      .links.filter((link) => {
        return link.targetId === '3 0';
      })
      .map((link) => {
        return link.path;
      });

    expect(paths).toEqual([['//A'], ['/A']]);
  });

  it('walks 32 nested levels and stops below that', () => {
    const atLimit = referencePaths(record('1 0', nestInDictionaries(reference('2 0'), 32)));
    const pastLimit = referencePaths(record('1 0', nestInDictionaries(reference('2 0'), 33)));

    expect(atLimit.incomplete).toBe(false);
    expect(atLimit.links).toHaveLength(1);
    expect(atLimit.links[0].path).toHaveLength(32);
    expect(pastLimit).toEqual({ incomplete: true, links: [] });
  });

  it.each<PdfValue>([
    num(1),
    { text: '/Name', type: 'name', value: 'Name' },
    { text: '(text)', type: 'string', value: 'text' },
    { text: 'true', type: 'boolean', value: true },
    { text: 'null', type: 'null' },
    { text: 'raw', type: 'raw', value: 'raw' },
  ])('stays complete with a $type below 32 levels, and lists the paths after it', (value) => {
    const object = record(
      '1 0',
      dict([
        ['Deep', nestInDictionaries(value, 32)],
        ['A', reference('2 0')],
      ])
    );

    expect(referencePaths(object)).toEqual({ incomplete: false, links: [{ path: ['/A'], sourceId: '1 0', targetId: '2 0' }] });
  });

  it.each([reference('2 0'), list([]), dict([])])('is incomplete with a $type below 32 levels', (value) => {
    expect(referencePaths(record('1 0', nestInDictionaries(value, 32))).incomplete).toBe(false);
    expect(referencePaths(record('1 0', nestInDictionaries(value, 33)))).toEqual({ incomplete: true, links: [] });
  });

  it.each([
    ['1', false],
    ['2 0 R', true],
  ])('checks a stream dictionary with %s below 32 levels', async (value, incomplete) => {
    const { objects } = await inspect(
      classicPdf([
        ...pageTree(0),
        [3, `<< /Length 1 /Deep ${'['.repeat(32)}${value}${']'.repeat(32)} /Catalog 1 0 R >>\nstream\nx\nendstream`],
      ]).bytes
    );
    const stream = objects.get('3 0')!;
    const catalog = objectRelationships(objects.get('1 0')!, objects);
    const link = { path: ['/Catalog'], sourceId: '3 0', targetId: '1 0' };

    expect(stream.value.type).toBe('stream');
    expect(referencePaths(stream)).toEqual({ incomplete, links: [link] });
    expect(catalog.incoming).toContainEqual(link);
    expect(catalog.incomplete).toBe(incomplete);
  });

  it('walks 5,000 values and stops at the next one', () => {
    const fill = Array.from({ length: 4998 }, (_, i) => {
      return num(i);
    });
    const atLimit = referencePaths(record('1 0', list([...fill, reference('2 0')])));
    const pastLimit = referencePaths(record('1 0', list([...fill, num(0), reference('2 0')])));

    expect(atLimit).toEqual({ incomplete: false, links: [{ path: ['[4998]'], sourceId: '1 0', targetId: '2 0' }] });
    expect(pastLimit).toEqual({ incomplete: true, links: [] });
  });

  it('stops a dictionary at 5,000 values or 200 paths and says so', () => {
    const numbers = Array.from({ length: 5000 }, (_, i): [string, PdfValue] => {
      return [`N${i}`, num(i)];
    });
    const references = Array.from({ length: 201 }, (_, i): [string, PdfValue] => {
      return [`R${i}`, reference('2 0')];
    });
    const wide = referencePaths(record('1 0', dict(references)));

    expect(referencePaths(record('1 0', dict(numbers))).incomplete).toBe(true);
    expect(wide.incomplete).toBe(true);
    expect(wide.links).toHaveLength(200);
    expect(wide.links.at(-1)?.path).toEqual(['/R199']);
  });

  it('reports exactly 200 paths followed by other values as complete, and a 201st path as incomplete', () => {
    const paths = Array.from({ length: 200 }, () => {
      return reference('2 0');
    });
    const full = referencePaths(
      record(
        '1 0',
        dict([
          ['Kids', list(paths)],
          ['Count', num(200)],
        ])
      )
    );
    const extra = referencePaths(
      record(
        '1 0',
        dict([
          ['Kids', list(paths)],
          ['Count', num(200)],
          ['Parent', reference('3 0')],
        ])
      )
    );

    expect(full.incomplete).toBe(false);
    expect(full.links).toHaveLength(200);
    expect(extra.incomplete).toBe(true);
    expect(extra.links).toHaveLength(200);
    expect(extra.links.at(-1)?.path).toEqual(['/Kids', '[199]']);
  });

  it('lists a page tree node with exactly 200 kids before /Count, and its pages, as complete', async () => {
    const { objects } = await inspect(classicPdf(pageTree(200)).bytes);
    // Without /Parent the pages don't add 200 referrers, which would hit the separate limit on referencing objects.
    const orphans = await inspect(classicPdf(pageTree(200, '<< /Type /Page >>')).bytes);
    const node = objectRelationships(orphans.objects.get('2 0')!, orphans.objects);
    const page = objectRelationships(objects.get('209 0')!, objects);

    expect(node.incomplete).toBe(false);
    expect(node.outgoing).toHaveLength(200);
    expect(page.incomplete).toBe(false);
    expect(page.incoming).toEqual([{ path: ['/Kids', '[199]'], sourceId: '2 0', targetId: '209 0' }]);
  });

  it('still marks a page tree node with 201 kids as incomplete', async () => {
    const { objects } = await inspect(classicPdf(pageTree(201, '<< /Type /Page >>')).bytes);
    const node = objectRelationships(objects.get('2 0')!, objects);

    expect(node.incomplete).toBe(true);
    expect(node.outgoing).toHaveLength(200);
  });
});

describe('object relationships', () => {
  it('collects incoming paths from each referencing object', () => {
    const target = record('9 0', dict([]), ['1 0', '2 0']);
    const objects = byId(
      target,
      record(
        '1 0',
        dict([
          ['A', reference('9 0')],
          ['B', reference('8 0')],
        ])
      ),
      record('2 0', list([reference('9 0')]))
    );

    expect(objectRelationships(target, objects)).toEqual({
      incoming: [
        { path: ['/A'], sourceId: '1 0', targetId: '9 0' },
        { path: ['[0]'], sourceId: '2 0', targetId: '9 0' },
      ],
      incomplete: false,
      outgoing: [],
    });
  });

  it('marks the result incomplete when its own value is too deep to walk', () => {
    const object = record('1 0', nestInDictionaries(reference('2 0'), 40));

    expect(objectRelationships(object, byId(object)).incomplete).toBe(true);
  });

  it('marks the result incomplete when a referencing object is missing', () => {
    const target = record('9 0', dict([]), ['1 0', '2 0']);
    const objects = byId(target, record('2 0', dict([['A', reference('9 0')]])));
    const relationships = objectRelationships(target, objects);

    expect(relationships.incomplete).toBe(true);
    expect(relationships.incoming).toEqual([{ path: ['/A'], sourceId: '2 0', targetId: '9 0' }]);
  });

  it('marks the result incomplete when a referencing object is too deep to walk', () => {
    const target = record('9 0', dict([]), ['1 0']);
    const source = record(
      '1 0',
      dict([
        ['A', reference('9 0')],
        ['Deep', nestInDictionaries(reference('9 0'), 40)],
      ])
    );
    const relationships = objectRelationships(target, byId(target, source));

    expect(relationships.incomplete).toBe(true);
    expect(relationships.incoming).toEqual([{ path: ['/A'], sourceId: '1 0', targetId: '9 0' }]);
  });

  it('stays complete when a referencing object only has a number below 32 levels', () => {
    const target = record('9 0', dict([]), ['1 0']);
    const source = record(
      '1 0',
      dict([
        ['Deep', nestInDictionaries(num(1), 32)],
        ['A', reference('9 0')],
      ])
    );

    expect(objectRelationships(target, byId(target, source))).toEqual({
      incoming: [{ path: ['/A'], sourceId: '1 0', targetId: '9 0' }],
      incomplete: false,
      outgoing: [],
    });
  });

  it('inspects the first 200 referencing objects and says when there are more', () => {
    const all = relationshipsWithReferrers(200);
    const cut = relationshipsWithReferrers(201);

    expect(all.incomplete).toBe(false);
    expect(all.incoming).toHaveLength(200);
    expect(cut.incomplete).toBe(true);
    expect(cut.incoming).toEqual(all.incoming);
  });

  it('keeps the first 200 incoming paths across referencing objects', () => {
    const paths = Array.from({ length: 150 }, () => {
      return reference('9 0');
    });
    const target = record('9 0', dict([]), ['1 0', '2 0']);
    const relationships = objectRelationships(target, byId(target, record('1 0', list(paths)), record('2 0', list(paths))));

    expect(relationships.incomplete).toBe(true);
    expect(relationships.incoming).toHaveLength(200);
    expect(relationships.incoming.at(-1)).toEqual({ path: ['[49]'], sourceId: '2 0', targetId: '9 0' });
  });

  it('lists exactly 200 incoming paths as complete', () => {
    const ids = Array.from({ length: 200 }, (_, i) => {
      return `${i + 1} 0`;
    });
    const target = record('999 0', dict([]), ids);
    const sources = ids.map((id) => {
      return record(id, dict([['A', reference('999 0')]]));
    });
    const fromEachObject = objectRelationships(target, byId(target, ...sources));
    const paths = Array.from({ length: 200 }, () => {
      return reference('9 0');
    });
    const single = record('9 0', dict([]), ['1 0']);
    const fromOneObject = objectRelationships(single, byId(single, record('1 0', list(paths))));

    expect(fromEachObject.incomplete).toBe(false);
    expect(fromEachObject.incoming).toHaveLength(200);
    expect(fromOneObject.incomplete).toBe(false);
    expect(fromOneObject.incoming).toHaveLength(200);
  });

  it('marks a 201st incoming path from a later object as incomplete', () => {
    const paths = Array.from({ length: 200 }, () => {
      return reference('9 0');
    });
    const target = record('9 0', dict([]), ['1 0', '2 0']);
    const extra = record('2 0', dict([['A', reference('9 0')]]));
    const { incoming, incomplete } = objectRelationships(target, byId(target, record('1 0', list(paths)), extra));

    expect(incomplete).toBe(true);
    expect(incoming).toHaveLength(200);
    expect(incoming.at(-1)).toEqual({ path: ['[199]'], sourceId: '1 0', targetId: '9 0' });
  });
});

const pageOf = async function pageOf(kids: number, page: number, repeated: number[] = []) {
  const { objects } = await inspect(wideKidsPdf(kids, { repeated }).bytes);

  return objectRelationships(objects.get(`${10 + page} 0`)!, objects);
};

const kid = function kid(index: number, page = index) {
  return { path: ['/Kids', `[${index}]`], sourceId: '2 0', targetId: `${10 + page} 0` };
};

describe('incoming paths from an object with many references', () => {
  it('lists the path of every page under a node with 201 kids as complete', async () => {
    const first = await pageOf(201, 0);
    const last = await pageOf(201, 200);

    expect(first.incoming).toEqual([kid(0)]);
    expect(first.incomplete).toBe(false);
    expect(last.incoming).toEqual([kid(200)]);
    expect(last.incomplete).toBe(false);
  });

  it('lists a page again when the node repeats it after 200 other kids', async () => {
    const { incoming, incomplete } = await pageOf(300, 5, [5]);

    expect(incoming).toEqual([kid(5), kid(300, 5)]);
    expect(incomplete).toBe(false);
  });

  it('marks a page with a 201st path as incomplete', async () => {
    const full = await pageOf(250, 0, Array<number>(199).fill(0));
    const extra = await pageOf(250, 0, Array<number>(200).fill(0));

    expect(full.incoming).toHaveLength(200);
    expect(full.incomplete).toBe(false);
    expect(extra.incoming).toHaveLength(200);
    expect(extra.incomplete).toBe(true);
  });

  it('marks a page as incomplete when the node holds more than 5,000 values', async () => {
    // The node, /Type and /Kids are the first three values.
    const read = await pageOf(5000, 4996);
    const unread = await pageOf(5000, 4997);

    expect(read.incoming).toEqual([kid(4996)]);
    expect(read.incomplete).toBe(true);
    expect(unread).toMatchObject({ incoming: [], incomplete: true });
  });

  it('marks the result incomplete when a referencing object lost its properties', () => {
    const text = 'Properties are too large to transfer from the parser.';
    const target = record('9 0', dict([]), ['1 0', '2 0']);
    const objects = byId(target, record('1 0', dict([['A', reference('9 0')]])), record('2 0', { text, type: 'raw', value: text }));
    const { incoming, incomplete } = objectRelationships(target, objects);

    expect(incoming).toEqual([{ path: ['/A'], sourceId: '1 0', targetId: '9 0' }]);
    expect(incomplete).toBe(true);
  });

  it('still marks the object itself when it holds more than 200 references', async () => {
    const { objects } = await inspect(wideKidsPdf(1, { annotations: 201 }).bytes);
    const page = objectRelationships(objects.get('10 0')!, objects);

    expect(page.incoming).toEqual([kid(0)]);
    expect(page.outgoing).toHaveLength(200);
    expect(page.incomplete).toBe(true);
  });
});

describe('object names', () => {
  it('names pages by position, other objects by kind and missing ones as unavailable', async () => {
    const { document, objects } = await inspect(classicPdf(pageTree(2)).bytes);

    expect(objectName('10 0', objects, document.pages)).toBe('Page 1');
    expect(objectName('11 0', objects, document.pages)).toBe('Page 2');
    expect(objectName('1 0', objects, document.pages)).toBe('Catalog');
    expect(objectName('99 0', objects, document.pages)).toBe('Unavailable object');
  });

  it('names a page listed more than once by the number it was opened under, or its first', async () => {
    const { document, objects } = await inspect(repeatedPagesPdf({ count: 4, kids: '[4 0 R 3 0 R 3 0 R 5 0 R]' }).bytes);
    // The user came through Page 3 and then Page 4.
    const trail = [
      { id: '3 0', label: 'Page 3', page: 3 },
      { id: '5 0', label: 'Page 4', page: 4 },
    ];
    const page = objects.get('3 0')!;

    expect(objectName('3 0', objects, document.pages)).toBe('Page 2');
    expect(objectName('3 0', objects, document.pages, trail)).toBe('Page 3');
    expect(objectName('5 0', objects, document.pages, trail)).toBe('Page 4');
    expect(objectSummary(page, document.pages, [], objects)).toMatch(/^Page 2 of 4\./);
    expect(objectSummary(page, document.pages, [], objects, trail)).toMatch(/^Page 3 of 4\./);
  });

  it('names every number of the pages that draw a content stream', async () => {
    const bytes = repeatedPagesPdf({ count: 4, kids: '[4 0 R 3 0 R 3 0 R 5 0 R]' }).bytes;

    expect(await summaryOf(bytes, '13 0')).toMatch(/^A content stream referenced by Page 2, Page 3\./);
  });
});

describe('object summaries', () => {
  it('describes pages by position and the page tree nodes above them', async () => {
    const bytes = classicPdf(pageTree(3)).bytes;

    expect(await summaryOf(bytes, '10 0')).toMatch(/^Page 1 of 3\. Its dictionary connects the page/);
    expect(await summaryOf(bytes, '11 0')).toMatch(/^Page 2 of 3\./);
    expect(await summaryOf(bytes, '1 0')).toMatch(/^The document’s main entry point\./);
    expect(await summaryOf(bytes, '2 0')).toMatch(/^A branch of the page tree\./);
  });

  it('gives image size only when both dimensions are numbers', async () => {
    const bytes = classicPdf([
      ...pageTree(0),
      imageStream(3, '/Width 2 /Height 3'),
      imageStream(4, '/Width 2'),
      imageStream(5, '/Height 3'),
      imageStream(6, ''),
    ]).bytes;

    expect(await summaryOf(bytes, '3 0')).toMatch(/^An image resource with 2 × 3 pixels\. /);

    for (const id of ['4 0', '5 0', '6 0']) {
      expect(await summaryOf(bytes, id)).toMatch(/^An image resource\. A resource reference makes it available/);
    }
  });

  it('describes form xobjects apart from interactive form fields', async () => {
    const bytes = classicPdf([...pageTree(0), [3, '<< /Type /XObject /Subtype /Form /Length 1 >>\nstream\nq\nendstream']]).bytes;

    expect(await summaryOf(bytes, '3 0')).toMatch(/^A reusable group of drawing instructions \(a form XObject\)\./);
  });

  it('names the font only when /BaseFont is a name', async () => {
    const bytes = classicPdf([
      ...pageTree(0),
      [3, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'],
      [4, '<< /Type /Font /Subtype /Type1 >>'],
      [5, '<< /Type /Font /Subtype /Type1 /BaseFont (Helvetica) >>'],
    ]).bytes;

    expect(await summaryOf(bytes, '3 0')).toMatch(/^A font dictionary for Helvetica\. It describes how character codes/);
    expect(await summaryOf(bytes, '4 0')).toMatch(/^A font dictionary\. It describes/);
    expect(await summaryOf(bytes, '5 0')).toMatch(/^A font dictionary\. It describes/);
  });

  it('lists each page that uses a content stream once', async () => {
    expect(await summaryOf(sharedContentPdf(1, '[3 0 R 3 0 R]'), '3 0')).toMatch(
      /^A content stream referenced by Page 1\. Its decoded bytes/
    );
    expect(await summaryOf(sharedContentPdf(5, '3 0 R'), '3 0')).toMatch(
      /^A content stream referenced by Page 1, Page 2, Page 3, Page 4, Page 5\. Its decoded bytes/
    );
    expect(await summaryOf(sharedContentPdf(6, '3 0 R'), '3 0')).toMatch(
      /^A content stream referenced by Page 1, Page 2, Page 3, Page 4, Page 5 and 1 more page\. /
    );
    expect(await summaryOf(sharedContentPdf(7, '3 0 R'), '3 0')).toMatch(
      /^A content stream referenced by Page 1, Page 2, Page 3, Page 4, Page 5 and 2 more pages\. /
    );
  });

  it('lists the pages that use a content stream in page order', async () => {
    const [catalog, , ...kids] = pageTree(7, '<< /Type /Page /Parent 2 0 R /Contents 3 0 R >>');
    const reversedKids = classicPdf([
      catalog,
      [2, '<< /Type /Pages /Kids [16 0 R 15 0 R 14 0 R 13 0 R 12 0 R 11 0 R 10 0 R] /Count 7 >>'],
      ...kids,
      [3, contentStream],
    ]).bytes;

    expect(await summaryOf(reversedKids, '3 0')).toMatch(
      /^A content stream referenced by Page 1, Page 2, Page 3, Page 4, Page 5 and 2 more pages\. /
    );
  });

  it('describes a stream as generic unless a page uses it through /Contents', async () => {
    const generic = /^A stream object: a dictionary of properties followed by data bytes\./;
    const bytes = classicPdf([
      ...pageTree(1, '<< /Type /Page /Parent 2 0 R /Thumb 3 0 R >>'),
      [3, contentStream],
      [4, contentStream],
      [5, '<< /Contents 4 0 R >>'],
      [6, contentStream],
    ]).bytes;

    expect(await summaryOf(bytes, '3 0')).toMatch(generic);
    expect(await summaryOf(bytes, '4 0')).toMatch(generic);
    expect(await summaryOf(bytes, '6 0')).toMatch(generic);
  });

  it('recognises a resource dictionary from any /Resources path', async () => {
    const bytes = classicPdf([
      [1, '<< /Type /Catalog /Pages 2 0 R /Shared 3 0 R /Extra << /Resources 4 0 R >> >>'],
      [2, '<< /Type /Pages /Kids [10 0 R] /Count 1 >>'],
      [10, '<< /Type /Page /Parent 2 0 R /Resources 3 0 R >>'],
      [3, '<< /ProcSet [/PDF] >>'],
      [4, '<< /ProcSet [/PDF] >>'],
    ]).bytes;

    expect(await summaryOf(bytes, '3 0')).toMatch(/^A resource dictionary referenced through \/Resources\./);
    expect(await summaryOf(bytes, '4 0')).toMatch(/^A resource dictionary referenced through \/Resources\./);
  });

  it('names the referencing object and its path for other objects', async () => {
    const bytes = classicPdf([
      [1, '<< /Type /Catalog /Pages 2 0 R /Extra << /Inner 3 0 R >> >>'],
      [2, '<< /Type /Pages /Kids [10 0 R] /Count 1 >>'],
      [10, '<< /Type /Page /Parent 2 0 R /Resources 4 0 R /Annots [5 0 R] >>'],
      [3, '<< /X 1 >>'],
      [4, '[1 2]'],
      [5, '<< /X 1 >>'],
      [6, '7 0 R'],
      [7, '<< /X 1 >>'],
    ]).bytes;

    expect(await summaryOf(bytes, '3 0')).toMatch(
      /^This dictionary is referenced by Catalog through \/Extra → \/Inner\. Inspect its properties/
    );
    expect(await summaryOf(bytes, '4 0')).toMatch(/^This array is referenced by Page 1 through \/Resources\./);
    expect(await summaryOf(bytes, '5 0')).toMatch(/^This dictionary is referenced by Page 1 through \/Annots → \[0\]\./);
    expect(await summaryOf(bytes, '7 0')).toMatch(/^This dictionary is referenced by .+ through a direct reference\./);
  });

  it('says when nothing indexed explains an object', async () => {
    const bytes = classicPdf([...pageTree(0), [3, '<< /X 1 >>'], [4, '[1 2]']]).bytes;

    expect(await summaryOf(bytes, '3 0')).toMatch(/^An indirect dictionary object\. Its role could not be established/);
    expect(await summaryOf(bytes, '4 0')).toMatch(/^An indirect array object\./);
  });
});

describe('opened form fields and tags', () => {
  const summaries = async (...sources: string[]) => {
    const { document, objects } = await inspect(
      classicPdf([
        [1, '<< /Type /Catalog /Pages 2 0 R >>'],
        [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
        [3, '<< /Type /Page /Parent 2 0 R >>'],
        ...sources.map((source, index) => {
          return [index + 4, source];
        }),
      ]).bytes
    );

    return sources.map((_, index) => {
      return objectSummary(objects.get(`${index + 4} 0`)!, document.pages, [], objects);
    });
  };

  const readOnly = 'It is read-only, so readers won’t let people change it.';

  it.each([
    ['text', '/FT /Tx /V (Hello)', 'A text field named “x”. It contains “Hello”.'],
    ['an empty text field', '/FT /Tx /V ()', 'A text field named “x”. It is empty.'],
    ['several lines', `/FT /Tx /Ff ${1 << 12} /V (a\\nb)`, 'A text field with several lines named “x”. It contains “a⟨U+000A⟩b”.'],
    ['a button', `/FT /Btn /Ff ${1 << 16}`, 'A button named “x”.'],
    ['a ticked box', '/FT /Btn /V /Yes /AS /Yes', 'A tick box named “x”. It is ticked.'],
    ['a tick box that is off', '/FT /Btn /V /Off', 'A tick box named “x”. It isn’t ticked.'],
    ['a list', '/FT /Ch /V [(One) (Two)]', 'A list named “x”. It contains “One, Two”.'],
    ['a choice', `/FT /Ch /Ff ${1 << 17} /V (One)`, 'A choice field named “x”. It contains “One”.'],
    ['a signature', '/FT /Sig /V << /Type /Sig >>', 'A signature field named “x”. It holds a signature, which isn’t checked here.'],
    ['an unsigned signature', '/FT /Sig', 'A signature field named “x”. It hasn’t been signed.'],
    ['a signature that is missing', '/FT /Sig /V 99 0 R', 'A signature field named “x”. What it contains can’t be shown here.'],
    ['a value that is missing', '/FT /Tx /V 99 0 R', 'A text field named “x”. What it contains can’t be shown here.'],
    ['a list whose choice is elsewhere', '/FT /Ch /V [99 0 R]', 'A list named “x”. What it contains can’t be shown here.'],
    ['a read-only field', '/FT /Tx /Ff 1 /V (a)', `A text field named “x”. It contains “a”. ${readOnly}`],
    [
      'a required field',
      '/FT /Tx /Ff 2',
      'A text field named “x”. It is empty. It is required: it has to be filled in before the form is sent.',
    ],
  ])('describes %s', async (_, entries, summary) => {
    expect(await summaries(`<< /Type /Annot /Subtype /Widget /T (x) ${entries} >>`)).toEqual([summary]);
  });

  it('takes the kind, flags and value from the parents', async () => {
    const radio = (1 << 15) + 1;

    expect(
      await summaries(
        `<< /T (pay) /FT /Btn /Ff ${radio} /V /card /Kids [5 0 R 6 0 R] >>`,
        '<< /Subtype /Widget /Parent 4 0 R /AS /card >>',
        '<< /Subtype /Widget /Parent 4 0 R /AS /Off >>'
      )
    ).toEqual([
      `A group of radio buttons named “pay”. The chosen one is “card”. ${readOnly}`,
      `A radio button named “pay”. It is chosen. ${readOnly}`,
      `A radio button named “pay”. It isn’t chosen. ${readOnly}`,
    ]);
  });

  it('never gives what a password field contains, also when only its parent says it is one', async () => {
    const [group, child] = await summaries(
      `<< /T (login) /FT /Tx /Ff ${1 << 13} /V (hunter2) /Kids [5 0 R] >>`,
      '<< /Subtype /Widget /Parent 4 0 R /V (hunter3) >>'
    );

    expect(group).toBe('A password field named “login”. What it contains isn’t repeated here.');
    expect(child).toBe(group);
  });

  it('gives the text of the chosen button, which the value only points to', async () => {
    const group = (entries: string) => {
      return `<< /T (rocket) /FT /Btn /Ff ${1 << 15} /Kids [] ${entries} >>`;
    };

    expect(
      await summaries(
        group('/V /1 /Opt [(Falcon Heavy) (Saturn IV)]'),
        group('/V /Saturn /Opt [(Falcon Heavy) (Saturn IV)]'),
        group('/V /7 /Opt [(Falcon Heavy)]'),
        group('/V /Off /Opt [(Falcon Heavy)]')
      )
    ).toEqual(
      ['The chosen one is “Saturn IV”.', 'The chosen one is “Saturn”.', 'The chosen one is “7”.', 'None is chosen.'].map((contents) => {
        return `A group of radio buttons named “rocket”. ${contents}`;
      })
    );
  });

  it('gives the text people see for a choice stored as a code, when only one option has that code', async () => {
    const choice = (entries: string) => {
      return `<< /T (country) /FT /Ch /Ff ${1 << 17} ${entries} >>`;
    };

    expect(
      await summaries(
        choice('/V (3) /Opt [[(2) (France)] [(3) (Ireland)]]'),
        choice('/V (3) /Opt [[(3) (France)] [(3) (Ireland)]]'),
        choice('/V (3) /Opt [(3) [(3) (Ireland)]]'),
        choice('/V (Ireland) /Opt [[(Ireland) (Ireland)]]'),
        choice('/V (Ireland) /Opt [(France) (Ireland)]'),
        choice('/V (9) /Opt [[(3) (Ireland)]]'),
        choice('/V () /Opt [[() (Choose one)]]')
      )
    ).toEqual(
      [
        'It contains “Ireland”, stored as “3”.',
        'It contains “3”.',
        'It contains “3”.',
        'It contains “Ireland”.',
        'It contains “Ireland”.',
        'It contains “9”.',
        'It is empty.',
      ].map((contents) => {
        return `A choice field named “country”. ${contents}`;
      })
    );
  });

  it('does not show a value when it cannot tell whether the field is for a password', async () => {
    const [own, child] = await summaries(
      '<< /Subtype /Widget /T (login) /FT /Tx /Ff 99 0 R /V (hunter2) >>',
      '<< /Subtype /Widget /Parent 4 0 R /V (hunter3) >>'
    );

    expect(own).toBe('A text field named “login”. What it contains can’t be shown here.');
    expect(child).toBe(own);
  });

  it('does not show a value when a parent that could say the field is for a password cannot be read', async () => {
    const [child, field, settled, loop, damaged] = await summaries(
      '<< /Subtype /Widget /Parent 5 0 R /V (hunter2) >>',
      '<< /T (login) /FT /Tx /Parent 99 0 R /V (hunter3) >>',
      '<< /T (city) /FT /Tx /Ff 0 /Parent 99 0 R /V (Girona) >>',
      '<< /T (town) /FT /Tx /Parent 7 0 R /V (Olot) >>',
      '<< /T (login) /FT /Tx /Parent 3 /V (hunter4) >>'
    );

    expect(field).toBe('A text field named “login”. What it contains can’t be shown here.');
    expect(child).toBe(field);
    expect(damaged).toBe(field);
    expect(settled).toBe('A text field named “city”. It contains “Girona”.');
    expect(loop).toBe('A text field named “town”. It contains “Olot”.');
  });

  it('finds a password field however far up the flag is set', async () => {
    const levels = Array.from({ length: 40 }, (_, index) => {
      return index ? `<< /T (n) /Parent ${index + 3} 0 R /Kids [] >>` : `<< /T (n) /FT /Tx /Ff ${1 << 13} /Kids [] >>`;
    });

    expect((await summaries(...levels, '<< /Subtype /Widget /Parent 43 0 R /V (hunter2) >>')).at(-1)).toMatch(
      /^A password field .*repeated here\.$/
    );
  });

  it('cuts a long name and value, and says so', async () => {
    const [summary] = await summaries(`<< /Subtype /Widget /FT /Tx /T (${'n'.repeat(201)}) /V (${'v'.repeat(5000)}) >>`);

    expect(summary).toBe(`A text field named “${'n'.repeat(200)}…” (cut short here). It contains “${'v'.repeat(200)}…” (cut short here).`);
  });

  it('describes a group of fields and a tag', async () => {
    expect(await summaries('<< /T (address) /Kids [] >>', '<< /Type /StructElem /S /Figure >>')).toEqual([
      'A group of form fields named “address”.',
      'A tag: Figure, no alternative text. Tags tell screen readers what each part of a page is, such as a heading or a figure.',
    ]);
  });
});
