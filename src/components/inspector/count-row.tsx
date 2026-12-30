import type { ComponentProps, ReactNode } from 'react';

import { ArrowUpRight } from 'lucide-react';

import { ReferenceButton } from '@/components/inspector/reference-button';
import { cn } from '@/lib/utils';

/** A row of a `dl`: what was counted, a line about it, and the count or its link. */
export const CountRow = ({
  children,
  className,
  detail,
  label,
  ...props
}: ComponentProps<'div'> & { detail?: ReactNode; label: ReactNode }) => {
  return (
    <div className={cn('flex justify-between gap-3 border-b py-2.75 text-detail', className)} {...props}>
      <dt>
        <span className="text-muted-foreground">{label}</span>
        {detail && <span className="block text-caption text-muted-foreground">{detail}</span>}
      </dt>
      <dd className="text-right tabular-nums">{children}</dd>
    </div>
  );
};

export const CountLink = ({ children, className, ...props }: ComponentProps<typeof ReferenceButton>) => {
  return (
    <ReferenceButton className={cn('font-sans narrow:min-h-11', className)} {...props}>
      {children}
      <ArrowUpRight size={13} aria-hidden="true" />
    </ReferenceButton>
  );
};
