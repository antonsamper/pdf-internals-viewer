import { localEngine } from '@embedpdf/engine';
import { afterAll, describe, expect, it } from 'vitest';

// @ts-expect-error shared JavaScript fixtures
import { classicPdf } from '../scripts/fixtures/pdf-fixtures.mjs';
import { readSamples } from '../src/lib/image-export';
import { picturePixels, rowBytes } from '../src/lib/pdf/image-pixels';
import { PdfInspector } from '../src/lib/pdf/inspector';
import { imagePlan } from '../src/lib/pdf/resource-tools';

/** Sides that don't end on a whole byte, so a row's padding matters. */
const WIDTH = 13;
const HEIGHT = 7;
/** Neither black nor white, so both show against it. */
const PAPER = [60, 140, 200];

let seed = 7;

/** The same bytes on every run, with no pattern to hide a shifted row. */
const noise = (length: number) => {
  return Uint8Array.from({ length }, () => {
    seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;

    return seed >> 16;
  });
};

const stream = (dictionary: string, data: Uint8Array) => {
  return Buffer.concat([Buffer.from(`<< ${dictionary} /Length ${data.length} >>\nstream\n`), data, Buffer.from('\nendstream')]);
};

const image = (dictionary: string, bits: number, channels = 1, width = WIDTH, height = HEIGHT, extra = 0) => {
  return stream(
    `/Type /XObject /Subtype /Image /Width ${width} /Height ${height} /BitsPerComponent ${bits} ${dictionary}`,
    noise(rowBytes({ bits, channels, width }) * height + extra)
  );
};

const engine = localEngine();

afterAll(async () => {
  await engine.destroy();
});

