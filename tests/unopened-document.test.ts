import { localEngine } from '@embedpdf/engine';
import { describe, expect, it } from 'vitest';

// @ts-expect-error local JavaScript fixtures have no declarations
import { encryptedPdf, minimalPdf } from '../scripts/fixtures/pdf-fixtures.mjs';
import { unopenedPreviewMessage } from '../src/lib/pdf/unopened-document';

/** What PDFium says when it opens a file and lists its pages. */
const failure = async (bytes: Uint8Array) => {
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

describe('a document the preview cannot open', () => {
  it('says so in plain words, and says when it is locked', async () => {
    expect(unopenedPreviewMessage(await failure(minimalPdf().bytes.slice(0, 200)))).toBe(
      'The preview couldn’t open this PDF. Chrome uses the same engine, so it probably can’t open the file either. Other readers may.'
    );
    expect(unopenedPreviewMessage(await failure(encryptedPdf('secret').bytes))).toContain('This PDF is locked');
  });

  it('leaves other errors alone', () => {
    expect(unopenedPreviewMessage(new Error('PDFium didn’t finish opening this PDF within 60 seconds.'))).toBeUndefined();
  });
});
