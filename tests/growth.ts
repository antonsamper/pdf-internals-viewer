const ROUNDS = 3;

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
 * instrumentation, slows both alike, so the result needs no time limit. It counts CPU time, which leaves out waiting for a core,
 * and takes the fastest run of each size. One round is enough unless something else, such as garbage collection, slowed the larger run.
 *
 * Only the thread that calls `run` counts. V8 collects garbage and compiles on helper threads too, and their share of the time doesn't
 * follow the input size. Work that `run` hands to another thread, such as `crypto.subtle`, isn't measured.
 *
 * Each run gets an input from its own call of `prepare`, which isn't timed. When `prepare` makes a new input, work done only the first
 * time an input is used counts in every round.
 *
 * The smaller input needs at least 5 ms of work, even once earlier tests have warmed the code up. Below that, a little unrelated work
 * in the process can push linear code past the limit. Repeat the work inside `run` if one pass is shorter.
 */
export const growth = async <T>(size: number, prepare: (size: number) => Promise<T> | T, run: (input: T) => unknown) => {
  const timed = async (inputSize: number) => {
    const input = await prepare(inputSize);

    return cpuTime(() => {
      return run(input);
    });
  };

  let fastestSmall = Infinity;
  let fastestLarge = Infinity;

  for (let round = 0; round < ROUNDS && !(fastestLarge / fastestSmall < LINEAR_GROWTH); round++) {
    fastestSmall = Math.min(fastestSmall, await timed(size / 4));
    fastestLarge = Math.min(fastestLarge, await timed(size));
  }

  return fastestLarge / fastestSmall;
};
