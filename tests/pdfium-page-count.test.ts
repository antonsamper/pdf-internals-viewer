import { deflateSync } from 'node:zlib';
import { inspectionPdfiumSafePageLevels } from 'pdf-internals-viewer/inspection';
import { describe, expect, it } from 'vitest';

// @ts-expect-error Node ESM fixture generators have no declaration file.
import { hybridLayoutPdf } from '../scripts/fixtures/action-fixtures.mjs';
// @ts-expect-error Node ESM fixture generators have no declaration file.
import { ENCRYPT_TRAILER, ENCRYPT_TRAILER_256, encryptBody } from '../scripts/fixtures/encrypt-fixture.mjs';
import { documentActions } from '../src/lib/pdf/document-actions';
import { PdfInspector } from '../src/lib/pdf/inspector';
import { documentIssues } from '../src/lib/pdf/issues';
import { MAX_PAGE_TREE_ENTRIES, MAX_REBUILT_NODES } from '../src/lib/pdf/limits';
import { LINEAR_GROWTH, growth } from './growth';

// The expectations follow what PDFium (@embedpdf/engine) does with each fixture. It counts the pages when it opens a file. When it
// counts none, or 1,048,575 or more, it rebuilds the cross-references by scanning the file, keeps the objects it has read by then, and
// takes the last copy of the others.

/** An object's number, its body, and a generation other than 0. */
type Copy = [number: number, body: string, generation?: number];

interface Section {
  objects?: Copy[];
  /** Copies written after the listed objects, without an entry. */
  unlisted?: Copy[];
  /** Object numbers and generations of free entries. */
  free?: [number, number][];
  /** Object numbers in an object stream, with that stream's number and their place in it. It makes the section a stream. */
  packed?: [number, number, number][];
  /** Object numbers whose entries, with a generation, lead to another listed object. */
  misled?: [number, number, number][];
}

interface Layout {
  /** Text before the header, which offsets leave out unless they are `fromStart`. */
  prefix?: string;
  fromStart?: boolean;
  tail?: string;
  trailer?: string;
}

const pad = (value: number, length: number) => {
  return String(value).padStart(length, '0');
};

const objectText = ([number, body, generation = 0]: Copy) => {
  return `${number} ${generation} obj\n${body}\nendobj\n`;
};

const streamBody = (dictionary: string, data: string, length = String(data.length)) => {
  return `<< ${dictionary} /Length ${length} >>\nstream\n${data}\nendstream`;
};

/** An object stream that holds the objects in this order. */
const objectStream = (objects: Copy[], length?: string) => {
  let data = '';

  const header = objects
    .map(([number, body]) => {
      const at = data.length;

      data += `${body}\n`;

      return `${number} ${at}`;
    })
    .join(' ');

  return streamBody(`/Type /ObjStm /N ${objects.length} /First ${header.length + 1}`, `${header} ${data}`, length);
};

type Row = [type: number, value: number, last: number];

const tableText = (rows: Map<number, Row>, trailer: string) => {
  const lines = [...rows].map(([number, [type, value, generation]]) => {
    return `${number} 1\n${pad(value, 10)} ${pad(generation, 5)} ${type ? 'n' : 'f'} \n`;
  });

  return `xref\n${lines.join('')}trailer\n<< ${trailer} >>\n`;
};

const streamText = (number: number, rows: Map<number, Row>, trailer: string) => {
  const data = [...rows.values()]
    .map(([type, value, last]) => {
      return String.fromCodePoint(type, value >> 16, (value >> 8) & 255, value & 255, last >> 8, last & 255);
    })
    .join('');
  const index = [...rows.keys()]
    .map((id) => {
      return `${id} 1`;
    })
    .join(' ');

  return objectText([number, streamBody(`/Type /XRef /W [1 3 2] /Index [${index}] ${trailer}`, data)]);
};

/** A section's entries for free and packed objects. */
const otherRows = ({ free = [], packed = [] }: Section, isFirst: boolean) => {
  return new Map<number, Row>([
    ...(isFirst ? [[0, [0, 0, 65_535]] as const] : []),
    ...free.map(([number, generation]) => {
      return [number, [0, 0, generation]] as const;
    }),
    ...packed.map(([number, stream, place]) => {
      return [number, [2, stream, place]] as const;
    }),
  ] as [number, Row][]);
};

const mislead = (rows: Map<number, Row>, { misled = [] }: Section) => {
  for (const [number, other, generation] of misled) {
    rows.set(number, [1, rows.get(other)?.[1] ?? 0, generation]);
  }
};

/** A file with these sections, oldest first, where object 1 is the catalogue and object 5 the /Info dictionary. */
const updatedPdf = (sections: Section[], { fromStart, prefix = '', tail = '', trailer = '' }: Layout = {}) => {
  let text = `${prefix}%PDF-1.7\n`;
  let previous: number | undefined;

  const position = () => {
    return text.length - (fromStart ? 0 : prefix.length);
  };

  sections.forEach((section, index) => {
    const { objects = [], unlisted = [] } = section;
    const rows = otherRows(section, index === 0);

    for (const object of objects) {
      rows.set(object[0], [1, position(), object[2] ?? 0]);
      text += objectText(object);
    }

    mislead(rows, section);

    text += unlisted.map(objectText).join('');

    const start = position();
    const keys = `/Size 200000 /Root 1 0 R /Info 5 0 R ${trailer}${previous === undefined ? '' : ` /Prev ${previous}`}`;

    if (section.packed) {
      rows.set(90 + index, [1, start, 0]);
    }

    text += section.packed ? streamText(90 + index, rows, keys) : tableText(rows, keys);
    text += `startxref\n${start}\n%%EOF\n`;
    previous = start;
  });

  return Buffer.from(text + tail, 'latin1');
};

const CATALOGUE = '<< /Type /Catalog /Pages 2 0 R >>';
const PAGE = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] >>';
const INFO: Copy = [5, '<< /Title (Listed) >>'];
const LATER_INFO: Copy = [5, '<< /Title (Later) >>'];

/** A page tree root with these entries. */
const node = (entries: string) => {
  return `<< /Type /Pages ${entries} >>`;
};

/** A catalogue, a page tree root with these entries, /Info and `others`. */
const tree = (root: string, others: Copy[] = []): Copy[] => {
  return [[1, CATALOGUE], [2, node(root)], INFO, ...others];
};

/** A tree without a page. */
const EMPTY = tree('/Kids []');
/** A tree whose count reaches the limit, with one page. */
const HIGH = tree('/Kids [3 0 R 4 0 R]', [
  [3, PAGE],
  [4, node('/Kids [3 0 R] /Count 1048574')],
]);

/** The same object with a space after its opening bracket, for a later copy that differs in nothing else. A number stays as it is. */
const again = ([number, body, generation]: Copy): Copy => {
  const bracket = ['<<', '['].find((opening) => {
    return body.startsWith(opening);
  });
  const spaced = bracket ? `${bracket} ${body.slice(bracket.length)}` : body;

  return [number, spaced, ...(generation === undefined ? ([] as const) : ([generation] as const))];
};

const inspect = async (sections: Section[], layout?: Layout) => {
  const bytes = updatedPdf(sections, layout);
  const document = await new PdfInspector().open(new Uint8Array(bytes), 'count.pdf');

  return { document, text: bytes.toString('latin1') };
};

const rebuildReports = (warnings: string[]) => {
  return warnings.filter((warning) => {
    return /PDFium rebuild:|PDFium reads (?:a different|an|no) /.test(warning);
  });
};

