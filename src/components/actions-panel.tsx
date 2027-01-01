import type { ComponentProps, Ref } from 'react';

import { ShieldAlert, Zap } from 'lucide-react';
import { useMemo, useState } from 'react';

import type { ActionFilter, ListedAction } from '@/lib/pdf/action-kinds';
import type { PdfAction, PdfActionReport, PdfActionTarget } from '@/lib/pdf/document-actions';
import type { StreamResult } from '@/lib/pdf/types';
import type { ScrollPosition } from '@/lib/scroll-restoration';

import { FileNote } from '@/components/inspector/file-note';
import { FilterButton } from '@/components/inspector/filter-button';
import { ListCoverage, PdfiumNote, RecoveredNote } from '@/components/inspector/list-coverage';
import { IssueNote } from '@/components/inspector/notes';
import { ObjectName } from '@/components/inspector/object-name';
import { PaneBody, PaneIntro, PaneSubtitle, SectionHeading } from '@/components/inspector/pane';
import { SeverityPill } from '@/components/inspector/severity-pill';
import { SEVERITY_TONE } from '@/components/inspector/severity-tone';
import { Warning } from '@/components/inspector/warning';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { orderActions } from '@/lib/action-order';
import { ACTION_KINDS, actionsOfKind } from '@/lib/pdf/action-kinds';
import { ACTION_PAGE_SIZE, flattenActions, LINK_TRIGGER, scriptText } from '@/lib/pdf/document-actions';
import { plural } from '@/lib/pdf/plural';
import { useScrollRestoration } from '@/lib/scroll-restoration';
import { countText } from '@/lib/triage-view';
import { useRevealedItemFocus } from '@/lib/use-list-focus';
import { cn } from '@/lib/utils';

type ReadStream = (id: string, mode: 'raw' | 'decoded') => Promise<StreamResult>;
type Navigate = (id: string, page?: number) => void;

const markedCount = (actions: PdfAction[]) => {
  return flattenActions(actions).filter((action) => {
    return action.sensitive;
  }).length;
};

const summary = ({ actions, notes }: PdfActionReport) => {
  const all = flattenActions(actions);
  const destinations = all.filter((action) => {
    return action.destination;
  }).length;
  const sensitive = markedCount(actions);
  const noteCount =
    notes.length +
    all.reduce((total, action) => {
      return total + action.notes.length;
    }, 0);
  const actionCount = all.length - destinations;

  return [
    all.length ? actionCount > 0 && plural(actionCount, 'action') : 'No actions found in the sources this list covers',
    destinations && plural(destinations, 'destination'),
    sensitive && `${sensitive.toLocaleString('en-US')} marked for review`,
    noteCount && plural(noteCount, 'parse note'),
  ]
    .filter(Boolean)
    .join(' · ');
};

const statusText = (report: PdfActionReport, filter: ActionFilter, count: number, partial: boolean) => {
  return filter === 'all' ? summary(report) : `${ACTION_KINDS[filter].label}: ${countText({ count, minimum: partial || undefined })}`;
};

const namesPdfium = ({ actions, notes }: PdfActionReport) => {
  return [
    ...notes,
    ...flattenActions(actions).flatMap((action) => {
      return action.notes;
    }),
  ].some((note) => {
    return note.includes('PDFium');
  });
};

const InspectButton = ({ className, ...props }: ComponentProps<typeof Button>) => {
  return <Button variant="outline" size="sm" className={cn('text-small leading-[1.7]', 'narrow:min-h-11', className)} {...props} />;
};

/** Decoded text shown as plain text, never as markup or a link. */
const DecodedText = ({ className, ...props }: ComponentProps<'pre'>) => {
  return (
    <pre
      className={cn(
        'my-2 max-h-60 overflow-auto p-2.5',
        'text-detail leading-[1.7] [overflow-wrap:anywhere] whitespace-pre-wrap',
        'rounded-[5px] bg-muted',
        className
      )}
      {...props}
    />
  );
};

const DecodedLabel = ({ className, ...props }: ComponentProps<'p'>) => {
  return <p className={cn('mt-2 text-caption text-muted-foreground', className)} {...props} />;
};

