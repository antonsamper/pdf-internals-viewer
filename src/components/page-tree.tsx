import type { ReactNode, Ref } from 'react';

import { ChevronDown, ChevronRight } from 'lucide-react';
import { useLayoutEffect, useRef } from 'react';

import type { ExplorationStep } from '@/lib/pdf/exploration-trail';
import type { PdfDocumentInfo, PdfObjectRecord, PdfValue } from '@/lib/pdf/types';

import { directPageOwner } from '@/lib/pdf/direct-page';
import { connectionLabel } from '@/lib/pdf/name-labels';
import { effectiveResources, property } from '@/lib/pdf/navigation';
import { useRevealedItemFocus } from '@/lib/use-list-focus';
import { cn } from '@/lib/utils';

const NodeDetail = ({ children }: { children: ReactNode }) => {
  return <p className="mr-1.25 mb-1.75 ml-6.5 text-caption [overflow-wrap:anywhere] text-muted-foreground narrow:ml-11">{children}</p>;
};

/** The expand button, or a spacer of the same width when the node has no children. */
const NodeToggle = ({ expanded, label, onToggle }: { expanded: boolean; label: string; onToggle?: () => void }) => {
  return onToggle ? (
    <button
      className={cn(
        'grid min-h-7.5 w-6.5 shrink-0 place-items-center self-stretch',
        'rounded-[4px] focus-visible:-outline-offset-2',
        'narrow:min-h-11 narrow:w-11'
      )}
      aria-label={label}
      aria-expanded={expanded}
      onClick={onToggle}
    >
      {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
    </button>
  ) : (
    <span className="w-6.5 shrink-0 narrow:w-11" />
  );
};

/** A node's label and object number, on one line when they fit: a button when the node opens an object. */
const NodeLabel = ({ children, current, onSelect }: { children: ReactNode; current?: boolean; onSelect?: () => void }) => {
  const className = cn(
    'flex min-w-0 flex-1 flex-wrap content-center items-baseline self-stretch',
    'gap-x-2 py-1.25 pr-1.25 text-left text-detail [overflow-wrap:anywhere]',
    // Rows touch, so the next one would paint over an outline drawn outside this one.
    'focus-visible:-outline-offset-2'
  );

  return onSelect ? (
    <button className={className} aria-current={current ? 'true' : undefined} onClick={onSelect}>
      {children}
    </button>
  ) : (
    <span className={className}>{children}</span>
  );
};

const ShowMoreButton = ({ children, onClick }: { children: ReactNode; onClick: () => void }) => {
  return (
    <button className="m-1.5 p-1.25 text-detail text-reference underline underline-offset-3" onClick={onClick}>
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

/** The focus props `useRevealedItemFocus` gives the first node a Show more click revealed. */
interface NodeFocusProps {
  ref?: Ref<HTMLLIElement>;
  tabIndex?: number;
}

interface TreeContext {
  objects: Map<string, PdfObjectRecord>;
  selectedId: string | null;
  /** The number the selected page was opened under. */
  selectedPage: number | undefined;
  state: PageTreeState;
  onNavigate: (id: string, trail: ExplorationStep[]) => void;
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

      return {
        label: connectionLabel(name),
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

/** The node's own description: the object kind (with a font's name), or a direct value's text. */
const kindDetail = (object: PdfObjectRecord | undefined, ref: string | undefined, resolved: PdfValue | undefined) => {
  if (object) {
    const fontName = property(object.value, 'BaseFont');

    return object.kind === 'Font' && fontName?.type === 'name' ? `${fontName.value} · ${object.label}` : object.kind;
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

const NodeRow = ({
  expanded,
  label,
  object,
  page,
  refId,
  selectTrail,
  tree,
  onToggle,
}: {
  expanded: boolean;
  label: string;
  object: PdfObjectRecord | undefined;
  page: number | undefined;
  refId: string | undefined;
  selectTrail: ExplorationStep[];
  tree: TreeContext;
  onToggle?: () => void;
}) => {
  // A page listed more than once has a row for each number, and only the one that was opened is selected.
  const selected = !!refId && tree.selectedId === refId && (page === undefined || page === tree.selectedPage);

  return (
    <div
      className={cn(
        'flex min-h-7.5 items-center rounded-[5px] hover:bg-accent narrow:min-h-11',
        selected && 'bg-accent [outline:1px_solid_var(--border)] [outline-offset:-1px]'
      )}
    >
      <NodeToggle
        expanded={expanded}
        label={`${expanded ? 'Collapse' : 'Expand'} ${label}${refId ? ` ${refId}` : ''}`}
        onToggle={onToggle}
      />
      {refId && object ? (
        <NodeLabel
          current={selected}
          onSelect={() => {
            return tree.onNavigate(refId, selectTrail);
          }}
        >
          <span>{label}</span>
          <code className="text-caption text-muted-foreground in-aria-[current=true]:text-accent-foreground">{refId} obj</code>
        </NodeLabel>
      ) : (
        <NodeLabel>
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
        <li>
          <ShowMoreButton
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

const nodeDetails = ({ cycle, object, ref, resolved }: ReturnType<typeof resolveNode>, bounded: boolean, pageRoot: boolean) => {
  return [
    pageRoot ? pageDetail(object) : kindDetail(object, ref, resolved),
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

  return {
    // A page starts a fresh trail, so its branches lead back to the page rather than to the page tree.
    branchTrail: pageRoot ? [{ id: resolved.ref!, label: node.label, page: node.page }] : resolved.trail,
    branches,
    details: nodeDetails(resolved, bounded, pageRoot),
    emptyPage: pageRoot && !!resolved.object && !branches.length,
    expandable,
    open: expandable && tree.state.expanded.has(node.nodeKey),
    resolved,
  };
};

const PageTreeNode = ({ ref, tabIndex, tree, ...node }: TreeNodeProps & NodeFocusProps & { tree: TreeContext }) => {
  const { branches, branchTrail, details, emptyPage, expandable, open, resolved } = nodeModel(node, tree);

  return (
    <li
      ref={ref}
      tabIndex={tabIndex}
      className={cn('focus-visible:rounded-[4px]', 'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring')}
    >
      <NodeRow
        expanded={tree.state.expanded.has(node.nodeKey)}
        label={node.label}
        object={resolved.object}
        page={node.page}
        refId={resolved.ref}
        selectTrail={branchTrail}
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

export const PageTree = ({
  document,
  objects,
  revealed,
  selectedId,
  selectedPage,
  state,
  onStateChange,
  onNavigate,
}: {
  document: PdfDocumentInfo;
  objects: Map<string, PdfObjectRecord>;
  /** A page opened by its number, whose row scrolls into view if it's in the list. */
  revealed: RevealedPage | null;
  selectedId: string | null;
  selectedPage: number | undefined;
  state: PageTreeState;
  onStateChange: (state: PageTreeState) => void;
  onNavigate: (id: string, trail: ExplorationStep[]) => void;
}) => {
  const tree: TreeContext = {
    objects,
    onNavigate,
    onShowMore: (key, limit) => {
      return onStateChange({ ...state, limits: { ...state.limits, [key]: limit } });
    },
    onToggle: (key) => {
      const expanded = new Set(state.expanded);

      if (expanded.has(key)) {
        expanded.delete(key);
      } else {
        expanded.add(key);
      }

      onStateChange({ ...state, expanded });
    },
    selectedId,
    selectedPage,
    state,
  };
  // Root pagination is cheap and does not affect expanded branches.
  const rootLimit = state.limits.root ?? 50;
  const focus = useRevealedItemFocus<HTMLLIElement>(rootLimit, document.pages.length);
  const pagesRef = useRef<HTMLUListElement>(null);

  useLayoutEffect(() => {
    if (revealed) {
      // The page's own line, since its branches can be taller than the list.
      pagesRef.current?.children[revealed.page - 1]?.firstElementChild?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }, [revealed]);

  return (
    <nav className="min-h-50 flex-1 overflow-auto px-2 pb-3 narrow:min-h-60" aria-label="Page relationships">
      <ul ref={pagesRef}>
        {document.pages.slice(0, rootLimit).map((id, index) => {
          const root = pageNode(id, index);

          return <PageTreeNode key={root.nodeKey} {...root} {...focus.itemProps(index)} tree={tree} />;
        })}
      </ul>
      {document.pages.length > rootLimit && (
        <ShowMoreButton
          onClick={() => {
            focus.showMore(rootLimit + 50);

            return tree.onShowMore('root', rootLimit + 50);
          }}
        >
          Show {Math.min(50, document.pages.length - rootLimit)} more {document.pages.length - rootLimit === 1 ? 'page' : 'pages'}
        </ShowMoreButton>
      )}
      {!document.pages.length && <NoPages locked={document.locked} />}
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
