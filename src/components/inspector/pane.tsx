import type { LucideIcon } from 'lucide-react';
import type { ComponentProps, ReactNode } from 'react';

import { cn } from '@/lib/utils';

export const PaneHeading = ({ className, ...props }: ComponentProps<'div'>) => {
  return (
    <div
      className={cn(
        'flex h-10.5 min-h-10.5 shrink-0 items-center gap-2 border-b px-3.5 text-detail font-medium touch:min-h-11.25',
        className
      )}
      {...props}
    />
  );
};

/** The part of a pane that scrolls. A click that opens a view can focus it, so that Page Down scrolls it. */
export const PaneScrollArea = ({ className, ...props }: ComponentProps<'div'>) => {
  return (
    <div
      className={cn(
        'min-h-0 flex-1 overflow-auto',
        // Set while the area has focus only so that Page Down scrolls it.
        'data-scroll-target:focus-visible:outline-none',
        className
      )}
      data-pane-scroll-area=""
      {...props}
    />
  );
};

/**
 * Content and overlay scrollbars can paint over a scroll area's own outline, so this draws its focus ring above them. It goes
 * right after the area, which has the `peer` class, in a positioned parent.
 */
export const ScrollFocusRing = ({ className, ...props }: ComponentProps<'div'>) => {
  return (
    <div
      className={cn(
        'pointer-events-none absolute inset-0',
        'rounded-[4px] -outline-offset-2',
        'peer-focus-visible:outline-2 peer-focus-visible:outline-ring',
        // Set while the area has focus only so that Page Down scrolls it.
        'peer-data-scroll-target:outline-none',
        className
      )}
      data-focus-ring=""
      aria-hidden="true"
      {...props}
    />
  );
};

/** A pane's scrolling body. Tab panels render it through `render={<PaneBody />}`. */
export const PaneBody = ({ className, ...props }: ComponentProps<'div'>) => {
  return <PaneScrollArea className={cn('p-5.5 max-w480:p-4.5', className)} {...props} />;
};

export const PaneIntro = ({ children, icon: Icon, title }: { children?: ReactNode; icon: LucideIcon; title: ReactNode }) => {
  return (
    <div>
      <Icon size={25} className="mb-4 text-brand-purple" aria-hidden="true" />
      <h1 className="mb-2 text-title font-[550] tracking-[-0.025em]">{title}</h1>
      {children}
    </div>
  );
};

export const PaneSubtitle = ({ className, ...props }: ComponentProps<'p'>) => {
  return <p className={cn('mb-6.5 text-small [overflow-wrap:anywhere] text-muted-foreground', className)} {...props} />;
};

export const SectionHeading = ({ className, ...props }: ComponentProps<'h2'>) => {
  return <h2 className={cn('mt-7 mb-3 text-small font-[550]', className)} {...props} />;
};
