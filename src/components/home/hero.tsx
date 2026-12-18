import { Braces, FileCode2, FilePlus2, Layers } from 'lucide-react';

import { MAX_INPUT_BYTES } from '@/lib/pdf/limits';
import { SAMPLES } from '@/lib/site-content';
import { cn } from '@/lib/utils';

import { asset } from './asset';
import { CallToAction, Marker } from './home-parts';

const SAMPLE_ICONS = {
  compressed: Braces,
  minimal: FileCode2,
  resources: Layers,
};

// The text and drawing instructions of find-text-source.pdf, placed where the page draws them.
const PAGE_LINES = [
  {
    className: 'text-[clamp(18px,2vw,26px)]',
    code: 'BT /F1 28 Tf 72 708 Td (Example invoice) Tj ET',
    text: 'Example invoice',
    top: 'top-[9%]',
  },
  {
    className: 'text-[clamp(10px,1vw,13px)]',
    code: 'BT /F1 14 Tf 72 660 Td (A phrase can be stored in several pieces.) Tj ET',
    text: 'A phrase can be stored in several pieces.',
    top: 'top-[17%]',
  },
  {
    className: 'text-[clamp(14px,1.5vw,19px)]',
    code: 'BT /F1 20 Tf 72 600 Td [(Payment refer) 12 (ence: INV-2048)] TJ ET',
    text: 'Payment reference: INV-2048',
    top: 'top-[25%]',
  },
  {
    // The sample's own 0.4 grey.
    className: 'text-[clamp(8px,0.8vw,10px)] text-[rgb(102_102_102)]',
    code: 'BT /F1 10 Tf 72 72 Td (Original learning sample - PDF Internals) Tj ET',
    text: 'Original learning sample - PDF Internals',
    top: 'top-[90%]',
  },
];

const SPLIT_STRINGS = /(\(Payment refer\)|\(ence: INV-2048\))/;

const InstructionLine = ({ code, top }: { code: string; top: string }) => {
  return (
    <p className={cn('absolute left-[6%] font-mono text-[clamp(7px,0.72vw,10px)] whitespace-nowrap text-foreground', top)}>
      {code.split(SPLIT_STRINGS).map((part, index) => {
        return SPLIT_STRINGS.test(part) ? (
          <span key={index} className="rounded-xs bg-byte-selection text-byte-selection-foreground">
            {part}
          </span>
        ) : (
          <span key={index}>{part}</span>
        );
      })}
    </p>
  );
};

const Callout = ({ className, detail, label }: { className: string; detail: string; label: string }) => {
  return (
    <div
      className={cn(
        'absolute flex home-rise items-center gap-2 px-3 py-2',
        'font-mono text-small',
        'rounded-md border border-border bg-muted/90 shadow-lg backdrop-blur-sm',
        className
      )}
      aria-hidden="true"
    >
      <span className="home-pulse-2 relative size-2 rounded-full bg-primary [--home-pulses:2]" />
      <span className="text-ring">{label}</span>
      <span className="text-muted-foreground">{detail}</span>
    </div>
  );
};

/** The full logo, stuck onto the page like a laptop sticker. The PNG is die-cut with its own white border. */
const LogoSticker = () => {
  return (
    <a
      className={cn(
        'absolute -bottom-12 -left-20 block w-[clamp(170px,19vw,270px)] home-stick short:-bottom-4',
        '-rotate-8 drop-shadow-sticker',
        'transition-[scale,rotate] duration-300 hover:scale-105 hover:-rotate-5'
      )}
      href="/about"
      aria-label="About PDF Internals"
    >
      <img className="block h-auto w-full" src={asset('home/logo-sticker.webp')} alt="" width={600} height={400} loading="lazy" />
    </a>
  );
};

/** The sample invoice as a rendered page, with an x-ray band that shows the instruction behind each line as it passes. */
const XRayPage = () => {
  return (
    // The callouts stick out 3rem past the page and the sticker further, so the page leaves 3rem free on each side of its column.
    // Otherwise, from 901px to about 1100px wide, the callouts run past the window and the sticker covers the sample cards.
    <div className="relative mx-auto w-[calc(100%-6rem)] max-w-110 home-fade [--home-delay:300ms] narrow:hidden">
      {/* The rendered page stays white with the sample's own text colour (0.12 0.16 0.24) in both themes. */}
      <div className="relative aspect-[612/792] overflow-hidden rounded-[3px] bg-white text-[rgb(31_41_61)] shadow-page">
        {PAGE_LINES.map((line) => {
          return (
            <p key={line.text} className={cn('absolute left-[11.8%] whitespace-nowrap', line.top, line.className)}>
              {line.text}
            </p>
          );
        })}
        <div className="absolute inset-0 home-xray bg-background [clip-path:inset(21%_0_57%_0)]" aria-hidden="true">
          <div
            className={cn(
              'absolute inset-0',
              'bg-[repeating-linear-gradient(0deg,transparent_0_3px,color-mix(in_srgb,var(--foreground)_3%,transparent)_3px_4px)]'
            )}
          />
          {PAGE_LINES.map((line) => {
            return <InstructionLine key={line.code} code={line.code} top={line.top} />;
          })}
          <p className="absolute top-[50%] left-[6%] font-mono text-[clamp(7px,0.72vw,10px)] text-muted-foreground">
            % 4 0 obj · decoded content stream
          </p>
        </div>
        {/* A full-height track, so the line moves with `translate` instead of `top`. */}
        <div className="pointer-events-none absolute inset-0 translate-y-[35.25%] home-scanline">
          <div className="h-px bg-primary shadow-[0_0_18px_2px_color-mix(in_srgb,var(--primary)_70%,transparent)]" />
        </div>
      </div>
      <Callout className="top-[3%] -left-12 [--home-delay:900ms]" label="3 0 obj" detail="/Type /Page" />
      <Callout className="top-[52%] -right-12 flex-row-reverse [--home-delay:1200ms]" label="4 0 R" detail="/Contents" />
      <Callout className="-right-12 bottom-[30%] flex-row-reverse [--home-delay:1500ms]" label="5 0 R" detail="/Font /F1" />
      <LogoSticker />
    </div>
  );
};

