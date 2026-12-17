import { BrandIcon } from '@/components/brand-artwork';
import { cn } from '@/lib/utils';

import { ArrowLink, Marker, SectionTitle } from './home-parts';

const Selected = ({ children }: { children: string }) => {
  return <span className="bg-byte-selection text-byte-selection-foreground">{children}</span>;
};

const Offset = ({ children }: { children: string }) => {
  return <span className="text-muted-foreground/60">{children} </span>;
};

// Each layer is real output from find-text-source.pdf. The bytes are from the decoded content stream,
// at offsets within it, because the file stores the stream compressed.
const LAYERS = [
  {
    body: (
      <p className="text-[clamp(20px,2.4vw,30px)] text-[rgb(31_41_61)]">
        Payment <mark className="rounded-[3px] bg-preview-highlight px-0.5 text-inherit">reference</mark>: INV-2048
      </p>
    ),
    caption: 'What you see. Page text search finds the word, even though the file never stores it in one piece.',
    label: 'page 1',
    paper: true,
  },
  {
    body: (
      <p className="font-mono text-small leading-[1.9] text-muted-foreground">
        3 0 obj{'\n'}
        {'<<'} /Type /Page /Parent <span className="text-reference">2 0 R</span> /MediaBox [0 0 612 792] /Resources {'<<'} /Font {'<<'} /F1{' '}
        <span className="text-reference">5 0 R</span> {'>>  >>'} /Contents{' '}
        <span className="rounded-[3px] bg-secondary px-1 text-reference">4 0 R</span> {'>>'}
      </p>
    ),
    caption: 'The page object points to its drawing instructions. Follow 4 0 R to open them.',
    label: '3 0 obj',
  },
  {
    body: (
      <p className="font-mono text-small leading-[1.9] text-foreground">
        BT /F1 20 Tf 72 600 Td [<Selected>(Payment refer)</Selected> 12 <Selected>(ence: INV-2048)</Selected>] TJ ET
      </p>
    ),
    caption: 'The content stream draws the word in two pieces, with a spacing nudge of 12 in between.',
    label: '4 0 obj · decoded',
  },
  {
    body: (
      <p className="font-mono text-small leading-[1.9] text-muted-foreground">
        <Offset>0x000000A8</Offset> 6E 74 20 <Selected>72 65 66 65 72</Selected> nt <Selected>refer</Selected>
        {'\n'}
        <Offset>0x000000B0</Offset> 29 20 31 32 20 28 <Selected>65 6E</Selected> ) 12 (<Selected>en</Selected>
        {'\n'}
        <Offset>0x000000B8</Offset> <Selected>63 65</Selected> 3A 20 49 4E 56 2D <Selected>ce</Selected>: INV-
      </p>
    ),
    caption: "The word's 9 bytes sit in 2 ranges of the decoded stream.",
    label: '4 0 obj · decoded bytes',
  },
];

const StepNumber = ({ children }: { children: string }) => {
  return (
    <span
      className={cn(
        'absolute top-1 -left-16 grid size-10 place-items-center',
        'font-mono text-small text-brand-purple',
        'rounded-full border border-border bg-background',
        'max-w600:-left-10 max-w600:size-6 max-w600:text-caption'
      )}
      aria-hidden="true"
    >
      {children}
    </span>
  );
};

/** The mascot rides down the line beside the steps as the list scrolls past. */
const Mascot = () => {
  return (
    <span className="pointer-events-none absolute top-3 bottom-3 left-5 z-10 w-0 max-w600:left-3" aria-hidden="true">
      {/* Moves with `translate` over the track's full height, instead of animating `top`. */}
      <span className="absolute inset-0 block home-descend">
        <span className="absolute top-0 left-0 block -translate-1/2">
          <BrandIcon className="block size-14 max-w-none drop-shadow-mascot max-w600:size-10" />
        </span>
      </span>
    </span>
  );
};

export const Descent = () => {
  return (
    <section className="bg-background px-6 pt-16 pb-32 max-w760:pt-12 max-w760:pb-20 short:pt-8" aria-labelledby="home-descent-title">
      <div className="mx-auto max-w-250">
        {/* No scroll reveal: the heading starts at the fold, where a reveal would keep it transparent. */}
        <div className="max-w-170">
          <Marker>% one word, four layers down</Marker>
          <SectionTitle id="home-descent-title" className="mt-4">
            Follow a word from the page to its bytes.
          </SectionTitle>
        </div>
        <div className="relative mt-20 home-descent">
          <Mascot />
          <span
            className={cn(
              'absolute top-3 bottom-3 left-4.75 w-px',
              'bg-[linear-gradient(var(--brand-purple),var(--brand-red))]',
              'max-w600:left-2.75',
              'home-line'
            )}
            aria-hidden="true"
          />
          <ol className="flex flex-col gap-14 pl-16 max-w600:pl-10">
            {LAYERS.map((layer, index) => {
              return (
                <li key={layer.label} className="relative home-reveal">
                  <StepNumber>{String(index + 1).padStart(2, '0')}</StepNumber>
                  <Marker className="mb-3 text-muted-foreground">{layer.label}</Marker>
                  <div
                    className={cn(
                      'p-6 whitespace-pre-wrap',
                      'rounded-xl border border-border',
                      layer.paper ? 'bg-white shadow-raised' : 'bg-muted/40'
                    )}
                  >
                    {layer.body}
                  </div>
                  <p className="mt-3 max-w-150 text-reading leading-[1.7] text-muted-foreground">{layer.caption}</p>
                </li>
              );
            })}
          </ol>
        </div>
        <p className="mt-14 home-reveal pl-16 max-w600:pl-10">
          <ArrowLink href="/examples/find-text-source">Walk through it with the sample</ArrowLink>
        </p>
      </div>
    </section>
  );
};
