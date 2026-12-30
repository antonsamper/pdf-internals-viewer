import { readFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';

import type { PdfDocumentInfo } from '../src/lib/pdf/types';

import {
  ENCRYPT_TRAILER,
  ENCRYPT_TRAILER_256,
  ENCRYPT_TRAILER_RC4,
  PLAIN_METADATA_TRAILER_256,
  PLAIN_STRINGS_TRAILER,
  encryptBody,
} from '../scripts/fixtures/encrypt-fixture.mjs';
import { classicPdf, xrefStreamPdf } from '../scripts/fixtures/pdf-fixtures.mjs';
import { PdfInspector } from '../src/lib/pdf/inspector';
import { documentIssues } from '../src/lib/pdf/issues';
import { recoveredTrailerNote } from '../src/lib/pdf/recovered-catalog';

const fixture = (algorithm: string, password: boolean) => {
  return new Uint8Array(readFileSync(`tests/fixtures/encryption/${algorithm}-${password ? 'password' : 'empty'}.pdf`));
};

describe.each(['RC4-40', 'RC4-128', 'AES-128', 'AES-256'])('%s encryption', (algorithm) => {
  it('automatically unlocks empty-password files and preserves original bytes and raw streams', async () => {
    const bytes = fixture(algorithm, false);
    const original = bytes.slice();
    const inspector = new PdfInspector();
    const document = await inspector.open(bytes);

    expect(document.encrypted).toBe(true);
    expect(document.locked).toBe(false);
    expect(document.pages).toHaveLength(1);
    const info = document.objects.find((object) => {
      return (
        object.value.type === 'dictionary' &&
        object.value.entries.some((entry) => {
          return entry.key === 'Title';
        })
      );
    })!;

    expect(
      info.value.type === 'dictionary' &&
        info.value.entries.find((entry) => {
          return entry.key === 'Title';
        })?.value
    ).toMatchObject({
      value: 'Encrypted fixture title',
    });
    const content = document.objects.find((object) => {
      return object.stream && inspector.readStream(object.id, 'decoded').text.includes('BT');
    })!;

    expect(content).toBeDefined();
    expect(content.stream?.range).toBeDefined();
    const range = content.stream!.range!;

    expect(inspector.readStream(content.id, 'raw').bytes).toEqual(bytes.slice(range.start, range.end));
    expect(inspector.readStream(content.id, 'raw').bytes).not.toEqual(inspector.readStream(content.id, 'decoded').bytes);
    expect(content.stream?.length).toBe(range.end - range.start);
    expect(bytes).toEqual(original);
  });

  it('keeps missing/wrong passwords locked and accepts user and owner passwords on retry', async () => {
    const bytes = fixture(algorithm, true);
    const original = bytes.slice();
    const inspector = new PdfInspector();

    for (const password of [undefined, 'wrong', 'secret', 'owner-secret', 'wrong']) {
      const document = await inspector.open(bytes, 'encrypted.pdf', password);
      const locked = password !== 'secret' && password !== 'owner-secret';

      expect(document.locked).toBe(locked);
      expect(document.encrypted).toBe(true);
      expect(document.pages).toHaveLength(locked ? 0 : 1);
      expect(document.objects.length > 0).toBe(!locked);
    }

    expect(bytes).toEqual(original);
  });
});

it('decrypts compressed objects and keeps their decoded provenance linked to encrypted source', async () => {
  const bytes = new Uint8Array(readFileSync('tests/fixtures/encryption/AES-128-compressed.pdf'));
  const inspector = new PdfInspector();
  const document = await inspector.open(bytes, 'compressed.pdf', 'secret');

  expect(document.locked).toBe(false);
  const compressed = document.objects.find((object) => {
    return object.provenance.type === 'decoded';
  })!;

  expect(compressed.value.text).toContain('Compressed secret');
  expect(compressed.source).toContain('Compressed secret');
  expect(compressed.provenance).toMatchObject({
    containerId: '7 0',
    containerRange: expect.any(Object),
    type: 'decoded',
  });
  const container = document.objects.find((object) => {
    return object.id === '7 0';
  })!;
  const range = container.stream!.range!;

  expect(inspector.readStream(container.id, 'raw').bytes).toEqual(bytes.slice(range.start, range.end));
  expect(inspector.readStream(container.id, 'decoded').text).toContain('Compressed secret');
});

it('lists a stream whose padding is damaged, with a warning', async () => {
  const bytes = fixture('AES-128', false);
  const inspector = new PdfInspector();
  const valid = await inspector.open(bytes);
  const content = valid.objects.find((object) => {
    return object.stream;
  })!;

  // Flip the byte feeding the final padding byte in CBC, making padding invalid.
  bytes[content.stream!.range!.end - 17] ^= 0x80;
  const damaged = await inspector.open(bytes);
  const record = damaged.objects.find((object) => {
    return object.id === content.id;
  });

  expect(damaged.warnings.join(' ')).not.toContain('Failed to decrypt object');
  expect(record?.warnings).toEqual([STREAM_PADDING]);
});

const STREAM_PADDING =
  "Encrypted stream padding invalid: the AES ciphertext doesn't end in valid padding, so the data may be cut off or damaged. All the decrypted blocks are kept.";

const truncatedWarning = (document: PdfDocumentInfo) => {
  return document.objects.flatMap((object) => {
    return object.warnings
      .filter((warning) => {
        return warning.startsWith('Encrypted stream data truncated:');
      })
      .map((warning) => {
        return { id: object.id, warning };
      });
  });
};

describe.each(['AES-128', 'AES-256'])('%s ciphertext that is not block-aligned', (algorithm) => {
  it('decrypts the whole blocks and warns on the stream that its encrypted data is truncated', async () => {
    const bytes = Buffer.from(fixture(algorithm, false));
    const marker = Buffer.from('/Length 80');
    const offset = bytes.indexOf(marker);

    expect(offset).toBeGreaterThan(0);
    // The stream data then takes in the end-of-line byte before endstream: a 16-byte IV and 65 bytes of ciphertext.
    bytes.set(Buffer.from('/Length 81'), offset);
    const original = Uint8Array.from(bytes);
    const intactInspector = new PdfInspector();
    const intact = await intactInspector.open(fixture(algorithm, false));
    const inspector = new PdfInspector();
    const document = await inspector.open(bytes);
    const content = document.objects.find((object) => {
      return object.stream;
    })!;

    expect(truncatedWarning(document)).toEqual([
      {
        id: content.id,
        warning:
          "Encrypted stream data truncated: the AES ciphertext isn't a whole number of 16-byte blocks, so its last 1 byte was left out and not decrypted. The blocks before them decrypt with valid padding, so the left-out bytes are probably extra data after the encrypted stream, such as an end-of-line that /Length counts.",
      },
    ]);
    expect(
      documentIssues(document).find((issue) => {
        return issue.objectId === content.id && issue.title === 'Encrypted stream data truncated';
      })?.severity
    ).toBe('warning');
    expect(inspector.readStream(content.id, 'decoded').text).toBe(intactInspector.readStream(content.id, 'decoded').text);
    expect(inspector.readStream(content.id, 'raw').bytes).toHaveLength(81);
    expect(truncatedWarning(intact)).toEqual([]);
    expect(Uint8Array.from(bytes)).toEqual(original);
  });

  it('says the decrypted stream is empty when the ciphertext has no whole block', async () => {
    const bytes = Buffer.from(fixture(algorithm, false));
    const offset = bytes.indexOf(Buffer.from('/Length 80'));

    expect(offset).toBeGreaterThan(0);
    bytes.set(Buffer.from('/Length 20'), offset);
    // End the stream after a 16-byte IV and 4 bytes of ciphertext. A comment covers the rest of the old data, so no
    // offset moves.
    const data = bytes.indexOf(Buffer.from('stream\n'), offset) + 7;

    bytes.set(Buffer.from('\nendstream\nendobj\n%'.padEnd(60, ' ')), data + 20);
    const inspector = new PdfInspector();
    const document = await inspector.open(bytes);
    const content = document.objects.find((object) => {
      return object.stream;
    })!;

    expect(truncatedWarning(document)).toEqual([
      {
        id: content.id,
        warning:
          "Encrypted stream data truncated: the AES ciphertext isn't a whole number of 16-byte blocks, so its last 4 bytes were left out and not decrypted. The decrypted stream is empty.",
      },
    ]);
    expect(inspector.readStream(content.id, 'decoded').byteLength).toBe(0);
  });

  it('gives no warning for a stream whose ciphertext fills its blocks', async () => {
    const document = await new PdfInspector().open(fixture(algorithm, true), 'encrypted.pdf', 'secret');

    expect(document.locked).toBe(false);
    expect(truncatedWarning(document)).toEqual([]);
  });
});

const oneString = (bytes: string) => {
  return `Encrypted string data truncated: the AES ciphertext of 1 string in this object isn't a whole number of 16-byte blocks, so its last ${bytes} left out and not decrypted.`;
};

/** Opens a file with the given body as object 3. `header` replaces the number and generation in the object's header. */
const openedWith = async (body: string, trailer: string, header = '3 0') => {
  const objects = [
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [] /Count 0 >>'],
    [3, body],
  ];
  const bytes = Buffer.from(classicPdf(objects, { trailer }).bytes);

  bytes.write(header, bytes.indexOf('3 0 obj'), 'latin1');

  const inspector = new PdfInspector();
  const document = await inspector.open(bytes);

  expect(document.locked).toBe(false);
  expect(document.recovered).toBe(false);

  return {
    document,
    inspector,
    record: document.objects.find((object) => {
      return object.id === '3 0';
    })!,
    warned: document.objects.flatMap((object) => {
      return object.warnings.map((warning) => {
        return [object.id, warning];
      });
    }),
  };
};

const hex = (text: string) => {
  return Buffer.from(text, 'latin1').toString('hex');
};

const streamOf = (data: string, entries = '') => {
  return `<< /Length ${data.length} ${entries} >>\nstream\n${data}\nendstream`;
};

describe.each([
  ['AES-128', ENCRYPT_TRAILER],
  ['AES-256', ENCRYPT_TRAILER_256],
])('%s stream that is cut off or too short', (algorithm, trailer) => {
  // 43 characters, so 64 bytes with the IV and the padding. The first two blocks hold 32 characters.
  const text = 'a longer stream that spans several blocks..';
  const twoBlocks = text.slice(0, 32);

  const encrypted = (body: string, options = {}) => {
    return encryptBody(3, 0, body, { algorithm, ...options });
  };

  const truncated = (bytes: string) => {
    return `Encrypted stream data truncated: the AES ciphertext isn't a whole number of 16-byte blocks, so its last ${bytes} left out and not decrypted.`;
  };

  it.each([
    [11, '5 bytes were'],
    [15, '1 byte was'],
  ])('shows the whole blocks of a stream with %i bytes cut off its end', async (cut, bytes) => {
    const { document, inspector, warned } = await openedWith(encrypted(streamOf(text), { extraStreamBytes: -cut }), trailer);

    expect(inspector.readStream('3 0', 'decoded').text).toBe(twoBlocks);
    expect(warned).toEqual([
      [
        '3 0',
        `${truncated(bytes)} The whole blocks don't end in valid padding, so the stream was probably cut off, or it was never encrypted.`,
      ],
    ]);
    expect(
      documentIssues(document).find((issue) => {
        return issue.objectId === '3 0';
      })?.title
    ).toBe('Encrypted stream data truncated');
  });

  it('shows the whole blocks of a stream cut off at the end of a block, and says its padding is invalid', async () => {
    const { inspector, warned } = await openedWith(encrypted(streamOf(text), { extraStreamBytes: -16 }), trailer);

    expect(inspector.readStream('3 0', 'decoded').text).toBe(twoBlocks);
    expect(warned).toEqual([['3 0', STREAM_PADDING]]);
  });

  it.each([-11, -16])(
    'says the decoded data is incomplete, and saves no file, with the end changed by %i bytes',
    async (extraStreamBytes) => {
      const { inspector } = await openedWith(encrypted(streamOf(text), { extraStreamBytes }), trailer);

      expect(inspector.readStream('3 0', 'decoded')).toMatchObject({
        incomplete: true,
        warning: "The stream's encrypted data is cut off or damaged, so some of its decoded data may be missing or wrong.",
      });
      expect(inspector.readStream('3 0', 'raw').warning).toBeUndefined();
      expect(inspector.readStream('3 0', 'decoded', 'download')).toMatchObject({
        bytes: new Uint8Array(),
        error: "The stream's encrypted data is cut off or damaged. No file was downloaded.",
      });

      const size = inspector.readStream('3 0', 'decoded', 'size');

      expect(size.error).toBe("The stream's encrypted data is cut off or damaged.");
      expect(size.byteLength).toBeUndefined();
    }
  );

  it.each([
    ['nothing', '', true],
    ['a line feed', '\n', true],
    ['a carriage return and a line feed', '\r\n', true],
    ['another byte', 'x', false],
  ])(
    'takes an initialisation vector followed by %s as incomplete unless it may be an empty stream, and saves no file',
    async (_, extra, empty) => {
      const { inspector, warned } = await openedWith(streamOf('x'.repeat(16) + extra), trailer);

      expect(inspector.readStream('3 0', 'decoded').incomplete).toBe(empty ? undefined : true);

      const reason = empty
        ? 'The stream has no encrypted data after its initialisation vector, so it may be cut off.'
        : "The stream's encrypted data is cut off or damaged.";

      expect(inspector.readStream('3 0', 'decoded', 'download').error).toBe(`${reason} No file was downloaded.`);
      expect(inspector.readStream('3 0', 'decoded', 'size').error).toBe(reason);
      expect(warned).toEqual([['3 0', expect.stringMatching(/^Encrypted stream data truncated: .* The decrypted stream is empty\.$/u)]]);
    }
  );

  it('gives an unsupported filter as the reason when a stream with invalid padding has one', async () => {
    const { inspector } = await openedWith(streamOf('x'.repeat(48), '/Filter /Crypt /DecodeParms << /Name /Other >>'), trailer);

    for (const purpose of ['preview', 'download', 'size'] as const) {
      expect(inspector.readStream('3 0', 'decoded', purpose).error).toBe(
        'Decoded inspection does not support /Crypt. Raw stream bytes remain available.'
      );
    }
  });

  const surelyDamaged = "The stream's encrypted data is cut off or damaged, so some of its decoded data may be missing or wrong.";
  const maybeDamaged = "The stream's encrypted data may be cut off or damaged.";

  // Only decoding Flate data shows whether it's whole despite the damage.
  it.each<[string, string, true | undefined]>([
    ['/LZWDecode', surelyDamaged, true],
    ['[/LZWDecode /FlateDecode]', maybeDamaged, undefined],
    ['[/FlateDecode /LZWDecode]', maybeDamaged, undefined],
  ])('finds cut-off encrypted data in a check when the filter %s is not supported', async (filter, error, incomplete) => {
    const check = async (extraStreamBytes: number) => {
      const body = encrypted(streamOf(text, `/Filter ${filter}`), { extraStreamBytes });

      return (await openedWith(body, trailer)).inspector.readStream('3 0', 'decoded', 'check');
    };

    const cut = await check(-11);

    expect([cut.error, cut.incomplete]).toEqual([error, incomplete]);

    const whole = await check(0);

    expect(whole.error).toBe('Decoded inspection does not support /LZWDecode. Raw stream bytes remain available.');
    expect(whole.incomplete).toBeUndefined();
  });

  describe('with whole Flate data and other bytes after it, which leave no valid padding', () => {
    const cryptParms = '<< /Name /StdCF >>';
    const readers = async (data: string, entries: string) => {
      const body = encrypted(streamOf(data, entries), { extraStreamBytes: -16 });
      const { inspector } = await openedWith(body, trailer);

      return (purpose: 'check' | 'preview') => {
        const { byteLength, error, incomplete, warning } = inspector.readStream('3 0', 'decoded', purpose);

        return { byteLength, error, incomplete, warning };
      };
    };

    it('finds nothing wrong in a check through a chain with a /Crypt filter', async () => {
      const hex = `${deflateSync(text).toString('hex')}>`;
      const data = `${Buffer.from(hex).toString('hex')}>${' '.repeat(40)}`;
      const read = await readers(data, `/Filter [/AHx /AHx /Fl /Crypt] /DecodeParms [null null null ${cryptParms}]`);
      const whole = { byteLength: text.length, error: undefined, incomplete: undefined, warning: undefined };

      expect(read('check')).toEqual(whole);
      expect(read('preview')).toEqual(whole);
    });

    it.each([
      ['a filter given by a reference', '/Filter 1 0 R'],
      ['a crypt filter the inspector does not support', '/Filter [/Crypt] /DecodeParms [<< /Name /Other >>]'],
    ])('does not call it damaged in a check of a stream with %s', async (_, entries) => {
      const read = await readers(`${deflateSync(text).toString('latin1')}${' '.repeat(40)}`, entries);

      expect(read('check')).toEqual({ byteLength: undefined, error: maybeDamaged, incomplete: undefined, warning: undefined });
    });

    it('does not call it damaged in a check that stops at the size limit', async () => {
      const data = `${deflateSync(Buffer.alloc(33 * 1024 * 1024, 32)).toString('latin1')}${' '.repeat(40)}`;
      const read = await readers(data, `/Filter [/FlateDecode /Crypt] /DecodeParms [null ${cryptParms}]`);

      expect(read('check')).toEqual({ byteLength: undefined, error: maybeDamaged, incomplete: undefined, warning: undefined });
      expect(read('preview').error).toContain('exceeds the 32 MiB inspection limit');
    });
  });

  it.each(['\n', '\r\n'])('finds nothing wrong in a check of a stream with only the end-of-line %j', async (data) => {
    const { inspector } = await openedWith(streamOf(data, '/Filter /FlateDecode'), trailer);
    const { byteLength, error, incomplete } = inspector.readStream('3 0', 'decoded', 'check');

    expect([byteLength, error, incomplete]).toEqual([0, undefined, undefined]);
  });

  it('takes a stream with extra bytes after its padding as whole', async () => {
    const { inspector } = await openedWith(encrypted(streamOf(text), { extraStreamBytes: 3 }), trailer);
    const decoded = inspector.readStream('3 0', 'decoded');

    expect(decoded.text).toBe(text);
    expect(decoded.incomplete).toBeUndefined();
    expect(decoded.warning).toBeUndefined();
    expect(inspector.readStream('3 0', 'decoded', 'download')).toMatchObject({ byteLength: text.length });
  });

  it.each([
    [0, []],
    [1, [`${truncated('1 byte was')} The decrypted stream is empty.`]],
    [15, [`${truncated('15 bytes were')} The decrypted stream is empty.`]],
    [
      16,
      [
        'Encrypted stream data truncated: the stream has a 16-byte AES initialisation vector and no ciphertext after it. The decrypted stream is empty.',
      ],
    ],
  ])('lists a stream of %i bytes as empty, and decrypts its dictionary', async (length, warnings) => {
    const body = streamOf('x'.repeat(length), `/S ${encrypted('(secret)')}`);
    const { inspector, record, warned } = await openedWith(body, trailer);

    expect(record.stream?.length).toBe(length);
    expect(record.value.text).toContain(`/S <${hex('secret')}>`);
    expect(inspector.readStream('3 0', 'decoded')).toMatchObject({ byteLength: 0 });
    expect(inspector.readStream('3 0', 'raw').byteLength).toBe(length);
    expect(
      warned.map(([, warning]) => {
        return warning;
      })
    ).toEqual(warnings);
  });

  it.each(['3 1', '4 0'])('takes invalid padding for a wrong key when the header says %s, unless the key is the same', async (header) => {
    // An AES-128 key depends on the object's number and generation. An AES-256 key doesn't.
    const { inspector, record } = await openedWith(encrypted(streamOf(text), { extraStreamBytes: -11 }), trailer, header);

    expect(record !== undefined).toBe(algorithm === 'AES-256');
    expect(inspector.readStream('3 0', 'decoded').text === twoBlocks).toBe(algorithm === 'AES-256');
  });

  it('finds a page encrypted with the generation in its header through the page tree', async () => {
    const page = encryptBody(3, 1, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 9 9] /Contents 4 0 R /LastModified (today) >>', {
      algorithm,
    });
    const bytes = Buffer.from(
      classicPdf(
        [
          [1, '<< /Type /Catalog /Pages 2 0 R >>'],
          [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
          [3, page],
          [4, encryptBody(4, 0, streamOf(text), { algorithm, extraStreamBytes: -11 })],
        ],
        { trailer }
      ).bytes
    );

    bytes.write('3 1', bytes.indexOf('3 0 obj'), 'latin1');
    const inspector = new PdfInspector();
    const document = await inspector.open(bytes);

    expect(document.pages).toHaveLength(1);
    expect(inspector.readStream('4 0', 'decoded').text).toBe(twoBlocks);
  });

  it('takes a Flate stream that decodes as whole, whatever its padding', async () => {
    const data = deflateSync(Buffer.from(text.repeat(3))).toString('latin1');
    // Extra bytes fill a block after the padding, so the last block has none.
    const body = encrypted(streamOf(data, '/Filter /FlateDecode'), { extraStreamBytes: 16 });
    const { inspector, warned } = await openedWith(body, trailer);
    const decoded = inspector.readStream('3 0', 'decoded');

    expect(warned).toEqual([['3 0', STREAM_PADDING]]);
    expect(decoded.text).toBe(text.repeat(3));
    expect(decoded.incomplete).toBeUndefined();
    expect(inspector.readStream('3 0', 'decoded', 'download')).toMatchObject({ byteLength: text.length * 3 });
  });

  it('decodes a cut-off Flate stream as far as its data goes, as incomplete', async () => {
    const lines = Array.from({ length: 12 }, (_, i) => {
      return `line ${i * 7919}\n`;
    }).join('');
    const data = deflateSync(lines).toString('latin1');
    const { inspector } = await openedWith(encrypted(streamOf(data, '/Filter /FlateDecode'), { extraStreamBytes: -21 }), trailer);
    const decoded = inspector.readStream('3 0', 'decoded');

    expect(decoded).toMatchObject({
      incomplete: true,
      warning: "The stream's encrypted data is cut off or damaged, so some of its decoded data may be missing or wrong.",
    });
    expect(decoded.text.length).toBeGreaterThan(0);
    expect(lines.startsWith(decoded.text)).toBe(true);
    expect(inspector.readStream('3 0', 'decoded', 'download').error).toBe(
      "The stream's encrypted data is cut off or damaged. No file was downloaded."
    );
  });

  /** Objects 7 onwards, packed in an object stream whose encrypted data `change` edits. */
  const packedObjects = async (values: string[], change: (data: Buffer) => Buffer) => {
    let offset = 0;
    const index = values
      .map((value, i) => {
        const pair = `${7 + i} ${offset} `;

        offset += value.length;

        return pair;
      })
      .join('');
    const body = encrypted(streamOf(index + values.join(''), `/Type /ObjStm /N ${values.length} /First ${index.length}`));
    const at = body.indexOf('stream\n') + 7;
    const data = change(Buffer.from(body.slice(at, body.lastIndexOf('\nendstream')), 'latin1')).toString('latin1');
    const objects = [
      [1, '<< /Type /Catalog /Pages 2 0 R >>'],
      [2, '<< /Type /Pages /Kids [] /Count 0 >>'],
      [3, streamOf(data, `/Type /ObjStm /N ${values.length} /First ${index.length}`)],
    ];
    const numbers = values.map((_, i) => {
      return 7 + i;
    });
    const document = await new PdfInspector().open(xrefStreamPdf(objects, [[3, numbers]], trailer).bytes);

    return values.map((_, i) => {
      return document.objects.find((object) => {
        return object.id === `${7 + i} 0`;
      });
    });
  };

  const packedWarnings = async (...input: Parameters<typeof packedObjects>) => {
    const objects = await packedObjects(...input);

    return objects.map((object) => {
      return object?.warnings;
    });
  };

  const mayBeDamaged = 'Packed object may be damaged: it is in object stream 3 0, whose encrypted data is cut off or damaged.';

  const inDoubt =
    'Packed object may be cut off or damaged: it reaches the last 32 bytes of object stream 3 0, whose encrypted data is cut off or damaged.';

  it.each([
    ['number', '1'.repeat(40)],
    ['reference', '12 0 R'.padStart(33)],
  ])('warns on the packed object that runs into the cut, when it was a %s', async (_, last) => {
    // The first object ends 48 characters in, at the end of a block. The cut leaves 32 characters of the second.
    const first = `(${'a'.repeat(36)})\n`;
    const warnings = await packedWarnings([first, last], (data) => {
      return data.subarray(0, -16);
    });

    expect(warnings).toEqual([[mayBeDamaged], [inDoubt]]);
  });

  it('warns on each packed object that a damaged block can have changed', async () => {
    const string = (letter: string, length: number) => {
      return `(${letter.repeat(length)})\n`;
    };

    const warnings = await packedWarnings([string('a', 40), string('b', 25), string('c', 5)], (data) => {
      // A changed bit garbles its own block, the last but one, which is inside the second string, and flips a bit of the padding.
      data[data.length - 17] ^= 0x80;

      return data;
    });

    expect(warnings).toEqual([[mayBeDamaged], [inDoubt], [inDoubt]]);
  });

  it.each([
    ['number', '12345678'],
    ['reference', '12 0 R  '],
  ])('warns on a packed %s that crosses into the damaged block', async (_, value) => {
    // The second object starts 59 characters in, and the last 32 of the 96 decrypted bytes start at 64.
    const warnings = await packedWarnings([`(${'a'.repeat(47)})\n`, `${value}${' '.repeat(18)}`], (data) => {
      data[data.length - 32] ^= 0x01;
      data[data.length - 17] ^= 0x80;

      return data;
    });

    expect(warnings[1]).toEqual([inDoubt]);
  });

  it('warns on a packed reference that ends just before the damaged block', async () => {
    // The R is the last of the 64 bytes before the damage, which turns the space after it into another character.
    const warnings = await packedWarnings([`(${'a'.repeat(46)})\n`, `12 0 R${' '.repeat(20)}`], (data) => {
      data[data.length - 32] ^= 0x01;
      data[data.length - 17] ^= 0x80;

      return data;
    });

    expect(warnings[1]).toEqual([inDoubt]);
  });

  it('gives a whole number before a long string the weaker warning, and a string cut off inside whitespace the stronger one', async () => {
    const whole = await packedWarnings(['5\n', `(${'b'.repeat(200)})\n`], (data) => {
      return data.subarray(0, -16);
    });
    const spaces = await packedWarnings([`(abc${' '.repeat(80)}${'x'.repeat(40)})`], (data) => {
      return data.subarray(0, -64);
    });

    expect(whole).toEqual([[mayBeDamaged], [inDoubt]]);
    expect(spaces).toEqual([[inDoubt]]);
  });

  it.each([
    ['dictionary', `<< /A 1 /B (${'b'.repeat(20)}) /C ${'9'.repeat(60)} >>`, 'Unterminated dictionary at EOF'],
    // The index and the first object take 33 characters, so the cut leaves 80, up to the space after the key.
    ['dictionary cut after a key', `<< /A (${'b'.repeat(35)}) /C ${'9'.repeat(20)} >>`, 'Missing value for key C'],
    ['array', `[1 (${'b'.repeat(20)}) ${'9'.repeat(60)}]`, 'Unterminated array at EOF'],
  ])('warns on a packed %s that loses its end', async (_, last, error) => {
    const warnings = await packedWarnings([`(${'a'.repeat(21)})\n`, last], (data) => {
      return data.subarray(0, -32);
    });

    expect(warnings).toEqual([[mayBeDamaged], [inDoubt, error]]);
  });

  it('gives a packed dictionary that a damaged block makes malformed the stronger warning, but not a malformed one before it', async () => {
    const warnings = await packedWarnings(['<< /A >>\n', `(${'a'.repeat(60)})\n`, `<< ${'/K 1 '.repeat(12)}>>`], (data) => {
      data[data.length - 17] ^= 0x80;

      return data;
    });

    expect(warnings[0]).toEqual([mayBeDamaged, 'Missing value for key A']);
    expect(warnings[1]).toEqual([mayBeDamaged]);
    expect(warnings[2]).toContain(inDoubt);
    expect(warnings[2]).toHaveLength(2);
  });

  it.each([
    [
      'a changed byte before the cut',
      3,
      (data: Buffer) => {
        data[200] ^= 0x01;

        return data.subarray(0, -16);
      },
    ],
    [
      'a lost byte',
      1,
      (data: Buffer) => {
        return Buffer.concat([data.subarray(0, 100), data.subarray(101)]);
      },
    ],
  ])('warns on every packed object when %s changes one far from the end', async (_, changed, change) => {
    const strings = [...'abcdefghij'].map((letter) => {
      return `(${letter.repeat(40)})\n`;
    });

    const whole = await packedObjects(strings, (data) => {
      return data;
    });
    const damaged = await packedObjects(strings, change);

    expect(damaged[changed]?.value).not.toEqual(whole[changed]?.value);
    expect(damaged[changed]?.warnings).toContain(mayBeDamaged);

    for (const object of whole) {
      expect(object?.warnings).toEqual([]);
    }

    // An object that no longer parses at all isn't listed.
    for (const { warnings } of damaged.filter((object) => {
      return object !== undefined;
    })) {
      expect(warnings[0]).toMatch(/^Packed object may be (?:cut off or )?damaged: /u);
    }
  });

  it('keeps an earlier copy of a packed object when a cut-off object stream turns up in a rebuild', async () => {
    const body = encrypted(streamOf(`7 0 (${'new'.repeat(20)})`, '/Type /ObjStm /N 1 /First 4'), { extraStreamBytes: -16 });
    const objects = [
      [1, '<< /Type /Catalog /Pages 2 0 R >>'],
      [2, '<< /Type /Pages /Kids [] /Count 0 >>'],
      [7, '<< /Older true >>'],
      [3, body],
    ];
    const document = await new PdfInspector().open(damaged(classicPdf(objects, { trailer }).bytes));
    const record = (id: string) => {
      return document.objects.find((object) => {
        return object.id === id;
      });
    };

    expect(document.recovered).toBe(true);
    expect(record('3 0')?.warnings).toEqual([STREAM_PADDING]);
    expect(record('7 0')?.value.text).toContain('/Older true');
    expect(document.warnings).toContain(
      'Recovered structure: the objects stored in object stream 3 0 obj are missing, because it could not be read while the cross-references were rebuilt.'
    );
  });
});

