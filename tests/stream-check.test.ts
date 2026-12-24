import type { PdfStream } from '@libpdf/core';

import { deflateSync, gzipSync } from 'node:zlib';
import {
  inspectionDecodeAttemptCount,
  inspectionObjectStreamShortRowMessage,
  inspectionShortRowMessage,
} from 'pdf-internals-viewer/inspection';
import { describe, expect, it, vi } from 'vitest';

import { classicPdf } from '../scripts/fixtures/pdf-fixtures.mjs';
import { PdfInspector } from '../src/lib/pdf/inspector';
import { MAX_STREAM_CHECK_STEP_BYTES, STREAM_CHECK_MS } from '../src/lib/pdf/limits';

const MIB = 1024 * 1024;
const text = Array.from({ length: 40 }, (_, line) => {
  return `BT /F1 12 Tf 72 ${760 - line * 13} Td (line ${line * 7919}) Tj ET\n`;
}).join('');
const whole = deflateSync(text);
const TOO_LONG = 'Checking this stream takes too long';
/** 128 KiB of Flate blocks that hold nothing, in two of the slices a check takes. */
const EMPTY_BLOCKS = Buffer.concat([Buffer.from([0x78, 0x9c]), Buffer.alloc(128 * 1024 - 2, Buffer.from([0, 0, 0, 0xff, 0xff]))]);

const streamOf = (data: Buffer, entries = '/Filter /FlateDecode') => {
  return Buffer.concat([Buffer.from(`<< /Length ${data.length} ${entries} >>\nstream\n`), data, Buffer.from('\nendstream')]);
};

const opened = async (...streams: Buffer[]) => {
  const inspector = new PdfInspector();

  await inspector.open(
    classicPdf([
      [1, '<< /Type /Catalog /Pages 2 0 R >>'],
      [2, '<< /Type /Pages /Kids [] /Count 0 >>'],
      ...streams.map((body, index) => {
        return [index + 3, body];
      }),
    ]).bytes
  );

  return inspector;
};

const predictor = (settings: string) => {
  return `/Filter /FlateDecode /DecodeParms << /Predictor 2 ${settings} >>`;
};

const STREAMS: [string, Buffer][] = [
  ['whole data', streamOf(whole)],
  ['cut-off data', streamOf(whole.subarray(0, -40))],
  ['data that does not inflate', streamOf(Buffer.from('not flate at all'))],
  ['a cut-off last predictor row', streamOf(whole, predictor('/Columns 100'))],
  ['cut-off data with a cut-off last row', streamOf(whole.subarray(0, -40), predictor('/Columns 100'))],
  ['predictor rows longer than the data', streamOf(whole, predictor('/Columns 100000'))],
  ['an unsupported sample size', streamOf(whole, predictor('/Columns 4 /BitsPerComponent 3'))],
  ['an unsupported filter', streamOf(whole, '/Filter /LZWDecode')],
];

