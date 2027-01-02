import { OpenYourOwnPdf } from '@/components/open-your-own-pdf';
import { Lead } from '@/components/prose';
import { MAX_DECODED_BYTES, MAX_DISPLAY_BYTES, MAX_DOWNLOAD_ENTRIES } from '@/lib/pdf/limits';
export const AttachmentsGuide = function AttachmentsGuide() {
  return (
    <>
      <Lead>
        A PDF can carry other files inside it. Use the attachment list to find them, then inspect their references or download their
        contents.
      </Lead>
      <OpenYourOwnPdf />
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
      <Lead>Find a value, save the place, and pin an object to compare it with another. These tools leave the original PDF unchanged.</Lead>
      <OpenYourOwnPdf />
      <h2>Choose what to search</h2>
      <p>Use Ctrl/Cmd+K to focus search, then choose a mode:</p>
      <dl>
        <dt>Objects</dt>
        <dd>
          Find indexed objects by their number, such as <code>17 0 obj</code>, their type or the name shown in the lists, such as a font’s
          name, an attachment’s filename or an image’s size, <code>1200 x 800</code>. Digits alone aren’t looked for in names. Search for{' '}
          <code>Page 12</code> to find a page by its number in Pages. Page labels, such as <code>iv</code>, and short forms, such as{' '}
          <code>p. 12</code>, don’t find pages.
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
        The first match opens automatically. If the page preview is open, page text matches show there, and the Bytes buttons on a result
        lead to its bytes. Use the result counter and previous/next arrows to step through matches, wrapping at either end, or select a
        result directly. Results appear in a popover below the search field. Choosing a result reveals it in the workspace. Press Enter
        during a search to replace it with the words in the field. Escape or clicking outside hides the popover without clearing the query;
        click the Results button or use Ctrl/Cmd+K to reopen it. Previous/next controls are in the results popover. Changing the search type
        immediately searches the current query again. From the search field, Down Arrow focuses the list; Up/Down moves through results and
        Enter chooses one. Results stop at 500; incomplete searches are labelled. File text treats the original bytes as Latin-1 text.
      </p>
      <p>
        Page text source mapping needs a font that says which letter each character code stands for: with a Unicode map (
        <code>/ToUnicode</code>) whose codes all have one length, a standard encoding, or its own list of letter names (
        <code>/Differences</code>), which papers made with LaTeX often use. Joined letters such as “fi” can be one code, so a match on part
        of them highlights the whole code. Mapping covers text in the page’s own content streams. Source locations may differ from rendered
        reading order. Compressed content has exact decoded ranges, with only its containing stream highlighted in the original file. For a
        step-by-step walkthrough, see <a href="/examples/find-text-source">how to find the source bytes behind text</a>.
      </p>
      <p>
        If a page text search finds nothing, the results show the start of the PDF’s text as it copies. Compare it with the page, because a
        font <a href="/examples/incorrect-text">can give other letters than it draws</a>. The results also say how many pages have no text
        to search. Scanned pages need OCR, and text in form fields isn’t searched.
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
        Common causes include a font that doesn’t say which letter a code stands for, a letter name the app doesn’t know, text inside Form
        XObjects, spaces or reading order reconstructed from glyph positions, a word drawn in pieces with a font that gives no letter
        widths, and incomplete stream inspection. The message alone cannot identify which cause applies. Check other source locations for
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
          Select an object or a byte range and click <strong>Save place</strong>.
        </li>
        <li>Add a note describing what you found.</li>
        <li>
          To return to it, select it under <strong>Saved places</strong> in the explorer. Its trash button removes it. Undo brings it back.
        </li>
      </ol>
      <p>
        Saved places are kept in this browser and restored when you reopen the same PDF, even if it has been renamed. Changed files have
        separate saved places. The PDF and password are not saved. Clearing site data removes saved places; notes from encrypted PDFs remain
        readable in browser storage. See <a href="/privacy">privacy and browser storage</a>.
      </p>
      <p>
        If browser storage is unavailable, saved places remain usable for the current file and a status message explains that they are not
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
        To check a PDF you don’t trust, look for scripts, actions that start by themselves and files stored inside it. PDF Internals shows
        them without running anything. It can’t prove that a file is safe.
      </Lead>
      <OpenYourOwnPdf />
      <h2>1. See what was found</h2>
      <p>
        Open the PDF and start with <strong>Findings</strong>, at the top of the overview. It counts issues, scripts, web links and
        attachments, and says what happens when the document opens. <strong>Triage</strong>, further down, has a count for each of these
        checks. Select a count to see what it found.
      </p>
      <dl>
        <dt>Start when the document opens</dt>
        <dd>Actions and scripts that need no click. Some only go to a page.</dd>
        <dt>Additional actions</dt>
        <dd>Actions tied to other events, such as opening a page or entering a form field. Some of these need no click either.</dd>
        <dt>Scripts</dt>
        <dd>JavaScript, which forms also use to calculate and check values.</dd>
        <dt>Launch actions</dt>
        <dd>Requests to open a file or start an application.</dd>
        <dt>Form data actions</dt>
        <dd>Requests to send form data somewhere, or load it from a file.</dd>
        <dt>Web links and links to other files</dt>
        <dd>Web addresses, other PDFs and embedded PDFs that the file can open, usually when someone clicks.</dd>
        <dt>Attachments</dt>
        <dd>Files stored inside the PDF. The pages may not mention them. Findings says how many can run code.</dd>
        <dt>XFA form</dt>
        <dd>A kind of form that can hold scripts Actions doesn’t list.</dd>
        <dt>Object streams</dt>
        <dd>Objects packed together, usually compressed. Ordinary PDFs have them too, but File text search usually can’t see inside.</dd>
        <dt>Data after the end</dt>
        <dd>
          Bytes after the last <code>%%EOF</code>, not counting whitespace. They aren’t part of the PDF’s structure and most readers ignore
          them. They can be padding or another file, such as a ZIP archive.
        </dd>
      </dl>
      <p>
        A zero doesn’t prove a PDF is safe. <strong>At least 4</strong> means there may be more, because part of the file may not have been
        read. <strong>None found, check incomplete</strong> means the same for a zero. Checks that ran in full and found nothing are under{' '}
        <strong>Show checks that found nothing</strong>.
      </p>
      <h2>2. See what starts each action</h2>
      <p>
        Choose <strong>Actions</strong> in the explorer. Each row shows what starts the action, its type, its target and the object that
        holds it. Actions that run a script, open a file or app, or send or load form data have a label and an orange line. They come first,
        along with any action that leads to one.
      </p>
      <ul>
        <li>
          <strong>When the document opens</strong> means the file asks for the action without a click. It comes from the catalogue’s{' '}
          <code>/OpenAction</code> entry, or from a document-level script in its <code>/Names /JavaScript</code> tree.{' '}
          <code>/OpenAction</code> isn’t always a script. It can also just go to a page.
        </li>
        <li>
          <code>/AA</code> in a row marks an additional action. The row names the event that starts it.
        </li>
        <li>
          Indented actions run after the one above them, through <code>/Next</code>. Check the whole chain.
        </li>
        <li>
          A code such as <code>⟨U+202E⟩</code> in a target is a hidden character that could disguise a file name.
        </li>
        <li>An action that is malformed or points to a missing object stays in the list with a note.</li>
      </ul>
      <p>
        <strong>Destinations</strong>, after the actions, are links, the document’s own bookmarks and opening destinations that go to a
        place in the same PDF. To practise on a harmless file, try the <a href="/examples/opening-action">opening action sample</a>.
      </p>
      <h2>3. Read the script</h2>
      <p>
        A script stored as a string appears in its row. For one stored in a stream, choose <strong>Show decoded script</strong>. The text is
        decoded and nothing runs. <strong>Inspect</strong> opens the stream, <strong>Inspect holder</strong> opens the object that holds the
        action, and <strong>Original bytes</strong> shows the exact syntax in the file.
      </p>
      <p>In this made-up example, the catalogue’s opening action leads to a script in object 9:</p>
      <pre>
        <code>{`1 0 obj
<< /Type /Catalog /Pages 2 0 R /OpenAction 8 0 R >>
endobj

8 0 obj
<< /S /JavaScript /JS 9 0 R >>
endobj`}</code>
      </pre>
      <p>
        Actions shows it as one row: <strong>When the document opens</strong>, <code>/S /JavaScript</code>, with the script in stream 9. To
        trace it by hand, start at object 1 and follow <code>/OpenAction 8 0 R</code>, then <code>/JS 9 0 R</code>.
      </p>
      <h2>4. Search for what Actions leaves out</h2>
      <p>
        Actions doesn’t list scripts inside XFA forms, or actions stored outside the places it reads. Triage counts actions from the same
        list, so it misses them too. <strong>What this list covers</strong> names those places. To look further, choose{' '}
        <strong>Keys</strong> in search and try:
      </p>
      <ul>
        <li>
          <code>JS</code>, the key that holds the script of every JavaScript action. Searching for <code>JavaScript</code> finds the{' '}
          <code>/Names /JavaScript</code> tree but not <code>/S /JavaScript</code>, because Keys looks at key names only.
        </li>
        <li>
          <code>OpenAction</code> and <code>AA</code>, for actions that start by themselves.
        </li>
      </ul>
      <p>
        Keys can’t find scripts in an XFA form. If Triage lists one, open its object, follow <code>/XFA</code> and read the{' '}
        <strong>Decoded</strong> streams. If you know the text you’re looking for, search <strong>Decoded streams</strong>, which covers the
        first {MAX_DISPLAY_BYTES / 1024} KiB of each one. For known bytes, search <strong>File hex</strong>.
      </p>
      <h2>5. Check embedded files</h2>
      <p>
        Open <strong>Resources → Attachments</strong> to see each file’s name and the object that describes it. The{' '}
        <a href="/guides/find-pdf-attachments">attachments guide</a> explains how to inspect and save them. If Resources says attachments
        may be missing, open each object it names and look for <code>/EF</code> in its <strong>Source</strong>.
      </p>
      <h2>6. Read the notes and issues</h2>
      <p>
        Notes at the top of Actions say when part of the file wasn’t read. They also say when the file has more than one catalogue, or when
        another PDF reader may use a different copy of an object and run actions that aren’t listed. Treat a note like that as something to
        investigate. <a href="/reader-differences">Why PDF readers can disagree</a> explains each case and how to find the other copy.
      </p>
      <p>
        <strong>Issues</strong> lists the errors and warnings found while reading the file, with links to the objects they affect. Each one
        starts with what you may notice. <strong>May affect what you see</strong> marks entries where text, pages or the file itself may be
        missing or wrong, and <strong>Readers may differ</strong> marks those where another reader may show something else. An entry without
        either label can still matter. Entries called <strong>Inspection limited</strong> mean that part of the file wasn’t checked.
        Problems in a stream appear once you open or search it. If the file’s structure was recovered, the lists may be incomplete. If the
        document is locked, unlock it in the overview first, because its actions and embedded files aren’t checked until then.
      </p>
      <p>
        Save the objects you check with <strong>Save place</strong>, or note their references, such as <code>8 0 R</code>, so that you can
        find them again.
      </p>
      <h2>What the results don’t tell you</h2>
      <p>
        All these features have legitimate uses, so finding one doesn’t make a file malicious. PDF Internals doesn’t scan for viruses, work
        out what a script would do or declare a file safe.
      </p>
      <p>
        An empty search does not establish safety. Compression, encryption, unsupported filters, obfuscation and objects that can’t be read
        can all hide content. An empty Issues list means only that the checks found no problem. They don’t cover every stream, how pages
        look, signatures or whether the file follows the PDF standard. Read the <a href="/limitations">limitations</a> before you draw
        conclusions.
      </p>
    </>
  );
};
