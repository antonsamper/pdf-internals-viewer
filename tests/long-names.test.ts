import { afterEach, describe, expect, it, vi } from 'vitest';

import type { PdfDocumentInfo, PdfValue } from '../src/lib/pdf/types';

// @ts-expect-error shared JavaScript fixture generator
import { ENCRYPT_TRAILER, encryptBody } from '../scripts/fixtures/encrypt-fixture.mjs';
// @ts-expect-error shared JavaScript fixture generator
import { sameOffsetPdf } from '../scripts/fixtures/pdf-fixtures.mjs';
import { DocumentReceiver, DocumentTransfer } from '../src/lib/pdf/document-transfer';
import { PdfInspector } from '../src/lib/pdf/inspector';
import { documentIssues } from '../src/lib/pdf/issues';
import { MAX_HASHED_TEXT } from '../src/lib/pdf/limits';

/** The shortest name V8 hashes by its length alone, with `end` as its last characters. */
const longName = (end: string, length = MAX_HASHED_TEXT + 1) => {
  return end.padStart(length, 'A');
};

const open = (bodies: string[], options: { catalogue?: string; trailer?: string } = {}) => {
  const objects = bodies.map((body, index) => {
    return [10 + index, body];
  });

  return new PdfInspector().open(sameOffsetPdf({ objects, sameOffset: [], ...options }).bytes);
};

/** The document as the page gets it from the worker. */
const transferred = (document: PdfDocumentInfo) => {
  const sender = new DocumentTransfer(document);
  const receiver = new DocumentReceiver();

  for (let done = false; !done;) {
    const batch = sender.next();

    receiver.accept(structuredClone(batch.items));
    done = batch.done;
  }

  return receiver.finish();
};

const valuesOf = (document: PdfDocumentInfo) => {
  return document.objects
    .filter(({ objectNumber }) => {
      return objectNumber >= 10;
    })
    .map(({ value }) => {
      return value;
    });
};

const entriesOf = (value: PdfValue | undefined) => {
  return value?.type === 'dictionary'
    ? value.entries.map((entry) => {
        return [entry.key, entry.value.type === 'string' && entry.value.value];
      })
    : [];
};

/** Counts the Map and Set calls given a string V8 doesn't hash in full, whether or not the Map or Set holds it. */
const countLongKeys = () => {
  let count = 0;

  const watch = <T extends object>(prototype: T, method: keyof T & string) => {
    const original = prototype[method] as (...args: unknown[]) => unknown;

    vi.spyOn(prototype as Record<string, (...args: unknown[]) => unknown>, method).mockImplementation(function call(
      this: unknown,
      ...args: unknown[]
    ) {
      if (typeof args[0] === 'string' && args[0].length > MAX_HASHED_TEXT) {
        count++;
      }

      return original.apply(this, args);
    });
  };

  for (const method of ['get', 'set', 'has', 'delete'] as const) {
    watch(Map.prototype, method);
  }

  for (const method of ['add', 'has', 'delete'] as const) {
    watch(Set.prototype, method);
  }

  return () => {
    return count;
  };
};

