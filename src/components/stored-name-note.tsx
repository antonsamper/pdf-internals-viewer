import { visibleStoredName } from '@/lib/pdf/downloads';

/**
 * Says that a download name was cleaned and shows the name stored in the PDF. Whitespace is preserved so a run of spaces, or a space at
 * either end, doesn't collapse into what the cleaned name shows.
 */
export const StoredNameNote = ({ storedName }: { storedName: string }) => {
  return (
    <span className="text-caption [overflow-wrap:anywhere] text-muted-foreground">
      Name cleaned for saving. Stored as “<span className="font-mono whitespace-pre-wrap">{visibleStoredName(storedName)}</span>”
    </span>
  );
};
