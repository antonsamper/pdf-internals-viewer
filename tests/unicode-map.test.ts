import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { PdfInspector } from '../src/lib/pdf/inspector';
import { property } from '../src/lib/pdf/navigation';
import { unicodeMap } from '../src/lib/pdf/page-text';
import { legacyUnicodeMap } from './legacy-unicode-map';

const entries = (map: Map<string, string> | undefined) => {
  return map && [...map];
};

/** The inputs whose map, in insertion order, differs from the old parser's. */
const differences = (cmaps: string[]) => {
  return cmaps.filter((cmap) => {
    return JSON.stringify(entries(unicodeMap(cmap))) !== JSON.stringify(entries(legacyUnicodeMap(cmap)));
  });
};

const definedCount = (cmaps: string[]) => {
  return cmaps.filter((cmap) => {
    return legacyUnicodeMap(cmap) !== undefined;
  }).length;
};

/** Every sequence of up to `length` tokens from `alphabet`, joined without separators. */
const sequences = (alphabet: string[], length: number): string[] => {
  let level = [''];
  let all: string[] = [];

  for (let size = 1; size <= length; size++) {
    level = level.flatMap((prefix) => {
      return alphabet.map((token) => {
        return prefix + token;
      });
    });

    all = all.concat(level);
  }

  return all;
};

/** A small seeded generator, so every run checks the same inputs. */
const random = (seed: number) => {
  let state = seed;
  const next = () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;

    return state / 2_147_483_648;
  };

  return {
    int: (max: number) => {
      return Math.floor(next() * max);
    },
    pick: <T>(items: T[]): T => {
      return items[Math.floor(next() * items.length)];
    },
  };
};

type Random = ReturnType<typeof random>;
const SPACES = [' ', ' ', '\n', '\r\n', '\t', '\f', '\v', ' ', '  \n'];
const TARGETS = ['0041', '0062', '00660069', 'D83DDE00', 'D835DC00', '0020', '00E9', 'FB01', '006600660069', 'FFFF', '00'];

const hex = (value: number, width: number) => {
  return value.toString(16).toUpperCase().padStart(width, '0');
};

/** A `<…>` string, sometimes in lower case or with spaces inside, as producers write them. */
const hexString = (rng: Random, digits: string) => {
  const text = rng.int(4) ? digits : digits.toLowerCase();

  return `<${rng.int(6) ? text : text.split('').join(' ')}>`;
};

const rows = (rng: Random, kind: string, width: number, count: number) => {
  return Array.from({ length: count }, () => {
    const first = rng.int(200);
    const code = hexString(rng, hex(first, width));

    if (kind === 'bfchar') {
      return `${code}${rng.pick(SPACES)}${hexString(rng, rng.pick(TARGETS))}`;
    }

    const size = 1 + rng.int(4);
    const last = hexString(rng, hex(first + size - 1 - (rng.int(8) ? 0 : 2), width));
    const destination = rng.int(2)
      ? hexString(rng, rng.pick(['0041', '00FE', 'FFFE', 'D83DDE00', '0000']))
      : `[${Array.from({ length: size + (rng.int(8) ? 0 : 1) }, () => {
          return hexString(rng, rng.pick(TARGETS));
        }).join(rng.pick(SPACES))}]`;

    return [code, last, destination].join(rng.pick(SPACES));
  });
};

const block = (rng: Random, width: number) => {
  const kind = rng.pick(['bfchar', 'bfrange', 'bfchar', 'bfrange', 'codespacerange']);
  const count = 1 + rng.int(4);
  const lines =
    kind === 'codespacerange'
      ? Array.from({ length: count }, () => {
          return `${hexString(rng, hex(0, rng.int(6) ? width : width + 2))} ${hexString(rng, hex(255, width))}`;
        })
      : rows(rng, kind, rng.int(10) ? width : width + 2, count);
  const declared = rng.int(10) ? count : count + 1;

  return `${declared}${rng.pick(SPACES)}begin${kind}${rng.pick(SPACES)}${lines.join(rng.pick(SPACES))}${rng.pick(SPACES)}end${kind}`;
};

const MUTATIONS = ['<', '>', '[', ']', '%', 'x', '1', ' ', 'begin', 'end', 'usecmap', '\n'];

/** Deletes, inserts or repeats a little of `text` now and then, so some maps break in small ways. */
const mutate = (rng: Random, text: string) => {
  const at = rng.int(text.length + 1);
  const choice = rng.int(10);

  if (choice === 0) {
    return text.slice(0, at) + text.slice(at + 1 + rng.int(4));
  }

  if (choice === 1) {
    return text.slice(0, at) + rng.pick(MUTATIONS) + text.slice(at);
  }

  return choice === 2 ? text.slice(0, at) : text;
};

