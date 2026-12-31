import type { ComponentProps } from 'react';

import { cn } from '@/lib/utils';

/** A name from the file. `bdi` keeps right-to-left letters in it from reordering the object number after it. */
export const ObjectName = ({ className, ...props }: ComponentProps<'bdi'>) => {
  return <bdi className={cn('whitespace-pre-wrap', className)} {...props} />;
};
