import type { LucideIcon } from 'lucide-react';
import type { ComponentProps, ComponentType } from 'react';

import { FileWarning, CircleAlert, Eye, Split, TriangleAlert, Info, ScanLine } from 'lucide-react';
import { useMemo } from 'react';

import type { IssueEffect, IssueGroup, IssueSeverity, PdfIssue } from '@/lib/pdf/issues';
import type { ScrollPosition } from '@/lib/scroll-restoration';

import { Disclosure } from '@/components/inspector/disclosure';
import { ListCoverage, PdfiumNote, RecoveredNote } from '@/components/inspector/list-coverage';
import { IssueNote } from '@/components/inspector/notes';
import { PaneBody, PaneIntro, PaneSubtitle, SectionHeading } from '@/components/inspector/pane';
import { SeverityPill } from '@/components/inspector/severity-pill';
import { SEVERITY_TONE } from '@/components/inspector/severity-tone';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { issueGroups, issueOrder, issueSummary, sharedCause } from '@/lib/pdf/issues';
import { plural } from '@/lib/pdf/plural';
import { useScrollRestoration } from '@/lib/scroll-restoration';
import { useRevealedItemFocus } from '@/lib/use-list-focus';
import { cn } from '@/lib/utils';

/** How many issues or rows show at first, and how many "Show more" adds. */
const ISSUE_PAGE_SIZE = 50;

/** Severity counts, or `empty` with a sentence when there are no issues. */
export const IssueSummary = ({ empty: Empty, issues }: { empty: ComponentType<ComponentProps<'p'>>; issues: PdfIssue[] }) => {
  if (!issues.length) {
    return <Empty role="status">{issueSummary(issues)}</Empty>;
  }

  return (
    <div role="status" className="my-3 flex flex-wrap gap-2">
      {issueOrder.map((severity) => {
        const count = issues.filter((issue) => {
          return issue.severity === severity;
        }).length;

        if (!count) {
          return null;
        }

        const Icon = severityIcons[severity];
        const label = severity === 'info' ? 'information note' : severity === 'limitation' ? 'inspection limitation' : severity;

        return (
          <SeverityPill
            key={severity}
            className={cn(SEVERITY_TONE[severity], 'rounded-[5px] px-2.25 py-1.25 text-small leading-[inherit] font-semibold')}
          >
            <Icon size={14} aria-hidden="true" />
            {plural(count, label)}
          </SeverityPill>
        );
      })}
    </div>
  );
};

const NoIssues = ({ className, ...props }: ComponentProps<'p'>) => {
  return <PaneSubtitle className={cn('mb-2', className)} {...props} />;
};

const EffectBadge = ({ effect }: { effect: IssueEffect }) => {
  const { icon: Icon, label } = EFFECTS[effect];

  return (
    <Badge variant="outline">
      <Icon size={13} aria-hidden="true" />
      {label}
    </Badge>
  );
};

/** The parser's own words, set back from the summary above them. */
const Evidence = ({ className, ...props }: ComponentProps<'pre'>) => {
  return (
    <pre
      className={cn(
        'my-2.5 p-2.5',
        'text-detail leading-[1.7] [overflow-wrap:anywhere] whitespace-pre-wrap text-muted-foreground',
        'rounded-[5px] bg-muted',
        className
      )}
      {...props}
    />
  );
};

const CoverageNotes = ({ locked, pdfiumShown }: { locked: boolean; pdfiumShown: boolean }) => {
  return (
    <>
      {!locked && <IssueNote>Collected parser diagnostics, object source checks and reference resolution.</IssueNote>}
      <IssueNote>
        Stream failures are added as streams are inspected. Streams are not all decoded automatically; page rendering, visual correctness,
        signatures and PDF standard conformance are not validated here.
      </IssueNote>
      <IssueNote>
        “May affect what you see” means that text, pages or the file itself may be missing or wrong. “Readers may differ” means that another
        reader may show something else. An issue without either label can still matter: the check can’t tell what it changes.
      </IssueNote>
      {!pdfiumShown && <PdfiumNote />}
    </>
  );
};

const InspectIssue = ({ objectId, place, onNavigate, onStructure }: Pick<PdfIssue, 'objectId' | 'place'> & IssueActions) => {
  return (
    <Button
      variant="outline"
      size="sm"
      className="text-small leading-[1.7]"
      onClick={() => {
        return objectId ? onNavigate(objectId) : onStructure(place);
      }}
    >
      {objectId ? `Inspect ${objectId} obj` : place ? `Show offset ${place.offset}` : 'Inspect file structure'}
    </Button>
  );
};

const ShowMore = ({ limit, total, onShowMore }: { limit: number; total: number; onShowMore: (limit: number) => void }) => {
  return (
    total > limit && (
      <Button
        variant="outline"
        size="sm"
        onClick={() => {
          onShowMore(limit + ISSUE_PAGE_SIZE);
        }}
      >
        Show more ({(total - limit).toLocaleString('en-US')} remaining)
      </Button>
    )
  );
};

