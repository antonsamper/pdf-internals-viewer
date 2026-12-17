/** The client's message when its parser worker fails without a message of its own. */
export const WORKER_FAILED = 'PDF parser worker failed.';

/**
 * The client's message when its parser worker fails, followed by the browser's detail if there is one.
 * Only the client builds it, so it never matches an error the parser reports about the PDF.
 */
export const workerFailure = function workerFailure(detail?: string): string {
  return detail ? `${WORKER_FAILED} ${detail}` : WORKER_FAILED;
};

const isWorkerFailure = function isWorkerFailure(message: string): boolean {
  return message === WORKER_FAILED || message.startsWith(`${WORKER_FAILED} `);
};

/**
 * Whether a line says "exceed" or "exceeds", then later "limit" or "budget".
 * Parser messages can quote document text, and `/exceeds? .*\b(limit|budget)\b/` backtracks quadratically on a line that repeats "exceed ".
 * The first "exceed" on a line leaves the most text after it, so checking from there gives the same answer.
 */
const reportsLimit = function reportsLimit(message: string): boolean {
  return message.split(/[\n\r\u2028\u2029]/).some((line) => {
    const exceeds = /exceeds? /i.exec(line);

    return !!exceeds && /\b(?:limit|budget)\b/i.test(line.slice(exceeds.index + exceeds[0].length));
  });
};

interface FailureHint {
  title: string;
  explanation: string;
  suggestion: string;
}

const encryptionFailure = function encryptionFailure(message: string): FailureHint | undefined {
  // The parser's recovery error ends with this when the file is encrypted and an object stream it couldn't read may hold the catalogue.
  if (message.includes('reads object streams before it decrypts the file')) {
    return {
      explanation:
        'The cross-references are damaged, so the parser rebuilt them by scanning the file. The file is encrypted, and its catalogue may be in an object stream, which the scan reads before it can decrypt anything.',
      suggestion: 'Try opening it in another PDF reader or export a fresh copy from the source application.',
      title: 'Damaged encrypted file could not be read',
    };
  }

  if (/password required|unsupported encryption|unsupported security handler/i.test(message)) {
    return {
      explanation: 'The parser reported a password or encryption limitation.',
      suggestion: 'This encryption could not be processed. Try an unencrypted copy exported from the source application.',
      title: 'Encryption could not be opened',
    };
  }

  return undefined;
};

export const inspectionFailure = function inspectionFailure(message?: string): FailureHint {
  if (message && isWorkerFailure(message)) {
    return {
      explanation:
        'The background inspection engine could not start or stopped unexpectedly. This does not establish a problem with your PDF.',
      suggestion: 'Reload the app and reopen the file. If this persists with the bundled samples too, report the technical details below.',
      title: 'PDF inspection engine unavailable',
    };
  }

  if (message?.includes('exceeded 15 seconds')) {
    return {
      explanation: 'Reading the document exceeded the 15-second processing limit.',
      suggestion: 'Try a smaller document or export only the pages you want to inspect.',
      title: 'Inspection timed out',
    };
  }

  if (message && reportsLimit(message)) {
    return {
      explanation: 'This document exceeds a processing or memory limit in the viewer.',
      suggestion: 'Try a smaller document. The technical details below identify the limit.',
      title: 'Inspection limit reached',
    };
  }

  const encryption = message ? encryptionFailure(message) : undefined;

  if (encryption) {
    return encryption;
  }

  return {
    explanation:
      'The file may be incomplete, damaged, or use a PDF feature this viewer does not support. The parser could not determine whether it is encrypted.',
    suggestion: 'Try opening it in another PDF reader or export a fresh copy from the source application.',
    title: 'PDF structure could not be read',
  };
};
