import { inspectionMaxRecoveryTrailers } from 'pdf-internals-viewer/inspection';
import { describe, expect, it } from 'vitest';

import type { PdfDocumentInfo } from '../src/lib/pdf/types';

// @ts-expect-error Node ESM fixture generators have no declaration file.
import { recoveredCatalogPdf } from '../scripts/fixtures/action-fixtures.mjs';
// @ts-expect-error Node ESM fixture generators have no declaration file.
import { classicPdf } from '../scripts/fixtures/pdf-fixtures.mjs';
import { documentActions } from '../src/lib/pdf/document-actions';
import { PdfInspector } from '../src/lib/pdf/inspector';
import { diagnosticIssue, documentIssues } from '../src/lib/pdf/issues';
import { MAX_RECOVERY_TRAILERS } from '../src/lib/pdf/limits';
import { recoveredCatalogReport, recoveredTrailerNote } from '../src/lib/pdf/recovered-catalog';

const SCRIPTED_TRAILER = { root: 'scripted' };
const NEXT_OBJECT = '15 0 obj\n<< /B 1 >>\nendobj\n';

interface Trailer {
  raw?: string;
  root?: string;
  kind?: 'trailer' | 'stream' | 'in-stream';
  unreadable?: boolean;
}

const inspect = async (bytes: Uint8Array, inspector = new PdfInspector()) => {
  const document = await inspector.open(bytes, 'recovered.pdf');
  const objects = new Map(
    document.objects.map((object) => {
      return [object.id, object];
    })
  );

  return { actions: documentActions(document, objects), document };
};

const open = async (trailers?: Trailer[], catalogs?: boolean) => {
  return inspect(recoveredCatalogPdf({ catalogs, trailers }).bytes);
};

const catalogueWarnings = (document: PdfDocumentInfo) => {
  return document.warnings.filter((warning) => {
    return warning.startsWith('Recovered catalogue:');
  });
};

const corruptedWarnings = (document: PdfDocumentInfo) => {
  return document.warnings.filter((warning) => {
    return warning.endsWith('appears corrupted or truncated');
  });
};

const packedObject = (id: number) => {
  const data = `${id} 0 << /Whole true >>`;

  return `8 0 obj\n<< /Type /ObjStm /N 1 /First 5 /Length ${data.length} >>\nstream\n${data}\nendstream\nendobj\n`;
};

/** The id of each copy of object 14 in the index, and whether it is the whole one. */
const copiesOf14 = (document: PdfDocumentInfo) => {
  return document.objects
    .filter((object) => {
      return object.id.startsWith('14 ');
    })
    .map((object) => {
      return [object.id, object.source.includes('Whole')];
    });
};

const openActions = (actions: Awaited<ReturnType<typeof open>>['actions']) => {
  return actions.actions.map((action) => {
    return `${action.type} ${action.entry} ${action.actionId}`;
  });
};

/** Page 3 0 belongs to the plain catalogue (1 0), page 6 0 to the scripted ones (4 0, 10 0 and 11 0). */
const SCRIPTED_PAGES = ['6 0'];
const PLAIN_PAGES = ['3 0'];
const OTHER_PLAIN =
  'The other catalogue, object 1, is not read. A reader that rebuilds the file another way may use it and run different actions.';
const OTHER_SCRIPTED =
  'The other catalogue, object 4, is not read. A reader that rebuilds the file another way may use it and run different actions.';
const READS_LAST = (id: string) => {
  return `This file has 2 catalogues. Actions reads ${id} obj, the /Root of the last readable trailer, as PDFium does.`;
};

