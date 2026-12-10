import type { ComponentProps } from 'react';

import { Image as ImageIcon, Paperclip, Type, Shapes, Layers } from 'lucide-react';
import { useMemo } from 'react';

import type { ResourceCategory, ResourceEntry } from '@/lib/pdf/resource-catalog';
import type { PdfDocumentInfo, PdfObjectRecord, StreamResult } from '@/lib/pdf/types';
import type { ScrollPosition } from '@/lib/scroll-restoration';

import { EmbeddedDownloads } from '@/components/embedded-downloads';
import { ImageDownload } from '@/components/image-download';
import { ReferenceButton } from '@/components/inspector/reference-button';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { property } from '@/lib/pdf/navigation';
import { resourcePageAccess } from '@/lib/pdf/resource-tools';
import { useScrollRestoration } from '@/lib/scroll-restoration';
import { cn } from '@/lib/utils';
const detail = function detail(object: PdfObjectRecord, key: string) {
  const value = property(object.value, key);

  return value?.text ?? 'Not specified';
};

/** Objects named in the note before it counts the rest. */
const GAP_OBJECTS_SHOWN = 5;

const AttachmentNote = ({ className, ...props }: ComponentProps<'p'>) => {
  return <p className={cn('mb-3 text-xs leading-relaxed text-muted-foreground', className)} {...props} />;
};

/** Says which objects the attachment scan couldn't read in full, so the attachment list may be short. */
export const AttachmentGapNote = ({ gaps, onNavigate }: { gaps: string[]; onNavigate: (id: string) => void }) => {
  const shown = gaps.slice(0, GAP_OBJECTS_SHOWN);
  const more = gaps.length - shown.length;
  const one = gaps.length === 1;

  return (
    <AttachmentNote role="note">
      Attachments may be missing. {one ? 'Part of object' : 'Parts of objects'}{' '}
      {shown.map((id, index) => {
        return (
          <span key={id}>
            {index > 0 && (index === shown.length - 1 && !more ? ' and ' : ', ')}
            <ReferenceButton
              onClick={() => {
                return onNavigate(id);
              }}
            >
              {id} obj
            </ReferenceButton>
          </span>
        );
      })}
      {more > 0 && ` and ${more.toLocaleString('en-US')} more`} {one ? 'is' : 'are'} past the inspection limit, and files stored there
      directly aren't listed.
    </AttachmentNote>
  );
};

