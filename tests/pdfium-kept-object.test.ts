import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';

// @ts-expect-error Node ESM fixture generators have no declaration file.
import { KEPT_OBJECT_BODIES, hybridLayoutPdf, keptObjectPdf, xrefSectionsPdf } from '../scripts/fixtures/action-fixtures.mjs';
// @ts-expect-error Node ESM fixture generators have no declaration file.
import { encryptBody } from '../scripts/fixtures/encrypt-fixture.mjs';
import { documentActions } from '../src/lib/pdf/document-actions';
import { PdfInspector } from '../src/lib/pdf/inspector';
import { documentIssues } from '../src/lib/pdf/issues';
import { LINEAR_GROWTH, growth } from './growth';

// The expectations follow what PDFium (@embedpdf/engine) does with each fixture. Object 4 is the catalogue's /OpenAction:
// where a warning names the scripted copy, PDFium reports a JavaScript open action, and where the file stays quiet, it reports
// the URI action. Object 2 is the page tree: PDFium reports a 300 by 300 page where a warning names the small tree, and a
// 612 by 792 page otherwise. A stray entry's offset holds no object; PDFium then reports no open action, and rebuilds the
// cross-references for a page tree, reading the copy with generation 5 at the end of the file.

const { letterTree, script, smallTree, uri } = KEPT_OBJECT_BODIES as Record<string, string>;

type Section = {
  format: 'table' | 'stream' | 'hybrid';
  objects?: [string, number, string | [number, string][], number?, boolean?][];
  entries: Record<number, string | [string, number]>;
  unsized?: true;
  wide?: true;
  xrefStm?: Record<number, string>;
};

const inspect = async (sections: Section[], tail = '') => {
  const fixture = keptObjectPdf({ sections, tail }) as { bytes: Uint8Array; offsets: Record<string, number> };
  const document = await new PdfInspector().open(fixture.bytes, 'kept.pdf');
  const objects = new Map(
    document.objects.map((object) => {
      return [object.id, object];
    })
  );

  return { actions: documentActions(document, objects), bytes: fixture.bytes, document, offsets: fixture.offsets };
};

const issue = (document: Awaited<ReturnType<typeof inspect>>['document']) => {
  return documentIssues(document).find((item) => {
    return item.title === 'Chrome reads some objects differently';
  });
};

/** The letter-size page tree, then the scripted action with generation 1 in the oldest section. */
const scriptedFirst = (format: Section['format']): Section => {
  return {
    entries: { 2: 'tree', 4: 'scripted' },
    format,
    objects: [
      ['tree', 2, letterTree],
      ['scripted', 4, script, 1],
    ],
  };
};

const uriUpdate = (format: Section['format']): Section => {
  return { entries: { 4: 'uri' }, format, objects: [['uri', 4, uri]] };
};

const copyWarning = ({ read, used, kept = 1, id = '4 0' }: { read: number; used: string; kept?: number; id?: string }) => {
  const generation = id.split(' ')[1];

  return `Object ${id}: PDFium reads a different object for this number. It keeps an in-use entry it reads first, with generation ${kept}, and doesn't let the in-use entry, generation ${generation}, replace it, so it reads the copy the first entry gives, at offset ${read}, generation ${kept}. The inspector uses the cross-reference entry, ${used}.`;
};

/** For an object the inspector has none for, as a newer table frees it with generation 0. */
const unlistedWarning = (id: string, read: string) => {
  return `Object ${id}: PDFium reads an object for this number, and the inspector has none. PDFium ignores the free entry with generation 0 that a newer xref table gives, and keeps the in-use entry it reads first, at ${read}.`;
};

const isAboutPdfium = (warning: string) => {
  return warning.includes('PDFium');
};

const PAGES_CAUSE =
  'PDFium keeps entries it reads before the ones the inspector uses, and finds no page through the entries it has, so it rebuilds the cross-references by scanning the file and takes the last copy';

const OPENS_EMPTY = 'PDFium finds no page after it rebuilds the cross-references, and opens the file without pages.';

/** PDFium's scan accepts headers the inspector's doesn't, so a number without an object after a rebuild is never called unread. */
const REBUILT_LIMIT = 'the inspector finds no object for a number PDFium reads after it rebuilds';

const OBJECTS_NOTE =
  "PDFium keeps other entries than the ones the inspector uses and reads a different object for object number 4. Actions are read from the cross-reference entries, so PDFium may run actions that are not listed. The objects PDFium reads aren't indexed, so Keys search doesn't find them either. Issues gives their offsets.";