describe.each([
  ['AES-128', ENCRYPT_TRAILER],
  ['AES-256', ENCRYPT_TRAILER_256],
])('%s string ciphertext that is not block-aligned', (algorithm, trailer) => {
  const encrypted = (body: string, options = {}) => {
    return encryptBody(3, 0, body, { algorithm, ...options });
  };

  const opened = (body: string, encryption = trailer) => {
    return openedWith(body, encryption);
  };

  it.each([
    ['in a dictionary', '<< /S (secret) >>'],
    ['in an array', '[1 (secret)]'],
    ['in nested arrays and dictionaries', '<< /A [1 << /D [(secret)] >>] >>'],
    ['on its own', '(secret)'],
  ])('warns on the object that holds a string %s, and still decrypts its whole blocks', async (_, body) => {
    const intact = await opened(encrypted(body));
    const { record, warned } = await opened(encrypted(body, { extraStringBytes: 3 }));

    expect(intact.record.value.text).toContain('736563726574');
    expect(intact.warned).toEqual([]);
    expect(record.value).toEqual(intact.record.value);
    expect(warned).toEqual([['3 0', oneString('3 bytes were')]]);
  });

  it('counts the strings that lost bytes, and leaves out the whole ones', async () => {
    const short = encrypted('[(one) (two)]', { extraStringBytes: 1 });
    const { warned } = await opened(`<< /Short ${short} /Whole ${encrypted('(three)')} >>`);

    expect(warned).toEqual([
      [
        '3 0',
        "Encrypted string data truncated: the AES ciphertext of 2 strings in this object isn't a whole number of 16-byte blocks, so the 2 bytes after their whole blocks were left out and not decrypted.",
      ],
    ]);
  });

  it('warns when the ciphertext has no whole block', async () => {
    const { record, warned } = await opened(`<< /S <${'11'.repeat(20)}> >>`);

    expect(record.value.text).toContain('/S <>');
    expect(warned).toEqual([['3 0', `${oneString('4 bytes were')} The decrypted string is empty.`]]);
  });

  // 41 characters, so 64 bytes with the IV and the padding. The first two blocks hold 32 characters.
  const LONG = '(a longer secret that spans several blocks)';
  const TWO_BLOCKS = hex('a longer secret that spans sever');

  it.each([
    [11, '5 bytes were'],
    [15, '1 byte was'],
  ])('shows the whole blocks of a string with %i bytes cut off its end', async (cut, bytes) => {
    const short = encrypted(LONG, { extraStringBytes: -cut });
    const { document, record, warned } = await opened(`<< /S [${short}] /Other ${encrypted('(other)')} >>`);

    expect(record.value.text).toContain(`<${TWO_BLOCKS}>`);
    expect(record.value.text).toContain(`/Other <${hex('other')}>`);
    expect(warned).toEqual([
      ['3 0', `${oneString(bytes)} The whole blocks don't end in valid padding, so the string was probably cut off.`],
    ]);
    expect(
      documentIssues(document).find((issue) => {
        return issue.objectId === '3 0';
      })?.title
    ).toBe('Encrypted string data truncated');
  });

  it('shows the whole blocks of a string cut off at the end of a block, and says its padding is invalid', async () => {
    const { record, warned } = await opened(encrypted(`<< /S ${LONG} >>`, { extraStringBytes: -16 }));

    expect(record.value.text).toContain(`/S <${TWO_BLOCKS}>`);
    expect(warned).toEqual([
      [
        '3 0',
        "Encrypted string padding invalid: the AES ciphertext of 1 string in this object doesn't end in valid padding, so the data may be cut off or damaged. All the decrypted blocks are shown.",
      ],
    ]);
  });

  it.each([
    ['is 5, but the bytes before it are not', `${'a'.repeat(31)}\u0005`],
    ['is 16, but the bytes before it are not', `${'a'.repeat(31)}\u0010`],
    ['is 0, in a string of zeros', '\0'.repeat(32)],
  ])('shows all the blocks of a string whose last byte %s, and says its padding is invalid', async (_, text) => {
    // The text fills its blocks, so the 16 bytes cut off are the whole padding block.
    const { record, warned } = await opened(encrypted(`<< /S (${text}) >>`, { extraStringBytes: -16 }));

    expect(record.value.text).toContain(`/S <${hex(text)}>`);
    expect(warned).toEqual([['3 0', expect.stringMatching(/^Encrypted string padding invalid: the AES ciphertext of 1 string /)]]);
  });

  it('removes a whole block of valid padding without a warning', async () => {
    const { record, warned } = await opened(encrypted('<< /S (sixteen letters!) >>'));

    expect(record.value.text).toContain(`/S <${hex('sixteen letters!')}>`);
    expect(warned).toEqual([]);
  });

  it.each([
    ['()', '()'],
    ['<>', '<>'],
  ])('shows an empty string stored as %s without a warning', async (stored, shown) => {
    const { record, warned } = await opened(`<< /S ${stored} /Other ${encrypted('(other)')} >>`);

    expect(record.value.text).toContain(`/S ${shown}`);
    expect(record.value.text).toContain(`/Other <${hex('other')}>`);
    expect(warned).toEqual([]);
  });

  it.each([
    [1, '1 byte was'],
    [15, '15 bytes were'],
  ])('shows a string of %i bytes as empty, with a warning', async (length, bytes) => {
    const { record, warned } = await opened(`<< /S <${'11'.repeat(length)}> /Other ${encrypted('(other)')} >>`);

    expect(record.value.text).toContain('/S <>');
    expect(record.value.text).toContain(`/Other <${hex('other')}>`);
    expect(warned).toEqual([['3 0', `${oneString(bytes)} The decrypted string is empty.`]]);
  });

  it('warns that a string with only an initialisation vector is empty', async () => {
    const vector = `<${'11'.repeat(16)}>`;
    const one = await opened(`<< /S ${vector} /Other ${encrypted('(other)')} >>`);
    const several = await opened(`[${vector} ${vector} <11>]`);

    expect(one.record.value.text).toContain('/S <>');
    expect(one.record.value.text).toContain(`/Other <${hex('other')}>`);
    expect(one.warned).toEqual([
      [
        '3 0',
        'Encrypted string data truncated: 1 string in this object has a 16-byte AES initialisation vector and no ciphertext after it. The decrypted string is empty.',
      ],
    ]);
    expect(several.warned).toEqual([
      ['3 0', `${oneString('1 byte was')} The decrypted string is empty.`],
      [
        '3 0',
        'Encrypted string data truncated: 2 strings in this object have a 16-byte AES initialisation vector and no ciphertext after it. The decrypted strings are empty.',
      ],
    ]);
  });

  it('counts the empty and cut-off strings among several', async () => {
    const { warned } = await opened(`[<11> <1111> ${encrypted(LONG, { extraStringBytes: -11 })}]`);

    expect(warned).toEqual([
      [
        '3 0',
        "Encrypted string data truncated: the AES ciphertext of 3 strings in this object isn't a whole number of 16-byte blocks, so the 8 bytes after their whole blocks were left out and not decrypted. The whole blocks of 1 of them don't end in valid padding, so the data was probably cut off. 2 of the decrypted strings are empty.",
      ],
    ]);
  });

  it.each(['3 1', '4 0'])('takes invalid padding for a wrong key when the header says %s, unless the key is the same', async (header) => {
    // An AES-128 key depends on the object's number and generation. An AES-256 key doesn't.
    const body = encrypted(LONG, { extraStringBytes: -11 });
    const { record } = await openedWith(body, trailer, header);

    expect(record?.value.text).toBe(algorithm === 'AES-256' ? `<${TWO_BLOCKS}>` : undefined);
  });

  it("keeps a stream's own bytes apart from those of the strings in its dictionary", async () => {
    const body = '<< /Length 0 /S (secret) >>\nstream\ncontent\nendstream';
    const strings = await opened(encrypted(body, { extraStringBytes: 3 }));
    const data = await opened(encrypted(body, { extraStreamBytes: 5 }));
    const both = await opened(encrypted(body, { extraStreamBytes: 5, extraStringBytes: 3 }));

    expect(strings.warned).toEqual([['3 0', oneString('3 bytes were')]]);
    expect(data.warned).toEqual([['3 0', expect.stringMatching(/^Encrypted stream data truncated:.+ last 5 bytes were/)]]);
    expect(both.warned).toEqual([data.warned[0], strings.warned[0]]);
    expect(both.inspector.readStream('3 0', 'decoded').text).toBe('content');
  });

  it('gives no warning for strings that are not encrypted', async () => {
    const { record, warned } = await opened(`<< /S <${'11'.repeat(20)}> >>`, PLAIN_STRINGS_TRAILER);

    expect(record.value.text).toContain('11'.repeat(20));
    expect(warned).toEqual([]);
  });
});

