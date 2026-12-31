import type { PdfStream } from 'pdf-internals-viewer/inspection';

import { deflateSync } from 'node:zlib';
import {
  InspectionDocumentParser,
  InspectionScanner,
  PdfRef,
  inspectionCompressedLocation,
  inspectionDecodeAttemptCount,
} from 'pdf-internals-viewer/inspection';
import { describe, expect, it, vi } from 'vitest';

import { xrefStreamPdf } from '../scripts/fixtures/pdf-fixtures.mjs';
import { PdfInspector } from '../src/lib/pdf/inspector';

type Body = [number, Buffer | string];

const base: Body[] = [
  [1, '<< /Type /Catalog /Pages 2 0 R >>'],
  [2, '<< /Type /Pages /Kids [] /Count 0 >>'],
];

/** `gap` is how much unused data comes before the first object: it counts towards the limit on decoded data and nothing reads it. */
const objectStream = (
  values: [number, string][],
  { after = '', gap = 0, length }: { after?: string; gap?: number; length?: string } = {}
) => {
  let offset = gap;
  const index = values.map(([number, value]) => {
    const entry = `${number} ${offset}`;

    offset += value.length + 1;

    return entry;
  });
  const head = `${index.join(' ')}\n`;
  const text = values.map(([, value]) => {
    return `${value}\n`;
  });
  const data = Buffer.concat([deflateSync(Buffer.from(head + ' '.repeat(gap) + text.join(''), 'latin1')), Buffer.from(after)]);

  return Buffer.concat([
    Buffer.from(
      `<< /Type /ObjStm /N ${values.length} /First ${head.length} /Filter /FlateDecode /Length ${length ?? data.length} >>\nstream\n`
    ),
    data,
    Buffer.from('\nendstream'),
  ]);
};

/** The file with a startxref that leads nowhere, so its cross-references are rebuilt. */
const damaged = (bytes: Uint8Array) => {
  const end = Buffer.from(bytes).lastIndexOf('startxref');

  return new Uint8Array(Buffer.concat([bytes.subarray(0, end), Buffer.from('startxref\n7\n%%EOF\n')]));
};

const open = async (bytes: Uint8Array) => {
  const decodes = inspectionDecodeAttemptCount();
  const document = await new PdfInspector().open(bytes);

  return { decodes: inspectionDecodeAttemptCount() - decodes, document };
};

const packedObjects = ({ document }: Awaited<ReturnType<typeof open>>) => {
  return document.objects
    .filter(({ provenance }) => {
      return provenance.type === 'decoded';
    })
    .map(({ id, provenance, warnings }) => {
      return { id, provenance, warnings };
    });
};

describe.each([
  ['before', 10],
  ['after', 30],
])('a large packed object beside the /Length of a stream read %s it', (_, small) => {
  const array = `[${'/A 1 '.repeat(2000)}]`;
  const { bytes } = xrefStreamPdf(
    [
      ...base,
      [small, '<< /Length 21 0 R >>\nstream\nabc\nendstream'],
      [
        20,
        objectStream([
          [21, '3'],
          [22, array],
        ]),
      ],
    ],
    new Map([[20, [21, 22]]])
  );

  it.each([
    ['intact', bytes],
    ['damaged', damaged(bytes)],
  ])('is parsed once and has the right source range when the file is %s', async (kind, file) => {
    const start = '21 0 22 2\n'.length + 2;
    const moveTo = vi.spyOn(InspectionScanner.prototype, 'moveTo');

    try {
      const { document } = await open(file);
      const reads = moveTo.mock.calls.filter(([target], index) => {
        const { bytes: scanned } = moveTo.mock.contexts[index];

        // A scanner can start at the first object, so this compares the place in the memory the decoded data is in.
        return scanned.buffer !== file.buffer && scanned.byteLength > array.length && scanned.byteOffset + target === start;
      });
      const object = document.objects.find(({ id }) => {
        return id === '22 0';
      });

      expect(document.recovered).toBe(kind === 'damaged');
      expect(reads).toHaveLength(1);
      expect(object).toMatchObject({
        provenance: { containerId: '20 0', range: { end: start + array.length, start }, type: 'decoded' },
        source: array,
        warnings: [],
      });
    } finally {
      moveTo.mockRestore();
    }
  });
});

it('refuses a limited read of a large packed object that was read before', () => {
  const array = `[${'1 '.repeat(200)}]`;
  const { bytes } = xrefStreamPdf([...base, [20, objectStream([[21, array]])]], new Map([[20, [21]]]));
  const parsed = new InspectionDocumentParser(new InspectionScanner(bytes), { lenient: true }).parse();

  parsed.getObject(PdfRef.of(21, 0));

  const stream = parsed.getObject(PdfRef.of(20, 0)) as PdfStream;

  expect(() => {
    return inspectionCompressedLocation(stream, 0, 21, 100);
  }).toThrow('Unterminated array at EOF');
  expect(Buffer.from(inspectionCompressedLocation(stream, 0, 21).bytes).toString()).toBe(array);
});

