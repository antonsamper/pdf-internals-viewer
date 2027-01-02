import { localEngine } from '@embedpdf/engine';
import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';

import type { IssueEffect } from '../src/lib/pdf/issues';

// @ts-expect-error Node ESM fixture generators have no declaration file.
import { classicPdf, predictedStreamsPdf } from '../scripts/fixtures/pdf-fixtures.mjs';
import { PdfInspector } from '../src/lib/pdf/inspector';
import { ISSUE_TEXTS, diagnosticIssue, documentIssues, streamIssue } from '../src/lib/pdf/issues';
import { unloadablePage } from '../src/lib/pdf/unloadable-page';

const OFFSET_SENTENCE = ' Go to the offset below to read that copy.';

const withoutPageNumber = (summary: string) => {
  return summary.replace(/\bpage (?:\$1|\d+)/i, 'page').replace(/^(?:\$1|[\d,]+) pages/, 'pages');
};

/** Each opening an issue can have, with the titles it can go with. */
const OPENINGS = ISSUE_TEXTS.flatMap((text) => {
  return [...(text.variants ?? []), text].map((opening) => {
    const titles = [text, ...(text.titleVariants ?? [])].map(({ title }) => {
      return title;
    });

    return { ...opening, pdfium: opening.pdfium ?? text.pdfium, title: text.title, titles };
  });
});

