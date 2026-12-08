import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { ByteTicker } from '@/components/home/byte-ticker';
import { Descent } from '@/components/home/descent';
import { Hero } from '@/components/home/hero';

// The home page presents its examples as real output from this sample, so they must match its bytes.
const file = readFileSync('public/samples/find-text-source.pdf');
const fileText = file.toString('latin1');
const streamStart = fileText.indexOf('stream\n') + 'stream\n'.length;
const decoded = inflateSync(file.subarray(streamStart, fileText.indexOf('\nendstream', streamStart)));
const decodedText = decoded.toString('latin1');

/** The text a reader sees, with tags removed and entities decoded. React escapes `<` in text, so every `<` opens a tag. */
const text = (element: Parameters<typeof renderToStaticMarkup>[0]) => {
  let inTag = false;
  let visible = '';

  for (const character of renderToStaticMarkup(element)) {
    if (character === '<' || character === '>') {
      inTag = character === '<';
    } else if (!inTag) {
      visible += character;
    }
  }

  return visible
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&#x27;', "'")
    .replaceAll('&amp;', '&');
};

const hex = (bytes: Uint8Array) => {
  return [...bytes]
    .map((byte) => {
      return byte.toString(16).toUpperCase().padStart(2, '0');
    })
    .join(' ');
};

const noop = () => {};

describe('home page examples', () => {
  it('shows the first bytes of the sample in the ticker', () => {
    const run = text(createElement(ByteTicker)).match(/^(?:[0-9A-F]{2} ?)+/)?.[0] ?? '';
    // The ticker repeats its bytes to loop, so each copy starts again at the file's %PDF header.
    const copies = run.split(/ ?(?=25 50 44 46 2D)/).filter(Boolean);

    expect(copies.length).toBeGreaterThan(1);
    for (const copy of copies) {
      expect(copy.split(' ').length).toBeGreaterThan(32);
      expect(copy).toBe(hex(file.subarray(0, copy.split(' ').length)));
    }
  });

  it('shows objects that appear in the sample as written', () => {
    const objects = new Set(
      text(createElement(ByteTicker))
        .split(/(?=\d+ 0 obj)/)
        .slice(1)
        .map((object) => {
          return object.slice(0, object.indexOf('endobj') + 'endobj'.length);
        })
    );

    expect(objects.size).toBe(3);
    for (const object of objects) {
      expect(fileText.replaceAll('\n', ' ')).toContain(object);
    }
  });

  it('shows drawing instructions from the decoded content stream', () => {
    const instructions = text(createElement(Hero, { onOpenFile: noop, onSample: noop })).match(/BT .+? ET/g) ?? [];

    expect(instructions).toHaveLength(4);
    for (const instruction of instructions) {
      expect(decodedText).toContain(instruction);
    }
  });

  it('shows the page object, the instruction and its decoded bytes at their offsets', () => {
    const descent = text(createElement(Descent));
    const rows = [...descent.matchAll(/0x([0-9A-F]{8})\s+((?:[0-9A-F]{2} ){7}[0-9A-F]{2})/g)];

    expect(descent).toContain(fileText.slice(fileText.indexOf('3 0 obj'), fileText.indexOf('\nendobj', fileText.indexOf('3 0 obj'))));
    expect(decodedText).toContain(descent.match(/BT \/F1 20 Tf.+? ET/)?.[0]);
    expect(rows).toHaveLength(3);
    for (const [, offset, bytes] of rows) {
      const start = Number.parseInt(offset!, 16);

      expect(bytes).toBe(hex(decoded.subarray(start, start + 8)));
    }
  });
});

describe('home page motion', () => {
  const css = readFileSync('src/styles/home-motion.css', 'utf8');

  it('lets the visitor pause every utility that loops', () => {
    const loops = css.split('@utility ').filter((utility) => {
      return utility.includes(' infinite');
    });

    expect(loops.length).toBeGreaterThan(0);
    for (const utility of loops) {
      expect(utility.includes('var(--home-play, running)') || utility.includes(":root[data-home-motion='paused'] &")).toBe(true);
    }
  });

  it('renders the pause button outside the hidden ticker rows', () => {
    const markup = renderToStaticMarkup(createElement(ByteTicker));
    const hidden = markup.slice(markup.indexOf('aria-hidden="true"'));

    expect(markup).toMatch(/<button[^>]*aria-label="Pause animations"[^>]*>/);
    expect(markup).toMatch(/<button[^>]*aria-pressed="false"[^>]*data-home-motion-control=""/);
    expect(hidden.slice(0, hidden.indexOf('</div></div>'))).not.toContain('<button');
  });
});
