import { describe, expect, it } from 'vitest';

// @ts-expect-error Node ESM fixture generators have no declaration file.
import { minimalPdf, signatureFormPdf, signatureObject, signedOncePdf, signedPdf, updatedPdf } from '../scripts/fixtures/pdf-fixtures.mjs';
import { PdfInspector } from '../src/lib/pdf/inspector';
import { MAX_SIGNATURE_IDS, triageSummary } from '../src/lib/pdf/triage';
import { asMinimums, countText, mayMissObjects } from '../src/lib/triage-view';

const NO_FIT = '10 0 obj doesn’t say which part of the file it covers, or what it says doesn’t fit the file';
const NOT_ITSELF = '10 0 obj leaves out something other than the signature itself, or the signature is empty';
const NO_VERSION = 'The part 10 0 obj covers doesn’t end where a version of the file ends';
const COVERED = 'The last signature covers the whole file, except the signature itself';
const AFTER = 'At the end of the file, outside the part that signature covers';
const NOT_IN_USE = 'The app found no field in the form that leads to them';
const TIMESTAMP = '/Type /DocTimeStamp /Filter /Adobe.PPKLite /SubFilter /ETSI.RFC3161';
const FIELD = '<< /FT /Sig /T (first) /V 10 0 R >>';

/** What the line adds when the first of several signatures covers less than the last. */
const firstLeavesOut = (size: string) => {
  return `. The first signature doesn’t cover the last ${size} of the file, which is everything after it, later signatures included`;
};

const stamp = (bytes: Uint8Array, id = 11): Uint8Array => {
  return signedPdf(bytes, [
    [6, `<< /FT /Sig /T (second) /V ${id} 0 R >>`],
    [id, signatureObject(TIMESTAMP)],
  ]);
};

const join = (bytes: Uint8Array, text: string) => {
  return new Uint8Array(Buffer.concat([bytes, Buffer.from(text, 'latin1')]));
};

/** The file with some text replaced by other text of the same length, so that no offset moves. */
const edit = (bytes: Uint8Array, from: RegExp, to: (match: string) => string) => {
  const text = Buffer.from(bytes).toString('latin1');
  const edited = text.replace(from, to);

  expect(edited).not.toBe(text);
  expect(edited).toHaveLength(text.length);

  return new Uint8Array(Buffer.from(edited, 'latin1'));
};

/** Adds to the four numbers in the last /ByteRange, or puts text in place of one. */
const withRange = (bytes: Uint8Array, changes: (number | string)[]) => {
  return edit(bytes, /0 \d{10} \d{10} \d{10}(?=\])/, (match) => {
    return match
      .split(' ')
      .map((text, index) => {
        const change = changes[index];

        return typeof change === 'string' ? change : String(Number(text) + change).padStart(text.length, '0');
      })
      .join(' ');
  });
};

/** The Triage rows about signatures, as Overview shows them: the count or value, the line below the label and what it links to. */
const rowsOf = async (bytes: Uint8Array) => {
  const document = await new PdfInspector().open(bytes, 'signed.pdf');
  const objects = new Map(
    document.objects.map((object) => {
      return [object.id, object];
    })
  );
  const rows = triageSummary({
    actions: { actions: [], bookmarks: [], notes: [], total: 0 },
    attachments: 0,
    attachmentsPartial: false,
    bytes,
    document,
    objects,
  });
  const shown = mayMissObjects(document, objects) ? asMinimums(rows) : rows;

  return Object.fromEntries(
    shown
      .filter(({ key }) => {
        return ['after-signature', 'approval', 'certification', 'locked', 'timestamp', 'unused', 'usage-rights'].includes(key);
      })
      .map((row) => {
        return [row.key, [countText(row), row.detail, row.target?.type === 'objects' ? row.target.ids : row.target?.range]];
      })
  );
};

const signatures = (ids: string[], text = String(ids.length)) => {
  return [text, 'Signed form fields. Empty ones aren’t counted', ids.length ? ids : undefined];
};

const cannotTell = (detail: string) => {
  return { 'after-signature': ['Can’t tell', detail, ['10 0']], approval: signatures(['10 0']) };
};

/** The file with its last `startxref` one byte early, as node-signpdf writes it. That byte is the line feed before the xref table. */
const withEarlyStart = (bytes: Uint8Array) => {
  return edit(bytes, /\d+(?=\n%%EOF\n$)/, (offset) => {
    return String(Number(offset) - 1);
  });
};

/** The form as ReportLab would write it, with a comment in its trailer. Offsets lead to places before the trailer, so none moves. */
const reportLabForm = (comment: string) => {
  const text = Buffer.from(signatureFormPdf()).toString('latin1');

  return new Uint8Array(Buffer.from(text.replace(/(?<=trailer\n<< \/Size \d+ )/, comment), 'latin1'));
};

