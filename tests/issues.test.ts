import { describe, expect, it } from 'vitest';

import type { IssueSeverity, PdfIssue } from '../src/lib/pdf/issues';
import type { PdfDocumentInfo } from '../src/lib/pdf/types';

// @ts-expect-error local JavaScript fixtures have no declarations
import { classicPdf, minimalPdf } from '../scripts/fixtures/pdf-fixtures.mjs';
import { PdfInspector } from '../src/lib/pdf/inspector';
import { ISSUE_TEXTS, diagnosticIssue, documentIssues, issueGroups, issueSummary, mainIssueText, sharedCause } from '../src/lib/pdf/issues';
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
        title: 'Damaged index rebuilt',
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
        title: "Refers to an object the inspector can't read",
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
      expect.objectContaining({ objectId: '1 0', severity: 'warning', title: "Refers to more objects the inspector can't read" })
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
  // The last item is the full account, for the kinds that have one.
  it.each<[string, IssueSeverity, string, unknown?]>([
    [
      'Encrypted document unlocked locally. Properties and decoded streams are decrypted; source, raw streams, and file offsets refer to the original encrypted bytes.',
      'info',
      'Document unlocked locally',
    ],
    ['Decoded inspection does not support /DCTDecode. Raw stream bytes remain available.', 'limitation', 'Inspection limited'],
    ['The encryption information is invalid or unsupported. Try an unencrypted copy.', 'limitation', 'Inspection limited'],
    ['Decoded stream exceeds the 32 MiB inspection limit.', 'limitation', 'Inspection limited'],
    [
      'Encrypted document: a password is required for structure inspection. Original file bytes remain available.',
      'limitation',
      'Inspection limited',
    ],
    ['PDF parser worker failed.', 'limitation', 'Inspection limited'],
    ['PDF operation exceeded 15 seconds. Original bytes are still available; try a smaller file.', 'limitation', 'Inspection limited'],
    // No message of the viewer's own uses this form, but parser and engine errors reach the list unchanged.
    ['Password required.', 'limitation', 'Inspection limited'],
    // The viewer's and the parser's own limit messages, which may quote a name after their fixed wording.
    ['Decoded inspection does not support /Limit. Raw stream bytes remain available.', 'limitation', 'Inspection limited'],
    ['Object 9 0: Unsupported inspection stream filter: /LZWDecode', 'limitation', 'Inspection limited'],
    ['Object 9 0: Decoded stream exceeds the 32 MiB inspection limit', 'limitation', 'Inspection limited'],
    ['Object 9 0: Document reached the 128 MiB total decoded-data limit', 'limitation', 'Inspection limited'],
    [omittedWarning(1, 'this object'), 'limitation', 'Inspection limited'],
    [omittedWarning(11, 'this object'), 'limitation', 'Inspection limited'],
    [
      'Properties are too large to transfer from the parser. This passes an inspection limit; Source still shows the object.',
      'limitation',
      'Inspection limited',
    ],
    [
      'Encryption settings: the newest trailer has no /Encrypt, so the inspector uses the one from the cross-reference section at offset 900. It decrypts the whole file with that one, so anything that an update saved unencrypted may be unreadable.',
      'warning',
      'Newest part leaves out encryption settings',
      expect.stringMatching(/^An update should repeat \/Encrypt/),
    ],
    ['Encryption error: Unsupported security handler: Limit', 'limitation', 'Inspection limited'],
    ['Encryption error: Unsupported encryption version: 7', 'limitation', 'Inspection limited'],
    [
      "Encrypted stream data truncated: the AES ciphertext isn't a whole number of 16-byte blocks, so its last 3 bytes were left out and not decrypted. The decrypted stream is empty.",
      'warning',
      'Encrypted data may be cut off',
      "The stream's encrypted data doesn't end on a 16-byte AES block, or has nothing after its initialisation vector. The inspector decrypts the whole blocks and leaves out the bytes after them. If the whole blocks end in valid padding, those bytes are usually extra data, such as an end-of-line that /Length counts. If not, the stream was probably cut off, so its end is missing, and a compressed stream decodes only as far as its data goes. A stream that was never encrypted gives the same warning. The evidence says which applies.",
    ],
    [
      "The stream's Flate data ends before its end marker, so it was probably cut off and some of its decoded data may be missing.",
      'warning',
      'Data cut off or damaged',
    ],
    [
      "PDFium can't read this object stream because of its /Crypt filter, so it reads none of the objects packed in it and may use other copies of them.",
      'warning',
      "Chrome can't read this block of objects",
      "The PDF specification lets a /Crypt filter leave a stream unencrypted, and the inspector reads the objects packed in this one. PDFium ignores that filter in an encrypted file, and doesn't decode a stream that lists it before another filter. If the catalogue or a page is packed here, PDFium may show another copy of it or not open the file.",
    ],
    [
      'Packed object may be cut off or damaged: it reaches the last 32 bytes of object stream 3 0, whose encrypted data is cut off or damaged.',
      'warning',
      'Object from the end of a damaged block',
      "This object is at the end of what the inspector could read from an object stream whose encrypted or compressed data is cut off or damaged. The data there is the most likely to be wrong, so this object's value may be wrong or shorter than it should be.",
    ],
    [
      'Packed object may be damaged: it is in object stream 3 0, whose encrypted data is cut off or damaged.',
      'warning',
      'Object from a damaged block',
      "This object is in an object stream whose encrypted or compressed data is cut off or damaged. The damage is usually at the end, after this object. But changed bytes spoil the data around them, and if bytes were added or lost, everything after that point is wrong. Nothing shows where that is, so this object's value may be wrong.",
    ],
    [
      "Encrypted stream padding invalid: the AES ciphertext doesn't end in valid padding, so the data may be cut off or damaged. All the decrypted blocks are kept.",
      'warning',
      'Encrypted data may be damaged',
      "The stream's encrypted data fills its 16-byte AES blocks, but the last one doesn't end in valid padding. The data may have been cut off at the end of a block, damaged or never encrypted. The inspector keeps all the decrypted blocks, so the end of the stream may be wrong or missing, and a compressed stream may decode only in part. If bytes were added or lost earlier in the data, everything after that point is wrong too, including any objects packed there. PDFium may leave out up to the whole last block.",
    ],
    [
      "Encrypted string data truncated: the AES ciphertext of 1 string in this object isn't a whole number of 16-byte blocks, so its last 3 bytes were left out and not decrypted.",
      'warning',
      'Encrypted text may be cut off',
      "The encrypted data of a string in this object doesn't end on a 16-byte AES block, or has nothing after its initialisation vector. The inspector decrypts the whole blocks and leaves out the bytes after them, so a string with no whole block is empty. The evidence gives how many strings this affects.",
    ],
    [
      "Encrypted string padding invalid: the AES ciphertext of 1 string in this object doesn't end in valid padding, so the data may be cut off or damaged. All the decrypted blocks are shown.",
      'warning',
      'Encrypted text may be damaged',
      "The encrypted data of a string in this object fills its 16-byte AES blocks, but the last one doesn't end in valid padding. The data may have been cut off at the end of a block, damaged or never encrypted. The inspector shows all the decrypted blocks, so the end of the string may be wrong or missing. PDFium may show less of it. The evidence gives how many strings this affects.",
    ],
    [
      'Recovered structure: cross-reference information was invalid. Object locations and relationships may be incomplete.',
      'warning',
      'Damaged index rebuilt',
    ],
    ['Object 4 0 is unavailable: invalid cross-reference offset 0.', 'error', "Index entry doesn't match the file"],
    ['Object 4 0: Cross-reference target has a different object identity.', 'error', "Index entry doesn't match the file"],
    [
      'Dangling or unresolved references not listed: 12. Warnings list the first 1,000 of each object and 10,000 in all.',
      'warning',
      "Refers to more objects the inspector can't read",
    ],
    ['Dangling or unresolved reference: 9 0 R', 'warning', "Refers to an object the inspector can't read"],
    [
      "Object 3002 0: PDFium stops reading the page tree at a /Pages node 1,024 levels below the root, so it doesn't load page 1.",
      'warning',
      'Page list too deep for Chrome',
      "PDFium reads the page tree in page order and stops when it reaches a /Pages node with /Kids 1,024 levels below the root. It doesn't load the pages from that point on, even ones higher in the tree. The inspector lists every page, but readers built on PDFium may show fewer pages or none. The page preview and page text search use PDFium too.",
    ],
    [
      "Object 1 0: PDFium can't open the file. An /XRefStm stream the inspector couldn't parse gives the catalogue another entry, which PDFium keeps, at offset 556.",
      'warning',
      'Chrome reads an unusable copy of the main record',
      expect.stringContaining('opens the file only when the last trailer names another object that is a dictionary'),
    ],
    [
      "Object 1 0: PDFium can't open the file after it rebuilds the cross-references. That copy isn't a dictionary.",
      'warning',
      'Chrome finds no usable main record',
      expect.stringContaining('takes the catalogue from the /Root of the last trailer in the file'),
    ],
    [
      'PDFium rebuild: PDFium may not open the file after it rebuilds the cross-references. The last trailer names object 88 0.',
      'warning',
      'Chrome may find no usable main record',
      expect.stringContaining("the inspector can't tell for certain"),
    ],
    ['Page tree: /Kids is not an array.', 'warning', 'Page list could not be read'],
    // Parser errors that mention a worker or module keep the class their form gives them.
    ['Page tree: Expected modules in /Kids.', 'warning', 'Page list could not be read'],
    ['Object 4 0: Cross-reference target has a different object identity in WORKERS.', 'error', "Index entry doesn't match the file"],
    ['Object 7 0: Module container is unavailable.', 'warning', 'Object could not be read'],
    // Parser errors that quote a name containing a limit word keep the class their form gives them.
    ['Page tree: /Limit is not an array.', 'warning', 'Page list could not be read'],
    ['Object 7 0: Budget container is unavailable.', 'warning', 'Object could not be read'],
    ['Object 7 0 could not be resolved.', 'warning', 'Object could not be read'],
    ['Object 7 0: Compressed object container is unavailable.', 'warning', 'Object could not be read'],
    ['Something unexpected', 'warning', 'Something unexpected in the file'],
  ])('shows %j as %s "%s"', (evidence, severity, title, explanation) => {
    const { effect, technicalName, ...issue } = diagnosticIssue(evidence, '3 0');

    expect(issue).toEqual({
      evidence,
      explanation,
      id: expect.any(String),
      objectId: '3 0',
      pdfium: expect.any(Boolean),
      severity,
      summary: expect.any(String),
      title,
    });
    expect([undefined, 'visible', 'readers']).toContain(effect);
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
    expect(diagnosticIssue(evidence)).toEqual(expect.objectContaining({ severity: 'warning', title: 'Something unexpected in the file' }));
  });

  it('keeps the unlock note informational even when it mentions a limitation', () => {
    expect(diagnosticIssue('Encrypted document unlocked locally. Some filters are unsupported.').severity).toBe('info');
  });

  it('names a recovered structure even when it mentions an unreadable object', () => {
    expect(diagnosticIssue('Recovered structure: Object 3 0 could not be resolved.').title).toBe('Damaged index rebuilt');
  });

  it('names object streams and a catalogue that recovery read by decrypting them', () => {
    expect(
      diagnosticIssue(
        'Recovered structure: the objects stored in object stream 7 0 obj were read by decrypting it. PDFium rebuilds the cross-references before it decrypts the file, so it does not read them.'
      ).title
    ).toBe('Some objects found by decrypting');
    expect(
      diagnosticIssue(
        'Recovered catalogue: The catalogue or its page tree is in an encrypted object stream. The inspector reads 8 0 obj after decrypting the stream. PDFium rebuilds the cross-references before it decrypts the file, so it does not open such a file.'
      ).title
    ).toBe('Main record or page list found by decrypting');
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
      [undefined, 'warning', 'Damaged index rebuilt'],
      ['1 0', 'warning', "Refers to an object the inspector can't read"],
      ['2 0', 'limitation', 'Inspection limited'],
      ['2 0', 'warning', "Refers to an object the inspector can't read"],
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
      [undefined, 'warning', 'Page list could not be read'],
      ['4 0', 'error', "Index entry doesn't match the file"],
      ['4 0', 'warning', 'Something unexpected in the file'],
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

  it('separates thousands with a comma', () => {
    expect(
      issueSummary(
        Array.from({ length: 5000 }, () => {
          return issue('warning');
        })
      )
    ).toBe('5,000 warnings');
  });

  it('leaves out severities with no issues', () => {
    expect(issueSummary([issue('limitation'), issue('error')])).toBe('1 error · 1 inspection limitation');
    expect(issueSummary([issue('info')])).toBe('1 information note');
  });
});

