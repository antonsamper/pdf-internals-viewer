import type { ListedAction } from '@/lib/pdf/action-kinds';

import { flattenActions } from '@/lib/pdf/document-actions';

const isFlagged = (action: ListedAction) => {
  return [...flattenActions([action]), ...(action.following ?? [])].some((item) => {
    return item.sensitive;
  });
};

/**
 * The report's rows in the order the panel lists them: flagged actions, other actions, then destinations. Each group keeps the order
 * the sources were read in. An action counts as flagged when one later in its `/Next` chain is, so a chained script isn't listed late.
 */
export const orderActions = function orderActions<T extends ListedAction>(rows: T[]): { actions: T[]; destinations: T[] } {
  const flagged: T[] = [];
  const others: T[] = [];
  const destinations: T[] = [];

  for (const row of rows) {
    if (row.destination) {
      destinations.push(row);
    } else {
      (isFlagged(row) ? flagged : others).push(row);
    }
  }

  return { actions: [...flagged, ...others], destinations };
};
