import { describe, expect, it } from 'vitest';

// @ts-expect-error Node ESM fixture generators have no declaration file.
import { freedCatalogPdf, hybridLayoutPdf } from '../scripts/fixtures/action-fixtures.mjs';
import { documentActions } from '../src/lib/pdf/document-actions';
import { PdfInspector } from '../src/lib/pdf/inspector';
import { documentIssues } from '../src/lib/pdf/issues';

// The expectations follow what PDFium (@embedpdf/engine) does with each fixture: the plain catalogue has a 612 by 792 page,
// and the scripted copy after it, which a rebuild reads, a 300 by 300 page and a JavaScript /OpenAction.

const inspect = async (bytes: Uint8Array) => {
  const document = await new PdfInspector().open(bytes, 'xrefstm.pdf');
  const objects = new Map(
    document.objects.map((object) => {
      return [object.id, object];
    })
  );

  return { actions: documentActions(document, objects), document };
};

type Stream = { widths?: string; extra?: string; unsized?: boolean; unreadable?: boolean };
type Fixture = { bytes: Uint8Array; catalogs: Record<string, number> };

/** The plain catalogue in the oldest section, and a newer hybrid section whose /XRefStm stream gives no catalogue entry. */
const newerStream = (stream: Stream, copies?: [string, number][]): Fixture => {
  return freedCatalogPdf({
    ...(copies ? { copies } : {}),
    sections: [
      { catalogue: 'plain', format: 'table' },
      { catalogue: 'omit', format: 'hybrid', xrefStm: 'omit', ...stream },
    ],
  });
};

const latin1 = (bytes: Uint8Array) => {
  return Buffer.from(bytes).toString('latin1');
};

const xrefStmOffset = (bytes: Uint8Array) => {
  return Number([...latin1(bytes).matchAll(/\/XRefStm (\d+)/g)].at(-1)?.[1]);
};

/** Replaces the last match of `from` with `to`, which has the same length, so every offset stays valid. */
const patchLast = (bytes: Uint8Array, from: string, to: string) => {
  const text = latin1(bytes);
  const at = text.lastIndexOf(from);

  return Buffer.from(text.slice(0, at) + to + text.slice(at + from.length), 'latin1');
};

const pdfiumWarnings = (warnings: string[]) => {
  return warnings.filter((warning) => {
    return /^(?:Object \d+ \d+: (?:PDFium reads|the cross-references give the catalogue)|PDFium rebuild:)/.test(warning);
  });
};

const causeWarning = (bytes: Uint8Array, fault: string) => {
  return `PDFium rebuild: PDFium can't load the /XRefStm stream at offset ${xrefStmOffset(bytes)}, because ${fault}, so it rebuilds the cross-references by scanning the file and reads the last copy of each object.`;
};

const rebuildWarnings = (fixture: Fixture, bytes: Uint8Array, fault: string) => {
  return [
    causeWarning(bytes, fault),
    `Object 1 0: PDFium reads a different catalogue. It can't load an /XRefStm stream, so it rebuilds the cross-references by scanning the file and reads the last copy with the highest generation, at offset ${fixture.catalogs.scripted}. The inspector uses the cross-reference entry, offset ${fixture.catalogs.plain}.`,
  ];
};

/**
 * A plain catalogue, its pages and object 12, `helper`, in the oldest section, a scripted copy of the catalogue, and a newer
 * section whose /XRefStm stream dictionary holds `keys`. `helperNewer` lists object 12 in the newer section instead,
 * `redefined` adds a copy of object 12 with that body which the newer section lists, and `prev` replaces its /Prev.
 */
