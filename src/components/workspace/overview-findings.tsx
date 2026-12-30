import type { PdfIssue } from '@/lib/pdf/issues';
import type { ResourceEntry } from '@/lib/pdf/resource-catalog';
import type { TriageRow } from '@/lib/pdf/triage';

import { CountLink, CountRow } from '@/components/inspector/count-row';
import { Note } from '@/components/inspector/notes';
import { SectionHeading } from '@/components/inspector/pane';
import { issueSummary } from '@/lib/pdf/issues';
import { plural } from '@/lib/pdf/plural';
import { countText } from '@/lib/triage-view';

const NOT_READ = 'part of the file may not have been read';

const Finding = ({
  count,
  detail,
  label,
  where,
  onShow,
}: {
  count: string;
  detail: string;
  label: string;
  where: string;
  onShow?: () => void;
}) => {
  return (
    <CountRow
      className="text-small"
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

const actionDetail = (total: number, opening: number, partial: boolean) => {
  return [
    total ? plural(total, 'action') : 'No actions found',
    opening > 0 && `${opening.toLocaleString('en-US')} ${opening === 1 ? 'runs' : 'run'} when the document opens`,
    partial && NOT_READ,
  ]
    .filter(Boolean)
    .join(' · ');
};

/** Resources lists a file once for each name, and Triage counts it once, so this says how the two numbers fit together. */
const attachmentDetail = (files: number, names: number, partial: boolean) => {
  return [
    names > files ? `${plural(files, 'stored file')}, listed under ${plural(names, 'name')}` : 'Files stored inside the PDF',
    partial && NOT_READ,
  ]
    .filter(Boolean)
    .join(' · ');
};

const issueDetail = (issues: PdfIssue[]) => {
  return issueSummary(issues).replaceAll(/\d+/g, (count) => {
    return Number(count).toLocaleString('en-US');
  });
};

const LockedFindings = ({ issues, onShowIssues }: { issues: PdfIssue[]; onShowIssues: () => void }) => {
  return (
    <>
      <Finding
        count="Locked"
        detail={`${issueDetail(issues)} · structure not checked`}
        label="Issues"
        where="Issues"
        onShow={onShowIssues}
      />
      <Finding count="Locked" detail="Not checked" label="Scripts" where="Actions" />
      <Finding count="Locked" detail="Not checked" label="Attachments" where="Resources" />
    </>
  );
};

/** What the checks found, each count with a link to its list. It describes the file and never rates it. */
export const OverviewFindings = ({
  actionTotal,
  issues,
  locked,
  resourceEntries,
  rows,
  onShowActions,
  onShowAttachments,
  onShowIssues,
}: {
  actionTotal: number;
  issues: PdfIssue[];
  locked: boolean;
  resourceEntries: ResourceEntry[];
  rows: TriageRow[];
  onShowActions: () => void;
  onShowAttachments: () => void;
  onShowIssues: () => void;
}) => {
  const row = (key: string) => {
    return rows.find((item) => {
      return item.key === key;
    });
  };

  const scripts = row('scripts');
  const embedded = row('attachments');
  // The explorer leaves information notes out of its count too.
  const issueCount = issues.filter((issue) => {
    return issue.severity !== 'info';
  }).length;
  // Triage counts embedded streams. Resources lists a stream once for each file specification that names it, and this links there.
  const attachments = resourceEntries.filter((entry) => {
    return entry.kind === 'Attachment';
  });
  const attachmentNames = attachments.reduce((total, entry) => {
    return total + entry.downloads.length;
  }, 0);

  return (
    <section aria-labelledby="findings-heading">
      <SectionHeading id="findings-heading" className="mt-0 mb-1">
        Findings
      </SectionHeading>
      <dl>
        {locked || !scripts || !embedded ? (
          <LockedFindings issues={issues} onShowIssues={onShowIssues} />
        ) : (
          <>
            <Finding
              count={issueCount.toLocaleString('en-US')}
              detail={issueDetail(issues)}
              label="Issues"
              where="Issues"
              onShow={onShowIssues}
            />
            <Finding
              count={countText(scripts)}
              detail={actionDetail(actionTotal, row('opening')?.count ?? 0, Boolean(scripts.minimum))}
              label="Scripts"
              where="Actions"
              onShow={onShowActions}
            />
            <Finding
              count={countText({ ...embedded, count: attachments.length })}
              detail={attachmentDetail(embedded.count ?? 0, attachmentNames, Boolean(embedded.minimum))}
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
