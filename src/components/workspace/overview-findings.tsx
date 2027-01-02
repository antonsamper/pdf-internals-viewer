import type { ReactNode } from 'react';

import { useMemo } from 'react';

import type { ActionKind } from '@/lib/pdf/action-kinds';
import type { PdfActionReport } from '@/lib/pdf/document-actions';
import type { PdfIssue } from '@/lib/pdf/issues';
import type { ResourceEntry } from '@/lib/pdf/resource-catalog';
import type { TriageRow } from '@/lib/pdf/triage';

import { CountLink, CountRow } from '@/components/inspector/count-row';
import { Note } from '@/components/inspector/notes';
import { ObjectName } from '@/components/inspector/object-name';
import { SectionHeading } from '@/components/inspector/pane';
import { attachmentDetail, linkDetail, scriptDetail } from '@/lib/finding-details';
import { issueSummary, mainIssueText } from '@/lib/pdf/issues';
import { countText } from '@/lib/triage-view';

const Finding = ({
  count,
  detail,
  label,
  where,
  onShow,
}: {
  count: string;
  detail: ReactNode;
  label: string;
  where: string;
  onShow?: () => void;
}) => {
  return (
    <CountRow
      // The count keeps its width beside a long address.
      className="text-small *:last:shrink-0"
      data-finding={label.toLowerCase()}
      detail={detail}
      label={<span className="font-[550] text-foreground">{label}</span>}
    >
      {onShow ? (
        <CountLink className="text-small" aria-label={`${label}: ${count}, show in ${where}`} onClick={onShow}>
          {count}
        </CountLink>
      ) : (
        count
      )}
    </CountRow>
  );
};

/** An address is text from the file, so it never becomes a link. */
const LinkDetail = ({ address, text }: ReturnType<typeof linkDetail>) => {
  return (
    <>
      {address && <ObjectName className="[overflow-wrap:anywhere] text-foreground">{address}</ObjectName>} {text}
    </>
  );
};

const LockedFindings = ({ issues, onShowIssues }: { issues: PdfIssue[]; onShowIssues: () => void }) => {
  return (
    <>
      <Finding
        count="Locked"
        detail={
          <>
            <IssuesDetail issues={issues} locked noPages={false} /> · structure not checked
          </>
        }
        label="Issues"
        where="Issues"
        onShow={onShowIssues}
      />
      <Finding count="Locked" detail="Not checked" label="Scripts and web links" where="Actions" />
      <Finding count="Locked" detail="Not checked" label="Attachments" where="Resources" />
    </>
  );
};

/** The most important issue in words, then how many there are of each severity. Notes above Findings already say that a file is locked. */
const IssuesDetail = ({ issues, locked, noPages }: { issues: PdfIssue[]; locked?: boolean; noPages: boolean }) => {
  const main = useMemo(() => {
    return mainIssueText(
      issues.filter(({ severity }) => {
        return !locked || severity === 'error' || severity === 'warning';
      })
    );
  }, [issues, locked]);

  return (
    <>
      {main && (
        <span className="block text-foreground">
          {noPages && 'The inspector found no pages. '}
          {main}
        </span>
      )}
      {issueSummary(issues)}
    </>
  );
};

/** What the checks found, each count with a link to its list. It describes the file and never rates it. */
export const OverviewFindings = ({
  actionReport,
  issues,
  locked,
  noPages,
  resourceEntries,
  rows,
  onShowActions,
  onShowAttachments,
  onShowIssues,
}: {
  actionReport: PdfActionReport;
  issues: PdfIssue[];
  locked: boolean;
  noPages: boolean;
  resourceEntries: ResourceEntry[];
  rows: TriageRow[];
  onShowActions: (kind: ActionKind) => void;
  onShowAttachments: () => void;
  onShowIssues: () => void;
}) => {
  const row = (key: string) => {
    return rows.find((item) => {
      return item.key === key;
    });
  };

  const scripts = row('scripts');
  const links = row('web-links');
  const attachments = row('attachments');
  // The explorer leaves information notes out of its count too.
  const issueCount = issues.filter((issue) => {
    return issue.severity !== 'info';
  }).length;
  const cards = resourceEntries.filter((entry) => {
    return entry.kind === 'Attachment';
  });

  return (
    <section aria-labelledby="findings-heading">
      <SectionHeading id="findings-heading" className="mt-0 mb-1">
        Findings
      </SectionHeading>
      <dl>
        {locked || !scripts || !links || !attachments ? (
          <LockedFindings issues={issues} onShowIssues={onShowIssues} />
        ) : (
          <>
            <Finding
              count={issueCount.toLocaleString('en-US')}
              detail={<IssuesDetail issues={issues} noPages={noPages} />}
              label="Issues"
              where="Issues"
              onShow={onShowIssues}
            />
            <Finding
              count={countText(scripts)}
              detail={scriptDetail(actionReport, Boolean(scripts.minimum))}
              label="Scripts"
              where="Actions"
              onShow={() => {
                return onShowActions('scripts');
              }}
            />
            <Finding
              count={countText(links)}
              detail={<LinkDetail {...linkDetail(actionReport, Boolean(links.minimum))} />}
              label="Web links"
              where="Actions"
              onShow={() => {
                return onShowActions('web-links');
              }}
            />
            <Finding
              count={countText(attachments)}
              detail={attachmentDetail(cards, Boolean(attachments.minimum))}
              label="Attachments"
              where="Resources"
              onShow={onShowAttachments}
            />
          </>
        )}
      </dl>
      <Note className="mt-3 mb-0">A check that finds nothing doesn’t prove a PDF is safe.</Note>
    </section>
  );
};
