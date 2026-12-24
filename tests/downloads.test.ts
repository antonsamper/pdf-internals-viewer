import { afterEach, describe, expect, it, vi } from 'vitest';

import type * as Limits from '../src/lib/pdf/limits';
import type { PdfObjectRecord, PdfValue } from '../src/lib/pdf/types';

// @ts-expect-error shared JavaScript fixture generator
import { attachmentScanPdf } from '../scripts/fixtures/action-fixtures.mjs';
// @ts-expect-error shared JavaScript fixture generator
import { embeddedFilesPdf, classicPdf, oversizedDecodedPdf } from '../scripts/fixtures/pdf-fixtures.mjs';
import { attachmentScan, downloadFilename, embeddedDownloads, MAX_STORED_NAME_LENGTH, visibleStoredName } from '../src/lib/pdf/downloads';
import { PdfInspector } from '../src/lib/pdf/inspector';
import { MAX_DOWNLOAD_ENTRIES } from '../src/lib/pdf/limits';
import { resourceCatalog } from '../src/lib/pdf/resource-catalog';
import { LINEAR_GROWTH, growth } from './growth';

// A test can set a lower row limit here. The scan reads it at each row, so the real code still cuts the list.
const downloadLimit = vi.hoisted(() => {
  return { rows: undefined as number | undefined };
});

vi.mock('../src/lib/pdf/limits', async (importOriginal) => {
  const limits = await importOriginal<typeof Limits>();

  return {
    ...limits,
    get MAX_DOWNLOAD_ENTRIES() {
      return downloadLimit.rows ?? limits.MAX_DOWNLOAD_ENTRIES;
    },
  };
});

afterEach(() => {
  downloadLimit.rows = undefined;
});

