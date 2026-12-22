/**
 * Tells screen readers that a PDF is opening, or why it didn't open. The visible messages aren't live regions, because
 * changing pane or page removes one and shows another, which would announce the same message again or not at all. This stays
 * mounted outside the panes and pages.
 */
export const OpeningAnnouncer = ({ busy, error, opening }: { busy: boolean; error: string | null; opening: number }) => {
  return (
    <div className="sr-only">
      {/* A new key replaces the text, so an opening or error that repeats the last one's words is announced too. */}
      <div role="status">{busy && <p key={opening}>Opening PDF…</p>}</div>
      {error && (
        <p key={opening} role="alert">
          {error}
        </p>
      )}
    </div>
  );
};
