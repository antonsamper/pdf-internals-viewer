import type { PageTreeState } from '@/components/page-tree';
import type { ActionFilter } from '@/lib/pdf/action-kinds';
import type { BookmarkSelection } from '@/lib/pdf/bookmark-storage';
import type { ScrollPosition } from '@/lib/scroll-restoration';

import { ACTION_PAGE_SIZE } from '@/lib/pdf/document-actions';
import { newDownloadNotices } from '@/lib/use-download-notices';
import { newListExpansion } from '@/lib/use-list-expansion';

export type Selection = BookmarkSelection;
export type Section = 'overview' | 'catalog' | 'pages' | 'resources' | 'objects' | 'structure' | 'issues' | 'actions';
export type { SearchResult } from '@/lib/pdf/document-search';
export const EMPTY = new Uint8Array();
export const emptyPageTree = (): PageTreeState => {
  return { expanded: new Set(), limits: {} };
};

export const newViewports = () => {
  return {
    actionCoverageOpen: false,
    actionFilter: 'all' as ActionFilter,
    actionLimit: ACTION_PAGE_SIZE,
    bytes: {} as ScrollPosition,
    documentBookmarks: emptyPageTree(),
    downloadNotices: newDownloadNotices(),
    emptyChecksOpen: false,
    inspector: {} as ScrollPosition,
    inspectorLists: newListExpansion(),
    issueCoverageOpen: false,
    issueDetailsOpen: new Set() as ReadonlySet<string>,
    issueLimit: 50,
    /** How many issues of each group are listed, by group id. */
    issueListLimits: new Map() as ReadonlyMap<string, number>,
    objectTypeLimit: 30,
    resourceLimit: 50,
    resourceLists: newListExpansion(),
  };
};