describe('an in-use entry that PDFium keeps over a lower-generation one for an object other than the catalogue', () => {
  it.each<[string, Section[]]>([
    ['an older table gives it generation 1 and a newer table generation 0', [scriptedFirst('table'), uriUpdate('table')]],
    ['an older stream gives it generation 1 and a newer table generation 0', [scriptedFirst('stream'), uriUpdate('table')]],
    ['an older table gives it generation 1 and a newer stream generation 0', [scriptedFirst('table'), uriUpdate('stream')]],
    ['an older stream gives it generation 1 and a newer stream generation 0', [scriptedFirst('stream'), uriUpdate('stream')]],
    [
      'an older table gives it generation 1 and a newer /XRefStm stream generation 0',
      [scriptedFirst('table'), { entries: {}, format: 'hybrid', objects: [['uri', 4, uri]], xrefStm: { 4: 'uri' } }],
    ],
  ])('warns and gives the offset PDFium reads when %s', async (_, sections) => {
    const { actions, document, offsets } = await inspect(sections);

    expect(document.pages).toEqual(['5 0']);
    expect(document.pdfiumRebuild).toEqual({ count: 1, ids: ['4 0'], reason: 'generation-objects' });
    expect(document.warnings).toEqual([copyWarning({ read: offsets.scripted, used: `offset ${offsets.uri}` })]);
    expect(actions.notes[0]).toBe(OBJECTS_NOTE);
    expect(issue(document)).toMatchObject({ severity: 'warning' });
  });

  it('warns when a newer object stream packs it, as a packed entry does not replace one with a non-zero generation', async () => {
    const { document, offsets } = await inspect([
      scriptedFirst('stream'),
      { entries: { 4: 'packed.4', 6: 'packed' }, format: 'stream', objects: [['packed', 6, [[4, uri]]]] },
    ]);

    expect(document.warnings).toEqual([copyWarning({ read: offsets.scripted, used: 'index 0 of object stream 6' })]);
  });

  it('names the copy with the highest generation when a middle section outranks both others', async () => {
    const { document, offsets } = await inspect([
      {
        entries: { 2: 'tree', 4: 'first' },
        format: 'table',
        objects: [
          ['tree', 2, letterTree],
          ['first', 4, uri],
        ],
      },
      { entries: { 4: 'scripted' }, format: 'table', objects: [['scripted', 4, script, 2]] },
      { entries: { 4: 'uri' }, format: 'table', objects: [['uri', 4, uri, 1]] },
    ]);

    expect(document.warnings).toEqual([
      copyWarning({ id: '4 1', kept: 2, read: offsets.scripted, used: `offset ${offsets.uri}, generation 1` }),
    ]);
  });

  it('warns about the page tree PDFium reads, whose pages the inspector does not list', async () => {
    const { document, offsets } = await inspect([
      {
        entries: { 2: 'small', 4: 'uri' },
        format: 'table',
        objects: [
          ['small', 2, smallTree, 1],
          ['uri', 4, uri],
        ],
      },
      { entries: { 2: 'tree' }, format: 'table', objects: [['tree', 2, letterTree]] },
    ]);

    expect(document.pages).toEqual(['5 0']);
    expect(document.pdfiumRebuild).toEqual({ count: 1, ids: ['2 0'], reason: 'generation-objects' });
    expect(document.warnings).toEqual([copyWarning({ id: '2 0', read: offsets.small, used: `offset ${offsets.tree}` })]);
  });

  it('warns that PDFium reads no object when the entry it keeps does not lead to the object', async () => {
    const { actions, document, offsets } = await inspect(
      [{ entries: { 2: 'tree', 4: 'stray' }, format: 'table', objects: [['tree', 2, letterTree]] }, uriUpdate('table')],
      `4 5 obj\n${script}\nendobj\n`
    );

    expect(document.pdfiumRebuild).toEqual({ count: 0, ids: [], reason: 'generation-objects', unread: { count: 1, ids: ['4 0'] } });
    expect(document.warnings).toEqual([
      `Object 4 0: PDFium reads no object for this number. It keeps an in-use entry it reads first, with generation 1, and doesn't let the in-use entry, generation 0, replace it, and the first entry, at offset 3, generation 1, doesn't lead to the object. The inspector uses the cross-reference entry, offset ${offsets.uri}.`,
    ]);
    expect(issue(document)).toMatchObject({ severity: 'warning' });
    expect(actions.notes[0]).toBe(
      'PDFium keeps other entries than the ones the inspector uses and reads no object for object number 4. Actions are read from the cross-reference entries, so PDFium may not run every action listed. Issues gives the entries PDFium uses.'
    );
  });

  it('notes the rebuild when the page tree entry PDFium keeps does not lead to it', async () => {
    const tail = `2 5 obj\n${smallTree}\nendobj\n`;
    const { actions, bytes, document, offsets } = await inspect(
      [
        { entries: { 2: 'stray', 4: 'uri' }, format: 'table', objects: [['uri', 4, uri]] },
        { entries: { 2: 'tree' }, format: 'table', objects: [['tree', 2, letterTree]] },
      ],
      tail
    );
    const read = Buffer.from(bytes).toString('latin1').lastIndexOf(tail);

    expect(document.pdfiumRebuild).toEqual({ count: 1, ids: ['2 0'], reason: 'generation-pages' });
    expect(document.warnings).toEqual([
      `Object 2 0: PDFium reads a different object for this number. PDFium keeps entries it reads before the ones the inspector uses, and finds no page through the entries it has, so it rebuilds the cross-references by scanning the file and takes the last copy, at offset ${read}, generation 5. The inspector uses the cross-reference entry, offset ${offsets.tree}.`,
    ]);
    expect(actions.notes[0]).toMatch(
      /^PDFium keeps entries it reads before the ones the inspector uses and finds no page through the entries it has, so it rebuilds/
    );
  });

  it('lists the catalogue copy and the other objects PDFium reads through older entries', async () => {
    const { document, offsets } = await inspect([
      {
        entries: { 1: 'oldCatalogue', 2: 'tree', 4: 'scripted' },
        format: 'table',
        objects: [
          ['oldCatalogue', 1, '<< /Type /Catalog /Pages 2 0 R /OpenAction 4 0 R /Lang (en) >>', 1],
          ['tree', 2, letterTree],
          ['scripted', 4, script, 1],
        ],
      },
      { entries: { 1: 'catalogue', 4: 'uri' }, format: 'table', objects: [['uri', 4, uri]] },
    ]);

    expect(document.pdfiumRebuild).toEqual({ catalogue: '1 0', count: 1, ids: ['4 0'], reason: 'generation-root' });
    expect(document.warnings).toEqual([
      `Object 1 0: PDFium reads a different catalogue. It keeps an in-use entry it reads first, with generation 1, and doesn't let the in-use entry, generation 0, replace it, so it reads the copy the first entry gives, at offset ${offsets.oldCatalogue}, generation 1. The inspector uses the cross-reference entry, offset ${offsets.catalogue}.`,
      copyWarning({ read: offsets.scripted, used: `offset ${offsets.uri}` }),
    ]);
  });

  // PDFium keeps the objects it read before it rebuilt, so the page tree stays the kept copy while the action comes from the scan.
  it.each([
    ['is not a dictionary', '42'],
    ['has no page', '<< /Type /Pages /Kids [] /Count 0 >>'],
  ])('names the last copy of other objects when the page tree PDFium keeps %s, as it then rebuilds', async (_, body) => {
    const tail = `4 5 obj\n${script}\nendobj\n`;
    const { bytes, document, offsets } = await inspect(
      [
        {
          entries: { 2: 'kept', 4: 'old' },
          format: 'table',
          objects: [
            ['kept', 2, body, 1],
            ['old', 4, uri, 1],
          ],
        },
        {
          entries: { 2: 'tree', 4: 'uri' },
          format: 'table',
          objects: [
            ['tree', 2, letterTree],
            ['uri', 4, uri],
          ],
        },
      ],
      tail
    );

    expect(document.pdfiumRebuild).toEqual({ count: 2, ids: ['2 0', '4 0'], noPage: 'empty', reason: 'generation-pages' });
    expect(document.warnings).toEqual([
      expect.stringContaining(OPENS_EMPTY),
      copyWarning({ id: '2 0', read: offsets.kept, used: `offset ${offsets.tree}` }),
      `Object 4 0: PDFium reads a different object for this number. ${PAGES_CAUSE}, at offset ${Buffer.from(bytes).toString('latin1').lastIndexOf(tail)}, generation 5. The inspector uses the cross-reference entry, offset ${offsets.uri}.`,
    ]);
  });

  it('names the kept catalogue and the rebuilt page tree when the page tree entry leads nowhere', async () => {
    const tail = `2 5 obj\n${smallTree}\nendobj\n`;
    const { bytes, document, offsets } = await inspect(
      [
        {
          entries: { 1: 'kept', 2: 'stray', 4: 'uri' },
          format: 'table',
          objects: [
            ['kept', 1, '<< /Type /Catalog /Pages 2 0 R /OpenAction 4 0 R /Lang (en) >>', 1],
            ['uri', 4, uri],
          ],
        },
        { entries: { 1: 'catalogue', 2: 'tree' }, format: 'table', objects: [['tree', 2, letterTree]] },
      ],
      tail
    );

    expect(document.pdfiumRebuild).toEqual({ catalogue: '1 0', count: 1, ids: ['2 0'], reason: 'generation-pages' });
    expect(document.warnings[0]).toContain(`so it reads the copy the first entry gives, at offset ${offsets.kept}, generation 1.`);
    expect(document.warnings[1]).toContain(
      `${PAGES_CAUSE}, at offset ${Buffer.from(bytes).toString('latin1').lastIndexOf(tail)}, generation 5.`
    );
  });

  it.each([
    [
      'leads to another copy of it',
      'kept',
      { count: 2, ids: ['6 0', '4 0'], reason: 'generation-objects' },
      'a different object for this number, or none. The object is at index 0 of object stream 6, and PDFium reads another copy of that stream, at offset',
    ],
    [
      'leads nowhere',
      'stray',
      { count: 0, ids: [], reason: 'generation-objects', unread: { count: 2, ids: ['6 0', '4 0'] } },
      "no object for this number. The object is at index 0 of object stream 6, and PDFium can't read that stream, because",
    ],
  ])('lists the objects packed in an object stream when the entry PDFium keeps for the stream %s', async (_, target, summary, read) => {
    const data = `4 0 ${script}\n`;
    const { document } = await inspect([
      {
        entries: { 2: 'tree', 6: target },
        format: 'stream',
        objects: [
          ['tree', 2, letterTree],
          ['kept', 6, `<< /Type /ObjStm /N 1 /First 4 /Length ${data.length} >>\nstream\n${data}\nendstream`, 1],
        ],
      },
      { entries: { 4: 'packed.4', 6: 'packed' }, format: 'stream', objects: [['packed', 6, [[4, uri]]]] },
    ]);

    expect(document.pdfiumRebuild).toEqual(summary);
    expect(document.warnings[1]).toContain(`Object 4 0: PDFium reads ${read}`);
  });

  it('names the catalogue when it is packed in an object stream that PDFium reads another copy of', async () => {
    const catalogue = '<< /Type /Catalog /Pages 2 0 R /OpenAction 4 0 R >>';
    const data = `1 0 ${catalogue.replace('4 0 R', '7 0 R')}\n`;
    const sections: Section[] = [
      {
        entries: { 2: 'tree', 4: 'uri', 6: 'kept', 7: 'scripted' },
        format: 'stream',
        objects: [
          ['tree', 2, letterTree],
          ['uri', 4, uri],
          ['scripted', 7, script],
          ['kept', 6, `<< /Type /ObjStm /N 1 /First 4 /Length ${data.length} >>\nstream\n${data}\nendstream`, 1],
        ],
      },
      { entries: { 1: 'packed.1', 6: 'packed' }, format: 'stream', objects: [['packed', 6, [[1, catalogue]]]] },
    ];
    const { actions, document, offsets } = await inspect(sections);

    expect(document.pdfiumRebuild).toEqual({ catalogue: '1 0', count: 1, ids: ['6 0'], reason: 'generation-objects' });
    expect(document.warnings[0]).toBe(
      `Object 1 0: PDFium reads a different catalogue, or none. The object is at index 0 of object stream 6, and PDFium reads another copy of that stream, at offset ${offsets.kept}, generation 1, because it keeps another entry for it than the inspector.`
    );
    expect(actions.notes[0]).toContain('an unindexed copy of object 1 as the catalogue');

    // A page tree entry that leads nowhere as well.
    const stray = { ...sections[0], entries: { ...sections[0].entries, 2: 'stray' } };
    const tree: Section = { entries: { 2: 'newTree' }, format: 'stream', objects: [['newTree', 2, letterTree]] };
    const rebuilt = await inspect([stray, sections[1], tree]);

    // PDFium finds no page through that catalogue and rebuilds, but keeps the catalogue it had read.
    expect(rebuilt.document.pdfiumRebuild).toEqual({ catalogue: '1 0', count: 1, ids: ['6 0'], reason: 'generation-pages' });
    expect(rebuilt.document.warnings.join(' ')).not.toContain('undefined');
  });

  it('reports the rebuild and the last copy when no section gives a page', async () => {
    const tail = `4 5 obj\n${script}\nendobj\n`;
    const { bytes, document } = await inspect(
      [
        {
          entries: { 2: 'empty', 4: 'old' },
          format: 'table',
          objects: [
            ['empty', 2, '<< /Type /Pages /Kids [] /Count 0 >>'],
            ['old', 4, uri, 1],
          ],
        },
        { entries: { 4: 'new' }, format: 'table', objects: [['new', 4, script]] },
      ],
      tail
    );

    expect(document.pdfiumRebuild).toEqual({ count: 1, ids: ['4 0'], noPage: 'empty', reason: 'generation-pages' });
    expect(document.warnings.at(-1)).toContain(
      `${PAGES_CAUSE}, at offset ${Buffer.from(bytes).toString('latin1').lastIndexOf(tail)}, generation 5.`
    );
  });

  it('says the check is incomplete for an entry that leads nowhere after a rebuild that cannot read the encrypted object stream', async () => {
    const fixture = hybridLayoutPdf({
      encrypt: true,
      objects: [
        ['catalogue', 1, '<< /Type /Catalog /Pages 2 0 R /OpenAction 4 0 R >>'],
        ['page', 3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>'],
        ['other', 9, 'null', 1],
      ],
      stream: {},
      table: { 1: 'catalogue', 2: 'other', 3: 'page', 4: 'other' },
      update: {
        objects: [
          ['pages', 2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
          ['packed', 10, [[4, uri]]],
        ],
        stream: { 4: 'packed.4' },
        table: { 2: 'pages', 10: 'packed' },
      },
    }) as { bytes: Uint8Array };
    const document = await new PdfInspector().open(fixture.bytes, 'encrypted.pdf');

    expect(document.pdfiumRebuild).toEqual({ count: 0, ids: [], limited: true, reason: 'generation-pages' });
    expect(document.warnings.at(-1)).toContain(REBUILT_LIMIT);
  });

  it('opens a file promptly when many older entries point at one large object', async () => {
    const numbers = Array.from({ length: 2000 }, (_, index) => {
      return 100 + index;
    });
    const entries = (target: string | [string, number]) => {
      return Object.fromEntries(
        numbers.map((number) => {
          return [number, target];
        })
      );
    };

    const started = performance.now();
    const { document } = await inspect([
      {
        entries: { 2: 'tree', 4: 'uri', ...entries(['large', 1]) },
        format: 'table',
        objects: [
          ['tree', 2, letterTree],
          ['uri', 4, uri],
          ['large', 9, `[${'0 '.repeat(200_000)}]`],
        ],
      },
      {
        entries: Object.fromEntries(
          numbers.map((number) => {
            return [number, `new${number}`];
          })
        ),
        format: 'table',
        objects: numbers.map((number) => {
          return [`new${number}`, number, 'true'];
        }),
      },
    ]);

    expect(document.pdfiumRebuild?.unread?.count).toBe(2000);
    // Parsing the large object for each entry takes over a minute.
    expect(performance.now() - started).toBeLessThan(10_000);
  });

  it('checks a page tree in linear time when many nodes share one /Kids array', async () => {
    const node = '<< /Type /Pages /Kids 50 0 R /Count 0 >>';
    const sharedKids = (count: number) => {
      const numbers = Array.from({ length: count }, (_, index) => {
        return 100 + index;
      });
      const kids = numbers.map((number) => {
        return `${number} 0 R`;
      });
      const entries = numbers.map((number) => {
        return [number, `node${number}`];
      });
      const nodes = numbers.map((number) => {
        return [`node${number}`, number, node];
      });

      return keptObjectPdf({
        sections: [
          {
            entries: { 2: 'root', 4: 'old', 50: 'kids', ...Object.fromEntries(entries) },
            format: 'table',
            objects: [['root', 2, node], ['old', 4, script, 1], ['kids', 50, `[${kids.join(' ')}]`], ...nodes],
          },
          uriUpdate('table'),
        ],
      }).bytes as Uint8Array;
    };

    // Reading the shared array for every node takes 400 million steps for 20,000 nodes.
    expect(
      await growth(20_000, sharedKids, async (bytes) => {
        const document = await new PdfInspector().open(bytes, 'kids.pdf');

        expect(document.pdfiumRebuild?.reason).toBe('generation-pages');
      })
    ).toBeLessThan(LINEAR_GROWTH);
  });

  it('names object numbers in Actions for both groups when there are more differences than warnings', async () => {
    const numbers = Array.from({ length: 105 }, (_, index) => {
      return 100 + index;
    });
    const key = (prefix: string, number: number) => {
      return `${prefix}${number}`;
    };

    const { actions, document } = await inspect([
      {
        entries: {
          2: 'tree',
          4: 'uri',
          ...Object.fromEntries(
            numbers.map((number) => {
              return [number, number < 200 ? key('old', number) : 'stray'];
            })
          ),
        },
        format: 'table',
        objects: [
          ['tree', 2, letterTree],
          ['uri', 4, uri],
          ...numbers.slice(0, 100).map((number): [string, number, string, number] => {
            return [key('old', number), number, 'true', 1];
          }),
        ],
      },
      {
        entries: Object.fromEntries(
          numbers.map((number) => {
            return [number, key('new', number)];
          })
        ),
        format: 'table',
        objects: numbers.map((number): [string, number, string] => {
          return [key('new', number), number, 'false'];
        }),
      },
    ]);

    expect(document.pdfiumRebuild?.count).toBe(100);
    expect(document.pdfiumRebuild?.unread).toEqual({ count: 5, ids: ['200 0', '201 0', '202 0', '203 0', '204 0'] });
    expect(actions.notes[0]).toContain('no object for object numbers 200, 201, 202, 203 and 204');
  });

  it('names the catalogue the last trailer gives when the one PDFium keeps is not a dictionary', async () => {
    const sections: Section[] = [
      {
        entries: { 1: 'number', 2: 'tree', 4: 'scripted' },
        format: 'table',
        objects: [
          ['number', 1, '42', 1],
          ['tree', 2, letterTree],
          ['scripted', 4, script, 1],
        ],
      },
      { entries: { 1: 'catalogue', 4: 'uri' }, format: 'table', objects: [['uri', 4, uri]] },
    ];
    const other = await inspect(sections, '9 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\ntrailer\n<< /Root 9 0 R >>\n');

    expect(other.document.pdfiumRebuild).toMatchObject({ reason: 'unusable-root', root: '9 0' });

    // Without one, PDFium can't open the file, so nothing else it would read is named.
    const { document } = await inspect(sections);

    expect(document.pdfiumRebuild).toEqual({
      catalogue: '1 0',
      count: 0,
      ids: [],
      reason: 'generation-root',
      unusableCatalogue: 'certain',
    });
    expect(document.warnings).toHaveLength(1);
  });

  it('follows the rebuild when the catalogue is packed in an object stream that PDFium cannot read', async () => {
    const catalogue = '<< /Type /Catalog /Pages 2 0 R /OpenAction 4 0 R >>';
    const sections: Section[] = [
      {
        entries: { 2: 'tree', 4: 'uri', 6: 'stray' },
        format: 'stream',
        objects: [
          ['tree', 2, letterTree],
          ['uri', 4, uri],
        ],
      },
      { entries: { 1: 'packed.1', 6: 'packed' }, format: 'stream', objects: [['packed', 6, [[1, catalogue]]]] },
    ];
    const tail = `1 5 obj\n${catalogue.replace('/OpenAction 4 0 R', `/OpenAction ${script}`)}\nendobj\n`;
    const { bytes, document } = await inspect(sections, tail);

    expect(document.pdfiumRebuild).toEqual({ catalogue: '1 0', count: 0, ids: [], reason: 'generation-pages' });
    expect(document.warnings.at(-1)).toContain(
      `with the highest generation, at offset ${Buffer.from(bytes).toString('latin1').lastIndexOf(tail)}, generation 5.`
    );
  });

  it('says it cannot tell whether PDFium rebuilds when the page tree is packed in a stream PDFium reads another copy of', async () => {
    const data = '8 0 null\n';
    const { document } = await inspect([
      {
        entries: { 4: 'uri', 6: 'kept' },
        format: 'stream',
        objects: [
          ['uri', 4, uri],
          ['kept', 6, `<< /Type /ObjStm /N 1 /First 4 /Length ${data.length} >>\nstream\n${data}\nendstream`, 1],
        ],
      },
      { entries: { 2: 'packed.2', 6: 'packed' }, format: 'stream', objects: [['packed', 6, [[2, letterTree]]]] },
    ]);

    expect(document.pdfiumRebuild).toEqual({ count: 2, ids: ['6 0', '2 0'], limited: true, reason: 'generation-objects' });
    expect(document.warnings.at(-1)).toContain('so it cannot tell whether PDFium finds a page');
  });

  it.each([
    ['has a stray keyword', '<< /Type /Action /S /JavaScript /JS (app.alert\\(1\\)) junk >>'],
    ['has an array that never closes', '<< /S /JavaScript /JS (app.alert\\(1\\)) /X [ >>'],
  ])('warns about the copy PDFium reads when its dictionary %s, as PDFium reads it leniently', async (_, body) => {
    const { document, offsets } = await inspect([
      {
        entries: { 2: 'tree', 4: 'old' },
        format: 'table',
        objects: [
          ['tree', 2, letterTree],
          ['old', 4, body, 1],
        ],
      },
      uriUpdate('table'),
    ]);

    expect(document.warnings).toEqual([copyWarning({ read: offsets.old, used: `offset ${offsets.uri}` })]);
  });

  describe('when the catalogue is the only object it keeps another copy of', () => {
    const scriptedCatalogue = `<< /Type /Catalog /Pages 2 0 R /OpenAction ${script} >>`;
    const catalogueFirst = (body: string): Section[] => {
      return [
        {
          entries: { 1: 'kept', 2: 'tree', 4: 'uri' },
          format: 'table',
          objects: [
            ['kept', 1, body, 1],
            ['tree', 2, letterTree],
            ['uri', 4, uri],
          ],
        },
        { entries: { 1: 'catalogue' }, format: 'table' },
      ];
    };

    it('names the copy when its dictionary is malformed', async () => {
      const { document, offsets } = await inspect(catalogueFirst(scriptedCatalogue.replace(/>>$/, 'junk >>')));

      expect(document.pdfiumRebuild).toEqual({ catalogue: '1 0', count: 0, ids: [], reason: 'generation-root' });
      expect(document.warnings[0]).toContain(`so it reads the copy the first entry gives, at offset ${offsets.kept}, generation 1.`);
    });

    it('follows the rebuild when that copy leads to no page', async () => {
      const tail = `4 5 obj\n${script}\nendobj\n`;
      const { bytes, document } = await inspect(catalogueFirst('<< /Type /Catalog /Pages 77 0 R /OpenAction 4 0 R >>'), tail);

      expect(document.pdfiumRebuild).toEqual({ catalogue: '1 0', count: 1, ids: ['4 0'], noPage: 'empty', reason: 'generation-pages' });
      expect(document.warnings[0]).toContain(OPENS_EMPTY);
      expect(document.warnings[2]).toContain(
        `${PAGES_CAUSE}, at offset ${Buffer.from(bytes).toString('latin1').lastIndexOf(tail)}, generation 5.`
      );
    });

    it('names the catalogue the last trailer gives when that copy is not a dictionary', async () => {
      const tail = '9 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\ntrailer\n<< /Root 9 0 R >>\n';
      const { document } = await inspect(catalogueFirst('42'), tail);

      expect(document.pdfiumRebuild).toEqual({ count: 1, ids: ['1 0'], reason: 'unusable-root', root: '9 0' });
    });

    it('follows the rebuild when the entry has offset 0, where PDFium reads nothing', async () => {
      const tail = `1 5 obj\n${scriptedCatalogue}\nendobj\n`;
      const { bytes } = await inspect(
        [
          {
            entries: { 1: 'stray', 2: 'tree', 4: 'uri' },
            format: 'table',
            objects: [
              ['tree', 2, letterTree],
              ['uri', 4, uri],
            ],
          },
          { entries: { 1: 'catalogue' }, format: 'table' },
        ],
        tail
      );
      const text = Buffer.from(bytes).toString('latin1').replace('0000000003 00001 n', '0000000000 00001 n');
      const document = await new PdfInspector().open(new Uint8Array(Buffer.from(text, 'latin1')), 'zero.pdf');

      expect(document.pdfiumRebuild).toEqual({ catalogue: '1 0', count: 0, ids: [], reason: 'generation-rebuild' });
      expect(document.warnings[0]).toContain(`at offset ${text.lastIndexOf(tail)}, generation 5.`);
    });
  });

  // PDFium looks at the first token after "N G obj". When no object starts with it, the entry leads to none.
  describe.each([
    ['is empty', ''],
    ['is a comment', '% note'],
    ['is an unknown keyword', 'foo'],
    ['starts with an unknown keyword', `foo ${script}`],
    ['is a keyword that only starts like null', 'nullx'],
    ['closes a dictionary it never opened', '>>'],
    ['closes an array it never opened', ']'],
  ])('when the body at the entry it keeps %s', (_, body) => {
    it('follows the rebuild for the catalogue, and names the copy PDFium then reads', async () => {
      const tail = `1 5 obj\n<< /Type /Catalog /Pages 2 0 R /OpenAction ${script} >>\nendobj\n`;
      const { bytes, document, offsets } = await inspect(
        [
          {
            entries: { 1: 'kept', 2: 'tree', 4: 'uri' },
            format: 'table',
            objects: [
              ['kept', 1, body, 1],
              ['tree', 2, letterTree],
              ['uri', 4, uri],
            ],
          },
          { entries: { 1: 'catalogue' }, format: 'table' },
        ],
        tail
      );

      expect(document.pdfiumRebuild).toEqual({ catalogue: '1 0', count: 0, ids: [], reason: 'generation-rebuild' });
      expect(document.warnings).toEqual([
        `Object 1 0: PDFium reads a different catalogue. It keeps an in-use entry it reads first, with generation 1, and doesn't let the in-use entry, generation 0, replace it. That entry doesn't lead to the catalogue, so it rebuilds the cross-references by scanning the file and reads the last copy with the highest generation, at offset ${Buffer.from(bytes).toString('latin1').lastIndexOf(tail)}, generation 5. The inspector uses the cross-reference entry, offset ${offsets.catalogue}.`,
      ]);
    });

    it('says PDFium reads no object for an action', async () => {
      const { document, offsets } = await inspect([
        {
          entries: { 2: 'tree', 4: 'old' },
          format: 'table',
          objects: [
            ['tree', 2, letterTree],
            ['old', 4, body, 1],
          ],
        },
        uriUpdate('table'),
      ]);

      expect(document.pdfiumRebuild).toEqual({ count: 0, ids: [], reason: 'generation-objects', unread: { count: 1, ids: ['4 0'] } });
      expect(document.warnings).toEqual([
        `Object 4 0: PDFium reads no object for this number. It keeps an in-use entry it reads first, with generation 1, and doesn't let the in-use entry, generation 0, replace it, and the first entry, at offset ${offsets.old}, generation 1, doesn't lead to the object. The inspector uses the cross-reference entry, offset ${offsets.uri}.`,
      ]);
    });
  });

  it.each(['42', 'null', 'true', '[ ]', '(text)', '/Name', '<41>'])(
    'names the copy PDFium reads for an action when its body is %s, which is an object',
    async (body) => {
      const { document, offsets } = await inspect([
        {
          entries: { 2: 'tree', 4: 'old' },
          format: 'table',
          objects: [
            ['tree', 2, letterTree],
            ['old', 4, body, 1],
          ],
        },
        uriUpdate('table'),
      ]);

      expect(document.warnings).toEqual([copyWarning({ read: offsets.old, used: `offset ${offsets.uri}` })]);
    }
  );

  it('gives the offset of the catalogue PDFium keeps when the newer one is packed in a stream PDFium reads another copy of', async () => {
    const data = '6 0 << >>\n';
    const { actions, document, offsets } = await inspect([
      {
        entries: { 1: ['catalogue', 1], 2: 'tree', 4: 'scripted', 10: 'kept' },
        format: 'stream',
        objects: [
          ['tree', 2, letterTree],
          ['scripted', 4, script],
          ['kept', 10, `<< /Type /ObjStm /N 1 /First 4 /Length ${data.length} >>\nstream\n${data}\nendstream`, 1],
        ],
      },
      {
        entries: { 1: 'packed.1', 10: 'packed' },
        format: 'stream',
        objects: [['packed', 10, [[1, '<< /Type /Catalog /Pages 2 0 R >>']]]],
      },
    ]);

    expect(document.pdfiumRebuild).toEqual({ catalogue: '1 0', count: 1, ids: ['10 0'], reason: 'generation-root' });
    expect(document.warnings.slice(0, 1)).toEqual([
      `Object 1 0: PDFium reads a different catalogue. It keeps an in-use entry it reads first, with generation 1, and doesn't let the in-use entry, generation 0, replace it, so it reads the copy the first entry gives, at offset ${offsets.catalogue}, generation 1. The inspector uses the cross-reference entry, index 0 of object stream 10.`,
    ]);
    expect(document.warnings.join(' ')).not.toContain('incomplete');
    expect(actions.notes[0]).toContain('an unindexed copy of object 1 as the catalogue');
  });

  describe('when the newest entry for the catalogue is a free one that PDFium ignores', () => {
    const olderCatalogue = (offset: number) => {
      return `Object 1 0: the cross-references give the catalogue no in-use entry, so the inspector reads none. PDFium doesn't apply the entry that marks it free and reads an older entry, at offset ${offset}.`;
    };

    it('names the other objects PDFium reads through older entries too', async () => {
      const { actions, document, offsets } = await inspect([
        scriptedFirst('table'),
        { entries: { 1: 'free', 4: 'uri' }, format: 'table', objects: [['uri', 4, uri]] },
      ]);

      expect(document.pdfiumRebuild).toEqual({ catalogue: '1 0', count: 1, ids: ['4 0'], reason: 'older-root' });
      expect(document.warnings.filter(isAboutPdfium)).toEqual([
        olderCatalogue(offsets.catalogue),
        copyWarning({ read: offsets.scripted, used: `offset ${offsets.uri}` }),
      ]);
      expect(actions.notes[0]).toContain('an older copy of object 1 as the catalogue and a different object for object number 4');
    });

    it('still names that catalogue when the page tree entry leads nowhere and PDFium rebuilds', async () => {
      const tail = `2 5 obj\n${smallTree}\nendobj\n`;
      const { bytes, document, offsets } = await inspect(
        [
          { entries: { 2: 'stray', 4: 'uri' }, format: 'table', objects: [['uri', 4, uri]] },
          { entries: { 1: 'free', 2: 'tree' }, format: 'table', objects: [['tree', 2, letterTree]] },
        ],
        tail
      );

      expect(document.pdfiumRebuild).toEqual({ catalogue: '1 0', count: 1, ids: ['2 0'], reason: 'generation-pages' });
      expect(document.warnings.filter(isAboutPdfium)).toEqual([
        olderCatalogue(offsets.catalogue),
        `Object 2 0: PDFium reads a different object for this number. ${PAGES_CAUSE}, at offset ${Buffer.from(bytes).toString('latin1').lastIndexOf(tail)}, generation 5. The inspector uses the cross-reference entry, offset ${offsets.tree}.`,
      ]);
    });

    it('names the catalogue the last trailer gives when the older one has no page', async () => {
      const { document, offsets } = await inspect(
        [
          {
            entries: { 1: 'number', 2: 'tree', 4: 'scripted' },
            format: 'table',
            objects: [
              ['number', 1, '42'],
              ['tree', 2, letterTree],
              ['scripted', 4, script, 1],
            ],
          },
          { entries: { 1: 'free', 4: 'uri' }, format: 'table', objects: [['uri', 4, uri]] },
        ],
        '9 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\ntrailer\n<< /Root 9 0 R >>\n'
      );

      expect(document.pdfiumRebuild).toMatchObject({ reason: 'unusable-root', root: '9 0' });
      expect(document.warnings.filter(isAboutPdfium)[0]).toBe(
        `Object 1 0: PDFium reads an object for this number, and the inspector has none. PDFium doesn't apply the entry that marks it free and reads an older entry, at offset ${offsets.number}.`
      );
    });

    it('lists the other objects without claiming a rebuild when that catalogue is packed in an object stream', async () => {
      const { document } = await inspect([
        {
          entries: { 1: 'packed.1', 2: 'tree', 4: 'scripted', 6: 'packed' },
          format: 'stream',
          objects: [
            ['tree', 2, letterTree],
            ['scripted', 4, script, 1],
            ['packed', 6, [[1, '<< /Type /Catalog /Pages 2 0 R /OpenAction 4 0 R >>']]],
          ],
        },
        { entries: { 1: 'free', 4: 'uri' }, format: 'table', objects: [['uri', 4, uri]] },
      ]);

      expect(document.pdfiumRebuild).toEqual({ catalogue: '1 0', count: 1, ids: ['4 0'], reason: 'older-root' });
      expect(document.warnings.join(' ')).not.toContain('rebuilds');
    });
  });

  // PDFium only drops its entries and rebuilds when it finds no page, or reads no object, through them.
  describe('when it depends on a page tree node whether PDFium rebuilds', () => {
    const NODE_LIMIT =
      'PDFium rebuild: the check for objects that PDFium reads differently is incomplete, because the inspector could not read the catalogue or a page tree node the way PDFium does, so it cannot tell whether PDFium finds a page.';

    /** A page tree in the oldest section, and the entry for object 4 that PDFium keeps: the scripted action or a stray one. */
    const treeFirst = (body: string, action: 'old' | 'stray' = 'old', generation = 0): Section => {
      return {
        entries: { 2: 'kept', 4: action },
        format: 'table',
        objects: [
          ['kept', 2, body, generation],
          ['old', 4, script, 1],
        ],
      };
    };

    const tail = `2 5 obj\n${smallTree}\nendobj\n4 5 obj\n${script}\nendobj\n`;

    it.each<[string, Section['entries'], string]>([
      ['the catalogue is freed too', { 1: 'free', 2: 'free' }, 'older-root'],
      ['the catalogue stays listed', { 2: 'free' }, 'generation-objects'],
    ])('follows the page tree through a free entry that PDFium ignores when %s', async (_, freed, reason) => {
      const { document, offsets } = await inspect([
        treeFirst(letterTree),
        { entries: { ...freed, 4: 'uri' }, format: 'table', objects: [['uri', 4, uri]] },
      ]);

      expect(document.pdfiumRebuild).toMatchObject({ count: 2, ids: ['2 0', '4 0'], reason });
      expect(document.pdfiumRebuild?.limited).toBeUndefined();
      expect(document.warnings).toContain(copyWarning({ read: offsets.old, used: `offset ${offsets.uri}` }));
      expect(document.warnings).toContain(unlistedWarning('2 0', `offset ${offsets.kept}`));
      expect(document.warnings.join(' ')).not.toContain('rebuilds');
    });

    it.each<[string, string, string[]?]>([
      ['has an array that never closes', '<< /Type /Pages /A [ >> /Kids [5 0 R] /Count 1 >>'],
      ['has an array that never closes after its kids', '<< /Type /Pages /Kids [5 0 R] /Count 1 /A [ >>'],
      ['has a string that never closes', '<< /Type /Pages /Kids [5 0 R] /Count 1 /A (text >>'],
      ['is a reference to another object', '7 0 R'],
      ['has a kid reference without a space before its R', '<< /Type /Pages /Kids [5 0R] /Count 0 >>'],
      ['has a count with two signs', '<< /Type /Pages /Kids [5 0 R] /Count --1 >>'],
      ['has a count that is out of range', '<< /Type /Pages /Kids [] /Count 99999999999 >>'],
      [
        'names its kids after a byte that PDFium takes as whitespace',
        '<< /Type /Pages /Kids\u0080[] /Count 0 >>',
        ['Object 2 0: the page tree root has no /Kids, so PDFium may not load a page here.'],
      ],
    ])('says it cannot tell when the page tree %s', async (_, body, others = []) => {
      const { document } = await inspect([treeFirst(body, 'stray'), uriUpdate('table')], tail);

      expect(document.warnings.filter(isAboutPdfium)).toEqual([NODE_LIMIT, ...others]);
      expect(document.pdfiumRebuild).toEqual({ count: 0, ids: [], limited: true, reason: 'generation-objects' });
    });

    /** The page tree packed in object stream 6, after the objects in `first`, and a stray entry for object 4. */
    const packedTree = (first: [number, string][] = []): Section[] => {
      return [
        {
          entries: { 2: 'packed.2', 4: 'stray', 6: 'packed' },
          format: 'stream',
          objects: [['packed', 6, [...first, [2, letterTree]]]],
        },
        uriUpdate('table'),
      ];
    };

    it('says PDFium reads no object when it finds a page through a packed page tree', async () => {
      const { document } = await inspect(packedTree([[9, 'null']]), tail);

      expect(document.pdfiumRebuild).toEqual({ count: 0, ids: [], reason: 'generation-objects', unread: { count: 1, ids: ['4 0'] } });
    });

    // PDFium leaves object number 0 out of an object stream's index and checks the stream's own number.
    it.each<[string, [number, string][], [string, string]]>([
      ['follows an object with number 0', [[0, 'null']], ['', '']],
      ['is in a stream whose header gives another number', [], ['6 0 obj', '8 0 obj']],
    ])('says it cannot tell when the packed page tree %s', async (_, first, [from, to]) => {
      const { bytes } = await inspect(packedTree(first), tail);
      const text = Buffer.from(bytes).toString('latin1').replace(from, to);
      const document = await new PdfInspector().open(new Uint8Array(Buffer.from(text, 'latin1')), 'packed.pdf');

      expect(document.warnings.filter(isAboutPdfium)).toEqual([NODE_LIMIT]);
    });

    it("reports the rebuild when PDFium skips the packed page tree because its stream's number is not below /Size", async () => {
      const { bytes } = await inspect(packedTree(), tail);
      const text = Buffer.from(bytes).toString('latin1').replace('trailer\n<< /Size 30', 'trailer\n<< /Size 6 ');
      const document = await new PdfInspector().open(new Uint8Array(Buffer.from(text, 'latin1')), 'packed.pdf');

      expect(document.pdfiumRebuild).toMatchObject({ ids: ['2 0', '4 0'], reason: 'generation-pages' });
    });

    const LAYOUT_LIMIT = 'so the inspector cannot tell which entries PDFium keeps';

    it('says it cannot tell when the file has a byte before its header, as PDFium counts offsets from the header', async () => {
      const { bytes } = await inspect([treeFirst(letterTree, 'stray'), uriUpdate('table')], tail);
      // The offsets count from the start of the file, so each grows by one. The stray one still holds no object.
      const text = Buffer.from(bytes)
        .toString('latin1')
        .replace(/\d{10}(?= \d{5} n)/g, (offset) => {
          return String(Number(offset) + 1).padStart(10, '0');
        })
        .replace(/(?<=startxref\n|\/Prev )\d+/g, (offset) => {
          return String(Number(offset) + 1);
        });
      const document = await new PdfInspector().open(new Uint8Array(Buffer.from(`\n${text}`, 'latin1')), 'shifted.pdf');

      expect(document.pdfiumRebuild).toEqual({ count: 0, ids: [], limited: true, reason: 'generation-objects' });
      expect(document.warnings.at(-1)).toContain(LAYOUT_LIMIT);
    });

    it('says it cannot tell when the first entry of the oldest table is for a packed object', async () => {
      const { document } = await inspect(
        [
          { entries: { 1: 'free', 2: 'tree', 4: 'stray' }, format: 'table', objects: [['tree', 2, letterTree]] },
          {
            entries: { 1: 'packed.1', 4: 'uri', 8: 'packed' },
            format: 'stream',
            objects: [
              ['uri', 4, uri],
              ['packed', 8, [[1, '<< /Type /Catalog /Pages 2 0 R /OpenAction 4 0 R >>']]],
            ],
          },
        ],
        tail
      );

      expect(document.pdfiumRebuild).toEqual({ count: 0, ids: [], limited: true, reason: 'generation-objects' });
      expect(document.warnings.at(-1)).toContain(LAYOUT_LIMIT);
    });

    it('says it cannot tell when the oldest table starts at 1 with the head of the free list, which the parser renumbers', async () => {
      const { bytes } = await inspect([treeFirst(letterTree, 'stray'), uriUpdate('table')], tail);
      const text = Buffer.from(bytes)
        .toString('latin1')
        .replace(/xref\n0 1\n([^t]+)trailer/, (table, rows: string) => {
          const joined = rows.replace(/^\d 1\n/gm, '');

          return `xref\n1 ${joined.length / 20}\n${joined}trailer`.padEnd(table.length);
        });
      const document = await new PdfInspector().open(new Uint8Array(Buffer.from(text, 'latin1')), 'renumbered.pdf');

      expect(document.pdfiumRebuild).toEqual({ count: 0, ids: [], limited: true, reason: 'generation-objects' });
      expect(document.warnings.at(-1)).toContain(LAYOUT_LIMIT);
    });

    it('still names an older catalogue when a table starts at 1 with the head of the free list', async () => {
      const { bytes, offsets } = await inspect([
        {
          entries: { 2: 'tree', 4: 'uri' },
          format: 'table',
          objects: [
            ['tree', 2, letterTree],
            ['uri', 4, uri],
          ],
        },
        { entries: { 9: 'free' }, format: 'table' },
        { entries: { 1: 'free' }, format: 'table' },
      ]);
      const text = Buffer.from(bytes).toString('latin1').replace('xref\n9 1\n0000000000 00000 f', 'xref\n1 1\n0000000000 65535 f');
      const document = await new PdfInspector().open(new Uint8Array(Buffer.from(text, 'latin1')), 'renumbered.pdf');

      expect(document.pdfiumRebuild).toEqual({ catalogue: '1 0', count: 0, ids: [], reason: 'older-root' });
      expect(document.warnings.filter(isAboutPdfium)[0]).toContain(`reads an older entry, at offset ${offsets.catalogue}.`);
    });

    it('takes a /Count just below 1 as one page, as PDFium keeps it as a 32-bit float', async () => {
      const { document } = await inspect([treeFirst('<< /Type /Pages /Kids [] /Count 0.999999999 >>', 'stray'), uriUpdate('table')], tail);

      expect(document.warnings.join(' ')).not.toContain('rebuilds');
    });

    it('stops and says so when many packed kids lead through one long run of whitespace', async () => {
      const numbers = Array.from({ length: 100 }, (_, index) => {
        return 100 + index;
      });
      const kids = numbers.map((number) => {
        return `${number} 0 R`;
      });
      const { document } = await inspect([
        {
          entries: {
            2: 'tree',
            4: 'stray',
            6: 'packed',
            ...Object.fromEntries(
              numbers.map((number) => {
                return [number, `packed.${number}`];
              })
            ),
          },
          format: 'stream',
          objects: [
            ['tree', 2, `<< /Type /Pages /Kids [${kids.join(' ')}] /Count 0 >>`],
            [
              'packed',
              6,
              numbers.map((number): [number, string] => {
                // Every other body is empty, so each kid reads through the run to the last one's object.
                return [number, number < 199 ? '' : `${' '.repeat(500_000)}<< /Type /Pages /Kids [] /Count 0 >>`];
              }),
            ],
          ],
        },
        uriUpdate('table'),
      ]);

      expect(document.pdfiumRebuild?.limited).toBe(true);
      expect(document.warnings.join(' ')).toContain('32 MiB of the objects they lead to');
    });

    it('takes /Count true as one page, as PDFium does', async () => {
      const { document } = await inspect([treeFirst('<< /Type /Pages /Kids [] /Count true >>', 'stray'), uriUpdate('table')], tail);

      expect(document.pdfiumRebuild).toEqual({ count: 0, ids: [], reason: 'generation-objects', unread: { count: 1, ids: ['4 0'] } });
    });

    it('says it cannot tell when the entry for a packed page tree gives the index of another object', async () => {
      const { document } = await inspect(
        [
          {
            entries: { 2: 'packed.9', 4: 'stray', 6: 'packed' },
            format: 'stream',
            objects: [
              [
                'packed',
                6,
                [
                  [9, 'null'],
                  [2, letterTree],
                ],
              ],
            ],
          },
          uriUpdate('stream'),
        ],
        tail
      );

      expect(document.warnings.filter(isAboutPdfium)).toEqual([NODE_LIMIT]);
    });

    it('names no copy of the page tree when the one the rebuild takes is empty', async () => {
      const { actions, document, offsets } = await inspect([
        {
          entries: { 2: 'kept', 4: 'old' },
          format: 'table',
          objects: [
            ['kept', 2, '', 1],
            ['old', 4, script, 1],
          ],
        },
        {
          entries: { 2: 'tree', 4: 'uri' },
          format: 'table',
          objects: [
            ['tree', 2, letterTree],
            ['uri', 4, uri],
          ],
        },
      ]);

      expect(document.pdfiumRebuild).toEqual({ count: 1, ids: ['4 0'], limited: true, noPage: 'empty', reason: 'generation-pages' });
      expect(document.warnings.join(' ')).not.toMatch(new RegExp(`Object 2 0|offset ${offsets.kept},`));
      expect(document.warnings.at(-1)).toContain(REBUILT_LIMIT);
      expect(actions.notes[0]).toContain('a different object for object number 4');
    });

    it('reports the rebuild when the first entry of the oldest table leads to another object', async () => {
      const { actions, bytes, document, offsets } = await inspect(
        [
          {
            entries: { 1: ['tree', 0], 2: 'tree', 4: 'old' },
            format: 'table',
            objects: [
              ['tree', 2, letterTree],
              ['old', 4, '42', 1],
            ],
          },
          { entries: { 1: 'catalogue', 4: 'uri' }, format: 'table', objects: [['uri', 4, uri]] },
        ],
        `4 5 obj\n${script}\nendobj\n`
      );

      expect(document.pdfiumRebuild).toEqual({ count: 1, ids: ['4 0'], reason: 'first-entry' });
      expect(document.warnings).toEqual([
        `Object 4 0: PDFium reads a different object for this number. The first in-use entry of the oldest xref table doesn't lead to its object, so PDFium rebuilds the cross-references by scanning the file and takes the last copy, at offset ${Buffer.from(bytes).toString('latin1').lastIndexOf('4 5 obj')}, generation 5. The inspector uses the cross-reference entry, offset ${offsets.uri}.`,
      ]);
      expect(actions.notes[0]).toMatch(/^The first in-use entry of the oldest xref table doesn't lead to its object/);
    });

    const FIRST_ENTRY =
      "The first in-use entry of the oldest xref table doesn't lead to its object, so PDFium rebuilds the cross-references by scanning the file";

    // The scan skips stream data, so it doesn't find the copies of object 7 in there. PDFium reads the older one, or none.
    it.each([
      ['keeps the entry it read before', true],
      ['may have no entry', false],
    ])('%s for a number the rebuild does not find, as PDFium reads no newer table', async (_, listed) => {
      const hidden = (text: string) => {
        const data = `7 0 obj\n(${text})\nendobj`;

        return `<< /Length ${data.length} >>\nstream\n${data}\nendstream`;
      };

      const sections: Section[] = [
        {
          entries: { 1: ['tree', 0], 2: 'tree', 4: 'old', ...(listed ? { 7: ['first', 0] as [string, number] } : {}) },
          format: 'table',
          objects: [
            ['tree', 2, letterTree],
            ['old', 4, script, 1],
            ['first', 8, hidden('first')],
          ],
        },
        {
          entries: { 1: 'catalogue', 4: 'uri', 7: ['second', 0] },
          format: 'table',
          objects: [
            ['uri', 4, uri],
            ['second', 9, hidden('second')],
          ],
        },
      ];
      const { bytes, offsets } = await inspect(sections);
      const original = Buffer.from(bytes).toString('latin1');
      const inner = (key: string) => {
        return original.indexOf('7 0 obj', offsets[key]);
      };

      const row = (offset: number) => {
        return `7 1\n${String(offset).padStart(10, '0')}`;
      };

      const text = original.replace(row(offsets.first), row(inner('first'))).replace(row(offsets.second), row(inner('second')));
      const document = await new PdfInspector().open(new Uint8Array(Buffer.from(text, 'latin1')), 'hidden.pdf');
      const used = `The inspector uses the cross-reference entry, offset ${inner('second')}.`;

      expect(document.warnings).toEqual(
        expect.arrayContaining([
          listed
            ? `Object 7 0: PDFium reads a different object for this number. ${FIRST_ENTRY} and, as the scan finds no copy of the object, keeps the entry it read before, at offset ${inner('first')}. ${used}`
            : expect.stringContaining(REBUILT_LIMIT),
        ])
      );
    });

    it('does not blame the first entry when the oldest section could not be parsed', async () => {
      const sections: Section[] = [
        { entries: { 2: 'tree' }, format: 'table', objects: [['tree', 2, letterTree]] },
        { entries: { 1: ['tree', 0], 2: 'tree', 3: 'small', 4: 'old', 5: 'letter' }, format: 'table', objects: [['old', 4, script, 1]] },
        { entries: { 1: 'catalogue', 4: 'uri' }, format: 'table', objects: [['uri', 4, uri]] },
      ];
      const { bytes } = await inspect(sections);
      const text = Buffer.from(bytes).toString('latin1').replace('xref\n0 1', 'xxxx\n0 1');
      const document = await new PdfInspector().open(new Uint8Array(Buffer.from(text, 'latin1')), 'unparsed.pdf');

      expect(document.pdfiumRebuild).toMatchObject({ count: 1, ids: ['4 0'], limited: true, reason: 'generation-objects' });
      expect(document.warnings.join(' ')).not.toContain('rebuilds');
    });

    // The tree is empty, so PDFium rebuilds and takes the packed copy of object 4 and the empty copy of stream 6.
    it('names no copy of an object packed in an object stream whose last copy is empty', async () => {
      const { document } = await inspect(
        [
          {
            entries: { 2: ['tree', 1], 4: 'uri' },
            format: 'table',
            objects: [
              ['tree', 2, ''],
              ['uri', 4, uri],
            ],
          },
          {
            entries: { 2: 'newTree', 6: 'packed' },
            format: 'table',
            objects: [
              ['newTree', 2, letterTree],
              ['packed', 6, [[4, script]]],
            ],
          },
        ],
        `2 5 obj\n${smallTree}\nendobj\n6 5 obj\nendobj\n`
      );

      expect(document.pdfiumRebuild).toEqual({ count: 1, ids: ['2 0'], limited: true, reason: 'generation-pages' });
      expect(document.warnings.at(-1)).toContain(REBUILT_LIMIT);
    });

    it.each([
      ['a sign before its number', '+4 5 obj'],
      ['0xFF in it', '4\u00ff5 obj'],
      ['0xFF before it', '\u00ff4 5 obj'],
      ['a padded number', '00000000004 5 obj'],
    ])('says the check is incomplete when the last copy has a header with %s, which the scan misses', async (_, header) => {
      const { document } = await inspect(
        [
          { entries: { 2: 'stray', 4: 'empty' }, format: 'table', objects: [['empty', 4, '', 1]] },
          {
            entries: { 2: 'tree', 4: 'uri' },
            format: 'table',
            objects: [
              ['tree', 2, letterTree],
              ['uri', 4, uri],
            ],
          },
        ],
        `2 5 obj\n${smallTree}\nendobj\n${header}\n${script}\nendobj\n`
      );

      expect(document.pdfiumRebuild).toEqual({ count: 1, ids: ['2 0'], limited: true, reason: 'generation-pages' });
      expect(document.warnings.join(' ')).not.toContain('reads no object');
      expect(document.warnings.at(-1)).toContain(REBUILT_LIMIT);
    });

    it.each([
      ['UTF-16 text', '(\u00fe\u00ff\u0000a)'],
      ['braces and escaped brackets in a string', '({a} \\( (b) {)'],
    ])('still says PDFium reads no object when the page tree holds %s', async (_, text) => {
      const { document } = await inspect([treeFirst(letterTree.replace('>>', `/Title ${text} >>`), 'stray'), uriUpdate('table')]);

      expect(document.pdfiumRebuild).toEqual({ count: 0, ids: [], reason: 'generation-objects', unread: { count: 1, ids: ['4 0'] } });
    });

    it('still lists the objects PDFium does not read when there are too many entries to check', async () => {
      const numbers = Array.from({ length: 10_001 }, (_, index) => {
        return 100 + index;
      });
      const entries = (target: (number: number) => string) => {
        return Object.fromEntries(
          numbers.map((number) => {
            return [number, target(number)];
          })
        );
      };

      const key = (number: number) => {
        return `new${number}`;
      };

      const { document } = await inspect([
        {
          entries: {
            2: 'tree',
            4: 'uri',
            ...entries(() => {
              return 'stray';
            }),
          },
          format: 'table',
          objects: [
            ['tree', 2, letterTree],
            ['uri', 4, uri],
          ],
        },
        {
          entries: entries(key),
          format: 'table',
          objects: numbers.map((number) => {
            return [key(number), number, 'true'];
          }),
        },
      ]);

      expect(document.pdfiumRebuild).toMatchObject({ limited: true, reason: 'generation-objects', unread: { count: 10_000 } });
    });
  });

  // Each header takes the place of "4 1 obj" and the line break after it, in as many bytes.
  it.each([
    ['0xFF before the object', '4 1 obj\u00ff', true],
    ['0x80 before the object', '4 1 obj\u0080', true],
    ['0x80 and 0xFF in the header', '4\u00801\u00ffobj\n', true],
    ['a sign before the number', '+4 1 obj', true],
    ['no space before the keyword', '4  1obj ', false],
    ['a letter before the keyword', '4 1 xobj', false],
    ['0xA0 before the object', '4 1 obj\u00a0', false],
    ['another object number', '3 1 obj\n', false],
  ])('reads the header as PDFium does when it has %s', async (_, header, read) => {
    const sections = [scriptedFirst('table'), uriUpdate('table')];
    const { bytes, offsets } = await inspect(sections);
    const text = Buffer.from(bytes).toString('latin1').replace('4 1 obj\n', header);
    const document = await new PdfInspector().open(new Uint8Array(Buffer.from(text, 'latin1')), 'header.pdf');
    const used = `offset ${offsets.uri}`;

    expect(document.pdfiumRebuild?.unread?.ids ?? []).toEqual(read ? [] : ['4 0']);
    expect(document.warnings.includes(copyWarning({ read: offsets.scripted, used }))).toBe(read);
  });

  it('reads an object number padded with zeros', async () => {
    const padding = 40;
    const { bytes, offsets } = await inspect([
      {
        entries: { 2: 'tree', 4: 'scripted' },
        format: 'table',
        objects: [
          ['tree', 2, letterTree],
          ['scripted', 4, `${' '.repeat(padding)}${script}`, 1],
        ],
      },
      uriUpdate('table'),
    ]);
    const header = '4 1 obj\n';
    const text = Buffer.from(bytes)
      .toString('latin1')
      .replace(`${header}${' '.repeat(padding)}`, `${'0'.repeat(padding)}${header}`);
    const document = await new PdfInspector().open(new Uint8Array(Buffer.from(text, 'latin1')), 'padded.pdf');

    expect(document.warnings).toEqual([copyWarning({ read: offsets.scripted, used: `offset ${offsets.uri}` })]);
  });

  it('stays quiet when identical copies have no endobj', async () => {
    const { bytes } = await inspect([
      {
        entries: { 2: 'tree', 4: 'old' },
        format: 'table',
        objects: [
          ['tree', 2, letterTree],
          ['old', 4, uri, 1],
        ],
      },
      uriUpdate('table'),
    ]);
    const text = Buffer.from(bytes).toString('latin1').replaceAll(`${uri}\nendobj`, `${uri}\n      `);
    const document = await new PdfInspector().open(new Uint8Array(Buffer.from(text, 'latin1')), 'open.pdf');

    expect(document.pdfiumRebuild).toBeUndefined();
  });

  it('stays quiet when PDFium rebuilds because of the catalogue and then reads the same objects as the inspector', async () => {
    const { document } = await inspect([
      {
        entries: { 1: 'stray', 2: 'tree', 4: ['scripted', 1] },
        format: 'table',
        objects: [
          ['tree', 2, letterTree],
          ['scripted', 4, script],
        ],
      },
      {
        entries: { 1: 'last', 4: 'uri' },
        format: 'table',
        objects: [
          ['last', 1, '<< /Type /Catalog /Pages 2 0 R /OpenAction 4 0 R >>'],
          ['uri', 4, uri],
        ],
      },
    ]);

    expect(document.pdfiumRebuild).toBeUndefined();
    expect(document.warnings).toEqual([]);
  });

  it('says the check is incomplete when a section PDFium may read does not parse', async () => {
    const { bytes } = await inspect([
      scriptedFirst('table'),
      { entries: {}, format: 'hybrid', xrefStm: { 4: 'scripted' } },
      uriUpdate('table'),
    ]);
    const broken = Buffer.from(Buffer.from(bytes).toString('latin1').replace('/W [1 4 2]', ')W [1 4 2]'), 'latin1');
    const document = await new PdfInspector().open(new Uint8Array(broken), 'kept.pdf');

    expect(document.pdfiumRebuild).toEqual({ count: 1, ids: ['4 0'], limited: true, reason: 'generation-objects' });
    expect(document.warnings.join(' ')).toContain('may change the entries PDFium keeps');
  });

  it('names the rebuild, and not the entry it replaces, when PDFium also fails to load an /XRefStm stream', async () => {
    const { bytes, offsets } = await inspect([
      scriptedFirst('table'),
      { entries: {}, format: 'hybrid', xrefStm: { 4: 'scripted' } },
      uriUpdate('table'),
      { entries: {}, format: 'table', objects: [['last', 4, script, 1]] },
    ]);
    const broken = Buffer.from(Buffer.from(bytes).toString('latin1').replace('/W [1 4 2]', '/W [1 4  ]'), 'latin1');
    const document = await new PdfInspector().open(new Uint8Array(broken), 'kept.pdf');

    expect(document.pdfiumRebuild).toEqual({ count: 1, ids: ['4 0'], reason: 'xrefstm-rebuild' });
    expect(document.warnings.join(' ')).toContain(`takes the last copy, at offset ${offsets.last}, generation 1.`);
    expect(document.warnings.join(' ')).not.toContain('an in-use entry it reads first');
  });

  it('reads the low 16 bits of a generation in an xref table, as PDFium does', async () => {
    const older = (generation: number): Section => {
      return { ...scriptedFirst('table'), entries: { 2: 'tree', 4: ['scripted', generation] } };
    };

    expect((await inspect([older(65_536), uriUpdate('table')])).document.pdfiumRebuild).toBeUndefined();
    expect((await inspect([older(65_537), uriUpdate('table')])).document.pdfiumRebuild).toMatchObject({ ids: ['4 0'] });
  });

  it.each<[string, Section[]]>([
    [
      'both entries have generation 0',
      [
        {
          entries: { 2: 'tree', 4: 'first' },
          format: 'table',
          objects: [
            ['tree', 2, letterTree],
            ['first', 4, script],
          ],
        },
        uriUpdate('table'),
      ],
    ],
    [
      'the newer entry has the higher generation',
      [
        {
          entries: { 2: 'tree', 4: 'first' },
          format: 'table',
          objects: [
            ['tree', 2, letterTree],
            ['first', 4, script],
          ],
        },
        { entries: { 4: 'uri' }, format: 'table', objects: [['uri', 4, uri, 1]] },
      ],
    ],
    [
      'both entries point to the same copy',
      [
        {
          entries: { 2: 'tree', 4: 'uri' },
          format: 'table',
          objects: [
            ['tree', 2, letterTree],
            ['uri', 4, uri, 1],
          ],
        },
        { entries: { 4: ['uri', 0] }, format: 'table' },
      ],
    ],
    [
      'the copies differ only in the generation their headers give',
      [
        {
          entries: { 2: 'tree', 4: 'first' },
          format: 'table',
          objects: [
            ['tree', 2, letterTree],
            ['first', 4, uri, 1],
          ],
        },
        uriUpdate('table'),
      ],
    ],
    [
      'the newer entry is for a packed copy with the same content',
      [
        {
          entries: { 2: 'tree', 4: 'first' },
          format: 'table',
          objects: [
            ['tree', 2, letterTree],
            ['first', 4, uri, 1],
          ],
        },
        { entries: { 4: 'packed.4', 10: 'packed' }, format: 'stream', objects: [['packed', 10, [[4, uri]]]] },
      ],
    ],
    [
      'the newer catalogue entry is for a packed copy with the same content',
      [
        {
          entries: { 1: 'older', 2: 'tree' },
          format: 'table',
          objects: [
            ['older', 1, '<< /Type /Catalog /Pages 2 0 R >>', 1],
            ['tree', 2, letterTree],
          ],
        },
        {
          entries: { 1: 'packed.1', 10: 'packed' },
          format: 'stream',
          objects: [['packed', 10, [[1, '<< /Type /Catalog /Pages 2 0 R >>']]]],
        },
      ],
    ],
    [
      'neither entry leads to the object',
      [
        {
          entries: { 2: 'tree', 4: 'uri', 7: 'stray' },
          format: 'table',
          objects: [
            ['tree', 2, letterTree],
            ['uri', 4, uri],
          ],
        },
        { entries: { 7: 'broken' }, format: 'table', objects: [['broken', 7, '<< /A [ >>']] },
      ],
    ],
    [
      'neither body holds an object',
      [
        {
          entries: { 2: 'tree', 4: 'uri', 7: 'empty' },
          format: 'table',
          objects: [
            ['tree', 2, letterTree],
            ['uri', 4, uri],
            ['empty', 7, '', 1],
          ],
        },
        { entries: { 7: 'keyword' }, format: 'table', objects: [['keyword', 7, 'foo']] },
      ],
    ],
  ])('stays quiet when %s', async (_, sections) => {
    const { document } = await inspect(sections);

    expect(document.pdfiumRebuild).toBeUndefined();
    // The shared copy's header disagrees with one entry's generation, which the parser notes on its own.
    expect(document.warnings.filter(isAboutPdfium)).toEqual([]);
  });
});

// PDFium reports "failed to open base document" for each file these tests say it can't open, and opens the others.
// PDFium reports no open action where a warning says it reads no object, and the JavaScript one where it names the scripted copy.
describe('an older entry that PDFium keeps for an object other than the catalogue when no in-use generation is higher', () => {
  /** The page tree and an entry for the action, whose scripted copy has a generation. */
  const oldest = (action: Section['entries'][number], format: Section['format'] = 'table', generation = 0): Section => {
    return {
      entries: { 2: 'tree', 4: action },
      format,
      objects: [
        ['tree', 2, letterTree],
        ['scripted', 4, script, generation],
      ],
    };
  };

  const NOT_RUN_NOTE =
    'PDFium keeps other entries than the ones the inspector uses and reads no object for object number 4. Actions are read from the cross-reference entries, so PDFium may not run every action listed. Issues gives the entries PDFium uses.';

  it.each<[string, Section['format'], Section['format']]>([
    ['tables', 'table', 'table'],
    ['streams', 'stream', 'stream'],
    ['a table and a newer stream', 'table', 'stream'],
  ])('warns that PDFium reads no object when it keeps a free entry, in %s', async (_, first, second) => {
    const { actions, document, offsets } = await inspect([oldest('freed', first), uriUpdate(second)]);

    expect(document.pdfiumRebuild).toEqual({ count: 0, ids: [], reason: 'generation-objects', unread: { count: 1, ids: ['4 0'] } });
    expect(document.warnings).toEqual([
      `Object 4 0: PDFium reads no object for this number. It keeps an entry it reads first, which marks the object free with generation 1, and doesn't let the in-use entry, generation 0, replace it. The inspector uses the cross-reference entry, offset ${offsets.uri}.`,
    ]);
    expect(issue(document)).toMatchObject({ severity: 'warning' });
    expect(actions.notes[0]).toBe(NOT_RUN_NOTE);
  });

  it('gives the copy PDFium reads after it rebuilds when it keeps a free entry for the page tree', async () => {
    const tail = `2 0 obj\n${smallTree}\nendobj\n`;
    const { bytes, document } = await inspect(
      [
        { entries: { 2: 'freed', 4: 'uri' }, format: 'table', objects: [['uri', 4, uri]] },
        { entries: { 2: 'tree' }, format: 'table', objects: [['tree', 2, letterTree]] },
      ],
      tail
    );

    expect(document.pdfiumRebuild).toEqual({ count: 1, ids: ['2 0'], reason: 'no-pages' });
    expect(document.warnings.filter(isAboutPdfium)).toEqual([
      expect.stringContaining(`takes the last copy, at offset ${Buffer.from(bytes).toString('latin1').lastIndexOf(tail)}.`),
    ]);
  });

  it('gives the offset PDFium reads when a newer table frees the object with generation 0', async () => {
    const { actions, document, offsets } = await inspect([oldest('scripted', 'stream'), { entries: { 4: 'free' }, format: 'table' }]);

    expect(document.pdfiumRebuild).toEqual({ count: 1, ids: ['4 0'], reason: 'generation-objects' });
    expect(document.warnings.filter(isAboutPdfium)).toEqual([unlistedWarning('4 0', `offset ${offsets.scripted}`)]);
    expect(issue(document)).toMatchObject({ severity: 'warning' });
    expect(actions.notes[0]).toBe(OBJECTS_NOTE);
  });

  it('gives the object stream when the older copy is packed in one', async () => {
    const { document } = await inspect([
      {
        entries: { 2: 'tree', 4: 'packed.4', 6: 'packed' },
        format: 'stream',
        objects: [
          ['tree', 2, letterTree],
          ['packed', 6, [[4, script]]],
        ],
      },
      { entries: { 4: 'free' }, format: 'table' },
    ]);

    expect(document.warnings.filter(isAboutPdfium)).toEqual([unlistedWarning('4 0', 'index 0 of object stream 6')]);
  });

  it.each<[string, string, string[]]>([
    ['0, as PDFium still reads it', 'free', ['6 0']],
    ['1, as neither reader has the objects in it', 'freed', []],
  ])('follows an object stream that a newer table frees with generation %s', async (_, row, ids) => {
    const { document, offsets } = await inspect([
      {
        entries: { 2: 'tree', 4: 'packed.4', 6: 'packed' },
        format: 'stream',
        objects: [
          ['tree', 2, letterTree],
          ['packed', 6, [[4, script]]],
        ],
      },
      { entries: { 6: row }, format: 'table' },
    ]);

    expect(document.pdfiumRebuild?.ids ?? []).toEqual(ids);
    expect(document.warnings.filter(isAboutPdfium)).toEqual(
      ids.map((id) => {
        return unlistedWarning(id, `offset ${offsets.packed}`);
      })
    );
  });

  it('says the check is incomplete when the older copies are in an object stream that is too long to read', async () => {
    const numbers = [7, 8, 9, 10, 11, 12];
    const entries = (target: (number: number) => string) => {
      return Object.fromEntries(
        numbers.map((number) => {
          return [number, target(number)];
        })
      );
    };

    const { document } = await inspect([
      {
        entries: {
          2: 'tree',
          4: 'list',
          6: 'packed',
          ...entries((number) => {
            return `packed.${number}`;
          }),
        },
        format: 'stream',
        objects: [
          ['tree', 2, letterTree],
          [
            'list',
            4,
            `[${numbers
              .map((number) => {
                return `${number} 0 R`;
              })
              .join(' ')}]`,
          ],
          [
            'packed',
            6,
            numbers.map((number): [number, string] => {
              return [number, uri.padEnd(2 * 1024 * 1024)];
            }),
            0,
            true,
          ],
        ],
      },
      {
        entries: entries(() => {
          return 'free';
        }),
        format: 'table',
      },
    ]);

    expect(document.pdfiumRebuild).toEqual({ count: 0, ids: [], limited: true, reason: 'generation-objects' });
    expect(document.warnings.filter(isAboutPdfium)).toEqual([
      expect.stringContaining('could not read an object stream that PDFium may read'),
    ]);
  });

  it('counts all the data of each object stream it decodes for an older copy', async () => {
    const packed = [7, 8, 9, 10, 11, 12, 13, 14].map((number) => {
      return { key: `packed${number}`, number, stream: number + 15 };
    });
    const { document } = await inspect([
      {
        entries: {
          2: 'tree',
          4: 'list',
          ...Object.fromEntries(
            packed.flatMap(({ key, number, stream }) => {
              return [
                [number, `${key}.${number}`],
                [stream, key],
              ];
            })
          ),
        },
        format: 'stream',
        objects: [
          ['tree', 2, letterTree],
          ['list', 4, '[7 0 R 8 0 R 9 0 R 10 0 R 11 0 R 12 0 R 13 0 R 14 0 R]'],
          ...packed.map(({ key, number, stream }): [string, number, [number, string][], number, boolean] => {
            return [key, stream, [[number, uri.padEnd(7 * 1024 * 1024)]], 0, true];
          }),
        ],
      },
      { entries: { 7: 'free', 8: 'free', 9: 'free', 10: 'free', 11: 'free', 12: 'free', 13: 'free', 14: 'free' }, format: 'table' },
    ]);

    expect(document.pdfiumRebuild).toMatchObject({ count: 5, limited: true });
    expect(document.warnings.join(' ')).toContain('32 MiB of the objects they lead to');
  });

  it.each<[string, Section['format'], number, number]>([
    ['an xref table gives 65536, which PDFium takes as 0', 'table', 65_536, 1],
    ['a cross-reference stream gives 65536, whose entry PDFium skips', 'stream', 65_536, 0],
    ['a cross-reference stream gives 70000, whose entry PDFium skips', 'stream', 70_000, 1],
  ])('gives the offset PDFium reads when %s', async (_, format, generation, kept) => {
    const { actions, document, offsets } = await inspect([
      oldest('scripted', 'table', kept),
      { entries: { 4: ['uri', generation] }, format, objects: [['uri', 4, uri]], wide: true },
    ]);

    expect(document.pdfiumRebuild).toEqual({ count: 1, ids: [`4 ${generation}`], reason: 'generation-objects' });
    expect(document.warnings.filter(isAboutPdfium)).toEqual([
      `Object 4 ${generation}: PDFium reads a different object for this number. It keeps an in-use entry it reads first, with generation ${kept}, and doesn't let the in-use entry, generation ${generation}, which is above 65535, replace it, so it reads the copy the first entry gives, at offset ${offsets.scripted}${kept ? `, generation ${kept}` : ''}. The inspector uses the cross-reference entry, offset ${offsets.uri}, generation ${generation}.`,
    ]);
    expect(actions.notes[0]).toBe(OBJECTS_NOTE);
  });

  it('names the older catalogue when the newer entry has a generation above 65535', async () => {
    const { actions, document, offsets } = await inspect([
      oldest('uri', 'table'),
      {
        entries: { 1: ['newer', 70_000], 4: 'uri' },
        format: 'stream',
        objects: [
          ['newer', 1, '<< /Type /Catalog /Pages 2 0 R >>'],
          ['uri', 4, uri],
        ],
        wide: true,
      },
    ]);

    expect(document.pdfiumRebuild).toEqual({ catalogue: '1 70000', count: 0, ids: [], reason: 'generation-root' });
    expect(document.warnings.filter(isAboutPdfium)).toEqual([
      expect.stringContaining(
        `which is above 65535, replace it, so it reads the copy the first entry gives, at offset ${offsets.catalogue}. The inspector`
      ),
    ]);
    expect(actions.notes[0]).toMatch(/^PDFium keeps another in-use catalogue entry than the one the inspector uses and reads /);
  });

  it.each<[string, Section[]]>([
    [
      'a newer stream frees the object with generation 0, which PDFium applies',
      [oldest('scripted'), { entries: { 4: 'free' }, format: 'stream' }],
    ],
    ['a newer table frees the object with generation 1', [oldest('scripted'), { entries: { 4: 'freed' }, format: 'table' }]],
    [
      'the newer table gives 65536 and the older entry has generation 0',
      [oldest('scripted'), { entries: { 4: ['uri', 65_536] }, format: 'table', objects: [['uri', 4, uri]] }],
    ],
    [
      'the object is freed with generation 1 and reused with it',
      [
        oldest('scripted'),
        { entries: { 4: 'freed' }, format: 'table' },
        { entries: { 4: 'uri' }, format: 'table', objects: [['uri', 4, uri, 1]] },
      ],
    ],
    ['the free entry has generation 0, so the object is reused', [oldest('free'), uriUpdate('table')]],
    // Word writes these free entries in its first section, and the object streams that give the objects in the next one.
    ['the free entry has generation 65535', [oldest(['freed', 65_535]), uriUpdate('stream')]],
    [
      'no object refers to the freed one',
      [
        {
          ...oldest('uri'),
          entries: { 2: 'tree', 4: 'scripted', 9: 'other' },
          objects: [...(oldest('uri').objects ?? []), ['other', 9, uri]],
        },
        { entries: { 9: 'free' }, format: 'table' },
      ],
    ],
    [
      'the entry for a number without an object has offset 0',
      [
        { ...oldest('scripted'), entries: { 2: 'tree', 4: 'scripted', 9: 'freed' } },
        { entries: { 9: 'zero' }, format: 'table' },
      ],
    ],
  ])('stays quiet when %s', async (_, sections) => {
    const { actions, document } = await inspect(sections);

    expect(document.warnings.filter(isAboutPdfium)).toEqual([]);
    expect(document.pdfiumRebuild).toBeUndefined();
    expect(actions.notes.filter(isAboutPdfium)).toEqual([]);
  });
});

describe('a catalogue copy PDFium keeps that is not a dictionary', () => {
  const base: Section['objects'] = [
    ['tree', 2, letterTree],
    ['uri', 4, uri],
  ];
  const trailer = (root: string) => {
    return `trailer\n<< /Root ${root} >>\n`;
  };

  const otherCatalogue = (body: string) => {
    return `9 0 obj\n${body}\nendobj\n${trailer('9 0 R')}`;
  };

  const USABLE = '<< /Type /Catalog /Pages 2 0 R >>';

  const olderTable = (body: string): Section[] => {
    return [
      { entries: { 1: 'kept', 2: 'tree', 4: 'uri' }, format: 'table', objects: [['kept', 1, body, 1], ...base] },
      { entries: { 1: 'catalogue' }, format: 'table' },
    ];
  };

  const parsedStream = (body: string): Section[] => {
    return [
      { entries: { 2: 'tree', 4: 'uri' }, format: 'table', objects: base },
      { entries: { 1: 'catalogue' }, format: 'hybrid', objects: [['kept', 1, body, 1]], xrefStm: { 1: 'kept' } },
    ];
  };

  const unparsedStream = (body: string): Section[] => {
    return [
      { entries: { 2: 'tree', 4: 'uri' }, format: 'table', objects: base },
      { entries: {}, format: 'hybrid', objects: [['kept', 1, body]], unsized: true, xrefStm: { 1: 'kept' } },
    ];
  };

  const ignoredFree = (body: string): Section[] => {
    return [
      { entries: { 1: 'kept', 2: 'tree', 4: 'uri' }, format: 'table', objects: [['kept', 1, body], ...base] },
      { entries: { 1: 'free' }, format: 'table' },
    ];
  };

  const onlyFreed = (body: string): Section[] => {
    return [
      { entries: { 1: 'free', 2: 'tree', 4: 'uri' }, format: 'table', objects: base },
      { entries: {}, format: 'hybrid', objects: [['kept', 1, body]], unsized: true, xrefStm: { 1: 'kept' } },
    ];
  };

  const NOT_A_DICTIONARY = "That copy isn't a dictionary, so PDFium can't use it as the catalogue.";
  const HIGHER =
    "It keeps an in-use entry it reads first, with generation 1, and doesn't let the in-use entry, generation 0, replace it, so it reads the copy the first entry gives";
  const UNPARSED = "An /XRefStm stream the inspector couldn't parse gives the catalogue another entry, which PDFium keeps";
  const NONE = 'The cross-references give the catalogue no in-use entry, so the inspector reads none.';

  const ROUTES: [string, (body: string) => Section[], string, (offsets: Record<string, number>) => string][] = [
    [
      'an older table gives it a higher generation',
      olderTable,
      'generation-root',
      ({ catalogue, kept }) => {
        return `${HIGHER}, at offset ${kept}, generation 1. ${NOT_A_DICTIONARY} The inspector uses the cross-reference entry, offset ${catalogue}.`;
      },
    ],
    [
      'an /XRefStm stream gives it a higher generation',
      parsedStream,
      'generation-root',
      ({ catalogue, kept }) => {
        return `${HIGHER}, at offset ${kept}, generation 1. ${NOT_A_DICTIONARY} The inspector uses the cross-reference entry, offset ${catalogue}.`;
      },
    ],
    [
      'an /XRefStm stream the inspector cannot parse gives it',
      unparsedStream,
      'unparsed-root',
      ({ catalogue, kept }) => {
        return `${UNPARSED}, at offset ${kept}. ${NOT_A_DICTIONARY} The inspector uses the cross-reference entry, offset ${catalogue}.`;
      },
    ],
    [
      'PDFium ignores the entry that marks it free',
      ignoredFree,
      'older-root',
      ({ kept }) => {
        return `${NONE} PDFium doesn't apply the entry that marks it free and reads an older entry, at offset ${kept}. ${NOT_A_DICTIONARY}`;
      },
    ],
    [
      'only an /XRefStm stream the inspector cannot parse gives it in use',
      onlyFreed,
      'unparsed-root',
      ({ kept }) => {
        return `${NONE} PDFium reads the entry an /XRefStm stream the inspector couldn't parse gives it, at offset ${kept}. ${NOT_A_DICTIONARY}`;
      },
    ],
  ];

  describe.each(ROUTES)('when %s', (_, sections, reason, cause) => {
    it.each(['42', 'null', 'true', '[ ]', '(text)', '/Name', '<41>'])(
      'says PDFium cannot open the file when the copy is %s',
      async (body) => {
        const { actions, document, offsets } = await inspect(sections(body));

        expect(document.pdfiumRebuild).toEqual({ catalogue: '1 0', count: 0, ids: [], reason, unusableCatalogue: 'certain' });
        expect(document.warnings.at(-1)).toBe(`Object 1 0: PDFium can't open the file. ${cause(offsets)}`);
        expect(document.warnings.join(' ')).not.toContain('a different catalogue');
        expect(
          documentIssues(document).find((item) => {
            return item.title === 'Chrome reads an unusable copy of the main record';
          })
        ).toMatchObject({ severity: 'warning' });
        expect(actions.notes.join(' ')).toContain(
          "That entry leads to a copy that isn't a dictionary, so PDFium can't open the file. Actions are read from the cross-reference entries."
        );
        expect(actions.notes.join(' ')).not.toContain('as the catalogue');
      }
    );

    // PDFium can't open these files either, but it recovers from unusual syntax in its own way.
    it.each(['42 junk', '(text'])('is not certain that PDFium cannot open the file when the copy is %s', async (body) => {
      const { document } = await inspect(sections(body));

      expect(document.pdfiumRebuild).toMatchObject({ limited: true, reason, unusableCatalogue: 'possible' });
      expect(document.warnings.join(' ')).toContain('the file has unusual syntax that PDFium may read differently');
    });

    it.each([
      ['names the same object', trailer('1 0 R')],
      ['has no /Root', trailer('null')],
    ])('says so when the last trailer %s', async (_case, tail) => {
      const { document } = await inspect(sections('42'), `1 5 obj\n${USABLE}\nendobj\n${tail}`);

      expect(document.pdfiumRebuild).toMatchObject({ unusableCatalogue: 'certain' });
    });

    it('names the catalogue the last trailer gives, and what PDFium then reads', async () => {
      const tail = `4 5 obj\n${script}\nendobj\n${otherCatalogue(USABLE)}`;
      const { actions, document } = await inspect(sections('42'), tail);

      expect(document.pdfiumRebuild).toEqual({ count: 2, ids: ['1 0', '4 0'], reason: 'unusable-root', root: '9 0' });
      expect(document.warnings.join(' ')).toContain(
        "The catalogue copy PDFium keeps isn't a dictionary, so it rebuilds the cross-references by scanning the file and takes the last copy"
      );
      expect(document.warnings.at(-1)).toContain('PDFium reads object 9 0 as the catalogue');
      expect(actions.notes.join(' ')).toContain('object 9 as the catalogue');
    });

    it.each([
      ['the inspector finds no object for the number the last trailer names', '42', trailer('88 0 R')],
      ['PDFium may find a later copy of the object the last trailer names', '42', `9 0 obj\n42\nendobj\n+${otherCatalogue(USABLE)}`],
      ['an array that never closes hides the last trailer', '42', otherCatalogue(USABLE).replace('trailer', '[ trailer')],
      ['a byte PDFium takes as whitespace hides the last trailer', '42', otherCatalogue(USABLE).replace('trailer', '\x80trailer')],
      ['an earlier trailer names another object', '42', otherCatalogue(USABLE) + trailer('1 0 R')],
    ])('says the check is incomplete when %s', async (_case, body, tail) => {
      const { actions, document } = await inspect(sections(body), tail);

      expect(document.pdfiumRebuild).toMatchObject({ limited: true, reason, unusableCatalogue: 'possible' });
      expect(document.warnings.at(-2)).toMatch(/^Object 1 0: PDFium may not open the file\./);
      expect(document.warnings.at(-1)).toContain('is incomplete');
      expect(actions.notes.join(' ')).toContain('PDFium may not open the file. The check is incomplete');
    });

    it('says the check is incomplete when the copy has syntax that may hide the last trailer, as PDFium opens the file', async () => {
      const { document } = await inspect(sections('42 stream abc'), otherCatalogue(USABLE));

      expect(document.pdfiumRebuild).toMatchObject({ limited: true });
      expect(document.warnings.join(' ')).not.toContain("PDFium can't open the file");
    });

    it('says the check is incomplete when the copy is a reference to a dictionary, which PDFium follows', async () => {
      const { document } = await inspect(sections('9 0 R'), `9 0 obj\n${USABLE}\nendobj\n`);

      expect(document.pdfiumRebuild).toEqual({ catalogue: '1 0', count: 0, ids: [], limited: true, reason });
      expect(document.warnings.at(-1)).toContain('is incomplete');
    });

    it('still names a copy that is a dictionary with a broken /Pages, as PDFium opens the file', async () => {
      const { document } = await inspect(sections('<< /Type /Catalog /Pages 77 0 R >>'));

      expect(document.pdfiumRebuild).toMatchObject({ catalogue: '1 0' });
      expect(document.pdfiumRebuild).not.toHaveProperty('unusableCatalogue');
      expect(document.warnings.join(' ')).not.toContain('open the file');
    });
  });

  it('says so for a copy packed in an object stream', async () => {
    const packed = (body: string): Section[] => {
      return [
        {
          entries: { 1: 'packed.1', 2: 'tree', 4: 'uri', 6: 'packed' },
          format: 'stream',
          objects: [...base, ['packed', 6, [[1, body]]]],
        },
        { entries: { 1: 'free' }, format: 'table' },
      ];
    };

    const number = await inspect(packed('42'));
    const dictionary = await inspect(packed(USABLE));

    expect(number.document.warnings.at(-1)).toMatch(
      /^Object 1 0: PDFium can't open the file\. .*, at index 0 of object stream 6\. That copy/
    );
    expect(dictionary.document.pdfiumRebuild).toEqual({ catalogue: '1 0', count: 0, ids: [], reason: 'older-root' });
  });

  it('says so for a copy in an object stream that only an /XRefStm stream the inspector cannot parse lists', async () => {
    const packed = (body: string): Section[] => {
      return [
        { entries: { 2: 'tree', 4: 'uri' }, format: 'table', objects: base },
        { entries: {}, format: 'hybrid', objects: [['packed', 6, [[1, body]]]], unsized: true, xrefStm: { 1: 'packed.1', 6: 'packed' } },
      ];
    };

    const number = await inspect(packed('42'));
    const dictionary = await inspect(packed('<< /Type /Catalog /Pages 2 0 R /Lang (en) >>'));

    expect(number.document.pdfiumRebuild).toMatchObject({ reason: 'unparsed-root', unusableCatalogue: 'certain' });
    expect(dictionary.document.pdfiumRebuild).toEqual({ catalogue: '1 0', count: 0, ids: [], reason: 'unparsed-root' });
  });

  it("doesn't count that object stream towards the document's decoded-data limit", async () => {
    const padded = (text: string) => {
      return deflateSync(text.padEnd(31 * 1024 * 1024)).toString('latin1');
    };

    const body = (data: string, keys: string) => {
      return `<< ${keys} /Filter /FlateDecode /Length ${data.length} >>\nstream\n${data}\nendstream`;
    };

    const large = body(padded(''), '');
    const numbers = [10, 11, 12, 13];
    const { bytes } = keptObjectPdf({
      sections: [
        {
          entries: {
            2: 'tree',
            4: 'uri',
            ...Object.fromEntries(
              numbers.map((number) => {
                return [number, `large ${number}`];
              })
            ),
          },
          format: 'table',
          objects: [
            ...base,
            ...numbers.map((number) => {
              return [`large ${number}`, number, large];
            }),
          ],
        },
        {
          entries: {},
          format: 'hybrid',
          objects: [['packed', 6, body(padded(`1 0 ${USABLE}`), '/Type /ObjStm /N 1 /First 4')]],
          unsized: true,
          xrefStm: { 1: 'packed', 6: 'packed' },
        },
      ],
    }) as { bytes: Uint8Array };
    const inspector = new PdfInspector();
    const rows = Buffer.from(bytes).indexOf('stream\n', Buffer.from(bytes).indexOf('/Type /XRef')) + 'stream\n'.length;

    // The first row is object 1's. This one puts it at index 0 of object stream 6.
    bytes.set([2, 0, 0, 0, 6, 0, 0], rows);

    const document = await inspector.open(bytes, 'large.pdf');

    expect(document.warnings.join(' ')).toContain('at index 0 of object stream 6');

    for (const number of numbers) {
      expect(inspector.readStream(`${number} 0`, 'decoded').error).toBeUndefined();
    }
  });

  it('says the check is incomplete when the first entry of the oldest table is packed', async () => {
    const { document } = await inspect([
      { entries: { 1: 'free', 3: 'free', 5: 'free' }, format: 'table' },
      { entries: { 1: 'packed.1', 6: 'packed' }, format: 'stream', objects: [['packed', 6, [[1, '42']]]] },
      { entries: { 1: 'free' }, format: 'table' },
    ]);

    expect(document.pdfiumRebuild).toMatchObject({ limited: true, reason: 'older-root', unusableCatalogue: 'possible' });
  });

  describe('with another object PDFium keeps an older entry for', () => {
    const sections: Section[] = [
      {
        entries: { 1: 'kept', 2: 'tree', 4: 'scripted' },
        format: 'table',
        objects: [
          ['kept', 1, '42', 1],
          ['tree', 2, letterTree],
          ['scripted', 4, script, 1],
        ],
      },
      { entries: { 1: 'catalogue', 4: 'uri' }, format: 'table', objects: [['uri', 4, uri]] },
    ];

    it("leaves that object out when PDFium can't open the file", async () => {
      const { document } = await inspect(sections);

      expect(document.warnings).toHaveLength(1);
      expect(document.warnings[0]).toContain("PDFium can't open the file");
    });

    it.each([
      ['the file has bytes before its header', '', ' %PDF-1.'],
      ['an earlier trailer names another object', otherCatalogue(USABLE) + trailer('1 0 R'), '%PDF-1.7'],
    ])('names that object when %s, as PDFium may open the file', async (_case, tail, header) => {
      const { bytes } = keptObjectPdf({ sections }) as { bytes: Uint8Array };
      const text = Buffer.from(bytes).toString('latin1').replace('%PDF-1.7', header);
      const document = await new PdfInspector().open(new Uint8Array(Buffer.from(text + tail, 'latin1')), 'kept.pdf');

      expect(document.pdfiumRebuild).toMatchObject({ count: 1, ids: ['4 0'], limited: true, unusableCatalogue: 'possible' });
      expect(document.warnings.join(' ')).toContain('Object 4 0: PDFium reads a different object for this number.');
      expect(documentActions(document, new Map()).notes.join(' ')).toContain(
        'PDFium may also read a different object for object number 4 and run actions'
      );
    });

    // PDFium opens the second file, as it reads the dictionary after `+`.
    it.each([
      ['names a missing object', trailer('88 0 R'), REBUILT_LIMIT],
      [
        'names an object PDFium may find a later copy of',
        `9 0 obj\n42\nendobj\n+${otherCatalogue(USABLE)}`,
        'could not read the catalogue',
      ],
    ])('names the copy of that object a rebuild gives when the last trailer %s', async (_case, tail, limit) => {
      const last = `4 5 obj\n${script}\nendobj\n`;
      const { bytes, document } = await inspect(sections, last + tail);
      const offset = Buffer.from(bytes).indexOf(last);

      expect(document.pdfiumRebuild).toEqual({
        catalogue: '1 0',
        count: 1,
        ids: ['4 0'],
        limited: true,
        reason: 'generation-root',
        unusableCatalogue: 'possible',
      });
      expect(document.warnings[1]).toContain(
        "Object 4 0: PDFium reads a different object for this number. The catalogue copy PDFium keeps isn't a dictionary, so it rebuilds the cross-references by scanning the file and takes the last copy"
      );
      expect(document.warnings[1]).toContain(`at offset ${offset}, generation 5.`);
      expect(document.warnings[2]).toContain(limit);
    });
  });

  describe.each([
    ['an unencrypted file', false],
    ['an encrypted file', true],
  ])('when PDFium also finds no page without the /XRefStm entries it skips, in %s', (_, encrypt) => {
    const PAGES_REBUILD = "Without the /XRefStm entries it skips, PDFium can't find any page";
    const LETTER = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>';
    const newest = (generation: number): [string, number, string] => {
      return ['catalogue', 1, `<< /Type /Catalog /Pages 2 ${generation} R >>`];
    };

    // PDFium can't open the encrypted files either, but the inspector is never certain of that for one.
    const unusable = encrypt ? { limited: true, unusableCatalogue: 'possible' } : { unusableCatalogue: 'certain' };

    // PDFium skips the oldest section's /XRefStm stream, the only one to list page 5. The string in object 2 decrypts only with
    // the object's own generation.
    const oldest = (body: string) => {
      return {
        objects: [
          ['kept', 1, body, 1],
          ['tree', 2, '<< /Type /Pages /Kids [5 0 R] /Note (tree) >>', 1],
          ['page', 5, LETTER],
        ],
        stream: { id: 11, keys: '/Size 60 /W [1 4 2]', rows: { 5: 'page' } },
        table: { 1: 'kept', 2: 'tree' },
      };
    };

    const open = async (sections: object[], tail = '') => {
      const { bytes, offsets } = xrefSectionsPdf({ encrypt, sections, tail }) as { bytes: Uint8Array; offsets: Record<string, number> };

      return { document: await new PdfInspector().open(bytes, 'no-page.pdf'), offsets };
    };

    it.each([
      ['its own generation', 1],
      ['another generation', 0],
    ])('says PDFium cannot open the file when the catalogue names the page tree with %s', async (_case, generation) => {
      const { document, offsets } = await open([oldest('42'), { objects: [newest(generation)], table: { 1: 'catalogue' } }]);

      expect(document.pdfiumRebuild).toEqual({
        catalogue: '1 0',
        count: 0,
        ids: [],
        reason: 'generation-root',
        ...unusable,
      });
      expect(document.warnings.join(' ')).toContain(
        `Object 1 0: PDFium ${encrypt ? 'may not' : "can't"} open the file. ${HIGHER}, at offset ${offsets.kept}, generation 1. ${NOT_A_DICTIONARY}`
      );
      expect(document.warnings.join(' ')).not.toContain(PAGES_REBUILD);
    });

    it('names the catalogue the last trailer gives, which PDFium then reads', async () => {
      // PDFium's scan reads object 9 as it is written, so an encrypted file gives the same result.
      const { document } = await open(
        [oldest('42'), { objects: [newest(1)], table: { 1: 'catalogue' } }],
        otherCatalogue('<< /Type /Catalog /Pages 2 1 R >>')
      );

      expect(document.pdfiumRebuild).toMatchObject({ reason: 'unusable-root', root: '9 0' });
    });

    // PDFium rebuilds these files whichever copy of the catalogue it keeps, and opens the one whose last trailer names object 9.
    describe('when the /Prev chain loops, so the inspector cannot tell which entries PDFium keeps', () => {
      const looped = async (tail = '') => {
        const sections = (prev: string) => {
          const { objects, table, ...rest } = oldest('42');

          return [
            { ...rest, objects: [...objects, ['uri', 4, uri]], prev, table: { ...table, 4: 'uri' } },
            { objects: [newest(1)], table: { 1: 'catalogue' } },
          ];
        };

        const last = `4 5 obj\n${script}\nendobj\n${tail}`;
        const { bytes } = xrefSectionsPdf({ encrypt, sections: sections('1111') }) as { bytes: Uint8Array };
        const [, start] = /startxref\n(\d+)\n%%EOF\n$/.exec(Buffer.from(bytes).toString('latin1')) ?? [];

        return open(sections(start.padStart(4, '0')), last);
      };

      it('says PDFium may not open the file, and still lists what the rebuild reads', async () => {
        const { document } = await looped();

        expect(document.pdfiumRebuild).toMatchObject({
          count: 1,
          ids: ['4 0'],
          limited: true,
          reason: 'generation-root',
          unusableCatalogue: 'possible',
        });
      });

      it('still names the catalogue the last trailer gives', async () => {
        const { document } = await looped(otherCatalogue('<< /Type /Catalog /Pages 2 1 R >>'));

        expect(document.pdfiumRebuild).toMatchObject({ ids: ['1 0', '4 0'], limited: true, reason: 'unusable-root', root: '9 0' });
        expect(document.pdfiumRebuild).not.toHaveProperty('unusableCatalogue');
      });
    });

    it('says how the rebuild reads other objects when PDFium may not open the file', async () => {
      const { objects, table, ...rest } = oldest('42');
      const stream = '<< /Type /ObjStm /N 1 /First 4 /Length 8 >>\nstream\n4 0 null\nendstream';
      const { document } = await open(
        [
          { ...rest, objects: [...objects, ['packed', 6, [[4, uri]]], ['first', 8, '(first)']], table: { ...table, 6: 'packed' } },
          {
            objects: [newest(1), ['second', 8, '(second)']],
            stream: { id: 12, keys: '/Size 60 /W [1 4 2]', rows: { 4: 'packed.4', 8: 'second' } },
            table: { 1: 'catalogue', 8: 'first' },
          },
        ],
        `6 5 obj\n${encrypt ? encryptBody(6, 5, stream) : stream}\nendobj\n${otherCatalogue(USABLE)}${trailer('1 0 R')}`
      );

      expect(document.pdfiumRebuild).toMatchObject({ limited: true, unusableCatalogue: 'possible' });
      // The scan reads no object streams in an encrypted file, as PDFium rebuilds before it decrypts.
      expect(
        document.warnings.find((warning) => {
          return warning.startsWith('Object 4 0: PDFium reads');
        })
      ).toContain(
        encrypt ? 'keeps the entry it read before, index 0 of object stream 6' : 'takes the last copy, at index 0 of object stream 6'
      );
      expect(document.xrefConflicts?.pdfium).toBe('rebuilt');
    });

    it('says so when PDFium skips the entry for the catalogue and keeps one the inspector cannot parse', async () => {
      const { document } = await open([
        {
          objects: [newest(0), ['tree', 2, letterTree], ['page', 5, LETTER]],
          stream: { id: 11, keys: '/Size 60 /W [1 4 2]', rows: { 1: 'catalogue' } },
          table: { 2: 'tree', 5: 'page' },
        },
        { objects: [['kept', 1, '42']], stream: { id: 12, keys: '/W [1 4 2]', rows: { 1: 'kept' } } },
      ]);

      expect(document.pdfiumRebuild).toMatchObject({ reason: 'unparsed-root', ...unusable });
    });

    it.each([
      ['a dictionary without /Pages', '<< /Type /Catalog >>'],
      ['a dictionary that leads to the same page tree', '<< /Type /Catalog /Pages 2 1 R /Lang (en) >>'],
    ])('still reports the rebuild when the copy is %s', async (_case, body) => {
      const { document } = await open([oldest(body), { objects: [newest(1)], table: { 1: 'catalogue' } }]);

      expect(document.pdfiumRebuild).toMatchObject({ reason: 'pages' });
      expect(document.pdfiumRebuild).not.toHaveProperty('unusableCatalogue');
      expect(document.warnings.join(' ')).toContain(PAGES_REBUILD);
    });
  });

  describe('when the inspector cannot tell whether PDFium rebuilds the cross-references', () => {
    const REBUILD_UNKNOWN = 'is incomplete, because the inspector cannot tell whether PDFium rebuilds the cross-references.';

    const open = async (stream?: { id: number; keys: string; rows: Record<number, string> }, prev?: string) => {
      const { bytes } = xrefSectionsPdf({
        sections: [
          {
            objects: [
              ['kept', 1, '42', 1],
              ['tree', 2, letterTree],
              ['page', 5, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>'],
            ],
            prev,
            table: { 1: 'kept', 2: 'tree', 5: 'page' },
          },
          { objects: [['catalogue', 1, USABLE]], stream, table: { 1: 'catalogue' } },
        ],
      }) as { bytes: Uint8Array };

      return { bytes, document: await new PdfInspector().open(bytes, 'unknown.pdf') };
    };

    const expectUnknown = (document: Awaited<ReturnType<typeof open>>['document']) => {
      expect(document.pdfiumRebuild).toMatchObject({ limited: true, reason: 'generation-root', unusableCatalogue: 'possible' });
      expect(document.warnings.at(-2)).toMatch(/^Object 1 0: PDFium may not open the file\./);
      expect(document.warnings.at(-1)).toContain(REBUILD_UNKNOWN);
    };

    it('says PDFium may not open a file whose /Prev leads back to a newer section', async () => {
      // The newest section's offset, which takes three digits, as the placeholder does.
      const [, newest] = /startxref\n(\d+)\n%%EOF\n$/.exec(Buffer.from((await open(undefined, '111')).bytes).toString('latin1')) ?? [];
      const { document } = await open(undefined, newest);

      expect(newest).toHaveLength(3);
      expect(document.warnings.join()).toContain('Circular xref reference');
      expectUnknown(document);
    });

    it('says PDFium may not open a file with an /XRefStm stream whose dictionary has a reference the inspector does not follow', async () => {
      const stream = { id: 11, keys: '/Size 60 /W [1 4 2]', rows: {} };
      const { document } = await open({ ...stream, keys: `${stream.keys} /DecodeParms 8 0 R` });

      expectUnknown(document);
      expect((await open(stream)).document.pdfiumRebuild).toMatchObject({ unusableCatalogue: 'certain' });
    });
  });

  it('says in the conflict warning and note that PDFium shows neither object', async () => {
    const { actions, document } = await inspect(parsedStream('42'));

    expect(document.xrefConflicts).toMatchObject({ count: 1, pdfium: 'unopened' });
    expect(document.warnings[0]).toContain("The inspector uses the table entry. PDFium can't open the file, so it shows neither object.");
    expect(actions.notes[0]).toContain("PDFium can't open the file, so it runs no actions. Issues says why.");
  });

  it('says the check is incomplete when the file has bytes before its header', async () => {
    const { bytes } = keptObjectPdf({ sections: olderTable('42') }) as { bytes: Uint8Array };
    const shifted = Buffer.from(bytes).toString('latin1').replace('%PDF-1.7', ' %PDF-1.');
    const document = await new PdfInspector().open(new Uint8Array(Buffer.from(shifted, 'latin1')), 'shifted.pdf');

    expect(document.pdfiumRebuild).toMatchObject({ limited: true, unusableCatalogue: 'possible' });
    expect(document.warnings.at(-1)).toContain('the file has bytes before its header');
  });

  it('follows the rebuild when the first entry of the oldest table is wrong, as PDFium then drops the entry', async () => {
    const { document } = await inspect(
      [
        { entries: { 1: ['tree', 0], 2: 'tree', 4: 'uri' }, format: 'table', objects: base },
        { entries: { 1: 'kept' }, format: 'table', objects: [['kept', 1, '42', 1]] },
        { entries: { 1: 'catalogue' }, format: 'table' },
      ],
      `1 5 obj\n${USABLE}\nendobj\n`
    );

    expect(document.pdfiumRebuild).toEqual({ catalogue: '1 0', count: 0, ids: [], reason: 'first-entry' });
  });

  it('still says when it stops checking older entries if PDFium reads another catalogue', async () => {
    const numbers = Array.from({ length: 10_001 }, (_, i) => {
      return 100 + i;
    });
    const { document } = await inspect(
      [
        {
          entries: Object.fromEntries([
            [1, 'kept'],
            [2, 'tree'],
            ...numbers.map((number) => {
              return [number, ['tree', 1]];
            }),
          ]),
          format: 'table',
          objects: [
            ['kept', 1, '42', 1],
            ['tree', 2, letterTree],
          ],
        },
        {
          entries: Object.fromEntries([
            [1, 'catalogue'],
            ...numbers.map((number) => {
              return [number, ['catalogue', 0]];
            }),
          ]),
          format: 'table',
        },
      ],
      otherCatalogue(USABLE)
    );

    expect(document.pdfiumRebuild).toMatchObject({ limited: true, reason: 'unusable-root', root: '9 0' });
    expect(document.warnings.join(' ')).toContain("10,000 entries that PDFium keeps over the inspector's");
  });
});

// PDFium never reads /XRefStm in a cross-reference stream, so it keeps the entries the older section gives.
describe("an entry from a cross-reference stream's /XRefStm that replaces an older one", () => {
  const secondScript = script.replace('Sample open', 'Second');
  const openCatalogue = '<< /Type /Catalog /Pages 2 0 R /OpenAction 4 0 R >>';

  const oldest = (generation = 0): Section => {
    return {
      entries: { 2: 'tree', 4: 'scripted' },
      format: 'table',
      objects: [
        ['tree', 2, letterTree],
        ['scripted', 4, script, generation],
      ],
    };
  };

  /** A newer section whose /XRefStm stream gives a number another copy. */
  const hidden = (objectNumber: number, body: string, others: Section['objects'] = []): Section => {
    return {
      entries: {},
      format: 'stream',
      objects: [['newer', objectNumber, body], ...others],
      xrefStm: { [objectNumber]: 'newer' },
    };
  };

  const skippedWarning = ({ id, newer, older }: { id: string; newer: number; older: string }) => {
    return `Object ${id}: PDFium reads a different object for this number. It keeps another in-use entry instead of the one the inspector uses, so it reads the copy that entry gives, at ${older}. The inspector uses the cross-reference entry, offset ${newer}.`;
  };

  it.each([
    [0, ''],
    [1, ', generation 1'],
  ])('warns and gives the offset PDFium reads when the older entry has generation %i', async (generation, suffix) => {
    const { actions, document, offsets } = await inspect([oldest(generation), hidden(4, uri)]);

    expect(document.pdfiumRebuild).toEqual({ count: 1, ids: ['4 0'], reason: 'generation-objects' });
    expect(document.warnings).toEqual([skippedWarning({ id: '4 0', newer: offsets.newer, older: `offset ${offsets.scripted}${suffix}` })]);
    expect(actions.notes[0]).toBe(OBJECTS_NOTE);
    expect(issue(document)).toMatchObject({ severity: 'warning' });
  });

  it('says that PDFium reads no object when the older entry leads to none', async () => {
    const { document } = await inspect([{ ...oldest(), entries: { 2: 'tree', 4: 'stray' } }, hidden(4, uri)]);

    expect(document.pdfiumRebuild).toEqual({ count: 0, ids: [], reason: 'generation-objects', unread: { count: 1, ids: ['4 0'] } });
    expect(document.warnings[0]).toContain(
      "It keeps another in-use entry instead of the one the inspector uses, and that entry, at offset 3, generation 1, doesn't lead to the object."
    );
  });

  it('reports no rebuild when the older page tree leads to a page', async () => {
    const { actions, document, offsets } = await inspect([oldest(), hidden(2, smallTree, [['second', 4, secondScript]])]);

    expect(document.warnings).toEqual([skippedWarning({ id: '2 0', newer: offsets.newer, older: `offset ${offsets.tree}` })]);
    expect(actions.notes.join(' ')).not.toMatch(/rebuild|object number 4/);
  });

  it('stays quiet when the older copy has the same content', async () => {
    const { actions, document } = await inspect([oldest(), hidden(2, letterTree, [['second', 4, secondScript]])]);

    expect(document.warnings).toEqual([]);
    expect(actions.notes).toEqual([]);
  });

  it.each<[string, Section, string]>([
    ['in the file', oldest(), 'offset 15'],
    [
      'in an object stream, with its page tree',
      {
        entries: { 1: 'packed.1', 2: 'packed.2', 4: 'scripted', 6: 'packed' },
        format: 'stream',
        objects: [
          ['scripted', 4, script],
          [
            'packed',
            6,
            [
              [1, openCatalogue],
              [2, letterTree],
            ],
          ],
        ],
      },
      'index 0 of object stream 6',
    ],
  ])('names the older catalogue %s without a rebuild', async (_, first, place) => {
    const { actions, document, offsets } = await inspect([
      first,
      hidden(1, '<< /Type /Catalog /Pages 2 0 R >>', [['second', 4, secondScript]]),
    ]);

    expect(document.pdfiumRebuild).toEqual({ catalogue: '1 0', count: 0, ids: [], reason: 'generation-root' });
    expect(document.warnings).toEqual([
      `Object 1 0: PDFium reads a different catalogue. It keeps another in-use entry instead of the one the inspector uses, so it reads the copy that entry gives, at ${place}. The inspector uses the cross-reference entry, offset ${offsets.newer}.`,
    ]);
    expect(actions.notes[0]).not.toContain('rebuild');
  });

  describe('when the older copy is packed in an object stream', () => {
    const packed = (members: [number, string][], others: Section['objects'] = [], entries: Section['entries'] = {}): Section => {
      const rows = members.map(([objectNumber]) => {
        return [objectNumber, `packed.${objectNumber}`];
      });

      return {
        entries: { ...Object.fromEntries(rows), 6: 'packed', ...entries },
        format: 'stream',
        objects: [['packed', 6, members], ...others],
      };
    };

    it('stays quiet about a catalogue with the same content', async () => {
      const first = packed(
        [
          [1, openCatalogue],
          [2, letterTree],
        ],
        [['scripted', 4, script]],
        { 4: 'scripted' }
      );
      const { document } = await inspect([first, hidden(1, openCatalogue)]);

      expect(document.pdfiumRebuild).toBeUndefined();
      expect(document.warnings).toEqual([]);
    });

    it('names the object stream and what is packed in it when the stream is replaced', async () => {
      const first = packed([
        [2, letterTree],
        [4, script],
      ]);
      const newer: Section = {
        entries: {},
        format: 'stream',
        objects: [
          [
            'newer',
            6,
            [
              [2, smallTree],
              [4, uri],
            ],
          ],
        ],
        xrefStm: { 6: 'newer' },
      };
      const { document } = await inspect([first, newer]);

      expect(document.pdfiumRebuild).toEqual({ count: 3, ids: ['6 0', '2 0', '4 0'], reason: 'generation-objects' });
    });

    it('says that PDFium reads no object when it has no such stream', async () => {
      const first = packed([[4, script]], [['tree', 2, letterTree]], { 2: 'tree', 6: 'stray' });
      const { document } = await inspect([first, hidden(4, uri)]);

      expect(document.pdfiumRebuild).toMatchObject({ reason: 'generation-objects', unread: { count: 1, ids: ['4 0'] } });
    });

    it("can't tell what PDFium reads when the stream's number is past the last trailer's /Size", async () => {
      const first = packed([[4, script]], [['tree', 2, letterTree]], { 2: 'tree' });
      const { bytes } = keptObjectPdf({ sections: [first, hidden(4, uri)] }) as { bytes: Uint8Array };
      // The same length, so the offsets stay right.
      const small = Buffer.from(bytes);

      small.write('/Size 6  /Root', small.lastIndexOf('/Size 30 /Root'), 'latin1');

      const document = await new PdfInspector().open(small, 'size.pdf');

      // PDFium runs the script in object stream 6.
      expect(document.pdfiumRebuild).toMatchObject({ limited: true });
      expect(document.warnings.join(' ')).not.toContain('reads no object');
    });

    it('counts the pages of the older page tree', async () => {
      const first = packed([[2, letterTree]], [['scripted', 4, script]], { 4: 'scripted' });
      const { document } = await inspect([first, hidden(2, '<< /Type /Pages /Kids [] /Count 0 >>')]);

      expect(document.pdfiumRebuild).toEqual({ count: 1, ids: ['2 0'], reason: 'generation-objects' });
      expect(document.warnings.join(' ')).not.toMatch(/Generation mismatch|rebuilds|find any page/);
    });
  });

  it("warns when the inspector can't tell which entries PDFium uses", async () => {
    const first: Section = {
      entries: { 2: 'reference', 4: 'scripted', 7: 'tree' },
      format: 'table',
      objects: [
        ['reference', 2, '7 0 R'],
        ['tree', 7, letterTree],
        ['scripted', 4, script],
      ],
    };
    const { document } = await inspect([first, hidden(4, uri)]);

    expect(document.pdfiumRebuild).toMatchObject({ ids: ['4 0'], reason: 'generation-objects' });
  });

  it.each<[string, Section]>([
    ['no older section gives the page tree', { ...oldest(), entries: { 4: 'scripted' } }],
    [
      'the older page tree has no page',
      { ...oldest(), objects: [['tree', 2, '<< /Type /Pages /Kids [] >>'], ...(oldest().objects ?? []).slice(1)] },
    ],
  ])('still reports the rebuild when %s', async (_, first) => {
    const { actions, document } = await inspect([first, hidden(2, letterTree, [['second', 4, secondScript]])]);

    expect(document.pdfiumRebuild).toMatchObject({ reason: 'pages' });
    expect(document.warnings.join(' ')).toContain("Without the /XRefStm entries it skips, PDFium can't find any page, so it rebuilds");
    expect(actions.notes[0]).toContain('rebuilds the cross-references');
  });
});
