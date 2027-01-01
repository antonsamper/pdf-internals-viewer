import { deflateSync } from 'node:zlib';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { SearchOutcome, SearchRequest } from '../src/lib/pdf/document-search';
import type { PagesRead, PageTextHit } from '../src/lib/pdf/page-text-search';
import type { PdfDocumentInfo, PdfObjectRecord, PdfValue, StreamResult } from '../src/lib/pdf/types';

// @ts-expect-error shared plain JS fixture generator
import { ENCRYPT_TRAILER, ENCRYPT_TRAILER_RC4, encryptBody } from '../scripts/fixtures/encrypt-fixture.mjs';
// @ts-expect-error shared plain JS fixture generator
import { classicPdf } from '../scripts/fixtures/pdf-fixtures.mjs';
import { runDocumentSearch } from '../src/lib/pdf/document-search';
import { PdfInspector } from '../src/lib/pdf/inspector';
import { documentIssues } from '../src/lib/pdf/issues';
import { MAX_ARRAY_ITEMS, MAX_OBJECT_VALUES, PAGE_TEXT_MAPPING_MS } from '../src/lib/pdf/limits';
import { property } from '../src/lib/pdf/navigation';

const engineSearch = vi.hoisted(() => {
  return vi.fn();
});

vi.mock('../src/lib/pdf/page-text-search', () => {
  return { searchPageText: engineSearch };
});

const NOTICE = 'Showing the first 500 matches. Narrow your search.';
const PAGE_TEXT_NOTE =
  'Results are grouped by page. Source locations cover supported fonts and direct page streams; candidate streams are labelled. Scans without a text layer need OCR.';

const request = (scope: string, overrides: Partial<SearchRequest>): SearchRequest => {
  return {
    bytes: new Uint8Array(),
    checkStream: async () => {
      throw new Error('not used');
    },
    document: null,
    isCurrent: () => {
      return true;
    },
    objectMap: new Map(),
    objects: [],
    password: undefined,
    readStream: async () => {
      throw new Error('not used');
    },
    scope,
    signal: new AbortController().signal,
    term: 'x',
    ...overrides,
  };
};

const fonts = (count: number) => {
  return Array.from({ length: count }, (_, index) => {
    return record(`${index + 1} 0`, dictionary({}), { kind: 'Font', label: 'Font' });
  });
};

const name = (value: string): PdfValue => {
  return { text: `/${value}`, type: 'name', value };
};

const number = (value: number): PdfValue => {
  return { text: `${value}`, type: 'number', value };
};

const dictionary = (entries: Record<string, PdfValue>, type: 'dictionary' | 'stream' = 'dictionary'): PdfValue => {
  return {
    entries: Object.entries(entries).map(([key, value]) => {
      return { key, value };
    }),
    text: '<< >>',
    type,
  };
};

const record = (id: string, value: PdfValue, fields: Partial<PdfObjectRecord> = {}): PdfObjectRecord => {
  return { id, kind: 'Dictionary', label: 'Dictionary', objectNumber: Number.parseInt(id, 10), value, ...fields } as PdfObjectRecord;
};

const decodedStream = (id: string) => {
  return record(id, dictionary({}, 'stream'), { kind: 'Stream', label: 'Stream', stream: { filters: ['FlateDecode'], length: 1 } });
};

/** Serves the decoded text in `texts`; raw reads are empty, so only decoded reads can match. */
const streamReader = (texts: Record<string, string | Partial<StreamResult> | Error>) => {
  return vi.fn(async (objectId: string, mode: 'raw' | 'decoded'): Promise<StreamResult> => {
    const entry = texts[objectId];

    if (entry === undefined || entry instanceof Error) {
      throw entry ?? new Error(`${objectId} is not a stream`);
    }

    const { text = '', ...fields } = typeof entry === 'string' ? { text: entry } : entry;
    const shown = mode === 'decoded' ? text : '';

    return { bytes: new TextEncoder().encode(shown), mode, objectId, text: shown, truncated: false, ...fields };
  });
};

describe('search result limit', () => {
  it.each([
    ['objects', 500, ''],
    ['objects', 501, NOTICE],
  ])('%s search with %i matches', async (scope, count, message) => {
    const outcome = await runDocumentSearch(request(scope, { objects: fonts(count), term: 'font' }));

    expect(outcome?.found).toHaveLength(500);
    expect(outcome?.message).toBe(message);
  });

  it.each([
    [500, ''],
    [501, NOTICE],
  ])('byte search with %i matches', async (count, message) => {
    const outcome = await runDocumentSearch(request('text', { bytes: new TextEncoder().encode('x'.repeat(count)) }));

    expect(outcome?.found).toHaveLength(500);
    expect(outcome?.message).toBe(message);
  });

  it.each([
    [500, ''],
    [501, NOTICE],
  ])('decoded search with %i matching streams', async (count, message) => {
    const streams = fonts(count).map((object) => {
      return { ...object, stream: { filters: [], length: 1 } };
    });
    const outcome = await runDocumentSearch(
      request('decoded', {
        objects: streams,
        readStream: async (objectId) => {
          return { bytes: new TextEncoder().encode('x'), mode: 'decoded', objectId, text: 'x', truncated: false };
        },
      })
    );

    expect(outcome?.found).toHaveLength(500);
    expect(outcome?.message).toBe(message);
  });
});

describe('object search', () => {
  const objects = [
    record('1 0', dictionary({ Type: name('Catalog') }), { kind: 'Catalog', label: 'Root' }),
    record('12 0', dictionary({ Type: name('Font') }), { kind: 'Font', label: 'Helvetica' }),
    record('3 0', dictionary({ Type: name('Page') }), { kind: 'Page', label: 'Page 1' }),
  ];

  it.each([
    ['the object number', '12 0', ['12 0']],
    ['a reference', '12 0 r', ['12 0']],
    ['the label, ignoring case', 'HELVETICA', ['12 0']],
    ['the kind', 'catalog', ['1 0']],
  ])('finds objects by %s', async (_, term, ids) => {
    const outcome = await runDocumentSearch(request('objects', { objects, term }));

    expect(
      outcome?.found.map((result) => {
        return result.id;
      })
    ).toEqual(ids);
    expect(outcome?.message).toBe('');
  });

  it.each([
    ['17 0 obj', ['17 0']],
    ['17  0\tOBJ', ['17 0']],
    ['17 0obj', ['17 0']],
    ['17 1 obj', ['17 1']],
    ['9 0 obj', []],
    ['17 0', ['17 0', '117 0']],
    ['17 0 R', ['17 0', '117 0']],
    ['obj', ['20 0']],
  ])('finds the objects %j names', async (term, ids) => {
    const objects = [
      ...['17 0', '17 1', '117 0'].map((id) => {
        return record(id, dictionary({}));
      }),
      record('20 0', dictionary({}, 'stream'), { kind: 'ObjStm', label: 'ObjStm' }),
    ];
    const outcome = await runDocumentSearch(request('objects', { objects, term }));

    expect(
      outcome?.found.map(({ id }) => {
        return id;
      })
    ).toEqual(ids);
  });

  it('names each result and gives its object number', async () => {
    const outcome = await runDocumentSearch(request('objects', { objects, term: 'page' }));

    expect(outcome).toEqual({ found: [{ detail: '', id: '3 0', label: '3 0 obj', name: 'Page 1' }], message: '' });
  });

  it('returns nothing when no object matches', async () => {
    const outcome = await runDocumentSearch(request('objects', { objects, term: 'annotation' }));

    expect(outcome).toEqual({ found: [], message: '' });
  });
});

