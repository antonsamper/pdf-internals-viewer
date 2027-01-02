import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

type Entry = { key: string; state: unknown; url: URL };

/** A tab's history that lands each move in a later task, as browsers do. */
const fakeBrowser = () => {
  let keys = 0;
  const entryAt = (url: URL, state: unknown = null): Entry => {
    return { key: `key-${keys++}`, state, url };
  };

  let entries = ['/earlier', '/before', '/'].map((path) => {
    return entryAt(new URL(path, 'https://example.test'));
  });
  let index = 2;
  const listeners = new Map<string, (event: { persisted: boolean }) => void>();

  const faults = { delay: 1, isChromium: false, isUnmarked: false, lostMoves: 0, moves: 0, reloads: 0, slow: false, throttled: false };
  const first = {
    listener: () => {
      return undefined as void;
    },
  };
  /** The moves by name on their way, each with what settles its promises. */
  const named = new Map<string, () => void>();
  let onCapture = () => {
    return undefined as void;
  };

  let onNavigate: (event: { userInitiated: boolean }) => void = () => {
    return undefined;
  };

  /** `target` is worked out when the move lands. */
  const move = (target: () => number, { isReaders = false, settle }: { isReaders?: boolean; settle?: () => void } = {}) => {
    faults.moves++;

    if (faults.lostMoves) {
      faults.lostMoves--;

      return;
    }

    setTimeout(() => {
      if (!entries[target()]) {
        settle?.();

        return;
      }

      onNavigate({ userInitiated: faults.isChromium && isReaders && !faults.isUnmarked });
      index = target();

      // WebKit counts from a page as soon as it asks for it, and the workspace stays until the page answers.
      if (faults.slow && entries[index]!.url.pathname !== '/') {
        return;
      }

      const land = () => {
        first.listener();
        listeners.get('popstate')!({ persisted: false });
      };

      // Chromium settles a move by name once any move reaches its entry, and sends the event after that. WebKit settles only the
      // move that landed, once the event's first listener has run.
      if (faults.isChromium) {
        named.get(entries[index]!.key)?.();

        setTimeout(() => {
          onCapture();
          land();
        });
      } else {
        onCapture();

        if (settle) {
          settle();
          setTimeout(land);
        } else {
          land();
        }
      }
    }, faults.delay);
  };

  const go = (delta: number, isReaders = false) => {
    if (!delta && !faults.lostMoves) {
      faults.reloads++;
    }

    move(
      () => {
        return index + delta;
      },
      { isReaders }
    );
  };

  const navigation = {
    addEventListener: (_: string, listener: typeof onNavigate) => {
      onNavigate = listener;
    },
    get currentEntry() {
      return { index };
    },
    entries: () => {
      return entries;
    },
    traverseTo: (key: string) => {
      const { promise, resolve } = Promise.withResolvers<void>();

      named.set(key, resolve);

      move(
        () => {
          const target = entries.findIndex((entry) => {
            return entry.key === key;
          });

          // A move to the entry the browser is on does nothing.
          return target === index ? -1 : target;
        },
        { settle: resolve }
      );

      return { committed: promise, finished: promise };
    },
  };

  vi.stubGlobal('window', {
    addEventListener: (type: string, listener: (event: { persisted: boolean }) => void, capture = false) => {
      if (capture) {
        onCapture = listener as () => void;
      } else {
        listeners.set(type, listener);
      }
    },
    history: {
      go,
      get length() {
        return entries.length;
      },
      pushState: (state: unknown, _: string, url?: string | URL) => {
        if (faults.throttled) {
          throw new Error('SecurityError');
        }

        entries = [...entries.slice(0, index + 1), entryAt(new URL(url ?? entries[index]!.url, entries[index]!.url), state)].slice(-50);
        index = entries.length - 1;
      },
      replaceState: (state: unknown) => {
        entries[index] = { ...entries[index]!, state };
      },
      get state() {
        return entries[index]!.state;
      },
    },
    get location() {
      return entries[index]!.url;
    },
    navigation,
  });

  return {
    /** Back from another page that took the place of the entries after this one, with the workspace kept in memory. */
    comeBack: () => {
      entries = [...entries.slice(0, index + 1), entryAt(new URL('https://other.test/'))];
      listeners.get('pageshow')!({ persisted: true });
    },
    faults,
    first,
    /** The browser's own Back or Forward. */
    go: (delta: number) => {
      go(delta, true);
    },
    /** A press for which the browser chose the entry before the app's last move landed. */
    goTo: (entry: number) => {
      index = entries.findIndex(({ state }) => {
        return (state as { entry: number } | null)?.entry === entry;
      });

      listeners.get('popstate')!({ persisted: false });
    },
    now: () => {
      return { state: entries[index]!.state, url: entries[index]!.url.pathname };
    },
    /** Forward from the page before the steps, with the workspace kept in memory. */
    returnToFirst: () => {
      index++;
      listeners.get('pageshow')!({ persisted: true });
    },
    /** An address with a `#` typed by hand, which stays on the page and starts the entry numbers again. */
    typeHash: () => {
      entries = [...entries.slice(0, index + 1), entryAt(new URL('#x', entries[index]!.url))];
      index++;
      listeners.get('popstate')!({ persisted: false });
    },
  };
};

