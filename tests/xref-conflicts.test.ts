import type { XRefConflict } from 'pdf-internals-viewer/inspection';

import { describe, expect, it } from 'vitest';

// @ts-expect-error Node ESM fixture generators have no declaration file.
import { hybridConflictPdf, streamSectionConflictPdf } from '../scripts/fixtures/action-fixtures.mjs';
// @ts-expect-error Node ESM fixture generators have no declaration file.
import { compressedPdf } from '../scripts/fixtures/pdf-fixtures.mjs';
import { documentActions } from '../src/lib/pdf/document-actions';
import { runDocumentSearch } from '../src/lib/pdf/document-search';
import { PdfInspector } from '../src/lib/pdf/inspector';
import { diagnosticIssue, documentIssues } from '../src/lib/pdf/issues';
import { MAX_XREF_CONFLICT_WARNINGS } from '../src/lib/pdf/limits';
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

    expect(issue).toMatchObject({ objectId: '1 0', severity: 'warning', title: 'Conflicting cross-reference entries' });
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
    expect(document.xrefConflicts).toEqual({ count: 1, ids: ['1 0'], streamCount: 1, streamSectionCount: 0 });
    expect(conflictWarnings(document.warnings)).toEqual([
      `Object 1 0: the xref table and the /XRefStm cross-reference stream give different objects for this number. The table points to offset 0 and the stream to offset ${fixture.catalogs.plain}. No object can start at the table offset, so the stream entry is used. PDFium rebuilds the cross-references for such a file instead, and may show a different object.`,
    ]);
    expect(conflictNotes(actions.notes)).toEqual([
      'The xref table and the /XRefStm cross-reference stream give different objects for object number 1. No object can start at the table offsets, so Actions are read from the objects in the stream. PDFium rebuilds the cross-references for such a file instead, and may run different actions.',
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
    ).toMatchObject({ objectId: '1 0', title: 'Conflicting cross-reference entries' });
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

const conflict = (objectNumber: number): XRefConflict => {
  return {
    objectNumber,
    section: 'table',
    stream: { generation: 0, offset: 100, type: 'uncompressed' },
    table: { generation: 2, offset: 200, type: 'uncompressed' },
    used: 'table',
  };
};

describe('xrefConflictReport', () => {
  it('has no warnings or summary without conflicts', () => {
    expect(xrefConflictReport([])).toEqual({ warnings: [] });
  });

  it('names the generation of a table entry and the object it gives', () => {
    const report = xrefConflictReport([conflict(5)]);

    expect(report.summary).toEqual({ count: 1, ids: ['5 2'], streamCount: 0, streamSectionCount: 0 });
    expect(report.warnings[0]).toContain('Object 5 2: ');
    expect(report.warnings[0]).toContain('The table points to offset 200, generation 2 and the stream to offset 100.');
  });

  it('lists conflicts one by one up to the limit and counts the rest in one warning', () => {
    const conflicts = Array.from({ length: MAX_XREF_CONFLICT_WARNINGS + 1234 }, (_, index) => {
      return conflict(index + 1);
    });
    const report = xrefConflictReport(conflicts);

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
      })
    ).warnings.at(-1);

    expect(diagnosticIssue(warning ?? '')).toMatchObject({ severity: 'warning', title: 'Conflicting cross-reference entries' });
  });

  it('says when some conflicts use the table and others the stream', () => {
    const summary = xrefConflictReport([conflict(1), { ...conflict(2), used: 'stream' }]).summary;
    const notes = documentActions(
      { catalogId: undefined, pages: [], xrefConflicts: summary } as unknown as Parameters<typeof documentActions>[0],
      new Map()
    ).notes;

    expect(summary).toEqual({ count: 2, ids: ['1 2', '2 0'], streamCount: 1, streamSectionCount: 0 });
    expect(notes[0]).toContain(
      'Actions are read from the table where an object can start at its offset, as PDFium does, and from the stream otherwise.'
    );
  });

  it('joins a short list of object numbers in the Actions note', () => {
    const summary = xrefConflictReport([1, 2, 3].map(conflict)).summary;
    const notes = documentActions(
      { catalogId: undefined, pages: [], xrefConflicts: summary } as unknown as Parameters<typeof documentActions>[0],
      new Map()
    ).notes;

    expect(notes[0]).toContain('give different objects for object numbers 1, 2 and 3.');
  });

  it('shortens a long list of object numbers in the Actions note', () => {
    const summary = xrefConflictReport([1, 2, 3, 4, 5, 6, 7].map(conflict)).summary;
    const notes = documentActions(
      { catalogId: undefined, pages: [], xrefConflicts: summary } as unknown as Parameters<typeof documentActions>[0],
      new Map()
    ).notes;

    expect(notes[0]).toBe(
      'The xref table and the /XRefStm cross-reference stream give different objects for object numbers 1, 2, 3, 4, 5 and 2 more. Actions are read from the objects in the table, as PDFium does. A reader that uses the stream may run different actions.'
    );
  });
});
