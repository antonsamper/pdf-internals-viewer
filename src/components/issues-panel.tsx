import type { LucideIcon } from 'lucide-react';
import type { ComponentProps, ComponentType } from 'react';

import { FileWarning, CircleAlert, Eye, Split, TriangleAlert, Info, ScanLine } from 'lucide-react';

import type { PdfIssue, IssueEffect, IssueSeverity } from '@/lib/pdf/issues';
import type { ScrollPosition } from '@/lib/scroll-restoration';

import { Disclosure } from '@/components/inspector/disclosure';
import { ListCoverage, PdfiumNote, RecoveredNote } from '@/components/inspector/list-coverage';
import { IssueNote } from '@/components/inspector/notes';
import { PaneBody, PaneIntro, PaneSubtitle } from '@/components/inspector/pane';
import { SeverityPill } from '@/components/inspector/severity-pill';
import { SEVERITY_TONE } from '@/components/inspector/severity-tone';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { issueOrder, issueSummary } from '@/lib/pdf/issues';
import { plural } from '@/lib/pdf/plural';
import { useScrollRestoration } from '@/lib/scroll-restoration';
import { useRevealedItemFocus } from '@/lib/use-list-focus';
import { cn } from '@/lib/utils';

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

export const IssuesPanel = ({
  coverageOpen,
  detailsOpen,
  issues,
  limit,
  onCoverageOpenChange,
  onDetailsOpenChange,
  onLimitChange,
  scrollPositionRef,
  locked,
  recovered,
  onNavigate,
  onStructure,
}: {
  coverageOpen: boolean;
  /** The ids of the issues whose full account is open. */
  detailsOpen: ReadonlySet<string>;
  scrollPositionRef: ScrollPosition;
  limit: number;
  onCoverageOpenChange: (open: boolean) => void;
  onDetailsOpenChange: (id: string, open: boolean) => void;
  onLimitChange: (limit: number) => void;
  issues: PdfIssue[];
  locked: boolean;
  recovered: boolean;
  onNavigate: (id: string) => void;
  onStructure: () => void;
}) => {
  const scroll = useScrollRestoration(scrollPositionRef);
  const sorted = issues.toSorted((a, b) => {
    return issueOrder.indexOf(a.severity) - issueOrder.indexOf(b.severity);
  });
  const focus = useRevealedItemFocus<HTMLLIElement>(limit, sorted.length);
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
      <div className="text-small leading-[1.7]">
        {locked && <IssueNote>Unlock the PDF from Overview to check its structure.</IssueNote>}
        <IssueNote>A clean result only means no issues were detected by these checks.</IssueNote>
      </div>
      <ListCoverage open={coverageOpen} onOpenChange={onCoverageOpenChange}>
        <CoverageNotes locked={locked} pdfiumShown={pdfiumShown} />
      </ListCoverage>
      {pdfiumShown && <PdfiumNote />}
      {recovered && <RecoveredNote />}
      <ol>
        {sorted.slice(0, limit).map((issue, index) => {
          const Icon = severityIcons[issue.severity];

          return (
            <li
              key={issue.id}
              {...focus.itemProps(index)}
              className={cn(
                SEVERITY_TONE[issue.severity],
                'border-t py-4 text-small leading-[1.7]',
                'focus-visible:rounded-[4px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
                MARKED[issue.severity] && 'my-3 border-l-3 border-l-(--issue-ink) pl-3.5'
              )}
            >
              <div className="flex flex-wrap items-center gap-2">
                <SeverityPill render={<Badge variant="outline" />}>
                  <Icon size={13} aria-hidden="true" />
                  {severityNames[issue.severity]}
                </SeverityPill>
                {issue.effect && <EffectBadge effect={issue.effect} />}
                <h2 className="w-full font-[550]">{issue.title}</h2>
              </div>
              <p className="my-1.5">{issue.summary}</p>
              <Evidence>{issue.evidence}</Evidence>
              {issue.technicalName && <IssueNote>Technical name: {issue.technicalName}</IssueNote>}
              {issue.explanation && (
                <Disclosure
                  label={issue.pdfium ? 'How PDFium decides' : 'Technical details'}
                  open={detailsOpen.has(issue.id)}
                  onOpenChange={(open) => {
                    return onDetailsOpenChange(issue.id, open);
                  }}
                >
                  <IssueNote>{issue.explanation}</IssueNote>
                </Disclosure>
              )}
              <Button
                variant="outline"
                size="sm"
                className="text-small leading-[1.7]"
                onClick={() => {
                  return issue.objectId ? onNavigate(issue.objectId) : onStructure();
                }}
              >
                {issue.objectId ? `Inspect ${issue.objectId} obj` : 'Inspect file structure'}
              </Button>
            </li>
          );
        })}
      </ol>
      {sorted.length > limit && (
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            focus.showMore(limit + 50);

            onLimitChange(limit + 50);
          }}
        >
          Show more ({(sorted.length - limit).toLocaleString('en-US')} remaining)
        </Button>
      )}
    </PaneBody>
  );
};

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