const DecodedScript = ({ result, streamId }: { result: StreamResult; streamId: string }) => {
  const { encoding, text } = scriptText(result);

  return (
    <>
      <DecodedLabel>
        Decoded stream text from {streamId} obj, read as {encoding}
        {result.truncated ? ', truncated' : ''}. Not run.
      </DecodedLabel>
      <DecodedText aria-label={`Decoded script from ${streamId} obj`}>{text}</DecodedText>
    </>
  );
};

const ReadScript = ({ result, streamId }: { result: StreamResult; streamId: string }) => {
  return (
    <>
      {result.warning && <Warning>{result.warning}</Warning>}
      <DecodedScript result={result} streamId={streamId} />
    </>
  );
};

/** Reads a script stream when asked, so opening the panel reads nothing. */
const ScriptStream = ({ streamId, readStream, onNavigate }: { streamId: string; readStream: ReadStream; onNavigate: Navigate }) => {
  const [result, setResult] = useState<StreamResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const load = async () => {
    setLoading(true);
    setFailure(null);
    try {
      setResult(await readStream(streamId, 'decoded'));
    } catch (reason) {
      setFailure(reason instanceof Error ? reason.message : 'The script stream could not be read.');
    } finally {
      setLoading(false);
    }
  };

  const error = failure ?? result?.error;

  return (
    <div className="my-2">
      <div className="flex flex-wrap gap-2">
        {!result && (
          <InspectButton
            disabled={loading}
            onClick={() => {
              return void load();
            }}
          >
            {loading ? 'Reading script…' : 'Show decoded script'}
          </InspectButton>
        )}
        <InspectButton
          onClick={() => {
            return onNavigate(streamId);
          }}
        >
          Inspect {streamId} obj
        </InspectButton>
      </div>
      {error && <Warning role="alert">{error}</Warning>}
      {result && !result.error && <ReadScript result={result} streamId={streamId} />}
    </div>
  );
};

const ActionTarget = ({ target, readStream, onNavigate }: { target: PdfActionTarget; readStream: ReadStream; onNavigate: Navigate }) => {
  if (target.streamId) {
    return (
      <>
        <p className="mt-2">
          <span className="text-muted-foreground">{target.label}:</span> stream {target.streamId} obj
        </p>
        <ScriptStream streamId={target.streamId} readStream={readStream} onNavigate={onNavigate} />
      </>
    );
  }

  if (target.decodedString) {
    return (
      <>
        <DecodedLabel>
          {target.label}, decoded from a string value{target.truncated ? ', truncated' : ''}. Not run.
        </DecodedLabel>
        <DecodedText>{target.text}</DecodedText>
      </>
    );
  }

  const value = (
    <>
      <code>{target.text}</code>
      {target.truncated && <span className="text-muted-foreground"> (truncated)</span>}
    </>
  );

  return (
    <>
      {target.page ? (
        <p className="mt-2 [overflow-wrap:anywhere]">
          Goes to page {target.page.number} <span className="text-muted-foreground">(resolved) · {target.label.toLowerCase()}</span> {value}
        </p>
      ) : (
        <p className="mt-2 [overflow-wrap:anywhere]">
          <span className="text-muted-foreground">{target.label}:</span> {value}
        </p>
      )}
      {target.detail && <p className="[overflow-wrap:anywhere]">{target.detail}</p>}
    </>
  );
};

/** The type badge, and a pill for the types that run code, open files or move form data. */
const ActionType = ({ action }: { action: PdfAction }) => {
  return (
    <>
      {action.type ? (
        <Badge variant="outline" className="font-mono text-detail">
          /S /{action.type}
        </Badge>
      ) : (
        <Badge variant="outline" className="text-detail">
          {action.destination ? 'Destination' : 'No action type'}
        </Badge>
      )}
      {action.sensitive && (
        <SeverityPill render={<Badge variant="outline" />}>
          <ShieldAlert size={13} aria-hidden="true" />
          {action.sensitive}
        </SeverityPill>
      )}
    </>
  );
};

