import type { XRefConflict, XRefEntry } from 'pdf-internals-viewer/inspection';

import { describe, expect, it } from 'vitest';

import type { PdfiumEntryUse } from '../src/lib/pdf/xref-conflicts';

// @ts-expect-error Node ESM fixture generators have no declaration file.
import {
  KEPT_OBJECT_BODIES,
  freedCatalogPdf,
  hybridConflictPdf,
  keptObjectPdf,
  leadingStreamPdf,
  streamSectionConflictPdf,
  xrefSectionsPdf,
} from '../scripts/fixtures/action-fixtures.mjs';
// @ts-expect-error Node ESM fixture generators have no declaration file.
import { compressedPdf } from '../scripts/fixtures/pdf-fixtures.mjs';
import { documentActions } from '../src/lib/pdf/document-actions';
import { runDocumentSearch } from '../src/lib/pdf/document-search';
import { PdfInspector } from '../src/lib/pdf/inspector';
import { diagnosticIssue, documentIssues } from '../src/lib/pdf/issues';
import { MAX_XREF_CONFLICT_WARNINGS } from '../src/lib/pdf/limits';
import { USE_LIMIT_TEXT } from '../src/lib/pdf/pdfium-rebuild';
import { xrefConflictReport } from '../src/lib/pdf/xref-conflicts';

interface HybridOptions {
  table?: string;
  stream?: string;
  update?: { table: string; stream?: string };
}

const open = async (options: HybridOptions) => {
  const fixture = hybridConflictPdf(options);
  const document = await new PdfInspector().open(fixture.bytes, 'hybrid.pdf');
  const objects = new Map(
    document.objects.map((object) => {
      return [object.id, object];
    })
  );

  return { actions: documentActions(document, objects), document, fixture };
};

const conflictWarnings = (warnings: string[]) => {
  return warnings.filter((warning) => {
    return warning.includes('/XRefStm cross-reference stream give different objects');
  });
};

/** The Actions notes about conflicting entries, leaving out the PDFium rebuild note that some of these files also get. */
const conflictNotes = (notes: string[]) => {
  return notes.filter((note) => {
    return note.includes('give different objects');
  });
};

/** Page 3 0 belongs to the plain catalogue, page 7 0 to the one with a JavaScript /OpenAction. */
const SCRIPTED = ['7 0'];
const PLAIN = ['3 0'];

