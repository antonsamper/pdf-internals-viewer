import type { PdfStream } from '@libpdf/core';

import { inspectionStreamCiphertextFaults, inspectionStreamFlateFault } from 'pdf-internals-viewer/inspection';

import { streamFilters } from './engine-objects.ts';

/**
 * Which data of a stream is cut off or damaged, when its decoded data may be missing something or be wrong because of it. A Flate
 * filter that decodes without an error has read its data to the end and checked it, so whatever is wrong with the encrypted data
 * comes after it. Whether one did is known only once the stream has been decoded.
 */
export const lostData = (stream: PdfStream) => {
  const flateFault = inspectionStreamFlateFault(stream);
  const flate = streamFilters(stream).some((filter) => {
    return filter === 'FlateDecode' || filter === 'Fl';
  });

  if (inspectionStreamCiphertextFaults(stream)?.lost && (flateFault || !flate)) {
    return 'encrypted';
  }

  return flateFault ? 'Flate' : undefined;
};

/** Whether a stream has nothing to decrypt after its initialisation vector. It may be empty, or cut off there. */
export const hasOnlyVector = (stream: PdfStream) => {
  return inspectionStreamCiphertextFaults(stream)?.vectorOnly === true;
};
