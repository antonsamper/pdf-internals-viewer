import { describe, expect, it } from 'vitest';

// @ts-expect-error Node ESM fixture generators have no declaration file.
import { xrefSectionsPdf } from '../scripts/fixtures/action-fixtures.mjs';
import { documentActions } from '../src/lib/pdf/document-actions';
import { PdfInspector } from '../src/lib/pdf/inspector';
import { documentIssues } from '../src/lib/pdf/issues';
import {
  MAX_READ_COPY_BYTES,
  MAX_REBUILD_COMPARISONS,
  MAX_REBUILD_SEARCHES,
  MAX_REBUILT_NODE_BYTES,
  MAX_REBUILT_NODES,
} from '../src/lib/pdf/limits';
import { LINEAR_GROWTH, growth } from './growth';

// PDFium (@embedpdf/engine) opened or refused each file here as its test says.

const object = (id: number, body: string, generation = 0) => {
  return `${id} ${generation} obj\n${body}\nendobj\n`;
};

const trailer = (root: string) => {
  return `trailer\n<< /Root ${root} >>\n`;
};

const pages = [
  ['tree', 2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
  ['page', 3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>'],
];
const catalogue = ['catalogue', 1, '<< /Type /Catalog /Pages 2 0 R >>'];
const pageEntries = { 2: 'tree', 3: 'page' };
const STREAM_KEYS = '/Size 60 /W [1 4 2]';
const LARGE_KEYS = '/Size 1000 /W [1 4 2]';

type Sections = object[];

const unloadedStream = { objects: [], stream: { id: 20, keys: '/Size 60 /W [1 4]', rows: { 5: 'tree' } } };

/** Files whose cross-references PDFium rebuilds while it loads them. It can't open one that then has no page. */
const WHILE_LOADING: [string, Sections][] = [
  ['xrefstm-rebuild', [{ objects: [...pages, catalogue], table: { 1: 'catalogue', ...pageEntries } }, unloadedStream]],
  [
    'first-entry',
    [
      { objects: [...pages, catalogue, ['older', 5, 'null', 1]], table: { 1: 'page', ...pageEntries, 5: 'older' } },
      { objects: [['newer', 5, '(newer)']], table: { 1: 'catalogue', 5: 'newer' } },
    ],
  ],
];

const freed: Sections = [
  { objects: [...pages, catalogue], table: { 1: 'freed', ...pageEntries } },
  { objects: [], table: { 1: 'catalogue' } },
];

/** Files whose cross-references PDFium rebuilds because it finds no catalogue. It opens one that then has no page. */
const WITHOUT_CATALOGUE: [string, Sections][] = [
  ['freed-root', freed],
  ['unlisted-root', [{ objects: [...pages, catalogue], table: pageEntries }]],
  ['root', [{ objects: [...pages, catalogue], stream: { id: 20, keys: STREAM_KEYS, rows: { 1: 'catalogue' } }, table: pageEntries }]],
];

const inspectBytes = async (bytes: Uint8Array) => {
  const document = await new PdfInspector().open(bytes, 'pages.pdf');
  const objects = new Map(
    document.objects.map((item) => {
      return [item.id, item];
    })
  );

  return {
    conflicts: document.xrefConflicts,
    issues: documentIssues(document)
      .map(({ title }) => {
        return title;
      })
      .filter((title) => {
        return title.startsWith('Chrome');
      }),
    notes: documentActions(document, objects).notes.join(' '),
    rebuild: document.pdfiumRebuild,
    warnings: document.warnings.join('\n'),
  };
};

const inspect = (sections: Sections, tail = '', encrypt = false) => {
  const { bytes } = xrefSectionsPdf({ encrypt, sections, tail }) as { bytes: Uint8Array };

  return inspectBytes(bytes);
};

/** A file that repeats its last startxref after a long tail, as readers look for it near the end of the file. */
const withLongTail = (sections: Sections, tail: string) => {
  const { bytes } = xrefSectionsPdf({ sections }) as { bytes: Uint8Array };
  const startxref = /startxref\s+\d+\s+%%EOF\s*$/.exec(Buffer.from(bytes).toString('latin1'))?.[0];

  return (xrefSectionsPdf({ sections, tail: `${tail}${startxref}` }) as { bytes: Uint8Array }).bytes;
};

const CANNOT_OPEN = "PDFium finds no page after it rebuilds the cross-references, so it can't open the file.";
const OPENS_EMPTY = 'PDFium finds no page after it rebuilds the cross-references, and opens the file without pages.';
const MAY_FIND_NONE =
  'PDFium may find no page after it rebuilds the cross-references, and may then open the file without pages or not at all.';
const NO_TREE = "but that object doesn't lead to a page tree.";
const NO_PAGE = 'but the page tree it leads to has no page.';

/** What can follow the file, and why the catalogue PDFium then takes gives no page. */
const TAILS: [string, string, string][] = [
  [
    'the last trailer names a page tree node',
    trailer('2 0 R'),
    `The last trailer in the file names object 2 0 as the catalogue, ${NO_TREE}`,
  ],
  [
    'the last trailer names an empty dictionary',
    object(9, '<< >>') + trailer('9 0 R'),
    `The last trailer in the file names object 9 0 as the catalogue, ${NO_TREE}`,
  ],
  ['the last copy of the page tree is a number', object(2, '42', 5), `The catalogue is object 1 0, ${NO_TREE}`],
  ['the last copy of the page tree is null', object(2, 'null', 5), `The catalogue is object 1 0, ${NO_TREE}`],
  ['the last copy of the page tree lists no page', object(2, '<< /Type /Pages /Kids [] >>', 5), `The catalogue is object 1 0, ${NO_PAGE}`],
];

describe.each(WHILE_LOADING)('a file PDFium rebuilds while it loads it (%s)', (reason, sections) => {
  it.each(TAILS)('cannot be opened when %s', async (_, tail, why) => {
    const { issues, notes, rebuild, warnings } = await inspect(sections, tail);

    expect(rebuild).toMatchObject({ noPage: 'unopened', reason });
    expect(rebuild).not.toHaveProperty('limited');
    expect(issues).toContain('Chrome finds no pages');
    expect(warnings).toContain(`PDFium rebuild: ${CANNOT_OPEN}`);
    expect(warnings).toContain(why);
    expect(warnings).not.toContain('after the rebuild, PDFium reads object');
    expect(notes).toContain("It then finds no page, so it can't open the file.");
  });
});

describe.each(WITHOUT_CATALOGUE)('a file PDFium rebuilds because it finds no catalogue (%s)', (reason, sections) => {
  it.each(TAILS)('is opened without pages when %s', async (_, tail, why) => {
    const { issues, notes, rebuild, warnings } = await inspect(sections, tail);

    expect(rebuild).toMatchObject({ noPage: 'empty', reason });
    expect(issues).toContain('Chrome finds no pages');
    expect(warnings).toContain(`PDFium rebuild: ${OPENS_EMPTY}`);
    expect(warnings).toContain(why);
    expect(warnings).not.toContain("can't open the file");
    expect(notes).toContain('It then finds no page, and opens the file without pages.');
  });
});

describe.each([...WHILE_LOADING, ...WITHOUT_CATALOGUE])('a page PDFium finds after a rebuild (%s)', (_, sections) => {
  it.each([
    ['nothing follows the file', ''],
    [
      'the last trailer names another catalogue',
      object(9, '<< /Type /Catalog /Pages 10 0 R >>') + object(10, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>') + trailer('9 0 R'),
    ],
    // PDFium counts the page without reading its /Kids.
    ['the page is missing but /Count gives one', object(2, '<< /Type /Pages /Kids [88 0 R] /Count 1 >>', 5)],
    ['the last copy of the page tree is a reference to another', object(2, '10 0 R', 5) + object(10, '<< /Kids [3 0 R] /Count 1 >>')],
  ])('leaves no warning about pages when %s', async (__, tail) => {
    const { issues, rebuild } = await inspect(sections, tail);

    expect(['empty', 'unopened']).not.toContain(rebuild?.noPage);
    expect(issues).not.toContain('Chrome finds no pages');
  });
});

it('lists only the objects PDFium reads on the way when it cannot open the file', async () => {
  const [, [, sections]] = WHILE_LOADING;
  const { rebuild } = await inspect(sections, object(2, '42', 5) + object(5, '(last)', 5));

  expect(rebuild).toEqual({ count: 1, ids: ['2 0'], noPage: 'unopened', reason: 'first-entry' });
});

it('says for cross-reference conflicts that PDFium cannot open the file', async () => {
  const { conflicts } = await inspect(
    [
      { objects: [...pages, catalogue, ['listed', 5, '(table)']], table: { 1: 'catalogue', ...pageEntries } },
      {
        objects: [['other', 5, '(stream)']],
        stream: { id: 20, keys: STREAM_KEYS, rows: { 5: 'other' } },
        table: { 5: 'listed' },
      },
      { ...unloadedStream, stream: { ...unloadedStream.stream, id: 21 } },
    ],
    object(2, '42', 5)
  );

  expect(conflicts).toMatchObject({ pdfium: 'unopened' });
});

it('counts no page that is packed at an index which holds another number in the last copy of its object stream', async () => {
  // PDFium opens the file without pages.
  const { rebuild } = await inspect(
    [
      {
        objects: [catalogue, ['tree', 2, '<< /Type /Pages /Kids [4 0 R] >>'], ['old', 30, [[4, '<< >>']]]],
        stream: { id: 20, keys: STREAM_KEYS, rows: { 4: 'old.4', 30: 'old' } },
        table: { 1: 'catalogue', 2: 'tree' },
      },
      { objects: [['new', 30, [[9, '<< >>']]]], stream: { id: 21, keys: STREAM_KEYS, rows: { 9: 'new.9', 30: 'new' } } },
    ],
    object(2, '<< /Type /Pages /Kids [4 0 R] /Lang (en) >>', 5)
  );

  expect(rebuild).toMatchObject({ limited: true });
});

it('says only that PDFium finds no page in Actions when it reads no other copy', async () => {
  const empty = ['tree', 2, '<< /Type /Pages /Kids [] >>'];
  const { notes, rebuild } = await inspect([
    { objects: [empty, catalogue], table: { 1: 'freed', 2: 'tree' } },
    { objects: [], table: { 1: 'catalogue' } },
  ]);

  expect(rebuild).toEqual({ count: 0, ids: [], noPage: 'empty', reason: 'freed-root' });
  expect(notes).toContain('It then finds no page, and opens the file without pages.');
  expect(notes).not.toContain('actions that are not listed');
  expect(notes).not.toContain('offsets');
});

it('leaves no doubt about a large page tree that both read when only the catalogue differs', async () => {
  const kids = Array.from({ length: MAX_REBUILT_NODE_BYTES / 6 }, () => {
    return '3 0 R';
  });
  const large = ['tree', 2, `<< /Type /Pages /Kids [${kids.join(' ')}] >>`];
  const { rebuild } = await inspect(
    [{ objects: [large, pages[1], catalogue], table: { 1: 'freed', ...pageEntries } }, freed[1]],
    object(1, '<< /Type /Catalog /Pages 2 0 R /Lang (en) >>')
  );

  expect(rebuild).toEqual({ catalogue: '1 0', count: 0, ids: [], reason: 'freed-root' });
});

it.each([
  ['the last trailer names it', `${object(9, '<< >>', 5)}${trailer('9 0 R')}`, 'The last trailer in the file names object 9 0'],
  ['the cross-references list it', object(1, '<< /Type /Catalog >>', 5), 'The catalogue is object 1 0'],
])('names the catalogue by its reference, not the generation of the copy PDFium reads, when %s', async (_, tail, text) => {
  const { warnings } = await inspect(freed, tail);

  expect(warnings).toContain(text);
});

it('leaves no doubt when a rebuild keeps a large page tree packed in an object stream', async () => {
  // PDFium opens the file with its page.
  const nodes = [
    ...Array.from({ length: 3 * MAX_REBUILT_NODES }, (_, index) => {
      return [100 + index, '<< /Type /Pages /Kids [] >>'];
    }),
    [99, pages[1][2]],
  ];
  const kids = nodes.map(([id]) => {
    return `${id} 0 R`;
  });
  const rows = Object.fromEntries(
    nodes.map(([id]) => {
      return [id, `nodes.${id}`];
    })
  );
  const { rebuild } = await inspect([
    { objects: [catalogue, ['tree', 2, `<< /Type /Pages /Kids [${kids.join(' ')}] >>`]], table: { 1: 'freed', 2: 'tree' } },
    { objects: [['nodes', 30, nodes]], stream: { id: 20, keys: LARGE_KEYS, rows }, table: { 30: 'nodes' } },
    { objects: [], table: { 1: 'catalogue' } },
  ]);

  expect(rebuild).toBeUndefined();
});

it('says a listed page tree node may be an identical copy past the comparison limit', async () => {
  const none = '<< /Type /Pages /Kids [] >>';
  const many = Array.from({ length: MAX_REBUILD_COMPARISONS + 1 }, (_, index) => {
    return [`object ${index}`, 100 + index, '1'];
  });
  const last = 100 + many.length;
  const root = `<< /Type /Catalog /Pages ${last} 0 R >>`;
  const objects = [...many, ['tree', last, none]];
  const table = Object.fromEntries(
    objects.map(([name, id]) => {
      return [id, name];
    })
  );
  const sections = [
    { objects: [['catalogue', 1, root], ['older', 5, 'null', 1], ...objects], table: { 1: 'tree', 5: 'older', ...table } },
    { objects: [['newer', 5, '(newer)']], table: { 1: 'catalogue', 5: 'newer' } },
  ];
  const copies = objects.map(([, id, body]) => {
    return object(Number(id), String(body));
  });
  const { rebuild } = await inspectBytes(withLongTail(sections, copies.join('')));

  expect(rebuild).toMatchObject({ ids: [`${last} 0`], limited: true, noPage: 'unopened' });
});

it('gives the first entry as the cause when it leads to another object, whatever the entry for the catalogue is', async () => {
  // PDFium can't open the file.
  const { notes, rebuild, warnings } = await inspect(
    [
      { objects: [...pages, catalogue, ['other', 7, '7']], table: { 1: 'freed', 2: 'other', 3: 'page' } },
      { objects: [], table: { 1: 'catalogue', 2: 'tree' } },
    ],
    object(2, '42', 5)
  );

  expect(rebuild).toMatchObject({ noPage: 'unopened', reason: 'first-entry' });
  expect(`${notes} ${warnings}`).not.toContain('marks the catalogue free');
});

describe('a page tree with an object that is itself a reference', () => {
  const tree = '<< /Type /Pages /Kids [3 0 R] /Count 1 >>';

  it.each([...WHILE_LOADING, ...WITHOUT_CATALOGUE])('leaves no doubt when that is its root (%s)', async (_, sections) => {
    // PDFium opens the file with its page.
    const { rebuild } = await inspect(sections, object(2, '10 0 R', 5) + object(10, tree, 5));

    expect(rebuild).not.toHaveProperty('noPage');
    expect(rebuild).not.toHaveProperty('limited');
  });

  it.each([
    ['a page', object(2, '<< /Type /Pages /Kids [10 0 R] >>', 5) + object(10, '3 0 R', 5)],
    ['the count', object(2, '<< /Type /Pages /Kids [] /Count 10 0 R >>', 5) + object(10, '11 0 R', 5) + object(11, '1', 5)],
  ])('makes the check incomplete when that gives %s', async (_, tail) => {
    // PDFium finds no page in either file.
    const { rebuild } = await inspect(freed, tail);

    expect(rebuild).toMatchObject({ limited: true });
  });
});

it('stops comparing the copies PDFium had read when many entries lead into one run of whitespace', async () => {
  const count = 6;
  const ids = Array.from({ length: count }, (_, index) => {
    return 30 + index;
  });
  const nodes = ids.map((id) => {
    return [`node ${id}`, id, '<< /Type /Pages /Kids [] >>'];
  });
  const kids = ids.map((id) => {
    return `${id} 0 R`;
  });
  // With as many right offsets, the inspector doesn't scan the file because most are wrong.
  const others = ids.map((id) => {
    return [`other ${id}`, id + 20, '(other)'];
  });
  const table = Object.fromEntries(
    [...nodes, ...others].map(([name, id]) => {
      return [id, name];
    })
  );

  const build = (run = 0, skipped = 0, page = 0) => {
    // Only the skipped stream gives the page and these offsets.
    const rows = [...ids, 3].map((id, index) => {
      const at = id === 3 ? page : run + index;

      return String.fromCharCode(1, 0, (at >> 16) & 0xff, (at >> 8) & 0xff, at & 0xff, 0, 0);
    });
    const body = `<< /Type /XRef ${STREAM_KEYS} /Index [${ids[0]} ${count} 3 1] /Length ${(count + 1) * 7} >>\nstream\n${rows.join('')}\nendstream`;

    return [
      {
        objects: [['tree', 2, `<< /Type /Pages /Kids [${kids.join(' ')} 3 0 R] >>`], catalogue, ...nodes, ...others],
        table: { 1: 'catalogue', 2: 'tree', ...table },
      },
      {
        format: 'stream',
        objects: [pages[1], ['run', 40, `(${' '.repeat(2 * MAX_READ_COPY_BYTES)})`], ['skipped', 20, body]],
        stream: { id: 21, keys: STREAM_KEYS, rows: { 40: 'run' } },
        xrefStm: skipped,
      },
    ];
  };

  const { offsets } = xrefSectionsPdf({ sections: build() }) as { offsets: Record<string, number> };
  const { rebuild } = await inspect(build(offsets.run + 20, offsets.skipped, offsets.page));

  expect(rebuild).toMatchObject({ limited: true, reason: 'pages' });
});

describe('a page PDFium looks for through older entries', () => {
  const none = '<< /Type /Pages /Kids [] >>';
  const kid = ['tree', 2, '<< /Type /Pages /Kids [4 0 R] >>'];
  const oldPages = { objects: [...pages, catalogue], table: { 1: 'catalogue', ...pageEntries } };

  /** Adds newer objects that PDFium doesn't see, as it ignores the /XRefStm in the dictionary of a cross-reference stream. */
  const inspectHidden = async (sections: Sections, objects: unknown[], entries: Record<number, string>, tail = '') => {
    const build = (offsets: Record<string, number> = {}) => {
      const rows = Object.values(entries).map((name) => {
        const at = offsets[name] ?? 0;

        return String.fromCharCode(1, 0, (at >> 16) & 0xff, (at >> 8) & 0xff, at & 0xff, 0, 0);
      });
      const index = Object.keys(entries).map((id) => {
        return `${id} 1`;
      });
      const body = `<< /Type /XRef ${STREAM_KEYS} /Index [${index.join(' ')}] /Length ${rows.length * 7} >>\nstream\n${rows.join('')}\nendstream`;

      return [
        ...sections,
        {
          format: 'stream',
          objects: [...objects, ['hidden', 22, body]],
          stream: { id: 23, keys: LARGE_KEYS, rows: { 40: 'hidden' } },
          xrefStm: offsets.hidden ?? 0,
        },
      ];
    };

    const { offsets } = xrefSectionsPdf({ sections: build() }) as { offsets: Record<string, number> };

    return inspect(build(offsets), tail);
  };

  const packed = (body: string, id: number) => {
    return {
      objects: [
        [
          'older',
          30,
          [
            [id, body],
            [5, '(older)'],
          ],
        ],
      ],
      stream: { id: 20, keys: STREAM_KEYS, rows: { 5: 'older.5', [id]: `older.${id}` } },
      table: { 30: 'older' },
    };
  };

  // PDFium opens every file here without pages.
  it.each<[string, Sections, unknown[], Record<number, string>]>([
    [
      'the page tree is a reference in the older copy',
      [
        {
          objects: [...pages.slice(1), catalogue, ['older', 2, '6 0 R'], ['empty', 6, none]],
          table: { 1: 'catalogue', 2: 'older', 3: 'page', 6: 'empty' },
        },
      ],
      [pages[0]],
      { 2: 'tree' },
    ],
    [
      'a kid is a reference in the older copy',
      [
        {
          objects: [...pages.slice(1), catalogue, kid, ['older', 4, '6 0 R'], ['empty', 6, none]],
          table: { 1: 'catalogue', 2: 'tree', 3: 'page', 4: 'older', 6: 'empty' },
        },
      ],
      [['newer', 4, pages[1][2]]],
      { 4: 'newer' },
    ],
  ])('makes the check incomplete when %s', async (_, sections, objects, entries) => {
    const { rebuild } = await inspectHidden(sections, objects, entries);

    expect(rebuild).toMatchObject({ limited: true, reason: 'pages' });
  });

  it('is not found when the page tree is in an older copy of its object stream', async () => {
    const members = [
      [2, pages[0][2]],
      [5, '(newer)'],
    ];
    const { rebuild } = await inspectHidden(
      [{ objects: [...pages.slice(1), catalogue], table: { 1: 'catalogue', 3: 'page' } }, packed(none, 2)],
      [['newer', 30, members]],
      { 30: 'newer' }
    );

    expect(rebuild).toEqual({ count: 1, ids: ['2 0'], noPage: 'empty', reason: 'pages' });
  });

  it('is not found when a page tree with a higher generation leads to an older kid', async () => {
    const older = {
      objects: [...pages.slice(1), catalogue, ['kept', 2, kid[2], 1], ['older', 4, none]],
      table: { 1: 'catalogue', 2: 'kept', 3: 'page', 4: 'older' },
    };
    const { rebuild } = await inspectHidden([older, { objects: [pages[0]], table: { 2: 'tree' } }], [['newer', 4, pages[1][2]]], {
      4: 'newer',
    });

    expect(rebuild).toEqual({ count: 2, ids: ['2 0', '4 0'], noPage: 'empty', reason: 'generation-pages' });
  });

  it('is the reason for the rebuild when PDFium had read an older catalogue', async () => {
    const older = {
      objects: [...pages, ['older', 1, '<< /Type /Catalog /Pages 77 0 R >>']],
      table: { 1: 'older', ...pageEntries },
    };
    const { rebuild, warnings } = await inspectHidden([older], [['newer', 1, catalogue[2]]], { 1: 'newer' });

    expect(rebuild).toEqual({ catalogue: '1 0', count: 0, ids: [], noPage: 'empty', reason: 'pages' });
    expect(warnings).not.toContain("can't find the catalogue");
  });

  it.each([
    ['the last one', ''],
    ['not the last one', object(1, catalogue[2] as string, 5)],
  ])('says that PDFium cannot open the file when the older catalogue is not a dictionary and the newer is %s', async (_, tail) => {
    const older = { objects: [...pages, ['older', 1, '42']], table: { 1: 'older', ...pageEntries } };
    const { rebuild } = await inspectHidden([older], [['newer', 1, catalogue[2]]], { 1: 'newer' }, tail);

    expect(rebuild).toEqual({ catalogue: '1 0', count: 0, ids: [], reason: 'generation-root', unusableCatalogue: 'certain' });
  });

  it('makes the check incomplete when a kid that is a reference has a later copy', async () => {
    // PDFium keeps the reference it had read.
    const { rebuild } = await inspectHidden(
      [
        {
          objects: [catalogue, ['tree', 2, '<< /Type /Pages /Kids [4 0 R 3 0 R] >>'], ['kid', 4, '6 0 R'], ['empty', 6, none]],
          table: { 1: 'catalogue', 2: 'tree', 4: 'kid', 6: 'empty' },
        },
      ],
      [pages[1]],
      { 3: 'page' },
      object(4, none, 5)
    );

    expect(rebuild).toMatchObject({ ids: ['4 0'], limited: true });
  });

  it('leaves no doubt when many packed page tree nodes are the ones the inspector reads', async () => {
    // PDFium finds no page 3 at first, and does after the rebuild.
    const nodes = Array.from({ length: MAX_REBUILT_NODES + 1 }, (_, index) => {
      return [100 + index, none];
    });
    const kids = nodes.map(([id]) => {
      return `${id} 0 R`;
    });
    const rows = Object.fromEntries(
      nodes.map(([id]) => {
        return [id, `nodes.${id}`];
      })
    );
    const { rebuild } = await inspectHidden(
      [
        {
          objects: [catalogue, ['tree', 2, `<< /Type /Pages /Kids [${kids.join(' ')} 3 0 R] >>`]],
          table: { 1: 'catalogue', 2: 'tree' },
        },
        { objects: [['nodes', 30, nodes]], stream: { id: 20, keys: LARGE_KEYS, rows }, table: { 30: 'nodes' } },
      ],
      [pages[1]],
      { 3: 'page' }
    );

    expect(rebuild).toBeUndefined();
  });

  it('is looked for in linear time in a file with many entries and missing kids', async () => {
    const entries = 32_000;

    const build = (count: number) => {
      const kids = Array.from({ length: (count / entries) * (MAX_REBUILT_NODES - 10) }, (_, index) => {
        return `${200_000 + index} 0 R`;
      });
      const many = Array.from({ length: count }, (_, index) => {
        return [`object ${index}`, 1000 + index, '1'];
      });
      const table = Object.fromEntries(
        many.map(([name, id]) => {
          return [id, name];
        })
      );
      const sections = [
        { objects: [...oldPages.objects, ...many], table: { ...table, ...oldPages.table, 1: 'freed' } },
        { objects: [], table: { 1: 'catalogue' } },
      ];

      return withLongTail(sections, object(2, `<< /Type /Pages /Kids [${kids.join(' ')}] >>`, 5));
    };

    const open = async (bytes: Uint8Array) => {
      const document = await new PdfInspector().open(bytes, 'pages.pdf');

      expect(document.pdfiumRebuild).toMatchObject({ noPage: 'empty', reason: 'freed-root' });
    };

    expect(await growth(entries, build, open)).toBeLessThan(LINEAR_GROWTH);
  });
});

it('still says PDFium may run other actions when it may find a page through a catalogue it kept', async () => {
  const { notes, rebuild } = await inspect([
    { objects: [...pages, catalogue], table: { 1: 'catalogue', ...pageEntries } },
    {
      objects: [
        ['later', 1, '<< /Type /Catalog /Pages 6 0 R >>'],
        ['empty', 6, '<< /Type /Pages /Kids [] >>'],
      ],
      stream: { id: 20, keys: '/Size 60 /W 1 0 R', rows: {} },
      table: { 1: 'later', 6: 'empty' },
    },
  ]);

  expect(rebuild).toMatchObject({ keptCopy: 1, noPage: 'possible' });
  expect(notes).toContain('PDFium may run actions that are not listed');
  expect(notes).not.toContain('offsets');
});

it('says the check is incomplete when PDFium keeps the object stream it read the catalogue from', async () => {
  // PDFium finds no page 12, which is only in the last copy of the stream, and opens the file without pages.
  const packed = '12 0 8 29 << /Type /Page /MediaBox [0 0 9 9] >> 7';
  const later = `<< /Type /ObjStm /N 2 /First 10 /Length ${packed.length} >>\nstream\n${packed}\nendstream`;
  const { rebuild } = await inspect(
    [
      { objects: pages, stream: { id: 20, keys: STREAM_KEYS, rows: { 2: 'tree' } }, table: { 3: 'page' } },
      {
        objects: [
          [
            'packed',
            30,
            [
              [1, '<< /Type /Catalog /Pages 2 0 R >>'],
              [8, '7'],
            ],
          ],
        ],
        stream: { id: 21, keys: STREAM_KEYS, rows: { 1: 'packed.1', 8: 'packed.8' } },
        table: { 30: 'packed' },
      },
    ],
    object(2, '<< /Type /Pages /Kids [12 0 R] >>', 5) + object(30, later)
  );

  expect(rebuild).toMatchObject({ limited: true });
});

describe('a file PDFium may find no page in', () => {
  const [[, sections]] = WHILE_LOADING;

  const inspectLong = (tail: string) => {
    return inspectBytes(withLongTail(sections, tail));
  };

  it('is not said for certain to be one it cannot open when encrypted', async () => {
    const { issues, notes, rebuild, warnings } = await inspect(sections, object(2, '42', 5), true);

    expect(rebuild).toMatchObject({ limited: true, noPage: 'possible' });
    expect(issues).toContain('Chrome may find no pages');
    expect(warnings).toContain(`PDFium rebuild: ${MAY_FIND_NONE}`);
    expect(notes).toContain('It may then find no page, and open the file without pages or not at all.');
  });

  it('is not said for certain to be one it cannot open when its syntax is unusual', async () => {
    const { rebuild } = await inspect(sections, `${object(2, '42', 5)}+${object(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', 5)}`);

    expect(rebuild).toMatchObject({ limited: true });
    expect(rebuild).not.toHaveProperty('noPage', 'unopened');
  });

  it.each([
    ['a page tree node', 2, '/Type /Pages /Kids []'],
    ['the catalogue', 1, '/Type /Catalog /Pages 88 0 R'],
  ])('is only said to have an incomplete check when %s is too large to read', async (_, id, entries) => {
    const large = `<< ${entries} /Names [ ${'(name) '.repeat(MAX_REBUILT_NODE_BYTES / 7)}] >>`;
    const { rebuild, warnings } = await inspectLong(object(id, large, 5));

    expect(rebuild).toMatchObject({ limited: true });
    expect(rebuild).not.toHaveProperty('noPage');
    expect(warnings).toContain('could not read the catalogue or a page tree node the way PDFium does');
  });

  it('is not said to be one when a large catalogue is the copy the inspector uses', async () => {
    const large = `<< /Type /Catalog /Pages 2 0 R /Names [ ${'(name) '.repeat(MAX_REBUILT_NODE_BYTES / 7)}] >>`;
    const { rebuild } = await inspect([
      { objects: [...pages, ['catalogue', 1, large]], table: { 1: 'catalogue', ...pageEntries } },
      unloadedStream,
    ]);

    expect(rebuild).toBeUndefined();
  });

  it('is only said to have an incomplete check when the page tree has too many nodes', async () => {
    const nodes = (count: number) => {
      const ids = Array.from({ length: count }, (_, index) => {
        return 100 + index;
      });
      const kids = ids.map((id) => {
        return `${id} 0 R`;
      });
      const empty = ids.map((id) => {
        return object(id, '<< /Type /Pages /Kids [] >>');
      });

      return inspectLong(object(2, `<< /Type /Pages /Kids [${kids.join(' ')}] >>`, 5) + empty.join(''));
    };

    // The catalogue and the page tree root count too.
    const [read, unread] = await Promise.all([nodes(MAX_REBUILT_NODES - 2), nodes(MAX_REBUILT_NODES - 1)]);

    expect(read.rebuild).toMatchObject({ noPage: 'unopened' });
    expect(unread.rebuild).toMatchObject({ limited: true });
    expect(unread.rebuild).not.toHaveProperty('noPage');
  });

  it('is only said to have an incomplete check when the path to a page needs too many searches', async () => {
    const chain = (length: number) => {
      const nodes = Array.from({ length }, (_, index) => {
        return object(30 + index, `<< /Type /Pages /Kids [${31 + index} 0 R] >>`);
      }).join('');

      return inspect(sections, object(2, '<< /Type /Pages /Kids [30 0 R] >>', 5) + nodes);
    };

    const [short, long] = await Promise.all([chain(MAX_REBUILD_SEARCHES - 1), chain(MAX_REBUILD_SEARCHES + 1)]);

    expect(short.rebuild).toMatchObject({ noPage: 'unopened' });
    expect(long.rebuild).toMatchObject({ limited: true });
    expect(long.rebuild).not.toHaveProperty('noPage');
  });
});
