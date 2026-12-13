import type { ErrorInfo } from 'react';

import { StrictMode } from 'react';
import { createRoot, hydrateRoot } from 'react-dom/client';

import './index.css';
import App from './app.tsx';
import { sitePage } from './lib/site-content';

const root = document.getElementById('root')!;
const application = (
  <StrictMode>
    <App initialPath={sitePage(window.location.pathname)?.path ?? '/'} />
  </StrictMode>
);

// React's defaults pass uncaught and recoverable errors to `reportError`, which fires a window `error` event that any script on
// the page can read. Messages can hold names from the PDF, so every render error goes to the console and nowhere else.
const logLocally = (error: unknown, info: ErrorInfo) => {
  console.error(error, info.componentStack);
};

const options = { onCaughtError: logLocally, onRecoverableError: logLocally, onUncaughtError: logLocally };

if (root.hasChildNodes()) {
  hydrateRoot(root, application, options);
} else {
  createRoot(root, options).render(application);
}