describe('hybrid-reference xref precedence', () => {
  it('uses the in-use table entry over a different /XRefStm entry, and warns', async () => {
    const { actions, document, fixture } = await open({ stream: 'plain', table: 'scripted' });

    expect(document.xrefFormat).toBe('hybrid');
    expect(document.pages).toEqual(SCRIPTED);
    expect(document.warnings).toHaveLength(1);
    expect(
      document.objects.map((object) => {
        return object.id;
      })
    ).toEqual(['1 0', '2 0', '3 0', '4 0', '6 0', '7 0', '8 0', '9 0']);
    expect(document.xrefConflicts).toEqual({ count: 1, ids: ['1 0'], streamCount: 0, streamSectionCount: 0 });
    expect(conflictWarnings(document.warnings)).toEqual([
      `Object 1 0: the xref table and the /XRefStm cross-reference stream give different objects for this number. The table points to offset ${fixture.catalogs.scripted} and the stream to offset ${fixture.catalogs.plain}. The table entry is used, as PDFium does. A reader that uses the stream entry may show a different object.`,
    ]);
    expect(
      actions.actions.map((action) => {
        return [action.entry, action.type, action.holderId];
      })
    ).toEqual([['/OpenAction', 'JavaScript', '1 0']]);
    expect(actions.notes).toEqual([
      'The xref table and the /XRefStm cross-reference stream give different objects for object number 1. Actions are read from the objects in the table, as PDFium does. A reader that uses the stream may run different actions.',
    ]);
  });

  it('finds the /OpenAction of the table catalogue in a Keys search', async () => {
    const { document } = await open({ stream: 'plain', table: 'scripted' });
    const outcome = await runDocumentSearch({
      bytes: new Uint8Array(),
      document: null,
      isCurrent: () => {
        return true;
      },
      objectMap: new Map(),
      objects: document.objects,
      password: undefined,
      readStream: async () => {
        throw new Error('not used');
      },
      scope: 'keys',
      signal: new AbortController().signal,
      term: 'OpenAction',
    });

    expect(
      outcome?.found.map((result) => {
        return result.id;
      })
    ).toEqual(['1 0']);
  });

  it('names a compressed stream entry by its object stream', async () => {
    const { document } = await open({ stream: 'compressed', table: 'scripted' });

    expect(document.pages).toEqual(SCRIPTED);
    expect(conflictWarnings(document.warnings)[0]).toContain('the stream to index 0 of object stream 4.');
  });

  it('lists the conflict as a warning linked to the object used', async () => {
    const { document } = await open({ stream: 'plain', table: 'scripted' });
    const issue = documentIssues(document).find((item) => {
      return item.evidence.includes('/XRefStm');
    });

    expect(issue).toMatchObject({ objectId: '1 0', severity: 'warning', title: 'Two index entries for the same object' });
  });

  it.each([
    ['free', 'scripted'],
    ['omit', 'scripted'],
    ['free', 'plain'],
    ['omit', 'compressed'],
  ])('uses the /XRefStm entry when the table marks the object %s, without a conflict warning', async (table, stream) => {
    const { actions, document } = await open({ stream, table });

    expect(document.pages).toEqual(stream === 'scripted' ? SCRIPTED : PLAIN);
    expect(document.xrefConflicts).toBeUndefined();
    expect(conflictWarnings(document.warnings)).toEqual([]);
    expect(conflictNotes(actions.notes)).toEqual([]);
  });

  it('keeps an in-use table entry over a free /XRefStm entry, without a warning', async () => {
    const { document } = await open({ stream: 'free', table: 'scripted' });

    expect(document.pages).toEqual(SCRIPTED);
    expect(document.xrefConflicts).toBeUndefined();
  });

  it('does not warn when the table and the stream agree', async () => {
    const { document } = await open({ stream: 'plain', table: 'plain' });

    expect(document.pages).toEqual(PLAIN);
    expect(document.xrefConflicts).toBeUndefined();
    expect(conflictWarnings(document.warnings)).toEqual([]);
  });

  it('uses the /XRefStm entry when no object can start at the table offset, and warns', async () => {
    const { actions, document, fixture } = await open({ stream: 'plain', table: 'broken' });

    expect(document.pages).toEqual(PLAIN);
    expect(document.xrefConflicts).toEqual({ count: 1, ids: ['1 0'], pdfium: 'rebuilt', streamCount: 1, streamSectionCount: 0 });
    expect(conflictWarnings(document.warnings)).toEqual([
      `Object 1 0: the xref table and the /XRefStm cross-reference stream give different objects for this number. The table points to offset 0 and the stream to offset ${fixture.catalogs.plain}. No object can start at the table offset, so the stream entry is used. PDFium rebuilds the cross-references by scanning the file instead, and may show a different object.`,
    ]);
    expect(conflictNotes(actions.notes)).toEqual([
      'The xref table and the /XRefStm cross-reference stream give different objects for object number 1. No object can start at the table offsets, so Actions are read from the objects in the stream. PDFium rebuilds the cross-references by scanning the file instead, and may run different actions.',
    ]);
    // PDFium can't read the table's object either, and the rebuild takes the later, scripted catalogue.
    expect(document.pdfiumRebuild).toEqual({ count: 1, ids: ['1 0'], reason: 'root' });
  });

  it('treats a table offset that points at whitespace before the object as the same entry', async () => {
    const { document } = await open({ stream: 'plain', table: 'padded' });

    expect(document.pages).toEqual(PLAIN);
    expect(document.xrefConflicts).toBeUndefined();
  });

  it('does not carry conflicts over to the next document', async () => {
    const inspector = new PdfInspector();

    expect((await inspector.open(hybridConflictPdf().bytes)).xrefConflicts).toBeDefined();
    expect((await inspector.open(compressedPdf(true).bytes)).xrefConflicts).toBeUndefined();
  });

  it('keeps an ordinary hybrid file, whose table and stream list some objects in both, free of warnings', async () => {
    const document = await new PdfInspector().open(compressedPdf(true).bytes);

    expect(document.objects).toHaveLength(7);
    expect(document.xrefConflicts).toBeUndefined();
    expect(document.warnings).toEqual([]);
  });
});

describe('a cross-reference stream that carries /XRefStm', () => {
  it('uses the main stream entry and names both streams in the warning and the note', async () => {
    const fixture = streamSectionConflictPdf();
    const document = await new PdfInspector().open(fixture.bytes, 'stream-section.pdf');
    const actions = documentActions(
      document,
      new Map(
        document.objects.map((object) => {
          return [object.id, object];
        })
      )
    );

    expect(document.xrefFormat).toBe('stream');
    expect(document.pages).toEqual(SCRIPTED);
    expect(document.xrefConflicts).toEqual({ count: 1, ids: ['1 0'], streamCount: 0, streamSectionCount: 1 });
    expect(conflictWarnings(document.warnings)).toEqual([
      `Object 1 0: the main cross-reference stream and the /XRefStm cross-reference stream give different objects for this number. The main stream points to offset ${fixture.catalogs.scripted} and the /XRefStm stream to offset ${fixture.catalogs.plain}. The main stream entry is used, as PDFium does. A reader that uses the /XRefStm stream entry may show a different object.`,
    ]);
    expect(
      documentIssues(document).find((issue) => {
        return issue.evidence.includes('/XRefStm');
      })
    ).toMatchObject({ objectId: '1 0', title: 'Two index entries for the same object' });
    expect(actions.notes).toEqual([
      'The main cross-reference stream and the /XRefStm cross-reference stream give different objects for object number 1. Actions are read from the objects in the main stream, as PDFium does. A reader that uses the /XRefStm stream may run different actions.',
    ]);
  });
});