describe('checking a stream', () => {
  it.each(STREAMS)('gives what a preview says about %s, without its bytes', async (_, body) => {
    const { byteLength, error, incomplete, warning } = (await opened(body)).readStream('3 0', 'decoded');
    const checked = (await opened(body)).readStream('3 0', 'decoded', 'check');

    expect(checked).toMatchObject({ bytes: new Uint8Array(), text: '' });
    expect([checked.byteLength, checked.error, checked.warning]).toEqual([byteLength, error, warning]);
    // A preview shows an error when nothing inflates, and doesn't say that the data is incomplete.
    expect(checked.incomplete).toBe(error === 'incorrect header check' ? true : incomplete);
  });

  it.each(STREAMS)('changes nothing about later reads of %s', async (_, body) => {
    const purposes = ['preview', 'size', 'download'] as const;
    const reads = (inspector: PdfInspector) => {
      return purposes.map((purpose) => {
        return inspector.readStream('3 0', 'decoded', purpose);
      });
    };

    const expected = reads(await opened(body));
    const inspector = await opened(body);

    inspector.readStream('3 0', 'decoded', 'check');
    expect(reads(inspector)).toEqual(expected);
    inspector.readStream('3 0', 'decoded', 'check');
    expect(reads(inspector)).toEqual(expected);
  });

  it.each([
    ['whole', whole],
    ['cut-off', whole.subarray(0, -40)],
  ])('does not keep %s data, and uses data that is already decoded', async (_, data) => {
    const inspector = await opened(streamOf(data));
    const attempts = (purpose: 'check' | 'preview') => {
      const before = inspectionDecodeAttemptCount();

      inspector.readStream('3 0', 'decoded', purpose);

      return inspectionDecodeAttemptCount() - before;
    };

    expect([attempts('check'), attempts('check'), attempts('preview'), attempts('check'), attempts('preview')]).toEqual([1, 1, 1, 0, 0]);
  });

  it('works once the document has reached its limit for decoded data, which it leaves as it was', async () => {
    const large = streamOf(deflateSync(Buffer.alloc(31 * MIB, 32)));
    const small = streamOf(deflateSync(Buffer.alloc(3 * MIB, 32)));
    const inspector = await opened(large, large, large, large, large, small);
    const sizes = (ids: number[], purpose: 'check' | 'preview') => {
      return ids.map((id) => {
        const { byteLength, error } = inspector.readStream(`${id} 0`, 'decoded', purpose);

        return error ?? byteLength! / MIB;
      });
    };

    const limit = 'Document reached the 128 MiB total decoded-data limit';

    expect(sizes([3, 4, 5, 6, 7], 'preview')).toEqual([31, 31, 31, 31, limit]);
    expect(sizes([3, 7, 8], 'check')).toEqual([31, 31, 3]);
    // There is room for 4 MiB more, as before the check.
    expect(sizes([7, 8, 7], 'preview')).toEqual([limit, 3, limit]);
  });

  it('decodes a chain of filters', async () => {
    const hexTwice = Buffer.from(Buffer.from(`${whole.toString('hex')}>`).toString('hex'));
    const inspector = await opened(streamOf(hexTwice, '/Filter [/ASCIIHexDecode /ASCIIHexDecode /FlateDecode]'));

    expect(inspector.readStream('3 0', 'decoded', 'check')).toMatchObject({ byteLength: text.length });
  });

  it.each([
    ['during Flate data that gives nothing', EMPTY_BLOCKS, '/Filter /FlateDecode', 1],
    ['before the next filter', Buffer.from(`${whole.toString('hex')}>`), '/Filter [/ASCIIHexDecode /FlateDecode]', 1],
  ])('stops at its time limit %s, and does not remember it', async (_, data, filter, steps) => {
    const inspector = await opened(streamOf(data, filter));
    const before = (await opened(streamOf(data, filter))).readStream('3 0', 'decoded');
    let looks = 0;
    // The first look sets the limit. The clock passes it after `steps` more.
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => {
      looks += 1;

      return looks > steps + 1 ? STREAM_CHECK_MS : 0;
    });
    const { error, incomplete } = inspector.readStream('3 0', 'decoded', 'check');

    clock.mockRestore();

    expect([error, incomplete, looks]).toEqual([TOO_LONG, undefined, steps + 2]);
    expect(inspector.readStream('3 0', 'decoded')).toEqual(before);
  });

  it.each([
    ['a predictor', deflateSync(Buffer.alloc(MAX_STREAM_CHECK_STEP_BYTES + 2)), predictor('/Columns 2')],
    ['an ASCII filter', Buffer.alloc(MAX_STREAM_CHECK_STEP_BYTES + 2, '20'), '/Filter /ASCIIHexDecode'],
  ])('does not put more data than its limit through %s', async (_, data, entries) => {
    const inspector = await opened(streamOf(data, entries));
    const { error, incomplete } = inspector.readStream('3 0', 'decoded', 'check');

    expect([error, incomplete]).toEqual([TOO_LONG, undefined]);
    expect(inspector.readStream('3 0', 'decoded').error).toBeUndefined();
  });

  describe('with gzip data in two members', () => {
    /** A gzip member of exactly `size` bytes. */
    const member = (size: number) => {
      const overhead = gzipSync(Buffer.alloc(size - 100, text), { level: 0 }).length - (size - 100);

      return gzipSync(Buffer.alloc(size - overhead, text), { level: 0 });
    };

    const second = gzipSync(text);
    const damagedSum = Buffer.from(second);

    damagedSum[damagedSum.length - 8] ^= 0xff;

    const seconds: [string, Buffer][] = [
      ['a whole second member', second],
      ['a cut-off second member', second.subarray(0, -40)],
      ['a second member with a wrong checksum', damagedSum],
      ['other bytes after the first', Buffer.from('other bytes')],
    ];
    const reads = async (data: Buffer) => {
      const inspector = await opened(streamOf(data));

      return (['check', 'preview'] as const).map((purpose) => {
        const { byteLength, error, incomplete, warning } = inspector.readStream('3 0', 'decoded', purpose);

        return { byteLength, error, incomplete, warning };
      });
    };

    // A check inflates 64 KiB at a time.
    it.each(
      [65_535, 65_537].flatMap((size) => {
        return seconds.map(([name, data]) => {
          return [name, size, data] as const;
        });
      })
    )('gives what a preview says about %s when the first has %i bytes', async (_, size, data) => {
      const first = member(size);
      const [checked, preview] = await reads(Buffer.concat([first, data]));

      expect(first).toHaveLength(size);
      expect(checked).toEqual(preview);
      expect(preview.incomplete).toBe(data === second ? undefined : true);
    });

    it.each(seconds)('does not call it whole or damaged with %s when the first ends with a slice', async (_, data) => {
      const first = member(65_536);
      const [checked, preview] = await reads(Buffer.concat([first, data]));

      expect(first).toHaveLength(65_536);
      expect(checked).toEqual({
        byteLength: undefined,
        error: 'Checking this stream stops where a gzip member ends with a slice',
        incomplete: undefined,
        warning: undefined,
      });
      expect(preview.incomplete).toBe(data === second ? undefined : true);
    });

    it('takes zero bytes after a member that ends with a slice as padding', async () => {
      const [checked, preview] = await reads(Buffer.concat([member(65_536), Buffer.alloc(20)]));

      expect(checked).toEqual(preview);
      expect(preview.byteLength).toBeGreaterThan(65_000);
    });
  });

  it('leaves no note about a cut-off row beside those of other streams in the file', async () => {
    const body = streamOf(whole, predictor('/Columns 100'));
    const inspector = await opened(body, body);
    const { streams } = inspector as unknown as { streams: Map<string, PdfStream> };
    const note = (id: string) => {
      return inspectionObjectStreamShortRowMessage(streams.get(id)!);
    };

    inspector.readStream('4 0', 'decoded');
    inspector.readStream('3 0', 'decoded', 'check');

    expect(streams.get('3 0')!.data.buffer).toBe(streams.get('4 0')!.data.buffer);
    expect(note('4 0')).toContain('The data ends partway through a TIFF predictor row');
    expect(note('3 0')).toBeUndefined();
  });

  it('leaves the notes about cut-off rows as they were, also those that copies of the stream share', async () => {
    const inspector = await opened(streamOf(whole, predictor('/Columns 100')));
    const stream = (inspector as unknown as { streams: Map<string, PdfStream> }).streams.get('3 0')!;
    const check = () => {
      expect(inspector.readStream('3 0', 'decoded', 'check').warning).toContain('The data ends partway through a TIFF predictor row');
    };

    check();
    expect(inspectionObjectStreamShortRowMessage(stream)).toBeUndefined();

    const Stream = stream.constructor as new (dictionary: PdfStream, data: Uint8Array) => PdfStream;

    new Stream(stream, stream.data).getDecodedData();

    const shared = inspectionObjectStreamShortRowMessage(stream);

    expect(shared).toContain('The data ends partway through a TIFF predictor row');
    check();
    expect(inspectionShortRowMessage(stream)).toBeUndefined();
    expect(inspectionObjectStreamShortRowMessage(stream)).toBe(shared);
  });

  it.each([
    ['no data', ''],
    ['only an end-of-line', '\r\n'],
    ['only the ASCII85 end marker', '~>\n', '/Filter [/ASCII85Decode /FlateDecode]'],
    ['only the ASCIIHex end marker', '>', '/Filter [/AHx /Fl]'],
    ['only spaces and the ASCII85 end marker', `${' '.repeat(10)}~>`, '/Filter [/ASCII85Decode /FlateDecode]'],
    ['only spaces before a Flate filter', ' '.repeat(10), '/Filter [/ASCII85Decode /FlateDecode]'],
  ])('finds nothing wrong with a stream with %s', async (_, data, filter = '/Filter /FlateDecode') => {
    const result = (await opened(streamOf(Buffer.from(data), filter))).readStream('3 0', 'decoded', 'check');

    expect(result).toMatchObject({ byteLength: 0 });
    expect(result.error).toBeUndefined();
    expect(result.incomplete).toBeUndefined();
  });
});
