import type { TrailingData } from './types';

// Imported by the inspector, which plain Node also runs in the corpus probe, so this module imports nothing.
const EOF_MARKER = [0x25, 0x25, 0x45, 0x4f, 0x46];
// PDF whitespace: NUL, tab, line feed, form feed, carriage return and space.
const WHITESPACE = new Set([0x00, 0x09, 0x0a, 0x0c, 0x0d, 0x20]);

const markerAt = (bytes: Uint8Array, offset: number) => {
  return EOF_MARKER.every((byte, index) => {
    return bytes[offset + index] === byte;
  });
};

export const trailingData = function trailingData(bytes: Uint8Array): TrailingData {
  let eof = bytes.length - EOF_MARKER.length;

  while (eof >= 0 && !markerAt(bytes, eof)) {
    eof--;
  }

  if (eof < 0) {
    return {};
  }

  let start = eof + EOF_MARKER.length;

  while (start < bytes.length && WHITESPACE.has(bytes[start])) {
    start++;
  }

  return start < bytes.length ? { eof, range: { end: bytes.length, start } } : { eof };
};
