import type { StreamResult } from './types';

interface Waiter {
  start: (result: Promise<StreamResult>) => void;
}

/**
 * Decoded-size reads for one document, sent one at a time. A read handed to the client can't be withdrawn: it waits for the
 * worker and then runs to the end. So a request still waiting here is the only kind that can be cancelled: it is dropped once
 * every caller waiting for it has aborted. Holding later reads here also keeps at most one size read ahead of a preview or
 * download in the client's queue. Each stream is read once, and later callers share that result, including an error.
 */
export const sizeQueue = (read: (id: string) => Promise<StreamResult>) => {
  const started = new Map<string, Promise<StreamResult>>();
  const waiting = new Map<string, Set<Waiter>>();
  let busy = false;

  const next = () => {
    const first = waiting.entries().next();

    if (busy || first.done) {
      return;
    }

    const [id, waiters] = first.value;
    const result = read(id);

    waiting.delete(id);
    started.set(id, result);
    busy = true;

    // A rejection means the read itself failed, for example because the worker stopped, so a later caller may try again.
    result
      .catch(() => {
        if (started.get(id) === result) {
          started.delete(id);
        }
      })
      .finally(() => {
        busy = false;
        next();
      });

    for (const waiter of waiters) {
      waiter.start(result);
    }
  };

  return (id: string, signal?: AbortSignal): Promise<StreamResult> => {
    const result = started.get(id);

    if (result) {
      return result;
    }

    if (signal?.aborted) {
      return Promise.reject(signal.reason);
    }

    return new Promise((resolve, reject) => {
      const waiters = waiting.get(id) ?? new Set<Waiter>();
      const abort = () => {
        waiters.delete(waiter);
        if (!waiters.size && waiting.get(id) === waiters) {
          waiting.delete(id);
        }

        reject(signal?.reason);
      };

      const waiter: Waiter = {
        start: (read) => {
          signal?.removeEventListener('abort', abort);
          read.then(resolve, reject);
        },
      };

      waiters.add(waiter);
      waiting.set(id, waiters);
      signal?.addEventListener('abort', abort, { once: true });
      next();
    });
  };
};
