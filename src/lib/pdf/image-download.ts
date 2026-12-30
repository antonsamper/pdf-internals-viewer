import type { PdfObjectRecord, StreamResult } from './types';

import { MAX_FILTER_CHAIN } from './limits';
import { hasSubtype } from './navigation';
import { imagePlan, imageRgba } from './resource-tools';

const JPEG_FILTERS = new Set(['DCTDecode', 'DCT']);

export const imageDownloadPlan = function imageDownloadPlan(object: PdfObjectRecord) {
  if (!object.stream || !hasSubtype(object, 'Image')) {
    throw new Error('This object is not an image stream.');
  }

  const filename = `image-${object.id.replace(/ /g, '-')}`;

  // A /Crypt filter doesn't change the image. Reading the stream fails when it names a crypt filter that isn't supported.
  const filters = object.stream.filters.filter((filter) => {
    return filter !== 'Crypt';
  });

  const jpeg = filters.find((filter) => {
    return JPEG_FILTERS.has(filter);
  });

  if (jpeg && filters.length === 1) {
    return { filename: `${filename}.jpg`, format: 'jpeg' as const };
  }

  const supported = new Set(['FlateDecode', 'Fl', 'ASCIIHexDecode', 'AHx', 'ASCII85Decode', 'A85']);
  const unsupported = filters.find((filter) => {
    return !supported.has(filter) && !JPEG_FILTERS.has(filter);
  });

  if (unsupported) {
    throw new Error(`Image export unavailable: /${unsupported} is not supported for this image. Inspect its stream instead.`);
  }

  if (jpeg) {
    const shown = filters.slice(0, MAX_FILTER_CHAIN).map((filter) => {
      return `/${filter}`;
    });
    const more = filters.length > shown.length ? ', …' : '';

    throw new Error(
      `Image export unavailable: the filter combination ${shown.join(', ')}${more} is not supported for this image, although /${jpeg} on its own is. Inspect its stream instead.`
    );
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
