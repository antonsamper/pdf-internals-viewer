import { describe, expect, it } from 'vitest';

import type { PdfObjectRecord, PdfValue } from '../src/lib/pdf/types';

import { nestedContentsPdf } from '../scripts/fixtures/pdf-fixtures.mjs';
import {
  contentInstructions,
  explainInstruction,
  isNumberToken,
  namedResource,
  resourceCategory,
  resourceContexts,
} from '../src/lib/pdf/content-stream';
import { PdfInspector } from '../src/lib/pdf/inspector';
import { property } from '../src/lib/pdf/navigation';
import { LINEAR_GROWTH, growth } from './growth';

const dict = (entries: Record<string, PdfValue>): PdfValue => {
  return {
    entries: Object.entries(entries).map(([key, value]) => {
      return { key, value };
    }),
    text: '<<>>',
    type: 'dictionary',
  };
};

const ref = (id: string): PdfValue => {
  return {
    ref: id,
    text: `${id} R`,
    type: 'reference',
  };
};

const name = (value: string): PdfValue => {
  return {
    text: `/${value}`,
    type: 'name',
    value,
  };
};

const record = (id: string, value: PdfValue): PdfObjectRecord => {
  return {
    generation: 0,
    id,
    kind: 'Dictionary',
    label: id,
    objectNumber: Number(id.split(' ')[0]),
    provenance: { reason: 'test', type: 'unknown' },
    referencedBy: [],
    references: [],
    source: '',
    value,
    warnings: [],
  };
};

describe('content instruction interpretation', () => {
  it('keeps operators in strings, arrays, dictionaries, hex data and comments opaque', () => {
    const text =
      '% fake /Wrong 99 Tf\nBT /F1 12 Tf (Hello \\( nested (Tf) text) Tj [(Do) -12 <5466>] TJ /Tag << /ActualText (Tf) >> BDC ET';
    const parsed = contentInstructions(text);

    expect(
      parsed.instructions.map((row) => {
        return row.operator;
      })
    ).toEqual(['BT', 'Tf', 'Tj', 'TJ', 'BDC', 'ET']);
    const font = parsed.instructions[1];

    expect(text.slice(font.start, font.end)).toBe('/F1 12 Tf');
    expect(explainInstruction(font)).toBe('Select font /F1 at size 12.');
    expect(parsed.incomplete).toBe(false);
  });

  it('stops at opaque inline images instead of treating image bytes as instructions', () => {
    const parsed = contentInstructions('q BI /W 1 /H 1 ID /Fake 12 Tf EI Q');

    expect(
      parsed.instructions.map((row) => {
        return row.operator;
      })
    ).toEqual(['q', 'BI']);
    expect(parsed.instructions[1].warning).toContain('stops at inline image data');
    expect(parsed.incomplete).toBe(true);
  });

  it('reports malformed/truncated values and unknown operators without claiming meaning', () => {
    expect(contentInstructions('BT (unfinished').incomplete).toBe(true);
    expect(contentInstructions('[1 2').incomplete).toBe(true);
    expect(explainInstruction(contentInstructions('1 mystery').instructions[0])).toContain('Unknown or unsupported');
    expect(contentInstructions('q Q q Q', 2).incomplete).toBe(true);
  });

  it('explains operators named after inherited object properties as unknown', () => {
    // Every property a plain object inherits, such as __proto__, constructor, toString, hasOwnProperty and valueOf.
    const inherited = Object.getOwnPropertyNames(Object.prototype);
    const parsed = contentInstructions(inherited.join('\n'));

    expect(
      parsed.instructions.map((row) => {
        return row.operator;
      })
    ).toEqual(inherited);
    for (const instruction of parsed.instructions) {
      expect(explainInstruction(instruction)).toBe('Unknown or unsupported operator; inspect the decoded bytes.');
      expect(resourceCategory(instruction.operator, 0, 1)).toBeUndefined();
    }
  });

  it('bounds deeply nested values and operand-heavy inputs', () => {
    expect(contentInstructions('['.repeat(12000) + '0' + ']'.repeat(12000) + ' TJ').instructions[0].operator).toBe('TJ');
    const parsed = contentInstructions('1 '.repeat(20000) + 'm');

    expect(parsed.incomplete).toBe(true);
    expect(parsed.instructions[0].tokens.length).toBeLessThanOrEqual(5000);
  });
});

