import { ArticleActionLink, ArticleActions, Lead } from '@/components/prose';
import { MAX_DECODED_BYTES, MAX_DISPLAY_BYTES, MAX_FILTER_CHAIN, MAX_INPUT_BYTES, MAX_MARKDOWN_TEXT, MAX_OBJECTS } from '@/lib/pdf/limits';
import { ALL_SAMPLES, PRIVACY_SUMMARY } from '@/lib/site-content';

const MiB = 1024 * 1024;

export const FeaturesPage = function FeaturesPage() {
  return (
    <>
      <Lead>
        PDF Internals opens a PDF in your browser and shows the objects, references, streams and bytes that make it work. This page lists
        everything the inspector can do, with a link to the guide or example that shows each part in use.
      </Lead>
      <p>
        Every feature is read-only: nothing here edits, repairs or saves the file. For the limits on each feature, see the{' '}
        <a href="/limitations">limitations</a>.
      </p>
      <OpenSection />
      <StructureSection />
      <ObjectsSection />
      <StreamsSection />
      <BytesSection />
      <SearchSection />
      <PreviewSection />
      <ResourcesSection />
      <ActionsSection />
      <CompareSection />
      <PrivacySection />
      <LimitsSection />
      <ArticleActions>
        <ArticleActionLink href="/?sample=minimal">Explore a simple sample PDF →</ArticleActionLink>
        <ArticleActionLink href="/">Open the inspector →</ArticleActionLink>
      </ArticleActions>
    </>
  );
};

const OpenSection = function OpenSection() {
  return (
    <>
      <h2>Open a PDF</h2>
      <dl>
        <dt>Local files</dt>
        <dd>
          Choose a file with Open PDF or <kbd>⌘</kbd> / <kbd>Ctrl</kbd> + <kbd>O</kbd>, or drop it anywhere on the window. Files up to{' '}
          {MAX_INPUT_BYTES / MiB} MiB and {MAX_OBJECTS.toLocaleString('en-US')} objects are indexed in a background worker. You can open
          another file the same way while a PDF is open. If that file is empty, too large, can't be read at all or isn't a PDF, the open PDF
          stays as it was.
        </dd>
        <dt>Sample PDFs</dt>
        <dd>
          {ALL_SAMPLES.length} bundled sample files, from <a href="/?sample=minimal">a simple page</a> to a broken cross-reference table.
          Each guide and example links to the sample it uses.
        </dd>
        <dt>Encrypted PDFs</dt>
        <dd>
          Files with an empty opening password unlock automatically. For other files, enter the opening or owner password; it stays in
          memory and is cleared when you close the document. Original bytes stay available while a file is locked. File details lists what
          an unlocked file asks readers not to allow, such as printing, copying text or filling in forms. Each reader app decides whether to
          follow that, and PDF Internals still shows and saves the contents. If the last update left the encryption settings out, the
          inspector uses those from the version before it, and Issues says so.
        </dd>
        <dt>Damaged files</dt>
        <dd>
          When the parser has to recover a damaged cross-reference table, the status bar says Recovered structure and Issues reports it. If
          most of its offsets are wrong, or they lead to no page, the inspector scans the file for the objects. When that finds more and
          loses nothing, Issues says how many offsets are wrong, and by how many bytes if they are all out by the same amount. A damaged
          encrypted file is decrypted as an intact one is, object streams included. When a file can’t be parsed at all, its original bytes
          can still be inspected. A download that was cut short is named as such: the overview and Issues start with “This file looks
          incomplete”, or “may be incomplete” when the inspector can’t be sure, and say what you can still explore. So is a file that looks
          as if it was saved as text, which loses data for good. A file that isn’t a PDF at all gets an error that says so, and a PDF still
          encoded as base64 gets one that tells you to decode it. Issues lists an object whose <code>stream</code> keyword is damaged. In a
          recovered file, it also lists objects that are broken or cut off. If one view fails on part of a file, it says so in place with
          Try again, and the other panels keep working. If you lose your connection before the page preview or page text search has loaded,
          Try again loads it once you are back online, and your PDF stays open. If PDF Internals was updated after you opened the page, it
          asks you to reload instead.
        </dd>
        <dt>Document overview</dt>
        <dd>
          Starts with the findings: how many issues, scripts, web links and attachments there are, each linked to its list, the most
          important issue in plain words, and what happens when the PDF opens. Shortcuts to the catalogue, the first page and the page
          preview follow, then the title, author, producer, and creation and modification dates when the file has them, with a link to the
          object they come from. Dates keep the time zone the file gives. Next come the PDF version, file size, page count and rotation, the
          number of indirect objects, the cross-reference format (or “rebuilt” when the cross-references had to be rebuilt by scanning the
          file) and the encryption status. The triage counts are below them. A locked file shows its password form above the findings, which
          say Locked until you unlock it. The findings also give the first web address and how many attached files can run code.
        </dd>
      </dl>
      <p>
        See <a href="/guide">how to inspect a PDF in your browser</a>, <a href="/examples/broken-xref">what a PDF error looks like</a> and
        the <a href="/limitations">file size and encryption limits</a>.
      </p>
    </>
  );
};

