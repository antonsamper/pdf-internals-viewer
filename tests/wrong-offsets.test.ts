import { localEngine } from '@embedpdf/engine';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// @ts-expect-error local JavaScript fixtures have no declarations
import { classicPdf, withOffsets } from '../scripts/fixtures/pdf-fixtures.mjs';
import { documentActions } from '../src/lib/pdf/document-actions';
import { PdfInspector } from '../src/lib/pdf/inspector';
import { documentIssues } from '../src/lib/pdf/issues';

type Change = (offset: number, index: number) => number;

const fileAt = (path: string) => {
  return new Uint8Array(readFileSync(new URL(path, import.meta.url)));
};

const MINIMAL = fileAt('../public/samples/minimal.pdf');

const latin1 = (text: string) => {
  return new Uint8Array(Buffer.from(text, 'latin1'));
};

const damaged = (change: Change, bytes = MINIMAL): Uint8Array => {
  return withOffsets(bytes, change);
};

const open = (bytes: Uint8Array, password?: string) => {
  return new PdfInspector().open(bytes, 'offsets.pdf', password);
};

const idsOf = ({ objects }: Awaited<ReturnType<typeof open>>) => {
  return objects.map(({ id }) => {
    return id;
  });
};

/** How many pages PDFium loads. */
const pdfiumPages = async (bytes: Uint8Array) => {
  const engine = localEngine();

  try {
    const document = await engine.open({ bytes: bytes.slice().buffer, kind: 'bytes' });

    return (await document.pages.list()).pages.length;
  } catch {
    return 0;
  } finally {
    await engine.destroy();
  }
};

const tooHigh: Change = (offset) => {
  return offset + 1;
};

