import { describe, expect, it } from 'vitest';

import type { BookmarkSelection } from '../src/lib/pdf/bookmark-storage';
import type { ResourceEntry } from '../src/lib/pdf/resource-catalog';
import type { PdfObjectRecord } from '../src/lib/pdf/types';

// @ts-expect-error shared JavaScript fixtures
import { classicPdf } from '../scripts/fixtures/pdf-fixtures.mjs';
import { bookmarkName, linkedName, namedStep, openedName, referencedName, resourceName } from '../src/lib/object-names';
import { PdfInspector } from '../src/lib/pdf/inspector';
import { objectRelationships } from '../src/lib/pdf/object-context';
import { resourceCatalog } from '../src/lib/pdf/resource-catalog';
import { matchingResources } from '../src/lib/resource-list';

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
    ['a field', '<< /Type /Annot /Subtype /Widget /FT /Tx /T (email) /V (a@b.c) >>', { name: 'email', type: 'Field' }],
    ['a field with hidden characters', '<< /Subtype /Widget /FT /Tx /T <FEFF0061202E0062> >>', { name: 'a⟨U+202E⟩b', type: 'Field' }],
    ['a very long field name', `<< /FT /Tx /T (${'a'.repeat(5000)}) >>`, { name: `${'a'.repeat(200)}…`, type: 'Field' }],
    ['a field without a name', '<< /Type /Annot /Subtype /Widget /FT /Tx /T ( ) >>', { name: 'Unnamed field' }],
    ['a widget without a field', '<< /Type /Annot /Subtype /Widget >>', { name: 'Annot · Widget' }],
    ['a comment with an author', '<< /Type /Annot /Subtype /Text /T (Sam) /Parent 3 0 R >>', { name: 'Annot · Text' }],
    ['a parent that is its own parent', '<< /Subtype /Widget /T (loop) /Parent 4 0 R >>', { name: 'loop', type: 'Field' }],
    ['a tag', '<< /Type /StructElem /S /H1 /T (Title) >>', { name: 'H1', type: 'Tag' }],
    ['a tag without a kind', '<< /Type /StructElem >>', { name: 'StructElem' }],
    ['a figure with a description', '<< /Type /StructElem /S /Figure /Alt (A cat) >>', { name: 'Figure', type: 'Tag' }],
    ['a figure with its text', '<< /Type /StructElem /S /Figure /ActualText (1) >>', { name: 'Figure', type: 'Tag' }],
    ['a figure without either', '<< /Type /StructElem /S /Figure >>', { name: 'Figure, no alternative text', type: 'Tag' }],
    ['a figure with a blank one', '<< /Type /StructElem /S /Figure /Alt ( ) >>', { name: 'Figure, no alternative text', type: 'Tag' }],
    [
      'a figure with an invisible one',
      '<< /Type /StructElem /S /Figure /Alt <FEFF200B200B> >>',
      { name: 'Figure, no alternative text', type: 'Tag' },
    ],
    [
      'a figure whose description is missing from the file',
      '<< /Type /StructElem /S /Figure /Alt 99 0 R >>',
      { name: 'Figure', type: 'Tag' },
    ],
    ['a page label', '<< /S /D /P (A-) >>', { name: 'dict' }],
  ])('names %s', async (_, source, name) => {
    expect(linkedName('4 0', await openWith(source))).toEqual(name);
  });

  it('joins the names of the parents of a field, and gives its widgets the same name', async () => {
    const lookup = await openWith(
      '<< /T (address) /Kids [5 0 R] >>',
      '<< /FT /Btn /Parent 4 0 R /T (type) /Kids [6 0 R 7 0 R] >>',
      '<< /Type /Annot /Subtype /Widget /Parent 5 0 R >>',
      '<< /Type /Annot /Subtype /Widget /Parent 5 0 R >>'
    );

    expect(
      ['4 0', '5 0', '6 0', '7 0'].map((id) => {
        return linkedName(id, lookup);
      })
    ).toEqual(
      ['address', 'address.type', 'address.type', 'address.type'].map((name) => {
        return { name, type: 'Field' };
      })
    );
  });

  it('gives a field one name, whichever field that shares its parents is named first', async () => {
    const parents = Array.from({ length: 30 }, (_, index) => {
      return `<< /T (${index}) /Kids [] ${index ? `/Parent ${index + 3} 0 R` : '/FT /Tx'} >>`;
    });
    const sources = [...parents, '<< /Subtype /Widget /T (a) /Parent 33 0 R >>', '<< /Subtype /Widget /T (b) /Parent 33 0 R >>'];
    const names = async (ids: string[]) => {
      const lookup = await openWith(...sources);

      return ids.map((id) => {
        return linkedName(id, lookup).name;
      });
    };

    const path = [...parents.keys()].join('.');

    expect(await names(['34 0', '35 0', '33 0', '4 0'])).toEqual([`${path}.a`, `${path}.b`, path, '0']);
    expect(await names(['4 0', '33 0', '35 0', '34 0'])).toEqual(['0', path, `${path}.b`, `${path}.a`]);
  });

  it('gives a tag the kind the file maps it to, with or without a /Type', async () => {
    const lookup = await openWith(
      '<< /Type /StructTreeRoot /RoleMap << /Chart /Figure /P /P /Body /P >> >>',
      '<< /S /Body /P 4 0 R >>',
      '<< /S /Chart /P 5 0 R >>',
      '<< /S /P /P 6 0 R >>'
    );

    expect(
      ['5 0', '6 0', '7 0'].map((id) => {
        return linkedName(id, lookup).name;
      })
    ).toEqual(['Body (P)', 'Chart (Figure), no alternative text', 'P']);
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

  it.each([
    ['two streams', '/F (a.txt) /UF (a.txt) /EF << /F 3 0 R /UF 5 0 R >>', 'a.txt'],
    ['a blank /UF', '/F (b.txt) /UF ( ) /EF << /F 5 0 R >>', 'b.txt'],
  ])('gives an attachment with %s one name on its card, once opened and in a search', async (_, entries, name) => {
    const { objects, pages } = await openWith(
      `<< /Type /Filespec ${entries} >>`,
      '<< /Length 1 >>\nstream\nx\nendstream',
      '<< /Type /Font /BaseFont /Georgia >>'
    );
    const catalog = resourceCatalog(objects);
    const entry = catalog.find(({ object }) => {
      return object.id === '4 0';
    })!;

    expect(resourceName(entry, objects).name).toBe(name);
    expect(openedName('4 0', { attachments: new Map([['4 0', entry.downloads]]), objects, pages })?.name).toBe(name);
    expect(matchingResources(catalog, objects, 'Attachment', name)).toContain(entry);
    expect(matchingResources(catalog, objects, 'All', 'false')).toEqual([]);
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

describe('opened objects', () => {
  const attachments = new Map();

  it.each([
    ['a font', '<< /Type /Font /BaseFont /Georgia >>', 'Georgia'],
    ['a font without a name', '<< /Type /Font /Subtype /Type3 >>', 'Unnamed font'],
    ['an image', image, '1200 × 800 image'],
    ['an attachment', '<< /Type /Filespec /UF (b.txt) /EF << /F 3 0 R >> >>', 'b.txt'],
    ['a field', '<< /Subtype /Widget /FT /Tx /T (email) >>', 'email'],
    ['a tag', '<< /Type /StructElem /S /Figure >>', 'Figure, no alternative text'],
    ['a form', '<< /Type /XObject /Subtype /Form /Length 1 >>\nstream\nq\nendstream', undefined],
    ['an annotation', '<< /Type /Annot /Subtype /Link >>', undefined],
  ])('heads %s with its name, if it has one', async (_, source, name) => {
    expect(openedName('4 0', { ...(await openWith(source)), attachments })?.name).toBe(name);
  });

  it('heads an attachment without a file specification with its name in Resources', async () => {
    const { objects, pages } = await openWith('<< /Type /EmbeddedFile /Length 1 >>\nstream\nx\nendstream');
    const [entry] = resourceCatalog(objects);

    expect(openedName('4 0', { attachments: new Map([['4 0', entry.downloads]]), objects, pages })).toEqual(resourceName(entry, objects));
  });

  it('does not head the catalogue with the name of a file written in it', async () => {
    const { bytes } = classicPdf([
      [1, '<< /Type /Catalog /Pages 2 0 R /Names << /EmbeddedFiles << /Names [(a) << /F (a.txt) /EF << /F 3 0 R >> >>] >> >> >>'],
      [2, '<< /Type /Pages /Kids [] /Count 0 >>'],
      [3, '<< /Length 1 >>\nstream\nx\nendstream'],
    ]);
    const { objects: list, pages } = await new PdfInspector().open(bytes);
    const objects = new Map(
      list.map((object) => {
        return [object.id, object];
      })
    );
    const entry = resourceCatalog(objects).find(({ object }) => {
      return object.id === '1 0';
    })!;

    expect(resourceName(entry, objects).name).toBe('a.txt');
    expect(openedName('1 0', { attachments: new Map([['1 0', entry.downloads]]), objects, pages })).toBeUndefined();
  });

  it.each([
    ['a font', { id: '4 0', label: '4 0 obj' }, { label: '4 0 obj', name: 'Georgia' }],
    ['a page opened under its second number', { id: '3 0', label: 'Page 2', page: 2 }, { label: '3 0 obj', name: 'Page 2' }],
    ['a key of the font', { id: '4 0', label: '/Encoding' }, { label: '/Encoding' }],
    ['a key with hidden characters', { id: '4 0', label: '/A\u202EB' }, { label: '/A⟨U+202E⟩B' }],
    ['an object without a name', { id: '2 0', label: '2 0 obj' }, { label: '2 0 obj' }],
    ['an object the file does not have', { id: '99 0', label: '99 0 obj' }, { label: '99 0 obj' }],
    ['the trailer', { id: null, label: 'Trailer' }, { label: 'Trailer' }],
  ])('names the trail step for %s', async (_, step, shown) => {
    expect(namedStep(step, { ...(await openWith('<< /Type /Font /BaseFont /Georgia >>')), attachments })).toEqual(shown);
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

  it('names a bookmark saved before fields and tags had names', async () => {
    const { objects, pages } = await openWith('<< /Subtype /Widget /FT /Tx /T (email) /V (private) >>');

    expect(bookmarkName({ ...selection, trail: [{ id: '4 0', label: '4 0 obj' }] }, objects, pages)?.label).toBe('email · Field · 4 0 obj');
  });
});
