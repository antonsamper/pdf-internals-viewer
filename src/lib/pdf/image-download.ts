import type { ImagePlan } from './resource-tools';
import type { PdfObjectRecord, StreamResult } from './types';

import { hasSubtype } from './navigation';
import { imagePlan, imageRgba } from './resource-tools';

const JPEG_FILTERS = new Set(['DCTDecode', 'DCT']);
const PNG_FILTERS = new Set(['FlateDecode', 'Fl', 'ASCIIHexDecode', 'AHx', 'ASCII85Decode', 'A85']);

export const imageDownloadPlan = function imageDownloadPlan(object: PdfObjectRecord, objects: Map<string, PdfObjectRecord>) {
  if (!object.stream || !hasSubtype(object, 'Image')) {
    throw new Error('This object is not an image stream.');
  }

  const filename = `image-${object.id.replace(/ /g, '-')}`;

  // A /Crypt filter doesn't change the image. Reading the stream fails when it names a crypt filter that isn't supported.
  const filters = object.stream.filters.filter((filter) => {
    return filter !== 'Crypt';
  });

  if (filters.length === 1 && JPEG_FILTERS.has(filters[0])) {
    return { filename: `${filename}.jpg`, format: 'jpeg' as const, ...jpegPreview(object, objects) };
  }

  if (
    !filters.every((filter) => {
      return PNG_FILTERS.has(filter);
    })
  ) {
    throw new Error("it's stored in a format this app can't convert.");
  }

  return { filename: `${filename}.png`, format: 'png' as const, pixels: imagePlan(object, objects), problem: undefined };
};

/** A JPEG can be saved whether or not it can be previewed. */
const jpegPreview = (object: PdfObjectRecord, objects: Map<string, PdfObjectRecord>) => {
  try {
    return { pixels: imagePlan(object, objects, true), problem: undefined };
  } catch (error) {
    return { pixels: undefined, problem: error instanceof Error ? error.message : '' };
  }
};

/** The pixels of a PNG export. When they don't fit the image because its last predictor row was cut off, the error says so. */
export const exportPixels = (plan: ImagePlan, { bytes, warning }: StreamResult) => {
  try {
    return imageRgba(plan, bytes);
  } catch (error) {
    throw warning && error instanceof Error ? new Error(`${error.message} ${warning}`, { cause: error }) : error;
  }
};
