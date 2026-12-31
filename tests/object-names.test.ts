import { describe, expect, it } from 'vitest';

import type { BookmarkSelection } from '../src/lib/pdf/bookmark-storage';
import type { ResourceEntry } from '../src/lib/pdf/resource-catalog';
import type { PdfObjectRecord } from '../src/lib/pdf/types';

// @ts-expect-error shared JavaScript fixtures
import { classicPdf } from '../scripts/fixtures/pdf-fixtures.mjs';
import { bookmarkName, linkedName, referencedName, resourceName } from '../src/lib/object-names';
import { PdfInspector } from '../src/lib/pdf/inspector';
import { objectRelationships } from '../src/lib/pdf/object-context';
import { resourceCatalog } from '../src/lib/pdf/resource-catalog';

const image = '<< /Type /XObject /Subtype /Image /Width 1200 /Height 800 /Length 1 >>\nstream\nx\nendstream';

/** A PDF with one page, object 3, listed twice, and `more` as objects 4, 5 and so on. */
const openWith = async (...more: string[]) => {
  const { bytes } = classicPdf([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R 3 0 R] /Count 2 >>'],
    [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 9 9] >>'],
    ...more.map((source, index) => {
      return [index + 4, source];
    }),
  ]);
  const document = await new PdfInspector().open(bytes);
  const objects = new Map<string, PdfObjectRecord>(
    document.objects.map((object) => {
      return [object.id, object];
    })
  );

  return { objects, pages: document.pages, repeatedKids: document.repeatedKids };
};

describe('object names', () => {
  it.each([
    ['a font', '<< /Type /Font /BaseFont /ABCDEF+Georgia >>', { name: 'ABCDEF+Georgia', type: 'Font' }],
    ['a font named Font', '<< /Type /Font /BaseFont /Font >>', { name: 'Font' }],
    [
      'a font whose name starts with spaces for as long as a list shows',
      `<< /Type /Font /BaseFont (${' '.repeat(200)}A) >>`,
      { name: 'Unnamed font' },
    ],
    ['a font without a name', '<< /Type /Font /Subtype /Type3 >>', { name: 'Unnamed font' }],
    ['an image', image, { name: '1200 × 800 image' }],
    ['a form', '<< /Type /XObject /Subtype /Form /Length 1 >>\nstream\nq\nendstream', { name: 'Form' }],
    ['an annotation', '<< /Type /Annot /Subtype /Link >>', { name: 'Annot · Link' }],
    ['a dictionary without a type', '<< /Size 1 >>', { name: 'dict' }],
    ['a number', '12', { name: 'number' }],
    ['an empty type', '<< /Type / >>', { name: 'Empty name' }],
    ['a type with hidden characters', '<< /Type /A#e2#80#aeB >>', { name: 'A⟨U+202E⟩B' }],
    ['a very long type', `<< /Type /${'A'.repeat(5000)} >>`, { name: `${'A'.repeat(200)}…` }],
    ['an attachment', '<< /Type /Filespec /F (a.txt) /UF (b.txt) /EF << /F 3 0 R >> >>', { name: 'b.txt', type: 'Attachment' }],
    ['an attachment without a filename', '<< /Type /Filespec /F () /EF << /F 3 0 R >> >>', { name: 'Filespec' }],
    ['a file outside the PDF', '<< /Type /Filespec /F (a.txt) >>', { name: 'Filespec' }],
  ])('names %s', async (_, source, name) => {
    expect(linkedName('4 0', await openWith(source))).toEqual(name);
  });

  it('gives a page the number it was opened under', async () => {
    const lookup = await openWith();

    expect(linkedName('3 0', lookup)).toEqual({ name: 'Page 1' });
    expect(linkedName('3 0', { ...lookup, trail: [{ id: '3 0', page: 2 }] })).toEqual({ name: 'Page 2' });
  });

  it('follows a name through references, but not through an endless chain', async () => {
    const chain = (length: number) => {
      return Array.from({ length }, (_, index) => {
        return `${index + 6} 0 R`;
      });
    };

    const font = '<< /Type /Font /BaseFont 5 0 R >>';

    expect(linkedName('4 0', await openWith(font, ...chain(3), '/Georgia')).name).toBe('Georgia');
    expect(linkedName('4 0', await openWith(font, ...chain(40), '/Georgia')).name).toBe('Unnamed font');
    expect(linkedName('4 0', await openWith(font, '5 0 R')).name).toBe('Unnamed font');
  });

  it('says when an object is not available', async () => {
    expect(linkedName('99 0', await openWith())).toEqual({ name: 'Unavailable object' });
  });

  it('names what each reference opens', async () => {
    const lookup = await openWith();
    const source = lookup.objects.get('2 0')!;

    expect(
      objectRelationships(source, lookup.objects).outgoing.map((link) => {
        return referencedName(link, source, lookup).name;
      })
    ).toEqual(['Page 1', 'Page 2']);
  });

  it('names a resource that holds several files by how many there are', async () => {
    const file = (name: string, stream: number) => {
      return `<< /Type /Filespec /F (${name}) /EF << /F ${stream} 0 R >> >>`;
    };

    const stream = '<< /Length 1 >>\nstream\nx\nendstream';
    const { objects } = await openWith(`[${file('a.txt', 5)} ${file('b.txt', 6)}]`, stream, stream, file('c.txt', 8), stream);

    expect(
      resourceCatalog(objects)
        .filter(({ object }) => {
          return !object.stream;
        })
        .map((entry) => {
          return resourceName(entry, objects);
        })
    ).toEqual([{ name: '2 attachments' }, { name: 'c.txt', type: 'Attachment' }]);
  });

  it('uses the generated filename when the stored one is only spaces', async () => {
    const { objects } = await openWith('<< /Type /Filespec /F ( ) /EF << /F 3 0 R >> >>');
    const entry: ResourceEntry = {
      downloads: [{ filename: 'attachment-3-0.bin', kind: 'attachment', storedName: ' ', streamId: '3 0', subset: false }],
      kind: 'Attachment',
      object: objects.get('4 0')!,
    };

    expect(resourceName(entry, objects)).toEqual({ name: 'attachment-3-0.bin', type: 'Attachment' });
  });
});

describe('bookmark names', () => {
  const selection: BookmarkSelection = { id: '4 0', section: 'objects', tab: 'properties' };

  it.each<[string, Partial<BookmarkSelection>, string | undefined]>([
    ['a font', {}, 'Georgia · Font · 4 0 obj'],
    ['another tab', { tab: 'source' }, 'Georgia · Font · 4 0 obj · source'],
    ['a page', { id: '3 0', trail: [{ id: '3 0', label: 'Page 2', page: 2 }] }, 'Page 2 · 3 0 obj'],
    ['bytes', { range: { end: 9, start: 1 } }, undefined],
    ['an object the file does not have', { id: '99 0' }, undefined],
  ])('names a bookmark on %s', async (_, change, name) => {
    const { objects, pages } = await openWith('<< /Type /Font /BaseFont /Georgia >>');

    expect(bookmarkName({ ...selection, ...change }, objects, pages)?.label).toBe(name);
  });
});