describe.each([
  ['RC4-128', ENCRYPT_TRAILER_RC4],
  ['AES-128', ENCRYPT_TRAILER],
  ['AES-256', ENCRYPT_TRAILER_256],
])('%s signature /Contents', (algorithm, trailer) => {
  const stored = `3082${'00'.repeat(62)}`;

  const opened = (body: string) => {
    return openedWith(encryptBody(3, 0, body, { algorithm }), trailer);
  };

  it.each([
    ['with a /Type', '/Type /Sig /ByteRange [0 1 2 3]'],
    ['without a /ByteRange', '/Type /Sig'],
    ['without a /Type', '/ByteRange [0 1 2 3]'],
    ['that is a timestamp', '/Type /DocTimeStamp /ByteRange [0 1 2 3]'],
  ])('is shown as stored in a signature %s, and its other strings are decrypted', async (_, entries) => {
    const signature = `<< ${entries} /Contents <${stored}> /Reason (why) >>`;
    const indirect = await opened(signature);
    const direct = await opened(`<< /FT /Sig /T (field) /V ${signature} >>`);

    for (const { record, warned } of [indirect, direct]) {
      expect(record.value.text).toContain(`/Contents <${stored}>`);
      expect(record.value.text).toContain(`/Reason <${hex('why')}>`);
      expect(warned).toEqual([]);
    }

    expect(direct.record.value.text).toContain(`/T <${hex('field')}>`);
  });

  it.each([
    '/Type /Annot /Subtype /Text',
    '/Type /Annot /Subtype /Text /ByteRange [0 1 2 3]',
    '/Subtype /Text',
    '/Subtype /Text /Rect [0 0 9 9] /ByteRange [0 1 2 3]',
    '/Type /Annot /Subtype /Widget /FT /Sig',
    '/Subtype /Widget /FT /Sig',
  ])('is decrypted in a dictionary with %s', async (entries) => {
    const { record, warned } = await opened(`<< ${entries} /Contents (note) >>`);

    expect(record.value.text).toContain(`/Contents <${hex('note')}>`);
    expect(warned).toEqual([]);
  });
});

