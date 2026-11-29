import { describe, expect, it } from 'vitest';

// @ts-expect-error local JavaScript fixtures have no declarations
import { classicPdf, minimalPdf } from '../scripts/fixtures/pdf-fixtures.mjs';
import { PdfInspector } from '../src/lib/pdf/inspector';
import { diagnosticIssue, documentIssues, issueSummary } from '../src/lib/pdf/issues';
import { MAX_DANGLING_WARNINGS, MAX_DOCUMENT_DANGLING_WARNINGS } from '../src/lib/pdf/limits';

describe('PDF diagnostics', () => {
  it('reports a clean parse without claiming validation', async () => {
    const document = await new PdfInspector().open(minimalPdf().bytes);

    expect(issueSummary(documentIssues(document))).toBe('No issues detected by these checks.');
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
  it('separates inspection limitations and informational notes from PDF errors', () => {
    for (const evidence of [
      'Decoded inspection does not support /DCTDecode. Raw stream bytes remain available.',
      'Decoded stream exceeds the 32 MiB inspection limit.',
      'The encryption information is invalid or unsupported. Try an unencrypted copy.',
      'PDF parser worker failed.',
    ]) {
      expect(diagnosticIssue(evidence).severity).toBe('limitation');
    }

    expect(diagnosticIssue('Encrypted document unlocked locally.').severity).toBe('info');
    expect(diagnosticIssue('Cross-reference target has a different object identity.').severity).toBe('error');
    expect(diagnosticIssue('Something unexpected').severity).toBe('warning');
  });
});
