import { createContext } from 'react';

/** Whether the app has a PDF open. Always false on the static pages, which run without the app. */
export const PdfOpenContext = createContext(false);
