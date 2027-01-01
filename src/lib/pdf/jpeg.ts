import type { SamplePlan } from './resource-tools';

const isFrame = ([, marker]: Uint8Array) => {
  return marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
};

/** Lossless, hierarchical or arithmetic coding, or not 8 bits per channel. WebKit draws some that PDFium leaves black. */
const isUnusual = ([, marker, , , bits]: Uint8Array) => {
  return marker > 0xc2 || bits !== 8;
};

const hasEnd = (bytes: Uint8Array, start: number) => {
  let at = bytes.length - 1;

  while (at > start && !(bytes[at] === 0xd9 && bytes[at - 1] === 0xff)) {
    at--;
  }

  return at > start;
};

/** The tables before the image data, the named segments (JFIF, Adobe) and where the data starts. */
const readHeader = (bytes: Uint8Array) => {
  const tables: Uint8Array[] = [];
  const named = new Map<string, Uint8Array>();
  let start = 2;
  // Real headers have far fewer. Millions of empty segments in a crafted one would use up the page's memory.
  let left = 1000;

  while (left && start + 4 <= bytes.length && !(bytes[start] === 0xff && bytes[start + 1] === 0xda)) {
    const marker = bytes[start + 1];

    if (bytes[start] !== 0xff || marker === 0xff) {
      start++;
      continue;
    }

    const segment = bytes.subarray(start, start + 2 + bytes[start + 2] * 256 + bytes[start + 3]);

    left--;
    start += Math.max(4, segment.length);
    if (marker < 0xe0) {
      tables.push(segment);
    } else {
      named.set(`${marker} ${String.fromCharCode(...segment.subarray(4, 9))}`, segment);
    }
  }

  return { named, start: left ? start : bytes.length, tables };
};

/**
 * The JPEG for the browser to decode, or an error when it would look different from the page. A small file can claim to be huge, and
 * WebKit draws a cut-off one with grey where data is missing, so both are found here. The rotation and colour profile in the header are
 * left out: PDF readers ignore them, and browsers can't be told to.
 */
export const previewJpeg = (bytes: Uint8Array, plan: Pick<SamplePlan, 'channels' | 'height' | 'width'>) => {
  const { named, start, tables } = readHeader(bytes);
  const frames = tables.filter(isFrame);
  const [, , , , , h1, h2, w1, w2, channels] = frames[0] ?? [];
  const [height, width] = [h1 * 256 + h2, w1 * 256 + w2];

  if (frames.some(isUnusual)) {
    throw new Error("it's a kind of JPEG that this app can't show as the page does.");
  }

  // Every 8 × 8 block takes at least one bit.
  if (frames.length !== 1 || !hasEnd(bytes, start) || width * height > (bytes.length - start) * 512) {
    throw new Error('its data is cut off or damaged.');
  }

  if ([width, height, channels].join() !== [plan.width, plan.height, plan.channels].join()) {
    throw new Error("its data doesn't match what the PDF says about it.");
  }

  // With both, PDFium and Chromium read RGB by the JFIF segment, but WebKit goes by Adobe's.
  const colours = (channels === 3 && named.get('224 JFIF\0')) || named.get('238 Adobe');

  return new Blob([bytes.slice(0, 2), ...(colours ? [colours] : []), ...tables, bytes.subarray(start)] as BlobPart[], {
    type: 'image/jpeg',
  });
};