it('follows the /Length of an object stream with the word endstream in it when the file is rebuilt', async () => {
  const value = '(one\nendstream two)';
  const text = `21 0 ${value}`;
  const { bytes } = xrefStreamPdf(
    [...base, [3, String(text.length)], [20, `<< /Type /ObjStm /N 1 /First 5 /Length 3 0 R >>\nstream\n${text}\nendstream`]],
    new Map([[20, [21]]])
  );
  const { document } = await open(damaged(bytes));

  expect(
    document.objects.find(({ id }) => {
      return id === '21 0';
    })?.source
  ).toBe(value);
});

it('lists a malformed object that recovery read strictly when two object streams have one number', async () => {
  const first = objectStream([
    [21, '<< /A 1 >>'],
    [22, '<< /A 2 >>'],
  ]);
  const later = objectStream([[31, '<< /B 1 /C >>']]);
  const { bytes } = xrefStreamPdf([...base, [20, first]], new Map([[20, [21, 22]]]));
  const file = Buffer.from(bytes);
  const at = file.lastIndexOf('startxref');
  const { document } = await open(
    new Uint8Array(Buffer.concat([file.subarray(0, at), Buffer.from('20 1 obj\n'), later, Buffer.from('\nendobj\nstartxref\n7\n%%EOF\n')]))
  );

  // The entry of object 21 leads to the first object of the later object stream.
  expect(
    document.objects.find(({ id }) => {
      return id === '21 0';
    })
  ).toMatchObject({ warnings: ['Object stream index does not match xref'] });
});

describe('the limit on decoded data in a file whose cross-references are rebuilt', () => {
  const gap = 25 * 1024 * 1024;
  const large = (count: number, options: { after?: string; length?: string } = {}, others: Body[] = []) => {
    const containers = Array.from({ length: count }, (_, index) => {
      return 100 + index * 10;
    });

    return xrefStreamPdf(
      [
        ...base,
        ...others,
        ...containers.map((container): Body => {
          return [
            container,
            objectStream(
              [
                [container + 1, '7'],
                [container + 2, '(text)'],
              ],
              { gap, ...options }
            ),
          ];
        }),
      ],
      new Map(
        containers.map((container) => {
          return [container, [container + 1, container + 2]];
        })
      )
    );
  };

  it('counts each object stream once, and decodes it once', async () => {
    const { bytes } = large(3);
    const intact = await open(bytes);
    const rebuilt = await open(damaged(bytes));

    expect(rebuilt.document.recovered).toBe(true);
    expect(packedObjects(intact)).toHaveLength(6);
    expect(packedObjects(rebuilt)).toEqual(packedObjects(intact));
    expect(rebuilt.decodes).toBeLessThanOrEqual(intact.decodes);
  });

  it('counts an object stream once when its /Length gives other data than the search for its end', async () => {
    // The data ends with a line end that only the /Length, in object 3, tells apart from the one before endstream.
    const sizes = objectStream(
      [
        [101, '7'],
        [102, '(text)'],
      ],
      { after: '\n' }
    );
    const length = sizes.length - sizes.indexOf('stream\n') - 'stream\n'.length - '\nendstream'.length;
    const { bytes } = large(3, { after: '\n', length: '3 0 R' });
    const file = Buffer.from(bytes);
    const at = file.lastIndexOf('startxref');
    const withLength = new Uint8Array(
      Buffer.concat([file.subarray(0, at), Buffer.from(`3 0 obj\n${length}\nendobj\nstartxref\n7\n%%EOF\n`)])
    );

    expect(packedObjects(await open(withLength))).toHaveLength(6);
  });

  it.each([
    [
      'intact',
      (bytes: Uint8Array) => {
        return bytes;
      },
    ],
    ['damaged', damaged],
  ])('leaves no room for another large stream after 125 MiB of object streams when the file is %s', async (_, change) => {
    const data = deflateSync(Buffer.alloc(gap));
    const stream = Buffer.concat([
      Buffer.from(`<< /Filter /FlateDecode /Length ${data.length} >>\nstream\n`),
      data,
      Buffer.from('\nendstream'),
    ]);
    const inspector = new PdfInspector();

    await inspector.open(change(large(5, {}, [[50, stream]]).bytes));

    expect(inspector.readStream('50 0', 'decoded', 'size').error).toBe('Document reached the 128 MiB total decoded-data limit');
  });

  it('still stops recovery at the limit', async () => {
    const { bytes } = large(7);
    const intact = await open(bytes);
    const rebuilt = await open(damaged(bytes));

    expect(packedObjects(rebuilt)).toHaveLength(10);
    expect(rebuilt.decodes).toBeLessThanOrEqual(intact.decodes);
  });
});
