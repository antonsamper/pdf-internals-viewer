import { localEngine } from '@embedpdf/engine';
import { describe, expect, it } from 'vitest';

// @ts-expect-error Node ESM fixture generators have no declaration file.
import { classicPdf } from '../scripts/fixtures/pdf-fixtures.mjs';
import { documentActions } from '../src/lib/pdf/document-actions';
import { PdfInspector } from '../src/lib/pdf/inspector';
import { documentIssues } from '../src/lib/pdf/issues';
import { unloadablePage } from '../src/lib/pdf/unloadable-page';

type Nodes = [number, string][];

const PAGE = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] >>';
const SCRIPT_NODE = '<< /Type /Page /Kids [] /AA << /O << /S /JavaScript /JS (app.alert\\(1\\)) >> >> >>';

const stream = (entries: string) => {
  return `<< ${entries} /Length 1 >>\nstream\nx\nendstream`;
};

/** Pages 3, 4 and 5 under a root `2 0`, with `nodes` from object 6 on. */
const treeFile = (root: string, nodes: Nodes = [], options = {}) => {
  return classicPdf([[1, '<< /Type /Catalog /Pages 2 0 R >>'], [2, root], [3, PAGE], [4, PAGE], [5, PAGE], ...nodes], options);
};

const treePdf = (...args: Parameters<typeof treeFile>): Uint8Array => {
  return treeFile(...args).bytes;
};

/** `file` with updates that each give object 6 a new entry, free when there is no body. */
const withUpdates = (file: ReturnType<typeof classicPdf>, updates: { body?: string; generation: number }[]) => {
  let { bytes, xref }: { bytes: Uint8Array; xref: number } = file;

  for (const { body, generation } of updates) {
    const object = body ? `6 ${generation} obj\n${body}\nendobj\n` : '';
    const row = `${String(body ? bytes.length : 0).padStart(10, '0')} ${String(generation).padStart(5, '0')} ${body ? 'n' : 'f'} \n`;
    const start = bytes.length + object.length;
    const trailer = `<< /Size ${file.size} /Root 1 0 R /Prev ${xref} >>`;

    bytes = Buffer.concat([bytes, Buffer.from(`${object}xref\n6 1\n${row}trailer\n${trailer}\nstartxref\n${start}\n%%EOF\n`, 'latin1')]);
    xref = start;
  }

  return new Uint8Array(bytes);
};

const inspect = async (bytes: Uint8Array) => {
  const document = await new PdfInspector().open(bytes);
  const evidence = documentIssues(document)
    .filter(({ title }) => {
      return [
        'Inspector found no page at a page list entry',
        'Nothing listed in the page list',
        'Unusual object where the page list should be',
        'Unusual object in the page list',
      ].includes(title);
    })
    .map((issue) => {
      return issue.evidence;
    });
  const objects = new Map(
    document.objects.map((object) => {
      return [object.id, object];
    })
  );

  return { document, evidence, notes: documentActions(document, objects).notes };
};

/** How many pages PDFium lists, or the first page it can't load. */
const pdfium = async (bytes: Uint8Array) => {
  const engine = localEngine();

  try {
    const document = await engine.open({ bytes: Uint8Array.from(bytes).buffer, kind: 'bytes' });

    return { pages: (await document.pages.list()).pages.length };
  } catch (error) {
    return { fails: unloadablePage(error) };
  } finally {
    await engine.destroy();
  }
};