const StructureSection = function StructureSection() {
  return (
    <>
      <h2>Explore the structure</h2>
      <dl>
        <dt>Explorer sections</dt>
        <dd>
          Overview, Document catalogue, Pages, Resources, All objects, File structure, Issues and Actions. Pages, Resources, Issues and
          Actions show a count next to their name. Pages, Resources and All objects list their objects; select one to open it in the
          inspector. Pages also has a field that opens a page by its number. All objects counts the objects and can list only those of one
          type, such as fonts. Rows start with a page’s number, the name of a font, attachment or form field, an image’s size, the kind of
          an accessibility tag or the object’s type, and the object number follows. A figure’s tag says when it has no alternative text. The
          Resources list follows the type and search text chosen in the resource browser, and says how many of the resources it shows. In
          each list, the arrow keys, Home, End, Page Up and Page Down move between rows, and Tab leaves the list.
        </dd>
        <dt>Page tree</dt>
        <dd>
          Scroll through every page of the PDF. A page opened another way, such as by its number, from the preview or from a link, is marked
          in the list and scrolls into view. Expand a page to see its content streams, resources and annotations. Each font, image or other
          object in it starts with what it is, followed by the name the page uses for it, such as <code>/F1</code>, and the object number.
          Resources inherited from a parent page node are labelled as inherited, and shared references are marked. A page the page tree
          lists more than once appears under each of its page numbers. A page written directly in the page tree, without an object of its
          own, shows where it is written. Issues says when a <code>/Count</code> doesn’t match the pages, and which pages PDFium leaves out
          or can’t load because of it. It also names each <code>/Kids</code> entry that leads to no page, or to a page written as a stream.
        </dd>
        <dt>Bookmarks in this PDF</dt>
        <dd>
          Pages lists the document’s own bookmarks below the page field, nested as in the file. Select one to open its page. One that leads
          to no page, or that would open a website or run something, says so and does nothing. A note says when some may be missing.
        </dd>
        <dt>File structure</dt>
        <dd>
          The trailer dictionary and the cross-reference entry point, with the startxref bytes selectable in Original bytes. An offset that
          leads to whitespace or a comment selects the cross-reference section after it. An offset outside the file is reported instead,
          with nothing to select. When the file has bytes before its header, a note says whether the offset counts from the header or from
          the start of the file. In a file whose cross-references were rebuilt by scanning, the trailer is labelled as rebuilt, with a note
          on where each of its values comes from: computed, from the catalogue recovery chose, or copied from a named trailer.
        </dd>
        <dt>Exploration trail</dt>
        <dd>
          A clickable breadcrumb of the route you took, such as a page, its <code>/Resources</code>, its <code>/Font</code> and the font.
          Pages, fonts, images, attachments, form fields and tags have their names in it, with the object number after each, as in the
          heading of the open object.
        </dd>
        <dt>Back and Forward</dt>
        <dd>Retrace objects, inspector tabs, sections and byte ranges, here or in the browser, each with its scroll position.</dd>
        <dt>Layout</dt>
        <dd>
          Three resizable panes on desktop: Explorer, Inspector and Original bytes. On a small screen, tabs switch between them. Light and
          dark themes follow your device until you choose one.
        </dd>
      </dl>
      <p>
        See <a href="/guides/inspect-pdf-objects">objects and references</a> and{' '}
        <a href="/examples/inherited-resources">where a page’s resources came from</a>.
      </p>
    </>
  );
};