/** The largest difference between a channel of the page as PDFium draws it and of the app's pixels laid over the same paper. */
const difference = async (first: Buffer, second?: Buffer, width = WIDTH, height = HEIGHT) => {
  const paint = `${PAPER.map((value) => {
    return value / 255;
  }).join(' ')} rg 0 0 ${width} ${height} re f 0 g q ${width} 0 0 ${height} 0 0 cm /Im Do Q`;
  const bytes: Uint8Array = classicPdf([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Resources << /XObject << /Im 6 0 R >> >> /Contents 4 0 R >>`],
    [4, stream('', Buffer.from(paint))],
    [6, first],
    ...(second ? [[7, second]] : []),
  ]).bytes;
  const document = await engine.open({ bytes: new Uint8Array(bytes).buffer, kind: 'bytes' });
  const [page] = (await document.pages.list()).pages;
  const raster = await document.page(page.ref).render.raw({ viewport: { kind: 'width', width } });
  const drawn = new Uint8Array(raster.data);

  await document.close();

  const inspector = new PdfInspector();
  const objects = new Map(
    (await inspector.open(new Uint8Array(bytes))).objects.map((record) => {
      return [record.id, record];
    })
  );
  const plan = imagePlan(objects.get('6 0')!, objects);
  const read = async (samples: typeof plan.image) => {
    return (
      samples &&
      readSamples(samples, inspector.readStream(samples.id, 'decoded', 'image'), async (id) => {
        return inspector.readStream(id, 'decoded', 'download');
      })
    );
  };

  const pixels = new Uint8ClampedArray(width * height * 4);

  expect([plan.width, plan.height]).toEqual([width, height]);
  picturePixels({ ...plan, image: await read(plan.image), mask: await read(plan.mask) }, pixels);

  return Math.max(
    ...Array.from({ length: width * height * 3 }, (_, index) => {
      const pixel = Math.floor(index / 3);
      const channel = index % 3;
      const alpha = pixels[pixel * 4 + 3];
      const expected = (pixels[pixel * 4 + channel] * alpha + PAPER[channel] * (255 - alpha)) / 255;

      return Math.abs(expected - drawn[Math.floor(pixel / width) * raster.stride + (pixel % width) * 4 + channel]);
    })
  );
};

/** Laying a partly transparent pixel over the paper rounds twice. */
const ROUNDING = 2;
const DEPTHS = [1, 2, 4, 8];

describe('converted images look as PDFium draws them', () => {
  it.each(
    DEPTHS.flatMap((bits) => {
      return ['', '/Decode [0 1]', '/Decode [1 0]'].map((decode) => {
        return [bits, decode] as const;
      });
    })
  )('grey with %i bits %s', async (bits, decode) => {
    expect(await difference(image(`/ColorSpace /DeviceGray ${decode}`, bits))).toBeLessThanOrEqual(ROUNDING);
  });

  it.each(DEPTHS)('RGB with %i bits, as stored and swapped', async (bits) => {
    expect(await difference(image('/ColorSpace /DeviceRGB', bits, 3))).toBeLessThanOrEqual(ROUNDING);
    expect(await difference(image('/ColorSpace /DeviceRGB /Decode [1 0 1 0 1 0]', bits, 3))).toBeLessThanOrEqual(ROUNDING);
  });

  it.each(
    DEPTHS.flatMap((bits) => {
      return [
        [bits, 'DeviceRGB', 3],
        [bits, 'DeviceGray', 1],
      ] as const;
    })
  )('a palette for %i bits of %s, in a string or a stream', async (bits, base, channels) => {
    const last = 2 ** bits - 1;

    for (const decode of ['', `/Decode [0 ${last}]`, `/Decode [${last} 0]`]) {
      const colours = noise((last + 1) * channels);
      const text = `<${Buffer.from(colours).toString('hex')}>`;

      expect(await difference(image(`/ColorSpace [/Indexed /${base} ${last} ${text}] ${decode}`, bits))).toBeLessThanOrEqual(ROUNDING);
      expect(
        await difference(image(`/ColorSpace [/Indexed /${base} ${last} 7 0 R] ${decode}`, bits), stream('', colours))
      ).toBeLessThanOrEqual(ROUNDING);
    }
  });

  it('a palette with fewer colours than the samples ask for', async () => {
    const colours = Buffer.from(noise(18)).toString('hex');

    expect(await difference(image(`/ColorSpace [/Indexed /DeviceRGB 5 <${colours}>]`, 4))).toBeLessThanOrEqual(ROUNDING);
    expect(await difference(image(`/ColorSpace [/Indexed /DeviceRGB 15 <${colours}>]`, 4))).toBeLessThanOrEqual(ROUNDING);
  });

  it.each(DEPTHS)('a soft mask with %i bits, as stored and swapped', async (bits) => {
    for (const decode of ['', '/Decode [1 0]']) {
      expect(
        await difference(image('/ColorSpace /DeviceRGB /SMask 7 0 R', 8, 3), image(`/ColorSpace /DeviceGray ${decode}`, bits))
      ).toBeLessThanOrEqual(ROUNDING);
    }
  });

  it.each(['', '/Decode [0 1]', '/Decode [1 0]'])('a 1-bit mask, and an image that is only a shape %s', async (decode) => {
    const shape = `/ImageMask true ${decode}`;

    expect(await difference(image('/ColorSpace /DeviceRGB /Mask 7 0 R', 8, 3), image(shape, 1))).toBeLessThanOrEqual(ROUNDING);
    expect(await difference(image(shape, 1))).toBeLessThanOrEqual(ROUNDING);
  });

  it.each([1, WIDTH, WIDTH * HEIGHT, 10_000])('%i bytes after an image or its mask', async (extra) => {
    for (const bits of DEPTHS) {
      expect(await difference(image('/ColorSpace /DeviceGray', bits, 1, WIDTH, HEIGHT, extra))).toBeLessThanOrEqual(ROUNDING);
      expect(
        await difference(
          image('/ColorSpace /DeviceRGB /SMask 7 0 R', 8, 3, WIDTH, HEIGHT, extra),
          image('/ColorSpace /DeviceGray', bits, 1, WIDTH, HEIGHT, extra)
        )
      ).toBeLessThanOrEqual(ROUNDING);
    }
  });

  it('/CalRGB, except with few bits or swapped colours, which are refused', async () => {
    const space = '/ColorSpace [/CalRGB << /WhitePoint [0.9505 1 1.089] >>]';
    const reason = /colours are stored in a way/;

    for (const bits of DEPTHS) {
      await expect(difference(image(`${space} /Decode [1 0 1 0 1 0]`, bits, 3))).rejects.toThrow(reason);

      if (bits < 4) {
        await expect(difference(image(space, bits, 3))).rejects.toThrow(reason);
      } else {
        expect(await difference(image(space, bits, 3))).toBeLessThanOrEqual(ROUNDING);
      }
    }
  });

  it.each([
    ['RGB', '/ColorSpace /DeviceRGB /Mask [0 128 0 255 0 200]', 8, 3],
    ['swapped RGB', '/ColorSpace /DeviceRGB /Mask [0 128 0 255 0 200] /Decode [1 0 1 0 1 0]', 8, 3],
    ['swapped 1-bit grey', '/ColorSpace /DeviceGray /Mask [0 0] /Decode [1 0]', 1, 1],
    ['a palette', '/ColorSpace [/Indexed /DeviceRGB 1 <102030f0a080>] /Mask [1 1]', 1, 1],
  ])('a colour that stands for transparent in %s', async (_, dictionary, bits, channels) => {
    expect(await difference(image(dictionary, bits, channels))).toBeLessThanOrEqual(ROUNDING);
  });

  it.each([
    ['larger', 2, 2, 40, 20],
    ['smaller', 40, 20, 10, 5],
  ])('a mask that is %s than its image', async (_, width, height, maskWidth, maskHeight) => {
    expect(
      await difference(
        image('/ColorSpace /DeviceRGB /SMask 7 0 R', 8, 3, width, height),
        image('/ColorSpace /DeviceGray', 8, 1, maskWidth, maskHeight),
        40,
        20
      )
    ).toBeLessThanOrEqual(ROUNDING);
  });
});
