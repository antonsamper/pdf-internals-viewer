import { describe, expect, it, vi } from 'vitest';

import { oversizedImagePdf } from '../scripts/fixtures/example-fixtures.mjs';
import { classicPdf } from '../scripts/fixtures/pdf-fixtures.mjs';
import { contentDraws } from '../src/lib/pdf/content-draws';
import { DrawnImages } from '../src/lib/pdf/drawn-images';
import { PdfInspector } from '../src/lib/pdf/inspector';
import { MAX_IMAGE_PAGES, MAX_PAGE_DRAWS, STREAM_CHECK_MS } from '../src/lib/pdf/limits';
import { resourcePageAccess } from '../src/lib/pdf/resource-tools';
import { drawnSizeText } from '../src/lib/resource-list';

const stream = (data: string, entries = '') => {
  return `<< /Length ${data.length} ${entries} >>\nstream\n${data}\nendstream`;
};

const image = (width = 300, height = 300) => {
  return stream('0', `/Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceGray /BitsPerComponent 8`);
};

const form = (content: string, entries = '') => {
  return stream(content, `/Type /XObject /Subtype /Form /BBox [0 0 1000 1000] ${entries}`);
};

/** Object 3 is the first page, 10 the image named /Im, and 20 and up are extra objects. */
const IMAGE = '/Resources << /XObject << /Im 10 0 R >> >>';

