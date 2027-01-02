import type { ComponentProps, KeyboardEvent, MouseEvent, ReactNode } from 'react';

import { ArrowUpRight, Braces, FileCode2, LoaderCircle } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';

import type { ObjectTitle } from '@/lib/object-names';
import type { EmbeddedDownload } from '@/lib/pdf/downloads';
import type { ExplorationStep, PageListing } from '@/lib/pdf/exploration-trail';
import type { ResourceEntry } from '@/lib/pdf/resource-catalog';
import type { ByteRange, ExtractStream, PdfObjectRecord, PdfValue, StreamResult } from '@/lib/pdf/types';
import type { ScrollPosition } from '@/lib/scroll-restoration';
import type { ListExpansion } from '@/lib/use-list-expansion';

import { DownloadLimitText } from '@/components/attachment-gap-note';
import { ContentStreamView } from '@/components/content-stream-view';
import { CopyMarkdownButton } from '@/components/copy-markdown-button';
import { EmbeddedDownloads } from '@/components/embedded-downloads';
import { ImageDownload } from '@/components/image-download';
import { LoadingMessage } from '@/components/inspector/loading-message';
import { Note } from '@/components/inspector/notes';
import { ObjectName } from '@/components/inspector/object-name';
import { PaneBody, SectionHeading } from '@/components/inspector/pane';
import { PanelBoundary } from '@/components/inspector/panel-boundary';
import { ReferenceButton } from '@/components/inspector/reference-button';
import { SourceCode } from '@/components/inspector/source-code';
import { Warning } from '@/components/inspector/warning';
import { StoredSize } from '@/components/resource-browser';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ValueView } from '@/components/value-view';
import { byteLabel } from '@/lib/file-size';
import { linkedName, referencedName } from '@/lib/object-names';
import { attachmentScan } from '@/lib/pdf/downloads';
import { trailPage } from '@/lib/pdf/exploration-trail';
import { MAX_FILTER_CHAIN } from '@/lib/pdf/limits';
import { hasSubtype } from '@/lib/pdf/navigation';
import { INCOMPLETE_RELATIONSHIPS_NOTE, objectRelationships, objectSummary } from '@/lib/pdf/object-context';
import { plural } from '@/lib/pdf/plural';
import { sharedWith, storedSize, storedTotals } from '@/lib/resource-list';
import { useScrollRestoration } from '@/lib/scroll-restoration';
import { useListExpansion } from '@/lib/use-list-expansion';
import { useListFocus } from '@/lib/use-list-focus';
import { cn } from '@/lib/utils';

const ObjectTab = ({ className, ...props }: ComponentProps<typeof TabsTrigger>) => {
  return (
    <TabsTrigger
      className={cn(
        'h-8 flex-initial px-0.75 py-0 text-detail touch:tap-area',
        'data-active:text-brand-purple data-active:after:bg-brand-red data-active:hover:text-brand-purple',
        'dark:data-active:text-brand-purple dark:data-active:hover:text-brand-purple',
        className
      )}
      {...props}
    />
  );
};

/** One side of a relationship link: the referring object, the target or the path between them. */
const RelationshipPart = ({ className, ...props }: ComponentProps<'span'>) => {
  return <span className={cn('inline-flex min-w-0 flex-wrap items-center gap-1', className)} {...props} />;
};

const RelationshipPath = ({ children }: { children: ReactNode }) => {
  return <RelationshipPart className="font-mono text-muted-foreground">{children}</RelationshipPart>;
};

const RelatedObject = ({ id, name, type }: ObjectTitle & { id: string }) => {
  return (
    <RelationshipPart>
      <ObjectName>{name}</ObjectName>
      {type && ` · ${type}`} · <code className="whitespace-nowrap text-reference">{id}</code>
      <ArrowUpRight size={12} />
    </RelationshipPart>
  );
};

