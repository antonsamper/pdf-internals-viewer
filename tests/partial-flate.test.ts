import { deflateSync } from 'node:zlib';
import { InspectionDocumentParser, InspectionScanner, PdfRef, inspectionDecodeAttemptCount } from 'pdf-internals-viewer/inspection';
import { describe, expect, it } from 'vitest';

import { classicPdf, imageExportPdf, xrefStreamPdf } from '../scripts/fixtures/pdf-fixtures.mjs';
import { PdfInspector } from '../src/lib/pdf/inspector';
import { documentIssues } from '../src/lib/pdf/issues';

// Lines that differ, so the end of the compressed data holds the end of the text.
const text = Array.from({ length: 8 }, (_, i) => {
  return `BT /F1 12 Tf 72 ${700 - i * 13} Td (line ${i * 7919}) Tj ET\n`;
}).join('');

const CUT = "The stream's Flate data ends before its end marker, so it was probably cut off and some of its decoded data may be missing.";

const base = [
  [1, '<< /Type /Catalog /Pages 2 0 R >>'],
  [2, '<< /Type /Pages /Kids [] /Count 0 >>'],
];

const flate = (data: Buffer | string) => {
  return deflateSync(data);
};

const cutBy = (data: Buffer, bytes: number) => {
  return data.subarray(0, data.length - bytes);
};

const changedAt = (data: Buffer, at: number) => {
  const changed = Buffer.from(data);

  changed[at < 0 ? data.length + at : at] ^= 0x10;

  return changed;
};

const streamOf = (data: Buffer, entries = '/Filter /FlateDecode') => {
  return `<< /Length ${data.length} ${entries} >>\nstream\n${data.toString('latin1')}\nendstream`;
};

const opened = async (data: Buffer, entries?: string) => {
  const inspector = new PdfInspector();

  await inspector.open(classicPdf([...base, [3, streamOf(data, entries)]]).bytes);

  return inspector;
};

const rows = (columns: number) => {
  return `/Filter /FlateDecode /DecodeParms << /Predictor 2 /Colors 1 /Columns ${columns} >>`;
};

