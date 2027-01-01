import { Lead } from '@/components/prose';
import { PDFIUM_PAGE_LIMIT } from '@/lib/pdf/limits';

export const ReaderDifferencesPage = function ReaderDifferencesPage() {
  return (
    <>
      <Lead>
        Two PDF readers can use different copies of the same object, so one may run an action the other never sees. This happens in damaged
        files, and in files made to hide something. Issues and Actions say so when the inspector can tell.
      </Lead>
      <h2>What to do when you see a note</h2>
      <p>
        The notes compare the inspector with PDFium, the engine behind the page preview and Google Chrome. The copies PDFium reads instead
        aren’t in the object list, so Actions and Keys search don’t show what they hold.
      </p>
      <ol>
        <li>
          Open <strong>Issues</strong> and find the warning. It names the object and, when the inspector can tell, the offset of the copy
          PDFium reads. Titles there say Chrome for PDFium, the main record for the catalogue and the index for the cross-references. The
          technical name is below the evidence. Open <strong>How PDFium decides</strong> for the full explanation.
        </li>
        <li>
          Type that offset in <strong>Go to offset</strong>, above the hex view (on a phone, open <strong>Original bytes</strong> first),
          and read the copy there.
        </li>
        <li>
          Look for <code>/OpenAction</code>, <code>/AA</code> and <code>/JS</code> in it, and follow its references.
        </li>
      </ol>
      <p>
        A note doesn’t prove the file is malicious, and other readers can still differ when there is no note. See{' '}
        <a href="/guides/investigate-suspicious-features">how to investigate suspicious features</a> for the other checks.
      </p>
      <h2>Two entries for one object</h2>
      <p>
        A PDF’s cross-references say where each object is. A hybrid-reference file has two sets: an xref table, and an <code>/XRefStm</code>{' '}
        cross-reference stream. They can give the same object number different objects. Actions reads the object from the table, unless no
        object can start at the table offset.
      </p>
      <p>
        Issues lists each conflict under <strong>Two index entries for the same object</strong>, with the entry PDFium uses. That is usually
        the table’s, or the stream’s when that has a higher generation. A reader that uses the other entry may run different actions, and
        the object it would use isn’t listed.
      </p>
      <h2>PDFium rebuilds the cross-references</h2>
      <p>
        PDFium sometimes sets the cross-references aside, scans the file and reads the last copy of each object. Those copies can hold pages
        and actions the inspector doesn’t show. These can cause it:
      </p>
      <ul>
        <li>
          PDFium skips some <code>/XRefStm</code> entries, and no other entry gives it the catalogue or a page instead.
        </li>
        <li>
          The cross-references give the catalogue no in-use entry, for example because the xref table marks it free. The inspector then has
          no catalogue, so Actions lists nothing from it. PDFium still reads a copy, usually the last one in the file, and may run its{' '}
          <code>/OpenAction</code>.
        </li>
        <li>
          PDFium can’t load the <code>/XRefStm</code> stream of any section but the oldest, for example because its <code>/W</code> array
          has fewer than three widths or its <code>/Size</code> is negative. This happens whether or not the inspector could parse the
          stream. Issues names the stream and the fault.
        </li>
        <li>
          The first in-use entry of the oldest xref table doesn’t lead to its object. PDFium checks that entry even when a newer section
          gives the right offset.
        </li>
        <li>The catalogue’s entry leads to no object.</li>
        <li>
          PDFium counts no pages, or {PDFIUM_PAGE_LIMIT.toLocaleString('en-US')} or more. Issues lists what changes when the inspector can
          tell what PDFium counts.
        </li>
        <li>PDFium keeps an older entry for the catalogue that marks it free or leads to no object. The next section explains this.</li>
      </ul>
      <p>
        Issues lists each object PDFium then reads differently, and Actions notes that PDFium may run actions it doesn’t list. PDFium also
        keeps any copy of the catalogue it read before the rebuild. When it may have read one, Issues and Actions say it may read a
        different catalogue from the last copy in the file.
      </p>
      <p>
        In an encrypted file, PDFium rebuilds before it decrypts, so it skips the copies in object streams. When the inspector had to
        rebuild the cross-references too, the catalogue or its page tree can be in an encrypted object stream. The inspector decrypts the
        stream and Actions reads that catalogue, but PDFium can’t. A note says whether PDFium reads another copy or doesn’t open the file.
      </p>
      <h2>PDFium keeps an older entry</h2>
      <p>
        An updated PDF can have several cross-reference sections. PDFium reads the oldest first, and each section’s <code>/XRefStm</code>{' '}
        stream before its table. It doesn’t let an in-use entry replace one with a higher generation, and it ignores a table’s free entry
        with generation 0. It also skips an <code>/XRefStm</code> stream that a cross-reference stream names, and keeps any other entries
        for those objects. When a section lists an object more than once, PDFium applies each entry in turn, so a later one can replace the
        one the inspector uses. An entry can also give an object stream with a higher number than any PDFium knows, such as one past{' '}
        <code>/Size</code>. PDFium skips that entry and keeps the older one. The inspector uses the newer entry, so the two can read
        different copies, or PDFium none.
      </p>
      <p>
        If the entry PDFium keeps marks the catalogue free, PDFium rebuilds the cross-references and reads another copy. If the entry is in
        use, PDFium reads the copy it points to, or rebuilds when no object is there. Issues names that copy under{' '}
        <strong>Chrome reads the main record differently</strong>.
      </p>
      <p>
        Any other object can be swapped the same way, such as the page tree or the action that <code>/OpenAction</code> names. PDFium may
        then run a different action from the one listed. Issues gives the copy’s offset under{' '}
        <strong>Chrome reads some objects differently</strong>.
      </p>
      <p>
        An <code>/XRefStm</code> stream the inspector can’t parse, such as one without <code>/Size</code>, can do the same to the catalogue.
        Issues lists the parse error, but PDFium still reads the stream. If the stream frees the catalogue or points it at another copy,
        Issues names the copy under <strong>Chrome reads the main record differently</strong> and Actions notes it.
      </p>
      <h2>An entry leads to another object</h2>
      <p>
        PDFium goes by the number and generation in an object’s header. When an entry leads to an object with another number, PDFium loads
        nothing from it, and the inspector shows the object it finds there. In an RC4 or AES-128 file that object may be garbled or missing
        here. When only the generation differs, both read the object. In RC4 and AES-128 files PDFium decrypts it with the header’s
        generation, and the inspector tries the entry’s too. Issues says so under <strong>Index entry doesn’t match the file</strong>.
      </p>
      <h2>PDFium can’t use the catalogue</h2>
      <p>These warnings in Issues mean PDFium may not open the file, or may open it without pages.</p>
      <dl>
        <dt>Chrome reads an unusable copy of the main record</dt>
        <dd>
          The copy isn’t a dictionary, or a reference to one. Unless the last trailer names another catalogue, PDFium can’t open the file,
          so it runs none of the actions listed.
        </dd>
        <dt>Chrome finds no usable main record</dt>
        <dd>
          PDFium rebuilds the cross-references and still finds no such catalogue. The title says <strong>may find</strong> when the
          inspector can’t be certain.
        </dd>
        <dt>Chrome finds no pages</dt>
        <dd>
          The catalogue leads to no page, or <strong>may find no pages</strong> when the inspector can’t be certain. The evidence says
          whether PDFium can’t open the file or opens it without pages.
        </dd>
      </dl>
      <h2>More than one catalogue</h2>
      <p>
        Actions reads the catalogue named by the trailer’s <code>/Root</code>, and a note names any others, which it doesn’t read. In a file
        whose cross-references were rebuilt, a reader that picks another catalogue may run different actions, so inspect the others too.
      </p>
      <p>
        The <a href="/limitations">limitations</a> cover the other differences between the inspector and PDFium, such as which pages each
        one lists.
      </p>
    </>
  );
};
