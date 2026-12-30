import { Lead } from '@/components/prose';
import { MAX_DECODED_BYTES, MAX_DISPLAY_BYTES, MAX_DOWNLOAD_ENTRIES } from '@/lib/pdf/limits';
export const AttachmentsGuide = function AttachmentsGuide() {
  return (
    <>
      <Lead>
        A PDF can carry other files inside it. Use the attachment list to find them, then inspect their references or download their
        contents.
      </Lead>
      <h2>Find an embedded file</h2>
      <ol>
        <li>
          Open your PDF and choose <strong>Resources → Attachments</strong>.
        </li>
        <li>Search by filename, then select an entry to inspect its object.</li>
        <li>
          Click <strong>Download attachment</strong> in the list or inspector to save its decoded contents. Inspecting a reference does not
          open the attached file.
        </li>
        <li>
          If the file's type can run code when opened, such as <code>.exe</code>, <code>.lnk</code>, <code>.sh</code> or <code>.html</code>,
          a warning appears first. Choose <strong>Save anyway</strong> to save it unchanged, or <strong>Cancel</strong>.
        </li>
      </ol>
      <p>
        The name shown and saved is a cleaned copy of the stored one, so it can't hide its real file type. Folders are dropped. Control,
        invisible and text-direction characters, and the characters Windows rejects (<code>{'<>:"|?*'}</code>), become <code>_</code>. Emoji
        and scripts such as Persian keep a single joiner or variation selector where they need one. Any whitespace becomes an ordinary
        space, runs of it become one, and dots and spaces at either end are removed. Reserved Windows names such as <code>CON</code> get a{' '}
        <code>_</code>. Long names are cut to 180 UTF-16 code units, so a name with emoji keeps fewer characters. A final extension of up to
        16 code units with no spaces stays, and the cut comes out of the rest of the name. The stored name is in the file specification’s{' '}
        <code>/UF</code> or <code>/F</code> entry.
      </p>
      <p>
        When cleaning changed the name, the row says <strong>Name cleaned for saving</strong> and shows the decoded stored name below the
        cleaned one. Hidden characters and any whitespace other than a space appear as code points such as <code>⟨U+202E⟩</code>, runs of
        spaces are kept, and a name longer than 200 UTF-16 code units is cut short. Where stored names that clean to the same name share a
        row, it shows the first stored name that cleaning changed.
      </p>
      <p>
        Each attachment is listed once per stream, filename and stored name, except in very large objects, where a stream is listed once.
        The list includes file specifications in the name tree, annotations, <code>/AF</code> arrays and actions, and streams marked{' '}
        <code>/Type /EmbeddedFile</code> that no file specification names. The size shown is the complete decoded file size where available.
        The Explorer lists the same resources as the filter. Resource filters persist when you inspect an object and return, and reset when
        you open another PDF.
      </p>
      <h2>Follow the references</h2>
      <p>
        In <strong>Document catalogue</strong>, follow <code>/Names</code> → <code>/EmbeddedFiles</code>. A name tree uses{' '}
        <code>/Kids</code> or <code>/Names</code> entries to lead to file specifications. Follow a file specification’s <code>/EF</code>{' '}
        reference to its embedded file stream.
      </p>
      <p>This illustrative file specification is not part of a bundled sample:</p>
      <pre>
        <code>{`<< /Type /Filespec
   /F (notes.txt)
   /EF << /F 12 0 R >> >>`}</code>
      </pre>
      <p>
        Here <code>/F (notes.txt)</code> names the file; <code>12 0 R</code> inside <code>/EF</code> points to the stream holding its
        contents. Follow that reference and check its dictionary and decoded bytes.
      </p>
      <p>
        Also check a page’s <code>/Annots</code> for <code>/FileAttachment</code> annotations and their <code>/FS</code> references, and
        look for associated files under <code>/AF</code>. Attachments may not appear in the page preview.
      </p>
      <h2>Understand the limits</h2>
      <p>
        Downloads require supported filters and are limited to {MAX_DECODED_BYTES / 1024 / 1024} MiB per decoded file. Incomplete files are
        not downloaded. The list covers indexed objects; unavailable or unparsed objects may contain other files. An empty list does not
        prove that the PDF has no attachments.
      </p>
      <p>
        If part of an object is nested too deeply or holds too many values to read, Resources says attachments may be missing and links to
        that object. Open its <strong>Source</strong> tab and look for <code>/EF</code> entries there. The download list also stops at{' '}
        {MAX_DOWNLOAD_ENTRIES.toLocaleString('en-US')} entries, and Resources says so when a file reaches that limit.
      </p>
      <p>
        For files you do not trust, continue with <a href="/guides/investigate-suspicious-features">investigating suspicious features</a>{' '}
        before opening an extracted attachment.
      </p>
    </>
  );
};