const linkTitle = ({ label, page, text }: PdfActionTarget) => {
  if (page) {
    return { kind: `Link to page ${page.number}` };
  }

  return (label === 'File' || label === 'URI') && text?.trim() ? { kind: 'Link to', name: text } : undefined;
};

/** What a link leads to or a bookmark's name, which tell it from the others in the list. Any other row is headed with its trigger. */
const actionTitle = ({ bookmark, target, trigger }: PdfAction) => {
  const title =
    bookmark === undefined
      ? trigger === LINK_TRIGGER && target && linkTitle(target)
      : { kind: bookmark ? 'Bookmark' : 'Unnamed bookmark', name: bookmark };

  return title ? { name: '', ...title, when: `${trigger} · ` } : { kind: trigger, name: '', when: '' };
};

const ActionLinks = ({ action, onNavigate }: { action: PdfAction; onNavigate: Navigate }) => {
  return (
    <div className="mt-2.5 flex flex-wrap gap-2">
      {action.holderId && (
        <InspectButton
          onClick={() => {
            return onNavigate(action.holderId!);
          }}
        >
          Inspect holder {action.holderId} obj
        </InspectButton>
      )}
      {action.actionId && action.actionId !== action.holderId && (
        <InspectButton
          onClick={() => {
            return onNavigate(action.actionId!);
          }}
        >
          Inspect {action.destination ? 'destination' : 'action'} {action.actionId} obj
        </InspectButton>
      )}
      {action.target?.page && (
        <InspectButton
          onClick={() => {
            return onNavigate(action.target!.page!.id, action.target!.page!.number);
          }}
        >
          Inspect page {action.target.page.number} ({action.target.page.id} obj)
        </InspectButton>
      )}
    </div>
  );
};

/** Parse notes. The walk adds each report note once; the set keeps an action's own notes unique too, so the text is the key. */
const ActionNotes = ({ notes }: { notes: string[] }) => {
  return [...new Set(notes)].map((note) => {
    return <FileNote key={note}>{note}</FileNote>;
  });
};

/** Stands in for the rest of a chain, so it gives the reasons that its actions are marked. */
const FollowingNote = ({ actions = [] }: { actions?: PdfAction[] }) => {
  if (!actions.length) {
    return null;
  }

  const reasons = new Set(
    actions.flatMap(({ sensitive }) => {
      return sensitive ? [sensitive] : [];
    })
  );

  return (
    <>
      <div className="mt-2 flex flex-wrap gap-2">
        {[...reasons].map((reason) => {
          return (
            <SeverityPill key={reason} className={SEVERITY_TONE.warning} render={<Badge variant="outline" />}>
              <ShieldAlert size={13} aria-hidden="true" />
              Later in the chain: {reason}
            </SeverityPill>
          );
        })}
      </div>
      <IssueNote>Followed by {plural(actions.length, 'more action')}. Choose All to see the whole chain.</IssueNote>
    </>
  );
};

/** Says that a narrowed list leaves out actions marked for review, as its own count may be 0. */
const LeftOutNote = ({ count }: { count: number }) => {
  return (
    <Warning>
      {plural(count, 'action')} marked for review {count === 1 ? 'isn’t' : 'aren’t'} in this list. Choose All to see{' '}
      {count === 1 ? 'it' : 'them'}.
    </Warning>
  );
};