describe('/Kids entries that lead to no dictionary', () => {
  it.each<[string, string, Nodes, string]>([
    ['a missing object', '99 0 R', [], '99 0 is missing'],
    ['null', 'null', [], 'this entry is null'],
    ['an object that is null', '6 0 R', [[6, 'null']], '6 0 is null'],
    ['a number', '7', [], 'this entry is a number'],
    ['an array', '[4 0 R]', [], 'this entry is an array'],
    ['an object that is an array', '6 0 R', [[6, '[4 0 R]']], '6 0 is an array'],
    ['a /Type /Pages stream', '6 0 R', [[6, stream('/Type /Pages')]], '6 0 is a /Type /Pages stream without /Kids'],
    [
      'a number behind another reference',
      '6 0 R',
      [
        [6, '7 0 R'],
        [7, '9'],
      ],
      '6 0 leads to 7 0, which is a number',
    ],
    ['a missing object behind another reference', '6 0 R', [[6, '99 0 R']], '6 0 leads to 99 0, which is missing'],
    [
      'a loop of references',
      '6 0 R',
      [
        [6, '7 0 R'],
        [7, '6 0 R'],
      ],
      '6 0 leads into a loop of references',
    ],
  ])('names %s and the page PDFium counts there', async (_, entry, nodes, fault) => {
    for (const count of ['/Count 3', '']) {
      const bytes = treePdf(`<< /Type /Pages ${count} /Kids [3 0 R ${entry} 5 0 R] >>`, nodes);
      const { document, evidence } = await inspect(bytes);

      expect(document.pages).toEqual(['3 0', '5 0']);
      expect(evidence).toEqual([`Object 2 0 /Kids[1]: ${fault}, so PDFium can't load page 2, which it counts here.`]);
      expect(await pdfium(bytes)).toEqual({ fails: 2 });
    }

    const bytes = treePdf(`<< /Type /Pages /Count 1 /Kids [3 0 R ${entry}] >>`, nodes);

    expect((await inspect(bytes)).evidence).toEqual([
      `Object 2 0 /Kids[1]: ${fault}, so PDFium can't load a page here, but it has all its pages before this entry.`,
    ]);
    expect(await pdfium(bytes)).toEqual({ pages: 1 });
  });

  it.each([
    ['/Type /Page', ['3 0', '6 0', '5 0']],
    ['', ['3 0', '5 0']],
    ['/Type 7 0 R', ['3 0', '5 0']],
  ])('says the preview, not PDFium, cannot load a page from a stream with "%s"', async (entries, pages) => {
    const nodes: Nodes = [
      [6, stream(entries)],
      [7, '/Pages'],
    ];
    const bytes = treePdf('<< /Type /Pages /Kids [3 0 R 6 0 R 5 0 R] >>', nodes);
    const { document, evidence } = await inspect(bytes);

    expect(document.pages).toEqual(pages);
    expect(evidence).toEqual([
      "Object 2 0 /Kids[1]: 6 0 is a stream without /Kids. PDFium loads page 2 from it, but the page preview and page text search can't.",
    ]);
    // The preview engine rejects a page without an object number.
    expect(await pdfium(bytes)).toEqual({ fails: 2 });

    const past = treePdf('<< /Type /Pages /Count 1 /Kids [3 0 R 6 0 R] >>', nodes);

    expect((await inspect(past)).evidence).toEqual([
      'Object 2 0 /Kids[1]: 6 0 is a stream without /Kids, but PDFium has all its pages before this entry.',
    ]);
    expect(await pdfium(past)).toEqual({ pages: 1 });

    const unsure = treePdf('<< /Type /Pages /Kids [3 0 R 6 0 R] /Extra --1 >>', nodes);

    expect((await inspect(unsure)).evidence).toEqual([
      'Object 2 0 /Kids[1]: 6 0 is a stream without /Kids, so the page preview and page text search may not work.',
    ]);
  });

  it('says PDFium does not follow a second reference to a stream', async () => {
    const bytes = treePdf('<< /Type /Pages /Count 2 /Kids [3 0 R 6 0 R] >>', [
      [6, '7 0 R'],
      [7, stream('')],
    ]);
    const { document, evidence } = await inspect(bytes);

    expect(evidence).toEqual([]);
    expect(document.warnings).toContain(
      "Object 2 0 /Kids[1]: 6 0 leads to 7 0 through another reference. PDFium follows only one reference here, so it can't load any page from this entry."
    );
    expect(await pdfium(bytes)).toEqual({ fails: 2 });
  });

  it('makes no claim about a stream under a node PDFium does not read', async () => {
    const { evidence } = await inspect(
      treePdf('<< /Type /Pages /Count 2 /Kids [3 0 R 6 0 R] >>', [
        [6, '7 0 R'],
        [7, '<< /Type /Pages /Kids [8 0 R] >>'],
        [8, stream('')],
      ])
    );

    expect(evidence).toEqual([
      'Object 7 0 /Kids[0]: 8 0 is a stream without /Kids, so the page preview and page text search may not work.',
    ]);
  });

  it('has no warning for an entry that leads straight to a page or a node, even in a stream', async () => {
    const { document, evidence } = await inspect(
      treePdf(`<< /Type /Pages /Count 4 /Kids [3 0 R ${PAGE} 6 0 R 7 0 R] >>`, [
        [6, '<< /Type /Pages /Count 1 /Kids [4 0 R] >>'],
        [7, stream('/Type /Pages /Count 1 /Kids [5 0 R]')],
      ])
    );

    expect(document.pages).toHaveLength(4);
    expect(evidence).toEqual([]);
  });

  it('leaves an entry that reaches a page through another reference to its own issue', async () => {
    const { evidence } = await inspect(
      treePdf('<< /Type /Pages /Count 2 /Kids [6 0 R 7 0 R] >>', [
        [6, '4 0 R'],
        [7, '8 0 R'],
        [8, stream('/Type /Page')],
      ])
    );

    expect(evidence).toEqual([]);
  });

  it('makes no claim about page numbers under a node PDFium does not read', async () => {
    const { evidence } = await inspect(
      treePdf('<< /Type /Pages /Count 2 /Kids [3 0 R 6 0 R] >>', [
        [6, '7 0 R'],
        [7, '<< /Type /Pages /Count 1 /Kids [null] >>'],
      ])
    );

    expect(evidence).toEqual(["Object 7 0 /Kids[0]: this entry is null, so PDFium can't load a page here."]);
  });

  it('says PDFium has all its pages before an entry that follows a loop', async () => {
    const bytes = treePdf('<< /Type /Pages /Count 1 /Kids [3 0 R 6 0 R null 7 0 R] >>', [
      [6, '<< /Type /Pages /Kids [4 0 R 2 0 R] >>'],
      [7, stream('')],
    ]);

    expect((await inspect(bytes)).evidence).toEqual([
      "Object 2 0 /Kids[2]: this entry is null, so PDFium can't load a page here, but it has all its pages before this entry.",
      'Object 2 0 /Kids[3]: 7 0 is a stream without /Kids, but PDFium has all its pages before this entry.',
    ]);
    expect(await pdfium(bytes)).toEqual({ pages: 1 });
  });

  it('names an entry once, with the first page number it gets, when a loop leads back to its array', async () => {
    // PDFium reads the array under 6 0 before it gets to the null in it.
    const bytes = treePdf('<< /Count 2 /Kids 14 0 R >>', [
      [6, '<< /Kids 14 0 R >>'],
      [14, '[6 0 R null]'],
    ]);

    expect((await inspect(bytes)).evidence).toEqual([
      "Object 14 0 [1]: this entry is null, so PDFium can't load page 1, which it counts here.",
    ]);
    expect(await pdfium(bytes)).toEqual({ fails: 1 });
  });

  it('gives the page number when PDFium reaches the entry after a visit behind another reference', async () => {
    const nodes: Nodes = [
      [6, '7 0 R'],
      [7, '<< /Type /Pages /Kids [4 0 R null] >>'],
    ];

    expect((await inspect(treePdf('<< /Type /Pages /Count 3 /Kids [6 0 R 7 0 R] >>', nodes))).evidence).toEqual([
      "Object 7 0 /Kids[1]: this entry is null, so PDFium can't load page 3, which it counts here.",
    ]);
    expect((await inspect(treePdf('<< /Type /Pages /Count 2 /Kids [6 0 R 7 0 R] >>', nodes))).evidence).toEqual([
      "Object 7 0 /Kids[1]: this entry is null, so PDFium can't load a page here, but it has all its pages before this entry.",
    ]);
  });

  it.each<[string, string, Nodes, number]>([
    ['a node with nothing else in it', '7 0 R', [[7, '<< /Type /Pages /Kids [null] >>']], 2],
    [
      'a node below it',
      '7 0 R',
      [
        [7, '<< /Type /Pages /Kids [99 0 R 8 0 R] >>'],
        [8, '<< /Type /Pages /Kids [7 null] >>'],
      ],
      4,
    ],
    [
      'an array that another node was read through',
      '8 0 R',
      [
        [7, '<< /Type /Pages /Kids 9 0 R >>'],
        [8, '<< /Type /Pages /Kids 9 0 R >>'],
        [9, '[null]'],
      ],
      2,
    ],
  ])('gives that number for %s', async (_, direct, nodes, last) => {
    const lost: Nodes = [[6, '7 0 R'], ...nodes];
    const { evidence } = await inspect(treePdf(`<< /Type /Pages /Count ${last} /Kids [6 0 R ${direct}] >>`, lost));

    expect(evidence.at(-1)).toContain(`so PDFium can't load page ${last}, which it counts here.`);

    const past = treePdf(`<< /Type /Pages /Count 1 /Kids [3 0 R 6 0 R ${direct}] >>`, lost);

    for (const entry of (await inspect(past)).evidence) {
      expect(entry).toContain('but it has all its pages before this entry.');
    }

    expect(await pdfium(past)).toEqual({ pages: 1 });
  });

  it('describes the first 100 entries and counts the rest', async () => {
    const { evidence } = await inspect(treePdf(`<< /Type /Pages /Count 200 /Kids [${'null '.repeat(200)}] >>`));

    expect(evidence).toHaveLength(101);
    expect(evidence[99]).toContain('/Kids[99]');
    expect(evidence[100]).toBe('/Kids entries without a page not listed: 100.');
  });

  describe('says "may not"', () => {
    const MAY = 'so PDFium may not load a page here.';

    it('after a loop PDFium has to go round', async () => {
      const { evidence } = await inspect(
        treePdf('<< /Type /Pages /Count 3 /Kids [3 0 R 6 0 R null] >>', [[6, '<< /Type /Pages /Kids [4 0 R 2 0 R] >>']])
      );

      expect(evidence).toEqual([`Object 2 0 /Kids[2]: this entry is null, ${MAY}`]);
    });

    it('after an array in a loop that PDFium counts differently the second time', async () => {
      const bytes = treePdf('<< /Type /Pages /Kids [6 0 R 7 0 R null] >>', [
        [6, '<< /Type /Pages /Kids 14 0 R >>'],
        [7, '<< /Type /Pages /Kids 14 0 R >>'],
        [14, '[6 0 R 3 0 R]'],
      ]);

      const { document, evidence } = await inspect(bytes);

      expect(evidence).toEqual([`Object 2 0 /Kids[2]: this entry is null, ${MAY}`]);
      expect(document.warnings.join()).toContain('PDFium may take this page tree to have 2 pages');
      expect(await pdfium(bytes)).toEqual({ pages: 3 });
    });

    it('when PDFium counts no page, as it then looks for other copies', async () => {
      expect((await inspect(treePdf('<< /Type /Pages /Kids [99 0 R] >>'))).evidence).toEqual([
        `Object 2 0 /Kids[0]: 99 0 is missing, ${MAY}`,
      ]);
    });

    it('below more levels than PDFium can surely read', async () => {
      const chain = (levels: number): Nodes => {
        return Array.from({ length: levels }, (_, index) => {
          return [10 + index, `<< /Type /Pages /Kids [${index + 1 < levels ? `${11 + index} 0 R` : 'null'}] >>`];
        });
      };

      const claim = async (levels: number) => {
        return (await inspect(treePdf('<< /Type /Pages /Count 2 /Kids [3 0 R 10 0 R] >>', chain(levels)))).evidence[0];
      };

      expect(await claim(200)).toContain("can't load page 2");
      expect(await claim(201)).toContain(MAY);
    });

    it('when a value has syntax that readers split differently', async () => {
      const { evidence } = await inspect(treePdf('<< /Type /Pages /Count 3 /Kids [3 0 R null 5 0 R] /Extra --1 >>'));

      expect(evidence).toEqual([`Object 2 0 /Kids[1]: this entry is null, ${MAY}`]);
    });

    it('when PDFium may rebuild the cross-references', async () => {
      const { evidence } = await inspect(
        treePdf('<< /Type /Pages /Count 3 /Kids [3 0 R null 5 0 R] >>', [], { before: 'junk junk\n', countFrom: 'file' })
      );

      expect(evidence).toEqual([`Object 2 0 /Kids[1]: this entry is null, ${MAY}`]);
    });

    it('when PDFium keeps an older free entry that hides a node', async () => {
      const node = '<< /Type /Pages /Count 2 /Kids [3 0 R 4 0 R] >>';
      const bytes = withUpdates(treeFile('<< /Type /Pages /Count 3 /Kids [6 0 R null] >>', [[6, node]]), [
        { generation: 5 },
        { body: node, generation: 0 },
      ]);

      expect((await inspect(bytes)).evidence).toEqual([`Object 2 0 /Kids[1]: this entry is null, ${MAY}`]);
      expect(await pdfium(bytes)).toEqual({ fails: 1 });
    });

    it('when PDFium keeps an older copy of a node with fewer pages', async () => {
      const bytes = withUpdates(treeFile('<< /Type /Pages /Count 4 /Kids [6 0 R null] >>', [[6, PAGE]]), [
        { body: '<< /Type /Pages /Count 1 /Kids [3 0 R] >>', generation: 5 },
        { body: '<< /Type /Pages /Count 2 /Kids [3 0 R 4 0 R] >>', generation: 0 },
      ]);

      expect((await inspect(bytes)).evidence).toEqual([`Object 2 0 /Kids[1]: this entry is null, ${MAY}`]);
      expect(await pdfium(bytes)).toEqual({ fails: 2 });
    });

    it('after a node whose /Kids it cannot read', async () => {
      const { evidence } = await inspect(
        treePdf('<< /Type /Pages /Count 3 /Kids [3 0 R 6 0 R null] >>', [[6, '<< /Type /Pages /Kids 7 >>']])
      );

      expect(evidence).toEqual([`Object 2 0 /Kids[2]: this entry is null, ${MAY}`]);
    });
  });

  // PDFium ignores a free entry with generation 0 in a table, so it still reads the page.
  it.each([
    [0, 'may not load a page here.', { pages: 3 }],
    [1, "can't load page 2, which it counts here.", { fails: 2 }],
  ])('names a page that an update frees with generation %i', async (generation, effect, expected) => {
    const updated = withUpdates(treeFile('<< /Type /Pages /Count 3 /Kids [3 0 R 6 0 R 5 0 R] >>', [[6, PAGE]]), [{ generation }]);

    expect((await inspect(updated)).evidence).toEqual([`Object 2 0 /Kids[1]: 6 0 is marked free, so PDFium ${effect}`]);
    expect(await pdfium(updated)).toEqual(expected);
  });
});