const open = async () => {
  const browser = fakeBrowser();
  const steps = await import('../src/lib/browser-steps.ts');
  const shown: number[] = [];

  steps.connectBrowserSteps((step) => {
    shown.push(step);
  });

  for (let step = 1; step <= 5; step++) {
    steps.setStep(step, true);
  }

  return { browser, shown, steps };
};

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test('asks again for a move the browser dropped, and then for no other', async () => {
  const { browser, shown, steps } = await open();

  browser.faults.lostMoves = 1;
  steps.setStep(4);
  vi.advanceTimersByTime(500);
  expect(browser.now().state).toEqual({ away: 0, entry: 5 });
  vi.advanceTimersByTime(5000);
  expect(browser.now().state).toEqual({ away: 0, entry: 4 });
  expect(shown).toEqual([]);
});

test('keeps both presses when the reader goes back while a move is on its way', async () => {
  const { browser, shown, steps } = await open();

  browser.go(-2);
  steps.setStep(4);
  vi.advanceTimersByTime(5000);
  expect(browser.now().state).toEqual({ away: 0, entry: 2 });
  expect(shown).toEqual([2]);
});

test.each([1200, 2500])('moves once when the browser takes %i ms', async (delay) => {
  const { browser, shown, steps } = await open();

  browser.faults.delay = delay;
  steps.setStep(4);
  vi.advanceTimersByTime(10_000);
  expect(browser.now().state).toEqual({ away: 0, entry: 4 });
  expect(shown).toEqual([]);
});