it.each(['3 0 R', '3 1 R'])('shows an encryption dictionary named as %s as stored', async (reference) => {
  const [, dictionary, id] = /^\/Encrypt (<<.*>>) (\/ID.*)$/.exec(ENCRYPT_TRAILER)!;
  const owner = /\/O <(\w+)>/.exec(dictionary)![1];
  const { record, warned } = await openedWith(dictionary, `/Encrypt ${reference} ${id}`);

  expect(record.value.text).toContain(`/O <${owner}>`);
  expect(warned).toEqual([]);
});

it('gives no string warning in an object stream, where only the stream is encrypted', async () => {
  const document = await new PdfInspector().open(compressedFixture('AES-128-compressed.pdf'), 'compressed.pdf', 'secret');

  // 17 bytes, so this would leave one over if it were ciphertext.
  expect(message(document)).toBe('Compressed secret');
  expect(
    document.objects.flatMap((object) => {
      return object.warnings;
    })
  ).toEqual([]);
});

it('accepts signed as well as unsigned R6 permission bits', async () => {
  const bytes = Buffer.from(fixture('AES-256', true));
  const marker = Buffer.from('/P 4294967292');
  const offset = bytes.indexOf(marker);

  expect(offset).toBeGreaterThan(0);
  bytes.set(Buffer.from('/P -000000004'), offset);
  const document = await new PdfInspector().open(bytes, 'signed.pdf', 'secret');

  expect(document.locked).toBe(false);
  expect(document.pages).toHaveLength(1);
});

