import { localEngine } from '@embedpdf/engine';
import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';

import { ENCRYPT_TRAILER, ENCRYPT_TRAILER_256, ENCRYPT_TRAILER_RC4, encryptBody } from '../scripts/fixtures/encrypt-fixture.mjs';
import { classicPdf, xrefStreamPdf } from '../scripts/fixtures/pdf-fixtures.mjs';
import { PdfInspector } from '../src/lib/pdf/inspector';
import { documentIssues } from '../src/lib/pdf/issues';

const TRAILERS = { 'AES-128': ENCRYPT_TRAILER, 'AES-256': ENCRYPT_TRAILER_256, 'RC4-128': ENCRYPT_TRAILER_RC4 };
const MISMATCH = 'Cross-reference target has a different object identity';
const IN_DOUBT = 'nothing shows that this is the right one';
const CONTENT = 'BT /F1 24 Tf 72 700 Td (Hello) Tj ET';
const FLATE = deflateSync(CONTENT).toString('latin1');
const TITLE = `<${Buffer.from('Right title').toString('hex')}>`;

type Algorithm = keyof typeof TRAILERS;

interface Generations {
  entry: number;
  header: number;
  /** The generation the objects are encrypted for. */
  key: number;
}

const CATALOG = [1, '<< /Type /Catalog /Pages 2 0 R >>'];
const FONT = [6, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];