/** CMaps built from random blocks in the shapes producers write, some of them slightly broken. */
const generatedCmaps = (count: number) => {
  const rng = random(295);

  return Array.from({ length: count }, () => {
    const width = rng.pick([2, 2, 4, 4, 6, 8]);
    const header = rng.int(2) ? '/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n' : '';
    const comment = rng.int(5) ? '' : '% begin endbfchar 1 beginbfchar <00> <0041>\n';
    const blocks = Array.from({ length: 1 + rng.int(4) }, () => {
      return block(rng, width);
    }).join(rng.pick(SPACES));
    const footer = rng.int(2) ? '\nendcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n' : '';

    return mutate(rng, `${header}${comment}${blocks}${footer}`);
  });
};

/** Hand-written maps in the forms producers use, and the edge cases each part of the parser handles. */
const HAND_PICKED = [
  '1 beginbfchar <0001> <0048> endbfchar',
  '3 beginbfchar\n<0001> <0048>\n<0002> <0069>\n<0003> <00660069>\nendbfchar',
  '1 beginbfchar <00> <0048> endbfchar 2 beginbfrange <01> <02> <0069> <03> <04> [<00660069> <D83DDE00>] endbfrange',
  '1 begincodespacerange <0000> <FFFF> endcodespacerange 2 beginbfrange <0003> <0005> <0020> <0010> <0011> [<0041> <0042>] endbfrange',
  '1 begincodespacerange\n<00000000> <FFFFFFFF>\nendcodespacerange\n1 beginbfchar\n<00000001> <D835DC00>\nendbfchar',
  '1 beginbfrange <00> <01> <00FF> endbfrange',
  '1 beginbfrange <00> <01> <FFFF> endbfrange',
  '1 beginbfrange <00FE> <0101> <D83DDFFE> endbfrange',
  '1 beginbfrange <00> <FF> <0000> endbfrange',
  '1 beginbfchar <0 0 0 1> <0 0 4 1> endbfchar',
  '1 beginbfchar <00ab> <00e9> endbfchar',
  '1 beginbfchar <01>\u000b<0041>　endbfchar',
  '1beginbfchar <01> <0041> endbfchar',
  '1 beginbfchar <01> <0041> endbfchar\n% 1 beginbfchar <02> <0042> endbfchar\n',
  '1 beginbfchar <01> <0041> endbfchar 1 beginbfcharX',
  '1 beginbfchar <01> <0041> endbfchar beginbfrange <02> <02> <0042> endbfrange',
  '1 beginbfchar <01> <0041> 1 beginbfchar <02> <0042> endbfchar',
  '1 beginbfchar <01> <0041> endbfchar 1 beginbfrange <02> <02> <0042>',
  '1 beginbfrange <02> <02> <0042> 1 beginbfchar <01> <0041> endbfchar',
  '01 beginbfchar <01> <0041> endbfchar',
  `${'9'.repeat(400)} beginbfchar <01> <0041> endbfchar`,
  '1 beginbfchar <01> <0041> endbfchar 12345',
  '1 beginbfchar <01> <0041> endbfchar 2 begincodespacerange <00> <FF> <0000 endcodespacerange',
  '1 beginbfchar <01> <0041> endbfchar 1 begincodespacerange <00> x <FF> endcodespacerange',
  '1 beginbfchar <01> <0041> endbfchar 1 begincodespacerange <00> <FFFF> endcodespacerange',
  '1 beginbfchar <01> <0041> endbfchar 1 begincodespacerange <00> <FF>',
  '1 beginbfchar <01> <0041> endbfchar 1 begincodespacerange <> <FF> endcodespacerange',
  '1 beginbfchar <01> <0041> endbfchar 1 begincodespacerange <0000> <FF> <00> <FF> endcodespacerange',
  '1 beginbfrange <01> <02> [<0041>] endbfrange',
  '1 beginbfrange <01> <02> [<0041> <0042> x] endbfrange',
  '1 beginbfrange <01> <02> [<0041> <0042>]] endbfrange',
  '1 beginbfrange <01> <02> [<0041> <0042> endbfrange',
  '1 beginbfrange <01> <01> [] endbfrange',
  '1 beginbfrange <02> <01> <0041> endbfrange',
  '1 beginbfrange <000000> <FFFFFF> <0041> endbfrange',
  '2 beginbfchar <01> <0041> endbfchar',
  '1 beginbfchar <01> <0041> <02> endbfchar',
  '1 beginbfchar <01> <> endbfchar',
  '1 beginbfchar <01> <0041 endbfchar',
  '1 beginbfchar <01> <00G1> endbfchar',
  '2 beginbfchar <01> <0041> <01> <0042> endbfchar',
  '2 beginbfchar <01> <0041> <01> <0041> endbfchar',
  '1 beginbfchar <01> <0041> endbfchar\n1 beginbfchar <0102> <0042> endbfchar',
  '1 beginbfrange <00> <01> <0041> unexpected endbfrange',
  '2 begincodespacerange <00> <FF> <0000> <FFFF> endcodespacerange 1 beginbfrange <0000> <0001> <0041> endbfrange',
  '/Parent usecmap 1 beginbfchar <00> <0041> endbfchar',
  '1 beginbfchar <00> <0041> endbfchar\n%usecmap',
  '',
  '1',
  'beginbfchar endbfchar',
  '0 beginbfchar endbfchar',
  '0 beginbfchar endbfchar 1 beginbfchar <01> <0041> endbfchar',
];

