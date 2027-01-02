import { describe, expect, it } from 'vitest';

import { PdfInspector } from '../src/lib/pdf/inspector';

// The expectations follow what PDFium (@embedpdf/engine) does with each file. Each copy of page 3 has its own size, which shows the one
// PDFium reads.

type Row = (bigint | number)[];
type Offsets = Record<'container' | 'first' | 'newest' | 'number' | 'second' | 'tree', number>;

interface Layout {
  /** Lists page 3 at `first` in the newest section's xref table too, so a hybrid file has two entries for it. */
  conflict?: boolean;
  /** Whether the newest section is an xref table with an /XRefStm stream, or a cross-reference stream. */
  hybrid?: boolean;
  /** The newest section's row for page 3, or another object. */
  rows?: (at: Offsets) => Record<number, Row>;
  /** Leaves out the catalogue copy that is a number and the packed page, so a scan finds the page at `second`. */
  scannable?: boolean;
  /** What /W says, when it isn't the widths the rows are written with. */
  w?: string;
  widths?: number[];
}

const PAD = 2n ** 32n;
const HIGHEST = 2n ** 64n - 1n;

const field = (value: bigint | number, width: number) => {
  return Buffer.from(
    BigInt(value)
      .toString(16)
      .padStart(width * 2, '0'),
    'hex'
  );
};

const page = (size: number) => {
  return `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${size} ${size}] >>`;
};

const packedPage = `3 0 ${page(500)}`;

