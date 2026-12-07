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

export const ByteTicker = () => {
  return (
    <div className="overflow-hidden border-b border-border bg-background py-6" aria-hidden="true">
      <TickerRow className="text-heading tracking-[0.14em] text-muted-foreground/70" motion="home-marquee" text={HEADER_BYTES} />
      <TickerRow className="mt-2 text-small tracking-[0.06em] text-brand-purple/80" motion="home-marquee-reverse" text={HEADER_TEXT} />
    </div>
  );
};
