import type { ComponentProps, MouseEvent, ReactNode } from 'react';

import { PROJECT_URL } from '@/lib/site-content';
import { cn } from '@/lib/utils';

const LinkGroup = ({ children }: { children: ReactNode }) => {
  return <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5 max-w600:justify-center narrow:gap-y-6.5">{children}</div>;
};

const FooterLink = (props: ComponentProps<'a'>) => {
  return (
    <a className="inline-flex items-center hover:text-foreground hover:underline hover:underline-offset-4 narrow:tap-area" {...props} />
  );
};

export const SiteLinks = function SiteLinks({ onFollowLink }: { onFollowLink?: (event: MouseEvent<HTMLAnchorElement>) => boolean }) {
  return (
    <nav
      className={cn(
        'relative flex shrink-0 items-center justify-between gap-5 px-8 py-5',
        'bg-background text-small text-muted-foreground',
        'border-t border-border shadow-[0_-6px_16px_rgb(40_26_60/5%)]',
        'max-w760:justify-center max-w760:px-6 max-w760:py-4'
      )}
      aria-label="Project"
    >
      <span className="max-w760:hidden">An open-source tool for curious developers.</span>
      <div
        className={cn(
          'flex flex-wrap items-center gap-x-5 gap-y-3',
          'max-w760:justify-center max-w600:gap-3',
          // Leaves 44px from one wrapped row to the next, so their tap areas don't overlap.
          'narrow:gap-y-6.5'
        )}
      >
        <LinkGroup>
          <FooterLink href={`${import.meta.env.BASE_URL}about`} onClick={onFollowLink}>
            About
          </FooterLink>
          <FooterLink href="/features" onClick={onFollowLink}>
            Features
          </FooterLink>
          <FooterLink href="/guide" onClick={onFollowLink}>
            Guide
          </FooterLink>
          <FooterLink href="/examples" onClick={onFollowLink}>
            Examples
          </FooterLink>
        </LinkGroup>
        <LinkGroup>
          <FooterLink href="/privacy" onClick={onFollowLink}>
            Privacy
          </FooterLink>
          <FooterLink href={PROJECT_URL} target="_blank" rel="noreferrer" aria-label="GitHub" title="GitHub">
            <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
              <path d="M12 .297C5.37.297 0 5.67 0 12.297c0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.043-1.61-4.043-1.61-.546-1.387-1.333-1.756-1.333-1.756-1.09-.745.083-.729.083-.729 1.205.084 1.838 1.237 1.838 1.237 1.07 1.835 2.809 1.305 3.495.998.108-.776.418-1.305.762-1.605-2.665-.3-5.467-1.334-5.467-5.93 0-1.31.467-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23a11.52 11.52 0 0 1 3-.404c1.02.005 2.045.138 3 .404 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12" />
            </svg>
          </FooterLink>
        </LinkGroup>
      </div>
    </nav>
  );
};

export { PROJECT_URL } from '@/lib/site-content';