describe('object search by the name the lists show', () => {
  const image = { Height: number(800), Subtype: name('Image'), Width: number(1200) };
  const objects = [
    record('3 0', dictionary({ Type: name('Page') }), { kind: 'Page', label: 'Page' }),
    record('4 0', dictionary({ BaseFont: name('Font800'), Type: name('Font') }), { kind: 'Font', label: 'Font · TrueType' }),
    record('5 0', dictionary(image, 'stream'), { kind: 'XObject', label: 'XObject · Image' }),
    record('6 0', dictionary({ EF: dictionary({ F: name('x') }), F: name('Report 800.pdf') }), { kind: 'Filespec', label: 'Filespec' }),
    record('7 0', dictionary({ BaseFont: name('Pixel7x9'), Type: name('Font') }), { kind: 'Font', label: 'Font · Type3' }),
    record('8 0', dictionary({ Height: number(9), Subtype: name('Image'), Width: number(7) }, 'stream'), {
      kind: 'XObject',
      label: 'XObject · Image',
    }),
    record('800 0', dictionary({}), { kind: 'Metadata', label: 'Metadata · fonts and pages' }),
  ];
  const objectMap = new Map(
    objects.map((object) => {
      return [object.id, object];
    })
  );
  const document = { pages: ['3 0'] } as PdfDocumentInfo;

  it.each([
    ["a font's name", 'font80', ['4 0']],
    ["an image's size", '1200 × 800 IMAGE', ['5 0']],
    ["an image's size with an x", '1200 x 800', ['5 0']],
    ["an image's size without spaces", '1200X80', ['5 0']],
    ["an attachment's filename", 'report', ['6 0']],
    ['the type after a name', 'attachment', ['6 0']],
    ['a number, which finds no names', '800', ['800 0']],
    ['the start of an object number', '80', ['800 0']],
    ['a name that has an x between digits', '7x9', ['7 0', '8 0']],
    ['a type and names, each object once', 'font', ['4 0', '7 0', '800 0']],
    ['a page number, which finds no other page', 'page 11', []],
    ['the start of a page’s name, which finds no page', 'age 1', []],
  ])('looks for %s', async (_, term, ids) => {
    const outcome = await runDocumentSearch(request('objects', { document, objectMap, objects, term }));

    expect(
      outcome?.found.map(({ id }) => {
        return id;
      })
    ).toEqual(ids);
  });

  it('looks for names in Objects only', async () => {
    expect((await runDocumentSearch(request('keys', { document, objectMap, objects, term: 'report' })))?.found).toEqual([]);
  });

  it('puts names after the objects found by type, up to the result limit', async () => {
    const named = record('1000 0', dictionary({ BaseFont: name('Metadata') }), { kind: 'Font', label: 'Font' });
    const search = async (count: number) => {
      const typed = Array.from({ length: count }, (_, index) => {
        return record(`${index + 2000} 0`, dictionary({}), { kind: 'Metadata', label: 'Metadata' });
      });

      return runDocumentSearch(request('objects', { objects: [named, ...typed], term: 'metadata' }));
    };

    expect((await search(499))?.found.at(-1)?.id).toBe('1000 0');
    expect((await search(499))?.message).toBe('');
    expect((await search(500))?.found.at(-1)?.id).toBe('2499 0');
    expect((await search(500))?.message).toBe(NOTICE);
  });
});

describe('object search for a page by its number', () => {
  const objects = [
    record('3 0', dictionary({ Type: name('Page') }), { kind: 'Page', label: 'Page' }),
    record('4 0', dictionary({ Type: name('Page') }), { kind: 'Page', label: 'Page' }),
    record('5 0', dictionary({}), { label: 'Contents of page 2' }),
  ];
  const objectMap = new Map(
    objects.map((object) => {
      return [object.id, object];
    })
  );
  const document = { pages: ['4 0', '3 0', '2 0 /Kids[2]', '4 0', '99 0'] } as PdfDocumentInfo;
  const search = (term: string, scope = 'objects') => {
    return runDocumentSearch(request(scope, { document, objectMap, objects, term }));
  };

  it.each([
    ['Page 1', { detail: '', id: '4 0', label: '4 0 obj', name: 'Page 1', page: 1 }],
    ['page 04', { detail: '', id: '4 0', label: '4 0 obj', name: 'Page 4', page: 4 }],
    ['PAGE  4', { detail: '', id: '4 0', label: '4 0 obj', name: 'Page 4', page: 4 }],
  ])('finds the page Pages lists under the number in %s', async (term, result) => {
    expect(await search(term)).toEqual({ found: [result], message: '' });
  });

  it('puts the page before the objects that match the words', async () => {
    expect((await search('page 2'))?.found).toEqual([
      { detail: '', id: '3 0', label: '3 0 obj', name: 'Page 2', page: 2 },
      { detail: '', id: '5 0', label: '5 0 obj', name: 'Contents of page 2' },
    ]);
  });

  it.each(['page 0', 'page 3', 'page 5', 'page 6', `page ${'9'.repeat(400)}`, 'page -1', 'page 1.5', 'page iv', 'p. 1', 'page1'])(
    'finds no page for %s',
    async (term) => {
      expect(await search(term)).toEqual({ found: [], message: '' });
    }
  );

  it('leaves other object searches and key search alone', async () => {
    expect((await search('page'))?.found).toEqual([
      { detail: '', id: '3 0', label: '3 0 obj', name: 'Page 2', page: 2 },
      { detail: '', id: '4 0', label: '4 0 obj', name: 'Page 1', page: 1 },
      { detail: '', id: '5 0', label: '5 0 obj', name: 'Contents of page 2' },
    ]);
    expect((await search('page 1', 'keys'))?.found).toEqual([]);
  });
});

describe('dictionary key search', () => {
  const objects = [
    record('1 0', dictionary({ MediaBox: { items: [], text: '[]', type: 'array' }, Type: name('Page') }), { label: 'Page 1' }),
    record(
      '2 0',
      dictionary({
        Kids: {
          items: [{ text: '0', type: 'number', value: 0 }, dictionary({ Resources: dictionary({ Font: dictionary({}) }) })],
          text: '[]',
          type: 'array',
        },
      }),
      { label: 'Pages' }
    ),
    record('3 0', dictionary({ Filter: name('FlateDecode'), Length: { text: '9', type: 'number', value: 9 } }, 'stream'), {
      label: 'Stream',
    }),
    record('4 0', dictionary({ Subtype: name('MediaBox') }), { label: 'MediaBox as a value' }),
    record('5 0', dictionary({ 'A/B': name('X') }), { label: 'Decoded name with a slash' }),
  ];
  const ids = async (term: string) => {
    const outcome = await runDocumentSearch(request('keys', { objects, term }));

    return outcome?.found.map((result) => {
      return result.id;
    });
  };

  it('matches keys but not values, ignoring case', async () => {
    expect(await ids('mediabox')).toEqual(['1 0']);
  });

  it('ignores a leading slash in the term', async () => {
    expect(await ids('/MediaBox')).toEqual(['1 0']);
  });

  it('keeps a slash inside the term', async () => {
    expect(await ids('a/b')).toEqual(['5 0']);
  });

  it('finds keys in dictionaries nested inside arrays', async () => {
    expect(await ids('font')).toEqual(['2 0']);
  });

  it('finds keys in stream dictionaries', async () => {
    expect(await ids('filter')).toEqual(['3 0']);
  });

  it('labels results like object search', async () => {
    const outcome = await runDocumentSearch(request('keys', { objects, term: 'length' }));

    expect(outcome).toEqual({ found: [{ detail: '', id: '3 0', label: '3 0 obj', name: 'Stream' }], message: '' });
  });
});

