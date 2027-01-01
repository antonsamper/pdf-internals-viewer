import type { PdfObjectRecord } from './types';

import { hasSubtype } from './navigation';
import { imagePlan, isConvertible } from './resource-tools';

const JPEG_FILTERS = new Set(['DCTDecode', 'DCT']);

/** How to save an image. A JPEG can't be transparent, so one with a mask is converted to a PNG unless `original` is set. */
export const imageDownloadPlan = function imageDownloadPlan(
  object: PdfObjectRecord,
  objects: Map<string, PdfObjectRecord>,
  original = false
) {
  if (!object.stream || !hasSubtype(object, 'Image')) {
    throw new Error('This object is not an image stream.');
  }

  const filename = `image-${object.id.replace(/ /g, '-')}`;

  const filters = object.stream.filters.filter((filter) => {
    return filter !== 'Crypt';
  });

  if (filters.length === 1 && JPEG_FILTERS.has(filters[0])) {
    const { pixels, problem } = jpegPreview(object, objects, original);

    return pixels?.mask
      ? { converted: true, filename: `${filename}.png`, format: 'png' as const, pixels, problem }
      : { converted: false, filename: `${filename}.jpg`, format: 'jpeg' as const, pixels, problem };
  }

  if (!isConvertible(object)) {
    throw new Error("it's stored in a format this app can't convert.");
  }

  return { converted: false, filename: `${filename}.png`, format: 'png' as const, pixels: imagePlan(object, objects), problem: undefined };
};

/** A JPEG can be saved whether or not it can be previewed. */
const jpegPreview = (object: PdfObjectRecord, objects: Map<string, PdfObjectRecord>, opaque: boolean) => {
  try {
    return { pixels: imagePlan(object, objects, true, opaque), problem: undefined };
  } catch (error) {
    return { pixels: undefined, problem: error instanceof Error ? error.message : '' };
  }
};
