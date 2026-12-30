import { afterEach, expect, it, vi } from 'vitest';

import type { ParserRequest, ParserResponse } from '../src/lib/pdf/types';

// @ts-expect-error shared JavaScript fixture generator
import { minimalPdf } from '../scripts/fixtures/pdf-fixtures.mjs';
import { PdfWorkerClient } from '../src/lib/pdf/client';
import { DocumentTransfer } from '../src/lib/pdf/document-transfer';
import { WORKER_FAILED, inspectionFailure } from '../src/lib/pdf/failure';
import { PdfInspector } from '../src/lib/pdf/inspector';
import { OPERATION_TIMEOUT_MS } from '../src/lib/pdf/limits';
import { suspend } from './suspend';

class ControlledWorker {
  static instance: ControlledWorker;
  private listeners = {
    error: [] as ((event: ErrorEvent) => void)[],
    message: [] as ((event: MessageEvent<ParserResponse>) => void)[],
  };
  requests: ParserRequest[] = [];
  terminated = false;
  constructor() {
    ControlledWorker.instance = this;
  }
  addEventListener(type: 'error', listener: (event: ErrorEvent) => void): void;
  addEventListener(type: 'message', listener: (event: MessageEvent<ParserResponse>) => void): void;
  addEventListener(type: 'error' | 'message', listener: (event: never) => void) {
    (this.listeners[type] as ((event: never) => void)[]).push(listener);
  }
  postMessage(request: ParserRequest) {
    this.requests.push(request);
  }
  terminate() {
    this.terminated = true;
  }
  fail(event: Partial<ErrorEvent>) {
    for (const listener of this.listeners.error) {
      listener(event as ErrorEvent);
    }
  }
  respond(response: ParserResponse) {
    for (const listener of this.listeners.message) {
      listener({
        data: structuredClone(response),
      } as MessageEvent<ParserResponse>);
    }
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('pulls the next batch only after receiving the previous one and publishes a complete document', async () => {
  vi.stubGlobal('Worker', ControlledWorker);
  const document = await new PdfInspector().open(minimalPdf().bytes);

  // Enough records to require acknowledgements, independent of string size.
  document.objects = Array.from({ length: 300 }, (_, i) => {
    return {
      ...document.objects[0],
      id: `${i + 1} 0`,
      objectNumber: i + 1,
    };
  });

  const sender = new DocumentTransfer(document);
  const client = new PdfWorkerClient();
  const opening = client.open(minimalPdf().bytes, 'test.pdf');
  const worker = ControlledWorker.instance;
  let done = false;
  let received = 0;

  while (!done) {
    expect(worker.requests).toHaveLength(received + 1);
    const request = worker.requests[received];

    expect(request.type).toBe(received ? 'open-next' : 'open');
    const batch = sender.next();

    worker.respond({
      requestId: request.requestId,
      type: 'opened-batch',
      ...batch,
    });
    received++;
    done = batch.done;
    await Promise.resolve();
  }

  expect((await opening).objects).toEqual(document.objects);
  client.dispose();
});

it('cancels between batches without requesting more data or publishing a partial graph', async () => {
  vi.stubGlobal('Worker', ControlledWorker);
  const client = new PdfWorkerClient();
  const opening = client.open(new Uint8Array([1]), 'old.pdf');
  const rejected = expect(opening).rejects.toThrow('cancelled');
  const worker = ControlledWorker.instance;

  worker.respond({
    done: false,
    items: [],
    requestId: worker.requests[0].requestId,
    type: 'opened-batch',
  });
  client.dispose();
  await rejected;
  expect(worker.terminated).toBe(true);
  expect(worker.requests).toHaveLength(1);
});

it('rejects errors during a subsequent batch', async () => {
  vi.stubGlobal('Worker', ControlledWorker);
  const client = new PdfWorkerClient();
  const opening = client.open(new Uint8Array([1]), 'broken.pdf');
  const rejected = expect(opening).rejects.toThrow('Transfer failed');
  const worker = ControlledWorker.instance;

  worker.respond({
    done: false,
    items: [],
    requestId: worker.requests[0].requestId,
    type: 'opened-batch',
  });
  await Promise.resolve();
  worker.respond({
    error: 'Transfer failed',
    requestId: worker.requests[1].requestId,
    type: 'error',
  });
  await rejected;
  client.dispose();
});

it('terminates the worker when an acknowledgement receives no response', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('Worker', ControlledWorker);
  const client = new PdfWorkerClient();
  const opening = client.open(new Uint8Array([1]), 'stalled.pdf');
  const rejected = expect(opening).rejects.toThrow('exceeded 15 seconds');
  const worker = ControlledWorker.instance;

  worker.respond({
    done: false,
    items: [],
    requestId: worker.requests[0].requestId,
    type: 'opened-batch',
  });
  await Promise.resolve();
  expect(worker.requests).toHaveLength(2);
  await vi.advanceTimersByTimeAsync(OPERATION_TIMEOUT_MS);
  await rejected;
  expect(worker.terminated).toBe(true);
});

const ENGINE_UNAVAILABLE = 'PDF inspection engine unavailable';

// Browsers fire a bare error event when a module worker fails to fetch, parse or link, and an
// ErrorEvent with the exception's text when its top-level code throws. WebKit reports a missing
// export as an ErrorEvent too.
it.each([
  ['a bare error event', {}, WORKER_FAILED],
  ['an uncaught top-level error', { message: 'Uncaught Error: boom' }, 'Uncaught Error: boom'],
  [
    "WebKit's missing-export error",
    { message: "SyntaxError: Importing binding name 'Boolean' is not found." },
    "Importing binding name 'Boolean'",
  ],
])('reports %s from the worker as an unavailable engine', async (_, event, detail) => {
  vi.stubGlobal('Worker', ControlledWorker);
  const client = new PdfWorkerClient();
  const opening = client.open(new Uint8Array([1]), 'test.pdf');

  ControlledWorker.instance.fail(event);
  const message = await opening.then(
    () => {
      return '';
    },
    (error: Error) => {
      return error.message;
    }
  );

  expect(message).toContain(detail);
  expect(inspectionFailure(message).title).toBe(ENGINE_UNAVAILABLE);
  expect(ControlledWorker.instance.terminated).toBe(true);
});

it('reports a worker the browser refuses to construct as an unavailable engine', () => {
  vi.stubGlobal(
    'Worker',
    vi.fn(function refuse() {
      throw new DOMException("Failed to construct 'Worker': Script cannot be accessed from origin 'null'.", 'SecurityError');
    })
  );

  let message = '';

  try {
    const client = new PdfWorkerClient();

    client.dispose();
  } catch (error) {
    message = (error as Error).message;
  }

  expect(message).toContain("Failed to construct 'Worker'");
  expect(inspectionFailure(message).title).toBe(ENGINE_UNAVAILABLE);
});

it('keeps a parser error that mentions a worker or module as a PDF error', async () => {
  vi.stubGlobal('Worker', ControlledWorker);
  const client = new PdfWorkerClient();
  const opening = client.open(new Uint8Array([1]), 'test.pdf');
  const worker = ControlledWorker.instance;

  worker.respond({ error: 'Page tree: Expected modules in /Kids.', requestId: worker.requests[0].requestId, type: 'error' });
  const message = await opening.then(
    () => {
      return '';
    },
    (error: Error) => {
      return error.message;
    }
  );

  expect(message).toBe('Page tree: Expected modules in /Kids.');
  expect(inspectionFailure(message).title).toBe('PDF structure could not be read');
  client.dispose();
});

it('posts one size request per stream, one at a time, and never posts one cancelled while it waits', async () => {
  vi.stubGlobal('Worker', ControlledWorker);
  const client = new PdfWorkerClient();
  const worker = ControlledWorker.instance;
  const unmounted = new AbortController();
  const result = (objectId: string, byteLength: number) => {
    return { byteLength, bytes: new Uint8Array(), mode: 'decoded' as const, objectId, text: '', truncated: false };
  };

  const first = client.streamSize('5 0');
  const again = client.streamSize('5 0');
  const cancelled = client.streamSize('6 0', unmounted.signal);

  unmounted.abort();
  await expect(cancelled).rejects.toBe(unmounted.signal.reason);
  expect(worker.requests).toEqual([{ mode: 'decoded', objectId: '5 0', purpose: 'size', requestId: 1, type: 'stream' }]);
  worker.respond({ requestId: 1, result: result('5 0', 12), type: 'stream' });
  await expect(Promise.all([first, again])).resolves.toEqual([result('5 0', 12), result('5 0', 12)]);
  await expect(client.streamSize('5 0')).resolves.toEqual(result('5 0', 12));
  expect(worker.requests).toHaveLength(1);
  client.dispose();
});

const requestIds = (worker: ControlledWorker) => {
  return worker.requests.map(({ requestId }) => {
    return requestId;
  });
};

const streamResult = (objectId: string) => {
  return { byteLength: 1, bytes: new Uint8Array(), mode: 'decoded' as const, objectId, text: '', truncated: false };
};

it('posts a read queued behind a slow one only when the worker is free, and gives it its own time limit', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('Worker', ControlledWorker);
  const client = new PdfWorkerClient();
  const worker = ControlledWorker.instance;
  const download = client.readStream('5 0', 'decoded', 'download');
  const size = client.streamSize('6 0');

  expect(requestIds(worker)).toEqual([1]);
  await vi.advanceTimersByTimeAsync(12_000);
  worker.respond({ requestId: 1, result: streamResult('5 0'), type: 'stream' });
  await expect(download).resolves.toEqual(streamResult('5 0'));
  expect(worker.requests).toEqual([
    { mode: 'decoded', objectId: '5 0', purpose: 'download', requestId: 1, type: 'stream' },
    { mode: 'decoded', objectId: '6 0', purpose: 'size', requestId: 2, type: 'stream' },
  ]);

  await vi.advanceTimersByTimeAsync(OPERATION_TIMEOUT_MS - 1);
  expect(worker.terminated).toBe(false);
  worker.respond({ requestId: 2, result: streamResult('6 0'), type: 'stream' });
  await expect(size).resolves.toEqual(streamResult('6 0'));
  client.dispose();
});

