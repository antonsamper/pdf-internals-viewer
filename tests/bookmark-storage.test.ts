import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { bookmarkLabel, documentBookmarkKey, readBookmarks, writeBookmarks } from '../src/lib/pdf/bookmark-storage';

const bookmark = {
  key: 1,
  label: '3 0 obj',
  note: 'Follow contents',
  selection: {
    id: '3 0',
    section: 'pages',
    tab: 'properties',
    trail: [{ id: '3 0', label: 'Page 1' }],
  },
} as const;

afterEach(() => {
  return vi.unstubAllGlobals();
});

describe('bookmark storage', () => {
  it('keys by exact bytes independently of the filename', async () => {
    const first = await documentBookmarkKey(new Uint8Array([1, 2, 3]));

    expect(await documentBookmarkKey(new Uint8Array([1, 2, 3]))).toBe(first);
    expect(await documentBookmarkKey(new Uint8Array([1, 2, 4]))).not.toBe(first);
  });

  it('ignores invalid selections and duplicate keys in stored data', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        return JSON.stringify([
          bookmark,
          bookmark,
          {
            ...bookmark,
            key: 2,
            selection: { ...bookmark.selection, trail: [null] },
          },
          {
            ...bookmark,
            key: 3,
            selection: { ...bookmark.selection, range: { end: 2, start: -1 } },
          },
        ]);
      },
    });
    expect(readBookmarks('document')).toEqual([bookmark]);
  });

  it('ignores malformed stored JSON', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        return '{broken';
      },
    });
    expect(readBookmarks('document')).toEqual([]);
  });

  it('reports blocked storage and quota failures without throwing', () => {
    vi.stubGlobal('localStorage', {
      setItem: () => {
        throw new Error('Quota exceeded');
      },
    });
    expect(writeBookmarks('document', [JSON.parse(JSON.stringify(bookmark))])).toBe(false);
  });

  it('removes the storage entry when the final bookmark is removed', () => {
    const removeItem = vi.fn();

    vi.stubGlobal('localStorage', { removeItem });
    expect(writeBookmarks('document', [])).toBe(true);
    expect(removeItem).toHaveBeenCalledWith('document');
  });
});

const memoryStorage = (items = new Map<string, string>()) => {
  return {
    getItem: (key: string) => {
      return items.get(key) ?? null;
    },
    items,
    removeItem: (key: string) => {
      items.delete(key);
    },
    setItem: (key: string, value: string) => {
      items.set(key, value);
    },
  };
};

const stored = (entries: unknown) => {
  return memoryStorage(new Map([['document', JSON.stringify(entries)]]));
};

describe('bookmark storage keys', () => {
  it('uses the sha-256 of the bytes under the bookmark prefix so earlier saves still load', async () => {
    // This digest starts with a byte below 0x10, so its leading zero must survive the hex encoding.
    const bytes = new Uint8Array([1, 2, 3]);
    const digest = createHash('sha256').update(bytes).digest('hex');

    expect(await documentBookmarkKey(bytes)).toBe(`pdf-internals:bookmarks:v1:${digest}`);
  });
});

describe('bookmark round trip', () => {
  it('brings back bookmarks on every tab and section with their ranges, notices and trails', () => {
    const tabs = ['properties', 'source', 'raw', 'decoded'] as const;
    const sections = ['overview', 'catalog', 'pages', 'resources', 'objects', 'structure', 'issues', 'actions'] as const;
    const bookmarks = sections.map((section, index) => {
      return {
        key: index + 1,
        label: `${section} bookmark`,
        note: '',
        selection: {
          id: index % 2 ? `${index} 0` : null,
          notice: index === 3 ? 'Reference 9 0 R has no available object.' : undefined,
          range: index === 2 ? { end: 1, start: 0 } : undefined,
          section,
          tab: tabs[index % tabs.length],
          trail: index === 1 ? [{ id: null, label: 'Trailer' }] : index === 2 ? [{ id: '3 0', label: 'Page 3', page: 3 }] : undefined,
        },
      };
    });
    const storage = memoryStorage();

    vi.stubGlobal('localStorage', storage);
    expect(writeBookmarks('document', bookmarks)).toBe(true);
    expect(readBookmarks('document')).toEqual(bookmarks);
    expect(readBookmarks('other document')).toEqual([]);

    expect(writeBookmarks('document', [])).toBe(true);
    expect(storage.items.has('document')).toBe(false);
    expect(readBookmarks('document')).toEqual([]);
  });

  it('keeps the first bookmark when two share a key', () => {
    vi.stubGlobal('localStorage', stored([{ ...bookmark, label: 'first' }, bookmark, { ...bookmark, label: 'third' }]));
    expect(
      readBookmarks('document').map((saved) => {
        return saved.label;
      })
    ).toEqual(['first']);
  });

  it.each([
    ['an object', { 0: bookmark }],
    ['a number', 5],
    ['null', null],
  ])('reads nothing when the stored value is %s', (_, value) => {
    vi.stubGlobal('localStorage', stored(value));
    expect(readBookmarks('document')).toEqual([]);
  });
});

