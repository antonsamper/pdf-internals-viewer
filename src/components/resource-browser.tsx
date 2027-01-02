import type { ReactNode } from 'react';

import { ArrowDownWideNarrow, Image as ImageIcon, Paperclip, Type, Shapes, Layers } from 'lucide-react';
import { useEffect, useId, useMemo, useState } from 'react';

import type { ResourceOrder } from '@/components/workspace/use-resource-filter';
import type { DrawnImages, DrawnSize, ReadDraws } from '@/lib/pdf/drawn-images';
import type { ResourceCategory, ResourceEntry } from '@/lib/pdf/resource-catalog';
import type { ExtractStream, PdfDocumentInfo, PdfObjectRecord, StreamResult } from '@/lib/pdf/types';
import type { ScrollPosition } from '@/lib/scroll-restoration';
import type { ListExpansion } from '@/lib/use-list-expansion';

import { AttachmentGapNote, AttachmentNote, DownloadLimitText } from '@/components/attachment-gap-note';
import { EmbeddedDownloads } from '@/components/embedded-downloads';
import { ImageDownload } from '@/components/image-download';
import { FilterButton } from '@/components/inspector/filter-button';
import { PaneScrollArea } from '@/components/inspector/pane';
import { ReferenceButton } from '@/components/inspector/reference-button';
import { ResourcePages } from '@/components/resource-pages';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { fileSize } from '@/lib/file-size';
import { resourceName } from '@/lib/object-names';
import { visibleStoredName } from '@/lib/pdf/downloads';
import { drawnImagesOf } from '@/lib/pdf/drawn-images';
import { property } from '@/lib/pdf/navigation';
import { plural } from '@/lib/pdf/plural';
import { resourcePageAccess } from '@/lib/pdf/resource-tools';
import {
  drawnSizeText,
  fontEmbedding,
  imageSize,
  isImageMask,
  lacksLetters,
  matchingResources,
  sharedWith,
  storedSize,
  storedTotals,
} from '@/lib/resource-list';
import { useScrollRestoration } from '@/lib/scroll-restoration';
import { useRevealedItemFocus } from '@/lib/use-list-focus';
import { useVisible } from '@/lib/use-visible';
import { cn } from '@/lib/utils';

/** Only a name or string can hide characters. The text of an array or dictionary has line breaks of its own, which collapse to spaces. */
const detail = function detail(object: PdfObjectRecord, key: string) {
  const value = property(object.value, key);

  if (value?.type === 'name' || value?.type === 'string') {
    return visibleStoredName(value.text);
  }

  return value?.text ?? 'Not specified';
};

/** `bdi` keeps right-to-left letters in a font name from reordering the punctuation around them. */
const ResourceTitle = ({ id, title }: { id: string; title: string }) => {
  return (
    <h2 id={id} className="min-w-0 text-small leading-[calc(1.25/0.875)] font-[550] [overflow-wrap:anywhere]">
      <bdi className="whitespace-pre-wrap">{title}</bdi>
    </h2>
  );
};

/** The same words on every card, so the size in the PDF isn't taken for that of a download. */
export const StoredSize = ({ shared, size }: { shared: number; size: ReturnType<typeof storedSize> }) => {
  if (size === undefined) {
    return null;
  }

  return (
    <p className="mt-1 text-xs tabular-nums">
      {size === 'unknown' ? 'Size in the PDF not known' : `Takes up ${fileSize(size)} in the PDF`}
      {shared > 0 && `, shared with ${plural(shared, 'other resource')}`}
    </p>
  );
};

