import { describe, expect, it } from 'vitest';

import type { PdfDocumentInfo, PdfObjectRecord } from '../src/lib/pdf/types';

// @ts-expect-error local JavaScript fixtures have no declarations
import { xrefSectionsPdf } from '../scripts/fixtures/action-fixtures.mjs';
// @ts-expect-error local JavaScript fixtures have no declarations
import { ENCRYPT_TRAILER, PASSWORD_TRAILER } from '../scripts/fixtures/encrypt-fixture.mjs';
// @ts-expect-error local JavaScript fixtures have no declarations
import { classicPdf } from '../scripts/fixtures/pdf-fixtures.mjs';
import { documentActions } from '../src/lib/pdf/document-actions';
import { PdfInspector } from '../src/lib/pdf/inspector';
import { documentIssues } from '../src/lib/pdf/issues';
import { growth, LINEAR_GROWTH } from './growth';

const CATALOGUE = '<< /Type /Catalog /Pages 2 0 R >>';
const PAGES = '<< /Type /Pages /Kids [3 0 R] /Count 1 >>';
const page = (size: number) => {
  return `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${size} ${size}] >>`;
};

const OBJECTS = [
  ['catalogue', 1, CATALOGUE],
  ['pages', 2, PAGES],
  ['page', 3, page(200)],
];
const ROWS = { 1: 'catalogue', 2: 'pages', 3: 'page' };
const UPDATE = { objects: [['info', 5, '<< /Title (Title) >>']], table: { 5: 'info' } };
const KEYS = '/Size 60 /W [1 4 2]';
const JUNK = `${'x'.repeat(19)}\n`;
const GAP_NOTE = /^Cross-reference sections: whitespace or a comment .+PDFium may read different copies of objects\.$/;
/** A later copy of the page that no section lists. PDFium only shows it when it rebuilds the cross-references. */
const LATER_PAGE = `3 0 obj\n${page(300)}\nendobj\n`;

const bytesOf = (text: string) => {
  return new Uint8Array(Buffer.from(text, 'latin1'));
};

const textOf = (bytes: Uint8Array) => {
  return Buffer.from(bytes).toString('latin1');
};

/** The file with the later page before its last startxref. */
const withLaterPage = (bytes: Uint8Array) => {
  const text = textOf(bytes);
  const at = text.lastIndexOf('startxref');

  return text.slice(0, at) + LATER_PAGE + text.slice(at);
};

const sectionsText = (sections: object[]) => {
  return withLaterPage(xrefSectionsPdf({ sections }).bytes);
};

/** Files whose section with the page comes after a gap, by what leads to it. */
const ROUTES: [string, (gap: string) => string][] = [
  [
    'startxref to a table',
    (gap) => {
      return sectionsText([{ gap, objects: OBJECTS, table: ROWS }]);
    },
  ],
  [
    'startxref to a cross-reference stream',
    (gap) => {
      return sectionsText([{ format: 'stream', objects: OBJECTS, stream: { gap, id: 8, keys: KEYS, rows: ROWS } }]);
    },
  ],
  [
    '/Prev to a table',
    (gap) => {
      return sectionsText([{ gap, objects: OBJECTS, table: ROWS }, UPDATE]);
    },
  ],
  [
    '/Prev to a cross-reference stream',
    (gap) => {
      return sectionsText([{ format: 'stream', objects: OBJECTS, stream: { gap, id: 8, keys: KEYS, rows: ROWS } }, UPDATE]);
    },
  ],
  [
    '/XRefStm to a cross-reference stream',
    (gap) => {
      return sectionsText([
        { objects: OBJECTS, table: { 1: 'catalogue', 2: 'pages' } },
        { ...UPDATE, stream: { gap, id: 8, keys: KEYS, rows: { 3: 'page' } } },
      ]);
    },
  ],
];

const SKIPPED: [string, string][] = [
  ['a space', ' '],
  ['a tab', '\t'],
  ['a line feed', '\n'],
  ['a form feed', '\f'],
  ['a carriage return', '\r'],
  ['a NUL', '\0'],
  ['0x80', '\x80'],
  ['0xFF', '\xff'],
  ['a comment', '% xref\n'],
  ['a comment that ends in a carriage return', '%\r'],
  ['whitespace and comments', '\r  \r\n% one\0\n\0%two\r\n '],
  ['4,000 spaces', ' '.repeat(4000)],
  ['a comment of 4,000 bytes', `%${'c'.repeat(4000)}\n`],
];