const ListItem = ({ className, ...props }: ComponentProps<'li'>) => {
  return (
    <li
      className={cn(
        'border-t text-small leading-[1.7]',
        'focus-visible:rounded-[4px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
        className
      )}
      {...props}
    />
  );
};

/** The evidence and object of each issue in a group. */
const IssueList = ({
  issues,
  limit,
  onLimitChange,
  ...actions
}: IssueActions & { issues: PdfIssue[]; limit: number; onLimitChange: (limit: number) => void }) => {
  const focus = useRevealedItemFocus<HTMLLIElement>(limit, issues.length);

  return (
    <>
      <ol>
        {issues.slice(0, limit).map((issue, index) => {
          return (
            <ListItem key={issue.id} {...focus.itemProps(index)} className="py-3 first:border-t-0">
              <Evidence className="mt-0">{issue.evidence}</Evidence>
              <InspectIssue objectId={issue.objectId} place={issue.place} {...actions} />
            </ListItem>
          );
        })}
      </ol>
      <ShowMore
        limit={limit}
        total={issues.length}
        onShowMore={(next) => {
          focus.showMore(next);
          onLimitChange(next);
        }}
      />
    </>
  );
};

/** The evidence, unless the issues have different ones, which only their list shows. */
const SharedEvidence = ({ issues: [{ evidence }, ...others] }: Pick<IssueGroup, 'issues'>) => {
  const isShared = others.every((other) => {
    return other.evidence === evidence;
  });

  return isShared && <Evidence>{evidence}</Evidence>;
};

/** Names the missing object behind a long list of references, and leads to the place it should be. */
const SharedCause = ({ issues, ...actions }: Pick<IssueGroup, 'issues'> & IssueActions) => {
  const cause = sharedCause(issues);

  return (
    cause && (
      <div className="my-2.5">
        <p className="mb-1.5">
          {cause.count.toLocaleString('en-US')} of these {issues.length.toLocaleString('en-US')} have the same cause: object {cause.id}{' '}
          can’t be found or read.
        </p>
        {cause.place && <InspectIssue place={cause.place} {...actions} />}
      </div>
    )
  );
};

const TechnicalName = ({ children }: { children: string | undefined }) => {
  return children && <IssueNote>Technical name: {children}</IssueNote>;
};

/** Notes sit under a heading of their own. */
const IssueTitle = ({ children, severity }: { children: string; severity: IssueSeverity }) => {
  const Heading = severity === 'info' ? 'h3' : 'h2';

  return <Heading className="w-full font-[550]">{children}</Heading>;
};

/** One issue, or one row for all the issues that read the same. */
const IssueRow = ({
  detailsOpen,
  group: { id, issues },
  listLimits,
  onDetailsOpenChange,
  onListLimitChange,
  onNavigate,
  onStructure,
  ...props
}: ComponentProps<'li'> & IssueRowState & { group: IssueGroup }) => {
  const [issue] = issues;
  const Icon = severityIcons[issue.severity];
  const isRepeated = issues.length > 1;
  const actions = { onNavigate, onStructure };
  const disclosure = (name: string) => {
    const key = `${name} ${id}`;

    return {
      onOpenChange: (open: boolean) => {
        return onDetailsOpenChange(key, open);
      },
      open: detailsOpen.has(key),
    };
  };

  const list = disclosure('list');
  const listLabel = `Show all ${issues.length.toLocaleString('en-US')}`;

  return (
    <ListItem
      className={cn(SEVERITY_TONE[issue.severity], 'py-4', MARKED[issue.severity] && 'my-3 border-l-3 border-l-(--issue-ink) pl-3.5')}
      {...props}
    >
      <div className="flex flex-wrap items-center gap-2">
        <SeverityPill render={<Badge variant="outline" />}>
          <Icon size={13} aria-hidden="true" />
          {severityNames[issue.severity]}
        </SeverityPill>
        {issue.effect && <EffectBadge effect={issue.effect} />}
        {isRepeated && <Badge variant="outline">{plural(issues.length, 'issue')}</Badge>}
        <IssueTitle severity={issue.severity}>{issue.title}</IssueTitle>
      </div>
      <p className="my-1.5">{issue.summary}</p>
      <SharedEvidence issues={issues} />
      <SharedCause issues={issues} {...actions} />
      <TechnicalName>{issue.technicalName}</TechnicalName>
      {isRepeated && (
        <Disclosure label={listLabel} name={`${listLabel}: ${issue.title}`} {...list}>
          {/* A closed list can hold thousands of issues. */}
          {list.open && (
            <IssueList
              issues={issues}
              limit={listLimits.get(id) ?? ISSUE_PAGE_SIZE}
              onLimitChange={(limit) => {
                return onListLimitChange(id, limit);
              }}
              {...actions}
            />
          )}
        </Disclosure>
      )}
      {issue.explanation && (
        <Disclosure label={issue.pdfium ? 'How PDFium decides' : 'Technical details'} {...disclosure('details')}>
          <IssueNote>{issue.explanation}</IssueNote>
        </Disclosure>
      )}
      {!isRepeated && <InspectIssue objectId={issue.objectId} place={issue.place} {...actions} />}
    </ListItem>
  );
};

