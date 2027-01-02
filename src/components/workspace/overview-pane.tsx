import type { ComponentProps, MouseEvent, ReactNode } from 'react';

import { ArrowUpRight, FileCode2, FilePlus2, Files, FolderOpen, Image, LockKeyhole, TriangleAlert } from 'lucide-react';
import { useMemo } from 'react';

import type { ActionKind } from '@/lib/pdf/action-kinds';
import type { PdfActionReport } from '@/lib/pdf/document-actions';
import type { PdfIssue } from '@/lib/pdf/issues';
import type { ResourceCategory, ResourceEntry } from '@/lib/pdf/resource-catalog';
import type { StartXrefPlace } from '@/lib/pdf/start-xref';
import type { ByteRange, PdfDocumentInfo, PdfObjectRecord } from '@/lib/pdf/types';
import type { ScrollPosition } from '@/lib/scroll-restoration';

import { InspectionUnavailable } from '@/components/inspection-unavailable';
import { ActionButton, ActionRow } from '@/components/inspector/actions';
import { CountLink, CountRow } from '@/components/inspector/count-row';
import { IssueNote, Note } from '@/components/inspector/notes';
import { PaneBody, PaneIntro, PaneSubtitle, SectionHeading } from '@/components/inspector/pane';
import { Warning } from '@/components/inspector/warning';
import { IssueSummary } from '@/components/issues-panel';
import { TriageSummary } from '@/components/triage-summary';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ValueView } from '@/components/value-view';
import { fileSize } from '@/lib/file-size';
import { leadingIssue } from '@/lib/pdf/issues';
import { pageRotationSummary } from '@/lib/pdf/page-rotation';
import { plural } from '@/lib/pdf/plural';
import { recoveredTrailerNote } from '@/lib/pdf/recovered-catalog';
import { startXrefPlace } from '@/lib/pdf/start-xref';
import { triageSummary } from '@/lib/pdf/triage';
import { storedTotals } from '@/lib/resource-list';
import { useScrollRestoration } from '@/lib/scroll-restoration';
import { asMinimums, mayMissObjects } from '@/lib/triage-view';
import { cn } from '@/lib/utils';

import type { Section } from './types';
import type { useResourceIndex } from './use-resource-index';

import { OverviewDetails } from './overview-details';
import { OverviewFindings } from './overview-findings';

type Resources = ReturnType<typeof useResourceIndex>;

export interface OverviewPaneProps {
  actionReport: PdfActionReport;
  bytes: Uint8Array;
  document: PdfDocumentInfo | null;
  /** Whether the checks that found nothing are showing. */
  emptyChecksOpen: boolean;
  filename: string;
  inspectionError: string | null;
  issues: PdfIssue[];
  /** The header has room for its own Open button only above 900px. */
  narrow: boolean;
  objectMap: Map<string, PdfObjectRecord>;
  objects: PdfObjectRecord[];
  resources: Resources;
  scrollPositionRef: ScrollPosition;
  section: Section;
  unlockError: string | null;
  unlocking: boolean;
  onCategoryChange: (category: ResourceCategory) => void;
  onEmptyChecksOpenChange: (open: boolean) => void;
  onFilterChange: (filter: string) => void;
  onChooseSection: (section: Section) => void;
  onShowActions: (kind: ActionKind) => void;
  onFollowReference: (id: string, path?: string[]) => void;
  onNavigate: (id: string, tab?: 'properties', section?: Section) => void;
  onOpenFile: () => void;
  onPreview: (event: MouseEvent) => void;
  onSelectRange: (range: ByteRange) => void;
  onShowBytes: () => void;
  onUnlock: (password: string) => void;
}

type DocumentProps = Omit<OverviewPaneProps, 'resources'> & Resources & { document: PdfDocumentInfo };

const hexOffset = (offset: number) => {
  return `0x${offset.toString(16).toUpperCase()}`;
};

const OverviewText = ({ className, ...props }: ComponentProps<'p'>) => {
  return <p className={cn('text-detail leading-[1.8] text-muted-foreground', className)} {...props} />;
};

const Fact = ({ children, className, label }: { children: ReactNode; className?: string; label: string }) => {
  return (
    <div className={cn('flex justify-between gap-3 border-b py-2.75 text-detail', className)}>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="tabular-nums">{children}</dd>
    </div>
  );
};

/** The app shows and saves the contents whatever the file asks, and the owner password lifts it, so this never says what the reader may do. */
const Restrictions = ({ asked }: { asked: string[] }) => {
  return (
    <CountRow
      label="Asks readers not to allow"
      detail="This is a request. Each reader app decides whether to follow it."
      data-restrictions=""
    >
      <ul className="space-y-1.5">
        {asked.map((action) => {
          return <li key={action}>{action}</li>;
        })}
      </ul>
    </CountRow>
  );
};