export const SearchGuide = function SearchGuide() {
  return (
    <>
      <Lead>
        Find a value, bookmark the evidence, and pin an object to compare it with another. These tools leave the original PDF unchanged.
      </Lead>
      <h2>Choose what to search</h2>
      <p>Use Ctrl/Cmd+K to focus search, then choose a mode:</p>
      <dl>
        <dt>Objects</dt>
        <dd>
          Find indexed objects by their number or description. Search for <code>Page 12</code> to find a page by its number in Pages. Page
          labels, such as <code>iv</code>, and short forms, such as <code>p. 12</code>, don’t find pages.
        </dd>
        <dt>Keys</dt>
        <dd>
          Find dictionary keys such as <code>MediaBox</code> or <code>JavaScript</code>.
        </dd>
        <dt>Page text</dt>
        <dd>
          Find words extracted from the page, including text split across drawing instructions. Results are grouped by page. Select a text
          byte location to highlight matching source syntax in the original or decoded hex view, or open a labelled candidate stream when
          exact mapping is unavailable. Open page preview highlights the returned matches on the rendered page, even when byte mapping is
          unavailable.
        </dd>
        <dt>File text</dt>
        <dd>Search the original file bytes as text.</dd>
        <dt>File hex</dt>
        <dd>Find a sequence of hexadecimal byte values.</dd>
        <dt>Decoded streams</dt>
        <dd>Search text in supported decoded stream previews.</dd>
      </dl>
      <p>
        Try the <a href="/?sample=minimal">A simple page sample</a>: choose <strong>Keys</strong>, search for <code>MediaBox</code>, and
        select the matching page. Use Back and Forward in the workspace to retrace your inspection.
      </p>
      <p>
        The first match opens automatically. Use the result counter and previous/next arrows to step through matches, wrapping at either
        end, or select a result directly. Results appear in a popover below the search field. Choosing a result reveals it in the workspace.
        Escape or clicking outside hides the popover without clearing the query; click the Results button or use Ctrl/Cmd+K to reopen it.
        Previous/next controls are in the results popover. Changing the search type immediately searches the current query again. From the
        search field, Down Arrow focuses the list; Up/Down moves through results and Enter chooses one. Results stop at 500; incomplete
        searches are labelled. File text treats the original bytes as Latin-1 text.
      </p>
      <p>
        Page text source mapping currently supports common ASCII fonts and fixed-width ToUnicode character and range maps in direct page
        content streams. Source locations may differ from rendered reading order. Compressed content has exact decoded ranges, with only its
        containing stream highlighted in the original file. Scanned pages without text need OCR. For a step-by-step walkthrough, see{' '}
        <a href="/examples/find-text-source">how to find the source bytes behind text</a>.
      </p>
      <p>
        Decoded search checks only the first {MAX_DISPLAY_BYTES / 1024} KiB of each stream. It reads bytes as characters, rather than
        extracting the text shown on a rendered page. Compressed or encrypted content may not match a file-text search.
      </p>
      <h2>Why can a word be found without exact byte highlights?</h2>
      <p>
        Page text search and source mapping are separate steps. The page search engine can find words that our source mapper cannot yet
        trace to bytes. “Exact text bytes could not be mapped” means the selected stream has no mapped match. It does not mean the page
        search failed or the PDF is damaged.
      </p>
      <p>
        Common causes include unsupported font encodings, text inside Form XObjects, spaces or reading order reconstructed from glyph
        positions, and incomplete stream inspection. The message alone cannot identify which cause applies. Check other source locations for
        Show bytes, or use Open page preview to inspect the page. Inspect content stream opens a candidate container; its highlight does not
        identify the word.
      </p>
      <p>
        Compression or encryption alone does not prevent decoded byte mapping. When mapping succeeds, Decoded bytes highlights the matching
        source text, while Original bytes can highlight only its containing stream.
      </p>
      <p>
        A visible word may be split across several strings: “lorem” can be stored as <code>(lor) 17 (em)</code>, where the number adjusts
        spacing. In File text or Decoded streams, try a shorter fragment, then read the surrounding instruction. The{' '}
        <a href="/guides/decode-pdf-streams">Streams guide</a> explains how to read these text and spacing instructions.
      </p>
      <h2>Save a finding</h2>
      <ol>
        <li>
          Select an object or a byte range and click <strong>Bookmark</strong>.
        </li>
        <li>Add a note describing what you found.</li>
        <li>Select the bookmark to return to it, or use its trash button to delete it.</li>
      </ol>
      <p>
        Bookmarks are saved in this browser and restored when you reopen the same PDF, even if it has been renamed. Changed files have
        separate bookmarks. The PDF and password are not saved. Clearing site data removes bookmarks; notes from encrypted PDFs remain
        readable in browser storage. See <a href="/privacy">privacy and browser storage</a>.
      </p>
      <p>
        If browser storage is unavailable, bookmarks remain usable for the current file and a status message explains that they are not
        saved.
      </p>
      <h2>Compare two objects</h2>
      <ol>
        <li>
          Select a page or object, then click <strong>Pin to compare</strong>.
        </li>
        <li>Select another object to compare its dictionary values with the pinned one.</li>
        <li>Choose differences only to narrow the comparison, or unpin to close it.</li>
      </ol>
      <p>
        For a PDF with several pages, compare <code>/MediaBox</code>, <code>/CropBox</code>, <code>/Rotate</code>, and resource references.
        Missing page entries may inherit values from a parent in the page tree. Comparison checks dictionary values; it does not compare
        stream bytes or original syntax.
      </p>
      <p>
        Drag the horizontal divider, or focus it and use the arrow keys, to resize the comparison. Closing or replacing the PDF clears the
        pin.
      </p>
    </>
  );
};

