import type { PdfAction } from './document-actions';

import { flattenActions, RUNS_SCRIPT } from './document-actions';

export const startsOnOpening = ({ trigger }: PdfAction) => {
  return trigger === 'When the document opens';
};

/** `root` is the row the action is in: itself, or the action whose `/Next` chain leads to it. */
type Matches = (action: PdfAction, root: PdfAction) => boolean;

const ofType = (...types: string[]): Matches => {
  return ({ type }) => {
    return type !== undefined && types.includes(type);
  };
};

/** What Triage counts, and what Actions can be narrowed to. Both use these rules, so a count always agrees with the list it opens. */
export const ACTION_KINDS = {
  additional: {
    label: 'Additional actions',
    matches: (action, root) => {
      return action === root && (action.entry === '/AA' || action.entry.startsWith('/AA '));
    },
  },
  'form-data': { label: 'Form data actions', matches: ofType('SubmitForm', 'ImportData') },
  internal: {
    label: 'Links within the PDF',
    matches: ({ destination, type }) => {
      return Boolean(destination) || type === 'GoTo';
    },
  },
  launch: { label: 'Launch actions', matches: ofType('Launch') },
  opening: {
    label: 'Start when the document opens',
    matches: (action, root) => {
      return action === root && startsOnOpening(action) && !action.destination;
    },
  },
  'other-files': { label: 'Links to other files', matches: ofType('GoToR', 'GoToE') },
  scripts: {
    label: 'Scripts',
    matches: ({ sensitive }) => {
      return sensitive === RUNS_SCRIPT;
    },
  },
  'web-links': { label: 'Web links', matches: ofType('URI') },
} satisfies Record<string, { label: string; matches: Matches }>;

export type ActionKind = keyof typeof ACTION_KINDS;
export type ActionFilter = ActionKind | 'all';

export interface ListedAction extends PdfAction {
  /** The actions that follow it in its `/Next` chain, when the list shows them elsewhere or not at all. */
  following?: PdfAction[];
}

/**
 * The actions of one kind, each with a row of its own, so the list is as long as the count. An action from a `/Next` chain says what starts
 * the chain. The kinds that go by what starts an action keep its chain under it, as those actions start with it.
 */
export const actionsOfKind = (rows: PdfAction[], kind: ActionKind): ListedAction[] => {
  const keepsChain = kind === 'opening' || kind === 'additional';

  return rows.flatMap((root) => {
    return flattenActions([root])
      .filter((action) => {
        return ACTION_KINDS[kind].matches(action, root);
      })
      .map((action) => {
        return {
          ...action,
          ...(!keepsChain && { following: flattenActions(action.next), next: [] }),
          ...(action !== root && { trigger: `After another action, ${root.trigger[0].toLowerCase()}${root.trigger.slice(1)}` }),
        };
      });
  });
};
