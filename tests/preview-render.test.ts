import type { PdfRotation } from '@embedpdf/engine';

import { localEngine, pageTransform } from '@embedpdf/engine';
import { describe, expect, it } from 'vitest';

// @ts-expect-error Node ESM fixture generators have no declaration file.
import { pageSizesPdf } from '../scripts/fixtures/pdf-fixtures.mjs';
import { MAX_RENDER_PIXELS, MAX_RENDER_SIDE } from '../src/lib/pdf/limits';
import { MAX_PREVIEW_ZOOM, MIN_PREVIEW_ZOOM, previewRenderPlan, previewWidth } from '../src/lib/pdf/preview-render';

const ZOOMS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
const page = (width: number, height: number) => {
  return { size: { height, width } };
};

const renderedSize = (size: { width: number; height: number }, rotation: PdfRotation, width: number) => {
  return pageTransform({ size }, { rotation, viewport: { kind: 'width', width } });
};

const expectWithinBudget = ({ width, height }: { width: number; height: number }) => {
  expect(width * height).toBeLessThanOrEqual(MAX_RENDER_PIXELS);
  expect(Math.max(width, height)).toBeLessThanOrEqual(MAX_RENDER_SIDE);
};

describe('previewRenderPlan', () => {
  it('matches the toolbar zoom range', () => {
    expect(ZOOMS[0]).toBe(MIN_PREVIEW_ZOOM);
    expect(ZOOMS.at(-1)).toBe(MAX_PREVIEW_ZOOM);
  });

  it.each([
    ['Letter', 612, 792],
    ['A4', 595, 842],
    ['A0', 2384, 3370],
    ['A4 landscape', 842, 595],
    ['tabloid', 792, 1224],
  ])('renders %s at the zoom width at every zoom', (_name, width, height) => {
    for (const zoom of ZOOMS) {
      for (const rotation of [0, 90, 180, 270] as PdfRotation[]) {
        expect(previewRenderPlan(page(width, height), rotation, zoom)).toEqual({ kind: 'full', width: previewWidth(zoom) });
      }
    }
  });

  it.each([
    ['60 cm', 227, 1700, '2000x14978'],
    ['one metre', 227, 2835, '2000x24978'],
  ])('renders a %s receipt at the zoom width at 200%', (_name, width, height, size) => {
    const plan = previewRenderPlan(page(width, height), 0, 2);

    expect(plan).toEqual({ kind: 'full', width: 2000 });

    const rendered = renderedSize({ height, width }, 0, 2000);

    expect(`${rendered.width}x${rendered.height}`).toBe(size);
  });

  it('renders a receipt longer than the side limit at 200% narrower', () => {
    const receipt = page(227, 4000);
    const plan = previewRenderPlan(receipt, 0, 2);

    expect(previewRenderPlan(receipt, 0, 1)).toEqual({ kind: 'full', width: 1000 });
    expect(plan).toMatchObject({ kind: 'reduced', requestedWidth: 2000 });
    expect(plan.kind === 'reduced' && plan.width).toBeGreaterThan(1650);
    expectWithinBudget(renderedSize(receipt.size, 0, plan.kind === 'reduced' ? plan.width : 0));
  });

  it('renders a 10 × 6000 point strip at the side limit instead of a 600-megapixel bitmap', () => {
    expect(renderedSize({ height: 6000, width: 10 }, 0, 1000)).toMatchObject({ height: 600_000, width: 1000 });

    const plan = previewRenderPlan(page(10, 6000), 0, 1);

    expect(plan).toEqual({ kind: 'reduced', requestedWidth: 1000, width: 50 });
    expect(renderedSize({ height: 6000, width: 10 }, 0, 50)).toMatchObject({ height: 30_000, width: 50 });
  });

  it('turns the page before it fits it', () => {
    expect(previewRenderPlan(page(6000, 10), 90, 1)).toEqual(previewRenderPlan(page(10, 6000), 0, 1));
    expect(previewRenderPlan(page(6000, 10), 0, 1)).toEqual({ kind: 'full', width: 1000 });
  });

  it.each([
    ['too long for the side limit at 72 dpi', 10, 40_000],
    ['too tall to keep the 50% zoom width', 600, 60_000],
    ['a million points long', 10, 1_000_000],
    ['wider than the side limit after turning', 1_000_000, 10],
  ])('refuses a page %s', (_name, width, height) => {
    const rotation = width > height ? 90 : 0;

    expect(previewRenderPlan(page(width, height), rotation, 1)).toEqual({ kind: 'too-large', requestedWidth: 1000 });
  });

  it('keeps a large page that is already below 72 dpi at the 50% zoom width', () => {
    const plan = previewRenderPlan(page(3000, 120_000), 0, 1);

    expect(plan.kind).toBe('reduced');
    expect(plan.kind === 'reduced' && plan.width).toBeGreaterThanOrEqual(previewWidth(MIN_PREVIEW_ZOOM));
  });

  it.each([
    [0, 792],
    [612, 0],
    [Number.NaN, 792],
    [612, Number.POSITIVE_INFINITY],
  ])('leaves a %s × %s page to the engine', (width, height) => {
    expect(() => {
      return previewRenderPlan(page(width, height), 0, 1);
    }).toThrow(RangeError);
  });

  it('never plans a render over the budget', () => {
    const sides = [1, 3.7, 10, 72, 227, 612, 999.5, 2835, 6000, 14_400, 50_000];

    for (const width of sides) {
      for (const height of sides) {
        for (const zoom of ZOOMS) {
          for (const rotation of [0, 90] as PdfRotation[]) {
            const plan = previewRenderPlan(page(width, height), rotation, zoom);

            if (plan.kind !== 'too-large') {
              expectWithinBudget(renderedSize({ height, width }, rotation, plan.width));
            }
          }
        }
      }
    }
  });
});

describe('the engine budget', () => {
  it('refuses a render over maxOutputPixels before drawing it', async () => {
    const engine = localEngine();

    try {
      const bytes = (pageSizesPdf([[10, 6000]]) as { bytes: Uint8Array }).bytes;
      const document = await engine.open({ bytes: bytes.slice().buffer, kind: 'bytes' });
      const { pages } = await document.pages.list();
      const render = document.page(pages[0].ref).render.image({
        maxOutputPixels: MAX_RENDER_PIXELS,
        viewport: { kind: 'width', width: 1000 },
      });

      await expect(render).rejects.toThrow(`render output 1000x600000 exceeds the ${MAX_RENDER_PIXELS}-pixel budget`);
      await document.close();
    } finally {
      await engine.destroy();
    }
  }, 30_000);
});
