import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import type { PdfDocumentInfo } from '../src/lib/pdf/types';

import { PdfInspector } from '../src/lib/pdf/inspector';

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

it('reports decryption failure instead of presenting ciphertext as decoded content', async () => {
  const bytes = fixture('AES-128', false);
  const inspector = new PdfInspector();
  const valid = await inspector.open(bytes);
  const content = valid.objects.find((object) => {
    return object.stream;
  })!;

  // Flip the byte feeding the final padding byte in CBC, making padding invalid.
  bytes[content.stream!.range!.end - 17] ^= 0x80;
  const damaged = await inspector.open(bytes);

  expect(damaged.warnings.join(' ')).toContain('Failed to decrypt object');
  expect(
    damaged.objects.some((object) => {
      return object.id === content.id;
    })
  ).toBe(false);
  expect(inspector.readStream(content.id, 'decoded').error).toBeDefined();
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

  it('takes the encryption details from the earlier trailer whose /Root is used', async () => {
    const bytes = damaged(fixture('AES-128', false), (text) => {
      return `${text}trailer\n<< /Size 8 /Root 99 0 R >>\n`;
    });
    const document = await new PdfInspector().open(bytes);

    expect(document.recoveredCatalog).toMatchObject({ rejected: { root: '99 0' }, source: 'trailer' });
    expect(document.locked).toBe(false);
    expect(title(document)).toBe('Encrypted fixture title');
  });

  it('takes the encryption details from the last readable trailer when the catalogue comes from a scan', async () => {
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

  it('says why a damaged encrypted file whose catalogue may be in an object stream cannot open', async () => {
    const bytes = damaged(new Uint8Array(readFileSync('tests/fixtures/encryption/AES-128-compressed.pdf')), (text) => {
      return text
        .replaceAll('/Root 1 0 R', '/Root 8 0 R')
        .replace('/Type /Catalog', '/Type /Catalox')
        .replace('/Type /Pages', '/Type /Pagesx');
    });

    await expect(new PdfInspector().open(bytes, 'compressed.pdf', 'secret')).rejects.toThrow(
      "Could not recover PDF structure: no objects found. The file is encrypted, and its catalogue may be in its object stream, which recovery can't read because it reads object streams before it decrypts the file."
    );
  });

  it('reads the encryption details from a cross-reference stream and says why objects in an object stream are missing', async () => {
    const bytes = damaged(new Uint8Array(readFileSync('tests/fixtures/encryption/AES-128-compressed.pdf')));
    const locked = await new PdfInspector().open(bytes);
    const document = await new PdfInspector().open(bytes, 'compressed.pdf', 'secret');

    expect(locked.locked).toBe(true);
    expect(document.recoveredCatalog).toEqual({ source: 'trailer', trailer: { kind: 'stream', offset: expect.any(Number) } });
    expect(document.locked).toBe(false);
    expect(document.pages).toHaveLength(1);
    expect(document.warnings).toContain(
      'Recovered structure: the objects stored in object stream 7 0 obj are missing, because it could not be read while the cross-references were rebuilt. Recovery reads object streams before it decrypts the file.'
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

const saslFixture = (name: string) => {
  return new Uint8Array(readFileSync(`tests/fixtures/encryption/${name}.pdf`));
};

describe('AES-256 passwords that SASLprep changes', () => {
  // The files are keyed on the prepared password "pass word" (owner "ownersecret"), as SASLprep makes it.
  const typed = 'pass\u00a0word';
  const typedOwner = 'owner\u00adsecret';

  it.each(['AES-256-saslprep', 'AES-256-R5-saslprep'])('unlocks %s with the password as the writer was given it', async (name) => {
    const bytes = saslFixture(name);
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
      expect(document.preparedPassword).toBe(prepared ? true : undefined);
      expect(title(document)).toBe(unlocks ? 'Encrypted fixture title' : undefined);
    }

    expect(bytes).toEqual(original);
  });

  it('unlocks a file whose writer skipped SASLprep with the password as typed', async () => {
    const bytes = saslFixture('AES-256-unprepared');
    const unlocked = await new PdfInspector().open(bytes, 'encrypted.pdf', typed);
    const prepared = await new PdfInspector().open(bytes, 'encrypted.pdf', 'pass word');

    expect(unlocked.locked).toBe(false);
    expect(unlocked.preparedPassword).toBeUndefined();
    expect(prepared.locked).toBe(true);
  });

  it('unlocks a damaged file with the password as the writer was given it', async () => {
    const intact = await new PdfInspector().open(saslFixture('AES-256-saslprep'), 'encrypted.pdf', typed);
    const document = await new PdfInspector().open(damaged(saslFixture('AES-256-saslprep')), 'encrypted.pdf', typed);

    expect(document.recovered).toBe(true);
    expect(document.locked).toBe(false);
    expect(document.preparedPassword).toBe(true);
    expect(values(document)).toEqual(values(intact));
  });

  it.each(['RC4-40', 'RC4-128', 'AES-128', 'AES-256'])('prepares the password of a %s file only for AES-256', async (algorithm) => {
    // SASLprep removes the soft hyphen, leaving "secret".
    const document = await new PdfInspector().open(fixture(algorithm, true), 'encrypted.pdf', 'sec\u00adret');

    expect(document.locked).toBe(algorithm !== 'AES-256');
    expect(document.preparedPassword).toBe(algorithm === 'AES-256' ? true : undefined);
  });
});
