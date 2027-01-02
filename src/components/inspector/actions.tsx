import type { ComponentProps } from 'react';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

export const ActionRow = ({ className, ...props }: ComponentProps<'div'>) => {
  return <div className={cn('flex flex-wrap gap-2', className)} {...props} />;
};

export const ActionButton = ({ className, ...props }: ComponentProps<typeof Button>) => {
  return <Button variant="outline" className={cn('text-detail', className)} {...props} />;
};

/** For a part of the app that didn't load. Trying again can't load files that a deploy removed, so then it reloads the page. */
export const LoadAgainButton = ({ gone, onClick, ...props }: ComponentProps<typeof Button> & { gone: boolean }) => {
  const reload = () => {
    window.location.reload();
  };

  return (
    <ActionButton onClick={gone ? reload : onClick} {...props}>
      {gone ? 'Reload page' : 'Try again'}
    </ActionButton>
  );
};