const NOT_SKIPPED: [string, string][] = [
  ['a vertical tab', '\v'],
  ['0xA0', '\xa0'],
  ['a letter', 'x '],
  ['the middle of a comment', 'note\n'],
  // A form feed doesn't end a comment, so this one ends after the word xref.
  ['a comment that ends in a form feed', '%\f'],
];

const open = (text: string) => {
  return new PdfInspector().open(bytesOf(text));
};

const pageBox = ({ objects, pages }: PdfDocumentInfo) => {
  return /\/MediaBox \[0 0 (\d+)/.exec(
    objects.find(({ id }) => {
      return id === pages[0];
    })?.source ?? ''
  )?.[1];
};

const actionNotes = (document: PdfDocumentInfo) => {
  return documentActions(
    document,
    new Map(
      document.objects.map((record): [string, PdfObjectRecord] => {
        return [record.id, record];
      })
    )
  ).notes;
};

describe.each(ROUTES)('a gap before the section, from %s', (_route, build) => {
  it.each(SKIPPED)('skips %s, as PDFium does', async (_case, gap) => {
    const document = await open(build(gap));

    expect(document.recovered).toBe(false);
    expect(pageBox(document)).toBe('200');
    expect(documentIssues(document)).toEqual([]);
    expect(actionNotes(document)).toEqual([]);
  });

  it.each(SKIPPED)('skips %s when the offsets count from a header with bytes before it', async (_case, gap) => {
    const document = await open(JUNK + build(gap));

    expect(document).toMatchObject({ recovered: false, xrefFromHeader: true });
    expect(pageBox(document)).toBe('200');
    expect(document.warnings).toEqual(['PDF header found at offset 20 (expected 0)']);
  });

  it.each(NOT_SKIPPED)('does not skip %s, and rebuilds the file or says that PDFium does', async (_case, gap) => {
    const document = await open(build(gap));

    if (document.recovered) {
      expect(pageBox(document)).toBe('300');
    } else {
      expect(pageBox(document)).toBeUndefined();
      expect(document.warnings.join('\n')).toContain('PDFium');
    }
  });
});

describe('a gap before a section', () => {
  it('rebuilds the file when /XRefStm leads to a table after it, as PDFium does', async () => {
    const older = { objects: OBJECTS, table: { 1: 'catalogue', 2: 'pages' } };
    const other = { gap: '  ', table: { 3: 'page' } };
    const text = textOf(xrefSectionsPdf({ sections: [older, other] }).bytes);
    // The newest section follows the oldest, and only its /XRefStm leads to the other table.
    const document = await open(
      sectionsText([older, other, { ...UPDATE, prev: text.indexOf('xref\n'), xrefStm: text.indexOf('  xref\n') }])
    );

    expect(document.recovered).toBe(true);
    expect(pageBox(document)).toBe('300');
  });

  it('reads one stream for two sections whose /XRefStm offsets lead into the gap before it', async () => {
    const first = { objects: OBJECTS, table: { 1: 'catalogue', 2: 'pages' } };
    const second = { ...UPDATE, stream: { gap: ' \n  ', id: 8, keys: KEYS, rows: { 3: 'page' } } };
    const at = textOf(xrefSectionsPdf({ sections: [first, second] }).bytes).indexOf(' \n  8 0 obj');
    const document = await open(sectionsText([first, second, { table: { 1: 'catalogue' }, xrefStm: at + 2 }]));

    expect(pageBox(document)).toBe('200');
    expect(document.warnings).toEqual([]);
  });

  it.each([
    ['startxref', 8, '300'],
    ['startxref', 9, '200'],
    ['/Prev', 8, '200'],
  ])('reads what PDFium does when %s is %i, by the header', async (from, offset, size) => {
    const { bytes, xref } = classicPdf([
      [1, CATALOGUE],
      [2, PAGES],
      [3, page(200)],
    ]);
    const text = textOf(bytes);
    const body = text.indexOf('1 0 obj');
    const section = text.slice(xref, text.lastIndexOf('startxref'));
    const table = section.replaceAll(/\d{10}(?= 00000 n)/g, (row) => {
      return String(Number(row) + section.length).padStart(10, '0');
    });
    const start = text.slice(0, body) + table + text.slice(body, xref) + LATER_PAGE;
    const newer = 'xref\n4 1\n0000000000 00001 f \ntrailer\n<< /Size 5 /Root 1 0 R /Prev 8 >>\n';
    const file = from === '/Prev' ? `${start}${newer}startxref\n${start.length}\n%%EOF\n` : `${start}startxref\n${offset}\n%%EOF\n`;

    expect(pageBox(await open(file))).toBe(size);

    const prefixed = await open(JUNK + file);

    expect(pageBox(prefixed)).toBe(size);
    expect(prefixed.warnings.join('\n')).not.toContain('Cross-reference offsets');
  });

  it('leads elsewhere from inside a comment than from before it', async () => {
    const start = xrefSectionsPdf({ sections: [{ gap: '%\n', objects: OBJECTS, table: ROWS }] });
    const at = textOf(start.bytes).indexOf('%\nxref');
    // The parser remembers where a gap ends at every 1,024 bytes. Here the newest /Prev leads to a space inside a comment, with a table
    // after it that only counts there, and that table's /Prev leads to the start of the comment.
    const inside = ` xref 4 0 trailer << /Size 60 /Root 1 0 R /Prev ${at} >> `;
    const gap = `${`%${'c'.repeat(1023 - at)}${inside}`.padEnd(2000, 'c')}\n`;
    const text = sectionsText([
      { gap, objects: OBJECTS, table: ROWS },
      { ...UPDATE, prev: 1024 },
    ]);
    const document = await open(text);

    expect(text.slice(1023, 1029)).toBe('c xref');
    expect(document.recovered).toBe(false);
    expect(pageBox(document)).toBe('200');
  });

  it('keeps the offset as written in the warning when no section follows', async () => {
    const text = sectionsText([{ gap: ' \n junk ', objects: OBJECTS, table: ROWS }, UPDATE]);
    const document = await open(text);

    expect(document.warnings).toContainEqual(expect.stringMatching(new RegExp(`^Error parsing xref at ${text.indexOf(' \n junk ')}:`)));
  });

  it('is not skipped when bytes come before the header and offsets count from the start of the file', async () => {
    // The header moves two bytes on, over the comment after it, so every offset still leads to the same place in the file.
    const text = ROUTES[0][1](' ').replace(/^%PDF-1.7\n%../, '\n\n%PDF-1.7\n%');
    const document = await open(text);

    expect(document.recovered).toBe(true);
    expect(pageBox(document)).toBe('300');
    expect(document.warnings).not.toContainEqual(expect.stringMatching(GAP_NOTE));
  });

  describe.each(ROUTES.slice(0, 2))('with wrong entries, from %s', (_route, build) => {
    /** The file with the entry for an object 5 bytes off, in a table or a cross-reference stream. */
    const withWrongEntry = (text: string, id: number) => {
      const offset = text.indexOf(`\n${id} 0 obj`) + 1;
      const row = (at: number) => {
        return `${String(at).padStart(10, '0')} 00000 n`;
      };

      const packedRow = (at: number) => {
        return `\x01${String.fromCharCode(at >>> 24, (at >>> 16) & 255, (at >>> 8) & 255, at & 255)}\0\0`;
      };

      return text.replace(row(offset), row(offset + 5)).replace(packedRow(offset), packedRow(offset + 5));
    };

    it.each([
      ['catalogue', 1],
      ['page tree', 2],
    ])('rebuilds the file when the entry for the %s is wrong, as PDFium does', async (_case, id) => {
      const document = await open(withWrongEntry(build('\n\n'), id));

      expect(document.recovered).toBe(true);
      expect(pageBox(document)).toBe('300');
    });

    it('rebuilds the file when the entry for a page is wrong, and says PDFium may read other copies', async () => {
      const document = await open(withWrongEntry(build('\n\n'), 3));

      expect(document.recovered).toBe(true);
      expect(pageBox(document)).toBe('300');
      expect(document.warnings).toContainEqual(expect.stringMatching(GAP_NOTE));
    });
  });

  it.each([
    ['right', 0, '200'],
    ['wrong', 5, '300'],
  ])("reads what PDFium does when the oldest table's first entry is %s", async (_case, by, size) => {
    const [, pages, first] = OBJECTS;
    const objects = [['unused', 1, '<< /Title (Unused) >>'], pages, first, ['catalogue', 4, CATALOGUE]];
    const table = { 1: 'unused', 2: 'pages', 3: 'page', 4: 'catalogue' };
    const text = sectionsText([{ gap: ' ', objects, table }]).replace('/Root 1 0 R', '/Root 4 0 R');
    const offset = text.indexOf('\n1 0 obj') + 1;
    const document = await open(text.replace(`${offset} 00000 n`, `${offset + by} 00000 n`));

    expect(document.recovered).toBe(by > 0);
    expect(pageBox(document)).toBe(size);
  });

  it('rebuilds the file when a table numbers its first row 1, as PDFium does', async () => {
    const { bytes } = classicPdf([
      [1, CATALOGUE],
      [2, PAGES],
      [3, page(200)],
    ]);
    const document = await open(withLaterPage(bytes).replace('xref\n0 4', '\nxref\n1 4'));

    expect(document.recovered).toBe(true);
    expect(pageBox(document)).toBe('300');
  });

  it('rebuilds the file when PDFium keeps an older entry for the page tree, and it is wrong', async () => {
    const [catalogue, , first] = OBJECTS;
    const older = { objects: [catalogue, ['older pages', 2, PAGES, 1], first], table: { 1: 'catalogue', 2: 'older pages', 3: 'page' } };
    const newer = { gap: ' ', objects: [['pages', 2, PAGES]], table: { 2: 'pages' } };
    const text = sectionsText([older, newer]);
    const offset = text.indexOf('\n2 1 obj') + 1;
    const document = await open(text.replace(`${offset} 00001 n`, `${offset + 5} 00001 n`));

    expect(document.recovered).toBe(true);
    expect(pageBox(document)).toBe('300');
  });

  it('rebuilds the file when a table frees the page tree with generation 0, although PDFium keeps the older entry', async () => {
    const document = await open(
      sectionsText([
        { objects: OBJECTS, table: ROWS },
        { gap: ' ', table: { 2: 'free' } },
      ])
    );

    expect(document.recovered).toBe(true);
    expect(document.pages).toHaveLength(1);
  });

  it('rebuilds the file when an /XRefStm leads to a table, as PDFium does', async () => {
    const older = { objects: OBJECTS, table: ROWS };
    const at = textOf(xrefSectionsPdf({ sections: [older] }).bytes).indexOf('xref\n');
    const document = await open(sectionsText([older, { ...UPDATE, gap: ' ', xrefStm: at }]));

    expect(document.recovered).toBe(true);
    expect(pageBox(document)).toBe('300');
  });

  it.each([
    [
      'to its own section',
      (at: number) => {
        return { gap: ' ', xrefStm: at + 1 };
      },
    ],
    [
      'to a stream with a negative /Prev',
      () => {
        return { gap: ' ', stream: { id: 8, keys: `${KEYS} /Prev -1`, rows: { 6: 'info' } } };
      },
    ],
  ])('rebuilds the file when an /XRefStm leads %s, as PDFium does', async (_case, newest) => {
    const older = { objects: OBJECTS, table: ROWS };
    const build = (at: number) => {
      return textOf(xrefSectionsPdf({ sections: [older, { ...UPDATE, ...newest(at) }] }).bytes);
    };

    const document = await open(withLaterPage(bytesOf(build(build(100).lastIndexOf(' xref\n')))));

    expect(document.recovered).toBe(true);
    expect(pageBox(document)).toBe('300');
  });

  it('rebuilds the file when the entry for the page tree leads to a long run of spaces before another object', async () => {
    const [catalogue, , first] = OBJECTS;
    const text = sectionsText([{ gap: ' ', objects: [['pages', 2, PAGES], catalogue, first], table: ROWS }]);
    const run = ' '.repeat(1100);
    const spaced = text.replace('3 0 obj', `${run}3 0 obj`);
    const at = text.indexOf('3 0 obj');
    const row = (offset: number) => {
      return `${String(offset).padStart(10, '0')} 00000 n`;
    };

    const wrong = spaced.replace(row(text.indexOf('2 0 obj')), row(at)).replace(/startxref\n(\d+)/, (_match, offset: string) => {
      return `startxref\n${Number(offset) + run.length}`;
    });
    const document = await open(wrong);

    expect(document.recovered).toBe(true);
    expect(pageBox(document)).toBe('300');
  });

  it.each([
    ['an index its object stream does not have', 7],
    ['the index of another object', 0],
  ])('rebuilds the file when the entry for the page tree gives %s', async (_case, index) => {
    const [catalogue, , first] = OBJECTS;
    const packed = [
      [6, page(400)],
      [2, PAGES],
    ];
    const objects = [catalogue, ['packed', 4, packed], first];
    const stream = { gap: ' ', id: 8, keys: KEYS, rows: { 1: 'catalogue', 2: [2, 4, index], 3: 'page', 4: 'packed' } };
    const document = await open(sectionsText([{ format: 'stream', objects, stream }]));

    expect(document).toMatchObject({ pages: ['3 0'], recovered: true });
  });

  it('rebuilds the file when the page tree is not a dictionary, as PDFium does', async () => {
    const [catalogue, , first] = OBJECTS;
    const objects = [catalogue, ['number', 2, '42'], first, ['pages', 2, PAGES]];
    const document = await open(sectionsText([{ gap: ' ', objects, table: { 1: 'catalogue', 2: 'number', 3: 'page' } }]));

    expect(document).toMatchObject({ pages: ['3 0'], recovered: true });
  });

  it('rebuilds the file when a section lists a number twice, as PDFium may use the other row', async () => {
    const text = sectionsText([{ gap: ' ', objects: OBJECTS, table: ROWS }]);
    const row = /2 1\n\d{10} 00000 n \n/.exec(text)?.[0] ?? '';
    const document = await open(text.replace(row, row + row));

    expect(document.recovered).toBe(true);
  });

  it('rebuilds an encrypted file when the sections do not lead to its /Encrypt dictionary', async () => {
    const dictionary = ENCRYPT_TRAILER.slice(ENCRYPT_TRAILER.indexOf('<<'), ENCRYPT_TRAILER.lastIndexOf('>>') + 2);
    const objects = [...OBJECTS, ['encrypt', 9, 'null']];
    const text = withLaterPage(xrefSectionsPdf({ encrypt: true, sections: [{ gap: ' ', objects, table: ROWS }] }).bytes);
    const at = text.lastIndexOf('startxref');
    const referenced = text.replace(dictionary, '9 0 R');
    const document = await open(
      `${referenced.slice(0, at - (text.length - referenced.length))}9 0 obj\n${dictionary}\nendobj\n${text.slice(at)}`
    );

    expect(document).toMatchObject({ encrypted: true, locked: false, recovered: true });
    expect(document.pages).toHaveLength(1);
  });

  it.each([
    ['page', 3],
    ['content stream', 4],
  ])('keeps the %s in the file when a table frees it with generation 0, as PDFium does', async (_case, id) => {
    const [catalogue, pages] = OBJECTS;
    const objects = [
      catalogue,
      pages,
      ['page', 3, page(200).replace(' >>', ' /Contents 4 0 R >>')],
      ['contents', 4, '<< /Length 1 >>\nstream\nq\nendstream'],
    ];
    const older = { objects, table: { ...ROWS, 4: 'contents' } };
    const document = await open(textOf(xrefSectionsPdf({ sections: [older, { gap: ' ', table: { [id]: 'free' } }] }).bytes));

    expect(pageBox(document)).toBe('200');
    expect(
      document.objects.map((record) => {
        return record.id;
      })
    ).toEqual(['1 0', '2 0', '3 0', '4 0']);
  });

  it.each<[string, (text: string) => string]>([
    [
      'rows of 19 bytes',
      (text) => {
        return text.replaceAll(' n \n', ' n\n');
      },
    ],
    [
      'a subsection for object 99999999',
      (text) => {
        return text.replace('\ntrailer', '\n99999999 0\ntrailer');
      },
    ],
    [
      'no space after xref',
      (text) => {
        return text.replace(' xref\n0 1', ' xref0 1');
      },
    ],
    [
      'an entry with offset 0 for the catalogue',
      (text) => {
        return text.replace(/1 1\n\d{10}/, '1 1\n0000000000');
      },
    ],
    [
      '5,000 bytes after the end of the file',
      (text) => {
        return text + '\n'.repeat(5000);
      },
    ],
    [
      'nothing after the startxref offset',
      (text) => {
        return text.replace(/\n%%EOF\n$/, '');
      },
    ],
  ])('rebuilds the file for a table with %s, as PDFium does', async (_case, change) => {
    const document = await open(change(sectionsText([{ gap: ' ', objects: OBJECTS, table: ROWS }])));

    expect(document.recovered).toBe(true);
    expect(pageBox(document)).toBe('300');
  });

  it.each([
    ['startxref', '/Size -1 /W [1 4 2]'],
    ['startxref', '/Size 25165826 /W [1 4 2]'],
    ['startxref', '/Size 60 /W [1 4 2 0]'],
    ['/Prev', '/Size -1 /W [1 4 2]'],
  ])('rebuilds the file for a cross-reference stream after a gap from %s with %s, as PDFium does', async (from, keys) => {
    const section = { format: 'stream', objects: OBJECTS, stream: { gap: ' ', id: 8, keys, rows: ROWS } };
    const document = await open(sectionsText(from === '/Prev' ? [section, UPDATE] : [section]));

    expect(document.recovered).toBe(true);
    expect(pageBox(document)).toBe('300');
  });

  it.each([
    [5, false, '200'],
    [4, true, '300'],
  ])('reads what PDFium does when the page tree is in object stream 4 and /Size is %i', async (size, recovered, box) => {
    const [catalogue, , first] = OBJECTS;
    const objects = [catalogue, ['packed', 4, [[2, PAGES]]], first];
    const stream = { gap: ' ', id: 8, keys: `/Size ${size} /W [1 4 2]`, rows: { 1: 'catalogue', 2: 'packed.2', 3: 'page', 4: 'packed' } };
    const document = await open(sectionsText([{ format: 'stream', objects, stream }]));

    expect(document.recovered).toBe(recovered);
    expect(pageBox(document)).toBe(box);
  });

  it.each([
    ['table', { gap: ' ', objects: OBJECTS, table: ROWS }],
    ['stream', { format: 'stream', objects: OBJECTS, stream: { gap: ' ', id: 8, keys: KEYS, rows: ROWS } }],
    ['hybrid', { gap: ' ', objects: OBJECTS, stream: { id: 8, keys: KEYS, rows: { 3: 'page' } }, table: { 1: 'catalogue', 2: 'pages' } }],
    ['rebuilt', { gap: ' ', objects: OBJECTS, table: { ...ROWS, 2: 20 } }],
  ])('gives the format %s', async (format, section) => {
    const older = { objects: [['first page', 3, page(100)]], table: { 3: 'first page' } };
    const document = await open(sectionsText([older, section]));

    expect(document.xrefFormat).toBe(format);
  });

  describe('with many sections', () => {
    const manySections = (gap: string, count: number) => {
      const text = textOf(xrefSectionsPdf({ sections: [{ gap, objects: OBJECTS, table: ROWS }] }).bytes);
      const parts = [text];
      let end = text.length;
      let prev = text.indexOf(`\n${gap}xref\n`) + 1;

      for (let i = 1; i < count; i++) {
        const section = `xref\n5 0\ntrailer\n<< /Size 60 /Root 1 0 R /Prev ${prev} >>\n`;

        prev = end;
        end += section.length;
        parts.push(section);
      }

      return `${parts.join('')}${LATER_PAGE}startxref\n${prev}\n%%EOF\n`;
    };

    it.each([
      [10_000, '200'],
      [10_001, '300'],
    ])('checks whether PDFium loads up to 10,000 sections after a gap, and rebuilds the file past that: %i', async (count, box) => {
      const document = await open(manySections(' ', count));

      expect(document.recovered).toBe(box === '300');
      expect(pageBox(document)).toBe(box);
    });

    it('reads more than 10,000 sections by offsets that count from the header, without a gap', async () => {
      const document = await open(JUNK + manySections('', 10_001));

      expect(document.recovered).toBe(false);
      expect(pageBox(document)).toBe('200');
    });
  });

  describe('in a file whose offsets lead to its sections, but PDFium may not find them', () => {
    // PDFium looks for startxref in the last 4,096 bytes.
    const tail = ' '.repeat(5000);
    /** Whitespace just before an object that isn't a cross-reference section. */
    const beforeObject = textOf(xrefSectionsPdf({ sections: [{ objects: OBJECTS, table: ROWS }] }).bytes).indexOf('\n2 0 obj');

    it.each<[string, object[]]>([
      ['a /Prev that leads to an object', [{ objects: OBJECTS, prev: beforeObject, table: ROWS }]],
      ['the /XRefStm of the oldest section, which leads to an object', [{ objects: OBJECTS, table: ROWS, xrefStm: beforeObject }]],
      ['the /XRefStm of an oldest section with a newer one', [{ objects: OBJECTS, table: ROWS, xrefStm: beforeObject }, UPDATE]],
    ])('keeps the sections after whitespace from %s', async (_case, sections) => {
      const document = await open(sectionsText(sections) + tail);

      expect(document.recovered).toBe(false);
      expect(pageBox(document)).toBe('200');
      expect(document.warnings).not.toContainEqual(expect.stringMatching(GAP_NOTE));
      expect(document.warnings).toContainEqual(expect.stringMatching(/^Error parsing (?:xref|\/XRefStm) at/));
    });

    it("keeps the sections after whitespace from the /Prev of an /XRefStm stream, which PDFium doesn't follow", async () => {
      const stream = { id: 8, keys: `${KEYS} /Prev 0000000000`, rows: {} };
      const text = sectionsText([
        { objects: OBJECTS, table: ROWS },
        { ...UPDATE, stream },
      ]);
      const document = await open(text.replace('/Prev 0000000000', `/Prev ${String(text.indexOf('\nxref')).padStart(10, '0')}`) + tail);

      expect(document.recovered).toBe(false);
      expect(pageBox(document)).toBe('200');
      expect(document.warnings).toEqual([]);
    });

    const base = { objects: OBJECTS, table: ROWS };
    const gapped = { gap: ' ', id: 8, keys: KEYS, rows: {} };

    it.each<[string, object[]]>([
      ['of the oldest section', [{ ...base, stream: gapped }]],
      ["that the parser can't read", [base, { ...UPDATE, stream: { ...gapped, keys: '/W [1 4 2]' } }]],
    ])('keeps the sections when only an /XRefStm stream %s comes after a gap', async (_case, sections) => {
      const document = await open(sectionsText(sections) + tail);

      expect(document.recovered).toBe(false);
      expect(pageBox(document)).toBe('200');
    });

    it('keeps the sections when only the /XRefStm of a cross-reference stream leads to a gap', async () => {
      const newest = { format: 'stream', objects: [], stream: { ...gapped, gap: undefined, id: 9, keys: `${KEYS} /XRefStm 0000000000` } };
      const text = sectionsText([base, { ...UPDATE, stream: { ...gapped, gap: undefined } }, newest]);
      const document = await open(
        text.replace('/XRefStm 0000000000', `/XRefStm ${String(text.indexOf('\n8 0 obj')).padStart(10, '0')}`) + tail
      );

      expect(document.recovered).toBe(false);
      expect(pageBox(document)).toBe('200');
    });
  });

  describe('with a page tree that only an /XRefStm stream after a gap lists, at a wrong offset', () => {
    const pagesAt: number = xrefSectionsPdf({ sections: [{ objects: OBJECTS, table: ROWS }] }).offsets.pages;
    const hybrid = {
      objects: OBJECTS,
      stream: { gap: ' ', id: 8, keys: KEYS, rows: { 2: [1, pagesAt + 5, 0] } },
      table: { 1: 'catalogue', 3: 'page' },
    };

    it('is rebuilt when a newer section names the same stream', async () => {
      const older = [{ table: {} }, hybrid];
      const xrefStm = xrefSectionsPdf({ sections: older }).offsets['stream 8'] - 1;
      const newest = { format: 'stream', stream: { id: 9, keys: KEYS, rows: {} }, xrefStm };
      const document = await open(sectionsText([...older, newest]));

      expect(document.recovered).toBe(true);
      expect(pageBox(document)).toBe('300');
    });

    it("is rebuilt when the section's /Prev leads to no section", async () => {
      const document = await open(sectionsText([{ ...hybrid, prev: pagesAt }]));

      expect(document.recovered).toBe(true);
      expect(pageBox(document)).toBe('300');
    });
  });

  it.each<[string, [number, string][], Record<number, string>, number]>([
    ['the page tree', [[2, PAGES]], { 2: 'packed.2' }, 1],
    ['one of two pages', [[6, page(210)]], { 2: 'pages', 6: 'packed.6' }, 2],
  ])('uses the sections when a scan leaves out %s, in a damaged object stream', async (_case, packed, rows, count) => {
    const [catalogue, , first] = OBJECTS;
    const pages = ['pages', 2, '<< /Type /Pages /Kids [3 0 R 6 0 R] /Count 2 >>'];
    const objects = [catalogue, ...(count === 2 ? [pages] : []), ['packed', 4, packed, 0, true], first];
    const stream = { id: 8, keys: KEYS, rows: { 1: 'catalogue', 3: 'page', 4: 'packed', ...rows } };
    const sections = [
      { gap: ' ', ...UPDATE },
      { format: 'stream', objects, stream },
    ];
    const bytes = Buffer.from(sectionsText(sections) + ' '.repeat(5000), 'latin1');

    // The last byte of the checksum.
    bytes[bytes.indexOf('\nendstream', bytes.indexOf('4 0 obj')) - 1] ^= 1;

    const document = await open(bytes.toString('latin1'));

    expect(document.recovered).toBe(false);
    expect(document.pages).toHaveLength(count);
    expect(pageBox(document)).toBe('200');
    expect(document.warnings).toContainEqual(expect.stringMatching(/a scan of the file found less, so it used the sections/));
  });

  it('is rebuilt when startxref leads to the gap, even when that gives no pages', async () => {
    const text = sectionsText([{ gap: ' ', objects: OBJECTS, table: ROWS }]).replace('2 0 obj', '7 0 obj');
    const document = await open(text);

    expect(document.recovered).toBe(true);
    expect(document.pages).toEqual([]);
  });

  it('uses the sections when a scan of the file finds no objects', async () => {
    const document = await open(textOf(xrefSectionsPdf({ sections: [{ gap: ' ', table: {} }, { table: {} }] }).bytes));

    expect(document.recovered).toBe(false);
    expect(document.warnings).toContainEqual(expect.stringMatching(/a scan of the file found less, so it used the sections/));
  });

  it('lists an object cut off before the next one in a rebuilt file', async () => {
    const text = sectionsText([{ gap: ' ', objects: OBJECTS, table: ROWS }, UPDATE]).replace(
      LATER_PAGE,
      `14 0 obj 15 0 obj\n<< >>\nendobj\n${LATER_PAGE}`
    );
    const document = await open(text + ' '.repeat(5000));

    expect(document.recovered).toBe(true);
    expect(
      document.warnings.filter((warning) => {
        return warning === 'Object 14 0 appears corrupted or truncated' || GAP_NOTE.test(warning);
      })
    ).toHaveLength(2);
  });

  it('leaves no warnings from the entries it tried in a rebuilt file', async () => {
    const [, , first] = OBJECTS;
    // The entry for the catalogue is right except for its generation, and the one for the page tree is wrong.
    const objects = [['catalogue', 1, CATALOGUE, 1], ['pages', 2, PAGES], first];
    const text = sectionsText([{ gap: ' ', objects, table: { 1: 'catalogue', 2: 20, 3: 'page' } }]);
    const document = await open(text.replace(' 00001 n', ' 00000 n'));

    expect(document.recovered).toBe(true);
    expect(document.warnings.join('\n')).not.toContain('Generation mismatch');
  });

  it.each([
    ['is not encrypted', false, undefined, false],
    ['is encrypted', true, undefined, false],
    ['is locked', true, PASSWORD_TRAILER, true],
  ])('keeps the entries when the catalogue is in an object stream and the file %s', async (_case, encrypt, trailer, locked) => {
    const packed = [
      [1, CATALOGUE],
      [2, PAGES],
    ];
    const objects = [
      ['packed', 4, packed],
      ['page', 3, page(200)],
    ];
    const stream = { gap: ' ', id: 8, keys: KEYS, rows: { 1: 'packed.1', 2: 'packed.2', 3: 'page', 4: 'packed' } };
    const text = withLaterPage(xrefSectionsPdf({ encrypt, sections: [{ format: 'stream', objects, stream }] }).bytes);
    const document = await open(trailer ? text.replace(ENCRYPT_TRAILER, trailer) : text);

    expect(document.recovered).toBe(false);
    expect(document.locked).toBe(locked);
    expect(document.warnings.join('\n')).not.toContain('Failed to parse');
    expect(pageBox(document)).toBe(locked ? undefined : '200');
  });

  it.each([
    ['leads to no section', 20],
    ['loops', undefined],
  ])('rebuilds the file when a later /Prev %s, as PDFium does', async (_case, prev) => {
    const sections = (at: number) => {
      return sectionsText([{ gap: ' \n', objects: OBJECTS, prev: at, table: ROWS }]);
    };
    // The loop's offset has as many digits as the placeholder.

    const document = await open(sections(prev ?? sections(100).indexOf(' \nxref')));

    expect(document.recovered).toBe(true);
    expect(pageBox(document)).toBe('300');
  });

  it.each([
    [
      'whitespace',
      (size: number) => {
        return ' '.repeat(size);
      },
    ],
    [
      'comments',
      (size: number) => {
        return '%\n'.repeat(size / 2);
      },
    ],
    [
      'spaces before a stream with a long dictionary',
      (size: number) => {
        return ' '.repeat(size);
      },
      (size: number) => {
        return `/X [${'0 '.repeat(size / 4)}] `;
      },
    ],
  ])('is read once however many /XRefStm offsets lead into it: %s', async (_case, fill, keys?: (size: number) => string) => {
    const ratio = await growth(
      100_000,
      (size) => {
        const start = '%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n';
        const stream = `8 0 obj\n<< /Type /XRef /Size 9 /W [1 1 1] /Index [8 0] ${keys?.(size) ?? ''}/Length 0 >>\nstream\n\nendstream\nendobj\n`;
        const parts = [start, fill(size), stream];
        const count = size / 500;
        let end = start.length + size + stream.length;
        let prev = '';

        for (let i = 0; i < count; i++) {
          const section = `xref\n1 1\n0000000009 00000 n \ntrailer\n<< /Size 9 /Root 1 0 R ${prev}/XRefStm ${start.length + i * 500} >>\n`;

          prev = `/Prev ${end} `;
          end += section.length;
          parts.push(section);
        }

        const text = `${parts.join('')}startxref\n${prev.slice(6, -1)}\n%%EOF\n`;

        // The parser remembers where gaps end for each array of bytes, so every open gets its own.
        return Array.from({ length: 40 }, () => {
          return bytesOf(text);
        });
      },
      async (files) => {
        for (const bytes of files) {
          await new PdfInspector().open(bytes);
        }
      }
    );

    expect(ratio).toBeLessThan(LINEAR_GROWTH);
  });
});