export const SuspiciousFeaturesGuide = function SuspiciousFeaturesGuide() {
  return (
    <>
      <Lead>
        Look for scripts, automatic actions, launch actions, and embedded files, then follow their references to understand what the PDF
        contains.
      </Lead>
      <h2>Start with the overview</h2>
      <p>
        <strong>Findings</strong>, at the top of the document overview, counts the file’s issues, scripts and attachments and says how many
        actions run when the document opens. Select a count to open its list.
      </p>
      <p>
        The <strong>Triage</strong> section further down counts everything this guide looks for: actions that run when the document opens,{' '}
        <code>/AA</code> entries, scripts, launch and form data actions, web links, links to other files, embedded files, an XFA form,
        object streams and data after the last <code>%%EOF</code>. Select a count to open Actions, the attachments in Resources, the object,
        or the bytes in the hex view. The action counts come from the Actions list, so they miss what it misses, as the next sections
        explain. A zero doesn’t prove a PDF is safe.
      </p>
      <p>
        Triage lists what it found. The checks that ran in full and found nothing are under <strong>Show checks that found nothing</strong>.
        A count that reads <strong>At least 4</strong> may be too low, because a source was only partly read, the file’s structure was
        recovered or an object couldn’t be read. At zero it reads <strong>None found, check incomplete</strong> and stays in the list.
      </p>
      <p>
        Bytes after the last <code>%%EOF</code> aren’t part of the PDF’s structure, and most readers ignore them. They can be padding, or
        another file appended to this one, such as a ZIP archive. Whitespace after the marker isn’t counted.
      </p>
      <h2>List the actions</h2>
      <ol>
        <li>
          Open the PDF and choose <strong>Actions</strong> in the explorer.
        </li>
        <li>
          Each row shows the trigger, the <code>/S</code> action type, a short target and the object that holds the action. Rows for{' '}
          <code>/JavaScript</code>, <code>/Launch</code>, <code>/SubmitForm</code> and <code>/ImportData</code>, and rendition actions that
          carry a script, have an orange rule and a label. They come first in the list, along with any action that leads to one through{' '}
          <code>/Next</code>. Other actions follow, then destinations. Actions chained with <code>/Next</code> are indented under the action
          before them. Control and text-direction characters in targets are shown as code points, such as <code>⟨U+202E⟩</code>, so a file
          name can't disguise itself.
        </li>
        <li>
          For a script stored in a stream, choose <strong>Show decoded script</strong>. The text is decoded and nothing runs. Choose{' '}
          <strong>Inspect</strong> to open the stream, and check <strong>Original bytes</strong> when you need the exact syntax stored in
          the file.
        </li>
        <li>
          Document-level scripts sit in the catalogue’s <code>/Names /JavaScript</code> tree and run when the file opens. Each entry gets
          its own row, named after its key. <strong>Inspect holder</strong> opens the tree node that lists it. A node written inline has no
          object of its own, so the button opens the object that contains it.
        </li>
        <li>
          A <code>/GoTo</code> action, or an <code>/OpenAction</code> destination, also shows the page it goes to, such as{' '}
          <strong>Goes to page 8 (resolved)</strong>. Many links and outline items (bookmarks) skip the action and hold a <code>/Dest</code>{' '}
          entry instead. Each one gets its own row under <strong>Destinations</strong>, after the actions, with the page it goes to. Many
          files give the destination a name instead of a page, often an opaque ID, so the name is looked up in <code>/Names /Dests</code> or
          the catalogue’s <code>/Dests</code>, matching its bytes exactly. The page number is worked out from the page tree, not stored in
          the file. Use it to check that a table of contents goes where its labels say. <strong>Inspect page</strong> opens the page object.
        </li>
        <li>An action that is malformed or points to a missing object stays in the list with a note.</li>
      </ol>
      <h2>Search for what Actions leaves out</h2>
      <p>
        Actions reads the catalogue and its <code>/Names /JavaScript</code> tree, pages, annotations, form fields and outline, and lists the{' '}
        <code>/Dest</code> entries of links and outline items. Scripts inside XFA forms and actions stored anywhere else are not listed. The
        panel says the same under <strong>What this list covers</strong>. Notes at the top of the list say when the document has an XFA
        form, when a source was only partly read, and which sources the list stopped before. The first note of each kind for each source is
        always shown. To find what Actions misses, select <strong>Keys</strong> in search and look for <code>JS</code>, the key that holds
        the script of every JavaScript action. Keys matches key names only, so a search for <code>JavaScript</code> finds the{' '}
        <code>/Names /JavaScript</code> tree but not <code>/S /JavaScript</code>. Then search for <code>OpenAction</code> and{' '}
        <code>AA</code>. Select a result to inspect the dictionary that holds it.
      </p>
      <p>
        A note also appears when the xref table and the <code>/XRefStm</code> cross-reference stream of a hybrid-reference file give the
        same object number different objects. Actions reads the object from the table, unless no object can start at the table offset.
        Issues lists each conflict and the entry PDFium uses, which is the stream’s when that has a higher generation. A reader that uses
        the other entry may run different actions, and the object it would use is not listed.
      </p>
      <p>
        Another note appears when PDFium would rebuild a hybrid-reference file’s cross-references because the <code>/XRefStm</code> entries
        it skips hold the catalogue or the pages. PDFium then reads the last copy of each object, which may hold actions that Actions and
        Keys search do not show. In an encrypted file it rebuilds before it decrypts the file, so it skips the copies in object streams.
        Issues gives the offset of each copy PDFium reads; go to that offset in the Hex view to read it.
      </p>
      <p>
        A note also appears when the cross-references give the catalogue no in-use entry, for example because the xref table marks it free.
        The inspector then has no catalogue, so Actions lists nothing from it, but PDFium still reads a copy, usually the last one in the
        file, and may run its <code>/OpenAction</code>. Issues gives that copy’s offset; go to it in the Hex view to read it.
      </p>
      <p>
        The same happens when an entry PDFium reads first, in an older section or the same section’s <code>/XRefStm</code> stream, has a
        higher generation than the entry that lists the catalogue in use. Actions reads the catalogue the in-use entry gives, but PDFium
        keeps the first entry. If it marks the catalogue free, PDFium rebuilds the cross-references and reads another copy; if it is in use,
        PDFium reads the copy it points to, or rebuilds when no object is there. Issues names that copy under PDFium reads a different
        catalogue. If the copy PDFium keeps isn’t a dictionary, or a reference to one, PDFium can’t open the file unless the last trailer
        names another catalogue, so it runs none of the actions listed. Issues says so under PDFium can’t use the catalogue it keeps. If
        PDFium rebuilds and then finds no such catalogue, Issues says so under PDFium finds no usable catalogue, or under PDFium may find no
        usable catalogue when the inspector can’t be certain. If that catalogue leads to no page, look under PDFium finds no page, or under
        PDFium may find no page. The evidence says whether PDFium can’t open the file or opens it without pages. PDFium also keeps a copy of
        the catalogue it read before the rebuild. When it may have read one, Issues and Actions say it may read a different catalogue from
        the last copy in the file.
      </p>
      <p>
        Any other object can be swapped the same way, such as the action the catalogue’s <code>/OpenAction</code> names or the page tree.
        Actions lists the object the newer entry gives, but PDFium reads the older copy with the higher generation and may run a different
        action. Issues gives that copy’s offset under PDFium reads a different object.
      </p>
      <p>
        An <code>/XRefStm</code> stream the inspector can’t parse, such as one without <code>/Size</code>, can do the same. Issues lists the
        parse error, but PDFium still reads the stream, and if it frees the catalogue or points it at another copy, Issues names the copy
        PDFium reads under the same heading and Actions notes it.
      </p>
      <p>
        PDFium also rebuilds the cross-references when it can’t load the <code>/XRefStm</code> stream of any section but the oldest, for
        example because its <code>/W</code> array has fewer than three widths or its <code>/Size</code> is negative. This happens whether or
        not the inspector could parse the stream. Issues names the stream and the fault and lists each object PDFium reads differently, and
        Actions notes that PDFium may run actions it doesn’t list.
      </p>
      <p>
        PDFium rebuilds the cross-references of any file when it counts no pages, or 1,048,575 or more. The file then opens with whatever
        PDFium finds after the rebuild, which can include pages and actions the inspector doesn’t show. When the inspector can tell what
        PDFium counts, Issues lists each object PDFium reads differently, and Actions notes that PDFium may run actions it doesn’t list.
      </p>
      <p>
        In an encrypted file whose cross-references were rebuilt, the catalogue or its page tree can be in an encrypted object stream. The
        inspector decrypts the stream and Actions reads that catalogue, but PDFium rebuilds before it decrypts the file, so it can’t read
        the stream. A note says whether PDFium reads another copy or doesn’t open the file.
      </p>
      <p>
        A file can also hold more than one catalogue. Actions reads the one named by the trailer’s <code>/Root</code>, and a note names the
        others, which it does not read. In a file whose cross-references were rebuilt, a reader that picks another catalogue may run
        different actions, so inspect the others too.
      </p>
      <h2>Read what you found</h2>
      <p>
        <code>/OpenAction</code> identifies an action or destination used when opening a document; it is not always a script.{' '}
        <code>/AA</code> holds additional actions associated with events. In an action dictionary, <code>/S /JavaScript</code> identifies a
        JavaScript action and <code>/JS</code> holds its script or a reference to it. <code>/S /Launch</code> identifies a launch action.
      </p>
      <p>These illustrative entries connect a catalogue’s opening action to a script stream. They are not part of the bundled samples:</p>
      <pre>
        <code>{`1 0 obj
<< /Type /Catalog /Pages 2 0 R /OpenAction 8 0 R >>
endobj

8 0 obj
<< /S /JavaScript /JS 9 0 R >>
endobj`}</code>
      </pre>
      <p>
        Actions shows this as one row: <strong>When the document opens</strong>, <code>/S /JavaScript</code>, with the script in stream 9.
        To trace it by hand, start at object 1, follow <code>/OpenAction 8 0 R</code>, then <code>/JS 9 0 R</code> to inspect the script
        stream. Record the references and bookmark the relevant objects. Finding the word “JavaScript” alone gives less context than tracing
        this relationship.
      </p>
      <h2>Check embedded files and known strings</h2>
      <p>
        Use <a href="/guides/find-pdf-attachments">Resources → Attachments</a> to inspect embedded files and their file specifications. For
        a known string, choose <strong>Decoded streams</strong>; for a known byte sequence, choose <strong>File hex</strong>. If Resources
        says attachments may be missing, open each object it names and check its <strong>Source</strong> for <code>/EF</code> entries.
      </p>
      <h2>Review reported issues</h2>
      <p>
        Open <strong>Issues</strong> for parser diagnostics and object warnings, with links to affected objects or file structure. Error and
        warning counts are separate from inspection limitations and information notes. Stream-read failures appear when you inspect or
        search those streams; preview and download errors stay beside the relevant action.
      </p>
      <p>
        A clean result means the checks detected no issues; they do not validate every stream, page appearance, signature, or PDF
        conformance requirement. Open <strong>What this list covers</strong> to see what is left out. Locked and recovered documents
        identify incomplete coverage.
      </p>
      <h2>Interpret the results carefully</h2>
      <p>
        These features can have legitimate uses. A match identifies something to investigate; it does not establish that a file is
        malicious. PDF Internals does not run an antivirus signature scan, analyse what a payload would do when run, or declare a file safe.
      </p>
      <p>
        An empty search does not establish safety. Compression, encryption, unsupported filters, obfuscation, and unavailable objects can
        hide content. Decoded search covers only the first {MAX_DISPLAY_BYTES / 1024} KiB per stream. Review the{' '}
        <a href="/limitations">inspection limits</a> before drawing conclusions.
      </p>
    </>
  );
};