/** How large the pages draw an image. It's worked out while the card is in view, and takes up the same space before and after. */
const DrawnSizeLine = ({ access, id, images }: { access: ReturnType<typeof resourcePageAccess>; id: string; images: DrawnImages }) => {
  const { ref, visible } = useVisible(true);
  const [text, setText] = useState<string>();
  // A page that isn't known to list the image could draw it larger.
  const pages = access.incomplete ? undefined : access.pages.get(id);

  useEffect(() => {
    if (!visible || text) {
      return;
    }

    const card = new AbortController();

    const show = (size?: DrawnSize | null) => {
      if (!card.signal.aborted) {
        setText(drawnSizeText(size));
      }
    };

    images.size(id, pages ?? [], card.signal).then(show, () => {
      show();
    });

    return () => {
      card.abort();
    };
  }, [id, images, pages, text, visible]);

  return (
    <div ref={ref} className="mt-1 grid text-xs tabular-nums *:[grid-area:1/1]">
      <p className={cn(!text && 'text-muted-foreground')}>{text ?? 'Working out its drawn size…'}</p>
      <p className="invisible">Drawn 88.88 inches (8,888 mm) wide on page 8,888, 8,888 pixels per inch</p>
    </div>
  );
};

const FontSummary = ({ object, objectMap }: { object: PdfObjectRecord; objectMap: Map<string, PdfObjectRecord> }) => {
  return (
    <div className="mt-1 text-small">
      <p>{fontEmbedding(object, objectMap)}</p>
      {lacksLetters(object, objectMap) && (
        <p className="mt-1">No record of which letters it draws, so its text may copy or search wrongly</p>
      )}
    </div>
  );
};

const FontDetail = ({ children, label }: { children: ReactNode; label: string }) => {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="font-mono text-small leading-[inherit] break-all">{children}</dd>
    </>
  );
};

/** The title already gives a valid size, so the stored values show only when they don't make one. */
const ImageDetails = ({ object, objectMap }: { object: PdfObjectRecord; objectMap: Map<string, PdfObjectRecord> }) => {
  const parts = imageSize(object, objectMap).problem ? [`Width: ${detail(object, 'Width')}`, `Height: ${detail(object, 'Height')}`] : [];

  if (isImageMask(object, objectMap)) {
    parts.push('Painted in the page’s current colour');
  } else {
    parts.push(detail(object, 'ColorSpace'), `${detail(object, 'BitsPerComponent')} bits/component`);
  }

  return <p className="mt-2 text-xs [overflow-wrap:anywhere]">{parts.join(' · ')}</p>;
};

/**
 * Notes on what the attachment and font lists may leave out. The gap note also shows under All, where an empty Attachments count is
 * visible, and the limit note under Fonts, as the download limit cuts font files too.
 */
const AttachmentNotes = ({
  category,
  gaps,
  truncated,
  onNavigate,
}: {
  category: ResourceCategory;
  gaps: string[];
  truncated: boolean;
  onNavigate: (id: string) => void;
}) => {
  return (
    <>
      {truncated && (category === 'All' || category === 'Attachment' || category === 'Font') && (
        <AttachmentNote role="note">
          <DownloadLimitText />
        </AttachmentNote>
      )}
      {(category === 'All' || category === 'Attachment') && gaps.length > 0 && <AttachmentGapNote gaps={gaps} onNavigate={onNavigate} />}
      {category === 'Attachment' && (
        <AttachmentNote>Attachments found in indexed objects. Unavailable or unparsed objects may contain other files.</AttachmentNote>
      )}
    </>
  );
};

