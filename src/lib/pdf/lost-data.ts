import type { PdfStream } from '@libpdf/core';

import { inspectionStreamCiphertextFaults } from 'pdf-internals-viewer/inspection';

import { streamFilters } from './engine-objects.ts';

/**
 * Whether the decoded data of a stream may be missing its end or be damaged, because its encrypted data is. A Flate filter that
 * decodes without an error has read its data to the end and checked it, so whatever is wrong comes after it.
 */
export const hasLostData = (stream: PdfStream) => {
  const flate = streamFilters(stream).some((filter) => {
    return filter === 'FlateDecode' || filter === 'Fl';
  });

  return !flate && inspectionStreamCiphertextFaults(stream)?.lost === true;
};

/** Whether a stream has nothing to decrypt after its initialisation vector. It may be empty, or cut off there. */
export const hasOnlyVector = (stream: PdfStream) => {
  return inspectionStreamCiphertextFaults(stream)?.vectorOnly === true;
};
