import { vi } from 'vitest';

interface FakeClock {
  jump: (ms: number) => void;
}

/**
 * Skips `ms` as a suspended page does: no timer runs in between, and the ones that came due fire once, late. Vitest can only run
 * each timer on time, so this uses the clock behind its fake timers.
 */
export const suspend = async (ms: number) => {
  (setTimeout as unknown as { clock: FakeClock }).clock.jump(ms);
  await vi.advanceTimersByTimeAsync(0);
};
