import { expect, it } from 'vitest';

// @ts-expect-error shared JavaScript fixtures
import { imageExportPdf, indirectPredictorImagePdf } from '../scripts/fixtures/pdf-fixtures.mjs';
import { buildImageFile, readSamples } from '../src/lib/image-export';
import { imageDownloadPlan } from '../src/lib/pdf/image-download';
import { picturePixels } from '../src/lib/pdf/image-pixels';
import { PdfInspector } from '../src/lib/pdf/inspector';

type Inspector = InstanceType<typeof PdfInspector>;

const download = (inspector: Inspector) => {
  return async (id: string) => {
    return inspector.readStream(id, 'decoded', 'download');
  };
};

it('exports full PNG samples beyond the thumbnail preview limit', async () => {
  const fixture = imageExportPdf();
  const inspector = new PdfInspector();
  const document = await inspector.open(fixture.bytes);
  const object = document.objects.find((candidate) => {
    return candidate.id === '6 0';
  })!;
  const plan = imageDownloadPlan(object, new Map());

  expect(plan.format).toBe('png');
  expect(inspector.readStream(object.id, 'decoded').truncated).toBe(true);
  const result = inspector.readStream(object.id, 'decoded', 'image');

  expect(result.error).toBeUndefined();
  expect(result.truncated).toBe(false);
  expect(result.bytes).toEqual(new Uint8Array(fixture.pixels));
  const { height, image, width } = plan.pixels!;
  const pixels = new Uint8ClampedArray(width * height * 4);

  picturePixels({ height, image: await readSamples(image!, result, download(inspector)), width }, pixels);
  expect(pixels.slice(-4)).toEqual(new Uint8ClampedArray([32, 117, 214, 255]));
});

it('exports PNG samples whose predictor settings are an indirect /DecodeParms', async () => {
  const fixture = indirectPredictorImagePdf({ height: 4, width: 3 });
  const inspector = new PdfInspector();
  const document = await inspector.open(fixture.bytes);
  const object = document.objects.find((candidate) => {
    return candidate.id === '6 0';
  })!;
  const plan = imageDownloadPlan(object, new Map());
  const result = inspector.readStream(object.id, 'decoded', 'image');

  expect(result.error).toBeUndefined();
  expect(result.bytes).toEqual(new Uint8Array(fixture.pixels));
  expect(plan.format).toBe('png');
  expect(await readSamples(plan.pixels!.image!, result, download(inspector))).toMatchObject({ channels: 3, height: 4, width: 3 });
});

it('preserves JPEG bytes explicitly, without relabeling decoded inspection as supported', async () => {
  const jpeg = Buffer.from([255, 216, 255, 217]);
  const inspector = new PdfInspector();
  const doc = await inspector.open(imageExportPdf({ data: jpeg, filter: 'DCTDecode', height: 1, width: 1 }).bytes);
  const object = doc.objects.find((candidate) => {
    return candidate.id === '6 0';
  })!;

  expect(imageDownloadPlan(object, new Map())).toMatchObject({
    filename: 'image-6-0.jpg',
    format: 'jpeg',
  });
  expect(inspector.readStream(object.id, 'decoded').error).toMatch(/DCTDecode/);
  expect(inspector.readStream(object.id, 'decoded', 'download').error).toMatch(/DCTDecode/);
  const result = inspector.readStream(object.id, 'decoded', 'image');

  expect(result.error).toBeUndefined();
  expect(result.encoding).toBe('jpeg');
  expect(result.bytes).toEqual(new Uint8Array(jpeg));
  expect(inspector.readStream('4 0', 'decoded', 'image').error).toMatch(/not an image/);
});

it('saves a JPEG that also has a /Crypt filter', async () => {
  const jpeg = Buffer.from([255, 216, 255, 217]);
  const inspector = new PdfInspector();
  const fixture = imageExportPdf({ data: jpeg, filter: 'Crypt /DCTDecode', height: 1, width: 1 });
  const bytes = Buffer.from(
    Buffer.from(fixture.bytes).toString('latin1').replace('/Filter /Crypt /DCTDecode', '/Filter[/Crypt/DCTDecode]'),
    'latin1'
  );
  const document = await inspector.open(new Uint8Array(bytes));
  const object = document.objects.find((candidate) => {
    return candidate.id === '6 0';
  })!;

  expect(object.stream?.filters).toEqual(['Crypt', 'DCTDecode']);
  expect(imageDownloadPlan(object, new Map()).format).toBe('jpeg');
  expect(inspector.readStream(object.id, 'decoded', 'image')).toMatchObject({ bytes: new Uint8Array(jpeg), encoding: 'jpeg' });
});

