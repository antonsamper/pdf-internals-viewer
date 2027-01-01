import { describe, expect, it } from 'vitest';

// @ts-expect-error Node ESM fixture generators have no declaration file.
import { KEPT_OBJECT_BODIES, keptObjectPdf } from '../scripts/fixtures/action-fixtures.mjs';
import { documentActions } from '../src/lib/pdf/document-actions';
import { PdfInspector } from '../src/lib/pdf/inspector';

// The expectations follow what PDFium (@embedpdf/engine) does with each fixture. Object 4 is the catalogue's /OpenAction: where a
// warning gives the scripted copy's offset, PDFium reports a JavaScript open action. Where the file stays quiet, it reports the action
// the inspector lists.

const { letterTree, script, uri } = KEPT_OBJECT_BODIES as Record<string, string>;

type Target = string | [string, number] | [number, number, number];

interface Section {
  entries: Record<number, Target>;
  format: 'table' | 'stream' | 'hybrid';
  objects?: [string, number, string | [number, string][], number?][];
  rows?: [number, Target][];
  size?: number;
  xrefStm?: Record<number, Target>;
}

const HEAD = `${'x'.repeat(19)}\n`;

const open = async (sections: Section[], { before = '', head = '' } = {}) => {
  const fixture = keptObjectPdf({ head, sections }) as { bytes: Uint8Array; offsets: Record<string, number> };
  const document = await new PdfInspector().open(new Uint8Array(Buffer.concat([Buffer.from(before), fixture.bytes])), 'rows.pdf');
  const objects = new Map(
    document.objects.map((object) => {
      return [object.id, object];
    })
  );

  return {
    notes: documentActions(document, objects).notes,
    offsetOf: (key: string) => {
      return fixture.offsets[key] + before.length;
    },
    warnings: document.warnings.filter((warning) => {
      return warning.includes('PDFium');
    }),
  };
};

const ACTIONS_NOTE = expect.stringContaining('so PDFium may run actions that are not listed');

const skippedWarning = (id: string, kept: number, used: string) => {
  return `Object ${id}: PDFium reads a different ${id === '1 0' ? 'catalogue' : 'object for this number'}. It keeps another in-use entry instead of the one the inspector uses, so it reads the copy that entry gives, at offset ${kept}. The inspector uses the cross-reference entry, ${used}.`;
};

const REPEATED_LIMIT = expect.stringContaining(
  'is incomplete, because a cross-reference section lists an object number more than once, so the inspector cannot tell which entry PDFium keeps'
);

/** One section that lists object 4 in each of `rows`. */
const listing = (format: Section['format'], rows: Target[], generation = 0): Section => {
  return {
    entries: { 2: 'tree' },
    format,
    objects: [
      ['tree', 2, letterTree],
      ['scripted', 4, script, generation],
      ['uri', 4, uri],
    ],
    rows: rows.map((row): [number, Target] => {
      return [4, row];
    }),
  };
};

