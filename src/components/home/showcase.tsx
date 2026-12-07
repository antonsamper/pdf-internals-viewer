import { useState } from 'react';

import { cn } from '@/lib/utils';

import { asset } from './asset';
import { Marker, SectionTitle } from './home-parts';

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
        'hover:scale-110',
        'max-w600:size-6',
        !active && 'home-pulse',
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
              src={asset('home/search-popover.png')}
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
    height: 610,
    href: '/guides/investigate-suspicious-features',
    image: 'home/actions.png',
    label: '% /OpenAction',
    text: 'See what runs when the document opens, which page a link leads to, and read scripts as text. Nothing is ever run.',
    title: 'What does this PDF do?',
  },
  {
    height: 1532,
    href: '/guides/find-pdf-fonts-images',
    image: 'home/resources.png',
    label: '% /Resources',
    text: 'Every font, image, form and attachment in one list, with the pages each is available to. Save the files you need.',
    title: 'What is it made of?',
  },
];

const QuestionCard = ({ question }: { question: (typeof QUESTIONS)[number] }) => {
  return (
    <a
      className={cn(
        'group flex flex-col overflow-hidden',
        'rounded-2xl border border-border bg-sidebar',
        'transition-[translate,box-shadow] duration-300',
        'hover:-translate-y-1 hover:shadow-raised',
        'home-reveal'
      )}
      href={question.href}
    >
      <div className="p-8 pb-0">
        <Marker>{question.label}</Marker>
        <h3 className="mt-3 text-[clamp(22px,2.4vw,28px)] leading-[1.1] font-[600] tracking-[-0.035em] text-foreground">
          {question.title}
        </h3>
        <p className="mt-3 text-reading leading-[1.7] text-muted-foreground">{question.text}</p>
      </div>
      <div className="relative mt-8 ml-8 h-75 overflow-hidden rounded-tl-xl border-t border-l border-border bg-background">
        <img
          className="block w-full object-cover object-top-left transition-transform duration-500 group-hover:scale-[1.03]"
          src={asset(question.image)}
          alt=""
          width={1238}
          height={question.height}
          loading="lazy"
          decoding="async"
        />
      </div>
    </a>
  );
};

export const Questions = () => {
  return (
    <section className="bg-background px-6 py-32 max-w760:py-20" aria-label="What a PDF does and what it is made of">
      <div className="mx-auto grid max-w-300 grid-cols-2 gap-10 narrow:grid-cols-1">
        {QUESTIONS.map((question) => {
          return <QuestionCard key={question.title} question={question} />;
        })}
      </div>
    </section>
  );
};
