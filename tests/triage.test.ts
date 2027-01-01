import { describe, expect, it } from 'vitest';

import type { PdfActionReport } from '../src/lib/pdf/document-actions';
import type { PdfDocumentInfo, PdfObjectRecord } from '../src/lib/pdf/types';

// @ts-expect-error Node ESM fixture generators have no declaration file.
import { actionsPdf } from '../scripts/fixtures/action-fixtures.mjs';
// @ts-expect-error Node ESM fixture generators have no declaration file.
import { openingActionPdf } from '../scripts/fixtures/example-fixtures.mjs';
// @ts-expect-error Node ESM fixture generators have no declaration file.
import { classicPdf, compressedPdf, embeddedFilesPdf, encryptedPdf, resourcesPdf } from '../scripts/fixtures/pdf-fixtures.mjs';
import { documentActions } from '../src/lib/pdf/document-actions';
import { attachmentScan } from '../src/lib/pdf/downloads';
import { PdfInspector } from '../src/lib/pdf/inspector';
import { resourceCatalog } from '../src/lib/pdf/resource-catalog';
import { trailingData } from '../src/lib/pdf/trailing-data';
import { MAX_TRIAGE_IDS, triageSummary } from '../src/lib/pdf/triage';

const ascii = (text: string) => {
  return new TextEncoder().encode(text);
};

const concat = (...parts: Uint8Array[]) => {
  const result = new Uint8Array(
    parts.reduce((total, part) => {
      return total + part.length;
    }, 0)
  );
  let offset = 0;

  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }

  return result;
};

const summarise = (document: PdfDocumentInfo, actions?: PdfActionReport, gaps?: string[], truncated?: boolean) => {
  const objects = new Map(
    document.objects.map((object) => {
      return [object.id, object];
    })
  );
  const scan = attachmentScan(objects);

  return triageSummary({
    actions: actions ?? (document.locked ? { actions: [], bookmarks: [], notes: [], total: 0 } : documentActions(document, objects)),
    attachments: resourceCatalog(objects, scan.downloads).filter(({ kind }) => {
      return kind === 'Attachment';
    }).length,
    attachmentsPartial: (gaps ?? scan.gaps).length > 0 || (truncated ?? scan.truncated),
    // Without a signature in the file, nothing is read from its bytes. signatures.test.ts covers the files that have one.
    bytes: new Uint8Array(),
    document,
    objects,
  });
};

const open = (bytes: Uint8Array) => {
  return new PdfInspector().open(bytes, 'triage.pdf');
};

const rowsOf = async (bytes: Uint8Array) => {
  return summarise(await open(bytes));
};

const byKey = (rows: ReturnType<typeof triageSummary>) => {
  return Object.fromEntries(
    rows.map((row) => {
      return [row.key, row];
    })
  );
};

const counts = (rows: ReturnType<typeof triageSummary>) => {
  return Object.fromEntries(
    rows.map((row) => {
      return [row.key, row.count];
    })
  );
};

const minimums = (rows: ReturnType<typeof triageSummary>) => {
  return rows
    .filter((row) => {
      return row.minimum;
    })
    .map((row) => {
      return row.key;
    });
};

const minimal = (catalog: string, more: [number, string][] = []) => {
  return classicPdf([
    [1, `<< /Type /Catalog /Pages 2 0 R ${catalog} >>`],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>'],
    ...more,
  ]).bytes as Uint8Array;
};

