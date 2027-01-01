import { describe, expect, it } from 'vitest';

// @ts-expect-error Node ESM fixture generators have no declaration file.
import { freedCatalogPdf, hybridLayoutPdf, xrefSectionsPdf } from '../scripts/fixtures/action-fixtures.mjs';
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
          return issue.title.startsWith('Chrome');
        })
        .map(({ objectId, severity, title }) => {
          return { objectId, severity, title };
        })
    ).toEqual([
      { objectId: undefined, severity: 'warning', title: "Chrome can't read part of the index" },
      { objectId: '1 0', severity: 'warning', title: 'Chrome reads the main record differently' },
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

type Body = string | [number, string][];
type Section = {
  objects?: [string, number, Body][];
  table?: Record<number, string | number>;
  stream?: { id: number; keys: string; rows?: Record<number, string | [number, number, number]> };
  xrefStm?: number;
  prev?: number;
  format?: 'stream';
};

const sectionsPdf = (options: { sections: Section[]; encrypt?: boolean; tail?: string }) => {
  return xrefSectionsPdf(options) as { bytes: Uint8Array; offsets: Record<string, number> };
};

const PAGE_TREES: [string, number, string][] = [
  ['pages', 2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
  ['page', 3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>'],
  ['laterPages', 4, '<< /Type /Pages /Kids [5 0 R] /Count 1 >>'],
  ['laterPage', 5, '<< /Type /Page /Parent 4 0 R /MediaBox [0 0 300 300] >>'],
];
const PAGE_TABLE = { 2: 'pages', 3: 'page', 4: 'laterPages', 5: 'laterPage' };
const CATALOGUE = '<< /Type /Catalog /Pages 2 0 R >>';
const LATER_CATALOGUE = '<< /Type /Catalog /Pages 4 0 R >>';
/** The oldest section: a catalogue and what `objects` and `table` add. */
const oldest = (objects: Section['objects'] = [], table: Section['table'] = {}, rest: Section = {}): Section => {
  return { objects: [['plain', 1, CATALOGUE], ...PAGE_TREES, ...objects], table: { 1: 'plain', ...PAGE_TABLE, ...table }, ...rest };
};

/** Adds the copy of the catalogue that only a rebuild reads, so the inspector reports a rebuild when it expects one. */
const withLaterCopy = (section: Section): Section => {
  return { ...section, objects: [...(section.objects ?? []), ['later', 1, LATER_CATALOGUE]] };
};

const LOADED = '/Size 60 /W [1 4 2]';
const SHORT = '/Size 60 /W [1 4]';
const W_REFERENCE = '/Size 60 /W 20 0 R';

const rebuildReason = async (options: Parameters<typeof sectionsPdf>[0]) => {
  const { document } = await inspect(sectionsPdf(options).bytes);

  return document.pdfiumRebuild?.reason;
};

describe('the /XRefStm streams PDFium reaches', () => {
  it.each([0, -5, 0.5, 5_000_000_000])('never loads the stream of the oldest section when its /Prev is %s', async (prev) => {
    const sections = [withLaterCopy(oldest([], {}, { prev, stream: { id: 10, keys: SHORT } }))];

    expect(await rebuildReason({ sections })).toBeUndefined();
  });

  it('checks a newer stream when the oldest section has /Prev 0', async () => {
    const newest = withLaterCopy({ stream: { id: 11, keys: SHORT } });

    expect(await rebuildReason({ sections: [oldest([], {}, { prev: 0 }), newest] })).toBe('xrefstm-rebuild');
  });

  it.each(['foo', '7', ']', '}', '(x)'])('stays quiet for a stray %s in the dictionary, which PDFium steps over', async (token) => {
    const newest = withLaterCopy({ stream: { id: 10, keys: `/Size 60 ${token} /W [1 4 2]` } });

    expect(await rebuildReason({ sections: [oldest(), newest] })).toBeUndefined();
  });

  it.each([0x80, 0xff])('stays quiet when byte %i comes before the stream, as PDFium skips it like whitespace', async (byte) => {
    const { bytes } = sectionsPdf({ sections: [oldest(), withLaterCopy({ stream: { id: 11, keys: LOADED } })] });
    const at = xrefStmOffset(bytes) - 1;
    const shifted = patchLast(bytes, `/XRefStm ${at + 1}`, `/XRefStm ${at}`);

    shifted[at] = byte;

    expect((await inspect(shifted)).document.pdfiumRebuild).toBeUndefined();
  });

  it.each(['null', '[1 4', 'foo', '(x)'])("warns when the object at the offset is %s, which can't be a stream", async (body) => {
    const fixture = sectionsPdf({
      sections: [oldest([['other', 20, body]], { 20: 'other' }), withLaterCopy({ xrefStm: 0 })],
    });
    const text = latin1(fixture.bytes).replace('/XRefStm 0', `/XRefStm ${fixture.offsets.other}`);
    const { document } = await inspect(Buffer.from(text, 'latin1'));

    expect(pdfiumWarnings(document.warnings)[0]).toContain("because the object there isn't a stream,");
  });

  it('stays quiet when a comment in the header is too long to see whether an object starts there', async () => {
    const stream = `<< /Type /XRef ${LOADED} foo /Index [50 1] /Length 7 >>\nstream\nunknown\nendstream`;
    const older = oldest([['padding', 40, `null\nendobj\n10 %${'x'.repeat(2000)}\n0 obj\n${stream}`]]);
    const offset = latin1(sectionsPdf({ sections: [older] }).bytes).indexOf('10 %xx');
    const { document } = await inspect(sectionsPdf({ sections: [older, withLaterCopy({ xrefStm: offset })] }).bytes);

    expect(document.warnings).toEqual([expect.stringContaining(`Error parsing /XRefStm at ${offset}:`)]);
    expect(document.pdfiumRebuild).toBeUndefined();
  });
});

describe('a cross-reference stream section with a negative /Prev', () => {
  it("is one PDFium can't load, so the check names the copy a rebuild reads and says it is incomplete", async () => {
    const { bytes, offsets } = sectionsPdf({
      sections: [
        { ...oldest(), format: 'stream', prev: -5, stream: { id: 10, keys: LOADED, rows: { 1: 'plain', ...PAGE_TABLE } } },
        withLaterCopy({ table: { 1: 'free' } }),
      ],
    });
    const { document } = await inspect(bytes);

    expect(document.pdfiumRebuild).toEqual({ catalogue: '1 0', count: 0, ids: [], limited: true, reason: 'unlisted-root' });
    expect(pdfiumWarnings(document.warnings)[0]).toContain(`at offset ${offsets.later}.`);
  });
});

describe('references in /XRefStm streams that PDFium resolves while it loads the sections', () => {
  const widths: [string, number, Body] = ['good', 20, '[1 4 2]'];
  const short: [string, number, Body] = ['short', 20, '[1 4]'];

  it('keeps the copy of an object an earlier stream made PDFium read', async () => {
    const middle = (keys: string) => {
      return { objects: [short], stream: { id: 11, keys }, table: { 20: 'short' } };
    };

    const newest = withLaterCopy({ stream: { id: 12, keys: W_REFERENCE } });

    expect(await rebuildReason({ sections: [oldest([widths], { 20: 'good' }), middle(W_REFERENCE), newest] })).toBeUndefined();
    expect(await rebuildReason({ sections: [oldest([widths], { 20: 'good' }), middle(LOADED), newest] })).toBe('xrefstm-rebuild');
  });

  it("can't tell when PDFium read entries from a stream the inspector couldn't", async () => {
    const middle = { stream: { id: 11, keys: '/Size 60 /W 21 0 R', rows: { 20: 'good' } } };
    const newest = withLaterCopy({ stream: { id: 12, keys: W_REFERENCE } });
    const older: Section = oldest([['other', 21, '[1 4 2]'], widths], { 21: 'other' });

    expect(await rebuildReason({ sections: [older, middle, newest] })).toBeUndefined();
  });

  it.each([
    ['/Index', '[20 1]', `${LOADED} /Index 21 0 R`],
    ['/Size', '60', '/Size 21 0 R /W [1 4 2]'],
    ['/W', '2', '/Size 60 /W [1 4 21 0 R]'],
  ])("can't tell when a reference in %s decides which entries PDFium reads", async (_, other, keys) => {
    const older: Section = oldest([['other', 21, other], short, widths], { 20: 'short', 21: 'other' });
    const middle = { stream: { id: 11, keys, rows: { 20: 'good' } } };
    const newest = withLaterCopy({ stream: { id: 12, keys: W_REFERENCE } });

    expect(await rebuildReason({ sections: [older, middle, newest] })).toBeUndefined();
  });

  it("can't tell when the ranges of a stream without /Index come from a referenced /Size", async () => {
    const older: Section = oldest([['other', 21, '23'], short, widths], { 20: 'short', 21: 'other' });
    const listed: Record<number, string> = { 1: 'plain', ...PAGE_TABLE, 20: 'good', 21: 'other' };
    const rows = Object.fromEntries(
      Array.from({ length: 22 }, (_, id) => {
        return [id, listed[id] ?? 'none'];
      })
    );
    const middle = { stream: { id: 22, keys: '/Size 21 0 R /W [1 4 2] /Index null', rows } };
    const newest = withLaterCopy({ stream: { id: 23, keys: W_REFERENCE } });

    expect(await rebuildReason({ sections: [older, middle, newest] })).toBeUndefined();
  });

  it('follows references past a section that names the same stream as a newer one', async () => {
    const older = oldest([short], { 20: 'short' });
    const { offsets } = sectionsPdf({ sections: [older, { stream: { id: 11, keys: LOADED } }] });
    const sections = [
      older,
      { stream: { id: 11, keys: LOADED } },
      { xrefStm: offsets['stream 11'] },
      withLaterCopy({ stream: { id: 12, keys: W_REFERENCE } }),
    ];

    expect(await rebuildReason({ sections })).toBe('xrefstm-rebuild');
  });

  it("doesn't read the /XRefStm of a cross-reference stream section, or give its entries to a table without one", async () => {
    const sections = (offsets: Record<string, number>): Section[] => {
      const row = String.fromCodePoint(1, (offsets.short ?? 0) >> 8, (offsets.short ?? 0) & 255, 0);
      const unread = `<< /Type /XRef /Size 60 /W [1 2 1] /Index [20 1] /Length 4 >>\nstream\n${row}\nendstream`;

      return [
        oldest([widths, short, ['unread', 40, unread]], { 20: 'good' }),
        { format: 'stream', stream: { id: 11, keys: LOADED }, xrefStm: offsets.unread ?? 0 },
        { objects: [['other', 21, '0']], table: { 21: 'other' } },
        withLaterCopy({ stream: { id: 12, keys: W_REFERENCE } }),
      ];
    };

    const { offsets } = sectionsPdf({ sections: sections({}) });
    const { document } = await inspect(sectionsPdf({ sections: sections(offsets) }).bytes);

    // PDFium keeps the oldest entry for object 20, which the unread stream replaces only in the inspector.
    expect(document.pdfiumRebuild).toMatchObject({ ids: ['20 0'], limited: true, reason: 'generation-objects' });
  });

  /** /W is packed in object stream 30, and the newest section lists another copy of that stream. */
  const packedWidths = (held: string, redefined: string | undefined, encrypt = false) => {
    const newest: Section = { stream: { id: 12, keys: W_REFERENCE } };

    return {
      encrypt,
      sections: [
        oldest([['packed', 30, [[20, held]]]], { 30: 'packed' }),
        { stream: { id: 11, keys: LOADED, rows: { 20: 'packed.20' } } },
        withLaterCopy(redefined ? { ...newest, objects: [['copy', 30, [[20, redefined]]]], table: { 30: 'copy' } } : newest),
      ],
    };
  };

  it.each([
    ['the only copy of its object stream, which holds three widths', '[1 4 2]', undefined, undefined],
    ['the only copy of its object stream, which holds two', '[1 4]', undefined, 'xrefstm-rebuild'],
    ['the older copy of its object stream, which holds three widths', '[1 4 2]', '[1 4]', undefined],
    ['the older copy of its object stream, which holds two', '[1 4]', '[1 4 2]', 'xrefstm-rebuild'],
  ])('reads a packed /W from %s', async (_, held, redefined, reason) => {
    expect(await rebuildReason(packedWidths(held, redefined))).toBe(reason);
  });

  it('finds no packed /W in an encrypted file, as PDFium loads the sections before it decrypts it', async () => {
    const { document } = await inspect(sectionsPdf(packedWidths('[1 4 2]', undefined, true)).bytes);

    expect(document.encrypted).toBe(true);
    expect(pdfiumWarnings(document.warnings)[0]).toContain(`because ${WIDTHS},`);
  });

  it('stays quiet for a packed negative /Size in an encrypted file, which PDFium reads as 0', async () => {
    const options = packedWidths('-1', undefined, true);

    options.sections[2].stream = { id: 12, keys: '/Size 20 0 R /W [1 4 2]' };

    expect(await rebuildReason(options)).toBeUndefined();
    expect(await rebuildReason({ ...options, encrypt: false })).toBe('xrefstm-rebuild');
  });
});

describe('a catalogue packed in an encrypted object stream when PDFium fails to load an /XRefStm stream', () => {
  const packed: [string, number, Body] = ['packed', 30, [[1, CATALOGUE]]];
  const newerCopy: [string, number, Body] = ['copy', 30, [[1, LATER_CATALOGUE]]];
  const pagesOnly = (objects: Section['objects'], table: Section['table']): Section => {
    return { objects: [...PAGE_TREES, ...(objects ?? [])], table: { ...PAGE_TABLE, ...table } };
  };

  const listing = (id: number, keys: string): Section => {
    return { stream: { id, keys, rows: { 1: 'packed.1' } } };
  };

  const warningsOf = async (sections: Section[]) => {
    const { actions, document } = await inspect(sectionsPdf({ encrypt: true, sections }).bytes);

    return { actions, document, warnings: pdfiumWarnings(document.warnings) };
  };

  const INCOMPLETE =
    'PDFium rebuild: the check for objects that PDFium reads differently is incomplete, because the inspector could not parse a cross-reference section that PDFium may read, which may change the entries PDFium keeps.';

  it('says the check is incomplete when only a stream the inspector could not parse lists the catalogue', async () => {
    const { document, warnings } = await warningsOf([pagesOnly([packed], { 30: 'packed' }), listing(11, SHORT)]);

    expect(document.pdfiumRebuild).toEqual({ count: 0, ids: [], limited: true, reason: 'xrefstm-rebuild' });
    expect(warnings).toEqual([expect.stringContaining("PDFium can't load the /XRefStm stream"), INCOMPLETE]);
  });

  it('says the check is incomplete when PDFium read the entry from an earlier stream the inspector could not parse', async () => {
    const { warnings } = await warningsOf([
      pagesOnly([packed, ['other', 21, '[1 4 2]']], { 21: 'other', 30: 'packed' }),
      listing(11, '/Size 60 /W 21 0 R'),
      { stream: { id: 12, keys: SHORT } },
    ]);

    expect(warnings).toEqual([expect.stringContaining("PDFium can't load the /XRefStm stream"), INCOMPLETE]);
  });

  it('says the check is incomplete when an earlier stream with a referenced /Index may list the catalogue', async () => {
    const { warnings } = await warningsOf([
      pagesOnly([packed, ['other', 21, '[1 1 11 1]']], { 21: 'other', 30: 'packed' }),
      { stream: { id: 11, keys: `${LOADED} /Index 21 0 R` } },
      { stream: { id: 12, keys: '/Size -1 /W [1 4 2]' } },
    ]);

    expect(warnings).toEqual([expect.stringContaining("PDFium can't load the /XRefStm stream"), INCOMPLETE]);
  });

  it('stays quiet when no section lists the catalogue, with or without a /Prev of 0 that ends the chain', async () => {
    for (const prev of [undefined, 0]) {
      const older = { ...pagesOnly([packed], { 30: 'packed' }), ...(prev === undefined ? {} : { prev }) };
      const { warnings } = await warningsOf([older, { stream: { id: 11, keys: '/Size -1 /W [1 4 2]' } }]);

      expect(warnings).toEqual([]);
    }
  });

  it('names the older entry PDFium keeps when a newer table marks the catalogue free with generation 0', async () => {
    const { document, warnings } = await warningsOf([
      pagesOnly([packed], { 30: 'packed' }),
      listing(11, LOADED),
      { stream: { id: 12, keys: SHORT }, table: { 1: 'free' } },
    ]);

    expect(document.pdfiumRebuild).toEqual({ catalogue: '1 0', count: 0, ids: [], reason: 'xrefstm-rebuild' });
    expect(warnings[1]).toBe(
      'Object 1 0: the cross-references give the catalogue no in-use entry, so the inspector reads none. PDFium rebuilds the cross-references by scanning the file, finds no copy outside an object stream and keeps the entry it read before, at index 0 of object stream 30. PDFium scans the file before it decrypts it, so it reads no objects from the encrypted object streams.'
    );
  });

  it("doesn't say a packed entry is a copy outside an object stream when the object stream has a newer copy", async () => {
    const { actions, document, warnings } = await warningsOf([
      pagesOnly([packed], { 30: 'packed' }),
      listing(11, LOADED),
      { objects: [newerCopy], stream: { id: 12, keys: SHORT } },
    ]);

    expect(document.pdfiumRebuild).toEqual({
      catalogue: '1 0',
      count: 1,
      ids: ['30 0'],
      reason: 'xrefstm-rebuild',
      withoutCatalogue: 'possible',
    });
    expect(actions.notes[0]).toContain(
      'reads an unindexed copy of object 1, or nothing, as the catalogue and a different object for object number 30.'
    );
    expect(warnings[1]).toBe(
      "Object 1 0: PDFium reads a different catalogue, or none. It can't load an /XRefStm stream, so it rebuilds the cross-references by scanning the file and finds no copy outside an object stream. If it read the entry, index 0 of object stream 30, before the stream failed to load, it keeps that entry, which now leads to a different copy of that object stream. Otherwise it has no catalogue and can't open the file. PDFium scans the file before it decrypts it, so it reads no objects from the encrypted object streams. The inspector uses the cross-reference entry, index 0 of object stream 30."
    );
    expect(
      documentIssues(document).some(({ title }) => {
        return title === 'Chrome reads the main record differently';
      })
    ).toBe(true);
  });

  it("doesn't say PDFium can't open the file when the check is incomplete", async () => {
    const { actions, document, warnings } = await warningsOf([
      { ...pagesOnly([packed], { 1: 'freed', 30: 'packed' }), prev: 20 },
      { ...listing(11, LOADED), objects: [newerCopy] },
    ]);

    expect(document.pdfiumRebuild).toMatchObject({ limited: true, reason: 'freed-root', withoutCatalogue: 'possible' });
    expect(warnings[0]).toContain('and the inspector found no copy outside an object stream for it to read. Without one, PDFium has no');
    expect(actions.notes[0]).toContain('object 1, or nothing, as the catalogue');
    expect(actions.notes[0]).toContain('The check stopped early');
  });

  it("says PDFium can't open the file when it keeps the catalogue free and the rebuild finds no copy", async () => {
    const { actions, warnings } = await warningsOf([
      pagesOnly([packed], { 1: 'freed', 30: 'packed' }),
      { ...listing(11, LOADED), objects: [newerCopy] },
    ]);

    expect(warnings[0]).toMatch(
      /^Object 1 0: PDFium reads a different catalogue, or none\. .* finds no copy outside an object stream\. It then has no catalogue and can't open the file\./
    );
    expect(actions.notes).toEqual([
      "PDFium keeps an entry that marks the catalogue free, as it doesn't let an in-use entry replace a free one with a higher generation, so it rebuilds the cross-references by scanning the file. It then finds no catalogue and can't open the file. Actions are read from the cross-reference entries.",
    ]);
  });
});

describe('the cost of checking /XRefStm streams in crafted files', () => {
  it("still reports a direct fault after long streams the parser can't read", async () => {
    const stray = `${LOADED} foo`;
    const sections = [
      oldest(),
      { stream: { id: 10, keys: stray } },
      { stream: { id: 11, keys: stray } },
      withLaterCopy({ objects: [['padding', 40, `(${'a'.repeat(3_000_000)})`]], stream: { id: 12, keys: '/Size -1 /W [1 4 2]' } }),
    ];

    expect(await rebuildReason({ sections })).toBe('xrefstm-rebuild');
  });

  const opened = async (bytes: Uint8Array) => {
    const start = performance.now();
    const { document } = await inspect(bytes);

    return { document, elapsed: performance.now() - start };
  };

  // A header search that backtracks takes about 25 seconds for this run, and four times as long for every two more.
  it('reads a run of comment signs at the offset once', async () => {
    const fixture = sectionsPdf({ sections: [oldest(), withLaterCopy({ xrefStm: 9999 })], tail: '%'.repeat(36) });
    const text = latin1(fixture.bytes);
    const { document, elapsed } = await opened(Buffer.from(text.replace('9999', String(text.length - 36).padStart(4, '0')), 'latin1'));

    expect(pdfiumWarnings(document.warnings)[0]).toContain('because no object starts at that offset,');
    expect(elapsed).toBeLessThan(5000);
  });

  // PDFium can't load widths that add up to more than 32 bits. The last width takes them past that, so the check only reports
  // the stream if it gets through every reference before it. Each reference is looked up in every section.
  it.each([
    { count: 100, outcome: 'reaches the end of a short list', reason: 'xrefstm-rebuild' },
    { count: 4000, outcome: 'stops before the end of a long one', reason: undefined },
  ])('stops looking references up after a fixed amount of work: $outcome', async ({ count, reason }) => {
    const references = Array.from({ length: count }, (_, i) => {
      return `${100 + i} 0 R`;
    });
    const sections = [
      oldest(),
      ...Array.from({ length: 1000 }, () => {
        return {};
      }),
      withLaterCopy({ stream: { id: 10, keys: `/Size 60 /W [1 ${references.join(' ')} -1]` } }),
    ];

    expect(await rebuildReason({ sections })).toBe(reason);
  });

  const referenced = Array.from({ length: 4000 }, (_, i) => {
    return 100 + i;
  });
  const entries = (value: (index: number) => string | number) => {
    return Object.fromEntries(
      referenced.map((id, i) => {
        return [id, value(i)];
      })
    );
  };

  // Each reference leads to another offset in one long run. The newest table frees them all, so only this check reads them.
  it.each(['x', '(', ' ', '1'])('limits how often it reads a long run of %j that many references lead into', async (sign) => {
    const run: [string, number, Body] = ['run', 99, `(a) ${sign.repeat(2_000_000)}`];
    const { offsets } = sectionsPdf({ sections: [oldest([run])] });
    const widths = referenced
      .map((id) => {
        return `${id} 0 R`;
      })
      .join(' ');
    const { document, elapsed } = await opened(
      sectionsPdf({
        sections: [
          oldest(
            [run],
            entries((i) => {
              return offsets.run + 100 + i;
            })
          ),
          withLaterCopy({
            stream: { id: 10, keys: `/Size 60 /W [1 4 2 ${widths}]` },
            table: entries(() => {
              return 'free';
            }),
          }),
        ],
      }).bytes
    );

    expect(document.objects.length).toBeLessThan(20);
    expect(elapsed).toBeLessThan(5000);
  });

  // The engine stops at the whitespace each offset points at, but PDFium and this check read on to the stream after it.
  it('limits how often it reads a long run of whitespace that many sections point into', async () => {
    const run: [string, number, Body] = [
      'run',
      99,
      `(a)\nendobj\n${' '.repeat(2_000_000)}12 0 obj\n<< /Type /XRef ${LOADED} /Index [1 0] /Length 0 >>\nstream\n\nendstream`,
    ];
    const { offsets } = sectionsPdf({ sections: [oldest([run])] });
    const { elapsed } = await opened(
      sectionsPdf({
        sections: [
          oldest([run]),
          ...Array.from({ length: 4000 }, (_, i) => {
            return { xrefStm: (offsets.run ?? 0) + 100 + i };
          }),
        ],
      }).bytes
    );

    expect(elapsed).toBeLessThan(5000);
  });

  it('limits how often it reads a long run of whitespace that the /Length of many streams points into', async () => {
    const streams = referenced.map((id): [string, number, Body] => {
      return [`s${id}`, id, '<< /Length 1200000 >>\nstream\n\nendstream'];
    });
    const widths = referenced
      .map((id) => {
        return `${id} 0 R`;
      })
      .join(' ');
    const { elapsed } = await opened(
      sectionsPdf({
        sections: [
          oldest(
            [...streams, ['run', 99, `(a)${' '.repeat(3_000_000)}`]],
            entries((i) => {
              return `s${100 + i}`;
            })
          ),
          withLaterCopy({
            stream: { id: 10, keys: `/Size 60 /W [1 4 2 ${widths}]` },
            table: entries(() => {
              return 'free';
            }),
          }),
        ],
      }).bytes
    );

    expect(elapsed).toBeLessThan(5000);
  });

  // An offset past the end of an object stream's data must not add to the work left, or the shared /W is read for each section.
  it('keeps the limit when an object stream gives an offset past its data', async () => {
    const shared: Section = { stream: { id: 12, keys: '/Size 60 /W 22 0 R' } };
    const older: Section = oldest(
      [
        ['long', 22, `[${'0 '.repeat(60_000)}]`],
        ['packed', 30, '<< /Type /ObjStm /N 1 /First 20 /Length 22 >>\nstream\n20 999999999999999  60\nendstream'],
      ],
      { 22: 'long', 30: 'packed' }
    );
    const sections: Section[] = [
      older,
      { stream: { id: 11, keys: LOADED, rows: { 20: [2, 30, 0] } } },
      { stream: { id: 13, keys: '/Prev 22 0 R /Size 20 0 R /W [1 4 2]' } },
      shared,
    ];
    const offset = sectionsPdf({ sections }).offsets['stream 12'];
    const { elapsed } = await opened(
      sectionsPdf({
        sections: [
          ...sections,
          ...Array.from({ length: 16_000 }, () => {
            return { xrefStm: offset };
          }),
        ],
      }).bytes
    );

    expect(elapsed).toBeLessThan(5000);
  });
});
