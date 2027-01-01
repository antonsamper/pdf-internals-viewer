import { InspectionScanner } from 'pdf-internals-viewer/inspection';
import { describe, expect, it, vi } from 'vitest';

import type { PdfDocumentInfo, PdfValue } from '../src/lib/pdf/types';

// @ts-expect-error shared JavaScript fixture generator
import { ENCRYPT_TRAILER, PLAIN_STRINGS_TRAILER, encryptBody } from '../scripts/fixtures/encrypt-fixture.mjs';
// @ts-expect-error shared JavaScript fixture generator
import {
  sameOffsetPdf,
  sharedContainerPdf,
  sharedOffsetPdf,
  sharedPackedOffsetPdf,
  spacedOffsetsPdf,
  xrefStreamPdf,
} from '../scripts/fixtures/pdf-fixtures.mjs';
import { runDocumentSearch } from '../src/lib/pdf/document-search';
import { DocumentReceiver, DocumentTransfer } from '../src/lib/pdf/document-transfer';
import { PdfInspector } from '../src/lib/pdf/inspector';
import { documentIssues } from '../src/lib/pdf/issues';
import { property } from '../src/lib/pdf/navigation';
import { countReads } from './count-reads';
import { LINEAR_GROWTH, growth } from './growth';

const numbers = (count: number) => {
  return Array.from({ length: count }, (_, index) => {
    return 10 + index;
  });
};

const references = (count: number) => {
  return numbers(count)
    .map((number) => {
      return `${number} 0 R`;
    })
    .join(' ');
};

/** Sends a document as the worker does. */
const sent = (document: PdfDocumentInfo, onBatch?: (items: unknown[]) => void) => {
  const sender = new DocumentTransfer(document);
  const receiver = new DocumentReceiver();

  for (let done = false; !done;) {
    const batch = sender.next();

    onBatch?.(batch.items);
    receiver.accept(structuredClone(batch.items));
    done = batch.done;
  }

  return receiver.finish();
};

/** Counts what crosses to the page when a document is sent. */
const transferred = (document: PdfDocumentInfo) => {
  let characters = 0;

  const received = sent(document, (items) => {
    characters += JSON.stringify(items).length;
  });

  return { characters, document: received };
};

const opened = async (bytes: Uint8Array) => {
  return transferred(await new PdfInspector().open(bytes));
};

/** How many times opening a file reads the index of its object stream. Each read has a scanner of its own over the index alone. */
const countIndexReads = async (bytes: Uint8Array, index: string) => {
  const peek = vi.spyOn(InspectionScanner.prototype, 'peek');

  try {
    await new PdfInspector().open(bytes);

    return [...new Set(peek.mock.contexts)].filter((scanner) => {
      return Buffer.from(scanner.bytes).toString('latin1') === index;
    }).length;
  } finally {
    peek.mockRestore();
  }
};

const objectOf = (document: PdfDocumentInfo, id: string) => {
  const object = document.objects.find((candidate) => {
    return candidate.id === id;
  });

  if (!object) {
    throw new Error(`Object ${id} is missing.`);
  }

  return object;
};

/** Runs a search over the objects of a document, without its bytes. */
const searched = async (document: PdfDocumentInfo, scope: 'keys' | 'objects', term: string) => {
  const outcome = await runDocumentSearch({
    bytes: new Uint8Array(),
    document,
    isCurrent: () => {
      return true;
    },
    objectMap: new Map(),
    objects: document.objects,
    password: undefined,
    readStream: () => {
      return Promise.reject(new Error('Not needed.'));
    },
    scope,
    signal: new AbortController().signal,
    term,
  });

  return outcome?.found.map(({ id }) => {
    return id;
  });
};

const limits = (document: PdfDocumentInfo) => {
  return documentIssues(document).filter(({ severity }) => {
    return severity === 'limitation';
  });
};

