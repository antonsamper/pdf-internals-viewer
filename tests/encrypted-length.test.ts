import type { PdfStream } from 'pdf-internals-viewer/inspection';

import { deflateSync } from 'node:zlib';
import { InspectionDocumentParser, InspectionScanner, PdfRef, inspectionDecodeAttemptCount } from 'pdf-internals-viewer/inspection';
import { describe, expect, it, vi } from 'vitest';

import {
  ENCRYPT_TRAILER,
  ENCRYPT_TRAILER_256,
  ENCRYPT_TRAILER_RC4,
  PASSWORD_TRAILER,
  PASSWORD_TRAILER_256,
  PASSWORD_TRAILER_RC4,
  PLAIN_METADATA_TRAILER_256,
  PLAIN_STREAMS_TRAILER,
  encryptBody,
} from '../scripts/fixtures/encrypt-fixture.mjs';
import { classicPdf, xrefStreamPdf } from '../scripts/fixtures/pdf-fixtures.mjs';
import { PdfInspector } from '../src/lib/pdf/inspector';

type Encryption = { algorithm: string; password?: boolean } | undefined;
type Body = [number, string];

const base: Body[] = [
  [1, '<< /Type /Catalog /Pages 2 0 R >>'],
  [2, '<< /Type /Pages /Kids [] /Count 0 >>'],
];

const streamOf = (data: Buffer | string, entries = '') => {
  const text = Buffer.from(data as string, 'latin1').toString('latin1');

  return `<< ${entries} /Length ${text.length} >>\nstream\n${text}\nendstream`;
};

const dataOf = (body: string) => {
  return Buffer.from(body.slice(body.indexOf('stream\n') + 7, body.lastIndexOf('\nendstream')), 'latin1');
};

/** A length in four digits. */
const paddedLength = (body: string) => {
  return String(dataOf(body).length).padStart(4, '0');
};

/** The body with a reference as its /Length, and the length that belongs in the object it names. */
const withLengthAt = (target: number, body: string) => {
  return { body: body.replace(/\/Length \d+/, `/Length ${target} 0 R`), length: String(dataOf(body).length) };
};

/**
 * A stream whose stored bytes hold the word endstream, so only its /Length gives all of it. For AES the word is in the
 * initialisation vector. RC4 is its own inverse, so there the text is what the stored bytes decrypt to.
 */
const streamNaming = (target: number, number: number, encryption: Encryption, size = 0) => {
  const stored = Buffer.from('before endstream after'.padEnd(size), 'latin1');

  if (!encryption) {
    return { ...withLengthAt(target, streamOf(stored)), data: stored };
  }

  if (encryption.algorithm === 'RC4-128') {
    const data = dataOf(encryptBody(number, 0, streamOf(stored), encryption));

    return { ...withLengthAt(target, encryptBody(number, 0, streamOf(data), encryption)), data };
  }

  const streamIv = Buffer.from(' endstream 12345', 'latin1');

  return { ...withLengthAt(target, encryptBody(number, 0, streamOf(stored), { ...encryption, streamIv })), data: stored };
};

const objectStream = (number: number, values: [number, string][], encryption: Encryption, entries = '', level = 0) => {
  let index = '';
  let text = '';

  for (const [id, value] of values) {
    index += `${id} ${text.length} `;
    text += `${value} `;
  }

  const body = streamOf(
    deflateSync(Buffer.from(index + text, 'latin1'), { level }),
    `/Type /ObjStm /N ${values.length} /First ${index.length} /Filter /FlateDecode ${entries}`
  );

  return encryption ? encryptBody(number, 0, body, encryption) : body;
};

const openedFrom = async (bytes: Uint8Array, password?: string) => {
  const inspector = new PdfInspector();
  const document = await inspector.open(bytes, 'length.pdf', password);

  return {
    data: (number: number) => {
      return Buffer.from(inspector.readStream(`${number} 0`, 'decoded').bytes).toString('latin1');
    },
    document,
    packed: document.objects
      .filter((object) => {
        return object.provenance.type === 'decoded';
      })
      .map((object) => {
        return [object.id, object.value.text.replace(/\s+/g, ' '), object.warnings];
      }),
    warnings: document.warnings.filter((warning) => {
      return !warning.startsWith('Encrypted document unlocked');
    }),
  };
};

/** The numbers of the stream and the object stream in each order they can be read in, with objects 6 and 7 packed. */
const readOrders = [
  ['first', { container: 5, number: 3 }],
  ['between the object stream and what it packs', { container: 3, number: 5 }],
  ['last', { container: 5, number: 23 }],
] as const;

