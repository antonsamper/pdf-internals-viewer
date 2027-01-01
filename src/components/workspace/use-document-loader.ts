import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';

import type { PdfIssue } from '@/lib/pdf/issues';
import type { ExtractStream, PdfDocumentInfo } from '@/lib/pdf/types';
import type { SitePath } from '@/lib/site-content';

import { fileSize } from '@/lib/file-size';
import { PdfWorkerClient } from '@/lib/pdf/client';
import { visibleStoredName } from '@/lib/pdf/downloads';
import { BASE64_PDF, NOT_A_PDF } from '@/lib/pdf/failure';
import { documentIssues, streamIssue } from '@/lib/pdf/issues';
import { MAX_INPUT_BYTES } from '@/lib/pdf/limits';
import { preparePassword } from '@/lib/pdf/prepared-password';
import { isBase64Pdf } from '@/lib/pdf/saved-as-text';
import { findHeader } from '@/lib/pdf/start-xref';
import { ALL_SAMPLES } from '@/lib/site-content';
import { replaceSampleParam } from '@/lib/site-route';

import { EMPTY } from './types';
import { useSampleNavigation } from './use-sample-navigation';

interface LoaderDeps {
  /** Reset every other part of the workspace; the loader resets its own state itself. */
  closeAll: () => void;
  goHome: () => void;
  loadBookmarks: (original: Uint8Array<ArrayBuffer>, isCurrent: () => boolean) => Promise<boolean>;
  path: SitePath;
  setNotice: (notice: string | null) => void;
}

// PDFium doesn't apply SASLprep or compose accents, so the preview and page text search get the form of the password that
// unlocked the file.
const unlockingPassword = (document: PdfDocumentInfo, password: string) => {
  return document.preparedPassword ? (preparePassword(password, document.preparedPassword) ?? password) : password;
};

const LIMIT = `${MAX_INPUT_BYTES / 1024 / 1024} MiB`;

/** Why the size alone rules a file out, if it does. On a phone, the two lines the toolbar has for a message hold about 80 letters. */
const sizeProblem = ({ size }: File) => {
  if (size > MAX_INPUT_BYTES) {
    const isJustOver = fileSize(size) === fileSize(MAX_INPUT_BYTES);
    const reason = isJustOver ? `This file is just over the ${LIMIT} limit.` : `This file is ${fileSize(size)}, and the limit is ${LIMIT}.`;

    return `${reason} Export a few pages and open those.`;
  }

  return size ? undefined : 'That file is empty. Choose a PDF with content.';
};

/** Covers every place `findHeader` looks. */
const HEADER_READ_BYTES = 2048;

const readBytes = async (file: Blob) => {
  return new Uint8Array(await file.arrayBuffer());
};

/** Words and cross-reference rows that other files rarely have, so a piece from the middle of a PDF still counts as one. */
const STRUCTURE = /endobj|endstream|startxref|trailer[\0\s]*<<|\d{10} \d{5} [fn]\b/;
const SEARCH_BYTES = 1024 * 1024;
/** Longer than any of those, for one that two parts of the search share. */
const SEARCH_OVERLAP = 64;

const hasStructure = (bytes: Uint8Array) => {
  const decoder = new TextDecoder('latin1');

  for (let at = 0; at < bytes.length; at += SEARCH_BYTES) {
    if (STRUCTURE.test(decoder.decode(bytes.subarray(at, at + SEARCH_BYTES + SEARCH_OVERLAP)))) {
      return true;
    }
  }

  return false;
};

/** The name is cut off first when the toolbar has no room, so it comes last. The invisible marks keep its direction to itself. */
const withName = (reason: string, name: string) => {
  return name.trim() ? `${reason}: “\u2068${visibleStoredName(name)}\u2069”` : `${reason}.`;
};

/** Whether the parser finds nothing of a PDF in these bytes. */
const isNotPdf = async (bytes: Uint8Array, name: string, signal: AbortSignal) => {
  let client: PdfWorkerClient | undefined;

  signal.addEventListener('abort', () => {
    client?.dispose();
  });

  try {
    client = new PdfWorkerClient();
    await client.open(bytes, name);

    return false;
  } catch (reason) {
    return reason instanceof Error && reason.message.startsWith(NOT_A_PDF);
  } finally {
    client?.dispose();
  }
};

/**
 * Why a file can't take the open one's place, if it can't. Reading fails for a folder or a file that has moved. A file with a header
 * has some of a PDF in it, so the rest of it isn't read here, which would hold two PDFs in memory.
 */