describe('issueGroups', () => {
  const OTHER_IDENTITY = 'Cross-reference target has a different object identity';
  const MISSING_VALUE = 'Missing value for key Limit';
  const CUT_STRING = 'Encrypted string data truncated: 1 string';
  const CUT_OFF = 'File end unclear: no %%EOF follows object 7 0, which starts at offset 1200.';
  const outline = (issues: PdfIssue[]) => {
    return issueGroups(issues).map(({ issues: [first, ...others] }) => {
      return [first.title, 1 + others.length];
    });
  };

  it('puts issues that read the same in one group, with the most severe first', () => {
    const issues = [diagnosticIssue(OTHER_IDENTITY, '3 0'), diagnosticIssue(CUT_OFF), diagnosticIssue(OTHER_IDENTITY, '5 0')];
    const groups = issueGroups(issues);

    expect(
      groups.map((group) => {
        return group.issues;
      })
    ).toEqual([[issues[1]], [issues[0], issues[2]]]);
    expect(
      new Set(
        groups.map(({ id }) => {
          return id;
        })
      ).size
    ).toBe(2);
  });

  it('keeps issues apart when their opening points to a message that differs', () => {
    const issues = [
      diagnosticIssue(CUT_STRING, '3 0'),
      diagnosticIssue('Encrypted string data truncated: 2 strings', '4 0'),
      diagnosticIssue(CUT_STRING, '5 0'),
    ];

    expect(
      issueGroups(issues).map((group) => {
        return group.issues;
      })
    ).toEqual([[issues[0], issues[2]], [issues[1]]]);
  });

  it('keeps issues apart when their opening points to an offset that differs', () => {
    const issues = [1200, 3400].map((offset) => {
      const issue = diagnosticIssue(OTHER_IDENTITY, '3 0');

      return {
        ...issue,
        evidence: `${OTHER_IDENTITY} at offset ${offset}`,
        summary: `${issue.summary} Go to the offset below to read that copy.`,
      };
    });

    expect(issueGroups(issues)).toHaveLength(2);
  });

  it('gives issues that point to long evidence a row each', () => {
    const issues = ['3 0', '4 0'].map((objectId) => {
      return { ...diagnosticIssue(CUT_STRING, objectId), evidence: 'x'.repeat(1001) };
    });

    expect(issueGroups(issues)).toHaveLength(2);
  });

  it('starts with the issue that can explain the others, then goes by severity', () => {
    const info = diagnosticIssue('Encrypted document unlocked locally');
    const error = { ...diagnosticIssue(MISSING_VALUE), severity: 'error', title: 'An error' } as PdfIssue;

    expect(outline([info, diagnosticIssue(MISSING_VALUE), error, diagnosticIssue(CUT_OFF)])).toEqual([
      ['This file may be incomplete', 1],
      ['An error', 1],
      ['Something unexpected in the file', 1],
      ['Document unlocked locally', 1],
    ]);
  });
});

