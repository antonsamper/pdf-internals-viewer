import type { MouseEvent } from 'react';

import { useEffect, useRef, useState } from 'react';

import type { SitePath } from './site-content';

import { onStepEntry, openPage } from './browser-steps';
import { SITE_PAGES, SITE_URL, sitePage, structuredData } from './site-content';
const set = (selector: string, attributes: Record<string, string>) => {
  const element =
    document.head.querySelector(selector) ??
    document.head.appendChild(document.createElement(selector.startsWith('link') ? 'link' : 'meta'));

  for (const [key, value] of Object.entries(attributes)) {
    element.setAttribute(key, value);
  }
};

const updateMetadata = (path: SitePath) => {
  const page = sitePage(path) ?? SITE_PAGES[0];

  document.title = page.title;
  set('meta[name="description"]', {
    content: page.description,
    name: 'description',
  });
  set('link[rel="canonical"]', { href: SITE_URL + path, rel: 'canonical' });
  for (const [name, content] of Object.entries({
    'og:description': page.description,
    'og:title': page.title,
    'og:type': path.startsWith('/guides/') ? 'article' : 'website',
    'og:url': SITE_URL + path,
  })) {
    set(`meta[property="${name}"]`, { content, property: name });
  }

  for (const [name, content] of Object.entries({
    'twitter:description': page.description,
    'twitter:title': page.title,
  })) {
    set(`meta[name="${name}"]`, { content, name });
  }

  const schema =
    document.getElementById('site-schema') ??
    document.head.appendChild(
      Object.assign(document.createElement('script'), {
        id: 'site-schema',
        type: 'application/ld+json',
      })
    );

  schema.textContent = JSON.stringify(structuredData(page));
};

/** A primary click with no modifier keys that nothing else has handled. */
const isPlainClick = (event: MouseEvent<HTMLElement>) => {
  return !event.defaultPrevented && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
};

/** The public page a clicked link opens in place, or undefined when the browser should follow the link itself. */
const inPlaceTarget = (event: MouseEvent<HTMLElement>) => {
  const anchor = event.target instanceof Element ? event.target.closest('a') : null;

  if (!anchor || anchor.hasAttribute('download') || anchor.target === '_blank') {
    return undefined;
  }

  const url = new URL(anchor.href);

  // Sample links intentionally load a fresh workspace, and external links stay native.
  if (url.origin !== window.location.origin || url.search || url.hash) {
    return undefined;
  }

  const next = sitePage(url.pathname);

  return next && { next, url };
};

/** Points `?sample=` at the open sample, or removes it, without adding a history entry. */
const nameSampleOnEntry = (id?: string) => {
  const url = new URL(window.location.href);

  // A sample can finish loading after the reader has moved to a public page; only the workspace URL names it.
  if (id && url.pathname === '/') {
    url.searchParams.set('sample', id);
  } else {
    url.searchParams.delete('sample');
  }

  if (url.href !== window.location.href) {
    window.history.replaceState(window.history.state, '', url);
  }
};

export const replaceSampleParam = (id?: string) => {
  onStepEntry(() => {
    nameSampleOnEntry(id);
  });
};

/**
 * Saves how far the home page is scrolled on its history entry before another page replaces it.
 * The home page scrolls inside its own element, which is remounted, so the browser can't restore it.
 */
const rememberHomeScroll = () => {
  const home = document.querySelector<HTMLElement>('[data-welcome]');

  if (home && window.location.pathname === '/') {
    window.history.replaceState({ ...window.history.state, homeScroll: home.scrollTop }, '');
  }
};

/** The public page or home page showing, or the header's home link while a document covers the home page. */
const shownPage = (path: SitePath) => {
  return (
    document.querySelector<HTMLElement>(path !== '/' ? '[data-reading-page]' : '[data-welcome]') ??
    document.querySelector<HTMLElement>('[data-app-identity]')
  );
};

const isControlFocused = () => {
  return document.activeElement !== null && document.activeElement !== document.body;
};

// Keep the PDF workspace mounted while visiting public content.
export const useSiteRoute = (initialPath: SitePath = '/') => {
  const goHome = () => {
    if (path === '/') {
      return;
    }

    openPage('/');
    setPath('/');
  };

  const followLink = (event: MouseEvent<HTMLElement>) => {
    const target = isPlainClick(event) ? inPlaceTarget(event) : undefined;

    if (!target) {
      return false;
    }

    event.preventDefault();
    if (target.url.pathname !== window.location.pathname) {
      rememberHomeScroll();
      openPage(target.url);
    }

    setPath(target.next.path);

    return true;
  };

  const [path, setPath] = useState<SitePath>(initialPath);
  const shownPath = useRef(initialPath);

  useEffect(() => {
    const onPopState = () => {
      return setPath(sitePage(window.location.pathname)?.path ?? '/');
    };

    window.addEventListener('popstate', onPopState);

    return () => {
      return window.removeEventListener('popstate', onPopState);
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- popstate listener subscribes once; setPath is a stable state setter.
  }, []);

  useEffect(() => {
    updateMetadata(path);
    const focusTarget = shownPage(path);
    const navigated = shownPath.current !== path;

    shownPath.current = path;

    // The prerendered page takes keyboard input before the app hydrates, so on first render focus may already be on a control
    // the reader is using. A key press can also trigger the hydration, and moving focus then would lose that press.
    if (navigated || !isControlFocused()) {
      focusTarget?.focus({ preventScroll: true });
    }

    const { homeScroll, ...state } = window.history.state ?? {};

    // The saved position is used once, even when a document covers the home page, so a reload starts at the top.
    if (path === '/' && typeof homeScroll === 'number') {
      if (focusTarget?.matches('[data-welcome]')) {
        focusTarget.scrollTop = homeScroll;
      }

      window.history.replaceState(state, '');
    }
  }, [path]);

  return { about: path === '/about', followLink, goHome, path };
};
