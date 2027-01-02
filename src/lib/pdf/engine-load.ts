import type { localEngine } from '@embedpdf/engine';

import { startAwakeTimer } from './awake-timer';
import { ENGINE_LOAD_TIMEOUT_MS } from './limits';

export const ENGINE_LOAD_FAILED = 'The page text engine could not load. Check your connection and search again.';
/** When a deploy has removed its files. */
export const ENGINE_GONE = 'The page text engine could not load.';
export const ENGINE_LOAD_SLOW = `The page text engine did not load within ${ENGINE_LOAD_TIMEOUT_MS / 60_000} minutes. Check your connection and search again.`;

/** Settles with `request`, or rejects with `message` after `ms` and calls `onTimeout`. The first time the page is suspended doesn't count. */
export const withTimeout = async <T>(request: PromiseLike<T>, ms: number, message: string, onTimeout: () => void): Promise<T> => {
  let stopTimer: (() => number) | undefined;

  try {
    return await Promise.race([
      Promise.resolve(request),
      new Promise<never>((_, reject) => {
        stopTimer = startAwakeTimer(ms, () => {
          // First, because `onTimeout` can make `request` reject too.
          reject(new Error(message));
          onTimeout();
        });
      }),
    ]);
  } finally {
    stopTimer?.();
  }
};

/** A blank one-page PDF with a valid cross-reference table. */
const blankPdf = () => {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 1 1] >>',
  ];
  let text = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => {
    const offset = text.length;

    text += `${index + 1} 0 obj\n${object}\nendobj\n`;

    return offset;
  });
  const xref = text.length;

  text += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets
    .map((offset) => {
      return `${String(offset).padStart(10, '0')} 00000 n \n`;
    })
    .join('')}`;
  text += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;

  return new TextEncoder().encode(text);
};

/**
 * Settles once the engine has downloaded and started, so a time limit set after it covers only the user's file. The engine starts
 * on its first request, so this opens a blank PDF.
 */
export const startEngine = async (engine: Pick<ReturnType<typeof localEngine>, 'open'>) => {
  const blank = await engine.open({ bytes: blankPdf().buffer, kind: 'bytes' });

  await blank.close();
};
