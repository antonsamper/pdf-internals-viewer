import { ENGINE_LOAD_TIMEOUT_MS } from '@/lib/pdf/limits';

/** Filled in by `vite/app-files-plugin.ts`, and missing on the dev server and in unit tests. */
const FILES = (globalThis as { __APP_FILES__?: string[] }).__APP_FILES__ ?? [];

/**
 * A file of the running build that the browser couldn't load, because the connection was lost or the build is gone. Each deploy
 * replaces the previous build's files, so a page opened before one fails this way the first time it needs a lazily loaded part.
 */
export class AppFileError extends Error {
  /** Whether a deploy has removed the running build, so only a reload helps. */
  readonly gone: boolean;

  constructor(cause: unknown, gone: boolean) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    this.gone = gone;
    this.name = 'AppFileError';
  }
}

/**
 * Whether a deploy has removed the running build. Cloudflare can keep sending some of its files from a cache, and the query
 * string asks past that. The server's own errors don't count, because they can pass.
 */
export const isBuildGone = async (): Promise<boolean> => {
  try {
    const { headers, ok, status } = await fetch(`${import.meta.url}?${Date.now()}`, { method: 'HEAD', signal: AbortSignal.timeout(5000) });

    return status === 404 || (ok && !headers.get('Content-Type')?.includes('javascript'));
  } catch {
    return false;
  }
};

const download = async (file: string) => {
  const response = await fetch(import.meta.env.BASE_URL + file, { signal: AbortSignal.timeout(ENGINE_LOAD_TIMEOUT_MS) });

  if (!response.ok) {
    throw new Error(`The server returned status ${response.status} for ${file}.`);
  }

  await response.arrayBuffer();
};

/** Only finished downloads count, so a stalled one doesn't hold up the next try. */
let downloaded = false;

/**
 * Runs a dynamic import and rejects with an `AppFileError` when its file doesn't load. Browsers can remember a failed import until
 * the page reloads: WebKit when a file it imports didn't load, and Firefox before 155 always. So this downloads the files first,
 * which can always be tried again, and then imports them from the browser's cache.
 */
export const loadAppFile = async <T>(load: () => Promise<T>): Promise<T> => {
  try {
    await (downloaded || Promise.all(FILES.map(download)));
    downloaded = true;

    return await load();
  } catch (error) {
    downloaded = false;
    throw new AppFileError(error, await isBuildGone());
  }
};

/** Whether the PDFium engine failed to start, as it does when its worker or wasm file doesn't load. */
export const isEngineStartFailure = (error: unknown): boolean => {
  return error instanceof Error && 'code' in error && error.code === 'RuntimeUnavailable';
};

/** What to do when a deploy has removed part of the app. A `?sample=` document opens again after a reload; a local file is only in memory. */
export const reloadAdvice = (search: string): string => {
  const reopens = new URLSearchParams(search).has('sample')
    ? 'The sample opens again after the reload.'
    : 'You will need to open your PDF again.';

  return `PDF Internals may have been updated since this page opened. Reload the page to continue. ${reopens}`;
};

/** What to do when part of the app doesn't load. */
export const loadAdvice = (gone: boolean): string => {
  return gone ? reloadAdvice(window.location.search) : 'Your connection may be down. Check it, then try again. Your PDF stays open.';
};