interface Section {
  /** Object numbers the section marks free, with generation 1. */
  free?: number[];
  /** The first number the table's first subsection says it has. */
  from?: number;
  /** Objects written in the file that no section lists. */
  hidden?: Record<number, string>;
  objects?: Record<number, string>;
  /** Objects packed in an object stream, which makes the section a cross-reference stream. */
  packed?: Record<number, string>;
  /** How far the entry for object 1 is from the object. */
  shift?: number;
}

/** The type, field and generation or index of each entry, by object number. */
type Rows = Map<number, [number, number, number]>;

const objectStream = (packed: Record<number, string>) => {
  let index = '';
  let bodies = '';

  for (const [id, body] of Object.entries(packed)) {
    index += `${id} ${bodies.length} `;
    bodies += `${body} `;
  }

  const dictionary = `<< /Type /ObjStm /N ${Object.keys(packed).length} /First ${index.length} /Length ${index.length + bodies.length} >>`;

  return `${dictionary}\nstream\n${index}${bodies}\nendstream`;
};

const crossReferenceStream = (rows: Rows, trailer: string) => {
  const table = Buffer.alloc(rows.size * 7);

  for (const [at, [type, field, last]] of [...rows.values()].entries()) {
    table[at * 7] = type;
    table.writeUInt32BE(field, at * 7 + 1);
    table.writeUInt16BE(last, at * 7 + 5);
  }

  const index = [...rows.keys()].map((id) => {
    return `${id} 1`;
  });

  return `<< /Type /XRef ${trailer} /W [1 4 2] /Index [${index.join(' ')}] /Length ${table.length} >>\nstream\n${table.toString('latin1')}\nendstream`;
};

