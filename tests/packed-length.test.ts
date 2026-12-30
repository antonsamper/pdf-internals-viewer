import type { PdfStream } from 'pdf-internals-viewer/inspection';

import { deflateSync } from 'node:zlib';
import {
  InspectionDocumentParser,
  InspectionScanner,
  PdfRef,
  inspectionClearObjectLocations,
  inspectionCompressedLocation,
  inspectionDecodeAttemptCount,
} from 'pdf-internals-viewer/inspection';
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
import { LINEAR_GROWTH, growth } from './growth';

type Encryption = { algorithm: string; password?: boolean } | undefined;
type Body = [number, string];

const base: Body[] = [
  [1, '<< /Type /Catalog /Pages 2 0 R >>'],
  [2, '<< /Type /Pages /Kids [<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>] /Count 1 >>'],
];

const streamOf = (data: Buffer | string, entries = '') => {
  const text = Buffer.from(data as string, 'latin1').toString('latin1');

  return `<< ${entries} /Length ${text.length} >>\nstream\n${text}\nendstream`;
};

const dataOf = (body: string) => {
  return Buffer.from(body.slice(body.indexOf('stream\n') + 7, body.lastIndexOf('\nendstream')), 'latin1');
};

/** The data in ASCII85, without the marker for where it ends. */
const ascii85 = (data: Buffer) => {
  return (data.toString('hex').match(/.{1,8}/g) ?? [])
    .map((group) => {
      const value = Number.parseInt(group.padEnd(8, 'f'), 16);

      return [85 ** 4, 85 ** 3, 85 ** 2, 85, 1]
        .slice(0, group.length / 2 + 1)
        .map((place) => {
          return String.fromCharCode(33 + (Math.floor(value / place) % 85));
        })
        .join('');
    })
    .join('');
};