// The number check the lexer used before, kept to show the scan classes every token the same way. Its backtracking is quadratic, so it only sees short tokens.
const legacyNumber = /^[+-]?(?:\d+\.?\d*|\.\d+)$/;

/** Every string up to `length` characters long over `alphabet`, the empty string included. */
const strings = (alphabet: string[], length: number): string[] => {
  let level = [''];
  let all = [''];

  for (let size = 1; size <= length; size++) {
    level = level.flatMap((prefix) => {
      return alphabet.map((char) => {
        return prefix + char;
      });
    });

    all = all.concat(level);
  }

  return all;
};

describe('number tokens', () => {
  it('classes every short token over signs, points, digits, exponents and letters as the old pattern did', () => {
    // ٣ is an Arabic-Indic digit, which `\d` without the u flag does not match.
    const tokens = strings(['+', '-', '.', '0', '7', 'e', 'E', 'a', '٣'], 6);
    const differences = tokens.filter((token) => {
      return isNumberToken(token) !== legacyNumber.test(token);
    });

    expect(tokens.length).toBeGreaterThan(500_000);
    expect(differences).toEqual([]);
  });

  it('classes hand-picked and longer tokens as the old pattern did', () => {
    const digits = '1'.repeat(4000);
    const tokens = [
      '',
      '0',
      '-0',
      '+17',
      '17.',
      '.5',
      '-.5',
      '+.',
      '-',
      '+',
      '.',
      '..5',
      '1.2.3',
      '1e5',
      '1E-5',
      '0x1F',
      '5-',
      '--5',
      '+-5',
      ' 5',
      '5 ',
      '١٢',
      '１２',
      'true',
      'null',
      digits,
      `-${digits}.${digits}`,
      `${digits}a`,
      `${digits}.`,
      `.${digits}`,
      `${digits}.${digits}a`,
      `${digits}..`,
      `a${digits}`,
    ];

    for (const token of tokens) {
      expect(isNumberToken(token), JSON.stringify(token.slice(0, 20))).toBe(legacyNumber.test(token));
    }
  });

  it('lexes a digit run that ends in a letter in linear time', async () => {
    const size = 64 * 1024;
    const digitRun = (length: number) => {
      return '1'.repeat(length - 1);
    };

    // A number pattern that backtracks takes 16 times as long for a run 4 times the length.
    expect(
      await growth(2 * 1024, digitRun, (run) => {
        // One pass over the smaller run takes microseconds, which is too short to measure.
        for (let repeat = 0; repeat < 800; repeat++) {
          contentInstructions(`${run}a`);
          contentInstructions(`${run.slice(1)}.a`);
        }
      })
    ).toBeLessThan(LINEAR_GROWTH);

    const run = digitRun(size);
    const letter = contentInstructions(`${run}a`);
    const point = contentInstructions(`${run.slice(1)}.a`);
    const number = contentInstructions(`${run} w`);

    expect(letter.instructions[0].tokens[0]).toMatchObject({ end: size, kind: 'operator' });
    expect(point.instructions[0].tokens[0].kind).toBe('operator');
    expect(
      number.instructions[0].tokens.map((token) => {
        return token.kind;
      })
    ).toEqual(['number', 'operator']);
  });
});