describe('Flate data that is cut off or damaged', () => {
  it.each([1, 4, 16, 40])('shows what inflates from data without its last %i bytes, as incomplete', async (bytes) => {
    const inspector = await opened(cutBy(flate(text), bytes));
    const decoded = inspector.readStream('3 0', 'decoded');

    expect(decoded).toMatchObject({ incomplete: true, warning: CUT });
    expect(decoded.error).toBeUndefined();
    expect(decoded.text.length).toBeGreaterThan(0);
    expect(text.startsWith(decoded.text)).toBe(true);
    // Only the 4-byte checksum is missing from the first two.
    expect(decoded.text === text).toBe(bytes <= 4);
    expect(inspector.readStream('3 0', 'raw').warning).toBeUndefined();
  });

  it('gives what is wrong with damaged data', async () => {
    const inspector = await opened(changedAt(flate(text), -1));

    expect(inspector.readStream('3 0', 'decoded')).toMatchObject({
      incomplete: true,
      text,
      warning: "The stream's Flate data is damaged (incorrect data check), so some of its decoded data may be missing or wrong.",
    });
  });

  it('keeps the data that inflated last, which the decompressor had not handed over', async () => {
    const long = Array.from({ length: 20_000 }, (_, i) => {
      return `${(i * 7919) % 100_003} `;
    }).join('');
    const inspector = await opened(changedAt(flate(long), -1));

    expect(inspector.readStream('3 0', 'decoded').byteLength).toBe(long.length);
  });

  it.each(['download', 'image', 'size'] as const)('gives no %s of such data, whether or not it was shown first', async (purpose) => {
    const fixture = imageExportPdf({ data: cutBy(flate(Buffer.alloc(3 * 400 * 300, text)), 6), filter: 'Fl' });
    const reason = `The stream's Flate data is cut off or damaged.${purpose === 'size' ? '' : ' No file was downloaded.'}`;
    const inspector = new PdfInspector();

    await inspector.open(fixture.bytes);
    for (let read = 0; read < 2; read++) {
      const result = inspector.readStream('6 0', 'decoded', purpose);

      expect(result).toMatchObject({ bytes: new Uint8Array(), error: reason });
      expect(result.byteLength).toBeUndefined();
      expect(inspector.readStream('6 0', 'decoded').incomplete).toBe(true);
    }
  });

  it('gives an error when nothing inflates', async () => {
    const cut = await opened(flate(text).subarray(0, 2));
    const junk = await opened(Buffer.from('not Flate data'));

    expect(cut.readStream('3 0', 'decoded')).toMatchObject({ error: 'Flate decoding failed', text: '' });
    expect(junk.readStream('3 0', 'decoded')).toMatchObject({ error: 'incorrect header check', text: '' });
  });

  it('marks the result of a filter chain as incomplete when any of its Flate data is', async () => {
    const outer = await opened(cutBy(flate(flate(text)), 12), '/Filter [/FlateDecode /FlateDecode]');
    const inner = await opened(flate(cutBy(flate(text), 12)), '/Filter [/FlateDecode /FlateDecode]');
    const hex = await opened(Buffer.from(`${cutBy(flate(text), 12).toString('hex')}>`), '/Filter [/ASCIIHexDecode /Fl]');

    for (const inspector of [outer, inner, hex]) {
      const decoded = inspector.readStream('3 0', 'decoded');

      expect(decoded).toMatchObject({ incomplete: true, warning: CUT });
      expect(decoded.text.length).toBeGreaterThan(0);
      expect(text.startsWith(decoded.text)).toBe(true);
    }
  });

  it('keeps only whole predictor rows, and gives an error without one', async () => {
    const data = cutBy(flate(text), 16);
    const short = (await opened(data, rows(20))).readStream('3 0', 'decoded');

    expect(short.byteLength! % 20).toBe(0);
    expect(short.warning).toContain(`${CUT} The data ends partway through a TIFF predictor row`);
    expect((await opened(data, rows(5000))).readStream('3 0', 'decoded').error).toBe('Flate decoding failed');
  });

  it('gives the parser an error for such data, and decodes it once', () => {
    const parsed = new InspectionDocumentParser(
      new InspectionScanner(classicPdf([...base, [3, streamOf(cutBy(flate(text), 9))]]).bytes)
    ).parse();
    const stream = parsed.getObject(PdfRef.of(3, 0)) as unknown as { getDecodedData(): Uint8Array };
    const before = inspectionDecodeAttemptCount();

    for (let read = 0; read < 3; read++) {
      expect(() => {
        return stream.getDecodedData();
      }).toThrow('Flate decoding failed');
    }

    expect(inspectionDecodeAttemptCount()).toBe(before + 1);
  });

  it('gives a stream that was shown the same error in other reads, without decoding it again', async () => {
    const inspector = await opened(cutBy(flate(text), 9));

    inspector.readStream('3 0', 'decoded');
    const attempts = inspectionDecodeAttemptCount();

    inspector.readStream('3 0', 'decoded');
    inspector.readStream('3 0', 'decoded', 'size');
    expect(inspectionDecodeAttemptCount()).toBe(attempts);
  });
});