it('distinguishes unusable encryption metadata from a missing password', async () => {
  const bytes = Buffer.from(fixture('AES-128', true));
  const offset = bytes.indexOf(Buffer.from('/ID'));

  expect(offset).toBeGreaterThan(0);
  bytes.set(Buffer.from('/XX'), offset);
  const document = await new PdfInspector().open(bytes);

  expect(document.locked).toBe(true);
  expect(document.encryptionError).toContain('invalid or unsupported');
  expect(document.objects).toHaveLength(0);
});

it('gives the encryption dictionary its exact original range after another document was opened', async () => {
  const inspector = new PdfInspector();

  await inspector.open(new Uint8Array(readFileSync('public/samples/minimal.pdf')));
  const bytes = fixture('AES-128', false);
  const document = await inspector.open(bytes);
  const encrypt = document.objects.find((object) => {
    return (
      object.value.type === 'dictionary' &&
      object.value.entries.some((entry) => {
        return entry.key === 'Filter' && entry.value.text === '/Standard';
      })
    );
  });

  expect(encrypt?.provenance.type).toBe('file');
  const { end, start } = (encrypt!.provenance as { range: { end: number; start: number } }).range;
  const text = new TextDecoder('latin1').decode(bytes.subarray(start, end));

  expect(text.startsWith(`${encrypt!.objectNumber} ${encrypt!.generation} obj`)).toBe(true);
  expect(text.endsWith('endobj')).toBe(true);
});

/** The file with its startxref pointing past the end, so the parser rebuilds the cross-references by scanning. */
const damaged = (bytes: Uint8Array, edit?: (text: string) => string) => {
  const text = Buffer.from(bytes).toString('latin1');
  const end = text.lastIndexOf('startxref');

  return new Uint8Array(Buffer.from(`${edit ? edit(text.slice(0, end)) : text.slice(0, end)}startxref\n999999\n%%EOF\n`, 'latin1'));
};

const values = (document: PdfDocumentInfo) => {
  return document.objects.map((object) => {
    return [object.id, object.value.text];
  });
};

const title = (document: PdfDocumentInfo) => {
  for (const object of document.objects) {
    if (object.value.type !== 'dictionary') {
      continue;
    }

    const entry = object.value.entries.find((item) => {
      return item.key === 'Title';
    });

    if (entry) {
      return entry.value.type === 'string' ? entry.value.value : undefined;
    }
  }

  return undefined;
};

const compressedFixture = (name: string) => {
  return new Uint8Array(readFileSync(`tests/fixtures/encryption/${name}`));
};

/** The /Message string stored in the fixtures' object stream. */
const message = (document: PdfDocumentInfo) => {
  for (const object of document.objects) {
    const entry =
      object.value.type === 'dictionary'
        ? object.value.entries.find((item) => {
            return item.key === 'Message';
          })
        : undefined;

    if (entry) {
      return entry.value.type === 'string' ? entry.value.value : undefined;
    }
  }

  return undefined;
};

const trailerKeys = (document: PdfDocumentInfo) => {
  return document.trailer.type === 'dictionary'
    ? document.trailer.entries.map((entry) => {
        return entry.key;
      })
    : [];
};