/** Gives objects 3, 4 and 5 (a page, its content and the document information) a generation in their headers and in the xref table. */
const withGenerations = (algorithm: Algorithm, { entry, header, key }: Generations) => {
  const encrypted = (number: number, body: string) => {
    return [number, encryptBody(number, key, body, { algorithm })];
  };

  const { bytes, offsets } = classicPdf(
    [
      CATALOG,
      [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
      encrypted(
        3,
        '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /LastModified (today) /Contents 4 0 R /Resources << /Font << /F1 6 0 R >> >> >>'
      ),
      encrypted(4, `<< /Length ${FLATE.length} /Filter /FlateDecode >>\nstream\n${FLATE}\nendstream`),
      encrypted(5, '<< /Title (Right title) >>'),
      FONT,
    ],
    { trailer: `${TRAILERS[algorithm]} /Info 5 0 R` }
  );
  let text = Buffer.from(bytes).toString('latin1');

  for (const number of [3, 4, 5]) {
    const offset = String(offsets.get(number)).padStart(10, '0');

    text = text
      .replace(`\n${number} 0 obj`, `\n${number} ${header} obj`)
      .replace(`${offset} 00000 n`, `${offset} ${String(entry).padStart(5, '0')} n`);
  }

  return new Uint8Array(Buffer.from(text, 'latin1'));
};

const inspect = async (bytes: Uint8Array) => {
  const inspector = new PdfInspector();
  const document = await inspector.open(bytes.slice());

  return {
    document,
    issues: documentIssues(document).filter(({ evidence }) => {
      return evidence.includes(MISMATCH);
    }),
    streamText: (id: string) => {
      return inspector.readStream(id, 'decoded').text;
    },
    textOf: (id: string) => {
      return document.objects.find((object) => {
        return object.id === id;
      })?.value.text;
    },
  };
};

/** The title PDFium reads, and how often it finds the page's text. */
const pdfiumReads = async (bytes: Uint8Array) => {
  const engine = localEngine();

  try {
    const document = await engine.open({ bytes: bytes.slice().buffer, kind: 'bytes' });
    const { matches } = await document.search.query({ limit: { matches: 5, pages: 5 }, text: 'Hello' });

    return { matches: matches.length, title: (await document.metadata.get()).title };
  } finally {
    await engine.destroy();
  }
};

const DIRECTIONS = [
  { entry: 0, header: 1 },
  { entry: 1, header: 0 },
];

describe.each(DIRECTIONS)('an object with generation $header in its header and $entry in its entry', ({ entry, header }) => {
  it.each(['AES-128', 'RC4-128'] as const)("decrypts %s with the header's generation, as PDFium does", async (algorithm) => {
    const bytes = withGenerations(algorithm, { entry, header, key: header });
    const { document, issues, streamText, textOf } = await inspect(bytes);

    expect(document.pages).toEqual([`3 ${entry}`]);
    expect(textOf(`5 ${entry}`)).toContain(TITLE);
    expect(streamText(`4 ${entry}`)).toBe(CONTENT);
    expect(await pdfiumReads(bytes)).toEqual({ matches: 1, title: 'Right title' });
    expect(
      issues.map(({ objectId }) => {
        return objectId;
      })
    ).toEqual([`3 ${entry}`, `4 ${entry}`, `5 ${entry}`]);
    // RC4 has no padding to check, so only the start of the Flate data shows that its key is right.
    expect(
      issues.map(({ evidence }) => {
        return evidence.includes(IN_DOUBT);
      })
    ).toEqual(algorithm === 'RC4-128' ? [true, false, true] : [false, false, false]);
  });

  it("decrypts AES-128 with the entry's generation when only that one works, and says PDFium can't", async () => {
    const bytes = withGenerations('AES-128', { entry, header, key: entry });
    const { document, issues, streamText, textOf } = await inspect(bytes);

    expect(document.pages).toEqual([`3 ${entry}`]);
    expect(textOf(`5 ${entry}`)).toContain(TITLE);
    expect(streamText(`4 ${entry}`)).toBe(CONTENT);
    expect(await pdfiumReads(bytes)).toEqual({ matches: 0, title: '' });
    expect(issues).toHaveLength(3);

    for (const { evidence, summary } of issues) {
      expect(evidence).toContain(`It was decrypted with generation ${entry}, but PDFium uses ${header}, which doesn't decrypt it.`);
      expect(summary).toContain('Chrome may show garbled text or nothing');
    }
  });

  it("decrypts RC4 Flate data with the entry's generation, and says that a string may be garbled", async () => {
    const { issues, streamText, textOf } = await inspect(withGenerations('RC4-128', { entry, header, key: entry }));

    expect(streamText(`4 ${entry}`)).toBe(CONTENT);
    expect(textOf(`5 ${entry}`)).not.toContain(TITLE);
    expect(
      issues.find(({ objectId }) => {
        return objectId === `5 ${entry}`;
      })
    ).toMatchObject({ evidence: expect.stringContaining(IN_DOUBT), summary: expect.stringContaining('may be garbled') });
  });

  it('still gives the doubt when a fault elsewhere in the object stops a strict read', async () => {
    const bytes = withGenerations('RC4-128', { entry, header, key: entry });
    // As long as before, so the offsets stay right.
    const faulty = Buffer.from(bytes)
      .toString('latin1')
      .replace(/(\/Title <[0-9a-f]+>) >>/, '$1x>>');
    const { document, issues } = await inspect(new Uint8Array(Buffer.from(faulty, 'latin1')));

    expect(
      document.objects.find(({ id }) => {
        return id === `5 ${entry}`;
      })?.warnings
    ).toEqual([expect.stringContaining(IN_DOUBT), expect.stringMatching(/keyword/i)]);
    expect(
      issues.find(({ objectId }) => {
        return objectId === `5 ${entry}`;
      })?.evidence
    ).toContain(IN_DOUBT);
  });

  it('gives no doubt for AES-256, whose key is the same for every generation', async () => {
    const { issues, textOf } = await inspect(withGenerations('AES-256', { entry, header, key: entry }));

    expect(textOf(`5 ${entry}`)).toContain(TITLE);
    expect(issues).toHaveLength(3);
    expect(issues[0].evidence).toMatch(/the object's header gives \d\.$/);
  });
});

/** A file whose title is in encrypted object stream 7, with generation 1 in its header and the given one in its entry. */
const packedTitle = (algorithm: Algorithm, entry: number) => {
  const data = deflateSync('5 0 << /Title (Right title) >>').toString('latin1');
  const objects = [
    CATALOG,
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] >>'],
    [
      7,
      Buffer.from(
        encryptBody(7, 1, `<< /Type /ObjStm /N 1 /First 4 /Filter /FlateDecode /Length ${data.length} >>\nstream\n${data}\nendstream`, {
          algorithm,
        }),
        'latin1'
      ),
    ],
  ];
  const bytes = Buffer.from(xrefStreamPdf(objects, [[7, [5]]], `${TRAILERS[algorithm]} /Info 5 0 R`).bytes);
  const table = bytes.indexOf('stream\n', bytes.indexOf('/Type /XRef')) + 'stream\n'.length;

  bytes.write('7 1 obj', bytes.indexOf('7 0 obj'), 'latin1');
  // Seven bytes a row: the type, the offset and the generation.
  bytes.writeUInt16BE(entry, table + 7 * 7 + 5);

  return new Uint8Array(bytes);
};

it.each([
  ['AES-128', 0],
  ['AES-128', 1],
  ['RC4-128', 0],
  ['RC4-128', 1],
] as const)('reads the objects in an %s object stream with generation 1 in its header and %i in its entry', async (algorithm, entry) => {
  const bytes = packedTitle(algorithm, entry);
  const { issues, textOf } = await inspect(bytes);

  expect(textOf('5 0')).toContain('/Title (Right title)');
  expect((await pdfiumReads(bytes)).title).toBe('Right title');
  expect(issues).toHaveLength(entry ? 0 : 1);
});

it.each(['AES-128', 'RC4-128'] as const)('gives no doubt for an object with nothing encrypted in it (%s)', async (algorithm) => {
  const { bytes } = classicPdf(
    [CATALOG, [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'], [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] >>']],
    { trailer: TRAILERS[algorithm] }
  );
  const { issues } = await inspect(
    new Uint8Array(Buffer.from(Buffer.from(bytes).toString('latin1').replace('\n3 0 obj', '\n3 1 obj'), 'latin1'))
  );

  expect(issues).toHaveLength(1);
  expect(issues[0].evidence).toBe(`${MISMATCH}: the entry gives generation 0, and the object's header gives 1.`);
  expect(issues[0].summary).not.toContain('garbled');
});

describe('an entry that leads to an object with another number', () => {
  const page = (number: number, algorithm?: Algorithm) => {
    const body = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /LastModified (page ${number}) >>`;

    return [number, algorithm ? encryptBody(number, 0, body, { algorithm }) : body];
  };

  const twoPages = (algorithm?: Algorithm) => {
    return classicPdf([CATALOG, [2, '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>'], page(3, algorithm)], {
      sameOffset: new Map([[4, 3]]),
      trailer: algorithm ? TRAILERS[algorithm] : '',
    }).bytes;
  };

  // With AES-128 the inspector can't decrypt the object for number 4, so it isn't listed.
  it.each([
    [undefined, true],
    ['RC4-128', true],
    ['AES-128', false],
  ] as const)('names both objects and says PDFium loads none (%s)', async (algorithm, isListed) => {
    const { issues, textOf } = await inspect(twoPages(algorithm));

    expect(textOf('4 0') !== undefined).toBe(isListed);
    expect(issues).toHaveLength(1);
    expect(issues[0].objectId ?? issues[0].evidence).toMatch(/^(?:Object )?4 0/);
    expect(issues[0].evidence).toContain("the entry leads to object 3 0, so PDFium can't load this one from it.");
    expect(issues[0]).toMatchObject({ pdfium: true, title: "Index entry doesn't match the file" });
  });

  it('is an object PDFium has no page for', async () => {
    const engine = localEngine();

    try {
      const document = await engine.open({ bytes: twoPages().slice().buffer, kind: 'bytes' });

      await expect(document.pages.list()).rejects.toThrow('page at index 1 is a direct (non-indirect) PDF object');
    } finally {
      await engine.destroy();
    }
  });

  it('gives no warning when each entry leads to its own object', async () => {
    const { bytes } = classicPdf([CATALOG, [2, '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>'], page(3), page(4)]);

    expect((await inspect(bytes)).issues).toEqual([]);
  });
});