describe('objects packed in a cut-off Flate object stream', () => {
  const values = ['<< /A (first object) >>', '<< /B (second one) >>', '1234567', '<< /C (the last of them) >>'];

  const container = (change: (data: Buffer) => Buffer) => {
    const offsets = values.map((_, i) => {
      return values.slice(0, i).join('').length;
    });
    const index = offsets
      .map((offset, i) => {
        return `${7 + i} ${offset} `;
      })
      .join('');
    // Stored without compression, a cut takes the same number of bytes off the decoded data, after the 4-byte checksum.
    const data = change(deflateSync(index + values.join(''), { level: 0 }));

    return streamOf(data, `/Type /ObjStm /N ${values.length} /First ${index.length} /Filter /FlateDecode`);
  };

  const packed = async (change: (data: Buffer) => Buffer) => {
    const document = await new PdfInspector().open(xrefStreamPdf([...base, [3, container(change)]], [[3, [7, 8, 9, 10]]]).bytes);

    return {
      document,
      objects: [7, 8, 9, 10].map((number) => {
        return document.objects.find((object) => {
          return object.id === `${number} 0`;
        });
      }),
    };
  };

  const damaged = 'Packed object may be damaged: it is in object stream 3 0, whose Flate data is cut off or damaged.';

  const inDoubt =
    'Packed object may be cut off or damaged: it reaches the end of the decoded data of object stream 3 0, whose Flate data is cut off or damaged.';

  it('lists the objects before the cut, with a stronger warning on the one the cut goes through', async () => {
    const { document, objects } = await packed((data) => {
      return cutBy(data, 4 + values[3].length + 3);
    });

    expect(
      objects.map((object) => {
        return [object?.value.text.trim(), object?.warnings];
      })
    ).toEqual([
      [expect.stringContaining('first object'), [damaged]],
      [expect.stringContaining('second one'), [damaged]],
      ['1234', [inDoubt]],
      [undefined, undefined],
    ]);
    expect(document.warnings).toContain(
      'Failed to parse object 10 0: it comes after the last data that could be decoded from its object stream, whose Flate data is cut off or damaged'
    );
    expect(
      documentIssues(document).filter((issue) => {
        return /^Object from (?:the end of )?a damaged block$/.test(issue.title);
      })
    ).toHaveLength(3);
  });

  it('warns on every object when the data is damaged, wherever that is', async () => {
    const { objects } = await packed((data) => {
      return changedAt(data, -1);
    });

    for (const object of objects) {
      expect(object?.warnings).toEqual([object === objects[3] ? inDoubt : damaged]);
    }
  });

  it('gives no warning when the data is whole', async () => {
    const { objects } = await packed((data) => {
      return data;
    });

    for (const object of objects) {
      expect(object?.warnings).toEqual([]);
    }
  });

  /** A stream whose data holds the word endstream, with its /Length packed in a cut-off object stream beside a dictionary the cut goes through. */
  const withPackedLength = async ([length, stream]: [number, number]) => {
    const data = 'before endstream after'.padEnd(40, '.');
    const packedValues = `${data.length} << /D (cut through) >>`;
    const index = `${length} 0 20 3 `;
    const cut = cutBy(deflateSync(index + packedValues, { level: 0 }), 4 + 8);
    const objects = [
      [3, streamOf(cut, `/Type /ObjStm /N 2 /First ${index.length} /Filter /FlateDecode`)],
      [stream, `<< /Length ${length} 0 R >>\nstream\n${data}\nendstream`],
    ];
    const inspector = new PdfInspector();
    const document = await inspector.open(xrefStreamPdf([...base, ...objects], [[3, [length, 20]]]).bytes);

    return { document, text: inspector.readStream(`${stream} 0`, 'decoded').text };
  };

  it('gives a stream whose /Length is packed there the same data whatever the object numbers', async () => {
    const lengthFirst = await withPackedLength([5, 6]);
    const streamFirst = await withPackedLength([6, 5]);

    expect(lengthFirst.text).toBe('before ');
    expect(streamFirst.text).toBe(lengthFirst.text);
  });

  it('lists the object the cut goes through when a /Length was read from the same object stream first', async () => {
    for (const numbers of [
      [5, 6],
      [6, 5],
    ] as [number, number][]) {
      const { document } = await withPackedLength(numbers);
      const object = document.objects.find((candidate) => {
        return candidate.id === '20 0';
      });

      expect(object?.warnings).toContain(inDoubt);
    }
  });

  it('keeps whole earlier copies when the cross-references are rebuilt', async () => {
    const cut = container((data) => {
      return cutBy(data, 12);
    });
    const { bytes } = classicPdf([...base, [7, '<< /A (whole copy) >>'], [3, cut]]);
    const broken = Buffer.from(bytes);

    broken.write('9'.repeat(9), broken.lastIndexOf('startxref') + 10, 'latin1');
    const document = await new PdfInspector().open(broken);

    expect(document.recovered).toBe(true);
    expect(
      document.objects.find((object) => {
        return object.id === '7 0';
      })?.value.text
    ).toContain('whole copy');
    expect(document.warnings.join('\n')).toContain('the objects stored in object stream 3 0 obj are missing');
  });
});
