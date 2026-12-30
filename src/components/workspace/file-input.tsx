import type { Ref } from 'react';

/** The hidden input behind every Open button and the keyboard shortcut. */
export const FileInput = ({ ref, onFile }: { ref: Ref<HTMLInputElement>; onFile: (file: File) => void }) => {
  return (
    <input
      ref={ref}
      type="file"
      accept=".pdf,application/pdf"
      hidden
      aria-label="Open local PDF"
      onChange={(event) => {
        const file = event.target.files?.[0];

        if (file) {
          onFile(file);
        }

        // Choosing the same file again has to count as a change.
        event.target.value = '';
      }}
    />
  );
};
