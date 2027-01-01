import { describe, expect, it } from 'vitest';

import type { PdfAction } from '../src/lib/pdf/document-actions';

import { orderActions } from '../src/lib/action-order';
import { actionsOfKind } from '../src/lib/pdf/action-kinds';
import { RUNS_SCRIPT } from '../src/lib/pdf/document-actions';

const action = (key: string, fields: Partial<PdfAction> = {}): PdfAction => {
  return { context: 'Page 1', entry: '/A', key, next: [], notes: [], trigger: 'When the link is clicked', ...fields };
};

const keys = (rows: PdfAction[]) => {
  return rows.map(({ key }) => {
    return key;
  });
};

describe('orderActions', () => {
  it('puts flagged actions first and destinations apart, keeping the order within each group', () => {
    const ordered = orderActions([
      action('destination 1', { destination: true }),
      action('link 1'),
      action('script 1', { sensitive: 'Runs a script' }),
      action('malformed', { notes: ['The action dictionary has no /S action type.'] }),
      action('destination 2', { destination: true }),
      action('launch', { sensitive: 'Opens a file or app' }),
      action('link 2'),
    ]);

    expect(keys(ordered.actions)).toEqual(['script 1', 'launch', 'link 1', 'malformed', 'link 2']);
    expect(keys(ordered.destinations)).toEqual(['destination 1', 'destination 2']);
  });

  it('counts an action as flagged when one deeper in its chain is', () => {
    const chained = action('chained', { next: [action('next', { next: [action('script', { sensitive: 'Runs a script' })] })] });

    expect(keys(orderActions([action('link'), chained]).actions)).toEqual(['chained', 'link']);
  });

  it('counts an action in a narrowed list as flagged when one that follows it is', () => {
    const rows = [action('link', { type: 'URI' }), action('chained', { next: [action('run', { sensitive: RUNS_SCRIPT })], type: 'URI' })];

    expect(keys(orderActions(actionsOfKind(rows, 'web-links')).actions)).toEqual(['chained', 'link']);
  });
});