const crossReferenceTable = (rows: Rows, trailer: string, from: number, rowEnd: string) => {
  const subsections = [...rows].map(([id, [type, field, last]], at) => {
    const row = `${String(field).padStart(10, '0')} ${String(last).padStart(5, '0')} ${type ? 'n' : 'f'}${rowEnd}`;

    return `${at ? id : id + from} 1\n${row}`;
  });

  return `xref\n${subsections.join('')}trailer\n<< ${trailer} >>\n`;
};

/** Writes the section's objects, except the packed ones, and gives the rows that list them. */
const writeObjects = ({ free = [], hidden = {}, objects = {}, shift = 0 }: Section, write: (id: number, body: string) => number) => {
  const rows: Rows = new Map(
    free.map((id) => {
      return [id, [0, 0, 1]];
    })
  );

  for (const [id, body] of Object.entries(objects)) {
    rows.set(Number(id), [1, write(Number(id), body) + (id === '1' ? shift : 0), 0]);
  }

  for (const [id, body] of Object.entries(hidden)) {
    write(Number(id), body);
  }

  return rows;
};

/** A file with these cross-reference sections, oldest first. */
const sectionsPdf = (sections: Section[], options: { end?: string; rowEnd?: string; size?: number | string } = {}) => {
  const { end, rowEnd, size } = { end: '', rowEnd: ' \n', size: 60, ...options };
  let text = '%PDF-1.7\n';
  let previous = '';

  const write = (id: number, body: string) => {
    const offset = text.length;

    text += `${id} 0 obj\n${body}\nendobj\n`;

    return offset;
  };

  for (const [index, section] of sections.entries()) {
    const { from = 0, packed } = section;
    const rows = writeObjects(section, write);

    if (index === 0) {
      rows.set(0, [0, 0, 65_535]);
    }

    const trailer = `/Size ${size} /Root 1 0 R ${previous}`;

    if (packed) {
      for (const [at, id] of Object.keys(packed).entries()) {
        rows.set(Number(id), [2, 40 + index, at]);
      }

      rows.set(40 + index, [1, write(40 + index, objectStream(packed)), 0]);
      rows.set(50 + index, [1, text.length, 0]);
    }

    const sorted: Rows = new Map(
      [...rows].sort(([left], [right]) => {
        return left - right;
      })
    );

    previous = `/Prev ${text.length}`;

    if (packed) {
      write(50 + index, crossReferenceStream(sorted, trailer));
    } else {
      text += crossReferenceTable(sorted, trailer, from, rowEnd);
    }

    text += `startxref\n${previous.slice('/Prev '.length)}\n%%EOF\n`;
  }

  return new Uint8Array(Buffer.from(text + end, 'latin1'));
};

