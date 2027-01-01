import type { ImageRequest } from '../workers/image.worker';
import type { imageDownloadPlan } from './pdf/image-download';
import type { Picture, Samples } from './pdf/image-pixels';
import type { ImagePlan, SamplePlan } from './pdf/resource-tools';
import type { ExtractStream, StreamResult } from './pdf/types';

import { colourTable, rowBytes } from './pdf/image-pixels';
import { previewJpeg } from './pdf/jpeg';

type ExtractImage = (id: string) => Promise<StreamResult>;

/** The browser's canvas, PNG encoder or worker failed, not the image data, so a later attempt can succeed. */
export class ImageCanvasError extends Error {}

export const queueImageWork = function queueImageWork<T>(work: () => Promise<T>): Promise<T> {
  const next = imageWork.then(work, work);

  imageWork = next.catch(() => {});

  return next;
};

/** A profile's header names its colours, which can be Lab. One that can't be read is ignored, as PDF readers do. */
const checkProfile = async ({ channels, profile }: SamplePlan, extractStream: ExtractStream) => {
  const space = profile ? String.fromCharCode(...(await extractStream(profile)).bytes.subarray(16, 20)) : '';

  if (space && space !== { 1: 'GRAY', 3: 'RGB ', 4: 'CMYK' }[channels]) {
    throw new Error("its colours are stored in a way this app can't convert.");
  }
};

/**
 * An image's or a mask's data and what it stands for. Data after the last row is ignored, as PDF readers do: some versions of pdfTeX
 * write masks with twice the data they need. When the last predictor row was cut off, the error says so.
 */
export const readSamples = async (plan: SamplePlan, { bytes, warning }: StreamResult, extractStream: ExtractStream): Promise<Samples> => {
  const { bits, height, palette, swapped, width } = plan;
  const channels = palette ? 1 : plan.channels;
  const needed = rowBytes({ bits, channels, width }) * height;

  if (bytes.length < needed) {
    throw new Error(`its data doesn't match its size.${warning ? ` ${warning}` : ''}`);
  }

  await checkProfile(plan, extractStream);
  const colours = palette && (palette.bytes ?? (await extractStream(palette.id)).bytes).subarray(0, (palette.last + 1) * plan.channels);

  if (colours?.length === 0) {
    throw new Error("its list of colours couldn't be read.");
  }

  // The worker gets a copy of all the memory behind the bytes, so extra data is cut off in a copy of its own.
  const samples = bytes.length > needed ? bytes.slice(0, needed) : bytes;

  return { bits, bytes: samples, channels, colours: colourTable(bits, swapped, plan.channels, colours), height, width };
};

const readImage = async (id: string, extractImage: ExtractImage) => {
  const result = await extractImage(id);

  if (result.error) {
    throw new Error(`its data couldn't be read. ${result.error}`);
  }

  if (result.truncated) {
    throw new Error('its data is incomplete.');
  }

  return result;
};

const jpegFile = ({ bytes, encoding }: StreamResult) => {
  if (encoding !== 'jpeg' || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    throw new Error("its data isn't a JPEG file.");
  }

  return new Blob([new Uint8Array(bytes)], { type: 'image/jpeg' });
};

/** The pixels of a PNG. The browser decodes a JPEG's, and the worker adds the transparency. */
const convert = async (
  { height, image, key, mask, width }: ImagePlan,
  result: StreamResult,
  extractImage: ExtractImage,
  extractStream: ExtractStream
) => {
  const jpeg = image?.jpeg && (await decodable(image, jpegFile(result), extractStream));
  const picture: Picture = { height, key, width };

  if (image && !jpeg) {
    picture.image = await readSamples(image, result, extractStream);
  }

  if (mask) {
    picture.mask = await readSamples(mask, image ? await readImage(mask.id, extractImage) : result, extractStream);
  }

  return inWorker<ImageData>({ blob: jpeg || undefined, height, picture, width });
};

/** The file to save: the JPEG as it is in the PDF, or a PNG. */
export const buildImageFile = async function buildImageFile(
  id: string,
  plan: ReturnType<typeof imageDownloadPlan>,
  extractImage: ExtractImage,
  extractStream: ExtractStream
) {
  const result = await readImage(id, extractImage);

  if (plan.format === 'jpeg') {
    return { blob: jpegFile(result), filename: plan.filename, note: undefined };
  }

  const image = await convert(plan.pixels, result, extractImage, extractStream);
  const canvas = document.createElement('canvas');

  try {
    canvas.width = plan.pixels.width;
    canvas.height = plan.pixels.height;
    const context = canvas.getContext('2d');

    if (!context) {
      throw new Error('The browser could not export this image.');
    }

    context.putImageData(image, 0, 0);
    const blob = await new Promise<Blob>((resolve, reject) => {
      return canvas.toBlob((value) => {
        return value ? resolve(value) : reject(new Error('The browser could not encode a PNG.'));
      }, 'image/png');
    });

    return { blob, filename: plan.filename, note: result.warning };
  } catch (reason) {
    throw new ImageCanvasError(reason instanceof Error ? reason.message : 'The browser could not export this image.', { cause: reason });
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
};

const inWorker = <T extends ImageBitmap | ImageData>(request: ImageRequest) => {
  const worker = new Worker(new URL('../workers/image.worker.ts', import.meta.url), { type: 'module' });

  let timer: ReturnType<typeof setTimeout>;

  return new Promise<T>((resolve, reject) => {
    worker.addEventListener('message', ({ data }: MessageEvent<T | null | undefined>) => {
      const damaged = new Error("the browser couldn't read it. Its data may be damaged.");

      return data ? resolve(data) : reject(data === null ? new ImageCanvasError('the browser could not convert it.') : damaged);
    });

    worker.addEventListener('error', () => {
      return reject(new ImageCanvasError("part of the app couldn't load. Reload the page and open the PDF again."));
    });

    // Everything else waits for this image, and a phone short of memory can stop the worker without an error.
    timer = setTimeout(() => {
      return reject(new ImageCanvasError('the browser took too long to read it.'));
    }, 60_000);

    worker.postMessage(request);
  }).finally(() => {
    clearTimeout(timer);
    worker.terminate();
  });
};

/** The JPEG for the browser to decode, once its colours are known to be right. */
const decodable = async (plan: SamplePlan, file: Blob, extractStream: ExtractStream) => {
  await checkProfile(plan, extractStream);

  return previewJpeg(new Uint8Array(await file.arrayBuffer()), plan);
};

export const imageThumbnail = async function imageThumbnail(plan: ImagePlan, file: Blob, extractStream: ExtractStream) {
  const blob = plan.image && file.type === 'image/jpeg' ? await decodable(plan.image, file, extractStream) : file;
  const scale = Math.min(1, 160 / Math.max(plan.width, plan.height));
  const width = Math.max(1, Math.round(plan.width * scale));
  const height = Math.max(1, Math.round(plan.height * scale));
  const bitmap = await inWorker<ImageBitmap>({ blob, height, width });
  const canvas = document.createElement('canvas');

  try {
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');

    if (!context) {
      throw new Error('The browser could not create an image preview.');
    }

    context.drawImage(bitmap, 0, 0);

    return await new Promise<Blob>((resolve, reject) => {
      return canvas.toBlob((value) => {
        return value ? resolve(value) : reject(new Error('The browser could not create an image preview.'));
      }, 'image/png');
    });
  } finally {
    bitmap.close();
    canvas.width = 0;
    canvas.height = 0;
  }
};

// Serialize canvas work so a list of large images cannot allocate all surfaces at once.
let imageWork: Promise<unknown> = Promise.resolve();
