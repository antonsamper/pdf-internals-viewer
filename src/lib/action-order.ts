import type { PdfAction } from '@/lib/pdf/document-actions';

import { flattenActions } from '@/lib/pdf/document-actions';

const isFlagged = (action: PdfAction) => {
  return flattenActions([action]).some((item) => {
    return item.sensitive;
  });
};

/**
 * The report's rows in the order the panel lists them: flagged actions, other actions, then destinations. Each group keeps the order
 * the sources were read in. An action counts as flagged when one later in its `/Next` chain is, so a chained script isn't listed late.
 */
export const orderActions = function orderActions(rows: PdfAction[]): { actions: PdfAction[]; destinations: PdfAction[] } {
  const flagged: PdfAction[] = [];
  const others: PdfAction[] = [];
  const destinations: PdfAction[] = [];

  for (const row of rows) {
    if (row.destination) {
      destinations.push(row);
    } else {
      (isFlagged(row) ? flagged : others).push(row);
    }
  }

  return { actions: [...flagged, ...others], destinations };
};