it('posts the next read after an error response', async () => {
  vi.stubGlobal('Worker', ControlledWorker);
  const client = new PdfWorkerClient();
  const worker = ControlledWorker.instance;
  const failed = client.readStream('5 0', 'decoded');
  const next = client.readStream('6 0', 'raw');

  worker.respond({ error: 'Bad stream', requestId: 1, type: 'error' });
  await expect(failed).rejects.toThrow('Bad stream');
  expect(requestIds(worker)).toEqual([1, 2]);
  worker.respond({ requestId: 2, result: streamResult('6 0'), type: 'stream' });
  await expect(next).resolves.toEqual(streamResult('6 0'));
  client.dispose();
});

it('still stops a read that runs past its own time limit and fails the reads waiting behind it', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('Worker', ControlledWorker);
  const client = new PdfWorkerClient();
  const worker = ControlledWorker.instance;
  const stalled = expect(client.readStream('5 0', 'decoded', 'download')).rejects.toThrow('exceeded 15 seconds');
  const waiting = expect(client.readStream('6 0', 'decoded')).rejects.toThrow('exceeded 15 seconds');

  await vi.advanceTimersByTimeAsync(OPERATION_TIMEOUT_MS - 1);
  expect(worker.terminated).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  await Promise.all([stalled, waiting]);
  expect(worker.terminated).toBe(true);
  expect(worker.requests).toHaveLength(1);
});