const ActionItem = ({
  ref,
  tabIndex,
  action,
  chained = false,
  readStream,
  onNavigate,
}: {
  ref?: Ref<HTMLLIElement>;
  tabIndex?: number;
  action: ListedAction;
  chained?: boolean;
  readStream: ReadStream;
  onNavigate: Navigate;
}) => {
  // Destinations sit under their group's own h2.
  const Heading = chained || action.destination ? 'h3' : 'h2';
  const { kind, name, when } = actionTitle(action);

  return (
    <li
      ref={ref}
      tabIndex={tabIndex}
      className={cn(
        'border-t py-4 text-small leading-[1.7]',
        'focus-visible:rounded-[4px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
        action.sensitive && [SEVERITY_TONE.warning, 'border-l-3 border-l-(--issue-ink) pl-3.5']
      )}
      data-action-type={action.type ?? (action.destination ? 'destination' : 'none')}
    >
      <div className="flex flex-wrap items-center gap-2">
        <ActionType action={action} />
        <Heading className="min-w-0 font-[550] [overflow-wrap:anywhere]">
          {kind} <ObjectName>{name}</ObjectName>
        </Heading>
      </div>
      <p className="mt-1.5 [overflow-wrap:anywhere] text-muted-foreground">
        {when}
        {action.context} · <code>{action.entry}</code>
      </p>
      {action.target && <ActionTarget target={action.target} readStream={readStream} onNavigate={onNavigate} />}
      <ActionNotes notes={action.notes} />
      <FollowingNote actions={action.following} />
      <ActionLinks action={action} onNavigate={onNavigate} />
      {action.next.length > 0 && (
        <ol
          className="mt-3 ml-1.5 border-l pl-3.5"
          aria-label={`Actions run after ${action.type ? `this /${action.type} action` : 'this action'}`}
        >
          {action.next.map((next) => {
            return <ActionItem key={next.key} action={next} chained readStream={readStream} onNavigate={onNavigate} />;
          })}
        </ol>
      )}
    </li>
  );
};

const ActionCoverage = ({ pdfiumShown }: { pdfiumShown: boolean }) => {
  return (
    <>
      <IssueNote>
        Read from the catalogue’s <code>/OpenAction</code> and <code>/AA</code>, its <code>/Names /JavaScript</code> tree, page{' '}
        <code>/AA</code>, annotation <code>/A</code> and <code>/AA</code>, form field <code>/A</code> and <code>/AA</code> and bookmark{' '}
        <code>/A</code> entries, with their <code>/Next</code> chains. Link and bookmark <code>/Dest</code> entries, which go to a
        destination without an action, are listed as destinations.
      </IssueNote>
      <IssueNote>
        XFA form scripts and actions inside other objects are not listed. A note below says when this document has an XFA form, or when a
        source was only partly read. Search Keys for <code>JS</code> to look for JavaScript actions that aren’t listed. XFA scripts are in
        the form’s XML, so that search doesn’t find them.
      </IssueNote>
      <IssueNote>
        Nothing is run. Targets and scripts are decoded values; check the holder’s Source or Original bytes for the stored syntax.
      </IssueNote>
      <IssueNote>
        The page a go-to action or a destination leads to is resolved from the destination and the page tree, through{' '}
        <code>/Names /Dests</code> or the catalogue’s <code>/Dests</code> for a named destination. The file doesn’t store the number.
      </IssueNote>
      {!pdfiumShown && <PdfiumNote />}
    </>
  );
};

/** The first four always show. The others show when the file has any. */
const FILTERS: ActionFilter[] = ['all', 'scripts', 'web-links', 'internal', 'opening', 'additional', 'launch', 'form-data', 'other-files'];

const ActionFilters = ({
  actions,
  filter,
  mayMiss,
  onChange,
}: {
  actions: PdfAction[];
  filter: ActionFilter;
  mayMiss: (kind: ActionFilter) => boolean;
  onChange: (filter: ActionFilter) => void;
}) => {
  const choices = useMemo(() => {
    return FILTERS.flatMap((kind, index) => {
      const { length } = kind === 'all' ? flattenActions(actions) : actionsOfKind(actions, kind);

      return index < 4 || length > 0 ? [{ count: length.toLocaleString('en-US'), kind }] : [];
    });
  }, [actions]);

  return (
    <div className="my-3.5 flex flex-wrap gap-1.5" role="group" aria-label="Kinds of action">
      {choices.map(({ count, kind }) => {
        return (
          <FilterButton
            key={kind}
            active={filter === kind}
            className="narrow:min-h-11"
            count={mayMiss(kind) ? `${count}+` : count}
            onClick={() => {
              onChange(kind);
            }}
          >
            {kind === 'all' ? 'All' : ACTION_KINDS[kind].label}
          </FilterButton>
        );
      })}
    </div>
  );
};