describe('issue openings', () => {
  it.each(OPENINGS)('$title: $summary', ({ copyOffset, effect, pdfium, summary }) => {
    // The longest page number the parser gives.
    const longest = summary.replace('$1', '1,048,574') + (copyOffset ? OFFSET_SENTENCE : '');

    expect(summary.trim()).not.toBe('');
    expect(longest.split(/\s+/).length).toBeLessThanOrEqual(40);
    // "Document catalogue" is the name of a view.
    expect(longest.replace('Document catalogue', '')).not.toMatch(
      /\/[A-Z]|PDFium|xref|cross-reference|catalogue|dictionary|trailer|\bstream|generation|page tree/i
    );
    // The note that says what PDFium is shows only when an issue is marked as being about it.
    if (summary.includes('Chrome')) {
      expect(pdfium).toBe(true);
    }

    if (
      /\b(?:missing|incomplete)\b|not open|can't open|cut short|leaves? (?:it |some |content )?out|can't be shown|may show none/.test(
        summary
      )
    ) {
      expect(effect).toBe('visible');
    }
  });

  // One row for each opening, with evidence that leads to it. An opening that may point to an offset has a row with and without one.
  const ROWS: [title: string, effect: IssueEffect | undefined, says: string, evidence: string][] = [
    [
      'This file looks incomplete',
      'visible',
      'The end of the file is missing, so pages, text or images may be too.',
      'File end missing: the file stops inside object 7 0, which starts at offset 1200.',
    ],
    [
      'This file may be incomplete',
      'visible',
      "The file doesn't end the way a complete PDF does.",
      'File end unclear: no %%EOF follows object 7 0, which starts at offset 1200.',
    ],
    [
      'This file looks as if it was saved as text',
      'visible',
      "Some of its data was replaced and can't be restored from this file, so pages, text, images or fonts may be missing.",
      "Saved as text: the whole file is valid UTF-8, and its binary data has EF BF BD, which stands for a byte that isn't. The first is at offset 1083.",
    ],
    [
      'Page size missing',
      'readers',
      'A page has no size, so each reader picks one',
      'Object 3 0: page 1 has no /MediaBox of its own or from the nodes its /Parent leads to.',
    ],
    [
      'Page size missing',
      'readers',
      '1,200 pages have no size, so each reader picks one',
      'Object 3 0: page 1 is the first of 1,200 pages without a /MediaBox of their own or from the nodes their /Parent leads to.',
    ],
    [
      'Document unlocked locally',
      undefined,
      'The file was unlocked on your device.',
      'Encrypted document unlocked locally. Properties and decoded streams are decrypted; source, raw streams, and file offsets refer to the original encrypted bytes.',
    ],
    [
      'Newest part leaves out encryption settings',
      'visible',
      'The newest part of this file leaves out its encryption settings, so anything saved there may look garbled or empty.',
      'Encryption settings: the newest trailer has no /Encrypt, so the inspector uses the one from the cross-reference section at offset 900. It decrypts the whole file with that one, so anything that an update saved unencrypted may be unreadable.',
    ],
    [
      'Main record or page list found by decrypting',
      'visible',
      "The file's index is broken, so Chrome can't find the main record that lists the pages and can't open the file.",
      'Recovered catalogue: The catalogue or its page tree is in an encrypted object stream. The inspector reads 8 0 obj after decrypting the stream. PDFium rebuilds the cross-references before it decrypts the file, so it does not open such a file.',
    ],
    [
      'Main record or page list found by decrypting',
      'readers',
      "The file's index is broken, and Chrome reads another copy of the main record that lists the pages.",
      'Recovered catalogue: The catalogue or its page tree is in an encrypted object stream. The inspector reads 1 0 obj after decrypting the stream. PDFium rebuilds the cross-references before it decrypts the file, so it reads another copy.',
    ],
    [
      'Main record or page list found by decrypting',
      'visible',
      "The file's index is broken, so Chrome can't find the main record that lists the pages.",
      'Recovered catalogue: The catalogue or its page tree is in an encrypted object stream. The inspector reads 8 0 obj after decrypting the stream.',
    ],
    [
      'Some objects found by decrypting',
      'visible',
      "The file's index is broken, so the inspector rebuilt it.",
      'Recovered structure: the objects stored in object stream 5 0 obj were read by decrypting it. PDFium rebuilds the cross-references before it decrypts the file, so it does not read them.',
    ],
    [
      'Inspector had to pick a starting point',
      'visible',
      "The file's index is broken and doesn't lead to its contents, so Chrome can't open it.",
      'Recovered catalogue: No readable trailer names a /Root. The inspector reads 1 0 obj, the first catalogue found by scanning the file. PDFium does not open such a file.',
    ],
    [
      'Inspection limited',
      'visible',
      "The inspector couldn't work out exactly how Chrome reads this file.",
      'PDFium rebuild: the check for objects that PDFium reads differently is incomplete, because it reached the inspection limit of 32 MiB of decoded object streams.',
    ],
    [
      'Inspection limited',
      undefined,
      "The inspector can't decode the format this data is stored in.",
      'Decoded inspection does not support /DCTDecode. Raw stream bytes remain available.',
    ],
    [
      'Inspection limited',
      'visible',
      "The inspector couldn't read an object, because of its own limits or a format it doesn't support.",
      'Failed to parse object 6 0: Unsupported inspection stream filter: /Crypt',
    ],
    [
      'Inspection limited',
      'visible',
      "The file's page list is too long for the inspector to read in full, so Pages may leave some pages out.",
      'Page tree: the walk stopped at the inspection limit of 1,000,000 /Kids entries, so the page list may be incomplete.',
    ],
    [
      'Inspection limited',
      undefined,
      "The file is locked, so the inspector can't check what's in it.",
      'Encrypted document: a password is required for structure inspection. Original file bytes remain available.',
    ],
    [
      'Inspection limited',
      'visible',
      "The inspector couldn't check some or all of this file, so its lists may be incomplete.",
      'The encryption information is invalid or unsupported. Try an unencrypted copy.',
    ],
    [
      'Two index entries for the same object',
      'readers',
      "The file's index has two entries for one object.",
      'Object 5 0: the xref table and the /XRefStm cross-reference stream give different objects for this number. The table points to offset 252 and the stream to offset 283. The table entry is used, as PDFium does. A reader that uses the stream entry may show a different object.',
    ],
    [
      'Two index entries for the same object',
      'visible',
      "The file's index has two entries for one object, but Chrome can't open the file, so it reads neither.",
      "Object 5 0: the xref table and the /XRefStm cross-reference stream give different objects for this number. The table points to offset 192 and the stream to offset 211. The inspector uses the table entry. PDFium can't open the file, so it shows neither object.",
    ],
    [
      'Two index entries for the same object',
      'visible',
      "The file's index has two entries for one object, and Chrome finds nothing for it.",
      'Object 4 0: the xref table and the /XRefStm cross-reference stream give different objects for this number. The table points to offset 0 and the stream to offset 627. No object can start at the table offset, so the stream entry is used. PDFium uses the table entry, so it reads no object for this number.',
    ],
    [
      'Two index entries for the same object',
      'readers',
      "The file's index has two entries for one object, and the inspector can't tell which one Chrome uses.",
      'Object 5 0: the xref table and the /XRefStm cross-reference stream give different objects for this number. The table points to offset 252 and the stream to offset 283. The inspector uses the table entry. The check for the entry PDFium uses is incomplete, because the inspector cannot tell whether PDFium rebuilds the cross-references.',
    ],
    [
      'Two index entries for the same object',
      'readers',
      "The file's index has two entries for one object, and Chrome may not use the same one as the inspector.",
      'Object 2 0: the xref table and the /XRefStm cross-reference stream give different objects for this number. The table points to offset 72 and the stream to offset 15. The inspector uses the table entry. PDFium rebuilds the cross-references by scanning the file instead, and may show a different object.',
    ],
    [
      'Two index entries for the same object',
      'readers',
      "The file's index has two entries for at least one object.",
      'Cross-reference conflicts not listed: 3 more object numbers have different objects.',
    ],
    [
      'Main record missing from the index',
      'visible',
      "The file's index leaves out its main record, so the inspector lists no pages.",
      "Object 1 0: the cross-references give the catalogue no in-use entry, so the inspector reads none. PDFium doesn't apply the entry that marks it free and reads an older entry, at offset 15.",
    ],
    [
      'Main record missing from the index',
      'visible',
      "The file's index leaves out its main record, so the inspector lists no pages.",
      "Object 1 0: the cross-references give the catalogue no in-use entry, so the inspector reads none. PDFium doesn't apply the entry that marks it free and reads an older entry, at index 0 of object stream 8.",
    ],
    [
      'Chrome may find no usable main record',
      'visible',
      'Chrome may not open this file.',
      "PDFium rebuild: PDFium may not open the file after it rebuilds the cross-references. PDFium can't load an /XRefStm stream, so it rebuilds the cross-references by scanning the file. The last trailer in the file names object 9 0 as the catalogue, but that object isn't a dictionary.",
    ],
    [
      'Chrome finds no usable main record',
      'visible',
      "Chrome can't open this file.",
      "PDFium rebuild: PDFium can't open the file after it rebuilds the cross-references. The cross-references give the catalogue no in-use entry, so PDFium rebuilds them by scanning the file. The /Root of the last trailer in the file isn't a reference, so PDFium finds no catalogue.",
    ],
    [
      'Chrome finds no pages',
      'visible',
      "Chrome can't open this file.",
      "PDFium rebuild: PDFium finds no page after it rebuilds the cross-references, so it can't open the file. PDFium can't load an /XRefStm stream, so it rebuilds the cross-references by scanning the file. The catalogue is object 1 0, but the page tree it leads to has no page.",
    ],
    [
      'Chrome finds no pages',
      'visible',
      'Chrome opens this file without any pages, because it looks for them in another way than the inspector.',
      'PDFium rebuild: PDFium finds no page after it rebuilds the cross-references, and opens the file without pages. PDFium counts no pages, so it rebuilds the cross-references by scanning the file. The catalogue is object 1 0, but the page tree it leads to has no page.',
    ],
    [
      'Chrome may find no pages',
      'visible',
      'Chrome may not open this file, or may open it without any pages, because it looks for them in another way than the inspector.',
      "PDFium rebuild: PDFium may find no page after it rebuilds the cross-references, and may then open the file without pages or not at all. PDFium can't load an /XRefStm stream, so it rebuilds the cross-references by scanning the file. The catalogue is object 1 0, but the page tree it leads to has no page.",
    ],
    [
      'Chrome reads an unusable copy of the main record',
      'visible',
      "Chrome can't open this file.",
      "Object 1 0: PDFium can't open the file. An /XRefStm stream the inspector couldn't parse gives the catalogue another entry, which PDFium keeps, at offset 556. That copy isn't a dictionary, so PDFium can't use it as the catalogue. The inspector uses the cross-reference entry, offset 15.",
    ],
    [
      'Chrome reads an unusable copy of the main record',
      'visible',
      'Chrome may not open this file.',
      "Object 1 0: PDFium may not open the file. An /XRefStm stream the inspector couldn't parse gives the catalogue another entry, which PDFium keeps, at offset 556. That copy isn't a dictionary, so PDFium can't use it as the catalogue. The inspector uses the cross-reference entry, offset 15.",
    ],
    [
      'Chrome reads the main record differently',
      'visible',
      "Chrome reads another copy of this file's main record, or finds none.",
      'Object 1 0: PDFium reads a different catalogue, or none. The object is at index 0 of object stream 6, and PDFium reads another copy of that stream, at offset 444, generation 1, because it keeps another entry for it than the inspector.',
    ],
    [
      'Chrome reads the main record differently',
      'readers',
      "Chrome reads another copy of this file's main record, so it may show other pages or run actions that aren't listed here.",
      "Object 1 0: PDFium reads a different catalogue. An /XRefStm stream the inspector couldn't parse gives the catalogue another entry, which PDFium keeps, at offset 556. The inspector uses the cross-reference entry, offset 15.",
    ],
    [
      'Chrome reads the main record differently',
      'readers',
      "Chrome reads another copy of this file's main record, so it may show other pages or run actions that aren't listed here.",
      "Object 1 0: PDFium reads a different catalogue. An /XRefStm stream the inspector couldn't parse gives the catalogue another entry, which PDFium keeps, at index 0 of object stream 6. The inspector uses the cross-reference entry, offset 15.",
    ],
    [
      'Chrome may read the main record differently',
      'visible',
      "Chrome may read another copy of this file's main record, or none it can use.",
      'PDFium rebuild: after the rebuild, PDFium may read a different catalogue. The last trailer in the file names object 6 0. PDFium may have read another copy of object 6 before the rebuild, and it then keeps that one.',
    ],
    [
      'Chrome reads some objects differently',
      'visible',
      'Chrome reads another copy of this object, or finds none.',
      'Object 4 0: PDFium reads a different object for this number, or none. The object is at index 0 of object stream 6, and PDFium reads another copy of that stream, at offset 281, generation 1, because it keeps another entry for it than the inspector.',
    ],
    [
      'Chrome reads some objects differently',
      'readers',
      "Chrome reads another copy of this object, so it may show other content or run actions that aren't listed here.",
      "Object 1 0: PDFium reads a different object for this number. An /XRefStm stream the inspector couldn't parse gives the catalogue another entry, which PDFium keeps, at offset 556. The inspector uses the cross-reference entry, offset 15.",
    ],
    [
      'Chrome reads some objects differently',
      'readers',
      "Chrome reads another copy of this object, so it may show other content or run actions that aren't listed here.",
      "Object 1 0: PDFium reads a different object for this number. An /XRefStm stream the inspector couldn't parse gives the catalogue another entry, which PDFium keeps, at index 0 of object stream 12. The inspector uses the cross-reference entry, offset 143.",
    ],
    [
      'Chrome reads some objects differently',
      'visible',
      'Chrome finds nothing where the inspector finds this object, so pages, text or actions listed here may be missing there.',
      "Object 4 0: PDFium reads no object for this number. The object is at index 0 of object stream 6, and PDFium can't read that stream, because it keeps another entry for it than the inspector.",
    ],
    [
      'Chrome reads some objects differently',
      'visible',
      "Chrome reads an object that the inspector doesn't list, so it may show content or run actions that aren't listed here.",
      "Object 1 0: PDFium reads an object for this number, and the inspector has none. PDFium doesn't apply the entry that marks it free and reads an older entry, at offset 224.",
    ],
    [
      'Chrome reads some objects differently',
      'visible',
      "Chrome reads an object that the inspector doesn't list, so it may show content or run actions that aren't listed here.",
      "Object 1 0: PDFium reads an object for this number, and the inspector has none. PDFium doesn't apply the entry that marks it free and reads an older entry, at index 0 of object stream 8.",
    ],
    [
      "Chrome can't read part of the index",
      'readers',
      "Chrome can't read part of this file's index, so it scans the whole file instead.",
      "PDFium rebuild: PDFium can't load the /XRefStm stream at offset 707, because its /Prev is negative, so it rebuilds the cross-references by scanning the file and reads the last copy of each object.",
    ],
    [
      'Chrome reads some objects differently',
      'readers',
      "Chrome starts from another main record than the inspector, so it may show other pages or run actions that aren't listed here.",
      'PDFium rebuild: after the rebuild, PDFium reads object 9 0 as the catalogue, because the last trailer in the file names it.',
    ],
    [
      'Chrome reads some objects differently',
      'readers',
      "Chrome reads other copies of some objects in this file, so it may show other content or run actions that aren't listed here.",
      'PDFium rebuild: 3 more object numbers that PDFium reads differently are not listed.',
    ],
    [
      "Wrong positions in the file's index",
      'visible',
      "This file's index gives wrong positions for objects, so other readers may not open it.",
      'Wrong offsets: 5 of 5 offsets in the cross-references are 1 byte too high. The inspector found the objects by scanning the file.',
    ],
    [
      'Something unexpected in the file',
      'visible',
      "The inspector found this file's objects by scanning it, but can't tell whether Chrome does the same.",
      "Cross-reference sections: some offsets are wrong, and the inspector can't tell whether PDFium scans the file and finds the same objects. PDFium may read fewer objects, or different copies of them.",
    ],
    [
      'Damaged index rebuilt',
      'visible',
      "The file's index was damaged, and the inspector couldn't read all the data it needed to rebuild it.",
      'Recovered structure: the objects stored in object stream 3 0 obj are missing, because it could not be read while the cross-references were rebuilt.',
    ],
    [
      'Damaged index rebuilt',
      'visible',
      "The file's index was damaged and had to be rebuilt, so objects or pages may be missing here.",
      'Recovered structure: cross-reference information was invalid. Object locations and relationships may be incomplete.',
    ],
    [
      "Index entry doesn't match the file",
      'visible',
      "The file's index gives the wrong place for an object, so the inspector can't read it.",
      'Object 5 0 is unavailable: invalid cross-reference offset 0.',
    ],
    [
      'Unused index entries',
      undefined,
      "The file's index lists objects that aren't in the file. Nothing in the file refers to them,",
      'Unused index entries, by object number: 13, 16. They point to byte 0, and nothing refers to them.',
    ],
    [
      'Accessibility tags refer to an absent object',
      undefined,
      "The accessibility tags, which describe the file to screen readers, point to something that isn't in it.",
      "Object 10 0: the accessibility tags refer to objects that aren't in the file, by number: 11, 12. Their index entries point to byte 0.",
    ],
    [
      "Refers to more objects the inspector can't read",
      'visible',
      "This object refers to at least one other object that the inspector can't find or read, so some content may be missing.",
      'Dangling or unresolved references not listed: 1. Warnings list the first 1,000 of each object and 10,000 in all.',
    ],
    [
      "Refers to an object the inspector can't read",
      'visible',
      "This object refers to another one that the inspector can't find or read, so some content may be missing.",
      'Dangling or unresolved reference: 4 0 R',
    ],
    [
      'Page list too deep for Chrome',
      'visible',
      "This file's page list is nested too deeply for Chrome, which leaves out page",
      "Object 1027 0: PDFium stops reading the page tree at a /Pages node 1,024 levels below the root, so it doesn't load page 1.",
    ],
    [
      'Page list too deep for Chrome',
      'visible',
      "This file's page list is nested too deeply for Chrome, which leaves out some pages.",
      'Object 5 0: PDFium stops reading the page tree at a /Pages node 1,024 levels below the root.',
    ],
    [
      'Page listed more than once',
      'readers',
      'The file lists the same page more than once, so that page has several numbers.',
      'Object 3 0: the page tree lists this page 2 times, as pages 1 and 2.',
    ],
    [
      'Page list entry that takes a roundabout way',
      'visible',
      "An entry in the file's page list reaches its object in a roundabout way, which Chrome doesn't follow. Any page it leads to may be missing there.",
      "Object 2 0 /Kids[1]: 6 0 leads to 4 0 through another reference. PDFium follows only one reference here, so it can't load any page from this entry.",
    ],
    [
      'Inspector found no page at a page list entry',
      'visible',
      "and can't show it.",
      "Object 2 0 /Kids[1]: 6 0 is null, so PDFium can't load page 2, which it counts here.",
    ],
    [
      'Inspector found no page at a page list entry',
      'readers',
      'Chrome has all its pages before it, but another reader may count the pages differently.',
      "Object 2 0 /Kids[1]: 6 0 is null, so PDFium can't load a page here, but it has all its pages before this entry.",
    ],
    [
      'Inspector found no page at a page list entry',
      'visible',
      "The inspector finds no page at an entry in the file's page list, so Pages leaves it out.",
      'Object 2 0 /Kids[1]: 5 0 is marked free, so PDFium may not load a page here.',
    ],
    [
      'Unusual object in the page list',
      'visible',
      "an object that isn't stored the way a page should be. Chrome can load it as page ",
      "Object 2 0 /Kids[1]: 6 0 is a stream without /Kids. PDFium loads page 2 from it, but the page preview and page text search can't.",
    ],
    [
      'Unusual object in the page list',
      'visible',
      'Chrome has all its pages before it and leaves it out, but another reader may show it.',
      'Object 2 0 /Kids[1]: 6 0 is a stream without /Kids, but PDFium has all its pages before this entry.',
    ],
    [
      'Unusual object in the page list',
      'visible',
      'Pages may leave it out.',
      'Object 2 0 /Kids[1]: 6 0 is a stream without /Kids, so the page preview and page text search may not work.',
    ],
    [
      'Nothing listed in the page list',
      'visible',
      "The file's page list has no pages in it.",
      "Object 2 0: the page tree root has no /Kids. PDFium counts it as page 1 and can't load it.",
    ],
    [
      'Unusual object where the page list should be',
      'visible',
      'The file has an unusual object where its page list should be. Chrome can load it as page 1.',
      "Object 2 0: the page tree root is a stream without /Kids. PDFium loads it as page 1, but the page preview and page text search can't.",
    ],
    [
      'Nothing listed in the page list',
      'visible',
      "The file's page list has no pages in it, so Chrome may count a page that it can't show.",
      'Object 2 0: the page tree root has no /Kids, so PDFium may not load a page here.',
    ],
    [
      'Broken part in the page list',
      'visible',
      "The file's page list can't be read.",
      "Object 2 0: /Kids isn't an array and doesn't lead to one. This page tree root is a /Type /Page object, so Pages lists the object itself. PDFium finds no pages, because /Count doesn't give any.",
    ],
    [
      'Broken part in the page list',
      'visible',
      "The file's page list can't be read, so pages may be missing.",
      "Object 2 0: /Kids isn't an array and doesn't lead to one. This page tree root is a /Type /Page object, so Pages lists the object itself.",
    ],
    [
      'Broken part in the page list',
      'visible',
      "Part of the file's page list can't be read, so pages may be missing here, in Chrome and in other readers.",
      "Object 6 0: /Kids isn't an array and doesn't lead to one, so Pages lists no page from it. PDFium may not load it either.",
    ],
    [
      'Page with its own page list',
      'visible',
      'An object marked as a page also has its own page list.',
      'Object 6 0: this /Type /Page object has /Kids, so it is read as a /Pages node and not listed as a page.',
    ],
    [
      "Page count doesn't match the pages found",
      'visible',
      'The file claims more pages than it has, so page',
      "Object 6 0: /Count is 5, but this node has no /Kids. PDFium takes this page tree to have 6 pages, so it can't load page 3.",
    ],
    [
      "Page count doesn't match the pages found",
      'visible',
      'The file may claim more pages than it has, so Chrome may not show page',
      'Object 6 0: /Count is 3, but the page tree lists 1 page under this node. PDFium may take this page tree to have 4 pages, so it may not load page 4.',
    ],
    [
      "Page count doesn't match the pages found",
      'visible',
      'The file claims fewer pages than it has, so Chrome and the page preview may leave out page',
      "Object 2 0: /Count is 1, but the page tree lists 3 pages under this node. PDFium takes this page tree to have 1 page, so it doesn't reach page 2 in Pages (4 0).",
    ],
    [
      "Page count doesn't match the pages found",
      'visible',
      'The file claims far too many pages, so Chrome and the page preview may show none.',
      "Object 4 0: /Count is 1,048,574, but the page tree lists 1 page under this node. PDFium's own count of the pages reaches 1,048,575, which is too many for it, so it finds no pages.",
    ],
    [
      "Page count doesn't match the pages found",
      'visible',
      'The file gives the wrong number of pages, so some may be missing from Chrome, the page preview or Pages here.',
      'Object 2 0: /Count is 1, but the page tree lists 2 pages under this node. PDFium takes this page tree to have 1 page, so Pages leaves out 6 0.',
    ],
    [
      "Page count doesn't match the pages found",
      'readers',
      "The page count for part of the file's page list doesn't match the pages the inspector found, so other readers may count the pages differently.",
      'Object 7 0: /Count is 2, but the page tree lists 1 page under this node.',
    ],
    [
      'Page count too high for Chrome',
      'visible',
      'The file has or claims more pages than Chrome can open, so Chrome and the page preview may show none.',
      "Object 2 0: PDFium's own count of the pages reaches 1,048,575, which is too many for it, so it finds no pages.",
    ],
    [
      'Chrome counts the pages differently',
      'visible',
      'Chrome counts more pages in this file than it can load, so page',
      "Object 2 0: PDFium takes this page tree to have 1 page, so it can't load page 1.",
    ],
    [
      'Chrome may count the pages differently',
      'visible',
      'Chrome may count more pages in this file than it can load, so it may not show page',
      'Object 2 0: PDFium may take this page tree to have 1 page, so it may not load page 1.',
    ],
    [
      'Chrome counts the pages differently',
      'visible',
      'Chrome may stop before the last page of this file, so it and the page preview may leave out page',
      "Object 2 0: PDFium takes this page tree to have 1 page, so it doesn't reach page 1 in Pages (3 0).",
    ],
    [
      'Chrome counts the pages differently',
      'visible',
      'Chrome may count the pages of this file differently, so some may be missing from Chrome, the page preview or Pages here.',
      'Object 2 0: PDFium takes this page tree to have 1 page, so Pages leaves out 4 0.',
    ],
    [
      'Page list could not be read',
      'visible',
      "The inspector couldn't read the file's page list, so Pages may be empty or incomplete.",
      'Page tree: /Kids is not an array.',
    ],
    [
      'Encrypted data may be cut off',
      'visible',
      "This object's encrypted data has a few bytes left over at the end, which the inspector leaves out.",
      "Encrypted stream data truncated: the AES ciphertext isn't a whole number of 16-byte blocks, so its last 1 byte was left out and not decrypted. The blocks before them decrypt with valid padding, so the left-out bytes are probably extra data after the encrypted stream, such as an end-of-line that /Length counts.",
    ],
    [
      'Encrypted data may be cut off',
      'visible',
      "This object's data is empty once decrypted.",
      'Encrypted stream data truncated: the stream has a 16-byte AES initialisation vector and no ciphertext after it. The decrypted stream is empty.',
    ],
    [
      'Encrypted data may be cut off',
      'visible',
      "This object's encrypted data may be cut off, so the end of its text, image or other content may be missing.",
      "Encrypted stream data truncated: the AES ciphertext isn't a whole number of 16-byte blocks, so its last 1 byte was left out and not decrypted. The whole blocks don't end in valid padding, so the stream was probably cut off, or it was never encrypted.",
    ],
    [
      'Encrypted data may be damaged',
      'visible',
      "This object's encrypted data may be cut off or damaged, so its text, image or other content may be wrong or cut short.",
      "Encrypted stream padding invalid: the AES ciphertext doesn't end in valid padding, so the data may be cut off or damaged. All the decrypted blocks are kept.",
    ],
    [
      'Data cut off or damaged',
      'visible',
      "This object's data is cut off or damaged.",
      "The stream's Flate data ends before its end marker, so it was probably cut off and some of its decoded data may be missing.",
    ],
    [
      'Start of data not marked properly',
      'visible',
      "The word that marks the start of this object's data is damaged or missing, so the data isn't read.",
      `Damaged stream keyword: the word after the dictionary is "streem" instead of "stream", so the inspector doesn't read the data that follows.`,
    ],
    [
      'Bytes left over at the end of the index',
      'visible',
      "The file's index has some bytes left over at the end.",
      'Cut-off row in this cross-reference stream: The data ends partway through a PNG predictor row: the last row has 3 of its 8 bytes, including its filter-type byte. Those 3 bytes are left out of the decoded data.',
    ],
    [
      'Block of objects cut off or damaged',
      'visible',
      'A block that holds several objects is cut off or damaged.',
      'Cut-off row in this object stream, whose encrypted data is cut off or damaged: The data ends partway through a PNG predictor row: the last row has 1 of its 8 bytes, including its filter-type byte. That byte is left out of the decoded data.',
    ],
    [
      'Bytes left over in a block of objects',
      'visible',
      'A block that holds several objects ends partway through.',
      'Cut-off row in this object stream: The data ends partway through a PNG predictor row: the last row has 2 of its 6 bytes, including its filter-type byte. Those 2 bytes are left out of the decoded data.',
    ],
    [
      'More blocks with bytes left over',
      'visible',
      'Some blocks of data in this file end partway through.',
      'Cut-off rows not listed: 3 more streams have one.',
    ],
    [
      "Chrome can't read this block of objects",
      'visible',
      "Chrome can't read a block of objects in this file.",
      "PDFium can't read this object stream because of its /Crypt filter, so it reads none of the objects packed in it and may use other copies of them.",
    ],
    [
      'Object from the end of a damaged block',
      'visible',
      'This object comes from the end of a block of data that is cut off or damaged, so what you see may be wrong or cut short.',
      'Packed object may be cut off or damaged: it reaches the last 32 bytes of object stream 3 0, whose encrypted data is cut off or damaged.',
    ],
    [
      'Object from a damaged block',
      'visible',
      'This object comes from a block of data that is cut off or damaged, so what you see for it may be wrong.',
      'Packed object may be damaged: it is in object stream 5 0, whose Flate data is cut off or damaged.',
    ],
    [
      'More objects from damaged blocks',
      'visible',
      'Some objects come from damaged blocks of data, so what you see for them may be wrong.',
      'More packed objects may be damaged: 700 more objects are in object streams whose data is cut off or damaged. Issues lists the first 100.',
    ],
    [
      'Encrypted text may be cut off',
      'visible',
      'Some encrypted text in this object may be cut off, so what you see may be cut short or empty.',
      'Encrypted string data truncated: 1 string in this object has a 16-byte AES initialisation vector and no ciphertext after it. The decrypted string is empty.',
    ],
    [
      'Encrypted text may be damaged',
      'visible',
      'Some encrypted text in this object may be cut off or damaged, so the end of it may be wrong or missing.',
      "Encrypted string padding invalid: the AES ciphertext of 1 string in this object doesn't end in valid padding, so the data may be cut off or damaged. All the decrypted blocks are shown.",
    ],
    ['Object cut off or damaged', 'visible', 'This object looks cut off or damaged.', 'Object 5 0 appears corrupted or truncated'],
    [
      'Object could not be read',
      'visible',
      "The inspector couldn't read an object in this file, so any page, text or image that needs it may be missing here.",
      'Object 3 0 could not be resolved.',
    ],
    [
      'Something unexpected in the file',
      'visible',
      'The inspector had trouble reading an object in this file, so any page, text or image that needs it may be missing or wrong.',
      'Object 4 0: Unexpected keyword: e',
    ],
    [
      'Something unexpected in the file',
      'visible',
      'Some objects in this file look cut off or damaged.',
      'Corrupted or truncated objects not listed: 3 more objects run into the next one.',
    ],
    [
      'Something unexpected in the file',
      'visible',
      "The inspector couldn't read part of the file's index, so some objects, pages or text may be missing here.",
      'Circular xref reference at offset 655',
    ],
    [
      'Something unexpected in the file',
      'readers',
      "The inspector can't tell exactly how Chrome reads this file's index.",
      "Cross-reference sections: whitespace or a comment comes before a section, so the offset that leads there may be wrong. The inspector can't tell that PDFium reads the file by its sections, so it rebuilt the cross-references by scanning the file. PDFium may read different copies of objects.",
    ],
    ['Something unexpected in the file', 'visible', "The file's page list leads back to itself.", 'Circular reference in page tree: 6 0'],
    [
      'Something unexpected in the file',
      'visible',
      'The file asks for one version of an object but holds another.',
      'Generation mismatch for object 3: expected 1, got 0',
    ],
    [
      'Something unexpected in the file',
      'visible',
      "The file doesn't start the way a PDF should, so other readers may not open it.",
      'PDF header found at offset 5 (expected 0)',
    ],
    [
      'Something unexpected in the file',
      'visible',
      'The file gives the wrong length for some data, so content may be cut short.',
      'Object parse warning at offset 361: Stream /Length 7 does not point at endstream, scanning for actual end',
    ],
    [
      'Something unexpected in the file',
      undefined,
      "The inspector found something it didn't expect in the file, and can't tell whether it changes what you see.",
      'Unexpected keyword: y',
    ],
    [
      'Inspection limited',
      'visible',
      "The inspector couldn't read the file's page list, because of its own limits",
      'Page tree: Document reached the 128 MiB total decoded-data limit',
    ],
    [
      'Unusual object where the page list should be',
      'visible',
      'The file has an unusual object where its page list should be. Pages may leave it out.',
      'Object 2 0: the page tree root is a stream without /Kids, so the page preview and page text search may not work.',
    ],
    [
      "Index entry doesn't match the file",
      'visible',
      'Other readers may show this object differently or leave it out',
      "Cross-reference target has a different object identity: the entry gives generation 0, and the object's header gives 1.",
    ],
    [
      "Index entry doesn't match the file",
      'visible',
      "What you see here may be wrong or missing, because the file's index leads to a different object.",
      "Cross-reference target has a different object identity: the entry leads to object 3 0, so PDFium can't load this one from it.",
    ],
    [
      "Index entry doesn't match the file",
      'visible',
      'Text or images in this object may be garbled.',
      "Cross-reference target has a different object identity: the entry gives generation 0, and the object's header gives 1. It was decrypted with generation 1, as in PDFium, but nothing shows that this is the right one.",
    ],
    [
      "Index entry doesn't match the file",
      'readers',
      'Chrome may show garbled text or nothing for this object, but the inspector can read it.',
      "Cross-reference target has a different object identity: the entry gives generation 0, and the object's header gives 1. It was decrypted with generation 0, but PDFium uses 1, which doesn't decrypt it.",
    ],
    [
      'Inspector found no page at a page list entry',
      'visible',
      "An entry in the file's page list leads to no page, so Chrome may count a page that it can't show.",
      "Object 7 0 /Kids[0]: this entry is null, so PDFium can't load a page here.",
    ],
    [
      'Inspector found no page at a page list entry',
      'visible',
      "The inspector finds no page at an entry in the file's page list, so Pages leaves it out.",
      '/Kids entries without a page not listed: 999,899.',
    ],
    [
      'Something unexpected in the file',
      'visible',
      'The inspector had trouble reading an object in this file,',
      'Failed to extract object at index 3 from stream 4: Unexpected delimiter: ]',
    ],
    [
      'Something unexpected in the file',
      'visible',
      'Two objects in this file have the same number, and one holds the encryption details.',
      'Object 9 in object stream 5 is ignored: the encryption dictionary has its number',
    ],
    [
      'Chrome reads some objects differently',
      'readers',
      'Chrome may read other copies of some objects in this file,',
      "PDFium rebuild: something this version doesn't know.",
    ],
  ];

  it.each(ROWS)('%s, %s: %s', (title, effect, says, evidence) => {
    const issue = diagnosticIssue(evidence);

    expect(issue).toMatchObject({ evidence, title });
    expect(issue.effect).toBe(effect);
    expect(issue.summary).toContain(says);
    expect(issue.summary).not.toContain('$1');
  });

  it('has a row for every opening', () => {
    const reached = new Set(
      ROWS.map(([, , , evidence]) => {
        const { summary, title } = diagnosticIssue(evidence);

        return title + withoutPageNumber(summary.replace(OFFSET_SENTENCE, ''));
      })
    );
    const missing = OPENINGS.filter(({ summary, title, titles }) => {
      const isReached = titles.some((name) => {
        return reached.has(name + withoutPageNumber(summary));
      });

      return !isReached && title !== 'Data could not be read';
    });

    expect(missing).toEqual([]);
  });

  it.each([
    [true, 'and takes the last copy, at offset 138. The inspector uses the cross-reference entry, offset 101.'],
    [false, 'and takes the last copy, at index 0 of object stream 81. The inspector uses the cross-reference entry, offset 101.'],
    [false, "because PDFium can't load the /XRefStm stream at offset 707. The inspector uses the cross-reference entry, offset 101."],
  ])('points to an offset (%s) only when the evidence gives the one of the copy: %s', (points, end) => {
    const { summary } = diagnosticIssue(`Object 5 0: PDFium reads a different object for this number. It scans the file ${end}`);

    expect(summary.endsWith(OFFSET_SENTENCE)).toBe(points);
  });

  it.each([
    'Object 1 0: the cross-references give the catalogue no in-use entry, so the inspector reads none. PDFium rebuilds the cross-references by scanning the file. The last copy is at offset 949, and PDFium reads that one unless it kept another copy of object 1 from before the rebuild.',
    'Object 5 0: PDFium reads a different object for this number. PDFium counts no pages, so it rebuilds the cross-references by scanning the file and takes the last copy, at offset 138. The inspector uses the cross-reference entry, offset 101. PDFium may have read another copy of object 5 before the rebuild, and it then keeps that one.',
  ])('does not point to a copy when PDFium may have kept another: %s', (evidence) => {
    expect(diagnosticIssue(evidence).summary).not.toContain(OFFSET_SENTENCE);
  });
});

