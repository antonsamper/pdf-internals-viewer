/** A step's browser history entry: its number, and how many public pages were opened since. The page before step 1 can have neither. */
type StepEntry = { away: number; entry: number };

let current: StepEntry = { away: 0, entry: 0 };
let step = 0;
let last = 0;
/** The number of step 0's entry. It is above 0 if the browser had dropped that entry when these steps started. */
let first = 0;
/** The last entry whose step the workspace still has. The next new entry replaces any after it. */
let kept = 0;
/** The number of the browser's newest entry, counting public pages as well. */
let newest = 0;
/** How many entries can be added now. WebKit allows 100 changes to its history in 10 seconds, and the rest are for the site's links and address. */
let room = 80;
/** The entry a move is on its way to. WebKit makes one move out of two asked for together, so there is only ever one. */
let heading: number | null = null;
let isRetry = false;
/** The entry last asked for twice, and until when the second request can still land there. */
let askedTwice = { entry: -1, until: 0 };
/** How many moves have landed, counted before any other listener hears of one. */
let landings = 0;
/**
 * Whether the browser says the reader made the last move. Chromium says so for its own buttons. WebKit says so only for the page's
 * moves within a second of a click, so the second request must wait longer than that. Firefox seems not to say so for a Back from
 * Playwright, and its own button hasn't been checked.
 */
let isReaders = false;
/** Whether the app is on its way to the page before the steps. */
let isLeaving = false;
let retry: ReturnType<typeof setTimeout> | undefined;
let onArrival: (() => void) | undefined;
/** The workspace's address. Entries left from before can have another. */
let address: string | undefined;
let showStep: ((step: number) => void) | undefined;

const readEntry = (): StepEntry | undefined => {
  const { away, entry } = window.history.state ?? {};

  return typeof entry === 'number' ? { away, entry } : undefined;
};

/** Browsers drop a tab's oldest entries once it has too many, 50 in Chromium and Firefox, and ignore a move to one of those. */
const oldestEntry = () => {
  return Math.max(0, newest + 1 - window.history.length);
};

const push = (entry: StepEntry, url?: string | URL) => {
  window.history.pushState(entry, '', url);
  current = readEntry() ?? current;
  newest = current.entry + current.away;
  room--;

  setTimeout(() => {
    room++;
  }, 10_000);
};

/** An entry's name in the Navigation API, which Safari has from version 26.2 and Firefox from 147. */
const keyOf = (entry: number) => {
  const { navigation } = window as Partial<Window>;

  return navigation?.entries()[(navigation.currentEntry?.index ?? NaN) + entry - current.entry]?.key;
};

/** Asks for an entry by name if it can. That changes nothing if the first move was only slow, but a second `go` would count from where that lands. */
const askAgain = (entry: number) => {
  const isStep = window.location.pathname === '/' && !current.away && entry >= oldestEntry() && entry <= kept;
  const key = isStep && entry !== current.entry && keyOf(entry);

  if (key) {
    const { committed, finished } = window.navigation.traverseTo(key);
    const asked = { entry, until: performance.now() + 3000 };
    const before = landings;

    askedTwice = asked;

    // Both reject if the browser drops this move too. Chromium settles them just before the first move lands, with this one still to come.
    void Promise.allSettled([committed, finished]).then(() => {
      if (landings > before) {
        setTimeout(() => {
          asked.until = 0;
        });
      }
    });
  }

  return Boolean(key);
};

/** Whether this is the second request for a move that had landed, after the reader went on from there. */
const isSecondLanding = ({ away, entry }: StepEntry) => {
  const isSecond = entry === askedTwice.entry && !away && !isReaders && performance.now() < askedTwice.until;

  askedTwice.until = isSecond ? 0 : askedTwice.until;

  return isSecond;
};

/** Chromium can drop a move when the reader presses Back at the same moment. */
const tryLater = () => {
  const wait = isRetry ? 3000 : 1100;

  clearTimeout(retry);

  retry = setTimeout(() => {
    if (heading !== null && !isRetry && askAgain(heading)) {
      isRetry = true;
      tryLater();

      return;
    }

    // Lost twice, the entry may not exist, so the steps go on from this one.
    if (heading !== null && isRetry) {
      kept = Math.min(kept, current.entry);
      newest = current.entry + window.history.length - 1;
    }

    isRetry = heading !== null;
    heading = null;
    follow();
  }, wait);
};

/** Past the last entry kept, this one's step is gone, so it takes that one's place. */
const startFromHere = () => {
  first = Math.min(first + current.entry - kept, current.entry);
  kept = current.entry;
};

const addEntries = () => {
  tryLater();
  startFromHere();

  if (!readEntry()) {
    window.history.replaceState({ ...window.history.state, ...current }, '');
  }

  const end = Math.min(first + step, kept + room);

  // Chromium ignores new entries past its own limit.
  for (let next = kept + 1; next <= end && current.entry === kept; next++) {
    push({ away: 0, entry: next });
    kept = current.entry;
  }
};

/** A move the reader made that `land` hasn't heard of yet, because another listener for it ran first. */
const hasMoved = () => {
  const { away, entry } = readEntry() ?? { away: 0, entry: 0 };

  return entry + away !== current.entry + current.away;
};

/** Makes the changes that wait until the browser is on the right entry. */
const arrive = (inWorkspace: boolean) => {
  try {
    onArrival?.();
    onArrival = undefined;
    address = inWorkspace ? window.location.href : address;

    // Steps can start on a home page from before the others, and the entries after it aren't theirs.
    if (inWorkspace && step > 0 && !readEntry()) {
      first = 0;
      kept = 0;
    }

    if (inWorkspace && Math.max(first + step, current.entry) > kept) {
      addEntries();
    }
  } catch {
    // WebKit throws once it has had too many changes.
    tryLater();
  }
};

