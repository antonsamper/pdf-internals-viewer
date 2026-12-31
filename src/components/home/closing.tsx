import { cn } from '@/lib/utils';

import { ArrowLink, CallToAction, SectionTitle } from './home-parts';

export const Privacy = () => {
  return (
    <section className="border-y border-border bg-sidebar px-6 py-28 max-w760:py-20" aria-labelledby="home-privacy-title">
      <div
        className={cn('mx-auto grid max-w-250 grid-cols-[auto_minmax(0,1fr)] items-center gap-16', 'max-w760:grid-cols-1 max-w760:gap-6')}
      >
        <p
          className={cn(
            'font-mono text-[clamp(96px,14vw,180px)] leading-[0.8] font-[500] tracking-[-0.06em] text-brand-purple',
            'home-reveal'
          )}
          aria-hidden="true"
        >
          0
        </p>
        <div className="home-reveal">
          <SectionTitle id="home-privacy-title">
            <span className="sr-only">0 </span>bytes uploaded.
          </SectionTitle>
          <p className="mt-5 max-w-150 text-heading leading-[1.7] text-muted-foreground">
            The PDF is parsed and rendered on your device. Passwords are never saved, and saved places and notes stay in this browser.
          </p>
          <ArrowLink className="mt-6" href="/privacy">
            How storage works
          </ArrowLink>
        </div>
      </div>
    </section>
  );
};

export const EndOfFile = ({ onOpenFile }: { onOpenFile: () => void }) => {
  return (
    <section
      className="relative overflow-clip px-6 pt-28 pb-24 surface-dark max-w760:pt-20 max-w760:pb-16"
      aria-labelledby="home-end-title"
    >
      <p
        className={cn(
          'pointer-events-none text-center select-none',
          'font-mono text-[clamp(80px,19vw,280px)] leading-none font-[600] tracking-[-0.06em] text-transparent',
          '[-webkit-text-stroke:1px_color-mix(in_srgb,var(--ring)_45%,transparent)]',
          'home-reveal'
        )}
        aria-hidden="true"
      >
        %%EOF
      </p>
      <div className="relative mx-auto mt-4 max-w-170 text-center">
        <SectionTitle id="home-end-title">Open a PDF and look inside.</SectionTitle>
        <p className="mt-5 text-heading leading-[1.7] text-muted-foreground">
          Drop in your own file or start with an example. Free, open source, no account.
        </p>
        <div className="mt-9 flex flex-wrap justify-center gap-3 narrow:flex-col">
          <CallToAction className="narrow:justify-center" primary onClick={onOpenFile}>
            Open a PDF
          </CallToAction>
          <CallToAction className="narrow:justify-center" href="/examples">
            Browse the examples
          </CallToAction>
        </div>
      </div>
    </section>
  );
};
