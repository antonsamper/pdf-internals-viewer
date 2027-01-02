import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';

// @ts-expect-error Node ESM fixture generators have no declaration file.
import { xrefSectionsPdf } from '../scripts/fixtures/action-fixtures.mjs';
import { documentActions } from '../src/lib/pdf/document-actions';
import { PdfInspector } from '../src/lib/pdf/inspector';
import { documentIssues } from '../src/lib/pdf/issues';

// PDFium (@embedpdf/engine) opened or refused each file here as its test says. Where it opens one, the page size it reports
// says which catalogue it reads.

const USABLE = '<< /Type /Catalog /Pages 2 0 R >>';
const STREAM_KEYS = '/Size 60 /W [1 4 2]';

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
const catalogue = ['catalogue', 1, USABLE];
const pageEntries = { 2: 'tree', 3: 'page' };

type Sections = object[];

const freed: Sections = [
  { objects: [...pages, catalogue], table: { 1: 'freed', ...pageEntries } },
  { objects: [], table: { 1: 'catalogue' } },
];

const outranked = (body: string): Sections => {
  return [
    { objects: [['kept', 1, body, 1], ...pages], table: { 1: 'kept', ...pageEntries } },
    { objects: [catalogue], table: { 1: 'catalogue' } },
  ];
};

/** Files whose cross-references PDFium rebuilds without having read a catalogue, by the reason the check gives. */
const REBUILDS: [string, Sections][] = [
  ['freed-root', freed],
  [
    'first-entry',
    [
      { objects: [...pages, catalogue, ['older', 5, 'null', 1]], table: { 1: 'page', ...pageEntries, 5: 'older' } },
      { objects: [['newer', 5, '(newer)']], table: { 1: 'catalogue', 5: 'newer' } },
    ],
  ],
  [
    'generation-rebuild',
    [
      { objects: [...pages, catalogue, ['elsewhere', 8, '42', 1]], table: { 1: 'catalogue', ...pageEntries } },
      { objects: [], table: { 1: 'elsewhere' } },
      { objects: [], table: { 1: 'catalogue' } },
    ],
  ],
  [
    'unparsed-rebuild',
    [
      { objects: [...pages, catalogue], table: { 1: 'catalogue', ...pageEntries } },
      { objects: [], stream: { id: 21, keys: '/W [1 4 2]', rows: { 1: 'freed' } } },
    ],
  ],
  ['unlisted-root', [{ objects: [...pages, catalogue], table: pageEntries }]],
  ['root', [{ objects: [...pages, catalogue], stream: { id: 20, keys: STREAM_KEYS, rows: { 1: 'catalogue' } }, table: pageEntries }]],
  [
    'xrefstm-rebuild',
    [
      { objects: [...pages, catalogue], table: { 1: 'catalogue', ...pageEntries } },
      { objects: [], stream: { id: 20, keys: '/Size 60 /W [1 4]', rows: { 5: 'tree' } } },
    ],
  ],
];

/** A file whose newest copy of an object is only in an `/XRefStm` stream PDFium skips. PDFium reads the one in `objects`. */
const skippedObject = (id: number, newest: string, objects: (number | string)[][]): Sections => {
  const build = (newestAt = 0, streamAt = 0) => {
    const row = String.fromCharCode(1, 0, 0, newestAt >> 8, newestAt & 0xff, 0, 0);
    const body = `<< /Type /XRef ${STREAM_KEYS} /Index [${id} 1] /Length ${row.length} >>\nstream\n${row}\nendstream`;
    const table = objects.map(([key, objectNumber]) => {
      return [objectNumber, key];
    });

    return [
      { objects, table: Object.fromEntries(table) },
      {
        format: 'stream',
        objects: [
          ['newest', id, newest],
          ['skipped', 20, body],
        ],
        stream: { id: 21, keys: STREAM_KEYS, rows: { 5: 'freed' } },
        xrefStm: streamAt,
      },
    ];
  };

  const { offsets } = xrefSectionsPdf({ sections: build() }) as { offsets: Record<string, number> };

  return build(offsets.newest, offsets.skipped);
};

/**
 * A file whose newest catalogue is only in an `/XRefStm` stream PDFium skips. PDFium reads the older one, which gives no page, and
 * then rebuilds the cross-references. `target` is an object 9 the older one may refer to.
 */
const skippedCatalogue = (older: string, target?: string): Sections => {
  return skippedObject(1, USABLE, [...pages, ['older', 1, older], ...(target ? [['target', 9, target]] : [])]);
};

/** A file PDFium rebuilds because it skips the entry for the page tree, after it read the catalogue. */
const withoutPages: Sections = [
  {
    objects: [...pages, catalogue],
    stream: { id: 20, keys: STREAM_KEYS, rows: { 2: 'tree' } },
    table: { 1: 'catalogue', 3: 'page' },
  },
];

/** The same, but PDFium had also read the page tree root, as it skips the entry for the page. */
const withoutPage: Sections = [
  {
    objects: [['tree', 2, '<< /Type /Pages /Kids [3 0 R] >>'], pages[1], catalogue],
    stream: { id: 20, keys: STREAM_KEYS, rows: { 3: 'page' } },
    table: { 1: 'catalogue', 2: 'tree' },
  },
];

/** An object stream to append, with the numbers and bodies of its objects. */
const packedTail = (id: number, objects: (number | string)[][]) => {
  let header = '';
  let data = '';

  for (const [number, body] of objects) {
    header += `${number} ${data.length} `;
    data += `${body} `;
  }

  return object(
    id,
    `<< /Type /ObjStm /N ${objects.length} /First ${header.length} /Length ${header.length + data.length} >>\nstream\n${header}${data}\nendstream`
  );
};

const inspect = async (sections: Sections, tail = '', encrypt = false) => {
  const { bytes, offsets } = xrefSectionsPdf({ encrypt, sections, tail }) as { bytes: Uint8Array; offsets: Record<string, number> };
  const document = await new PdfInspector().open(bytes, 'rebuilt.pdf');
  const objects = new Map(
    document.objects.map((item) => {
      return [item.id, item];
    })
  );

  return {
    issues: documentIssues(document).map(({ title }) => {
      return title;
    }),
    notes: documentActions(document, objects).notes.join(' '),
    offsets,
    rebuild: document.pdfiumRebuild,
    tailOffset: Buffer.from(bytes).lastIndexOf(tail, undefined, 'latin1'),
    warnings: document.warnings.join('\n'),
  };
};

const NO_CATALOGUE = 'Chrome finds no usable main record';
const CANNOT_OPEN = "PDFium can't open the file after it rebuilds the cross-references.";
const MAY_NOT_OPEN = 'PDFium may not open the file after it rebuilds the cross-references.';
const INCOMPLETE = 'the check for objects that PDFium reads differently is incomplete';
const pdfiumTitles = (issues: string[]) => {
  return issues.filter((title) => {
    return title.startsWith('Chrome');
  });
};

const LATER_ROOT = 'the file has another /Root that the inspector does not read as the last trailer';