/** The numbers of the objects Issues says PDFium reads differently, and what it says about the check itself. */
const listed = async (sections: Section[], layout?: Layout) => {
  const { document } = await inspect(sections, layout);

  return rebuildReports(document.warnings).flatMap((warning) => {
    const objectNumber = /^Object (\d+) /.exec(warning)?.[1];

    return warning.includes(FINDS_NO_PAGE) || warning.includes(STILL_TOO_MANY) ? [] : [objectNumber ? Number(objectNumber) : warning];
  });
};

const FINDS_NO_PAGE = 'PDFium finds no page after it rebuilds the cross-references, and opens the file without pages';
const STILL_TOO_MANY = 'PDFium still counts too many pages after it rebuilds the cross-references, and opens the file without pages';
const NO_PAGES = 'PDFium counts no pages, so it rebuilds the cross-references by scanning the file';
const TOO_MANY =
  "PDFium's own count of the pages reaches 1,048,575, which is too many for it, so it rebuilds the cross-references by scanning the file";

describe('a rebuild that follows the page count', () => {
  it.each([
    [
      'no-pages',
      NO_PAGES,
      EMPTY,
      [`PDFium rebuild: ${FINDS_NO_PAGE}. ${NO_PAGES}. The catalogue is object 1 0, but the page tree it leads to has no page.`],
      'Chrome finds no pages',
    ],
    ['page-limit', TOO_MANY, HIGH, [`PDFium rebuild: ${STILL_TOO_MANY}. ${TOO_MANY}.`], 'Page count too high for Chrome'],
  ])('lists the objects PDFium reads differently: %s', async (reason, cause, objects, others, title) => {
    const { document, text } = await inspect([{ objects, unlisted: [LATER_INFO] }]);
    const evidence = `Object 5 0: PDFium reads a different object for this number. ${cause} and takes the last copy, at offset ${text.lastIndexOf('5 0 obj')}. The inspector uses the cross-reference entry, offset ${text.indexOf('5 0 obj')}.`;

    expect(document.pdfiumRebuild).toMatchObject({ reason });
    expect(rebuildReports(document.warnings)).toEqual([...others, evidence]);
    expect(documentIssues(document)).toContainEqual(expect.objectContaining({ evidence, title: 'Chrome reads some objects differently' }));
    expect(documentIssues(document)).toContainEqual(expect.objectContaining({ evidence: others[0], title }));
  });

  it.each([
    [NO_PAGES, EMPTY, 'It then finds no page, and opens the file without pages.'],
    [
      "PDFium's own count of the pages is too high for it to open them, so it rebuilds the cross-references by scanning the file",
      HIGH,
      'Its count is still too high after that, so it opens the file without pages.',
    ],
  ])('says so in Actions: %s', async (cause, objects, result) => {
    const { document } = await inspect([{ objects, unlisted: [LATER_INFO] }]);
    const byId = new Map(
      document.objects.map((object) => {
        return [object.id, object];
      })
    );

    expect(documentActions(document, byId).notes.join('\n')).toContain(
      `${cause} and reads a different object for object number 5. ${result}`
    );
  });

  const settings = /^\/Encrypt (<<.*>>) (\/ID .*)$/.exec(ENCRYPT_TRAILER_256 as string);
  const encryption: Copy = [30, settings?.[1].replace('/Length 256', '/Length 31 0 R') ?? ''];
  const encryptionLayout = { trailer: `/Encrypt 30 0 R ${settings?.[2]}` };
  const encrypted = (objects: Copy[]) => {
    return objects.map(([number, body]): Copy => {
      return [number, encryptBody(number, 0, body, { algorithm: 'AES-256' }) as string];
    });
  };

  const counted: Copy[] = tree('/Count 6 0 R /Kids 7 0 R', [
    [4, node('/Kids []')],
    [6, '0'],
    [7, '[4 0 R]'],
  ]);

  it.each<[string, number[], Section[], Layout?]>([
    [
      'a tree without a page, but not the objects PDFium read to count',
      [5],
      [{ objects: counted, unlisted: [...counted.map(again), [2, PAGE], [3, PAGE], [6, '1'], [7, '[3 0 R]'], LATER_INFO] }],
    ],
    [
      'a tree that reaches the limit, but not the objects PDFium read to count',
      [5],
      [{ objects: HIGH, unlisted: [[2, node('/Kids []')], again([3, PAGE]), [4, PAGE], LATER_INFO] }],
    ],
    [
      'a kid after the one that reaches the limit, which PDFium has not read',
      [6],
      [{ objects: tree('/Kids [3 0 R 4 0 R 6 0 R]', [...HIGH.slice(3), [6, PAGE]]), unlisted: [again([6, PAGE])] }],
    ],
    ['a kid the entries leave out', [9], [{ objects: tree('/Kids [9 0 R]'), unlisted: [[9, PAGE]] }]],
    ['a kid a later section marks free', [9], [{ objects: tree('/Kids [9 0 R]', [[9, PAGE]]) }, { free: [[9, 1]] }]],
    [
      'a kid whose entry leads to another object',
      [5, 9],
      [{ misled: [[9, 5, 0]], objects: tree('/Kids [9 0 R]', [[9, PAGE]]), unlisted: [LATER_INFO] }],
    ],
    ['a tree with a /Count too high for PDFium to trust', [5], [{ objects: tree('/Count 1048576 /Kids []'), unlisted: [LATER_INFO] }]],
    ['a page tree root the entries leave out', [2], [{ objects: [[1, CATALOGUE], INFO], unlisted: [[2, node('/Kids []')]] }]],
    [
      'a catalogue whose entry leads to another object',
      [1, 5],
      [{ objects: tree('/Kids [3 0 R]', [[3, PAGE]]) }, { misled: [[1, 6, 0]], objects: [[6, '<< >>']], unlisted: [LATER_INFO] }],
    ],
    [
      'a catalogue in an object stream whose entry leads to another object, and that stream',
      [1, 5, 10],
      [
        { objects: [...tree('/Kids [3 0 R]', [[3, PAGE]]).slice(1), [10, objectStream([[1, CATALOGUE]])]], packed: [[1, 10, 0]] },
        { misled: [[10, 6, 0]], objects: [[6, '<< >>']], packed: [], unlisted: [LATER_INFO] },
      ],
    ],
    [
      'a catalogue in an encrypted object stream whose entry leads to another object, which the inspector does not decrypt, so the list may be incomplete',
      [1, 5, 80, expect.stringContaining('is incomplete')],
      [
        {
          objects: [
            ...encrypted([...tree('/Kids [3 0 R]', [[3, PAGE]]).slice(1), [80, objectStream([[1, CATALOGUE]])]]),
            encryption,
            [31, '256'],
          ],
          packed: [[1, 80, 0]],
        },
        { misled: [[80, 6, 0]], objects: encrypted([[6, '<< >>']]), packed: [], unlisted: encrypted([LATER_INFO]) },
      ],
      encryptionLayout,
    ],
    [
      'other objects when the last copy of the object stream lacks the catalogue, which PDFium had read',
      [5, 80],
      [
        {
          objects: [...EMPTY.slice(1), [80, objectStream([[1, CATALOGUE]])]],
          packed: [[1, 80, 0]],
          unlisted: [[80, objectStream([[6, '(other)']])], LATER_INFO],
        },
      ],
    ],
    ['a copy in an update', [5], [{ objects: EMPTY }, { objects: [[6, '<< >>']], unlisted: [LATER_INFO] }]],
    ['a file with a cross-reference stream', [5], [{ objects: EMPTY, packed: [], unlisted: [LATER_INFO] }]],
    [
      'an encrypted file, but not its encryption settings',
      [5],
      [
        {
          objects: [...encrypted(EMPTY), encryption, [31, '256']],
          unlisted: [again(encryption), [31, '0'], ...encrypted([LATER_INFO])],
        },
      ],
      encryptionLayout,
    ],
    [
      'an object whose higher generation PDFium keeps',
      [5, 6],
      [
        { objects: [...HIGH, [6, '<< /First true >>', 1]] },
        { objects: [[6, '<< /Second true >>']], unlisted: [LATER_INFO, [6, '<< /Third true >>']] },
      ],
    ],
    // The inspector takes 9 0 as free, and PDFium keeps it, which brings its count to the limit.
    [
      'a tree that reaches the limit with a page that only the inspector takes as free',
      [5, 9],
      [
        {
          objects: [
            [1, '<< /Type /Catalog /Pages 8 0 R >>'],
            [8, '2 0 R'],
            ...tree('/Kids [9 0 R 4 0 R]', [...HIGH.slice(3), [9, PAGE]]).slice(1),
          ],
        },
        { free: [[9, 0]], unlisted: [LATER_INFO] },
      ],
    ],
    [
      'a catalogue and a page tree root behind two references, but not the objects on the way',
      [5],
      [
        {
          objects: [[1, '7 0 R'], [2, node('/Kids []')], [7, '<< /Type /Catalog /Pages 8 0 R >>'], [8, '2 0 R'], INFO],
          unlisted: [again([7, '<< /Type /Catalog /Pages 8 0 R >>']), [8, '3 0 R'], [3, PAGE], LATER_INFO],
        },
      ],
    ],
    // 7 0 has no page while PDFium is inside 6 0, and has two when the root leads to it.
    [
      'a loop with pages that PDFium counts twice',
      [5],
      [
        {
          objects: tree('/Kids [4 0 R 6 0 R 7 0 R]', [
            [3, PAGE],
            [4, node('/Kids [3 0 R] /Count 1048573')],
            [6, node('/Kids [7 0 R 3 0 R]')],
            [7, node('/Kids [6 0 R]')],
          ]),
          unlisted: [LATER_INFO],
        },
      ],
    ],
  ])('lists %s', async (_, expected, sections, layout) => {
    expect(await listed(sections, layout)).toEqual(expected);
  });

  it('names an object that PDFium reads in the copy of an object stream it had read, although the inspector reads the last copy', async () => {
    const last = objectText([
      80,
      objectStream([
        [1, CATALOGUE],
        [6, '(last)'],
      ]),
    ]);
    const text = updatedPdf([
      {
        objects: [
          ...EMPTY.slice(1),
          [
            80,
            objectStream([
              [1, CATALOGUE],
              [6, '(first)'],
            ]),
          ],
        ],
        packed: [
          [1, 80, 0],
          [6, 80, 1],
        ],
      },
      {
        misled: [[81, 7, 0]],
        objects: [[7, '<< >>']],
        packed: [[6, 81, 1]],
        unlisted: [
          [
            80,
            objectStream([
              [1, CATALOGUE],
              [6, '(last)'],
            ]),
          ],
        ],
      },
    ]).toString('latin1');
    const rowFor = (offset: number) => {
      return String.fromCodePoint(1, offset >> 16, (offset >> 8) & 255, offset & 255, 0, 0);
    };

    const row = rowFor(text.indexOf('7 0 obj'));
    const at = text.lastIndexOf(row);
    const bytes = Buffer.from(`${text.slice(0, at)}${rowFor(text.indexOf(last))}${text.slice(at + row.length)}`, 'latin1');
    const document = await new PdfInspector().open(new Uint8Array(bytes), 'kept-stream.pdf');

    expect(document.pdfiumRebuild).toMatchObject({ ids: ['6 0', '80 0'], reason: 'no-pages' });
  });

  it('says the list is incomplete when the catalogue is missing and PDFium may not read the index of an object stream', async () => {
    const decimal = objectStream([[6, '(listed)']]).replace('/N 1 ', '/N 1.0 ');
    const claims = await listed([
      { objects: [...tree('/Kids [3 0 R]', [[3, PAGE]]), [80, decimal]], packed: [[6, 80, 0]] },
      { misled: [[1, 7, 0]], objects: [[7, '<< >>']], packed: [], unlisted: [[80, decimal.replace('listed', 'latest')]] },
    ]);

    expect(claims).toEqual([1, 80, expect.stringContaining('is incomplete')]);
  });

  it('does not say that a tree has no page when the rebuild finds the encrypted object stream it is in', async () => {
    const packed = objectStream([[2, node('/Kids [3 0 R]')]]);
    const { document } = await inspect(
      [
        { objects: [...encrypted([[1, CATALOGUE], [3, PAGE], INFO, [80, packed]]), encryption, [31, '256']], packed: [[2, 80, 0]] },
        { misled: [[80, 6, 0]], objects: encrypted([[6, '<< >>']]), packed: [], unlisted: encrypted([LATER_INFO]) },
      ],
      encryptionLayout
    );

    // PDFium opens the file with its page.
    expect(document.pdfiumRebuild).toMatchObject({ limited: true, reason: 'no-pages' });
    expect(document.pdfiumRebuild?.noPage).toBeUndefined();
  });

  const packedTree: Copy[] = [
    [1, CATALOGUE],
    [2, node('/Kids []')],
  ];
  const packedFile = (stream: string, unlisted: Copy[] = []): Section[] => {
    return [
      {
        objects: [[80, stream], INFO, [81, String(objectStream(packedTree).length)]],
        packed: [
          [1, 80, 0],
          [2, 80, 1],
        ],
        unlisted: [LATER_INFO, ...unlisted],
      },
    ];
  };

  const deflated = (cut: number) => {
    const data = /stream\n([^]*)\nendstream/.exec(objectStream(packedTree))?.[1] ?? '';
    const stream = deflateSync(Buffer.from(data, 'latin1'));

    return streamBody(
      `/Type /ObjStm /N 2 /First ${data.indexOf('<<')} /Filter /FlateDecode`,
      stream.subarray(0, stream.length - cut).toString('latin1')
    );
  };

  it('lists a later copy of the object stream that holds the tree, but not of the tree', async () => {
    expect(await listed(packedFile(objectStream(packedTree), [[2, node('/Kids [3 0 R]')]]))).toEqual([5]);
    expect(await listed(packedFile(deflated(0)))).toEqual([5]);
    expect(await listed(packedFile(objectStream(packedTree), [[80, objectStream([[1, CATALOGUE]])]]))).toEqual([5, 80]);
  });

  it('leaves out a later copy of a packed catalogue behind a reference', async () => {
    const objects: Copy[] = [
      [1, '7 0 R'],
      [2, node('/Kids []')],
      [7, CATALOGUE],
    ];
    const packed = objects.map(([number], place): [number, number, number] => {
      return [number, 80, place];
    });

    expect(await listed([{ objects: [[80, objectStream(objects)], INFO], packed, unlisted: [again([7, CATALOGUE]), LATER_INFO] }])).toEqual(
      [5]
    );
  });

  /** The numbers listed for a file with /Info packed in object stream 81, next to `packedTree` in stream 80. */
  const listedPacked = async (unlisted: Copy[], others: Copy[] = []) => {
    const { document } = await inspect([
      {
        objects: [[80, objectStream(packedTree)], [81, objectStream([INFO, [6, '<< >>']])], ...others],
        packed: [
          [1, 80, 0],
          [2, 80, 1],
          [5, 81, 0],
          [6, 81, 1],
        ],
        unlisted,
      },
    ]);

    return document.warnings.flatMap((warning) => {
      return /^Object (\d+) \d+: PDFium reads/.exec(warning)?.[1] ?? [];
    });
  };

  it('names no object that only a later copy of an object stream holds, when PDFium had read an earlier one', async () => {
    // PDFium looks for object 5 in the first copy of the stream, and finds none.
    expect(await listedPacked([[80, objectStream([...packedTree, LATER_INFO])]])).toEqual(['80']);
  });

  it('names no object that the last copy of its object stream does not hold where its entry says', async () => {
    expect(await listedPacked([[81, objectStream([LATER_INFO, [6, '<< /B 1 >>']])]])).toEqual(['5', '6', '81']);
    expect(await listedPacked([[81, objectStream([LATER_INFO])]])).toEqual(['5', '81']);
    expect(await listedPacked([[81, objectStream([[7, '<< >>']])]])).toEqual(['81']);
  });

  it.each([
    ['a comment', '% 2 objects\n5 0 6 12 ', ['5', '6', '81']],
    ['decimal numbers', '5.0 0 6.0 12 ', ['5', '6', '81']],
    ['a comment, but another number', '% 5 0\n7 0 6 12 ', ['6', '81']],
  ])('reads the index of an object stream with %s', async (_, index, expected) => {
    const data = `${index}${'<< /X 1 >> '.padEnd(12)}<< /X 2 >>`;
    const later = streamBody(`/Type /ObjStm /N 2 /First ${index.length}`, data);

    expect(await listedPacked([[81, later]])).toEqual(expected);
  });

  it('leaves open what the last copy of an object stream holds when that is too large to decode', async () => {
    const large = (index: string) => {
      const data = deflateSync(Buffer.from(`${index}<< /B 1 >> << /B 2 >>`.padEnd(40 * 1024 * 1024)), { level: 1 }).toString('latin1');

      return streamBody(`/Type /ObjStm /N 2 /First ${index.length} /Filter /FlateDecode`, data);
    };

    const later: Copy = [81, large('5 0 6 11 ')];

    expect(await listedPacked([[82, large('1 0 2 11 ')], later])).toEqual(['81']);
  });

  it('decodes no more of the object streams it compares than the scan of the file does', async () => {
    const size = 12 * 1024 * 1024;
    const numbers = Array.from({ length: 6 }, (_, index) => {
      return 40 + index;
    });
    const large = (number: number, key: string) => {
      const data = deflateSync(Buffer.from(`${number} 0 << /${key} 1 >>`.padEnd(size)), { level: 1 }).toString('latin1');

      return streamBody(`/Type /ObjStm /N 1 /First ${`${number} 0 `.length} /Filter /FlateDecode`, data);
    };

    const { document } = await inspect([
      {
        objects: [
          ...EMPTY,
          ...numbers.map((number): Copy => {
            return [number + 20, objectStream([[number, '<< >>']])];
          }),
        ],
        packed: numbers.map((number) => {
          return [number, number + 20, 0];
        }),
        unlisted: numbers.map((number): Copy => {
          return [number + 20, large(number, 'Later')];
        }),
      },
    ]);
    const ids = document.pdfiumRebuild?.ids ?? [];

    // The scan stops after the stream that takes it past 32 MB, which is the third. What the others hold is left open.
    expect(
      numbers.filter((number) => {
        return ids.includes(`${number} 0`);
      })
    ).toEqual([40, 41, 42]);
    expect(document.pdfiumRebuild).toMatchObject({ limited: true });
  });

  it('says that the check is incomplete when PDFium keeps an entry that leads to no object', async () => {
    const sections: Section[] = [
      { misled: [[6, 3, 1]], objects: [...encrypted(HIGH), encryption, [31, '256']] },
      {
        objects: [[80, encryptBody(80, 0, objectStream([[6, '<< /Packed true >>']]), { algorithm: 'AES-256' }) as string]],
        packed: [[6, 80, 0]],
      },
    ];
    const { document } = await inspect(sections, encryptionLayout);

    // The scan may still find an object the inspector's doesn't.
    expect(rebuildReports(document.warnings)).toEqual([
      expect.stringContaining(STILL_TOO_MANY),
      expect.stringContaining('the inspector finds no object for a number PDFium reads'),
    ]);
  });

  it("says so when the catalogue doesn't lead to a page tree", async () => {
    const { document } = await inspect([{ objects: [[1, '<< /Type /Catalog >>'], INFO], unlisted: [LATER_INFO] }]);

    expect(rebuildReports(document.warnings)[0]).toBe(
      `PDFium rebuild: ${FINDS_NO_PAGE}. ${NO_PAGES}. The catalogue is object 1 0, but that object doesn't lead to a page tree.`
    );
  });

  it('does not say that PDFium finds no page when the rebuild brings one back', async () => {
    const { document } = await inspect([{ objects: tree('/Kids [9 0 R]'), unlisted: [[9, PAGE]] }]);
    const reports = rebuildReports(document.warnings);

    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatch(/^Object 9 0: PDFium reads/);
  });

  it('does not say that PDFium finds no page when the rebuild brings back a tree too large to follow', async () => {
    const kids = Array.from({ length: MAX_REBUILT_NODES + 1 }, (_, index): Copy => {
      return [10 + index, node('/Kids []')];
    });
    const references = kids.map(([number]) => {
      return `${number} 0 R`;
    });
    const { document } = await inspect([
      { objects: tree('/Kids [9 0 R]', kids), unlisted: [[9, node(`/Kids [${references.join(' ')}]`)], LATER_INFO] },
    ]);

    expect(document.pdfiumRebuild).toMatchObject({ ids: ['5 0', '9 0'], limited: true });
    expect(rebuildReports(document.warnings).join('\n')).not.toContain('no page after');
  });

  it('says that PDFium opens the file without pages when the last trailer names another catalogue', async () => {
    const { document } = await inspect(
      [
        {
          objects: EMPTY,
          unlisted: [
            [7, '<< /Type /Catalog /Pages 8 0 R >>'],
            [8, node('/Kids []')],
          ],
        },
      ],
      { tail: 'trailer\n<< /Root 7 0 R >>\n' }
    );

    expect(document.warnings.join('\n')).toContain(FINDS_NO_PAGE);
    expect(document.warnings.join('\n')).toContain('PDFium reads object 7 0 as the catalogue');
  });

  it('lists nothing when the encrypted object stream that holds the tree is damaged', async () => {
    const file = (extraStreamBytes: number): [Section[], Layout] => {
      const stream = encryptBody(80, 0, objectStream(packedTree), { algorithm: 'AES-256', extraStreamBytes }) as string;
      const [section] = packedFile(stream);

      return [
        [{ ...section, objects: [[80, stream], ...encrypted([INFO])], unlisted: encrypted([LATER_INFO]) }],
        // PDFium reads /P as a signed number.
        { trailer: (ENCRYPT_TRAILER_256 as string).replace(/\/P \d+/, '/P -20') },
      ];
    };

    expect(await listed(...file(0))).toEqual([5]);
    expect(await listed(...file(3))).toEqual([]);
  });

  it('names a packed object of an encrypted file only when the later copy of its object stream holds it', async () => {
    const packed = (objects: Copy[]): Copy => {
      return [81, encryptBody(81, 0, objectStream(objects), { algorithm: 'AES-256' }) as string];
    };

    const reads = (later: Copy[]) => {
      return listed(
        [
          {
            objects: [
              ...encrypted(EMPTY),
              packed([
                [6, '<< >>'],
                [7, '<< >>'],
              ]),
            ],
            packed: [
              [6, 81, 0],
              [7, 81, 1],
            ],
            unlisted: [packed(later)],
          },
        ],
        { trailer: (ENCRYPT_TRAILER_256 as string).replace(/\/P \d+/, '/P -20') }
      );
    };

    expect(
      await reads([
        [6, '<< /B 1 >>'],
        [7, '<< /B 1 >>'],
      ])
    ).toEqual([6, 7, 81]);
    expect(
      await reads([
        [6, '<< /B 1 >>'],
        [8, '<< >>'],
      ])
    ).toEqual([6, 81, expect.stringContaining('is incomplete')]);
  });

  /** An AES-128 file without pages, with a later copy of its /Info and changes to its encryption settings. */
  const withSettings = (changes: [string, string][]): [Section[], Layout] => {
    const objects = [...EMPTY, LATER_INFO].map(([number, body]): Copy => {
      return [number, encryptBody(number, 0, body) as string];
    });
    const trailer = changes.reduce((text, [from, to]) => {
      return text.replace(from, to);
    }, ENCRYPT_TRAILER as string);

    return [[{ objects: [...objects.slice(0, -1), [40, '40']], unlisted: objects.slice(-1) }], { trailer }];
  };

  it.each<[string, [string, string][]]>([
    ['a key length in bytes', []],
    ['a key length in bits', [['/Length 16', '/Length 128']]],
    ['a filter without a key length', [['/Length 16', '']]],
  ])('lists an encrypted file with %s', async (_, changes) => {
    expect(await listed(...withSettings(changes))).toEqual([5]);
  });

  // PDFium can't open any of these.
  it.each<[string, [string, string][]]>([
    ['different filters for streams and strings', [['/StrF /StdCF', '/StrF /Identity']]],
    ['no filter for strings', [['/StrF /StdCF', '']]],
    [
      'no filters',
      [
        ['/StmF /StdCF', ''],
        ['/StrF /StdCF', ''],
      ],
    ],
    ['a filter that is not there', [['/CF << /StdCF', '/CF << /Other']]],
    ['a filter with a short key', [['/Length 16', '/Length 5']]],
    ['a filter with a long key', [['/Length 16', '/Length 32']]],
    ['a reference to the key length of its filter', [['/Length 16', '/Length 40 0 R']]],
    ['a boolean for the key length of its filter', [['/Length 16', '/Length true']]],
    [
      'a name as its /EncryptMetadata',
      [
        [
          /\/U <.*?>/.exec(ENCRYPT_TRAILER as string)?.[0] ?? '',
          '/EncryptMetadata /false /U <99b8a23c87d7c06985c168cecac807ef00000000000000000000000000000000>',
        ],
      ],
    ],
    [
      'two filters that are the same',
      [
        ['>> >>', '>> /Other << /CFM /AESV2 /Length 16 >> >>'],
        ['/StrF /StdCF', '/StrF /Other'],
      ],
    ],
    [
      'a long RC4 key',
      [
        ['/V 4 /R 4 /Length 128', '/V 2 /R 3 /Length 136'],
        [/\/CF .* \/StrF \/StdCF/.exec(ENCRYPT_TRAILER as string)?.[0] ?? '', ''],
      ],
    ],
    [
      'a short AES key',
      [
        ['/Length 128', '/Length 40'],
        ['/Length 16', '/Length 5'],
        [
          /\/O .*? \/U <.*?>/.exec(ENCRYPT_TRAILER as string)?.[0] ?? '',
          '/O <10780080a0085854c58a57fcafbd94a3ca3f7df6ffe9dbc4834b7aaf144602c9> /U <1892c5afac12a27595dee554c0600bae00000000000000000000000000000000>',
        ],
      ],
    ],
  ])('says nothing about an encrypted file with %s', async (_, changes) => {
    const { document } = await inspect(...withSettings(changes));

    expect([...document.warnings, ...documentActions(document, new Map()).notes].join('\n')).not.toContain('PDFium');
  });

  it('follows references in the encryption settings only when they are an object of their own', async () => {
    const objects = [...encrypted(EMPTY), encryption, [31, '256'] as Copy];
    const file = [{ objects, unlisted: encrypted([LATER_INFO]) }];
    const direct = `/Encrypt ${encryption[1].replace(/\/P \d+/, '/P -20')} ${settings?.[2]}`;

    expect(await listed(file, encryptionLayout)).toEqual([5]);
    // PDFium can't open this one.
    expect(await listed(file, { trailer: direct })).toEqual([]);
    expect(await listed(file, { trailer: direct.replace('31 0 R', '256') })).toEqual([5]);

    const named: Copy = [30, encryption[1].replace('/CFM /AESV3', '/CFM 32 0 R')];
    const objectsNaming = [...encrypted(EMPTY), named, [31, '256'] as Copy, [32, '/AESV3'] as Copy];

    // The inspector doesn't follow this one, so it decrypts nothing.
    expect(await listed([{ objects: objectsNaming, unlisted: encrypted([LATER_INFO]) }], encryptionLayout)).toEqual([]);
  });

  it('adds nothing for the page count when PDFium keeps another copy of /Encrypt', async () => {
    const other: Copy = [30, encryption[1].replace(/\/U <..../, '/U <ffff'), 1];

    expect(
      await listed(
        [{ objects: [...encrypted(HIGH), other, [31, '256']] }, { objects: [encryption], unlisted: encrypted([LATER_INFO]) }],
        encryptionLayout
      )
    ).toEqual([30]);
  });

  it('adds no parser warnings when /Encrypt has the wrong generation', async () => {
    const { document } = await inspect([{ objects: [...encrypted(EMPTY), encryption, [31, '256']], unlisted: encrypted([LATER_INFO]) }], {
      trailer: encryptionLayout.trailer.replace('30 0 R', '30 1 R'),
    });

    expect(rebuildReports(document.warnings)).toHaveLength(2);
    expect(
      document.warnings.filter((warning) => {
        return !warning.includes('PDFium');
      })
    ).toEqual([expect.stringContaining('Encrypted document unlocked')]);
  });

  describe('a later copy of an object stream', () => {
    const NUMBERS = [6, 7, 8];
    const BODIES = '<< /L 6 >>\n<< /L 7 >>\n<< /L 8 >>\n';
    const INDEX = '6 0 7 11 8 22 ';

    const later = ({ count = '3', data = INDEX + BODIES, filter = '', first = String(INDEX.length) }) => {
      return streamBody(`/Type /ObjStm /N ${count} /First ${first}${filter}`, data);
    };

    const cutOff = () => {
      const data = deflateSync(Buffer.from(INDEX + BODIES), { level: 0 });

      return later({ data: data.subarray(0, -6).toString('latin1'), filter: ' /Filter /FlateDecode' });
    };

    /** The packed objects Issues names, and whether it says that the check is incomplete. */
    const named = async (objects: Copy[], unlisted: Copy[], stream: string, isEncrypted: boolean) => {
      const text = (copies: Copy[]) => {
        return isEncrypted ? encrypted(copies) : copies;
      };

      const earlier = objectStream(
        NUMBERS.map((number) => {
          return [number, '<< >>'];
        })
      );
      const { document } = await inspect(
        [
          {
            objects: text([...objects, [81, earlier]]),
            packed: NUMBERS.map((number, place) => {
              return [number, 81, place];
            }),
            unlisted: text([...unlisted, [81, stream]]),
          },
        ],
        isEncrypted ? { trailer: (ENCRYPT_TRAILER_256 as string).replace(/\/P \d+/, '/P -20') } : {}
      );

      return {
        incomplete: document.pdfiumRebuild?.limited === true,
        numbers: NUMBERS.filter((number) => {
          return document.pdfiumRebuild?.ids.includes(`${number} 0`);
        }),
      };
    };

    const withoutCatalogue = tree('/Kids [3 0 R]', [[3, PAGE]]).slice(1);
    const afterCatalogue = (stream: string, isEncrypted = false) => {
      return named(withoutCatalogue, [[1, CATALOGUE]], stream, isEncrypted);
    };

    const afterCount = (stream: string, isEncrypted = false) => {
      return named(EMPTY, [], stream, isEncrypted);
    };

    // PDFium reads all three objects from each of these.
    it.each([
      ['a /First after a long gap', later({ data: INDEX.padEnd(5000) + BODIES, first: '5000' })],
      ['a number with a sign', later({ data: `+${INDEX}${BODIES}`, first: String(INDEX.length + 1) })],
      ['an /N that is too high', later({ count: '1000' })],
    ])('is read when it has %s', async (_, stream) => {
      for (const isEncrypted of [false, true]) {
        expect(await afterCatalogue(stream, isEncrypted)).toMatchObject({ numbers: NUMBERS });
        expect(await afterCount(stream, isEncrypted)).toMatchObject({ numbers: NUMBERS });
      }
    });

    it('may hold the objects when its data is cut off', async () => {
      for (const isEncrypted of [false, true]) {
        expect(await afterCatalogue(cutOff(), isEncrypted)).toMatchObject({ numbers: NUMBERS });
        expect(await afterCount(cutOff(), isEncrypted)).toEqual({ incomplete: true, numbers: [] });
      }
    });

    // PDFium reads objects from the middle of the index in the first case, and none in the others.
    it.each([
      ['a /First that is too low', later({ first: '9' })],
      ['a decimal /First', later({ first: `${INDEX.length}.0` })],
      ['a decimal /N', later({ count: '3.0' })],
      ['a decimal /N after a comment', later({ count: '%\n3.0' })],
    ])('may hold the objects when it has %s', async (_, stream) => {
      expect(await afterCatalogue(stream)).toMatchObject({ numbers: NUMBERS });
      expect(await afterCount(stream)).toEqual({ incomplete: true, numbers: [] });
    });

    it('is left open after many damaged ones, which can take long to inflate', async () => {
      const damaged = Array.from({ length: 40 }, (_, index) => {
        return 100 + index;
      });
      const numbersAfter = async (count: number) => {
        const { document } = await inspect([
          {
            objects: [
              ...EMPTY,
              ...damaged.map((number): Copy => {
                return [number + 100, objectStream([[number, '<< >>']])];
              }),
              [300, objectStream([[160, '<< >>']])],
            ],
            packed: [
              ...damaged.map((number): [number, number, number] => {
                return [number, number + 100, 0];
              }),
              [160, 300, 0],
            ],
            unlisted: [
              ...damaged.slice(0, count).map((number): Copy => {
                return [number + 100, cutOff()];
              }),
              [300, objectStream([[160, '<< /Later true >>']])],
            ],
          },
        ]);

        return document.pdfiumRebuild?.ids.includes('160 0');
      };

      expect(await numbersAfter(2)).toBe(true);
      expect(await numbersAfter(40)).toBe(false);
    });

    it('may hold an object at another place when its index has no clear end', async () => {
      const stream = later({ count: '5', data: `7 11 6 0 8 22 ${BODIES}` });

      // PDFium takes the places from the later index, so it reads all three objects.
      expect(await afterCatalogue(stream)).toEqual({ incomplete: true, numbers: NUMBERS });
      expect(await afterCount(stream)).toEqual({ incomplete: true, numbers: [8] });
    });

    it('may hold an object at another place when its index has a number with a fraction', async () => {
      const stream = later({ data: `6 0 8.7 11 9 22 ${BODIES}`, first: '16' });

      // PDFium takes 8.7 for 8, so it reads that object from the second place.
      expect(await afterCatalogue(stream)).toMatchObject({ numbers: NUMBERS });
      expect(await afterCount(stream)).toEqual({ incomplete: true, numbers: [6] });
    });

    // PDFium reads only the objects given here.
    it.each<[string, string, number[]]>([
      ['a reference as its /First', later({ first: '9 0 R' }), []],
      ['a reference as its /N', later({ count: '9 0 R' }), []],
      ['fewer objects', later({ count: '1' }), [6]],
      ['a /First past its data', later({ first: '5000' }), []],
      ['a negative number', later({ data: `-${INDEX}${BODIES}`, first: String(INDEX.length + 1) }), [7, 8]],
      ['no stream data', '<< /Type /ObjStm >>', []],
      ['no /Type', later({}).replace('/Type /ObjStm ', ''), []],
    ])('lacks objects when it has %s', async (_, stream, numbers) => {
      expect(await afterCatalogue(stream)).toEqual({ incomplete: true, numbers });
      expect(await afterCount(stream)).toEqual({ incomplete: true, numbers });
    });
  });

  it('leaves out the crypt filters that PDFium read for the encryption settings', async () => {
    const text = settings?.[1] ?? '';
    const filters = /\/CF << \/StdCF (<<.*?>>) >>/.exec(text);

    const objects: Copy[] = [
      [30, text.replace(filters?.[0] ?? '', '/CF 33 0 R')],
      [33, '<< /StdCF 34 0 R /Other 35 0 R >>'],
      [34, (filters?.[1] ?? '').replace('/CFM /AESV3', '/CFM 36 0 R')],
      [36, '/AESV3'],
    ];

    const file = [
      {
        objects: [...encrypted(EMPTY), ...objects],
        unlisted: [...objects.slice(0, 3).map(again), [36, '/V2'] as Copy, ...encrypted([LATER_INFO])],
      },
    ];

    expect(await listed(file, encryptionLayout)).toEqual([5]);
  });

  it.each<[string, Section[], Layout?]>([
    ['a file with a page', [{ objects: tree('/Kids [3 0 R]', [[3, PAGE]]), unlisted: [LATER_INFO, [2, node('/Kids []')]] }]],
    [
      'a file with a page and bytes before its header',
      [{ objects: tree('/Kids [3 0 R]', [[3, PAGE]]), unlisted: [LATER_INFO] }],
      { prefix: 'junk\n' },
    ],
    // PDFium counts offsets from the header, so it can't load the section, and it doesn't open a file without pages after that.
    ['offsets that PDFium reads in another way', [{ objects: EMPTY, unlisted: [LATER_INFO] }], { fromStart: true, prefix: 'junk\n' }],
    ['a root without /Kids, which is one page', [{ objects: tree(''), unlisted: [LATER_INFO] }]],
    ['a /Count of an empty tree that PDFium trusts', [{ objects: tree('/Count 1 /Kids []'), unlisted: [LATER_INFO] }]],
    [
      'a count one page below the limit',
      [
        {
          objects: tree('/Kids [3 0 R 4 0 R]', [
            [3, PAGE],
            [4, node('/Kids [3 0 R] /Count 1048573')],
          ]),
          unlisted: [LATER_INFO],
        },
      ],
    ],
    // PDFium ignores the free entry of an xref table with generation 0, and still finds the page.
    ['a tree without a page in a file with one copy of each object', [{ objects: EMPTY }]],
    ['a later copy with the same content', [{ objects: counted, unlisted: counted.slice(0, 2).map(again) }]],
    // PDFium rebuilds for these too, but the inspector can't tell that it reads the tree in the same way.
    ['an object stream with an indirect /Length', packedFile(objectStream(packedTree, '81 0 R'))],
    ['an object stream with damaged data', packedFile(deflated(3))],
    [
      'an object stream without the kid that its entry gives',
      [{ objects: tree('/Kids [9 0 R]', [[80, objectStream([[6, 'null']])]]), packed: [[9, 80, 1]], unlisted: [LATER_INFO] }],
    ],
    ['a tree with a comment', [{ objects: [[1, CATALOGUE], [2, '<< /Type /Pages /Kids [% )\n] >>'], INFO], unlisted: [LATER_INFO] }]],
  ])('adds no issue for %s', async (_, sections, layout) => {
    const { document } = await inspect(sections, layout);

    expect(rebuildReports(document.warnings)).toEqual([]);
  });

  it('gives the page that only the inspector takes as free, without a rebuild', async () => {
    const { document } = await inspect([{ objects: tree('/Kids [9 0 R]', [[9, PAGE]]) }, { free: [[9, 0]], unlisted: [LATER_INFO] }]);

    expect(document.pdfiumRebuild).toEqual({ count: 1, ids: ['9 0'], reason: 'generation-objects' });
    expect(rebuildReports(document.warnings)).toEqual([
      expect.stringMatching(/^Object 9 0: PDFium reads an object for this number, and the inspector has none\./),
    ]);
  });

  it('keeps the reason of a rebuild that follows the entries PDFium keeps', async () => {
    const { document } = await inspect([
      { objects: [...EMPTY, [6, '<< /First true >>', 1]] },
      { objects: [[6, '<< /Second true >>']], unlisted: [LATER_INFO] },
    ]);

    expect(document.pdfiumRebuild).toMatchObject({ count: 2, reason: 'generation-pages' });
  });

  it('says so when it compares only some of the objects PDFium read', async () => {
    const incomplete = async (count: number) => {
      const kids = Array.from({ length: count }, (_, index) => {
        return 100 + index;
      });
      const references = kids.map((kid) => {
        return `${kid} 0 R`;
      });
      const copies = (body: string) => {
        return kids.map((kid): Copy => {
          return [kid, body];
        });
      };

      const { document } = await inspect([
        { objects: tree(`/Kids [${references.join(' ')}]`, copies(node('/Kids []'))) },
        {
          free: kids.map((kid) => {
            return [kid, 0];
          }),
          unlisted: copies(node('/Kids [ ]')),
        },
      ]);

      return document.warnings.some((warning) => {
        return warning.startsWith('PDFium rebuild: the check for objects that PDFium reads differently is incomplete');
      });
    };

    expect(await incomplete(MAX_REBUILT_NODES)).toBe(false);
    expect(await incomplete(MAX_REBUILT_NODES + 1)).toBe(true);
  });

  it('gives up on a count that takes too many steps', async () => {
    // Each node goes through the same array, which has no page.
    const file = (nodes: number): Section[] => {
      const numbers = Array.from({ length: nodes }, (_, index) => {
        return 100 + index;
      });
      const kids = numbers.map((number) => {
        return `${number} 0 R`;
      });

      return [
        {
          objects: tree(`/Kids [${kids.join(' ')}]`, [
            [7, `[${'8 '.repeat(1000)}]`],
            ...numbers.map((number): Copy => {
              return [number, node('/Kids 7 0 R')];
            }),
          ]),
          unlisted: [LATER_INFO],
        },
      ];
    };

    expect(await listed(file(1000))).toEqual([5]);
    expect(await listed(file((2 * MAX_PAGE_TREE_ENTRIES) / 1000))).toEqual([]);
  });

  it('gives up on a tree so deep that PDFium may run out of stack', async () => {
    const file = (levels: number): Section[] => {
      const nodes = Array.from({ length: levels }, (_, index): Copy => {
        return [100 + index, node(`/Kids [${index + 1 < levels ? `${101 + index} 0 R` : ''}]`)];
      });

      return [{ objects: tree('/Kids [100 0 R]', nodes), unlisted: [LATER_INFO] }];
    };

    expect(await listed(file(inspectionPdfiumSafePageLevels))).toEqual([5]);
    expect(await listed(file(inspectionPdfiumSafePageLevels + 1))).toEqual([]);
  });

  it('gives up on a count that goes through a shared array too often', async () => {
    // 4 0 lists the root, so it stays without a page for as long as PDFium is inside the root.
    const file = (entries: number): Section[] => {
      return [
        {
          objects: tree('/Kids 7 0 R', [
            [4, node('/Kids 8 0 R')],
            [7, `[${'4 0 R '.repeat(entries)}]`],
            [8, `[${'2 0 R '.repeat(3)}]`],
          ]),
          unlisted: [LATER_INFO],
        },
      ];
    };

    expect(await listed(file(1000))).toEqual([5]);
    expect(await listed(file(60_000))).toEqual([]);
  });

  it('takes time in line with the number of kids PDFium looks for', async () => {
    const prepare = (size: number) => {
      const kids = Array.from({ length: size }, (_, index) => {
        return `${100 + index} 0 R`;
      });

      return new Uint8Array(updatedPdf([{ objects: tree(`/Kids [${kids.join(' ')}]`), unlisted: [LATER_INFO] }]));
    };

    const ratio = await growth(40_000, prepare, (bytes) => {
      return new PdfInspector().open(bytes, 'kids.pdf');
    });

    expect(ratio).toBeLessThan(LINEAR_GROWTH);
  }, 60_000);

  it('says that PDFium rebuilds instead of using an entry the inspector does not', async () => {
    const conflict = async (count: number, stringFilter?: string) => {
      const { bytes } = hybridLayoutPdf({
        encrypt: stringFilter !== undefined,
        objects: [
          ['catalogue', 1, CATALOGUE],
          ['root', 2, node('/Kids [3 0 R 4 0 R]')],
          ['page', 3, PAGE],
          ['node', 4, node(`/Kids [3 0 R] /Count ${count}`)],
          ['one', 5, '<< /One true >>'],
          ['two', 5, '<< /Two true >>'],
        ],
        stream: { 5: 'two' },
        table: { 1: 'catalogue', 2: 'root', 3: 'page', 4: 'node', 5: 'one' },
      });
      const text = Buffer.from(bytes).toString('latin1').replaceAll('/StrF /StdCF', `/StrF /${stringFilter}`);
      const document = await new PdfInspector().open(new Uint8Array(Buffer.from(text, 'latin1')), 'conflict.pdf');

      return document.xrefConflicts?.pdfium;
    };

    expect(await conflict(1_048_574)).toBe('rebuilt');
    expect(await conflict(1_048_573)).not.toBe('rebuilt');
    expect(await conflict(1_048_574, 'StdCF')).toBe('rebuilt');
    // PDFium can't open a file with another filter for strings.
    expect(await conflict(1_048_574, 'Other')).toBe('unknown');
  });
});