/** Stream `number` with its /Length packed in an object stream, beside a dictionary. */
const packedLength = (
  encryption: Encryption,
  trailer: string,
  { container: holder = 5, neighbour = '<< /K (packed) >>', number = 3, spare = 0 } = {}
) => {
  const stream = streamNaming(6, number, encryption);
  const container = objectStream(
    holder,
    [
      [6, stream.length],
      [7, neighbour],
    ],
    encryption
  );
  // The table has a row for each number up to the last one, which is all a spare number needs.
  const last: Body[] = spare ? [[spare + 1, 'null']] : [];
  const { bytes, offsets } = xrefStreamPdf([...base, [number, stream.body], [holder, container], ...last], [[holder, [6, 7]]], trailer);

  return { bytes, data: stream.data.toString('latin1'), length: stream.length, offsets };
};

/** How many streams opening the file decodes. */
const decodesOf = async (bytes: Uint8Array) => {
  const before = inspectionDecodeAttemptCount();

  await new PdfInspector().open(bytes);

  return inspectionDecodeAttemptCount() - before;
};

/** The parsed file, and how often the stream of each number has been decrypted since. */
const countingDecrypts = (bytes: Uint8Array) => {
  const parsed = new InspectionDocumentParser(new InspectionScanner(bytes), { lenient: true }).parse();
  const decrypt = vi.spyOn(parsed.securityHandler as never as { decryptStream: (...args: unknown[]) => unknown }, 'decryptStream');

  return {
    decrypted: (number: number) => {
      return decrypt.mock.calls.filter(([, decrypted]) => {
        return decrypted === number;
      }).length;
    },
    parsed,
  };
};