describe('decoded stream search', () => {
  it('finds text in decoded streams, ignoring case, and skips objects without a stream', async () => {
    const readStream = streamReader({ '4 0': 'BT (Hello World) Tj ET', '5 0': 'BT (Other) Tj ET' });
    const outcome = await runDocumentSearch(
      request('decoded', {
        objects: [record('1 0', dictionary({})), decodedStream('4 0'), decodedStream('5 0')],
        readStream,
        term: 'WORLD',
      })
    );

    expect(outcome).toEqual({
      found: [
        {
          detail: 'Decoded stream text',
          id: '4 0',
          label: '4 0 obj',
          snippet: { after: ') Tj ET', before: 'BT (Hello ', match: 'World' },
        },
      ],
      message: '',
    });
    expect(readStream).not.toHaveBeenCalledWith('1 0', expect.anything());
  });

  it.each([
    ['fail to decode', { error: 'Unsupported filter' }],
    ['were cut short', { truncated: true }],
    ['come from cut-off data', { incomplete: true as const }],
  ])('marks results as partial when streams %s', async (_, failure) => {
    const outcome = await runDocumentSearch(
      request('decoded', {
        objects: [decodedStream('4 0'), decodedStream('5 0')],
        readStream: streamReader({ '4 0': { text: 'x', ...failure }, '5 0': 'x' }),
      })
    );

    expect(outcome?.found).toHaveLength(2);
    expect(outcome?.message).toBe('1 stream unsupported or incomplete. Results are partial.');
  });

  it('counts streams that could not be read', async () => {
    const outcome = await runDocumentSearch(
      request('decoded', {
        objects: [decodedStream('4 0'), decodedStream('5 0'), decodedStream('6 0')],
        readStream: streamReader({ '4 0': new Error('worker failed'), '5 0': new Error('worker failed'), '6 0': 'x' }),
      })
    );

    expect(outcome?.found).toHaveLength(1);
    expect(outcome?.message).toBe('2 streams unsupported or incomplete. Results are partial.');
  });

  describe('with a damaged stream keyword', () => {
    const DRAWN = 'BT (Hello) Tj ET';
    const damaged = `<< /Length ${DRAWN.length} >>\nstrexm\n${DRAWN}\nendstream`;
    const whole = damaged.replace('strexm', 'stream');
    const unsupported = '<< /Length 3 /Filter /LZWDecode >>\nstream\nabc\nendstream';
    const lostEnd = `<< /Length ${DRAWN.length} >>`;

    /** Searches a file with these objects from number 3, and lists the objects that Issues says have a damaged keyword. */
    const searchFile = async (bodies: string[], options = {}) => {
      const { bytes, offsets } = classicPdf(
        [
          [1, '<< /Type /Catalog /Pages 2 0 R >>'],
          [2, '<< /Type /Pages /Kids [] /Count 0 >>'],
          ...bodies.map((body, index) => {
            return [index + 3, body];
          }),
        ],
        options
      );
      const file = Buffer.from(bytes);

      bodies.forEach((body, index) => {
        if (body === lostEnd) {
          const end = file.indexOf('endobj', offsets.get(index + 3));

          file.fill(' ', end, end + 'endobj'.length);
        }
      });

      const inspector = new PdfInspector();
      const document = await inspector.open(new Uint8Array(file));
      const readStream = vi.fn(async (id: string, mode: 'raw' | 'decoded') => {
        return inspector.readStream(id, mode);
      });
      const outcome = await runDocumentSearch(request('decoded', { objects: document.objects, readStream, term: 'hello' }));

      expect(document.recovered).toBe(false);

      return {
        found: outcome?.found.map(({ id }) => {
          return id;
        }),
        listed: documentIssues(document)
          .filter(({ title }) => {
            return title === 'Start of data not marked properly';
          })
          .map(({ objectId }) => {
            return objectId;
          }),
        message: outcome?.message,
        read: readStream.mock.calls.map(([id]) => {
          return id;
        }),
      };
    };

    it.each([
      ['a misspelt keyword', damaged],
      ['no keyword', damaged.replace('strexm\n', '')],
    ])('says its results are partial for %s', async (_, body) => {
      expect(await searchFile([body])).toEqual({
        found: [],
        listed: ['3 0'],
        message: '1 stream unsupported or incomplete. Results are partial.',
        read: [],
      });
    });

    it('counts it with the streams it cannot decode', async () => {
      expect(await searchFile([damaged, unsupported, whole, lostEnd])).toEqual({
        found: ['5 0'],
        listed: ['3 0'],
        message: '2 streams unsupported or incomplete. Results are partial.',
        read: ['4 0', '5 0'],
      });
    });

    it('counts it once when another object number leads to it', async () => {
      const { listed, message } = await searchFile([damaged], { sameOffset: new Map([[4, 3]]) });

      expect(listed).toEqual(['3 0']);
      expect(message).toBe('1 stream unsupported or incomplete. Results are partial.');
    });

    it.each([
      ['a dictionary', '<< /Length 16 >>'],
      ['a dictionary that has only lost its endobj', lostEnd],
    ])('leaves the note out for %s', async (_, body) => {
      expect(await searchFile([body, whole])).toEqual({ found: ['4 0'], listed: [], message: '', read: ['4 0'] });
    });

    it.each([
      ['before', `${NOTICE} 1 stream unsupported or incomplete. Results are partial.`],
      ['after', NOTICE],
    ])('counts only what it reached when the object comes %s the result limit', async (place, message) => {
      const streams = fonts(501).map(({ id }) => {
        return decodedStream(id);
      });
      const object = record('999 0', dictionary({}), { damagedKeyword: true });
      const outcome = await runDocumentSearch(
        request('decoded', {
          objects: place === 'before' ? [object, ...streams] : [...streams, object],
          readStream: async (objectId) => {
            return { bytes: new TextEncoder().encode('x'), mode: 'decoded', objectId, text: 'x', truncated: false };
          },
        })
      );

      expect(outcome?.message).toBe(message);
    });

    it('gives no note once the search is cancelled', async () => {
      const outcome = await runDocumentSearch(
        request('decoded', {
          isCurrent: () => {
            return false;
          },
          objects: [record('4 0', dictionary({}), { damagedKeyword: true })],
        })
      );

      expect(outcome).toBeNull();
    });
  });

  it('reports both the result limit and the partial results', async () => {
    const outcome = await runDocumentSearch(
      request('decoded', {
        objects: [
          decodedStream('0 0'),
          ...fonts(501).map((object) => {
            return decodedStream(object.id);
          }),
        ],
        readStream: async (objectId) => {
          if (objectId === '0 0') {
            throw new Error('worker failed');
          }

          return { bytes: new TextEncoder().encode('x'), mode: 'decoded', objectId, text: 'x', truncated: false };
        },
      })
    );

    expect(outcome?.found).toHaveLength(500);
    expect(outcome?.message).toBe(`${NOTICE} 1 stream unsupported or incomplete. Results are partial.`);
  });

  it('stops reading streams once it has more matches than it shows', async () => {
    const readStream = streamReader({
      ...Object.fromEntries(
        fonts(501).map((object) => {
          return [object.id, 'x'];
        })
      ),
      '999 0': new Error('worker failed'),
    });
    const outcome = await runDocumentSearch(
      request('decoded', {
        objects: [
          ...fonts(501).map((object) => {
            return decodedStream(object.id);
          }),
          decodedStream('999 0'),
        ],
        readStream,
      })
    );

    expect(outcome?.message).toBe(NOTICE);
    expect(readStream).not.toHaveBeenCalledWith('999 0', expect.anything());
  });

  it('stops when the search is no longer current', async () => {
    const outcome = await runDocumentSearch(
      request('decoded', {
        isCurrent: () => {
          return false;
        },
        objects: [decodedStream('4 0')],
        readStream: streamReader({ '4 0': 'x' }),
      })
    );

    expect(outcome).toBeNull();
  });
});