describe('resource name lookups', () => {
  it('looks up 1,500 names in a 100,000-entry font dictionary in well under a second', () => {
    const font = record('8 0', dict({ BaseFont: name('Helvetica') }));
    const fonts: PdfValue = {
      entries: Array.from({ length: 100_000 }, (_, index) => {
        return { key: `/F${index}`, value: ref(font.id) };
      }),
      text: '<<>>',
      type: 'dictionary',
    };
    const map = new Map([
      [font.id, font],
      ['4 0', record('4 0', fonts)],
    ]);
    const context = { id: '3 0', label: 'Page 1', path: ['/Resources'], resources: dict({ Font: ref('4 0') }) };
    const started = performance.now();
    const found = Array.from({ length: 1500 }, (_, index) => {
      return namedResource(context, 'Font', `/F${99_999 - index}`, map)?.id;
    });

    // Scanning the dictionary for each name took about 8 seconds.
    expect(performance.now() - started).toBeLessThan(1000);
    expect(new Set(found)).toEqual(new Set([font.id]));
    expect(namedResource(context, 'Font', '/F100000', map)).toBeUndefined();
  });

  it('uses the first entry when a resource dictionary repeats a name', () => {
    const first = record('8 0', dict({}));
    const second = record('9 0', dict({}));
    const fonts: PdfValue = {
      entries: [
        { key: '/F1', value: ref(first.id) },
        { key: 'F1', value: ref(second.id) },
      ],
      text: '<<>>',
      type: 'dictionary',
    };
    const context = { id: '3 0', label: 'Page 1', path: ['/Resources'], resources: dict({ Font: fonts }) };
    const map = new Map(
      [first, second].map((object) => {
        return [object.id, object];
      })
    );

    expect(namedResource(context, 'Font', '/F1', map)?.id).toBe(first.id);
    expect(property(fonts, 'F1')).toEqual(ref(first.id));
  });
});

describe('resource names that plain objects inherit', () => {
  it('resolves a resource named __proto__ like any other name, and finds no inherited ones', () => {
    const font = record('8 0', dict({ BaseFont: name('Helvetica') }));
    const fonts: PdfValue = { entries: [{ key: '/__proto__', value: ref(font.id) }], text: '<<>>', type: 'dictionary' };
    const context = { id: '3 0', label: 'Page 1', path: ['/Resources'], resources: dict({ Font: fonts }) };
    const map = new Map([[font.id, font]]);

    expect(namedResource(context, 'Font', '/__proto__', map)?.id).toBe(font.id);
    expect(namedResource(context, 'Font', '/constructor', map)).toBeUndefined();
    expect(namedResource(context, 'Font', '/toString', map)).toBeUndefined();
  });
});

