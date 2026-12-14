/**
 * A file of the running build that the browser couldn't load. Each deploy replaces the previous build's files, so a page
 * opened before a deploy fails this way the first time it needs a lazily loaded part.
 */
export class AppFileError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    this.name = 'AppFileError';
  }
}

/**
 * Runs a dynamic import and rejects with an `AppFileError` when its file doesn't load. `React.lazy` keeps the rejection,
 * and a file a deploy removed stays missing, so only a reload loads the part again.
 */
export const loadAppFile = <T>(load: () => Promise<T>): Promise<T> => {
  return load().catch((error: unknown) => {
    throw new AppFileError(error);
  });
};

/** Whether the PDFium engine failed to start, as it does when its worker or wasm file doesn't load. */
export const isEngineStartFailure = (error: unknown): boolean => {
  return error instanceof Error && 'code' in error && error.code === 'RuntimeUnavailable';
};

/** What to do when part of the app doesn't load. A `?sample=` document opens again after a reload; a local file is only in memory. */
export const reloadAdvice = (search: string): string => {
  const reopens = new URLSearchParams(search).has('sample')
    ? 'The sample opens again after the reload.'
    : 'You will need to open your PDF again.';

  return `PDF Internals may have been updated since this page opened. Reload the page to continue. ${reopens}`;
};