describe('what a rebuild leaves of a page tree without pages', () => {
  const PAGE_ROOT = '<< /Type /Page /Kids 7 /Count 6 0 R >>';
  const pageRoot: Copy[] = [[1, CATALOGUE], [2, PAGE_ROOT], INFO];
  const otherCatalogue: Copy[] = [
    [7, '<< /Type /Catalog /Pages 8 0 R >>'],
    [8, node('/Kids [3 0 R]')],
    [3, PAGE],
  ];
  const damagedStream: Copy = [80, streamBody('/Type /ObjStm /N 1 /First 4 /Filter /FlateDecode', 'damaged')];
  const missing = Array.from({ length: 12 }, (_, index) => {
    return `${100 + index} 0 R`;
  }).join(' ');
  const freed = tree('/Kids [3 0 R 4 0 R 9 0 R]', HIGH.slice(3));

  const NONE = /PDFium (?:may find|finds) no pages, because \/Count doesn't give any/;
  const LIMIT =
    /PDFium's own count of the pages (?:may reach 1,048,575, which is too many for it, and then|reaches 1,048,575, which is too many for it, so) it finds no pages/;

  const sentences = async (sections: Section[], layout?: Layout) => {
    const { document } = await inspect(sections, layout);

    return document.warnings.flatMap((warning) => {
      return (NONE.exec(warning) ?? LIMIT.exec(warning))?.[0] ?? [];
    });
  };

  const FINDS_NONE = "PDFium finds no pages, because /Count doesn't give any";
  const MAY_FIND_NONE = "PDFium may find no pages, because /Count doesn't give any";
  const REACHES = "PDFium's own count of the pages reaches 1,048,575, which is too many for it, so it finds no pages";
  const MAY_REACH = "PDFium's own count of the pages may reach 1,048,575, which is too many for it, and then it finds no pages";

  it.each<[string, string, Section[], Layout?]>([
    ['the rebuild finds nothing new', FINDS_NONE, [{ objects: pageRoot }]],
    ['only another object changes', FINDS_NONE, [{ objects: pageRoot, unlisted: [LATER_INFO] }]],
    ['PDFium had read the /Count that changes', FINDS_NONE, [{ objects: [...pageRoot, [6, '0']], unlisted: [[6, '1']] }]],
    ['the last trailer names the same catalogue', FINDS_NONE, [{ objects: pageRoot }], { tail: 'trailer\n<< /Root 1 0 R >>\n' }],
    ['the count reaches the limit again', REACHES, [{ objects: HIGH, unlisted: [LATER_INFO, again([3, PAGE])] }]],
    [
      'an object stream can hold no copy that matters',
      FINDS_NONE,
      [{ objects: [[1, CATALOGUE], [2, '<< /Type /Page /Kids 7 >>'], INFO], unlisted: [damagedStream] }],
    ],
    ['an object stream may hold the /Count', MAY_FIND_NONE, [{ objects: pageRoot, unlisted: [damagedStream] }]],
    [
      "the inspector can't tell how PDFium reads the tree",
      MAY_FIND_NONE,
      [
        {
          objects: [[80, objectStream(pageRoot.slice(0, 2), '81 0 R')], INFO, [81, String(objectStream(pageRoot.slice(0, 2)).length)]],
          packed: [
            [1, 80, 0],
            [2, 80, 1],
          ],
        },
      ],
    ],
    ['PDFium keeps a /Count that the inspector takes as free', MAY_FIND_NONE, [{ objects: [...pageRoot, [6, '1']] }, { free: [[6, 0]] }]],
    // PDFium reads the trailer in what looks like a stream.
    [
      "the inspector can't tell which trailer is the last one",
      MAY_FIND_NONE,
      [{ objects: pageRoot.with(1, [2, '<< /Type /Page /Kids 7 >>']), unlisted: otherCatalogue }],
      { tail: 'trailer\n<< /Root 1 0 R >>\n<< /Length 9 0 R >>\nstream\ntrailer\n<< /Root 7 0 R >>\nendstream\n' },
    ],
    ['the rebuild finds a /Count', MAY_FIND_NONE, [{ objects: pageRoot, unlisted: [[6, '1']] }]],
    ['the rebuild finds a /Count that an update marks free', MAY_FIND_NONE, [{ objects: [...pageRoot, [6, '1']] }, { free: [[6, 1]] }]],
    [
      'the last trailer names another catalogue',
      MAY_FIND_NONE,
      [
        {
          objects: pageRoot,
          unlisted: otherCatalogue,
        },
      ],
      { tail: 'trailer\n<< /Root 7 0 R >>\n' },
    ],
    [
      'the rebuild finds a kid before the one that reaches the limit',
      MAY_REACH,
      [{ objects: tree('/Kids [9 0 R 3 0 R 4 0 R]', HIGH.slice(3)), unlisted: [[9, node('/Kids []')]] }],
    ],
    ['the rebuild finds a kid that PDFium never reaches', REACHES, [{ objects: freed, unlisted: [[9, PAGE]] }]],
    [
      'the kept entry of a higher generation is on the way',
      MAY_REACH,
      [
        {
          objects: [...tree('/Kids [9 0 R 3 0 R 4 0 R]', HIGH.slice(3)), [9, node('/Kids []'), 1]],
        },
        { objects: [[9, PAGE]] },
      ],
    ],
  ])('is right when %s', async (_, expected, sections, layout) => {
    expect(await sentences(sections, layout)).toEqual([expected]);
  });

  /** What the page tree, where 10 0 leads to a page behind two references, says about its pages. */
  const takes = async (kids: string, others: Copy[], rest: Omit<Section, 'objects'>[] = []) => {
    const objects = tree(`/Kids [10 0 R ${kids}]`, [[10, '11 0 R'], [11, '<< /MediaBox [0 0 300 200] >>'], ...others]);
    const [first, ...later] = rest.length ? rest : [{}];
    const { document } = await inspect([{ ...first, objects }, ...later]);

    return document.warnings.flatMap((warning) => {
      return /PDFium (?:takes|may take) this page tree to have no pages/.exec(warning)?.[0] ?? [];
    });
  };

  it('stays certain for many kids that no rebuild finds', async () => {
    expect(await takes(missing, [])).toEqual(['PDFium takes this page tree to have no pages']);
    expect(await takes(missing, [], [{ unlisted: [[111, PAGE]] }])).toEqual(['PDFium may take this page tree to have no pages']);

    // PDFium finds the page in what looks like a stream.
    const hidden: Copy = [12, `null\nendobj\n<< /Length 99 0 R >>\nstream\n${objectText([111, PAGE])}endstream`];

    expect(await takes(missing, [], [{ unlisted: [hidden] }])).toEqual(['PDFium may take this page tree to have no pages']);
  });

  it('stays certain when PDFium finds a page, as it then looks for no other copies', async () => {
    const { document } = await inspect([{ objects: tree('/Kids [3 0 R 9 0 R]', [[3, PAGE]]), unlisted: [[9, PAGE]] }]);

    expect(document.warnings).toEqual([expect.stringMatching(/^Object 2 0 \/Kids\[1\]: 9 0 is missing, so PDFium can't load/)]);
  });

  it('says "may" when PDFium keeps a page that the inspector takes as free', async () => {
    expect(await takes('9 0 R', [[9, PAGE]], [{}, { free: [[9, 0]] }])).toEqual(['PDFium may take this page tree to have no pages']);
  });
});
