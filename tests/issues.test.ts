import { describe, expect, it } from 'vitest';

import type { IssueSeverity, PdfIssue } from '../src/lib/pdf/issues';
import type { PdfDocumentInfo } from '../src/lib/pdf/types';

// @ts-expect-error local JavaScript fixtures have no declarations
import { classicPdf, minimalPdf } from '../scripts/fixtures/pdf-fixtures.mjs';
import { PdfInspector } from '../src/lib/pdf/inspector';
import { diagnosticIssue, documentIssues, issueSummary } from '../src/lib/pdf/issues';
import { MAX_DANGLING_WARNINGS, MAX_DOCUMENT_DANGLING_WARNINGS, MAX_PACKED_DAMAGE_ISSUES } from '../src/lib/pdf/limits';
import { omittedWarning } from '../src/lib/pdf/value-tree';

describe('PDF diagnostics', () => {
  it('reports a clean parse without claiming validation', async () => {
    const document = await new PdfInspector().open(minimalPdf().bytes);

    expect(issueSummary(documentIssues(document))).toBe('No issues detected by these checks.');
  });

  it('keeps parser warnings that quote a PDF name containing a limit word apart from inspection limits', async () => {
    const fixture = classicPdf([
      [1, '<< /Type /Catalog /Pages 2 0 R >>'],
      [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
      [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Limit >>'],
      [4, '<< /Budget >>'],
      [5, '<< /Unsupported >>'],
    ]);
    const issues = documentIssues(await new PdfInspector().open(fixture.bytes));

    expect(
      issues.map((item) => {
        return [item.objectId, item.severity, item.evidence];
      })
    ).toEqual(
      expect.arrayContaining([
        ['3 0', 'warning', 'Missing value for key Limit'],
        ['4 0', 'warning', 'Missing value for key Budget'],
        ['5 0', 'warning', 'Missing value for key Unsupported'],
      ])
    );
    expect(
      issues.filter((item) => {
        return item.severity === 'limitation';
      })
    ).toEqual([]);
  });

  it('retains recovery evidence', async () => {
    const fixture = minimalPdf();
    const document = await new PdfInspector().open(fixture.bytes.slice(0, fixture.xref));

    expect(documentIssues(document)).toContainEqual(
      expect.objectContaining({
        severity: 'warning',
        title: 'Damaged cross-references recovered',
      })
    );
  });

  it('links dangling reference findings to the referring object, not the missing target', async () => {
    const fixture = classicPdf([
      [1, '<< /Type /Catalog /Pages 2 0 R /Missing 99 0 R >>'],
      [2, '<< /Type /Pages /Kids [] /Count 0 >>'],
    ]);
    const document = await new PdfInspector().open(fixture.bytes);
    const issues = documentIssues(document);

    expect(issues).toContainEqual(
      expect.objectContaining({
        evidence: 'Dangling or unresolved reference: 99 0 R',
        objectId: '1 0',
        title: 'Unresolved object reference',
      })
    );
    document.objects[0].warnings.push(...document.objects[0].warnings);
    expect(documentIssues(document)).toEqual(issues);
  });

  it.each([
    [MAX_DANGLING_WARNINGS, MAX_DANGLING_WARNINGS, undefined],
    [MAX_DANGLING_WARNINGS + 1, MAX_DANGLING_WARNINGS + 1, 1],
    [MAX_DANGLING_WARNINGS + 2500, MAX_DANGLING_WARNINGS + 1, 2500],
  ])('lists the first dangling references of an object one by one and counts the rest (%i missing)', async (count, warnings, unlisted) => {
    const missing = Array.from({ length: count }, (_, index) => {
      return `${100 + index} 0 R`;
    }).join(' ');
    const fixture = classicPdf([
      [1, `<< /Type /Catalog /Pages 2 0 R /Missing [${missing}] >>`],
      [2, '<< /Type /Pages /Kids [] /Count 0 >>'],
    ]);
    const document = await new PdfInspector().open(fixture.bytes);
    const [catalog] = document.objects;

    expect(catalog.references).toHaveLength(count + 1);
    expect(catalog.warnings).toHaveLength(warnings);
    if (unlisted === undefined) {
      expect(catalog.warnings.at(-1)).toMatch(/^Dangling or unresolved reference: /);

      return;
    }

    expect(catalog.warnings.at(-1)).toBe(
      `Dangling or unresolved references not listed: ${unlisted.toLocaleString('en-US')}. Warnings list the first 1,000 of each object and 10,000 in all.`
    );
    expect(documentIssues(document)).toContainEqual(
      expect.objectContaining({ objectId: '1 0', severity: 'warning', title: 'More unresolved object references' })
    );
  });

  it('stops listing dangling references one by one past the document limit', async () => {
    const objects = Math.ceil(MAX_DOCUMENT_DANGLING_WARNINGS / MAX_DANGLING_WARNINGS) + 2;
    const fixture = classicPdf([
      [1, '<< /Type /Catalog /Pages 2 0 R >>'],
      [2, '<< /Type /Pages /Kids [] /Count 0 >>'],
      ...Array.from({ length: objects }, (_, object) => {
        const missing = Array.from({ length: MAX_DANGLING_WARNINGS }, (_, index) => {
          return `${100_000 + object * MAX_DANGLING_WARNINGS + index} 0 R`;
        }).join(' ');

        return [object + 3, `[${missing}]`];
      }),
    ]);
    const document = await new PdfInspector().open(fixture.bytes);
    const listed = document.objects.flatMap((object) => {
      return object.warnings.filter((warning) => {
        return warning.startsWith('Dangling or unresolved reference: ');
      });
    });
    const last = document.objects.at(-1)!;

    expect(listed).toHaveLength(MAX_DOCUMENT_DANGLING_WARNINGS);
    expect(last.warnings).toEqual([
      'Dangling or unresolved references not listed: 1,000. Warnings list the first 1,000 of each object and 10,000 in all.',
    ]);
  }, 30_000);
});

const LIMITED = 'This part could not be checked by the viewer. This does not establish a defect in the PDF.';
const INVALID_TARGET = 'The object index points to an invalid location or a different object. Referenced content may be unavailable.';
const UNAVAILABLE = 'The parser could not read this object. Content or relationships depending on it may be missing.';

const documentWith = function documentWith(warnings: string[], objects: Record<string, string[]> = {}): PdfDocumentInfo {
  return {
    objects: Object.entries(objects).map(([id, objectWarnings]) => {
      return { id, warnings: objectWarnings };
    }),
    warnings,
  } as unknown as PdfDocumentInfo;
};

it('lists objects in a damaged object stream one by one only up to a limit, and still lists every other warning', () => {
  const damaged = 'Packed object may be damaged: it is in object stream 3 0, whose encrypted data is cut off or damaged.';
  const objects = Object.fromEntries(
    Array.from({ length: MAX_PACKED_DAMAGE_ISSUES + 2 }, (_, i) => {
      return [`${i + 10} 0`, [damaged]];
    })
  );
  const listed = (more: Record<string, string[]>) => {
    return documentIssues(documentWith([], { ...objects, ...more })).map(({ evidence, objectId }) => {
      return [objectId, evidence];
    });
  };

  const issues = listed({ '900 0': [damaged, 'Missing value for key A'] });

  expect(issues).toHaveLength(MAX_PACKED_DAMAGE_ISSUES + 2);
  expect(issues.slice(-2)).toEqual([
    ['900 0', 'Missing value for key A'],
    [
      undefined,
      'More packed objects may be damaged: 3 more objects are in object streams whose data is cut off or damaged. Issues lists the first 100.',
    ],
  ]);
});

const issue = function issue(severity: IssueSeverity): PdfIssue {
  return { ...diagnosticIssue('Something unexpected'), severity };
};

describe('diagnostic classification', () => {
  it.each([
    [
      'Encrypted document unlocked locally. Properties and decoded streams are decrypted; source, raw streams, and file offsets refer to the original encrypted bytes.',
      'info',
      'Document unlocked locally',
      'Properties are decrypted; source bytes and offsets still refer to the original encrypted file.',
    ],
    ['Decoded inspection does not support /DCTDecode. Raw stream bytes remain available.', 'limitation', 'Inspection limited', LIMITED],
    ['The encryption information is invalid or unsupported. Try an unencrypted copy.', 'limitation', 'Inspection limited', LIMITED],
    ['Decoded stream exceeds the 32 MiB inspection limit.', 'limitation', 'Inspection limited', LIMITED],
    [
      'Encrypted document: a password is required for structure inspection. Original file bytes remain available.',
      'limitation',
      'Inspection limited',
      LIMITED,
    ],
    ['PDF parser worker failed.', 'limitation', 'Inspection limited', LIMITED],
    [
      'PDF operation exceeded 15 seconds. Original bytes are still available; try a smaller file.',
      'limitation',
      'Inspection limited',
      LIMITED,
    ],
    // No message of the viewer's own uses this form, but parser and engine errors reach the list unchanged.
    ['Password required.', 'limitation', 'Inspection limited', LIMITED],
    // The viewer's and the parser's own limit messages, which may quote a name after their fixed wording.
    ['Decoded inspection does not support /Limit. Raw stream bytes remain available.', 'limitation', 'Inspection limited', LIMITED],
    ['Object 9 0: Unsupported inspection stream filter: /LZWDecode', 'limitation', 'Inspection limited', LIMITED],
    ['Object 9 0: Decoded stream exceeds the 32 MiB inspection limit', 'limitation', 'Inspection limited', LIMITED],
    ['Object 9 0: Document reached the 128 MiB total decoded-data limit', 'limitation', 'Inspection limited', LIMITED],
    [omittedWarning(1, 'this object'), 'limitation', 'Inspection limited', LIMITED],
    [omittedWarning(11, 'this object'), 'limitation', 'Inspection limited', LIMITED],
    [
      'Properties are too large to transfer from the parser. This passes an inspection limit; Source still shows the object.',
      'limitation',
      'Inspection limited',
      LIMITED,
    ],
    ['Encryption error: Unsupported security handler: Limit', 'limitation', 'Inspection limited', LIMITED],
    ['Encryption error: Unsupported encryption version: 7', 'limitation', 'Inspection limited', LIMITED],
    [
      "Encrypted stream data truncated: the AES ciphertext isn't a whole number of 16-byte blocks, so its last 3 bytes were left out and not decrypted. The decrypted stream is empty.",
      'warning',
      'Encrypted stream data truncated',
      "The stream's encrypted data doesn't end on a 16-byte AES block, or has nothing after its initialisation vector. The inspector decrypts the whole blocks and leaves out the bytes after them. If the whole blocks end in valid padding, those bytes are usually extra data, such as an end-of-line that /Length counts. If not, the stream was probably cut off, so its end is missing, and a compressed stream decodes only as far as its data goes. A stream that was never encrypted gives the same warning. The evidence says which applies.",
    ],
    [
      "The stream's Flate data ends before its end marker, so it was probably cut off and some of its decoded data may be missing.",
      'warning',
      'Stream decoded only in part',
      "The stream's encrypted or compressed data is cut off or damaged. The inspector shows what it could decode, so the end may be missing and some of the rest may be wrong.",
    ],
    [
      "PDFium can't read this object stream because of its /Crypt filter, so it reads none of the objects packed in it and may use other copies of them.",
      'warning',
      "PDFium can't read this object stream",
      "The PDF specification lets a /Crypt filter leave a stream unencrypted, and the inspector reads the objects packed in this one. PDFium ignores that filter in an encrypted file, and doesn't decode a stream that lists it before another filter. If the catalogue or a page is packed here, PDFium may show another copy of it or not open the file.",
    ],
    [
      'Packed object may be cut off or damaged: it reaches the last 32 bytes of object stream 3 0, whose encrypted data is cut off or damaged.',
      'warning',
      'Packed object may be cut off or damaged',
      "This object is at the end of what the inspector could read from an object stream whose encrypted or compressed data is cut off or damaged. The data there is the most likely to be wrong, so this object's value may be wrong or shorter than it should be.",
    ],
    [
      'Packed object may be damaged: it is in object stream 3 0, whose encrypted data is cut off or damaged.',
      'warning',
      'Packed object may be damaged',
      "This object is in an object stream whose encrypted or compressed data is cut off or damaged. The damage is usually at the end, after this object. But changed bytes spoil the data around them, and if bytes were added or lost, everything after that point is wrong. Nothing shows where that is, so this object's value may be wrong.",
    ],
    [
      "Encrypted stream padding invalid: the AES ciphertext doesn't end in valid padding, so the data may be cut off or damaged. All the decrypted blocks are kept.",
      'warning',
      'Encrypted stream padding invalid',
      "The stream's encrypted data fills its 16-byte AES blocks, but the last one doesn't end in valid padding. The data may have been cut off at the end of a block, damaged or never encrypted. The inspector keeps all the decrypted blocks, so the end of the stream may be wrong or missing, and a compressed stream may decode only in part. If bytes were added or lost earlier in the data, everything after that point is wrong too, including any objects packed there. PDFium may leave out up to the whole last block.",
    ],
    [
      "Encrypted string data truncated: the AES ciphertext of 1 string in this object isn't a whole number of 16-byte blocks, so its last 3 bytes were left out and not decrypted.",
      'warning',
      'Encrypted string data truncated',
      "The encrypted data of a string in this object doesn't end on a 16-byte AES block, or has nothing after its initialisation vector. The inspector decrypts the whole blocks and leaves out the bytes after them, so a string with no whole block is empty. The evidence gives how many strings this affects.",
    ],
    [
      "Encrypted string padding invalid: the AES ciphertext of 1 string in this object doesn't end in valid padding, so the data may be cut off or damaged. All the decrypted blocks are shown.",
      'warning',
      'Encrypted string padding invalid',
      "The encrypted data of a string in this object fills its 16-byte AES blocks, but the last one doesn't end in valid padding. The data may have been cut off at the end of a block, damaged or never encrypted. The inspector shows all the decrypted blocks, so the end of the string may be wrong or missing. PDFium may show less of it. The evidence gives how many strings this affects.",
    ],
    [
      'Recovered structure: cross-reference information was invalid. Object locations and relationships may be incomplete.',
      'warning',
      'Damaged cross-references recovered',
      'The parser rebuilt the object index. Locations and relationships may be incomplete.',
    ],
    ['Object 4 0 is unavailable: invalid cross-reference offset 0.', 'error', 'Invalid cross-reference target', INVALID_TARGET],
    ['Object 4 0: Cross-reference target has a different object identity.', 'error', 'Invalid cross-reference target', INVALID_TARGET],
    [
      'Dangling or unresolved references not listed: 12. Warnings list the first 1,000 of each object and 10,000 in all.',
      'warning',
      'More unresolved object references',
      'This object has more references without an available target than the warnings list one by one. The evidence gives how many more.',
    ],
    [
      'Dangling or unresolved reference: 9 0 R',
      'warning',
      'Unresolved object reference',
      'A reference has no available target in the inspected object set. Recovery or an earlier parsing failure may also cause this.',
    ],
    [
      "Object 3002 0: PDFium stops reading the page tree at a /Pages node 1,024 levels below the root, so it doesn't load page 1.",
      'warning',
      'Pages PDFium does not load',
      "PDFium reads the page tree in page order and stops when it reaches a /Pages node with /Kids 1,024 levels below the root. It doesn't load the pages from that point on, even ones higher in the tree. The inspector lists every page, but readers built on PDFium may show fewer pages or none. The page preview and page text search use PDFium too.",
    ],
    [
      "Object 1 0: PDFium can't open the file. An /XRefStm stream the inspector couldn't parse gives the catalogue another entry, which PDFium keeps, at offset 556.",
      'warning',
      "PDFium can't use the catalogue it keeps",
      expect.stringContaining('opens the file only when the last trailer names another object that is a dictionary'),
    ],
    [
      "Object 1 0: PDFium can't open the file after it rebuilds the cross-references. That copy isn't a dictionary.",
      'warning',
      'PDFium finds no usable catalogue',
      expect.stringContaining('takes the catalogue from the /Root of the last trailer in the file'),
    ],
    [
      'PDFium rebuild: PDFium may not open the file after it rebuilds the cross-references. The last trailer names object 88 0.',
      'warning',
      'PDFium may find no usable catalogue',
      expect.stringContaining("the inspector can't tell for certain"),
    ],
    [
      'Page tree: /Kids is not an array.',
      'warning',
      'Page tree could not be read',
      'The page list may be incomplete. Inspect the page-tree objects to investigate.',
    ],
    // Parser errors that mention a worker or module keep the class their form gives them.
    [
      'Page tree: Expected modules in /Kids.',
      'warning',
      'Page tree could not be read',
      'The page list may be incomplete. Inspect the page-tree objects to investigate.',
    ],
    [
      'Object 4 0: Cross-reference target has a different object identity in WORKERS.',
      'error',
      'Invalid cross-reference target',
      INVALID_TARGET,
    ],
    ['Object 7 0: Module container is unavailable.', 'warning', 'Object unavailable', UNAVAILABLE],
    // Parser errors that quote a name containing a limit word keep the class their form gives them.
    [
      'Page tree: /Limit is not an array.',
      'warning',
      'Page tree could not be read',
      'The page list may be incomplete. Inspect the page-tree objects to investigate.',
    ],
    ['Object 7 0: Budget container is unavailable.', 'warning', 'Object unavailable', UNAVAILABLE],
    ['Object 7 0 could not be resolved.', 'warning', 'Object unavailable', UNAVAILABLE],
    ['Object 7 0: Compressed object container is unavailable.', 'warning', 'Object unavailable', UNAVAILABLE],
    [
      'Something unexpected',
      'warning',
      'Parser warning',
      'The parser reported a concern. Inspect the evidence before drawing conclusions about the file.',
    ],
  ])('shows %j as %s "%s"', (evidence, severity, title, explanation) => {
    expect(diagnosticIssue(evidence, '3 0')).toEqual({
      evidence,
      explanation,
      id: expect.any(String),
      objectId: '3 0',
      severity,
      title,
    });
  });

  it.each([
    'Missing delimiter after the dictionary.',
    'Object walk exceeded its budget.',
    'The budgeted walk ended early.',
    'A password is optional here.',
    'Page tree walk hit a cycle.',
    'Object 2 0: Page tree: /Kids is not an array.',
    'The parser module failed to load.',
    'Object 5 0: Expected a dictionary after the modules.',
    'Unknown /Workers entry.',
    'PDF parser worker failed',
    'The PDF parser worker failed.',
    'Missing value for key Limit',
    'Object parse warning at offset 203: Missing value for key Budget',
    'Failed to parse object 4 0: Missing value for key UNSUPPORTED',
    'Unexpected keyword: limit',
    'Unknown filter: Limit',
    'Unknown /Limit entry.',
    'Unknown /Budget entry.',
    'Unknown /UnsupportedFeature entry.',
  ])('keeps %j as a parser warning', (evidence) => {
    expect(diagnosticIssue(evidence)).toEqual(expect.objectContaining({ severity: 'warning', title: 'Parser warning' }));
  });

  it('keeps the unlock note informational even when it mentions a limitation', () => {
    expect(diagnosticIssue('Encrypted document unlocked locally. Some filters are unsupported.').severity).toBe('info');
  });

  it('names a recovered structure even when it mentions an unreadable object', () => {
    expect(diagnosticIssue('Recovered structure: Object 3 0 could not be resolved.').title).toBe('Damaged cross-references recovered');
  });

  it('names object streams and a catalogue that recovery read by decrypting them', () => {
    expect(
      diagnosticIssue(
        'Recovered structure: the objects stored in object stream 7 0 obj were read by decrypting it. PDFium rebuilds the cross-references before it decrypts the file, so it does not read them.'
      ).title
    ).toBe('Object streams decrypted during recovery');
    expect(
      diagnosticIssue(
        'Recovered catalogue: The catalogue or its page tree is in an encrypted object stream. The inspector reads 8 0 obj after decrypting the stream. PDFium rebuilds the cross-references before it decrypts the file, so it does not open such a file.'
      ).title
    ).toBe('Catalogue in an encrypted object stream');
  });
});

describe('document issue list', () => {
  it('links a document warning only to a listed object it names', () => {
    const issues = documentIssues(
      documentWith(
        [
          'Object 12 0: Compressed object container is unavailable.',
          'Object 3 1 could not be resolved.',
          'Object 7 12: Cross-reference target has a different object identity.',
          'Object 99 0 is unavailable: invalid cross-reference offset 0.',
          'Object 12 0had no separator.',
          'Page tree: Object 12 0 is not a page.',
          'Recovered structure: Object 12 0 was rebuilt.',
        ],
        { '3 1': [], '7 12': [], '12 0': [] }
      )
    );

    expect(
      issues.map((item) => {
        return [item.evidence, item.objectId];
      })
    ).toEqual([
      ['Object 12 0: Compressed object container is unavailable.', '12 0'],
      ['Object 3 1 could not be resolved.', '3 1'],
      ['Object 7 12: Cross-reference target has a different object identity.', '7 12'],
      ['Object 99 0 is unavailable: invalid cross-reference offset 0.', undefined],
      ['Object 12 0had no separator.', undefined],
      ['Page tree: Object 12 0 is not a page.', undefined],
      ['Recovered structure: Object 12 0 was rebuilt.', undefined],
    ]);
  });

  it('lists document warnings first, then each object warning in object order', () => {
    const issues = documentIssues(
      documentWith(['Recovered structure: cross-reference information was invalid.'], {
        '1 0': ['Dangling or unresolved reference: 9 0 R'],
        '2 0': ['Decoded stream exceeds the 32 MiB inspection limit.', 'Dangling or unresolved reference: 9 0 R'],
      })
    );

    expect(
      issues.map((item) => {
        return [item.objectId, item.severity, item.title];
      })
    ).toEqual([
      [undefined, 'warning', 'Damaged cross-references recovered'],
      ['1 0', 'warning', 'Unresolved object reference'],
      ['2 0', 'limitation', 'Inspection limited'],
      ['2 0', 'warning', 'Unresolved object reference'],
    ]);
  });

  it('keeps parser warnings that mention a worker or module apart from inspection limits', () => {
    const issues = documentIssues(
      documentWith(
        ['Page tree: Expected modules in /Kids.', 'Object 4 0: Cross-reference target has a different object identity in workers.'],
        {
          '4 0': ['Worker dictionary has no /Type.', 'PDF parser worker failed.'],
        }
      )
    );

    expect(
      issues.map((item) => {
        return [item.objectId, item.severity, item.title];
      })
    ).toEqual([
      [undefined, 'warning', 'Page tree could not be read'],
      ['4 0', 'error', 'Invalid cross-reference target'],
      ['4 0', 'warning', 'Parser warning'],
      ['4 0', 'limitation', 'Inspection limited'],
    ]);
  });

  it('lists a repeated warning once per object', () => {
    const evidence = 'Object 1 0: Compressed object container is unavailable.';
    const issues = documentIssues(documentWith([evidence, evidence], { '1 0': [evidence, evidence], '2 0': [evidence] }));

    expect(
      issues.map((item) => {
        return item.objectId;
      })
    ).toEqual(['1 0', '2 0']);
    expect(
      new Set(
        issues.map((item) => {
          return item.id;
        })
      ).size
    ).toBe(2);
  });

  it('keeps an unlinked document warning apart from the same warning on an object', () => {
    const evidence = 'Object 5 0 could not be resolved.';

    expect(
      documentIssues(documentWith([evidence], { '1 0': [evidence] })).map((item) => {
        return item.objectId;
      })
    ).toEqual([undefined, '1 0']);
  });
});

describe('issue summary', () => {
  it('counts each severity in panel order with singular and plural labels', () => {
    expect(issueSummary([issue('info'), issue('limitation'), issue('warning'), issue('error')])).toBe(
      '1 error · 1 warning · 1 inspection limitation · 1 information note'
    );
    expect(
      issueSummary([
        issue('info'),
        issue('info'),
        issue('limitation'),
        issue('limitation'),
        issue('warning'),
        issue('warning'),
        issue('error'),
        issue('error'),
        issue('error'),
      ])
    ).toBe('3 errors · 2 warnings · 2 inspection limitations · 2 information notes');
  });

  it('leaves out severities with no issues', () => {
    expect(issueSummary([issue('limitation'), issue('error')])).toBe('1 error · 1 inspection limitation');
    expect(issueSummary([issue('info')])).toBe('1 information note');
  });
});