const helperPdf = (
  helper: string,
  keys: string,
  { helperNewer = false, prev, redefined }: { helperNewer?: boolean; prev?: number; redefined?: string } = {}
) => {
  let text = '%PDF-1.7\n';
  const offsets = new Map<number, number>();
  const add = (id: number, body: string) => {
    offsets.set(id, text.length);
    text += `${id} 0 obj\n${body}\nendobj\n`;
  };

  const row = (id: number) => {
    return `${id} 1\n${String(offsets.get(id)).padStart(10, '0')} 00000 n \n`;
  };

  add(1, '<< /Type /Catalog /Pages 2 0 R >>');
  add(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  add(3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>');
  add(12, helper);
  const plain = offsets.get(1);
  const oldest = text.length;

  text += `xref\n0 1\n0000000000 65535 f \n${row(1)}${row(2)}${row(3)}${helperNewer ? '' : row(12)}`;
  text += `trailer\n<< /Size 13 /Root 1 0 R >>\nstartxref\n${oldest}\n%%EOF\n`;
  add(4, '<< /Type /Page /Parent 5 0 R /MediaBox [0 0 300 300] >>');
  add(5, '<< /Type /Pages /Kids [4 0 R] /Count 1 >>');
  add(1, '<< /Type /Catalog /Pages 5 0 R >>');
  const scripted = offsets.get(1);

  if (redefined) {
    add(12, redefined);
  }

  const stream = text.length;
  const data = String.fromCodePoint(1, 0, 0, (stream >> 8) & 255, stream & 255, 0, 0);

  add(10, `<< /Type /XRef /Index [10 1] /Length 7 ${keys} >>\nstream\n${data}\nendstream`);
  const newer = text.length;

  text += `xref\n${row(10)}${helperNewer || redefined ? row(12) : ''}trailer\n<< /Size 13 /Root 1 0 R /Prev ${prev ?? oldest} /XRefStm ${stream} >>\n`;
  text += `startxref\n${newer}\n%%EOF\n`;

  return { bytes: Buffer.from(text, 'latin1'), catalogs: { plain, scripted } as Record<string, number> };
};

const WIDTHS = "its /W isn't an array of at least three widths";

describe('an /XRefStm stream PDFium fails to load', () => {
  it('lists the objects PDFium reads after it rebuilds, and notes that it may run other actions', async () => {
    const fixture = newerStream({ widths: '1 4' });
    const { actions, document } = await inspect(fixture.bytes);

    expect(document.catalogId).toBe('1 0');
    expect(document.pdfiumRebuild).toEqual({ catalogue: '1 0', count: 0, ids: [], reason: 'xrefstm-rebuild' });
    expect(document.warnings).toEqual([
      `Error parsing /XRefStm at ${xrefStmOffset(fixture.bytes)}: XRef stream missing or invalid /W array`,
      ...rebuildWarnings(fixture, fixture.bytes, WIDTHS),
    ]);
    expect(actions.notes).toEqual([
      "PDFium can't load an /XRefStm stream, so it rebuilds the cross-references by scanning the file and reads an unindexed copy of object 1 as the catalogue. Actions are read from the cross-reference entries, so PDFium may run actions that are not listed. The objects PDFium reads aren't indexed, so Keys search doesn't find them either. Issues gives their offsets.",
    ]);
    expect(
      documentIssues(document)
        .filter((issue) => {
          return issue.title.startsWith('PDFium reads');
        })
        .map(({ objectId, severity, title }) => {
          return { objectId, severity, title };
        })
    ).toEqual([
      { objectId: undefined, severity: 'warning', title: 'PDFium reads a different object' },
      { objectId: '1 0', severity: 'warning', title: 'PDFium reads a different catalogue' },
    ]);
  });

  it.each<[string, Stream, string]>([
    ['/W is empty', { widths: '' }, WIDTHS],
    [
      'the /W widths overflow 32 bits',
      { widths: '1 -1 1' },
      'its /W widths overflow a 32-bit total, as PDFium reads a negative width as a large unsigned number',
    ],
    ['/Prev is negative', { extra: ' /Prev -1' }, 'its /Prev is negative'],
    ['/Size is negative', { extra: ' /Size -1', unsized: true }, 'its /Size is negative or above 25,165,825'],
    ['/Size is too large', { extra: ' /Size 25165826', unsized: true }, 'its /Size is negative or above 25,165,825'],
  ])('warns when %s', async (_, stream, fault) => {
    const fixture = newerStream(stream);
    const { document } = await inspect(fixture.bytes);

    expect(document.pdfiumRebuild?.reason).toBe('xrefstm-rebuild');
    expect(pdfiumWarnings(document.warnings)).toEqual(rebuildWarnings(fixture, fixture.bytes, fault));
  });

  it.each<[string, string, string, string]>([
    ['its object number is 0', '\n10 0 obj\n', '\n00 0 obj\n', 'its object number is 0'],
    ['the object there is not a stream', '>>\nstream\n', '>>\nstreem\n', "the object there isn't a stream"],
    ['no object starts at the offset', '/XRefStm 707', '/XRefStm 999', 'no object starts at that offset'],
  ])('warns when %s', async (_, from, to, fault) => {
    const fixture = newerStream({});
    const bytes = patchLast(fixture.bytes, from, to);
    const { document } = await inspect(bytes);

    expect(pdfiumWarnings(document.warnings)).toEqual(rebuildWarnings(fixture, bytes, fault));
  });

  it('names the copy PDFium reads as the catalogue when the cross-references give it no in-use entry', async () => {
    const fixture: Fixture = freedCatalogPdf({
      sections: [
        { catalogue: 'freed', format: 'table' },
        { catalogue: 'omit', format: 'hybrid', widths: '1 4', xrefStm: 'omit' },
      ],
    });
    const { actions, document } = await inspect(fixture.bytes);

    expect(document.pdfiumRebuild).toEqual({ catalogue: '1 0', count: 0, ids: [], reason: 'xrefstm-rebuild' });
    expect(pdfiumWarnings(document.warnings)).toEqual([
      causeWarning(fixture.bytes, WIDTHS),
      `Object 1 0: the cross-references give the catalogue no in-use entry, so the inspector reads none. PDFium rebuilds the cross-references by scanning the file and reads the last copy, at offset ${fixture.catalogs.scripted}.`,
    ]);
    expect(actions.notes[0]).toMatch(
      /^PDFium can't load an \/XRefStm stream, so it rebuilds the cross-references by scanning the file and reads an unindexed copy of object 1 as the catalogue\./
    );
  });

  it("stays quiet when the rebuild finds no catalogue either, as PDFium can't open the file", async () => {
    const fixture = freedCatalogPdf({
      copies: [],
      sections: [
        { catalogue: 'freed', format: 'table' },
        { catalogue: 'omit', format: 'hybrid', widths: '1 4', xrefStm: 'omit' },
      ],
    });
    const { document } = await inspect(fixture.bytes);

    expect(document.pdfiumRebuild).toBeUndefined();
    expect(pdfiumWarnings(document.warnings)).toEqual([]);
  });

  it('warns when the stream is in a middle section', async () => {
    const fixture: Fixture = freedCatalogPdf({
      sections: [
        { catalogue: 'plain', format: 'table' },
        { catalogue: 'omit', format: 'hybrid', widths: '1 4', xrefStm: 'omit' },
        { catalogue: 'omit', format: 'table' },
      ],
    });
    const { document } = await inspect(fixture.bytes);

    expect(document.pdfiumRebuild?.reason).toBe('xrefstm-rebuild');
  });

  it.each<[string, string, string, { helperNewer?: boolean }]>([
    ['/W', '[1 4]', '/W 12 0 R /Size 13', {}],
    ['/Size', '-1', '/W [1 4 2] /Size 12 0 R', {}],
    ['/Prev', '-1', '/W [1 4 2] /Size 13 /Prev 12 0 R', {}],
    ['a /W width', '-1', '/W [1 4 12 0 R] /Size 13', {}],
    [
      '/W, which PDFium leaves unresolved when only the same section lists the object',
      '[1 4 2]',
      '/W 12 0 R /Size 13',
      { helperNewer: true },
    ],
  ])('resolves a reference for %s through the sections PDFium loaded before', async (_, helper, keys, options) => {
    const fixture = helperPdf(helper, keys, options);
    const { document } = await inspect(fixture.bytes);

    expect(document.pdfiumRebuild?.reason).toBe('xrefstm-rebuild');
    expect(pdfiumWarnings(document.warnings)[1]).toContain(`highest generation, at offset ${fixture.catalogs.scripted}.`);
  });

  it('stays quiet when a reference leads to widths PDFium accepts', async () => {
    const { document } = await inspect(helperPdf('[1 4 2]', '/W 12 0 R /Size 13').bytes);

    expect(document.pdfiumRebuild).toBeUndefined();
  });

  it('reads the copy of a referenced object that PDFium holds, not a later one the same section lists', async () => {
    const accepted = await inspect(helperPdf('13', '/W [1 4 2] /Size 12 0 R', { redefined: '-1' }).bytes);
    const rejected = await inspect(helperPdf('-1', '/W [1 4 2] /Size 12 0 R', { redefined: '13' }).bytes);

    expect(accepted.document.pdfiumRebuild).toBeUndefined();
    expect(rejected.document.pdfiumRebuild?.reason).toBe('xrefstm-rebuild');
  });

  it("checks the last section the parser read when it can't read the one /Prev points to", async () => {
    const { document } = await inspect(helperPdf('[1 4 2]', '/W [1 4] /Size 13', { prev: 20 }).bytes);

    expect(document.pdfiumRebuild?.reason).toBe('xrefstm-rebuild');
  });

  it.each<[string, Stream]>([
    ['a field width above 6', { widths: '1 4 7' }],
    ['a negative width that keeps the total within 32 bits', { widths: '0 -1 0' }],
    ['the largest /Size PDFium accepts', { extra: ' /Size 25165825', unsized: true }],
    ['a wrong /Type', { unreadable: true }],
  ])('stays quiet for %s, which PDFium loads', async (_, stream) => {
    const { document } = await inspect(newerStream(stream).bytes);

    expect(document.pdfiumRebuild).toBeUndefined();
    expect(pdfiumWarnings(document.warnings)).toEqual([]);
  });

  it("stays quiet for the oldest section's stream, which PDFium never loads", async () => {
    const fixture = freedCatalogPdf({
      sections: [
        { catalogue: 'plain', format: 'hybrid', widths: '1 4', xrefStm: 'omit' },
        { catalogue: 'omit', format: 'table' },
      ],
    });
    const { document } = await inspect(fixture.bytes);

    expect(document.pdfiumRebuild).toBeUndefined();
  });

  it('stays quiet when the rebuild reads the objects the inspector uses', async () => {
    const { document } = await inspect(newerStream({ widths: '1 4' }, [['plain', 0]]).bytes);

    expect(document.pdfiumRebuild).toBeUndefined();
    expect(pdfiumWarnings(document.warnings)).toEqual([]);
  });
});

const JS_ACTION = '<< /S /JavaScript /JS (app.alert\\("Sample open script."\\);) >>';
const PLAIN_OBJECTS = [
  ['plain', 1, '<< /Type /Catalog /Pages 2 0 R >>'],
  ['pages', 2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
  ['page', 3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>'],
  ['action', 8, JS_ACTION],
];
const PLAIN_TABLE = { 1: 'plain', 2: 'pages', 3: 'page', 8: 'action' };

describe('an /XRefStm stream PDFium fails to load in an encrypted file', () => {
  /** A scripted copy of the catalogue, then another packed in an object stream, and a newer /XRefStm stream with two widths. */
  const laterCopies = (encrypt: boolean) => {
    const { bytes, offsets }: { bytes: Uint8Array; offsets: Record<string, number> } = hybridLayoutPdf({
      encrypt,
      objects: PLAIN_OBJECTS,
      stream: {},
      table: PLAIN_TABLE,
      update: {
        objects: [
          ['scripted', 1, '<< /Type /Catalog /Pages 2 0 R /OpenAction 8 0 R >>'],
          ['packed', 9, [[1, '<< /Type /Catalog /Pages 2 0 R /PageMode /UseOutlines >>']]],
        ],
        stream: {},
        table: { 9: 'packed' },
      },
    });

    return { bytes: patchLast(bytes, '/W [1 4 2]', '/W [1 4  ]'), offsets };
  };

  it('names the last copy outside an object stream, as PDFium scans the file before it decrypts it', async () => {
    const { bytes, offsets } = laterCopies(true);
    const { actions, document } = await inspect(bytes);

    expect(document.encrypted).toBe(true);
    expect(document.pdfiumRebuild).toEqual({ catalogue: '1 0', count: 0, ids: [], reason: 'xrefstm-rebuild' });
    expect(pdfiumWarnings(document.warnings)).toEqual([
      `PDFium rebuild: PDFium can't load the /XRefStm stream at offset ${xrefStmOffset(bytes)}, because ${WIDTHS}, so it rebuilds the cross-references by scanning the file and reads the last copy of each object outside an object stream.`,
      `Object 1 0: PDFium reads a different catalogue. It can't load an /XRefStm stream, so it rebuilds the cross-references by scanning the file and reads the last copy outside an object stream with the highest generation, at offset ${offsets.scripted}. PDFium scans the file before it decrypts it, so it reads no objects from the encrypted object streams. The inspector uses the cross-reference entry, offset ${offsets.plain}.`,
    ]);
    expect(actions.notes[0]).toMatch(/^PDFium can't load an \/XRefStm stream, .* reads an unindexed copy of object 1 as the catalogue\./);
  });

  it('names the packed copy in the same file without encryption', async () => {
    const { bytes, offsets } = laterCopies(false);
    const { document } = await inspect(bytes);

    expect(pdfiumWarnings(document.warnings)).toEqual([
      causeWarning(bytes, WIDTHS),
      `Object 1 0: PDFium reads a different catalogue. It can't load an /XRefStm stream, so it rebuilds the cross-references by scanning the file and reads the last copy with the highest generation, at index 0 of object stream 9. The inspector uses the cross-reference entry, offset ${offsets.plain}.`,
    ]);
  });

  it("doesn't say PDFium read a packed object's entry when only the stream it can't load lists the object", async () => {
    const { bytes } = hybridLayoutPdf({
      encrypt: true,
      objects: [['plain', 1, '<< /Type /Catalog /Pages 2 0 R /OpenAction 8 0 R >>'], ...PLAIN_OBJECTS.slice(1, 3)],
      stream: {},
      table: { 1: 'plain', 2: 'pages', 3: 'page' },
      update: {
        objects: [
          ['packed', 9, [[8, JS_ACTION]]],
          ['later', 9, [[8, '<< /S /URI /URI (https://example.invalid/) >>']]],
        ],
        stream: { 8: 'packed.8' },
        table: { 9: 'packed' },
      },
    });
    const { document } = await inspect(patchLast(bytes, '/Size 11 /Index', '/Size -1 /Index'));

    expect(document.pdfiumRebuild?.ids).toEqual(['8 0', '9 0']);
    expect(pdfiumWarnings(document.warnings)[1]).toBe(
      "Object 8 0: PDFium reads a different object for this number, or none. PDFium can't load an /XRefStm stream, so it rebuilds the cross-references by scanning the file and finds no copy outside an object stream. If it read the entry, index 0 of object stream 9, before the stream failed to load, it keeps that entry, which now leads to a different copy of that object stream. Otherwise it has no object for this number. The inspector uses the cross-reference entry, index 0 of object stream 9."
    );
  });
});