describe('content resource provenance', () => {
  const fontA = record('8 0', dict({ BaseFont: name('Helvetica') }));
  const fontB = record('9 0', dict({ BaseFont: name('Courier') }));
  const parent = record('2 0', dict({ Resources: ref('3 0') }));
  const resourcesA = record('3 0', dict({ Font: ref('4 0') }));
  const fonts = record('4 0', dict({ F1: ref(fontA.id) }));
  const pageA = record('5 0', dict({ Contents: ref('10 0'), Parent: ref(parent.id) }));
  const pageB = record(
    '6 0',
    dict({
      Contents: ref('7 0'),
      Resources: dict({ Font: dict({ F1: ref(fontB.id) }) }),
    })
  );
  const contentArray = record('7 0', {
    items: [ref('10 0')],
    text: '[]',
    type: 'array',
  });
  const stream = record('10 0', dict({}));
  const map = new Map(
    [fontA, fontB, parent, resourcesA, fonts, pageA, pageB, contentArray, stream].map((object) => {
      return [object.id, object];
    })
  );
  const pages = [pageA.id, pageB.id];

  it('preserves distinct page scopes for a shared content stream, including inherited and indirect resources', () => {
    const contexts = resourceContexts(stream, map, pages);

    expect(
      contexts.map((context) => {
        return context.id;
      })
    ).toEqual(pages);
    expect(namedResource(contexts[0], 'Font', '/F#31', map)?.id).toBe(fontA.id);
    expect(namedResource(contexts[1], 'Font', '/F1', map)?.id).toBe(fontB.id);
    expect(resourceContexts(stream, map, pages, { id: pageB.id, number: 2 })[0].id).toBe(pageB.id);
  });

  it('offers a page listed more than once as one context, under its first number', () => {
    expect(
      resourceContexts(stream, map, [pageA.id, pageA.id, pageB.id]).map((context) => {
        return [context.id, context.label];
      })
    ).toEqual([
      [pageA.id, 'Page 1 resources'],
      [pageB.id, 'Page 3 resources'],
    ]);
  });

  it('names the context of a page listed more than once by the number it was opened under', () => {
    const [context] = resourceContexts(stream, map, [pageA.id, pageA.id, pageB.id], { id: pageA.id, number: 2 });

    expect([context.id, context.label]).toEqual([pageA.id, 'Page 2 resources']);
  });

  it('uses form-owned resources and never guesses missing nested invocation resources from a page', () => {
    const form = record(
      '11 0',
      dict({
        Resources: dict({ Font: dict({ F1: ref(fontB.id) }) }),
        Subtype: name('Form'),
      })
    );

    expect(namedResource(resourceContexts(form, map, pages, { id: pageA.id, number: 1 })[0], 'Font', '/F1', map)?.id).toBe(fontB.id);
    const unknown = record('12 0', dict({ Subtype: name('Form') }));

    expect(resourceContexts(unknown, map, pages, { id: pageA.id, number: 1 })[0].resources).toBeUndefined();
    expect(resourceContexts(unknown, map, pages, { id: pageA.id, number: 1 })[0].label).toContain('unknown');
  });

  it('does not interpret arbitrary streams and does not invent missing/cyclic resources', () => {
    expect(resourceContexts(record('13 0', dict({ Subtype: name('Image') })), map, pages)).toEqual([]);
    const cyclic = new Map(map).set('14 0', record('14 0', ref('14 0')));

    expect(namedResource({ id: 'context', label: 'test', path: [], resources: ref('14 0') }, 'Font', '/F1', cyclic)).toBeUndefined();
    expect(namedResource(resourceContexts(stream, map, pages)[0], 'Font', '/Missing', map)).toBeUndefined();
    expect(resourceCategory('Tf', 0, 2)).toBe('Font');
    expect(resourceCategory('BDC', 0, 2)).toBeUndefined();
    expect(resourceCategory('BDC', 1, 2)).toBe('Properties');
  });

  it('names the resource operand of each operator that uses one', () => {
    const cases: [string, number, number, string][] = [
      ['Do', 0, 2, 'XObject'],
      ['gs', 0, 2, 'ExtGState'],
      ['sh', 0, 2, 'Shading'],
      ['cs', 0, 2, 'ColorSpace'],
      ['CS', 0, 2, 'ColorSpace'],
      ['scn', 2, 3, 'Pattern'],
      ['SCN', 0, 1, 'Pattern'],
      ['DP', 1, 2, 'Properties'],
    ];

    for (const [operator, index, count, category] of cases) {
      expect(resourceCategory(operator, index, count)).toBe(category);
    }

    expect(resourceCategory('scn', 0, 3)).toBeUndefined();
    expect(resourceCategory('Do', 1, 2)).toBeUndefined();
    expect(resourceCategory(undefined, 0, 1)).toBeUndefined();
    expect(resourceCategory('constructor', 0, 1)).toBeUndefined();
    expect(resourceCategory('toString', 0, 1)).toBeUndefined();
  });
});

const array = (items: PdfValue[]): PdfValue => {
  return { items, text: '[]', type: 'array' };
};

const contentStream = (id: string): PdfObjectRecord => {
  return { ...record(id, dict({})), value: { entries: [], text: '<<>>', type: 'stream' } };
};

const objectMap = (records: PdfObjectRecord[]) => {
  return new Map(
    records.map((object) => {
      return [object.id, object];
    })
  );
};