describe('objects that could not be read', () => {
  const lostObjects = async () => {
    const objects = [
      [1, '<< /Type /Catalog /Pages 2 0 R /A [5 0 R 9 0 R] >>'],
      [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 /A 5 0 R >>'],
      [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents [5 0 R 6 0 R] >>'],
      [5, '<< /A 1 >>'],
      [6, '<< /A 2 >>'],
    ];
    const { bytes, offsets, ranges } = classicPdf(objects);

    for (const id of [5, 6]) {
      bytes.fill(0x20, ranges.get(id).start, ranges.get(id).end);
    }

    return { issues: documentIssues(await new PdfInspector().open(bytes)), offsets };
  };

  it('share one row, with one entry and the offset from the index for each', async () => {
    const { issues, offsets } = await lostObjects();
    const rows = issueGroups(issues).filter(({ issues: [{ title }] }) => {
      return title === 'Object could not be read';
    });

    expect(rows).toHaveLength(1);
    expect(
      rows[0].issues.map(({ evidence, objectId, place }) => {
        return [evidence, objectId, place];
      })
    ).toEqual(
      [5, 6].map((id) => {
        return [
          `Failed to parse object ${id} 0: Expected integer object number\nObject ${id} 0 could not be resolved.`,
          undefined,
          { id: `${id} 0`, offset: offsets.get(id) },
        ];
      })
    );
    expect(mainIssueText(issues)).toBe("2 objects couldn't be read, so pages, text or images may be missing.");
  });

  it('count once each on Overview, with those whose offset is outside the file', () => {
    const warnings = [
      'Failed to parse object 4 0: Expected integer object number',
      'Object 4 0 could not be resolved.',
      'Object 5 0 is unavailable: invalid cross-reference offset 9999.',
      'Object 6 0 is unavailable: invalid cross-reference offset 9999.',
    ];

    expect(mainIssueText(documentIssues({ objects: [], warnings } as unknown as PdfDocumentInfo))).toBe(
      "3 objects couldn't be read, so pages, text or images may be missing."
    );
  });

  it('give no offset for an issue about the copy Chrome reads', () => {
    const evidence = 'Object 1 0: PDFium reads an object for this number, the last copy, at offset 223, and the inspector has none.';
    const document = { objects: [], unreadOffsets: new Map([['1 0', 15]]), warnings: [evidence] } as unknown as PdfDocumentInfo;

    expect(documentIssues(document)[0].place).toBeUndefined();
  });

  it('are named as the cause when three references or more lead to one', async () => {
    const { issues, offsets } = await lostObjects();

    expect(sharedCause(issues)).toEqual({ count: 3, id: '5 0', place: { id: '5 0', offset: offsets.get(5) } });
    expect(
      sharedCause(
        issues.filter(({ objectId }) => {
          return objectId !== '1 0';
        })
      )
    ).toBeUndefined();
  });

  it('are not named as the cause when their numbers are too large to tell apart', () => {
    const issues = ['18446744073243310896', '18446744073243310784', '18446744073243311008'].map((id) => {
      return diagnosticIssue(`Dangling or unresolved reference: ${Number(id)} 0 R`, '3 0');
    });

    expect(issues[0].evidence).toBe('Dangling or unresolved reference: 18446744073243310000 0 R');
    expect(sharedCause(issues)).toBeUndefined();
  });

  it('count with those whose index entry leads to another object', () => {
    const elsewhere = [7, 8, 8].map((id) => {
      return diagnosticIssue(
        "Cross-reference target has a different object identity: the entry leads to object 9 0, so PDFium can't load this one from it.",
        `${id} 0`
      );
    });

    expect(mainIssueText([...elsewhere, diagnosticIssue('Object 5 0 could not be resolved.')])).toBe(
      "3 objects couldn't be read, so pages, text or images may be missing."
    );
  });

  it('keep a limit of the inspector apart from damage', () => {
    const reason = 'Failed to parse object 5 0: Encrypted objects that share an offset pass the inspection limit of 8 MiB in all.';
    const document = { objects: [], warnings: [reason, 'Object 5 0 could not be resolved.'] } as unknown as PdfDocumentInfo;

    expect(
      documentIssues(document).map(({ evidence, severity }) => {
        return [evidence, severity];
      })
    ).toEqual([[`${reason}\nObject 5 0 could not be resolved.`, 'limitation']]);
  });
});

describe('mainIssueText', () => {
  const PARSER_WARNING = diagnosticIssue('Missing value for key Limit', '3 0');
  const REFERENCE = diagnosticIssue('Dangling or unresolved reference: 9 0 R', '3 0');

  it.each<[string, PdfIssue[], string | undefined]>([
    ['nothing without issues', [], undefined],
    ['nothing for notes', [diagnosticIssue('Encrypted document unlocked locally')], undefined],
    [
      'the issue that may affect what you see before one that may not',
      [PARSER_WARNING, REFERENCE],
      "An object refers to another one that the inspector can't find or read, so some content may be missing.",
    ],
    [
      'an error before a warning',
      [REFERENCE, diagnosticIssue('Object 1 0 is unavailable: invalid cross-reference offset 99.')],
      "The file's index gives the wrong place for an object, so the inspector can't read it.",
    ],
    [
      'that it can’t tell when nothing more is known',
      [PARSER_WARNING],
      "The inspector found something it didn't expect in the file, and can't tell whether it changes what you see.",
    ],
    [
      'the title of the issue that can explain the others',
      [diagnosticIssue('Object 5 0 could not be resolved.'), diagnosticIssue('File end unclear: no %%EOF follows object 7 0.')],
      'This file may be incomplete.',
    ],
  ])('gives %s', (_, issues, text) => {
    expect(mainIssueText(issues)).toBe(text);
  });

  it.each(
    ISSUE_TEXTS.flatMap(({ summary, variants = [] }) => {
      return [
        summary,
        ...variants.map((variant) => {
          return variant.summary;
        }),
      ];
    })
  )('is one sentence that makes sense away from its row: %s', (summary) => {
    const text = mainIssueText([{ ...PARSER_WARNING, summary, title: '' }]);

    expect(text).toMatch(/^[A-Z$][^.]+\.$/);
    expect(text).not.toMatch(/\b(?:this|these|the) (?:blocks?|entry|issues?|lists?|messages?|objects?|ones?|rows?)\b(?! itself)/i);
    expect(text).not.toMatch(/\b(?:above|below|listed one by one|more (?:blocks|objects|streams))\b/i);
  });
});