describe('openings for evidence the inspector does not know', () => {
  it.each([
    '',
    'Something unexpected',
    'PDFium rebuild: something unexpected',
    'Object 5 0: PDFium reads a different object, for some reason',
    'Object 5 0: PDFium reads an object, for some reason',
    'Object 5 0: something unexpected',
    'Page tree: something unexpected',
    'Failed to extract object: something unexpected',
    '/Kids entries without a page not listed: something unexpected',
  ])('are cautious: %j', (evidence) => {
    const { summary } = diagnosticIssue(evidence);

    expect(summary).toMatch(/\bmay\b|can't tell whether/);
    expect(summary).not.toMatch(/Chrome (?:reads|finds|can't|opens|counts|starts)/);
  });
});

describe('issues for streams that could not be read whole', () => {
  it('says the data could not be read when the inspector has nothing to show', () => {
    expect(streamIssue('incorrect header check', '4 0', true)).toMatchObject({
      effect: 'visible',
      evidence: 'incorrect header check',
      objectId: '4 0',
      severity: 'warning',
      summary: expect.stringContaining("couldn't read this object's data"),
      title: 'Data could not be read',
    });
  });

  it('keeps the kind of a limit, and of a stream that was read in part', () => {
    const limit = 'Decoded inspection does not support /DCTDecode. Raw stream bytes remain available.';
    const partial =
      "The stream's Flate data ends before its end marker, so it was probably cut off and some of its decoded data may be missing.";

    expect(streamIssue(limit, '4 0', true)).toEqual(diagnosticIssue(limit, '4 0'));
    expect(streamIssue(partial, '4 0', false)).toEqual(diagnosticIssue(partial, '4 0'));
  });
});

/** The first page PDFium can't list, which stops the preview and page text search from opening the file. */
const unlistedPage = async (bytes: Uint8Array) => {
  const engine = localEngine();

  try {
    const document = await engine.open({ bytes: bytes.slice().buffer, kind: 'bytes' });

    await document.pages.list();

    return undefined;
  } catch (error) {
    return unloadablePage(error);
  } finally {
    await engine.destroy();
  }
};

describe('openings that say the page preview and page text search do not work', () => {
  const NO_PREVIEW = "The page preview and page text search here don't work for this file.";
  const PAGE = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] >>';
  const PAGE_STREAM = '<< /Type /Page /MediaBox [0 0 300 200] /Length 1 >>\nstream\nx\nendstream';
  const FILES: [title: string, page: number, root: string, node?: string][] = [
    ["Page count doesn't match the pages found", 3, '<< /Type /Pages /Count 3 /Kids [3 0 R 4 0 R] >>'],
    ["Page count doesn't match the pages found", 1, '<< /Type /Pages /Count 1 /Kids [] >>'],
    ['Chrome counts the pages differently', 2, '<< /Type /Pages /Kids [3 0 R 5 0 R] >>', '<< /Type /Page /Kids [] >>'],
    ['Inspector found no page at a page list entry', 2, '<< /Type /Pages /Count 2 /Kids [3 0 R null] >>'],
    ['Unusual object in the page list', 2, '<< /Type /Pages /Count 2 /Kids [3 0 R 5 0 R] >>', PAGE_STREAM],
    ['Nothing listed in the page list', 1, '<< /Type /Pages /Count 1 >>'],
    ['Unusual object where the page list should be', 1, PAGE_STREAM],
  ];
  const issueOf = async (bytes: Uint8Array, title: string) => {
    return documentIssues(await new PdfInspector().open(bytes)).find((issue) => {
      return issue.title === title;
    });
  };

  const fileOf = (root: string, node = 'null'): Uint8Array => {
    return classicPdf([
      [1, '<< /Type /Catalog /Pages 2 0 R >>'],
      [2, root],
      [3, PAGE],
      [4, PAGE],
      [5, node],
    ]).bytes;
  };

  it.each(FILES)('%s: PDFium cannot list page %i of %s', async (title, page, root, node) => {
    const bytes = fileOf(root, node);

    expect((await issueOf(bytes, title))?.summary).toContain(NO_PREVIEW);
    expect(await unlistedPage(bytes)).toBe(page);
  });

  it('are all covered by a file', async () => {
    const said = await Promise.all(
      FILES.map(async ([title, , root, node]) => {
        return withoutPageNumber((await issueOf(fileOf(root, node), title))!.summary);
      })
    );

    expect(
      OPENINGS.filter(({ summary }) => {
        return summary.includes(NO_PREVIEW) && !said.includes(withoutPageNumber(summary));
      })
    ).toEqual([]);
  });
});

describe('openings checked against what the inspector and PDFium show for a file', () => {
  const pageOf = (contents: number, more = '') => {
    return `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents ${contents} 0 R ${more}>>`;
  };

  const contents = (mark: string) => {
    return `<< /Length 5 >>\nstream\n${mark} w n\nendstream`;
  };

  /** Pages 3 and 5, with contents 4 and 6. */
  const twoPages = (second = pageOf(6), trailer = '') => {
    const objects = [
      [1, '<< /Type /Catalog /Pages 2 0 R >>'],
      [2, '<< /Type /Pages /Count 2 /Kids [3 0 R 5 0 R] >>'],
      [3, pageOf(4)],
      [4, contents('1')],
      [5, second],
      [6, contents('2')],
    ];

    return classicPdf(objects, { trailer }) as { bytes: Uint8Array; offsets: Map<number, number>; size: number; xref: number };
  };

  const latin1 = (bytes: Uint8Array) => {
    return Buffer.from(bytes).toString('latin1');
  };

  const bytesOf = (text: string) => {
    return new Uint8Array(Buffer.from(text, 'latin1'));
  };

  const offsetRow = (offset: number) => {
    return `${String(offset).padStart(10, '0')} 00000 n `;
  };

  const freedPage = () => {
    const { bytes, size, xref } = twoPages();

    return bytesOf(
      `${latin1(bytes)}xref\n5 1\n0000000000 00000 f \ntrailer\n<< /Size ${size} /Root 1 0 R /Prev ${xref} >>\nstartxref\n${bytes.length}\n%%EOF\n`
    );
  };

  /** A damaged file whose second page, in an object stream, can't be parsed. */
  const packedPages = () => {
    const objects = [
      [1, '<< /Type /Catalog /Pages 2 0 R >>'],
      [2, '<< /Type /Pages /Count 2 /Kids [3 0 R 5 0 R] >>'],
      [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] >>'],
      [5, '<< /Type /Page /Parent 2 0 R /Foo ] /MediaBox [0 0 300 200] >>'],
    ] as const;
    let index = '';
    let body = '';

    for (const [number, value] of objects) {
      index += `${number} ${body.length} `;
      body += `${value}\n`;
    }

    const data = deflateSync(Buffer.from(index + body)).toString('latin1');

    return bytesOf(
      `%PDF-1.7\n4 0 obj\n<< /Type /ObjStm /N 4 /First ${index.length} /Length ${data.length} /Filter /FlateDecode >>\nstream\n${data}\nendstream\nendobj\ntrailer\n<< /Root 1 0 R /Size 6 >>\n%%EOF\n`
    );
  };

  const inspect = async (bytes: Uint8Array, evidence: string) => {
    const document = await new PdfInspector().open(bytes);
    const issue = documentIssues(document).find((item) => {
      return item.evidence.includes(evidence);
    });

    return { document, issue };
  };

  /** How many pages PDFium lists. */
  const listedPages = async (bytes: Uint8Array) => {
    const engine = localEngine();

    try {
      const document = await engine.open({ bytes: bytes.slice().buffer, kind: 'bytes' });

      return (await document.pages.list()).pages.length;
    } finally {
      await engine.destroy();
    }
  };

  it("says Chrome can't load an object when its entry leads to one with another number", async () => {
    const { bytes, offsets } = twoPages();
    const wrong = bytesOf(latin1(bytes).replace(offsetRow(offsets.get(6)!), offsetRow(offsets.get(4)!)));
    const { document, issue } = await inspect(wrong, 'different object identity');

    expect(issue).toMatchObject({ objectId: '6 0', summary: expect.stringContaining("Chrome can't load this one from there") });
    expect(
      document.objects.some(({ id }) => {
        return id === '6 0';
      })
    ).toBe(true);
  });

  it('says so too when only its generation is another', async () => {
    const { document, issue } = await inspect(bytesOf(latin1(twoPages().bytes).replace('6 0 obj', '6 1 obj')), 'different object identity');

    expect(issue).toMatchObject({
      objectId: '6 0',
      summary: expect.stringContaining('gives another version for it'),
      title: "Index entry doesn't match the file",
    });
    expect(
      document.objects.some(({ id }) => {
        return id === '6 0';
      })
    ).toBe(true);
  });

  it.each([
    ['is marked free', freedPage()],
    ["can't be read", twoPages(pageOf(6, '/Foo ] ')).bytes],
    ['is missing', packedPages()],
  ])('says Chrome may show a page at an entry that %s, as PDFium does', async (fault, bytes) => {
    const { document, issue } = await inspect(bytes, `5 0 ${fault}, so PDFium may not load a page here.`);

    expect(document.pages).toEqual(['3 0']);
    expect(issue).toMatchObject({
      summary: expect.stringContaining('so Pages leaves it out. Chrome may show a page there'),
      title: 'Inspector found no page at a page list entry',
    });
    expect(await listedPages(bytes)).toBe(2);
  });

  /** Page 3, then a page list (7) over page 5. */
  const nestedPages = (root: string, nested: string, more: [number, string][] = []) => {
    const objects = [
      [1, '<< /Type /Catalog /Pages 2 0 R >>'],
      [2, `<< /Type /Pages ${root}/Kids [3 0 R 7 0 R] >>`],
      [3, pageOf(4)],
      [4, contents('1')],
      [5, pageOf(6)],
      [6, contents('2')],
      [7, `<< /Type /Pages /Parent 2 0 R ${nested} >>`],
      ...more,
    ];

    return classicPdf(objects).bytes as Uint8Array;
  };

  it('does not call a page count wrong when it is higher than the pages found because a page list can not be read', async () => {
    const bytes = nestedPages('/Count 3 ', '/Count 2 /Kids [5 0 R 8 0 R] /Foo ]', [[8, pageOf(6)]]);
    const { document, issue } = await inspect(bytes, '/Count');

    expect(document.pages).toEqual(['3 0']);
    expect(issue?.title).toBe("Page count doesn't match the pages found");
    expect(await listedPages(bytes)).toBe(3);
  });

  it('says the page count, not the number of pages, is too high for Chrome in a file with two pages', async () => {
    const twice: [number, string][] = [
      [8, '<< /A 1 >>'],
      [8, '<< /A 2 >>'],
    ];
    const text = latin1(nestedPages('', '/Count 1048574 /Kids [5 0 R]', twice));
    // The index leads to the first copy, and PDFium's rebuild takes the last one.
    const bytes = bytesOf(text.replace(offsetRow(text.lastIndexOf('8 0 obj')), offsetRow(text.indexOf('8 0 obj'))));
    const { document, issue } = await inspect(bytes, 'PDFium still counts too many pages');

    expect(document.pages).toEqual(['3 0', '5 0']);
    expect(issue?.title).toBe('Page count too high for Chrome');
    expect(await listedPages(bytes)).toBe(0);
  });

  it('says a page that could not be taken from an object stream may be missing', async () => {
    const { document, issue } = await inspect(packedPages(), 'Failed to extract object at index 3 from stream 4');

    expect(document.pages).toEqual(['3 0']);
    expect(issue).toMatchObject({ effect: 'visible', summary: expect.stringContaining('may be missing or wrong') });
  });

  it('says the inspector may have checked nothing in a file with unsupported encryption', async () => {
    const encryption =
      '/Encrypt << /Filter /Weird /V 9 /R 9 /Length 128 >> /ID [<00112233445566778899aabbccddeeff> <00112233445566778899aabbccddeeff>]';
    const { document, issue } = await inspect(twoPages(undefined, encryption).bytes, 'Unsupported security handler');

    expect(document.objects).toEqual([]);
    expect(issue).toMatchObject({ effect: 'visible', summary: expect.stringContaining("couldn't check some or all of this file") });
  });

  it('does not say the index is incomplete when it only has extra bytes', async () => {
    const { document, issue } = await inspect(
      predictedStreamsPdf({ xref: { columns: 7, extra: 3 } }).bytes,
      'Cut-off row in this cross-reference'
    );

    expect(document.objects).toHaveLength(5);
    expect(issue?.summary).toContain('If not, they are extra bytes that nothing needs.');
  });
});
