import type { Picture } from '../lib/pdf/image-pixels';

import { picturePixels } from '../lib/pdf/image-pixels';

/** A file to decode and scale, a picture to make the pixels of, or a file whose transparency is in the picture. */
export type ImageRequest = { blob?: Blob; height: number; picture?: Picture; width: number };

const decode = async (blob: Blob, resizeWidth: number, resizeHeight: number) => {
  // Firefox tells the type from the blob's first part, and a JPEG's can be too short for that, so the parts are joined.
  const file = new Blob([await blob.arrayBuffer()], { type: blob.type });

  return createImageBitmap(file, { resizeHeight, resizeQuality: 'high', resizeWidth });
};

/** Empty pixels to fill in, or a JPEG's from the browser. */
const startingPixels = (width: number, height: number, bitmap?: ImageBitmap) => {
  if (!bitmap) {
    return new ImageData(width, height);
  }

  const context = new OffscreenCanvas(width, height).getContext('2d')!;

  context.drawImage(bitmap, 0, 0);

  return context.getImageData(0, 0, width, height);
};

const convert = (picture: Picture, bitmap?: ImageBitmap) => {
  const image = startingPixels(picture.width, picture.height, bitmap);

  picturePixels(picture, image.data);

  return image;
};

/**
 * Decodes, scales and converts an image away from the page, which WebKit would otherwise freeze for as long as a large one takes.
 * Answers undefined when the browser can't decode a file, and null when it can't make the pixels, which can work another time.
 */
self.addEventListener('message', async ({ data: { blob, height, picture, width } }: MessageEvent<ImageRequest>) => {
  let bitmap: ImageBitmap | undefined;

  try {
    bitmap = blob && (await decode(blob, width, height));
    const image = picture ? convert(picture, bitmap) : bitmap!;

    self.postMessage(image, { transfer: [image instanceof ImageData ? image.data.buffer : image] });
  } catch {
    self.postMessage(blob && !bitmap ? undefined : null);
  }
});
