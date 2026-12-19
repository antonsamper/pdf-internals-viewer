import { createElement, StrictMode } from 'react';
import { renderToString, renderToStaticMarkup } from 'react-dom/server';

import type { SitePage } from './lib/site-content';

import App from './app';
import { NotFoundPage } from './content/not-found-page';
import { StaticPublicPage } from './content/public-page';
import { ICON_LINK, SITE_PAGES, SITE_URL, pageHead } from './lib/site-content';
export const renderPage = (page: SitePage) => {
  return page.path === '/' || page.path === '/about'
    ? renderToString(createElement(StrictMode, null, createElement(App, { initialPath: page.path })))
    : renderToStaticMarkup(createElement(StaticPublicPage, { page }));
};

export const notFoundHead = () => {
  return `<title>Page not found · PDF Internals</title>\n${ICON_LINK}\n<meta name="robots" content="noindex" />`;
};

export const renderNotFoundPage = () => {
  return renderToStaticMarkup(createElement(NotFoundPage));
};

export { SITE_PAGES, SITE_URL, pageHead };
