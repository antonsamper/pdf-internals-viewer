import type { localEngine } from '@embedpdf/engine';

import { startEngine, withTimeout } from './engine-load';
import { PREVIEW_OPEN_TIMEOUT_MS } from './limits';

const PREVIEW_OPEN_SLOW = `PDFium didn’t finish opening this PDF within ${PREVIEW_OPEN_TIMEOUT_MS / 1000} seconds, so the preview stopped.`;

/** Opens the PDF for the preview, and destroys the engine if PDFium takes too long. Loading the engine doesn't count towards the limit. */
export const openPreview = async (
  engine: Pick<ReturnType<typeof localEngine>, 'destroy' | 'open'>,
  bytes: Uint8Array,
  password: string | undefined
) => {
  await startEngine(engine);

  // Always copy: an engine may transfer its input to its worker. The hex
  // inspector must retain its own original, non-detached byte buffer.
  return withTimeout(
    engine.open({ bytes: bytes.slice().buffer, kind: 'bytes' }, { password }),
    PREVIEW_OPEN_TIMEOUT_MS,
    PREVIEW_OPEN_SLOW,
    () => {
      // This terminates the worker, which can't answer while PDFium is stuck.
      void engine.destroy().catch(() => {
        return undefined;
      });
    }
  );
};