describe('catalogue choice in a file recovered by scanning', () => {
  it('reads the catalogue the trailer names, not the first one in the file, and says the other exists', async () => {
    const { actions, document } = await open();

    expect(document.recovered).toBe(true);
    expect(document.catalogId).toBe('4 0');
    expect(document.pages).toEqual(SCRIPTED_PAGES);
    expect(document.recoveredCatalog).toEqual({ source: 'trailer', trailer: { kind: 'trailer', offset: expect.any(Number) } });
    expect(catalogueWarnings(document)).toEqual([]);
    expect(openActions(actions)).toEqual(['JavaScript /OpenAction 7 0']);
    expect(actions.notes).toEqual([`${READS_LAST('4 0')} ${OTHER_PLAIN}`]);
  });

  it('uses the last of several readable trailers', async () => {
    const scripted = await open([{ root: 'plain' }, { root: 'scripted' }]);
    const plain = await open([{ root: 'scripted' }, { root: 'plain' }]);

    expect(scripted.document.catalogId).toBe('4 0');
    expect(scripted.actions.notes).toEqual([`${READS_LAST('4 0')} ${OTHER_PLAIN}`]);
    expect(plain.document.catalogId).toBe('1 0');
    expect(plain.document.pages).toEqual(PLAIN_PAGES);
    expect(openActions(plain.actions)).toEqual([]);
    expect(plain.actions.notes).toEqual([`${READS_LAST('1 0')} ${OTHER_SCRIPTED}`]);
  });

  it('skips a later trailer keyword with no dictionary, and a later trailer with no /Root', async () => {
    const unreadable = await open([{ root: 'scripted' }, { unreadable: true }]);
    const rootless = await open([{ root: 'scripted' }, {}]);

    expect(unreadable.document.catalogId).toBe('4 0');
    expect(rootless.document.catalogId).toBe('4 0');
    expect(catalogueWarnings(rootless.document)).toEqual([]);
  });

  it('reads /Root from a cross-reference stream dictionary, in file order with trailer keywords', async () => {
    const stream = await open([{ kind: 'stream', root: 'scripted' }]);
    const keywordLast = await open([{ kind: 'stream', root: 'scripted' }, { root: 'plain' }]);
    const streamLast = await open([{ root: 'plain' }, { kind: 'stream', root: 'scripted' }]);

    expect(stream.document.catalogId).toBe('4 0');
    expect(stream.document.recoveredCatalog?.trailer?.kind).toBe('stream');
    expect(openActions(stream.actions)).toEqual(['JavaScript /OpenAction 7 0']);
    expect(keywordLast.document.catalogId).toBe('1 0');
    expect(streamLast.document.catalogId).toBe('4 0');
  });

  it('ignores a trailer inside stream data, as PDFium does', async () => {
    const { document } = await open([{ root: 'scripted' }, { kind: 'in-stream', root: 'plain' }]);

    expect(document.catalogId).toBe('4 0');
    expect(document.recoveredCatalog?.rejected).toBeUndefined();
  });

  it.each([
    ['a comment', '% trailer << /Root 1 0 R >>\n'],
    ['a literal string', '30 0 obj\n(trailer << /Root 1 0 R >>)\nendobj\n'],
    ['a dictionary value', '30 0 obj\n<< /A trailer << /Root 1 0 R >> >>\nendobj\n'],
    ['a name', '30 0 obj\n<< /trailer << /Root 1 0 R >> >>\nendobj\n'],
    [
      'the stream data of an object a later copy replaces',
      '30 0 obj\n<< /Length 26 >>\nstream\ntrailer << /Root 1 0 R >>\nendstream\nendobj\n30 0 obj\n<< >>\nendobj\n',
    ],
  ])('ignores a later trailer keyword inside %s, as PDFium does', async (_, raw) => {
    const { document } = await open([SCRIPTED_TRAILER, { raw }]);

    expect(document.catalogId).toBe('4 0');
    expect(document.recoveredCatalog?.rejected).toBeUndefined();
  });

  it('reads a cross-reference stream whose object number a later comment repeats', async () => {
    const { document } = await open([{ root: 'plain' }, { kind: 'stream', root: 'scripted' }, { raw: '% 21 0 obj\n' }]);

    expect(document.catalogId).toBe('4 0');
    expect(document.recoveredCatalog?.trailer?.kind).toBe('stream');
  });

  it.each([
    ['a comment', '% 30 0 obj << /Type /XRef /Root 1 0 R /Length 0 >> stream\n'],
    ['a literal string', '31 0 obj\n(30 0 obj << /Type /XRef /Root 1 0 R /Length 0 >> stream)\nendobj\n'],
  ])('ignores a cross-reference stream header inside %s', async (_, raw) => {
    const { document } = await open([SCRIPTED_TRAILER, { raw }]);

    expect(document.catalogId).toBe('4 0');
  });

  it('still reads a trailer that follows an unclosed dictionary in an earlier object', async () => {
    const { document } = await open([{ raw: '30 0 obj\n<< /A [ 1 2\nendobj\n' }, SCRIPTED_TRAILER]);

    expect(document.catalogId).toBe('4 0');
  });

  it.each([
    ['null', 'null'],
    ['a number', '5'],
    ['a missing object', '99 0 R'],
  ])('rejects a root whose /Pages is %s, as PDFium does', async (_, pages) => {
    const { actions, document } = await open([
      { raw: `12 0 obj\n<< /Type /Catalog /Pages ${pages} /OpenAction 7 0 R >>\nendobj\n` },
      { root: '12 0 R' },
    ]);

    expect(document.catalogId).toBe('1 0');
    expect(document.recoveredCatalog?.rejected).toMatchObject({ reason: 'not-catalog', root: '12 0' });
    expect(actions.notes[0]).toContain(
      'names 12 0 obj as /Root, which is not a catalogue: a dictionary whose /Pages points to a dictionary.'
    );
  });

  it('accepts a root whose /Pages points to any dictionary, as PDFium does', async () => {
    const { document } = await open([
      { raw: '12 0 obj\n<< /Type /Catalog /Pages 6 0 R /OpenAction 7 0 R >>\nendobj\n' },
      { root: '12 0 R' },
    ]);

    expect(document.catalogId).toBe('12 0');
    expect(document.recoveredCatalog?.rejected).toBeUndefined();
  });

  it('checks at most 1,000 trailers, newest first, and says so', async () => {
    const decoys = Array.from({ length: 1000 }, () => {
      return { root: 'missing' };
    });
    const { actions, document } = await open([SCRIPTED_TRAILER, ...decoys]);

    expect(document.catalogId).toBe('1 0');
    expect(document.recoveredCatalog).toMatchObject({ limited: true, rejected: { count: 1000 }, source: 'scan' });
    expect(recoveredTrailerNote(document.recoveredCatalog, document.recoveredTrailer, document.catalogId)).toContain(
      '/Root is 1 0 obj, the first catalogue found by scanning the file, as none of the last 1,000 trailers, the ones checked, names a usable one.'
    );
    expect(actions.notes[0]).toContain(
      'The 999 trailers before it name no usable catalogue either. Only the last 1,000 trailers were checked. Actions reads 1 0 obj'
    );
  });

  it('checks each root object once, so many trailers naming a large object stay fast', async () => {
    const entries = Array.from({ length: 20_000 }, (_, index) => {
      return `/K${index} [${index}]`;
    });
    const large = `12 0 obj\n<< /Type /Catalog ${entries.join(' ')} >>\nendobj\n`;
    const trailers = Array.from({ length: 900 }, () => {
      return { root: '12 0 R' };
    });
    const started = performance.now();
    // An unmemoised check parses the 20,000-entry object 900 times and takes tens of seconds.
    const { document } = await open([{ raw: large }, ...trailers]);

    expect(document.recoveredCatalog?.rejected?.count).toBe(900);
    expect(performance.now() - started).toBeLessThan(5000);
  });

  it('reads a catalogue packed in an object stream', async () => {
    const { actions, document } = await open([{ root: 'compressed' }]);

    expect(document.catalogId).toBe('10 0');
    expect(
      document.objects.find((object) => {
        return object.id === '10 0';
      })?.provenance.type
    ).toBe('decoded');
    expect(openActions(actions)).toEqual(['JavaScript /OpenAction 7 0']);
    expect(actions.notes).toEqual([
      'This file has 3 catalogues. Actions reads 10 0 obj, the /Root of the last readable trailer, as PDFium does. The other catalogues, objects 1 and 4, are not read. A reader that rebuilds the file another way may use one of them and run different actions.',
    ]);
  });

  it('accepts a root without /Type when it has /Pages, as PDFium does', async () => {
    const { actions, document } = await open([{ root: 'untyped' }]);

    expect(document.catalogId).toBe('11 0');
    expect(openActions(actions)).toEqual(['JavaScript /OpenAction 7 0']);
    expect(actions.notes[0]).toContain('This file has 3 catalogues. Actions reads 11 0 obj');
  });

  it('finds the root by object number when the generation differs, and reads the object found', async () => {
    const { document } = await open([{ root: '4 1 R' }]);

    expect(document.catalogId).toBe('4 0');
    expect(catalogueWarnings(document)).toEqual([]);
  });

  it('falls back to an earlier trailer when the last one names a missing object, and says so', async () => {
    const { actions, document } = await open([{ root: 'scripted' }, { root: 'missing' }]);
    const offset = document.recoveredCatalog?.rejected?.offset;
    const used = document.recoveredCatalog?.trailer?.offset;
    const fallback = `The last readable trailer, at offset ${offset}, names 99 0 obj as /Root, which is not in the file.`;

    expect(document.catalogId).toBe('4 0');
    expect(recoveredTrailerNote(document.recoveredCatalog, document.recoveredTrailer, document.catalogId)).toContain(
      `/Root is 4 0 obj, the object whose number the trailer at offset ${used} names, as the last readable trailer names no usable catalogue.`
    );
    expect(document.recoveredCatalog).toEqual({
      rejected: { count: 1, kind: 'trailer', offset: expect.any(Number), reason: 'missing', root: '99 0' },
      source: 'trailer',
      trailer: { kind: 'trailer', offset: expect.any(Number) },
    });
    expect(catalogueWarnings(document)).toEqual([
      `Recovered catalogue: ${fallback} The inspector reads 4 0 obj, the /Root of the trailer at offset ${used}. PDFium does not open such a file.`,
    ]);
    expect(actions.notes).toEqual([
      `${fallback} Actions reads 4 0 obj, the /Root of the trailer at offset ${used}. PDFium does not open such a file.`,
      `This file has 2 catalogues. ${OTHER_PLAIN}`,
    ]);
  });

  it('falls back to the first catalogue found by the scan when the only trailer names a missing object', async () => {
    const { actions, document } = await open([{ root: 'missing' }]);

    expect(document.catalogId).toBe('1 0');
    expect(document.recoveredCatalog?.source).toBe('scan');
    expect(actions.notes[0]).toMatch(
      /^The last readable trailer, at offset \d+, names 99 0 obj as \/Root, which is not in the file\. Actions reads 1 0 obj, the first catalogue found by scanning the file\. PDFium does not open such a file\.$/
    );
    expect(actions.notes[1]).toBe(`This file has 2 catalogues. ${OTHER_SCRIPTED}`);
  });

  it('falls back when the last trailer names an object that is not a catalogue', async () => {
    const { actions, document } = await open([{ root: 'page' }]);

    expect(document.catalogId).toBe('1 0');
    expect(document.recoveredCatalog?.rejected?.reason).toBe('not-catalog');
    expect(actions.notes[0]).toContain(
      'names 3 0 obj as /Root, which is not a catalogue: a dictionary whose /Pages points to a dictionary.'
    );
  });

  it('counts the trailers that name no usable catalogue', async () => {
    const { actions, document } = await open([{ root: 'scripted' }, { root: 'page' }, { kind: 'stream', root: 'missing' }]);

    expect(document.catalogId).toBe('4 0');
    expect(document.recoveredCatalog?.rejected).toMatchObject({ count: 2, kind: 'stream', reason: 'missing' });
    expect(actions.notes[0]).toMatch(
      /^The last readable trailer, a cross-reference stream at offset \d+, names 99 0 obj as \/Root, which is not in the file\. The trailer before it names no usable catalogue either\. Actions reads 4 0 obj/
    );
  });

  it('uses the first catalogue found by the scan when there is no readable trailer, and says so', async () => {
    const { actions, document } = await open([]);

    expect(document.catalogId).toBe('1 0');
    expect(document.recoveredCatalog).toEqual({ source: 'scan' });
    expect(catalogueWarnings(document)).toEqual([
      'Recovered catalogue: No readable trailer names a /Root. The inspector reads 1 0 obj, the first catalogue found by scanning the file. PDFium does not open such a file.',
    ]);
    expect(actions.notes).toEqual([
      'No readable trailer names a /Root. Actions reads 1 0 obj, the first catalogue found by scanning the file. PDFium does not open such a file.',
      `This file has 2 catalogues. ${OTHER_SCRIPTED}`,
    ]);
  });

  it('says when the file has no catalogue and a page tree is read instead', async () => {
    const { actions, document } = await open([], false);

    expect(document.catalogId).toBe('2 0');
    expect(document.recoveredCatalog).toEqual({ source: 'pages' });
    expect(actions.notes[0]).toBe(
      'No readable trailer names a /Root. The file has no catalogue either, so Actions reads 2 0 obj, the first page tree found by scanning the file. PDFium does not open such a file.'
    );
  });

  it('lists the fallback warning in Issues', async () => {
    const { document } = await open([]);
    const issue = documentIssues(document).find((candidate) => {
      return candidate.evidence.startsWith('Recovered catalogue:');
    });

    expect(issue).toMatchObject({ severity: 'warning', title: 'Inspector had to pick a starting point' });
    expect(issue?.objectId).toBeUndefined();
  });

  it.each([
    { case: 'the last trailer', catalogs: true, source: 'trailer', trailers: [{ root: 'scripted' }] },
    { case: 'an earlier trailer', catalogs: true, source: 'trailer', trailers: [{ root: 'scripted' }, { root: 'missing' }] },
    { case: 'the scan', catalogs: true, source: 'scan', trailers: [] },
    { case: 'a page tree', catalogs: false, source: 'pages', trailers: [] },
  ])('lists each corrupted object once in Issues when the catalogue comes from $case', async ({ catalogs, source, trailers }) => {
    // Object 13 0 follows every catalogue, as the first item written after the objects. Object 14 0 is cut off, and the
    // stream data of 16 0 ends the file before its /Length or an endstream.
    const after = { raw: '13 0 obj\n]\nendobj\n14 0 obj\n<< /Kids [ 1 2\n15 0 obj\n<< >>\nendobj\n' };
    const cutStream = { raw: '16 0 obj\n<< /Length 500 >>\nstream\nabc\n' };
    const { document } = await inspect(recoveredCatalogPdf({ catalogs, corrupted: true, trailers: [after, ...trailers, cutStream] }).bytes);
    const corrupted = documentIssues(document).filter((issue) => {
      return issue.evidence.endsWith('appears corrupted or truncated');
    });

    expect(document.recoveredCatalog?.source).toBe(source);
    expect(
      corrupted.map((issue) => {
        return issue.evidence;
      })
    ).toEqual([
      'Object 12 0 appears corrupted or truncated',
      'Object 13 0 appears corrupted or truncated',
      'Object 14 0 appears corrupted or truncated',
      'Object 16 0 appears corrupted or truncated',
    ]);
  });

  it.each([
    { case: 'the scan', trailers: [] },
    { case: 'a trailer', trailers: [{ root: 'scripted' }] },
  ])('ignores object syntax inside a string or stream data, catalogue from $case', async ({ trailers }) => {
    // Object 14 0 has a bad keyword, so it is checked. The scan also finds an object 15 0 inside its string and an object
    // 17 0 inside the stream data of 16 0; neither is an object, and 15 0 doesn't cut 14 0 short.
    const inString = { raw: '14 0 obj\n<< /Note (x 15 0 obj y) /K foo >>\nendobj\n' };
    const inStream = { raw: '16 0 obj\n<< /Length 18 >>\nstream\nq 17 0 obj [ 1 2 Q\nendstream\nendobj\n' };
    const { document } = await inspect(recoveredCatalogPdf({ trailers: [inString, inStream, ...trailers] }).bytes);

    expect(corruptedWarnings(document)).toEqual([]);
  });

  it.each([
    ['another header', '14 0 obj\n'],
    ['another header, with a comment between them', '14 0 obj % cut off\n'],
    ['an open hex string', '14 0 obj\n<414\n'],
    ['a dictionary with an open hex string', '14 0 obj\n<< /A <414\n'],
    [
      'a stream that takes in the next one, with a fault in its dictionary',
      '14 0 obj\n<< /A foo /Length 500 >>\nstream\nabc\n16 0 obj\n<< /Length 3 >>\nstream\nxyz\nendstream\nendobj\n',
    ],
    ['an open hex string after a comment with a bracket', '14 0 obj % >\n<414\n'],
  ])('lists an object that runs into the next one: %s', async (_name, raw) => {
    const { document } = await inspect(recoveredCatalogPdf({ trailers: [{ raw: raw + NEXT_OBJECT }, SCRIPTED_TRAILER] }).bytes);
    const issues = documentIssues(document).filter((issue) => {
      return issue.evidence.includes('corrupted');
    });

    expect(issues).toMatchObject([{ evidence: 'Object 14 0 appears corrupted or truncated', objectId: '14 0' }]);
  });

  it.each([
    ['nothing', '14 0 obj'],
    ['a trailer', '14 0 obj\ntrailer\n<< /Size 30 /Root 4 0 R >>\n'],
    ['a string that never closes, after a comment with one that does', '14 0 obj % (a)\n(a\n'],
    ['a string that never closes', '14 0 obj\n(a (b)\n15 0 obj\n7\nendobj\n'],
    ['a hex string that never closes', '14 0 obj\n<41\n'],
    ['a string with an escaped bracket at the end', '14 0 obj\n(a \\)'],
    ['a string with only a nested bracket at the end', '14 0 obj\n(a (b)'],
    ['startxref, in a hex string', '14 0 obj\n<< /A <41\nstartxref\n99\n%%EOF\n'],
  ])('lists the last object when it is cut off before %s', async (_name, raw) => {
    const { bytes } = recoveredCatalogPdf({ trailers: [SCRIPTED_TRAILER] });
    const { document } = await inspect(Buffer.concat([bytes, Buffer.from(raw)]));

    expect(corruptedWarnings(document)).toEqual(['Object 14 0 appears corrupted or truncated']);
  });

  it('lists a header at the very end of the file, after a cut-off hex string', async () => {
    const { bytes } = recoveredCatalogPdf({ trailers: [SCRIPTED_TRAILER] });
    const { document } = await inspect(Buffer.concat([bytes, Buffer.from('14 0 obj\n<41\n15 0 obj')]));

    expect(corruptedWarnings(document)).toEqual([
      'Object 14 0 appears corrupted or truncated',
      'Object 15 0 appears corrupted or truncated',
    ]);
  });

  it('lists each object of a run that is cut off, but not a readable one that a hex string hides', async () => {
    const run = '12 0 obj\n13 0 obj\n14 0 obj\n<< /A <414\n16 0 obj\n<< /B <41\n17 0 obj % 19 0 obj\n[(x 20 0 obj y)]\n18 0 obj\n';
    const hidden = '15 0 obj\n<< /Length 3 >>\nstream\nabc\nendstream\nendobj\n';
    const { document } = await inspect(recoveredCatalogPdf({ trailers: [{ raw: run + hidden }, SCRIPTED_TRAILER] }).bytes);

    expect(corruptedWarnings(document)).toEqual(
      ['12 0', '13 0', '14 0', '16 0', '18 0'].map((id) => {
        return `Object ${id} appears corrupted or truncated`;
      })
    );
  });

  it.each([
    ['a number and no endobj', '14 0 obj\n7\n'],
    ['a number on the line of the next header', '14 0 obj 7 '],
    ['a reference and no endobj', '14 0 obj\n3 0 R\n'],
    ['a dictionary and no endobj', '14 0 obj\n<< /A 1 >>\n'],
    ['a string and no endobj', '14 0 obj\n(a)\n'],
    ['a number with endobj straight after it', '14 0 obj 7endobj\n'],
    ['a dictionary with endobj straight after it', '14 0 obj<</A 1>>endobj '],
    ['a string after a comment with a bracket', '14 0 obj % :(\n(a)\nendobj\n'],
    ['a spaced hex string', '14 0 obj\n< 4 1\n 42 >endobj\n'],
    ['a header inside a string', '14 0 obj\n(x 16 0 obj y)\nendobj\n'],
    ['a header inside a comment', '14 0 obj % 16 0 obj\n7\nendobj\n'],
    ['headers inside stream data', '14 0 obj\n<< /Length 22 >>\nstream\n17 0 obj 18 0 obj <41 Q\nendstream\nendobj\n'],
    ['an earlier copy that is cut off', '14 0 obj\n14 0 obj\n<< /A 1 >>\nendobj\n'],
  ])('does not list a complete object: %s', async (_name, raw) => {
    const { document } = await inspect(recoveredCatalogPdf({ trailers: [{ raw: raw + NEXT_OBJECT }, SCRIPTED_TRAILER] }).bytes);

    expect(document.recovered).toBe(true);
    expect(corruptedWarnings(document)).toEqual([]);
  });

  it.each([
    ['string', '16 0 obj\n(a > b 20 0 obj c)\nendobj\n'],
    ['comment', '16 0 obj % a > b 20 0 obj\n7\nendobj\n'],
    ['dictionary, after a comment with a header', '% 17 0 obj\n16 0 obj\n<< /B 1 >>\nendobj\n'],
  ])('does not list a complete object after a cut-off hex string that ends in its %s', async (_name, raw) => {
    const { document } = await inspect(recoveredCatalogPdf({ trailers: [{ raw: `14 0 obj\n<41\n${raw}` }, SCRIPTED_TRAILER] }).bytes);

    expect(corruptedWarnings(document)).toEqual(['Object 14 0 appears corrupted or truncated']);
  });

  it.each([
    ['a packed copy', `14 0 obj\n${packedObject(14)}`, '14 0'],
    ['a packed copy, after an open hex string', `14 0 obj\n<414\n${packedObject(14)}`, '14 0'],
    ['a later copy', '14 0 obj\n14 0 obj\n<< /Whole true >>\nendobj\n', '14 0'],
    ['a later copy with a higher generation', '14 0 obj\n14 1 obj\n<< /Whole true >>\nendobj\n', '14 1'],
  ])('does not list a cut-off copy replaced by %s', async (_name, raw, id) => {
    const { document } = await inspect(recoveredCatalogPdf({ trailers: [{ raw: raw + NEXT_OBJECT }, SCRIPTED_TRAILER] }).bytes);

    expect(copiesOf14(document)).toEqual([[id, true]]);
    expect(corruptedWarnings(document)).toEqual([]);
  });

  it.each([
    ['a packed copy of another object', `14 0 obj\n${packedObject(16)}`, '14 0'],
    ['a packed copy before it', `${packedObject(14)}14 0 obj\n`, '14 0'],
    ['a packed copy with a lower generation after it', `14 1 obj\n${packedObject(14)}`, '14 1'],
    ['a whole copy before it', '14 0 obj\n<< /Whole true >>\nendobj\n14 0 obj\n', '14 0'],
    ['a whole copy before it with another generation', '14 0 obj\n<< /Whole true >>\nendobj\n14 1 obj\n', '14 1'],
    ['a packed copy that replaces only generation 0', `14 0 obj\n<< /A 1 >>\nendobj\n14 1 obj\n${packedObject(14)}`, '14 1'],
  ])('lists a cut-off copy that the index keeps, with %s', async (_name, raw, id) => {
    const { document } = await inspect(recoveredCatalogPdf({ trailers: [{ raw: raw + NEXT_OBJECT }, SCRIPTED_TRAILER] }).bytes);

    expect(copiesOf14(document)).toEqual([[id, false]]);
    expect(corruptedWarnings(document)).toEqual([`Object ${id} appears corrupted or truncated`]);
  });

  it('lists a cut-off copy that PDFium keeps over a later copy with a lower generation', async () => {
    const raw = '14 1 obj\n<414\n14 0 obj\n<< /Whole true >>\nendobj\n';
    const { document } = await inspect(recoveredCatalogPdf({ trailers: [{ raw: raw + NEXT_OBJECT }, SCRIPTED_TRAILER] }).bytes);

    expect(copiesOf14(document)).toEqual([['14 0', true]]);
    expect(corruptedWarnings(document)).toEqual(['Object 14 1 appears corrupted or truncated']);
  });

  it.each([
    ['', '', '3 more objects run'],
    [', without the replaced ones', '100 1 obj\n<< /A 1 >>\nendobj\n101 1 obj\n<< /A 1 >>\nendobj\n', '1 more object runs'],
  ])('counts the objects past the first 100 that run into the next one%s', async (_name, whole, count) => {
    const cutOff = Array.from({ length: 103 }, (_, index) => {
      return `${100 + index} 0 obj\n`;
    }).join('');
    const { document } = await inspect(recoveredCatalogPdf({ trailers: [{ raw: cutOff + whole + NEXT_OBJECT }, SCRIPTED_TRAILER] }).bytes);

    expect(corruptedWarnings(document)).toHaveLength(100);
    expect(document.warnings).toContain(`Corrupted or truncated objects not listed: ${count} into the next one.`);
  });

  it.each([
    ['has no value', '12 0 obj\n%%EOF\n', 'Expected object value'],
    ['is an array', '12 0 obj [ 1 2 >> ] endobj\n', 'Unexpected delimiter: >>'],
    ['is a stream', '12 0 obj\n<< /Length 500 >>\nstream\nabc\n', 'Stream has no valid /Length and no endstream found'],
  ])('gives the reason once for an object it cannot read that %s', async (_name, raw, reason) => {
    const { bytes } = recoveredCatalogPdf({ trailers: [SCRIPTED_TRAILER] });
    const { document } = await inspect(Buffer.concat([bytes, Buffer.from(`${raw}%%EOF\n`)]));

    expect(
      documentIssues(document)
        .map((issue) => {
          return issue.evidence;
        })
        .filter((evidence) => {
          return evidence.includes('12 0');
        })
    ).toEqual([
      `Failed to parse object 12 0: ${reason}`,
      'Object 12 0 appears corrupted or truncated',
      'Object 12 0 could not be resolved.',
    ]);
  });

  it.each([
    ['dictionary', '14 0 obj\n<< /A foo >>\nendobj\n'],
    ['stream', '14 0 obj\n<< /A foo /Length 3 >>\nstream\nabc\nendstream\nendobj\n'],
  ])('links the reason to a %s it can still read, without saying that it failed', async (_name, raw) => {
    const { document } = await inspect(recoveredCatalogPdf({ trailers: [{ raw }, SCRIPTED_TRAILER] }).bytes);
    const issues = documentIssues(document);

    expect(issues).toContainEqual(expect.objectContaining({ evidence: 'Object 14 0: Unexpected keyword: foo', objectId: '14 0' }));
    expect(
      issues.filter((issue) => {
        return issue.evidence.startsWith('Failed to parse');
      })
    ).toEqual([]);
  });

  it('does not carry the recovery over to the next document', async () => {
    const inspector = new PdfInspector();

    await inspect(recoveredCatalogPdf({ trailers: [] }).bytes, inspector);
    const { actions, document } = await inspect(
      classicPdf([
        [1, '<< /Type /Catalog /Pages 2 0 R >>'],
        [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
        [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>'],
      ]).bytes,
      inspector
    );

    expect(document.recovered).toBe(false);
    expect(document.recoveredCatalog).toBeUndefined();
    expect(document.recoveredTrailer).toBeUndefined();
    expect(catalogueWarnings(document)).toEqual([]);
    expect(actions.notes).toEqual([]);
  });
});

describe('a file with more than one catalogue', () => {
  it("names the trailer's /Root in an intact file, without a reader warning", async () => {
    const { actions, document } = await inspect(
      classicPdf([
        [1, '<< /Type /Catalog /Pages 2 0 R >>'],
        [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
        [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>'],
        [4, '<< /Type /Catalog /Pages 2 0 R /OpenAction << /S /JavaScript /JS (app.alert\\(1\\);) >> >>'],
        [5, '<< /Type /Catalog /Pages 2 0 R >>'],
      ]).bytes
    );

    expect(document.recovered).toBe(false);
    expect(actions.actions).toEqual([]);
    expect(actions.notes).toEqual([
      "This file has 3 catalogues. Actions reads 1 0 obj, the trailer's /Root. The other catalogues, objects 4 and 5, are not read.",
    ]);
  });

  it('adds the notes before the walk, so walk notes cannot push them out', async () => {
    const { document } = await open([{ root: 'missing' }]);
    const objects = new Map(
      document.objects
        .filter((object) => {
          return object.id !== '2 0';
        })
        .map((object) => {
          return [object.id, object];
        })
    );
    const { notes } = documentActions(document, objects);

    expect(notes[0]).toMatch(/^The last readable trailer/);
    expect(notes[1]).toMatch(/^This file has 2 catalogues\./);
  });
});

describe('recoveredCatalogReport', () => {
  it('names the same trailer limit as the parser adapter', () => {
    expect(MAX_RECOVERY_TRAILERS).toBe(inspectionMaxRecoveryTrailers);
  });

  it('has no warning or summary for a file that was not recovered', () => {
    expect(recoveredCatalogReport(null, '1 0')).toEqual({ warnings: [] });
  });

  it('has a summary and no warning when the last readable trailer gives the catalogue', () => {
    expect(recoveredCatalogReport({ rejected: null, source: 'trailer', trailer: { kind: 'stream', offset: 9 } }, '4 0')).toEqual({
      summary: { source: 'trailer', trailer: { kind: 'stream', offset: 9 } },
      warnings: [],
    });
  });

  it('classifies its warning ahead of the generic rules', () => {
    const [warning] = recoveredCatalogReport({ rejected: null, source: 'scan' }, '1 0').warnings;

    expect(diagnosticIssue(warning).title).toBe('Inspector had to pick a starting point');
  });
});

const trailerOffsets = (bytes: Uint8Array) => {
  const text = Buffer.from(bytes).toString('latin1');
  const offsets = [];

  for (let at = text.indexOf('trailer'); at !== -1; at = text.indexOf('trailer', at + 1)) {
    offsets.push(at);
  }

  return offsets;
};

const note = (document: PdfDocumentInfo) => {
  return recoveredTrailerNote(document.recoveredCatalog, document.recoveredTrailer, document.catalogId);
};

describe('trailer rebuilt for a file recovered by scanning', () => {
  const BUILT =
    'The parser built this dictionary when it rebuilt the cross-references by scanning the file, so it is not in the file. /Size is the highest object number found, plus one.';

  it('says the trailer was built and which trailer gives /Root', async () => {
    const { bytes } = recoveredCatalogPdf();
    const { document } = await inspect(bytes);
    const [offset] = trailerOffsets(bytes);

    expect(document.recoveredTrailer).toEqual({ keys: [] });
    expect(note(document)).toBe(`${BUILT} /Root is 4 0 obj, the object whose number the trailer at offset ${offset} names.`);
  });

  it('says which trailer each copied key comes from', async () => {
    const { bytes } = recoveredCatalogPdf({
      trailers: [
        {
          raw: 'trailer\n<< /Size 30 /Root 4 0 R /ID [<01> <02>] /Info 7 0 R >>\n',
        },
        { raw: 'trailer\n<< /Size 30 /Root 4 0 R /Info 3 0 R >>\n' },
      ],
    });
    const { document } = await inspect(bytes);
    const [first, last] = trailerOffsets(bytes);

    expect(document.recoveredTrailer).toEqual({
      keys: [
        { key: 'ID', kind: 'trailer', offset: first },
        { key: 'Info', kind: 'trailer', offset: last },
      ],
    });
    expect(note(document)).toBe(
      `${BUILT} /Root is 4 0 obj, the object whose number the trailer at offset ${last} names. /ID comes from the trailer at offset ${first}. /Info comes from the trailer at offset ${last}.`
    );
  });

  it('groups the keys copied from one trailer', async () => {
    const { bytes } = recoveredCatalogPdf({
      trailers: [
        {
          raw: 'trailer\n<< /Size 30 /Root 4 0 R /ID [<01> <02>] /Info 7 0 R >>\n',
        },
      ],
    });
    const { document } = await inspect(bytes);
    const [offset] = trailerOffsets(bytes);

    expect(note(document)).toBe(
      `${BUILT} /Root is 4 0 obj, the object whose number the trailer at offset ${offset} names. /ID and /Info come from the trailer at offset ${offset}.`
    );
  });

  it('says /Root comes from the scan when no trailer names a usable catalogue', async () => {
    const { document } = await open([]);

    expect(note(document)).toBe(
      `${BUILT} /Root is 1 0 obj, the first catalogue found by scanning the file, as no readable trailer names a usable one.`
    );
  });

  it('says /Root is a page tree when the file has no catalogue', async () => {
    const { document } = await open([], false);

    expect(document.recoveredCatalog?.source).toBe('pages');
    expect(note(document)).toBe(
      `${BUILT} /Root is 2 0 obj, the first page tree found by scanning the file, as the scan found no catalogue.`
    );
  });
});
