import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';

import type { PdfIssue } from '@/lib/pdf/issues';
import type { ExtractStream, PdfDocumentInfo } from '@/lib/pdf/types';
import type { SitePath } from '@/lib/site-content';

import { PdfWorkerClient } from '@/lib/pdf/client';
import { diagnosticIssue, documentIssues } from '@/lib/pdf/issues';
import { MAX_INPUT_BYTES } from '@/lib/pdf/limits';
import { preparePassword } from '@/lib/pdf/prepared-password';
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
  const sampleDownload = useRef<AbortController | null>(null);
  /** The request that opens a sample, from its download until it is parsed. */
  const sampleRequestId = useRef<number | null>(null);
  const [bytes, setBytes] = useState(EMPTY);
  const [filename, setFilename] = useState('');
  const [document, setDocument] = useState<PdfDocumentInfo | null>(null);
  const [observedIssues, setObservedIssues] = useState<PdfIssue[]>([]);
  const [busy, setBusy] = useState(false);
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
      const issue = diagnosticIssue(problem, id);

      if (result.error && issue.severity === 'warning') {
        issue.title = 'Stream could not be read';
        issue.explanation =
          'The viewer could not read this stream. Inspect its dictionary and original bytes; a decoding failure alone does not establish a PDF defect.';
      }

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

  const openFile = async (file: File, sampleId?: string) => {
    goHome();
    closeAll();
    replaceSampleParam(sampleId);
    const token = requestId.current;

    if (sampleId) {
      sampleRequestId.current = token;
    }

    if (file.size > MAX_INPUT_BYTES) {
      setError('This file exceeds the current 64 MiB limit. Choose a smaller PDF.');

      return;
    }

    if (!file.size) {
      setError('This file is empty. Choose a PDF with content.');

      return;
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

  const open = (file: File) => {
    countOpening();

    return openFile(file);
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

    countOpening();
    closeAll();
    // Name the sample while it downloads, and after a failed download, so a reload tries it again.
    replaceSampleParam(id);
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

  useSampleNavigation({ cancelSample, empty: !bytes.length && !busy && !error, path });

  return {
    busy,
    bytes,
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
    readStream,
    sample,
    unlock,
    unlockError,
    unlocking,
  };
};
