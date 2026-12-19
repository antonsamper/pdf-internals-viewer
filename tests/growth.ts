const ROUNDS = 3;

/** Below this, work grew in line with its size. Four times the size takes about 4 times as long, or 16 times if it is quadratic. */
export const LINEAR_GROWTH = 6;

const cpuTime = async (run: () => unknown) => {
  const start = process.cpuUsage();

  await run();

  const { system, user } = process.cpuUsage(start);

  return system + user;
};

/**
 * How many times longer `run` takes for an input of `size` than for one a quarter of it. A slow machine, or mutation testing's
 * instrumentation, slows both alike, so the result needs no time limit. It counts CPU time, which leaves out waiting for a core,
 * and takes the fastest run of each size. One round is enough unless something else, such as garbage collection, slowed the larger run.
 *
 * The smaller input needs at least 5 ms of work, even once earlier tests have warmed the code up. Below that, a little unrelated work
 * in the process can push linear code past the limit. Repeat the work inside `run` if one pass is shorter.
 */
export const growth = async <T>(size: number, prepare: (size: number) => T, run: (input: T) => unknown) => {
  const small = prepare(size / 4);
  const large = prepare(size);
  let fastestSmall = Infinity;
  let fastestLarge = Infinity;

  for (let round = 0; round < ROUNDS && !(fastestLarge / fastestSmall < LINEAR_GROWTH); round++) {
    fastestSmall = Math.min(
      fastestSmall,
      await cpuTime(() => {
        return run(small);
      })
    );
    fastestLarge = Math.min(
      fastestLarge,
      await cpuTime(() => {
        return run(large);
      })
    );
  }

  return fastestLarge / fastestSmall;
};