const ObjectsSection = function ObjectsSection() {
  return (
    <>
      <h2>Inspect objects and references</h2>
      <dl>
        <dt>Properties</dt>
        <dd>
          The parsed value of each object as a tree. Common keys such as <code>/MediaBox</code> have a short explanation, and long arrays
          load in batches.
        </dd>
        <dt>References and Referenced by</dt>
        <dd>
          Outgoing and incoming references, each with the key path that holds it, such as <code>/Resources → /Font</code>. Follow a
          reference to open its object, or expand it inline to keep the surrounding dictionary in view.
        </dd>
        <dt>Effective page resources</dt>
        <dd>
          The resources available to a page, including those inherited from the page tree, with where they came from and the size of each
          image.
        </dd>
        <dt>Source</dt>
        <dd>
          The object’s syntax, labelled by where it came from: the original file, a decoded object stream, or values reconstructed by the
          parser when the exact syntax is unavailable.
        </dd>
        <dt>Object summaries and warnings</dt>
        <dd>
          A plain-language description of what each object is, plus warnings such as unresolved references. For a form field, it gives the
          kind of field, its name, what it contains, and whether it is read-only or required. It doesn’t repeat what a password field
          contains.
        </dd>
        <dt>Copy as Markdown</dt>
        <dd>
          Copy an object as one Markdown block to paste into an AI chat or an issue: its ID, type, properties, references in both
          directions, source byte range, source and stream data. Raw, decoded and incomplete data are labelled, and source or stream data
          past {MAX_MARKDOWN_TEXT / 1024} KiB is cut with a note. Nothing leaves your browser until you paste it.
        </dd>
      </dl>
      <p>
        See <a href="/guides/inspect-pdf-objects">what 3 0 R means</a> and <a href="/examples/page-rotation">why a page is rotated</a>.
      </p>
    </>
  );
};

const StreamsSection = function StreamsSection() {
  return (
    <>
      <h2>Read streams and drawing instructions</h2>
      <dl>
        <dt>Raw stream and Decoded</dt>
        <dd>
          The stored bytes and the decoded bytes of every stream, with its filter chain. The inspector decodes Flate, ASCIIHex and ASCII85,
          alone or in chains of up to {MAX_FILTER_CHAIN}, and up to {MAX_DECODED_BYTES / MiB} MiB per stream. When Flate data is cut off or
          damaged, Decoded shows what comes before that point and says it may be incomplete. Other filters keep the raw view.
        </dd>
        <dt>Readable instructions</dt>
        <dd>
          Page content streams and Form XObjects are shown as a list of drawing instructions, each with a one-line explanation and its
          decoded offset. Font and image names link to their objects. Switch to Decoded byte text for the plain decoded stream.
        </dd>
        <dt>Resource context</dt>
        <dd>When several pages share a content stream, choose which page’s resources the instruction links resolve against.</dd>
      </dl>
      <p>
        See <a href="/guides/decode-pdf-streams">how to inspect and decode PDF streams</a> and the{' '}
        <a href="/limitations">decoding limits</a>.
      </p>
    </>
  );
};

const BytesSection = function BytesSection() {
  return (
    <>
      <h2>Check the original bytes</h2>
      <dl>
        <dt>Hex view</dt>
        <dd>
          The whole file as offsets, hexadecimal and text, with marks for line feeds, carriage returns and tabs. The selected object’s bytes
          are outlined when its location is known. Clicking a byte opens the object that contains it and marks the byte in both columns.
        </dd>
        <dt>Selection details</dt>
        <dd>The line below the bytes names the selected byte and the object, with their offsets and the object’s length.</dd>
        <dt>Go to offset</dt>
        <dd>
          Jump to a decimal offset, or a hexadecimal one starting with <code>0x</code>. Offsets can be shown in either base.
        </dd>
        <dt>Copy bytes</dt>
        <dd>Copy the selected bytes as hexadecimal.</dd>
        <dt>Keyboard navigation</dt>
        <dd>Move the selected byte with the arrow keys, Home and End, and press Enter to inspect the object that contains it.</dd>
      </dl>
      <p>
        See <a href="/guide">the keyboard shortcuts</a> and <a href="/examples/find-text-source">finding the source bytes behind text</a>.
      </p>
    </>
  );
};

