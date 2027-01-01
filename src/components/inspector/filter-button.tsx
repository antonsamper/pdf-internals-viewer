import type { LucideIcon } from 'lucide-react';
import type { ComponentProps } from 'react';

import { Button } from '@/components/ui/button';

/** One choice in a group that narrows a list, with how many entries it leaves. */
export const FilterButton = ({
  active,
  children,
  count,
  icon: Icon,
  ...props
}: ComponentProps<typeof Button> & { active: boolean; count: string; icon?: LucideIcon }) => {
  return (
    <Button variant={active ? 'secondary' : 'outline'} size="sm" aria-pressed={active} {...props}>
      {Icon && <Icon aria-hidden="true" size={14} />}
      {children} <span className="rounded-[4px] bg-muted px-1.25 text-caption text-muted-foreground tabular-nums">{count}</span>
    </Button>
  );
};