describe.each([
  ['RC4-128', ENCRYPT_TRAILER_RC4, PASSWORD_TRAILER_RC4],
  ['AES-128', ENCRYPT_TRAILER, PASSWORD_TRAILER],
  ['AES-256', ENCRYPT_TRAILER_256, PASSWORD_TRAILER_256],
])('a /Length packed in an object stream of an %s file', (algorithm, trailer, passwordTrailer) => {
  const encryption = { algorithm };

  it.each(readOrders)('lists every packed object and gives the stream its /Length when it is read %s', async (_, numbers) => {
    const file = packedLength(encryption, trailer, numbers);
    const { data, packed, warnings } = await openedFrom(file.bytes);

    expect(packed).toEqual([
      ['6 0', file.length, []],
      ['7 0', '<< /K (packed) >>', []],
    ]);
    expect(data(numbers.number)).toBe(file.data);
    expect(warnings).toEqual([]);
  });

  it('works once a file with a password is unlocked, also after a wrong password', async () => {
    const file = packedLength({ algorithm, password: true }, passwordTrailer);

    for (const password of [undefined, 'wrong']) {
      expect((await openedFrom(file.bytes, password)).document.locked).toBe(true);
    }

    const { data, document, packed } = await openedFrom(file.bytes, 'secret');

    expect(document.locked).toBe(false);
    expect(packed).toHaveLength(2);
    expect(data(3)).toBe(file.data);
  });

  it('reads each length from its own object stream, one of which extends the other', async () => {
    const first = streamNaming(6, 3, encryption);
    const second = streamNaming(11, 4, encryption);
    const objects: Body[] = [
      ...base,
      [3, first.body],
      [4, second.body],
      [5, objectStream(5, [[6, first.length]], encryption)],
      [
        10,
        objectStream(
          10,
          [
            [11, second.length],
            [12, '[1]'],
          ],
          encryption,
          '/Extends 5 0 R'
        ),
      ],
    ];
    const file = xrefStreamPdf(
      objects,
      [
        [5, [6]],
        [10, [11, 12]],
      ],
      trailer
    );
    const { data, packed, warnings } = await openedFrom(file.bytes);

    expect(packed).toEqual([
      ['6 0', first.length, []],
      ['11 0', second.length, []],
      ['12 0', '[ 1 ]', []],
    ]);
    expect(data(3)).toBe(first.data.toString('latin1'));
    expect(data(4)).toBe(second.data.toString('latin1'));
    expect(warnings).toEqual([]);
  });

  /** Object streams 5 and 10, whose own lengths are packed in the given one of them. Both are as long whatever the lengths are. */
  const selfContained = (lengthsIn: { 5: number; 10: number }) => {
    const stream = streamNaming(8, 3, encryption);
    const containers = (lengths: { 5: string; 10: string }) => {
      const values = (container: number): [number, string][] => {
        return [
          ...([5, 10] as const)
            .filter((owner) => {
              return lengthsIn[owner] === container;
            })
            .map((owner): [number, string] => {
              return [owner === 5 ? 6 : 11, lengths[owner]];
            }),
          container === 5 ? [8, stream.length] : [12, '<< /K (packed) >>'],
        ];
      };

      return {
        5: { body: objectStream(5, values(5), encryption), values: values(5) },
        10: { body: objectStream(10, values(10), encryption), values: values(10) },
      };
    };

    const sized = containers({ 5: '0000', 10: '0000' });
    const { 5: first, 10: second } = containers({ 5: paddedLength(sized[5].body), 10: paddedLength(sized[10].body) });
    const ids = ({ values }: typeof first) => {
      return values.map(([id]) => {
        return id;
      });
    };

    const objects: Body[] = [...base, [3, stream.body], [5, withLengthAt(6, first.body).body], [10, withLengthAt(11, second.body).body]];
    const { bytes } = xrefStreamPdf(
      objects,
      [
        [5, ids(first)],
        [10, ids(second)],
      ],
      trailer
    );

    return { bytes, data: stream.data.toString('latin1') };
  };

  it.each([
    ['in itself', { 5: 5, 10: 10 }],
    ['in another whose length is packed in it', { 5: 10, 10: 5 }],
  ])('ends when an object stream has its own /Length packed %s', async (_, lengthsIn) => {
    const file = selfContained(lengthsIn);
    const { data, packed, warnings } = await openedFrom(file.bytes);

    expect(
      packed.map(([id]) => {
        return id;
      })
    ).toEqual(['6 0', '8 0', '11 0', '12 0']);
    expect(data(3)).toBe(file.data);
    expect(warnings).toEqual([]);
  });

  it('lists the packed objects of a file whose cross-references are rebuilt', async () => {
    const stream = withLengthAt(6, encryptBody(3, 0, streamOf('content'), encryption));
    const container = objectStream(
      5,
      [
        [6, stream.length],
        [7, '<< /K (packed) >>'],
      ],
      encryption
    );
    const { bytes } = classicPdf([...base, [3, stream.body], [5, container]], { startXref: 'none', trailer });
    const { data, document, packed } = await openedFrom(bytes);

    expect(document.recovered).toBe(true);
    expect(packed).toEqual([
      ['6 0', stream.length, []],
      ['7 0', '<< /K (packed) >>', []],
    ]);
    expect(data(3)).toBe('content');
  });

  // Every decode counts towards the document's limit, so a second one could leave objects out.
  it.each(readOrders)('decodes the object stream once when a stream that names a length in it is read %s', async (_, numbers) => {
    // The cross-reference stream is the other one.
    expect(await decodesOf(packedLength(encryption, trailer, numbers).bytes)).toBe(2);
  });

  it.each([
    ['in itself', { 5: 5, 10: 10 }],
    ['in another whose length is packed in it', { 5: 10, 10: 5 }],
  ])('decodes an object stream once when its own /Length is packed %s', async (_, lengthsIn) => {
    expect(await decodesOf(selfContained(lengthsIn).bytes)).toBe(3);
  });

  it('decrypts an object stream as often for 200 streams that name a length in it as for 2', () => {
    const decrypted = (streams: number) => {
      // Encrypted for another number, so with an AES-128 key it doesn't decrypt.
      const container = objectStream(9, [[6, '3']], encryption);
      const named = Array.from({ length: streams }, (_, index): Body => {
        return [10 + index, withLengthAt(6, encryptBody(10 + index, 0, streamOf('abc'), encryption)).body];
      });
      const { bytes } = xrefStreamPdf([...base, [5, container], ...named], [[5, [6]]], trailer);
      const { decrypted: decryptsOf, parsed } = countingDecrypts(bytes);

      for (const [number] of named) {
        parsed.getObject(PdfRef.of(number, 0));
      }

      return decryptsOf(5);
    };

    expect(decrypted(2)).toBe(1);
    expect(decrypted(200)).toBe(1);
  });
});

/** The file with the cross-reference stream's row of each number changed to the given offset. */
const withOffsets = (bytes: Uint8Array, numbers: number[], offset: number) => {
  const file = Buffer.from(bytes);
  const table = file.indexOf('stream\n', file.lastIndexOf('/Type /XRef')) + 7;

  for (const number of numbers) {
    file[table + number * 7] = 1;
    file.writeUInt32BE(offset, table + number * 7 + 1);
    file.writeUInt16BE(0, table + number * 7 + 5);
  }

  return new Uint8Array(file);
};

