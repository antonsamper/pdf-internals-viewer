import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { startAwakeTimer } from '../src/lib/pdf/awake-timer';
import { suspend } from './suspend';

describe('awake timer', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([15_000, 1500, 0])('fires once, after exactly %i ms on a page that stays awake', async (ms) => {
    const onTimeout = vi.fn();

    startAwakeTimer(ms, onTimeout);

    if (ms > 0) {
      await vi.advanceTimersByTimeAsync(ms - 1);
      expect(onTimeout).not.toHaveBeenCalled();
    }

    await vi.advanceTimersByTimeAsync(1);
    expect(onTimeout).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(onTimeout).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([10_000, 3_600_000])('counts a sleep of %i ms as one step', async (sleep) => {
    const onTimeout = vi.fn();

    startAwakeTimer(15_000, onTimeout);
    await vi.advanceTimersByTimeAsync(8000);
    await suspend(sleep);
    await vi.advanceTimersByTimeAsync(5999);
    expect(onTimeout).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(onTimeout).toHaveBeenCalledTimes(1);
  });

  it('counts the late timers of a hidden tab in full, and still leaves out a sleep after them', async () => {
    const onTimeout = vi.fn();

    startAwakeTimer(15_000, onTimeout);
    for (let count = 0; count < 5; count++) {
      await suspend(2100);
    }

    await suspend(600_000);
    // 10.5 seconds, and one for the sleep.
    await vi.advanceTimersByTimeAsync(3499);
    expect(onTimeout).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(onTimeout).toHaveBeenCalledTimes(1);
  });

  it('stops in a hidden tab that wakes once a minute, where the workers keep running', async () => {
    const onTimeout = vi.fn();

    startAwakeTimer(60_000, onTimeout);
    await suspend(60_000);
    expect(onTimeout).not.toHaveBeenCalled();
    await suspend(60_000);
    expect(onTimeout).toHaveBeenCalledTimes(1);
  });

  it('does not fire when it is stopped between its last step and the task that fires it', async () => {
    const onTimeout = vi.fn();
    const stop = startAwakeTimer(1000, onTimeout);

    vi.advanceTimersByTime(1000);
    expect(vi.getTimerCount()).toBe(0);
    expect(stop()).toBe(1000);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(onTimeout).not.toHaveBeenCalled();
  });

  it('gives the time it counted when it is stopped, and never fires after that', async () => {
    const onTimeout = vi.fn();
    const stop = startAwakeTimer(15_000, onTimeout);

    await vi.advanceTimersByTimeAsync(2000);
    await suspend(600_000);
    await vi.advanceTimersByTimeAsync(300);
    expect(stop()).toBe(3300);
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(stop()).toBe(3300);
    expect(onTimeout).not.toHaveBeenCalled();
  });
});