const contextIds = (id: string, objects: Map<string, PdfObjectRecord>, pages: string[]) => {
  return resourceContexts(objects.get(id) ?? record(id, dict({})), objects, pages).map((context) => {
    return context.id;
  });
};

/** The page check `resourceContexts` used before each object was read once: it copied the visited set for every array item. */
const legacyContains = (
  value: PdfValue | undefined,
  id: string,
  objects: Map<string, PdfObjectRecord>,
  seen = new Set<string>(),
  depth = 0
): boolean => {
  if (!value || seen.size > 64 || depth > 64) {
    return false;
  }

  if (value.type === 'reference') {
    return legacyReference(value.ref, id, objects, seen, depth);
  }

  return (
    value.type === 'array' &&
    value.items.some((item) => {
      return legacyContains(item, id, objects, new Set(seen), depth + 1);
    })
  );
};

const legacyReference = (target: string, id: string, objects: Map<string, PdfObjectRecord>, seen: Set<string>, depth: number): boolean => {
  if (target === id) {
    return true;
  }

  if (seen.has(target)) {
    return false;
  }

  seen.add(target);

  return legacyContains(objects.get(target)?.value, id, objects, seen, depth + 1);
};

const legacyIds = (id: string, objects: Map<string, PdfObjectRecord>, pages: string[]) => {
  return pages.filter((page) => {
    const value = objects.get(page)?.value;

    return value && legacyContains(property(value, 'Contents'), id, objects);
  });
};

/** Pages that list a few content streams and indirect arrays, which reference each other, repeat entries and form cycles. */
const randomContents = (seed: number) => {
  let state = seed;
  const next = (limit: number) => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;

    return Math.floor(state / 65_536) % limit;
  };

  const ids = ['10 0', '11 0', '12 0', '13 0', '14 0', '15 0', '16 0', '17 0'];
  const entry = (): PdfValue => {
    const value = ref(ids[next(ids.length)]);

    return next(5) ? value : array([value]);
  };

  const entries = () => {
    return Array.from({ length: next(4) }, entry);
  };

  const records = ids.map((id, index) => {
    return index < 3 ? contentStream(id) : record(id, next(6) ? array(entries()) : entry());
  });
  const pages = ['1 0', '2 0', '3 0'].map((id) => {
    return record(id, dict({ Contents: next(3) ? array(entries()) : entry() }));
  });

  return {
    objects: objectMap([...records, ...pages]),
    pages: pages.map((page) => {
      return page.id;
    }),
  };
};

const fanOut = (id: string) => {
  return array(
    Array.from({ length: 16 }, () => {
      return ref(id);
    })
  );
};

