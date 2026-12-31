import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// @ts-expect-error local JavaScript fixtures have no declarations
import { incrementalPdf, minimalPdf } from '../scripts/fixtures/pdf-fixtures.mjs';
import { cutOffFile } from '../src/lib/pdf/cut-off-file';
import { PdfInspector } from '../src/lib/pdf/inspector';
import { documentIssues, leadingIssue } from '../src/lib/pdf/issues';
import { trailingData } from '../src/lib/pdf/trailing-data';

const samples = new URL('../public/samples/', import.meta.url);

const COMPLETE: [string, Uint8Array][] = [
  ...readdirSync(samples)
    .filter((name) => {
      return name.endsWith('.pdf');
    })
    .map((name): [string, Uint8Array] => {
      return [name, new Uint8Array(readFileSync(new URL(name, samples)))];
    }),
  ['a file with an update', incrementalPdf().bytes],
];

const latin1 = (bytes: Uint8Array) => {
  return Buffer.from(bytes).toString('latin1');
};

const check = (text: string) => {
  const bytes = new Uint8Array(Buffer.from(text, 'latin1'));

  return cutOffFile(bytes, trailingData(bytes));
};

const MINIMAL = latin1(minimalPdf().bytes);
const LINEARIZED = '%PDF-1.7\n1 0 obj\n<< /Linearized 1 /L 9000 >>\nendobj\n';

describe('cutOffFile', () => {
  it.each(COMPLETE)('says nothing about %s when it is complete, whatever follows its end', (_, bytes) => {
    for (const after of ['', '\n\n', '\0'.repeat(500), '\n3 0 objects were scanned', '\n<html>1 0 obj</html>']) {
      expect(check(latin1(bytes) + after)).toBeUndefined();
    }
  });

  it.each(COMPLETE)('notices %s cut at most points', (_, bytes) => {
    const noticed = Array.from({ length: 20 }, (_unused, index) => {
      return check(latin1(bytes.slice(0, Math.floor((bytes.length * (index + 1)) / 21))));
    }).filter(Boolean);

    expect(noticed.length).toBeGreaterThanOrEqual(18);
  });

  it('is certain when the file stops inside an object, or short of the size a linearised file gives', () => {
    const start = MINIMAL.lastIndexOf('5 0 obj');

    expect(check(MINIMAL.slice(0, start + 20))).toEqual({
      certain: true,
      warning: `File end missing: the file stops inside object 5 0, which starts at offset ${start}.`,
    });
    expect(check(LINEARIZED)).toEqual({
      certain: true,
      warning: `File end missing: the file says it is 9,000 bytes long, but ${LINEARIZED.length} are here.`,
    });
    // Another tool can shorten a complete file and leave the size as it was.
    expect(check(`${LINEARIZED}%%EOF`)).toBeUndefined();
  });

  it('is not certain when nothing shows where the file stops', () => {
    for (const end of ['xref\n', 'trailer', 'startxref', '%%EOF']) {
      expect(check(MINIMAL.slice(0, MINIMAL.lastIndexOf(end)))).toMatchObject({ certain: false });
    }

    expect(check(`${MINIMAL}9 0 obj\n1\nendobj\n`)).toMatchObject({ certain: false });
  });

  it('says nothing about a file without a header or an object', () => {
    expect(check('1 0 obj\n<< /A 1')).toBeUndefined();
    expect(check('%PDF-1.7\n')).toBeUndefined();
  });
});

describe('a cut-off file in the inspector', () => {
  const cut = (bytes: Uint8Array) => {
    return bytes.slice(0, Math.floor(bytes.length * 0.6));
  };

  it('puts the missing end before the other issues', async () => {
    const document = await new PdfInspector().open(cut(new Uint8Array(readFileSync(new URL('page-rotation.pdf', samples)))));
    const issues = documentIssues(document, new Map());

    expect(document.cutOff).toEqual({ certain: true });
    expect(leadingIssue(issues)?.title).toBe('This file looks incomplete');
  });

  it('keeps an encrypted file locked, and still says so', async () => {
    const bytes = readFileSync(new URL('fixtures/encryption/AES-128-password-updated.pdf', import.meta.url));
    const document = await new PdfInspector().open(new Uint8Array(bytes.subarray(0, Math.floor(bytes.length * 0.8))));

    expect(document).toMatchObject({ cutOff: { certain: true }, locked: true });
    expect(leadingIssue(documentIssues(document, new Map()))?.title).toBe('This file looks incomplete');
  });

  it.each([
    ['%PDF-1.7\n1 0 obj\n<< /Type /Cat', 'This file looks incomplete. File end missing: the file stops inside object 1 0'],
    ['<!doctype html><title>Sign in</title>', 'This file doesn’t look like a PDF. It has no %PDF header and no objects.'],
    ['%PDF-1.7\nstartxref\n0\n%%EOF\n', 'no objects found'],
    // The last part of a real PDF.
    ['trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n9\n%%EOF\n', 'no objects found'],
  ])('says why it cannot open %j', async (text, message) => {
    await expect(new PdfInspector().open(new Uint8Array(Buffer.from(text, 'latin1')))).rejects.toThrow(message);
  });
});