describe.each([
  { engine: 'Chromium', isChromium: true },
  { engine: 'WebKit', isChromium: false },
])('a Back pressed in $engine', ({ isChromium }) => {
  test('counts while a move takes over a second', async () => {
    const { browser, shown, steps } = await open();

    Object.assign(browser.faults, { delay: 1200, isChromium });
    steps.setStep(4);
    await vi.advanceTimersByTimeAsync(500);
    browser.go(-1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(browser.now().state).toEqual({ away: 0, entry: 3 });
    expect(shown).toEqual([3]);
  });

  test.each([
    { delay: 1, fault: 'dropped', lostMoves: 1 },
    { delay: 1200, fault: 'slow', lostMoves: 0 },
  ])('counts soon after a $fault move and a new step', async ({ delay, lostMoves }) => {
    const { browser, shown, steps } = await open();

    Object.assign(browser.faults, { delay, isChromium, lostMoves });
    steps.setStep(4);
    await vi.advanceTimersByTimeAsync(2300);
    expect(browser.now().state).toEqual({ away: 0, entry: 4 });
    steps.setStep(5, true);
    browser.go(-1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(browser.now().state).toEqual({ away: 0, entry: 4 });
    expect(shown).toEqual([4]);
  });
});

test('counts the second Back after a dropped move when the browser never marks a press', async () => {
  const { browser, shown, steps } = await open();

  Object.assign(browser.faults, { isChromium: true, isUnmarked: true, lostMoves: 1 });
  steps.setStep(4);
  await vi.advanceTimersByTimeAsync(2300);
  steps.setStep(5, true);
  // Taken for the second request, so the step stays.
  browser.go(-1);
  await vi.advanceTimersByTimeAsync(100);
  expect(browser.now().state).toEqual({ away: 0, entry: 5 });
  expect(shown).toEqual([]);
  browser.go(-1);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(browser.now().state).toEqual({ away: 0, entry: 4 });
  expect(shown).toEqual([4]);
});

test('keeps a Back pressed in the app while its Forward takes over a second', async () => {
  const { browser, shown, steps } = await open();

  steps.setStep(3);
  vi.advanceTimersByTime(5000);
  browser.faults.delay = 1200;
  steps.setStep(4);
  steps.setStep(3);
  vi.advanceTimersByTime(10_000);
  expect(browser.now().state).toEqual({ away: 0, entry: 3 });
  expect(shown).toEqual([]);
});

test('keeps a Back pressed soon after a dropped move was tried again', async () => {
  const { browser, shown, steps } = await open();

  browser.faults.lostMoves = 1;
  steps.setStep(4);
  vi.advanceTimersByTime(1200);
  expect(browser.now().state).toEqual({ away: 0, entry: 4 });
  browser.go(-1);
  vi.advanceTimersByTime(10_000);
  expect(browser.now().state).toEqual({ away: 0, entry: 3 });
  expect(shown).toEqual([3]);
});

test('asks again for a dropped move in a browser without the Navigation API', async () => {
  const { browser, shown, steps } = await open();

  vi.stubGlobal('window', { ...window, history: window.history, location: window.location, navigation: undefined });
  browser.faults.lostMoves = 1;
  steps.setStep(4);
  vi.advanceTimersByTime(5000);
  expect(browser.now().state).toEqual({ away: 0, entry: 4 });
  expect(shown).toEqual([]);
});

test('adds the entries the browser refused once it takes them again', async () => {
  const { browser, shown, steps } = await open();

  browser.faults.throttled = true;
  steps.setStep(6, true);
  steps.setStep(7, true);
  vi.advanceTimersByTime(3000);
  expect(browser.now().state).toEqual({ away: 0, entry: 5 });
  browser.faults.throttled = false;
  vi.advanceTimersByTime(1000);
  expect(browser.now().state).toEqual({ away: 0, entry: 7 });
  browser.go(-1);
  vi.advanceTimersByTime(5000);
  expect(shown).toEqual([6]);
});

test('replaces the entries of steps that are gone', async () => {
  const { browser, shown, steps } = await open();

  steps.setStep(2);
  steps.setStep(3, true);
  vi.advanceTimersByTime(5000);
  expect(browser.now().state).toEqual({ away: 0, entry: 3 });
  browser.go(1);
  vi.advanceTimersByTime(5000);
  expect(browser.now().state).toEqual({ away: 0, entry: 3 });
  expect(shown).toEqual([]);
});

test('runs a change to the address on the entry the browser is heading for', async () => {
  const { browser, steps } = await open();
  const seen: unknown[] = [];

  steps.setStep(0, true);

  steps.onStepEntry(() => {
    seen.push(browser.now().state);
  });

  expect(seen).toEqual([]);
  vi.advanceTimersByTime(5000);
  expect(seen).toEqual([{ away: 0, entry: 0 }]);
});

test('starts at the oldest entry left when a new PDF opens after more steps than the browser keeps', async () => {
  const { browser, shown, steps } = await open();

  for (let step = 6; step <= 60; step++) {
    steps.setStep(step, true);
  }

  steps.setStep(0, true);
  vi.advanceTimersByTime(5000);
  expect(browser.now().state).toEqual({ away: 0, entry: 11 });
  browser.go(-1);
  browser.go(1);
  vi.advanceTimersByTime(5000);
  expect(browser.now().state).toEqual({ away: 0, entry: 60 });
  expect(shown).toEqual([]);
  steps.setStep(1, true);
  steps.setStep(2, true);
  browser.go(-1);
  vi.advanceTimersByTime(5000);
  browser.go(-1);
  vi.advanceTimersByTime(5000);
  expect(shown).toEqual([1, 0]);
});

test('returns to the workspace from more public pages than the browser keeps', async () => {
  const { browser, shown, steps } = await open();

  for (let page = 1; page <= 60; page++) {
    steps.openPage(`/guides/${page}`);
  }

  steps.openPage('/');
  vi.advanceTimersByTime(5000);
  expect(browser.now()).toEqual({ state: null, url: '/' });
  expect(shown).toEqual([0]);
});

test('goes on from a step whose entry the browser has dropped', async () => {
  const { browser, shown, steps } = await open();

  for (let step = 6; step <= 60; step++) {
    steps.setStep(step, true);
  }

  for (let step = 59; step >= 5; step--) {
    steps.setStep(step);
    vi.advanceTimersByTime(10);
  }

  expect(browser.now().state).toEqual({ away: 0, entry: 11 });
  browser.go(1);
  vi.advanceTimersByTime(10);
  expect(shown).toEqual([12]);
  browser.go(-1);
  vi.advanceTimersByTime(10);

  steps.setStep(5);
  steps.setStep(6, true);
  vi.advanceTimersByTime(5000);
  browser.go(-1);
  vi.advanceTimersByTime(5000);
  expect(shown).toEqual([12, 11, 5]);
});

test('adds entries again after another page took their place', async () => {
  const { browser, shown, steps } = await open();

  steps.setStep(3);
  vi.advanceTimersByTime(5000);
  browser.comeBack();
  steps.setStep(4);
  vi.advanceTimersByTime(5000);
  expect(browser.now()).toEqual({ state: { away: 0, entry: 4 }, url: '/' });
  browser.go(-1);
  vi.advanceTimersByTime(5000);
  expect(shown).toEqual([3]);
});

test('goes on from the entry it is on when a move is lost twice', async () => {
  const { browser, shown, steps } = await open();
  let ran = false;

  browser.faults.lostMoves = 2;
  steps.setStep(0, true);

  steps.onStepEntry(() => {
    ran = true;
  });

  vi.advanceTimersByTime(5000);
  expect(browser.now().state).toEqual({ away: 0, entry: 5 });
  expect(ran).toBe(true);
  steps.setStep(1, true);
  vi.advanceTimersByTime(5000);
  browser.go(-1);
  vi.advanceTimersByTime(5000);
  expect(shown).toEqual([0]);
});

test('makes no move from an entry it has yet to hear of', async () => {
  const { browser, shown, steps } = await open();
  const seen: unknown[] = [];

  steps.openPage('/guide');
  // The page's own listener comes first and names the sample.
  browser.first.listener = () => {
    steps.onStepEntry(() => {
      seen.push(browser.now().state);
    });
  };

  browser.go(-1);
  vi.advanceTimersByTime(5000);
  expect(browser.now()).toEqual({ state: { away: 0, entry: 5 }, url: '/' });
  expect(seen).toEqual([{ away: 0, entry: 5 }]);
  expect(shown).toEqual([]);
});

/** As after a reload, which keeps the browser's entries and starts the app again. */
const reload = async () => {
  vi.clearAllTimers();
  vi.resetModules();
  const steps = await import('../src/lib/browser-steps.ts');

  steps.connectBrowserSteps(() => {
    return undefined;
  });

  vi.advanceTimersByTime(5000);

  return steps;
};

test('goes forward past the entries from before a reload to the page after them', async () => {
  const { browser, steps } = await open();

  steps.openPage('/guide');
  browser.go(-1);
  vi.advanceTimersByTime(5000);
  await reload();
  expect(browser.now().state).toEqual({ away: 0, entry: 0 });
  browser.go(1);
  vi.advanceTimersByTime(5000);
  expect(browser.now()).toEqual({ state: { away: 1, entry: 5 }, url: '/guide' });
  browser.go(-1);
  vi.advanceTimersByTime(5000);
  expect(browser.now()).toEqual({ state: { away: 0, entry: 0 }, url: '/' });
});

/** A new PDF on its first step, with the browser on the last entry of the PDF before. */
const openOnLaterEntry = async () => {
  const opened = await open();

  opened.steps.setStep(0, true);
  vi.advanceTimersByTime(5000);
  opened.browser.go(1);
  vi.advanceTimersByTime(5000);
  expect(opened.browser.now().state).toEqual({ away: 0, entry: 5 });

  return opened;
};

test('keeps the PDF when Back is pressed as a step opens on a later entry, then leaves on the next Back', async () => {
  const { browser, shown, steps } = await openOnLaterEntry();

  steps.setStep(1, true);
  browser.go(-1);
  vi.advanceTimersByTime(5000);
  expect(browser.now()).toEqual({ state: { away: 0, entry: 5 }, url: '/' });
  expect(shown).toEqual([0]);
  browser.go(-1);
  vi.advanceTimersByTime(5000);
  expect(browser.now()).toEqual({ state: null, url: '/before' });
});

test('keeps the PDF when Back was on its way before the step opened', async () => {
  const { browser, shown, steps } = await openOnLaterEntry();

  // The browser chose the entry before this one, and the new step's entry came in between.
  steps.setStep(1, true);
  browser.go(-2);
  vi.advanceTimersByTime(5000);
  expect(browser.now()).toEqual({ state: { away: 0, entry: 5 }, url: '/' });
  expect(shown).toEqual([0]);
  browser.go(-1);
  vi.advanceTimersByTime(5000);
  expect(browser.now()).toEqual({ state: null, url: '/before' });
});

test('asks only once for the page before the steps when it is slow to answer', async () => {
  const { browser, steps } = await openOnLaterEntry();

  steps.setStep(1, true);
  browser.go(-1);
  vi.advanceTimersByTime(5000);
  browser.go(-1);
  vi.advanceTimersByTime(1);
  browser.faults.slow = true;
  vi.advanceTimersByTime(5000);
  expect(browser.now().url).toBe('/before');
});

/** Presses the browser's buttons one at a time, and gives the entry and step after each. */
const press = (browser: ReturnType<typeof fakeBrowser>, shown: number[], moves: number[]) => {
  return moves.map((move) => {
    browser.go(move);
    vi.advanceTimersByTime(5000);
    const { state, url } = browser.now();

    return [url, (state as { entry: number } | null)?.entry, shown.at(-1)];
  });
};

test('returns to the first step on Forward after leaving from a later entry', async () => {
  const { browser, shown, steps } = await openOnLaterEntry();

  steps.setStep(1, true);

  expect(press(browser, shown, [-1, -1, -1, 1, 1, 1, -1, -1])).toEqual([
    ['/', 5, 0],
    ['/before', undefined, 0],
    ['/earlier', undefined, 0],
    ['/before', undefined, 0],
    ['/', 5, 0],
    ['/', 6, 1],
    ['/', 5, 0],
    ['/before', undefined, 0],
  ]);
});

test('goes on leaving when a second Back lands on an old entry', async () => {
  const { browser, shown, steps } = await openOnLaterEntry();

  steps.setStep(1, true);
  press(browser, shown, [-1]);
  browser.go(-1);
  vi.advanceTimersByTime(2);
  expect(browser.now().state).toEqual({ away: 0, entry: 0 });
  browser.goTo(3);
  vi.advanceTimersByTime(5000);
  expect(browser.now().url).toBe('/before');
});

test('returns to the first step when the browser kept the PDF in memory', async () => {
  const { browser, shown, steps } = await openOnLaterEntry();

  steps.setStep(1, true);
  press(browser, shown, [-1]);
  // The workspace never hears of a page that replaces it.
  browser.faults.slow = true;
  browser.go(-1);
  vi.advanceTimersByTime(5000);
  expect(browser.now().url).toBe('/before');
  browser.faults.slow = false;
  browser.returnToFirst();
  vi.advanceTimersByTime(5000);
  expect(browser.now()).toEqual({ state: { away: 0, entry: 5 }, url: '/' });
  expect(press(browser, shown, [1, -1, -1])).toEqual([
    ['/', 6, 1],
    ['/', 5, 0],
    ['/before', undefined, 0],
  ]);
});

test('keeps the later entries when the move to the first step is lost', async () => {
  const { browser, shown, steps } = await openOnLaterEntry();

  steps.setStep(1, true);
  press(browser, shown, [-1]);
  browser.faults.slow = true;
  browser.go(-1);
  vi.advanceTimersByTime(5000);
  browser.faults.slow = false;
  browser.faults.lostMoves = 1;
  browser.returnToFirst();
  vi.advanceTimersByTime(5000);
  expect(browser.now().state).toEqual({ away: 0, entry: 0 });
  browser.go(6);
  vi.advanceTimersByTime(1);
  expect(browser.now().state).toEqual({ away: 0, entry: 6 });
});

test('goes forward again when there is no page before the steps', async () => {
  const { browser, shown, steps } = await openOnLaterEntry();

  steps.setStep(1, true);
  press(browser, shown, [-1]);
  browser.go(-1);
  vi.advanceTimersByTime(1);
  // As when the browser ignores the move from entry 0.
  browser.faults.lostMoves = 1;
  vi.advanceTimersByTime(5000);
  expect(browser.now().state).toEqual({ away: 0, entry: 0 });
  expect(press(browser, shown, [1, 1])).toEqual([
    ['/', 5, 0],
    ['/', 6, 1],
  ]);
});

/** A PDF with two steps, opened after the home page and then the guide. */
const openAfterHome = async () => {
  const browser = fakeBrowser();
  const steps = await import('../src/lib/browser-steps.ts');
  const shown: number[] = [];

  steps.connectBrowserSteps((step) => {
    shown.push(step);
  });

  steps.openPage('/guide');
  steps.openPage('/');
  steps.setStep(1, true);
  steps.setStep(2, true);

  return { browser, shown, steps };
};

test('keeps the later entries on the way back to the home page from before the steps', async () => {
  const { browser, shown, steps } = await openAfterHome();

  steps.openPage('/guide');
  // The page's own listener comes first and names the sample.
  browser.first.listener = () => {
    steps.onStepEntry(() => {
      return undefined;
    });
  };

  expect(press(browser, shown, [-5, 1, 1, 1, 1])).toEqual([
    ['/', undefined, 0],
    ['/guide', undefined, 0],
    ['/', 0, 0],
    ['/', 1, 1],
    ['/', 2, 2],
  ]);
});

test('adds the steps again at the home page from before them', async () => {
  const { browser, shown, steps } = await openAfterHome();

  press(browser, shown, [-4]);
  // The app's own Forward.
  steps.setStep(1);
  vi.advanceTimersByTime(5000);
  expect(browser.now().state).toEqual({ away: 0, entry: 1 });
  expect(press(browser, shown, [-1, -1])).toEqual([
    ['/', 0, 0],
    ['/before', undefined, 0],
  ]);
});

test('stops when entries numbered from before a typed # address come before the steps', async () => {
  const { browser, steps } = await open();

  steps.setStep(3);
  vi.advanceTimersByTime(5000);
  browser.typeHash();
  steps.setStep(1, true);
  steps.setStep(0, true);
  vi.advanceTimersByTime(5000);
  browser.go(1);
  vi.advanceTimersByTime(5000);
  steps.setStep(1, true);
  steps.setStep(0, true);
  vi.advanceTimersByTime(5000);
  browser.faults.moves = 0;
  browser.go(-1);
  vi.advanceTimersByTime(5000);
  expect(browser.faults.moves).toBeLessThan(10);
  const { moves } = browser.faults;

  vi.advanceTimersByTime(5000);
  expect(browser.faults.moves).toBe(moves);
});

test('never reloads the page when Back passes the first step during a move', async () => {
  const { browser } = await open();

  browser.faults.lostMoves = 2;
  const steps = await reload();

  steps.setStep(1, true);
  browser.go(-2);
  steps.setStep(0, true);
  vi.advanceTimersByTime(5000);
  expect(browser.faults.reloads).toBe(0);
});

test('counts lost moves again after one that arrived', async () => {
  const { browser, shown, steps } = await open();

  browser.faults.lostMoves = 1;
  steps.setStep(4);
  vi.advanceTimersByTime(1500);
  expect(browser.now().state).toEqual({ away: 0, entry: 4 });
  browser.faults.lostMoves = 1;
  steps.setStep(3);
  vi.advanceTimersByTime(5000);
  expect(browser.now().state).toEqual({ away: 0, entry: 3 });
  browser.go(-1);
  vi.advanceTimersByTime(5000);
  expect(shown).toEqual([2]);
});

test('goes on back past the entry it started from after two lost moves', async () => {
  const { browser } = await open();

  browser.faults.lostMoves = 2;
  const steps = await reload();

  expect(browser.now().state).toEqual({ away: 0, entry: 5 });

  for (const entry of [4, 3]) {
    browser.go(-1);
    // The move to the page before the steps is lost as well.
    browser.faults.lostMoves = 1;
    vi.advanceTimersByTime(5000);
    expect(browser.now().state).toEqual({ away: 0, entry });
  }

  steps.setStep(1, true);
  vi.advanceTimersByTime(5000);
  expect(browser.now().state).toEqual({ away: 0, entry: 4 });
  browser.go(-1);
  vi.advanceTimersByTime(5000);
  expect(browser.now().state).toEqual({ away: 0, entry: 3 });
  browser.go(-1);
  vi.advanceTimersByTime(5000);
  expect(browser.now()).toEqual({ state: null, url: '/before' });
});

test('leaves room under the limit for opening a page, and adds the other entries later', async () => {
  const { browser, steps } = await open();

  for (let step = 6; step <= 120; step++) {
    steps.setStep(step, true);
  }

  expect(browser.now().state).toEqual({ away: 0, entry: 80 });
  vi.advanceTimersByTime(12_000);
  expect(browser.now().state).toEqual({ away: 0, entry: 120 });
});

test('tries a change to the address again when the browser refuses it', async () => {
  const { steps } = await open();
  let tries = 0;

  steps.onStepEntry(() => {
    tries++;

    if (tries < 3) {
      throw new Error('SecurityError');
    }
  });

  vi.advanceTimersByTime(5000);
  expect(tries).toBe(3);
});
