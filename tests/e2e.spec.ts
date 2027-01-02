import type { FileChooser, Locator, Page, Request, Route } from '@playwright/test';

import { test, expect } from '@playwright/test';
import { mkdir, readdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { deflateSync } from 'node:zlib';

// @ts-expect-error local JavaScript fixture helpers have no declaration file
import {
  actionsPdf,
  attachmentScanPdf,
  crowdedNotesPdf,
  KEPT_OBJECT_BODIES,
  freedCatalogPdf,
  hybridConflictPdf,
  recoveredCatalogPdf,
  keptObjectPdf,
} from '../scripts/fixtures/action-fixtures.mjs';
// @ts-expect-error local JavaScript fixture helpers have no declaration file
import { encryptBody, PASSWORD_TRAILER } from '../scripts/fixtures/encrypt-fixture.mjs';
// @ts-expect-error local JavaScript fixture helpers have no declaration file
import {
  classicPdf,
  digitToUnicodePdf,
  deepKidsPdf,
  encryptedPdf,
  embeddedFilesPdf,
  flateChainPdf,
  imageExportPdf,
  incrementalPdf,
  inheritedNamesPdf,
  INHERITED_NAMES,
  LONG_NUMBER_DIGITS,
  longNumberPdf,
  longParentChainPdf,
  minimalPdf,
  nestedContentsPdf,
  pageGenerationPdf,
  repeatedPagesPdf,
  sameOffsetPdf,
  pageSizesPdf,
  pageTextSearchPdf,
  predictedStreamsPdf,
  predictorPdf,
  sharedKidsPdf,
  streamPagePdf,
  unloadablePagePdf,
  withOffsets,
  signatureFormPdf,
  signatureObject,
  signedOncePdf,
  signedPdf,
  updatedPdf,
} from '../scripts/fixtures/pdf-fixtures.mjs';
import { OPERATION_TIMEOUT_MS } from '../src/lib/pdf/limits.ts';
const upload = async (page: Page, name: string) => {
  await page.getByLabel('Open local PDF').setInputFiles(samplePath(name));
  await expect(page.getByRole('heading', { name: 'Document overview' })).toBeVisible();
  await expect(page.locator('[data-filename]')).toContainText(name);
  await expect(page.getByRole('contentinfo')).toContainText('objects indexed');
};

/** The number the browser's entry has, once it matches the step that the app's Back can count down from. */
const browserStep = (page: Page) => {
  return page.evaluate(() => {
    return (window.history.state?.entry ?? 0) as number;
  });
};

/**
 * Waits for the app's own move through the browser's history. The app shows a step before the browser reaches its entry, and until
 * then a browser button may do nothing and a reload can be cut off.
 */
const expectBrowserStep = async (page: Page, step: number) => {
  await expect
    .poll(() => {
      return browserStep(page);
    })
    .toBe(step);
};

const selectSearchScope = async (page: Page, value: string) => {
  const labels: Record<string, string> = {
    decoded: 'Decoded streams',
    hex: 'File hex',
    keys: 'Keys',
    objects: 'Objects',
    pageText: 'Page text',
    text: 'File text',
  };

  await page.getByRole('combobox', { exact: true, name: 'Search scope' }).click();
  await page.getByRole('option', { exact: true, name: labels[value] }).click();
};

/** `saveFile` clicks a temporary download link; count those clicks without waiting for a download event. */
const countSaves = async (page: Page) => {
  await page.evaluate(() => {
    const target = window as typeof window & { saves: number };

    target.saves = 0;
    const click = HTMLAnchorElement.prototype.click;

    HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
      if (this.download) {
        target.saves += 1;
      }

      click.call(this);
    };
  });

  return () => {
    return page.evaluate(() => {
      return (window as typeof window & { saves: number }).saves;
    });
  };
};

const openMinimal = async (page: Page) => {
  await page.getByRole('button', { name: /^A simple page/ }).click();
  await expect(page.getByRole('heading', { name: 'Document overview' })).toBeVisible();
  await expect(page.getByRole('contentinfo')).toContainText('5 objects indexed');
};

const attachmentCards = (page: Page) => {
  return page.getByRole('article').filter({ has: page.getByRole('button', { exact: true, name: 'Download attachment' }) });
};

/** The link on one of the overview's findings. */
const overviewFinding = (page: Page, finding: 'issues' | 'scripts' | 'web links' | 'attachments') => {
  return page.locator(`[data-finding="${finding}"]`).getByRole('button');
};

/** Pixels along each edge of the element that aren't `--ring`, read from a screenshot because styles can't show what is painted over an outline. */
const ringGaps = async (element: Locator) => {
  const page = element.page();
  const screenshot = (await page.screenshot({ animations: 'disabled' })).toString('base64');

  return element.evaluate(async (node, encoded) => {
    const bytes = Uint8Array.from(atob(encoded), (character) => {
      return character.charCodeAt(0);
    });
    const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const canvas = document.createElement('canvas');

    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext('2d', { willReadFrequently: true })!;

    context.fillStyle = getComputedStyle(node).getPropertyValue('--ring');
    context.fillRect(0, 0, 1, 1);
    const ring = context.getImageData(0, 0, 1, 1).data;

    context.drawImage(image, 0, 0);
    const box = node.getBoundingClientRect();
    const [left, top, right, bottom] = [box.left, box.top, box.right, box.bottom].map(Math.round);
    // Leaves out the rounded corners.
    const corner = 6;
    const missing = (x: number, y: number, width: number, height: number) => {
      const { data } = context.getImageData(x, y, width, height);

      return Array.from({ length: width * height }, (_pixel, index) => {
        return ring.slice(0, 3).some((channel, offset) => {
          return Math.abs(channel - data[index * 4 + offset]) > 12;
        });
      }).filter(Boolean).length;
    };

    const across = right - left - corner * 2;
    const down = bottom - top - corner * 2;

    return {
      bottom: missing(left + corner, bottom - 2, across, 2),
      left: missing(left, top + corner, 2, down),
      right: missing(right - 2, top + corner, 2, down),
      top: missing(left + corner, top, across, 2),
    };
  }, screenshot);
};

/** Outline style, width and offset, then box-shadow: one string to compare focus rings. */
const focusRing = (element: Locator) => {
  return element.evaluate((node) => {
    const style = getComputedStyle(node);

    return `${style.outlineStyle} ${style.outlineWidth} ${style.outlineOffset} | ${style.boxShadow}`;
  });
};

/**
 * By default, Tab in WebKit on macOS skips native buttons, while Option+Tab reaches them whatever the system's Keyboard
 * navigation setting. Firefox doesn't move focus on Option+Tab, so every other case presses plain Tab.
 */
const pressTab = async (page: Page, key: 'Shift+Tab' | 'Tab') => {
  const optionTab = process.platform === 'darwin' && test.info().project.use.browserName === 'webkit';

  await page.keyboard.press(optionTab ? `Alt+${key}` : key);
};

const tabToNextControl = (page: Page) => {
  return pressTab(page, 'Tab');
};

const samplePath = (name: string) => {
  return resolve('public/samples', name);
};

// Keep artifacts separate when --browser=all runs engines concurrently.
const screenshotPath = (name: string) => {
  return resolve('.context', test.info().project.use.browserName ?? 'chromium', name);
};

type CachedAsset = { body: Buffer; headers: Record<string, string>; status: number };
const engineAssets = new Map<string, Promise<CachedAsset>>();
const serveEngineAsset = async (route: Route) => {
  const url = route.request().url();

  if (!engineAssets.has(url)) {
    const cached = route.fetch().then(async (response) => {
      const { 'content-encoding': _encoding, 'content-length': _length, 'transfer-encoding': _transfer, ...headers } = response.headers();

      return { body: await response.body(), headers, status: response.status() };
    });

    engineAssets.set(url, cached);

    // A failed or partial fetch is not cached, so a later boot retries the server.
    cached.then(
      (asset) => {
        return asset.status === 200 || engineAssets.delete(url);
      },
      () => {
        return engineAssets.delete(url);
      }
    );
  }

  try {
    await route.fulfill(await engineAssets.get(url)!);
  } catch (error) {
    // The page closed or the fetch failed; let the request fail as it would without the cache.
    console.warn(`Engine asset ${url} not served: ${error instanceof Error ? error.message : error}`);

    await route.abort().catch(() => {
      return undefined;
    });
  }
};

/**
 * Browser contexts don't share an HTTP cache, so every PDFium engine boot downloads the 7.8 MB wasm again, and
 * `wrangler pages dev` compresses each response on one thread. Concurrent page-text searches then queue behind it
 * past the expect timeout. Call this in tests that boot the engine: it fetches each hashed engine asset once per
 * test worker and serves repeats from memory. Routing turns off the HTTP cache for the context, so other tests skip it.
 */
const cacheEngineAssets = (page: Page) => {
  return page.context().route('**/assets/embedpdf*', serveEngineAsset);
};

/**
 * Records a trace of the first attempt in WebKit on CI and keeps it if the test fails. Opening a sample can stall there, and
 * a Back can collide with the app's own move, and then work on the retry, whose trace doesn't show the fault. Playwright's own
 * `trace` option can't be set for only some of a file's tests.
 */
const tracedTest = test.extend<{ firstFailureTrace: void }>({
  firstFailureTrace: [
    async ({ browserName, context }, use, testInfo) => {
      // Playwright records the retry itself, and a context can't record two traces at once.
      const recorded =
        process.env.CI && browserName === 'webkit' && testInfo.retry === 0 && testInfo.project.use.trace === 'on-first-retry';

      if (!recorded) {
        await use();

        return;
      }

      await context.tracing.start({ screenshots: true, snapshots: true, sources: true });
      await use();
      if (testInfo.status === testInfo.expectedStatus) {
        await context.tracing.stop();

        return;
      }

      const path = testInfo.outputPath('trace.zip');

      await context.tracing.stop({ path });
      // `attach` would copy the file and upload it twice.
      testInfo.attachments.push({ contentType: 'application/zip', name: 'trace', path });
    },
    { auto: true },
  ],
});

test.beforeEach(async ({ page }) => {
  // Playwright intercepts file choosers only while the page has a listener, and `waitForEvent` adds and removes its own each
  // time. A press can land before that takes effect, or a chooser can still be opening when it ends, and then no event comes.
  // This listener keeps interception on for the whole test. Playwright 1.66 fixes only the second case, which is a Firefox bug
  // (https://github.com/microsoft/playwright/issues/44143). Chromium still needs the listener for the first.
  page.on('filechooser', () => {
    return undefined;
  });

  await page.goto('/');
});

test('opens on the home page with the open, invoice and sample choices', async ({ page }) => {
  await expect(page.getByRole('heading', { level: 1, name: 'See how a PDF is built' })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Open a PDF\s*⌘/ })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Open invoice example' })).toBeVisible();
  await expect(page.getByRole('button', { name: /^A simple page/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Fonts and resources/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Compressed objects/ })).toBeVisible();
  await expect(page.getByRole('contentinfo')).toHaveCount(0);
  await expect(page.getByRole('navigation', { exact: true, name: 'Project' })).toBeVisible();
  await mkdir(resolve('.context'), { recursive: true });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.screenshot({
    animations: 'disabled',
    fullPage: true,
    path: screenshotPath('empty.png'),
  });
});

test('opens the invoice from the home page and its closing button opens the file picker', async ({ page }) => {
  const chooser = page.waitForEvent('filechooser');

  await page.getByRole('button', { exact: true, name: 'Open a PDF' }).click();
  await chooser;
  await page.getByRole('button', { name: 'Open invoice example' }).click();
  await expect(page.locator('[data-filename]')).toContainText('find-text-source.pdf');
  await expect(page).toHaveURL(/\?sample=find-text-source$/);
});

/** The names of the home page's time-based animations that are running and last longer than five seconds. */
const homeLoops = (page: Page) => {
  return page.evaluate(() => {
    return document
      .getAnimations()
      .filter((animation) => {
        return (
          animation instanceof CSSAnimation &&
          animation.animationName.startsWith('home-') &&
          animation.timeline instanceof DocumentTimeline &&
          animation.playState === 'running' &&
          Number(animation.effect?.getComputedTiming().endTime) > 5000
        );
      })
      .map((animation) => {
        return (animation as CSSAnimation).animationName;
      })
      .toSorted();
  });
};

const runningHomeAnimations = (page: Page) => {
  return page.evaluate(() => {
    return document.getAnimations().filter((animation) => {
      return animation instanceof CSSAnimation && animation.animationName.startsWith('home-') && animation.playState === 'running';
    }).length;
  });
};

test('animates the home page only while motion is allowed', async ({ page }) => {
  await expect
    .poll(() => {
      return runningHomeAnimations(page);
    })
    .toBeGreaterThan(0);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.reload();
  await expect(page.getByRole('heading', { level: 1, name: 'See how a PDF is built' })).toBeVisible();
  expect(await runningHomeAnimations(page)).toBe(0);
  // Nothing moves, so there is nothing to pause.
  await expect(page.getByRole('button', { name: 'Pause animations' })).toBeHidden();
});

for (const height of [860, 900, 1100]) {
  test(`starts the section below the byte ticker above the fold at 1512×${height}`, async ({ page }) => {
    const heading = page.getByRole('heading', { level: 2, name: 'Follow a word from the page to its bytes.' });

    for (const reducedMotion of ['no-preference', 'reduce'] as const) {
      await page.emulateMedia({ reducedMotion });
      await page.setViewportSize({ height, width: 1512 });
      await page.reload();
      await expect(page.getByText('% one word, four layers down')).toBeInViewport();
      await expect(heading.locator('..')).toHaveCSS('opacity', '1');

      // At 860 only the marker clears the fold; the heading follows it.
      if (height > 860) {
        await expect(heading).toBeInViewport();
      }
    }
  });
}

for (const width of [901, 1024, 1100]) {
  test(`keeps the hero callouts in the window and the sticker off the sample cards at ${width}px`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.setViewportSize({ height: 768, width });
    await page.reload();
    const windowWidth = await page.evaluate(() => {
      return document.documentElement.clientWidth;
    });

    for (const detail of ['/Type /Page', '/Contents', '/Font /F1']) {
      const box = await page.getByText(detail, { exact: true }).locator('..').boundingBox();

      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(windowWidth);
    }

    const sticker = await page.getByRole('link', { name: 'About PDF Internals' }).locator('img').boundingBox();
    const cards = page.getByRole('group', { name: '% samples' }).getByRole('button');

    for (const card of await cards.all()) {
      const box = await card.boundingBox();

      expect(sticker!.x >= box!.x + box!.width || sticker!.y >= box!.y + box!.height).toBe(true);
    }
  });
}

test('stops each home page loop within five seconds or pauses it from the page', async ({ page }) => {
  const home = page.locator('[data-welcome]');
  const pause = home.getByRole('button', { name: 'Pause animations' });
  const caret = home.getByRole('heading', { level: 1 }).locator('[aria-hidden="true"]');

  // Everything else on a clock, such as the hero dots, ends within five seconds of loading.
  await expect
    .poll(() => {
      return homeLoops(page);
    })
    .toEqual(['home-caret', 'home-marquee', 'home-marquee', 'home-pulse', 'home-pulse', 'home-pulse', 'home-scan', 'home-travel']);
  await expect(pause).toHaveAttribute('aria-pressed', 'false');
  const box = await pause.boundingBox();

  expect(box!.width).toBeGreaterThanOrEqual(44);
  expect(box!.height).toBeGreaterThanOrEqual(44);
  await pause.focus();
  await page.keyboard.press('Enter');
  await expect(pause).toHaveAttribute('aria-pressed', 'true');
  expect(await homeLoops(page)).toEqual([]);
  // A paused caret hides rather than freezing on or off.
  await expect(caret).toHaveCSS('opacity', '0');

  // The choice is kept on this device, applied before the page first paints.
  await page.reload();
  await expect(pause).toHaveAttribute('aria-pressed', 'true');
  expect(await homeLoops(page)).toEqual([]);

  // It holds when the home page is rendered again after in-app navigation.
  const featuresLink = home.getByRole('link', { exact: true, name: 'every feature' });

  await featuresLink.scrollIntoViewIfNeeded();
  await featuresLink.click();
  await expect(page).toHaveURL(/\/features$/);
  await page.goBack();
  await expect(pause).toHaveAttribute('aria-pressed', 'true');
  expect(await homeLoops(page)).toEqual([]);

  await pause.click();
  await expect(pause).toHaveAttribute('aria-pressed', 'false');
  await expect
    .poll(() => {
      return homeLoops(page);
    })
    .toContain('home-marquee');
});

test('hides the home page caret once it has blinked twenty times', async ({ page }) => {
  const caret = page.getByRole('heading', { level: 1 }).locator('[aria-hidden="true"]');

  await expect(caret).toHaveCSS('opacity', '1');
  const iterations = await caret.evaluate((element) => {
    const [blink] = element.getAnimations();
    const { iterations: count } = blink!.effect!.getComputedTiming();

    blink!.finish();

    return count;
  });

  expect(iterations).toBe(20);
  await expect(caret).toHaveCSS('opacity', '0');
});

test('pauses the home page animations before the app loads', async ({ page }) => {
  test.skip(
    !process.env.PLAYWRIGHT_CLOUDFLARE && !process.env.PLAYWRIGHT_PREVIEW && !process.env.PLAYWRIGHT_BASE_URL,
    'Only the production build prerenders the home page'
  );

  // Hold the app's scripts back so the page stays prerendered, and only `theme.js` can handle the press.
  const scripts = Promise.withResolvers<void>();

  await page.route(/\/assets\/.*\.js$/, async (route) => {
    await scripts.promise;
    await route.continue();
  });

  await page.goto('/', { waitUntil: 'commit' });
  const pause = page.getByRole('button', { name: 'Pause animations' });

  await expect(pause).toHaveAttribute('aria-pressed', 'false');
  await pause.click();
  await expect(pause).toHaveAttribute('aria-pressed', 'true');
  expect(await homeLoops(page)).toEqual([]);

  // The app hydrates with the pause in place.
  scripts.resolve();
  await expect
    .poll(() => {
      return page.locator('#root').evaluate((root) => {
        return Object.keys(root).some((key) => {
          return key.startsWith('__reactContainer');
        });
      });
    })
    .toBe(true);
  await expect(pause).toHaveAttribute('aria-pressed', 'true');
  expect(await homeLoops(page)).toEqual([]);
  await pause.click();
  await expect(pause).toHaveAttribute('aria-pressed', 'false');
});

test('fits the home page on a phone in light and dark mode', async ({ page }) => {
  await page.setViewportSize({ height: 844, width: 390 });
  for (const mode of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: mode });
    await expect(page.getByRole('button', { name: /^Open a PDF\s*⌘/ })).toBeInViewport();
    expect(
      await page.locator('[data-welcome]').evaluate((main) => {
        return main.scrollWidth > main.clientWidth || document.documentElement.scrollWidth > innerWidth;
      })
    ).toBe(false);
  }
});

test('stacks the home page buttons at full width on a phone', async ({ page }) => {
  await page.setViewportSize({ height: 844, width: 390 });
  const groups = [
    [page.getByRole('button', { name: /^Open a PDF\s*⌘/ }), page.getByRole('button', { name: 'Open invoice example' })],
    [page.getByRole('button', { exact: true, name: 'Open a PDF' }), page.getByRole('link', { name: 'Browse the examples' })],
  ];

  for (const [first, second] of groups) {
    for (const button of [first, second]) {
      const gap = await button.evaluate((element) => {
        return (element.parentElement?.clientWidth ?? 0) - element.getBoundingClientRect().width;
      });

      expect(Math.abs(gap)).toBeLessThan(1);
    }

    const [firstBox, secondBox] = await Promise.all([first.boundingBox(), second.boundingBox()]);

    expect(secondBox?.y).toBeGreaterThan((firstBox?.y ?? 0) + (firstBox?.height ?? 0));
  }
});

test('follows home page links in place and returns to the home page', async ({ page }) => {
  const home = page.locator('[data-welcome]');

  const featuresLink = home.getByRole('link', { exact: true, name: 'every feature' });

  await featuresLink.scrollIntoViewIfNeeded();
  const scrolled = await home.evaluate((main) => {
    return main.scrollTop;
  });

  expect(scrolled).toBeGreaterThan(1000);
  await featuresLink.click();
  await expect(page).toHaveURL(/\/features$/);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('heading', { level: 1, name: 'See how a PDF is built' })).toBeAttached();
  await expect
    .poll(() => {
      return home.evaluate((main) => {
        return main.scrollTop;
      });
    })
    .toBe(scrolled);

  await home.evaluate((main) => {
    main.scrollTop = 0;
  });

  await page.reload();
  // The route effect focuses the home page in the same step that would restore a saved position.
  await expect(home).toBeFocused();
  expect(
    await home.evaluate((main) => {
      return main.scrollTop;
    })
  ).toBe(0);
  await home.getByRole('link', { name: 'About PDF Internals' }).click();
  await expect(page).toHaveURL(/\/about$/);
  await expect(page.getByRole('heading', { level: 1, name: 'A closer look at PDF.' })).toBeVisible();
});

test('points out each part of the home page screenshot from its pin or note', async ({ page }) => {
  const home = page.locator('[data-welcome]');
  const pin = home.getByRole('button', { name: 'Point out: Each instruction, explained in plain English.' });
  const note = home.getByRole('button', { exact: true, name: 'Each instruction, explained in plain English.' });

  // The screenshot and notes rise in with a scroll-driven animation that catches up with a scroll on the next frame.
  // A click that has to scroll first can press at the old position and release at the new one, so scroll here and
  // let the click's stability check see the settled layout.
  await pin.scrollIntoViewIfNeeded();
  await pin.click();
  await expect(pin).toHaveAttribute('aria-pressed', 'true');
  await expect(note).toHaveAttribute('aria-pressed', 'true');
  await home.getByRole('button', { exact: true, name: 'The bytes behind the match, highlighted.' }).click();
  await expect(pin).toHaveAttribute('aria-pressed', 'false');
  await note.click();
  await note.click();
  await expect(note).toHaveAttribute('aria-pressed', 'false');
});

test('takes a tap near the edge of each home page screenshot pin', async ({ page }) => {
  const home = page.locator('[data-welcome]');
  // Each pin is tapped near a different corner of its 44px tap area, 20px out from the centre on both axes.
  const pins = [
    { dx: 20, dy: 20, name: 'Search the words on the page.' },
    { dx: -20, dy: -20, name: 'Each instruction, explained in plain English.' },
    { dx: -20, dy: 20, name: 'The bytes behind the match, highlighted.' },
  ];

  for (const width of [1440, 390]) {
    await page.setViewportSize({ height: 844, width });
    for (const { dx, dy, name } of pins) {
      const pin = home.getByRole('button', { name: `Point out: ${name}` });

      // Scroll before measuring: the scroll-driven reveal settles a frame after a scroll.
      await pin.scrollIntoViewIfNeeded();
      await expect(pin).toHaveAttribute('aria-pressed', 'false');
      const box = await pin.boundingBox();

      expect(box).not.toBeNull();
      await pin.click({ position: { x: box!.width / 2 + dx, y: box!.height / 2 + dy } });
      await expect(pin).toHaveAttribute('aria-pressed', 'true');
    }
  }
});

test('shows the home page sticker and the matching About logo in each theme', async ({ page }) => {
  await expect
    .poll(() => {
      return page
        .getByRole('link', { name: 'About PDF Internals' })
        .locator('img')
        .evaluate((image: HTMLImageElement) => {
          return image.complete && image.naturalWidth > 0;
        });
    })
    .toBe(true);
  await page.goto('/about');
  for (const mode of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: mode });
    const visibleLogo = page.locator(`[data-brand-artwork=${mode}]`);

    await expect(visibleLogo).toBeVisible();
    await expect(page.locator(`[data-brand-artwork=${mode === 'light' ? 'dark' : 'light'}]`)).toBeHidden();
    await expect
      .poll(() => {
        return visibleLogo.evaluate((image: HTMLImageElement) => {
          return image.complete && image.naturalWidth > 0;
        });
      })
      .toBe(true);
    await expect(visibleLogo).toHaveAttribute('src', `/brand/pdf-internals-logo${mode === 'dark' ? '-dark' : ''}.png`);
  }
});

test('shows the mascot drop target, dismisses on leaving, and opens a dropped PDF', async ({ page }) => {
  const dataTransfer = await page.evaluateHandle(
    (bytes) => {
      const transfer = new DataTransfer();

      transfer.items.add(
        new File([new Uint8Array(bytes)], 'minimal.pdf', {
          type: 'application/pdf',
        })
      );

      return transfer;
    },
    [...(await readFile(samplePath('minimal.pdf')))]
  );
  const shell = page.getByRole('main');
  const overlay = page.getByTestId('drop-overlay');

  for (const mode of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: mode });
    await shell.dispatchEvent('dragover', { dataTransfer });
    await expect(overlay).toBeVisible();
    await expect(overlay).toContainText('Processed locally · up to 64 MiB');
    await expect
      .poll(() => {
        return overlay.locator('img').evaluate((image: HTMLImageElement) => {
          return image.complete && image.naturalWidth > 0;
        });
      })
      .toBe(true);
    await shell.dispatchEvent('dragleave', { relatedTarget: null });
    await expect(overlay).toHaveCount(0);
  }

  await page.setViewportSize({ height: 844, width: 390 });
  await shell.dispatchEvent('dragover', { dataTransfer });
  await expect(page.getByTestId('drop-target')).toBeInViewport();
  expect(
    await page.evaluate(() => {
      return document.documentElement.scrollWidth > innerWidth;
    })
  ).toBe(false);
  await shell.dispatchEvent('drop', { dataTransfer });
  await expect(overlay).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Document overview' })).toBeVisible();
  await expect(page.locator('[data-filename]')).toContainText('minimal.pdf');
  await expect(page.getByRole('contentinfo')).toContainText('5 objects indexed');
});

test('shows document status only in an active PDF workspace', async ({ page }) => {
  for (const width of [1440, 390]) {
    await page.setViewportSize({ height: 844, width });
    await expect(page.getByRole('contentinfo')).toHaveCount(0);
    await openMinimal(page);
    await expect(page.getByRole('navigation', { exact: true, name: 'Project' })).toHaveCount(0);
    await page.getByRole('link', { exact: true, name: 'User guide' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('How to inspect a PDF in your browser');
    await expect(page.getByRole('contentinfo')).toHaveCount(0);
    await expect(page.getByRole('navigation', { exact: true, name: 'Project' })).toBeVisible();
    await page.getByRole('link', { exact: true, name: 'Back to the workspace' }).click();
    await expect(page.getByRole('contentinfo')).toContainText('5 objects indexed');
    await page.getByRole('button', { exact: true, name: 'Close PDF' }).click();
    await expect(page.getByRole('heading', { name: 'See how a PDF is built' })).toBeVisible();
    await expect(page.getByRole('contentinfo')).toHaveCount(0);
    await expect(page.getByRole('navigation', { exact: true, name: 'Project' })).toBeVisible();
  }
});

test('keeps the object count and the file size apart in the status bar', async ({ page }) => {
  await openMinimal(page);
  const statusBar = page.getByRole('contentinfo');

  for (const width of [481, 844, 900, 901, 1440]) {
    await page.setViewportSize({ height: 844, width });
    await expect(statusBar.getByText('605 bytes')).toBeVisible();
    // Measures the text itself, because the count has no element of its own.
    const gap = await statusBar.evaluate((bar) => {
      const textBox = (text: string) => {
        const walker = document.createTreeWalker(bar, NodeFilter.SHOW_TEXT);

        while (walker.nextNode()) {
          if (walker.currentNode.textContent === text) {
            const range = document.createRange();

            range.selectNodeContents(walker.currentNode);

            return range.getBoundingClientRect();
          }
        }

        throw new Error(`"${text}" isn't in the status bar`);
      };

      return textBox('605 bytes').left - textBox('5 objects indexed').right;
    });

    expect(gap, `gap at ${width}px`).toBeGreaterThanOrEqual(5);
  }
});

test('ends sample sessions without reopening them and preserves the current public route', async ({ page }) => {
  await page.goto('/?sample=compressed');
  await expect(page.locator('[data-filename]')).toContainText('compressed.pdf');
  await expect(page.getByRole('contentinfo')).toContainText('7 objects indexed');
  await page.getByRole('button', { exact: true, name: 'Close PDF' }).click();
  await expect(page.getByRole('heading', { name: 'See how a PDF is built' })).toBeVisible();
  await expect(page.getByRole('button', { exact: true, name: 'Close PDF' })).toHaveCount(0);
  await upload(page, 'minimal.pdf');
  await expect(page.getByRole('contentinfo')).toContainText('5 objects indexed');
  await page.getByRole('link', { exact: true, name: 'User guide' }).click();
  await expect(page).toHaveURL(/\/guide$/);
  await page.getByRole('button', { exact: true, name: 'Close PDF' }).click();
  await expect(page).toHaveURL(/\/guide$/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('How to inspect a PDF in your browser');
  await page.getByRole('link', { exact: true, name: 'Open the inspector →' }).click();
  await expect(page.getByRole('heading', { name: 'See how a PDF is built' })).toBeVisible();
  await expect(page.getByRole('contentinfo')).toHaveCount(0);
});

test('keeps the sample query in step with the open document without adding history', async ({ page }) => {
  const historyLength = () => {
    return page.evaluate(() => {
      return window.history.length;
    });
  };

  await page.goto('/?sample=compressed');
  await expect(page.locator('[data-filename]')).toContainText('compressed.pdf');
  await expect(page).toHaveURL(/\/\?sample=compressed$/);
  const entries = await historyLength();

  await upload(page, 'minimal.pdf');
  await expect(page).toHaveURL(/\/$/);
  await page.getByRole('button', { exact: true, name: 'Close PDF' }).click();
  await page.getByRole('button', { name: /^A simple page/ }).click();
  await expect(page.locator('[data-filename]')).toContainText('minimal.pdf');
  await expect(page).toHaveURL(/\/\?sample=minimal$/);
  await page.getByRole('button', { exact: true, name: 'Close PDF' }).click();
  await expect(page.getByRole('heading', { name: 'See how a PDF is built' })).toBeVisible();
  await expect(page).toHaveURL(/\/$/);
  expect(await historyLength()).toBe(entries);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'See how a PDF is built' })).toBeVisible();
  await expect(page.getByRole('contentinfo')).toHaveCount(0);
});

test('summarizes page rotation in the document overview', async ({ page }) => {
  const rotation = page
    .locator('[data-document-facts] > div')
    .filter({ has: page.getByText('Page rotation', { exact: true }) })
    .locator('dd');

  await openMinimal(page);
  await expect(rotation).toHaveText('0°');
  for (const [override, expected] of [
    ['', '90°'],
    ['/Rotate 180', 'Mixed (90°, 180°)'],
  ]) {
    const fixture = classicPdf([
      [1, '<< /Type /Catalog /Pages 2 0 R >>'],
      [2, '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 /Rotate 90 >>'],
      [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>'],
      [4, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] ${override} >>`],
    ]);

    await page.getByLabel('Open local PDF').setInputFiles({
      buffer: Buffer.from(fixture.bytes),
      mimeType: 'application/pdf',
      name: 'rotated.pdf',
    });
    await expect(rotation).toHaveText(expected);
  }
});

test('counts features to check in the overview and links each count to what it counts', async ({ page }) => {
  const triage = page.locator('[data-triage-summary]');
  const row = (key: string) => {
    return triage.locator(`[data-triage="${key}"] dd`);
  };

  const sections = page.getByRole('navigation', { name: 'Document sections' });

  await page.goto('/');
  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.concat([Buffer.from(actionsPdf().bytes), Buffer.from('PK\x03\x04tail')]),
    mimeType: 'application/pdf',
    name: 'actions.pdf',
  });
  await expect(page.getByRole('contentinfo')).toContainText('objects indexed');
  await expect(page.getByRole('heading', { name: 'Triage' })).toBeVisible();
  // The fixture's unresolvable annotation leaves part of a page unread, so the action counts are minimums.
  await expect(row('scripts')).toHaveText('At least 4');
  await expect(row('launch')).toHaveText('At least 1');
  await expect(row('other-files')).toHaveText('None found, check incomplete');
  await expect(row('attachments')).toHaveText('0');
  await expect(row('after-eof')).toHaveText('8 B');
  await expect(page.getByText('a zero doesn’t prove a PDF is safe')).toBeVisible();
  await row('after-eof').getByRole('button').click();
  await expect(page.locator('[data-hex-status]')).toContainText('8 bytes selected');
  await row('scripts').getByRole('button').click();
  await expect(page.getByRole('region', { name: 'PDF actions' })).toBeVisible();

  await page.getByLabel('Open local PDF').setInputFiles(samplePath('hidden-attachment.pdf'));
  await expect(page.locator('[data-filename]')).toContainText('hidden-attachment.pdf');
  await expect(page.getByRole('contentinfo')).toContainText('objects indexed');
  // A filter left in Resources would hide the attachment the count links to.
  await sections.getByRole('button', { name: /^Resources/ }).click();
  await page.getByLabel('Filter resources').fill('no such resource');
  await sections.getByRole('button', { name: /^Overview/ }).click();
  await expect(row('scripts')).toHaveText('0');
  await expect(row('after-eof')).toHaveText('0 B');
  await row('attachments').getByRole('button').click();
  await expect(page.getByRole('group', { name: 'Resource categories' }).getByRole('button', { name: /^Attachments/ })).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  await expect(page.getByLabel('Filter resources')).toHaveValue('');
  await expect(attachmentCards(page).first()).toBeVisible();

  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(encryptedPdf().bytes),
    mimeType: 'application/pdf',
    name: 'locked.pdf',
  });
  await expect(page.locator('[data-filename]')).toContainText('locked.pdf');
  await expect(page.getByRole('contentinfo')).toContainText('Locked document');
  // A locked file has no objects to count resources from.
  await expect(
    sections
      .getByRole('button', { name: /^Resources/ })
      .locator('span')
      .last()
  ).toHaveText('—');
  await sections.getByRole('button', { name: /^Overview/ }).click();
  await expect(row('locked')).toHaveText('Locked');
  await expect(page.getByRole('heading', { exact: true, name: 'Resources' }).locator('xpath=following-sibling::p[1]')).toHaveText('Locked');
});

const openBytes = async (page: Page, name: string, bytes: Uint8Array) => {
  await page.getByLabel('Open local PDF').setInputFiles({ buffer: Buffer.from(bytes), mimeType: 'application/pdf', name });
  await expect(page.locator('[data-filename]')).toContainText(name);
  await expect(page.getByRole('contentinfo')).toContainText(/objects indexed|Recovered structure|Locked document/);
};

const OPENING_SCRIPTS =
  '/Names << /JavaScript << /Names [(init) << /S /JavaScript /JS (a;) >>] >> >> /OpenAction << /S /JavaScript /JS (b;) >>';

const onePagePdf = (catalogue = '', more: [number, string][] = []): Uint8Array => {
  return classicPdf([
    [1, `<< /Type /Catalog /Pages 2 0 R ${catalogue} >>`],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>'],
    ...more,
  ]).bytes;
};

const triageRow = (page: Page, key: string) => {
  return page.locator(`[data-triage="${key}"]`);
};

const emptyChecks = (page: Page) => {
  return page.locator('[data-triage-summary] details');
};

for (const [width, height] of [
  [1440, 900],
  [390, 844],
]) {
  test(`shows the findings without scrolling at ${width} × ${height}, and each leads to its list and back`, async ({ page }) => {
    await page.setViewportSize({ height, width });
    await page.goto('/');
    await openBytes(page, 'opening-scripts.pdf', onePagePdf(OPENING_SCRIPTS));

    for (const [finding, name, region] of [
      ['issues', 'Issues: 0, show in Issues', 'PDF issues'],
      ['scripts', 'Scripts: 2, show in Actions', 'PDF actions'],
      ['web links', 'Web links: 0, show in Actions', 'PDF actions'],
      ['attachments', 'Attachments: 0, show in Resources', 'Visual resource browser'],
    ] as const) {
      const link = overviewFinding(page, finding);

      await expect(link).toBeInViewport({ ratio: 1 });
      await expect(link).toHaveAccessibleName(name);
      await link.click();
      await expect(page.getByRole('region', { name: region })).toBeVisible();
      await page.getByRole('button', { exact: true, name: 'Back' }).click();
    }

    await expect(page.locator('[data-finding="scripts"]')).toContainText('2 actions · 2 scripts run when the document opens');
    await expect(page.getByText('A check that finds nothing doesn’t prove a PDF is safe.')).toBeInViewport({ ratio: 1 });
  });
}

test('gives the same counts in the findings, the explorer and each panel', async ({ page }) => {
  const sections = page.getByRole('navigation', { name: 'Document sections' });

  await page.goto('/');
  await page.getByLabel('Open local PDF').setInputFiles(samplePath('broken-xref.pdf'));
  await expect(page.getByRole('contentinfo')).toContainText('objects indexed');
  await expect(overviewFinding(page, 'issues')).toHaveText('2');
  await expect(page.locator('[data-finding="issues"]')).toContainText(
    "The file's index gives the wrong place for an object, so the inspector can't read it.1 error · 1 warning"
  );
  await expect(sections.getByRole('button', { name: /^Issues/ })).toHaveText('Issues2');

  // Scripts are some of the actions, so the detail gives the explorer's number.
  await openBytes(page, 'actions.pdf', actionsPdf().bytes);
  await expect(overviewFinding(page, 'scripts')).toHaveText('At least 4');
  await expect(page.locator('[data-finding="scripts"]')).toContainText('15 actions · 2 scripts run when the document opens');
  await expect(sections.getByRole('button', { name: /^Actions/ })).toHaveText('Actions15');

  // Two file specifications name one stream. Resources has a card for each, and both counts are of cards.
  await openBytes(
    page,
    'two-names.pdf',
    onePagePdf('/Names << /EmbeddedFiles << /Names [(a.txt) 5 0 R (b.txt) 6 0 R] >> >>', [
      [4, '<< /Type /EmbeddedFile /Length 1 >>\nstream\nx\nendstream'],
      [5, '<< /Type /Filespec /F (a.txt) /EF << /F 4 0 R >> >>'],
      [6, '<< /Type /Filespec /F (b.txt) /EF << /F 4 0 R >> >>'],
    ])
  );
  await expect(overviewFinding(page, 'attachments')).toHaveText('2');
  await expect(triageRow(page, 'attachments').locator('dd')).toHaveText('2');
  await expect(page.locator('[data-finding="attachments"]')).toContainText('1 file stored inside the PDF');
  await overviewFinding(page, 'attachments').click();
  await expect(attachmentCards(page)).toHaveCount(2);

  // A filter left on would hide attachments in Resources and in the explorer's list.
  await page.getByLabel('Filter resources').fill('b.txt');
  await expect(attachmentCards(page)).toHaveCount(1);
  await sections.getByRole('button', { name: /^Overview/ }).click();
  await overviewFinding(page, 'attachments').click();
  await expect(page.getByLabel('Filter resources')).toHaveValue('');
  await expect(attachmentCards(page)).toHaveCount(2);
  await expect(page.getByRole('complementary', { name: 'Structure explorer' }).locator('code')).toHaveText(['5 0 obj', '6 0 obj']);
});

const embeddedFile = '<< /Type /EmbeddedFile /Length 1 >>\nstream\nx\nendstream';

for (const { attached, cards, detail, layout, listed } of [
  {
    attached: {
      catalogue: `/Names << /EmbeddedFiles << /Names [${[4, 5, 6, 7, 8]
        .map((id) => {
          return `(f${id}) << /Type /Filespec /F (file${id}.exe) /EF << /F ${id} 0 R >> >>`;
        })
        .join(' ')}] >> >>`,
      objects: [4, 5, 6, 7, 8].map((id): [number, string] => {
        return [id, embeddedFile];
      }),
    },
    cards: 1,
    detail: '5 files stored inside the PDF · 5 can run code',
    layout: 'five files described in the catalogue itself',
    listed: 5,
  },
  {
    attached: {
      catalogue: '/Names << /EmbeddedFiles << /Names [(a) 5 0 R] >> >>',
      objects: [
        [4, embeddedFile],
        [5, '<< /Type /Filespec /F (a.txt) /UF (a.txt) /EF << /F 4 0 R /UF 6 0 R >> >>'],
        [6, embeddedFile],
      ] as [number, string][],
    },
    cards: 1,
    detail: '2 files stored inside the PDF',
    layout: 'two files under one file specification',
    listed: 2,
  },
  {
    attached: {
      catalogue: `/Names << /EmbeddedFiles << /Names [${['a', 'b', 'c']
        .map((name) => {
          return `(${name}) << /Type /Filespec /F (${name}.txt) /EF << /F ${name === 'c' ? 5 : 4} 0 R >> >>`;
        })
        .join(' ')}] >> >>`,
      objects: [
        [4, embeddedFile],
        [5, embeddedFile],
      ] as [number, string][],
    },
    cards: 1,
    detail: '2 files stored inside the PDF',
    layout: 'two files under three names in one object',
    listed: 3,
  },
  {
    attached: {
      catalogue: '/Names << /EmbeddedFiles << /Names [(a) 5 0 R (b) 7 0 R] >> >>',
      objects: [
        [4, embeddedFile],
        [5, '<< /Type /Filespec /F (a.txt) /EF << /F 4 0 R /UF 6 0 R >> >>'],
        [6, embeddedFile],
        [7, '<< /Type /Filespec /F (b.txt) /EF << /F 4 0 R >> >>'],
      ] as [number, string][],
    },
    cards: 2,
    detail: 'Files stored inside the PDF',
    layout: 'two files that share a name, one of them under another name too',
    listed: 3,
  },
]) {
  test(`counts the attachment cards in Resources: ${layout}`, async ({ page }) => {
    await page.goto('/');
    await openBytes(page, 'attached.pdf', onePagePdf(attached.catalogue, attached.objects));
    await expect(overviewFinding(page, 'attachments')).toHaveText(String(cards));
    await expect(page.locator('[data-finding="attachments"] dt')).toHaveText(`Attachments${detail}`);
    await expect(triageRow(page, 'attachments').locator('dd')).toHaveText(String(cards));
    await overviewFinding(page, 'attachments').click();
    await expect(attachmentCards(page)).toHaveCount(cards);
    await expect(page.getByRole('button', { name: /^Download attachment/ })).toHaveCount(listed);
  });
}

test('puts only the checks that found nothing in a disclosure, which works from the keyboard and stays open after Back', async ({
  page,
}) => {
  await page.setViewportSize({ height: 844, width: 390 });
  await page.goto('/');
  await openBytes(page, 'opening-scripts.pdf', onePagePdf(OPENING_SCRIPTS));
  const summary = emptyChecks(page).locator('summary');

  await expect(summary).toHaveText('Show checks that found nothing (10)');
  await expect(triageRow(page, 'opening')).toBeVisible();
  await expect(triageRow(page, 'scripts')).toBeVisible();
  await expect(triageRow(page, 'launch')).toBeHidden();
  await expect(emptyChecks(page).locator('[data-triage]')).toHaveCount(10);
  expect((await summary.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await summary.focus();
  await page.keyboard.press('Enter');
  await expect(triageRow(page, 'launch')).toBeVisible();
  await expect(summary).toBeFocused();

  const link = triageRow(page, 'scripts').getByRole('button');

  await link.scrollIntoViewIfNeeded();
  const before = (await link.boundingBox())!;

  await link.click();
  await expect(page.getByRole('region', { name: 'PDF actions' })).toBeVisible();
  await page.getByRole('button', { exact: true, name: 'Back' }).click();
  await expect(triageRow(page, 'launch')).toBeVisible();
  await expect
    .poll(async () => {
      return Math.abs((await link.boundingBox())!.y - before.y);
    })
    .toBeLessThan(2);
});

test('never lists a check that was cut short or could not run with the ones that found nothing', async ({ page }) => {
  await page.goto('/');

  // Recovery finds objects by scanning, so only the bytes after the end are known to be none.
  const recovered = Buffer.from(onePagePdf())
    .toString('latin1')
    .replace(/startxref\s+\d+/, 'startxref\n7');

  await openBytes(page, 'recovered.pdf', Buffer.from(recovered, 'latin1'));
  await expect(page.getByRole('contentinfo')).toContainText('Recovered structure');
  await expect(overviewFinding(page, 'scripts')).toHaveText('None found, check incomplete');
  await expect(overviewFinding(page, 'attachments')).toHaveText('None found, check incomplete');
  await expect(triageRow(page, 'object-streams')).toBeVisible();
  await expect(emptyChecks(page).locator('[data-triage]')).toHaveCount(1);

  // One object can't be read, so what it held isn't counted.
  await page.getByLabel('Open local PDF').setInputFiles(samplePath('broken-xref.pdf'));
  await expect(page.locator('[data-filename]')).toContainText('broken-xref.pdf');
  await expect(overviewFinding(page, 'attachments')).toHaveText('None found, check incomplete');
  await expect(triageRow(page, 'attachments')).toBeVisible();

  // The attachment scan reached a limit.
  await openBytes(page, 'attachment-limit.pdf', attachmentScanPdf('depth', { levels: 28 }).bytes);
  await expect(triageRow(page, 'attachments').locator('dd')).toHaveText('None found, check incomplete');
  await expect(page.locator('[data-finding="attachments"]')).toContainText('part of the file may not have been read');

  // Without a marker, nothing says where the data after the end would start.
  const unmarked = Buffer.from(onePagePdf()).toString('latin1').replace('%%EOF', '');

  await openBytes(page, 'no-marker.pdf', Buffer.from(unmarked, 'latin1'));
  await expect(triageRow(page, 'after-eof')).toBeVisible();
  await expect(triageRow(page, 'after-eof').locator('dd')).toHaveText('No %%EOF marker');

  await page.getByLabel('Open local PDF').setInputFiles({
    ...emptyStructure,
    name: 'unreadable.pdf',
  });
  await expect(page.locator('[data-filename]')).toContainText('unreadable.pdf');
  await expect(page.getByRole('heading', { exact: true, name: 'Document overview' })).toBeVisible();
  await expect(page.locator('[data-finding], [data-triage-summary]')).toHaveCount(0);
});

test('counts a signature and the bytes after it, and opens both', async ({ page }) => {
  const signed = signedOncePdf();
  const filled = updatedPdf(signed, [[4, '<< /Type /Annot /Subtype /Widget /FT /Tx /T (name) /V (A) /Rect [72 700 300 720] >>']]);
  const note = page.getByText('PDF Internals doesn’t verify signatures');
  const after = triageRow(page, 'after-signature');

  await page.goto('/');
  await openBytes(page, 'unsigned.pdf', signatureFormPdf());
  await expect(emptyChecks(page).locator('[data-triage="approval"]')).toHaveCount(1);
  await expect(after).toHaveCount(0);
  await expect(note).toHaveCount(0);

  await openBytes(page, 'signed.pdf', signed);
  await expect(after.locator('dd')).toHaveText('Nothing');
  await expect(after).toBeVisible();
  await expect(note).toBeVisible();

  await openBytes(page, 'filled.pdf', filled);
  const count = after.getByRole('button');

  await expect(count).toHaveAccessibleName(`After the last signature: ${filled.length - signed.length} B, show in the hex view`);
  await count.click();
  await expect(page.getByRole('button', { name: new RegExp(`^Offset ${signed.length}, byte`) })).toBeInViewport();

  await page.getByRole('button', { name: 'Signatures: 1, open 10 0 obj' }).click();
  await expect(page.getByRole('heading', { name: /10 0 obj/ })).toBeVisible();
});

for (const width of [320, 390]) {
  test(`lists signatures without widening the page at ${width}px`, async ({ page }) => {
    const fields = [20, 21, 22, 23, 24, 25].map((id) => {
      return [id, `<< /FT /Sig /T (f${id}) /V ${id + 20} 0 R >>`];
    });
    const objects = fields.map(([id]) => {
      return [Number(id) + 20, '<< /Type /Sig /Filter /Adobe.PPKLite /Contents <30> >>'];
    });

    await page.setViewportSize({ height: 844, width });
    await page.goto('/');
    await openBytes(
      page,
      'signatures.pdf',
      signedPdf(signatureFormPdf(), [
        ...fields,
        ...objects,
        [10, signatureObject()],
        [5, '<< /FT /Sig /V 10 0 R >>'],
        [6, '<< /T (second) /Kids [20 0 R 21 0 R 22 0 R 23 0 R 24 0 R 25 0 R] >>'],
      ])
    );
    await expect(triageRow(page, 'approval').locator('dd')).toContainText('7');
    await expect(triageRow(page, 'approval').getByRole('button')).toHaveCount(7);
    await expect(triageRow(page, 'after-signature').getByRole('button')).toHaveAccessibleName(
      /^After the last signature: Can’t tell, open \d+ 0 obj$/
    );
    expect(
      await page.locator('[data-triage-summary]').evaluate((element) => {
        const area = element.closest('[data-pane-scroll-area]')!;

        return [area.scrollWidth - area.clientWidth, document.documentElement.scrollWidth - innerWidth];
      })
    ).toEqual([0, 0]);
  });
}

test('says a check is incomplete, in words that fit a phone, when an entry leads to another object', async ({ page }) => {
  await page.setViewportSize({ height: 844, width: 390 });
  await page.goto('/');
  await openBytes(
    page,
    'wrong-target.pdf',
    sameOffsetPdf({
      catalogue: '/OpenAction 5 0 R',
      objects: [
        [4, '<< /A 1 >>'],
        [6, '<< /S /JavaScript /JS (a;) >>'],
      ],
      sameOffset: [[5, 4]],
    }).bytes
  );

  for (const [finding, name] of [
    ['scripts', 'Scripts: None found, check incomplete, show in Actions'],
    ['attachments', 'Attachments: None found, check incomplete, show in Resources'],
  ] as const) {
    await expect(overviewFinding(page, finding)).toHaveAccessibleName(name);
    await expect(page.locator(`[data-finding="${finding}"]`)).toBeInViewport({ ratio: 1 });
  }

  await expect(triageRow(page, 'scripts')).toBeVisible();
  await expect(emptyChecks(page).locator('[data-triage="scripts"]')).toHaveCount(0);
  expect(
    await page.locator('[data-triage-summary]').evaluate((element) => {
      const area = element.closest('[data-pane-scroll-area]')!;

      return area.scrollWidth - area.clientWidth;
    })
  ).toBe(0);
});

test('puts the password form of a locked file above findings that were not checked, on a phone', async ({ page }) => {
  await page.setViewportSize({ height: 844, width: 390 });
  await page.goto('/');
  await openBytes(page, 'locked.pdf', encryptedPdf().bytes);
  await expect(page.getByRole('button', { exact: true, name: 'Unlock PDF' })).toBeInViewport({ ratio: 1 });

  for (const finding of ['issues', 'scripts and web links', 'attachments']) {
    const row = page.locator(`[data-finding="${finding}"]`);

    await expect(row).toBeInViewport({ ratio: 1 });
    await expect(row.locator('dd')).toHaveText('Locked');
    await expect(row).toContainText('not checked', { ignoreCase: true });
  }

  await expect(page.locator('[data-finding="scripts and web links"]').getByRole('button')).toHaveCount(0);
  await expect(page.locator('[data-triage="locked"]')).toBeVisible();
  await expect(emptyChecks(page).locator('[data-triage]')).toHaveCount(1);
  await overviewFinding(page, 'issues').click();
  await expect(page.getByRole('region', { name: 'PDF issues' }).getByRole('status')).toHaveText(
    'Structure checks unavailable while the document is locked.'
  );
});

/** A page with `internal` links to its own page, then `web` web links, the last of which runs a script next. */
const linksPdf = (internal: number, web: number, catalogue = ''): Uint8Array => {
  const annots = [
    ...Array.from({ length: internal }, () => {
      return '<< /Type /Annot /Subtype /Link /Rect [0 0 9 9] /A << /S /GoTo /D [3 0 R /Fit] >> >>';
    }),
    ...Array.from({ length: web }, (_, index) => {
      const next = index === web - 1 ? '/Next << /S /JavaScript /JS (chained;) >>' : '';

      return `<< /Type /Annot /Subtype /Link /Rect [0 0 9 9] /A << /S /URI /URI (https://example.com/${index + 1}) ${next} >> >>`;
    }),
  ];

  return classicPdf([
    [1, `<< /Type /Catalog /Pages 2 0 R ${catalogue} >>`],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Annots [${annots.join(' ')}] >>`],
  ]).bytes;
};

const actionFilter = (page: Page, name: string) => {
  return page.getByRole('group', { name: 'Kinds of action' }).getByRole('button', { name: new RegExp(`^${name} `) });
};

const actionRows = (page: Page) => {
  return page.getByRole('region', { name: 'PDF actions' }).getByRole('list', { exact: true, name: 'Actions' }).locator(':scope > li');
};

test('opens the web links a count counted, and Back returns to each choice and place', async ({ page }) => {
  await page.goto('/');
  await openBytes(page, 'links.pdf', linksPdf(120, 30, '/OpenAction [3 0 R /Fit]'));
  await expect(page.locator('[data-finding="web links"] dt')).toHaveText('Web linkshttps://example.com/1 and 29 other addresses');
  await expect(page.locator('[data-finding="scripts"] dt')).toHaveText('Scripts151 actions · Opens at page 1');

  const panel = page.getByRole('region', { name: 'PDF actions' });
  const status = panel.getByRole('status').getByRole('paragraph').first();
  const sections = page.getByRole('navigation', { name: 'Document sections' });
  const back = page.getByRole('button', { exact: true, name: 'Back' });
  const top = (locator: Locator) => {
    return locator.evaluate((element) => {
      return element.getBoundingClientRect().top;
    });
  };

  await overviewFinding(page, 'web links').click();
  await expect(status).toHaveText('Web links: 30');
  await expect(actionRows(page)).toHaveCount(30);
  await expect(actionFilter(page, 'Web links')).toHaveAttribute('aria-pressed', 'true');
  // The script after the last link isn't one of the links, so the link comes first and says what it leads to.
  await expect(actionRows(page).filter({ hasText: 'Followed by 1 more action.' })).toHaveCount(1);
  await expect(actionRows(page).first()).toContainText('Link to https://example.com/30');
  await expect(actionRows(page).first()).toContainText('Later in the chain: Runs a script');
  // A byte outside every object is a step that leaves the list as it is.
  await page.getByRole('button', { exact: true, name: 'Offset 0, byte 25' }).click();
  await expect(page.getByText('Byte 0x0 has no known containing object')).toBeVisible();
  await expect(status).toHaveText('Web links: 30');
  await back.click();

  const inspect = actionRows(page).nth(20).getByRole('button', { name: 'Inspect holder 3 0 obj' });

  await inspect.scrollIntoViewIfNeeded();
  const before = await top(inspect);

  await inspect.click();
  await expect(page.getByRole('heading', { name: /3 0\s+obj/ })).toBeVisible();

  // The explorer opens everything, as a step of its own, and narrowing that list leaves the earlier step alone.
  await sections.getByRole('button', { name: /^Actions/ }).click();
  await expect(status).toHaveText('151 actions · 1 destination · 1 marked for review');
  await actionFilter(page, 'Scripts').click();
  await expect(status).toHaveText('Scripts: 1');
  await expect(actionRows(page).getByRole('heading')).toHaveText('After another action, when the link is clicked');
  await sections.getByRole('button', { name: /^Actions/ }).click();
  await expect(actionFilter(page, 'All')).toHaveAttribute('aria-pressed', 'true');

  await back.click();
  await expect(status).toHaveText('Scripts: 1');
  await back.click();
  await back.click();
  await expect(status).toHaveText('Web links: 30');
  await expect
    .poll(async () => {
      return Math.abs((await top(inspect)) - before);
    })
    .toBeLessThan(2);
});

test('narrows Actions from the keyboard on a phone, with long addresses inside the page', async ({ page }) => {
  await page.setViewportSize({ height: 844, width: 390 });
  await page.goto('/');

  const long = `https://example.com/${'a'.repeat(400)}`;

  await openBytes(
    page,
    'long-address.pdf',
    classicPdf([
      [1, '<< /Type /Catalog /Pages 2 0 R >>'],
      [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
      [
        3,
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Annots [
          << /Type /Annot /Subtype /Link /Rect [0 0 9 9] /A << /S /URI /URI ${utf16String(`\u202e${long}`)} >> >>
          << /Type /Annot /Subtype /Link /Rect [0 0 9 9] /Dest [3 0 R /Fit] >> ] >>`,
      ],
    ]).bytes
  );

  const overflow = (locator: Locator) => {
    return locator.evaluate((element) => {
      const area = element.closest('[data-pane-scroll-area]')!;

      return area.scrollWidth - area.clientWidth;
    });
  };

  const finding = page.locator('[data-finding="web links"]');

  await expect(finding).toContainText('⟨U+202E⟩https://example.com/aaa');
  await expect(finding.getByRole('link')).toHaveCount(0);
  await expect(overviewFinding(page, 'web links')).toBeInViewport({ ratio: 1 });
  expect(await overflow(finding)).toBe(0);

  await overviewFinding(page, 'web links').click();
  await expect(actionRows(page)).toContainText(`⟨U+202E⟩${long}`);
  expect(await overflow(actionRows(page))).toBe(0);

  const internal = actionFilter(page, 'Links within the PDF');

  await internal.focus();
  await page.keyboard.press('Enter');
  await expect(internal).toBeFocused();
  await expect(internal).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('region', { name: 'PDF actions' }).getByRole('status')).toHaveText('Links within the PDF: 1');
  await expect(actionRows(page)).toHaveCount(0);
  expect((await internal.boundingBox())!.height).toBeGreaterThanOrEqual(44);
});

test('says in each narrowed list that a count from a damaged file is a minimum', async ({ page }) => {
  const whole = onePagePdf(
    `${OPENING_SCRIPTS.replace('/JavaScript <<', '/EmbeddedFiles << /Names [(a) 5 0 R] >> /JavaScript <<')} /AA << /WC << /S /URI /URI (https://example.com/) >> >>`,
    [
      [4, '<< /Type /EmbeddedFile /Length 1 >>\nstream\nx\nendstream'],
      [5, '<< /Type /Filespec /F (setup.exe) /EF << /F 4 0 R >> >>'],
    ]
  );
  const text = Buffer.from(whole).toString('latin1');
  const leftOut = '2 actions marked for review aren’t in this list. Choose All to see them.';

  await page.goto('/');

  for (const [name, damaged] of [
    ['bad-offset.pdf', text.replace(/startxref\s+\d+/, 'startxref\n7')],
    ['cut-off.pdf', text.slice(0, text.lastIndexOf('xref\n0'))],
  ]) {
    await openBytes(page, name, Buffer.from(damaged, 'latin1'));

    for (const [finding, count, listed] of [
      ['scripts', 'At least 2', 'Scripts: At least 2'],
      ['web links', 'At least 1', `Web links: At least 1${leftOut}`],
      ['attachments', 'At least 1', '1 resource · Check incomplete, so there may be more'],
    ] as const) {
      await expect(overviewFinding(page, finding)).toHaveText(count);
      await overviewFinding(page, finding).click();
      await expect(page.getByRole('region', { name: /^(PDF actions|Visual resource browser)$/ }).getByRole('status')).toHaveText(listed);
      await page.getByRole('button', { exact: true, name: 'Back' }).click();
    }

    await triageRow(page, 'opening').getByRole('button').click();
    await expect(actionFilter(page, 'Scripts')).toHaveText('Scripts 2+');
    await expect(page.getByRole('region', { name: 'PDF actions' }).getByRole('status')).toHaveText(
      'Start when the document opens: At least 2'
    );
    await expect(actionRows(page)).toHaveCount(2);
  }
});

test('says that a narrowed list leaves out a program that starts on opening', async ({ page }) => {
  await page.goto('/');
  await openBytes(page, 'launch.pdf', onePagePdf('/OpenAction << /S /Launch /F (setup.exe) >>'));
  await expect(page.locator('[data-finding="scripts"] dt')).toContainText('1 launch action runs when the document opens');
  await overviewFinding(page, 'scripts').click();

  // The note is in the status, so it is announced with the count.
  const status = page.getByRole('region', { name: 'PDF actions' }).getByRole('status');

  await expect(actionRows(page)).toHaveCount(0);
  await expect(status).toHaveText('Scripts: 01 action marked for review isn’t in this list. Choose All to see it.');
  await actionFilter(page, 'Launch actions').click();
  await expect(status).toHaveText('Launch actions: 1');
  await actionFilter(page, 'All').click();
  await expect(status).toHaveText('1 action · 1 marked for review');
  await expect(actionRows(page)).toHaveCount(1);
});

test('marks an attachment that can run code before it is downloaded', async ({ page }) => {
  await page.goto('/');
  await openBytes(
    page,
    'program.pdf',
    onePagePdf('/Names << /EmbeddedFiles << /Names [(a) 5 0 R (b) 6 0 R] >> >>', [
      [4, embeddedFile],
      [5, '<< /Type /Filespec /F (notes.txt) /EF << /F 4 0 R >> >>'],
      [6, '<< /Type /Filespec /F (setup.exe) /EF << /F 7 0 R >> >>'],
      [7, embeddedFile],
    ])
  );
  await expect(page.locator('[data-finding="attachments"] dt')).toHaveText('AttachmentsFiles stored inside the PDF · 1 can run code');
  await overviewFinding(page, 'attachments').click();
  await expect(attachmentCards(page)).toHaveCount(2);
  await expect(attachmentCards(page).filter({ hasText: 'Can run code' })).toHaveCount(1);
  await expect(attachmentCards(page).filter({ hasText: 'Can run code' })).toContainText('setup.exe');
});

test('says on a card that a program is among the files it does not show yet', async ({ page }) => {
  const ids = Array.from({ length: 22 }, (_, index) => {
    return index + 10;
  });
  const specifications = ids.map((id) => {
    return `(f${id}) << /Type /Filespec /F (${id === 31 ? 'setup.exe' : `notes-${id}.txt`}) /EF << /F ${id} 0 R >> >>`;
  });

  await page.goto('/');
  await openBytes(
    page,
    'hidden-program.pdf',
    onePagePdf('/Names << /EmbeddedFiles 5 0 R >>', [
      [5, `<< /Names [${specifications.join(' ')}] >>`],
      ...ids.map((id): [number, string] => {
        return [id, embeddedFile];
      }),
    ])
  );
  await expect(page.locator('[data-finding="attachments"] dt')).toContainText('1 can run code');
  await overviewFinding(page, 'attachments').click();

  const card = attachmentCards(page).filter({ hasText: 'notes-10.txt' });
  const warning = card.getByText('1 of these files can run code');

  await expect(warning).toBeVisible();
  await expect(card.getByText('setup.exe')).toHaveCount(0);
  await expect(card.getByText('Can run code', { exact: true })).toHaveCount(0);

  await card.getByRole('button', { name: 'Show more downloads (2 remaining)' }).click();
  await expect(card.getByText('Can run code', { exact: true })).toBeVisible();
  await expect(warning).toHaveCount(0);
});

test('shows links within the PDF as a minimum when the destination list was cut short', async ({ page }) => {
  const destination = '<< /Type /Annot /Subtype /Link /Rect [0 0 9 9] /Dest [3 0 R /Fit] >>';
  const web = '<< /Type /Annot /Subtype /Link /Rect [0 0 9 9] /A << /S /URI /URI (https://example.com/) >> >>';

  await page.goto('/');
  await openBytes(
    page,
    'many-destinations.pdf',
    classicPdf([
      [1, '<< /Type /Catalog /Pages 2 0 R >>'],
      [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
      [3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Annots [${destination.repeat(5001)} ${web}] >>`],
    ]).bytes
  );
  await overviewFinding(page, 'web links').click();

  const status = page.getByRole('region', { name: 'PDF actions' }).getByRole('status');

  // The limit leaves out destinations only, so the other counts stay exact.
  await expect(status).toHaveText('Web links: 1');
  await expect(actionFilter(page, 'Web links')).toHaveText('Web links 1');
  await expect(actionFilter(page, 'All')).toHaveText('All 5,001+');
  await expect(actionFilter(page, 'Links within the PDF')).toHaveText('Links within the PDF 5,000+');
  await actionFilter(page, 'Links within the PDF').click();
  await expect(status).toHaveText('Links within the PDF: At least 5,000');
});

test('lists information notes under a heading of their own, apart from the issues that are counted', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Open local PDF').setInputFiles(resolve('tests/fixtures/encryption/AES-256-password.pdf'));
  await page.getByLabel('PDF password').fill('secret');
  await page.getByRole('button', { exact: true, name: 'Unlock PDF' }).click();
  await expect(overviewFinding(page, 'issues')).toHaveText('0');
  await expect(page.locator('[data-finding="issues"]')).toContainText('1 information note');
  await overviewFinding(page, 'issues').click();

  const panel = page.getByRole('region', { name: 'PDF issues' });

  await expect(panel.getByText('No issues detected by these checks.')).toBeVisible();
  await expect(panel.getByRole('heading', { level: 2 })).toHaveText(['Information notes']);
  await expect(panel.getByRole('heading', { level: 3 })).toHaveText(['Document unlocked locally']);
});

/** UTF-16 with a byte order mark, as a hexadecimal PDF string. */
const utf16String = (text: string) => {
  return `<feff${Buffer.from(text, 'utf16le').swap16().toString('hex')}>`;
};

const infoPdf = (info: string) => {
  return classicPdf(
    [
      [1, '<< /Type /Catalog /Pages 2 0 R >>'],
      [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
      [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>'],
      [4, info],
    ],
    { trailer: '/Info 4 0 R' }
  ).bytes;
};

const documentDetails = (page: Page) => {
  return page.locator('[data-document-details]');
};

test('shows the document details the file has, with a link to the object they come from', async ({ page }) => {
  const details = documentDetails(page);

  await page.goto('/');
  await openBytes(
    page,
    'details.pdf',
    infoPdf("<< /Title (Annual report) /Author () /CreationDate (D:20261230160729-08'00') /ModDate (yesterday) >>")
  );
  await expect(details.getByRole('heading', { name: 'Document details' })).toBeVisible();
  await expect(details.getByRole('term')).toHaveText([
    'Title',
    'AuthorEmpty string',
    'Created',
    'ModifiedNot a valid PDF date, shown as stored',
  ]);
  await expect(details.getByRole('definition')).toHaveText(['Annual report', '', '30 December 2026, 16:07:29 UTC−08:00', 'yesterday']);
  await details.getByRole('button', { exact: true, name: 'Open 4 0 obj' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText('4 0');
  await page.getByRole('button', { exact: true, name: 'Back' }).click();
  await expect(details).toBeVisible();

  const broken = Buffer.from(infoPdf('<< /Title (Found) >>'))
    .toString('latin1')
    .replace(/startxref\n\d+/, 'startxref\n1');

  await openBytes(page, 'rebuilt.pdf', Buffer.from(broken, 'latin1'));
  await expect(details.getByRole('definition')).toHaveText(['Found']);
  await expect(details).toContainText('The cross-references were rebuilt, so they may come from an older version of the file.');

  // Saved again by an app that leaves /Info out of the new trailer, as pypdf does.
  const saved = Buffer.from(infoPdf('<< /Title (Kept) >>')).toString('latin1');
  const update = `${saved}xref\n0 1\n0000000000 65535 f \ntrailer\n<< /Size 5 /Root 1 0 R /Prev ${/startxref\n(\d+)/.exec(saved)![1]} >>\nstartxref\n${saved.length}\n%%EOF\n`;

  await openBytes(page, 'updated.pdf', Buffer.from(update, 'latin1'));
  await expect(details.getByRole('definition')).toHaveText(['Kept']);
  await expect(details).toContainText(
    '4 0 obj. The latest update to this file left out the link to these details, so the link in an earlier version was used. The program'
  );

  await openBytes(page, 'none.pdf', onePagePdf());
  await expect(page.getByRole('heading', { name: 'File details' })).toBeVisible();
  await expect(details).toHaveCount(0);

  await openBytes(page, 'number.pdf', infoPdf('42'));
  await expect(details).toContainText('should be a dictionary, but it is a number, so it can’t be read. See 4 0 obj.');
});

test('says the details of a locked file are locked, and shows them once it is unlocked', async ({ page }) => {
  const body = encryptBody(4, 0, '<< /Title (Locked) >>', { password: true });
  const details = documentDetails(page);

  await page.goto('/');
  await openBytes(
    page,
    'locked-details.pdf',
    classicPdf(
      [
        [1, '<< /Type /Catalog /Pages 2 0 R >>'],
        [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
        [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>'],
        [4, body],
      ],
      { trailer: `/Info 4 0 R ${PASSWORD_TRAILER}` }
    ).bytes
  );
  await expect(details).toContainText('Locked. Unlock the PDF to read any title, author, producer and dates it has.');
  await expect(details.getByRole('definition')).toHaveCount(0);
  await page.getByLabel('PDF password').fill('secret');
  await page.getByRole('button', { exact: true, name: 'Unlock PDF' }).click();
  await expect(details.getByRole('definition')).toHaveText(['Locked']);
  await expect(details).not.toContainText('Unlock the PDF');

  await openBytes(
    page,
    'unsupported.pdf',
    classicPdf([[1, '<< /Type /Catalog >>']], { trailer: '/Info 4 0 R /Encrypt << /Filter /Unknown /V 9 /R 9 >>' }).bytes
  );
  await expect(page.getByLabel('PDF password')).toHaveCount(0);
  await expect(details).toContainText('Locked. The inspector can’t decrypt this PDF');
});

for (const [width, colorScheme] of [
  [390, 'light'],
  [768, 'dark'],
  [1440, 'light'],
  [1440, 'dark'],
] as const) {
  test(`keeps hostile and long document details in their column as plain text at ${width}px in ${colorScheme} mode`, async ({ page }) => {
    const markup = '<img src=x onerror="document.title=1"><a href="https://example.com/">https://example.com/</a>';
    const stacked = `Z${'\u0301'.repeat(200)}`;
    const values = [`${markup}   \nAuthor\u202eAda`, `تقرير سنوي ${'م'.repeat(300)}`, `${stacked}${'x'.repeat(2000)}`];

    await page.emulateMedia({ colorScheme });
    await page.setViewportSize({ height: 900, width });
    await page.goto('/');
    await openBytes(
      page,
      'hostile.pdf',
      infoPdf(
        `<< /Title ${utf16String(values[0])} /Author ${utf16String(values[1])} /Producer ${utf16String(values[2])} /CreationDate (D:20261230160729+01'00') >>`
      )
    );

    const details = documentDetails(page);
    const shown = details.getByRole('definition');

    await expect(shown).toHaveCount(4);
    await expect(shown.nth(0)).toHaveText(`${markup}   ⟨U+000A⟩Author⟨U+202E⟩Ada`, { useInnerText: true });
    await expect(shown.nth(1)).toHaveText(values[1]);
    await expect(shown.nth(2)).toHaveText(values[2].slice(0, 500));
    await expect(details.getByRole('term').nth(2)).toContainText('Cut short, as it is very long');
    await expect(details.locator('a, img')).toHaveCount(0);
    await expect(details.getByRole('button')).toHaveCount(1);

    const layout = await details.evaluate((section) => {
      const area = section.closest('[data-pane-scroll-area]')!;

      return {
        overflow: area.scrollWidth - area.clientWidth,
        rows: [...section.querySelectorAll('dl > div')].map((element) => {
          const [term, value] = [element.querySelector('dt')!, element.querySelector('dd')!].map((cell) => {
            return cell.getBoundingClientRect();
          });

          const clipped = getComputedStyle(element.querySelector('dd')!).overflow === 'hidden';

          return `${value.left >= term.right ? 'apart' : 'overlapping'} and ${clipped ? 'clipped' : 'spilling'}`;
        }),
      };
    });

    expect(layout).toEqual({
      overflow: 0,
      rows: Array.from(values.concat('date'), () => {
        return 'apart and clipped';
      }),
    });
  });
}

test('lists document actions without running them, with notes and an empty state', async ({ page }) => {
  const dialogs: string[] = [];

  page.on('dialog', (dialog) => {
    dialogs.push(dialog.message());
    void dialog.dismiss();
  });

  await page.goto('/');
  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(actionsPdf().bytes),
    mimeType: 'application/pdf',
    name: 'actions.pdf',
  });
  await expect(page.getByRole('contentinfo')).toContainText('objects indexed');
  const sections = page.getByRole('navigation', { name: 'Document sections' });

  await expect(sections.getByRole('button', { name: /^Actions/ })).toContainText('15');
  await sections.getByRole('button', { name: /^Actions/ }).click();
  const panel = page.getByRole('region', { name: 'PDF actions' });

  await expect(panel.getByRole('status')).toHaveText('15 actions · 2 destinations · 7 marked for review · 4 parse notes');
  await expect(panel.locator('[data-action-type="JavaScript"]')).toHaveCount(4);
  await expect(panel).toContainText('Document-level script (init)');
  await expect(panel.locator('[data-action-type="Launch"]')).toContainText('Opens a file or app');
  await expect(panel).toContainText('Cycle: /Next leads back to 7 0 obj');
  await expect(panel).toContainText('The action dictionary has no /S action type.');
  await expect(panel).toContainText('annotation 3 30 0 R could not be resolved.');
  await expect(panel).toContainText('event.rc = true;');
  await expect(panel.getByRole('listitem').filter({ hasText: 'Bookmark Chapter one' })).toContainText(
    'Goes to page 1 (resolved) · destination chapter-one'
  );
  const outlineDestination = panel.locator('[data-action-type="destination"]').filter({ hasText: 'Bookmark Chapter three' });

  await expect(outlineDestination).toContainText('Destination');
  await expect(outlineDestination).toContainText('Goes to page 2 (resolved) · destination [ 4 0 R /Fit ]');
  await expect(outlineDestination.getByRole('button', { name: 'Inspect page 2 (4 0 obj)' })).toBeVisible();
  await expect(panel.locator('[data-action-type="destination"]').filter({ hasText: 'Link annotation on page 2' })).toContainText(
    'Goes to page 1 (resolved) · destination chapter-one'
  );
  await panel.getByRole('button', { exact: true, name: 'Show decoded script' }).first().click();
  await expect(panel.getByLabel('Decoded script from 14 0 obj')).toContainText('app.alert("Sample script text.');
  await expect(panel).toContainText('Decoded stream text from 14 0 obj, read as one character per byte. Not run.');
  expect(dialogs).toEqual([]);
  await panel.getByRole('button', { exact: true, name: 'Inspect holder 1 0 obj' }).first().click();
  await expect(page.getByRole('heading', { name: /1 0\s+obj/ })).toBeVisible();
  await sections.getByRole('button', { name: /^Actions/ }).click();
  await panel.getByRole('button', { exact: true, name: 'Inspect page 2 (4 0 obj)' }).first().click();
  await expect(page.getByRole('heading', { name: /4 0\s+obj/ })).toBeVisible();
  await page.getByLabel('Open local PDF').setInputFiles(samplePath('minimal.pdf'));
  await expect(page.getByRole('contentinfo')).toContainText('5 objects indexed');
  await sections.getByRole('button', { name: /^Actions/ }).click();
  await expect(panel.getByRole('status')).toHaveText('No actions found in the sources this list covers');
  await expect(panel.getByRole('list', { name: 'Actions' }).getByRole('listitem')).toHaveCount(0);
  await expect(panel.getByText('An empty list doesn’t prove a PDF is safe.')).toBeVisible();
});

/** The heading of each row in a list, chained rows left out. */
const rowHeadings = (list: Locator) => {
  return list.locator(':scope > li > div:first-child').getByRole('heading');
};

/** A page with 60 link destinations before a web link, a link that runs a script next, and a form submission. */
const mixedActionsPdf = () => {
  const link = (entry: string) => {
    return `<< /Type /Annot /Subtype /Link /Rect [0 0 10 10] ${entry} >>`;
  };

  const annotations = [
    ...Array.from({ length: 60 }, () => {
      return link('/Dest [3 0 R /Fit]');
    }),
    link('/A << /S /URI /URI (https://example.com/) >>'),
    link('/A << /S /URI /URI (https://example.com/chained) /Next << /S /JavaScript /JS (chained script) >> >>'),
    link('/A << /S /SubmitForm /F (https://example.com/form) >>'),
  ].join(' ');

  return classicPdf([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Annots [${annotations}] >>`],
  ]);
};

test('lists flagged actions first, then other actions, then destinations in their own group', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(mixedActionsPdf().bytes),
    mimeType: 'application/pdf',
    name: 'mixed-actions.pdf',
  });
  await expect(page.getByRole('contentinfo')).toContainText('objects indexed');
  await page
    .getByRole('navigation', { name: 'Document sections' })
    .getByRole('button', { name: /^Actions/ })
    .click();
  const panel = page.getByRole('region', { name: 'PDF actions' });
  const actions = panel.getByRole('list', { exact: true, name: 'Actions' }).locator(':scope > li');
  const destinations = panel.getByRole('list', { exact: true, name: 'Destinations' }).locator(':scope > li');

  await expect(panel.getByRole('status')).toHaveText('4 actions · 60 destinations · 2 marked for review');
  await expect(actions).toHaveCount(3);
  // The web link that runs a script next is flagged with it, so the script isn't listed after unflagged rows.
  await expect(actions.nth(0)).toContainText('chained script');
  await expect(actions.nth(1)).toHaveAttribute('data-action-type', 'SubmitForm');
  // A link is headed with where it goes. What triggers it comes below.
  await expect(actions.nth(2).getByRole('heading')).toHaveText('Link to https://example.com/');
  await expect(actions.nth(2)).toContainText('When the link is clicked · Link annotation on page 1 · /A');
  await expect(destinations.first().getByRole('heading')).toHaveText('Link to page 1');
  await expect(panel.getByRole('heading', { exact: true, level: 2, name: 'Destinations' })).toBeVisible();
  await expect(destinations).toHaveCount(60);
  await expect(rowHeadings(panel.getByRole('list', { exact: true, name: 'Destinations' })).first()).toHaveJSProperty('tagName', 'H3');
});

test('shows the first issue and the first action without scrolling on a phone', async ({ page }) => {
  await page.setViewportSize({ height: 844, width: 390 });
  await page.goto('/');
  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(
      classicPdf([
        [1, '<< /Type /Catalog /Pages 2 0 R /Missing 99 0 R /OpenAction << /S /JavaScript /JS (sample) >> >>'],
        [2, '<< /Type /Pages /Kids [] /Count 0 >>'],
      ]).bytes
    ),
    mimeType: 'application/pdf',
    name: 'phone.pdf',
  });
  await expect(page.getByRole('contentinfo')).toContainText('Files stay on your device');
  for (const [section, region] of [
    ['Issues', 'PDF issues'],
    ['Actions', 'PDF actions'],
  ] as const) {
    await page.getByRole('button', { exact: true, name: 'Explorer' }).click();
    await page
      .getByRole('navigation', { name: 'Document sections' })
      .getByRole('button', { name: new RegExp(`^${section}`) })
      .click();
    const panel = page.getByRole('region', { name: region });

    await expect(rowHeadings(panel.locator('ol').first()).first()).toBeInViewport({ ratio: 1 });
    expect(
      await panel.evaluate((element) => {
        return element.scrollTop;
      })
    ).toBe(0);
    // A tap target of at least 44px.
    const summary = await panel.locator('summary').boundingBox();

    expect(summary!.height).toBeGreaterThanOrEqual(44);
  }
});

test('keeps general coverage in a closed disclosure and notes about the file outside it', async ({ page }) => {
  await page.goto('/');
  // Recovered, and its last trailer names no usable catalogue.
  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(recoveredCatalogPdf({ trailers: [{ root: 'missing' }] }).bytes),
    mimeType: 'application/pdf',
    name: 'recovered.pdf',
  });
  await expect(page.getByRole('contentinfo')).toContainText('Recovered structure');
  const sections = page.getByRole('navigation', { name: 'Document sections' });

  for (const [section, region, always, general] of [
    ['Issues', 'PDF issues', 'A clean result only means no issues were detected by these checks.', /Streams are not all decoded/],
    ['Actions', 'PDF actions', 'An empty list doesn’t prove a PDF is safe.', /XFA form scripts and actions inside other objects/],
  ] as const) {
    await sections.getByRole('button', { name: new RegExp(`^${section}`) }).click();
    const panel = page.getByRole('region', { name: region });
    const summary = panel.locator('summary').first();

    await expect(summary).toHaveText('What this list covers');
    await expect(panel.getByText(always)).toBeVisible();
    await expect(panel.getByText('Structure was recovered. The inspected object set may be incomplete.')).toBeVisible();
    await expect(panel.getByText(general)).toBeHidden();
    await expect(panel.getByText('Collected parser diagnostics')).toHaveCount(section === 'Issues' ? 1 : 0);
    await summary.focus();
    await page.keyboard.press('Enter');
    await expect(panel.getByText(general)).toBeVisible();
    await page.keyboard.press('Space');
    await expect(panel.getByText(general)).toBeHidden();
  }
});

test('opens the page of a file whose offsets are all 1 byte too high, and says when a file has no pages', async ({ page }) => {
  const bytes = withOffsets(await readFile(samplePath('minimal.pdf')), (offset: number) => {
    return offset + 1;
  });
  const status = page.getByRole('contentinfo');

  await page.goto('/');
  await openBytes(page, 'offsets.pdf', Buffer.from(bytes));
  await expect(status).toContainText('Recovered structure');
  await page
    .getByRole('navigation', { name: 'Document sections' })
    .getByRole('button', { name: /^Issues/ })
    .click();
  await expect(page.getByRole('region', { name: 'PDF issues' })).toContainText(
    '5 of 5 offsets in the cross-references are 1 byte too high.'
  );
  await page.getByRole('button', { exact: true, name: 'Back' }).click();
  await page.getByRole('button', { name: 'First page' }).click();
  await expect(page.getByRole('heading', { name: 'Page 1' })).toBeVisible();

  const pageless = classicPdf([
    [1, '<< /Type /Catalog >>'],
    [2, '<< /Producer (sample) >>'],
  ]);

  await openBytes(page, 'pageless.pdf', Buffer.from(pageless.bytes));
  await expect(status).toContainText('No pages found, 2 objects indexed');
  await expect(status.locator('.lucide-triangle-alert')).toBeVisible();
  await expect(status.locator('.lucide-check')).toHaveCount(0);
});

test('says what PDFium is above a list that names it, and otherwise with what the list covers', async ({ page }) => {
  const what = /^PDFium is the engine that shows PDFs in Chrome .* It also draws the page preview here\.$/;
  const catalogue = '<< /Type /Catalog /Pages 2 0 R /Missing 99 0 R /OpenAction << /S /JavaScript /JS (sample) >> >>';

  await page.goto('/');
  for (const [status, bytes, shown] of [
    [
      '2 objects indexed',
      classicPdf([
        [1, catalogue],
        [2, '<< /Type /Pages /Kids [] /Count 0 >>'],
      ]).bytes,
      false,
    ],
    ['Recovered structure', recoveredCatalogPdf({ trailers: [] }).bytes, true],
  ] as const) {
    await page.getByLabel('Open local PDF').setInputFiles({ buffer: Buffer.from(bytes), mimeType: 'application/pdf', name: 'lists.pdf' });
    await expect(page.getByRole('contentinfo')).toContainText(status);
    for (const [section, region] of [
      ['Issues', 'PDF issues'],
      ['Actions', 'PDF actions'],
    ] as const) {
      await page
        .getByRole('navigation', { name: 'Document sections' })
        .getByRole('button', { name: new RegExp(`^${section}`) })
        .click();
      const panel = page.getByRole('region', { name: region });

      await expect(panel.getByText(what)).toHaveCount(1);
      await expect(panel.getByText(what)).toBeVisible({ visible: shown });
      await panel.getByText('What this list covers').click();
      await expect(panel.getByText(what)).toBeVisible();
    }
  }
});

test('opens the full account of an issue from the keyboard, and keeps it open after Back', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(unloadablePagePdf().bytes),
    mimeType: 'application/pdf',
    name: 'count.pdf',
  });
  await expect(page.getByRole('contentinfo')).toContainText('objects indexed');
  await page
    .getByRole('navigation', { name: 'Document sections' })
    .getByRole('button', { name: /^Issues/ })
    .click();
  const issue = page
    .getByRole('region', { name: 'PDF issues' })
    .getByRole('listitem')
    .filter({ has: page.getByRole('heading', { name: "Page count doesn't match the pages found" }) });
  const account = issue.getByText(/^\/Count should give the number of pages/);

  await expect(issue.getByText('May affect what you see')).toBeVisible();
  await expect(issue.getByText(/^The file claims more pages than it has, so page 3 can't be shown in Chrome\./)).toBeVisible();
  await expect(issue.getByText(/^Object 2 0: \/Count is 3, but the page tree lists 2 pages/)).toBeVisible();
  await expect(issue.getByText("Technical name: /Count doesn't match the pages", { exact: true })).toBeVisible();
  await expect(account).toBeHidden();
  await issue.getByText('How PDFium decides').focus();
  await page.keyboard.press('Enter');
  await expect(account).toBeVisible();
  await issue.getByRole('button', { name: 'Inspect 2 0 obj' }).click();
  await expect(page.getByRole('heading', { name: /2 0\s+obj/ })).toBeVisible();
  await page.getByRole('button', { exact: true, name: 'Back' }).click();
  await expect(account).toBeVisible();
});

test('does not say a locked file was checked in the Issues disclosure', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(encryptedPdf().bytes),
    mimeType: 'application/pdf',
    name: 'locked.pdf',
  });
  await expect(page.getByRole('contentinfo')).toContainText('Locked document');
  await page
    .getByRole('navigation', { name: 'Document sections' })
    .getByRole('button', { name: /^Issues/ })
    .click();
  const panel = page.getByRole('region', { name: 'PDF issues' });

  await expect(panel.getByRole('status')).toHaveText('Structure checks unavailable while the document is locked.');
  await expect(panel.getByText('Unlock the PDF from Overview to check its structure.')).toBeVisible();
  await panel.locator('summary').click();
  await expect(panel.getByText(/Streams are not all decoded automatically/)).toBeVisible();
  await expect(panel).not.toContainText('Collected parser diagnostics');
});

test('keeps the coverage disclosure open, and the scroll position, after Back', async ({ page }) => {
  await page.setViewportSize({ height: 844, width: 390 });
  await page.goto('/');
  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(mixedActionsPdf().bytes),
    mimeType: 'application/pdf',
    name: 'mixed-actions.pdf',
  });
  await page.getByRole('button', { exact: true, name: 'Explorer' }).click();
  await page
    .getByRole('navigation', { name: 'Document sections' })
    .getByRole('button', { name: /^Actions/ })
    .click();
  const panel = page.getByRole('region', { name: 'PDF actions' });
  const inspect = panel
    .getByRole('list', { exact: true, name: 'Destinations' })
    .locator(':scope > li')
    .nth(20)
    .getByRole('button', { name: 'Inspect holder 3 0 obj' });

  await panel.locator('summary').click();
  await inspect.scrollIntoViewIfNeeded();
  const before = (await inspect.boundingBox())!;

  await inspect.click();
  await expect(page.getByRole('heading', { name: /3 0\s+obj/ })).toBeVisible();
  await page.getByRole('button', { exact: true, name: 'Back' }).click();
  await expect(panel.locator('details')).toHaveAttribute('open', '');
  await expect
    .poll(async () => {
      return Math.abs((await inspect.boundingBox())!.y - before.y);
    })
    .toBeLessThan(2);
});

test('shows that the outline was cut short after 200 other notes, and the tip finds the bookmark script in Keys', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(crowdedNotesPdf().bytes),
    mimeType: 'application/pdf',
    name: 'crowded-notes.pdf',
  });
  await expect(page.getByRole('contentinfo')).toContainText('objects indexed');
  const sections = page.getByRole('navigation', { name: 'Document sections' });

  await sections.getByRole('button', { name: /^Actions/ }).click();
  const actions = page.getByRole('region', { name: 'PDF actions' });

  await expect(actions.getByRole('status')).toHaveText('No actions found in the sources this list covers · 201 parse notes');
  await expect(actions.getByText('Outline: more than 10,000 items. Later items are not listed.')).toBeVisible();
  await expect(actions).not.toContainText('more notes are not shown');
  await actions.locator('summary').click();
  await expect(actions.getByText('Search Keys for JS to look for JavaScript actions that aren’t listed.')).toBeVisible();
  await actions.locator('summary').click();
  await mkdir(resolve('.context'), { recursive: true });
  await page.screenshot({ animations: 'disabled', path: screenshotPath('crowded-notes-actions.png') });
  const search = page.getByRole('textbox', { exact: true, name: 'Search document' });
  const results = page.getByRole('region', { exact: true, name: 'Search results' });

  await selectSearchScope(page, 'keys');
  // JavaScript is the action's /S value, not a key, so a Keys search for it finds nothing here.
  await search.fill('JavaScript');
  await page.getByRole('button', { exact: true, name: 'Run search' }).click();
  await expect(results).toContainText('No results for “JavaScript”');
  await search.fill('JS');
  await page.getByRole('button', { exact: true, name: 'Run search' }).click();
  await expect(results).toContainText('1 match');
  await page.screenshot({ animations: 'disabled', path: screenshotPath('crowded-notes-keys-search.png') });
  await results.getByRole('button', { name: /10010 0 obj/ }).click();
  await expect(page.getByRole('heading', { name: /10010 0\s+obj/ })).toBeVisible();
  await expect(page.getByRole('main')).toContainText('Sample bookmark script. Not run.');
});

test('lists the open action from the xref table entry of a hybrid file and notes the conflicting /XRefStm entry', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(hybridConflictPdf().bytes),
    mimeType: 'application/pdf',
    name: 'hybrid-conflict.pdf',
  });
  await expect(page.getByRole('contentinfo')).toContainText('objects indexed');
  const sections = page.getByRole('navigation', { name: 'Document sections' });

  await sections.getByRole('button', { name: /^Actions/ }).click();
  const actions = page.getByRole('region', { name: 'PDF actions' });

  await expect(actions.getByRole('status')).toHaveText('1 action · 1 marked for review · 1 parse note');
  await expect(actions.locator('[data-action-type="JavaScript"]')).toContainText('/OpenAction');
  await expect(actions).toContainText(
    'The xref table and the /XRefStm cross-reference stream give different objects for object number 1. Actions are read from the objects in the table, as PDFium does.'
  );
  await mkdir(resolve('.context'), { recursive: true });
  await page.screenshot({ animations: 'disabled', path: screenshotPath('hybrid-conflict-actions.png') });
  await sections.getByRole('button', { exact: true, name: 'Overview' }).click();
  await overviewFinding(page, 'issues').click();
  const issues = page.getByRole('region', { name: 'PDF issues' });

  await expect(issues.getByRole('heading', { name: 'Two index entries for the same object' })).toBeVisible();
  await expect(issues).toContainText('Object 1 0: the xref table and the /XRefStm cross-reference stream give different objects');
  await page.screenshot({ animations: 'disabled', path: screenshotPath('hybrid-conflict-issues.png') });
});

test('says PDFium uses the /XRefStm entry of a hybrid file when it has a higher generation than the table entry', async ({ page }) => {
  const fixture = keptObjectPdf({
    sections: [
      {
        entries: { 2: 'tree', 4: 'older' },
        format: 'table',
        objects: [
          ['tree', 2, KEPT_OBJECT_BODIES.letterTree],
          ['older', 4, KEPT_OBJECT_BODIES.uri],
        ],
      },
      {
        entries: { 4: 'uri' },
        format: 'hybrid',
        objects: [
          ['uri', 4, KEPT_OBJECT_BODIES.uri],
          ['scripted', 4, KEPT_OBJECT_BODIES.script, 1],
        ],
        xrefStm: { 4: 'scripted' },
      },
    ],
  });

  await page.goto('/');
  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(fixture.bytes),
    mimeType: 'application/pdf',
    name: 'hybrid-generation.pdf',
  });
  await expect(page.getByRole('contentinfo')).toContainText('objects indexed');
  const sections = page.getByRole('navigation', { name: 'Document sections' });

  await sections.getByRole('button', { name: /^Actions/ }).click();
  const actions = page.getByRole('region', { name: 'PDF actions' });

  await expect(actions).toContainText(
    'Actions are read from the objects in the table. PDFium uses another entry for object number 4, and may run different actions.'
  );
  await expect(actions).not.toContainText('as PDFium does');
  await mkdir(resolve('.context'), { recursive: true });
  await page.screenshot({ animations: 'disabled', path: screenshotPath('hybrid-generation-actions.png') });
  await sections.getByRole('button', { exact: true, name: 'Overview' }).click();
  await overviewFinding(page, 'issues').click();
  const issues = page.getByRole('region', { name: 'PDF issues' });
  const heading = issues.getByRole('heading', { name: 'Two index entries for the same object' });

  await expect(heading).toBeVisible();
  await expect(issues).toContainText('PDFium uses the stream entry, because it has a higher generation, and may show a different object.');
  await expect(issues).toContainText(`so it reads the copy the first entry gives, at offset ${fixture.offsets.scripted}, generation 1.`);
  await expect(issues).not.toContainText('as PDFium does');
  await heading.scrollIntoViewIfNeeded();
  await page.screenshot({ animations: 'disabled', path: screenshotPath('hybrid-generation-issues.png') });
});

test('lists the open action from the catalogue the trailer names in a recovered file and notes the decoy catalogue', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(recoveredCatalogPdf().bytes),
    mimeType: 'application/pdf',
    name: 'recovered-catalog.pdf',
  });
  await expect(page.getByRole('contentinfo')).toContainText('Recovered structure');
  const sections = page.getByRole('navigation', { name: 'Document sections' });

  await sections.getByRole('button', { name: /^Actions/ }).click();
  const actions = page.getByRole('region', { name: 'PDF actions' });

  await expect(actions.getByRole('status')).toHaveText('1 action · 1 marked for review · 1 parse note');
  await expect(actions.locator('[data-action-type="JavaScript"]')).toContainText('/OpenAction');
  await expect(actions).toContainText(
    'This file has 2 catalogues. Actions reads 4 0 obj, the /Root of the last readable trailer, as PDFium does. The other catalogue, object 1, is not read.'
  );
  await mkdir(resolve('.context'), { recursive: true });
  await page.screenshot({ animations: 'disabled', path: screenshotPath('recovered-catalog-actions.png') });
});

test('labels the trailer of a recovered file as rebuilt and says where its values come from', async ({ page }) => {
  const { bytes } = recoveredCatalogPdf({
    trailers: [
      {
        raw: 'trailer\n<< /Size 30 /Root 4 0 R /ID [<01> <02>] /Info 7 0 R >>\n',
      },
    ],
  });
  const offset = Buffer.from(bytes).indexOf('trailer');

  await page.goto('/');
  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(bytes),
    mimeType: 'application/pdf',
    name: 'recovered-trailer.pdf',
  });
  await expect(page.getByRole('contentinfo')).toContainText('Recovered structure');
  await page.getByRole('navigation', { name: 'Document sections' }).getByRole('button', { exact: true, name: 'File structure' }).click();

  await expect(page.getByRole('heading', { name: 'Trailer dictionary Rebuilt' })).toBeVisible();
  await expect(page.getByText('The parser built this dictionary')).toHaveText(
    `The parser built this dictionary when it rebuilt the cross-references by scanning the file, so it is not in the file. /Size is the highest object number found, plus one. /Root is 4 0 obj, the object whose number the trailer at offset ${offset} names. /ID and /Info come from the trailer at offset ${offset}.`
  );
  await mkdir(resolve('.context'), { recursive: true });
  await page.screenshot({
    animations: 'disabled',
    path: screenshotPath('recovered-trailer.png'),
  });
});

test('says which catalogue a recovered file with no trailer is read from, in Actions and Issues', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(recoveredCatalogPdf({ trailers: [] }).bytes),
    mimeType: 'application/pdf',
    name: 'recovered-no-trailer.pdf',
  });
  await expect(page.getByRole('contentinfo')).toContainText('Recovered structure');
  const sections = page.getByRole('navigation', { name: 'Document sections' });

  await sections.getByRole('button', { name: /^Actions/ }).click();
  const actions = page.getByRole('region', { name: 'PDF actions' });

  await expect(actions.getByRole('status')).toHaveText('No actions found in the sources this list covers · 2 parse notes');
  await expect(actions).toContainText(
    'No readable trailer names a /Root. Actions reads 1 0 obj, the first catalogue found by scanning the file. PDFium does not open such a file.'
  );
  await expect(actions).toContainText('This file has 2 catalogues. The other catalogue, object 4, is not read.');
  await mkdir(resolve('.context'), { recursive: true });
  await page.screenshot({ animations: 'disabled', path: screenshotPath('recovered-no-trailer-actions.png') });
  await sections.getByRole('button', { exact: true, name: 'Overview' }).click();
  await overviewFinding(page, 'issues').click();
  const issues = page.getByRole('region', { name: 'PDF issues' });

  const heading = issues.getByRole('heading', { name: 'Inspector had to pick a starting point' });

  await expect(heading).toBeVisible();
  await expect(issues).toContainText('Recovered catalogue: No readable trailer names a /Root. The inspector reads 1 0 obj');
  await heading.scrollIntoViewIfNeeded();
  await page.screenshot({ animations: 'disabled', path: screenshotPath('recovered-no-trailer-issues.png') });
});

test('notes the catalogue PDFium reads after rebuilding the cross-references of a hybrid file whose table leaves it out', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(hybridConflictPdf({ stream: 'plain', table: 'omit' }).bytes),
    mimeType: 'application/pdf',
    name: 'hybrid-rebuild.pdf',
  });
  await expect(page.getByRole('contentinfo')).toContainText('objects indexed');
  const sections = page.getByRole('navigation', { name: 'Document sections' });

  await sections.getByRole('button', { name: /^Actions/ }).click();
  const actions = page.getByRole('region', { name: 'PDF actions' });

  await expect(actions.getByRole('status')).toHaveText('No actions found in the sources this list covers · 1 parse note');
  await expect(actions).toContainText(
    "Without the /XRefStm entries it skips, PDFium can't find the catalogue, so it rebuilds the cross-references by scanning the file and reads a different object for object number 1."
  );
  await mkdir(resolve('.context'), { recursive: true });
  await page.screenshot({ animations: 'disabled', path: screenshotPath('hybrid-rebuild-actions.png') });
  await sections.getByRole('button', { exact: true, name: 'Overview' }).click();
  await overviewFinding(page, 'issues').click();
  const issues = page.getByRole('region', { name: 'PDF issues' });

  await expect(issues.getByRole('heading', { name: 'Chrome reads some objects differently' })).toBeVisible();
  await expect(issues).toContainText('Object 1 0: PDFium reads a different object for this number.');
  await page.screenshot({ animations: 'disabled', path: screenshotPath('hybrid-rebuild-issues.png') });
});

test('notes the catalogue PDFium reads by rebuilding when the xref table marks the catalogue free', async ({ page }) => {
  const fixture = freedCatalogPdf();

  await page.goto('/');
  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(fixture.bytes),
    mimeType: 'application/pdf',
    name: 'freed-catalogue.pdf',
  });
  await expect(page.getByRole('contentinfo')).toContainText('objects indexed');
  const sections = page.getByRole('navigation', { name: 'Document sections' });

  await sections.getByRole('button', { name: /^Actions/ }).click();
  const actions = page.getByRole('region', { name: 'PDF actions' });

  await expect(actions).toContainText(
    'The cross-references give the catalogue no in-use entry, so PDFium rebuilds them by scanning the file and reads an unindexed copy of object 1 as the catalogue.'
  );
  await mkdir(resolve('.context'), { recursive: true });
  await page.screenshot({ animations: 'disabled', path: screenshotPath('freed-catalogue-actions.png') });
  await sections.getByRole('button', { exact: true, name: 'Overview' }).click();
  await overviewFinding(page, 'issues').click();
  const issues = page.getByRole('region', { name: 'PDF issues' });
  const heading = issues.getByRole('heading', { name: 'Main record missing from the index' });

  await expect(heading).toBeVisible();
  await expect(issues).toContainText(
    `Object 1 0: the cross-references give the catalogue no in-use entry, so the inspector reads none. PDFium rebuilds the cross-references by scanning the file and reads the last copy, at offset ${fixture.catalogs.scripted}.`
  );
  await heading.scrollIntoViewIfNeeded();
  await page.screenshot({ animations: 'disabled', path: screenshotPath('freed-catalogue-issues.png') });
});

test('notes the catalogue PDFium reads when an older section frees the catalogue with a higher generation', async ({ page }) => {
  const fixture = freedCatalogPdf({
    sections: [
      { catalogue: 'freed', format: 'table' },
      { catalogue: 'plain', format: 'table' },
    ],
  });

  await page.goto('/');
  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(fixture.bytes),
    mimeType: 'application/pdf',
    name: 'freed-generation-catalogue.pdf',
  });
  await expect(page.getByRole('contentinfo')).toContainText('objects indexed');
  const sections = page.getByRole('navigation', { name: 'Document sections' });

  await sections.getByRole('button', { name: /^Actions/ }).click();
  const actions = page.getByRole('region', { name: 'PDF actions' });

  await expect(actions).toContainText(
    "PDFium keeps an entry that marks the catalogue free, as it doesn't let an in-use entry replace a free one with a higher generation, so it rebuilds the cross-references by scanning the file and reads an unindexed copy of object 1 as the catalogue."
  );
  await mkdir(resolve('.context'), { recursive: true });
  await page.screenshot({ animations: 'disabled', path: screenshotPath('freed-generation-actions.png') });
  await sections.getByRole('button', { exact: true, name: 'Overview' }).click();
  await overviewFinding(page, 'issues').click();
  const issues = page.getByRole('region', { name: 'PDF issues' });
  const heading = issues.getByRole('heading', { name: 'Chrome reads the main record differently' });

  await expect(heading).toBeVisible();
  await expect(issues).toContainText(
    `Object 1 0: PDFium reads a different catalogue. It keeps an entry that marks the catalogue free with generation 1 and doesn't let the in-use entry, generation 0, replace it, so it rebuilds the cross-references by scanning the file and reads the last copy with the highest generation, at offset ${fixture.catalogs.scripted}.`
  );
  await heading.scrollIntoViewIfNeeded();
  await page.screenshot({ animations: 'disabled', path: screenshotPath('freed-generation-issues.png') });
});

test('notes the catalogue PDFium reads when an older section gives it in use with a higher generation', async ({ page }) => {
  const fixture = freedCatalogPdf({
    copies: [
      ['scripted', 1],
      ['plain', 0],
    ],
    sections: [
      { catalogue: 'scripted', format: 'table' },
      { catalogue: 'plain', format: 'table' },
    ],
  });

  await page.goto('/');
  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(fixture.bytes),
    mimeType: 'application/pdf',
    name: 'kept-generation-catalogue.pdf',
  });
  await expect(page.getByRole('contentinfo')).toContainText('objects indexed');
  const sections = page.getByRole('navigation', { name: 'Document sections' });

  await sections.getByRole('button', { name: /^Actions/ }).click();
  const actions = page.getByRole('region', { name: 'PDF actions' });

  await expect(actions).toContainText(
    'PDFium keeps another in-use catalogue entry than the one the inspector uses and reads an unindexed copy of object 1 as the catalogue.'
  );
  await mkdir(resolve('.context'), { recursive: true });
  await page.screenshot({ animations: 'disabled', path: screenshotPath('kept-generation-actions.png') });
  await sections.getByRole('button', { exact: true, name: 'Overview' }).click();
  await overviewFinding(page, 'issues').click();
  const issues = page.getByRole('region', { name: 'PDF issues' });
  const heading = issues.getByRole('heading', { name: 'Chrome reads the main record differently' });

  await expect(heading).toBeVisible();
  await expect(issues).toContainText(
    `Object 1 0: PDFium reads a different catalogue. It keeps an in-use entry it reads first, with generation 1, and doesn't let the in-use entry, generation 0, replace it, so it reads the copy the first entry gives, at offset ${fixture.catalogs.scripted}, generation 1.`
  );
  await heading.scrollIntoViewIfNeeded();
  await page.screenshot({ animations: 'disabled', path: screenshotPath('kept-generation-issues.png') });
});

for (const { cause, name, sections: layout } of [
  {
    cause: "It keeps an in-use entry it reads first, with generation 1, and doesn't let the in-use entry, generation 0, replace it",
    name: 'an older section gives a higher generation',
    sections: [
      {
        entries: { 1: 'kept', 2: 'tree', 4: 'uri' },
        format: 'table',
        objects: [
          ['kept', 1, '42', 1],
          ['tree', 2, KEPT_OBJECT_BODIES.letterTree],
          ['uri', 4, KEPT_OBJECT_BODIES.uri],
        ],
      },
      { entries: { 1: 'catalogue' }, format: 'table' },
    ],
  },
  {
    cause: "An /XRefStm stream the inspector couldn't parse gives the catalogue another entry, which PDFium keeps",
    name: 'an unparsed /XRefStm stream gives',
    sections: [
      {
        entries: { 2: 'tree', 4: 'uri' },
        format: 'table',
        objects: [
          ['tree', 2, KEPT_OBJECT_BODIES.letterTree],
          ['uri', 4, KEPT_OBJECT_BODIES.uri],
        ],
      },
      { entries: {}, format: 'hybrid', objects: [['kept', 1, '42']], unsized: true, xrefStm: { 1: 'kept' } },
    ],
  },
]) {
  test(`says PDFium cannot open a file when the catalogue copy ${name} is not a dictionary`, async ({ page }) => {
    const fixture = keptObjectPdf({ sections: layout });
    const file = name.startsWith('an older') ? 'kept-number' : 'unparsed-number';

    await page.goto('/');
    await page.getByLabel('Open local PDF').setInputFiles({
      buffer: Buffer.from(fixture.bytes),
      mimeType: 'application/pdf',
      name: `${file}-catalogue.pdf`,
    });
    await expect(page.getByRole('contentinfo')).toContainText('objects indexed');
    const sections = page.getByRole('navigation', { name: 'Document sections' });

    await sections.getByRole('button', { name: /^Actions/ }).click();
    await expect(page.getByRole('region', { name: 'PDF actions' })).toContainText(
      "That entry leads to a copy that isn't a dictionary, so PDFium can't open the file."
    );
    await mkdir(resolve('.context'), { recursive: true });
    await page.screenshot({ animations: 'disabled', path: screenshotPath(`${file}-actions.png`) });
    await sections.getByRole('button', { exact: true, name: 'Overview' }).click();
    await overviewFinding(page, 'issues').click();
    const issues = page.getByRole('region', { name: 'PDF issues' });
    const heading = issues.getByRole('heading', { name: 'Chrome reads an unusable copy of the main record' });

    await expect(heading).toBeVisible();
    await expect(issues).toContainText(`Object 1 0: PDFium can't open the file. ${cause}`);
    await expect(issues).not.toContainText('PDFium reads a different catalogue');
    await heading.scrollIntoViewIfNeeded();
    await page.screenshot({ animations: 'disabled', path: screenshotPath(`${file}-issues.png`) });
  });
}

test('notes the action PDFium reads when an older section gives it in use with a higher generation', async ({ page }) => {
  const fixture = keptObjectPdf({
    sections: [
      {
        entries: { 2: 'tree', 4: 'scripted' },
        format: 'table',
        objects: [
          ['tree', 2, KEPT_OBJECT_BODIES.letterTree],
          ['scripted', 4, KEPT_OBJECT_BODIES.script, 1],
        ],
      },
      { entries: { 4: 'uri' }, format: 'table', objects: [['uri', 4, KEPT_OBJECT_BODIES.uri]] },
    ],
  });

  await page.goto('/');
  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(fixture.bytes),
    mimeType: 'application/pdf',
    name: 'kept-generation-action.pdf',
  });
  await expect(page.getByRole('contentinfo')).toContainText('objects indexed');
  const sections = page.getByRole('navigation', { name: 'Document sections' });

  await sections.getByRole('button', { name: /^Actions/ }).click();
  await expect(page.getByRole('region', { name: 'PDF actions' })).toContainText(
    'PDFium keeps other entries than the ones the inspector uses and reads a different object for object number 4.'
  );
  await mkdir(resolve('.context'), { recursive: true });
  await page.screenshot({ animations: 'disabled', path: screenshotPath('kept-object-actions.png') });
  await sections.getByRole('button', { exact: true, name: 'Overview' }).click();
  await overviewFinding(page, 'issues').click();
  const issues = page.getByRole('region', { name: 'PDF issues' });
  const heading = issues.getByRole('heading', { name: 'Chrome reads some objects differently' });

  await expect(heading).toBeVisible();
  await expect(issues).toContainText(`so it reads the copy the first entry gives, at offset ${fixture.offsets.scripted}, generation 1.`);
  await heading.scrollIntoViewIfNeeded();
  await page.screenshot({ animations: 'disabled', path: screenshotPath('kept-object-issues.png') });
});

test('notes the catalogue PDFium reads when an /XRefStm stream the inspector cannot parse frees it', async ({ page }) => {
  const fixture = freedCatalogPdf({
    sections: [
      { catalogue: 'plain', format: 'table' },
      { catalogue: 'omit', format: 'hybrid', unsized: true, xrefStm: 'freed' },
    ],
  });

  await page.goto('/');
  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(fixture.bytes),
    mimeType: 'application/pdf',
    name: 'unparsed-xrefstm-catalogue.pdf',
  });
  await expect(page.getByRole('contentinfo')).toContainText('objects indexed');
  const sections = page.getByRole('navigation', { name: 'Document sections' });

  await sections.getByRole('button', { name: /^Actions/ }).click();
  const actions = page.getByRole('region', { name: 'PDF actions' });

  await expect(actions).toContainText(
    "PDFium keeps the catalogue entry of an /XRefStm stream the inspector couldn't parse, and that entry doesn't lead to the catalogue, so it rebuilds the cross-references by scanning the file and reads an unindexed copy of object 1 as the catalogue."
  );
  await mkdir(resolve('.context'), { recursive: true });
  await page.screenshot({ animations: 'disabled', path: screenshotPath('unparsed-xrefstm-actions.png') });
  await sections.getByRole('button', { exact: true, name: 'Overview' }).click();
  await overviewFinding(page, 'issues').click();
  const issues = page.getByRole('region', { name: 'PDF issues' });
  const heading = issues.getByRole('heading', { name: 'Chrome reads the main record differently' });

  await expect(heading).toBeVisible();
  await expect(issues).toContainText(
    `Object 1 0: PDFium reads a different catalogue. An /XRefStm stream the inspector couldn't parse marks the catalogue free with generation 1, and PDFium keeps that entry, so it rebuilds the cross-references by scanning the file and reads the last copy with the highest generation, at offset ${fixture.catalogs.scripted}.`
  );
  await heading.scrollIntoViewIfNeeded();
  await page.screenshot({ animations: 'disabled', path: screenshotPath('unparsed-xrefstm-issues.png') });
});

test("notes the catalogue PDFium reads when it can't load an /XRefStm stream", async ({ page }) => {
  const fixture = freedCatalogPdf({
    sections: [
      { catalogue: 'plain', format: 'table' },
      { catalogue: 'omit', format: 'hybrid', widths: '1 4', xrefStm: 'omit' },
    ],
  });

  await page.goto('/');
  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(fixture.bytes),
    mimeType: 'application/pdf',
    name: 'unloadable-xrefstm.pdf',
  });
  await expect(page.getByRole('contentinfo')).toContainText('objects indexed');
  const sections = page.getByRole('navigation', { name: 'Document sections' });

  await sections.getByRole('button', { name: /^Actions/ }).click();
  const actions = page.getByRole('region', { name: 'PDF actions' });

  await expect(actions).toContainText(
    "PDFium can't load an /XRefStm stream, so it rebuilds the cross-references by scanning the file and reads an unindexed copy of object 1 as the catalogue."
  );
  await mkdir(resolve('.context'), { recursive: true });
  await page.screenshot({ animations: 'disabled', path: screenshotPath('unloadable-xrefstm-actions.png') });
  await sections.getByRole('button', { exact: true, name: 'Overview' }).click();
  await overviewFinding(page, 'issues').click();
  const issues = page.getByRole('region', { name: 'PDF issues' });
  const heading = issues.getByRole('heading', { name: 'Chrome reads the main record differently' });

  await expect(heading).toBeVisible();
  await expect(issues).toContainText("because its /W isn't an array of at least three widths, so it rebuilds the cross-references");
  await expect(issues).toContainText(
    `Object 1 0: PDFium reads a different catalogue. It can't load an /XRefStm stream, so it rebuilds the cross-references by scanning the file and reads the last copy with the highest generation, at offset ${fixture.catalogs.scripted}.`
  );
  await heading.scrollIntoViewIfNeeded();
  await page.screenshot({ animations: 'disabled', path: screenshotPath('unloadable-xrefstm-issues.png') });
});

test('follows page references, reads stream representations, and navigates history', async ({ page }) => {
  await openMinimal(page);
  await page.getByRole('button', { exact: true, name: 'First page' }).click();
  await expect(page.getByRole('heading', { name: /3 0\s+obj/ })).toBeVisible();
  await expect(page.getByRole('button', { exact: true, name: 'Explain /Contents' })).toBeVisible();
  await page.getByRole('button', { exact: true, name: '4 0 R' }).first().click();
  await expect(page.getByRole('heading', { name: /4 0\s+obj/ })).toBeVisible();
  await expect(page.locator('[data-hex-byte][data-selected]').first()).toBeVisible();
  await page.getByRole('tab', { exact: true, name: 'Raw stream' }).click();
  await expect(page.getByRole('tabpanel', { exact: true, name: 'Raw stream' })).toContainText('Hello, PDF internals.');
  await page.getByRole('tab', { exact: true, name: 'Decoded' }).click();
  await expect(page.getByRole('tabpanel', { exact: true, name: 'Decoded' })).toContainText('Hello, PDF internals.');
  await expect(page.getByRole('tabpanel', { exact: true, name: 'Decoded' })).toContainText(
    'Decoded offsets differ from original file offsets.'
  );
  await page.getByRole('button', { exact: true, name: 'Back' }).click();
  await expect(page.getByRole('tab', { exact: true, name: 'Raw stream' })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('button', { exact: true, name: 'Back' }).click();
  await expect(page.getByRole('tab', { exact: true, name: 'Properties' })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('button', { exact: true, name: 'Back' }).click();
  await expect(page.getByRole('heading', { name: /3 0\s+obj/ })).toBeVisible();
  await page.getByRole('button', { exact: true, name: 'Forward' }).click();
  await expect(page.getByRole('heading', { name: /4 0\s+obj/ })).toBeVisible();
  await page.getByRole('tab', { exact: true, name: 'Decoded' }).click();
  await expect(page.getByRole('tab', { exact: true, name: 'Decoded' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('tabpanel', { exact: true, name: 'Decoded' })).toContainText('Hello, PDF internals.');
  await page.screenshot({
    animations: 'disabled',
    fullPage: true,
    path: screenshotPath('desktop.png'),
  });
});

for (const [label, name, bytes, message, chain] of [
  [
    'malformed predictor settings',
    'zero-columns.pdf',
    predictorPdf('/Predictor 2 /Columns 0').bytes,
    'Predictor /Columns must be a positive integer, not 0.',
    'FlateDecode',
  ],
  [
    'an unsupported TIFF predictor sample size',
    'three-bit-samples.pdf',
    predictorPdf('/Predictor 2 /Columns 4 /BitsPerComponent 3').bytes,
    "The TIFF predictor doesn't support 3 bits per component: /BitsPerComponent must be 1, 2, 4, 8 or 16.",
    'FlateDecode',
  ],
  [
    'a filter chain past the limit',
    'long-chain.pdf',
    flateChainPdf(9).bytes,
    'Decoded inspection stops at chains of 8 filters, and this stream lists 9.',
    `${Array.from({ length: 8 }, () => {
      return 'FlateDecode';
    }).join(' → ')} → 1 more`,
  ],
] as const) {
  test(`reports ${label} in Decoded and keeps the raw bytes`, async ({ page }) => {
    await page.getByLabel('Open local PDF').setInputFiles({
      buffer: Buffer.from(bytes),
      mimeType: 'application/pdf',
      name,
    });
    await expect(page.getByRole('contentinfo')).toContainText('5 objects indexed');
    await page.getByRole('button', { exact: true, name: 'First page' }).click();
    await page.getByRole('button', { exact: true, name: '4 0 R' }).first().click();
    await expect(page.getByRole('heading', { name: /4 0\s+obj/ })).toBeVisible();
    await page.getByRole('tab', { exact: true, name: 'Decoded' }).click();
    const decoded = page.getByRole('tabpanel', { exact: true, name: 'Decoded' });

    await expect(decoded).toContainText(message);
    await expect(decoded.getByText(chain, { exact: true })).toBeVisible();
    await page.getByRole('tab', { exact: true, name: 'Raw stream' }).click();
    await expect(page.getByRole('tabpanel', { exact: true, name: 'Raw stream' })).toBeVisible();
    await expect(page.getByRole('tabpanel', { exact: true, name: 'Raw stream' })).not.toContainText(message);
  });
}

test('shows the whole predictor rows in Decoded with a note about a cut-off last row', async ({ page }) => {
  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(predictorPdf('/Predictor 2 /Columns 3').bytes),
    mimeType: 'application/pdf',
    name: 'short-row.pdf',
  });
  await expect(page.getByRole('contentinfo')).toContainText('5 objects indexed');
  await page.getByRole('button', { exact: true, name: 'First page' }).click();
  await page.getByRole('button', { exact: true, name: '4 0 R' }).first().click();
  await page.getByRole('tab', { exact: true, name: 'Decoded' }).click();
  const decoded = page.getByRole('tabpanel', { exact: true, name: 'Decoded' });
  const note =
    'The data ends partway through a TIFF predictor row: the last row has 2 of its 3 bytes. Those 2 bytes are left out of the decoded data.';

  await expect(decoded).toContainText(note);
  await expect(decoded).toContainText('6 bytes');
  await expect(decoded.getByRole('alert')).toHaveCount(0);
  await page.getByRole('tab', { exact: true, name: 'Raw stream' }).click();
  await expect(page.getByRole('tabpanel', { exact: true, name: 'Raw stream' })).not.toContainText(note);
});

test('shows what a cut-off Flate content stream decodes to, and says it is incomplete', async ({ page }) => {
  const lines = Array.from({ length: 8 }, (_, i) => {
    return `BT /F1 12 Tf 72 ${700 - i * 13} Td (line ${i * 7919}) Tj ET\n`;
  }).join('');
  const data = (await import('node:zlib')).deflateSync(lines).subarray(0, -16);
  const note =
    "The stream's Flate data ends before its end marker, so it was probably cut off and some of its decoded data may be missing.";

  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(
      classicPdf([
        [1, '<< /Type /Catalog /Pages 2 0 R >>'],
        [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
        [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>'],
        [4, `<< /Length ${data.length} /Filter /FlateDecode >>\nstream\n${data.toString('latin1')}\nendstream`],
        [5, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'],
      ]).bytes
    ),
    mimeType: 'application/pdf',
    name: 'cut-off.pdf',
  });
  await expect(page.getByRole('contentinfo')).toContainText('5 objects indexed');
  await page.getByRole('button', { exact: true, name: 'First page' }).click();
  await page.getByRole('button', { exact: true, name: '4 0 R' }).first().click();
  await page.getByRole('tab', { exact: true, name: 'Decoded' }).click();
  const decoded = page.getByRole('tabpanel', { exact: true, name: 'Decoded' });

  await expect(decoded).toContainText(note);
  await expect(decoded).toContainText('Instruction interpretation is incomplete.');
  await expect(decoded.getByRole('list', { name: 'Content stream instructions' })).toContainText('line 7919');
  await page
    .getByRole('button', { name: /^Issues/ })
    .first()
    .click();
  await expect(page.getByRole('heading', { name: 'Data cut off or damaged' })).toBeVisible();
});

test('says a page text search may be partial when a stream keyword is damaged, and lists the object in Issues', async ({ page }) => {
  const text = 'BT /F1 24 Tf 72 700 Td (Hello) Tj ET';

  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(
      classicPdf([
        [1, '<< /Type /Catalog /Pages 2 0 R >>'],
        [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
        [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>'],
        [4, `<< /Length ${text.length} >>\nstrexm\n${text}\nendstream`],
        [5, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'],
      ]).bytes
    ),
    mimeType: 'application/pdf',
    name: 'damaged-keyword.pdf',
  });
  await expect(page.getByRole('contentinfo')).toContainText('5 objects indexed');
  await selectSearchScope(page, 'pageText');
  await page.getByRole('textbox', { exact: true, name: 'Search document' }).fill('Hello');
  await page.keyboard.press('Enter');
  const results = page.getByRole('region', { name: 'Search results' });

  await expect(results).toContainText('No results for');
  await expect(results.getByText('1 stream on the pages searched is cut off or damaged, so results may be partial.')).toBeVisible();
  await page
    .getByRole('button', { name: /^Issues/ })
    .first()
    .click();
  await expect(page.getByRole('heading', { name: 'Start of data not marked properly' })).toBeVisible();
  await expect(page.getByText('the word after the dictionary is "strexm" instead of "stream"')).toBeVisible();
});

test('says a decoded stream search is partial when a stream keyword is damaged, but not for a dictionary without endobj', async ({
  page,
}) => {
  const text = 'BT /F1 24 Tf 72 700 Td (Hello) Tj ET';
  const results = page.getByRole('region', { name: 'Search results' });
  const note = results.getByText('1 stream unsupported or incomplete. Results are partial.');
  const search = async (keyword: string) => {
    const { bytes, offsets } = classicPdf([
      [1, '<< /Type /Catalog /Pages 2 0 R >>'],
      [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
      [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>'],
      [4, `<< /Length ${text.length} >>\n${keyword}\n${text}\nendstream`],
      [5, `<< /Length ${text.length} >>`],
    ]);
    const buffer = Buffer.from(bytes);
    const end = buffer.indexOf('endobj', offsets.get(5));

    buffer.fill(' ', end, end + 'endobj'.length);
    await page.getByLabel('Open local PDF').setInputFiles({ buffer, mimeType: 'application/pdf', name: `${keyword}.pdf` });
    await expect(page.locator('[data-filename]')).toContainText(`${keyword}.pdf`);
    await expect(page.getByRole('contentinfo')).toContainText('5 objects indexed');
    await selectSearchScope(page, 'decoded');
    await page.getByRole('textbox', { exact: true, name: 'Search document' }).fill('Hello');
    await page.keyboard.press('Enter');
  };

  await search('strexm');
  await expect(results).toContainText('No results for');
  await expect(note).toBeVisible();

  await search('stream');
  await expect(results).toContainText('1 match');
  await expect(note).toHaveCount(0);
});

test('says a page text search with no match may be partial when a content stream is cut off', async ({ page }) => {
  const lines = Array.from({ length: 40 }, (_, i) => {
    return `BT /F1 12 Tf 72 ${760 - i * 13} Td (line ${i * 7919}) Tj ET\n`;
  }).join('');
  const whole = (await import('node:zlib')).deflateSync(lines);
  const data = whole.subarray(0, Math.floor(whole.length * 0.6));

  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(
      classicPdf([
        [1, '<< /Type /Catalog /Pages 2 0 R >>'],
        [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
        [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>'],
        [4, `<< /Length ${data.length} /Filter /FlateDecode >>\nstream\n${data.toString('latin1')}\nendstream`],
        [5, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'],
      ]).bytes
    ),
    mimeType: 'application/pdf',
    name: 'cut-off-search.pdf',
  });
  await expect(page.getByRole('contentinfo')).toContainText('5 objects indexed');
  await selectSearchScope(page, 'pageText');
  await page.getByRole('textbox', { exact: true, name: 'Search document' }).fill(String(39 * 7919));
  await page.keyboard.press('Enter');
  const results = page.getByRole('region', { name: 'Search results' });

  await expect(results).toContainText('No results for');
  await expect(results.getByText('1 stream on the pages searched is cut off or damaged, so results may be partial.')).toBeVisible();
  await page
    .getByRole('button', { name: /^Issues/ })
    .first()
    .click();
  await expect(page.getByRole('heading', { name: 'Data cut off or damaged' })).toBeVisible();
});

const textStream = (text: string) => {
  const content = `BT /F1 12 Tf 72 700 Td (${text}) Tj ET`;

  return `<< /Length ${content.length} >>\nstream\n${content}\nendstream`;
};

/** Three pages with the word "term": one without /Type, one written directly in /Kids and an ordinary one. */
const untypedPagesPdf = () => {
  const entries = '/MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >>';

  return Buffer.from(
    classicPdf([
      [1, '<< /Type /Catalog /Pages 2 0 R >>'],
      [2, `<< /Type /Pages /Kids [3 0 R << /Type /Page ${entries} /Contents 6 0 R >> 7 0 R] /Count 3 >>`],
      [3, `<< /Parent 2 0 R ${entries} /Contents 4 0 R >>`],
      [4, textStream('First term')],
      [5, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'],
      [6, textStream('Second term')],
      [7, `<< /Type /Page /Parent 2 0 R ${entries} /Contents 8 0 R >>`],
      [8, textStream('Third term')],
    ]).bytes
  );
};

const runPageTextSearch = async (page: Page, term: string) => {
  await selectSearchScope(page, 'pageText');
  const search = page.getByRole('textbox', { exact: true, name: 'Search document' });

  await search.fill(term);
  await search.press('Enter');

  return page.getByRole('region', { name: 'Search results' });
};

test('lists page text matches on a page without /Type, and says how many are left out on one written directly in /Kids', async ({
  page,
}) => {
  await cacheEngineAssets(page);
  await page
    .getByLabel('Open local PDF')
    .setInputFiles({ buffer: untypedPagesPdf(), mimeType: 'application/pdf', name: 'untyped-pages.pdf' });
  await expect(page.getByRole('contentinfo')).toContainText('8 objects indexed');
  const results = await runPageTextSearch(page, 'term');
  const matches = results.locator('[data-search-result]');
  const leftOut = results.getByText(
    '1 text match on 1 page without an object of its own is left out, because the inspector can’t tell which page in Pages it is on.'
  );

  await expect(matches).toHaveText([/^Page 11 text matchFirst term/, /^Page 31 text matchThird term/]);
  await expect(leftOut).toBeVisible();
  await results.getByRole('button', { name: /^Show bytes · 4 0 obj/ }).click();
  await expect(page.locator('[data-text-source-bytes]')).toContainText('term');

  await runPageTextSearch(page, 'second');
  await expect(results).toContainText('Matches for “second” can’t be listed');
  await expect(results).not.toContainText('No results for');
  await expect(leftOut).toBeVisible();
});

/** One page for each content stream. Undefined is a page without one. */
const pagesWith = (contents: (string | undefined)[], font = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>') => {
  const pages = contents.map((_, index) => {
    return 10 + index * 2;
  });

  return Buffer.from(
    classicPdf([
      [1, '<< /Type /Catalog /Pages 2 0 R >>'],
      [2, `<< /Type /Pages /Kids [${pages.join(' 0 R ')} 0 R] /Count ${pages.length} >>`],
      [3, font],
      [4, cmapStream('<48> <202E>')],
      ...contents.flatMap((content, index) => {
        const entries = '/Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >>';

        return [
          [pages[index], `<< ${entries} ${content === undefined ? '' : `/Contents ${pages[index] + 1} 0 R`} >>`],
          ...(content === undefined ? [] : [[pages[index] + 1, content]]),
        ];
      }),
    ]).bytes
  );
};

const cmapStream = (mapping: string) => {
  const map = `1 begincodespacerange <00> <FF> endcodespacerange 1 beginbfchar ${mapping} endbfchar`;

  return `<< /Length ${map.length} >>\nstream\n${map}\nendstream`;
};

test('shows how the text copies when a page text search finds nothing, without blaming scans', async ({ page }) => {
  await page.goto('/?sample=incorrect-unicode');
  await expect(page.getByRole('contentinfo')).toContainText('6 objects indexed');
  const results = await runPageTextSearch(page, 'absent');
  const message = results.locator('[aria-live="polite"]').filter({ hasText: 'The PDF has text, but none of it matches.' });

  // A screen reader hears only what is added to a live region that was there before.
  await message.evaluate((region) => {
    region.setAttribute('data-kept', '');
  });

  await runPageTextSearch(page, '1,250');
  await expect(results).toContainText('No results for “1,250”');
  await expect(results.locator('[data-kept]')).toContainText('The PDF has text, but none of it matches.');
  await expect(results.getByRole('figure')).toContainText('Start of page 1, as it copies:');
  await expect(results.getByRole('figure')).toContainText('£9,250.00');
  await expect(message).toContainText('a font may be giving the wrong letters');
  await expect(results).not.toContainText(/scan|OCR|form fields/i);
  await page.screenshot({ animations: 'disabled', path: screenshotPath('page-text-no-match.png') });

  await runPageTextSearch(page, '9,250');
  await expect(results.locator('[data-search-result]')).toHaveCount(1);
  await expect(results.locator('[data-kept]')).toBeEmpty();
});

/** How many pixels the results, or the page around them, can scroll sideways. */
const sidewaysOverflow = (results: Locator) => {
  return results.locator('[data-search-results-body]').evaluate((body) => {
    return body.scrollWidth - body.clientWidth + Math.max(0, document.documentElement.scrollWidth - window.innerWidth);
  });
};

test('fits a long sample of text with hidden characters on a phone', async ({ page }) => {
  const font = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /ToUnicode 4 0 R >>';

  await page.setViewportSize({ height: 844, width: 390 });
  await page.goto('/');
  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: pagesWith([textStream(`H${'W'.repeat(400)}`)], font),
    mimeType: 'application/pdf',
    name: 'long-text.pdf',
  });
  await expect(page.getByRole('contentinfo')).toContainText('objects indexed');
  const results = await runPageTextSearch(page, 'absent');

  await expect(results.getByRole('figure')).toContainText('⟨U+202E⟩');
  expect(await sidewaysOverflow(results)).toBe(0);
  await page.screenshot({ animations: 'disabled', path: screenshotPath('page-text-no-match-mobile.png') });
});

const FIELDS_NOTE = 'This PDF has form fields. Page text search doesn’t read what is typed in them.';

for (const printed of [true, false]) {
  test(`says that page text search does not read form fields, on a page ${printed ? 'with' : 'without'} text of its own`, async ({
    page,
  }) => {
    const content = '/Tx BMC BT /F1 12 Tf 0 g 2 5 Td (Surname) Tj ET EMC';
    const appearance = `<< /Type /XObject /Subtype /Form /BBox [0 0 200 20] /Resources << /Font << /F1 5 0 R >> >> /Length ${content.length} >>\nstream\n${content}\nendstream`;

    await page.setViewportSize({ height: 844, width: 390 });
    await page.goto('/');
    await page.getByLabel('Open local PDF').setInputFiles({
      buffer: Buffer.from(
        classicPdf([
          [1, '<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [4 0 R] /DR << /Font << /F1 5 0 R >> >> /DA (/F1 12 Tf 0 g) >> >>'],
          [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
          [
            3,
            `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Annots [4 0 R] ${printed ? '/Contents 7 0 R /Resources << /Font << /F1 5 0 R >> >>' : ''} >>`,
          ],
          [
            4,
            '<< /Type /Annot /Subtype /Widget /FT /Tx /T (name) /V (Surname) /F 4 /P 3 0 R /Rect [72 700 272 720] /DA (/F1 12 Tf 0 g) /AP << /N 6 0 R >> >>',
          ],
          [5, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'],
          [6, appearance],
          [7, textStream('Your name')],
        ]).bytes
      ),
      mimeType: 'application/pdf',
      name: 'form.pdf',
    });
    await expect(page.getByRole('contentinfo')).toContainText('objects indexed');
    const results = await runPageTextSearch(page, 'Surname');

    await expect(results).toContainText('No results for “Surname”');
    await expect(results).toContainText(
      printed
        ? /The PDF has text, but.*has form fields\..*Your name.*a font may be/
        : `${FIELDS_NOTE}The page has no text to search. Scanned pages need OCR.`
    );
    await expect(results.getByText(FIELDS_NOTE)).toHaveCount(1);
    expect(await sidewaysOverflow(results)).toBe(0);
    await page.screenshot({ animations: 'disabled', path: screenshotPath(`page-text-form-fields-${printed ? 'printed' : 'blank'}.png`) });
  });
}

const damagedStream = '<< /Length 16 /Filter /FlateDecode >>\nstream\nnot flate at all\nendstream';

for (const [name, contents, shown, hidden] of [
  [
    'no page has text',
    [undefined, undefined],
    ['None of the 2 pages has text to search. Scanned pages need OCR, and text in form fields isn’t searched.'],
    /The PDF has text|couldn’t be/,
  ],
  [
    'some pages have no text',
    [textStream('Hello'), undefined, undefined],
    [
      'The PDF has text, but none of it matches.',
      '2 of the 3 pages have no text to search. If they are scans, they need OCR. Text in form fields isn’t searched.',
    ],
    /couldn’t be/,
  ],
  [
    'a page could not be read',
    [textStream('Hello'), damagedStream],
    ['The PDF has text, but none of it matches.', '1 page couldn’t be fully checked, so there may be text that wasn’t searched.'],
    /OCR|no text|form fields/,
  ],
] as [string, (string | undefined)[], string[], RegExp][]) {
  test(`says what the pages hold after a page text search when ${name}`, async ({ page }) => {
    await page.goto('/');
    await page.getByLabel('Open local PDF').setInputFiles({ buffer: pagesWith(contents), mimeType: 'application/pdf', name: 'pages.pdf' });
    await expect(page.getByRole('contentinfo')).toContainText('objects indexed');
    const results = await runPageTextSearch(page, 'absent');

    for (const text of shown) {
      await expect(results).toContainText(text);
    }

    await expect(results).not.toContainText(hidden);
  });
}

for (const width of [1440, 390]) {
  test(`keeps the page preview open for a page text search made from it at ${width}px`, async ({ page }) => {
    await cacheEngineAssets(page);
    await page.setViewportSize({ height: 844, width });
    await page.goto('/');
    await page.getByLabel('Open local PDF').setInputFiles({
      buffer: pagesWith([textStream('First page'), textStream('Second page'), textStream('Third needle')]),
      mimeType: 'application/pdf',
      name: 'pages.pdf',
    });
    await expect(page.getByRole('contentinfo')).toContainText('objects indexed');
    await page.getByRole('button', { exact: true, name: 'Page preview' }).click();
    const preview = page.getByRole('region', { exact: true, name: 'Rendered page preview' });
    const search = page.getByRole('textbox', { exact: true, name: 'Search document' });
    const highlights = preview.locator('[data-pdf-search-highlights] polygon');
    const shown = (number: number) => {
      return preview.getByRole('img', { exact: true, name: `pages.pdf, page ${number}` });
    };

    await expect(shown(1)).toBeVisible();
    await preview.getByRole('button', { exact: true, name: 'Zoom in preview' }).click();
    const results = await runPageTextSearch(page, 'needle');

    await expect(results).toContainText('1 page · page text');
    await expect(search).toBeFocused();
    await results.getByRole('button', { exact: true, name: 'Hide search results' }).click();
    await expect(search).toBeFocused();
    await expect(shown(3)).toBeVisible();
    await expect(highlights).toHaveCount(1);
    await expect(highlights).toBeInViewport();
    // A preview that had closed and opened again would be back at 100%.
    await expect(preview.getByText('125%', { exact: true })).toBeVisible();

    await runPageTextSearch(page, 'absent');
    await expect(results).toContainText('No results for “absent”');
    await expect(preview.getByRole('status')).toHaveText('0 text matches on this page for “absent”');
    await expect(shown(3)).toBeVisible();
    await expect(highlights).toHaveCount(0);
    await search.press('Escape');

    await page.goBack();
    await expect(page.getByRole('heading', { name: 'Document overview' })).toBeVisible();
    await page.goForward();
    await expect(page.locator('[data-text-source-note], [data-hex-status]').first()).toBeVisible();
    await expect(preview).toHaveCount(0);

    // Without the preview, a search leads to the bytes as before.
    await runPageTextSearch(page, 'Second');
    await expect(results).toContainText('1 page · page text');
    await expect(page.locator('[data-text-source-bytes]')).toBeVisible();
    await expect(preview).toHaveCount(0);

    if (width === 390) {
      // So does one made from another pane, with the preview still open behind it.
      await search.press('Escape');
      await page.getByRole('button', { exact: true, name: 'Inspector' }).click();
      await documentInspection(page).getByRole('button', { exact: true, name: 'Preview' }).click();
      await expect(shown(2)).toBeVisible();
      await page.getByRole('button', { exact: true, name: 'Original bytes' }).first().click();
      await runPageTextSearch(page, 'First');
      await expect(results).toContainText('First page');
      await expect(page.locator('[data-text-source-bytes]')).toBeVisible();
    }
  });
}

for (const width of [1440, 390]) {
  test(`steps through page text matches in the page preview, and leaves it for a result's bytes, at ${width}px`, async ({ page }) => {
    await cacheEngineAssets(page);
    await page.setViewportSize({ height: 844, width });
    await page.goto('/');
    await page.getByLabel('Open local PDF').setInputFiles({
      buffer: pagesWith([textStream('First term'), textStream('Second term'), textStream('Third term')]),
      mimeType: 'application/pdf',
      name: 'pages.pdf',
    });
    await expect(page.getByRole('contentinfo')).toContainText('objects indexed');
    await page.getByRole('button', { exact: true, name: 'Page preview' }).click();
    const preview = page.getByRole('region', { exact: true, name: 'Rendered page preview' });
    const expectMatchOn = async (number: number) => {
      await expect(preview.getByRole('img', { exact: true, name: `pages.pdf, page ${number}` })).toBeVisible();
      await expect(preview.locator('[data-pdf-search-highlights] polygon')).toHaveCount(1);
      await expect(preview.getByText('125%', { exact: true })).toBeVisible();
    };

    await expect(preview.getByRole('img')).toBeVisible();
    await preview.getByRole('button', { exact: true, name: 'Zoom in preview' }).click();
    const results = await runPageTextSearch(page, 'term');
    const matches = results.locator('[data-search-result]');
    const next = results.getByRole('button', { exact: true, name: 'Next search result' });

    await expect(matches).toHaveCount(3);
    await expectMatchOn(1);
    await next.click();
    await expectMatchOn(2);
    await next.click();
    await expectMatchOn(3);
    await results.getByRole('button', { exact: true, name: 'Previous search result' }).click();
    await expectMatchOn(2);
    await matches.nth(1).press('ArrowUp');
    await expectMatchOn(1);
    await expect(matches.nth(0)).toBeFocused();
    await matches.nth(2).click();
    await expect(results).toHaveCount(0);
    await expectMatchOn(3);

    await page.getByRole('button', { exact: true, name: 'Show search results' }).click();
    await results.getByRole('button', { name: /^Show bytes · 13 0 obj/ }).click();
    await expect(page.locator('[data-text-source-bytes]')).toContainText('term');
    await expect(page.locator('[data-text-source-bytes] [data-hex-viewport]')).toBeFocused();
    await expect(preview).toHaveCount(0);
  });
}

test('says on a font card that the PDF has no record of its letters', async ({ page }) => {
  const note = 'No record of which letters it draws, so its text may copy or search wrongly';
  const composite =
    '<< /Type /Font /Subtype /Type0 /BaseFont /Own /Encoding /Identity-H /DescendantFonts [<< /Type /Font /Subtype /CIDFontType2 /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> >>] >>';

  for (const [font, count] of [
    [composite, 1],
    ['<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>', 0],
  ] as [string, number][]) {
    await page.goto('/');
    await page
      .getByLabel('Open local PDF')
      .setInputFiles({ buffer: pagesWith([undefined], font), mimeType: 'application/pdf', name: 'font.pdf' });
    await page
      .getByRole('navigation', { name: 'Document sections' })
      .getByRole('button', { name: /^Resources/ })
      .click();
    const card = page.getByRole('region', { name: 'Visual resource browser' }).getByRole('article');

    await expect(card).toHaveCount(1);
    await expect(card.getByText(note)).toHaveCount(count);
  }
});

test.describe('page text search while it checks the pages for damaged streams', () => {
  const CHECKING = 'still checking for damage…';
  const CUT = '1 stream on the pages searched is cut off or damaged, so results may be partial.';
  const UNCHECKED = 'Not every page was checked for cut-off or damaged streams, so results may be partial.';

  /** Three pages with a match, and a fourth without one whose content stream is cut off. */
  const fourPages = () => {
    const whole = deflateSync(`BT /F1 12 Tf 72 700 Td (${'Nothing to find here. '.repeat(40)}) Tj ET`);
    const cut = whole.subarray(0, -20).toString('latin1');
    const numbers = [3, 4, 5, 6];

    return Buffer.from(
      classicPdf([
        [1, '<< /Type /Catalog /Pages 2 0 R >>'],
        [2, '<< /Type /Pages /Kids [3 0 R 4 0 R 5 0 R 6 0 R] /Count 4 /Resources << /Font << /F1 7 0 R >> >> >>'],
        ...numbers.map((number) => {
          return [number, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${number + 5} 0 R >>`];
        }),
        [7, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'],
        [8, textStream('First term')],
        [9, textStream('Second term')],
        [10, textStream('Third term')],
        [11, `<< /Length ${cut.length} /Filter /FlateDecode >>\nstream\n${cut}\nendstream`],
      ]).bytes
    );
  };

  test.beforeEach(async ({ page }) => {
    // Holds the check at its first stream until the test releases it, and keeps what live regions say.
    await page.addInitScript(() => {
      const postMessage = Worker.prototype.postMessage;
      const pending: (() => void)[] = [];
      const said: string[] = [];
      const last = new WeakMap<Element, string>();
      let released = false;

      Worker.prototype.postMessage = function (message, transfer) {
        const send = () => {
          return postMessage.call(this, message, transfer as Transferable[]);
        };

        if (!released && message?.purpose === 'check') {
          pending.push(send);
        } else {
          send();
        }
      };

      window.addEventListener('release-check', () => {
        released = true;
        for (const send of pending) {
          send();
        }
      });

      new MutationObserver(() => {
        for (const region of document.querySelectorAll('[role="status"]')) {
          const text = region.textContent.trim();

          if (text !== (last.get(region) ?? '')) {
            last.set(region, text);
            if (text) {
              said.push(text);
            }
          }
        }
      }).observe(document, { characterData: true, childList: true, subtree: true });
      Object.assign(window, { said });
    });

    await cacheEngineAssets(page);
    await page.reload();
    await page.getByLabel('Open local PDF').setInputFiles({ buffer: fourPages(), mimeType: 'application/pdf', name: 'four-pages.pdf' });
    await expect(page.getByRole('contentinfo')).toContainText('11 objects indexed');
  });

  const release = (page: Page) => {
    return page.evaluate(() => {
      return window.dispatchEvent(new Event('release-check'));
    });
  };

  /** What live regions said that contains `text`. */
  const saidWith = (page: Page, text: string) => {
    return page.evaluate((part) => {
      return (window as unknown as { said: string[] }).said.filter((entry) => {
        return entry.includes(part);
      });
    }, text);
  };

  test('shows the matches first, then the final note, and keeps the match chosen meanwhile', async ({ page }) => {
    const results = await runPageTextSearch(page, 'term');
    const matches = results.locator('[data-search-result]');

    await expect(matches).toHaveCount(3);
    await expect(results.getByText(CHECKING)).toBeInViewport({ ratio: 0.95 });
    await expect(results.getByRole('status').filter({ hasText: '3 pages · page text' })).toBeAttached();
    await matches.nth(1).click();
    await page.getByRole('button', { name: 'Show search results' }).click();
    await expect(matches.nth(1)).toHaveAttribute('aria-current', 'true');
    await release(page);
    await expect(results.getByText(CUT)).toBeVisible();
    await expect(results).not.toContainText(CHECKING);
    await expect(matches.nth(1)).toHaveAttribute('aria-current', 'true');
    await expect(results.getByRole('button', { exact: true, name: 'Cancel search' })).toHaveCount(0);
    expect(await saidWith(page, CUT)).toHaveLength(1);
    expect(await saidWith(page, CHECKING)).toHaveLength(0);
  });

  test('says the number of pages found and the final note once each', async ({ page }) => {
    const results = await runPageTextSearch(page, 'term');

    await expect(results).toContainText(CHECKING);
    await release(page);
    await expect(results.getByText(CUT)).toBeVisible();
    expect(await saidWith(page, '3 pages · page text')).toHaveLength(1);
    expect(await saidWith(page, CUT)).toHaveLength(1);
  });

  test('reads out no note when it only has the text every search has', async ({ page }) => {
    const plain = classicPdf([
      [1, '<< /Type /Catalog /Pages 2 0 R >>'],
      [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 /Resources << /Font << /F1 5 0 R >> >> >>'],
      [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>'],
      [4, textStream('Only term')],
      [5, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'],
    ]);

    await page
      .getByLabel('Open local PDF')
      .setInputFiles({ buffer: Buffer.from(plain.bytes), mimeType: 'application/pdf', name: 'plain.pdf' });
    await expect(page.getByRole('contentinfo')).toContainText('5 objects indexed');
    const results = await runPageTextSearch(page, 'term');

    await expect(results).toContainText(CHECKING);
    await release(page);
    await expect(results).not.toContainText(CHECKING);
    await expect(results).toContainText('Search coverage');
    expect(await saidWith(page, '1 page · page text')).toHaveLength(1);
    expect(await saidWith(page, 'Results are grouped by page')).toHaveLength(0);
  });

  for (const { height, least, width } of [
    { height: 400, least: 165, width: 640 },
    { height: 480, least: 200, width: 360 },
  ]) {
    test(`leaves the results at least ${least}px high on a ${width} by ${height} screen, during the check and after it`, async ({
      page,
    }) => {
      await page.setViewportSize({ height, width });
      const results = await runPageTextSearch(page, 'term');
      const bodyHeight = () => {
        return results.locator('[data-search-results-body]').evaluate((body) => {
          return body.clientHeight;
        });
      };

      await expect(results.getByRole('button', { exact: true, name: 'Cancel search' })).toBeVisible();
      await expect(results.getByText(/checking( for damage)?…$/)).toBeInViewport({ ratio: 0.95 });
      expect(await bodyHeight()).toBeGreaterThanOrEqual(least);
      await release(page);
      await expect(results.getByText(CUT)).toBeVisible();
      expect(await bodyHeight()).toBeGreaterThanOrEqual(least);
    });
  }

  test('keeps the matches when the check is cancelled, and says not every page was checked', async ({ page }) => {
    const results = await runPageTextSearch(page, 'term');

    await expect(results).toContainText(CHECKING);
    await results.getByRole('button', { exact: true, name: 'Cancel search' }).click();
    await expect(results.getByText(UNCHECKED)).toBeVisible();
    await expect(results).not.toContainText(CHECKING);
    await expect(results).not.toContainText('cancelled');
    await expect(results.locator('[data-search-result]')).toHaveCount(3);
    await expect(results.locator('[data-search-result]').first()).toBeEnabled();
    await expect(page.getByRole('textbox', { exact: true, name: 'Search document' })).toBeFocused();
    await release(page);
    // The answer to the stream that was being checked must not change the note.
    await expect(results.getByText(UNCHECKED)).toBeVisible();
    expect(await saidWith(page, UNCHECKED)).toHaveLength(1);
    expect(await saidWith(page, '3 pages · page text')).toHaveLength(1);
  });

  test('keeps the matches when Cancel is clicked just as they arrive', async ({ page }) => {
    // Clicks Cancel as the check asks for its first stream, before the page shows that the search is over.
    await page.evaluate(() => {
      const postMessage = Worker.prototype.postMessage;

      Worker.prototype.postMessage = function (message, transfer) {
        if (message?.purpose === 'check') {
          document.querySelector<HTMLButtonElement>('[aria-label="Cancel search"]')?.click();
        }

        postMessage.call(this, message, transfer as Transferable[]);
      };
    });

    // Cancel shows once a search has run for a while.
    await page.route('**/*.wasm', async (route) => {
      await expect(page.getByRole('button', { exact: true, name: 'Cancel search' })).toBeVisible();
      await route.fallback();
    });

    const results = await runPageTextSearch(page, 'term');

    await expect(results.getByText(UNCHECKED)).toBeVisible();
    await expect(results).not.toContainText(CHECKING);
    await expect(results.locator('[data-search-result]')).toHaveCount(3);
    await expect(results.getByRole('button', { exact: true, name: 'Cancel search' })).toHaveCount(0);
  });

  test('replaces the matches and the note when another search starts during the check', async ({ page }) => {
    const results = await runPageTextSearch(page, 'term');

    await expect(results).toContainText(CHECKING);
    const search = page.getByRole('textbox', { exact: true, name: 'Search document' });

    await search.fill('second');
    await search.press('Enter');
    await expect(results).toContainText('Searching for “second”…');
    await expect(results).not.toContainText(CHECKING);
    // The parser answers one request at a time, so the new search waits for the stream that was being checked.
    await release(page);
    await expect(results.getByText(CUT)).toBeVisible();
    await expect(results.locator('[data-search-result]')).toHaveText([/Second term/]);
    await expect(results).toContainText('1 page · page text');
    expect(await saidWith(page, CUT)).toHaveLength(1);
  });

  test('starts the new search on Enter while another is running, but not the same one twice', async ({ page }) => {
    let searches = 0;
    let open!: () => void;
    const gate = new Promise<void>((done) => {
      open = done;
    });

    // Every search downloads the engine, so this counts them and holds them before they find anything.
    await page.route('**/*.wasm*', async (route) => {
      searches++;
      await gate;

      await route.fallback().catch(() => {
        return undefined;
      });
    });

    await release(page);
    const results = await runPageTextSearch(page, 'frist');
    const search = page.getByRole('textbox', { exact: true, name: 'Search document' });
    const count = expect.poll(() => {
      return searches;
    });

    await count.toBe(1);
    await search.press('Escape');
    await search.press('Enter');
    await expect(results).toBeVisible();
    await search.fill('second');
    await search.press('Enter');
    await count.toBe(2);
    await search.fill(' second ');
    await search.press('Enter');
    await expect(results.getByRole('button', { exact: true, name: 'Cancel search' })).toBeVisible();
    await expect(search).toBeFocused();
    expect(searches).toBe(2);
    open();
    await expect(results.locator('[data-search-result]')).toHaveText([/Second term/]);
    await expect(results).not.toContainText(/Searching|frist|failed|cancelled/);
    await expect(results.getByText(CUT)).toBeVisible();
    expect(await saidWith(page, 'page · page text')).toHaveLength(1);
    expect(await saidWith(page, '0 pages')).toHaveLength(0);
    expect(searches).toBe(2);
  });

  test('keeps the matches and the one chosen when Enter repeats the search during the check', async ({ page }) => {
    const results = await runPageTextSearch(page, 'term');
    const matches = results.locator('[data-search-result]');

    await expect(results).toContainText(CHECKING);
    await results.getByRole('button', { exact: true, name: 'Next search result' }).click();
    await page.getByRole('textbox', { exact: true, name: 'Search document' }).press('Enter');
    await expect(results).toContainText(CHECKING);
    await expect(matches.nth(1)).toHaveAttribute('aria-current', 'true');
    await release(page);
    await expect(results.getByText(CUT)).toBeVisible();
    await expect(matches.nth(1)).toHaveAttribute('aria-current', 'true');
    expect(await saidWith(page, '3 pages · page text')).toHaveLength(1);
  });

  test('leaves no matches or note behind when another PDF opens during the check', async ({ page }) => {
    const results = await runPageTextSearch(page, 'term');

    await expect(results).toContainText(CHECKING);
    await page.getByLabel('Open local PDF').setInputFiles(samplePath('minimal.pdf'));
    await expect(page.getByRole('contentinfo')).toContainText('5 objects indexed');
    await release(page);
    await expect(results).toHaveCount(0);
    await expect(page.locator('[data-search-announcement]')).toBeEmpty();
    await expect(page.getByRole('textbox', { exact: true, name: 'Search document' })).toHaveValue('');
    expect(await saidWith(page, CUT)).toHaveLength(0);
  });

  test('drops the matches when a PDF that needs a password opens, and the failed search once it is unlocked', async ({ page }) => {
    const results = await runPageTextSearch(page, 'term');

    await expect(results).toContainText(CHECKING);
    await page.getByLabel('Open local PDF').setInputFiles(resolve('tests/fixtures/encryption/AES-256-password.pdf'));
    await expect(page.getByLabel('PDF password', { exact: true })).toBeVisible();
    await expect(results).toHaveCount(0);
    await runPageTextSearch(page, 'hello');
    await expect(results).toContainText('Unlock the PDF before searching page text.');
    await release(page);
    const password = page.getByLabel('PDF password', { exact: true });
    const reopen = page.getByRole('button', { name: 'Show search results' });

    // A wrong password unlocks nothing, so what the search said still holds.
    await password.fill('wrong');
    await page.getByRole('button', { exact: true, name: 'Unlock PDF' }).click();
    await expect(page.getByRole('alert')).toContainText('That password did not unlock');
    await expect(reopen).toBeVisible();
    await password.fill('secret');
    await page.getByRole('button', { exact: true, name: 'Unlock PDF' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Encrypted PDF unlocked' })).toBeVisible();
    await expect(results).toHaveCount(0);
    await expect(reopen).toHaveCount(0);
    await expect(page.getByRole('textbox', { exact: true, name: 'Search document' })).toHaveValue('hello');
    expect(await saidWith(page, CUT)).toHaveLength(0);
  });
});

test('opens other large streams after a page text search of a large file', async ({ page }) => {
  // The page's three content streams and two more come to 155 MiB, past the 128 MiB of decoded data a document can hold.
  const data = (await import('node:zlib')).deflateSync(Buffer.alloc(31 * 1024 * 1024, 32));
  const large = Buffer.concat([
    Buffer.from(`<< /Length ${data.length} /Filter /FlateDecode >>\nstream\n`),
    data,
    Buffer.from('\nendstream'),
  ]);

  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(
      classicPdf([
        [1, '<< /Type /Catalog /Pages 2 0 R >>'],
        [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
        [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents [4 0 R 5 0 R 6 0 R] /First 7 0 R /Second 8 0 R >>'],
        ...[4, 5, 6, 7, 8].map((number) => {
          return [number, large];
        }),
      ]).bytes
    ),
    mimeType: 'application/pdf',
    name: 'large-content.pdf',
  });
  await expect(page.getByRole('contentinfo')).toContainText('8 objects indexed');
  await selectSearchScope(page, 'pageText');
  const search = page.getByRole('textbox', { exact: true, name: 'Search document' });

  for (const term of ['first', 'second']) {
    await search.fill(term);
    await search.press('Enter');
    await expect(page.getByRole('region', { name: 'Search results' })).toContainText(`No results for “${term}”`);
  }

  await page.keyboard.press('Escape');

  for (const id of ['7 0', '8 0']) {
    await page.getByRole('navigation', { name: 'Document sections' }).getByRole('button', { exact: true, name: 'Overview' }).click();
    await page.getByRole('button', { exact: true, name: 'First page' }).click();
    await page
      .getByRole('button', { exact: true, name: `${id} R` })
      .first()
      .click();
    await page.getByRole('tab', { exact: true, name: 'Decoded' }).click();
    // The view shows an error in place of this when the document has reached its limit.
    await expect(page.getByText('262,144 bytes · display truncated')).toBeVisible();
  }
});

const openInheritedNames = async (page: Page) => {
  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(inheritedNamesPdf().bytes),
    mimeType: 'application/pdf',
    name: 'inherited-names.pdf',
  });
  await expect(page.getByRole('contentinfo')).toContainText('6 objects indexed');
};

test('shows operators and keys named after inherited object properties as unknown names', async ({ page }) => {
  const errors: string[] = [];

  page.on('pageerror', (error) => {
    errors.push(error.message);
  });

  page.on('console', (message) => {
    if (message.type() === 'error') {
      errors.push(message.text());
    }
  });

  await openInheritedNames(page);
  await page.getByRole('button', { exact: true, name: 'First page' }).click();
  const properties = page.getByRole('tabpanel', { exact: true, name: 'Properties' });

  for (const name of INHERITED_NAMES) {
    await expect(properties.getByText(`/${name}`, { exact: true }).first()).toBeVisible();
    await expect(properties.getByRole('button', { name: `Explain /${name}` })).toHaveCount(0);
  }

  await expect(properties.getByRole('button', { exact: true, name: 'Explain /Type' }).first()).toBeVisible();
  await page.getByRole('button', { exact: true, name: '4 0 R' }).first().click();
  await page.getByRole('tab', { exact: true, name: 'Decoded' }).click();
  const decoded = page.getByRole('tabpanel', { exact: true, name: 'Decoded' });

  for (const name of INHERITED_NAMES) {
    const row = decoded.locator('li').filter({ has: page.getByText(name, { exact: true }) });

    await expect(row).toContainText('Unknown or unsupported operator; inspect the decoded bytes.');
  }

  await expect(decoded).toContainText('Select font /__proto__ at size 24.');
  // Panel boundaries catch render errors and log them to the console, so a crash would show there, not as a page error.
  await expect(page.locator('[data-panel-failure]')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('lists the instructions of a content stream with a 256 KiB number that ends in a letter', async ({ page }) => {
  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(longNumberPdf().bytes),
    mimeType: 'application/pdf',
    name: 'long-number.pdf',
  });
  await expect(page.getByRole('contentinfo')).toContainText('5 objects indexed');
  await page.getByRole('button', { exact: true, name: 'First page' }).click();
  await page.getByRole('button', { exact: true, name: '4 0 R' }).first().click();
  await page.getByRole('tab', { exact: true, name: 'Decoded' }).click();
  const rows = page.getByRole('list', { name: 'Content stream instructions' }).getByRole('listitem');

  // A backtracking number check holds the main thread for about 10 seconds on this token, so the timeout is shorter than the default.
  await expect(rows).toHaveCount(3, { timeout: 4000 });
  await expect(rows.nth(1)).toContainText('Unknown or unsupported operator; inspect the decoded bytes.');
  await expect(rows.nth(1).locator('code')).toHaveText(`${'1'.repeat(LONG_NUMBER_DIGITS)}a`);
  await expect(rows.nth(2)).toContainText('Restore the graphics state.');
});

test('lists the instructions of a content stream behind indirect arrays that each reference the next 16 times', async ({ page }) => {
  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(nestedContentsPdf().bytes),
    mimeType: 'application/pdf',
    name: 'nested-contents.pdf',
  });
  await expect(page.getByRole('contentinfo')).toContainText('13 objects indexed');
  await page.getByRole('button', { exact: true, name: 'First page' }).click();
  await page.getByRole('button', { exact: true, name: '4 0 R' }).first().click();
  await page.getByRole('tab', { exact: true, name: 'Decoded' }).click();
  const rows = page.getByRole('list', { name: 'Content stream instructions' }).getByRole('listitem');

  // Finding the page by copying the visited set for each array item held the main thread for about 17 seconds on this file.
  await expect(rows).toHaveCount(5, { timeout: 4000 });
  await expect(page.getByText('Page 1 resources.')).toBeVisible();
  await expect(rows.nth(1)).toContainText('Select font /F1 at size 24.');
});

test('searches page text promptly when three fonts share a 256 KiB digit-only ToUnicode map', async ({ page }) => {
  await cacheEngineAssets(page);
  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(digitToUnicodePdf(3).bytes),
    mimeType: 'application/pdf',
    name: 'digit-to-unicode.pdf',
  });
  await expect(page.getByRole('contentinfo')).toContainText('9 objects indexed');
  await selectSearchScope(page, 'pageText');
  await page.getByRole('textbox', { exact: true, name: 'Search document' }).fill('Hello');
  await page.getByRole('button', { exact: true, name: 'Run search' }).click();
  const results = page.getByRole('region', { exact: true, name: 'Search results' });

  // A backtracking ToUnicode parser holds the main thread for about 6 seconds per font here, 17 seconds in all.
  await expect(results).toContainText('1 text match', { timeout: 10_000 });
  await expect(results.getByRole('button', { name: /Show bytes/ })).toHaveCount(1);
});

test('lists the resources of 6,000 pages that inherit them through one 6,000-node /Parent chain', async ({ page }) => {
  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(longParentChainPdf().bytes),
    mimeType: 'application/pdf',
    name: 'long-parent-chain.pdf',
  });
  await expect(page.getByRole('contentinfo')).toContainText('12,004 objects indexed');
  await page
    .getByRole('navigation', { name: 'Document sections' })
    .getByRole('button', { name: /^Resources/ })
    .click();
  const browser = page.getByRole('region', { name: 'Visual resource browser' });

  // The chain is read once for all pages. A walk per page would hold the main thread past this timeout.
  await expect(browser.getByRole('status').first()).toHaveText('1 resource', { timeout: 3000 });
  await expect(browser.getByRole('article', { name: /\b6003 0 obj$/ })).toContainText('Available to: Pages 1 to 6000');
});

test('lists the instructions of a content stream that 6,000 pages under one long /Parent chain draw', async ({ page }) => {
  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(longParentChainPdf().bytes),
    mimeType: 'application/pdf',
    name: 'long-parent-chain.pdf',
  });
  await expect(page.getByRole('contentinfo')).toContainText('12,004 objects indexed');
  await page.getByRole('button', { exact: true, name: 'First page' }).click();
  await page.getByRole('button', { exact: true, name: '6004 0 R' }).first().click();
  await page.getByRole('tab', { exact: true, name: 'Decoded' }).click();
  const rows = page.getByRole('list', { name: 'Content stream instructions' }).getByRole('listitem');

  // The chain is read once for all pages. A walk per page would hold the main thread past this timeout.
  await expect(rows).toHaveCount(5, { timeout: 3000 });
  await expect(rows.nth(1)).toContainText('Select font /F1 at size 24.');
});

test('lists the page under a /Kids chain 6,000 levels deep and says PDFium does not load it', async ({ page }) => {
  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(deepKidsPdf(6000).bytes),
    mimeType: 'application/pdf',
    name: 'deep-kids.pdf',
  });
  await expect(page.getByRole('contentinfo')).toContainText('6,002 objects indexed');
  await page.getByRole('button', { exact: true, name: 'First page' }).click();
  await expect(page.getByRole('region', { name: 'Object inspector' })).toContainText('6002 0 obj');
  await page
    .getByRole('navigation', { name: 'Document sections' })
    .getByRole('button', { name: /^Issues/ })
    .click();
  const issues = page.getByRole('region', { name: 'PDF issues' });

  await expect(issues.getByRole('heading', { name: 'Page list too deep for Chrome' })).toBeVisible();
  await expect(issues).toContainText('Object 6002 0: PDFium stops reading the page tree at a /Pages node 1,024 levels below the root');
  await expect(issues.getByRole('heading', { name: 'Page list could not be read' })).toHaveCount(0);
  await mkdir(resolve('.context'), { recursive: true });
  await page.screenshot({ animations: 'disabled', path: screenshotPath('deep-kids-issues.png') });
  await issues.getByRole('button', { name: 'Inspect 6002 0 obj' }).click();
  await expect(page.getByRole('region', { name: 'Object inspector' })).toContainText('6002 0 obj');
});

test('keeps the rest of the workspace working when one panel fails', async ({ page }) => {
  const errors: string[] = [];
  const logged: string[] = [];

  page.on('pageerror', (error) => {
    errors.push(error.message);
  });

  page.on('console', (message) => {
    if (message.type() === 'error') {
      logged.push(message.text());
    }
  });
  // Corrupt the worker's decoded text for 4 0 obj, so the Decoded tab throws while rendering. The app has no test hook for this.

  await page.addInitScript(() => {
    const listen = Worker.prototype.addEventListener;

    Worker.prototype.addEventListener = function (this: Worker, type: string, listener: unknown, options?: unknown) {
      if (type !== 'message' || typeof listener !== 'function') {
        return listen.call(this, type, listener as EventListener, options as AddEventListenerOptions);
      }

      return listen.call(
        this,
        type,
        function (this: Worker, event: Event) {
          const { data } = event as MessageEvent;

          if (data?.type === 'stream' && data.result?.mode === 'decoded' && data.result.objectId === '4 0') {
            return listener.call(this, new MessageEvent('message', { data: { ...data, result: { ...data.result, text: null } } }));
          }

          return listener.call(this, event);
        },
        options as AddEventListenerOptions
      );
    } as typeof Worker.prototype.addEventListener;
  });

  await page.reload();
  await openMinimal(page);
  await page.getByRole('button', { exact: true, name: 'First page' }).click();
  await page.getByRole('button', { exact: true, name: '4 0 R' }).first().click();
  await page.getByRole('tab', { exact: true, name: 'Decoded' }).click();
  const failure = page.getByRole('alert', { exact: true, name: "Couldn't show the Decoded tab" });

  await expect(failure).toBeVisible();
  await expect(failure).toContainText('The rest of the workspace still works');
  await failure.getByText('Technical details', { exact: true }).click();
  await expect(failure.locator('pre')).not.toBeEmpty();
  // The tab list, the explorer, the original bytes and the search form stay mounted.
  await expect(page.getByRole('heading', { name: /4 0\s+obj/ })).toBeVisible();
  await expect(page.locator('[data-hex-byte][data-selected]').first()).toBeVisible();
  await expect(page.getByRole('textbox', { exact: true, name: 'Search document' })).toBeEditable();
  await failure.getByRole('button', { exact: true, name: 'Try again' }).click();
  await expect(failure).toBeVisible();
  await failure.getByRole('button', { exact: true, name: 'Show properties' }).click();
  await expect(page.getByRole('tab', { exact: true, name: 'Properties' })).toHaveAttribute('aria-selected', 'true');
  // Inactive tab panels unmount, so leaving the tab clears its failure.
  await expect(page.locator('[data-panel-failure]')).toHaveCount(0);
  await expect(page.getByRole('tabpanel', { exact: true, name: 'Properties' })).toContainText('/Length');
  await page.getByRole('tab', { exact: true, name: 'Raw stream' }).click();
  await expect(page.getByRole('tabpanel', { exact: true, name: 'Raw stream' })).toContainText('Hello, PDF internals.');
  await page
    .getByRole('navigation', { name: 'Document sections' })
    .getByRole('button', { name: /^All objects/ })
    .click();
  await page
    .getByRole('button', { name: /\b5 0 obj/ })
    .first()
    .click();
  await expect(page.getByRole('heading', { name: /5 0\s+obj/ })).toBeVisible();
  await expect(page.getByRole('alert', { name: /^Couldn't show/ })).toHaveCount(0);
  expect(errors).toEqual([]);
  // React logs the caught error to the console.
  expect(logged.length).toBeGreaterThan(0);
});

/**
 * What Cloudflare answers once a deploy has replaced the release that the page runs: a page that says 404, or the app's main
 * script from a cache unless the address has a query string.
 */
const removeRelease = (page: Page, answer: { body?: string; contentType?: string; status?: number } = {}) => {
  return page.route(/\/assets\/[^/]+\.(?:js|wasm)(?:\?|$)/, (route) => {
    return /\/main-[^/?]+$/.test(route.request().url())
      ? route.fulfill({ body: '', contentType: 'application/javascript' })
      : route.fulfill({ body: 'Not found', contentType: 'text/html', status: 404, ...answer });
  });
};

const RELEASE_ANSWERS = [
  { answer: { status: 404 }, name: 'a 404' },
  { answer: { body: '<!doctype html><title>Home</title>', status: 200 }, name: 'a web page in place of the file' },
];

for (const { answer, name } of RELEASE_ANSWERS) {
  test(`offers a reload when a deploy has removed the preview code, and the server sends ${name}`, async ({ page }) => {
    await cacheEngineAssets(page);
    await page.getByRole('button', { name: 'Open invoice example' }).click();
    await expect(page.locator('[data-filename]')).toContainText('find-text-source.pdf');
    await removeRelease(page, answer);
    await page.getByRole('button', { exact: true, name: 'Preview' }).click();
    const failure = page.getByRole('alert', { exact: true, name: "Couldn't load this view" });
    const reload = failure.getByRole('button', { exact: true, name: 'Reload page' });

    await expect(failure).toContainText('PDF Internals may have been updated since this page opened.');
    await expect(failure).toContainText('The sample opens again after the reload.');
    await expect(failure.getByRole('button', { exact: true, name: 'Try again' })).toHaveCount(0);
    await failure.getByRole('button', { exact: true, name: 'Show overview' }).click();
    await expect(page.locator('[data-panel-failure]')).toHaveCount(0);
    await page.getByRole('button', { exact: true, name: 'Preview' }).click();
    await expect(reload).toBeVisible();
    await page.unrouteAll({ behavior: 'wait' });
    await reload.click();
    await expect(page).toHaveURL(/\?sample=find-text-source$/);
    await expect(page.locator('[data-filename]')).toContainText('find-text-source.pdf');
    await page.getByRole('button', { exact: true, name: 'Preview' }).click();
    await expect(page.getByRole('img', { exact: true, name: 'find-text-source.pdf, page 1' })).toBeVisible();
  });
}

test('offers a reload when a deploy has removed the preview engine, and says a local file must be opened again', async ({ page }) => {
  await upload(page, 'minimal.pdf');
  const open = page.getByRole('button', { exact: true, name: 'Preview' });
  const close = page.getByRole('button', { exact: true, name: 'Inspect' });

  // The preview's own code is there, so only the engine, which starts each time the preview opens, is missing.
  await open.click();
  await expect(page.getByRole('img', { exact: true, name: 'minimal.pdf, page 1' })).toBeVisible();
  await close.click();
  await removeRelease(page);
  await open.click();
  const failure = page.getByRole('alert', { exact: true, name: "Couldn't load this view" });

  await expect(failure).toContainText('PDF Internals may have been updated since this page opened.');
  await expect(failure).toContainText('You will need to open your PDF again.');
  await expect(failure.getByRole('button', { exact: true, name: 'Reload page' })).toBeVisible();
  // The engine's message is for developers, so it stays folded away until asked for.
  const details = failure.locator('pre');

  await expect(details).toBeHidden();
  await failure.getByText('Technical details', { exact: true }).click();
  await expect(details).toContainText('engine failed to boot');
});

/**
 * Files that the preview and page-text search load when they are first used. Browsers differ in which failed imports they
 * remember until a reload, so each kind is lost on its own.
 */
const LATER_FILES = {
  'a file that the engine imports': /\/assets\/library-[^/]+\.js$/,
  'the engine': /\/assets\/embedpdf-worker-[^/]+\.js$/,
  'the file that the preview and the search both import': /\/assets\/unloadable-page-[^/]+\.js$/,
  'the preview': /\/assets\/pdf-preview-[^/]+\.js$/,
  'the search': /\/assets\/page-text-search-[^/]+\.js$/,
};

/** Loses the connection for one file, or for everything. Gives a function that brings it back. */
const loseConnection = async (page: Page, file?: RegExp) => {
  if (!file) {
    await page.context().setOffline(true);

    return () => {
      return page.context().setOffline(false);
    };
  }

  let lost = 0;

  await page.route(file, (route) => {
    lost += 1;

    return route.abort('connectionreset');
  });

  return async () => {
    expect(lost).toBeGreaterThan(0);
    await page.unroute(file);
  };
};

const CONNECTION_LOST = 'Your connection may be down. Check it, then try again. Your PDF stays open.';

for (const [name, file] of Object.entries({ everything: undefined, ...LATER_FILES })) {
  test(`previews the same page after losing the connection for ${name}, without a reload`, async ({ page }) => {
    await upload(page, 'repeated-logo.pdf');
    await openFirstPage(page).click();
    await page.getByRole('button', { exact: true, name: 'Save place' }).click();
    const note = page.getByRole('region', { name: 'Saved places' }).getByRole('textbox', { name: /^Note for/ });

    await note.fill('Ask about this page');
    await chooseSection(page, /^Pages/);
    await page.getByRole('textbox', { exact: true, name: 'Go to page' }).fill('2');
    await page.getByRole('textbox', { exact: true, name: 'Go to page' }).press('Enter');
    const heading = documentInspection(page).getByRole('heading', { level: 1 });
    const object = await heading.innerText();

    await page.locator('[data-workspace]').evaluate((workspace) => {
      workspace.setAttribute('data-kept', '');
    });

    const reconnect = await loseConnection(page, file);

    await page.getByRole('button', { exact: true, name: 'Preview' }).press('Enter');
    const failure = page.getByRole('alert', { exact: true, name: "Couldn't load this view" });
    const again = failure.getByRole('button', { exact: true, name: 'Try again' });
    const title = documentInspection(page).locator('[data-inspector-title]');

    await expect(failure).toContainText(CONNECTION_LOST);
    await expect(failure.getByRole('button', { exact: true, name: 'Reload page' })).toHaveCount(0);

    // The connection is still down. A new alert is announced again, so the old one has to go first.
    await failure.evaluate((element) => {
      element.setAttribute('data-first', '');
    });

    await again.press('Enter');
    await expect(page.locator('[data-panel-failure]:not([data-first])')).toContainText(CONNECTION_LOST);
    await expect(title).toBeFocused();

    await reconnect();
    await again.press('Enter');
    await expect(page.getByRole('img', { exact: true, name: 'repeated-logo.pdf, page 2' })).toBeVisible();
    await expect(title).toBeFocused();
    await expect(page.locator('[data-workspace][data-kept]')).toBeVisible();
    await expect(note).toHaveValue('Ask about this page');
    await page.getByRole('button', { exact: true, name: 'Inspect' }).click();
    await expect(heading).toHaveText(object, { useInnerText: true });
  });
}

test('scrolls the preview with Page Down after a click on Try again', async ({ page }) => {
  await openMinimal(page);
  const reconnect = await loseConnection(page, LATER_FILES['the preview']);

  await documentInspection(page).getByRole('button', { exact: true, name: 'Page preview' }).click();
  const again = page.getByRole('alert').getByRole('button', { exact: true, name: 'Try again' });

  await expect(again).toBeVisible();
  await reconnect();
  await again.click();
  await expect(documentInspection(page).getByRole('img', { name: /page 1/i })).toBeVisible();
  await expectScrollTarget(page, previewArea(page));
});

for (const [name, file] of Object.entries({ everything: undefined, ...LATER_FILES })) {
  for (const press of ['a key', 'a click'] as const) {
    test(`searches page text after losing the connection for ${name}, with ${press} on Try again`, async ({ page }) => {
      await upload(page, 'minimal.pdf');
      const reconnect = await loseConnection(page, file);
      const search = page.getByRole('textbox', { exact: true, name: 'Search document' });
      const results = page.getByRole('region', { exact: true, name: 'Search results' });
      const again = results.getByRole('button', { exact: true, name: 'Try again' });

      await selectSearchScope(page, 'pageText');
      await search.fill('internals');
      await search.press('Enter');
      const reason = results.getByRole('status').filter({ hasText: 'could not load' });

      await expect(reason).toHaveText('The page text engine could not load. Check your connection and search again.');
      await expect(results.getByRole('button', { exact: true, name: 'Reload page' })).toHaveCount(0);
      await reconnect();

      if (press === 'a key') {
        await again.press('Enter');
        await expect(search).toBeFocused();
      } else {
        await again.click();
        await expect(documentToolbar(page).locator('[data-search-show]')).toBeFocused();
      }

      await expect(results).toContainText('1 page · page text');
      await expect(reason).toHaveCount(0);
      await expect(page.locator('[data-filename]')).toContainText('minimal.pdf');
    });
  }
}

const previewPageField = (page: Page) => {
  return page.getByRole('textbox', { exact: true, name: 'Preview page number' });
};

/** Records the files the preview's engine is asked to open and the pages it's asked to draw, and whether its worker is terminated. */
const watchEngine = (page: Page) => {
  return page.addInitScript(() => {
    const engines = new Set<Worker>();
    const watched = Object.assign(window, { engine: { draws: 0, opens: 0, terminated: 0 } });
    const { postMessage, terminate } = Worker.prototype;

    Worker.prototype.postMessage = function (this: Worker, ...args: unknown[]) {
      const kind = (args[0] as { kind?: unknown } | undefined)?.kind;

      if (kind === 'open.fatMem') {
        engines.add(this);
        watched.engine.opens++;
      }

      watched.engine.draws += kind === 'pages.render' ? 1 : 0;

      Reflect.apply(postMessage, this, args);
    };

    Worker.prototype.terminate = function (this: Worker) {
      watched.engine.terminated += engines.delete(this) ? 1 : 0;
      terminate.call(this);
    };
  });
};

const engineCounts = (page: Page) => {
  return page.evaluate(() => {
    return (window as typeof window & { engine: { draws: number; opens: number; terminated: number } }).engine;
  });
};

test('stops the preview when PDFium does not finish opening a file, and previews the next one', async ({ page }) => {
  await cacheEngineAssets(page);
  await watchEngine(page);
  await page.clock.install();
  await page.reload();
  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(sharedKidsPdf(20).bytes),
    mimeType: 'application/pdf',
    name: 'shared-kids.pdf',
  });
  await expect(page.getByRole('contentinfo')).toContainText('objects indexed');
  // From here on only the test moves the clock, because a slow machine could pass for a suspended tab. That also stops the
  // animation frames a normal click waits for.
  await page.clock.pauseAt(
    await page.evaluate(() => {
      return Date.now() + 1000;
    })
  );
  await page.getByRole('button', { exact: true, name: 'Page preview' }).click({ force: true });
  const preview = page.getByRole('region', { exact: true, name: 'Rendered page preview' });

  // The engine opens a blank PDF first, and the limit starts with the file after it.
  await expect
    .poll(async () => {
      await page.clock.runFor(100);

      return engineCounts(page);
    })
    .toEqual({ draws: 0, opens: 2, terminated: 0 });
  // Skips time as a suspended tab does. That counts as one second.
  await page.clock.fastForward(600_000);
  await page.clock.runFor(45_000);
  await expect(preview.getByRole('status')).toHaveText('Opening local preview…');
  await page.clock.runFor(15_000);
  await page.clock.resume();
  const failure = preview.getByRole('alert');

  await expect(failure).toContainText('Page preview unavailable');
  await expect(failure).toContainText('PDFium didn’t finish opening this PDF within 60 seconds, so the preview stopped.');
  await expect(failure).toContainText('You can continue exploring the objects and original bytes.');
  await expect
    .poll(() => {
      return engineCounts(page);
    })
    .toEqual({ draws: 0, opens: 2, terminated: 1 });
  // Stopping the engine rejects the open too, and that mustn't read as an engine that couldn't start.
  await expect(failure).toContainText('within 60 seconds');
  await expect(preview.getByRole('button', { exact: true, name: 'Reload page' })).toHaveCount(0);
  await expect(preview.locator('[aria-busy="true"]')).toHaveCount(0);

  await page.getByRole('button', { exact: true, name: 'Inspect' }).click();
  await page
    .getByRole('navigation', { name: 'Document sections' })
    .getByRole('button', { exact: true, name: 'Document catalogue' })
    .click();
  await expect(page.getByRole('heading', { name: /1 0\s+obj/ })).toBeVisible();
  await page.getByLabel('Open local PDF').setInputFiles(samplePath('minimal.pdf'));
  await expect(page.locator('[data-filename]')).toContainText('minimal.pdf');
  await page.getByRole('button', { exact: true, name: 'Page preview' }).click();
  await expect(page.getByRole('img', { exact: true, name: 'minimal.pdf, page 1' })).toBeVisible();
});

/** A page that keeps PDFium drawing for minutes, and a blank one after it. */
const slowPagePdf = (resources: string, content: string, form: string) => {
  const stream = (dictionary: string, data: string) => {
    return `<< ${dictionary} /Length ${data.length} >>\nstream\n${data}\nendstream`;
  };

  return classicPdf([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 /MediaBox [0 0 300 300] >>'],
    [3, `<< /Type /Page /Parent 2 0 R /Resources << ${resources} >> /Contents 5 0 R >>`],
    [4, '<< /Type /Page /Parent 2 0 R >>'],
    [5, stream('', content)],
    [6, stream(form, '/G gs 1 0 0 rg 0 0 300 300 re f 0 1 0 rg 9 9 200 200 re f')],
    [7, '<< /ca 0.5 /BM /Luminosity >>'],
  ]).bytes;
};

const openSlowPage = async (page: Page, bytes: Uint8Array) => {
  await cacheEngineAssets(page);
  await watchEngine(page);
  await page.clock.install();
  await page.reload();
  await page.getByLabel('Open local PDF').setInputFiles({ buffer: Buffer.from(bytes), mimeType: 'application/pdf', name: 'slow.pdf' });
  await expect(page.getByRole('contentinfo')).toContainText('objects indexed');
  await page.getByRole('button', { exact: true, name: 'Page preview' }).click();

  return page.getByRole('region', { exact: true, name: 'Rendered page preview' });
};

test('stops a page PDFium takes too long to draw, and keeps previewing the other pages and the next file', async ({ page }) => {
  // PDFium can stop between the 20,000 transparency groups.
  const preview = await openSlowPage(
    page,
    slowPagePdf(
      '/ExtGState << /G 7 0 R >> /XObject << /X 6 0 R >>',
      '/G gs /X Do\n'.repeat(20_000),
      '/Type /XObject /Subtype /Form /BBox [0 0 300 300] /Resources << /ExtGState << /G 7 0 R >> >> /Group << /S /Transparency /I true >>'
    )
  );

  await expect
    .poll(() => {
      return engineCounts(page);
    })
    .toEqual({ draws: 1, opens: 2, terminated: 0 });
  // Skips time as a suspended tab does. That counts as 5 seconds at most.
  await page.clock.fastForward(600_000);
  await page.clock.runFor(50_000);
  await expect(preview.getByRole('status')).toHaveText('Rendering page…');
  await page.clock.runFor(5000);
  const failure = preview.getByRole('alert');

  await expect(failure).toContainText('Page took too long to draw');
  await expect(failure).toContainText('PDFium didn’t finish drawing page 1 within 60 seconds, so the preview stopped it.');
  await expect(preview.locator('[aria-busy="true"]')).toHaveCount(0);

  await preview.getByRole('button', { exact: true, name: 'Next preview page' }).click();
  await expect(preview.getByRole('img', { exact: true, name: 'slow.pdf, page 2' })).toBeVisible();
  // The engine that drew the first page also drew this one. It opened a blank PDF in between, to show that it had stopped.
  expect(await engineCounts(page)).toEqual({ draws: 2, opens: 3, terminated: 0 });
  await preview.getByRole('button', { exact: true, name: 'Previous preview page' }).click();
  await expect(failure).toContainText('Page took too long to draw');
  expect(await engineCounts(page)).toEqual({ draws: 2, opens: 3, terminated: 0 });

  await page.getByRole('button', { exact: true, name: 'Inspect page 1' }).click();
  await page.getByLabel('Open local PDF').setInputFiles(samplePath('minimal.pdf'));
  await expect(page.locator('[data-filename]')).toContainText('minimal.pdf');
  await page.getByRole('button', { exact: true, name: 'Page preview' }).click();
  await expect(page.getByRole('img', { exact: true, name: 'minimal.pdf, page 1' })).toBeVisible();
});

test('previews the other pages in a new engine when PDFium does not stop drawing one', async ({ page }) => {
  // One rectangle, filled with a pattern of 225 million tiles. PDFium doesn't stop partway through it.
  const preview = await openSlowPage(
    page,
    slowPagePdf(
      '/Pattern << /P 6 0 R >>',
      '/Pattern cs /P scn 0 0 300 300 re f',
      '/PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 1 1] /XStep 0.02 /YStep 0.02 /Resources << /ExtGState << /G 7 0 R >> >>'
    )
  );
  const second = preview.getByRole('img', { exact: true, name: 'slow.pdf, page 2' });

  await expect
    .poll(() => {
      return engineCounts(page);
    })
    .toEqual({ draws: 1, opens: 2, terminated: 0 });
  // Leaving the page before its time is up blames neither page.
  await preview.getByRole('button', { exact: true, name: 'Next preview page' }).click();
  await expect(preview.getByRole('status')).toHaveText('Rendering page…');
  await page.clock.runFor(5000);
  await expect(second).toBeVisible();
  expect(await engineCounts(page)).toEqual({ draws: 2, opens: 4, terminated: 1 });
  await page.clock.runFor(60_000);
  await expect(second).toBeVisible();
  await expect(preview.getByRole('alert')).toHaveCount(0);

  await preview.getByRole('button', { exact: true, name: 'Previous preview page' }).click();
  await expect
    .poll(() => {
      return engineCounts(page);
    })
    .toEqual({ draws: 3, opens: 4, terminated: 1 });
  await page.clock.runFor(60_000);
  await expect(preview.getByRole('alert')).toContainText('Page took too long to draw');
  await page.clock.runFor(5000);
  await preview.getByRole('button', { exact: true, name: 'Next preview page' }).click();
  await expect(second).toBeVisible();
  expect(await engineCounts(page)).toEqual({ draws: 4, opens: 6, terminated: 2 });
});

test('leads back to the overview when the preview can no longer show the page the reader went to', async ({ page }) => {
  const preview = await openSlowPage(
    page,
    slowPagePdf(
      '/Pattern << /P 6 0 R >>',
      '/Pattern cs /P scn 0 0 300 300 re f',
      '/PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 1 1] /XStep 0.02 /YStep 0.02 /Resources << /ExtGState << /G 7 0 R >> >>'
    )
  );

  await expect
    .poll(() => {
      return engineCounts(page);
    })
    .toEqual({ draws: 1, opens: 2, terminated: 0 });
  await preview.getByRole('button', { exact: true, name: 'Next preview page' }).click();
  await expect(page.getByRole('button', { exact: true, name: 'Inspect page 2' })).toBeVisible();

  // The first page doesn't stop drawing, and the engine that replaces it can't start.
  await loseConnection(page, LATER_FILES['the engine']);

  await page.clock.runFor(5000);
  await expect(page.getByRole('alert', { exact: true, name: "Couldn't load this view" })).toContainText(CONNECTION_LOST);
  await page.getByRole('button', { exact: true, name: 'Inspect' }).click();
  await expect(page.getByRole('heading', { name: 'Document overview' })).toBeVisible();
});

test('does not count a slow engine download towards the time the preview has to open a file', async ({ page }) => {
  await cacheEngineAssets(page);
  await page.clock.install();
  await openMinimal(page);
  let release!: () => void;
  const gate = new Promise<void>((done) => {
    release = done;
  });

  await page.route('**/*.wasm*', async (route) => {
    await gate;

    // Fall back to the cached engine asset route rather than the network.
    await route.fallback().catch(() => {
      return undefined;
    });
  });

  const loading = page.waitForRequest((request) => {
    return request.url().includes('.wasm');
  });

  await page.getByRole('button', { exact: true, name: 'Page preview' }).click();
  await loading;
  await page.clock.runFor(120_000);
  const preview = page.getByRole('region', { exact: true, name: 'Rendered page preview' });

  await expect(preview.getByRole('status')).toHaveText('Opening local preview…');
  release();
  await expect(preview.getByRole('img', { exact: true, name: 'minimal.pdf, page 1' })).toBeVisible();
});

for (const { bytes, number, what } of [
  { bytes: unloadablePagePdf().bytes, number: 3, what: 'cannot load' },
  { bytes: streamPagePdf().bytes, number: 2, what: 'loads from a stream' },
]) {
  test(`says in plain terms that a page PDFium ${what} stops the preview and page text search`, async ({ page }) => {
    test.setTimeout(90000);
    await cacheEngineAssets(page);
    await page.getByLabel('Open local PDF').setInputFiles({
      buffer: Buffer.from(bytes),
      mimeType: 'application/pdf',
      name: 'unloadable-page.pdf',
    });
    await expect(page.getByRole('contentinfo')).toContainText('objects indexed');
    await page.getByRole('button', { exact: true, name: 'Page preview' }).click();
    const failure = page.getByRole('alert').filter({ hasText: 'Page preview unavailable' });

    await expect(failure).toContainText(
      `PDFium gives page ${number} no object number, by its own count of the pages. The preview needs one for every page`,
      {
        timeout: 60000,
      }
    );
    await expect(failure).toContainText('a page written as a stream, or a /Kids entry that is missing or isn’t a dictionary');
    await expect(failure).not.toContainText('PDFium can’t load');
    const details = failure.locator('pre');

    await expect(details).toBeHidden();
    await failure.getByText('Technical details', { exact: true }).click();
    await expect(details).toContainText(`page at index ${number - 1} is a direct (non-indirect) PDF object`);
    await page.getByRole('button', { exact: true, name: 'Inspect' }).click();

    await selectSearchScope(page, 'pageText');
    await page.getByRole('textbox', { exact: true, name: 'Search document' }).fill('Hello');
    await page.getByRole('button', { exact: true, name: 'Run search' }).click();
    const results = page.getByRole('region', { exact: true, name: 'Search results' });

    await expect(results).toContainText(
      `PDFium gives page ${number} no object number, by its own count of the pages. Page text search needs one for every page`
    );
    await expect(results).toContainText('Other search modes still work.');
    await expect(results).not.toContainText('non-indirect');
    await expect(results).not.toContainText('PDFium can’t load');
  });
}

test('renders pdf syntax, references, bytes and code in the monospace token', async ({ page }) => {
  // Each element reaches the token by a different route: a utility, a utility on a button, the
  // hex row the byte buttons inherit from, and the base-layer `code, pre` rule.
  const monospace = /^ui-monospace,/;

  await openMinimal(page);
  await page.getByRole('button', { exact: true, name: 'First page' }).click();
  await expect(page.getByRole('heading', { name: /3 0\s+obj/ }).getByText('3 0 obj', { exact: true })).toHaveCSS('font-family', monospace);
  const reference = page.getByRole('button', { exact: true, name: '4 0 R' }).first();

  await expect(reference).toHaveCSS('font-family', monospace);
  await reference.click();
  await expect(page.locator('[data-hex-byte]').first()).toHaveCSS('font-family', monospace);
  await page.getByRole('tab', { exact: true, name: 'Decoded' }).click();
  const decoded = page.getByRole('tabpanel', { exact: true, name: 'Decoded' });

  await expect(decoded.locator('code, pre').first()).toHaveCSS('font-family', monospace);
});

/** What the Inspector shows while a PDF opens. */
const openingView = (page: Page) => {
  return page.getByRole('region', { exact: true, name: 'Opening PDF' });
};

test('shows a prominent loading state and allows cancelling a slow open', async ({ page }) => {
  let release!: () => void;
  const pending = new Promise<void>((done) => {
    release = done;
  });

  await page.route('**/samples/minimal.pdf', async (route) => {
    await pending;
    await route.continue();
  });

  await page.getByRole('button', { name: /^A simple page/ }).click();
  const loading = openingView(page);

  await expect(loading).toBeVisible();
  await expect(loading).toContainText('Larger documents can take a few seconds.');
  await expect(page.getByRole('main', { name: 'Document inspection' })).toHaveAttribute('aria-busy', 'true');
  await expect(loading.locator('svg')).toHaveClass(/animate-spin/);
  await page.screenshot({
    animations: 'disabled',
    fullPage: true,
    path: screenshotPath('opening-pdf.png'),
  });
  await page.getByRole('button', { exact: true, name: 'Cancel' }).click();
  await expect(loading).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'See how a PDF is built' })).toBeVisible();
  release();
  await page.unrouteAll({ behavior: 'wait' });
  await openMinimal(page);
  await expect(loading).toHaveCount(0);
  await expect(page.getByRole('main', { name: 'Document inspection' })).toHaveAttribute('aria-busy', 'false');
});

/** Holds the parser's messages until `releaseParser`, so the page stays in its opening state. */
const holdParser = (page: Page) => {
  return page.evaluate(() => {
    const NativeWorker = window.Worker;

    window.Worker = class extends NativeWorker {
      constructor(...args: ConstructorParameters<typeof Worker>) {
        super(...args);
        const send = this.postMessage.bind(this);

        this.postMessage = (...messageArgs: Parameters<Worker['postMessage']>) => {
          if (document.documentElement.dataset.parserReleased) {
            send(...messageArgs);
          } else {
            window.addEventListener(
              'release-parser',
              () => {
                send(...messageArgs);
              },
              { once: true }
            );
          }
        };
      }
    };
  });
};

const releaseParser = (page: Page) => {
  return page.evaluate(() => {
    document.documentElement.dataset.parserReleased = 'true';
    window.dispatchEvent(new Event('release-parser'));
  });
};

/**
 * Holds the messages React schedules its work with from the moment the wrong-password error shows until
 * `releaseReactWork`, so nothing React left for after that render has run yet.
 */
const holdReactWorkAfterPasswordError = (page: Page) => {
  return page.evaluate(() => {
    const send = MessagePort.prototype.postMessage;

    MessagePort.prototype.postMessage = function (this: MessagePort, ...args: Parameters<MessagePort['postMessage']>) {
      if (document.documentElement.dataset.reactReleased || !document.querySelector('#pdf-password-error')) {
        send.apply(this, args);
      } else {
        window.addEventListener(
          'release-react',
          () => {
            send.apply(this, args);
          },
          { once: true }
        );
      }
    };
  });
};

const releaseReactWork = (page: Page) => {
  return page.evaluate(() => {
    document.documentElement.dataset.reactReleased = 'true';
    window.dispatchEvent(new Event('release-react'));
  });
};

/**
 * Browsers take focus from a disabled control in a later frame, and a quick unlock can end before it. Undoing the change
 * before any frame leaves the control focused the same way, every time.
 */
const keepFocusWhenDisabled = (control: Locator) => {
  return control.evaluate((node) => {
    new MutationObserver(() => {
      node.removeAttribute('disabled');
    }).observe(node, { attributeFilter: ['disabled'] });
  });
};

const notPdf = { buffer: Buffer.alloc(5000, 'not a PDF '), mimeType: 'application/pdf', name: 'broken.pdf' };

/** Has a header and nothing else, so it takes the open PDF's place and then fails to open. */
const emptyStructure = { ...notPdf, buffer: Buffer.from('%PDF-1.7\nnothing else') };
const NO_STRUCTURE = 'Could not recover PDF structure';

for (const { fails, width } of [
  { fails: false, width: 1440 },
  { fails: false, width: 390 },
  { fails: true, width: 1440 },
  { fails: true, width: 390 },
]) {
  test(`keeps a click that is still held when a PDF ${fails ? 'fails to open' : 'finishes opening'} at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ height: 1000, width });
    await openMinimal(page);

    // Opening ends between the mouse press and its release.
    await holdParser(page);
    await page.getByLabel('Open local PDF').setInputFiles(fails ? emptyStructure : samplePath('hidden-attachment.pdf'));
    await expect(page.locator('[data-filename]')).toContainText(fails ? 'broken.pdf' : 'hidden-attachment.pdf');
    await expect(page.getByRole('button', { exact: true, name: 'Cancel' })).toBeVisible();
    await page.getByRole('button', { name: width === 1440 ? /^Resources/ : 'Explorer' }).hover();
    await page.mouse.down();

    await releaseParser(page);
    await expect(page.getByRole('main', { name: 'Document inspection' })).toHaveAttribute('aria-busy', 'false');
    await page.mouse.up();

    // The explorer names the section it lists, even when the file has no structure to show.
    await expect(page.getByText(width === 1440 ? /^RESOURCE OBJECTS/ : /^INDIRECT OBJECTS/)).toBeVisible();

    if (fails) {
      const workspace = page.locator('[data-workspace]');
      const before = await workspace.boundingBox();

      await expect(page.getByRole('alert')).toContainText(NO_STRUCTURE);
      await page.getByRole('button', { exact: true, name: 'Dismiss error' }).click();
      await expect(page.getByRole('alert')).toHaveCount(0);
      expect(await workspace.boundingBox()).toEqual(before);
    }
  });
}

/** 44px, less the pixel Firefox can lose to rounding when an area starts at a fraction of one. */
const TAP_AREA = 43;

/**
 * The side of the largest square in which every pixel reaches the control, the number of pixels that do across its
 * middle, and the last row that does.
 * A pixel has one owner, so controls that all pass have areas that don't overlap.
 */
const tapArea = (control: Locator) => {
  return control.evaluate((element) => {
    const box = element.getBoundingClientRect();
    let above: number[] = [];
    let side = 0;
    let bottom = 0;
    let across = 0;
    const middle = Math.round(box.top + box.height / 2);

    for (let y = Math.floor(box.top) - 30; y < box.bottom + 30; y++) {
      const row: number[] = [];

      for (let x = Math.floor(box.left) - 30, column = 0; x < box.right + 30; x++, column++) {
        const reached = element.contains(document.elementFromPoint(x, y));

        row[column] = reached ? Math.min(row[column - 1] ?? 0, above[column] ?? 0, above[column - 1] ?? 0) + 1 : 0;
        side = Math.max(side, row[column]);
        bottom = reached ? y + 1 : bottom;
        across += reached && y === middle ? 1 : 0;
      }

      above = row;
    }

    return { across, bottom, side };
  });
};

/** Hit-testing only sees the viewport, and the middle of it is clear of the sticky header. */
const centre = (element: Locator) => {
  return element.evaluate((node) => {
    node.scrollIntoView({ behavior: 'instant', block: 'center' });
  });
};

/** The pixels that reach a row or a link along its two middle lines, which is enough for a rectangle and quicker than `tapArea`. */
const rowTapArea = (row: Locator) => {
  return row.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const reached = (length: number, point: (offset: number) => [number, number]) => {
      return Array.from({ length: Math.ceil(length) + 60 }, (_pixel, index) => {
        return element.contains(document.elementFromPoint(...point(index - 30)));
      }).filter(Boolean).length;
    };

    return {
      across: reached(box.width, (offset) => {
        return [Math.floor(box.left) + offset, box.top + box.height / 2];
      }),
      down: reached(box.height, (offset) => {
        return [box.left + box.width / 2, Math.floor(box.top) + offset];
      }),
    };
  });
};

/** Nothing beside the element covers part of its width. */
const expectWholeWidth = async (element: Locator) => {
  const box = (await element.boundingBox())!;

  expect.soft((await tapArea(element)).across, `${element}`).toBeGreaterThanOrEqual(Math.floor(box.width));
};

for (const width of [390, 320]) {
  test(`gives the toolbar and the close button 44px tap areas at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ height: 844, width });
    const button = (name: string) => {
      return page.getByRole('button', { exact: true, name });
    };

    const form = page.locator('form', { has: page.getByRole('textbox', { name: 'Search document' }) });
    const toolbar = form.locator('..');
    const travel = [button('Back'), button('Forward')];
    const searchRow = [
      page.getByRole('textbox', { name: 'Search document' }),
      page.getByRole('combobox', { name: 'Search scope' }),
      button('Run search'),
    ];

    const expectTapAreas = async (firstRow: Locator[], others: Locator[]) => {
      const searchTop = (await form.boundingBox())!.y;

      for (const control of firstRow) {
        const { bottom, side } = await tapArea(control);

        expect.soft(side, `${control}`).toBeGreaterThanOrEqual(TAP_AREA);
        expect.soft(bottom, `${control}`).toBeLessThanOrEqual(searchTop);
      }

      for (const control of others) {
        expect.soft((await tapArea(control)).side, `${control}`).toBeGreaterThanOrEqual(TAP_AREA);
      }

      expect(
        await toolbar.evaluate((element) => {
          return document.documentElement.scrollWidth <= innerWidth && element.scrollWidth <= element.clientWidth;
        })
      ).toBe(true);
    };

    await openMinimal(page);

    // Hit-testing skips a disabled button, because it ignores the pointer.
    await page.evaluate(() => {
      // The deployed style policy blocks an added style element.
      const sheet = new CSSStyleSheet();

      sheet.replaceSync('button:disabled { pointer-events: auto !important; }');
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    });

    const { height } = (await toolbar.boundingBox())!;

    await expectTapAreas(travel, [button('Close PDF'), ...searchRow]);

    // The trail shows only the current object at 360px and below.
    if (width === 390) {
      await button('First page').click();
      await button('4 0 R').first().click();
      const step = page.getByRole('navigation', { name: 'Exploration trail' }).getByRole('button', { exact: true, name: 'Page 1 3 0 obj' });

      await expectTapAreas([...travel, step], []);
      expect((await toolbar.boundingBox())!.height).toBe(height);
    }

    await holdParser(page);
    await page
      .getByLabel('Open local PDF')
      .setInputFiles({ ...emptyStructure, name: 'a-very-long-document-filename-for-mobile-layout-testing.pdf' });
    await expect(button('Cancel')).toBeVisible();
    expect((await toolbar.boundingBox())!.height).toBe(height);
    await expectTapAreas([...travel, button('Cancel')], [button('Cancel opening PDF'), ...searchRow]);

    await releaseParser(page);
    await expect(page.getByRole('alert')).toContainText(NO_STRUCTURE);
    expect((await toolbar.boundingBox())!.height).toBe(height);
    await expectTapAreas([...travel, button('Dismiss error')], [button('Close PDF'), ...searchRow]);

    await button('Dismiss error').click();
    await expect(page.getByRole('alert')).toHaveCount(0);
    expect((await toolbar.boundingBox())!.height).toBe(height);

    await page.getByRole('textbox', { name: 'Search document' }).fill('PDF');
    await selectSearchScope(page, 'text');
    await expect(button('Show search results')).toBeVisible();
    await page.keyboard.press('Escape');
    await expectTapAreas(travel, [...searchRow, button('Clear search'), button('Show search results')]);
  });
}

for (const { colorScheme, width } of [
  { colorScheme: 'light', width: 390 },
  { colorScheme: 'dark', width: 760 },
] as const) {
  test(`shows the whole focus ring on every header menu link in ${colorScheme} mode at ${width}px`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    await page.setViewportSize({ height: 844, width });

    // One page in each section, then one that belongs to none of them.
    for (const path of ['/about', '/guide', '/examples', '/privacy']) {
      await page.goto(path);
      const menu = page.getByRole('navigation', { exact: true, name: 'Main navigation' }).locator('details');
      const links = ['Overview', 'Guides', 'Examples'].map((name) => {
        return menu.getByRole('link', { exact: true, name });
      });

      await menu.locator('summary').focus();
      await page.keyboard.press('Enter');

      for (const [index, link] of links.entries()) {
        await tabToNextControl(page);
        await expect(link).toBeFocused();

        // Hovering a row gives it the same background as the current section.
        for (const hovered of [undefined, links[index + 1]]) {
          await (hovered ? hovered.hover() : page.mouse.move(0, 800));
          await expect
            .poll(
              () => {
                return ringGaps(link);
              },
              `${path}, link ${index + 1}${hovered ? ', next link hovered' : ''}`
            )
            .toEqual({ bottom: 0, left: 0, right: 0, top: 0 });
        }
      }
    }
  });
}

for (const width of [800, 390, 320]) {
  test(`gives the header's links and buttons 44px tap areas at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ height: 844, width });
    const header = page.getByRole('banner');
    const button = (name: string) => {
      return header.getByRole('button', { exact: true, name });
    };

    const guide = header.getByRole('link', { exact: true, name: 'User guide' });
    const menu = header.locator('summary');
    const theme = header.getByRole('button', { name: /^Switch to (dark|light) mode$/ });
    const identity = header.getByRole('link', { exact: true, name: 'PDF Internals' });
    const inspector = header.getByRole('link', { name: /inspector →$/i });
    const sections = ['Overview', 'Guides', 'Examples'].map((name) => {
      return header.getByRole('link', { exact: true, name });
    });
    const filename = header.locator('[data-filename]');
    // The section links collapse into the menu at 760px and below.
    const collapsed = width <= 760;
    const navigation = [inspector, ...(collapsed ? [menu] : sections)];

    const expectTapAreas = async (controls: Locator[]) => {
      for (const control of controls) {
        expect.soft((await tapArea(control)).side, `${control}`).toBeGreaterThanOrEqual(TAP_AREA);
        await expectWholeWidth(control);
      }

      expect(
        await page.evaluate(() => {
          return document.documentElement.scrollWidth <= innerWidth;
        })
      ).toBe(true);
    };

    await expectTapAreas([identity, guide, button('Open PDF'), theme]);

    await holdParser(page);
    await page.getByLabel('Open local PDF').setInputFiles({
      buffer: await readFile(samplePath('minimal.pdf')),
      mimeType: 'application/pdf',
      name: 'a-very-long-document-filename-for-mobile-layout-testing.pdf',
    });
    await expect(button('Cancel opening PDF')).toBeVisible();
    await expectTapAreas([identity, guide, button('Cancel opening PDF'), theme]);
    await expectWholeWidth(filename);

    await releaseParser(page);
    await expect(page.getByRole('contentinfo')).toContainText('5 objects indexed');
    await expectTapAreas([identity, guide, button('Close PDF'), theme]);
    await expectWholeWidth(filename);

    await guide.click();
    await expect(inspector).toBeVisible();
    await expectTapAreas([identity, ...navigation, button('Close PDF'), theme]);

    // A public page opened directly scrolls the document and has no close button.
    await page.goto('/guide');
    await expectTapAreas([identity, ...navigation, theme]);

    if (collapsed) {
      const box = (await menu.boundingBox())!;

      await page.mouse.click(box.x - 4, box.y - 2);
      await expect(header.locator('details')).toHaveAttribute('open', '');
      await expectTapAreas(sections);
    }

    const box = (await inspector.boundingBox())!;

    await page.mouse.click(box.x + box.width / 2, box.y - 2);
    await expect(guide).toBeVisible();
  });
}

for (const width of [800, 390, 320]) {
  test(`gives the content menu's and the footer's links 44px tap areas at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ height: 844, width });
    const menu = page.getByRole('main').locator('details', { hasText: 'On this site' });
    const menuLinks = menu.getByRole('link');
    const footerLinks = page.getByRole('navigation', { exact: true, name: 'Project' }).getByRole('link');

    const expectFooterTapAreas = async () => {
      await expect(footerLinks).toHaveCount(6);

      for (const link of await footerLinks.all()) {
        await centre(link);
        expect.soft((await tapArea(link)).side, `${link}`).toBeGreaterThanOrEqual(TAP_AREA);
        await expectWholeWidth(link);
      }

      expect(
        await page.evaluate(() => {
          return document.documentElement.scrollWidth <= innerWidth;
        })
      ).toBe(true);
    };

    const expectReadingPage = async () => {
      await menu.locator('summary').click();
      await expect(menuLinks.first()).toBeVisible();

      for (const link of await menuLinks.all()) {
        await centre(link);
        const { across, down } = await rowTapArea(link);

        expect.soft(down, `${link}`).toBeGreaterThanOrEqual(TAP_AREA);
        expect.soft(across, `${link}`).toBeGreaterThanOrEqual(Math.floor((await link.boundingBox())!.width));
      }

      await expectFooterTapAreas();
    };

    await page.goto('/404.html');
    await expectFooterTapAreas();

    await page.goto('/');
    await expectFooterTapAreas();

    // Above the link's text, inside its tap area.
    const guide = footerLinks.filter({ hasText: 'Guide' });
    const box = (await guide.boundingBox())!;

    await page.mouse.click(box.x + box.width / 2, box.y - 8);
    await expect(page).toHaveURL(/\/guide$/);
    await expectReadingPage();

    // A public page opened directly scrolls the document instead.
    await page.goto('/guide');
    await expectReadingPage();
  });
}

for (const width of [800, 390, 320]) {
  test(`gives standalone links in the content pages 44px tap areas at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ height: 844, width });
    const main = page.getByRole('main');
    const breadcrumb = main.getByRole('navigation', { name: 'Breadcrumb' }).getByRole('link');
    const related = main.getByRole('complementary', { name: 'Related reading' }).getByRole('link');
    const guides = main
      .getByRole('list')
      .filter({ has: page.getByRole('link', { exact: true, name: 'Read and decode PDF streams' }) })
      .getByRole('link');

    const expectTapAreas = async (links: Locator, count: number) => {
      await expect(links).toHaveCount(count);

      for (const link of await links.all()) {
        await centre(link);
        const { across, down } = await rowTapArea(link);
        const { width: linkWidth } = (await link.boundingBox())!;

        expect.soft(down, `${link}`).toBeGreaterThanOrEqual(TAP_AREA);
        expect.soft(across, `${link}`).toBeGreaterThanOrEqual(Math.max(TAP_AREA, Math.floor(linkWidth)));
      }
    };

    const expectExample = async () => {
      await expectTapAreas(breadcrumb, 2);
      await expectTapAreas(main.getByRole('link', { name: /^(Open this example|Download sample PDF|Open your own PDF)$/ }), 3);
      await expectTapAreas(related, 3);
    };

    await page.goto('/examples/broken-xref');
    await expectExample();

    // "Guide" is narrower than 44px, so its area grows towards the link beside it.
    await page.goto('/guides/decode-pdf-streams');
    await expectTapAreas(breadcrumb, 2);

    await page.goto('/guide');
    await expectTapAreas(guides, 6);

    // In the app shell, the page scrolls inside `main` instead of the document.
    await page.goto('/');
    await page.getByRole('navigation', { exact: true, name: 'Project' }).getByRole('link', { name: 'About' }).click();
    await expect(main.getByRole('heading', { level: 1 })).toHaveText('A closer look at PDF.');
    await expectTapAreas(main.getByRole('link', { name: 'Read the limitations' }), 1);
    await expectTapAreas(related, 3);

    // Above the link's text, inside its tap area.
    const guide = related.last();

    await centre(guide);
    const box = (await guide.boundingBox())!;

    await page.mouse.click(box.x + box.width / 2, box.y - 6);
    await expect(page).toHaveURL(/\/guide$/);
    await expectTapAreas(breadcrumb, 1);
    await expectTapAreas(main.getByRole('link', { name: /^(Explore A simple page|Download sample PDF)$/ }), 2);
    await expectTapAreas(guides, 6);

    await page.getByRole('navigation', { exact: true, name: 'Project' }).getByRole('link', { name: 'Examples' }).click();
    await expect(page).toHaveURL(/\/examples$/);
    await expectTapAreas(main.getByRole('heading', { level: 2 }).getByRole('link'), 10);
  });
}

/** The button that explains the first dictionary's `/Type`, and its text while that shows. */
const typeExplanation = (page: Page) => {
  return {
    icon: tabContent(page).getByRole('button', { exact: true, name: 'Explain /Type' }).first(),
    text: page.locator('[data-slot="tooltip-content"]', { hasText: 'The kind of object this dictionary describes.' }),
  };
};

test('explains a key on hover, and keeps the explanation after a click until another', async ({ page }) => {
  await openMinimal(page);
  await openFirstPage(page).click();
  const { icon, text } = typeExplanation(page);
  const away = page.getByRole('heading', { name: 'Page 1' });

  await expect(icon).toHaveAccessibleDescription('The kind of object this dictionary describes.');
  await icon.hover();
  await expect(text).toBeVisible();
  await away.hover();
  await expect(text).toHaveCount(0);

  // A slow click: the explanation has been open for longer than a popup part would ignore the click.
  await icon.hover();
  await expect(text).toBeVisible();
  await page.waitForTimeout(700);

  await text.evaluate((node) => {
    node.setAttribute('data-same', '');
  });

  await icon.click();
  await away.hover();
  await page.waitForTimeout(400);
  await expect(text).toHaveAttribute('data-same', '');
  await icon.click();
  await expect(text).toHaveCount(0);

  // A quick click, before hover would show it.
  await away.hover();
  await icon.click();
  await expect(text).toBeVisible();
  await page.waitForTimeout(700);
  await expect(text).toBeVisible();
  await away.click();
  await expect(text).toHaveCount(0);

  await icon.click();
  await page.keyboard.press('Escape');
  await expect(text).toHaveCount(0);

  // Another key's explanation replaces it.
  await icon.click();
  await tabContent(page).getByRole('button', { exact: true, name: 'Explain /Contents' }).hover();
  await expect(page.locator('[data-slot="tooltip-content"]')).toHaveText([/^Drawing instructions/]);
});

test('explains a key on keyboard focus, and keeps the explanation for Enter and Space until the next press', async ({ page }) => {
  await openMinimal(page);
  await openFirstPage(page).click();
  const { icon, text } = typeExplanation(page);

  await page.keyboard.press('Tab');
  await icon.focus();
  await expect(text).toBeVisible();
  await expect(icon).toHaveAttribute('aria-expanded', 'true');

  for (const key of ['Enter', 'Space']) {
    await page.keyboard.press(key);
    await expect(text).toBeVisible();
    await page.keyboard.press(key);
    await expect(text).toHaveCount(0);
    await expect(icon).toHaveAttribute('aria-expanded', 'false');
  }

  await page.keyboard.press('Enter');
  await expect(text).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(text).toHaveCount(0);
  await expect(icon).toBeFocused();
});

/**
 * Controls that own less than 44px by 44px or less than their own box, or that lose part of a side of their area to another one.
 * A point has one owner, so no two areas overlap when the list is empty. One call for them all: `tapArea` asks about every pixel,
 * which takes WebKit minutes for the controls of a whole object.
 */
const tapAreaFaults = (controls: Locator) => {
  return controls.evaluateAll((elements, least) => {
    return elements.flatMap((element) => {
      element.scrollIntoView({ behavior: 'instant', block: 'center' });
      const box = element.getBoundingClientRect();
      const owns = (x: number, y: number) => {
        return element.contains(document.elementFromPoint(x, y));
      };

      const pixels = (from: number, to: number, step = 1) => {
        return Array.from({ length: Math.max(0, Math.ceil((to - from) / step)) }, (_pixel, index) => {
          return Math.floor(from) + index * step;
        });
      };

      const columns = pixels(box.left - 40, box.right + 40).filter((x) => {
        return owns(x, box.top + box.height / 2);
      });
      const rows = pixels(box.top - 40, box.bottom + 40).filter((y) => {
        return owns(box.left + box.width / 2, y);
      });
      const [left, right, top, bottom] = [columns[0], columns.at(-1)!, rows[0] + 1, rows.at(-1)! - 1];
      // Just inside each side, clear of a button's round corners. Another area is at least 44px wide, so none fits between two points.
      const sides = [
        ...pixels(left + 9, right - 8, 8).flatMap((x) => {
          return [owns(x, top), owns(x, bottom)];
        }),
        ...pixels(top + 8, bottom - 7, 8).flatMap((y) => {
          // Beside a button's round corners, and above and below it, the area starts inside the button's 1px border.
          const inset = y > box.top + 8 && y < box.bottom - 8 ? 1 : 2;

          return [owns(left + inset, y), owns(right - inset, y)];
        }),
      ];
      const whole =
        columns.length >= Math.max(least, Math.floor(box.width)) &&
        rows.length >= Math.max(least, Math.floor(box.height)) &&
        sides.every(Boolean);
      const name = element.getAttribute('aria-label') ?? element.textContent;

      return whole ? [] : [`${name}: ${columns.length} × ${rows.length}, ${sides.filter(Boolean).length} of ${sides.length} side points`];
    });
  }, TAP_AREA);
};

const expectTapAreas = async (controls: Locator, atLeast: number) => {
  expect(await controls.count()).toBeGreaterThanOrEqual(atLeast);
  expect.soft(await tapAreaFaults(controls)).toEqual([]);
};

for (const width of [320, 390, 820, 1180]) {
  test.describe(`inspector on a touch screen at ${width}px`, () => {
    test.use({ hasTouch: true, viewport: { height: 844, width } });

    test('explains a key after a tap, until the next tap', async ({ page }) => {
      await openMinimal(page);
      await openFirstPage(page).tap();
      const { icon, text } = typeExplanation(page);

      await icon.tap();
      await expect(text).toBeVisible();
      await icon.tap();
      await expect(text).toHaveCount(0);
      await icon.tap();
      await expect(text).toBeVisible();
      await page.getByRole('heading', { name: 'Page 1' }).tap();
      await expect(text).toHaveCount(0);
    });

    test('keeps an array with a reference after a name level with its key', async ({ page }) => {
      const objects: [number, string][] = [
        [1, '<< /Type /Catalog /Pages 2 0 R >>'],
        [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
        [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /ColorSpace [/ICCBased 8 0 R] >>'],
        [8, '<< /N 3 >>'],
      ];

      await page.getByLabel('Open local PDF').setInputFiles({
        buffer: Buffer.from(classicPdf(objects).bytes),
        mimeType: 'application/pdf',
        name: 'colour-space.pdf',
      });
      await openFirstPage(page).tap();
      const top = async (text: string) => {
        return (await tabContent(page).getByText(text, { exact: true }).boundingBox())!.y;
      };

      await expect(tabContent(page).getByText('/ICCBased', { exact: true })).toBeVisible();
      expect(Math.abs((await top('/ICCBased')) - (await top('/ColorSpace')))).toBeLessThan(3);
    });

    test('gives every control of an object a 44px tap area', async ({ page }) => {
      await page.getByLabel('Open local PDF').setInputFiles({
        buffer: Buffer.from(
          pageSizesPdf(
            Array.from({ length: 5 }, () => {
              return [200, 200];
            })
          ).bytes
        ),
        mimeType: 'application/pdf',
        name: 'pages.pdf',
      });
      await openFirstPage(page).tap();
      const inspection = documentInspection(page);
      // A link inside a sentence has no room for an area.
      const controls = tabContent(page).locator(':is(button, summary):not(p *)');

      await expect(inspection.getByRole('tab')).toHaveCount(2);
      await expectTapAreas(inspection.getByRole('tab'), 2);
      await expectTapAreas(inspection.getByRole('button', { name: /^(Save place|Pin to compare|Preview|Copy as Markdown)$/ }), 4);

      if (width <= 900) {
        await expectTapAreas(page.getByRole('navigation', { name: 'Workspace pane' }).getByRole('button'), 3);
      }

      // A page with one reference expanded, then its parent, whose list of references wraps.
      await tabContent(page).locator('summary').first().tap();
      await expect(tabContent(page).getByText('Original-file object')).toBeVisible();
      await expectTapAreas(controls, 12);
      await openReference(page, '2 0').tap();
      await expect(page.getByRole('heading', { name: /2 0\s+obj/ })).toBeVisible();
      await expectTapAreas(controls, 15);
    });
  });
}

for (const { colorScheme, width } of [
  { colorScheme: 'light', width: 390 },
  { colorScheme: 'dark', width: 800 },
] as const) {
  test(`shows the whole focus ring on every content menu link in ${colorScheme} mode at ${width}px`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    await page.setViewportSize({ height: 844, width });
    await page.goto('/guides/decode-pdf-streams');
    const menu = page.getByRole('main').locator('details', { hasText: 'On this site' });

    await menu.locator('summary').focus();
    await page.keyboard.press('Enter');
    await expect(menu.getByRole('link').first()).toBeVisible();
    const links = await menu.getByRole('link').all();

    for (const [index, link] of links.entries()) {
      await tabToNextControl(page);
      await expect(link).toBeFocused();
      await links[index + 1]?.hover();
      await expect
        .poll(
          () => {
            return ringGaps(link);
          },
          `link ${index + 1}`
        )
        .toEqual({ bottom: 0, left: 0, right: 0, top: 0 });
    }
  });
}

test('underlines every link in the text of the public pages', async ({ page }) => {
  test.setTimeout(120000);
  const sitemap = await (await page.request.get('/sitemap.xml')).text();
  const paths = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(([, location]) => {
    return new URL(location).pathname;
  });

  expect(paths.length).toBeGreaterThan(20);
  for (const path of paths) {
    await page.goto(path);
    const links = page.locator('article a:not([class]), p:has-text("trailer") > a');
    const plain = await links.evaluateAll((elements) => {
      return elements
        .filter((element) => {
          return getComputedStyle(element).textDecorationLine !== 'underline';
        })
        .map((element) => {
          return element.textContent;
        });
    });

    expect(plain, path).toEqual([]);
  }
});

for (const { height, width } of [
  { height: 568, width: 320 },
  { height: 844, width: 390 },
  { height: 900, width: 1440 },
]) {
  test(`leads from an article to the button that opens a PDF at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ height, width });

    for (const path of ['/examples/large-pdf', '/guides/find-pdf-attachments']) {
      await page.goto(path);
      const main = page.getByRole('main');

      await expect(main).toContainText('Open your own PDF. It stays on your device and isn’t uploaded.');
      await expect(main.getByRole('link', { name: 'Back to the workspace' })).toHaveCount(0);
      await main.getByRole('link', { exact: true, name: 'Open your own PDF' }).click();
      await expect(page).toHaveURL(/\/$/);
      await expect(page.locator('[data-welcome]')).toBeFocused();
      const open = page.getByRole('button', { name: /^Open a PDF/ }).first();

      await expect(open).toBeInViewport({ ratio: 1 });
      await tabToNextControl(page);
      await expect(open).toBeFocused();
    }
  });
}

test('offers the way back to an open PDF in place of opening one', async ({ page }) => {
  await page.setViewportSize({ height: 844, width: 390 });
  const back = page.getByRole('link', { exact: true, name: 'Back to the workspace' });
  const own = page.getByRole('link', { exact: true, name: 'Open your own PDF' });
  const openStreamsGuide = async () => {
    await page.getByRole('link', { exact: true, name: 'Read and decode PDF streams' }).click();
    await expect(page).toHaveURL(/\/guides\/decode-pdf-streams$/);
  };

  await page.getByRole('navigation', { exact: true, name: 'Project' }).getByRole('link', { name: 'Guide' }).click();
  await openStreamsGuide();
  await expect(own).toBeVisible();
  await expect(back).toHaveCount(0);
  await own.click();
  await openMinimal(page);
  await page.getByRole('link', { exact: true, name: 'User guide' }).click();
  await openStreamsGuide();
  await expect(back).toBeVisible();
  expect((await rowTapArea(back)).down).toBeGreaterThanOrEqual(TAP_AREA);
  await expect(own).toHaveCount(0);
  await page.getByRole('button', { exact: true, name: 'Close PDF' }).click();
  await expect(own).toBeVisible();
  await expect(back).toHaveCount(0);
});

test('ignores ?sample= on About, like the other public pages', async ({ page }) => {
  const samples: string[] = [];

  page.on('request', (request) => {
    if (request.url().includes('/samples/')) {
      samples.push(request.url());
    }
  });

  await page.goto('/about?sample=minimal');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('A closer look at PDF.');
  // The app moves focus here when it starts, which is also when it reads the address.
  await expect(page.locator('[data-reading-page]')).toBeFocused();
  await expect(page).toHaveURL(/\/about\?sample=minimal$/);
  await page.getByRole('link', { exact: true, name: 'Open the inspector →' }).click();
  await expect(page.locator('[data-welcome]')).toBeVisible();
  expect(samples).toEqual([]);
});

test('shows an error and clears the loading state when a sample fails to load', async ({ page }) => {
  await page.route('**/samples/minimal.pdf', (route) => {
    return route.fulfill({ body: '', status: 404 });
  });

  await page.getByRole('button', { name: /^A simple page/ }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'The sample could not be loaded. Try opening a local PDF.' })).toBeVisible();
  await expect(openingView(page)).toHaveCount(0);
  // The URL keeps naming the failed sample so a reload tries it again.
  await expect(page).toHaveURL(/\/\?sample=minimal$/);
  await page.reload();
  await expect(page.getByRole('alert').filter({ hasText: 'The sample could not be loaded. Try opening a local PDF.' })).toBeVisible();
  await expect(page).toHaveURL(/\/\?sample=minimal$/);
  await page.setViewportSize({ height: 844, width: 320 });
  expect((await tapArea(page.getByRole('button', { exact: true, name: 'Dismiss error' }))).side).toBeGreaterThanOrEqual(TAP_AREA);
  await page.unrouteAll({ behavior: 'wait' });
  await openMinimal(page);
});

const SAMPLE_FAILED = 'The sample could not be loaded. Try opening a local PDF.';

const expectFailedSample = async (page: Page, sample: string) => {
  await expect(page.getByRole('alert')).toHaveText(SAMPLE_FAILED);
  await expect(openingView(page)).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`/\\?sample=${sample}$`));
};

for (const { from, open, sample } of [
  {
    from: 'a sample card',
    open: (page: Page) => {
      return page.getByRole('button', { name: /^A simple page/ }).click();
    },
    sample: 'minimal',
  },
  {
    from: 'the invoice button',
    open: (page: Page) => {
      return page.getByRole('button', { name: 'Open invoice example' }).click();
    },
    sample: 'find-text-source',
  },
  {
    from: 'a sample link',
    open: (page: Page) => {
      return page.goto('/?sample=compressed');
    },
    sample: 'compressed',
  },
]) {
  test(`says a sample could not be loaded when the connection fails after opening it from ${from}`, async ({ page }) => {
    await page.route('**/samples/*.pdf', (route) => {
      return route.abort('connectionfailed');
    });

    await open(page);
    await expectFailedSample(page, sample);
  });
}

test('says a sample could not be loaded when the connection drops partway through the file', async ({ page }) => {
  // A route can't fail once it has sent a response, so the page gets one whose body stops after the first bytes.
  await page.evaluate(() => {
    const nativeFetch = window.fetch;

    window.fetch = (...args) => {
      if (!String(args[0]).endsWith('/samples/minimal.pdf')) {
        return nativeFetch(...args);
      }

      let sent = false;
      const body = new ReadableStream<Uint8Array>({
        pull: (controller) => {
          if (sent) {
            controller.error(new TypeError('The connection was lost.'));
          } else {
            sent = true;
            controller.enqueue(new TextEncoder().encode('%PDF-1.7\n'));
          }
        },
      });

      return Promise.resolve(new Response(body, { headers: { 'Content-Type': 'application/pdf' } }));
    };
  });

  await page.getByRole('button', { name: /^A simple page/ }).click();
  await expectFailedSample(page, 'minimal');
});

for (const { action, act, settled } of [
  {
    act: (page: Page) => {
      return page.getByRole('button', { exact: true, name: 'Cancel' }).click();
    },
    action: 'cancelling it',
    settled: (page: Page) => {
      return expect(page.getByRole('heading', { name: 'See how a PDF is built' })).toBeVisible();
    },
  },
  {
    act: (page: Page) => {
      return upload(page, 'resources.pdf');
    },
    action: 'choosing another file',
    settled: (page: Page) => {
      return expect(page.locator('[data-filename]')).toContainText('resources.pdf');
    },
  },
]) {
  test(`shows no error when a sample download fails after ${action}`, async ({ page }) => {
    let fail!: () => void;
    const failed = new Promise<void>((done) => {
      fail = done;
    });

    await page.route('**/samples/minimal.pdf', async (route) => {
      await failed;
      await route.abort('connectionfailed');
    });

    await page.getByRole('button', { name: /^A simple page/ }).click();
    await expect(openingView(page)).toBeVisible();

    const requestFailed = page.waitForEvent('requestfailed');

    await act(page);
    await settled(page);
    fail();
    await requestFailed;

    // Two frames give the page time to handle the failure and show an error, if it were going to.
    await page.evaluate(() => {
      return new Promise((done) => {
        requestAnimationFrame(() => {
          requestAnimationFrame(done);
        });
      });
    });

    await expect(page.getByRole('alert')).toHaveCount(0);
    await settled(page);
  });
}

test('keeps the parser message when a downloaded sample is not a PDF', async ({ page }) => {
  await page.route('**/samples/minimal.pdf', (route) => {
    return route.fulfill({ body: 'not a PDF', contentType: 'application/pdf' });
  });

  await page.getByRole('button', { name: /^A simple page/ }).click();
  await expect(page.getByRole('alert')).toContainText('This file doesn’t look like a PDF. It has no %PDF header and no objects.');
});

/**
 * Records text added to the page's live regions from now on, and live regions added with text already in them. The returned
 * function counts the announcements that contain some text. It shows what a screen reader is given, not what one reads out.
 */
const recordAnnouncements = async (page: Page) => {
  await page.evaluate(() => {
    const live = '[role="status"], [role="alert"], [aria-live]:not([aria-live="off"])';
    const target = window as typeof window & { announcements: string[] };

    target.announcements = [];

    /** The live region that gained text, if any, and those that were added. */
    const changedRegions = ({ addedNodes, target: node, type }: MutationRecord) => {
      const added = [...addedNodes].filter((item) => {
        return item instanceof Element;
      });
      const inserted = added.flatMap((element) => {
        return [element, ...element.querySelectorAll('*')].filter((item) => {
          return item.matches(live);
        });
      });
      const element = node instanceof Element ? node : node.parentElement;
      const around = type === 'characterData' || addedNodes.length ? element?.closest(live) : null;

      return around ? [around, ...inserted] : inserted;
    };

    new MutationObserver((mutations) => {
      const texts = [...new Set(mutations.flatMap(changedRegions))].map((region) => {
        return region.isConnected ? region.textContent : '';
      });

      target.announcements.push(...texts.filter(Boolean));
    }).observe(document.body, { characterData: true, childList: true, subtree: true });
  });

  return (text: string) => {
    return page.evaluate((expected) => {
      return (window as typeof window & { announcements: string[] }).announcements.filter((announcement) => {
        return announcement.includes(expected);
      }).length;
    }, text);
  };
};

const PHONE_PANES = ['Explorer', 'Inspector', 'Original bytes'];

const showPhonePane = (page: Page, pane: string) => {
  return page.getByRole('navigation', { name: 'Workspace pane' }).getByRole('button', { exact: true, name: pane }).click();
};

for (const { pane, width } of [
  { pane: null, width: 1440 },
  ...PHONE_PANES.map((name) => {
    return { pane: name, width: 900 };
  }),
  ...PHONE_PANES.map((name) => {
    return { pane: name, width: 390 };
  }),
]) {
  test(`announces once that a PDF is opening ${pane ? `while ${pane} is showing` : 'in the wide layout'} at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ height: 844, width });
    await openMinimal(page);

    if (pane) {
      await showPhonePane(page, pane);
    }

    const announced = await recordAnnouncements(page);
    const cancel = page.getByRole('button', { exact: true, name: 'Cancel' });

    await holdParser(page);
    await page.getByLabel('Open local PDF').setInputFiles(samplePath('resources.pdf'));
    await expect(cancel).toBeVisible();
    expect(await announced('Opening PDF')).toBe(1);

    if (pane) {
      for (const other of [...PHONE_PANES, pane]) {
        await showPhonePane(page, other);
      }
    }

    await releaseParser(page);
    await expect(cancel).toHaveCount(0);
    expect(await announced('Opening PDF')).toBe(1);
  });
}

test('announces a sample once while it downloads and is read', async ({ page }) => {
  const announced = await recordAnnouncements(page);

  await openMinimal(page);
  expect(await announced('Opening PDF')).toBe(1);
});

test('announces a PDF opened while another is still opening', async ({ page }) => {
  await openMinimal(page);
  const announced = await recordAnnouncements(page);

  await holdParser(page);

  for (const [index, name] of ['resources.pdf', 'compressed.pdf'].entries()) {
    await page.getByLabel('Open local PDF').setInputFiles(samplePath(name));
    await expect(page.locator('[data-filename]')).toContainText(name);
    expect(await announced('Opening PDF')).toBe(index + 1);
  }
});

test('announces an opening error once while moving between the workspace and public pages', async ({ page }) => {
  const announced = await recordAnnouncements(page);
  const dismiss = page.getByRole('button', { exact: true, name: 'Dismiss error' });

  await page.getByLabel('Open local PDF').setInputFiles(notPdf);
  await expect(documentToolbar(page)).toContainText('doesn’t look like a PDF');
  expect(await announced('doesn’t look like a PDF')).toBe(1);

  for (const { name, path } of [
    { name: 'Limitations', path: '/limitations' },
    { name: 'User guide', path: '/guide' },
  ]) {
    await page.getByRole('link', { exact: true, name }).first().click();
    await expect(page).toHaveURL(new RegExp(`${path}$`));
    await expect(dismiss).toBeVisible();
    await page.goBack();
    await expect(documentToolbar(page)).toContainText('doesn’t look like a PDF');
  }

  expect(await announced('doesn’t look like a PDF')).toBe(1);
  expect(await announced('Opening PDF')).toBe(1);
});

for (const { error, file, shownIn } of [
  { error: 'That file is empty.', file: { ...notPdf, buffer: Buffer.alloc(0) }, shownIn: 'on the home page' },
  { error: 'doesn’t look like a PDF', file: notPdf, shownIn: 'in the workspace' },
]) {
  test(`announces a new error with the same text as the last ${shownIn}`, async ({ page }) => {
    const announced = await recordAnnouncements(page);

    for (const count of [1, 2]) {
      await page.getByLabel('Open local PDF').setInputFiles(file);
      await expect
        .poll(() => {
          return announced(error);
        })
        .toBe(count);
      await expect(page.getByRole('alert')).toContainText(error);
    }
  });
}

const homePage = (page: Page) => {
  return page.locator('[data-welcome]');
};

const documentInspection = (page: Page) => {
  return page.getByRole('main', { exact: true, name: 'Document inspection' });
};

const documentToolbar = (page: Page) => {
  return page.getByRole('group', { exact: true, name: 'Document toolbar' });
};

/** Goes to the guide and back in place, so the browser's Back button leads from the home page to the guide. */
const visitGuide = async (page: Page) => {
  await page.getByRole('link', { exact: true, name: 'User guide' }).click();
  await expect(page).toHaveURL(/\/guide$/);
  await page
    .getByRole('banner')
    .getByRole('link', { name: /PDF Internals/ })
    .click();
  await expect(homePage(page)).toBeVisible();
};

const expectGuideOnly = async (page: Page) => {
  await expect(page).toHaveURL(/\/guide$/);
  await expect(page.locator('[data-reading-page]')).toBeFocused();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^(Close PDF|Cancel opening PDF)$/ })).toHaveCount(0);
};

/** The home page with nothing open or opening, at an address that names no sample. */
const expectEmptyHome = async (page: Page) => {
  await expect(homePage(page)).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(page).toHaveURL(/\/$/);
};

for (const outcome of ['fails', 'finishes']) {
  test(`stops opening a sample whose download ${outcome} after going back to the guide`, async ({ page }) => {
    let settle!: () => void;
    const held = new Promise<void>((done) => {
      settle = done;
    });

    await page.route('**/samples/minimal.pdf', async (route) => {
      await held;
      await (outcome === 'fails' ? route.abort('connectionfailed') : route.continue());
    });

    await visitGuide(page);

    // Leaving may end the request itself, so this starts listening before then.
    const ended = new Promise<void>((done) => {
      const listener = (request: Request) => {
        if (request.url().endsWith('/samples/minimal.pdf')) {
          done();
        }
      };

      page.on('requestfailed', listener);
      page.on('requestfinished', listener);
    });

    await page.getByRole('button', { name: /^A simple page/ }).click();
    await expect(openingView(page)).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(/\/guide$/);
    settle();
    await ended;
    await page.unrouteAll({ behavior: 'wait' });
    await expectGuideOnly(page);

    // Forward returns to the entry the sample was opened from, and Back twice to the first home page.
    await page.goForward();
    await expectEmptyHome(page);
    await page.goBack();
    await page.goBack();
    await expectEmptyHome(page);
    await openMinimal(page);
  });
}

for (const { file, opens } of [
  { file: 'a sample', opens: false },
  { file: 'a local file', opens: true },
]) {
  test(`${opens ? 'keeps' : 'stops'} opening ${file} when the guide is opened while it is parsed`, async ({ page }) => {
    await holdParser(page);
    await (opens
      ? page.getByLabel('Open local PDF').setInputFiles(samplePath('minimal.pdf'))
      : page.getByRole('button', { name: /^A simple page/ }).click());
    await expect(page.locator('[data-filename]')).toContainText('minimal.pdf');
    await page.getByRole('link', { exact: true, name: 'User guide' }).click();
    await expect(page).toHaveURL(/\/guide$/);
    await releaseParser(page);

    if (opens) {
      await expect(page.getByRole('button', { exact: true, name: 'Close PDF' })).toBeVisible();
      await page.goBack();
      await expect(page.getByRole('contentinfo')).toContainText('5 objects indexed');
    } else {
      await expectGuideOnly(page);
      await page.goBack();
      await expectEmptyHome(page);
    }
  });
}

/** Presses a button from the keyboard, because clicking one in WebKit on macOS doesn't focus it. */
const pressButton = async (button: Locator) => {
  await button.focus();
  await button.press('Enter');
};

const chooseFile = async (button: Locator, file: Parameters<FileChooser['setFiles']>[0]) => {
  const chooser = button.page().waitForEvent('filechooser');

  await pressButton(button);
  await (await chooser).setFiles(file);
};

for (const width of [1440, 390]) {
  test.describe(`keyboard focus after opening a PDF from the home page at ${width}px`, () => {
    test.use({ viewport: { height: 900, width } });

    test('moves to the toolbar when a sample opens, and back there when Cancel goes away', async ({ page }) => {
      let release!: () => void;
      const pending = new Promise<void>((done) => {
        release = done;
      });

      await page.route('**/samples/minimal.pdf', async (route) => {
        await pending;
        await route.continue();
      });

      await pressButton(page.getByRole('button', { name: /^A simple page/ }));
      await expect(documentToolbar(page)).toBeFocused();
      await tabToNextControl(page);
      await expect(page.getByRole('button', { exact: true, name: 'Cancel' })).toBeFocused();
      release();
      await expect(page.getByRole('heading', { name: 'Document overview' })).toBeVisible();
      await expect(documentToolbar(page)).toBeFocused();
    });

    test('stays on the toolbar while a local file opens', async ({ page }) => {
      await holdParser(page);
      await chooseFile(page.getByRole('button', { exact: true, name: 'Open a PDF' }).first(), samplePath('minimal.pdf'));
      await expect(page.locator('[data-filename]')).toContainText('minimal.pdf');
      await expect(documentToolbar(page)).toBeFocused();
      await releaseParser(page);
      await expect(page.getByRole('heading', { name: 'Document overview' })).toBeVisible();
      await expect(documentToolbar(page)).toBeFocused();
    });

    test('is one Tab from the error when a local file is not a PDF', async ({ page }) => {
      await chooseFile(page.getByRole('button', { exact: true, name: 'Open a PDF' }).first(), notPdf);
      await expect(page.getByRole('alert')).toContainText('doesn’t look like a PDF');
      await expect(documentToolbar(page)).toBeFocused();
      await tabToNextControl(page);
      await expect(page.getByRole('button', { exact: true, name: 'Dismiss error' })).toBeFocused();
    });

    test('returns to the home page when a sample fails to download or is cancelled', async ({ page }) => {
      await page.route('**/samples/minimal.pdf', (route) => {
        return route.abort('connectionfailed');
      });

      await pressButton(page.getByRole('button', { name: /^A simple page/ }));
      await expectFailedSample(page, 'minimal');
      await expect(homePage(page)).toBeFocused();

      // Never answered, so the sample is still downloading when it's cancelled.
      await page.route('**/samples/minimal.pdf', () => {
        return undefined;
      });

      await pressButton(page.getByRole('button', { name: /^A simple page/ }));
      await pressButton(page.getByRole('button', { exact: true, name: 'Cancel' }));
      await expect(homePage(page)).toBeFocused();
    });

    test(`${width > 900 ? 'stays on the header button that opened' : 'moves to the toolbar when the header button opens'} a local file`, async ({
      page,
    }) => {
      await chooseFile(page.getByRole('button', { exact: true, name: 'Open PDF' }), samplePath('minimal.pdf'));
      await expect(page.getByRole('heading', { name: 'Document overview' })).toBeVisible();
      // A phone's header has no Open button while a file is open.
      await expect(width > 900 ? page.getByRole('button', { exact: true, name: 'Open PDF' }) : documentToolbar(page)).toBeFocused();
    });
  });
}

const emptyPdf = { ...notPdf, buffer: Buffer.alloc(0), name: 'empty.pdf' };

/** Gives the app a file of this size that starts like a PDF, or with this text, dropped on the window or as if the picker returned it. */
const giveFile = (page: Page, content: number | string, how: 'drop' | 'picker', name = 'next.pdf') => {
  return page.evaluate(
    ({ dropped, filename, given }) => {
      const dataTransfer = new DataTransfer();
      const data = typeof given === 'string' ? given : new Uint8Array(given);

      if (typeof data !== 'string' && data.length) {
        data.set([0x25, 0x50, 0x44, 0x46]);
      }

      dataTransfer.items.add(new File([data], filename, { type: 'application/pdf' }));

      if (dropped) {
        document.querySelector('main')!.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }));
      } else {
        const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;

        input.files = dataTransfer.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
      }
    },
    { dropped: how === 'drop', filename: name, given: content }
  );
};

/** Makes the check of a chosen file wait until `settleReads`, then pass, or fail as it does for a folder or a file that has moved. */
const holdFileChecks = (page: Page, outcome: 'fail' | 'pass' = 'fail') => {
  return page.evaluate((result) => {
    const { arrayBuffer: read, slice } = Blob.prototype;
    const starts = new WeakSet<Blob>();

    // Only the check reads part of a file.
    Blob.prototype.slice = function (this: Blob, ...range: Parameters<Blob['slice']>) {
      const start = slice.apply(this, range);

      starts.add(start);

      return start;
    };

    Blob.prototype.arrayBuffer = function (this: Blob) {
      if (!starts.has(this)) {
        return read.call(this);
      }

      return new Promise((done, reject) => {
        window.addEventListener(
          'settle-reads',
          () => {
            if (result === 'pass') {
              done(read.call(this));
            } else {
              reject(new DOMException('The file could not be read.', 'NotReadableError'));
            }
          },
          { once: true }
        );
      });
    };
  }, outcome);
};

const settleReads = (page: Page) => {
  return page.evaluate(() => {
    window.dispatchEvent(new Event('settle-reads'));
  });
};

/** Leaves an object, a pin and a search open, and returns a check that all of it is still there, on the same elements. */
const leavePlace = async (page: Page) => {
  const inspection = documentInspection(page);
  const search = documentToolbar(page).getByRole('textbox', { name: 'Search document' });
  const results = page.getByRole('button', { exact: true, name: 'Show search results' });

  // A search opens its first match, so it runs before the rest.
  await search.fill('Type');
  await search.press('Enter');
  await expect(results).toBeVisible();
  await page.keyboard.press('Escape');

  await page.getByRole('button', { exact: true, name: 'Back' }).click();
  await openFirstPage(page).click();
  await inspection.getByRole('button', { exact: true, name: 'Pin to compare' }).click();
  await inspection.getByRole('button', { exact: true, name: '4 0 R' }).first().click();
  await expect(inspection.getByRole('heading', { level: 1 })).toContainText('4 0 obj');
  const found = await results.innerText();
  const pinned = inspection.getByRole('region', { exact: true, name: 'Object comparison' });

  await expect(pinned).toContainText('3 0 obj');

  await page.locator('[data-workspace]').evaluate((workspace) => {
    workspace.setAttribute('data-kept', '');
  });

  return async () => {
    await expect(page.locator('[data-workspace][data-kept]')).toBeVisible();
    await expect(page.locator('[data-filename]')).toContainText('minimal.pdf');
    await expect(inspection.getByRole('heading', { level: 1 })).toContainText('4 0 obj');
    await expect(pinned).toContainText('3 0 obj');
    await expect(search).toHaveValue('Type');
    await expect(results).toHaveText(found, { useInnerText: true });
    await expect(page.getByRole('button', { exact: true, name: 'Back' })).toBeEnabled();
  };
};

const TOO_LARGE = 64 * 1024 * 1024 + 1;

/** How much of a message the toolbar cuts off. */
const hiddenHeight = (message: Locator) => {
  return message.evaluate((element) => {
    return element.scrollHeight - element.clientHeight;
  });
};

test('says how big a file over the limit is when no PDF is open', async ({ page }) => {
  await page.getByRole('link', { exact: true, name: 'User guide' }).click();
  await expect(page).toHaveURL(/\/guide$/);
  await giveFile(page, TOO_LARGE + 1024 * 1024, 'drop');
  await expect(page.getByRole('alert')).toHaveText('This file is 65.0 MiB, and the limit is 64 MiB. Export a few pages and open those.');
  await expect(page.getByRole('button', { exact: true, name: 'Dismiss error' })).toBeVisible();
  await expect(page).toHaveURL(/\/guide$/);
});

for (const width of [1440, 390]) {
  for (const how of ['picker', 'drop'] as const) {
    test(`keeps the place, pin and search when the next file from a ${how} can't be opened at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ height: 844, width });
      await openMinimal(page);

      const expectPlace = await leavePlace(page);
      const panes = await page.locator('[data-workspace]').boundingBox();

      for (const [size, error] of [
        [0, 'That file is empty.'],
        [TOO_LARGE, 'This file is just over the 64 MiB limit. Export a few pages and open those.'],
        [TOO_LARGE + 1024 * 1024, 'This file is 65.0 MiB, and the limit is 64 MiB. Export a few pages and open those.'],
      ] as const) {
        await giveFile(page, size, how);
        await expect(documentToolbar(page)).toContainText(error);
        expect(await hiddenHeight(documentToolbar(page).locator('[title]', { hasText: error }))).toBe(0);
        await expect(page.getByRole('alert')).toContainText(error);
        await expectPlace();
        expect(await page.locator('[data-workspace]').boundingBox()).toEqual(panes);
      }

      await holdFileChecks(page);
      await giveFile(page, 5000, how);
      await expect(documentToolbar(page)).toContainText('Opening PDF…');
      await expect(page.getByRole('alert')).toHaveCount(0);
      await expectPlace();
      await settleReads(page);
      await expect(documentToolbar(page)).toContainText("That file can't be read.");
      await expectPlace();

      await page.getByRole('button', { exact: true, name: 'Dismiss error' }).click();
      await expect(page.getByRole('navigation', { name: 'Exploration trail' })).toContainText('4 0');
      await expectPlace();
    });
  }
}

const NOT_OPENED = 'That file doesn’t look like a PDF, so it wasn’t opened';

for (const width of [1440, 390]) {
  for (const how of ['picker', 'drop'] as const) {
    test(`keeps the open PDF when the next file from a ${how} has no PDF in it at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ height: 844, width });
      await openMinimal(page);

      const expectPlace = await leavePlace(page);
      const panes = await page.locator('[data-workspace]').boundingBox();
      const announced = await recordAnnouncements(page);

      for (const [index, text] of ['Watch the trailer first', '1767199321 48213 node: server listening on port 3000'].entries()) {
        await giveFile(page, text, how, `notes-${index}.pdf`);
        await expect(documentToolbar(page)).toContainText(NOT_OPENED);
        await expect(documentToolbar(page)).toContainText(`notes-${index}.pdf`);
        expect(await announced(`notes-${index}.pdf`)).toBe(1);
        await expectPlace();
        expect(await page.locator('[data-workspace]').boundingBox()).toEqual(panes);
      }

      await page.getByRole('button', { exact: true, name: 'Dismiss error' }).click();
      await expect(page.getByRole('alert')).toHaveCount(0);
      await expect(page.getByRole('navigation', { name: 'Exploration trail' })).toContainText('4 0');
      await expectPlace();
    });
  }
}

test('keeps the previewed page, its zoom and the saved places when a file dropped on the preview has no PDF in it', async ({ page }) => {
  await cacheEngineAssets(page);
  await page.goto('/?sample=page-rotation');
  await page.getByRole('button', { exact: true, name: 'First page' }).click();
  await page.getByRole('button', { exact: true, name: 'Save place' }).first().click();
  await page.getByRole('button', { exact: true, name: 'Preview' }).click();
  await page.getByRole('button', { exact: true, name: 'Next preview page' }).click();
  await page.getByRole('button', { exact: true, name: 'Zoom in preview' }).click();
  const shown = page.getByRole('img', { exact: true, name: 'page-rotation.pdf, page 2' });
  const sections = page.getByRole('navigation', { name: 'Document sections' });
  const before = await sections.innerText();

  await shown.evaluate((image) => {
    const dataTransfer = new DataTransfer();

    dataTransfer.items.add(new File(['Meeting notes'], 'notes.pdf'));
    image.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }));
  });

  await expect(documentToolbar(page)).toContainText(NOT_OPENED);
  await expect(shown).toBeVisible();
  await expect(documentInspection(page)).toContainText('125%');
  await expect(page).toHaveURL(/\?sample=page-rotation$/);
  expect(await sections.innerText()).toBe(before);
});

for (const { name, shows } of [
  { name: `${'a-very-long-name-'.repeat(20)}.pdf`, shows: '“\u2068a-very-long' },
  { name: '', shows: 'wasn’t opened.' },
  { name: 'תפריט.pdf', shows: '“\u2068תפריט.pdf\u2069”' },
  { name: 'invoice\u202Efdp.exe\n', shows: 'invoice⟨U+202E⟩fdp.exe⟨U+000A⟩' },
]) {
  test(`shows why a file named ${JSON.stringify(name.slice(0, 20))} wasn't opened at 390px`, async ({ page }) => {
    await page.setViewportSize({ height: 844, width: 390 });
    await openMinimal(page);
    const toolbar = documentToolbar(page);
    const { height } = (await toolbar.boundingBox())!;

    await giveFile(page, 'Meeting notes', 'picker', name);
    await expect(page.getByRole('alert')).toContainText(NOT_OPENED);
    await expect(page.getByRole('alert')).toContainText(shows);
    expect((await toolbar.boundingBox())!.height).toBe(height);

    // The reason is in view, whatever the name does to the lines after it.
    const hidden = await toolbar.locator('[title]', { hasText: NOT_OPENED }).evaluate((element, length) => {
      const range = document.createRange();

      range.setStart(element.firstChild!, 0);
      range.setEnd(element.firstChild!, length);

      return range.getBoundingClientRect().bottom - element.getBoundingClientRect().bottom;
    }, NOT_OPENED.length);

    expect(hidden).toBeLessThanOrEqual(1);
  });
}

for (const [kind, bytes] of [
  [
    'has lost its start and its end',
    async () => {
      const file = await readFile(samplePath('minimal.pdf'));

      return file.subarray(Math.floor(file.length * 0.6), Math.floor(file.length * 0.9));
    },
  ],
  [
    'has lost its header',
    async () => {
      return (await readFile(samplePath('resources.pdf'))).subarray(9);
    },
  ],
  [
    'is cut off',
    async () => {
      return (await readFile(samplePath('resources.pdf'))).subarray(0, 700);
    },
  ],
  [
    'is locked',
    () => {
      return readFile(resolve('tests/fixtures/encryption/AES-256-password.pdf'));
    },
  ],
  [
    'has only a header',
    async () => {
      return emptyStructure.buffer;
    },
  ],
] as const) {
  test(`replaces the open PDF with one that ${kind}`, async ({ page }) => {
    await openMinimal(page);
    await page
      .getByLabel('Open local PDF')
      .setInputFiles({ buffer: Buffer.from(await bytes()), mimeType: 'application/pdf', name: 'damaged.pdf' });
    await expect(page.locator('[data-filename]')).toContainText('damaged.pdf');
    await expect(documentInspection(page)).toHaveAttribute('aria-busy', 'false');
    await expect(documentToolbar(page)).not.toContainText(NOT_OPENED);
  });
}

test('replaces a file that is not a PDF with another, as there is no open PDF to keep', async ({ page }) => {
  for (const name of ['first.pdf', 'second.pdf']) {
    await page.getByLabel('Open local PDF').setInputFiles({ ...notPdf, name });
    await expect(page.locator('[data-filename]')).toContainText(name);
    await expect(page.getByRole('region', { name: 'Why structure is unavailable' })).toBeVisible();
  }
});

test('opens the PDF chosen while a file that is not one is being checked, and stops the check', async ({ page }) => {
  await openMinimal(page);
  await holdParser(page);
  await page.getByLabel('Open local PDF').setInputFiles(notPdf);
  await expect(documentToolbar(page)).toContainText('Opening PDF…');
  await page.getByLabel('Open local PDF').setInputFiles(samplePath('resources.pdf'));
  await expect(page.locator('[data-filename]')).toContainText('resources.pdf');
  await releaseParser(page);
  await expect(page.getByRole('contentinfo')).toContainText('10 objects indexed');
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('finishes opening a PDF when a file that is not one is chosen meanwhile', async ({ page }) => {
  await openMinimal(page);
  await holdParser(page);
  await page.getByLabel('Open local PDF').setInputFiles(samplePath('resources.pdf'));
  await expect(page.locator('[data-filename]')).toContainText('resources.pdf');
  await expect(page.locator('[data-filename]')).not.toContainText(' 0 B');
  await page.getByLabel('Open local PDF').setInputFiles(notPdf);
  await releaseParser(page);
  await expect(page.getByRole('contentinfo')).toContainText('10 objects indexed');
  await expect(documentToolbar(page)).toContainText(NOT_OPENED);
  await expect(page.locator('[data-filename]')).toContainText('resources.pdf');
});

test('keeps the open PDF when the parser is cancelled partway through the check, or no file is chosen', async ({ page }) => {
  await openMinimal(page);
  const expectPlace = await leavePlace(page);

  await holdParser(page);
  await giveFile(page, 'Meeting notes', 'picker');
  await pressButton(page.getByRole('button', { exact: true, name: 'Cancel' }));
  await releaseParser(page);
  await expect(page.getByRole('navigation', { name: 'Exploration trail' })).toContainText('4 0');
  await chooseFile(page.getByRole('button', { exact: true, name: 'Open PDF' }), []);
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expectPlace();
});

test('ends the parser that checked a file, whether the check finishes or is cancelled', async ({ page }) => {
  await openMinimal(page);

  await page.evaluate(() => {
    const watched = Object.assign(window, { checks: { ended: 0, started: 0 } });
    const { postMessage, terminate } = Worker.prototype;
    const checking = new Set<Worker>();

    Worker.prototype.postMessage = function (this: Worker, ...args: Parameters<Worker['postMessage']>) {
      if (args[0]?.type === 'open') {
        checking.add(this);
        watched.checks.started += 1;
      }

      // The second file's check never gets an answer, so only Cancel can end it.
      if (args[0]?.filename !== 'held.pdf') {
        postMessage.apply(this, args);
      }
    };

    Worker.prototype.terminate = function (this: Worker) {
      watched.checks.ended += checking.delete(this) ? 1 : 0;
      terminate.call(this);
    };
  });

  const checks = () => {
    return page.evaluate(() => {
      return (window as typeof window & { checks: { ended: number; started: number } }).checks;
    });
  };

  await giveFile(page, 'Meeting notes', 'picker');
  await expect(documentToolbar(page)).toContainText(NOT_OPENED);
  expect(await checks()).toEqual({ ended: 1, started: 1 });

  await giveFile(page, 'Meeting notes', 'picker', 'held.pdf');
  await expect.poll(checks).toEqual({ ended: 1, started: 2 });
  await pressButton(page.getByRole('button', { exact: true, name: 'Cancel' }));
  await expect.poll(checks).toEqual({ ended: 2, started: 2 });
});

test('does not get stuck when the browser cannot start a parser for the check', async ({ page }) => {
  await openMinimal(page);

  await page.evaluate(() => {
    window.Worker = new Proxy(window.Worker, {
      construct() {
        throw new Error('No more workers');
      },
    });
  });

  await page.getByLabel('Open local PDF').setInputFiles(notPdf);
  await expect(page.getByRole('alert')).toContainText('PDF parser worker failed.');
  await expect(page.getByRole('button', { exact: true, name: 'Cancel' })).toHaveCount(0);
});

test('keeps the open PDF when the check of the next file is cancelled', async ({ page }) => {
  await openMinimal(page);
  const expectPlace = await leavePlace(page);

  await holdFileChecks(page);
  await giveFile(page, 5000, 'picker');
  await pressButton(page.getByRole('button', { exact: true, name: 'Cancel' }));
  await expect(documentToolbar(page)).toBeFocused();
  await settleReads(page);
  await expect(page.getByRole('navigation', { name: 'Exploration trail' })).toContainText('4 0');
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expectPlace();
});

test('opens the file chosen last when an earlier one is still being checked', async ({ page }) => {
  await openMinimal(page);
  await holdFileChecks(page);
  await giveFile(page, 5000, 'picker');
  await expect(documentToolbar(page)).toContainText('Opening PDF…');
  await page.getByLabel('Open local PDF').setInputFiles(emptyPdf);
  await expect(documentToolbar(page)).toContainText('That file is empty.');
  await settleReads(page);
  await expect(documentToolbar(page)).toContainText('That file is empty.');
  await expect(page.locator('[data-filename]')).toContainText('minimal.pdf');
});

test('clears the error of a rejected file when the next one opens', async ({ page }) => {
  await openMinimal(page);
  await page.getByLabel('Open local PDF').setInputFiles(emptyPdf);
  await expect(documentToolbar(page)).toContainText('That file is empty.');
  await upload(page, 'resources.pdf');
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(documentToolbar(page)).not.toContainText('That file is empty.');
});

test('keeps the page, the sample address and the open PDF when a file is rejected on a public page', async ({ page }) => {
  await page.goto('/?sample=minimal');
  await expect(page.getByRole('contentinfo')).toContainText('5 objects indexed');
  await page.getByLabel('Open local PDF').setInputFiles(emptyPdf);
  await expect(documentToolbar(page)).toContainText('That file is empty.');
  await expect(page).toHaveURL(/\/\?sample=minimal$/);
  await page.getByRole('link', { exact: true, name: 'User guide' }).click();
  await page.getByLabel('Open local PDF').setInputFiles(emptyPdf);
  await expect(page.getByRole('button', { exact: true, name: 'Dismiss error' })).toBeVisible();
  await expect(page).toHaveURL(/\/guide$/);
  await page.goBack();
  await expect(documentToolbar(page)).toContainText('That file is empty.');
  await expect(page.getByRole('contentinfo')).toContainText('5 objects indexed');
});

for (const width of [1440, 390]) {
  test(`moves focus to the toolbar while a second PDF opens and removes the button that had it at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ height: 844, width });
    await openMinimal(page);
    await holdParser(page);

    if (width > 900) {
      await openFirstPage(page).focus();
      await giveFile(page, 5000, 'drop');
    } else {
      await chooseFile(page.getByRole('button', { exact: true, name: 'Open another PDF' }), samplePath('resources.pdf'));
    }

    await expect(page.getByRole('button', { exact: true, name: 'Cancel opening PDF' })).toBeVisible();
    await expect(documentToolbar(page)).toBeFocused();
    await tabToNextControl(page);
    await expect(page.getByRole('button', { exact: true, name: 'Cancel' })).toBeFocused();
  });
}

test('leaves a public page to show that a local file is opening', async ({ page }) => {
  await openMinimal(page);
  await page.getByRole('link', { exact: true, name: 'User guide' }).click();
  await expect(page).toHaveURL(/\/guide$/);
  await holdFileChecks(page);
  await giveFile(page, 5000, 'picker');
  await expect(documentToolbar(page)).toContainText('Opening PDF…');
  await settleReads(page);
  await expect(documentToolbar(page)).toContainText("That file can't be read.");
  await expect(page.locator('[data-filename]')).toContainText('minimal.pdf');
});

test('stops naming a sample in the address when a local file replaces it from behind a public page', async ({ page }) => {
  await page.goto('/?sample=minimal');
  await expect(page.getByRole('contentinfo')).toContainText('5 objects indexed');
  await holdFileChecks(page, 'pass');
  await page.getByLabel('Open local PDF').setInputFiles(samplePath('resources.pdf'));
  await expect(documentToolbar(page)).toContainText('Opening PDF…');
  await page.getByRole('link', { exact: true, name: 'User guide' }).click();
  await expect(page).toHaveURL(/\/guide$/);
  await settleReads(page);
  await page.goBack();
  await expect(page.locator('[data-filename]')).toContainText('resources.pdf');
  await expect(page).toHaveURL(/\/$/);
});

test('keeps a long filename and its size on one line beside Open and Close at 901px', async ({ page }) => {
  await page.setViewportSize({ height: 844, width: 901 });
  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: await readFile(samplePath('minimal.pdf')),
    mimeType: 'application/pdf',
    name: 'a-very-long-document-filename-for-header-layout-testing-that-goes-on-and-on.pdf',
  });
  await expect(page.getByRole('contentinfo')).toContainText('5 objects indexed');
  const filename = page.locator('[data-filename]');
  const actions = await page.locator('[data-header-actions]').boundingBox();
  const fileSize = await filename.getByText('605 B').boundingBox();
  const icon = await filename.locator('svg').boundingBox();

  expect(icon!.width).toBe(14);
  expect(fileSize!.height).toBeLessThan(20);
  expect(fileSize!.x + fileSize!.width).toBeLessThanOrEqual(actions!.x);
  await expect(page.getByRole('button', { exact: true, name: 'Open PDF' })).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole('button', { exact: true, name: 'Close PDF' })).toBeInViewport({ ratio: 1 });
});

test('keeps focus on the header button that chose a rejected file', async ({ page }) => {
  await openMinimal(page);
  const open = page.getByRole('button', { exact: true, name: 'Open PDF' });

  await chooseFile(open, emptyPdf);
  await expect(documentToolbar(page)).toContainText('That file is empty.');
  await expect(open).toBeFocused();
});

test('opens another PDF from Overview on a phone', async ({ page }) => {
  await page.setViewportSize({ height: 844, width: 390 });
  await openMinimal(page);
  await expect(page.getByRole('button', { exact: true, name: 'Open PDF' })).toHaveCount(0);
  const another = documentInspection(page).getByRole('button', { exact: true, name: 'Open another PDF' });

  await centre(another);
  expect((await tapArea(another)).side).toBeGreaterThanOrEqual(TAP_AREA);
  await chooseFile(another, emptyPdf);
  await expect(documentToolbar(page)).toContainText('That file is empty.');
  await expect(another).toBeFocused();
  await chooseFile(another, samplePath('resources.pdf'));
  await expect(page.locator('[data-filename]')).toContainText('resources.pdf');
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('moves focus to the toolbar when an error replaces the trail step that had it', async ({ page }) => {
  await openMinimal(page);
  await leavePlace(page);
  const step = page.getByRole('navigation', { name: 'Exploration trail' }).getByRole('button').first();

  await step.focus();
  const chooser = page.waitForEvent('filechooser');

  await page.keyboard.press('ControlOrMeta+o');
  await (await chooser).setFiles(emptyPdf);
  await expect(documentToolbar(page)).toContainText('That file is empty.');
  await expect(documentToolbar(page)).toBeFocused();
});

test('runs the letter shortcuts with Caps Lock on, and changes nothing with Shift', async ({ page }) => {
  await openMinimal(page);
  const search = page.getByRole('textbox', { exact: true, name: 'Search document' });
  const chooser = page.waitForEvent('filechooser');

  // An upper-case letter without Shift is what Caps Lock sends. Playwright's own CapsLock key doesn't change later keys.
  await page.keyboard.press('ControlOrMeta+O');
  await (await chooser).setFiles([]);
  await page.keyboard.press('ControlOrMeta+K');
  await expect(search).toBeFocused();

  // Shift sends an upper-case letter, or a lower-case one with Caps Lock on.
  const handled = await page.evaluate(() => {
    // The shortcut would open a second picker.
    HTMLInputElement.prototype.click = () => {};

    return ['O', 'K', 'o', 'k'].map((key) => {
      const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ctrlKey: true, key, shiftKey: true });

      return !document.body.dispatchEvent(event);
    });
  });

  expect(handled).toEqual([false, false, true, true]);
});

/**
 * Reloads the home page with React's scheduled work held back until the returned function runs it, as a busy browser can.
 * React schedules through a message port, so until then the page is as it was prerendered, with the app's listeners attached.
 */
const holdHydration = async (page: Page) => {
  await page.addInitScript(() => {
    const target = window as typeof window & { runHeldTasks: () => void };
    const post = MessagePort.prototype.postMessage;
    const held: (() => void)[] = [];

    MessagePort.prototype.postMessage = function (this: MessagePort, ...message: unknown[]) {
      held.push(() => {
        Reflect.apply(post, this, message);
      });
    };

    target.runHeldTasks = () => {
      MessagePort.prototype.postMessage = post;

      held.forEach((run) => {
        run();
      });
    };
  });

  await page.goto('/');

  return () => {
    return page.evaluate(() => {
      (window as typeof window & { runHeldTasks: () => void }).runHeldTasks();
    });
  };
};

for (const width of [1440, 390]) {
  test.describe(`home page before it hydrates at ${width}px`, () => {
    test.use({ viewport: { height: 900, width } });

    test('opens a sample when its button is pressed, and moves focus to the toolbar', async ({ page }) => {
      const hydrate = await holdHydration(page);

      // The key press makes React hydrate at once, between the browser's keydown and the click that follows it.
      await pressButton(page.getByRole('button', { name: /^A simple page/ }));
      await hydrate();
      await expect(page.getByRole('heading', { name: 'Document overview' })).toBeVisible();
      await expect(documentToolbar(page)).toBeFocused();
    });
  });
}

test('keeps focus on a home page button while the page hydrates', async ({ page }) => {
  const hydrate = await holdHydration(page);
  const sample = page.getByRole('button', { name: /^A simple page/ });

  await sample.focus();

  // The app takes this off the history entry just after it would move focus, which shows that it has hydrated.
  await page.evaluate(() => {
    window.history.replaceState({ homeScroll: 0 }, '');
  });

  await hydrate();
  await expect
    .poll(() => {
      return page.evaluate(() => {
        return 'homeScroll' in window.history.state;
      });
    })
    .toBe(false);
  await expect(sample).toBeFocused();
});

const dismissError = async (page: Page) => {
  await pressButton(page.getByRole('button', { exact: true, name: 'Dismiss error' }));
  await expect(page.getByRole('alert')).toHaveCount(0);
};

const failSample = async (page: Page) => {
  await page.route('**/samples/minimal.pdf', (route) => {
    return route.abort('connectionfailed');
  });

  await pressButton(page.getByRole('button', { name: /^A simple page/ }));
  await expectFailedSample(page, 'minimal');
};

for (const width of [1440, 390]) {
  test.describe(`keyboard focus after dismissing an error at ${width}px`, () => {
    test.use({ viewport: { height: 900, width } });

    test('moves to the toolbar in the workspace', async ({ page }) => {
      await chooseFile(page.getByRole('button', { exact: true, name: 'Open a PDF' }).first(), notPdf);
      await expect(page.getByRole('alert')).toContainText('doesn’t look like a PDF');
      await dismissError(page);
      await expect(documentToolbar(page)).toBeFocused();
    });

    test('moves to the home page there', async ({ page }) => {
      await failSample(page);
      await dismissError(page);
      await expect(homePage(page)).toBeFocused();
    });

    for (const { behind, fail } of [
      {
        behind: 'the workspace',
        fail: async (page: Page) => {
          await chooseFile(page.getByRole('button', { exact: true, name: 'Open PDF' }), notPdf);
          await expect(page.getByRole('alert')).toContainText('doesn’t look like a PDF');
        },
      },
      { behind: 'the home page', fail: failSample },
    ]) {
      test(`moves to the public page opened from ${behind}`, async ({ page }) => {
        await fail(page);
        await pressButton(page.getByRole('link', { name: 'Limitations' }).first());
        await expect(page).toHaveURL(/\/limitations$/);
        await dismissError(page);
        await expect(page.locator('[data-reading-page]')).toBeFocused();
      });
    }
  });
}

const searchPageText = async (page: Page, unmappedFont: boolean) => {
  await cacheEngineAssets(page);
  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(pageTextSearchPdf(false, unmappedFont).bytes),
    mimeType: 'application/pdf',
    name: 'page-text.pdf',
  });
  await expect(page.getByRole('contentinfo')).toContainText('5 objects indexed');
  await selectSearchScope(page, 'pageText');
  const query = page.getByRole('textbox', { exact: true, name: 'Search document' });

  await query.fill('Hello');
  await query.press('Enter');
  await expect(page.getByRole('region', { exact: true, name: 'Search results' })).toContainText('1 page');
  await page.keyboard.press('Escape');
};

const inspectorNotices: {
  notice: string;
  pane: 'bytes' | 'inspector';
  title: string;
  show: (page: Page, narrow: boolean) => Promise<void>;
}[] = [
  {
    notice: 'PDF unlocked. Structure inspection is available',
    pane: 'inspector',
    show: async (page) => {
      await page.getByLabel('Open local PDF').setInputFiles(resolve('tests/fixtures/encryption/AES-256-password.pdf'));
      const password = page.getByLabel('PDF password', { exact: true });

      await password.fill('secret');
      await password.press('Enter');
    },
    title: 'Overview',
  },
  {
    notice: 'Reference 9 0 R has no available object',
    pane: 'inspector',
    show: async (page) => {
      const fixture = classicPdf([
        [1, '<< /Type /Catalog /Pages 2 0 R >>'],
        [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
        [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 9 0 R >>'],
      ]);

      await page.getByLabel('Open local PDF').setInputFiles({
        buffer: Buffer.from(fixture.bytes),
        mimeType: 'application/pdf',
        name: 'missing-contents.pdf',
      });
      await page.getByRole('button', { exact: true, name: 'First page' }).click();
      await page.getByTitle('Open object 9 0 in the inspector').click();
    },
    title: 'Object inspector',
  },
  {
    notice: 'Byte 0x0 has no known containing object',
    pane: 'bytes',
    show: async (page, narrow) => {
      await openMinimal(page);
      if (narrow) {
        await page.getByRole('button', { exact: true, name: 'Original bytes' }).click();
      }

      await page.getByRole('button', { exact: true, name: 'Offset 0, byte 25' }).click();
    },
    title: 'Overview',
  },
  {
    notice: 'Matching source text located',
    pane: 'bytes',
    show: (page) => {
      return searchPageText(page, false);
    },
    title: 'Object inspector',
  },
  {
    notice: 'Exact text bytes could not be mapped',
    pane: 'bytes',
    show: (page) => {
      return searchPageText(page, true);
    },
    title: 'Object inspector',
  },
];

for (const width of [1440, 390]) {
  test.describe(`keyboard focus after dismissing an Inspector notice at ${width}px`, () => {
    test.use({ viewport: { height: 900, width } });

    for (const { notice, pane, title, show } of inspectorNotices) {
      test(`moves to the Inspector's title from "${notice}"`, async ({ page }) => {
        const narrow = width === 390;
        const inspector = page.getByRole('main', { exact: true, name: 'Document inspection' });
        const status = inspector.getByRole('status').filter({ hasText: notice });

        await show(page, narrow);
        // A phone shows one pane at a time, and these notices arrive with the bytes.
        if (narrow && pane === 'bytes') {
          await expect(inspector).toHaveCount(0);
          await page.getByRole('button', { exact: true, name: 'Inspector' }).click();
        }

        await expect(status).toBeVisible();
        await pressButton(status.getByRole('button', { exact: true, name: 'Dismiss notice' }));
        await expect(status).toHaveCount(0);
        await expect(inspector.locator('[tabindex="-1"]:focus')).toHaveText(title);
        await tabToNextControl(page);
        await expect(inspector.getByRole('button').first()).toBeFocused();
      });
    }
  });
}

const LOCKED_PDF = resolve('tests/fixtures/encryption/AES-256-password.pdf');

const dropFile = async (page: Page, file: string) => {
  await page.evaluate(
    (bytes) => {
      const dataTransfer = new DataTransfer();

      dataTransfer.items.add(new File([new Uint8Array(bytes)], 'dropped.pdf', { type: 'application/pdf' }));
      document.querySelector('main')!.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }));
    },
    [...(await readFile(file))]
  );
};

for (const width of [1440, 390]) {
  test.describe(`keyboard focus when a locked PDF opens at ${width}px`, () => {
    test.use({ viewport: { height: 900, width } });

    for (const { how, open } of [
      {
        how: "the header's button",
        open: (page: Page) => {
          return chooseFile(page.getByRole('button', { exact: true, name: 'Open PDF' }), LOCKED_PDF);
        },
      },
      {
        how: 'a drop',
        open: (page: Page) => {
          return dropFile(page, LOCKED_PDF);
        },
      },
    ]) {
      test(`moves to the password field after ${how}`, async ({ page }) => {
        const password = page.getByRole('textbox', { exact: true, name: 'PDF password' });

        await open(page);
        await expect(password).toBeFocused();
        await expect(password).toBeInViewport({ ratio: 1 });
        await page.keyboard.type('secret');
        await page.keyboard.press('Enter');
        await expect(page.getByRole('status').filter({ hasText: 'Encrypted PDF unlocked locally' })).toBeVisible();
      });
    }

    test('moves from the search box of the PDF it replaces after the shortcut', async ({ page }) => {
      await openMinimal(page);
      await page.getByRole('textbox', { exact: true, name: 'Search document' }).focus();
      await openFromKeyboard(page, LOCKED_PDF);
      await expect(page.getByLabel('PDF password', { exact: true })).toBeFocused();
    });

    test('stays where it is when the next file is turned away', async ({ page }) => {
      await page.getByLabel('Open local PDF').setInputFiles(LOCKED_PDF);
      await expect(page.getByLabel('PDF password', { exact: true })).toBeFocused();
      const close = page.getByRole('button', { exact: true, name: 'Close PDF' });

      await close.focus();
      await giveFile(page, 'Meeting notes', 'drop');
      await expect(documentToolbar(page)).toContainText('doesn’t look like a PDF');
      await expect(close).toBeFocused();
    });
  });
}

test('scrolls the password field into view in a short window', async ({ page }) => {
  await page.setViewportSize({ height: 360, width: 640 });
  await page.getByLabel('Open local PDF').setInputFiles(LOCKED_PDF);
  const password = page.getByLabel('PDF password', { exact: true });

  await expect(password).toBeFocused();
  await expect(password).toBeInViewport({ ratio: 1 });
});

test('leaves focus on what shows when a locked PDF opens while a phone shows another pane', async ({ page }) => {
  await page.setViewportSize({ height: 844, width: 390 });
  await openMinimal(page);
  await page.getByRole('button', { exact: true, name: 'Original bytes' }).click();
  await dropFile(page, LOCKED_PDF);
  await expect(page.getByRole('contentinfo')).toContainText('Locked document');
  await expect(page.locator('#pdf-password')).toBeHidden();
  await expect(page.locator('#pdf-password')).not.toBeFocused();
  await expect(page.locator('[data-pane][inert] *:focus')).toHaveCount(0);
});

for (const width of [1440, 390]) {
  test(`lists what a file asks readers not to allow, and only once it's unlocked, at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ height: 844, width });
    const facts = page.locator('[data-document-facts]');
    const asked = page.locator('[data-restrictions]');

    await page.getByLabel('Open local PDF').setInputFiles(resolve('tests/fixtures/encryption/AES-128-empty.pdf'));
    await expect(facts).toContainText('EncryptionEncrypted');
    await expect(asked.getByRole('listitem')).toHaveText(['Copying text and images']);
    await expect(asked).toContainText('This is a request. Each reader app decides whether to follow it.');

    await page.getByLabel('Open local PDF').setInputFiles(LOCKED_PDF);
    await expect(page.getByLabel('PDF password', { exact: true })).toBeVisible();
    await expect(facts).toContainText('EncryptionEncrypted');
    await expect(asked).toHaveCount(0);
  });
}

for (const width of [1440, 390]) {
  test.describe(`keyboard focus after submitting a PDF password at ${width}px`, () => {
    test.use({ viewport: { height: 900, width } });

    const openLocked = async (page: Page) => {
      await page.getByLabel('Open local PDF').setInputFiles(resolve('tests/fixtures/encryption/AES-256-password.pdf'));
      const password = page.getByLabel('PDF password', { exact: true });

      await expect(password).toBeVisible();

      return password;
    };

    for (const { submit, via } of [
      {
        submit: (page: Page) => {
          return page.keyboard.press('Enter');
        },
        via: 'the field',
      },
      {
        submit: (page: Page) => {
          return pressButton(page.getByRole('button', { exact: true, name: 'Unlock PDF' }));
        },
        via: 'the button',
      },
    ]) {
      test(`returns to the field after a wrong one, then moves to the Inspector's title, from ${via}`, async ({ page }) => {
        const inspector = page.getByRole('main', { exact: true, name: 'Document inspection' });
        const password = await openLocked(page);

        await password.focus();
        await page.keyboard.type('wrong');
        await submit(page);
        await expect(page.getByRole('alert')).toContainText('That password did not unlock');
        await expect(password).toBeFocused();
        // Typed without clearing the field first, so this unlocks only if it replaces the wrong password.
        await page.keyboard.type('secret');
        await submit(page);
        await expect(page.getByRole('status').filter({ hasText: 'Encrypted PDF unlocked locally' })).toBeVisible();
        await expect(inspector.locator('[tabindex="-1"]:focus')).toHaveText('Overview');
        await tabToNextControl(page);
        await expect(inspector.getByRole('button').first()).toBeFocused();
      });
    }

    for (const { control, name } of [
      { control: '#pdf-password', name: 'field' },
      { control: 'form[aria-label="Unlock PDF"] button', name: 'button' },
    ]) {
      test(`returns to the field when the ${name} still has focus as unlocking ends`, async ({ page }) => {
        const password = await openLocked(page);

        await keepFocusWhenDisabled(page.locator(control));
        await password.fill('wrong');
        await pressButton(page.locator(control));
        await expect(page.getByRole('alert')).toContainText('That password did not unlock');
        await expect(password).toBeFocused();
        await page.keyboard.type('secret');
        await expect(password).toHaveValue('secret');
        await page.keyboard.press('Enter');
        await expect(documentInspection(page).locator('[tabindex="-1"]:focus')).toHaveText('Overview');
      });
    }

    test('keeps text typed as soon as the wrong-password error shows', async ({ page }) => {
      const password = await openLocked(page);

      await keepFocusWhenDisabled(password);
      await holdReactWorkAfterPasswordError(page);
      await password.fill('wrong');
      await password.press('Enter');
      await expect(page.getByRole('alert')).toContainText('That password did not unlock');
      await page.keyboard.type('sec');
      await expect(password).toHaveValue('sec');
      await releaseReactWork(page);
      await page.keyboard.type('ret');
      await expect(password).toHaveValue('secret');
      await page.keyboard.press('Enter');
      await expect(documentInspection(page).locator('[tabindex="-1"]:focus')).toHaveText('Overview');
    });

    test('stays on a control focused while the PDF unlocks', async ({ page }) => {
      const password = await openLocked(page);
      const close = page.getByRole('button', { exact: true, name: 'Close PDF' });

      await holdParser(page);
      await password.fill('secret');
      await password.press('Enter');
      await expect(page.getByRole('button', { exact: true, name: 'Unlocking…' })).toBeDisabled();
      await close.focus();
      await releaseParser(page);
      await expect(page.getByRole('status').filter({ hasText: 'Encrypted PDF unlocked locally' })).toBeVisible();
      await expect(close).toBeFocused();
    });

    test('moves to the toolbar when another PDF opens while one unlocks', async ({ page }) => {
      const password = await openLocked(page);

      await holdParser(page);
      await password.fill('secret');
      await password.press('Enter');
      await expect(page.getByRole('button', { exact: true, name: 'Unlocking…' })).toBeDisabled();
      await page.getByLabel('Open local PDF').setInputFiles(samplePath('minimal.pdf'));
      await expect(documentToolbar(page)).toBeFocused();
      await releaseParser(page);
      await expect(page.locator('[data-filename]')).toContainText('minimal.pdf');
      await expect(page.getByRole('heading', { name: 'Document overview' })).toBeVisible();
      await expect(documentToolbar(page)).toBeFocused();
    });

    if (width === 390) {
      test('moves to the toolbar when another pane is showing', async ({ page }) => {
        const password = await openLocked(page);
        const pane = page.getByRole('button', { exact: true, name: 'Original bytes' });

        await holdParser(page);
        await password.fill('secret');
        await password.press('Enter');
        await pane.click();
        await expect(password).toBeHidden();

        // WebKit on macOS doesn't focus a clicked button, so every engine starts from there.
        await pane.evaluate((button) => {
          button.blur();
        });

        await releaseParser(page);
        await expect(page.getByRole('contentinfo')).toContainText('objects indexed');
        await expect(documentToolbar(page)).toBeFocused();
      });
    }
  });
}

for (const { colorScheme, red, violet } of [
  { colorScheme: 'light', red: 'rgb(186, 37, 50)', violet: 'rgb(105, 53, 172)' },
  { colorScheme: 'dark', red: 'rgb(255, 142, 148)', violet: 'rgb(197, 160, 245)' },
] as const) {
  test(`shows keyboard focus and the error on the password field after a wrong password in ${colorScheme} mode`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    await page.getByLabel('Open local PDF').setInputFiles(resolve('tests/fixtures/encryption/AES-256-password.pdf'));
    const password = page.getByLabel('PDF password', { exact: true });

    await password.fill('wrong');
    await password.press('Enter');
    await expect(page.getByRole('alert')).toContainText('That password did not unlock');
    await expect(password).toBeFocused();
    // Red and violet are about equally light, so focus needs an outline of its own, not a change of colour.
    await expect(password).toHaveCSS('outline-style', 'solid');
    await expect(password).toHaveCSS('outline-width', '2px');
    await expect(password).toHaveCSS('outline-offset', '2px');
    await expect(password).toHaveCSS('outline-color', violet);
    await expect(password).toHaveCSS('border-top-color', red);
    await tabToNextControl(page);
    await expect(password).not.toBeFocused();
    await expect(password).toHaveCSS('outline-style', 'none');
  });
}

const openReference = (page: Page, id: string) => {
  return documentInspection(page).getByTitle(`Open object ${id} in the inspector`).first();
};

const openFirstPage = (page: Page) => {
  return documentInspection(page).getByRole('button', { exact: true, name: 'First page' });
};

const chooseSection = async (page: Page, name: RegExp) => {
  const explorer = page.getByRole('navigation', { name: 'Workspace pane' }).getByRole('button', { exact: true, name: 'Explorer' });

  if (page.viewportSize()!.width < 901) {
    await explorer.click();
  }

  await page.getByRole('navigation', { name: 'Document sections' }).getByRole('button', { name }).click();
};

/** Each kind of Inspector control that opens an object or section, and what it opens. */
const inspectorOpeners: {
  control: (page: Page) => Locator;
  heading: string;
  kind: string;
  sample: string;
  /** The pressed button is still on the page afterwards. */
  stays?: boolean;
  title?: string;
  show?: (page: Page) => Promise<void>;
}[] = [
  { control: openFirstPage, heading: '3 0 obj', kind: 'an overview button', sample: 'minimal' },
  {
    control: (page) => {
      return openReference(page, '2 0');
    },
    heading: '2 0 obj',
    kind: 'a reference in a value',
    sample: 'minimal',
    show: (page) => {
      return openFirstPage(page).click();
    },
  },
  {
    // The opened object has a link in the same place, so the pressed button stays on the page with another object's name.
    control: (page) => {
      return documentInspection(page).getByRole('button', { name: /^\/Parent ?Pages/ });
    },
    heading: '2 0 obj',
    kind: 'a References link',
    sample: 'minimal',
    show: (page) => {
      return openFirstPage(page).click();
    },
    stays: true,
  },
  {
    control: (page) => {
      return documentInspection(page).getByRole('button', { name: /^Pages · 2 0 obj/ });
    },
    heading: '2 0 obj',
    kind: 'a Referenced by link',
    sample: 'minimal',
    show: (page) => {
      return openFirstPage(page).click();
    },
    stays: true,
  },
  {
    control: (page) => {
      return documentInspection(page).getByRole('paragraph').filter({ hasText: 'Inherited from' }).getByRole('button');
    },
    heading: '2 0 obj',
    kind: 'the source of inherited resources',
    sample: 'inherited-resources',
    show: (page) => {
      return openFirstPage(page).click();
    },
  },
  {
    control: (page) => {
      return documentInspection(page).locator('[data-provenance]').getByRole('button');
    },
    heading: '6 0 obj',
    kind: 'the object stream holding an object',
    sample: 'compressed',
    show: (page) => {
      return openFirstPage(page).click();
    },
  },
  {
    control: (page) => {
      return documentInspection(page).getByRole('button', { exact: true, name: 'Inspect /F1 resource' }).first();
    },
    heading: '5 0 obj',
    kind: 'a resource name in a content stream',
    sample: 'minimal',
    show: async (page) => {
      await openFirstPage(page).click();
      await openReference(page, '4 0').click();
      await documentInspection(page).getByRole('tab', { exact: true, name: 'Decoded' }).click();
    },
  },
  {
    control: (page) => {
      return page
        .getByRole('region', { exact: true, name: 'Object comparison' })
        .getByRole('button', { exact: true, name: 'Page 1 · 3 0 obj' });
    },
    heading: '3 0 obj',
    kind: 'a pinned object',
    sample: 'minimal',
    show: async (page) => {
      await openFirstPage(page).click();
      await documentInspection(page).getByRole('button', { exact: true, name: 'Pin to compare' }).click();
      await openReference(page, '2 0').click();
    },
    stays: true,
  },
  {
    control: (page) => {
      return documentInspection(page).getByRole('button', { exact: true, name: 'Inspect holder 1 0 obj' });
    },
    heading: '1 0 obj',
    kind: 'an action',
    sample: 'opening-action',
    show: (page) => {
      return chooseSection(page, /^Actions/);
    },
  },
  {
    control: (page) => {
      return documentInspection(page).getByRole('button', { exact: true, name: 'Inspect 1 0 obj' });
    },
    heading: '1 0 obj',
    kind: 'an issue',
    sample: 'broken-xref',
    show: (page) => {
      return chooseSection(page, /^Issues/);
    },
  },
  {
    control: (page) => {
      return documentInspection(page).getByRole('button', { exact: true, name: '6 0 obj' });
    },
    heading: '6 0 obj',
    kind: 'a resource',
    sample: 'resources',
    show: (page) => {
      return chooseSection(page, /^Resources/);
    },
  },
  {
    control: (page) => {
      return overviewFinding(page, 'issues');
    },
    heading: 'Issues',
    kind: 'a link to a section',
    sample: 'minimal',
    title: 'Issues',
  },
];

for (const width of [1440, 390]) {
  test.describe(`keyboard focus after opening an object at ${width}px`, () => {
    test.use({ viewport: { height: 900, width } });

    for (const { control, heading, kind, sample, show, title = 'Object inspector' } of inspectorOpeners) {
      test(`moves to the Inspector's title from ${kind}`, async ({ page }) => {
        const inspector = documentInspection(page);

        await page.goto(`/?sample=${sample}`);
        await expect(openFirstPage(page)).toBeVisible();
        await show?.(page);
        await pressButton(control(page));
        await expect(inspector.getByRole('heading', { level: 1 })).toContainText(heading);
        await expect(inspector.locator('[tabindex="-1"]:focus')).toHaveText(title);
        await tabToNextControl(page);
        await expect(inspector.getByRole('button').first()).toBeFocused();
      });
    }

    test('moves on from trail steps and from Back and Forward when they run out', async ({ page }) => {
      const toolbar = documentToolbar(page);
      const back = toolbar.getByRole('button', { exact: true, name: 'Back' });
      const forward = toolbar.getByRole('button', { exact: true, name: 'Forward' });
      const heading = documentInspection(page).getByRole('heading', { level: 1 });

      await openMinimal(page);
      await openFirstPage(page).click();
      await openReference(page, '2 0').click();
      await pressButton(toolbar.getByRole('button', { exact: true, name: 'Page 1 3 0 obj' }));
      await expect(heading).toContainText('3 0 obj');
      await expect(documentInspection(page).locator('[tabindex="-1"]:focus')).toHaveText('Object inspector');

      await pressButton(back);
      await expect(heading).toContainText('2 0 obj');
      await expect(back).toBeFocused();
      await back.press('Enter');
      await expect(heading).toContainText('3 0 obj');
      await back.press('Enter');
      await expect(back).toBeDisabled();
      await expect(toolbar).toBeFocused();
      await tabToNextControl(page);
      await expect(forward).toBeFocused();

      await forward.press('Enter');
      await forward.press('Enter');
      await expect(forward).toBeFocused();
      await forward.press('Enter');
      await expect(forward).toBeDisabled();
      await expect(toolbar).toBeFocused();
    });

    test('stays on a control that opens nothing', async ({ page }) => {
      const fixture = classicPdf([
        [1, '<< /Type /Catalog /Pages 2 0 R >>'],
        [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
        [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 9 0 R >>'],
      ]);

      await page.getByLabel('Open local PDF').setInputFiles({
        buffer: Buffer.from(fixture.bytes),
        mimeType: 'application/pdf',
        name: 'missing-contents.pdf',
      });
      await openFirstPage(page).click();
      const missing = openReference(page, '9 0');
      const source = documentInspection(page).getByRole('tab', { exact: true, name: 'Source' });

      await pressButton(missing);
      await expect(
        documentInspection(page).getByRole('status').filter({ hasText: 'Reference 9 0 R has no available object' })
      ).toBeVisible();
      await expect(missing).toBeFocused();

      await pressButton(source);
      await expect(source).toHaveAttribute('aria-selected', 'true');
      await expect(source).toBeFocused();
    });
  });
}

const scrollTopOf = (area: Locator) => {
  return area.evaluate((element) => {
    return element.scrollTop;
  });
};

/**
 * How much of an object's tabs its heading leaves out of view, apart from what the pane is too low for in any case. A section and
 * the bytes have no such heading.
 */
const clippedTabs = (view: Locator) => {
  return view.evaluate((element) => {
    const object = element.closest('[data-object-view]');

    if (!object) {
      return 0;
    }

    const tooTall = Math.max(0, (element as HTMLElement).offsetHeight - object.clientHeight);

    return object.scrollHeight - object.clientHeight - object.scrollTop - tooTall;
  });
};

/** When an object's tabs don't fit below its heading, the first press brings them into view and leaves their content where it was. */
const expectFirstPressToShowTabs = async (page: Page, view: Locator, key = 'PageDown') => {
  const before = await scrollTopOf(view);

  await page.keyboard.press(key);
  await waitFrames(page);
  expect(await clippedTabs(view)).toBeLessThanOrEqual(1);
  expect(await scrollTopOf(view)).toBe(before);
};

/** In a 360px high window at 390px the pane is lower than the heading's line, so there only part of it fits. */
const expectHeadingInView = async (page: Page, ratio = 1) => {
  await expect(documentInspection(page).getByRole('heading', { level: 1 })).toBeInViewport({ ratio });
  expect(await scrollTopOf(documentInspection(page).locator('[data-object-view]'))).toBe(0);
};

for (const width of [1440, 390]) {
  test.describe(`Page Down after a mouse click opens an object at ${width}px`, () => {
    // Short enough that every object opened here has to scroll.
    test.use({ viewport: { height: 360, width } });

    for (const { control, heading, kind, sample, show, stays, title } of inspectorOpeners) {
      // A title means the control opens a section, not an object.
      if (stays || title) {
        continue;
      }

      test(`scrolls it from ${kind}`, async ({ page }) => {
        const inspector = documentInspection(page);

        await page.goto(`/?sample=${sample}`);
        await expect(openFirstPage(page)).toBeVisible();
        await show?.(page);
        await control(page).click();
        await expect(inspector.getByRole('heading', { level: 1 })).toContainText(heading);

        const panel = inspector.getByRole('tabpanel');

        await expectHeadingInView(page, width === 390 ? 0.3 : 1);
        expect(await clippedTabs(panel)).toBeGreaterThan(1);
        expect(await scrollTopOf(panel)).toBe(0);
        await expect(panel).toHaveCSS('outline-style', 'none');
        await expectFirstPressToShowTabs(page, panel);
        await page.keyboard.press('PageDown');
        await expect
          .poll(() => {
            return scrollTopOf(panel);
          })
          .toBeGreaterThan(0);
        // The panel can scroll while the pane clips all of it, which the reader wouldn't see.
        await expect(panel).toBeInViewport();
        // Chromium and WebKit can start showing focus on a key press.
        await expect(panel).toHaveCSS('outline-style', 'none');
      });
    }

    test('still outlines the tab when Tab returns to it', async ({ page }) => {
      const panel = documentInspection(page).getByRole('tabpanel');

      await openMinimal(page);
      await openFirstPage(page).click();
      await expect(panel).toBeFocused();
      await tabToNextControl(page);
      await expect(panel).not.toBeFocused();
      await page.keyboard.press('Shift+Tab');
      await expect(panel).toBeFocused();
      await expect(panel).toHaveCSS('outline-style', 'solid');
    });

    test('scrolls the comparison when the click was there, because its button stays', async ({ page }) => {
      const comparison = page.getByRole('region', { exact: true, name: 'Object comparison' });

      await openMinimal(page);
      await openFirstPage(page).click();
      await documentInspection(page).getByRole('button', { exact: true, name: 'Pin to compare' }).click();
      await openReference(page, '2 0').click();
      await comparison.getByRole('button', { exact: true, name: 'Page 1 · 3 0 obj' }).click();
      await expect(documentInspection(page).getByRole('heading', { level: 1 })).toContainText('3 0 obj');
      const before = await scrollTopOf(comparison);

      await page.keyboard.press('PageDown');
      await expect
        .poll(() => {
          return scrollTopOf(comparison);
        })
        .toBeGreaterThan(before);
      expect(await scrollTopOf(documentInspection(page).getByRole('tabpanel'))).toBe(0);
    });
  });
}

test('leaves focus alone when a clicked link stays on the page, so Page Down scrolls the object', async ({ page }) => {
  await page.setViewportSize({ height: 360, width: 1440 });
  await openMinimal(page);
  await openFirstPage(page).click();
  const inspector = documentInspection(page);

  // This link's button is reused for the opened object's own link.
  await inspector.getByRole('button', { name: /^Pages · 2 0 obj/ }).click();
  await expect(inspector.getByRole('heading', { level: 1 })).toContainText('2 0 obj');
  await expect(inspector.locator('[tabindex="-1"]:focus')).toHaveCount(0);
  await expectHeadingInView(page);
  expect(await clippedTabs(inspector.getByRole('tabpanel'))).toBeGreaterThan(1);
  await expectPageDownToScroll(page, inspector.getByRole('tabpanel'));
});

/** As long as a finger holds a key. WebKit sometimes scrolls nothing for an arrow key that is released at once. */
const KEY_HOLD = { delay: 100 };

const openFirstImage = async (page: Page) => {
  await page.goto('/?sample=resources');
  await expect(openFirstPage(page)).toBeVisible();
  await chooseSection(page, /^Resources/);
  await documentInspection(page).getByRole('button', { exact: true, name: '6 0 obj' }).click();
  await expect(documentInspection(page).getByRole('img', { name: /^Image object/ })).toBeVisible();
};

for (const viewport of [
  { height: 800, width: 1440 },
  { height: 844, width: 390 },
]) {
  test.describe(`an image opened with the mouse at ${viewport.width}px`, () => {
    test.use({ viewport });

    for (const key of ['PageDown', 'Space', 'ArrowDown']) {
      test(`opens at its name and picture, and ${key} then shows its tabs before it scrolls them`, async ({ page }) => {
        const panel = documentInspection(page).getByRole('tabpanel');

        await openFirstImage(page);
        await expectHeadingInView(page);
        await expect(documentInspection(page).getByRole('img', { name: /^Image object/ })).toBeInViewport({ ratio: 1 });
        await expect(panel).toBeFocused();
        expect(await clippedTabs(panel)).toBeGreaterThan(1);
        await expectFirstPressToShowTabs(page, panel, key);
        await page.keyboard.press(key, KEY_HOLD);
        await expect
          .poll(() => {
            return scrollTopOf(panel);
          })
          .toBeGreaterThan(0);
      });
    }

    test('goes to the end with End, and back up with the keys that scroll up', async ({ page }) => {
      const panel = documentInspection(page).getByRole('tabpanel');
      const untilEnd = () => {
        return panel.evaluate((element) => {
          return Math.round(element.scrollHeight - element.clientHeight - element.scrollTop);
        });
      };

      await openFirstImage(page);
      await page.keyboard.press('Shift+Space');
      await page.keyboard.press('PageUp');
      await page.keyboard.press('ArrowUp');
      await page.keyboard.press('Home');
      await settledScrollTop(panel);
      await expectHeadingInView(page);

      for (const key of ['Shift+Space', 'PageUp', 'ArrowUp', 'Home']) {
        // WebKit can drop a key pressed while it still scrolls.
        await settledScrollTop(panel);
        await page.keyboard.press('End');
        await expect.poll(untilEnd, key).toBeLessThanOrEqual(1);
        expect(await clippedTabs(panel), key).toBeLessThanOrEqual(1);
        await settledScrollTop(panel);
        await page.keyboard.press(key, KEY_HOLD);
        await expect.poll(untilEnd, key).toBeGreaterThan(1);
      }
    });

    for (const key of ['PageUp', 'ArrowUp']) {
      test(`brings its name back with ${key} alone`, async ({ page }) => {
        const object = documentInspection(page).locator('[data-object-view]');

        await openFirstImage(page);
        await page.keyboard.press('PageDown');
        await expect
          .poll(() => {
            return scrollTopOf(object);
          })
          .toBeGreaterThan(1);

        await expect(async () => {
          await page.keyboard.press(key, KEY_HOLD);
          expect(await scrollTopOf(object)).toBe(0);
        }).toPass({ intervals: [100] });
        await expectHeadingInView(page);
      });
    }

    test('keeps its place through Back, Forward, another tab and a resize across 900px', async ({ page }) => {
      const panel = documentInspection(page).getByRole('tabpanel');
      const object = documentInspection(page).locator('[data-object-view]');

      await openFirstImage(page);
      await page.keyboard.press('PageDown');
      const place = await scrollTopOf(object);

      expect(place).toBeGreaterThan(1);
      await documentInspection(page).getByRole('tab', { exact: true, name: 'Source' }).click();
      await expect(panel.and(page.locator(':not([inert])'))).toContainText('/Subtype');
      expect(await scrollTopOf(object)).toBe(place);
      await toolbarButton(page, 'Back').click();
      await toolbarButton(page, 'Forward').click();
      await expect(documentInspection(page).getByRole('img', { name: /^Image object/ })).toBeVisible();
      await expect
        .poll(() => {
          return scrollTopOf(object);
        })
        .toBe(place);
      await crossTo(page, viewport.width === 390 ? 1440 : 390);
      await crossTo(page, viewport.width);
      await expect
        .poll(() => {
          return scrollTopOf(object);
        })
        .toBe(place);
    });
  });
}

test('Page Up in a tab goes back through a long list above the tabs by less than a screen', async ({ page }) => {
  const files = Array.from({ length: 20 }, (_, index) => {
    return `<< /Type /Filespec /F (${index}.txt) /EF << /F 5 0 R >> >>`;
  });

  await page.setViewportSize({ height: 500, width: 1440 });
  const resources = await openResources(
    page,
    classicPdf([
      [1, '<< /Type /Catalog /Pages 2 0 R >>'],
      [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
      [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 99 99] >>'],
      [4, `[${files.join(' ')}]`],
      [5, '<< /Length 1 >>\nstream\nx\nendstream'],
    ]).bytes,
    /^Attachments/
  );

  await resources.getByRole('button', { exact: true, name: '4 0 obj' }).click();
  const object = documentInspection(page).locator('[data-object-view]');

  await expect(documentInspection(page).getByRole('tabpanel')).toBeFocused();
  await page.keyboard.press('PageDown');
  await expect
    .poll(() => {
      return scrollTopOf(object);
    })
    .toBeGreaterThan(1000);
  const before = await settledScrollTop(object);

  await page.keyboard.press('PageUp');
  const moved = before - (await settledScrollTop(object));

  expect(moved).toBeGreaterThan(100);
  expect(moved).toBeLessThan(
    await object.evaluate((element) => {
      return element.clientHeight;
    })
  );
});

test('leaves a field in a tab all of its keys, and a button Space', async ({ page }) => {
  // Two pages share the stream, so its Decoded tab has a field to choose one.
  const { bytes } = classicPdf([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>'],
    [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 99 99] /Contents 4 0 R >>'],
    [4, '<< /Length 3 >>\nstream\nq Q\nendstream'],
    [5, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 99 99] /Contents 4 0 R >>'],
  ]);

  await page.setViewportSize({ height: 360, width: 1440 });
  await page.getByLabel('Open local PDF').setInputFiles({ buffer: Buffer.from(bytes), mimeType: 'application/pdf', name: 'shared.pdf' });
  await openFirstPage(page).click();
  const inspector = documentInspection(page);
  const object = inspector.locator('[data-object-view]');
  // Focus from a script can scroll to the control, so this goes back to the heading before the key press.
  const pressAtHeading = async (control: Locator, key: string) => {
    await control.evaluate((element) => {
      element.focus({ preventScroll: true });
    });

    await object.evaluate((element) => {
      element.scrollTop = 0;
    });

    await page.keyboard.press(key);
    await waitFrames(page);
  };

  await pressAtHeading(openReference(page, '4 0'), 'Space');
  await expect(inspector.getByRole('heading', { level: 1 })).toContainText('4 0 obj');

  await inspector.getByRole('tab', { exact: true, name: 'Decoded' }).click();
  const field = inspector.getByRole('combobox', { name: 'Content resource context' });

  await expect(field).toBeVisible();

  for (const key of ['PageDown', 'End', 'ArrowDown']) {
    await pressAtHeading(field, key);
    expect(await clippedTabs(field), key).toBeGreaterThan(1);
    expect(await scrollTopOf(object), key).toBe(0);
  }
});

const phonePane = (page: Page, name: string) => {
  return page.getByRole('navigation', { name: 'Workspace pane' }).getByRole('button', { exact: true, name });
};

const hexViewport = (page: Page) => {
  return page.locator('[data-hex-viewport]');
};

const startXrefLink = (page: Page) => {
  return documentInspection(page).getByRole('button', { name: /^startxref →/ });
};

const previewArea = (page: Page) => {
  return documentInspection(page)
    .getByRole('region', { exact: true, name: 'Rendered page preview' })
    .getByRole('group', { name: 'Rendered page' });
};

/** Wherever the outline of a scroll area would be drawn. The bytes and the preview draw theirs on a layer above their content. */
const outlineOf = async (view: Locator) => {
  const ring = view.locator('xpath=following-sibling::*[@data-focus-ring]');

  return (await ring.count()) ? ring : view;
};

/** A click that removes its control focuses the view it opened, not the Inspector's title, and draws no outline. */
const expectScrollTarget = async (page: Page, view: Locator) => {
  await expect(view).toBeFocused();
  await expect(await outlineOf(view)).toHaveCSS('outline-style', 'none');
  await expect(documentInspection(page).locator('[data-inspector-title]:focus')).toHaveCount(0);
};

const savedBookmark = (page: Page) => {
  return page.getByRole('region', { exact: true, name: 'Saved places' }).getByRole('listitem').getByRole('button').first();
};

for (const width of [1440, 390]) {
  test.describe(`keyboard focus after opening the page preview at ${width}px`, () => {
    test.use({ viewport: { height: 900, width } });

    const overviewPreview = (page: Page) => {
      return documentInspection(page).getByRole('button', { exact: true, name: 'Page preview' });
    };

    const previewToggle = (page: Page, name: 'Inspect' | 'Preview') => {
      return documentInspection(page).getByRole('button', { exact: true, name });
    };

    for (const key of ['Enter', 'Space']) {
      test(`moves to the Inspector's title when ${key} opens it from the overview`, async ({ page }) => {
        await openMinimal(page);
        await overviewPreview(page).focus();
        await overviewPreview(page).press(key);
        await expect(documentInspection(page).locator('[tabindex="-1"]:focus')).toHaveText('Page preview');
        await expect(documentInspection(page).getByRole('img', { name: /page 1/i })).toBeVisible();
        await expect(documentInspection(page).locator('[tabindex="-1"]:focus')).toHaveText('Page preview');
        await tabToNextControl(page);
        await expect(previewToggle(page, 'Inspect')).toBeFocused();
      });
    }

    test("stays on the pane's Preview button, which turns it off again", async ({ page }) => {
      await openMinimal(page);
      await pressButton(previewToggle(page, 'Preview'));
      await expect(previewToggle(page, 'Inspect')).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(previewToggle(page, 'Preview')).toBeFocused();
      await expect(overviewPreview(page)).toBeVisible();
    });

    test("moves to the Inspector's title when a failed preview is closed", async ({ page }) => {
      await page.route(/\/pdf-preview[^/]*\.js/, (route) => {
        return route.abort();
      });

      await openMinimal(page);
      await pressButton(overviewPreview(page));
      await pressButton(documentInspection(page).getByRole('button', { exact: true, name: 'Show overview' }));
      await expect(documentInspection(page).locator('[tabindex="-1"]:focus')).toHaveText('Overview');
    });

    test('moves to the preview, not the title, after a mouse click in the overview', async ({ page }) => {
      await openMinimal(page);
      await overviewPreview(page).click();
      await expect(documentInspection(page).getByRole('img', { name: /page 1/i })).toBeVisible();
      await expectScrollTarget(page, previewArea(page));
      await tabToNextControl(page);
      await expect(previewArea(page)).not.toBeFocused();
    });

    test("is left alone by a mouse click on the pane's Preview button", async ({ page }) => {
      await openMinimal(page);
      await previewToggle(page, 'Preview').click();
      await expect(documentInspection(page).getByRole('img', { name: /page 1/i })).toBeVisible();
      await expect(previewArea(page)).not.toBeFocused();
    });

    test.describe('while the preview is still loading', () => {
      /** Holds back the preview's code until the returned function runs. */
      const holdPreview = async (page: Page) => {
        const { promise, resolve: release } = Promise.withResolvers<void>();

        await page.route(/\/pdf-preview[^/]*\.js/, async (route) => {
          await promise;
          await route.continue();
        });

        return release;
      };

      test('stays on a control reached after the click', async ({ page }) => {
        const release = await holdPreview(page);

        await openMinimal(page);
        await overviewPreview(page).click();
        await expect(documentInspection(page).getByText('Loading EmbedPDF…')).toBeVisible();
        await previewToggle(page, 'Inspect').focus();
        release();
        await expect(documentInspection(page).getByRole('img', { name: /page 1/i })).toBeVisible();
        await expect(previewToggle(page, 'Inspect')).toBeFocused();
      });

      test("is left alone when the pane's button closes the preview and opens it again", async ({ page }) => {
        const release = await holdPreview(page);

        await openMinimal(page);
        await overviewPreview(page).click();
        await previewToggle(page, 'Inspect').click();
        await previewToggle(page, 'Preview').click();
        await expect(documentInspection(page).getByText('Loading EmbedPDF…')).toBeVisible();
        release();
        await expect(documentInspection(page).getByRole('img', { name: /page 1/i })).toBeVisible();
        await expect(previewArea(page)).not.toBeFocused();
      });
    });
  });
}

/** A page that is larger than its pane at every width once it is zoomed in, and fits at 50%. */
const openZoomedPreview = async (page: Page) => {
  await openMinimal(page);
  await pressButton(documentInspection(page).getByRole('button', { exact: true, name: 'Preview' }));
  await expect(documentInspection(page).getByRole('img', { name: /page 1/i })).toBeVisible();
  await zoomPreview(page, 'in', 4);
};

const zoomPreview = async (page: Page, direction: 'in' | 'out', steps: number) => {
  for (let step = 0; step < steps; step += 1) {
    await pressButton(documentInspection(page).getByRole('button', { exact: true, name: `Zoom ${direction} preview` }));
  }

  await expect(previewArea(page)).toHaveAttribute('aria-busy', 'false');
};

for (const width of [1440, 768, 390]) {
  test(`scrolls a zoomed page preview from the keyboard at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ height: 900, width });
    await openZoomedPreview(page);
    const area = previewArea(page);
    const position = () => {
      return area.evaluate((element) => {
        return { left: element.scrollLeft, top: element.scrollTop };
      });
    };

    // Chromium and Firefox let Tab reach a scroll area without being asked to. WebKit doesn't, and none of them names it.
    await expect(area).toHaveAttribute('tabindex', '0');
    // At the largest zoom the other zoom button is disabled.
    await documentInspection(page).getByRole('button', { exact: true, name: 'Zoom out preview' }).focus();
    await tabToNextControl(page);
    await expect(area).toBeFocused();
    await expect(await outlineOf(area)).toHaveCSS('outline-style', 'solid');

    for (const [key, axis] of [
      ['ArrowRight', 'left'],
      ['ArrowDown', 'top'],
      ['PageDown', 'top'],
    ] as const) {
      const before = (await position())[axis];

      // WebKit drops a key that is pressed while the last one still scrolls.
      await expect(async () => {
        await page.keyboard.press(key);
        expect((await position())[axis], key).toBeGreaterThan(before);
      }).toPass();
    }

    // WebKit can stop a few pixels short, on any page, when a key is pressed again while it still scrolls, so each scroll settles first.
    await expect(async () => {
      await settledScrollTop(area);
      await page.keyboard.press('ArrowDown');
      await settledScrollTop(area);
      await page.keyboard.press('Home');
      expect(await settledScrollTop(area), 'Home').toBeLessThanOrEqual(1);
      await page.keyboard.press('End');
      const bottom = await area.evaluate((element) => {
        return element.scrollHeight - element.clientHeight;
      });

      expect(await settledScrollTop(area), 'End').toBeGreaterThanOrEqual(bottom - 1);
    }).toPass();

    await expect(area).toBeFocused();
  });
}

for (const colorScheme of ['light', 'dark'] as const) {
  test(`draws the focus outline above a zoomed page in ${colorScheme} mode`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    await openZoomedPreview(page);
    await documentInspection(page).getByRole('button', { exact: true, name: 'Zoom out preview' }).focus();
    await tabToNextControl(page);

    // The page now reaches every edge of the pane.
    await previewArea(page).evaluate((element) => {
      element.scrollTo(200, 300);
    });

    await expect
      .poll(() => {
        return ringGaps(previewArea(page));
      })
      .toEqual({ bottom: 0, left: 0, right: 0, top: 0 });

    // The page is white, and so is the outline with dark forced colours, so a band of the background sits between them.
    for (const forcedColors of ['none', 'active'] as const) {
      await page.emulateMedia({ colorScheme, forcedColors });
      const { band, outline, width } = await (
        await outlineOf(previewArea(page))
      ).evaluate((element) => {
        const style = getComputedStyle(element);

        return { band: style.borderTopColor, outline: style.outlineColor, width: style.borderTopWidth };
      });

      expect(width, forcedColors).toBe('4px');
      expect(band, forcedColors).not.toBe(outline);
    }
  });
}

test('makes the page preview a tab stop only while there is something to scroll, and never drops its focus', async ({ page }) => {
  await page.setViewportSize({ height: 700, width: 1440 });
  await openMinimal(page);
  await pressButton(documentInspection(page).getByRole('button', { exact: true, name: 'Preview' }));
  await expect(documentInspection(page).getByRole('img', { name: /page 1/i })).toBeVisible();
  await zoomPreview(page, 'out', 2);
  await expect(previewArea(page)).toHaveAttribute('tabindex', '-1');

  await zoomPreview(page, 'in', 2);
  await expect(previewArea(page)).toHaveAttribute('tabindex', '0');
  await previewArea(page).focus();
  // A taller window has room for the whole page.
  await page.setViewportSize({ height: 1800, width: 1440 });
  await expect(previewArea(page)).toHaveAttribute('tabindex', '-1');
  await expect(previewArea(page)).toBeFocused();
});

/** Each kind of control that replaces its own phone pane with another one. */
const phonePaneOpeners: {
  control: (page: Page) => Locator;
  key?: string;
  kind: string;
  opens: 'bytes' | 'inspector';
  sample?: string;
  title?: string;
  show: (page: Page) => Promise<void>;
}[] = [
  {
    control: (page) => {
      return page.getByRole('navigation', { name: 'Document sections' }).getByRole('button', { exact: true, name: 'File structure' });
    },
    kind: 'an Explorer section',
    opens: 'inspector',
    show: (page) => {
      return phonePane(page, 'Explorer').click();
    },
    title: 'File structure',
  },
  {
    control: (page) => {
      return page.locator('[data-object-list]').getByRole('button', { name: /\b3 0 obj/ });
    },
    kind: 'an object in the Explorer',
    opens: 'inspector',
    show: (page) => {
      return phonePane(page, 'Explorer').click();
    },
  },
  {
    control: (page) => {
      return page.getByRole('complementary', { name: 'Structure explorer' }).getByRole('button', { name: /^Page 1/ });
    },
    kind: 'a page in the page tree',
    opens: 'inspector',
    show: (page) => {
      return chooseSection(page, /^Pages/);
    },
  },
  {
    control: savedBookmark,
    kind: 'a saved object',
    opens: 'inspector',
    show: async (page) => {
      await openFirstPage(page).click();
      await documentInspection(page).getByRole('button', { exact: true, name: 'Save place' }).click();
      await phonePane(page, 'Explorer').click();
    },
  },
  {
    control: savedBookmark,
    kind: 'a saved byte range',
    opens: 'bytes',
    show: async (page) => {
      await chooseSection(page, /^File structure/);
      await startXrefLink(page).click();
      await phonePane(page, 'Inspector').click();
      await documentInspection(page).getByRole('button', { exact: true, name: 'Save place' }).click();
      await phonePane(page, 'Explorer').click();
    },
  },
  {
    control: startXrefLink,
    kind: 'the startxref link',
    opens: 'bytes',
    show: (page) => {
      return chooseSection(page, /^File structure/);
    },
  },
  ...['Enter', 'Space'].map((key) => {
    return {
      control: hexViewport,
      key,
      kind: `${key} on a byte`,
      opens: 'inspector' as const,
      // The first byte of this file's cross-reference stream, which is an object.
      sample: 'compressed',
      show: async (page: Page) => {
        await chooseSection(page, /^File structure/);
        await startXrefLink(page).click();
      },
    };
  }),
];

test.describe('keyboard focus after opening another pane at 390px', () => {
  test.use({ viewport: { height: 900, width: 390 } });

  for (const { control, key = 'Enter', kind, opens, sample = 'minimal', show, title = 'Object inspector' } of phonePaneOpeners) {
    test(`moves to the ${opens === 'bytes' ? 'bytes' : "Inspector's title"} from ${kind}`, async ({ page }) => {
      await page.goto(`/?sample=${sample}`);
      await expect(openFirstPage(page)).toBeVisible();
      await show(page);
      await control(page).focus();
      await control(page).press(key);

      if (opens === 'bytes') {
        await expect(hexViewport(page)).toBeFocused();
      } else {
        await expect(documentInspection(page).locator('[tabindex="-1"]:focus')).toHaveText(title);
      }
    });
  }

  test('moves to the bytes of a file that could not be inspected', async ({ page }) => {
    await page.getByLabel('Open local PDF').setInputFiles({
      buffer: Buffer.from('not a PDF'),
      mimeType: 'application/pdf',
      name: 'broken.pdf',
    });
    await pressButton(page.getByRole('button', { exact: true, name: 'Inspect original bytes' }));
    await expect(hexViewport(page)).toBeFocused();
  });

  test('stays on the bytes while Enter is held down on a link to them', async ({ page }) => {
    await page.goto('/?sample=compressed');
    await expect(openFirstPage(page)).toBeVisible();
    await chooseSection(page, /^File structure/);
    await startXrefLink(page).focus();
    await page.keyboard.down('Enter');
    await expect(hexViewport(page)).toBeFocused();
    // A second `down` is a repeat, which would open the object at that byte and leave the bytes again.
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    await expect(hexViewport(page)).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(documentInspection(page).locator('[tabindex="-1"]:focus')).toHaveText('Object inspector');
  });

  test("stays on the pane's own button", async ({ page }) => {
    await openMinimal(page);

    for (const name of ['Explorer', 'Original bytes', 'Inspector']) {
      await pressButton(phonePane(page, name));
      await expect(phonePane(page, name)).toBeFocused();
    }
  });

  test('moves to the section or the bytes, not the title, after a mouse click', async ({ page }) => {
    await openMinimal(page);
    await chooseSection(page, /^File structure/);
    await expect(startXrefLink(page)).toBeVisible();
    await expectScrollTarget(page, sectionView(page));
    await startXrefLink(page).click();
    await expectScrollTarget(page, hexViewport(page));
  });
});

/** A section's own scroll area. An object's is its open tab panel. */
const sectionView = (page: Page) => {
  return documentInspection(page).locator('> :last-child');
};

const objectView = (page: Page) => {
  return documentInspection(page).getByRole('tabpanel');
};

const toolbarButton = (page: Page, name: string) => {
  return documentToolbar(page).getByRole('button', { exact: true, name });
};

const expectPageDownToScroll = async (page: Page, view: Locator) => {
  const before = await scrollTopOf(view);
  const outline = await outlineOf(view);

  await expect(outline).toHaveCSS('outline-style', 'none');

  if ((await clippedTabs(view)) > 1) {
    await expectFirstPressToShowTabs(page, view);
  }

  await page.keyboard.press('PageDown');
  await expect
    .poll(() => {
      return scrollTopOf(view);
    })
    .toBeGreaterThan(before);
  await expect(view).toBeInViewport();
  // Chromium and WebKit can start showing focus on a key press.
  await expect(outline).toHaveCSS('outline-style', 'none');
};

/** Each kind of click that removes or disables its own control, other than one in the Inspector that opens an object. */
const viewOpeners: {
  control: (page: Page) => Locator;
  heading: string;
  kind: string;
  sample?: string;
  show?: (page: Page) => Promise<void>;
  view: (page: Page) => Locator;
}[] = [
  {
    control: (page) => {
      return overviewFinding(page, 'issues');
    },
    heading: 'Issues',
    kind: 'a link to a section',
    view: sectionView,
  },
  {
    control: (page) => {
      return documentInspection(page).getByRole('button', { exact: true, name: 'Browse resources' });
    },
    heading: 'Resources',
    kind: 'Browse resources',
    sample: 'resources',
    show: async (page) => {
      await chooseSection(page, /^Resources/);
      await documentInspection(page).getByRole('button', { exact: true, name: '6 0 obj' }).click();
    },
    view: sectionView,
  },
  {
    control: (page) => {
      return toolbarButton(page, 'Page 1 3 0 obj');
    },
    heading: '3 0 obj',
    kind: 'a trail step for an object',
    show: async (page) => {
      await openFirstPage(page).click();
      await openReference(page, '2 0').click();
    },
    view: objectView,
  },
  {
    control: (page) => {
      return toolbarButton(page, 'Trailer');
    },
    heading: 'File structure',
    kind: 'a trail step for a section',
    show: async (page) => {
      await chooseSection(page, /^File structure/);
      await openReference(page, '1 0').click();
    },
    view: sectionView,
  },
  {
    control: (page) => {
      return toolbarButton(page, 'Back');
    },
    heading: 'Document overview',
    kind: 'the last step Back',
    show: (page) => {
      return openFirstPage(page).click();
    },
    view: sectionView,
  },
  {
    control: (page) => {
      return toolbarButton(page, 'Forward');
    },
    heading: '3 0 obj',
    kind: 'the last step Forward',
    show: async (page) => {
      await openFirstPage(page).click();
      await toolbarButton(page, 'Back').click();
    },
    view: objectView,
  },
];

for (const width of [1440, 390]) {
  test.describe(`Page Down after a mouse click removes or disables its control at ${width}px`, () => {
    // Short enough that every view opened here has to scroll.
    test.use({ viewport: { height: 360, width } });

    for (const { control, heading, kind, sample = 'minimal', show, view } of viewOpeners) {
      test(`scrolls the view opened by ${kind}`, async ({ page }) => {
        await page.goto(`/?sample=${sample}`);
        await expect(openFirstPage(page)).toBeVisible();
        await show?.(page);
        await control(page).click();
        await expect(documentInspection(page).getByRole('heading', { level: 1 })).toContainText(heading);
        await expectPageDownToScroll(page, view(page));
      });
    }

    test('scrolls the page preview, on the first visit and the next', async ({ page }) => {
      await openMinimal(page);

      // The first visit loads the preview's code after the click. The next one already has it.
      for (let visit = 0; visit < 2; visit += 1) {
        await documentInspection(page).getByRole('button', { exact: true, name: 'Page preview' }).click();
        await expect(documentInspection(page).getByRole('img', { name: /page 1/i })).toBeVisible();
        await expectPageDownToScroll(page, previewArea(page));
        await documentInspection(page).getByRole('button', { exact: true, name: 'Inspect' }).click();
      }
    });

    test('scrolls the overview after a failed preview is closed', async ({ page }) => {
      await page.route(/\/pdf-preview[^/]*\.js/, (route) => {
        return route.abort();
      });

      await openMinimal(page);
      await documentInspection(page).getByRole('button', { exact: true, name: 'Page preview' }).click();
      await documentInspection(page).getByRole('button', { exact: true, name: 'Show overview' }).click();
      await expect(documentInspection(page).getByRole('heading', { level: 1 })).toContainText('Document overview');
      await expectPageDownToScroll(page, sectionView(page));
    });

    test('leaves focus on Back while it still has a step to go', async ({ page }) => {
      await openMinimal(page);
      await openFirstPage(page).click();
      await openReference(page, '2 0').click();
      await toolbarButton(page, 'Back').click();
      await expect(documentInspection(page).getByRole('heading', { level: 1 })).toContainText('3 0 obj');
      await expect(toolbarButton(page, 'Back')).toBeEnabled();
      await expect(toolbarButton(page, 'Back')).toBeFocused();
    });
  });
}

test.describe('Page Down after a mouse click opens another pane', () => {
  test.use({ viewport: { height: 600, width: 390 } });

  for (const { control, key, kind, opens, show, title } of phonePaneOpeners) {
    // A key means it isn't a click.
    if (key) {
      continue;
    }

    test(`scrolls the view opened by ${kind} at 390px`, async ({ page }) => {
      await openMinimal(page);
      await show(page);
      await control(page).click();

      if (opens === 'bytes') {
        await expect(page.locator('[data-hex-status]')).toContainText('32 bytes selected');
        await expectPageDownToScroll(page, hexViewport(page));
      } else {
        // A title means the control opens a section, not an object.
        await expect(documentInspection(page).getByRole('heading', { level: 1 })).toContainText(title ?? '3 0 obj');
        await expectPageDownToScroll(page, title ? sectionView(page) : objectView(page));
      }
    });
  }

  test('scrolls the bytes opened by the last step Forward at 390px', async ({ page }) => {
    await openMinimal(page);
    await chooseSection(page, /^File structure/);
    await startXrefLink(page).click();
    await toolbarButton(page, 'Back').click();
    await toolbarButton(page, 'Forward').click();
    await expect(toolbarButton(page, 'Forward')).toBeDisabled();
    await expectPageDownToScroll(page, hexViewport(page));
  });

  test('outlines the bytes again when Tab returns to them', async ({ page }) => {
    const ring = page.locator('[data-hex-focus-ring]');

    await openMinimal(page);
    await chooseSection(page, /^File structure/);
    await startXrefLink(page).click();
    await expectScrollTarget(page, hexViewport(page));
    // Moving the selected byte doesn't outline them either.
    await page.keyboard.press('ArrowDown');
    await expect(page.locator('button[data-cursor]')).toBeVisible();
    await expectScrollTarget(page, hexViewport(page));
    await tabToNextControl(page);
    await expect(hexViewport(page)).not.toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(hexViewport(page)).toBeFocused();
    await expect(ring).toHaveCSS('outline-style', 'solid');
  });

  test('leaves focus alone at 1440px, where the startxref link stays', async ({ page }) => {
    await page.setViewportSize({ height: 600, width: 1440 });
    await openMinimal(page);
    await chooseSection(page, /^File structure/);
    await startXrefLink(page).click();
    await expect(page.locator('[data-hex-status]')).toContainText('32 bytes selected');
    await expect(hexViewport(page)).not.toBeFocused();
    await expect(page.locator('[data-scroll-target]')).toHaveCount(0);
  });

  test('leaves focus alone at 1440px, where the clicked object stays', async ({ page }) => {
    await page.setViewportSize({ height: 600, width: 1440 });
    await openMinimal(page);
    await page
      .locator('[data-object-list]')
      .getByRole('button', { name: /\b3 0 obj/ })
      .click();
    await expect(documentInspection(page).getByRole('heading', { level: 1 })).toContainText('3 0 obj');
    await expect(documentInspection(page).locator(':focus')).toHaveCount(0);
  });
});

test('keeps keyboard focus on a link to bytes that are already showing', async ({ page }) => {
  await openMinimal(page);
  await chooseSection(page, /^File structure/);
  await pressButton(startXrefLink(page));
  await expect(page.locator('[data-hex-status]')).toContainText('32 bytes selected');
  await expect(startXrefLink(page)).toBeFocused();
});

test('explains parsing failures and retains the reason after dismissing the banner', async ({ page }) => {
  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from('not a PDF'),
    mimeType: 'application/pdf',
    name: 'broken.pdf',
  });
  const explanation = page.getByRole('region', {
    name: 'Why structure is unavailable',
  });

  await expect(explanation).toBeVisible();
  await expect(explanation.getByRole('heading')).toHaveText('This file doesn’t look like a PDF');
  await expect(explanation).toContainText(
    'Check that you chose the right file. If you trust where it came from, try downloading it again.'
  );
  await page.getByRole('button', { exact: true, name: 'Dismiss error' }).click();
  await explanation.getByText('Technical details', { exact: true }).click();
  await expect(explanation.locator('pre')).toContainText('It has no %PDF header and no objects.');
  await page.screenshot({
    animations: 'disabled',
    fullPage: true,
    path: screenshotPath('structure-unavailable.png'),
  });
  await explanation.getByRole('button', { exact: true, name: 'Inspect original bytes' }).click();
  await expect(page.locator('[data-hex-status]')).toContainText('1 byte selected');
  await upload(page, 'minimal.pdf');
  await expect(explanation).toHaveCount(0);
});

test('says the inspection engine is unavailable when the parser worker cannot load', async ({ context, page }) => {
  await context.route('**/*pdf.worker*', (route) => {
    return route.fulfill({ body: '', status: 404 });
  });

  await page.getByLabel('Open local PDF').setInputFiles(samplePath('minimal.pdf'));
  const explanation = page.getByRole('region', { name: 'Why structure is unavailable' });

  await expect(explanation.getByRole('heading', { name: 'PDF inspection engine unavailable' })).toBeVisible();
  await expect(explanation).toContainText('does not establish a problem with your PDF');
  await explanation.getByText('Technical details', { exact: true }).click();
  await expect(explanation.locator('pre')).toHaveText('PDF parser worker failed.');
});

test('distinguishes confirmed encryption from an unknown parsing failure', async ({ page }) => {
  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(encryptedPdf().bytes),
    mimeType: 'application/pdf',
    name: 'encrypted.pdf',
  });
  await expect(page.getByRole('heading', { name: 'Document overview' })).toBeVisible();
  await expect(page.getByText('This PDF is encrypted')).toBeVisible();
  await expect(page.getByLabel('PDF password', { exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Why structure is unavailable' })).toHaveCount(0);
  await expect(page.getByRole('button', { exact: true, name: 'First page' })).toBeDisabled();
  await expect(page.getByRole('region', { exact: true, name: 'Original file bytes' })).toBeVisible();
});

test('validates hex offsets and supports keyboard byte navigation', async ({ page }) => {
  await openMinimal(page);
  const offset = page.getByRole('textbox', {
    exact: true,
    name: 'Go to offset',
  });

  await offset.fill('nope');
  await page.getByRole('button', { exact: true, name: 'Jump to offset' }).click();
  await expect(page.locator('[data-hex-status]')).toContainText('Enter a decimal offset');
  await offset.fill('999999');
  await page.getByRole('button', { exact: true, name: 'Jump to offset' }).click();
  await expect(page.locator('[data-hex-status]')).toContainText('Offset must be between');
  await offset.fill('0x0');
  await page.getByRole('button', { exact: true, name: 'Jump to offset' }).click();
  await expect(page.locator('[data-hex-status]')).toContainText('Jumped to 0x0');
  const bytes = page.getByRole('region', { name: /^Hexadecimal bytes/ });

  await expect(bytes).toBeFocused();
  await bytes.press('ArrowRight');
  await expect(page.locator('[data-hex-byte][data-cursor]')).toHaveAttribute('aria-label', /^Offset 1,/);
  await bytes.press('Enter');
  await expect(page.getByRole('status').filter({ hasText: 'no known containing object' })).toBeVisible();
  await page.getByRole('button', { name: /Offsets in hexadecimal; switch to decimal/ }).click();
  await expect(
    page.getByRole('button', {
      name: /Offsets in decimal; switch to hexadecimal/,
    })
  ).toBeVisible();
});

test.describe('in a browser set to German', () => {
  test.use({ locale: 'de-DE' });

  test('writes the offset limit without a separator, and accepts an offset with commas', async ({ page }) => {
    const bytes = Buffer.concat([await readFile(samplePath('minimal.pdf')), Buffer.alloc(400000, '\n')]);

    await page.getByLabel('Open local PDF').setInputFiles({ buffer: bytes, mimeType: 'application/pdf', name: 'padded.pdf' });
    await expect(page.getByRole('contentinfo')).toContainText('objects indexed');
    const offset = page.getByRole('textbox', { exact: true, name: 'Go to offset' });
    const status = page.locator('[data-hex-status]');

    await offset.fill('999,999');
    await offset.press('Enter');
    await expect(status).toContainText(`Offset must be between 0 and ${bytes.length - 1}.`);
    // "Copy as Markdown" writes offsets this way.
    await offset.fill('324,115');
    await offset.press('Enter');
    await expect(status).toContainText('Jumped to 0x4F213.');
    await offset.fill('324,11');
    await offset.press('Enter');
    await expect(status).toContainText('Enter a decimal offset');
  });
});

for (const colorScheme of ['light', 'dark'] as const) {
  test(`marks the selected byte in the hex view with forced colours on in ${colorScheme} mode`, async ({ page }) => {
    await page.emulateMedia({ colorScheme, forcedColors: 'active' });
    await openMinimal(page);
    const hex = page.getByRole('region', { exact: true, name: 'Original file bytes' });
    const cursor = hex.locator('button[data-cursor]');
    const textCursor = hex.locator('[data-hex-text][data-cursor]');
    // The byte's swatch comes before its object's.
    const swatch = hex.locator('[data-hex-status] [aria-hidden="true"]').first();
    const system = await page.evaluate(() => {
      const probe = document.createElement('span');

      probe.style.cssText = 'forced-color-adjust: none; background: Highlight; color: HighlightText';
      document.body.append(probe);
      const style = getComputedStyle(probe);
      // WebKit doesn't support forced-color-adjust, so there it's empty.
      const values = { adjust: style.getPropertyValue('forced-color-adjust'), backgroundColor: style.backgroundColor, color: style.color };

      probe.remove();

      return values;
    });
    const expectMarked = async () => {
      for (const cell of [cursor, textCursor]) {
        await expect(cell).toHaveCSS('background-color', system.backgroundColor);
        await expect(cell).toHaveCSS('color', system.color);
        // Without this the browser paints the page's colour behind the character.
        await expect(cell).toHaveCSS('forced-color-adjust', system.adjust);
      }

      await expect(swatch).toHaveCSS('background-color', system.backgroundColor);
    };

    // Inside the range of the object around the clicked byte.
    await hex.getByRole('button', { name: /^Offset 20,/ }).click();
    await expect(cursor).toHaveAttribute('data-selected', '');
    await expectMarked();

    // Outside the range, which stays selected.
    const offset = hex.getByRole('textbox', { exact: true, name: 'Go to offset' });

    await offset.fill('0');
    await offset.press('Enter');
    await expect(cursor).toHaveAttribute('aria-label', /^Offset 0,/);
    await expect(cursor).not.toHaveAttribute('data-selected');
    await expect(hex.locator('[data-hex-range]')).not.toHaveCount(0);
    await expectMarked();

    // Focus moved after a key press shows its outline in every engine.
    await expect(hex.locator('[data-hex-viewport]')).toBeFocused();
    await cursor.focus();
    await expect(cursor).toHaveCSS('outline-style', 'solid');
    await expect(cursor).toHaveCSS('outline-color', system.color);
  });
}

test('marks the selected byte and outlines its object in the hex view', async ({ page }) => {
  const stream = 'q Q\t(.)\r\n'.repeat(400);
  const fixture = classicPdf([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>'],
    [4, `<< /Length ${stream.length} >>\nstream\n${stream}endstream`],
  ]);
  const source = Buffer.from(fixture.bytes).toString('latin1');
  const start = source.indexOf('4 0 obj');
  const end = source.indexOf('endobj', start) + 'endobj'.length;
  const lineFeed = source.indexOf('\n', start);
  const hexOffset = (offset: number) => {
    return `0x${offset.toString(16).toUpperCase()}`;
  };

  await page.setViewportSize({ height: 1000, width: 2000 });
  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(fixture.bytes),
    mimeType: 'application/pdf',
    name: 'outline.pdf',
  });
  await expect(page.getByRole('contentinfo')).toContainText('4 objects indexed');
  const hex = page.getByRole('region', { exact: true, name: 'Original file bytes' });
  const viewport = hex.locator('[data-hex-viewport]');
  const status = hex.locator('[data-hex-status]');
  const cursor = hex.locator('button[data-cursor]');
  const textCursor = hex.locator('[data-hex-text][data-cursor]');

  await expect(hex.locator('[data-hex-spacer]')).toHaveCSS('--hex-columns', '16');
  await expect(status).toHaveText(`${fixture.bytes.length.toLocaleString('en-US')} bytes · offsets are zero-based`);
  await expect(hex.locator('[data-hex-range]')).toHaveCount(0);
  await hex.getByRole('button', { name: `Offset ${lineFeed}, byte 0A` }).click();
  await expect(status).toContainText(`0A line feed at ${hexOffset(lineFeed)}`);
  await expect(status).toContainText(
    `Object 4 0 ${hexOffset(start)}–${hexOffset(end - 1)}, ${(end - start).toLocaleString('en-US')} bytes`
  );
  await expect(hex.locator('[data-hex-head]')).toHaveText('Offset0123456789ABCDEFText');
  await expect(textCursor).toHaveText('↵');
  // One path in each column, whatever the length of the range.
  await expect(hex.locator('[data-hex-range] path')).toHaveCount(2);

  // The fill is the same in both columns and stays inside the byte's own cell.
  const fill = await cursor.evaluate((element) => {
    return getComputedStyle(element).backgroundColor;
  });

  await expect(textCursor).toHaveCSS('background-color', fill);
  const box = (await cursor.boundingBox())!;
  const next = (await hex.getByRole('button', { name: `Offset ${lineFeed + 1},` }).boundingBox())!;

  expect(box.x + box.width).toBeLessThanOrEqual(next.x);

  // Every text cell is one character wide, whichever font draws the mark.
  const cells = await hex.locator('[data-hex-text]').evaluateAll((elements) => {
    return elements.map((element) => {
      const range = document.createRange();

      range.selectNodeContents(element);

      return { glyph: range.getBoundingClientRect().width, text: element.textContent, width: element.getBoundingClientRect().width };
    });
  });

  expect(
    new Set(
      cells.map((cell) => {
        return cell.width;
      })
    ).size
  ).toBe(1);
  for (const mark of ['→', '␍', '↵']) {
    const cell = cells.find(({ text }) => {
      return text === mark;
    });

    expect(cell, mark).toBeDefined();
    expect(cell!.glyph, mark).toBeLessThanOrEqual(cell!.width + 1);
  }

  // Keys carry on from the clicked byte, and the status bar follows the HEX/DEC switch.
  await page.keyboard.press('ArrowRight');
  await expect(viewport).toBeFocused();
  await expect(cursor).toHaveAttribute('aria-label', `Offset ${lineFeed + 1}, byte 3C`);
  await expect(cursor).toHaveAttribute('aria-current', 'true');
  await expect(status).toContainText(`3C < at ${hexOffset(lineFeed + 1)}`);
  await hex.getByRole('button', { name: /switch to decimal/ }).click();
  await expect(status).toContainText(`3C < at ${lineFeed + 1}`);
  await expect(status).toContainText(`Object 4 0 ${start}–${end - 1}, `);

  // With both ends of the object out of view the outline still runs past the top and bottom of the rows.
  await viewport.evaluate((element) => {
    element.scrollTop = 2600;
  });

  await expect(cursor).toHaveCount(0);
  const [shape, view] = await Promise.all([hex.locator('[data-hex-range] path').first().boundingBox(), viewport.boundingBox()]);

  expect(shape!.y).toBeLessThan(view!.y);
  expect(shape!.y + shape!.height).toBeGreaterThan(view!.y + view!.height);
  await expect(hex.locator('[data-hex-head]')).toBeInViewport();
});

for (const colorScheme of ['light', 'dark'] as const) {
  test(`keeps selected bytes readable in ${colorScheme} mode`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    await openMinimal(page);
    const contrast = await page.evaluate(() => {
      const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
      const luminance = (token: string) => {
        context.fillStyle = getComputedStyle(document.documentElement).getPropertyValue(token);
        context.fillRect(0, 0, 1, 1);
        const [red, green, blue] = [...context.getImageData(0, 0, 1, 1).data].map((value) => {
          const channel = value / 255;

          return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
        });

        return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
      };

      return [
        ['--byte-cursor-foreground', '--byte-cursor'],
        ['--byte-range-foreground', '--byte-range'],
        ['--byte-range-muted', '--byte-range'],
        ['--byte-cursor', '--background'],
      ].map((pair) => {
        const [low, high] = pair.map(luminance).toSorted((a, b) => {
          return a - b;
        });

        return { pair: pair.join(' on '), ratio: (high + 0.05) / (low + 0.05) };
      });
    });

    for (const { pair, ratio } of contrast) {
      expect(ratio, pair).toBeGreaterThanOrEqual(4.5);
    }
  });
}

for (const colorScheme of ['light', 'dark'] as const) {
  test(`keeps the hex view focus outline above a selected range in ${colorScheme} mode`, async ({ page }) => {
    const stream = 'q Q\t(.)\r\n'.repeat(400);
    const fixture = classicPdf([
      [1, '<< /Type /Catalog /Pages 2 0 R >>'],
      [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
      [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>'],
      [4, `<< /Length ${stream.length} >>\nstream\n${stream}endstream`],
    ]);

    await page.emulateMedia({ colorScheme });
    await page.setViewportSize({ height: 1000, width: 2000 });
    await page.getByLabel('Open local PDF').setInputFiles({
      buffer: Buffer.from(fixture.bytes),
      mimeType: 'application/pdf',
      name: 'focus-outline.pdf',
    });
    await expect(page.getByRole('contentinfo')).toContainText('4 objects indexed');
    const hex = page.getByRole('region', { exact: true, name: 'Original file bytes' });
    const viewport = hex.locator('[data-hex-viewport]');
    const range = hex.locator('[data-hex-range] path').first();
    const offset = hex.getByRole('textbox', { exact: true, name: 'Go to offset' });

    await offset.fill('2000');
    await offset.press('Enter');
    await expect(viewport).toBeFocused();
    await viewport.press('Enter');
    await expect(hex.locator('[data-hex-status]')).toContainText('Object 4 0');

    for (const { columns, width } of [
      { columns: '16', width: 2000 },
      { columns: '8', width: 1440 },
    ]) {
      await page.setViewportSize({ height: 1000, width });
      await expect(hex.locator('[data-hex-spacer]')).toHaveCSS('--hex-columns', columns);

      // A whole row at the top edge, then a row partly scrolled off.
      for (const scrollTop of [2200, 2209]) {
        await viewport.evaluate((element, top) => {
          element.scrollTop = top;
        }, scrollTop);

        // The rows follow the scroll position a frame later. Wait until the range crosses both edges.
        await expect
          .poll(async () => {
            const [shape, view] = await Promise.all([range.boundingBox(), viewport.boundingBox()]);

            return shape!.y < view!.y && shape!.y + shape!.height > view!.y + view!.height;
          })
          .toBe(true);
        await expect
          .poll(() => {
            return ringGaps(viewport);
          }, `${columns} columns, scrolled to ${scrollTop}`)
          .toEqual({ bottom: 0, left: 0, right: 0, top: 0 });
      }
    }

    // The outline takes no space, so the grid and its bytes stay put without it.
    const boxes = () => {
      return Promise.all([viewport.boundingBox(), hex.locator('[data-hex-byte]').first().boundingBox()]);
    };

    const focused = await boxes();

    await offset.focus();
    await expect(viewport).not.toBeFocused();
    expect(await boxes()).toEqual(focused);
    expect((await ringGaps(viewport)).top).toBeGreaterThan(0);
  });
}

/**
 * A PDF with bytes inside and outside an object that fill the hex status bar: long offsets, and 0x17, whose name
 * "end of transmission block" is the longest. The ones outside an object are in a comment in the trailer.
 * The object stays below the 64 KiB copy limit, so Copy reaches the clipboard.
 */
const openStatusFixture = async (page: Page) => {
  const stream = 'q Q\t\x17(.)\r\n'.repeat(6000);
  const { bytes, xref } = classicPdf(
    [
      [1, '<< /Type /Catalog /Pages 2 0 R >>'],
      [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
      [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>'],
      [4, `<< /Length ${stream.length} >>\nstream\n${stream}endstream`],
    ],
    { trailer: `%${'\x17'.repeat(800)}\n` }
  ) as { bytes: Uint8Array; xref: number };

  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(bytes),
    mimeType: 'application/pdf',
    name: 'status-bar.pdf',
  });
  await expect(page.getByRole('contentinfo')).toContainText('4 objects indexed');
  const panes = page.getByRole('navigation', { name: 'Workspace pane' });

  if (await panes.isVisible()) {
    await panes.getByRole('button', { name: 'Original bytes' }).click();
  }

  const hex = page.getByRole('region', { exact: true, name: 'Original file bytes' });
  const viewport = hex.locator('[data-hex-viewport]');
  const status = hex.locator('[data-hex-status]');
  const barHeight = () => {
    return status.evaluate((element) => {
      return element.getBoundingClientRect().height;
    });
  };

  /** How many pixels of the selected byte, or of a range's first or last byte, are outside the grid. */
  const hiddenPixels = () => {
    return viewport.evaluate((element) => {
      const cursor = element.querySelector('button[data-cursor]');
      const selected = cursor ? [cursor] : [...element.querySelectorAll('button[data-selected]')];
      const [first, last] = [selected[0], selected.at(-1)];

      if (!first || !last) {
        return null;
      }

      const top = element.getBoundingClientRect().top + element.clientTop;

      return Math.round(
        Math.max(0, top - first.getBoundingClientRect().top, last.getBoundingClientRect().bottom - top - element.clientHeight)
      );
    });
  };

  /** Runs an action that has to make the status bar taller, then checks the selection is still in view. */
  const expectVisibleAfterWrap = async (label: string, action: () => Promise<unknown>) => {
    const height = await barHeight();

    await action();
    await expect.poll(barHeight, `${label}: status bar height`).toBeGreaterThan(height);
    await expect.poll(hiddenPixels, `${label}: hidden pixels`).toBe(0);
  };

  return {
    barHeight,
    expectVisibleAfterWrap,
    hex,
    hiddenPixels,
    inObject: bytes.indexOf(0x17, 50_000),
    jump: async (offset: number) => {
      const input = hex.getByRole('textbox', { exact: true, name: 'Go to offset' });

      await input.fill(`${offset}`);
      await input.press('Enter');
      await expect(hex.locator('button[data-cursor]')).toHaveAttribute('aria-label', new RegExp(`^Offset ${offset},`));
      await expect.poll(hiddenPixels).toBe(0);
    },
    lastByte: bytes.length - 1,
    outsideObjects: bytes.indexOf(0x17, xref) + 400,
    /** Scrolls so the row holding `offset` is the last one in view, with nothing of the next row showing. */
    scrollToBottomRow: async (offset: number) => {
      await viewport.evaluate((element, target) => {
        const columns = Number(getComputedStyle(element.querySelector('[data-hex-spacer]')!).getPropertyValue('--hex-columns'));

        // Chromium can go back to the position from before the bar last changed height. Scrolling away first stops that.
        element.scrollTop = 0;
        element.scrollTop = (Math.floor(target / columns) + 1) * 26 - element.clientHeight;
      }, offset);

      const byte = hex.getByRole('button', { name: `Offset ${offset},` });

      await expect(byte).toBeInViewport({ ratio: 0.99 });

      return byte;
    },
    status,
    viewport,
    xref,
  };
};

/** Holds animation frames back until the returned function runs them, as a busy browser can while it still takes input. */
const holdFrames = async (page: Page) => {
  const frames = await page.evaluateHandle(() => {
    const requestFrame = window.requestAnimationFrame;
    const cancelFrame = window.cancelAnimationFrame;
    const held = new Map<number, FrameRequestCallback>();
    let id = 0;

    // Negative, so a held frame is never mistaken for one of the browser's own.
    window.requestAnimationFrame = (callback) => {
      id -= 1;
      held.set(id, callback);

      return id;
    };

    window.cancelAnimationFrame = (frame) => {
      if (!held.delete(frame)) {
        cancelFrame.call(window, frame);
      }
    };

    return () => {
      window.requestAnimationFrame = requestFrame;

      return new Promise<void>((done) => {
        requestFrame((time) => {
          held.forEach((callback) => {
            callback(time);
          });

          // Two more frames let what the callbacks changed reach the page.
          requestFrame(() => {
            requestFrame(() => {
              done();
            });
          });
        });
      });
    };
  });

  return () => {
    return frames.evaluate((release) => {
      return release();
    });
  };
};

type StatusFixture = Awaited<ReturnType<typeof openStatusFixture>>;

for (const { action, offset, select } of [
  {
    action: 'a jump',
    offset: 30_000,
    select: (_page: Page, { jump }: StatusFixture) => {
      return jump(30_000);
    },
  },
  {
    action: 'an arrow key',
    offset: 1,
    select: (_page: Page, { viewport }: StatusFixture) => {
      return viewport.press('ArrowRight');
    },
  },
  {
    action: 'a click inside the selected object',
    offset: 400,
    select: async (page: Page, { hex, status }: StatusFixture) => {
      await page.getByRole('button', { name: 'Stream 4 0 obj' }).click();
      await expect(status).toContainText('Object 4 0');
      await hex.getByRole('button', { name: 'Offset 400,' }).click();
    },
  },
]) {
  test(`keeps the byte selected by ${action} when animation frames run late`, async ({ page }) => {
    await page.goto('/');
    const runFrames = await holdFrames(page);
    const fixture = await openStatusFixture(page);
    const cursor = fixture.hex.locator('button[data-cursor]');
    const label = new RegExp(`^Offset ${offset},`);

    await select(page, fixture);
    await expect(cursor).toHaveAttribute('aria-label', label);
    const status = await fixture.status.innerText();

    await runFrames();
    await expect(cursor).toHaveAttribute('aria-label', label);
    await expect(fixture.status).toHaveText(status, { useInnerText: true });
  });
}

/** Waits until an element has stopped scrolling, and returns where it stopped. */
const settledScrollTop = (element: Locator) => {
  return element.evaluate((node) => {
    return new Promise<number>((settle) => {
      let top = node.scrollTop;
      let since = performance.now();
      let frames = 0;

      const check = () => {
        frames += 1;

        if (node.scrollTop !== top) {
          top = node.scrollTop;
          since = performance.now();
          frames = 0;
        }

        // A slow machine can go a long time between frames, so neither is enough alone.
        if (frames >= 15 && performance.now() - since >= 300) {
          settle(top);
        } else {
          requestAnimationFrame(check);
        }
      };

      requestAnimationFrame(check);
    });
  });
};

for (const { direction, key } of [
  { direction: 1, key: 'PageDown' },
  { direction: -1, key: 'PageUp' },
]) {
  test(`keeps the selected byte in view when an arrow key follows ${key}`, async ({ page }) => {
    await page.setViewportSize({ height: 700, width: 1440 });
    await page.goto('/');
    const { hex, hiddenPixels, jump, viewport } = await openStatusFixture(page);
    const cursor = hex.locator('button[data-cursor]');

    // On its own the key scrolls most of a page and leaves the selection behind.
    await jump(30_000);
    const start = await settledScrollTop(viewport);

    await page.keyboard.press(key);
    await expect
      .poll(async () => {
        return ((await settledScrollTop(viewport)) - start) * direction;
      })
      .toBeGreaterThan(300);

    // Back to back, so the arrow key arrives before the scroll has ended.
    for (const arrow of ['ArrowDown', 'ArrowUp', 'ArrowRight']) {
      await jump(30_000);
      await settledScrollTop(viewport);
      await page.keyboard.press(key);
      await page.keyboard.press(arrow);
      await expect(cursor).not.toHaveAttribute('aria-label', /^Offset 30000,/);
      await settledScrollTop(viewport);
      await expect.poll(hiddenPixels, `${key}, ${arrow}: hidden pixels`).toBe(0);
    }

    // The grid still scrolls away from the selected byte afterwards.
    const held = await settledScrollTop(viewport);

    await viewport.hover();
    await page.mouse.wheel(0, 2000);
    await expect
      .poll(async () => {
        return (await settledScrollTop(viewport)) - held;
      })
      .toBeGreaterThan(1500);
  });
}

for (const { direction, distance } of [
  { direction: 'down', distance: 3000 },
  { direction: 'up', distance: -3000 },
]) {
  test(`keeps keyboard focus in the hex view when the selected byte is scrolled ${direction} out of view`, async ({ page }) => {
    await page.setViewportSize({ height: 900, width: 1440 });
    await page.goto('/');
    const { hex, hiddenPixels, jump, status, viewport } = await openStatusFixture(page);
    const cursor = hex.locator('button[data-cursor]');

    await jump(30_000);
    const byte = hex.getByRole('button', { name: 'Offset 30020,' });

    await byte.click();
    await expect(cursor).toHaveAttribute('aria-label', /^Offset 30020,/);
    await expect(byte).toBeFocused();
    await viewport.hover();

    // The byte keeps the focus for as long as its row is on the page.
    const start = await settledScrollTop(viewport);

    await page.mouse.wheel(0, Math.sign(distance) * 52);
    await expect
      .poll(async () => {
        return ((await settledScrollTop(viewport)) - start) * Math.sign(distance);
      })
      .toBeGreaterThan(0);
    await expect(byte).toBeFocused();
    await expect(viewport).toHaveAccessibleDescription('');

    await page.mouse.wheel(0, distance);
    await expect(byte).toHaveCount(0);
    await expect(viewport).toBeFocused();
    await expect(viewport).toHaveAccessibleDescription(/ at 0x7544$/);
    await expect(status).toContainText('at 0x7544');
    // A mouse alone never outlines the grid.
    await expect(hex.locator('[data-hex-focus-ring]')).toHaveCSS('outline-style', 'none');

    await page.keyboard.press('ArrowDown');
    await expect(cursor).toHaveAttribute('aria-label', /^Offset 30028,/);
    await expect(status).toContainText('at 0x754C');
    await expect(viewport).toHaveAccessibleDescription('');
    await expect.poll(hiddenPixels).toBe(0);
    await expect(viewport).toBeFocused();
  });
}

for (const key of ['ArrowDown', 'PageDown']) {
  test(`outlines the hex view when ${key} follows a mouse click on an empty part of it`, async ({ page }) => {
    await page.setViewportSize({ height: 900, width: 1440 });
    await page.goto('/');
    const { hex, viewport } = await openStatusFixture(page);
    const cursor = hex.locator('button[data-cursor]');
    const ring = hex.locator('[data-hex-focus-ring]');
    const { height, width } = (await viewport.boundingBox())!;

    const wheel = async (distance: number) => {
      const start = await settledScrollTop(viewport);

      await page.mouse.wheel(0, distance);
      await expect
        .poll(async () => {
          return Math.abs((await settledScrollTop(viewport)) - start);
        })
        .toBeGreaterThan(0);
    };

    // To the right of the text column.
    await viewport.click({ position: { x: width - 40, y: height / 2 } });
    await expect(viewport).toBeFocused();
    await expect(cursor).toHaveCount(0);
    await expect(ring).toHaveCSS('outline-style', 'none');
    await wheel(520);
    await expect(ring).toHaveCSS('outline-style', 'none');

    await page.keyboard.press(key);
    await expect(ring).toHaveCSS('outline-style', 'solid');
    await expect(ring).toHaveCSS('outline-width', '2px');
    await expect(viewport).toBeFocused();

    // A click on a byte takes the focus and the outline. A scroll that hands the focus back doesn't bring the outline with it.
    await settledScrollTop(viewport);
    const byte = hex.locator('[data-hex-byte]').nth(100);

    await byte.click();
    await expect(viewport).not.toBeFocused();
    await expect(ring).toHaveCSS('outline-style', 'none');
    await wheel(3000);
    await expect(viewport).toBeFocused();
    await expect(ring).toHaveCSS('outline-style', 'none');
  });
}

/** Makes Copy report that the clipboard is unavailable, the longest message the hex status bar shows. */
const failCopies = (page: Page) => {
  return page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: () => {
          return Promise.reject(new Error('Denied by the test'));
        },
      },
    });
  });
};

for (const { colorScheme, width } of [
  { colorScheme: 'light', width: 320 },
  { colorScheme: 'dark', width: 390 },
  { colorScheme: 'dark', width: 1024 },
  { colorScheme: 'light', width: 1440 },
] as const) {
  test(`keeps the selected byte in view when the hex status bar wraps at ${width}px`, async ({ page }) => {
    await failCopies(page);
    await page.emulateMedia({ colorScheme });
    await page.setViewportSize({ height: 700, width });
    await page.goto('/');
    const {
      expectVisibleAfterWrap,
      hex,
      hiddenPixels,
      inObject,
      jump,
      lastByte,
      outsideObjects,
      scrollToBottomRow,
      status,
      viewport,
      xref,
    } = await openStatusFixture(page);
    const copy = hex.getByRole('button', { exact: true, name: 'Copy selected bytes as hexadecimal' });

    // The first selection. On a small screen a click inside an object would switch to the Inspector.
    await expect(status).toHaveText(/offsets are zero-based$/);
    const first = await scrollToBottomRow(width > 900 ? inObject : outsideObjects);

    if (width < 1440) {
      await expectVisibleAfterWrap('first click', () => {
        return first.click();
      });
    } else {
      // The pane is wide enough for both parts, so only Copy wraps the bar.
      await first.click();
    }

    await expect(first).toHaveAttribute('data-cursor', '');
    await expect.poll(hiddenPixels).toBe(0);

    await expectVisibleAfterWrap('copy after a click', () => {
      return copy.click();
    });

    // Go to offset, then selecting the byte with Enter.
    await jump(lastByte);
    await viewport.press('Enter');
    await expect(status).toContainText('1 byte selected');
    await expect.poll(hiddenPixels).toBe(0);
    await scrollToBottomRow(lastByte);

    await expectVisibleAfterWrap('copy after a jump', () => {
      return copy.click();
    });

    // Names of different lengths wrap and unwrap the bar as the arrow keys move down past the bottom row.
    await (await scrollToBottomRow(outsideObjects - 450)).click();
    for (let step = 0; step < 12; step++) {
      await viewport.press(step % 2 ? 'ArrowRight' : 'ArrowDown');
      await expect.poll(hiddenPixels, `arrow key ${step}`).toBe(0);
    }

    await expectVisibleAfterWrap('copy after arrow keys', () => {
      return copy.click();
    });

    // A search match opens at the top where it can, so scroll its last byte down to the bottom row.
    await selectSearchScope(page, 'text');
    const search = page.getByRole('textbox', { exact: true, name: 'Search document' });

    await search.fill('%%EOF');
    await search.press('Enter');
    await expect(status).toContainText('5 bytes selected');
    await expect.poll(hiddenPixels).toBe(0);
    // The results cover the Copy button on smaller screens.
    await page.getByRole('button', { exact: true, name: 'Clear search' }).click();
    await scrollToBottomRow(lastByte - 1);

    await expectVisibleAfterWrap('copy after a search', () => {
      return copy.click();
    });

    // A link from another pane.
    if (width <= 900) {
      await page.getByRole('navigation', { name: 'Workspace pane' }).getByRole('button', { name: 'Explorer' }).click();
    }

    await page.getByRole('navigation', { name: 'Document sections' }).getByRole('button', { exact: true, name: 'File structure' }).click();
    await page.getByRole('button', { name: /startxref →/ }).click();
    await expect(status).toContainText('32 bytes selected');
    await expect.poll(hiddenPixels).toBe(0);
    await scrollToBottomRow(xref + 31);

    await expectVisibleAfterWrap('copy after a link', () => {
      return copy.click();
    });
  });
}

for (const { from, to } of [
  { from: 390, to: 320 },
  { from: 1440, to: 1024 },
]) {
  test(`keeps the selected byte in view when a resize from ${from}px to ${to}px wraps the hex status bar`, async ({ page }) => {
    await page.setViewportSize({ height: 700, width: from });
    const { expectVisibleAfterWrap, hex, hiddenPixels, inObject, jump, lastByte, scrollToBottomRow, status, viewport } =
      await openStatusFixture(page);

    if (from > 900) {
      await (await scrollToBottomRow(inObject)).click();
      await expect(status).toContainText('Object 4 0');
    } else {
      await jump(lastByte);
      await viewport.press('Enter');
      await expect(status).toContainText('1 byte selected');
    }

    await expect.poll(hiddenPixels).toBe(0);
    const selected = await hex.locator('button[data-cursor]').getAttribute('aria-label');

    await expectVisibleAfterWrap('resize', () => {
      return page.setViewportSize({ height: 700, width: to });
    });

    await expect(hex.locator('button[data-cursor]')).toHaveAttribute('aria-label', selected!);
  });
}

test('keeps the selected byte in view when the hex status bar wraps and unwraps within a frame', async ({ page }) => {
  await page.setViewportSize({ height: 700, width: 390 });
  const { barHeight, hex, hiddenPixels, outsideObjects, scrollToBottomRow, viewport } = await openStatusFixture(page);
  // The first 0x17 byte wraps the bar, the % before it doesn't, and the byte below the % is another 0x17.
  const first = outsideObjects - 400;

  await (await scrollToBottomRow(first)).click();
  await expect.poll(hiddenPixels).toBe(0);
  const wrapped = await barHeight();

  await viewport.press('ArrowLeft');
  await expect.poll(barHeight).toBeLessThan(wrapped);
  await viewport.press('ArrowRight');
  await expect.poll(barHeight).toBe(wrapped);
  await expect.poll(hiddenPixels).toBe(0);

  // Held arrow keys can repeat faster than a busy page paints. React renders each key in its own microtask.
  await viewport.evaluate(async (element) => {
    for (const key of ['ArrowLeft', 'ArrowDown']) {
      element.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key }));
      await Promise.resolve();
    }
  });

  await expect(hex.locator('button[data-cursor]')).toHaveAttribute('aria-label', `Offset ${first + 7}, byte 17`);
  expect(await barHeight()).toBe(wrapped);
  await expect.poll(hiddenPixels).toBe(0);
});

test('moves the bytes only when the hex status bar would cover the selected one', async ({ page }) => {
  await failCopies(page);
  await page.setViewportSize({ height: 700, width: 1440 });
  await page.goto('/');
  const { barHeight, hex, hiddenPixels, scrollToBottomRow, viewport } = await openStatusFixture(page);
  const copy = hex.getByRole('button', { exact: true, name: 'Copy selected bytes as hexadecimal' });
  const scrollTop = () => {
    return viewport.evaluate((element) => {
      return element.scrollTop;
    });
  };

  // A byte in the middle of the grid isn't covered.
  await scrollToBottomRow(50_000);
  const middle = hex.getByRole('button', { name: 'Offset 49952,' });

  await middle.click();
  const height = await barHeight();
  const before = await scrollTop();

  await copy.click();
  await expect.poll(barHeight).toBeGreaterThan(height);
  expect(await scrollTop()).toBe(before);

  // Neither is one that was scrolled out of view before the bar changed.
  await middle.click();
  await expect.poll(barHeight).toBe(height);
  await scrollToBottomRow(40_000);
  await expect(hex.locator('button[data-cursor]')).toHaveCount(0);
  const away = await scrollTop();

  await copy.click();
  await expect.poll(barHeight).toBeGreaterThan(height);
  expect(await scrollTop()).toBe(away);
  expect(await hiddenPixels()).not.toBe(0);
});

test('keeps the bytes still under a held press while the hex status bar wraps', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: () => {
          return new Promise((_resolve, reject) => {
            window.addEventListener('finish-copy', reject, { once: true });
          });
        },
      },
    });
  });

  await page.setViewportSize({ height: 700, width: 1440 });
  await page.goto('/');
  const { barHeight, hex, hiddenPixels, scrollToBottomRow } = await openStatusFixture(page);

  await (await scrollToBottomRow(50_000)).click();
  await expect.poll(hiddenPixels).toBe(0);
  await scrollToBottomRow(50_000);
  const height = await barHeight();

  await hex.getByRole('button', { exact: true, name: 'Copy selected bytes as hexadecimal' }).click();
  const pressed = hex.getByRole('button', { name: 'Offset 49992,' });
  const box = (await pressed.boundingBox())!;

  await page.mouse.move(box.x + box.width / 2, box.y + 3);
  await page.mouse.down();

  await page.evaluate(() => {
    window.dispatchEvent(new Event('finish-copy'));
  });

  await expect.poll(barHeight).toBeGreaterThan(height);
  expect((await pressed.boundingBox())!.y).toBe(box.y);
  await page.mouse.up();
  await expect(pressed).toHaveAttribute('data-cursor', '');
  await expect.poll(hiddenPixels).toBe(0);
});

/** Checks that the byte is still selected, named in the status bar and in view in rows of `columns` bytes. */
const expectKeptByte = async (
  { hex, hiddenPixels, status }: Awaited<ReturnType<typeof openStatusFixture>>,
  offset: number,
  columns: number
) => {
  await expect(hex.locator('[data-hex-spacer]')).toHaveCSS('--hex-columns', `${columns}`);
  await expect(hex.locator('button[data-cursor]')).toHaveAttribute('aria-label', `Offset ${offset}, byte 17`);
  await expect(status).toContainText(`17 end of transmission block at 0x${offset.toString(16).toUpperCase()}`);
  await expect.poll(hiddenPixels).toBe(0);
};

for (const { narrow, wide } of [
  { narrow: 1440, wide: 2000 },
  // The status bar also wraps at these narrower widths, in the same resize.
  { narrow: 1024, wide: 2000 },
  { narrow: 320, wide: 800 },
]) {
  test(`keeps the selected byte when a resize between ${wide}px and ${narrow}px changes the bytes per row`, async ({ page }) => {
    await page.setViewportSize({ height: 700, width: wide });
    const fixture = await openStatusFixture(page);
    const { hex, inObject, outsideObjects, scrollToBottomRow, viewport } = fixture;
    // On a small screen a click inside an object would switch to the Inspector.
    const offset = wide > 900 ? inObject : outsideObjects;
    const byte = hex.getByRole('button', { name: `Offset ${offset},` });

    // From the bottom row, the first visible byte alone would leave the selected one out of view in shorter rows.
    await (await scrollToBottomRow(offset)).click();
    await expectKeptByte(fixture, offset, 16);

    for (const [width, columns] of [
      [narrow, 8],
      [wide, 16],
      [narrow, 8],
    ]) {
      await page.setViewportSize({ height: 700, width });
      await expectKeptByte(fixture, offset, columns);
      await expect(byte).toBeFocused();
    }

    // The arrow keys carry on from the byte and focus the grid, which then keeps the focus.
    await page.keyboard.press('ArrowRight');
    const next = hex.locator('button[data-cursor]');

    await expect(next).toHaveAttribute('aria-label', new RegExp(`^Offset ${offset + 1},`));
    await page.setViewportSize({ height: 700, width: wide });
    await expect(hex.locator('[data-hex-spacer]')).toHaveCSS('--hex-columns', '16');
    await expect(next).toHaveAttribute('aria-label', new RegExp(`^Offset ${offset + 1},`));
    await expect(viewport).toBeFocused();
  });
}

test('keeps the selected byte when resizing the pane changes the bytes per row', async ({ page }) => {
  await page.setViewportSize({ height: 700, width: 1720 });
  const fixture = await openStatusFixture(page);
  const { inObject, scrollToBottomRow } = fixture;
  const divider = page.locator('[data-workspace="desktop"]').getByRole('separator').last();
  const drag = async (distance: number) => {
    const handle = (await divider.boundingBox())!;
    const [x, y] = [handle.x + handle.width / 2, handle.y + handle.height / 2];

    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + distance, y, { steps: 8 });
    await page.mouse.up();
  };

  await (await scrollToBottomRow(inObject)).click();
  await expectKeptByte(fixture, inObject, 8);

  await drag(-200);
  await expectKeptByte(fixture, inObject, 16);
  await scrollToBottomRow(inObject);
  await drag(200);
  await expectKeptByte(fixture, inObject, 8);

  await divider.focus();
  await page.keyboard.press('ArrowLeft');
  await expectKeptByte(fixture, inObject, 16);
  await scrollToBottomRow(inObject);
  await page.keyboard.press('ArrowRight');
  await expectKeptByte(fixture, inObject, 8);
  await expect(divider).toBeFocused();
});

test('keeps the place in the file when the selected byte was scrolled away before the bytes per row change', async ({ page }) => {
  await page.setViewportSize({ height: 700, width: 2000 });
  const { hex, inObject, scrollToBottomRow, status, viewport } = await openStatusFixture(page);

  await (await scrollToBottomRow(inObject)).click();
  await expect(status).toContainText('17 end of transmission block');

  await viewport.evaluate((element) => {
    element.scrollTop = 26 * 1000;
  });

  await expect(hex.getByRole('button', { name: 'Offset 16000,' })).toBeInViewport();
  await page.setViewportSize({ height: 700, width: 1440 });
  await expect(hex.locator('[data-hex-spacer]')).toHaveCSS('--hex-columns', '8');
  await expect
    .poll(() => {
      return viewport.evaluate((element) => {
        return element.scrollTop;
      });
    })
    .toBe(26 * 2000);
  await expect(status).toContainText('17 end of transmission block');
});

test('clears the selected byte for another object after the bytes per row change', async ({ page }) => {
  await page.setViewportSize({ height: 700, width: 1440 });
  const fixture = await openStatusFixture(page);
  const { hex, inObject, scrollToBottomRow, status } = fixture;

  await (await scrollToBottomRow(inObject)).click();
  await page.setViewportSize({ height: 700, width: 2000 });
  await expectKeptByte(fixture, inObject, 16);

  await page
    .getByRole('complementary', { name: 'Structure explorer' })
    .getByRole('button', { name: /\b3 0 obj/ })
    .click();
  await expect(status).toContainText('Object 3 0');
  await expect(hex.locator('button[data-cursor]')).toHaveCount(0);
  await expect(status).not.toContainText('end of transmission block');

  await page.setViewportSize({ height: 700, width: 1440 });
  await expect(hex.locator('[data-hex-spacer]')).toHaveCSS('--hex-columns', '8');
  await expect(hex.locator('button[data-cursor]')).toHaveCount(0);
  await expect(status).toContainText('Object 3 0');
});

for (const { columns, width } of [
  { columns: 8, width: 390 },
  { columns: 16, width: 800 },
]) {
  test(`keeps the selected byte when switching panes at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ height: 700, width });
    const fixture = await openStatusFixture(page);
    const { hex, inObject, scrollToBottomRow, status, viewport } = fixture;
    const heading = documentInspection(page).getByRole('heading', { level: 1 });

    // The click opens the byte's object in the Inspector.
    await (await scrollToBottomRow(inObject)).click();
    await expect(heading).toContainText('4 0 obj');
    await phonePane(page, 'Original bytes').click();
    await expectKeptByte(fixture, inObject, columns);
    await expect(status).toContainText('Object 4 0');
    const top = await scrollTopOf(viewport);

    for (const name of ['Explorer', 'Inspector']) {
      await phonePane(page, name).click();
      await expect(viewport).toBeHidden();
      await phonePane(page, 'Original bytes').click();
      await expectKeptByte(fixture, inObject, columns);
      expect(await scrollTopOf(viewport)).toBe(top);
    }

    await phonePane(page, 'Explorer').click();
    await page
      .getByRole('complementary', { name: 'Structure explorer' })
      .getByRole('button', { name: /\b3 0 obj/ })
      .click();
    await expect(heading).toContainText('3 0 obj');
    await phonePane(page, 'Original bytes').click();
    await expect(status).toContainText('Object 3 0');
    await expect(hex.locator('button[data-cursor]')).toHaveCount(0);
    await expect(status).not.toContainText('end of transmission block');
    await expect(hex.locator('button[data-selected]').first()).toBeInViewport();
  });
}

test('hides the bytes from assistive technology and Tab while another pane shows', async ({ page }) => {
  await page.setViewportSize({ height: 700, width: 390 });
  await openStatusFixture(page);
  const bytes = page.locator('[data-pane="bytes"]');
  const exposed = page.getByRole('region', { name: /^(?:Original file bytes|Hexadecimal bytes)/ });

  await expect(exposed).toHaveCount(2);

  for (const name of ['Explorer', 'Inspector']) {
    await phonePane(page, name).click();
    await expect(bytes).toHaveAttribute('inert', '');
    await expect(bytes).toBeHidden();
    await expect(exposed).toHaveCount(0);

    // Enough steps to go through the pane, the footer and the header.
    await phonePane(page, name).focus();
    for (let step = 0; step < 30; step += 1) {
      await tabToNextControl(page);
      await expect(bytes.locator(':focus')).toHaveCount(0);
    }
  }

  await phonePane(page, 'Original bytes').click();
  await expect(exposed).toHaveCount(2);
  await expect(bytes).not.toHaveAttribute('inert');
});

for (const from of [800, 1440]) {
  const widths = from === 800 ? [1440, 800, 1440] : [800, 1440, 800];
  const columnsAt = (width: number) => {
    return width === 800 ? 16 : 8;
  };

  test(`keeps the selected byte and focus when a resize from ${from}px crosses 900px`, async ({ page }) => {
    await page.setViewportSize({ height: 700, width: from });
    const fixture = await openStatusFixture(page);
    const { hex, hiddenPixels, inObject, jump, outsideObjects, scrollToBottomRow, status, viewport } = fixture;
    // On a small screen a click inside an object would switch to the Inspector.
    const offset = from === 800 ? outsideObjects : inObject;
    const byte = hex.getByRole('button', { name: `Offset ${offset},` });

    await (await scrollToBottomRow(offset)).click();
    await expectKeptByte(fixture, offset, columnsAt(from));
    // WebKit on macOS doesn't focus a button that is clicked.
    await byte.focus();

    for (const width of widths) {
      await page.setViewportSize({ height: 700, width });
      await expectKeptByte(fixture, offset, columnsAt(width));
      await expect(byte).toBeFocused();
    }

    // Go to offset focuses the grid itself.
    await jump(30_000);

    for (const width of widths.toReversed()) {
      await page.setViewportSize({ height: 700, width });
      await expect(hex.locator('[data-hex-spacer]')).toHaveCSS('--hex-columns', `${columnsAt(width)}`);
      await expect(hex.locator('button[data-cursor]')).toHaveAttribute('aria-label', /^Offset 30000,/);
      await expect(status).toContainText('at 0x7530');
      await expect.poll(hiddenPixels).toBe(0);
      await expect(viewport).toBeFocused();
    }

    await page.keyboard.press('ArrowRight');
    await expect(hex.locator('button[data-cursor]')).toHaveAttribute('aria-label', /^Offset 30001,/);
  });
}

test('clears the selected byte for another object after a resize across 900px', async ({ page }) => {
  await page.setViewportSize({ height: 700, width: 800 });
  const fixture = await openStatusFixture(page);
  const { hex, outsideObjects, scrollToBottomRow, status } = fixture;

  await (await scrollToBottomRow(outsideObjects)).click();
  await page.setViewportSize({ height: 700, width: 1440 });
  await expectKeptByte(fixture, outsideObjects, 8);
  await page
    .getByRole('complementary', { name: 'Structure explorer' })
    .getByRole('button', { name: /\b3 0 obj/ })
    .click();
  await expect(status).toContainText('Object 3 0');
  await expect(hex.locator('button[data-cursor]')).toHaveCount(0);

  await page.setViewportSize({ height: 700, width: 800 });
  await phonePane(page, 'Original bytes').click();
  await expect(status).toContainText('Object 3 0');
  await expect(hex.locator('button[data-cursor]')).toHaveCount(0);
});

test('keeps the selected byte and the scroll position when another tab of the same object is chosen', async ({ page }) => {
  await page.setViewportSize({ height: 900, width: 1440 });
  await upload(page, 'oversized-image.pdf');
  const hex = page.getByRole('region', { exact: true, name: 'Original file bytes' });
  const viewport = hex.locator('[data-hex-viewport]');
  const status = hex.locator('[data-hex-status]');
  const cursor = hex.locator('button[data-cursor]');
  const inspection = documentInspection(page);
  const input = hex.getByRole('textbox', { exact: true, name: 'Go to offset' });

  await input.fill('30000');
  await input.press('Enter');
  await hex.getByRole('button', { name: 'Offset 30000,' }).click();
  await expect(inspection.getByRole('heading', { level: 1 })).toContainText('6 0 obj');
  await expect(status).toContainText('Object 6 0');

  // Off the top row, so a view that scrolls to the byte again is noticed too.
  await viewport.evaluate((element) => {
    element.scrollTop -= 78;
  });

  const top = await scrollTopOf(viewport);
  const expectKept = async () => {
    await expect(cursor).toHaveAttribute('aria-label', /^Offset 30000,/);
    await expect(cursor).toBeInViewport();
    await expect(status).toContainText('at 0x7530');
    await expect(status).toContainText('Object 6 0');
    expect(await scrollTopOf(viewport)).toBe(top);
  };

  for (const name of ['Source', 'Raw stream', 'Properties']) {
    await inspection.getByRole('tab', { exact: true, name }).click();
    await expect(inspection.getByRole('tabpanel', { exact: true, name })).toBeVisible();
    await expectKept();
  }

  await page.getByRole('button', { exact: true, name: 'Back' }).click();
  await expect(inspection.getByRole('tabpanel', { exact: true, name: 'Raw stream' })).toBeVisible();
  await expectKept();

  await page
    .getByRole('complementary', { name: 'Structure explorer' })
    .getByRole('button', { name: /\b3 0 obj/ })
    .click();
  await expect(status).toContainText('Object 3 0');
  await expect(cursor).toHaveCount(0);
  await expect(status).not.toContainText('at 0x');
  await expect(hex.locator('button[data-selected]').first()).toBeInViewport();

  // Without a selected byte the scroll position stays too, and the byte doesn't come back.
  await viewport.evaluate((element) => {
    element.scrollTop = 2600;
  });

  await inspection.getByRole('tab', { exact: true, name: 'Source' }).click();
  await expect(inspection.getByRole('tabpanel', { exact: true, name: 'Source' })).toBeVisible();
  await expect(cursor).toHaveCount(0);
  expect(await scrollTopOf(viewport)).toBe(2600);
});

test('keeps a selected byte outside every object when another tab of the open object is chosen', async ({ page }) => {
  await page.setViewportSize({ height: 700, width: 1440 });
  const fixture = await openStatusFixture(page);
  const { outsideObjects, scrollToBottomRow, viewport } = fixture;
  const inspection = documentInspection(page);

  await page
    .getByRole('complementary', { name: 'Structure explorer' })
    .getByRole('button', { name: /\b3 0 obj/ })
    .click();
  await (await scrollToBottomRow(outsideObjects)).click();
  await expect(inspection.getByRole('heading', { level: 1 })).toContainText('3 0 obj');
  await expectKeptByte(fixture, outsideObjects, 8);
  const top = await scrollTopOf(viewport);

  await inspection.getByRole('tab', { exact: true, name: 'Source' }).click();
  await expect(inspection.getByRole('tabpanel', { exact: true, name: 'Source' })).toBeVisible();
  await expectKeptByte(fixture, outsideObjects, 8);
  expect(await scrollTopOf(viewport)).toBe(top);
});

test('clears the selected byte for another object in the same object stream', async ({ page }) => {
  await page.setViewportSize({ height: 700, width: 1440 });
  await upload(page, 'compressed.pdf');
  const hex = page.getByRole('region', { exact: true, name: 'Original file bytes' });
  const cursor = hex.locator('button[data-cursor]');
  const status = hex.locator('[data-hex-status]');
  const explorer = page.getByRole('complementary', { name: 'Structure explorer' });
  const inspection = documentInspection(page);

  await explorer.getByRole('button', { name: /\b1 0 obj/ }).click();
  await expect(status).toContainText('Object ');
  // Both objects select the bytes of the stream that holds them, so the ranges are the same.
  const container = /Object \d+ 0/.exec(await status.innerText())![0];

  expect(container).not.toBe('Object 1 0');
  await hex.locator('[data-hex-viewport]').focus();
  await page.keyboard.press('ArrowRight');
  await expect(cursor).toHaveCount(1);
  await inspection.getByRole('tab', { exact: true, name: 'Source' }).click();
  await expect(cursor).toHaveCount(1);
  await explorer.getByRole('button', { name: /\b2 0 obj/ }).click();
  await expect(inspection.getByRole('heading', { level: 1 })).toContainText('2 0 obj');
  await expect(status).toContainText(container);
  await expect(cursor).toHaveCount(0);
});

test('keeps a search match in view when a resize changes the bytes per row', async ({ page }) => {
  await page.setViewportSize({ height: 700, width: 2000 });
  const { hex, hiddenPixels, scrollToBottomRow, status } = await openStatusFixture(page);
  const search = page.getByRole('textbox', { exact: true, name: 'Search document' });
  const selected = hex.locator('button[data-selected]');

  await selectSearchScope(page, 'text');
  await search.fill('endstream');
  await search.press('Enter');
  await expect(status).toContainText('9 bytes selected');
  await expect(hex.locator('[data-hex-spacer]')).toHaveCSS('--hex-columns', '16');
  const lastByte = Number((await selected.last().getAttribute('aria-label'))!.match(/^Offset (\d+),/)![1]);

  await scrollToBottomRow(lastByte);

  for (const [width, columns] of [
    [1440, 8],
    // The match opened Original bytes, so that pane shows here too.
    [800, 16],
    [1440, 8],
  ]) {
    await page.setViewportSize({ height: 700, width });
    await expect(hex.locator('[data-hex-spacer]')).toHaveCSS('--hex-columns', `${columns}`);
    await expect(selected).toHaveCount(9);
    await expect(status).toContainText('9 bytes selected');
    await expect.poll(hiddenPixels, `${width}px`).toBe(0);
  }
});

test('keeps the pane sizes when a resize goes below 900px and back', async ({ page }) => {
  await page.setViewportSize({ height: 700, width: 1440 });
  await openStatusFixture(page);
  const bytes = page.locator('[data-pane="bytes"]');
  const width = async () => {
    return Math.round((await bytes.boundingBox())!.width);
  };

  const before = await width();

  await page.locator('[data-workspace="desktop"]').getByRole('separator').last().focus();
  await page.keyboard.press('ArrowLeft');
  await expect.poll(width).toBeGreaterThan(before);
  const resized = await width();

  await page.setViewportSize({ height: 700, width: 800 });
  await phonePane(page, 'Original bytes').click();
  await expect.poll(width).toBe(800);
  await page.setViewportSize({ height: 700, width: 1440 });
  await expect.poll(width).toBe(resized);
});

for (const widths of ['default', 'dragged']) {
  test(`keeps the ${widths} pane widths after several resizes at 900px and below`, async ({ page }) => {
    await page.setViewportSize({ height: 700, width: 1280 });
    await openMinimal(page);
    const paneWidths = () => {
      return page.locator('[data-pane]').evaluateAll((panes) => {
        return panes.map((pane) => {
          return Math.round(pane.getBoundingClientRect().width);
        });
      });
    };

    const defaults = await paneWidths();

    if (widths === 'dragged') {
      const { x } = (await paneDivider(page, 'first').boundingBox())!;

      await page.mouse.move(x, 350);
      await page.mouse.down();
      await page.mouse.move(x + 80, 350, { steps: 8 });
      await page.mouse.up();
      await expect.poll(paneWidths).not.toEqual(defaults);
    }

    const before = await paneWidths();

    // The panes have to settle at each width: resizes in one frame would count as one.
    for (const width of [850, 840, 390, 1280, 850, 840, 1280]) {
      await crossTo(page, width);
      await waitFrames(page);

      if (width > 900) {
        expect(await paneWidths()).toEqual(before);
      }
    }
  });
}

test('keeps a clicked byte in place while selecting its containing object', async ({ page }) => {
  const data = 'x'.repeat(20000);
  const fixture = classicPdf([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>'],
    [4, `<< /Length ${data.length} >>\nstream\n${data}\nendstream`],
  ]);

  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(fixture.bytes),
    mimeType: 'application/pdf',
    name: 'long-stream.pdf',
  });
  await expect(page.getByRole('contentinfo')).toContainText('4 objects indexed');
  const viewport = page.locator('[data-hex-viewport]');

  await viewport.evaluate((element) => {
    element.scrollTop = 2600;
  });

  const chooseMiddleByte = () => {
    return viewport.evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      const target = Array.from(element.querySelectorAll('button[data-hex-byte]')).find((byteElement) => {
        const rect = byteElement.getBoundingClientRect();

        return rect.top > bounds.top + bounds.height / 2 && rect.bottom < bounds.bottom;
      });

      return target
        ? {
            label: target.getAttribute('aria-label')!,
            top: target.getBoundingClientRect().top,
          }
        : null;
    });
  };

  // Wait for the virtualized rows to reflect the scrolled viewport.
  await expect
    .poll(() => {
      return viewport.evaluate((element) => {
        return element.scrollTop;
      });
    })
    .toBe(2600);
  await expect.poll(chooseMiddleByte).not.toBeNull();
  const target = (await chooseMiddleByte())!;
  const byte = page.getByRole('button', { exact: true, name: target.label });

  await byte.click();
  await expect(page.getByRole('heading', { name: /4 0\s+obj/ })).toBeVisible();
  await expect
    .poll(() => {
      return viewport.evaluate((element) => {
        return element.scrollTop;
      });
    })
    .toBe(2600);
  await expect
    .poll(() => {
      return byte.evaluate((element) => {
        return element.getBoundingClientRect().top;
      });
    })
    .toBeCloseTo(target.top, 0);
  await expect(byte).toHaveAttribute('data-cursor', '');
  // Keyboard selection inside the same object should preserve the viewport too.
  await viewport.focus();
  await viewport.press('ArrowDown');
  await viewport.press('Enter');
  await expect
    .poll(() => {
      return viewport.evaluate((element) => {
        return element.scrollTop;
      });
    })
    .toBe(2600);
  // External object navigation should still reveal its original file range.
  await page
    .getByRole('navigation', { name: 'Document sections' })
    .getByRole('button', { exact: true, name: 'Document catalogue' })
    .click();
  await expect(page.getByRole('heading', { name: /1 0\s+obj/ })).toBeVisible();
  await expect
    .poll(() => {
      return viewport.evaluate((element) => {
        return element.scrollTop;
      });
    })
    .toBeLessThan(2600);
});

test('keeps exploration paths and expands cyclic references without leaving the object', async ({ page }) => {
  await openMinimal(page);
  await page.getByRole('button', { exact: true, name: 'First page' }).click();
  const inspector = page.getByRole('region', {
    exact: true,
    name: 'Object inspector',
  });

  await inspector.getByText('Expand 2 0 inline', { exact: true }).click();
  await expect(inspector).toContainText('already in this path');
  await expect(page.getByRole('heading', { name: /3 0\s+obj/ })).toBeVisible();
  await inspector.getByRole('button', { exact: true, name: '4 0 R' }).first().click();
  const trail = page.getByRole('navigation', { name: 'Exploration trail' });

  await expect(trail).toContainText('Page 1');
  await expect(trail).toContainText('/Contents');
  await expect(trail).toContainText('4 0 obj');
  await page.getByRole('button', { exact: true, name: 'Back' }).click();
  await expect(trail).not.toContainText('/Contents');
  await page.getByRole('button', { exact: true, name: 'Forward' }).click();
  await expect(trail).toContainText('/Contents');
  await trail.getByRole('button', { exact: true, name: 'Page 1 3 0 obj' }).click();
  await expect(page.getByRole('heading', { name: /3 0\s+obj/ })).toBeVisible();
});

test('heads opened objects and their trail steps with their names, on one line at 390px', async ({ page }) => {
  const arabic = 'خط عربي طويل جدا للاختبار والتجربة';
  const text = (value: string) => {
    return `<FEFF${Array.from(value, (character) => {
      return character.charCodeAt(0).toString(16).padStart(4, '0');
    }).join('')}>`;
  };

  const { bytes } = classicPdf([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 99 99] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> >>'],
    [4, `<< /Type /Font /Subtype /Type1 /BaseFont ${text(arabic)} >>`],
    [5, `<< /Type /Font /Subtype /Type1 /BaseFont ${text(`inv\u202E${'A'.repeat(300)}`)} >>`],
  ]);

  await page.setViewportSize({ height: 844, width: 390 });
  await page.getByLabel('Open local PDF').setInputFiles({ buffer: Buffer.from(bytes), mimeType: 'application/pdf', name: 'names.pdf' });
  await page.getByRole('button', { exact: true, name: 'First page' }).click();
  const inspector = page.getByRole('region', { name: 'Object inspector' });
  const trail = page.getByRole('navigation', { name: 'Exploration trail' });
  const step = trail.locator('[aria-current]');
  const { height } = (await documentToolbar(page).boundingBox())!;

  await expect(inspector.getByRole('heading', { exact: true, level: 1, name: 'Page 1 3 0 obj' })).toBeVisible();

  for (const [id, name] of [
    ['4 0', arabic],
    ['5 0', `inv⟨U+202E⟩${'A'.repeat(196)}…`],
  ]) {
    await inspector
      .getByRole('button', { exact: true, name: `${id} R` })
      .first()
      .click();
    await expect(inspector.getByRole('heading', { exact: true, level: 1, name: `${name} ${id} obj` })).toBeVisible();
    await expect(step).toHaveText(`${name} ${id} obj`);

    // The open step is in view, with its whole number, and the toolbar is no taller.
    for (const part of [step, step.getByText(`${id} obj`, { exact: true })]) {
      const [box, area] = [(await part.boundingBox())!, (await trail.boundingBox())!];

      expect(box.x).toBeGreaterThanOrEqual(area.x - 1);
      expect(box.x + box.width).toBeLessThanOrEqual(area.x + area.width + 1);
    }

    expect((await documentToolbar(page).boundingBox())!.height).toBe(height);
    await page.getByRole('button', { exact: true, name: 'Save place' }).click();
    await page.getByRole('button', { exact: true, name: 'Back' }).click();
    await expect(step).toHaveText('Page 1 3 0 obj');
  }

  await page.goForward();
  await expect(step).toContainText('5 0 obj');
  await trail.getByRole('button', { exact: true, name: '/Font' }).click();
  await expect(inspector.getByRole('heading', { level: 1, name: 'Page 1 3 0 obj' })).toBeVisible();

  // Names from the file stay out of the browser's storage, its history and the address.
  const kept = await page.evaluate(() => {
    return JSON.stringify([{ ...localStorage }, { ...sessionStorage }, window.history.state, window.location.href, document.title]);
  });

  expect(kept).toContain('5 0 obj');
  expect(kept).not.toMatch(/خط|inv|AAAA/);
});

test('heads an attachment with its filename on its card and once opened', async ({ page }) => {
  await upload(page, 'hidden-attachment.pdf');
  await page
    .getByRole('navigation', { name: 'Document sections' })
    .getByRole('button', { name: /^Resources/ })
    .click();
  const card = page.getByRole('article').filter({ hasText: 'Filespec' });
  const name = (await card.getByRole('heading').textContent())!;

  expect(name).toMatch(/\.\w+$/);
  await expect(card).toHaveAccessibleDescription('Attachment · Filespec');
  await card.getByRole('button', { name: / obj$/ }).click();
  await expect(page.getByRole('region', { name: 'Object inspector' }).getByRole('heading', { level: 1 })).toHaveText(`${name} 6 0 obj`);
  await expect(page.getByRole('navigation', { name: 'Exploration trail' })).toHaveText(`${name} 6 0 obj`);
});

test('shows the same preview or reason in an opened image as on its card', async ({ page }) => {
  const inspector = page.getByRole('region', { name: 'Object inspector' });
  const openImage = async () => {
    await page
      .getByRole('navigation', { name: 'Document sections' })
      .getByRole('button', { name: /^Resources/ })
      .click();
    const card = page
      .getByRole('article')
      .filter({ has: page.locator('[data-image-file-size]') })
      .first();
    const shown = card.getByRole('img', { name: /^Image object/ }).or(card.getByText(/^This image can't be previewed or saved: /));

    await expect(shown).toBeVisible();
    const texts = [await shown.textContent(), await card.getByText(/^Takes up/).textContent()];

    await card.getByRole('button', { name: / obj$/ }).click();

    return texts;
  };

  await upload(page, 'resources.pdf');
  const [, size] = await openImage();

  await expect(inspector.getByRole('img', { name: /^Image object/ })).toBeVisible();
  await expect(inspector.getByText(size!, { exact: true })).toBeVisible();

  const { bytes } = classicPdf([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 99 99] /Resources << /XObject << /Im1 4 0 R >> >> >>'],
    [4, '<< /Type /XObject /Subtype /Image /Width 9 /Height 9 /Filter /JPXDecode /Length 1 >>\nstream\nx\nendstream'],
  ]);

  await page.getByLabel('Open local PDF').setInputFiles({ buffer: Buffer.from(bytes), mimeType: 'application/pdf', name: 'jpx.pdf' });
  await expect(page.locator('[data-filename]')).toContainText('jpx.pdf');
  await expect(page.getByRole('contentinfo')).toContainText('4 objects indexed');
  const [reason] = await openImage();

  await expect(inspector.getByText(reason!, { exact: true })).toBeVisible();
  await expect(inspector.getByRole('heading', { exact: true, level: 1, name: '9 × 9 image 4 0 obj' })).toBeVisible();
});

test('leaves no empty strip above a search without results', async ({ page }) => {
  await openMinimal(page);
  await page.getByRole('textbox', { exact: true, name: 'Search document' }).fill('zzzz');
  await page.keyboard.press('Enter');
  await expect(page.getByText('No results for “zzzz”')).toBeVisible();
  await expect(page.locator('[data-search-matches]')).toHaveCount(0);
});

test('saves objects and byte ranges with notes and restores them for the same PDF', async ({ page }) => {
  await openMinimal(page);
  await page.getByRole('button', { exact: true, name: 'First page' }).click();
  await page.getByRole('button', { exact: true, name: 'Save place' }).click();
  const bookmarks = page.getByRole('region', { name: 'Saved places' });

  await bookmarks.getByRole('textbox', { name: 'Note for Page 1 · 3 0 obj' }).fill('Check inherited fonts');
  await page.getByRole('button', { exact: true, name: '4 0 R' }).first().click();
  await bookmarks.getByRole('button', { exact: true, name: 'Page 1 · 3 0 obj' }).click();
  await expect(page.getByRole('heading', { name: /3 0\s+obj/ })).toBeVisible();
  await expect(bookmarks.getByRole('textbox')).toHaveValue('Check inherited fonts');
  await page.getByRole('textbox', { exact: true, name: 'Go to offset' }).fill('0');
  await page.getByRole('button', { exact: true, name: 'Jump to offset' }).click();
  await page.getByRole('button', { exact: true, name: 'Offset 0, byte 25' }).click();
  await page.getByRole('button', { exact: true, name: 'Save place' }).click();
  await page.getByRole('button', { exact: true, name: '4 0 R' }).first().click();
  await bookmarks.getByRole('button', { name: /^Bytes 0x0/ }).click();
  await expect(page.locator('[data-hex-status]')).toContainText('1 byte selected');
  await upload(page, 'resources.pdf');
  await expect(bookmarks.getByRole('textbox')).toHaveCount(0);
  await expectBrowserStep(page, 0);
  await page.reload();
  const data = await (await import('node:fs/promises')).readFile(samplePath('minimal.pdf'));

  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: data,
    mimeType: 'application/pdf',
    name: 'renamed.pdf',
  });
  await expect(bookmarks.getByRole('textbox', { name: 'Note for Page 1 · 3 0 obj' })).toHaveValue('Check inherited fonts');
  // The panes shift when indexing ends, which can move a click off its target.
  await expect(page.getByRole('contentinfo')).toContainText('objects indexed');
  await bookmarks.getByRole('button', { name: /^Bytes 0x0/ }).click();
  await expect(page.locator('[data-hex-status]')).toContainText('1 byte selected');
  await bookmarks.getByRole('button', { name: 'Remove saved place Page 1 · 3 0 obj' }).click();
  await expect(bookmarks.getByRole('textbox')).toHaveCount(1);
  await page.reload();
  await upload(page, 'minimal.pdf');
  await expect(bookmarks.getByRole('textbox')).toHaveCount(1);
  // A different PDF with an identical filename must not inherit the saved places.
  const other = await (await import('node:fs/promises')).readFile(samplePath('resources.pdf'));

  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: other,
    mimeType: 'application/pdf',
    name: 'minimal.pdf',
  });
  // Saved places load before indexing ends, so a count of 0 earlier could pass before they load.
  await expect(page.getByRole('contentinfo')).toContainText('10 objects indexed');
  await expect(bookmarks.getByRole('textbox')).toHaveCount(0);
});

test('writes offsets in the comparison with capitals', async ({ page }) => {
  await openMinimal(page);
  await page
    .getByRole('navigation', { name: 'Document sections' })
    .getByRole('button', { exact: true, name: 'Document catalogue' })
    .click();
  await page.getByRole('button', { exact: true, name: 'Pin to compare' }).click();
  await expect(page.getByRole('region', { name: 'Object comparison' })).toContainText('Original file · 0xF ·');
});

test('pins an object and compares typed dictionary differences', async ({ page }) => {
  await openMinimal(page);
  await page.getByRole('button', { exact: true, name: 'First page' }).click();
  await page.getByRole('button', { exact: true, name: 'Pin to compare' }).click();
  await page.getByRole('button', { exact: true, name: '4 0 R' }).first().click();
  const comparison = page.getByRole('region', { name: 'Object comparison' });

  await expect(comparison).toContainText('3 0');
  await expect(comparison).toContainText('4 0');
  await expect(comparison).toContainText('removed');
  await expect(comparison).toContainText('added');
  const divider = page.getByRole('separator', {
    name: 'Resize comparison and inspector',
  });
  const initial = await comparison.boundingBox();

  await divider.focus();
  await page.keyboard.press('ArrowDown');
  await expect
    .poll(async () => {
      return (await comparison.boundingBox())!.height;
    })
    .toBeGreaterThan(initial!.height);
  const handle = (await divider.boundingBox())!;

  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2 + 60, { steps: 8 });
  await page.mouse.up();
  await expect
    .poll(async () => {
      return (await comparison.boundingBox())!.height;
    })
    .toBeGreaterThan(initial!.height + 40);
  expect(
    await comparison.evaluate((el) => {
      return el.scrollHeight > el.clientHeight && getComputedStyle(el).overflowY === 'auto';
    })
  ).toBe(true);
  await comparison.getByRole('checkbox', { name: 'Show differences only' }).check();
  await page.screenshot({
    animations: 'disabled',
    fullPage: true,
    path: screenshotPath('object-comparison.png'),
  });
  await page.setViewportSize({ height: 844, width: 390 });
  await expect(comparison).toBeVisible();
  expect(
    await page.evaluate(() => {
      return document.documentElement.scrollWidth <= window.innerWidth;
    })
  ).toBe(true);
  await page.screenshot({
    animations: 'disabled',
    fullPage: true,
    path: screenshotPath('comparison-mobile.png'),
  });
  await comparison.getByRole('button', { name: /Unpin/ }).click();
  await expect(comparison).toHaveCount(0);
});

test('explains decoded instructions and follows resources in their page context', async ({ page }) => {
  await openMinimal(page);
  await page.getByRole('button', { exact: true, name: 'First page' }).click();
  await page.getByRole('button', { exact: true, name: '4 0 R' }).first().click();
  await page.getByRole('tab', { exact: true, name: 'Decoded' }).click();
  const decoded = page.getByRole('tabpanel', { exact: true, name: 'Decoded' });

  await decoded.getByRole('button', { exact: true, name: 'Readable instructions' }).click();
  await expect(decoded).toContainText('Select font /F1 at size 24');
  await page.screenshot({
    animations: 'disabled',
    fullPage: true,
    path: screenshotPath('readable-instructions.png'),
  });
  await decoded.getByRole('button', { exact: true, name: 'Decoded byte text' }).click();
  await expect(decoded.locator('pre')).toContainText('/F1 24 Tf');
  await decoded.getByRole('button', { exact: true, name: 'Readable instructions' }).click();
  await decoded.getByRole('button', { exact: true, name: 'Inspect /F1 resource' }).first().click();
  await expect(page.getByRole('heading', { name: /5 0\s+obj/ })).toBeVisible();
});

test('explains split text and returns from the guide to the loaded PDF', async ({ page }) => {
  await openMinimal(page);
  await page.getByRole('button', { exact: true, name: 'First page' }).click();
  await page.getByRole('button', { exact: true, name: '4 0 R' }).first().click();
  await page.getByRole('tab', { exact: true, name: 'Decoded' }).click();
  const decoded = page.getByRole('tabpanel', { exact: true, name: 'Decoded' });

  // A plain Tj instruction does not need the split-string explanation.
  await expect(decoded.getByRole('list', { name: 'Content stream instructions' })).toBeVisible();
  await expect(decoded.locator('[data-text-help]')).toHaveCount(0);
  const content = 'BT /F1 12 Tf [(lor) 17 (em)] TJ ET';
  const fixture = classicPdf([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>'],
    [4, `<< /Length ${content.length} >>\nstream\n${content}\nendstream`],
    [5, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'],
  ]);

  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(fixture.bytes),
    mimeType: 'application/pdf',
    name: 'split-text.pdf',
  });
  await expect(page.locator('[data-filename]')).toContainText('split-text.pdf');
  await page.getByRole('button', { exact: true, name: 'First page' }).click();
  await page.getByRole('button', { exact: true, name: '4 0 R' }).first().click();
  await page.getByRole('tab', { exact: true, name: 'Decoded' }).click();
  const help = decoded.locator('[data-text-help]');

  await help.locator('summary').click();
  await expect(help).toContainText('17 shifts where “em” starts');
  const reference = decoded.getByRole('link', {
    exact: true,
    name: 'PDF operator reference',
  });

  await expect(reference).toHaveAttribute('href', 'https://pdfa.org/download-area/cheat-sheets/OperatorsAndOperands.pdf');
  await expect(reference).toHaveAttribute('target', '_blank');
  await expect(reference).toHaveAttribute('rel', 'noopener noreferrer');
  await help.getByRole('link', { exact: true, name: 'Read the Streams guide' }).click();
  await expect(
    page.getByRole('heading', {
      exact: true,
      name: 'Find visible text in a decoded stream',
    })
  ).toBeVisible();
  await page.getByText('Convert a spacing adjustment to a distance').click();
  await expect(page.locator('details', { hasText: 'Convert a spacing adjustment' })).toContainText('0.204');
  await expect(page.getByRole('link', { exact: true, name: 'PDF operator reference' })).toHaveAttribute('target', '_blank');
  await page.getByRole('link', { exact: true, name: 'Back to the workspace' }).click();
  await expect(page.locator('[data-filename]')).toContainText('split-text.pdf');
  await expect(
    decoded.getByRole('list', { name: 'Content stream instructions' }).locator('code').filter({ hasText: '[(lor) 17 (em)] TJ' })
  ).toBeVisible();
});

test('browses font details, generates local image thumbnails and follows using pages', async ({ page }) => {
  const remote: string[] = [];

  page.on('request', (request) => {
    if (/^https?:/.test(request.url()) && new URL(request.url()).origin !== new URL(page.url()).origin) {
      remote.push(request.url());
    }
  });

  await upload(page, 'resources.pdf');
  const resourcesSection = page.getByRole('navigation', { name: 'Document sections' }).getByRole('button', { name: /^Resources/ });

  await expect(resourcesSection.locator('span').last()).toHaveText('3');
  await resourcesSection.click();
  const browser = page.getByRole('region', { name: 'Visual resource browser' });

  await expect(browser.getByRole('group', { name: 'Resource categories' }).getByRole('button', { name: /^All/ })).toHaveAccessibleName(
    'All 3'
  );
  await expect(browser).toContainText('Helvetica');
  await expect(browser.getByRole('button', { exact: true, name: 'Preview image 6 0' })).toHaveCount(0);
  const image = browser.getByRole('img', {
    exact: true,
    name: 'Image object 6 0',
  });

  await expect(image).toBeVisible();
  // The analytics beacon reports the address of the largest image on screen, and a data: address would carry the image's bytes.
  await expect(image).toHaveAttribute('src', /^blob:/);
  expect(
    await image.evaluate((element: HTMLImageElement) => {
      return element.naturalWidth;
    })
  ).toBeGreaterThan(0);
  await mkdir(resolve('.context'), { recursive: true });
  await page.screenshot({
    animations: 'disabled',
    fullPage: true,
    path: screenshotPath('resource-browser.png'),
  });
  await browser.getByRole('button', { exact: true, name: 'Page 1' }).first().click();
  await expect(page.getByRole('heading', { name: /3 0\s+obj/ })).toBeVisible();
  expect(remote).toEqual([]);
});

test('uploads and replaces local PDFs while clearing stale navigation', async ({ page }) => {
  await upload(page, 'minimal.pdf');
  await page.getByRole('button', { exact: true, name: 'First page' }).click();
  await expect(page.getByRole('button', { exact: true, name: 'Back' })).toBeEnabled();
  await upload(page, 'resources.pdf');
  await expect(page.getByRole('contentinfo')).toContainText('10 objects indexed');
  await expect(page.getByRole('button', { exact: true, name: 'Back' })).toBeDisabled();
  await expect(page.getByRole('heading', { name: /3 0\s+obj/ })).toHaveCount(0);
  await page.getByRole('button', { exact: true, name: 'Close PDF' }).click();
  await expect(page.getByRole('heading', { name: 'See how a PDF is built' })).toBeVisible();
  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.alloc(0),
    mimeType: 'application/pdf',
    name: 'empty.pdf',
  });
  await expect(page.getByRole('alert')).toContainText('That file is empty.');
  await upload(page, 'minimal.pdf');
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('distinguishes compressed-object provenance and decodes filtered streams', async ({ page }) => {
  await upload(page, 'compressed.pdf');
  await page
    .getByRole('navigation', { name: 'Document sections' })
    .getByRole('button', { exact: true, name: 'Document catalogue' })
    .click();
  await expect(page.getByRole('heading', { name: /1 0\s+obj/ })).toBeVisible();
  await expect(page.locator('[data-provenance]')).toContainText('Decoded object stream');
  await expect(page.locator('[data-provenance]')).toContainText('6 0');
  await page.getByRole('tab', { exact: true, name: 'Source' }).click();
  await expect(page.getByRole('tabpanel', { exact: true, name: 'Source' })).toContainText('These are not original file bytes.');
  await upload(page, 'resources.pdf');
  await page.getByRole('button', { exact: true, name: 'First page' }).click();
  await page.getByRole('button', { exact: true, name: '4 0 R' }).first().click();
  await page.getByRole('tab', { exact: true, name: 'Decoded' }).click();
  await expect(page.getByRole('tabpanel', { exact: true, name: 'Decoded' })).toContainText('Resources and references');
  await expect(page.getByRole('tabpanel', { exact: true, name: 'Decoded' })).toContainText('FlateDecode');
});

for (const width of [1440, 390]) {
  test(`custom search scope supports keyboard selection and keeps results open at ${width}px`, async ({ page }) => {
    await cacheEngineAssets(page);
    await page.setViewportSize({ height: 1000, width });
    await openMinimal(page);
    const scope = page.getByRole('combobox', {
      exact: true,
      name: 'Search scope',
    });
    const search = page.getByRole('textbox', {
      exact: true,
      name: 'Search document',
    });
    const form = page.locator('form', { has: page.getByRole('textbox', { name: 'Search document' }) });
    const empty = (await form.boundingBox())!;
    const submit = (await page.getByRole('button', { exact: true, name: 'Run search' }).boundingBox())!;

    expect(empty.x + empty.width - submit.x - submit.width).toBeLessThan(12);
    await expect(scope).toHaveJSProperty('tagName', 'BUTTON');
    await scope.press('ArrowDown');
    await expect(page.getByRole('listbox')).toBeVisible();
    const first = page.getByRole('option', { exact: true, name: 'Objects' });

    await expect(first).toHaveAttribute('data-highlighted', '');
    // Base UI highlights the first option a few milliseconds before it moves focus there.
    // Wait for focus, otherwise a slow runner sends End to the trigger, which ignores it.
    await expect(first).toBeFocused();
    await page.keyboard.press('End');
    await expect(page.getByRole('option', { exact: true, name: 'Decoded streams' })).toHaveAttribute('data-highlighted', '');
    await page.keyboard.press('Enter');
    await expect(scope).toContainText('Decoded streams');
    await expect(page.getByRole('region', { exact: true, name: 'Search results' })).toHaveCount(0);
    await expect(scope).toBeFocused();
    await scope.press('ArrowDown');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('listbox')).toHaveCount(0);
    await expect(scope).toContainText('Decoded streams');
    await search.fill('Hello');
    await expect(page.getByRole('button', { exact: true, name: 'Clear search' })).toBeVisible();
    expect((await form.boundingBox())!.height).toBe(empty.height);
    await page.getByRole('button', { exact: true, name: 'Clear search' }).click();
    await expect(search).toBeFocused();
    await expect(search).toHaveValue('');
    await search.fill('Hello');
    await selectSearchScope(page, 'text');
    const results = page.getByRole('region', {
      exact: true,
      name: 'Search results',
    });

    await expect(results).toContainText('1 match');
    await results.locator('[data-search-result]').first().focus();
    await scope.click();
    await expect(page.getByRole('listbox')).toBeVisible();
    await expect(results).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(results).toBeVisible();
    await selectSearchScope(page, 'pageText');
    await expect(results).toBeVisible();
    await expect(search).toHaveValue('Hello');
    await expect(results).toContainText('1 page');
    await expect(results.locator('[data-search-result] mark')).toHaveText('Hello');
  });
}

for (const width of [1440, 390]) {
  test(`search selection preserves focus and labels single-page navigation at ${width}px`, async ({ page }) => {
    await cacheEngineAssets(page);
    await page.setViewportSize({ height: 1000, width });
    const fixture = pageTextSearchPdf(true);

    await page.getByLabel('Open local PDF').setInputFiles({
      buffer: Buffer.from(fixture.bytes),
      mimeType: 'application/pdf',
      name: 'focus-search.pdf',
    });
    await expect(page.getByRole('contentinfo')).toContainText('5 objects indexed');
    await selectSearchScope(page, 'pageText');
    const query = page.getByRole('textbox', {
      exact: true,
      name: 'Search document',
    });

    await query.fill('Hello');
    await expect
      .poll(() => {
        return page.locator('form', { has: page.getByRole('textbox', { name: 'Search document' }) }).evaluate((el) => {
          return getComputedStyle(el).boxShadow;
        });
      })
      .toContain('0px 0px 0px 2px');
    await query.press('Enter');
    const results = page.getByRole('region', {
      exact: true,
      name: 'Search results',
    });
    const row = results.locator('[data-search-result]');

    await expect(row).toHaveCount(1);
    await expect(
      results.getByRole('group', {
        exact: true,
        name: 'Search result navigation',
      })
    ).toContainText('Page 1 of 1');
    await expect(results.getByRole('button', { exact: true, name: 'Next search result' })).toBeDisabled();
    await expect(
      results.getByRole('button', {
        exact: true,
        name: 'Previous search result',
      })
    ).toBeDisabled();
    const showResults = page.getByRole('button', {
      exact: true,
      name: 'Show search results',
    });

    await expect(showResults).toContainText('1 page');
    await query.press('ArrowDown');
    await expect(row).toBeFocused();
    await row.press('Enter');
    await expect(results).toHaveCount(0);
    await expect(query).toBeFocused();
    await query.press('Tab');
    await expect(page.getByRole('combobox', { exact: true, name: 'Search scope' })).toBeFocused();
    await showResults.click();
    await row.click();
    await expect(showResults).toBeFocused();
    await showResults.click();
    await results.getByRole('button', { name: /Show bytes/ }).click();
    const bytes = page.getByRole('region', {
      exact: true,
      name: 'Decoded stream bytes',
    });

    await expect(bytes.locator('[data-hex-viewport]')).toBeFocused();
    await expect(bytes.locator('button[data-hex-byte][data-selected]')).toHaveCount(5);
    await expect(bytes.locator('button[data-hex-byte][data-selected]').first()).toBeInViewport();
    await showResults.click();
    const openPreview = results.getByRole('button', {
      exact: true,
      name: 'Open page preview',
    });

    await openPreview.focus();
    await openPreview.press('Enter');
    await expect(results).toHaveCount(0);
    await expect(page.getByRole('img', { exact: true, name: 'focus-search.pdf, page 1' })).toBeVisible();
    await expect(showResults).toBeFocused();
  });
}

for (const colorScheme of ['light', 'dark'] as const) {
  test(`focused buttons and tabs show one focus ring in ${colorScheme} mode`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    await openMinimal(page);
    const form = page.locator('form', { has: page.getByRole('textbox', { name: 'Search document' }) });
    const formShadow = () => {
      return form.evaluate((node) => {
        return getComputedStyle(node).boxShadow;
      });
    };

    await page.getByRole('textbox', { exact: true, name: 'Search document' }).focus();
    await expect.poll(formShadow).toContain('0px 0px 0px 2px');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    const runSearch = page.getByRole('button', { exact: true, name: 'Run search' });

    await expect(runSearch).toBeFocused();
    await expect
      .poll(() => {
        return focusRing(runSearch);
      })
      .toBe('solid 2px 2px | none');
    await expect.poll(formShadow).toBe('none');

    await page.getByRole('complementary', { name: 'Structure explorer' }).locator('button:has(code)').first().click();
    const sourceTab = page.getByRole('tab', { name: /^Source/ });

    // Firefox shows a ring after scripted focus only when focus already had one, so reach the tabs with the keyboard.
    await page.getByRole('tab', { name: /^Properties/ }).focus();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('ArrowRight');
    await expect(sourceTab).toBeFocused();
    await expect
      .poll(() => {
        return focusRing(sourceTab);
      })
      .toBe('solid 2px 2px | none');
  });
}

for (const { colorScheme, width } of [
  { colorScheme: 'light', width: 1440 },
  { colorScheme: 'dark', width: 390 },
] as const) {
  test(`tab panels show the focus outline inside their edge in ${colorScheme} mode at ${width}px`, async ({ page }) => {
    const stream = Array.from({ length: 300 }, (_, index) => {
      return `q 1 0 0 1 ${index} 0 cm (line ${index} of a long content stream) Tj Q`;
    }).join('\n');
    const keys = Array.from({ length: 80 }, (_, index) => {
      return `/Key${index} ${index}`;
    }).join(' ');
    const fixture = classicPdf([
      [1, '<< /Type /Catalog /Pages 2 0 R >>'],
      [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
      [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>'],
      [4, `<< /Length ${stream.length} ${keys} >>\nstream\n${stream}\nendstream`],
    ]);

    await page.emulateMedia({ colorScheme });
    await page.setViewportSize({ height: 900, width });
    await page.getByLabel('Open local PDF').setInputFiles({
      buffer: Buffer.from(fixture.bytes),
      mimeType: 'application/pdf',
      name: 'tab-panels.pdf',
    });
    await expect(page.getByRole('heading', { name: 'Document overview' })).toBeVisible();
    const panes = page.getByRole('navigation', { name: 'Workspace pane' });

    // On a phone the explorer and the inspector are separate panes.
    if (width < 900) {
      await panes.getByRole('button', { name: 'Explorer' }).click();
    }

    await page
      .getByRole('complementary', { name: 'Structure explorer' })
      .locator('button:has(code)')
      .filter({ hasText: '4 0' })
      .first()
      .click();

    if (width < 900) {
      await panes.getByRole('button', { name: 'Inspector' }).click();
    }

    for (const name of ['Properties', 'Source', 'Raw stream', 'Decoded']) {
      const panel = page.getByRole('tabpanel', { exact: true, name });

      await page.getByRole('tab', { exact: true, name }).click();
      await expect(panel).toContainText(name === 'Properties' ? '/Key79' : 'line 299 of a long content stream');
      // A click shows no outline, like the app's other controls.
      await panel.click({ position: { x: 12, y: 12 } });
      await expect
        .poll(() => {
          return panel.evaluate((node) => {
            return getComputedStyle(node).outlineStyle;
          });
        }, name)
        .toBe('none');
      await page.getByRole('tab', { exact: true, name }).focus();
      const content = () => {
        return panel.locator(':scope > *').first().boundingBox();
      };

      const before = await content();

      await page.keyboard.press('Tab');
      await expect(panel).toBeFocused();
      await expect
        .poll(() => {
          return focusRing(panel);
        }, name)
        .toBe('solid 2px -2px | none');
      // Nothing moves when the outline appears.
      expect(await content(), name).toEqual(before);
      await expect
        .poll(() => {
          return ringGaps(panel);
        }, name)
        .toEqual({ bottom: 0, left: 0, right: 0, top: 0 });

      // The outline stays on the panel's edge, not its content, as the panel scrolls.
      await panel.evaluate((node) => {
        node.scrollTop = node.scrollHeight / 2;
      });

      await expect
        .poll(() => {
          return ringGaps(panel);
        }, `${name}, scrolled`)
        .toEqual({ bottom: 0, left: 0, right: 0, top: 0 });
    }
  });
}

test('searches keys and original hex bytes with distinct navigation', async ({ page }) => {
  await openMinimal(page);
  const search = page.getByRole('textbox', {
    exact: true,
    name: 'Search document',
  });

  await selectSearchScope(page, 'keys');
  await search.fill('Contents');
  await page.getByRole('button', { exact: true, name: 'Run search' }).click();
  const results = page.getByRole('region', {
    exact: true,
    name: 'Search results',
  });

  await expect(results).toContainText('1 match');
  await results.getByRole('button', { name: /3 0 obj/ }).click();
  await expect(page.getByRole('heading', { name: /3 0\s+obj/ })).toBeVisible();
  await selectSearchScope(page, 'hex');
  await search.fill('25 50 44 46');
  await page.getByRole('button', { exact: true, name: 'Run search' }).click();
  await expect(results).toContainText('1 match');
  await results.getByRole('button', { name: /0x0/ }).click();
  await expect(page.locator('[data-hex-status]')).toContainText('4 bytes selected');
});

test('steps through search results, wraps, and resets for a new search', async ({ page }) => {
  await openMinimal(page);
  const search = page.getByRole('textbox', {
    exact: true,
    name: 'Search document',
  });
  const results = page.getByRole('region', {
    exact: true,
    name: 'Search results',
  });

  await search.fill('0');
  await search.press('Enter');
  const matches = results.locator('[data-search-matches] button');

  await expect
    .poll(() => {
      return matches.count();
    })
    .toBeGreaterThan(1);
  const count = await matches.count();

  await expect(results.getByRole('group')).toContainText(`1 of ${count}`);
  await expect(matches.first()).toHaveAttribute('aria-current', 'true');
  await results.getByRole('button', { exact: true, name: 'Next search result' }).click();
  await expect(results.getByRole('group')).toContainText(`2 of ${count}`);
  await expect(matches.nth(1)).toHaveAttribute('aria-current', 'true');
  await expect(page.getByRole('heading', { name: /2 0\s+obj/ })).toBeVisible();
  await matches.last().click();
  await page.getByRole('button', { exact: true, name: 'Show search results' }).click();
  await results.getByRole('button', { exact: true, name: 'Next search result' }).click();
  await expect(matches.first()).toHaveAttribute('aria-current', 'true');
  await results.getByRole('button', { exact: true, name: 'Previous search result' }).click();
  await expect(matches.last()).toHaveAttribute('aria-current', 'true');
  await search.fill('no-such-object');
  await search.press('Enter');
  await expect(results.getByRole('group')).toContainText('0 of 0');
  await expect(results.getByRole('button', { exact: true, name: 'Next search result' })).toBeDisabled();
  await selectSearchScope(page, 'text');
  await search.fill('obj');
  await search.press('Enter');
  await expect(results.getByRole('group')).toContainText('1 of 10');
  await expect(page.locator('[data-hex-status]')).toContainText('3 bytes selected');
  await results.getByRole('button', { exact: true, name: 'Next search result' }).click();
  await expect(results.getByRole('group')).toContainText('2 of 10');
  await expect(matches.nth(1)).toHaveAttribute('aria-current', 'true');
});

test('preserves intervening navigation when an asynchronous search finishes', async ({ page }) => {
  await page.addInitScript(() => {
    const postMessage = Worker.prototype.postMessage;
    const pending: {
      worker: Worker;
      message: unknown;
    }[] = [];
    let released = false;

    Worker.prototype.postMessage = function (message) {
      if (!released && message?.type === 'stream') {
        pending.push({ message, worker: this });
      } else {
        postMessage.call(this, message, []);
      }
    };

    window.addEventListener('release-search', () => {
      released = true;
      for (const { worker, message } of pending) {
        postMessage.call(worker, message, []);
      }
    });
  });

  await page.reload();
  await openMinimal(page);
  await selectSearchScope(page, 'decoded');
  await page.getByRole('textbox', { exact: true, name: 'Search document' }).fill('Hello');
  await page.getByRole('button', { exact: true, name: 'Run search' }).click();
  await expect(page.getByRole('region', { exact: true, name: 'Search results' })).toContainText('Searching for “Hello”…');
  await page.getByRole('button', { exact: true, name: 'First page' }).click();
  await expect(page.getByRole('heading', { name: /3 0\s+obj/ })).toBeVisible();

  await page.evaluate(() => {
    return window.dispatchEvent(new Event('release-search'));
  });

  await expect(page.getByRole('heading', { name: /4 0\s+obj/ })).toBeVisible();
  await page.getByRole('button', { exact: true, name: 'Back' }).click();
  await expect(page.getByRole('heading', { name: /3 0\s+obj/ })).toBeVisible();
});

test('keeps the mobile header compact with a long filename and search results', async ({ page }) => {
  for (const width of [320, 390, 600]) {
    await page.setViewportSize({ height: 844, width });
    await page.getByLabel('Open local PDF').setInputFiles({
      buffer: await readFile(samplePath('minimal.pdf')),
      mimeType: 'application/pdf',
      name: 'a-very-long-document-filename-for-mobile-layout-testing.pdf',
    });
    await expect(page.getByRole('contentinfo')).toContainText('objects indexed');
    const header = page.getByRole('banner');
    const identity = await header.getByRole('link', { exact: true, name: 'PDF Internals' }).boundingBox();
    const actions = await header.locator('[data-header-actions]').boundingBox();

    expect(Math.abs(identity!.y - actions!.y)).toBeLessThan(10);
    const filename = await header.locator('[data-filename]').boundingBox();

    expect(Math.abs(filename!.y + filename!.height / 2 - actions!.y - actions!.height / 2)).toBeLessThan(2);
    expect(filename!.x).toBeGreaterThanOrEqual(identity!.x + identity!.width);
    expect(filename!.x + filename!.width).toBeLessThanOrEqual(actions!.x);
    expect((await header.boundingBox())!.height).toBe(58);
    if (width <= 390) {
      expect(
        await header.locator('[data-filename] > span[title]').evaluate((element) => {
          return element.scrollWidth > element.clientWidth;
        })
      ).toBe(true);
    }

    await expect(header.getByRole('button', { exact: true, name: 'Close PDF' })).toBeVisible();
    await expect(header.locator('[data-action-label]').first()).toBeHidden();
    await page.getByRole('textbox', { exact: true, name: 'Search document' }).fill('0');
    await page.getByRole('button', { exact: true, name: 'Run search' }).click();
    await expect(page.getByRole('button', { exact: true, name: 'Next search result' })).toBeVisible();
    expect(
      await page.evaluate(() => {
        return document.documentElement.scrollWidth <= window.innerWidth;
      })
    ).toBe(true);
    await expect(page.locator('[data-workspace="mobile"]')).toBeVisible();
  }

  await page.setViewportSize({ height: 844, width: 390 });
  await page.screenshot({
    animations: 'disabled',
    path: screenshotPath('mobile-search.png'),
  });
});

test('restores sections and exact byte selections through history', async ({ page }) => {
  await openMinimal(page);
  const back = page.getByRole('button', { exact: true, name: 'Back' });
  const forward = page.getByRole('button', { exact: true, name: 'Forward' });
  const sections = page.getByRole('navigation', { name: 'Document sections' });

  await sections.getByRole('button', { exact: true, name: 'File structure' }).click();
  await expect(page.getByRole('heading', { name: 'Cross-reference entry point' })).toBeVisible();
  await expect(page.getByRole('heading', { exact: true, name: 'Trailer dictionary' })).toBeVisible();
  await page.getByRole('button', { name: /startxref →/ }).click();
  const xrefSelection = await page.locator('[data-hex-status]').innerText();

  expect(xrefSelection).toContain('32 bytes selected');
  await sections.getByRole('button', { exact: true, name: 'Document catalogue' }).click();
  await expect(page.getByRole('heading', { name: /1 0\s+obj/ })).toBeVisible();
  await back.click();
  await expect(page.getByRole('heading', { name: 'Cross-reference entry point' })).toBeVisible();
  await expect(page.locator('[data-hex-status]')).toHaveText(xrefSelection);
  await back.click();
  await expect(page.locator('[data-hex-status]')).toContainText('offsets are zero-based');
  await back.click();
  await expect(page.getByRole('heading', { name: 'Document overview' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Cross-reference entry point' })).toHaveCount(0);
  await forward.click();
  await expect(page.getByRole('heading', { name: 'Cross-reference entry point' })).toBeVisible();
  await forward.click();
  await expect(page.locator('[data-hex-status]')).toHaveText(xrefSelection);
  // A new visit from the middle replaces the abandoned forward branch.
  await sections.getByRole('button', { exact: true, name: 'Overview' }).click();
  await expect(forward).toBeDisabled();
});

for (const { name, startXref, text } of [
  { name: 'past the end of the file', startXref: 999_999, text: 'startxref → 0xF423F is outside the file. The last byte is at 0x25F.' },
  { name: 'equal to the length of the file', startXref: 605, text: 'startxref → 0x25D is outside the file. The last byte is at 0x25C.' },
  {
    name: 'too large to show',
    startXref: '9'.repeat(400),
    text: 'The startxref offset is too large to show and is outside the file. The last byte is at 0x3E9.',
  },
]) {
  test(`says a startxref offset ${name} is outside the file`, async ({ page }) => {
    await page.goto('/');
    await page.getByLabel('Open local PDF').setInputFiles({
      buffer: Buffer.from(minimalPdf({ startXref }).bytes),
      mimeType: 'application/pdf',
      name: 'startxref-outside.pdf',
    });
    await expect(page.getByRole('contentinfo')).toContainText('Recovered structure');
    await page.getByRole('navigation', { name: 'Document sections' }).getByRole('button', { exact: true, name: 'File structure' }).click();

    await expect(page.getByText('outside the file')).toHaveText(text);
    await expect(page.getByRole('button', { name: /startxref/ })).toHaveCount(0);
    await expect(page.getByRole('button', { exact: true, name: 'Save place' })).toHaveCount(0);
  });
}

/** The bytes selected in Original bytes, as text. */
const selectedText = async (page: Page) => {
  const cells = await page.locator('button[data-hex-byte][data-selected]').allInnerTexts();

  return Buffer.from(cells.join(''), 'hex').toString('latin1');
};

for (const { countFrom, name, note, startXref } of [
  {
    countFrom: 'header',
    name: 'from the header',
    note: 'The file has 20 bytes before its %PDF header. This offset counts from the header, so the section is at 0x1B9 in the file.',
    startXref: undefined,
  },
  {
    countFrom: 'file',
    name: 'from the start of the file',
    note: 'The file has 20 bytes before its %PDF header. This offset counts from the start of the file, but PDFium counts it from the header and looks 20 bytes further on.',
    startXref: undefined,
  },
  {
    countFrom: 'header',
    name: 'to other bytes',
    note: 'The file has 20 bytes before its %PDF header. PDFium counts this offset from the header, which gives 0x78 in the file, but the inspector finds no cross-reference section there.',
    startXref: 100,
  },
]) {
  test(`says what startxref counts from when it leads ${name} in a file with bytes before its header`, async ({ page }) => {
    const { bytes, xref } = minimalPdf({ before: `${'x'.repeat(19)}\n`, countFrom, startXref });

    await page.goto('/');
    await page.getByLabel('Open local PDF').setInputFiles({
      buffer: Buffer.from(bytes),
      mimeType: 'application/pdf',
      name: 'bytes-before-header.pdf',
    });
    await chooseSection(page, /^File structure/);

    await expect(page.getByText('before its %PDF header')).toHaveText(note);
    await startXrefLink(page).click();
    await expect(page.locator('[data-hex-status]')).toContainText('32 bytes selected');

    const start = startXref === undefined ? xref : startXref + 20;

    expect(await selectedText(page)).toBe(Buffer.from(bytes.subarray(start, start + 32)).toString('latin1'));
  });
}

test('says startxref leads to a section whichever way it counts', async ({ page }) => {
  const newest = Buffer.from(incrementalPdf().bytes);
  const older = newest.indexOf('\nxref\n') + 1;
  const gap = newest.lastIndexOf('\nxref\n') + 1 - older;
  const hex = (offset: number) => {
    return `0x${offset.toString(16).toUpperCase()}`;
  };

  await page.goto('/');
  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.concat([Buffer.from('x'.repeat(gap)), newest]),
    mimeType: 'application/pdf',
    name: 'two-sections.pdf',
  });
  await chooseSection(page, /^File structure/);

  await expect(page.getByText('before its %PDF header')).toHaveText(
    `The file has ${gap} bytes before its %PDF header. This offset leads to a cross-reference section whichever way it counts: the one at ${hex(gap + older)} when it counts from the start of the file, and the one at ${hex(gap * 2 + older)} when it counts from the header, as PDFium does. The button selects the one at ${hex(gap * 2 + older)}.`
  );
  await startXrefLink(page).click();
  await expect(page.locator('[data-hex-status]')).toContainText('32 bytes selected');
  // Only the newest table starts with object 3.
  expect(await selectedText(page)).toMatch(/^xref\n3 1\n/);
});

test('says a startxref offset is outside the file only when it counts from the header', async ({ page }) => {
  const before = `${'x'.repeat(19)}\n`;
  const { length } = minimalPdf({ before }).bytes;

  await page.goto('/');
  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(minimalPdf({ before, startXref: length - 10 }).bytes),
    mimeType: 'application/pdf',
    name: 'startxref-outside-from-header.pdf',
  });
  await chooseSection(page, /^File structure/);

  await expect(page.getByText('outside the file when it counts from the header')).toBeVisible();
  await expect(page.getByText('which gives a place past the end of the file')).toBeVisible();
  await expect(startXrefLink(page)).toHaveCount(0);
});

test('selects the last byte of the file when startxref points at it', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(minimalPdf({ startXref: 604 }).bytes),
    mimeType: 'application/pdf',
    name: 'startxref-last-byte.pdf',
  });
  await expect(page.getByRole('contentinfo')).toContainText('Recovered structure');
  await page.getByRole('navigation', { name: 'Document sections' }).getByRole('button', { exact: true, name: 'File structure' }).click();
  await page.getByRole('button', { exact: true, name: 'startxref → 0x25C' }).click();

  await expect(page.locator('[data-hex-status]')).toContainText('1 byte selected');
  await expect(page.locator('[data-hex-byte][data-selected]')).toHaveCount(1);
});

test('restores byte-search results and unknown-byte selections', async ({ page }) => {
  await openMinimal(page);
  await page.getByRole('button', { exact: true, name: 'First page' }).click();
  const back = page.getByRole('button', { exact: true, name: 'Back' });
  const forward = page.getByRole('button', { exact: true, name: 'Forward' });

  await selectSearchScope(page, 'hex');
  await page.getByRole('textbox', { exact: true, name: 'Search document' }).fill('25 50 44 46');
  await page.getByRole('button', { exact: true, name: 'Run search' }).click();
  await page.getByRole('region', { exact: true, name: 'Search results' }).getByRole('button', { name: /0x0/ }).click();
  await expect(page.locator('[data-hex-status]')).toContainText('4 bytes selected');
  await back.click();
  await expect(page.getByRole('heading', { name: /3 0\s+obj/ })).toBeVisible();
  await expect(page.locator('[data-hex-status]')).not.toContainText('4 bytes selected');
  await forward.click();
  await expect(page.locator('[data-hex-status]')).toContainText('4 bytes selected');
  await page.getByRole('button', { exact: true, name: 'Offset 0, byte 25' }).click();
  await expect(page.locator('[data-hex-status]')).toContainText('1 byte selected');
  await expect(page.getByRole('status').filter({ hasText: 'no known containing object' })).toBeVisible();
  await back.click();
  await expect(page.locator('[data-hex-status]')).toContainText('4 bytes selected');
  await expect(page.getByRole('status').filter({ hasText: 'no known containing object' })).toHaveCount(0);
  await forward.click();
  await expect(page.getByRole('status').filter({ hasText: 'no known containing object' })).toBeVisible();
});

test('restores inspector tabs and byte viewports per history visit', async ({ page }) => {
  const stream = 'q Q\n'.repeat(2000);
  const fixture = classicPdf([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [3, '<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>'],
    [4, `<< /Length ${stream.length} >>\nstream\n${stream}endstream`],
  ]);

  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(fixture.bytes),
    mimeType: 'application/pdf',
    name: 'scroll.pdf',
  });
  await page.getByRole('button', { exact: true, name: 'First page' }).click();
  await page.getByRole('button', { exact: true, name: '4 0 R' }).first().click();
  const back = page.getByRole('button', { exact: true, name: 'Back' });
  const forward = page.getByRole('button', { exact: true, name: 'Forward' });
  const hex = page.locator('[data-hex-viewport]');
  const source = page.getByRole('tabpanel', { exact: true, name: 'Source' });

  await page.getByRole('tab', { exact: true, name: 'Source' }).click();
  await expect(source).toContainText('endstream');

  await source.evaluate((el) => {
    el.scrollTop = 1200;
  });

  await hex.evaluate((el) => {
    el.scrollTop = 2600;
  });

  await expect
    .poll(() => {
      return source.evaluate((el) => {
        return el.scrollTop;
      });
    })
    .toBe(1200);
  await page.getByRole('tab', { exact: true, name: 'Raw stream' }).click();
  const raw = page.getByRole('tabpanel', { exact: true, name: 'Raw stream' });

  await expect(raw).toContainText('q Q');
  await expect
    .poll(() => {
      return raw.evaluate((el) => {
        return el.scrollTop;
      });
    })
    .toBe(0);

  await raw.evaluate((el) => {
    el.scrollTop = 1800;
  });

  await hex.evaluate((el) => {
    el.scrollTop = 5200;
  });

  await back.click();
  await expect(source).toBeVisible();
  await expect
    .poll(() => {
      return source.evaluate((el) => {
        return el.scrollTop;
      });
    })
    .toBe(1200);
  await expect
    .poll(() => {
      return hex.evaluate((el) => {
        return el.scrollTop;
      });
    })
    .toBe(2600);
  await forward.click();
  await expect(raw).toContainText('q Q');
  await expect
    .poll(() => {
      return raw.evaluate((el) => {
        return el.scrollTop;
      });
    })
    .toBe(1800);
  await expect
    .poll(() => {
      return hex.evaluate((el) => {
        return el.scrollTop;
      });
    })
    .toBe(5200);
  // Decoded content arrives asynchronously too; switching away unmounts it.
  await page.getByRole('tab', { exact: true, name: 'Decoded' }).click();
  const decoded = page.getByRole('tabpanel', { exact: true, name: 'Decoded' });

  await expect(decoded).toContainText('Decoded stream bytes');
  await expect(decoded.getByRole('button', { exact: true, name: 'Decoded byte text' })).toBeVisible();
  await decoded.getByRole('button', { exact: true, name: 'Decoded byte text' }).click();

  await decoded.evaluate((el) => {
    el.scrollTop = 1100;
  });

  await back.click();
  await expect
    .poll(() => {
      return raw.evaluate((el) => {
        return el.scrollTop;
      });
    })
    .toBe(1800);
  await forward.click();
  await expect
    .poll(() => {
      return decoded.evaluate((el) => {
        return el.scrollTop;
      });
    })
    .toBe(1100);
  await back.click();
  // A second visit to the same tab starts at the top and replaces Forward.
  await back.click();
  await page.getByRole('tab', { exact: true, name: 'Raw stream' }).click();
  await expect(raw).toContainText('q Q');
  await expect
    .poll(() => {
      return raw.evaluate((el) => {
        return el.scrollTop;
      });
    })
    .toBe(0);
  await expect(forward).toBeDisabled();

  // A narrow window and a switch of pane retain the current visit, including async streams.
  await raw.evaluate((el) => {
    el.scrollTop = 900;
  });

  // If the window narrows in the same frame, Firefox's scroll anchoring moves the text before the app hears of the scroll.
  await waitFrames(page);
  await page.setViewportSize({ height: 844, width: 390 });
  await expect(raw).toContainText('q Q');
  await expect
    .poll(() => {
      return raw.evaluate((el) => {
        return el.scrollTop;
      });
    })
    .toBe(900);
  const panes = page.getByRole('navigation', { name: 'Workspace pane' });

  await panes.getByRole('button', { exact: true, name: 'Original bytes' }).click();

  await hex.evaluate((el) => {
    el.scrollTop = 3900;
  });

  await panes.getByRole('button', { exact: true, name: 'Inspector' }).click();
  await expect(raw).toContainText('q Q');
  await expect
    .poll(() => {
      return raw.evaluate((el) => {
        return el.scrollTop;
      });
    })
    .toBe(900);
  await panes.getByRole('button', { exact: true, name: 'Original bytes' }).click();
  await expect
    .poll(() => {
      return hex.evaluate((el) => {
        return el.scrollTop;
      });
    })
    .toBe(3900);
  await page.setViewportSize({ height: 1000, width: 1440 });
  await page.getByRole('button', { exact: true, name: 'Close PDF' }).click();
  await openMinimal(page);
  await expect
    .poll(() => {
      return hex.evaluate((el) => {
        return el.scrollTop;
      });
    })
    .toBe(0);
  await expect(back).toBeDisabled();
});

test('restores the resource browser scroll and expanded list after inspecting an object', async ({ page }) => {
  const fonts = Array.from({ length: 70 }, (_, index) => {
    return [index + 4, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  });
  const fixture = classicPdf([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [3, '<< /Type /Page /Parent 2 0 R >>'],
    ...fonts,
  ]);

  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(fixture.bytes),
    mimeType: 'application/pdf',
    name: 'fonts.pdf',
  });
  await expect(page.getByRole('contentinfo')).toContainText('73 objects indexed');
  await page
    .getByRole('navigation', { name: 'Document sections' })
    .getByRole('button', { name: /^Resources/ })
    .click();
  const browser = page.getByRole('region', { name: 'Visual resource browser' });

  await browser.getByRole('button', { name: /Show.*more/i }).click();
  const target = browser.getByRole('button', { exact: true, name: '73 0 obj' });

  await target.scrollIntoViewIfNeeded();
  const top = await browser.evaluate((el) => {
    return el.scrollTop;
  });

  expect(top).toBeGreaterThan(1200);
  await target.click();
  await expect(page.getByRole('heading', { name: /73 0\s+obj/ })).toBeVisible();
  await page.getByRole('button', { exact: true, name: 'Back' }).click();
  await expect(target).toBeVisible();
  await expect
    .poll(() => {
      return browser.evaluate((el) => {
        return el.scrollTop;
      });
    })
    .toBe(top);
});

test('keeps smaller object lists visible when history changes sections', async ({ page }) => {
  const fixture = classicPdf([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>'],
    ...Array.from({ length: 200 }, (_, index) => {
      return [index + 4, 'null'];
    }),
  ]);

  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(fixture.bytes),
    mimeType: 'application/pdf',
    name: 'many-objects.pdf',
  });
  await expect(page.getByRole('contentinfo')).toContainText('203 objects indexed');
  const sections = page.getByRole('navigation', { name: 'Document sections' });

  await sections.getByRole('button', { name: /^Pages/ }).click();
  await expect(
    page.getByRole('navigation', { name: 'Page relationships' }).getByRole('button', { exact: true, name: 'Page 1 3 0 obj' })
  ).toBeVisible();
  await sections.getByRole('button', { exact: true, name: 'All objects' }).click();

  await page.locator('[data-object-list]').evaluate((element) => {
    element.scrollTop = 3000;
  });

  await expect(page.locator('[data-object-list] button').first()).not.toContainText('1 0');
  await page.getByRole('button', { exact: true, name: 'Back' }).click();
  await expect(
    page.getByRole('navigation', { name: 'Page relationships' }).getByRole('button', { exact: true, name: 'Page 1 3 0 obj' })
  ).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Page relationships' })).toContainText('3 0 obj');
  await page.getByRole('button', { exact: true, name: 'Forward' }).click();
  await expect(page.locator('[data-object-list] button').first()).toContainText('1 0');
});

test('opens a page the page tree names with the wrong generation', async ({ page }) => {
  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(pageGenerationPdf({ reference: 1 }).bytes),
    mimeType: 'application/pdf',
    name: 'page-generation.pdf',
  });
  await expect(page.getByRole('contentinfo')).toContainText('4 objects indexed');
  await page
    .getByRole('navigation', { name: 'Document sections' })
    .getByRole('button', { name: /^Pages/ })
    .click();
  await page.getByRole('navigation', { name: 'Page relationships' }).getByRole('button', { exact: true, name: 'Page 1 3 0 obj' }).click();

  await expect(page.getByRole('heading', { name: /3 0\s+obj/ })).toBeVisible();
});

/** Opens a file whose page tree lists page 3 twice, as pages 2 and 3, and returns the rows of its Pages list. */
const openRepeatedPages = async (page: Page, kids = '[4 0 R 3 0 R 3 0 R 5 0 R]') => {
  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(repeatedPagesPdf({ count: 4, kids }).bytes),
    mimeType: 'application/pdf',
    name: 'repeated-pages.pdf',
  });
  await expect(page.getByRole('contentinfo')).toContainText('9 objects indexed');
  await page
    .getByRole('navigation', { name: 'Document sections' })
    .getByRole('button', { name: /^Pages/ })
    .click();

  return page.getByRole('navigation', { name: 'Page relationships' }).getByRole('button', { name: /^Page \d/ });
};

test('previews the selected page after a page the page tree lists twice, and Issues names the repeated page', async ({ page }) => {
  test.setTimeout(90000);
  await cacheEngineAssets(page);
  const rows = await openRepeatedPages(page);

  await expect(rows).toHaveText(['Page 14 0 obj', 'Page 23 0 obj', 'Page 33 0 obj', 'Page 45 0 obj']);
  await rows.nth(3).click();
  await page.getByRole('button', { exact: true, name: 'Preview' }).click();
  const image = page.getByRole('img', { exact: true, name: 'repeated-pages.pdf, page 4' });

  await expect(previewPageField(page)).toHaveValue('4', { timeout: 60000 });
  await expect(page.locator('label').filter({ has: previewPageField(page) })).toHaveText('/ 4');
  await expect(image).toBeVisible();
  // Only page 5 0 is 300 by 500 points.
  await expect
    .poll(() => {
      return image.evaluate((element: HTMLImageElement) => {
        return element.naturalHeight / element.naturalWidth;
      });
    })
    .toBeCloseTo(500 / 300, 1);

  await page
    .getByRole('navigation', { name: 'Document sections' })
    .getByRole('button', { name: /^Issues/ })
    .click();
  const issues = page.getByRole('region', { name: 'PDF issues' });

  await expect(issues.getByRole('heading', { name: 'Page listed more than once' })).toBeVisible();
  await expect(issues).toContainText('Object 3 0: the page tree lists this page 2 times, as pages 2 and 3.');
  await issues.getByRole('button', { exact: true, name: 'Inspect 3 0 obj' }).click();
  await expect(page.getByRole('region', { name: 'Object inspector' })).toContainText('Page 2 of 4.');
});

/** Opens a file with pages 3, 4 and 5, and returns its preview and the rows of its Pages list. Only page 5 is 500 points high. */
const openCountedPages = async (
  page: Page,
  count: number | undefined,
  { openTimeout, ...options }: { kids?: string; nodes?: [number, string][]; openTimeout?: number } = {}
) => {
  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(repeatedPagesPdf({ count, kids: '[3 0 R 4 0 R 5 0 R]', ...options }).bytes),
    mimeType: 'application/pdf',
    name: 'counted-pages.pdf',
  });
  await expect(page.getByRole('contentinfo')).toContainText('objects indexed', { timeout: openTimeout });
  await page
    .getByRole('navigation', { name: 'Document sections' })
    .getByRole('button', { name: /^Pages/ })
    .click();
  const preview = page.getByRole('region', { exact: true, name: 'Rendered page preview' });

  return {
    /** Waits for the image of page `number`, which is `height` points high. */
    expectImage: async (number: number, height: number) => {
      const image = preview.getByRole('img', { exact: true, name: `counted-pages.pdf, page ${number}` });

      await expect(image).toBeVisible({ timeout: 60000 });
      await expect
        .poll(() => {
          return image.evaluate((element: HTMLImageElement) => {
            return element.naturalHeight / element.naturalWidth;
          });
        })
        .toBeCloseTo(height / 300, 1);
    },
    preview,
    rows: page.getByRole('navigation', { name: 'Page relationships' }).getByRole('button', { name: /^Page \d/ }),
    warning: preview.getByRole('alert'),
  };
};

test('says PDFium does not load a page past a root /Count that is too low, however the page is opened', async ({ page }) => {
  test.setTimeout(120000);
  await cacheEngineAssets(page);
  const { expectImage, preview, rows, warning } = await openCountedPages(page, 2);
  const next = preview.getByRole('button', { exact: true, name: 'Next preview page' });
  const previous = preview.getByRole('button', { exact: true, name: 'Previous preview page' });

  await rows.nth(2).click();
  await previewButton(page).click();
  await expect(warning).toContainText(
    'PDFium doesn’t load page 3 (5 0 obj), so the preview can’t show it. PDFium loads 2 pages from this PDF.',
    {
      timeout: 60000,
    }
  );
  await expect(preview.getByRole('img')).toHaveCount(0);
  await expect(previewPageField(page)).toHaveValue('');
  // The total is there without a page number, on screen and for screen readers.
  await expect(preview.locator('label')).toHaveText('/ 2');
  await expect(preview.getByText('2 pages', { exact: true })).toBeAttached();
  await expect(next).toBeDisabled();

  await previous.click();
  await expectImage(2, 400);
  await expect(previewPageField(page)).toHaveValue('2');
  await expect(next).toBeDisabled();
  await previous.click();
  await expectImage(1, 300);

  // The same page, from the reference in the page tree's root.
  await page.getByRole('button', { exact: true, name: 'Inspect page 1' }).click();
  await rows.nth(0).click();
  const inspector = page.getByRole('region', { name: 'Object inspector' });

  await inspector.getByRole('button', { exact: true, name: '2 0 R' }).first().click();
  await inspector.getByRole('button', { exact: true, name: '5 0 R' }).first().click();
  await previewButton(page).click();
  await expect(warning).toContainText('PDFium doesn’t load page 3 (5 0 obj)', { timeout: 60000 });
  await expect(preview.getByRole('img')).toHaveCount(0);

  // A page text result is a page PDFium loads, so it replaces the message.
  await selectSearchScope(page, 'pageText');
  await page.getByRole('textbox', { exact: true, name: 'Search document' }).fill('Object 4');
  await page.getByRole('button', { exact: true, name: 'Run search' }).click();
  await page
    .getByRole('region', { exact: true, name: 'Search results' })
    .getByRole('button', { exact: true, name: 'Open page preview' })
    .click({ timeout: 60000 });
  await expectImage(2, 400);
  await expect(preview.getByRole('status')).toHaveText('1 text match on this page for “Object 4”');

  await rows.nth(2).click();
  await previewButton(page).click();
  await expect(warning).toContainText('PDFium doesn’t load page 3 (5 0 obj)', { timeout: 60000 });
  await expect(preview).not.toContainText('on this page for');
});

for (const [name, count] of [
  ['is 0', 0],
  ['is missing', undefined],
  ['is right', 3],
] as const) {
  test(`previews the last page when the root /Count ${name}`, async ({ page }) => {
    test.setTimeout(90000);
    await cacheEngineAssets(page);
    const { expectImage, rows, warning } = await openCountedPages(page, count);

    await rows.nth(2).click();
    await previewButton(page).click();
    await expectImage(3, 500);
    await expect(previewPageField(page)).toHaveValue('3');
    await expect(warning).toHaveCount(0);
  });
}

/** Opens a file of `count` small pages and returns the rows of its Pages list. */
const openManyPages = async (page: Page, count: number) => {
  await cacheEngineAssets(page);
  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(pageSizesPdf(Array(count).fill([300, 300])).bytes),
    mimeType: 'application/pdf',
    name: 'many-pages.pdf',
  });
  await expect(page.getByRole('contentinfo')).toContainText('objects indexed');
  await page
    .getByRole('navigation', { name: 'Document sections' })
    .getByRole('button', { name: /^Pages/ })
    .click();

  return page.getByRole('navigation', { name: 'Page relationships' }).getByRole('button', { name: /^Page \d/ });
};

test('opens the previewed page in the inspector, and paging adds nothing to Back and Forward', async ({ page }) => {
  test.setTimeout(90000);
  const rows = await openManyPages(page, 6);
  const inspector = page.getByRole('region', { name: 'Object inspector' });
  const button = (name: string) => {
    return page.getByRole('button', { exact: true, name });
  };

  await rows.nth(0).click();
  await rows.nth(1).click();
  await button('Back').click();
  await button('Forward').click();
  await button('Back').click();
  await expect(inspector).toContainText('Page 1 of 6.');
  await button('Preview').click();
  await expect(previewPageField(page)).toHaveValue('1', { timeout: 60000 });
  await expect(button('Inspect')).toBeVisible();

  await button('Next preview page').click();
  await button('Next preview page').click();
  await expect(button('Inspect page 3')).toBeVisible();
  await previewPageField(page).fill('5');
  await previewPageField(page).press('Enter');
  await expect(button('Inspect page 5')).toBeVisible();
  // The selection is still page 1, and so is the way forward from it.
  await expect(rows.nth(0)).toHaveAttribute('aria-current', 'true');
  await button('Forward').click();
  await expect(inspector).toContainText('Page 2 of 6.');
  await button('Back').click();
  await expect(inspector).toContainText('Page 1 of 6.');

  await button('Preview').click();
  await previewPageField(page).fill('5');
  await previewPageField(page).press('Enter');
  await button('Inspect page 5').press('Enter');
  await expect(inspector).toContainText('Page 5 of 6.');
  await expect(rows.nth(4)).toHaveAttribute('aria-current', 'true');
  await expect(documentInspection(page).locator('[data-inspector-title]')).toBeFocused();
  await expect(button('Forward')).toBeDisabled();

  // The preview opens on that page again, and its button leads back to it.
  await button('Preview').click();
  await expect(previewPageField(page)).toHaveValue('5', { timeout: 60000 });
  await button('Inspect').click();
  await expect(inspector).toContainText('Page 5 of 6.');
  await button('Back').click();
  await expect(inspector).toContainText('Page 1 of 6.');
});

test('leads back to an object opened from the previewed page, and to the overview until the reader goes to another page', async ({
  page,
}) => {
  test.setTimeout(90000);
  const rows = await openManyPages(page, 3);
  const button = (name: string) => {
    return page.getByRole('button', { exact: true, name });
  };

  await rows.nth(1).click();
  await page.getByRole('region', { name: 'Object inspector' }).getByRole('button', { exact: true, name: '6 0 R' }).first().click();
  await button('Preview').click();
  await expect(previewPageField(page)).toHaveValue('2', { timeout: 60000 });
  await button('Next preview page').click();
  await expect(button('Inspect page 3')).toBeVisible();
  await button('Previous preview page').click();
  await button('Inspect').click();
  await expect(page.getByRole('heading', { name: /6 0\s+obj/ })).toBeVisible();

  await page
    .getByRole('navigation', { name: 'Document sections' })
    .getByRole('button', { name: /^Overview/ })
    .click();
  await button('Preview').click();
  await expect(previewPageField(page)).toHaveValue('2', { timeout: 60000 });
  await button('Inspect').click();
  await expect(page.getByRole('heading', { name: 'Document overview' })).toBeVisible();
  await button('Preview').click();
  await button('Previous preview page').click();
  // The preview and its button are as they were after a visit to another page of the site.
  await page.getByRole('link', { exact: true, name: 'User guide' }).click();
  await expect(page).toHaveURL(/\/guide$/);
  await page.goBack();
  await button('Inspect page 1').click();
  await expect(page.getByRole('region', { name: 'Object inspector' })).toContainText('Page 1 of 3.');

  // Going back to the overview starts again.
  await button('Back').click();
  await button('Preview').click();
  await expect(previewPageField(page)).toHaveValue('1', { timeout: 60000 });
  await button('Inspect').click();
  await expect(page.getByRole('heading', { name: 'Document overview' })).toBeVisible();
});

test('goes to a typed preview page, and puts the number back when it is not one', async ({ page }) => {
  test.setTimeout(90000);
  const rows = await openManyPages(page, 1016);
  const field = previewPageField(page);
  const shows = async (number: number) => {
    await expect(field).toHaveValue(String(number));
    await expect(page.getByRole('img', { exact: true, name: `many-pages.pdf, page ${number}` })).toBeVisible();
  };

  await rows.nth(0).click();
  await previewButton(page).click();
  await expect(field).toHaveValue('1', { timeout: 60000 });
  await expect(field).toHaveAttribute('inputmode', 'numeric');

  // A click selects the number, so typing replaces it, and Enter selects it again.
  await field.click();
  await page.keyboard.type('437');
  await expect(page.getByRole('img', { exact: true, name: 'many-pages.pdf, page 1' })).toBeVisible();
  await page.keyboard.press('Enter');
  await shows(437);
  await expect(field).toBeFocused();
  await page.keyboard.type('1016');
  await page.keyboard.press('Enter');
  await shows(1016);
  expect(
    await field.evaluate((element: HTMLInputElement) => {
      return element.scrollWidth <= element.clientWidth;
    })
  ).toBe(true);

  for (const [text, number] of [
    ['0', 1],
    [' 012 ', 12],
    ['5000', 1016],
  ] as const) {
    await field.fill(text);
    await field.press('Enter');
    await shows(number);
  }

  for (const text of ['', '4.5', '-3', 'page 7']) {
    await field.fill(text);
    await field.press('Enter');
    await shows(1016);
  }

  await field.fill('9');
  await field.press('Escape');
  await expect(field).toHaveValue('1016');
  await field.fill('9');
  await field.press('Tab');
  await shows(9);
  // Leaving the field with a click on Next goes to the typed page first.
  await field.fill('20');
  await page.getByRole('button', { exact: true, name: 'Next preview page' }).click();
  await shows(21);
});

test('keeps a half-typed preview page out of a press elsewhere and a change of window', async ({ page }) => {
  test.setTimeout(90000);
  const rows = await openManyPages(page, 6);
  const field = previewPageField(page);
  const inspector = page.getByRole('region', { name: 'Object inspector' });

  await rows.nth(0).click();
  await previewButton(page).click();
  await expect(field).toHaveValue('1', { timeout: 60000 });
  await field.fill('5');
  await field.press('Enter');

  // The browser sends this when the window loses focus. The field is still the active element.
  await field.fill('4');

  await field.evaluate((element) => {
    element.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
  });

  await expect(field).toHaveValue('4');
  await expect(page.getByRole('button', { exact: true, name: 'Inspect page 5' })).toBeVisible();

  // The button does what it says when pressed, not what the typed number would make it say.
  await page.getByRole('button', { exact: true, name: 'Inspect page 5' }).click();
  await expect(inspector).toContainText('Page 5 of 6.');
  await previewButton(page).click();
  await expect(field).toHaveValue('5', { timeout: 60000 });
  await field.fill('2');
  await page.getByRole('button', { exact: true, name: 'Save place' }).click();
  await expect(field).toHaveValue('5');
  await field.fill('2');
  await page.getByRole('button', { exact: true, name: 'Inspect' }).click();
  await expect(inspector).toContainText('Page 5 of 6.');
});

test('keeps the preview buttons in place and in view while paging in a narrow pane', async ({ page }) => {
  test.setTimeout(90000);
  await page.setViewportSize({ height: 900, width: 1200 });
  const rows = await openManyPages(page, 1016);
  const field = previewPageField(page);

  await rows.nth(0).click();
  const divider = (await page.locator('[data-workspace="desktop"]').getByRole('separator').last().boundingBox())!;

  await page.mouse.move(divider.x + divider.width / 2, 400);
  await page.mouse.down();
  await page.mouse.move(100, 400, { steps: 8 });
  await page.mouse.up();
  await previewButton(page).click();
  await expect(field).toHaveValue('1', { timeout: 60000 });
  const pane = (await page.getByRole('main', { name: 'Document inspection' }).boundingBox())!;
  const first = (await page.getByRole('button', { exact: true, name: 'Inspect' }).boundingBox())!;

  expect(pane.width).toBeLessThan(310);
  expect(first.x + first.width).toBeLessThanOrEqual(pane.x + pane.width);
  await field.fill('1016');
  await field.press('Enter');
  expect(await page.getByRole('button', { exact: true, name: 'Inspect page 1016' }).boundingBox()).toEqual(first);
});

test('says when the previewed page has no object in the inspector, instead of opening another', async ({ page }) => {
  test.setTimeout(90000);
  await cacheEngineAssets(page);
  const { expectImage, preview, rows } = await openCountedPages(page, 3, {
    kids: '[<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] >> 3 0 R 4 0 R]',
  });

  const reason = 'Page 1 can’t be opened in the inspector, because the inspector has no page object for it.';

  // The preview opens on that page from the overview, before the reader goes to another.
  await page
    .getByRole('navigation', { name: 'Document sections' })
    .getByRole('button', { name: /^Overview/ })
    .click();
  await previewButton(page).click();
  await expectImage(1, 200);
  await expect(preview).toContainText(reason);
  await page.getByRole('button', { exact: true, name: 'Close preview' }).click();
  await expect(page.getByRole('heading', { name: 'Document overview' })).toBeVisible();
  await page
    .getByRole('navigation', { name: 'Document sections' })
    .getByRole('button', { name: /^Pages/ })
    .click();

  await rows.nth(1).click();
  await previewButton(page).click();
  await expectImage(3, 400);
  await previewPageField(page).fill('1');
  await previewPageField(page).press('Enter');
  await expectImage(1, 200);
  await expect(preview).toContainText(reason);
  await expect(page.getByRole('button', { name: /^Inspect/ }).filter({ hasText: /^Inspect( page \d+)?$/ })).toHaveCount(0);
  await page.getByRole('button', { exact: true, name: 'Close preview' }).click();
  await expect(page.getByRole('region', { name: 'Object inspector' })).toContainText('Page 3 of 3.');
});

test('finds a page by its number in Objects search', async ({ page }) => {
  await openManyPages(page, 1016);
  await page.getByRole('textbox', { exact: true, name: 'Search document' }).fill('Page 437');
  await page.getByRole('button', { exact: true, name: 'Run search' }).click();
  const results = page.getByRole('region', { exact: true, name: 'Search results' });

  await expect(results).toContainText('1 match');
  await expect(results.locator('[data-search-result]')).toHaveText('Page 437875 0 obj');
  await expect(page.getByRole('region', { name: 'Object inspector' })).toContainText('Page 437 of 1,016.');
});

test('opens the listing of a repeated page that Objects search was asked for', async ({ page }) => {
  await openRepeatedPages(page, '[4 0 R 3 0 R 3 0 R 5 0 R]');
  await page.getByRole('textbox', { exact: true, name: 'Search document' }).fill('page 3');
  await page.getByRole('button', { exact: true, name: 'Run search' }).click();
  await expect(page.getByRole('region', { name: 'Object inspector' })).toContainText('Page 3 of 4.');
});

test('moves focus to the title when the keyboard opens another listing of the selected page', async ({ page }) => {
  await cacheEngineAssets(page);
  const { rows } = await openCountedPages(page, 3, { kids: '[3 0 R 3 0 R 5 0 R]' });

  await rows.nth(0).click();
  await previewButton(page).click();
  await expect(previewPageField(page)).toHaveValue('1', { timeout: 60000 });
  await previewPageField(page).fill('2');
  await previewPageField(page).press('Enter');
  await page.getByRole('button', { exact: true, name: 'Inspect page 2' }).press('Enter');
  await expect(page.getByRole('region', { name: 'Object inspector' })).toContainText('Page 2 of 3.');
  await expect(documentInspection(page).locator('[data-inspector-title]')).toBeFocused();
});

test('gives the preview page field a 44px tap area at 390px', async ({ page }) => {
  await page.setViewportSize({ height: 844, width: 390 });
  await openMinimal(page);
  await page.getByRole('button', { exact: true, name: 'Page preview' }).click();
  const field = previewPageField(page);

  await expect(field).toHaveValue('1', { timeout: 60000 });
  const label = page.locator('label').filter({ has: field });

  expect((await tapArea(label)).side).toBeGreaterThanOrEqual(TAP_AREA);
  // The text beside the field focuses it too.
  const box = (await label.boundingBox())!;

  await label.click({ position: { x: box.width - 4, y: box.height / 2 } });
  await expect(field).toBeFocused();
});

test('does not preview another page when PDFium has one under the number of a page it does not load', async ({ page }) => {
  test.setTimeout(90000);
  await cacheEngineAssets(page);
  // PDFium goes round the loop, so its page 3 is page 1 again.
  const { expectImage, preview, rows, warning } = await openCountedPages(page, 3, {
    kids: '[3 0 R 6 0 R 5 0 R]',
    nodes: [[6, '<< /Type /Pages /Parent 2 0 R /Kids [4 0 R 2 0 R] /Count 2 >>']],
  });

  await expect(rows).toHaveText(['Page 13 0 obj', 'Page 24 0 obj', 'Page 35 0 obj']);
  await rows.nth(2).click();
  await previewButton(page).click();
  await expect(warning).toContainText('PDFium doesn’t load page 3 (5 0 obj)', { timeout: 60000 });
  await expect(preview.getByRole('img')).toHaveCount(0);
  await preview.getByRole('button', { exact: true, name: 'Next preview page' }).click();
  await expectImage(3, 300);
  await preview.getByRole('button', { exact: true, name: 'Previous preview page' }).click();
  await expectImage(2, 400);
});

/** Opens an object from the list in All objects. */
const openObjectRow = async (page: Page, id: string) => {
  await page
    .getByRole('complementary', { exact: true, name: 'Structure explorer' })
    .getByRole('button', { name: new RegExp(`\\b${id} obj`) })
    .click();
  await expect(page.getByRole('heading', { name: new RegExp(`\\b${id}\\s+obj`) })).toBeVisible();
};

for (const [name, target, options] of [
  ['the page tree does not list', '5 0', { kids: '[3 0 R 4 0 R]' }],
  [
    'Pages leaves out past the root /Count',
    '6 0',
    { kids: '[3 0 R 4 0 R 6 0 R]', nodes: [[6, '<< /MediaBox [0 0 300 200] >>']] as [number, string][] },
  ],
  [
    'whose /Type is a reference',
    '6 0',
    {
      kids: '[3 0 R 4 0 R]',
      nodes: [
        [6, '<< /Type 7 0 R /MediaBox [0 0 300 200] >>'],
        [7, '/Page'],
      ] as [number, string][],
    },
  ],
] as const) {
  test(`says the preview can't show a page object ${name}, however it is opened`, async ({ page }) => {
    test.setTimeout(120000);
    await cacheEngineAssets(page);
    const { expectImage, preview, rows, warning } = await openCountedPages(page, 2, options);
    const sections = page.getByRole('navigation', { name: 'Document sections' });
    const message = `Pages doesn’t list ${target} obj and PDFium doesn’t load it as a page, so the preview can’t show it.`;

    await expect(rows).toHaveText(['Page 13 0 obj', 'Page 24 0 obj']);
    await rows.nth(1).click();
    await sections.getByRole('button', { exact: true, name: 'All objects' }).click();

    // A font isn't a page, so the preview stays on the page before it.
    await openObjectRow(page, '12 0');
    await previewButton(page).click();
    await expectImage(2, 400);
    await expect(warning).toHaveCount(0);

    await openObjectRow(page, target);
    await previewButton(page).click();
    await expect(warning).toContainText(message, { timeout: 60000 });
    await expect(preview.getByRole('img')).toHaveCount(0);
    await expect(previewPageField(page)).toHaveValue('');
    await expect(preview.getByRole('button', { exact: true, name: 'Next preview page' })).toBeDisabled();
    await preview.getByRole('button', { exact: true, name: 'Previous preview page' }).click();
    await expectImage(2, 400);

    await page.getByRole('button', { exact: true, name: 'Inspect page 2' }).click();
    await page.getByRole('button', { exact: true, name: 'Back' }).click();
    await page.getByRole('button', { exact: true, name: 'Save place' }).click();
    await sections.getByRole('button', { name: /^Pages/ }).click();
    await rows.nth(0).click();
    await previewButton(page).click();
    await expectImage(1, 300);

    // Back to the Pages summary, which keeps the page before it, then to the object in All objects.
    await page.getByRole('button', { exact: true, name: 'Back' }).click();
    await previewButton(page).click();
    await expectImage(1, 300);
    await page.getByRole('button', { exact: true, name: 'Back' }).click();
    await previewButton(page).click();
    await expect(warning).toContainText(message, { timeout: 60000 });
    await page.getByRole('button', { exact: true, name: 'Forward' }).click();
    await page.getByRole('button', { exact: true, name: 'Forward' }).click();
    await previewButton(page).click();
    await expectImage(1, 300);

    await savedBookmark(page).click();
    await previewButton(page).click();
    await expect(warning).toContainText(message, { timeout: 60000 });
  });
}

test("says the preview can't show a page past the part of a /Kids array the inspector keeps", async ({ page }) => {
  test.setTimeout(90000);
  await cacheEngineAssets(page);
  const { expectImage, preview, rows, warning } = await openCountedPages(page, 2, {
    kids: `[3 0 R 4 0 R ${'5 0 R '.repeat(251000)}6 0 R]`,
    nodes: [[6, '<< /MediaBox [0 0 300 200] >>']],
    openTimeout: 60000,
  });

  await rows.nth(1).click();
  await page.getByRole('navigation', { name: 'Document sections' }).getByRole('button', { exact: true, name: 'All objects' }).click();
  await openObjectRow(page, '6 0');
  await previewButton(page).click();
  await expect(warning).toContainText('Pages doesn’t list 6 0 obj and PDFium doesn’t load it as a page', { timeout: 60000 });
  await expect(preview.getByRole('img')).toHaveCount(0);
  await preview.getByRole('button', { exact: true, name: 'Previous preview page' }).click();
  await expectImage(2, 400);
});

test("previews a page that only PDFium's copy of the page tree lists", async ({ page }) => {
  test.setTimeout(90000);
  await cacheEngineAssets(page);
  const { bytes } = keptObjectPdf({
    sections: [
      {
        entries: { 2: 'older', 7: 'page', 8: 'font' },
        format: 'table',
        objects: [
          ['older', 2, '<< /Type /Pages /Kids [7 0 R] /Count 1 >>', 1],
          ['page', 7, '<< /MediaBox [0 0 300 300] >>'],
          ['font', 8, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'],
        ],
      },
      { entries: { 2: 'newer' }, format: 'table', objects: [['newer', 2, KEPT_OBJECT_BODIES.letterTree]] },
    ],
  });

  await page.getByLabel('Open local PDF').setInputFiles({ buffer: Buffer.from(bytes), mimeType: 'application/pdf', name: 'two-trees.pdf' });
  await expect(page.getByRole('contentinfo')).toContainText('objects indexed');

  const sections = page.getByRole('navigation', { name: 'Document sections' });
  const preview = page.getByRole('region', { exact: true, name: 'Rendered page preview' });
  const image = preview.getByRole('img', { exact: true, name: 'two-trees.pdf, page 1' });

  await sections.getByRole('button', { name: /^Pages/ }).click();
  await page
    .getByRole('navigation', { name: 'Page relationships' })
    .getByRole('button', { name: /^Page \d/ })
    .click();
  await sections.getByRole('button', { exact: true, name: 'All objects' }).click();

  // A font isn't a page, so the preview stays on the page before it, which PDFium doesn't load.
  await openObjectRow(page, '8 0');
  await previewButton(page).click();
  await expect(preview.getByRole('alert')).toContainText('PDFium doesn’t load page 1 (5 0 obj)', { timeout: 60000 });

  await openObjectRow(page, '7 0');
  await previewButton(page).click();
  await expect(image).toBeVisible({ timeout: 60000 });
  await expect(previewPageField(page)).toHaveValue('1');
  await expect(preview.getByRole('alert')).toHaveCount(0);

  await openObjectRow(page, '8 0');
  await previewButton(page).click();
  await expect(image).toBeVisible({ timeout: 60000 });
});

test("says the preview can't show a page object with the number PDFium makes up for a page written directly in the page tree", async ({
  page,
}) => {
  test.setTimeout(90000);
  await cacheEngineAssets(page);
  // PDFium doesn't read the entry for 30 0, so it numbers the page written in /Kids from 30.
  const { bytes } = keptObjectPdf({
    sections: [
      {
        entries: { 2: 'tree' },
        format: 'hybrid',
        objects: [
          ['tree', 2, '<< /Type /Pages /Kids [5 0 R << /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] >>] /Count 2 >>'],
          ['unknown', 30, '<< /Type /Page /MediaBox [0 0 300 300] >>'],
        ],
        xrefStm: { 30: 'unknown' },
      },
    ],
  });

  await page.getByLabel('Open local PDF').setInputFiles({ buffer: Buffer.from(bytes), mimeType: 'application/pdf', name: 'made-up.pdf' });
  await expect(page.getByRole('contentinfo')).toContainText('objects indexed');
  await page.getByRole('navigation', { name: 'Document sections' }).getByRole('button', { exact: true, name: 'All objects' }).click();
  await openObjectRow(page, '30 0');
  await previewButton(page).click();

  const preview = page.getByRole('region', { exact: true, name: 'Rendered page preview' });

  await expect(preview.getByRole('alert')).toContainText('Pages doesn’t list 30 0 obj and PDFium doesn’t load it as a page', {
    timeout: 60000,
  });
  await expect(preview.getByRole('img')).toHaveCount(0);
  await expect(previewPageField(page)).toHaveValue('');
});

test('lists a page written directly in the page tree, and previews the page after it', async ({ page }) => {
  test.setTimeout(90000);
  await cacheEngineAssets(page);
  const inline = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] >>';

  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(
      repeatedPagesPdf({ count: 4, kids: `[${inline} 3 0 R 6 0 R 5 0 R]`, nodes: [[6, '<< /MediaBox [0 0 300 200] >>']] }).bytes
    ),
    mimeType: 'application/pdf',
    name: 'inline-page.pdf',
  });
  await page.getByRole('button', { name: /^First page/ }).click();
  await expect(page.getByText('This page is written directly in 2 0 obj, so it has no object of its own to open.')).toBeVisible();
  await page
    .getByRole('navigation', { name: 'Document sections' })
    .getByRole('button', { name: /^Pages/ })
    .click();
  const tree = page.getByRole('navigation', { name: 'Page relationships' });
  const rows = tree.getByRole('button', { name: /^Page \d/ });

  await expect(tree).toContainText('Page 12 0 /Kids[0]');
  await expect(tree).toContainText('Written directly in 2 0 obj, so it has no object to open');
  await expect(rows).toHaveText(['Page 23 0 obj', 'Page 36 0 obj', 'Page 45 0 obj']);
  await rows.nth(2).click();
  await page.getByRole('button', { exact: true, name: 'Preview' }).click();
  const image = page.getByRole('img', { exact: true, name: 'inline-page.pdf, page 4' });

  await expect(previewPageField(page)).toHaveValue('4', { timeout: 60000 });
  // Only page 5 0 is 300 by 500 points.
  await expect
    .poll(() => {
      return image.evaluate((element: HTMLImageElement) => {
        return element.naturalHeight / element.naturalWidth;
      });
    })
    .toBeCloseTo(500 / 300, 1);
});

for (const [name, kids] of [
  ['the same reference', '[4 0 R 3 0 R 3 0 R 5 0 R]'],
  ['another generation', '[4 0 R 3 1 R 3 0 R 5 0 R]'],
]) {
  test(`opens the second listing of a page under its own number when it is listed with ${name}`, async ({ page }) => {
    test.setTimeout(90000);
    await cacheEngineAssets(page);
    const rows = await openRepeatedPages(page, kids);
    const inspector = page.getByRole('region', { name: 'Object inspector' });
    const trail = page.getByLabel('Exploration trail');

    await rows.nth(2).click();
    await expect(trail).toContainText('Page 3');
    await expect(inspector).toContainText('Page 3 of 4.');
    await expect(rows.nth(2)).toHaveAttribute('aria-current', 'true');
    await expect(rows.nth(1)).not.toHaveAttribute('aria-current');
    await page.getByRole('button', { exact: true, name: 'Save place' }).click();
    await page.getByRole('button', { exact: true, name: 'Preview' }).click();
    await expect(previewPageField(page)).toHaveValue('3', { timeout: 60000 });
    await page.getByRole('button', { exact: true, name: 'Inspect' }).click();

    // The content stream leads back to the listing it was opened from.
    await inspector.getByRole('button', { exact: true, name: '13 0 R' }).first().click();
    await inspector.getByRole('button', { name: /^Page 3 · 3 0 obj/ }).click();
    await expect(inspector).toContainText('Page 3 of 4.');

    // The later /Kids entry in the comparison is the listing already open.
    await inspector.getByRole('button', { exact: true, name: '2 0 R' }).first().click();
    await page.getByRole('button', { exact: true, name: 'Pin to compare' }).click();
    await rows.nth(2).click();
    await page.getByRole('region', { name: 'Object comparison' }).getByRole('button', { exact: true, name: '3 0 R' }).last().click();
    await expect(inspector).toContainText('Page 3 of 4.');
    await page.getByRole('button', { exact: true, name: 'Unpin object' }).click();

    await rows.nth(1).click();
    await expect(inspector).toContainText('Page 2 of 4.');
    await page.getByRole('button', { exact: true, name: 'Back' }).click();
    await expect(inspector).toContainText('Page 3 of 4.');
    await rows.nth(0).click();
    await page.getByRole('region', { name: 'Saved places' }).getByRole('button', { exact: true, name: 'Page 3 · 3 0 obj' }).click();
    await expect(trail).toContainText('Page 3');
    await expect(inspector).toContainText('Page 3 of 4.');

    await page
      .getByRole('navigation', { name: 'Document sections' })
      .getByRole('button', { name: /^Resources/ })
      .click();
    await page.getByRole('button', { exact: true, name: 'Page 3' }).click();
    await expect(inspector).toContainText('Page 3 of 4.');
  });
}

test('opens a repeated page under the number of the pin or the /Kids entry that was followed', async ({ page }) => {
  const rows = await openRepeatedPages(page);
  const inspector = page.getByRole('region', { name: 'Object inspector' });

  await rows.nth(2).click();

  // The pinned page opens under the number it was pinned under.
  const comparison = page.getByRole('region', { name: 'Object comparison' });

  await page.getByRole('button', { exact: true, name: 'Pin to compare' }).click();
  await rows.nth(3).click();
  await comparison.getByRole('button', { name: /· 3 0 obj$/ }).click();
  await expect(inspector).toContainText('Page 3 of 4.');
  await page.getByRole('button', { exact: true, name: 'Unpin object' }).click();

  // Each /Kids entry opens the page under its own number, whichever listing led to the page tree.
  await inspector.getByRole('button', { exact: true, name: '2 0 R' }).first().click();
  await expect(inspector.getByRole('button', { name: /→ \[1\]/ })).toContainText('Page 2');
  await expect(inspector.getByRole('button', { name: /→ \[2\]/ })).toContainText('Page 3');
  await inspector.getByRole('button', { exact: true, name: '3 0 R' }).first().click();
  await expect(inspector).toContainText('Page 2 of 4.');
  await inspector.getByRole('button', { exact: true, name: '2 0 R' }).first().click();
  await inspector.getByRole('button', { exact: true, name: '3 0 R' }).nth(1).click();
  await expect(inspector).toContainText('Page 3 of 4.');
  await expect(rows.nth(2)).toHaveAttribute('aria-current', 'true');

  // So does a /Kids entry in the comparison.
  await page.getByRole('button', { exact: true, name: 'Pin to compare' }).click();
  await inspector.getByRole('button', { exact: true, name: '2 0 R' }).first().click();
  await comparison.getByRole('button', { exact: true, name: '3 0 R' }).first().click();
  await expect(inspector).toContainText('Page 2 of 4.');
  await page.getByRole('button', { exact: true, name: 'Unpin object' }).click();
});

test('counts a text match once on a page the page tree lists twice', async ({ page }) => {
  test.setTimeout(90000);
  await cacheEngineAssets(page);
  await openRepeatedPages(page);
  await selectSearchScope(page, 'pageText');
  await page.getByRole('textbox', { exact: true, name: 'Search document' }).fill('Object 3');
  await page.getByRole('button', { exact: true, name: 'Run search' }).click();
  const results = page.getByRole('region', { exact: true, name: 'Search results' });

  await expect(results).toContainText('Page 2', { timeout: 60000 });
  await expect(results).toContainText('1 text match');
});

test('renders a local EmbedPDF preview without external requests or runtime errors', async ({ page }) => {
  test.setTimeout(90000);
  const errors: string[] = [];
  const externalRequests: string[] = [];
  const writes: string[] = [];
  const appOrigin = new URL(page.url()).origin;

  page.on('pageerror', (error) => {
    return errors.push(error.message);
  });

  page.on('request', (request) => {
    if (!request.url().startsWith(`${appOrigin}/`) && !/^(?:blob:|data:)/.test(request.url())) {
      externalRequests.push(request.url());
    }

    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method())) {
      writes.push(`${request.method()} ${request.url()}`);
    }
  });

  await upload(page, 'minimal.pdf');
  await page.getByRole('button', { exact: true, name: 'Page preview' }).click();
  const image = page.getByRole('img', {
    exact: true,
    name: 'minimal.pdf, page 1',
  });

  await expect(image).toBeVisible({ timeout: 60000 });
  await expect
    .poll(() => {
      return image.evaluate((element: HTMLImageElement) => {
        return element.complete && element.naturalWidth > 0;
      });
    })
    .toBe(true);
  await expect(page.getByRole('button', { exact: true, name: 'Previous preview page' })).toBeDisabled();
  await expect(page.getByRole('button', { exact: true, name: 'Next preview page' })).toBeDisabled();
  await page.getByRole('button', { exact: true, name: 'Zoom in preview' }).click();
  await expect(page.getByText('125%', { exact: true })).toBeVisible();
  await expect(image).toBeVisible();
  await page.getByRole('button', { exact: true, name: 'Inspect' }).click();
  await expect(page.getByRole('heading', { name: 'Document overview' })).toBeVisible();
  expect(errors).toEqual([]);
  expect(externalRequests).toEqual([]);
  expect(writes).toEqual([]);
});

test('keeps preview renders within the pixel budget and says when a page is shown smaller or too large', async ({ page }) => {
  test.setTimeout(90000);
  await cacheEngineAssets(page);
  const errors: string[] = [];

  page.on('pageerror', (error) => {
    return errors.push(error.message);
  });

  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(
      pageSizesPdf([
        [612, 792],
        [227, 2835],
        [10, 6000],
        [10, 40000],
      ]).bytes
    ),
    mimeType: 'application/pdf',
    name: 'page-sizes.pdf',
  });
  await expect(page.getByRole('contentinfo')).toContainText('objects indexed');
  await page.getByRole('button', { exact: true, name: 'Page preview' }).click();
  const preview = page.getByRole('region', { exact: true, name: 'Rendered page preview' });
  const image = preview.getByRole('img');
  const reduced = preview.getByRole('status').filter({ hasText: 'Shown at a lower resolution' });
  const zoomIn = preview.getByRole('button', { exact: true, name: 'Zoom in preview' });
  const next = preview.getByRole('button', { exact: true, name: 'Next preview page' });
  const naturalSize = () => {
    return image.evaluate((element: HTMLImageElement) => {
      return element.complete ? `${element.naturalWidth}x${element.naturalHeight}` : null;
    });
  };

  await expect(image).toHaveAttribute('alt', 'page-sizes.pdf, page 1', { timeout: 60000 });
  await expect.poll(naturalSize).toBe('1000x1294');
  await expect(reduced).toHaveCount(0);

  // A metre-long receipt at 200% fits the budget at full size.
  await next.click();

  for (const zoom of ['125%', '150%', '175%', '200%']) {
    await zoomIn.click();
    await expect(preview.getByText(zoom, { exact: true })).toBeVisible();
  }

  await expect(image).toHaveAttribute('alt', 'page-sizes.pdf, page 2');
  await expect.poll(naturalSize).toBe('2000x24978');
  await expect(reduced).toHaveCount(0);

  // At the zoom width the strip would be 2000 × 1,200,000 pixels.
  await next.click();
  await expect(image).toHaveAttribute('alt', 'page-sizes.pdf, page 3');
  await expect.poll(naturalSize).toBe('50x30000');
  await expect(reduced).toBeVisible();
  expect((await image.boundingBox())!.width).toBeLessThanOrEqual(50);

  await next.click();
  const tooLarge = preview.getByRole('alert');

  await expect(tooLarge).toContainText('Page too large to preview');
  await expect(tooLarge).toContainText('Page 4 is 10 × 40,000 points.');
  await expect(image).toHaveCount(0);
  await expect(preview.getByRole('button', { exact: true, name: 'Zoom out preview' })).toBeEnabled();

  await preview.getByRole('button', { exact: true, name: 'Previous preview page' }).click();
  await expect(image).toHaveAttribute('alt', 'page-sizes.pdf, page 3');
  await expect(tooLarge).toHaveCount(0);
  await page.getByRole('button', { exact: true, name: 'Inspect page 3' }).click();
  await expect(page.getByRole('region', { name: 'Object inspector' })).toContainText('Page 3 of 4.');
  expect(errors).toEqual([]);
});

const servesHeaders = () => {
  return Boolean(process.env.PLAYWRIGHT_CLOUDFLARE || process.env.PLAYWRIGHT_BASE_URL);
};

/** A stylesheet host the policy blocks, so the collector can prove it sees violations and then ignore this one. */
const POLICY_CONTROL_HOST = 'policy-check.invalid';

/**
 * Collects Content Security Policy violations from every document the page loads, and the browser's CSP console
 * errors. Call it before navigating. A violation inside a worker fires on the worker, not the document, and only
 * WebKit forwards its console error, so the tests catch blocked worker requests through the features they break.
 */
const collectPolicyViolations = async (page: Page) => {
  const violations: string[] = [];
  let controlSeen = false;
  const record = (violation: string) => {
    if (violation.includes(POLICY_CONTROL_HOST)) {
      controlSeen = true;
    } else {
      violations.push(violation);
    }
  };

  await page.exposeFunction('reportPolicyViolation', record);

  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (event) => {
      const report = (window as typeof window & { reportPolicyViolation: (violation: string) => void }).reportPolicyViolation;

      report(`${event.effectiveDirective} blocked ${event.blockedURI || 'inline content'} in ${event.sourceFile || event.documentURI}`);
    });
  });

  page.on('console', (message) => {
    if (message.type() === 'error' && /content.security.policy/i.test(message.text())) {
      record(message.text());
    }
  });

  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: 'See how a PDF is built' })).toBeVisible();

  await page.evaluate((host) => {
    const link = document.createElement('link');

    link.rel = 'stylesheet';
    link.href = `https://${host}/control.css`;
    document.head.append(link);
  }, POLICY_CONTROL_HOST);

  await expect
    .poll(() => {
      return controlSeen;
    })
    .toBe(true);

  return violations;
};

test('sends the security and permissions policy headers on pages, assets and security.txt', async ({ page }) => {
  test.skip(!servesHeaders(), 'Only the Pages runtime applies public/_headers');
  // Workers take their policy from their own script's response, so hashed assets need it too.
  const home = await (await page.request.get('/')).text();
  const asset = home.match(/\/assets\/[\w-]+\.js/)?.[0];

  expect(asset).toBeDefined();
  for (const path of [
    '/',
    '/about',
    '/examples/large-pdf',
    '/missing-page',
    '/theme.js',
    '/samples/minimal.pdf',
    '/.well-known/security.txt',
    asset!,
  ]) {
    const response = await page.request.get(path);
    const headers = response.headers();

    expect(headers['content-security-policy'], path).toBe(
      "default-src 'self'; script-src 'self' 'wasm-unsafe-eval' https://static.cloudflareinsights.com; style-src 'self'; " +
        "img-src 'self' blob:; font-src 'self'; connect-src 'self' https://cloudflareinsights.com; worker-src 'self'; " +
        "object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
    );
    expect(headers['cross-origin-opener-policy'], path).toBe('same-origin');
    expect(headers['x-frame-options'], path).toBe('DENY');
    expect(headers['strict-transport-security'], path).toBe('max-age=31536000; includeSubDomains');
    expect(headers['permissions-policy'], path).toBe(
      'accelerometer=(), autoplay=(), bluetooth=(), camera=(), display-capture=(), encrypted-media=(), fullscreen=(), ' +
        'geolocation=(), gyroscope=(), hid=(), idle-detection=(), magnetometer=(), microphone=(), midi=(), payment=(), ' +
        'picture-in-picture=(), publickey-credentials-get=(), screen-wake-lock=(), serial=(), usb=(), xr-spatial-tracking=(), ' +
        'clipboard-read=(), clipboard-write=(self)'
    );
  }
});

test('serves security.txt as plain text with a contact and a future expiry', async ({ page }) => {
  test.skip(!servesHeaders(), 'Only the Pages runtime serves public/ as deployed');
  const response = await page.request.get('/.well-known/security.txt');
  const body = await response.text();
  const expires = body.match(/^Expires: (.+)$/m)?.[1];

  expect(response.status()).toBe(200);
  expect(response.headers()['content-type']).toMatch(/^text\/plain/);
  expect(body).toMatch(/^Contact: https:\/\/github\.com\/antonsamper\/pdf-internals-viewer\/security\/advisories\/new$/m);
  expect(body).not.toContain('@');
  expect(expires).toBeDefined();
  // Fails a month early so the renewal lands before readers see an expired file.
  expect(Date.parse(expires!), 'Renew Expires in public/.well-known/security.txt').toBeGreaterThan(Date.now() + 30 * 24 * 60 * 60 * 1000);
});

test('copies hex bytes under the permissions policy', async ({ browserName, context, page }) => {
  test.skip(!servesHeaders(), 'Only the Pages runtime applies public/_headers');

  // Only Chromium enforces clipboard-write from Permissions-Policy, and only it lets Playwright grant clipboard access.
  if (browserName === 'chromium') {
    await context.grantPermissions(['clipboard-write']);
  }

  await openMinimal(page);
  await selectSearchScope(page, 'hex');
  await page.getByRole('textbox', { exact: true, name: 'Search document' }).fill('25 50 44 46');
  await page.getByRole('button', { exact: true, name: 'Run search' }).click();
  await page.getByRole('region', { exact: true, name: 'Search results' }).getByRole('button', { name: /0x0/ }).click();
  await expect(page.locator('[data-hex-status]')).toContainText('4 bytes selected');
  await page.getByRole('button', { exact: true, name: 'Copy selected bytes as hexadecimal' }).click();
  await expect(page.locator('[data-hex-status]')).toContainText('Copied 4 bytes as hexadecimal.');
  await expect(page.getByText('Clipboard unavailable')).toHaveCount(0);
});

test('copies an object as markdown under the permissions policy', async ({ browserName, context, page }) => {
  test.skip(!servesHeaders(), 'Only the Pages runtime applies public/_headers');

  if (browserName === 'chromium') {
    await context.grantPermissions(['clipboard-write']);
  }

  await openMinimal(page);
  await page.getByRole('button', { exact: true, name: 'First page' }).click();
  const inspector = page.getByRole('region', { exact: true, name: 'Object inspector' });

  await inspector.getByRole('button', { exact: true, name: 'Copy as Markdown' }).click();
  await expect(inspector.getByRole('status').filter({ hasText: 'Copied as Markdown.' })).toBeVisible();
  await expect(inspector.getByText('Clipboard unavailable')).toHaveCount(0);
});

test('names one copied byte in the singular and several in the plural', async ({ page }) => {
  await openMinimal(page);

  // Not every engine lets a test write to the clipboard.
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => {} } });
  });

  const status = page.locator('[data-hex-status]');
  const copy = page.getByRole('button', { exact: true, name: 'Copy selected bytes as hexadecimal' });

  await page.getByRole('textbox', { exact: true, name: 'Go to offset' }).fill('0');
  await page.getByRole('button', { exact: true, name: 'Jump to offset' }).click();
  await copy.click();
  await expect(status).toContainText('Copied 1 byte as hexadecimal.');
  await selectSearchScope(page, 'hex');
  await page.getByRole('textbox', { exact: true, name: 'Search document' }).fill('25 50 44 46');
  await page.getByRole('button', { exact: true, name: 'Run search' }).click();
  await page.getByRole('region', { exact: true, name: 'Search results' }).getByRole('button', { name: /0x0/ }).click();
  await expect(status).toContainText('4 bytes selected');
  await copy.click();
  await expect(status).toContainText('Copied 4 bytes as hexadecimal.');
});

test('copies an object as markdown without a network request', async ({ page }) => {
  await upload(page, 'resources.pdf');

  // Playwright can read the clipboard only in Chromium, so a stub records what the app writes in every engine.
  await page.evaluate(() => {
    const target = window as typeof window & { copied?: string };
    const clipboard = {
      write: async (items: ClipboardItem[]) => {
        target.copied = await (await items[0]!.getType('text/plain')).text();
      },
      writeText: async (text: string) => {
        target.copied = text;
      },
    };

    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: clipboard });
  });

  await page.getByRole('button', { exact: true, name: 'First page' }).click();
  const inspector = page.getByRole('region', { exact: true, name: 'Object inspector' });

  await inspector.getByTitle('Open object 4 0 in the inspector').click();
  await expect(inspector.getByRole('heading', { name: /4 0\s+obj/ })).toBeVisible();
  const requests: string[] = [];

  page.on('request', (request) => {
    requests.push(request.url());
  });

  await inspector.getByRole('button', { exact: true, name: 'Copy as Markdown' }).click();
  await expect(inspector.getByRole('status').filter({ hasText: 'Copied as Markdown.' })).toBeVisible();
  const copied = await page.evaluate(() => {
    return (window as typeof window & { copied?: string }).copied ?? '';
  });

  expect(copied).toMatch(/^# PDF object 4 0 \(`Stream`\)\n/);
  expect(copied).toContain('- Source: original file bytes at offset 0x');
  expect(copied).toContain('## Referenced by (1 object)\n\n- `3 0 obj` (`Page 1`) via `/Contents`');
  expect(copied).toContain('## Source (original file bytes, up to the stream data)');
  expect(copied).toMatch(/## Decoded stream data \(\d+ bytes\)\n\n```\nBT\n/);
  expect(requests).toEqual([]);
});

test('walks every public page and opens every sample without a policy violation', async ({ page }) => {
  test.skip(!servesHeaders(), 'Only the Pages runtime applies public/_headers');
  test.setTimeout(120000);
  const violations = await collectPolicyViolations(page);
  const sitemap = await (await page.request.get('/sitemap.xml')).text();
  const paths = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(([, location]) => {
    return new URL(location).pathname;
  });

  expect(paths.length).toBeGreaterThan(20);
  for (const path of [...paths, '/missing-page']) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 }).first(), path).toBeVisible();
  }

  const samples = (await readdir(resolve('public/samples'))).filter((file) => {
    return file.endsWith('.pdf');
  });

  expect(samples.length).toBeGreaterThan(10);
  for (const file of samples) {
    await page.goto(`/?sample=${file.replace(/\.pdf$/, '')}`);
    await expect(page.locator('[data-filename]'), file).toContainText(file);
    await expect(page.getByRole('contentinfo'), file).toContainText('objects indexed');
  }

  expect(violations).toEqual([]);
});

test('previews, searches page text, exports an image and downloads a stream without a policy violation', async ({ page }) => {
  test.skip(!servesHeaders(), 'Only the Pages runtime applies public/_headers');
  test.setTimeout(120000);
  await cacheEngineAssets(page);
  const violations = await collectPolicyViolations(page);

  await upload(page, 'minimal.pdf');
  await page.getByRole('button', { exact: true, name: 'Page preview' }).click();
  const preview = page.getByRole('img', { exact: true, name: 'minimal.pdf, page 1' });

  await expect(preview).toBeVisible({ timeout: 60000 });
  await expect
    .poll(() => {
      return preview.evaluate((element: HTMLImageElement) => {
        return element.complete && element.naturalWidth > 0;
      });
    })
    .toBe(true);
  await page.getByRole('button', { exact: true, name: 'Inspect' }).click();

  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(pageTextSearchPdf(true).bytes),
    mimeType: 'application/pdf',
    name: 'split-text.pdf',
  });
  await expect(page.getByRole('contentinfo')).toContainText('5 objects indexed');
  await selectSearchScope(page, 'pageText');
  await page.getByRole('textbox', { exact: true, name: 'Search document' }).fill('Hello');
  await page.getByRole('button', { exact: true, name: 'Run search' }).click();
  await expect(page.getByRole('region', { exact: true, name: 'Search results' })).toContainText('1 text match');
  await page.keyboard.press('Escape');

  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(imageExportPdf().bytes),
    mimeType: 'application/pdf',
    name: 'images.pdf',
  });
  await expect(page.getByRole('heading', { exact: true, name: 'Document overview' })).toBeVisible();
  await page
    .getByRole('navigation', { name: 'Document sections' })
    .getByRole('button', { name: /^Resources/ })
    .click();
  const resources = page.getByRole('region', { name: 'Visual resource browser' });

  await resources.getByRole('button', { name: /^Images 1$/ }).click();
  await expect(resources.getByRole('img', { name: /^Image object/ })).toBeVisible();
  const [image] = await Promise.all([
    page.waitForEvent('download'),
    resources.getByRole('button', { exact: true, name: 'Download image' }).click(),
  ]);

  expect(image.suggestedFilename()).toBe('image-6-0.png');

  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(embeddedFilesPdf().bytes),
    mimeType: 'application/pdf',
    name: 'embedded.pdf',
  });
  await expect(page.getByRole('heading', { exact: true, name: 'Document overview' })).toBeVisible();
  await page
    .getByRole('navigation', { name: 'Document sections' })
    .getByRole('button', { exact: true, name: 'Document catalogue' })
    .click();
  await page.getByRole('button', { exact: true, name: '5 0 R' }).first().click();
  await page.getByRole('button', { exact: true, name: '6 0 R' }).first().click();
  const [attachment] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { exact: true, name: 'Download attachment' }).click(),
  ]);

  expect(attachment.suggestedFilename()).toBe('report.txt');
  expect(violations).toEqual([]);
});

test('uses pane navigation at mobile widths without horizontal page overflow', async ({ page }) => {
  await page.setViewportSize({ height: 844, width: 390 });
  await openMinimal(page);
  const panes = page.getByRole('navigation', {
    exact: true,
    name: 'Workspace pane',
  });

  await expect(panes).toBeVisible();
  await page.getByRole('button', { exact: true, name: 'First page' }).click();
  await expect(page.getByRole('heading', { name: /3 0\s+obj/ })).toBeVisible();
  await panes.getByRole('button', { exact: true, name: 'Original bytes' }).click();
  await expect(page.getByRole('region', { name: /^Hexadecimal bytes/ })).toBeVisible();
  await expect(page.locator('[data-hex-byte][data-selected]').first()).toBeVisible();
  await panes.getByRole('button', { exact: true, name: 'Explorer' }).click();
  await expect(page.getByRole('complementary', { exact: true, name: 'Structure explorer' })).toBeVisible();
  await panes.getByRole('button', { exact: true, name: 'Inspector' }).click();
  await expect(page.getByRole('heading', { name: /3 0\s+obj/ })).toBeVisible();
  expect(
    await page.evaluate(() => {
      return document.documentElement.scrollWidth <= window.innerWidth;
    })
  ).toBe(true);
  await page.screenshot({
    animations: 'disabled',
    fullPage: true,
    path: screenshotPath('mobile.png'),
  });
});

test('leaves pinch zoom on in every pane at mobile widths', async ({ page }) => {
  await page.setViewportSize({ height: 844, width: 390 });
  await openMinimal(page);

  for (const name of ['Explorer', 'Inspector', 'Original bytes']) {
    await phonePane(page, name).click();
    const shown = page.locator('[data-pane]:not([inert])');

    await expect(shown).toHaveAttribute('data-pane', name === 'Original bytes' ? 'bytes' : name.toLowerCase());
    // Any element around the touch can turn the gesture off, so this checks the pane's own box and everything outside it.
    expect(
      await shown.locator('> *').evaluate((element) => {
        const blocked: string[] = [];

        for (let current: Element | null = element; current; current = current.parentElement) {
          const { touchAction } = getComputedStyle(current);

          if (touchAction !== 'auto') {
            blocked.push(touchAction);
          }
        }

        return blocked;
      }),
      name
    ).toEqual([]);
  }
});

test('keeps the explorer object list visible on a short mobile screen', async ({ page }) => {
  await page.setViewportSize({ height: 664, width: 390 });
  await openMinimal(page);
  await page
    .getByRole('navigation', { exact: true, name: 'Workspace pane' })
    .getByRole('button', { exact: true, name: 'Explorer' })
    .click();
  const explorer = page.getByRole('complementary', { exact: true, name: 'Structure explorer' });

  await explorer.getByRole('button', { name: /All objects/ }).click();
  expect(
    await explorer.locator('[data-object-list]').evaluate((list) => {
      return list.clientHeight;
    })
  ).toBeGreaterThanOrEqual(200);
  await explorer.getByRole('button', { name: /\b1 0 obj/ }).scrollIntoViewIfNeeded();
  await expect(explorer.getByRole('button', { name: /\b1 0 obj/ })).toBeInViewport();
  await chooseSection(page, /^Pages/);
  await expect(explorer.getByRole('navigation', { name: 'Page relationships' }).getByText('Page 1')).toBeVisible();
  await explorer.getByRole('region', { name: 'Saved places' }).scrollIntoViewIfNeeded();
  await expect(explorer.getByRole('region', { name: 'Saved places' })).toBeInViewport();
});

test('draws the explorer object rows in view after returning from the inspector on mobile', async ({ page }) => {
  await page.setViewportSize({ height: 664, width: 390 });
  const fixture = classicPdf([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [] /Count 0 >>'],
    ...Array.from({ length: 300 }, (_, index): [number, string] => {
      return [index + 3, `<< /Marker (object ${index + 3}) >>`];
    }),
  ]);

  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(fixture.bytes),
    mimeType: 'application/pdf',
    name: 'many-objects.pdf',
  });
  await expect(page.getByRole('contentinfo')).toContainText('302 objects indexed');
  const panes = page.getByRole('navigation', { exact: true, name: 'Workspace pane' });
  const explorer = page.getByRole('complementary', { exact: true, name: 'Structure explorer' });
  const list = explorer.locator('[data-object-list]');

  await panes.getByRole('button', { exact: true, name: 'Explorer' }).click();
  await explorer.getByRole('button', { name: /All objects/ }).click();

  await list.evaluate((element) => {
    element.scrollTop = 8000;
  });

  await explorer.getByRole('button', { name: /\b193 0 obj/ }).click();
  await expect(page.getByRole('heading', { level: 1, name: /193 0\s+obj/ })).toBeVisible();
  await panes.getByRole('button', { exact: true, name: 'Explorer' }).click();
  // Checks the rows against the list's own box: rows outside it are still visible to Playwright, and
  // scrolling one into view would redraw the list and hide the bug.
  await expect
    .poll(() => {
      return list.evaluate((element) => {
        const box = element.getBoundingClientRect();

        return Array.from(element.querySelectorAll('button'))
          .filter((row) => {
            const rowBox = row.getBoundingClientRect();

            return rowBox.bottom > box.top && rowBox.top < box.bottom;
          })
          .map((row) => {
            return row.querySelector('code')?.textContent;
          });
      });
    })
    .toContain('193 0 obj');
});

test('links to the static limitations page without a modal and retains the document', async ({ page }) => {
  await expect(page.getByText('Early preview', { exact: false })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /View limitations/ })).toHaveCount(0);
  await openMinimal(page);
  const footerLink = page.getByRole('contentinfo').getByRole('link', { exact: true, name: 'Limitations' });

  await expect(footerLink).toHaveAttribute('href', '/limitations');
  await footerLink.click();
  await expect(page).toHaveURL(/\/limitations$/);
  await expect(
    page.getByRole('heading', {
      exact: true,
      name: 'Limitations',
    })
  ).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.goBack();
  await expect(page.getByRole('contentinfo')).toContainText('5 objects indexed');
  await expect(page.locator('[data-filename]')).toContainText('minimal.pdf');
});

test('explores a page tree with inherited resources, explanations and labelled connections', async ({ page }) => {
  await openMinimal(page);
  const sections = page.getByRole('navigation', { name: 'Document sections' });

  await sections.getByRole('button', { name: /^Pages/ }).click();
  const tree = page.getByRole('navigation', { name: 'Page relationships' });
  const expand = tree.getByRole('button', {
    exact: true,
    name: 'Expand Page 1 3 0',
  });

  await expand.focus();
  await page.keyboard.press('Enter');
  await expect(tree).toContainText('/Resources (inherited)');
  await tree
    .getByRole('button', {
      exact: true,
      name: 'Content streams · /Contents 4 0 obj',
    })
    .click();
  await expect(page.locator('[data-object-explanation]')).toContainText('content stream referenced by Page 1');
  await expect(page.locator('[data-relationship-links]').last()).toContainText('via /Contents');
  await expect(page.getByRole('navigation', { name: 'Exploration trail' })).toContainText('/Contents');
  await page.getByRole('button', { exact: true, name: 'Back' }).click();
  await expect(tree.getByRole('button', { exact: true, name: 'Collapse Page 1 3 0' })).toBeVisible();
  await tree
    .getByRole('button', {
      exact: true,
      name: 'Expand Resources · /Resources (inherited)',
    })
    .click();
  await tree.getByRole('button', { exact: true, name: 'Expand Fonts · /Font' }).click();
  await tree.getByRole('button', { exact: true, name: 'Helvetica /F1 5 0 obj' }).click();
  await expect(page.locator('[data-object-explanation]')).toContainText('font dictionary for Helvetica');
  await expect(page.locator('[data-relationship-links]').last()).toContainText('via /Resources → /Font → /F1');
  await expect(page.getByRole('navigation', { name: 'Exploration trail' })).toContainText('Inherited from 2 0 obj');
  await page.screenshot({
    animations: 'disabled',
    fullPage: true,
    path: screenshotPath('page-tree-desktop.png'),
  });
  // Reverse links select the actual owning object, without inventing a forward path.
  await page.locator('[data-relationship-links] button').filter({ hasText: 'via /Resources' }).click();
  await expect(page.getByRole('heading', { name: /2 0\s+obj/ })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Exploration trail' })).not.toContainText('/F1');
  await sections.getByRole('button', { exact: true, name: 'All objects' }).click();
  await sections.getByRole('button', { name: /^Pages/ }).click();
  await expect(tree.getByRole('button', { exact: true, name: 'Helvetica /F1 5 0 obj' })).toBeVisible();
  // Lifted expansion state survives mobile pane unmounts.
  await page.setViewportSize({ height: 844, width: 390 });
  const panes = page.getByRole('navigation', { name: 'Workspace pane' });

  await panes.getByRole('button', { exact: true, name: 'Explorer' }).click();
  await tree.getByRole('button', { exact: true, name: 'Helvetica /F1 5 0 obj' }).click();
  await expect(page.locator('[data-object-explanation]')).toContainText('font dictionary');
  await panes.getByRole('button', { exact: true, name: 'Explorer' }).click();
  await expect(tree.getByRole('button', { exact: true, name: 'Helvetica /F1 5 0 obj' })).toBeVisible();
  expect(
    await page.evaluate(() => {
      return document.documentElement.scrollWidth <= innerWidth;
    })
  ).toBe(true);
  await page.screenshot({
    animations: 'disabled',
    fullPage: true,
    path: screenshotPath('page-tree-mobile.png'),
  });
  await panes.getByRole('button', { exact: true, name: 'Inspector' }).click();
  await upload(page, 'resources.pdf');
  await panes.getByRole('button', { exact: true, name: 'Explorer' }).click();
  await sections.getByRole('button', { name: /^Pages/ }).click();
  await expect(tree.getByRole('button', { exact: true, name: 'Expand Page 1 3 0' })).toBeVisible();
});

test('labels cyclic, shared and unavailable page connections', async ({ page }) => {
  const fixture = classicPdf([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>'],
    [3, '<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 5 0 R >> >> /Annots [99 0 R] >>'],
    [4, '<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 5 0 R >> >> >>'],
    [5, '<< /Type /Font /BaseFont /Example /Self 5 0 R >>'],
  ]);

  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(fixture.bytes),
    mimeType: 'application/pdf',
    name: 'graph.pdf',
  });
  await expect(page.getByRole('contentinfo')).toContainText('5 objects indexed');
  await page
    .getByRole('navigation', { name: 'Document sections' })
    .getByRole('button', { name: /^Pages/ })
    .click();
  const tree = page.getByRole('navigation', { name: 'Page relationships' });

  await tree.getByRole('button', { exact: true, name: 'Expand Page 1 3 0' }).click();
  await tree.getByRole('button', { exact: true, name: 'Expand Resources · /Resources' }).click();
  await tree.getByRole('button', { exact: true, name: 'Expand Fonts · /Font' }).click();
  await expect(tree).toContainText('Shared reference');
  await tree.getByRole('button', { exact: true, name: 'Expand Example /F1 5 0' }).click();
  await expect(tree).toContainText('Already in this path');
  await expect(tree.getByRole('button', { exact: true, name: 'Example /Self 5 0 obj' })).toBeVisible();
  await expect(tree.getByRole('button', { exact: true, name: 'Expand Example /Self 5 0' })).toHaveCount(0);
  await tree.getByRole('button', { exact: true, name: 'Expand Annotations · /Annots' }).click();
  await expect(tree).toContainText('99 0 R');
  await expect(tree).toContainText('Unavailable reference');
});

test('lists every page and preserves later-page expansion through navigation', async ({ page }) => {
  const ids = Array.from({ length: 52 }, (_, index) => {
    return index + 3;
  });
  const fixture = classicPdf([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [
      2,
      `<< /Type /Pages /Kids [${ids
        .map((id) => {
          return `${id} 0 R`;
        })
        .join(' ')}] /Count 52 >>`,
    ],
    ...ids.map((id) => {
      return [id, '<< /Type /Page /Parent 2 0 R /Annots [55 0 R] >>'];
    }),
    [55, '<< /Subtype /Text /Contents (A note) >>'],
  ]);

  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(fixture.bytes),
    mimeType: 'application/pdf',
    name: 'pages.pdf',
  });
  await expect(page.getByRole('contentinfo')).toContainText('55 objects indexed');
  const sections = page.getByRole('navigation', { name: 'Document sections' });

  await sections.getByRole('button', { name: /^Pages/ }).click();
  const tree = page.getByRole('navigation', { name: 'Page relationships' });

  await scrollPageTree(page, 100_000);
  await tree.getByRole('button', { exact: true, name: 'Expand Page 52 54 0' }).click();
  await tree.getByRole('button', { exact: true, name: 'Page 52 54 0 obj' }).click();
  await expect(page.locator('[data-object-explanation]')).toContainText('Page 52 of 52');
  await sections.getByRole('button', { exact: true, name: 'All objects' }).click();
  await page.getByRole('button', { exact: true, name: 'Back' }).click();
  await expect(tree.getByRole('button', { exact: true, name: 'Collapse Page 52 54 0' })).toBeVisible();
});

test('unlocks a password PDF after an incorrect attempt, previews it, and clears the password on replacement', async ({ page }) => {
  await page.getByLabel('Open local PDF').setInputFiles(resolve('tests/fixtures/encryption/AES-256-password.pdf'));
  const password = page.getByLabel('PDF password', { exact: true });

  await password.fill('wrong');
  await password.press('Enter');
  await expect(page.getByRole('alert')).toContainText('That password did not unlock');
  await password.fill('secret');
  await page.screenshot({
    fullPage: true,
    path: screenshotPath('encrypted-password.png'),
  });
  await password.press('Enter');
  await expect(page.getByRole('status').filter({ hasText: 'Encrypted PDF unlocked locally' })).toBeVisible();
  await expect(password).toHaveCount(0);
  await page.getByRole('button', { exact: true, name: 'First page' }).click();
  await page.getByRole('button', { exact: true, name: 'Preview' }).click();
  await expect(page.getByRole('img', { name: /AES-256-password.pdf, page 1/ })).toBeVisible();
  await page.screenshot({
    fullPage: true,
    path: screenshotPath('encrypted-unlocked-preview.png'),
  });
  await page.getByLabel('Open local PDF').setInputFiles(resolve('tests/fixtures/encryption/AES-256-password.pdf'));
  await expect(password).toHaveValue('');
  await expect(page.getByRole('button', { exact: true, name: 'First page' })).toBeDisabled();
  await page.setViewportSize({ height: 844, width: 390 });
  await page.screenshot({
    fullPage: true,
    path: screenshotPath('encrypted-password-mobile.png'),
  });
});

test('unlocks and previews an AES-256 PDF whose password SASLprep changes', async ({ page }) => {
  await page.getByLabel('Open local PDF').setInputFiles(resolve('tests/fixtures/encryption/AES-256-saslprep.pdf'));
  const password = page.getByLabel('PDF password', { exact: true });

  // The file is keyed on "pass word": SASLprep turns the non-breaking space into a space.
  await password.fill('pass\u00a0word');
  await password.press('Enter');
  await expect(page.getByRole('status').filter({ hasText: 'Encrypted PDF unlocked locally' })).toBeVisible();
  await page.getByRole('button', { exact: true, name: 'First page' }).click();
  await page.getByRole('button', { exact: true, name: 'Preview' }).click();
  await expect(page.getByRole('img', { name: /AES-256-saslprep.pdf, page 1/ })).toBeVisible();
});

test('unlocks and previews an AES-128 PDF keyed on an accented password in Latin-1', async ({ page }) => {
  await page.getByLabel('Open local PDF').setInputFiles(resolve('tests/fixtures/encryption/AES-128-latin1.pdf'));
  const password = page.getByLabel('PDF password', { exact: true });

  // The file is keyed on the Latin-1 bytes of "café", not the UTF-8 bytes the browser gives the typed text.
  await password.fill('caf\u00e9');
  await password.press('Enter');
  await expect(page.getByRole('status').filter({ hasText: 'Encrypted PDF unlocked locally' })).toBeVisible();
  await page.getByRole('button', { exact: true, name: 'First page' }).click();
  await page.getByRole('button', { exact: true, name: 'Preview' }).click();
  await expect(page.getByRole('img', { name: /AES-128-latin1.pdf, page 1/ })).toBeVisible();
});

test('unlocks and previews an AES-128 PDF with a password whose accent is decomposed', async ({ page }) => {
  await page.getByLabel('Open local PDF').setInputFiles(resolve('tests/fixtures/encryption/AES-128-latin1.pdf'));
  const password = page.getByLabel('PDF password', { exact: true });

  // The file is keyed on the Latin-1 bytes of "café". The combining accent has no Latin-1 byte until it is composed.
  await password.fill('cafe\u0301');
  await password.press('Enter');
  await expect(page.getByRole('status').filter({ hasText: 'Encrypted PDF unlocked locally' })).toBeVisible();
  await page.getByRole('button', { exact: true, name: 'First page' }).click();
  await page.getByRole('button', { exact: true, name: 'Preview' }).click();
  await expect(page.getByRole('img', { name: /AES-128-latin1.pdf, page 1/ })).toBeVisible();
});

test('asks for the password of an encrypted PDF whose last update left out its encryption settings', async ({ page }) => {
  await cacheEngineAssets(page);
  await page.getByLabel('Open local PDF').setInputFiles(resolve('tests/fixtures/encryption/AES-128-password-updated.pdf'));
  const password = page.getByLabel('PDF password', { exact: true });
  const details = page.locator('[data-document-details]');

  await expect(page.getByText('This PDF is encrypted')).toBeVisible();
  await expect(details).toContainText('Locked. Unlock the PDF');
  await expect(page.getByRole('button', { exact: true, name: 'First page' })).toBeDisabled();
  await expect(page.locator('[data-finding="issues"]')).toContainText(
    'The newest part of this file leaves out its encryption settings, so anything saved there may look garbled or empty.1 warning'
  );
  await password.fill('secret');
  await password.press('Enter');
  await expect(password).toHaveCount(0);
  await expect(details).toContainText('Encrypted fixture title');
  await page.screenshot({ fullPage: true, path: screenshotPath('encrypted-updated-overview.png') });
  await selectSearchScope(page, 'pageText');
  await page.getByRole('textbox', { exact: true, name: 'Search document' }).fill('Hello');
  await page.getByRole('button', { exact: true, name: 'Run search' }).click();
  await expect(page.getByRole('region', { exact: true, name: 'Search results' })).toContainText('1 page');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { exact: true, name: 'Preview' }).click();
  await expect(page.getByRole('img', { name: /AES-128-password-updated.pdf, page 1/ })).toBeVisible();
});

test('automatically inspects encrypted PDFs with an empty opening password', async ({ page }) => {
  await page.getByLabel('Open local PDF').setInputFiles(resolve('tests/fixtures/encryption/AES-128-empty.pdf'));
  await expect(page.getByRole('status').filter({ hasText: 'Encrypted PDF unlocked locally' })).toBeVisible();
  await expect(page.getByLabel('PDF password', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { exact: true, name: 'First page' })).toBeEnabled();
});

test('navigates About with browser history and retains the local document', async ({ page }) => {
  const projectLinks = page.getByRole('navigation', {
    exact: true,
    name: 'Project',
  });

  await expect(projectLinks.getByRole('link', { exact: true, name: 'Feedback' })).toHaveCount(0);
  await expect(projectLinks.getByRole('link', { exact: true, name: 'Limitations' })).toHaveCount(0);
  await expect(projectLinks.getByRole('link', { exact: true, name: 'Examples' })).toHaveAttribute('href', '/examples');
  await expect(projectLinks.getByRole('link', { exact: true, name: 'GitHub' })).toHaveAttribute(
    'href',
    'https://github.com/antonsamper/pdf-internals-viewer'
  );
  await projectLinks.getByRole('link', { exact: true, name: 'About' }).click();
  await expect(page).toHaveURL(/\/about$/);
  await expect(page).toHaveTitle('About · PDF Internals');
  await expect(page.getByRole('heading', { name: 'A closer look at PDF.' })).toBeVisible();
  await expect(page.getByRole('main')).toBeFocused();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Your files stay with you' })).toBeVisible();
  const contact = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Feedback and contact' }) });

  for (const [name, href] of [
    ['GitHub issues', 'https://github.com/antonsamper/pdf-internals-viewer/issues'],
    ['GitHub Discussions', 'https://github.com/antonsamper/pdf-internals-viewer/discussions'],
    ['security policy', 'https://github.com/antonsamper/pdf-internals-viewer/security/policy'],
  ]) {
    await expect(contact.getByRole('link', { exact: true, name })).toHaveAttribute('href', href!);
  }

  await expect(contact.locator('a[href^="mailto:"]')).toHaveCount(0);
  await expect(contact).not.toContainText('@');
  await contact.getByRole('button', { exact: true, name: 'Show email address' }).click();
  const email = contact.locator('a[href^="mailto:"]');

  await expect(email).toBeFocused();
  await expect(email).toHaveAttribute('href', `mailto:${await email.textContent()}`);

  await page.getByRole('link', { exact: true, name: 'Read the limitations' }).click();
  await expect(page).toHaveURL(/\/limitations$/);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.goBack();
  await page.getByRole('link', { exact: true, name: 'Open the inspector →' }).click();
  await openMinimal(page);
  await page.getByRole('button', { exact: true, name: 'First page' }).click();
  await expect(page.getByRole('heading', { name: /3 0\s+obj/ })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'Document overview' })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'A closer look at PDF.' })).toBeVisible();
  await page.goForward();
  await expect(page.getByRole('heading', { name: 'Document overview' })).toBeVisible();
  await page.goForward();
  await expect(page.getByRole('heading', { name: /3 0\s+obj/ })).toBeVisible();
  await expect(page.locator('[data-filename]')).toContainText('minimal.pdf');
  await expect(page.getByRole('contentinfo')).toContainText('5 objects indexed');
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'Document overview' })).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/\/about$/);
  await page.getByLabel('Open local PDF').setInputFiles(samplePath('resources.pdf'));
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole('heading', { name: 'Document overview' })).toBeVisible();
  await expect(page.locator('[data-filename]')).toContainText('resources.pdf');
});

/** The object or section the Inspector shows. */
const openedTitle = (page: Page) => {
  return documentInspection(page).getByRole('heading', { level: 1 });
};

const travelButton = (page: Page, name: 'Back' | 'Forward') => {
  return documentToolbar(page).getByRole('button', { exact: true, name });
};

/** Overview, page 3 0, its parent 2 0, then page 3 0 again. */
const takeThreeSteps = async (page: Page) => {
  await openFirstPage(page).click();
  await expect(openedTitle(page)).toContainText('3 0 obj');
  await openReference(page, '2 0').click();
  await expect(openedTitle(page)).toContainText('2 0 obj');
  await openReference(page, '3 0').click();
  await expect(openedTitle(page)).toContainText('3 0 obj');
};

const historyLength = (page: Page) => {
  return page.evaluate(() => {
    return window.history.length;
  });
};

for (const width of [1440, 390]) {
  test.describe(`the browser's Back and Forward at ${width}px`, () => {
    test.use({ viewport: { height: 844, width } });

    test.beforeEach(async ({ page }) => {
      await page.goto('/guide');
      await page.goto('/?sample=minimal');
      await expect(page.getByRole('contentinfo')).toContainText('5 objects indexed');
    });

    tracedTest('make the same moves as the buttons in the app, then leave the page', async ({ page }) => {
      const address = page.url();

      await takeThreeSteps(page);

      for (const title of ['2 0 obj', '3 0 obj', 'Document overview']) {
        await page.goBack();
        await expect(openedTitle(page)).toContainText(title);
        expect(page.url()).toBe(address);
      }

      await expect(travelButton(page, 'Back')).toBeDisabled();

      for (const title of ['3 0 obj', '2 0 obj', '3 0 obj']) {
        await page.goForward();
        await expect(openedTitle(page)).toContainText(title);
      }

      await expect(travelButton(page, 'Forward')).toBeDisabled();

      for (const title of ['2 0 obj', '3 0 obj', 'Document overview']) {
        await page.goBack();
        await expect(openedTitle(page)).toContainText(title);
      }

      await page.goBack();
      await expect(page).toHaveURL(/\/guide$/);
      await page.goForward();
      await expect(page).toHaveURL(address);
      await expect(page.getByRole('contentinfo')).toContainText('5 objects indexed');
      await expect(openedTitle(page)).toContainText('Document overview');
    });

    tracedTest('stay in step with the buttons in the app, also after going back and somewhere new', async ({ page }) => {
      await takeThreeSteps(page);
      await travelButton(page, 'Back').click();
      await expect(openedTitle(page)).toContainText('2 0 obj');
      await expectBrowserStep(page, 2);
      await page.goBack();
      await expect(openedTitle(page)).toContainText('3 0 obj');
      await travelButton(page, 'Forward').click();
      await expect(openedTitle(page)).toContainText('2 0 obj');
      await expectBrowserStep(page, 2);
      await page.goForward();
      await expect(openedTitle(page)).toContainText('3 0 obj');
      await expect(travelButton(page, 'Forward')).toBeDisabled();

      // Two steps back, then somewhere new in place of the last two.
      await travelButton(page, 'Back').click();
      await travelButton(page, 'Back').click();
      await expect(openedTitle(page)).toContainText('3 0 obj');
      await documentInspection(page).getByRole('tab', { exact: true, name: 'Source' }).click();
      await expect(travelButton(page, 'Forward')).toBeDisabled();
      await expectBrowserStep(page, 2);
      await page.goBack();
      await expect(documentInspection(page).getByRole('tab', { exact: true, name: 'Properties' })).toHaveAttribute('aria-selected', 'true');
      await page.goBack();
      await expect(openedTitle(page)).toContainText('Document overview');
      await page.goForward();
      await page.goForward();
      await expect(documentInspection(page).getByRole('tab', { exact: true, name: 'Source' })).toHaveAttribute('aria-selected', 'true');
    });

    tracedTest('end on the same step as the app when both are pressed quickly', async ({ page }) => {
      await takeThreeSteps(page);
      const press = (moves: string[]) => {
        return page.evaluate((names) => {
          for (const name of names) {
            if (name === 'back' || name === 'forward') {
              window.history[name]();
            } else {
              document.querySelector<HTMLElement>(`[data-document-toolbar] [aria-label="${name}"]`)!.click();
            }
          }
        }, moves);
      };

      for (const moves of [
        ['back', 'Back'],
        ['forward', 'Forward', 'forward'],
        ['Back', 'back'],
        ['Forward', 'back', 'Forward', 'Forward'],
        ['back', 'back', 'Forward'],
        ['Forward', 'Back', 'Back'],
      ]) {
        await press(moves);

        // Both buttons and the title say which step the app shows, and the entry says which one the browser is on.
        await expect(async () => {
          const step = await browserStep(page);

          await expect(openedTitle(page)).toContainText(['Document overview', '3 0 obj', '2 0 obj', '3 0 obj'][step]!, { timeout: 100 });
          await expect(travelButton(page, 'Back')).toBeEnabled({ enabled: step > 0, timeout: 100 });
          await expect(travelButton(page, 'Forward')).toBeEnabled({ enabled: step < 3, timeout: 100 });
        }, moves.join()).toPass();
      }
    });

    tracedTest('never lead to a step of the PDF that was open before', async ({ page }) => {
      await takeThreeSteps(page);
      await upload(page, 'resources.pdf');
      await expectBrowserStep(page, 0);
      await expect(page).toHaveURL(/\/$/);

      // The entries after the first are still there until the next step, and lead nowhere.
      await page.goForward();
      await expectBrowserStep(page, 3);
      await expect(page).toHaveURL(/\/$/);
      await expect(openedTitle(page)).toContainText('Document overview');
      await expect(page.locator('[data-filename]')).toContainText('resources.pdf');
      await expect(travelButton(page, 'Back')).toBeDisabled();

      await openFirstPage(page).click();
      await expect(openedTitle(page)).toContainText('obj');
      await page.goBack();
      await expect(openedTitle(page)).toContainText('Document overview');
      await expect(page.locator('[data-filename]')).toContainText('resources.pdf');
      await page.goBack();
      await expect(page).toHaveURL(/\/guide$/);
    });

    tracedTest('leave at once after the PDF is closed or the page is reloaded', async ({ page }) => {
      await takeThreeSteps(page);
      await page.reload();
      await expect(page.getByRole('contentinfo')).toContainText('5 objects indexed');
      await expect(openedTitle(page)).toContainText('Document overview');
      await expectBrowserStep(page, 0);
      await expect(page).toHaveURL(/\?sample=minimal$/);
      await takeThreeSteps(page);
      await page.getByRole('button', { exact: true, name: 'Close PDF' }).click();
      await expectEmptyHome(page);
      await expectBrowserStep(page, 0);
      await expect(page).toHaveURL(/\/$/);
      await page.goBack();
      await expect(page).toHaveURL(/\/guide$/);
    });

    tracedTest('go forward to the page opened after the steps, also once the page is reloaded', async ({ page }) => {
      await takeThreeSteps(page);
      await page.getByRole('banner').getByRole('link', { exact: true, name: 'User guide' }).click();
      await expect(page).toHaveURL(/\/guide$/);
      await page.goBack();
      await expect(openedTitle(page)).toContainText('3 0 obj');
      await page.reload();
      await expect(page.getByRole('contentinfo')).toContainText('5 objects indexed');
      await expectBrowserStep(page, 0);

      await page.goForward();
      await expect(page).toHaveURL(/\/guide$/);
      await page.goBack();
      await expect(openedTitle(page)).toContainText('Document overview');
    });

    tracedTest('go forward past old steps to a page that is slow to answer', async ({ page }) => {
      await page.route('**/slow', async (route) => {
        await new Promise((resolve) => {
          setTimeout(resolve, 1500);
        });

        await route.fulfill({ body: '<h1>Slow page</h1>', contentType: 'text/html' });
      });

      await takeThreeSteps(page);
      await page.goto('/slow');
      // Loads the page again, as Playwright turns the back/forward cache off.
      await page.goBack();
      await expect(page.getByRole('contentinfo')).toContainText('5 objects indexed');
      await expectBrowserStep(page, 0);

      await page.goForward();
      await expect(page.getByRole('heading', { name: 'Slow page' })).toBeVisible();
      await expect(page).toHaveURL(/\/slow$/);
    });

    tracedTest('leave the public pages and the address working after a burst of steps', async ({ page }) => {
      await openFirstPage(page).click();
      await expect(openedTitle(page)).toContainText('3 0 obj');

      // As when a key is held down. WebKit allows 100 changes to its history in 10 seconds.
      await page.evaluate(async () => {
        for (let step = 0; step < 120; step++) {
          document.querySelector<HTMLElement>('main [role="tab"][aria-selected="false"]')!.click();
          await new Promise(requestAnimationFrame);
        }
      });

      await page.getByRole('banner').getByRole('link', { exact: true, name: 'User guide' }).click();
      await expect(page).toHaveURL(/\/guide$/);
      await page.getByRole('link', { exact: true, name: 'Back to the workspace' }).click();
      await expect(openedTitle(page)).toContainText('3 0 obj');
      await expect(page).toHaveURL(/\?sample=minimal$/);
      await page.getByRole('button', { exact: true, name: 'Close PDF' }).click();
      await expectEmptyHome(page);
      await expect(page).toHaveURL(/\/$/);
    });

    tracedTest('leave the title of an object in view while another is pinned', async ({ page }) => {
      const top = () => {
        return page.evaluate(() => {
          return [...document.querySelectorAll('[data-pane="inspector"] *')].reduce((total, element) => {
            return total + element.scrollTop;
          }, 0);
        });
      };

      await openFirstPage(page).click();
      await page.getByRole('button', { exact: true, name: 'Pin to compare' }).click();
      await openReference(page, '2 0').click();
      await expect(openedTitle(page)).toContainText('2 0 obj');
      await page.goBack();
      await expect(openedTitle(page)).toContainText('3 0 obj');
      await expect(openedTitle(page)).toBeInViewport({ ratio: 1 });
      expect(await top()).toBe(0);
    });

    tracedTest('keep the steps on the way to a public page and back', async ({ page }) => {
      await takeThreeSteps(page);
      const guide = page.getByRole('banner').getByRole('link', { exact: true, name: 'User guide' });

      await guide.click();
      await expect(page).toHaveURL(/\/guide$/);
      await page.goBack();
      await expect(openedTitle(page)).toContainText('3 0 obj');
      await page.goForward();
      await expect(page).toHaveURL(/\/guide$/);
      await page.getByRole('link', { exact: true, name: 'Back to the workspace' }).click();
      await expect(openedTitle(page)).toContainText('3 0 obj');
      await expect(page).toHaveURL(/\?sample=minimal$/);
      await page.goBack();
      await expect(openedTitle(page)).toContainText('2 0 obj');

      // The browser drops the step after this one, and the app still has it.
      await guide.click();
      await expect(page).toHaveURL(/\/guide$/);
      await page.getByRole('link', { exact: true, name: 'Back to the workspace' }).click();
      await expect(openedTitle(page)).toContainText('2 0 obj');
      await expect(page).toHaveURL(/\?sample=minimal$/);
      await travelButton(page, 'Forward').click();
      await expect(openedTitle(page)).toContainText('3 0 obj');
      await expectBrowserStep(page, 3);

      for (const title of ['2 0 obj', '3 0 obj', 'Document overview']) {
        await page.goBack();
        await expect(openedTitle(page)).toContainText(title);
      }
    });

    tracedTest('keep only counts in the browser, and nothing of a rejected file', async ({ page }) => {
      await page.getByLabel('Open local PDF').setInputFiles(samplePath('minimal.pdf'));
      await expect(page).toHaveURL(/\/$/);
      await expect(openedTitle(page)).toContainText('Document overview');
      await takeThreeSteps(page);
      const kept = () => {
        return page.evaluate(() => {
          return { address: window.location.href, length: window.history.length, state: window.history.state, title: document.title };
        });
      };

      const before = await kept();

      expect(before.state).toEqual({ away: 0, entry: 3 });
      expect(new URL(before.address).pathname + new URL(before.address).search + new URL(before.address).hash).toBe('/');
      await page.getByLabel('Open local PDF').setInputFiles(notPdf);
      await expect(documentToolbar(page)).toContainText('doesn’t look like a PDF');
      expect(await kept()).toEqual(before);
      await page.getByRole('banner').getByRole('link', { exact: true, name: 'User guide' }).click();
      await expect(page).toHaveURL(/\/guide$/);
      await page.goBack();
      await expect(openedTitle(page)).toContainText('3 0 obj');
      expect(await kept()).toEqual({ ...before, length: before.length + 1 });
      await page.goBack();
      await expect(openedTitle(page)).toContainText('2 0 obj');
    });

    tracedTest('restore the tab and scroll position of each step', async ({ page }) => {
      const inspector = documentInspection(page);
      const tab = (name: string) => {
        return inspector.getByRole('tab', { exact: true, name });
      };

      const positions = () => {
        return page.evaluate(() => {
          return [...document.querySelectorAll('[role="tabpanel"]:not([inert]), [data-hex-viewport]')].map((area) => {
            return Math.round(area.scrollTop);
          });
        });
      };

      const stream = 'q Q\n'.repeat(2000);

      await openBytes(
        page,
        'scroll.pdf',
        classicPdf([
          [1, '<< /Type /Catalog /Pages 2 0 R >>'],
          [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
          [3, '<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>'],
          [4, `<< /Length ${stream.length} >>\nstream\n${stream}endstream`],
        ]).bytes
      );
      await openFirstPage(page).click();
      await openReference(page, '4 0').click();
      await tab('Source').click();
      await expect(inspector.getByRole('tabpanel', { exact: true, name: 'Source' })).toContainText('endstream');

      // The positions are saved by the scroll events, which come with the next frame.
      await page.evaluate(() => {
        const areas = document.querySelectorAll('[role="tabpanel"]:not([inert]), [data-hex-viewport]');

        for (const area of areas) {
          area.scrollTop = 1200;
        }

        return new Promise((done) => {
          requestAnimationFrame(() => {
            requestAnimationFrame(done);
          });
        });
      });

      const before = await positions();

      expect(before).toContain(1200);
      await tab('Raw stream').click();
      await expect(tab('Raw stream')).toHaveAttribute('aria-selected', 'true');
      await page.goBack();
      await expect(tab('Source')).toHaveAttribute('aria-selected', 'true');
      await expect.poll(positions).toEqual(before);
    });

    tracedTest('leave something to scroll when the control that was pressed goes', async ({ page }) => {
      const focusIsLost = () => {
        return page.evaluate(() => {
          return !document.activeElement || document.activeElement === document.body;
        });
      };

      await openFirstPage(page).click();
      const reference = openReference(page, '2 0');

      await reference.click();
      await expect(openedTitle(page)).toContainText('2 0 obj');
      await openReference(page, '3 0').focus();
      await page.goBack();
      await expect(openedTitle(page)).toContainText('3 0 obj');
      await expect.poll(focusIsLost).toBe(false);
      await reference.focus();
      await page.goBack();
      await expect(openedTitle(page)).toContainText('Document overview');
      await expect.poll(focusIsLost).toBe(false);
    });

    tracedTest('work around a password prompt', async ({ page }) => {
      await page.getByLabel('Open local PDF').setInputFiles(resolve('tests/fixtures/encryption/AES-256-password.pdf'));
      const password = page.getByLabel('PDF password', { exact: true });

      await expect(password).toBeVisible();
      await chooseSection(page, /^Issues/);
      await expect(password).toHaveCount(0);
      await page.goBack();
      await expect(password).toBeVisible();
      await password.fill('sec');
      await page.goForward();
      await expect(password).toHaveCount(0);
      await page.goBack();
      await password.fill('secret');
      await password.press('Enter');
      await expect(password).toHaveCount(0);
      await expect(openedTitle(page)).toContainText('Document overview');
      await page.goBack();
      await expect(page).toHaveURL(/\/guide$/);
    });

    tracedTest('work with a menu open and while another file is checked or opened', async ({ page }) => {
      await takeThreeSteps(page);
      await page.getByRole('combobox', { exact: true, name: 'Search scope' }).click();
      await expect(page.getByRole('listbox')).toBeVisible();
      await page.goBack();
      await expect(openedTitle(page)).toContainText('2 0 obj');
      await page.keyboard.press('Escape');
      await expect(page.getByRole('listbox')).toHaveCount(0);
      await travelButton(page, 'Back').click();
      await expect(openedTitle(page)).toContainText('3 0 obj');
      await expectBrowserStep(page, 1);

      await holdParser(page);
      await page.getByLabel('Open local PDF').setInputFiles(samplePath('resources.pdf'));
      await expect(page.locator('[data-filename]')).toContainText('resources.pdf');
      await expectBrowserStep(page, 0);
      await page.goForward();
      await expectBrowserStep(page, 3);
      await expect(documentToolbar(page)).toContainText('Opening PDF…');
      await releaseParser(page);
      await expect(openedTitle(page)).toContainText('Document overview');
      await openFirstPage(page).click();
      await expect(openedTitle(page)).toContainText('obj');
      await page.goBack();
      await expect(openedTitle(page)).toContainText('Document overview');
    });
  });
}

test('the app’s Back and Forward move one step when the browser takes over a second', async ({ page }) => {
  await page.goto('/?sample=minimal');
  await expect(page.getByRole('contentinfo')).toContainText('5 objects indexed');
  await takeThreeSteps(page);

  // Every move lands 1.2 seconds late, in the order asked, as on a slow computer.
  await page.evaluate(() => {
    const go = window.history.go.bind(window.history);
    const traverseTo = window.navigation.traverseTo.bind(window.navigation);
    const { dataset } = document.documentElement;
    let waiting = 0;
    const late = (move: () => void) => {
      dataset.moves = String(++waiting);
      setTimeout(move, 1200);

      // Leaves time for the page to hear of the last one.
      setTimeout(() => {
        dataset.moves = String(--waiting);
      }, 1700);
    };

    window.history.go = (delta) => {
      late(() => {
        go(delta);
      });
    };

    window.navigation.traverseTo = (key) => {
      const finished = new Promise<NavigationHistoryEntry>((resolve, reject) => {
        late(() => {
          traverseTo(key).finished!.then(resolve, reject);
        });
      });

      return { committed: finished, finished };
    };
  });

  const expectStep = async (step: number, title: string) => {
    await expect(page.locator('html')).toHaveAttribute('data-moves', '0');
    await expectBrowserStep(page, step);
    await expect(openedTitle(page)).toContainText(title);
  };

  await travelButton(page, 'Back').click();
  await expectStep(2, '2 0 obj');
  await travelButton(page, 'Forward').click();
  await travelButton(page, 'Back').click();
  await expectStep(2, '2 0 obj');

  // The browser's own Back, pressed before the app's has landed.
  await page.evaluate(() => {
    document.querySelector<HTMLElement>('[data-document-toolbar] [aria-label="Back"]')!.click();

    setTimeout(() => {
      window.history.go(-1);
    }, 500);
  });

  await expectStep(0, 'Document overview');
});

test('the browser’s Back counts soon after it dropped a move of the app', async ({ browserName, page }) => {
  test.skip(
    browserName === 'firefox',
    'On CI, Firefox undid a Back from Playwright here, most likely because it does not mark it as the reader’s.'
  );

  await page.goto('/?sample=minimal');
  await expect(page.getByRole('contentinfo')).toContainText('5 objects indexed');
  await takeThreeSteps(page);

  await page.evaluate(() => {
    const go = window.history.go.bind(window.history);

    window.history.go = () => {
      window.history.go = go;
    };
  });

  await travelButton(page, 'Back').click();
  await expect(openedTitle(page)).toContainText('2 0 obj');
  // The app asks again after a second.
  await expectBrowserStep(page, 2);
  await openReference(page, '3 0').click();
  await expect(openedTitle(page)).toContainText('3 0 obj');
  await page.goBack();
  await expectBrowserStep(page, 2);
  await expect(openedTitle(page)).toContainText('2 0 obj');
  await expect(travelButton(page, 'Forward')).toBeEnabled();
});

test('the app’s Forward stays in the app after another page took the place of its later steps', async ({
  baseURL,
  browserName,
  playwright,
}) => {
  test.skip(browserName !== 'chromium', 'Only Chromium can turn its back/forward cache on here.');
  // Playwright turns the cache off, and its usual headless build doesn't have one.
  const browser = await playwright.chromium.launch({ channel: 'chromium', ignoreDefaultArgs: ['--disable-back-forward-cache'] });
  // `page.goBack()` waits for a load, which a page from the cache doesn't have.
  const goBack = (page: Page) => {
    return page.evaluate(() => {
      window.history.back();
    });
  };

  try {
    const page = await browser.newPage({ baseURL });

    await page.goto('/?sample=minimal');
    await expect(page.getByRole('contentinfo')).toContainText('5 objects indexed');
    await takeThreeSteps(page);
    await goBack(page);
    await expect(openedTitle(page)).toContainText('2 0 obj');

    await page.evaluate(() => {
      window.addEventListener('pageshow', (event) => {
        document.documentElement.dataset.kept = String(event.persisted);
      });

      window.location.assign('/features');
    });

    await page.waitForURL('**/features');
    await goBack(page);
    await expect(page.locator('html')).toHaveAttribute('data-kept', 'true');
    await expect(openedTitle(page)).toContainText('2 0 obj');
    await travelButton(page, 'Forward').click();
    await expect(openedTitle(page)).toContainText('3 0 obj');
    await expectBrowserStep(page, 3);
    await goBack(page);
    await expect(openedTitle(page)).toContainText('2 0 obj');
  } finally {
    await browser.close();
  }
});

test('the browser’s Back leads to the right step after it has dropped its oldest entries', async ({ browserName, page }) => {
  test.skip(browserName === 'webkit', 'WebKit keeps 100 entries.');
  await page.goto('/?sample=minimal');
  const byte = (offset: number) => {
    return page.getByRole('button', { name: new RegExp(`^Offset ${offset}, byte`) });
  };

  const status = page.locator('[data-hex-status]');
  // Each step selects one of the bytes of the header, which belong to no object.
  const offsetOf = (step: number) => {
    return step % 8;
  };

  const expectStep = (step: number) => {
    return expect(status).toContainText(`selected · 0x${offsetOf(step)}–`);
  };

  await expect(page.getByRole('contentinfo')).toContainText('5 objects indexed');

  for (let step = 1; step <= 60; step++) {
    await byte(offsetOf(step)).click();
  }

  await expectBrowserStep(page, 60);
  let step = 60;
  // The entries from before the first step are the first to go.
  const oldest = step + 1 - (await historyLength(page));

  expect(oldest).toBeGreaterThan(1);

  while (step > oldest) {
    await page.goBack();
    step--;
    await expectBrowserStep(page, step);
    await expectStep(step);
  }

  // The browser has nothing older, so only the app's own Back goes on.
  await page.evaluate(() => {
    window.history.back();
  });

  for (; step > 1; step--) {
    await expectStep(step);
    await travelButton(page, 'Back').click();
  }

  await expectStep(1);
  await page.goForward();
  await expectStep(oldest + 1);
  await page.goBack();
  await expectStep(oldest);

  for (step = oldest; step > 5; step--) {
    await travelButton(page, 'Back').click();
  }

  // Somewhere new from a step the browser has no entry for.
  await chooseSection(page, /^Issues/);
  await expect(travelButton(page, 'Forward')).toBeDisabled();
  await page.goBack();
  await expectStep(5);
  await travelButton(page, 'Back').click();
  await expectStep(4);
});

test('opens task guides and returns to the selected PDF object', async ({ page }) => {
  await openMinimal(page);
  await page.getByRole('button', { exact: true, name: 'First page' }).click();
  await page.getByRole('link', { exact: true, name: 'User guide' }).click();
  await expect(page).toHaveURL(/\/guide$/);
  await expect(page.getByRole('main')).toBeFocused();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByRole('link', { exact: true, name: 'Investigate suspicious features' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Investigate suspicious PDF features');
  await expect(page.getByRole('main')).toContainText('An empty search does not establish safety');
  await page.getByRole('link', { exact: true, name: 'Why PDF readers can disagree' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Why PDF readers can disagree about a file');
  await page.goBack();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Investigate suspicious PDF features');
  await page.goBack();
  await expect(page).toHaveURL(/\/guide$/);
  await page.goForward();
  await expect(page).toHaveURL(/\/guides\/investigate-suspicious-features$/);
  await page.getByRole('link', { exact: true, name: 'Back to the workspace' }).click();
  await expect(page.locator('[data-filename]')).toContainText('minimal.pdf');
  await expect(page.getByRole('heading', { name: /3 0\s+obj/ })).toBeVisible();
});

test('keeps saved places usable when browser storage is blocked', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', {
      get() {
        throw new Error('Storage blocked');
      },
    });
  });

  await page.reload();
  await openMinimal(page);
  await page.getByRole('button', { exact: true, name: 'First page' }).click();
  await page.getByRole('button', { exact: true, name: 'Save place' }).click();
  const bookmarks = page.getByRole('region', { name: 'Saved places' });

  await expect(bookmarks).toContainText('Browser storage unavailable');
  await bookmarks.getByRole('textbox').fill('Temporary note');
  await expect(bookmarks.getByRole('textbox')).toHaveValue('Temporary note');
});

/** Everything the browser stores for the site, as one string. */
const storedText = (page: Page) => {
  return page.evaluate(() => {
    return JSON.stringify([{ ...localStorage }, { ...sessionStorage }, window.history.state, window.location.href]);
  });
};

const savedPlaces = (page: Page) => {
  const region = page.getByRole('region', { exact: true, name: 'Saved places' });

  return {
    notes: region.getByRole('textbox'),
    region,
    remove: region.getByRole('button', { name: /^Remove saved place/ }),
    rows: region.getByRole('listitem'),
    undo: region.getByRole('button', { exact: true, name: 'Undo' }),
  };
};

/** Saves page 1, its contents and its font, as many as there are notes, in a window wide enough to show the explorer. */
const savePlaces = async (page: Page, notes: string[]) => {
  const inspector = documentInspection(page);
  const places = savedPlaces(page);

  await page.getByRole('button', { exact: true, name: 'First page' }).click();

  for (const [index, note] of notes.entries()) {
    if (index > 0) {
      await inspector
        .getByRole('button', { exact: true, name: `${index + 3} 0 R` })
        .first()
        .click();
    }

    await inspector.getByRole('button', { exact: true, name: 'Save place' }).click();
    await expect(places.notes).toHaveCount(index + 1);
    await places.notes.nth(index).fill(note);
    await expect(places.notes.nth(index)).toHaveValue(note);

    if (index > 0) {
      await page.getByRole('button', { exact: true, name: 'Back' }).click();
    }
  }
};

for (const width of [1440, 390, 320]) {
  test(`brings a removed place back with its note, trail and position at ${width}px`, async ({ page }) => {
    await openMinimal(page);
    const notes = ['First note', 'Middle note', 'Last note'];
    const places = savedPlaces(page);
    const spoken: string[] = [];

    await page.exposeFunction('recordStatus', (text: string) => {
      spoken.push(text);
    });

    await savePlaces(page, notes);
    await page.setViewportSize({ height: 900, width });

    if (width <= 900) {
      await page.getByRole('button', { exact: true, name: 'Explorer' }).click();
    }

    await places.region.evaluate((region) => {
      for (const status of region.querySelectorAll('[role="status"]')) {
        new MutationObserver(() => {
          (window as unknown as { recordStatus: (text: string) => void }).recordStatus(status.textContent);
        }).observe(status, { characterData: true, childList: true, subtree: true });
      }
    });

    const check = async (index: number) => {
      const before = await storedText(page);
      const row = places.rows.nth(index);
      const name = await row.getByRole('button').first().textContent();
      const boxes = async () => {
        return Promise.all([places.region.boundingBox(), row.boundingBox(), places.rows.last().boundingBox()]);
      };

      // Away from the edges of the list, where the browser scrolls to show a margin around what it focuses.
      await row.evaluate((element) => {
        element.scrollIntoView({ block: 'center' });
      });

      await places.remove.nth(index).focus();
      const placed = await boxes();

      spoken.length = 0;
      await page.keyboard.press('Enter');
      await expect(places.undo).toBeFocused();
      await expect(row).toHaveText(`Removed ${name}Undo`);
      expect(await boxes()).toEqual(placed);
      // The note is out of the browser's storage and the page, though Undo can still bring it back.
      expect(await storedText(page)).not.toContain(notes[index]);
      expect(await page.content()).not.toContain(notes[index]);
      expect(spoken).toEqual([`Removed ${name}`]);
      // With no place left, nothing is saved.
      await expect(places.region.getByText('Saved in this browser for this PDF.')).toBeVisible({
        visible: (await places.notes.count()) > 0,
      });

      if (width <= 900) {
        expect((await places.undo.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      }

      await page.keyboard.press('Enter');
      await expect(row.getByRole('button').first()).toBeFocused();
      await expect(row.getByRole('button').first()).toHaveText(name!);
      await expect(places.undo).toHaveCount(0);
      await expect(places.notes.nth(index)).toHaveValue(notes[index]);
      expect(await boxes()).toEqual(placed);
      expect(await storedText(page)).toBe(before);
      expect(spoken).toEqual([`Removed ${name}`, `Restored ${name}`]);
    };

    await check(0);
    await check(1);
    await check(2);

    // Only the last place removed can come back.
    await places.remove.nth(2).click();
    await places.remove.nth(1).click();
    await expect(places.undo).toHaveCount(1);
    await places.undo.click();
    await expect(places.notes).toHaveCount(2);
    await expect(places.notes.nth(1)).toHaveValue(notes[1]);

    await places.remove.nth(1).click();
    await places.remove.nth(0).click();
    await expect(places.region.getByRole('heading')).toHaveText('Saved places 0');
    await places.undo.click();
    await expect(places.notes).toHaveCount(1);
    await check(0);
    expect(
      await page.evaluate(() => {
        return document.documentElement.scrollWidth <= window.innerWidth;
      })
    ).toBe(true);
  });
}

test('presses one button while Enter is held, and still adds lines to a note', async ({ page }) => {
  await openMinimal(page);
  await savePlaces(page, ['First note', 'Last note']);
  const places = savedPlaces(page);
  const title = documentInspection(page).getByRole('heading', { level: 1 });
  const hold = async () => {
    for (let press = 0; press < 4; press += 1) {
      await page.keyboard.down('Enter');
      // Time for focus to move before the key repeats.
      await page.waitForTimeout(100);
    }

    await page.keyboard.up('Enter');
  };

  await expect(title).toHaveText('Page 1 3 0 obj');
  await places.remove.last().focus();
  await hold();
  await expect(places.undo).toBeFocused();
  await expect(places.notes).toHaveCount(1);

  await hold();
  await expect(places.rows.last().getByRole('button').first()).toBeFocused();
  await expect(places.notes).toHaveCount(2);
  await expect(title).toHaveText('Page 1 3 0 obj');

  await places.notes.last().click();
  await page.keyboard.press('ControlOrMeta+a');
  await hold();
  await expect(places.notes.last()).toHaveValue('\n\n\n\n');
});

/** Another tab holds the lock that saving a place waits for. Returns how to let go of it, which waits for what was queued here. */
const holdLock = async (page: Page) => {
  const other = await page.context().newPage();
  const lock = await page.evaluate(() => {
    return Object.keys(localStorage).find((key) => {
      return key.startsWith('pdf-internals:bookmarks:');
    })!;
  });

  await other.goto('/');

  await other.evaluate((name) => {
    return new Promise<void>((held) => {
      void navigator.locks.request(name, () => {
        held();

        return new Promise<void>((release) => {
          window.addEventListener('release-lock', () => {
            release();
          });
        });
      });
    });
  }, lock);

  return async () => {
    await other.evaluate(() => {
      window.dispatchEvent(new Event('release-lock'));
    });

    await page.evaluate((name) => {
      return navigator.locks.request(name, () => {});
    }, lock);

    await other.close();
  };
};

test('brings a place back once when Undo is pressed twice while another tab holds the lock', async ({ page }) => {
  await openMinimal(page);
  await savePlaces(page, ['First note', 'Last note']);
  const places = savedPlaces(page);
  const before = await storedText(page);

  await places.remove.last().click();
  await expect(places.undo).toBeVisible();
  const release = await holdLock(page);

  await places.undo.click();
  await places.undo.click();
  await expect(places.undo).toBeVisible();
  await release();
  await expect(places.undo).toHaveCount(0);
  await expect(places.notes).toHaveCount(2);
  expect(await storedText(page)).toBe(before);
});

test('keeps the cursor and every letter typed in the middle of a note', async ({ browserName, page }) => {
  await openMinimal(page);
  await savePlaces(page, ['abcdef', 'Other note']);
  const places = savedPlaces(page);
  const note = places.notes.first();
  const placeCursor = (at: number) => {
    return note.evaluate((element: HTMLTextAreaElement, position) => {
      element.focus();
      element.setSelectionRange(position, position);
    }, at);
  };

  const cursor = () => {
    return note.evaluate((element: HTMLTextAreaElement) => {
      return element.selectionStart;
    });
  };

  await placeCursor(2);
  await page.keyboard.type('XYZ', { delay: 50 });
  await expect(note).toHaveValue('abXYZcdef');
  expect(await cursor()).toBe(5);
  await page.keyboard.press('Backspace');
  await page.waitForTimeout(50);
  await page.keyboard.press('Backspace');
  await expect(note).toHaveValue('abXcdef');
  expect(await cursor()).toBe(3);

  // While another tab holds the lock, nothing typed is saved yet.
  const release = await holdLock(page);

  await page.keyboard.type(' the quick brown fox ');
  await expect(note).toHaveValue('abX the quick brown fox cdef');
  expect(await cursor()).toBe(24);
  expect(await storedText(page)).not.toContain('quick');
  // Undo brings back the note as it was last typed.
  await places.remove.first().click();
  await release();
  await places.undo.click();
  await expect(note).toHaveValue('abX the quick brown fox cdef');
  await expect(places.notes.last()).toHaveValue('Other note');
  expect(await storedText(page)).toContain('abX the quick brown fox cdef');

  if (browserName === 'chromium') {
    // An input method replaces its own text until the word is chosen.
    const session = await page.context().newCDPSession(page);

    await placeCursor(2);

    for (const text of ['n', 'に', 'にh', 'にほ', 'にほn', 'にほん']) {
      await session.send('Input.imeSetComposition', { selectionEnd: text.length, selectionStart: text.length, text });
      await page.waitForTimeout(50);
    }

    await session.send('Input.insertText', { text: '日本' });
    await expect(note).toHaveValue('ab日本X the quick brown fox cdef');
    expect(await cursor()).toBe(4);
  }
});

test('shows what another tab changed in a note once typing here is saved', async ({ page, context }) => {
  await openMinimal(page);
  await savePlaces(page, ['Note']);
  const other = await context.newPage();

  await other.goto('/');
  await openMinimal(other);
  const here = savedPlaces(page).notes;
  const there = savedPlaces(other).notes;

  await here.click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('Typed here');
  await expect(there).toHaveValue('Typed here');
  await there.fill('Changed there');
  await expect(here).toHaveValue('Changed there');
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('Here again');
  await expect(there).toHaveValue('Here again');
  await expect(here).toHaveValue('Here again');
  await other.close();
});

test('drops a removed place at the next change or when the PDF closes', async ({ page }) => {
  await openMinimal(page);
  await savePlaces(page, ['Kept note', 'Gone note']);
  const places = savedPlaces(page);

  await places.remove.last().click();
  await expect(places.undo).toBeFocused();
  // Typing in another note takes Undo away and keeps the field in focus.
  await places.notes.first().click();
  await page.keyboard.press('End');
  await page.keyboard.type('!');
  await expect(places.undo).toHaveCount(0);
  await expect(places.notes.first()).toBeFocused();
  await expect(places.notes.first()).toHaveValue('Kept note!');

  await places.remove.first().click();
  await expect(places.undo).toBeFocused();

  // A screen reader can press a button and leave focus where it was.
  await page.getByRole('button', { exact: true, name: 'Save place' }).evaluate((button: HTMLElement) => {
    button.click();
  });

  await expect(places.undo).toHaveCount(0);
  await expect(places.region.getByRole('heading')).toBeFocused();

  await places.remove.first().click();
  await expect(places.undo).toBeVisible();
  // A page of the guide replaces the workspace. Coming back shows Undo again without taking focus.
  await page.getByRole('link', { name: 'Limitations' }).first().click();
  await page.getByRole('link', { exact: true, name: 'Back to the workspace' }).click();
  await expect(places.undo).toBeVisible();
  await expect(places.undo).not.toBeFocused();

  await upload(page, 'minimal.pdf');
  await expect(page.getByRole('contentinfo')).toContainText('objects indexed');
  await expect(places.region).toHaveText('Saved places 0');
});

test('keeps what another tab changed when a removed place comes back', async ({ page, context }) => {
  await openMinimal(page);
  await savePlaces(page, ['First note', 'Last note']);
  const other = await context.newPage();

  await other.goto('/');
  await openMinimal(other);
  const first = savedPlaces(page);
  const second = savedPlaces(other);

  await expect(second.notes).toHaveCount(2);
  await first.remove.last().click();
  await expect(second.notes).toHaveCount(1);
  await expect(second.undo).toHaveCount(0);
  expect(await storedText(other)).not.toContain('Last note');

  // The other tab gives the new place the key that the removed one had.
  await other.getByRole('button', { exact: true, name: 'First page' }).click();
  await other.getByRole('button', { exact: true, name: 'Save place' }).click();
  await expect(second.notes).toHaveCount(2);
  await second.notes.last().fill('From the other tab');
  await second.notes.first().fill('First note, edited');
  await expect(first.notes.last()).toHaveValue('From the other tab');
  await expect(first.notes.first()).toHaveValue('First note, edited');
  await first.undo.click();

  for (const { notes } of [first, second]) {
    await expect(notes).toHaveCount(3);
    await expect(notes.nth(0)).toHaveValue('First note, edited');
    await expect(notes.nth(1)).toHaveValue('From the other tab');
    await expect(notes.nth(2)).toHaveValue('Last note');
  }

  await expect(first.rows.last().getByRole('button').first()).toBeFocused();
  await other.close();
});

test('synchronizes saved places and notes across tabs without overwriting additions', async ({ browserName, page, context }) => {
  await openMinimal(page);
  await page.getByRole('button', { exact: true, name: 'First page' }).click();
  const other = await context.newPage();

  await other.goto('/');
  await openMinimal(other);
  await other.getByRole('button', { exact: true, name: 'First page' }).click();
  const first = page.getByRole('region', { name: 'Saved places' });
  const second = other.getByRole('region', { name: 'Saved places' });
  const addFirst = () => {
    return page.getByRole('button', { exact: true, name: 'Save place' }).click();
  };

  const addSecond = () => {
    return other.getByRole('button', { exact: true, name: 'Save place' }).click();
  };

  if (browserName === 'webkit') {
    // WebKit propagates localStorage writes to other tab processes asynchronously, so a Web Lock
    // alone cannot guarantee a fresh snapshot for near-simultaneous additions. Wait until the
    // other tab has received the first addition before adding the second.
    await addFirst();
    await expect(second.getByRole('textbox')).toHaveCount(1);
    await addSecond();
  } else {
    await Promise.all([addFirst(), addSecond()]);
  }

  await expect(first.getByRole('textbox')).toHaveCount(2);
  await expect(second.getByRole('textbox')).toHaveCount(2);
  await first.getByRole('textbox').first().fill('Shared finding');
  await expect(second.getByRole('textbox').first()).toHaveValue('Shared finding');
  await second.getByRole('textbox').last().fill('Second finding');
  await expect(first.getByRole('textbox').last()).toHaveValue('Second finding');
  await other.reload();
  await upload(other, 'minimal.pdf');
  await expect(second.getByRole('textbox').first()).toHaveValue('Shared finding');
  await expect(second.getByRole('textbox').last()).toHaveValue('Second finding');
  await second
    .getByRole('button', { name: /^Remove saved place/ })
    .first()
    .click();
  await expect(first.getByRole('textbox')).toHaveCount(1);
  await other.close();
});

test('downloads complete attachments and embedded subset fonts', async ({ page }) => {
  const fixture = embeddedFilesPdf();

  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(fixture.bytes),
    mimeType: 'application/pdf',
    name: 'embedded.pdf',
  });
  await expect(page.getByRole('heading', { exact: true, name: 'Document overview' })).toBeVisible();
  await page
    .getByRole('navigation', { name: 'Document sections' })
    .getByRole('button', { exact: true, name: 'Document catalogue' })
    .click();
  await page.getByRole('button', { exact: true, name: '5 0 R' }).first().click();
  await page.getByRole('button', { exact: true, name: '6 0 R' }).first().click();
  const [attachment] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { exact: true, name: 'Download attachment' }).click(),
  ]);

  expect(attachment.suggestedFilename()).toBe('report.txt');
  await expect(page.getByRole('region', { name: 'Embedded file downloads' })).toContainText('Download: 293.0 KiB');
  const attachmentStream = await attachment.createReadStream();
  const attachmentChunks: Buffer[] = [];

  for await (const chunk of attachmentStream!) {
    attachmentChunks.push(Buffer.from(chunk));
  }

  expect(Buffer.concat(attachmentChunks)).toEqual(fixture.attachment);
  await page
    .getByRole('navigation', { name: 'Document sections' })
    .getByRole('button', { name: /^Resources/ })
    .click();
  await page.getByRole('button', { exact: true, name: '8 0 obj' }).click();
  await expect(page.getByRole('region', { name: 'Embedded file downloads' })).toContainText('Fonts may be partial');
  await expect(page.getByRole('region', { name: 'Embedded file downloads' })).toContainText('subset indicated');
  const [font] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { exact: true, name: 'Download font' }).click(),
  ]);

  expect(font.suggestedFilename()).toBe('ABCDEF+Example.ttf');
  await expect(page.getByRole('region', { name: 'Embedded file downloads' })).toContainText('Download: 8 B');
  const fontStream = await font.createReadStream();
  const fontChunks: Buffer[] = [];

  for await (const chunk of fontStream!) {
    fontChunks.push(Buffer.from(chunk));
  }

  expect(Buffer.concat(fontChunks)).toEqual(fixture.font);
  await page.screenshot({
    animations: 'disabled',
    fullPage: true,
    path: screenshotPath('font-download.png'),
  });
});

test('warns before saving an attachment that can run code', async ({ page }) => {
  const fixture = embeddedFilesPdf({ name: 'report.exe' });
  const downloads: string[] = [];

  page.on('download', (download) => {
    downloads.push(download.suggestedFilename());
  });

  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(fixture.bytes),
    mimeType: 'application/pdf',
    name: 'executable.pdf',
  });
  await expect(page.getByRole('heading', { exact: true, name: 'Document overview' })).toBeVisible();
  await page
    .getByRole('navigation', { name: 'Document sections' })
    .getByRole('button', { name: /^Resources/ })
    .click();
  const list = page
    .getByRole('region', { name: 'Visual resource browser' })
    .getByRole('region', { name: 'Embedded file downloads' })
    .filter({ hasText: 'report.exe' });
  const button = list.getByRole('button', { exact: true, name: 'Download attachment' });
  const warning = list.getByRole('alert');

  await button.click();
  await expect(warning).toHaveText('report.exe is a .exe file, a type that can run code when opened. Save it only if you trust this PDF.');
  await expect(list.getByRole('button', { exact: true, name: 'Cancel' })).toBeFocused();
  await page.screenshot({ animations: 'disabled', path: screenshotPath('executable-attachment-warning.png') });

  await list.getByRole('button', { exact: true, name: 'Cancel' }).click();
  await expect(warning).toHaveCount(0);
  await expect(button).toBeFocused();

  await button.click();
  await expect(warning).toHaveCount(1);
  await button.click();
  await expect(warning).toHaveCount(0);

  // The second click of a double-click that lands on Save anyway, after the warning scrolled under the pointer, saves nothing.
  await button.click();
  const saveAnyway = list.getByRole('button', { exact: true, name: 'Save anyway' });
  const box = (await saveAnyway.boundingBox())!;

  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down({ clickCount: 2 });
  await page.mouse.up({ clickCount: 2 });
  await expect(warning).toHaveCount(1);
  await list.getByRole('button', { exact: true, name: 'Cancel' }).click();

  await button.click();
  await page.keyboard.press('Escape');
  await expect(warning).toHaveCount(0);
  expect(downloads).toEqual([]);

  await button.click();
  const [attachment] = await Promise.all([
    page.waitForEvent('download'),
    list.getByRole('button', { exact: true, name: 'Save anyway' }).click(),
  ]);

  expect(attachment.suggestedFilename()).toBe('report.exe');
  await expect(warning).toHaveCount(0);
  const chunks: Buffer[] = [];

  for await (const chunk of (await attachment.createReadStream())!) {
    chunks.push(Buffer.from(chunk));
  }

  expect(Buffer.concat(chunks)).toEqual(fixture.attachment);

  const [font] = await Promise.all([
    page.waitForEvent('download'),
    page
      .getByRole('region', { name: 'Visual resource browser' })
      .getByRole('button', { exact: true, name: 'Download font' })
      .first()
      .click(),
  ]);

  expect(font.suggestedFilename()).toBe('ABCDEF+Example.ttf');
});

test('marks a cleaned attachment name and shows the stored name', async ({ page }) => {
  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(embeddedFilesPdf({ name: 'CON.txt' }).bytes),
    mimeType: 'application/pdf',
    name: 'embedded.pdf',
  });
  await expect(page.getByRole('heading', { exact: true, name: 'Document overview' })).toBeVisible();
  await page
    .getByRole('navigation', { name: 'Document sections' })
    .getByRole('button', { name: /^Resources/ })
    .click();
  const resources = page.getByRole('region', { name: 'Visual resource browser' });

  await resources.getByRole('button', { name: /^Attachments 1$/ }).click();
  // The filter matches the stored name as well as the cleaned one.
  await resources.getByLabel('Filter resources').fill('CON.txt');
  const downloads = resources.getByRole('region', { name: 'Embedded file downloads' });

  await expect(downloads).toContainText('CON_.txt');
  await expect(downloads).toContainText('Name cleaned for saving. Decoded stored name: “CON.txt”');
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    downloads.getByRole('button', { exact: true, name: 'Download attachment' }).click(),
  ]);

  expect(download.suggestedFilename()).toBe('CON_.txt');
});

test('says attachments may be missing when the parser cut an object, in Resources and on the object', async ({ page }) => {
  await page.goto('/');
  // The file specification sits 28 /Kids levels deep, past the parser's nesting limit, where PDFium still lists it.
  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(attachmentScanPdf('depth', { levels: 28 }).bytes),
    mimeType: 'application/pdf',
    name: 'deep-attachment.pdf',
  });
  await expect(page.getByRole('contentinfo')).toContainText('objects indexed');
  await page
    .getByRole('navigation', { name: 'Document sections' })
    .getByRole('button', { name: /^Resources/ })
    .click();
  const resources = page.getByRole('region', { name: 'Visual resource browser' });
  const note = resources.getByRole('note');

  await expect(resources.getByRole('button', { name: /^Attachments 0$/ })).toBeVisible();
  await expect(note).toHaveText(
    "Attachments may be missing. Part of object 1 0 obj is past the inspection limit, and files stored there directly aren't listed."
  );
  await mkdir(resolve('.context'), { recursive: true });
  await page.screenshot({ animations: 'disabled', path: screenshotPath('attachment-gap-resources.png') });
  await resources.getByRole('button', { name: /^Attachments 0$/ }).click();
  await expect(note).toBeVisible();
  await note.getByRole('button', { exact: true, name: '1 0 obj' }).click();
  await expect(page.getByRole('region', { name: 'Object inspector' })).toContainText(
    "Attachments may be missing. Part of this object is past the inspection limit, and files stored there directly aren't listed."
  );
  await page.screenshot({ animations: 'disabled', path: screenshotPath('attachment-gap-object.png') });
});

test('finds attachments and fonts through resource categories with direct downloads', async ({ page }) => {
  const fixture = embeddedFilesPdf();

  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(fixture.bytes),
    mimeType: 'application/pdf',
    name: 'embedded.pdf',
  });
  await expect(page.getByRole('heading', { exact: true, name: 'Document overview' })).toBeVisible();
  await page
    .getByRole('navigation', { name: 'Document sections' })
    .getByRole('button', { name: /^Resources/ })
    .click();
  const resources = page.getByRole('region', {
    name: 'Visual resource browser',
  });

  await resources.getByRole('button', { name: /^Attachments 1$/ }).click();
  await expect(resources.getByRole('article')).toHaveCount(1);
  await expect(resources.getByRole('article')).toContainText('report.txt');
  await resources.getByLabel('Filter resources').fill('report.txt');
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    resources.getByRole('button', { exact: true, name: 'Download attachment' }).click(),
  ]);

  expect(download.suggestedFilename()).toBe('report.txt');
  await page.screenshot({
    animations: 'disabled',
    fullPage: true,
    path: screenshotPath('resource-attachments.png'),
  });
  await resources.getByRole('button', { exact: true, name: '6 0 obj' }).click();
  await page.getByRole('button', { exact: true, name: 'Browse resources' }).click();
  await expect(resources.getByRole('button', { name: /^Attachments 1$/ })).toHaveAttribute('aria-pressed', 'true');
  await expect(resources.getByLabel('Filter resources')).toHaveValue('report.txt');
  await resources.getByRole('button', { exact: true, name: 'Clear search' }).click();
  await resources.getByRole('button', { name: /^Fonts 1$/ }).click();
  await expect(resources.getByRole('article')).toHaveCount(1);
  await expect(resources.getByRole('button', { exact: true, name: 'Download font' })).toHaveCount(1);
  await resources.getByLabel('Filter resources').fill('ABCDEF');
  await expect(resources.getByRole('article')).toHaveCount(1);
  const [font] = await Promise.all([
    page.waitForEvent('download'),
    resources.getByRole('button', { exact: true, name: 'Download font' }).click(),
  ]);

  expect(font.suggestedFilename()).toBe('ABCDEF+Example.ttf');
  await resources.getByRole('button', { name: /^Images 0$/ }).click();
  await expect(resources).toContainText('No resources match this filter.');
  await resources.getByRole('button', { exact: true, name: 'Clear filters' }).click();
  await expect(resources.getByRole('article')).toHaveCount(2);
  await page.getByRole('button', { exact: true, name: 'Close PDF' }).click();
  await openMinimal(page);
  await page
    .getByRole('navigation', { name: 'Document sections' })
    .getByRole('button', { name: /^Resources/ })
    .click();
  await expect(resources.getByLabel('Filter resources')).toHaveValue('');
  await expect(resources.getByRole('button', { name: /^All 1$/ })).toHaveAttribute('aria-pressed', 'true');
  await expect(resources).toContainText('Not embedded: readers use a substitute');
});

test('downloads full-size PNG images from Resources and the object inspector', async ({ page }) => {
  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(imageExportPdf().bytes),
    mimeType: 'application/pdf',
    name: 'images.pdf',
  });
  await expect(page.getByRole('heading', { exact: true, name: 'Document overview' })).toBeVisible();
  await page
    .getByRole('navigation', { name: 'Document sections' })
    .getByRole('button', { name: /^Resources/ })
    .click();
  const resources = page.getByRole('region', {
    name: 'Visual resource browser',
  });

  await resources.getByRole('button', { name: /^Images 1$/ }).click();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    resources.getByRole('button', { exact: true, name: 'Download image' }).click(),
  ]);

  expect(download.suggestedFilename()).toBe('image-6-0.png');
  const stream = await download.createReadStream();
  const chunks: Buffer[] = [];

  for await (const chunk of stream!) {
    chunks.push(Buffer.from(chunk));
  }

  const png = Buffer.concat(chunks);

  expect([...png.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
  const exported = await page.evaluate(async (base64) => {
    const bytes = Uint8Array.from(atob(base64), (char) => {
      return char.charCodeAt(0);
    });
    const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const canvas = document.createElement('canvas');

    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext('2d')!;

    context.drawImage(image, 0, 0);
    const result = {
      height: image.height,
      pixel: [...context.getImageData(image.width - 1, image.height - 1, 1, 1).data],
      width: image.width,
    };

    image.close();

    return result;
  }, png.toString('base64'));

  expect(exported).toEqual({
    height: 300,
    pixel: [32, 117, 214, 255],
    width: 400,
  });
  await expect(resources.getByRole('img', { exact: true, name: 'Image object 6 0' })).toBeVisible();
  await expect(resources.locator('[data-image-file-size]')).toHaveAttribute('title', `${png.length.toLocaleString()} bytes`);
  await expect(resources.locator('[data-image-file-size]')).not.toContainText('In PDF:');
  await expect(resources.getByText(/^Takes up [\d.]+ K?i?B in the PDF$/)).toBeVisible();
  await page.screenshot({
    animations: 'disabled',
    fullPage: true,
    path: screenshotPath('image-download.png'),
  });
  await resources.getByRole('button', { exact: true, name: '6 0 obj' }).click();
  const [inspectorDownload] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { exact: true, name: 'Download image' }).click(),
  ]);

  expect(inspectorDownload.suggestedFilename()).toBe('image-6-0.png');
});

test('extracts embedded JPEG bytes unchanged and explains unsupported image export', async ({ page }) => {
  const base64 = await page.evaluate(() => {
    const canvas = document.createElement('canvas');

    canvas.width = 2;
    canvas.height = 2;
    const context = canvas.getContext('2d')!;

    context.fillStyle = '#e97820';
    context.fillRect(0, 0, 2, 2);

    return canvas.toDataURL('image/jpeg').split(',')[1];
  });
  const jpeg = Buffer.from(base64, 'base64');
  const fixture = imageExportPdf({
    data: jpeg,
    filter: 'DCTDecode',
    height: 2,
    width: 2,
  });

  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(fixture.bytes),
    mimeType: 'application/pdf',
    name: 'jpeg.pdf',
  });
  await expect(page.getByRole('heading', { exact: true, name: 'Document overview' })).toBeVisible();
  await page
    .getByRole('navigation', { name: 'Document sections' })
    .getByRole('button', { name: /^Resources/ })
    .click();
  const resources = page.getByRole('region', {
    name: 'Visual resource browser',
  });

  await resources.getByRole('button', { name: /^Images 1$/ }).click();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    resources.getByRole('button', { exact: true, name: 'Download image' }).click(),
  ]);

  expect(download.suggestedFilename()).toBe('image-6-0.jpg');
  const stream = await download.createReadStream();
  const chunks: Buffer[] = [];

  for await (const chunk of stream!) {
    chunks.push(Buffer.from(chunk));
  }

  expect(Buffer.concat(chunks)).toEqual(jpeg);
  await expect(resources.getByRole('img', { exact: true, name: 'Image object 6 0' })).toBeVisible();
  await expect(resources.locator('[data-image-file-size]')).toHaveAttribute('title', `${jpeg.length.toLocaleString()} bytes`);
  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(imageExportPdf({ extra: '/SMask 5 0 R' }).bytes),
    mimeType: 'application/pdf',
    name: 'masked.pdf',
  });
  await expect(page.getByRole('heading', { exact: true, name: 'Document overview' })).toBeVisible();
  await page
    .getByRole('navigation', { name: 'Document sections' })
    .getByRole('button', { name: /^Resources/ })
    .click();
  await expect(resources.getByRole('button', { exact: true, name: 'Download image' })).toBeDisabled();
  await expect(resources.getByText('parts of it are transparent')).toHaveCount(1);
  await expect(resources).toContainText(
    "This image can't be previewed or saved: parts of it are transparent in a way this app can't convert."
  );
  await expect(resources.getByRole('img', { exact: true, name: 'Image object 6 0' })).toHaveCount(0);
  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(imageExportPdf({ data: Buffer.alloc(5), height: 2, width: 2 }).bytes),
    mimeType: 'application/pdf',
    name: 'short.pdf',
  });
  await expect(page.getByRole('heading', { exact: true, name: 'Document overview' })).toBeVisible();
  await page
    .getByRole('navigation', { name: 'Document sections' })
    .getByRole('button', { name: /^Resources/ })
    .click();
  await expect(resources).toContainText("its data doesn't match its size.");
  await expect(resources.getByRole('button', { exact: true, name: 'Download image' })).toBeDisabled();
});

const UNSUPPORTED_FILTER = 'Decoded inspection does not support /LZWDecode. Raw stream bytes remain available.';

test('reports an attachment that cannot be decoded without saving a file', async ({ page }) => {
  const data = Buffer.from('not LZW data');
  const attachment = Buffer.concat([
    Buffer.from(`<< /Type /EmbeddedFile /Length ${data.length} /Filter /LZWDecode >>\nstream\n`, 'latin1'),
    data,
    Buffer.from('\nendstream', 'latin1'),
  ]);

  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(
      classicPdf([
        [1, '<< /Type /Catalog /Pages 2 0 R /Names << /EmbeddedFiles 4 0 R >> >>'],
        [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
        [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>'],
        [4, '<< /Names [(broken.txt) 5 0 R] >>'],
        [5, '<< /Type /Filespec /F (broken.txt) /EF << /F 6 0 R >> >>'],
        [6, attachment],
      ]).bytes
    ),
    mimeType: 'application/pdf',
    name: 'broken-attachment.pdf',
  });
  await expect(page.getByRole('heading', { exact: true, name: 'Document overview' })).toBeVisible();
  await page
    .getByRole('navigation', { name: 'Document sections' })
    .getByRole('button', { exact: true, name: 'Document catalogue' })
    .click();
  await page.getByRole('button', { exact: true, name: '4 0 R' }).first().click();
  await page.getByRole('button', { exact: true, name: '5 0 R' }).first().click();
  const saves = await countSaves(page);
  const downloads = page.getByRole('region', { name: 'Embedded file downloads' });
  const button = downloads.getByRole('button', { exact: true, name: 'Download attachment' });

  await expect(downloads.getByRole('alert')).toHaveCount(0);
  await button.click();
  await expect(downloads.getByRole('alert')).toHaveText(`Download failed: ${UNSUPPORTED_FILTER}`);
  await expect(button).toBeEnabled();
  expect(await saves()).toBe(0);
});

/** Holds the parser's stream requests made for one purpose until `releaseStreams`. */
const holdStreams = (page: Page, purpose: 'download' | 'image' | 'size') => {
  return page.evaluate((held) => {
    const postMessage = Worker.prototype.postMessage;
    const pending: { worker: Worker; message: unknown }[] = [];
    let released = false;

    Worker.prototype.postMessage = function (message) {
      if (!released && message?.purpose === held) {
        pending.push({ message, worker: this });
      } else {
        postMessage.call(this, message, []);
      }
    };

    window.addEventListener('release-streams', () => {
      released = true;
      for (const { worker, message } of pending) {
        postMessage.call(worker, message, []);
      }
    });
  }, purpose);
};

const releaseStreams = (page: Page) => {
  return page.evaluate(() => {
    window.dispatchEvent(new Event('release-streams'));
  });
};

/** Presses the mouse on a button without releasing it and returns where the button is. */
const holdButton = async (page: Page, button: Locator) => {
  await button.hover();
  await page.mouse.down();

  // A pressed button shifts by a pixel of its own accord.
  await button.evaluate((element) => {
    return Promise.all(
      element.getAnimations().map((animation) => {
        return animation.finished;
      })
    );
  });

  return button.boundingBox();
};

test('keeps an attachment download button in place when sizes arrive during a click', async ({ page }) => {
  await holdStreams(page, 'size');

  const attachment = '<< /Type /EmbeddedFile /Length 12 /Filter /LZWDecode >>\nstream\nnot LZW data\nendstream';

  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(
      classicPdf([
        [1, '<< /Type /Catalog /Pages 2 0 R /Names << /EmbeddedFiles 4 0 R >> >>'],
        [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
        [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>'],
        [4, '<< /Names [(broken.txt) 5 0 R] >>'],
        [5, '<< /Type /Filespec /F (broken.txt) /EF << /F 6 0 R /UF 7 0 R >> >>'],
        [6, attachment],
        [7, attachment],
      ]).bytes
    ),
    mimeType: 'application/pdf',
    name: 'broken-attachments.pdf',
  });
  await expect(page.getByRole('heading', { exact: true, name: 'Document overview' })).toBeVisible();
  await page
    .getByRole('navigation', { name: 'Document sections' })
    .getByRole('button', { exact: true, name: 'Document catalogue' })
    .click();
  await page.getByRole('button', { exact: true, name: '4 0 R' }).first().click();
  await page.getByRole('button', { exact: true, name: '5 0 R' }).first().click();

  const downloads = page.getByRole('region', { name: 'Embedded file downloads' });
  const button = downloads.getByRole('button', { exact: true, name: 'Download attachment' }).last();

  await expect(downloads.getByText('Calculating download size…')).toHaveCount(2);

  // The last button also moves if the size of an earlier attachment takes more lines.
  await button.hover();
  await page.mouse.down();

  await releaseStreams(page);

  await expect(downloads.getByText('Download size unavailable')).toHaveCount(2);
  await page.mouse.up();
  await expect(downloads.getByRole('alert')).toHaveText(`Download failed: ${UNSUPPORTED_FILTER}`);
});

/** An attachment of two whole PNG predictor rows and a 1 × 2 image with `imageRows` of them, each followed by part of a row. */
const cutRowDownloadsPdf = (imageRows = 2) => {
  const pixels = [0, 1, 2, 3, 0, 4, 5, 6].slice(0, imageRows * 4);

  return imageExportPdf({
    data: Buffer.from([...pixels, 0, 7]),
    extra: '/DecodeParms << /Predictor 15 /Colors 3 /Columns 1 >>',
    height: 2,
    more: [
      [7, '<< /Type /Filespec /F (rows.txt) /EF << /F 8 0 R >> >>'],
      [
        8,
        Buffer.concat([
          Buffer.from('<< /Type /EmbeddedFile /Length 24 /Filter /FlateDecode /DecodeParms << /Predictor 12 /Columns 3 >> >>\nstream\n'),
          deflateSync(Buffer.from('\0abc\0def\0g', 'latin1')),
          Buffer.from('\nendstream'),
        ]),
      ],
    ],
    width: 1,
  }).bytes;
};

const CUT_ROW =
  'The data ends partway through a PNG predictor row: the last row has 2 of its 4 bytes, including its filter-type byte. ' +
  'Those 2 bytes are left out of the decoded data.';

const openCutRowDownloads = async (page: Page, bytes: Uint8Array) => {
  await page.getByLabel('Open local PDF').setInputFiles({ buffer: Buffer.from(bytes), mimeType: 'application/pdf', name: 'cut-row.pdf' });
  await expect(page.getByRole('heading', { exact: true, name: 'Document overview' })).toBeVisible();
  await chooseSection(page, /^Resources/);

  return page.getByRole('region', { name: 'Visual resource browser' });
};

test('says that attachment and image downloads leave out a cut-off last row', async ({ page }) => {
  await page.setViewportSize({ height: 900, width: 390 });
  const resources = await openCutRowDownloads(page, cutRowDownloadsPdf());

  for (const { button, content, text } of [
    { button: 'Download attachment', content: 'abcdef', text: `Download: 6 B, without the cut-off last row. ${CUT_ROW}` },
    {
      button: 'Download image',
      content: undefined,
      text: /^Download: \d{2,} B, without the cut-off last row\. The data ends/,
    },
  ]) {
    const line = resources.getByText(text);
    const download = resources.getByRole('button', { exact: true, name: button });

    // A size is read once its row is on screen.
    await download.scrollIntoViewIfNeeded();
    await expect(line).toBeVisible();
    const collapsed = (await line.boundingBox())!.height;
    const toggle = line.locator('..').getByRole('button', { exact: true, name: 'Full note' });

    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect((await line.boundingBox())!.height).toBeGreaterThan(collapsed);
    const [saved] = await Promise.all([page.waitForEvent('download'), download.click()]);

    if (content) {
      expect(await readFile(await saved.path(), 'latin1')).toBe(content);
    }

    // The note is about the file just saved, so it stays, and as the visitor left it.
    await expect(line).toBeVisible();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  }

  await expect(resources.getByRole('alert')).toHaveCount(0);
});

test('keeps Download image in place when an export that leaves out a cut-off row fails', async ({ page }) => {
  await page.setViewportSize({ height: 900, width: 390 });
  const resources = await openCutRowDownloads(page, cutRowDownloadsPdf());
  const button = resources.getByRole('button', { exact: true, name: 'Download image' });
  const note = resources.getByRole('article', { name: /image/ }).getByText(/^Download: \d+ B, without the cut-off last row/);

  await button.scrollIntoViewIfNeeded();
  await note.locator('..').getByRole('button', { exact: true, name: 'Full note' }).click();
  await failNextExport(page);
  const top = () => {
    return button.evaluate((element) => {
      return element.getBoundingClientRect().top - element.closest('article')!.getBoundingClientRect().top;
    });
  };

  const before = await top();

  await button.click();
  await expect(resources.getByRole('alert')).toHaveText('Download failed: The browser could not encode a PNG.');
  await expect(note).toBeHidden();
  expect(await top()).toBe(before);
});

test('shows an expanded cut-off row note in full after Back, before the size is read again', async ({ page }) => {
  await page.setViewportSize({ height: 900, width: 390 });
  const resources = await openCutRowDownloads(page, cutRowDownloadsPdf());
  const button = resources.getByRole('button', { exact: true, name: 'Download attachment' });
  const note = resources.getByText(/^Download: 6 B, without the cut-off last row/);

  await button.scrollIntoViewIfNeeded();
  await note.locator('..').getByRole('button', { exact: true, name: 'Full note' }).click();
  const expanded = (await note.boundingBox())!.height;

  await resources.getByRole('button', { exact: true, name: '7 0 obj' }).click();
  await expect(page.getByRole('heading', { name: /7 0\s+obj/ })).toBeVisible();
  await holdStreams(page, 'size');
  await page.getByRole('button', { exact: true, name: 'Back' }).click();
  await expect(note).toBeVisible();
  expect((await note.boundingBox())!.height).toBe(expanded);
  const toggle = note.locator('..').getByRole('button', { exact: true, name: 'Full note' });

  // Collapsing it while the size is still being read leaves the note, and the focus, where they are.
  await toggle.click();
  await expect(note).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await releaseStreams(page);
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
});

test('keeps the height of an expanded cut-off row note when the export fails after Back', async ({ page }) => {
  await page.setViewportSize({ height: 900, width: 390 });
  const resources = await openCutRowDownloads(page, cutRowDownloadsPdf());
  const button = resources.getByRole('button', { exact: true, name: 'Download image' });
  const note = resources.getByRole('article', { name: /image/ }).getByText(/^Download: \d+ B, without the cut-off last row/);
  const gap = async () => {
    return (await button.boundingBox())!.y - (await resources.getByRole('heading', { exact: true, name: '1 × 2 image' }).boundingBox())!.y;
  };

  await button.scrollIntoViewIfNeeded();
  await note.locator('..').getByRole('button', { exact: true, name: 'Full note' }).click();
  await expect(resources.getByRole('img', { exact: true, name: 'Image object 6 0' })).toBeVisible();
  const before = await gap();

  await resources.getByRole('button', { exact: true, name: '6 0 obj' }).click();
  await expect(page.getByRole('heading', { name: /6 0\s+obj/ })).toBeVisible();
  // The object's own view exports the image too, so its export has to end before the next one is made to fail.
  await expect(note.or(page.getByText(/^Download: \d+ B, without/)).first()).toBeVisible();
  await failNextExport(page);
  await page.getByRole('button', { exact: true, name: 'Back' }).click();
  await expect(resources.getByText('No preview: The browser could not encode a PNG.')).toBeVisible();
  await expect(resources.getByText(/^Download size unavailable/)).toBeVisible();
  expect(await gap()).toBe(before);
});

test('says why an image without its cut-off last row cannot be exported', async ({ page }) => {
  const resources = await openCutRowDownloads(page, cutRowDownloadsPdf(1));

  await expect(resources).toContainText(`its data doesn't match its size. ${CUT_ROW}`);
  await expect(resources.getByRole('button', { exact: true, name: 'Download image' })).toBeDisabled();
});

test('lists cross-reference and object streams with a cut-off last row in Issues', async ({ page }) => {
  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(predictedStreamsPdf({ objStm: { columns: 10, extra: 4 }, xref: { columns: 7, extra: 3 } }).bytes),
    mimeType: 'application/pdf',
    name: 'cut-streams.pdf',
  });
  await expect(page.getByRole('heading', { exact: true, name: 'Document overview' })).toBeVisible();
  await page
    .getByRole('navigation', { name: 'Document sections' })
    .getByRole('button', { name: /^Issues/ })
    .click();
  await expect(page.getByRole('heading', { name: 'Bytes left over in a block of objects' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Bytes left over at the end of the index' })).toBeVisible();
});

/** Two attachments and two fonts, each a resource of its own. The first of each kind can't be decoded. */
const brokenDownloadsPdf = (name = 'broken.txt') => {
  const broken = '<< /Filter /LZWDecode /Length 12 >>\nstream\nnot LZW data\nendstream';
  const valid = '<< /Length 3 >>\nstream\nabc\nendstream';

  return classicPdf([
    [1, '<< /Type /Catalog /Pages 2 0 R /Names << /EmbeddedFiles 4 0 R >> >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /Font << /A 9 0 R /B 10 0 R >> >> >>'],
    [4, `<< /Names [(${name}) 5 0 R (valid.txt) 6 0 R] >>`],
    [5, `<< /Type /Filespec /F (${name}) /EF << /F 7 0 R >> >>`],
    [6, '<< /Type /Filespec /F (valid.txt) /EF << /F 8 0 R >> >>'],
    [7, broken],
    [8, valid],
    [9, '<< /Type /Font /Subtype /TrueType /BaseFont /Broken /FontDescriptor 11 0 R >>'],
    [10, '<< /Type /Font /Subtype /TrueType /BaseFont /Valid /FontDescriptor 12 0 R >>'],
    [11, '<< /Type /FontDescriptor /FontName /Broken /FontFile2 13 0 R >>'],
    [12, '<< /Type /FontDescriptor /FontName /Valid /FontFile2 14 0 R >>'],
    [13, broken],
    [14, valid],
  ]).bytes;
};

const openResources = async (page: Page, bytes: Uint8Array, category: RegExp) => {
  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(bytes),
    mimeType: 'application/pdf',
    name: 'downloads.pdf',
  });
  await expect(page.getByRole('heading', { exact: true, name: 'Document overview' })).toBeVisible();
  await chooseSection(page, /^Resources/);

  const resources = page.getByRole('region', { name: 'Visual resource browser' });

  await resources.getByRole('group', { name: 'Resource categories' }).getByRole('button', { name: category }).click();

  return resources;
};

/** 60 fonts, then an image, a form and an attachment. */
const manyResourcesPdf = () => {
  return classicPdf([
    [1, '<< /Type /Catalog /Pages 2 0 R /Names << /EmbeddedFiles << /Names [(notes.txt) 70 0 R] >> >> >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>'],
    ...Array.from({ length: 60 }, (_, index): [number, string] => {
      return [index + 4, `<< /Type /Font /Subtype /Type1 /BaseFont /Font${index} >>`];
    }),
    [64, imageObject('/Width 2 /Height 1', 'abcdef')],
    [65, '<< /Type /XObject /Subtype /Form /BBox [0 0 1 1] /Length 1 >>\nstream\nq\nendstream'],
    [70, '<< /Type /Filespec /F (notes.txt) /EF << /F 71 0 R >> >>'],
    [71, '<< /Type /EmbeddedFile /Length 3 >>\nstream\nabc\nendstream'],
  ]).bytes;
};

/** 302 objects. Only the rows around the ones in view are on the page. */
const openManyObjects = async (page: Page) => {
  const fixture = classicPdf([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [] /Count 0 >>'],
    ...Array.from({ length: 300 }, (_, index): [number, string] => {
      return [index + 3, `<< /Marker (object ${index + 3}) >>`];
    }),
  ]);

  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(fixture.bytes),
    mimeType: 'application/pdf',
    name: 'many-objects.pdf',
  });
  await expect(page.getByRole('contentinfo')).toContainText('302 objects indexed');
  await chooseSection(page, /^All objects/);
};

const objectList = (page: Page) => {
  return page.locator('[data-object-list]');
};

const objectRow = (page: Page, number: number) => {
  return objectList(page).getByRole('button', { name: new RegExp(`\\b${number} 0 obj`) });
};

/** Goes to the list from the last control before it. */
const tabToObjectList = async (page: Page) => {
  await page
    .getByRole('navigation', { name: 'Document sections' })
    .getByRole('button', { name: /^Actions/ })
    .focus();
  await tabToNextControl(page);
};

for (const width of [1440, 768, 390]) {
  test.describe(`the explorer's object list from the keyboard at ${width}px`, () => {
    test.use({ viewport: { height: 900, width } });

    test('is one tab stop, and Tab comes back to the same row', async ({ page }) => {
      await openManyObjects(page);
      await expect(objectList(page)).toHaveRole('group');
      await expect(objectList(page)).toHaveAccessibleName(/^Indirect objects/);
      await tabToObjectList(page);
      await expect(objectRow(page, 1)).toBeFocused();
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('ArrowDown');
      await expect(objectRow(page, 3)).toBeFocused();
      await tabToNextControl(page);
      await expect(page.locator('[data-object-list] :focus, [data-object-list]:focus, body:focus')).toHaveCount(0);
      await pressTab(page, 'Shift+Tab');
      await expect(objectRow(page, 3)).toBeFocused();
    });

    test('moves with the arrow keys, Home and End, and opens only on Enter', async ({ page }) => {
      await openManyObjects(page);
      const back = documentToolbar(page).getByRole('button', { exact: true, name: 'Back' });

      // Choosing the section was one step.
      await back.click();
      await expect(back).toBeDisabled();
      await chooseSection(page, /^All objects/);
      await tabToObjectList(page);

      for (const [key, number] of [
        ['End', 302],
        ['ArrowDown', 302],
        ['ArrowUp', 301],
        ['Home', 1],
        ['ArrowUp', 1],
        ['ArrowDown', 2],
      ] as const) {
        await page.keyboard.press(key);
        await expect(objectRow(page, number), key).toBeFocused();
        await expect(objectRow(page, number), key).toBeInViewport({ ratio: 1 });
      }

      await expect(objectList(page).locator('[aria-current]')).toHaveCount(0);
      await page.keyboard.press('Enter');
      await expect(documentInspection(page).getByRole('heading', { level: 1 })).toContainText('2 0 obj');
      await expect(page.locator('[data-object-list] [aria-current="true"]')).toHaveText(/2 0 obj$/);
      // The rows passed on the way aren't in the history.
      await back.click();
      await expect(documentInspection(page).getByRole('heading', { level: 1 })).toHaveText('All objects');
      await back.click();
      await expect(back).toBeDisabled();
    });

    test('moves by the rows in view with Page Down and Page Up', async ({ page }) => {
      await openManyObjects(page);
      await tabToObjectList(page);
      const focused = objectList(page).locator(':focus');

      await page.keyboard.press('PageDown');
      await expect(objectRow(page, 1)).not.toBeFocused();
      await expect(focused).toBeInViewport({ ratio: 1 });
      // Straight after Page Down, a browser that was still scrolling would take the row out of view.
      await page.keyboard.press('PageDown');
      await page.keyboard.press('ArrowDown');
      await waitFrames(page);
      await expect(focused).toBeInViewport({ ratio: 1 });
      await page.keyboard.press('ArrowUp');
      await page.keyboard.press('PageUp');
      await page.keyboard.press('PageUp');
      await expect(objectRow(page, 1)).toBeFocused();
    });

    test('keeps focus on a row that is scrolled out of view', async ({ page }) => {
      await openManyObjects(page);
      await tabToObjectList(page);
      await page.keyboard.press('ArrowDown');

      await objectList(page).evaluate((element) => {
        element.scrollTop = 8000;
      });

      await expect(objectRow(page, 193)).toBeInViewport();
      await expect(objectRow(page, 2)).toBeFocused();
      await expect(objectRow(page, 2)).not.toBeInViewport();
      await page.keyboard.press('ArrowDown');
      await expect(objectRow(page, 3)).toBeFocused();
      await expect(objectRow(page, 3)).toBeInViewport({ ratio: 1 });
    });
  });
}

test('goes to the first object in view, or to the open one', async ({ page }) => {
  await openManyObjects(page);

  await objectList(page).evaluate((element) => {
    element.scrollTop = 42 * 100;
  });

  await expect(objectRow(page, 101)).toBeInViewport();
  await tabToObjectList(page);
  await expect(objectRow(page, 101)).toBeFocused();
  await objectRow(page, 103).click();
  await page.keyboard.press('ArrowDown');
  await expect(objectRow(page, 104)).toBeFocused();

  // Opened from somewhere else.
  await chooseSection(page, /^Document catalogue/);
  await tabToObjectList(page);
  await expect(objectRow(page, 1)).toBeFocused();
  await expect(objectRow(page, 1)).toHaveAttribute('aria-current', 'true');
});

/** Presses a control as assistive technology can, without moving focus to it. */
const pressWithoutFocus = (control: Locator) => {
  return control.evaluate((element: HTMLElement) => {
    element.click();
  });
};

test('keeps focus in the explorer when the list it was in is replaced', async ({ page }) => {
  const resources = await openResources(page, manyResourcesPdf(), /^All 63$/);
  const sections = page.getByRole('navigation', { name: 'Document sections' });

  await tabToObjectList(page);
  await page.keyboard.press('End');
  await expect(objectRow(page, 70)).toBeFocused();
  await pressWithoutFocus(resources.getByRole('button', { name: /^Images 1$/ }));
  await expect(objectList(page).getByRole('button')).toHaveText(['2 × 1 image64 0 obj']);
  await expect(objectRow(page, 64)).toBeFocused();

  // Pages has a tree in place of the list.
  await pressWithoutFocus(sections.getByRole('button', { name: /^Pages/ }));
  await expect(sections.getByRole('button', { name: /^Pages/ })).toBeFocused();
});

/** Opens another file with the shortcut, which leaves focus where it was. */
const openFromKeyboard = async (page: Page, file: Parameters<FileChooser['setFiles']>[0]) => {
  const chooser = page.waitForEvent('filechooser');

  await page.keyboard.press('ControlOrMeta+o');
  await (await chooser).setFiles(file);
};

for (const width of [1440, 390]) {
  for (const [outcome, file, name] of [
    ['opens', samplePath('resources.pdf'), 'resources.pdf'],
    ['fails to open', emptyStructure, emptyStructure.name],
  ] as const) {
    test(`moves focus from an object row to the toolbar when another PDF ${outcome} at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ height: 900, width });
      await openManyObjects(page);
      await tabToObjectList(page);
      await expect(objectRow(page, 1)).toBeFocused();
      await openFromKeyboard(page, file);
      await expect(page.locator('[data-filename]')).toContainText(name);

      if (outcome === 'opens') {
        await expect(page.getByRole('contentinfo')).toContainText('10 objects indexed');
        await expect(documentToolbar(page)).toBeFocused();
      } else {
        const dismiss = page.getByRole('button', { exact: true, name: 'Dismiss error' });

        await expect(dismiss).toBeVisible();
        await expect(documentToolbar(page)).toBeFocused();
        await tabToNextControl(page);
        await expect(dismiss).toBeFocused();
      }
    });
  }
}

test('leaves focus alone when the section changes after another PDF replaced a focused row', async ({ page }) => {
  await openMinimal(page);
  // The overview lists the objects too, so opening a PDF doesn't change the section.
  await tabToObjectList(page);
  await expect(objectRow(page, 1)).toBeFocused();
  await openFromKeyboard(page, samplePath('resources.pdf'));
  await expect(page.getByRole('contentinfo')).toContainText('10 objects indexed');
  await expect(documentToolbar(page)).toBeFocused();

  await documentToolbar(page).evaluate((toolbar) => {
    toolbar.blur();
  });

  const structure = page
    .getByRole('navigation', { name: 'Document sections' })
    .getByRole('button', { exact: true, name: 'File structure' });

  await pressWithoutFocus(structure);
  await expect(structure).toHaveAttribute('aria-current', 'true');
  await expect(page.locator('[data-pane="explorer"] :focus')).toHaveCount(0);
});

for (const colorScheme of ['light', 'dark'] as const) {
  test(`outlines a focused object row, open or not, in ${colorScheme} mode`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    await openManyObjects(page);
    await tabToObjectList(page);

    for (const number of [1, 2]) {
      await expect
        .poll(() => {
          return ringGaps(objectRow(page, number));
        })
        .toEqual({ bottom: 0, left: 0, right: 0, top: 0 });

      if (number === 1) {
        await page.keyboard.press('Enter');
        await expect(objectRow(page, 1)).toHaveAttribute('aria-current', 'true');
        await expect
          .poll(() => {
            return ringGaps(objectRow(page, 1));
          })
          .toEqual({ bottom: 0, left: 0, right: 0, top: 0 });
        await page.keyboard.press('ArrowDown');
      }
    }
  });
}

test('marks the open explorer section for assistive technology', async ({ page }) => {
  await openMinimal(page);
  const current = page.getByRole('navigation', { name: 'Document sections' }).locator('[aria-current="true"]');

  await expect(current).toHaveText(['Overview']);
  await chooseSection(page, /^File structure/);
  await expect(current).toHaveText(['File structure']);
});

/**
 * Opens a file of `count` pages with content and a font, so each page's row can be expanded. The first page can have a link to
 * another one, or a number of links that go nowhere. The row of a page in `blank` has a second line in place of the expand button.
 */
const openListedPages = async (
  page: Page,
  count: number,
  { blank = [], linked, links = 0 }: { blank?: number[]; linked?: number; links?: number } = {}
) => {
  const ids = Array.from({ length: count }, (_, index) => {
    return index + 5;
  });
  const font = '/Resources << /Font << /F1 4 0 R >> >>';

  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(
      classicPdf([
        [1, '<< /Type /Catalog /Pages 2 0 R >>'],
        [
          2,
          `<< /Type /Pages /Kids [${ids
            .map((id) => {
              return `${id} 0 R`;
            })
            .join(' ')}] /Count ${count} /MediaBox [0 0 300 300] ${blank.length ? '' : font} >>`,
        ],
        [3, '<< /Length 1 >>\nstream\nq\nendstream'],
        [4, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'],
        ...ids.map((id, index) => {
          const own = blank.length ? ` ${font}` : '';
          const target = linked ? `<< /Subtype /Link /Rect [0 0 9 9] /Dest [${linked + 4} 0 R /Fit] >>` : '';
          const annotations = target + '<< /Subtype /Link /Rect [0 0 9 9] >> '.repeat(links);
          const link = annotations && !index ? ` /Annots [${annotations}]` : '';

          return [id, `<< /Type /Page /Parent 2 0 R ${blank.includes(index + 1) ? '' : `/Contents 3 0 R${own}`}${link} >>`];
        }),
      ]).bytes
    ),
    mimeType: 'application/pdf',
    name: 'listed-pages.pdf',
  });
  await expect(page.getByRole('contentinfo')).toContainText(`${(count + 4).toLocaleString('en-US')} objects indexed`);
  await chooseSection(page, /^Pages/);
};

test('shows six pages without scrolling at 1280 by 720, and an empty Saved places section on one line', async ({ page }) => {
  await page.setViewportSize({ height: 720, width: 1280 });
  await openListedPages(page, 60);
  const rows = pageTree(page).getByRole('button', { name: /^Page \d/ });
  const bookmarks = page.getByRole('region', { exact: true, name: 'Saved places' });

  for (let index = 0; index < 6; index++) {
    await expect(rows.nth(index)).toBeInViewport({ ratio: 1 });
  }

  await expect(rows.first()).toHaveText('Page 15 0 obj');
  await expect(bookmarks).toHaveText('Saved places 0');
  await expect(bookmarks).toBeInViewport({ ratio: 1 });
  expect((await bookmarks.boundingBox())!.height).toBeLessThan(45);
  expect(
    await page.getByRole('complementary', { name: 'Structure explorer' }).evaluate((pane) => {
      return pane.scrollHeight - pane.clientHeight;
    })
  ).toBe(0);
});

for (const width of [1440, 390]) {
  test(`opens a page by its number from the Pages summary at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ height: 900, width });
    await openListedPages(page, 60);

    // On a phone the list stays in view, and the summary is in the Inspector.
    await expect(pageTree(page).getByRole('button', { name: /^Page 1 / })).toBeInViewport({ ratio: 1 });

    if (width === 390) {
      await phonePane(page, 'Inspector').click();
    }

    const summary = page.getByRole('region', { exact: true, name: 'Pages summary' });
    const field = summary.getByRole('textbox', { exact: true, name: 'Go to page' });
    const inspector = page.getByRole('region', { name: 'Object inspector' });

    await expect(summary.getByRole('heading', { level: 1 })).toHaveText('Pages');
    await expect(summary).toContainText('60 pages');
    await field.fill('page two');
    await field.press('Enter');
    await expect(summary.getByRole('alert')).toHaveText('Type a page number from 1 to 60.');
    await expect(field).toBeFocused();
    await expect(field).toHaveAttribute('aria-invalid', 'true');

    await field.fill('42');
    await expect(summary.getByRole('alert')).toHaveCount(0);
    await field.press('Enter');
    await expect(inspector).toContainText('Page 42 of 60.');
    // As with any object opened from the keyboard.
    await expect(page.locator('[data-inspector-title]')).toBeFocused();

    if (width === 390) {
      await phonePane(page, 'Explorer').click();
    }

    const row = pageTree(page).locator('[aria-current="true"]');

    await expect(row).toHaveText('Page 4246 0 obj');
    await expect(row).toBeInViewport({ ratio: 1 });

    await page.getByRole('button', { exact: true, name: 'Back' }).click();
    await expect(summary).toBeVisible();
    await field.fill('999');
    await summary.getByRole('button', { exact: true, name: 'Open page' }).click();
    await expect(inspector).toContainText('Page 60 of 60.');
    await chooseSection(page, /^Pages/);

    if (width === 1440) {
      await expect(summary).toBeVisible();
    }
  });

  test(`filters the explorer's objects by type from the All objects summary at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ height: 900, width });
    await openListedPages(page, 60);
    await chooseSection(page, /^All objects/);
    const showPane = async (name: string) => {
      if (width === 390) {
        await phonePane(page, name).click();
      }
    };

    const explorer = page.getByRole('complementary', { exact: true, name: 'Structure explorer' });
    const summary = page.getByRole('region', { exact: true, name: 'Objects summary' });
    const types = summary.getByRole('list', { exact: true, name: 'Object types' }).getByRole('button');

    // The list was scrolled past the end of the one the type leaves.
    await objectList(page).evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });

    await showPane('Inspector');
    await expect(summary).toContainText('Indirect objects64');
    await expect(summary).toContainText('Streams1');
    await expect(types).toHaveText(['All types 64', 'Page 60', 'Catalog 1', 'Font 1', 'Pages 1', 'Stream 1']);
    await expect(types.first()).toHaveAttribute('aria-pressed', 'true');
    await types.filter({ hasText: 'Font' }).click();
    await expect(types.filter({ hasText: 'Font' })).toHaveAttribute('aria-pressed', 'true');
    await expect(summary.getByRole('status')).toHaveText('The explorer lists 1 of 64 objects, of type Font.');

    if (width === 390) {
      const show = summary.getByRole('button', { exact: true, name: 'Show the list' });

      await show.click();
      await expect(objectRow(page, 4)).toBeFocused();
      await phonePane(page, 'Inspector').click();
      await show.focus();
      await page.keyboard.press('Enter');
      await expect(objectRow(page, 4)).toBeFocused();
    } else {
      await expect(summary.getByRole('button', { exact: true, name: 'Show the list' })).toHaveCount(0);
    }

    await expect(objectList(page).getByRole('button')).toHaveText(['HelveticaFont · 4 0 obj']);
    await expect(objectRow(page, 4)).toBeInViewport({ ratio: 1 });
    await expect(explorer.getByText(/^INDIRECT OBJECTS/)).toHaveText('INDIRECT OBJECTSFont · 1 of 64');

    // Opening an object keeps the filter, which only All objects uses.
    await objectRow(page, 4).click();
    await expect(documentInspection(page).getByRole('heading', { level: 1 })).toContainText('4 0 obj');
    await page.getByRole('button', { exact: true, name: 'Back' }).click();
    await expect(types.filter({ hasText: 'Font' })).toHaveAttribute('aria-pressed', 'true');
    await chooseSection(page, /^File structure/);
    await showPane('Explorer');
    await expect(explorer.getByText(/^INDIRECT OBJECTS/)).toHaveText('INDIRECT OBJECTS64');
    await chooseSection(page, /^All objects/);
    await expect(explorer.getByText(/^INDIRECT OBJECTS/)).toHaveText('INDIRECT OBJECTSFont · 1 of 64');

    // Another file starts without it.
    await showPane('Inspector');
    await page.getByLabel('Open local PDF').setInputFiles(samplePath('resources.pdf'));
    await expect(page.getByRole('contentinfo')).toContainText('10 objects indexed');
    await chooseSection(page, /^All objects/);
    await expect(explorer.getByText(/^INDIRECT OBJECTS/)).toHaveText('INDIRECT OBJECTS10');
  });
}

/** The row of a page in the explorer's list, whether or not it opens an object. */
const pageRow = (page: Page, number: number) => {
  return pageTree(page).locator(`[data-tree-row="page-${number - 1}"] > div`);
};

/** The label of a page's row, which the arrow keys move focus to. */
const pageLabel = (page: Page, number: number) => {
  return pageRow(page, number).locator('[data-tree-label]');
};

const scrollPageTree = async (page: Page, top: number) => {
  await pageTree(page).evaluate((element, position) => {
    element.scrollTop = position;
  }, top);

  await waitFrames(page);
};

const tabToPageTree = async (page: Page) => {
  await page
    .getByRole('navigation', { name: 'Document sections' })
    .getByRole('button', { name: /^Actions/ })
    .focus();
  await tabToNextControl(page);
};

test('marks and scrolls to a page far down the list, however it is opened', async ({ page }) => {
  await openListedPages(page, 420, { linked: 400 });
  const row = pageRow(page, 400);
  const inspector = page.getByRole('region', { name: 'Object inspector' });
  const back = page.getByRole('button', { exact: true, name: 'Back' });
  const expectShown = async (how: string) => {
    await expect(inspector, how).toContainText('Page 400 of 420.');
    await expect(pageLabel(page, 400), how).toHaveAttribute('aria-current', 'true');
    await expect(pageTree(page).locator('[aria-current]'), how).toHaveCount(1);
    await expect(row, how).toBeInViewport({ ratio: 1 });
  };

  await pageLabel(page, 1).click();
  await inspector.getByRole('button', { exact: true, name: '404 0 R' }).first().click();
  await expectShown('a link');
  await page.getByRole('button', { exact: true, name: 'Save place' }).click();

  await scrollPageTree(page, 0);
  await expect(row).not.toBeInViewport();
  await page
    .getByRole('region', { exact: true, name: 'Saved places' })
    .getByRole('button', { name: /^Page 400/ })
    .first()
    .click();
  await expectShown('a saved place on the open page');

  await back.click();
  await expect(inspector).toContainText('Page 1 of 420.');
  await expect(pageRow(page, 1)).toBeInViewport({ ratio: 1 });
  await page.getByRole('button', { exact: true, name: 'Forward' }).click();
  await expectShown('Forward');

  await chooseSection(page, /^Pages/);
  await scrollPageTree(page, 0);
  await back.click();
  await expectShown('Back');

  // The list is taken away and comes back.
  await chooseSection(page, /^Overview/);
  await back.click();
  await expectShown('Back from another section');

  await chooseSection(page, /^Pages/);
  await scrollPageTree(page, 0);
  await page.getByRole('textbox', { exact: true, name: 'Go to page' }).fill('400');
  await page.getByRole('button', { exact: true, name: 'Open page' }).click();
  await expectShown('its number');
});

test("shows a previewed page in the explorer's list", async ({ page }) => {
  test.setTimeout(90000);
  await cacheEngineAssets(page);
  await openListedPages(page, 420);
  await page.getByRole('button', { exact: true, name: 'Preview' }).click();
  await previewPageField(page).fill('300', { timeout: 60000 });
  await previewPageField(page).press('Enter');
  await page.getByRole('button', { exact: true, name: 'Inspect page 300' }).click();
  await expect(pageLabel(page, 300)).toHaveAttribute('aria-current', 'true');
  await expect(pageRow(page, 300)).toBeInViewport({ ratio: 1 });
});

test('leaves the page list where it is when a page is opened or expanded in it', async ({ page }) => {
  await openListedPages(page, 420);
  // The first row in view is cut off.
  await scrollPageTree(page, 6010);
  const position = () => {
    return pageTree(page).evaluate((element) => {
      return element.scrollTop;
    });
  };

  const cut = pageLabel(page, 201);

  await expect(cut).toBeInViewport();

  await cut.evaluate((element: HTMLElement) => {
    element.click();
  });

  await expect(cut).toHaveAttribute('aria-current', 'true');
  await waitFrames(page);
  expect(await position()).toBe(6010);
  await pageRow(page, 203)
    .getByRole('button', { name: /^Expand/ })
    .click();
  await expect(pageTree(page).locator('[data-tree-row="page-202/0"]')).toBeInViewport();
  expect(await position()).toBe(6010);
});

for (const width of [1440, 768, 390]) {
  test.describe(`the explorer's page list at ${width}px`, () => {
    test.use({ viewport: { height: 900, width } });

    test('scrolls through 5,000 pages, and draws only some of them', async ({ page }) => {
      await openListedPages(page, 5000);
      const rows = pageTree(page).locator(':scope > ul > li');

      await expect(rows).toHaveCount(50);

      for (const share of [0.5, 0.21, 1]) {
        await pageTree(page).evaluate((element, part) => {
          element.scrollTop = (element.scrollHeight - element.clientHeight) * part;
        }, share);

        const middle = Math.round(5000 * share);

        await expect(pageRow(page, Math.min(5000, middle)), String(share)).toBeInViewport();
        expect(await rows.count(), String(share)).toBeLessThanOrEqual(250);
      }

      await expect(pageRow(page, 5000)).toBeInViewport({ ratio: 1 });
      await expect(rows.last()).toHaveAttribute('aria-posinset', '5000');
      await expect(rows.last()).toHaveAttribute('aria-setsize', '5000');
      // The browser's Find in page still reaches these.
      await expect(pageRow(page, 1)).toBeAttached();
      await expect(pageRow(page, 50)).toBeAttached();
    });

    test('is passed with Tab in two presses, and moves with the keys', async ({ page }) => {
      await openListedPages(page, 420);
      await tabToPageTree(page);
      await expect(pageRow(page, 1).getByRole('button', { name: /^Expand/ })).toBeFocused();
      await tabToNextControl(page);
      await expect(pageLabel(page, 1)).toBeFocused();
      await tabToNextControl(page);
      await expect(page.locator('nav[aria-label="Page relationships"] :focus, body:focus')).toHaveCount(0);
      await pressTab(page, 'Shift+Tab');
      await expect(pageLabel(page, 1)).toBeFocused();

      for (const [key, number] of [
        ['End', 420],
        ['ArrowDown', 420],
        ['ArrowUp', 419],
        ['Home', 1],
        ['ArrowUp', 1],
        ['ArrowDown', 2],
      ] as const) {
        await page.keyboard.press(key);
        await expect(pageLabel(page, number), key).toBeFocused();
        await expect(pageRow(page, number), key).toBeInViewport({ ratio: 1 });
      }

      const focused = pageTree(page).locator(':focus');

      await page.keyboard.press('PageDown');
      await page.keyboard.press('PageDown');
      await expect(pageLabel(page, 2)).not.toBeFocused();
      await expect(focused).toBeInViewport({ ratio: 1 });
      await page.keyboard.press('PageUp');
      await page.keyboard.press('PageUp');
      await expect(pageLabel(page, 2)).toBeFocused();
      await expect(pageTree(page).locator('[aria-current]')).toHaveCount(0);
      await page.keyboard.press('Enter');
      await expect(page.locator('[data-tree-row="page-1"] > div [data-tree-label]')).toHaveAttribute('aria-current', 'true');
    });

    test('opens and closes branches with the arrow keys', async ({ page }) => {
      await openListedPages(page, 60);
      await tabToPageTree(page);
      const row = (key: string) => {
        return pageTree(page).locator(`[data-tree-row="${key}"] > div`);
      };

      await page.keyboard.press('ArrowRight');
      await expect(row('page-0').getByRole('button', { name: /^Collapse/ })).toBeFocused();
      await page.keyboard.press('ArrowRight');
      await expect(row('page-0/0').locator('[data-tree-label]')).toBeFocused();
      await page.keyboard.press('ArrowDown');
      // Inherited resources are written in the page tree, so this row opens nothing. The keys still reach it.
      await expect(row('page-0/1').locator('[data-tree-label]')).toBeFocused();
      await page.keyboard.press('ArrowDown');
      await expect(pageLabel(page, 2)).toBeFocused();
      await page.keyboard.press('ArrowUp');
      await page.keyboard.press('ArrowLeft');
      await expect(pageLabel(page, 1)).toBeFocused();
      await page.keyboard.press('ArrowLeft');
      await expect(row('page-0/0')).toHaveCount(0);
      await expect(pageLabel(page, 1)).toBeFocused();
    });

    test('keeps focus on a row that is scrolled out of view', async ({ page }) => {
      await openListedPages(page, 1000);
      await tabToPageTree(page);
      await page.keyboard.press('ArrowDown');
      await scrollPageTree(page, 20000);
      await expect(pageRow(page, 2)).not.toBeInViewport();
      await expect(pageLabel(page, 2)).toBeFocused();
      await page.keyboard.press('ArrowDown');
      await expect(pageLabel(page, 3)).toBeFocused();
      await expect(pageRow(page, 3)).toBeInViewport({ ratio: 1 });
    });
  });
}

test('does not jump while the page list scrolls past expanded pages', async ({ page }) => {
  await openListedPages(page, 1000);

  for (const number of [120, 240, 260]) {
    await scrollPageTree(page, (number - 3) * 30);
    await pageRow(page, number)
      .getByRole('button', { name: /^Expand/ })
      .click();
  }

  // The list comes back without the heights it had measured.
  await chooseSection(page, /^Overview/);
  await chooseSection(page, /^Pages/);
  await scrollPageTree(page, 12000);

  const jumps = await pageTree(page).evaluate(async (element) => {
    const list = element.querySelector('ul')!;
    const found: number[] = [];

    for (let step = 0; step < 55; step++) {
      const { top } = element.getBoundingClientRect();
      const row = Array.from(list.children).find((item) => {
        return item.getBoundingClientRect().bottom > top;
      })!;
      const before = row.getBoundingClientRect().top;
      const from = element.scrollTop;

      element.scrollTop -= 200;
      const moved = from - element.scrollTop;

      await new Promise((resolve) => {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            setTimeout(resolve);
          });
        });
      });

      if (row.isConnected && Math.abs(row.getBoundingClientRect().top - before - moved) > 1) {
        found.push(step);
      }
    }

    return found;
  });

  expect(jumps).toEqual([]);
});

for (const [rows, blank, css] of [
  ['rows with a second line', true, ''],
  // Stands in for any height that measuring gets wrong.
  ['rows that take more room than they measure', false, '[data-tree-row]:nth-child(50n) { margin-bottom: 300px }'],
] as const) {
  test(`scrolls the page list in small steps past ${rows}`, async ({ page }) => {
    const pages = Array.from({ length: 500 }, (_, index) => {
      return index + 1;
    });

    await openListedPages(page, 500, { blank: blank ? pages : [] });
    await expect(pageTree(page).getByText('No content, resources, or annotations').first()).toBeVisible({ visible: blank });

    await page.evaluate((rule) => {
      // The deployed style policy blocks an added style element.
      const sheet = new CSSStyleSheet();

      sheet.replaceSync(rule);
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    }, css);

    // Past the two places where a group of pages comes close enough to the view to be drawn, below it and above.
    await pageTree(page).evaluate(async (element) => {
      const nextFrame = () => {
        return new Promise(requestAnimationFrame);
      };

      // The list has its real height once every group has been drawn.
      for (let top = 0; top < element.scrollHeight && element.isConnected; top += 2 * element.clientHeight) {
        element.scrollTop = top;
        await nextFrame();
      }

      // Where the fourth of ten groups starts.
      const start = 0.3 * element.scrollHeight;

      for (const edge of [start - 2 * element.clientHeight, start + element.clientHeight]) {
        for (let offset = -330; offset < 330 && element.isConnected; offset += 5) {
          element.scrollTop = edge + offset;
          await nextFrame();
        }
      }
    });

    // React replaces the explorer with an error when the corrections never end.
    await expect(pageTree(page)).toBeVisible();
    await settledScrollTop(pageTree(page));
  });
}

test('keeps the row a key goes to in view when the pages above turn out taller than expected', async ({ page }) => {
  await openListedPages(page, 300, { blank: [103, 108, 112, 118, 121] });
  const field = page.getByRole('textbox', { exact: true, name: 'Go to page' });

  for (const number of [250, 180]) {
    // The field is in the summary, which an opened page replaces.
    await chooseSection(page, /^Pages/);
    await field.fill(String(number));
    await field.press('Enter');
    await expect(pageLabel(page, number)).toBeInViewport({ ratio: 1 });
  }

  await tabToPageTree(page);
  await tabToNextControl(page);
  await expect(pageLabel(page, 180)).toBeFocused();

  for (const key of [...Array<string>(4).fill('PageUp'), ...Array<string>(30).fill('ArrowUp')]) {
    await page.keyboard.press(key);
    await waitFrames(page);

    expect(
      await pageTree(page).evaluate((element) => {
        const view = element.getBoundingClientRect();
        const row = document.activeElement!.closest('[data-tree-row] > div')!.getBoundingClientRect();

        return row.top >= view.top - 1 && row.bottom <= view.bottom + 1;
      }),
      key
    ).toBe(true);
  }
});

test('keeps the last page in view when the pages above it turn out shorter than expected', async ({ page }) => {
  // The second lines among the first pages raise the height expected of every other page.
  await openListedPages(page, 430, { blank: [2, 4, 6, 8, 10, 12, 14, 16, 18, 20] });
  await tabToPageTree(page);
  await page.keyboard.press('End');
  await expect(pageLabel(page, 430)).toBeFocused();
  await settledScrollTop(pageTree(page));
  await expect(pageLabel(page, 430)).toBeInViewport({ ratio: 1 });

  // The list comes back without the heights it had measured.
  await chooseSection(page, /^Overview/);
  await chooseSection(page, /^Pages/);
  await page.getByRole('textbox', { exact: true, name: 'Go to page' }).fill('430');
  await page.getByRole('button', { exact: true, name: 'Open page' }).click();
  await expect(pageLabel(page, 430)).toHaveAttribute('aria-current', 'true');
  await settledScrollTop(pageTree(page));
  await expect(pageLabel(page, 430)).toBeInViewport({ ratio: 1 });
});

test('scrolls back to the focused row for a key that keeps focus there', async ({ page }) => {
  await openListedPages(page, 420);
  await tabToPageTree(page);
  await tabToNextControl(page);

  for (const key of ['ArrowLeft', 'ArrowRight', 'ArrowLeft']) {
    await scrollPageTree(page, 200 * 30);
    await expect(pageLabel(page, 1)).not.toBeInViewport();
    await page.keyboard.press(key);
    await expect(pageLabel(page, 1)).toBeInViewport({ ratio: 1 });
    await expect(pageLabel(page, 1)).toBeFocused();
  }

  await page.keyboard.press('End');
  await scrollPageTree(page, 200 * 30);
  await expect(pageLabel(page, 420)).not.toBeInViewport();
  await page.keyboard.press('PageDown');
  await expect(pageLabel(page, 420)).toBeInViewport({ ratio: 1 });
  await expect(pageLabel(page, 420)).toBeFocused();
});

test('goes on from the last row of an expanded last page when End is pressed twice', async ({ page }) => {
  await openListedPages(page, 60);
  await tabToPageTree(page);
  const branch = (index: number) => {
    return pageTree(page).locator(`[data-tree-row="page-59/${index}"] > div [data-tree-label]`);
  };

  await page.keyboard.press('End');
  await page.keyboard.press('ArrowRight');
  await expect(branch(1)).toBeVisible();
  await page.keyboard.press('End');
  await expect(branch(1)).toBeFocused();
  await page.keyboard.press('End');
  await expect(branch(1)).toBeFocused();
  await expect(branch(1)).toHaveAttribute('tabindex', '0');
  await page.keyboard.press('ArrowUp');
  await expect(branch(0)).toBeFocused();
});

test('goes on from a row whose expand button was clicked', async ({ page }) => {
  await openListedPages(page, 420);
  await scrollPageTree(page, 300 * 30);
  // Once the list rests, so that the row in view first isn't where the keys start anyway.
  await expect(pageLabel(page, 301)).toHaveAttribute('tabindex', '0');
  // Safari gives a click on a button to the scroll area it is in. Playwright's WebKit focuses the button.
  await pageTree(page).focus();
  await pressWithoutFocus(pageRow(page, 304).getByRole('button', { name: /^Expand/ }));
  await page.keyboard.press('ArrowDown');
  await expect(pageTree(page).locator('[data-tree-row="page-303/0"] > div [data-tree-label]')).toBeFocused();
});

test('shows the new entries where "Show more" was when it was the first row in view', async ({ page }) => {
  await openListedPages(page, 60, { links: 150 });
  await pageRow(page, 1)
    .getByRole('button', { name: /^Expand/ })
    .click();
  const links = pageTree(page)
    .locator('[data-tree-row^="page-0/"]')
    .filter({ hasText: /^Annotations/ });
  const key = (await links.getAttribute('data-tree-row'))!;

  await links.getByRole('button', { name: /^Expand/ }).click();

  await pageTree(page).evaluate((element, name) => {
    element.scrollTop +=
      element.querySelector(`[data-tree-row="${name}"]`)!.getBoundingClientRect().top - element.getBoundingClientRect().top;
  }, `${key}/more`);

  await waitFrames(page);
  await pageTree(page)
    .getByRole('button', { name: /^Show 50 more/ })
    .click();
  await expect(pageTree(page).locator(`[data-tree-row="${key}/99"]`)).toBeAttached();
  await settledScrollTop(pageTree(page));
  await expect(pageTree(page).locator(`[data-tree-row="${key}/50"] [data-tree-label]`)).toBeInViewport({ ratio: 1 });
});

test('scrolls the page list with the keys after a click beside its rows', async ({ page }) => {
  await openListedPages(page, 1000);
  await page.getByRole('textbox', { exact: true, name: 'Go to page' }).fill('5');
  await page.getByRole('button', { exact: true, name: 'Open page' }).click();
  await expect(pageLabel(page, 5)).toHaveAttribute('aria-current', 'true');
  await scrollPageTree(page, 700 * 30);
  // The padding beside the rows.
  await pageTree(page).click({ position: { x: 3, y: 60 } });
  await expect(pageTree(page)).toBeFocused();
  await page.keyboard.press('PageDown');
  await expect
    .poll(() => {
      return pageTree(page).evaluate((element) => {
        return element.scrollTop;
      });
    })
    .toBeGreaterThan(700 * 30 + 60);
});

test('goes on from the first new entry when "Show more" was clicked, and with Tab from the row after the button', async ({ page }) => {
  await openListedPages(page, 60, { links: 150 });
  const row = (key: string) => {
    return pageTree(page).locator(`[data-tree-row="${key}"]`);
  };

  await pageRow(page, 1)
    .getByRole('button', { name: /^Expand/ })
    .click();
  const links = pageTree(page)
    .locator('[data-tree-row^="page-0/"]')
    .filter({ hasText: /^Annotations/ });
  const key = (await links.getAttribute('data-tree-row'))!;

  await links.getByRole('button', { name: /^Expand/ }).click();
  const more = row(`${key}/more`).getByRole('button', { name: /^Show 50 more/ });

  await more.scrollIntoViewIfNeeded();
  await waitFrames(page);
  // As Safari does, which gives a click on a button to the scroll area it is in.
  await pageTree(page).focus();
  await pressWithoutFocus(more);
  await expect(row(`${key}/99`)).toBeAttached();
  await page.keyboard.press('ArrowDown');
  await expect(row(`${key}/51`).locator('[data-tree-label]')).toBeFocused();
  await expect(row(`${key}/51`)).toBeInViewport({ ratio: 1 });

  // The button goes away once it is used, so Tab can't be left with it.
  await chooseSection(page, /^Overview/);
  await chooseSection(page, /^Pages/);

  await pageTree(page).evaluate((element, name) => {
    element.scrollTop +=
      element.querySelector(`[data-tree-row="${name}"]`)!.getBoundingClientRect().top - element.getBoundingClientRect().top;
  }, `${key}/more`);

  await expect
    .poll(() => {
      return pageTree(page).evaluate((element, name) => {
        const labels = Array.from(element.querySelectorAll<HTMLElement>('[data-tree-label]'));
        const button = labels.findIndex((label) => {
          return label.closest(`[data-tree-row="${name}"]`);
        });

        return [labels[button].tabIndex, labels[button + 1].tabIndex];
      }, `${key}/more`);
    })
    .toEqual([-1, 0]);
});

test('goes to the first branch in view with Tab when the line of its page is out of view', async ({ page }) => {
  await openListedPages(page, 60);
  await pageRow(page, 3)
    .getByRole('button', { name: /^Expand/ })
    .click();
  // The list starts again without a row that had focus.
  await chooseSection(page, /^Overview/);
  await chooseSection(page, /^Pages/);
  await scrollPageTree(page, 3 * 30);
  const branch = pageTree(page).locator('[data-tree-row="page-2/0"] > div [data-tree-label]');

  await expect(branch).toHaveAttribute('tabindex', '0');
  await tabToPageTree(page);
  await expect(pageTree(page).locator('[data-tree-row="page-2/0"] > div :focus')).toBeInViewport({ ratio: 1 });
});

test('keeps the page at the top of the list when the pane narrows between a scroll and its event', async ({ page }) => {
  await openListedPages(page, 1000);
  await scrollPageTree(page, 700 * 30);

  const top = await pageTree(page).evaluate(async (element) => {
    element.style.width = '110px';
    element.dispatchEvent(new Event('scroll'));

    await new Promise((resolve) => {
      requestAnimationFrame(() => {
        requestAnimationFrame(resolve);
      });
    });

    const { top } = element.getBoundingClientRect();

    return Array.from(element.querySelectorAll(':scope > ul > li'))
      .find((row) => {
        return row.getBoundingClientRect().bottom > top + 1;
      })
      ?.getAttribute('aria-posinset');
  });

  expect(top).toBe('701');
});

test('keeps the page at the top of the list when the window crosses 900px', async ({ page }) => {
  await page.setViewportSize({ height: 900, width: 1280 });
  await openListedPages(page, 1000);
  // Tab goes to the open page, so its group is drawn and not the one in view.
  await page.getByRole('textbox', { exact: true, name: 'Go to page' }).fill('5');
  await page.getByRole('button', { exact: true, name: 'Open page' }).click();
  await expect(pageLabel(page, 5)).toHaveAttribute('aria-current', 'true');
  await scrollPageTree(page, 700 * 30);

  for (const width of [800, 1280]) {
    await page.setViewportSize({ height: 900, width });

    if (width === 800) {
      await phonePane(page, 'Explorer').click();
    }

    await expect
      .poll(() => {
        return pageTree(page).evaluate((element) => {
          const { top } = element.getBoundingClientRect();

          return Array.from(element.querySelectorAll(':scope > ul > li'))
            .find((row) => {
              return row.getBoundingClientRect().bottom > top + 1;
            })
            ?.getAttribute('aria-posinset');
        });
      }, String(width))
      .toBe('701');
  }
});

test('goes to the first page in view with Tab, or to the open one', async ({ page }) => {
  await openListedPages(page, 420);
  await scrollPageTree(page, 100 * 30);
  // Once the list rests.
  await expect(pageLabel(page, 101)).toHaveAttribute('tabindex', '0');
  await tabToPageTree(page);
  await expect(pageRow(page, 101).getByRole('button', { name: /^Expand/ })).toBeFocused();

  await page.getByRole('textbox', { exact: true, name: 'Go to page' }).fill('300');
  await page.getByRole('button', { exact: true, name: 'Open page' }).click();
  await expect(pageLabel(page, 300)).toHaveAttribute('aria-current', 'true');
  await tabToPageTree(page);
  await tabToNextControl(page);
  await expect(pageLabel(page, 300)).toBeFocused();
});

test('keeps focus when assistive technology collapses the branch it is in, or replaces the page list', async ({ page }) => {
  await openListedPages(page, 60);
  await tabToPageTree(page);
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(pageTree(page).locator('[data-tree-row="page-0/0"] [data-tree-label]')).toBeFocused();
  await pressWithoutFocus(pageRow(page, 1).getByRole('button', { name: /^Collapse/ }));
  await expect(pageLabel(page, 1)).toBeFocused();
  await pressWithoutFocus(page.getByRole('navigation', { name: 'Document sections' }).getByRole('button', { name: /^All objects/ }));
  await expect(objectRow(page, 1)).toBeFocused();
});

test('moves focus from a page row to the toolbar when another PDF opens', async ({ page }) => {
  await openListedPages(page, 420);
  await tabToPageTree(page);
  await page.keyboard.press('End');
  await expect(pageLabel(page, 420)).toBeFocused();
  await openFromKeyboard(page, samplePath('resources.pdf'));
  await expect(page.getByRole('contentinfo')).toContainText('10 objects indexed');
  await expect(documentToolbar(page)).toBeFocused();
});

test('starts the page list from the top after leaving Pages, not at a page opened by its number before', async ({ page }) => {
  await openListedPages(page, 60);
  const field = page.getByRole('textbox', { exact: true, name: 'Go to page' });
  const row = (number: number) => {
    return pageTree(page).getByRole('button', { exact: true, name: `Page ${number} ${number + 4} 0 obj` });
  };

  await field.fill('42');
  await field.press('Enter');
  await expect(row(42)).toBeInViewport({ ratio: 1 });
  await chooseSection(page, /^File structure/);
  await expect(pageTree(page)).toHaveCount(0);
  await chooseSection(page, /^Pages/);
  await expect(row(1)).toBeInViewport({ ratio: 1 });
  await expect(row(42)).not.toBeInViewport();
});

for (const width of [1440, 390]) {
  test(`shows the whole type and count above a filtered list of 25,000 objects in the narrowest explorer at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ height: 900, width });
    await page.getByLabel('Open local PDF').setInputFiles({
      buffer: Buffer.from(
        classicPdf([
          [1, '<< /Type /Catalog /Pages 2 0 R >>'],
          [2, '<< /Type /Pages /Kids [] /Count 0 >>'],
          ...Array.from({ length: 24998 }, (_, index) => {
            return [index + 3, `<< /Type /${index % 2 ? 'FontDescriptor' : 'ExtGState'} >>`];
          }),
        ]).bytes
      ),
      mimeType: 'application/pdf',
      name: 'many-objects.pdf',
    });
    await expect(page.getByRole('contentinfo')).toContainText('25,000 objects indexed');
    await chooseSection(page, /^All objects/);
    const explorer = page.getByRole('complementary', { exact: true, name: 'Structure explorer' });

    if (width === 1440) {
      await page.locator('[data-workspace="desktop"]').getByRole('separator').first().focus();
      await page.keyboard.press('Home');
      await expect
        .poll(async () => {
          return Math.round((await explorer.boundingBox())!.width);
        })
        .toBe(180);
    } else {
      await phonePane(page, 'Inspector').click();
    }

    await page
      .getByRole('list', { exact: true, name: 'Object types' })
      .getByRole('button', { name: /^FontDescriptor/ })
      .click();

    if (width === 390) {
      await phonePane(page, 'Explorer').click();
    }

    const heading = explorer.getByText(/^INDIRECT OBJECTS/);

    await expect(heading).toHaveText('INDIRECT OBJECTSFontDescriptor · 12,499 of 25,000');
    const { type, wide } = await heading.evaluate((element) => {
      const name = element.querySelector('bdi')!;

      return { type: name.scrollWidth - name.clientWidth, wide: element.scrollWidth - element.clientWidth };
    });

    expect(type).toBe(0);
    expect(wide).toBe(0);
  });
}

test('names a page listed twice by the number it is open under', async ({ page }) => {
  const { bytes } = classicPdf([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R 4 0 R 3 0 R] /Count 3 >>'],
    [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Marker 1 >>'],
    [4, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>'],
  ]);

  await page.getByLabel('Open local PDF').setInputFiles({ buffer: Buffer.from(bytes), mimeType: 'application/pdf', name: 'twice.pdf' });
  await chooseSection(page, /^All objects/);
  const inspector = documentInspection(page);
  const row = objectList(page).getByRole('button', { name: /\b3 0 obj/ });

  await expect(row).toHaveAccessibleName('Page 1 3 0 obj');
  await objectRow(page, 2).click();
  await inspector.locator('[data-relationship-links]').first().getByRole('button', { name: /\[2\]/ }).click();
  await expect(inspector).toContainText('Page 3 of 3.');
  await expect(row).toHaveAccessibleName('Page 3 3 0 obj');

  // Once another object is open, the row opens the page under its first number.
  await inspector.locator('[data-relationship-links]').first().getByRole('button', { name: /2 0 R/ }).click();
  await expect(inspector.getByRole('heading', { level: 1 })).toContainText('2 0 obj');
  await expect(row).toHaveAccessibleName('Page 1 3 0 obj');
  await row.click();
  await expect(inspector).toContainText('Page 1 of 3.');

  // A result opens the page under the number it shows, even while the page is open under another.
  await objectRow(page, 2).click();
  await inspector.locator('[data-relationship-links]').first().getByRole('button', { name: /\[2\]/ }).click();
  await expect(inspector).toContainText('Page 3 of 3.');
  await page.getByRole('textbox', { name: 'Search document' }).fill('3 0');
  await page.getByRole('button', { exact: true, name: 'Run search' }).click();
  await expect(page.locator('[data-search-result]').first()).toHaveAccessibleName('Page 1 3 0 obj');
  await expect(inspector).toContainText('Page 1 of 3.');
});

test('starts the rows of an expanded page with what each object is', async ({ page }) => {
  const long = 'LongFontName'.repeat(50);
  const { bytes } = classicPdf([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [
      3,
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Annots [1006 0 R]
        /Resources << /Font << /F1 1001 0 R /#d7#90#d7#91 1002 0 R /F#e2#80#ae3 1003 0 R /F4 1004 0 R /Font 1001 0 R >> /XObject << /Im1 1005 0 R >> >> >>`,
    ],
    [1001, '<< /Type /Font /Subtype /TrueType /BaseFont /Georgia >>'],
    [1002, `<< /Type /Font /Subtype /TrueType /BaseFont /${long} >>`],
    // Hebrew letters, which would otherwise move the digits after them.
    [1003, '<< /Type /Font /Subtype /TrueType /BaseFont /#d7#90#d7#91#d7#92 >>'],
    [1004, '<< /Type /Font /Subtype /Type3 >>'],
    [1005, imageObject('/Width 1200 /Height 800', 'abcdef')],
    [1006, '<< /Type /Annot /Subtype /Link /Rect [0 0 1 1] /P 3 0 R >>'],
  ]);

  await page.getByLabel('Open local PDF').setInputFiles({ buffer: Buffer.from(bytes), mimeType: 'application/pdf', name: 'page.pdf' });
  await expect(page.getByRole('contentinfo')).toContainText('9 objects indexed');
  await chooseSection(page, /^Pages/);
  const tree = page.getByRole('navigation', { name: 'Page relationships' });

  for (const name of [
    'Expand Page 1 3 0',
    'Expand Annotations · /Annots',
    'Expand Annot · Link [0] 1006 0',
    'Expand Resources · /Resources',
    'Expand Fonts · /Font',
    'Expand Images & forms · /XObject',
  ]) {
    await tree.getByRole('button', { exact: true, name }).click();
  }

  await expect(tree.getByRole('button', { exact: true, name: 'Expand Georgia /F1 1001 0' })).toBeVisible();
  await expect(tree.getByRole('listitem').filter({ hasText: 'Georgia' }).last()).toContainText('Font · TrueType');
  await page.locator('[data-workspace="desktop"]').getByRole('separator').first().focus();
  await page.keyboard.press('Home');
  await expect
    .poll(async () => {
      return Math.round((await tree.boundingBox())!.width);
    })
    .toBe(180);

  for (const name of [
    'Page 1 /P 3 0 obj',
    'Georgia /F1 1001 0 obj',
    `${long.slice(0, 200)}… /אב 1002 0 obj`,
    'אבג /F⟨U+202E⟩3 1003 0 obj',
    'Unnamed font /F4 1004 0 obj',
    'Georgia /Font 1001 0 obj',
    '1200 × 800 image /Im1 1005 0 obj',
  ]) {
    const row = tree.getByRole('button', { exact: true, name });
    const number = (await row.locator('code').boundingBox())!;
    const box = (await row.boundingBox())!;

    // The number is whole, on one line and inside its row.
    expect(number.height).toBeLessThan(20);
    expect(number.x + number.width).toBeLessThanOrEqual(box.x + box.width + 0.5);
    expect(number.y + number.height).toBeLessThanOrEqual(box.y + box.height + 0.5);
  }

  await tree.getByRole('button', { exact: true, name: 'Page 1 3 0 obj' }).click();
  await expect(page.locator('[data-slot="pdf-value"]').filter({ hasText: /^\/Im11005 0 R · 1200 × 800 image/ })).toBeVisible();
  await tree.getByRole('button', { exact: true, name: 'Georgia /F1 1001 0 obj' }).click();
  await expect(page.getByRole('heading', { name: /1001 0\s+obj/ })).toBeVisible();
});

test('shows the whole object number in the deepest rows of a narrow page tree', async ({ page }) => {
  const { bytes } = classicPdf([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 9 9] /Resources << /XObject << /Fm1 4 0 R >> >> >>'],
    [
      4,
      '<< /Type /XObject /Subtype /Form /BBox [0 0 9 9] /Length 1 /Resources << /Font << /F1 13 0 R /F2 8388607 65535 R >> >> >>\nstream\nq\nendstream',
    ],
    [13, '<< /Type /Font /Subtype /TrueType /BaseFont /Helvetica >>'],
  ]);

  await page.getByLabel('Open local PDF').setInputFiles({ buffer: Buffer.from(bytes), mimeType: 'application/pdf', name: 'form.pdf' });
  await expect(page.getByRole('contentinfo')).toContainText('5 objects indexed');
  await chooseSection(page, /^Pages/);
  const tree = page.getByRole('navigation', { name: 'Page relationships' });

  for (const name of [
    'Expand Page 1 3 0',
    'Expand Resources · /Resources',
    'Expand Images & forms · /XObject',
    'Expand Form /Fm1 4 0',
    'Expand Resources · /Resources',
    'Expand Fonts · /Font',
  ]) {
    await tree.getByRole('button', { exact: true, name }).click();
  }

  const number = tree.getByRole('button', { exact: true, name: 'Helvetica /F1 13 0 obj' }).locator('code');

  // It keeps to one line where it fits.
  expect((await number.boundingBox())!.height).toBeLessThan(20);
  await page.locator('[data-workspace="desktop"]').getByRole('separator').first().focus();
  await page.keyboard.press('Home');
  await expect
    .poll(async () => {
      return Math.round((await tree.boundingBox())!.width);
    })
    .toBe(180);
  await expect(number).toHaveText('13 0 obj');

  const { cutOff, sideways } = await tree.evaluate((nav) => {
    const edge = nav.getBoundingClientRect().left + nav.clientWidth;

    return {
      cutOff: [...nav.querySelectorAll('code')].filter((code) => {
        return code.getBoundingClientRect().right > edge || code.scrollWidth > code.clientWidth;
      }).length,
      sideways: nav.scrollWidth - nav.clientWidth,
    };
  });

  expect({ cutOff, sideways }).toEqual({ cutOff: 0, sideways: 0 });
});

test('finds an object by the name its row shows', async ({ page }) => {
  await upload(page, 'resources.pdf');
  await page.getByRole('textbox', { name: 'Search document' }).fill('helvetica');
  await page.getByRole('button', { exact: true, name: 'Run search' }).click();
  await expect(page.locator('[data-search-result]')).toHaveText(['HelveticaFont · Type1 · 5 0 obj']);
  await page.locator('[data-search-result]').click();
  await expect(page.getByRole('heading', { name: /5 0\s+obj/ })).toBeVisible();
});

test('names what each object is before its number, whatever the name holds', async ({ page }) => {
  const long = 'LongFontName'.repeat(50);
  const { bytes } = classicPdf([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [
      3,
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /Font << /F1 1004 0 R /F2 1005 0 R /F3 1006 0 R /F4 1007 0 R >> >> >>',
    ],
    [1004, '<< /Type /Font /Subtype /TrueType /BaseFont /Georgia >>'],
    [1005, `<< /Type /Font /Subtype /TrueType /BaseFont /${long} >>`],
    [1006, '<< /Type /Font /Subtype /Type3 >>'],
    // Hebrew letters, which would otherwise move the digits after them.
    [1007, '<< /Type /Font /Subtype /TrueType /BaseFont /#d7#90#d7#91#d7#92 >>'],
    [1008, '<< /Type /Font /Subtype /TrueType /BaseFont /A#e2#80#aeB >>'],
    [1009, imageObject('/Width 1200 /Height 800', 'abcdef')],
    [1010, '<< /Type /Annot /Subtype /Link /Rect [0 0 1 1] >>'],
    [1011, '<< /Type /Filespec /F (quarterly_financial_statement_for_review.pdf) /EF << /F 1012 0 R >> >>'],
    [1012, '<< /Type /EmbeddedFile /Length 1 >>\nstream\nx\nendstream'],
  ]);

  await page.getByLabel('Open local PDF').setInputFiles({ buffer: Buffer.from(bytes), mimeType: 'application/pdf', name: 'names.pdf' });
  await expect(page.getByRole('contentinfo')).toContainText('12 objects indexed');
  await chooseSection(page, /^All objects/);
  const rows = objectList(page).getByRole('button');

  await page.locator('[data-workspace="desktop"]').getByRole('separator').first().focus();

  // The widest pane, then the narrowest, which is 180px.
  for (const [key, least, most] of [
    ['End', 400, 600],
    ['Home', 180, 180],
  ] as const) {
    await page.keyboard.press(key);
    await expect
      .poll(async () => {
        const width = Math.round((await objectList(page).boundingBox())!.width);

        return width >= least && width <= most;
      })
      .toBe(true);

    for (const [index, name] of [
      'Catalog 1 0 obj',
      'Pages 2 0 obj',
      'Page 1 3 0 obj',
      'Georgia Font · 1004 0 obj',
      `${long.slice(0, 200)}… Font · 1005 0 obj`,
      'Unnamed font 1006 0 obj',
      'אבג Font · 1007 0 obj',
      'A⟨U+202E⟩B Font · 1008 0 obj',
      '1200 × 800 image 1009 0 obj',
      'Annot · Link 1010 0 obj',
      'quarterly_financial_statement_for_review.pdf Attachment · 1011 0 obj',
      'EmbeddedFile 1012 0 obj',
    ].entries()) {
      await expect(rows.nth(index)).toHaveAccessibleName(name);
    }

    // Every number is whole, on one line and inside its row, and they end at the same edge.
    const numbers = await rows.evaluateAll((elements) => {
      return elements.map((element) => {
        const row = element.getBoundingClientRect();
        const number = element.querySelector('code')!;
        const box = number.getBoundingClientRect();

        return {
          inside: box.top >= row.top && box.bottom <= row.bottom && box.left >= row.left && box.right <= row.right,
          oneLine: box.height < 20,
          right: Math.round(box.right),
        };
      });
    });

    for (const { inside, oneLine, right } of numbers) {
      expect({ inside, oneLine, right }).toEqual({ inside: true, oneLine: true, right: numbers[0].right });
    }
  }

  // The number still finds the object, and opens it.
  await page.getByRole('textbox', { name: 'Search document' }).fill('1007 0');
  await page.getByRole('button', { exact: true, name: 'Run search' }).click();
  const results = page.getByRole('region', { exact: true, name: 'Search results' });

  await expect(results.locator('[data-search-result]')).toHaveAccessibleName('אבג Font · TrueType · 1007 0 obj');
  await expect(documentInspection(page).getByRole('heading', { level: 1 })).toContainText('1007 0 obj');
  await page.keyboard.press('Escape');

  // Saved places and references give the name first too.
  await page.getByRole('button', { exact: true, name: 'Save place' }).click();
  await expect(
    page.getByRole('region', { exact: true, name: 'Saved places' }).getByRole('listitem').getByRole('button').first()
  ).toHaveText('אבג · Font · 1007 0 obj');
  await rows.nth(10).click();
  await page.getByRole('button', { exact: true, name: 'Save place' }).click();
  // The filename wraps beside the button that removes the saved place, in the 180px pane.
  expect(
    await page.getByRole('region', { exact: true, name: 'Saved places' }).evaluate((element) => {
      return element.scrollWidth - element.clientWidth;
    })
  ).toBe(0);
  await rows.nth(2).click();
  const links = documentInspection(page).locator('[data-relationship-links]').first();

  await expect(links.getByRole('button', { name: /1004 0 R/ })).toHaveText(/Georgia · Font · 1004 0 R$/);
  await expect(links.getByRole('button', { name: /1006 0 R/ })).toHaveText(/Unnamed font · 1006 0 R$/);
});

test('names form fields and tags in every list, and says what an opened field contains', async ({ page }) => {
  const bytes = onePagePdf('/AcroForm << /Fields [4 0 R] >> /StructTreeRoot 7 0 R', [
    [4, '<< /T (member) /Kids [5 0 R 6 0 R] >>'],
    [5, '<< /Type /Annot /Subtype /Widget /FT /Tx /Parent 4 0 R /T (number) /Ff 1 /V (RRC-20418) /Rect [0 0 9 9] >>'],
    [6, '<< /Type /Annot /Subtype /Widget /FT /Tx /Parent 4 0 R /T (code) /Ff 8192 /V (hunter2) /Rect [0 0 9 9] >>'],
    [7, '<< /Type /StructTreeRoot /K [8 0 R 9 0 R] >>'],
    [8, '<< /Type /StructElem /S /Figure /P 7 0 R /Alt (A cat) >>'],
    [9, '<< /Type /StructElem /S /Figure /P 7 0 R >>'],
  ]);

  await openBytes(page, 'form.pdf', bytes);
  await chooseSection(page, /^All objects/);
  const rows = objectList(page).getByRole('button');

  for (const [index, name] of [
    [3, 'member Field · 4 0 obj'],
    [4, 'member.number Field · 5 0 obj'],
    [7, 'Figure Tag · 8 0 obj'],
    [8, 'Figure, no alternative text Tag · 9 0 obj'],
  ] as const) {
    await expect(rows.nth(index)).toHaveAccessibleName(name);
  }

  const search = page.getByRole('textbox', { name: 'Search document' });
  const results = page.locator('[data-search-result]');

  await search.fill('no alternative');
  await search.press('Enter');
  await expect(results).toHaveText(['Figure, no alternative textStructElem · 9 0 obj']);
  await search.fill('member.number');
  await search.press('Enter');
  await expect(results).toHaveText(['member.numberAnnot · Widget · 5 0 obj']);
  await results.click();
  await page.keyboard.press('Escape');

  const inspection = documentInspection(page);
  const explanation = inspection.locator('[data-object-explanation]');

  await expect(inspection.getByRole('heading', { level: 1 })).toHaveText(/^member\.number\s*5 0 obj$/);
  await expect(explanation).toHaveText(
    'A text field named “member.number”. It contains “RRC-20418”. It is read-only, so readers won’t let people change it.'
  );
  await page.getByRole('button', { exact: true, name: 'Save place' }).click();
  await expect(savedBookmark(page)).toHaveText('member.number · Field · 5 0 obj');

  // What a field contains stays on the opened object.
  expect(await page.title()).not.toContain('RRC');
  expect(page.url()).not.toMatch(/RRC|member/);
  expect(
    await page.evaluate(() => {
      return JSON.stringify([{ ...localStorage }, { ...sessionStorage }, window.history.state]);
    })
  ).not.toMatch(/RRC|member/);

  await inspection.getByRole('button', { name: /4 0 R/ }).last().click();
  await expect(page.getByRole('navigation', { name: 'Exploration trail' }).locator('[aria-current]')).toHaveText(/^member\s*4 0 obj$/);
  await rows.nth(5).click();
  await expect(explanation).toHaveText('A password field named “member.code”. What it contains isn’t repeated here.');
});

test('cuts a long field name at its start in the object list, where the names of its parents are', async ({ page }) => {
  const field = (name: string) => {
    return `<< /Type /Annot /Subtype /Widget /FT /Tx /Parent 4 0 R /T (${name}) /Rect [0 0 9 9] >>`;
  };

  await openBytes(
    page,
    'form.pdf',
    onePagePdf('', [
      [4, '<< /T (topmostSubform[0].Page1[0].AddressTable[0]) /Kids [5 0 R] >>'],
      [5, field('street[0]')],
    ])
  );
  await chooseSection(page, /^All objects/);
  const name = objectList(page).getByRole('button').nth(4).locator('bdi').first();
  const { cut, last, right } = await name.evaluate((element) => {
    const text = element.querySelector('bdi')!.firstChild!;
    const range = document.createRange();

    range.setStart(text, text.textContent!.length - 1);
    range.setEnd(text, text.textContent!.length);
    const { right: end, width } = range.getBoundingClientRect();

    return { cut: element.scrollWidth > element.clientWidth, last: { end, width }, right: element.getBoundingClientRect().right };
  });

  await expect(name).toHaveText('topmostSubform[0].Page1[0].AddressTable[0].street[0]');
  expect(cut).toBe(true);
  // The last character is drawn, at the end of the name's box.
  expect(last.width).toBeGreaterThan(2);
  expect(Math.abs(last.end - right)).toBeLessThan(2);
});

test('keeps the object list where it is when All objects is chosen again for its summary', async ({ page }) => {
  await openListedPages(page, 200);
  await chooseSection(page, /^All objects/);

  await objectList(page).evaluate((element) => {
    element.scrollTop = 5000;
  });

  // 5000 / 42 is the 120th row.
  await objectRow(page, 125).click();
  await expect(documentInspection(page).getByRole('heading', { level: 1 })).toContainText('125 0 obj');
  await chooseSection(page, /^All objects/);
  await expect(page.getByRole('region', { exact: true, name: 'Objects summary' })).toBeVisible();
  await expect(objectRow(page, 125)).toBeInViewport({ ratio: 1 });

  // Another section starts from the top.
  await chooseSection(page, /^File structure/);
  await expect(objectRow(page, 1)).toBeInViewport({ ratio: 1 });
});

test('goes to a page by the number it is listed under, and says when it has no object', async ({ page }) => {
  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(repeatedPagesPdf({ count: 4, kids: '[4 0 R 3 0 R 3 0 R << /Type /Page /Parent 2 0 R >>]' }).bytes),
    mimeType: 'application/pdf',
    name: 'repeated.pdf',
  });
  await expect(page.getByRole('contentinfo')).toContainText('objects indexed');
  await chooseSection(page, /^Pages/);
  const field = page.getByRole('textbox', { exact: true, name: 'Go to page' });

  await field.fill('4');
  await field.press('Enter');
  await expect(page.getByText('This page is written directly in 2 0 obj, so it has no object of its own to open.')).toBeVisible();
  await expect(field).toBeFocused();
  await field.fill('3');
  await field.press('Enter');
  await expect(page.getByRole('region', { name: 'Object inspector' })).toContainText('Page 3 of 4.');
  await expect(pageTree(page).locator('[aria-current="true"]')).toHaveText('Page 33 0 obj');
});

/** Three pages and bookmarks two levels deep: some open a page, and the others open a website, run a script or lead nowhere. */
const bookmarkedPdf = (more = 0): Uint8Array => {
  const page = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] >>';

  return classicPdf([
    [1, '<< /Type /Catalog /Pages 2 0 R /Outlines 6 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R 4 0 R 5 0 R] /Count 3 >>'],
    [3, page],
    [4, page],
    [5, page],
    [6, '<< /First 7 0 R >>'],
    [7, '<< /Title (Chapter) /Dest [3 0 R /Fit] /First 8 0 R /Next 10 0 R >>'],
    [8, '<< /Title (Section) /A << /S /GoTo /D [5 0 R /Fit] >> /Next 9 0 R >>'],
    [9, '<< /Title (Heading only) >>'],
    [10, '<< /Title <FEFF0057006500620020202E0073006900740065> /A << /S /URI /URI (https://example.com/) >> /Next 11 0 R >>'],
    [11, `<< /Title (Script) /A << /S /JavaScript /JS (app.alert\\(1\\)) >> ${more ? '/Next 12 0 R' : ''} >>`],
    ...Array.from({ length: more }, (_, index) => {
      return [12 + index, `<< /Title (Item ${index + 1}) /Dest [4 0 R /Fit] ${index + 1 < more ? `/Next ${13 + index} 0 R` : ''} >>`];
    }),
  ]).bytes;
};

const documentBookmarks = (page: Page) => {
  return page.getByRole('region', { exact: true, name: 'Bookmarks in this PDF' });
};

for (const width of [1440, 390]) {
  test(`opens pages from the PDF's own bookmarks with the keyboard, and nothing else, at ${width}px`, async ({ context, page }) => {
    const requests: string[] = [];

    await page.setViewportSize({ height: 844, width });
    await page.goto('/');
    await openBytes(page, 'bookmarks.pdf', bookmarkedPdf());

    if (width === 390) {
      await phonePane(page, 'Explorer').click();
    }

    await chooseSection(page, /^Pages/);

    if (width === 390) {
      await phonePane(page, 'Inspector').click();
    }

    context.on('request', (request) => {
      requests.push(request.url());
    });

    const bookmarks = documentBookmarks(page);

    await expect(bookmarks.getByRole('heading')).toHaveText('Bookmarks in this PDF 5');
    await expect(bookmarks.getByRole('listitem')).toHaveCount(3);
    // Only one that opens a page is a button. The others say what they are.
    await expect(bookmarks.getByRole('button')).toHaveText(['', 'ChapterPage 1']);
    await expect(bookmarks.getByRole('link')).toHaveCount(0);
    await bookmarks.getByText('Web ⟨U+202E⟩site').click();
    await expect(bookmarks.getByRole('listitem').nth(1)).toContainText('Opens a web address: https://example.com/');
    await bookmarks.getByText('Script', { exact: true }).click();
    await expect(bookmarks.getByRole('listitem').nth(2)).toContainText('Runs a script');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Pages');

    const toggle = bookmarks.getByRole('button', { name: /^(?:Expand|Collapse) Chapter$/ });

    await toggle.focus();
    await page.keyboard.press('Enter');
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(bookmarks.getByRole('listitem').filter({ hasText: /^Heading only/ })).toHaveText('Heading onlyLeads to no page');

    const section = bookmarks.getByRole('button', { name: /^Section/ });
    const left = async (name: string) => {
      return (await bookmarks.getByText(name, { exact: true }).boundingBox())!.x;
    };

    expect(await left('Section')).toBeGreaterThan(await left('Chapter'));

    if (width === 390) {
      expect((await section.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      expect((await toggle.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    }

    await section.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('region', { name: 'Object inspector' })).toContainText('Page 3 of 3.');
    await expect(page.locator('[data-inspector-title]')).toBeFocused();
    // The browser's own Back makes the same step, and the list is as it was.
    await page.goBack();
    await expect(section).toBeVisible();
    expect(context.pages()).toHaveLength(1);
    // Everything the page asked for came from the app itself.
    expect(
      requests.filter((url) => {
        return new URL(url).origin !== new URL(page.url()).origin;
      })
    ).toEqual([]);
  });
}

test('keeps the page field above a long list of bookmarks, and focus on the first one Show more adds', async ({ page }) => {
  await page.goto('/');
  await openBytes(page, 'many-bookmarks.pdf', bookmarkedPdf(97));
  await chooseSection(page, /^Pages/);
  const bookmarks = documentBookmarks(page);
  const rows = bookmarks.getByRole('listitem');

  await expect(page.getByRole('textbox', { exact: true, name: 'Go to page' })).toBeInViewport({ ratio: 1 });
  await expect(rows).toHaveCount(50);
  await bookmarks.getByRole('button', { exact: true, name: 'Show more (50 remaining)' }).click();
  await expect(rows).toHaveCount(100);
  await expect(rows.nth(50)).toBeFocused();
  await rows
    .nth(99)
    .getByRole('button', { name: /^Item 97/ })
    .click();
  await expect(page.getByRole('region', { name: 'Object inspector' })).toContainText('Page 2 of 3.');
  await page.goBack();
  await expect(rows).toHaveCount(100);
});

test('heads a link with a blank address as any other action', async ({ page }) => {
  await page.goto('/');
  await openBytes(
    page,
    'blank-link.pdf',
    classicPdf([
      [1, '<< /Type /Catalog /Pages 2 0 R /Outlines 6 0 R >>'],
      [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
      [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Annots [8 0 R] >>'],
      [6, '<< /First 7 0 R >>'],
      [7, '<< /Title (  ) /A << /S /URI /URI (https://example.com/) >> >>'],
      [8, '<< /Subtype /Link /Rect [0 0 9 9] /A << /S /URI /URI (   ) >> >>'],
    ]).bytes
  );
  await chooseSection(page, /^Actions/);
  await expect(page.locator('[data-action-type]').getByRole('heading')).toHaveText(['When the link is clicked', 'Unnamed bookmark']);
});

test('says in Pages when only part of the bookmarks could be read, and shows no section without any', async ({ page }) => {
  await page.goto('/');
  await openBytes(page, 'cut-bookmarks.pdf', onePagePdf('/Outlines 6 0 R', [[6, '<< /First 99 0 R >>']]));
  await chooseSection(page, /^Pages/);
  await expect(documentBookmarks(page)).toContainText('Some bookmarks may be missing. Outline: 99 0 R could not be resolved.');
  await openBytes(page, 'no-bookmarks.pdf', onePagePdf());
  await chooseSection(page, /^Pages/);
  await expect(page.getByRole('textbox', { exact: true, name: 'Go to page' })).toBeVisible();
  await expect(documentBookmarks(page)).toHaveCount(0);
});

test('shows a place and note that were saved when the section was called Bookmarks', async ({ page }) => {
  await page.goto('/');

  // Written by the app before the section was renamed, for the bytes of minimal.pdf.
  await page.evaluate(() => {
    localStorage.setItem(
      'pdf-internals:bookmarks:v1:9bb6a426ef9730a041701f3014a43a69892a012f1942b9813aa516182bccc4af',
      '[{"key":1,"label":"Page 1 · 3 0 obj","note":"Saved by an earlier version","selection":{"id":"3 0","section":"pages","tab":"properties","trail":[{"id":"3 0","label":"Page 1","page":1}]}}]'
    );
  });

  await upload(page, 'minimal.pdf');
  const places = page.getByRole('region', { exact: true, name: 'Saved places' });

  await expect(places.getByRole('textbox', { name: 'Note for Page 1 · 3 0 obj' })).toHaveValue('Saved by an earlier version');
  await places.getByRole('button', { exact: true, name: 'Page 1 · 3 0 obj' }).click();
  await expect(page.getByRole('region', { name: 'Object inspector' })).toContainText('Page 1 of 1.');
});

test('names saved places on a page after the page, including ones saved under the object number', async ({ page }) => {
  await openMinimal(page);
  const bookmarks = page.getByRole('region', { exact: true, name: 'Saved places' });
  const names = bookmarks.getByRole('listitem').getByRole('button', { name: /^(?!Remove)/ });
  const bookmark = page.getByRole('button', { exact: true, name: 'Save place' });

  await openFirstPage(page).click();
  await bookmark.click();
  await page.getByRole('tab', { exact: true, name: 'Source' }).click();
  await bookmark.click();
  await page.getByRole('tab', { exact: true, name: 'Properties' }).click();
  await page.getByRole('button', { exact: true, name: '4 0 R' }).first().click();
  await bookmark.click();
  await expect(names).toHaveText(['Page 1 · 3 0 obj', 'Page 1 · 3 0 obj · source', 'Stream · 4 0 obj']);

  await page.evaluate(() => {
    for (const [key, value] of Object.entries(localStorage)) {
      localStorage.setItem(key, value.replace('Page 1 · 3 0 obj"', '3 0 obj · properties"'));
    }
  });

  // The sample opens again by itself.
  await page.reload();
  await expect(names.first()).toHaveText('Page 1 · 3 0 obj');
  await names.first().click();
  await expect(page.getByRole('region', { name: 'Object inspector' })).toContainText('Page 1 of 1.');
});

test('shows a dash for the pages of a locked file, not a count of zero', async ({ page }) => {
  await page.getByLabel('Open local PDF').setInputFiles(resolve('tests/fixtures/encryption/AES-256-password.pdf'));
  await expect(page.getByLabel('PDF password', { exact: true })).toBeVisible();
  const explorer = page.getByRole('complementary', { exact: true, name: 'Structure explorer' });

  await expect(explorer.locator('[data-slot="badge"]').first()).toHaveText('—');
  await expect(explorer.getByRole('button', { name: /^Pages/ })).toHaveText('Pages—');
  await chooseSection(page, /^Pages/);
  await expect(explorer.getByText(/^PAGE CONNECTIONS/)).toHaveText('PAGE CONNECTIONS—');
  await expect(pageTree(page)).toHaveText('Object inspection is locked.');
  await expect(page.getByRole('region', { exact: true, name: 'Pages summary' })).toContainText('Unlock it from Overview.');
  await chooseSection(page, /^All objects/);
  await expect(page.getByRole('region', { exact: true, name: 'Objects summary' })).toContainText('Unlock it from Overview.');
});

for (const width of [900, 390]) {
  test(`gives the explorer's sections and page rows 44px tap areas at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ height: 844, width });
    await openListedPages(page, 3);
    const sections = page.getByRole('navigation', { name: 'Document sections' }).getByRole('button');

    await expect(sections).toHaveCount(8);

    for (const row of [
      ...(await sections.all()),
      pageTree(page).getByRole('button', { exact: true, name: 'Page 2 6 0 obj' }),
      pageTree(page).getByRole('button', { exact: true, name: 'Expand Page 2 6 0' }),
    ]) {
      const { across, down } = await rowTapArea(row);

      expect.soft(down, `${row}`).toBeGreaterThanOrEqual(TAP_AREA);
      expect.soft(across, `${row}`).toBeGreaterThanOrEqual(TAP_AREA);
    }
  });
}

test('keeps a long list of object types short until more are asked for', async ({ page }) => {
  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(
      classicPdf([
        [1, '<< /Type /Catalog /Pages 2 0 R >>'],
        [2, '<< /Type /Pages /Kids [] /Count 0 >>'],
        ...Array.from({ length: 40 }, (_, index) => {
          return [index + 3, `<< /Type /Kind${index} >>`];
        }),
      ]).bytes
    ),
    mimeType: 'application/pdf',
    name: 'many-types.pdf',
  });
  await expect(page.getByRole('contentinfo')).toContainText('42 objects indexed');
  await chooseSection(page, /^All objects/);
  const items = page.getByRole('list', { exact: true, name: 'Object types' }).getByRole('listitem');
  const more = page.getByRole('button', { exact: true, name: 'Show 12 more types' });

  await expect(items).toHaveCount(31);
  await more.focus();
  await page.keyboard.press('Enter');
  await expect(more).toHaveCount(0);
  await expect(items).toHaveCount(43);
  await expect(items.nth(31)).toBeFocused();

  // The chosen type is past the 30 a new visit starts with.
  const chosen = items.last().getByRole('button');

  await chosen.click();
  await chooseSection(page, /^File structure/);
  await chooseSection(page, /^All objects/);
  await expect(chosen).toHaveAttribute('aria-pressed', 'true');
  await items.first().getByRole('button').click();
  await expect(items).toHaveCount(43);
});

test('puts the state of the search results on their button, not on the text field', async ({ page }) => {
  await openMinimal(page);
  const search = page.getByRole('textbox', { exact: true, name: 'Search document' });
  const toggle = page.getByRole('button', { exact: true, name: 'Show search results' });

  await search.fill('page');
  await search.press('Enter');
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(search).not.toHaveAttribute('aria-expanded');
  await expect(page.locator(`[id="${await toggle.getAttribute('aria-controls')}"]`)).toBeVisible();
  await search.press('Escape');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(toggle).not.toHaveAttribute('aria-controls');
});

for (const width of [1440, 390]) {
  test(`lists the resources the filter leaves in the explorer at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ height: 900, width });

    const resources = await openResources(page, manyResourcesPdf(), /^All 63$/);
    const explorer = page.getByRole('complementary', { exact: true, name: 'Structure explorer' });
    const list = explorer.locator('[data-object-list]');
    const rows = list.getByRole('button');
    const showPane = async (name: string) => {
      if (width < 901) {
        await phonePane(page, name).click();
      }
    };

    const choose = async (name: RegExp) => {
      await showPane('Inspector');
      await resources.getByRole('group', { name: 'Resource categories' }).getByRole('button', { name }).click();
      await showPane('Explorer');
    };

    await showPane('Explorer');
    await expect(explorer.getByText(/^RESOURCE OBJECTS/)).toHaveText('RESOURCE OBJECTS63');

    await list.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });

    // Images and forms are both XObjects, so the rows tell them apart.
    await expect(rows.filter({ hasText: '64 0' })).toHaveText('2 × 1 image64 0 obj');
    await expect(rows.filter({ hasText: '65 0' })).toHaveText('Form65 0 obj');
    await expect(rows.filter({ hasText: '70 0' })).toHaveText('notes.txtAttachment · 70 0 obj');

    // The list was scrolled past the end of the one the filter leaves.
    await choose(/^Images 1$/);
    await expect(rows).toHaveText(['2 × 1 image64 0 obj']);
    await expect(rows).toBeInViewport();
    await expect(explorer.getByText(/^RESOURCE OBJECTS/)).toHaveText('RESOURCE OBJECTS1 of 63');
    await expect(explorer.getByRole('button', { name: /^Resources/ })).toHaveText('Resources63');

    // The opened image stays open when Forward returns to it under a filter that hides it.
    await rows.click();
    const heading = documentInspection(page).getByRole('heading', { level: 1, name: /64 0\s+obj/ });

    await expect(heading).toBeVisible();
    await page.getByRole('button', { exact: true, name: 'Back' }).click();
    await choose(/^Fonts 60$/);
    await expect(rows.first()).toHaveText('Font0Font · 4 0 obj');
    await expect(rows.first()).toBeInViewport();
    await page.getByRole('button', { exact: true, name: 'Forward' }).click();
    await expect(heading).toBeVisible();
    await showPane('Explorer');
    await expect(rows.first()).toHaveText('Font0Font · 4 0 obj');
    await expect(rows.filter({ hasText: '64 0' })).toHaveCount(0);
    await expect(explorer.getByText(/^RESOURCE OBJECTS/)).toHaveText('RESOURCE OBJECTS60 of 63');

    // The search text narrows the list too, and keeps focus while the list changes.
    await page.getByRole('button', { exact: true, name: 'Back' }).click();
    await showPane('Inspector');
    const search = resources.getByLabel('Filter resources');

    await search.click();
    await search.pressSequentially('font59');
    await expect(search).toBeFocused();
    await showPane('Explorer');
    await expect(rows).toHaveText(['Font59Font · 63 0 obj']);
    await showPane('Inspector');
    await search.fill('no such font');
    await showPane('Explorer');
    await expect(list).toHaveText('No resources match this filter.');
    await showPane('Inspector');
    await resources.getByRole('button', { exact: true, name: 'Clear filters' }).click();
    await showPane('Explorer');
    await expect(explorer.getByText(/^RESOURCE OBJECTS/)).toHaveText('RESOURCE OBJECTS63');
  });
}

/** 1,016 pages with labels, so page 1 is "i". All have a composite font, and every other one has Helvetica too. */
const manyPagesPdf = () => {
  const ids = Array.from({ length: 1016 }, (_, index) => {
    return index + 10;
  });

  const kids = ids.map((id) => {
    return `${id} 0 R`;
  });

  return classicPdf([
    [1, '<< /Type /Catalog /Pages 2 0 R /PageLabels << /Nums [0 << /S /r >> 4 << /S /D /St 1 >>] >> >>'],
    [2, `<< /Type /Pages /Count 1016 /Kids [${kids.join(' ')}] >>`],
    [3, '<< /Type /Font /Subtype /Type0 /BaseFont /ABCDEF+Georgia /Encoding /Identity-H /DescendantFonts [4 0 R] >>'],
    [4, '<< /Type /Font /Subtype /CIDFontType2 /BaseFont /ABCDEF+Georgia /FontDescriptor 5 0 R >>'],
    [5, '<< /Type /FontDescriptor /FontName /ABCDEF+Georgia /FontFile2 6 0 R >>'],
    [6, '<< /Length 3 >>\nstream\nabc\nendstream'],
    [7, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'],
    ...ids.map((id, index) => {
      const fonts = index % 2 ? '/F1 3 0 R' : '/F1 3 0 R /F2 7 0 R';

      return [id, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /Font << ${fonts} >> >> >>`];
    }),
  ]).bytes;
};

for (const width of [1440, 390]) {
  test(`gives each font one card that leads to all its pages at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ height: 900, width });

    const resources = await openResources(page, manyPagesPdf(), /^Fonts 2$/);
    const georgia = resources.getByRole('article', { name: 'ABCDEF+Georgia 3 0 obj' });
    const helvetica = resources.getByRole('article', { name: 'Helvetica 7 0 obj' });
    const inner = georgia.getByRole('button', { exact: true, name: '4 0 obj' });
    const back = page.getByRole('button', { exact: true, name: 'Back' });
    const heading = (id: string) => {
      return documentInspection(page).getByRole('heading', { level: 1, name: new RegExp(`${id}\\s+obj`) });
    };

    /** The visit keeps a position from its scroll event, a frame after the scroll, and a click in the same frame would come first. */
    const scrollTo = async (control: Locator) => {
      await centre(control);
      await expect(control).toBeInViewport();
    };

    await expect(resources.getByRole('article')).toHaveCount(2);
    await expect(georgia).toContainText('Embedded, subset');
    await expect(georgia).toContainText('Available to: Pages 1 to 1016');
    await expect(helvetica).toContainText('Not embedded: readers use a substitute');
    await expect(helvetica).toContainText('Available to: Pages 1, 3, 5, 7, 9 and 503 more');

    const links = helvetica.getByRole('button', { name: /^Page \d+$/ });
    const more = helvetica.getByRole('button', { name: 'Show more pages (503 remaining)' });

    await expect(links).toHaveText(['Page 1', 'Page 3', 'Page 5', 'Page 7', 'Page 9']);

    if (width === 390) {
      for (const control of [...(await links.all()), more, inner]) {
        await centre(control);
        expect.soft((await tapArea(control)).side, `${control}`).toBeGreaterThanOrEqual(TAP_AREA);
      }
    }

    // The button goes, so the first page it showed takes focus.
    await more.focus();
    await page.keyboard.press('Enter');
    await expect(links).toHaveCount(508);
    await expect(links.nth(5)).toBeFocused();

    await scrollTo(links.last());
    // Page 1015 is labelled 1011. The links count places in the file.
    await links.last().click();
    await expect(heading('1024 0')).toBeVisible();
    await back.click();
    await expect(links).toHaveCount(508);
    await expect(links.last()).toBeInViewport();

    await scrollTo(inner);
    await inner.click();
    await expect(heading('4 0')).toBeVisible();
    await back.click();
    await expect(inner).toBeInViewport();
    await chooseSection(page, /^Overview/);
    await expect(page.getByText('2 fonts · 0 images · 1 stream', { exact: true })).toBeVisible();
  });
}

test('shows that one image takes nearly all of the oversized image sample', async ({ page }) => {
  await upload(page, 'oversized-image.pdf');
  const sizes = page.locator('[data-stored-sizes]');

  await expect(sizes.getByRole('term')).toHaveText(['Fonts', 'Images']);
  await expect(sizes.getByRole('definition')).toHaveText(['No font files', '4.1 MiB of 4.1 MiB']);
  await expect(sizes.getByRole('button')).toHaveCount(1);
  await sizes.getByRole('button', { name: /^Images/ }).click();
  await expect(page.getByRole('button', { exact: true, name: 'Largest first' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('article').first()).toContainText('1200 × 1200 image');
  await expect(page.getByRole('article').first()).toContainText('Takes up 4.1 MiB in the PDF');
  await expect(
    page.getByRole('article').first().getByText('Drawn 2 inches (51 mm) wide on page 1, 600 pixels per inch', { exact: true })
  ).toBeVisible();
});

/** Pages that draw the same image, each from its own stream, so the image's size takes a request for each. */
const sharedImagePdf = (pages: number) => {
  return classicPdf([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [
      2,
      `<< /Type /Pages /Count ${pages} /MediaBox [0 0 612 792] /Resources << /XObject << /Im 4 0 R >> >> /Kids [${Array.from(
        { length: pages },
        (_, index) => {
          return `${10 + index * 2} 0 R`;
        }
      ).join(' ')}] >>`,
    ],
    [4, imageObject('/Width 2 /Height 1', 'abcdef')],
    [5, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'],
    ...Array.from({ length: pages }, (_, index): [number, string][] => {
      const content = `q ${720 - index} 0 0 360 0 0 cm /Im Do Q`;

      return [
        [10 + index * 2, `<< /Type /Page /Parent 2 0 R /Contents ${11 + index * 2} 0 R >>`],
        [11 + index * 2, `<< /Length ${content.length} >>\nstream\n${content}\nendstream`],
      ];
    }).flat(),
  ]).bytes;
};

/** Holds the worker requests that read drawings until `release`, and counts them. */
const holdDrawings = async (page: Page) => {
  await page.addInitScript(() => {
    const { postMessage } = Worker.prototype;
    const held: (() => void)[] = [];
    let released = false;

    Worker.prototype.postMessage = function (message, transfer) {
      const send = () => {
        postMessage.call(this, message, transfer as Transferable[]);
      };

      if (message?.type === 'draws') {
        document.documentElement.dataset.drawings = String(Number(document.documentElement.dataset.drawings ?? 0) + 1);
      }

      if (message?.type === 'draws' && !released) {
        held.push(send);
      } else {
        send();
      }
    };

    window.addEventListener('release-drawings', () => {
      released = true;
      for (const send of held) {
        send();
      }
    });
  });

  await page.goto('/');

  return {
    count: () => {
      return page.evaluate(() => {
        return Number(document.documentElement.dataset.drawings ?? 0);
      });
    },
    release: () => {
      return page.evaluate(() => {
        window.dispatchEvent(new Event('release-drawings'));
      });
    },
  };
};

for (const width of [320, 390, 1440]) {
  test(`keeps an image's card still while its drawn size is worked out at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ height: 800, width });
    const drawings = await holdDrawings(page);
    const resources = await openResources(page, sharedImagePdf(1), /^Images/);
    const card = resources.getByRole('article');
    const waiting = card.getByText('Working out its drawn size…', { exact: true });
    const below = card.getByText(/bits\/component/);

    // The image loads only in view, and must do so without scrolling later.
    await centre(card);
    await expect(waiting).toBeVisible();
    await expect.poll(drawings.count).toBe(1);
    await expect(waiting.locator('xpath=ancestor-or-self::*[@role="status" or @aria-live]')).toHaveCount(0);
    const before = [await card.boundingBox(), await below.boundingBox()];

    await drawings.release();
    const line = card.getByText('Drawn 10 inches (254 mm) wide on page 1, less than 1 pixel per inch', { exact: true });

    await expect(line).toBeVisible();
    await expect(card.getByRole('img', { name: 'Image object 4 0' })).toBeVisible();
    expect([await card.boundingBox(), await below.boundingBox()]).toEqual(before);
    expect(
      await line.evaluate((element) => {
        return element.scrollWidth <= element.clientWidth;
      })
    ).toBe(true);
  });
}

test('stops reading pages for a drawn size once the image’s card has gone', async ({ page }) => {
  const drawings = await holdDrawings(page);
  const resources = await openResources(page, sharedImagePdf(40), /^Images/);

  await expect(resources.getByText('Working out its drawn size…', { exact: true })).toBeVisible();
  await expect.poll(drawings.count).toBe(1);
  await resources.getByRole('button', { name: /^Fonts/ }).click();
  await expect(resources.getByRole('article')).toContainText('Helvetica');
  await drawings.release();
  // The thumbnail's request comes after the one that was held, so a second drawing request would be out by then.
  await resources.getByRole('button', { name: /^All/ }).click();
  await expect(resources.getByText(/^Drawn 10 inches \(254 mm\) wide on page 1/)).toBeVisible();
  // The page given up on is read again, and the others once.
  expect(await drawings.count()).toBe(41);
});

/** Three images, a form and two fonts that share a file, with the smallest first. */
const sizedResourcesPdf = () => {
  const stream = (entries: string, length: number) => {
    return `<< ${entries} /Length ${length} >>\nstream\n${'x'.repeat(length)}\nendstream`;
  };

  const image = (length: number) => {
    return stream('/Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8', length);
  };

  return classicPdf([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>'],
    [4, image(10)],
    [5, image(400)],
    [6, stream('/Type /XObject /Subtype /Form /BBox [0 0 1 1]', 200)],
    [7, '<< /Type /Font /Subtype /TrueType /BaseFont /One /FontDescriptor << /FontFile2 9 0 R >> >>'],
    [8, '<< /Type /Font /Subtype /TrueType /BaseFont /Two /FontDescriptor << /FontFile2 9 0 R >> >>'],
    [9, stream('', 300)],
    [10, '<< /Type /XObject /Subtype /Image /Width 1 /Height 1 >>'],
  ]).bytes;
};

test('says on the card of an image and once it is opened that an attachment is the same data', async ({ page }) => {
  const resources = await openResources(
    page,
    classicPdf([
      [1, '<< /Type /Catalog /Pages 2 0 R >>'],
      [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
      [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>'],
      [4, imageObject('/Width 1 /Height 1', 'abc')],
      [5, '<< /Type /Filespec /F (photo.bin) /EF << /F 4 0 R >> >>'],
    ]).bytes,
    /^All 2$/
  );
  const shared = 'Takes up 3 B in the PDF, shared with 1 other resource';

  await expect(resources.getByText(shared, { exact: true })).toHaveCount(2);
  await resources.getByRole('button', { exact: true, name: '4 0 obj' }).click();
  await expect(documentInspection(page).getByRole('heading', { level: 1 })).toContainText('4 0 obj');
  await expect(documentInspection(page).getByText(shared, { exact: true })).toBeVisible();
});

test('orders resources with the largest first, with the filters and through Back and Forward', async ({ page }) => {
  const resources = await openResources(page, sizedResourcesPdf(), /^All 6$/);
  const cards = resources.getByRole('article').getByRole('button', { name: /^\d+ 0 obj$/ });
  const rows = page.getByRole('complementary', { name: 'Structure explorer' }).getByRole('button', { name: /\d+ 0 obj$/ });
  const order = resources.getByRole('button', { exact: true, name: 'Largest first' });
  const inOrder = (ids: number[]) => {
    return ids.map((id) => {
      return new RegExp(`${id} 0 obj$`);
    });
  };

  await expect(order).toHaveAttribute('aria-pressed', 'false');
  await expect(cards).toHaveText(inOrder([4, 5, 6, 7, 8, 10]));
  await order.click();
  await expect(order).toHaveAttribute('aria-pressed', 'true');
  await expect(cards).toHaveText(inOrder([5, 7, 8, 6, 4, 10]));
  await expect(rows).toHaveText(inOrder([5, 7, 8, 6, 4, 10]));
  await expect(resources.getByText('Takes up 300 B in the PDF, shared with 1 other resource', { exact: true })).toHaveCount(2);
  await expect(resources.getByRole('article').last()).toContainText('Size in the PDF not known');

  await resources.getByRole('button', { name: /^Images 3$/ }).click();
  await expect(cards).toHaveText(inOrder([5, 4, 10]));
  await cards.first().click();
  await expect(page.getByRole('heading', { name: /5 0\s+obj/ })).toBeVisible();
  await page.getByRole('button', { exact: true, name: 'Back' }).click();
  await expect(cards).toHaveText(inOrder([5, 4, 10]));
  await expectBrowserStep(page, 1);
  await page.goForward();
  await expect(page.getByRole('heading', { name: /5 0\s+obj/ })).toBeVisible();
  await page.goBack();
  await expect(order).toHaveAttribute('aria-pressed', 'true');
  await expect(cards).toHaveText(inOrder([5, 4, 10]));

  await resources.getByRole('button', { name: /^All 6$/ }).click();
  await resources.getByRole('textbox', { name: 'Filter resources' }).fill('truetype');
  await expect(cards).toHaveText(inOrder([7, 8]));

  await chooseSection(page, /^Overview/);
  await expect(page.locator('[data-stored-sizes]').getByRole('definition')).toHaveText([
    /^300 B of [\d.]+ KiB$/,
    /^At least 410 B of [\d.]+ KiB$/,
    /^200 B of [\d.]+ KiB$/,
  ]);

  await upload(page, 'resources.pdf');
  await chooseSection(page, /^Resources/);
  await expect(order).toHaveAttribute('aria-pressed', 'false');
});

for (const width of [1440, 390]) {
  test(`keeps each size in Overview level with its label in a row like the others at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ height: 844, width });
    await openBytes(page, 'sizes.pdf', sizedResourcesPdf());

    const rows = await page.locator('[data-document-facts] > div, [data-stored-sizes] > div').evaluateAll((elements) => {
      return elements.map((row) => {
        const middle = (element: Element) => {
          const { bottom, top } = element.getBoundingClientRect();

          return (top + bottom) / 2;
        };

        const link = row.querySelector('button');

        return {
          fromLabel: link ? Math.abs(middle(row.querySelector('dt')!) - middle(link)) : 0,
          fromMiddle: Math.abs(middle(row) - middle(row.querySelector('dt')!)),
          height: row.getBoundingClientRect().height,
        };
      });
    });
    const heights = rows.map(({ height }) => {
      return height;
    });

    expect(rows).toHaveLength(10);
    expect(Math.max(...heights) - Math.min(...heights)).toBeLessThanOrEqual(6);

    for (const { fromLabel, fromMiddle } of rows) {
      expect(fromLabel).toBeLessThanOrEqual(1);
      expect(fromMiddle).toBeLessThanOrEqual(1);
    }
  });

  test(`opens each kind with the largest first from its size in Overview at ${width}px, from the keyboard`, async ({ page }) => {
    await page.setViewportSize({ height: 844, width });
    const resources = await openResources(page, sizedResourcesPdf(), /^All 6$/);
    const cards = resources.getByRole('article').getByRole('button', { name: /^\d+ 0 obj$/ });
    const sizes = page.locator('[data-stored-sizes]');

    // Opened from the explorer, Resources has every kind in the file's order.
    await expect(cards).toHaveText(['4 0 obj', '5 0 obj', '6 0 obj', '7 0 obj', '8 0 obj', '10 0 obj']);
    // The link clears this, as it would hide what the size counts.
    await resources.getByRole('textbox', { name: 'Filter resources' }).fill('no such resource');
    await chooseSection(page, /^Overview/);

    for (const [name, listed] of [
      ['Fonts: 300 B of ', ['7 0 obj', '8 0 obj']],
      ['Images: At least 410 B of ', ['5 0 obj', '4 0 obj', '10 0 obj']],
      ['Forms: 200 B of ', ['6 0 obj']],
    ] as const) {
      const link = sizes.getByRole('button', { name });

      await expect(link).toHaveAccessibleName(/, show the largest first in Resources$/);

      if (width === 390) {
        await centre(link);
        expect.soft((await tapArea(link)).side, name).toBeGreaterThanOrEqual(TAP_AREA);
      }

      await pressButton(link);
      await expect(cards).toHaveText([...listed]);
      await expect(resources.getByRole('button', { exact: true, name: 'Largest first' })).toHaveAttribute('aria-pressed', 'true');
      await expect(resources.getByRole('textbox', { name: 'Filter resources' })).toHaveValue('');
      await page.goBack();
      await expect(link).toBeVisible();
    }

    await page.goForward();
    await expect(cards).toHaveText(['6 0 obj']);
  });
}

for (const width of [320, 390, 900]) {
  test(`gives a font's inner font and its only page 44px tap areas at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ height: 900, width });

    const resources = await openResources(page, embeddedFilesPdf().bytes, /^Fonts 1$/);
    const card = resources.getByRole('article', { name: 'ABCDEF+Example 8 0 obj' });

    // The two links are on neighbouring lines, so either area could cover part of the other.
    for (const name of ['9 0 obj', 'Page 1']) {
      const link = card.getByRole('button', { exact: true, name });

      await centre(link);
      expect.soft((await tapArea(link)).side, name).toBeGreaterThanOrEqual(TAP_AREA);
    }
  });
}

test('heads resource cards with font names and image sizes beside the object number', async ({ page }) => {
  await page.setViewportSize({ height: 900, width: 390 });

  const long = 'LongFontName'.repeat(50);
  const { bytes } = classicPdf([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>'],
    [4, '<< /Type /Font /Subtype /TrueType /BaseFont /ABCDEF+Georgia /Encoding << /Type /Encoding /Differences [32 /space] >> >>'],
    [5, `<< /Type /Font /Subtype /TrueType /BaseFont /${long} >>`],
    [6, '<< /Type /Font /Subtype /Type3 >>'],
    [7, '<< /Type /Font /Subtype /TrueType /BaseFont /A#e2#80#aeB >>'],
    [8, imageObject('/Width 40 /Height 30 /Filter [/ASCII85Decode /DCTDecode]', 's4IA0~>')],
  ]);
  const resources = await openResources(page, bytes, /^All 5$/);
  const card = (id: string) => {
    return resources.getByRole('article', { name: new RegExp(`\\b${id} obj$`) });
  };

  for (const [id, title, type] of [
    ['4 0', 'ABCDEF+Georgia', 'Font · TrueType'],
    ['5 0', `${long.slice(0, 200)}…`, 'Font · TrueType'],
    ['6 0', 'Unnamed font', 'Font · Type3'],
    ['7 0', 'A⟨U+202E⟩B', 'Font · TrueType'],
    ['8 0', '40 × 30 image', 'XObject · Image'],
  ]) {
    await expect(card(id).getByRole('heading', { level: 2 })).toHaveText(title);
    await expect(card(id)).toHaveAccessibleName(`${title} ${id} obj`);
    await expect(card(id)).toHaveAccessibleDescription(type);
    await expect(card(id).getByRole('button', { exact: true, name: `${id} obj` })).toBeVisible();
  }

  // An inline dictionary's text has line breaks, which aren't hidden characters.
  await expect(card('4 0')).toContainText('/Differences');
  await expect(card('4 0')).not.toContainText('⟨U+');
  await expect(card('8 0')).toContainText("This image can't be previewed or saved: it's stored in a format this app can't convert.");
  expect(
    await resources.evaluate((element) => {
      return element.scrollWidth <= element.clientWidth;
    })
  ).toBe(true);
});

test('gives the file size in the same unit in the header, the overview and downloads', async ({ page }) => {
  const resources = await openResources(page, embeddedFilesPdf().bytes, /^Attachments 1$/);
  const size = `${(embeddedFilesPdf().bytes.length / 1024).toFixed(1)} KiB`;

  await expect(page.getByRole('banner')).toContainText(size);
  await expect(resources).toContainText('Download: 293.0 KiB');
  await chooseSection(page, /^Overview/);
  await expect(page.locator('[data-document-facts]')).toContainText(size);
});

for (const { height, kind, width } of [
  { height: 1000, kind: 'attachment', width: 1440 },
  { height: 1000, kind: 'attachment', width: 390 },
  { height: 1000, kind: 'attachment', width: 320 },
  // Short enough to scroll the failed row partly off the top, where scroll anchoring could move the pane.
  { height: 500, kind: 'attachment', width: 390 },
  { height: 1000, kind: 'font', width: 1440 },
  { height: 1000, kind: 'font', width: 390 },
]) {
  test(`keeps download buttons in place when ${kind === 'font' ? 'a font' : 'an attachment'} download fails during a click at ${width}x${height}`, async ({
    page,
  }) => {
    await page.setViewportSize({ height, width });

    const resources = await openResources(page, brokenDownloadsPdf(), kind === 'font' ? /^Fonts 2$/ : /^Attachments 2$/);
    const buttons = resources.getByRole('button', { exact: true, name: `Download ${kind}` });

    const rows = resources.getByRole('region', { name: 'Embedded file downloads' });

    // A size loads once its row is in view.
    await rows.first().scrollIntoViewIfNeeded();
    await expect(resources.getByText(/^Download size unavailable/)).toHaveCount(1);
    await rows.last().scrollIntoViewIfNeeded();
    await expect(resources.getByText('Download: 3 B')).toHaveCount(1);
    await holdStreams(page, 'download');
    await buttons.first().click();
    await expect(resources.getByRole('button', { exact: true, name: 'Extracting…' })).toBeVisible();

    if (height === 500) {
      await resources.evaluate((pane) => {
        const row = pane.querySelector('[aria-label="Embedded file downloads"]')!;

        pane.scrollTop += row.getBoundingClientRect().top - pane.getBoundingClientRect().top + 20;
      });
    }

    const button = resources.getByRole('button', { exact: true, name: `Download ${kind}` });
    const before = await holdButton(page, button);

    await releaseStreams(page);
    await expect(resources.getByRole('alert')).toContainText(UNSUPPORTED_FILTER);
    expect(await buttons.last().boundingBox()).toEqual(before);

    const [download] = await Promise.all([page.waitForEvent('download'), page.mouse.up()]);

    expect(download.suggestedFilename()).toBe(kind === 'font' ? 'Valid.ttf' : 'valid.txt');
  });
}

for (const name of ['broken.txt', 'a-name-too-long-to-leave-room-for-the-download-button-beside-it.txt']) {
  test(`shows all of a long download error on request for ${name}`, async ({ page }) => {
    await page.setViewportSize({ height: 1000, width: 390 });

    const resources = await openResources(page, brokenDownloadsPdf(name), /^Attachments 2$/);
    const button = resources.getByRole('button', { exact: true, name: 'Download attachment' }).first();
    const alert = resources.getByRole('alert');
    const toggle = resources.getByRole('button', { exact: true, name: 'Full error' });
    const cutOff = () => {
      return alert.evaluate((element) => {
        return element.scrollWidth > element.clientWidth;
      });
    };

    await button.click();
    await expect(alert).toHaveText(`Download failed: ${UNSUPPORTED_FILTER}`);
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(await cutOff()).toBe(true);

    await centre(toggle);
    expect((await tapArea(toggle)).side).toBeGreaterThanOrEqual(TAP_AREA);
    await expectWholeWidth(button);

    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(await cutOff()).toBe(false);

    // The same failure comes back as one line, so it can't move the rows below.
    await button.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');

    // With room for the whole error there is nothing to expand.
    await page.setViewportSize({ height: 1000, width: 880 });
    await expect(toggle).toHaveCount(0);
    expect(await cutOff()).toBe(false);
  });
}

const imageObject = (dictionary: string, data: string) => {
  return Buffer.from(
    `<< /Type /XObject /Subtype /Image /ColorSpace /DeviceRGB /BitsPerComponent 8 ${dictionary} /Length ${data.length} >>\nstream\n${data}\nendstream`,
    'latin1'
  );
};

/** Three images: a PNG export, a cut-off JPEG, which has no preview but can be saved, and another PNG export. */
const imagePreviewsPdf = () => {
  const samples = Buffer.alloc(40 * 30 * 3, 128).toString('latin1');
  const jpeg = Buffer.from([255, 216, 255, 217]).toString('latin1');

  return classicPdf([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /XObject << /A 4 0 R /B 5 0 R /C 6 0 R >> >> >>'],
    [4, imageObject('/Width 40 /Height 30', samples)],
    [5, imageObject('/Width 1 /Height 1 /Filter /DCTDecode /SMask 4 0 R', jpeg)],
    [6, imageObject('/Width 40 /Height 30', samples)],
  ]).bytes;
};

for (const { fails, width } of [
  { fails: false, width: 1440 },
  { fails: false, width: 390 },
  { fails: false, width: 320 },
  { fails: true, width: 1440 },
  { fails: true, width: 390 },
  { fails: true, width: 320 },
]) {
  test(`keeps Download image in place when previews ${fails ? 'fail' : 'load'} during a click at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ height: 1000, width });
    await holdStreams(page, 'image');
    await page.getByLabel('Open local PDF').setInputFiles({
      buffer: Buffer.from(imagePreviewsPdf()),
      mimeType: 'application/pdf',
      name: 'image-previews.pdf',
    });
    await expect(page.getByRole('heading', { exact: true, name: 'Document overview' })).toBeVisible();
    await chooseSection(page, /^Resources/);

    // Neither is the first image, so the button also moves if an earlier preview changes height or the pane scrolls to follow one.
    const image = page.getByRole('article', { name: fails ? /\b5 0 obj$/ : /\b6 0 obj$/ });
    const button = image.getByRole('button', { exact: true, name: 'Download image' });

    await expect(image.getByText('Loading image preview…')).toBeVisible();

    const before = await holdButton(page, button);

    await releaseStreams(page);

    if (fails) {
      await expect(image.getByText('No preview, but you can save this image: its data is cut off or damaged.')).toBeVisible();
    } else {
      await expect(image.getByRole('img', { exact: true, name: 'Image object 6 0' })).toBeVisible();
    }

    await expect(image.locator('[data-image-file-size]')).toContainText('Download: ');
    expect(await button.boundingBox()).toEqual(before);

    const [download] = await Promise.all([page.waitForEvent('download'), page.mouse.up()]);

    expect(download.suggestedFilename()).toBe(fails ? 'image-5-0.jpg' : 'image-6-0.png');
  });
}

/** Makes the next PNG export fail, once. */
const failNextExport = (page: Page) => {
  return page.evaluate(() => {
    const toBlob = HTMLCanvasElement.prototype.toBlob;

    HTMLCanvasElement.prototype.toBlob = function (callback) {
      HTMLCanvasElement.prototype.toBlob = toBlob;
      callback(null);
    };
  });
};

for (const width of [1440, 390, 320]) {
  test(`keeps Download image in place when another export fails during a click at ${width}px`, async ({ page }) => {
    // Tall enough to show every image unscrolled. In a scrolled pane, scroll anchoring can hide most of the move.
    await page.setViewportSize({ height: 2200, width });

    const resources = await openResources(page, imagePreviewsPdf(), /^Images 3$/);
    const failing = resources.getByRole('article', { name: /\b4 0 obj$/ });
    const button = resources.getByRole('article', { name: /\b5 0 obj$/ }).getByRole('button', { exact: true, name: 'Download image' });

    await expect(resources.getByRole('img')).toHaveCount(2);
    await expect(resources.getByText('No preview, but you can save this image: its data is cut off or damaged.')).toBeVisible();

    // The previews are done, so only the export below meets a canvas that can't encode.
    await failNextExport(page);
    await holdStreams(page, 'image');
    await failing.getByRole('button', { exact: true, name: 'Download image' }).click();
    await expect(failing.getByRole('button', { exact: true, name: 'Exporting image…' })).toBeVisible();

    const before = await holdButton(page, button);

    await releaseStreams(page);
    await expect(failing.getByRole('alert')).toContainText('The browser could not encode a PNG.');
    expect(await button.boundingBox()).toEqual(before);

    const [download] = await Promise.all([page.waitForEvent('download'), page.mouse.up()]);

    expect(download.suggestedFilename()).toBe('image-5-0.jpg');
  });
}

/** A JPEG photo drawn in the page: red on the left, blue on the right. */
const photo = async (page: Page, width: number, height: number) => {
  const base64 = await page.evaluate(
    ([w, h]) => {
      const canvas = document.createElement('canvas');

      canvas.width = w;
      canvas.height = h;
      const context = canvas.getContext('2d')!;

      context.fillStyle = '#d02020';
      context.fillRect(0, 0, w / 2, h);
      context.fillStyle = '#2040d0';
      context.fillRect(w / 2, 0, w / 2, h);

      return canvas.toDataURL('image/jpeg').split(',')[1];
    },
    [width, height]
  );

  return Buffer.from(base64, 'base64');
};

/** The same JPEG, marked as a photo taken with the camera on its side. */
const turned = (jpeg: Buffer) => {
  const exif = Buffer.from('Exif\0\0MM\0*\0\0\0\b\0\x01\x01\x12\0\x03\0\0\0\x01\0\x06\0\0\0\0\0\0', 'latin1');

  return Buffer.concat([jpeg.subarray(0, 2), Buffer.from([0xff, 0xe1, 0, exif.length + 2]), exif, jpeg.subarray(2)]);
};

test('previews a large photo with a colour profile and a mask, as the page shows it', async ({ page }) => {
  const height = 3508;
  const width = 2480;
  const fixture = imageExportPdf({
    data: turned(await photo(page, width, height)),
    extra: '/SMask 8 0 R',
    filter: 'DCTDecode',
    height,
    more: [
      [7, `<< /N 3 /Length 20 >>\nstream\n${' '.repeat(16)}RGB \nendstream`],
      [
        8,
        '<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8 /Length 1 >>\nstream\nx\nendstream',
      ],
    ],
    width,
  });
  const resources = await openResources(
    page,
    Buffer.from(Buffer.from(fixture.bytes).toString('latin1').replace('/ColorSpace /DeviceRGB', '/ColorSpace[/ICCBased 7 0 R]'), 'latin1'),
    /^Images 2$/
  );
  const card = resources.getByRole('article', { name: /\b6 0 obj$/ });
  const image = card.getByRole('img');

  await expect(image).toHaveAttribute('src', /^blob:/);
  await expect(card.getByText('Transparency is left out. Colours may differ from the page.')).toBeVisible();

  const shown = await image.evaluate(async (element: HTMLImageElement) => {
    await element.decode();
    const canvas = document.createElement('canvas');

    canvas.width = element.naturalWidth;
    canvas.height = element.naturalHeight;
    const context = canvas.getContext('2d')!;

    context.drawImage(element, 0, 0);

    return {
      left: [...context.getImageData(20, 80, 1, 1).data],
      right: [...context.getImageData(90, 80, 1, 1).data],
      size: [canvas.width, canvas.height],
    };
  });

  // Upright, because PDF readers ignore the camera's rotation.
  expect(shown.size).toEqual([113, 160]);
  expect(shown.left[0]).toBeGreaterThan(180);
  expect(shown.left[2]).toBeLessThan(60);
  expect(shown.right[0]).toBeLessThan(60);
  expect(shown.right[2]).toBeGreaterThan(180);
});

const imageStream = (dictionary: string, data: Buffer) => {
  return Buffer.concat([
    Buffer.from(`<< /Type /XObject /Subtype /Image ${dictionary} /Length ${data.length} >>\nstream\n`),
    data,
    Buffer.from('\nendstream'),
  ]);
};

const PNG_BUTTON = { exact: true, name: 'Download PNG with transparency' };
const JPEG_BUTTON = { exact: true, name: 'Download original JPEG' };

/** The file a button saves. */
const savedFile = async (page: Page, button: Locator) => {
  const [download] = await Promise.all([page.waitForEvent('download'), button.click()]);
  const chunks: Buffer[] = [];

  for await (const chunk of await download.createReadStream()) {
    chunks.push(Buffer.from(chunk));
  }

  return { bytes: Buffer.concat(chunks), filename: download.suggestedFilename() };
};

/** A saved PNG's size, and its pixels at some places. */
const pngPixels = (page: Page, png: Buffer, places: [number, number][]) => {
  return page.evaluate(
    async ([base64, points]) => {
      const bytes = Uint8Array.from(atob(base64), (character) => {
        return character.charCodeAt(0);
      });
      const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
      const canvas = document.createElement('canvas');

      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const context = canvas.getContext('2d')!;

      context.drawImage(bitmap, 0, 0);
      const { data } = context.getImageData(0, 0, bitmap.width, bitmap.height);

      return {
        pixels: points.map(([x, y]) => {
          const start = (y * bitmap.width + x) * 4;

          return [...data.subarray(start, start + 4)];
        }),
        size: [bitmap.width, bitmap.height],
      };
    },
    [png.toString('base64'), places] as const
  );
};

test('previews and saves an image with the transparency of a larger mask', async ({ page }) => {
  // Red and blue, in a palette, with a mask of three columns that are clear, half clear and opaque.
  const resources = await openResources(
    page,
    classicPdf([
      [1, '<< /Type /Catalog /Pages 2 0 R >>'],
      [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
      [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>'],
      [
        4,
        imageStream(
          '/Width 1 /Height 2 /ColorSpace [/Indexed /DeviceRGB 1 <c83232143cc8>] /BitsPerComponent 1 /SMask 5 0 R',
          Buffer.from([0x00, 0x80])
        ),
      ],
      [5, imageStream('/Width 3 /Height 2 /ColorSpace /DeviceGray /BitsPerComponent 8', Buffer.from([0, 128, 255, 0, 128, 255]))],
    ]).bytes,
    /^Images 2$/
  );
  const card = resources.getByRole('article', { name: /\b4 0 obj$/ });

  await expect(card.getByRole('img')).toBeVisible();
  await expect(card.getByText('PNG · converted from the image in the PDF, and enlarged to 3 × 2 to fit its mask.')).toHaveCount(1);
  const { bytes, filename } = await savedFile(page, card.getByRole('button', { exact: true, name: 'Download image' }));
  const { pixels, size } = await pngPixels(page, bytes, [
    [0, 0],
    [1, 0],
    [2, 0],
    [2, 1],
  ]);

  expect(filename).toBe('image-4-0.png');
  expect(size).toEqual([3, 2]);
  // Canvases round the colour of a partly clear pixel, so only its transparency is exact.
  expect([pixels[0][3], pixels[1][3]]).toEqual([0, 128]);
  expect(pixels.slice(2)).toEqual([
    [200, 50, 50, 255],
    [20, 60, 200, 255],
  ]);
});

const maskedJpeg = async (page: Page, maskData = Buffer.from([255, 0])) => {
  const jpeg = await photo(page, 200, 100);
  const mask = imageStream('/Width 2 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8', maskData);
  const { bytes } = imageExportPdf({ data: jpeg, extra: '/SMask 7 0 R', filter: 'DCTDecode', height: 100, more: [[7, mask]], width: 200 });
  const resources = await openResources(page, bytes, /^Images 2$/);

  return { card: resources.getByRole('article', { name: /\b6 0 obj$/ }), jpeg };
};

test('saves a JPEG with a mask as a PNG with its transparency, or as the original', async ({ page }) => {
  const { card, jpeg } = await maskedJpeg(page);

  await expect(card.getByRole('img')).toBeVisible();
  await expect(card.getByText('Only the PNG keeps the transparency.')).toBeVisible();
  const png = await savedFile(page, card.getByRole('button', PNG_BUTTON));
  const { pixels, size } = await pngPixels(page, png.bytes, [
    [20, 50],
    [180, 50],
  ]);

  expect(png.filename).toBe('image-6-0.png');
  expect(size).toEqual([200, 100]);
  expect(pixels[0][0]).toBeGreaterThan(180);
  expect([pixels[0][3], pixels[1][3]]).toEqual([255, 0]);
  expect(await savedFile(page, card.getByRole('button', JPEG_BUTTON))).toEqual({ bytes: jpeg, filename: 'image-6-0.jpg' });
});

test('shows and saves a JPEG without its transparency when its mask is damaged', async ({ page }) => {
  const { card, jpeg } = await maskedJpeg(page, Buffer.from([255]));

  await expect(card.getByRole('img')).toBeVisible();
  await expect(card.getByText('Transparency is left out.')).toBeVisible();
  await expect(card.getByRole('button', PNG_BUTTON)).toBeDisabled();
  const saved = await savedFile(page, card.getByRole('button', JPEG_BUTTON));

  expect(saved).toEqual({ bytes: jpeg, filename: 'image-6-0.jpg' });
});

/** Holds JPEGs back before the browser decodes them, so a mask isn't read until `releaseJpegs`. */
const holdJpegs = async (page: Page) => {
  await page.evaluate(() => {
    const { promise, resolve } = Promise.withResolvers<void>();
    const { arrayBuffer } = Blob.prototype;

    Blob.prototype.arrayBuffer = async function (this: Blob) {
      if (this.type === 'image/jpeg') {
        await promise;
      }

      return arrayBuffer.call(this);
    };

    Object.assign(window, { release: resolve });
  });
};

const releaseJpegs = (page: Page) => {
  return page.evaluate(() => {
    return (window as unknown as { release: () => void }).release();
  });
};

test('keeps the buttons where they are when the mask turns out to be damaged', async ({ page }) => {
  await holdJpegs(page);
  const { card } = await maskedJpeg(page, Buffer.from([255]));
  const button = card.getByRole('button', JPEG_BUTTON);

  await expect(card.getByText('Only the PNG keeps the transparency.')).toBeVisible();
  await button.focus();
  const before = await button.boundingBox();

  await releaseJpegs(page);
  await expect(card.getByText('Transparency is left out.')).toBeVisible();
  await expect(card.getByRole('img')).toBeVisible();
  await expect(button).toBeFocused();
  expect(await button.boundingBox()).toEqual(before);
});

test('leaves the mask out after a click for the PNG when it turns out to be damaged', async ({ page }) => {
  await page.setViewportSize({ height: 900, width: 390 });
  await holdJpegs(page);
  const { card, jpeg } = await maskedJpeg(page, Buffer.from([255]));

  const mask = page.getByRole('article', { name: /\b7 0 obj$/ });
  const places = async () => {
    return [await card.boundingBox(), await card.getByRole('button', JPEG_BUTTON).boundingBox(), await mask.boundingBox()];
  };

  await centre(card.getByRole('button', PNG_BUTTON));
  const before = await places();

  await card.getByRole('button', PNG_BUTTON).press('Enter');
  await expect(card.getByRole('button', { exact: true, name: 'Exporting image…' })).toBeFocused();
  // The shorter label would leave room for the second button beside the first.
  expect(await places()).toEqual(before);
  await releaseJpegs(page);
  await expect(card.getByText('Transparency is left out.')).toBeVisible();
  await expect(card.getByRole('img')).toBeVisible();
  await expect(card.getByRole('button', PNG_BUTTON)).toBeDisabled();
  await expect(card.getByRole('button', PNG_BUTTON)).toBeFocused();
  await expect(card.getByRole('alert')).toHaveText("Download failed: nothing was saved, because the PNG couldn't be made.");
  expect(await places()).toEqual(before);
  expect((await savedFile(page, card.getByRole('button', JPEG_BUTTON))).bytes).toEqual(jpeg);
});

test('keeps the tabs of an opened image where they are when its mask turns out to be damaged', async ({ page }) => {
  await page.setViewportSize({ height: 900, width: 390 });
  await holdJpegs(page);
  const { card } = await maskedJpeg(page, Buffer.from([255]));
  const inspector = documentInspection(page);
  const tabs = inspector.getByRole('tablist');

  await card.getByRole('button', { exact: true, name: '6 0 obj' }).click();
  await expect(inspector.getByText('Only the PNG keeps the transparency.')).toBeVisible();
  const before = await tabs.boundingBox();

  await releaseJpegs(page);
  await expect(inspector.getByText('Transparency is left out.')).toBeVisible();
  await expect(inspector.getByRole('img', { name: /^Image object/ })).toBeVisible();
  expect(await tabs.boundingBox()).toEqual(before);
});

test('keeps both buttons and the size line after a one-off canvas failure', async ({ page }) => {
  await page.evaluate(() => {
    const toBlob = HTMLCanvasElement.prototype.toBlob;
    let failures = 1;

    HTMLCanvasElement.prototype.toBlob = function (this: HTMLCanvasElement, callback, ...rest) {
      // Only the PNG of the whole image, so the photo can still be made.
      if (this.width === 200 && !rest.includes('image/jpeg') && failures-- > 0) {
        callback(null);

        return;
      }

      toBlob.call(this, callback, ...rest);
    };
  });

  const { card, jpeg } = await maskedJpeg(page);
  const size = card.locator('[data-image-file-size]');

  await expect(card).toContainText('No preview: The browser could not encode a PNG.');
  expect((await savedFile(page, card.getByRole('button', JPEG_BUTTON))).bytes).toEqual(jpeg);
  await expect(size).toContainText('Download size unavailable');
  expect((await savedFile(page, card.getByRole('button', PNG_BUTTON))).filename).toBe('image-6-0.png');
  await expect(size).toContainText('Download: ');
});

for (const width of [320, 390, 900]) {
  test(`gives the two buttons of a JPEG with a mask 44px tap areas at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ height: 900, width });
    const { card } = await maskedJpeg(page);

    await centre(card);
    await expect(card.getByRole('img')).toBeVisible();

    for (const name of [PNG_BUTTON, JPEG_BUTTON]) {
      const button = card.getByRole('button', name);

      await centre(button);
      expect.soft((await tapArea(button)).side).toBeGreaterThanOrEqual(TAP_AREA);
      await expectWholeWidth(button);
      const box = (await button.boundingBox())!;

      expect.soft(box.x + box.width).toBeLessThanOrEqual(width);
    }
  });
}

/**
 * The faults in a picture of the squares behind an image, 16 CSS pixels wide, where a dark square starts at `corner` in its own pixels.
 * Browsers can soften the edges of the squares by a pixel on each side. So a pixel near an edge only has to match the middle of that
 * edge, which part of a dotted line doesn't. The pixels near a corner aren't checked.
 */
const squareFaults = async (page: Page, png: Buffer, corner: number, scale: number) => {
  const [side, square] = [16 * scale, 8 * scale];
  const { pixels, size } = await pngPixels(
    page,
    png,
    Array.from({ length: side * side }, (_, index) => {
      return [index % side, Math.floor(index / side)];
    })
  );
  const place = (index: number) => {
    const offset = index + 0.5 - corner;
    const number = Math.floor(offset / square);
    const within = offset - number * square;

    // The browser can also move the squares by half a pixel, to start on a whole one.
    return { edge: Math.min(within, square - within) < 2, middle: Math.floor(corner + (number + 0.5) * square), number };
  };

  expect(size).toEqual([side, side]);

  return pixels.flatMap((pixel, index) => {
    const [x, y] = [index % side, Math.floor(index / side)];
    const [column, row] = [place(x), place(y)];

    if (column.edge && row.edge) {
      return [];
    }

    const red = (column.number + row.number) % 2 === 0 ? 118 : 134;
    const expected = column.edge ? pixels[row.middle * side + x] : row.edge ? pixels[y * side + column.middle] : [red, red - 10, red + 9];
    const matches = [0, 1, 2].every((channel) => {
      return Math.abs(pixel[channel] - expected[channel]) <= 2;
    });

    return matches ? [] : [`${x},${y}: ${pixel.join(' ')}`];
  });
};

for (const scale of [1, 2, 3]) {
  test.describe(`on a screen with a pixel ratio of ${scale}`, () => {
    test.use({ deviceScaleFactor: scale });

    test('shows a shape without colours against flat squares, wherever it is', async ({ page }) => {
      const resources = await openResources(
        page,
        imageExportPdf({
          more: [[7, imageStream('/Width 8 /Height 1 /ImageMask true', Buffer.from([0x0f]))]],
        }).bytes,
        /^Images 2$/
      );
      const card = resources.getByRole('article', { name: /\b7 0 obj$/ });
      const picture = card.getByRole('img');

      await expect(card.getByText('It has no colour of its own')).toHaveCount(1);
      // The picture loads once it's in view.
      await centre(card);
      await centre(picture);

      for (const colorScheme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme });
        await expect(page.locator('html')).toHaveCSS('color-scheme', colorScheme);

        for (const fraction of [0, 0.25, 0.5, 0.75]) {
          // Moves the picture to the fraction of a pixel, whatever the text above it does.
          const corner = await picture.evaluate((element, wanted) => {
            element.style.position = 'relative';
            element.style.left = '0px';
            element.style.top = '0px';
            const { left, top } = element.getBoundingClientRect();

            element.style.left = `${Math.ceil(left) - left + wanted}px`;
            element.style.top = `${Math.ceil(top) - top + wanted}px`;
            const box = element.getBoundingClientRect();

            return { x: box.left + element.clientLeft, y: box.top + element.clientTop };
          }, fraction);
          const [x, y] = [Math.round(corner.x - fraction), Math.round(corner.y - fraction)];

          expect(corner.x - x).toBeCloseTo(fraction, 1);
          expect(corner.y - y).toBeCloseTo(fraction, 1);

          // The shape is one row across the middle, so above it there are only the squares.
          // The squares are an image of their own, which can load after the picture.
          await expect
            .poll(
              async () => {
                const squares = await page.screenshot({ clip: { height: 16, width: 16, x: x + 16, y: y + 16 } });

                return squareFaults(page, squares, fraction * scale, scale);
              },
              { message: `${colorScheme} mode, ${fraction} of a pixel` }
            )
            .toEqual([]);
        }
      }

      await expect(resources.getByRole('article', { name: /\b6 0 obj$/ }).getByRole('img')).toHaveCSS('background-image', 'none');
      const { bytes } = await savedFile(page, card.getByRole('button', { exact: true, name: 'Download image' }));
      const { pixels } = await pngPixels(page, bytes, [
        [0, 0],
        [7, 0],
      ]);

      expect(pixels).toEqual([
        [0, 0, 0, 255],
        [0, 0, 0, 0],
      ]);
    });
  });
}

test('says an image cannot be saved when it has no preview and its data cannot be read', async ({ page }) => {
  const resources = await openResources(
    page,
    imageExportPdf({ data: Buffer.from('nothing'), extra: '/Decode [1 0 1 0 1 0]', filter: 'DCTDecode', height: 1, width: 1 }).bytes,
    /^Images 1$/
  );

  await expect(resources.getByText("This image can't be previewed or saved: its data isn't a JPEG file.")).toBeVisible();
  await expect(resources.getByText('you can save this image')).toHaveCount(0);
  await expect(resources.getByRole('button', { exact: true, name: 'Download image' })).toBeDisabled();
});

test('gives one plain reason for a cut-off JPEG and still saves it', async ({ page }) => {
  const whole = await photo(page, 200, 100);
  const jpeg = whole.subarray(0, whole.length - 20);
  const resources = await openResources(
    page,
    imageExportPdf({ data: jpeg, filter: 'DCTDecode', height: 100, width: 200 }).bytes,
    /^Images 1$/
  );

  await expect(resources.getByText('No preview, but you can save this image: its data is cut off or damaged.')).toBeVisible();
  await expect(resources.getByText('its data is cut off or damaged')).toHaveCount(1);
  await expect(resources.getByRole('img')).toHaveCount(0);
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    resources.getByRole('button', { exact: true, name: 'Download image' }).click(),
  ]);

  expect(download.suggestedFilename()).toBe('image-6-0.jpg');
});

test('skips the images of cards that are scrolled past, and reads none twice', async ({ page }) => {
  const count = 40;
  const bytes = classicPdf([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>'],
    ...Array.from({ length: count }, (_, index) => {
      return [index + 4, imageObject('/Width 1 /Height 1', 'abc')] as [number, Buffer];
    }),
  ]).bytes;

  await page.evaluate(() => {
    const target = window as typeof window & { imageReads: string[] };
    const postMessage = Worker.prototype.postMessage;

    target.imageReads = [];
    Worker.prototype.postMessage = function (message) {
      if (message?.purpose === 'image') {
        target.imageReads.push(message.objectId);
      }

      postMessage.call(this, message, []);
    };
  });

  // Holds the first image, so the queue is still waiting when the cards go past.
  await holdStreams(page, 'image');
  const resources = await openResources(page, bytes, /^Images 40$/);

  await expect(resources.getByText('Loading image preview…').first()).toBeVisible();

  for (let index = 0; index < count; index += 2) {
    await resources.getByRole('article').nth(index).scrollIntoViewIfNeeded();
  }

  const last = resources.getByRole('article').last();

  await last.scrollIntoViewIfNeeded();
  await releaseStreams(page);
  await expect(last.getByRole('img')).toBeVisible();
  expect(
    await page.evaluate(() => {
      return (window as typeof window & { imageReads: string[] }).imageReads.length;
    })
  ).toBeLessThan(15);

  // A card that was skipped loads when it is back in view.
  const skipped = resources.getByRole('article').nth(20);

  await skipped.scrollIntoViewIfNeeded();
  await expect(skipped.getByRole('img')).toBeVisible();

  // The first image was already being read when its card went out of view, so it isn't read again.
  await resources.getByRole('article').first().scrollIntoViewIfNeeded();
  await expect(resources.getByRole('article').first().getByRole('img')).toBeVisible();
  const ids = await page.evaluate(() => {
    return (window as typeof window & { imageReads: string[] }).imageReads;
  });

  expect(new Set(ids).size).toBe(ids.length);
});

/** Resizes across 900px and waits for the panes of the new layout. */
const crossTo = async (page: Page, width: number) => {
  await page.setViewportSize({ height: page.viewportSize()!.height, width });
  await expect(page.locator(`[data-workspace="${width > 900 ? 'desktop' : 'mobile'}"]`)).toBeVisible();
};

for (const { category, item, kind, object } of [
  { category: /^Attachments 2$/, item: /\b5 0 obj$/, kind: 'attachment', object: '5 0 obj' },
  { category: /^Fonts 2$/, item: /\b9 0 obj$/, kind: 'font', object: '9 0 obj' },
  { category: /^Images 3$/, item: /\b4 0 obj$/, kind: 'image', object: '4 0 obj' },
]) {
  for (const view of ['Resources', 'the object inspector']) {
    test(`keeps ${kind === 'font' ? 'a' : 'an'} ${kind} download error in ${view} when a resize crosses 900px`, async ({ page }) => {
      // Tall enough to show every image, because a background export waits until its image is in view.
      await page.setViewportSize({ height: 2200, width: 1440 });

      const resources = await openResources(page, kind === 'image' ? imagePreviewsPdf() : brokenDownloadsPdf(), category);
      let row = resources.getByRole('article', { name: item });

      // Every background export is done, so only the click below meets the canvas that can't encode.
      if (kind === 'image') {
        await expect(resources.getByRole('img')).toHaveCount(2);
        await expect(resources.getByText('No preview, but you can save this image: its data is cut off or damaged.')).toBeVisible();
      }

      if (view !== 'Resources') {
        await row.getByRole('button', { exact: true, name: object }).click();
        row = documentInspection(page);
        await expect(row.getByRole('heading', { level: 1 })).toContainText(object);
      }

      const alert = row.getByRole('alert');

      // The object inspector exports the image again.
      if (kind === 'image') {
        await expect(row.getByText(/^Download: /)).toBeVisible();
        await failNextExport(page);
      }

      await row.getByRole('button', { exact: true, name: `Download ${kind}` }).click();

      const error = `Download failed: ${kind === 'image' ? 'The browser could not encode a PNG.' : UNSUPPORTED_FILTER}`;

      await expect(alert).toHaveText(error);

      for (const width of [390, 1440, 390]) {
        await crossTo(page, width);
        await expect(alert).toHaveText(error);
      }
    });
  }
}

test('keeps a full download error open when a resize crosses 900px', async ({ page }) => {
  await page.setViewportSize({ height: 1000, width: 390 });

  const resources = await openResources(page, brokenDownloadsPdf(), /^Attachments 2$/);
  const button = resources.getByRole('button', { exact: true, name: 'Download attachment' }).first();
  const toggle = resources.getByRole('button', { exact: true, name: 'Full error' });

  await button.click();
  await toggle.click();

  for (const width of [1440, 390]) {
    await crossTo(page, width);
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  }

  // Collapsing it keeps the same button, so keyboard focus stays there.
  await pressButton(toggle);
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(toggle).toBeFocused();

  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await button.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
});

test('keeps a download error across panes, a selected byte and Back', async ({ page }) => {
  const resources = await openResources(page, brokenDownloadsPdf(), /^Attachments 2$/);
  const alert = resources.getByRole('alert');

  await resources.getByRole('button', { exact: true, name: 'Download attachment' }).first().click();
  await expect(alert).toHaveText(`Download failed: ${UNSUPPORTED_FILTER}`);

  // A byte outside every object opens its range as a new visit to Resources.
  await page.getByRole('button', { name: 'Offset 0,' }).click();
  await expect(documentInspection(page).getByRole('status').filter({ hasText: 'has no known containing object' })).toBeVisible();
  await expect(alert).toBeVisible();

  await resources.getByRole('button', { exact: true, name: '5 0 obj' }).click();
  await expect(documentInspection(page).getByRole('heading', { level: 1 })).toContainText('5 0 obj');
  await expect(documentInspection(page).getByRole('alert')).toHaveCount(0);
  await page.getByRole('button', { exact: true, name: 'Back' }).click();
  await expect(alert).toBeVisible();

  await crossTo(page, 390);
  await phonePane(page, 'Explorer').click();
  await expect(resources).toHaveCount(0);
  await phonePane(page, 'Inspector').click();
  await expect(alert).toBeVisible();
});

test('keeps a download error in the object inspector when the tab changes', async ({ page }) => {
  const resources = await openResources(page, brokenDownloadsPdf(), /^Attachments 2$/);

  await resources.getByRole('button', { exact: true, name: '5 0 obj' }).click();

  const inspection = documentInspection(page);
  const alert = inspection.getByRole('alert');

  await inspection.getByRole('button', { exact: true, name: 'Download attachment' }).click();
  await expect(alert).toHaveText(`Download failed: ${UNSUPPORTED_FILTER}`);
  await inspection.getByRole('tab', { name: 'Source' }).click();
  await expect(inspection.getByRole('tab', { name: 'Source' })).toHaveAttribute('aria-selected', 'true');
  await expect(alert).toBeVisible();
  await crossTo(page, 390);
  await expect(alert).toBeVisible();
  await crossTo(page, 1440);
  await page.getByRole('button', { exact: true, name: 'Back' }).click();
  await expect(inspection.getByRole('tab', { name: 'Source' })).toHaveAttribute('aria-selected', 'false');
  await expect(alert).toBeVisible();
});

test('keeps an executable file warning open without taking focus when a resize crosses 900px', async ({ page }) => {
  const resources = await openResources(page, embeddedFilesPdf({ name: 'report.exe' }).bytes, /^Attachments/);
  const list = resources.getByRole('region', { name: 'Embedded file downloads' }).filter({ hasText: 'report.exe' });
  const warning = list.getByRole('alert');
  const cancel = list.getByRole('button', { exact: true, name: 'Cancel' });
  const byte = page.getByRole('button', { name: 'Offset 0,' });

  await list.getByRole('button', { exact: true, name: 'Download attachment' }).click();
  await expect(cancel).toBeFocused();
  await byte.focus();

  // With focus in the bytes, a narrow window shows that pane.
  await crossTo(page, 390);
  await expect(byte).toBeFocused();
  await crossTo(page, 1440);
  await expect(warning).toContainText('report.exe is a .exe file');
  await expect(byte).toBeFocused();

  await cancel.click();
  await expect(warning).toHaveCount(0);
  await expect(list.getByRole('button', { exact: true, name: 'Download attachment' })).toBeFocused();
});

/** One download of each kind that works and one that fails, with the parser's replies held until `releaseStreams`. */
const runningDownloads: {
  category: RegExp;
  error: string;
  failing: RegExp;
  filename: string;
  kind: 'attachment' | 'font' | 'image';
  working: RegExp;
}[] = [
  {
    category: /^Attachments 2$/,
    error: UNSUPPORTED_FILTER,
    failing: /\b5 0 obj$/,
    filename: 'valid.txt',
    kind: 'attachment',
    working: /\b6 0 obj$/,
  },
  { category: /^Fonts 2$/, error: UNSUPPORTED_FILTER, failing: /\b9 0 obj$/, filename: 'Valid.ttf', kind: 'font', working: /\b10 0 obj$/ },
  {
    category: /^Images 3$/,
    error: 'The browser could not encode a PNG.',
    failing: /\b4 0 obj$/,
    filename: 'image-4-0.png',
    kind: 'image',
    working: /\b4 0 obj$/,
  },
];

const startHeldDownload = async (
  page: Page,
  { category, kind }: (typeof runningDownloads)[number],
  item: RegExp,
  press?: (button: Locator) => Promise<void>
) => {
  const resources = await openResources(page, kind === 'image' ? imagePreviewsPdf() : brokenDownloadsPdf(), category);
  const row = resources.getByRole('article', { name: item });

  // Every background export is done, so only the click below is held.
  if (kind === 'image') {
    await expect(resources.getByRole('img')).toHaveCount(2);
    await expect(resources.getByText('No preview, but you can save this image: its data is cut off or damaged.')).toBeVisible();
  }

  await holdStreams(page, kind === 'image' ? 'image' : 'download');
  const button = row.getByRole('button', { exact: true, name: `Download ${kind}` });

  await (press ? press(button) : button.click());
  await expect(row.getByRole('button', { name: kind === 'image' ? 'Exporting image…' : 'Extracting…' })).toBeDisabled();

  return { resources, row };
};

for (const running of runningDownloads) {
  test(`keeps focus on the button of a running ${running.kind} download and after it`, async ({ page }) => {
    await page.setViewportSize({ height: 2200, width: 1440 });

    const { row } = await startHeldDownload(page, running, running.working, (target) => {
      return target.press('Enter');
    });

    const button = row.getByRole('button', { name: /^(?:Download|Exporting|Extracting)/ }).first();

    await expect(button).toBeFocused();
    // It can't be used again, which would save a second file.
    await page.keyboard.press('Enter');
    const files: string[] = [];

    page.on('download', (download) => {
      files.push(download.suggestedFilename());
    });

    // Enter is held, so it repeats while the button is busy and after that.
    await page.keyboard.down('Enter');
    await releaseStreams(page);
    await expect(button).toBeEnabled();
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    await waitFrames(page);
    await expect(button).toBeEnabled();
    await expect(button).toBeFocused();
    await expect
      .poll(() => {
        return files;
      })
      .toEqual([running.filename]);
    await page.keyboard.press('Tab');
    await expect(button).not.toBeFocused();
    await expect(page.locator(':focus')).toHaveCount(1);
  });
}

for (const colorScheme of ['light', 'dark'] as const) {
  for (const running of runningDownloads) {
    test(`keeps focus through a double-click on a ${running.kind} download in ${colorScheme} mode`, async ({ page }) => {
      await page.emulateMedia({ colorScheme });
      await page.setViewportSize({ height: 2200, width: 1440 });

      const files: string[] = [];

      page.on('download', (download) => {
        files.push(download.suggestedFilename());
      });

      // The second click lands on the busy button.
      const { row } = await startHeldDownload(page, running, running.working, async (target) => {
        await target.focus();
        const { height, width, x, y } = (await target.boundingBox())!;

        await page.mouse.dblclick(x + width / 2, y + height / 2);
      });

      const button = row.getByRole('button', { name: /^(?:Download|Exporting|Extracting)/ }).first();
      const look = () => {
        return button.evaluate(async (element) => {
          await Promise.all(
            element.getAnimations().map((animation) => {
              return animation.finished;
            })
          );
          const { backgroundColor, color, translate } = getComputedStyle(element);

          return { backgroundColor, color, moved: translate !== 'none' && !/^0px(?: 0px)?$/.test(translate) };
        });
      };

      await expect(button).toBeFocused();
      await page.mouse.move(0, 0);
      const before = await look();
      const { height, width, x, y } = (await button.boundingBox())!;

      await page.mouse.move(x + width / 2, y + height / 2);
      expect(await look()).toEqual(before);
      await page.mouse.down();
      expect(await look()).toEqual(before);
      await page.mouse.up();
      await expect(button).toBeFocused();
      await releaseStreams(page);
      await expect(button).toBeEnabled();
      await expect(button).toBeFocused();
      await waitFrames(page);
      await expect
        .poll(() => {
          return files;
        })
        .toEqual([running.filename]);
    });
  }
}

for (const [from, to] of [
  [1440, 390],
  [390, 1440],
]) {
  for (const running of runningDownloads) {
    test(`saves a running ${running.kind} download when a resize goes from ${from}px to ${to}px`, async ({ page }) => {
      // Tall enough to show every image, because a background export waits until its image is in view.
      await page.setViewportSize({ height: 2200, width: from });

      const { row } = await startHeldDownload(page, running, running.working);

      await crossTo(page, to);

      const [download] = await Promise.all([page.waitForEvent('download'), releaseStreams(page)]);

      expect(download.suggestedFilename()).toBe(running.filename);
      await expect(row.getByRole('button', { exact: true, name: `Download ${running.kind}` })).toBeEnabled();
      await expect(row.getByRole('alert')).toHaveCount(0);
    });

    test(`shows why a running ${running.kind} download failed when a resize goes from ${from}px to ${to}px`, async ({ page }) => {
      await page.setViewportSize({ height: 2200, width: from });

      const { row } = await startHeldDownload(page, running, running.failing);

      await crossTo(page, to);

      if (running.kind === 'image') {
        await failNextExport(page);
      }

      await releaseStreams(page);
      await expect(row.getByRole('alert')).toHaveText(`Download failed: ${running.error}`);
    });
  }
}

test('saves a running download when a resize to 390px shows the bytes instead', async ({ page }) => {
  const [attachment] = runningDownloads;
  const { row } = await startHeldDownload(page, attachment, attachment.working);

  await page.getByRole('button', { name: 'Offset 0,' }).focus();
  await crossTo(page, 390);
  await expect(hexViewport(page)).toBeVisible();
  await expect(row).toBeHidden();

  const [download] = await Promise.all([page.waitForEvent('download'), releaseStreams(page)]);

  expect(download.suggestedFilename()).toBe(attachment.filename);
});

for (const [from, to] of [
  [1440, 390],
  [390, 1440],
]) {
  for (const opens of ['another object', 'another PDF after closing this one']) {
    test(`cancels a running download after a resize from ${from}px to ${to}px when the reader opens ${opens}`, async ({ page }) => {
      await page.setViewportSize({ height: 1000, width: from });
      const [attachment] = runningDownloads;
      const { resources } = await startHeldDownload(page, attachment, attachment.working);
      const saves = await countSaves(page);

      await crossTo(page, to);

      if (opens === 'another object') {
        await resources.getByRole('button', { exact: true, name: '5 0 obj' }).click();
        await expect(documentInspection(page).getByRole('heading', { level: 1 })).toContainText('5 0 obj');
        await releaseStreams(page);
        // The parser answers in order, so the cancelled download's reply has arrived once this one fails.
        await documentInspection(page).getByRole('button', { exact: true, name: 'Download attachment' }).click();
        await expect(documentInspection(page).getByRole('alert')).toHaveText(`Download failed: ${UNSUPPORTED_FILTER}`);
      } else {
        await page.getByRole('button', { exact: true, name: 'Close PDF' }).click();
        await releaseStreams(page);
        await openMinimal(page);
      }

      expect(await saves()).toBe(0);
    });
  }
}

/** Each choice in the Inspector that belongs to the view itself. `choose` makes it and returns a check that it still holds. */
const inspectorChoices: { choose: (page: Page) => Promise<() => Promise<void>>; name: string }[] = [
  {
    choose: async (page) => {
      const zoom = documentInspection(page).getByText('125%', { exact: true });

      await openMinimal(page);
      await documentInspection(page).getByRole('button', { exact: true, name: 'Page preview' }).click();
      await documentInspection(page).getByRole('button', { exact: true, name: 'Zoom in preview' }).click();

      return () => {
        return expect(zoom).toBeVisible();
      };
    },
    name: 'the preview zoom',
  },
  {
    choose: async (page) => {
      const object = documentInspection(page).locator('details').filter({ hasText: 'Expand 2 0 inline' }).first();

      await openMinimal(page);
      await openFirstPage(page).click();
      await object.getByText('Expand 2 0 inline', { exact: true }).click();

      return () => {
        return expect(object).toHaveAttribute('open', '');
      };
    },
    name: 'an object expanded inline',
  },
  {
    choose: async (page) => {
      const decoded = documentInspection(page).getByRole('tabpanel', { exact: true, name: 'Decoded' });

      await openMinimal(page);
      await openFirstPage(page).click();
      await documentInspection(page).getByRole('button', { exact: true, name: '4 0 R' }).first().click();
      await documentInspection(page).getByRole('tab', { exact: true, name: 'Decoded' }).click();
      await decoded.getByRole('button', { exact: true, name: 'Decoded byte text' }).click();

      return () => {
        return expect(decoded.locator('pre')).toContainText('/F1 24 Tf');
      };
    },
    name: 'Decoded byte text',
  },
  {
    choose: async (page) => {
      const differences = documentInspection(page).getByRole('checkbox', { name: 'Show differences only' });

      await openMinimal(page);
      await openFirstPage(page).click();
      await documentInspection(page).getByRole('button', { exact: true, name: 'Pin to compare' }).click();
      await documentInspection(page).getByRole('button', { exact: true, name: '4 0 R' }).first().click();
      await differences.check();

      return () => {
        return expect(differences).toBeChecked();
      };
    },
    name: 'Show differences only',
  },
  {
    choose: async (page) => {
      await page.getByLabel('Open local PDF').setInputFiles({
        buffer: Buffer.from(actionsPdf().bytes),
        mimeType: 'application/pdf',
        name: 'actions.pdf',
      });
      await expect(page.getByRole('heading', { exact: true, name: 'Document overview' })).toBeVisible();
      await chooseSection(page, /^Actions/);
      await documentInspection(page).getByRole('button', { exact: true, name: 'Show decoded script' }).first().click();

      return () => {
        return expect(documentInspection(page).getByLabel('Decoded script from 14 0 obj')).toContainText('app.alert("Sample script text.');
      };
    },
    name: 'a decoded script',
  },
  {
    choose: async (page) => {
      const password = documentInspection(page).getByLabel('PDF password', { exact: true });

      await page.getByLabel('Open local PDF').setInputFiles(resolve('tests/fixtures/encryption/AES-256-password.pdf'));
      await password.fill('sec');

      return () => {
        return expect(password).toHaveValue('sec');
      };
    },
    name: 'a password that is not submitted',
  },
];

for (const { choose, name } of inspectorChoices) {
  for (const [from, to] of [
    [1440, 390],
    [390, 1440],
  ]) {
    test(`keeps ${name} when a resize goes from ${from}px to ${to}px and back`, async ({ page }) => {
      await page.setViewportSize({ height: 1000, width: from });

      const expectKept = await choose(page);

      await expectKept();

      for (const width of [to, from]) {
        await crossTo(page, width);
        await expectKept();
      }
    });
  }
}

test('clears a typed password after a resize across 900px when the PDF is unlocked or closed', async ({ page }) => {
  const file = resolve('tests/fixtures/encryption/AES-256-password.pdf');
  const password = page.getByLabel('PDF password', { exact: true });

  await page.getByLabel('Open local PDF').setInputFiles(file);
  await password.fill('sec');
  await crossTo(page, 390);
  await expect(password).toHaveValue('sec');
  await page.getByRole('button', { exact: true, name: 'Close PDF' }).click();
  await page.getByLabel('Open local PDF').setInputFiles(file);
  await expect(password).toHaveValue('');

  await password.fill('secret');
  await crossTo(page, 1440);
  await password.press('Enter');
  await expect(page.getByRole('status').filter({ hasText: 'Encrypted PDF unlocked locally' })).toBeVisible();
  await crossTo(page, 390);
  await expect(password).toHaveCount(0);
});

for (const [from, to] of [
  [1440, 390],
  [390, 1440],
]) {
  for (const pane of ['Explorer', 'Inspector']) {
    test(`keeps keyboard focus in the ${pane} when a resize goes from ${from}px to ${to}px and back`, async ({ page }) => {
      await page.setViewportSize({ height: 1000, width: from });
      await openMinimal(page);

      if (from === 390) {
        await phonePane(page, pane).click();
      }

      const sections = page.getByRole('navigation', { name: 'Document sections' });
      const control = pane === 'Explorer' ? sections.getByRole('button', { name: /^Pages/ }) : openFirstPage(page);
      const previous =
        pane === 'Explorer'
          ? sections.getByRole('button', { exact: true, name: 'Document catalogue' })
          : documentInspection(page).getByRole('button', { exact: true, name: 'Document catalogue' });
      const next =
        pane === 'Explorer'
          ? sections.getByRole('button', { name: /^Resources/ })
          : documentInspection(page).getByRole('button', { exact: true, name: 'Page preview' });

      // Tab, because a browser can treat focus from a script as a pointer's.
      await previous.focus();
      await tabToNextControl(page);
      await expect(control).toBeFocused();

      for (const width of [to, from]) {
        await crossTo(page, width);
        await expect(control).toBeVisible();
        await expect(control).toBeFocused();
      }

      await crossTo(page, to);
      await tabToNextControl(page);
      await expect(next).toBeFocused();
    });
  }
}

/** Long enough for a scroll to be reported, and for the panes to reach their widths, which is when a view would move. */
const waitFrames = (page: Page) => {
  return page.evaluate(async () => {
    for (let frame = 0; frame < 10; frame += 1) {
      await new Promise(requestAnimationFrame);
    }
  });
};

for (const [from, to] of [
  [1440, 390],
  [390, 1440],
]) {
  test(`keeps a long view's scroll position when a resize goes from ${from}px to ${to}px and back`, async ({ page }) => {
    await page.setViewportSize({ height: 700, width: from });
    const stream = 'BT /F1 12 Tf 10 10 Td (Hello) Tj ET q 1 0 0 1 0 0 cm Q\n'.repeat(150);
    const fixture = classicPdf([
      [1, '<< /Type /Catalog /Pages 2 0 R >>'],
      [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
      [3, '<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>'],
      [4, `<< /Length ${stream.length} >>\nstream\n${stream}endstream`],
    ]);

    await page.getByLabel('Open local PDF').setInputFiles({
      buffer: Buffer.from(fixture.bytes),
      mimeType: 'application/pdf',
      name: 'long-stream.pdf',
    });
    await openFirstPage(page).click();
    await documentInspection(page).getByRole('button', { exact: true, name: '4 0 R' }).first().click();
    await documentInspection(page).getByRole('tab', { exact: true, name: 'Decoded' }).click();

    // Each instruction wraps in a narrow pane, so the browser's scroll anchoring would move the view.
    const decoded = documentInspection(page).getByRole('tabpanel', { exact: true, name: 'Decoded' });

    await expect(decoded).toContainText('Show a text string');

    await decoded.evaluate((element) => {
      element.scrollTop = 20_000;
    });

    await expect
      .poll(() => {
        return scrollTopOf(decoded);
      })
      .toBe(20_000);

    await waitFrames(page);

    for (const width of [to, from]) {
      await crossTo(page, width);
      await waitFrames(page);
      expect(await scrollTopOf(decoded)).toBe(20_000);
    }
  });
}

/** Opens page 1's object from the Explorer's list and returns the view that holds its heading, tabs and tab content. */
const openListedPage = async (page: Page) => {
  await openMinimal(page);

  if (page.viewportSize()!.width < 901) {
    await phonePane(page, 'Explorer').click();
  }

  await page
    .locator('[data-object-list]')
    .getByRole('button', { name: /\b3 0 obj/ })
    .click();
  await expect(documentInspection(page).getByRole('heading', { level: 1 })).toContainText('3 0 obj');

  return page.getByRole('region', { exact: true, name: 'Object inspector' });
};

const setScrollTop = async (area: Locator, top: number) => {
  await area.evaluate((element, value) => {
    element.scrollTop = value;
  }, top);

  await expect
    .poll(() => {
      return scrollTopOf(area);
    })
    .toBe(top);
};

for (const { height, width } of [
  { height: 390, width: 844 },
  { height: 360, width: 1440 },
]) {
  test(`scrolls to an object's tab content and back to its heading at ${width} × ${height}`, async ({ browserName, page }) => {
    await page.setViewportSize({ height, width });
    const view = await openListedPage(page);
    const box = (await view.boundingBox())!;

    const wheelTo = async (target: Locator, distance: number) => {
      await expect(async () => {
        await page.mouse.wheel(0, distance);
        await expect(target).toBeInViewport({ ratio: 0.9, timeout: 150 });
        // Firefox keeps sending the wheel to the area it scrolled last until the wheel has rested for 1.5 seconds.
      }).toPass({ intervals: [browserName === 'firefox' ? 1600 : 100] });
    };

    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await wheelTo(view.getByRole('button', { name: /^Pages · 2 0 obj/ }), 300);
    await expect(view.getByRole('tab', { exact: true, name: 'Properties' })).toBeInViewport({ ratio: 0.9 });
    await wheelTo(view.getByRole('heading', { level: 1 }), -300);
    expect(await scrollTopOf(view.getByRole('tabpanel'))).toBe(0);
  });
}

test('keeps an object heading and tabs in place while its tab content scrolls at 1440 × 900', async ({ page }) => {
  await page.setViewportSize({ height: 900, width: 1440 });
  const view = await openListedPage(page);
  const fixedParts = [view.getByRole('heading', { level: 1 }), view.getByRole('tablist')];
  const places = () => {
    return Promise.all(
      fixedParts.map((part) => {
        return part.boundingBox();
      })
    );
  };

  const before = await places();

  await setScrollTop(view.getByRole('tabpanel'), 100);
  expect(await places()).toEqual(before);
  expect(
    await view.evaluate((element) => {
      return element.scrollHeight - element.clientHeight;
    })
  ).toBe(0);
});

test('starts each object at its heading in a short window, and keeps the place on a tab change and Back', async ({ page }) => {
  await page.setViewportSize({ height: 360, width: 1440 });
  const view = await openListedPage(page);

  await setScrollTop(view, 150);
  await view.getByRole('tab', { exact: true, name: 'Source' }).click();
  await expect(view.getByRole('tabpanel', { exact: true, name: 'Source' })).toBeVisible();
  expect(await scrollTopOf(view)).toBe(150);

  await page
    .locator('[data-object-list]')
    .getByRole('button', { name: /\b4 0 obj/ })
    .click();
  await expect(view.getByRole('heading', { level: 1 })).toContainText('4 0 obj');
  expect(await scrollTopOf(view)).toBe(0);

  await toolbarButton(page, 'Back').click();
  await expect(view.getByRole('heading', { level: 1 })).toContainText('3 0 obj');
  expect(await scrollTopOf(view)).toBe(150);
});

for (const [from, to] of [
  [1440, 844],
  [844, 1440],
]) {
  test(`keeps a short object view's scroll positions when a resize goes from ${from}px to ${to}px and back`, async ({ page }) => {
    await page.setViewportSize({ height: 390, width: from });
    const view = await openListedPage(page);
    const panel = view.getByRole('tabpanel');

    await setScrollTop(view, 100);
    await setScrollTop(panel, 200);
    await waitFrames(page);

    for (const width of [to, from]) {
      await crossTo(page, width);
      await waitFrames(page);
      expect(await scrollTopOf(view)).toBe(100);
      expect(await scrollTopOf(panel)).toBe(200);
    }
  });
}

/** The minimal sample with a wrong startxref, so its structure is recovered, and a name that doesn't fit the header. */
const openShortPreview = async (page: Page) => {
  const minimal = await readFile(samplePath('minimal.pdf'), 'latin1');

  await page.goto('/');
  await openBytes(page, `${'quarterly-report-'.repeat(8)}.pdf`, Buffer.from(minimal.replace(/startxref\s+\d+/, 'startxref\n7'), 'latin1'));
  await openFirstPage(page).click();
  await previewButton(page).click();
  await expect(page.getByRole('group', { exact: true, name: 'Rendered page' }).getByRole('img')).toBeVisible();
};

for (const { height, width } of [
  { height: 360, width: 640 },
  { height: 450, width: 720 },
  { height: 390, width: 844 },
]) {
  test(`gives the page at least half of a ${width} × ${height} window, with every control in reach`, async ({ page }) => {
    await page.setViewportSize({ height: 1000, width });
    await openShortPreview(page);
    await page.setViewportSize({ height, width });
    const inspector = documentInspection(page);
    const area = page.getByRole('group', { exact: true, name: 'Rendered page' });
    const statusBar = page.getByRole('contentinfo');
    const controls = [
      toolbarButton(page, 'Back'),
      toolbarButton(page, 'Forward'),
      page.getByRole('textbox', { exact: true, name: 'Search document' }),
      ...['Explorer', 'Inspector', 'Original bytes'].map((name) => {
        return phonePane(page, name);
      }),
      ...[
        'Save place',
        'Pin to compare',
        'Inspect',
        'Previous preview page',
        'Next preview page',
        'Zoom out preview',
        'Zoom in preview',
      ].map((name) => {
        return inspector.getByRole('button', { exact: true, name });
      }),
      inspector.getByRole('textbox', { exact: true, name: 'Preview page number' }),
    ];
    const check = async () => {
      await expect
        .poll(async () => {
          return (await area.boundingBox())!.height;
        })
        .toBeGreaterThanOrEqual(height / 2);
      const { y: top } = (await area.boundingBox())!;

      for (const control of controls) {
        await expect(control).toBeInViewport({ ratio: 1 });
        const box = (await control.boundingBox())!;

        expect(box.y + box.height).toBeLessThanOrEqual(top);
      }
    };

    await expect(statusBar).toBeHidden();
    await check();
    await page
      .getByLabel('Open local PDF')
      .setInputFiles({ buffer: Buffer.from('Not a PDF'), mimeType: 'application/pdf', name: 'notes.pdf' });
    await expect(documentToolbar(page).getByRole('button', { exact: true, name: 'Dismiss error' })).toBeInViewport({ ratio: 1 });
    await check();

    // What the status bar says is one press away.
    await phonePane(page, 'Explorer').click();
    await expect(statusBar).toContainText('Recovered structure');
    await expect(statusBar).toBeInViewport({ ratio: 1 });
  });
}

test('leaves room for the search text in a short window with a larger browser font', async ({ browserName, page }) => {
  test.skip(browserName !== 'chromium', 'Playwright can change the browser font size only through the Chromium protocol');
  const session = await page.context().newCDPSession(page);

  await session.send('Page.setFontSizes', { fontSizes: { standard: 20 } });
  await page.setViewportSize({ height: 1000, width: 640 });
  await openShortPreview(page);
  expect(
    await page.evaluate(() => {
      return getComputedStyle(document.documentElement).fontSize;
    })
  ).toBe('20px');

  const field = page.getByRole('textbox', { exact: true, name: 'Search document' });

  await field.fill('FlateDecode');
  await field.press('Enter');
  await expect(page.getByRole('button', { exact: true, name: 'Show search results' })).toBeVisible();

  const textWidth = async (height: number, width: number) => {
    await page.setViewportSize({ height, width });
    await waitFrames(page);

    return field.evaluate((input) => {
      const style = getComputedStyle(input);

      return input.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    });
  };

  for (const { height, width } of [
    { height: 360, width: 640 },
    { height: 450, width: 720 },
  ]) {
    const tall = await textWidth(1000, width);

    expect(tall).toBeGreaterThan(150);
    expect(await textWidth(height, width)).toBe(tall);
  }
});

test('keeps the preview buttons on one row at 640 × 360 for an object opened from Resources', async ({ page }) => {
  await page.setViewportSize({ height: 1000, width: 640 });
  await page.goto('/?sample=embedded-font');
  await phonePane(page, 'Explorer').click();
  await page
    .getByRole('navigation', { name: 'Document sections' })
    .getByRole('button', { name: /^Resources/ })
    .click();
  const inspector = documentInspection(page);

  await inspector
    .getByRole('button', { name: /\b\d+ 0 obj/ })
    .first()
    .click();
  const browse = inspector.getByRole('button', { exact: true, name: 'Browse resources' });

  await expect(browse).toBeVisible();
  await previewButton(page).click();
  const area = page.getByRole('group', { exact: true, name: 'Rendered page' });

  await expect(area.getByRole('img')).toBeVisible();
  await page.setViewportSize({ height: 360, width: 640 });
  await expect(browse).toBeHidden();
  expect((await area.boundingBox())!.height).toBeGreaterThanOrEqual(180);
  await inspector.getByRole('button', { exact: true, name: 'Inspect' }).click();
  await expect(browse).toBeVisible();
});

for (const width of [500, 640]) {
  test(`keeps the header's controls centred with a full tap area at ${width} × 360`, async ({ page }) => {
    await page.setViewportSize({ height: 360, width });
    await page.goto('/');
    const header = (await page.getByRole('banner').boundingBox())!;

    for (const name of ['Open PDF', /^Switch to/]) {
      const control = page.getByRole('banner').getByRole('button', { name });
      const box = (await control.boundingBox())!;

      expect(Math.abs(box.y + box.height / 2 - (header.y + 22))).toBeLessThanOrEqual(1);
      expect(
        await control.evaluate((button) => {
          const { left, width: across } = button.getBoundingClientRect();

          return Array.from({ length: 44 }, (_, row) => {
            return button.contains(document.elementFromPoint(left + across / 2, row + 0.5));
          }).filter(Boolean).length;
        })
      ).toBeGreaterThanOrEqual(43);
    }
  });
}

test('keeps the page, zoom, place and focus when the window gets short and tall again', async ({ page }) => {
  const tall = { height: 700, width: 640 };
  const short = { height: 360, width: 640 };

  await page.setViewportSize(tall);
  await openShortPreview(page);
  const inspector = documentInspection(page);
  const area = page.getByRole('group', { exact: true, name: 'Rendered page' });
  const zoomIn = inspector.getByRole('button', { exact: true, name: 'Zoom in preview' });
  const limitations = page.getByRole('contentinfo').getByRole('link', { exact: true, name: 'Limitations' });

  await zoomIn.click();
  await expect(area.getByRole('img')).toBeVisible();
  await setScrollTop(area, 120);
  await zoomIn.focus();
  const before = await area.boundingBox();

  for (const size of [short, tall]) {
    await page.setViewportSize(size);
    await waitFrames(page);
    await expect(zoomIn).toBeFocused();
    await expect(inspector).toContainText('125%');
    await expect(inspector.getByRole('textbox', { exact: true, name: 'Preview page number' })).toHaveValue('1');
    expect(await scrollTopOf(area)).toBe(120);
  }

  expect(await area.boundingBox()).toEqual(before);

  // The status bar stays while its link has focus, so focus isn't lost.
  await limitations.focus();
  await page.setViewportSize(short);
  await waitFrames(page);
  await expect(limitations).toBeFocused();
  await area.focus();
  await expect(limitations).toBeHidden();
});

test('moves nothing above the page when the keyboard of an upright phone makes the window short', async ({ page }) => {
  await page.setViewportSize({ height: 844, width: 390 });
  await openShortPreview(page);
  const inspector = documentInspection(page);
  const parts = [
    page.getByRole('textbox', { exact: true, name: 'Search document' }),
    phonePane(page, 'Explorer'),
    inspector.getByRole('button', { exact: true, name: 'Inspect' }),
    inspector.getByRole('textbox', { exact: true, name: 'Preview page number' }),
  ];
  const places = () => {
    return Promise.all(
      parts.map((part) => {
        return part.boundingBox();
      })
    );
  };

  await parts[3].focus();
  const before = await places();

  await page.setViewportSize({ height: 400, width: 390 });
  await waitFrames(page);
  expect(await places()).toEqual(before);
  await expect(parts[3]).toBeFocused();
  await expect(page.getByRole('contentinfo')).toBeVisible();
});

test('keeps focus on the page when a resize to 390px hides the control that was clicked', async ({ page }) => {
  await page.setViewportSize({ height: 1000, width: 390 });
  await openMinimal(page);
  await openFirstPage(page).click();
  await phonePane(page, 'Explorer').click();
  await crossTo(page, 1440);

  const pin = documentInspection(page).getByRole('button', { exact: true, name: 'Pin to compare' });

  await pin.click();
  // WebKit on macOS doesn't focus a button that is clicked.
  await documentInspection(page).getByRole('button', { exact: true, name: 'Unpin' }).first().focus();
  await crossTo(page, 390);
  await expect(page.getByRole('complementary', { name: 'Structure explorer' })).toBeVisible();
  // The Explorer has no title or opened view to focus.
  await expect(documentToolbar(page)).toBeFocused();
});

test('shows the object clicked in the Explorer when a resize crosses 900px', async ({ page }) => {
  await page.setViewportSize({ height: 500, width: 1440 });
  await openMinimal(page);
  const row = page.locator('[data-object-list]').getByRole('button', { name: /\b3 0 obj/ });

  await row.click();
  await expect(documentInspection(page).getByRole('heading', { level: 1 })).toContainText('3 0 obj');
  // WebKit on macOS doesn't focus a button that is clicked.
  await row.focus();
  await crossTo(page, 390);
  await expect(documentInspection(page).getByRole('heading', { level: 1 })).toBeVisible();

  const panel = documentInspection(page).getByRole('tabpanel');

  // The clicked button is hidden now, so Page Down scrolls the object it opened.
  await expectPageDownToScroll(page, panel);
});

const paneDivider = (page: Page, position: 'first' | 'last') => {
  return page.locator('[data-workspace="desktop"]').getByRole('separator')[position]();
};

/** Tabs away from the control and back, because a browser can treat focus from a script as a pointer's. */
const tabTo = async (page: Page, control: Locator) => {
  await control.focus();
  await tabToNextControl(page);
  await expect(control).not.toBeFocused();
  await pressTab(page, 'Shift+Tab');
  await expect(control).toBeFocused();
};

const inspectorTitle = (page: Page) => {
  return documentInspection(page).locator('[data-inspector-title]');
};

const previewButton = (page: Page) => {
  return documentInspection(page).getByRole('button', { exact: true, name: 'Preview' });
};

for (const position of ['first', 'last'] as const) {
  for (const { next, pane, target } of [
    { next: previewButton, pane: 'Inspector', target: inspectorTitle },
    {
      next: (page: Page) => {
        return page.getByRole('contentinfo').getByRole('link', { exact: true, name: 'Limitations' });
      },
      pane: 'Original bytes',
      target: hexViewport,
    },
    // The Explorer has no title to focus.
    {
      next: (page: Page) => {
        return documentToolbar(page).getByRole('textbox', { name: 'Search document' });
      },
      pane: 'Explorer',
      target: documentToolbar,
    },
  ]) {
    test(`moves focus from the ${position} divider when a resize to 390px shows the ${pane}`, async ({ page }) => {
      await page.setViewportSize({ height: 1000, width: 390 });
      await openMinimal(page);
      await phonePane(page, pane).click();
      await crossTo(page, 1440);
      await tabTo(page, paneDivider(page, position));
      await crossTo(page, 390);
      await expect(target(page)).toBeFocused();
      await tabToNextControl(page);
      await expect(next(page)).toBeFocused();
    });
  }
}

for (const pane of ['Explorer', 'Inspector', 'Original bytes']) {
  test(`moves focus from the ${pane} button when a resize to 1440px removes it`, async ({ page }) => {
    await page.setViewportSize({ height: 1000, width: 390 });
    await openMinimal(page);
    await tabTo(page, phonePane(page, pane));
    await crossTo(page, 1440);
    await expect(inspectorTitle(page)).toBeFocused();
    await tabToNextControl(page);
    await expect(previewButton(page)).toBeFocused();
  });
}

for (const { from, name, to } of [
  { from: 1440, name: 'Open PDF', to: 390 },
  { from: 390, name: 'Open another PDF', to: 1440 },
]) {
  test(`moves focus from ${name} when a resize to ${to}px removes it`, async ({ page }) => {
    await page.setViewportSize({ height: 1000, width: from });
    await openMinimal(page);
    const button = page.getByRole('button', { exact: true, name });

    await tabTo(page, button);
    await crossTo(page, to);
    await expect(button).toHaveCount(0);
    await expect(inspectorTitle(page)).toBeFocused();
  });
}

for (const { control, from, name, position, to } of [
  {
    control: (page: Page) => {
      return paneDivider(page, 'first');
    },
    from: 1440,
    name: 'divider',
    // Beside the pane headings. Further down, the edge of a tab's content can round onto the divider's only pixel.
    position: { x: 0, y: 10 },
    to: 390,
  },
  {
    control: (page: Page) => {
      return phonePane(page, 'Inspector');
    },
    from: 390,
    name: 'pane button',
    to: 1440,
  },
]) {
  test(`scrolls the opened object after a resize to ${to}px removes the ${name} that was clicked`, async ({ page }) => {
    await page.setViewportSize({ height: 500, width: from });
    await openMinimal(page);
    await openFirstPage(page).click();
    await expect(documentInspection(page).getByRole('heading', { level: 1 })).toContainText('3 0 obj');
    await control(page).click({ position });
    // WebKit on macOS doesn't focus a button that is clicked.
    await control(page).focus();
    await crossTo(page, to);
    await expectPageDownToScroll(page, documentInspection(page).getByRole('tabpanel'));
  });
}

type Point = { x: number; y: number };

/**
 * Playwright can only tap. Chromium's own protocol sends touches that the browser can also take as a scroll or a zoom, like a
 * finger's. `fingersAt` gives where the fingers are, from 0 at the start of the gesture to 1 at its end.
 */
const touch = async (page: Page, fingersAt: (progress: number) => Point[]) => {
  const session = await page.context().newCDPSession(page);
  const send = (type: 'touchEnd' | 'touchMove' | 'touchStart', points: Point[]) => {
    return session.send('Input.dispatchTouchEvent', {
      touchPoints: points.map((point, id) => {
        return { ...point, id };
      }),
      type,
    });
  };

  const steps = 12;

  await send('touchStart', fingersAt(0));

  for (let step = 1; step <= steps; step += 1) {
    await send('touchMove', fingersAt(step / steps));
  }

  await send('touchEnd', []);
  await session.detach();
};

const swipe = (page: Page, from: Point, by: Partial<Point>) => {
  return touch(page, (progress) => {
    return [{ x: from.x + (by.x ?? 0) * progress, y: from.y + (by.y ?? 0) * progress }];
  });
};

/** `synthesizePinchGesture` would be shorter, but it does nothing in Chromium on Linux. */
const pinchOutwards = (page: Page, centre: Point) => {
  return touch(page, (progress) => {
    const reach = 40 + 60 * progress;

    return [
      { x: centre.x - reach, y: centre.y },
      { x: centre.x + reach, y: centre.y },
    ];
  });
};

const dividerCentre = async (page: Page, position: 'first' | 'last') => {
  const { width, x } = (await paneDivider(page, position).boundingBox())!;

  return x + width / 2;
};

const middleOf = async (area: Locator) => {
  const { height, y } = (await area.boundingBox())!;

  return y + height / 2;
};

const tabContent = (page: Page) => {
  return documentInspection(page).getByRole('tabpanel');
};

const pageTree = (page: Page) => {
  return page.getByRole('navigation', { name: 'Page relationships' });
};

/** Every view beside a pane divider, with the side of the divider it is on. */
const besideDividers = [
  { area: pageTree, name: 'the page tree', position: 'first', side: -1 },
  { area: tabContent, name: 'the tab content', position: 'first', side: 1 },
  { area: tabContent, name: 'the tab content', position: 'last', side: -1 },
  { area: hexViewport, name: 'the bytes', position: 'last', side: 1 },
] as const;

/** Drags the divider 60px to the left and back from a point on it or beside it. */
const expectMouseDrags = async (page: Page, position: 'first' | 'last', from: Point, name: string) => {
  const start = await dividerCentre(page, position);

  await page.mouse.move(from.x, from.y);

  for (const moved of [-60, 0]) {
    await page.mouse.down();
    await page.mouse.move(from.x + moved, from.y, { steps: 8 });
    await page.mouse.up();
    await expect
      .poll(async () => {
        return Math.abs((await dividerCentre(page, position)) - start - moved);
      }, name)
      .toBeLessThan(2);
  }
};

test.describe('pane dividers on a touch screen', () => {
  test.use({ hasTouch: true, viewport: { height: 1000, width: 1200 } });

  for (const { area, name, position, side } of besideDividers) {
    test(`drags the ${position} divider all the way by touch from beside ${name}`, async ({ browserName, page }) => {
      test.skip(browserName !== 'chromium', 'Playwright can only send a touch drag to Chromium');
      await openMinimal(page);
      await openFirstPage(page).click();
      await expect(tabContent(page)).toBeVisible();

      for (const distance of [-60, 60]) {
        const start = await dividerCentre(page, position);

        await swipe(page, { x: start + side * 8, y: await middleOf(area(page)) }, { x: distance });
        await expect
          .poll(async () => {
            return Math.abs((await dividerCentre(page, position)) - start - distance);
          })
          .toBeLessThan(2);
      }
    });

    test(`puts the ${position} divider under a touch beside ${name}`, async ({ page }) => {
      await openMinimal(page);
      await openFirstPage(page).click();
      await expect(tabContent(page)).toBeVisible();
      const x = await dividerCentre(page, position);
      const y = await middleOf(area(page));
      const touched = await paneDivider(page, position).evaluate(
        (divider, points) => {
          return points.map((point) => {
            const target = document.elementFromPoint(point.x, point.y)!;

            return target === divider && getComputedStyle(target).touchAction;
          });
        },
        [0, 4, 9].map((offset) => {
          return { x: x + side * offset, y };
        })
      );

      expect(touched).toEqual(['none', 'none', 'none']);
    });
  }

  test('drags the dividers with a mouse on a device that has a touch screen too', async ({ page }) => {
    await openMinimal(page);
    await openFirstPage(page).click();
    await expect(tabContent(page)).toBeVisible();

    for (const { area, name, position, side } of besideDividers) {
      const start = await dividerCentre(page, position);
      const y = await middleOf(area(page));

      for (const offset of [0, 8]) {
        await expectMouseDrags(page, position, { x: start + side * offset, y }, `${offset}px towards ${name}`);
      }
    }
  });

  for (const { area, name, position, side } of besideDividers.slice(1)) {
    test(`scrolls ${name} by touch next to the ${position} divider`, async ({ browserName, page }) => {
      test.skip(browserName !== 'chromium', 'Playwright can only send a touch drag to Chromium');
      await openMinimal(page);
      await openFirstPage(page).click();
      const view = area(page);

      await expect(view).toBeVisible();

      await view.evaluate((element) => {
        element.scrollTop = 0;
      });

      const start = await dividerCentre(page, position);

      await swipe(page, { x: start + side * 12, y: (await middleOf(view)) + 50 }, { y: -100 });
      await expect
        .poll(() => {
          return scrollTopOf(view);
        })
        .toBeGreaterThan(20);
      expect(await dividerCentre(page, position)).toBe(start);
    });
  }
});

test('leaves the strip beside the pane dividers to the panes without a touch screen', async ({ page }) => {
  await page.setViewportSize({ height: 1000, width: 1200 });
  await openMinimal(page);
  await openFirstPage(page).click();
  await expect(tabContent(page)).toBeVisible();

  for (const { area, name, position, side } of besideDividers) {
    const start = await dividerCentre(page, position);
    const x = start + side * 4;
    const y = await middleOf(area(page));

    expect(
      await area(page).evaluate(
        (element, point) => {
          const pane = document.elementFromPoint(point.x, point.y)!.closest('[data-pane]');

          return pane !== null && pane === element.closest('[data-pane]');
        },
        { x, y }
      ),
      name
    ).toBe(true);
    await expectMouseDrags(page, position, { x, y }, name);
  }
});

const dividerLefts = (page: Page) => {
  return page.getByRole('separator').evaluateAll((dividers) => {
    return dividers.map((divider) => {
      return divider.getBoundingClientRect().x;
    });
  });
};

const comparisonDivider = (page: Page) => {
  return page.getByRole('separator', { name: 'Resize comparison and inspector' });
};

/** Pins the first page to compare it with itself, and gives the middle of the divider under the comparison. */
const openComparison = async (page: Page) => {
  await openMinimal(page);
  await openFirstPage(page).click();
  await documentInspection(page).getByRole('button', { exact: true, name: 'Pin to compare' }).click();
  const { height, width, x, y } = (await comparisonDivider(page).boundingBox())!;

  return { x: x + width / 2, y: y + height / 2 };
};

const expectZoomedIn = async (page: Page) => {
  await expect
    .poll(() => {
      return page.evaluate(() => {
        return window.visualViewport!.scale;
      });
    })
    .toBeGreaterThan(1.5);
};

/** Every `touch-action` that applies to a touch on the point. The page zooms only if none of them rules it out. */
const touchActionsAt = (page: Page, point: Point) => {
  return page.evaluate(({ x, y }) => {
    const actions = new Set<string>();

    for (let element = document.elementFromPoint(x, y); element; element = element.parentElement) {
      actions.add(getComputedStyle(element).touchAction);
    }

    return [...actions];
  }, point);
};

for (const width of [1200, 390]) {
  test.describe(`pinch zoom at ${width}px`, () => {
    test.use({ hasTouch: true, viewport: { height: 1000, width } });

    for (const { name, pane } of [
      { name: 'Explorer', pane: 'explorer' },
      { name: 'Inspector', pane: 'inspector' },
      { name: 'Original bytes', pane: 'bytes' },
    ]) {
      const openPane = async (page: Page) => {
        await openMinimal(page);

        if (width === 390) {
          await phonePane(page, name).click();
        }

        const box = (await page.locator(`[data-pane="${pane}"]`).boundingBox())!;

        return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      };

      test(`zooms the ${name} pane`, async ({ browserName, page }) => {
        test.skip(browserName !== 'chromium', 'Playwright can only send a pinch to Chromium');
        const middle = await openPane(page);
        const before = await dividerLefts(page);

        expect(before).toHaveLength(width === 390 ? 0 : 2);
        await pinchOutwards(page, middle);
        await expectZoomedIn(page);
        expect(await dividerLefts(page)).toEqual(before);
      });

      test(`lets a touch on the ${name} pane zoom the page`, async ({ page }) => {
        expect(await touchActionsAt(page, await openPane(page))).toEqual(['auto']);
      });
    }

    for (const { name, offset } of [
      { name: 'comparison', offset: -60 },
      { name: 'object below the comparison', offset: 80 },
    ]) {
      const pointBesideDivider = async (page: Page) => {
        const { x, y } = await openComparison(page);

        return { x, y: y + offset };
      };

      test(`zooms the ${name}`, async ({ browserName, page }) => {
        test.skip(browserName !== 'chromium', 'Playwright can only send a pinch to Chromium');
        await pinchOutwards(page, await pointBesideDivider(page));
        await expectZoomedIn(page);
      });

      test(`lets a touch on the ${name} zoom the page`, async ({ page }) => {
        expect(await touchActionsAt(page, await pointBesideDivider(page))).toEqual(['auto']);
      });
    }

    test('drags the comparison divider by touch', async ({ browserName, page }) => {
      test.skip(browserName !== 'chromium', 'Playwright can only send a touch drag to Chromium');
      const { x } = await openComparison(page);
      const divider = comparisonDivider(page);

      for (const { distance, offset } of [
        { distance: 50, offset: -8 },
        { distance: -50, offset: 8 },
      ]) {
        const start = await middleOf(divider);

        await swipe(page, { x: x + 60, y: start + offset }, { y: distance });
        await expect
          .poll(async () => {
            return Math.abs((await middleOf(divider)) - start - distance);
          })
          .toBeLessThan(2);
      }
    });
  });
}

test('reports an image that cannot be decoded and disables its download', async ({ page }) => {
  const bytes = Buffer.from(imageExportPdf().bytes);
  const start = bytes.indexOf('stream\n', bytes.indexOf('/Subtype /Image')) + 'stream\n'.length;

  // Keep the 2-byte zlib header so inflate fails with "invalid block type".
  bytes.fill(0xff, start + 2, start + 200);
  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: bytes,
    mimeType: 'application/pdf',
    name: 'broken-image.pdf',
  });
  await expect(page.getByRole('heading', { exact: true, name: 'Document overview' })).toBeVisible();
  await page
    .getByRole('navigation', { name: 'Document sections' })
    .getByRole('button', { name: /^Resources/ })
    .click();
  const resources = page.getByRole('region', { name: 'Visual resource browser' });

  await resources.getByRole('button', { name: /^Images 1$/ }).click();
  await expect(resources).toContainText("This image can't be previewed or saved: its data couldn't be read. invalid block type");
  const saved = resources.getByText('PNG · converted from the image in the PDF, at full size.');

  await expect(saved).toBeHidden();
  // The line keeps its space, so nothing below it moves.
  expect(await saved.boundingBox()).not.toBeNull();
  await resources.getByRole('button', { exact: true, name: '6 0 obj' }).click();
  // The inspector prepares the preview as soon as it opens, so the reason shows before any click.
  await expect(
    page.getByRole('region', { name: 'Object inspector' }).getByRole('status').filter({ hasText: 'invalid block type' })
  ).toBeVisible();
  const saves = await countSaves(page);

  // The same bytes fail the same way again, so a click could only repeat the error.
  await expect(page.getByRole('button', { exact: true, name: 'Download image' })).toBeDisabled();
  expect(await saves()).toBe(0);
});

test('keeps Download image enabled after a one-off canvas failure', async ({ page }) => {
  await page.evaluate(() => {
    const target = window as typeof window & { failCanvas: boolean };
    const toBlob = HTMLCanvasElement.prototype.toBlob;

    target.failCanvas = true;
    HTMLCanvasElement.prototype.toBlob = function (this: HTMLCanvasElement, callback, ...rest) {
      if (target.failCanvas) {
        callback(null);

        return;
      }

      toBlob.call(this, callback, ...rest);
    };
  });

  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(imageExportPdf().bytes),
    mimeType: 'application/pdf',
    name: 'images.pdf',
  });
  await expect(page.getByRole('heading', { exact: true, name: 'Document overview' })).toBeVisible();
  await page
    .getByRole('navigation', { name: 'Document sections' })
    .getByRole('button', { name: /^Resources/ })
    .click();
  const resources = page.getByRole('region', { name: 'Visual resource browser' });

  await resources.getByRole('button', { name: /^Images 1$/ }).click();
  await expect(resources).toContainText('No preview: The browser could not encode a PNG.');
  await expect(resources.locator('[data-image-file-size]')).toContainText('Download size unavailable');
  await expect(resources.getByRole('button', { exact: true, name: 'Download image' })).toBeEnabled();
  await expect(resources.getByText('PNG · converted from the image in the PDF, at full size.')).toBeVisible();
  await resources.getByRole('button', { exact: true, name: '6 0 obj' }).click();
  const inspector = page.getByRole('region', { name: 'Object inspector' });

  await expect(inspector.getByRole('status').filter({ hasText: 'No preview: The browser could not encode a PNG.' })).toBeVisible();
  await expect(page.getByRole('button', { exact: true, name: 'Download image' })).toBeEnabled();

  await page.evaluate(() => {
    (window as typeof window & { failCanvas: boolean }).failCanvas = false;
  });

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { exact: true, name: 'Download image' }).click(),
  ]);

  expect(download.suggestedFilename()).toBe('image-6-0.png');
  await expect(inspector.locator('[data-image-file-size]')).toContainText('Download: ');
});

test('lists and downloads inline attachment file specifications', async ({ page }) => {
  const fixture = classicPdf([
    [
      1,
      '<< /Type /Catalog /Pages 2 0 R /Names << /EmbeddedFiles << /Names [(inline.txt) << /Type /Filespec /F (inline.txt) /EF << /F 4 0 R >> >>] >> >> >>',
    ],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << >> >>'],
    [4, '<< /Length 3 >>\nstream\nabc\nendstream'],
  ]);

  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(fixture.bytes),
    mimeType: 'application/pdf',
    name: 'inline-attachment.pdf',
  });
  await expect(page.getByRole('heading', { exact: true, name: 'Document overview' })).toBeVisible();
  await page
    .getByRole('navigation', { name: 'Document sections' })
    .getByRole('button', { name: /^Resources/ })
    .click();
  const resources = page.getByRole('region', {
    name: 'Visual resource browser',
  });

  await resources.getByRole('button', { name: /^Attachments 1$/ }).click();
  await expect(resources.getByRole('article')).toHaveCount(1);
  await expect(resources.getByRole('article')).toContainText('inline.txt');
  await expect(resources.getByRole('article')).toContainText('Download: 3 B');
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    resources.getByRole('button', { exact: true, name: 'Download attachment' }).click(),
  ]);

  expect(download.suggestedFilename()).toBe('inline.txt');
  const stream = await download.createReadStream();
  const chunks: Buffer[] = [];

  for await (const chunk of stream!) {
    chunks.push(Buffer.from(chunk));
  }

  expect(Buffer.concat(chunks).toString()).toBe('abc');
});

test('serves public answers without JavaScript and keeps articles free of inspector requests', async ({ browser, baseURL }) => {
  const context = await browser.newContext({
    baseURL,
    javaScriptEnabled: false,
  });
  const reader = await context.newPage();

  for (const [path, heading] of [
    ['/features', 'What PDF Internals can do'],
    ['/who-its-for', 'Who is PDF Internals for?'],
    ['/pdf-inspector-vs-viewer', 'Why use a PDF inspector instead of a PDF viewer?'],
    ['/guide', 'How to inspect a PDF in your browser'],
    ['/guides/inspect-pdf-objects', 'PDF objects and references: what does 3 0 R mean?'],
    ['/guides/decode-pdf-streams', 'How to inspect and decode PDF streams'],
    ['/guides/find-pdf-fonts-images', 'How to find fonts and images in a PDF'],
    ['/guides/find-pdf-attachments', 'Find and extract PDF attachments'],
    ['/guides/search-bookmark-compare', 'Search, save places, and compare PDF objects'],
    ['/guides/investigate-suspicious-features', 'Investigate suspicious PDF features'],
    ['/examples', 'PDF debugging examples'],
    ['/examples/large-pdf', 'Why is this one-page PDF so large?'],
    ['/examples/incorrect-text', 'Why does copied PDF text differ from the page?'],
    ['/examples/find-text-source', 'How to find the source bytes behind text in a PDF'],
    ['/examples/embedded-font', 'Which font is this PDF actually using?'],
    ['/examples/hidden-attachment', 'Where is the attachment?'],
    ['/examples/repeated-logo', 'Why is the same logo stored several times?'],
    ['/examples/page-rotation', 'Why is this page rotated?'],
    ['/examples/inherited-resources', 'Where did this page’s resources come from?'],
    ['/examples/opening-action', 'PDF actions: types and an automatic opening example'],
    ['/examples/broken-xref', 'What does a PDF error look like?'],
    ['/privacy', 'Your PDFs and browser storage'],
    ['/limitations', 'Limitations'],
    ['/reader-differences', 'Why PDF readers can disagree about a file'],
  ]) {
    const response = await reader.goto(path);

    expect(response?.status()).toBe(200);
    await expect(reader.getByRole('heading', { level: 1 })).toHaveText(heading!);
    await expect(reader.locator('link[rel="canonical"]')).toHaveAttribute('href', `https://pdfinternals.com${path}`);
    await expect(reader.locator('main')).toContainText(
      path === '/privacy'
        ? 'Notes created while inspecting an encrypted PDF remain readable'
        : path === '/limitations'
          ? '64 MiB'
          : path === '/guides/find-pdf-attachments'
            ? 'Download attachment'
            : path === '/guides/search-bookmark-compare'
              ? 'Pin to compare'
              : path === '/reader-differences'
                ? 'PDFium keeps an older entry'
                : 'sample'
    );
  }

  await context.close();
  const requests: string[] = [];

  {
    const article = await browser.newPage({ baseURL });

    article.on('request', (request) => {
      return requests.push(request.url());
    });

    await article.goto('/guides/decode-pdf-streams');
    await expect(article.getByRole('heading', { level: 1 })).toBeVisible();
    expect(
      requests.filter((url) => {
        return /\.wasm|pdf\.worker|assets\/main-.*\.js/.test(url);
      })
    ).toEqual([]);
    await article.close();
  }
});

test('opens each public page at the top when following links from the bottom', async ({ page }) => {
  for (const width of [1440, 390]) {
    await page.setViewportSize({ height: 844, width });
    await page.goto('/');
    await page.getByRole('link', { exact: true, name: 'User guide' }).click();
    const main = page.getByRole('main');

    await main.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });

    expect(
      await main.evaluate((element) => {
        return element.scrollTop;
      })
    ).toBeGreaterThan(0);
    await page
      .getByRole('link', {
        exact: true,
        name: 'Investigate suspicious features',
      })
      .click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Investigate suspicious PDF features');
    await expect
      .poll(() => {
        return main.evaluate((element) => {
          return element.scrollTop;
        });
      })
      .toBe(0);
    await expect(main).toBeFocused();

    await main.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });

    await main
      .getByRole('complementary', { name: 'Related reading' })
      .getByRole('link', {
        exact: true,
        name: 'Limitations',
      })
      .click();
    await expect(page).toHaveURL(/\/limitations$/);
    await expect
      .poll(() => {
        return main.evaluate((element) => {
          return element.scrollTop;
        });
      })
      .toBe(0);
    await expect(main).toBeFocused();
  }
});

test('keeps document state and route metadata across public content navigation', async ({ page }) => {
  await openMinimal(page);
  await page.getByRole('button', { exact: true, name: 'First page' }).click();
  await page.getByRole('link', { exact: true, name: 'User guide' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('How to inspect a PDF in your browser');
  await expect(page.locator('meta[name="description"]')).toHaveAttribute('content', /Start with a sample/);
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', 'https://pdfinternals.com/guide');
  await page
    .getByRole('link', {
      name: 'Understand objects and references such as 3 0 R',
    })
    .click();
  await expect(page.locator('meta[property="og:type"]')).toHaveAttribute('content', 'article');
  await page.getByRole('link', { exact: true, name: 'Back to the workspace' }).click();
  await expect(page.locator('[data-filename]')).toContainText('minimal.pdf');
  await expect(page.getByRole('heading', { name: /3 0\s+obj/ })).toBeVisible();
  await expect(page.locator('meta[name="description"]')).toHaveAttribute('content', /An open-source, read-only PDF inspector/);
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', 'https://pdfinternals.com/');
});

test('opens only bundled samples from tutorial links and reports no hydration errors', async ({ page }) => {
  const errors: string[] = [];

  page.on('pageerror', (error) => {
    return errors.push(error.message);
  });

  page.on('console', (message) => {
    if (message.type() === 'error') {
      errors.push(message.text());
    }
  });

  await page.goto('/guides/decode-pdf-streams');
  await page.getByRole('link', { exact: true, name: 'Explore Fonts and resources' }).click();
  await expect(page.getByRole('heading', { name: 'Document overview' })).toBeVisible();
  await expect(page.locator('[data-filename]')).toContainText('resources.pdf');
  await page.goto('/?sample=compressed');
  await expect(page.getByRole('heading', { name: 'Document overview' })).toBeVisible();
  await expect(page.locator('[data-filename]')).toContainText('compressed.pdf');
  await page.goto('/?sample=https://example.com/private.pdf');
  await expect(page.getByRole('heading', { name: 'See how a PDF is built' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('prerenders home and About for readers without JavaScript', async ({ browser, baseURL }) => {
  test.skip(
    !process.env.PLAYWRIGHT_CLOUDFLARE && !process.env.PLAYWRIGHT_PREVIEW && !process.env.PLAYWRIGHT_BASE_URL,
    'Build-time HTML is checked against the production build'
  );
  const context = await browser.newContext({
    baseURL,
    javaScriptEnabled: false,
  });
  const reader = await context.newPage();

  await reader.goto('/');
  await expect(reader.getByRole('heading', { level: 1 })).toHaveText('See how a PDF is built');
  await expect(reader.getByRole('contentinfo')).toHaveCount(0);
  // Nothing could pause the home page's loops, so they don't run and the pause button is hidden.
  await expect(reader.getByRole('button', { name: 'Pause animations' })).toBeHidden();
  expect(await homeLoops(reader)).toEqual([]);
  await reader.getByRole('navigation', { exact: true, name: 'Project' }).getByRole('link', { exact: true, name: 'About' }).click();
  await expect(reader.getByRole('heading', { level: 1 })).toHaveText('A closer look at PDF.');
  await expect(reader.locator('main')).toContainText('Saved places and notes are kept in this browser');
  await reader.getByRole('link', { exact: true, name: 'workspace guide' }).click();
  await expect(reader.getByRole('heading', { level: 1 })).toHaveText('How to inspect a PDF in your browser');
  await reader.screenshot({
    fullPage: false,
    path: screenshotPath('public-guide-desktop.png'),
  });
  await reader.setViewportSize({ height: 844, width: 390 });
  await reader.goto('/guides/decode-pdf-streams');
  await expect(reader.getByRole('heading', { level: 1 })).toBeVisible();
  expect(
    await reader.evaluate(() => {
      return document.documentElement.scrollWidth <= window.innerWidth;
    })
  ).toBe(true);
  await reader.screenshot({
    fullPage: true,
    path: screenshotPath('public-stream-guide-mobile.png'),
  });
  await context.close();
});

test('replaces a document during an acknowledged object transfer without exposing its partial graph', async ({ page }) => {
  await page.evaluate(() => {
    const NativeWorker = window.Worker;
    let first = true;

    window.Worker = class extends NativeWorker {
      constructor(...args: ConstructorParameters<typeof Worker>) {
        super(...args);
        if (!first) {
          return;
        }

        first = false;
        const send = this.postMessage.bind(this);

        this.postMessage = (...messageArgs: Parameters<Worker['postMessage']>) => {
          if (
            (
              messageArgs[0] as {
                type?: string;
              }
            ).type === 'open-next'
          ) {
            // Hold the acknowledgement deterministically, rather than racing parsing.
            document.documentElement.dataset.batchPaused = 'true';

            return;
          }

          send(...messageArgs);
        };
      }
    };
  });

  const objects: [number, string][] = [
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [] /Count 0 >>'],
    ...Array.from({ length: 300 }, (_, i): [number, string] => {
      return [i + 3, '<< /Marker (old document) >>'];
    }),
  ];
  const fixture = classicPdf(objects);

  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(fixture.bytes),
    mimeType: 'application/pdf',
    name: 'batched.pdf',
  });
  await expect(page.locator('html')).toHaveAttribute('data-batch-paused', 'true');
  await expect(page.getByRole('heading', { name: 'Opening PDF…' })).toBeVisible();
  await expect(page.getByRole('contentinfo')).not.toContainText('objects indexed');
  await upload(page, 'minimal.pdf');
  await expect(page.getByRole('contentinfo')).toContainText('5 objects indexed');
  await page.getByRole('button', { exact: true, name: 'Document catalogue' }).first().click();
  await expect(page.getByRole('heading', { level: 1, name: /1 0\s+obj/ })).toBeVisible();
  await expect(page.locator('[data-filename]')).toContainText('minimal.pdf');
});

/**
 * Opens the sample from its example page. The wait outlasts the parser's time limit, so a stuck worker fails the test with the
 * app's own error. If the PDF is still opening after that, it stalled in a step without a time limit.
 */
const openExample = async (page: Page, sample: string) => {
  await page.getByRole('link', { exact: true, name: 'Open this example' }).click();
  await expect(page.locator('[data-filename]')).toContainText(`${sample}.pdf`);
  await expect(openingView(page)).toHaveCount(0, { timeout: OPERATION_TIMEOUT_MS + 5000 });
  await expect(page.getByRole('alert')).toHaveText([]);
};

for (const [route, sample, instruction] of [
  ['/examples/large-pdf', 'oversized-image', '/Im1 Do'],
  ['/examples/incorrect-text', 'incorrect-unicode', 'Invoice total:'],
]) {
  tracedTest(`opens example ${sample} and follows its content evidence`, async ({ page }) => {
    await page.goto(route!);
    await expect(page.getByRole('link', { exact: true, name: 'Download sample PDF' })).toHaveAttribute('href', `/samples/${sample}.pdf`);
    await expect(page.getByRole('figure').getByRole('img')).toBeVisible();
    await page.screenshot({
      fullPage: false,
      path: screenshotPath(`${sample}-article.png`),
    });
    await page.setViewportSize({ height: 844, width: 390 });
    expect(
      await page.evaluate(() => {
        return document.documentElement.scrollWidth <= window.innerWidth;
      })
    ).toBe(true);
    await page.screenshot({
      fullPage: true,
      path: screenshotPath(`${sample}-article-mobile.png`),
    });
    await page.setViewportSize({ height: 1000, width: 1440 });
    await openExample(page, sample!);
    await expect(page.getByRole('contentinfo')).toContainText('6 objects indexed');
    await page.getByRole('button', { exact: true, name: 'First page' }).click();
    await page.getByRole('button', { exact: true, name: '4 0 R' }).first().click();
    await page.getByRole('tab', { exact: true, name: 'Decoded' }).click();
    const decoded = page.getByRole('tabpanel', { exact: true, name: 'Decoded' });

    await decoded.getByRole('button', { exact: true, name: 'Decoded byte text' }).click();
    await expect(decoded.locator('pre')).toContainText(instruction!);
    if (sample === 'incorrect-unicode') {
      await decoded.getByRole('button', { exact: true, name: 'Readable instructions' }).click();
      await decoded.getByRole('button', { exact: true, name: 'Inspect /F1 resource' }).first().click();
      await page.getByRole('button', { exact: true, name: '6 0 R' }).first().click();
      await page.getByRole('tab', { exact: true, name: 'Decoded' }).click();
      await expect(page.getByRole('tabpanel', { exact: true, name: 'Decoded' })).toContainText('<31> <0039>');
    }
  });
}

for (const sample of ['embedded-font', 'hidden-attachment', 'repeated-logo', 'page-rotation', 'inherited-resources', 'opening-action']) {
  tracedTest(`opens example ${sample} and verifies its finding`, async ({ page }) => {
    await page.goto(`/examples/${sample}`);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    const image = page.getByRole('figure').getByRole('img');

    await image.scrollIntoViewIfNeeded();
    await expect(image).toBeVisible();
    await expect
      .poll(() => {
        return image.evaluate((img: HTMLImageElement) => {
          return img.naturalWidth;
        });
      })
      .toBeGreaterThan(0);
    await page.screenshot({
      fullPage: false,
      path: screenshotPath(`${sample}-article.png`),
    });
    await page.setViewportSize({ height: 844, width: 390 });
    expect(
      await page.evaluate(() => {
        return document.documentElement.scrollWidth <= innerWidth;
      })
    ).toBe(true);
    await page.screenshot({
      fullPage: true,
      path: screenshotPath(`${sample}-article-mobile.png`),
    });
    await expect(page.getByRole('complementary', { name: 'Related reading' }).getByRole('link')).toHaveCount(3);
    const footer = page.getByRole('navigation', {
      exact: true,
      name: 'Project',
    });

    await expect(footer.getByRole('link', { exact: true, name: 'Limitations' })).toHaveCount(0);
    await expect(footer.getByRole('link', { exact: true, name: 'Feedback' })).toHaveCount(0);
    await page.setViewportSize({ height: 1000, width: 1440 });
    await openExample(page, sample);
    await expect(page.getByRole('heading', { exact: true, name: 'Document overview' })).toBeVisible();
    const ref = async (name: string) => {
      if (/^\d+ \d+ R$/.test(name)) {
        await page.getByRole('tab', { exact: true, name: 'Properties' }).click();
      }

      await page.getByRole('button', { exact: true, name }).first().click();
    };

    const source = async () => {
      await page.getByRole('tab', { exact: true, name: 'Source' }).click();

      return page.getByRole('tabpanel', { exact: true, name: 'Source' });
    };

    const sections = page.getByRole('navigation', { name: 'Document sections' });

    if (sample === 'embedded-font' || sample === 'hidden-attachment') {
      await sections.getByRole('button', { name: /^Resources/ }).click();
      const resources = page.getByRole('region', {
        name: 'Visual resource browser',
      });

      await resources
        .getByRole('button', {
          name: sample === 'embedded-font' ? /^Fonts 2$/ : /^Attachments 1$/,
        })
        .click();
      const [download] = await Promise.all([
        page.waitForEvent('download'),
        resources
          .getByRole('button', {
            exact: true,
            name: sample === 'embedded-font' ? 'Download font' : 'Download attachment',
          })
          .click(),
      ]);

      if (sample === 'embedded-font') {
        expect(await readFile((await download.path())!)).toEqual(await readFile('scripts/fixtures/assets/example-mark.ttf'));
        await resources.getByRole('button', { exact: true, name: '6 0 obj' }).click();
        await ref('7 0 R');
        await ref('8 0 R');
        await expect(page.getByRole('heading', { name: /8 0\s+obj/ })).toBeVisible();
      } else {
        expect(download.suggestedFilename()).toBe('line-items.csv');
        expect(await readFile((await download.path())!, 'utf8')).toBe('description,amount\nService charge,1250.00\n');
        await resources.getByRole('button', { exact: true, name: '6 0 obj' }).click();
        await ref('7 0 R');
        await page.getByRole('tab', { exact: true, name: 'Decoded' }).click();
        await expect(page.getByRole('tabpanel', { exact: true, name: 'Decoded' })).toContainText('Service charge,1250.00');
      }
    } else if (sample === 'repeated-logo') {
      await ref('First page');
      await expect(await source()).toContainText('/Logo 7 0 R');
      await ref('Pin to compare');
      await sections.getByRole('button', { name: /^Pages/ }).click();
      const tree = page.getByRole('navigation', { name: 'Page relationships' });

      await tree.getByRole('button', { exact: true, name: 'Page 3 5 0 obj' }).click();
      await expect(await source()).toContainText('/Logo 8 0 R');
    } else if (sample === 'page-rotation') {
      await expect(page.locator('[data-document-facts]')).toContainText('Mixed (0°, 90°)');
      await ref('First page');
      await ref('2 0 R');
      await expect(await source()).toContainText('/Rotate 90');
      await ref('4 0 R');
      await expect(await source()).toContainText('/Rotate 0');
      await ref('6 0 R');
      await page.getByRole('tab', { exact: true, name: 'Decoded' }).click();
      const decoded = page.getByRole('tabpanel', {
        exact: true,
        name: 'Decoded',
      });

      await decoded.getByRole('button', { exact: true, name: 'Decoded byte text' }).click();
      await expect(decoded).toContainText('0 1 -1 0 450 80 cm');
    } else if (sample === 'inherited-resources') {
      await sections.getByRole('button', { name: /^Pages/ }).click();
      const tree = page.getByRole('navigation', { name: 'Page relationships' });

      await tree.getByRole('button', { exact: true, name: 'Expand Page 1 3 0' }).click();
      await expect(tree).toContainText('/Resources (inherited)');
      await tree
        .getByRole('button', {
          exact: true,
          name: 'Expand Resources · /Resources (inherited)',
        })
        .click();
      await tree.getByRole('button', { exact: true, name: 'Expand Fonts · /Font' }).click();
      await tree.getByRole('button', { exact: true, name: 'Helvetica /F1 5 0 obj' }).click();
      await expect(page.getByRole('navigation', { name: 'Exploration trail' })).toContainText('Inherited from 2 0 obj');
    } else {
      await ref('Document catalogue');
      await ref('6 0 R');
      await expect(await source()).toContainText('/S /GoTo');
      await ref('3 0 R');
      await expect(page.getByRole('heading', { name: /3 0\s+obj/ })).toBeVisible();
    }
  });
}

tracedTest('opens example find-text-source and follows a page-text match to its source bytes', async ({ page }) => {
  await cacheEngineAssets(page);
  await page.goto('/examples/find-text-source');
  await expect(page.getByRole('link', { exact: true, name: 'Download sample PDF' })).toHaveAttribute(
    'href',
    '/samples/find-text-source.pdf'
  );
  const image = page.getByRole('figure').getByRole('img');

  await image.scrollIntoViewIfNeeded();
  await expect
    .poll(() => {
      return image.evaluate((img: HTMLImageElement) => {
        return img.naturalWidth;
      });
    })
    .toBeGreaterThan(0);
  await page.setViewportSize({ height: 844, width: 390 });
  expect(
    await page.evaluate(() => {
      return document.documentElement.scrollWidth <= innerWidth;
    })
  ).toBe(true);
  await expect(page.getByRole('complementary', { name: 'Related reading' }).getByRole('link')).toHaveCount(3);
  await page.setViewportSize({ height: 1000, width: 1440 });
  await openExample(page, 'find-text-source');
  await expect(page.getByRole('contentinfo')).toContainText('5 objects indexed');
  await selectSearchScope(page, 'decoded');
  await page.getByRole('textbox', { exact: true, name: 'Search document' }).fill('reference');
  await page.getByRole('button', { exact: true, name: 'Run search' }).click();
  const results = page.getByRole('region', { exact: true, name: 'Search results' });

  await expect(results).toContainText('0 matches');
  await selectSearchScope(page, 'pageText');
  await page.getByRole('button', { exact: true, name: 'Run search' }).click();
  await expect(results).toContainText('1 page');
  await expect(results).toContainText('1 text match');
  await results.getByRole('button', { name: /Show bytes/ }).click();
  const hex = page.getByRole('region', { exact: true, name: 'Decoded stream bytes' });

  await expect(hex.locator('button[data-hex-byte][data-selected]')).toHaveCount(9);
  await expect(hex.locator('[data-hex-status]')).toContainText('9 bytes selected in 2 ranges');
  await expect(page.locator('[data-text-match]')).toContainText('TJ');
});

test('navigates grouped public content without JavaScript on desktop and mobile', async ({ browser, baseURL }) => {
  for (const width of [1440, 390, 320]) {
    const context = await browser.newContext({
      baseURL,
      javaScriptEnabled: false,
      viewport: { height: 900, width },
    });
    const reader = await context.newPage();

    await reader.goto('/who-its-for');
    const navigation = reader.getByRole('navigation', { exact: true, name: 'Content navigation' });

    if (width !== 1440) {
      await reader.getByText('On this site', { exact: true }).focus();
      await reader.keyboard.press('Enter');
    }

    for (const label of ['Overview', 'Guides', 'Examples', 'Reference']) {
      await expect(navigation.getByRole('heading', { exact: true, name: label })).toBeVisible();
    }

    await expect(navigation.locator('[aria-current="page"]')).toHaveText('Who it’s for');
    await navigation.getByRole('link', { exact: true, name: 'Inspector vs viewer' }).click();
    await expect(reader.getByRole('heading', { level: 1 })).toHaveText('Why use a PDF inspector instead of a PDF viewer?');
    await expect(reader.getByRole('table')).toContainText('Your task');
    expect(
      await reader.evaluate(() => {
        return document.documentElement.scrollWidth <= innerWidth;
      })
    ).toBe(true);
    await expect(reader.getByRole('complementary', { name: 'Related reading' }).getByRole('link')).toHaveCount(3);
    await reader.screenshot({
      fullPage: width !== 1440,
      path: screenshotPath(`inspector-vs-viewer-${width}.png`),
    });
    if (width !== 1440) {
      expect((await reader.getByRole('banner').boundingBox())!.height).toBe(58);
      const menu = reader.getByRole('banner').locator('details');

      await menu.locator('summary').focus();
      await reader.keyboard.press('Enter');
      await expect(menu).toHaveAttribute('open', '');
      const active = menu.getByRole('link', { exact: true, name: 'Overview' });

      await expect(active).toHaveCSS('text-decoration-line', 'underline');
      await expect(menu.getByRole('link', { exact: true, name: 'Guides' })).toHaveCSS('text-decoration-line', 'none');
      await reader.keyboard.press('Enter');
      await expect(menu).not.toHaveAttribute('open', '');
      await reader.keyboard.press('Enter');
    }

    await reader
      .getByRole('navigation', { exact: true, name: 'Main navigation' })
      .getByRole('link', { exact: true, name: 'Examples' })
      .click();
    await expect(reader.getByRole('heading', { level: 1 })).toHaveText('PDF debugging examples');
    await reader.goBack();
    await expect(reader.getByRole('heading', { level: 1 })).toHaveText('Why use a PDF inspector instead of a PDF viewer?');
    await context.close();
  }
});

test('keeps public header controls separate with a PDF open on narrow screens', async ({ page }) => {
  await openMinimal(page);
  await page.getByRole('link', { exact: true, name: 'User guide' }).click();
  for (const fontFamily of ['inherit', 'monospace']) {
    await page.getByRole('banner').evaluate((header, font) => {
      header.style.fontFamily = font;
    }, fontFamily);

    for (const width of [320, 361, 375, 600, 760]) {
      await page.setViewportSize({ height: 812, width });
      const navigation = await page.getByRole('navigation', { exact: true, name: 'Main navigation' }).boundingBox();
      const close = await page.getByRole('button', { exact: true, name: 'Close PDF' }).boundingBox();
      const theme = await page.getByRole('button', { name: /^Switch to (dark|light) mode$/ }).boundingBox();

      expect(navigation!.x + navigation!.width).toBeLessThanOrEqual(close!.x);
      expect(close!.x + close!.width).toBeLessThanOrEqual(theme!.x);
      await expect(page.getByRole('banner')).toHaveJSProperty('offsetHeight', 58);
    }
  }

  await page
    .getByRole('banner')
    .getByRole('link', { name: /inspector →/i })
    .click();
  await expect(page.getByRole('heading', { name: 'Document overview' })).toBeVisible();
});

test('preserves a PDF selection through the new overview pages and history', async ({ page }) => {
  await openMinimal(page);
  await page.getByRole('button', { exact: true, name: 'First page' }).click();
  await page.getByRole('link', { exact: true, name: 'User guide' }).click();
  const navigation = page.getByRole('navigation', { exact: true, name: 'Content navigation' });

  await navigation.getByRole('link', { exact: true, name: 'Who it’s for' }).click();
  await expect(page).toHaveURL(/\/who-its-for$/);
  await navigation.getByRole('link', { exact: true, name: 'Inspector vs viewer' }).click();
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', 'https://pdfinternals.com/pdf-inspector-vs-viewer');
  await page.goBack();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Who is PDF Internals for?');
  await page.goForward();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Why use a PDF inspector instead of a PDF viewer?');
  await page.getByRole('link', { exact: true, name: 'Back to the workspace' }).click();
  await expect(page.locator('[data-filename]')).toContainText('minimal.pdf');
  await expect(page.getByRole('heading', { name: /3 0\s+obj/ })).toBeVisible();
});

test('collects PDF issues with evidence links and resets on document replacement', async ({ page }) => {
  const fixture = classicPdf([
    [1, '<< /Type /Catalog /Pages 2 0 R /Missing 99 0 R >>'],
    [2, '<< /Type /Pages /Kids [] /Count 0 >>'],
  ]);

  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(fixture.bytes),
    mimeType: 'application/pdf',
    name: 'dangling.pdf',
  });
  await overviewFinding(page, 'issues').click();
  const panel = page.getByRole('region', { name: 'PDF issues' });

  await expect(panel.getByRole('heading', { name: "Refers to an object the inspector can't read" })).toBeVisible();
  await expect(panel).toContainText('99 0 R');
  await expect(panel.getByText('Technical name: Unresolved object reference', { exact: true })).toBeVisible();
  await panel.getByRole('button', { name: 'Inspect 1 0 obj' }).click();
  await expect(page.getByRole('region', { name: 'Object inspector' })).toContainText('/Missing');
  await page.getByRole('button', { name: /^Issues/ }).click();
  await expect(panel).toBeVisible();
  await mkdir(resolve('.context'), { recursive: true });
  await page.screenshot({
    animations: 'disabled',
    fullPage: true,
    path: screenshotPath('issues.png'),
  });
  await upload(page, 'minimal.pdf');
  await overviewFinding(page, 'issues').click();
  await expect(panel).toContainText('No issues detected by these checks.');
  await expect(panel.getByRole('listitem')).toHaveCount(0);
  await page.setViewportSize({ height: 844, width: 390 });
  await expect(panel.getByText('A clean result only means no issues were detected by these checks.')).toBeVisible();
});

test('records unsupported stream inspection as a limitation and deduplicates retries', async ({ page }) => {
  const fixture = classicPdf([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [] /Count 0 >>'],
    [3, '<< /Length 1 /Filter /RunLengthDecode >>\nstream\nx\nendstream'],
  ]);

  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(fixture.bytes),
    mimeType: 'application/pdf',
    name: 'unsupported-stream.pdf',
  });
  await expect(page.getByRole('heading', { name: 'Document overview' })).toBeVisible();
  for (let retry = 0; retry < 2; retry++) {
    await page.locator('[data-object-list]').getByRole('button').filter({ hasText: '3 0' }).click();
    await page.getByRole('tab', { name: 'Decoded' }).click();
    await expect(page.getByRole('region', { name: 'Object inspector' })).toContainText('does not support /RunLengthDecode');
    await page.getByRole('button', { name: /^Issues/ }).click();
    const panel = page.getByRole('region', { name: 'PDF issues' });

    await expect(panel.getByRole('status')).toHaveText('1 inspection limitation');
    await expect(panel.getByRole('listitem')).toHaveCount(1);
    await expect(panel).toContainText("That doesn't mean the file is damaged, and other readers may show the content normally.");
  }
});

const cutTo = async (name: string, share: number) => {
  const bytes = await readFile(samplePath(name));

  return { buffer: bytes.subarray(0, Math.floor(bytes.length * share)), mimeType: 'application/pdf', name: `cut-${name}` };
};

for (const width of [390, 1440]) {
  test(`says first, and announces once, that a cut-off PDF looks incomplete at ${width}px`, async ({ page }) => {
    const says =
      'This file looks incomplete. Try downloading it again if you trust where it came from. The end of the file is missing, so pages, text or images may be too.';
    const isPhone = width === 390;
    const showSection = async (name: RegExp) => {
      if (isPhone) {
        await showPhonePane(page, 'Explorer');
      }

      await page.getByRole('navigation', { name: 'Document sections' }).getByRole('button', { name }).click();
    };

    await page.setViewportSize({ height: 844, width });
    const announced = await recordAnnouncements(page);

    await page.getByLabel('Open local PDF').setInputFiles(await cutTo('page-rotation.pdf', 0.6));
    const notice = page.locator('[data-file-cause]');

    await expect(notice).toContainText(says);
    await expect(notice).toContainText(/You can still explore what is here: .+ objects?\./);
    expect(
      await notice.evaluate((element) => {
        const findings = document.querySelector('#findings-heading')!;

        return Boolean(element.compareDocumentPosition(findings) & Node.DOCUMENT_POSITION_FOLLOWING);
      })
    ).toBe(true);
    // Something the inspector didn't find may be in the missing part.
    await expect(page.locator('[data-finding="attachments"]')).toContainText('None found, check incomplete');

    if (!isPhone) {
      await expect(page.getByRole('contentinfo').locator('.lucide-triangle-alert')).toBeVisible();
      await expect(page.getByRole('contentinfo').locator('.lucide-check')).toHaveCount(0);
    }

    await showSection(/^Issues/);
    const panel = page.getByRole('region', { name: 'PDF issues' });
    const first = panel.getByRole('listitem').first();

    await expect(first.getByRole('heading')).toHaveText('This file looks incomplete');
    await expect(first).toContainText('File end missing: the file stops inside ');
    await expect(first.getByText('Technical details', { exact: true })).toBeVisible();
    expect(await panel.getByRole('listitem').count()).toBeGreaterThan(1);
    await showSection(/^Overview/);
    await expect(notice).toBeVisible();
    // The PDF stays open when another file is turned away, and its message isn't about that file.
    await page.getByLabel('Open local PDF').setInputFiles({ ...notPdf, buffer: Buffer.alloc(0) });
    await expect(page.getByRole('alert')).toContainText('That file is empty.');
    expect(await announced('This file looks incomplete')).toBe(1);
    await page.getByLabel('Open local PDF').setInputFiles(await cutTo('resources.pdf', 0.6));
    await expect(notice).toContainText(says);
    await expect
      .poll(() => {
        return announced('This file looks incomplete');
      })
      .toBe(2);
  });
}

/** What a script leaves when it reads a PDF as UTF-8 text and writes the text to a file. */
const savedAsText = async (name: string) => {
  return { buffer: Buffer.from(await readFile(samplePath(name), 'utf8')), mimeType: 'application/pdf', name: `text-${name}` };
};

test('says first that a PDF was saved as text, and when that leaves too little to open', async ({ page }) => {
  const title = 'This file looks as if it was saved as text';
  const announced = await recordAnnouncements(page);

  await page.getByLabel('Open local PDF').setInputFiles(await savedAsText('embedded-font.pdf'));
  const notice = page.locator('[data-file-cause]');

  await expect(notice).toContainText(`${title}. Some of its data was replaced and can't be restored from this file`);
  await expect(notice).toContainText(/You can still explore what is here: .+ objects?\./);
  await expect
    .poll(() => {
      return announced(title);
    })
    .toBe(1);
  await page
    .getByRole('navigation', { name: 'Document sections' })
    .getByRole('button', { name: /^Issues/ })
    .click();
  const rows = page.getByRole('region', { name: 'PDF issues' }).getByRole('listitem');

  await expect(rows.first().getByRole('heading')).toHaveText(title);
  expect(await rows.count()).toBeGreaterThan(1);

  await page.getByLabel('Open local PDF').setInputFiles(await savedAsText('compressed.pdf'));
  await expect(page.getByRole('region', { name: 'Why structure is unavailable' }).getByRole('heading')).toHaveText(title);
});

for (const width of [1440, 320]) {
  test(`says that a PDF is encoded as base64, and keeps the open PDF when one is chosen, at ${width}px`, async ({ page }) => {
    const base64 = async (name: string) => {
      return { buffer: Buffer.from(await readFile(samplePath('minimal.pdf'), 'base64')), mimeType: 'application/pdf', name };
    };

    await page.setViewportSize({ height: 844, width });
    await openMinimal(page);
    await page.getByLabel('Open local PDF').setInputFiles(await base64('report.pdf'));
    const message = documentToolbar(page).getByText('That PDF is encoded as base64. Decode it first, then open it: “');

    await expect(message).toContainText('report.pdf');
    // The toolbar cuts a long message off after two lines, and the advice has to come before that.
    expect(
      await message.evaluate((element) => {
        const text = document.createTreeWalker(element, NodeFilter.SHOW_TEXT).nextNode()!;
        const advice = document.createRange();
        const start = text.textContent!.indexOf('Decode it first');

        advice.setStart(text, start);
        advice.setEnd(text, start + 'Decode it first'.length);

        return element.getBoundingClientRect().bottom - advice.getBoundingClientRect().bottom;
      })
    ).toBeGreaterThanOrEqual(-1);
    await expect(page.locator('[data-filename]')).toContainText('minimal.pdf');
    await expect(page.getByRole('contentinfo')).toContainText('5 objects indexed');

    // The address names the sample, so a reload would open it again.
    await page.goto('/');
    await page.getByLabel('Open local PDF').setInputFiles(await base64('report.pdf'));
    const reason = page.getByRole('region', { name: 'Why structure is unavailable' });

    await expect(reason.getByRole('heading')).toHaveText('This file is a PDF encoded as base64');
    await expect(reason).toContainText('Decode the base64');
    // It isn't an open PDF that another wrong file should leave in place.
    await page.getByLabel('Open local PDF').setInputFiles(notPdf);
    await expect(reason.getByRole('heading')).toHaveText('This file doesn’t look like a PDF');
  });
}

test('says nothing about the end of a complete PDF with data after it', async ({ page }) => {
  const bytes = await readFile(samplePath('minimal.pdf'));

  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.concat([bytes, Buffer.from('<html>Sent through a mail gateway</html>')]),
    mimeType: 'application/pdf',
    name: 'data-after-end.pdf',
  });
  await expect(page.getByRole('contentinfo')).toContainText('5 objects indexed');
  await expect(page.getByRole('contentinfo').locator('.lucide-check')).toBeVisible();
  await expect(page.locator('[data-file-cause]')).toHaveCount(0);
});

// The inspector opens the first of these, and finds too little in the second.
for (const name of ['page-rotation.pdf', 'compressed.pdf']) {
  test(`says in plain words that the preview cannot open a cut-off ${name}`, async ({ page }) => {
    await page.getByLabel('Open local PDF').setInputFiles(await cutTo(name, 0.6));
    await expect(page.getByText('This file looks incomplete').filter({ visible: true }).first()).toBeVisible();
    await page.getByRole('button', { exact: true, name: 'Preview' }).click();
    const failure = page.getByRole('alert').filter({ hasText: 'Page preview unavailable' });
    const details = failure.locator('pre');

    await expect(failure).toContainText(
      'The preview couldn’t open this PDF. Chrome uses the same engine, so it probably can’t open the file either.'
    );
    await expect(details).toBeHidden();
    await failure.getByText('Technical details', { exact: true }).click();
    await expect(details).toHaveText('failed to open base document');
  });
}

test('preserves later issues and scroll position when returning from evidence', async ({ page }) => {
  const objects = [
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [] /Count 0 >>'],
    ...Array.from({ length: 55 }, (_, index) => {
      return [index + 3, '<< /Missing 999 0 R >>'];
    }),
  ];
  const fixture = classicPdf(objects);

  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(fixture.bytes),
    mimeType: 'application/pdf',
    name: 'many-issues.pdf',
  });
  await overviewFinding(page, 'issues').click();
  const panel = page.getByRole('region', { name: 'PDF issues' });

  const rows = panel.getByRole('listitem');

  // One row says what all of them have in common.
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('55 issues');
  await expect(rows.getByRole('heading')).toHaveText("Refers to an object the inspector can't read");
  await expect(rows.getByText('Technical name: Unresolved object reference', { exact: true })).toBeVisible();
  await expect(rows.getByText('Show all 55', { exact: true })).toHaveAccessibleName(
    "Show all 55: Refers to an object the inspector can't read"
  );
  await rows.getByText('Show all 55', { exact: true }).click();
  await expect(rows).toHaveCount(51);
  await panel.getByRole('button', { name: 'Show more (5 remaining)' }).click();
  await expect(rows).toHaveCount(56);
  const target = panel.getByRole('button', { name: 'Inspect 57 0 obj' });

  await target.scrollIntoViewIfNeeded();
  await expect
    .poll(() => {
      return panel.evaluate((el) => {
        return el.scrollTop;
      });
    })
    .toBeGreaterThan(1200);
  await target.click();
  await page.getByRole('button', { exact: true, name: 'Back' }).click();
  await expect(panel.getByRole('button', { name: 'Inspect 57 0 obj' })).toBeInViewport();
});

for (const [screen, width, height] of [
  ['a laptop', 1440, 900],
  ['a phone', 390, 844],
] as const) {
  test(`says what is wrong with a file that lost objects, and leads to where they should be, on ${screen}`, async ({ page }) => {
    const { bytes, offsets, ranges } = classicPdf([
      [1, '<< /Type /Catalog /Pages 2 0 R /A 5 0 R /B 5 0 R >>'],
      [2, '<< /Type /Pages /Kids [5 0 R] /Count 1 >>'],
      [3, '<< /A 5 0 R >>'],
      [4, '<< /A 5 0 R >>'],
      [5, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>'],
      [6, '<< /A 1 >>'],
    ]);

    for (const id of [5, 6]) {
      bytes.fill(0x20, ranges.get(id).start, ranges.get(id).end);
    }

    await page.setViewportSize({ height, width });
    await page.goto('/');
    await openBytes(page, 'lost-objects.pdf', bytes);
    await expect(page.locator('[data-finding="issues"]')).toContainText(
      "The inspector found no pages. 2 objects couldn't be read, so pages, text or images may be missing."
    );
    await expect(page.getByRole('button', { name: 'First page' })).toBeDisabled();
    const reason = page.getByText('First page can’t be used, because the inspector found no pages in this file.');

    await expect(page.locator('[data-finding="issues"]')).toBeInViewport({ ratio: 1 });
    await reason.scrollIntoViewIfNeeded();
    await expect(reason).toBeInViewport({ ratio: 1 });

    await overviewFinding(page, 'issues').click();
    const panel = page.getByRole('region', { name: 'PDF issues' });
    const selected = page.locator('[data-hex-byte][data-selected]');

    await expect(panel.getByRole('heading', { name: 'Object could not be read' })).toHaveCount(1);
    await expect(panel).toContainText('have the same cause: object 5 0 can’t be found or read.');
    await panel.getByText('Show all 2', { exact: true }).click();
    await panel.getByRole('button', { exact: true, name: `Show offset ${offsets.get(6)}` }).click();
    await expect(selected).toHaveCount(1);
    await expect(selected).toBeInViewport();
    await expect(selected).toHaveAccessibleName(new RegExp(`^Offset ${offsets.get(6)},`));

    // The list stays open beside the bytes, for the next object.
    if (width > 900) {
      await expect(panel.getByRole('button', { exact: true, name: `Show offset ${offsets.get(6)}` })).toBeFocused();
    }
  });
}

test('opens Issues at the top after an object opened from it was scrolled', async ({ page }) => {
  const { bytes, ranges } = classicPdf([
    [1, '<< /Type /Catalog /Pages 2 0 R /A 9 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>'],
    [9, '<< /A 1 >>'],
  ]);

  bytes.fill(0x20, ranges.get(9).start, ranges.get(9).end);
  await page.setViewportSize({ height: 480, width: 1440 });
  await page.goto('/');
  await openBytes(page, 'lost-object.pdf', bytes);
  await chooseSection(page, /^Issues/);

  const panel = page.getByRole('region', { name: 'PDF issues' });

  await panel.getByRole('button', { exact: true, name: 'Inspect 1 0 obj' }).click();
  await expect(panel).toHaveCount(0);
  const object = documentInspection(page).getByRole('tabpanel');

  await object.evaluate((node) => {
    node.scrollTop = 100;
  });

  expect(await settledScrollTop(object)).toBe(100);
  await chooseSection(page, /^Issues/);
  await expect(panel).toBeVisible();
  expect(await settledScrollTop(panel)).toBe(0);
});

test('opens the broken cross-reference example and follows both findings to evidence', async ({ page }) => {
  await page.goto('/examples');
  await page
    .getByRole('link', {
      exact: true,
      name: 'What does a PDF error look like?',
    })
    .click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('What does a PDF error look like?');
  const download = page.getByRole('link', { name: 'Download sample PDF' });
  const response = await page.request.get((await download.getAttribute('href')) as string);

  expect(response.ok()).toBe(true);
  expect(await response.body()).toEqual(await readFile(samplePath('broken-xref.pdf')));
  await page.getByRole('link', { exact: true, name: 'Open this example' }).click();
  await expect(page.locator('[data-filename]')).toContainText('broken-xref.pdf');
  await overviewFinding(page, 'issues').click();
  const panel = page.getByRole('region', { name: 'PDF issues' });

  await expect(panel.getByRole('status')).toContainText('1 error');
  await expect(panel.getByRole('status')).toContainText('1 warning');
  await expect(panel.getByRole('listitem')).toHaveCount(2);
  await expect(panel).toContainText('invalid cross-reference offset 999999');
  await mkdir(resolve('.context'), { recursive: true });
  await page.screenshot({
    animations: 'disabled',
    fullPage: true,
    path: screenshotPath('broken-xref-example.png'),
  });
  await panel.getByRole('button', { name: 'Inspect file structure' }).click();
  await page.getByRole('button', { name: /startxref →/ }).click();
  await expect(page.locator('[data-hex-byte][data-selected]')).not.toHaveCount(0);
  await page.getByRole('button', { name: /^Issues/ }).click();
  await panel.getByRole('button', { name: 'Inspect 1 0 obj' }).click();
  await expect(page.getByRole('region', { name: 'Object inspector' })).toContainText('/Metadata');
  await page.getByRole('button', { exact: true, name: 'Preview' }).click();
  await expect(page.getByRole('img', { name: 'broken-xref.pdf, page 1' })).toBeVisible();
});

test('appearance button toggles modes and remembers the choice across visits and pages', async ({ page }) => {
  const root = page.locator('html');

  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page.getByRole('button', { name: 'Switch to light mode' })).toBeVisible();
  await expect(root).toHaveClass('dark');
  await page.emulateMedia({ colorScheme: 'light' });
  const darkButton = page.getByRole('button', { name: 'Switch to dark mode' });

  await expect(darkButton).toBeVisible();
  await darkButton.focus();
  await page.keyboard.press('Enter');
  await expect(root).toHaveClass('dark');
  await expect
    .poll(() => {
      return page.evaluate(() => {
        return localStorage.getItem('pdf-internals-theme');
      });
    })
    .toBe('dark');
  await page.reload();
  await expect(root).toHaveClass('dark');
  await page.goto('/guide');
  await expect(root).toHaveClass('dark');
  await page.getByRole('button', { name: 'Switch to light mode' }).click();
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(root).not.toHaveClass('dark');
  await page.goto('/about');
  await expect(darkButton).toBeVisible();
  await expect(root).not.toHaveClass('dark');
  await darkButton.click();
  await page.goto('/');
  await openMinimal(page);
  await expect(root).toHaveClass('dark');
  await page.setViewportSize({ height: 844, width: 390 });
  await expect(page.getByRole('button', { name: 'Switch to light mode' })).toBeInViewport();
  await expect(page.getByRole('button', { exact: true, name: 'Close PDF' })).toBeInViewport();
  await page.screenshot({
    animations: 'disabled',
    path: screenshotPath('dark-workspace-mobile.png'),
  });
  await page.setViewportSize({ height: 1000, width: 1440 });
  await page.screenshot({
    animations: 'disabled',
    path: screenshotPath('dark-workspace.png'),
  });
});

test('appearance remains usable when browser storage is blocked', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', {
      get() {
        throw new DOMException('Blocked', 'SecurityError');
      },
    });
  });

  await page.emulateMedia({ colorScheme: 'light' });
  await page.reload();
  await page.getByRole('button', { name: 'Switch to dark mode' }).click();
  await expect(page.locator('html')).toHaveClass('dark');
  await page.getByRole('link', { exact: true, name: 'User guide' }).click();
  await expect(page.getByRole('button', { name: 'Switch to light mode' })).toBeVisible();
  await page.getByRole('button', { name: 'Switch to light mode' }).click();
  await expect(page.locator('html')).not.toHaveClass('dark');
});

test('appearance synchronises across tabs and falls back to system for invalid saved choices', async ({ page, context }) => {
  await page.evaluate(() => {
    return localStorage.setItem('pdf-internals-theme', 'invalid');
  });

  await page.emulateMedia({ colorScheme: 'light' });
  await page.reload();
  await expect(page.getByRole('button', { name: 'Switch to dark mode' })).toBeVisible();
  const other = await context.newPage();

  await other.emulateMedia({ colorScheme: 'light' });
  await other.goto('/guide');
  await other.getByRole('button', { name: 'Switch to dark mode' }).click();
  await expect(page.getByRole('button', { name: 'Switch to light mode' })).toBeVisible();
  await expect(page.locator('html')).toHaveClass('dark');

  await other.evaluate(() => {
    return localStorage.removeItem('pdf-internals-theme');
  });

  await expect(page.getByRole('button', { name: 'Switch to dark mode' })).toBeVisible();
  await expect(page.locator('html')).not.toHaveClass('dark');
  await other.close();
});

test('pauses the home page animations with browser storage blocked', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', {
      get() {
        throw new DOMException('Blocked', 'SecurityError');
      },
    });
  });

  await page.reload();
  const pause = page.getByRole('button', { name: 'Pause animations' });

  await pause.click();
  await expect(pause).toHaveAttribute('aria-pressed', 'true');
  expect(await homeLoops(page)).toEqual([]);
  await pause.click();
  await expect(pause).toHaveAttribute('aria-pressed', 'false');
  await expect
    .poll(() => {
      return homeLoops(page);
    })
    .toContain('home-marquee');
});

test('synchronises the home page pause across tabs', async ({ page, context }) => {
  const other = await context.newPage();

  await other.goto('/');
  await other.getByRole('button', { name: 'Pause animations' }).click();
  const pause = page.getByRole('button', { name: 'Pause animations' });

  await expect(pause).toHaveAttribute('aria-pressed', 'true');
  expect(await homeLoops(page)).toEqual([]);

  await other.evaluate(() => {
    return localStorage.removeItem('pdf-internals-home-motion');
  });

  await expect(pause).toHaveAttribute('aria-pressed', 'false');
  await other.close();
});

test('theme button keeps its position across workspace and public headers', async ({ page }) => {
  for (const width of [1440, 768, 390]) {
    await page.setViewportSize({ height: 844, width });
    await page.goto('/');
    const button = page.getByRole('button', { name: /^Switch to (dark|light) mode$/ });
    const workspace = await button.boundingBox();

    expect(workspace).not.toBeNull();
    await openMinimal(page);
    const checkPosition = async () => {
      await expect(button).toBeInViewport();
      const actual = await button.boundingBox();

      expect(actual).not.toBeNull();
      for (const dimension of ['x', 'y', 'width', 'height'] as const) {
        expect(actual![dimension]).toBeCloseTo(workspace![dimension], 0);
      }
    };

    await checkPosition();
    // In-app navigation uses the public header while retaining the open PDF.
    await page.getByRole('link', { exact: true, name: 'User guide' }).click();
    await checkPosition();
    // Direct visits render static articles and the prerendered About page.
    for (const route of ['/guide', '/about']) {
      await page.goto(route);
      await checkPosition();
    }
  }
});

test('public headers match the workspace height and align the mobile identity row', async ({ page }) => {
  for (const width of [1440, 768, 390]) {
    await page.setViewportSize({ height: 844, width });
    await page.goto('/');
    const header = page.getByRole('banner');
    const identity = header.getByRole('link', { exact: true, name: 'PDF Internals' });
    const workspace = await header.boundingBox();
    const workspaceIdentity = await identity.boundingBox();

    expect(workspace!.height).toBe(58);
    const checkHeader = async () => {
      const actual = await header.boundingBox();

      expect(actual!.height).toBe(workspace!.height);
      const actualIdentity = await identity.boundingBox();

      expect(actualIdentity!.y + actualIdentity!.height / 2).toBeCloseTo(workspaceIdentity!.y + workspaceIdentity!.height / 2, 0);
      await expect(page.getByRole('banner').getByRole('link', { name: /inspector →/i })).toBeInViewport();
    };

    // Cover public navigation with an active PDF as well as direct static visits.
    await openMinimal(page);
    await page.getByRole('link', { exact: true, name: 'User guide' }).click();
    await checkHeader();
    for (const route of ['/guide', '/about']) {
      await page.goto(route);
      await checkHeader();
    }
  }
});

const mainNavigation = (page: Page) => {
  return page.getByRole('navigation', { exact: true, name: 'Main navigation' });
};

const mainLink = (name: string) => {
  return (page: Page) => {
    return mainNavigation(page).getByRole('link', { exact: true, name });
  };
};

const headerMenu = (page: Page) => {
  return mainNavigation(page).locator('summary');
};

/** The sidebar and the "On this site" menu list the same links, and only one of them shows. */
const contentLink = (name: string) => {
  return (page: Page) => {
    return page.getByRole('navigation', { exact: true, name: 'Content navigation' }).getByRole('link', { exact: true, name });
  };
};

const siteMenu = (page: Page) => {
  return page.getByRole('main').locator('summary', { hasText: 'On this site' });
};

const themeButton = (page: Page) => {
  return page.getByRole('button', { name: /^Switch to (dark|light) mode$/ });
};

const firstBreadcrumb = (page: Page) => {
  return page.getByRole('navigation', { name: 'Breadcrumb' }).getByRole('link').first();
};

const resizeWidth = (page: Page, width: number) => {
  return page.setViewportSize({ height: page.viewportSize()!.height, width });
};

/** Presses a key first, so the browser treats the focus as the keyboard's. */
const focusFromKeyboard = async (page: Page, control: Locator) => {
  await tabToNextControl(page);
  await control.focus();
  await expect(control).toBeFocused();
};

const openGuide = {
  'in the app': async (page: Page) => {
    await page.getByRole('navigation', { exact: true, name: 'Project' }).getByRole('link', { name: 'Guide' }).click();
    await expect(page.locator('[data-reading-page]')).toBeFocused();
  },
  // A static page, without the app's scripts.
  'opened directly': async (page: Page) => {
    await page.goto('/guide');
  },
};

for (const [opened, open] of Object.entries(openGuide)) {
  test.describe(`keyboard focus in the navigation of a public page ${opened}`, () => {
    for (const { control, from, name, next, target, to } of [
      {
        control: contentLink('Getting started'),
        from: 901,
        name: 'a sidebar link to "On this site"',
        next: firstBreadcrumb,
        target: siteMenu,
        to: 900,
      },
      {
        control: siteMenu,
        from: 900,
        name: '"On this site" to the first sidebar link',
        next: contentLink('Features'),
        target: contentLink('About'),
        to: 901,
      },
      { control: mainLink('Guides'), from: 761, name: 'a header link to the menu', next: themeButton, target: headerMenu, to: 760 },
      {
        control: headerMenu,
        from: 760,
        name: 'the header menu to the first link',
        next: mainLink('Guides'),
        target: mainLink('Overview'),
        to: 761,
      },
    ]) {
      test(`moves from ${name} when a resize to ${to}px hides it`, async ({ page }) => {
        await page.setViewportSize({ height: 1000, width: from });
        await open(page);
        await focusFromKeyboard(page, control(page));
        await resizeWidth(page, to);
        await expect(control(page)).toBeHidden();
        await expect(target(page)).toBeFocused();
        expect(await focusRing(target(page))).toContain('solid 2px');
        await tabToNextControl(page);
        await expect(next(page)).toBeFocused();
      });
    }

    for (const { link, menu, narrow, name, wide } of [
      { link: contentLink('Limitations'), menu: siteMenu, name: '"On this site"', narrow: 900, wide: 901 },
      { link: mainLink('Examples'), menu: headerMenu, name: 'the header menu', narrow: 760, wide: 761 },
    ]) {
      test(`stays on the same link while ${name} is open and a resize crosses ${narrow}px`, async ({ page }) => {
        // Too short for the whole sidebar, so its last link starts out of view.
        await page.setViewportSize({ height: 600, width: narrow });
        await open(page);
        await focusFromKeyboard(page, menu(page));
        await page.keyboard.press('Enter');
        await link(page).focus();

        for (const width of [wide, narrow]) {
          await resizeWidth(page, width);
          await expect(menu(page)).toBeVisible({ visible: width === narrow });
          await expect(link(page)).toBeFocused();
          await expect(link(page)).toBeInViewport({ ratio: 1 });
        }
      });
    }

    test('goes to the page after a click, so Page Down scrolls it', async ({ page }) => {
      await page.setViewportSize({ height: 600, width: 900 });
      await open(page);
      await siteMenu(page).click();
      // WebKit on macOS doesn't focus a summary that is clicked.
      await siteMenu(page).focus();
      await resizeWidth(page, 901);
      await expect(page.locator('[data-reading-page]')).toBeFocused();
      await page.keyboard.press('PageDown');
      await expect(page.getByRole('heading', { level: 1 })).not.toBeInViewport();
    });
  });
}

test('keeps the scroll position when a resize moves focus within the header', async ({ page }) => {
  await page.setViewportSize({ height: 600, width: 761 });
  await page.goto('/404.html');
  await focusFromKeyboard(page, mainLink('Guides')(page));
  await resizeWidth(page, 760);
  await expect(headerMenu(page)).toBeFocused();

  await page.goto('/guide');
  await focusFromKeyboard(page, headerMenu(page));

  await page.evaluate(() => {
    window.scrollTo(0, document.documentElement.scrollHeight);
  });

  await resizeWidth(page, 761);
  await expect(mainLink('Overview')(page)).toBeFocused();
  await settledDocumentScroll(page);
  expect(
    await page.evaluate(() => {
      return document.documentElement.scrollHeight - window.innerHeight - window.scrollY;
    })
  ).toBeLessThan(100);
});

/** A static page scrolls the document, and a page in the app scrolls its reading page. */
const readingScroll = (page: Page) => {
  return page.evaluate(() => {
    return Math.round(window.scrollY + document.querySelector('[data-reading-page]')!.scrollTop);
  });
};

/** WebKit focuses a control before it scrolls to it, so a position read straight after the focus can miss the scroll. */
const settledDocumentScroll = async (page: Page) => {
  return Math.round(await settledScrollTop(page.locator('html')));
};

const scrollReadingPage = async (page: Page) => {
  await page.evaluate(async () => {
    // A late font would move the text, and scroll anchoring the page with it.
    await document.fonts.ready;
    window.scrollTo(0, 1500);
    document.querySelector('[data-reading-page]')!.scrollTop = 1500;
  });

  const scroll = await readingScroll(page);

  expect(scroll).toBeGreaterThan(1000);

  return scroll;
};

const identityLink = (page: Page) => {
  return page.getByRole('banner').getByRole('link', { exact: true, name: 'PDF Internals' });
};

const wideHeader = [
  identityLink,
  mainLink('Overview'),
  mainLink('Guides'),
  mainLink('Examples'),
  mainLink('Open the inspector →'),
  themeButton,
];

for (const path of ['/guide', '/features', '/limitations']) {
  test(`keeps the scroll position of ${path} opened directly while tabbing through the header`, async ({ page }) => {
    await page.setViewportSize({ height: 700, width: 920 });
    await page.goto(path);
    const scroll = await scrollReadingPage(page);

    for (const control of wideHeader) {
      await tabToNextControl(page);
      await expect(control(page)).toBeFocused();
      expect(await settledDocumentScroll(page)).toBe(scroll);
    }
  });
}

test('keeps the scroll position of a page in the app while tabbing through the header', async ({ page }) => {
  await page.setViewportSize({ height: 700, width: 920 });
  await openGuide['in the app'](page);
  await focusFromKeyboard(page, identityLink(page));
  const scroll = await scrollReadingPage(page);

  for (const control of wideHeader.slice(1)) {
    await tabToNextControl(page);
    await expect(control(page)).toBeFocused();
    expect(await readingScroll(page)).toBe(scroll);
  }
});

test('keeps the scroll position of a static page while tabbing through the open header menu', async ({ page }) => {
  await page.setViewportSize({ height: 700, width: 390 });
  await page.goto('/guide');
  await focusFromKeyboard(page, headerMenu(page));
  await page.keyboard.press('Enter');
  await expect(mainLink('Overview')(page)).toBeVisible();
  const scroll = await scrollReadingPage(page);

  for (const name of ['Overview', 'Guides', 'Examples']) {
    await tabToNextControl(page);
    await expect(mainLink(name)(page)).toBeFocused();
    expect(await settledDocumentScroll(page)).toBe(scroll);
  }
});

test('keeps article links on static pages clear of the sticky header while tabbing', async ({ page }) => {
  await page.setViewportSize({ height: 700, width: 920 });
  await page.goto('/guide');
  // The header's own controls lift the scroll padding, so leave from there.
  await focusFromKeyboard(page, themeButton(page));
  const links = page.getByRole('article').getByRole('link');
  const count = await links.count();

  expect(count).toBeGreaterThan(10);
  await links.last().focus();
  const banner = (await page.getByRole('banner').boundingBox())!;

  // Backwards, so each link comes into view from behind the header.
  for (let index = count - 2; index >= 0; index -= 1) {
    const link = links.nth(index);

    await pressTab(page, 'Shift+Tab');
    await expect(link).toBeFocused();
    // Polled, because WebKit scrolls to the link only after focusing it.
    await expect
      .poll(async () => {
        return (await link.boundingBox())!.y;
      })
      .toBeGreaterThan(banner.y + banner.height);
  }
});

test('keeps the site header in view while scrolling public pages, direct or followed', async ({ page }) => {
  const checkScrolled = async (width: number) => {
    const header = page.getByRole('banner');
    const title = page.getByRole('heading', { level: 1 });

    await expect(title).toBeInViewport();
    await page.mouse.move(width / 2, 600);
    // Scroll past the title but not to the end, where the sidebar leaves with its column.
    await page.mouse.wheel(0, 800);
    await expect(title).not.toBeInViewport();
    await expect(header.getByRole('navigation', { name: 'Main navigation' })).toBeInViewport();
    const banner = (await header.boundingBox())!;

    expect(banner.y).toBe(0);
    // The section sidebar sticks at the reading page's top padding below the header, whichever element scrolls.
    if (width > 900) {
      const sidebar = page.getByRole('navigation', { name: 'Content navigation' });
      const padding = await page.locator('main[data-reading-page]').evaluate((main) => {
        return parseFloat(getComputedStyle(main).paddingTop);
      });

      await expect(sidebar).toBeInViewport();
      expect((await sidebar.boundingBox())!.y).toBeCloseTo(banner.height + padding, 0);
    }
  };

  for (const width of [1440, 390]) {
    await page.setViewportSize({ height: 844, width });
    // Static articles scroll the document under a sticky header; About scrolls inside the app shell.
    for (const route of ['/who-its-for', '/examples/large-pdf', '/about']) {
      await page.goto(route);
      await checkScrolled(width);
    }

    // Pages reached from About render inside the app shell.
    await page.getByRole('navigation', { name: 'Project' }).getByRole('link', { exact: true, name: 'Guide' }).click();
    await expect(page).toHaveURL(/\/guide$/);
    await checkScrolled(width);
  }
});

test('lands anchors on static pages below the sticky header', async ({ page }) => {
  await page.goto('/guide#keyboard-shortcuts');
  const heading = page.getByRole('heading', { name: 'Keyboard shortcuts' });

  await expect(heading).toBeInViewport();
  const banner = (await page.getByRole('banner').boundingBox())!;

  expect(banner.y).toBe(0);
  expect((await heading.boundingBox())!.y).toBeGreaterThanOrEqual(banner.height);
});

for (const compressed of [false, true]) {
  test(`page text search maps split words to ${compressed ? 'decoded' : 'original'} bytes`, async ({ page }) => {
    await cacheEngineAssets(page);
    const fixture = pageTextSearchPdf(compressed);

    await page.getByLabel('Open local PDF').setInputFiles({
      buffer: Buffer.from(fixture.bytes),
      mimeType: 'application/pdf',
      name: 'split-text.pdf',
    });
    await expect(page.getByRole('contentinfo')).toContainText('5 objects indexed');
    await selectSearchScope(page, 'pageText');
    await page.getByRole('textbox', { exact: true, name: 'Search document' }).fill('Hello');
    await page.getByRole('button', { exact: true, name: 'Run search' }).click();
    const results = page.getByRole('region', {
      exact: true,
      name: 'Search results',
    });

    await expect(results).toContainText('1 page');
    await expect(results).toContainText('1 text match');
    await expect(results.getByRole('button', { name: /Show bytes/ })).toHaveCount(1);
    const hex = page.getByRole('region', {
      exact: true,
      name: compressed ? 'Decoded stream bytes' : 'Original file bytes',
    });

    await expect(hex.locator('button[data-hex-byte][data-selected]')).toHaveCount(5);
    await expect(hex.locator('[data-hex-status]')).toContainText('5 bytes selected in 2 ranges');
    await expect(page.locator('[data-text-match]')).toContainText('TJ');
    if (compressed) {
      await page.keyboard.press('Escape');
      await page.getByRole('button', { exact: true, name: 'Original bytes' }).click();
      await expect(page.locator('[data-text-source-note]')).toContainText('Containing stream only');
      const original = page.getByRole('region', {
        exact: true,
        name: 'Original file bytes',
      });

      await expect(original.locator('button[data-hex-byte][data-selected]')).not.toHaveCount(5);
      await page.getByRole('button', { exact: true, name: 'Decoded bytes' }).click();
      await expect(hex.locator('button[data-hex-byte][data-selected]')).toHaveCount(5);
    }

    await mkdir(resolve('.context'), { recursive: true });
    await page.screenshot({
      animations: 'disabled',
      fullPage: true,
      path: screenshotPath(`page-text-${compressed ? 'decoded' : 'original'}.png`),
    });
    if (compressed) {
      await page.getByRole('button', { exact: true, name: 'Show search results' }).click();
    }

    await results.getByRole('button', { exact: true, name: 'Open page preview' }).click();
    await expect(page.getByRole('img', { exact: true, name: 'split-text.pdf, page 1' })).toBeVisible();
    const preview = page.getByRole('region', {
      exact: true,
      name: 'Rendered page preview',
    });

    await expect(preview.locator('[data-pdf-search-highlights] polygon')).toHaveCount(1);
    await expect(preview.getByRole('status')).toHaveText('1 text match on this page for “Hello”');
    await page.getByRole('textbox', { exact: true, name: 'Search document' }).fill('not-present');
    await page.getByRole('button', { exact: true, name: 'Run search' }).click();
    await expect(results).toContainText('0 pages');
    await expect(page.locator('[data-text-source-bytes]')).toHaveCount(0);
    await expect(preview.locator('[data-pdf-search-highlights]')).toHaveCount(0);
  });
}

const topOf = (byte: Locator) => {
  return byte.evaluate((element) => {
    return element.getBoundingClientRect().top;
  });
};

/**
 * Searches a PDF's page text and shows the match in Original bytes. `clickByte` clicks the byte nearest the middle of the grid,
 * then checks that it is selected and still where it was once the match has closed.
 */
const openMatchInOriginalBytes = async (page: Page, compressed: boolean, bytes: Uint8Array = pageTextSearchPdf(compressed).bytes) => {
  await cacheEngineAssets(page);
  await page.setViewportSize({ height: 700, width: 1440 });
  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(bytes),
    mimeType: 'application/pdf',
    name: 'split-text.pdf',
  });
  await expect(page.getByRole('contentinfo')).toContainText('5 objects indexed');
  await selectSearchScope(page, 'pageText');
  await page.getByRole('textbox', { exact: true, name: 'Search document' }).fill('Hello');
  await page.getByRole('button', { exact: true, name: 'Run search' }).click();
  await expect(page.getByRole('region', { exact: true, name: 'Search results' })).toContainText('1 text match');
  await page.keyboard.press('Escape');

  const hex = page.getByRole('region', { exact: true, name: 'Original file bytes' });
  const viewport = hex.locator('[data-hex-viewport]');
  const cursor = hex.locator('button[data-cursor]');
  const match = page.locator('[data-text-source-bytes]');

  if (compressed) {
    await match.getByRole('button', { exact: true, name: 'Original bytes' }).click();
  }

  await expect(match.locator('[data-text-source-note]')).toContainText(
    compressed ? 'Containing stream only' : 'Highlighted original bytes'
  );
  await expect(hex.locator('button[data-selected]').first()).toBeInViewport();

  const clickByte = async () => {
    const label = await viewport.evaluate((element) => {
      const { height, top } = element.getBoundingClientRect();
      const middle = Array.from(element.querySelectorAll('button[data-hex-byte]')).find((byte) => {
        return byte.getBoundingClientRect().top > top + height / 2;
      });

      return middle!.getAttribute('aria-label')!;
    });
    const byte = hex.getByRole('button', { exact: true, name: label });
    const top = await topOf(byte);

    await byte.click();
    await expect(match).toHaveCount(0);
    await expect(cursor).toHaveAttribute('aria-label', label);
    await expect(byte).toBeFocused();
    // The note's height isn't a whole number of pixels, and a scroll position can be rounded to one.
    await expect
      .poll(async () => {
        return Math.abs((await topOf(byte)) - top);
      })
      .toBeLessThan(1);

    return label;
  };

  return { clickByte, cursor, hex, match, viewport };
};

for (const compressed of [false, true]) {
  const stream = compressed ? 'a compressed' : 'an uncompressed';

  test(`selects an original byte in place while a page-text match in ${stream} stream is showing`, async ({ page }) => {
    const { clickByte, cursor, hex, viewport } = await openMatchInOriginalBytes(page, compressed);
    const label = await clickByte();

    await expect(hex.locator('[data-hex-status]')).toContainText('Object ');

    // The bytes are the usual view again, so another tab of the object keeps them in place.
    const scrollTop = await scrollTopOf(viewport);

    await documentInspection(page).getByRole('tab', { exact: true, name: 'Source' }).click();
    await expect(documentInspection(page).getByRole('tabpanel', { exact: true, name: 'Source' })).toBeVisible();
    await expect(cursor).toHaveAttribute('aria-label', label);
    expect(await scrollTopOf(viewport)).toBe(scrollTop);
  });
}

test('selects an original byte in place at the end of the file while a page-text match is showing', async ({ page }) => {
  const { clickByte, viewport } = await openMatchInOriginalBytes(page, false);

  // The grid gets taller when the match closes, so its last scroll position is a smaller one.
  await viewport.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });

  await expect(viewport.locator('button[data-hex-byte]').last()).toBeInViewport();
  await clickByte();
});

test('keeps a byte in view when its click closes a page-text match and wraps the hex status bar', async ({ page }) => {
  // The status bar's longest byte name is the one for 0x17.
  const content = `BT /F1 12 Tf 72 700 Td (Hello) Tj ET\n%${'\x17'.repeat(2000)}`;
  const { bytes } = classicPdf([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 /Resources << /Font << /F1 5 0 R >> >> >>'],
    [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>'],
    [4, `<< /Length ${content.length} >>\nstream\n${content}\nendstream`],
    [5, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'],
  ]);
  const { cursor, hex, match, viewport } = await openMatchInOriginalBytes(page, false, bytes);
  const barHeight = () => {
    return hex.locator('[data-hex-status]').evaluate((element) => {
      return element.getBoundingClientRect().height;
    });
  };

  await page.setViewportSize({ height: 700, width: 1024 });

  // The bottom row, which the taller bar would cover.
  await viewport.evaluate((element) => {
    element.scrollTop = 126 * 26 - element.clientHeight;
  });

  const byte = hex.getByRole('button', { name: 'Offset 1000,' });

  await expect(byte).toBeInViewport({ ratio: 0.99 });
  const height = await barHeight();

  await byte.click();
  await expect(match).toHaveCount(0);
  await expect(cursor).toHaveAttribute('aria-label', /^Offset 1000,/);
  await expect.poll(barHeight).toBeGreaterThan(height);
  await expect(byte).toBeInViewport({ ratio: 0.99 });
});

/** Opens a PDF with one content stream and searches its page text for `term`. The font `/F2` can't be mapped to bytes. */
const searchContentStream = async (page: Page, content: string, compressed: boolean, term: string) => {
  await cacheEngineAssets(page);
  await page.setViewportSize({ height: 700, width: 1440 });
  const data = compressed ? (await import('node:zlib')).deflateSync(Buffer.from(content)) : Buffer.from(content);
  const { bytes } = classicPdf([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> >>'],
    [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>'],
    [
      4,
      Buffer.concat([
        Buffer.from(`<< /Length ${data.length}${compressed ? ' /Filter /FlateDecode' : ''} >>\nstream\n`),
        data,
        Buffer.from('\nendstream'),
      ]),
    ],
    [5, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'],
    [
      6,
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding << /BaseEncoding /WinAnsiEncoding /Differences [2 /fi 87 /A 87 /W] >> >>',
    ],
  ]);

  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(bytes),
    mimeType: 'application/pdf',
    name: 'content-stream.pdf',
  });
  await expect(page.getByRole('contentinfo')).toContainText('6 objects indexed');
  await selectSearchScope(page, 'pageText');

  const search = async (next: string) => {
    await page.getByRole('textbox', { exact: true, name: 'Search document' }).fill(next);
    await page.getByRole('button', { exact: true, name: 'Run search' }).click();
    await expect(page.getByRole('region', { exact: true, name: 'Search results' })).toContainText('1 text match');
    await expect(page.locator('[data-search-result]')).toContainText(next);
    await page.keyboard.press('Escape');
  };

  await search(term);

  return { matchOffset: Buffer.from(bytes).indexOf(`(${term})`) + 1, search };
};

test('opens a word with a joined letter on its bytes in a font with its own character codes', async ({ page }) => {
  await searchContentStream(page, 'BT /F2 12 Tf 72 700 Td (\\002nd) Tj ET', false, 'find');
  const selected = page.getByRole('region', { exact: true, name: 'Original file bytes' }).locator('button[data-selected]');

  // The joined letter is the escape \002, four bytes, before n and d.
  await expect(selected).toHaveCount(6);
  await expect(selected.first()).toHaveAttribute('aria-label', /byte 5C/);
});

test('opens a page-text match on its original bytes, far from the start of their object', async ({ page }) => {
  const content = `%${'padding '.repeat(1000)}\nBT /F1 12 Tf 72 700 Td (Hello) Tj ET\n%${'padding '.repeat(1000)}`;
  const { matchOffset, search } = await searchContentStream(page, content, false, 'Hello');
  const hex = page.getByRole('region', { exact: true, name: 'Original file bytes' });
  const status = hex.locator('[data-hex-status]');
  const selected = hex.locator('button[data-selected]');
  const expectMatch = async () => {
    await expect(selected).toHaveCount(5);
    await expect(selected.first()).toHaveAttribute('aria-label', new RegExp(`^Offset ${matchOffset},`));
    await expect(selected.first()).toBeInViewport();
    await expect(status).toContainText('5 bytes selected');
    await expect(status).not.toContainText('Object');
  };

  await expectMatch();

  // The same view shows the next match too, so one that opens after a click elsewhere has to scroll back.
  await hex.locator('[data-hex-viewport]').evaluate((element) => {
    element.scrollTop = 0;
  });

  await hex.getByRole('button', { name: 'Offset 40,' }).click();
  await expect(status).toContainText('Object 1 0');
  await search('Hello');
  await expectMatch();
  await expect(hex.locator('button[data-cursor]')).toHaveCount(0);
});

for (const compressed of [false, true]) {
  test(`shows an exact ${compressed ? 'decoded' : 'original'} match after a candidate one in the same stream`, async ({ page }) => {
    const content = 'BT /F2 12 Tf 72 700 Td (World) Tj ET\nBT /F1 12 Tf 72 600 Td (Hello) Tj ET';
    const { search } = await searchContentStream(page, content, compressed, 'World');
    const match = page.locator('[data-text-source-bytes]');
    const decoded = page.getByRole('region', { exact: true, name: 'Decoded stream bytes' });
    const original = page.getByRole('region', { exact: true, name: 'Original file bytes' });

    // A candidate opens on its original bytes. Choosing the decoded ones must not carry over to the exact match.
    await expect(match.locator('[data-text-source-note]')).toContainText('Exact text bytes could not be mapped');
    await expect(original).toBeVisible();
    await match.getByRole('button', { exact: true, name: 'Decoded bytes' }).click();
    await expect(decoded.locator('button[data-hex-byte]').first()).toBeVisible();
    await expect(decoded.locator('button[data-selected]')).toHaveCount(0);

    await search('Hello');
    const exact = compressed ? decoded : original;

    await expect(match.locator('[data-text-source-note]')).toContainText('encode matching source text');
    await expect(compressed ? original : decoded).toHaveCount(0);
    await expect(exact.locator('button[data-selected]')).toHaveCount(5);
    await expect(exact.locator('button[data-selected]').first()).toBeInViewport();
    await expect(exact.locator('[data-hex-status]')).toContainText('5 bytes selected');
  });
}

/** Searches a two-page PDF for "hello" and previews page 1, which is rotated 90° and has both matches near its right edge. */
const openRotatedSearchPreview = async (page: Page) => {
  await cacheEngineAssets(page);
  const content = 'BT /F1 12 Tf 72 700 Td (Hello Hello) Tj ET';
  const other = 'BT /F1 12 Tf 72 700 Td (Other page) Tj ET';
  const fixture = classicPdf([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R 6 0 R] /Count 2 /Resources << /Font << /F1 5 0 R >> >> >>'],
    [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Rotate 90 /Contents 4 0 R >>'],
    [4, `<< /Length ${content.length} >>\nstream\n${content}\nendstream`],
    [5, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'],
    [6, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 7 0 R >>'],
    [7, `<< /Length ${other.length} >>\nstream\n${other}\nendstream`],
  ]);

  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(fixture.bytes),
    mimeType: 'application/pdf',
    name: 'rotated-search.pdf',
  });
  await expect(page.getByRole('contentinfo')).toContainText('7 objects indexed');
  await selectSearchScope(page, 'pageText');
  await page.getByRole('textbox', { exact: true, name: 'Search document' }).fill('hello');
  await page.getByRole('button', { exact: true, name: 'Run search' }).click();
  await page.getByRole('button', { exact: true, name: 'Open page preview' }).click();
  const preview = page.getByRole('region', {
    exact: true,
    name: 'Rendered page preview',
  });
  const polygons = preview.locator('[data-pdf-search-highlights] polygon');
  const image = preview.getByRole('img');

  await expect(polygons).toHaveCount(2);
  await expect(polygons.first()).toBeInViewport();
  await expect(preview.getByRole('status')).toHaveText('2 text matches on this page for “hello”');

  return { image, polygons, preview };
};

/**
 * Where the first highlight sits on the page image, as fractions of the image's size. The preview scrolls a match into view a
 * frame after the page renders, so both boxes come from one call: a scroll between two calls would look like a moved highlight.
 */
const relativeHighlight = (preview: Locator) => {
  return preview.evaluate((element) => {
    const mark = element.querySelector('[data-pdf-search-highlights] polygon')!.getBoundingClientRect();
    const bounds = element.querySelector('img')!.getBoundingClientRect();

    return {
      height: mark.height / bounds.height,
      width: mark.width / bounds.width,
      x: (mark.x - bounds.x) / bounds.width,
      y: (mark.y - bounds.y) / bounds.height,
    };
  });
};

const expectSamePlace = (actual: Awaited<ReturnType<typeof relativeHighlight>>, expected: typeof actual) => {
  for (const key of ['x', 'y', 'width', 'height'] as const) {
    expect(actual[key], key).toBeCloseTo(expected[key], 3);
  }
};

test('preview search highlights follow page rotation, zoom and page navigation', async ({ page }) => {
  const { image, polygons, preview } = await openRotatedSearchPreview(page);
  const before = await relativeHighlight(preview);

  // Rotated text is vertical near the right side of this landscape page.
  expect(before.x).toBeGreaterThan(0.8);
  expect(before.y).toBeLessThan(0.2);
  expect((await polygons.first().boundingBox())!.height).toBeGreaterThan((await polygons.first().boundingBox())!.width);
  await preview.getByRole('button', { exact: true, name: 'Zoom in preview' }).click();
  await expect(preview.getByText('125%', { exact: true })).toBeVisible();
  await expect(polygons).toHaveCount(2);
  expectSamePlace(await relativeHighlight(preview), before);

  await preview.getByRole('button', { exact: true, name: 'Next preview page' }).click();
  await expect(image).toHaveAttribute('alt', 'rotated-search.pdf, page 2');
  await expect(polygons).toHaveCount(0);
  await expect(preview.getByRole('status')).toHaveText('0 text matches on this page for “hello”');
  await preview.getByRole('button', { exact: true, name: 'Previous preview page' }).click();
  await expect(polygons).toHaveCount(2);
  await page.getByRole('button', { exact: true, name: 'Clear search' }).click();
  await expect(polygons).toHaveCount(0);
  await expect(image).toBeVisible();
  await upload(page, 'minimal.pdf');
  await page.getByRole('button', { exact: true, name: 'Page preview' }).click();
  await expect(preview.getByRole('img', { exact: true, name: 'minimal.pdf, page 1' })).toBeVisible();
  await expect(polygons).toHaveCount(0);
});

test('preview search highlights keep their place while the zoomed page scrolls to them', async ({ page }) => {
  const { polygons, preview } = await openRotatedSearchPreview(page);
  const before = await relativeHighlight(preview);

  // The scroll waits for an animation frame, so holding frames stops the preview between the render and the scroll.
  const frames = await page.evaluateHandle(() => {
    const requestFrame = window.requestAnimationFrame;
    const held: FrameRequestCallback[] = [];

    window.requestAnimationFrame = (callback) => {
      return held.push(callback);
    };

    return {
      held,
      release: () => {
        window.requestAnimationFrame = requestFrame;

        held.forEach((callback) => {
          callback(performance.now());
        });
      },
    };
  });

  await preview.getByRole('button', { exact: true, name: 'Zoom in preview' }).click();
  await expect(preview.getByText('125%', { exact: true })).toBeVisible();
  await expect(polygons).toHaveCount(2);
  await expect
    .poll(() => {
      return frames.evaluate(({ held }) => {
        return held.length;
      });
    })
    .toBeGreaterThan(0);
  await expect(polygons.first()).not.toBeInViewport();
  expectSamePlace(await relativeHighlight(preview), before);

  await frames.evaluate(({ release }) => {
    release();
  });

  await expect(polygons.first()).toBeInViewport();
  expectSamePlace(await relativeHighlight(preview), before);
});

test('page text search labels unsupported font mappings as candidate streams on mobile', async ({ page }) => {
  await cacheEngineAssets(page);
  await page.setViewportSize({ height: 844, width: 390 });
  const fixture = pageTextSearchPdf(false, true);

  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(fixture.bytes),
    mimeType: 'application/pdf',
    name: 'custom-font.pdf',
  });
  await expect(page.getByRole('contentinfo')).toContainText('5 objects indexed');
  await selectSearchScope(page, 'pageText');
  await page.getByRole('textbox', { exact: true, name: 'Search document' }).fill('Hello');
  await page.getByRole('button', { exact: true, name: 'Run search' }).click();
  const results = page.getByRole('region', {
    exact: true,
    name: 'Search results',
  });

  await expect(results).toContainText('1 page');
  await expect(results.getByRole('button', { name: /Inspect content stream/i })).toHaveCount(1);
  await expect(page.locator('[data-text-source-note]')).toContainText('Exact text bytes could not be mapped');
  await expect(results).toContainText('Exact word bytes could not be mapped');
  const original = page.getByRole('region', {
    exact: true,
    name: 'Original file bytes',
  });

  await expect(original.locator('button[data-hex-byte][data-selected]').first()).toBeVisible();
  await expect(page.locator('[data-text-source-note]')).toContainText('not an exact word match');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { exact: true, name: 'Decoded bytes' }).click();
  await expect(
    page.getByRole('region', { exact: true, name: 'Decoded stream bytes' }).locator('button[data-hex-byte][data-selected]')
  ).toHaveCount(0);
  expect(
    await page.evaluate(() => {
      return document.documentElement.scrollWidth > innerWidth;
    })
  ).toBe(false);
  await page.getByRole('button', { exact: true, name: 'Show search results' }).click();
  await results.getByRole('button', { exact: true, name: 'Open page preview' }).click();
  const preview = page.getByRole('region', {
    exact: true,
    name: 'Rendered page preview',
  });

  await expect(preview.locator('[data-pdf-search-highlights] polygon')).toHaveCount(1);
  await expect(preview.getByRole('status')).toHaveText('1 text match on this page for “Hello”');
  await page.getByRole('button', { exact: true, name: 'Clear search' }).click();
  await expect(page.locator('[data-text-source-bytes]')).toHaveCount(0);
  await expect(preview.locator('[data-pdf-search-highlights]')).toHaveCount(0);
});

test('page text search uses the unlock password and keeps encrypted source bytes distinct', async ({ page }) => {
  await cacheEngineAssets(page);
  await page.getByLabel('Open local PDF').setInputFiles(resolve('tests/fixtures/encryption/AES-256-password.pdf'));
  const password = page.getByLabel('PDF password', { exact: true });

  await password.fill('secret');
  await password.press('Enter');
  await expect(password).toHaveCount(0);
  await selectSearchScope(page, 'pageText');
  await page.getByRole('textbox', { exact: true, name: 'Search document' }).fill('Hello');
  await page.getByRole('button', { exact: true, name: 'Run search' }).click();
  await expect(page.getByRole('region', { exact: true, name: 'Search results' })).toContainText('1 page');
  await expect(
    page.getByRole('region', { exact: true, name: 'Decoded stream bytes' }).locator('button[data-hex-byte][data-selected]')
  ).toHaveCount(5);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { exact: true, name: 'Original bytes' }).click();
  await expect(page.locator('[data-text-source-note]')).toContainText('Containing stream only');
});

test('cancels a pending page text search when the document is replaced', async ({ page }) => {
  await cacheEngineAssets(page);
  await openMinimal(page);
  let release!: () => void;
  const gate = new Promise<void>((done) => {
    release = done;
  });

  await page.route('**/*.wasm*', async (route) => {
    await gate;

    await route.continue().catch(() => {
      return undefined;
    });
  });

  await selectSearchScope(page, 'pageText');
  await page.getByRole('textbox', { exact: true, name: 'Search document' }).fill('Hello');
  const loading = page.waitForRequest((request) => {
    return request.url().includes('.wasm');
  });

  await page.getByRole('button', { exact: true, name: 'Run search' }).click();
  await loading;
  await page.getByLabel('Open local PDF').setInputFiles(samplePath('minimal.pdf'));
  await expect(page.getByRole('contentinfo')).toContainText('5 objects indexed');
  release();
  await page.unrouteAll({ behavior: 'wait' });
  await expect(page.getByRole('region', { exact: true, name: 'Search results' })).toHaveCount(0);
  await expect(page.locator('[data-text-source-bytes]')).toHaveCount(0);
  await selectSearchScope(page, 'pageText');
  await page.getByRole('textbox', { exact: true, name: 'Search document' }).fill('internals');
  await page.getByRole('button', { exact: true, name: 'Run search' }).click();
  await expect(page.getByRole('region', { exact: true, name: 'Search results' })).toContainText('1 page');
  await expect(
    page.getByRole('region', { exact: true, name: 'Original file bytes' }).locator('button[data-hex-byte][data-selected]')
  ).toHaveCount(9);
});

test('page text search waits for a slow engine download before its time limit starts', async ({ page }) => {
  await cacheEngineAssets(page);
  await page.clock.install();
  await openMinimal(page);
  let release!: () => void;
  const gate = new Promise<void>((done) => {
    release = done;
  });

  await page.route('**/*.wasm*', async (route) => {
    await gate;

    // Fall back to the cached engine asset route rather than the network.
    await route.fallback().catch(() => {
      return undefined;
    });
  });

  await selectSearchScope(page, 'pageText');
  await page.getByRole('textbox', { exact: true, name: 'Search document' }).fill('internals');
  const loading = page.waitForRequest((request) => {
    return request.url().includes('.wasm');
  });

  await page.getByRole('button', { exact: true, name: 'Run search' }).click();
  await loading;
  await page.clock.runFor(30_000);
  const results = page.getByRole('region', { exact: true, name: 'Search results' });

  await expect(results).toContainText('Loading the page text engine… · page text');
  await expect(results).not.toContainText('Searching for');
  await results.screenshot({ path: screenshotPath('page-text-engine-loading.png') });
  release();
  await expect(results).toContainText('1 page');
  await expect(results).not.toContainText('exceeded 15 seconds');
});

test('searches page text on another try when the first download never ended', async ({ page }) => {
  await page.clock.install();
  await openMinimal(page);
  const search = LATER_FILES['the search'];

  // Never answered, as when a phone changes network.
  await page.route(search, () => {
    return undefined;
  });

  const loading = page.waitForRequest(search);

  await selectSearchScope(page, 'pageText');
  await page.getByRole('textbox', { exact: true, name: 'Search document' }).fill('internals');
  await page.getByRole('button', { exact: true, name: 'Run search' }).click();
  await loading;
  await page.clock.runFor(121_000);
  const results = page.getByRole('region', { exact: true, name: 'Search results' });

  await expect(results).toContainText('did not load within 2 minutes');
  await page.unroute(search);
  await results.getByRole('button', { exact: true, name: 'Try again' }).click();
  await expect(results).toContainText('1 page · page text');
});

test('cancelling page text search or opening another pdf cancels the engine download', async ({ page }) => {
  await openMinimal(page);

  // Hold the download open so only cancellation can end it.
  await page.route('**/*.wasm*', () => {
    return undefined;
  });

  await selectSearchScope(page, 'pageText');
  await page.getByRole('textbox', { exact: true, name: 'Search document' }).fill('internals');
  const loading = page.waitForRequest((request) => {
    return request.url().includes('.wasm');
  });

  await page.getByRole('button', { exact: true, name: 'Run search' }).click();
  const download = await loading;
  const cancelled = page.waitForEvent('requestfailed', (request) => {
    return request === download;
  });
  const results = page.getByRole('region', { exact: true, name: 'Search results' });

  await results.getByRole('button', { exact: true, name: 'Cancel search' }).click();
  await expect(results).toContainText('Search cancelled for “internals”');
  await cancelled;
  const reloading = page.waitForRequest((request) => {
    return request.url().includes('.wasm') && request !== download;
  });

  await page.getByRole('button', { exact: true, name: 'Run search' }).click();
  const next = await reloading;
  const replaced = page.waitForEvent('requestfailed', (request) => {
    return request === next;
  });

  await page.getByLabel('Open local PDF').setInputFiles(samplePath('compressed.pdf'));
  await expect(page.locator('[data-filename]')).toContainText('compressed.pdf');
  await replaced;
});

test('page text search blames the engine, not the file, when the engine fails to load', async ({ page }) => {
  await cacheEngineAssets(page);
  await page.clock.install();
  await openMinimal(page);
  let release!: () => void;
  const gate = new Promise<void>((done) => {
    release = done;
  });

  await page.route('**/*.wasm*', async (route) => {
    await gate;

    await route.abort().catch(() => {
      return undefined;
    });
  });

  await selectSearchScope(page, 'pageText');
  const search = page.getByRole('textbox', { exact: true, name: 'Search document' });

  await search.fill('internals');
  const loading = page.waitForRequest((request) => {
    return request.url().includes('.wasm');
  });

  await page.getByRole('button', { exact: true, name: 'Run search' }).click();
  await loading;
  await page.clock.runFor(121_000);
  const results = page.getByRole('region', { exact: true, name: 'Search results' });

  await expect(results).toContainText('The page text engine did not load within 2 minutes. Check your connection and search again.');
  await page.getByRole('button', { exact: true, name: 'Run search' }).click();
  release();
  await expect(results).toContainText('The page text engine could not load. Check your connection and search again.');
  await expect(results).not.toContainText('smaller PDF');
});

for (const width of [1440, 390]) {
  test(`shows why a page text search failed above results that were scrolled down at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ height: 844, width });

    await upload(page, 'resources.pdf');
    await removeRelease(page);
    const search = page.getByRole('textbox', { exact: true, name: 'Search document' });
    const results = page.getByRole('region', { exact: true, name: 'Search results' });
    const body = results.locator('[data-search-results-body]');
    const top = () => {
      return body.evaluate((element) => {
        return element.scrollTop;
      });
    };

    const reload = results.getByRole('button', { exact: true, name: 'Reload page' });
    const next = results.getByRole('button', { exact: true, name: 'Next search result' });

    await search.fill('0');
    await search.press('Enter');
    await expect(next).toBeEnabled();
    await results.getByRole('button', { exact: true, name: 'Previous search result' }).click();
    await expect.poll(top).toBeGreaterThan(100);
    await selectSearchScope(page, 'pageText');
    await search.fill('internals');
    await search.press('Enter');
    await expect(reload).toBeInViewport({ ratio: 1 });
    await expect.poll(top).toBe(0);

    // The active result is brought into view again within this time if a browser drops the scroll to it.
    await page.waitForTimeout(800);
    expect(await top()).toBe(0);
    await search.press('Escape');
    await page.getByRole('button', { exact: true, name: 'Show search results' }).click();
    await expect(reload).toBeInViewport({ ratio: 1 });

    // The earlier results can still be stepped through.
    await results.getByRole('button', { exact: true, name: 'Previous search result' }).click();
    await expect.poll(top).toBeGreaterThan(100);
  });
}

for (const { opens, reopens, width } of [
  { opens: 'a local file', reopens: 'You will need to open your PDF again.', width: 1440 },
  { opens: 'a sample', reopens: 'The sample opens again after the reload.', width: 390 },
]) {
  test(`offers a reload when a deploy has removed the page text engine, with ${opens} open at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ height: 844, width });

    if (opens === 'a sample') {
      await page.goto('/?sample=minimal');
      await expect(page.getByRole('contentinfo')).toContainText('5 objects indexed');
    } else {
      await upload(page, 'minimal.pdf');
    }

    await removeRelease(page);
    const search = page.getByRole('textbox', { exact: true, name: 'Search document' });
    const results = page.getByRole('region', { exact: true, name: 'Search results' });

    // One short result, whose height the panel keeps while the next search runs.
    await search.fill('Catalog');
    await search.press('Enter');
    await expect(results).toContainText('1 match');
    await page.keyboard.press('Escape');
    await selectSearchScope(page, 'pageText');
    await search.fill('internals');
    await search.press('Enter');
    await expect(results.getByRole('status').filter({ hasText: 'could not load' })).toContainText(reopens);
    const reload = results.getByRole('button', { exact: true, name: 'Reload page' });

    await expect(reload).toBeInViewport({ ratio: 1 });
    await page.unrouteAll({ behavior: 'wait' });
    await Promise.all([page.waitForEvent('framenavigated'), reload.click()]);
    await expect(search).toHaveCount(opens === 'a sample' ? 1 : 0);
  });
}

for (const width of [1440, 390]) {
  test(`keeps popover results stable while searching and preserves them when hidden at ${width}px`, async ({ page }) => {
    await page.addInitScript(() => {
      const postMessage = Worker.prototype.postMessage;
      const pending: {
        worker: Worker;
        message: unknown;
      }[] = [];
      let released = false;

      Worker.prototype.postMessage = function (message) {
        if (!released && message?.type === 'stream') {
          pending.push({ message, worker: this });
        } else {
          postMessage.call(this, message, []);
        }
      };

      window.addEventListener('release-search', () => {
        released = true;
        for (const { worker, message } of pending) {
          postMessage.call(worker, message, []);
        }
      });
    });

    await page.reload();
    await page.setViewportSize({ height: 1000, width });
    await openMinimal(page);
    const search = page.getByRole('textbox', {
      exact: true,
      name: 'Search document',
    });
    const results = page.getByRole('region', {
      exact: true,
      name: 'Search results',
    });

    await search.fill('0');
    await search.press('Enter');
    const matches = results.locator('[data-search-matches] button');

    await expect(matches).toHaveCount(5);
    const height = (await results.boundingBox())!.height;

    expect(height).toBeGreaterThan(200);
    expect(height).toBeLessThanOrEqual(600);
    const panel = await results.elementHandle();

    await search.fill('Hello');
    await selectSearchScope(page, 'decoded');
    await expect(results).toContainText('Searching for “Hello”…');
    await expect(matches).toHaveCount(5);
    await expect(results.locator('[data-search-previous]')).toHaveText('Previous results for “0”');
    await expect(results.locator('[data-search-matches]')).toHaveCSS('opacity', '0.55');
    expect((await results.boundingBox())!.height).toBe(height);
    await expect(matches.first()).toBeDisabled();

    await page.evaluate(() => {
      return window.dispatchEvent(new Event('release-search'));
    });

    await expect(matches).toHaveCount(1);
    await expect(results).toContainText('1 match');
    expect((await results.boundingBox())!.height).toBeLessThan(height);
    expect(
      await panel!.evaluate((element) => {
        return element === document.querySelector('[data-search-results]');
      })
    ).toBe(true);
    await search.fill('no-such-text');
    await search.press('Enter');
    await expect(results).toContainText('0 matches');
    expect((await results.boundingBox())!.height).toBeLessThan(height);
    // Inspecting outside the popover hides it without discarding the query or results.
    if (width < 900) {
      await page.keyboard.press('Escape');
      await page.getByRole('button', { exact: true, name: 'Explorer' }).click();
    }

    await page.getByRole('button', { exact: true, name: 'Overview' }).click();
    await expect(results).toHaveCount(0);
    await expect(search).toHaveValue('no-such-text');
    await page.getByRole('button', { exact: true, name: 'Back' }).click();
    await page.getByRole('button', { exact: true, name: 'Show search results' }).click();
    await expect(results).toContainText('0 matches');
    await search.fill('');
    await expect(results).toHaveCount(0);
  });
}

test('clearing a query cancels the pending results and the close button clears the query too', async ({ page }) => {
  await page.addInitScript(() => {
    const postMessage = Worker.prototype.postMessage;
    const pending: {
      worker: Worker;
      message: unknown;
    }[] = [];
    let released = false;

    Worker.prototype.postMessage = function (message) {
      if (!released && message?.type === 'stream') {
        pending.push({ message, worker: this });
      } else {
        postMessage.call(this, message, []);
      }
    };

    window.addEventListener('release-search', () => {
      released = true;
      for (const { worker, message } of pending) {
        postMessage.call(worker, message, []);
      }
    });
  });

  await page.reload();
  await openMinimal(page);
  const search = page.getByRole('textbox', {
    exact: true,
    name: 'Search document',
  });
  const results = page.getByRole('region', {
    exact: true,
    name: 'Search results',
  });

  await selectSearchScope(page, 'decoded');
  await search.fill('Hello');
  await search.press('Enter');
  await expect(results).toContainText('Searching for “Hello”…');
  await search.fill('');
  await expect(results).toHaveCount(0);

  await page.evaluate(() => {
    return window.dispatchEvent(new Event('release-search'));
  });

  // A subsequent search must work and must not inherit results from the cancelled query.
  await selectSearchScope(page, 'text');
  await search.fill('not-present');
  await search.press('Enter');
  await expect(results).toContainText('0 matches');
  await page.getByRole('button', { exact: true, name: 'Clear search' }).click();
  await expect(search).toHaveValue('');
  await expect(results).toHaveCount(0);
});

for (const width of [1440, 390]) {
  test(`labels retained results during loading, cancellation and failure at ${width}px`, async ({ page }) => {
    await page.addInitScript(() => {
      const postMessage = Worker.prototype.postMessage;
      const pending: {
        worker: Worker;
        message: unknown;
      }[] = [];
      let released = false;

      Worker.prototype.postMessage = function (message) {
        if (!released && message?.type === 'stream') {
          pending.push({ message, worker: this });
        } else {
          postMessage.call(this, message, []);
        }
      };

      window.addEventListener('release-search', () => {
        released = true;
        for (const { worker, message } of pending) {
          postMessage.call(worker, message, []);
        }
      });
    });

    await page.reload();
    await page.setViewportSize({ height: 1000, width });
    await openMinimal(page);
    const search = page.getByRole('textbox', {
      exact: true,
      name: 'Search document',
    });
    const results = page.getByRole('region', {
      exact: true,
      name: 'Search results',
    });
    const matches = results.locator('[data-search-matches] button');

    await search.fill('0');
    await search.press('Enter');
    await expect(matches).toHaveCount(5);
    await page.clock.install();
    await search.fill('Hello');
    await page.getByRole('combobox', { exact: true, name: 'Search scope' }).click();
    const decoded = page.getByRole('option', {
      exact: true,
      name: 'Decoded streams',
    });

    await expect(decoded).toBeVisible();
    // Freeze before the search starts, using the browser clock rather than host
    // time. Force the click because actionability's animation frames are paused.
    await page.clock.pauseAt(
      await page.evaluate(() => {
        return Date.now() + 1000;
      })
    );
    await decoded.click({ force: true });
    await expect(results).toContainText('Searching for “Hello”…');
    await page.clock.runFor(599);
    await expect(results.getByRole('button', { exact: true, name: 'Cancel search' })).toHaveCount(0);
    await page.clock.runFor(1);
    await expect(results.getByRole('button', { exact: true, name: 'Cancel search' })).toHaveText('Cancel');
    await page.clock.resume();
    await search.fill('edited while searching');
    await expect(results).toContainText('Searching for “Hello”…');
    await expect(results.locator('[data-search-previous]')).toHaveText('Previous results for “0”');
    await expect(matches.first()).toBeDisabled();
    await mkdir(resolve('.context'), { recursive: true });
    await results.screenshot({
      animations: 'disabled',
      path: screenshotPath(`search-refined-loading-${width}.png`),
    });
    await expect(results.getByRole('button', { exact: true, name: 'Cancel search' })).toHaveText('Cancel');
    await results.getByRole('button', { exact: true, name: 'Cancel search' }).click();
    await expect(results).toContainText('Search cancelled for “Hello”');
    await expect(search).toBeFocused();
    await expect(results.locator('[data-search-previous]')).toHaveText('Previous results for “0”');
    await expect(matches).toHaveCount(5);
    await expect(matches.first()).toBeEnabled();
    await expect(results.locator('[data-search-matches]')).toHaveCSS('opacity', '1');

    await page.evaluate(() => {
      return window.dispatchEvent(new Event('release-search'));
    });

    await selectSearchScope(page, 'hex');
    await search.fill('ZZ');
    await search.press('Enter');
    await expect(results).toContainText('Search failed for “ZZ”');
    await expect(results).toContainText('Enter complete hex bytes');
    await expect(results.locator('[data-search-previous]')).toHaveText('Previous results for “0”');
    await expect(matches).toHaveCount(5);
    await selectSearchScope(page, 'objects');
    await search.fill('not-present');
    await search.press('Enter');
    await expect(results).toContainText('0 matches');
    await expect(results.locator('[data-search-previous]')).toHaveCount(0);
    expect((await results.boundingBox())!.height).toBeLessThan(400);
    expect(
      await page.evaluate(() => {
        return document.documentElement.scrollWidth > innerWidth;
      })
    ).toBe(false);
  });
}

for (const width of [1440, 390]) {
  test(`shows a vertical search popover without shifting the workspace at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ height: 1000, width });
    await openMinimal(page);
    const workspace = page.locator(width < 900 ? '[data-workspace="mobile"]' : '[data-workspace="desktop"]');
    const before = await workspace.boundingBox();
    const search = page.getByRole('textbox', {
      exact: true,
      name: 'Search document',
    });

    await selectSearchScope(page, 'text');
    await search.fill('0');
    await search.press('Enter');
    const results = page.getByRole('region', {
      exact: true,
      name: 'Search results',
    });
    const rows = results.locator('[data-search-result]');

    await expect(results).toBeVisible();
    await expect
      .poll(() => {
        return rows.count();
      })
      .toBeGreaterThan(10);
    const after = await workspace.boundingBox();

    expect(after!.y).toBe(before!.y);
    expect(after!.height).toBe(before!.height);
    const first = (await rows.nth(0).boundingBox())!;
    const second = (await rows.nth(1).boundingBox())!;

    expect(second.x).toBe(first.x);
    expect(second.y).toBeGreaterThanOrEqual(first.y + first.height);
    expect(first.height).toBeGreaterThan(40);
    const body = results.locator('[data-search-results-body]');

    expect(
      await body.evaluate((element) => {
        return element.scrollHeight > element.clientHeight;
      })
    ).toBe(true);
    const bounds = (await results.boundingBox())!;

    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
    await mkdir(resolve('.context'), { recursive: true });
    await page.screenshot({
      animations: 'disabled',
      fullPage: true,
      path: screenshotPath(`search-popover-${width}.png`),
    });
    await search.press('ArrowDown');
    await expect(rows.nth(0)).toBeFocused();
    await rows.nth(0).press('ArrowDown');
    await expect(rows.nth(1)).toBeFocused();
    await expect(rows.nth(1)).toHaveAttribute('aria-current', 'true');
    await rows.nth(1).press('Enter');
    await expect(results).toHaveCount(0);
    await expect(search).toHaveValue('0');
    await page.getByRole('button', { exact: true, name: 'Show search results' }).click();
    await expect(rows.nth(1)).toHaveAttribute('aria-current', 'true');
    await rows.nth(1).press('Escape');
    await expect(results).toHaveCount(0);
    await expect(search).toBeFocused();
    await search.press('ControlOrMeta+k');
    await expect(results).toBeVisible();
    await rows.last().click();
    await expect(results).toHaveCount(0);
    await page.getByRole('button', { exact: true, name: 'Show search results' }).click();
    await expect(rows.last()).toBeInViewport();
    await page.getByRole('button', { exact: true, name: 'Hide search results' }).click();
    await expect(results).toHaveCount(0);
    await search.click();
    await expect(results).toBeVisible();
    await page.getByRole('button', { exact: true, name: 'Clear search' }).click();
    await expect(search).toHaveValue('');
    await expect(results).toHaveCount(0);
  });
}

for (const width of [1440, 390, 320]) {
  test(`keeps match navigation in the popover and offers contextual results at ${width}px`, async ({ page }) => {
    await cacheEngineAssets(page);
    await page.setViewportSize({ height: 900, width });
    await openMinimal(page);
    const search = page.getByRole('textbox', {
      exact: true,
      name: 'Search document',
    });
    const results = page.getByRole('region', {
      exact: true,
      name: 'Search results',
    });
    const current = results.getByRole('group', {
      exact: true,
      name: 'Search result navigation',
    });

    await selectSearchScope(page, 'text');
    await search.fill('Hello');
    await search.press('Enter');
    await expect(results).toContainText('1 match');
    await expect(results.locator('[data-search-result] mark')).toHaveText('Hello');
    await expect(results.locator('[data-search-result-context]')).toContainText('PDF internals.');
    await expect(results.locator('[data-search-result-meta]')).toContainText('5 original file bytes');
    expect((await results.boundingBox())!.height).toBeLessThan(width < 900 ? 280 : 240);
    await results.locator('[data-search-result]').click();
    await expect(results).toHaveCount(0);
    await expect(page.getByRole('group', { exact: true, name: 'Current search match' })).toHaveCount(0);
    await search.fill('0');
    await search.press('Enter');
    await expect(results).toContainText('89 matches');
    await results.locator('[data-search-result]').first().click();
    await page.getByRole('button', { exact: true, name: 'Show search results' }).click();
    const previousSelection = await page.locator('[data-hex-status]').textContent();

    await current.getByRole('button', { exact: true, name: 'Next search result' }).click();
    await expect(current).toContainText('2 of 89');
    await expect(results).toBeVisible();
    await expect(page.locator('[data-hex-status]')).not.toHaveText(previousSelection!);
    await current.getByRole('button', { exact: true, name: 'Previous search result' }).click();
    await expect(current).toContainText('1 of 89');
    await current.getByRole('button', { exact: true, name: 'Previous search result' }).click();
    await expect(current).toContainText('89 of 89');
    await expect(results.locator('[data-search-result]').last()).toBeInViewport();
    await selectSearchScope(page, 'objects');
    await search.fill('Hello');
    await search.press('Enter');
    await expect(results).toContainText('0 matches');
    await results.getByRole('button', { exact: true, name: 'Search page text instead' }).click();
    await expect(results).toContainText('1 page');
    await expect(page.getByRole('combobox', { exact: true, name: 'Search scope' })).toContainText('Page text');
    await expect(search).toHaveValue('Hello');
    await expect(results.locator('[data-search-result] mark')).toHaveText('Hello');
    await expect(results.getByRole('button', { exact: true, name: 'Open page preview' })).toBeVisible();
    if (width < 900) {
      expect((await search.boundingBox())!.width).toBeGreaterThan(180);
      expect((await current.getByRole('button', { exact: true, name: 'Next search result' }).boundingBox())!.height).toBeGreaterThanOrEqual(
        44
      );
      expect(
        (await results.getByRole('button', { exact: true, name: 'Hide search results' }).boundingBox())!.height
      ).toBeGreaterThanOrEqual(44);
    }

    await mkdir(resolve('.context'), { recursive: true });
    await page.screenshot({
      animations: 'disabled',
      fullPage: true,
      path: screenshotPath(`search-reviewed-${width}.png`),
    });
    await results.getByRole('button', { name: /Show bytes/ }).click();
    await expect(results).toHaveCount(0);
    await expect(page.getByRole('group', { exact: true, name: 'Current search match' })).toHaveCount(0);
    await expect(page.locator('[data-hex-status]')).toContainText('5 bytes selected');
    expect(
      await page.evaluate(() => {
        return document.documentElement.scrollWidth > innerWidth;
      })
    ).toBe(false);
  });
}

for (const scope of ['text', 'pageText', 'pageTextDecoded']) {
  test(`reselecting the same ${scope} result reveals its highlighted bytes after scrolling away`, async ({ page }) => {
    await cacheEngineAssets(page);
    const content = 'BT /F1 12 Tf 72 700 Td (Hello) Tj ET\n%' + 'padding '.repeat(4000);
    const compressed = scope === 'pageTextDecoded';
    const contentBytes = compressed ? (await import('node:zlib')).deflateSync(Buffer.from(content)) : Buffer.from(content);
    const fixture = classicPdf([
      [1, '<< /Type /Catalog /Pages 2 0 R >>'],
      [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 /Resources << /Font << /F1 5 0 R >> >> >>'],
      [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>'],
      [
        4,
        Buffer.concat([
          Buffer.from(`<< /Length ${contentBytes.length}${compressed ? ' /Filter /FlateDecode' : ''} >>\nstream\n`),
          contentBytes,
          Buffer.from('\nendstream'),
        ]),
      ],
      [5, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'],
    ]);

    await page.getByLabel('Open local PDF').setInputFiles({
      buffer: Buffer.from(fixture.bytes),
      mimeType: 'application/pdf',
      name: 'long-text-stream.pdf',
    });
    await expect(page.getByRole('contentinfo')).toContainText('5 objects indexed');
    await selectSearchScope(page, compressed ? 'pageText' : scope);
    await page.getByRole('textbox', { exact: true, name: 'Search document' }).fill('Hello');
    await page.getByRole('button', { exact: true, name: 'Run search' }).click();
    const results = page.getByRole('region', {
      exact: true,
      name: 'Search results',
    });

    await expect(results.locator('[data-search-result]')).toHaveCount(1);
    await results.locator('[data-search-result]').click();
    const bytes = page.getByRole('region', {
      exact: true,
      name: compressed ? 'Decoded stream bytes' : 'Original file bytes',
    });

    await expect(bytes.locator('button[data-hex-byte][data-selected]')).toHaveCount(5);

    await bytes.locator('[data-hex-viewport]').evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });

    await expect(bytes.locator('button[data-hex-byte][data-selected]')).toHaveCount(0);
    await page.getByRole('button', { exact: true, name: 'Show search results' }).click();
    await results.locator('[data-search-result]').click();
    await expect(bytes.locator('button[data-hex-byte][data-selected]')).toHaveCount(5);
    await expect(bytes.locator('button[data-hex-byte][data-selected]').first()).toBeInViewport();

    await bytes.locator('[data-hex-viewport]').evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });

    await expect(bytes.locator('button[data-hex-byte][data-selected]')).toHaveCount(0);
    await page.getByRole('button', { exact: true, name: 'Back' }).click();
    await page.getByRole('button', { exact: true, name: 'Forward' }).click();
    await page.getByRole('button', { exact: true, name: 'Show search results' }).click();
    await results.locator('[data-search-result]').click();
    await expect(bytes.locator('button[data-hex-byte][data-selected]')).toHaveCount(5);
    await expect(bytes.locator('button[data-hex-byte][data-selected]').first()).toBeInViewport();
    if (compressed) {
      for (const width of [2400, 1440]) {
        await page.setViewportSize({ height: 1000, width });
        await expect(bytes.locator('[data-hex-spacer]')).toHaveCSS('--hex-columns', width === 2400 ? '16' : '8');
        await expect(bytes.locator('button[data-hex-byte][data-selected]')).toHaveCount(5);
        await expect(bytes.locator('button[data-hex-byte][data-selected]').first()).toBeInViewport();
      }

      // Selecting a text result again must reveal the word even after inspecting
      // the compressed original container with the representation switch.
      await page.getByRole('button', { exact: true, name: 'Original bytes' }).click();
      await expect(page.locator('[data-text-source-note]')).toContainText('Containing stream only');
      await page.getByRole('button', { exact: true, name: 'Show search results' }).click();
      await results.locator('[data-search-result]').click();
      await expect(bytes).toBeVisible();
      await expect(bytes.locator('button[data-hex-byte][data-selected]')).toHaveCount(5);
      await expect(bytes.locator('button[data-hex-byte][data-selected]').first()).toBeInViewport();
    }
  });
}

for (const width of [1440, 390]) {
  test(`result arrows reveal the whole page result card at ${width}px`, async ({ page }) => {
    await cacheEngineAssets(page);
    await page.setViewportSize({ height: 900, width });
    const content = 'BT /F1 12 Tf 72 700 Td (Hello model) Tj ET';
    const objects: [number, string][] = [
      [1, '<< /Type /Catalog /Pages 2 0 R >>'],
      [2, '<< /Type /Pages /Kids [6 0 R 8 0 R 10 0 R 12 0 R 14 0 R 16 0 R] /Count 6 /Resources << /Font << /F1 5 0 R >> >> >>'],
      [
        5,
        '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding << /BaseEncoding /WinAnsiEncoding /Differences [109 /A 109 /m] >> >>',
      ],
    ];

    for (let id = 6; id <= 16; id += 2) {
      objects.push(
        [id, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${id + 1} 0 R >>`],
        [id + 1, `<< /Length ${content.length} >>\nstream\n${content}\nendstream`]
      );
    }

    const fixture = classicPdf(objects);

    await page.getByLabel('Open local PDF').setInputFiles({
      buffer: Buffer.from(fixture.bytes),
      mimeType: 'application/pdf',
      name: 'six-pages.pdf',
    });
    await expect(page.getByRole('contentinfo')).toContainText('15 objects indexed');
    await selectSearchScope(page, 'pageText');
    const search = page.getByRole('textbox', {
      exact: true,
      name: 'Search document',
    });

    await search.fill('model');
    await search.press('Enter');
    const results = page.getByRole('region', {
      exact: true,
      name: 'Search results',
    });
    const cards = results.locator('[data-search-result-item]');

    await expect(cards).toHaveCount(6);
    const expectWholeCard = async (index: number) => {
      await expect(cards.nth(index).locator('[data-search-result]')).toHaveAttribute('aria-current', 'true');
      await expect
        .poll(async () => {
          const card = (await cards.nth(index).boundingBox())!;
          const body = (await results.locator('[data-search-results-body]').boundingBox())!;

          return card.y >= body.y && card.y + card.height <= body.y + body.height + 1;
        })
        .toBe(true);
    };

    const next = results.getByRole('button', {
      exact: true,
      name: 'Next search result',
    });
    const previous = results.getByRole('button', {
      exact: true,
      name: 'Previous search result',
    });
    const move = async (direction: 'next' | 'previous') => {
      if (width < 900) {
        await results.locator('[data-search-result][aria-current="true"]').press(direction === 'next' ? 'ArrowDown' : 'ArrowUp');
      } else {
        await (direction === 'next' ? next : previous).click();
      }
    };

    for (let index = 1; index <= 3; index++) {
      await move('next');
      await expectWholeCard(index);
    }

    await move('previous');
    await expectWholeCard(2);
    // Keyboard focus must not override the card's scroll position with the snippet's.
    await search.press('ArrowDown');
    await expect(cards.nth(2).locator('[data-search-result]')).toBeFocused();
    await cards.nth(2).locator('[data-search-result]').press('ArrowDown');
    await expectWholeCard(3);
    await cards.nth(3).locator('[data-search-result]').press('ArrowUp');
    await expectWholeCard(2);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await move('previous');
    await expectWholeCard(1);
    await move('previous');
    await expectWholeCard(0);
    await move('previous');
    await expectWholeCard(5);
  });
}

test('page result actions are visible before choosing an unselected page', async ({ page }) => {
  await cacheEngineAssets(page);
  const content = 'BT /F1 12 Tf 72 700 Td (Hello) Tj ET';
  const fixture = classicPdf([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R 6 0 R] /Count 2 /Resources << /Font << /F1 5 0 R >> >> >>'],
    [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>'],
    [4, `<< /Length ${content.length} >>\nstream\n${content}\nendstream`],
    [5, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'],
    [6, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 7 0 R >>'],
    [7, `<< /Length ${content.length} >>\nstream\n${content}\nendstream`],
  ]);

  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(fixture.bytes),
    mimeType: 'application/pdf',
    name: 'two-pages.pdf',
  });
  await expect(page.getByRole('contentinfo')).toContainText('7 objects indexed');
  await selectSearchScope(page, 'pageText');
  await page.getByRole('textbox', { exact: true, name: 'Search document' }).fill('Hello');
  await page.getByRole('button', { exact: true, name: 'Run search' }).click();
  const results = page.getByRole('region', {
    exact: true,
    name: 'Search results',
  });

  await expect(results.locator('[data-search-result]')).toHaveCount(2);
  const second = results.locator('[data-search-result-item]').nth(1);

  await expect(second.getByRole('button', { name: /Show bytes/ })).toBeVisible();
  await expect(second.getByRole('button', { exact: true, name: 'Open page preview' })).toBeVisible();
  await second.getByRole('button', { name: /Show bytes/ }).click();
  await expect(results).toHaveCount(0);
  await expect(page.getByRole('group', { exact: true, name: 'Current search match' })).toHaveCount(0);
  await expect(
    page.getByRole('region', { exact: true, name: 'Original file bytes' }).locator('button[data-hex-byte][data-selected]')
  ).toHaveCount(5);
});

test('page text search keeps its coverage note without a limit notice when exactly 500 pages match', async ({ page }) => {
  await cacheEngineAssets(page);
  const pages = Array.from({ length: 500 }, (_, index) => {
    return index + 3;
  });
  const content = 'BT /F1 12 Tf 20 100 Td (Hello) Tj ET';
  const fixture = classicPdf([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [
      2,
      `<< /Type /Pages /Kids [${pages
        .map((id) => {
          return `${id} 0 R`;
        })
        .join(' ')}] /Count 500 /Resources << /Font << /F1 504 0 R >> >> >>`,
    ],
    ...pages.map((id) => {
      return [id, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 503 0 R >>'];
    }),
    [503, `<< /Length ${content.length} >>\nstream\n${content}\nendstream`],
    [504, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'],
  ]);

  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(fixture.bytes),
    mimeType: 'application/pdf',
    name: 'five-hundred-pages.pdf',
  });
  await expect(page.getByRole('contentinfo')).toContainText('504 objects indexed');
  await selectSearchScope(page, 'pageText');
  await page.getByRole('textbox', { exact: true, name: 'Search document' }).fill('Hello');
  await page.getByRole('button', { exact: true, name: 'Run search' }).click();
  const results = page.getByRole('region', { exact: true, name: 'Search results' });

  await expect(results).toContainText('500 pages', { timeout: 30_000 });
  await expect(results).toContainText('Results are grouped by page.');
  await expect(results).not.toContainText('for the first 500 text matches');
  await expect(results).not.toContainText('Showing the first 500 matches');

  await results.locator('[data-search-results-body]').evaluate((body) => {
    return body.scrollTo({ top: body.scrollHeight });
  });

  await results.screenshot({ path: screenshotPath('page-text-limit-note.png') });
  await selectSearchScope(page, 'objects');
  await page.getByRole('textbox', { exact: true, name: 'Search document' }).fill('Page');
  await page.getByRole('button', { exact: true, name: 'Run search' }).click();
  await expect(results).toContainText('500 matches');
  await expect(results).toContainText('Showing the first 500 matches. Narrow your search.');
  await selectSearchScope(page, 'text');
  await expect(results).toContainText('500 matches · Latin-1 file bytes');
  await expect(results).toContainText('Showing the first 500 matches. Narrow your search.');
});

test('page text search says when a page stops at the source limit', async ({ page }) => {
  await cacheEngineAssets(page);
  const contents = [
    ...Array.from({ length: 99 }, () => {
      return '0 0 m 1 1 l S';
    }),
    'BT /F1 12 Tf 72 700 Td (Hello) Tj ET',
    'BT /F1 12 Tf 72 600 Td (Hello) Tj ET',
  ];
  const fixture = classicPdf([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 /Resources << /Font << /F1 105 0 R >> >> >>'],
    [
      3,
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents [${contents
        .map((_, index) => {
          return `${index + 4} 0 R`;
        })
        .join(' ')}] >>`,
    ],
    ...contents.map((content, index) => {
      return [index + 4, `<< /Length ${content.length} >>\nstream\n${content}\nendstream`];
    }),
    [105, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'],
  ]);

  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(fixture.bytes),
    mimeType: 'application/pdf',
    name: 'many-streams.pdf',
  });
  await expect(page.getByRole('contentinfo')).toContainText('105 objects indexed');
  await selectSearchScope(page, 'pageText');
  await page.getByRole('textbox', { exact: true, name: 'Search document' }).fill('Hello');
  await page.getByRole('button', { exact: true, name: 'Run search' }).click();
  const results = page.getByRole('region', { exact: true, name: 'Search results' });

  await expect(results).toContainText('1 page');
  await expect(results).toContainText('This page has more than 100 source locations. Only the first 100 are listed.');
  await expect(results.getByRole('button', { name: /Show bytes · 103 0 obj/ })).toBeVisible();
  await expect(page.locator('[data-text-source-note]')).toContainText('Highlighted original bytes');
  await expect(page.locator('[data-text-source-note]')).not.toContainText('incomplete');
  await results.screenshot({ path: screenshotPath('page-text-source-limit.png') });
});

test('indexes a page whose /Contents array lists 100,000 references and reaches its last items', async ({ page }) => {
  const missing = Array.from({ length: 100_000 }, (_, index) => {
    return `${index + 10} 0 R`;
  }).join(' ');
  const fixture = classicPdf([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents [${missing} 4 0 R] >>`],
    [4, '<< /Length 0 >>\nstream\n\nendstream'],
  ]);

  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(fixture.bytes),
    mimeType: 'application/pdf',
    name: 'huge-contents-array.pdf',
  });
  await expect(page.getByRole('contentinfo')).toContainText('4 objects indexed');
  await page.getByRole('button', { exact: true, name: 'First page' }).click();
  const inspector = page.getByRole('region', { exact: true, name: 'Object inspector' });

  await expect(inspector.getByRole('heading', { name: /3 0\s+obj/ })).toBeVisible();
  await expect(inspector.getByRole('button', { name: 'Show more warnings (996 remaining)' })).toBeVisible();
  await inspector.getByRole('button', { name: 'Show more items (99,001 remaining)' }).click();
  await expect(inspector.getByRole('button', { name: 'Show more items (98,001 remaining)' })).toBeVisible();
  // The real content stream is the last item, one click away.
  await inspector.getByRole('button', { name: 'Show last 1,000 items' }).click();
  await expect(inspector.getByTitle('Open object 4 0 in the inspector')).toBeVisible();
  await expect(inspector.getByRole('button', { name: 'Show more items (97,001 remaining)' })).toBeVisible();
  await inspector.getByRole('button', { name: 'Show 1,000 items earlier' }).click();
  await expect(inspector.getByRole('button', { name: 'Show more items (96,001 remaining)' })).toBeVisible();
  await inspector.getByTitle('Open object 4 0 in the inspector').click();
  await expect(inspector.getByRole('heading', { name: /4 0\s+obj/ })).toBeVisible();
});

test('keeps the last items of an array open while the rest of it loads', async ({ page }) => {
  const contents = Array.from({ length: 2501 }, () => {
    return '4 0 R';
  }).join(' ');
  const fixture = classicPdf([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents [${contents}] >>`],
    [4, '<< /Length 0 >>\nstream\n\nendstream'],
  ]);

  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(fixture.bytes),
    mimeType: 'application/pdf',
    name: 'tail-contents.pdf',
  });
  await page.getByRole('button', { exact: true, name: 'First page' }).click();
  const inspector = page.getByRole('region', { exact: true, name: 'Object inspector' });
  const expanded = inspector.getByText('Stream · Original-file object');

  await inspector.getByRole('button', { name: 'Show last 1,000 items' }).click();
  // Item 1,501, the first of the last items, expanded in place.
  await inspector.getByText('Expand 4 0 inline').nth(1000).click();
  await expect(expanded).toHaveCount(1);
  await inspector.getByRole('button', { name: 'Show more items (501 remaining)' }).click();
  await expect(inspector.getByRole('button', { name: /Show more items/ })).toHaveCount(0);
  // The last items stay mounted while the first ones grow into them, so the expansion stays open.
  await expect(expanded).toHaveCount(1);
});

test('going back restores how far a long array and the warnings were expanded', async ({ page }) => {
  const missing = Array.from({ length: 1500 }, (_, index) => {
    return `${index + 10} 0 R`;
  }).join(' ');
  const fixture = classicPdf([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents [${missing} 4 0 R] >>`],
    [4, '<< /Length 0 >>\nstream\n\nendstream'],
  ]);

  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(fixture.bytes),
    mimeType: 'application/pdf',
    name: 'long-contents.pdf',
  });
  await page.getByRole('button', { exact: true, name: 'First page' }).click();
  const inspector = page.getByRole('region', { exact: true, name: 'Object inspector' });

  await inspector.getByRole('button', { name: 'Show more items (501 remaining)' }).click();
  const stream = inspector.getByTitle('Open object 4 0 in the inspector');

  await stream.scrollIntoViewIfNeeded();
  await stream.click();
  await expect(inspector.getByRole('heading', { name: /4 0\s+obj/ })).toBeVisible();
  const back = page.getByRole('button', { exact: true, name: 'Back' });

  await back.click();
  await expect(inspector.getByRole('heading', { name: /3 0\s+obj/ })).toBeVisible();
  await expect(inspector.getByRole('button', { name: /Show more items/ })).toHaveCount(0);
  await expect(stream).toBeInViewport();
  await inspector.getByRole('button', { name: 'Show more warnings (996 remaining)' }).click();
  await page.getByRole('button', { exact: true, name: 'Forward' }).click();
  await expect(inspector.getByRole('heading', { name: /4 0\s+obj/ })).toBeVisible();
  await back.click();
  await expect(inspector.getByRole('button', { name: 'Show more warnings (946 remaining)' })).toBeVisible();
});

test('keeps keyboard focus in a list after its last Show more click', async ({ page }) => {
  const missing = Array.from({ length: 2500 }, (_, index) => {
    return `${index + 10} 0 R`;
  }).join(' ');
  const fixture = classicPdf([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents [${missing} 4 0 R] >>`],
    [4, '<< /Length 0 >>\nstream\n\nendstream'],
    [5, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Widths [10 0 R 11 0 R 12 0 R 13 0 R 14 0 R 15 0 R 16 0 R] >>'],
  ]);

  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(fixture.bytes),
    mimeType: 'application/pdf',
    name: 'long-lists.pdf',
  });
  await page.getByRole('button', { exact: true, name: 'First page' }).click();
  const inspector = page.getByRole('region', { exact: true, name: 'Object inspector' });

  // A click that leaves items to load keeps focus on its button.
  await inspector.getByRole('button', { name: 'Show more items (1,501 remaining)' }).focus();
  await page.keyboard.press('Enter');
  await expect(inspector.getByRole('button', { name: 'Show more items (501 remaining)' })).toBeFocused();
  await inspector.getByRole('button', { name: 'Show last 501 items' }).focus();
  await page.keyboard.press('Enter');
  await expect(inspector.getByRole('button', { name: /Show more items/ })).toHaveCount(0);
  // Focus lands just before the first item the click revealed, so Tab continues there rather than at the top.
  await expect(inspector.getByText('All 2,501 items shown')).toBeFocused();
  await tabToNextControl(page);
  await expect(inspector.getByTitle('Open object 2010 0 in the inspector')).toBeFocused();

  // Seven dangling references give seven warnings: one click shows them all.
  await page.getByRole('button', { name: 'All objects' }).click();
  await page.getByRole('button', { name: /Font · 5 0 obj$/ }).click();
  await inspector.getByRole('button', { name: 'Show more warnings (2 remaining)' }).focus();
  await page.keyboard.press('Enter');
  await expect(inspector.getByRole('group', { name: 'Object warnings' })).toBeFocused();
});

test('writes counts over 999 with a comma, and object numbers and page labels without one', async ({ page }) => {
  test.setTimeout(120000);
  await cacheEngineAssets(page);
  const count = 1200;
  const text = 'BT /F1 24 Tf 72 700 Td (Many pages) Tj ET';
  const ids = (from: number) => {
    return Array.from({ length: count }, (_, index) => {
      return from + index;
    });
  };

  const pageIds = ids(5);
  const fontIds = ids(5 + count);
  const kids = pageIds.map((id) => {
    return `${id} 0 R`;
  });
  const fonts = fontIds.map((id) => {
    return `/F${id} ${id} 0 R`;
  });
  const { bytes } = classicPdf([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, `<< /Type /Pages /Count ${count} /Kids [${kids.join(' ')}] /Resources << /Font << /F1 3 0 R ${fonts.join(' ')} >> >> >>`],
    [3, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'],
    [4, `<< /Length ${text.length} >>\nstream\n${text}\nendstream`],
    // Each page has one action and one reference to a missing object, which is an issue.
    ...pageIds.map((id) => {
      return [
        id,
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Missing 9999 0 R /Annots [<< /Type /Annot /Subtype /Link /Rect [0 0 9 9] /A << /S /JavaScript /JS (app.alert\\(1\\)) >> >>] >>`,
      ];
    }),
    ...fontIds.map((id) => {
      return [id, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
    }),
  ]);

  await page.goto('/');
  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(bytes),
    mimeType: 'application/pdf',
    name: 'counts.pdf',
  });
  await expect(page.getByRole('contentinfo')).toContainText('2,404 objects indexed');
  const explorer = page.getByRole('complementary', { exact: true, name: 'Structure explorer' });
  const facts = page.locator('[data-document-facts]');

  await expect(facts).toContainText('Pages1,200');
  await expect(facts).toContainText('Indirect objects2,404');
  await expect(page.getByText('1,201 fonts · 0 images · 1 stream', { exact: true })).toBeVisible();
  await expect(explorer.getByText('2,404', { exact: true }).first()).toBeVisible();
  await expect(explorer.getByRole('button', { name: /^Issues/ })).toHaveText(/1,200$/);

  await explorer.getByRole('button', { name: /^Issues/ }).click();
  const issues = page.getByRole('region', { name: 'PDF issues' });

  await expect(issues.getByRole('status')).toHaveText('1,200 warnings');
  await expect(issues.getByText('1,200 issues', { exact: true })).toBeVisible();
  await issues.getByText('Show all 1,200', { exact: true }).click();
  await expect(issues.getByRole('button', { name: 'Show more (1,150 remaining)' })).toBeVisible();

  await explorer.getByRole('button', { name: /^Actions/ }).click();
  const actions = page.getByRole('region', { name: 'PDF actions' });

  await expect(actions.getByRole('status')).toHaveText('1,200 actions · 1,200 marked for review');
  await expect(actions.getByRole('button', { name: 'Show more (1,100 remaining)' })).toBeVisible();

  await explorer.getByRole('button', { name: /^Resources/ }).click();
  const resources = page.getByRole('region', { name: 'Visual resource browser' });

  await expect(resources.getByRole('button', { name: /^Fonts/ })).toHaveText(/1,201$/);
  await expect(resources.getByRole('status')).toContainText('1,201 resources');
  // Object 1205 is one of the fonts. A reader may copy or search for its number.
  await resources.getByRole('textbox', { name: 'Filter resources' }).fill('1205');
  await expect(resources.getByRole('button', { name: /1205 0/ }).first()).toBeVisible();
  await expect(explorer.getByText('1 of 1,201', { exact: true })).toBeVisible();

  await explorer.getByRole('button', { name: /^Pages/ }).click();
  const pages = page.getByRole('region', { exact: true, name: 'Pages summary' });

  await expect(explorer.getByText(/^PAGE CONNECTIONS/)).toHaveText('PAGE CONNECTIONS1,200');
  await expect(pages).toContainText('1,200 pages');
  await pages.getByRole('textbox', { exact: true, name: 'Go to page' }).fill('1,016');
  await pages.getByRole('button', { exact: true, name: 'Open page' }).click();
  await expect(page.getByRole('region', { name: 'Object inspector' })).toContainText('Page 1016 of 1,200.');

  await explorer.getByRole('button', { name: /^All objects/ }).click();
  const objects = page.getByRole('region', { exact: true, name: 'Objects summary' });
  const types = objects.getByRole('list', { exact: true, name: 'Object types' }).getByRole('button');

  await expect(explorer.getByText(/^INDIRECT OBJECTS/)).toHaveText('INDIRECT OBJECTS2,404');
  await expect(objects).toContainText('Indirect objects2,404');
  await expect(types.first()).toHaveText('All types 2,404');
  await types.filter({ hasText: /^Font / }).click();
  await expect(types.filter({ hasText: /^Font / })).toHaveText('Font 1,201');
  await expect(objects.getByRole('status')).toHaveText('The explorer lists 1,201 of 2,404 objects, of type Font.');
  await expect(explorer.getByText(/^INDIRECT OBJECTS/)).toHaveText('INDIRECT OBJECTSFont · 1,201 of 2,404');
  await types.first().click();
  await explorer.getByRole('button', { name: /\b2 0 obj/ }).click();
  await expect(page.getByRole('heading', { name: /^References/ })).toHaveText('References 2,401 objects');

  await page.getByRole('button', { exact: true, name: 'Preview' }).click();
  await expect(page.getByText('/ 1,200', { exact: true })).toBeVisible({ timeout: 60000 });
});

test('keeps keyboard focus in Resources, Issues and Actions after their last Show more click', async ({ page }) => {
  // 120 fonts that each name a missing descriptor give 120 resources and 120 issues; 210 link annotations give 210 actions.
  const fonts = Array.from({ length: 120 }, (_, index) => {
    return [index + 10, `<< /Type /Font /Subtype /Type1 /BaseFont /Font${index} /FontDescriptor ${index + 1000} 0 R >>`];
  });
  const fontNames = fonts
    .map(([id], index) => {
      return `/F${index} ${id} 0 R`;
    })
    .join(' ');
  // The last 30 are destinations, so the last click reveals rows of the second list.
  const links = Array.from({ length: 210 }, (_, index) => {
    return `<< /Type /Annot /Subtype /Link /Rect [0 0 10 10] ${
      index < 180 ? `/A << /S /URI /URI (https://example.com/${index}) >>` : '/Dest [3 0 R /Fit]'
    } >>`;
  }).join(' ');
  const fixture = classicPdf([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << ${fontNames} >> >> /Annots [${links}] >>`],
    ...fonts,
  ]);

  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(fixture.bytes),
    mimeType: 'application/pdf',
    name: 'long-panels.pdf',
  });
  await expect(page.getByRole('contentinfo')).toContainText('objects indexed');
  const sections = page.getByRole('navigation', { name: 'Document sections' });

  // A click that leaves rows to load keeps focus on its button. The last click removes it, so focus moves to the
  // first row that click revealed, and Tab continues inside that row.
  await sections.getByRole('button', { name: /^Resources/ }).click();
  const resources = page.getByRole('region', { name: 'Visual resource browser' });

  await resources.getByRole('button', { name: 'Show 50 more resources' }).focus();
  await page.keyboard.press('Enter');
  await expect(resources.getByRole('button', { name: 'Show 50 more resources' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(resources.getByRole('button', { name: 'Show 50 more resources' })).toHaveCount(0);
  await expect(resources.getByRole('article')).toHaveCount(120);
  await expect(resources.getByRole('article').nth(100)).toBeFocused();
  await tabToNextControl(page);
  await expect(resources.getByRole('article').nth(100).getByRole('button').first()).toBeFocused();

  await sections.getByRole('button', { name: /^Issues/ }).click();
  const issues = page.getByRole('region', { name: 'PDF issues' });
  const issueRows = issues.locator('details ol > li');

  // Each row of the panel stands for all the issues that read the same, so the long list is inside one.
  await expect(issues.locator('ol > li')).toHaveCount(1);
  await issues.getByText('Show all 120', { exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(issueRows).toHaveCount(50);
  await issues.getByRole('button', { name: 'Show more (70 remaining)' }).focus();
  await page.keyboard.press('Enter');
  await expect(issues.getByRole('button', { name: 'Show more (20 remaining)' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(issues.getByRole('button', { name: /^Show more/ })).toHaveCount(0);
  await expect(issueRows).toHaveCount(120);
  await expect(issueRows.nth(100)).toBeFocused();
  await tabToNextControl(page);
  await expect(issueRows.nth(100).getByRole('button')).toBeFocused();

  await sections.getByRole('button', { name: /^Actions/ }).click();
  const actions = page.getByRole('region', { name: 'PDF actions' });
  // One limit covers the actions and then the destinations, so the row the last click reveals first is a destination.
  const actionRows = actions.locator('ol[aria-label="Actions"] > li, ol[aria-label="Destinations"] > li');

  await actions.getByRole('button', { name: 'Show more (110 remaining)' }).focus();
  await page.keyboard.press('Enter');
  await expect(actions.getByRole('button', { name: 'Show more (10 remaining)' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(actions.getByRole('button', { name: /^Show more/ })).toHaveCount(0);
  await expect(actionRows).toHaveCount(210);
  await expect(actionRows.nth(200)).toBeFocused();
  await actionRows.nth(200).scrollIntoViewIfNeeded();
  await mkdir(resolve('.context'), { recursive: true });
  await page.screenshot({ animations: 'disabled', path: screenshotPath('panel-list-focus.png') });
  await tabToNextControl(page);
  await expect(actionRows.nth(200).getByRole('button').first()).toBeFocused();
});

test('keeps keyboard focus in the page tree after its last Show more click', async ({ page }) => {
  // The last of 52 pages has 52 annotations, so its annotations end in a Show more button.
  const ids = Array.from({ length: 52 }, (_, index) => {
    return index + 3;
  });
  const annotations = Array.from({ length: 52 }, () => {
    return '55 0 R';
  }).join(' ');
  const fixture = classicPdf([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [
      2,
      `<< /Type /Pages /Kids [${ids
        .map((id) => {
          return `${id} 0 R`;
        })
        .join(' ')}] /Count 52 >>`,
    ],
    ...ids.map((id) => {
      return [id, id === 54 ? `<< /Type /Page /Parent 2 0 R /Annots [${annotations}] >>` : '<< /Type /Page /Parent 2 0 R >>'];
    }),
    [55, '<< /Subtype /Text /Contents (A note) >>'],
  ]);

  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(fixture.bytes),
    mimeType: 'application/pdf',
    name: 'tree-focus.pdf',
  });
  await expect(page.getByRole('contentinfo')).toContainText('55 objects indexed');
  await page
    .getByRole('navigation', { name: 'Document sections' })
    .getByRole('button', { name: /^Pages/ })
    .click();
  const tree = page.getByRole('navigation', { name: 'Page relationships' });
  const pages = tree.locator(':scope > ul > li');

  await scrollPageTree(page, 100_000);
  await expect(pages).toHaveCount(52);
  await tree.getByRole('button', { exact: true, name: 'Expand Page 52 54 0' }).click();
  await tree.getByRole('button', { exact: true, name: 'Expand Annotations · /Annots' }).click();
  const entries = pages.nth(51).locator(':scope > ul > li > ul > li');

  // The last click removes the button, so focus moves to the first node it revealed, and Tab continues inside that node.
  await tree.getByRole('button', { exact: true, name: 'Show 2 more entries' }).focus();
  await page.keyboard.press('Enter');
  await expect(tree.getByRole('button', { name: /^Show \d+ more entries$/ })).toHaveCount(0);
  await expect(entries).toHaveCount(52);
  await expect(entries.nth(50)).toBeFocused();
  await entries.nth(50).scrollIntoViewIfNeeded();
  await mkdir(resolve('.context'), { recursive: true });
  await page.screenshot({ animations: 'disabled', path: screenshotPath('page-tree-focus.png') });
  await tabToNextControl(page);
  await expect(tree.getByRole('button', { exact: true, name: 'Expand dict · Text [50] 55 0' })).toBeFocused();
});

test('pages long download lists in Resources and the object view and keeps keyboard focus in them', async ({ page }) => {
  // 150 file specifications share one /EF dictionary of 150 streams, so object 5 lists 22,500 downloads and each stream 150.
  const streams = Array.from({ length: 150 }, (_, index) => {
    const body = `Attachment ${index}`;

    return [index + 10, `<< /Length ${body.length} >>\nstream\n${body}\nendstream`];
  });
  const specifications = Array.from({ length: 150 }, (_, index) => {
    return `(f${index}) << /Type /Filespec /F (file-${index}.txt) /EF 6 0 R >>`;
  }).join(' ');
  const ef = streams
    .map(([id], index) => {
      return `/S${index} ${id} 0 R`;
    })
    .join(' ');
  const fixture = classicPdf([
    [1, '<< /Type /Catalog /Pages 2 0 R /Names << /EmbeddedFiles 5 0 R >> >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>'],
    [5, `<< /Names [${specifications}] >>`],
    [6, `<< ${ef} >>`],
    ...streams,
  ]);

  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(fixture.bytes),
    mimeType: 'application/pdf',
    name: 'shared-attachments.pdf',
  });
  await expect(page.getByRole('contentinfo')).toContainText('objects indexed');
  await page
    .getByRole('navigation', { name: 'Document sections' })
    .getByRole('button', { name: /^Resources/ })
    .click();
  const resources = page.getByRole('region', { name: 'Visual resource browser' });
  const listed = resources.getByRole('region', { name: 'Embedded file downloads' });

  await expect(listed.getByRole('button', { exact: true, name: 'Download attachment' })).toHaveCount(20);
  await expect(listed.getByText('Download: 12 B').first()).toBeVisible();
  await listed.getByRole('button', { name: 'Show more downloads (22,480 remaining)' }).click();
  await expect(listed.getByRole('button', { exact: true, name: 'Download attachment' })).toHaveCount(120);
  // Rows already shown stay mounted, so their sizes aren't read again.
  await expect(listed.getByText('Download: 12 B').first()).toBeVisible();
  await listed.getByRole('button', { name: 'Show more downloads (22,380 remaining)' }).scrollIntoViewIfNeeded();
  await expect(listed.locator(':scope > div').nth(119)).toContainText('Download: 14 B');
  await mkdir(resolve('.context'), { recursive: true });
  await page.screenshot({ animations: 'disabled', path: screenshotPath('download-list-resources.png') });

  // Back from the object keeps the list as long as it was.
  await resources.getByRole('button', { exact: true, name: '5 0 obj' }).click();
  const inspector = page.getByRole('region', { exact: true, name: 'Object inspector' });
  const downloads = inspector.getByRole('region', { name: 'Embedded file downloads' });

  await expect(downloads.getByRole('button', { exact: true, name: 'Download attachment' })).toHaveCount(20);
  await downloads.getByRole('button', { name: 'Show more downloads (22,480 remaining)' }).scrollIntoViewIfNeeded();
  await expect(downloads.locator(':scope > div').nth(19)).toContainText('Download: 13 B');
  await page.screenshot({ animations: 'disabled', path: screenshotPath('download-list-object.png') });
  await page.getByRole('button', { exact: true, name: 'Back' }).click();
  await expect(listed.getByRole('button', { name: 'Show more downloads (22,380 remaining)' })).toBeVisible();
  await expect(listed.getByRole('button', { exact: true, name: 'Download attachment' })).toHaveCount(120);

  // A stream lists one download per file specification that names it.
  await page.getByRole('button', { name: 'All objects' }).click();
  await page.getByRole('button', { name: /\b10 0 obj/ }).click();
  await expect(downloads.getByRole('button', { exact: true, name: 'Download attachment' })).toHaveCount(20);
  // A click that leaves rows to load keeps focus on its button.
  await downloads.getByRole('button', { name: 'Show more downloads (130 remaining)' }).focus();
  await page.keyboard.press('Enter');
  await expect(downloads.getByRole('button', { name: 'Show more downloads (30 remaining)' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(downloads.getByRole('button', { name: /Show more downloads/ })).toHaveCount(0);
  await expect(downloads.getByRole('button', { exact: true, name: 'Download attachment' })).toHaveCount(150);
  // The last click removes the button, so focus moves to the first row it revealed and Tab continues in that row.
  await expect(downloads.getByText('file-120.txt', { exact: true })).toBeVisible();
  await expect(downloads.locator('[tabindex="-1"]')).toContainText('file-120.txt');
  await expect(downloads.locator('[tabindex="-1"]')).toBeFocused();
  await downloads.locator('[tabindex="-1"]').scrollIntoViewIfNeeded();
  await expect(downloads.locator('[tabindex="-1"]')).toContainText('Download: 12 B');
  await page.screenshot({ animations: 'disabled', path: screenshotPath('download-list-focus.png') });
  await page.keyboard.press('Tab');
  await expect(downloads.getByRole('button', { exact: true, name: 'Download attachment' }).nth(120)).toBeFocused();
});

test('keeps the properties in view after showing more warnings', async ({ page }) => {
  const missing = Array.from({ length: 1500 }, (_, index) => {
    return `${index + 10} 0 R`;
  }).join(' ');
  const fixture = classicPdf([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents [${missing}] >>`],
  ]);

  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(fixture.bytes),
    mimeType: 'application/pdf',
    name: 'many-warnings.pdf',
  });
  await page.getByRole('button', { exact: true, name: 'First page' }).click();
  const inspector = page.getByRole('region', { exact: true, name: 'Object inspector' });
  const warnings = inspector.getByRole('group', { name: 'Object warnings' });

  // Collapsed, the five warnings and the button show in full.
  await expect(inspector.getByRole('button', { name: 'Show more warnings (996 remaining)' })).toBeInViewport();
  await inspector.getByRole('button', { name: 'Show more warnings (996 remaining)' }).click();
  await expect(warnings.locator('p')).toHaveCount(55);
  await expect(inspector.getByRole('tab', { name: 'Properties' })).toBeInViewport();
  await expect(inspector.getByText('/MediaBox', { exact: true })).toBeInViewport();
  // The warnings scroll on their own, and the button stays below them.
  await expect(inspector.getByRole('button', { name: 'Show more warnings (946 remaining)' })).toBeInViewport();

  await warnings.evaluate((element) => {
    element.scrollTop = 600;
    element.dispatchEvent(new Event('scroll'));
  });

  await inspector.getByTitle('Open object 2 0 in the inspector').first().click();
  await expect(inspector.getByRole('heading', { name: /2 0\s+obj/ })).toBeVisible();
  await page.getByRole('button', { exact: true, name: 'Back' }).click();
  await expect(inspector.getByRole('heading', { name: /3 0\s+obj/ })).toBeVisible();
  await expect
    .poll(() => {
      return warnings.evaluate((element) => {
        return element.scrollTop;
      });
    })
    .toBe(600);
});

test('opens a page whose array passes the item limit and says what was left out', async ({ page }) => {
  const numbers = Array.from({ length: 250_010 }, () => {
    return '0';
  }).join(' ');
  const fixture = classicPdf([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Values [${numbers}] >>`],
  ]);

  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(fixture.bytes),
    mimeType: 'application/pdf',
    name: 'long-array.pdf',
  });
  await expect(page.getByRole('contentinfo')).toContainText('3 objects indexed');
  await page.getByRole('button', { exact: true, name: 'First page' }).click();
  const inspector = page.getByRole('region', { exact: true, name: 'Object inspector' });

  await expect(inspector).toContainText('Properties leave out 10 array items of this object');
  await expect(inspector.getByRole('button', { name: 'Show more items (249,000 remaining)' })).toBeVisible();
  await expect(inspector).toContainText('… 10 more items left out by the inspection limit');
  await inspector.screenshot({ path: screenshotPath('array-item-limit.png') });
});

test('page text search says when a page lists more content references than it follows', async ({ page }) => {
  await cacheEngineAssets(page);
  const content = 'BT /F1 12 Tf 72 700 Td (Hello) Tj ET';
  const missing = Array.from({ length: 10_000 }, (_, index) => {
    return `${index + 10} 0 R`;
  }).join(' ');
  const fixture = classicPdf([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 /Resources << /Font << /F1 5 0 R >> >> >>'],
    [3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents [4 0 R ${missing} 6 0 R] >>`],
    [4, `<< /Length ${content.length} >>\nstream\n${content}\nendstream`],
    [5, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'],
    [6, `<< /Length ${content.length} >>\nstream\n${content}\nendstream`],
  ]);

  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(fixture.bytes),
    mimeType: 'application/pdf',
    name: 'many-content-references.pdf',
  });
  await expect(page.getByRole('contentinfo')).toContainText('6 objects indexed');
  await selectSearchScope(page, 'pageText');
  await page.getByRole('textbox', { exact: true, name: 'Search document' }).fill('Hello');
  await page.getByRole('button', { exact: true, name: 'Run search' }).click();
  const results = page.getByRole('region', { exact: true, name: 'Search results' });

  await expect(results).toContainText('1 page');
  await expect(results).toContainText('This page lists more than 10,000 content references. Streams after the first 10,000 were not read.');
  await results.screenshot({ path: screenshotPath('page-text-contents-limit.png') });
});

test('page text search highlights bytes encoded through a Unicode range font map', async ({ page }) => {
  await cacheEngineAssets(page);
  const content = 'BT /F1 12 Tf 72 700 Td (Hello) Tj ET';
  const cmap = 'begincmap\n1 begincodespacerange <00> <FF> endcodespacerange\n1 beginbfrange <00> <FF> <0000> endbfrange\nendcmap';
  const fixture = classicPdf([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 /Resources << /Font << /F1 5 0 R >> >> >>'],
    [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>'],
    [4, `<< /Length ${content.length} >>\nstream\n${content}\nendstream`],
    [5, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /ToUnicode 6 0 R >>'],
    [6, `<< /Length ${cmap.length} >>\nstream\n${cmap}\nendstream`],
  ]);

  await page.getByLabel('Open local PDF').setInputFiles({
    buffer: Buffer.from(fixture.bytes),
    mimeType: 'application/pdf',
    name: 'range-font.pdf',
  });
  await expect(page.getByRole('contentinfo')).toContainText('6 objects indexed');
  await selectSearchScope(page, 'pageText');
  await page.getByRole('textbox', { exact: true, name: 'Search document' }).fill('Hello');
  await page.getByRole('button', { exact: true, name: 'Run search' }).click();
  const results = page.getByRole('region', {
    exact: true,
    name: 'Search results',
  });

  await expect(results).toContainText('1 page');
  await expect(results.getByRole('button', { name: /Show bytes/ })).toBeVisible();
  await expect(results).not.toContainText('Exact word bytes could not be mapped');
  await results.getByRole('button', { name: /Show bytes/ }).click();
  const selected = page.getByRole('region', { exact: true, name: 'Original file bytes' }).locator('button[data-hex-byte][data-selected]');

  await expect(selected).toHaveCount(5);
  await expect(selected.first()).toBeInViewport();
});
