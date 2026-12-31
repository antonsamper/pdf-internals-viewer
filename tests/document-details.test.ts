import { describe, expect, it } from 'vitest';

import type { DetailKey, DocumentDetail, DocumentDetails } from '../src/lib/pdf/types';

// @ts-expect-error local JavaScript fixture helpers have no declaration file
import { ENCRYPT_TRAILER, encryptBody, PASSWORD_TRAILER, PASSWORD_TRAILER_256 } from '../scripts/fixtures/encrypt-fixture.mjs';
// @ts-expect-error local JavaScript fixture helpers have no declaration file
import { classicPdf } from '../scripts/fixtures/pdf-fixtures.mjs';
import { detailRow, detailsInDoubt, pdfDate, visibleDetail } from '../src/lib/document-details';
import { DocumentReceiver, DocumentTransfer } from '../src/lib/pdf/document-transfer';
import { PdfInspector } from '../src/lib/pdf/inspector';
import { MAX_DETAIL_LENGTH } from '../src/lib/pdf/limits';

type Body = [number, string];

const PAGES: Body[] = [
  [1, '<< /Type /Catalog /Pages 2 0 R >>'],
  [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
  [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>'],
];

const infoPdf = (objects: Body[], trailer = '/Info 8 0 R'): { bytes: Uint8Array; xref: number } => {
  return classicPdf([...PAGES, ...objects], { trailer });
};

const open = (bytes: Uint8Array, password?: string) => {
  return new PdfInspector().open(bytes, 'details.pdf', password);
};

const detailsOf = async (objects: Body[], trailer?: string) => {
  return (await open(infoPdf(objects, trailer).bytes)).details;
};

const titleOf = async (title: string) => {
  return (await detailsOf([[8, `<< /Title ${title} >>`]]))?.details[0];
};

const hex = (...parts: (Buffer | number[])[]) => {
  return `<${Buffer.concat(
    parts.map((part) => {
      return Buffer.from(part);
    })
  ).toString('hex')}>`;
};

const SCOTLAND = '🏴\u{e0067}\u{e0062}\u{e0073}\u{e0063}\u{e0074}\u{e007f}';

const utf16 = (text: string) => {
  return Buffer.from(text, 'utf16le').swap16();
};

const row = (key: DetailKey, text: string, more: object = {}) => {
  return detailRow({ key, text, ...more } as DocumentDetail);
};

describe('text of the document details', () => {
  it('reads PDFDocEncoding, with a mark for each byte that has no character', async () => {
    expect(await titleOf('(Caf\xe9 \x84 \x8dquoted\x8e \xa0 5 \x93)')).toEqual({ key: 'Title', text: 'Café — “quoted” € 5 ﬁ' });
    expect(await titleOf('<18191a1b1c1d1e1f9091929495969798999a9b9c9d9e>')).toEqual({ key: 'Title', text: '˘ˇˆ˙˝˛˚˜’‚™ﬂŁŒŠŸŽıłœšž' });
    expect(await titleOf('<417f9fad42>')).toEqual({ invalid: 'PDFDocEncoding', key: 'Title', text: 'A\ufffd\ufffd\ufffdB' });
  });

  it('reads UTF-16 and UTF-8 with a byte order mark', async () => {
    const text = 'Zażółć 報告 😀';

    expect(await titleOf(hex([0xfe, 0xff], utf16(text)))).toEqual({ key: 'Title', text });
    expect(await titleOf(hex([0xff, 0xfe], Buffer.from(text, 'utf16le')))).toEqual({ key: 'Title', text });
    expect(await titleOf(hex([0xef, 0xbb, 0xbf], Buffer.from(text)))).toEqual({ key: 'Title', text });
    // Without a mark the bytes are PDFDocEncoding, even when they look like UTF-8.
    expect(await titleOf('<c3a9>')).toEqual({ key: 'Title', text: 'Ã©' });
  });

  it('keeps the readable part of damaged Unicode text and says that some is not valid', async () => {
    for (const [title, encoding, text] of [
      ['<feff0041d8000042>', 'UTF-16', 'A\ufffdB'],
      ['<feff004100>', 'UTF-16', 'A\ufffd'],
      ['<efbbbf41ff42>', 'UTF-8', 'A\ufffdB'],
    ]) {
      expect(await titleOf(title)).toEqual({ invalid: encoding, key: 'Title', text });
    }

    // A replacement character the file stores isn't damage.
    expect(await titleOf('<feff0041fffd>')).toEqual({ key: 'Title', text: 'A\ufffd' });

    // Nor is one with damage only after the cut.
    const shown = `\ufffd${'a'.repeat(MAX_DETAIL_LENGTH - 1)}`;

    for (const title of [hex([0xfe, 0xff], utf16(shown), [0xd8, 0, 0, 0x41]), hex([0xef, 0xbb, 0xbf], Buffer.from(shown), [0xff])]) {
      expect(await titleOf(title)).toEqual({ cut: true, key: 'Title', text: shown });
    }
  });

  it('cuts a very long value between characters, whatever its encoding', async () => {
    const whole = 'a'.repeat(MAX_DETAIL_LENGTH);

    expect(await titleOf(`(${whole})`)).toEqual({ key: 'Title', text: whole });

    for (const title of [
      `(${'a'.repeat(1_000_000)})`,
      hex([0xfe, 0xff], utf16('a'.repeat(100_000))),
      hex([0xef, 0xbb, 0xbf], Buffer.from('a'.repeat(100_000))),
    ]) {
      expect(await titleOf(title)).toEqual({ cut: true, key: 'Title', text: whole });
    }

    for (const encoded of [
      hex([0xfe, 0xff], utf16(`a${'😀'.repeat(5000)}`)),
      hex([0xef, 0xbb, 0xbf], Buffer.from(`a${'😀'.repeat(5000)}`)),
    ]) {
      expect(await titleOf(encoded)).toEqual({ cut: true, key: 'Title', text: `a${'😀'.repeat(MAX_DETAIL_LENGTH - 1)}` });
    }
  });

  it('shows line breaks, control characters and direction overrides as code points', async () => {
    const title = await titleOf(hex([0xfe, 0xff], utf16('Bill\r\nAuthor\u0000\t\u202egpj.\u2028\u200b')));

    expect(detailRow(title!)).toEqual({
      label: 'Title',
      notes: [],
      value: 'Bill⟨U+000D⟩⟨U+000A⟩Author⟨U+0000⟩⟨U+0009⟩⟨U+202E⟩gpj.⟨U+2028⟩⟨U+200B⟩',
    });
    expect(detailRow((await titleOf('<410142>'))!).value).toBe('A⟨U+0001⟩B');
  });

  it('leaves right-to-left text, joiners it needs, emoji sequences and no-break spaces as they are', () => {
    for (const text of ['تقرير ۲۰۲۶', 'می\u200cخواهم', '👩\u200d💻 ❤\ufe0f', 'Titre\u00a0: bilan', 'آية \u06dd', SCOTLAND]) {
      expect(visibleDetail(text)).toBe(text);
    }

    expect(visibleDetail('pay\u200dpal')).toBe('pay⟨U+200D⟩pal');
    expect(visibleDetail('🏴\u{e0068}\u{e0069}\u{e007f}')).toBe('🏴⟨U+E0068⟩⟨U+E0069⟩⟨U+E007F⟩');
  });

  it('describes an empty, blank, cut or damaged value in a note, never in place of the value', () => {
    expect(row('Title', '')).toEqual({ label: 'Title', notes: ['Empty string'] });
    expect(row('Title', ' \u00a0 ')).toEqual({ label: 'Title', notes: ['Only spaces'] });
    expect(row('Title', '  ', { cut: true })).toEqual({ label: 'Title', notes: ['Only spaces as far as it was read'] });
    expect(row('Author', 'abc', { cut: true })).toEqual({ label: 'Author', notes: ['Cut short, as it is very long'], value: 'abc' });
    expect(row('Author', 'a\ufffd', { invalid: 'UTF-8' }).notes).toEqual(['� stands for bytes that aren’t valid UTF-8']);
    expect(row('Title', 'Empty string')).toEqual({ label: 'Title', notes: [], value: 'Empty string' });
  });
});

describe('dates of the document details', () => {
  it.each([
    ["D:20261230160729+01'00'", '30 December 2026, 16:07:29 UTC+01:00'],
    ["D:20261230160729-08'30", '30 December 2026, 16:07:29 UTC−08:30'],
    ["D:20261230160729+05'", '30 December 2026, 16:07:29 UTC+05:00'],
    ['D:20261230160729+05', '30 December 2026, 16:07:29 UTC+05:00'],
    ['D:20261230160729Z', '30 December 2026, 16:07:29 UTC'],
    ["D:20261230160729Z00'00'", '30 December 2026, 16:07:29 UTC'],
    ['D:20240229', '29 February 2024'],
    ['D:20000229', '29 February 2000'],
    ['D:202612', 'December 2026'],
    ['D:2026', '2026'],
  ])('reads %s with only the fields and the time zone it has', (stored, text) => {
    expect(pdfDate(stored)).toEqual({ text });
    expect(row('CreationDate', stored)).toEqual({ label: 'Created', notes: [], value: text });
  });

  it.each([
    ['D:20261230160729', '30 December 2026, 16:07:29'],
    ['20261230160729', '30 December 2026, 16:07:29'],
    ['D:202612301607', '30 December 2026, 16:07'],
    ['D:2026123016', '30 December 2026, hour 16'],
  ])('says that %s has no time zone', (stored, value) => {
    expect(row('ModDate', stored)).toEqual({ label: 'Modified', notes: ['No time zone given'], value });
  });

  it.each([
    'D:20261330',
    'D:20260230',
    'D:19000229',
    'D:20260001',
    'D:20260100',
    'D:20261230240000',
    'D:20261230166029',
    'D:20261230160760',
    "D:20261230160729+24'00'",
    "D:20261230160729+01'60'",
    "D:20261230160729Z01'00'",
    'D:20261230160729+0100',
    "D:202612301607+01'00'",
    'D:20261',
    'D:191261230160729',
    'D:20261230160729Z ',
    '30 December 2026',
    '2026-12-30T16:07:29Z',
    'D:２０２６',
  ])('shows %s as stored, because it is not a valid PDF date', (stored) => {
    expect(pdfDate(stored)).toBeUndefined();
    expect(row('CreationDate', stored)).toEqual({ label: 'Created', notes: ['Not a valid PDF date, shown as stored'], value: stored });
  });

  it('reads a date stored as UTF-16, and shows hidden characters in an invalid one', async () => {
    const info = await detailsOf([[8, `<< /CreationDate ${hex([0xfe, 0xff], utf16('D:20261230'))} /ModDate (D:2026\\000) >>`]]);

    expect(info?.details.map(detailRow)).toEqual([
      { label: 'Created', notes: [], value: '30 December 2026' },
      { label: 'Modified', notes: ['Not a valid PDF date, shown as stored'], value: 'D:2026⟨U+0000⟩' },
    ]);
  });
});

describe('where the document details come from', () => {
  const text = (key: DetailKey, value: string) => {
    return { key, text: value };
  };

  /** A file saved again with an incremental update. An object without a body is freed. */
  const updated = (object: [number, string?] | undefined, trailer: string, base = infoPdf([[8, '<< /Title (Old) >>']])) => {
    const body = object?.[1] === undefined ? '' : `${object[0]} 0 obj\n${object[1]}\nendobj\n`;
    const entry = body
      ? `${object![0]} 1\n${String(base.bytes.length).padStart(10, '0')} 00000 n \n`
      : `${object?.[0] ?? 0} 1\n0000000000 ${object ? '00001' : '65535'} f \n`;
    const xref = base.bytes.length + body.length;

    const bytes = Buffer.concat([
      base.bytes,
      Buffer.from(`${body}xref\n${entry}trailer\n<< /Size 10 /Root 1 0 R ${trailer} /Prev ${base.xref} >>\nstartxref\n${xref}\n%%EOF\n`),
    ]);

    return { bytes, xref };
  };

  /** Laid out as a linearised file: the section to read first comes before the main one, which holds the rest of the objects. */
  const linearised = (firstTrailer: string) => {
    const bodies: Body[] = [...PAGES, [8, '<< /Title (Report) >>']];
    const row = (offset: number) => {
      return `${String(offset).padStart(10, '0')} 00000 n \n`;
    };

    const build = (offsets: number[], main: number) => {
      const first = `xref\n1 3\n${offsets.slice(0, 3).map(row).join('')}trailer\n<< /Size 9 /Root 1 0 R ${firstTrailer} /Prev ${String(main).padStart(10, '0')} >>\n`;
      const parts = ['%PDF-1.7\n', first];

      for (const [id, body] of bodies) {
        parts.push(`${id} 0 obj\n${body}\nendobj\n`);
      }

      parts.push(
        `xref\n0 1\n0000000000 65535 f \n8 1\n${row(offsets[3])}trailer\n<< /Size 9 /Root 1 0 R /Info 8 0 R >>\nstartxref\n9\n%%EOF\n`
      );

      return parts;
    };

    const starts = build([0, 0, 0, 0], 0).map((_, index, parts) => {
      return parts.slice(0, index).join('').length;
    });

    return { bytes: Buffer.from(build(starts.slice(2, 6), starts[6]).join('')), xref: 9 };
  };

  it('lists only the values the dictionary has, in one order', async () => {
    expect(await detailsOf([[8, '<< /ModDate (D:2026) /Creator (App) /Author (Ada) /Title (Report) /Producer null >>']])).toEqual({
      details: [text('Title', 'Report'), text('Author', 'Ada'), text('ModDate', 'D:2026')],
      id: '8 0',
    });
  });

  it('gives nothing without a dictionary, or without any of the values in it', async () => {
    expect(await detailsOf([], '')).toBeUndefined();
    expect(await detailsOf([], '/Info null')).toBeUndefined();
    expect(await detailsOf([[8, 'null']])).toBeUndefined();
    expect(await detailsOf([[8, '<< /Creator (App) >>']])).toBeUndefined();
  });

  it('says when the dictionary is something else or its reference leads nowhere', async () => {
    expect(await detailsOf([[8, '(Report)']])).toEqual({ details: [], id: '8 0', problem: { found: 'string' } });
    expect(await detailsOf([], '/Info 42')).toEqual({ details: [], problem: { found: 'number' } });
    expect(await detailsOf([])).toEqual({ details: [], id: '8 0', problem: 'unresolved' });
    expect(
      await detailsOf([
        [8, '9 0 R'],
        [9, '8 0 R'],
      ])
    ).toMatchObject({ details: [], problem: 'unresolved' });
  });

  it('says when a value is not text or its reference leads nowhere', async () => {
    const info = await detailsOf([[8, '<< /Title /Report /Author [(Ada)] /Producer 99 0 R /CreationDate 2026 >>']]);

    expect(info?.details.map(detailRow)).toEqual([
      { label: 'Title', notes: ['Stored as a name, not as text'] },
      { label: 'Author', notes: ['Stored as an array, not as text'] },
      { label: 'Producer', notes: ['Its reference leads to no value the inspector could read'] },
      { label: 'Created', notes: ['Stored as a number, not as text'] },
    ]);
  });

  it('follows references to the dictionary and to its values, and reads one written in the trailer', async () => {
    expect(
      await detailsOf([
        [8, '9 0 R'],
        [9, '<< /Title 10 0 R >>'],
        [10, '11 0 R'],
        [11, '(Report)'],
      ])
    ).toEqual({ details: [{ ...text('Title', 'Report'), id: '11 0' }], id: '9 0' });
    expect(await detailsOf([], '/Info << /Title (Report) >>')).toEqual({ details: [text('Title', 'Report')] });
  });

  it('finds an object by its number when a reference gives another generation, as PDFium does', async () => {
    expect(
      await detailsOf(
        [
          [8, '<< /Title 9 4 R >>'],
          [9, '(Report)'],
        ],
        '/Info 8 1 R'
      )
    ).toEqual({ details: [{ ...text('Title', 'Report'), id: '9 0' }], id: '8 0' });
  });

  it('reads a dictionary packed in an object stream', async () => {
    const packed = '8 0 << /Title (Packed) >>';
    const body = `<< /Type /ObjStm /N 1 /First 4 /Length ${packed.length} >>\nstream\n${packed}\nendstream`;
    const before = Buffer.from(infoPdf([[4, body]], '').bytes).toString('latin1');
    const start = before.indexOf('xref\n0');
    const rows = [1, 2, 3, 4].map((id) => {
      return [1, before.indexOf(`${id} 0 obj`), 0];
    });
    const entries = [[0, 0, 0], ...rows, [1, start, 0], [0, 0, 0], [0, 0, 0], [2, 4, 0]];
    const table = entries
      .map(([type, second, third]) => {
        return [type, second, third]
          .map((field, index) => {
            return field.toString(16).padStart(index === 1 ? 8 : 2, '0');
          })
          .join('');
      })
      .join('');
    const bytes = Buffer.from(
      `${before.slice(0, start)}5 0 obj\n<< /Type /XRef /Size 9 /Root 1 0 R /Info 8 0 R /W [1 4 1] /Filter /ASCIIHexDecode ` +
        `/Length ${table.length + 1} >>\nstream\n${table}>\nendstream\nendobj\nstartxref\n${start}\n%%EOF\n`,
      'latin1'
    );
    const document = await open(bytes);

    expect(document.recovered).toBe(false);
    expect(document.details).toEqual({ details: [text('Title', 'Packed')], id: '8 0' });
  });

  const readDetails = async ({ bytes }: { bytes: Uint8Array }, password?: string) => {
    const document = await open(bytes, password);

    expect(document.recovered).toBe(false);

    return document.details;
  };

  it('reads the newest copy of the dictionary the newest trailer names', async () => {
    const newest = (object: Body, trailer: string) => {
      return readDetails(updated(object, trailer));
    };

    expect(await newest([8, '<< /Author (New) >>'], '/Info 8 0 R')).toEqual({ details: [text('Author', 'New')], id: '8 0' });
    expect(await newest([9, '<< /Title (Other) >>'], '/Info 9 0 R')).toEqual({ details: [text('Title', 'Other')], id: '9 0' });
  });

  it('goes back to the newest older trailer with a dictionary when an update leaves it out', async () => {
    const from = 'earlier-version';
    const old = { details: [text('Title', 'Old')], from, id: '8 0' };
    const middle = updated([9, '<< /Title (Middle) >>'], '/Info 9 0 R');

    expect(await readDetails(updated(undefined, ''))).toEqual(old);
    expect(await readDetails(updated(undefined, '', updated(undefined, '')))).toEqual(old);
    expect(await readDetails(updated(undefined, '', middle))).toEqual({ details: [text('Title', 'Middle')], from, id: '9 0' });
    expect(await readDetails(updated(undefined, '', infoPdf([], '/Info << /Title (Direct) >>')))).toEqual({
      details: [text('Title', 'Direct')],
      from,
    });
  });

  it('reads the dictionary an older trailer names as it is now, and says when it is gone', async () => {
    const from = 'earlier-version';

    expect(await readDetails(updated([8, '<< /Title (Now) >>'], ''))).toEqual({ details: [text('Title', 'Now')], from, id: '8 0' });
    expect(await readDetails(updated([8], ''))).toEqual({ details: [], from, id: '8 0', problem: 'unresolved' });
    expect(await readDetails(updated([8, '(Report)'], ''))).toEqual({ details: [], from, id: '8 0', problem: { found: 'string' } });
  });

  it.each([
    ['null', undefined],
    ['<< >>', undefined],
    ['5', { details: [], problem: { found: 'number' } }],
    ['7 0 R', { details: [], id: '7 0', problem: 'unresolved' }],
  ])('goes back no further than an /Info of %s', async (info, details) => {
    const update = updated(undefined, `/Info ${info}`);

    expect(await readDetails(update)).toEqual(details);
    expect(await readDetails(updated(undefined, '', update))).toEqual(details && { ...details, from: 'earlier-version' });
  });

  it('calls no part of a linearised file an earlier version until it has an update', async () => {
    const details = { details: [text('Title', 'Report')], id: '8 0' };

    expect(await readDetails(linearised('/Info 8 0 R'))).toEqual(details);
    expect(await readDetails(linearised(''))).toEqual({ ...details, from: 'other-trailer' });
    expect(await readDetails(updated(undefined, '', linearised('')))).toEqual({ ...details, from: 'earlier-version' });
  });

  it('reads the older dictionary when the trailers lead back to each other', async () => {
    const base = infoPdf([[8, '<< /Title (Old) >>']], '/Info 8 0 R /Prev 0000000000');
    const { bytes, xref } = updated(undefined, '', base);
    const looped = bytes.toString('latin1').replace('/Prev 0000000000', `/Prev ${String(xref).padStart(10, '0')}`);

    expect(await readDetails({ bytes: Buffer.from(looped, 'latin1') })).toMatchObject({ details: [text('Title', 'Old')] });
  });

  it('reads the older dictionary of a hybrid file, whose cross-reference stream sits between the two', async () => {
    const base = infoPdf([[8, '<< /Title (Old) >>']]);
    const rows = '000000000000>';
    const stream = `9 0 obj\n<< /Type /XRef /Size 10 /Root 1 0 R /W [1 4 1] /Index [0 1] /Filter /ASCIIHexDecode /Length ${rows.length} >>\nstream\n${rows}\nendstream\nendobj\n`;
    const hybrid = updated(undefined, `/XRefStm ${base.bytes.length}`, {
      bytes: Buffer.concat([base.bytes, Buffer.from(stream)]),
      xref: base.xref,
    });

    expect(await readDetails(hybrid)).toEqual({ details: [text('Title', 'Old')], from: 'earlier-version', id: '8 0' });
  });

  it('reads the dictionary of a file recovered by scanning', async () => {
    const bytes = Buffer.from(infoPdf([[8, '<< /Title (Found) >>']]).bytes);
    const broken = Buffer.from(bytes.toString('latin1').replace(/startxref\n\d+/, 'startxref\n1'), 'latin1');
    const document = await open(broken);

    expect(document.recovered).toBe(true);
    expect(document.details).toEqual({ details: [text('Title', 'Found')], id: '8 0' });
  });

  it.each([
    ['AES-128', PASSWORD_TRAILER],
    ['AES-256', PASSWORD_TRAILER_256],
  ])('decrypts the details once a %s file is unlocked, and says they are locked before', async (algorithm, trailer) => {
    const body = encryptBody(8, 0, '<< /Title (Quarterly) >>', { algorithm, password: true });
    const { bytes } = infoPdf([[8, body]], `/Info 8 0 R ${trailer}`);

    expect((await open(bytes)).details).toEqual({ details: [], problem: 'locked' });
    expect((await open(bytes, 'secret')).details).toEqual({ details: [text('Title', 'Quarterly')], id: '8 0' });
    expect((await open(infoPdf([], trailer).bytes)).details).toBeUndefined();

    const update = updated(undefined, trailer, infoPdf([[8, body]], `/Info 8 0 R ${trailer}`));

    expect(await readDetails(update)).toEqual({ details: [], problem: 'locked' });
    expect(await readDetails(update, 'secret')).toEqual({ details: [text('Title', 'Quarterly')], from: 'earlier-version', id: '8 0' });

    // Only the older trailer has /Encrypt.
    const leftOut = updated(undefined, '', infoPdf([[8, body]], `/Info 8 0 R ${trailer}`));

    expect(await readDetails(leftOut)).toEqual({ details: [], problem: 'locked' });
    expect(await readDetails(leftOut, 'secret')).toEqual({ details: [text('Title', 'Quarterly')], from: 'earlier-version', id: '8 0' });
  });

  it('says that details may be garbled when an update without /Encrypt saved them', async () => {
    const base = infoPdf([[8, encryptBody(8, 0, '<< /Title (Quarterly) >>')]], `/Info 8 0 R ${ENCRYPT_TRAILER}`);
    const saved = await readDetails(updated([8, '<< /Title (A new title, saved unencrypted) >>'], '/Info 8 0 R', base));

    expect(saved).toMatchObject({ id: '8 0', mayBeGarbled: true });
    expect(saved?.details[0].text).not.toContain('title');
    expect(await readDetails(updated([9, '<< >>'], '/Info 8 0 R', base))).toEqual({ details: [text('Title', 'Quarterly')], id: '8 0' });
  });

  it('takes an older /Encrypt as no encryption only when it is null', async () => {
    const base = infoPdf([[8, '<< /Title (Plain) >>']], '/Info 8 0 R /Encrypt null');
    const missing = infoPdf([[8, '<< /Title (Plain) >>']], '/Info 8 0 R /Encrypt 7 0 R');
    const details = [text('Title', 'Plain')];

    expect(await readDetails(updated(undefined, '', base))).toEqual({ details, from: 'earlier-version', id: '8 0' });
    expect(await readDetails(updated(undefined, '/Info 8 0 R', base))).toEqual({ details, id: '8 0' });
    expect(await readDetails(updated(undefined, '/Info 8 0 R', missing))).toEqual({ details: [], problem: 'locked' });
  });

  it('stays locked when a null /Encrypt overrides the settings of an older trailer', async () => {
    const base = infoPdf([[8, encryptBody(8, 0, '<< /Title (Quarterly) >>')]], `/Info 8 0 R ${ENCRYPT_TRAILER}`);

    expect(await readDetails(updated(undefined, '/Info 8 0 R /Encrypt null', base))).toEqual({
      details: [],
      problem: 'locked',
    });
  });

  it('doubts details from an object the parser has warnings about', async () => {
    const doubt = async (body: string) => {
      const document = await open(infoPdf([[8, body]], `/Info 8 0 R ${ENCRYPT_TRAILER}`).bytes);
      const objects = new Map(
        document.objects.map((object) => {
          return [object.id, object];
        })
      );

      return detailsInDoubt(document.details as DocumentDetails, objects);
    };

    expect(await doubt(encryptBody(8, 0, '<< /Title (A long enough title to cut) >>'))).toBe(false);
    // The other key's reference leads nowhere, which says nothing about the title.
    expect(await doubt(encryptBody(8, 0, '<< /Title (Report) /Creator 77 0 R >>'))).toBe(false);
    expect(await doubt(encryptBody(8, 0, '<< /Title (A long enough title to cut) >>', { extraStringBytes: -5 }))).toBe(true);
  });

  it('reaches the page with the rest of the document', async () => {
    const document = await open(infoPdf([[8, '<< /Title (Report) >>']]).bytes);
    const transfer = new DocumentTransfer(document);
    const receiver = new DocumentReceiver();

    for (let batch = transfer.next(); ; batch = transfer.next()) {
      receiver.accept(structuredClone(batch.items));

      if (batch.done) {
        break;
      }
    }

    expect(receiver.finish().details).toEqual(document.details);
  });
});