/** Notes on what the attachment list may leave out. The gap note also shows under All, where an empty Attachments count is visible. */
const AttachmentNotes = ({
  category,
  gaps,
  onNavigate,
}: {
  category: ResourceCategory;
  gaps: string[];
  onNavigate: (id: string) => void;
}) => {
  return (
    <>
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
  document,
  objectMap,
  extractStream,
  extractImage,
  resources,
  attachmentGaps,
  category,
  onCategoryChange,
  filter,
  onFilterChange,
  onNavigate,
}: {
  scrollPositionRef: ScrollPosition;
  limit: number;
  onLimitChange: (limit: number) => void;
  document: PdfDocumentInfo;
  objectMap: Map<string, PdfObjectRecord>;
  extractStream: (id: string, purpose?: 'download' | 'size') => Promise<StreamResult>;
  extractImage: (id: string) => Promise<StreamResult>;
  resources: ResourceEntry[];
  /** Objects where attachments may be missing. See `AttachmentScan`. */
  attachmentGaps: string[];
  category: ResourceCategory;
  onCategoryChange: (category: ResourceCategory) => void;
  filter: string;
  onFilterChange: (filter: string) => void;
  onNavigate: (id: string) => void;
}) {
  const scroll = useScrollRestoration(scrollPositionRef);
  const access = useMemo(() => {
    return resourcePageAccess(document, objectMap);
  }, [document, objectMap]);
  const matching = resources.filter(({ object, kind, downloads }) => {
    return (
      (category === 'All' || kind === category) &&
      `${object.id} ${object.label} ${detail(object, 'BaseFont')} ${kind} ${downloads
        .map((asset) => {
          return asset.filename;
        })
        .join(' ')}`
        .toLowerCase()
        .includes(filter.toLowerCase())
    );
  });

  return (
    <section {...scroll} aria-label="Visual resource browser" className="min-h-0 flex-1 overflow-auto p-5">
      <h1 className="mb-2 text-xl font-medium">Resources</h1>
      <p className="mb-4 max-w-prose text-xs leading-relaxed text-muted-foreground">
        Find fonts, attachments, images, and reusable forms. Download embedded files directly, or open an object for a closer look. Page
        links show where a resource is available, including inherited and nested resources; they do not prove it is drawn on the page. Image
        previews load automatically as you scroll.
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
        ).map(([value, label, Icon]) => {
          return (
            <Button
              key={value}
              variant={category === value ? 'secondary' : 'outline'}
              size="sm"
              aria-pressed={category === value}
              onClick={() => {
                onCategoryChange(value);
                onLimitChange(50);
              }}
            >
              <Icon aria-hidden="true" size={14} />
              {label}{' '}
              <span className="rounded-[4px] bg-muted px-1.25 text-caption text-muted-foreground tabular-nums">
                {value === 'All'
                  ? resources.length
                  : resources.filter((entry) => {
                      return entry.kind === value;
                    }).length}
              </span>
            </Button>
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
      <p className="my-3 text-xs text-muted-foreground" role="status">
        {matching.length} resource{matching.length === 1 ? '' : 's'}
        {access.incomplete
          ? ' · Some page-resource links may be missing: an inspection limit was reached or references were unavailable.'
          : ''}
      </p>
      <AttachmentNotes category={category} gaps={attachmentGaps} onNavigate={onNavigate} />
      <div className="divide-y">
        {matching.slice(0, limit).map(({ object, kind, downloads }) => {
          const pages = access.pages.get(object.id) ?? [];

          return (
            <article key={object.id} aria-label={`${kind} ${object.id}`} className="min-w-0 py-4">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-small leading-[calc(1.25/0.875)] font-[550]">{kind}</h2>
                <ReferenceButton
                  onClick={() => {
                    return onNavigate(object.id);
                  }}
                >
                  {object.id} obj
                </ReferenceButton>
              </div>
              <p className="mt-1 text-xs break-words text-muted-foreground">{object.label}</p>
              {downloads.length > 0 && (
                <EmbeddedDownloads className="mx-0 my-3" object={object} assets={downloads} extractStream={extractStream} />
              )}
              {kind === 'Font' ? (
                <>
                  {!downloads.length && <p className="my-3 text-xs text-muted-foreground">No embedded font file available to download.</p>}
                  <dl className="my-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs">
                    <dt className="text-muted-foreground">Base font</dt>
                    <dd className="font-mono text-small leading-[inherit] break-all">{detail(object, 'BaseFont')}</dd>
                    <dt className="text-muted-foreground">Subtype</dt>
                    <dd className="font-mono text-small leading-[inherit] break-all">{detail(object, 'Subtype')}</dd>
                    <dt className="text-muted-foreground">Encoding</dt>
                    <dd className="font-mono text-small leading-[inherit] break-all">{detail(object, 'Encoding')}</dd>
                  </dl>
                </>
              ) : kind === 'Image' ? (
                <>
                  <p className="mt-2 text-xs">
                    {detail(object, 'Width')} × {detail(object, 'Height')} · {detail(object, 'ColorSpace')} ·{' '}
                    {detail(object, 'BitsPerComponent')} bits/component
                  </p>
                  <ImageDownload showPreview key={`download-${object.id}`} object={object} extractImage={extractImage} />
                </>
              ) : kind === 'Form' ? (
                <p className="my-3 text-xs text-muted-foreground">
                  A form XObject is a reusable group of drawing instructions. Open the object to inspect those instructions and its
                  resources. Forms are not shown as image thumbnails.
                </p>
              ) : null}
              {kind !== 'Attachment' && (
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="text-muted-foreground">Available to:</span>
                  {pages.length ? (
                    <>
                      {pages.slice(0, 30).map((page) => {
                        return (
                          <ReferenceButton
                            key={page}
                            onClick={() => {
                              return onNavigate(document.pages[page - 1]);
                            }}
                          >
                            Page {page}
                          </ReferenceButton>
                        );
                      })}
                      {pages.length > 30 && <span className="text-muted-foreground">and {pages.length - 30} more pages</span>}
                    </>
                  ) : (
                    <span className="text-muted-foreground">No page found in the indexed resource paths.</span>
                  )}
                </div>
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
            return onLimitChange(limit + 50);
          }}
        >
          Show 50 more resources
        </Button>
      )}
    </section>
  );
};