const DocumentFacts = ({ bytes, document, objectMap, objects }: DocumentProps) => {
  const pageRotation = useMemo(() => {
    return document.locked ? 'Locked' : pageRotationSummary(document.pages, objectMap);
  }, [document, objectMap]);

  return (
    <dl data-document-facts>
      <Fact label="PDF version">
        {document.version}
        {document.catalogVersion ? ` (catalogue ${document.catalogVersion})` : ''}
      </Fact>
      <Fact label="File size">{fileSize(bytes.length)}</Fact>
      <Fact label="Pages">{document.locked ? 'Locked' : document.pages.length.toLocaleString('en-US')}</Fact>
      <Fact label="Page rotation">{pageRotation}</Fact>
      <Fact label="Indirect objects">{document.locked ? 'Locked' : objects.length.toLocaleString('en-US')}</Fact>
      <Fact label="Cross-references">{document.xrefFormat}</Fact>
      <Fact label="Encryption">{document.encrypted ? 'Encrypted' : 'None'}</Fact>
      {document.restrictions && <Restrictions asked={document.restrictions} />}
    </dl>
  );
};

const whatIsHere = ({ pages }: PdfDocumentInfo, objectCount: number) => {
  if (!objectCount) {
    return 'The inspector found no objects, but you can still look at the bytes.';
  }

  return `You can still explore what is here: ${pages.length ? plural(pages.length, 'page') : 'no pages'}, ${plural(objectCount, 'object')}.`;
};

/** Says in the words of the issue in Issues that the file looks cut off or saved as text, before anything that affects. */
const FileCauseNotice = ({ document, issues, objects }: DocumentProps) => {
  const issue = leadingIssue(issues);

  return (
    issue && (
      <Warning className="mb-6.5" render={<div />} data-file-cause="">
        <TriangleAlert size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
        <div className="min-w-0 flex-1 space-y-1.5">
          <p>
            <strong className="font-[550]">{issue.title}.</strong> {issue.summary}
          </p>
          {!document.locked && <p>{whatIsHere(document, objects.length)}</p>}
        </div>
      </Warning>
    )
  );
};

const UnlockForm = ({ unlockError, unlocking, onUnlock }: Pick<OverviewPaneProps, 'unlockError' | 'unlocking' | 'onUnlock'>) => {
  return (
    <form
      className="flex flex-wrap items-end gap-2"
      aria-label="Unlock PDF"
      onSubmit={(event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const password = new FormData(form).get('password') as string;

        onUnlock(password);
      }}
    >
      <div className="min-w-0 flex-1 space-y-1.5">
        <label htmlFor="pdf-password" className="block text-xs font-medium">
          PDF password
        </label>
        <Input
          id="pdf-password"
          name="password"
          type="password"
          className="text-detail leading-[1.65]"
          autoComplete="off"
          disabled={unlocking}
          aria-invalid={Boolean(unlockError)}
          aria-describedby={unlockError ? 'pdf-password-help pdf-password-error' : 'pdf-password-help'}
        />
      </div>
      <Button type="submit" className="text-detail leading-[1.65]" disabled={unlocking}>
        {unlocking ? 'Unlocking…' : 'Unlock PDF'}
      </Button>
      <p id="pdf-password-help" className="w-full text-xs text-muted-foreground">
        The password stays in memory for this document and is cleared when you close it.
      </p>
    </form>
  );
};

const EncryptionNotice = (props: DocumentProps) => {
  const { document, unlockError } = props;

  if (document.locked) {
    return (
      <Warning className="mb-6.5" render={<div />}>
        <LockKeyhole size={16} />
        <div className="min-w-0 flex-1 space-y-3">
          <p>
            This PDF is encrypted. {document.encryptionError ?? 'Enter its opening or owner password to inspect the structure.'} Original
            bytes remain available.
          </p>
          {!document.encryptionError && <UnlockForm {...props} />}
          {unlockError && (
            <p id="pdf-password-error" role="alert" className="text-xs">
              {unlockError}
            </p>
          )}
        </div>
      </Warning>
    );
  }

  if (document.encrypted) {
    return (
      <p role="status" className="mb-6.5 text-xs text-muted-foreground">
        Encrypted PDF unlocked locally. Properties and decoded streams are decrypted. Source and raw streams show the original encrypted
        bytes.
      </p>
    );
  }

  return null;
};

const NoteCode = ({ children }: { children: ReactNode }) => {
  return <code className="text-caption leading-[inherit]">{children}</code>;
};