describe('a page tree in a file PDFium may read by scanning it for objects', () => {
  const CATALOGUE = '<< /Type /Catalog /Pages 2 0 R >>';
  const THREE = '<< /Type /Pages /Count 3 /Kids [3 0 R 4 0 R 5 0 R] >>';
  const FREED = 'Object 2 0 /Kids[1]: 4 0 is marked free, so PDFium';
  const pages = { 3: PAGE, 4: PAGE, 5: PAGE };
  const update = { free: [4], objects: { 1: CATALOGUE } };

  const claims = async (bytes: Uint8Array) => {
    const { document } = await inspect(bytes);

    return document.warnings.filter((warning) => {
      return warning.includes('PDFium');
    });
  };

  it('is certain about ordinary updates', async () => {
    const oldest = { objects: { 1: CATALOGUE, 2: THREE, ...pages } };

    for (const updates of [[update], [{ free: [4], packed: { 1: CATALOGUE } }], [{ objects: { 3: PAGE } }, update]]) {
      const bytes = sectionsPdf([oldest, ...updates]);

      expect(await claims(bytes)).toEqual([`${FREED} can't load page 2, which it counts here.`]);
      expect(await pdfium(bytes)).toEqual({ fails: 2 });
    }
  });

  it.each<[string, Section[], { end?: string; rowEnd?: string; size?: number }?]>([
    ['has a packed object as the first one in use', [{ objects: { 2: THREE, ...pages } }, { free: [4], packed: { 1: CATALOGUE } }]],
    ['starts at the wrong number', [{ from: 1, objects: { 1: CATALOGUE, 2: THREE, ...pages } }, update]],
    ['has rows of 19 bytes', [{ objects: { 1: CATALOGUE, 2: THREE, ...pages } }, update], { rowEnd: '\n' }],
    ['is too far from the end of the file', [{ objects: { 1: CATALOGUE, 2: THREE, ...pages } }, update], { end: ' '.repeat(5000) }],
  ])('says "may" about a freed page when a table %s', async (_, sections, options) => {
    const bytes = sectionsPdf(sections, options);

    expect(await claims(bytes)).toEqual([`${FREED} may not load a page here.`]);
    expect(await pdfium(bytes)).toEqual({ pages: 3 });
  });

  it('says "may" about a freed page when a table has a wrong offset for the first object, and that PDFium reads the page', async () => {
    const bytes = sectionsPdf([{ objects: { 1: CATALOGUE, 2: THREE, ...pages }, shift: 3 }, update]);

    expect(await claims(bytes)).toEqual([
      expect.stringMatching(/^Object 4 0: PDFium reads an object for this number, and the inspector has none\. The first in-use entry /),
      `${FREED} may not load a page here.`,
    ]);
    expect(await pdfium(bytes)).toEqual({ pages: 3 });
  });

  it('says "may" about a freed page when PDFium skips the packed catalogue because of /Size', async () => {
    const sections = [{ objects: { 2: THREE, ...pages }, packed: { 1: CATALOGUE } }, { free: [4] }];
    const entry = 'Object 2 0 /Kids[1]: 4 0 is marked free, so PDFium';

    expect(await claims(sectionsPdf(sections, { size: 10 }))).toEqual([`${entry} may not load a page here.`]);
    expect(await pdfium(sectionsPdf(sections, { size: 10 }))).toEqual({ pages: 3 });
    expect(await claims(sectionsPdf(sections))).toEqual([`${entry} can't load page 2, which it counts here.`]);
    expect(await pdfium(sectionsPdf(sections))).toEqual({ fails: 2 });
  });

  it('says "may" after a node packed in an object stream that an older section frees', async () => {
    const objects = { 1: CATALOGUE, 2: '<< /Type /Pages /Count 4 /Kids [3 0 R 6 0 R null] >>', ...pages };
    const packed = { 6: '<< /Type /Pages /Count 2 /Kids [4 0 R 5 0 R] >>' };
    const entry = 'Object 2 0 /Kids[2]: this entry is null, so PDFium';

    expect(await claims(sectionsPdf([{ free: [41], objects }, { packed }]))).toEqual([
      expect.stringMatching(
        /^Object 41 0: PDFium reads no object for this number\. It keeps an entry it reads first, which marks the object free /
      ),
      expect.stringMatching(/^Object 6 0: PDFium reads no object for this number\. The object is at index 0 of object stream 41, /),
      `${entry} may not load a page here.`,
    ]);
    expect(await pdfium(sectionsPdf([{ free: [41], objects }, { packed }]))).toEqual({ fails: 2 });
    expect(await claims(sectionsPdf([{ objects }, { packed }]))).toEqual([`${entry} can't load page 4, which it counts here.`]);
    expect(await pdfium(sectionsPdf([{ objects }, { packed }]))).toEqual({ fails: 4 });
  });

  it('says "may" when the object stream with the catalogue is numbered exactly /Size', async () => {
    const sections = [{ objects: { 2: THREE, ...pages }, packed: { 1: CATALOGUE } }, { free: [4] }];

    expect(await claims(sectionsPdf(sections, { size: 40 }))).toEqual([`${FREED} may not load a page here.`]);
    expect(await pdfium(sectionsPdf(sections, { size: 40 }))).toEqual({ pages: 3 });
    expect(await claims(sectionsPdf(sections, { size: 41 }))).toEqual([`${FREED} can't load page 2, which it counts here.`]);
    expect(await pdfium(sectionsPdf(sections, { size: 41 }))).toEqual({ fails: 2 });
  });

  it.each(['(60)', '/Sixty', 'null'])('says "may" when /Size is %s', async (size) => {
    const bytes = sectionsPdf([{ objects: { 1: CATALOGUE, 2: THREE, ...pages } }, update], { size });

    expect(await claims(bytes)).toEqual([`${FREED} may not load a page here.`]);
  });

  it('stays certain when /Size leaves out only the newest cross-reference stream', async () => {
    const sections = [{ objects: { 1: CATALOGUE, 2: THREE, ...pages } }, { free: [4], packed: { 9: 'null' } }];
    const bytes = sectionsPdf(sections, { size: 51 });

    expect(await claims(bytes)).toEqual([`${FREED} can't load page 2, which it counts here.`]);
    expect(await pdfium(bytes)).toEqual({ fails: 2 });
  });

  it('says "may" about a page no section lists', async () => {
    const root = '<< /Type /Pages /Count 3 /Kids [3 0 R 9 0 R 5 0 R] >>';
    const bytes = sectionsPdf([{ hidden: { 9: PAGE }, objects: { 2: root, 3: PAGE, 5: PAGE } }, { packed: { 1: CATALOGUE } }]);

    expect(await claims(bytes)).toEqual(['Object 2 0 /Kids[1]: 9 0 is missing, so PDFium may not load a page here.']);
    expect(await pdfium(bytes)).toEqual({ pages: 3 });
  });

  it('says "may" about an entry past the pages PDFium counts', async () => {
    const node = '<< /Type /Pages /Count 2 /Kids [3 0 R 5 0 R] >>';
    const bytes = sectionsPdf([
      { objects: { 2: '<< /Type /Pages /Kids [3 0 R 4 0 R] >>', 3: PAGE, 4: node, 5: PAGE } },
      { free: [4], packed: { 1: CATALOGUE } },
    ]);

    expect(await claims(bytes)).toEqual([`${FREED} may not load a page here.`]);
    expect(await pdfium(bytes)).toEqual({ pages: 3 });
  });

  it('says "may" about the number of pages', async () => {
    const node = '<< /Type /Pages /Count 2 /Kids [3 0 R 5 0 R] >>';
    const bytes = sectionsPdf([
      {
        objects: {
          2: '<< /Type /Pages /Kids [6 0 R 3 0 R 4 0 R] >>',
          3: PAGE,
          4: node,
          5: PAGE,
          6: '<< /Type /Pages /Count 3 /Kids [3 0 R] >>',
        },
      },
      { free: [4], packed: { 1: CATALOGUE } },
    ]);

    expect((await claims(bytes)).join('\n')).toContain('PDFium may take this page tree to have 4 pages, so it may not load page 4.');
    expect(await pdfium(bytes)).toEqual({ fails: 5 });
  });

  it('says "may" about an entry behind another reference', async () => {
    const root = '<< /Type /Pages /Count 2 /Kids [3 0 R 6 0 R] >>';
    const objects = { 1: CATALOGUE, 2: root, 3: PAGE, 4: PAGE, 6: '4 0 R' };
    const claim = 'Object 2 0 /Kids[1]: 6 0 leads to 4 0 through another reference. PDFium follows only one reference here, so it';
    const scanned = sectionsPdf([{ hidden: { 6: PAGE }, objects, shift: 3 }, { objects: { 1: CATALOGUE } }]);
    const ordinary = sectionsPdf([{ hidden: { 6: PAGE }, objects }, { objects: { 1: CATALOGUE } }]);

    expect(await claims(scanned)).toEqual([
      expect.stringMatching(/^Object 6 0: PDFium reads a different object for this number\. The first in-use entry /),
      `${claim} may not load any page from this entry (page 2 in Pages).`,
    ]);
    expect(await pdfium(scanned)).toEqual({ pages: 2 });
    expect(await claims(ordinary)).toEqual([`${claim} can't load any page from this entry (page 2 in Pages).`]);
    expect(await pdfium(ordinary)).toEqual({ fails: 2 });
  });

  it('says "may" when an older section cannot be read', async () => {
    const { bytes, xref } = treeFile('<< /Type /Pages /Count 3 /Kids [3 0 R null 5 0 R] >>');
    const start = bytes.length;
    const end = `trailer\n<< /Size 6 /Root 1 0 R /Prev ${xref + 1} >>\nstartxref\n${start}\n%%EOF\n`;
    const table = Buffer.from(bytes.subarray(xref)).toString('latin1').split('trailer')[0];
    const { evidence } = await inspect(new Uint8Array(Buffer.concat([bytes, Buffer.from(table + end, 'latin1')])));

    expect(evidence).toEqual(['Object 2 0 /Kids[1]: this entry is null, so PDFium may not load a page here.']);
  });
});

