import { describe, expect, it } from 'vitest';

// @ts-expect-error Node ESM fixture generators have no declaration file.
import { KEPT_OBJECT_BODIES, hybridLayoutPdf, keptObjectPdf } from '../scripts/fixtures/action-fixtures.mjs';
import { documentActions } from '../src/lib/pdf/document-actions';
import { PdfInspector } from '../src/lib/pdf/inspector';
import { documentIssues } from '../src/lib/pdf/issues';

// The expectations follow what PDFium (@embedpdf/engine) does with each fixture. Object 4 is the catalogue's /OpenAction:
// where a warning names the scripted copy, PDFium reports a JavaScript open action, and where the file stays quiet, it reports
// the URI action. Object 2 is the page tree: PDFium reports a 300 by 300 page where a warning names the small tree, and a
// 612 by 792 page otherwise. A stray entry's offset holds no object; PDFium then reports no open action, and rebuilds the
// cross-references for a page tree, reading the copy with generation 5 at the end of the file.

const { letterTree, script, smallTree, uri } = KEPT_OBJECT_BODIES as Record<string, string>;

type Section = {
  format: 'table' | 'stream' | 'hybrid';
  objects?: [string, number, string | [number, string][], number?][];
  entries: Record<number, string | [string, number]>;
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
    return item.title === 'PDFium reads a different object';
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

const PAGES_CAUSE =
  "PDFium keeps in-use entries with a higher generation than the inspector's, and finds no page through the entries it has, so it rebuilds the cross-references by scanning the file and takes the last copy";

const OBJECTS_NOTE =
  "PDFium keeps in-use entries with a higher generation than the ones the inspector uses and reads a different object for object number 4. Actions are read from the cross-reference entries, so PDFium may run actions that are not listed. The objects PDFium reads aren't indexed, so Keys search doesn't find them either. Issues gives their offsets.";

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
      'PDFium keeps in-use entries with a higher generation than the ones the inspector uses and reads no object for object number 4. Actions are read from the cross-reference entries, so PDFium may not run every action listed. Issues gives the entries PDFium uses.'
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
      `Object 2 0: PDFium reads a different object for this number. PDFium keeps in-use entries with a higher generation than the inspector's, and finds no page through the entries it has, so it rebuilds the cross-references by scanning the file and takes the last copy, at offset ${read}, generation 5. The inspector uses the cross-reference entry, offset ${offsets.tree}.`,
    ]);
    expect(actions.notes[0]).toMatch(
      /^PDFium keeps in-use entries with a higher generation than the ones the inspector uses and finds no page through the entries it has, so it rebuilds/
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

    expect(document.pdfiumRebuild).toEqual({ count: 2, ids: ['2 0', '4 0'], reason: 'generation-pages' });
    expect(document.warnings).toEqual([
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

    expect(document.pdfiumRebuild).toEqual({ catalogue: '1 0', count: 1, ids: ['6 0'], limited: true, reason: 'generation-objects' });
    expect(document.warnings[0]).toBe(
      `Object 1 0: PDFium reads a different catalogue, or none. The object is at index 0 of object stream 6, and PDFium reads another copy of that stream, at offset ${offsets.kept}, generation 1, because it keeps an in-use entry with a higher generation for it.`
    );
    expect(document.warnings.at(-1)).toContain('so it cannot tell whether PDFium finds a page');
    expect(actions.notes[0]).toContain('an unindexed copy of object 1 as the catalogue');

    // With a page tree entry that leads nowhere as well, PDFium rebuilds.
    const stray = { ...sections[0], entries: { ...sections[0].entries, 2: 'stray' } };
    const tree: Section = { entries: { 2: 'newTree' }, format: 'stream', objects: [['newTree', 2, letterTree]] };
    const rebuilt = await inspect([stray, sections[1], tree]);

    expect(rebuilt.document.pdfiumRebuild).toMatchObject({ catalogue: '1 0', reason: 'generation-pages' });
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

    expect(document.pdfiumRebuild).toEqual({ count: 1, ids: ['4 0'], reason: 'generation-pages' });
    expect(document.warnings.at(-1)).toContain(
      `${PAGES_CAUSE}, at offset ${Buffer.from(bytes).toString('latin1').lastIndexOf(tail)}, generation 5.`
    );
  });

  it('keeps naming an entry that leads nowhere after a rebuild that cannot read the encrypted object stream', async () => {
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

    expect(document.pdfiumRebuild).toEqual({ count: 0, ids: [], reason: 'generation-pages', unread: { count: 1, ids: ['4 0'] } });
    expect(document.warnings.at(-1)).toContain('Object 4 0: PDFium reads no object for this number.');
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
          return [`new${number}`, number, 'null'];
        }),
      },
    ]);

    expect(document.pdfiumRebuild?.unread?.count).toBe(2000);
    // Parsing the large object for each entry takes over a minute.
    expect(performance.now() - started).toBeLessThan(10_000);
  });

  it('checks a page tree promptly when many nodes share one /Kids array', async () => {
    const numbers = Array.from({ length: 20_000 }, (_, index) => {
      return 100 + index;
    });
    const node = '<< /Type /Pages /Kids 50 0 R /Count 0 >>';
    const kids = numbers.map((number) => {
      return `${number} 0 R`;
    });
    const started = performance.now();
    const { document } = await inspect([
      {
        entries: {
          2: 'root',
          4: 'old',
          50: 'kids',
          ...Object.fromEntries(
            numbers.map((number) => {
              return [number, ['root', 0]];
            })
          ),
        },
        format: 'table',
        objects: [
          ['root', 2, node],
          ['old', 4, script, 1],
          ['kids', 50, `[${kids.join(' ')}]`],
        ],
      },
      uriUpdate('table'),
    ]);

    expect(document.pdfiumRebuild?.reason).toBe('generation-pages');
    // Reading the shared array for every node takes 400 million steps.
    expect(performance.now() - started).toBeLessThan(10_000);
  });

  it('stops and says so when many older entries point into one long run of whitespace', async () => {
    const numbers = Array.from({ length: 20 }, (_, index) => {
      return 100 + index;
    });
    const fixture = keptObjectPdf({
      sections: [
        {
          entries: {
            2: 'tree',
            4: 'uri',
            ...Object.fromEntries(
              numbers.map((number) => {
                return [number, ['run', 1]];
              })
            ),
          },
          format: 'table',
          objects: [
            ['tree', 2, letterTree],
            ['uri', 4, uri],
            ['run', 9, `[${' '.repeat(5_000_000)}]`],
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
            return [`new${number}`, number, 'null'];
          }),
        },
      ],
    }) as { bytes: Uint8Array; offsets: Record<string, number> };
    const entry = (offset: number) => {
      return `${String(offset).padStart(10, '0')} 00001 n`;
    };

    // Ten bytes in, past "9 0 obj" and the bracket, is the run itself.
    const text = Buffer.from(fixture.bytes)
      .toString('latin1')
      .replaceAll(entry(fixture.offsets.run), entry(fixture.offsets.run + 10));
    const document = await new PdfInspector().open(new Uint8Array(Buffer.from(text, 'latin1')), 'run.pdf');

    expect(document.pdfiumRebuild?.limited).toBe(true);
    expect(document.warnings.at(-1)).toContain('32 MiB of the objects they lead to');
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

    expect(other.document.pdfiumRebuild).toMatchObject({ reason: 'generation-pages', root: '9 0' });

    // Without one, PDFium can't open the file, so nothing it would read after a rebuild is named.
    const { document } = await inspect(sections);

    expect(document.pdfiumRebuild?.reason).toBe('generation-root');
    expect(document.warnings.join(' ')).not.toContain('rebuilds');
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

      expect(document.pdfiumRebuild).toEqual({ catalogue: '1 0', count: 1, ids: ['4 0'], reason: 'generation-pages' });
      expect(document.warnings[1]).toContain(
        `${PAGES_CAUSE}, at offset ${Buffer.from(bytes).toString('latin1').lastIndexOf(tail)}, generation 5.`
      );
    });

    it('names the catalogue the last trailer gives when that copy is not a dictionary', async () => {
      const tail = '9 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\ntrailer\n<< /Root 9 0 R >>\n';
      const { document } = await inspect(catalogueFirst('42'), tail);

      expect(document.pdfiumRebuild).toEqual({ count: 1, ids: ['1 0'], reason: 'generation-pages', root: '9 0' });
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
    const broken = Buffer.from(Buffer.from(bytes).toString('latin1').replace('/W [1 4 2]', '/W [1 4  ]'), 'latin1');
    const document = await new PdfInspector().open(new Uint8Array(broken), 'kept.pdf');

    expect(document.pdfiumRebuild).toEqual({ count: 1, ids: ['4 0'], limited: true, reason: 'generation-objects' });
    expect(document.warnings.at(-1)).toContain('may change the entries PDFium keeps');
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
  ])('stays quiet when %s', async (_, sections) => {
    const { document } = await inspect(sections);

    expect(document.pdfiumRebuild).toBeUndefined();
    // The shared copy's header disagrees with one entry's generation, which the parser notes on its own.
    expect(
      document.warnings.filter((warning) => {
        return warning.includes('PDFium');
      })
    ).toEqual([]);
  });
});