describe.each([
  ['', ''],
  [' in a file with bytes before its header', HEAD],
])('a cross-reference section that lists a number more than once%s', (_, before) => {
  it('warns when PDFium keeps the first row of a table because of its generation', async () => {
    const { notes, offsetOf, warnings } = await open([listing('table', ['scripted', 'uri'], 1)], { before });

    expect(warnings).toEqual([
      `Object 4 0: PDFium reads a different object for this number. It keeps an in-use entry it reads first, with generation 1, and doesn't let the in-use entry, generation 0, replace it, so it reads the copy the first entry gives, at offset ${offsetOf('scripted')}, generation 1. The inspector uses the cross-reference entry, offset ${offsetOf('uri')}.`,
    ]);
    expect(notes).toEqual([ACTIONS_NOTE]);
  });

  it('warns when PDFium keeps the last row of a stream', async () => {
    const { notes, offsetOf, warnings } = await open([listing('stream', ['uri', 'scripted'])], { before });

    expect(warnings).toEqual([skippedWarning('4 0', offsetOf('scripted'), `offset ${offsetOf('uri')}`)]);
    expect(notes).toEqual([ACTIONS_NOTE]);
  });

  it('warns when PDFium keeps another catalogue', async () => {
    const section = listing('stream', ['uri']);
    const { notes, offsetOf, warnings } = await open(
      [
        {
          ...section,
          objects: [...(section.objects ?? []), ['second', 1, '<< /Type /Catalog /Pages 2 0 R >>']],
          rows: [
            [4, 'uri'],
            [1, 'second'],
          ],
        },
      ],
      { before }
    );

    expect(warnings).toEqual([skippedWarning('1 0', offsetOf('second'), `offset ${offsetOf('catalogue')}`)]);
    expect(notes).toHaveLength(1);
  });

  it('warns when a free row stays over the last one', async () => {
    const { warnings } = await open([listing('table', ['scripted', ['freed', 2], 'uri'], 1)], { before });

    expect(warnings).toEqual([expect.stringContaining('PDFium reads no object for this number. It keeps an entry it reads first')]);
    expect(warnings[0]).toContain('which marks the object free with generation 2');
  });

  it('warns when PDFium keeps a later packed row', async () => {
    const section: Section = {
      entries: { 2: 'tree', 4: 'packed' },
      format: 'stream',
      objects: [
        ['tree', 2, letterTree],
        ['packed', 4, [[5, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 400] >>']]],
      ],
      rows: [[5, 'packed.5']],
    };
    const { offsetOf, warnings } = await open([section], { before });

    expect(warnings).toEqual([
      `Object 5 0: PDFium reads a different object for this number. It keeps another in-use entry instead of the one the inspector uses, so it reads the copy that entry gives, at index 0 of object stream 4. The inspector uses the cross-reference entry, offset ${offsetOf('letter')}.`,
    ]);
  });

  it("doesn't say that the row comes from another section when the /XRefStm stream gives another entry", async () => {
    const newer = listing('table', ['scripted', 'uri'], 1);
    const { offsetOf, warnings } = await open(
      [
        { entries: { 2: 'tree' }, format: 'table', objects: [['tree', 2, letterTree]] },
        {
          ...newer,
          entries: {},
          format: 'hybrid',
          objects: [...(newer.objects ?? []).slice(1), ['third', 4, '<< /S /URI /URI (https://example.org/) >>']],
          xrefStm: { 4: 'third' },
        },
      ],
      { before }
    );

    expect(warnings[0]).toContain(
      `PDFium uses neither entry. It keeps another one for this number, offset ${offsetOf('scripted')}, generation 1`
    );
  });

  it('warns that PDFium reads no object when an older free entry outranks each row of a stream', async () => {
    const oldest = { ...listing('table', [['freed', 2]]), objects: listing('table', []).objects?.slice(0, 1) };
    const newer = listing('stream', ['uri', 'scripted']);
    const { warnings } = await open([oldest, { ...newer, entries: {}, objects: newer.objects?.slice(1) }], { before });

    expect(warnings).toEqual([expect.stringContaining('which marks the object free with generation 2')]);
  });

  // The inspector doesn't work out which row PDFium keeps here.
  it.each<[string, Section]>([
    ['a stream also lists it as free', listing('stream', ['uri', 'scripted', 'freed'])],
    ['a stream also lists it in an object stream PDFium may not have', listing('stream', ['uri', [2, 88, 0]])],
  ])('names no copy when %s', async (_case, section) => {
    expect((await open([section], { before })).warnings.join(' ')).not.toContain('Object 4 0');
  });

  it.each<[string, Section]>([
    ['the last row of a table has the highest generation', listing('table', ['uri', 'scripted'], 1)],
    ['the last row of a table has the same generation', listing('table', ['scripted', 'uri'])],
    ['the rows give the same place', listing('stream', ['uri', 'uri'])],
    ['a free row lets the last one in', listing('table', ['scripted', 'freed', ['uri', 1]], 2)],
  ])('stays quiet when %s', async (_case, section) => {
    expect(await open([section], { before })).toMatchObject({ notes: [], warnings: [] });
  });
});

describe.each([
  ['', ''],
  [' in a file with bytes before its header', HEAD],
])('a packed entry whose object stream number is past the ones PDFium has%s', (_, before) => {
  const oldest = { ...listing('table', ['scripted']), objects: listing('table', []).objects?.slice(0, 2) };
  const packed: Section['objects'] = [['packed', 9, [[4, uri]]]];

  /** A newer hybrid section whose /XRefStm stream lists object 4 as packed in object 9. */
  const hybrid = (size: number, xrefStm: Record<number, Target>): Section => {
    return { entries: {}, format: 'hybrid', objects: packed, size, xrefStm };
  };

  it('warns and gives the older entry when the stream is listed after it', async () => {
    const { notes, offsetOf, warnings } = await open([oldest, hybrid(9, { 4: 'packed.4', 9: 'packed' })], { before });

    expect(warnings).toEqual([skippedWarning('4 0', offsetOf('scripted'), 'index 0 of object stream 9')]);
    expect(notes).toEqual([ACTIONS_NOTE]);
  });

  it('warns when the stream does not exist', async () => {
    const { offsetOf, warnings } = await open([oldest, { entries: { 4: [2, 88, 0] }, format: 'stream' }], { before });

    expect(warnings).toEqual([skippedWarning('4 0', offsetOf('scripted'), 'index 0 of object stream 88')]);
  });

  it('warns and gives the later row when the same stream lists the object again', async () => {
    const newer: Section = {
      entries: {},
      format: 'stream',
      objects: [['third', 4, uri]],
      rows: [
        [4, [2, 88, 0]],
        [4, 'third'],
      ],
    };
    const { offsetOf, warnings } = await open([oldest, newer]);

    expect(warnings[0]).toBe(skippedWarning('4 0', offsetOf('third'), 'index 0 of object stream 88'));
  });

  it.each<[string, Section[]]>([
    ['/Size is above its number', [oldest, hybrid(10, { 4: 'packed.4', 9: 'packed' })]],
    [
      'an older section lists a higher number',
      [{ ...oldest, rows: [...(oldest.rows ?? []), [12, 'scripted']] }, hybrid(9, { 4: 'packed.4', 9: 'packed' })],
    ],
    [
      'it is in a cross-reference stream, which PDFium reads twice',
      [oldest, { entries: { 4: 'packed.4', 9: 'packed' }, format: 'stream', objects: packed, size: 9 }],
    ],
  ])('adds no note when %s', async (_case, sections) => {
    expect(await open(sections, { before })).toMatchObject({ notes: [], warnings: [] });
  });
});

it('says the check is incomplete when it names an older copy of an object that the stream also frees', async () => {
  // PDFium reads no object here.
  const newer = listing('stream', ['uri', 'freed']);
  const { offsetOf, warnings } = await open([
    listing('table', ['scripted'], 2),
    { ...newer, entries: {}, objects: newer.objects?.slice(2) },
  ]);

  expect(warnings).toEqual([
    expect.stringContaining(`so it reads the copy the first entry gives, at offset ${offsetOf('scripted')}, generation 2.`),
    REPEATED_LIMIT,
  ]);
});

it('says the check is incomplete when it names an older catalogue that the stream also frees', async () => {
  // PDFium reads the packed catalogue here, as the inspector does.
  const newer: Section = {
    entries: {},
    format: 'stream',
    objects: [['packed', 71, [[1, '<< /Type /Catalog /Pages 2 0 R >>']]]],
    rows: [
      [1, 'packed.1'],
      [1, 'freed'],
    ],
    xrefStm: { 71: 'packed' },
  };
  const { offsetOf, warnings } = await open([listing('table', ['scripted']), newer]);

  expect(warnings).toEqual([skippedWarning('1 0', offsetOf('catalogue'), 'index 0 of object stream 71'), REPEATED_LIMIT]);
});

it('says the check is incomplete when it names a catalogue from a stream that also frees it, and a newer table frees it', async () => {
  // PDFium ignores the table's entry, rebuilds the cross-references and reads the last copy.
  const middle: Section = {
    entries: {},
    format: 'stream',
    objects: [
      ['second', 1, '<< /Type /Catalog /Pages 2 0 R >>'],
      ['last', 1, '<< /Type /Catalog /Pages 2 0 R /OpenAction 4 0 R >>'],
    ],
    rows: [
      [1, 'second'],
      [1, 'freed'],
    ],
  };
  const { offsetOf, warnings } = await open([listing('table', ['scripted']), middle, { entries: { 1: 'free' }, format: 'table' }]);

  expect(warnings).toEqual([expect.stringContaining(`reads an older entry, at offset ${offsetOf('second')}.`), REPEATED_LIMIT]);
});

it('names no copy when the offsets count from the start of a file with bytes before its header', async () => {
  // PDFium doesn't find the section, so it rebuilds the cross-references and reads the last copy, which is the inspector's.
  const { notes, warnings } = await open([listing('stream', ['uri', 'scripted'])], { head: HEAD });

  expect({ notes, warnings }).toEqual({ notes: [], warnings: [] });
});