describe('a page tree root without /Kids', () => {
  it.each([
    ['a /Type /Pages object', '<< /Type /Pages >>', 'has no /Kids', []],
    ['a /Type /Pages object with a /Count', '<< /Type /Pages /Count 1 >>', 'has no /Kids', []],
    ['a stream', stream('/Type /Pages'), 'is a stream without /Kids', []],
  ])('says PDFium cannot load page 1 from %s', async (_, root, what, pages) => {
    const bytes = treePdf(root);
    const { document, evidence } = await inspect(bytes);

    expect(document.pages).toEqual(pages);
    expect(evidence).toEqual([`Object 2 0: the page tree root ${what}. PDFium counts it as page 1 and can't load it.`]);
    expect(await pdfium(bytes)).toEqual({ fails: 1 });
  });

  it.each([
    ['/Type /Page', ['2 0']],
    ['', []],
  ])('says PDFium loads page 1 from a stream with "%s"', async (entries, pages) => {
    const bytes = treePdf(stream(entries));
    const { document, evidence } = await inspect(bytes);

    expect(document.pages).toEqual(pages);
    expect(evidence).toEqual([
      "Object 2 0: the page tree root is a stream without /Kids. PDFium loads it as page 1, but the page preview and page text search can't.",
    ]);
    expect(await pdfium(bytes)).toEqual({ fails: 1 });
  });

  it('has no warning for a root that PDFium loads as a page', async () => {
    expect((await inspect(treePdf(PAGE))).evidence).toEqual([]);
  });

  // PDFium follows two references from the catalogue. After a third, it opens the file without pages.
  it.each([
    ['6 0 R', "PDFium counts it as page 1 and can't load it."],
    ['7 0 R', 'so PDFium may not load a page here.'],
  ])('goes by how many references lead to it, starting at %s', async (pages, effect) => {
    const { bytes } = classicPdf([
      [1, `<< /Type /Catalog /Pages ${pages} >>`],
      [2, '<< /Type /Pages >>'],
      [6, '2 0 R'],
      [7, '6 0 R'],
    ]);

    expect((await inspect(bytes)).evidence[0]).toContain(effect);
  });
});