const NoHeaderNote = ({ range, section }: Pick<StartXrefPlace, 'range' | 'section'>) => {
  return (
    range &&
    !section && (
      <Note className="mt-2">
        The first 1,024 bytes have no <NoteCode>%PDF</NoteCode> header, and the inspector finds no cross-reference section at this offset.
      </Note>
    )
  );
};

const TwoSectionsNote = ({
  children,
  inFile,
  inHeader,
  selected,
}: {
  children: ReactNode;
  inFile: number;
  inHeader: number;
  selected: number;
}) => {
  return (
    <Note className="mt-2">
      {children} This offset leads to a cross-reference section whichever way it counts: the one at <NoteCode>{hexOffset(inFile)}</NoteCode>{' '}
      when it counts from the start of the file, and the one at <NoteCode>{hexOffset(inHeader)}</NoteCode> when it counts from the header,
      as PDFium does. The button selects the one at <NoteCode>{hexOffset(selected)}</NoteCode>.
    </Note>
  );
};

/** Says what `startxref` counts from when bytes before the header make that matter, and when the inspector finds no section there. */
const XrefPlaceNote = ({ from, headerOffset, otherSection, range, section }: StartXrefPlace) => {
  if (headerOffset === 0) {
    return null;
  }

  if (headerOffset === undefined) {
    return <NoHeaderNote range={range} section={section} />;
  }

  const before = (
    <>
      The file has {plural(headerOffset, 'byte')} before its <NoteCode>%PDF</NoteCode> header.
    </>
  );

  if (range && otherSection !== undefined) {
    const [inFile, inHeader] = from === 'file' ? [range.start, otherSection] : [otherSection, range.start];

    return (
      <TwoSectionsNote inFile={inFile} inHeader={inHeader} selected={range.start}>
        {before}
      </TwoSectionsNote>
    );
  }

  if (from === 'file') {
    return (
      <Note className="mt-2">
        {before} This offset counts from the start of the file, but PDFium counts it from the header and looks{' '}
        {plural(headerOffset, 'byte')} further on.
      </Note>
    );
  }

  if (!range) {
    return <Note className="mt-2">{before} PDFium counts this offset from the header, which gives a place past the end of the file.</Note>;
  }

  return (
    <Note className="mt-2">
      {before}{' '}
      {section ? (
        <>
          This offset counts from the header, so the section is at <NoteCode>{hexOffset(range.start)}</NoteCode> in the file.
        </>
      ) : (
        <>
          PDFium counts this offset from the header, which gives <NoteCode>{hexOffset(range.start)}</NoteCode> in the file, but the
          inspector finds no cross-reference section there.
        </>
      )}
    </Note>
  );
};

const XrefEntryPoint = ({ bytes, document, onSelectRange }: Pick<DocumentProps, 'bytes' | 'document' | 'onSelectRange'>) => {
  const { recovered, startXref, xrefFromHeader } = document;
  const place = useMemo(() => {
    return startXref === undefined ? undefined : startXrefPlace(bytes, startXref, recovered, xrefFromHeader);
  }, [bytes, recovered, startXref, xrefFromHeader]);

  if (startXref === undefined || !place) {
    return <OverviewText>No reliable startxref location available.</OverviewText>;
  }

  const { range } = place;
  // Counted from the header, an offset can be past the end when the number in the file isn't. The note says so.
  const writtenInside = startXref < bytes.length;

  return (
    <>
      {range ? (
        <Button
          variant="outline"
          className="font-mono text-small"
          onClick={() => {
            onSelectRange(range);
          }}
        >
          startxref → {hexOffset(startXref)}
          <ArrowUpRight size={14} />
        </Button>
      ) : (
        <OverviewText>
          {/* A larger number was rounded when it was read, so its digits wouldn't match the file. */}
          {Number.isSafeInteger(startXref) ? (
            <code>startxref → {hexOffset(startXref)}</code>
          ) : (
            'The startxref offset is too large to show and'
          )}{' '}
          is {writtenInside ? 'outside the file when it counts from the header' : 'outside the file'}. The last byte is at{' '}
          <code>{hexOffset(bytes.length - 1)}</code>.
        </OverviewText>
      )}
      <XrefPlaceNote {...place} />
    </>
  );
};

const StructureSection = ({ bytes, document, onFollowReference, onSelectRange }: DocumentProps) => {
  return (
    <>
      <SectionHeading>Cross-reference entry point</SectionHeading>
      <XrefEntryPoint bytes={bytes} document={document} onSelectRange={onSelectRange} />
      <SectionHeading className="flex items-center gap-2">
        Trailer dictionary
        {document.recovered && <Badge variant="outline">Rebuilt</Badge>}
      </SectionHeading>
      {document.recovered && <Note>{recoveredTrailerNote(document.recoveredCatalog, document.recoveredTrailer, document.catalogId)}</Note>}
      <ValueView value={document.trailer} onNavigate={onFollowReference} />
    </>
  );
};