const RelationshipLink = ({ children, onClick }: { children: ReactNode; onClick: () => void }) => {
  return (
    <button
      className={cn(
        'flex flex-wrap justify-between gap-x-3 gap-y-1 p-2',
        'rounded-[5px] text-left text-detail leading-[inherit] [overflow-wrap:anywhere]',
        'pointer-coarse:min-h-11 pointer-coarse:content-center',
        'hover:bg-accent'
      )}
      onClick={onClick}
    >
      {children}
    </button>
  );
};

const Relationships = ({ children, count, empty, title }: { children: ReactNode; count: number; empty?: string; title: string }) => {
  return (
    <>
      <SectionHeading className="leading-[inherit]">
        {title} <span className="ml-1.25 text-caption leading-[inherit] text-muted-foreground">{plural(count, 'object')}</span>
      </SectionHeading>
      <div className="grid gap-1" data-relationship-links>
        {children}
        {empty && <p className="text-muted-foreground">{empty}</p>}
      </div>
    </>
  );
};

/** The object's name, then its number, or only the number of an object without a name. */
const ObjectHeading = ({ id, name }: { id: string; name: string | undefined }) => {
  return (
    <h1 className="min-w-0 text-heading font-medium [overflow-wrap:anywhere]">
      {name !== undefined && <ObjectName>{name}</ObjectName>}{' '}
      <span className={cn('font-mono whitespace-nowrap', name !== undefined && 'ml-1 text-small text-muted-foreground')}>
        {id} <span className="text-muted-foreground">obj</span>
      </span>
    </h1>
  );
};

const ObjectHeader = ({
  copy,
  object,
  summary,
  title,
}: {
  copy: Omit<ComponentProps<typeof CopyMarkdownButton>, 'object' | 'summary'>;
  object: PdfObjectRecord;
  summary: string;
  title: ObjectTitle | undefined;
}) => {
  return (
    <header className="px-5.5 pt-5.75 pb-3.75 max-w480:px-4.5 max-w480:pt-5 max-w480:pb-3">
      <div className="flex flex-wrap items-center gap-2.75">
        <div className="flex max-w-full gap-2.75">
          <Braces size={19} className="mt-1 shrink-0" />
          <ObjectHeading id={object.id} name={title?.name} />
        </div>
        <Badge variant="secondary" className="rounded-[4px] text-caption leading-[calc(4/3)]">
          {object.kind}
        </Badge>
        <CopyMarkdownButton key={object.id} object={object} summary={summary} {...copy} />
      </div>
      <p className="mt-2 text-detail text-muted-foreground">{object.label}</p>
      <p className="mt-2.5 max-w-[65ch] text-small leading-[1.65] text-foreground" data-object-explanation>
        {summary}
      </p>
    </header>
  );
};

const ProvenanceNote = ({ object, onNavigate }: { object: PdfObjectRecord; onNavigate: (id: string) => void }) => {
  return (
    <div
      className={cn(
        'flex items-start gap-1.75 px-5.5 pb-4.5',
        'text-caption leading-[1.7] text-muted-foreground',
        'max-w480:px-4.5 max-w480:pb-4'
      )}
      data-provenance
    >
      <FileCode2 size={14} className="mt-0.5 shrink-0 text-brand-orange-ink" />
      {object.provenance.type === 'file' ? (
        <span>
          Original file ·{' '}
          <code className="text-caption leading-[inherit]">0x{object.provenance.range.start.toString(16).toUpperCase()}</code> ·{' '}
          {byteLabel(object.provenance.range.end - object.provenance.range.start)}
        </span>
      ) : object.provenance.type === 'decoded' ? (
        <span>
          Decoded object stream{' '}
          <ReferenceButton
            onClick={() => {
              if (object.provenance.type === 'decoded') {
                onNavigate(object.provenance.containerId);
              }
            }}
          >
            {object.provenance.containerId}
            <ArrowUpRight size={12} />
          </ReferenceButton>{' '}
          · offset {object.provenance.range.start}
        </span>
      ) : (
        <span>Source location unknown · {object.provenance.reason}</span>
      )}
    </div>
  );
};