const SearchSection = function SearchSection() {
  return (
    <>
      <h2>Search</h2>
      <p>
        Press <kbd>⌘</kbd> / <kbd>Ctrl</kbd> + <kbd>K</kbd> to focus search, then choose a mode:
      </p>
      <dl>
        <dt>Objects</dt>
        <dd>
          Object numbers, such as <code>17 0 obj</code>, labels, types and the names shown in the lists, such as <code>Helvetica</code> or{' '}
          <code>Figure</code>. <code>Page 12</code> finds page 12 by its number in Pages.
        </dd>
        <dt>Keys</dt>
        <dd>
          Dictionary key names, such as <code>MediaBox</code> or <code>JavaScript</code>.
        </dd>
        <dt>Page text</dt>
        <dd>
          Words as they appear on the page, grouped by page. Where the font and stream allow it, each match maps back to the bytes that draw
          it, in the original file or in the decoded stream. Otherwise it points to a candidate content stream. Matches appear before the
          search has checked the pages for content streams that are cut off or damaged. If it finds one, the results say they may be
          partial, even when nothing matches. From the page preview, a search keeps the preview open and its matches show there. Matches on
          a page written directly in the page tree, without an object of its own, are counted but not listed.
        </dd>
        <dt>When page text search finds nothing</dt>
        <dd>
          The results show the start of the PDF’s text as it copies, to compare with the page, because a font can give other letters than it
          draws. They also say how many pages have no text to search or couldn’t be fully checked. Text in form fields isn’t searched, and
          the results say so when the PDF has any.
        </dd>
        <dt>File text</dt>
        <dd>The original file bytes, read as Latin-1 text.</dd>
        <dt>File hex</dt>
        <dd>A sequence of hexadecimal byte values.</dd>
        <dt>Decoded streams</dt>
        <dd>
          Text in the first {MAX_DISPLAY_BYTES / 1024} KiB of each decoded stream. When the search can’t read all of a stream, the results
          say they are partial.
        </dd>
      </dl>
      <p>
        Step through results with the previous and next buttons or the arrow keys. See{' '}
        <a href="/guides/search-bookmark-compare">how to search, save places and compare</a> and{' '}
        <a href="/examples/incorrect-text">why copied text can differ from the page</a>. The{' '}
        <a href="/limitations">page text search limits</a> explain when a match can’t be mapped to bytes.
      </p>
    </>
  );
};

const PreviewSection = function PreviewSection() {
  return (
    <>
      <h2>Preview pages</h2>
      <dl>
        <dt>Page preview</dt>
        <dd>
          Render any page locally with PDFium, at 50% to 200% zoom. The preview opens at the page you last selected. Step through the pages,
          or type a page number to go straight there. When the page is larger than its pane, press Tab to reach it and scroll with the arrow
          keys, Page Up and Page Down. Your selection, Back and Forward stay as they were until you choose <strong>Inspect page</strong>,
          which opens the page you are looking at in the inspector. A page written directly in the page tree has no object to open, and the
          preview says so. A very long or very large page renders at a lower resolution, or shows a message if it’s too large to preview. If
          you select a page that PDFium doesn’t load, the preview says so. It also stops with a message if PDFium takes too long to open the
          file or draw a page. After a slow page, you can still preview the others. When PDFium can’t open the file at all, the preview says
          so. See the <a href="/limitations">preview limits</a>.
        </dd>
        <dt>Search highlights</dt>
        <dd>Open page preview from a page-text result to see its matches highlighted on the rendered page.</dd>
      </dl>
      <p>
        The preview renderer is separate from the parser, so a page can render even when the inspector can’t decode some of its streams. See{' '}
        <a href="/pdf-inspector-vs-viewer">when to use an inspector or a viewer</a>.
      </p>
    </>
  );
};