const encrypted = (number: number, body: string, encryption: Encryption) => {
  return encryption ? encryptBody(number, 0, body, encryption) : body;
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

  return encrypted(number, body, encryption);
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

describe.each<[string, Encryption, string]>([
  ['RC4-128', { algorithm: 'RC4-128' }, ENCRYPT_TRAILER_RC4],
  ['AES-128', { algorithm: 'AES-128' }, ENCRYPT_TRAILER],
  ['AES-256', { algorithm: 'AES-256' }, ENCRYPT_TRAILER_256],
  ['unencrypted', undefined, ''],
])('a /Length packed in an object stream of an %s file', (_name, encryption, trailer) => {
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

  it('lists a malformed object beside the length the same way whichever stream is read first', async () => {
    for (const [, numbers] of readOrders) {
      const { document } = await openedFrom(packedLength(encryption, trailer, { ...numbers, neighbour: '<< /A 1 /B >>' }).bytes);
      const malformed = document.objects.find((object) => {
        return object.id === '7 0';
      });

      expect(malformed?.value.text.replace(/\s+/g, ' ')).toBe('<< /A 1 >>');
      expect(malformed?.warnings).toEqual(['Missing value for key B']);
    }
  });

  it('gives a stream whose packed length is malformed a source location whichever stream is read first', async () => {
    for (const [, { container, number }] of readOrders) {
      const { body } = withLengthAt(6, encrypted(number, streamOf('abc'), encryption));
      const objects: Body[] = [...base, [number, body], [container, objectStream(container, [[6, 'foo 3']], encryption)]];
      const { document } = await openedFrom(xrefStreamPdf(objects, [[container, [6]]], trailer).bytes);

      expect(
        document.objects.find((object) => {
          return object.id === `${number} 0`;
        })?.provenance.type
      ).toBe('file');
    }
  });

  /**
   * Object streams 100 and up, each with the length of the one before it, and all as long. The last has a /Length of its own, or
   * one in the second object stream when they loop.
   */
  const chained = (count: number, loop: boolean) => {
    const stream = streamNaming(1000, 3, encryption);
    const build = (at: number, value: string) => {
      const values: [number, string][] = [
        [1000 + 2 * at, value],
        [1001 + 2 * at, '<< /K (endstream) >>'],
      ];

      return objectStream(100 + at, values, encryption);
    };

    const size = paddedLength(build(1, '0000'));
    const numbers = Array.from({ length: count }, (_, at) => {
      return at;
    });
    const objects = numbers.map((at): Body => {
      const body = build(at, at ? size : stream.length.padStart(4, '0'));
      const own = at === count - 1 ? 1002 : 1002 + 2 * at;

      return [100 + at, at === count - 1 && !loop ? body : withLengthAt(own, body).body];
    });
    const containers = numbers.map((at): [number, number[]] => {
      return [100 + at, [1000 + 2 * at, 1001 + 2 * at]];
    });

    return {
      bytes: xrefStreamPdf([...base, [3, stream.body], ...objects], containers, trailer).bytes,
      data: stream.data.toString('latin1'),
    };
  };

  it.each([3, 800])('follows the lengths of %i object streams that are packed in one another', async (count) => {
    const file = chained(count, false);
    const before = inspectionDecodeAttemptCount();
    const { data, packed, warnings } = await openedFrom(file.bytes);

    // The cross-reference stream is the other one.
    expect(inspectionDecodeAttemptCount() - before).toBe(count + 1);
    expect(data(3)).toBe(file.data);
    expect(packed).toHaveLength(2 * count);
    expect(warnings).toEqual([]);
  });

  it('ends when the lengths of 800 object streams lead back to one another', async () => {
    const { bytes } = chained(800, true);
    const before = inspectionDecodeAttemptCount();

    expect((await openedFrom(bytes)).document.objects).toHaveLength(2404);
    // Each is read up to the word endstream in it, then whole. The cross-reference stream is the other one.
    expect(inspectionDecodeAttemptCount() - before).toBeLessThanOrEqual(2 * 800 + 1);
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
    const stream = withLengthAt(6, encrypted(3, streamOf('content'), encryption));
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
});

describe.each([
  ['RC4-128', ENCRYPT_TRAILER_RC4, PASSWORD_TRAILER_RC4],
  ['AES-128', ENCRYPT_TRAILER, PASSWORD_TRAILER],
  ['AES-256', ENCRYPT_TRAILER_256, PASSWORD_TRAILER_256],
])('an object stream that holds a /Length in an %s file', (algorithm, trailer, passwordTrailer) => {
  const encryption = { algorithm };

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
  const rc4File = { algorithm: 'RC4-128' };

  it('is read as it is when the file leaves its streams unencrypted', async () => {
    const file = packedLength(undefined, PLAIN_STREAMS_TRAILER, { neighbour: `<< /K ${encryptBody(7, 0, '(text)')} >>` });
    const { data, packed, warnings } = await openedFrom(file.bytes);

    expect(packed).toHaveLength(2);
    expect(data(3)).toBe(file.data);
    expect(warnings).toEqual([]);
  });

  // The string in the dictionary only decrypts for the number in the object's header.
  it.each([3, 90])(
    'is read through numbers that share an unencrypted object stream by stream %i when the file encrypts its strings',
    async (first) => {
      const numbers = [40, 41, 42];
      const container = objectStream(40, [[60, '3']], undefined, `/K ${encryptBody(40, 0, '(text)')}`);
      const named = numbers.map((_, at): Body => {
        return [first + at, withLengthAt(60 + at, streamOf('abc')).body];
      });
      const { bytes, offsets } = xrefStreamPdf(
        [...base, [40, container], ...named],
        numbers.map((number, at) => {
          return [number, [60 + at]];
        }),
        PLAIN_STREAMS_TRAILER
      );
      const { document } = await openedFrom(withOffsets(bytes, numbers, offsets.get(40)!));

      expect(
        document.objects
          .filter(({ id }) => {
            return /^6[0-2] /.test(id);
          })
          .map(({ value }) => {
            return value.text;
          })
      ).toEqual(['3', '3', '3']);
    }
  );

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

  /**
   * Object stream 5 with its length in object `own`, where object 30 is `packed` in object stream 10. A search for endstream leaves
   * out the carriage return that ends its data. That length can be a byte short, and the dictionary malformed.
   */
  const endingInCarriageReturn = (
    algorithm: string,
    own: number,
    filter: string,
    trailer: string,
    {
      lineEnd = '\n',
      number = 3,
      packed = 'null',
      short = 0,
      ...contents
    }: { entry?: string; lineEnd?: string; number?: number; packed?: string; padding?: string; predictor?: string; short?: number } = {}
  ) => {
    const fileEncryption = algorithm === 'unencrypted' ? undefined : { algorithm };
    const stream = streamNaming(6, number, fileEncryption);
    const container = (size: string, tries: number) => {
      const { entry = '', padding = '', predictor = '' } = contents;
      const text = String.fromCharCode(128 + (tries % 128), 128 + Math.floor(tries / 128));
      const values = `${size} (${padding}${text}) ${stream.length}`;
      const index = `8 0 7 5 6 ${10 + padding.length} `;
      const data = Buffer.from((predictor && '\0') + index + values, 'latin1');
      const flate = filter ? deflateSync(data, { level: 0 }) : data;
      const parameters = predictor && `/DecodeParms << /Predictor ${predictor} /Columns ${data.length - 1} >>`;

      return encrypted(
        5,
        streamOf(
          filter.includes('/ASCII85Decode') ? ascii85(flate) : flate,
          `/Type /ObjStm /N 3 /First ${index.length} ${filter} ${parameters} ${entry}`
        ),
        fileEncryption
      );
    };

    const size = String(Number(paddedLength(container('0000', 0))) - short).padStart(4, '0');
    let tries = 0;
    let body = container(size, tries);

    while (dataOf(body).at(-1) !== 13) {
      tries += 1;
      body = container(size, tries);
    }

    const stored = withLengthAt(own, body).body.replace('\nendstream', `${lineEnd}endstream`);
    const objects: Body[] = [...base, [number, stream.body], [5, stored], [9, size]];
    const containers: [number, number[]][] = [[5, [8, 7, 6]]];

    if (own === 30) {
      objects.push([10, objectStream(10, [[30, short ? size : packed]], fileEncryption)]);
      containers.push([10, [30]]);
    }

    return { bytes: xrefStreamPdf(objects, containers, trailer).bytes, size, stream };
  };

  it.each([
    ['AES-128', 'a number in the file', 9, '/Filter /FlateDecode', ENCRYPT_TRAILER],
    ['AES-128', 'a number in the file, without a filter', 9, '', ENCRYPT_TRAILER],
    ['AES-128', 'packed in the object stream', 8, '/Filter /FlateDecode', ENCRYPT_TRAILER],
    ['AES-128', 'packed in the object stream, without a filter', 8, '', ENCRYPT_TRAILER],
    ['RC4-128', 'packed in the object stream', 8, '/Filter /FlateDecode', ENCRYPT_TRAILER_RC4],
    ['RC4-128', 'packed in the object stream, in ASCII85', 8, '/Filter [/ASCII85Decode /FlateDecode]', ENCRYPT_TRAILER_RC4],
    ['unencrypted', 'a number in the file', 9, '/Filter /FlateDecode', ''],
    ['unencrypted', 'packed in the object stream', 8, '/Filter /FlateDecode', ''],
  ])(
    'is right when an object stream (%s) has its length %s and its data ends in a carriage return',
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

  it.each(
    [
      ['AES-128', ENCRYPT_TRAILER],
      ['RC4-128', ENCRYPT_TRAILER_RC4],
      ['unencrypted', ''],
    ].flatMap(([algorithm, trailer]) => {
      return ['null', '<< /A 1 >>', '7', '-5', '99999'].map((value) => {
        return [algorithm!, value, trailer!] as const;
      });
    })
  )('is used when the length of the object stream itself (%s) is packed in another as %s', async (algorithm, value, trailer) => {
    const { bytes, stream } = endingInCarriageReturn(algorithm, 30, '/Filter /FlateDecode', trailer, { packed: value });

    expect((await openedFrom(bytes)).data(3)).toBe(stream.data.toString('latin1'));
  });

  it.each([
    ['unencrypted', 20, { lineEnd: '\n' }, ''],
    ['unencrypted', 9, { lineEnd: '\n', short: 1 }, ''],
    ['unencrypted', 9, { entry: '/Q << /A 1 /B >>', lineEnd: '\r', short: 1 }, ''],
    ['RC4-128', 9, { lineEnd: '\n', short: 1 }, ENCRYPT_TRAILER_RC4],
    ['AES-128', 9, { lineEnd: '\n', short: 1 }, ENCRYPT_TRAILER],
    ['AES-128', 30, { lineEnd: '\n', short: 1 }, ENCRYPT_TRAILER],
    ['AES-128', 8, { entry: '/Q << /A 1 /B >>', lineEnd: '\r', short: 1 }, ENCRYPT_TRAILER],
  ])(
    'is used in any order when an object stream (%s) has its length in object %i and is cut there: %j',
    async (algorithm, own, options, trailer) => {
      for (const number of [3, 23]) {
        const { bytes, stream } = endingInCarriageReturn(algorithm, own, '/Filter /FlateDecode', trailer, { ...options, number });
        const { data, packed } = await openedFrom(bytes);

        expect(data(number)).toBe(stream.data.toString('latin1'));
        // The objects are still read from the data that is listed, which is cut off.
        expect(packed).toContainEqual(['6 0', stream.length, [expect.stringContaining('data is cut off or damaged')]]);
      }
    }
  );

  // The last block, which the length leaves out, holds the end of object 6. Nothing but the encrypted data shows that it's cut off.
  it.each([9, 30, 8])(
    'is used in any order when an encrypted object stream without a filter has its length in object %i and is cut there',
    async (own) => {
      for (const number of [3, 23]) {
        const { bytes, stream } = endingInCarriageReturn('AES-128', own, '', ENCRYPT_TRAILER, { number, short: 1 });

        expect((await openedFrom(bytes)).data(number)).toBe(stream.data.toString('latin1'));
      }
    }
  );

  // The predictor has no whole row to give when the length leaves out the last block, whichever read comes first.
  it('is used in any order when the only row of an encrypted object stream is cut off', async () => {
    for (const number of [3, 23]) {
      const options = { number, padding: 'x'.repeat(9), predictor: '12', short: 1 };
      const { bytes, stream } = endingInCarriageReturn('AES-128', 9, '/Filter /FlateDecode', ENCRYPT_TRAILER, options);

      expect((await openedFrom(bytes)).data(number)).toBe(stream.data.toString('latin1'));
    }
  });

  // The last block, which the length leaves out, holds the end of the last object for some of these.
  it('lists the same objects in any order when an encrypted object stream has a length that leaves out its last block', async () => {
    const lists = [];

    for (let size = 0; size < 16; size++) {
      const [early, late] = await Promise.all(
        [3, 23].map(async (number) => {
          const options = { number, padding: 'x'.repeat(size), short: 1 };
          const { bytes } = endingInCarriageReturn('AES-128', 9, '/Filter /FlateDecode', ENCRYPT_TRAILER, options);

          return (await openedFrom(bytes)).packed;
        })
      );

      expect(early).toEqual(late);
      lists.push(early!.length);
    }

    expect(new Set(lists)).toEqual(new Set([2, 3]));
  });

  // No object 99 gives the length.
  it.each(
    [['encrypted', { algorithm: 'AES-128' }, ENCRYPT_TRAILER] as const, ['unencrypted', undefined, ''] as const].flatMap(
      ([name, fileEncryption, trailer]) => {
        return ['/N 1 /First 4', '/Type /ObjStm /N 1', '/Type /ObjStm /First 4'].flatMap((entries) => {
          return [11, 99].map((own) => {
            return [name, entries, own, fileEncryption, trailer] as const;
          });
        });
      }
    )
  )(
    'decodes no %s stream that is not a whole object stream (%s), with its /Length in object %i',
    async (_, entries, own, fileEncryption, trailer) => {
      const data = streamOf(deflateSync('6 0 3'), `/Filter /FlateDecode ${entries}`);
      const other = withLengthAt(own, encrypted(5, data, fileEncryption));
      const lengths = objectStream(10, [[11, other.length]], fileEncryption);
      const stream = withLengthAt(6, encrypted(3, streamOf('abc'), fileEncryption)).body;
      const { bytes } = xrefStreamPdf(
        [...base, [3, stream], [5, other.body], [10, lengths]],
        [
          [5, [6]],
          [10, [11]],
        ],
        trailer
      );

      // The cross-reference stream and object stream 10.
      expect(await decodesOf(bytes)).toBe(2);
    }
  );

  it.each([
    ['a stray name', { algorithm: 'AES-128' }, ENCRYPT_TRAILER, '<< /K (packed) >>'],
    ['a stray name', undefined, '', '<< /K (packed) >>'],
  ])('is used before the object stream has been read, also when its dictionary has %s', async (_, fileEncryption, trailer, neighbour) => {
    const stream = streamNaming(6, 3, fileEncryption);
    const values: [number, string][] = [
      [6, stream.length],
      [7, neighbour],
    ];
    const container = objectStream(5, values, fileEncryption).replace('/Filter /FlateDecode', '/Filter /FlateDecode /Stray');
    const { data, document } = await openedFrom(xrefStreamPdf([...base, [3, stream.body], [5, container]], [[5, [6, 7]]], trailer).bytes);

    expect(data(3)).toBe(stream.data.toString('latin1'));
    expect(document.objects).toHaveLength(7);
  });

  it.each([
    ['its dictionary has a stray name', '/Filter /FlateDecode /Stray', 5, 'AES-128', ENCRYPT_TRAILER],
    ['its header has another number that shares the offset', '/Filter /FlateDecode', 9, 'AES-256', ENCRYPT_TRAILER_256],
  ])('is used once the object stream has been read, also when %s', async (_, filter, header, algorithm, trailer) => {
    const stream = streamNaming(60, 23, { algorithm });
    const container = objectStream(header, [[60, stream.length]], { algorithm }).replace('/Filter /FlateDecode', filter);
    const { bytes, offsets } = xrefStreamPdf([...base, [header, container], [23, stream.body]], [[5, [60]]], trailer);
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
  ])('tries one end for an object stream that is %s when its own /Length leads to no number', async (_, size, flipped, expected) => {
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
    const { body } = withLengthAt(11, objectStream(5, values, rc4, '', 1));
    // The last byte is part of the checksum.
    const last = body.lastIndexOf('\nendstream') - 1;
    const damaged = body.slice(0, last) + String.fromCharCode(body.charCodeAt(last) ^ (flipped * 255)) + body.slice(last + 1);
    const stream = withLengthAt(6, encryptBody(3, 0, streamOf('abc'), rc4)).body;
    const { bytes } = xrefStreamPdf(
      [...base, [3, stream], [5, damaged.replace('\nendstream', '\r\nendstream')]],
      [[5, [6, 7]]],
      ENCRYPT_TRAILER_RC4
    );

    // The other is the cross-reference stream.
    expect((await decodesOf(bytes)) - 1).toBe(expected);
  });

  // The data can end in the same bytes as the line end after it.
  it.each([
    ['CR', '\r'],
    ['LF', '\n'],
    ['CRLF', '\r\n'],
  ])('finds the end of RC4 data before a %s when its length is packed', async (_, lineEnd) => {
    const { bytes, size, stream } = endingInCarriageReturn('RC4-128', 8, '/Filter /FlateDecode', ENCRYPT_TRAILER_RC4, { lineEnd });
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

  // Each has three possible ends. Further tries may inflate 64 MiB in all, which is two of these. No object 30 says where they end.
  it.each([
    ['encrypted', { algorithm: 'RC4-128' }, ENCRYPT_TRAILER_RC4],
    ['unencrypted', undefined, ''],
  ])('stops trying further ends once large %s object streams that are cut off have used the limit', async (_, fileEncryption, trailer) => {
    const data = deflateSync(Buffer.from('6 0 3'.padEnd(31 * 1024 * 1024)));
    const cut = streamOf(data.subarray(0, -5), '/Type /ObjStm /N 1 /First 4 /Filter /FlateDecode');
    const { bytes } = xrefStreamPdf(
      [
        ...base,
        ...[0, 1, 2, 3].flatMap((at): Body[] => {
          return [
            [10 + at, withLengthAt(40 + at, encrypted(10 + at, streamOf('abc'), fileEncryption)).body],
            [20 + at, withLengthAt(30, encrypted(20 + at, cut, fileEncryption)).body.replace('\nendstream', '\r\nendstream')],
          ];
        }),
      ],
      [0, 1, 2, 3].map((at): [number, number[]] => {
        return [20 + at, [40 + at]];
      }),
      trailer
    );

    // The cross-reference stream, then for each object stream a try and the read for what comes before the cut, and two further tries.
    expect(await decodesOf(bytes)).toBe(1 + 4 * 2 + 2);
  });

  // A document can hold 128 MiB of decoded data, so counting two of these object streams twice would leave objects out.
  it.each<
    [
      string,
      { encryption: Encryption; extra?: number; first: number; hasString?: boolean; loop?: boolean; named?: number; trailer: string },
    ]
  >([
    [
      'are encrypted and read before the streams that name a length in them',
      { encryption: rc4File, first: 3, trailer: ENCRYPT_TRAILER_RC4 },
    ],
    ['are encrypted and have their own lengths packed', { encryption: rc4File, extra: 0, first: 53, trailer: ENCRYPT_TRAILER_RC4 }],
    [
      'are encrypted and need lengths from each other that count the line end after the data',
      { encryption: rc4File, extra: 1, first: 53, loop: true, trailer: ENCRYPT_TRAILER_RC4 },
    ],
    ['are unencrypted', { encryption: undefined, first: 53, trailer: '' }],
    [
      'are unencrypted and have an encrypted string in their dictionaries',
      { encryption: undefined, first: 53, hasString: true, trailer: PLAIN_STREAMS_TRAILER },
    ],
    [
      'are unencrypted, have an encrypted string in their dictionaries and are read before any length in them',
      { encryption: undefined, first: 3, hasString: true, named: 113, trailer: PLAIN_STREAMS_TRAILER },
    ],
    ['are unencrypted and have their own lengths packed', { encryption: undefined, extra: 0, first: 53, trailer: '' }],
    [
      'are unencrypted and need lengths from each other that count the line end after the data',
      { encryption: undefined, extra: 1, first: 53, loop: true, trailer: '' },
    ],
    [
      'are unencrypted, have an encrypted string in their dictionaries and need lengths from each other',
      { encryption: undefined, extra: 0, first: 53, hasString: true, loop: true, trailer: PLAIN_STREAMS_TRAILER },
    ],
  ])(
    'lists every object of three object streams of 24 MiB that %s',
    async (_, { encryption: fileEncryption, extra, first, hasString, loop, named = 13, trailer }) => {
      // In a loop, the object stream that holds their lengths has its own in the first of them.
      const largeWith = (size: string) => {
        return [0, 1, 2].map((at) => {
          const values: [number, string][] = [
            [80 + at, '3'],
            ...(loop && !at ? [[73, size] as [number, string]] : []),
            [90 + at, `<< /K ${at} >>${' '.repeat(24 * 1024 * 1024)}`],
          ];
          const ids = values.map(([id]) => {
            return id;
          });

          const entries = hasString ? `/K ${encryptBody(first + at, 0, '(text)')}` : '';

          return { body: objectStream(first + at, values, fileEncryption, entries, 1), number: first + at, packed: ids };
        });
      };

      const lengthsOf = (streams: ReturnType<typeof largeWith>) => {
        return objectStream(
          60,
          streams.map(({ body }, at): [number, string] => {
            return [70 + at, String(dataOf(body).length + (extra ?? 0))];
          }),
          fileEncryption
        );
      };

      const sized = largeWith('0000');
      const size = paddedLength(lengthsOf(sized));
      const large = loop ? largeWith(size) : sized;
      const objects: Body[] = [
        ...base,
        ...large.map(({ body, number }, at): Body => {
          return [number, extra === undefined ? body : withLengthAt(70 + at, body).body];
        }),
        ...[0, 1, 2].map((at): Body => {
          return [named + at, withLengthAt(80 + at, encrypted(named + at, streamOf('abc'), fileEncryption)).body];
        }),
      ];
      const containers: [number, number[]][] = large.map(({ number, packed }) => {
        return [number, packed];
      });

      if (extra !== undefined) {
        const lengths = lengthsOf(large);

        objects.push([60, loop ? withLengthAt(73, lengths).body : lengths]);
        containers.push([60, [70, 71, 72]]);
      }

      const { packed, warnings } = await openedFrom(xrefStreamPdf(objects, containers, trailer).bytes);

      expect(packed).toHaveLength(
        large.flatMap((stream) => {
          return stream.packed;
        }).length + (extra === undefined ? 0 : 3)
      );
      expect(warnings).toEqual([]);
    }
  );

  // The string in the dictionary only decrypts for the number in the header, but both numbers have the same data.
  it.each([
    [5, 9],
    [9, 5],
  ])('decodes an unencrypted object stream once when objects %i and %i are the same one', async (header, other) => {
    const entries = `/K ${encryptBody(header, 0, '(text)')}`;
    const values: [number, string][] = [
      [6, '1'],
      [7, '2'],
    ];
    const container = objectStream(header, values, undefined, entries);
    const last: Body = [10, 'null'];
    const { bytes, offsets } = xrefStreamPdf([...base, [header, container], last], [[header, [6, 7]]], PLAIN_STREAMS_TRAILER);
    const file = Buffer.from(withOffsets(bytes, [other], offsets.get(header)!));

    // Object 7 is packed in the other number.
    file.writeUInt32BE(other, file.indexOf('stream\n', file.lastIndexOf('/Type /XRef')) + 7 + 7 * 7 + 1);

    const before = inspectionDecodeAttemptCount();
    const { document } = await openedFrom(new Uint8Array(file));
    const texts = document.objects.map((object) => {
      return [object.id, object.value.text];
    });

    expect(texts).toContainEqual(['6 0', '1']);
    expect(texts).toContainEqual(['7 0', '2']);
    // The cross-reference stream is the other one.
    expect(inspectionDecodeAttemptCount() - before).toBe(2);
  });

  it.each([
    ['a stream', ''],
    ['an object stream that packs nothing the file uses', '/Type /ObjStm /N 1 /First 4'],
  ])('keeps no decoded data after checking %s with an encrypted string in its dictionary', async (_, entries) => {
    const body = streamOf(deflateSync('9 0 1'), `/Filter /FlateDecode ${entries} /K ${encryptBody(5, 0, '(text)')}`);
    const inspector = new PdfInspector();

    await inspector.open(xrefStreamPdf([...base, [5, body]], [], PLAIN_STREAMS_TRAILER).bytes);
    const before = inspectionDecodeAttemptCount();

    inspector.readStream('5 0', 'decoded', 'check');
    inspector.readStream('5 0', 'decoded', 'check');
    expect(inspectionDecodeAttemptCount() - before).toBe(2);
  });

  /**
   * Object stream `number`, whose /Length in object `own` leaves out the carriage return that its data ends in. That is the last byte of
   * the checksum, which is the sum of the bytes and 1. The line end after it is another one, so a search for endstream finds all the data.
   */
  const withShortLength = (number: number, own: number, values: [number, string][], entries = '') => {
    const pairs: [number, string][] = [...values, [number + 1000, '1']];
    const sum = (body: string) => {
      return dataOf(body).at(-1)!;
    };

    const build = (filler: number[]) => {
      const last = pairs.at(-1)!;

      return objectStream(number, [...pairs.slice(0, -1), [last[0], `1 %${String.fromCharCode(...filler)}`]], undefined, entries, 1);
    };

    const missing = (13 - sum(build([65, 65, 65])) + 256) % 256;
    const body = build([65 + Math.min(missing, 100), 65 + Math.min(Math.max(missing - 100, 0), 100), 65 + Math.max(missing - 200, 0)]);

    expect(sum(body)).toBe(13);

    return {
      body: withLengthAt(own, body).body.replace('\nendstream', '\rendstream'),
      ids: pairs.map(([id]) => {
        return id;
      }),
      length: String(dataOf(body).length - 1),
    };
  };

  it.each(
    readOrders.flatMap(([order, numbers]) => {
      return [
        [order, 'unencrypted', numbers, ''],
        [order, 'encrypted', numbers, PLAIN_STREAMS_TRAILER],
      ] as const;
    })
  )('is used %s when the object stream has a length that is a byte short and %s strings', async (_order, _name, numbers, trailer) => {
    const { container: holder, number } = numbers;
    const stream = streamNaming(6, number, undefined);
    const container = withShortLength(holder, 9, [[6, stream.length]], trailer && `/K ${encryptBody(holder, 0, '(text)')}`);
    const objects: Body[] = [...base, [number, stream.body], [holder, container.body], [9, container.length]];
    const { data, packed } = await openedFrom(xrefStreamPdf(objects, [[holder, container.ids]], trailer).bytes);

    expect(data(number)).toBe(stream.data.toString('latin1'));
    // The objects are still read from the data that is listed, which is cut off.
    const note = expect.stringContaining('whose Flate data is cut off or damaged');

    expect(packed).toEqual([
      ['6 0', stream.length, [note]],
      [`${holder + 1000} 0`, '1', [note]],
    ]);
  });

  it('decodes an object stream that is cut off once when no longer data can follow it', async () => {
    const data = deflateSync(`6 0 7 2 1 (${'text'.repeat(20)})`, { level: 0 }).subarray(0, -10);
    const container = withLengthAt(9, encryptBody(5, 0, streamOf(data, '/Type /ObjStm /N 2 /First 8 /Filter /FlateDecode')));
    const { bytes } = xrefStreamPdf([...base, [5, container.body], [9, container.length]], [[5, [6, 7]]], ENCRYPT_TRAILER);

    // The cross-reference stream is the other one.
    expect(await decodesOf(bytes)).toBe(2);
  });

  it.each([5, 30])(
    'gives object stream %i its /Crypt parameters when those are packed in one with a length that is a byte short',
    async (number) => {
      const parameters = withShortLength(10, 9, [[20, '<< /Type /CryptFilterDecodeParms /Name /Identity >>']]);
      const body = objectStream(
        number,
        [
          [6, '1'],
          [7, '2'],
        ],
        undefined
      ).replace('/Filter /FlateDecode', '/Filter [/Crypt /FlateDecode] /DecodeParms [20 0 R null]');
      const objects: Body[] = [...base, [9, parameters.length], [10, parameters.body], [number, body]];
      const packing: [number, number[]][] = [
        [10, parameters.ids],
        [number, [6, 7]],
      ];
      const { packed } = await openedFrom(xrefStreamPdf(objects, packing, PLAIN_STREAMS_TRAILER).bytes);

      expect(packed).toContainEqual(['6 0', '1', []]);
      expect(packed).toContainEqual(['7 0', '2', []]);
    }
  );

  it('tries a longer copy when the document is close to its limit on decoded data', async () => {
    const padding = ' '.repeat(30 * 1024 * 1024);
    const large = [10, 11, 12, 13].map((number): Body => {
      return [number, objectStream(number, [[number + 10, `1${padding}`]], undefined, '', 1)];
    });
    const stream = streamNaming(30, 40, undefined);
    const short = withShortLength(14, 9, [[30, `${stream.length}${' '.repeat(6 * 1024 * 1024)}`]]);
    const objects: Body[] = [...base, [9, short.length], ...large, [14, short.body], [40, stream.body]];
    const packing = large.map(([number]): [number, number[]] => {
      return [number, [number + 10]];
    });
    const { data, packed, warnings } = await openedFrom(xrefStreamPdf(objects, [...packing, [14, short.ids]], '').bytes);

    expect(packed).toHaveLength(6);
    expect(warnings).toEqual([]);
    expect(data(40)).toBe(stream.data.toString('latin1'));
  });

  it.each([
    ['before', 3],
    ['after', 40],
  ])('tries a longer copy when the limit has no room for the object stream, with the stream read %s it', async (_, number) => {
    const large = [10, 11, 12, 13].map((holder): Body => {
      return [holder, objectStream(holder, [[holder + 10, `1${' '.repeat(30 * 1024 * 1024)}`]], undefined, '', 1)];
    });
    const stream = streamNaming(30, number, undefined);
    const short = withShortLength(14, 9, [[30, `${stream.length}${' '.repeat(9 * 1024 * 1024)}`]]);
    const objects: Body[] = [...base, [9, short.length], ...large, [14, short.body], [number, stream.body]];
    const packing = large.map(([holder]): [number, number[]] => {
      return [holder, [holder + 10]];
    });
    const { data, packed } = await openedFrom(xrefStreamPdf(objects, [...packing, [14, short.ids]], '').bytes);

    expect(packed).toHaveLength(4);
    expect(data(number)).toBe(stream.data.toString('latin1'));
  });

  it('tries a longer copy when an earlier one was only refused for the limit on decoded data', async () => {
    const large = [10, 11, 12, 13].map((number): Body => {
      return [number, objectStream(number, [[number + 10, `1${' '.repeat(30 * 1024 * 1024)}`]], undefined, '', 1)];
    });
    const [early, late] = [24, 27].map((number) => {
      return streamNaming(30, number, undefined);
    });
    const short = withShortLength(26, 31, [
      [30, `${late!.length}${' '.repeat(9 * 1024 * 1024)}`],
      [31, '99999'],
    ]);
    const objects: Body[] = [
      ...base,
      ...large,
      [24, early!.body],
      [26, short.body.replace('\rendstream', '\nendstream')],
      [27, late!.body],
    ];
    const packing = large.map(([number]): [number, number[]] => {
      return [number, [number + 10]];
    });
    const { data } = await openedFrom(xrefStreamPdf(objects, [...packing, [26, short.ids]], '').bytes);

    expect(data(27)).toBe(late!.data.toString('latin1'));
  });

  it('counts what a filter after Flate gives towards the limit for longer copies', async () => {
    // In ASCII85 data a z is four null bytes, and tabs count for nothing.
    const nulls = `${'z'.repeat(6 * 1024 * 1024)}~>`;
    const streams = [40, 41, 42, 43, 44].map((number) => {
      return streamNaming(number - 10, number, undefined);
    });
    const containers = streams.map(({ length }, at) => {
      const text = ascii85(Buffer.from(`${30 + at} 0 ${length} `, 'latin1')) + nulls;
      const sum = deflateSync(text, { level: 1 }).subarray(-2).readUInt16BE();
      const tabs = Array.from({ length: 256 }, (_, count) => {
        return ((sum + 9 * count) % 65_521) % 256;
      }).indexOf(13);
      const data = deflateSync('\t'.repeat(tabs) + text, { level: 1 });

      expect(data.at(-1)).toBe(13);

      return streamOf(data, '/Type /ObjStm /N 1 /First 5 /Filter [/FlateDecode /ASCII85Decode]').replace('\nendstream', '\rendstream');
    });
    const objects: Body[] = [...base];
    const packing: [number, number[]][] = [];

    for (const [at, body] of containers.entries()) {
      const { length } = body.match(/\/Length (?<length>\d+)/)!.groups!;

      objects.push(
        [10 + at, body.replace(/\/Length \d+/, `/Length ${20 + at} 0 R`)],
        [20 + at, String(Number(length) - 1)],
        [40 + at, streams[at]!.body]
      );
      packing.push([10 + at, [30 + at]]);
    }

    const before = inspectionDecodeAttemptCount();

    await openedFrom(xrefStreamPdf(objects, packing, '').bytes);
    // The cross-reference stream, then the data of each object stream, which is 24 MiB, and three longer copies.
    expect(inspectionDecodeAttemptCount() - before).toBe(1 + 5 + 3);
  });

  it('tries longer copies of object streams with a length that is a byte short up to 64 MiB', async () => {
    const streams = [40, 41, 42, 43].map((number) => {
      return streamNaming(number - 10, number, undefined);
    });
    const containers = streams.map((stream, at) => {
      return withShortLength(10 + at, 20 + at, [[30 + at, `${stream.length}${' '.repeat(24 * 1024 * 1024)}`]]);
    });
    const objects: Body[] = [
      ...base,
      ...containers.map(({ body }, at): Body => {
        return [10 + at, body];
      }),
      ...containers.map(({ length }, at): Body => {
        return [20 + at, length];
      }),
      ...streams.map(({ body }, at): Body => {
        return [40 + at, body];
      }),
    ];
    const packing = containers.map(({ ids }, at): [number, number[]] => {
      return [10 + at, ids];
    });
    const { bytes } = xrefStreamPdf(objects, packing, '');
    const before = inspectionDecodeAttemptCount();
    const { data, packed, warnings } = await openedFrom(bytes);

    expect(packed).toHaveLength(8);
    expect(warnings).toEqual([]);
    // The cross-reference stream, then the data of each object stream and three longer copies.
    expect(inspectionDecodeAttemptCount() - before).toBe(1 + 4 + 3);
    expect([40, 41, 42, 43].map(data)).toEqual([
      ...Array.from({ length: 3 }, () => {
        return 'before endstream after';
      }),
      'before ',
    ]);
  });

  it.each([
    ['before', 0],
    ['after', 5000],
  ])(
    'inflates no object stream again for the limit on decoded data, with the streams that need its lengths read %s it',
    async (_, from) => {
      // The first stream to be read needs the last object stream, which the limit has no room for.
      const numbers = [11, 12, 13, 14, 15, 16, 17, 10];
      const streams = numbers.map((number, at) => {
        return streamNaming(30 + at, from + number, undefined);
      });
      const containers = streams.map((stream, at) => {
        return withShortLength(3000 + at, 20 + at, [[30 + at, `${stream.length}${' '.repeat(24 * 1024 * 1024)}`]]);
      });
      const objects = [
        ...base,
        ...numbers.flatMap((number, at): Body[] => {
          return [
            [20 + at, containers[at]!.length],
            [from + number, streams[at]!.body],
            [3000 + at, containers[at]!.body],
          ];
        }),
      ].sort(([first], [second]) => {
        return first - second;
      });
      const packing = containers.map(({ ids }, at): [number, number[]] => {
        return [3000 + at, ids];
      });

      // The cross-reference stream, then the data of each object stream, that of the five the limit has room for, and three longer copies.
      expect(await decodesOf(xrefStreamPdf(objects, packing, '').bytes)).toBe(from ? 1 + 8 + 3 : 1 + 8 + 5 + 3);
    }
  );

  it('decodes an object stream once more at most when a filter after the cut-off data fails', async () => {
    const stream = streamNaming(30, 3, undefined);
    const cut = deflateSync('not Flate data').subarray(0, -5);
    const container = streamOf(cut, '/Type /ObjStm /N 1 /First 5 /Filter [/FlateDecode /FlateDecode]');
    const { bytes } = xrefStreamPdf([...base, [3, stream.body], [10, container]], [[10, [30]]], '');

    expect(await decodesOf(bytes)).toBe(1 + 1);
  });

  const hex = (data: Buffer) => {
    return data.toString('hex');
  };

  // Line ends count for nothing in this data, so what comes before endstream can only end in one place.
  it.each([
    ['ASCIIHexDecode', hex],
    ['AHx', hex],
    ['ASCII85Decode', ascii85],
    ['A85', ascii85],
  ])('tries one end for cut-off object streams under /%s that hold their own /Length', async (filter, encode) => {
    const stream = streamNaming(30, 3, undefined);
    // A stored block that says it has 255 bytes, with fewer than that.
    const cut = Buffer.concat([Buffer.from([0x78, 1, 1, 255, 0, 0, 255]), Buffer.from(`30 0 31 4 ${stream.length}  999 `, 'latin1')]);
    const container = streamOf(encode(cut), `/Type /ObjStm /N 2 /First 10 /Filter [/${filter} /FlateDecode]`);
    const body = withLengthAt(31, container).body.replace('\nendstream', '\r\nendstream');
    const later = streamNaming(30, 40, undefined);
    const { bytes } = xrefStreamPdf([...base, [3, stream.body], [10, body], [40, later.body]], [[10, [30, 31]]], '');

    // The cross-reference stream, a try, and the read for what comes before the cut.
    expect(await decodesOf(bytes)).toBe(1 + 2);
  });

  it('counts the stored data of a try towards the limit when it inflates to less', async () => {
    const stream = streamNaming(30, 3, undefined);
    const text = `30 0 ${stream.length} `;
    // One block with the text, then empty ones up to where the data is cut off.
    const cut = Buffer.concat([
      Buffer.from([0x78, 1, 0, text.length, 0, 255 - text.length, 255]),
      Buffer.from(text, 'latin1'),
      Buffer.alloc(33 * 1024 * 1024, Buffer.from([0, 0, 0, 255, 255])),
    ]);
    const container = withLengthAt(99, streamOf(cut, '/Type /ObjStm /N 1 /First 5 /Filter /FlateDecode')).body;
    const { bytes } = xrefStreamPdf([...base, [3, stream.body], [10, container.replace('\nendstream', '\r\nendstream')]], [[10, [30]]], '');

    // The cross-reference stream, two tries of the three possible ends, and the read for what comes before the cut.
    expect(await decodesOf(bytes)).toBe(1 + 2 + 1);
  });

  it('tries each end of a cut-off object stream that holds its own /Length once', async () => {
    const stream = streamNaming(30, 3, undefined);
    const whole = objectStream(
      10,
      [
        [30, stream.length],
        [31, '999'],
      ],
      undefined
    );
    const cut = streamOf(dataOf(whole).subarray(0, -5), whole.slice(3, whole.indexOf('/Length')));
    const body = withLengthAt(31, cut).body.replace('\nendstream', '\r\nendstream');
    const later = streamNaming(30, 40, undefined);
    const { bytes } = xrefStreamPdf([...base, [3, stream.body], [10, body], [40, later.body]], [[10, [30, 31]]], '');

    // The cross-reference stream, the three possible ends, and the read for what comes before the cut.
    expect(await decodesOf(bytes)).toBe(1 + 3 + 1);
  });

  /**
   * A file where objects 10 and up are one object stream with an encrypted string in its dictionary, each packing one of 100 and up.
   * With AES-256 the string decrypts for every number.
   */
  const sharedByNumbers = (count: number, container: { body: string }, others: Body[] = [], packing: [number, number[]][] = []) => {
    const numbers = Array.from({ length: count }, (_, at) => {
      return 10 + at;
    });
    const packed = numbers.map((number): [number, number[]] => {
      return [number, [number + 90]];
    });
    const { bytes, offsets } = xrefStreamPdf(
      [...base, [10, container.body], ...others],
      [...packed, ...packing],
      ENCRYPT_TRAILER_256.replace('/StmF /StdCF', '/StmF /Identity')
    );

    return withOffsets(bytes, numbers, offsets.get(10)!);
  };

  const encryptedString = `/K ${encryptBody(10, 0, '(text)', { algorithm: 'AES-256' })}`;

  it('reads the index of an unencrypted object stream once for all the numbers that share it', async () => {
    const build = (count: number) => {
      const index = '100 0 '.repeat(100_000);
      const data = deflateSync(Buffer.from(`${index}7 `, 'latin1'));

      return sharedByNumbers(count, {
        body: streamOf(data, `/Type /ObjStm /N 100000 /First ${index.length} /Filter /FlateDecode ${encryptedString}`),
      });
    };

    const ratio = await growth(40, build, (bytes) => {
      return new PdfInspector().open(bytes);
    });

    // Four times the numbers would take about four times as long if each read it.
    expect(ratio).toBeLessThan(2);
  });

  it('keeps the index of an object stream with an encrypted string in its dictionary for reads that are limited', () => {
    const index = '6 0 '.repeat(300_000);
    const body = streamOf(
      deflateSync(Buffer.from(`${index}7 `, 'latin1')),
      `/Type /ObjStm /N 300000 /First ${index.length} /Filter /FlateDecode ${encryptedString}`
    );
    const { bytes } = xrefStreamPdf([...base, [10, body]], [[10, [6]]], ENCRYPT_TRAILER_256.replace('/StmF /StdCF', '/StmF /Identity'));
    const parsed = new InspectionDocumentParser(new InspectionScanner(bytes), { lenient: true }).parse();
    const stream = parsed.getObject(PdfRef.of(10, 0)) as PdfStream;

    inspectionCompressedLocation(stream, 0, 6);
    // This ends the indexing of the document.
    inspectionClearObjectLocations();

    expect(Buffer.from(inspectionCompressedLocation(stream, 0, 6, 100).bytes).toString()).toBe('7');
  });

  it('tries a longer copy once for all the numbers that share an object stream', async () => {
    const large = withShortLength(10, 9, [[100, `<< /K 1 >>${' '.repeat(12 * 1024 * 1024)}`]], encryptedString);
    const stream = streamNaming(260, 290, undefined);
    const last = withShortLength(300, 8, [[260, stream.length]]);
    const others: Body[] = [
      [8, last.length],
      [9, large.length],
      [290, stream.body],
      [300, last.body],
    ];
    const { data } = await openedFrom(sharedByNumbers(8, large, others, [[300, last.ids]]));

    expect(data(290)).toBe(stream.data.toString('latin1'));
  });

  it('says that objects may be damaged when their object stream is cut off and has a string in its dictionary', async () => {
    const text = `6 0 7 2 1 (${'text'.repeat(20)})`;
    const cut = deflateSync(Buffer.from(text), { level: 0 }).subarray(0, -10);
    const body = streamOf(cut, `/Type /ObjStm /N 2 /First 8 /Filter /FlateDecode /K ${encryptBody(5, 0, '(text)')}`);
    const { packed } = await openedFrom(xrefStreamPdf([...base, [5, body]], [[5, [6, 7]]], PLAIN_STREAMS_TRAILER).bytes);

    expect(
      packed.map(([, , warnings]) => {
        return (warnings as string[]).filter((warning) => {
          return warning.includes('whose Flate data is cut off or damaged');
        }).length;
      })
    ).toEqual([1, 1]);
  });

  // Object 7 is packed in object stream 9, which is object stream 5 under another number, where the string doesn't decrypt.
  it.each([3, 6, 23])(
    'leaves out what an object stream with a /Crypt filter packs for a number it cannot be decrypted for when stream %i names a length in it',
    async (number) => {
      const container = objectStream(
        5,
        [
          [7, '3'],
          [8, '1'],
        ],
        undefined
      ).replace(
        '/Filter /FlateDecode',
        `/Filter [/Crypt /FlateDecode] /DecodeParms [<< /Name /Identity >> null] /K ${encryptBody(5, 0, '(text)')}`
      );
      const objects: Body[] = [...base, [number, withLengthAt(7, streamOf('abc')).body], [5, container], [10, 'null']];
      const { bytes, offsets } = xrefStreamPdf(objects, [[5, [7, 8]]], PLAIN_STREAMS_TRAILER);
      const file = Buffer.from(withOffsets(bytes, [9], offsets.get(5)!));

      file.writeUInt32BE(9, file.indexOf('stream\n', file.lastIndexOf('/Type /XRef')) + 7 + 7 * 7 + 1);
      const { data, packed, warnings } = await openedFrom(new Uint8Array(file));

      expect(packed).toEqual([['8 0', '1', []]]);
      expect(data(number)).toBe('abc');
      expect(warnings).toContain('Object stream 9 not found or invalid');
    }
  );

  it.each(
    ['StdCF', 'Identity'].flatMap((name) => {
      return [3, 23].flatMap((number) => {
        return ['', `/K ${encryptBody(5, 0, '(text)')}`].map((entry) => {
          return [name, number, entry] as const;
        });
      });
    })
  )('lists what an object stream with the crypt filter %s packs when stream %i names a length in it: %s', async (name, number, entry) => {
    const plain = objectStream(
      5,
      [
        [6, '3'],
        [7, '<< /K (packed) >>'],
      ],
      undefined
    );
    const container = (name === 'StdCF' ? encryptBody(5, 0, plain) : plain).replace(
      '/Filter /FlateDecode',
      `/Filter [/Crypt /FlateDecode] /DecodeParms [<< /Name /${name} >> null] ${entry}`
    );
    const objects: Body[] = [...base, [number, withLengthAt(6, streamOf('abc')).body], [5, container]];
    const { packed } = await openedFrom(xrefStreamPdf(objects, [[5, [6, 7]]], PLAIN_STREAMS_TRAILER).bytes);

    expect(
      packed.map(([id, text]) => {
        return [id, text];
      })
    ).toEqual(
      name === 'StdCF'
        ? []
        : [
            ['6 0', '3'],
            ['7 0', '<< /K (packed) >>'],
          ]
    );
  });

  it.each([
    [5, 8],
    [8, 5],
  ])(
    'lists what object stream %i packs when its /Crypt parameters are in object stream %i, which needs a length from it',
    async (at, other) => {
      const parameters = objectStream(other, [[20, '<< /Type /CryptFilterDecodeParms /Name /Identity >>']], undefined);
      const { body, length } = withLengthAt(22, parameters);
      const values: [number, string][] = [
        [22, length],
        [23, '<< /K (packed) >>'],
      ];
      const container = objectStream(at, values, undefined).replace(
        '/Filter /FlateDecode',
        '/Filter [/Crypt /FlateDecode] /DecodeParms [20 0 R null]'
      );
      const objects: Body[] = [...base, [at, container], [other, body]];
      const { packed } = await openedFrom(
        xrefStreamPdf(
          objects,
          [
            [at, [22, 23]],
            [other, [20]],
          ],
          PLAIN_STREAMS_TRAILER
        ).bytes
      );

      expect(
        packed.map(([id]) => {
          return id;
        })
      ).toEqual(['20 0', '22 0', '23 0']);
    }
  );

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

  // Each stream names a length in one of the object streams, which lead to one another.
  it.each([
    ['ends in a number', 'direct'],
    ['leads to no number', 'missing'],
  ])('follows a long chain of object streams that %s once', async (_, end) => {
    const parsedChain = (count: number) => {
      const numbers = Array.from({ length: count }, (__, at) => {
        return at;
      });
      const last = 50_000 + 2 * count - 1;
      const container = (at: number, own: number) => {
        const text = `${50_000 + 2 * at} 0 ${50_001 + 2 * at} 2 3 0000`;

        return withLengthAt(own, streamOf(text, '/Type /ObjStm /N 2 /First 16')).body;
      };

      const isFollowed = end === 'direct';
      const objects: Body[] = [
        ...base,
        ...numbers.map((at): Body => {
          return [10 + at, withLengthAt(50_000 + 2 * at, streamOf('abc')).body];
        }),
        // Half of them lead straight to the first of the others.
        ...numbers.map((at): Body => {
          const next = at < count / 2 ? count / 2 : at + 1;

          return [20_000 + at, container(at, at === count - 1 ? 40_000 : 50_001 + 2 * next)];
        }),
        ...(isFollowed ? [[40_000, '22'] as Body] : []),
        [last + 1, 'null'],
      ];
      const { bytes } = xrefStreamPdf(
        objects,
        numbers.map((at) => {
          return [20_000 + at, [50_000 + 2 * at, 50_001 + 2 * at]];
        })
      );

      return { count, parsed: new InspectionDocumentParser(new InspectionScanner(bytes), { lenient: true }).parse() };
    };

    expect(
      await growth(8000, parsedChain, ({ count, parsed }) => {
        for (let at = 0; at < count; at++) {
          parsed.getObject(PdfRef.of(10 + at, 0));
        }
      })
    ).toBeLessThan(LINEAR_GROWTH);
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
  it.each<[number, string, Encryption, string]>([
    [40, 'encrypted', { algorithm: 'AES-256' }, ENCRYPT_TRAILER_256],
    [55, 'encrypted', { algorithm: 'AES-256' }, ENCRYPT_TRAILER_256],
    [40, 'unencrypted with an encrypted string', undefined, PLAIN_STREAMS_TRAILER],
    [55, 'unencrypted with an encrypted string', undefined, PLAIN_STREAMS_TRAILER],
  ])(
    'lists the same objects whichever stream asks for a length first when others share the offset of object stream %i, which is %s',
    async (own, _name, fileEncryption, trailer) => {
      const numbers = Array.from({ length: 16 }, (_, index) => {
        return 40 + index;
      });
      const opened = async (first: number, lengthOf: (index: number, length: string) => string) => {
        const shared = objectStream(
          own,
          [
            [100, streamNaming(100, first, fileEncryption).length],
            [101, `<< /K 1 >>${' '.repeat(1024 * 1024)}`],
          ],
          fileEncryption,
          fileEncryption ? '' : `/K ${encryptBody(own, 0, '(text)')}`
        );
        const { bytes, offsets } = xrefStreamPdf(
          [
            ...base,
            [own, shared],
            ...numbers.map((_, index): Body => {
              const { body, length } = streamNaming(100, first + index, fileEncryption);

              return [first + index, body.replace('100 0 R', lengthOf(index, length))];
            }),
          ],
          numbers.map((number, index) => {
            return [number, [100 + 2 * index, 101 + 2 * index]];
          }),
          trailer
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