describe.each(REBUILDS)('the copy of the catalogue a rebuild picks (%s)', (reason, sections) => {
  it.each([
    ['a number', object(1, '42', 5)],
    ['null', object(1, 'null', 5)],
    ['empty', object(1, '', 5)],
    ['a number, and the last trailer names it', object(1, '42', 5) + trailer('1 0 R')],
  ])('stops PDFium opening the file when it is %s', async (_, tail) => {
    const { issues, notes, rebuild, tailOffset, warnings } = await inspect(sections, tail);

    expect(rebuild).toMatchObject({ count: 0, reason, unusableAfterRebuild: 'copy', unusableCatalogue: 'certain' });
    expect(rebuild).not.toHaveProperty('limited');
    expect(warnings).toMatch(/Object 1 \d: PDFium can't open the file after it rebuilds the cross-references\./);
    expect(warnings).toContain(`at offset ${tailOffset}, generation 5. That copy isn't a dictionary, so PDFium can't use it`);
    expect(warnings).not.toContain('and reads an unindexed copy of object 1 as the catalogue.');
    expect(pdfiumTitles(issues)).toEqual([NO_CATALOGUE]);
    expect(notes).toContain("It then reads a copy that isn't a dictionary, so PDFium can't open the file.");
  });

  it.each([
    ['a number', object(9, '42')],
    ['no object', ''],
    ['another reference', object(9, '10 0 R') + object(10, USABLE)],
  ])('stops PDFium opening the file when it is a reference to %s', async (_, target) => {
    const { rebuild, warnings } = await inspect(sections, object(1, '9 0 R', 5) + target);

    expect(rebuild).toMatchObject({ unusableAfterRebuild: 'copy', unusableCatalogue: 'certain' });
    expect(warnings).toContain("That copy is a reference that doesn't lead to a dictionary");
  });

  it.each([
    ['a dictionary', object(1, USABLE.replace('>>', '/Lang (en) >>'), 5)],
    ['a reference to a dictionary', object(1, '9 0 R', 5) + object(9, USABLE)],
  ])('is still named when it is %s', async (_, tail) => {
    const { rebuild, tailOffset, warnings } = await inspect(sections, tail);

    expect(rebuild).not.toHaveProperty('unusableCatalogue');
    expect(warnings).toContain(`at offset ${tailOffset}, generation 5`);
    expect(warnings).not.toContain('open the file');
  });
});

const xrefStream = '50 0 obj\n<< /Type /XRef /Size 1 /W [1 1 1] /Index [0 0] /Length 0 /Root 88 0 R';
const objectStream = `12 0 obj\n<< /Type /ObjStm /N 1 /First 4 /Length ${4 + USABLE.length} >>\nstream\n9 0 ${USABLE}\nendstream\nendobj\n`;

it.each([
  ['an array', '40 0 obj [ 1 5 obj 42 ] endobj\n'],
  ['a dictionary', '40 0 obj << /A 1 5 obj 42 >>\nendobj\n'],
  ['another object', '40 0 obj 1 5 obj 42\nendobj\n'],
])('is not certain that PDFium reads a copy of the catalogue inside %s', async (_, tail) => {
  // PDFium passes over the copy and opens each file.
  const { rebuild } = await inspect(freed, tail);

  expect(rebuild).toMatchObject({ limited: true, unusableAfterRebuild: 'copy', unusableCatalogue: 'possible' });
});

it('is not certain about a cross-reference stream after a stream object without endobj', async () => {
  // PDFium doesn't read the second object, so it opens the file.
  const { rebuild } = await inspect(
    withoutPages,
    `${objectStream.replace('endobj\n', '')}${xrefStream.replace('88 0 R', '5')} >>\nstream\n\nendstream\nendobj\n`
  );

  expect(rebuild).toMatchObject({ limited: true, unusableCatalogue: 'possible' });
});

describe.each([...REBUILDS, ['pages', withoutPages] as [string, Sections]])('the last trailer after a rebuild (%s)', (reason, sections) => {
  it.each([
    ['a number', object(9, '42') + trailer('9 0 R'), "names object 9 0 as the catalogue, but that object isn't a dictionary."],
    ['a missing object', trailer('88 0 R'), 'names object 88 0 as the catalogue, but the inspector finds no such object.'],
    [
      'a reference to a number',
      object(9, '10 0 R') + object(10, '42') + trailer('9 0 R'),
      "names object 9 0 as the catalogue, but that object is a reference that doesn't lead to a dictionary.",
    ],
    [
      'a number packed in an object stream',
      object(11, '<< /Type /ObjStm /N 1 /First 4 /Length 6 >>\nstream\n9 0 42\nendstream') + trailer('9 0 R'),
      "names object 9 0 as the catalogue, but that object isn't a dictionary.",
    ],
    ['an inline dictionary', object(9, USABLE) + trailer('9 0 R') + trailer(USABLE), "isn't a reference, so PDFium finds no catalogue."],
    ['null', object(9, USABLE) + trailer('9 0 R') + trailer('null'), "isn't a reference, so PDFium finds no catalogue."],
  ])('stops PDFium opening the file when its /Root is %s', async (_, tail, cause) => {
    const { issues, notes, rebuild, warnings } = await inspect(sections, tail);

    expect(rebuild).toEqual({ count: 0, ids: [], reason, unusableAfterRebuild: 'trailer', unusableCatalogue: 'certain' });
    expect(warnings).toContain(`PDFium rebuild: ${CANNOT_OPEN}`);
    expect(warnings).toContain(cause);
    expect(warnings).not.toContain('PDFium reads object');
    expect(pdfiumTitles(issues)).toEqual([NO_CATALOGUE]);
    expect(notes).toContain("The /Root of the last trailer in the file doesn't lead to a dictionary, so PDFium can't open the file.");
  });

  it('is not certain that PDFium cannot open an encrypted file', async () => {
    // PDFium can't open these files, but it may ask for a password before it looks for the catalogue.
    const { rebuild, warnings } = await inspect(sections, trailer('88 0 R'), true);

    expect(rebuild).toMatchObject({ limited: true, unusableAfterRebuild: 'trailer', unusableCatalogue: 'possible' });
    expect(warnings).toContain('the file is encrypted, so PDFium may ask for a password or stop before it looks for the catalogue');
  });

  it.each([
    ['a dictionary', object(9, USABLE)],
    ['a reference to a dictionary', object(9, '10 0 R') + object(10, USABLE)],
    [
      'a dictionary packed in an object stream',
      object(11, `<< /Type /ObjStm /N 1 /First 4 /Length ${4 + USABLE.length} >>\nstream\n9 0 ${USABLE}\nendstream`),
    ],
  ])('still names an object that is %s', async (_, target) => {
    // A later trailer without /Root changes nothing.
    const { rebuild } = await inspect(sections, `${target}${trailer('9 0 R')}trailer\n<< /Size 60 >>\n`);

    expect(rebuild).toMatchObject({ reason, root: '9 0' });
    expect(rebuild).not.toHaveProperty('unusableCatalogue');
    expect(rebuild).not.toHaveProperty('limited');
  });

  it.each([
    ['names another object', trailer('9 0 R'), '1 0 R'],
    ['names the catalogue the inspector does not', trailer('1 0 R'), '9 0 R'],
    ['has no reference', trailer('9 0 R'), '5'],
    ['has the only reference', trailer('5'), '9 0 R'],
  ])('says the check is incomplete and names no catalogue when a later one in an array %s', async (_, last, later) => {
    const { rebuild, warnings } = await inspect(sections, `${object(9, USABLE)}${last}[ ${trailer(later)}`);

    expect(rebuild).toMatchObject({ limited: true, reason });
    expect(rebuild).not.toHaveProperty('root');
    expect(rebuild).not.toHaveProperty('catalogue');
    expect(rebuild).not.toHaveProperty('unusableCatalogue');
    expect(warnings).toContain(LATER_ROOT);
  });

  // PDFium passes over the later trailer in each file and opens it with object 9.
  it.each([
    ['is the body of an object', `40 0 obj ${trailer('88 0 R')}endobj\n`],
    ['is the body of an object, after a comment', `40 0 obj % note\n${trailer('88 0 R')}endobj\n`],
    ['names an object number PDFium has no room for', trailer('4294967297 0 R')],
    ['never closes', 'trailer\n<< /Root 88 0 R\n'],
    ['is the body of an object with an unusual header', `+40 0 obj ${trailer('88 0 R')}endobj\n`],
    ['is a cross-reference stream whose dictionary never closes', `${xrefStream}\nstream\n\nendstream\nendobj\n`],
    ['is a cross-reference stream cut short', `${xrefStream} >>\nstream\n`],
  ])('says the check is incomplete when a later one %s', async (_, later) => {
    const { rebuild, warnings } = await inspect(sections, `${object(9, USABLE)}${trailer('9 0 R')}${later}`);

    expect(rebuild).toMatchObject({ limited: true, reason });
    expect(rebuild).not.toHaveProperty('root');
    expect(rebuild).not.toHaveProperty('unusableCatalogue');
    expect(warnings).toContain(INCOMPLETE);
  });

  // PDFium reads the later trailer and can't open these files.
  it('is not certain that PDFium cannot open the file when a later one follows the value of an object', async () => {
    const { rebuild } = await inspect(sections, `${object(9, USABLE)}${trailer('9 0 R')}40 0 obj 42 ${trailer('88 0 R')}`);

    expect(rebuild).toMatchObject({ limited: true, reason, unusableAfterRebuild: 'trailer', unusableCatalogue: 'possible' });
  });

  it('says the check is incomplete when a later one names an object number above the highest PDFium keeps', async () => {
    const { rebuild } = await inspect(sections, `${object(9, USABLE)}${trailer('9 0 R')}${trailer('4294967294 0 R')}`);

    expect(rebuild).toMatchObject({ limited: true, reason });
    expect(rebuild).not.toHaveProperty('root');
    expect(rebuild).not.toHaveProperty('unusableCatalogue');
  });

  // PDFium's scan reads the header after `+`, which the inspector's doesn't, and opens each file.
  it.each([
    ['is missing', ''],
    ['is a number', object(9, '42')],
    ['is missing, and an object stream may hold it', '', objectStream],
  ])(
    'says PDFium may not open the file when the object %s and the file may have a later copy',
    async (_, target, later = object(9, USABLE)) => {
      const { rebuild, warnings } = await inspect(sections, `${target}+${later}${trailer('9 0 R')}`);

      expect(rebuild).toMatchObject({ limited: true, unusableAfterRebuild: 'trailer', unusableCatalogue: 'possible' });
      expect(warnings).toContain(MAY_NOT_OPEN);
      expect(warnings).toContain(INCOMPLETE);
    }
  );
});

const OTHER_LANGUAGE = '<< /Type /Catalog /Pages 2 0 R /Lang (en) >>';

it.each([
  ['names the catalogue', '% note >>\n', 'PDFium reads object 9 0 as the catalogue, because the last trailer in the file names it'],
  ['is not certain of the catalogue', '% /Root 1 0 R\n', 'the file has another /Root that the inspector does not read as the last trailer'],
])('%s of a last trailer with the comment %j between its entries', async (_, comment, expected) => {
  const tail = `${object(9, USABLE)}${object(1, OTHER_LANGUAGE)}trailer\n<< /Root 9 0 R ${comment}>>\n`;

  expect((await inspect(freed, tail)).warnings).toContain(expected);
});

it('names no catalogue when the last trailer has unusual syntax and names another object', async () => {
  // PDFium reads the trailer in spite of the comment, and object 9 as the catalogue.
  const tail = `${object(9, USABLE)}${object(1, OTHER_LANGUAGE)}trailer\n<< /Root 9 0 R /X [ % note\n] >>\n`;
  const { rebuild, warnings } = await inspect(freed, tail);

  expect(rebuild).toMatchObject({ limited: true, reason: 'freed-root' });
  expect(rebuild).not.toHaveProperty('catalogue');
  expect(rebuild).not.toHaveProperty('root');
  expect(warnings).not.toContain('PDFium reads a different catalogue');
  expect(warnings).toContain('the last trailer in the file has unusual syntax, so PDFium may pass over it');
});

it('still names another copy of the catalogue when the last trailer has unusual syntax but every trailer names one object', async () => {
  const { rebuild } = await inspect(
    freed,
    `${object(1, '<< /Type /Catalog /Pages 2 0 R /Lang (en) >>')}trailer\n<< /Root 1 0 R /X [ % note\n] >>\n`
  );

  expect(rebuild).toEqual({ catalogue: '1 0', count: 0, ids: [], reason: 'freed-root' });
});

it('says the check is incomplete when a later object replaces the object stream with the last copy of the catalogue', async () => {
  const packed = object(12, `<< /Type /ObjStm /N 1 /First 4 /Length ${4 + USABLE.length} >>\nstream\n1 0 ${USABLE}\nendstream`);
  const { rebuild } = await inspect(freed, packed + object(12, '42'));

  expect(rebuild).toMatchObject({ limited: true, reason: 'freed-root' });
});

it.each([
  ['the last trailer names no object', trailer('88 0 R')],
  ['the last copy is a number', object(1, '42', 5)],
])('says once why PDFium cannot load an /XRefStm stream when it cannot open the file, as %s', async (_, tail) => {
  const [, sections] = REBUILDS.find(([reason]) => {
    return reason === 'xrefstm-rebuild';
  }) as [string, Sections];

  const { offsets, rebuild, warnings } = await inspect(sections, tail);

  expect(rebuild).toMatchObject({ unusableCatalogue: 'certain' });
  expect(warnings.match(/can't load/g)).toHaveLength(1);
  expect(warnings).toContain(
    `can't load the /XRefStm stream at offset ${offsets['stream 20']}, because its /W isn't an array of at least three widths, so it rebuilds`
  );
});

describe('a file too large to check the syntax of', () => {
  const NESTED = `${'['.repeat(25)}${']'.repeat(25)} `;
  const { bytes } = xrefSectionsPdf({ sections: freed }) as { bytes: Uint8Array };
  // The parser only looks for the last startxref near the end of the file.
  const [end] = /startxref\n\d+\n%%EOF\n$/.exec(Buffer.from(bytes).toString('latin1')) ?? [];

  it('is not said for certain to be one PDFium cannot open', async () => {
    const { rebuild, warnings } = await inspect(freed, object(100, `[ ${NESTED.repeat(200_000)}]`) + trailer('88 0 R') + end);

    expect(rebuild).toMatchObject({ limited: true, unusableAfterRebuild: 'trailer', unusableCatalogue: 'possible' });
    expect(warnings).toContain(MAY_NOT_OPEN);
    expect(warnings).toContain('checking the syntax of the file takes more than the inspection limits allow');
    expect(warnings).not.toContain('unusual syntax');
  });

  it('includes one whose streams inflate to too much', async () => {
    const data = deflateSync(Buffer.alloc(9_000_000)).toString('latin1');
    const keys = `/Type /XRef /Size 9000000 /W [ 0 1 0 ] /Filter /FlateDecode /Length ${data.length}`;
    const { rebuild, warnings } = await inspect(freed, object(100, `<< ${keys} >>\nstream\n${data}\nendstream`) + trailer('88 0 R') + end);

    expect(rebuild).toMatchObject({ limited: true, unusableCatalogue: 'possible' });
    expect(warnings).toContain('checking the syntax of the file takes more than the inspection limits allow');
  });

  it('gets no catalogue from a last trailer that is too large', async () => {
    const { rebuild, warnings } = await inspect(
      freed,
      `${object(9, USABLE)}trailer\n<< /Root 9 0 R /X [ ${NESTED.repeat(30_000)}] >>\n${end}`
    );

    expect(rebuild).toMatchObject({ limited: true, reason: 'freed-root' });
    expect(rebuild).not.toHaveProperty('root');
    expect(warnings).toContain('checking the syntax of the last trailer in the file takes more than the inspection limits allow');
    expect(warnings).not.toContain('unusual syntax');
  });
});

it.each([
  ['a number', '42'],
  ['a dictionary without pages', '<< /Type /Catalog >>'],
  ['a catalogue for another page tree', '<< /Type /Catalog /Pages 6 0 R >>'],
])('keeps a catalogue PDFium had read before the rebuild when the last copy is %s', async (_, body) => {
  const { issues, rebuild } = await inspect(withoutPages, object(1, body, 5));

  expect(pdfiumTitles(issues)).toEqual([]);
  expect(rebuild).toBeUndefined();
});

it.each([
  ['is a number', '42'],
  ['lists no page', '<< /Type /Pages /Kids [] >>'],
  ['is a reference', '6 0 R'],
])('keeps a page tree node PDFium had read before the rebuild when the last copy %s', async (_, body) => {
  const { issues, rebuild } = await inspect(withoutPage, object(2, body, 5));

  expect(pdfiumTitles(issues)).toEqual([]);
  expect(rebuild).toBeUndefined();
});

it('names the last copy of a page tree node PDFium had not read before the rebuild', async () => {
  const { rebuild, tailOffset, warnings } = await inspect(
    withoutPages,
    object(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 /Lang (en) >>', 5)
  );

  expect(rebuild).toEqual({ count: 1, ids: ['2 0'], reason: 'pages' });
  expect(warnings).toContain(`takes the last copy, at offset ${tailOffset}, generation 5.`);
});

it('does not say PDFium may find no page when an older catalogue leads it to one without a rebuild', async () => {
  const { issues, rebuild } = await inspect(
    skippedCatalogue('<< /Type /Catalog /Pages 2 0 R /Lang (older) >>'),
    object(9, '<< >>') + trailer('9 0 R')
  );

  expect(rebuild).not.toHaveProperty('noPage');
  expect(issues.join()).not.toContain('no page');
});

it('leaves out the objects in an object stream PDFium had read before the rebuild', async () => {
  // PDFium opens the file with page 3. It goes on using the first copy of the stream, which also holds object 5.
  const packed = (letter: string) => {
    return [
      [1, USABLE],
      [5, `(${letter})`],
    ];
  };

  const { rebuild } = await inspect(
    [
      { objects: pages, stream: { id: 20, keys: STREAM_KEYS, rows: { 2: 'tree' } }, table: { 3: 'page' } },
      {
        objects: [['stream', 30, packed('a')]],
        stream: { id: 21, keys: STREAM_KEYS, rows: { 1: 'stream.1', 5: 'stream.5' } },
        table: { 30: 'stream' },
      },
    ],
    packedTail(30, packed('b'))
  );

  expect(rebuild).toMatchObject({ count: 1, ids: ['30 0'], reason: 'pages' });
});

it('says the check is incomplete when unusual syntax hides which copy of the page tree PDFium had read', async () => {
  const open = (older: string) => {
    return inspect(skippedObject(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', [catalogue, pages[1], ['older', 2, older]]));
  };

  const [plain, unusual] = await Promise.all([open('<< /Type /Pages /Kids [77 0 R] >>'), open('<< /Type /Pages /X --1 /Kids [77 0 R] >>')]);

  expect(plain.rebuild).toMatchObject({ ids: ['2 0'], noPage: 'empty' });
  expect(unusual.rebuild).toMatchObject({ limited: true });
});

it('names an object PDFium had read before the rebuild, whatever its last copy is', async () => {
  const { rebuild } = await inspect(
    [
      {
        objects: [
          ...pages,
          ['node', 6, '<< /Type /Pages /Kids [2 0 R] /Pages 2 0 R >>'],
          ['catalogue', 1, '<< /Type /Catalog /Pages 6 0 R >>'],
        ],
        stream: { id: 20, keys: STREAM_KEYS, rows: { 2: 'tree' } },
        table: { 1: 'catalogue', 3: 'page', 6: 'node' },
      },
    ],
    object(6, '42', 5) + trailer('6 0 R')
  );

  expect(rebuild).toMatchObject({ reason: 'pages', root: '6 0' });
  expect(rebuild).not.toHaveProperty('unusableCatalogue');
});

it('names an object that PDFium keeps in an encrypted object stream', async () => {
  // PDFium's scan reads no encrypted object stream, and PDFium ignores the free entry, so it has the older entry for object 9.
  const [oldest, newest] = freed as { objects: unknown[]; table: object }[];
  const { rebuild } = await inspect(
    [
      { objects: [...oldest.objects, ['packed', 30, [[9, USABLE]]]], table: { ...oldest.table, 30: 'packed' } },
      { objects: [], stream: { id: 21, keys: STREAM_KEYS, rows: { 9: 'packed.9' } }, table: {} },
      { ...newest, table: { ...newest.table, 9: 'free' } },
    ],
    trailer('9 0 R'),
    true
  );

  expect(rebuild).toMatchObject({ reason: 'freed-root', root: '9 0' });
  expect(rebuild).not.toHaveProperty('unusableCatalogue');
});

it('names no identical copy after long strings that differ early', async () => {
  // Both strings end after the filler, so finding their ends takes more bytes than the file has.
  const { rebuild } = await inspect(
    [
      {
        objects: [catalogue, ['same', 6, '<< /K 1 >>'], ...pages, ['first', 4, '(a'], ['second', 5, `(b${'v'.repeat(20_000)}))))`]],
        table: { 1: 'catalogue', ...pageEntries, 4: 'first', 5: 'second', 6: 'same' },
      },
      { objects: [], stream: { id: 20, keys: '/Size 60 /W [1 4]', rows: {} }, table: {} },
    ],
    object(4, '(other)') + object(5, '(other)') + object(1, USABLE) + object(6, '<< /K 1 >>')
  );

  expect(rebuild).toEqual({ count: 2, ids: ['4 0', '5 0'], reason: 'xrefstm-rebuild' });
});

it('checks the last copy when PDFium rebuilds before it reads the catalogue', async () => {
  // The first entry of the oldest table leads to another object, so PDFium reads no newer section.
  const { rebuild } = await inspect(
    [
      {
        objects: [...pages, catalogue],
        stream: { id: 20, keys: STREAM_KEYS, rows: { 2: 'tree' } },
        table: { 1: 'page', 3: 'page' },
      },
      { objects: [], table: { 1: 'catalogue' } },
    ],
    object(1, '42', 5)
  );

  expect(rebuild).toMatchObject({ reason: 'first-entry', unusableAfterRebuild: 'copy', unusableCatalogue: 'certain' });
});

it('says the check is incomplete when an xref table lists a number twice and frees it for good', async () => {
  // PDFium keeps the first row for object 0, which is free with generation 65535, and opens the file.
  const [section] = withoutPages as { table: object }[];
  const { rebuild, warnings } = await inspect([{ ...section, table: { ...section.table, 0: 'page' } }], object(1, '42', 5));

  expect(rebuild).toMatchObject({ limited: true });
  expect(rebuild).not.toHaveProperty('unusableCatalogue');
  expect(warnings).toContain('a cross-reference section lists an object number more than once');
});

describe('a file whose objects PDFium may split differently', () => {
  const STRUCTURE = 'the file has unusual syntax that PDFium may read differently';

  // PDFium reads the number, or no copy at all, and can't open these files.
  it.each([
    ['a later copy with an unusual header', `${object(9, USABLE)}+${object(9, '42')}`],
    ['a copy inside another object', `40 0 obj [ 9 0 obj ${USABLE} ] endobj\n`],
    [
      'a copy in an object stream with an unusual name',
      object(11, `<< /A\x80b 1 /Type /ObjStm /N 1 /First 4 /Length ${4 + USABLE.length} >>\nstream\n9 0 ${USABLE}\nendstream`),
    ],
  ])('says the check is incomplete when the last trailer names an object with %s', async (_, copies) => {
    const { rebuild, warnings } = await inspect(freed, copies + trailer('9 0 R'));

    expect(rebuild).toMatchObject({ limited: true, root: '9 0' });
    expect(warnings).toContain(STRUCTURE);
  });

  it.each([
    ['a dictionary', '<< /Type /Catalog /Pages 2 0 R'],
    ['an array', '<< /Type /Catalog /Pages 2 0 R /X [ 1 2'],
    ['a hex string', '<< /Type /Catalog /Pages 2 0 R /X <41'],
  ])('says the check is incomplete when the last copy has %s still open at the end of the file', async (_, body) => {
    const { rebuild, warnings } = await inspect(freed, `1 0 obj\n${body}`);

    expect(rebuild).toMatchObject({ limited: true });
    expect(warnings).toContain(STRUCTURE);
  });

  it('gives that as the reason when the last trailer has no reference', async () => {
    const { rebuild, warnings } = await inspect(freed, `40 0 obj << /A 1 endobj\n${trailer('5')}`);

    expect(rebuild).toMatchObject({ limited: true, unusableAfterRebuild: 'trailer', unusableCatalogue: 'possible' });
    expect(warnings).toContain(STRUCTURE);
    expect(warnings).not.toContain('another /Root');
  });

  it('counts an object packed in a stream as generation 0', async () => {
    const packed = '11 1 obj\n<< /Type /ObjStm /N 1 /First 4 /Length 6 >>\nstream\n9 0 42\nendstream\nendobj\n';
    const { rebuild } = await inspect(freed, `${packed}+${object(9, USABLE)}${trailer('9 0 R')}`);

    expect(rebuild).toMatchObject({ limited: true, unusableCatalogue: 'possible' });
  });
});

it('gives the reason for the rebuild when PDFium keeps a catalogue that is a number', async () => {
  const { rebuild, warnings } = await inspect(
    [
      { objects: [...pages, ['catalogue', 1, '42'], ['older', 5, '(older)', 1]], table: { 1: 'catalogue', ...pageEntries, 5: 'older' } },
      { objects: [['newer', 5, '(newer)']], table: { 5: 'newer' } },
    ],
    trailer(USABLE)
  );

  expect(rebuild).toMatchObject({ reason: 'generation-pages', unusableAfterRebuild: 'trailer', unusableCatalogue: 'certain' });
  expect(warnings).not.toContain('no in-use entry');
});

describe('an encrypted file whose /XRefStm stream PDFium fails to load', () => {
  // PDFium reads no section after the one with that stream, and its scan reads no encrypted object stream.
  const sections = (older: string, newer: string): Sections => {
    return [
      {
        format: 'stream',
        objects: [...pages, catalogue, ['older', 30, [[9, older]]], ['newer', 31, [[9, newer]]]],
        stream: {
          id: 21,
          keys: STREAM_KEYS,
          rows: { 1: 'catalogue', 2: 'tree', 3: 'page', ...(older ? { 9: 'older.9' } : {}), 30: 'older', 31: 'newer' },
        },
      },
      { objects: [], stream: { id: 22, keys: '/Size 60 /W [1 4]', rows: { 5: 'tree' } }, table: {} },
      { objects: [], stream: { id: 23, keys: STREAM_KEYS, rows: { 9: 'newer.9' } }, table: {} },
    ];
  };

  it('names the object that an entry from an earlier section gives', async () => {
    const { rebuild } = await inspect(sections(USABLE, '42'), trailer('9 0 R'), true);

    expect(rebuild).toMatchObject({ reason: 'xrefstm-rebuild', root: '9 0' });
    expect(rebuild).not.toHaveProperty('unusableCatalogue');
  });

  it('names no object that only a later section lists', async () => {
    // PDFium can't open the file, but the syntax check doesn't read encrypted object streams.
    const { rebuild } = await inspect(sections('', USABLE), trailer('9 0 R'), true);

    expect(rebuild).toMatchObject({ reason: 'xrefstm-rebuild', unusableAfterRebuild: 'trailer', unusableCatalogue: 'possible' });
  });
});

describe('an older catalogue without pages that PDFium reads before it rebuilds', () => {
  const sections = skippedCatalogue('<< /Type /Catalog /Pages 77 0 R >>');

  const olderPages =
    object(77, '<< /Type /Pages /Kids [78 0 R] /Count 1 >>') + object(78, '<< /Type /Page /Parent 77 0 R /MediaBox [0 0 200 200] >>');

  it('is noted when the last copy is the one the inspector uses', async () => {
    // PDFium opens the file with page 78.
    const { issues, notes, offsets, rebuild, warnings } = await inspect(sections, olderPages);

    expect(rebuild).toEqual({ catalogue: '1 0', count: 0, ids: [], reason: 'pages' });
    expect(warnings).toContain(`but keeps the copy it read before that, at offset ${offsets.older}.`);
    expect(issues).toContain('Chrome reads the main record differently');
    expect(notes).toContain('and reads an unindexed copy of object 1 as the catalogue.');
  });

  it('is noted when an older copy of its object stream may have been read', async () => {
    const { rebuild } = await inspect(
      [
        {
          objects: pages,
          stream: { id: 20, keys: STREAM_KEYS, rows: { 2: 'tree' } },
          table: { 3: 'page' },
        },
        {
          format: 'stream',
          objects: [
            [
              'older',
              30,
              [
                [1, '<< /Type /Catalog /Pages 77 0 R >>'],
                [9, '7'],
              ],
            ],
          ],
          stream: { id: 21, keys: STREAM_KEYS, rows: { 1: 'older.1', 9: 'older.9', 30: 'older' } },
        },
        {
          format: 'stream',
          objects: [
            ['newer', 30, [[1, USABLE]]],
            ['referring', 10, '<< /X 9 0 R >>'],
          ],
          stream: { id: 22, keys: STREAM_KEYS, rows: { 1: 'newer.1', 10: 'referring', 30: 'newer' } },
        },
      ],
      olderPages
    );

    expect(rebuild).toMatchObject({ keptCopy: 30, limited: true, reason: 'pages' });
  });

  it('is noted when it refers to an object with another copy at the end', async () => {
    // PDFium opens the file with page 78.
    const tail =
      object(1, '9 0 R') +
      object(9, '<< /Type /Catalog /Pages 55 0 R >>') +
      object(55, '<< /Type /Pages /Kids [56 0 R] /Count 1 >>') +
      object(56, '<< /Type /Page /Parent 55 0 R /MediaBox [0 0 500 500] >>');
    const { rebuild } = await inspect(skippedCatalogue('9 0 R', '<< /Type /Catalog /Pages 77 0 R >>'), tail + olderPages);

    expect(rebuild).toMatchObject({ keptCopy: 9, limited: true, reason: 'root' });
  });

  it('is named when the last copy is the same', async () => {
    const { offsets, rebuild, warnings } = await inspect(sections, object(1, '<< /Type /Catalog /Pages 77 0 R >>') + olderPages);

    expect(rebuild).toEqual({ catalogue: '1 0', count: 0, ids: [], reason: 'pages' });
    expect(warnings).toContain(`but keeps the copy it read before that, at offset ${offsets.older}.`);
  });

  it('leaves PDFium without a page when nothing else gives it one', async () => {
    const { rebuild } = await inspect(sections);

    expect(rebuild).toEqual({ catalogue: '1 0', count: 0, ids: [], noPage: 'empty', reason: 'pages' });
  });

  it('stays, whatever the last copy is', async () => {
    const { rebuild, warnings } = await inspect(sections, object(1, '42', 5));

    expect(rebuild).toMatchObject({ reason: 'pages' });
    expect(rebuild).not.toHaveProperty('unusableCatalogue');
    expect(warnings).not.toContain('open the file');
  });

  it('gives way to the last trailer', async () => {
    const { rebuild } = await inspect(sections, trailer('88 0 R'));

    expect(rebuild).toMatchObject({ reason: 'pages', unusableAfterRebuild: 'trailer', unusableCatalogue: 'certain' });
  });
});

it('says that PDFium shows neither object of a conflicting entry when it cannot open the file', async () => {
  const { warnings } = await inspect(
    [
      { objects: [...pages, catalogue, ['table', 5, '(a)'], ['stream', 5, '(b)']], table: { 1: 'catalogue', ...pageEntries, 5: 'table' } },
      { objects: [], stream: { id: 20, keys: STREAM_KEYS, rows: { 5: 'stream' } }, table: { 5: 'table' } },
      { objects: [], stream: { id: 23, keys: '/Size 60 /W [1 4]', rows: { 4: 'table' } } },
    ],
    trailer('88 0 R')
  );

  expect(warnings).toContain("The inspector uses the table entry. PDFium can't open the file, so it shows neither object.");
});

it('reads the last copy when PDFium finds neither the catalogue nor a page before it rebuilds', async () => {
  const { rebuild } = await inspect(
    [
      {
        objects: [...pages, catalogue],
        stream: { id: 20, keys: STREAM_KEYS, rows: { 2: 'tree' } },
        table: { 1: 'freed', 3: 'page' },
      },
      { objects: [], table: { 1: 'catalogue' } },
    ],
    object(1, '42', 5)
  );

  expect(rebuild).toMatchObject({ unusableAfterRebuild: 'copy', unusableCatalogue: 'certain' });
});

it('names the older catalogue when that keeps PDFium from rebuilding', async () => {
  // PDFium opens this file through the older catalogue and never reads the last trailer.
  const { rebuild } = await inspect(
    [
      {
        objects: [
          ['kept', 1, '<< /Type /Catalog /Pages 6 0 R >>', 1],
          ...pages,
          ['otherTree', 6, '<< /Type /Pages /Kids [7 0 R] /Count 1 >>'],
          ['otherPage', 7, '<< /Type /Page /Parent 6 0 R /MediaBox [0 0 300 300] >>'],
        ],
        stream: { id: 20, keys: STREAM_KEYS, rows: { 2: 'tree' } },
        table: { 1: 'kept', 3: 'page', 6: 'otherTree', 7: 'otherPage' },
      },
      { objects: [catalogue], table: { 1: 'catalogue' } },
    ],
    trailer('88 0 R')
  );

  expect(rebuild).toEqual({ catalogue: '1 0', count: 0, ids: [], reason: 'generation-root' });
});

describe('a kept copy of the catalogue that is a reference', () => {
  const listed = (body: string): Sections => {
    const [oldest, newest] = outranked('9 0 R') as { objects: unknown[]; table: object }[];

    return [{ ...oldest, objects: [...oldest.objects, ['nine', 9, body]], table: { ...oldest.table, 9: 'nine' } }, newest];
  };

  it.each<[string, Sections, string?]>([
    ['a missing object', outranked('9 0 R')],
    ['a number', listed('42')],
    ['an empty object', listed('')],
    ['another reference', listed('10 0 R'), object(10, USABLE)],
    // PDFium keeps what it read before the rebuild, so a later copy of the catalogue or of the number changes nothing.
    ['a missing object, before a later copy of the catalogue', outranked('9 0 R'), object(1, USABLE, 5)],
    ['a number, before a later dictionary', listed('42'), object(9, USABLE)],
    ['a missing object, before a later number', outranked('9 0 R'), object(9, '42')],
    // Only the kept copy refers to the object, so PDFium hasn't read the first copy.
    ['a missing object, before a later dictionary and number', outranked('9 0 R'), object(9, USABLE) + object(9, '42')],
    ['a missing object, before a trailer without a reference', outranked('9 0 R'), trailer(USABLE)],
  ])('stops PDFium opening the file when it leads to %s', async (_, sections, tail) => {
    const { issues, offsets, rebuild, warnings } = await inspect(sections, tail);

    expect(rebuild).toEqual({ catalogue: '1 0', count: 0, ids: [], reason: 'generation-root', unusableCatalogue: 'certain' });
    expect(warnings).toContain("Object 1 0: PDFium can't open the file. It keeps an in-use entry it reads first");
    expect(warnings).toContain(`at offset ${offsets.kept}, generation 1. That copy is a reference that doesn't lead to a dictionary`);
    expect(issues).toContain('Chrome reads an unusable copy of the main record');
  });

  it('stops PDFium opening the file when it also finds no page without the /XRefStm entries it skips', async () => {
    const [oldest, newest] = outranked('9 0 R') as { table: object }[];
    const { rebuild, warnings } = await inspect([
      { ...oldest, stream: { id: 20, keys: STREAM_KEYS, rows: { 2: 'tree' } }, table: { 1: 'kept', 3: 'page' } },
      newest,
    ]);

    expect(rebuild).toMatchObject({ reason: 'generation-root', unusableCatalogue: 'certain' });
    expect(warnings).not.toContain("PDFium can't find any page");
  });

  it.each<[string, Sections, string?]>([
    ['a dictionary', listed(USABLE)],
    ['a dictionary only the rebuild finds', outranked('9 0 R'), object(9, USABLE)],
    ['a dictionary only the rebuild finds, in a file with another /Root', outranked('9 0 R'), `${object(9, USABLE)}% /Root 5 0 R\n`],
  ])('says nothing about opening the file when it leads to %s', async (_, sections, tail) => {
    const { rebuild, warnings } = await inspect(sections, tail);

    expect(rebuild).toMatchObject({ catalogue: '1 0', limited: true, reason: 'generation-root' });
    expect(rebuild).not.toHaveProperty('unusableCatalogue');
    expect(warnings).not.toContain('open the file');
  });

  it('is not certain to be unusable when a section with an entry for the number it names fails to parse', async () => {
    // PDFium reads the later object 9, a number, through a stream the inspector can't parse, and can't open the file.
    const { rebuild } = await inspect(
      [
        ...listed(USABLE).slice(0, 1),
        {
          objects: [catalogue, ['later', 9, '42']],
          stream: { id: 22, keys: '/W [1 4 2]', rows: { 9: 'later' } },
          table: { 1: 'catalogue' },
        },
      ],
      trailer('88 0 R')
    );

    expect(rebuild).toMatchObject({ limited: true, reason: 'generation-root', unusableCatalogue: 'possible' });
  });

  it('stops PDFium opening the file when only the rebuild finds the object, but the last trailer has no reference', async () => {
    const { rebuild } = await inspect(outranked('9 0 R'), object(9, USABLE) + trailer('5'));

    expect(rebuild).toMatchObject({ unusableAfterRebuild: 'trailer', unusableCatalogue: 'certain' });
  });

  it('gives way to the catalogue the last trailer names', async () => {
    const { rebuild } = await inspect(listed('42'), object(12, USABLE) + trailer('12 0 R'));

    expect(rebuild).toMatchObject({ reason: 'unusable-root', root: '12 0' });
  });

  it('is not replaced when the last trailer names the number PDFium already read for it', async () => {
    const { rebuild } = await inspect(listed('42'), object(9, USABLE) + trailer('9 0 R'));

    expect(rebuild).toMatchObject({ unusableCatalogue: 'possible' });
    expect(rebuild).not.toHaveProperty('root');
  });
});

it.each([
  ['an object refers to it, as PDFium may keep an older copy', '9 0 R', 'possible'],
  ['only the /Root refers to it', '3 0 R', 'certain'],
])('says whether PDFium opens a file whose last trailer names a number when %s', async (_, reference, unusableCatalogue) => {
  const { rebuild } = await inspect(
    [{ objects: [...pages, ['older', 9, USABLE], ['referring', 10, `<< /X ${reference} >>`]], table: pageEntries }],
    object(9, '42') + trailer('9 0 R')
  );

  expect(rebuild).toMatchObject({ unusableAfterRebuild: 'trailer', unusableCatalogue });
});

it('says PDFium may keep another copy of the object that the one the last trailer names refers to', async () => {
  const { issues, rebuild, warnings } = await inspect(
    [{ objects: [...pages, ['older', 10, USABLE], ['referring', 11, '<< /X 10 0 R >>']], table: pageEntries }],
    object(10, '<< /Type /Catalog /Pages 6 0 R >>') + object(9, '10 0 R') + trailer('9 0 R')
  );

  expect(new Set(pdfiumTitles(issues))).toEqual(new Set(['Chrome may find no pages', 'Chrome may read the main record differently']));
  expect(rebuild).toMatchObject({ keptCopy: 10, limited: true, noPage: 'possible', root: '9 0' });
  expect(warnings).toContain('The last trailer in the file names object 9 0. PDFium may have read another copy of object 10 before');
  expect(warnings).toContain('PDFium may have read another copy of the object it takes as the catalogue, of one that object refers to');
});

const OTHER = '<< /Type /Catalog /Pages 6 0 R >>';
const otherPages = [
  ['otherTree', 6, '<< /Type /Pages /Kids [7 0 R] /Count 1 >>'],
  ['otherPage', 7, '<< /Type /Page /Parent 6 0 R /MediaBox [0 0 300 300] >>'],
];
const allEntries = { ...pageEntries, 6: 'otherTree', 7: 'otherPage' };

const mayKeep = (id: number) => {
  return `PDFium may have read another copy of object ${id} before the rebuild, and it then keeps that one.`;
};

describe('a copy of the catalogue PDFium may have kept from before the rebuild', () => {
  /** A file PDFium rebuilds, as it can't load the last section's `/XRefStm` stream. It looks up what the stream's `/W` refers to. */
  const unloaded = (width: string, newest: object = { objects: [], table: {} }): Sections => {
    return [
      { objects: [...pages, ...otherPages, catalogue], table: { 1: 'catalogue', ...allEntries } },
      { ...newest, stream: { id: 20, keys: `/Size 60 /W ${width}`, rows: {} } },
    ];
  };

  it.each([
    ['', ''],
    [' that the last trailer names', trailer('1 0 R')],
  ])('is noted when something PDFium looks up refers to the catalogue%s', async (_, end) => {
    // PDFium opens the file with the 612 x 792 page of the first copy.
    const { issues, notes, rebuild, tailOffset, warnings } = await inspect(unloaded('1 0 R'), object(1, OTHER) + end);

    expect(rebuild).toMatchObject({ catalogue: '1 0', keptCopy: 1, limited: true, reason: 'xrefstm-rebuild' });
    expect(rebuild).not.toHaveProperty('unusableCatalogue');
    expect(warnings).toContain(
      `Object 1 0: PDFium may read a different catalogue. It can't load an /XRefStm stream, so it rebuilds the cross-references by scanning the file. The last copy is at offset ${tailOffset}, and PDFium reads that one unless it kept another copy of object 1 from before the rebuild.`
    );
    expect(warnings).not.toContain('PDFium reads a different catalogue');
    expect(warnings).toContain(INCOMPLETE);
    expect(pdfiumTitles(issues)).toContain('Chrome may read the main record differently');
    expect(pdfiumTitles(issues)).not.toContain('Chrome reads the main record differently');
    expect(issues).toContain('Inspection limited');
    expect(notes).toContain('PDFium may have read another copy of object 1 before the rebuild');
  });

  it('is not noted when nothing refers to the catalogue', async () => {
    // PDFium opens the file with the 300 x 300 page of the last copy.
    const { issues, notes, rebuild, tailOffset, warnings } = await inspect(unloaded('[1 4]'), object(1, OTHER));

    expect(rebuild).toEqual({ catalogue: '1 0', count: 0, ids: [], reason: 'xrefstm-rebuild' });
    expect(warnings).toContain(`the last copy with the highest generation, at offset ${tailOffset}.`);
    expect(warnings).not.toContain('another copy before the rebuild');
    expect(issues).not.toContain('Inspection limited');
    expect(notes).not.toContain('before the rebuild');
  });

  it.each(['[ /obj 1 0 R ]', '[ /Root 1 0 R ]'])('is noted when /W is %s, as that name is only an item', async (width) => {
    // PDFium opens the file with the 612 x 792 page of the first copy.
    const { rebuild } = await inspect(unloaded(width), object(1, OTHER));

    expect(rebuild).toEqual({ catalogue: '1 0', count: 0, ids: [], keptCopy: 1, limited: true, reason: 'xrefstm-rebuild' });
  });

  /** The file above with object 5, which `/W` refers to, packed in a compressed object stream. */
  const packedWidth = (body: string): Sections => {
    return [
      {
        format: 'stream',
        objects: [...pages, ...otherPages, catalogue, ['widths', 30, [[5, body]], 0, true]],
        stream: { id: 21, keys: STREAM_KEYS, rows: { 1: 'catalogue', ...allEntries, 5: 'widths.5', 30: 'widths' } },
      },
      { objects: [], stream: { id: 20, keys: '/Size 60 /W 5 0 R', rows: {} }, table: {} },
    ];
  };

  it.each([
    // PDFium opens the file with the 612 x 792 page of the first copy.
    ['an array with the catalogue', '[ 1 0 R 4 ]', '', 1],
    // PDFium opens these with the 300 x 300 page of the last copy.
    ['an array of numbers', '[ 1 4 ]', '', undefined],
    ['only a reference to the catalogue', '1 0 R', '', undefined],
    ['an array of numbers, and the inspector passes over another object stream', '[ 1 4 ]', '% /Type /ObjStm\n', 1],
    [
      'an array of numbers, and another object stream cannot be read',
      '[ 1 4 ]',
      object(40, '<< /Type /ObjStm /N 1 /First 4 /Length 0 >>\nstream\n\nendstream'),
      1,
    ],
  ])('is noted when what PDFium looks up may be in an object stream: %s', async (_, body, tail, keptCopy) => {
    const { rebuild } = await inspect(packedWidth(body), object(1, OTHER) + tail);

    expect(rebuild).toMatchObject({ catalogue: '1 0', reason: 'xrefstm-rebuild' });
    expect(rebuild?.keptCopy).toBe(keptCopy);
  });

  /** The first file, with a cross-reference stream PDFium reads before it rebuilds that has a value for one of its keys. */
  const decoded = (keys: string, objects: unknown[][], { encrypt = false, rows = {}, tail = object(1, OTHER) } = {}) => {
    return inspect(
      [
        {
          format: 'stream',
          objects: [...pages, ...otherPages, ...objects],
          stream: { id: 21, keys: STREAM_KEYS, rows: { 1: 'catalogue', ...allEntries, ...rows } },
        },
        { objects: [], stream: { compress: true, id: 22, keys: `${STREAM_KEYS} ${keys}`, rows: {} }, table: {} },
        { objects: [], stream: { id: 20, keys: '/Size 60 /W [1 4]', rows: {} }, table: {} },
      ],
      tail,
      encrypt
    );
  };

  it.each([
    ['5 0 R', 1],
    ['<< /Predictor 5 0 R >>', undefined],
    ['[ 5 0 R ]', undefined],
  ])('is noted when PDFium follows an object that is only a reference to it: /DecodeParms %s', async (parameters, keptCopy) => {
    // PDFium opens the first file with the 612 x 792 page of the first copy, and the others with that of the last copy.
    const { rebuild } = await decoded(`/DecodeParms ${parameters}`, [catalogue, ['parameters', 5, '1 0 R']], { rows: { 5: 'parameters' } });

    expect(rebuild).toMatchObject({ catalogue: '1 0', reason: 'xrefstm-rebuild' });
    expect(rebuild?.keptCopy).toBe(keptCopy);
  });

  it('is noted when a reference has a negative number that PDFium takes for its own', async () => {
    // PDFium opens the file with the 612 x 792 page of the first copy.
    const { rebuild } = await decoded('/DecodeParms << /Predictor -4294967295 0 R >>', [catalogue]);

    expect(rebuild).toMatchObject({ catalogue: '1 0', keptCopy: 1, limited: true });
  });

  it.each([
    ['is', true, true, 1],
    ['is', true, false, 1],
    ['is not', false, true, undefined],
    ['is not', false, false, undefined],
  ])('%s noted in an encrypted file when its object streams are plain: %s, compressed: %s', async (_, plain, compress, keptCopy) => {
    // PDFium opens a file with plain ones with the 612 x 792 page of the first copy, and the others with that of the last copy.
    const { rebuild } = await decoded(
      '/DecodeParms 5 0 R',
      [catalogue, ['packed', 30, [[5, '<< /Columns 1 0 R >>']], 0, compress, plain]],
      { encrypt: true, rows: { 5: 'packed.5', 30: 'packed' } }
    );

    expect(rebuild).toMatchObject({ catalogue: '1 0', reason: 'xrefstm-rebuild' });
    expect(rebuild?.keptCopy).toBe(keptCopy);
  });

  it.each([
    ['9 0 R', '9 0 R', 30],
    ['-4294967287 0 R', '9 0 R', 30],
    ['9 0 R', '1', undefined],
    ['-4294967287 0 R', '1', undefined],
  ])('may be in an encrypted object stream PDFium reads too early: %s, /Predictor %s', async (body, predictor, keptCopy) => {
    // PDFium can't open the first two files, as it keeps the stream without decrypting it. It opens the others with the 300 x 300 page.
    const { rebuild } = await decoded(`/DecodeParms << /Predictor ${predictor} >>`, [catalogue, ['packed', 30, [[9, OTHER]], 0, true]], {
      encrypt: true,
      rows: { 9: 'packed.9', 30: 'packed' },
      tail: object(1, body),
    });

    expect(rebuild).toMatchObject({ catalogue: '1 0', reason: 'xrefstm-rebuild' });
    expect(rebuild?.keptCopy).toBe(keptCopy);
    expect(rebuild?.limited).toBe(keptCopy && true);
  });

  it('is not noted when the only copy is in an encrypted object stream', async () => {
    // PDFium opens the file with the 612 x 792 page of that copy.
    const { rebuild } = await decoded(
      '',
      [
        ['packed', 30, [[1, USABLE]], 0, true],
        ['referring', 10, '<< /X 1 0 R >>'],
      ],
      { encrypt: true, rows: { 1: 'packed.1', 10: 'referring', 30: 'packed' }, tail: '' }
    );

    expect(rebuild).toBeUndefined();
  });

  describe.each(['9 0 R', '-4294967287 0 R'])('when the last copy refers to an object the inspector cannot unpack: %s', (body) => {
    const open = (parameters: string) => {
      // The data of the object stream isn't compressed.
      const packed = '<< /Type /ObjStm /N 1 /First 4 /Filter /FlateDecode /Length 6 >>\nstream\n9 0 42\nendstream';

      return decoded(`/DecodeParms ${parameters}`, [catalogue, ['packed', 30, packed]], {
        encrypt: true,
        rows: { 9: [2, 30, 0], 30: 'packed' },
        tail: object(1, body),
      });
    };

    it('is noted when PDFium looks up the catalogue', async () => {
      // PDFium opens the files with the 612 x 792 page of the first copy.
      const { rebuild, warnings } = await open('<< /Predictor 1 0 R >>');

      expect(rebuild).toEqual({ catalogue: '1 0', count: 0, ids: [], keptCopy: 1, limited: true, reason: 'xrefstm-rebuild' });
      expect(warnings).not.toContain('PDFium reads a different catalogue');
    });

    it('is not noted when it does not, but the check is incomplete', async () => {
      // PDFium can't open the files.
      const { issues, rebuild, warnings } = await open('<< /Predictor 1 >>');

      expect(rebuild).toEqual({ catalogue: '1 0', count: 0, ids: [], limited: true, reason: 'xrefstm-rebuild' });
      expect(issues).toContain('Inspection limited');
      expect(warnings).toContain(INCOMPLETE);
    });
  });

  it('is noted when the last copy is the one the inspector uses', async () => {
    // PDFium opens the file with the page of the first copy, and with that of the newer one when /W is an array.
    const newest = { objects: [['newer', 1, OTHER]], table: { 1: 'newer' } };
    const { notes, rebuild, warnings } = await inspect(unloaded('1 0 R', newest));

    expect(rebuild).toEqual({ count: 0, ids: [], keptCopy: 1, limited: true, reason: 'xrefstm-rebuild' });
    expect(warnings).toContain(INCOMPLETE);
    expect(warnings).toContain(mayKeep(1));
    expect(notes).toContain('PDFium may have read another copy of object 1 before the rebuild');
    expect(notes).not.toMatch(/Issues gives their offsets|stopped early/);
    expect((await inspect(unloaded('[1 4]', newest))).rebuild).toBeUndefined();
  });

  it('is noted when only a section the inspector cannot read may list it', async () => {
    // The inspector doesn't read the second section, or the oldest one, which lists a packed copy of the catalogue. PDFium keeps that copy.
    const { rebuild } = await inspect(
      [
        {
          format: 'stream',
          objects: [...pages, ...otherPages, ['packed', 30, [[1, USABLE]]]],
          stream: { id: 20, keys: STREAM_KEYS, rows: { 1: 'packed.1', ...allEntries, 30: 'packed' } },
        },
        { format: 'stream', objects: [], stream: { id: 21, index: '1 0 R', keys: `${STREAM_KEYS} /Index 1 0 R`, rows: {} } },
        { objects: [], stream: { id: 22, keys: '/Size 60', rows: {} }, table: {} },
      ],
      object(1, OTHER)
    );

    expect(rebuild).toMatchObject({ catalogue: '1 0', keptCopy: 1, limited: true });
  });

  it.each(['\n', '\r\n', ' ', '', '% note'])('is not noted when the copies are the same and %j follows the last one', async (end) => {
    const { rebuild } = await inspect(unloaded('1 0 R'), object(1, USABLE).trimEnd() + end);

    expect(rebuild).toBeUndefined();
  });

  it('is noted when the last word of the copies differs', async () => {
    const { rebuild } = await inspect(unloaded('1 0 R'), `${object(1, USABLE).trimEnd()}s\n<< >> endobj\n`);

    expect(rebuild).toMatchObject({ keptCopy: 1 });
  });

  it.each([
    ['are the same', 'en', undefined],
    ['differ at the end', 'fr', 1],
  ])('compares every one of many long copies, which %s', async (_, end, keptCopy) => {
    const body = (language: string) => {
      return `<< /Type /Catalog /Pages 2 0 R /Names [ ${'(name) '.repeat(1000)}] /Lang (${language}) >>`;
    };

    const [first, ...rest] = unloaded('1 0 R') as { objects: unknown[][] }[];
    const sections = [{ ...first, objects: [...pages, ...otherPages, ['catalogue', 1, body('en')]] }, ...rest];
    const { bytes } = xrefSectionsPdf({ sections }) as { bytes: Uint8Array };
    // Readers look for the last startxref near the end of the file.
    const startxref = /startxref\s+\d+\s+%%EOF\s*$/.exec(new TextDecoder().decode(bytes))?.[0];
    const { rebuild } = await inspect(sections, `${object(1, body('en')).repeat(7)}${object(1, body(end))}${startxref}`);

    expect(rebuild?.keptCopy).toBe(keptCopy);
  });

  it.each([
    ['nothing PDFium looks up is in that stream', '[1 4]', undefined],
    ['something refers to the catalogue', '1 0 R', 30],
    // PDFium opens the file with the page of the older stream's catalogue.
    ['something refers to another object in that stream', '9 0 R', 30],
  ])('may be in an older copy of its object stream: %s', async (_, width, keptCopy) => {
    const { rebuild } = await inspect([
      {
        format: 'stream',
        objects: [
          ...pages,
          ...otherPages,
          [
            'older',
            30,
            [
              [1, USABLE],
              [9, '[1 4]'],
            ],
          ],
        ],
        stream: { id: 21, keys: STREAM_KEYS, rows: { 1: 'older.1', ...allEntries, 9: 'older.9', 30: 'older' } },
      },
      {
        objects: [
          [
            'newer',
            30,
            [
              [1, OTHER],
              [9, '[1 4]'],
            ],
          ],
        ],
        stream: { id: 20, keys: `/Size 60 /W ${width}`, rows: {} },
        table: { 30: 'newer' },
      },
    ]);

    expect(rebuild?.keptCopy).toBe(keptCopy);
  });

  it('may be in an older copy of its object stream that an array packed in another one refers to', async () => {
    // PDFium opens the file with the page of the older stream's catalogue.
    const members = (body: string) => {
      return [
        [1, body],
        [9, '1'],
      ];
    };

    const { rebuild } = await inspect([
      {
        format: 'stream',
        objects: [...pages, ...otherPages, ['older', 30, members(USABLE)], ['widths', 31, [[5, '[ 9 0 R 4 ]']], 0, true]],
        stream: {
          id: 21,
          keys: STREAM_KEYS,
          rows: { 1: 'older.1', ...allEntries, 5: 'widths.5', 9: 'older.9', 30: 'older', 31: 'widths' },
        },
      },
      {
        objects: [['newer', 30, members(OTHER)]],
        stream: { id: 20, keys: '/Size 60 /W 5 0 R', rows: {} },
        table: { 30: 'newer' },
      },
    ]);

    expect(rebuild).toMatchObject({ keptCopy: 30, limited: true, reason: 'xrefstm-rebuild' });
  });

  it('is noted when the inspector cannot tell what PDFium reads the last copy as', async () => {
    // PDFium leaves object number 0 out of the stream's index. It opens the file with the page of the first copy.
    const { rebuild } = await inspect([
      { objects: [...pages, ...otherPages, catalogue], table: { 1: 'catalogue', ...allEntries } },
      {
        objects: [
          [
            'newer',
            30,
            [
              [0, '7'],
              [1, OTHER],
            ],
          ],
        ],
        stream: { id: 21, keys: `${STREAM_KEYS} /Prev 1 0 R`, rows: { 1: 'newer.1', 30: 'newer' } },
        table: {},
      },
      { objects: [], stream: { id: 20, keys: '/Size 60 /W [1 4]', rows: {} }, table: {} },
    ]);

    expect(rebuild).toMatchObject({ keptCopy: 1, limited: true, reason: 'xrefstm-rebuild' });
  });

  it('is not noted when the only copy is one the inspector cannot tell how PDFium reads', async () => {
    const { rebuild } = await inspect([
      {
        format: 'stream',
        objects: [
          ...pages,
          [
            'only',
            30,
            [
              [0, '7'],
              [1, USABLE],
            ],
          ],
          ['referring', 10, '<< /X 1 0 R >>'],
        ],
        stream: { id: 21, keys: STREAM_KEYS, rows: { 1: 'only.1', ...pageEntries, 10: 'referring', 30: 'only' } },
      },
      { objects: [], stream: { id: 20, keys: '/Size 60 /W [1 4]', rows: {} }, table: {} },
    ]);

    expect(rebuild ?? {}).not.toHaveProperty('keptCopy');
  });

  it('is not noted when a section the inspector cannot read is all there is, and the file has no object streams', async () => {
    const { rebuild } = await inspect([
      { objects: [...pages, catalogue, ['referring', 10, '<< /X 1 0 R >>']], table: { 1: 'catalogue', ...pageEntries } },
      { format: 'stream', objects: [], stream: { id: 21, keys: `${STREAM_KEYS} /Index 7 0 R`, rows: {} } },
      { objects: [], stream: { id: 22, keys: '/Size 60 /W [1 4]', rows: {} }, table: {} },
    ]);

    expect(rebuild ?? {}).not.toHaveProperty('keptCopy');
  });

  it('does not hide the entry PDFium keeps for the catalogue in an encrypted file', async () => {
    const { rebuild, warnings } = await inspect(
      [
        {
          format: 'stream',
          objects: [...pages, ...otherPages, ['older', 30, [[1, USABLE]]], ['referring', 10, '<< /X 1 0 R >>']],
          stream: { id: 21, keys: STREAM_KEYS, rows: { 1: 'older.1', ...allEntries, 10: 'referring', 30: 'older' } },
        },
        {
          objects: [['newer', 30, [[1, OTHER]]]],
          stream: { id: 22, keys: '/Size 60 /W [1 4]', rows: {} },
          table: { 1: 'free', 30: 'newer' },
        },
      ],
      '',
      true
    );

    expect(rebuild).toMatchObject({ catalogue: '1 0', keptCopy: 30, limited: true });
    expect(warnings).toMatch(new RegExp(`Object 1 0: the cross-references give .* object stream 30\\..*${mayKeep(30)}`));
  });

  it.each([
    [false, 1],
    [true, undefined],
  ])('may be packed in an object stream, unless that is encrypted (%s)', async (encrypt, keptCopy) => {
    // PDFium opens the file with the page of the packed copy, and the encrypted one with that of the newer copy.
    const { rebuild } = await inspect(
      [
        {
          format: 'stream',
          objects: [...pages, ...otherPages, ['older', 30, [[1, USABLE]]]],
          stream: { id: 21, keys: STREAM_KEYS, rows: { 1: 'older.1', ...allEntries, 30: 'older' } },
        },
        {
          objects: [['newer', 1, OTHER]],
          stream: { id: 20, keys: '/Size 60 /W 1 0 R', rows: {} },
          table: { 1: 'newer' },
        },
      ],
      '',
      encrypt
    );

    expect(rebuild?.keptCopy).toBe(keptCopy);
  });

  it('is not noted when the only copy is outside the object streams of an encrypted file', async () => {
    const { rebuild } = await inspect(
      [
        { objects: [...pages, catalogue, ['referring', 10, '<< /X 1 0 R >>']], table: { 1: 'catalogue', ...pageEntries } },
        { format: 'stream', objects: [], stream: { id: 21, keys: `${STREAM_KEYS} /Index 7 0 R`, rows: {} } },
        { objects: [], stream: { id: 22, keys: '/Size 60 /W [1 4]', rows: {} }, table: {} },
      ],
      '',
      true
    );

    expect(rebuild ?? {}).not.toHaveProperty('keptCopy');
  });

  it('does not hide that a number has no object after the rebuild', async () => {
    const newest = { objects: [['five', 5, '(text)']], table: { 5: 'five' } };
    const { rebuild, warnings } = await inspect(unloaded('1 0 R', newest), `${object(1, OTHER)}5 0 obj\nendobj\n`);

    expect(rebuild).toMatchObject({ keptCopy: 1, limited: true });
    expect(warnings).toContain('the inspector finds no object for a number PDFium reads after it rebuilds');
  });

  it('is noted for a catalogue without an entry when only a section the inspector cannot read may list it', async () => {
    const { rebuild } = await inspect(
      [
        {
          format: 'stream',
          objects: [...pages, ...otherPages, ['packed', 30, [[1, USABLE]]]],
          stream: { id: 20, keys: STREAM_KEYS, rows: { 1: 'packed.1', ...allEntries, 30: 'packed' } },
        },
        { format: 'stream', objects: [], stream: { id: 21, keys: `${STREAM_KEYS} /Index 1 0 R`, rows: {} } },
        { objects: [], table: {} },
      ],
      object(1, OTHER)
    );

    expect(rebuild).toMatchObject({ keptCopy: 1, limited: true, reason: 'unlisted-root' });
  });

  it('is noted when PDFium had read the catalogue on its way to a page', async () => {
    // PDFium opens the file with the page of the copy it had read.
    const { rebuild, warnings } = await inspect(withoutPages, object(1, '<< /X 1 0 R /Type /Catalog /Pages 2 0 R /Lang (en) >>'));

    expect(rebuild).toMatchObject({ keptCopy: 1, limited: true, reason: 'pages' });
    expect(warnings).toContain(mayKeep(1));
  });

  it.each([
    ['a dictionary', OTHER],
    ['a number', '42'],
  ])('does not mean PDFium may not open the file when the last trailer names a dictionary and the other copy is %s', async (_, older) => {
    const { issues, notes, rebuild, tailOffset, warnings } = await inspect(
      [
        {
          objects: [...pages, ...otherPages, catalogue, ['older', 9, older], ['referring', 10, '<< /X 9 0 R >>']],
          table: { ...allEntries, 9: 'older' },
        },
      ],
      object(9, USABLE) + trailer('9 0 R')
    );

    expect(rebuild).toMatchObject({ keptCopy: 9, limited: true, root: '9 0' });
    expect(rebuild).not.toHaveProperty('unusableCatalogue');
    expect(new Set(pdfiumTitles(issues))).toEqual(
      new Set(['Chrome may read the main record differently', 'Chrome reads some objects differently'])
    );
    expect(warnings).toMatch(new RegExp(`Object 9 0: .* at offset ${tailOffset}\\. .* ${mayKeep(9)}`));
    expect(warnings).toContain('PDFium may read a different catalogue. The last trailer in the file names object 9 0.');
    expect(warnings).toContain("or have none if that copy isn't a dictionary");
    expect(`${warnings} ${notes}`).not.toContain('open the file');
    expect(notes).toContain('PDFium may have read another copy of object 9 before the rebuild');
  });

  it('still means PDFium may not open the file when the last trailer names a number', async () => {
    const { issues, notes, rebuild, warnings } = await inspect(
      [
        {
          objects: [...pages, catalogue, ['older', 9, USABLE], ['referring', 10, '<< /X 9 0 R >>']],
          table: { ...pageEntries, 9: 'older' },
        },
      ],
      object(9, '42') + trailer('9 0 R')
    );

    expect(rebuild).toMatchObject({ limited: true, unusableAfterRebuild: 'trailer', unusableCatalogue: 'possible' });
    expect(rebuild).not.toHaveProperty('keptCopy');
    expect(pdfiumTitles(issues)).toContain('Chrome may find no usable main record');
    expect(warnings).toContain(MAY_NOT_OPEN);
    expect(notes).toContain('PDFium may not open the file');
  });
});

describe('an object stream PDFium read before the rebuild', () => {
  // PDFium keeps the copy it read, although the scan finds a later one.
  const kept = (first: string, second: string): Sections => {
    return [
      {
        format: 'stream',
        objects: [
          ...pages,
          [
            'older',
            8,
            [
              [1, first],
              [9, second],
            ],
          ],
        ],
        stream: { id: 20, keys: STREAM_KEYS, rows: { 1: 'older.1', ...pageEntries, 8: 'older' } },
      },
      { objects: [], table: { 1: 'free' } },
    ];
  };

  const packed = (id: number, header: string, body: string) => {
    return object(
      id,
      `<< /Type /ObjStm /N 1 /First ${header.length} /Length ${header.length + body.length} >>\nstream\n${header}${body}\nendstream`
    );
  };

  it('may still hold the object the kept catalogue refers to', async () => {
    const { rebuild, warnings } = await inspect(kept('9 0 R', USABLE), packed(8, '9 0 ', '42'));

    expect(rebuild).toMatchObject({ limited: true });
    expect(rebuild).not.toHaveProperty('unusableCatalogue');
    expect(warnings).not.toContain('open the file');
  });

  it.each([
    ['is not named as the catalogue when it is only in the later copy', 8, { limited: true, unusableCatalogue: 'possible' }],
    ['is named when it is in another stream', 30, { root: '12 0' }],
  ])('means an object %s', async (_, id, result) => {
    const { rebuild } = await inspect(kept('42', 'null'), packed(id, '12 0 ', USABLE) + trailer('12 0 R'));

    expect(rebuild).toMatchObject(result);

    if (id === 8) {
      expect(rebuild).not.toHaveProperty('root');
    }
  });

  it.each([
    ['the /Length of the stream', 9, object(9, USABLE) + trailer('9 0 R'), true],
    ['another number', 9, object(12, USABLE) + trailer('12 0 R'), false],
  ])('says PDFium may keep another copy of the object the last trailer names when that is %s', async (_, length, tail, isKept) => {
    const { rebuild } = await inspect(
      [
        {
          format: 'stream',
          objects: [
            ...pages,
            ['older', 8, `<< /Type /ObjStm /N 1 /First 4 /Length ${length} 0 R >>\nstream\n1 0 42\nendstream`],
            ['length', 9, '6'],
          ],
          stream: { id: 20, keys: STREAM_KEYS, rows: { 1: [2, 8, 0], ...pageEntries, 8: 'older', 9: 'length' } },
        },
        { objects: [], table: { 1: 'free' } },
      ],
      tail
    );

    expect(rebuild).toMatchObject(isKept ? { keptCopy: 9, limited: true, root: '9 0' } : { root: '12 0' });
    expect(rebuild).not.toHaveProperty(isKept ? 'unusableCatalogue' : 'keptCopy');
  });
});
