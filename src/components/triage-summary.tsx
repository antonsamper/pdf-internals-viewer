import type { ReactNode } from 'react';

import { ArrowUpRight } from 'lucide-react';

import type { ResourceCategory } from '@/lib/pdf/resource-catalog';
import type { TriageRow, TriageTarget } from '@/lib/pdf/triage';
import type { ByteRange } from '@/lib/pdf/types';

import { Note } from '@/components/inspector/notes';
import { SectionHeading } from '@/components/inspector/pane';
import { ReferenceButton } from '@/components/inspector/reference-button';
import { size } from '@/components/workspace/types';
import { cn } from '@/lib/utils';

export interface TriageHandlers {
  onCategoryChange: (category: ResourceCategory) => void;
  onChooseSection: (section: 'actions' | 'resources') => void;
  onFilterChange: (filter: string) => void;
  onNavigate: (id: string) => void;
  onSelectRange: (range: ByteRange) => void;
}

const countText = (row: TriageRow) => {
  if (row.value !== undefined) {
    return row.value;
  }

  if (row.count === undefined) {
    return '—';
  }

  const count = row.bytes ? size(row.count) : String(row.count);

  if (!row.minimum) {
    return count;
  }

  return `At least ${count}`;
};

const TargetLink = ({
  children,
  className,
  label,
  onClick,
}: {
  children: ReactNode;
  className?: string;
  label: string;
  onClick: () => void;
}) => {
  return (
    <ReferenceButton className={cn('narrow:min-h-11', className)} aria-label={label} onClick={onClick}>
      {children}
      <ArrowUpRight size={13} aria-hidden="true" />
    </ReferenceButton>
  );
};

const RowValue = ({ handlers, row }: { handlers: TriageHandlers; row: TriageRow }) => {
  const text = countText(row);
  const target: TriageTarget | undefined = row.target;

  if (!target) {
    return <>{text}</>;
  }

  if (target.type === 'objects') {
    const more = (row.count ?? 0) - target.ids.length;

    return (
      <span className="flex flex-wrap justify-end gap-x-2.5">
        {target.ids.map((id) => {
          return (
            <TargetLink
              key={id}
              label={`Open ${id} obj`}
              onClick={() => {
                return handlers.onNavigate(id);
              }}
            >
              {id} obj
            </TargetLink>
          );
        })}
        {more > 0 && <span className="text-muted-foreground">and {more} more</span>}
      </span>
    );
  }

  const open = () => {
    if (target.type === 'range') {
      handlers.onSelectRange(target.range);
    } else if (target.type === 'attachments') {
      // A filter typed earlier could hide every attachment the count links to.
      handlers.onFilterChange('');
      handlers.onCategoryChange('Attachment');
      handlers.onChooseSection('resources');
    } else {
      handlers.onChooseSection('actions');
    }
  };

  const where = target.type === 'range' ? 'in the hex view' : target.type === 'attachments' ? 'in Resources' : 'in Actions';

  return (
    <TargetLink className="font-sans" label={`${row.label}: ${text}, show ${where}`} onClick={open}>
      {text}
    </TargetLink>
  );
};

/** A row's description, with its PDF keys and markers set as code. */
const Detail = ({ text }: { text: string }) => {
  return (
    <span className="block text-caption text-muted-foreground">
      {text.split(/(\/[A-Za-z]+|%%EOF)/).map((part, index) => {
        return index % 2 ? (
          <code key={index} className="text-caption">
            {part}
          </code>
        ) : (
          part
        );
      })}
    </span>
  );
};

const TriageFact = ({ handlers, row }: { handlers: TriageHandlers; row: TriageRow }) => {
  return (
    <div className="flex justify-between gap-3 border-b py-2.75 text-detail" data-triage={row.key}>
      <dt>
        <span className="text-muted-foreground">{row.label}</span>
        <Detail text={row.detail} />
      </dt>
      <dd className="text-right tabular-nums">
        <RowValue handlers={handlers} row={row} />
      </dd>
    </div>
  );
};

/** pdfid-style counts with links to what they count. Facts only: the summary never rates a file. */
export const TriageSummary = ({ rows, ...handlers }: TriageHandlers & { rows: TriageRow[] }) => {
  const partial = rows.some((row) => {
    return row.minimum;
  });

  return (
    <section aria-labelledby="triage-heading">
      <SectionHeading id="triage-heading">Triage</SectionHeading>
      <Note>
        Features to check in a file you don’t trust. The counts describe the file’s structure. A zero doesn’t prove a PDF is safe.
      </Note>
      <dl data-triage-summary>
        {rows.map((row) => {
          return <TriageFact key={row.key} handlers={handlers} row={row} />;
        })}
      </dl>
      {partial && (
        <Note className="mt-3">
          Part of a source wasn’t read, so a count may be higher. Actions, Resources and the Issues panel say what was left out.
        </Note>
      )}
      <Note className="mt-3">
        Action counts cover what the Actions panel reads. To find a script nothing points to, search Keys for{' '}
        <code className="text-caption leading-[inherit]">JS</code>.
      </Note>
    </section>
  );
};