/** Files where `count` object numbers share an offset, by what is there. */
const shapes: [string, (count: number) => Uint8Array][] = [
  [
    'an array',
    (count) => {
      return sharedOffsetPdf(count).bytes;
    },
  ],
  [
    'an array in an object stream',
    (count) => {
      return sharedPackedOffsetPdf(count).bytes;
    },
  ],
  [
    'an array in an encrypted file',
    (count) => {
      return sharedOffsetPdf(count, { trailer: ENCRYPT_TRAILER }).bytes;
    },
  ],
  [
    'a dictionary with a key for each number',
    (count) => {
      const entries = numbers(count).map((number) => {
        return `/K${number} ${number} 0 R`;
      });

      return sharedOffsetPdf(count, { value: `<< ${entries.join(' ')} >>` }).bytes;
    },
  ],
  [
    'an object that parses with a warning',
    (count) => {
      return sharedOffsetPdf(count, { value: `<< /K [${references(count)}] /B 12abc junk (x) >>` }).bytes;
    },
  ],
  [
    'a font whose descendants are every number',
    (count) => {
      return sharedOffsetPdf(count, { value: `<< /Type /Font /DescendantFonts [${references(count)}] >>` }).bytes;
    },
  ],
  [
    'a font that lists itself for every number',
    (count) => {
      return sharedOffsetPdf(count, { value: `<< /Type /Font /DescendantFonts [${'10 0 R '.repeat(count)}] >>` }).bytes;
    },
  ],
  [
    'a named destination node whose kids are every number',
    (count) => {
      const catalogue = `/Names << /Dests << /Kids [${references(count)}] >> >> /OpenAction << /S /GoTo /D (missing) >>`;

      return sharedOffsetPdf(count, { catalogue, value: `<< /Kids [${references(count)}] >>` }).bytes;
    },
  ],
  [
    'an array after a run of whitespace that every offset points into',
    (count) => {
      return spacedOffsetsPdf(count).bytes;
    },
  ],
  [
    'references to missing objects',
    (count) => {
      return sharedOffsetPdf(count, { value: `[${references(count).replace(/\d+ 0 R/g, '9$&')}]` }).bytes;
    },
  ],
  [
    'a stream with a filter for each number',
    (count) => {
      return sharedOffsetPdf(count, { value: `<< /Length 1 /Filter [${'/FlateDecode '.repeat(count)}] >>\nstream\nx\nendstream` }).bytes;
    },
  ],
  [
    'a stream with referenced parameters for each filter',
    (count) => {
      return sharedOffsetPdf(count, {
        value: `<< /Length 1 /Filter [${'/FlateDecode '.repeat(count)}] /DecodeParms [${references(count)}] >>\nstream\nx\nendstream`,
      }).bytes;
    },
  ],
  [
    'an object stream that packs an object for each number',
    (count) => {
      return sharedContainerPdf(count).bytes;
    },
  ],
  [
    'a dictionary with a long type',
    (count) => {
      return sharedOffsetPdf(count, { value: `<< /Type /${'A'.repeat(5 * count)} >>` }).bytes;
    },
  ],
  [
    'a word the parser cannot read',
    (count) => {
      return sharedOffsetPdf(count, { value: 'A'.repeat(5 * count) }).bytes;
    },
  ],
  [
    'an attachment with a long name',
    (count) => {
      return sharedOffsetPdf(count, { value: `<< /Type /Filespec /F (${'A'.repeat(5 * count)}) /EF << /F 4 0 R >> >>` }).bytes;
    },
  ],
  [
    'an array of attachments',
    (count) => {
      return sharedOffsetPdf(count, { value: `[${'<< /Type /Filespec /F (a) /EF << /F 4 0 R >> >> '.repeat(count)}]` }).bytes;
    },
  ],
];

/** Objects written with a long text. */
const longTexts: [string, (text: string) => string][] = [
  [
    'attachment names',
    (text) => {
      return `<< /Type /Filespec /F (${text}) /EF << /F 4 0 R >> >>`;
    },
  ],
  [
    'words the parser cannot read',
    (text) => {
      return text;
    },
  ],
];

/** A text V8 hashes by its length alone, which only its end tells apart from the others. */
const longText = (number: number) => {
  return `${'A'.repeat(17_000)}${String(number).padStart(6, 'B')}`;
};

/** Adds `count` objects, each with a long warning of its own. */
const withLongWarnings = (document: PdfDocumentInfo, count: number): PdfDocumentInfo => {
  const [object] = document.objects;
  const added = numbers(count).map((number) => {
    return { ...object, id: `${number} 0`, objectNumber: number, value: { ...object.value }, warnings: [longText(number)] };
  });

  return { ...document, objects: [...document.objects, ...added] };
};