const CONTENTS = '<< /Length 5 >>\nstream\n0 w n\nendstream';
const PAGE = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R >>';
const OBJECTS = [
  [1, '<< /Type /Catalog /Pages 2 0 R >>'],
  [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
  [3, PAGE],
  [4, CONTENTS],
];

describe('files with wrong offsets in their cross-references', () => {
  it.each<[string, Change, string]>([
    ['every offset 1 too high', tooHigh, '5 of 5 offsets in the cross-references are 1 byte too high.'],
    [
      'every offset but the first 1 too high',
      (offset, index) => {
        return index ? offset + 1 : offset;
      },
      '4 of 5 offsets in the cross-references are 1 byte too high.',
    ],
    [
      'every offset 12 too low',
      (offset) => {
        return offset - 12;
      },
      '5 of 5 offsets in the cross-references are 12 bytes too low.',
    ],
    [
      'offsets wrong by different amounts',
      (offset, index) => {
        return offset + index + 1;
      },
      '5 of 5 offsets in the cross-references are wrong, by different amounts.',
    ],
  ])('finds the page and the objects with %s, as PDFium does', async (_case, change, says) => {
    const healthy = await open(MINIMAL);
    const bytes = damaged(change);
    const document = await open(bytes);

    expect(document).toMatchObject({ pages: ['3 0'], recovered: true, xrefFormat: 'rebuilt' });
    expect(document.objects).toEqual(healthy.objects);
    expect(
      documentIssues(document).map(({ evidence, title }) => {
        return [title, evidence];
      })
    ).toEqual([["Wrong positions in the file's index", `Wrong offsets: ${says} The inspector found the objects by scanning the file.`]]);
    expect(await pdfiumPages(bytes)).toBe(1);
  });

  it('scans when every offset is wrong but some lead to a page through the end of a longer number', async () => {
    // 1 byte into "11 0 obj" is "1 0 obj", whose object the parser still reads.
    const { bytes } = classicPdf([
      [1, CONTENTS],
      [10, '<< /Type /Catalog /Pages 11 0 R >>'],
      [11, '<< /Type /Pages /Kids [12 0 R] /Count 1 >>'],
      [12, PAGE.replace('4 0 R', '1 0 R')],
    ]);
    const rooted = Buffer.from(bytes).toString('latin1').replace('/Root 1 0 R', '/Root 10 0 R');
    const document = await open(damaged(tooHigh, new Uint8Array(Buffer.from(rooted, 'latin1'))));

    expect(document).toMatchObject({ pages: ['12 0'], recovered: true });
    expect(idsOf(document)).toEqual(['1 0', '10 0', '11 0', '12 0']);
    expect(document.warnings).toHaveLength(1);
  });

  describe('in a file of more than ten objects with only its first offset right', () => {
    const page = PAGE.replace('2 0 R', '11 0 R');
    const text = Buffer.from(
      classicPdf([
        [1, '<< /Type /Catalog /Pages 11 0 R >>'],
        [2, page],
        [3, '(three)'],
        [4, CONTENTS],
        ...[5, 6, 7, 8, 9, 10].map((number) => {
          return [number, `(${number})`];
        }),
        [11, '<< /Type /Pages /Kids [12 0 R 13 0 R 2 0 R] /Count 3 >>'],
        [12, page],
        [13, page],
      ]).bytes
    ).toString('latin1');
    const table = text.indexOf('xref\n');
    const allButFirst: Change = (offset, index) => {
      return index ? offset + 1 : offset;
    };

    it.each([
      // 1 byte into "11 0 obj" is "1 0 obj", so the entries lead to two of the pages.
      ['the others 1 too high', damaged(allButFirst, latin1(text)), '12 of 13 offsets in the cross-references are 1 byte too high.'],
      [
        'its line endings changed from LF to CRLF before the table',
        latin1(
          text.slice(0, table).replaceAll('\n', '\r\n') +
            text.slice(table).replace(`startxref\n${table}`, `startxref\n${table + text.slice(0, table).split('\n').length - 1}`)
        ),
        '12 of 13 offsets in the cross-references are wrong, by different amounts.',
      ],
    ])('finds every page with %s, as PDFium does', async (_case, bytes, says) => {
      const document = await open(bytes);

      expect(document).toMatchObject({ pages: ['12 0', '13 0', '2 0'], recovered: true });
      expect(document.objects).toHaveLength(13);
      expect(document.warnings[0]).toBe(`Wrong offsets: ${says} The inspector found the objects by scanning the file.`);
      expect(await pdfiumPages(bytes)).toBe(3);
    });

    it('keeps the entries when a later copy would replace a page they lead to', async () => {
      const document = await open(damaged(allButFirst, latin1(`${text}12 0 obj\n(later)\nendobj\n`)));

      expect(document).toMatchObject({ pages: ['12 0', '13 0'], recovered: false });
    });

    it('takes the later copy when the first offset is wrong too, as PDFium does', async () => {
      const bytes = damaged(tooHigh, latin1(`${text}12 0 obj\n${page.replace('200 200', '300 300')}\nendobj\n`));
      const document = await open(bytes);

      expect(document).toMatchObject({ pages: ['12 0', '13 0', '2 0'], recovered: true });
      expect(await pdfiumPages(bytes)).toBe(3);
    });
  });

  it('keeps the entries of a file that still has a page', async () => {
    const wrongContents = damaged((offset, index) => {
      return index === 3 ? offset + 1 : offset;
    }, classicPdf(OBJECTS).bytes);
    const document = await open(wrongContents);

    expect(document).toMatchObject({ pages: ['3 0'], recovered: false });
    expect(idsOf(document)).toEqual(['1 0', '2 0', '3 0']);
  });

  it('keeps the entries when a scan finds no more', async () => {
    const { bytes } = classicPdf([
      [1, '<< /Type /Catalog >>'],
      [2, '<< /Type /Font >>'],
    ]);
    // Object 2 isn't in the file any more.
    const lost = new Uint8Array(Buffer.from(Buffer.from(bytes).toString('latin1').replace('2 0 obj', 'x x xxx'), 'latin1'));
    const document = await open(lost);

    expect(document).toMatchObject({ pages: [], recovered: false });
    expect(idsOf(document)).toEqual(['1 0']);
    expect(document.warnings).toContain('Object 2 0 could not be resolved.');
  });

  it("says that PDFium may find less when only the page's offset is wrong", async () => {
    const bytes = damaged((offset, index) => {
      return index === 2 ? offset + 1 : offset;
    });
    const document = await open(bytes);

    expect(document.pages).toEqual(['3 0']);
    expect(document.warnings).toContainEqual(expect.stringMatching(/^Cross-reference sections: some offsets are wrong, .+ fewer objects/));
    expect(documentActions(document, new Map()).notes).toContainEqual(expect.stringContaining('PDFium may read fewer objects'));
    expect(await pdfiumPages(bytes)).toBe(0);
  });

  it('keeps the entries when a scan would replace an object they lead to with a later copy', async () => {
    const bytes = damaged(
      (offset, index) => {
        return index === 1 ? offset + 1 : offset;
      },
      new Uint8Array(Buffer.from(Buffer.from(classicPdf(OBJECTS).bytes).toString('latin1') + '4 0 obj\n(later)\nendobj\n', 'latin1'))
    );

    expect(await open(bytes)).toMatchObject({ pages: [], recovered: false });
  });

  it('counts the wrong offsets whose object is not in the file apart', async () => {
    const text = Buffer.from(classicPdf(OBJECTS).bytes).toString('latin1').replace('4 0 obj', 'x x xxx');
    const document = await open(damaged(tooHigh, new Uint8Array(Buffer.from(text, 'latin1'))));

    expect(document.pages).toEqual(['3 0']);
    expect(document.warnings[0]).toMatch(
      /^Wrong offsets: 3 of 4 offsets in the cross-references are 1 byte too high\..+ 1 other offset is wrong too: its object is missing or in an object stream\.$/
    );
  });

  it('leaves entries with offset 0 out when it compares the scan with the entries', async () => {
    const text = Buffer.from(damaged(tooHigh, classicPdf(OBJECTS).bytes)).toString('latin1');
    const unused = text.replace('xref\n0 5\n', 'xref\n5 9\n' + '0000000000 00000 n \n'.repeat(9) + '0 5\n');
    const document = await open(new Uint8Array(Buffer.from(unused, 'latin1')));

    expect(unused).not.toBe(text);
    expect(document).toMatchObject({ pages: ['3 0'], recovered: true });
    expect(document.warnings[0]).toContain('4 of 4 offsets in the cross-references are 1 byte too high.');
  });

  it('keeps the entries when a later trailer names another catalogue', async () => {
    const { bytes } = classicPdf([
      [1, '<< /Type /Catalog /Pages 2 0 R /OpenAction << /S /JavaScript /JS (app.beep\\(0\\)) >> >>'],
      ...OBJECTS.slice(1),
      [5, '<< /Type /Catalog /Pages 2 0 R >>'],
    ]);
    const later = Buffer.from(bytes).toString('latin1') + 'trailer\n<< /Root 5 0 R /Size 6 >>\n';
    const wrongPage = damaged(
      (offset, index) => {
        return index === 2 ? offset + 1 : offset;
      },
      new Uint8Array(Buffer.from(later, 'latin1'))
    );
    const document = await open(wrongPage);

    expect(document).toMatchObject({ catalogId: '1 0', recovered: false });
    const objects = new Map(
      document.objects.map((object) => {
        return [object.id, object];
      })
    );

    expect(documentActions(document, objects).actions).toHaveLength(1);
  });

  it('follows an offset that leads to a long comment before its object', async () => {
    const comment = `%${'x'.repeat(300)}\n`;
    const text = Buffer.from(
      classicPdf([
        [1, '<< /Type /Catalog /Pages 2 0 R >>'],
        [2, '<< /Type /Pages /Kids [] /Count 0 >>'],
      ]).bytes
    ).toString('latin1');
    const at = text.indexOf('2 0 obj');
    const commented = `${text.slice(0, at)}${comment}${text.slice(at)}`.replace(/startxref\n(\d+)/, (_match, offset: string) => {
      return `startxref\n${Number(offset) + comment.length}`;
    });
    const document = await open(new Uint8Array(Buffer.from(commented, 'latin1')));

    expect(document).toMatchObject({ recovered: false });
    expect(idsOf(document)).toEqual(['1 0', '2 0']);
    expect(document.warnings).not.toContainEqual(expect.stringContaining('offsets'));
  });

  it('keeps the entries when a scan finds more objects than the inspector reads', async () => {
    const bodies = [
      ...OBJECTS.slice(0, 3).map(([, body]) => {
        return body;
      }),
      ...Array.from({ length: 99_998 }, () => {
        return '1';
      }),
    ];
    const offsets: number[] = [];
    let text = '%PDF-1.7\n';

    for (const [index, body] of bodies.entries()) {
      offsets.push(text.length + (index === 1 ? 1 : 0));
      text += `${index + 1} 0 obj\n${body}\nendobj\n`;
    }

    // The last object isn't listed.
    const rows = offsets.slice(0, 100_000).map((offset) => {
      return `${String(offset).padStart(10, '0')} 00000 n \n`;
    });
    const file = `${text}xref\n1 100000\n${rows.join('')}trailer\n<< /Root 1 0 R /Size 100001 >>\nstartxref\n${text.length}\n%%EOF\n`;

    expect(await open(new Uint8Array(Buffer.from(file, 'latin1')))).toMatchObject({ pages: [], recovered: false });
  });

  it('finds the page of an encrypted file that opens without a password', async () => {
    const bytes = damaged((offset, index) => {
      return index === 1 ? offset + 1 : offset;
    }, fileAt('./fixtures/encryption/AES-128-empty.pdf'));
    const document = await open(bytes);

    expect(document).toMatchObject({ encrypted: true, locked: false, recovered: true });
    expect(document.pages).toHaveLength(1);
  });

  it.each(['RC4-128', 'AES-128', 'AES-256'])('leaves a locked %s file locked', async (algorithm) => {
    const bytes = damaged(tooHigh, fileAt(`./fixtures/encryption/${algorithm}-password.pdf`));

    expect(await open(bytes)).toMatchObject({ locked: true, objects: [], pages: [] });
  });
});