const ResourcesSection = function ResourcesSection() {
  return (
    <>
      <h2>Find fonts, images and attachments</h2>
      <dl>
        <dt>Resource browser</dt>
        <dd>
          Fonts, images, Form XObjects and attachments, with counts, a filter and the pages each resource is available to. Each font is
          headed with its name and each image with its size in pixels and each attachment with its filename, next to the object number. A
          font has one card, which says first whether it’s embedded, then whether the PDF has no record of its letters. Fonts also show
          their subtype and encoding; images show their colour space, and a thumbnail when the format allows, which an opened image shows
          too. Image masks and soft masks are labelled. Each card with an image, form, attachment or font file says how much its data takes
          up in the PDF, and Largest first puts the biggest at the top. An image’s card also gives the largest size a page draws it at, and
          the pixels per inch that makes. Overview adds up those sizes for each kind, beside the size of the file, and each total opens that
          kind with the largest first. When part of an object is past an inspection limit, it says attachments may be missing and links to
          that object. It also says so when the download list reaches its limit. A long download list, here or in an object's view, shows
          its first 20 files and a Show more button.
        </dd>
        <dt>Download font</dt>
        <dd>Save an embedded font program. Subset fonts are marked, because they may contain only the characters the PDF uses.</dd>
        <dt>Download image</dt>
        <dd>
          Save a JPEG as stored, or convert an RGB, greyscale, 1-bit or palette image to PNG with its transparency. A JPEG with a
          transparency mask can be saved either way.
        </dd>
        <dt>Download attachment</dt>
        <dd>
          Save the decoded contents of an embedded file under a cleaned copy of its name. When cleaning changed the name, the row says so
          and shows the stored name. A file that can run code when opened, such as an <code>.exe</code> or <code>.html</code> file, has a
          badge and shows a warning first. Save anyway saves it unchanged.
        </dd>
        <dt>Cut-off data</dt>
        <dd>
          When a stream’s data ends partway through its last predictor row, a font, image or attachment is saved without that row, and the
          line with its size says so. An image that is then short of pixels can’t be exported, and the error gives the reason.
        </dd>
      </dl>
      <p>
        See <a href="/guides/find-pdf-fonts-images">fonts and images</a>, <a href="/guides/find-pdf-attachments">attachments</a> and{' '}
        <a href="/examples/large-pdf">why a one-page PDF is so large</a>. The <a href="/limitations">export limits</a> say which fonts,
        images and attachments can be saved.
      </p>
    </>
  );
};