describe('a page written directly in an array that a loop leads back to', () => {
  const loop = async (count: number, pages: number) => {
    const inline = Array.from({ length: pages }, () => {
      return '<< /Type /Page /MediaBox [0 0 211 400] >>';
    });
    const { document, notes } = await inspect(
      treePdf(`<< /Count ${count} /Kids 14 0 R >>`, [
        [6, '<< /Kids 14 0 R >>'],
        [14, `[6 0 R ${inline.join(' ')}]`],
      ])
    );

    return {
      leftOut: /Pages leaves out (.+)\.$/m.exec(document.warnings.join('\n'))?.[1],
      note: notes.find((text) => {
        return text.includes('past the page count');
      }),
      pages: document.pages,
    };
  };

  it('says a repeat is left out, and adds no note to Actions', async () => {
    expect(await loop(1, 1)).toEqual({ leftOut: 'a repeat of 14 0 [1]', note: undefined, pages: ['14 0 [1]'] });
    expect(await loop(3, 2)).toEqual({
      leftOut: 'a repeat of 14 0 [2]',
      note: undefined,
      pages: ['14 0 [1]', '14 0 [2]', '14 0 [1]'],
    });
  });

  it('names the page that is not listed at all', async () => {
    expect(await loop(1, 2)).toEqual({
      leftOut: '14 0 [2]',
      note: 'At least one page in the page tree (14 0 [2]) is past the page count, so Pages leaves it out and its actions are not listed.',
      pages: ['14 0 [1]'],
    });
  });

  it('takes object numbers that share an offset for different arrays', async () => {
    const { document } = await inspect(
      treePdf(
        '<< /Type /Pages /Count 1 /Kids [6 0 R 7 0 R] >>',
        [
          [6, '<< /Kids 14 0 R >>'],
          [7, '<< /Kids 15 0 R >>'],
          [14, '[<< /MediaBox [0 0 211 400] >>]'],
        ],
        { sameOffset: new Map([[15, 14]]) }
      )
    );

    expect(document.pages).toEqual(['14 0 [0]']);
    expect(document.uncountedPage).toBe('15 0 [0]');
    expect(document.warnings.join()).toContain('Pages leaves out 15 0 [0].');
  });
});