/** As text, without the number of the object stream that the warnings name. */
const withoutContainer = (value: unknown) => {
  return JSON.stringify(value).replace(/object stream \d+/g, 'object stream');
};

const limitWarnings = (document: Awaited<ReturnType<PdfInspector['open']>>) => {
  return document.warnings.filter((warning) => {
    return warning.includes('inspection limit of 8 MiB');
  });
};

describe('a /Length packed in an object stream', () => {
  const encryption = { algorithm: 'AES-128' };

  it('is read as it is when the file leaves its streams unencrypted', async () => {
    const file = packedLength(undefined, PLAIN_STREAMS_TRAILER, { neighbour: `<< /K ${encryptBody(7, 0, '(text)')} >>` });
    const { data, packed, warnings } = await openedFrom(file.bytes);

    expect(packed).toHaveLength(2);
    expect(data(3)).toBe(file.data);
    expect(warnings).toEqual([]);
  });

  it('is used for a metadata stream the file leaves unencrypted', async () => {
    const text = '<x:xmpmeta> endstream </x:xmpmeta>';
    const metadata = withLengthAt(6, streamOf(text, '/Type /Metadata /Subtype /XML'));
    const container = objectStream(
      5,
      [
        [6, metadata.length],
        [7, '[1]'],
      ],
      { algorithm: 'AES-256' }
    );
    const { bytes } = xrefStreamPdf([...base, [3, metadata.body], [5, container]], [[5, [6, 7]]], PLAIN_METADATA_TRAILER_256);
    const { data, packed, warnings } = await openedFrom(bytes);

    expect(packed).toHaveLength(2);
    expect(data(3)).toBe(text);
    expect(warnings).toEqual([]);
  });

  /** Object stream 5 with its length in object `own`. A search for endstream leaves out the carriage return that ends its encrypted data. */
  const endingInCarriageReturn = (algorithm: string, own: number, filter: string, trailer: string, lineEnd = '\n') => {
    const stream = streamNaming(6, 3, { algorithm });
    const container = (size: string, tries: number) => {
      const text = String.fromCharCode(128 + (tries % 128), 128 + Math.floor(tries / 128));
      const values = `${size} (${text}) ${stream.length}`;
      const index = '8 0 7 5 6 10 ';
      const data = Buffer.from(index + values, 'latin1');

      return encryptBody(
        5,
        0,
        streamOf(filter ? deflateSync(data, { level: 0 }) : data, `/Type /ObjStm /N 3 /First ${index.length} ${filter}`),
        { algorithm }
      );
    };

    const size = paddedLength(container('0000', 0));
    const body = Array.from({ length: 5000 }, (_, tries) => {
      return container(size, tries);
    }).find((candidate) => {
      return dataOf(candidate).at(-1) === 13;
    })!;
    const stored = withLengthAt(own, body).body.replace('\nendstream', `${lineEnd}endstream`);
    const objects: Body[] = [...base, [3, stream.body], [5, stored], [9, size]];

    return { bytes: xrefStreamPdf(objects, [[5, [8, 7, 6]]], trailer).bytes, size, stream };
  };

  it.each([
    ['AES-128', 'a number in the file', 9, '/Filter /FlateDecode', ENCRYPT_TRAILER],
    ['AES-128', 'a number in the file, without a filter', 9, '', ENCRYPT_TRAILER],
    ['AES-128', 'packed in the object stream', 8, '/Filter /FlateDecode', ENCRYPT_TRAILER],
    ['AES-128', 'packed in the object stream, without a filter', 8, '', ENCRYPT_TRAILER],
    ['RC4-128', 'packed in the object stream', 8, '/Filter /FlateDecode', ENCRYPT_TRAILER_RC4],
  ])(
    'is right when an %s object stream has its length %s and its data ends in a carriage return',
    async (algorithm, _, own, filter, trailer) => {
      const { bytes, size, stream } = endingInCarriageReturn(algorithm, own, filter, trailer);
      const { data, packed, warnings } = await openedFrom(bytes);

      expect(packed).toEqual([
        ['6 0', stream.length, []],
        ['7 0', expect.any(String), []],
        ['8 0', String(Number(size)), []],
      ]);
      expect(data(3)).toBe(stream.data.toString('latin1'));
      expect(warnings).toEqual([]);
    }
  );

  // Object 20 doesn't exist, and object 1 is a dictionary.
  it.each([20, 1])('is used when the length of the object stream itself is in object %i, which has no number', async (own) => {
    const { bytes, stream } = endingInCarriageReturn('AES-128', own, '/Filter /FlateDecode', ENCRYPT_TRAILER);

    expect((await openedFrom(bytes)).data(3)).toBe(stream.data.toString('latin1'));
  });

  it('decodes no stream that only the cross-references say is an object stream', async () => {
    const other = withLengthAt(11, encryptBody(5, 0, streamOf(deflateSync('content'), '/Filter /FlateDecode'), encryption));
    const lengths = objectStream(10, [[11, other.length]], encryption);
    const stream = withLengthAt(6, encryptBody(3, 0, streamOf('abc'), encryption)).body;
    const { bytes } = xrefStreamPdf(
      [...base, [3, stream], [5, other.body], [10, lengths]],
      [
        [5, [6]],
        [10, [11]],
      ],
      ENCRYPT_TRAILER
    );

    // The cross-reference stream and object stream 10.
    expect(await decodesOf(bytes)).toBe(2);
  });

  it.each([
    ['its dictionary has a stray name', '/Filter /FlateDecode /Stray', 5, 'AES-128', ENCRYPT_TRAILER],
    ['its header has another number that shares the offset', '/Filter /FlateDecode', 9, 'AES-256', ENCRYPT_TRAILER_256],
  ])('is used once the object stream has been read, also when %s', async (_, filter, header, algorithm, trailer) => {
    const stream = streamNaming(6, 23, { algorithm });
    const container = objectStream(header, [[6, stream.length]], { algorithm }).replace('/Filter /FlateDecode', filter);
    const { bytes, offsets } = xrefStreamPdf([...base, [header, container], [23, stream.body]], [[5, [6]]], trailer);
    const { data } = await openedFrom(withOffsets(bytes, [5], offsets.get(header)!));

    expect(data(23)).toBe(stream.data.toString('latin1'));
  });

  it('is right when the line end after the object stream would decrypt to a digit', async () => {
    const rc4 = { algorithm: 'RC4-128' };
    const stream = streamNaming(6, 3, rc4);
    const container = (size: string, spaces: number, after = '') => {
      return encryptBody(
        5,
        0,
        streamOf(`8 0 6 ${4 + spaces} `.padEnd(12) + size + ' '.repeat(spaces) + stream.length + after, '/Type /ObjStm /N 2 /First 12'),
        rc4
      );
    };

    // RC4 is its own inverse, so a line end encrypted in that place gives the byte that a stored one would decrypt to.
    const spaces = Array.from({ length: 200 }, (_, count) => {
      return count + 1;
    }).find((count) => {
      return /\d$/.test(dataOf(container('0000', count, '\n')).toString('latin1'));
    })!;
    const body = container(paddedLength(container('0000', spaces)), spaces);
    const objects: Body[] = [...base, [3, stream.body], [5, withLengthAt(8, body).body]];
    const { data, packed, warnings } = await openedFrom(xrefStreamPdf(objects, [[5, [8, 6]]], ENCRYPT_TRAILER_RC4).bytes);

    expect(packed).toHaveLength(2);
    expect(data(3)).toBe(stream.data.toString('latin1'));
    expect(warnings).toEqual([]);
  });

  it.each([
    ['the object stream is cut off', '<< /K (packed) >>', -16],
    ['the object stream has extra bytes', '<< /K (packed) >>', 5],
    ['an object beside it is malformed', '<< /A 1 /B >>', 0],
  ])('leaves the packed objects as they are when read later, if %s', async (_, neighbour, extraStreamBytes) => {
    const opened = async ({ container, number }: { container: number; number: number }) => {
      const stream = streamNaming(6, number, encryption);
      const values: [number, string][] = [
        [6, stream.length],
        [7, neighbour],
      ];
      const objects: Body[] = [
        ...base,
        [number, stream.body],
        [container, objectStream(container, values, { ...encryption, extraStreamBytes } as Encryption)],
      ];

      return openedFrom(xrefStreamPdf(objects, [[container, [6, 7]]], ENCRYPT_TRAILER).bytes);
    };

    const [early, between, late] = [await opened(readOrders[0][1]), await opened(readOrders[1][1]), await opened(readOrders[2][1])];

    expect(early.packed.length).toBeGreaterThan(0);
    expect(early.packed).toEqual(late.packed);
    expect(early.warnings).toEqual(late.warnings);
    expect(early.data(3)).toBe(late.data(23));
    expect(withoutContainer(between.packed)).toBe(withoutContainer(late.packed));
    expect(withoutContainer(between.warnings)).toBe(withoutContainer(late.warnings));
    expect(between.data(5)).toBe(late.data(23));
  });

  // Flate data that is cut off gives no lengths. The warning about the generation belongs to the object stream, not to the stream that names it.
  it('reads a stream the same way before and after a damaged object stream with a warning', async () => {
    const opened = async (number: number) => {
      const stream = streamNaming(6, number, encryption);
      const whole = objectStream(5, [[6, `${stream.length} `]], undefined);
      const cut = encryptBody(
        5,
        0,
        whole.replace(dataOf(whole).toString('latin1'), dataOf(whole).subarray(0, -4).toString('latin1')),
        encryption
      );
      const { bytes, offsets } = xrefStreamPdf([...base, [number, stream.body], [5, cut]], [[5, [6]]], ENCRYPT_TRAILER);

      // The generation in the header, after the number and a space.
      bytes[offsets.get(5)! + 2] = 49;

      const { document } = await openedFrom(bytes);
      const { stream: read, warnings } = document.objects.find((object) => {
        return object.id === `${number} 0`;
      })!;

      return { length: read!.length, packed: document.objects.length, warnings };
    };

    const early = await opened(3);

    expect(early).toEqual(await opened(23));
    expect(early.packed).toBe(6);
  });

  it('gives a stream its /Length when an unused number points at the object stream', async () => {
    const { bytes, data, offsets } = packedLength(encryption, ENCRYPT_TRAILER, { neighbour: '<< /K 30 0 R >>', spare: 30 });
    const file = await openedFrom(withOffsets(bytes, [30], offsets.get(5)!));

    expect(file.data(3)).toBe(data);
  });

  // A longer end only helps data that is cut off, so it isn't tried for an object stream past the 32 MiB it can decode to, or a damaged one.
  it.each([
    ['too large', 33 * 1024 * 1024, 0, 1],
    // The inspector decodes it again to show what comes before the damage.
    ['damaged', 100_000, 1, 2],
  ])('tries one end for an object stream that is %s when its own /Length is packed', async (_, size, flipped, expected) => {
    const rc4 = { algorithm: 'RC4-128' };
    const values: [number, string][] = [
      [6, '3'],
      [
        7,
        Array.from({ length: size / 100 }, (__, at) => {
          return String(at % 7).padEnd(100);
        }).join(''),
      ],
    ];
    const { body, length } = withLengthAt(11, objectStream(5, values, rc4, '', 1));
    // The last byte is part of the checksum.
    const last = body.lastIndexOf('\nendstream') - 1;
    const damaged = body.slice(0, last) + String.fromCharCode(body.charCodeAt(last) ^ (flipped * 255)) + body.slice(last + 1);
    const stream = withLengthAt(6, encryptBody(3, 0, streamOf('abc'), rc4)).body;
    const { bytes } = xrefStreamPdf(
      [...base, [3, stream], [5, damaged.replace('\nendstream', '\r\nendstream')], [10, objectStream(10, [[11, length]], rc4)]],
      [
        [5, [6, 7]],
        [10, [11]],
      ],
      ENCRYPT_TRAILER_RC4
    );

    // The others are the cross-reference stream and object stream 10.
    expect((await decodesOf(bytes)) - 2).toBe(expected);
  });

  // The data can end in the same bytes as the line end after it.
  it.each([
    ['CR', '\r'],
    ['LF', '\n'],
    ['CRLF', '\r\n'],
  ])('finds the end of RC4 data before a %s when its length is packed', async (_, lineEnd) => {
    const { bytes, size, stream } = endingInCarriageReturn('RC4-128', 8, '/Filter /FlateDecode', ENCRYPT_TRAILER_RC4, lineEnd);
    const before = inspectionDecodeAttemptCount();
    const { data, packed, warnings } = await openedFrom(bytes);

    expect(packed).toEqual([
      ['6 0', stream.length, []],
      ['7 0', expect.any(String), []],
      ['8 0', String(Number(size)), []],
    ]);
    expect(data(3)).toBe(stream.data.toString('latin1'));
    expect(warnings).toEqual([]);
    // The cross-reference stream, then the object stream. Only a line feed after the data hides its carriage return.
    expect(inspectionDecodeAttemptCount() - before).toBeLessThanOrEqual(lineEnd === '\n' ? 4 : 3);
  });

  // Each has three possible ends. Further tries may inflate 64 MiB in all, which is two of these.
  it('stops trying further ends once large object streams that are cut off have used the limit', async () => {
    const rc4 = { algorithm: 'RC4-128' };
    const data = deflateSync(Buffer.from('6 0 3'.padEnd(31 * 1024 * 1024)));
    const large = [0, 1, 2, 3].map((at) => {
      const cut = streamOf(data.subarray(0, -5), '/Type /ObjStm /N 1 /First 4 /Filter /FlateDecode');

      return withLengthAt(30 + at, encryptBody(20 + at, 0, cut, rc4));
    });
    const lengths = large.map(({ length }, at): [number, string] => {
      return [30 + at, length];
    });
    const { bytes } = xrefStreamPdf(
      [
        ...base,
        ...large.flatMap(({ body }, at): Body[] => {
          return [
            [10 + at, withLengthAt(40 + at, encryptBody(10 + at, 0, streamOf('abc'), rc4)).body],
            [20 + at, body.replace('\nendstream', '\r\nendstream')],
          ];
        }),
        [25, objectStream(25, lengths, rc4)],
      ],
      [
        ...large.map((_, at): [number, number[]] => {
          return [20 + at, [40 + at]];
        }),
        [25, [30, 31, 32, 33]],
      ],
      ENCRYPT_TRAILER_RC4
    );

    // Two others, then for each object stream a try and the read for what comes before the cut, and two further tries.
    expect(await decodesOf(bytes)).toBe(2 + 4 * 2 + 2);
  });

  // A document can hold 128 MiB of decoded data, so counting two of these object streams twice would leave objects out.
  it.each([
    ['are read before the streams that name a length in them', { extra: undefined, first: 3 }],
    ['have their own lengths packed', { extra: 0, first: 53 }],
    ['have their own lengths packed, which count the line end after the data', { extra: 1, first: 53 }],
  ])('lists every object of three object streams of 24 MiB that %s', async (_, { extra, first }) => {
    const rc4 = { algorithm: 'RC4-128' };
    const large = [0, 1, 2].map((at) => {
      const values: [number, string][] = [
        [80 + at, '3'],
        [90 + at, `<< /K ${at} >>${' '.repeat(24 * 1024 * 1024)}`],
      ];

      return { body: objectStream(first + at, values, rc4, '', 1), number: first + at, packed: [80 + at, 90 + at] };
    });
    const objects: Body[] = [
      ...base,
      ...large.map(({ body, number }, at): Body => {
        return [number, extra === undefined ? body : withLengthAt(70 + at, body).body];
      }),
      ...[0, 1, 2].map((at): Body => {
        return [13 + at, withLengthAt(80 + at, encryptBody(13 + at, 0, streamOf('abc'), rc4)).body];
      }),
    ];
    const containers: [number, number[]][] = large.map(({ number, packed }) => {
      return [number, packed];
    });

    if (extra !== undefined) {
      const lengths = large.map(({ body }, at): [number, string] => {
        return [70 + at, String(dataOf(body).length + extra)];
      });

      objects.push([60, objectStream(60, lengths, rc4)]);
      containers.push([60, [70, 71, 72]]);
    }

    const { packed, warnings } = await openedFrom(xrefStreamPdf(objects, containers, ENCRYPT_TRAILER_RC4).bytes);

    expect(packed).toHaveLength(extra === undefined ? 6 : 9);
    expect(warnings).toEqual([]);
  });

  // Without a filter, only the length packed in the object stream says that the line end before endstream is part of its data.
  it('reads the whole of the last number once the length that covers it is known', async () => {
    const rc4 = { algorithm: 'RC4-128' };
    const bodies = Array.from({ length: 900 }, (_, tries) => {
      const spaces = 1 + Math.floor(tries / 9);
      const last = 121 + (tries % 9);
      const size = String(12 + 4 + spaces + 3);
      const text = `8 0 6 ${4 + spaces} `.padEnd(12) + size.padEnd(4 + spaces) + last;

      return { body: encryptBody(5, 0, streamOf(text, '/Type /ObjStm /N 2 /First 12'), rc4), last, size };
    });
    const { body, last, size } = bodies.find((candidate) => {
      return dataOf(candidate.body).at(-1) === 13;
    })!;
    // Stream 3 asks for the number before anything has read the whole object stream, and stream 23 after that.
    const early = withLengthAt(6, encryptBody(3, 0, streamOf('abc'), rc4)).body;
    const stream = streamNaming(6, 23, rc4, last);
    const objects: Body[] = [...base, [3, early], [5, withLengthAt(8, body).body], [23, stream.body]];
    const { data, packed } = await openedFrom(xrefStreamPdf(objects, [[5, [8, 6]]], ENCRYPT_TRAILER_RC4).bytes);

    expect(packed).toEqual([
      ['6 0', String(last), []],
      ['8 0', size, []],
    ]);
    expect(data(23)).toBe(stream.data.toString('latin1'));
  });

  it('decrypts an object stream for each generation that is asked for', () => {
    const rc4 = { algorithm: 'RC4-128' };
    const packed = '8 0 6 5 0000 3   ';
    const content = packed.replace('0000', String(packed.length).padStart(4, '0'));
    const container = withLengthAt(8, encryptBody(5, 1, streamOf(content, '/Type /ObjStm /N 2 /First 8'), rc4)).body;
    const stream = withLengthAt(6, encryptBody(3, 0, streamOf('abc'), rc4)).body;
    const { bytes } = xrefStreamPdf([...base, [3, stream], [5, container]], [[5, [8, 6]]], ENCRYPT_TRAILER_RC4);
    const parsed = new InspectionDocumentParser(new InspectionScanner(bytes), { lenient: true }).parse();

    // This reads the object stream for its number and generation 0.
    parsed.getObject(PdfRef.of(3, 0));

    expect(Buffer.from((parsed.getObject(PdfRef.of(5, 1)) as PdfStream).data).toString('latin1')).toBe(content);
  });

  it('decrypts each object stream once when the /Crypt parameters of one depend on a length packed in it', () => {
    const parameters = objectStream(8, [[9, '<< /Name /StdCF >>']], encryption);
    const { body, length } = withLengthAt(6, parameters);
    const container = objectStream(
      5,
      [
        [6, length],
        [7, '<< /K (packed) >>'],
      ],
      encryption
    ).replace('/Filter /FlateDecode', '/Filter [/Crypt /FlateDecode] /DecodeParms [9 0 R null]');
    const { bytes } = xrefStreamPdf(
      [...base, [5, container], [8, body]],
      [
        [5, [6, 7]],
        [8, [9]],
      ],
      ENCRYPT_TRAILER
    );
    const { decrypted, parsed } = countingDecrypts(bytes);

    expect(
      [6, 7, 9].map((number) => {
        return parsed.getObject(PdfRef.of(number, 0))?.type;
      })
    ).toEqual(['number', 'dict', 'dict']);
    expect([decrypted(5), decrypted(8)]).toEqual([1, 1]);
  });

  // Decrypting stops at 8 MiB of repeats, so which numbers are read first decides which of them are listed.
  it.each([40, 55])(
    'lists the same objects whichever stream asks for a length first when others share the offset of object stream %i',
    async (own) => {
      const aes256 = { algorithm: 'AES-256' };
      const numbers = Array.from({ length: 16 }, (_, index) => {
        return 40 + index;
      });
      const opened = async (first: number, lengthOf: (index: number, length: string) => string) => {
        const shared = objectStream(
          own,
          [
            [100, '48'],
            [101, `<< /K 1 >>${' '.repeat(1024 * 1024)}`],
          ],
          aes256
        );
        const { bytes, offsets } = xrefStreamPdf(
          [
            ...base,
            [own, shared],
            ...numbers.map((_, index): Body => {
              const { body, length } = streamNaming(100, first + index, aes256);

              return [first + index, body.replace('100 0 R', lengthOf(index, length))];
            }),
          ],
          numbers.map((number, index) => {
            return [number, [100 + 2 * index, 101 + 2 * index]];
          }),
          ENCRYPT_TRAILER_256
        );

        return openedFrom(withOffsets(bytes, numbers, offsets.get(own)!));
      };

      const direct = await opened(10, (_, length) => {
        return length;
      });

      const lengths = [
        (index: number) => {
          return `${100 + 2 * index} 0 R`;
        },
        (index: number) => {
          return `${130 - 2 * index} 0 R`;
        },
      ];

      for (const [reversed, packedAt] of lengths.entries()) {
        const whole = reversed ? 55 - own : own - 40;

        for (const first of [10, 200]) {
          const { data, document, packed } = await opened(first, packedAt);

          expect(packed).toEqual(direct.packed);
          expect(limitWarnings(document)).toEqual(limitWarnings(direct.document));
          expect(data(first + whole)).toBe('before endstream after');
        }
      }

      expect(limitWarnings(direct.document).length).toBeGreaterThan(0);
    }
  );
});
