import { describe, expect, it } from 'vitest';

// @ts-expect-error Node ESM fixture generators have no declaration file.
import { freedCatalogPdf, hybridConflictPdf, hybridLayoutPdf } from '../scripts/fixtures/action-fixtures.mjs';
// @ts-expect-error Node ESM fixture generators have no declaration file.
import { compressedPdf, incrementalPdf, minimalPdf } from '../scripts/fixtures/pdf-fixtures.mjs';
import { documentActions } from '../src/lib/pdf/document-actions';
import { PdfInspector } from '../src/lib/pdf/inspector';
import { documentIssues } from '../src/lib/pdf/issues';

// The expectations follow what PDFium (@embedpdf/engine) does with each fixture: the page size it reports says which copy
// of the catalogue it reads, and the scripted copy's /OpenAction shows up in its document actions.

const inspect = async (bytes: Uint8Array) => {
  const document = await new PdfInspector().open(bytes, 'catalogue.pdf');
  const objects = new Map(
    document.objects.map((object) => {
      return [object.id, object];
    })
  );

  return { actions: documentActions(document, objects), document };
};

type Section = {
  format: 'table' | 'stream' | 'hybrid';
  catalogue: string;
  xrefStm?: string;
  unsized?: boolean;
  overrun?: boolean;
  unreadable?: boolean;
};

const table = (catalogue: string): Section => {
  return { catalogue, format: 'table' };
};

const stream = (catalogue: string): Section => {
  return { catalogue, format: 'stream' };
};

const hybrid = (catalogue: string, xrefStm: string): Section => {
  return { catalogue, format: 'hybrid', xrefStm };
};

const REBUILD_NOTE =
  "The cross-references give the catalogue no in-use entry, so PDFium rebuilds them by scanning the file and reads an unindexed copy of object 1 as the catalogue. Actions are read from the cross-reference entries, so PDFium may run actions that are not listed. The objects PDFium reads aren't indexed, so Keys search doesn't find them either. Issues gives their offsets.";
const OLDER_NOTE =
  "The cross-references give the catalogue no in-use entry, but PDFium doesn't apply the entry that marks it free and reads an older copy of object 1 as the catalogue. Actions are read from the cross-reference entries, so PDFium may run actions that are not listed. The objects PDFium reads aren't indexed, so Keys search doesn't find them either. Issues gives their offsets.";

const rebuildWarning = (offset: number, generation = 0) => {
  const at = generation ? `offset ${offset}, generation ${generation}` : `offset ${offset}`;

  return `Object 1 ${generation}: the cross-references give the catalogue no in-use entry, so the inspector reads none. PDFium rebuilds the cross-references by scanning the file and reads the last copy, at ${at}.`;
};

const catalogueIssue = (document: Awaited<ReturnType<typeof inspect>>['document']) => {
  return documentIssues(document).find((issue) => {
    return issue.title === 'Main record missing from the index';
  });
};

