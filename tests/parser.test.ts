import { deflateSync } from 'node:zlib';
import {
  InspectionDocumentParser,
  InspectionScanner,
  PdfRef,
  inspectionClearObjectLocations,
  inspectionCompressedLocation,
  inspectionDecodeAttemptCount,
  inspectionDecodeWithin,
  inspectionMaxFilters,
  inspectionMaxPageTreeEntries,
  inspectionMaxDirectPages,
  inspectionMaxRepeatedPageTreeEntries,
  inspectionPdfiumMaxPageLevel,
  inspectionPdfiumPageLimit,
  inspectionObjectLocation,
  inspectionPageWalk,
  inspectionReadIndirect,
  inspectionStreamMemory,
} from 'pdf-internals-viewer/inspection';
import { describe, expect, it, vi } from 'vitest';

import type { PdfValue } from '../src/lib/pdf/types';

import { ENCRYPT_TRAILER, encryptBody } from '../scripts/fixtures/encrypt-fixture.mjs';
// The fixture generator is deliberately plain Node ESM, shared with sample generation.
// @ts-expect-error local JavaScript fixture helpers have no declaration file
import {
  minimalPdf,
  compressedPdf,
  incrementalPdf,
  misleadingStreamPdf,
  resourcesPdf,
  filteredPdf,
  encryptedPdf,
  classicPdf,
  oversizedDecodedPdf,
  inheritedNamesPdf,
  INHERITED_NAMES,
  predictedStreamsPdf,
  predictorPdf,
  flateChainPdf,
  largeDecodedStreamsPdf,
  deepKidsPdf,
  sharedLengthPdf,
  packedLengthPdf,
  separateLengthsPdf,
  kidGenerationsPdf,
  pageGenerationPdf,
  repeatedPagesPdf,
  sharedKidsGenerationsPdf,
} from '../scripts/fixtures/pdf-fixtures.mjs';
// @ts-expect-error shared JavaScript fixture generator
import { wideKidsPdf } from '../scripts/fixtures/relationship-fixtures.mjs';
import { DocumentReceiver, DocumentTransfer } from '../src/lib/pdf/document-transfer';
import { PdfInspector } from '../src/lib/pdf/inspector';
import { documentIssues } from '../src/lib/pdf/issues';
import {
  MAX_ARRAY_ITEMS,
  MAX_DANGLING_WARNINGS,
  MAX_DISPLAY_BYTES,
  MAX_FILTER_CHAIN,
  MAX_OBJECT_VALUES,
  MAX_DIRECT_PAGES,
  MAX_PAGE_TREE_ENTRIES,
  MAX_REPEATED_PAGE_TREE_ENTRIES,
  MAX_REPEATED_PAGE_WARNINGS,
  PDFIUM_MAX_PAGE_DEPTH,
  PDFIUM_PAGE_LIMIT,
} from '../src/lib/pdf/limits';
import { pageRotationSummary } from '../src/lib/pdf/page-rotation';
import { countReads } from './count-reads';

const object = (document: Awaited<ReturnType<PdfInspector['open']>>, id: string) => {
  const value = document.objects.find((item) => {
    return item.id === id;
  });

  if (!value) {
    throw new Error(`Missing object ${id}`);
  }

  return value;
};