it('does not count the time the page was suspended, for that request or the next', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('Worker', ControlledWorker);
  const client = new PdfWorkerClient();
  const worker = ControlledWorker.instance;
  const first = client.readStream('5 0', 'decoded');
  const stalled = expect(client.readStream('6 0', 'decoded')).rejects.toThrow('exceeded 15 seconds');

  await vi.advanceTimersByTimeAsync(3000);
  await suspend(600_000);
  expect(worker.terminated).toBe(false);
  await vi.advanceTimersByTimeAsync(5000);
  worker.respond({ requestId: 1, result: streamResult('5 0'), type: 'stream' });
  await expect(first).resolves.toEqual(streamResult('5 0'));

  await vi.advanceTimersByTimeAsync(OPERATION_TIMEOUT_MS - 1);
  expect(worker.terminated).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  await stalled;
  expect(worker.terminated).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});

it.each(['answers', 'closes'])(
  'keeps to what happened first when a document %s just before its time limit stops the worker',
  async (what) => {
    vi.useFakeTimers();
    vi.stubGlobal('Worker', ControlledWorker);
    const client = new PdfWorkerClient();
    const worker = ControlledWorker.instance;
    const settled = client.readStream('5 0', 'decoded').catch((error: Error) => {
      return error.message;
    });

    // The last step has run, but not the task after it.
    vi.advanceTimersByTime(OPERATION_TIMEOUT_MS);

    if (what === 'answers') {
      worker.respond({ requestId: 1, result: streamResult('5 0'), type: 'stream' });
    } else {
      client.dispose();
    }

    await vi.advanceTimersByTimeAsync(1000);
    expect(await settled).toEqual(what === 'answers' ? streamResult('5 0') : 'PDF inspection was cancelled.');
    expect(worker.terminated).toBe(what === 'closes');
    client.dispose();
  }
);

it('leaves no timer behind when a document closes after the page was suspended', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('Worker', ControlledWorker);
  const client = new PdfWorkerClient();
  const cancelled = expect(client.readStream('5 0', 'decoded')).rejects.toThrow('cancelled');

  await suspend(600_000);
  client.dispose();
  await cancelled;
  expect(vi.getTimerCount()).toBe(0);
});

it('rejects reads that were never posted when the document closes', async () => {
  vi.stubGlobal('Worker', ControlledWorker);
  const client = new PdfWorkerClient();
  const worker = ControlledWorker.instance;
  const posted = expect(client.readStream('5 0', 'decoded')).rejects.toThrow('cancelled');
  const waiting = expect(client.readStream('6 0', 'decoded')).rejects.toThrow('cancelled');

  client.dispose();
  await Promise.all([posted, waiting]);
  expect(worker.requests).toHaveLength(1);
  worker.respond({ requestId: 1, result: streamResult('5 0'), type: 'stream' });
  expect(worker.requests).toHaveLength(1);
});

it('rejects a request the worker cannot receive and posts the next one', async () => {
  vi.stubGlobal('Worker', ControlledWorker);
  const client = new PdfWorkerClient();
  const worker = ControlledWorker.instance;
  const post = vi.spyOn(worker, 'postMessage').mockImplementationOnce(() => {
    throw new DOMException('could not be cloned', 'DataCloneError');
  });

  await expect(client.readStream('5 0', 'decoded')).rejects.toThrow('could not be cloned');
  const next = client.readStream('6 0', 'decoded');

  expect(post).toHaveBeenCalledTimes(2);
  expect(requestIds(worker)).toEqual([2]);
  worker.respond({ requestId: 2, result: streamResult('6 0'), type: 'stream' });
  await expect(next).resolves.toEqual(streamResult('6 0'));
  client.dispose();
});