describe('a catalogue the cross-references give no in-use entry', () => {
  it.each<[string, Section[]]>([
    ['a classic table marks it free with generation 0', [table('free')]],
    ['a classic table marks it free with generation 1', [table('freed')]],
    ['a classic table leaves it out', [table('omit')]],
    ['a cross-reference stream marks it free with generation 0', [stream('free')]],
    ['a cross-reference stream marks it free with generation 1', [stream('freed')]],
    ['two tables mark it free', [table('freed'), table('freed')]],
    ['a table and a newer stream mark it free', [table('freed'), stream('free')]],
    ['a newer table frees the older table entry', [table('plain'), table('freed')]],
    ['a newer stream frees the older stream entry with generation 0', [stream('plain'), stream('free')]],
    ['a newer table frees the older stream entry', [stream('plain'), table('freed')]],
    ['a hybrid update leaves it out of its table and its /XRefStm marks it free', [table('plain'), hybrid('omit', 'free')]],
  ])('warns and notes the copy PDFium reads by rebuilding when %s', async (_, sections) => {
    const fixture = freedCatalogPdf({ sections });
    const { actions, document } = await inspect(fixture.bytes);

    expect(document.catalogId).toBe('1 0');
    expect(document.pages).toEqual([]);
    expect(document.pdfiumRebuild).toEqual({ catalogue: '1 0', count: 0, ids: [], reason: 'unlisted-root' });
    expect(document.warnings).toEqual([rebuildWarning(fixture.catalogs.scripted)]);
    expect(actions.actions).toEqual([]);
    expect(actions.notes[0]).toBe(REBUILD_NOTE);
    expect(catalogueIssue(document)).toMatchObject({ severity: 'warning' });
  });

  it.each(['omit', 'freed'])(
    'warns for a hybrid file whose table marks the catalogue %s and whose /XRefStm marks it free',
    async (kind) => {
      const fixture = hybridConflictPdf({ stream: 'free', table: kind });
      const { actions, document } = await inspect(fixture.bytes);

      expect(document.warnings).toEqual([rebuildWarning(fixture.catalogs.scripted)]);
      expect(actions.notes[0]).toBe(REBUILD_NOTE);
    }
  );

  it.each<[string, Section[]]>([
    ['a newer table marks it free with generation 0', [table('plain'), table('free')]],
    ['two newer tables mark it free with generation 0', [table('plain'), table('free'), table('free')]],
    ['a newer table marks the stream entry free with generation 0', [stream('plain'), table('free')]],
    ['a hybrid update marks it free in its table only', [table('plain'), hybrid('free', 'omit')]],
  ])('names the older entry PDFium keeps, without a rebuild, when %s', async (_, sections) => {
    const fixture = freedCatalogPdf({ sections });
    const { actions, document } = await inspect(fixture.bytes);

    expect(document.pdfiumRebuild).toEqual({ catalogue: '1 0', count: 0, ids: [], reason: 'older-root' });
    expect(document.warnings).toEqual([
      `Object 1 0: the cross-references give the catalogue no in-use entry, so the inspector reads none. PDFium doesn't apply the entry that marks it free and reads an older entry, at offset ${fixture.catalogs.plain}.`,
    ]);
    expect(actions.notes[0]).toBe(OLDER_NOTE);
    expect(catalogueIssue(document)).toMatchObject({ severity: 'warning' });
  });

  it('names a packed older entry PDFium keeps', async () => {
    const { document } = await inspect(
      freedCatalogPdf({
        copies: [
          ['packed', 0],
          ['scripted', 0],
        ],
        sections: [stream('packed'), table('free')],
      }).bytes
    );

    expect(document.pdfiumRebuild?.reason).toBe('older-root');
    expect(document.warnings).toEqual([
      "Object 1 0: the cross-references give the catalogue no in-use entry, so the inspector reads none. PDFium doesn't apply the entry that marks it free and reads an older entry, at index 0 of object stream 5.",
    ]);
  });

  it('names the rebuilt copy and says the check is incomplete when a section PDFium reads does not parse', async () => {
    const fixture = freedCatalogPdf({ sections: [table('plain'), { ...hybrid('free', 'free'), unreadable: true }] });
    const { actions, document } = await inspect(fixture.bytes);

    expect(document.pdfiumRebuild).toEqual({ catalogue: '1 0', count: 0, ids: [], limited: true, reason: 'unlisted-root' });
    expect(document.warnings.slice(1)).toEqual([
      rebuildWarning(fixture.catalogs.scripted),
      'PDFium rebuild: the check for objects that PDFium reads differently is incomplete, because the inspector could not parse a cross-reference section that PDFium may read, which may change the entries PDFium keeps.',
    ]);
    expect(actions.notes[0]).toContain('The check stopped early, so other objects may differ too.');
  });

  it('names the catalogue the last trailer gives after a rebuild, rather than the copy of the trailer /Root', async () => {
    const fixture = freedCatalogPdf({
      sections: [table('freed')],
      tail: '20 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\ntrailer\n<< /Size 21 /Root 20 0 R >>\n',
    });
    const { actions, document } = await inspect(fixture.bytes);

    expect(document.pdfiumRebuild).toEqual({ count: 1, ids: ['1 0'], reason: 'unlisted-root', root: '20 0' });
    expect(document.warnings).toEqual([
      `Object 1 0: PDFium reads an object for this number, and the inspector has none. The cross-references give the catalogue no in-use entry, so PDFium rebuilds them by scanning the file and takes the last copy, at offset ${fixture.catalogs.scripted}.`,
      'PDFium rebuild: after the rebuild, PDFium reads object 20 0 as the catalogue, because the last trailer in the file names it.',
    ]);
    expect(actions.notes[0]).toContain('reads a different object for object number 1 and object 20 as the catalogue.');
  });

  it('rebuilds when a free entry with generation 1 comes after the one with generation 0', async () => {
    const fixture = freedCatalogPdf({ sections: [table('plain'), table('freed'), table('free')] });
    const { document } = await inspect(fixture.bytes);

    expect(document.warnings).toEqual([rebuildWarning(fixture.catalogs.scripted)]);
  });

  it('names an earlier copy with a higher generation, which the rebuild keeps', async () => {
    const fixture = freedCatalogPdf({
      copies: [
        ['scripted', 1],
        ['plain', 0],
      ],
      sections: [table('freed')],
    });
    const { document } = await inspect(fixture.bytes);

    expect(document.warnings).toEqual([rebuildWarning(fixture.catalogs.scripted, 1)]);
  });

  it('lists the other objects the rebuild reads differently after the catalogue', async () => {
    const pages = '<< /Type /Pages /Kids [3 0 R] /Count 1 >>';
    const fixture = hybridLayoutPdf({
      objects: [
        ['catalogue', 1, '<< /Type /Catalog /Pages 2 0 R >>'],
        ['pages', 2, pages],
        ['page', 3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>'],
        ['newPages', 2, pages.replace('/Count 1', '/Count 1 /Rotate 90')],
      ],
      stream: { 1: 'free' },
      table: { 2: 'pages', 3: 'page' },
    });
    const { actions, document } = await inspect(fixture.bytes);

    expect(document.pdfiumRebuild).toEqual({ catalogue: '1 0', count: 1, ids: ['2 0'], reason: 'unlisted-root' });
    expect(document.warnings).toEqual([
      rebuildWarning(fixture.offsets.catalogue),
      `Object 2 0: PDFium reads a different object for this number. The cross-references give the catalogue no in-use entry, so PDFium rebuilds them by scanning the file and takes the last copy, at offset ${fixture.offsets.newPages}. The inspector uses the cross-reference entry, offset ${fixture.offsets.pages}.`,
    ]);
    expect(actions.notes[0]).toContain('reads an unindexed copy of object 1 as the catalogue and a different object for object number 2.');
  });

  it.each<[string, Section[]]>([
    ['a table marks it free', [table('freed')]],
    ['a cross-reference stream marks it free', [stream('free')]],
  ])('stays quiet when %s and the file holds no copy, as PDFium then fails to open it', async (_, sections) => {
    const { document } = await inspect(freedCatalogPdf({ copies: [], sections }).bytes);

    expect(document.pdfiumRebuild).toBeUndefined();
    expect(document.warnings).toEqual([]);
  });
});

describe('a catalogue with an in-use entry', () => {
  it.each<[string, Section[]]>([
    ['a classic table', [table('plain')]],
    ['a cross-reference stream', [stream('plain')]],
    ['a newer table that gives the entry an older table marks free', [table('free'), table('plain')]],
  ])('stays quiet for %s', async (_, sections) => {
    const { actions, document } = await inspect(freedCatalogPdf({ sections }).bytes);

    expect(document.pages).toEqual(['3 0']);
    expect(document.pdfiumRebuild).toBeUndefined();
    expect(document.warnings).toEqual([]);
    expect(actions.notes).toEqual([]);
  });

  it.each<[string, () => { bytes: Uint8Array }]>([
    ['a minimal file', minimalPdf],
    ['a file with object streams', compressedPdf],
    [
      'a hybrid-reference file',
      () => {
        return compressedPdf(true);
      },
    ],
    ['an incrementally updated file', incrementalPdf],
  ])('stays quiet for %s', async (_, make) => {
    const { document } = await inspect(make().bytes);

    expect(document.pdfiumRebuild).toBeUndefined();
    expect(document.warnings).toEqual([]);
  });
});

const FREED_NOTE =
  "PDFium keeps an entry that marks the catalogue free, as it doesn't let an in-use entry replace a free one with a higher generation, so it rebuilds the cross-references by scanning the file and reads an unindexed copy of object 1 as the catalogue. Actions are read from the cross-reference entries, so PDFium may run actions that are not listed. The objects PDFium reads aren't indexed, so Keys search doesn't find them either. Issues gives their offsets.";

const freedWarning = ({
  freed = 1,
  used = 0,
  read,
  inspector,
}: {
  freed?: number;
  used?: number;
  read: string;
  inspector: number | string;
}) => {
  const at = typeof inspector === 'string' ? inspector : used ? `offset ${inspector}, generation ${used}` : `offset ${inspector}`;

  return `Object 1 ${used}: PDFium reads a different catalogue. It keeps an entry that marks the catalogue free with generation ${freed} and doesn't let the in-use entry, generation ${used}, replace it, so it rebuilds the cross-references by scanning the file and reads the last copy with the highest generation, at ${read}. The inspector uses the cross-reference entry, ${at}.`;
};

/** A copy of the scripted catalogue appended after the last section. */
const scriptedTail = (generation: number) => {
  return `1 ${generation} obj\n<< /Type /Catalog /Pages 6 0 R /OpenAction 8 0 R >>\nendobj\n`;
};

const tailOffset = (bytes: Uint8Array, tail: string) => {
  return Buffer.from(bytes).lastIndexOf(tail, undefined, 'latin1');
};

// Each case was opened with PDFium (@embedpdf/engine): where the warning names the scripted copy, PDFium reports its 300 by
// 300 page and its JavaScript /OpenAction, and where the file stays quiet, it reports the plain catalogue's 612 by 792 page.
describe('an in-use catalogue entry that PDFium keeps free', () => {
  it.each<[string, Section[]]>([
    ['an older table frees it with generation 1 and a newer table gives it generation 0', [table('freed'), table('plain')]],
    ['an older stream frees it and a newer table gives it', [stream('freed'), table('plain')]],
    ['an older table frees it and a newer stream gives it', [table('freed'), stream('plain')]],
    ['an older stream frees it and a newer stream gives it', [stream('freed'), stream('plain')]],
    ['two newer tables give it after the free entry', [table('freed'), table('plain'), table('plain')]],
    ['a middle table frees the entry an older table gives', [table('plain'), table('freed'), table('plain')]],
    ['a middle /XRefStm stream frees it', [table('omit'), hybrid('omit', 'freed'), table('plain')]],
    ['the /XRefStm stream of the newest section frees what its table gives', [table('omit'), hybrid('plain', 'freed')]],
    ['an older stream frees it and a newer /XRefStm stream gives it', [stream('freed'), hybrid('omit', 'plain')]],
  ])('warns and notes the copy PDFium reads by rebuilding when %s', async (_, sections) => {
    const fixture = freedCatalogPdf({ sections });
    const { actions, document } = await inspect(fixture.bytes);

    expect(document.catalogId).toBe('1 0');
    expect(document.pages).toEqual(['3 0']);
    expect(document.pdfiumRebuild).toEqual({ catalogue: '1 0', count: 0, ids: [], reason: 'freed-root' });
    expect(document.warnings).toEqual([freedWarning({ inspector: fixture.catalogs.plain, read: `offset ${fixture.catalogs.scripted}` })]);
    expect(actions.actions).toEqual([]);
    expect(actions.notes[0]).toBe(FREED_NOTE);
    expect(
      documentIssues(document).find((issue) => {
        return issue.title === 'Chrome reads the main record differently';
      })
    ).toMatchObject({ severity: 'warning' });
  });

  it('compares generations: a free entry with generation 2 outlasts an in-use one with generation 1', async () => {
    const tail = scriptedTail(1);
    const fixture = freedCatalogPdf({ copies: [['plain', 1]], root: '1 1 R', sections: [table('freed2'), table('plain')], tail });
    const { document } = await inspect(fixture.bytes);

    expect(document.warnings).toEqual([
      freedWarning({
        freed: 2,
        inspector: fixture.catalogs.plain,
        read: `offset ${tailOffset(fixture.bytes, tail)}, generation 1`,
        used: 1,
      }),
    ]);
  });

  it('names an earlier copy with a higher generation, which the rebuild prefers to the last copy', async () => {
    const fixture = freedCatalogPdf({
      copies: [
        ['scripted', 5],
        ['plain', 0],
      ],
      sections: [table('freed'), table('plain')],
    });
    const { document } = await inspect(fixture.bytes);

    expect(document.warnings).toEqual([
      freedWarning({ inspector: fixture.catalogs.plain, read: `offset ${fixture.catalogs.scripted}, generation 5` }),
    ]);
  });

  it('names the rebuilt copy when the in-use entry packs the catalogue in an object stream', async () => {
    const fixture = freedCatalogPdf({
      copies: [
        ['packed', 0],
        ['scripted', 0],
      ],
      sections: [table('freed'), stream('packed')],
    });
    const { document } = await inspect(fixture.bytes);

    expect(document.pdfiumRebuild?.reason).toBe('freed-root');
    expect(document.warnings).toEqual([
      freedWarning({ inspector: 'index 0 of object stream 5', read: `offset ${fixture.catalogs.scripted}` }),
    ]);
  });

  it('names a later copy with a higher generation', async () => {
    const tail = '1 5 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n';
    const fixture = freedCatalogPdf({ sections: [table('freed'), table('plain')], tail });
    const { document } = await inspect(fixture.bytes);

    expect(document.warnings).toEqual([
      freedWarning({ inspector: fixture.catalogs.plain, read: `offset ${tailOffset(fixture.bytes, tail)}, generation 5` }),
    ]);
  });

  it('warns and says the check is incomplete when a section PDFium reads does not parse', async () => {
    const fixture = freedCatalogPdf({ sections: [table('freed'), { ...hybrid('plain', 'omit'), unreadable: true }] });
    const { actions, document } = await inspect(fixture.bytes);

    expect(document.pdfiumRebuild).toEqual({ catalogue: '1 0', count: 0, ids: [], limited: true, reason: 'freed-root' });
    expect(document.warnings.slice(-2)).toEqual([
      freedWarning({ inspector: fixture.catalogs.plain, read: `offset ${fixture.catalogs.scripted}` }),
      'PDFium rebuild: the check for objects that PDFium reads differently is incomplete, because the inspector could not parse a cross-reference section that PDFium may read, which may change the entries PDFium keeps.',
    ]);
    expect(actions.notes[0]).toContain('The check stopped early, so other objects may differ too.');
  });

  it.each<[string, Parameters<typeof freedCatalogPdf>[0]]>([
    ['an older table frees it with generation 0', { sections: [table('free'), table('plain')] }],
    [
      'the in-use entry has the same generation as the free one',
      { copies: [['plain', 1]], root: '1 1 R', sections: [table('freed'), table('plain')], tail: scriptedTail(1) },
    ],
    [
      'the in-use entry has the same generation 2 as the free one',
      { copies: [['plain', 2]], root: '1 2 R', sections: [table('freed2'), table('plain')], tail: scriptedTail(1) },
    ],
    ['the free entry is in the oldest /XRefStm stream, which PDFium skips', { sections: [hybrid('omit', 'freed'), table('plain')] }],
    [
      'the rebuild reads the copy the in-use entry gives, as it is the last one',
      {
        copies: [
          ['scripted', 0],
          ['plain', 0],
        ],
        sections: [table('freed'), table('plain')],
      },
    ],
  ])('stays quiet when %s', async (_, options) => {
    const { actions, document } = await inspect(freedCatalogPdf(options).bytes);

    expect(document.pages).toEqual(['3 0']);
    expect(document.pdfiumRebuild).toBeUndefined();
    expect(document.warnings).toEqual([]);
    expect(actions.notes).toEqual([]);
  });
});

const GENERATION_NOTE =
  "PDFium keeps an in-use catalogue entry with a higher generation than the one the inspector uses and reads an unindexed copy of object 1 as the catalogue. Actions are read from the cross-reference entries, so PDFium may run actions that are not listed. The objects PDFium reads aren't indexed, so Keys search doesn't find them either. Issues gives their offsets.";

const generationWarning = ({ read, inspector, kept = 1 }: { read: string; inspector: string; kept?: number }) => {
  return `Object 1 0: PDFium reads a different catalogue. It keeps an in-use entry it reads first, with generation ${kept}, and doesn't let the in-use entry, generation 0, replace it, so it reads the copy the first entry gives, at ${read}. The inspector uses the cross-reference entry, ${inspector}.`;
};

const generationRebuildWarning = ({ read, inspector }: { read: string; inspector: number }) => {
  return `Object 1 0: PDFium reads a different catalogue. It keeps an in-use entry it reads first, with generation 1, and doesn't let the in-use entry, generation 0, replace it. That entry doesn't lead to the catalogue, so it rebuilds the cross-references by scanning the file and reads the last copy with the highest generation, at ${read}. The inspector uses the cross-reference entry, offset ${inspector}.`;
};

/** The scripted catalogue with generation 1, then the plain one with generation 0. */
const SCRIPTED_FIRST: [string, number][] = [
  ['scripted', 1],
  ['plain', 0],
];

/** A plain copy with generation 5 after the last section. A rebuild would read it, so a warning naming another copy shows PDFium kept an entry. */
const PLAIN_TAIL = '1 5 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n';

/** An xref table row for object 1. */
const row = (offset: number, generation: number) => {
  return `1 1\n${String(offset).padStart(10, '0')} ${String(generation).padStart(5, '0')} n`;
};

/** Replaces the first match with a string of the same length, so the offsets stay valid. The first match is in the oldest section. */
const patchFirst = (bytes: Uint8Array, from: string, to: string) => {
  const text = Buffer.from(bytes).toString('latin1');

  expect(to).toHaveLength(from.length);
  expect(text).toContain(from);

  return new Uint8Array(Buffer.from(text.replace(from, to), 'latin1'));
};

// Each case was opened with PDFium (@embedpdf/engine): where the warning names the scripted copy, PDFium reports its 300 by
// 300 page and its JavaScript /OpenAction, even with a plain copy with generation 5 at the end, which a rebuild would read.
// Where the file stays quiet, it reports the plain catalogue's 612 by 792 page.
describe('an in-use catalogue entry that PDFium keeps over a lower-generation one', () => {
  it.each<[string, Section[]]>([
    ['an older table gives it generation 1 and a newer table generation 0', [table('scripted'), table('plain')]],
    ['an older stream gives it generation 1 and a newer table generation 0', [stream('scripted'), table('plain')]],
    ['an older table gives it generation 1 and a newer stream generation 0', [table('scripted'), stream('plain')]],
    ['an older stream gives it generation 1 and a newer stream generation 0', [stream('scripted'), stream('plain')]],
    ['a middle table gives it generation 1 between two with generation 0', [table('plain'), table('scripted'), table('plain')]],
    ['an older table gives it generation 1 and a newer /XRefStm stream generation 0', [table('scripted'), hybrid('omit', 'plain')]],
  ])('warns and notes the copy PDFium reads when %s', async (_, sections) => {
    const fixture = freedCatalogPdf({ copies: SCRIPTED_FIRST, sections, tail: PLAIN_TAIL });
    const { actions, document } = await inspect(fixture.bytes);

    expect(document.catalogId).toBe('1 0');
    expect(document.pages).toEqual(['3 0']);
    expect(document.pdfiumRebuild).toEqual({ catalogue: '1 0', count: 0, ids: [], reason: 'generation-root' });
    expect(document.warnings).toEqual([
      generationWarning({ inspector: `offset ${fixture.catalogs.plain}`, read: `offset ${fixture.catalogs.scripted}, generation 1` }),
    ]);
    expect(actions.actions).toEqual([]);
    expect(actions.notes[0]).toBe(GENERATION_NOTE);
    expect(
      documentIssues(document).find((issue) => {
        return issue.title === 'Chrome reads the main record differently';
      })
    ).toMatchObject({ severity: 'warning' });
  });

  it('warns when the /XRefStm stream of the same section gives it generation 1 and the table generation 0', async () => {
    const fixture = freedCatalogPdf({ copies: SCRIPTED_FIRST, sections: [table('omit'), hybrid('plain', 'scripted')], tail: PLAIN_TAIL });
    const { document } = await inspect(fixture.bytes);

    expect(document.pdfiumRebuild?.reason).toBe('generation-root');
    expect(document.warnings.at(-1)).toBe(
      generationWarning({ inspector: `offset ${fixture.catalogs.plain}`, read: `offset ${fixture.catalogs.scripted}, generation 1` })
    );
  });

  it('warns when the in-use entry PDFium does not apply packs the catalogue in an object stream', async () => {
    const fixture = freedCatalogPdf({
      copies: [
        ['scripted', 1],
        ['packed', 0],
      ],
      sections: [table('scripted'), stream('packed')],
      tail: PLAIN_TAIL,
    });
    const { document } = await inspect(fixture.bytes);

    expect(document.warnings).toEqual([
      generationWarning({ inspector: 'index 0 of object stream 5', read: `offset ${fixture.catalogs.scripted}, generation 1` }),
    ]);
  });

  it('names the copy the kept entry gives although its header has another generation, as PDFium reads it', async () => {
    const fixture = freedCatalogPdf({
      copies: [
        ['scripted', 0],
        ['plain', 0],
      ],
      sections: [table('scripted'), table('plain')],
      tail: PLAIN_TAIL,
    });
    const bytes = patchFirst(fixture.bytes, row(fixture.catalogs.scripted, 0), row(fixture.catalogs.scripted, 1));
    const { document } = await inspect(bytes);

    expect(document.warnings).toEqual([
      generationWarning({ inspector: `offset ${fixture.catalogs.plain}`, read: `offset ${fixture.catalogs.scripted}, generation 1` }),
    ]);
  });

  it('says the check is incomplete when a section PDFium reads does not parse', async () => {
    const fixture = freedCatalogPdf({
      copies: SCRIPTED_FIRST,
      sections: [table('scripted'), { ...hybrid('plain', 'omit'), unreadable: true }],
    });
    const { actions, document } = await inspect(fixture.bytes);

    expect(document.pdfiumRebuild).toEqual({ catalogue: '1 0', count: 0, ids: [], limited: true, reason: 'generation-root' });
    expect(document.warnings.slice(-2)).toEqual([
      generationWarning({ inspector: `offset ${fixture.catalogs.plain}`, read: `offset ${fixture.catalogs.scripted}, generation 1` }),
      'PDFium rebuild: the check for objects that PDFium reads differently is incomplete, because the inspector could not parse a cross-reference section that PDFium may read, which may change the entries PDFium keeps.',
    ]);
    expect(actions.notes[0]).toContain('The check stopped early, so other objects may differ too.');
  });

  it.each<[string, number]>([
    ['holds no object', 3],
    ['holds another object', -1],
    ['lies past the end of the file', 999_999],
  ])('rebuilds and names the copy PDFium reads when the kept entry %s', async (_, offset) => {
    // The oldest section gives the right entry, as PDFium checks the first one there before anything else.
    const fixture = freedCatalogPdf({ copies: SCRIPTED_FIRST, sections: [table('plain'), table('scripted'), table('plain')] });
    const pages = Buffer.from(fixture.bytes).toString('latin1').indexOf('2 0 obj');
    const bytes = patchFirst(fixture.bytes, row(fixture.catalogs.scripted, 1), row(offset < 0 ? pages : offset, 1));
    const { actions, document } = await inspect(bytes);

    // Without the kept entry, the rebuild prefers the scripted copy for its generation.
    expect(document.pdfiumRebuild).toEqual({ catalogue: '1 0', count: 0, ids: [], reason: 'generation-rebuild' });
    expect(document.warnings).toEqual([
      generationRebuildWarning({ inspector: fixture.catalogs.plain, read: `offset ${fixture.catalogs.scripted}, generation 1` }),
    ]);
    expect(actions.notes[0]).toBe(
      "PDFium keeps an in-use catalogue entry with a higher generation than the one the inspector uses, and that entry doesn't lead to the catalogue, so it rebuilds the cross-references by scanning the file and reads an unindexed copy of object 1 as the catalogue. Actions are read from the cross-reference entries, so PDFium may run actions that are not listed. The objects PDFium reads aren't indexed, so Keys search doesn't find them either. Issues gives their offsets."
    );
  });

  it('names a later copy with a higher generation when the kept entry holds no object', async () => {
    const fixture = freedCatalogPdf({
      copies: SCRIPTED_FIRST,
      sections: [table('plain'), table('scripted'), table('plain')],
      tail: PLAIN_TAIL,
    });
    const bytes = patchFirst(fixture.bytes, row(fixture.catalogs.scripted, 1), row(3, 1));
    const { document } = await inspect(bytes);

    expect(document.warnings).toEqual([
      generationRebuildWarning({
        inspector: fixture.catalogs.plain,
        read: `offset ${Buffer.from(bytes).lastIndexOf(PLAIN_TAIL, undefined, 'latin1')}, generation 5`,
      }),
    ]);
  });

  it.each<[string, () => Uint8Array]>([
    [
      'both entries have generation 0',
      () => {
        return freedCatalogPdf({
          copies: [
            ['scripted', 0],
            ['plain', 0],
          ],
          sections: [table('scripted'), table('plain')],
          tail: PLAIN_TAIL,
        }).bytes;
      },
    ],
    [
      'the newer entry has a higher generation',
      () => {
        return freedCatalogPdf({
          copies: [
            ['scripted', 1],
            ['plain', 2],
          ],
          root: '1 2 R',
          sections: [table('scripted'), table('plain')],
        }).bytes;
      },
    ],
    [
      'the entry with generation 1 is in the oldest /XRefStm stream, which PDFium skips',
      () => {
        return freedCatalogPdf({ copies: SCRIPTED_FIRST, sections: [hybrid('omit', 'scripted'), table('plain')], tail: PLAIN_TAIL }).bytes;
      },
    ],
    [
      'the entry with generation 1 gives the same copy',
      () => {
        const fixture = freedCatalogPdf({ sections: [table('plain'), table('plain')], tail: PLAIN_TAIL });

        return patchFirst(fixture.bytes, row(fixture.catalogs.plain, 0), row(fixture.catalogs.plain, 1));
      },
    ],
    [
      'the rebuild reads the copy the inspector reads',
      () => {
        const fixture = freedCatalogPdf({ copies: [['plain', 0]], sections: [table('plain'), table('plain')] });

        return patchFirst(fixture.bytes, row(fixture.catalogs.plain, 0), row(3, 1));
      },
    ],
  ])('stays quiet when %s', async (_, bytes) => {
    const { actions, document } = await inspect(bytes());

    expect(document.pages).toEqual(['3 0']);
    expect(document.pdfiumRebuild).toBeUndefined();
    expect(document.warnings).toEqual([]);
    expect(actions.notes).toEqual([]);
  });

  it("leaves a hybrid table entry that can't hold an object to the conflict warning", async () => {
    const fixture = freedCatalogPdf({
      copies: [
        ['plain', 0],
        ['scripted', 0],
      ],
      sections: [table('omit'), hybrid('plain', 'scripted')],
    });
    const { document } = await inspect(patchFirst(fixture.bytes, row(fixture.catalogs.plain, 0), row(0, 0)));

    expect(document.pdfiumRebuild).toBeUndefined();
    expect(document.warnings).toEqual([expect.stringMatching(/^Object 1 0: the xref table and the \/XRefStm cross-reference stream/)]);
  });
});

const unsized = (catalogue: string, xrefStm: string): Section => {
  return { ...hybrid(catalogue, xrefStm), unsized: true };
};

const UNPARSED_REBUILD_NOTE =
  "PDFium keeps the catalogue entry of an /XRefStm stream the inspector couldn't parse, and that entry doesn't lead to the catalogue, so it rebuilds the cross-references by scanning the file and reads an unindexed copy of object 1 as the catalogue. Actions are read from the cross-reference entries, so PDFium may run actions that are not listed. The objects PDFium reads aren't indexed, so Keys search doesn't find them either. Issues gives their offsets.";

const unparsedRebuildWarning = ({ freed, read, inspector }: { freed?: number; read: string; inspector: number }) => {
  const kept =
    freed === undefined ? "gives the catalogue an entry that doesn't lead to it" : `marks the catalogue free with generation ${freed}`;

  return `Object 1 0: PDFium reads a different catalogue. An /XRefStm stream the inspector couldn't parse ${kept}, and PDFium keeps that entry, so it rebuilds the cross-references by scanning the file and reads the last copy with the highest generation, at ${read}. The inspector uses the cross-reference entry, offset ${inspector}.`;
};

const MISSING_SIZE = expect.stringMatching(/^Error parsing \/XRefStm at \d+: XRef stream missing \/Size$/);

// The inspector's index leaves out an /XRefStm stream without /Size, or with an /Index range past its rows, but PDFium reads
// it. Each case was opened with PDFium (@embedpdf/engine), as above.
describe("an /XRefStm stream the inspector can't parse but PDFium reads", () => {
  it.each<[string, Section[]]>([
    ['it marks the catalogue free with generation 1 over an older in-use entry', [table('plain'), unsized('omit', 'freed')]],
    ['it marks the catalogue free with generation 0 over an older in-use entry', [table('plain'), unsized('omit', 'free')]],
    ['it frees an older cross-reference stream entry', [stream('plain'), unsized('omit', 'freed')]],
    ['it frees the catalogue its own table gives with generation 0', [table('plain'), unsized('plain', 'freed')]],
    ['a newer table gives the catalogue after it frees it', [table('omit'), unsized('omit', 'freed'), table('plain')]],
    ['a newer cross-reference stream gives the catalogue after it frees it', [table('plain'), unsized('omit', 'freed'), stream('plain')]],
    ['an /Index range past its rows makes the inspector reject it', [table('plain'), { ...hybrid('omit', 'freed'), overrun: true }]],
  ])('warns and notes the copy PDFium reads by rebuilding when %s', async (_, sections) => {
    const fixture = freedCatalogPdf({ sections });
    const { actions, document } = await inspect(fixture.bytes);

    expect(document.catalogId).toBe('1 0');
    expect(document.pages).toEqual(['3 0']);
    expect(document.pdfiumRebuild).toEqual({ catalogue: '1 0', count: 0, ids: [], reason: 'unparsed-rebuild' });
    expect(document.warnings.at(-1)).toBe(
      unparsedRebuildWarning({
        freed: sections.some(({ xrefStm }) => {
          return xrefStm === 'free';
        })
          ? 0
          : 1,
        inspector: fixture.catalogs.plain,
        read: `offset ${fixture.catalogs.scripted}`,
      })
    );
    expect(document.warnings).toHaveLength(2);
    expect(actions.actions).toEqual([]);
    expect(actions.notes[0]).toBe(UNPARSED_REBUILD_NOTE);
    expect(
      documentIssues(document).find((issue) => {
        return issue.title === 'Chrome reads the main record differently';
      })
    ).toMatchObject({ severity: 'warning' });
  });

  it('names a later copy with a higher generation, which the rebuild prefers', async () => {
    const tail = '1 5 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n';
    const fixture = freedCatalogPdf({ sections: [table('plain'), unsized('omit', 'freed')], tail });
    const { document } = await inspect(fixture.bytes);

    expect(document.warnings.at(-1)).toBe(
      unparsedRebuildWarning({
        freed: 1,
        inspector: fixture.catalogs.plain,
        read: `offset ${tailOffset(fixture.bytes, tail)}, generation 5`,
      })
    );
  });

  it('rebuilds when its in-use entry for the catalogue holds no object', async () => {
    const fixture = freedCatalogPdf({ sections: [table('plain'), unsized('omit', 'stray')] });
    const { document } = await inspect(fixture.bytes);

    expect(document.pdfiumRebuild?.reason).toBe('unparsed-rebuild');
    expect(document.warnings.at(-1)).toBe(
      unparsedRebuildWarning({ inspector: fixture.catalogs.plain, read: `offset ${fixture.catalogs.scripted}` })
    );
  });

  it('names the other copy its in-use entry gives, which PDFium reads without a rebuild', async () => {
    // A rebuild would read the plain copy with generation 5 at the end.
    const tail = '1 5 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n';
    const fixture = freedCatalogPdf({ sections: [table('plain'), unsized('omit', 'scripted')], tail });
    const { actions, document } = await inspect(fixture.bytes);

    expect(document.pdfiumRebuild).toEqual({ catalogue: '1 0', count: 0, ids: [], reason: 'unparsed-root' });
    expect(document.warnings).toEqual([
      MISSING_SIZE,
      `Object 1 0: PDFium reads a different catalogue. An /XRefStm stream the inspector couldn't parse gives the catalogue another entry, which PDFium keeps, at offset ${fixture.catalogs.scripted}. The inspector uses the cross-reference entry, offset ${fixture.catalogs.plain}.`,
    ]);
    expect(actions.notes[0]).toBe(
      "PDFium takes the catalogue entry from an /XRefStm stream the inspector couldn't parse and reads an unindexed copy of object 1 as the catalogue. Actions are read from the cross-reference entries, so PDFium may run actions that are not listed. The objects PDFium reads aren't indexed, so Keys search doesn't find them either. Issues gives their offsets."
    );
  });

  it('names the copy its in-use entry gives when the cross-references give the catalogue no in-use entry', async () => {
    const tail = '1 5 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n';
    const fixture = freedCatalogPdf({ sections: [table('free'), unsized('omit', 'scripted')], tail });
    const { document } = await inspect(fixture.bytes);

    expect(document.pdfiumRebuild).toEqual({ catalogue: '1 0', count: 0, ids: [], reason: 'unparsed-root' });
    expect(document.warnings.at(-1)).toBe(
      `Object 1 0: the cross-references give the catalogue no in-use entry, so the inspector reads none. PDFium reads the entry an /XRefStm stream the inspector couldn't parse gives it, at offset ${fixture.catalogs.scripted}.`
    );
    expect(catalogueIssue(document)).toMatchObject({ severity: 'warning' });
  });

  it('skips an /Index range with a negative start, as PDFium does', async () => {
    const fixture = freedCatalogPdf({ sections: [table('plain'), unsized('omit', 'scripted')] });
    // The stream's rows are object 1, then object 10. PDFium skips [-1 1] and reads object 1 from the first row.
    const text = Buffer.from(fixture.bytes).toString('latin1');
    const bytes = new Uint8Array(Buffer.from(text.replace('/Index [1 1 10 1]', '/Index [-1 1 1 1]'), 'latin1'));
    const { document } = await inspect(bytes);

    expect(document.pdfiumRebuild?.reason).toBe('unparsed-root');
    expect(document.warnings.at(-1)).toContain(`which PDFium keeps, at offset ${fixture.catalogs.scripted}.`);
  });

  it.each<[string, Parameters<typeof freedCatalogPdf>[0]]>([
    ['it leaves the catalogue out', { sections: [table('plain'), unsized('omit', 'omit')] }],
    [
      'it gives a copy whose bytes match the one the inspector reads',
      {
        copies: [
          ['plain', 0],
          ['twin', 0],
          ['scripted', 0],
        ],
        sections: [table('plain'), unsized('omit', 'twin')],
      },
    ],
    ['its table gives the catalogue in use after it frees it with generation 0', { sections: [table('plain'), unsized('plain', 'free')] }],
    ["it is the oldest section's, which PDFium skips", { sections: [unsized('plain', 'freed'), table('omit')] }],
    ['it gives the entry the inspector uses', { sections: [table('plain'), unsized('omit', 'plain')] }],
    [
      'its /Index range past the rows is the only one that differs',
      { sections: [table('plain'), { ...hybrid('omit', 'omit'), overrun: true }] },
    ],
    [
      'the rebuild reads the copy the inspector reads, as it is the last one',
      {
        copies: [
          ['scripted', 0],
          ['plain', 0],
        ],
        sections: [table('plain'), unsized('omit', 'freed')],
      },
    ],
  ])('stays quiet when %s', async (_, options) => {
    const { actions, document } = await inspect(freedCatalogPdf(options).bytes);

    expect(document.pages).toEqual(['3 0']);
    expect(document.pdfiumRebuild).toBeUndefined();
    expect(document.warnings).toHaveLength(1);
    expect(document.warnings[0]).toMatch(/^Error parsing \/XRefStm at \d+: XRef stream (?:missing \/Size|data truncated)$/);
    expect(actions.notes).toEqual([]);
  });
});
