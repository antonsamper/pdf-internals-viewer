import { lazy } from 'react';

import { loadAppFile } from '@/lib/app-files';

const loadPreview = async () => {
  try {
    const { PdfPreview } = await loadAppFile(() => {
      return import('@/components/pdf-preview');
    });

    return { default: PdfPreview };
  } catch (error) {
    preview = undefined;
    throw error;
  }
};

const createPreview = () => {
  return lazy(loadPreview);
};

let preview: ReturnType<typeof createPreview> | undefined;

/** The page preview. `lazy` keeps a failed load, so after one this gives a new component that loads it again. */
export const lazyPreview = () => {
  return (preview ??= createPreview());
};
