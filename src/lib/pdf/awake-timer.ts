import { nextTask } from './time-slice';

const STEP_MS = 1000;
/** How late a step ends after a sleep. Browsers run the timers of any hidden tab up to a second late. */
const SLEEP_MS = 3000;

/**
 * Calls `onTimeout` once the page has been awake for `ms`. When a phone suspends a tab, or a computer sleeps, the workers stop too,
 * but a plain `setTimeout` can already be overdue when they wake. This one counts in steps, and a step that ends more than
 * three seconds late counts as if it had ended on time.
 *
 * That happens once at most. Chromium slows repeated timers to once a minute in a tab that stays hidden, while its workers keep
 * running. That looks like a sleep too, and leaving out every one would let a stuck file run for many times its limit.
 *
 * Returns a function that stops the timer and gives the time it counted.
 */
export const startAwakeTimer = (ms: number, onTimeout?: () => void) => {
  let counted = 0;
  let slept = false;
  let stopped = false;
  let step = 0;
  let from = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const countStep = () => {
    const passed = performance.now() - from;

    if (!slept && passed > step + SLEEP_MS) {
      slept = true;
      counted += step;
    } else {
      counted += passed;
    }
  };

  const next = () => {
    step = Math.min(STEP_MS, ms - counted);
    from = performance.now();

    timer = setTimeout(() => {
      timer = undefined;
      countStep();

      if (counted < ms) {
        next();

        return;
      }

      // A timer set by `onTimeout` would count as one more in this chain, and could take another minute in a hidden tab. The engine
      // sets one before it stops its worker. A new task starts a new chain.
      void nextTask().then(() => {
        if (!stopped) {
          onTimeout?.();
        }
      });
    }, step);
  };

  next();

  return () => {
    stopped = true;

    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
      countStep();
    }

    return counted;
  };
};