export const ResourceBrowser = function ResourceBrowser({
  scrollPositionRef,
  limit,
  onLimitChange,
  listExpansion,
  document,
  objectMap,
  extractStream,
  extractImage,
  readDraws,
  resources,
  attachmentGaps,
  incomplete,
  downloadsTruncated,
  category,
  onCategoryChange,
  filter,
  onFilterChange,
  order,
  onNavigate,
}: {
  scrollPositionRef: ScrollPosition;
  limit: number;
  onLimitChange: (limit: number) => void;
  /** How far each resource's downloads and page links are expanded in this visit. */
  listExpansion?: ListExpansion;
  document: PdfDocumentInfo;
  objectMap: Map<string, PdfObjectRecord>;
  extractStream: ExtractStream;
  extractImage: (id: string) => Promise<StreamResult>;
  readDraws: ReadDraws;
  resources: ResourceEntry[];
  /** Objects where attachments may be missing. See `AttachmentScan`. */
  attachmentGaps: string[];
  /** Whether the file may hold attachments that aren't listed, when the list shows only those. */
  incomplete: boolean;
  downloadsTruncated: boolean;
  category: ResourceCategory;
  onCategoryChange: (category: ResourceCategory) => void;
  filter: string;
  onFilterChange: (filter: string) => void;
  order: ResourceOrder;
  onNavigate: (id: string, page?: number) => void;
}) {
  const scroll = useScrollRestoration(scrollPositionRef);
  const access = useMemo(() => {
    return resourcePageAccess(document, objectMap);
  }, [document, objectMap]);
  const images = drawnImagesOf({ document, objects: objectMap, readDraws });
  const matching = useMemo(() => {
    return matchingResources(resources, objectMap, category, filter);
  }, [resources, objectMap, category, filter]);
  const { users } = useMemo(() => {
    return storedTotals(resources, objectMap);
  }, [resources, objectMap]);
  const titleId = useId();
  const focus = useRevealedItemFocus<HTMLElement>(limit, matching.length);

  return (
    <PaneScrollArea {...scroll} role="region" aria-label="Visual resource browser" className="p-5">
      <h1 className="mb-2 text-xl font-medium">Resources</h1>
      <p className="mb-4 max-w-prose text-xs leading-relaxed text-muted-foreground">
        Find fonts, attachments, images, and reusable forms. Download embedded files directly, or open an object for a closer look. Page
        links show where a resource is available, including inherited and nested resources; they do not prove it is drawn on the page. Image
        previews load automatically as you scroll. Pixels per inch says how many of an image’s pixels fit in an inch of the page where it is
        drawn largest. Print often uses 300.
      </p>
      <div className="mt-4.5 mb-3.5 flex flex-wrap gap-1.5" role="group" aria-label="Resource categories">
        {(
          [
            ['All', 'All', Layers],
            ['Font', 'Fonts', Type],
            ['Attachment', 'Attachments', Paperclip],
            ['Image', 'Images', ImageIcon],
            ['Form', 'Forms', Shapes],
          ] as const
        ).map(([value, label, icon]) => {
          return (
            <FilterButton
              key={value}
              active={category === value}
              count={resources
                .filter((entry) => {
                  return value === 'All' || entry.kind === value;
                })
                .length.toLocaleString('en-US')}
              icon={icon}
              onClick={() => {
                onCategoryChange(value);
                onLimitChange(50);
              }}
            >
              {label}
            </FilterButton>
          );
        })}
      </div>
      <Input
        aria-label="Filter resources"
        placeholder="Search by filename, font name, or object ID…"
        value={filter}
        onChange={(event) => {
          onFilterChange(event.target.value);
          onLimitChange(50);
        }}
      />
      {filter && (
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            onFilterChange('');
            onLimitChange(50);
          }}
        >
          Clear search
        </Button>
      )}
      <div className="my-3 flex items-center justify-between gap-3">
        <p className="text-xs text-muted-foreground" role="status">
          {plural(matching.length, 'resource')}
          {incomplete && ' · Check incomplete, so there may be more'}
          {access.incomplete
            ? ' · Some page-resource links may be missing: an inspection limit was reached or references were unavailable.'
            : ''}
        </p>
        <Button
          variant={order.largestFirst ? 'secondary' : 'outline'}
          size="sm"
          className="narrow:tap-area"
          aria-pressed={order.largestFirst}
          onClick={() => {
            order.change(!order.largestFirst);
            onLimitChange(50);
          }}
        >
          <ArrowDownWideNarrow aria-hidden="true" size={14} />
          Largest first
        </Button>
      </div>
      <AttachmentNotes category={category} gaps={attachmentGaps} truncated={downloadsTruncated} onNavigate={onNavigate} />
      <div className="divide-y">
        {matching.slice(0, limit).map((entry, index) => {
          const { object, inner, kind, downloads } = entry;
          const heading = `${titleId}-${index}`;

          return (
            <article
              // An image or form with associated files is listed as an attachment too.
              key={`${kind} ${object.id}`}
              {...focus.itemProps(index)}
              aria-labelledby={`${heading} ${heading}-number`}
              aria-describedby={`${heading}-label`}
              className={cn(
                'min-w-0 py-4',
                'focus-visible:rounded-[4px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring'
              )}
            >
              <div className="flex flex-wrap items-center gap-2">
                <ResourceTitle id={heading} title={resourceName(entry, objectMap).name} />
                <ReferenceButton
                  id={`${heading}-number`}
                  onClick={() => {
                    return onNavigate(object.id);
                  }}
                >
                  {object.id} obj
                </ReferenceButton>
              </div>
              {kind === 'Font' && <FontSummary object={object} objectMap={objectMap} />}
              <p id={`${heading}-label`} className="mt-1 text-xs break-words text-muted-foreground">
                {kind === 'Attachment' && 'Attachment · '}
                {visibleStoredName(object.label)}
              </p>
              <StoredSize shared={sharedWith(entry, objectMap, users)} size={storedSize(entry, objectMap)} />
              {downloads.length > 0 && (
                <EmbeddedDownloads
                  className="mx-0 my-3"
                  object={object}
                  assets={downloads}
                  expansion={listExpansion}
                  extractStream={extractStream}
                />
              )}
              {kind === 'Font' ? (
                <dl className="my-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs narrow:mb-4">
                  <FontDetail label="Base font">{detail(object, 'BaseFont')}</FontDetail>
                  <FontDetail label="Subtype">{detail(object, 'Subtype')}</FontDetail>
                  <FontDetail label="Encoding">{detail(object, 'Encoding')}</FontDetail>
                  {inner && (
                    <FontDetail label="Inner font">
                      <ReferenceButton
                        className="narrow:tap-area"
                        onClick={() => {
                          onNavigate(inner);
                        }}
                      >
                        {inner} obj
                      </ReferenceButton>
                    </FontDetail>
                  )}
                </dl>
              ) : kind === 'Image' ? (
                <>
                  <DrawnSizeLine access={access} id={object.id} images={images} />
                  <ImageDetails object={object} objectMap={objectMap} />
                  <ImageDownload
                    showPreview
                    key={`download-${object.id}`}
                    object={object}
                    objects={objectMap}
                    extractImage={extractImage}
                    extractStream={extractStream}
                  />
                </>
              ) : kind === 'Form' ? (
                <p className="my-3 text-xs text-muted-foreground">
                  A form XObject is a reusable group of drawing instructions. Open the object to inspect those instructions and its
                  resources. Forms are not shown as image thumbnails.
                </p>
              ) : null}
              {kind !== 'Attachment' && (
                <ResourcePages
                  expansion={listExpansion}
                  id={object.id}
                  pages={access.pages.get(object.id) ?? []}
                  onOpenPage={(page) => {
                    onNavigate(document.pages[page - 1], page);
                  }}
                />
              )}
              <p className="mt-2 text-xs text-muted-foreground">
                Open the object to see its dictionary, source location, and original bytes.
              </p>
            </article>
          );
        })}
      </div>
      {!matching.length && (
        <div className="py-6">
          <p className="text-sm text-muted-foreground">
            {resources.length
              ? 'No resources match this filter.'
              : 'No fonts, attachments, images, or forms were identified in the indexed objects.'}
          </p>
          {(category !== 'All' || filter) && (
            <Button
              className="mt-3"
              variant="outline"
              size="sm"
              onClick={() => {
                onFilterChange('');
                onCategoryChange('All');
                onLimitChange(50);
              }}
            >
              Clear filters
            </Button>
          )}
        </div>
      )}
      {matching.length > limit && (
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            focus.showMore(limit + 50);

            onLimitChange(limit + 50);
          }}
        >
          Show 50 more resources
        </Button>
      )}
    </PaneScrollArea>
  );
};