export const IssuesPanel = ({
  coverageOpen,
  issues,
  limit,
  onCoverageOpenChange,
  onLimitChange,
  scrollPositionRef,
  locked,
  recovered,
  ...row
}: IssueRowState & {
  coverageOpen: boolean;
  scrollPositionRef: ScrollPosition;
  /** How many rows are shown. */
  limit: number;
  onCoverageOpenChange: (open: boolean) => void;
  onLimitChange: (limit: number) => void;
  issues: PdfIssue[];
  locked: boolean;
  recovered: boolean;
}) => {
  const scroll = useScrollRestoration(scrollPositionRef);
  const { leading, others } = useMemo(() => {
    const groups = issueGroups(issues);
    const isLeading = (group: IssueGroup) => {
      return Boolean(group.issues[0].leads);
    };

    return {
      leading: groups.filter(isLeading),
      others: groups.filter((group) => {
        return !isLeading(group);
      }),
    };
  }, [issues]);
  const focus = useRevealedItemFocus<HTMLLIElement>(limit, others.length);
  const shown = others.slice(0, limit);
  // The notes come last. They don't count as issues.
  const firstNote = others.filter(({ issues: [{ severity }] }) => {
    return severity !== 'info';
  }).length;
  const listed = (group: IssueGroup, index: number) => {
    return <IssueRow key={group.id} group={group} {...row} {...focus.itemProps(index)} />;
  };

  const pdfiumShown = issues.some(({ explanation, pdfium }) => {
    return pdfium || explanation?.includes('PDFium');
  });

  return (
    <PaneBody {...scroll} role="region" aria-label="PDF issues">
      <PaneIntro icon={FileWarning} title="Issues">
        {locked ? (
          <PaneSubtitle role="status" className="mb-2">
            Structure checks unavailable while the document is locked.
          </PaneSubtitle>
        ) : (
          <IssueSummary issues={issues} empty={NoIssues} />
        )}
      </PaneIntro>
      {leading.length > 0 && (
        <ol>
          {leading.map((group) => {
            return <IssueRow key={group.id} group={group} {...row} />;
          })}
        </ol>
      )}
      <div className="text-small leading-[1.7]">
        {locked && <IssueNote>Unlock the PDF from Overview to check its structure.</IssueNote>}
        <IssueNote>A clean result only means no issues were detected by these checks.</IssueNote>
      </div>
      <ListCoverage open={coverageOpen} onOpenChange={onCoverageOpenChange}>
        <CoverageNotes locked={locked} pdfiumShown={pdfiumShown} />
      </ListCoverage>
      {pdfiumShown && <PdfiumNote />}
      {recovered && <RecoveredNote />}
      {firstNote > 0 && <ol>{shown.slice(0, firstNote).map(listed)}</ol>}
      {shown.length > firstNote && (
        <>
          {!leading.length && !firstNote && <IssueNote className="text-small">No issues detected by these checks.</IssueNote>}
          <SectionHeading>Information notes</SectionHeading>
          <IssueNote className="text-small">These describe the file and don’t count as issues.</IssueNote>
          <ol>
            {shown.slice(firstNote).map((group, index) => {
              return listed(group, firstNote + index);
            })}
          </ol>
        </>
      )}
      <ShowMore
        limit={limit}
        total={others.length}
        onShowMore={(next) => {
          focus.showMore(next);
          onLimitChange(next);
        }}
      />
    </PaneBody>
  );
};

interface IssueActions {
  onNavigate: (id: string) => void;
  /** Opens the file structure, or the place in the file where an object should be. */
  onStructure: (place: PdfIssue['place']) => void;
}

interface IssueRowState extends IssueActions {
  /** Which lists and full accounts are open. */
  detailsOpen: ReadonlySet<string>;
  /** How many issues of each group are listed, by group id. */
  listLimits: ReadonlyMap<string, number>;
  onDetailsOpenChange: (id: string, open: boolean) => void;
  onListLimitChange: (id: string, limit: number) => void;
}

/** Errors and warnings get a coloured rule down the left edge. */
const MARKED: Record<IssueSeverity, boolean> = { error: true, info: false, limitation: false, warning: true };
const EFFECTS: Record<IssueEffect, { icon: LucideIcon; label: string }> = {
  readers: { icon: Split, label: 'Readers may differ' },
  visible: { icon: Eye, label: 'May affect what you see' },
};
const severityIcons = {
  error: CircleAlert,
  info: Info,
  limitation: ScanLine,
  warning: TriangleAlert,
};
const severityNames: Record<IssueSeverity, string> = {
  error: 'Error',
  info: 'Information',
  limitation: 'Inspection limitation',
  warning: 'Warning',
};