describe('hybrid-reference xref precedence across incremental updates', () => {
  it('lets a newer table entry override an older section, and skips the older conflict', async () => {
    const { actions, document } = await open({ stream: 'plain', table: 'scripted', update: { table: 'plain' } });

    expect(document.pages).toEqual(PLAIN);
    expect(document.xrefConflicts).toBeUndefined();
    expect(actions.actions).toEqual([]);
    expect(actions.notes).toEqual([]);
  });

  it('uses the table entry over the /XRefStm entry within a newer hybrid section', async () => {
    const { document, fixture } = await open({ stream: 'plain', table: 'plain', update: { stream: 'plain', table: 'scripted' } });

    expect(document.pages).toEqual(SCRIPTED);
    expect(document.xrefConflicts).toEqual({ count: 1, ids: ['1 0'], streamCount: 0, streamSectionCount: 0 });
    expect(conflictWarnings(document.warnings)[0]).toContain(
      `The table points to offset ${fixture.copies.scripted} and the stream to offset ${fixture.copies.plain}.`
    );
  });

  it.each(['omit', 'free'])('lets a newer /XRefStm entry override an older section when the newer table marks it %s', async (table) => {
    const { document } = await open({ stream: 'plain', table: 'plain', update: { stream: 'scripted', table } });

    expect(document.pages).toEqual(SCRIPTED);
    expect(document.xrefConflicts).toBeUndefined();
  });

  it('lets a newer free table entry hide an older object when its stream has no entry', async () => {
    const { document } = await open({ stream: 'plain', table: 'plain', update: { table: 'free' } });

    expect(document.pages).toEqual([]);
    expect(document.xrefConflicts).toBeUndefined();
  });
});

const { letterTree, script, uri } = KEPT_OBJECT_BODIES as Record<string, string>;

type Target = string | [string, number];
interface Section {
  format: 'table' | 'stream' | 'hybrid';
  objects?: [string, number, string, number?][];
  entries: Record<number, Target>;
  xrefStm?: Record<number, Target>;
}

const inspect = async (bytes: Uint8Array) => {
  const document = await new PdfInspector().open(bytes, 'conflict.pdf');
  const objects = new Map(
    document.objects.map((object) => {
      return [object.id, object];
    })
  );

  return { document, notes: documentActions(document, objects).notes };
};

/** The oldest section: the page tree, and `action` as the entry for object 4, the open action. */
const older = (action: Target = 'uri', tree = letterTree): Section => {
  return {
    entries: { 2: 'tree', 4: action },
    format: 'table',
    objects: [
      ['tree', 2, tree],
      ['uri', 4, uri],
    ],
  };
};

/** A newer hybrid section with a URI and a scripted copy of the open action. */
const hybrid = (entries: Section['entries'], xrefStm: Section['xrefStm']): Section => {
  return {
    entries,
    format: 'hybrid',
    objects: [
      ['newer', 4, uri],
      ['scripted', 4, script, 1],
    ],
    xrefStm,
  };
};

const conflictOf = async (sections: Section[]) => {
  const fixture = keptObjectPdf({ sections }) as { bytes: Uint8Array; offsets: Record<string, number> };
  const { document, notes } = await inspect(fixture.bytes);
  const others = document.warnings.filter((warning) => {
    return !warning.includes('give different objects');
  });

  return { document, note: conflictNotes(notes)[0], offsets: fixture.offsets, others, warning: conflictWarnings(document.warnings)[0] };
};

interface SectionOptions {
  objects?: [string, number, string, number?][];
  table?: Record<number, string>;
  stream?: { id: number; keys: string; rows?: Record<number, string> };
  prev?: number;
  xrefStm?: number;
}

