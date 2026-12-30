import type { PageTreeState } from '@/components/page-tree';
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
    actionLimit: ACTION_PAGE_SIZE,
    bytes: {} as ScrollPosition,
    downloadNotices: newDownloadNotices(),
    inspector: {} as ScrollPosition,
    inspectorLists: newListExpansion(),
    issueCoverageOpen: false,
    issueLimit: 50,
    resourceLimit: 50,
    resourceLists: newListExpansion(),
  };
};

export const size = (value: number) => {
  return value < 1024 ? `${value} B` : value < 1024 * 1024 ? `${(value / 1024).toFixed(1)} KB` : `${(value / 1024 / 1024).toFixed(1)} MB`;
};
