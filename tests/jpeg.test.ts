import { describe, expect, it } from 'vitest';

import { previewJpeg } from '../src/lib/pdf/jpeg';
import { growth, LINEAR_GROWTH } from './growth';

const segment = (marker: number, ...data: number[]) => {
  return [0xff, marker, (data.length + 2) >> 8, (data.length + 2) & 255, ...data];
};

const text = (value: string) => {
  return [...Buffer.from(value, 'latin1')];
};

const frame = (width: number, height: number, channels = 3, marker = 0xc0, bits = 8) => {
  return segment(
    marker,
    bits,
    height >> 8,
    height & 255,
    width >> 8,
    width & 255,
    channels,
    ...Array.from({ length: channels * 3 }, () => {
      return 0;
    })
  );
};

const START = [0xff, 0xd8];
const TABLE = segment(0xdb, 1, 2, 3);
const JFIF = segment(0xe0, ...text('JFIF\0'), 1, 1, 0, 0, 1, 0, 1, 0, 0);
const ADOBE = segment(0xee, ...text('Adobe'), 0, 100, 0, 0, 0, 0, 0);
const EXIF = segment(0xe1, ...text('Exif\0\0rotated'));
const PROFILE = segment(0xe2, ...text('ICC_PROFILE\0'));
const COMMENT = segment(0xfe, ...text('hello'));
const DATA = [...segment(0xda, 1, 2, 3), 10, 20, 0xff, 0, 30];
const END = [0xff, 0xd9];

const plan = (width = 16, height = 8, channels = 3) => {
  return { channels, height, width };
};

const preview = async (parts: number[][], wanted = plan()) => {
  return [...new Uint8Array(await previewJpeg(new Uint8Array(parts.flat()), wanted).arrayBuffer())];
};

describe('the JPEG a preview decodes', () => {
  it('leaves out the rotation, the colour profile and comments, and keeps the rest', async () => {
    expect(await preview([START, JFIF, EXIF, PROFILE, COMMENT, TABLE, frame(16, 8), DATA, END])).toEqual(
      [START, JFIF, TABLE, frame(16, 8), DATA, END].flat()
    );
  });

  it('keeps the segment that PDFium reads the colours by', async () => {
    expect(await preview([START, JFIF, ADOBE, frame(16, 8), DATA, END])).toEqual([START, JFIF, frame(16, 8), DATA, END].flat());
    expect(await preview([START, ADOBE, frame(16, 8), DATA, END])).toEqual([START, ADOBE, frame(16, 8), DATA, END].flat());
    expect(await preview([START, JFIF, ADOBE, frame(16, 8, 4), DATA, END], plan(16, 8, 4))).toEqual(
      [START, ADOBE, frame(16, 8, 4), DATA, END].flat()
    );
  });

  it('allows padding between segments and bytes after the end', async () => {
    expect(await preview([START, [0xff], TABLE, [0], frame(16, 8), DATA, END, [10]])).toEqual(
      [START, TABLE, frame(16, 8), DATA, END, [10]].flat()
    );
  });

  it.each([
    ['is cut off', [START, frame(16, 8), DATA]],
    ['ends in its header', [START, frame(16, 8)]],
    ['has its end marker only in an embedded thumbnail', [START, segment(0xe1, ...END), frame(16, 8), DATA]],
    ['has no size', [START, DATA, END]],
    ['has two sizes', [START, frame(16, 8), frame(8000, 8000), DATA, END]],
    ['has a segment longer than the file', [START, [0xff, 0xe1, 0xff, 0xff], frame(16, 8), DATA, END]],
    ['has too little data for its size', [START, frame(8000, 8000), DATA, END]],
    ['is empty', [START, END]],
  ])('refuses one that %s', async (_, parts) => {
    await expect(preview(parts, plan(8000, 8000))).rejects.toThrow('its data is cut off or damaged.');
  });

  it.each([0xc0, 0xc1, 0xc2])('shows one with the frame marker %i', async (marker) => {
    const file = [START, frame(16, 8, 3, marker), DATA, END];

    expect(await preview(file)).toEqual(file.flat());
  });

  it.each([
    ['uses arithmetic coding', frame(16, 8, 3, 0xc9)],
    ['is lossless', frame(16, 8, 3, 0xc3)],
    ['has 12 bits per channel', frame(16, 8, 3, 0xc1, 12)],
  ])('refuses one that %s, and does not call it damaged', async (_, header) => {
    await expect(preview([START, header, DATA, END])).rejects.toThrow("it's a kind of JPEG that this app can't show as the page does.");
  });

  it.each([
    ['size', plan(8, 8)],
    ['channels', plan(16, 8, 1)],
  ])('refuses one whose %s the PDF gives otherwise', async (_, wanted) => {
    await expect(preview([START, frame(16, 8), DATA, END], wanted)).rejects.toThrow("its data doesn't match what the PDF says about it.");
  });

  it('refuses one with thousands of empty segments', () => {
    const empty = Array.from({ length: 2000 }, () => {
      return [0xff, 0xdb, 0, 2];
    }).flat();
    const bytes = new Uint8Array([...START, ...empty, ...frame(16, 8), ...DATA, ...END]);

    expect(() => {
      return previewJpeg(bytes, plan());
    }).toThrow('its data is cut off or damaged.');
  });

  it('checks a long file without an end marker in one pass', async () => {
    const withoutEnd = (size: number) => {
      const bytes = new Uint8Array(size).fill(0xd9);

      bytes.set([START, frame(16, 8), DATA].flat());

      return bytes;
    };

    expect(
      await growth(4 * 1024 * 1024, withoutEnd, (bytes) => {
        for (let repeat = 0; repeat < 30; repeat++) {
          expect(() => {
            return previewJpeg(bytes, plan());
          }).toThrow('its data is cut off or damaged.');
        }
      })
    ).toBeLessThan(LINEAR_GROWTH);
  });
});
