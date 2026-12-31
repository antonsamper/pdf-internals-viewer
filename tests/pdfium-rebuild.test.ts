import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';

// @ts-expect-error Node ESM fixture generators have no declaration file.
import {
  hybridConflictPdf,
  hybridKidGenerationsPdf,
  hybridLayoutPdf,
  streamSectionConflictPdf,
} from '../scripts/fixtures/action-fixtures.mjs';
// @ts-expect-error Node ESM fixture generators have no declaration file.
import { compressedPdf } from '../scripts/fixtures/pdf-fixtures.mjs';
import { documentActions } from '../src/lib/pdf/document-actions';
import { PdfInspector } from '../src/lib/pdf/inspector';
import { diagnosticIssue, documentIssues } from '../src/lib/pdf/issues';
import { MAX_XREF_CONFLICT_WARNINGS } from '../src/lib/pdf/limits';
import { pdfiumRebuildReport } from '../src/lib/pdf/pdfium-rebuild';
import { countReads } from './count-reads';

const inspect = async (bytes: Uint8Array) => {
  const document = await new PdfInspector().open(bytes, 'rebuild.pdf');
  const objects = new Map(
    document.objects.map((object) => {
      return [object.id, object];
    })
  );

  return { actions: documentActions(document, objects), document };
};

const rebuildWarnings = (warnings: string[]) => {
  return warnings.filter((warning) => {
    return /^(?:Object \d+ \d+: PDFium reads|PDFium rebuild:)/.test(warning);
  });
};

const CATALOGUE = '<< /Type /Catalog /Pages 2 0 R /OpenAction 8 0 R >>';
const PAGES = '<< /Type /Pages /Kids [3 0 R] /Count 1 >>';
const PAGE = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>';
const PLAIN_ACTION = '<< /S /URI /URI (https://example.invalid/) >>';
const SCRIPT_ACTION = '<< /S /JavaScript /JS (app.alert\\("Sample open script."\\);) >>';
const OBJECTS = [
  ['catalogue', 1, CATALOGUE],
  ['pages', 2, PAGES],
  ['page', 3, PAGE],
  ['action', 8, PLAIN_ACTION],
];
/** The catalogue is only in the /XRefStm stream, which PDFium skips in the oldest section, so PDFium rebuilds. */
const CATALOGUE_IN_STREAM = { stream: { 1: 'catalogue' }, table: { 2: 'pages', 3: 'page', 8: 'action' } };

