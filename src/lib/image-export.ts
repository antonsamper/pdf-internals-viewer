import type { ImagePlan } from './pdf/resource-tools';
import type { ExtractStream, PdfObjectRecord, StreamResult } from './pdf/types';

import { exportPixels, imageDownloadPlan } from './pdf/image-download';
import { previewJpeg } from './pdf/jpeg';

/** The browser's canvas or PNG encoder failed, not the image data, so a later attempt can succeed. */
export class ImageCanvasError extends Error {}

export const queueImageWork = function queueImageWork<T>(work: () => Promise<T>): Promise<T> {
  const next = imageWork.then(work, work);

  imageWork = next.catch(() => {});

  return next;
};

/** A profile's header names its colours, which can be Lab. One that can't be read is ignored, as PDF readers do. */
const checkProfile = async ({ channels, profile }: ImagePlan, extractStream: ExtractStream) => {
  const space = profile ? String.fromCharCode(...(await extractStream(profile)).bytes.subarray(16, 20)) : '';

  if (space && space !== { 1: 'GRAY', 3: 'RGB ', 4: 'CMYK' }[channels]) {
    throw new Error("its colours are stored in a way this app can't convert.");
  }
};

export const buildImageFile = async function buildImageFile(
  object: PdfObjectRecord,
  objects: Map<string, PdfObjectRecord>,
  extractImage: (id: string) => Promise<StreamResult>,
  extractStream: ExtractStream
) {
  const plan = imageDownloadPlan(object, objects);
  const result = await extractImage(object.id);

  if (result.error) {
    throw new Error(`its data couldn't be read. ${result.error}`);
  }

  if (result.truncated) {
    throw new Error('its data is incomplete.');
  }

  if (plan.format === 'jpeg') {
    if (result.encoding !== 'jpeg' || result.bytes[0] !== 0xff || result.bytes[1] !== 0xd8) {
      throw new Error("its data isn't a JPEG file.");
    }

    return {
      blob: new Blob([new Uint8Array(result.bytes)], { type: 'image/jpeg' }),
      filename: plan.filename,
      note: undefined,
    };
  }

  await checkProfile(plan.pixels, extractStream);
  const pixels = exportPixels(plan.pixels, result);
  const canvas = document.createElement('canvas');

  try {
    canvas.width = plan.pixels.width;
    canvas.height = plan.pixels.height;
    const context = canvas.getContext('2d');

    if (!context) {
      throw new Error('The browser could not export this image.');
    }

    const data = context.createImageData(canvas.width, canvas.height);

    data.data.set(pixels);
    context.putImageData(data, 0, 0);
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

const scaledBitmap = (blob: Blob, width: number, height: number) => {
  const worker = new Worker(new URL('../workers/image.worker.ts', import.meta.url), { type: 'module' });

  return new Promise<ImageBitmap>((resolve, reject) => {
    worker.addEventListener('message', ({ data }: MessageEvent<ImageBitmap | undefined>) => {
      return data ? resolve(data) : reject(new Error("the browser couldn't read it. Its data may be damaged."));
    });

    worker.addEventListener('error', () => {
      return reject(new Error("the preview couldn't load. Reload the page and open the PDF again."));
    });

    // Everything else waits for this image, and a phone short of memory can stop the worker without an error.
    AbortSignal.timeout(60_000).addEventListener('abort', () => {
      return reject(new Error('the browser took too long to read it.'));
    });

    worker.postMessage({ blob, height, width });
  }).finally(() => {
    return worker.terminate();
  });
};

export const imageThumbnail = async function imageThumbnail(plan: ImagePlan, file: Blob, extractStream: ExtractStream) {
  await checkProfile(plan, extractStream);
  const blob = file.type === 'image/jpeg' ? previewJpeg(new Uint8Array(await file.arrayBuffer()), plan) : file;
  const scale = Math.min(1, 160 / Math.max(plan.width, plan.height));
  const width = Math.max(1, Math.round(plan.width * scale));
  const height = Math.max(1, Math.round(plan.height * scale));
  const bitmap = await scaledBitmap(blob, width, height);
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