/** Brings the browser to the entry of the step the workspace shows, adding it if there is none. */
const follow = (inWorkspace = window.location.pathname === '/') => {
  if (heading !== null || hasMoved()) {
    return;
  }

  // No step has an entry without a number, and a move from there would hold up the reader's Back.
  const target = readEntry() ? Math.max(Math.min(first + step, kept), oldestEntry()) : current.entry;

  if (inWorkspace && (target !== current.entry || current.away)) {
    heading = target;
    tryLater();
    window.history.go(target - current.entry - current.away);
  } else {
    arrive(inWorkspace);
  }
};

/** Finds the step to show at an entry the browser has reached. */
const stepAt = (reached: StepEntry | undefined) => {
  // A move that has arrived needs no second try.
  if (heading === null) {
    clearTimeout(retry);
  }

  // From before the first step.
  if (!reached) {
    heading = null;

    return 0;
  }

  if (heading !== null) {
    // If this isn't where the move was going, the reader pressed Back or Forward too, and the move still lands as far from here.
    const arrived = heading === reached.entry && !reached.away;
    const moved = reached.entry - current.entry;

    heading = arrived ? null : heading + moved;
    isRetry = isRetry && !arrived;

    return arrived ? step : step + moved;
  }

  return isSecondLanding(reached) ? step : reached.entry - first;
};

/** Goes to the page before entry 0. There is no second try, as WebKit would count it from that page if it is slow to answer. */
const leave = () => {
  heading = null;
  clearTimeout(retry);

  // With no page there, Forward works again.
  retry = setTimeout(() => {
    isLeaving = false;
  }, 1000);

  // Chromium keeps the PDF in memory for the entry it was left from, and Forward returns to entry 0.
  window.history.go(first > 0 && current.entry > 0 ? -current.entry : -1 - current.entry);
};

/** Goes on past an entry left from before a reload. A page the reader opened may come after them. */
const skipForward = () => {
  // Trying again would cancel a page that is slow to answer. With no page there, the next step or Back leaves this entry.
  clearTimeout(retry);

  try {
    if (address !== window.location.href) {
      window.history.replaceState(window.history.state, '', address);
    }
  } catch {
    // WebKit throws once it has had too many changes.
  }

  window.history.go(1);
};

const showReached = (shown: number) => {
  if (shown !== step) {
    step = shown;
    showStep?.(shown);
  }
};

/** Whether the reader came forward to an entry left from before a reload. */
const isPastSteps = (moved: number) => {
  return moved > 0 && heading === null && !current.away && current.entry > first + last;
};

const land = () => {
  const entry = readEntry();
  const reached = entry ?? { away: 0, entry: 0 };
  const moved = reached.entry - current.entry;
  const wanted = stepAt(entry);
  const shown = Math.max(0, Math.min(last, wanted));
  const wasLeaving = isLeaving;

  // Back from the first step. Pressed just as step 1 opens, Back can pass that step's entry as well, and then the PDF stays.
  isLeaving = wanted < 0 && step === 0 && (moved < 0 || isLeaving);
  current = reached;
  newest = Math.min(Math.max(newest, reached.entry + reached.away), reached.entry + reached.away + window.history.length - 1);
  kept = Math.max(kept, Math.min(reached.entry, first + shown));

  showReached(shown);

  if (isLeaving) {
    leave();
  } else if (!wasLeaving && isPastSteps(moved)) {
    skipForward();
  } else {
    follow();
  }
};

/** The browser can keep the workspace in memory while the reader visits another page, but may drop the entries after this one. */
const restore = ({ persisted }: PageTransitionEvent) => {
  if (persisted) {
    heading = null;
    isLeaving = false;
    land();
    kept = Math.min(kept, current.entry);
  }
};

/** `onShow` shows the step the reader reached with the browser's Back or Forward. */
export const connectBrowserSteps = (onShow: (step: number) => void) => {
  showStep = onShow;
  window.addEventListener('popstate', land);
  window.addEventListener('pageshow', restore);

  window.addEventListener(
    'popstate',
    () => {
      landings++;
    },
    true
  );

  (window as Partial<Window>).navigation?.addEventListener('navigate', ({ userInitiated }) => {
    isReaders = userInitiated;
  });

  // A reload keeps the entries but not the PDF, so this goes back to the first. Loading on a later entry isn't a move forward.
  current = readEntry() ?? current;
  land();
};

/** Takes the browser to the step the workspace now shows. A new one replaces any later steps, and a new step 0 starts again. */
export const setStep = (shown: number, isNew = false) => {
  step = shown;
  last = isNew ? shown : last;
  kept = isNew ? Math.min(kept, first + Math.max(0, shown - 1)) : kept;

  // Going back first to add the step there could leave the PDF, as a Back pressed meanwhile makes that move end a page too far.
  if (isNew && shown > 0 && heading === null && !hasMoved() && !current.away && current.entry !== kept) {
    startFromHere();
  }

  follow();
};

/** Opens a public page or the workspace, which is its last entry if it has steps. */
export const openPage = (url: string | URL) => {
  const entry = readEntry();
  const home = new URL(url, window.location.href).pathname === '/';

  if (entry && home && oldestEntry() <= entry.entry) {
    follow(true);
  } else if (entry && !home) {
    kept = Math.min(kept, entry.entry);
    push({ ...entry, away: entry.away + 1 }, url);
  } else {
    window.history.pushState(null, '', url);
    land();
  }
};

/** Runs `change` on the entry of the step that shows, once the browser is there. On a public page it runs at once. */
export const onStepEntry = (change: () => void) => {
  onArrival = change;
  follow();
};
