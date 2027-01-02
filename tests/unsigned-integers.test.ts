import { describe, expect, it } from 'vitest';

// @ts-expect-error Node ESM fixture generators have no declaration file.
import { xrefSectionsPdf } from '../scripts/fixtures/action-fixtures.mjs';
// @ts-expect-error Node ESM fixture generators have no declaration file.
import { ENCRYPT_TRAILER, ENCRYPT_TRAILER_256, ENCRYPT_TRAILER_RC4, encryptBody } from '../scripts/fixtures/encrypt-fixture.mjs';
// @ts-expect-error Node ESM fixture generators have no declaration file.
import { classicPdf } from '../scripts/fixtures/pdf-fixtures.mjs';
import { PdfInspector } from '../src/lib/pdf/inspector';

// PDFium (@embedpdf/engine) does the same with both copies of each file: /P is -4 to it either way, and it never looks at /X.

const SIGNED = '-4        ';
const UNSIGNED = '4294967292';
/** PDFium reads this as 0. It would be -4 if it wrapped. */
const WRAPPED = '8589934588';
const CATALOGUE = '<< /Type /Catalog /Pages 2 0 R >>';
const PAGES = '<< /Type /Pages /Kids [3 0 R] /Count 1 >>';

const page = (extra = '') => {
  return `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] ${extra} >>`;
};

const open = (bytes: Uint8Array) => {
  return new PdfInspector().open(new Uint8Array(bytes), 'numbers.pdf');
};

const warningsFor = async (build: (number: string) => Uint8Array, number: string) => {
  return (await open(build(number))).warnings;
};

const kept = (number: string) => {
  return xrefSectionsPdf({
    sections: [
      {
        objects: [
          ['kept', 1, '42', 1],
          ['tree', 2, PAGES],
          ['page', 3, page(`/X ${number}`)],
        ],
        table: { 1: 'kept', 2: 'tree', 3: 'page' },
      },
      { objects: [['catalogue', 1, CATALOGUE]], table: { 1: 'catalogue' } },
    ],
  }).bytes as Uint8Array;
};

const highCount = (number: string, count = '1048574') => {
  return classicPdf([
    [1, CATALOGUE],
    [2, '<< /Type /Pages /Kids [4 0 R 5 0 R] /Count 0 >>'],
    [3, page(`/X ${number}`)],
    [4, '<< /Type /Pages /Parent 2 0 R /Kids [3 0 R] /Count 1048574 >>'],
    [5, `<< /Type /Pages /Parent 2 0 R /Kids [3 0 R] /Count ${count} >>`],
  ]).bytes as Uint8Array;
};

const lastTrailer = (number: string) => {
  const encryption = ENCRYPT_TRAILER.replace('/P -4', `/P ${number}`);

  return xrefSectionsPdf({
    encrypt: true,
    sections: [
      {
        objects: [
          ['first', 1, '42'],
          ['tree', 2, PAGES],
          ['page', 3, page()],
        ],
        table: { 1: 'freed', 2: 'tree', 3: 'page' },
      },
    ],
    tail: `1 0 obj\n${CATALOGUE}\nendobj\ntrailer\n<< /Root 88 0 R ${encryption} >>\ntrailer\n<< /Root 1 0 R ${encryption} >>\n`,
  }).bytes as Uint8Array;
};

describe.each([
  ['RC4-128', ENCRYPT_TRAILER_RC4],
  ['AES-128', ENCRYPT_TRAILER],
  ['AES-256', ENCRYPT_TRAILER_256],
])('a file encrypted with %s that has bytes before its header', (algorithm, encryption: string) => {
  const build = (number: string) => {
    const objects = [
      [1, CATALOGUE],
      [2, PAGES],
      [3, page()],
      [7, '<< /Title (Listed) >>'],
    ].map(([id, body]) => {
      return [id, encryptBody(id, 0, body, { algorithm })];
    });
    const trailer = `/Info 7 0 R ${encryption.replace(/\/P (-4|\d+)/, `/P ${number}`)}`;

    return classicPdf(objects, { before: `${'x'.repeat(19)}\n`, trailer }).bytes as Uint8Array;
  };

  // The AES-256 fixture was encrypted with other permissions.
  const [signed, unsigned] = algorithm === 'AES-256' ? ['-20       ', '4294967276'] : [SIGNED, UNSIGNED];

  it('keeps the count from the header when /P has no sign', async () => {
    const document = await open(build(unsigned));

    expect(document).toMatchObject({ locked: false, recovered: false, xrefFromHeader: true });
    expect(document.warnings).toEqual(await warningsFor(build, signed));
  });

  it('does not take a /P of more than 32 bits for the number it wraps to', async () => {
    expect((await open(build(WRAPPED))).warnings.join('\n')).toContain("the inspector can't tell that PDFium reads the file by it");
  });
});

describe('a large number that no check relies on', () => {
  it.each([
    ['the catalogue PDFium keeps', kept, "PDFium can't open the file", 'PDFium may not open the file'],
    ["PDFium's count of the pages", highCount, 'count of the pages reaches 1,048,575', 'count of the pages may reach 1,048,575'],
    ['the last trailer', lastTrailer, 'PDFium rebuilds the cross-references', 'the last trailer in the file has unusual syntax'],
  ])('leaves the check of %s certain, unless it needs more than 32 bits', async (_, build, certain, uncertain) => {
    const warnings = await warningsFor(build, UNSIGNED);

    expect(warnings).toEqual(await warningsFor(build, SIGNED));
    expect(warnings.join('\n')).toContain(certain);
    expect((await warningsFor(build, WRAPPED)).join('\n')).toContain(uncertain);
  });

  it('leaves the page count uncertain when it is a /Count', async () => {
    const warnings = await warningsFor((number) => {
      return highCount(SIGNED, number);
    }, UNSIGNED);

    expect(warnings.join('\n')).not.toContain('count of the pages reaches');
  });
});