// Read-only stand-in when no object set is given, so memoised values keep their identity.
const EMPTY_OBJECTS = new Map<string, PdfObjectRecord>();
const EMPTY_RESOURCES: ResourceEntry[] = [];
const EMPTY_PAGES: string[] = [];

const isStreamTab = (tab: InspectorTab): tab is 'raw' | 'decoded' => {
  return tab === 'raw' || tab === 'decoded';
};

/** The sentence shown in place of a relationship list: paths unavailable, or no relationships at all. */
const emptyRelationships = (links: number, count: number, unavailable: string, none: string) => {
  if (links) {
    return undefined;
  }

  return count ? unavailable : none;
};

const SOURCE_NOTES: Record<PdfObjectRecord['provenance']['type'], string> = {
  decoded: 'Object syntax from its decoded container. These are not original file bytes.',
  file: 'Original object syntax. Use Original bytes to check the exact bytes in the file.',
  unknown: 'Reconstructed from parsed values. The exact syntax in the file is unavailable.',
};

/** Reads the raw or decoded stream for the stream tabs, keeping only the result for the current object and tab. */
const useStreamRead = (object: PdfObjectRecord, tab: InspectorTab, readStream: ObjectInspectorProps['readStream']) => {
  const [state, setState] = useState<{
    object: PdfObjectRecord;
    tab: InspectorTab;
    result?: StreamResult;
    error?: string;
  } | null>(null);

  useEffect(() => {
    if (!object.stream || !isStreamTab(tab)) {
      return;
    }

    let active = true;

    readStream(object.id, tab)
      .then((result) => {
        if (active) {
          setState({ object, result, tab });
        }
      })
      .catch((reason) => {
        if (active) {
          setState({
            error: reason instanceof Error ? reason.message : 'Could not read stream.',
            object,
            tab,
          });
        }
      });

    return () => {
      active = false;
    };
  }, [object, tab, readStream]);

  const current = state?.object === object && state.tab === tab ? state : undefined;

  return { error: current?.error, stream: current?.result };
};

const PageResources = ({
  objectId,
  objects,
  resources,
  onNavigate,
}: {
  objectId: string;
  objects?: Map<string, PdfObjectRecord>;
  resources: NonNullable<ObjectInspectorProps['resources']>;
  onNavigate: ObjectInspectorProps['onNavigate'];
}) => {
  const { inheritedFrom } = resources;

  return (
    <>
      <SectionHeading className="leading-[inherit]">Effective page resources</SectionHeading>
      {inheritedFrom ? (
        <Note>
          Inherited from{' '}
          <ReferenceButton
            onClick={() => {
              return onNavigate(inheritedFrom);
            }}
          >
            {inheritedFrom} R
          </ReferenceButton>
          . The inspector found these resources on an ancestor in the page tree.
        </Note>
      ) : (
        <Note>Defined on this page.</Note>
      )}
      <ValueView
        key={`${objectId}-resources`}
        value={resources.value}
        imageSizes
        onNavigate={
          inheritedFrom
            ? (id) => {
                return onNavigate(id);
              }
            : onNavigate
        }
        objects={objects}
        ancestors={[objectId]}
        path={['/Resources']}
      />
    </>
  );
};

interface RelationshipListProps {
  links: ReturnType<typeof objectRelationships>;
  object: PdfObjectRecord;
  objects: Map<string, PdfObjectRecord>;
  pages: string[];
  repeatedKids?: Int32Array;
  trail?: ExplorationStep[];
}

