import type { ComponentProps } from 'react';

import { TriangleAlert } from 'lucide-react';

import { Warning } from '@/components/inspector/warning';
import { cn } from '@/lib/utils';

/** A note about the open file, such as a source that was only partly read. */
export const FileNote = ({ children, className, ...props }: ComponentProps<typeof Warning>) => {
  return (
    <Warning className={cn('text-small', className)} {...props}>
      <TriangleAlert size={14} className="mt-1 shrink-0" aria-hidden="true" />
      <span>{children}</span>
    </Warning>
  );
};