describe('objects PDFium reads after rebuilding the cross-references', () => {
  it.each(['omit', 'free'])(
    'warns and notes when the table marks the catalogue %s and a later copy holds an /OpenAction',
    async (table) => {
      const fixture = hybridConflictPdf({ stream: 'plain', table });
      const { actions, document } = await inspect(fixture.bytes);

      expect(document.pdfiumRebuild).toEqual({ count: 1, ids: ['1 0'], reason: 'root' });
      expect(rebuildWarnings(document.warnings)).toEqual([
        `Object 1 0: PDFium reads a different object for this number. Without the /XRefStm entries it skips, PDFium can't find the catalogue, so it rebuilds the cross-references by scanning the file and takes the last copy, at offset ${fixture.catalogs.scripted}. The inspector uses the cross-reference entry, offset ${fixture.catalogs.plain}.`,
      ]);
      expect(actions.actions).toEqual([]);
      expect(actions.notes).toEqual([
        "Without the /XRefStm entries it skips, PDFium can't find the catalogue, so it rebuilds the cross-references by scanning the file and reads a different object for object number 1. Actions are read from the cross-reference entries, so PDFium may run actions that are not listed. The objects PDFium reads aren't indexed, so Keys search doesn't find them either. Issues gives their offsets.",
      ]);
      expect(
        documentIssues(document).find((issue) => {
          return issue.title === 'Chrome reads some objects differently';
        })
      ).toMatchObject({ objectId: '1 0', severity: 'warning' });
    }
  );

  it('names the object stream when the /XRefStm entry packs the catalogue', async () => {
    const { document } = await inspect(hybridConflictPdf({ stream: 'compressed', table: 'omit' }).bytes);

    expect(rebuildWarnings(document.warnings)[0]).toContain('The inspector uses the cross-reference entry, index 0 of object stream 4.');
  });

  it('stays quiet when the /XRefStm entry gives the last copy, which PDFium also reads', async () => {
    const { actions, document } = await inspect(hybridConflictPdf({ stream: 'scripted', table: 'omit' }).bytes);

    expect(document.pdfiumRebuild).toBeUndefined();
    expect(document.warnings).toEqual([]);
    expect(actions.notes).toEqual([]);
  });

  it('stays quiet for an ordinary hybrid file whose catalogue is only in an object stream', async () => {
    const { document } = await inspect(
      hybridLayoutPdf({
        objects: [...OBJECTS.slice(1), ['packed', 5, [[1, CATALOGUE]]]],
        stream: { 1: 'packed.1' },
        table: { 2: 'pages', 3: 'page', 5: 'packed', 8: 'action' },
      }).bytes
    );

    expect(document.pages).toEqual(['3 0']);
    expect(document.pdfiumRebuild).toBeUndefined();
    expect(document.warnings).toEqual([]);
  });

  it('stays quiet for the ordinary hybrid file the other tests use', async () => {
    const { document } = await inspect(compressedPdf(true).bytes);

    expect(document.pdfiumRebuild).toBeUndefined();
    expect(document.warnings).toEqual([]);
  });

  it('stays quiet when an object stream after an older copy holds the object, as PDFium reads it from there', async () => {
    const { document } = await inspect(
      hybridLayoutPdf({
        objects: [
          ['old', 1, CATALOGUE.replace('/OpenAction 8 0 R', '/OpenAction 9 0 R')],
          ...OBJECTS.slice(1),
          ['script', 9, SCRIPT_ACTION],
          ['packed', 5, [[1, CATALOGUE]]],
        ],
        stream: { 1: 'packed.1' },
        table: { 2: 'pages', 3: 'page', 5: 'packed', 8: 'action', 9: 'script' },
      }).bytes
    );

    expect(document.pdfiumRebuild).toBeUndefined();
  });

  it('stays quiet when the later copy has the same bytes', async () => {
    const { document } = await inspect(hybridLayoutPdf({ ...CATALOGUE_IN_STREAM, objects: [...OBJECTS, ['copy', 1, CATALOGUE]] }).bytes);

    expect(document.pdfiumRebuild).toBeUndefined();
  });

  it('stays quiet when PDFium finds the catalogue and pages, even with a later copy of a number only the stream lists', async () => {
    const { document } = await inspect(
      hybridLayoutPdf({
        objects: [...OBJECTS, ['script', 8, SCRIPT_ACTION]],
        stream: { 8: 'action' },
        table: { 1: 'catalogue', 2: 'pages', 3: 'page' },
      }).bytes
    );

    expect(document.pdfiumRebuild).toBeUndefined();
  });

  it('warns about a number the table lists when the rebuild takes a later copy of it', async () => {
    const fixture = hybridLayoutPdf({ ...CATALOGUE_IN_STREAM, objects: [...OBJECTS, ['script', 8, SCRIPT_ACTION]] });
    const { actions, document } = await inspect(fixture.bytes);

    expect(document.pdfiumRebuild).toEqual({ count: 1, ids: ['8 0'], reason: 'root' });
    expect(rebuildWarnings(document.warnings)[0]).toContain(
      `takes the last copy, at offset ${fixture.offsets.script}. The inspector uses the cross-reference entry, offset ${fixture.offsets.action}.`
    );
    expect(actions.notes[0]).toContain('reads a different object for object number 8.');
  });

  it('warns when an object stream later in the file holds a copy of the number', async () => {
    const { document } = await inspect(
      hybridLayoutPdf({
        ...CATALOGUE_IN_STREAM,
        objects: [...OBJECTS, ['packed', 5, [[8, SCRIPT_ACTION]]]],
        table: { ...CATALOGUE_IN_STREAM.table, 5: 'packed' },
      }).bytes
    );

    expect(document.pdfiumRebuild).toEqual({ count: 1, ids: ['8 0'], reason: 'root' });
    expect(rebuildWarnings(document.warnings)[0]).toContain('takes the last copy, at index 0 of object stream 5.');
  });

  it('keeps an earlier copy with a higher generation, as PDFium does', async () => {
    const { document } = await inspect(
      hybridLayoutPdf({
        ...CATALOGUE_IN_STREAM,
        objects: [
          ['catalogue', 1, CATALOGUE.replace('8 0 R', '8 1 R')],
          ...OBJECTS.slice(1, 3),
          ['action', 8, PLAIN_ACTION, 1],
          ['script', 8, SCRIPT_ACTION],
        ],
      }).bytes
    );

    expect(document.pdfiumRebuild).toBeUndefined();
  });

  it('warns when PDFium finds no page without the entries it skips', async () => {
    const fixture = hybridLayoutPdf({
      objects: [
        ...OBJECTS.slice(0, 1),
        ['pages', 2, '<< /Type /Pages /Kids [3 0 R] >>'],
        ...OBJECTS.slice(2),
        ['square', 3, PAGE.replace('612 792', '300 300')],
      ],
      stream: { 3: 'page' },
      table: { 1: 'catalogue', 2: 'pages', 8: 'action' },
    });
    const { actions, document } = await inspect(fixture.bytes);

    expect(document.pdfiumRebuild).toEqual({ count: 1, ids: ['3 0'], reason: 'pages' });
    expect(rebuildWarnings(document.warnings)[0]).toContain("PDFium can't find any page, so it rebuilds");
    expect(actions.notes[0]).toMatch(/^Without the \/XRefStm entries it skips, PDFium can't find any page,/);
  });

  it('trusts a page tree /Count, as PDFium does, so a stream-only page is not a reason to rebuild', async () => {
    const { document } = await inspect(
      hybridLayoutPdf({
        objects: [...OBJECTS, ['square', 3, PAGE.replace('612 792', '300 300')]],
        stream: { 3: 'page' },
        table: { 1: 'catalogue', 2: 'pages', 8: 'action' },
      }).bytes
    );

    expect(document.pdfiumRebuild).toBeUndefined();
  });

  it('warns when the last trailer in the file names another catalogue, which PDFium reads after the rebuild', async () => {
    const { actions, document } = await inspect(
      hybridLayoutPdf({
        ...CATALOGUE_IN_STREAM,
        objects: [...OBJECTS, ['other', 10, CATALOGUE.replace('8 0 R', '9 0 R')], ['script', 9, SCRIPT_ACTION]],
        table: { ...CATALOGUE_IN_STREAM.table, 9: 'script', 10: 'other' },
        tail: 'trailer\n<< /Root 10 0 R >>\n',
      }).bytes
    );

    expect(document.pdfiumRebuild).toEqual({ count: 0, ids: [], reason: 'root', root: '10 0' });
    expect(rebuildWarnings(document.warnings)).toEqual([
      'PDFium rebuild: after the rebuild, PDFium reads object 10 0 as the catalogue, because the last trailer in the file names it.',
    ]);
    expect(actions.notes[0]).toContain('reads object 10 as the catalogue.');
  });

  it('warns about an object the inspector has no entry for when an indexed object refers to it', async () => {
    const fixture = hybridLayoutPdf({
      objects: [['catalogue', 1, CATALOGUE.replace('8 0 R', '9 0 R')], ...OBJECTS.slice(1, 3), ['script', 9, SCRIPT_ACTION]],
      stream: { 1: 'catalogue' },
      table: { 2: 'pages', 3: 'page' },
    });
    const { actions, document } = await inspect(fixture.bytes);

    expect(document.pdfiumRebuild).toEqual({ count: 1, ids: ['9 0'], reason: 'root' });
    expect(rebuildWarnings(document.warnings)).toEqual([
      `Object 9 0: PDFium reads an object for this number, and the inspector has none. Without the /XRefStm entries it skips, PDFium can't find the catalogue, so it rebuilds the cross-references by scanning the file and takes the last copy, at offset ${fixture.offsets.script}.`,
    ]);
    expect(actions.notes[0]).toContain('reads a different object for object number 9.');
    expect(
      documentIssues(document).find((issue) => {
        return issue.title === 'Chrome reads some objects differently';
      })
    ).toMatchObject({ objectId: undefined, severity: 'warning' });
  });

  it('stays quiet about an object no indexed object refers to', async () => {
    const { document } = await inspect(
      hybridLayoutPdf({ ...CATALOGUE_IN_STREAM, objects: [...OBJECTS, ['orphan', 12, SCRIPT_ACTION]] }).bytes
    );

    expect(document.pdfiumRebuild).toBeUndefined();
  });

  it('lists the objects packed in an object stream when PDFium reads a different copy of the stream', async () => {
    const { document } = await inspect(
      hybridLayoutPdf({
        objects: [...OBJECTS.slice(0, 3), ['first', 5, [[8, PLAIN_ACTION]]], ['second', 5, [[8, SCRIPT_ACTION]]]],
        stream: { 1: 'catalogue', 8: 'first.8' },
        table: { 2: 'pages', 3: 'page', 5: 'first' },
      }).bytes
    );

    expect(document.pdfiumRebuild).toEqual({ count: 2, ids: ['5 0', '8 0'], reason: 'root' });
    expect(rebuildWarnings(document.warnings)[1]).toContain(
      'takes the last copy, at index 0 of object stream 5 in a different copy of that object stream.'
    );
  });

  it('warns when a cross-reference stream carries the only entry for the catalogue in its /XRefStm, which PDFium never reads', async () => {
    const fixture = streamSectionConflictPdf({ main: 'omit' });
    const { document } = await inspect(fixture.bytes);

    expect(document.pdfiumRebuild).toEqual({ count: 1, ids: ['1 0'], reason: 'root' });
    expect(rebuildWarnings(document.warnings)[0]).toContain(
      `takes the last copy, at offset ${fixture.catalogs.scripted}. The inspector uses the cross-reference entry, offset ${fixture.catalogs.plain}.`
    );
  });

  it('stops decoding object streams after one that is too large, and says the check is incomplete', async () => {
    const data = deflateSync(Buffer.alloc(33 * 1024 * 1024)).toString('latin1');
    const large = Array.from({ length: 3 }, (_, index) => {
      return [
        `large${index}`,
        20 + index,
        `<< /Type /ObjStm /N 1 /First 4 /Filter /FlateDecode /Length ${data.length} >>\nstream\n${data}\nendstream`,
      ];
    });
    const { document } = await inspect(hybridLayoutPdf({ ...CATALOGUE_IN_STREAM, objects: [...OBJECTS, ...large] }).bytes);

    expect(document.pdfiumRebuild).toEqual({ count: 0, ids: [], limited: true, reason: 'root' });
    expect(rebuildWarnings(document.warnings)).toEqual([
      'PDFium rebuild: the check for objects that PDFium reads differently is incomplete, because it reached the inspection limit of 32 MiB of decoded object streams.',
    ]);
  });

  it('says the check is incomplete when an object stream PDFium may read is unreadable, and reads no later one', async () => {
    const { document } = await inspect(
      hybridLayoutPdf({
        ...CATALOGUE_IN_STREAM,
        objects: [
          ...OBJECTS,
          ['broken', 5, '<< /Type /ObjStm /N 1 /First 4 /Filter /FlateDecode /Length 8 >>\nstream\nnotflate\nendstream'],
          ['packed', 6, [[8, SCRIPT_ACTION]]],
        ],
      }).bytes
    );

    expect(document.pdfiumRebuild).toEqual({ count: 0, ids: [], limited: true, reason: 'root' });
    expect(
      documentIssues(document).map(({ severity, title }) => {
        return [severity, title];
      })
    ).toEqual([['limitation', 'Inspection limited']]);
  });

  it('does not carry the check over to the next document', async () => {
    const inspector = new PdfInspector();

    expect((await inspector.open(hybridConflictPdf({ stream: 'plain', table: 'omit' }).bytes)).pdfiumRebuild).toBeDefined();
    expect((await inspector.open(compressedPdf(true).bytes)).pdfiumRebuild).toBeUndefined();
  });
});

/** A plain catalogue only in the /XRefStm stream, so PDFium rebuilds, and a script action 8 packed in object stream 5. */
const PACKED_ACTION = {
  objects: [...OBJECTS, ['packed', 5, [[8, SCRIPT_ACTION]]]],
  stream: { 1: 'catalogue' },
  table: { 2: 'pages', 3: 'page', 5: 'packed', 8: 'action' },
};

describe('the check for a page PDFium finds', () => {
  it.each([
    ['a node that lists itself', {}],
    ['a node packed in an object stream', { packed: true }],
    ['a /Kids array that nodes share', { shared: true }],
    ['an array', { kid: '[1 2 3]' }],
    ['an object that does not parse', { kid: '[1 2 3 >>' }],
  ])('reads an object named with 200 generations as often as with 2: %s', async (_, options) => {
    const reads = async (entries: number) => {
      const { bytes, offsets } = hybridKidGenerationsPdf({ entries, ...options });
      const { document, file, packed } = await countReads(bytes, offsets.kid);

      expect(document.pages).toEqual(['3 0']);
      expect(document.pdfiumRebuild).toBeUndefined();

      return { file, packed };
    };

    const few = await reads(2);

    expect(few.file).toBeGreaterThan(0);
    expect(await reads(200)).toEqual(few);
  });

  it('still says PDFium finds no page when the only one is skipped', async () => {
    const { document } = await inspect(
      hybridLayoutPdf({
        objects: [
          ...OBJECTS.slice(0, 1),
          ['pages', 2, '<< /Type /Pages /Kids [2 1 R 2 2 R 3 1 R] >>'],
          ...OBJECTS.slice(2),
          ['square', 3, PAGE.replace('612 792', '300 300')],
        ],
        stream: { 3: 'page' },
        table: { 1: 'catalogue', 2: 'pages', 8: 'action' },
      }).bytes
    );

    expect(document.pdfiumRebuild).toEqual({ count: 1, ids: ['3 0'], reason: 'pages' });
  });

  it.each([
    ['another generation than its own', '2 7 R', '00000'],
    ['the generation in its header, which its entry does not have', '2 1 R', '00001'],
  ])('decrypts a node named with %s', async (_, reference, headerGeneration) => {
    // The generation is part of an object's key, so the wrong one fails to decrypt the string.
    const { bytes, offsets } = hybridLayoutPdf({
      encrypt: true,
      objects: [
        ['catalogue', 1, `<< /Type /Catalog /Pages ${reference} >>`],
        ['pages', 2, '<< /Type /Pages /Kids [3 0 R] /Note (node) >>', Number(headerGeneration)],
        ['page', 3, PAGE],
        ['square', 3, PAGE.replace('612 792', '300 300')],
      ],
      stream: { 3: 'page' },
      table: { 1: 'catalogue', 2: 'pages' },
    });
    const entry = `${String(offsets.pages).padStart(10, '0')} `;
    const patched = Buffer.from(bytes);

    patched.write(`${entry}00000 n`, patched.indexOf(`${entry}${headerGeneration} n`), 'latin1');

    const { document } = await inspect(new Uint8Array(patched));

    expect(document.pdfiumRebuild).toEqual({ count: 1, ids: ['3 0'], reason: 'pages' });
  });
});

describe('PDFium rebuild in encrypted files', () => {
  it('reads objects from an object stream in an unencrypted file', async () => {
    const { document } = await inspect(hybridLayoutPdf(PACKED_ACTION).bytes);

    expect(document.pdfiumRebuild).toEqual({ count: 1, ids: ['8 0'], reason: 'root' });
  });

  it("stays quiet when only an encrypted object stream holds a later copy, as PDFium's rebuild can't read it", async () => {
    const { document } = await inspect(hybridLayoutPdf({ ...PACKED_ACTION, encrypt: true }).bytes);

    expect(document.encrypted).toBe(true);
    expect(document.locked).toBe(false);
    expect(document.pdfiumRebuild).toBeUndefined();
    expect(rebuildWarnings(document.warnings)).toEqual([]);
  });

  it("doesn't call the check incomplete for an encrypted object stream the cross-references don't list", async () => {
    const { document } = await inspect(
      hybridLayoutPdf({ ...PACKED_ACTION, encrypt: true, table: { 2: 'pages', 3: 'page', 8: 'action' } }).bytes
    );

    expect(document.pdfiumRebuild).toBeUndefined();
    expect(rebuildWarnings(document.warnings)).toEqual([]);
  });

  it("doesn't call the check incomplete for an older copy of an encrypted object stream", async () => {
    const { document } = await inspect(
      hybridLayoutPdf({
        ...PACKED_ACTION,
        encrypt: true,
        objects: [...OBJECTS, ['old', 5, [[8, SCRIPT_ACTION]]], ['packed', 5, [[8, SCRIPT_ACTION]]]],
      }).bytes
    );

    expect(document.pdfiumRebuild).toBeUndefined();
    expect(rebuildWarnings(document.warnings)).toEqual([]);
  });

  it('warns that PDFium reads an older plain copy of an object the inspector reads from an encrypted object stream', async () => {
    const fixture = hybridLayoutPdf({
      encrypt: true,
      objects: [
        ['old', 1, CATALOGUE.replace('/OpenAction 8 0 R', '/OpenAction 9 0 R')],
        ...OBJECTS.slice(1),
        ['script', 9, SCRIPT_ACTION],
        ['packed', 5, [[1, CATALOGUE]]],
      ],
      stream: { 1: 'packed.1' },
      table: { 2: 'pages', 3: 'page', 5: 'packed', 8: 'action', 9: 'script' },
    });
    const { document } = await inspect(fixture.bytes);

    expect(document.pdfiumRebuild).toEqual({ count: 1, ids: ['1 0'], reason: 'root' });
    expect(rebuildWarnings(document.warnings)).toEqual([
      `Object 1 0: PDFium reads a different object for this number. Without the /XRefStm entries it skips, PDFium can't find the catalogue, so it rebuilds the cross-references by scanning the file and takes the last copy outside an object stream, at offset ${fixture.offsets.old}. PDFium scans the file before it decrypts it, so it reads no objects from the encrypted object streams. The inspector uses the cross-reference entry, index 0 of object stream 5.`,
    ]);
  });

  it('warns that PDFium reads a packed object from the copy of an encrypted object stream it finds', async () => {
    const { document } = await inspect(
      hybridLayoutPdf({
        encrypt: true,
        objects: [...OBJECTS.slice(0, 3), ['packed', 5, [[8, PLAIN_ACTION]]]],
        stream: { 1: 'catalogue' },
        table: { 2: 'pages', 3: 'page', 5: 'packed' },
        update: { objects: [['newer', 5, [[8, SCRIPT_ACTION]]]], stream: { 8: 'packed.8' }, table: {} },
      }).bytes
    );

    expect(document.pdfiumRebuild).toEqual({ count: 2, ids: ['5 0', '8 0'], reason: 'root' });
    expect(rebuildWarnings(document.warnings)[1]).toBe(
      "Object 8 0: PDFium reads a different object for this number. Without the /XRefStm entries it skips, PDFium can't find the catalogue, so it rebuilds the cross-references by scanning the file and keeps the entry it read before, index 0 of object stream 5, which now leads to a different copy of that object stream. The inspector uses the cross-reference entry, index 0 of object stream 5."
    );
  });

  it("doesn't mention object streams in an encrypted file that has none", async () => {
    const fixture = hybridLayoutPdf({
      encrypt: true,
      objects: [...OBJECTS, ['script', 9, SCRIPT_ACTION], ['later', 1, CATALOGUE.replace('/OpenAction 8 0 R', '/OpenAction 9 0 R')]],
      stream: { 1: 'catalogue' },
      table: { 2: 'pages', 3: 'page', 8: 'action', 9: 'script' },
    });
    const { document } = await inspect(fixture.bytes);

    expect(rebuildWarnings(document.warnings)).toEqual([
      `Object 1 0: PDFium reads a different object for this number. Without the /XRefStm entries it skips, PDFium can't find the catalogue, so it rebuilds the cross-references by scanning the file and takes the last copy, at offset ${fixture.offsets.later}. The inspector uses the cross-reference entry, offset ${fixture.offsets.catalogue}.`,
    ]);
  });
});

describe('PDFium rebuild with incremental updates', () => {
  it("warns when an update leaves the catalogue to the oldest section's /XRefStm, which PDFium skips", async () => {
    const fixture = hybridConflictPdf({ stream: 'plain', table: 'omit', update: { table: 'omit' } });
    const { document } = await inspect(fixture.bytes);

    expect(document.pdfiumRebuild).toEqual({ count: 1, ids: ['1 0'], reason: 'root' });
    expect(rebuildWarnings(document.warnings)[0]).toContain(
      `takes the last copy, at offset ${fixture.copies.scripted}. The inspector uses the cross-reference entry, offset ${fixture.catalogs.plain}.`
    );
  });

  it.each(['omit', 'free'])(
    "reads a newer section's /XRefStm as PDFium does when its table marks the catalogue %s, without a warning",
    async (table) => {
      const { document } = await inspect(hybridConflictPdf({ stream: 'plain', table: 'omit', update: { stream: 'plain', table } }).bytes);

      expect(document.pdfiumRebuild).toBeUndefined();
      expect(document.warnings).toEqual([]);
    }
  );

  it("warns when a newer table frees the catalogue with a non-zero generation, which hides that section's /XRefStm entry from PDFium", async () => {
    const fixture = hybridConflictPdf({ stream: 'plain', table: 'omit', update: { stream: 'plain', table: 'freed' } });
    const { document } = await inspect(fixture.bytes);

    expect(document.pages).toEqual(['3 0']);
    expect(document.pdfiumRebuild).toEqual({ count: 1, ids: ['1 0'], reason: 'root' });
    expect(rebuildWarnings(document.warnings)[0]).toContain(
      `takes the last copy, at offset ${fixture.copies.scripted}. The inspector uses the cross-reference entry, offset ${fixture.copies.plain}.`
    );
  });

  it("warns when the catalogue is packed in an object stream whose only entry is in the oldest section's /XRefStm", async () => {
    const fixture = hybridLayoutPdf({
      objects: [
        ...OBJECTS.slice(1),
        ['script', 9, SCRIPT_ACTION],
        ['packed', 5, [[1, CATALOGUE]]],
        ['scripted', 1, CATALOGUE.replace('8 0 R', '9 0 R')],
      ],
      stream: { 5: 'packed' },
      table: { 2: 'pages', 3: 'page', 8: 'action', 9: 'script' },
      update: { stream: { 1: 'packed.1' }, table: {} },
    });
    const { document } = await inspect(fixture.bytes);

    expect(document.pdfiumRebuild).toEqual({ count: 1, ids: ['1 0'], reason: 'root' });
    expect(rebuildWarnings(document.warnings)[0]).toContain(
      `takes the last copy, at offset ${fixture.offsets.scripted}. The inspector uses the cross-reference entry, index 0 of object stream 5.`
    );
  });

  it('stays quiet when a newer table lists the catalogue, so PDFium does not rebuild', async () => {
    const { document } = await inspect(hybridConflictPdf({ stream: 'plain', table: 'omit', update: { table: 'plain' } }).bytes);

    expect(document.pdfiumRebuild).toBeUndefined();
  });
});

const difference = (objectNumber: number) => {
  return {
    objectNumber,
    pdfium: { generation: 0, offset: 900, type: 'uncompressed' as const },
    used: { generation: 0, offset: 100, type: 'uncompressed' as const },
  };
};

describe('pdfiumRebuildReport', () => {
  it('is quiet without differences or limits', () => {
    expect(pdfiumRebuildReport(undefined)).toEqual({ warnings: [] });
    expect(pdfiumRebuildReport({ differences: [], limited: [], reason: 'root' })).toEqual({ warnings: [] });
  });

  it('lists differences up to the limit and counts the rest in one warning', () => {
    const report = pdfiumRebuildReport({
      differences: Array.from({ length: MAX_XREF_CONFLICT_WARNINGS + 7 }, (_, index) => {
        return difference(index + 1);
      }),
      limited: [],
      reason: 'root',
    });

    expect(report.warnings).toHaveLength(MAX_XREF_CONFLICT_WARNINGS + 1);
    expect(report.warnings.at(-1)).toBe('PDFium rebuild: 7 more object numbers that PDFium reads differently are not listed.');
    expect(diagnosticIssue(report.warnings.at(-1) ?? '')).toMatchObject({
      severity: 'warning',
      title: 'Chrome reads some objects differently',
    });
    expect(report.summary).toMatchObject({ count: MAX_XREF_CONFLICT_WARNINGS + 7, reason: 'root' });
    expect(report.summary?.ids).toHaveLength(MAX_XREF_CONFLICT_WARNINGS);
  });

  it('uses the singular for one unlisted difference', () => {
    const warning = pdfiumRebuildReport({
      differences: Array.from({ length: MAX_XREF_CONFLICT_WARNINGS + 1 }, (_, index) => {
        return difference(index + 1);
      }),
      limited: [],
      reason: 'root',
    }).warnings.at(-1);

    expect(warning).toBe('PDFium rebuild: 1 more object number that PDFium reads differently is not listed.');
    expect(diagnosticIssue(warning ?? '')).toMatchObject({ severity: 'warning', title: 'Chrome reads some objects differently' });
  });

  it('says when the check stopped at a limit, in Issues and in Actions', () => {
    const report = pdfiumRebuildReport({ differences: [], limited: ['headers'], reason: 'root' });
    const notes = documentActions(
      { catalogId: undefined, pages: [], pdfiumRebuild: report.summary } as unknown as Parameters<typeof documentActions>[0],
      new Map()
    ).notes;

    expect(report.summary).toEqual({ count: 0, ids: [], limited: true, reason: 'root' });
    expect(report.warnings).toEqual([
      'PDFium rebuild: the check for objects that PDFium reads differently is incomplete, because it reached the inspection limit of 1,000,000 object headers.',
    ]);
    expect(diagnosticIssue(report.warnings[0])).toMatchObject({ severity: 'limitation', title: 'Inspection limited' });
    expect(notes[0]).toBe(
      "Without the /XRefStm entries it skips, PDFium can't find the catalogue, so it rebuilds the cross-references by scanning the file. Actions are read from the cross-reference entries, so PDFium may run actions that are not listed. The check stopped early, so other objects may differ too. The objects PDFium reads aren't indexed, so Keys search doesn't find them either. Issues gives their offsets."
    );
  });

  it('says when an object stream PDFium may read could not be read', () => {
    const report = pdfiumRebuildReport({ differences: [], limited: ['unreadable'], reason: 'pages' });

    expect(report.warnings[0]).toBe(
      'PDFium rebuild: the check for objects that PDFium reads differently is incomplete, because the inspector could not read an object stream that PDFium may read, and read no more object streams after it.'
    );
    expect(diagnosticIssue(report.warnings[0])).toMatchObject({ severity: 'limitation', title: 'Inspection limited' });
  });

  it('reports a check that stopped on an error as incomplete', () => {
    const report = pdfiumRebuildReport({ differences: [], error: 'boom', limited: [], reason: 'root' });

    expect(report.summary).toEqual({ count: 0, ids: [], limited: true, reason: 'root' });
    expect(report.warnings).toEqual(['PDFium rebuild: the check for objects that PDFium reads differently stopped: boom']);
    expect(diagnosticIssue(report.warnings[0])).toMatchObject({ severity: 'limitation', title: 'Inspection limited' });
  });
});