const OutgoingReferences = ({
  links,
  object,
  objects,
  pages,
  repeatedKids,
  trail,
  onNavigate,
}: RelationshipListProps & Pick<ObjectInspectorProps, 'onNavigate'>) => {
  return (
    <Relationships
      title="References"
      count={object.references.length}
      empty={emptyRelationships(
        links.outgoing.length,
        object.references.length,
        'Reference paths unavailable in the inspected value.',
        'No outgoing references.'
      )}
    >
      {links.outgoing.map((link, index) => {
        return (
          <RelationshipLink
            key={index}
            onClick={() => {
              return onNavigate(link.targetId, link.path);
            }}
          >
            <RelationshipPath>{link.path.join(' → ') || 'Direct reference'}</RelationshipPath>
            <RelatedObject id={`${link.targetId} R`} {...referencedName(link, object, { objects, pages, repeatedKids, trail })} />
          </RelationshipLink>
        );
      })}
    </Relationships>
  );
};

const IncomingReferences = ({
  links,
  object,
  objects,
  pages,
  trail,
  onInspect,
}: RelationshipListProps & Pick<ObjectInspectorProps, 'onInspect'>) => {
  return (
    <Relationships
      title="Referenced by"
      count={object.referencedBy.length}
      empty={emptyRelationships(
        links.incoming.length,
        object.referencedBy.length,
        'Incoming reference paths unavailable in the inspected values.',
        'No incoming references in the indexed object set.'
      )}
    >
      {links.incoming.map((link, index) => {
        return (
          <RelationshipLink
            key={index}
            onClick={() => {
              return onInspect(link.sourceId);
            }}
          >
            <RelatedObject id={`${link.sourceId} obj`} {...linkedName(link.sourceId, { objects, pages, trail })} />
            <RelationshipPath>via {link.path.join(' → ') || 'a direct reference'}</RelationshipPath>
          </RelationshipLink>
        );
      })}
    </Relationships>
  );
};

/** What a stream tab shows: the read error, the bytes (as instructions when decoded), or a loading line. */
const StreamContent = ({ error, mode, stream, ...props }: StreamTabProps & { mode: 'raw' | 'decoded' }) => {
  if (error) {
    return <Warning role="alert">{error}</Warning>;
  }

  if (!stream) {
    return (
      <LoadingMessage>
        <LoaderCircle size={15} className="animate-spin" />
        Reading stream…
      </LoadingMessage>
    );
  }

  return (
    <>
      {stream.error && <Warning role="alert">{stream.error}</Warning>}
      {stream.warning && <Warning>{stream.warning}</Warning>}
      <p className="mb-2.5 text-caption leading-[inherit] text-muted-foreground">
        {byteLabel(stream.bytes.length)}
        {stream.truncated ? ' · display truncated' : ''}
      </p>
      {mode === 'decoded' && props.objects && !stream.error ? (
        <ContentStreamView
          key={props.object.id}
          object={props.object}
          textMatchRanges={props.textMatchRanges}
          stream={stream}
          objects={props.objects}
          pages={props.pages}
          contextPage={props.contextPage}
          onNavigate={props.onNavigate}
          onFollowLink={props.onFollowLink}
        />
      ) : (
        <SourceCode>{stream.text}</SourceCode>
      )}
    </>
  );
};

type StreamTabProps = Pick<ObjectInspectorProps, 'object' | 'objects' | 'textMatchRanges' | 'onFollowLink' | 'onNavigate'> & {
  /** The page the user came through, with the number it was opened under. */
  contextPage?: PageListing;
  error?: string;
  pages: string[];
  stream?: StreamResult;
};

const TAB_NAMES: Record<InspectorTab, string> = { decoded: 'Decoded', properties: 'Properties', raw: 'Raw stream', source: 'Source' };

/** Keeps a failure inside one tab, so the tab list stays usable. The Properties tab offers Source, every other tab Properties. */
const TabBoundary = ({
  children,
  objectId,
  tab,
  onTabChange,
}: Pick<ObjectInspectorProps, 'onTabChange'> & { children: ReactNode; objectId: string; tab: InspectorTab }) => {
  const other = tab === 'properties' ? 'source' : 'properties';

  return (
    <PanelBoundary
      inline
      label={`the ${TAB_NAMES[tab]} tab`}
      resetKey={objectId}
      moveOn={{
        label: `Show ${TAB_NAMES[other].toLowerCase()}`,
        onClick: () => {
          return onTabChange(other);
        },
      }}
    >
      {children}
    </PanelBoundary>
  );
};