describe('trailingData', () => {
  it('finds the last %%EOF and the bytes after it that are not whitespace', () => {
    const bytes = ascii('%PDF-1.7\n%%EOF\nmore\n%%EOF\r\n\x00 \t\x0cPK\x03\x04');

    expect(trailingData(bytes)).toEqual({ eof: 20, range: { end: bytes.length, start: 31 } });
  });

  it('reports no trailing range when only whitespace follows the marker', () => {
    expect(trailingData(ascii('%PDF-1.7\n%%EOF\r\n \t\x00\x0c'))).toEqual({ eof: 9 });
    expect(trailingData(ascii('%PDF-1.7\n%%EOF'))).toEqual({ eof: 9 });
  });

  it('reports a file without a marker, including a cut-off one', () => {
    expect(trailingData(ascii('%PDF-1.7\n%%EO'))).toEqual({});
    expect(trailingData(ascii('%%EOF')).eof).toBe(0);
    expect(trailingData(new Uint8Array())).toEqual({});
  });

  it('starts the range at the first byte that is not PDF whitespace', () => {
    // A byte that isn't whitespace in PDF, such as a non-breaking space or a vertical tab, counts as data.
    expect(trailingData(concat(ascii('%%EOF\n'), new Uint8Array([0xa0])))).toEqual({ eof: 0, range: { end: 7, start: 6 } });
    expect(trailingData(ascii('%%EOF\x0b'))).toEqual({ eof: 0, range: { end: 6, start: 5 } });
  });
});

