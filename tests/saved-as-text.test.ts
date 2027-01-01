import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// @ts-expect-error local JavaScript fixtures have no declarations
import { classicPdf } from '../scripts/fixtures/pdf-fixtures.mjs';
import { PdfInspector } from '../src/lib/pdf/inspector';
import { documentIssues, issueGroups, leadingIssue } from '../src/lib/pdf/issues';
import { isBase64Pdf, savedAsText } from '../src/lib/pdf/saved-as-text';

const samples = new URL('../public/samples/', import.meta.url);
const NAMES = readdirSync(samples).filter((name) => {
  return name.endsWith('.pdf');
});
const TITLE = 'This file looks as if it was saved as text';

const sample = (name: string) => {
  return readFileSync(new URL(name, samples));
};

/** What a script that reads a file as UTF-8 and writes the string leaves. */
const throughText = (bytes: Buffer) => {
  return new Uint8Array(Buffer.from(bytes.toString('utf8'), 'utf8'));
};

const utf8 = (text: string) => {
  return new Uint8Array(Buffer.from(text, 'utf8'));
};

const stream = (dictionary: string, data: string) => {
  return utf8(`%PDF-1.7\n4 0 obj\n<< ${dictionary} >>\nstream\n${data}\nendstream\nendobj\n`);
};

describe('savedAsText', () => {
  it.each(NAMES)('says nothing about %s', (name) => {
    expect(savedAsText(new Uint8Array(sample(name)))).toBeUndefined();
  });

  it.each(['/Filter /FlateDecode', '/Filter [/DCTDecode]', '/Length1 900', '/Subtype /Image', '/Type /XRef'])(
    'notices replaced bytes in a stream with %s, and gives the offset of the first',
    (dictionary) => {
      const bytes = stream(dictionary, 'x\ufffd\ufffdy');

      expect(savedAsText(bytes)).toContain(`The first is at offset ${Buffer.from(bytes).indexOf('\ufffd')}.`);
    }
  );

  it('finds the stream when a space follows its keyword, or a title ends in the same letters', () => {
    const objects = '3 0 obj\n<< /Title (up\nupstream\n) >>\nendobj\n4 0 obj\n<< /Filter /FlateDecode >>\nstream \nx\ufffd\nendstream\n';

    expect(savedAsText(utf8(objects))).toBeDefined();
  });

  it('notices them past the first megabyte, and when the last character is cut off', () => {
    const bytes = stream('/Filter /FlateDecode', `${'é'.repeat(1024 * 1024)}\ufffd`);

    expect(savedAsText(bytes)).toBeDefined();
    expect(savedAsText(new Uint8Array([...stream('/Length1 9', 'x\ufffd'), 0xef, 0xbf]))).toBeDefined();
  });

  it.each(['/Type /Metadata /Subtype /XML', '/Type /EmbeddedFile', '/Length 40'])(
    'says nothing about them in a stream with %s, which can hold text',
    (dictionary) => {
      expect(savedAsText(stream(dictionary, 'x\ufffd\ufffd\ufffd'))).toBeUndefined();
    }
  );

  it('says nothing about a file with any other byte that is not valid UTF-8', () => {
    expect(savedAsText(new Uint8Array([...stream('/Filter /FlateDecode', '\ufffd'), 0xe2, 0xe3]))).toBeUndefined();
  });
});

describe('isBase64Pdf', () => {
  const base64 = sample('minimal.pdf').toString('base64');

  it.each([
    ['plain', base64],
    ['with line breaks', base64.replaceAll(/.{76}/g, '$&\r\n')],
    ['after spaces', `\n  \t${base64}`],
    ['after a byte order mark', `\ufeff${base64}`],
    ['as an address', `data:application/pdf;base64,${base64}`],
    ['as an address with a filename', `data:application/pdf;filename=report.pdf;base64,${base64}`],
    ['as a quoted string', `"${base64}"`],
  ])('recognises a PDF %s', (_, text) => {
    expect(isBase64Pdf(utf8(text))).toBe(true);
  });

  it.each(['', 'not a PDF', 'iVBORw0KGgoAAAANSUhEUg', 'See JVBERi0xLjcK', '%PDF-1.7\nJVBERi0xLjcK'])('does not take %j for one', (text) => {
    expect(isBase64Pdf(utf8(text))).toBe(false);
  });
});

const open = (bytes: Uint8Array) => {
  return new PdfInspector().open(bytes);
};

describe('a PDF turned into text, in the inspector', () => {
  it('puts the cause before the warnings that follow from it', async () => {
    const issues = documentIssues(await open(throughText(sample('embedded-font.pdf'))));
    const [first, ...others] = issueGroups(issues);

    expect(leadingIssue(issues)?.title).toBe(TITLE);
    expect(first.issues[0].title).toBe(TITLE);
    expect(others.length).toBeGreaterThan(0);
  });

  it('puts the cause before wrong offsets, which are found when startxref is right', async () => {
    const text = Buffer.from(throughText(sample('embedded-font.pdf'))).toString('latin1');
    const fixed = text.replace(/(startxref\s+)\d+/, `$1${text.lastIndexOf('\nxref') + 1}`);
    const issues = documentIssues(await open(new Uint8Array(Buffer.from(fixed, 'latin1'))));
    const titles = issueGroups(issues).map((group) => {
      return group.issues[0].title;
    });

    expect(titles[0]).toBe(TITLE);
    expect(titles).toContain("Wrong positions in the file's index");
    expect(leadingIssue(issues)?.title).toBe(TITLE);
  });

  it('gives that cause and not a missing end when the file was cut off too', async () => {
    const whole = throughText(sample('embedded-font.pdf'));
    const document = await open(whole.slice(0, whole.length - 400));
    const leading = documentIssues(document).filter(({ leads }) => {
      return leads;
    });

    expect(document.cutOff).toBeDefined();
    expect(leading).toHaveLength(1);
    expect(leading[0].title).toBe(TITLE);
  });

  it('says why it cannot open the file', async () => {
    await expect(open(throughText(sample('compressed.pdf')))).rejects.toThrow(`${TITLE}. Saved as text: `);
    await expect(open(utf8(sample('minimal.pdf').toString('base64')))).rejects.toThrow('This file is a PDF encoded as base64.');
  });

  it('says nothing about an all-ASCII PDF with replaced bytes in its title, metadata and attachment', async () => {
    const text = 'x\ufffd\ufffd\ufffd';
    const held = (dictionary: string) => {
      return `<< ${dictionary} /Length ${Buffer.byteLength(text)} >>\nstream\n${text}\nendstream`;
    };

    const { bytes } = classicPdf(
      [
        '<< /Type /Catalog /Pages 2 0 R /Metadata 4 0 R >>',
        '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
        '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 9 9] >>',
        held('/Type /Metadata /Subtype /XML'),
        held('/Type /EmbeddedFile'),
        `<< /Title (${text}) >>`,
      ].map((body, index) => {
        return [index + 1, Buffer.from(body, 'utf8')];
      })
    );

    // The comment after the header isn't UTF-8, and would rule the file out by itself.
    bytes.fill(0x20, bytes.indexOf(0xe2), bytes.indexOf(0xe2) + 4);

    expect(() => {
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    }).not.toThrow();
    expect(Buffer.from(bytes).includes('\ufffd')).toBe(true);
    expect((await open(bytes)).warnings).toEqual([]);
  });
});