describe('embedded file extraction', () => {
  it('exports complete binary data beyond the display limit and resolves Unicode attachment filenames', async () => {
    const fixture = embeddedFilesPdf();
    const inspector = new PdfInspector();
    const document = await inspector.open(fixture.bytes);
    const index = embeddedDownloads(
      new Map(
        document.objects.map((object) => {
          return [object.id, object];
        })
      )
    );

    expect(index.get('6 0')).toEqual([
      {
        filename: 'report.txt',
        kind: 'attachment',
        streamId: '7 0',
        subset: false,
      },
    ]);
    expect(index.get('7 0')).toEqual(index.get('6 0'));
    expect(inspector.readStream('7 0', 'decoded').truncated).toBe(true);
    const download = inspector.readStream('7 0', 'decoded', 'download');

    expect(download.error).toBeUndefined();
    expect(download.truncated).toBe(false);
    expect(download.bytes).toEqual(new Uint8Array(fixture.attachment));
    expect(download.text).toBe('');
    const measured = inspector.readStream('7 0', 'decoded', 'size');

    expect(measured.byteLength).toBe(fixture.attachment.length);
    expect(measured.bytes).toHaveLength(0);
    expect(measured.text).toBe('');
    expect(measured.truncated).toBe(false);
  });

  it('finds fonts through Type0 descendants, descriptors, and font streams, preserving subset names', async () => {
    const fixture = embeddedFilesPdf();
    const inspector = new PdfInspector();
    const document = await inspector.open(fixture.bytes);
    const index = embeddedDownloads(
      new Map(
        document.objects.map((object) => {
          return [object.id, object];
        })
      )
    );

    for (const id of ['8 0', '9 0', '10 0', '11 0']) {
      expect(index.get(id)).toEqual([
        {
          filename: 'ABCDEF+Example.ttf',
          kind: 'font',
          streamId: '11 0',
          subset: true,
        },
      ]);
    }

    expect(inspector.readStream('11 0', 'decoded', 'download').bytes).toEqual(new Uint8Array(fixture.font));
  });

  it('does not export undecoded data or payloads above the decoding limit', async () => {
    const inspector = new PdfInspector();

    await inspector.open(
      classicPdf([
        [1, '<< /Type /Catalog /Pages 2 0 R >>'],
        [2, '<< /Type /Pages /Kids [] /Count 0 >>'],
        [4, '<< /Length 3 /Filter /DCTDecode >>\nstream\nabc\nendstream'],
      ]).bytes
    );
    expect(inspector.readStream('4 0', 'decoded', 'download').error).toBeTruthy();
    await inspector.open(oversizedDecodedPdf().bytes);
    const result = inspector.readStream('4 0', 'decoded', 'download');

    expect(result.error).toMatch(/limit/i);
    expect(result.bytes).toHaveLength(0);
  });

  it('strips paths and unsafe control characters from suggested filenames', () => {
    expect(downloadFilename('../../evil.txt', 'fallback.bin')).toBe('evil.txt');
    expect(downloadFilename('C:\\folder\\font.ttf', 'fallback.bin')).toBe('font.ttf');
    expect(downloadFilename('  .. ', 'fallback.bin')).toBe('fallback.bin');
    expect(downloadFilename('report\u202etxt.exe', 'fallback.bin')).toBe('report_txt.exe');
  });

  it('replaces format, separator and bidi characters in filenames', () => {
    expect(downloadFilename('invoice\u200f.pdf', 'fallback.bin')).toBe('invoice_.pdf');
    expect(downloadFilename('in\u200bvoice\u00ad.pdf', 'fallback.bin')).toBe('in_voice_.pdf');
    expect(downloadFilename('\ufeffinvoice\u2028.pdf\u2029', 'fallback.bin')).toBe('_invoice_.pdf_');
    expect(downloadFilename('invoice\u0085\u061c\u3164.pdf', 'fallback.bin')).toBe('invoice___.pdf');
    expect(downloadFilename('in\u034fvoice\u17b4.pdf', 'fallback.bin')).toBe('in_voice_.pdf');
    expect(downloadFilename('in\u2065vo\ufff0ice\u{e0080}.pdf', 'fallback.bin')).toBe('in_vo_ice_.pdf');
    expect(downloadFilename('invoice\ud800.pdf', 'fallback.bin')).toBe('invoice_.pdf');
    expect(downloadFilename(`invoice.pdf${'\u2800'.repeat(60)}.exe`, 'fallback.bin')).toBe(`invoice.pdf${'_'.repeat(60)}.exe`);
    expect(downloadFilename('in\ufe0f\ufe0fvoice.pdf', 'fallback.bin')).toBe('in__voice.pdf');
    expect(downloadFilename('in\u200cvoice\u200d.pdf', 'fallback.bin')).toBe('in_voice_.pdf');
    expect(downloadFilename('caf\u00e9\u200d\u00e9 a\u0301\u200d\u0301b.pdf', 'fallback.bin')).toBe('caf\u00e9_\u00e9 a\u0301_\u0301b.pdf');
    expect(downloadFilename('\u00e9\ufe0f 1\ufe0f $\ufe0f.pdf', 'fallback.bin')).toBe('\u00e9_ 1_ $_.pdf');
    expect(downloadFilename('\u0645\u200cvoice\u0645\ufe0f.pdf', 'fallback.bin')).toBe('\u0645_voice\u0645\ufe0f.pdf');
    expect(downloadFilename('.\ufe0fpdf a\u200c\u200cb \u200d.pdf', 'fallback.bin')).toBe('_pdf a__b _.pdf');
  });

  it('keeps a single joiner or variation selector that a name needs', () => {
    expect(downloadFilename('\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645.pdf', 'fallback.bin')).toBe(
      '\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645.pdf'
    );
    expect(downloadFilename('\u{1f468}\u200d\u{1f469}\u200d\u{1f467}.png', 'fallback.bin')).toBe(
      '\u{1f468}\u200d\u{1f469}\u200d\u{1f467}.png'
    );
    expect(downloadFilename('\u2764\ufe0f.pdf', 'fallback.bin')).toBe('\u2764\ufe0f.pdf');
    expect(downloadFilename('1\ufe0f\u20e3 #\ufe0f\u20e3.png', 'fallback.bin')).toBe('1\ufe0f\u20e3 #\ufe0f\u20e3.png');
    expect(downloadFilename('\u0915\u094d\u200d\u0937.pdf', 'fallback.bin')).toBe('\u0915\u094d\u200d\u0937.pdf');
    expect(downloadFilename('\u{1f468}\u{1f3fd}\u200d\u{1f4bb}.png', 'fallback.bin')).toBe('\u{1f468}\u{1f3fd}\u200d\u{1f4bb}.png');
  });

  it('replaces a joiner or variation selector beside a character it replaces', () => {
    expect(downloadFilename('a\u200d\ufe0f.exe', 'fallback.bin')).toBe('a__.exe');
    expect(downloadFilename('\u3164\u200d\u3164.pdf', 'fallback.bin')).toBe('___.pdf');
    expect(downloadFilename('\u2800\ufe0f.pdf', 'fallback.bin')).toBe('__.pdf');
  });

  it('collapses runs of spaces so a second extension stays in view', () => {
    expect(downloadFilename(`invoice.pdf${' '.repeat(60)}.exe`, 'fallback.bin')).toBe('invoice.pdf .exe');
    expect(downloadFilename(`invoice.pdf${'\u00a0\u3000\u2007'.repeat(20)}.exe`, 'fallback.bin')).toBe('invoice.pdf .exe');
  });

  it('adds a suffix to reserved windows names', () => {
    expect(downloadFilename('CON', 'fallback.bin')).toBe('CON_');
    expect(downloadFilename('con.txt', 'fallback.bin')).toBe('con_.txt');
    expect(downloadFilename('Com1.tar.gz', 'fallback.bin')).toBe('Com1_.tar.gz');
    expect(downloadFilename('lpt\u00b9.pdf', 'fallback.bin')).toBe('lpt\u00b9_.pdf');
    expect(downloadFilename('nul .pdf', 'fallback.bin')).toBe('nul_ .pdf');
    expect(downloadFilename('CONSOLE.txt', 'fallback.bin')).toBe('CONSOLE.txt');
    expect(downloadFilename('com10.txt', 'fallback.bin')).toBe('com10.txt');
    expect(downloadFilename('my con.txt', 'fallback.bin')).toBe('my con.txt');
    expect(downloadFilename('CONIN$.txt', 'fallback.bin')).toBe('CONIN$_.txt');
  });

  it('cuts filenames between code points at 180 utf-16 units and trims after the cut', () => {
    const emoji = '\u{1f600}';

    expect(downloadFilename(`${'a'.repeat(178)}${emoji}${emoji}`, 'fallback.bin')).toBe(`${'a'.repeat(178)}${emoji}`);
    expect(downloadFilename(`${'a'.repeat(179)}${emoji}${emoji}`, 'fallback.bin')).toBe('a'.repeat(179));
    expect(downloadFilename(emoji.repeat(200), 'fallback.bin')).toBe(emoji.repeat(90));
    expect(downloadFilename(`${'a'.repeat(178)}. b`, 'fallback.bin')).toBe('a'.repeat(178));
    expect(downloadFilename(`${'\u0645'.repeat(179)}\u200c\u0645`, 'fallback.bin')).toBe('\u0645'.repeat(179));
    expect(downloadFilename(`CON.${'a'.repeat(200)}`, 'fallback.bin')).toBe(`CON_.${'a'.repeat(175)}`);
  });

  it('keeps a short final extension when it cuts a long filename', () => {
    const emoji = '\u{1f600}';

    expect(downloadFilename(`${'a'.repeat(200)}.pdf`, 'fallback.bin')).toBe(`${'a'.repeat(176)}.pdf`);
    expect(downloadFilename(`${'a'.repeat(200)}.tar.gz`, 'fallback.bin')).toBe(`${'a'.repeat(177)}.gz`);
    expect(downloadFilename(`invoice.pdf${'_'.repeat(200)}.exe`, 'fallback.bin')).toBe(`invoice.pdf${'_'.repeat(165)}.exe`);
    expect(downloadFilename(`${'a'.repeat(200)}.${'b'.repeat(16)}`, 'fallback.bin')).toBe(`${'a'.repeat(163)}.${'b'.repeat(16)}`);
    expect(downloadFilename(`${'a'.repeat(200)}.${'b'.repeat(17)}`, 'fallback.bin')).toBe('a'.repeat(180));
    expect(downloadFilename(`${'a'.repeat(200)}.p f`, 'fallback.bin')).toBe('a'.repeat(180));
    expect(downloadFilename(`${'a'.repeat(175)}${emoji}a.pdf`, 'fallback.bin')).toBe(`${'a'.repeat(175)}.pdf`);
    expect(downloadFilename(`${'a'.repeat(174)}. a.pdf`, 'fallback.bin')).toBe(`${'a'.repeat(174)}.pdf`);
    expect(downloadFilename(`${'\u0645'.repeat(175)}\u200c\u0645.pdf`, 'fallback.bin')).toBe(`${'\u0645'.repeat(175)}.pdf`);
    expect(downloadFilename(`${'a'.repeat(174)}1\ufe0f\u20e3.pdf`, 'fallback.bin')).toBe(`${'a'.repeat(174)}1.pdf`);
  });

  it('drops a keycap variation selector that the cut separates from its keycap', () => {
    expect(downloadFilename(`${'a'.repeat(178)}1\ufe0f\u20e3`, 'fallback.bin')).toBe(`${'a'.repeat(178)}1`);
  });

  it('returns stable, visible, trimmed and bounded filenames', () => {
    const alphabet = [
      '.',
      ' ',
      '\u00a0',
      '\u2028',
      '\ufeff',
      '\u200f',
      '\u0001',
      '/',
      'a',
      '\u00e9',
      '\u200c',
      '\u0645',
      '\ud83d',
      '\ude00',
      '\u200d',
      '\ufe0f',
      '\u3164',
    ];
    let level = [''];
    let names = [''];

    for (let size = 1; size <= 4; size++) {
      level = level.flatMap((prefix) => {
        return alphabet.map((char) => {
          return prefix + char;
        });
      });

      names = names.concat(level);
    }

    const spaces = ' '.repeat(2000);

    names.push(
      `${spaces}a${spaces}b${spaces}`,
      `.${'a'.repeat(300)}.`,
      `${spaces}${'a'.repeat(300)}`,
      'CON',
      `NUL.${'.'.repeat(300)}`,
      `${'\u0645'.repeat(179)}\u200c\u0645`,
      `${'\u0645'.repeat(179)}\u200d\u0645\u200c`,
      `${'a'.repeat(200)}.pdf`,
      `${'a'.repeat(175)}\u{1f600}a.pdf`,
      `${'a'.repeat(174)}. a.pdf`,
      `${'\u0645'.repeat(175)}\u200c\u0645.pdf`,
      `${'a'.repeat(174)}1\ufe0f\u20e3.pdf`,
      `${'a'.repeat(178)}1\ufe0f\u20e3`,
      `${'.'.repeat(200)}a.pdf`,
      `${' '.repeat(200)}a${' '.repeat(200)}.pdf`
    );
    // A joiner or variation selector may stay only beside characters outside ASCII and the Latin script.
    const unsafe =
      /(?!(?:\u200c|\u200d|\ufe0f))[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\p{Zl}\p{Zp}\p{Cs}<>:"|?*\\/]|[\p{Script=Latin} -~](?:\u200c|\u200d|\ufe0f)|[\u200c\u200d][\p{Script=Latin} -~]|^(?:\u200c|\u200d|\ufe0f)|[\u200c\u200d]$|\s\s|^[.\s]|[.\s]$|^(?:con|prn|aux|nul|com\d|lpt\d) ?(?:\.|$)/iu;
    const problems = names.filter((name) => {
      const filename = downloadFilename(name, 'fallback.bin');

      return unsafe.test(filename) || filename.length > 180 || downloadFilename(filename, 'fallback.bin') !== filename;
    });

    expect(problems).toEqual([]);
  });

  it('cleans a filename with a long run of spaces in well under a second', () => {
    const started = performance.now();
    const filename = downloadFilename(`a${' '.repeat(256 * 1024)}b`, 'fallback.bin');

    // A backtracking trailing-trim pattern takes about 40 seconds here.
    expect(performance.now() - started).toBeLessThan(1000);
    expect(filename).toBe('a b');
  });

  it('cleans a filename with a long run of dots and spaces in well under a second', () => {
    const started = performance.now();
    const filename = downloadFilename(`a${'. '.repeat(128 * 1024)}b`, 'fallback.bin');

    // Dots aren't collapsed, so a backtracking trailing-trim pattern would still see the whole run.
    expect(performance.now() - started).toBeLessThan(1000);
    expect(filename).toBe('a');
  });

  it('names font files by their font file key and subtype', () => {
    const name = (value: string): PdfValue => {
      return { text: `/${value}`, type: 'name', value };
    };

    const record = (id: string, entries: [string, PdfValue][], stream = false): PdfObjectRecord => {
      return {
        generation: 0,
        id,
        kind: 'Dictionary',
        label: id,
        objectNumber: Number(id.split(' ')[0]),
        provenance: { reason: 'test', type: 'unknown' },
        referencedBy: [],
        references: [],
        source: '',
        ...(stream ? { stream: { filters: [], length: 0 } } : {}),
        value: {
          entries: entries.map(([key, value]) => {
            return { key, value };
          }),
          text: '<<>>',
          type: stream ? 'stream' : 'dictionary',
        },
        warnings: [],
      };
    };

    const cases: [string, string | undefined, string][] = [
      ['FontFile', undefined, 'type1'],
      ['FontFile2', 'OpenType', 'ttf'],
      ['FontFile3', 'OpenType', 'otf'],
      ['FontFile3', 'Type1C', 'cff'],
      ['FontFile3', 'CIDFontType0C', 'cff'],
      ['FontFile3', 'Type0', 'bin'],
      ['FontFile3', undefined, 'bin'],
    ];

    for (const [key, subtype, extension] of cases) {
      const objects = new Map([
        [
          '1 0',
          record('1 0', [
            ['FontName', name('Example')],
            [key, { ref: '2 0', text: '2 0 R', type: 'reference' }],
          ]),
        ],
        ['2 0', record('2 0', subtype ? [['Subtype', name(subtype)]] : [], true)],
      ]);

      expect(embeddedDownloads(objects).get('1 0')?.[0].filename).toBe(`Example.${extension}`);
    }
  });
});

/** The attachment scan of a crafted file, and the filenames the Attachments list shows for it. */
const scanFixture = async (variant: string, options?: object) => {
  const document = await new PdfInspector().open(attachmentScanPdf(variant, options).bytes);
  const objects = new Map(
    document.objects.map((object) => {
      return [object.id, object];
    })
  );
  const scan = attachmentScan(objects);
  const listed = resourceCatalog(objects, scan.downloads)
    .filter((entry) => {
      return entry.kind === 'Attachment';
    })
    .flatMap((entry) => {
      return entry.downloads.map((asset) => {
        return asset.filename;
      });
    });

  return { ...scan, listed };
};

describe('attachment scan limits', () => {
  it('finds an embedded file through /EF when its stream has no /Type', async () => {
    const scan = await scanFixture('named');

    expect(scan.listed).toEqual(['named.txt']);
    expect(scan.downloads.get('6 0')?.[0]).toMatchObject({ filename: 'named.txt', streamId: '10 0' });
    expect(scan.gaps).toEqual([]);
  });

  it('finds a file specification after the 5,000 values the first scan reads in one object', async () => {
    const scan = await scanFixture('values');

    expect(scan.listed).toEqual(['late.txt']);
    expect(scan.downloads.get('10 0')).toEqual([{ filename: 'late.txt', kind: 'attachment', streamId: '10 0', subset: false }]);
    expect(scan.gaps).toEqual([]);
  });

  it('finds every file specification in a name tree too long for the first scan', async () => {
    const scan = await scanFixture('many', { files: 1000 });

    expect(scan.listed).toHaveLength(1000);
    expect(new Set(scan.listed)).toContain('file-0999.txt');
  });

  it('finds a file specification nested deeper than the first scan reads', async () => {
    expect((await scanFixture('depth', { levels: 14 })).listed).toEqual(['deep.txt']);
    const scan = await scanFixture('depth', { levels: 15 });

    expect(scan.listed).toEqual(['deep.txt']);
    expect(scan.gaps).toEqual([]);
  });

  it('lists a /Type /EmbeddedFile stream that no file specification names', async () => {
    const document = await new PdfInspector().open(
      classicPdf([
        [1, '<< /Type /Catalog /Pages 2 0 R >>'],
        [2, '<< /Type /Pages /Kids [] /Count 0 >>'],
        [4, '<< /Type /EmbeddedFile /Length 2 >>\nstream\nhi\nendstream'],
      ]).bytes
    );
    const objects = new Map(
      document.objects.map((object) => {
        return [object.id, object];
      })
    );

    expect(embeddedDownloads(objects).get('4 0')).toEqual([
      { filename: 'attachment-4-0.bin', kind: 'attachment', streamId: '4 0', subset: false },
    ]);
  });

  it('names the object when the parser left out values past its value limit', async () => {
    const scan = await scanFixture('omitted');

    expect(scan.listed).toEqual([]);
    expect(scan.gaps).toEqual(['1 0']);
  });

  it('names the object when the parser cut one array past its item limit', async () => {
    const scan = await scanFixture('items');

    expect(scan.listed).toEqual([]);
    expect(scan.gaps).toEqual(['1 0']);
  });

  it('names a file found by the second scan from its file specification, not as a bare stream', async () => {
    const scan = await scanFixture('values', { typed: true });

    expect(scan.listed).toEqual(['late.txt']);
    expect(scan.downloads.get('10 0')).toHaveLength(1);
  });

  // PDFium lists these names too, but has no file to extract for them.
  it.each(['dictionary', 'hop'])('lists nothing for a file specification whose /EF entry is not a stream (%s)', async (variant) => {
    const scan = await scanFixture(variant);

    expect(scan.listed).toEqual([]);
    expect(scan.gaps).toEqual([]);
  });

  it('names the object when the parser cut a value past its nesting limit', async () => {
    expect((await scanFixture('depth', { levels: 27 })).listed).toEqual(['deep.txt']);
    const scan = await scanFixture('depth', { levels: 28 });

    expect(scan.listed).toEqual([]);
    expect(scan.gaps).toEqual(['1 0']);
  });

  it.each([
    ['annotation', 'annotated.txt'],
    ['af', 'associated.txt'],
    ['action', 'launched.bin'],
    ['collection', 'portfolio.txt'],
    ['limits', 'z.txt'],
    ['chain', 'chained.txt'],
  ])('lists the file specification in a %s', async (variant, filename) => {
    const scan = await scanFixture(variant, { levels: 40 });

    expect(scan.listed).toEqual([filename]);
    expect(scan.gaps).toEqual([]);
  });

  it('lists each stream once from the second scan, however many file specifications name it', async () => {
    const specs = Array.from({ length: 2000 }, (_, index) => {
      return `(f${index}) << /F (f${index}.txt) /EF << /F 4 0 R >> >>`;
    });
    const document = await new PdfInspector().open(
      classicPdf([
        [
          1,
          `<< /Type /Catalog /Pages 2 0 R /Filler [${Array(6000).fill(0).join(' ')}] /Names << /EmbeddedFiles << /Names [${specs.join(' ')}] >> >> >>`,
        ],
        [2, '<< /Type /Pages /Kids [] /Count 0 >>'],
        [4, '<< /Length 2 >>\nstream\nhi\nendstream'],
      ]).bytes
    );
    const index = embeddedDownloads(
      new Map(
        document.objects.map((object) => {
          return [object.id, object];
        })
      )
    );

    expect(index.get('4 0')).toEqual([{ filename: 'f0.txt', kind: 'attachment', streamId: '4 0', subset: false }]);
    expect(index.has('1 0')).toBe(false);
  });
});

const record = (id: string, entries: [string, PdfValue][], stream = false): PdfObjectRecord => {
  return {
    generation: 0,
    id,
    kind: 'Dictionary',
    label: id,
    objectNumber: Number(id.split(' ')[0]),
    provenance: { reason: 'test', type: 'unknown' },
    referencedBy: [],
    references: [],
    source: '',
    ...(stream ? { stream: { filters: [], length: 0 } } : {}),
    value: {
      entries: entries.map(([key, value]) => {
        return { key, value };
      }),
      text: '<<>>',
      type: stream ? 'stream' : 'dictionary',
    },
    warnings: [],
  };
};

/** An object holding a file specification that names stream 2 0. */
const fileSpecification = (id: string, filename: string) => {
  return record(id, [
    ['F', { text: `(${filename})`, type: 'string', value: filename }],
    ['EF', { entries: [{ key: 'F', value: { ref: '2 0', text: '2 0 R', type: 'reference' } }], text: '<<>>', type: 'dictionary' }],
  ]);
};

/** Stream 2 0 and `count` file specifications, from 10 0 up, that each name it under a different filename. */
const sharedStream = (count: number) => {
  const objects = new Map([['2 0', record('2 0', [], true)]]);

  for (let index = 0; index < count; index++) {
    const id = `${10 + index} 0`;

    objects.set(id, fileSpecification(id, `copy-${index}.txt`));
  }

  return objects;
};

/** The rows of one file specification, at 10 0, that names stream 2 0 under `filename`. */
const scanned = (filename: string) => {
  const objects = new Map([
    ['2 0', record('2 0', [], true)],
    ['10 0', fileSpecification('10 0', filename)],
  ]);

  return attachmentScan(objects).downloads.get('10 0');
};

const rowCount = (downloads: Map<string, unknown[]>) => {
  let rows = 0;

  for (const list of downloads.values()) {
    rows += list.length;
  }

  return rows;
};

describe('stored attachment names', () => {
  it('keeps the stored name of an attachment whose download name was cleaned', () => {
    expect(scanned('CON.txt')).toEqual([
      { filename: 'CON_.txt', kind: 'attachment', storedName: 'CON.txt', streamId: '2 0', subset: false },
    ]);
    expect(scanned('report   final.txt')?.[0].storedName).toBe('report   final.txt');
    expect(scanned('../docs/report.txt')?.[0]).toMatchObject({ filename: 'report.txt', storedName: '../docs/report.txt' });
  });

  it('leaves the stored name out when cleaning changed nothing or there was no name', () => {
    expect(scanned('report.txt')?.[0]).not.toHaveProperty('storedName');
    expect(scanned('')?.[0]).toEqual({ filename: 'attachment-2-0.bin', kind: 'attachment', streamId: '2 0', subset: false });
  });

  it('keeps one code point past the shown length of a long stored name', () => {
    const storedName = scanned(`${'\u{1f600}'.repeat(MAX_STORED_NAME_LENGTH)}.txt`)?.[0].storedName ?? '';

    // Each emoji is two UTF-16 units.
    expect(storedName).toBe('\u{1f600}'.repeat(MAX_STORED_NAME_LENGTH / 2 + 1));
    expect(visibleStoredName(storedName)).toBe(`${'\u{1f600}'.repeat(MAX_STORED_NAME_LENGTH / 2)}…`);
    expect(visibleStoredName('a'.repeat(MAX_STORED_NAME_LENGTH))).toBe('a'.repeat(MAX_STORED_NAME_LENGTH));
  });

  it('shows a stored name that cleaning changed on a row that a clean stored name reached first', () => {
    const objects = new Map([
      ['2 0', record('2 0', [], true)],
      ['10 0', fileSpecification('10 0', 'invoice.pdf')],
      ['11 0', fileSpecification('11 0', 'invoice.pdf ')],
    ]);
    const scan = attachmentScan(objects);

    expect(scan.downloads.get('2 0')).toEqual([
      { filename: 'invoice.pdf', kind: 'attachment', storedName: 'invoice.pdf ', streamId: '2 0', subset: false },
    ]);
    // The first file specification's own row keeps its stored name, which needed no cleaning.
    expect(scan.downloads.get('10 0')?.[0]).not.toHaveProperty('storedName');
    expect(scan.downloads.get('11 0')?.[0].storedName).toBe('invoice.pdf ');
  });

  it('shows a stored name so it never looks like its cleaned copy', () => {
    const hidden = /[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\p{Zl}\p{Zp}\p{Cs}\u2800]|(?! )\s/u;
    const names = [
      'CON.txt',
      'report\u202etxt.exe',
      'in\u200bvoice.pdf',
      'invoice\u00a0.pdf',
      'invoice\u3000\u2007.pdf',
      'invoice\t.pdf',
      'invoice\u3164.pdf',
      'invoice\u2800.pdf',
      'in\ufe0fvoice.pdf',
      'in\u200dvoice.pdf',
      'invoice\ud800.pdf',
      'invoice\u{e0080}.pdf',
      'invoice.pdf   .exe',
      ' invoice.pdf.',
    ];

    for (const name of names) {
      const shown = visibleStoredName(name);

      expect(downloadFilename(name, 'fallback.bin')).not.toBe(name);
      expect(shown).not.toBe(downloadFilename(name, 'fallback.bin'));
      expect(shown).not.toMatch(hidden);
    }

    expect(visibleStoredName('report\u202etxt.exe')).toBe('report⟨U+202E⟩txt.exe');
    expect(visibleStoredName('invoice\u{e0080}.pdf')).toBe('invoice⟨U+E0080⟩.pdf');
    expect(visibleStoredName('invoice.pdf   .exe')).toBe('invoice.pdf   .exe');
  });
});

describe('download index limits', () => {
  it('lists one stream under 25,000 filenames in linear time', async () => {
    const count = 25_000;

    // A duplicate check that scans the stream's list makes this quadratic.
    expect(await growth(count, sharedStream, attachmentScan)).toBeLessThan(LINEAR_GROWTH);

    const scan = attachmentScan(sharedStream(count));

    expect(scan.downloads.get('2 0')).toHaveLength(count);
    expect(scan.downloads.get(`${10 + count - 1} 0`)).toEqual([
      { filename: `copy-${count - 1}.txt`, kind: 'attachment', streamId: '2 0', subset: false },
    ]);
    expect(scan.truncated).toBe(false);
  });

  it('stops at the row limit and says the list was cut', () => {
    const objects = sharedStream(MAX_DOWNLOAD_ENTRIES);
    const font = '9000000 0';

    // A font after the limit is left out too.
    objects.set(font, record(font, [['FontFile2', { ref: '2 0', text: '2 0 R', type: 'reference' }]]));
    const scan = attachmentScan(objects);

    expect(rowCount(scan.downloads)).toBe(MAX_DOWNLOAD_ENTRIES);
    expect(scan.downloads.has(font)).toBe(false);
    expect(scan.truncated).toBe(true);
  });

  it('keeps one row per filename, however many times an object names it', () => {
    const objects = sharedStream(1);
    const spec = objects.get('10 0')!.value;

    objects.set('3 0', record('3 0', [['AF', { items: Array(MAX_DOWNLOAD_ENTRIES).fill(spec), text: '[]', type: 'array' }]]));
    const scan = attachmentScan(objects);

    expect(scan.downloads.get('3 0')).toEqual([{ filename: 'copy-0.txt', kind: 'attachment', streamId: '2 0', subset: false }]);
    expect(scan.downloads.get('2 0')).toHaveLength(1);
    expect(scan.truncated).toBe(false);
  });

  it('lists a typed stream that no file specification names only while the index has room', () => {
    // The row limit test above reaches the real limit.
    downloadLimit.rows = 100;
    // Two rows short of the limit, as each file specification adds two.
    const objects = sharedStream(49);

    objects.set('3 0', record('3 0', [['Type', { text: '/EmbeddedFile', type: 'name', value: 'EmbeddedFile' }]], true));
    const below = attachmentScan(objects);

    expect(below.downloads.get('3 0')).toHaveLength(1);
    expect(below.truncated).toBe(false);

    // One more file specification fills the index before the typed stream is listed.
    objects.set('4 0', fileSpecification('4 0', 'extra.txt'));
    const at = attachmentScan(objects);

    expect(at.downloads.has('3 0')).toBe(false);
    expect(at.truncated).toBe(true);
  });
});
