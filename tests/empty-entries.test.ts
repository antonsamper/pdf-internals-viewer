import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';

// @ts-expect-error Node ESM fixture generators have no declaration file.
import { classicPdf } from '../scripts/fixtures/pdf-fixtures.mjs';
import { PdfInspector } from '../src/lib/pdf/inspector';
import { documentIssues } from '../src/lib/pdf/issues';
import { mayMissObjects } from '../src/lib/triage-view';
import { LINEAR_GROWTH, growth } from './growth';

type Objects = [number, string][];

const PAGE = '/Type /Page /Parent 2 0 R /MediaBox [0 0 612 792]';

/**
 * A one-page file. Every number without an object gets an in-use entry that points to `offset`, and `rows` gives the
 * offset in the entry of some objects that are in the file.
 */
const pdf = ({
  catalog = '',
  more = [],
  offset = 0,
  page = '',
  rows = [],
  sameOffset,
  trailer = '',
}: {
  catalog?: string;
  more?: Objects;
  offset?: number;
  page?: string;
  rows?: [number: number, offset: number][];
  sameOffset?: Map<number, number>;
  trailer?: string;
}): Uint8Array => {
  const objects = [
    [1, `<< /Type /Catalog /Pages 2 0 R ${catalog} >>`],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [3, `<< ${PAGE} ${page} >>`],
    ...more,
  ];
  const { bytes, offsets } = classicPdf(objects, { sameOffset, trailer });
  const row = (value: number) => {
    return `${String(value).padStart(10, '0')} 00000 n `;
  };

  let text = Buffer.from(bytes).toString('latin1').replaceAll('0000000000 00000 f ', row(offset));

  for (const [number, wrong] of rows) {
    text = text.replace(row(offsets.get(number)), row(wrong));
  }

  return new Uint8Array(Buffer.from(text, 'latin1'));
};

const inspect = async (bytes: Uint8Array) => {
  const document = await new PdfInspector().open(bytes, 'entries.pdf');
  const objects = new Map(
    document.objects.map((object) => {
      return [object.id, object];
    })
  );

  return {
    document,
    issues: documentIssues(document).map(({ effect, evidence, objectId, severity }) => {
      return { effect, evidence, objectId, severity };
    }),
    misses: mayMissObjects(document, objects),
  };
};

const error = (number: number, offset = 0) => {
  return {
    effect: 'visible',
    evidence: `Object ${number} 0 is unavailable: invalid cross-reference offset ${offset}.`,
    objectId: undefined,
    severity: 'error',
  };
};

const dangling = (number: number, from: string) => {
  return { effect: 'visible', evidence: `Dangling or unresolved reference: ${number} 0 R`, objectId: from, severity: 'warning' };
};

const note = (evidence: string, objectId?: string) => {
  return { effect: undefined, evidence, objectId, severity: 'info' };
};

const unused = (numbers: string) => {
  return note(`Unused index entries, by object number: ${numbers}. They point to byte 0, and nothing refers to them.`);
};

const tagged = (numbers: string, from: string) => {
  return note(
    `Object ${from}: the accessibility tags refer to objects that aren't in the file, by number: ${numbers}. Their index entries point to byte 0.`,
    from
  );
};

/** Adds an update that changes nothing and leaves everything but /Root and /Size out of its trailer. */
const updated = (bytes: Uint8Array) => {
  const text = Buffer.from(bytes).toString('latin1');
  const previous = /startxref\n(\d+)/.exec(text)![1];

  return new Uint8Array(
    Buffer.from(
      `${text}xref\n0 1\n0000000000 65535 f \ntrailer\n<< /Size 9 /Root 1 0 R /Prev ${previous} >>\nstartxref\n${text.length}\n%%EOF\n`,
      'latin1'
    )
  );
};

