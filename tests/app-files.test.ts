import { afterEach, describe, expect, it, vi } from 'vitest';

import { AppFileError, isBuildGone, isEngineStartFailure, loadAppFile, reloadAdvice } from '../src/lib/app-files';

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

describe('isBuildGone', () => {
  const answer = (status: number, type: string) => {
    return vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { headers: { 'Content-Type': type }, status }));
  };

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    ['the script is missing', 404, 'text/html; charset=utf-8', true],
    ['a web page comes in its place', 200, 'text/html; charset=utf-8', true],
    ['the script is there', 200, 'application/javascript', false],
    ['the server has an error, which comes as a web page', 503, 'text/html', false],
  ])('when %s', async (_, status, type, gone) => {
    answer(status, type);
    await expect(isBuildGone()).resolves.toBe(gone);
  });

  it('is false when the connection is down', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Failed to fetch'));
    await expect(isBuildGone()).resolves.toBe(false);
  });

  it('asks past the caches, with an address it has not used before', async () => {
    vi.useFakeTimers({ now: 1_800_000_000_000 });
    const fetched = answer(200, 'text/javascript');

    await isBuildGone();
    vi.useRealTimers();
    expect(fetched).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/\?1800000000000$/), expect.objectContaining({ method: 'HEAD' }));
  });
});
