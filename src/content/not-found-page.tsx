import type { ComponentProps } from 'react';

import { ContentHeaderLinks } from '@/components/content-navigation';
import { Lead } from '@/components/prose';
import { SiteHeader } from '@/components/site-header';
import { SiteLinks } from '@/components/site-links';
import { buttonVariants } from '@/components/ui/button-variants';
import { cn } from '@/lib/utils';

const PageLink = function PageLink({ className, primary = false, ...props }: ComponentProps<'a'> & { primary?: boolean }) {
  return (
    <a
      className={cn(
        buttonVariants({ size: 'lg', variant: primary ? 'default' : 'outline' }),
        'h-10 px-4 text-reading narrow:h-11',
        className
      )}
      {...props}
    />
  );
};

/**
 * The page Cloudflare Pages serves for any missing path, as `dist/404.html`. It can be served at any depth,
 * so every link and asset is root-relative.
 */
export const NotFoundPage = function NotFoundPage() {
  return (
    <div className="flex min-h-dvh flex-col bg-background text-foreground">
      <SiteHeader content href="/" sticky>
        <ContentHeaderLinks />
      </SiteHeader>
      <main className="flex flex-1 items-center px-6 py-16 max-w760:py-12" aria-labelledby="not-found-title">
        <div className="mx-auto w-full max-w-180">
          <p className="mb-4 font-mono text-small text-muted-foreground">
            <span className="text-foreground">404 0 R</span> · object not found
          </p>
          <h1 id="not-found-title" className="mb-4.5 text-[clamp(30px,4vw,40px)] leading-[1.2] font-[550] tracking-[-0.035em]">
            Page not found
          </h1>
          <Lead>This page doesn’t exist or has moved. Open the inspector, or start from the guide or the examples.</Lead>
          <div className="flex flex-wrap gap-3 max-w600:grid">
            <PageLink href="/" primary>
              Open the inspector
            </PageLink>
            <PageLink href="/guide">Read the guide</PageLink>
            <PageLink href="/examples">Browse examples</PageLink>
          </div>
        </div>
      </main>
      <SiteLinks />
    </div>
  );
};
