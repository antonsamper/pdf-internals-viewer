import { describe, expect, it } from 'vitest';

import type { PdfAction } from '../src/lib/pdf/document-actions';

import { actionsOfKind } from '../src/lib/pdf/action-kinds';
import { RUNS_SCRIPT } from '../src/lib/pdf/document-actions';

const action = (key: string, fields: Partial<PdfAction> = {}): PdfAction => {
  return { context: 'Page 1', entry: '/A', key, next: [], notes: [], trigger: 'When the link is clicked', ...fields };
};

const script = (key: string, fields: Partial<PdfAction> = {}) => {
  return action(key, { sensitive: RUNS_SCRIPT, type: 'JavaScript', ...fields });
};

describe('actionsOfKind', () => {
  it('gives each action in a chain a row of its own, which says what starts the chain and what follows', () => {
    const rows = [action('link', { next: [script('first', { entry: '/Next', next: [script('second')], trigger: 'Then' })], type: 'URI' })];

    expect(actionsOfKind(rows, 'scripts')).toMatchObject([
      { following: [{ key: 'second' }], key: 'first', next: [], trigger: 'After another action, when the link is clicked' },
      { following: [], key: 'second', next: [], trigger: 'After another action, when the link is clicked' },
    ]);
    expect(actionsOfKind(rows, 'web-links')).toMatchObject([
      {
        following: [{ key: 'first', sensitive: RUNS_SCRIPT }, { key: 'second' }],
        key: 'link',
        next: [],
        trigger: 'When the link is clicked',
      },
    ]);
  });

  it('keeps the chain under an action that starts by itself, and counts the row once', () => {
    const rows = [action('open', { entry: '/OpenAction', next: [script('then')], trigger: 'When the document opens', type: 'GoTo' })];

    expect(actionsOfKind(rows, 'opening')).toEqual(rows);
    expect(actionsOfKind(rows, 'additional')).toEqual([]);
  });

  it('takes go-to actions and destinations as links within the PDF', () => {
    const rows = [
      action('go', { type: 'GoTo' }),
      action('place', { destination: true }),
      action('web', { type: 'URI' }),
      action('other', { type: 'GoToR' }),
      action('broken'),
    ];

    expect(
      actionsOfKind(rows, 'internal').map(({ key }) => {
        return key;
      })
    ).toEqual(['go', 'place']);
  });
});