describe('object numbers that share an offset', () => {
  it('shows every number, as if each were read on its own', async () => {
    const { document } = await opened(sharedOffsetPdf(400).bytes);
    const ids = numbers(400).map((number) => {
      return `${number} 0`;
    });
    const own = objectOf(document, '10 0');

    expect(own).toMatchObject({ provenance: { type: 'file' }, referencedBy: ids, references: ids, warnings: [] });
    expect(own.source).toMatch(/^10 0 obj/);

    for (const id of ['11 0', '409 0']) {
      expect(objectOf(document, id)).toEqual({
        ...own,
        id,
        objectNumber: Number.parseInt(id, 10),
        provenance: { reason: 'The parser could not verify an exact source range.', type: 'unknown' },
        source: own.value.text,
        warnings: [
          "Cross-reference target has a different object identity: the entry leads to object 10 0, so PDFium can't load this one from it.",
        ],
      });
    }
  });

  it('reads the offset as many times for 400 numbers as for 40', async () => {
    const few = sharedOffsetPdf(40);
    const many = sharedOffsetPdf(400);

    expect((await countReads(many.bytes, many.offset)).file).toBe((await countReads(few.bytes, few.offset)).file);
  });

  it.each(shapes)('sends and opens %s in time and size that grow with the count', async (_name, fixture) => {
    const small = await opened(fixture(500));
    const large = await opened(fixture(2000));

    expect(large.characters / small.characters).toBeLessThan(LINEAR_GROWTH);
    expect(limits(large.document)).toEqual([]);
    expect(await growth(8000, fixture, opened)).toBeLessThan(LINEAR_GROWTH);
  });

  it('lists the font file under an object that is only a reference to the font', async () => {
    const { document } = await opened(
      sameOffsetPdf({
        objects: [
          [4, '<< /Length 1 >>\nstream\nx\nendstream'],
          [20, '21 0 R'],
          [21, '<< /Type /Font /FontDescriptor 22 0 R >>'],
          [22, '<< /FontName /Name /FontFile2 4 0 R >>'],
        ],
        sameOffset: [[23, 20]],
      }).bytes
    );
    const files = new Map(document.indexes!.downloads);

    for (const id of ['20 0', '21 0', '22 0', '23 0']) {
      expect(files.get(id)).toEqual([{ filename: 'Name.ttf', kind: 'font', streamId: '4 0', subset: false }]);
    }
  });

  it('reads objects through every number that shares an object stream', async () => {
    const { document } = await opened(sharedContainerPdf(3).bytes);

    expect(
      ['13 0', '14 0', '15 0'].map((id) => {
        const { provenance, value, warnings } = objectOf(document, id);

        return [provenance.type === 'decoded' && provenance.containerId, value.text, warnings];
      })
    ).toEqual([
      ['10 0', '1', []],
      ['11 0', '1', []],
      ['12 0', '1', []],
    ]);
  });

  it('finds a long type by its object number, its text and both together', async () => {
    const type = 'A'.repeat(2000);
    const { document } = await opened(sharedOffsetPdf(3, { value: `<< /Type /${type} >>` }).bytes);

    expect(await searched(document, 'objects', '11 0 R aaa')).toEqual(['11 0']);
    expect(await searched(document, 'objects', `${type} ${type}`)).toEqual(['10 0', '11 0', '12 0']);
    expect(await searched(document, 'objects', 'aaab')).toEqual([]);
  });

  // V8 hashes texts of over 16,383 characters by their length alone, so a map keyed by such texts is slow. Newer versions do part of
  // that work only the first time a text is looked up, so each round gets a document of its own. Sending and listing are timed apart,
  // as the linear work of one would hide some of the growth of the other.
  it.each(longTexts)('sends many long %s in time that grows with their count', async (_name, value) => {
    const files = new Map(
      [250, 1000].map((count): [number, Uint8Array] => {
        const objects = numbers(count).map((number) => {
          return [number, value(longText(number))];
        });

        return [count, sameOffsetPdf({ objects: [[4, '<< /Length 1 >>\nstream\nx\nendstream'], ...objects], sameOffset: [] }).bytes];
      })
    );

    const open = (count: number) => {
      return new PdfInspector().open(files.get(count)!);
    };

    expect(
      await growth(1000, open, (document) => {
        return sent(document);
      })
    ).toBeLessThan(LINEAR_GROWTH);
  });

  it('lists many long warnings in time that grows with their count', async () => {
    const document = await new PdfInspector().open(sameOffsetPdf({ objects: [], sameOffset: [] }).bytes);

    const prepare = (count: number) => {
      return sent(withLongWarnings(document, count));
    };

    expect(documentIssues(prepare(10))).toHaveLength(10);
    // With fewer warnings, comparing each with all the others takes no longer than the linear work, and can stay below the limit.
    expect(await growth(4000, prepare, documentIssues)).toBeLessThan(LINEAR_GROWTH);
  });

  it.each([
    ['a reference', '4 0 R'],
    ['a name', '/Name'],
    ['a null', 'null'],
  ])('sends the long text before %s in an object stream once', async (_name, value) => {
    const one = await opened(sharedPackedOffsetPdf(1, `%${'A'.repeat(20_000)}\n${value}`).bytes);
    const many = await opened(sharedPackedOffsetPdf(100, `%${'A'.repeat(20_000)}\n${value}`).bytes);

    expect(objectOf(many.document, '109 0').source).toBe(objectOf(one.document, '10 0').source);
    expect(objectOf(many.document, '109 0').source.length).toBeGreaterThan(20_000);
    expect(many.characters - one.characters).toBeLessThan(100_000);
  });

  // None of the packed objects load, so nothing looks up where they are, and only the document parser reads the index.
  it("reads an object stream's index once when it doesn't parse", async () => {
    const prepare = (count: number) => {
      const bytes = Buffer.from(sharedPackedOffsetPdf(count).bytes);

      // The last pair of the index loses its offset.
      bytes.write('x', bytes.indexOf(`${9 + count} 0 [`) + `${9 + count} `.length, 'latin1');

      return new Uint8Array(bytes);
    };

    const { document } = await opened(prepare(40));

    expect(
      document.objects.some((object) => {
        return object.id === '10 0';
      })
    ).toBe(false);
    expect(document.warnings.join(' ')).toContain('Invalid object stream index');
    expect(await countIndexReads(prepare(40), `${numbers(39).join(' 0 ')} 0 49 x `)).toBe(1);
    expect(
      await growth(1000, prepare, async (bytes) => {
        for (let repeat = 0; repeat < 32; repeat++) {
          await new PdfInspector().open(bytes);
        }
      })
    ).toBeLessThan(LINEAR_GROWTH);
  });

  // PDFium keeps the older entry of a number whose generation is higher, so each number is looked up in the newer object stream.
  // The lookups keep a failed read apart from the document parser's, so the index is read once for each.
  it("reads an object stream's index once when it doesn't parse and an older table lists the same numbers", async () => {
    const indexOf = (count: number) => {
      return numbers(count)
        .map((number, i) => {
          return `${number} ${i === count - 1 ? 'x' : i * 2} `;
        })
        .join('');
    };

    const prepare = (count: number) => {
      const packed = numbers(count);
      const index = indexOf(count);
      const copies = packed.map((number) => {
        return `${number} 1 obj\n5\nendobj\n`;
      });
      const data = index + '1 '.repeat(count);

      const build = (start: number) => {
        let offset = start;
        const rows = copies.map((copy) => {
          const row = `${String(offset).padStart(10, '0')} 00001 n \n`;

          offset += copy.length;

          return row;
        });
        const older = `${copies.join('')}xref\n${packed[0]} ${count}\n${rows.join('')}trailer\n<< /Size ${count + 10} /Root 1 0 R >>\n`;
        const objects = [
          [1, '<< /Type /Catalog /Pages 2 0 R >>'],
          [2, '<< /Type /Pages /Kids [] /Count 0 >>'],
          [3, `<< /Type /ObjStm /N ${count} /First ${index.length} /Length ${data.length} >>\nstream\n${data}\nendstream`],
          [4, `<< /Length ${older.length} >>\nstream\n${older}\nendstream`],
        ];

        return xrefStreamPdf(objects, [[3, packed]], `/Prev ${offset}`).bytes;
      };

      return build(Buffer.from(build(0)).indexOf(copies[0]));
    };

    const { document } = await opened(prepare(40));

    expect(document.warnings.join(' ')).toContain('Invalid object stream index');
    expect(await countIndexReads(prepare(40), indexOf(40))).toBe(2);
    expect(
      await growth(1000, prepare, async (bytes) => {
        for (let repeat = 0; repeat < 8; repeat++) {
          await new PdfInspector().open(bytes);
        }
      })
    ).toBeLessThan(LINEAR_GROWTH);
  });

  it('classifies a long warning once, however many objects have it', async () => {
    const words = [10, 11, 12].map((number) => {
      return [number, `${'A'.repeat(2000)}${number}`];
    });
    const sameOffset = Array.from({ length: 30 }, (_, index) => {
      return [13 + index, 10 + (index % 3)];
    });
    const { document } = await opened(sameOffsetPdf({ objects: words, sameOffset }).bytes);
    const texts = document.indexes!.longWarnings!;

    expect(texts.size).toBe(33);
    // A number that isn't in the object's header has a short warning before the long one.
    expect(new Set([...texts.values()].flat().filter(Number.isInteger))).toEqual(new Set([0, 1, 2]));
    expect(documentIssues(document)).toEqual(documentIssues({ ...document, indexes: undefined }));
  });

  it('indexes the short keys of a large dictionary, and still finds a long one', () => {
    const long = 'A'.repeat(17_000);
    const entries = Array.from({ length: 100 }, (_, index) => {
      return { key: index === 50 ? long : `K${index}`, value: { text: `${index}`, type: 'number', value: index } as PdfValue };
    });
    const value: PdfValue = { entries, text: '<<>>', type: 'dictionary' };

    expect(property(value, 'K99')).toBe(entries[99].value);
    expect(property(value, long)).toBe(entries[50].value);
    expect(property(value, `${long}B`)).toBeUndefined();
  });

  it('says when back-references are left out, and still names one object for the offset', async () => {
    const count = 1100;
    const extra = numbers(count).map((number) => {
      return [number + count, `<< /Only ${number} 0 R >>`];
    });
    const { document } = await opened(sharedOffsetPdf(count, { extra }).bytes);
    const complete = objectOf(document, '10 0');
    const cut = objectOf(document, `${9 + count} 0`);

    expect(complete.referencedBy).toHaveLength(count + 1);
    expect(cut.referencedBy).toEqual(['10 0', `${9 + 2 * count} 0`]);
    expect(cut.warnings).toContain(
      'Referenced by leaves out 1,099 objects that share an offset with one it lists, past the inspection limit of 1,000,000 such entries in all.'
    );
    expect(limits(document).length).toBeGreaterThan(0);
  });

  it('shares the list of objects that refer to two others, however many there are', async () => {
    const from = numbers(4000).map((number) => {
      return [number, '[5000 0 R 5001 0 R]'];
    });
    const document = await new PdfInspector().open(
      sameOffsetPdf({ objects: [...from, [5000, '1'], [5001, '2'], [5002, '5001 0 R']], sameOffset: [] }).bytes
    );
    const ids = numbers(4000).map((number) => {
      return `${number} 0`;
    });

    expect(objectOf(document, '5000 0').referencedBy).toEqual(ids);
    expect(objectOf(document, '5001 0').referencedBy).toEqual([...ids, '5002 0']);

    const alike = await new PdfInspector().open(sameOffsetPdf({ objects: [...from, [5000, '1'], [5001, '2']], sameOffset: [] }).bytes);

    expect(objectOf(alike, '5001 0').referencedBy).toEqual(ids);
    expect(objectOf(alike, '5001 0').referencedBy).toBe(objectOf(alike, '5000 0').referencedBy);
  });

  it('uses the singular when one back-reference is left out', async () => {
    // 1,001 numbers share an array that names 1,000 of them, and each of those has another object naming it. That makes 1,000
    // lists with 1,000 repeats each, which is the whole limit.
    const named = numbers(1000);
    const fixture = sameOffsetPdf({
      objects: [
        [10, `[${references(1000)}]`],
        ...named.map((number) => {
          return [number + 2000, `<< /Only ${number} 0 R >>`];
        }),
        [5000, '<< /Last 5002 0 R >>'],
        [5002, '<< >>'],
      ],
      sameOffset: [
        ...named.map((number) => {
          return [number + 1, 10];
        }),
        [5001, 5000],
      ],
    });
    const { document } = await opened(fixture.bytes);

    expect(objectOf(document, '1009 0').warnings.join()).not.toContain('Referenced by');
    expect(objectOf(document, '5002 0')).toMatchObject({
      referencedBy: ['5000 0'],
      warnings: [
        'Referenced by leaves out 1 object that shares an offset with one it lists, past the inspection limit of 1,000,000 such entries in all.',
      ],
    });
  });

  it('stops decrypting copies at a limit and says so', async () => {
    const value = encryptBody(10, 0, `[(secret) ${references(1500)}]`);
    const { document } = await opened(sharedOffsetPdf(1500, { trailer: ENCRYPT_TRAILER, value }).bytes);

    expect(objectOf(document, '10 0').value.text).toMatch(/^\[ <?\(?secret|^\[ <736563726574>/);
    expect(document.warnings).toContain(
      'Failed to parse object 1509 0: Encrypted objects that share an offset pass the inspection limit of 8 MiB in all.'
    );
    expect(limits(document).length).toBeGreaterThan(0);
  });

  it('keeps the object for the number in its header once the limit is used up', async () => {
    // About 650 copies reach the limit before the object's own number.
    const own = 999;
    const value = encryptBody(own, 0, `[(secret) ${references(1500)}]`);
    const text = Buffer.from(sharedOffsetPdf(1500, { trailer: ENCRYPT_TRAILER, value }).bytes).toString('latin1');
    // The same length, so every offset stays right.
    const renumbered = text.replace('\n10 0 obj\n', `\n${own} 0 obj`);
    const { document } = await opened(new Uint8Array(Buffer.from(renumbered, 'latin1')));

    expect(document.warnings.join()).toContain('Failed to parse object 998 0: Encrypted objects that share an offset');
    expect(objectOf(document, `${own} 0`)).toMatchObject({
      provenance: { type: 'file' },
      value: { items: expect.arrayContaining([{ text: expect.any(String), type: 'string', value: 'secret' }]) },
    });
  });

  it('counts only the copies it makes towards the limit', async () => {
    const large = encryptBody(10, 0, `<< /Length 0 >>\nstream\n${'x'.repeat(9 * 1024 * 1024)}\nendstream`);
    const fixture = sameOffsetPdf({
      objects: [
        [10, large],
        [20, encryptBody(21, 0, `${' '.repeat(1024)}<< /S (small) >>`)],
      ],
      sameOffset: [
        [11, 10],
        [21, 20],
      ],
      trailer: ENCRYPT_TRAILER,
    });
    const { document } = await opened(fixture.bytes);

    expect(document.warnings).toContain(
      'Failed to parse object 11 0: Encrypted objects that share an offset pass the inspection limit of 8 MiB in all.'
    );
    expect(objectOf(document, '21 0').value.text).toContain('<736d616c6c>');
  });

  it('leaves the whitespace before an object out of the limit', async () => {
    const fixture = spacedOffsetsPdf(20, { spaces: 1024 * 1024, trailer: ENCRYPT_TRAILER, value: '<< /S <00> >>' });
    const { document } = await opened(fixture.bytes);

    expect(document.warnings.join()).not.toContain('inspection limit');
  });

  it('shares objects whose strings the Identity crypt filter leaves as they are', async () => {
    const value = `[(plain) ${references(1500)}]`;
    const { document } = await opened(sharedOffsetPdf(1500, { trailer: PLAIN_STRINGS_TRAILER, value }).bytes);

    expect(limits(document)).toEqual([]);
    expect(objectOf(document, '1509 0').value).toBe(objectOf(document, '10 0').value);
  });

  it('keeps objects at their own offsets apart when each is the same reference', async () => {
    const count = 1100;
    const extra = Array.from({ length: 2 * count }, (_, index) => {
      return [10 + count + index, index < count ? `<< /Only ${10 + index} 0 R >>` : '4 0 R'];
    });
    const { document } = await opened(sharedOffsetPdf(count, { extra }).bytes);

    // The page names it too.
    expect(objectOf(document, '4 0').referencedBy).toHaveLength(count + 1);
    expect(objectOf(document, '4 0').warnings).toEqual([]);
  });

  it('sends a nested value once when its display text is cut short', async () => {
    const strings = `[${'(a) '.repeat(8000)}]`;
    const nested = (count: number) => {
      return sharedOffsetPdf(count, { value: `[${strings.repeat(40)}]` }).bytes;
    };

    const one = await opened(nested(1));
    const many = await opened(nested(8));

    expect(objectOf(one.document, '10 0').value.text).toContain('display text limit');
    expect(many.characters).toBeLessThan(one.characters * 1.5);
  });

  it('lists the actions of each field, and of the fields written inline in it', async () => {
    const script = (text: string) => {
      return `<< /S /JavaScript /JS (${text}) >>`;
    };

    const value = `<< /T (field) /A ${script('own')} /Kids [<< /T (kid) /A ${script('inline')} >>] >>`;
    const bytes = sharedOffsetPdf(3, { catalogue: `/AcroForm << /Fields [${references(3)} 10 0 R] >>`, value }).bytes;
    const { document } = await opened(bytes);
    const { actions, notes } = document.indexes!.actions;

    expect(
      actions.map(({ context, holderId }) => {
        return [context, holderId];
      })
    ).toEqual(
      ['10 0', '11 0', '12 0'].flatMap((id) => {
        return [
          ['Form field (field)', id],
          ['Form field (kid)', undefined],
        ];
      })
    );
    expect(notes).toEqual(['Form fields: 10 0 obj is reached more than once, so the walk stops there.']);
  });

  describe('actions in dictionaries written inline', () => {
    const script = (text: string) => {
      return `<< /S /JavaScript /JS (${text}) >>`;
    };

    const kids = `[<< /T (kid) /AA ${`<< /K ${script('inline')} >>`} >>]`;
    const repeated = 'Form fields: a dictionary is reached more than once, so the walk stops there.';
    const fields = '/AcroForm << /Fields [30 0 R 31 0 R] >>';

    it.each([
      [
        'lists both when two fields name arrays that share an offset',
        {
          catalogue: fields,
          objects: [
            [20, kids],
            [30, '<< /T (p) /Kids 20 0 R >>'],
            [31, '<< /T (q) /Kids 21 0 R >>'],
          ],
          sameOffset: [[21, 20]],
        },
        2,
        [],
      ],
      [
        'lists both when two branches of one field name them',
        {
          catalogue: '/AcroForm << /Fields [30 0 R] >>',
          objects: [
            [20, kids],
            [30, '<< /T (p) /Kids [<< /T (a) /Kids 20 0 R >> << /T (b) /Kids 21 0 R >>] >>'],
          ],
          sameOffset: [[21, 20]],
        },
        2,
        [],
      ],
      [
        'lists both when two script nodes name them',
        {
          catalogue: '/Names << /JavaScript << /Kids [30 0 R 31 0 R] >> >>',
          objects: [
            [20, `[<< /Names [(s) ${script('s')}] >>]`],
            [30, '<< /Kids 20 0 R >>'],
            [31, '<< /Kids 21 0 R >>'],
          ],
          sameOffset: [[21, 20]],
        },
        2,
        [],
      ],
      [
        'lists one when two fields that share an offset name one array',
        {
          catalogue: fields,
          objects: [
            [20, kids],
            [30, '<< /T (p) /Kids 20 0 R >>'],
          ],
          sameOffset: [[31, 30]],
        },
        1,
        [repeated],
      ],
    ])('%s', async (_name, fixture, count, notes) => {
      const { document } = await opened(sameOffsetPdf(fixture).bytes);
      const report = document.indexes!.actions;

      expect(report.actions).toHaveLength(count);
      expect(report.notes).toEqual(notes);
    });
  });

  it('notes each named destination node that repeats keys, and an array two nodes name', async () => {
    const catalogue = '/Names << /Dests << /Kids [30 0 R 31 0 R 32 0 R 33 0 R] >> >> /OpenAction << /S /GoTo /D (d) >>';
    const fixture = sameOffsetPdf({
      catalogue,
      objects: [
        [20, '[(e) [3 0 R /Fit]]'],
        [30, '<< /Names [(d) [3 0 R /Fit] 7 (x)] >>'],
        [32, '<< /Names 20 0 R >>'],
      ],
      sameOffset: [
        [31, 30],
        [33, 32],
      ],
    });
    const { document } = await opened(fixture.bytes);

    expect(document.indexes!.actions.notes).toEqual([
      'Named destinations: /Names in 30 0 obj has a key that is not a string. It is skipped.',
      'Named destinations: /Names in 31 0 obj repeats a key listed earlier. The first entry is used.',
      'Named destinations: /Names in 31 0 obj has a key that is not a string. It is skipped.',
      'Named destinations: /Names in 33 0 obj is an array already read, so it is skipped.',
    ]);
  });

  it('lists the font files each number leads to, through itself and its descendants', async () => {
    const fixture = sameOffsetPdf({
      objects: [
        [30, '<< /Type /Font /BaseFont /A /DescendantFonts [30 0 R 31 0 R 35 0 R] >>'],
        [35, '<< /Type /Font /FontDescriptor << /FontFile2 36 0 R >> >>'],
        [36, '<< /Length 1 >>\nstream\nx\nendstream'],
      ],
      sameOffset: [[31, 30]],
    });
    const { document } = await opened(fixture.bytes);
    const files = document.indexes!.downloads.map(([id, assets]) => {
      return [
        id,
        assets.map(({ filename }) => {
          return filename;
        }),
      ];
    });

    // Object 35 has no name of its own, so its file takes the name of the font that leads to it.
    expect(files).toEqual([
      ['30 0', ['A.ttf']],
      ['36 0', ['A.ttf', 'font-36-0.ttf']],
      ['31 0', ['A.ttf']],
      ['35 0', ['font-36-0.ttf']],
    ]);
  });

  // PDFium doesn't list these pages: 21 0 leads to an object whose header says 20 0, so it can't load page 2.
  it("lists the inspector's own pages for a /Pages dictionary written inline in an object two numbers share", async () => {
    const fixture = sameOffsetPdf({
      objects: [[20, '<< /Type /Pages /Count 1 /Kids [<< /Type /Pages /Count 1 /Kids [3 0 R] >>] >>']],
      pages: '<< /Type /Pages /Count 2 /Kids [20 0 R 21 0 R] >>',
      sameOffset: [[21, 20]],
    });
    const { document } = await opened(fixture.bytes);

    expect(document.pages).toEqual(['3 0', '3 0']);
    expect(document.warnings).toEqual(['Object 3 0: the page tree lists this page 2 times, as pages 1 and 2.']);
  });

  it('searches the keys of a shared value once', async () => {
    const { document } = await opened(sharedOffsetPdf(400, { value: `[<< /Needle 1 >> ${references(400)}]` }).bytes);
    const shared = objectOf(document, '10 0').value as Extract<PdfValue, { type: 'array' }>;
    const some = vi.spyOn(shared.items, 'some');

    expect(await searched(document, 'keys', 'needle')).toHaveLength(400);
    expect(some).toHaveBeenCalledTimes(1);
    expect(await searched(document, 'keys', 'missing')).toEqual([]);
    expect(some).toHaveBeenCalledTimes(2);
  });

  it('replaces a shared value that is too large to send in every record', async () => {
    const document = await new PdfInspector().open(sharedOffsetPdf(400).bytes);
    const unsendable = {
      ...objectOf(document, '10 0').value,
      toJSON: () => {
        throw new RangeError('Invalid string length');
      },
    } as PdfValue;
    const objects = document.objects.map((object) => {
      return object.objectNumber < 10 ? object : { ...object, value: unsendable };
    });
    const { document: received } = transferred({ ...document, objects });

    for (const id of ['10 0', '11 0', '409 0']) {
      const { value, warnings } = objectOf(received, id);

      expect(value.type).toBe('raw');
      expect(warnings.at(-1)).toMatch(/^Properties are too large to transfer/);
    }
  });
});
