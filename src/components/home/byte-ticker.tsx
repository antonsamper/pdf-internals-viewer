import { Pause, Play } from 'lucide-react';
import { useSyncExternalStore } from 'react';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

// The first 63 bytes of find-text-source.pdf, then its first three objects as text.
const HEADER_BYTES =
  '25 50 44 46 2D 31 2E 37 0A 25 E2 E3 CF D3 0A 31 20 30 20 6F 62 6A 0A 3C 3C 20 2F 54 79 70 65 20 2F 43 61 74 61 6C 6F 67 20 2F 50 61 67 65 73 20 32 20 30 20 52 20 3E 3E 0A 65 6E 64 6F 62 6A';
const HEADER_TEXT =
  '%PDF-1.7  1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj  2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj  3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >>  >> /Contents 4 0 R >> endobj';

/** Two copies of the text side by side, so moving the row left by half of its width loops without a jump. */
const TickerRow = ({ className, motion, text }: { className: string; motion: string; text: string }) => {
  return (
    <div className={cn('flex w-max', motion)}>
      {[0, 1].map((copy) => {
        return (
          <p key={copy} className={cn('pr-12 font-mono whitespace-nowrap', className)}>
            {text} {text}
          </p>
        );
      })}
    </div>
  );
};

const subscribeToMotion = (onChange: () => void) => {
  const observer = new MutationObserver(onChange);

  observer.observe(document.documentElement, { attributeFilter: ['data-home-motion'] });

  return () => {
    observer.disconnect();
  };
};

const motionPaused = () => {
  return document.documentElement.dataset.homeMotion === 'paused';
};

const motionPausedOnServer = () => {
  return false;
};

/**
 * Pauses the home page's looping animations. `public/theme.js` handles the click, so the button works before the app hydrates,
 * and sets `data-home-motion` on the root; this reads it back. The script may already have set `aria-pressed` before hydration.
 * The icon and fill follow the root attribute, which the script sets before the button is parsed.
 */
const PauseMotionButton = () => {
  const paused = useSyncExternalStore(subscribeToMotion, motionPaused, motionPausedOnServer);

  return (
    <Button
      className={cn('size-11', 'bg-background text-foreground', 'rounded-full', 'home-paused:bg-muted', 'dark:bg-background')}
      variant="outline"
      size="icon-lg"
      aria-label="Pause animations"
      aria-pressed={paused}
      data-home-motion-control=""
      suppressHydrationWarning
    >
      <Pause className="home-paused:hidden" aria-hidden="true" />
      <Play className="hidden home-paused:block" aria-hidden="true" />
    </Button>
  );
};

export const ByteTicker = () => {
  return (
    <div className="relative border-b border-border bg-background">
      <div className="overflow-hidden py-6 short:py-4" aria-hidden="true">
        <TickerRow className="text-heading tracking-[0.14em] text-muted-foreground/70" motion="home-marquee" text={HEADER_BYTES} />
        <TickerRow className="mt-2 text-small tracking-[0.06em] text-brand-purple/80" motion="home-marquee-reverse" text={HEADER_TEXT} />
      </div>
      {/* The ticker fades out under the button. With reduced motion or without JavaScript nothing loops, so there's nothing to pause. */}
      <div
        className={cn(
          'absolute inset-y-0 right-0 flex items-center',
          'pr-6 pl-16',
          'bg-linear-to-r from-transparent to-background to-40%',
          'max-w600:pr-4 max-w600:pl-10',
          'motion-reduce:hidden [@media(scripting:none)]:hidden'
        )}
      >
        <PauseMotionButton />
      </div>
    </div>
  );
};
