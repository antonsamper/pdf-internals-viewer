const RETRIES = 2;

/** Below this, work grew in line with its size. Four times the size takes about 4 times as long, or 16 times if it is quadratic. */
export const LINEAR_GROWTH = 6;

const cpuTime = async (run: () => unknown) => {
  const start = process.threadCpuUsage();

  await run();

  const { system, user } = process.threadCpuUsage(start);

  return system + user;
};

/**
 * How many times longer `run` takes for an input of `size` than for one a quarter of it. A slow machine, or mutation testing's
 * instrumentation, slows both alike, so the result needs no time limit. It counts CPU time, which leaves out waiting for a core.
 *
 * One round is enough unless something else, such as garbage collection or a busy neighbour, slowed the larger run. Each retry times four
 * smaller inputs against one larger one and the fastest of each counts. Both then take about as long when the work is linear, so neither
 * is likelier to fit between two busy spells. The first round's times don't count in the retries.
 *
 * Only the thread that calls `run` counts. V8 collects garbage and compiles on helper threads too, and their share of the time doesn't
 * follow the input size. Work that `run` hands to another thread, such as `crypto.subtle`, isn't measured.
 *
 * Each run gets an input from its own call of `prepare`, which isn't timed. When `prepare` makes a new input, work done only the first
 * time an input is used counts in every round.
 *
 * Aim for at least 20 ms of work on the smaller input on a fast machine, even once earlier tests have warmed the code up. With a few
 * milliseconds, a short busy spell can push linear code past the limit. If one pass is shorter, repeat the work inside `run`. Prefer more
 * repeats to a larger `size`, as quadratic code then fails sooner, but keep `size` large enough that it still measures well over the limit.
 */
export const growth = async <T>(size: number, prepare: (size: number) => Promise<T> | T, run: (input: T) => unknown) => {
  const timed = async (inputSize: number) => {
    const input = await prepare(inputSize);

    return cpuTime(() => {
      return run(input);
    });
  };

  const smallTime = await timed(size / 4);
  let ratio = (await timed(size)) / smallTime;
  let fastestSmall = Infinity;
  let fastestLarge = Infinity;

  for (let retry = 0; retry < RETRIES && !(ratio < LINEAR_GROWTH); retry++) {
    let total = 0;

    for (let count = 0; count < 4; count++) {
      total += await timed(size / 4);
    }

    fastestSmall = Math.min(fastestSmall, total / 4);
    fastestLarge = Math.min(fastestLarge, await timed(size));
    ratio = fastestLarge / fastestSmall;
  }

  return ratio;
};