/** An xref table section that lists a page, then an update that gives object 3 another copy in a stream with the given widths. */
const wideFile = ({ conflict, hybrid, rows, scannable, w, widths = [1, 8, 2] }: Layout) => {
  const at = {} as Offsets;
  let body = '%PDF-1.7\n';

  const add = (key: keyof Offsets, id: number, text: string) => {
    at[key] = body.length;
    body += `${id} 0 obj\n${text}\nendobj\n`;
  };

  const addTable = (entries: string, trailer: string) => {
    const start = body.length;

    body += `xref\n0 1\n0000000000 65535 f \n${entries}trailer\n<< /Size 30 /Root 1 0 R ${trailer}>>\nstartxref\n${start}\n%%EOF\n`;

    return start;
  };

  const catalogue = body.length;

  body += '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n';
  add('tree', 2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  add('first', 3, page(300));

  const offsets = [catalogue, at.tree, at.first].map((offset) => {
    return `${String(offset).padStart(10, '0')} 00000 n \n`;
  });
  const older = addTable(`1 3\n${offsets.join('')}`, '');

  add('second', 3, page(400));

  const packed: Record<number, Row> = {};

  if (!scannable) {
    add('number', 1, '42');
    add('container', 9, `<< /Type /ObjStm /N 1 /First 4 /Length ${packedPage.length} >>\nstream\n${packedPage}\nendstream`);
    packed[9] = [1, at.container, 0];
  }

  at.newest = body.length;

  const entries = { ...(rows?.(at) ?? { 3: [1, at.second, 0] }), ...packed, 20: [1, at.newest, 0] };
  const data = Buffer.concat(
    Object.values(entries).flatMap((row) => {
      return row.map((value, index) => {
        return field(value, widths[index]);
      });
    })
  ).toString('latin1');
  const index = Object.keys(entries).map((id) => {
    return `${id} 1`;
  });
  const trailer = hybrid ? '' : ` /Root 1 0 R /Prev ${older}`;

  body += `20 0 obj\n<< /Type /XRef /Size 30 /W [${w ?? widths.join(' ')}] /Index [${index.join(' ')}]${trailer} /Length ${data.length} >>\nstream\n${data}\nendstream\nendobj\n`;

  if (hybrid) {
    addTable(conflict ? `3 1\n${offsets[2]}` : '', `/Prev ${older} /XRefStm ${at.newest} `);
  } else {
    body += `startxref\n${at.newest}\n%%EOF\n`;
  }

  return { at, bytes: new Uint8Array(Buffer.from(body, 'latin1')) };
};

const open = async (layout: Layout) => {
  const { at, bytes } = wideFile(layout);
  const document = await new PdfInspector().open(bytes, 'wide.pdf');
  const copy = document.objects.find(({ objectNumber }) => {
    return objectNumber === 3;
  });

  return { at, copy, document, warnings: document.warnings.join('\n') };
};

describe.each([
  ['a cross-reference stream', false],
  ['an /XRefStm stream', true],
])('%s with wide fields', (_, hybrid) => {
  it.each([[[1, 7, 2]], [[1, 8, 2]], [[8, 8, 8]], [[1, 1000, 2]]])('is read with widths %j', async (widths) => {
    const { at, copy, document } = await open({ hybrid, widths });

    expect(document).toMatchObject({ pages: ['3 0'], recovered: false, warnings: [] });
    expect(copy?.provenance).toMatchObject({ range: { start: at.second }, type: 'file' });
  });

  it('gives a packed object', async () => {
    const { copy, document } = await open({
      hybrid,
      rows: () => {
        return { 3: [2, 9, 0] };
      },
    });

    expect(document).toMatchObject({ recovered: false, warnings: [] });
    expect(copy?.provenance.type).toBe('decoded');
  });

  // PDFium adds up each field in 32 bits, so it still reads the copy the last four bytes lead to.
  it.each([
    ['above 32 bits', PAD, String],
    [
      'above 2^53',
      2n ** 53n,
      () => {
        return '9007199254740991 or more';
      },
    ],
  ])('takes an offset %s as out of range', async (_case, above, shown) => {
    const { at, copy, warnings } = await open({
      hybrid,
      rows: ({ second }) => {
        return { 3: [1, above + BigInt(second), 0] };
      },
    });
    const offset = shown(above + BigInt(at.second));

    expect(copy).toBeUndefined();
    expect(warnings).toContain(`Object 3 0 is unavailable: invalid cross-reference offset ${offset}.`);
    expect(warnings).toContain(
      `so it reads the copy that entry gives, at offset ${at.second}. The inspector uses the cross-reference entry, offset ${offset}.`
    );
  });

  it("doesn't say by how much an offset above 2^53 is too high", async () => {
    const { copy, warnings } = await open({
      hybrid,
      rows: () => {
        return { 3: [1, HIGHEST, 0] };
      },
      scannable: true,
    });

    expect(copy).toBeDefined();
    expect(warnings).toMatch(/Wrong offsets: 1 of \d offsets in the cross-references is far too high\./);
  });

  it('takes an object stream number above 32 bits as out of range', async () => {
    const { copy, warnings } = await open({
      hybrid,
      rows: () => {
        return { 3: [2, PAD + 9n, 0] };
      },
    });

    expect(copy).toBeUndefined();
    expect(warnings).toContain(
      'at index 0 of object stream 9. The inspector uses the cross-reference entry, index 0 of object stream 4294967305.'
    );
  });

  it('takes a generation above 2^53 as out of range, as PDFium does', async () => {
    const { at, warnings } = await open({
      hybrid,
      rows: ({ second }) => {
        return { 3: [1, second, HIGHEST] };
      },
      widths: [1, 8, 8],
    });

    expect(warnings).toContain(
      `at offset ${at.first}. The inspector uses the cross-reference entry, offset ${at.second}, generation 9007199254740991 or more.`
    );
  });

  it('ignores the next free object of a free row, however high', async () => {
    const { warnings } = await open({
      hybrid,
      rows: ({ second }) => {
        return { 3: [1, second, 0], 7: [0, HIGHEST, 0] };
      },
    });

    expect(warnings).toBe('');
  });

  it('says the same about PDFium as with narrow fields', async () => {
    // PDFium rebuilds the cross-references and takes the last copy of the catalogue, which is a number.
    const rows = () => {
      return { 1: [0, 0, 1] };
    };

    const [wide, narrow] = await Promise.all([open({ hybrid, rows }), open({ hybrid, rows, widths: [1, 4, 2] })]);

    expect(narrow.warnings).toContain("PDFium can't open");
    expect(wide.warnings).toBe(narrow.warnings);
  });

  it.each(['1 4294967295 2', '1 4294967304 2', '1 -1 2'])('is rejected with /W [%s]', async (w) => {
    const { document, warnings } = await open({ hybrid, w });

    expect(document.recovered).toBe(!hybrid);
    expect(warnings).toContain('Invalid XRef stream field width');
  });
});

it('says what PDFium reads from an /XRefStm value above 32 bits that the xref table disagrees with', async () => {
  const { at, warnings } = await open({
    conflict: true,
    hybrid: true,
    rows: ({ second }) => {
      return { 3: [1, PAD + BigInt(second), 1] };
    },
  });

  expect(warnings).toContain(
    `The inspector uses the table entry. PDFium uses neither entry as given here. It keeps offset ${at.second}, generation 1 for this number, and may show a different object.`
  );
});
