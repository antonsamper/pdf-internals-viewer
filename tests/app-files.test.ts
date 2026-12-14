import { describe, expect, it } from 'vitest';

import { AppFileError, isEngineStartFailure, loadAppFile, reloadAdvice } from '../src/lib/app-files';

describe('loadAppFile', () => {
  it('resolves with the module when its file loads', async () => {
    await expect(
      loadAppFile(async () => {
        return { value: 1 };
      })
    ).resolves.toEqual({ value: 1 });
  });

  it('rejects with an AppFileError that keeps the browser error', async () => {
    const failure = new TypeError('Failed to fetch dynamically imported module: /assets/pdf-preview-old.js');
    const error = await loadAppFile(() => {
      return Promise.reject(failure);
    }).catch((reason: unknown) => {
      return reason;
    });

    expect(error).toBeInstanceOf(AppFileError);
    expect(error).toMatchObject({ cause: failure, message: failure.message, name: 'AppFileError' });
  });

  it('keeps a rejection that is not an Error as the message', async () => {
    const error = await loadAppFile(() => {
      return Promise.reject('offline');
    }).catch((reason: unknown) => {
      return reason;
    });

    expect(error).toMatchObject({ cause: 'offline', message: 'offline' });
  });
});

describe('isEngineStartFailure', () => {
  it('recognises the engine error PDFium reports when it cannot start', () => {
    expect(isEngineStartFailure(Object.assign(new Error('engine failed to boot'), { code: 'RuntimeUnavailable' }))).toBe(true);
  });

  it('ignores other engine errors and values that only look like one', () => {
    expect(isEngineStartFailure(Object.assign(new Error('bad password'), { code: 'DocPasswordRequired' }))).toBe(false);
    expect(isEngineStartFailure(new Error('engine failed to boot'))).toBe(false);
    expect(isEngineStartFailure({ code: 'RuntimeUnavailable' })).toBe(false);
  });
});

describe('reloadAdvice', () => {
  it('says a sample opens again after the reload', () => {
    expect(reloadAdvice('?sample=invoice')).toBe(
      'PDF Internals may have been updated since this page opened. Reload the page to continue. The sample opens again after the reload.'
    );
  });

  it('says a local file has to be opened again', () => {
    expect(reloadAdvice('')).toBe(
      'PDF Internals may have been updated since this page opened. Reload the page to continue. You will need to open your PDF again.'
    );
  });
});