describe('read-only PDF inspection', () => {
  it('maps exact original object boundaries and builds reference links', async () => {
    const fixture = minimalPdf();
    const document = await new PdfInspector().open(fixture.bytes, 'minimal.pdf');

    expect(document.pages).toEqual(['3 0']);
    expect(document.catalogId).toBe('1 0');
    expect(document.xrefFormat).toBe('table');
    expect(document.objects).toHaveLength(5);
    for (const entry of document.objects) {
      expect(entry.provenance).toEqual({
        range: fixture.ranges.get(entry.objectNumber),
        type: 'file',
      });
    }

    expect(object(document, '4 0').referencedBy).toContain('3 0');
    expect(object(document, '3 0').references).toContain('4 0');
  });

  it('preserves stream boundaries when stream data contains fake object/end markers', async () => {
    const fixture = misleadingStreamPdf();
    const inspector = new PdfInspector();
    const document = await inspector.open(fixture.bytes);

    expect(document.objects).toHaveLength(5);
    expect(object(document, '4 0').provenance).toEqual({
      range: fixture.ranges.get(4),
      type: 'file',
    });
    expect(inspector.readStream('4 0', 'raw').text).toBe(fixture.data);
  });

  it.each([false, true])('reads compressed objects and correct decoded/container coordinates, hybrid=%s', async (hybrid) => {
    const fixture = compressedPdf(hybrid);
    const inspector = new PdfInspector();
    const document = await inspector.open(fixture.bytes);

    expect(document.xrefFormat).toBe(hybrid ? 'hybrid' : 'stream');
    expect(document.pages).toEqual(['3 0']);
    expect(document.objects).toHaveLength(7);
    for (const id of [1, 2, 3, 5]) {
      const record = object(document, `${id} 0`);

      expect(record.provenance).toEqual({
        containerId: '6 0',
        containerRange: fixture.ranges.get(6),
        range: fixture.locations.get(id),
        type: 'decoded',
      });
      expect(record.source).toContain('<<');
    }
  });

  it('reads an object stream whose filter uses the abbreviated name', async () => {
    const fixture = compressedPdf();
    const full = await new PdfInspector().open(fixture.bytes);
    // Padding keeps every byte offset in the cross-reference stream valid.
    const text = Buffer.from(fixture.bytes).toString('latin1').replace('/Filter /FlateDecode', '/Filter /Fl'.padEnd(20));
    const document = await new PdfInspector().open(new Uint8Array(Buffer.from(text, 'latin1')));

    expect(text).toContain('/Filter /Fl ');
    expect(document.xrefFormat).toBe('stream');
    expect(document.objects).toHaveLength(7);
    expect(object(document, '1 0').provenance).toEqual(object(full, '1 0').provenance);
    expect(documentIssues(document)).toEqual(documentIssues(full));
  });

  it.each(['/Fl', '/AHx'])('reads a cross-reference stream filtered with %s', async (filter) => {
    const full = await new PdfInspector().open(compressedPdf(false, '/FlateDecode').bytes);
    const document = await new PdfInspector().open(compressedPdf(false, filter).bytes);

    expect(document.xrefFormat).toBe('stream');
    expect(document.objects).toHaveLength(7);
    expect(documentIssues(full)).toEqual([]);
    expect(documentIssues(document)).toEqual([]);
  });

  it('selects current incremental objects and respects free xref entries', async () => {
    const fixture = incrementalPdf();
    const document = await new PdfInspector().open(fixture.bytes);

    expect(
      document.objects.some((item) => {
        return item.id === '6 0';
      })
    ).toBe(false);
    const page = object(document, '3 0');

    expect(page.provenance.type).toBe('file');
    if (page.provenance.type === 'file') {
      expect(page.provenance.range.start).toBe(fixture.updatedOffset);
    }

    expect(page.source).toContain('/Rotate 90');
  });

  it('decodes Flate streams while preserving source bytes and inherited resources', async () => {
    const fixture = resourcesPdf();
    const original = fixture.bytes.slice();
    const inspector = new PdfInspector();
    const document = await inspector.open(fixture.bytes);

    expect(inspector.readStream('4 0', 'decoded').text).toContain('(Resources and references)');
    expect(object(document, '2 0').references).toContain('5 0');
    expect(object(document, '6 0').label).toContain('Image');
    expect(fixture.bytes).toEqual(original);
  });

  it('keeps keys, types and filters named after inherited object properties as ordinary names', async () => {
    const inspector = new PdfInspector();
    const document = await inspector.open(inheritedNamesPdf().bytes);
    const keys = (id: string) => {
      const { value } = object(document, id);

      return value.type === 'dictionary' || value.type === 'stream'
        ? value.entries.map((entry) => {
            return entry.key;
          })
        : [];
    };

    expect(keys('3 0')).toEqual(expect.arrayContaining(INHERITED_NAMES));
    expect(object(document, '6 0').kind).toBe('__proto__');
    expect(object(document, '6 0').stream?.filters).toEqual(['constructor']);
    expect(inspector.readStream('6 0', 'decoded').error).toBe(
      'Decoded inspection does not support /constructor. Raw stream bytes remain available.'
    );
    expect(inspector.readStream('4 0', 'decoded').text).toContain(INHERITED_NAMES.join('\n'));
  });

  it('decodes chained ASCIIHex/Flate filters', async () => {
    const fixture = filteredPdf('asciihex-flate');
    const inspector = new PdfInspector();

    await inspector.open(fixture.bytes);
    expect(inspector.readStream('4 0', 'decoded').text).toBe(fixture.content);
  });

  it('decodes ASCII85', async () => {
    const inspector = new PdfInspector();

    await inspector.open(filteredPdf('ascii85').bytes);
    expect(inspector.readStream('4 0', 'decoded').text).toBe('Hello world!');
  });

  it.each([
    ['abbreviated-asciihex-flate', 'asciihex-flate'],
    ['abbreviated-ascii85', 'ascii85'],
  ])('decodes abbreviated filter names (%s) as the full names', async (abbreviated, full) => {
    const inspector = new PdfInspector();

    await inspector.open(filteredPdf(full).bytes);
    const expected = inspector.readStream('4 0', 'decoded');

    await inspector.open(filteredPdf(abbreviated).bytes);
    const actual = inspector.readStream('4 0', 'decoded');

    expect(actual.error).toBeUndefined();
    expect(actual.text).toBe(expected.text);
    expect(actual.text).not.toBe('');
  });

  it('applies PNG predictors after Flate decompression', async () => {
    const inspector = new PdfInspector();

    await inspector.open(filteredPdf('predictor').bytes);
    expect(Array.from(inspector.readStream('4 0', 'decoded').bytes)).toEqual([10, 20, 30, 15, 25, 35]);
  });

  it.each(['predictor-ref', 'predictor-array-ref'])('applies PNG predictors from indirect /DecodeParms (%s)', async (kind) => {
    const inspector = new PdfInspector();
    const document = await inspector.open(filteredPdf(kind).bytes);

    expect(Array.from(inspector.readStream('4 0', 'decoded').bytes)).toEqual([10, 20, 30, 15, 25, 35]);
    expect(object(document, '4 0').references).toContain('6 0');
  });

  it.each([
    ['a missing object', 'predictor-dangling-ref'],
    ['a stream', 'predictor-stream-ref'],
  ])('decodes without predictor settings when /DecodeParms points at %s', async (_, kind) => {
    const inspector = new PdfInspector();

    await inspector.open(filteredPdf(kind).bytes);
    const result = inspector.readStream('4 0', 'decoded');

    expect(result.error).toBeUndefined();
    expect(Array.from(result.bytes)).toEqual([0, 10, 20, 30, 2, 5, 5, 5]);
  });

  it.each([
    ['/Predictor 2 /Columns 0', /Predictor \/Columns must be a positive integer, not 0\./],
    ['/Predictor 2 /Columns -1 /Colors -1', /Predictor \/Columns must be a positive integer, not -1\./],
    ['/Predictor 12 /Columns 2.5', /Predictor \/Columns must be a positive integer, not 2\.5\./],
    ['/Predictor 12 /Columns 3 /Colors 0', /Predictor \/Colors must be a positive integer, not 0\./],
    ['/Predictor 2 /Columns 3 /BitsPerComponent 0.5', /Predictor \/BitsPerComponent must be a positive integer, not 0\.5\./],
    ['/Predictor 2 /Columns 3 /BitsPerComponent 0', /Predictor \/BitsPerComponent must be a positive integer, not 0\./],
    ['/Predictor 2 /Columns 3 /BitsPerComponent -3', /Predictor \/BitsPerComponent must be a positive integer, not -3\./],
    ['/Predictor 2 /Columns 3 /BitsPerComponent /Eight', /\/DecodeParms \/BitsPerComponent must be a number, not a name\./],
    ['/Predictor 2 /Columns 3 /BitsPerComponent 3 0 R', /\/DecodeParms \/BitsPerComponent is an indirect reference/],
    ['/Predictor 12 /Columns /Three', /\/DecodeParms \/Columns must be a number, not a name\./],
    ['/Predictor 12 /Columns 5 0 R', /\/DecodeParms \/Columns is an indirect reference, which decoding does not follow\./],
    ['/Predictor 12 /Columns 3 0 R', /\/DecodeParms \/Columns is an indirect reference, which decoding does not follow\./],
    ['/Predictor 3 0 R /Columns 3', /\/DecodeParms \/Predictor is an indirect reference, which decoding does not follow\./],
    [
      `/Predictor 2 /Columns 1${'0'.repeat(200)} /Colors 1${'0'.repeat(200)}`,
      /Predictor \/Columns must be a positive integer, not 1e\+200\./,
    ],
    ['/Predictor 2 /Columns 9007199254740993', /Predictor \/Columns must be a positive integer, not 9007199254740992\./],
  ])('reports %s as malformed predictor settings', async (entries, message) => {
    const inspector = new PdfInspector();

    await inspector.open(predictorPdf(entries).bytes);
    const result = inspector.readStream('4 0', 'decoded');

    expect(result.error).toMatch(message);
    expect(result.bytes.length).toBe(0);
    expect(inspector.readStream('4 0', 'raw').bytes.length).toBeGreaterThan(0);
  });

  it.each([
    ['/Predictor 2 /Columns 100000000', /TIFF predictor settings give rows of 100000000 bytes, longer than the 8 decoded bytes\./],
    ['/Predictor 2 /Columns 9', /TIFF predictor settings give rows of 9 bytes, longer than the 8 decoded bytes\./],
    ['/Predictor 12 /Columns 8', /PNG predictor settings give rows of 9 bytes, longer than the 8 decoded bytes\./],
    [
      '/Predictor 12 /Columns 9007199254740991 /Colors 9007199254740991',
      /PNG predictor settings give rows longer than the 8 decoded bytes\./,
    ],
  ])('reports %s as predictor rows longer than the decoded data', async (entries, message) => {
    const inspector = new PdfInspector();

    await inspector.open(predictorPdf(entries).bytes);
    const result = inspector.readStream('4 0', 'decoded');

    expect(result.error).toMatch(message);
    expect(result.bytes.length).toBe(0);
    expect(inspector.readStream('4 0', 'raw').bytes.length).toBeGreaterThan(0);
  });

  it.each([
    ['/Predictor 2 /Columns 3', 'TIFF', [0, 10, 30, 30, 32, 37]],
    ['/Predictor 12 /Columns 2', 'PNG', [10, 20, 2, 5]],
    ['/Predictor 15 /Columns 1 /BitsPerComponent 16', 'PNG', [10, 20, 2, 5]],
  ])('decodes the whole rows and reports the cut-off last row for %s', async (entries, kind, bytes) => {
    const inspector = new PdfInspector();

    await inspector.open(predictorPdf(entries).bytes);
    const result = inspector.readStream('4 0', 'decoded');

    expect(result.error).toBeUndefined();
    expect(Array.from(result.bytes)).toEqual(bytes);
    expect(result.warning).toBe(
      `The data ends partway through a ${kind} predictor row: the last row has 2 of its 3 bytes${kind === 'PNG' ? ', including its filter-type byte' : ''}. Those 2 bytes are left out of the decoded data.`
    );
    expect(inspector.readStream('4 0', 'raw').warning).toBeUndefined();
  });

  it.each([
    ['/Predictor 2 /Columns 8', [0, 10, 30, 60, 62, 67, 72, 77]],
    ['/Predictor 2 /Columns 4', [0, 10, 30, 60, 2, 7, 12, 17]],
    ['/Predictor 2 /Columns 2 /Colors 2', [0, 10, 20, 40, 2, 5, 7, 10]],
    ['/Predictor 12 /Columns 7', [10, 20, 30, 2, 5, 5, 5]],
    ['/Predictor 12 /Columns 1', [10, 30, 35, 5]],
    ['/Predictor 12 /Columns 2 /BitsPerComponent 12', [10, 20, 30, 15, 25, 35]],
  ])('decodes predictor rows that fill the decoded data exactly (%s)', async (entries, bytes) => {
    const inspector = new PdfInspector();

    await inspector.open(predictorPdf(entries).bytes);
    const result = inspector.readStream('4 0', 'decoded');

    expect(result.error).toBeUndefined();
    expect(Array.from(result.bytes)).toEqual(bytes);
  });

  it.each([
    ['/Columns 2 /BitsPerComponent 4', [0x12, 0x34], [0x13, 0x37]],
    ['/Columns 8 /BitsPerComponent 1', [0b10110000, 0b01000001], [0b11011111, 0b01111110]],
    ['/Columns 4 /BitsPerComponent 2', [0b01101101, 0b11111111], [0b01111011, 0b11100100]],
    ['/Columns 2 /Colors 3 /BitsPerComponent 4', [0x12, 0x34, 0x56, 0x9a, 0xbc, 0xde], [0x12, 0x35, 0x79, 0x9a, 0xb5, 0x79]],
    ['/Columns 3 /BitsPerComponent 4', [0x12, 0x3f, 0x45, 0x6a], [0x13, 0x6f, 0x49, 0xfa]],
    ['/Columns 4 /Colors 2 /BitsPerComponent 1', [0b10011100, 0b11111111], [0b10110000, 0b11001100]],
    ['/Columns 3 /Colors 3 /BitsPerComponent 2', [0x6f, 0xf9, 0x2a], [0x6c, 0x6a, 0xaa]],
    ['/Columns 2 /Colors 9 /BitsPerComponent 1', [0xaa, 0xf1, 0xf3], [0xaa, 0xa4, 0xb3]],
    ['/Columns 2 /Colors 5 /BitsPerComponent 2', [0x6c, 0x7f, 0xf9], [0x6c, 0x46, 0xc9]],
    ['/Columns 2 /BitsPerComponent 16', [0, 0xff, 0, 0x01], [0, 0xff, 0x01, 0]],
  ])('decodes TIFF predictor rows sample by sample (/Predictor 2 %s)', async (entries, input, bytes) => {
    const inspector = new PdfInspector();

    await inspector.open(predictorPdf('/Predictor 2 ' + entries, input).bytes);
    const result = inspector.readStream('4 0', 'decoded');

    expect(result.error).toBeUndefined();
    expect(result.warning).toBeUndefined();
    expect(Array.from(result.bytes)).toEqual(bytes);
  });

  it.each([
    ['3', '/Columns 4 /BitsPerComponent 3'],
    ['5', '/Columns 2 /BitsPerComponent 5'],
    ['12', '/Columns 2 /Colors 2 /BitsPerComponent 12'],
    ['32', '/Columns 1 /BitsPerComponent 32'],
    ['9007199254740991', '/Columns 1 /BitsPerComponent 9007199254740991'],
  ])('reports %s bits per component as unsupported by the TIFF predictor', async (bits, entries) => {
    const inspector = new PdfInspector();

    await inspector.open(predictorPdf('/Predictor 2 ' + entries).bytes);
    const result = inspector.readStream('4 0', 'decoded');

    expect(result.error).toBe(`The TIFF predictor doesn't support ${bits} bits per component: /BitsPerComponent must be 1, 2, 4, 8 or 16.`);
    expect(result.bytes.length).toBe(0);
    expect(inspector.readStream('4 0', 'decoded').error).toBe(result.error);
    expect(inspector.readStream('4 0', 'raw').error).toBeUndefined();
  });

  it.each([
    ['a cross-reference stream', { xref: { bitsPerComponent: 12, colors: 2, columns: 2 } }, ['5 0']],
    ['an object stream', { objStm: { bitsPerComponent: 12, colors: 2, columns: 2 } }, ['4 0']],
    [
      'both streams',
      { objStm: { bitsPerComponent: 3, columns: 8 }, xref: { bitsPerComponent: 12, colors: 2, columns: 2 } },
      ['4 0', '5 0'],
    ],
  ])('still opens a file whose TIFF predictor has an unsupported sample size in %s', async (_, settings, ids) => {
    const { bytes } = predictedStreamsPdf(settings);
    // A cross-reference stream is read without its /Type too.
    const untyped = new Uint8Array(Buffer.from(Buffer.from(bytes).toString('latin1').replace('/Type /XRef', '/Kind /XRef'), 'latin1'));

    for (const file of [bytes, untyped]) {
      const inspector = new PdfInspector();
      const document = await inspector.open(file);

      expect(document.warnings).toEqual([]);
      expect(document.pages).toEqual(['3 0']);
      expect(object(document, '1 0').provenance).toMatchObject({ containerId: '4 0', type: 'decoded' });

      for (const id of ['4 0', '5 0']) {
        const { error } = inspector.readStream(id, 'decoded');

        if (ids.includes(id)) {
          expect(error).toContain("The TIFF predictor doesn't support");
        } else {
          expect(error).toBeUndefined();
        }
      }
    }
  });

  it('decodes the whole rows of a cut-off TIFF predictor stream under 8 bits per component', async () => {
    const inspector = new PdfInspector();

    await inspector.open(predictorPdf('/Predictor 2 /Columns 3 /BitsPerComponent 4', [0x12, 0x3f, 0x45]).bytes);
    const result = inspector.readStream('4 0', 'decoded');

    expect(result.error).toBeUndefined();
    expect(Array.from(result.bytes)).toEqual([0x13, 0x6f]);
    expect(result.warning).toBe(
      'The data ends partway through a TIFF predictor row: the last row has 1 of its 2 bytes. That byte is left out of the decoded data.'
    );
  });

  it.each([
    ['cross-reference', { xref: { columns: 7, extra: 3 } }, '5 0'],
    ['object', { objStm: { columns: 10, extra: 4 } }, '4 0'],
  ])('reads the whole rows of a %s stream that ends partway through a predictor row', async (_, settings, id) => {
    const inspector = new PdfInspector();
    const document = await inspector.open(predictedStreamsPdf(settings).bytes);
    const short = settings.xref ? 'the last row has 3 of its 8 bytes' : 'the last row has 4 of its 11 bytes';
    const result = inspector.readStream(id, 'decoded');

    expect(document.warnings).toEqual([]);
    expect(document.pages).toEqual(['3 0']);
    expect(object(document, '1 0').provenance).toMatchObject({ containerId: '4 0', type: 'decoded' });
    expect(result.error).toBeUndefined();
    expect(result.warning).toContain(short);
    expect(result.bytes.length).toBe(settings.xref ? 42 : 150);
  });

  it('decodes cross-reference and object streams whose predictor rows fit exactly', async () => {
    const inspector = new PdfInspector();
    const document = await inspector.open(predictedStreamsPdf({ objStm: { columns: 10 }, xref: { columns: 7 } }).bytes);

    expect(document.warnings).toEqual([]);
    expect(document.pages).toEqual(['3 0']);
    expect(inspector.readStream('4 0', 'decoded').error).toBeUndefined();
    expect(inspector.readStream('4 0', 'decoded').warning).toBeUndefined();
    expect(inspector.readStream('5 0', 'decoded').error).toBeUndefined();
    expect(inspector.readStream('5 0', 'decoded').warning).toBeUndefined();
    expect(inspector.readStream('5 0', 'decoded').bytes.length).toBe(42);
  });

  it.each([
    ['/Predictor 12 /Columns 100', 'The PNG predictor settings give rows of 101 bytes, longer than the 48 decoded bytes.'],
    ['/Predictor 2 /Columns 100', 'The TIFF predictor settings give rows of 100 bytes, longer than the 48 decoded bytes.'],
  ])('reports a cross-reference stream whose predictor rows are longer than its data (%s)', async (xrefParms, message) => {
    const inspector = new PdfInspector();
    const document = await inspector.open(predictedStreamsPdf({ xrefParms }).bytes);

    expect(document.warnings).toContain(`Error parsing xref at ${document.startXref}: ${message}`);
    expect(inspector.readStream('5 0', 'decoded').error).toBe(message);
  });

  it('ignores predictor settings when no predictor is used', async () => {
    const inspector = new PdfInspector();

    await inspector.open(predictorPdf('/Predictor 1 /Columns 0').bytes);
    expect(Array.from(inspector.readStream('4 0', 'decoded').bytes)).toEqual([0, 10, 20, 30, 2, 5, 5, 5]);
  });

  it.each(['/Predictor 12 /Columns 3 /Colors 1 /BitsPerComponent 8', '/Predictor 12 /Columns 3 /Colors null'])(
    'decodes the predictor settings %s',
    async (entries) => {
      const inspector = new PdfInspector();

      await inspector.open(predictorPdf(entries).bytes);
      expect(Array.from(inspector.readStream('4 0', 'decoded').bytes)).toEqual([10, 20, 30, 15, 25, 35]);
    }
  );

  it('decodes a filter chain at the length limit and reports a longer one without decoding it', async () => {
    const inspector = new PdfInspector();
    const atLimit = flateChainPdf(MAX_FILTER_CHAIN);

    await inspector.open(atLimit.bytes);
    expect(inspector.readStream('4 0', 'decoded').text).toBe(atLimit.content);

    await inspector.open(flateChainPdf(MAX_FILTER_CHAIN + 1).bytes);
    const attempts = inspectionDecodeAttemptCount();
    const result = inspector.readStream('4 0', 'decoded');

    expect(result.error).toBe(
      `Decoded inspection stops at chains of ${MAX_FILTER_CHAIN} filters, and this stream lists ${MAX_FILTER_CHAIN + 1}. Raw stream bytes remain available.`
    );
    expect(inspectionDecodeAttemptCount()).toBe(attempts);
    expect(inspector.readStream('4 0', 'raw').bytes.length).toBeGreaterThan(0);
  });

  it('stops long filter chains in the parser adapter too, for streams the parser decodes itself', () => {
    const parsed = new InspectionDocumentParser(new InspectionScanner(flateChainPdf(MAX_FILTER_CHAIN + 1).bytes)).parse();
    const stream = parsed.getObject(PdfRef.of(4, 0)) as unknown as {
      getDecodedData(): Uint8Array;
    };

    expect(MAX_FILTER_CHAIN).toBe(inspectionMaxFilters);
    expect(() => {
      return stream.getDecodedData();
    }).toThrow(`This stream lists ${MAX_FILTER_CHAIN + 1} filters; decoding stops at chains of ${MAX_FILTER_CHAIN}.`);
  });

  it.each(['LZWDecode', 'RunLengthDecode', 'CCITTFaxDecode'])('never runs the engine /%s decoder', (filter) => {
    const bytes = classicPdf([
      [1, '<< /Type /Catalog /Pages 2 0 R >>'],
      [2, '<< /Type /Pages /Kids [] /Count 0 >>'],
      [4, `<< /Length 2 /Filter /${filter} /DecodeParms << /EarlyChange 5 /K -1 /Columns 0 >> >>\nstream\n\x80\x00\nendstream`],
    ]).bytes;
    const parsed = new InspectionDocumentParser(new InspectionScanner(bytes)).parse();
    const stream = parsed.getObject(PdfRef.of(4, 0)) as unknown as {
      getDecodedData(): Uint8Array;
    };
    const attempts = inspectionDecodeAttemptCount();

    expect(() => {
      return stream.getDecodedData();
    }).toThrow(`Unsupported inspection stream filter: /${filter}`);
    expect(inspectionDecodeAttemptCount()).toBe(attempts);
  });

  it('gives up on a stream that inflates to more than a read allows, and can still decode it later', async () => {
    const { bytes, content } = flateChainPdf(1);
    const parsed = new InspectionDocumentParser(new InspectionScanner(bytes)).parse();
    const stream = parsed.getObject(PdfRef.of(4, 0)) as unknown as Parameters<typeof inspectionDecodeWithin>[0];

    expect(inspectionDecodeWithin(stream, content.length - 1)).toBeNull();
    expect(Buffer.from(inspectionDecodeWithin(stream, content.length) ?? []).toString('latin1')).toBe(content);
    expect(Buffer.from(stream.getDecodedData()).toString('latin1')).toBe(content);
  });

  it('passes a long run of whitespace once when the /Length of many streams points into it', () => {
    const header = '5 0 obj << /Length 40000 >>\nstream\nx\nendstream endobj\n';
    const text = `${header.repeat(100)}${' '.repeat(100_000)}\nx`;
    let reads = 0;
    const bytes = new Proxy(new Uint8Array(Buffer.from(text)), {
      get(target, key) {
        const value: unknown = Reflect.get(target, key, target);

        reads += typeof key === 'string' && /^\d+$/.test(key) ? 1 : 0;

        return typeof value === 'function' ? value.bind(target) : value;
      },
    });

    for (let index = 0; index < 100; index++) {
      const { value } = inspectionReadIndirect(bytes, index * header.length);

      expect(Buffer.from((value as PdfStream).data).toString()).toBe('x');
    }

    expect(reads).toBeLessThan(500_000);
  });

  describe('a read of a packed object with a limit', () => {
    it.each([
      ['a long index', '7 0 '.repeat(300_000), 0],
      ['a lot of data', '7 0 ', 9_000_000],
    ])('gives up on an object stream with %s before it reads the index', (_, index, padding) => {
      const data = deflateSync(Buffer.from(`${index}42${' '.repeat(padding)}`)).toString('latin1');
      const keys = `/Type /ObjStm /N ${index.length / 4} /First ${index.length} /Filter /FlateDecode /Length ${data.length}`;
      const file = new Uint8Array(Buffer.from(`4 0 obj << ${keys} >>\nstream\n${data}\nendstream endobj`, 'latin1'));
      const stream = inspectionReadIndirect(file, 0).value as Parameters<typeof inspectionCompressedLocation>[0];

      expect(() => {
        return inspectionCompressedLocation(stream, 0, 7, 100);
      }).toThrow('The object stream is longer than this read allows');
      expect(inspectionStreamMemory(stream)).toBeLessThan(2_000_000);
      expect(Buffer.from(inspectionCompressedLocation(stream, 0, 7).bytes).toString()).toBe('42');
    });

    const readerOf = (packed: string) => {
      const text = `7 0 ${packed}`;
      const { bytes } = classicPdf([[4, `<< /Type /ObjStm /N 1 /First 4 /Length ${text.length} >>\nstream\n${text}\nendstream`]]);
      const { value } = inspectionReadIndirect(bytes, Buffer.from(bytes).indexOf('4 0 obj'));

      return (maxBytes?: number) => {
        const { bytes: read } = inspectionCompressedLocation(value as Parameters<typeof inspectionCompressedLocation>[0], 0, 7, maxBytes);

        return Buffer.from(read).toString('latin1');
      };
    };

    it.each([
      ['an array', `[ ${'1 '.repeat(50)}]`],
      ['a dictionary', `<< /A 1 /B 2 /C [ 1 2 ] /D (text) >>`],
      ['an unclosed dictionary', `<< /A 1 /B 2 /C 3 /D 4 /E 5`],
      ['a string', `(${'x'.repeat(50)})`],
      ['a hex string', `<${'41'.repeat(50)}>`],
      ['a name', `/${'x'.repeat(50)}`],
      ['a number', '1'.repeat(50)],
      ['nothing within the limit', `${' '.repeat(50)}42`],
    ])('gives up on %s that is longer', (_, packed) => {
      const read = readerOf(packed);

      expect(() => {
        return read(20);
      }).toThrow();
    });

    it.each([
      '9 0 R',
      `9${' '.repeat(40)}0 R`,
      `9 0${' '.repeat(40)}R`,
      `9 % ${'x'.repeat(30)}\n0 R (after)`,
      '1234567 65535 R /After',
      '42 7 8 9 (after)',
      '42 (after) 0 R',
      '-1.5 0 R',
      '[ 9 0 R 42 ] 0 R',
      '<< /A 9 0 R /B [ 1 ] /C (text) >> 0 R',
      '/Name 0 R',
      'null 0 R',
      '(text) 0 R',
      '<41424344> 0 R',
    ])('gives up on %s or gives all of it, wherever the limit is', (packed) => {
      const full = readerOf(packed)();

      for (let limit = 1; limit < packed.length; limit++) {
        let read = full;

        try {
          read = readerOf(packed)(limit);
        } catch {
          // Giving up is fine.
        }

        expect(read).toBe(full);
      }
    });

    it('can be followed by one without a limit', () => {
      const packed = `[ ${'1 '.repeat(50)}]`;
      const read = readerOf(packed);

      expect(() => {
        return read(20);
      }).toThrow();
      expect(read()).toBe(packed);
      expect(read(20)).toBe(packed);
    });

    it.each(['9 0 R', '42', '/Name', '(text)', '[ 1 ]', '<< /A 1 >>', 'null'])('reads %s before a long object', (packed) => {
      const followed = `${packed} (${'x'.repeat(100)})`;

      expect(readerOf(followed)(20)).toBe(packed);
      expect(readerOf(followed)()).toBe(packed);
    });
  });

  it('keeps a size-limit failure with its message until the document is opened again', async () => {
    const inspector = new PdfInspector();
    const bytes = oversizedDecodedPdf().bytes;

    await inspector.open(bytes);
    const before = inspectionDecodeAttemptCount();
    const first = inspector.readStream('4 0', 'decoded');
    const sizes = inspector.readStream('4 0', 'decoded', 'size');
    const again = inspector.readStream('4 0', 'decoded');

    expect(first.error).toBe('Decoded stream exceeds the 32 MiB inspection limit');
    expect(sizes.error).toBe(first.error);
    expect(again.error).toBe(first.error);
    expect(inspectionDecodeAttemptCount()).toBe(before + 1);

    await inspector.open(bytes);
    const reopened = inspectionDecodeAttemptCount();

    expect(inspector.readStream('4 0', 'decoded').error).toBe(first.error);
    expect(inspectionDecodeAttemptCount()).toBe(reopened + 1);
  });

  it('keeps a failure at the document decoded-data total without decoding the stream again', async () => {
    const inspector = new PdfInspector();

    await inspector.open(largeDecodedStreamsPdf(5, 30).bytes);
    for (const id of ['10 0', '11 0', '12 0', '13 0']) {
      expect(inspector.readStream(id, 'decoded', 'size').error).toBeUndefined();
    }

    const before = inspectionDecodeAttemptCount();

    expect(inspector.readStream('14 0', 'decoded', 'size').error).toBe('Document reached the 128 MiB total decoded-data limit');
    expect(inspector.readStream('14 0', 'decoded', 'size').error).toBe('Document reached the 128 MiB total decoded-data limit');
    expect(inspectionDecodeAttemptCount()).toBe(before + 1);
  });

  it('bounds Flate output before allocating a complete oversized stream', async () => {
    const inspector = new PdfInspector();

    await inspector.open(oversizedDecodedPdf().bytes);
    const result = inspector.readStream('4 0', 'decoded');

    expect(result.error).toContain('32 MiB');
    expect(result.bytes.length).toBe(0);
    expect(inspector.readStream('4 0', 'raw').bytes.length).toBeGreaterThan(0);
  });

  it('reports encrypted PDFs as locked, without returning unreadable semantic objects', async () => {
    const document = await new PdfInspector().open(encryptedPdf().bytes);

    expect(document.locked).toBe(true);
    expect(document.objects).toHaveLength(0);
    expect(document.warnings.join(' ')).toContain('Encrypted');
  });

  it('retains recovered objects and labels invalid xref recovery', async () => {
    const fixture = minimalPdf();
    const bytes = fixture.bytes.slice(0, fixture.xref);
    const document = await new PdfInspector().open(bytes);

    expect(document.recovered).toBe(true);
    expect(document.warnings.join(' ')).toContain('Recovered');
    expect(document.objects).toHaveLength(5);
  });

  it.each([0, 999999])('does not invent null objects for invalid xref offset %s', async (offset) => {
    const fixture = minimalPdf();
    const target = Buffer.from(`${String(fixture.offsets.get(5)).padStart(10, '0')} 00000 n`);
    const entry = Buffer.from(fixture.bytes).indexOf(target, fixture.xref);

    expect(entry).toBeGreaterThan(fixture.xref);
    fixture.bytes.set(Buffer.from(String(offset).padStart(10, '0')), entry);
    const document = await new PdfInspector().open(fixture.bytes);

    expect(
      document.objects.some((item) => {
        return item.id === '5 0';
      })
    ).toBe(false);
    expect(document.warnings.join(' ')).toContain('invalid cross-reference offset');
    expect(object(document, '2 0').warnings.join(' ')).toContain('5 0 R');
  });

  it('preserves explicitly defined null objects with valid source locations', async () => {
    const fixture = classicPdf([
      [1, '<< /Type /Catalog /Pages 2 0 R /Extra 3 0 R >>'],
      [2, '<< /Type /Pages /Kids [] /Count 0 >>'],
      [3, 'null'],
    ]);
    const document = await new PdfInspector().open(fixture.bytes);

    expect(object(document, '3 0').value.type).toBe('null');
    expect(object(document, '3 0').provenance).toEqual({
      range: fixture.ranges.get(3),
      type: 'file',
    });
  });

  it('reports dangling references without recursively following cycles', async () => {
    const fixture = classicPdf([
      [1, '<< /Type /Catalog /Pages 2 0 R /Missing 99 0 R >>'],
      [2, '<< /Type /Pages /Kids [] /Count 0 /Cycle 1 0 R >>'],
    ]);
    const document = await new PdfInspector().open(fixture.bytes);

    expect(object(document, '1 0').warnings.join(' ')).toContain('99 0 R');
    expect(object(document, '1 0').referencedBy).toContain('2 0');
  });

  it('indexes a page whose /Contents array is too long to pass as call arguments', async () => {
    // 200,000 references overflow the call stack when spread into arguments, in Node and in a browser worker.
    const references = Array.from({ length: 200_000 }, (_, index) => {
      return `${1000 + index} 0 R`;
    }).join(' ');
    const fixture = classicPdf([
      [1, '<< /Type /Catalog /Pages 2 0 R >>'],
      [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
      [3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents [${references} 4 0 R] >>`],
      [4, '<< /Length 0 >>\nstream\n\nendstream'],
    ]);
    const document = await new PdfInspector().open(fixture.bytes);

    expect(document.pages).toEqual(['3 0']);
    expect(document.objects).toHaveLength(4);
    const contents = object(document, '3 0').value;
    const entry =
      contents.type === 'dictionary'
        ? contents.entries.find((item) => {
            return item.key === 'Contents' || item.key === '/Contents';
          })
        : undefined;

    expect(entry?.value.type === 'array' && entry.value.items.length).toBe(200_001);
    expect(object(document, '3 0').references).toContain('4 0');
  }, 30_000);

  it('opens a damaged file whose recovery reports more warnings than fit in call arguments', async () => {
    // Without a cross-reference table the parser recovers objects by scanning, and warns once per unreadable token.
    const tokens = Array.from({ length: 200_000 }, () => {
      return 'x';
    }).join(' ');
    const text = [
      '%PDF-1.7',
      '1 0 obj',
      `[${tokens}]`,
      'endobj',
      '2 0 obj',
      '<< /Type /Catalog /Pages 3 0 R >>',
      'endobj',
      '3 0 obj',
      '<< /Type /Pages /Kids [4 0 R] /Count 1 >>',
      'endobj',
      '4 0 obj',
      '<< /Type /Page /Parent 3 0 R /MediaBox [0 0 612 792] >>',
      'endobj',
      '%%EOF',
    ].join('\n');
    const document = await new PdfInspector().open(new TextEncoder().encode(text));

    expect(document.recovered).toBe(true);
    expect(document.pages).toEqual(['4 0']);
  }, 30_000);

  it('keeps part of an array past the item limit, still indexes its references and says what was left out', async () => {
    const missing = Array.from({ length: MAX_ARRAY_ITEMS + 10 }, (_, index) => {
      return `${1000 + index} 0 R`;
    }).join(' ');
    const fixture = classicPdf([
      [1, '<< /Type /Catalog /Pages 2 0 R >>'],
      [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
      [3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents [${missing} 4 0 R] /Rotate 90 >>`],
      [4, '<< /Length 0 >>\nstream\n\nendstream'],
    ]);
    const document = await new PdfInspector().open(fixture.bytes);
    const page = object(document, '3 0');
    const entries = page.value.type === 'dictionary' ? page.value.entries : [];
    const contents = entries.find((entry) => {
      return entry.key === 'Contents';
    })?.value;

    expect(contents?.type === 'array' && contents.items.length).toBe(MAX_ARRAY_ITEMS);
    expect(contents?.type === 'array' && contents.omitted).toBe(11);
    // The text of a long array stops after the display limit.
    expect(contents?.text.endsWith(' … (display text limit) ]')).toBe(true);
    expect(contents?.text.length).toBeLessThan(MAX_DISPLAY_BYTES + 100);
    expect(
      entries.map((entry) => {
        return entry.key;
      })
    ).toContain('Rotate');
    // The real stream sits past the cut, so only the reference walk finds it.
    expect(page.references).toContain('4 0');
    expect(object(document, '4 0').referencedBy).toEqual(['3 0']);
    expect(
      page.warnings.filter((warning) => {
        return warning.startsWith('Dangling');
      })
    ).toHaveLength(MAX_DANGLING_WARNINGS + 1);
    const issue = documentIssues(document).find((item) => {
      return item.evidence.startsWith('Properties leave out 11 array items');
    });

    expect(issue).toMatchObject({ objectId: '3 0', severity: 'limitation' });

    const sender = new DocumentTransfer(document);
    const receiver = new DocumentReceiver();
    let done = false;

    while (!done) {
      const batch = sender.next();

      receiver.accept(structuredClone(batch.items));
      done = batch.done;
    }

    expect(object(receiver.finish(), '3 0').value).toEqual(page.value);
  }, 30_000);

  it('stops adding array items past the object limit, including in nested arrays, and keeps every dictionary key', async () => {
    const row = `[${Array.from({ length: 999 }, () => {
      return '0';
    }).join(' ')}]`;
    const rows = Array.from({ length: Math.ceil(MAX_OBJECT_VALUES / 1000) + 2 }, () => {
      return row;
    }).join(' ');
    const fixture = classicPdf([
      [1, '<< /Type /Catalog /Pages 2 0 R >>'],
      [2, '<< /Type /Pages /Kids [] /Count 0 >>'],
      [3, `<< /Rows [${rows}] /MediaBox [0 0 612 792] /Last 5 0 R >>`],
      [5, '<< >>'],
    ]);
    const document = await new PdfInspector().open(fixture.bytes);
    const record = object(document, '3 0');
    let values = 0;
    const count = (value: (typeof record)['value']): void => {
      values++;
      if (value.type === 'array') {
        value.items.forEach(count);
      } else if (value.type === 'dictionary' || value.type === 'stream') {
        value.entries.forEach((entry) => {
          return count(entry.value);
        });
      }
    };

    count(record.value);
    // The row being built when the budget runs out is finished, then the later rows are left out.
    expect(values).toBeGreaterThan(MAX_OBJECT_VALUES);
    expect(values).toBeLessThan(MAX_OBJECT_VALUES + 1000);
    const entries = record.value.type === 'dictionary' ? record.value.entries : [];

    // Keys after the budget are kept, and so are small arrays of plain values.
    expect(entries[1]).toMatchObject({ key: 'MediaBox', value: { items: [{ value: 0 }, { value: 0 }, { value: 612 }, { value: 792 }] } });
    expect(
      record.value.type === 'dictionary' &&
        record.value.entries.map((entry) => {
          return entry.key;
        })
    ).toEqual(['Rows', 'MediaBox', 'Last']);
    expect(record.value.text.endsWith('\n… (display text limit)\n>>')).toBe(true);
    expect(record.references).toContain('5 0');
    expect(record.warnings.join(' ')).toContain('past the inspection limit');
  }, 30_000);

  it('bounds the display text of a deeply nested object', async () => {
    const numbers = Array.from({ length: 100_000 }, () => {
      return '1';
    }).join(' ');
    const fixture = classicPdf([
      [1, '<< /Type /Catalog /Pages 2 0 R >>'],
      [2, '<< /Type /Pages /Kids [] /Count 0 >>'],
      [3, `${'['.repeat(50)}${numbers}${']'.repeat(50)}`],
    ]);
    const document = await new PdfInspector().open(fixture.bytes);
    let characters = 0;
    const count = (value: PdfValue): void => {
      characters += value.text.length;
      if (value.type === 'array') {
        value.items.forEach(count);
      }
    };

    count(object(document, '3 0').value);
    // Without a per-object budget each of the 50 levels would repeat the 200,000 characters of the innermost array.
    expect(characters).toBeLessThan(2_000_000);
  }, 30_000);

  it('records exact object ends while loading, for objects that parse without recovery', () => {
    const fixture = classicPdf([
      [1, '<< /Type /Catalog /Pages 2 0 R >>'],
      [2, '<< /Type /Pages /Kids [] /Count 0 >>'],
      [3, '[1 2 3]'],
      [4, '<< /Length 3 >>\nstream\nabc\nendstream'],
      [5, '[1 foo 2]'],
    ]);
    const parsed = new InspectionDocumentParser(new InspectionScanner(fixture.bytes), { lenient: true }).parse();

    inspectionClearObjectLocations();
    for (const id of [1, 2, 3, 4, 5]) {
      parsed.getObject(PdfRef.of(id, 0));
    }

    for (const id of [1, 2, 3, 4]) {
      expect(inspectionObjectLocation(id, 0)).toMatchObject({ end: fixture.ranges.get(id).end, genNum: 0, objNum: id });
    }

    const { offsets } = fixture;

    expect(inspectionObjectLocation(4, 0)?.rawData).toEqual(fixture.bytes.subarray(offsets.get(4) + 31, offsets.get(4) + 34));
    // The recovery parse turned `foo` into null, so its end is left to the strict parse.
    expect(inspectionObjectLocation(5, 0)).toBeUndefined();
    inspectionClearObjectLocations();
  });

  it('gives no original range to an object whose recovery parse reads into the next object', async () => {
    const fixture = classicPdf([
      [1, '<< /Type /Catalog /Pages 2 0 R >>'],
      [2, '<< /Type /Pages /Kids [] /Count 0 >>'],
      [3, '<< /A'],
      [4, '<< /Length 3 >>\nstream\nabc\nendstream'],
    ]);
    const document = await new PdfInspector().open(fixture.bytes);
    const broken = object(document, '3 0');

    expect(broken.provenance.type).toBe('unknown');
    expect(broken.warnings.length).toBeGreaterThan(0);
    expect(broken.stream?.range).toBeUndefined();
    expect(object(document, '4 0').provenance).toEqual({ range: fixture.ranges.get(4), type: 'file' });
  });
});

const nextGeneration = (index: number) => {
  return index + 1;
};

/** Reads of object stream 5 and of the first object in it. */
const packedReads = async (options: { brokenContainer?: boolean; generation?: typeof nextGeneration; streams: number }) => {
  const { bytes, offsets } = packedLengthPdf(options);

  return countReads(bytes, offsets.get(5));
};

describe('streams that share one /Length object', () => {
  const broken = 'Failed to parse object 4 0: Unexpected delimiter: >>';

  it.each([
    ['one reference', {}],
    ['a different generation in each reference', { generation: nextGeneration }],
    ['streams parsed again for their range', { generation: nextGeneration, mismatched: true }],
    ['an object nested too deep to parse', { generation: nextGeneration, value: '['.repeat(50_000) }],
    ['an object that parses but is not a number', { generation: nextGeneration, value: '[1 2 3]' }],
  ])('reads the object as often for 200 streams as for 2: %s', async (_, options) => {
    const reads = async (streams: number) => {
      const { bytes, offsets } = sharedLengthPdf({ streams, ...options });

      return countReads(bytes, offsets.get(4));
    };

    const few = await reads(2);
    const many = await reads(200);

    expect(few.file).toBeGreaterThan(0);
    expect(many.file).toBe(few.file);
    expect(object(many.document, '209 0').stream?.length).toBe(3);
  });

  it('lists the broken object in Issues and keeps the streams that name it', async () => {
    const { bytes, ranges } = sharedLengthPdf({ generation: nextGeneration, streams: 3 });
    const inspector = new PdfInspector();
    const document = await inspector.open(bytes);

    expect(
      documentIssues(document).map((issue) => {
        return issue.evidence;
      })
    ).toContain(broken);
    for (const id of [10, 11, 12]) {
      expect(object(document, `${id} 0`).provenance).toEqual({ range: ranges.get(id), type: 'file' });
      expect(inspector.readStream(`${id} 0`, 'raw').text).toBe('abc');
    }
  });

  it('does not list the parse error again for each generation when streams are parsed again for their range', async () => {
    const { bytes } = sharedLengthPdf({ generation: nextGeneration, mismatched: true, streams: 20 });
    const { warnings } = await new PdfInspector().open(bytes);

    expect(
      warnings.filter((warning) => {
        return warning.startsWith('Failed to parse object 4 ');
      })
    ).toEqual([broken, 'Failed to parse object 4 1: Unexpected delimiter: >>']);
  });

  it('uses a shared number for every stream, whatever generation names it', async () => {
    // The data holds "endstream", so only the right /Length gives the whole stream.
    const data = 'a endstream b';
    const fixture = classicPdf([
      [1, '<< /Type /Catalog /Pages 2 0 R >>'],
      [2, '<< /Type /Pages /Kids [] /Count 0 >>'],
      [3, `<< /Length 6 1 R >>\nstream\n${data}\nendstream`],
      [4, `<< /Length 6 2 R >>\nstream\n${data}\nendstream`],
      [5, `<< /Length 6 0 R >>\nstream\n${data}\nendstream`],
      [6, String(data.length)],
    ]);
    const inspector = new PdfInspector();

    await inspector.open(fixture.bytes);

    expect(
      ['3 0', '4 0', '5 0'].map((id) => {
        return inspector.readStream(id, 'raw').text;
      })
    ).toEqual([data, data, data]);
  });

  it('gives each stream its own /Length when they are packed in two object streams or next to each other in the file', async () => {
    const { bytes, data } = separateLengthsPdf();
    const inspector = new PdfInspector();

    await inspector.open(bytes);

    expect(
      new Map(
        [...data.keys()].map((id) => {
          return [id, inspector.readStream(id, 'raw').text];
        })
      )
    ).toEqual(data);
  });

  it('reads a broken object packed in an object stream as often for 200 streams as for 2', async () => {
    const few = await packedReads({ generation: nextGeneration, streams: 2 });
    const many = await packedReads({ generation: nextGeneration, streams: 200 });

    expect(few.packed).toBeGreaterThan(0);
    expect(many.packed).toBe(few.packed);
    expect(many.document.warnings).toContain(broken);
    expect(object(many.document, '209 0').stream?.length).toBe(3);
  });

  it('decodes an object stream again for the next stream after a failure that may not last', () => {
    const { bytes } = packedLengthPdf({ streams: 2 });
    const parsed = new InspectionDocumentParser(new InspectionScanner(bytes), { lenient: true }).parse();
    const container = parsed.getObject(PdfRef.of(5, 0));
    const decode = vi.spyOn(Object.getPrototypeOf(container), 'getDecodedData').mockImplementation(() => {
      throw new RangeError('Array buffer allocation failed');
    });

    try {
      parsed.getObject(PdfRef.of(10, 0));
      expect(decode).toHaveBeenCalledTimes(1);
      parsed.getObject(PdfRef.of(11, 0));
      expect(decode).toHaveBeenCalledTimes(2);
    } finally {
      decode.mockRestore();
    }
  });

  it('reads an object stream that does not parse as often for 200 streams as for 5', async () => {
    const few = await packedReads({ brokenContainer: true, streams: 5 });
    const many = await packedReads({ brokenContainer: true, streams: 200 });

    expect(few.file).toBeGreaterThan(0);
    expect(many.file).toBe(few.file);
    expect(object(many.document, '209 0').stream?.length).toBe(3);
  });
});

const pdfiumWarnings = (document: Awaited<ReturnType<PdfInspector['open']>>) => {
  return document.warnings.filter((warning) => {
    return warning.includes('PDFium stops reading the page tree');
  });
};

/** Reads of object stream 5 and of the node packed in it. */
const packedKidReads = async (entries: number) => {
  const { bytes, offsets } = kidGenerationsPdf({ entries, packed: true });

  return countReads(bytes, offsets.get(5));
};

/** Reads of object 4, the `/Kids` array that every node shares. */
const sharedKidsReads = async (nodes: number) => {
  const { bytes, offsets } = sharedKidsGenerationsPdf(nodes);

  return countReads(bytes, offsets.get(4));
};

describe('page tree', () => {
  it('keeps its limits equal to the parser adapter', () => {
    expect(PDFIUM_MAX_PAGE_DEPTH).toBe(inspectionPdfiumMaxPageLevel);
    expect(PDFIUM_PAGE_LIMIT).toBe(inspectionPdfiumPageLimit);
    expect(MAX_PAGE_TREE_ENTRIES).toBe(inspectionMaxPageTreeEntries);
    expect(MAX_REPEATED_PAGE_TREE_ENTRIES).toBe(inspectionMaxRepeatedPageTreeEntries);
    expect(MAX_DIRECT_PAGES).toBe(inspectionMaxDirectPages);
  });

  it('lists a page under a /Kids chain 20,000 levels deep and says PDFium does not load it', async () => {
    // Far deeper than the call stack allows a recursive walk to go, in Node or a browser worker.
    const document = await new PdfInspector().open(deepKidsPdf(20_000).bytes);

    expect(document.pages).toEqual(['20002 0']);
    expect(
      document.warnings.some((warning) => {
        return warning.startsWith('Page tree:');
      })
    ).toBe(false);
    expect(pdfiumWarnings(document)).toEqual([
      "Object 20002 0: PDFium stops reading the page tree at a /Pages node 1,024 levels below the root, so it doesn't load page 1.",
    ]);
    expect(
      documentIssues(document).map((issue) => {
        return issue.title;
      })
    ).toContain('Pages PDFium does not load');
  }, 30_000);

  it('warns once a /Pages node with /Kids is as deep as PDFium reads', async () => {
    const shallowEnough = await new PdfInspector().open(deepKidsPdf(PDFIUM_MAX_PAGE_DEPTH).bytes);
    const tooDeep = await new PdfInspector().open(deepKidsPdf(PDFIUM_MAX_PAGE_DEPTH + 1).bytes);

    expect(shallowEnough.pages).toHaveLength(1);
    expect(pdfiumWarnings(shallowEnough)).toEqual([]);
    expect(tooDeep.pages).toHaveLength(1);
    expect(pdfiumWarnings(tooDeep)).toHaveLength(1);
  });

  it('keeps page order across levels and counts every page from where PDFium stops, including later shallow ones', async () => {
    // The pages under nodes 0, 1022 and 1023 come before node 1024, where PDFium stops; the page under node 1024, the page
    // at the bottom and the two pages the root lists after the chain come after it.
    const document = await new PdfInspector().open(deepKidsPdf(2000, [0, 1022, 1023, 1024], 2).bytes);

    expect(document.pages).toEqual(['2002 0', '2003 0', '2004 0', '2005 0', '2006 0', '2007 0', '2008 0']);
    expect(pdfiumWarnings(document)).toEqual([
      "Object 2005 0: PDFium stops reading the page tree at a /Pages node 1,024 levels below the root, so it doesn't load page 4 or the 3 pages after it.",
    ]);
  });

  it('does not warn when no page comes after the node where PDFium stops', async () => {
    const fixture = classicPdf([
      [1, '<< /Type /Catalog /Pages 2 0 R >>'],
      [2, '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 1 >>'],
      [3, '<< /Type /Page /Parent 2 0 R >>'],
      ...Array.from({ length: PDFIUM_MAX_PAGE_DEPTH }, (_, index): [number, string] => {
        return [4 + index, `<< /Type /Pages /Kids [${index + 1 < PDFIUM_MAX_PAGE_DEPTH ? `${5 + index} 0 R` : ''}] /Count 0 >>`];
      }),
    ]);
    const document = await new PdfInspector().open(fixture.bytes);

    expect(document.pages).toEqual(['3 0']);
    // PDFium has the one page /Count gives before it gets to the last node.
    expect(inspectionPageWalk()).toMatchObject({ depthPastCount: true, pdfiumPages: 1 });
    expect(pdfiumWarnings(document)).toEqual([]);
  });

  it('stops at the /Kids entry limit, and says the list may be incomplete', async () => {
    const document = await new PdfInspector().open(
      repeatedPagesPdf({ count: 1, kids: `[${'null '.repeat(MAX_PAGE_TREE_ENTRIES - 1)}3 0 R 4 0 R]` }).bytes
    );

    expect(document.pages).toEqual(['3 0']);
    const limit = 'Page tree: the walk stopped at the inspection limit of 1,000,000 /Kids entries, so the page list may be incomplete.';

    expect(document.warnings).toContain(limit);
    expect(
      documentIssues(document).find((issue) => {
        return issue.evidence === limit;
      })?.title
    ).toBe('Inspection limited');
  }, 30_000);

  it('limits the entries read again when /Pages nodes share one /Kids array that lists them all', async () => {
    // Each of 1,100 nodes lists every node, so a full walk never ends.
    const nodes = 1100;
    const kids = Array.from({ length: nodes }, (_, index) => {
      return `${10 + index} 0 R`;
    }).join(' ');
    const fixture = classicPdf([
      [1, '<< /Type /Catalog /Pages 10 0 R >>'],
      [2, '<< /Type /Page /Parent 10 0 R >>'],
      [3, `[2 0 R ${kids} 4 0 R]`],
      [4, '<< /Type /Page /Parent 10 0 R >>'],
      ...Array.from({ length: nodes }, (_, index): [number, string] => {
        return [10 + index, '<< /Type /Pages /Kids 3 0 R >>'];
      }),
    ]);
    const document = await new PdfInspector().open(fixture.bytes);

    expect(inspectionPageWalk()).toMatchObject({ repeatsStopped: true, stopped: false });
    expect(document.pages.length).toBeLessThan(MAX_REPEATED_PAGE_TREE_ENTRIES);
    expect(document.pages[0]).toBe('2 0');
    expect(document.pages.at(-1)).toBe('4 0');
    expect(
      document.warnings.filter((warning) => {
        return warning.startsWith('Circular reference in page tree:');
      }).length
    ).toBeLessThanOrEqual(nodes);
  }, 30_000);

  it('counts the entries of a /Kids array shared by many nodes as read again after the first', async () => {
    const nodes = 999;
    const pages = 1000;
    const document = await new PdfInspector().open(
      classicPdf([
        [1, '<< /Type /Catalog /Pages 2 0 R >>'],
        [
          2,
          `<< /Type /Pages /Kids [${Array.from({ length: nodes }, (_, index) => {
            return `${10 + index} 0 R`;
          }).join(' ')} 4 0 R] >>`,
        ],
        [3, `[${'5 0 R '.repeat(pages)}]`],
        [4, '<< /Type /Page /Parent 2 0 R >>'],
        [5, '<< /Type /Page /Parent 2 0 R >>'],
        ...Array.from({ length: nodes }, (_, index): [number, string] => {
          return [10 + index, '<< /Type /Pages /Kids 3 0 R >>'];
        }),
      ]).bytes
    );

    expect(document.pages).toHaveLength(pages + MAX_REPEATED_PAGE_TREE_ENTRIES + 1);
    expect(document.pages.at(-1)).toBe('4 0');
  });

  it('counts the entries of a node as read again for each object number that shares its offset', async () => {
    const pages = 1000;
    const shared = Array.from({ length: 1200 }, (_, index) => {
      return 20 + index;
    });
    const document = await new PdfInspector().open(
      classicPdf(
        [
          [1, '<< /Type /Catalog /Pages 2 0 R >>'],
          [
            2,
            `<< /Type /Pages /Kids [10 0 R ${shared
              .map((id) => {
                return `${id} 0 R`;
              })
              .join(' ')} 4 0 R] >>`,
          ],
          [3, '<< /Type /Page /Parent 2 0 R >>'],
          [4, '<< /Type /Page /Parent 2 0 R >>'],
          [10, `<< /Type /Pages /Kids [${'3 0 R '.repeat(pages)}] >>`],
        ],
        {
          sameOffset: new Map(
            shared.map((id) => {
              return [id, 10];
            })
          ),
        }
      ).bytes
    );

    expect(document.pages).toHaveLength(pages + MAX_REPEATED_PAGE_TREE_ENTRIES + 1);
    expect(document.pages.at(-1)).toBe('4 0');
  });

  it('lists the pages of a node first reached while the repeats are being read', async () => {
    // Node 6 reads the shared array first. Its first kid, node 7, reads the array again and there meets node 8 for the first time.
    const repeats = '7 0 R '.repeat(MAX_REPEATED_PAGE_TREE_ENTRIES);
    const document = await new PdfInspector().open(
      repeatedPagesPdf({
        count: 3,
        kids: '[6 0 R]',
        nodes: [
          [6, '<< /Type /Pages /Kids 9 0 R >>'],
          [7, '<< /Type /Pages /Kids 9 0 R >>'],
          [8, '<< /Type /Pages /Kids [3 0 R 4 0 R 5 0 R] >>'],
          [9, `[7 0 R 8 0 R ${repeats}]`],
        ],
      }).bytes
    );

    expect(inspectionPageWalk().repeatsStopped).toBe(true);
    expect(new Set(document.pages)).toEqual(new Set(['3 0', '4 0', '5 0']));
  });

  it('does not read a direct /Pages node inside itself, and lists the pages after it', async () => {
    const fixture = classicPdf([
      [1, '<< /Type /Catalog /Pages 2 0 R >>'],
      [2, '<< /Type /Pages /Kids 3 0 R /Count 2 >>'],
      [3, '[<< /Type /Pages /Kids 3 0 R >> 4 0 R]'],
      [4, '<< /Type /Page /Parent 2 0 R >>'],
    ]);
    const document = await new PdfInspector().open(fixture.bytes);

    // The root and the direct node each list page 4.
    expect(document.pages).toEqual(['4 0', '4 0']);
    expect(document.warnings).toContain('Circular reference in page tree: a direct /Pages dictionary');
    expect(inspectionPageWalk().stopped).toBe(false);
  });

  it('lists a page each time the tree leads to it, and reports a node inside itself once', async () => {
    const fixture = classicPdf([
      [1, '<< /Type /Catalog /Pages 2 0 R >>'],
      [2, '<< /Type /Pages /Kids [3 0 R 4 0 R 2 0 R 5 0 R 3 0 R 2 0 R] /Count 6 >>'],
      [3, '<< /Type /Page /Parent 2 0 R >>'],
      [4, '<< /Type /Pages /Kids [<< /Type /Pages /Kids [3 0 R 6 0 R] >> << /Type /Page >>] /Parent 2 0 R >>'],
      [5, '<< /Type /Page /Parent 2 0 R >>'],
      [6, '<< /Type /Page /Parent 4 0 R >>'],
    ]);
    const document = await new PdfInspector().open(fixture.bytes);

    expect(document.pages).toEqual(['3 0', '3 0', '6 0', '4 0 /Kids[1]', '5 0', '3 0']);
    expect(
      document.warnings.filter((warning) => {
        return warning.startsWith('Circular reference in page tree:');
      })
    ).toEqual(['Circular reference in page tree: 2 0']);
    expect(document.warnings).toContain('Object 3 0: the page tree lists this page 3 times, as pages 1, 2 and 6.');
    expect(pdfiumWarnings(document)).toEqual([]);
  });

  it.each([
    ['a node that lists itself', {}],
    ['a page', { kid: '<< /Type /Page /Parent 2 0 R >>' }],
    ['an array', { kid: '[1 2 3]' }],
    ['an object that does not parse', { kid: '[1 2 3 >>' }],
  ])('reads an object listed with 200 generations as often as with 2: %s', async (_, options) => {
    const reads = async (entries: number) => {
      const { bytes, offsets } = kidGenerationsPdf({ entries, ...options });

      return countReads(bytes, offsets.get(4));
    };

    const few = await reads(2);
    const many = await reads(200);

    expect(few.file).toBeGreaterThan(0);
    expect(many.file).toBe(few.file);
    expect(many.document.pages.at(-1)).toBe('3 0');
  });

  it('reads a node packed in an object stream as often for 200 generations as for 2', async () => {
    const few = await packedKidReads(2);
    const many = await packedKidReads(200);

    expect(few.packed).toBeGreaterThan(0);
    expect({ file: many.file, packed: many.packed }).toEqual({ file: few.file, packed: few.packed });
    expect(many.document.pages).toEqual(['3 0']);
  });

  it('warns about a page packed in an object stream and named with the wrong generation', async () => {
    const { bytes } = kidGenerationsPdf({ entries: 1, kid: '<< /Type /Page /Parent 2 0 R >>', packed: true });
    const document = await new PdfInspector().open(bytes);

    expect(document.pages).toEqual(['4 0', '3 0']);
    expect(document.warnings).toContain('Generation mismatch for object 4: expected 1, got 0');
  });

  it('reads a /Kids array that nodes share as often for 200 generations as for 2', async () => {
    const few = await sharedKidsReads(2);
    const many = await sharedKidsReads(200);

    expect(few.file).toBeGreaterThan(0);
    expect(many.file).toBe(few.file);
    // Each of the 200 nodes lists the page 200 times.
    expect(many.document.pages).toHaveLength(200 * 200);
  });

  it('lists the page after a node that lists itself with 2,000 generations, and warns about the node once', async () => {
    // Walking each generation as a node of its own reaches the /Kids entry limit before the page.
    const document = await new PdfInspector().open(kidGenerationsPdf({ entries: 2000 }).bytes);

    expect(document.pages).toEqual(['3 0']);
    expect(inspectionPageWalk().stopped).toBe(false);
    expect(document.warnings).toEqual(['Generation mismatch for object 4: expected 1, got 0', 'Circular reference in page tree: 4 1']);
  });

  it.each([
    ['before', '3 1 R 3 0 R'],
    ['after', '3 0 R 3 1 R'],
  ])('warns about a page reference with the wrong generation %s the right one', async (_, kids) => {
    const fixture = classicPdf([
      [1, '<< /Type /Catalog /Pages 2 0 R >>'],
      [2, `<< /Type /Pages /Kids [${kids}] /Count 2 >>`],
      [3, '<< /Type /Page /Parent 2 0 R >>'],
    ]);
    const document = await new PdfInspector().open(fixture.bytes);

    expect(document.pages).toEqual(['3 0', '3 0']);
    expect(document.warnings).toEqual([
      'Object 3 0: the page tree lists this page 2 times, as pages 1 and 2.',
      'Generation mismatch for object 3: expected 1, got 0',
    ]);
  });

  it('lists a page named with the wrong generation as the object it leads to', async () => {
    const document = await new PdfInspector().open(pageGenerationPdf({ reference: 1 }).bytes);
    const objects = new Map(
      document.objects.map((item) => {
        return [item.id, item];
      })
    );

    expect(document.pages).toEqual(['3 0', '4 0']);
    expect(objects.get('3 0')?.kind).toBe('Page');
    expect(pageRotationSummary(document.pages, objects)).toBe('0°');
    expect(document.warnings).toEqual(['Generation mismatch for object 3: expected 1, got 0']);
  });

  it.each(
    [
      { entry: 0, header: 1 },
      { entry: 1, header: 0 },
    ].flatMap((generations) => {
      return [generations.entry, generations.header].flatMap((key) => {
        return [0, 1, 2].map((reference) => {
          return { ...generations, key, reference };
        });
      });
    })
  )(
    'lists an encrypted page with header generation $header, entry generation $entry and key generation $key, named as 3 $reference R',
    async ({ entry, header, key, reference }) => {
      // The wrong key fails to decrypt the string. PDFium lists both pages in every one of these files.
      const body = encryptBody(3, key, '<< /Type /Page /Parent 2 0 R /Note (page) >>');
      const document = await new PdfInspector().open(pageGenerationPdf({ body, entry, header, reference, trailer: ENCRYPT_TRAILER }).bytes);

      expect(document.pages).toEqual([`3 ${entry}`, '4 0']);
      expect(document.warnings).toContain(`Generation mismatch for object 3: expected ${entry}, got ${header}`);
      // An object encrypted with its header's generation isn't indexed, so its page is listed but can't be opened.
      expect(
        document.objects.some(({ id }) => {
          return id === `3 ${entry}`;
        })
      ).toBe(key === entry);
    }
  );

  it.each([
    ['a page', '3 1 R 3 0 R', ['3 0', '3 0']],
    ['a /Pages node', '4 1 R 4 0 R', ['3 0', '3 0']],
  ])('decrypts %s with its own generation when a reference with another comes first', async (_, kids, pages) => {
    // The generation is part of an object's key, so the wrong one fails to decrypt the string.
    const fixture = classicPdf(
      [
        [1, '<< /Type /Catalog /Pages 2 0 R >>'],
        [2, `<< /Type /Pages /Kids [${kids}] /Count 2 >>`],
        [3, encryptBody(3, 0, '<< /Type /Page /Parent 2 0 R /Note (page) >>')],
        [4, encryptBody(4, 0, '<< /Type /Pages /Parent 2 0 R /Kids [3 0 R] /Count 1 /Note (node) >>')],
      ],
      { trailer: ENCRYPT_TRAILER }
    );

    expect((await new PdfInspector().open(fixture.bytes)).pages).toEqual(pages);
  });

  it('keeps each page reference in the list when they differ only in generation, as PDFium does', async () => {
    const document = await new PdfInspector().open(kidGenerationsPdf({ entries: 2, kid: '<< /Type /Page /Parent 2 0 R >>' }).bytes);

    expect(document.pages).toEqual(['4 0', '4 0', '3 0']);
  });

  // PDFium gives these lists for the same files.
  it.each([
    ['a page listed twice', '[4 0 R 3 0 R 3 0 R 5 0 R]', [], ['4 0', '3 0', '3 0', '5 0']],
    [
      'a node listed twice',
      '[6 0 R 5 0 R 6 0 R 4 0 R]',
      [[6, '<< /Type /Pages /Parent 2 0 R /Kids [3 0 R 4 0 R] /Count 2 >>']],
      ['3 0', '4 0', '5 0', '3 0', '4 0', '4 0'],
    ],
    [
      'a node listed again with another generation',
      '[6 0 R 5 0 R 6 1 R]',
      [[6, '<< /Type /Pages /Parent 2 0 R /Kids [3 0 R 4 0 R] /Count 2 >>']],
      ['3 0', '4 0', '5 0', '3 0', '4 0'],
    ],
    [
      'nodes that share one /Kids array',
      '[6 0 R 7 0 R 5 0 R]',
      [
        [6, '<< /Type /Pages /Parent 2 0 R /Kids 8 0 R /Count 2 >>'],
        [7, '<< /Type /Pages /Parent 2 0 R /Kids 8 0 R /Count 2 >>'],
        [8, '[3 0 R << /Type /Pages /Count 1 /Kids [4 0 R] >>]'],
      ],
      ['3 0', '4 0', '3 0', '4 0', '5 0'],
    ],
    [
      'a node that lists itself, listed twice',
      '[6 0 R 6 0 R 5 0 R]',
      [[6, '<< /Type /Pages /Parent 2 0 R /Kids [3 0 R 6 0 R] /Count 1 >>']],
      ['3 0', '3 0', '5 0'],
    ],
  ])('lists the pages PDFium does, in its order, for %s', async (_, kids, nodes, pages) => {
    const document = await new PdfInspector().open(repeatedPagesPdf({ count: pages.length, kids, nodes }).bytes);

    expect(document.pages).toEqual(pages);
  });

  it('says where a page listed more than once is, in an issue that opens the page', async () => {
    const document = await new PdfInspector().open(repeatedPagesPdf({ count: 4, kids: '[4 0 R 3 0 R 3 0 R 5 0 R]' }).bytes);

    expect(
      documentIssues(document).map(({ evidence, objectId, severity, title }) => {
        return { evidence, objectId, severity, title };
      })
    ).toEqual([
      {
        evidence: 'Object 3 0: the page tree lists this page 2 times, as pages 2 and 3.',
        objectId: '3 0',
        severity: 'warning',
        title: 'Page listed more than once',
      },
    ]);
  });

  it('gives the first five numbers of a page listed more often, and counts the pages past the warning limit', async () => {
    const often = await new PdfInspector().open(repeatedPagesPdf({ count: 1200, kids: `[${'3 0 R '.repeat(1200)}]` }).bytes);

    expect(often.warnings).toEqual(['Object 3 0: the page tree lists this page 1,200 times, as pages 1, 2, 3, 4, 5 and 1,195 more.']);

    const total = MAX_REPEATED_PAGE_WARNINGS + 2;
    const { bytes } = wideKidsPdf(total, {
      repeated: Array.from({ length: total }, (_, index) => {
        return index;
      }),
    });
    const many = await new PdfInspector().open(bytes);

    expect(many.warnings).toHaveLength(MAX_REPEATED_PAGE_WARNINGS + 1);
    expect(many.warnings.at(-1)).toBe('Repeated pages not listed: 2.');
    expect(documentIssues(many).at(-1)?.title).toBe('Page listed more than once');
  });

  it('lists every page at least once when nodes that list others twice double the pages at each level', async () => {
    // 40 levels lead to page 3 about 550 billion times.
    const levels = 40;
    const document = await new PdfInspector().open(
      classicPdf([
        [1, '<< /Type /Catalog /Pages 2 0 R >>'],
        [2, '<< /Type /Pages /Kids [10 0 R 4 0 R] /Count 2 >>'],
        [3, '<< /Type /Page /Parent 2 0 R >>'],
        [4, '<< /Type /Page /Parent 2 0 R >>'],
        ...Array.from({ length: levels }, (_, index): [number, string] => {
          const kids = index + 1 < levels ? `${11 + index} 0 R ${11 + index} 0 R` : '3 0 R';

          return [10 + index, `<< /Type /Pages /Kids [${kids}] >>`];
        }),
      ]).bytes
    );

    expect(document.pages.length).toBeLessThan(MAX_REPEATED_PAGE_TREE_ENTRIES);
    expect(document.pages[0]).toBe('3 0');
    expect(document.pages.at(-1)).toBe('4 0');
    expect(inspectionPageWalk()).toMatchObject({ repeatsStopped: true, stopped: false });
    const limit = documentIssues(document).find(({ evidence }) => {
      return evidence.startsWith('Page tree: the walk reached the inspection limit of 100,000 /Kids entries');
    });

    expect(limit?.title).toBe('Inspection limited');
  });

  it('follows an object that holds only a reference to a page, and stops when such objects lead to each other', async () => {
    const document = await new PdfInspector().open(
      repeatedPagesPdf({
        count: 3,
        kids: '[6 0 R 8 0 R 8 0 R 7 0 R 5 0 R]',
        nodes: [
          [6, '7 0 R'],
          [7, '3 0 R'],
          [8, '9 0 R'],
          [9, '8 0 R'],
        ],
      }).bytes
    );

    expect(document.pages).toEqual(['3 0', '3 0', '5 0']);
    expect(
      document.warnings.filter((warning) => {
        return warning.startsWith('Circular');
      })
    ).toEqual(['Circular reference in page tree: 8 0']);
  });

  it('says PDFium stops at a node 1,024 levels down that the tree also lists higher up', async () => {
    // Node 6 lists page 4. The root lists it first, and the chain of nodes from object 20 lists it again at the bottom.
    const last = 20 + PDFIUM_MAX_PAGE_DEPTH - 2;
    const chain = Array.from({ length: PDFIUM_MAX_PAGE_DEPTH - 1 }, (_, index): [number, string] => {
      return [20 + index, `<< /Type /Pages /Kids [${20 + index < last ? 21 + index : 6} 0 R] /Count 1 >>`];
    });
    const document = await new PdfInspector().open(
      repeatedPagesPdf({
        count: 3,
        kids: '[6 0 R 20 0 R 5 0 R]',
        nodes: [[6, '<< /Type /Pages /Parent 2 0 R /Kids [4 0 R] /Count 1 >>'], ...chain],
      }).bytes
    );

    expect(document.pages).toEqual(['4 0', '4 0', '5 0']);
    expect(pdfiumWarnings(document)).toEqual([
      "Object 4 0: PDFium stops reading the page tree at a /Pages node 1,024 levels below the root, so it doesn't load page 2 or the 1 page after it.",
    ]);
  });
});

/** The file with its startxref offset replaced, and optionally other bytes edited without moving any offset. */
const withStartXref = (bytes: Uint8Array, offset: number, edit?: [string, string]) => {
  const text = Buffer.from(bytes).toString('latin1');
  const end = text.lastIndexOf('startxref');
  const body = text.slice(0, end);

  if (edit && (!body.includes(edit[0]) || edit[0].length !== edit[1].length)) {
    throw new Error(`The edit must replace text in the file with text of the same length: ${edit[0]}`);
  }

  return new Uint8Array(Buffer.from(`${edit ? body.replace(...edit) : body}startxref\n${offset}\n%%EOF\n`, 'latin1'));
};

describe('the cross-reference format in the summary', () => {
  const classic = minimalPdf();
  const compressed = compressedPdf();

  it.each([
    ['past the end of the file', withStartXref(classic.bytes, 999_999)],
    ['at an object that is not a cross-reference stream', withStartXref(classic.bytes, classic.offsets.get(4))],
    ['at the file header', withStartXref(classic.bytes, 0)],
    ['at whitespace before a cross-reference stream', withStartXref(compressed.bytes, compressed.xref - 1)],
    ['at a cross-reference stream the parser rejects', withStartXref(compressed.bytes, compressed.xref, ['/W [1 4 2]', '/W [9 4 2]'])],
    ['at an xref table the parser rejects', withStartXref(classic.bytes, classic.xref, ['trailer\n<<', 'trailer\n[['])],
  ])('says the cross-references were rebuilt when startxref points %s', async (_case, bytes) => {
    const document = await new PdfInspector().open(bytes);

    expect(document.recovered).toBe(true);
    expect(document.xrefFormat).toBe('rebuilt');
  });
});
