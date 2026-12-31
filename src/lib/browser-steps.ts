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
/** The entry a move is on its way to. WebKit makes one move out of two asked for together, so there is only ever one. */
let heading: number | null = null;
let isRetry = false;
let retry: ReturnType<typeof setTimeout> | undefined;
let onArrival: (() => void) | undefined;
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
};

/** Chromium can drop a move when the reader presses Back at the same moment. Trying again changes nothing if it arrived. */
const tryLater = () => {
  clearTimeout(retry);

  retry = setTimeout(() => {
    // Lost twice, the entry may not exist, so the steps go on from this one.
    if (heading !== null && isRetry) {
      kept = Math.min(kept, current.entry);
      newest = current.entry + window.history.length - 1;
    }

    isRetry = heading !== null;
    heading = null;
    follow();
  }, 1000);
};

const addEntries = () => {
  tryLater();
  // Past the last one kept, this entry's step is gone and the browser has dropped the ones before it, so it takes that one's place.
  first += current.entry - kept;
  kept = current.entry;

  try {
    if (!readEntry()) {
      window.history.replaceState({ ...window.history.state, ...current }, '');
    }

    for (let next = kept + 1; next <= first + step && current.entry === kept; next++) {
      push({ away: 0, entry: next });
      kept = current.entry;
    }
  } catch {
    // Holding down a key can pass the browser's limit on new entries. WebKit then throws, and Chromium ignores them.
  }
};

/** A move the reader made that `land` hasn't heard of yet, because another listener for it ran first. */
const hasMoved = () => {
  const { away, entry } = readEntry() ?? current;

  return entry + away !== current.entry + current.away;
};

/** Brings the browser to the entry of the step the workspace shows, adding it if there is none. */
const follow = (inWorkspace = window.location.pathname === '/') => {
  if (heading !== null || hasMoved()) {
    return;
  }

  const target = Math.max(Math.min(first + step, kept), oldestEntry());

  if (inWorkspace && (target !== current.entry || current.away)) {
    heading = target;
    tryLater();
    window.history.go(target - current.entry - current.away);

    return;
  }

  onArrival?.();
  onArrival = undefined;

  if (inWorkspace && Math.max(first + step, current.entry) > kept) {
    addEntries();
  }
};

const land = () => {
  const entry = readEntry();
  const { away, entry: reached } = entry ?? { away: 0, entry: 0 };
  const moved = reached - current.entry;
  let shown = reached - first;

  // From before the first step. New steps can start on the home page, and the entries after it aren't theirs.
  if (!entry) {
    kept = window.location.pathname === '/' ? 0 : kept;
    first = Math.min(first, kept);
    newest = kept;
    heading = null;
  } else if (heading !== null) {
    // If this isn't where the move was going, the reader pressed Back or Forward too, and the move still lands as far from here.
    const arrived = heading === reached && !away;

    shown = arrived ? step : step + moved;
    heading = arrived ? null : heading + moved;
  }

  shown = Math.max(0, Math.min(last, shown));
  current = { away, entry: reached };
  newest = Math.max(newest, reached + away);
  kept = Math.max(kept, Math.min(reached, first + shown));

  if (shown !== step) {
    step = shown;
    showStep?.(shown);
  }

  follow();
};

/** The browser can keep the workspace in memory while the reader visits another page, but may drop the entries after this one. */
const restore = ({ persisted }: PageTransitionEvent) => {
  if (persisted) {
    heading = null;
    land();
    kept = Math.min(kept, current.entry);
  }
};

/** `onShow` shows the step the reader reached with the browser's Back or Forward. */
export const connectBrowserSteps = (onShow: (step: number) => void) => {
  showStep = onShow;
  window.addEventListener('popstate', land);
  window.addEventListener('pageshow', restore);
  // A reload keeps the entries but not the PDF, so this goes back to the first.
  land();
};

/** Takes the browser to the step the workspace now shows. A new one replaces any later steps, and a new step 0 starts again. */
export const setStep = (shown: number, isNew = false) => {
  step = shown;
  last = isNew ? shown : last;
  kept = isNew ? Math.min(kept, first + Math.max(0, shown - 1)) : kept;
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
