import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';

import { ENCRYPT_TRAILER, encryptBody } from '../scripts/fixtures/encrypt-fixture.mjs';
import { classicPdf, imageExportPdf, predictedStreamsPdf, predictorPdf, xrefStreamPdf } from '../scripts/fixtures/pdf-fixtures.mjs';
import { cutRowDownloadText } from '../src/lib/file-size';
import { readSamples } from '../src/lib/image-export';
import { imageDownloadPlan } from '../src/lib/pdf/image-download';
import { picturePixels } from '../src/lib/pdf/image-pixels';
import { PdfInspector } from '../src/lib/pdf/inspector';
import { documentIssues } from '../src/lib/pdf/issues';
import { shownNote } from '../src/lib/use-download-notices';

const XREF_TITLE = 'Bytes left over at the end of the index';
const OBJECT_TITLE = 'Bytes left over in a block of objects';
const DAMAGED_TITLE = 'Block of objects cut off or damaged';
const MORE_TITLE = 'More blocks with bytes left over';

const shortRow = (bytes: number, row: number) => {
  return (
    `The data ends partway through a PNG predictor row: the last row has ${bytes} of its ${row} bytes, including its filter-type byte. ` +
    `Those ${bytes} bytes are left out of the decoded data.`
  );
};

const base: [number, string][] = [
  [1, '<< /Type /Catalog /Pages 2 0 R >>'],
  [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
  [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>'],
];

const streamBody = (dictionary: string, data: Buffer) => {
  return `<< ${dictionary} /Length ${data.length} >>\nstream\n${data.toString('latin1')}\nendstream`;
};

/** Rows of 7 bytes with a PNG filter-type byte each, then 3 bytes of a row that is cut off. */
const cutRows = (data: Buffer) => {
  const rows = Array.from({ length: Math.ceil(data.length / 7) }, (_, row) => {
    return Buffer.concat([Buffer.from([0]), data.subarray(row * 7, row * 7 + 7), Buffer.alloc(Math.max(0, row * 7 + 7 - data.length), 32)]);
  });

  return deflateSync(Buffer.concat([...rows, Buffer.alloc(3)]));
};

const CUT_ROWS = '/Filter /FlateDecode /DecodeParms << /Predictor 12 /Columns 7 >>';

/** A file built up from its start, with a cross-reference stream whose last row is cut off wherever one is added. */
class FileBuilder {
  offsets = new Map<number, number>();
  private text = '%PDF-1.7\n';
  add(number: number, body: string) {
    this.offsets.set(number, this.text.length);
    this.text += `${number} 0 obj\n${body}\nendobj\n`;

    return this;
  }
  /** `packed` lists objects by number with the number of the stream that their entries say they are packed in. */
  addCutXref(number: number, listed: number[], entries = '', packed: [number, number][] = []) {
    const rows = Buffer.concat([
      ...listed.map((id) => {
        const row = Buffer.alloc(7);

        row[0] = 1;
        row.writeUInt32BE(id === number ? this.text.length : this.offsets.get(id)!, 1);

        return row;
      }),
      ...packed.map(([, container]) => {
        const row = Buffer.alloc(7);

        row[0] = 2;
        row.writeUInt32BE(container, 1);

        return row;
      }),
    ]);
    const ranges = [
      ...listed,
      ...packed.map(([id]) => {
        return id;
      }),
    ]
      .map((id) => {
        return `${id} 1`;
      })
      .join(' ');

    return this.add(
      number,
      streamBody(`/Type /XRef /Size 200 /Root 1 0 R /W [1 4 2] /Index [${ranges}] ${entries} ${CUT_ROWS}`, cutRows(rows))
    );
  }
  addText(text: string) {
    this.text += text;

    return this;
  }
  get length() {
    return this.text.length;
  }
  end(startXref: number) {
    return new Uint8Array(Buffer.from(`${this.text}startxref\n${startXref}\n%%EOF\n`, 'latin1'));
  }
}

/** An object stream of three objects whose decoded data ends inside its index, or after its objects. */
const cutObjectStream = (inIndex: boolean) => {
  const data = Buffer.from('20 0 21 7 22 14 (one)  (two)  (three)       ', 'latin1');

  return streamBody(`/Type /ObjStm /N 3 /First 16 ${CUT_ROWS}`, cutRows(inIndex ? data.subarray(0, 7) : data));
};

const withBase = () => {
  const file = new FileBuilder();

  for (const [number, body] of base) {
    file.add(number, body);
  }

  return file;
};

/** The file with each stream's `endobj` misspelt. */
const withoutEnd = (bytes: Uint8Array) => {
  return new Uint8Array(Buffer.from(Buffer.from(bytes).toString('latin1').replaceAll('endstream\nendobj', 'endstream\nendxxx'), 'latin1'));
};

const issuesOf = async (bytes: Uint8Array) => {
  return documentIssues(await new PdfInspector().open(bytes))
    .filter(({ title }) => {
      return [DAMAGED_TITLE, MORE_TITLE, OBJECT_TITLE, XREF_TITLE].includes(title);
    })
    .map(({ evidence, objectId, severity, title }) => {
      return { evidence, objectId, severity, title };
    });
};

const xrefIssue = (objectId: string, message: string) => {
  return { evidence: `Cut-off row in this cross-reference stream: ${message}`, objectId, severity: 'warning', title: XREF_TITLE };
};

const objectIssue = (objectId: string, message: string) => {
  return { evidence: `Cut-off row in this object stream: ${message}`, objectId, severity: 'warning', title: OBJECT_TITLE };
};

const unindexedIssue = (offset: number, message: string) => {
  return {
    evidence: `Cut-off row in the cross-reference stream at byte offset ${offset.toLocaleString('en-US')}: ${message}`,
    objectId: undefined,
    severity: 'warning',
    title: XREF_TITLE,
  };
};

describe('Issues for cross-reference and object streams with a cut-off last row', () => {
  it('lists both kinds on their objects', async () => {
    expect(await issuesOf(predictedStreamsPdf({ objStm: { columns: 10, extra: 4 }, xref: { columns: 7, extra: 3 } }).bytes)).toEqual([
      objectIssue('4 0', shortRow(4, 11)),
      xrefIssue('5 0', shortRow(3, 8)),
    ]);
  });

  it('lists none when the rows fit, also after a file with cut-off ones', async () => {
    const inspector = new PdfInspector();
    const whole = predictedStreamsPdf({ objStm: { columns: 10 }, xref: { columns: 7 } }).bytes;
    const withoutXref = new Uint8Array(
      Buffer.from(Buffer.from(classicPdf(base).bytes).toString('latin1').replace('startxref', 'startxxxx'))
    );

    for (const bytes of [whole, withoutXref]) {
      await inspector.open(predictedStreamsPdf({ xref: { columns: 7, extra: 3 } }).bytes);
      const document = await inspector.open(bytes);

      expect(JSON.stringify(document)).not.toContain('Cut-off row');
    }
  });

  it('lists a cross-reference stream whose entries run into the row, in the recovered file', async () => {
    const { bytes } = predictedStreamsPdf({ xref: { columns: 7, cut: 2 } });
    const document = await new PdfInspector().open(bytes);

    expect(document.recovered).toBe(true);
    expect(document.pages).toEqual(['3 0']);
    expect(await issuesOf(bytes)).toEqual([xrefIssue('5 0', shortRow(6, 8))]);
  });

  it('gives the offset of a cross-reference stream that is not an indexed object', async () => {
    const file = withBase();
    const older = file.length;

    file.addCutXref(5, [1, 2, 3, 5]);
    const newer = file.length;

    // The newer section gives number 5 to its own stream.
    file.addCutXref(5, [5], `/Prev ${older}`);

    expect(await issuesOf(file.end(newer))).toEqual([unindexedIssue(older, shortRow(3, 8)), xrefIssue('5 0', shortRow(3, 8))]);
  });

  it.each<[string, [number, number][]]>([
    ['', []],
    [' that an entry names as an object stream', [[20, 5]]],
  ])('lists the /XRefStm stream of a hybrid-reference file%s', async (_, packed) => {
    const file = withBase();
    const stream = file.length;

    file.addCutXref(5, [5], '', packed);
    const table = file.length;
    const rows = base
      .map(([number]) => {
        return `${String(file.offsets.get(number)).padStart(10, '0')} 00000 n \n`;
      })
      .join('');

    file.addText(`xref\n0 4\n0000000000 65535 f \n${rows}trailer\n<< /Size 6 /Root 1 0 R /XRefStm ${stream} >>\n`);

    expect(await issuesOf(file.end(table))).toEqual([xrefIssue('5 0', shortRow(3, 8))]);
  });

  it('lists a cross-reference stream that an entry names as an object stream', async () => {
    const file = withBase();
    const start = file.length;

    file.addCutXref(9, [1, 2, 3, 9], '', [[20, 9]]);

    expect(await issuesOf(file.end(start))).toEqual([xrefIssue('9 0', shortRow(3, 8))]);
  });

  it('lists a cross-reference stream with the number of an object stream that an older entry names', async () => {
    const file = withBase().add(4, cutObjectStream(false));
    const older = file.length;

    file.addCutXref(5, [1, 2, 3, 4, 5], '', [[20, 4]]);
    const newer = file.length;

    file.addCutXref(4, [4], `/Prev ${older}`);

    expect(await issuesOf(file.end(newer))).toEqual([xrefIssue('4 0', shortRow(3, 8)), xrefIssue('5 0', shortRow(3, 8))]);
  });

  it('lists the first 100 cross-reference streams and counts the rest', async () => {
    const file = withBase();
    let previous = file.length;

    file.addCutXref(5, [1, 2, 3, 5]);
    for (let section = 0; section < 102; section++) {
      const offset = file.length;

      file.addCutXref(5, [5], `/Prev ${previous}`);
      previous = offset;
    }

    const issues = await issuesOf(file.end(previous));

    expect(issues).toHaveLength(101);
    expect(issues[99]).toMatchObject({ evidence: 'Cut-off rows not listed: 3 more streams have one.', title: MORE_TITLE });
  });

  it('lists an object stream whose objects are all in the cut-off row', async () => {
    const packed = '20 0 (text)';
    const data = deflateSync(Buffer.from(`\0${packed.slice(0, 5)}\0${packed.slice(5, 8)}`, 'latin1'));
    const { bytes } = xrefStreamPdf(
      [...base, [4, streamBody('/Type /ObjStm /N 1 /First 5 /Filter /FlateDecode /DecodeParms << /Predictor 12 /Columns 5 >>', data)]],
      new Map([[4, [20]]])
    );

    expect(await issuesOf(bytes)).toEqual([objectIssue('4 0', shortRow(4, 6))]);
  });

  it('lists an object stream the recovery scan could not read because its index is cut off', async () => {
    const file = withBase().add(4, cutObjectStream(true));
    const bytes = file.end(1);
    const document = await new PdfInspector().open(bytes);

    expect(document.recovered).toBe(true);
    expect(document.warnings.join(' ')).toContain('object stream 4 0 obj are missing');
    expect(await issuesOf(bytes)).toEqual([objectIssue('4 0', shortRow(3, 8))]);
  });

  it('lists an object stream that the recovery scan and the inspector both read once', async () => {
    const bytes = withBase().add(4, cutObjectStream(false)).end(1);

    expect(await issuesOf(bytes)).toEqual([objectIssue('4 0', shortRow(3, 8))]);
  });

  it('lists streams without endobj once, on their objects', async () => {
    const recovered = withoutEnd(withBase().add(4, cutObjectStream(false)).end(1));
    const whole = withoutEnd(predictedStreamsPdf({ xref: { columns: 7, extra: 3 } }).bytes);

    expect(await issuesOf(recovered)).toEqual([objectIssue('4 0', shortRow(3, 8))]);
    expect(await issuesOf(whole)).toEqual([xrefIssue('5 0', shortRow(3, 8))]);
  });

  it('lists an object stream read for a packed /Length, when none of its objects can be read', async () => {
    const { bytes } = xrefStreamPdf(
      [...base, [4, cutObjectStream(true)], [6, '<< /Length 20 0 R >>\nstream\nabc\nendstream']],
      new Map([[4, [20]]])
    );
    const document = await new PdfInspector().open(bytes);

    expect(
      document.objects.some(({ id }) => {
        return id === '20 0';
      })
    ).toBe(false);
    expect(await issuesOf(bytes)).toEqual([objectIssue('4 0', shortRow(3, 8))]);
  });

  it('names the cause when the encrypted data of an object stream is cut off', async () => {
    const packed = Buffer.from('20 0 21 4 (ab)(cdefghijklmnopqrstuvwxyz0123456789)'.padEnd(70), 'latin1');
    const body = streamBody(`/Type /ObjStm /N 2 /First 10 ${CUT_ROWS}`, cutRows(packed));
    const objects = [...base, [4, encryptBody(4, 0, body, { extraStreamBytes: -16 })]] as [number, string][];
    const issues = await issuesOf(xrefStreamPdf(objects, new Map([[4, [20, 21]]]), ENCRYPT_TRAILER).bytes);

    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ objectId: '4 0', title: DAMAGED_TITLE });
    expect(issues[0]!.evidence).toMatch(
      /^Cut-off row in this object stream, whose encrypted data is cut off or damaged: The data ends partway through a PNG predictor row/
    );
  });

  it('names the cause when the Flate data of an object stream is cut off', async () => {
    const data = cutRows(Buffer.from('20 0 21 4 (ab)(cdefghijklmnopqrstuvwxyz0123456789)'.padEnd(70), 'latin1'));
    const body = streamBody(`/Type /ObjStm /N 2 /First 10 ${CUT_ROWS}`, data.subarray(0, data.length - 12));
    const issues = await issuesOf(xrefStreamPdf([...base, [4, body]], new Map([[4, [20, 21]]])).bytes);

    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ objectId: '4 0', title: DAMAGED_TITLE });
    expect(issues[0]!.evidence).toMatch(
      /^Cut-off row in this object stream, whose Flate data is cut off or damaged: The data ends partway through a PNG predictor row/
    );
  });

  it('lists an encrypted object stream', async () => {
    const packed = Buffer.from('20 0 (text)          ', 'latin1');
    const objects = [
      ...base,
      [4, encryptBody(4, 0, streamBody(`/Type /ObjStm /N 1 /First 5 ${CUT_ROWS}`, cutRows(packed)))] as [number, string],
    ];
    const { bytes } = xrefStreamPdf(objects, new Map([[4, [20]]]), ENCRYPT_TRAILER);

    expect(await issuesOf(bytes)).toEqual([objectIssue('4 0', shortRow(3, 8))]);
  });
});

