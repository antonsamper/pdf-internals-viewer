import { describe, expect, it } from 'vitest';

import { repeatedPagesPdf, sharedKidsGenerationsPdf } from '../scripts/fixtures/pdf-fixtures.mjs';
import { PdfInspector } from '../src/lib/pdf/inspector';
import { objectRelationships, referenceName } from '../src/lib/pdf/object-context';
import { referencedPage } from '../src/lib/pdf/page-listing';
import { countedList } from './counted-list';

/** Opens a file and gives the page number of a /Kids entry, reached from an object or from a page opened under `opened`. */
const openTree = async (file: { bytes: Uint8Array }) => {
  const { objects, pages, repeatedKids } = await new PdfInspector().open(file.bytes);
  const map = new Map(
    objects.map((object) => {
      return [object.id, object];
    })
  );

  return {
    number: (source: string, path: string[], opened?: number, target = '3 0') => {
      const trail = opened ? [{ id: pages[opened - 1], label: `Page ${opened}`, page: opened }] : undefined;

      return referencedPage(target, map.get(source)!, path, { objects: map, pages, repeatedKids, trail });
    },
    pages,
  };
};

describe('the page number a reference leads to', () => {
  it('gives each entry that lists the same page its own number, whichever page was open', async () => {
    const { number } = await openTree(repeatedPagesPdf({ count: 4, kids: '[4 0 R 3 0 R 3 0 R 5 0 R]' }));

    expect(number('2 0', ['/Kids', '[1]'])).toBe(2);
    expect(number('2 0', ['/Kids', '[2]'])).toBe(3);
    expect(number('2 0', ['/Kids', '[1]'], 3)).toBe(2);
    expect(number('2 0', ['/Kids', '[2]'], 2)).toBe(3);
  });

  it('gives other references the number the page was opened under, or its first', async () => {
    const { number } = await openTree(repeatedPagesPdf({ count: 4, kids: '[4 0 R 3 0 R 3 0 R 5 0 R]' }));

    expect(number('2 0', ['/Kids', '[0]'], undefined, '4 0')).toBe(1);
    expect(number('13 0', ['/P'], 3)).toBe(3);
    expect(number('13 0', ['/P'])).toBe(2);
    expect(number('2 0', ['/Kids', '[9]'], 3)).toBe(3);
    expect(number('2 0', ['/Kids'], undefined, '13 0')).toBeUndefined();
  });

  it('counts the pages of nested nodes, and of a node listed twice', async () => {
    const { number, pages } = await openTree(
      repeatedPagesPdf({
        count: 6,
        kids: '[6 0 R 5 0 R 6 0 R 3 0 R]',
        nodes: [[6, '<< /Type /Pages /Parent 2 0 R /Kids [4 0 R 3 0 R] /Count 2 >>']],
      })
    );

    expect(pages).toEqual(['4 0', '3 0', '5 0', '4 0', '3 0', '3 0']);
    expect(number('2 0', ['/Kids', '[3]'])).toBe(6);
    // The path can lead through another node's reference.
    expect(number('2 0', ['/Kids', '[2]', '/Kids', '[1]'])).toBe(2);
    expect(number('6 0', ['/Kids', '[0]'])).toBe(1);
    // From page 5, the node was reached on its second visit.
    expect(number('6 0', ['/Kids', '[0]'], 5)).toBe(4);
    expect(number('6 0', ['/Kids', '[1]'], 4)).toBe(5);
    expect(number('6 0', ['/Kids', '[1]'], 3)).toBe(2);
  });

  it('finds entries in a /Kids array several nodes share', async () => {
    const { number } = await openTree(sharedKidsGenerationsPdf(3));

    expect(number('4 0', ['[2]'])).toBe(3);
    expect(number('4 0', ['[2]'], 5)).toBe(6);
  });

  it('counts a page listed with another generation', async () => {
    const { number } = await openTree(repeatedPagesPdf({ count: 4, kids: '[4 0 R 3 1 R 3 0 R 5 0 R]' }));

    expect(number('2 0', ['/Kids', '[1]'], 3)).toBe(2);
    expect(number('2 0', ['/Kids', '[2]'])).toBe(3);
  });

  it('ends on a page tree that contains itself', async () => {
    const { number, pages } = await openTree(
      repeatedPagesPdf({
        count: 4,
        kids: '[3 0 R 6 0 R 3 0 R]',
        nodes: [[6, '<< /Type /Pages /Parent 2 0 R /Kids [2 0 R 4 0 R] /Count 2 >>']],
      })
    );

    expect(pages).toEqual(['3 0', '4 0', '3 0']);
    expect(number('2 0', ['/Kids', '[2]'])).toBe(3);
  });

  it('numbers entries of an array that another node inside it shares', async () => {
    const { number, pages } = await openTree(
      repeatedPagesPdf({
        count: 5,
        kids: '[6 0 R 5 0 R 4 0 R 5 0 R]',
        nodes: [
          [6, '<< /Type /Pages /Parent 2 0 R /Kids 8 0 R /Count 2 >>'],
          [7, '<< /Type /Pages /Parent 6 0 R /Kids 8 0 R /Count 1 >>'],
          [8, '[7 0 R 3 0 R]'],
        ],
      })
    );

    expect(pages).toEqual(['3 0', '3 0', '5 0', '4 0', '5 0']);
    expect(number('2 0', ['/Kids', '[1]'], undefined, '5 0')).toBe(3);
    expect(number('2 0', ['/Kids', '[3]'], undefined, '5 0')).toBe(5);
    expect(number('8 0', ['[1]'], 1)).toBe(1);
    expect(number('8 0', ['[1]'], 2)).toBe(2);
  });

  it('takes the innermost visit the open page came from, and the first when it came from none', async () => {
    const nested = await openTree(
      repeatedPagesPdf({
        count: 4,
        kids: '[6 0 R]',
        nodes: [
          [6, '<< /Type /Pages /Parent 2 0 R /Kids 8 0 R /Count 4 >>'],
          [7, '<< /Type /Pages /Parent 6 0 R /Kids 8 0 R /Count 2 >>'],
          [8, '[7 0 R 3 0 R 4 0 R]'],
        ],
      })
    );

    expect(nested.pages).toEqual(['3 0', '4 0', '3 0', '4 0']);
    expect(nested.number('8 0', ['[2]'], 1, '4 0')).toBe(2);
    expect(nested.number('8 0', ['[2]'], 3, '4 0')).toBe(4);

    const { number, pages } = await openTree(
      repeatedPagesPdf({
        count: 5,
        kids: '[6 0 R 6 0 R 5 0 R]',
        nodes: [[6, '<< /Type /Pages /Parent 2 0 R /Kids [4 0 R 3 0 R] /Count 2 >>']],
      })
    );

    expect(pages).toEqual(['4 0', '3 0', '4 0', '3 0', '5 0']);
    expect(number('6 0', ['/Kids', '[0]'], 5, '4 0')).toBe(1);
  });

  it('skips the entries the parser skips', async () => {
    const { number, pages } = await openTree(
      repeatedPagesPdf({ count: 2, kids: '[6 0 R 3 0 R 3 0 R]', nodes: [[6, '<< /Kids [3 0 R] >>']] })
    );

    expect(pages).toEqual(['3 0', '3 0']);
    expect(number('2 0', ['/Kids', '[1]'])).toBe(1);
    expect(number('2 0', ['/Kids', '[2]'])).toBe(2);
  });

  it("doesn't take an entry of a node written directly in /Kids for one of the node around it", async () => {
    const { number, pages } = await openTree(
      repeatedPagesPdf({ count: 4, kids: '[4 0 R 3 0 R << /Type /Pages /Kids [5 0 R 3 0 R] /Count 2 >>]' })
    );

    expect(pages).toEqual(['4 0', '3 0', '5 0', '3 0']);
    expect(number('2 0', ['/Kids', '[1]'], 4)).toBe(2);
    expect(number('2 0', ['/Kids', '[2]', '/Kids', '[1]'], 4)).toBe(4);
  });

  it('finds a late entry quickly when dictionaries and nodes before it are large and repeated', async () => {
    const keys = Array.from({ length: 5000 }, (_, index) => {
      return `/K${index} 0`;
    }).join(' ');
    const { number, pages } = await openTree(
      repeatedPagesPdf({ count: 2, kids: `[${'6 0 R '.repeat(5000)}3 0 R 3 0 R]`, nodes: [[6, `<< ${keys} >>`]] })
    );

    expect(pages).toEqual(['3 0', '3 0']);
    const start = performance.now();

    expect(number('2 0', ['/Kids', '[5001]'])).toBe(2);
    expect(performance.now() - start).toBeLessThan(200);
  });

  it('names 200 links to a page in a node used twice without reading a long page list for each', async () => {
    const { objects, pages, repeatedKids } = await new PdfInspector().open(
      repeatedPagesPdf({
        count: 5_400,
        kids: `[6 0 R 6 0 R ${'3 0 R '.repeat(5_000)}]`,
        nodes: [[6, `<< /Type /Pages /Parent 2 0 R /Kids [${'4 0 R '.repeat(200)}] /Count 200 >>`]],
      }).bytes
    );
    const map = new Map(
      objects.map((object) => {
        return [object.id, object];
      })
    );
    const node = map.get('6 0')!;
    const counted = countedList(pages);
    const lookup = {
      objects: map,
      pages: counted.list,
      repeatedKids,
      // Back and forth between the root and the node, without opening a page.
      trail: Array.from({ length: 20 }, (_, index) => {
        return { id: index % 2 ? '6 0' : '2 0', label: '' };
      }),
    };
    const names = objectRelationships(node, map)
      .outgoing.filter((link) => {
        return link.targetId === '4 0';
      })
      .map((link) => {
        return referenceName(link, node, lookup);
      });

    expect(pages).toHaveLength(5_400);
    expect(names.length).toBeGreaterThan(190);
    expect(names.slice(0, 3)).toEqual(['Page 1', 'Page 2', 'Page 3']);
    expect(counted.reads()).toBeLessThan(pages.length * 3);
  });
});