/** A stream may list hundreds of thousands of filters, and one text node that long takes seconds to lay out. */
const FilterChain = ({ filters }: { filters: string[] }) => {
  const shown = filters.slice(0, MAX_FILTER_CHAIN);
  const more = filters.length - shown.length;

  return (
    <Badge variant="outline" className="text-micro leading-[calc(4/3)]">
      {shown.join(' → ') || 'No filters'}
      {more > 0 && ` → ${more.toLocaleString('en-US')} more`}
    </Badge>
  );
};

const StreamTab = ({
  filters,
  mode,
  scroll,
  onTabChange,
  ...props
}: StreamTabProps &
  Pick<ObjectInspectorProps, 'onTabChange'> & {
    filters: string[];
    mode: 'raw' | 'decoded';
    scroll: Partial<ReturnType<typeof useScrollRestoration>>;
  }) => {
  return (
    <TabsContent value={mode} render={<PaneBody />} {...scroll}>
      <TabBoundary objectId={props.object.id} tab={mode} onTabChange={onTabChange}>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-detail leading-[inherit]">
          <span>{mode === 'raw' ? 'Stored stream bytes' : 'Decoded stream bytes'}</span>
          <FilterChain filters={filters} />
        </div>
        <Note>
          Each byte is shown as a Latin-1 character. This does not extract text from the rendered page.{' '}
          {mode === 'decoded' && 'Decoded offsets differ from original file offsets.'}
        </Note>
        <StreamContent mode={mode} {...props} />
      </TabBoundary>
    </TabsContent>
  );
};

const nonStreamTab = (tab: InspectorTab) => {
  return isStreamTab(tab) ? 'properties' : tab;
};

const ObjectDownloads = ({
  attachmentGaps,
  downloadIndex,
  downloadsTruncated,
  listExpansion,
  object,
  objects,
  resourceEntries = EMPTY_RESOURCES,
  extractImage,
  extractStream,
}: Pick<
  ObjectInspectorProps,
  | 'attachmentGaps'
  | 'downloadIndex'
  | 'downloadsTruncated'
  | 'listExpansion'
  | 'object'
  | 'resourceEntries'
  | 'extractImage'
  | 'extractStream'
> & {
  objects: Map<string, PdfObjectRecord>;
}) => {
  const scan = useMemo(() => {
    return downloadIndex
      ? { downloads: downloadIndex, gaps: attachmentGaps ?? [], truncated: downloadsTruncated ?? false }
      : attachmentScan(objects);
  }, [objects, downloadIndex, attachmentGaps, downloadsTruncated]);
  const gaps = useMemo(() => {
    return new Set(scan.gaps);
  }, [scan]);
  const assets = scan.downloads.get(object.id) ?? [];
  const isImage = object.stream !== undefined && hasSubtype(object, 'Image');
  const { users } = useMemo(() => {
    return storedTotals(isImage ? resourceEntries : EMPTY_RESOURCES, objects);
  }, [isImage, resourceEntries, objects]);
  const entry: ResourceEntry = { downloads: [], kind: 'Image', object };

  return (
    <>
      {isImage && (
        <div className="mx-5.5 mb-4">
          <StoredSize shared={sharedWith(entry, objects, users)} size={storedSize(entry, objects)} />
          <ImageDownload
            showPreview
            key={object.id}
            object={object}
            objects={objects}
            extractImage={extractImage}
            extractStream={extractStream}
          />
        </div>
      )}
      {assets.length > 0 && (
        <EmbeddedDownloads key={object.id} object={object} assets={assets} expansion={listExpansion} extractStream={extractStream} />
      )}
      {gaps.has(object.id) && (
        <Note className="mx-5.5">
          Attachments may be missing. Part of this object is past the inspection limit, and files stored there directly aren't listed.
        </Note>
      )}
      {scan.truncated && (
        <Note className="mx-5.5">
          <DownloadLimitText />
        </Note>
      )}
    </>
  );
};

