import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import {
  ENCRYPT_TRAILER,
  ENCRYPT_TRAILER_256,
  ENCRYPT_TRAILER_RC4,
  PASSWORD_TRAILER,
  PASSWORD_TRAILER_256,
  PASSWORD_TRAILER_RC4,
  PLAIN_STRINGS_TRAILER,
  encryptBody,
} from '../scripts/fixtures/encrypt-fixture.mjs';
import { PdfInspector } from '../src/lib/pdf/inspector';
import { documentIssues } from '../src/lib/pdf/issues';

interface Section {
  /** Puts a section with the trailer before the objects, and one that lists them after with these keys, as in a linearised file. */
  linearised?: string;
  /** Object bodies by number. Null frees the object. */
  objects?: Record<number, string | null>;
  /** The trailer's /Root and /Info, unless it leaves them out. */
  root?: string;
  /** The keys of an /XRefStm stream's dictionary. */
  stream?: string;
  trailer?: string;
}

const TITLE = 'Quarterly figures';
const LEFT_OUT = 'Newest part leaves out encryption settings';
const BROKEN_SETTINGS = '/Encrypt << /Filter /Standard >>';

/** The /Encrypt dictionary and the /ID array in one of the fixtures' trailers. */
const settingsIn = (trailer: string) => {
  const [, dictionary, id] = /^\/Encrypt (<<.*>>) \/ID (\[.*\])$/.exec(trailer)!;

  return { dictionary, encrypt: `/Encrypt ${dictionary}`, id: `/ID ${id}` };
};

const { dictionary, encrypt, id: ID } = settingsIn(ENCRYPT_TRAILER);
const OTHER_ID = ID.replaceAll('01234567', '99999999');

const contents = (text: string) => {
  return `<< /Length ${text.length} >>\nstream\n${text}\nendstream`;
};

const objectsFor = (options: { algorithm?: string; password?: boolean } = {}): Record<number, string> => {
  return {
    1: '<< /Type /Catalog /Pages 2 0 R >>',
    2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 5 0 R >>',
    5: encryptBody(5, 0, contents('(Hello) Tj'), options),
    8: encryptBody(8, 0, `<< /Title (${TITLE}) >>`, options),
  };
};

const OBJECTS = objectsFor();

const xrefStream = (keys: string) => {
  const data = '000000000000>';

  return `<< /Type /XRef /Size 60 /W [1 4 1] /Index [0 1] /Filter /ASCIIHexDecode ${keys} /Length ${data.length} >>\nstream\n${data}\nendstream`;
};

const link = (key: string, offset: number | undefined) => {
  return offset === undefined ? '' : `/${key} ${offset}`;
};

/** The sections, oldest first, each saved after the one before it. A broken file is read by scanning. */
const build = (sections: Section[], broken = false) => {
  let text = '%PDF-1.7\n';
  let previous: number | undefined;

  const add = (id: number, body: string) => {
    const offset = text.length;

    text += `${id} 0 obj\n${body}\nendobj\n`;

    return offset;
  };

  sections.forEach(({ linearised, objects = {}, root = '/Root 1 0 R /Info 8 0 R', stream, trailer = '' }, index) => {
    const first = text.length;

    if (linearised !== undefined) {
      text += `xref\n0 1\n0000000000 65535 f \ntrailer\n<< /Size 60 /Root 1 0 R /Info 8 0 R /Prev LISTED_AT_ ${trailer} >>\nstartxref\n0\n%%EOF\n`;
    }

    const rows = Object.entries(objects).map(([id, body]) => {
      const offset = body === null ? 0 : add(Number(id), body);

      return `${id} 1\n${String(offset).padStart(10, '0')} ${body === null ? '00001 f' : '00000 n'} \n`;
    });
    const xrefStm = stream === undefined ? undefined : add(40 + index, xrefStream(stream));
    const links = `${link('Prev', previous)} ${link('XRefStm', xrefStm)}`;

    const keys = linearised ?? `${root} ${links} ${trailer}`;

    text = text.replace('LISTED_AT_', String(text.length).padStart(10, '0'));
    previous = linearised === undefined ? text.length : first;
    text += `xref\n0 1\n0000000000 65535 f \n${rows.join('')}trailer\n<< /Size 60 ${keys} >>\n`;
    text += `startxref\n${broken ? 99_999_999 : previous}\n%%EOF\n`;
  });

  return new Uint8Array(Buffer.from(text, 'latin1'));
};