it.each(['/ASCII85Decode /DCTDecode', '/A85 /DCT', '/ASCII85Decode /JPXDecode'])(
  'has no export for an image with the filters %s',
  async (filters) => {
    const fixture = imageExportPdf({ data: Buffer.from('~>'), filter: 'PLACEHOLDER', height: 1, width: 1 });
    const bytes = Buffer.from(Buffer.from(fixture.bytes).toString('latin1').replace('/PLACEHOLDER', `[${filters}]`), 'latin1');
    const document = await new PdfInspector().open(new Uint8Array(bytes));
    const object = document.objects.find((candidate) => {
      return candidate.id === '6 0';
    })!;

    expect(() => {
      return imageDownloadPlan(object, new Map());
    }).toThrow("it's stored in a format this app can't convert.");
  }
);

it('rejects unsupported formats and excessive PNG dimensions', async () => {
  for (const [options, reason] of [
    [{ data: Buffer.from([0]), filter: 'JPXDecode' }, /format/],
    [{ height: 1, width: 5000 }, /too large/],
  ] as const) {
    const doc = await new PdfInspector().open(imageExportPdf(options).bytes);

    expect(() => {
      return imageDownloadPlan(
        doc.objects.find((candidate) => {
          return candidate.id === '6 0';
        })!,
        new Map()
      );
    }).toThrow(reason);
  }
});

it('can save a JPEG that has no preview', async () => {
  const doc = await new PdfInspector().open(
    imageExportPdf({ data: Buffer.from([255, 216, 255, 217]), extra: '/Decode [1 0 1 0 1 0]', filter: 'DCTDecode', height: 1, width: 1 })
      .bytes
  );
  const object = doc.objects.find((candidate) => {
    return candidate.id === '6 0';
  })!;

  expect(imageDownloadPlan(object, new Map())).toEqual({
    converted: false,
    filename: 'image-6-0.jpg',
    format: 'jpeg',
    pixels: undefined,
    problem: 'the PDF changes its colours when it draws it.',
  });
});

it.each(['Lab ', 'GRAY'])('refuses a three-channel image whose colour profile is for "%s"', async (space) => {
  const profile = `<< /N 3 /Length 20 >>\nstream\n${' '.repeat(16)}${space}\nendstream`;
  const inspector = new PdfInspector();
  const fixture = imageExportPdf({ height: 1, more: [[7, profile]], width: 1 });
  const bytes = Buffer.from(
    Buffer.from(fixture.bytes).toString('latin1').replace('/ColorSpace /DeviceRGB', '/ColorSpace[/ICCBased 7 0 R]'),
    'latin1'
  );
  const doc = await inspector.open(new Uint8Array(bytes));
  const objects = new Map(
    doc.objects.map((record) => {
      return [record.id, record];
    })
  );
  const read = (purpose: 'image' | 'download') => {
    return async (id: string) => {
      return inspector.readStream(id, 'decoded', purpose);
    };
  };

  expect(imageDownloadPlan(objects.get('6 0')!, objects)).toMatchObject({ pixels: { image: { channels: 3, profile: '7 0' } } });
  await expect(buildImageFile('6 0', imageDownloadPlan(objects.get('6 0')!, objects), read('image'), read('download'))).rejects.toThrow(
    /colours are stored in a way/
  );
});

it('refuses samples that do not fill the image, says when a row was cut off, and leaves out extra ones', async () => {
  const inspector = new PdfInspector();
  const doc = await inspector.open(imageExportPdf({ height: 1, width: 2 }).bytes);
  const { image } = imageDownloadPlan(
    doc.objects.find(({ id }) => {
      return id === '6 0';
    })!,
    new Map()
  ).pixels!;
  const result = inspector.readStream('6 0', 'decoded', 'image');

  await expect(readSamples(image!, { ...result, bytes: new Uint8Array(5) }, download(inspector))).rejects.toThrow(
    "its data doesn't match its size."
  );
  await expect(
    readSamples(image!, { ...result, bytes: new Uint8Array(5), warning: 'The last row is cut off.' }, download(inspector))
  ).rejects.toThrow("its data doesn't match its size. The last row is cut off.");

  // The worker copies all of the memory behind the samples, so it must not hold the extra ones.
  const { bytes } = await readSamples(image!, { ...result, bytes: Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8) }, download(inspector));

  expect([...new Uint8Array(bytes.buffer)]).toEqual([1, 2, 3, 4, 5, 6]);
});

it('refuses a palette that cannot be read', async () => {
  const inspector = new PdfInspector();
  const doc = await inspector.open(imageExportPdf({ height: 1, width: 1 }).bytes);
  const { image } = imageDownloadPlan(
    doc.objects.find(({ id }) => {
      return id === '6 0';
    })!,
    new Map()
  ).pixels!;
  const result = { ...inspector.readStream('6 0', 'decoded', 'image'), bytes: new Uint8Array(1) };

  await expect(readSamples({ ...image!, palette: { id: '99 0', last: 1 } }, result, download(inspector))).rejects.toThrow();
  await expect(
    readSamples({ ...image!, palette: { bytes: new Uint8Array(0), id: '', last: 1 } }, result, download(inspector))
  ).rejects.toThrow("its list of colours couldn't be read.");
});