const PropertiesContent = ({
  listExpansion,
  links,
  object,
  objects,
  pages,
  repeatedKids,
  trail,
  resources,
  onInspect,
  onNavigate,
}: Omit<RelationshipListProps, 'objects'> &
  Pick<ObjectInspectorProps, 'listExpansion' | 'objects' | 'resources' | 'onInspect' | 'onNavigate'>) => {
  const known = objects ?? EMPTY_OBJECTS;

  return (
    <>
      <ValueView
        key={object.id}
        value={object.value}
        onNavigate={onNavigate}
        expansion={listExpansion}
        objects={objects}
        ancestors={[object.id]}
      />
      <section className="mt-7.5">
        {resources && <PageResources objectId={object.id} objects={objects} resources={resources} onNavigate={onNavigate} />}
        <OutgoingReferences
          links={links}
          object={object}
          objects={known}
          pages={pages}
          repeatedKids={repeatedKids}
          trail={trail}
          onNavigate={onNavigate}
        />
        <IncomingReferences links={links} object={object} objects={known} pages={pages} trail={trail} onInspect={onInspect} />
        {links.incomplete && <Note>{INCOMPLETE_RELATIONSHIPS_NOTE}</Note>}
      </section>
    </>
  );
};

interface ObjectInspectorProps {
  object: PdfObjectRecord;
  /** What lists call the object, when it has a name of its own. */
  title?: ObjectTitle;
  scrollPositionRef: ScrollPosition;
  /** How far long arrays and the warning list are expanded in this visit. */
  listExpansion?: ListExpansion;
  resources?: {
    value: PdfValue;
    inheritedFrom?: string;
  };
  downloadIndex?: Map<string, EmbeddedDownload[]>;
  /** Objects where attachments may be missing, from the same scan as `downloadIndex`. */
  attachmentGaps?: string[];
  /** Whether `downloadIndex` stopped at its row limit. */
  downloadsTruncated?: boolean;
  objects?: Map<string, PdfObjectRecord>;
  pages?: string[];
  repeatedKids?: Int32Array;
  /** Every resource in the document, to tell which ones share their data with an image. */
  resourceEntries?: ResourceEntry[];
  /** How the user got to the object. It gives the number of a page listed more than once. */
  trail?: ExplorationStep[];
  textMatchRanges?: ByteRange[];
  onFollowLink?: (event: MouseEvent<HTMLElement>) => boolean;
  tab: InspectorTab;
  onTabChange: (tab: InspectorTab) => void;
  onNavigate: (id: string, path?: string[]) => void;
  onInspect: (id: string) => void;
  readStream: (id: string, mode: 'raw' | 'decoded') => Promise<StreamResult>;
  extractStream: ExtractStream;
  extractImage: (id: string) => Promise<StreamResult>;
}

const WARNINGS_SHOWN = 5;

/** An object can carry a thousand dangling-reference warnings, so a long list opens collapsed. */
const ObjectWarnings = ({ expansion, warnings }: { expansion?: ListExpansion; warnings: string[] }) => {
  const { store, update } = useListExpansion(expansion);
  const limit = store.warnings ?? WARNINGS_SHOWN;
  const setLimit = (next: number) => {
    update((target) => {
      target.warnings = next;
    });
  };

  // Expanded, the list sits above the tabs, outside their scrolling area, so it scrolls on its own and the tabs stay in view.
  const expanded = limit > WARNINGS_SHOWN;
  const scroll = useScrollRestoration(store.warningsScroll, expanded);
  const focus = useListFocus(warnings.length <= limit, scroll.ref);

  if (!warnings.length) {
    return null;
  }

  return (
    <>
      <div
        ref={scroll.ref}
        onScroll={scroll.onScroll}
        // A scrolling list must be reachable from the keyboard.
        tabIndex={expanded ? 0 : undefined}
        role="group"
        aria-label="Object warnings"
        className={cn(
          'flex flex-col',
          expanded && 'max-h-[40%] min-h-16 overflow-y-auto',
          'focus-visible:rounded-[4px] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring'
        )}
      >
        {warnings.slice(0, limit).map((warning, i) => {
          return <Warning key={i}>{warning}</Warning>;
        })}
      </div>
      {warnings.length > limit && (
        <Button
          variant="outline"
          size="sm"
          className="mx-5.5 mb-3 self-start max-w480:mx-4.5"
          onClick={() => {
            focus.expectFocus();
            setLimit(limit + 50);
          }}
        >
          Show more warnings ({(warnings.length - limit).toLocaleString('en-US')} remaining)
        </Button>
      )}
    </>
  );
};