describe('encrypted files with damaged cross-references', () => {
  it.each(['RC4-40', 'RC4-128', 'AES-128', 'AES-256'])('decrypts a damaged %s file as it does the intact one', async (algorithm) => {
    const intact = await new PdfInspector().open(fixture(algorithm, false));
    const bytes = damaged(fixture(algorithm, false));
    const original = bytes.slice();
    const document = await new PdfInspector().open(bytes);

    expect(document.recovered).toBe(true);
    expect(document.encrypted).toBe(true);
    expect(document.locked).toBe(false);
    expect(document.pages).toEqual(intact.pages);
    expect(values(document)).toEqual(values(intact));
    expect(title(document)).toBe('Encrypted fixture title');
    expect(trailerKeys(document)).toEqual(expect.arrayContaining(['Encrypt', 'ID', 'Info']));
    expect(bytes).toEqual(original);
  });

  it.each(['RC4-40', 'AES-256'])('asks for the password of a damaged %s file', async (algorithm) => {
    const bytes = damaged(fixture(algorithm, true));
    const inspector = new PdfInspector();

    for (const password of [undefined, 'wrong', 'secret', 'owner-secret']) {
      const document = await inspector.open(bytes, 'encrypted.pdf', password);
      const locked = password !== 'secret' && password !== 'owner-secret';

      expect(document.recovered).toBe(true);
      expect(document.locked).toBe(locked);
      expect(document.pages).toHaveLength(locked ? 0 : 1);
    }
  });

  it('takes the encryption details from an earlier trailer when the last trailer with a /Root lacks them', async () => {
    const bytes = damaged(fixture('AES-128', false), (text) => {
      return `${text}trailer\n<< /Size 8 /Root 99 0 R >>\n`;
    });
    const document = await new PdfInspector().open(bytes);

    expect(document.recoveredCatalog).toMatchObject({ rejected: { root: '99 0' }, source: 'trailer' });
    expect(document.locked).toBe(false);
    expect(title(document)).toBe('Encrypted fixture title');
  });

  it('takes the encryption details from the last trailer with a /Root when the catalogue comes from a scan', async () => {
    const bytes = damaged(fixture('AES-128', false), (text) => {
      return text.replace('/Root 1 0 R', '/Root 99 0 R');
    });
    const document = await new PdfInspector().open(bytes);

    expect(document.recoveredCatalog).toMatchObject({ source: 'scan' });
    expect(document.catalogId).toBe('1 0');
    expect(document.locked).toBe(false);
    expect(title(document)).toBe('Encrypted fixture title');
  });

  it('takes a key the chosen trailer lacks from the newest trailer that has it', async () => {
    const bytes = damaged(fixture('AES-128', false), (text) => {
      return `${text.replace('/Root 1 0 R', '/Root 99 0 R')}trailer\n<< /Size 8 >>\n`;
    });
    const document = await new PdfInspector().open(bytes);

    expect(document.recoveredCatalog).toMatchObject({ source: 'scan' });
    expect(document.locked).toBe(false);
    expect(title(document)).toBe('Encrypted fixture title');
  });

  it('decrypts the object streams of a damaged encrypted file', async () => {
    const intact = await new PdfInspector().open(compressedFixture('AES-128-compressed.pdf'), 'compressed.pdf', 'secret');
    const bytes = damaged(compressedFixture('AES-128-compressed.pdf'));
    const original = bytes.slice();
    const locked = await new PdfInspector().open(bytes);
    const document = await new PdfInspector().open(bytes, 'compressed.pdf', 'secret');

    expect(locked.locked).toBe(true);
    expect(locked.warnings.join('\n')).not.toContain('Recovered structure: the objects stored in');
    expect(document.recoveredCatalog).toEqual({ source: 'trailer', trailer: { kind: 'stream', offset: expect.any(Number) } });
    expect(document.recoveredTrailer?.keys).toEqual(
      ['Encrypt', 'ID'].map((key) => {
        return { key, kind: 'stream', offset: document.recoveredCatalog?.trailer?.offset };
      })
    );
    expect(recoveredTrailerNote(document.recoveredCatalog, document.recoveredTrailer, document.catalogId)).toContain(
      `/Encrypt and /ID come from the cross-reference stream at offset ${document.recoveredCatalog?.trailer?.offset}.`
    );
    expect(document.locked).toBe(false);
    expect(values(document)).toEqual(values(intact));
    expect(message(document)).toBe('Compressed secret');
    expect(document.warnings).toContain(
      'Recovered structure: the objects stored in object stream 7 0 obj were read by decrypting it. PDFium rebuilds the cross-references before it decrypts the file, so it does not read them.'
    );
    expect(document.warnings.join('\n')).not.toContain('are missing');
    expect(document.warnings.join('\n')).not.toContain('Recovered catalogue');
    expect(bytes).toEqual(original);
  });

  it('opens a damaged encrypted file whose catalogue and page tree are in an object stream with that catalogue', async () => {
    const intact = await new PdfInspector().open(compressedFixture('AES-128-compressed-catalog.pdf'), 'compressed.pdf', 'secret');
    const bytes = damaged(compressedFixture('AES-128-compressed-catalog.pdf'));
    const document = await new PdfInspector().open(bytes, 'compressed.pdf', 'secret');

    expect(intact.catalogId).toBe('8 0');
    expect(document.catalogId).toBe('8 0');
    expect(document.recoveredCatalog).toEqual({
      encryptedRoot: 'unusable',
      source: 'trailer',
      trailer: { kind: 'stream', offset: expect.any(Number) },
    });
    expect(recoveredTrailerNote(document.recoveredCatalog, document.recoveredTrailer, document.catalogId)).toContain(
      `/Root is 8 0 obj, the object whose number the cross-reference stream at offset ${document.recoveredCatalog?.trailer?.offset} names.`
    );
    expect(document.pages).toEqual(intact.pages);
    expect(values(document)).toEqual(values(intact));
    expect(message(document)).toBe('Compressed secret');
    expect(document.warnings).toContain(
      'Recovered catalogue: The catalogue or its page tree is in an encrypted object stream. The inspector reads 8 0 obj after decrypting the stream. PDFium rebuilds the cross-references before it decrypts the file, so it does not open such a file.'
    );
  });

  it('opens a damaged encrypted file whose page tree is in an object stream with the trailer catalogue', async () => {
    const bytes = damaged(compressedFixture('AES-128-compressed-catalog.pdf'), (text) => {
      return text.replace('/Root 8 0 R', '/Root 1 0 R').replace('/Pages 2 0 R', '/Pages 9 0 R');
    });
    const document = await new PdfInspector().open(bytes, 'compressed.pdf', 'secret');

    expect(document.catalogId).toBe('1 0');
    expect(document.recoveredCatalog).toEqual({
      encryptedRoot: 'unusable',
      source: 'trailer',
      trailer: { kind: 'stream', offset: expect.any(Number) },
    });
    expect(document.pages).toHaveLength(1);
    expect(document.warnings).toContain(
      'Recovered catalogue: The catalogue or its page tree is in an encrypted object stream. The inspector reads 1 0 obj after decrypting the stream. PDFium rebuilds the cross-references before it decrypts the file, so it does not open such a file.'
    );
  });

  it('says PDFium reads another copy of a page tree the inspector reads from an encrypted object stream', async () => {
    const bytes = damaged(compressedFixture('AES-128-compressed-catalog.pdf'), (text) => {
      return text
        .replace('/Root 8 0 R', '/Root 1 0 R')
        .replace('/Pages 2 0 R', '/Pages 9 0 R')
        .replace('1 0 obj', '9 0 obj\n<< /Type /Pages /Kids [] /Count 0 >>\nendobj\n1 0 obj');
    });
    const document = await new PdfInspector().open(bytes, 'compressed.pdf', 'secret');

    expect(document.catalogId).toBe('1 0');
    expect(document.recoveredCatalog).toMatchObject({ encryptedRoot: 'other', source: 'trailer' });
    expect(document.pages).toHaveLength(1);
    expect(document.warnings).toContain(
      'Recovered catalogue: The catalogue or its page tree is in an encrypted object stream. The inspector reads 1 0 obj after decrypting the stream. PDFium rebuilds the cross-references before it decrypts the file, so it reads another copy.'
    );
  });

  it('still rejects a missing trailer catalogue in a locked damaged file when an earlier trailer names a usable one', async () => {
    const bytes = damaged(compressedFixture('AES-128-compressed-catalog.pdf'), (text) => {
      return `${text}trailer\n<< /Size 12 /Root 99 0 R >>\n`;
    });
    const document = await new PdfInspector().open(bytes);

    expect(document.locked).toBe(true);
    expect(document.catalogId).toBe('1 0');
    expect(document.recoveredCatalog).toMatchObject({ rejected: { count: 2, root: '99 0' }, source: 'trailer' });
  });

  it('asks for the password of a damaged file whose only catalogue is in an encrypted object stream', async () => {
    const bytes = damaged(compressedFixture('AES-128-compressed-catalog.pdf'), (text) => {
      return text
        .replaceAll('/Root 1 0 R', '/Root 8 0 R')
        .replace('/Type /Catalog', '/Type /Catalox')
        .replace('/Type /Pages', '/Type /Pagesx');
    });
    const inspector = new PdfInspector();

    for (const password of [undefined, 'wrong', 'secret']) {
      const document = await inspector.open(bytes, 'compressed.pdf', password);
      const locked = password !== 'secret';

      expect(document.locked).toBe(locked);
      expect(document.catalogId).toBe('8 0');
      expect(recoveredTrailerNote(document.recoveredCatalog, document.recoveredTrailer, document.catalogId)).toContain(
        `/Root is 8 0 obj, the object whose number the cross-reference stream at offset ${document.recoveredCatalog?.trailer?.offset} names.`
      );
      expect(document.pages).toHaveLength(locked ? 0 : 1);
      expect(document.warnings.join('\n')).not.toContain('are missing');
    }
  });

  it('says objects are missing when a damaged encrypted file has an object stream that does not decrypt', async () => {
    const source = compressedFixture('AES-128-compressed.pdf');
    const text = Buffer.from(source).toString('latin1');
    // A byte of the encrypted object stream's data, after its 16-byte AES initialisation vector.
    const at = text.indexOf('stream', text.indexOf('7 0 obj')) + 'stream\n'.length + 20;
    const corrupt = source.slice();

    corrupt[at] = corrupt[at]! ^ 0xff;
    const document = await new PdfInspector().open(damaged(corrupt), 'compressed.pdf', 'secret');

    expect(document.locked).toBe(false);
    expect(document.pages).toHaveLength(1);
    expect(document.warnings).toContain(
      'Recovered structure: the objects stored in object stream 7 0 obj are missing, because it could not be read while the cross-references were rebuilt.'
    );
  });

  it('says why a damaged encrypted file without /ID stays locked', async () => {
    const bytes = damaged(fixture('AES-128', false), (text) => {
      return text.replace('/ID', '/XX');
    });
    const document = await new PdfInspector().open(bytes);

    expect(document.recovered).toBe(true);
    expect(document.locked).toBe(true);
    expect(document.encryptionError).toContain('invalid or unsupported');
    expect(document.warnings).toContain('Encrypted PDF missing /ID in trailer');
  });
});

const namedFixture = (name: string) => {
  return new Uint8Array(readFileSync(`tests/fixtures/encryption/${name}.pdf`));
};

describe('AES-256 passwords that SASLprep changes', () => {
  // The files are keyed on the prepared password "pass word" (owner "ownersecret"), as SASLprep makes it.
  const typed = 'pass\u00a0word';
  const typedOwner = 'owner\u00adsecret';

  it.each(['AES-256-saslprep', 'AES-256-R5-saslprep'])('unlocks %s with the password as the writer was given it', async (name) => {
    const bytes = namedFixture(name);
    const original = bytes.slice();
    const inspector = new PdfInspector();

    for (const [password, unlocks, prepared] of [
      [typed, true, true],
      [typedOwner, true, true],
      ['pass word', true, false],
      ['pass\u00a0words', false, false],
      [undefined, false, false],
    ] as const) {
      const document = await inspector.open(bytes, 'encrypted.pdf', password);

      expect(document.locked).toBe(!unlocks);
      expect(document.pages).toHaveLength(unlocks ? 1 : 0);
      expect(document.preparedPassword).toBe(prepared ? 'saslprep' : undefined);
      expect(title(document)).toBe(unlocks ? 'Encrypted fixture title' : undefined);
    }

    expect(bytes).toEqual(original);
  });

  it('unlocks a file whose writer skipped SASLprep with the password as typed', async () => {
    const bytes = namedFixture('AES-256-unprepared');
    const unlocked = await new PdfInspector().open(bytes, 'encrypted.pdf', typed);
    const prepared = await new PdfInspector().open(bytes, 'encrypted.pdf', 'pass word');

    expect(unlocked.locked).toBe(false);
    expect(unlocked.preparedPassword).toBeUndefined();
    expect(prepared.locked).toBe(true);
  });

  it('unlocks a damaged file with the password as the writer was given it', async () => {
    const intact = await new PdfInspector().open(namedFixture('AES-256-saslprep'), 'encrypted.pdf', typed);
    const document = await new PdfInspector().open(damaged(namedFixture('AES-256-saslprep')), 'encrypted.pdf', typed);

    expect(document.recovered).toBe(true);
    expect(document.locked).toBe(false);
    expect(document.preparedPassword).toBe('saslprep');
    expect(values(document)).toEqual(values(intact));
  });

  it.each(['RC4-40', 'RC4-128', 'AES-128', 'AES-256'])('prepares the password of a %s file only for AES-256', async (algorithm) => {
    // SASLprep removes the soft hyphen, leaving "secret".
    const document = await new PdfInspector().open(fixture(algorithm, true), 'encrypted.pdf', 'sec\u00adret');

    expect(document.locked).toBe(algorithm !== 'AES-256');
    expect(document.preparedPassword).toBe(algorithm === 'AES-256' ? 'saslprep' : undefined);
  });
});