const imageOf = async (data: number[]) => {
  const inspector = new PdfInspector();
  const document = await inspector.open(
    imageExportPdf({
      data: Buffer.from(data),
      extra: '/DecodeParms << /Predictor 15 /Colors 3 /Columns 1 >>',
      height: 2,
      width: 1,
    }).bytes
  );
  const plan = imageDownloadPlan(
    document.objects.find(({ id }) => {
      return id === '6 0';
    })!,
    new Map()
  );

  if (plan.format !== 'png') {
    throw new Error('Expected a PNG export.');
  }

  const { height, image, width } = plan.pixels;
  const result = inspector.readStream('6 0', 'decoded', 'image');
  const exported = async () => {
    const pixels = new Uint8ClampedArray(width * height * 4);
    const samples = await readSamples(image!, result, async (id) => {
      return inspector.readStream(id, 'decoded', 'download');
    });

    picturePixels({ height, image: samples, width }, pixels);

    return pixels;
  };

  return { exported, result };
};

describe('downloads and image exports without a cut-off last row', () => {
  it.each(['download', 'size'] as const)('says so in a %s read', async (purpose) => {
    const inspector = new PdfInspector();

    await inspector.open(predictorPdf('/Predictor 12 /Columns 2').bytes);
    const result = inspector.readStream('4 0', 'decoded', purpose);

    expect(result.error).toBeUndefined();
    expect(result.byteLength).toBe(4);
    expect(result.warning).toBe(shortRow(2, 3));
  });

  it('exports an image whose whole rows fill it, with the note', async () => {
    const { exported, result } = await imageOf([0, 1, 2, 3, 0, 4, 5, 6, 0, 7]);

    expect(result.warning).toBe(shortRow(2, 4));
    expect(await exported()).toEqual(new Uint8ClampedArray([1, 2, 3, 255, 4, 5, 6, 255]));
  });

  it('says why an image is short of pixels', async () => {
    const { exported, result } = await imageOf([0, 1, 2, 3, 0, 4, 5]);

    expect(result.warning).toBe(shortRow(3, 4));
    await expect(exported()).rejects.toThrow(`its data doesn't match its size. ${shortRow(3, 4)}`);
  });

  it('keeps the error of an image that is short of whole rows as it is', async () => {
    const { exported, result } = await imageOf([0, 1, 2, 3]);

    expect(result.warning).toBeUndefined();
    await expect(exported()).rejects.toThrow(/^its data doesn't match its size\.$/);
  });

  it('puts the size and what is missing first in the size line', () => {
    expect(cutRowDownloadText(6, 'Why.')).toBe('Download: 6 B, without the cut-off last row. Why.');
    expect(cutRowDownloadText(undefined, 'Why.')).toBeUndefined();
    expect(cutRowDownloadText(6, undefined)).toBeUndefined();
    expect(cutRowDownloadText(2048, 'Why.', 300)).toBe('Download: 2.0 KiB, without the cut-off last row · In PDF: 300 B. Why.');
  });

  it('shows a kept note only until the size read ends', () => {
    const kept = { expanded: true, text: 'Kept.' };

    expect(shownNote(undefined, kept, false)).toBe('Kept.');
    expect(shownNote('Read.', kept, false)).toBe('Read.');
    expect(shownNote(undefined, kept, true)).toBeUndefined();
    expect(shownNote(undefined, undefined, false)).toBeUndefined();
  });
});