/** Keys that scroll a tab's content. A field uses all of them itself. A button, a link or a summary uses only Space. */
const scrollsTab = ({ altKey, ctrlKey, defaultPrevented, key, metaKey, shiftKey, target }: KeyboardEvent) => {
  const control = (target as Element).closest('button, a, summary, input, select, textarea, [contenteditable]');

  return (
    ['PageDown', 'ArrowDown', ' ', 'End'].includes(key) &&
    !(altKey || ctrlKey || defaultPrevented || metaKey || shiftKey) &&
    (!control || (key !== ' ' && control.matches('button, a, summary')))
  );
};

/** The keys that scroll a tab's content up which WebKit doesn't pass on to the view around it once that content is at its top. */
const scrollsUp = ({ altKey, ctrlKey, defaultPrevented, key, metaKey, shiftKey, target }: KeyboardEvent) => {
  return (
    ['PageUp', 'ArrowUp'].includes(key) &&
    !(altKey || ctrlKey || defaultPrevented || metaKey || shiftKey) &&
    !(target as Element).closest('input, select, textarea, [contenteditable]')
  );
};

/**
 * Restores how far the whole object view is scrolled, which only happens in a pane too short for the heading and tabs. An object
 * opens at its heading even when focus is in a tab, so the first key that would scroll the tab's content brings the tabs into view.
 */
const useObjectViewScroll = (position: ScrollPosition) => {
  const scroll = useScrollRestoration(position);

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const view = event.currentTarget;
    const before = view.scrollTop;
    const panel = (event.target as Element).closest('[role="tabpanel"]');
    const tab = scrollsTab(event) && panel;

    if (panel && scrollsUp(event) && panel.scrollTop < 1 && before >= 1) {
      event.preventDefault();
      view.scrollTop = before - (event.key === 'PageUp' ? view.clientHeight * 0.9 : 40);
    }

    if (tab) {
      tab.scrollIntoView({ block: 'nearest', inline: 'nearest' });

      // Part of a pixel isn't worth a key press.
      if (view.scrollTop - before >= 1) {
        event.preventDefault();
        // End still goes to the end of the content. Chromium can drop its own scroll while this one runs.
        tab.scrollTop = event.key === 'End' ? tab.scrollHeight : tab.scrollTop;
      }
    }
  };

  return { ...scroll, 'data-object-view': '', onKeyDown };
};