const ExploreSection = ({ document, narrow, onNavigate, onOpenFile, onPreview }: DocumentProps) => {
  return (
    <>
      <SectionHeading>Start exploring</SectionHeading>
      <ActionRow>
        <ActionButton
          disabled={!document.catalogId}
          onClick={() => {
            return document.catalogId && onNavigate(document.catalogId);
          }}
        >
          <FolderOpen size={15} />
          Document catalogue
          <ArrowUpRight size={13} />
        </ActionButton>
        <ActionButton
          disabled={!document.pages.length}
          onClick={() => {
            onNavigate(document.pages[0], 'properties', 'pages');
          }}
        >
          <Files size={15} />
          First page
          <ArrowUpRight size={13} />
        </ActionButton>
        <ActionButton disabled={document.locked} onClick={onPreview}>
          <Image size={15} />
          Page preview
        </ActionButton>
        {narrow && (
          <ActionButton className="tap-area" onClick={onOpenFile}>
            <FilePlus2 size={15} />
            Open another PDF
          </ActionButton>
        )}
      </ActionRow>
      {!document.locked && !document.pages.length && (
        <OverviewText className="mt-4">First page can’t be used, because the inspector found no pages in this file.</OverviewText>
      )}
      <OverviewText className="mt-4">
        Follow a reference such as <code>4 0 R</code> to inspect another object. Its source bytes highlight in the hex view.
      </OverviewText>
    </>
  );
};

const KINDS = ['Font', 'Image', 'Form', 'Attachment'] as const;

/** What each kind of resource takes up, beside the size of the file. */
export const StoredSizes = ({
  attachmentGaps,
  bytes,
  document,
  downloadsTruncated,
  objectMap,
  resourceEntries,
  onShow,
}: Pick<DocumentProps, 'attachmentGaps' | 'bytes' | 'document' | 'downloadsTruncated' | 'objectMap' | 'resourceEntries'> & {
  onShow: (kind: ResourceCategory) => void;
}) => {
  const { kinds, partial } = useMemo(() => {
    return { ...storedTotals(resourceEntries, objectMap), partial: mayMissObjects(document, objectMap) };
  }, [document, objectMap, resourceEntries]);
  const mayMiss = { Attachment: downloadsTruncated || attachmentGaps.length > 0, Font: downloadsTruncated, Form: false, Image: false };

  return (
    <>
      <dl data-stored-sizes>
        {KINDS.map((kind) => {
          const total = kinds.get(kind);
          const unknown = total?.unknown || mayMiss[kind];
          const none = unknown ? 'Not known' : 'No font files';

          if (!total) {
            return null;
          }

          const size =
            total.bytes !== undefined && `${unknown || partial ? 'At least ' : ''}${fileSize(total.bytes)} of ${fileSize(bytes.length)}`;

          return (
            // The row is as high as the link's tap area on a phone, so the areas of two rows don't overlap.
            <Fact key={kind} className="items-center narrow:min-h-11 narrow:py-0" label={`${kind}s`}>
              {size ? (
                <CountLink
                  className="narrow:tap-area narrow:min-h-0"
                  aria-label={`${kind}s: ${size}, show the largest first in Resources`}
                  onClick={() => {
                    onShow(kind);
                  }}
                >
                  {size}
                </CountLink>
              ) : (
                none
              )}
            </Fact>
          );
        })}
      </dl>
      <Note className="mt-3">
        Sizes are what the data takes up in the PDF, and shared data counts once. They leave out everything else, such as page content,
        metadata, private data from the app that made the PDF, older versions of objects and the file’s own structure, so they don’t add up
        to the whole file.
        {partial && ' Part of this file may be missing or unreadable, so there may be more.'}
      </Note>
    </>
  );
};

const ResourceCounts = (props: DocumentProps & { onShowLargest: (kind: ResourceCategory) => void }) => {
  const { document, objects, resourceEntries, onShowLargest } = props;
  const count = (kind: ResourceEntry['kind']) => {
    return resourceEntries.filter((entry) => {
      return entry.kind === kind;
    }).length;
  };

  const streams = objects.filter((object) => {
    return object.stream;
  });

  return (
    <>
      <SectionHeading>Resources</SectionHeading>
      <OverviewText>
        {document.locked
          ? 'Locked'
          : `${plural(count('Font'), 'font')} · ${plural(count('Image'), 'image')} · ${plural(streams.length, 'stream')}`}
      </OverviewText>
      {resourceEntries.length > 0 && <StoredSizes {...props} onShow={onShowLargest} />}
      <Note>
        Counts cover everything indexed, including objects nothing refers to. A font stored as two objects counts once. They are not a
        content inventory.
      </Note>
    </>
  );
};