const LAST: Objects = [[8, '<< >>']];
/** A file whose /XRefStm stream, object 8, refers to object 5 and has a free entry in the table. */
const withXRefStm = () => {
  const more: Objects = [[8, '<< /Type /XRef /Size 10 /Index [9 1] /W [1 2 1] /Info 5 0 R /Length 4 >>\nstream\n\0\0\0\0\nendstream']];
  const { offsets } = classicPdf([
    [1, '<< /Type /Catalog /Pages 2 0 R  >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [3, `<< ${PAGE}  >>`],
    ...more,
  ]);
  const offset = offsets.get(8);
  const text = Buffer.from(pdf({ more, trailer: `/XRefStm ${offset}` })).toString('latin1');

  return new Uint8Array(Buffer.from(text.replace(`${String(offset).padStart(10, '0')} 00000 n`, '0000000000 00001 f'), 'latin1'));
};

/** A file whose index is a stream without an entry of its own. Its last row is cut off, and 4 to 7 point to byte 0. */
const withCutIndex = () => {
  const { bytes, offsets } = classicPdf([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [3, `<< ${PAGE} >>`],
  ]);
  const whole = Buffer.from(bytes).toString('latin1');
  const text = whole.slice(0, whole.lastIndexOf('xref\n', whole.lastIndexOf('startxref')));
  const rows = [1, 2, 3, 4, 5, 6, 7].map((number) => {
    const row = Buffer.from([0, 1, 0, 0, 0]);

    row.writeUInt16BE(offsets.get(number) ?? 0, 2);

    return row;
  });
  const data = deflateSync(Buffer.concat([...rows, Buffer.alloc(3)])).toString('latin1');
  const keys = '/Type /XRef /Size 8 /Index [1 7] /W [1 2 1] /Root 1 0 R /Filter /FlateDecode /DecodeParms << /Predictor 12 /Columns 4 >>';

  return new Uint8Array(
    Buffer.from(
      `${text}8 0 obj\n<< ${keys} /Length ${data.length} >>\nstream\n${data}\nendstream\nendobj\nstartxref\n${text.length}\n%%EOF\n`,
      'latin1'
    )
  );
};

const NESTED = `${'['.repeat(70)}5 0 R${']'.repeat(70)}`;
const TAGS: Objects = [
  [8, '<< /Type /StructTreeRoot /K 9 0 R /ParentTree 4 0 R /IDTree 5 0 R >>'],
  [9, '<< /Type /StructElem /S /P /P 8 0 R >>'],
];

describe('entries that point to byte 0', () => {
  it('gives one information note about those nothing refers to', async () => {
    const { document, issues, misses } = await inspect(pdf({ more: LAST }));

    expect(issues).toEqual([unused('4, 5, 6, 7')]);
    expect(misses).toBe(false);
    expect(document.objects).toHaveLength(4);
  });

  it('gives another note about those only the accessibility tags refer to', async () => {
    const { issues, misses } = await inspect(pdf({ catalog: '/StructTreeRoot 8 0 R', more: TAGS }));

    expect(issues).toEqual([unused('6, 7'), tagged('4, 5', '8 0')]);
    expect(misses).toBe(false);
  });

  it('keeps the error and the warning about one that something else refers to as well', async () => {
    const { issues, misses } = await inspect(pdf({ more: TAGS, page: '/Contents 6 0 R /Annots 5 0 R' }));

    expect(issues).toEqual([
      error(5),
      error(6),
      unused('7'),
      tagged('4', '8 0'),
      dangling(6, '3 0'),
      dangling(5, '3 0'),
      dangling(5, '8 0'),
    ]);
    expect(misses).toBe(true);
  });

  it.each([
    ['the trailer', pdf({ more: LAST, trailer: '/Info 5 0 R' })],
    ['an older trailer', updated(pdf({ more: LAST, trailer: '/Info 5 0 R' }))],
    ['a reference with another generation', pdf({ more: LAST, page: '/Contents 5 3 R' })],
    ['a value nested deep in a large object', pdf({ more: [[8, `<< /Big [${'0 '.repeat(150_000)}] /X ${NESTED} >>`]] })],
    ['a value nested deep in the trailer', pdf({ more: LAST, trailer: `/X ${NESTED}` })],
    ['an object with the same key as a tag', pdf({ more: [[8, '<< /Type /Annot /Subtype /Link /A 5 0 R >>']] })],
    ['a link that calls itself a tag', pdf({ more: [[8, '<< /Type /StructElem /Subtype /Link /A 5 0 R >>']] })],
    ['a tag that names an attachment', pdf({ more: [[8, '<< /Type /StructElem /AF [5 0 R] >>']] })],
    ['a tag written inside another that names one', pdf({ more: [[8, '<< /Type /StructElem /K << /Type /StructElem /AF 5 0 R >> >>']] })],
    [
      'a script that calls itself a tag',
      pdf({ catalog: '/OpenAction 8 0 R', more: [[8, '<< /Type /StructElem /S /JavaScript /JS 5 0 R >>']] }),
    ],
  ])('keeps the error about one that is used by %s', async (_, bytes) => {
    const { issues, misses } = await inspect(bytes);

    expect(issues).toContainEqual(error(5));
    expect(issues).toContainEqual(unused('4, 6, 7'));
    expect(misses).toBe(true);
  });

  const packed = '5 0 << /Type /Font >>';

  it.each([
    [
      'one of the objects is in the file',
      pdf({
        more: [
          [7, '<< /Type /Font >>'],
          [8, '<< >>'],
        ],
        rows: [[7, 0]],
      }),
    ],
    [
      'one of the objects is in an object stream',
      pdf({ more: [[8, `<< /Type /ObjStm /N 1 /First 4 /Length ${packed.length} >>\nstream\n${packed}\nendstream`]] }),
    ],
    ['another entry points past the end of the file', pdf({ more: LAST, rows: [[8, 999_999]] })],
    ['an older part of the index cannot be read', pdf({ more: LAST, trailer: '/Prev 20' })],
    ['another entry leads to the wrong object', pdf({ more: LAST, sameOffset: new Map([[9, 8]]) })],
    ['a stream that adds to the index has no entry', withXRefStm()],
    ['a stream that adds to an older part of the index has no entry', updated(withXRefStm())],
    ['the index itself has bytes left over', withCutIndex()],
  ])('keeps every error when %s', async (_, bytes) => {
    const { issues, misses } = await inspect(bytes);

    expect(issues).toEqual(expect.arrayContaining([error(4), error(5), error(6), error(7)]));
    expect(misses).toBe(true);
  });

  it('gives the note when the file has an object stream without the objects', async () => {
    const other = '9 0 << /Type /Font >>';
    const { issues } = await inspect(
      pdf({ more: [[8, `<< /Type /ObjStm /N 1 /First 4 /Length ${other.length} >>\nstream\n${other}\nendstream`]] })
    );

    expect(issues).toEqual([unused('4, 5, 6, 7')]);
  });

  it('gives the note when an object has no endobj, as in some files from macOS', async () => {
    const text = Buffer.from(
      pdf({
        more: [
          [8, '<< /Length 1 >>\nstream\nx\nendstream'],
          [9, '<< >>'],
        ],
      })
    ).toString('latin1');
    const { issues } = await inspect(new Uint8Array(Buffer.from(text.replace('endstream\nendobj', 'endstream\n      '), 'latin1')));

    expect(issues).toEqual([unused('4, 5, 6, 7')]);
  });

  it('keeps every error about entries that point anywhere else', async () => {
    const { issues, misses } = await inspect(pdf({ more: LAST, offset: 999_999 }));

    expect(issues).toEqual(
      [4, 5, 6, 7].map((number) => {
        return error(number, 999_999);
      })
    );
    expect(misses).toBe(true);
  });

  it('gives the first hundred numbers and counts the rest', async () => {
    const { issues } = await inspect(pdf({ more: [[1204, '<< >>']] }));

    expect(issues).toEqual([
      unused(
        `${Array.from({ length: 100 }, (_, index) => {
          return index + 4;
        }).join(', ')} and 1,100 more`
      ),
    ]);
  });

  it.each([
    [
      'objects',
      100_000,
      (count: number) => {
        return pdf({
          more: Array.from({ length: count / 4 }, (_, index) => {
            return [index * 2 + 5, `[${index * 2 + 3} 0 R 1 0 R]`];
          }),
        });
      },
    ],
    [
      'numbers that share an offset and its references',
      6000,
      (count: number) => {
        const shared = 2 * count;

        return pdf({
          more: [
            [
              shared,
              `[${Array.from({ length: count }, (_, index) => {
                return `${index + 4} 0 R`;
              }).join(' ')}]`,
            ],
          ],
          sameOffset: new Map(
            Array.from({ length: count }, (_, index) => {
              return [shared + index + 1, shared];
            })
          ),
        });
      },
    ],
  ])('counts references in time that grows with the number of %s', async (_, size, prepare) => {
    expect(
      await growth(size, prepare, async (bytes) => {
        await new PdfInspector().open(bytes);
      })
    ).toBeLessThan(LINEAR_GROWTH);
  });
});
