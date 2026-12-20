import type { ByteRange } from './types';

const PREVIEW_BYTES = 32;

/** The first bytes at the `startxref` offset, or undefined when the offset is outside the file. */
export const startXrefRange = (startXref: number, byteCount: number): ByteRange | undefined => {
  if (startXref >= byteCount) {
    return undefined;
  }

  return { end: Math.min(byteCount, startXref + PREVIEW_BYTES), start: startXref };
};