export const ObjectInspector = function ObjectInspector({
  object,
  scrollPositionRef,
  listExpansion,
  tab,
  onTabChange,
  onNavigate,
  onInspect,
  readStream,
  extractStream,
  extractImage,
  resources,
  objects,
  downloadIndex,
  attachmentGaps,
  downloadsTruncated,
  pages = EMPTY_PAGES,
  repeatedKids,
  resourceEntries,
  title,
  trail,
  textMatchRanges,
  onFollowLink,
}: ObjectInspectorProps) {
  const known = objects ?? EMPTY_OBJECTS;
  const relationships = useMemo(() => {
    return objectRelationships(object, known);
  }, [object, known]);
  const summary = objectSummary(object, pages, relationships.incoming, known, trail);
  const contextPage = useMemo(() => {
    return trailPage(pages, trail);
  }, [pages, trail]);
  const { error, stream } = useStreamRead(object, tab, readStream);
  // An object without a stream has no stream tabs, so a stream tab carried over from another object falls back to its properties.
  const safeTab = object.stream ? tab : nonStreamTab(tab);
  const scroll = useScrollRestoration(scrollPositionRef, !isStreamTab(safeTab) || Boolean(stream || error));
  const viewScroll = useObjectViewScroll(useListExpansion(listExpansion).store.objectViewScroll);
  const scrollFor = (value: InspectorTab) => {
    return safeTab === value ? scroll : {};
  };

  return (
    <section {...viewScroll} className="flex h-full min-h-0 flex-col overflow-x-hidden overflow-y-auto" aria-label="Object inspector">
      <ObjectHeader
        copy={{ objects: known, pages, readStream, relationships, repeatedKids, trail }}
        object={object}
        summary={summary}
        title={title}
      />
      <ObjectDownloads
        attachmentGaps={attachmentGaps}
        downloadIndex={downloadIndex}
        downloadsTruncated={downloadsTruncated}
        listExpansion={listExpansion}
        object={object}
        objects={known}
        resourceEntries={resourceEntries}
        extractImage={extractImage}
        extractStream={extractStream}
      />
      <ProvenanceNote object={object} onNavigate={onNavigate} />
      <ObjectWarnings key={object.id} expansion={listExpansion} warnings={object.warnings} />
      <Tabs
        value={safeTab}
        onValueChange={(value) => {
          return onTabChange(value as InspectorTab);
        }}
        // When the pane is too short for this, the whole view scrolls. The tabs are never taller than the pane, so Page Down
        // skips no content.
        className="min-h-[min(15rem,100%)] flex-1 gap-0"
      >
        <TabsList
          variant="line"
          className={cn(
            'w-full shrink-0 justify-start gap-3.25 border-b px-4.5 py-0',
            'group-data-horizontal/tabs:h-9.25 touch:group-data-horizontal/tabs:h-11.25'
          )}
        >
          <ObjectTab value="properties">Properties</ObjectTab>
          <ObjectTab value="source">Source</ObjectTab>
          {object.stream && (
            <>
              <ObjectTab value="raw">Raw stream</ObjectTab>
              <ObjectTab value="decoded">Decoded</ObjectTab>
            </>
          )}
        </TabsList>
        <TabsContent value="properties" render={<PaneBody />} {...scrollFor('properties')}>
          <TabBoundary objectId={object.id} tab="properties" onTabChange={onTabChange}>
            <PropertiesContent
              listExpansion={listExpansion}
              links={relationships}
              object={object}
              objects={objects}
              pages={pages}
              repeatedKids={repeatedKids}
              trail={trail}
              resources={resources}
              onInspect={onInspect}
              onNavigate={onNavigate}
            />
          </TabBoundary>
        </TabsContent>
        <TabsContent value="source" render={<PaneBody />} {...scrollFor('source')}>
          <TabBoundary objectId={object.id} tab="source" onTabChange={onTabChange}>
            <Note>{SOURCE_NOTES[object.provenance.type] ?? SOURCE_NOTES.unknown}</Note>
            <SourceCode>{object.source}</SourceCode>
          </TabBoundary>
        </TabsContent>
        {object.stream &&
          (['raw', 'decoded'] as const).map((mode) => {
            return (
              <StreamTab
                key={mode}
                mode={mode}
                filters={object.stream!.filters}
                scroll={scrollFor(mode)}
                contextPage={contextPage}
                error={error}
                object={object}
                objects={objects}
                pages={pages}
                stream={stream}
                textMatchRanges={textMatchRanges}
                onFollowLink={onFollowLink}
                onNavigate={onNavigate}
                onTabChange={onTabChange}
              />
            );
          })}
      </Tabs>
    </section>
  );
};

export type InspectorTab = 'properties' | 'source' | 'raw' | 'decoded';