const SampleCard = ({ sample, onSample }: { sample: (typeof SAMPLES)[number]; onSample: (file: string) => void }) => {
  const Icon = SAMPLE_ICONS[sample.id];

  return (
    <button
      className={cn(
        'flex items-start gap-2.5 p-3 text-left',
        'rounded-lg border border-border bg-muted/40 transition-colors',
        'hover:bg-muted'
      )}
      type="button"
      onClick={() => {
        onSample(sample.file);
      }}
    >
      <Icon className="mt-0.5 shrink-0 text-ring" size={15} strokeWidth={1.75} aria-hidden="true" />
      <span>
        <span className="block text-small font-medium text-foreground">{sample.name}</span>
        <span className="mt-0.5 block text-detail leading-[1.5] text-muted-foreground">{sample.detail}</span>
      </span>
    </button>
  );
};

const OpenActions = ({ onOpenFile, onSample }: { onOpenFile: () => void; onSample: (file: string) => void }) => {
  return (
    <div className="home-rise [--home-delay:440ms]">
      <div className="mt-10 flex flex-wrap gap-3 narrow:flex-col short:mt-8">
        <CallToAction className="narrow:justify-center" primary onClick={onOpenFile}>
          <FilePlus2 size={16} aria-hidden="true" />
          Open a PDF<span className="ml-3 text-detail opacity-90">⌘ O</span>
        </CallToAction>
        <CallToAction
          className="narrow:justify-center"
          onClick={() => {
            onSample('find-text-source.pdf');
          }}
        >
          Open invoice example
        </CallToAction>
      </div>
      <p className="mt-4 text-detail text-muted-foreground">
        or drop a file anywhere · up to {MAX_INPUT_BYTES / 1024 / 1024} MiB · processed locally, read-only
      </p>
      <h2 id="home-samples" className="mt-8 mb-2.5 font-mono text-small font-normal text-muted-foreground short:mt-6">
        % samples
      </h2>
      <div className="grid grid-cols-3 gap-2 narrow:grid-cols-1" role="group" aria-labelledby="home-samples">
        {SAMPLES.map((sample) => {
          return <SampleCard key={sample.file} sample={sample} onSample={onSample} />;
        })}
      </div>
    </div>
  );
};

export const Hero = ({ onOpenFile, onSample }: { onOpenFile: () => void; onSample: (file: string) => void }) => {
  return (
    <section className="relative overflow-hidden px-6 pt-20 pb-24 surface-dark max-w760:pt-12 max-w760:pb-16 short:pt-8 short:pb-10">
      <div
        className={cn(
          'pointer-events-none absolute inset-0',
          'bg-[linear-gradient(color-mix(in_srgb,var(--foreground)_4%,transparent)_1px,transparent_1px),linear-gradient(90deg,color-mix(in_srgb,var(--foreground)_4%,transparent)_1px,transparent_1px)]',
          '[mask-image:radial-gradient(70%_70%_at_70%_40%,black,transparent)] bg-[size:48px_48px]'
        )}
        aria-hidden="true"
      />
      <div
        className={cn(
          'relative grid grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)] items-center',
          'mx-auto max-w-300 gap-16',
          'narrow:grid-cols-1 narrow:gap-14'
        )}
      >
        <div>
          <Marker className="home-rise text-ring">%PDF-1.7 · read-only inspector</Marker>
          <h1 id="home-title" className="mt-5 text-[clamp(40px,min(5.6vw,7svh),78px)] leading-[0.98] font-[600] tracking-[-0.055em]">
            <span className="block home-rise [--home-delay:80ms]">See how a PDF</span>{' '}
            <span className="block home-rise [--home-delay:180ms]">
              is{' '}
              <span className="whitespace-nowrap">
                <span className="font-mono text-[0.82em] font-normal tracking-[-0.04em] text-(--brand-orange)">built</span>
                <span className="ml-1 inline-block h-[0.8em] w-[0.08em] translate-y-[0.08em] home-caret bg-primary" aria-hidden="true" />
              </span>
            </span>
          </h1>
          <p
            className={cn(
              'mt-8 max-w-125 text-[clamp(16px,1.5vw,19px)] leading-[1.6] text-muted-foreground short:mt-6',
              'home-rise [--home-delay:320ms]'
            )}
          >
            Every page is drawn by a short list of instructions, stored in objects that point at each other. PDF Internals opens a PDF in
            your browser and shows every object, every page's drawing instructions and the original bytes behind them. The file never leaves
            your device.
          </p>
          <OpenActions onOpenFile={onOpenFile} onSample={onSample} />
        </div>
        <XRayPage />
      </div>
    </section>
  );
};