const inspect = async (sections: Section[], { broken = false, password }: { broken?: boolean; password?: string } = {}) => {
  const inspector = new PdfInspector();
  const document = await inspector.open(build(sections, broken), 'update.pdf', password);

  expect(document.recovered).toBe(broken);

  return {
    document,
    inspector,
    issues: documentIssues(document).filter(({ title }) => {
      return title === LEFT_OUT;
    }),
  };
};

/** How the file opens: locked, as not encrypted, or decrypted with the right settings. */
const opensAs = async (sections: Section[], broken = false) => {
  const { document, issues } = await inspect(sections, { broken });
  const state = document.locked ? 'locked' : document.encrypted ? 'decrypted' : 'plain';

  if (state === 'decrypted') {
    expect(document.details?.details).toEqual([{ key: 'Title', text: TITLE }]);
  }

  return [
    state,
    ...issues.map(({ title }) => {
      return title;
    }),
  ];
};

const UPDATE: Section = { objects: { 9: '<< >>' } };
const OLD: Section = { objects: OBJECTS, trailer: `${encrypt} ${ID}` };

/** What PDFium does with each of these files, except where a test says otherwise. */
describe('an update without /Encrypt in its trailer', () => {
  describe.each([
    ['RC4-128', ENCRYPT_TRAILER_RC4, PASSWORD_TRAILER_RC4],
    ['AES-128', ENCRYPT_TRAILER, PASSWORD_TRAILER],
    ['AES-256', ENCRYPT_TRAILER_256, PASSWORD_TRAILER_256],
  ])('in a %s file', (algorithm, open, locked) => {
    it.each([false, true])('is decrypted with the settings of an older trailer (rebuilt: %s)', async (broken) => {
      const { document, inspector, issues } = await inspect([{ objects: objectsFor({ algorithm }), trailer: open }, UPDATE, UPDATE], {
        broken,
      });

      expect(document).toMatchObject({ encrypted: true, locked: false });
      expect(document.details).toMatchObject({ details: [{ key: 'Title', text: TITLE }] });
      expect(inspector.readStream('5 0', 'decoded').text).toBe('(Hello) Tj');
      expect(issues).toMatchObject([{ severity: 'warning', title: LEFT_OUT }]);
    });

    it.each([false, true])('asks for the password and shows nothing before it (rebuilt: %s)', async (broken) => {
      const sections = [{ objects: objectsFor({ algorithm, password: true }), trailer: locked }, UPDATE];
      const { document, inspector, issues } = await inspect(sections, { broken });

      expect(document).toMatchObject({
        details: { details: [], problem: 'locked' },
        encrypted: true,
        locked: true,
        objects: [],
        pages: [],
      });
      expect(document.encryptionError).toBeUndefined();
      expect(inspector.readStream('5 0', 'raw').error).toBeDefined();
      expect(issues).toMatchObject([{ title: LEFT_OUT }]);

      const unlocked = await inspect(sections, { broken, password: 'secret' });

      expect(unlocked.document).toMatchObject({ details: { details: [{ text: TITLE }] }, encrypted: true, locked: false });
      expect(unlocked.inspector.readStream('5 0', 'decoded').text).toBe('(Hello) Tj');
    });
  });

  it('opens a file saved by pypdf with its password', async () => {
    const bytes = new Uint8Array(readFileSync('tests/fixtures/encryption/AES-128-password-updated.pdf'));

    expect(await new PdfInspector().open(bytes)).toMatchObject({ encrypted: true, locked: true, objects: [], recovered: false });

    const document = await new PdfInspector().open(bytes, 'updated.pdf', 'secret');

    expect(document).toMatchObject({ encrypted: true, locked: false, recovered: false });
    expect(document.details?.details).toContainEqual({ key: 'Title', text: 'Encrypted fixture title' });
    expect(document.pages).toHaveLength(1);
  });

  it('decrypts what the update stored unencrypted too, so the page loses its text', async () => {
    const plain = contents('(Saved without encryption) Tj');
    const { document, inspector, issues } = await inspect([OLD, { objects: { 5: plain } }]);

    expect(document.pages).toEqual(['3 0']);
    expect(inspector.readStream('5 0', 'decoded').text).not.toContain('Saved');
    expect(inspector.readStream('5 0', 'raw').text).toContain('Saved without encryption');
    expect(issues[0].evidence).toMatch(/^Encryption settings: .+ at offset \d+\. .+ may be unreadable\.$/);
  });

  it.each([false, true])('says which details may be garbled (rebuilt: %s)', async (broken) => {
    const detailsOf = async (sections: Section[]) => {
      return (await inspect(sections, { broken })).document.details;
    };

    const title = { 4: encryptBody(4, 0, `(${TITLE})`), 8: '<< /Title 4 0 R >>' };
    const separate = { ...OLD, objects: { ...OBJECTS, ...title } };

    expect(await detailsOf([OLD, UPDATE])).not.toHaveProperty('mayBeGarbled');
    expect(await detailsOf([OLD, { objects: { 8: '<< /Title (Saved without encryption) >>' } }])).toHaveProperty('mayBeGarbled', true);
    expect(await detailsOf([separate, UPDATE])).toEqual({ details: [{ id: '4 0', key: 'Title', text: TITLE }], id: '8 0' });
    expect(await detailsOf([separate, { objects: { 4: '(Saved without encryption)' } }])).toHaveProperty('mayBeGarbled', true);

    const withStream = { 8: '<< /Title (Plain) >>', 9: contents('(A stream saved after it) Tj') };

    expect(await detailsOf([OLD, { objects: withStream }])).toHaveProperty('mayBeGarbled', true);

    // The value isn't a dictionary once it's decrypted, or never was.
    expect(await detailsOf([OLD, { objects: { 8: '(Saved without encryption)' } }])).toMatchObject({
      mayBeGarbled: true,
      problem: { found: 'string' },
    });

    // Not decrypted, or with settings that leave strings alone.
    const plainTitle: Section = { objects: { 8: '<< /Title (Plain) >>' } };

    expect(await detailsOf([{ ...OLD, trailer: '/Encrypt null' }, plainTitle])).toEqual({
      details: [{ key: 'Title', text: 'Plain' }],
      id: '8 0',
    });
    expect(await detailsOf([{ ...OLD, trailer: PLAIN_STRINGS_TRAILER }, plainTitle])).toEqual({
      details: [{ key: 'Title', text: 'Plain' }],
      id: '8 0',
    });

    // The trailer with /Encrypt comes before the objects.
    const linearised: Section = { ...OLD, linearised: '' };

    expect(await detailsOf([linearised, UPDATE])).toEqual({ details: [{ key: 'Title', text: TITLE }], id: '8 0' });
    expect(await detailsOf([linearised, { objects: { 8: '<< /Title (Plain) >>' } }])).toHaveProperty('mayBeGarbled', true);
  });

  it('shows an encryption dictionary that an older trailer names as stored', async () => {
    const { document } = await inspect([{ objects: { ...OBJECTS, 20: dictionary }, trailer: `/Encrypt 20 0 R ${ID}` }, UPDATE]);
    const record = document.objects.find(({ id }) => {
      return id === '20 0';
    });

    expect(JSON.stringify(record?.value)).toContain('StdCF');
    expect(record?.warnings).toEqual([]);
  });
});

