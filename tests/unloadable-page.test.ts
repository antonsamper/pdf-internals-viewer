import { localEngine } from '@embedpdf/engine';
import { describe, expect, it } from 'vitest';

// @ts-expect-error Node ESM fixture generators have no declaration file.
import { deepKidsPdf, minimalPdf, streamPagePdf, unloadablePagePdf } from '../scripts/fixtures/pdf-fixtures.mjs';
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

describe('pages PDFium gives no object number', () => {
  it('names the first page PDFium cannot load when /Count is more than the pages', async () => {
    expect(unloadablePage(await listFailure(unloadablePagePdf().bytes))).toBe(3);
  });

  it('names page 1 when the page tree loops before any page', async () => {
    expect(unloadablePage(await listFailure(unloadablePagePdf(true).bytes))).toBe(1);
  });

  it('names the first page past a /Pages node 1,024 levels below the root, and loads a tree one level shallower', async () => {
    expect(unloadablePage(await listFailure(deepKidsPdf(1025, [0]).bytes))).toBe(2);
    expect(await listFailure(deepKidsPdf(1024, [0]).bytes)).toBeUndefined();
  });

  it('names a page PDFium loads from a stream', async () => {
    expect(unloadablePage(await listFailure(streamPagePdf().bytes))).toBe(2);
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

  it('says why the preview and page text search show no page, without saying whether PDFium loads it', () => {
    expect(unloadablePreviewMessage(3)).toBe(
      'PDFium gives page 3 no object number, by its own count of the pages. The preview needs one for every page, so it can’t show any page of this PDF. This can happen when the page tree has a fault, such as a /Count that is too high, a page written as a stream, or a /Kids entry that is missing or isn’t a dictionary. Issues may name the cause, and Limitations lists every cause.'
    );
    expect(unloadableSearchMessage(1)).toBe(
      'PDFium gives page 1 no object number, by its own count of the pages. Page text search needs one for every page, so it can’t search this PDF. This can happen when the page tree has a fault, such as a /Count that is too high, a page written as a stream, or a /Kids entry that is missing or isn’t a dictionary. Issues may name the cause, and Limitations lists every cause. Other search modes still work.'
    );
  });
});
