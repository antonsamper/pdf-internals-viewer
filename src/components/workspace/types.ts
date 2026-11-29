import type { PageTreeState } from '@/components/page-tree';
import type { BookmarkSelection } from '@/lib/pdf/bookmark-storage';
import type { ScrollPosition } from '@/lib/scroll-restoration';
import type { ListExpansion } from '@/lib/use-list-expansion';

import { ACTION_PAGE_SIZE } from '@/lib/pdf/document-actions';

export type Selection = BookmarkSelection;
export type Section = 'overview' | 'catalog' | 'pages' | 'resources' | 'objects' | 'structure' | 'issues' | 'actions';
export type { SearchResult } from '@/lib/pdf/document-search';
export const EMPTY = new Uint8Array();
export const emptyPageTree = (): PageTreeState => {
  return { expanded: new Set(), limits: {} };
};

export const newViewports = () => {
  return {
    actionLimit: ACTION_PAGE_SIZE,
    bytes: {} as ScrollPosition,
    inspector: {} as ScrollPosition,
    inspectorLists: { arrays: {} } as ListExpansion,
    issueLimit: 50,
    resourceLimit: 50,
  };
};

export const size = (value: number) => {
  return value < 1024 ? `${value} B` : value < 1024 * 1024 ? `${(value / 1024).toFixed(1)} KB` : `${(value / 1024 / 1024).toFixed(1)} MB`;
};