const oldest: SectionOptions = {
  objects: [
    ['catalogue', 1, '<< /Type /Catalog /Pages 2 0 R /OpenAction 4 0 R >>'],
    ['tree', 2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    ['page', 3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>'],
  ],
  table: { 1: 'catalogue', 2: 'tree', 3: 'page' },
};

const sectionsPdf = (sections: SectionOptions[], prev?: number) => {
  return (xrefSectionsPdf({ sections: [{ ...oldest, ...(prev === undefined ? {} : { prev }) }, ...sections] }) as { bytes: Uint8Array })
    .bytes;
};

/** A section whose table and /XRefStm stream give the open action different objects, with the same generation. */
const conflictSection = ({ objects = [], table = {}, ...rest }: SectionOptions = {}): SectionOptions => {
  return {
    objects: [['uri', 4, uri], ['scripted', 4, script], ...objects],
    stream: { id: 11, keys: '/Size 60 /W [1 4 2]', rows: { 4: 'scripted' } },
    table: { 4: 'uri', ...table },
    ...rest,
  };
};

// What each warning says about PDFium follows what PDFium (@embedpdf/engine) reads from the same fixture.
describe('the entry PDFium uses when the xref table and the /XRefStm stream conflict', () => {
  it('is the stream entry when it has a higher generation, in the conflict and the PDFium warnings', async () => {
    const { document, note, offsets, others, warning } = await conflictOf([older(), hybrid({ 4: 'newer' }, { 4: 'scripted' })]);

    expect(warning).toBe(
      `Object 4 0: the xref table and the /XRefStm cross-reference stream give different objects for this number. The table points to offset ${offsets.newer} and the stream to offset ${offsets.scripted}, generation 1. The inspector uses the table entry. PDFium uses the stream entry, because it has a higher generation, and may show a different object.`
    );
    expect(others).toEqual([
      expect.stringContaining(`so it reads the copy the first entry gives, at offset ${offsets.scripted}, generation 1.`),
    ]);
    expect(document.xrefConflicts?.pdfium).toEqual({ count: 1, ids: ['4 0'] });
    expect(note).toBe(
      'The xref table and the /XRefStm cross-reference stream give different objects for object number 4. Actions are read from the objects in the table. PDFium uses another entry for object number 4, and may run different actions. Issues compares the entries.'
    );
  });

  it('is the stream entry for the catalogue too', async () => {
    const fixture = freedCatalogPdf({
      copies: [
        ['plain', 0],
        ['scripted', 1],
      ],
      sections: [
        { catalogue: 'plain', format: 'table' },
        { catalogue: 'plain', format: 'hybrid', xrefStm: 'scripted' },
      ],
    });
    const { document } = await inspect(fixture.bytes);

    expect(document.warnings).toEqual([
      expect.stringContaining('PDFium uses the stream entry, because it has a higher generation'),
      expect.stringContaining('Object 1 0: PDFium reads a different catalogue.'),
    ]);
  });

  it('is the stream entry when both lead to the same copy, without a PDFium warning', async () => {
    const { note, others, warning } = await conflictOf([older(), hybrid({ 4: 'newer' }, { 4: ['newer', 1] })]);

    expect(warning).toContain('PDFium uses the stream entry, because it has a higher generation, and it leads to the same object.');
    expect(note).toContain('PDFium uses another entry for object number 4, which leads to the same object. Issues compares the entries.');
    expect(others).toEqual([]);
  });

  it('is the stream entry when its copy has the same content', async () => {
    const { warning } = await conflictOf([
      older(),
      {
        ...hybrid({ 4: 'newer' }, { 4: 'twin' }),
        objects: [
          ['newer', 4, uri],
          ['twin', 4, uri, 1],
        ],
      },
    ]);

    expect(warning).toContain('because it has a higher generation, and it leads to the same object.');
  });

  it('may show another object when the stream entry with the higher generation holds none', async () => {
    const { warning } = await conflictOf([older(), hybrid({ 4: 'newer' }, { 4: 'stray' })]);

    expect(warning).toContain('because it has a higher generation, and may show a different object.');
  });

  it("is not named when a stream's /Index is a reference, as PDFium may read entries the inspector did not", async () => {
    const { document } = await inspect(
      sectionsPdf([
        {
          objects: [
            ['ranges', 21, '[4 1 11 1]'],
            ['hidden', 4, script, 2],
          ],
          stream: { id: 11, keys: '/Size 60 /W [1 4 2] /Index 21 0 R', rows: { 4: 'hidden' } },
          table: { 21: 'ranges' },
        },
        conflictSection({ stream: { id: 12, keys: '/Size 60 /W [1 4 2]', rows: { 4: 'scripted' } } }),
      ])
    );

    expect(conflictWarnings(document.warnings)[0]).toContain(
      'is incomplete, because the inspector cannot tell which entries PDFium reads from a cross-reference stream.'
    );
    expect(document.xrefConflicts?.pdfium).toBe('unknown');
  });

  it('is the table entry in the oldest section, whose stream PDFium skips', async () => {
    const { note, warning } = await conflictOf([
      {
        ...older(),
        entries: { 2: 'tree', 4: 'uri' },
        format: 'hybrid',
        objects: [
          ['tree', 2, letterTree],
          ['uri', 4, uri],
          ['scripted', 4, script, 1],
        ],
        xrefStm: { 4: 'scripted' },
      },
    ]);

    expect(warning).toContain('The table entry is used, as PDFium does.');
    expect(note).toContain('Actions are read from the objects in the table, as PDFium does.');
  });

  it('is the main entry in a cross-reference stream, whose /XRefStm PDFium never reads', async () => {
    const { document } = await inspect(streamSectionConflictPdf({ generation: 1 }).bytes);

    expect(conflictWarnings(document.warnings)[0]).toContain('The main stream entry is used, as PDFium does.');
  });

  it('is neither when an older entry has the highest generation', async () => {
    const { document, offsets, warning } = await conflictOf([
      {
        entries: { 2: 'tree', 4: 'first' },
        format: 'table',
        objects: [
          ['tree', 2, letterTree],
          ['first', 4, script, 2],
        ],
      },
      hybrid({ 4: 'newer' }, { 4: 'scripted' }),
    ]);

    expect(warning).toContain(
      `The inspector uses the table entry. PDFium uses neither entry. It keeps one from another section for this number, offset ${offsets.first}, generation 2, and may show a different object.`
    );
    expect(document.xrefConflicts?.pdfium).toEqual({ count: 1, ids: ['4 0'] });
  });

  it('is neither when an older section frees the number with a higher generation', async () => {
    const { warning } = await conflictOf([older('freed'), hybrid({ 4: 'newer' }, { 4: ['scripted', 0] })]);

    expect(warning).toContain('PDFium uses neither entry. It keeps a free entry with generation 1 for this number, so it reads no object.');
  });

  it('is the table entry when no object can start at its offset, so PDFium reads none and does not rebuild', async () => {
    const { document, note, others, warning } = await conflictOf([older(), hybrid({ 4: 'zero' }, { 4: ['scripted', 0] })]);

    expect(warning).toContain(
      'No object can start at the table offset, so the stream entry is used. PDFium uses the table entry, so it reads no object for this number.'
    );
    expect(others.join()).not.toContain('PDFium');
    expect(document.xrefConflicts).toEqual({
      count: 1,
      ids: ['4 0'],
      pdfium: { count: 1, ids: ['4 0'] },
      streamCount: 1,
      streamSectionCount: 0,
    });
    expect(note).toContain(
      'No object can start at the table offsets, so Actions are read from the objects in the stream. PDFium uses another entry for object number 4,'
    );
  });

  it('is the stream entry when no object can start at the table offset and the stream has the higher generation', async () => {
    const { note, warning } = await conflictOf([older(), hybrid({ 4: 'zero' }, { 4: 'scripted' })]);

    expect(warning).toContain('so the stream entry is used. PDFium uses it too, because it has a higher generation.');
    expect(note).toContain('from the objects in the stream, as PDFium does. A reader that uses the table may run different actions.');
  });

  it('is not named when the entries PDFium keeps lead to no page, so it rebuilds', async () => {
    const { document, note, warning } = await conflictOf([
      older(),
      {
        ...hybrid({ 2: 'newTree', 4: 'newer' }, { 2: 'stray', 4: 'scripted' }),
        objects: [
          ['newTree', 2, letterTree],
          ['newer', 4, uri],
          ['scripted', 4, script, 1],
        ],
      },
    ]);

    expect(document.pdfiumRebuild?.reason).toBe('generation-pages');
    expect(warning).toContain(
      'The inspector uses the table entry. PDFium rebuilds the cross-references by scanning the file instead, and may show a different object.'
    );
    expect(note).toContain('PDFium rebuilds the cross-references by scanning the file instead, and may run different actions.');
  });

  it('is not named when PDFium can not load another /XRefStm stream, so it rebuilds', async () => {
    const { document } = await inspect(sectionsPdf([conflictSection(), { stream: { id: 12, keys: '/Size -1 /W [1 4 2]' } }]));

    expect(conflictWarnings(document.warnings)[0]).toContain('PDFium rebuilds the cross-references by scanning the file instead');
  });

  it.each<[string, SectionOptions[], string]>([
    ['a section does not parse', [conflictSection({ prev: 20 })], 'the inspector could not parse a cross-reference section'],
    [
      'it is not known whether PDFium loads a stream',
      [conflictSection(), { stream: { id: 12, keys: '/Size 60 foo /W [1 4 2]' } }],
      'the inspector could not parse a cross-reference section',
    ],
    [
      'a stream takes its widths through entries the inspector did not read',
      [
        conflictSection({
          objects: [
            ['ranges', 21, '[20 1]'],
            ['widths', 20, '[1 4 2]'],
          ],
          table: { 20: 'widths', 21: 'ranges' },
        }),
        { stream: { id: 12, keys: '/Size 60 /W [1 4 2] /Index 21 0 R' } },
        { stream: { id: 13, keys: '/Size 60 /W 20 0 R' } },
      ],
      'the inspector could not parse a cross-reference section',
    ],
  ])('is not named when %s, and the warning says the check is incomplete', async (_, sections, because) => {
    const { document, notes } = await inspect(sectionsPdf(sections));

    expect(conflictWarnings(document.warnings)[0]).toContain(
      `The inspector uses the table entry. The check for the entry PDFium uses is incomplete, because ${because}`
    );
    expect(document.xrefConflicts?.pdfium).toBe('unknown');
    expect(conflictNotes(notes)[0]).toContain('The check for the entries PDFium uses is incomplete, so PDFium may run different actions.');
  });

  it('is the entry of an /XRefStm stream the inspector could not parse but PDFium reads', async () => {
    const { document } = await inspect(
      sectionsPdf([
        { objects: [['hidden', 4, script, 2]], stream: { id: 11, keys: '/W [1 4 2]', rows: { 4: 'hidden' } } },
        conflictSection({ stream: { id: 12, keys: '/Size 60 /W [1 4 2]', rows: { 4: 'scripted' } } }),
      ])
    );

    expect(conflictWarnings(document.warnings)[0]).toMatch(
      /PDFium uses neither entry\. It keeps one from another section for this number, offset \d+, generation 2, and may show a different object\.$/
    );
  });

  it('agrees with the PDFium warning about a catalogue from a stream the inspector could not parse', async () => {
    const fixture = freedCatalogPdf({
      copies: [
        ['plain', 0],
        ['twin', 0],
        ['scripted', 1],
      ],
      sections: [
        { catalogue: 'plain', format: 'table' },
        { catalogue: 'omit', format: 'hybrid', unsized: true, xrefStm: 'scripted' },
        { catalogue: 'plain', format: 'hybrid', xrefStm: 'twin' },
      ],
    });
    const { document } = await inspect(fixture.bytes);
    const entry = `offset ${fixture.catalogs.scripted}, generation 1`;

    expect(conflictWarnings(document.warnings)[0]).toContain(`It keeps one from another section for this number, ${entry}, and may show`);
    expect(document.warnings.at(-1)).toContain(`which PDFium keeps, at ${entry}.`);
  });

  it('is not named when PDFium keeps a catalogue without pages, so it rebuilds, as the PDFium warning names that catalogue', async () => {
    const { document } = await inspect(
      sectionsPdf([
        {
          objects: [['pageless', 1, '<< /Type /Catalog >>', 1]],
          stream: { id: 11, keys: '/W [1 4 2]', rows: { 1: 'pageless' } },
        },
        conflictSection({ stream: { id: 12, keys: '/Size 60 /W [1 4 2]', rows: { 4: 'scripted' } } }),
      ])
    );

    expect(document.pdfiumRebuild?.reason).toBe('unparsed-root');
    expect(conflictWarnings(document.warnings)[0]).toContain(
      'is incomplete, because the inspector cannot tell whether PDFium rebuilds the cross-references.'
    );
    expect(document.xrefConflicts?.pdfium).toBe('unknown');
  });

  it('is an older entry when the /XRefStm of a cross-reference stream repeats it, as PDFium never reads that stream', async () => {
    const fixture = streamSectionConflictPdf({ generation: 1, older: true });
    const { document } = await inspect(fixture.bytes);

    expect(conflictWarnings(document.warnings)[0]).toContain(
      `The inspector uses the main stream entry. PDFium uses neither entry. It keeps one from another section for this number, offset ${fixture.catalogs.plain}, generation 1, and may show a different object.`
    );
  });

  it('is the stream entry when an older xref table section names the same /XRefStm stream, as PDFium reads it there', async () => {
    const fixture = streamSectionConflictPdf({ generation: 1, shared: true });
    const { document } = await inspect(fixture.bytes);

    expect(document.warnings).toEqual([
      expect.stringContaining(
        'PDFium uses the /XRefStm stream entry, because it has a higher generation, and may show a different object.'
      ),
      expect.stringContaining(`so it reads the copy the first entry gives, at offset ${fixture.catalogs.plain}, generation 1.`),
    ]);
  });

  it('is the stream entry when two xref table sections name the same /XRefStm stream', async () => {
    const section: SectionOptions = {
      objects: [['scripted', 4, script, 1]],
      stream: { id: 11, keys: '/Size 60 /W [1 4 2]', rows: { 4: 'scripted' } },
    };
    const { offsets } = xrefSectionsPdf({ sections: [oldest, section] }) as { offsets: Record<string, number> };
    const { document } = await inspect(
      sectionsPdf([section, { objects: [['uri', 4, uri]], table: { 4: 'uri' }, xrefStm: offsets['stream 11'] }])
    );

    expect(document.warnings).toEqual([
      expect.stringContaining('PDFium uses the stream entry, because it has a higher generation, and may show a different object.'),
      expect.stringContaining(`so it reads the copy the first entry gives, at offset ${offsets.scripted}, generation 1.`),
    ]);
  });

  it('does not come from a stream at byte 0, as PDFium takes /XRefStm 0 as none', async () => {
    const { document } = await inspect(leadingStreamPdf());

    expect(conflictWarnings(document.warnings)).toHaveLength(1);
    expect(document.warnings.join()).not.toContain('PDFium reads a different catalogue');
    expect(document.pdfiumRebuild).toBeUndefined();
  });

  it('is checked promptly when many sections name one large /XRefStm stream, which passes the work limit', async () => {
    const rows = Object.fromEntries(
      Array.from({ length: 30_000 }, (_, index) => {
        return [index + 100, 'scripted'];
      })
    );
    const section: SectionOptions = {
      objects: [['scripted', 4, script, 1]],
      stream: { id: 99, keys: '/Size 70000 /W [1 4 2]', rows: { 4: 'scripted', ...rows } },
    };
    const { offsets } = xrefSectionsPdf({ sections: [oldest, section] }) as { offsets: Record<string, number> };
    const repeats = Array.from({ length: 2000 }, (): SectionOptions => {
      return { xrefStm: offsets['stream 99'] };
    });
    const bytes = sectionsPdf([section, ...repeats, { objects: [['uri', 4, uri]], table: { 4: 'uri' }, xrefStm: offsets['stream 99'] }]);
    const started = performance.now();
    const { document } = await inspect(bytes);

    expect(conflictWarnings(document.warnings)[0]).toContain('The check for the entry PDFium uses is incomplete');
    // Reading the stream for every section takes 60 million steps.
    expect(performance.now() - started).toBeLessThan(10_000);
  });

  it('gives no reason for the stream entry when the table generation is above 65535, which PDFium counts as a lower one', async () => {
    const { warning } = await conflictOf([older(), hybrid({ 4: ['newer', 65536] }, { 4: 'scripted' })]);

    expect(warning).toContain('generation 65536 and the stream to');
    expect(warning).toContain('PDFium uses the stream entry, and may show a different object.');
  });

  it('is not named when a /Prev leads back to a newer section, as PDFium does not load such a chain', async () => {
    const text = Buffer.from(sectionsPdf([conflictSection()], 1111)).toString('latin1');
    const newest = /startxref\n(\d+)\n%%EOF\n$/.exec(text)?.[1] ?? '';
    const { document } = await inspect(
      new Uint8Array(Buffer.from(text.replace('/Prev 1111', `/Prev ${newest.padStart(4, '0')}`), 'latin1'))
    );

    expect(document.warnings.join()).toContain('Circular xref reference');
    expect(conflictWarnings(document.warnings)[0]).toContain(
      'is incomplete, because the inspector cannot tell whether PDFium rebuilds the cross-references.'
    );
  });

  it('is not named when PDFium may read a page tree node differently', async () => {
    const { warning } = await conflictOf([
      older('uri', '<< /Type /Pages /Kids [5 0 R] /Count 1 /Extra --1 >>'),
      hybrid({ 4: 'newer' }, { 4: 'scripted' }),
    ]);

    expect(warning).toContain('is incomplete, because the inspector could not read the catalogue or a page tree node the way PDFium does');
  });
});

const conflict = (objectNumber: number): XRefConflict => {
  return {
    objectNumber,
    section: 'table',
    stream: { generation: 0, offset: 100, type: 'uncompressed' },
    table: { generation: 2, offset: 200, type: 'uncompressed' },
    used: 'table',
  };
};

/** PDFium keeps one of the two entries in conflict for each number. */
const keeps = (sourceOf: (objectNumber: number) => 'stream' | 'table') => {
  return (): PdfiumEntryUse => {
    return {
      entries: new Map(
        Array.from({ length: 2000 }, (_, number) => {
          const from = sourceOf(number);

          return [number, { entry: conflict(number)[from], from }];
        })
      ),
      leadsAlike: () => {
        return false;
      },
      type: 'kept',
    };
  };
};

const keepsTable = keeps(() => {
  return 'table';
});

describe('xrefConflictReport', () => {
  it('has no warnings or summary without conflicts', () => {
    expect(xrefConflictReport([])).toEqual({ warnings: [] });
  });

  it('names the generation of a table entry and the object it gives', () => {
    const report = xrefConflictReport([conflict(5)], keepsTable);

    expect(report.summary).toEqual({ count: 1, ids: ['5 2'], streamCount: 0, streamSectionCount: 0 });
    expect(report.warnings[0]).toContain('Object 5 2: ');
    expect(report.warnings[0]).toContain('The table points to offset 200, generation 2 and the stream to offset 100.');
  });

  it('lists conflicts one by one up to the limit and counts the rest in one warning', () => {
    const conflicts = Array.from({ length: MAX_XREF_CONFLICT_WARNINGS + 1234 }, (_, index) => {
      return conflict(index + 1);
    });
    const report = xrefConflictReport(conflicts, keepsTable);

    expect(report.warnings).toHaveLength(MAX_XREF_CONFLICT_WARNINGS + 1);
    expect(report.warnings.at(-1)).toBe(
      'Cross-reference conflicts not listed: 1,234 more object numbers have different objects in the main cross-reference entries and the /XRefStm cross-reference stream. The main entries are used unless no object can start at their offset.'
    );
    expect(report.summary?.count).toBe(MAX_XREF_CONFLICT_WARNINGS + 1234);
    expect(report.summary?.ids).toHaveLength(MAX_XREF_CONFLICT_WARNINGS);
  });

  it('classifies the warning that counts unlisted conflicts', () => {
    const warning = xrefConflictReport(
      Array.from({ length: MAX_XREF_CONFLICT_WARNINGS + 1 }, (_, index) => {
        return conflict(index + 1);
      }),
      keepsTable
    ).warnings.at(-1);

    expect(warning).toBe(
      'Cross-reference conflicts not listed: 1 more object number has different objects in the main cross-reference entries and the /XRefStm cross-reference stream. The main entries are used unless no object can start at their offset.'
    );
    expect(diagnosticIssue(warning ?? '')).toMatchObject({ severity: 'warning', title: 'Two index entries for the same object' });
  });

  it('says when some conflicts use the table and others the stream', () => {
    const summary = xrefConflictReport(
      [conflict(1), { ...conflict(2), used: 'stream' }],
      keeps((number) => {
        return number === 1 ? 'table' : 'stream';
      })
    ).summary;
    const notes = documentActions(
      { catalogId: undefined, pages: [], xrefConflicts: summary } as unknown as Parameters<typeof documentActions>[0],
      new Map()
    ).notes;

    expect(summary).toEqual({ count: 2, ids: ['1 2', '2 0'], streamCount: 1, streamSectionCount: 0 });
    expect(notes[0]).toContain(
      'Actions are read from the table where an object can start at its offset, and from the stream otherwise, as PDFium does.'
    );
  });

  it('joins a short list of object numbers in the Actions note', () => {
    const summary = xrefConflictReport([1, 2, 3].map(conflict), keepsTable).summary;
    const notes = documentActions(
      { catalogId: undefined, pages: [], xrefConflicts: summary } as unknown as Parameters<typeof documentActions>[0],
      new Map()
    ).notes;

    expect(notes[0]).toContain('give different objects for object numbers 1, 2 and 3.');
  });

  it('shortens a long list of object numbers in the Actions note', () => {
    const summary = xrefConflictReport([1, 2, 3, 4, 5, 6, 7].map(conflict), keepsTable).summary;
    const notes = documentActions(
      { catalogId: undefined, pages: [], xrefConflicts: summary } as unknown as Parameters<typeof documentActions>[0],
      new Map()
    ).notes;

    expect(notes[0]).toBe(
      'The xref table and the /XRefStm cross-reference stream give different objects for object numbers 1, 2, 3, 4, 5 and 2 more. Actions are read from the objects in the table, as PDFium does. A reader that uses the stream may run different actions.'
    );
  });

  it('counts the unlisted conflicts where PDFium uses another entry', () => {
    const conflicts = Array.from({ length: MAX_XREF_CONFLICT_WARNINGS + 3 }, (_, index) => {
      return conflict(index + 1);
    });
    const report = xrefConflictReport(
      conflicts,
      keeps((number) => {
        return number > MAX_XREF_CONFLICT_WARNINGS + 1 ? 'stream' : 'table';
      })
    );

    expect(report.warnings.at(-1)).toContain('unless no object can start at their offset. PDFium uses another entry for 2 of them.');
    expect(report.summary?.pdfium).toEqual({ count: 2, ids: ['102 2', '103 2'] });
  });

  it('says PDFium uses another entry for the only unlisted conflict', () => {
    const conflicts = Array.from({ length: MAX_XREF_CONFLICT_WARNINGS + 1 }, (_, index) => {
      return conflict(index + 1);
    });
    const report = xrefConflictReport(
      conflicts,
      keeps((number) => {
        return number > MAX_XREF_CONFLICT_WARNINGS ? 'stream' : 'table';
      })
    );

    expect(report.warnings.at(-1)).toContain('unless no object can start at their offset. PDFium uses another entry for it.');
  });

  it('says the check is incomplete for a locked file', () => {
    const report = xrefConflictReport([conflict(5)]);

    expect(report.warnings[0]).toContain('The check for the entry PDFium uses is incomplete, because the file is locked');
    expect(report.summary?.pdfium).toBe('unknown');
  });

  it.each<[string, { entry: XRefEntry } | undefined, string]>([
    ['PDFium has no entry', undefined, 'It has no entry for this number, so it reads no object.'],
    [
      'it keeps a packed entry',
      { entry: { indexInStream: 1, streamObjNum: 9, type: 'compressed' } },
      'It keeps one from another section for this number, index 1 of object stream 9,',
    ],
  ])('names neither entry when %s', (_, kept, text) => {
    const report = xrefConflictReport([conflict(5)], () => {
      return {
        entries: new Map(kept ? [[5, kept]] : []),
        leadsAlike: () => {
          return false;
        },
        type: 'kept',
      };
    });

    expect(report.warnings[0]).toContain(text);
  });

  it.each(Object.values(USE_LIMIT_TEXT))('stays a conflict warning when the check is incomplete because %s', (because) => {
    const [warning] = xrefConflictReport([conflict(5)], () => {
      return { because, type: 'unknown' };
    }).warnings;

    expect(diagnosticIssue(warning)).toMatchObject({ severity: 'warning', title: 'Two index entries for the same object' });
  });

  it('does not work out the entries PDFium uses when there are no conflicts', () => {
    const report = xrefConflictReport([], () => {
      throw new Error('not used');
    });

    expect(report).toEqual({ warnings: [] });
  });
});