/** The decoded text of every ToUnicode stream that a font in a PDF under `folder` refers to. */
const toUnicodeStreams = async (folder: string) => {
  const texts: string[] = [];

  for (const file of readdirSync(folder).filter((name) => {
    return name.endsWith('.pdf');
  })) {
    const inspector = new PdfInspector();
    // oxlint-disable-next-line react-doctor/async-await-in-loop -- one inspector per file, read in turn.
    const document = await inspector.open(new Uint8Array(readFileSync(join(folder, file))));
    const refs = new Set(
      document.objects.flatMap((object) => {
        const unicode = property(object.value, 'ToUnicode');

        return unicode?.type === 'reference' ? [unicode.ref] : [];
      })
    );

    for (const ref of refs) {
      // oxlint-disable-next-line react-doctor/async-await-in-loop -- one stream at a time from the same inspector.
      texts.push((await inspector.readStream(ref, 'decoded')).text);
    }
  }

  return texts;
};

describe('ToUnicode maps', () => {
  it('reads the hand-picked maps as the old parser did', () => {
    expect(definedCount(HAND_PICKED)).toBeGreaterThan(15);
    expect(differences(HAND_PICKED)).toEqual([]);
  });

  it('reads the ToUnicode maps in the sample PDFs as the old parser did', async () => {
    const cmaps = await toUnicodeStreams('public/samples');

    expect(definedCount(cmaps)).toBeGreaterThan(0);
    expect(differences(cmaps)).toEqual([]);
  });

  it('reads generated maps, some slightly broken, as the old parser did', () => {
    const cmaps = generatedCmaps(20_000);

    // Enough of them are well formed to compare maps, not only rejections.
    expect(definedCount(cmaps)).toBeGreaterThan(2000);
    expect(differences(cmaps)).toEqual([]);
  });

  it('reads every short sequence of CMap tokens as the old parser did', () => {
    const tokens = [
      '1',
      '2',
      ' ',
      '\n',
      ' ',
      'beginbfchar',
      'endbfchar',
      'beginbfrange',
      'endbfrange',
      'begincodespacerange',
      'endcodespacerange',
      '<01>',
      '<0041>',
      '<0 2>',
      '<>',
      '<01',
      '[',
      ']',
      '%x\n',
      'usecmap',
    ];
    const cmaps = sequences(tokens, 4).concat(
      sequences(['1 ', 'beginbfchar ', 'beginbfrange ', '<01> ', '<0041> ', '[', '] ', 'endbfchar ', 'endbfrange '], 6)
    );

    expect(definedCount(cmaps)).toBeGreaterThan(20);
    expect(differences(cmaps)).toEqual([]);
  });

  it('reads 256 KiB of digits and other crafted maps in well under a second', () => {
    const size = 256 * 1024;
    const crafted = [
      '1'.repeat(size),
      `1 beginbfchar <01> <0041> endbfchar ${'1'.repeat(size - 36)}`,
      '1 beginbfchar '.repeat(size / 16),
      `1 beginbfrange ${'<00> <00> ['.repeat(size / 11 - 3)}`,
      `1 beginbfchar <01> <0041> endbfchar 1 begincodespacerange ${'<00'.repeat(size / 3 - 20)}`,
      `1${' '.repeat(size)}`,
    ];
    const started = performance.now();
    const maps = crafted.map((cmap) => {
      return unicodeMap(cmap)?.size;
    });
    const elapsed = performance.now() - started;

    // The old parser took about 33 seconds on the digits alone, and twice that on the second map.
    expect(elapsed).toBeLessThan(1000);
    expect(maps).toEqual([undefined, 1, undefined, undefined, 1, undefined]);
  });
});
