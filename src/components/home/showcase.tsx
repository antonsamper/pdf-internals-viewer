import { useState } from 'react';

import { cn } from '@/lib/utils';

import { asset } from './asset';
import { ArrowLink, Marker, SectionTitle } from './home-parts';

// Each pin sits by a part of the screenshot; `area` is that part, as a share of the image.
const PINS = [
  {
    area: 'top-[6%] left-[57%] h-[36.5%] w-[39.5%]',
    note: 'Search the words on the page.',
    position: 'top-[8.5%] left-[72%]',
  },
  {
    area: 'top-[44%] left-[20%] h-[53%] w-[42%]',
    note: 'Each instruction, explained in plain English.',
    position: 'top-[80%] left-[23.5%]',
  },
  {
    area: 'top-[41%] left-[63%] h-[53%] w-[26%]',
    note: 'The bytes behind the match, highlighted.',
    position: 'top-[50%] left-[98%]',
  },
];

const PinNumber = ({ children, className }: { children: number; className?: string }) => {
  return (
    <span
      className={cn(
        'grid size-6 shrink-0 place-items-center',
        'font-mono text-caption text-primary-foreground',
        'rounded-full bg-primary',
        className
      )}
      aria-hidden="true"
    >
      {children}
    </span>
  );
};

/** Dims the screenshot around the part a pin points at. */
const Spotlight = ({ area }: { area?: string }) => {
  return (
    <span
      className={cn(
        'pointer-events-none absolute',
        'rounded-md ring-2 ring-primary',
        // A spread shadow dims everything outside the box; the frame clips it.
        'shadow-[0_0_0_9999px_rgb(25_12_40/55%)]',
        'transition-[top,left,width,height,opacity] duration-300 ease-out',
        area ?? 'inset-0 opacity-0'
      )}
      aria-hidden="true"
    />
  );
};

const PinButton = ({ active, index, onSelect }: { active: boolean; index: number; onSelect: () => void }) => {
  const pin = PINS[index];

  return (
    <button
      className={cn(
        'absolute grid size-8 -translate-1/2 place-items-center',
        'font-mono text-small text-primary-foreground',
        'rounded-full bg-primary transition-[scale]',
        // A 44px tap area centred on the dot, at every dot size. The pulse uses `::after`.
        'before:absolute before:top-1/2 before:left-1/2 before:size-11 before:-translate-1/2',
        'hover:scale-110',
        'max-w600:size-6',
        !active && 'home-pulse-8 max-w600:home-pulse-6',
        active && 'scale-110',
        pin.position
      )}
      type="button"
      aria-label={`Point out: ${pin.note}`}
      aria-pressed={active}
      onClick={onSelect}
    >
      {index + 1}
    </button>
  );
};

const PinNote = ({ active, index, onSelect }: { active: boolean; index: number; onSelect: () => void }) => {
  return (
    <li className="home-reveal">
      <button
        className={cn(
          'flex min-h-11 w-full gap-3 p-3 text-left',
          'text-reading leading-[1.6] text-foreground',
          'rounded-lg border border-transparent transition-colors',
          'hover:bg-background',
          active && 'border-border bg-background shadow-raised'
        )}
        type="button"
        aria-pressed={active}
        onClick={onSelect}
      >
        <PinNumber>{index + 1}</PinNumber>
        {PINS[index].note}
      </button>
    </li>
  );
};