describe('stored bookmark validation', () => {
  const selection = bookmark.selection;

  it.each([
    ['null', null],
    ['a string', '3 0 obj'],
    ['a zero key', { ...bookmark, key: 0 }],
    ['a fractional key', { ...bookmark, key: 1.5 }],
    ['a string key', { ...bookmark, key: '1' }],
    ['no label', { ...bookmark, label: undefined }],
    ['a numeric note', { ...bookmark, note: 7 }],
    ['no selection', { ...bookmark, selection: undefined }],
    ['a numeric object id', { ...bookmark, selection: { ...selection, id: 3 } }],
    ['an unknown tab', { ...bookmark, selection: { ...selection, tab: 'hex' } }],
    ['an unknown section', { ...bookmark, selection: { ...selection, section: 'fonts' } }],
    ['a numeric notice', { ...bookmark, selection: { ...selection, notice: 404 } }],
    ['a null range', { ...bookmark, selection: { ...selection, range: null } }],
    ['a fractional range start', { ...bookmark, selection: { ...selection, range: { end: 4, start: 1.5 } } }],
    ['a fractional range end', { ...bookmark, selection: { ...selection, range: { end: 4.5, start: 1 } } }],
    ['an empty range', { ...bookmark, selection: { ...selection, range: { end: 4, start: 4 } } }],
    ['a reversed range', { ...bookmark, selection: { ...selection, range: { end: 3, start: 4 } } }],
    ['a trail that is not a list', { ...bookmark, selection: { ...selection, trail: { 0: selection.trail[0] } } }],
    [
      'a trail step with a numeric id',
      { ...bookmark, selection: { ...selection, trail: [selection.trail[0], { id: 8, label: '8 0 obj' }] } },
    ],
    ...[0, 1.5, '2', null].map((page) => {
      return [
        `a trail step with page ${JSON.stringify(page)}`,
        { ...bookmark, selection: { ...selection, trail: [{ ...selection.trail[0], page }] } },
      ] as const;
    }),
    ['a trail step without a label', { ...bookmark, selection: { ...selection, trail: [selection.trail[0], { id: '8 0' }] } }],
  ])('drops a bookmark with %s and keeps the valid ones', (_, invalid) => {
    const valid = { ...bookmark, key: 2 };

    vi.stubGlobal('localStorage', stored([invalid, valid]));
    expect(readBookmarks('document')).toEqual([valid]);
  });
});

describe('bookmark labels', () => {
  const pages = ['3 0', '5 0', '3 0'];
  const page = { id: '3 0', section: 'pages', tab: 'properties' } as const;

  it('names a page by the number it was opened under, then its object', () => {
    expect(bookmarkLabel(page, pages)).toBe('Page 1 · 3 0 obj');
    expect(bookmarkLabel({ ...page, trail: [{ id: '3 0', label: 'Page 3', page: 3 }] }, pages)).toBe('Page 3 · 3 0 obj');
    // A saved number the page list doesn't give this page.
    expect(bookmarkLabel({ ...page, trail: [{ id: '3 0', label: 'Page 2', page: 2 }] }, pages)).toBe('Page 1 · 3 0 obj');
  });

  it('adds the tab of a page unless it is Properties', () => {
    expect(bookmarkLabel({ ...page, tab: 'source' }, pages)).toBe('Page 1 · 3 0 obj · source');
  });

  it('names other objects by number and byte ranges by offset', () => {
    expect(bookmarkLabel({ ...page, id: '4 0' }, pages)).toBe('4 0 obj · properties');
    expect(bookmarkLabel({ ...page, range: { end: 32, start: 10 } }, pages)).toBe('Bytes 0xA–0x1F');
  });
});