describe('signature counts', () => {
  // PDFium (@embedpdf/engine) reads these files by their index: it doesn't take the title of a later /Info that only a rebuild finds.
  it.each([
    ['a comment', '\n% ReportLab generated PDF document -- digest (opensource)\n\n'],
    ['a comment with >> and trailer in it', '% >> trailer << /Root 9 0 R >>\n'],
    ['a comment with startxref in it', '% startxref 5\n'],
    ['a comment that ends in a carriage return', '% >> (\r'],
  ])('is exact for a file with %s in its trailer that node-signpdf signed once or twice', async (_, comment) => {
    const once = withEarlyStart(
      signedPdf(reportLabForm(comment), [
        [5, FIELD],
        [10, signatureObject()],
      ])
    );
    const twice = withEarlyStart(
      signedPdf(once, [
        [6, '<< /FT /Sig /T (second) /V 11 0 R >>'],
        [11, signatureObject()],
      ])
    );

    for (const [bytes, ids] of [
      [once, ['10 0']],
      [twice, ['10 0', '11 0']],
    ] as const) {
      expect(await new PdfInspector().open(bytes, 'signed.pdf')).toMatchObject({ recovered: false, warnings: [] });
      expect((await rowsOf(bytes)).approval).toEqual(signatures([...ids]));
    }
  });

  it('gives one empty row for a file without a signature, and for signature fields nobody has signed', async () => {
    expect(await rowsOf(minimalPdf().bytes)).toEqual({ approval: signatures([]) });
    expect(await rowsOf(signatureFormPdf())).toEqual({ approval: signatures([]) });
  });

  it('counts a signature written in its field, and one without a /Type', async () => {
    const direct = signedPdf(signatureFormPdf(), [[5, `<< /FT /Sig /T (first) /V ${signatureObject('/Filter /Adobe.PPKLite')} >>`]]);

    expect(await rowsOf(direct)).toEqual({ 'after-signature': ['Nothing', COVERED, undefined], approval: signatures(['5 0']) });
  });

  it('counts a signature once when two fields share it', async () => {
    const shared = signedPdf(signatureFormPdf(), [
      [5, FIELD],
      [6, FIELD],
      [10, signatureObject()],
    ]);

    expect((await rowsOf(shared)).approval).toEqual(signatures(['10 0']));
  });

  it.each([
    ['<< /Type /SigRef /TransformMethod /DocMDP >>', []],
    ['12 0 R', [[12, '<< /Type /SigRef /TransformMethod /DocMDP >>']]],
  ])('gives certification signatures and document timestamps rows of their own: %s', async (reference, objects) => {
    const certified = signedPdf(signatureFormPdf(), [
      [5, FIELD],
      [10, signatureObject(`/Type /Sig /Filter /Adobe.PPKLite /Reference [${reference}]`)],
      ...objects,
    ]);
    const stamped = stamp(certified);

    expect(await rowsOf(stamped)).toEqual({
      'after-signature': [`${stamped.length - certified.length} B`, AFTER, { end: stamped.length, start: certified.length }],
      certification: ['1', 'They say which later changes are allowed', ['10 0']],
      timestamp: ['1', 'From a time service. They don’t say who signed', ['11 0']],
    });
  });

  it('finds a certification signature that /Perms names, with or without a field', async () => {
    for (const fields of [[], [[5, FIELD]]]) {
      const rows = await rowsOf(signedPdf(signatureFormPdf('/Perms << /DocMDP 10 0 R >>'), [...fields, [10, signatureObject()]]));

      expect(Object.keys(rows)).toEqual(['certification', 'after-signature']);
      expect(rows['after-signature']?.[0]).toBe('Nothing');
    }
  });

  it('counts a field’s signature as one even when /Perms calls it usage rights', async () => {
    const rows = await rowsOf(
      signedPdf(signatureFormPdf('/Perms << /UR3 10 0 R >>'), [
        [5, FIELD],
        [10, signatureObject()],
      ])
    );

    expect(rows.approval).toEqual(signatures(['10 0']));
  });

  it.each([
    ['/Perms 9 0 R', '9 0', [[9, `<< /UR3 ${signatureObject()} >>`]]],
    ['/Perms << /UR3 10 0 R >>', '10 0', [[10, signatureObject()]]],
    ['/Perms << /UR 10 0 R >>', '10 0', [[10, signatureObject()]]],
  ])('never takes usage rights for a signature: %s', async (catalog, id, objects) => {
    const rights = updatedPdf(signedPdf(signatureFormPdf(catalog), objects), [[4, '<< /FT /Tx /T (name) /V (A) >>']]);

    expect(await rowsOf(rights)).toEqual({
      approval: signatures([]),
      'usage-rights': ['1', 'They turn on features in Adobe Reader, and aren’t anyone’s signature on the document', [id]],
    });
  });

  it('says that a signature nobody uses any more is not in use', async () => {
    const cleared = updatedPdf(signedOncePdf(), [[5, '<< /FT /Sig /T (first) >>']]);

    const removed = updatedPdf(signedOncePdf(), [
      [1, '<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [4 0 R 6 0 R] >> >>'],
      [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Annots [4 0 R] >>'],
    ]);

    for (const bytes of [cleared, removed]) {
      expect(await rowsOf(bytes)).toEqual({
        approval: signatures([]),
        unused: ['1', NOT_IN_USE, ['10 0']],
      });
    }
  });

  it('counts only signatures the form leads to, and not one on a field that leads to itself', async () => {
    const loose = signedPdf(signedOncePdf(), [
      [12, '<< /FT /Sig /T (loose) /V 11 0 R /Kids [12 0 R] /Parent 12 0 R >>'],
      [11, signatureObject()],
    ]);
    const rows = await rowsOf(loose);

    expect(rows.approval).toEqual(signatures(['10 0']));
    expect(rows.unused).toEqual(['1', NOT_IN_USE, ['11 0']]);
    expect(rows['after-signature'][0]).not.toBe('Nothing');
  });

  it('counts fields written in /Fields and below /Kids that loop', async () => {
    const direct = signedPdf(signatureFormPdf(), [
      [1, '<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [<< /FT /Sig /T (a) /V 10 0 R >> 6 0 R] >> >>'],
      [6, '<< /T (b) /Kids [7 0 R 6 0 R] >>'],
      [7, '<< /FT /Sig /Parent 6 0 R /Kids [6 0 R] /V 11 0 R >>'],
      [11, '<< /Type /Sig >>'],
      [10, signatureObject()],
    ]);
    const inline = signedPdf(signatureFormPdf(), [
      [1, `<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [<< /FT /Sig /T (a) /V ${signatureObject()} >>] >> >>`],
    ]);

    expect((await rowsOf(direct)).approval).toEqual(signatures(['10 0', '11 0']));
    expect(await rowsOf(inline)).toEqual({ 'after-signature': ['Nothing', COVERED, undefined], approval: signatures(['1 0']) });
  });

  it(`links ${MAX_SIGNATURE_IDS} signatures and counts them all`, async () => {
    const objects = Array.from({ length: MAX_SIGNATURE_IDS + 1 }, (_, index) => {
      return [20 + index, `<< /FT /Sig /T (f) /V << /Type /Sig /M (${index}) >> >>`];
    });
    const [text, , ids] = (
      await rowsOf(
        updatedPdf(signatureFormPdf(), [
          ...objects,
          [
            6,
            `<< /T (second) /Kids [${objects
              .map(([id]) => {
                return `${id} 0 R`;
              })
              .join(' ')}] >>`,
          ],
        ])
      )
    ).approval;

    expect(text).toBe(String(MAX_SIGNATURE_IDS + 1));
    expect(ids).toHaveLength(MAX_SIGNATURE_IDS);
  });
});

describe('bytes after the last signature', () => {
  it('says when nothing follows, and counts white space apart', async () => {
    const signed = signedOncePdf();

    expect(await rowsOf(signed)).toEqual({ 'after-signature': ['Nothing', COVERED, undefined], approval: signatures(['10 0']) });
    expect((await rowsOf(join(signed, '\n')))['after-signature'][1]).toBe(`${COVERED} and 1 byte of white space at the end`);
    expect((await rowsOf(join(signed, '\r\n\0')))['after-signature'][1]).toBe(`${COVERED} and 3 bytes of white space at the end`);
  });

  it('counts a field filled in later, and any other bytes, from where the signed part ends', async () => {
    const signed = signedOncePdf();
    const filled = updatedPdf(signed, [[4, '<< /FT /Tx /T (name) /V (A) >>']]);

    expect(await rowsOf(filled)).toEqual({
      'after-signature': [`${filled.length - signed.length} B`, AFTER, { end: filled.length, start: signed.length }],
      approval: signatures(['10 0']),
    });
    expect((await rowsOf(join(signed, '\n%%EOF\n')))['after-signature'][0]).toBe('7 B');
    expect((await rowsOf(join(signed, 'x')))['after-signature'][0]).toBe('1 B');
  });

  it('goes by the signature that covers most, whatever the order of the objects', async () => {
    const once = signedPdf(signatureFormPdf(), [
      [6, '<< /FT /Sig /T (second) /V 11 0 R >>'],
      [11, signatureObject()],
    ]);
    const twice = signedPdf(once, [
      [5, FIELD],
      [10, signatureObject()],
    ]);

    const size = twice.length - once.length;

    expect(size).toBeLessThan(1023);
    expect(await rowsOf(twice)).toEqual({
      'after-signature': ['Nothing', COVERED + firstLeavesOut(`${size} B`), undefined],
      approval: signatures(['10 0', '11 0']),
    });
    expect((await rowsOf(join(twice, 'x')))['after-signature'].slice(0, 2)).toEqual(['1 B', AFTER + firstLeavesOut(`${size + 1} B`)]);
  });

  it('never lets a timestamp hide what was added after the signature', async () => {
    const signed = signedOncePdf();
    const changed = updatedPdf(signed, [[3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] >>']]);
    const stamped = stamp(stamp(changed), 12);

    expect((await rowsOf(stamped))['after-signature'].slice(1)).toEqual([AFTER, { end: stamped.length, start: signed.length }]);
  });

  it('goes by the last timestamp when nobody signed, and still lists the check for signatures', async () => {
    const stamped = stamp(signatureFormPdf());

    expect(await rowsOf(stamped)).toEqual({
      'after-signature': ['Nothing', COVERED.replaceAll('signature', 'timestamp'), undefined],
      approval: signatures([]),
      timestamp: ['1', 'From a time service. They don’t say who signed', ['11 0']],
    });
    expect((await rowsOf(join(stamped, 'x')))['after-signature'].slice(0, 2)).toEqual(['1 B', AFTER.replace('signature', 'timestamp')]);
  });

  it.each([
    ['starts after the first byte', [1, 0, 0, 0], NO_FIT],
    ['goes past the end of the file', [0, 0, 0, 1], NO_FIT],
    ['has parts that overlap', [0, 100, 0, 0], NO_FIT],
    ['has a negative number', [0, 0, 0, '-000000001'], NO_FIT],
    ['has a name for a number', [0, 0, 0, '/*********'], NO_FIT],
    ['has three numbers', [0, 0, 0, '          '], NO_FIT],
    ['leaves out a byte before the signature', [0, -1, 0, 0], NOT_ITSELF],
    ['leaves out a byte after the signature', [0, 0, 1, -1], NOT_ITSELF],
    ['leaves out only part of the signature', [0, 1, 0, 0], NOT_ITSELF],
    ['leaves out another part of the file', [0, '0000000020', '0000000040', 0], NOT_ITSELF],
    ['ends before the end of a version', [0, 0, 0, -7], NO_VERSION],
  ])('can’t tell when the /ByteRange %s', async (_, changes, detail) => {
    expect(await rowsOf(withRange(signedOncePdf(), changes))).toEqual(cannotTell(detail));
  });

  it('can’t tell without a /ByteRange, or when the signature has no value yet', async () => {
    const missing = edit(signedOncePdf(), /\/ByteRange/, () => {
      return '/ByteOther';
    });
    const empty = edit(signedOncePdf(), /<3082AB/, () => {
      return '<000000';
    });

    expect(await rowsOf(missing)).toEqual(cannotTell(NO_FIT));
    expect(await rowsOf(empty)).toEqual(cannotTell(NOT_ITSELF));
  });

  it('can’t tell when the signature was saved again in another place', async () => {
    const signed = signedOncePdf();
    const copy = Buffer.from(signed)
      .toString('latin1')
      .match(/10 0 obj\n(.*)\nendobj/)![1];

    expect(await rowsOf(updatedPdf(signed, [[10, copy]]))).toEqual(cannotTell(NOT_ITSELF));
  });

  it('can’t tell when one signature of several can’t be read', async () => {
    const odd = withRange(signedOncePdf(), [1, 0, 0, 0]);
    const rows = await rowsOf(
      signedPdf(odd, [
        [6, '<< /FT /Sig /T (second) /V 11 0 R >>'],
        [11, signatureObject()],
      ])
    );

    expect(rows['after-signature']).toEqual(['Can’t tell', NO_FIT, ['10 0']]);
    expect(rows.approval).toEqual(signatures(['10 0', '11 0']));
  });

  it('can’t tell how many bytes follow when part of the file couldn’t be read, but can when nothing follows', async () => {
    const broken = (bytes: Uint8Array) => {
      // The signature still ends at the last %%EOF, which now follows a wrong offset.
      return edit(bytes, /startxref\n\d(?=\d+\n%%EOF\n$)/, () => {
        return 'startxref\n9';
      });
    };

    expect(await rowsOf(broken(signedOncePdf()))).toEqual({
      'after-signature': ['Nothing', COVERED, undefined],
      approval: signatures(['10 0'], 'At least 1'),
    });
    expect(await rowsOf(broken(updatedPdf(signedOncePdf(), [[4, '<< /FT /Tx /T (name) /V (A) >>']])))).toEqual({
      'after-signature': ['Can’t tell', 'Part of the file couldn’t be read, so a later one may be missing', undefined],
      approval: signatures(['10 0'], 'At least 1'),
    });
  });
});
