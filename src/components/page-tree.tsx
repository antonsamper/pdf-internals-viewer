import type { ReactNode, Ref, RefObject } from 'react';

import { ChevronDown, ChevronRight } from 'lucide-react';
import { useEffectEvent, useLayoutEffect, useRef } from 'react';

import type { ObjectTitle } from '@/lib/object-names';
import type { ExplorationStep } from '@/lib/pdf/exploration-trail';
import type { PdfDocumentInfo, PdfObjectRecord, PdfValue } from '@/lib/pdf/types';

import { ObjectName } from '@/components/inspector/object-name';
import { linkedName } from '@/lib/object-names';
import { typeLabel } from '@/lib/object-types';
import { drawnGroups, groupsHeight, PAGE_GROUP } from '@/lib/page-groups';
import { directPageOwner } from '@/lib/pdf/direct-page';
import { pageNumberOf } from '@/lib/pdf/exploration-trail';
import { connectionLabel } from '@/lib/pdf/name-labels';
import { effectiveResources } from '@/lib/pdf/navigation';
import { resourceKind } from '@/lib/pdf/resource-tools';
import { useRevealedItemFocus } from '@/lib/use-list-focus';
import { usePageWindow } from '@/lib/use-page-window';
import { useTreeFocus } from '@/lib/use-tree-focus';
import { cn } from '@/lib/utils';

const NodeDetail = ({ children }: { children: ReactNode }) => {
  return <p className="mr-1.25 mb-1.75 ml-6.5 text-caption [overflow-wrap:anywhere] text-muted-foreground narrow:ml-11">{children}</p>;
};

