import type { MouseEvent, ReactNode } from 'react';

import type { PdfDocumentInfo } from '@/lib/pdf/types';
import type { SitePath } from '@/lib/site-content';

import { AboutPage } from '@/components/about-page';
import { SiteLinks } from '@/components/site-links';
import { PublicPage } from '@/content/public-page';
import { PdfOpenContext } from '@/lib/pdf-open-context';
import { sitePage } from '@/lib/site-content';

import { StatusBar } from './status-bar';

type FollowLink = (event: MouseEvent<HTMLElement>) => boolean;

/** The page body: About, a public article, the open workspace, or the home page. */
export const WorkspaceContent = ({
  about,
  empty,
  onFollowLink,
  path,
  showWorkspace,
  workspace,
}: {
  about: boolean;
  empty: ReactNode;
  onFollowLink: FollowLink;
  path: SitePath;
  showWorkspace: boolean;
  workspace: ReactNode;
}) => {
  if (path !== '/') {
    return (
      <PdfOpenContext value={showWorkspace}>
        {about ? <AboutPage onFollowLink={onFollowLink} /> : <PublicPage key={path} page={sitePage(path)!} onFollowLink={onFollowLink} />}
      </PdfOpenContext>
    );
  }

  return showWorkspace ? workspace : empty;
};

/** Site links on public pages and the status bar beside a document. The home page scrolls its own site links. */
export const WorkspaceFooter = ({
  busy,
  byteCount,
  document,
  objectCount,
  onFollowLink,
  path,
}: {
  busy: boolean;
  byteCount: number;
  document: PdfDocumentInfo | null;
  objectCount: number;
  onFollowLink: FollowLink;
  path: SitePath;
}) => {
  const hasWorkspace = byteCount > 0 || busy;

  if (path !== '/') {
    return <SiteLinks onFollowLink={onFollowLink} />;
  }

  if (!hasWorkspace) {
    return null;
  }

  return <StatusBar busy={busy} byteCount={byteCount} document={document} objectCount={objectCount} onFollowLink={onFollowLink} />;
};