describe('accented passwords for revisions 2 to 4', () => {
  // The Latin-1 files are keyed on the Latin-1 bytes of "café" (owner "propriétaire"), the UTF-8 file on their UTF-8 bytes.
  const typed = 'café';
  const typedOwner = 'propriétaire';

  it.each(['RC4-40-latin1', 'RC4-128-latin1', 'AES-128-latin1', 'AES-128-utf8'])('unlocks %s with the password as typed', async (name) => {
    const bytes = namedFixture(name);
    const original = bytes.slice();
    const inspector = new PdfInspector();

    for (const [password, unlocks] of [
      [typed, true],
      [typedOwner, true],
      ['cafe', false],
      ['cafés', false],
      [undefined, false],
    ] as const) {
      const document = await inspector.open(bytes, 'encrypted.pdf', password);

      expect(document.locked).toBe(!unlocks);
      expect(document.pages).toHaveLength(unlocks ? 1 : 0);
      expect(document.preparedPassword).toBeUndefined();
      expect(title(document)).toBe(unlocks ? 'Encrypted fixture title' : undefined);
    }

    expect(bytes).toEqual(original);
  });

  it.each(['RC4-40-latin1', 'RC4-128-latin1', 'AES-128-latin1', 'AES-128-utf8'])(
    'unlocks %s with a password whose accents are decomposed',
    async (name) => {
      const inspector = new PdfInspector();

      for (const [password, unlocks] of [
        [typed.normalize('NFD'), true],
        [typedOwner.normalize('NFD'), true],
        ['cafe\u0300', false],
        // Neither a combining mark with no composed letter nor one beside a character above U+00FF leaves a Latin-1 form.
        ['cafx\u0301', false],
        ['cafe\u0301€', false],
        // NFKC would turn the fullwidth letters into "caf".
        ['\uff43\uff41\uff46e\u0301', false],
      ] as const) {
        const document = await inspector.open(namedFixture(name), 'encrypted.pdf', password);

        expect(document.locked).toBe(!unlocks);
        expect(document.pages).toHaveLength(unlocks ? 1 : 0);
        expect(document.preparedPassword).toBe(unlocks ? 'nfc' : undefined);
        expect(title(document)).toBe(unlocks ? 'Encrypted fixture title' : undefined);
      }
    }
  );

  it('unlocks a damaged file with a decomposed password', async () => {
    const intact = await new PdfInspector().open(namedFixture('AES-128-latin1'), 'encrypted.pdf', typed);
    const document = await new PdfInspector().open(damaged(namedFixture('AES-128-latin1')), 'encrypted.pdf', typed.normalize('NFD'));

    expect(document.recovered).toBe(true);
    expect(document.locked).toBe(false);
    expect(document.preparedPassword).toBe('nfc');
    expect(values(document)).toEqual(values(intact));
  });

  it('unlocks a damaged file keyed on the Latin-1 bytes', async () => {
    const intact = await new PdfInspector().open(namedFixture('AES-128-latin1'), 'encrypted.pdf', typed);
    const document = await new PdfInspector().open(damaged(namedFixture('AES-128-latin1')), 'encrypted.pdf', typed);

    expect(document.recovered).toBe(true);
    expect(document.locked).toBe(false);
    expect(values(document)).toEqual(values(intact));
  });

  it.each(['пароль', 'café€', 'café😀'])('keeps a file locked for %s, which has characters Latin-1 lacks', async (password) => {
    const document = await new PdfInspector().open(namedFixture('AES-128-latin1'), 'encrypted.pdf', password);

    expect(document.locked).toBe(true);
  });
});

const withBrokenXref = (file: Uint8Array) => {
  const bytes = Buffer.from(file);

  bytes.write('999', bytes.lastIndexOf('startxref') + 10, 'latin1');

  return bytes;
};

describe.each([
  ['RC4-128', ENCRYPT_TRAILER_RC4],
  ['AES-128', ENCRYPT_TRAILER],
  ['AES-256', ENCRYPT_TRAILER_256],
])('%s stream with a crypt filter of its own', (algorithm, trailer) => {
  const text = 'stored as it is, though the file is encrypted';
  const secret = encryptBody(3, 0, '(secret)', { algorithm });

  it.each([
    ['named /Identity', '/Filter [/Crypt] /DecodeParms [<< /Type /CryptFilterDecodeParms /Name /Identity >>]'],
    ['named /Identity without arrays', '/Filter /Crypt /DecodeParms << /Name /Identity >>'],
    ['with no /Name', '/Filter [/Crypt] /DecodeParms [<< /Type /CryptFilterDecodeParms >>]'],
    ['with a null /Name', '/Filter /Crypt /DecodeParms << /Name null >>'],
    ['with null parameters', '/Filter [/Crypt] /DecodeParms [null]'],
    ['with no parameters', '/Filter /Crypt'],
  ])('shows a stream as stored for a filter %s, and decrypts its dictionary', async (_, entries) => {
    const { inspector, record, warned } = await openedWith(streamOf(text, `${entries} /S ${secret}`), trailer);
    const decoded = inspector.readStream('3 0', 'decoded');

    expect(decoded).toMatchObject({ byteLength: text.length, text });
    expect(decoded.warning).toBeUndefined();
    expect(inspector.readStream('3 0', 'raw').text).toBe(text);
    expect(inspector.readStream('3 0', 'decoded', 'download').byteLength).toBe(text.length);
    expect(record.value.text).toContain(`/S <${hex('secret')}>`);
    expect(
      warned.filter(([, warning]) => {
        return warning.startsWith('Encrypted');
      })
    ).toEqual([]);
  });

  it('applies the filters after /Crypt with their own parameters', async () => {
    const data = deflateSync(text).toString('latin1');
    const parms = '[<< /Name /Identity >> << /Predictor 1 >>]';
    const { inspector } = await openedWith(streamOf(data, `/Filter [/Crypt /FlateDecode] /DecodeParms ${parms}`), trailer);

    expect(inspector.readStream('3 0', 'decoded').text).toBe(text);
  });

  it("decrypts a stream that names the file's own stream filter", async () => {
    const body = encryptBody(3, 0, streamOf(text, '/Filter /Crypt /DecodeParms << /Name /StdCF >>'), { algorithm });
    const { inspector } = await openedWith(body, trailer);

    expect(inspector.readStream('3 0', 'decoded').text).toBe(text);
  });

  it('takes the name from a parameter dictionary that is not in an array when /Crypt comes last', async () => {
    const data = Buffer.from(text).toString('hex');
    const entries = '/Filter [/ASCIIHexDecode /Crypt] /DecodeParms << /Name /StdCF >>';
    const { inspector } = await openedWith(encryptBody(3, 0, streamOf(data, entries), { algorithm }), trailer);

    expect(inspector.readStream('3 0', 'decoded').text).toBe(text);
  });

  const unsupported = {
    error: 'Decoded inspection does not support /Crypt. Raw stream bytes remain available.',
    text: '',
  };

  it.each([
    ['parameters behind two references', '/Filter /Crypt /DecodeParms 9 0 R'],
    ['parameters in an array behind two references', '/Filter [/Crypt] /DecodeParms [9 0 R]'],
    ['a /Name behind two references', '/Filter /Crypt /DecodeParms << /Name 11 0 R >>'],
    ['missing parameters', '/Filter /Crypt /DecodeParms 90 0 R'],
    ['parameters that lead back to the stream', '/Filter /Crypt /DecodeParms 3 0 R'],
    ['parameters under another generation', '/Filter /Crypt /DecodeParms 10 1 R'],
    ['malformed parameters', '/Filter /Crypt /DecodeParms 13 0 R'],
    ['parameters that are not a dictionary', '/Filter /Crypt /DecodeParms /StdCF'],
    ['a /Name that is not a name', '/Filter /Crypt /DecodeParms << /Name (StdCF) >>'],
    ['too few parameters', '/Filter [/ASCIIHexDecode /Crypt] /DecodeParms [<< /Name /StdCF >>]'],
    ['/Identity and then another crypt filter', '/Filter [/Crypt /Crypt] /DecodeParms [<< /Name /Identity >> << /Name /StdCF >>]'],
    ['another crypt filter and then /Identity', '/Filter [/Crypt /Crypt] /DecodeParms [<< /Name /StdCF >> << /Name /Identity >>]'],
  ])('does not show the ciphertext of a stream with %s as its data', async (_, entries) => {
    const objects = [
      [1, '<< /Type /Catalog /Pages 2 0 R >>'],
      [2, '<< /Type /Pages /Kids [] /Count 0 >>'],
      [3, encryptBody(3, 0, streamOf(text, entries), { algorithm })],
      [9, '10 0 R'],
      [10, '<< /Name /StdCF >>'],
      [11, '12 0 R'],
      [12, '/StdCF'],
      [13, '<< /Type /CryptFilterDecodeParms ) /Name /StdCF >>'],
    ];
    const inspector = new PdfInspector();

    await inspector.open(classicPdf(objects, { trailer }).bytes);

    expect(inspector.readStream('3 0', 'decoded')).toMatchObject(unsupported);
    expect(inspector.readStream('3 0', 'decoded', 'download').error).toBe(unsupported.error);
  });

  it('does not show ciphertext when the crypt parameters are packed in a long chain of object streams', async () => {
    // Each object stream holds the parameters of the one before it, and only the last has its own.
    const count = 12;
    const streams = Array.from({ length: count }, (_, i) => {
      const parms = i === count - 1 ? '<< /Name /StdCF >>' : `${i + 31} 0 R`;
      const entries = `/Type /ObjStm /N 1 /First 5 /Filter /Crypt /DecodeParms ${parms}`;

      return [i + 4, encryptBody(i + 4, 0, streamOf(`${i + 30} 0 << /Name /StdCF >>`, entries), { algorithm })] as const;
    });
    const objects = [
      [1, '<< /Type /Catalog /Pages 2 0 R >>'],
      [2, '<< /Type /Pages /Kids [] /Count 0 >>'],
      [3, encryptBody(3, 0, streamOf(text, '/Filter /Crypt /DecodeParms 30 0 R'), { algorithm })],
      ...streams,
    ];
    const packed = streams.map(([number], i) => {
      return [number, [i + 30]];
    });
    const inspector = new PdfInspector();

    await inspector.open(xrefStreamPdf(objects, packed, trailer).bytes);

    expect(inspector.readStream('3 0', 'decoded')).toMatchObject(unsupported);

    for (const [i, [number]] of streams.entries()) {
      const { error, text: shown } = inspector.readStream(`${number} 0`, 'decoded');

      expect(error ? shown : shown.trim()).toBe(error ? '' : `${i + 30} 0 << /Name /StdCF >>`);
    }
  });

  it('does not take a stream as stored when its parameters are packed in a cut-off object stream', async () => {
    const data = deflateSync('7 0 << /Type /CryptFilterDecodeParms /Name /StdCF >>', { level: 0 });
    const cut = data.subarray(0, data.indexOf('/Name')).toString('latin1');
    const objects = [
      [1, '<< /Type /Catalog /Pages 2 0 R >>'],
      [2, '<< /Type /Pages /Kids [] /Count 0 >>'],
      [3, encryptBody(3, 0, streamOf(cut, '/Type /ObjStm /N 1 /First 4 /Filter /FlateDecode'), { algorithm })],
      [4, encryptBody(4, 0, streamOf(text, '/Filter /Crypt /DecodeParms 7 0 R'), { algorithm })],
    ];
    const inspector = new PdfInspector();

    await inspector.open(xrefStreamPdf(objects, [[3, [7]]], trailer).bytes);

    expect(inspector.readStream('4 0', 'decoded')).toMatchObject(unsupported);
  });

  it('follows references in the parameters, and still decrypts strings with the right key', async () => {
    const objects = [
      [1, '<< /Type /Catalog /Pages 2 0 R >>'],
      [2, '<< /Type /Pages /Kids [] /Count 0 >>'],
      [3, encryptBody(3, 0, streamOf(text, '/Filter /Crypt /DecodeParms 5 0 R /S (secret)'), { algorithm })],
      [4, streamOf(text, `/Filter [/Crypt] /DecodeParms [6 0 R] /S ${encryptBody(4, 0, '(secret)', { algorithm })}`)],
      [5, encryptBody(5, 0, '<< /Name /StdCF /Note (a string of its own) >>', { algorithm })],
      [6, encryptBody(6, 0, '<< /Name 7 0 R /Note (a string of its own) >>', { algorithm })],
      [7, '/Identity'],
    ];
    const inspector = new PdfInspector();
    const document = await inspector.open(classicPdf(objects, { trailer }).bytes);

    for (const id of ['3 0', '4 0']) {
      const object = document.objects.find((candidate) => {
        return candidate.id === id;
      });

      expect(inspector.readStream(id, 'decoded').text).toBe(text);
      expect(object?.value.text).toContain(`/S <${hex('secret')}>`);
      expect(object?.warnings).toEqual([]);
    }
  });

  it('reads the objects packed in an unencrypted object stream', async () => {
    const entries = '/Type /ObjStm /N 1 /First 4 /Filter /Crypt';
    const objects = [
      [1, '<< /Type /Catalog /Pages 2 0 R >>'],
      [2, '<< /Type /Pages /Kids [] /Count 0 >>'],
      [3, streamOf('7 0 << /A (packed) >>', entries)],
    ];
    const document = await new PdfInspector().open(xrefStreamPdf(objects, [[3, [7]]], trailer).bytes);
    const packed = document.objects.find((object) => {
      return object.id === '7 0';
    });

    expect(packed?.value.text).toContain('(packed)');
    expect(packed?.warnings).toEqual([]);
    expect(
      documentIssues(document).map((issue) => {
        return [issue.objectId, issue.title];
      })
    ).toContainEqual(['3 0', "PDFium can't read this object stream"]);
  });

  const objectStream = (value: string, entries: string) => {
    const data = deflateSync(`7 0 ${value}`).toString('latin1');

    return encryptBody(3, 0, streamOf(data, `/Type /ObjStm /N 1 /First 4 ${entries}`), { algorithm });
  };

  it('follows references through an object stream with a crypt filter of its own', async () => {
    const objects = [
      [1, '<< /Type /Catalog /Pages 2 0 R >>'],
      [2, '<< /Type /Pages /Kids [] /Count 0 >>'],
      [3, objectStream('<< /Name /Identity >>', '/Filter [/Crypt /FlateDecode] /DecodeParms [5 0 R null]')],
      [4, streamOf(text, '/Filter [/Crypt] /DecodeParms [7 0 R]')],
      [5, '<< /Name /StdCF >>'],
    ];
    const inspector = new PdfInspector();
    const document = await inspector.open(xrefStreamPdf(objects, [[3, [7]]], trailer).bytes);

    expect(inspector.readStream('4 0', 'decoded').text).toBe(text);
    expect(inspector.readStream('3 0', 'decoded').text).toBe('7 0 << /Name /Identity >>');
    expect(
      document.objects.some((object) => {
        return object.id === '7 0';
      })
    ).toBe(true);
  });

  it.each(['StdCF', 'Identity'])(
    'reads the same data for a /Length packed in a stream that names /%s, whatever the numbers',
    async (name) => {
      const data = 'before endstream after'.padEnd(40, '.');
      const parms = `/Type /ObjStm /N 1 /First 4 /Filter /Crypt /DecodeParms << /Name /${name} >>`;
      const shown = async (length: number, stream: number) => {
        const plain = streamOf(`${length} 0 40`, parms);
        const objects = [
          [1, '<< /Type /Catalog /Pages 2 0 R >>'],
          [2, '<< /Type /Pages /Kids [] /Count 0 >>'],
          [3, name === 'Identity' ? plain : encryptBody(3, 0, plain, { algorithm })],
          [stream, `<< /Length ${length} 0 R /Filter /Crypt >>\nstream\n${data}\nendstream`],
        ];
        const inspector = new PdfInspector();

        await inspector.open(xrefStreamPdf(objects, [[3, [length]]], trailer).bytes);

        return inspector.readStream(`${stream} 0`, 'decoded').text;
      };

      expect(await shown(5, 6)).toBe('before ');
      expect(await shown(6, 5)).toBe('before ');
    }
  );

  it.each(['StdCF', 'Identity'])('says the objects in an object stream that names /%s are missing after a rebuild', async (name) => {
    const objects = [
      [1, '<< /Type /Catalog /Pages 2 0 R >>'],
      [2, '<< /Type /Pages /Kids [] /Count 0 >>'],
      [3, objectStream('<< /A 1 >>', `/Filter [/Crypt /FlateDecode] /DecodeParms [<< /Name /${name} >> null]`)],
    ];
    const document = await new PdfInspector().open(withBrokenXref(classicPdf(objects, { trailer }).bytes));

    expect(document.recovered).toBe(true);
    expect(document.warnings.join('\n')).toContain('the objects stored in object stream 3 0 obj are missing');
  });
});

