import type { ComponentProps, ReactNode } from 'react';

import { ArrowRight } from 'lucide-react';

import { cn } from '@/lib/utils';

/** A small monospace label in the style of a PDF comment line. */
export const Marker = ({ className, ...props }: ComponentProps<'p'>) => {
  return <p className={cn('font-mono text-small tracking-[0.02em] text-brand-purple', className)} {...props} />;
};

export const SectionTitle = ({ className, ...props }: ComponentProps<'h2'>) => {
  return (
    <h2 className={cn('text-[clamp(30px,4.2vw,52px)] leading-[1.02] font-[600] tracking-[-0.045em] text-balance', className)} {...props} />
  );
};

export const ArrowLink = ({ children, className, ...props }: ComponentProps<'a'>) => {
  return (
    <a className={cn('inline-flex items-center gap-1.5 text-reading font-[550] text-reference hover:underline', className)} {...props}>
      {children} <ArrowRight size={15} aria-hidden="true" />
    </a>
  );
};

/** A pill-shaped call to action: a link when it has `href`, otherwise a button. */
export const CallToAction = ({
  children,
  className: extraClassName,
  href,
  onClick,
  primary = false,
}: {
  children: ReactNode;
  className?: string;
  href?: string;
  onClick?: () => void;
  primary?: boolean;
}) => {
  const className = cn(
    'group inline-flex h-12 items-center gap-2 px-5.5',
    'text-reading font-[550]',
    'rounded-full border transition-colors',
    primary
      ? 'border-transparent bg-primary text-primary-foreground hover:bg-(--brand-red-hover)'
      : 'border-border text-foreground hover:bg-muted',
    extraClassName
  );

  return href ? (
    <a className={className} href={href}>
      {children}
    </a>
  ) : (
    <button className={className} type="button" onClick={onClick}>
      {children}
    </button>
  );
};