export const Showcase = () => {
  const [active, setActive] = useState<number | null>(null);
  const select = (index: number) => {
    return () => {
      setActive((current) => {
        return current === index ? null : index;
      });
    };
  };

  return (
    <section className="relative overflow-clip bg-sidebar px-6 py-32 max-w760:py-20" aria-labelledby="home-showcase-title">
      <div className="mx-auto max-w-300">
        <div className="mx-auto max-w-180 home-reveal text-center">
          <Marker>% three panes, one selection</Marker>
          <SectionTitle id="home-showcase-title" className="mt-4">
            Everything stays connected.
          </SectionTitle>
          <p className="mt-5 text-heading leading-[1.7] text-muted-foreground">
            Pick an object, a search result or a single byte, and the explorer, inspector and original bytes follow it together.
          </p>
        </div>
        <div className="relative mt-16 home-reveal">
          <div className="relative overflow-hidden rounded-xl border border-border bg-background shadow-screenshot">
            <img
              className="block h-auto w-full"
              src={asset('home/search-popover.webp')}
              alt="The inspector after a page text search for “reference” in the sample invoice, with the matching bytes highlighted."
              width={2880}
              height={1800}
              loading="lazy"
              decoding="async"
            />
            <Spotlight area={active === null ? undefined : PINS[active].area} />
          </div>
          {PINS.map((pin, index) => {
            return <PinButton key={pin.note} active={active === index} index={index} onSelect={select(index)} />;
          })}
        </div>
        <ol className="mt-8 grid grid-cols-3 gap-4 max-w760:grid-cols-1 max-w760:gap-2">
          {PINS.map((pin, index) => {
            return <PinNote key={pin.note} active={active === index} index={index} onSelect={select(index)} />;
          })}
        </ol>
      </div>
    </section>
  );
};

const QUESTIONS = [
  {
    alt: 'The Actions panel for a PDF that opens on page 1, with filters above the action, its holder and the page it leads to.',
    height: 952,
    href: '/guides/investigate-suspicious-features',
    image: 'home/actions.webp',
    label: '% /OpenAction',
    link: 'Investigate suspicious features',
    text: 'See what runs when the document opens and which page each link leads to. Scripts show as text, and nothing is ever run.',
    title: 'What does this PDF do?',
  },
  {
    alt: 'The resource browser, listing a PDF’s fonts, images, attachments and forms with a filter.',
    height: 1532,
    href: '/guides/find-pdf-fonts-images',
    image: 'home/resources.webp',
    label: '% /Resources',
    link: 'Find fonts, images and attachments',
    text: 'Every font, image, form and attachment in one list, with the pages that can use each one. Save the files you need.',
    title: 'What is it made of?',
  },
];

/** A panel screenshot in a window frame. A tall one is cut at a fixed height and fades into the frame's white, the screenshot's own background. */
const PanelShot = ({ question }: { question: (typeof QUESTIONS)[number] }) => {
  return (
    <div className="overflow-hidden rounded-xl border border-border bg-white shadow-screenshot">
      <img
        className={cn(
          'block h-auto w-full object-cover object-top',
          question.height > 1000 && 'max-h-100 [mask-image:linear-gradient(to_bottom,black_75%,transparent)]'
        )}
        src={asset(question.image)}
        alt={question.alt}
        width={1238}
        height={question.height}
        loading="lazy"
        decoding="async"
      />
    </div>
  );
};

const QuestionRow = ({ question, reverse }: { question: (typeof QUESTIONS)[number]; reverse: boolean }) => {
  return (
    <li className="grid home-reveal grid-cols-2 items-center gap-16 narrow:grid-cols-1 narrow:gap-8">
      <div className={cn(reverse && 'order-last narrow:order-none')}>
        <Marker>{question.label}</Marker>
        <h3 className="mt-3 text-[clamp(24px,2.6vw,32px)] leading-[1.1] font-[600] tracking-[-0.035em] text-foreground">
          {question.title}
        </h3>
        <p className="mt-4 max-w-120 text-reading leading-[1.7] text-muted-foreground">{question.text}</p>
        <ArrowLink className="mt-6" href={question.href}>
          {question.link}
        </ArrowLink>
      </div>
      <PanelShot question={question} />
    </li>
  );
};

export const Questions = () => {
  return (
    <section className="bg-background px-6 py-32 max-w760:py-20" aria-labelledby="home-questions-title">
      <div className="mx-auto max-w-250">
        <div className="max-w-170 home-reveal">
          <Marker>% before you trust a file</Marker>
          <SectionTitle id="home-questions-title" className="mt-4">
            Know what a PDF does and what’s inside it.
          </SectionTitle>
        </div>
        <ul className="mt-20 flex flex-col gap-28 max-w760:mt-14 max-w760:gap-20">
          {QUESTIONS.map((question, index) => {
            return <QuestionRow key={question.title} question={question} reverse={index % 2 === 1} />;
          })}
        </ul>
      </div>
    </section>
  );
};