describe('original byte search', () => {
  const file = new TextEncoder().encode('%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n');
  const search = (scope: string, term: string, bytes = file) => {
    return runDocumentSearch(request(scope, { bytes, term }));
  };

  it('finds every occurrence with its offset, length and surrounding bytes', async () => {
    const outcome = await search('text', 'obj');

    expect(outcome).toEqual({
      found: [
        {
          detail: '3 original file bytes',
          label: '0xD',
          range: { end: 16, start: 13 },
          snippet: { after: '·<< /Type /Catalog >>·endobj·', before: '%PDF-1.7·1 0 ', match: 'obj' },
        },
        {
          detail: '3 original file bytes',
          label: '0x29',
          range: { end: 44, start: 41 },
          snippet: { after: '·', before: '…1 0 obj·<< /Type /Catalog >>·end', match: 'obj' },
        },
      ],
      message: '',
    });
  });

  it('labels offsets in upper-case hex', async () => {
    expect((await search('text', 'Catalog'))?.found[0]?.label).toBe('0x1B');
  });

  it('matches the whole term, with the same case', async () => {
    expect((await search('text', 'Cats'))?.found).toEqual([]);
    expect((await search('text', 'catalog'))?.found).toEqual([]);
  });

  it('finds a term at the very end of the file', async () => {
    const outcome = await search('text', 'EOF', new TextEncoder().encode('%%EOF'));

    expect(outcome?.found).toEqual([expect.objectContaining({ range: { end: 5, start: 2 } })]);
  });

  it('describes a single byte match in the singular', async () => {
    const outcome = await search('text', '%');

    expect(outcome?.found[0]?.detail).toBe('1 original file byte');
  });

  it('accepts Latin-1 characters up to 255 in byte text', async () => {
    const outcome = await search('text', 'ÿé', Uint8Array.from([0x41, 0xff, 0xe9]));

    expect(outcome?.found[0]?.range).toEqual({ end: 3, start: 1 });
  });

  it.each(['€', 'a€'])('rejects byte text %s with characters above 255', async (term) => {
    await expect(search('text', term)).rejects.toThrow(
      'Original byte-text search accepts Latin-1 characters (0–255). Use decoded search for stream content.'
    );
  });

  it('finds hex bytes, ignoring spaces and case, and shows the match in hex', async () => {
    const outcome = await search('hex', ' 50 4 4 ');

    expect(outcome?.found).toEqual([
      {
        detail: '2 original file bytes',
        label: '0x1',
        range: { end: 3, start: 1 },
        snippet: { after: ' 46 2D 31 2E 37 0A…', before: '25 ', match: '50 44' },
      },
    ]);
    expect((await search('hex', '2f 54'))?.found).toHaveLength(1);
    expect((await search('hex', '2F 54'))?.found).toHaveLength(1);
  });

  it('accepts any whitespace between hex bytes', async () => {
    expect((await search('hex', '25\u300050'))?.found).toEqual([expect.objectContaining({ range: { end: 2, start: 0 } })]);
  });

  it.each(['xx 25', '25 xx', '255'])('rejects incomplete or non-hex input "%s"', async (term) => {
    await expect(search('hex', term)).rejects.toThrow('Enter complete hex bytes, for example 25 50 44 46.');
  });

  it('stops before scanning when the search is no longer current', async () => {
    const outcome = await runDocumentSearch(
      request('text', {
        bytes: new TextEncoder().encode('x'),
        isCurrent: () => {
          return false;
        },
      })
    );

    expect(outcome).toBeNull();
  });

  it('checks again for cancellation while scanning a large file', async () => {
    let checks = 0;
    // Longer than the stretch the scan covers between cancellation checks.
    const bytes = new Uint8Array(150_000);
    const outcome = await runDocumentSearch(
      request('text', {
        bytes,
        isCurrent: () => {
          checks++;

          return checks === 1;
        },
      })
    );

    expect(outcome).toBeNull();
  });
});

const stream = (content: string, lost = 0) => {
  const whole = deflateSync(Buffer.from(content, 'latin1'));
  const data = whole.subarray(0, whole.length - lost);

  return Buffer.concat([Buffer.from(`<< /Length ${data.length} /Filter /FlateDecode >>\nstream\n`), data, Buffer.from('\nendstream')]);
};

const opened = async (bytes: Uint8Array) => {
  const inspector = new PdfInspector();
  const document = await inspector.open(bytes);
  const readStream = vi.fn(async (id: string, mode: 'raw' | 'decoded') => {
    return inspector.readStream(id, mode);
  });

  return {
    bytes,
    checkStream: vi.fn(async (id: string) => {
      return inspector.readStream(id, 'decoded', 'check');
    }),
    document,
    objectMap: new Map(
      document.objects.map((object) => {
        return [object.id, object];
      })
    ),
    objects: document.objects,
    readStream,
  };
};

