import type { MouseEvent } from 'react';

import { SiteLinks } from '@/components/site-links';

import { ByteTicker } from './byte-ticker';
import { EndOfFile, Privacy } from './closing';
import { Descent } from './descent';
import { FeatureIndex } from './feature-index';
import { Hero } from './hero';
import { Questions, Showcase } from './showcase';

/** The home page, shown while no document is open. Dropping a file anywhere is handled by the app shell. */
export const HomePage = ({
  onFollowLink,
  onOpenFile,
  onSample,
}: {
  onFollowLink: (event: MouseEvent<HTMLElement>) => boolean;
  onOpenFile: () => void;
  onSample: (file: string) => void;
}) => {
  return (
    <main
      className="min-h-0 flex-1 overflow-auto bg-background text-foreground focus:outline-none"
      aria-labelledby="home-title"
      data-welcome=""
      tabIndex={-1}
    >
      {/* Follows the page's links in place, as the reading pages do. */}
      <div role="presentation" onClick={onFollowLink}>
        <Hero onOpenFile={onOpenFile} onSample={onSample} />
        <ByteTicker />
        <Descent />
        <Showcase />
        <Questions />
        <FeatureIndex />
        <Privacy />
        <EndOfFile onOpenFile={onOpenFile} />
      </div>
      <SiteLinks onFollowLink={onFollowLink} />
    </main>
  );
};