describe('triageSummary', () => {
  it('counts actions by type and trigger, chained ones included, and links each non-zero count to Actions', async () => {
    // The fixture's unresolvable annotation makes the walk a partial read, so each action count is a minimum.
    const rows = await rowsOf(actionsPdf().bytes);

    expect(counts(rows)).toEqual({
      additional: 4,
      'after-eof': 0,
      approval: 0,
      attachments: 0,
      'form-data': 2,
      launch: 1,
      'object-streams': 0,
      opening: 2,
      'other-files': 0,
      scripts: 4,
      'web-links': 1,
      xfa: 0,
    });
    expect(
      rows.map((row) => {
        return [row.key, row.target?.type, row.minimum];
      })
    ).toEqual([
      ['approval', undefined, undefined],
      ['opening', 'actions', true],
      ['additional', 'actions', true],
      ['scripts', 'actions', true],
      ['launch', 'actions', true],
      ['form-data', 'actions', true],
      ['web-links', 'actions', true],
      ['other-files', undefined, true],
      ['attachments', undefined, undefined],
      ['xfa', undefined, undefined],
      ['object-streams', undefined, undefined],
      ['after-eof', undefined, undefined],
    ]);
  });

  it('labels each row with the keys it counts', async () => {
    const rows = await rowsOf(minimal(''));

    expect(
      rows.map((row) => {
        return [row.label, row.detail];
      })
    ).toEqual([
      ['Signatures', 'Signed form fields. Empty ones aren’t counted'],
      ['Start when the document opens', '/OpenAction and document-level scripts'],
      ['Additional actions', '/AA entries'],
      ['Scripts', '/JavaScript actions and other /JS scripts'],
      ['Launch actions', '/Launch'],
      ['Form data actions', '/SubmitForm and /ImportData'],
      ['Web links', '/URI actions'],
      ['Links to other files', '/GoToR and /GoToE'],
      ['Attachments', 'Objects with files in /EF, and other /EmbeddedFile streams'],
      ['XFA form', '/AcroForm /XFA'],
      ['Object streams', '/Type /ObjStm'],
      ['Data after the end', 'Bytes past the last %%EOF, after whitespace'],
    ]);
  });

  it('counts a go-to /OpenAction as an opening action, and leaves a destination array out', async () => {
    const action = byKey(await rowsOf(openingActionPdf().bytes));
    const destination = byKey(await rowsOf(minimal('/OpenAction [3 0 R /Fit]')));

    expect(action.opening.count).toBe(1);
    expect(destination.opening.count).toBe(0);
    expect(destination.opening.target).toBeUndefined();
  });

  it('counts every action the Actions panel marks as running a script', async () => {
    const rows = byKey(
      await rowsOf(
        minimal(
          '/Names << /JavaScript << /Names [(no-type) << /JS (a;) >>] >> >> /OpenAction << /S /Rendition /JS (b;) /Next << /S /JavaScript /JS (c;) >> >>'
        )
      )
    );

    expect(rows.scripts).toMatchObject({ count: 3, target: { type: 'actions' } });
  });

  it('counts remote and embedded go-to actions, and an /AA entry the walk could not read', async () => {
    const rows = byKey(
      await rowsOf(
        minimal('/OpenAction << /S /GoToR /F (other.pdf) /D [0 /Fit] /Next << /S /GoToE /T << /R /C /N (a.pdf) >> >> >> /AA 9 0 R', [
          [9, '(not a dictionary)'],
        ])
      )
    );

    expect(rows['other-files'].count).toBe(2);
    expect(rows.opening.count).toBe(1);
    expect(rows.additional.count).toBe(1);
  });

  it('shows action counts as minimums only when the action list was partly read', async () => {
    const document = await open(minimal('/OpenAction << /S /JavaScript /JS (app.alert(1);) >>'));
    const objects = new Map(
      document.objects.map((object) => {
        return [object.id, object];
      })
    );
    const report = documentActions(document, objects);

    expect(report.partial).toBeUndefined();
    expect(byKey(summarise(document, report)).scripts).toMatchObject({ count: 1, target: { type: 'actions' } });
    expect(minimums(summarise(document, report))).toEqual([]);
    expect(minimums(summarise(document, { ...report, partial: true }))).toEqual([
      'opening',
      'additional',
      'scripts',
      'launch',
      'form-data',
      'web-links',
      'other-files',
    ]);
  });

  it('counts the attachment cards in Resources and links to them', async () => {
    const rows = byKey(await rowsOf(resourcesPdf().bytes));

    expect(rows.attachments).toMatchObject({ count: 1, target: { type: 'attachments' } });
    expect(rows.attachments.minimum).toBeUndefined();
  });

  it('shows the embedded file count as a minimum when the download list was cut', async () => {
    const document = await open(resourcesPdf().bytes);

    expect(byKey(summarise(document, undefined, [], true)).attachments).toMatchObject({ count: 1, minimum: true });
  });

  it('counts embedded files but not embedded fonts', async () => {
    const rows = byKey(await rowsOf(embeddedFilesPdf().bytes));

    expect(rows.attachments).toMatchObject({ count: 1, target: { type: 'attachments' } });
  });

  it('counts a stream named by two file specifications twice, as Resources has a card for each', async () => {
    const rows = byKey(
      await rowsOf(
        minimal('/Names << /EmbeddedFiles << /Names [(a.txt) 5 0 R (b.txt) 6 0 R] >> >>', [
          [4, '<< /Type /EmbeddedFile /Length 1 >>\nstream\nx\nendstream'],
          [5, '<< /Type /Filespec /F (a.txt) /EF << /F 4 0 R >> >>'],
          [6, '<< /Type /Filespec /F (b.txt) /EF << /F 4 0 R >> >>'],
        ])
      )
    );

    expect(rows.attachments.count).toBe(2);
  });

  it('shows the embedded-file count as a minimum when the scan left objects out', async () => {
    const document = await open(resourcesPdf().bytes);

    expect(byKey(summarise(document, undefined, ['1 0'])).attachments).toMatchObject({ count: 1, minimum: true });
  });

  it('links an XFA form to its indirect /AcroForm, or to the catalogue that holds it inline', async () => {
    const indirect = byKey(await rowsOf(minimal('/AcroForm 4 0 R', [[4, '<< /Fields [] /XFA 5 0 R >>']])));
    const inline = byKey(await rowsOf(minimal('/AcroForm << /Fields [] /XFA [(template) 5 0 R] >>')));
    const none = byKey(await rowsOf(minimal('/AcroForm << /Fields [] >>')));

    expect(indirect.xfa).toMatchObject({ count: 1, target: { ids: ['4 0'], type: 'objects' } });
    expect(inline.xfa).toMatchObject({ count: 1, target: { ids: ['1 0'], type: 'objects' } });
    expect(none.xfa.count).toBe(0);
    expect(none.xfa.target).toBeUndefined();
  });

  it('shows the XFA count as a minimum when the /AcroForm or the catalogue cannot be read', async () => {
    const looping = byKey(
      await rowsOf(
        minimal('/AcroForm 4 0 R', [
          [4, '5 0 R'],
          [5, '4 0 R'],
        ])
      )
    );
    const missing = byKey(await rowsOf(minimal('/AcroForm 9 0 R')));
    const document = await open(minimal('/AcroForm << /XFA 5 0 R >>'));

    expect(looping.xfa).toMatchObject({ count: 0, minimum: true });
    expect(missing.xfa).toMatchObject({ count: 0, minimum: true });
    expect(byKey(summarise({ ...document, catalogId: undefined })).xfa).toMatchObject({ count: 0, minimum: true });
    expect(byKey(summarise({ ...document, catalogId: '9 0' })).xfa).toMatchObject({ count: 0, minimum: true });
  });

  it('reads /XFA only from the interactive form, not from the catalogue itself', async () => {
    const rows = byKey(await rowsOf(minimal('/XFA 5 0 R')));

    expect(rows.xfa).toEqual({ count: 0, detail: '/AcroForm /XFA', key: 'xfa', label: 'XFA form' });
  });

  it('lists object streams and links the first few', async () => {
    const rows = byKey(await rowsOf(compressedPdf().bytes));

    expect(rows['object-streams']).toMatchObject({ count: 1, target: { ids: ['6 0'], type: 'objects' } });
  });

  it(`links at most ${MAX_TRIAGE_IDS} object streams and still counts them all`, async () => {
    const document = await open(minimal(''));
    const streams = Array.from({ length: MAX_TRIAGE_IDS + 2 }, (_, index): PdfObjectRecord => {
      return { ...document.objects[0], id: `${10 + index} 0`, kind: 'ObjStm' };
    });
    const rows = byKey(summarise({ ...document, objects: [...document.objects, ...streams] }));

    expect(rows['object-streams'].count).toBe(MAX_TRIAGE_IDS + 2);
    expect(rows['object-streams'].target).toEqual({
      ids: streams.slice(0, MAX_TRIAGE_IDS).map((object) => {
        return object.id;
      }),
      type: 'objects',
    });
  });

  it('counts the bytes after the last %%EOF and links their range', async () => {
    const original = minimal('');
    const bytes = concat(original, ascii('\nPK\x03\x04 appended'));
    const rows = byKey(await rowsOf(bytes));

    expect(rows['after-eof']).toEqual({
      bytes: true,
      count: 13,
      detail: 'Bytes past the last %%EOF, after whitespace',
      key: 'after-eof',
      label: 'Data after the end',
      target: { range: { end: bytes.length, start: original.length + 1 }, type: 'range' },
    });
  });

  it('shows no trailing data as zero bytes, with nothing to link', async () => {
    expect(byKey(await rowsOf(minimal('')))['after-eof']).toEqual({
      bytes: true,
      count: 0,
      detail: 'Bytes past the last %%EOF, after whitespace',
      key: 'after-eof',
      label: 'Data after the end',
    });
  });

  it('says when the file has no %%EOF marker, and shows nothing for a summary without trailing data', async () => {
    const document = await open(minimal(''));

    expect(byKey(summarise({ ...document, trailingData: {} }))['after-eof'].value).toBe('No %%EOF marker');
    expect(byKey(summarise({ ...document, trailingData: undefined }))['after-eof']).toEqual({
      detail: 'Bytes past the last %%EOF, after whitespace',
      key: 'after-eof',
      label: 'Data after the end',
    });
  });

  it('shows the structure counts as locked for a locked document, and still counts the trailing bytes', async () => {
    const rows = await rowsOf(concat(encryptedPdf().bytes, ascii('tail')));

    expect(rows).toEqual([
      { detail: 'Actions, embedded files, signatures, XFA and object streams', key: 'locked', label: 'Structure counts', value: 'Locked' },
      expect.objectContaining({ bytes: true, count: 4, key: 'after-eof' }),
    ]);
  });
});
