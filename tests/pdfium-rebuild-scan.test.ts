import type * as Inspection from 'pdf-internals-viewer/inspection';

import { deflateSync } from 'node:zlib';
import { inspectionDecodeAttemptCount } from 'pdf-internals-viewer/inspection';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as Limits from '../src/lib/pdf/limits';
import type * as NumberedObjects from '../src/lib/pdf/numbered-object';

// @ts-expect-error Node ESM fixture generators have no declaration file.
import { KEPT_OBJECT_BODIES, keptObjectPdf, xrefSectionsPdf } from '../scripts/fixtures/action-fixtures.mjs';
import { PdfInspector } from '../src/lib/pdf/inspector';
import { MAX_REBUILT_NODE_BYTES } from '../src/lib/pdf/limits';

const { letterTree, uri } = KEPT_OBJECT_BODIES as Record<string, string>;
const scan = vi.hoisted(() => {
  return vi.fn();
});
const readIndirect = vi.hoisted(() => {
  return vi.fn();
});

vi.mock('pdf-internals-viewer/inspection', async (importOriginal) => {
  const original = await importOriginal<typeof Inspection>();

  readIndirect.mockImplementation(original.inspectionReadIndirect);

  return { ...original, inspectionReadIndirect: readIndirect, inspectionRebuildScan: scan };
});

const referencedNumbers = vi.hoisted(() => {
  return vi.fn();
});

vi.mock('../src/lib/pdf/numbered-object', async (importOriginal) => {
  const original = await importOriginal<typeof NumberedObjects>();

  referencedNumbers.mockImplementation(original.referencedNumbers);

  return { ...original, referencedNumbers };
});

const limits = vi.hoisted(() => {
  return { keptStreamBytes: 0 };
});

vi.mock('../src/lib/pdf/limits', async (importOriginal) => {
  const original = await importOriginal<typeof Limits>();

  limits.keptStreamBytes = original.MAX_KEPT_STREAM_BYTES;

  return {
    ...original,
    get MAX_KEPT_STREAM_BYTES() {
      return limits.keptStreamBytes;
    },
  };
});

const open = (sections: object[]) => {
  return new PdfInspector().open((keptObjectPdf({ sections }) as { bytes: Uint8Array }).bytes, 'scan.pdf');
};

describe('a rebuild scan that does not give every object', () => {
  beforeEach(() => {
    scan.mockReset();
  });

  it('still names the copies PDFium read before the rebuild when the scan throws', async () => {
    scan.mockImplementation(() => {
      throw new Error('boom');
    });

    const document = await open([
      {
        entries: { 1: 'kept', 2: 'empty', 4: 'uri' },
        format: 'table',
        objects: [
          ['kept', 1, '<< /Type /Catalog /Pages 2 0 R /Lang (en) >>', 1],
          ['empty', 2, '<< /Type /Pages /Kids [] /Count 0 >>', 1],
          ['uri', 4, uri],
        ],
      },
      { entries: { 1: 'catalogue', 2: 'tree' }, format: 'table', objects: [['tree', 2, letterTree]] },
    ]);

    expect(document.pdfiumRebuild).toEqual({ catalogue: '1 0', count: 1, ids: ['2 0'], limited: true, reason: 'generation-pages' });
    expect(document.warnings.at(-1)).toBe('PDFium rebuild: the check for objects that PDFium reads differently stopped: boom');
  });

  describe('that does not find the stream an object is packed in', () => {
    const sections = [
      { entries: { 2: 'stray', 6: 'stray' }, format: 'stream' },
      {
        entries: { 2: 'tree', 4: 'packed.4', 6: 'packed' },
        format: 'stream',
        objects: [
          ['tree', 2, letterTree],
          ['packed', 6, [[4, uri]]],
        ],
      },
    ];

    const openWith = (limited: string[]) => {
      scan.mockReturnValue({
        entries: () => {
          return new Map();
        },
        limited,
        objectStreams: [],
        skippedStreams: false,
      });

      return open(sections);
    };

    it('says the check is incomplete when the scan read the whole file, as PDFium may find a copy', async () => {
      const document = await openWith([]);

      expect(document.pdfiumRebuild).toEqual({ count: 0, ids: [], limited: true, noPage: 'empty', reason: 'generation-pages' });
      expect(document.warnings).toEqual([
        expect.stringMatching(/PDFium finds no page after it rebuilds/),
        expect.stringContaining("PDFium's scan accepts object headers the inspector's does not"),
      ]);
    });

    it('only says the check is incomplete when the scan stopped early', async () => {
      const document = await openWith(['headers']);

      expect(document.pdfiumRebuild).toEqual({ count: 0, ids: [], limited: true, reason: 'generation-pages' });
      expect(document.warnings).toEqual([expect.stringMatching(/differently is incomplete.* object headers/)]);
    });
  });
});

