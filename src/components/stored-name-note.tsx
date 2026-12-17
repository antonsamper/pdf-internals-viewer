import { visibleStoredName } from '@/lib/pdf/downloads';

/**
 * Says that a download name was cleaned and shows the name stored in the PDF. Whitespace is preserved so a run of spaces, or a space at
 * either end, doesn't collapse into what the cleaned name shows. `bdi` keeps right-to-left letters in the name from reordering the
 * punctuation around it.
 */
export const StoredNameNote = ({ storedName }: { storedName: string }) => {
  return (
    <span className="text-caption [overflow-wrap:anywhere] text-muted-foreground">
      Name cleaned for saving. Decoded stored name: “<bdi className="font-mono whitespace-pre-wrap">{visibleStoredName(storedName)}</bdi>”
    </span>
  );
};
