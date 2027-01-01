/** The client's message when its parser worker fails without a message of its own. */
export const WORKER_FAILED = 'PDF parser worker failed.';

/**
 * The client's message when its parser worker fails, followed by the browser's detail if there is one.
 * Only the client builds it, so it never matches an error the parser reports about the PDF.
 */
export const workerFailure = function workerFailure(detail?: string): string {
  return detail ? `${WORKER_FAILED} ${detail}` : WORKER_FAILED;
};

/** How the inspector's error starts for a file that isn't a PDF, and for one with too little of it to open. */
export const NOT_A_PDF = 'This file doesn’t look like a PDF.';
export const INCOMPLETE_FILE = 'This file looks incomplete.';
export const MAYBE_INCOMPLETE_FILE = 'This file may be incomplete.';
/** And for a PDF that a program turned into text. */
export const BASE64_PDF = 'This file is a PDF encoded as base64.';
export const SAVED_AS_TEXT = 'This file looks as if it was saved as text.';

const FRESH_COPY = 'If you trust where it came from, try downloading it again.';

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

interface Failure {
  title: string;
  explanation: string;
  suggestion: string;
}

/** For a PDF that a program turned into text. */
const textFile = (message = ''): Failure | undefined => {
  if (message.startsWith(BASE64_PDF)) {
    return {
      explanation: 'Base64 writes a file as plain text, so it can go where only text is allowed. PDF readers can’t open it in that form.',
      suggestion: 'Decode the base64, save the result as a .pdf file and open that. If a program made this file, have it do the same.',
      title: 'This file is a PDF encoded as base64',
    };
  }

  if (message.startsWith(SAVED_AS_TEXT)) {
    return {
      explanation: 'Some of its data was replaced and can’t be restored from this file. What is left isn’t enough to show its structure.',
      suggestion: 'Make or send the PDF again as binary data, not as text. In code, read and write it as bytes and not as a string.',
      title: 'This file looks as if it was saved as text',
    };
  }

  return undefined;
};

/** For a file that isn't a PDF, or has too little of one. */
const wrongFile = (message = ''): Failure | undefined => {
  if (message.startsWith(NOT_A_PDF)) {
    return {
      explanation:
        'The header or the objects that every PDF has are missing. It may be another kind of file, or a web page that was saved in place of the PDF.',
      suggestion: `Check that you chose the right file. ${FRESH_COPY}`,
      title: 'This file doesn’t look like a PDF',
    };
  }

  if (message.startsWith(INCOMPLETE_FILE) || message.startsWith(MAYBE_INCOMPLETE_FILE)) {
    const isCertain = message.startsWith(INCOMPLETE_FILE);

    return {
      explanation: isCertain
        ? 'The end of the file is missing, and what is here isn’t enough to show its structure.'
        : 'The end of the file may be missing, and what is here isn’t enough to show its structure.',
      suggestion: FRESH_COPY,
      title: isCertain ? 'This file looks incomplete' : 'This file may be incomplete',
    };
  }

  return undefined;
};

const readingFailure = (message?: string): Failure => {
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

  if (message && /password required|unsupported encryption|unsupported security handler/i.test(message)) {
    return {
      explanation: 'The parser reported a password or encryption limitation.',
      suggestion: 'This encryption could not be processed. Try an unencrypted copy exported from the source application.',
      title: 'Encryption could not be opened',
    };
  }

  return {
    explanation:
      'The file may be incomplete, damaged, or use a PDF feature this viewer does not support. The parser could not determine whether it is encrypted.',
    suggestion: 'Try opening it in another PDF reader or export a fresh copy from the source application.',
    title: 'PDF structure could not be read',
  };
};

export const inspectionFailure = function inspectionFailure(message?: string): Failure {
  return textFile(message) ?? wrongFile(message) ?? readingFailure(message);
};
