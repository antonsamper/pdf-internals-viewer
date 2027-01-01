import type { PdfIssue } from '@/lib/pdf/issues';

import { leadingIssue } from '@/lib/pdf/issues';

/**
 * Tells screen readers that a PDF is opening, why it didn't open, or that it looks cut off or saved as text. The visible messages aren't live
 * regions, because changing pane or page removes one and shows another, which would announce the same message again or not at all. This stays
 * mounted outside the panes and pages.
 */
export const OpeningAnnouncer = ({
  busy,
  error,
  issues,
  opening,
}: {
  busy: boolean;
  error: string | null;
  issues: PdfIssue[];
  opening: number;
}) => {
  const leading = leadingIssue(issues);

  return (
    <div className="sr-only">
      {/* A new key replaces the text, so an opening or error that repeats the last one's words is announced too. */}
      <div role="status">{busy && <p key={opening}>Opening PDF…</p>}</div>
      {/* On its own and without a key, so a file that is turned away while this one stays open doesn't announce it again. */}
      <div role="status">
        {leading && (
          <p>
            {leading.title}. {leading.summary}
          </p>
        )}
      </div>
      {error && (
        <p key={opening} role="alert">
          {error}
        </p>
      )}
    </div>
  );
};
