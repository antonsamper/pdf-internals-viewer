import type { ActionKind } from '@/lib/pdf/action-kinds';
import type { TriageRow, TriageTarget } from '@/lib/pdf/triage';
import type { ByteRange } from '@/lib/pdf/types';

import { CountLink, CountRow } from '@/components/inspector/count-row';
import { Disclosure } from '@/components/inspector/disclosure';
import { Note } from '@/components/inspector/notes';
import { SectionHeading } from '@/components/inspector/pane';
import { countText, splitTriage } from '@/lib/triage-view';

export interface TriageHandlers {
  onNavigate: (id: string) => void;
  onSelectRange: (range: ByteRange) => void;
  onShowActions: (kind: ActionKind) => void;
  onShowAttachments: () => void;
}

const RowValue = ({ handlers, row }: { handlers: TriageHandlers; row: TriageRow }) => {
  const text = countText(row);
  const target: TriageTarget | undefined = row.target;

  if (!target) {
    return <>{text}</>;
  }

  if (target.type === 'objects') {
    const more = (row.count ?? 0) - target.ids.length;
    const single = row.counted && target.ids.length === 1;

    return (
      <span className="flex flex-wrap justify-end gap-x-2.5">
        {row.counted && !single && <span className="w-full">{text}</span>}
        {target.ids.map((id) => {
          return (
            <CountLink
              key={id}
              className={single ? undefined : 'font-mono'}
              aria-label={single ? `${row.label}: ${text}, open ${id} obj` : `Open ${id} obj`}
              onClick={() => {
                return handlers.onNavigate(id);
              }}
            >
              {single ? text : `${id} obj`}
            </CountLink>
          );
        })}
        {more > 0 && <span className="text-muted-foreground">and {more.toLocaleString('en-US')} more</span>}
      </span>
    );
  }

  const open = () => {
    if (target.type === 'range') {
      handlers.onSelectRange(target.range);
    } else if (target.type === 'attachments') {
      handlers.onShowAttachments();
    } else {
      handlers.onShowActions(target.kind);
    }
  };

  const where = target.type === 'range' ? 'in the hex view' : target.type === 'attachments' ? 'in Resources' : 'in Actions';

  return (
    <CountLink aria-label={`${row.label}: ${text}, show ${where}`} onClick={open}>
      {text}
    </CountLink>
  );
};

/** A row's description, with its PDF keys and markers set as code. */
const Detail = ({ text }: { text: string }) => {
  return text.split(/(\/[A-Za-z]+|%%EOF)/).map((part, index) => {
    return index % 2 ? (
      <code key={index} className="text-caption">
        {part}
      </code>
    ) : (
      part
    );
  });
};

const TriageList = ({ handlers, rows }: { handlers: TriageHandlers; rows: TriageRow[] }) => {
  return (
    <dl>
      {rows.map((row) => {
        return (
          <CountRow key={row.key} data-triage={row.key} detail={<Detail text={row.detail} />} label={row.label}>
            <RowValue handlers={handlers} row={row} />
          </CountRow>
        );
      })}
    </dl>
  );
};

/**
 * pdfid-style counts with links to what they count. Facts only: the summary never rates a file. Checks that ran in full and found
 * nothing are in a disclosure, and one that was cut short or couldn't run never is.
 */
export const TriageSummary = ({
  emptyOpen,
  rows,
  onEmptyOpenChange,
  ...handlers
}: TriageHandlers & { emptyOpen: boolean; rows: TriageRow[]; onEmptyOpenChange: (open: boolean) => void }) => {
  const { empty, shown } = splitTriage(rows);
  const partial = rows.some((row) => {
    return row.minimum;
  });

  return (
    <section aria-labelledby="triage-heading" data-triage-summary>
      <SectionHeading id="triage-heading">Triage</SectionHeading>
      <Note>
        Features to check in a file you don’t trust. The counts describe the file’s structure. A zero doesn’t prove a PDF is safe.
      </Note>
      {shown.length > 0 ? <TriageList handlers={handlers} rows={shown} /> : <Note>None of these checks found anything.</Note>}
      {rows.some((row) => {
        return row.counted && row.count;
      }) && (
        <Note className="mt-3">
          PDF Internals doesn’t verify signatures, so it can’t tell who signed or whether the signed part was changed. “Nothing” only means
          that nothing was added at the end. Bytes are added when someone changes a page, fills in a field, signs again, or adds a timestamp
          or data for checking a signature later.
        </Note>
      )}
      {partial && (
        <Note className="mt-3">
          Part of the file may not have been read, so a count may be higher. Issues lists what couldn’t be read, and Actions and Resources
          say when they read a source only in part.
        </Note>
      )}
      {empty.length > 0 && (
        <Disclosure label={`Show checks that found nothing (${empty.length})`} open={emptyOpen} onOpenChange={onEmptyOpenChange}>
          <TriageList handlers={handlers} rows={empty} />
        </Disclosure>
      )}
      <Note className="mt-3">
        Action counts cover what the Actions panel reads. To find a script nothing points to, search Keys for{' '}
        <code className="text-caption leading-[inherit]">JS</code>.
      </Note>
    </section>
  );
};