export const ActionsPanel = ({
  coverageOpen,
  filter,
  limit,
  locked,
  partial,
  recovered,
  report,
  scrollPositionRef,
  readStream,
  onCoverageOpenChange,
  onNavigate,
  onViewChange,
}: {
  coverageOpen: boolean;
  filter: ActionFilter;
  limit: number;
  locked: boolean;
  /** Whether the file may hold actions that aren't listed. */
  partial: boolean;
  recovered: boolean;
  report: PdfActionReport;
  scrollPositionRef: ScrollPosition;
  readStream: ReadStream;
  onCoverageOpenChange: (open: boolean) => void;
  onNavigate: Navigate;
  onViewChange: (view: { actionFilter?: ActionFilter; actionLimit?: number }) => void;
}) => {
  const scroll = useScrollRestoration(scrollPositionRef);
  const { actions, destinations, leftOut } = useMemo(() => {
    const listed: ListedAction[] = filter === 'all' ? report.actions : actionsOfKind(report.actions, filter);

    return { ...orderActions(listed), leftOut: markedCount(report.actions) - markedCount(listed) };
  }, [filter, report.actions]);
  // One limit covers both lists, so destinations show only once every action does.
  const total = actions.length + destinations.length;
  const shownDestinations = destinations.slice(0, Math.max(0, limit - actions.length));
  const focus = useRevealedItemFocus<HTMLLIElement>(limit, total);
  const pdfiumShown = namesPdfium(report);

  // The limit on destinations leaves out only links within the PDF, which All holds too.
  const mayMiss = (kind: ActionFilter) => {
    return partial || (report.destinationsFull === true && (kind === 'all' || kind === 'internal'));
  };

  const row = (action: ListedAction, index: number) => {
    return <ActionItem key={action.key} {...focus.itemProps(index)} action={action} readStream={readStream} onNavigate={onNavigate} />;
  };

  return (
    <PaneBody {...scroll} role="region" aria-label="PDF actions">
      <PaneIntro icon={Zap} title="Actions" />
      {!locked && (
        <ActionFilters
          actions={report.actions}
          filter={filter}
          mayMiss={mayMiss}
          onChange={(actionFilter) => {
            onViewChange({ actionFilter, actionLimit: ACTION_PAGE_SIZE });
          }}
        />
      )}
      {/* Both are in one status, so a choice is announced with the note. Below the filters, the note doesn't move them. */}
      <div role="status">
        <PaneSubtitle className="mb-2">
          {locked
            ? 'Actions are unavailable while the document is locked. Unlock it from Overview.'
            : statusText(report, filter, total, mayMiss(filter))}
        </PaneSubtitle>
        {leftOut > 0 && <LeftOutNote count={leftOut} />}
      </div>
      <IssueNote className="text-small leading-[1.7]">An empty list doesn’t prove a PDF is safe.</IssueNote>
      <ListCoverage open={coverageOpen} onOpenChange={onCoverageOpenChange}>
        <ActionCoverage pdfiumShown={pdfiumShown} />
      </ListCoverage>
      {pdfiumShown && <PdfiumNote />}
      {recovered && <RecoveredNote />}
      <ActionNotes notes={report.notes} />
      {actions.length > 0 && <ol aria-label="Actions">{actions.slice(0, limit).map(row)}</ol>}
      {shownDestinations.length > 0 && (
        <>
          <SectionHeading>Destinations</SectionHeading>
          <ol aria-label="Destinations">
            {shownDestinations.map((destination, index) => {
              return row(destination, actions.length + index);
            })}
          </ol>
        </>
      )}
      {total > limit && (
        <Button
          variant="outline"
          size="sm"
          className="narrow:min-h-11"
          onClick={() => {
            focus.showMore(limit + ACTION_PAGE_SIZE);

            onViewChange({ actionLimit: limit + ACTION_PAGE_SIZE });
          }}
        >
          Show more ({(total - limit).toLocaleString('en-US')} remaining)
        </Button>
      )}
    </PaneBody>
  );
};
