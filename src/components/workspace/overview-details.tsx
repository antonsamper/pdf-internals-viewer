import type { DetailRow } from '@/lib/document-details';
import type { DocumentDetails, PdfObjectRecord } from '@/lib/pdf/types';

import { Note } from '@/components/inspector/notes';
import { SectionHeading } from '@/components/inspector/pane';
import { ReferenceButton } from '@/components/inspector/reference-button';
import { detailRow, detailsInDoubt, foundType } from '@/lib/document-details';

const Detail = ({ row: { label, notes, value } }: { row: DetailRow }) => {
  return (
    <div className="flex justify-between gap-3 border-b py-2.75 text-detail" data-detail={label.toLowerCase()}>
      <dt className="w-[36%] shrink-0">
        <span className="text-muted-foreground">{label}</span>
        {notes.map((note) => {
          return (
            <span key={note} className="block text-caption text-muted-foreground">
              {note}
            </span>
          );
        })}
      </dt>
      {/* Clipped, because marks stacked on a letter would otherwise paint over the rows around it. */}
      <dd className="min-w-0 overflow-hidden [overflow-wrap:anywhere] whitespace-pre-wrap">{value !== undefined && <bdi>{value}</bdi>}</dd>
    </div>
  );
};

const ObjectLink = ({ id, onNavigate }: { id: string; onNavigate: (id: string) => void }) => {
  return (
    <ReferenceButton
      className="text-caption narrow:tap-area"
      aria-label={`Open ${id} obj`}
      onClick={() => {
        return onNavigate(id);
      }}
    >
      {id} obj
    </ReferenceButton>
  );
};

const SOURCE_NOTES: Record<NonNullable<DocumentDetails['from']>, string> = {
  'earlier-version': 'The latest update to this file left out the link to these details, so the link in an earlier version was used.',
  'other-trailer': 'This file has more than one trailer. The first leaves out the link to these details, so another one was used.',
};

const unreadable = (problem: NonNullable<DocumentDetails['problem']>, from: DocumentDetails['from'], canUnlock: boolean) => {
  if (problem === 'locked') {
    return canUnlock
      ? 'Locked. Unlock the PDF to read any title, author, producer and dates it has.'
      : 'Locked. The inspector can’t decrypt this PDF, so it can’t read any title, author, producer or dates it has.';
  }

  if (problem === 'encryption-left-out') {
    return 'This file’s encryption settings are missing from its newest trailer. These details may still be encrypted, so they aren’t shown.';
  }

  if (problem === 'unresolved' && from === 'earlier-version') {
    return 'An earlier version of this file linked to document information, but the inspector can’t find or read it in the file now.';
  }

  const fault =
    problem === 'unresolved'
      ? 'The document information reference leads to no object the inspector could read.'
      : `The document information should be a dictionary, but it is ${foundType(problem)}, so it can’t be read.`;

  return from ? `${fault} ${SOURCE_NOTES[from]}` : fault;
};

/** The title, author, producer and dates from the document information dictionary, as the file gives them. */
export const OverviewDetails = ({
  canUnlock,
  details,
  objectMap,
  recovered,
  onNavigate,
}: {
  /** False when the inspector doesn't support the encryption, so no password would help. */
  canUnlock: boolean;
  details: DocumentDetails;
  objectMap: Map<string, PdfObjectRecord>;
  /** The cross-references were rebuilt by scanning, which can take /Info from any trailer in the file. */
  recovered: boolean;
  onNavigate: (id: string) => void;
}) => {
  const { from, id, problem } = details;
  const link = id && objectMap.has(id) ? <ObjectLink id={id} onNavigate={onNavigate} /> : undefined;

  return (
    <section aria-labelledby="details-heading" data-document-details>
      <SectionHeading id="details-heading">Document details</SectionHeading>
      {problem ? (
        <Note>
          {unreadable(problem, from, canUnlock)} {link && <>See {link}.</>}
        </Note>
      ) : (
        <>
          <dl>
            {details.details.map((detail) => {
              return <Detail key={detail.key} row={detailRow(detail)} />;
            })}
          </dl>
          <Note className="mt-3">
            Decoded from the document information dictionary{link ? <>, {link}</> : ' in the trailer'}. {from && `${SOURCE_NOTES[from]} `}
            The program that wrote the file sets these values, and nothing checks them.
            {recovered && ' The cross-references were rebuilt, so they may come from an older version of the file.'}
            {detailsInDoubt(details, objectMap) && ' The inspector has warnings about an object they come from, so some may be wrong.'}
          </Note>
        </>
      )}
    </section>
  );
};