const contentProblem = async (file: File, signal: AbortSignal, openIsPdf: boolean) => {
  let bytes: Uint8Array;

  try {
    const start = await readBytes(file.slice(0, HEADER_READ_BYTES));

    if (!openIsPdf || findHeader(start) !== -1) {
      return undefined;
    }

    if (isBase64Pdf(start)) {
      return withName('That PDF is encoded as base64. Decode it first, then open it', file.name);
    }

    bytes = await readBytes(file);
  } catch {
    return "That file can't be read. Choose another PDF.";
  }

  return !signal.aborted && !hasStructure(bytes) && (await isNotPdf(bytes, file.name, signal))
    ? withName('That file doesn’t look like a PDF, so it wasn’t opened', file.name)
    : undefined;
};

// The browser's own text for a dropped connection differs between browsers and doesn't say what to do next.
const downloadSample = async (file: string, signal: AbortSignal) => {
  try {
    const response = await fetch(`${import.meta.env.BASE_URL}samples/${file}`, { signal });

    if (!response.ok) {
      throw new Error(`The server returned status ${response.status}.`);
    }

    return await response.arrayBuffer();
  } catch (cause) {
    throw new Error('The sample could not be loaded. Try opening a local PDF.', { cause });
  }
};

/** Opening, unlocking and reading from one PDF through a parser worker. */
export const useDocumentLoader = ({ closeAll, goHome, loadBookmarks, path, setNotice }: LoaderDeps) => {
  const client = useRef<PdfWorkerClient | null>(null);
  const requestId = useRef(0);
  /** Ends the check of the file chosen last, so a slow one can't replace a newer file. */
  const check = useRef<AbortController | null>(null);
  const sampleDownload = useRef<AbortController | null>(null);
  /** The request that opens a sample, from its download until it is parsed. */
  const sampleRequestId = useRef<number | null>(null);
  const [bytes, setBytes] = useState(EMPTY);
  const [filename, setFilename] = useState('');
  const [localFile, setLocalFile] = useState(false);
  const [document, setDocument] = useState<PdfDocumentInfo | null>(null);
  const [observedIssues, setObservedIssues] = useState<PdfIssue[]>([]);
  const [busy, setBusy] = useState(false);
  /** The next file is being checked, and the open PDF stays usable until it passes. */
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Counts the files the reader has opened. It tells one opening from the next when both show the same message. */
  const [opening, countOpening] = useReducer((count: number) => {
    return count + 1;
  }, 0);
  const [inspectionError, setInspectionError] = useState<string | null>(null);
  const [unlocking, setUnlocking] = useState(false);
  const [unlockError, setUnlockError] = useState<string | null>(null);
  const [previewPassword, setPreviewPassword] = useState<string | undefined>();
  const issues = useMemo(() => {
    return [...(document ? documentIssues(document) : []), ...observedIssues];
  }, [document, observedIssues]);
  const issueSeverity: 'error' | 'warning' | undefined = issues.some((issue) => {
    return issue.severity === 'error';
  })
    ? 'error'
    : issues.some((issue) => {
          return issue.severity === 'warning';
        })
      ? 'warning'
      : undefined;

  useEffect(() => {
    return () => {
      check.current?.abort();
      sampleDownload.current?.abort();
      client.current?.dispose();
    };
  }, []);

  const closeDocument = useCallback(() => {
    requestId.current++;
    sampleDownload.current?.abort();
    client.current?.dispose();
    client.current = null;
    setBytes(EMPTY);
    setFilename('');
    setUnlocking(false);
    setUnlockError(null);
    setPreviewPassword(undefined);
    setDocument(null);
    setObservedIssues([]);
    setBusy(false);
    setError(null);
    setInspectionError(null);
  }, []);

  const readStream = useCallback(async (id: string, mode: 'raw' | 'decoded', purpose?: 'check') => {
    if (!client.current) {
      return Promise.reject(new Error('Open a PDF before reading a stream.'));
    }

    const activeClient = client.current;
    const result = await activeClient.readStream(id, mode, purpose);

    // A check goes through streams nobody opened, so only the damaged ones are worth an issue.
    const problem =
      purpose === 'check' && !result.incomplete ? undefined : (result.error ?? (result.incomplete ? result.warning : undefined));

    if (problem && activeClient === client.current) {
      const issue = streamIssue(problem, id, Boolean(result.error));

      setObservedIssues((current) => {
        return current.some((item) => {
          return item.id === issue.id;
        })
          ? current
          : [...current, issue];
      });
    }

    return result;
  }, []);
  const extractStream = useCallback<ExtractStream>((id, purpose = 'download', signal) => {
    if (!client.current) {
      return Promise.reject(new Error('Open a PDF before downloading a file.'));
    }

    return purpose === 'size' ? client.current.streamSize(id, signal) : client.current.readStream(id, 'decoded', purpose);
  }, []);
  const extractImage = useCallback((id: string) => {
    if (!client.current) {
      return Promise.reject(new Error('Open a PDF before downloading an image.'));
    }

    return client.current.readStream(id, 'decoded', 'image');
  }, []);

  const readDraws = useCallback((ids: string[]) => {
    return client.current?.readDraws(ids) ?? Promise.reject(new Error('Open a PDF before reading its pages.'));
  }, []);

  /** Names the open sample in the address, or removes the name for a local file. */
  const nameSample = (id?: string) => {
    setLocalFile(!id);
    replaceSampleParam(id);
  };

  const openFile = async (file: File, sampleId?: string) => {
    closeAll();
    nameSample(sampleId);
    const token = requestId.current;

    if (sampleId) {
      sampleRequestId.current = token;
    }

    setBusy(true);
    setFilename(file.name);
    try {
      const original = new Uint8Array(await file.arrayBuffer());

      if (token !== requestId.current) {
        return;
      }

      setBytes(original);
      if (
        !(await loadBookmarks(original, () => {
          return token === requestId.current;
        }))
      ) {
        return;
      }

      const worker = new PdfWorkerClient();

      client.current = worker;
      const parsed = await worker.open(original, file.name);

      if (token !== requestId.current) {
        return;
      }

      setDocument(parsed);
      setBusy(false);
    } catch (reason) {
      if (token !== requestId.current) {
        return;
      }

      const message = reason instanceof Error ? reason.message : 'Could not inspect this file. Choose another PDF.';

      setError(message);
      setInspectionError(message);
      setBusy(false);
    }
  };

  const cancelCheck = () => {
    check.current?.abort();
    setChecking(false);
  };

  /** Opens a local file. The open PDF closes only once the file's size is allowed, it can be read and it has some of a PDF in it. */
  const open = async (file: File) => {
    cancelCheck();
    const { signal } = (check.current = new AbortController());
    const problem = sizeProblem(file);

    countOpening();
    setError(problem ?? null);

    if (problem) {
      return;
    }

    // Public pages have no toolbar to show that a file is opening.
    goHome();

    if (bytes.length) {
      setChecking(true);
      const reason = await contentProblem(
        file,
        signal,
        !(inspectionError?.startsWith(NOT_A_PDF) || inspectionError?.startsWith(BASE64_PDF))
      );

      if (signal.aborted) {
        return;
      }

      setChecking(false);

      if (reason) {
        setError(reason);

        return;
      }
    }

    await openFile(file);
  };

  /** Gives whether the password unlocked the PDF. */
  const unlock = async (password: string) => {
    if (unlocking) {
      return false;
    }

    const token = ++requestId.current;

    setUnlocking(true);
    setUnlockError(null);
    client.current?.dispose();
    const worker = new PdfWorkerClient();

    client.current = worker;
    try {
      const parsed = await worker.open(bytes, filename, password);

      if (token !== requestId.current) {
        return false;
      }

      setDocument(parsed);
      if (parsed.locked) {
        setUnlockError(parsed.encryptionError ?? 'That password did not unlock this PDF. Try again.');
      } else {
        setPreviewPassword(unlockingPassword(parsed, password));
        setNotice('PDF unlocked. Structure inspection is available.');
      }

      return !parsed.locked;
    } catch (reason) {
      if (token !== requestId.current) {
        return false;
      }

      setUnlockError(reason instanceof Error ? reason.message : 'Could not unlock this PDF.');

      return false;
    } finally {
      if (token === requestId.current) {
        setUnlocking(false);
      }
    }
  };

  const sample = async (file: string) => {
    const id = ALL_SAMPLES.find((item) => {
      return item.file === file;
    })?.id;

    cancelCheck();
    countOpening();
    closeAll();
    // Name the sample while it downloads, and after a failed download, so a reload tries it again.
    nameSample(id);
    const token = requestId.current;
    const download = new AbortController();

    sampleDownload.current = download;
    sampleRequestId.current = token;
    setBusy(true);
    try {
      const data = await downloadSample(file, download.signal);

      if (token !== requestId.current) {
        return;
      }

      await openFile(new File([data], file, { type: 'application/pdf' }), id);
    } catch (reason) {
      if (token === requestId.current) {
        setError(reason instanceof Error ? reason.message : 'Could not open sample.');
      }
    } finally {
      if (token === requestId.current) {
        // oxlint-disable-next-line react-doctor/no-loading-flag-reset-outside-finally -- only the request that is still current may clear the flag; a newer open owns it otherwise.
        setBusy(false);
      }
    }
  };

  /** Cancels a sample that is still opening. A local file and an open document are left alone. */
  const cancelSample = () => {
    if (busy && sampleRequestId.current === requestId.current) {
      closeAll();
    }
  };

  const dismissError = () => {
    setError(null);
  };

  useSampleNavigation({ cancelSample, noSample: localFile || (!bytes.length && !busy && !error), path });

  return {
    busy,
    bytes,
    cancelCheck,
    checking,
    closeDocument,
    dismissError,
    document,
    error,
    extractImage,
    extractStream,
    filename,
    inspectionError,
    issueSeverity,
    issues,
    open,
    opening,
    previewPassword,
    readDraws,
    readStream,
    sample,
    unlock,
    unlockError,
    unlocking,
  };
};
