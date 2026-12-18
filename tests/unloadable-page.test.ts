import { localEngine } from '@embedpdf/engine';
import { describe, expect, it } from 'vitest';

// @ts-expect-error Node ESM fixture generators have no declaration file.
import { minimalPdf, unloadablePagePdf } from '../scripts/fixtures/pdf-fixtures.mjs';
import { unloadablePage, unloadablePreviewMessage, unloadableSearchMessage } from '../src/lib/pdf/unloadable-page';

/** What EmbedPDF rejects with when it lists the pages of `bytes`, or undefined when it lists them. */
const listFailure = async (bytes: Uint8Array) => {
  const engine = localEngine();

  try {
    const document = await engine.open({ bytes: bytes.slice().buffer, kind: 'bytes' });

    await document.pages.list();

    return undefined;
  } catch (error) {
    return error;
  } finally {
    await engine.destroy();
  }
};

describe('pages PDFium cannot load', () => {
  it('names the first page PDFium cannot load when /Count is more than the pages', async () => {
    expect(unloadablePage(await listFailure(unloadablePagePdf().bytes))).toBe(3);
  });

  it('names page 1 when the page tree loops before any page', async () => {
    expect(unloadablePage(await listFailure(unloadablePagePdf(true).bytes))).toBe(1);
  });

  it('lists the pages of a well-formed file', async () => {
    expect(await listFailure(minimalPdf().bytes)).toBeUndefined();
  });

  it.each([
    ['another engine error', Object.assign(new Error('failed'), { code: 'MalformedPdf', details: { index: 1 } })],
    [
      'a page with an object number',
      Object.assign(new Error('failed'), { code: 'MalformedPdf', details: { pageIndex: 1, pageObjectNumber: 4 } }),
    ],
    ['a negative index', Object.assign(new Error('failed'), { code: 'MalformedPdf', details: { pageIndex: -1, pageObjectNumber: 0 } })],
    ['another code', Object.assign(new Error('failed'), { code: 'InvalidArg', details: { pageIndex: 1, pageObjectNumber: 0 } })],
    ['a plain object', { code: 'MalformedPdf', details: { pageIndex: 1, pageObjectNumber: 0 } }],
  ])('ignores %s', (_, error) => {
    expect(unloadablePage(error)).toBeUndefined();
  });

  it('says why the preview and page text search show no page', () => {
    expect(unloadablePreviewMessage(3)).toBe(
      'PDFium can’t load page 3 of this PDF. The preview opens a file only when PDFium loads every page, so it can’t show any page of this one. PDFium can fail this way when the page tree’s /Count is higher than the number of pages it holds, or when a /Kids entry is missing, leads back up the tree or sits 1,024 levels deep.'
    );
    expect(unloadableSearchMessage(1)).toBe(
      'PDFium can’t load page 1 of this PDF. Page text search runs only when PDFium loads every page, so it can’t search this file. PDFium can fail this way when the page tree’s /Count is higher than the number of pages it holds, or when a /Kids entry is missing, leads back up the tree or sits 1,024 levels deep. Other search modes still work.'
    );
  });
});
