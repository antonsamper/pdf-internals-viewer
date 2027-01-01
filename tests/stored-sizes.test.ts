import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';

import type { PdfObjectRecord } from '../src/lib/pdf/types';

// @ts-expect-error shared JavaScript fixtures
import { classicPdf } from '../scripts/fixtures/pdf-fixtures.mjs';
import { StoredSizes } from '../src/components/workspace/overview-pane';
import { PdfInspector } from '../src/lib/pdf/inspector';
import { resourceCatalog } from '../src/lib/pdf/resource-catalog';

/** The sizes Overview gives an image and an attached file, by kind. */
const sizes = async (attachmentGaps: string[]) => {
  const { bytes } = classicPdf([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [] /Count 0 >>'],
    [4, '<< /Type /XObject /Subtype /Image /Length 2 >>\nstream\nxx\nendstream'],
    [5, '<< /Type /EmbeddedFile /Length 3 >>\nstream\nabc\nendstream'],
  ]);
  const document = await new PdfInspector().open(bytes);
  const objectMap = new Map<string, PdfObjectRecord>(
    document.objects.map((object) => {
      return [object.id, object];
    })
  );
  const markup = renderToStaticMarkup(
    createElement(StoredSizes, {
      attachmentGaps,
      bytes,
      document,
      downloadsTruncated: false,
      objectMap,
      onShow: () => {},
      resourceEntries: resourceCatalog(objectMap),
    })
  );

  return [...markup.matchAll(/<dt[^>]*>([^<]*)<\/dt><dd[^>]*>(?:<button[^>]*>)?([^<]*)</g)].map(([, kind, size]) => {
    return `${kind}: ${size.replace(/ of .*/, '')}`;
  });
};

it('gives the attachments total as a minimum when part of an object is past the inspection limit', async () => {
  expect(await sizes([])).toEqual(['Images: 2 B', 'Attachments: 3 B']);
  expect(await sizes(['1 0'])).toEqual(['Images: 2 B', 'Attachments: At least 3 B']);
});