describe('the /Encrypt that decides', () => {
  const reference: Section = { objects: { ...OBJECTS, 20: dictionary }, trailer: `/Encrypt 20 0 R ${ID}` };

  const nullIn = (section: Section): Section => {
    return { ...section, trailer: `/Encrypt null ${ID}` };
  };

  it.each<[string, Section[], string[]]>([
    ['the only one, in the newest trailer', [{ objects: OBJECTS }, { ...UPDATE, trailer: `${encrypt} ${ID}` }], ['decrypted']],
    ['a null one alone', [nullIn({ objects: OBJECTS })], ['plain']],
    ['a null one in an older trailer', [nullIn({ objects: OBJECTS }), UPDATE], ['plain']],
    ['a null one in every trailer', [nullIn({ objects: OBJECTS }), nullIn(UPDATE)], ['plain']],
    ['a null one with a longer name beside it', [nullIn({ objects: { ...OBJECTS, 9: '<< /EncryptMetadata true >>' } })], ['plain']],
    // PDFium takes these as not encrypted.
    ['a null one over older settings', [OLD, nullIn(UPDATE)], ['locked']],
    ['a null one over older settings, before another update', [OLD, nullIn(UPDATE), UPDATE], ['locked']],
    ['a null one over settings with an escaped key', [{ ...OLD, trailer: OLD.trailer?.replace('/E', '/#45') }, nullIn(UPDATE)], ['locked']],
    // PDFium takes these two bytes as whitespace.
    ...['\x80', '\xFF'].map((byte): [string, Section[], string[]] => {
      const old = { ...OLD, trailer: OLD.trailer?.replace('/Encrypt', `/Encrypt${byte}`) };

      return [`a null one over settings after byte ${byte.charCodeAt(0)}`, [old, nullIn(UPDATE)], ['locked']];
    }),
    ['a null one over a longer word', [{ ...OLD, trailer: '/Encrypt nullx 20 0 R' }, nullIn(UPDATE)], ['locked']],
    ['settings that open nothing, over older ones', [OLD, { ...UPDATE, trailer: BROKEN_SETTINGS }], ['locked']],
    ['a dictionary the update replaced', [reference, { objects: { 20: '<< /Filter /Standard >>' } }], ['locked']],
  ])('is %s', async (_, sections, expected) => {
    expect(await opensAs(sections)).toEqual(expected);
    expect(await opensAs(sections, true)).toEqual(expected);
  });

  it.each<[string, Section[]]>([
    ['a null object', [{ objects: { ...OBJECTS, 20: 'null' }, trailer: '/Encrypt 20 0 R' }]],
    ['no object', [OLD, { ...UPDATE, trailer: '/Encrypt 55 0 R' }]],
    ['no object, in an older trailer', [{ objects: OBJECTS, trailer: '/Encrypt 55 0 R' }, UPDATE]],
    ['another reference', [{ objects: { ...OBJECTS, 20: '21 0 R', 21: dictionary }, trailer: '/Encrypt 20 0 R' }]],
    ['a stream', [{ objects: { ...OBJECTS, 20: contents('') }, trailer: '/Encrypt 20 0 R' }, UPDATE]],
    ['a dictionary the update freed', [reference, { objects: { 20: null } }]],
    ['a dictionary the update replaced with null', [reference, { objects: { 20: 'null' } }]],
  ])('keeps the file locked when it leads to %s', async (_, sections) => {
    expect(await opensAs(sections)).toEqual(['locked']);
  });

  describe('in a damaged file with a password', () => {
    const { dictionary: withPassword, id } = settingsIn(PASSWORD_TRAILER);
    const trailer = `/Encrypt 20 0 R ${id}`;
    const old: Section = { objects: { ...objectsFor({ password: true }), 20: withPassword }, trailer };

    const misplaced: Section = {
      objects: { ...objectsFor({ password: true }), 21: withPassword.replace('/Standard', '/#53tandard') },
      trailer,
    };

    const open = (sections: Section[], change: (text: string) => string, broken = false) => {
      const text = change(Buffer.from(build(sections, broken)).toString('latin1'));

      return new PdfInspector().open(new Uint8Array(Buffer.from(text, 'latin1')));
    };

    it.each<[string, Section[], (text: string) => string, boolean?]>([
      [
        'the update that names the settings has no /Prev',
        [old, { objects: { 1: OBJECTS[1] }, trailer }],
        (text) => {
          return text.replace(/\/Prev \d+/, '');
        },
      ],
      [
        'the newest entry for the settings has a lower generation',
        [old, { objects: { 20: 'null' }, trailer }],
        (text) => {
          return text.replace('\n20 0 obj', '\n20 1 obj').replace(/(?<=\n20 1\n\d{10} )00000/, '00001');
        },
      ],
      [
        'a scan finds no trailer that names the settings',
        [old, { ...UPDATE, trailer }],
        (text) => {
          return text.replace('endstream', 'endstreax').replace('\nxref', '\nxrex');
        },
      ],
      [
        'the settings are under another object number',
        [misplaced],
        (text) => {
          return text;
        },
        true,
      ],
      [
        'a null replaces settings under another object number',
        [misplaced, { ...UPDATE, trailer: '/Encrypt null' }],
        (text) => {
          return text;
        },
        true,
      ],
      [
        'it has a null over older settings and has lost its last bytes',
        [old, { ...UPDATE, trailer: '/Encrypt null' }],
        (text) => {
          return text.slice(0, -6);
        },
      ],
    ])('stays locked when %s', async (_, sections, change, broken) => {
      expect(await open(sections, change, broken)).toMatchObject({ encrypted: true, locked: true, objects: [] });
    });
  });

  it('comes from a complete trailer before one that is cut off', async () => {
    const [linearised, update]: Section[] = [
      { ...OLD, linearised: `/Root 1 0 R ${encrypt} ${ID}` },
      { ...UPDATE, trailer: `${encrypt} ${ID}` },
    ];

    for (const sections of [[linearised], [OLD, update]]) {
      const text = Buffer.from(build(sections, true)).toString('latin1');
      const cut = text.slice(0, text.lastIndexOf('/ID [<') + 20);
      const document = await new PdfInspector().open(new Uint8Array(Buffer.from(cut, 'latin1')));

      expect(document).toMatchObject({ details: { details: [{ text: TITLE }] }, encrypted: true, locked: false, recovered: true });
      // The trailer that is cut off may have had /Encrypt.
      expect(document.warnings.join()).not.toContain('Encryption settings:');
    }
  });

  it('shows nothing when a reference leads to a dictionary the inspector cannot read', async () => {
    // PDFium ignores a free entry with generation 0, so it still has the dictionary.
    const freed = Buffer.from(build([reference, { objects: { 20: null } }]))
      .toString('latin1')
      .replace('0000000000 00001 f', '0000000000 00000 f');
    const document = await new PdfInspector().open(new Uint8Array(Buffer.from(freed, 'latin1')));

    expect(document).toMatchObject({ encrypted: true, locked: true, objects: [] });
    expect(document.encryptionError).toBeDefined();
  });

  it.each<[string, Section[], string[]]>([
    ['of a newer section', [{ objects: OBJECTS }, { ...UPDATE, stream: `${encrypt} ${ID}` }], ['decrypted', LEFT_OUT]],
    ['but not of the oldest section', [{ objects: OBJECTS, stream: `${encrypt} ${ID}` }, UPDATE], ['plain']],
    ['but not when a trailer has one', [OLD, { ...UPDATE, stream: '/Encrypt null' }], ['decrypted', LEFT_OUT]],
    [
      'and the older of two',
      [{ objects: OBJECTS }, { ...UPDATE, stream: `${encrypt} ${ID}` }, { ...UPDATE, stream: BROKEN_SETTINGS }],
      ['decrypted', LEFT_OUT],
    ],
  ])('can be in an /XRefStm stream %s', async (_, sections, expected) => {
    expect(await opensAs(sections)).toEqual(expected);
  });

  it('can be in an /XRefStm stream without making the check of the page tree less certain', async () => {
    const objects = { ...OBJECTS, 2: '<< /Type /Pages /Kids [3 0 R 30 0 R] /Count 2 >>' };
    const pageTree = async (stream: string, trailer: string) => {
      const { document } = await inspect([{ objects }, { ...UPDATE, stream, trailer }]);

      return document.warnings.filter((warning) => {
        return warning.includes('30 0 is missing');
      });
    };

    const settings = `${encrypt} ${ID}`;
    const [warning, ...others] = await pageTree(settings, '');

    expect(warning).toContain("so PDFium can't load page 2");
    expect(others).toEqual([]);
    expect(await pageTree('', settings)).toEqual([warning]);
  });

  it('comes with the /ID of the newest trailer that has one', async () => {
    const [old] = [{ objects: OBJECTS, trailer: encrypt }];

    expect(await opensAs([old, { ...UPDATE, trailer: ID }])).toEqual(['decrypted', LEFT_OUT]);
    expect(
      await opensAs([
        { ...old, trailer: `${encrypt} ${OTHER_ID}` },
        { ...UPDATE, trailer: ID },
      ])
    ).toEqual(['decrypted', LEFT_OUT]);
    expect(await opensAs([OLD, { ...UPDATE, trailer: OTHER_ID }])).toEqual(['locked', LEFT_OUT]);
    expect(await opensAs([OLD, { ...UPDATE, trailer: '/ID null' }])).toEqual(['locked']);
    expect(await opensAs([{ objects: { ...OBJECTS, 22: ID.slice(4) }, trailer: `${encrypt} /ID 22 0 R` }, UPDATE])).toEqual([
      'decrypted',
      LEFT_OUT,
    ]);
  });

  it('leaves an /ID that is an object as stored', async () => {
    const objects = { ...objectsFor({ algorithm: 'AES-256' }), 22: ID.slice(4) };
    const files = [
      await inspect([{ objects: { ...OBJECTS, 22: ID.slice(4) }, trailer: `${encrypt} /ID 22 0 R` }]),
      await inspect([{ objects, trailer: `${settingsIn(ENCRYPT_TRAILER_256).encrypt} /ID 22 0 R` }], { broken: true }),
    ];

    for (const { document } of files) {
      const record = document.objects.find(({ id }) => {
        return id === '22 0';
      });

      expect(JSON.stringify(record?.value)).toContain('0123456789abcdef');
      expect(record?.warnings).toEqual([]);
    }
  });

  it('is found by a scan when the cross-references do not lead to it', async () => {
    const row = (text: string, number: number) => {
      return String(text.indexOf(`\n${number} 0 obj`) + 1).padStart(10, '0');
    };

    const damaged = async (sections: Section[], damage: (text: string) => string) => {
      const text = damage(Buffer.from(build(sections)).toString('latin1'));

      return new PdfInspector().open(new Uint8Array(Buffer.from(text, 'latin1')));
    };

    const opened = {
      details: { details: [{ text: TITLE }] },
      encrypted: true,
      locked: false,
      pages: ['3 0'],
      recovered: true,
    };

    for (const updates of [[], [UPDATE]]) {
      const document = await damaged([reference, ...updates], (text) => {
        return text.replace(row(text, 20), String(Number(row(text, 20)) + 5).padStart(10, '0'));
      });

      expect(document).toMatchObject(opened);
    }

    // The offset leads to a run of digits.
    const digits: Section = { ...reference, objects: { ...reference.objects, 9: contents('1'.repeat(300_000)) } };

    expect(
      await damaged([digits], (text) => {
        return text.replace(row(text, 20), String(text.indexOf('1111')).padStart(10, '0'));
      })
    ).toMatchObject(opened);
  });

  describe('once PDFium has to scan the file', () => {
    // PDFium scans a file without pages.
    const objects = { ...OBJECTS, 2: '<< /Type /Pages /Kids [] /Count 0 >>', 22: ID.slice(4) };

    const reported = async (sections: Section[]) => {
      const text = Buffer.from(build(sections)).toString('latin1');
      // Another copy that only a scan finds.
      const copied = text.replace(/startxref(?=\n\d+\n%%EOF\n$)/, '22 0 obj\n[<ff> <ff>]\nendobj\nstartxref');

      return JSON.stringify(documentIssues(await new PdfInspector().open(new Uint8Array(Buffer.from(copied, 'latin1')))));
    };

    it('needs an /ID in the trailer itself', async () => {
      expect(await reported([{ objects, trailer: `${encrypt} ${ID}` }])).toContain('and opens the file without pages');
      expect(await reported([{ objects, trailer: `${encrypt} /ID 22 0 R` }])).not.toContain('and opens the file without pages');
    });

    it('may come with the /ID of an /XRefStm stream', async () => {
      const old: Section = { objects, trailer: `${encrypt} ${ID}` };

      expect(await reported([old, { ...UPDATE, stream: '' }])).toContain('and opens the file without pages');
      expect(await reported([old, { ...UPDATE, stream: OTHER_ID }])).not.toContain('and opens the file without pages');
      // The identifier doesn't matter in a file that isn't encrypted.
      expect(await reported([{ objects }, { ...UPDATE, stream: OTHER_ID }])).toContain('and opens the file without pages');
    });
  });

  it('is in the same version when only the last trailer of a linearised file has it', async () => {
    expect(await opensAs([{ linearised: `${encrypt} ${ID}`, objects: OBJECTS }])).toEqual(['decrypted']);
  });

  it.each<[string, (text: string) => string]>([
    [
      'leads past the end',
      (text) => {
        return text.replace(/\/Prev \d{10}/, '/Prev 0000099999');
      },
    ],
    [
      'counts from a header with bytes before it',
      (text) => {
        return `${' '.repeat(100)}${text}`;
      },
    ],
  ])('is in the same version when the /Prev of a linearised file %s', async (_, change) => {
    const text = change(
      Buffer.from(build([{ ...OLD, linearised: '', objects: { ...OBJECTS, 9: contents('0 g') } }], true)).toString('latin1')
    );
    const document = await new PdfInspector().open(new Uint8Array(Buffer.from(text, 'latin1')));

    expect(document.details).toEqual({ details: [{ key: 'Title', text: TITLE }], id: '8 0' });
    expect(document.warnings.join()).not.toContain('Encryption settings:');
  });

  it.each<[string, Section[], string[]]>([
    ['a linearised file whose last trailer has a /Root', [{ ...OLD, linearised: '/Root 1 0 R' }], ['decrypted']],
    ['an update to one', [{ ...OLD, linearised: '/Root 1 0 R' }, UPDATE], ['decrypted', LEFT_OUT]],
    [
      'a file whose last trailer has only /Encrypt',
      [{ objects: OBJECTS }, { ...UPDATE, root: '', trailer: `${encrypt} ${ID}` }],
      ['decrypted'],
    ],
    ['a file whose last trailer has neither /Encrypt nor /Root', [OLD, { ...UPDATE, root: '' }], ['decrypted', LEFT_OUT]],
  ])('is found by a scan in %s', async (_, sections, expected) => {
    expect(await opensAs(sections, true)).toEqual(expected);
  });

  describe.each([
    ['newest', []],
    ['older', [UPDATE]],
  ])('in the %s trailer', (_, updates) => {
    it.each([
      ['a dictionary with a stray token', dictionary.replace('/V ', '] /V ')],
      ['a dictionary that never ends', dictionary.slice(0, -2)],
    ])('locks the file when it leads to %s', async (_name, body) => {
      const sections = [{ objects: { ...OBJECTS, 20: body }, trailer: `/Encrypt 20 0 R ${ID}` }, ...updates];

      for (const broken of [false, true]) {
        const document = await new PdfInspector().open(build(sections, broken));

        expect(document).toMatchObject({ encrypted: true, locked: true, objects: [] });
        expect(document.encryptionError).toBeDefined();
      }
    });
  });

  it('needs no /ID in an AES-256 file', async () => {
    const trailer = settingsIn(ENCRYPT_TRAILER_256).encrypt;

    expect(await opensAs([{ objects: objectsFor({ algorithm: 'AES-256' }), trailer }, UPDATE])).toEqual(['decrypted', LEFT_OUT]);

    // A scan has to decrypt the object stream to find the catalogue.
    const { 1: catalogue, 2: pages, ...others } = objectsFor({ algorithm: 'AES-256' });
    const header = `1 0 2 ${catalogue.length + 1} `;
    const data = `${header}${catalogue} ${pages}`;
    const packed = `<< /Type /ObjStm /N 2 /First ${header.length} /Length ${data.length} >>\nstream\n${data}\nendstream`;
    const objects = { ...others, 10: encryptBody(10, 0, packed, { algorithm: 'AES-256' }) };
    const { document } = await inspect([{ objects, trailer }], { broken: true });

    expect(document).toMatchObject({ encrypted: true, locked: false, pages: ['3 0'] });
  });
});