const ActionsSection = function ActionsSection() {
  return (
    <>
      <h2>Review actions and issues</h2>
      <dl>
        <dt>Actions</dt>
        <dd>
          Actions from the catalogue, document-level scripts, pages, annotations, form fields and the outline, with what triggers each one,
          such as When the document opens. Scripts, launch actions and form submissions are flagged and listed first, followed by other
          actions and then destinations. “What this list covers” says which sources the panel reads and which it leaves out. A note says
          when the xref table and its <code>/XRefStm</code> stream give the same object number different objects, so a reader may run other
          actions, and whether PDFium uses the same entry as Actions. Another says when PDFium would rebuild a hybrid file’s
          cross-references and read different objects, including when it can’t load an <code>/XRefStm</code> stream. The same note appears
          when PDFium rebuilds because the first in-use entry of the oldest xref table or the catalogue’s entry doesn’t lead to its object.
          It appears too when PDFium counts no pages, or too many to open, rebuilds the cross-references for that and then reads different
          objects, if the inspector can tell what PDFium counts. It also appears when PDFium would read a catalogue that the
          cross-references mark free or leave out, or a different copy when PDFium keeps an entry, free or in use, with a higher generation
          than the in-use one, another in-use entry instead of the inspector’s one, or an entry from an <code>/XRefStm</code> stream the
          inspector can’t parse. If the catalogue PDFium keeps, or finds after a rebuild, isn’t a dictionary or a reference to one, the note
          says PDFium can’t open the file. If PDFium has a catalogue after a rebuild but finds no page, or still counts too many, the note
          says whether it can’t open the file or opens it without pages. If PDFium may have read another copy of the catalogue before the
          rebuild, the note says it may read a different one. A note also says when PDFium keeps an older entry for any other object, such
          as an action or the page tree, and reads another copy of it, none, or one the inspector takes as free. Others say when the file
          has more than one catalogue and which one Actions reads, when a rebuilt file's last trailer names no usable catalogue, and when a
          rebuilt encrypted file keeps its catalogue or page tree in an encrypted object stream, which PDFium can’t read. A note says when a
          source was read only in part, however many other notes the file causes. Filters narrow the list to one kind, such as scripts or
          web links, with how many there are.
        </dd>
        <dt>Triage</dt>
        <dd>
          Counts in the document overview of what to check in a file you don’t trust: actions that start when the document opens,{' '}
          <code>/AA</code> entries, scripts, launch actions, form data actions, web links, links to other files, attachments, an XFA form,
          object streams and bytes after the last <code>%%EOF</code>. Each count links to what it counted in Actions or Resources, the
          object or the byte range. Checks that ran in full and found nothing are under “Show checks that found nothing”. When a source was
          only partly read, the structure was recovered, the end of the file may be missing or an object couldn’t be read, a count is shown
          as a minimum, and a zero reads “None found, check incomplete” and stays in view. The counts give no verdict. For a signed PDF,
          Triage also counts the signatures and timestamps, and the bytes after the part the last signature covers, or the last timestamp
          when nobody signed. It <a href="/limitations">doesn’t verify them</a>.
        </dd>
        <dt>Go-to targets</dt>
        <dd>
          Go-to actions, and links and bookmarks with a <code>/Dest</code> entry, show the page they lead to, including named destinations,
          with a link to the page object. Use this to check that a table of contents goes where its labels say. A link’s heading gives its
          page or address, and a bookmark’s gives its name.
        </dd>
        <dt>Show decoded script</dt>
        <dd>Read a script as text. Nothing is run.</dd>
        <dt>Issues</dt>
        <dd>
          Parser errors, warnings and inspection limits, each with a plain title, a short explanation, its technical name and a link to the
          affected object, to the place in the file where a missing object should be, or to the file structure. Labels mark the issues that
          may affect what you see and those where readers may differ. Many issues have a section to open for the full account, such as how
          PDFium decides what to read. Issues that say the same about several objects share one row, which opens to list each object. “What
          this list covers” says what the inspector does not check.
        </dd>
      </dl>
      <p>
        See <a href="/guides/investigate-suspicious-features">how to investigate suspicious features</a> and{' '}
        <a href="/examples/opening-action">an automatic opening action</a>. The <a href="/limitations">action limits</a> list what the
        Actions panel doesn’t read, and <a href="/reader-differences">why PDF readers can disagree</a> explains the notes about PDFium. An
        empty list doesn’t prove a PDF is safe, and the panel always says so.
      </p>
    </>
  );
};

const CompareSection = function CompareSection() {
  return (
    <>
      <h2>Save places and compare</h2>
      <dl>
        <dt>Saved places and notes</dt>
        <dd>
          Save an object or a byte range and add a note. A saved place is named after its page, font, image or other object. Selecting it
          returns to the same object, tab and selection. Saved places are restored when you reopen the same PDF, even under another name.
          Undo brings back the last one you removed.
        </dd>
        <dt>Pin to compare</dt>
        <dd>
          Pin one object and select another to compare their dictionaries side by side, key by key. Show differences only hides the keys
          that match.
        </dd>
      </dl>
      <p>
        See <a href="/guides/search-bookmark-compare">how to search, save places and compare</a> and{' '}
        <a href="/examples/repeated-logo">why the same logo is stored several times</a>. Comparison checks dictionary keys and values, not
        stream bytes; see the <a href="/limitations">comparison limits</a>.
      </p>
    </>
  );
};

const PrivacySection = function PrivacySection() {
  return (
    <>
      <h2>Privacy</h2>
      <p>
        {PRIVACY_SUMMARY} Read <a href="/privacy">privacy and browser storage</a> for what the site loads and what it stores.
      </p>
    </>
  );
};

const LimitsSection = function LimitsSection() {
  return (
    <>
      <h2>What it doesn’t do</h2>
      <p>
        PDF Internals doesn’t edit, repair or save PDFs, validate signatures, show older revisions of an object or run OCR. The{' '}
        <a href="/limitations">limitations</a> list file sizes, decoding support and the cases where results are partial.
      </p>
    </>
  );
};
