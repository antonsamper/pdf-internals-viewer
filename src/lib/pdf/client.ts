import type { ContentDraws } from './content-draws';
import type { ParserRequest, ParserResponse, PdfDocumentInfo, StreamResult } from './types';

import { startAwakeTimer } from './awake-timer';
import { DocumentReceiver } from './document-transfer';
import { workerFailure } from './failure';
import { OPERATION_TIMEOUT_MS } from './limits';
import { sizeQueue } from './size-queue';

interface Queued {
  request: ParserRequest;
  resolve: (response: ParserResponse) => void;
  reject: (error: Error) => void;
}

/**
 * One client per document. dispose() cancels parsing by terminating its worker.
 *
 * The worker handles one message at a time, so requests are posted one at a time and each one's time limit starts when it is
 * posted. A request waiting behind a slow decode then keeps its full limit instead of timing out before the worker reaches it.
 * The first time the page is suspended doesn't count, as the worker is suspended too.
 */
export class PdfWorkerClient {
  private worker: Worker;
  private requestId = 0;
  private disposed = false;
  private queue: Queued[] = [];
  private active?: Queued & { stopTimer: () => number };
  private sizes = sizeQueue((id) => {
    return this.readStream(id, 'decoded', 'size');
  });
  constructor() {
    try {
      this.worker = new Worker(new URL('../../workers/pdf.worker.ts', import.meta.url), { type: 'module' });
    } catch (error) {
      throw new Error(workerFailure(error instanceof Error ? error.message : String(error)), { cause: error });
    }

    this.worker.addEventListener('message', (event: MessageEvent<ParserResponse>) => {
      const response = event.data;
      const active = this.active;

      if (active?.request.requestId !== response.requestId) {
        return;
      }

      active.stopTimer();
      this.active = undefined;
      if (response.type === 'error') {
        active.reject(new Error(response.error));
      } else {
        active.resolve(response);
      }

      this.postNext();
    });

    this.worker.addEventListener('error', (event) => {
      // Any error event means the worker itself failed: the parser posts the errors it catches.
      this.dispose(new Error(workerFailure(event.message)));
    });
  }
  private request(request: ParserRequest): Promise<ParserResponse> {
    if (this.disposed) {
      return Promise.reject(new Error('PDF inspection was cancelled.'));
    }

    return new Promise((resolve, reject) => {
      this.queue.push({ reject, request, resolve });
      this.postNext();
    });
  }
  private postNext() {
    const next = this.active ? undefined : this.queue.shift();

    if (!next) {
      return;
    }

    const stopTimer = startAwakeTimer(OPERATION_TIMEOUT_MS, () => {
      this.dispose(new Error('PDF operation exceeded 15 seconds. Original bytes are still available; try a smaller file.'));
    });

    this.active = { ...next, stopTimer };
    try {
      // Dedicated worker postMessage has no targetOrigin parameter.
      // oxlint-disable-next-line unicorn/require-post-message-target-origin
      this.worker.postMessage(next.request);
    } catch (error) {
      stopTimer();
      this.active = undefined;
      next.reject(error instanceof Error ? error : new Error(String(error)));
      this.postNext();
    }
  }
  async open(bytes: Uint8Array, filename: string, password?: string): Promise<PdfDocumentInfo> {
    const receiver = new DocumentReceiver();
    let response = await this.request({
      bytes,
      filename,
      password,
      requestId: ++this.requestId,
      type: 'open',
    });

    while (response.type === 'opened-batch') {
      receiver.accept(response.items);
      if (response.done) {
        return receiver.finish();
      }

      response = await this.request({
        requestId: ++this.requestId,
        type: 'open-next',
      });
    }

    throw new Error('Unexpected parser response.');
  }
  async readStream(
    objectId: string,
    mode: 'raw' | 'decoded',
    purpose: 'preview' | 'download' | 'image' | 'size' | 'check' = 'preview'
  ): Promise<StreamResult> {
    const response = await this.request({
      mode,
      objectId,
      purpose,
      requestId: ++this.requestId,
      type: 'stream',
    });

    if (response.type !== 'stream') {
      throw new Error('Unexpected parser response.');
    }

    return response.result;
  }
  /** What a page's content streams, or one form, draw. */
  async readDraws(objectIds: string[]): Promise<ContentDraws> {
    const response = await this.request({ objectIds, requestId: ++this.requestId, type: 'draws' });

    if (response.type !== 'draws') {
      throw new Error('Unexpected parser response.');
    }

    return response.result;
  }
  /** A stream's decoded size, read once per stream. `signal` cancels the read while it waits behind other size reads. */
  streamSize(objectId: string, signal?: AbortSignal): Promise<StreamResult> {
    return this.sizes(objectId, signal);
  }
  dispose(reason = new Error('PDF inspection was cancelled.')) {
    if (this.disposed) {
      return;
    }

    this.disposed = true;
    this.worker.terminate();
    if (this.active) {
      this.active.stopTimer();
      this.active.reject(reason);
      this.active = undefined;
    }

    for (const queued of this.queue.splice(0)) {
      queued.reject(reason);
    }
  }
}