describe('a large last copy of the catalogue', () => {
  it.each([
    ['near its start', 6, ''],
    ['only at its end', 2, ''],
    ['after a string with "endobj"', 6, '/Lang (endobj)'],
    ['only at its end, after a string with "endobj"', 2, '/Lang (endobj)'],
  ])('is not parsed when it differs from the first %s', async (_, tree, start) => {
    const { inspectionRebuildScan } = await vi.importActual<typeof Inspection>('pdf-internals-viewer/inspection');

    scan.mockImplementation(inspectionRebuildScan);
    readIndirect.mockClear();

    const names = `/Names [ ${'(name) '.repeat(MAX_REBUILT_NODE_BYTES / 7)}]`;
    const last = `1 0 obj\n<< /Type /Catalog ${start} /Pages ${tree} 0 R ${names} /Version /1.7 >>\nendobj\n`;
    const build = (tail: string) => {
      return xrefSectionsPdf({
        sections: [
          {
            objects: [
              ['catalogue', 1, `<< /Type /Catalog ${start} /Pages 2 0 R ${names} >>`],
              ['tree', 2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
              ['page', 3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>'],
            ],
            table: { 1: 'catalogue', 2: 'tree', 3: 'page' },
          },
          { objects: [], stream: { id: 20, keys: '/Size 60 /W 1 0 R', rows: {} }, table: {} },
        ],
        tail,
      }) as { bytes: Uint8Array };
    };

    const { bytes: file } = build('');
    // Readers look for the last startxref near the end of the file.
    const startxref = /startxref\s+\d+\s+%%EOF\s*$/.exec(new TextDecoder().decode(file))?.[0];
    const { bytes } = build(`${last}${startxref}`);
    const document = await new PdfInspector().open(bytes, 'large.pdf');

    expect(document.pdfiumRebuild).toMatchObject({ keptCopy: 1, reason: 'xrefstm-rebuild' });
    expect(
      readIndirect.mock.calls.filter(([part, offset]) => {
        return offset === file.length && part.length - offset > MAX_REBUILT_NODE_BYTES;
      })
    ).toHaveLength(0);
  });
});

it('looks for every reference to a packed catalogue and the object it leads to in one pass over the file', async () => {
  const { inspectionRebuildScan } = await vi.importActual<typeof Inspection>('pdf-internals-viewer/inspection');

  scan.mockImplementation(inspectionRebuildScan);
  referencedNumbers.mockClear();

  const keys = '/Size 60 /W [1 4 2]';

  const catalogueWith = (tree: number) => {
    return `<< /Type /Catalog /Pages ${tree} 0 R >>`;
  };

  const { bytes } = xrefSectionsPdf({
    sections: [
      {
        format: 'stream',
        objects: [
          ['tree', 2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
          ['page', 3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>'],
          ['one', 1, '9 0 R'],
          ['nine', 9, catalogueWith(2)],
          ['first', 30, [[1, '9 0 R']]],
          ['second', 31, [[9, catalogueWith(2)]]],
        ],
        stream: { id: 21, keys, rows: { 1: 'first.1', 2: 'tree', 3: 'page', 9: 'second.9', 30: 'first', 31: 'second' } },
      },
      {
        objects: [
          ['newerSecond', 31, [[9, catalogueWith(6)]]],
          ['newerFirst', 30, [[1, ' 9 0 R']]],
        ],
        stream: { id: 20, keys: '/Size 60 /W [1 4]', rows: {} },
        table: {},
      },
    ],
  }) as { bytes: Uint8Array };

  await new PdfInspector().open(bytes, 'packed.pdf');

  const searches = referencedNumbers.mock.calls.filter(([read]) => {
    return read.length === bytes.length;
  });

  expect(
    searches.map(([, objectNumbers]) => {
      return [...objectNumbers].toSorted();
    })
  ).toEqual([[1, 30, 31, 9]]);
});

describe('a kept catalogue packed in an object stream that the inspector does not index', () => {
  const keptBytes = limits.keptStreamBytes;

  beforeEach(async () => {
    const { inspectionRebuildScan } = await vi.importActual<typeof Inspection>('pdf-internals-viewer/inspection');

    limits.keptStreamBytes = keptBytes;
    scan.mockReset();
    scan.mockImplementation(inspectionRebuildScan);
  });

  /** PDFium reads the /XRefStm stream, which has no /Size, and the inspector leaves it out. */
  const inspect = async (streams: Record<string, [number, string][]>, tail = '') => {
    const objects = Object.entries(streams).map(([name, packed], index) => {
      return [name, 12 + index, packed];
    });
    const rows = Object.entries(streams).flatMap(([name, packed], index) => {
      return [
        [12 + index, name],
        ...packed.map(([id]) => {
          return [id, `${name}.${id}`];
        }),
      ];
    });
    const { bytes: file } = xrefSectionsPdf({
      sections: [
        {
          objects: [
            ['tree', 2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
            ['page', 3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>'],
            ['catalogue', 1, '<< /Type /Catalog /Pages 2 0 R >>'],
            ...objects,
          ],
          table: { 1: 'catalogue', 2: 'tree', 3: 'page' },
        },
        { objects: [], stream: { id: 20, keys: '/W [1 4 2]', rows: Object.fromEntries(rows) }, table: {} },
      ],
    }) as { bytes: Uint8Array };
    // The parser only looks for the last startxref near the end of the file.
    const [end] = /startxref\n\d+\n%%EOF\n$/.exec(Buffer.from(file).toString('latin1')) ?? [];
    const bytes = new Uint8Array(Buffer.concat([file, Buffer.from(tail && `${tail}${end}`)]));
    const before = inspectionDecodeAttemptCount();
    const { pdfiumRebuild, warnings } = await new PdfInspector().open(bytes, 'packed.pdf');

    return { decoded: inspectionDecodeAttemptCount() - before, pdfiumRebuild, warnings: warnings.join('\n') };
  };

  // The inspector reads the entries of the cross-reference stream, and the syntax check reads it once more.
  const OTHER_DECODES = 2;

  it('is read with one decode of the stream and one scan of the file', async () => {
    const { decoded, pdfiumRebuild } = await inspect({
      packed: [
        [1, '9 0 R'],
        [9, '42'],
      ],
    });

    expect(pdfiumRebuild).toMatchObject({ reason: 'unparsed-root', unusableCatalogue: 'certain' });
    expect(scan).toHaveBeenCalledTimes(1);
    expect(decoded).toBe(1 + OTHER_DECODES);
  });

  it('is read with one decode of each stream when it refers to an object in another', async () => {
    const { decoded, pdfiumRebuild } = await inspect({ one: [[1, '9 0 R']], two: [[9, '42']] });

    expect(pdfiumRebuild).toMatchObject({ unusableCatalogue: 'certain' });
    expect(scan).toHaveBeenCalledTimes(1);
    expect(decoded).toBe(2 + OTHER_DECODES);
  });

  it('is read with one decode of each stream when the last trailer names an object in a third', async () => {
    const { decoded, pdfiumRebuild } = await inspect(
      { one: [[1, '9 0 R']], three: [[8, '[ 1 ]']], two: [[9, '42']] },
      'trailer\n<< /Root 8 0 R >>\n'
    );

    expect(pdfiumRebuild).toMatchObject({ unusableCatalogue: 'possible' });
    expect(scan).toHaveBeenCalledTimes(1);
    expect(decoded).toBeLessThanOrEqual(3 + OTHER_DECODES);
  });

  describe('whose streams take too much memory to keep', () => {
    beforeEach(() => {
      limits.keptStreamBytes = 1;
    });

    it('gives no certain result when another read would be needed', async () => {
      const { decoded, pdfiumRebuild } = await inspect({ one: [[1, '9 0 R']], two: [[9, '42']] });

      expect(pdfiumRebuild).toMatchObject({ limited: true });
      expect(pdfiumRebuild).not.toHaveProperty('unusableCatalogue');
      expect(decoded).toBeLessThanOrEqual(2 + OTHER_DECODES);
    });

    it('still lets the scan and the syntax check read each stream', async () => {
      const { decoded, pdfiumRebuild } = await inspect({ one: [[1, '42']], two: [[9, '42']] });

      expect(pdfiumRebuild).toMatchObject({ unusableCatalogue: 'certain' });
      expect(scan).toHaveBeenCalledTimes(1);
      // The first read of the catalogue, and one of each stream for the scan and for the syntax check.
      expect(decoded).toBeLessThanOrEqual(5 + OTHER_DECODES);
    });
  });

  it('stops the scan of a file with too much syntax to check, as nothing would be certain', async () => {
    const { decoded, pdfiumRebuild, warnings } = await inspect(
      { one: [[1, '9 0 R']], two: [[9, '42']] },
      `7 0 obj [ ${'1 '.repeat(4_300_000)}] endobj\n`
    );

    expect(pdfiumRebuild).toMatchObject({ limited: true, unusableCatalogue: 'possible' });
    expect(warnings).toContain('checking the syntax of the file takes more than the inspection limits allow');
    expect(scan).toHaveBeenCalledTimes(1);
    expect(scan).toHaveReturnedWith(null);
    expect(decoded).toBeLessThanOrEqual(2 + OTHER_DECODES);
  });

  it('gives no certain result when it is a reference that takes too long to read', async () => {
    const { pdfiumRebuild } = await inspect({ one: [[1, `9${' '.repeat(300_000)}0 R`]], two: [[9, '<< /Type /Catalog /Pages 2 0 R >>']] });

    expect(pdfiumRebuild).toMatchObject({ limited: true });
    expect(pdfiumRebuild).not.toHaveProperty('unusableCatalogue');
  });

  it.each([
    ['the object it refers to', '9 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n'],
    ['another catalogue', '8 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\ntrailer\n<< /Root 8 0 R >>\n'],
  ])('does not count the data of a stream that is not indexed when the scan finds %s', async (_, tail) => {
    const image = `7 0 obj << /Type /XObject /Length 10000000 >>\nstream\n${'x'.repeat(10_000_000)}\nendstream\nendobj\n`;
    const small = await inspect({ packed: [[1, '9 0 R']] }, tail);
    const large = await inspect({ packed: [[1, '9 0 R']] }, `${image}${tail}`);

    expect(large.pdfiumRebuild).toEqual(small.pdfiumRebuild);
    expect(large.warnings).not.toContain('takes more than the inspection limits allow');
    expect(scan).toHaveBeenCalledTimes(2);
    expect(scan).not.toHaveReturnedWith(null);
  });

  it('gives no certain result when it refers to a very long packed object', async () => {
    const { pdfiumRebuild } = await inspect({
      packed: [
        [1, '9 0 R'],
        [9, `[ ${'1 '.repeat(200_000)}]`],
      ],
    });

    expect(pdfiumRebuild).toMatchObject({ limited: true });
    expect(pdfiumRebuild).not.toHaveProperty('unusableCatalogue');
  });
});

describe('the comparison after a rebuild scan', () => {
  it('reads an object that many entries point at once', async () => {
    const { inspectionRebuildScan } = await vi.importActual<typeof Inspection>('pdf-internals-viewer/inspection');

    scan.mockReset();
    scan.mockImplementation(inspectionRebuildScan);

    const numbers = Array.from({ length: 50 }, (_, index) => {
      return 100 + index;
    });
    const readsWith = async (shared: number[]) => {
      const { bytes, offsets } = keptObjectPdf({
        sections: [
          {
            entries: { 1: 'kept', 9: 'number' },
            format: 'table',
            objects: [
              ['kept', 1, '9 0 R', 1],
              ['number', 9, '42'],
            ],
          },
          {
            entries: {
              1: 'catalogue',
              ...Object.fromEntries(
                shared.map((number) => {
                  return [number, 'shared'];
                })
              ),
            },
            format: 'table',
            objects: [
              ['shared', 100, '[ 1 2 3 ]'],
              ...numbers.map((number) => {
                return [`own ${number}`, number, '1'];
              }),
            ],
          },
        ],
      }) as { bytes: Uint8Array; offsets: Record<string, number> };

      readIndirect.mockClear();
      await new PdfInspector().open(bytes, 'shared.pdf');

      return readIndirect.mock.calls.filter(([, offset]) => {
        return offset === offsets.shared;
      }).length;
    };

    const once = await readsWith(numbers.slice(0, 1));

    expect(scan).toHaveBeenCalled();
    expect(await readsWith(numbers)).toBe(once);
  });
});

describe('copies of stream objects that overlap', () => {
  /**
   * Listed stream objects whose /Length runs to the end of the last one, and an unlisted copy of them all. The scan goes by the
   * first endstream in the copy, so it finds every object there.
   */
  const overlapping = (count: number, padding: number) => {
    let nested = `${'x'.repeat(padding)}\nendstream`;
    const starts: number[] = [];

    for (let number = 100 + count - 1; number >= 100; number--) {
      const own = '\nendstream endobj\n';
      const length = own.length + nested.length - '\nendstream'.length;

      nested = `${number === 100 ? '' : `${number} 0 obj\n`}<< /Length ${length} >>\nstream\n${own}${nested}`;
      starts.unshift(nested.length);
    }

    const { bytes, offsets } = keptObjectPdf({
      sections: [
        {
          entries: { 1: 'kept', 9: 'number' },
          format: 'table',
          objects: [
            ['kept', 1, '9 0 R', 1],
            ['number', 9, '42'],
          ],
        },
        {
          entries: {
            1: 'catalogue',
            ...Object.fromEntries(
              starts.map((_, index) => {
                return [100 + index, 'outer'];
              })
            ),
          },
          format: 'table',
          objects: [
            ['outer', 100, nested],
            ['copy', 100, nested],
          ],
        },
      ],
      tail: '8 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\ntrailer\n<< /Root 8 0 R >>\n',
    }) as { bytes: Uint8Array; offsets: Record<string, number> };

    let index = 0;

    const text = Buffer.from(bytes)
      .toString('latin1')
      .replaceAll(`${String(offsets.outer).padStart(10, '0')} 00000 n`, () => {
        const inside = index === 0 ? 0 : '100 0 obj\n'.length + nested.length - starts[index];

        index++;

        return `${String(offsets.outer + inside).padStart(10, '0')} 00000 n`;
      });

    return new Uint8Array(Buffer.from(text, 'latin1'));
  };

  it.each([
    ['are all compared while that takes no more bytes than the file has', 2, 100, undefined],
    ['are compared up to as many bytes as the file has', 20, 10_000, true],
  ])('%s', async (_, count, padding, limited) => {
    const { inspectionRebuildScan } = await vi.importActual<typeof Inspection>('pdf-internals-viewer/inspection');

    scan.mockReset();
    scan.mockImplementation(inspectionRebuildScan);

    const { warnings } = await new PdfInspector().open(overlapping(count, padding), 'overlap.pdf');

    expect(scan).toHaveBeenCalled();
    expect(scan.mock.results[0].value.entries(new Set([101])).get(101)).toMatchObject({ type: 'uncompressed' });
    expect(warnings.join('\n').includes('compared as many bytes as the file has') || undefined).toBe(limited);
  });
});

describe('a rebuild scan for a kept catalogue copy that is a reference', () => {
  const pages = [
    ['tree', 2, letterTree],
    ['number', 9, '42'],
  ];

  // PDFium drops the older entries then, and only a copy with a higher generation makes the check go on without one.
  it.each([
    ['has a limit when the first entry of the oldest table is wrong', 0, [8 * 1024 * 1024]],
    ['has none there when the check of a copy with a higher generation scans the file anyway', 1, [undefined]],
  ])('%s', async (_, generation, steps) => {
    const { inspectionRebuildScan } = await vi.importActual<typeof Inspection>('pdf-internals-viewer/inspection');

    scan.mockReset();

    scan.mockImplementation((...[bytes, ranges, objectStream, limit]: Parameters<typeof inspectionRebuildScan>) => {
      return limit.steps === undefined ? inspectionRebuildScan(bytes, ranges, objectStream, limit) : null;
    });

    await open([
      { entries: { 1: ['tree', 0], 2: 'tree', 9: 'number' }, format: 'table', objects: pages },
      { entries: { 1: 'kept' }, format: 'table', objects: [['kept', 1, '9 0 R', generation]] },
      { entries: { 1: generation ? 'catalogue' : 'free' }, format: 'table' },
    ]);

    expect(
      scan.mock.calls.map(([, , , limit]) => {
        return (limit as { steps?: number }).steps;
      })
    ).toEqual(steps);
  });

  it.each([
    ['is not parsed when it differs', '[ 1 2 3 4 ]', 0],
    ['is parsed when it has the same bytes', '[ 1 2 3 ]', 1],
  ])('finds a copy of another object, which %s', async (_, copy, reads) => {
    const { inspectionRebuildScan } = await vi.importActual<typeof Inspection>('pdf-internals-viewer/inspection');

    scan.mockReset();
    scan.mockImplementation(inspectionRebuildScan);

    const { bytes, offsets } = keptObjectPdf({
      sections: [
        {
          entries: { 1: 'kept', 9: 'number' },
          format: 'table',
          objects: [
            ['kept', 1, '9 0 R', 1],
            ['number', 9, '42'],
          ],
        },
        {
          entries: { 1: 'catalogue', 100: 'listed' },
          format: 'table',
          objects: [
            ['listed', 100, '[ 1 2 3 ]'],
            ['later', 100, copy],
          ],
        },
      ],
    }) as { bytes: Uint8Array; offsets: Record<string, number> };

    readIndirect.mockClear();
    await new PdfInspector().open(bytes, 'copies.pdf');

    expect(scan).toHaveBeenCalled();
    expect(
      readIndirect.mock.calls.filter(([, offset]) => {
        return offset === offsets.later;
      })
    ).toHaveLength(reads);
  });
});

describe('the streams a rebuild scan parses', () => {
  it.each([
    ['none for another type', '/Type /XObject', 0],
    ['none for a dictionary without a type', '/Length2 5', 0],
    ['none for another type with an escaped character', '/Type /XO#62ject', 0],
    ['none for another key with that name', '/Kind /ObjStm', 0],
    ['an object stream', '/Type /ObjStm /N 1 /First 4', 1],
    ['an object stream whose type has an escaped character', '/Type /Obj#53tm /N 1 /First 4', 1],
  ])('are %s', async (_, keys, count) => {
    const { inspectionReadIndirect, inspectionRebuildScan } = await vi.importActual<typeof Inspection>('pdf-internals-viewer/inspection');
    const bytes = new Uint8Array(
      Buffer.from(`%PDF-1.7\n5 0 obj\n<< ${keys} /Length 6 >>\nstream\n7 0 42\nendstream\nendobj\n6 0 obj 1 endobj\n`)
    );
    const objectStream = vi.fn((_number: number, offset: number) => {
      return inspectionReadIndirect(bytes, offset).value as ReturnType<NonNullable<Parameters<typeof inspectionRebuildScan>[2]>>;
    });
    const { entries, limited } = inspectionRebuildScan(bytes, [], objectStream, { decodedBytes: 100, headers: 10, objectStreams: 10 });

    expect(limited).toEqual([]);
    expect(objectStream).toHaveBeenCalledTimes(count);
    expect([...entries(new Set([6, 7])).keys()]).toEqual(count ? [7, 6] : [6]);
    // Other numbers can be asked for later, without another scan.
    expect(entries(new Set([5])).get(5)).toEqual({ generation: 0, offset: 9, type: 'uncompressed' });
  });
});

describe('the number of an object stream', () => {
  it.each([
    ['is kept from packed objects when PDFium takes an object from the stream', 0, { offset: expect.any(Number), type: 'uncompressed' }],
    ['is given to a packed object when it takes none', 1, { indexInStream: 0, streamObjNum: 11, type: 'compressed' }],
    ['is given to the first object of that stream', 0, { indexInStream: 0, streamObjNum: 12, type: 'compressed' }, 12],
  ])('%s', async (_, generation, entry, member = 30) => {
    const { inspectionReadIndirect, inspectionRebuildScan } = await vi.importActual<typeof Inspection>('pdf-internals-viewer/inspection');
    const packed = (number: number, member: number) => {
      return `${number} 0 obj << /Type /ObjStm /N 1 /First 5 /Length 7 >>\nstream\n${member} 0 42\nendstream endobj\n`;
    };

    // PDFium leaves an object with a higher generation as it is.
    const bytes = new Uint8Array(Buffer.from(`30 ${generation} obj 1 endobj\n${packed(12, member)}${packed(11, 12)}`));

    const objectStream = (_number: number, offset: number) => {
      return inspectionReadIndirect(bytes, offset).value as ReturnType<NonNullable<Parameters<typeof inspectionRebuildScan>[2]>>;
    };

    const { entries } = inspectionRebuildScan(bytes, [], objectStream, { decodedBytes: 100, headers: 10, objectStreams: 10 }) ?? {};

    expect(entries?.(new Set([12])).get(12)).toMatchObject(entry);
  });
});

describe('the steps of a rebuild scan', () => {
  const stepsFor = async (text: string) => {
    const { inspectionReadIndirect, inspectionRebuildScan } = await vi.importActual<typeof Inspection>('pdf-internals-viewer/inspection');
    const bytes = new Uint8Array(Buffer.from(text, 'latin1'));
    const finishes = (steps?: number) => {
      const objectStream = (_number: number, offset: number) => {
        return inspectionReadIndirect(bytes, offset).value as ReturnType<NonNullable<Parameters<typeof inspectionRebuildScan>[2]>>;
      };

      return inspectionRebuildScan(bytes, [], objectStream, { decodedBytes: 100_000, headers: 10, objectStreams: 10, steps }) !== null;
    };

    let low = 0;
    let high = 1_000_000;

    while (low < high) {
      const middle = Math.floor((low + high) / 2);

      if (finishes(middle)) {
        high = middle;
      } else {
        low = middle + 1;
      }
    }

    expect(finishes()).toBe(true);

    return low;
  };

  const stream = (keys: string, data: string) => {
    return `5 0 obj << ${keys} /Length ${data.length} >>\nstream\n${data}\nendstream endobj\ntrailer << /Root 1 0 R >>\n`;
  };

  const PACKED = '/Type /ObjStm /N 1 /First 4';

  it('include every byte outside stream data', async () => {
    expect(await stepsFor(`6 0 obj [ ${'1 '.repeat(10_000)}] endobj\n`)).toBeGreaterThanOrEqual(20_000);
  });

  it('leave out the data of a stream that holds no objects', async () => {
    expect(await stepsFor(stream('/Type /XObject', 'x'.repeat(50_000)))).toBeLessThan(200);
  });

  it('include the data and the dictionary of an object stream several times', async () => {
    const few = await stepsFor(stream(PACKED, `7 0 42${' '.repeat(100)}`));
    const data = await stepsFor(stream(PACKED, `7 0 42${' '.repeat(10_100)}`));
    const dictionary = await stepsFor(stream(`${PACKED} /X [ ${'1 '.repeat(5000)}]`, `7 0 42${' '.repeat(100)}`));

    expect(data - few).toBeGreaterThanOrEqual(8 * 10_000 - few);
    expect(dictionary).toBeGreaterThanOrEqual(8 * 10_000);
  });

  it('include what a compressed object stream inflates to, and its index several times', async () => {
    const packed = (index: string, padding: number) => {
      const data = deflateSync(Buffer.from(`${index}42${' '.repeat(padding)}`)).toString('latin1');

      return stream(`/Type /ObjStm /N ${index.length / 4} /First ${index.length} /Filter /FlateDecode`, data);
    };

    expect(await stepsFor(packed('7 0 ', 100_000))).toBeGreaterThanOrEqual(100_000);
    expect(await stepsFor(packed('7 0 ', 100_000))).toBeLessThan(110_000);
    expect(await stepsFor(packed('7 0 '.repeat(5000), 0))).toBeGreaterThanOrEqual(9 * 20_000);
  });

  it('never go down for a negative /First', async () => {
    const packed = (first: number) => {
      return stepsFor(stream(`/Type /ObjStm /N 0 /First ${first}`, ' '.repeat(10_000)));
    };

    expect(await packed(-99_999_999)).toBeGreaterThan(await packed(0));
  });

  it('include each stream decoded, however short', async () => {
    expect(await stepsFor(stream(PACKED, '7 0 42').repeat(5))).toBeGreaterThanOrEqual(5 * 2000);
  });

  it.each([
    ['several filters', '/Filter [ /FlateDecode /FlateDecode ]', 2],
    ['a predictor', '/Filter /FlateDecode /DecodeParms << /Predictor 12 /Columns 1 >>', 1],
  ])('leave out an object stream with %s, but not the next one', async (_, keys, times) => {
    const { inspectionReadIndirect, inspectionRebuildScan } = await vi.importActual<typeof Inspection>('pdf-internals-viewer/inspection');
    let data = Buffer.from('7 0 42');

    for (let time = 0; time < times; time++) {
      data = deflateSync(data) as typeof data;
    }

    const next = stream(PACKED, '8 0 42').replace('5 0 obj', '6 0 obj');
    const bytes = new Uint8Array(Buffer.from(stream(`${PACKED} ${keys}`, data.toString('latin1')) + next, 'latin1'));
    const objectStream = (_number: number, offset: number) => {
      return inspectionReadIndirect(bytes, offset).value as ReturnType<NonNullable<Parameters<typeof inspectionRebuildScan>[2]>>;
    };

    const decodes = inspectionDecodeAttemptCount();
    const limits = { decodedBytes: 100_000, headers: 10, objectStreams: 10, steps: 1_000_000 };

    const result = inspectionRebuildScan(bytes, [], objectStream, limits);

    expect(result?.limited).toEqual(['filters']);
    expect([...(result?.entries(new Set([7, 8])).keys() ?? [])]).toEqual([8]);
    expect(inspectionDecodeAttemptCount()).toBe(decodes + 1);
  });

  it('include the trailers read to find the last one with a /Root', async () => {
    const trailer = `trailer << /X [ ${'1 '.repeat(5000)}] >>\n`;

    expect(await stepsFor(stream('/Type /XObject', 'x') + trailer)).toBeGreaterThanOrEqual(8 * 10_000);
  });

  it('count a stream dictionary once unless it can have a /Root', async () => {
    const after = (keys: string) => {
      return stepsFor(`${stream('/Type /XObject', 'x')}6 0 obj << ${keys} /X [ ${'1 '.repeat(5000)}] >>\nstream\nx\nendstream endobj\n`);
    };

    expect(await after('/Type /XObject')).toBeLessThan(11_000);
    expect(await after('/Type /XRef /Root 1 0 R')).toBeGreaterThanOrEqual(8 * 10_000);
  });
});