it('warns when an object stream has /Crypt before another filter, which PDFium does not decode', async () => {
  const packed = '<< /Type /Catalog /Pages 2 0 R >>';
  const data = deflateSync(`1 0 ${packed}`).toString('latin1');
  const warningsFor = async (filter: string) => {
    const objects = [
      [2, '<< /Type /Pages /Kids [] /Count 0 >>'],
      [3, streamOf(data, `/Type /ObjStm /N 1 /First 4 /Filter ${filter}`)],
    ];
    const document = await new PdfInspector().open(xrefStreamPdf(objects, [[3, [1]]]).bytes);

    expect(document.catalogId).toBe('1 0');

    return document.objects.find((object) => {
      return object.id === '3 0';
    })!.warnings;
  };

  expect(await warningsFor('[/Crypt /FlateDecode]')).toEqual([
    expect.stringContaining("PDFium can't read this object stream because of its /Crypt filter"),
  ]);
  expect(await warningsFor('[/FlateDecode /Crypt]')).toEqual([]);
});

it('does not show encrypted metadata as decoded when the file says its metadata is not encrypted', async () => {
  const entries = '/Type /Metadata /Filter /Crypt /DecodeParms << /Name /StdCF >>';
  const body = encryptBody(3, 0, streamOf('<x:xmpmeta/>', entries), { algorithm: 'AES-256' });
  const { inspector } = await openedWith(body, PLAIN_METADATA_TRAILER_256);

  expect(inspector.readStream('3 0', 'decoded')).toMatchObject({
    error: 'Decoded inspection does not support /Crypt. Raw stream bytes remain available.',
    text: '',
  });
});

it('keeps every stream of a long chain whose crypt parameters refer to the next', async () => {
  const count = 5000;
  const objects = [
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [] /Count 0 >>'],
    ...Array.from({ length: count }, (_, i) => {
      return [i + 3, streamOf('stored', `/Filter /Crypt /DecodeParms ${i + 4} 0 R`)];
    }),
  ];
  const inspector = new PdfInspector();
  const document = await inspector.open(classicPdf(objects, { trailer: ENCRYPT_TRAILER }).bytes);

  expect(document.objects).toHaveLength(count + 2);
  expect(inspector.readStream('3 0', 'decoded').error).toContain('does not support /Crypt');
  expect(inspector.readStream('3 0', 'raw').text).toBe('stored');
});

it('keeps the copy PDFium reads after a rebuild when an object stream has /Crypt before another filter', async () => {
  const data = deflateSync('3 0 << /A (packed) >>').toString('latin1');
  const objects = [
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [] /Count 0 >>'],
    [3, '<< /A (whole) >>'],
    [4, streamOf(data, '/Type /ObjStm /N 1 /First 4 /Filter [/Crypt /FlateDecode]')],
  ];
  const document = await new PdfInspector().open(withBrokenXref(classicPdf(objects).bytes));

  expect(
    document.objects.find((object) => {
      return object.id === '3 0';
    })?.value.text
  ).toContain('(whole)');
  expect(document.warnings.join('\n')).toContain('the objects stored in object stream 4 0 obj are missing');
});

it('decrypts a stream with a /Crypt filter in a file from before crypt filters', async () => {
  const trailer = ENCRYPT_TRAILER_RC4.replace('/V 4', '/V 2').replace('/R 4', '/R 3');
  const body = encryptBody(3, 0, streamOf('encrypted like the others', '/Filter /Crypt'), { algorithm: 'RC4-128' });
  const { inspector } = await openedWith(body, trailer);

  expect(inspector.readStream('3 0', 'decoded').text).toBe('encrypted like the others');
});