describe('Actions notes every /Type /Page dictionary with /Kids that Issues names', () => {
  const one = (id: string) => {
    return `A dictionary with /Type /Page and /Kids in ${id} obj is not listed as a page, so its actions are not listed.`;
  };

  it('nested deeper than the values the inspector shows', async () => {
    const nested = `${'<< /Type /Pages /Kids ['.repeat(35)}${SCRIPT_NODE}${'] >>'.repeat(35)}`;
    const { document, notes } = await inspect(treePdf(`<< /Type /Pages /Kids [3 0 R ${nested}] >>`));

    expect(document.warnings.join()).toContain('this /Type /Page object has /Kids');
    expect(notes).toEqual([one('2 0')]);
  });

  it('after more entries than the inspector shows of one array', async () => {
    const { notes } = await inspect(treePdf(`<< /Type /Pages /Kids [3 0 R ${'null '.repeat(250_000)} ${SCRIPT_NODE}] >>`));

    expect(notes).toEqual([one('2 0')]);
  });

  it('when the walk stops at its limit before it reaches them all', async () => {
    const { notes } = await inspect(
      treePdf(`<< /Type /Pages /Kids [3 0 R ${SCRIPT_NODE} 6 0 R ${SCRIPT_NODE}] >>`, [
        [6, `<< /Type /Pages /Kids [${'null '.repeat(1_000_000)}] >>`],
      ])
    );

    expect(notes).toEqual([
      '2 dictionaries with /Type /Page and /Kids, the first in 2 0 obj, are not listed as pages, so their actions are not listed.',
    ]);
  });

  it('under each object number that shares an offset, and outside the page tree', async () => {
    const { document, notes } = await inspect(
      treePdf(
        '<< /Type /Pages /Kids [3 0 R 6 0 R 7 0 R] >>',
        [
          [6, SCRIPT_NODE],
          [8, SCRIPT_NODE],
        ],
        { sameOffset: new Map([[7, 6]]) }
      )
    );

    expect(
      document.warnings.filter((warning) => {
        return warning.includes('this /Type /Page object has /Kids');
      })
    ).toHaveLength(2);
    expect(notes).toEqual([
      '3 dictionaries with /Type /Page and /Kids, the first in 6 0 obj, are not listed as pages, so their actions are not listed.',
    ]);
  });
});
