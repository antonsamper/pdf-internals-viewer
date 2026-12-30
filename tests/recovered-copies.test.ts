import { describe, expect, it } from 'vitest';

// @ts-expect-error Node ESM fixture generators have no declaration file.
import { ENCRYPT_TRAILER, encryptBody } from '../scripts/fixtures/encrypt-fixture.mjs';
import { PdfInspector } from '../src/lib/pdf/inspector';

const TREE = '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n';
const CATALOG = '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n';

const pageBody = (size: number) => {
  return `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${size} ${size}] >>`;
};

const own = (number: number, body: string, generation = 0) => {
  return `${number} ${generation} obj\n${body}\nendobj\n`;
};

const streamBody = (number: number, body: string) => {
  const index = `${number} 0 `;

  return `<< /Type /ObjStm /N 1 /First ${index.length} /Length ${index.length + body.length} >>\nstream\n${index}${body}\nendstream`;
};

const packed = (container: number, number: number, body: string) => {
  return own(container, streamBody(number, body));
};

/** An uncompressed attached file, as object 7. */
const attach = (file: string, end = '\n') => {
  return own(7, `<< /Type /EmbeddedFile /Length ${file.length} >>\nstream\n${file}${end}endstream`);
};

const page = (size: number, generation?: number) => {
  return own(3, pageBody(size), generation);
};

const packedPage = (container: number, size: number) => {
  return packed(container, 3, pageBody(size));
};

