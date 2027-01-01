import { ArrowRight } from 'lucide-react';

import { MAX_INPUT_BYTES, MAX_OBJECTS } from '@/lib/pdf/limits';
import { cn } from '@/lib/utils';

import { Marker, SectionTitle } from './home-parts';

const FEATURES = [
  ['Six search modes', 'Objects, keys, page text, file text, hex and decoded streams', '/guides/search-bookmark-compare'],
  ['Original bytes', 'A hex view of the whole file, with go to offset and copy', '/guide'],
  ['Readable instructions', 'Content streams explained, one operator at a time', '/guides/decode-pdf-streams'],
  ['References both ways', 'What an object points to, and everything that points back', '/guides/inspect-pdf-objects'],
  ['Inherited resources', 'What a page gets from its parents in the page tree', '/examples/inherited-resources'],
  ['Page preview', 'Rendered locally with PDFium, with search matches highlighted', '/pdf-inspector-vs-viewer'],
  ['Saved places and notes', 'Kept in this browser and restored when you reopen the PDF', '/guides/search-bookmark-compare'],
  ['Pin to compare', 'Two dictionaries side by side, key by key', '/guides/search-bookmark-compare'],
  ['Encrypted PDFs', 'Unlock with a password that is never saved', '/limitations'],
  ['Damaged files', 'Rebuilt structure, labelled as recovered', '/examples/broken-xref'],
  ['Issues', 'Parser errors and warnings, linked to the objects they affect', '/examples/broken-xref'],
  ['Embedded files', 'Save attachments, embedded fonts and many images', '/guides/find-pdf-attachments'],
] as const;

const FeatureRow = ({ entry, feature: [title, text, href] }: { entry: number; feature: (typeof FEATURES)[number] }) => {
  return (
    <li className="home-reveal border-b border-border">
      <a
        className={cn(
          'group grid grid-cols-[150px_minmax(0,220px)_minmax(0,1fr)_auto] items-baseline gap-6 py-4 pr-5 pl-3',
          'transition-colors hover:bg-byte-selection',
          // Each revealed row animates in its own layer, which would paint the next row over an outline drawn outside this one.
          'focus-visible:-outline-offset-2',
          'max-w760:grid-cols-[minmax(0,1fr)_auto] max-w760:gap-x-4 max-w760:gap-y-1'
        )}
        href={href}
      >
        {/* Styled after a cross-reference entry; the offsets are decoration, not from a file. */}
        <span className="text-small text-muted-foreground/70 max-w760:hidden" aria-hidden="true">
          {String(17 + entry * 211).padStart(10, '0')} 00000 n
        </span>
        <span className="font-sans text-reading font-[550] text-foreground">{title}</span>
        <span className="font-sans text-reading text-muted-foreground max-w760:col-span-2 max-w760:row-start-2">{text}</span>
        <ArrowRight
          className="self-center text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-foreground"
          size={15}
          aria-hidden="true"
        />
      </a>
    </li>
  );
};

export const FeatureIndex = () => {
  return (
    <section className="bg-background px-6 pb-32 max-w760:pb-20" aria-labelledby="home-index-title">
      <div className="mx-auto max-w-250">
        <div
          className={cn(
            'flex items-end justify-between gap-6 pb-6',
            'border-b border-border',
            'max-w600:flex-col max-w600:items-start',
            'home-reveal'
          )}
        >
          <div>
            <Marker>% the cross-reference table</Marker>
            <SectionTitle id="home-index-title" className="mt-4">
              Everything else, indexed.
            </SectionTitle>
          </div>
          <p className="font-mono text-small text-muted-foreground" aria-hidden="true">
            xref 0 {FEATURES.length}
          </p>
        </div>
        <ul className="font-mono">
          {FEATURES.map((feature, index) => {
            return <FeatureRow key={feature[0]} entry={index} feature={feature} />;
          })}
        </ul>
        <p className="mt-6 home-reveal font-mono text-small text-muted-foreground">
          trailer {'<<'} /Size {FEATURES.length} /Limits [{MAX_INPUT_BYTES / 1024 / 1024} MiB, {MAX_OBJECTS.toLocaleString('en-US')}{' '}
          objects] {'>>'} ·{' '}
          <a className="text-reference underline underline-offset-3" href="/limitations">
            read the limitations
          </a>{' '}
          ·{' '}
          <a className="text-reference underline underline-offset-3" href="/features">
            every feature
          </a>
        </p>
      </div>
    </section>
  );
};
