import { afterEach, describe, expect, it, vi } from 'vitest';

import { SLICE_MS, timeSlice } from '../src/lib/pdf/time-slice';

describe('time slices', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('yields to the event loop only once a slice has run long, then starts a new slice', async () => {
    let channels = 0;

    vi.stubGlobal(
      'MessageChannel',
      class extends MessageChannel {
        constructor() {
          super();
          channels++;
        }
      }
    );
    let time = 100;
    const pause = timeSlice(() => {
      return time;
    });

    time += SLICE_MS - 1;
    await pause();
    expect(channels).toBe(0);
    time += 1;
    await pause();
    expect(channels).toBe(1);
    time += SLICE_MS - 1;
    await pause();
    expect(channels).toBe(1);
    time += 1;
    await pause();
    expect(channels).toBe(2);
  });
});