/** Opens a file whose startxref leads nowhere, so the parser rebuilds the cross-references. */
const rebuild = async (text: string, trailer = '', before = '') => {
  const file = `${before}%PDF-1.7\n${text}trailer\n<< /Size 60 /Root 1 0 R ${trailer} >>\nstartxref\n999999\n%%EOF\n`;
  const document = await new PdfInspector().open(new Uint8Array(Buffer.from(file, 'latin1')), 'rebuilt.pdf');

  expect(document.recovered).toBe(true);

  const sizes = document.pages.map((id) => {
    const source = document.objects.find((object) => {
      return object.id === id;
    })?.source;

    return Number(/\/MediaBox \[0 0 (\d+)/.exec(source ?? '')?.[1]);
  });

  return { document, sizes };
};

// PDFium shows the 200 by 200 page for each of these.
describe('the copy a rebuilt file uses when an object is also in an object stream', () => {
  it.each([
    ['its own copy after the packed one', packedPage(9, 100) + page(200)],
    ['the packed copy after its own', page(100) + packedPage(9, 200)],
    ['its own copy after two packed ones', packedPage(9, 100) + packedPage(10, 100) + page(200)],
    ['the packed copy after its own and another packed one', packedPage(9, 100) + page(100) + packedPage(10, 200)],
    ['the packed copy in the last stream, whatever its number', packedPage(20, 100) + page(100) + packedPage(8, 200)],
    ['its own copy when the packed one after it has a lower generation', page(200, 1) + packedPage(9, 100)],
    ['its own copy with the higher generation', packedPage(9, 100) + page(200, 1) + page(100)],
    ['its own copy when the object stream before it was replaced', packedPage(9, 100) + page(200) + packed(9, 4, '(x)')],
    ['the copy in the object stream that replaced another', packedPage(9, 100) + page(100) + packedPage(9, 200)],
    ['the copy in the object stream that ends up last', packedPage(9, 100) + packedPage(10, 100) + packedPage(9, 200)],
  ])('takes %s', async (_name, copies) => {
    const { document, sizes } = await rebuild(CATALOG + TREE + copies);

    expect(sizes).toEqual([200]);
    expect(
      document.objects.filter(({ objectNumber }) => {
        return objectNumber === 3;
      })
    ).toHaveLength(1);
  });

  it('takes the last copy when an object found before it has a later copy too', async () => {
    const text = page(100) + CATALOG + packed(9, 2, '<< /Type /Pages /Kids [] /Count 0 >>') + TREE + page(200);

    expect((await rebuild(text)).sizes).toEqual([200]);
  });

  it.each([
    ['a string', own(7, `(\n${page(100)})`)],
    ['a comment', '% 3 0 obj << /Type /Page /MediaBox [0 0 100 100] >> endobj\n'],
    ['stream data', own(7, `<< /Length ${page(100).length} >>\nstream\n${page(100)}\nendstream`)],
    ['the dictionary of an object that is cut off', `7 0 obj\n<< /A 1\n${page(100)}`],
    ['an array of an object that is cut off', `7 0 obj\n[ 1\n${page(100)}`],
    ['an object with no value', `7 0 obj\n${page(100)}`],
    ['a dictionary that is still open after another header', `7 0 obj\n<< /A 1\n8 0 obj\n5\n${page(100)}`],
    ['a stream with no endobj', `7 0 obj\n<< /Length 3 >>\nstream\nabc\nendstream\n${page(100)}`],
  ])('keeps the packed copy when the header after it is in %s', async (_name, text) => {
    expect((await rebuild(CATALOG + TREE + packedPage(9, 200) + text)).sizes).toEqual([200]);
  });

  it.each([
    ['a number', '5'],
    ['a dictionary', '<< /A 1 >>'],
  ])('takes the copy after %s with no endobj', async (_name, value) => {
    expect((await rebuild(`${CATALOG}${TREE}${packedPage(9, 100)}7 0 obj\n${value}\n${page(200)}`)).sizes).toEqual([200]);
  });

  // The attached file's object stream has the number of one of the file's own, so the parser's scan finds only the attached one.
  const attachment = attach(packedPage(9, 100));

  it.each([
    ['a packed copy before it', packed(9, 4, '(x)') + packedPage(10, 200) + attachment],
    ['a packed copy after it', packed(9, 4, '(x)') + attachment + packedPage(10, 200)],
    ['its own copy before it', packed(9, 4, '(x)') + page(200) + attachment],
    ['its own copy after it', packed(9, 4, '(x)') + attachment + page(200)],
  ])('does not take a copy from an object stream in an uncompressed attached PDF over %s', async (_name, copies) => {
    expect((await rebuild(CATALOG + TREE + copies)).sizes).toEqual([200]);
  });

  // The attachment is object 7, so the parser's scan drops it for the object 7 in its data.
  const reused = own(7, streamBody(4, '(x)'));

  it.each([
    ['a stream of a plain PDF', attach(reused + page(100))],
    ['a dictionary of a plain PDF', attach(own(7, '<< /A 1 >>') + own(8, streamBody(4, '(x)')) + page(100))],
    ['a PDF with object streams', attach(reused + packedPage(10, 100))],
    ['a PDF attached to the attached one', attach(own(8, '(x)') + attach(reused + packedPage(10, 100)) + page(100))],
    ['a PDF followed by a space', attach(reused + page(100), ' ')],
  ])('keeps the packed copy when the number of an uncompressed attachment is also used in %s', async (_name, file) => {
    expect((await rebuild(CATALOG + TREE + packedPage(9, 200) + file)).sizes).toEqual([200]);
  });

  it('takes a copy from an object stream saved after another that was cut off', async () => {
    const cutOff = packed(8, 4, `(${'x'.repeat(80)})`).slice(0, -60);

    expect((await rebuild(`${CATALOG}${TREE}${packedPage(9, 100)}${cutOff}\n${own(5, '(a)')}${packedPage(10, 200)}`)).sizes).toEqual([200]);
  });

  it('keeps the packed copy over one before the %PDF header, where PDFium does not look', async () => {
    expect((await rebuild(CATALOG + TREE + packedPage(9, 200), '', `\n${page(100, 1)}`)).sizes).toEqual([200]);
  });

  it.each([
    ['its own copy after the packed one', packed(9, 1, '<< /Pages 5 0 R >>') + own(1, '<< /Pages 2 0 R >>')],
    ['the packed copy after its own', own(1, '<< /Pages 5 0 R >>') + packed(9, 1, '<< /Pages 2 0 R >>')],
  ])('takes %s for the catalogue', async (_name, catalogs) => {
    const other = own(5, '<< /Type /Pages /Kids [6 0 R] /Count 1 >>') + own(6, pageBody(100));
    const { document, sizes } = await rebuild(TREE + page(200) + other + catalogs);

    expect(document.catalogId).toBe('1 0');
    expect(sizes).toEqual([200]);
  });

  it('passes over a packed catalogue that another object replaced when no trailer names a catalogue', async () => {
    const replaced = packed(9, 1, '<< /Type /Catalog /Pages 2 0 R >>') + own(1, '<< /Foo 1 >>');
    const next = packed(10, 8, '<< /Type /Catalog /Pages 2 0 R >>');
    const { document, sizes } = await rebuild(TREE + page(200) + replaced + next);

    expect(document.catalogId).toBe('8 0');
    expect(sizes).toEqual([200]);
  });

  it('still opens a file whose only catalogue is a packed one that another object replaced', async () => {
    const { document, sizes } = await rebuild(packed(9, 1, '<< /Type /Catalog /Pages 2 0 R >>') + own(1, '<< /Foo 1 >>') + page(200));

    expect(
      document.objects.map(({ id }) => {
        return id;
      })
    ).toEqual(['1 0', '3 0', '9 0']);
    expect(sizes).toEqual([]);
  });

  it('takes the last copy in an encrypted file, whose object streams are read once it is unlocked', async () => {
    const stream = own(9, encryptBody(9, 0, streamBody(3, pageBody(100))));
    const newer = await rebuild(CATALOG + TREE + stream + page(200), ENCRYPT_TRAILER);
    const older = await rebuild(CATALOG + TREE + page(200) + stream, ENCRYPT_TRAILER);

    expect(newer.sizes).toEqual([200]);
    expect(older.sizes).toEqual([100]);
  });

  it('does not say PDFium reads another page tree in an encrypted file when both use the copy after the object stream', async () => {
    const stream = own(9, encryptBody(9, 0, streamBody(2, '<< /Type /Pages /Kids [] /Count 0 >>')));
    const newer = await rebuild(CATALOG + page(200) + stream + TREE, ENCRYPT_TRAILER);
    const older = await rebuild(CATALOG + page(200) + TREE + stream, ENCRYPT_TRAILER);

    expect(newer.sizes).toEqual([200]);
    expect(newer.document.recoveredCatalog?.encryptedRoot).toBeUndefined();
    expect(older.document.recoveredCatalog?.encryptedRoot).toBe('other');
  });
});
