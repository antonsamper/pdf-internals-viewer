/** How long page-text search runs on the main thread before it lets the browser handle input, such as a Cancel click. */
export const SLICE_MS = 10;

/** Resolves in a new task. Browsers clamp nested `setTimeout` calls to 4 ms, so a message is used instead. */
export const nextTask = () => {
  return new Promise<void>((resolve) => {
    const channel = new MessageChannel();

    channel.port1.addEventListener(
      'message',
      () => {
        channel.port1.close();
        resolve();
      },
      { once: true }
    );

    channel.port1.start();
    channel.port2.postMessage(undefined);
  });
};

/** A pause that yields to the event loop once `SLICE_MS` have passed since the last yield, and otherwise returns at once. */
export const timeSlice = (
  now = () => {
    return performance.now();
  }
) => {
  let started = now();

  return async () => {
    if (now() - started < SLICE_MS) {
      return;
    }

    await nextTask();
    started = now();
  };
};