describe('pages that draw a content stream', () => {
  const first = contentStream('10 0');
  const second = contentStream('11 0');
  const shared = record('20 0', array([ref(first.id), ref('21 0')]));
  const nested = record('21 0', ref('22 0'));
  const cycle = record('22 0', array([ref(second.id), ref(shared.id), ref('21 0')]));
  const pageA = record('1 0', dict({ Contents: array([ref(first.id), ref(first.id)]) }));
  const pageB = record('2 0', dict({ Contents: ref(shared.id) }));
  const pageC = record('3 0', dict({ Contents: array([array([ref(shared.id)]), ref(first.id), ref(shared.id)]) }));
  const pageD = record('4 0', dict({ Contents: ref('99 0') }));
  const objects = objectMap([first, second, shared, nested, cycle, pageA, pageB, pageC, pageD]);
  const pages = [pageA.id, pageB.id, pageC.id, pageD.id, pageB.id];

  it('lists the same pages as before for shared, repeated and cyclic /Contents graphs', () => {
    expect(contextIds(first.id, objects, pages)).toEqual(['1 0', '2 0', '3 0']);
    expect(contextIds(second.id, objects, pages)).toEqual(['2 0', '3 0']);
    expect(contextIds(cycle.id, objects, pages)).toEqual(['2 0', '3 0']);

    for (const id of [first.id, second.id, shared.id, nested.id, cycle.id, '99 0']) {
      // `pages` lists 2 0 twice, and a page is offered once.
      expect(contextIds(id, objects, pages), id).toEqual([...new Set(legacyIds(id, objects, pages))]);
    }

    expect(
      resourceContexts(first, objects, pages, { id: pageC.id, number: 3 }).map((context) => {
        return context.id;
      })
    ).toEqual(['3 0', '1 0', '2 0']);
  });

  it('lists the same pages as before for generated /Contents graphs', () => {
    for (let seed = 1; seed <= 2000; seed++) {
      const generated = randomContents(seed);

      for (const id of generated.objects.keys()) {
        expect(contextIds(id, generated.objects, generated.pages), `seed ${seed}, ${id}`).toEqual(
          legacyIds(id, generated.objects, generated.pages)
        );
      }
    }
  });

  it('finds a stream after many others in one array, and at the end of a long chain of indirect arrays', () => {
    const streams = Array.from({ length: 100 }, (_, index) => {
      return contentStream(`${index + 10} 0`);
    });
    const list = record(
      '200 0',
      array(
        streams.map((stream) => {
          return ref(stream.id);
        })
      )
    );
    const chain = Array.from({ length: 100 }, (_, index) => {
      return record(`${index + 300} 0`, array([index < 99 ? ref(`${index + 301} 0`) : ref(streams[99].id)]));
    });
    const graph = objectMap([
      ...streams,
      list,
      ...chain,
      record('1 0', dict({ Contents: ref(list.id) })),
      record('2 0', dict({ Contents: ref(chain[0].id) })),
    ]);

    expect(contextIds(streams[99].id, graph, ['1 0', '2 0'])).toEqual(['1 0', '2 0']);
    expect(contextIds(streams[0].id, graph, ['1 0', '2 0'])).toEqual(['1 0']);
  });

  it('reads each object in a /Contents graph at most once, however often pages and arrays list it', () => {
    const reads = new Map<string, number>();

    class CountingMap extends Map<string, PdfObjectRecord> {
      override get(id: string) {
        reads.set(id, (reads.get(id) ?? 0) + 1);

        return super.get(id);
      }
    }

    const chain = Array.from({ length: 8 }, (_, index) => {
      return record(`${index + 20} 0`, index < 7 ? fanOut(`${index + 21} 0`) : fanOut(second.id));
    });
    const pageIds = Array.from({ length: 50 }, (_, index) => {
      return `${index + 100} 0`;
    });
    const graph = new CountingMap([
      ...objectMap([first, second, ...chain]),
      ...pageIds.map((id): [string, PdfObjectRecord] => {
        return [id, record(id, dict({ Contents: array([ref(chain[0].id), ref(first.id), ref(chain[3].id)]) }))];
      }),
    ]);

    expect(contextIds(first.id, graph, pageIds)).toEqual(pageIds);
    // The first read of the stream is the test's own lookup of the object it asks about.
    expect(
      [
        first.id,
        second.id,
        ...chain.map((object) => {
          return object.id;
        }),
      ].map((id) => {
        return reads.get(id) ?? 0;
      })
    ).toEqual([1, 1, 1, 1, 1, 1, 1, 1, 1, 1]);
  });

  it('finds the pages of a stream behind eight indirect arrays that each list the next 16 times in well under a second', async () => {
    const document = await new PdfInspector().open(nestedContentsPdf().bytes);
    const graph = objectMap(document.objects);
    const started = performance.now();
    const ids = contextIds('4 0', graph, document.pages);
    const elapsed = performance.now() - started;

    // Copying the visited set for each array item walked 16 ** 7 paths here, which took about 20 seconds.
    expect(elapsed).toBeLessThan(1000);
    expect(ids).toEqual(['3 0']);
  });
});