/** The findings come first, then what to do next, then the file's details and the longer lists. */
const DocumentOverview = (props: DocumentProps) => {
  const { actionReport, attachmentGaps, bytes, document, downloadsTruncated, objectMap, resourceEntries } = props;
  const rows = useMemo(() => {
    const counted = triageSummary({
      actions: actionReport,
      attachments: resourceEntries.filter(({ kind }) => {
        return kind === 'Attachment';
      }).length,
      attachmentsPartial: downloadsTruncated || attachmentGaps.length > 0,
      bytes,
      document,
      objects: objectMap,
    });

    return !document.locked && mayMissObjects(document, objectMap) ? asMinimums(counted) : counted;
  }, [actionReport, attachmentGaps, bytes, document, downloadsTruncated, objectMap, resourceEntries]);
  const showResources = (kind: ResourceCategory) => {
    // A filter typed earlier could hide everything the link counted.
    props.onFilterChange('');
    props.onCategoryChange(kind);
    props.onChooseSection('resources');
  };

  const showAttachments = () => {
    showResources('Attachment');
  };

  return (
    <>
      <OverviewFindings
        actionReport={actionReport}
        issues={props.issues}
        locked={document.locked}
        noPages={!document.pages.length}
        resourceEntries={resourceEntries}
        rows={rows}
        onShowActions={props.onShowActions}
        onShowAttachments={showAttachments}
        onShowIssues={() => {
          return props.onChooseSection('issues');
        }}
      />
      <ExploreSection {...props} />
      {document.details && (
        <OverviewDetails
          canUnlock={!document.encryptionError}
          details={document.details}
          objectMap={objectMap}
          recovered={document.recovered}
          onNavigate={(id) => {
            return props.onNavigate(id);
          }}
        />
      )}
      <SectionHeading>File details</SectionHeading>
      <DocumentFacts {...props} />
      <ResourceCounts
        {...props}
        onShowLargest={(kind) => {
          props.order.change(true);
          showResources(kind);
        }}
      />
      <TriageSummary
        emptyOpen={props.emptyChecksOpen}
        rows={rows}
        onEmptyOpenChange={props.onEmptyChecksOpenChange}
        onNavigate={(id) => {
          return props.onNavigate(id);
        }}
        onSelectRange={props.onSelectRange}
        onShowActions={props.onShowActions}
        onShowAttachments={showAttachments}
      />
    </>
  );
};

const IssuesOverview = ({ document, issues, onChooseSection }: DocumentProps) => {
  return (
    <section className="mt-5 border-t py-3.5 text-small leading-[1.7]">
      <SectionHeading className="leading-[1.7]">Issues</SectionHeading>
      {document.locked ? (
        <IssueNote>Structure checks unavailable while locked.</IssueNote>
      ) : (
        <IssueSummary issues={issues} empty={IssueNote} />
      )}
      <Button
        variant="outline"
        size="sm"
        className="text-small leading-[1.7]"
        onClick={() => {
          return onChooseSection('issues');
        }}
      >
        View issues and coverage
      </Button>
    </section>
  );
};

export const OverviewPane = ({ resources, ...pane }: OverviewPaneProps) => {
  const props = { ...pane, ...resources };
  const { document, filename, inspectionError, scrollPositionRef, section, onOpenFile, onShowBytes } = props;
  const scroll = useScrollRestoration(scrollPositionRef);

  return (
    <PaneBody {...scroll}>
      <PaneIntro icon={FileCode2} title={section === 'structure' ? 'File structure' : 'Document overview'}>
        <PaneSubtitle>{filename}</PaneSubtitle>
      </PaneIntro>
      {document ? (
        <>
          <FileCauseNotice {...props} document={document} />
          <EncryptionNotice {...props} document={document} />
          {section === 'structure' ? (
            <>
              <DocumentFacts {...props} document={document} />
              <StructureSection {...props} document={document} />
              <IssuesOverview {...props} document={document} />
            </>
          ) : (
            <DocumentOverview {...props} document={document} />
          )}
        </>
      ) : (
        <InspectionUnavailable reason={inspectionError ?? undefined} onOpenFile={onOpenFile} onShowBytes={onShowBytes} />
      )}
    </PaneBody>
  );
};