/** The expand button, or a spacer of the same width when the node has no children. */
export const NodeToggle = ({
  expanded,
  label,
  tabStop,
  onToggle,
}: {
  expanded: boolean;
  label: string;
  tabStop: boolean;
  onToggle?: () => void;
}) => {
  return onToggle ? (
    <button
      className={cn(
        'grid min-h-7.5 w-6.5 shrink-0 place-items-center self-stretch',
        'rounded-[4px] focus-visible:-outline-offset-2',
        'narrow:min-h-11 narrow:w-11'
      )}
      aria-label={label}
      aria-expanded={expanded}
      tabIndex={tabStop ? 0 : -1}
      onClick={onToggle}
    >
      {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
    </button>
  ) : (
    <span className="w-6.5 shrink-0 narrow:w-11" />
  );
};

/**
 * A node's name, label and object number, on one line when they fit: a button when the node opens an object. Other labels take focus
 * too, so the arrow keys pass every row.
 */
export const NodeLabel = ({
  children,
  current,
  tabStop,
  onSelect,
}: {
  children: ReactNode;
  current?: boolean;
  tabStop: boolean;
  onSelect?: () => void;
}) => {
  const className = cn(
    'flex min-w-0 flex-1 flex-wrap content-center items-baseline self-stretch',
    'gap-x-2 py-1.25 pr-1.25 text-left text-detail [overflow-wrap:anywhere]',
    // Rows touch, so the next one would paint over an outline drawn outside this one.
    'focus-visible:-outline-offset-2'
  );
  const focus = { 'data-tree-label': '', tabIndex: tabStop ? 0 : -1 };

  return onSelect ? (
    <button className={className} aria-current={current ? 'true' : undefined} onClick={onSelect} {...focus}>
      {children}
    </button>
  ) : (
    <span className={cn(className, 'rounded-[4px] focus-visible:outline-2 focus-visible:outline-ring')} {...focus}>
      {children}
    </span>
  );
};

const ShowMoreButton = ({ children, tabStop, onClick }: { children: ReactNode; tabStop: boolean; onClick: () => void }) => {
  return (
    <button
      className="m-1.5 p-1.25 text-detail text-reference underline underline-offset-3"
      data-tree-label=""
      tabIndex={tabStop ? 0 : -1}
      onClick={onClick}
    >
      {children}
    </button>
  );
};

type Entries = Extract<PdfValue, { type: 'dictionary' | 'stream' }>['entries'];

/** A branch below a node, before it is resolved. */
interface TreeChild {
  value: PdfValue;
  label: string;
  segment: string;
  owner?: string;
  inherited?: boolean;
}

interface TreeNodeProps {
  value: PdfValue;
  label: string;
  nodeKey: string;
  owner: string;
  path: string[];
  trail: ExplorationStep[];
  ancestors: string[];
  depth: number;
  /** The page number, for a page at the top of the tree. */
  page?: number;
}

/** What a page's row needs in a list that draws only some of its rows. */
interface ListedPageProps {
  /** The height of the pages left out above this one. */
  gap?: number;
  pageCount?: number;
}

/** The focus props `useRevealedItemFocus` gives the first node a Show more click revealed. */
interface NodeFocusProps {
  ref?: Ref<HTMLLIElement>;
  tabIndex?: number;
}

interface TreeContext {
  objects: Map<string, PdfObjectRecord>;
  pages: string[];
  selectedId: string | null;
  /** The number the selected page was opened under. */
  selectedPage: number | undefined;
  state: PageTreeState;
  /** The key of the row Tab goes to. */
  tabStop: string;
  onNavigate: (nodeKey: string, id: string, trail: ExplorationStep[]) => void;
  onShowMore: (key: string, limit: number) => void;
  onToggle: (key: string) => void;
}

/** A page shows only these entries, so its tree stays about drawing. */
const PAGE_ROOT_KEYS = ['Contents', 'Resources', 'Annots'];

/** Follows a reference one step: the object it opens, and the trail, owner and path below it. */
const resolveNode = ({ value, owner, path, trail, ancestors }: TreeNodeProps, objects: Map<string, PdfObjectRecord>) => {
  if (value.type !== 'reference') {
    return { ancestors, cycle: false, object: undefined, owner, path, ref: undefined, resolved: value, trail };
  }

  const { ref } = value;
  const object = objects.get(ref);

  return {
    ancestors: [...ancestors, ref],
    cycle: ancestors.includes(ref),
    object,
    owner: ref,
    path: [],
    ref,
    resolved: object?.value,
    trail: [
      ...trail,
      ...path.map((segment) => {
        return { id: owner, label: segment };
      }),
      { id: ref, label: `${ref} obj` },
    ],
  };
};

/** A dictionary's entries as branches, with a page's inherited resources when it has none of its own. */
const dictionaryChildren = (
  entries: Entries,
  object: PdfObjectRecord | undefined,
  objects: Map<string, PdfObjectRecord>,
  pageRoot: boolean
) => {
  const children: TreeChild[] = entries
    .filter((entry) => {
      return !pageRoot || PAGE_ROOT_KEYS.includes(entry.key.replace(/^\//, ''));
    })
    .map((entry) => {
      const name = entry.key.replace(/^\//, '');
      const target = entry.value.type === 'reference' ? objects.get(entry.value.ref) : undefined;

      return {
        label: connectionLabel(name, !!target && !!resourceKind(target)),
        segment: `/${name}`,
        value: entry.value,
      };
    });

  if (
    !pageRoot ||
    !object ||
    children.some((child) => {
      return child.segment === '/Resources';
    })
  ) {
    return children;
  }

  const resources = effectiveResources(object, objects);

  if (resources) {
    children.push({
      inherited: true,
      label: 'Resources · /Resources (inherited)',
      owner: resources.inheritedFrom,
      segment: '/Resources',
      value: resources.value,
    });
  }

  return children;
};

const nodeChildren = (
  resolved: PdfValue | undefined,
  object: PdfObjectRecord | undefined,
  objects: Map<string, PdfObjectRecord>,
  pageRoot: boolean
): TreeChild[] => {
  if (!resolved) {
    return [];
  }

  if (dictionary(resolved) && 'entries' in resolved) {
    return dictionaryChildren(resolved.entries, object, objects, pageRoot);
  }

  if (resolved.type === 'array') {
    return resolved.items.map((item, index) => {
      return { label: `[${index}]`, segment: `[${index}]`, value: item };
    });
  }

  return [];
};

/** What an object's name leaves out, the object's kind when the row has no name, or a direct value's text. */
const kindDetail = ({ object, ref, resolved }: ReturnType<typeof resolveNode>, title: ObjectTitle | undefined) => {
  if (object) {
    const type = title ? title.type : object.kind;

    return title && resourceKind(object) === 'Font' ? typeLabel(object.label) : type;
  }

  return !ref && resolved && !dictionary(resolved) && resolved.type !== 'array' ? resolved.text : '';
};

/** The child's props: an inherited branch starts a new path in the object it is inherited from. */
const childNode = (child: TreeChild, index: number, parent: { key: string; owner: string; path: string[]; trail: ExplorationStep[] }) => {
  return {
    label: child.label,
    nodeKey: `${parent.key}/${index}`,
    owner: child.owner ?? parent.owner,
    path: child.inherited ? [child.segment] : [...parent.path, child.segment],
    trail: child.inherited ? [...parent.trail, { id: child.owner!, label: `Inherited from ${child.owner} obj` }] : parent.trail,
    value: child.value,
  };
};

/** A direct page's place isn't a reference, so it has no `R`. */
const MissingObjectId = ({ id }: { id: string }) => {
  return <code className="text-caption text-muted-foreground">{directPageOwner(id) ? id : `${id} R`}</code>;
};

/** What a resource is, then the name the page's content uses for it, or its place in an array. */
const ResourceLabel = ({ label, name }: { label: string; name: string }) => {
  return (
    <>
      {/* Stacked accents can be taller than the row. */}
      <ObjectName className="overflow-clip">{name}</ObjectName>
      <span className="overflow-clip font-mono">{label}</span>
    </>
  );
};

const toggleLabel = (expanded: boolean, title: ObjectTitle | undefined, label: string, refId: string | undefined) => {
  return [expanded ? 'Collapse' : 'Expand', title?.name, label, refId].filter(Boolean).join(' ');
};

const NodeRow = ({
  expanded,
  label,
  nodeKey,
  object,
  page,
  refId,
  selectTrail,
  title,
  tree,
  onToggle,
}: {
  expanded: boolean;
  label: string;
  nodeKey: string;
  object: PdfObjectRecord | undefined;
  page: number | undefined;
  refId: string | undefined;
  selectTrail: ExplorationStep[];
  /** What the row's object is, unless the label says it. */
  title: ObjectTitle | undefined;
  tree: TreeContext;
  onToggle?: () => void;
}) => {
  // A page listed more than once has a row for each number, and only the one that was opened is selected.
  const selected = !!refId && tree.selectedId === refId && (page === undefined || page === tree.selectedPage);
  const tabStop = tree.tabStop === nodeKey;

  return (
    <div
      className={cn(
        'flex min-h-7.5 items-center rounded-[5px] hover:bg-accent narrow:min-h-11',
        selected && 'bg-accent [outline:1px_solid_var(--border)] [outline-offset:-1px]'
      )}
    >
      <NodeToggle expanded={expanded} label={toggleLabel(expanded, title, label, refId)} tabStop={tabStop} onToggle={onToggle} />
      {refId && object ? (
        <NodeLabel
          current={selected}
          tabStop={tabStop}
          onSelect={() => {
            return tree.onNavigate(nodeKey, refId, selectTrail);
          }}
        >
          {title ? <ResourceLabel label={label} name={title.name} /> : <span>{label}</span>}
          <code className="text-caption text-muted-foreground in-aria-[current=true]:text-accent-foreground">{refId} obj</code>
        </NodeLabel>
      ) : (
        <NodeLabel tabStop={tabStop}>
          <span>{label}</span>
          {refId && <MissingObjectId id={refId} />}
        </NodeLabel>
      )}
    </div>
  );
};

const NodeChildren = ({
  branches,
  nodeKey,
  parent,
  tree,
  ...node
}: {
  branches: TreeChild[];
  nodeKey: string;
  parent: { owner: string; path: string[]; trail: ExplorationStep[] };
  tree: TreeContext;
  ancestors: string[];
  depth: number;
}) => {
  const limit = tree.state.limits[nodeKey] ?? 50;
  const focus = useRevealedItemFocus<HTMLLIElement>(limit, branches.length);
  const moreKey = `${nodeKey}/more`;

  return (
    <ul className="ml-2.5 border-l pl-1.75">
      {branches.slice(0, limit).map((child, index) => {
        const props = childNode(child, index, { ...parent, key: nodeKey });

        return (
          <PageTreeNode
            key={props.nodeKey}
            {...props}
            {...focus.itemProps(index)}
            ancestors={node.ancestors}
            depth={node.depth + 1}
            tree={tree}
          />
        );
      })}
      {branches.length > limit && (
        <li data-tree-row={moreKey}>
          <ShowMoreButton
            tabStop={tree.tabStop === moreKey}
            onClick={() => {
              focus.showMore(limit + 50);

              return tree.onShowMore(nodeKey, limit + 50);
            }}
          >
            Show {Math.min(50, branches.length - limit)} more {branches.length - limit === 1 ? 'entry' : 'entries'}
          </ShowMoreButton>
        </li>
      )}
    </ul>
  );
};

const missingObject = (ref: string) => {
  const owner = directPageOwner(ref);

  return owner ? `Written directly in ${owner} obj, so it has no object to open` : 'Unavailable reference';
};

/** A page's label already says that it's a page. */
const pageDetail = (object: PdfObjectRecord | undefined) => {
  return object?.kind === 'Page' ? '' : (object?.kind ?? '');
};

const nodeDetails = (node: ReturnType<typeof resolveNode>, title: ObjectTitle | undefined, bounded: boolean, pageRoot: boolean) => {
  const { cycle, object, ref } = node;

  return [
    pageRoot ? pageDetail(object) : kindDetail(node, title),
    cycle ? 'Already in this path' : '',
    ref && !object ? missingObject(ref) : '',
    bounded ? 'Expansion limit · inspect the containing object to continue' : '',
    object && object.referencedBy.length > 1 && !pageRoot ? 'Shared reference' : '',
  ]
    .filter(Boolean)
    .join(' · ');
};

const nodeModel = (node: TreeNodeProps, tree: TreeContext) => {
  const pageRoot = node.page !== undefined;
  const resolved = resolveNode(node, tree.objects);
  const branches = resolved.cycle ? [] : nodeChildren(resolved.resolved, resolved.object, tree.objects, pageRoot);
  const bounded = node.depth >= 6 && branches.length > 0;
  const expandable = branches.length > 0 && !bounded;
  // A page's label and one such as "Fonts · /Font" say what the row is. A resource's own name or a place in an array doesn't.
  const title = resolved.object && /^[/[]/.test(node.label) ? linkedName(resolved.ref!, { ...tree, trail: resolved.trail }) : undefined;

  return {
    // A page starts a fresh trail, so its branches lead back to the page rather than to the page tree.
    branchTrail: pageRoot ? [{ id: resolved.ref!, label: node.label, page: node.page }] : resolved.trail,
    branches,
    details: nodeDetails(resolved, title, bounded, pageRoot),
    emptyPage: pageRoot && !!resolved.object && !branches.length,
    expandable,
    open: expandable && tree.state.expanded.has(node.nodeKey),
    resolved,
    title,
  };
};

const PageTreeNode = ({
  gap,
  pageCount,
  ref,
  tabIndex,
  tree,
  ...node
}: TreeNodeProps & NodeFocusProps & ListedPageProps & { tree: TreeContext }) => {
  const { branches, branchTrail, details, emptyPage, expandable, open, resolved, title } = nodeModel(node, tree);

  return (
    <li
      ref={ref}
      tabIndex={tabIndex}
      style={gap ? { marginTop: gap } : undefined}
      aria-posinset={node.page}
      aria-setsize={pageCount}
      data-tree-row={node.nodeKey}
      // A second line's margin would stick out below the row, and measuring the row would miss it.
      className={cn(
        'flow-root',
        'focus-visible:rounded-[4px]',
        'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring'
      )}
    >
      <NodeRow
        expanded={tree.state.expanded.has(node.nodeKey)}
        label={node.label}
        nodeKey={node.nodeKey}
        object={resolved.object}
        page={node.page}
        refId={resolved.ref}
        selectTrail={branchTrail}
        title={title}
        tree={tree}
        onToggle={
          expandable
            ? () => {
                return tree.onToggle(node.nodeKey);
              }
            : undefined
        }
      />
      {details && <NodeDetail>{details}</NodeDetail>}
      {open && (
        <NodeChildren
          ancestors={resolved.ancestors}
          branches={branches}
          depth={node.depth}
          nodeKey={node.nodeKey}
          parent={{ owner: resolved.owner, path: resolved.path, trail: branchTrail }}
          tree={tree}
        />
      )}
      {emptyPage && <NodeDetail>No content, resources, or annotations found in this page dictionary.</NodeDetail>}
    </li>
  );
};

/** A page at the top of the tree. Its node key, like every branch's, is its position, which the expanded state and limits use. */
const pageNode = (id: string, index: number): TreeNodeProps => {
  return {
    ancestors: [],
    depth: 0,
    label: `Page ${index + 1}`,
    nodeKey: `page-${index}`,
    owner: id,
    page: index + 1,
    path: [],
    trail: [],
    value: { ref: id, text: `${id} R`, type: 'reference' },
  };
};

const NoPages = ({ locked }: { locked: boolean }) => {
  return (
    <p className="px-2 py-4 text-xs text-muted-foreground">
      {locked ? 'Object inspection is locked.' : 'No pages available in the indexed structure.'}
    </p>
  );
};

/** Names the open object, and the page number it was opened under. */
const openKey = (id: string | null, page: number | undefined) => {
  return `${id} ${page}`;
};

export const PageTree = ({
  document,
  focusedRef,
  objects,
  revealed,
  selectedId,
  selectedPage,
  state,
  onStateChange,
  onNavigate,
}: {
  document: PdfDocumentInfo;
  /** Set while a row has focus. */
  focusedRef: RefObject<boolean>;
  objects: Map<string, PdfObjectRecord>;
  /** A page to scroll to, even if it's the one already open. */
  revealed: RevealedPage | null;
  selectedId: string | null;
  selectedPage: number | undefined;
  state: PageTreeState;
  onStateChange: (state: PageTreeState) => void;
  onNavigate: (id: string, trail: ExplorationStep[]) => void;
}) => {
  const count = document.pages.length;
  const pages = usePageWindow(count);
  const focus = useTreeFocus({
    count,
    expanded: state.expanded,
    focusedRef,
    followScroll: pages.followScroll,
    navRef: pages.navRef,
    open: openKey(selectedId, selectedPage),
    openPage: selectedPage,
    topRow: pages.topRow,
  });
  const openedHere = useRef<number>(undefined);
  const tree: TreeContext = {
    objects,
    onNavigate: (nodeKey, id, trail) => {
      const page = pageNumberOf(id, document.pages, trail);

      openedHere.current = page;
      focus.holdRow(nodeKey, openKey(id, page));
      onNavigate(id, trail);
    },
    onShowMore: (key, limit) => {
      // The first new row, which takes the button's place.
      focus.holdPressedRow(`${key}/${limit - 50}`);

      return onStateChange({ ...state, limits: { ...state.limits, [key]: limit } });
    },
    onToggle: (key) => {
      const expanded = new Set(state.expanded);

      if (expanded.has(key)) {
        expanded.delete(key);
      } else {
        expanded.add(key);
      }

      focus.holdPressedRow(key);
      onStateChange({ ...state, expanded });
    },
    pages: document.pages,
    selectedId,
    selectedPage,
    state,
    tabStop: focus.tabStop,
  };
  // The open page is always drawn, so it can be scrolled to and is marked for assistive technology wherever the list is.
  const groups = drawnGroups(count, pages.view, selectedPage ? [selectedPage - 1, ...focus.kept] : focus.kept);

  const scrollToPage = useEffectEvent((page: number) => {
    // The page's own line, since its branches can be taller than the list.
    const row = pages.listRef.current?.querySelector(`[data-tree-row="page-${page - 1}"]`)?.firstElementChild;

    if (row) {
      row.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      pages.followScroll();
    }
  });

  useLayoutEffect(() => {
    // A row the reader pressed in the list stays where it is.
    if (selectedPage && openedHere.current !== selectedPage) {
      scrollToPage(selectedPage);
    }

    openedHere.current = undefined;
  }, [selectedPage]);

  useLayoutEffect(() => {
    if (revealed) {
      scrollToPage(revealed.page);
    }
  }, [revealed]);

  return (
    <nav
      ref={pages.navRef}
      className="min-h-50 flex-1 overflow-auto px-2 pb-3 outline-none [overflow-anchor:none] narrow:min-h-60"
      data-keeps-place
      aria-label="Page relationships"
      // Firefox makes every scroll area a tab stop of its own without this.
      tabIndex={-1}
      onScroll={pages.onScroll}
      {...focus.listProps}
    >
      {count > 0 ? (
        <ul
          ref={pages.listRef}
          aria-label="Pages. Use the up and down arrow keys to move, right and left to expand and collapse, and Enter to open."
          style={{ paddingBottom: groupsHeight(count, pages.heights, groups.at(-1)! + 1, Infinity) }}
        >
          {groups.flatMap((group, order) => {
            const start = group * PAGE_GROUP;
            const gap = groupsHeight(count, pages.heights, order ? groups[order - 1] + 1 : 0, group);

            return document.pages.slice(start, start + PAGE_GROUP).map((id, index) => {
              const root = pageNode(id, start + index);

              return <PageTreeNode key={root.nodeKey} {...root} gap={index ? 0 : gap} pageCount={count} tree={tree} />;
            });
          })}
        </ul>
      ) : (
        <NoPages locked={document.locked} />
      )}
    </nav>
  );
};

const dictionary = (value: PdfValue) => {
  return value.type === 'dictionary' || value.type === 'stream';
};

/** A new object each time, so that opening the same page again scrolls to it again. */
export interface RevealedPage {
  page: number;
}

export interface PageTreeState {
  expanded: Set<string>;
  limits: Record<string, number>;
}
