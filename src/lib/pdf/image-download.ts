import type { PdfObjectRecord, StreamResult } from './types';

import { hasSubtype } from './navigation';
import { imagePlan, imageRgba } from './resource-tools';

export const imageDownloadPlan = function imageDownloadPlan(object: PdfObjectRecord) {
  if (!object.stream || !hasSubtype(object, 'Image')) {
    throw new Error('This object is not an image stream.');
  }

  const filename = `image-${object.id.replace(/ /g, '-')}`;

  // A /Crypt filter doesn't change the image. Reading the stream fails when it names a crypt filter that isn't supported.
  const filters = object.stream.filters.filter((filter) => {
    return filter !== 'Crypt';
  });

  if (filters.length === 1 && ['DCTDecode', 'DCT'].includes(filters[0])) {
    return { filename: `${filename}.jpg`, format: 'jpeg' as const };
  }

  const supported = new Set(['FlateDecode', 'Fl', 'ASCIIHexDecode', 'AHx', 'ASCII85Decode', 'A85']);
  const unsupported = filters.find((filter) => {
    return !supported.has(filter);
  });

  if (unsupported) {
    throw new Error(`Image export unavailable: /${unsupported} is not supported for this image. Inspect its stream instead.`);
  }

  try {
    return {
      filename: `${filename}.png`,
      format: 'png' as const,
      pixels: imagePlan(object),
    };
  } catch (error) {
    throw new Error(
      (error instanceof Error ? error.message : 'Image export unavailable.').replace('Thumbnail unavailable:', 'Image export unavailable:'),
      { cause: error }
    );
  }
};

/** The pixels of a PNG export. When they don't fit the image because its last predictor row was cut off, the error says so. */
export const exportPixels = (plan: ReturnType<typeof imagePlan>, { bytes, warning }: StreamResult) => {
  try {
    return imageRgba(plan, bytes);
  } catch (error) {
    throw warning && error instanceof Error ? new Error(`${error.message} ${warning}`, { cause: error }) : error;
  }
};