const pagesPdf = (pages: { content: string | string[]; entries?: string }[], extra: [number, string][] = [], picture = image()) => {
  const first = 1000;
  const objects: [number, string][] = [[1, '<< /Type /Catalog /Pages 2 0 R >>'], [10, picture], ...extra];
  const kids = pages.map(({ content, entries = IMAGE }, index) => {
    const id = first + index * 10;
    const contents = [content].flat();

    objects.push([
      id,
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] ${entries} /Contents [${contents
        .map((_, part) => {
          return `${id + part + 1} 0 R`;
        })
        .join(' ')}] >>`,
    ]);

    contents.forEach((part, at) => {
      objects.push([id + at + 1, stream(part)]);
    });

    return `${id} 0 R`;
  });

  objects.push([2, `<< /Type /Pages /Count ${kids.length} /Kids [${kids.join(' ')}] >>`]);

  return classicPdf(
    objects.toSorted((a, b) => {
      return a[0] - b[0];
    })
  ).bytes;
};

const openImages = async (bytes: Uint8Array) => {
  const inspector = new PdfInspector();
  const document = await inspector.open(bytes);
  const objects = new Map(
    document.objects.map((object) => {
      return [object.id, object];
    })
  );
  const readDraws = vi.fn(async (ids: string[]) => {
    return inspector.readDraws(ids);
  });
  const images = new DrawnImages({ document, objects, readDraws });
  const sizeOf = images.size.bind(images);
  const { pages } = resourcePageAccess(document, objects);

  return {
    readDraws,
    size: (id = '10 0') => {
      return sizeOf(id, pages.get(id) ?? [], new AbortController().signal);
    },
    sizeOf,
  };
};

const sizeIn = async (...file: Parameters<typeof pagesPdf>) => {
  return (await openImages(pagesPdf(...file))).size();
};

const wide = (inches: number, perInch: number, page = 1) => {
  return { inches: expect.closeTo(inches, 6), page, perInch: expect.closeTo(perInch, 6), side: 'wide' };
};

describe('the size an image is drawn at', () => {
  it('gives the sample image two inches and 600 pixels per inch', async () => {
    const { size } = await openImages(oversizedImagePdf().bytes);

    expect(await size('6 0')).toEqual(wide(2, 600));
  });

  it('follows q, Q and several cm, across the streams of one page', async () => {
    const content = ['q 2 0 0 2 0 0 cm q 9 0 0 9 0 0 cm Q', '36 0 0 36 5 5 cm', '/Im Do Q Q Q 1 0 0 1 0 0 cm'];

    expect(await sizeIn([{ content }])).toEqual(wide(1, 300));
  });

  it('measures a rotated image along its own sides', async () => {
    const [cos, sin] = [Math.cos(0.5), Math.sin(0.5)].map((part) => {
      return (part * 144).toFixed(9);
    });

    expect(await sizeIn([{ content: '0 144 -144 0 300 0 cm /Im Do' }])).toEqual({ ...wide(2, 150), side: 'high' });
    expect(await sizeIn([{ content: `${cos} ${sin} -${sin} ${cos} 0 0 cm /Im Do` }])).toEqual(wide(2, 150));
  });

  it.each([
    ['0', '144 0 0 144 0 0', 'wide'],
    ['90', '144 0 0 144 0 0', 'high'],
    ['180', '144 0 0 144 0 0', 'wide'],
    ['-90', '144 0 0 144 0 0', 'high'],
    // Scans are often stored on their side and turned upright by the page.
    ['90', '0 144 -144 0 0 0', 'wide'],
    ['270', '0 -144 144 0 0 0', 'wide'],
    // The height has fewer pixels per inch here, and lies across the page.
    ['90', '72 0 0 144 0 0', 'wide'],
    // At 45°, rounded up and down.
    ['0', '101.82 101.83 -101.83 101.82 0 0', 'wide'],
    ['90', '101.82 101.83 -101.83 101.82 0 0', 'wide'],
    ['90', '101.83 101.82 -101.82 101.83 0 0', 'wide'],
  ])('names the side as shown on a page turned by %s with the matrix %s', async (rotate, matrix, side) => {
    const size = await sizeIn([{ content: `${matrix} cm /Im Do`, entries: `${IMAGE} /Rotate ${rotate}` }]);

    expect(size).toEqual({ inches: expect.closeTo(2, 3), page: 1, perInch: expect.closeTo(150, 1), side });
  });

  it('gives the side with fewer pixels per inch when an image is stretched', async () => {
    expect(await sizeIn([{ content: '72 0 0 144 0 0 cm /Im Do' }])).toEqual({ ...wide(2, 150), side: 'high' });
    expect(await sizeIn([{ content: '144 0 0 72 0 0 cm /Im Do' }])).toEqual(wide(2, 150));
    // Rounded numbers don't count as stretched.
    expect(await sizeIn([{ content: '72 0 0 72.5 0 0 cm /Im Do' }])).toEqual(wide(1, 300));
  });

  it('applies the page’s unit size', async () => {
    expect(await sizeIn([{ content: '72 0 0 72 0 0 cm /Im Do', entries: `${IMAGE} /UserUnit 2` }])).toEqual(wide(2, 150));
    expect(await sizeIn([{ content: '72 0 0 72 0 0 cm /Im Do', entries: `${IMAGE} /UserUnit /Two` }])).toEqual(wide(1, 300));
    expect(await sizeIn([{ content: '72 0 0 72 0 0 cm /Im Do', entries: `${IMAGE} /UserUnit 0` }])).toBeUndefined();
  });

  it('follows nested forms with a matrix each, turned and scaled', async () => {
    const entries = '/Resources << /XObject << /Fm 20 0 R >> >>';
    const outer = form('q 0 2 -2 0 0 0 cm /Inner Do Q', '/Matrix [0.5 0 0 0.5 0 0] /Resources << /XObject << /Inner 21 0 R >> >>');
    const inner = form('72 0 0 72 0 0 cm /Im Do', `/Matrix 22 0 R ${IMAGE}`);

    expect(
      await sizeIn(
        [{ content: '3 0 0 3 0 0 cm /Fm Do', entries }],
        [
          [20, outer],
          [21, inner],
          [22, '[2 0 0 2 9 9]'],
        ]
      )
    ).toEqual({ ...wide(6, 50), side: 'high' });
  });

  it('applies the matrices in order when a turn and a stretch meet', async () => {
    const entries = '/Resources << /XObject << /Fm 20 0 R >> >>';

    // The form's own matrix turns the image first, so the page's stretch to twice the width lengthens its height, which lies across the page.
    expect(
      await sizeIn(
        [{ content: '2 0 0 1 0 0 cm /Fm Do', entries }],
        [[20, form('72 0 0 72 0 0 cm /Im Do', `/Matrix [0 1 -1 0 0 0] ${IMAGE}`)]]
      )
    ).toEqual(wide(2, 150));
  });

  it('uses the resources around a form that has none, and the page’s when its own list no images', async () => {
    const entries = '/Resources << /XObject << /Im 10 0 R /Fm 20 0 R >> >>';

    for (const own of ['', '/Resources << /ProcSet [/PDF] >>']) {
      expect(await sizeIn([{ content: '/Fm Do', entries }], [[20, form('72 0 0 72 0 0 cm /Im Do', own)]])).toEqual(wide(1, 300));
    }
  });

  it('gives the largest of several drawings, and the first page it is on', async () => {
    const small = { content: '36 0 0 36 0 0 cm /Im Do' };
    const large = { content: 'q 72 0 0 72 0 0 cm /Im Do Q q 144 0 0 144 0 0 cm /Im Do Q 72 0 0 72 0 0 cm /Im Do' };

    expect(await sizeIn([small, large, large])).toEqual(wide(2, 150, 2));
  });

  it('reads past inline images', async () => {
    const draw = ' 72 0 0 72 0 0 cm /Im Do';
    const raw = 'BI /W 2 /H 1 /BPC 8 /CS /G ID \xff EI\x01 REIN \x02\nEI';

    expect(await sizeIn([{ content: raw + draw }])).toEqual(wide(1, 300));
    expect(await sizeIn([{ content: `BI /W 9 /H 1 /F /A85 ID abcEI\nabcde 9 0 0 9 0 0 cm~>\nEI${draw}` }])).toEqual(wide(1, 300));
    expect(await sizeIn([{ content: `${draw} BI /W 9 /H 1 ID abc` }])).toBeUndefined();
  });

  it('isn’t known when an inline image may end before binary text', async () => {
    const inline = 'BI /W 2 /H 1 /BPC 8 /CS /G ID \x01\x02\nEI';
    const content = `${inline} Q (\xe9) Tj 72 0 0 72 0 0 cm /Im Do ${inline}`;

    expect(contentDraws(content)).toEqual({ complete: false, draws: [] });
    expect(contentDraws(content.replace('\xe9', 'e')).draws).toHaveLength(1);
  });
});

describe('an image without a size', () => {
  it('is null when the pages list it and don’t draw it', async () => {
    expect(await sizeIn([{ content: '72 0 0 72 0 0 cm /Other Do' }])).toBeNull();
  });

  it.each([
    ['a stream cut off in a string', '72 0 0 72 0 0 cm /Im Do (abc'],
    ['a matrix without six numbers', '72 0 0 72 0 cm /Im Do'],
    ['a matrix with a number PDF doesn’t have', '7e1 0 0 72 0 0 cm /Im Do'],
  ])('isn’t known after %s', async (_, content) => {
    expect(await sizeIn([{ content }])).toBeUndefined();
  });

  it('isn’t known when one of the pages can’t be read', async () => {
    const good = { content: '72 0 0 72 0 0 cm /Im Do' };

    expect(await sizeIn([good, { content: 'x', entries: `${IMAGE} /Contents 99 0 R` }, good].slice(0, 1))).toEqual(wide(1, 300));
    expect(await sizeIn([good, { content: '( ' }])).toBeUndefined();
  });

  it('isn’t known without valid pixels, or when it is drawn without a width', async () => {
    expect(await sizeIn([{ content: '72 0 0 72 0 0 cm /Im Do' }], [], image(0))).toBeUndefined();
    expect(await sizeIn([{ content: '0 0 0 72 0 0 cm /Im Do' }])).toBeUndefined();
  });

  it('isn’t known when a page draws something that isn’t in the file', async () => {
    const entries = '/Resources << /XObject << /Im 10 0 R /Fm 99 0 R >> >>';

    expect(await sizeIn([{ content: '72 0 0 72 0 0 cm /Im Do', entries }])).toEqual(wide(1, 300));
    expect(await sizeIn([{ content: '72 0 0 72 0 0 cm /Im Do /Fm Do', entries }])).toBeUndefined();
  });

  it('isn’t known when a page lists the same stream twice', async () => {
    const bytes = pagesPdf([{ content: '2 0 0 2 0 0 cm 36 0 0 36 0 0 cm /Im Do' }]);
    const text = Buffer.from(bytes).toString('latin1').replace('[1001 0 R]', '[1001 0 R 1001 0 R]');
    const { size } = await openImages(new Uint8Array(Buffer.from(text, 'latin1')));

    expect(await size()).toBeUndefined();
  });

  it.each([
    ['a pattern', '/Pattern << /P 20 0 R >>', form('/Im Do', `/PatternType 1 ${IMAGE}`)],
    ['a Type 3 font', '/Font << /F 20 0 R >>', `<< /Type /Font /Subtype /Type3 ${IMAGE} >>`],
    ['a soft mask', '/ExtGState << /G << /SMask << /G 20 0 R >> >> >>', form('/Im Do', IMAGE)],
  ])('isn’t known when %s can draw it too', async (_, category, object) => {
    const content = '72 0 0 72 0 0 cm /Im Do';
    const entries = `/Resources << /XObject << /Im 10 0 R >> ${category} >>`;

    expect(await sizeIn([{ content, entries }], [[20, object]])).toBeUndefined();
    // The same in a form without images of its own.
    expect(
      await sizeIn(
        [{ content: `${content} /Fm Do`, entries: '/Resources << /XObject << /Im 10 0 R /Fm 21 0 R >> >>' }],
        [
          [20, object],
          [21, form('q Q', `/Resources << ${category} >>`)],
        ]
      )
    ).toBeUndefined();
  });

  it('isn’t known for forms that draw themselves, or double at each level', async () => {
    const entries = '/Resources << /XObject << /Im 10 0 R /Fm 20 0 R >> >>';
    const content = '72 0 0 72 0 0 cm /Im Do /Fm Do';

    expect(await sizeIn([{ content, entries }], [[20, form('/Fm Do', entries)]])).toBeUndefined();

    const levels = Array.from({ length: 40 }, (_, level): [number, string] => {
      return [20 + level, form('/A Do 2 0 0 2 0 0 cm /A Do', `/Resources << /XObject << /A ${21 + level} 0 R >> >>`)];
    });

    expect(await sizeIn([{ content, entries }], [...levels, [60, form('q Q')]])).toBeUndefined();
  });

  it('isn’t known when the page’s streams together take too long', async () => {
    const { size } = await openImages(pagesPdf([{ content: ['72 0 0 72 0 0 cm', 'q', 'Q', '/Im Do'] }]));
    let time = 0;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => {
      return (time += STREAM_CHECK_MS / 6);
    });

    expect(await size()).toBeUndefined();
    clock.mockRestore();
  });

  it('isn’t known when a page draws something that is neither an image nor a form', async () => {
    const entries = '/Resources << /XObject << /Im 10 0 R /Fm 20 0 R >> >>';
    const odd = form('/Im Do', IMAGE).replace('/Subtype /Form', '/Subtype 21 0 R');

    expect(
      await sizeIn(
        [{ content: '72 0 0 72 0 0 cm /Im Do /Fm Do', entries }],
        [
          [20, odd],
          [21, '/Form'],
        ]
      )
    ).toBeUndefined();
  });

  it('isn’t known on more pages than are read, and then nothing is read', async () => {
    const { readDraws, sizeOf } = await openImages(pagesPdf([{ content: '72 0 0 72 0 0 cm /Im Do' }]));
    const pages = Array.from({ length: MAX_IMAGE_PAGES + 1 }, () => {
      return 1;
    });

    expect(await sizeOf('10 0', pages, new AbortController().signal)).toBeUndefined();
    expect(readDraws).not.toHaveBeenCalled();
  });
});

describe('reading', () => {
  const entries = '/Resources << /XObject << /Im 10 0 R /Fm 20 0 R >> >>';
  const page = { content: 'q 72 0 0 72 0 0 cm /Im Do Q /Fm Do /Fm Do', entries };
  const three = () => {
    return openImages(pagesPdf([page, page, page], [[20, form('/Im Do', IMAGE)]]));
  };

  it('reads each page and each form once', async () => {
    const { readDraws, size } = await three();

    expect(await Promise.all([size(), size()])).toEqual([wide(1, 300), wide(1, 300)]);
    expect(readDraws).toHaveBeenCalledTimes(4);
  });

  it('reads one page at a time, and nothing for a card that has gone', async () => {
    const { readDraws, sizeOf } = await three();
    const gone = new AbortController();
    const card = (pages: number[], { signal } = new AbortController()) => {
      return sizeOf('10 0', pages, signal);
    };

    const read = readDraws.getMockImplementation()!;

    readDraws.mockImplementationOnce(async (ids) => {
      gone.abort();

      return read(ids);
    });

    const first = card([1, 2, 3], gone);
    const second = card([2], gone);
    const third = card([3]);

    expect(await first).toBeUndefined();
    expect(await second).toBeUndefined();
    expect(await third).toEqual(wide(1, 300, 3));
    expect(readDraws).toHaveBeenCalledTimes(3);
    // Giving up on a page leaves it to be read for the next card.
    expect(await card([1, 2, 3])).toEqual(wide(1, 300));
    expect(readDraws).toHaveBeenCalledTimes(5);
  });

  it('goes on after a read that failed', async () => {
    const { readDraws, size } = await three();

    readDraws.mockRejectedValueOnce(new Error('The worker stopped.'));
    await expect(size()).rejects.toThrow('The worker stopped.');
    expect(await size()).toEqual(wide(1, 300));
  });
});

it('stops at a limit on how much one page draws', () => {
  expect(contentDraws('/Im Do '.repeat(MAX_PAGE_DRAWS)).draws).toHaveLength(MAX_PAGE_DRAWS);
  expect(contentDraws('/Im Do '.repeat(MAX_PAGE_DRAWS + 1))).toEqual({ complete: false, draws: [] });
});

it.each([
  [{ inches: 2, page: 1, perInch: 600, side: 'wide' }, 'Drawn 2 inches (51 mm) wide on page 1, 600 pixels per inch'],
  [{ inches: 1, page: 1200, perInch: 1.2, side: 'high' }, 'Drawn 1 inch (25 mm) high on page 1,200, 1 pixel per inch'],
  [{ inches: 11.6929, page: 2, perInch: 1199.6, side: 'wide' }, 'Drawn 11.7 inches (297 mm) wide on page 2, 1,200 pixels per inch'],
  [{ inches: 1 / 72, page: 3, perInch: 0.5, side: 'wide' }, 'Drawn 0.014 inches (0.4 mm) wide on page 3, less than 1 pixel per inch'],
  [null, 'No page draws it on its own'],
  [undefined, 'Drawn size not known'],
] as const)('words the size %o', (size, text) => {
  expect(drawnSizeText(size)).toBe(text);
});
