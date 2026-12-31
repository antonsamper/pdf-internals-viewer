import { describe, expect, it } from 'vitest';

// @ts-expect-error Node ESM fixture generators have no declaration file.
import { xrefSectionsPdf } from '../scripts/fixtures/action-fixtures.mjs';
import { documentActions } from '../src/lib/pdf/document-actions';
import { PdfInspector } from '../src/lib/pdf/inspector';
import { documentIssues } from '../src/lib/pdf/issues';

// PDFium (@embedpdf/engine) opened each file here. It ran the second script where Issues says that it reads another copy of object 4, and
// the first where the inspector stays quiet.

const script = (text: string) => {
  return `<< /Type /Action /S /JavaScript /JS (app.alert\\("${text}"\\);) >>`;
};

const OBJECTS = [
  ['catalogue', 1, '<< /Type /Catalog /Pages 2 0 R /OpenAction 4 0 R >>'],
  ['tree', 2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
  ['page', 3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>'],
  ['first', 4, script('first')],
];
const LISTED = { 1: 'catalogue', 2: 'tree', 3: 'page', 4: 'first' };
/** A copy of the action that no section lists. A rebuild takes it, as it's the last one. */
const LATER_COPY = `4 0 obj\n${script('second')}\nendobj\n`;

/** Object numbers with the key of an object, or an offset. No object starts at offset 3. */
type Entries = Record<number, number | string>;

/** A file with two xref tables. `older` replaces some entries of the first one, and `newer` has those of the second. */
const inspect = async (older: Entries, newer: Entries, tail = LATER_COPY) => {
  const sections = [{ objects: OBJECTS, table: { ...LISTED, ...older } }, { table: newer }];
  const { bytes, offsets } = xrefSectionsPdf({ sections, tail }) as { bytes: Uint8Array; offsets: Record<string, number> };
  const document = await new PdfInspector().open(bytes, 'rebuild.pdf');
  const objects = new Map(
    document.objects.map((object) => {
      return [object.id, object];
    })
  );

  return {
    issues: documentIssues(document),
    notes: documentActions(document, objects).notes,
    offsets: { ...offsets, second: Buffer.from(bytes).lastIndexOf(tail, undefined, 'latin1') },
    rebuild: document.pdfiumRebuild,
  };
};

describe('a rebuild after an entry that does not lead to its object', () => {
  it.each([
    ['the page tree', { 2: 3 }, 'PDFium counts no pages, so it', 'no-pages', 2, 'tree'],
    ['the catalogue', { 1: 3 }, "The catalogue's cross-reference entry doesn't lead to it, so PDFium", 'missing-root', 1, 'catalogue'],
  ])('lists what PDFium reads differently when it is the one for %s', async (_, newer, cause, reason, objectNumber, key) => {
    const { issues, notes, offsets, rebuild } = await inspect({}, newer);
    const rebuilds = `${cause} rebuilds the cross-references by scanning the file`;
    const evidence = issues.map((issue) => {
      return issue.evidence;
    });

    expect(rebuild).toMatchObject({ reason });
    expect(evidence).toContainEqual(
      expect.stringMatching(new RegExp(`^Object ${objectNumber} 0: PDFium reads a different .* at offset ${offsets[key]}\\.`))
    );
    expect(evidence).toContain(
      `Object 4 0: PDFium reads a different object for this number. ${rebuilds} and takes the last copy, at offset ${offsets.second}. The inspector uses the cross-reference entry, offset ${offsets.first}.`
    );
    expect(notes[0]).toContain(rebuilds);
    expect(notes[0]).toContain('so PDFium may run actions that are not listed.');
  });

  it('lists what PDFium reads differently when it is the first of the oldest table, although a newer one is right', async () => {
    const { issues, notes, offsets, rebuild } = await inspect({ 1: 3 }, { 1: 'catalogue' });
    const cause =
      "The first in-use entry of the oldest xref table doesn't lead to its object, so PDFium rebuilds the cross-references by scanning the file";

    expect(rebuild).toEqual({ count: 1, ids: ['4 0'], reason: 'first-entry' });
    expect(issues).toEqual([
      expect.objectContaining({
        evidence: `Object 4 0: PDFium reads a different object for this number. ${cause} and takes the last copy, at offset ${offsets.second}. The inspector uses the cross-reference entry, offset ${offsets.first}.`,
        title: 'Chrome reads some objects differently',
      }),
    ]);
    expect(notes[0]).toContain(`${cause} and reads a different object for object number 4.`);
  });

  it.each([
    ['the first entry is wrong but the scan finds the same objects', { 1: 3 }, { 1: 'catalogue' }, ''],
    ['another entry of the oldest table is wrong', { 3: 3 }, { 3: 'page' }, LATER_COPY],
    ['every entry is right', {}, { 4: 'first' }, LATER_COPY],
  ])('stays quiet when %s', async (_, older, newer, tail) => {
    const { issues, notes, rebuild } = await inspect(older, newer, tail);

    expect(rebuild).toBeUndefined();
    expect(issues).toEqual([]);
    expect(notes).toEqual([]);
  });

  it.each([
    ['no object', 3],
    ['another object', 'page'],
  ])('names no other object when the file has no catalogue and its entry leads to %s, as PDFium cannot open it', async (_, entry) => {
    const sections = [{ objects: OBJECTS.slice(1), table: { ...LISTED, 1: entry } }];
    const { bytes } = xrefSectionsPdf({ sections, tail: LATER_COPY }) as { bytes: Uint8Array };
    const document = await new PdfInspector().open(bytes, 'rebuild.pdf');

    expect(document.pdfiumRebuild).toBeUndefined();
  });

  it('names no other object when only a newer section has the catalogue, in an encrypted object stream, as PDFium cannot open it', async () => {
    const [[, , catalogue], ...others] = OBJECTS;
    const sections = [
      { objects: others, table: { 2: 'page', 3: 'page', 4: 'first' } },
      {
        objects: [['packed', 10, [[1, catalogue]]]],
        stream: { id: 11, keys: '/Size 60 /W [1 4 2]', rows: { 1: 'packed.1' } },
        table: { 2: 'tree', 10: 'packed' },
      },
    ];
    const { bytes } = xrefSectionsPdf({ encrypt: true, sections, tail: '4 0 obj\n<< >>\nendobj\n' }) as { bytes: Uint8Array };
    const document = await new PdfInspector().open(bytes, 'encrypted.pdf');

    expect(document.pages).toHaveLength(1);
    expect(document.pdfiumRebuild).toBeUndefined();
  });

  it('says nothing about a rebuild when the oldest table lists its first number twice, as PDFium may check the other row', async () => {
    const sections = [{ objects: OBJECTS, table: LISTED }];
    const { bytes, offsets } = xrefSectionsPdf({ sections, tail: LATER_COPY }) as { bytes: Uint8Array; offsets: Record<string, number> };
    const row = `${String(offsets.catalogue).padStart(10, '0')} 00000 n \n`;
    const text = Buffer.from(bytes)
      .toString('latin1')
      .replace(`1 1\n${row}`, `1 1\n${row.replace(' 00000', ' 00001')}1 1\n0000000003 00000 n \n`);
    const document = await new PdfInspector().open(new Uint8Array(Buffer.from(text, 'latin1')), 'repeated.pdf');

    expect(document.pdfiumRebuild?.reason).not.toBe('first-entry');
  });

  it.each([false, true])('stays quiet when an entry leads past the first digit of its object, encrypted: %s', async (encrypt) => {
    const objects = [
      ['catalogue', 1, '<< /Type /Catalog /Pages 2 0 R /OpenAction 12 0 R >>'],
      ...OBJECTS.slice(1, 3),
      ['action', 12, script('first')],
    ];
    const build = (action: number) => {
      const sections = [{ objects, table: { 1: 3, 2: 'tree', 3: 'page', 12: action } }, { table: { 1: 'catalogue' } }];

      return xrefSectionsPdf({ encrypt, sections }) as { bytes: Uint8Array; offsets: Record<string, number> };
    };

    const { bytes } = build(build(0).offsets.action + 1);
    const document = await new PdfInspector().open(bytes, 'digit.pdf');

    expect(document.pdfiumRebuild).toBeUndefined();
  });

  it('stays quiet about an object with a comment before it', async () => {
    const objects = OBJECTS.map(([key, id, body]) => {
      return [key, `% note\n${id}`, body];
    });
    const sections = [{ objects, table: { ...LISTED, 1: 3 } }, { table: { 1: 'catalogue' } }];
    const { bytes } = xrefSectionsPdf({ sections }) as { bytes: Uint8Array };
    const document = await new PdfInspector().open(bytes, 'comment.pdf');

    expect(document.pages).toHaveLength(1);
    expect(document.pdfiumRebuild).toBeUndefined();
  });

  it('names the first object in the file when its entry gives offset 0, although only a comment is between them', async () => {
    const { rebuild } = await inspect({}, { 1: 0 });

    expect(rebuild).toEqual({ catalogue: '1 0', count: 1, ids: ['4 0'], reason: 'missing-root' });
  });

  it.each(['@@@', '[/Catalog]'])('names no other object when the catalogue is %s, as PDFium cannot open the file', async (body) => {
    const sections = [{ objects: [['catalogue', 1, body], ...OBJECTS.slice(1)], table: LISTED }];
    const { bytes } = xrefSectionsPdf({ sections, tail: LATER_COPY }) as { bytes: Uint8Array };
    const document = await new PdfInspector().open(bytes, 'no-dictionary.pdf');

    expect(document.pdfiumRebuild?.ids ?? []).toEqual([]);
  });

  // PDFium can't open either file. The inspector can't be sure of that when the catalogue starts with an unknown word.
  it.each([
    ['[/Catalog]', { count: 0, ids: [], unusableCatalogue: 'certain' }],
    ['@@@', { limited: true, unusableCatalogue: 'possible' }],
  ])('says that PDFium cannot or may not open a file with %s as its catalogue', async (body, expected) => {
    const sections = [{ objects: [['catalogue', 1, body], ...OBJECTS.slice(1)], table: { ...LISTED, 1: 3 } }];
    const { bytes } = xrefSectionsPdf({ sections, tail: LATER_COPY }) as { bytes: Uint8Array };
    const document = await new PdfInspector().open(bytes, 'unusable.pdf');

    expect(document.pdfiumRebuild).toMatchObject({ ...expected, reason: 'first-entry' });
  });

  /** A file with an xref stream and the catalogue in object stream 10, whose entry gives offset 3 or leads `past` bytes into it. */
  const withPackedCatalogue = async (objectStream: string, past?: number) => {
    const at: Record<number, number> = {};
    let text = '%PDF-1.7\n';
    const add = (id: number, body: string) => {
      at[id] = text.length;
      text += `${id} 0 obj\n${body}\nendobj\n`;
    };

    for (const [, id, body] of OBJECTS.slice(1)) {
      add(Number(id), String(body));
    }

    const stream = past === undefined ? 3 : text.length + past;

    text += objectStream;

    const start = text.length;
    const rows = [
      [2, 10, 0],
      [1, at[2], 0],
      [1, at[3], 0],
      [1, at[4], 0],
      [1, stream, 0],
      [1, start, 0],
    ];
    const data = String.fromCodePoint(
      ...rows.flatMap(([type, value, last]) => {
        return [type, value >> 8, value & 255, last];
      })
    );

    add(11, `<< /Type /XRef /W [1 2 1] /Size 12 /Index [1 4 10 2] /Root 1 0 R /Length ${data.length} >>\nstream\n${data}\nendstream`);
    text += `startxref\n${start}\n%%EOF\n${LATER_COPY}`;

    return new PdfInspector().open(new Uint8Array(Buffer.from(text, 'latin1')), 'packed.pdf');
  };

  /** The object stream with the catalogue, or another object, `count` as its /N and `space` before the object's end. */
  const packed = (count: string, id = 1, space = '') => {
    const data = `${id} 0 ${String(OBJECTS[0][2]).replace(' >>', `${space} >>`)}`;

    return `10 0 obj\n<< /Type /ObjStm /N ${count} /First 4 /Length ${data.length} >>\nstream\n${data}\nendstream\nendobj\n`;
  };

  it('lists what PDFium reads differently when the wrong entry is for the object stream with the catalogue', async () => {
    const { pdfiumRebuild } = await withPackedCatalogue(packed('1'));

    expect(pdfiumRebuild).toEqual({ catalogue: '1 0', count: 2, ids: ['4 0', '10 0'], reason: 'missing-root' });
  });

  it('lists only the object that differs when the entry leads past the first digit of the object stream', async () => {
    const { pdfiumRebuild } = await withPackedCatalogue(packed('1'), 1);

    expect(pdfiumRebuild).toEqual({ count: 1, ids: ['4 0'], reason: 'missing-root' });
  });

  it('lists only the object that differs when the header of the object stream gives another number', async () => {
    const { pdfiumRebuild } = await withPackedCatalogue(packed('1').replace('10 0 obj', '15 0 obj'), 0);

    expect(pdfiumRebuild).toEqual({ count: 1, ids: ['4 0'], reason: 'missing-root' });
  });

  // PDFium can't open these.
  it.each([
    ['the file has no such object stream', ''],
    ['the last copy of that object stream has another object', packed('1') + packed('1', 5)],
  ])('stays quiet when %s', async (_, objectStreams) => {
    const { pdfiumRebuild } = await withPackedCatalogue(objectStreams);

    expect(pdfiumRebuild).toBeUndefined();
  });

  // PDFium can't open the first, and reads the second script in the other.
  it.each([
    ['PDFium may not read the index of the object stream', packed('1.0')],
    ['the inspector reads no object as long as the catalogue', packed('1', 1, ' '.repeat(300_000))],
  ])('says the list is incomplete when %s', async (_, objectStreams) => {
    const { pdfiumRebuild } = await withPackedCatalogue(objectStreams);

    expect(pdfiumRebuild).toMatchObject({ limited: true, reason: 'missing-root' });
  });
});