describe('names longer than V8 hashes in full', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  // Each lookup of such a key costs more with every other one of its length, in some V8 versions even in an empty Map. Counting
  // the lookups finds that cost in any version, on a machine of any speed.
  it.each([
    [
      'a value',
      (name: string) => {
        return `/${name}`;
      },
    ],
    [
      'a key',
      (name: string) => {
        return `<< /${name} 1 >>`;
      },
    ],
    [
      'a /Type',
      (name: string) => {
        return `<< /Type /${name} >>`;
      },
    ],
    [
      'a /Subtype',
      (name: string) => {
        return `<< /Subtype /${name} >>`;
      },
    ],
  ])('are not looked up by their text as %s, from opening the file to showing it', async (_, body) => {
    const bodies = Array.from({ length: 20 }, (_item, index) => {
      return body(longName(String(index)));
    });
    const longKeys = countLongKeys();
    const document = transferred(await open(bodies));

    expect(longKeys()).toBe(0);
    expect(valuesOf(document)).toHaveLength(20);
  });

  it('are not looked up by their text as destinations of the catalogue when an action uses a short one', async () => {
    const long = Array.from({ length: 20 }, (_, index) => {
      return `/${longName(String(index))} [3 0 R /Fit]`;
    });
    const catalogue = `/Dests << ${long.join(' ')} /short [3 0 R /Fit] >> /OpenAction << /S /GoTo /D /short >>`;
    const longKeys = countLongKeys();
    const document = transferred(await open([], { catalogue }));

    expect(longKeys()).toBe(0);
    expect(document.indexes?.actions.actions).toMatchObject([{ target: { page: { id: '3 0' } } }]);
  });

  it('are not looked up by the text of the warnings that quote them when the document is sent', async () => {
    const words = Array.from({ length: 20 }, (_, index) => {
      return longName(String(index));
    });
    const document = await open(words);
    const quoting = document.objects.flatMap(({ warnings }) => {
      return warnings.filter((warning) => {
        return warning.length > MAX_HASHED_TEXT;
      });
    });
    const longKeys = countLongKeys();
    const received = transferred(document);

    expect(quoting).toHaveLength(20);
    expect(longKeys()).toBe(0);
    expect(received.objects).toEqual(document.objects);
  });

  it('are not looked up by the text of the warnings that quote them when Issues lists them', async () => {
    const words = Array.from({ length: 20 }, (_, index) => {
      return longName(String(index));
    });
    const document = transferred(await open(words));
    const longKeys = countLongKeys();
    const issues = documentIssues(document);

    expect(longKeys()).toBe(0);
    expect(
      issues.filter(({ evidence, objectId }) => {
        return objectId !== undefined && evidence.length > MAX_HASHED_TEXT;
      })
    ).toHaveLength(20);
  });

  it.each([
    ['with', true],
    ['without', false],
  ])('are listed once for each object that a warning quoting them is about, %s the numbers of long warnings', async (_, numbered) => {
    const document = transferred(await open(['1', '2']));
    const [first, second] = [longName('1'), longName('2')].map((name) => {
      return `Object 10 0: ${name}`;
    });
    const issues = documentIssues({
      ...document,
      indexes: numbered
        ? {
            ...document.indexes!,
            longWarnings: new Map([
              ['10 0', [0, 0, 1]],
              ['11 0', [0]],
            ]),
          }
        : undefined,
      objects: document.objects.map((object) => {
        return { ...object, warnings: { '10 0': [first, first, second], '11 0': [first] }[object.id] ?? [] };
      }),
      warnings: [first, first],
    });

    expect(
      issues.map(({ evidence, objectId }) => {
        return [objectId, evidence];
      })
    ).toEqual([
      ['10 0', first],
      ['10 0', second],
      ['11 0', first],
    ]);
  });

  it('keep their whole text, wherever they differ', async () => {
    const names = [
      longName('1'),
      longName('2'),
      `B${longName('1').slice(1)}`,
      // Either side of where the first piece ends, and in the last piece of three.
      `${longName('1', MAX_HASHED_TEXT)}A`,
      `${longName('', MAX_HASHED_TEXT)}1A`,
      longName('1', MAX_HASHED_TEXT * 2 + 1),
      longName('2', MAX_HASHED_TEXT * 2 + 1),
      longName('', MAX_HASHED_TEXT),
      longName('', MAX_HASHED_TEXT * 2),
    ];
    const document = await open(
      names.map((name) => {
        return `/${name}`;
      })
    );

    expect(
      valuesOf(transferred(document)).map((value) => {
        return value.type === 'name' && value.value;
      })
    ).toEqual(names);
  });

  it.each([
    [
      'a plain file',
      '',
      (body: string) => {
        return body;
      },
    ],
    [
      'an encrypted file',
      ENCRYPT_TRAILER,
      (body: string) => {
        return encryptBody(10, 0, body);
      },
    ],
  ])('match as keys in %s', async (_, trailer, encrypt) => {
    const [first, second] = [longName('1'), longName('2')];
    const [value] = valuesOf(await open([encrypt(`<< /${first} (one) /${second} (two) /${first} (three) >>`)], { trailer }));

    // The last value of a repeated key wins, in the place of the first.
    expect(entriesOf(value)).toEqual([
      [first, 'three'],
      [second, 'two'],
    ]);
  });
});
