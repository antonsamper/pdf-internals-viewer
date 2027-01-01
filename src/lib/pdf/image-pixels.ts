/** The stored samples of an image or a mask, and what each stands for. */
export interface Samples {
  bits: number;
  bytes: Uint8Array;
  channels: number;
  /** The red, green and blue of each value a sample can have. Three-channel samples each use one of them. */
  colours: Uint8Array;
  height: number;
  width: number;
}

export interface Picture {
  height: number;
  /** Left out for a shape, which has no colour of its own and is drawn in black. */
  image?: Samples;
  /** The lowest and highest sample of each channel that stand for transparent. */
  key?: number[];
  /** Its reds are how opaque the picture is. */
  mask?: Samples;
  width: number;
}

/** Each row starts on a whole byte. */
export const rowBytes = ({ bits, channels, width }: Pick<Samples, 'bits' | 'channels' | 'width'>) => {
  return Math.ceil((width * channels * bits) / 8);
};

/** The colours of the values a sample can have, from a palette or else from black to white. A value past the palette's end is black. */
export const colourTable = (bits: number, swapped: boolean, channels: number, palette?: Uint8Array) => {
  const last = 2 ** bits - 1;

  return Uint8Array.from({ length: (last + 1) * 3 }, (_, index) => {
    const stored = Math.floor(index / 3);
    const value = swapped ? last - stored : stored;

    return palette ? palette[value * channels + ((index % 3) % channels)] : (value * 255) / last;
  });
};

/** Calls `visit` for each pixel of a picture with a reader for the samples there. Samples of a smaller image are repeated. */
const eachPixel = (samples: Samples, { height, width }: Picture, visit: (at: number, sample: (channel: number) => number) => void) => {
  const { bits, bytes, channels } = samples;
  const stride = rowBytes(samples);
  const last = 2 ** bits - 1;
  let row = 0;
  let first = 0;

  const sample = (channel: number) => {
    const bit = (first + channel) * bits;

    return (bytes[row + (bit >> 3)] >> (8 - bits - (bit & 7))) & last;
  };

  for (let y = 0, at = 0; y < height; y++) {
    row = Math.floor((y * samples.height) / height) * stride;

    for (let x = 0; x < width; x++, at += 4) {
      first = Math.floor((x * samples.width) / width) * channels;
      visit(at, sample);
    }
  }
};

/** Fills in a picture's RGBA pixels. A JPEG's have their colours already, from the browser. */
export const picturePixels = (picture: Picture, pixels: Uint8ClampedArray) => {
  const { image, key, mask } = picture;

  if (image) {
    const { channels, colours } = image;

    eachPixel(image, picture, (at, sample) => {
      let clear = key !== undefined;

      for (let channel = 0; channel < 3; channel++) {
        const value = sample(channel % channels);

        pixels[at + channel] = colours[value * 3 + channel];
        clear &&= value >= key![(channel % channels) * 2] && value <= key![(channel % channels) * 2 + 1];
      }

      pixels[at + 3] = clear ? 0 : 255;
    });
  }

  if (mask) {
    eachPixel(mask, picture, (at, sample) => {
      pixels[at + 3] = mask.colours[sample(0) * 3];
    });
  }
};