/** Two pages that share content stream 6, which draws the term; page 1 also draws stream 4, which doesn't. */
const pageTextFile = async (replaced: Record<number, Buffer | string> = {}) => {
  const objects: [number, Buffer | string][] = [
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R 7 0 R] /Count 2 /Resources << /Font << /F1 5 0 R >> >> >>'],
    [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents [4 0 R 6 0 R] >>'],
    [4, stream('BT /F1 12 Tf 72 700 Td (Nothing here) Tj ET')],
    [5, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'],
    [6, stream('BT /F1 12 Tf 72 680 Td (Find the term) Tj ET')],
    [7, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 6 0 R >>'],
    [8, '<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>'],
  ];
  const bodies = { ...Object.fromEntries(objects), ...replaced };
  const file = classicPdf(
    Object.entries(bodies).map(([number, body]) => {
      return [Number(number), body];
    })
  );

  return opened(file.bytes);
};

const direct = (contents: number) => {
  return `<< /Type /Page /MediaBox [0 0 612 792] /Contents ${contents} 0 R >>`;
};

const kids = (list: string, count = 2) => {
  return `<< /Type /Pages /Kids ${list} /Count ${count} /Resources << /Font << /F1 5 0 R >> >> >>`;
};

const pageIds = (outcome: SearchOutcome) => {
  return outcome?.found.map((result) => {
    return result.pageText?.pageId;
  });
};

const hit = (objectNumber: number, fields: Partial<PageTextHit> = {}): PageTextHit => {
  return { count: 1, matches: [], objectNumber, snippet: 'Find the term', ...fields };
};

/** The engine's answer; like the real engine, it reports when it has loaded. The files here use object numbers up to 8. */
const engineFinds = (
  hits: PageTextHit[],
  pages: [number, number][] = [],
  limited = false,
  repeated = false,
  nextObjectNumber: number | null = 9,
  read?: PagesRead
) => {
  engineSearch.mockImplementationOnce(async (...args: unknown[]) => {
    (args[4] as { onEngineReady?: () => void } | undefined)?.onEngineReady?.();

    return { hits, limited, nextObjectNumber, pages: new Map(pages), read, repeated };
  });
};

describe('page text search', () => {
  beforeEach(() => {
    engineSearch.mockReset();
  });

  it.each([
    ['no document', null],
    ['a locked document', { locked: true }],
  ])('asks for the PDF to be unlocked with %s', async (_, document) => {
    await expect(runDocumentSearch(request('pageText', { document: document as SearchRequest['document'] }))).rejects.toThrow(
      'Unlock the PDF before searching page text.'
    );
    expect(engineSearch).not.toHaveBeenCalled();
  });

  it('returns one result per page with its matches and text sources', async () => {
    const file = await pageTextFile();
    const context = { after: ' here', before: 'Find the ', match: 'term' };

    engineFinds(
      [hit(3, { context, count: 2 }), hit(7)],
      [
        [3, 1],
        [7, 2],
      ]
    );
    const signal = new AbortController().signal;
    const outcome = await runDocumentSearch(request('pageText', { ...file, password: 'secret', signal, term: 'term' }));

    expect(engineSearch).toHaveBeenCalledWith(
      file.bytes,
      'term',
      'secret',
      signal,
      expect.objectContaining({ loadMs: expect.any(Number) })
    );
    expect(outcome?.message).toBe(PAGE_TEXT_NOTE);
    expect(
      outcome?.found.map(({ detail, label, snippet }) => {
        return { detail, label, snippet };
      })
    ).toEqual([
      { detail: '2 text matches', label: 'Page 1', snippet: context },
      { detail: '1 text match', label: 'Page 2', snippet: { after: '', before: '', match: 'Find the term' } },
    ]);
    expect(outcome?.found[0]?.pageText).toMatchObject({
      contentsLimited: false,
      count: 2,
      matches: [],
      pageId: '3 0',
      pageNumber: 1,
      snippet: 'Find the term',
      sourcesLimited: false,
    });
  });

  it('lists the streams that draw the term before candidate streams', async () => {
    const file = await pageTextFile();

    engineFinds([hit(3)], [[3, 1]]);
    const outcome = await runDocumentSearch(request('pageText', { ...file, term: 'term' }));

    expect(
      outcome?.found[0]?.pageText?.sources.map((source) => {
        return [source.id, source.ranges.length > 0];
      })
    ).toEqual([
      ['6 0', true],
      ['4 0', false],
    ]);
  });

  it('reads a stream shared by several pages once', async () => {
    const file = await pageTextFile();

    engineFinds([hit(3), hit(7)]);
    await runDocumentSearch(request('pageText', { ...file, term: 'term' }));

    expect(
      file.readStream.mock.calls.filter(([id]) => {
        return id === '6 0';
      })
    ).toHaveLength(1);
  });

  it('parses a ToUnicode map that several fonts on several pages share once per search', async () => {
    const cmap = '1 begincodespacerange <0000> <FFFF> endcodespacerange 1 beginbfrange <0001> <0004> <0074> endbfrange';
    const file = classicPdf([
      [1, '<< /Type /Catalog /Pages 2 0 R >>'],
      [2, '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 /Resources << /Font << /F1 6 0 R /F2 7 0 R /F3 8 0 R >> >> >>'],
      [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 5 0 R >>'],
      [4, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 5 0 R >>'],
      [5, stream('BT /F2 12 Tf 72 700 Td <0001000200030004> Tj ET')],
      [6, '<< /Type /Font /Subtype /Type0 /BaseFont /A /ToUnicode 9 0 R >>'],
      [7, '<< /Type /Font /Subtype /Type0 /BaseFont /B /ToUnicode 9 0 R >>'],
      [8, '<< /Type /Font /Subtype /Type0 /BaseFont /C /ToUnicode 9 0 R >>'],
      [9, stream(cmap)],
    ]);
    const inspector = new PdfInspector();
    const document = await inspector.open(file.bytes);
    let parses = 0;
    const readStream = async (id: string, mode: 'raw' | 'decoded') => {
      const result = await inspector.readStream(id, mode);

      // The parser reads `text` once, so counting reads of it counts parses.
      return {
        ...result,
        get text() {
          parses += id === '9 0' ? 1 : 0;

          return result.text;
        },
      };
    };

    const search = async () => {
      engineFinds([hit(3), hit(4)]);

      return runDocumentSearch(
        request('pageText', {
          document,
          objectMap: new Map(
            document.objects.map((object) => {
              return [object.id, object];
            })
          ),
          objects: document.objects,
          readStream,
          term: 'tuvw',
        })
      );
    };

    const outcome = await search();

    expect(parses).toBe(1);
    expect(
      outcome?.found.map((result) => {
        return result.pageText?.sources[0]?.ranges.length;
      })
    ).toEqual([1, 1]);
    await search();
    expect(parses).toBe(2);
  });

  it("numbers pages as the engine does, and by the document's page order when it doesn't say", async () => {
    const file = await pageTextFile();

    engineFinds([hit(3), hit(7)], [[3, 5]]);
    const outcome = await runDocumentSearch(request('pageText', { ...file, term: 'term' }));

    expect(
      outcome?.found.map((result) => {
        return result.label;
      })
    ).toEqual(['Page 5', 'Page 2']);
  });

  it.each([
    [
      'pages of both kinds',
      [hit(8), hit(9, { count: 2 }), hit(10), hit(3)],
      ['3 0'],
      4,
      '3 text matches on 2 pages without objects of their own are left out, because the inspector can’t tell which page in Pages they are on. 1 text match on 1 page is left out, because the inspector can’t tell which page in Pages it is on.',
    ],
    [
      'a page without an object of its own',
      [hit(9)],
      [],
      1,
      '1 text match on 1 page without an object of its own is left out, because the inspector can’t tell which page in Pages it is on.',
    ],
    [
      'objects that are not pages in the file',
      [hit(8, { count: 2 }), hit(6)],
      [],
      3,
      '3 text matches on 2 pages are left out, because the inspector can’t tell which page in Pages they are on.',
    ],
  ])('leaves out and counts matches on %s', async (_, hits, ids, leftOut, note) => {
    const file = await pageTextFile();

    engineFinds(hits);
    const outcome = await runDocumentSearch(request('pageText', { ...file, term: 'term' }));

    expect(pageIds(outcome)).toEqual(ids);
    expect(outcome?.leftOut).toBe(leftOut);
    expect(outcome?.message).toBe(`${note} ${PAGE_TEXT_NOTE}`);
  });

  it('leaves every match out when nothing shows which page numbers PDFium made up', async () => {
    const file = await pageTextFile();

    engineFinds(
      [hit(3), hit(7)],
      [
        [3, 1],
        [7, 2],
      ],
      false,
      false,
      null
    );
    const outcome = await runDocumentSearch(request('pageText', { ...file, term: 'term' }));

    expect(outcome).toMatchObject({ found: [], leftOut: 2 });
    expect(outcome?.message).toContain('Not every page was checked');
    expect(outcome?.message).not.toContain('of their own');
  });

  it.each([
    ['without /Type', ''],
    ['with another /Type', '/Type /Template'],
  ])('lists a match on a page %s', async (_, type) => {
    const file = await pageTextFile({ 3: `<< ${type} /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 6 0 R >>` });

    engineFinds(
      [hit(3), hit(7)],
      [
        [3, 1],
        [7, 2],
      ]
    );
    const outcome = await runDocumentSearch(request('pageText', { ...file, term: 'term' }));

    expect(pageIds(outcome)).toEqual(['3 0', '7 0']);
    expect(outcome).toMatchObject({ leftOut: 0, message: PAGE_TEXT_NOTE });
    expect(outcome?.found[0]).toMatchObject({ label: 'Page 1', pageText: { pageNumber: 1, sources: [{ id: '6 0' }] } });
  });

  it.each<[string, Record<number, string>]>([
    ['written directly in /Kids', { 2: kids(`[${direct(6)} 7 0 R]`) }],
    ['whose made-up number is that of a page outside the page tree', { 2: kids(`[${direct(6)} 7 0 R]`), 9: direct(4) }],
    ['whose made-up number is that of a page further on', { 2: kids(`[${direct(6)} 7 0 R 9 0 R]`, 3), 9: direct(4) }],
    ['that Pages does not list', { 2: kids('[7 0 R]', 1) }],
  ])('leaves out a match on a page %s', async (_, replaced) => {
    const file = await pageTextFile(replaced);

    engineFinds(
      [hit(9), hit(7)],
      [
        [9, 1],
        [7, 2],
      ]
    );
    const outcome = await runDocumentSearch(request('pageText', { ...file, term: 'term' }));

    expect(pageIds(outcome)).toEqual(['7 0']);
    expect(outcome?.leftOut).toBe(1);
  });

  it.each([
    [1, 'Showing 1 page for the first 500 text matches. '],
    [2, 'Showing 2 pages for the first 500 text matches. '],
  ])('says how many pages the first 500 matches cover when cut off on %i page(s)', async (pages, prefix) => {
    const file = await pageTextFile();

    engineFinds([hit(3, { count: 300 }), hit(7, { count: 200 })].slice(0, pages), [], true);
    const outcome = await runDocumentSearch(request('pageText', { ...file, term: 'term' }));

    expect(outcome?.message).toBe(`${prefix}${PAGE_TEXT_NOTE}`);
  });

  it('stops when the search is no longer current', async () => {
    const file = await pageTextFile();

    engineFinds([hit(3)]);
    const outcome = await runDocumentSearch(
      request('pageText', {
        ...file,
        isCurrent: () => {
          return false;
        },
        term: 'term',
      })
    );

    expect(outcome).toBeNull();
    expect(file.readStream).not.toHaveBeenCalled();
  });

  it('stops reading a page once the search is cancelled', async () => {
    const file = await pageTextFile();
    let checks = 0;

    engineFinds([hit(3)]);
    const outcome = await runDocumentSearch(
      request('pageText', {
        ...file,
        isCurrent: () => {
          checks++;

          return checks === 1;
        },
        term: 'term',
      })
    );

    expect(outcome).toBeNull();
    expect(file.readStream).not.toHaveBeenCalled();
  });

  it('says the results may be partial when a stream on a page it found is cut off', async () => {
    const file = await pageTextFile();
    const read = file.readStream.getMockImplementation()!;

    file.readStream.mockImplementation(async (id, mode) => {
      return { ...(await read(id, mode)), incomplete: true as const };
    });

    engineFinds([hit(3)]);
    const outcome = await runDocumentSearch(request('pageText', { ...file, term: 'term' }));

    expect(outcome?.found).toHaveLength(1);
    expect(outcome?.message).toBe(`2 streams on the pages searched are cut off or damaged, so results may be partial. ${PAGE_TEXT_NOTE}`);
  });

  describe('on pages without a match', () => {
    const CUT = '1 stream on the pages searched is cut off or damaged, so results may be partial.';
    const UNCHECKED = 'Not every page was checked for cut-off or damaged streams, so results may be partial.';
    const drawn = Array.from({ length: 40 }, (_, line) => {
      return `BT /F1 12 Tf 72 ${760 - line * 13} Td (line ${line * 7919}) Tj ET\n`;
    }).join('');
    const bothPages: [number, number][] = [
      [3, 1],
      [7, 2],
    ];
    const messageFor = async (
      replaced: Record<number, Buffer | string>,
      hits: PageTextHit[] = [],
      pages = bothPages,
      { limited = false, repeated = false, ...overrides }: Partial<SearchRequest> & { limited?: boolean; repeated?: boolean } = {}
    ) => {
      const file = await pageTextFile(replaced);

      engineFinds(hits, pages, limited, repeated);
      const outcome = await runDocumentSearch(request('pageText', { ...file, term: 'term', ...overrides }));

      return { file, message: outcome?.message };
    };

    it('says the results may be partial when a content stream lost its end, from a check that gives no bytes', async () => {
      const { file, message } = await messageFor({ 4: stream(drawn, 60) });

      expect(message).toBe(CUT);
      expect(file.readStream).not.toHaveBeenCalled();
      expect(await file.checkStream('4 0')).toMatchObject({ bytes: new Uint8Array(), incomplete: true, text: '' });
    });

    it('says so when another page has a match', async () => {
      expect((await messageFor({ 4: stream(drawn, 60) }, [hit(7)])).message).toBe(`${CUT} ${PAGE_TEXT_NOTE}`);
    });

    it.each([
      ['damaged so that nothing inflates', '<< /Length 16 /Filter /FlateDecode >>\nstream\nnot flate at all\nendstream'],
      ['cut off after its first 2 bytes', '<< /Length 2 /Filter /FlateDecode >>\nstream\nx\x9c\nendstream'],
    ])('says so for a stream %s', async (_, body) => {
      expect((await messageFor({ 4: Buffer.from(body, 'latin1') })).message).toBe(CUT);
    });

    it('counts a damaged stream that two pages share once', async () => {
      expect((await messageFor({ 6: stream(drawn, 60) })).message).toBe(CUT);
    });

    it.each([
      ['whole streams', { 4: stream(drawn) }],
      ['an empty stream', { 4: '<< /Length 0 /Filter /FlateDecode >>\nstream\n\nendstream' }],
      ['an empty stream whose /Length counts the end-of-line', { 4: '<< /Length 1 /Filter /FlateDecode >>\nstream\n\nendstream' }],
      ['a filter the inspector cannot decode', { 4: '<< /Length 3 /Filter /LZWDecode >>\nstream\nabc\nendstream' }],
      ['a damaged stream that no page draws', { 8: stream(drawn, 60) }],
    ])('leaves the note out for %s', async (_, replaced: Record<number, Buffer | string>) => {
      expect((await messageFor(replaced)).message).toBe('');
    });

    it.each([
      ['a damaged stream keyword', '<< /Length 5 >>\nstrexm\nhello\nendstream', CUT],
      ['no stream keyword', '<< /Length 5 >>\nhello\nendstream', CUT],
      ['only a dictionary', '<< >>', UNCHECKED],
      ['only a number', '7', UNCHECKED],
      ['only a reference to the stream', '8 0 R', UNCHECKED],
      ['an array inside the array', '[8 0 R]', UNCHECKED],
      ['null', 'null', ''],
    ])('checks a page whose /Contents array leads to %s', async (_, body, message) => {
      expect((await messageFor({ 4: body, 8: stream(drawn) })).message).toBe(message);
    });

    it('counts a damaged stream keyword that two pages share once, without decoding it', async () => {
      const { file, message } = await messageFor({ 6: '<< /Length 5 >>\nstrexm\nhello\nendstream' });

      expect(message).toBe(CUT);
      expect(file.checkStream).toHaveBeenCalledTimes(1);
      expect(file.checkStream).toHaveBeenCalledWith('4 0');
    });

    it.each([
      ['null', ''],
      ['[]', ''],
      ['[null 6 0 R]', ''],
      ['8 0 R', ''],
      ['9 0 R', UNCHECKED],
      ['<< /Length 5 >>', UNCHECKED],
      ['(text)', UNCHECKED],
      ['[[6 0 R]]', UNCHECKED],
      ['10 0 R', UNCHECKED],
    ])('checks a page with /Contents %s', async (value, message) => {
      const page = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${value} >>`;

      expect((await messageFor({ 3: page, 8: '[6 0 R]', 10: '[6 0 R 10 0 R]' })).message).toBe(message);
    });

    it('checks only the pages the engine searched', async () => {
      const replaced = { 4: stream(drawn, 60) };

      // Page object 3 isn't in the page tree the engine read.
      expect((await messageFor(replaced, [], [[7, 1]])).message).toBe('');
      // The search reached its match limit on page 1 (object 7), before object 3.
      expect(
        (
          await messageFor(
            replaced,
            [hit(7)],
            [
              [3, 2],
              [7, 1],
            ],
            { limited: true }
          )
        ).message
      ).toBe(`Showing 1 page for the first 500 text matches. ${PAGE_TEXT_NOTE}`);
    });

    // PDFium gives a page written in /Kids a number the file doesn't use.
    const directFirst: [number, number][] = [
      [9, 1],
      [7, 2],
    ];

    it.each<[string, Record<number, string>, [number, number][]]>([
      ['without /Type /Page', { 3: '<< /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>' }, bothPages],
      ['written directly in /Kids', { 2: kids(`[${direct(4)} 7 0 R]`) }, directFirst],
      ['written in a node directly in /Kids', { 2: kids(`[<< /Count 1 /Kids [${direct(4)}] >> 7 0 R]`) }, directFirst],
      ['written in a /Kids array that is an object', { 2: kids('8 0 R'), 8: `[${direct(4)} 7 0 R]` }, directFirst],
    ])('checks a page %s', async (_, replaced, pages) => {
      expect((await messageFor({ ...replaced, 4: stream(drawn, 60) }, [], pages)).message).toBe(CUT);
      expect((await messageFor(replaced, [], pages)).message).toBe('');
    });

    it.each<[string, Record<number, string>, [number, number][]]>([
      ['a page the inspector does not list', {}, [[20, 3]]],
      [
        'a content stream that is not indexed',
        { 3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 12 0 R >>' },
        bothPages,
      ],
    ])('says it did not check every page for %s', async (_, replaced, pages) => {
      expect((await messageFor(replaced, [], pages)).message).toBe(UNCHECKED);
    });

    it('says it did not check every page when PDFium leaves out a page and one is written directly in /Kids', async () => {
      const replaced = { 2: kids(`[${direct(4)} ${direct(8)} 7 0 R]`), 8: stream(drawn, 60) };

      expect((await messageFor(replaced, [], directFirst)).message).toBe(UNCHECKED);

      // The number PDFium makes up can be that of an object it doesn't read, such as a font or a page outside the page tree.
      for (const body of ['<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>', direct(6)]) {
        // oxlint-disable-next-line react-doctor/async-await-in-loop -- each search takes the engine's next answer.
        expect((await messageFor({ ...replaced, 9: body }, [], directFirst)).message).toBe(UNCHECKED);
      }
    });

    it('says it did not check a cut-off stream whose filter is a reference', async () => {
      const cut = stream(drawn, 60).toString('latin1').replace('/Filter /FlateDecode', '/Filter 8 0 R');

      expect(cut).toContain('/Filter 8 0 R');
      expect((await messageFor({ 4: Buffer.from(cut, 'latin1'), 8: '/FlateDecode' })).message).toBe(UNCHECKED);
    });

    it.each([
      ['leaves the note out for an empty stream', '', 0, 32, ''],
      ['leaves the note out for an empty stream whose /Length counts the end-of-line', '', 2, 34, ''],
      ['gives the note for a stream cut to the length of an empty one', drawn, 'cut', 32, CUT],
      ['says it did not check a stream with only an initialisation vector, which may be empty,', drawn, 'cut', 16, UNCHECKED],
    ])('%s in an AES-encrypted file', async (_, content, extra, length, message) => {
      const body = content ? stream(content) : '<< /Length 0 /Filter /FlateDecode /Title 40 0 R >>\nstream\n\nendstream';
      const whole = Number(/\/Length (\d+)/.exec(encryptBody(4, 0, body))![1]);
      const file = await opened(
        classicPdf(
          [
            [1, '<< /Type /Catalog /Pages 2 0 R >>'],
            [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
            [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>'],
            [4, encryptBody(4, 0, body, { extraStreamBytes: extra === 'cut' ? length - whole : extra })],
          ],
          { trailer: ENCRYPT_TRAILER }
        ).bytes
      );

      expect(file.document.encrypted).toBe(true);
      expect(file.objectMap.get('4 0')?.stream?.length).toBe(length);
      engineFinds([], [[3, 1]]);
      expect((await runDocumentSearch(request('pageText', file)))?.message).toBe(message);
    });

    it('gives the note for a stream cut to 32 bytes in an RC4-encrypted file', async () => {
      // RC4 keeps the length, so data cut before it's encrypted is the same as data cut after.
      const cut = stream(drawn, deflateSync(Buffer.from(drawn)).length - 32);
      const file = await opened(
        classicPdf(
          [
            [1, '<< /Type /Catalog /Pages 2 0 R >>'],
            [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
            [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>'],
            [4, encryptBody(4, 0, cut, { algorithm: 'RC4-128' })],
          ],
          { trailer: ENCRYPT_TRAILER_RC4 }
        ).bytes
      );

      expect(file.objectMap.get('4 0')?.stream?.length).toBe(32);
      engineFinds([], [[3, 1]]);
      expect((await runDocumentSearch(request('pageText', file)))?.message).toBe(CUT);
    });

    it.each([
      ['the page tree lists a page twice', '[7 0 R 3 0 R 7 0 R]'],
      ['only PDFium lists a page twice', '[7 0 R 3 0 R]'],
    ])('checks every page when a search stopped at its limit and %s', async (_, listed) => {
      // The last match can be on page 3, after the page with the cut-off stream.
      const { message } = await messageFor(
        { 2: kids(listed), 4: stream(drawn, 60) },
        [hit(7)],
        [
          [7, 1],
          [3, 2],
        ],
        { limited: true, repeated: true }
      );

      expect(message).toBe(`Showing 1 page for the first 500 text matches. ${CUT} ${PAGE_TEXT_NOTE}`);
    });

    it("checks the object PDFium names when the inspector's page list has another page at that number", async () => {
      // Page object 3 also draws stream 4, and the page the inspector lists first doesn't.
      const replaced = { 2: kids('[7 0 R]'), 4: stream(drawn, 60) };

      expect((await messageFor(replaced, [], [[3, 1]])).message).toBe(CUT);
    });

    it('checks a page written directly in /Kids when PDFium gives it the number of another object', async () => {
      const { message } = await messageFor({ 2: kids(`[${direct(4)} 7 0 R]`), 4: stream(drawn, 60), 9: direct(6) }, [], directFirst);

      expect(message).toBe(CUT);
    });

    it('says it did not check a page written in a /Kids array that the value limits cut short', async () => {
      const values = `[${'0 '.repeat(MAX_ARRAY_ITEMS)}]`.repeat(Math.ceil(MAX_OBJECT_VALUES / MAX_ARRAY_ITEMS));
      const root = `<< /Type /Pages /Count 3 /Resources << /Font << /F1 5 0 R >> >> /Other [${values}] /Kids [7 0 R ${direct(4)} 3 0 R] >>`;
      const file = await opened((await pageTextFile({ 2: root, 4: stream(drawn, 60) })).bytes);
      const listed = file.objectMap.get('2 0')?.value;

      // The dictionary is dropped from the array, so the entry after it has its index.
      expect(listed && property(listed, 'Kids')).toMatchObject({ items: [{ ref: '7 0' }, { ref: '3 0' }], omitted: expect.any(Number) });
      expect(file.document.pages).toEqual(['7 0', '2 0 /Kids[1]', '3 0']);
      engineFinds(
        [],
        [
          [7, 1],
          [9, 2],
        ]
      );
      expect((await runDocumentSearch(request('pageText', file)))?.message).toBe(UNCHECKED);
    });

    it('says it did not check a page written too deep in /Kids for its place to give every step', async () => {
      const deep = Array.from({ length: 12 }).reduce<string>((node) => {
        return `<< /Type /Pages /Count 1 /Kids [${node}] >>`;
      }, direct(4));
      // Page object 8 isn't in the page tree, and PDFium can make up its number for the deep page.
      const file = await pageTextFile({ 2: kids(`[${deep} 7 0 R]`), 4: stream(drawn, 60), 8: direct(6) });

      expect(file.document.pages[0]).toContain('…');

      for (const madeUp of [8, 9]) {
        engineFinds(
          [],
          [
            [madeUp, 1],
            [7, 2],
          ],
          false,
          false,
          8
        );
        // oxlint-disable-next-line react-doctor/async-await-in-loop -- each search takes the engine's next answer.
        expect((await runDocumentSearch(request('pageText', file)))?.message).toBe(UNCHECKED);
      }
    });

    it('leaves room to open other large streams after several searches of a large file', async () => {
      const large = deflateSync(Buffer.alloc(31 * 1024 * 1024, 32));
      const body = Buffer.concat([
        Buffer.from(`<< /Length ${large.length} /Filter /FlateDecode >>\nstream\n`),
        large,
        Buffer.from('\nendstream'),
      ]);
      const contents = [4, 6, 9];
      const others = [10, 11, 12, 13];
      const file = await opened(
        classicPdf([
          [1, '<< /Type /Catalog /Pages 2 0 R >>'],
          [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
          [3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents [${contents.join(' 0 R ')} 0 R] >>`],
          ...[...contents, ...others].map((number) => {
            return [number, body];
          }),
        ]).bytes
      );

      for (let search = 0; search < 3; search++) {
        engineFinds([], [[3, 1]]);
        expect((await runDocumentSearch(request('pageText', file)))?.found).toEqual([]);
      }

      // The most the document can hold: four of these streams come to 124 of its 128 MiB.
      for (const number of others) {
        expect(await file.readStream(`${number} 0`, 'decoded')).toMatchObject({ byteLength: 31 * 1024 * 1024 });
      }

      expect((await file.readStream('4 0', 'decoded')).error).toContain('128 MiB total decoded-data limit');
    });

    describe('what it says about their text', () => {
      const textFor = async (read: PagesRead, replaced: Record<number, Buffer | string> = {}, overrides: Partial<SearchRequest> = {}) => {
        const file = await pageTextFile(replaced);

        engineFinds([], bothPages, false, false, 9, read);

        return runDocumentSearch(request('pageText', { ...file, term: 'term', ...overrides }));
      };

      it('counts the pages without text, and gives the start of the first text', async () => {
        const outcome = await textFor({ blank: [3], first: { objectNumber: 7, text: '\n Total:\r\n\u00a39,250.00\u0011 ' }, unread: 0 });

        expect(outcome?.searchedText).toEqual({
          blank: 1,
          formFields: false,
          pages: 2,
          partial: false,
          sample: { page: 2, text: 'Total: £9,250.00⟨U+0011⟩' },
          unknown: 0,
        });
      });

      it('shows ordinary spaces as one space, and characters without a width or with a direction as code points', async () => {
        const text = 'Net\u00a0total:\t\u2003\u3000£9\u202f250 a\u200bb\u202ec';
        const outcome = await textFor({ blank: [], first: { objectNumber: 3, text }, unread: 0 });

        expect(outcome?.searchedText?.sample?.text).toBe('Net total: £9 250 a⟨U+200B⟩b⟨U+202E⟩c');
      });

      it('cuts a long text, and leaves out the number of a page it cannot place', async () => {
        const outcome = await textFor({ blank: [], first: { objectNumber: 9, text: 'a'.repeat(5000) }, unread: 0 });

        expect(outcome?.searchedText?.sample).toEqual({ page: undefined, text: `${'a'.repeat(200)}…` });
      });

      it.each<[string, Record<number, Buffer | string>, number, number]>([
        ['one page has a damaged stream', { 4: stream(drawn, 60) }, 1, 1],
        ['one page has a damaged stream keyword', { 4: '<< /Length 5 >>\nstrexm\nhello\nendstream' }, 1, 1],
        ['both pages share a damaged stream', { 6: stream(drawn, 60) }, 0, 2],
        ['a content stream of one page is missing', { 3: '<< /Type /Page /Parent 2 0 R /Contents 12 0 R >>' }, 1, 1],
      ])('draws no conclusion from a page without text when %s', async (_, replaced, without, unknown) => {
        expect((await textFor({ blank: [3, 7], unread: 0 }, replaced))?.searchedText).toMatchObject({ blank: without, unknown });
      });

      it('draws no conclusion from pages whose streams could not be checked', async () => {
        const checkStream = vi.fn().mockRejectedValue(new Error('PDF inspection was cancelled.'));

        expect((await textFor({ blank: [3, 7], unread: 0 }, {}, { checkStream }))?.searchedText).toMatchObject({ blank: 0, unknown: 2 });
      });

      it('counts a page written directly in /Kids', async () => {
        const file = await pageTextFile({ 2: kids(`[${direct(4)} 7 0 R]`) });

        engineFinds([], directFirst, false, false, 9, { blank: [9, 7], unread: 0 });
        expect((await runDocumentSearch(request('pageText', file)))?.searchedText).toMatchObject({ blank: 2, unknown: 0 });
      });

      it('counts only the pages whose text was read', async () => {
        expect((await textFor({ blank: [3], unread: 1 }))?.searchedText).toEqual({
          blank: 1,
          formFields: false,
          pages: 1,
          partial: true,
          sample: undefined,
          unknown: 0,
        });
      });

      it.each([
        ['a text field', '<< /FT /Tx /T (name) >>', true],
        ['a list', '<< /FT /Ch /T (country) >>', true],
        ['a signature', '<< /FT /Sig /T (signature) >>', false],
        ['a tick box', '<< /FT /Btn /T (agree) >>', false],
        ['a form XObject', '<< /Type /XObject /Subtype /Form >>', false],
      ])('says whether the PDF has fields that hold text when it has %s', async (_, field, formFields) => {
        expect((await textFor({ blank: [], unread: 0 }, { 8: field }))?.searchedText).toMatchObject({ formFields });
      });

      it('says nothing until the pages are checked', async () => {
        const onFound = vi.fn();

        await textFor({ blank: [3, 7], unread: 0 }, {}, { onFound });
        expect(onFound.mock.calls[0][0]).not.toHaveProperty('searchedText');
      });
    });

    describe('while the check runs', () => {
      const held = () => {
        let release!: (result: StreamResult) => void;
        const checkStream = vi.fn(() => {
          return new Promise<StreamResult>((resolve) => {
            release = resolve;
          });
        });

        return {
          checkStream,
          release: (fields: Partial<StreamResult> = {}) => {
            return release({ bytes: new Uint8Array(), mode: 'decoded', objectId: '', text: '', truncated: false, ...fields });
          },
        };
      };

      /** Page 7 has a match, and its content stream is the only one checked. */
      const searching = async (overrides: Partial<SearchRequest> = {}) => {
        const file = await pageTextFile({ 2: kids('[7 0 R]') });
        const { checkStream, release } = held();
        const onFound = vi.fn();
        const settled = vi.fn();

        engineFinds([hit(7)], [[7, 1]]);
        const search = Promise.resolve(
          runDocumentSearch(request('pageText', { ...file, checkStream, onFound, term: 'term', ...overrides }))
        );

        void search.then(settled);

        await vi.waitFor(
          () => {
            return expect(checkStream).toHaveBeenCalledTimes(1);
          },
          { timeout: 20_000 }
        );

        return { onFound, release, search, settled };
      };

      it('gives the matches first, then the final note', async () => {
        const { onFound, release, search, settled } = await searching();

        expect(onFound).toHaveBeenCalledTimes(1);
        const [[shown]] = onFound.mock.calls;

        expect(shown).toMatchObject({ found: [{ label: 'Page 1' }], message: PAGE_TEXT_NOTE });
        expect(settled).not.toHaveBeenCalled();
        release({ incomplete: true });
        const outcome = await search;

        expect(outcome?.message).toBe(`${CUT} ${PAGE_TEXT_NOTE}`);
        expect(outcome?.found).toBe(shown.found);
        expect(onFound).toHaveBeenCalledTimes(1);
      });

      it('keeps the matches when the check is stopped, without waiting for the stream being decoded', async () => {
        const stop = new AbortController();
        const { search } = await searching({ stopCheck: stop.signal });

        stop.abort();
        expect(await search).toMatchObject({ found: [{ label: 'Page 1' }], message: `${UNCHECKED} ${PAGE_TEXT_NOTE}` });
      });

      it('gives nothing more once a newer search has replaced it', async () => {
        let current = true;
        const { onFound, release, search } = await searching({
          isCurrent: () => {
            return current;
          },
        });

        current = false;
        release({ incomplete: true });
        expect(await search).toBeNull();
        expect(onFound).toHaveBeenCalledTimes(1);
      });
    });

    it('says when it could not check every page', async () => {
      const checkStream = vi.fn().mockRejectedValue(new Error('PDF inspection was cancelled.'));

      expect((await messageFor({}, [], bothPages, { checkStream })).message).toBe(UNCHECKED);
    });
  });

  it('stops mapping at the time budget, keeps every page and says the results may be partial', async () => {
    const file = await pageTextFile();
    let clock = 0;
    const read = file.readStream.getMockImplementation()!;

    vi.spyOn(performance, 'now').mockImplementation(() => {
      return clock;
    });

    // Reading the first content stream of page 1 uses up the budget, so its second stream and page 2 are not mapped.
    file.readStream.mockImplementation(async (id, mode) => {
      clock = PAGE_TEXT_MAPPING_MS;

      return read(id, mode);
    });

    engineFinds([hit(3), hit(7)]);

    try {
      const outcome = await runDocumentSearch(request('pageText', { ...file, term: 'term' }));

      expect(outcome?.message).toBe(
        `Source mapping stopped at its ${PAGE_TEXT_MAPPING_MS / 1000}-second limit, so results may be partial: some pages list incomplete or no source locations. ${PAGE_TEXT_NOTE}`
      );
      expect(
        outcome?.found.map(({ label, pageText }) => {
          return [
            label,
            pageText?.mappingStopped,
            pageText?.sourcesLimited,
            pageText?.sources.map(({ id }) => {
              return id;
            }),
          ];
        })
      ).toEqual([
        ['Page 1', true, false, ['4 0']],
        ['Page 2', true, false, []],
      ]);
      expect(
        file.readStream.mock.calls.map(([id]) => {
          return id;
        })
      ).toEqual(['4 0']);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('discards an engine answer that arrives after the search was replaced', async () => {
    const file = await pageTextFile();

    engineFinds([]);
    const outcome = await runDocumentSearch(
      request('pageText', {
        ...file,
        isCurrent: () => {
          return false;
        },
        term: 'term',
      })
    );

    expect(outcome).toBeNull();
  });
});
