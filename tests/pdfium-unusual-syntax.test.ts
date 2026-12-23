import { describe, expect, it } from 'vitest';

// @ts-expect-error Node ESM fixture generators have no declaration file.
import { xrefSectionsPdf } from '../scripts/fixtures/action-fixtures.mjs';
import { PdfInspector } from '../src/lib/pdf/inspector';

// PDFium (@embedpdf/engine) opens every file in this suite: it splits the unusual syntax otherwise than the inspector does, and
// finds a catalogue the inspector's rules say it can't.

const USABLE = '<< /Type /Catalog /Pages 2 0 R >>';
const OTHER = '<< /Type /Catalog /Pages 6 0 R >>';
const STREAM_KEYS = '/Size 60 /W [1 4 2]';

type Sections = object[];

const pages = [
  ['tree', 2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
  ['page', 3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>'],
  ['otherTree', 6, '<< /Type /Pages /Kids [7 0 R] /Count 1 >>'],
  ['otherPage', 7, '<< /Type /Page /Parent 6 0 R /MediaBox [0 0 300 300] >>'],
];
const catalogue = ['catalogue', 1, USABLE];
const pageEntries = { 2: 'tree', 3: 'page', 6: 'otherTree', 7: 'otherPage' };

/** PDFium keeps the catalogue free, so it rebuilds the cross-references. */
const freed: Sections = [
  { objects: [...pages, catalogue], table: { 1: 'freed', ...pageEntries } },
  { objects: [], table: { 1: 'catalogue' } },
];

/** PDFium keeps an older copy of the catalogue with a higher generation. */
const outranked = (body: string, others: unknown[] = [], entries = {}): Sections => {
  return [
    { objects: [['kept', 1, body, 1], ...pages, ...others], table: { 1: 'kept', ...pageEntries, ...entries } },
    { objects: [catalogue], table: { 1: 'catalogue' } },
  ];
};

/** PDFium skips the entry for the page tree, finds no page and rebuilds the cross-references. */
const withoutPages: Sections = [
  {
    objects: [...pages, catalogue],
    stream: { id: 20, keys: STREAM_KEYS, rows: { 2: 'tree' } },
    table: { 1: 'catalogue', 3: 'page', 6: 'otherTree', 7: 'otherPage' },
  },
];

/** PDFium can't load an /XRefStm stream without a third field, and rebuilds the cross-references. */
const unloadable: Sections = [
  { objects: [...pages, catalogue], table: { 1: 'catalogue', ...pageEntries } },
  { objects: [], stream: { id: 20, keys: '/Size 60 /W [1 4]', rows: { 5: 'tree' } } },
];

const packedCopies = [
  'packed',
  30,
  [
    [1, USABLE],
    [9, OTHER],
  ],
];

/** Stream data that ends early for a reader that can't look up its length, and then gives it a later copy of the catalogue in an object stream. */
const HIDING = `x endstream endobj\n11 0 obj\n<< /Type /ObjStm /N 1 /First 4 /Length ${4 + USABLE.length} >>\nstream\n1 0 ${USABLE}\nendstream\nendobj\n12 0 obj\n<< /Length 0 >>\nstream\n`;

interface UnusualFile {
  sections: Sections;
  tail?: string;
  encrypt?: boolean;
  /** Text to replace once the file has its offsets. */
  replace?: [RegExp, string];
}

const open = async ({ replace, ...file }: UnusualFile) => {
  const { bytes } = xrefSectionsPdf(file) as { bytes: Uint8Array };
  const text = Buffer.from(bytes).toString('latin1');

  if (replace) {
    expect(text).toMatch(replace[0]);
  }

  const edited = replace ? text.replace(...replace) : text;

  return new PdfInspector().open(new Uint8Array(Buffer.from(edited, 'latin1')), 'unusual.pdf');
};

describe('a file with unusual syntax that PDFium opens', () => {
  it.each<[string, UnusualFile]>([
    // PDFium drops a trailer it can't read, and goes by the one before it.
    ['a bad hex string in the last trailer', { sections: freed, tail: 'trailer\n<< /Root 88 0 R /X <41 >>\n' }],
    ['a last trailer that ends in one bracket', { sections: freed, tail: 'trailer\n<< /Root 88 0 R >\n' }],
    [
      'a catalogue packed in an object stream inside data with a referenced /Length',
      {
        sections: [
          {
            objects: [
              ...pages,
              catalogue,
              ['number', 1, '42'],
              ['length', 40, String(HIDING.length)],
              ['hiding', 41, `<< /Length 40 0 R >>\nstream\n${HIDING}\nendstream`],
            ],
            table: { 1: 'freed', ...pageEntries, 40: 'length', 41: 'hiding' },
          },
          { objects: [], table: { 1: 'catalogue' } },
        ],
      },
    ],
    ['a last trailer with a malformed reference', { sections: freed, tail: 'trailer\n<< /Root 9R >>\n' }],
    [
      'a bad keyword in a last cross-reference stream',
      {
        sections: freed,
        tail: '50 0 obj\n<< /Type /XRef /Size 1 /W [1 1 1] /Index [0 0] /Root 88 0 R /X nul /Length 0 >>\nstream\n\nendstream\nendobj\n',
      },
    ],
    [
      'a second trailer keyword before the last dictionary',
      { encrypt: true, sections: withoutPages, tail: `trailer trailer\n<< /Root ${USABLE} >>\n` },
    ],
    [
      'a last trailer right after endstream',
      {
        sections: withoutPages,
        tail: '12 0 obj\n<< /Type /ObjStm /N 1 /First 4 /Length 6 >>\nstream\n9 0 42\nendstreamtrailer\n<< /Root 9 0 R >>\n',
      },
    ],
    // PDFium reads nothing for these numbers, so it takes the later copy.
    [
      'a kept catalogue that names an object number too high for PDFium',
      { sections: outranked('4294967295 0 R'), tail: `1 5 obj\n${USABLE}\nendobj\n` },
    ],
    [
      'a kept catalogue that leads to an object number too high for PDFium',
      { sections: outranked('9 0 R', [['nine', 9, '4294967295 0 R']], { 9: 'nine' }), tail: `9 0 obj\n${USABLE}\nendobj\n` },
    ],
    [
      'a malformed free row in an xref table',
      {
        replace: [/0000000000 00001 f /, '000000000000000 f '],
        sections: [
          {
            format: 'stream',
            objects: [...pages, ['packed', 10, [[1, '9 0 R']]], ['nine', 9, '42']],
            stream: { id: 30, keys: STREAM_KEYS, rows: { 1: 'packed.1', ...pageEntries, 9: 'nine', 10: 'packed' } },
          },
          { objects: [], table: { 1: 'freed' } },
        ],
        tail: `1 5 obj\n9 0 R\nendobj\n9 0 obj\n${OTHER}\nendobj\n`,
      },
    ],
    [
      'a broken dictionary before the data of an object stream',
      {
        sections: freed,
        tail: '11 0 obj\n<< /)ype /ObjStm /N 1 /First 4 /Length 6 >>\nstream\n9 0 42 ( \nendstream\nendobj\ntrailer\n<< /Root 9 0 R >>\n',
      },
    ],
    [
      'an object stream whose /Length is too short',
      {
        sections: unloadable,
        tail: `11 0 obj\n<< /Type /ObjStm /N 1 /First 4 /Length 10 >>\nstream\n9 0 12+  0 R\nendstream\nendobj\n12 0 obj\n${OTHER}\nendobj\ntrailer\n<< /Root 9 0 R >>\n`,
      },
    ],
    [
      'an object that ends in the middle of another',
      {
        sections: [
          {
            objects: [...pages, catalogue, ['empty', 2, '<< /Type /Pages /Kids [] /Count 0 >>', 1]],
            table: { 1: 'catalogue', ...pageEntries, 2: 'empty' },
          },
          { objects: [], table: { 2: 'tree' } },
        ],
        tail: `9 0 obj\n42Stm /N 1 /First 4 /Length 37 >>\nstream\n9 0 << /Type /Catalog /Pag\n11 0 obj\n<< /Type /ObjStm /N 1 /First 4 /Length 37 >>\nstream\n9 0 ${OTHER}\nendstream\nendobj\ntrailer\n<< /Root 9 0 R >>\n`,
      },
    ],
    [
      'a string outside any object that holds object headers',
      {
        sections: [{ objects: [...pages, catalogue], table: pageEntries }],
        tail: '30 0 obj\n<< /Type /ObjStm /N 1 /First 5 /Length 10 >>\nstream\n10 0 1 0 R\nendstream\n( 2 0 obj\n10 0 R\nendobj\n6 0 obj\n<< /Type /Pages /Kids [7 0 R] /Count 1 >>\nendobj\n7 0 obj\n<< /Type / )\ntrailer<</Root 9 0 R>>\n',
      },
    ],
    [
      'a last startxref without %%EOF, which PDFium passes over',
      {
        replace: [/%%EOF\n$/, ''],
        sections: [
          {
            objects: [...pages, catalogue, ['kept', 1, USABLE, 1], ['number', 1, '42', 2], ['nine', 9, '10 0 R'], packedCopies],
            table: { ...pageEntries, 1: 'kept', 2: 'freed', 9: 'nine', 30: 'packed' },
          },
          {
            objects: [],
            stream: { id: 22, keys: '/Size 60 /W [1 4]', rows: { 1: 'packed.1', 2: 'tree' } },
            table: { 1: 'page', 9: 'freed' },
          },
        ],
      },
    ],
    [
      'a sign inside a number of an /Index',
      {
        replace: [/28 1 30 1/, '28 1-30 1'],
        sections: [
          {
            objects: [...pages, catalogue, ['empty', 1, '<< >>', 1], ['number', 1, '42', 2], ['nine', 9, USABLE], packedCopies],
            stream: { id: 23, keys: STREAM_KEYS, rows: { 1: 'empty', 2: 'tree', 9: 'nine', 30: 'packed' } },
            table: { ...pageEntries, 1: 'empty', 2: 'page', 9: 'nine', 30: 'packed' },
          },
          { format: 'stream', objects: [], stream: { id: 28, keys: STREAM_KEYS, rows: { 1: 'catalogue', 9: 'packed.9', 30: 'packed' } } },
          { objects: [], table: { 1: 'catalogue' } },
        ],
        tail: '1 0 obj%c\n88 0 R\nendobj\n9 1 obj\n endobj trailer\n<< /Size 60 >>\n',
      },
    ],
    [
      'a trailer whose /XRefStm refers to an older copy of the object the last trailer names',
      {
        sections: [
          { objects: [...pages, ['nine', 9, OTHER]], table: pageEntries, xrefStm: '9 0 R' },
          { format: 'stream', objects: [], stream: { id: 20, keys: STREAM_KEYS, rows: { 9: 'nine' } } },
          { objects: [], table: {} },
        ],
        tail: '9 0 obj\n42\nendobj\ntrailer\n<< /Root 9 0 R >>\n',
      },
    ],
  ])('is never said to be one PDFium cannot open: %s', async (_, file) => {
    const { pdfiumRebuild, warnings } = await open(file);

    expect(pdfiumRebuild).toMatchObject({ limited: true });
    expect(pdfiumRebuild?.unusableCatalogue).not.toBe('certain');
    expect(warnings.join('\n')).not.toContain("PDFium can't open the file");
  });

  it.each([
    ['a stray parenthesis before obj', '1 5 ) obj'],
    ['a stray brace before obj', '1 5 { obj'],
    ['a stray parenthesis inside it', '1 ) 5 obj'],
  ])('is not said to hold another copy of the catalogue when its header has %s', async (_, header) => {
    const { pdfiumRebuild, warnings } = await open({ sections: freed, tail: `${header}\n42\nendobj\n` });

    expect(pdfiumRebuild).toBeUndefined();
    expect(warnings.join('\n')).not.toContain('open the file');
  });
});
