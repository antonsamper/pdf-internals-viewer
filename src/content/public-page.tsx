import type { ComponentType, MouseEvent } from 'react';

import type { SitePage, SitePath } from '@/lib/site-content';

import { ContentHeaderLinks } from '@/components/content-navigation';
import { OpenYourOwnPdf } from '@/components/open-your-own-pdf';
import { ArticleActionLink, ArticleActions, ArticleSource, ComparisonTable, Lead, LinkListItem, StandaloneLink } from '@/components/prose';
import { BackToWorkspace, ReadingPage } from '@/components/reading-page';
import { SiteHeader } from '@/components/site-header';
import { SiteLinks } from '@/components/site-links';
import {
  ENGINE_LOAD_TIMEOUT_MS,
  MAX_IMAGE_PAGES,
  MAX_JPEG_PIXELS,
  MAX_INPUT_BYTES,
  MAX_DISPLAY_BYTES,
  MAX_OBJECTS,
  MAX_DAMAGED_STREAMS,
  MAX_DECODED_BYTES,
  MAX_DETAIL_LENGTH,
  MAX_FILTER_CHAIN,
  OPERATION_TIMEOUT_MS,
  MAX_ARRAY_ITEMS,
  MAX_DANGLING_WARNINGS,
  MAX_DOCUMENT_DANGLING_WARNINGS,
  MAX_PACKED_DAMAGE_ISSUES,
  MAX_DOWNLOAD_ENTRIES,
  MAX_MARKDOWN_LISTED,
  MAX_MARKDOWN_TEXT,
  MAX_MARKDOWN_VALUE,
  MAX_MARKDOWN_WARNINGS,
  MARKDOWN_HEX_BYTES,
  MAX_OBJECT_VALUES,
  MAX_NESTING_DEPTH,
  MAX_DIRECT_PAGES,
  MAX_PAGE_TREE_ENTRIES,
  MAX_REPEATED_PAGE_TREE_ENTRIES,
  MAX_PAGE_CHECK_BYTES,
  MAX_RENDER_PIXELS,
  MAX_RENDER_SIDE,
  MAX_STREAM_CHECK_STEP_BYTES,
  PAGE_CHECK_MS,
  STREAM_CHECK_MS,
  PAGE_TEXT_MAPPING_MS,
  PDFIUM_MAX_PAGE_DEPTH,
  PDFIUM_PAGE_LIMIT,
  PREVIEW_OPEN_TIMEOUT_MS,
} from '@/lib/pdf/limits';
import { PREVIEW_DRAW_TIMEOUT_MS } from '@/lib/pdf/preview-engine';
import { PRIVACY_SUMMARY, PROJECT_URL, articleSection, isArticlePath } from '@/lib/site-content';
import { navigationLabel } from '@/lib/site-navigation';
import { cn } from '@/lib/utils';

import { Examples, LargePdfExample, IncorrectTextExample } from './examples';
import { FeaturesPage } from './features-page';
import {
  FontExample,
  AttachmentExample,
  LogoExample,
  RotationExample,
  InheritanceExample,
  ActionExample,
  BrokenXrefExample,
  FindTextSourceExample,
} from './more-examples';
import { AudiencePage, InspectorVsViewerPage } from './overview-pages';
import { ReaderDifferencesPage } from './reader-differences-page';
import { AttachmentsGuide, SearchGuide, SuspiciousFeaturesGuide } from './task-guides';
const SampleLinks = function SampleLinks({ sample, label }: { sample: string; label: string }) {
  return (
    <ArticleActions>
      <ArticleActionLink href={`/?sample=${sample}`}>Explore {label}</ArticleActionLink>
      <ArticleActionLink href={`/samples/${sample}.pdf`} download>
        Download sample PDF
      </ArticleActionLink>
    </ArticleActions>
  );
};

const Guide = function Guide() {
  return (
    <>
      <Lead>Start with a sample, then choose a task. Your PDF stays on your device; inspecting it does not change the file.</Lead>
      <h2>Try your first inspection</h2>
      <SampleLinks sample="minimal" label="A simple page" />
      <ol>
        <li>
          Choose <strong>First page</strong> in the document overview.
        </li>
        <li>
          Follow <code>/Contents</code> → <strong>4 0 R</strong> in the Inspector.
        </li>
        <li>
          Select <strong>Decoded</strong> to find <code>Hello, PDF internals.</code> in the drawing instructions. Open{' '}
          <strong>Page preview</strong> to see the result, or <strong>Original bytes</strong> to locate the selected object in the file.
        </li>
      </ol>
      <h2>Examples</h2>
      <p>
        Start with a symptom: <a href="/examples/large-pdf">an unexpectedly large invoice</a> or{' '}
        <a href="/examples/incorrect-text">an amount that extracts incorrectly</a>. See <a href="/examples">all examples</a>.
      </p>
      <h2>What would you like to do?</h2>
      <ul>
        <LinkListItem href="/guides/inspect-pdf-objects">Understand objects and references such as 3 0 R</LinkListItem>
        <LinkListItem href="/guides/decode-pdf-streams">Read and decode PDF streams</LinkListItem>
        <LinkListItem href="/guides/find-pdf-fonts-images">Find fonts and images</LinkListItem>
        <LinkListItem href="/guides/find-pdf-attachments">Find and extract attachments</LinkListItem>
        <LinkListItem href="/guides/search-bookmark-compare">Search, save places, and compare objects</LinkListItem>
        <LinkListItem href="/guides/investigate-suspicious-features">Investigate suspicious features</LinkListItem>
      </ul>
      <h2>Find your way around the workspace</h2>
      <p>
        Open a local PDF with the file picker, or drop it anywhere in the app. To replace the open PDF, use <strong>Open PDF</strong> in the
        header, or <strong>Open another PDF</strong> in Overview on a small screen. Use <strong>Properties</strong> for parsed values,{' '}
        <strong>Source</strong> for the object representation, and <strong>Raw stream</strong> or <strong>Decoded</strong> for stream data.
        Original bytes shows the file as stored, with the selected object's range outlined when its location is known. In its text column,{' '}
        <code>↵</code> is a line feed, <code>␍</code> a carriage return, <code>→</code> a tab and <code>·</code> any other byte without a
        printable character.
      </p>
      <p>
        Use <strong>Back</strong> and <strong>Forward</strong> to retrace objects, inspector tabs, sections, and selected byte ranges. Each
        visit restores its scroll positions. <strong>Overview</strong> gives the title, author, producer and dates the file has, and{' '}
        <strong>File structure</strong> opens the trailer and cross-reference entry point. <strong>Actions</strong> lists the actions in the
        catalogue, its document-level scripts, pages, annotations, form fields and outline, with the destinations of links and outline
        items, and <strong>Issues</strong> collects parser diagnostics. Visiting a guide or example keeps your open PDF and selection in
        memory; choose <strong>Back to the workspace</strong> to continue. The browser's Back and Forward buttons retrace the same steps,
        and going back from the first one leaves the PDF.
      </p>
      <p>
        Expand <strong>Pages</strong> to browse each page's content streams, resources, and annotations. In the Inspector, follow{' '}
        <strong>References</strong> and <strong>Referenced by</strong> links, or expand a reference inline to keep its surrounding
        dictionary in view. The clickable exploration trail records your route through objects and dictionary keys. See the{' '}
        <a href="/guides/inspect-pdf-objects">objects and references guide</a> for a walkthrough.
      </p>
      <p>If the PDF has bookmarks of its own, the Inspector lists them when you choose Pages. Choosing one opens its page.</p>
      <p>
        On a small screen, switch between the <strong>Explorer</strong>, <strong>Inspector</strong>, and <strong>Original bytes</strong>{' '}
        tabs. On desktop, drag the pane separators to resize them. Use the sun/moon button in the header to choose light or dark mode; your
        choice is saved in this browser. Before you choose, the app follows your device's appearance setting.
      </p>
      <h2 id="keyboard-shortcuts">Keyboard shortcuts</h2>
      <p>
        These shortcuts work in the workspace. Use <kbd>⌘</kbd> (Command) on macOS or <kbd>Ctrl</kbd> on Windows and Linux. Press{' '}
        <kbd>Tab</kbd> or <kbd>Shift</kbd> + <kbd>Tab</kbd> to move focus between controls.
      </p>
      <dl>
        <dt>
          <kbd>⌘</kbd> / <kbd>Ctrl</kbd> + <kbd>O</kbd>
        </dt>
        <dd>Open the PDF file picker.</dd>
        <dt>
          <kbd>⌘</kbd> / <kbd>Ctrl</kbd> + <kbd>K</kbd>
        </dt>
        <dd>Focus the workspace search field.</dd>
        <dt>
          <kbd>↑</kbd> / <kbd>↓</kbd>, with an object in the Explorer's list focused
        </dt>
        <dd>
          Move to the previous/next object. The list is one <kbd>Tab</kbd> stop, so the next <kbd>Tab</kbd> leaves it.
        </dd>
        <dt>
          <kbd>Home</kbd> / <kbd>End</kbd>, with an object in the list focused
        </dt>
        <dd>Move to the first/last object in the list.</dd>
        <dt>
          <kbd>Page Up</kbd> / <kbd>Page Down</kbd>, with an object in the list focused
        </dt>
        <dd>Move back/forward by about as many objects as the list shows.</dd>
        <dt>
          <kbd>Enter</kbd> or <kbd>Space</kbd>, with an object in the list focused
        </dt>
        <dd>Open the object in the Inspector.</dd>
        <dt>
          The same keys, with a row in the Explorer's <strong>Pages</strong> list focused
        </dt>
        <dd>
          Move between pages and what they contain, and open one. <kbd>→</kbd> expands a row and <kbd>←</kbd> collapses it. <kbd>Tab</kbd>{' '}
          goes from a row's expand button to its label, then leaves the list.
        </dd>
        <dt>
          Arrow keys, <kbd>Page Up</kbd>, <kbd>Page Down</kbd>, <kbd>Home</kbd> and <kbd>End</kbd>, with the page preview focused
        </dt>
        <dd>
          Scroll the page. <kbd>Tab</kbd> stops on the page when it is larger than its pane, after the zoom buttons.
        </dd>
        <dt>Arrow keys, with the Original bytes grid focused</dt>
        <dd>Move the selected byte: left/right by one byte, or up/down by one row.</dd>
        <dt>
          <kbd>Home</kbd> / <kbd>End</kbd>, with the byte grid focused
        </dt>
        <dd>
          Move to the first/last byte of the row. Hold <kbd>⌘</kbd> or <kbd>Ctrl</kbd> to move to the first/last byte of the file.
        </dd>
        <dt>
          <kbd>Enter</kbd> or <kbd>Space</kbd>, with the byte grid focused
        </dt>
        <dd>Inspect the object that contains the selected byte, if known.</dd>
        <dt>
          <kbd>Enter</kbd>, in Go to offset
        </dt>
        <dd>
          Jump to a zero-based file offset. Enter a decimal number or prefix a hexadecimal value with <code>0x</code>.
        </dd>
        <dt>Arrow keys, with a pane separator focused</dt>
        <dd>Resize adjacent panes. Use left/right for the desktop columns and up/down for the comparison and inspector sections.</dd>
      </dl>
      <p>
        See <a href="/features">everything the inspector can do</a>, <a href="/privacy">privacy and browser storage</a> or the{' '}
        <a href="/limitations">limitations</a> for details.
      </p>
    </>
  );
};

const ObjectsGuide = function ObjectsGuide() {
  return (
    <>
      <Lead>
        <code>3 0 R</code> is an indirect reference to PDF object number 3, generation 0. The generation number distinguishes versions of a
        reused object number. The letter R marks a reference: look up that object to read its value. An indirect object has its own number
        and can be referenced from elsewhere in the PDF.
      </Lead>
      <OpenYourOwnPdf />
      <h2>Follow a page to its drawing instructions</h2>
      <p>
        The original <strong>A simple page</strong> sample contains five indirect objects. Object 1 is the document catalogue, object 2 is
        the page-tree root, object 3 is a page, object 4 holds drawing instructions, and object 5 is a Helvetica font resource.
      </p>
      <SampleLinks sample="minimal" label="A simple page" />
      <pre>
        <code>{`3 0 obj
<< /Type /Page
   /Parent 2 0 R
   /MediaBox [0 0 612 792]
   /Contents 4 0 R >>
endobj`}</code>
      </pre>
      <p>
        Here <code>/Parent 2 0 R</code> points to the page’s parent in the page tree. <code>/Contents 4 0 R</code> points to its content
        stream. <code>/MediaBox</code> is an array written directly in the page dictionary (a collection of key–value pairs). Its four
        numbers give the lower-left and upper-right corners of the page boundary in PDF user-space units.
      </p>
      <ol>
        <li>
          Open the sample and select <strong>First page</strong>.
        </li>
        <li>
          Inspect its Properties, then click <strong>4 0 R</strong> beside <code>/Contents</code>.
        </li>
        <li>
          Switch to <strong>Decoded</strong> to read the instructions, or <strong>Source</strong> to inspect the object representation.
        </li>
        <li>
          Use Back to return to the page. Follow <strong>2 0 R</strong> to see its parent and inherited resources.
        </li>
      </ol>
      <h2>When to use Properties or Original bytes</h2>
      <p>
        The example above adds line breaks for readability. Properties shows how the parser interprets each value. It may change the order
        of dictionary entries, keep only one value for duplicate keys, or display strings differently from how they were written. Use
        Original bytes to check the exact syntax stored in the file. An array of more than 1,000 items shows its first 1,000; load more from
        the start, or jump to the last items the inspector kept, such as the final stream in a long page <code>/Contents</code> list.
      </p>
      <p>
        To locate an object stored inside a compressed object stream, first decode its containing stream. The object’s offset is its
        position in those decoded bytes; it has no separate offset in the original file. The inspector labels recovered or unavailable
        source locations. A reference to an unavailable object does not prove that the object never existed.
      </p>
      <h2>Continue exploring</h2>
      <p>
        <a href="/guides/decode-pdf-streams">Learn about raw and decoded streams</a>, or{' '}
        <a href="/guides/find-pdf-fonts-images">follow the page’s font and image resources</a>.
      </p>
      <ArticleSource>
        Example source: <a href={fixtureSource}>original sample generator, baseObjects and minimalPdf</a>. This walkthrough covers the
        bundled sample. It does not establish support for every PDF allowed by the specification.
      </ArticleSource>
    </>
  );
};

const StreamsGuide = function StreamsGuide() {
  return (
    <>
      <Lead>
        A PDF stream stores data bytes after a dictionary of properties. Its <code>/Filter</code> entry names the encoding applied to those
        bytes, such as compression. Decoding reverses supported encodings so you can inspect the data. Positions within the decoded data
        differ from positions in the original file.
      </Lead>
      <OpenYourOwnPdf />
      <h2>Know what the stream contains</h2>
      <p>
        A page’s
        <code> /Contents</code> stream holds drawing instructions, including text. Other streams can hold images, fonts or embedded files,
        so decoding does not always produce readable instructions.
      </p>
      <p>
        An object stream, identified by <code>/Type /ObjStm</code>, is a container for other PDF objects. Open the{' '}
        <a href="/?sample=compressed">Compressed objects sample</a> and inspect First page to find its containing object stream and position
        within that stream’s decoded bytes.
      </p>
      <h2>Inspect a Flate-compressed content stream</h2>
      <p>
        The <strong>Fonts &amp; resources</strong> sample stores object 4’s page instructions with <code>/Filter /FlateDecode</code>. Its
        decoded content includes:
      </p>
      <pre>
        <code>{`BT
/F1 24 Tf
72 700 Td
(Resources and references) Tj
ET
q
120 0 0 120 72 500 cm
/Im1 Do
Q`}</code>
      </pre>
      <SampleLinks sample="resources" label="Fonts and resources" />
      <ol>
        <li>
          Choose <strong>First page</strong>, then follow <code>/Contents</code> to object 4.
        </li>
        <li>
          Inspect <code>/Filter</code> in Properties. Select <strong>Raw stream</strong> to see the compressed bytes stored in the PDF.
        </li>
        <li>
          Select <strong>Decoded</strong> to inspect the decoded bytes. Use <strong>Readable instructions</strong> for explanations and
          resource links.
        </li>
        <li>
          Find <code>/Im1 Do</code>, which draws the image named /Im1 in this example. Images and reusable groups of drawing instructions
          are called XObjects in PDF. Use Page preview to compare the instructions with the rendered page.
        </li>
      </ol>
      <h2 id="text-instructions">Find visible text in a decoded stream</h2>
      <p>
        To search for a word you can see on the page, choose <strong>Decoded streams</strong> and enter the word, for example “lorem”.
        Search checks the PDF syntax. A word split across several strings may not match, so try a shorter fragment such as <code>lor</code>.
        Open the matching stream in <strong>Readable instructions</strong> to see how the text is drawn.
      </p>
      <p>
        A PDF can split a word into pieces to control where it draws each letter. This allows it to adjust the gap between letters (kerning)
        or space a line to fit its width (justification). Decoding removes compression; it does not join these pieces into words.
      </p>
      <h3>Read the text instruction</h3>
      <p>
        For example, this instruction draws “at varius lorem ”, including the trailing space. It stores “lorem” as <code>(lor)</code> and{' '}
        <code>(em )</code>, with a spacing adjustment between them. This example is separate from the bundled sample above:
      </p>
      <pre>
        <code>{`[(at) -41 ( ) -48 (varius) -7 ( ) -82 (lor) 17 (em )] TJ`}</code>
      </pre>
      <ComparisonTable>
        <caption>Reading a TJ text instruction</caption>
        <colgroup>
          <col className="w-3/10" />
          <col />
        </colgroup>
        <thead>
          <tr>
            <th scope="col">Syntax</th>
            <th scope="col">Meaning</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <th scope="row">
              <code>[ … ]</code>
            </th>
            <td>An array of strings and spacing adjustments, read in order.</td>
          </tr>
          <tr>
            <th scope="row">
              <code>(lor)</code>, <code>(em )</code>
            </th>
            <td>
              Text strings. Parentheses mark where each string starts and ends; they do not appear on the page. The second string includes a
              trailing space.
            </td>
          </tr>
          <tr>
            <th scope="row">
              <code>( )</code>
            </th>
            <td>A string containing a space character.</td>
          </tr>
          <tr>
            <th scope="row">
              <code>17</code>, <code>-82</code>
            </th>
            <td>Move the text position without adding characters or marking word boundaries.</td>
          </tr>
          <tr>
            <th scope="row">
              <code>TJ</code>
            </th>
            <td>
              Draw the strings, applying each adjustment before continuing. The related <code>Tj</code> operator draws a single string
              without an array of adjustments.
            </td>
          </tr>
        </tbody>
      </ComparisonTable>
      <p>
        For other instructions, see the{' '}
        <a href="https://pdfa.org/download-area/cheat-sheets/OperatorsAndOperands.pdf" target="_blank" rel="noopener noreferrer">
          PDF operator reference
        </a>{' '}
        from the PDF Association (opens PDF in a new tab).
      </p>
      <h3>What do the positive and negative numbers mean?</h3>
      <p>
        Each number is measured in thousandths of a unit of text space. For ordinary horizontal text, a positive value pulls the next string
        back, tightening the gap; a negative value moves it forwards, opening the gap. The numbers adjust how far the text position normally
        advances after each letter or space. They do not specify absolute page coordinates.
      </p>
      <details
        className={cn(
          'my-4 text-reading leading-[1.85]',
          '[&_summary]:cursor-pointer [&_summary]:underline [&_summary]:underline-offset-3',
          '[&_p]:mt-3'
        )}
      >
        <summary>Convert a spacing adjustment to a distance</summary>
        <p>
          At a 12-point font size with no additional scaling,
          <code> 17</code> pulls the next string back by 17 / 1000 × 12 = 0.204 points. The final distance depends on the font size,
          horizontal scaling and transformation matrices set by the surrounding instructions.
        </p>
      </details>
      <h3>Compare instructions with the page</h3>
      <p>
        In <strong>Readable instructions</strong>, each array and its <code>TJ</code> operator occupy one row. That row may draw an entire
        line containing the word you searched for. Line wrapping in the inspector fits the panel; it does not represent line breaks on the
        PDF page. Use <strong>Page preview</strong> to compare the instruction with the rendered text.
      </p>
      <p>
        The hexadecimal label at the left of each row gives its byte offset within the decoded stream, measured from zero. It is separate
        from the page coordinates and the original file’s offsets.
      </p>
      <h3>When strings are not readable text</h3>
      <p>
        The selected font determines how to interpret the character codes in each string, so they may not look like readable letters. A{' '}
        <code>TJ</code> array can also contain hexadecimal strings such as
        <code> &lt;00120034&gt;</code>. If the text is unreadable, follow the font resource in the preceding <code>Tf</code> instruction and
        inspect its encoding and <code>/ToUnicode</code> mapping. The <a href="/examples/incorrect-text">incorrect copied text example</a>{' '}
        walks through this process.
      </p>
      <h2>Decoding limits</h2>
      <p>
        The inspector supports Flate, ASCIIHex, ASCII85, and supported chains of those filters, under their full or abbreviated names (
        <code>/Fl</code>, <code>/AHx</code>, <code>/A85</code>). A filter chain applies several encodings in sequence. For other encodings,
        you can still inspect raw bytes where available. Page preview uses a separate renderer, so it may display content that the inspector
        cannot decode.
      </p>
      <p>
        When Flate data is cut off or damaged, Decoded shows what comes before that point, with a warning that some of it may be missing or
        wrong. If nothing can be decoded, it shows an error.
      </p>
      <p>
        Displayed stream previews stop at {MAX_DISPLAY_BYTES / 1024} KiB. Decoded search only checks those previews. It reads bytes as
        characters; it does not extract the text shown on a rendered page. Decoding is limited to {MAX_DECODED_BYTES / 1024 / 1024} MiB per
        stream and chains of {MAX_FILTER_CHAIN} filters. Read the <a href="/limitations">complete limitations</a> before drawing conclusions
        from partial results.
      </p>
      <ArticleSource>
        Example source: <a href={fixtureSource}>original sample generator, resourcesPdf and compressedPdf</a>.{' '}
        <a href="/guides/inspect-pdf-objects">Review objects and references</a>.
      </ArticleSource>
    </>
  );
};

const ResourcesGuide = function ResourcesGuide() {
  return (
    <>
      <Lead>
        A PDF page’s resources identify fonts, images, and other named objects available to its drawing instructions. Use the resource
        browser to inspect them, follow their references, and see which pages make them available. Availability alone does not prove that a
        resource is drawn.
      </Lead>
      <OpenYourOwnPdf />
      <h2>Find the sample’s font and image</h2>
      <SampleLinks sample="resources" label="Fonts and resources" />
      <ol>
        <li>
          Open the sample and choose <strong>Resources</strong> in the Explorer.
        </li>
        <li>
          Choose <strong>Fonts</strong> to find <strong>Helvetica</strong>, object 5, which isn’t embedded. Inspect its{' '}
          <code>/BaseFont</code> and <code>/Subtype</code>.
        </li>
        <li>
          Choose <strong>Images</strong> to find <strong>1 × 1 image</strong>, object 6, with <code>/ColorSpace /DeviceRGB</code> and 8 bits
          per component.
        </li>
        <li>Inspect the page’s parent, object 2, to see the resources inherited by the page.</li>
        <li>
          Follow the page’s content stream to connect <code>/F1</code> and <code>/Im1</code> with the instructions using them.
        </li>
      </ol>
      <pre>
        <code>{`/Resources <<
  /Font << /F1 5 0 R >>
  /XObject << /Im1 6 0 R >>
>>`}</code>
      </pre>
      <h2>A font resource may have no embedded file</h2>
      <p>
        The sample’s Helvetica dictionary names a font but contains no embedded font file (a font program). In your own PDF, follow the font
        descriptor, which holds font properties and may link to a font stream. A supported embedded font offers Download font, but it may be
        a subset containing only characters used by the PDF. Extraction cannot restore the complete original font, and some font programs
        are not directly installable.
      </p>
      <h2>Image dimensions and page appearance differ</h2>
      <p>
        The sample’s 1 × 1 image is scaled by the page instructions. Download image exports the image at its stored pixel dimensions. It
        does not apply the scaling, rotation, or positioning used on the page. Supported RGB, greyscale, 1-bit and palette images are
        converted to PNG; a JPEG can be saved without re-encoding when <code>/DCTDecode</code> is its only filter, apart from{' '}
        <code>/Crypt</code>. A JPEG that also has any other filter, such as <code>/ASCII85Decode</code>, can’t be previewed or saved.
      </p>
      <p>
        Colour profiles aren’t applied, so the card says when colours may differ from the page. A <code>/CalRGB</code> image with 1 or 2
        bits per channel or swapped colours can’t be previewed or saved. Transparency is kept in the PNG, which is as large as the mask when
        the mask is larger than the image. A JPEG with a mask can be saved as a PNG with its transparency or as the original JPEG without
        it. If the app can’t read the mask, or its colours were already mixed with a background, a JPEG is shown without transparency and
        any other image is refused. An image that is only a shape is shown in black. A CMYK JPEG, made for printing, can be saved, but has a
        preview only when the PDF marks its colours as inverted. A lossless, hierarchical or arithmetic-coded JPEG, or one without exactly 8
        bits per channel, can only be saved. JPEG previews are limited to {MAX_JPEG_PIXELS / 1_000_000} megapixels. For PNG conversion, the
        image, its mask and the result are each limited to 4 megapixels and 4096 pixels per side. Image data is limited to 32 MiB.
      </p>
      <h2>Attachments are separate resources</h2>
      <p>
        The sample also includes <code>notes.txt</code>. Choose <strong>Resources → Attachments</strong> to find and download it. An empty
        attachment list is not proof that a partially parsed document contains no attachments.
      </p>
      <ArticleSource>
        Example source: <a href={fixtureSource}>original sample generator, resourcesPdf</a>. See{' '}
        <a href="/limitations">supported operations and limits</a> and the <a href="/guide">workspace guide</a>.
      </ArticleSource>
    </>
  );
};

const Privacy = function Privacy() {
  return (
    <>
      <Lead>{PRIVACY_SUMMARY}</Lead>
      <h2>What stays in memory</h2>
      <p>
        Your PDF and its password are held in memory while the document is open. Closing or replacing it clears the active workspace and
        terminates its parser worker. The app does not upload your document to a processing service.
      </p>
      <p>
        Copy as Markdown puts part of the open PDF on your clipboard: an object’s values, source and stream data. The app doesn’t send it
        anywhere. Whatever you paste it into, such as an AI chat, receives it, so check it for anything sensitive first.
      </p>
      <h2>What persists in this browser</h2>
      <p>
        Your light or dark appearance choice is saved in this browser for future visits. Before you choose, the app follows your device’s
        appearance setting. Use the sun/moon button in the header to change it.
      </p>
      <p>If you pause the home page animations, that choice is saved in this browser too, so they stay paused on your next visit.</p>
      <p>
        Saved places, object or byte-range locations, labels, and notes are saved in local browser storage. The app calculates a SHA-256
        hash (a fingerprint of the PDF’s contents) to match saved places to the same file when you reopen it, even if its filename changes.
        A changed file has separate saved places. The PDF and password are not saved.
      </p>
      <p>
        Notes created while inspecting an encrypted PDF remain readable in browser storage. Only add information you want to keep on this
        device.
      </p>
      <p>If browser storage is unavailable, saved places last only while the file is open, and the app explains that they are not kept.</p>
      <h2>Delete saved information</h2>
      <p>
        Use a saved place’s trash button to remove it and its note from browser storage. Undo works from memory, until you change the saved
        places again or close the PDF. To remove all saved places, clear this site’s data in your browser settings. Closing the tab alone
        does not delete saved places.
      </p>
      <h2>Website requests</h2>
      <p>
        Your browser requests the application, fonts, worker assets, and any bundled sample you choose from the site host. The site host may
        process ordinary request information. Loading the website requires these network requests; processing your PDF happens on your
        device. Your browser also loads an analytics script from Cloudflare, described below.
      </p>
      <p>
        The site sends a Content Security Policy with every page. It tells your browser to load scripts from and connect to only this site
        and Cloudflare’s analytics, and to block any other host.
      </p>
      <p>
        Please remove sensitive information before sharing examples in <a href={`${PROJECT_URL}/issues`}>GitHub feedback</a>.
      </p>
      <h2>Analytics</h2>
      <p>
        The site uses Cloudflare Web Analytics to count page views and measure how quickly pages load. Its script sends Cloudflare a report
        when a page loads, each time the address changes (when you move to another page of the site or open or close a sample) and when you
        leave. Each report has the page address and the page you came from, both without the parts after a <code>?</code> or <code>#</code>,
        so the name of an open sample is never sent. It also has load timings, your browser and operating system versions, how much memory
        the page uses, and the page elements that were slowest to appear, moved the most or responded most slowly. The script names an
        element by its HTML tag, id and class names, and an image by its address as well. The site’s ids are generated by the app and never
        come from your PDF. Cloudflare also receives your browser, device type and country with the request. It says it discards your IP
        address and does not track visitors across sites. The script sets no cookies and stores nothing in your browser.{' '}
        <a href="https://developers.cloudflare.com/speed/observatory/rum-beacon/">Cloudflare lists the data the script collects</a>.
      </p>
      <p>
        Your PDF never reaches the analytics: the reports contain no file name, no page title and nothing from inside the file. The address
        bar only shows public page addresses and the names of bundled samples, never a local file or its name. If a page preview or image
        thumbnail is the largest thing on screen, the report includes its size on screen, how long it took to draw and its address. That
        address is a random <code>blob:</code> address that works only in your browser and contains nothing from the file.
      </p>
      <ArticleSource>
        Implementation: <a href={`${PROJECT_URL}/blob/main/src/lib/pdf/bookmark-storage.ts`}>saved place storage</a> and{' '}
        <a href={`${PROJECT_URL}/blob/main/src/lib/pdf/client.ts`}>local parser worker client</a>.
      </ArticleSource>
    </>
  );
};

const ProcessingLimits = function ProcessingLimits() {
  return (
    <>
      <h2>File and processing limits</h2>
      <dl>
        <dt>Maximum input size</dt>
        <dd>
          {MAX_INPUT_BYTES / 1024 / 1024} MiB. To find what makes a larger PDF so big, export a few of its pages with another app and open
          those.
        </dd>
        <dt>Maximum indexed objects</dt>
        <dd>{MAX_OBJECTS.toLocaleString('en-US')}</dd>
        <dt>Decoded bytes per stream</dt>
        <dd>{MAX_DECODED_BYTES / 1024 / 1024} MiB</dd>
        <dt>Filters per stream</dt>
        <dd>{MAX_FILTER_CHAIN} in one chain. A stream with a longer chain keeps its raw view.</dd>
        <dt>Values shown in an object’s properties</dt>
        <dd>
          {MAX_ARRAY_ITEMS.toLocaleString('en-US')} items per array and {MAX_OBJECT_VALUES.toLocaleString('en-US')} values per object. Later
          array items are left out with a note, and their references are still indexed. Small arrays and dictionary keys are kept.
        </dd>
        <dt>Unresolved-reference warnings</dt>
        <dd>
          {MAX_DANGLING_WARNINGS.toLocaleString('en-US')} per object and {MAX_DOCUMENT_DANGLING_WARNINGS.toLocaleString('en-US')} per
          document. Past that, each object gets one warning that counts the rest.
        </dd>
        <dt>Issues for objects in a damaged object stream</dt>
        <dd>
          {MAX_PACKED_DAMAGE_ISSUES} per document, not counting objects near the end of the stream. Past that, one issue counts the rest,
          and each object still shows its own warning.
        </dd>
        <dt>Attachment and font downloads</dt>
        <dd>
          {MAX_DOWNLOAD_ENTRIES.toLocaleString('en-US')} entries, counting a file once under the object that holds it and once under its
          stream. Past that, later files aren’t listed, and Resources and the object’s view say downloads may be missing.
        </dd>
        <dt>Displayed source/stream preview</dt>
        <dd>{MAX_DISPLAY_BYTES / 1024} KiB</dd>
        <dt>Copy as Markdown</dt>
        <dd>
          {MAX_MARKDOWN_TEXT / 1024} KiB of source and {MAX_MARKDOWN_TEXT / 1024} KiB of stream data,{' '}
          {MAX_MARKDOWN_VALUE.toLocaleString('en-US')} characters per property value, {MAX_MARKDOWN_LISTED} properties,{' '}
          {MAX_MARKDOWN_LISTED} references in each direction and {MAX_MARKDOWN_WARNINGS} warnings. Each cut says where it was made. Stream
          data that is mostly binary is copied as the hexadecimal of its first {MARKDOWN_HEX_BYTES} bytes.
        </dd>
        <dt>Page preview size</dt>
        <dd>
          {MAX_RENDER_SIDE.toLocaleString('en-US')} pixels per side and {(MAX_RENDER_PIXELS / 1_000_000).toFixed(1)} megapixels. A page that
          needs more at the chosen zoom, such as a receipt more than 15 times longer than wide at 200%, renders at a lower resolution with a
          note. That render keeps at least 72 dpi, or the width the page has at 50% zoom if that is less. A page that can’t fit even then,
          such as a narrow strip several metres long, shows a message instead of a render.
        </dd>
        <dt>Page preview timeout</dt>
        <dd>
          {PREVIEW_OPEN_TIMEOUT_MS / 1000} seconds for PDFium to open the file, counted once the preview engine has loaded. After that the
          preview stops and says so. Drawing a page has its own limit of {PREVIEW_DRAW_TIMEOUT_MS / 1000} seconds. Past that the preview
          shows a message for the page, and the other pages still preview. If your phone suspends the tab while the file opens, for example
          because you use another app, the first time doesn’t count. Listing the pages has no time limit. Safari may keep using the
          processor for a stopped file or page until you close the tab.
        </dd>
        <dt>Parser operation timeout</dt>
        <dd>
          {OPERATION_TIMEOUT_MS / 1000} seconds for each operation, counted from when it is sent to the parser. Time spent waiting for
          another operation to finish doesn’t count. Neither does the first time your phone suspends the tab during an operation.
        </dd>
        <dt>Page text search timeout</dt>
        <dd>
          {OPERATION_TIMEOUT_MS / 1000} seconds for each step (opening the file, listing pages, each batch of 25 pages), counted once the
          page text engine has loaded. Loading the search code and the engine may take up to {ENGINE_LOAD_TIMEOUT_MS / 60_000} minutes, and
          the search panel says so while it loads. The first time your phone suspends the tab during a step doesn’t count.
        </dd>
        <dt>Page text source mapping</dt>
        <dd>
          {PAGE_TEXT_MAPPING_MS / 1000} seconds for each search, after the page text search itself. Mapping starts no new font or content
          stream after that. Pages left when it stops list partial or no source locations, and the results say they may be partial.
        </dd>
        <dt>Page text check for cut-off streams</dt>
        <dd>
          The search shows its matches first. The check then starts no new stream after {PAGE_CHECK_MS / 1000} seconds,{' '}
          {MAX_PAGE_CHECK_BYTES / 1024 / 1024} MiB of decoded data or {MAX_DAMAGED_STREAMS} damaged streams in one search. It gives up on a
          stream that takes more than {STREAM_CHECK_MS / 1000} seconds, or that has more than {MAX_STREAM_CHECK_STEP_BYTES / 1024 / 1024}{' '}
          MiB to put through an ASCII filter or a predictor. It keeps none of the data, so it doesn’t count towards the limit for the whole
          document below. If it stops early, is cancelled or can’t read a page’s streams, the results say that not every page was checked.
        </dd>
      </dl>
    </>
  );
};

const SignatureLimits = function SignatureLimits() {
  return (
    <>
      <h2>Signatures</h2>
      <p>
        PDF Internals counts the signatures that form fields and the catalogue’s <code>/Perms</code> entry lead to, and lists any others it
        finds as not in use. It doesn’t verify them or read their certificates, so it can’t tell who signed, or whether the signed part was
        changed. “Nothing” after the last signature only means that nothing was added at the end of the file.
      </p>
      <p>
        Which part of the file a signature covers comes from the numbers in its <code>/ByteRange</code>. The app uses them only when that
        part starts at the first byte, ends at an <code>%%EOF</code> and leaves out nothing but the signature’s own <code>/Contents</code>.
        Otherwise it says “Can’t tell”. It also says so when part of the file couldn’t be read and bytes follow the last signature it found.
        White space at the end doesn’t count. A timestamp added after a signature counts as added bytes.
      </p>
    </>
  );
};

/** Which words page text search finds without their bytes, and why. */
const UnmappedWords = function UnmappedWords() {
  return (
    <>
      <p>
        Some fonts don’t say enough. A code can have a name the app doesn’t know, such as <code>g12</code>, or two different names, or its
        letter may be given only inside the embedded font file. Lists of letter names aren’t used for TrueType symbol fonts and for fonts
        drawn by the PDF itself (Type 3), where the names may not match what is drawn. Words that use such codes are still found, and the
        app doesn’t guess at their bytes.
      </p>
      <p>
        Other words that are found but cannot be mapped: text inside Form XObjects, <code>/ActualText</code> replacement text, phrases that
        span content streams, and inherited or variable-width character maps. The same goes for a word drawn in pieces when the font gives
        no letter widths, or when a piece isn’t right after the last one on the same line, and for Hebrew and Arabic words drawn in pieces.
        These results link to a candidate stream and highlight no word bytes. The <a href="/guides/search-bookmark-compare">search guide</a>{' '}
        explains the causes and byte representations.
      </p>
    </>
  );
};

const WrongOffsetLimits = function WrongOffsetLimits() {
  return (
    <p>
      The inspector also scans the file when the cross-reference offsets lead to no page, or when more than half of them are wrong. It keeps
      the result if that finds missing objects, loses none and doesn’t replace one the offsets lead to with a later copy. Issues says how
      many offsets are wrong, and by how much when they are all out by the same amount. PDFium doesn’t always scan such a file, so Issues
      and Actions also say when it may read fewer objects or different copies of them. In other files with some wrong offsets, Issues lists
      the objects the inspector can’t read. The next two paragraphs cover files with bytes before the header or a section.
    </p>
  );
};

const GeneratedPdfLimits = function GeneratedPdfLimits() {
  return (
    <p>
      The inspector says a file looks as if it was saved as text when bytes in its compressed data, images or fonts were replaced with{' '}
      <code>EF BF BD</code> and the whole file is valid UTF-8. It can’t bring the original bytes back. It doesn’t notice a file where only
      part was damaged that way, or one without such data. A PDF encoded as base64 gets a message that says so, and you have to decode it
      before you open it here. Issues reports pages without a <code>/MediaBox</code>, but not one with unusable values.
    </p>
  );
};

const DrawnSizeLimits = function DrawnSizeLimits() {
  return (
    <p>
      An image’s card gives its largest drawn size only when every page that lists the image was read to the end. Otherwise, or when a
      pattern, Type 3 font or soft mask can draw the image too, it says the size isn’t known. It also does for an image on more than{' '}
      {MAX_IMAGE_PAGES.toLocaleString('en-US')} pages. Hidden layers count as drawn. Stamps and other annotations aren’t checked, nor is a
      pattern, Type 3 font or soft mask that uses an image from the page’s resources without listing it in its own.
    </p>
  );
};

const Limitations = function Limitations() {
  return (
    <>
      <Lead>
        PDF Internals is an early, read-only exploration tool. It can inspect the current object structure, references, streams, resources,
        and original bytes. Some PDFs are only partially supported; recovered or unavailable data is labelled.
      </Lead>
      <ProcessingLimits />
      <p>
        The inspector allows up to 128 MiB of decoded data across all streams in a document. The browser also needs memory for objects and
        their relationships, original bytes, copies, displayed text, and page rendering. A PDF with many objects can therefore use much more
        memory.
      </p>
      <h2>Decoding and encrypted PDFs</h2>
      <p>
        Supported inspector filters are Flate, ASCIIHex, ASCII85, and supported chains, under full or abbreviated names. Other filters
        retain raw inspection when available. Predictor settings in <code>/DecodeParms</code> must give <code>/Columns</code>,{' '}
        <code>/Colors</code> and <code>/BitsPerComponent</code> as positive integers written directly, not as references, or the decoded
        view reports an error. With the TIFF predictor, <code>/BitsPerComponent</code> must also be 1, 2, 4, 8 or 16. A predictor row longer
        than the data is an error too. When the data ends partway through its last row, the decoded view shows the whole rows and a note
        about the bytes left out. An attachment, font or image is saved without them too, and the line with its size says so. An image that
        is then short of pixels can’t be exported, and the error gives the reason. Issues lists each cross-reference and object stream with
        such a row that the inspector read. Preview uses an independent renderer with different capabilities.
      </p>
      <p>
        When Flate data is cut off or damaged, the decoded view shows what comes before that point and warns that some of it may be missing
        or wrong. Copy as Markdown marks it as incomplete, decoded search says its results are partial, and an attachment, font or image
        like that can’t be downloaded. Issues lists the stream once you open it or a search reads it. Page text search says its results may
        be partial when a content stream of a page it searched is like that, whether or not it finds a match. It doesn’t check Form
        XObjects, or streams with a filter the inspector can’t decode unless their encrypted data is cut off or damaged. The objects packed
        in a cut-off object stream are listed as far as it decodes, each with a warning, and Issues names the ones that come after that. A
        cut-off cross-reference stream still counts as unreadable.
      </p>
      <p>
        When the word <code>stream</code> between an object’s dictionary and its data is damaged, the inspector shows the object as a plain
        dictionary and doesn’t read the data. Issues lists the object. Decoded search says its results are partial when it leaves out an
        object like that. Page text search says its results may be partial when a page it searched has content like that, or when its{' '}
        <code>/Contents</code> leads to anything else that PDFium reads no content from, such as a dictionary or a number. Null and an empty
        array get no note, because they mean the page has no content. A keyword too damaged to recognise can go unnoticed, for example when{' '}
        <code>/Length</code> is wrong too.
      </p>
      <p>
        Files with an empty opening password unlock automatically. Otherwise, enter an opening or owner password for supported local
        inspection and preview. When the last update leaves <code>/Encrypt</code> out of its trailer, as pypdf does, the inspector uses the
        one from an older trailer, as PDFium normally does. Both then decrypt what the update saved unencrypted too, so its text may look
        garbled or empty, and Issues says so. A null <code>/Encrypt</code> counts as not encrypted only when every <code>/Encrypt</code> in
        the file is null, including any in page text or an attached file. If it replaces older settings, or the settings can’t be found or
        read, the inspector keeps the file locked, though PDFium may open it as not encrypted. If only a part of the file that can’t be read
        has them, the inspector doesn’t know that the file is encrypted, and its text looks garbled. Original source and raw stream bytes
        remain encrypted; readable properties and decoded streams are separate decrypted representations. Unsupported encryption remains
        unavailable. For AES-256 files, a password that doesn’t work as typed is tried again after SASLprep, the normalisation PDF 2.0 asks
        for, so a non-breaking space or a decomposed accent still matches. For RC4 and AES-128 files, a password with accented letters is
        tried both as UTF-8 and as Latin-1, since writers encode it either way. If neither works, any accent stored separately from its
        letter is joined to it and the password is tried again. When an AES-encrypted stream or string doesn’t end on a 16-byte block, the
        inspector decrypts the whole blocks, leaves out the bytes after them and warns on that stream, or on the object that holds the
        string, that its encrypted data is truncated. Data that was cut short usually doesn’t end in valid padding. The inspector still
        keeps its whole blocks and warns about it, and a compressed stream that was cut short decodes as far as its data goes. The Decoded
        view says so, and an attachment, font or image like that can’t be downloaded. An AES-encrypted stream or string of 16 bytes or fewer
        is shown as empty, with a warning unless it has no data. A stream like that can’t be downloaded either, because nothing shows
        whether it was cut short. In RC4 and AES-128 files, an object’s cross-reference entry can give another generation than its header.
        The inspector uses the one that decrypts the object. If it can’t tell, it uses the header’s, as PDFium does, and warns that the text
        may be garbled. A <code>/Contents</code> string written in a signature dictionary isn’t encrypted, so it’s shown as stored. So is a
        stream with an <code>/Identity</code> crypt filter. PDFium decrypts that stream anyway, so the preview and page text search can’t
        read it, and Issues warns when objects are packed in one. A stream that names a crypt filter other than <code>/Identity</code> and
        the file’s own stream filter can’t be decoded, and neither can one whose crypt filter the inspector can’t work out for certain.
      </p>
      <h2>Fidelity and incomplete results</h2>
      <p>
        Use Original bytes to check exactly what the file contains. Properties shows the parser’s interpretation, which may change how
        values are written and keep only one value for duplicate dictionary keys. Compressed objects are located within their decoded
        container; they have no separate offset in the original file. Recovery from damaged files may be incomplete.
      </p>
      <p>
        The inspector says a file looks incomplete when it has no end marker and stops partway through an object, or is shorter than the
        size it gives for itself. When it only lacks an end marker, the inspector says it may be incomplete, because some tools write
        complete files that way. It can’t tell how much is missing, and it doesn’t notice a file whose middle is missing but whose end is
        there. A file cut off before the list of its pages may not open at all. You can still look at its bytes.
      </p>
      <GeneratedPdfLimits />
      <p>
        Document details in the overview come from the document information dictionary that the newest trailer names in <code>/Info</code>.
        The overview doesn’t read XMP metadata, so a title or date stored only there isn’t shown, and one that differs isn’t mentioned. When
        an update leaves <code>/Info</code> out of its trailer, they come from the newest older trailer that has one, and the overview says
        so. The dictionary is always read as it is in the file now. If an update removed only the link, the old details still show. If it
        deleted the dictionary itself, they don’t. If the last update left out <code>/Encrypt</code> and saved the dictionary or a value it
        refers to, the overview says that the details may look garbled. When the cross-references are rebuilt by scanning, they can come
        from an older trailer, and the overview says so. Values longer than {MAX_DETAIL_LENGTH} characters are cut short. The overview reads
        UTF-8 text, but Properties still shows it as PDFDocEncoding, so accented letters look different there. A date that breaks the PDF
        format is shown as stored.
      </p>
      <p>
        In a hybrid-reference file, the xref table and its <code>/XRefStm</code> cross-reference stream can give the same object number
        different objects. The inspector uses the object from the table, unless no object can start at the table offset, and lists the
        conflict in Issues and Actions. PDFium uses the table too, unless the stream’s entry has a higher generation, an older section’s
        entry outranks both, or it rebuilds the cross-references. Issues says which entry PDFium uses, or that the check is incomplete. The
        other object is not indexed, so a reader that uses it may show content or actions the inspector does not list. PDFium also skips
        some <code>/XRefStm</code> entries: those of the oldest section, those in a cross-reference stream, and those whose number the same
        section’s table marks free with a non-zero generation. When that leaves it without the catalogue or any page, PDFium rebuilds the
        cross-references by scanning the file and reads the last copy of each object. In an encrypted file it rebuilds before it decrypts
        the file, so it reads no objects from object streams. The inspector keeps the <code>/XRefStm</code> entries and lists each object
        PDFium reads differently in Issues and Actions, but does not index those copies, so Keys search does not find them. A file whose
        cross-references give the catalogue no in-use entry, for example because the xref table marks it free, opens without a catalogue.
        PDFium still reads one, usually after rebuilding the cross-references. Issues and Actions say which copy it reads, and the inspector
        doesn’t index that copy either. PDFium also rebuilds when an entry it reads first, in an older section or the same section’s{' '}
        <code>/XRefStm</code> stream, marks the catalogue free with a higher generation than the in-use entry, which it then won’t apply. An
        in-use entry it reads first with a higher generation wins in the same way, and PDFium reads the copy that entry gives, or rebuilds
        when that entry holds no object. The inspector reads the in-use entry, and Issues and Actions say when PDFium reads another copy.
        When the copy PDFium keeps for the catalogue isn’t a dictionary, or a reference to one, PDFium can’t open the file unless the last
        trailer names another catalogue, and Issues and Actions say so. They also say so when PDFium rebuilds the cross-references and the
        copy it then finds, or the object the last trailer names, isn’t one either. When the catalogue it then has leads to no page, for
        example because the last copy of the page tree isn’t a dictionary, they say whether PDFium can’t open the file or opens it without
        pages. When the file is encrypted, has unusual syntax or takes too much work to check, they say that PDFium may not open it or may
        find no page. PDFium also rebuilds the cross-references of any file when the first in-use entry of the oldest xref table doesn’t
        lead to its object, when the catalogue’s entry leads to no object, or when it counts no pages, or 1,048,575 or more. Issues and
        Actions list the objects it then reads differently, unless the inspector can’t tell what PDFium counts, for example because an
        object stream that holds the page tree is damaged or has a reference as its <code>/Length</code>. PDFium keeps every object it read
        before a rebuild, so when it rebuilds because of its page count, Issues doesn’t list later copies of the catalogue or page tree
        nodes it had read. While it loads the cross-references it follows references in keys such as <code>/Length</code> and{' '}
        <code>/W</code>. When the file has another copy of the catalogue and refers to it anywhere but in <code>/Root</code>, Issues and
        Actions say that PDFium may read a different copy from the last one. PDFium can keep another entry for any other object too. It can
        also keep one instead of an entry in some <code>/XRefStm</code> streams, one that the same section lists again, one with a value
        that needs more than 32 bits, or one that gives an object stream with a higher number than PDFium knows. Issues gives the copy it
        then reads, or says that it reads no object for that number, and Actions notes it, but the inspector doesn’t index that copy. Issues
        leaves out older free entries with generation 65535, which are common in the PDFs that Microsoft Word saves. PDFium also reads an{' '}
        <code>/XRefStm</code> stream without <code>/Size</code>, or with an <code>/Index</code> range past its rows, which the inspector
        leaves out of its index. When that stream frees the catalogue or points it at another copy, Issues and Actions say which copy PDFium
        reads. When PDFium can’t load the <code>/XRefStm</code> stream of a section other than the oldest, for example one whose{' '}
        <code>/W</code> array has fewer than three widths, it rebuilds the cross-references whether or not the inspector could parse that
        stream, and Issues and Actions list the objects it reads differently.
      </p>
      <p>
        When the cross-references are broken, the inspector rebuilds them by scanning the file and reads the catalogue named by{' '}
        <code>/Root</code> in the last readable trailer, as PDFium does. If that object is missing or is not a catalogue, or the file has no
        trailer, it reads an earlier trailer’s catalogue or the first catalogue it finds, and says so in Issues and Actions. PDFium does not
        open such a file. Actions also notes when a file holds more than one catalogue and names the one it read. A damaged encrypted file
        takes its encryption details from the last trailer with a <code>/Root</code> and decrypts as an intact one does, object streams
        included. An object stream whose encrypted or Flate data is cut off or damaged is the exception, as is one with a{' '}
        <code>/Crypt</code> filter in an encrypted file, or before another filter: Issues says its objects are missing. In a file that isn’t
        encrypted, PDFium reads the objects before the cut, which can replace whole earlier copies. In an encrypted file, PDFium rebuilds
        before it decrypts the file, so it misses the objects stored in object streams. When the catalogue or its page tree is in one,
        PDFium reads another copy or doesn’t open the file, and Issues and Actions say so.
      </p>
      <WrongOffsetLimits />
      <p>
        Some files have bytes before the <code>%PDF</code> header. PDFium counts cross-reference offsets from the header, and the inspector
        does too when it can tell that PDFium finds a page that way. Otherwise it counts from the start of the file, or rebuilds the
        cross-references, and may read a different copy of an object than PDFium. Issues says so when counting from the header leads to a
        cross-reference section, unless it can tell that both read the same copies. File structure says where the <code>startxref</code>{' '}
        offset counts from. Every offset the inspector shows is a place in the file, so it can differ from the number written in the
        cross-references.
      </p>
      <p>
        An offset can lead to whitespace or a comment before a cross-reference section. The inspector reads the section after it, as PDFium
        does, when it can tell that PDFium finds a page that way. Otherwise it rebuilds the cross-references by scanning the file, or
        sometimes keeps the sections when a scan finds less, and may read a different copy of an object than PDFium. Issues says so, unless
        the inspector can tell that both read the same copies.
      </p>
      <p>
        The page list follows <code>/Kids</code> however deep the page tree goes, reading up to{' '}
        {MAX_PAGE_TREE_ENTRIES.toLocaleString('en-US')} <code>/Kids</code> entries. Past that, Issues says the list may be incomplete. A
        page the tree lists more than once appears each time with its own number, as in PDFium, and Issues gives its numbers. In{' '}
        <code>/Pages</code> nodes or <code>/Kids</code> arrays used more than once, the inspector reads up to{' '}
        {MAX_REPEATED_PAGE_TREE_ENTRIES.toLocaleString('en-US')} entries again, then leaves the other repeats out. If the root{' '}
        <code>/Count</code> is above 0 but lower than the number of pages listed, PDFium loads only that many. If the root gives no such
        number, PDFium adds up the counts below it, so a <code>/Count</code> that is too low in another <code>/Pages</code> node can also
        leave pages out. Issues names each <code>/Count</code> that doesn’t match the pages under it, except some inside loops, and says
        when that changes which pages PDFium loads. PDFium ignores a <code>/Count</code> of {PDFIUM_PAGE_LIMIT.toLocaleString('en-US')} or
        more, and finds no pages if its own count gets that high. When you select a page that PDFium doesn’t load, and other pages do
        preview, the preview says so instead of showing another page. That includes a page object Pages doesn’t list, as long as its{' '}
        <code>/Type</code>, its <code>/Parent</code> or the page tree says it’s a page. If only PDFium’s copy of the page tree lists a page,
        the preview shows it when you select it. The preview misses such a page, and stays on the earlier one, when the page has no{' '}
        <code>/MediaBox</code> of its own and neither its <code>/Type</code> nor its <code>/Parent</code> says it’s a page. PDFium reads the
        tree in page order and stops at the first <code>/Pages</code> node with <code>/Kids</code>{' '}
        {PDFIUM_MAX_PAGE_DEPTH.toLocaleString('en-US')} levels below the root, so it doesn’t load any page from there on. Issues names the
        first such page and counts the rest.
      </p>
      <p>
        A dictionary in the page tree counts as a page when it has no <code>/Kids</code>, whatever its <code>/Type</code> says, as in
        PDFium. After the number of pages PDFium counts, Pages lists only ordinary page objects, and Issues and Actions say when it leaves
        any others out. A <code>/Type /Page</code> object that has <code>/Kids</code> isn’t listed as a page, unless it is the root and its{' '}
        <code>/Kids</code> can’t be read. Issues names it, and Actions says its actions aren’t listed. A page written directly in a{' '}
        <code>/Kids</code> array has no object of its own. Pages shows where it is written, but you can’t open it and its actions aren’t
        listed. On such a page the preview has no <strong>Inspect page</strong> button and says why. Pages lists up to{' '}
        {MAX_DIRECT_PAGES.toLocaleString('en-US')} different ones. Page text search leaves out matches on those pages and says how many,
        because it can’t tell which of them a match is on. PDFium follows one reference from a <code>/Kids</code> entry or to a{' '}
        <code>/Kids</code> array. When it takes more, Issues names the entry or node, as PDFium may not load a page from it. PDFium also
        counts an entry that is missing or isn’t a dictionary as a page. When the entry leads to a stream, PDFium usually loads the page,
        but the page preview and page text search can’t. It can’t load any other such entry. Pages leaves these entries out, except a{' '}
        <code>/Type /Page</code> stream, and Issues names them.
      </p>
      <p>
        Page preview and page text search use PDFium through EmbedPDF, which needs an object number for every page before it shows or
        searches any. If PDFium gives a page none, neither feature works for the file, and both name the first such page. This can happen
        when PDFium counts more pages than it finds in the page tree, for example because <code>/Count</code> is too high, or when a page is
        written as a stream. It can also happen when a <code>/Kids</code> entry is missing or free, can’t be read, isn’t a dictionary, leads
        back up the tree or reaches its page through another reference, when the root has no <code>/Kids</code>, or when a{' '}
        <code>/Pages</code> node with <code>/Kids</code> is {PDFIUM_MAX_PAGE_DEPTH.toLocaleString('en-US')} levels below the root. The rest
        of the inspector still reads the file.
      </p>
      <p>
        Decoded search checks only the first 256 KiB of each stream and stops at 500 results. It reads decoded bytes as characters, so it is
        not page text search. Font or image availability does not prove page usage. Resource lists cover indexed objects; unparsed objects
        can contain additional resources.
      </p>
      <p>
        Resources reads each object's value once to find the pages a resource is available on. Pages that share one <code>/Resources</code>{' '}
        value reuse what the first of them found. It reads up to 100,000 values and page-tree nodes, follows references and records page
        links up to 1,000,000 times, and stops at values nested more than 32 levels deep in one object. Past any of these limits, it says
        some page-resource links may be missing.
      </p>
      <DrawnSizeLimits />
      <p>
        A damaged or crafted file can point many object numbers at one offset. The inspector lists an object for each number. In an
        encrypted file it stops after decrypting 8 MiB of repeats, and a very long “Referenced by” list can leave some of those objects out.
        Issues says when either happens.
      </p>
      <p>
        If a view fails on part of a file, it shows the error in its place with a Try again button, and the rest of the workspace keeps
        working. The error is logged only to your browser’s console. The page preview and page text search load when you first use them. If
        your connection is down then, Try again loads them once it is back, and your PDF stays open. If PDF Internals was updated after you
        opened the page, they ask you to reload instead. A sample opens again after the reload; a local file has to be opened again.
      </p>
      <p>
        The attachment list reads every file specification with an <code>/EF</code> entry in the indexed objects: in the{' '}
        <code>/EmbeddedFiles</code> name tree, <code>/FileAttachment</code> annotations, <code>/AF</code> arrays, actions and portfolios. It
        finds an embedded file stream through <code>/EF</code> even when the stream has no <code>/Type /EmbeddedFile</code>. Values nested
        more than {MAX_NESTING_DEPTH} levels deep, or past the {MAX_ARRAY_ITEMS.toLocaleString('en-US')} items kept for one array or the{' '}
        {MAX_OBJECT_VALUES.toLocaleString('en-US')} values kept for one object, aren't read, so a file specification stored directly in them
        isn't listed. Resources and the object's view then say that attachments may be missing. In an object with more than 5,000 values or
        32 levels of nesting, a stream that several file specifications name is listed once, under its first filename.
      </p>
      <p>
        Actions lists actions from the catalogue, pages, page annotations, form fields and outline, up to 5,000 actions and 64 steps in a{' '}
        <code>/Next</code> chain. It also lists up to 5,000 link and outline item <code>/Dest</code> destinations, counted separately so
        they can’t push actions out. It also stops, with a note, after 500,000 steps through pages, annotations and actions, which a file
        can reach when every page shares one large annotation array. The catalogue, including its document-level scripts, is read before
        pages, form fields and the outline, so a large script tree can fill the list. A note then names the sources that were not read.
        Document-level scripts are read from the <code>/Names /JavaScript</code> tree up to 32 levels deep. XFA form scripts and actions
        stored elsewhere need a search. Nothing is run, so the list cannot show what a reader would do with an action. Another reader may
        also run actions that aren’t listed, for the reasons in <a href="/reader-differences">why PDF readers can disagree</a>.
      </p>
      <p>Pages reads the PDF’s own bookmarks separately, with the same limits, and says when some may be missing.</p>
      <p>
        The findings and triage counts in the document overview come from the Actions list and the attachment list, so they have the same
        limits. They show as a minimum when part of what they count wasn’t read, such as an action chain cut short or an{' '}
        <code>/AcroForm</code> that can’t be parsed. Every count of objects or actions shows as a minimum when the structure was recovered,
        the end of the file may be missing or an object couldn’t be read, because the missing part could hold more. A zero then reads “None
        found, check incomplete”. While a document is locked, only the bytes after the last <code>%%EOF</code> are counted.
      </p>
      <p>
        The list shows up to 200 notes about problems in the file, such as annotations that aren’t dictionaries, and counts the rest. A note
        that says part of a source wasn’t read, such as an outline cut off after 10,000 items, is always shown at the top when it is the
        first of its kind for that source. Later ones use the room left among the 200 notes, and a separate line counts the rest.
      </p>
      <SignatureLimits />
      <h2>Page text search and source mapping</h2>
      <p>
        Page text search finds words extracted from pages that have a text layer. It runs locally in your browser, stops at 500 matches, and
        Open page preview highlights the returned matches on the rendered page.
      </p>
      <p>
        Mapping those words to source bytes works for text the page draws itself, when the font says which letter each character code stands
        for. It can use a Unicode map with codes of one length (<code>/ToUnicode</code>), a standard encoding, or its own list of letter
        names (<code>/Differences</code>), as papers made with LaTeX often do. Joined letters such as “fi” can share one code, so a match on
        part of them highlights the whole code. In compressed or encrypted streams the decoded bytes are exact, while the original file
        highlights only the containing stream. Mapped locations are candidates for the page text and may differ from reading order. Each
        page lists at most 100 source locations; a page that reaches the limit says so, and the matches and content streams after it are not
        listed. Mapping follows the first 10,000 <code>/Contents</code> references on a page and says so when a page has more. Mapping
        starts no new font or content stream once it has run for {PAGE_TEXT_MAPPING_MS / 1000} seconds in a search. The pages it didn’t
        finish say their source locations may be incomplete.
      </p>
      <UnmappedWords />
      <p>
        Page text search leaves out text in form fields. OCR for scanned pages without text is not available, and neither is guaranteed
        mapping from a specific rendered text occurrence to its source bytes. PDF Internals can’t tell when a font gives other letters than
        it draws. It marks fonts with no record of their letters in Resources.
      </p>
      <h2>Exports and comparisons</h2>
      <p>
        Dictionary comparison checks keys and values. It does not compare stream bytes or the exact syntax used to write an object.
        Attachment and font downloads require supported decoding and complete data, up to 32 MiB per file. An embedded font may contain only
        the characters used by the PDF. <a href="/guides/find-pdf-fonts-images">Image exports</a> are limited by image size, encoding,
        transparency, and colours. They do not apply the scaling, rotation, or positioning used on the page.
      </p>
      <h2>Unavailable operations</h2>
      <p>Editing, repair, saving modified PDFs, signature validation, historical object revisions, and OCR are not available.</p>
      <h2>Browser coverage and evidence</h2>
      <p>
        Automated checks target Chromium, Firefox, and WebKit. The Safari application and broader device/PDF combinations still need
        validation. <a href={`${PROJECT_URL}/blob/main/docs/CORPUS.md`}>Independent corpus observations</a> describe tested files and known
        partial results; they do not establish universal PDF support.
      </p>
      <h2>Credits</h2>
      <p>
        Application code is licensed under the Apache License 2.0. Parsing uses LibPDF; optional preview uses EmbedPDF and PDFium locally.
        Dependencies retain their own licences. Read the <a href="/THIRD-PARTY-NOTICES.txt">third-party notices</a>.
      </p>
    </>
  );
};

/** Home and About have their own components; every other public path needs an entry here. */
type ArticlePath = Exclude<SitePath, '/' | '/about'>;
const PAGE_CONTENT: Record<ArticlePath, ComponentType> = {
  '/examples': Examples,
  '/examples/broken-xref': BrokenXrefExample,
  '/examples/embedded-font': FontExample,
  '/examples/find-text-source': FindTextSourceExample,
  '/examples/hidden-attachment': AttachmentExample,
  '/examples/incorrect-text': IncorrectTextExample,
  '/examples/inherited-resources': InheritanceExample,
  '/examples/large-pdf': LargePdfExample,
  '/examples/opening-action': ActionExample,
  '/examples/page-rotation': RotationExample,
  '/examples/repeated-logo': LogoExample,
  '/features': FeaturesPage,
  '/guide': Guide,
  '/guides/decode-pdf-streams': StreamsGuide,
  '/guides/find-pdf-attachments': AttachmentsGuide,
  '/guides/find-pdf-fonts-images': ResourcesGuide,
  '/guides/inspect-pdf-objects': ObjectsGuide,
  '/guides/investigate-suspicious-features': SuspiciousFeaturesGuide,
  '/guides/search-bookmark-compare': SearchGuide,
  '/limitations': Limitations,
  '/pdf-inspector-vs-viewer': InspectorVsViewerPage,
  '/privacy': Privacy,
  '/reader-differences': ReaderDifferencesPage,
  '/who-its-for': AudiencePage,
};
const Breadcrumb = function Breadcrumb({ path }: { path: SitePath }) {
  const parent = articleSection(path);

  return (
    <nav className="mb-6 text-small leading-[1.8] [overflow-wrap:anywhere] text-muted-foreground" aria-label="Breadcrumb">
      <StandaloneLink href="/">PDF Internals</StandaloneLink>
      <span aria-hidden="true"> / </span>
      {parent && (
        <>
          <StandaloneLink href={parent.href}>{parent.label}</StandaloneLink>
          <span aria-hidden="true"> / </span>
        </>
      )}
      <span aria-current="page">{navigationLabel(path)}</span>
    </nav>
  );
};

const Byline = function Byline() {
  return (
    <p className="mb-8 text-small leading-[1.85] text-muted-foreground">
      By <a href="https://github.com/antonsamper">Anton Samper</a> · Reviewed <time dateTime="2026-11-15">15 November 2026</time>
    </p>
  );
};

export const PublicPage = function PublicPage({
  page,
  onFollowLink,
  standalone,
}: {
  page: SitePage;
  onFollowLink?: (event: MouseEvent<HTMLElement>) => boolean;
  standalone?: boolean;
}) {
  const Content = PAGE_CONTENT[page.path as ArticlePath] ?? ResourcesGuide;

  return (
    <ReadingPage labelledBy="public-title" onClick={onFollowLink} path={page.path} standalone={standalone}>
      <BackToWorkspace />
      <Breadcrumb path={page.path} />
      <h1 id="public-title">{page.heading}</h1>
      {isArticlePath(page.path) && <Byline />}
      <Content />
    </ReadingPage>
  );
};

/** Direct article requests are complete documents and do not load the inspector. */
export const StaticPublicPage = function StaticPublicPage({ page }: { page: SitePage }) {
  return (
    <div className="flex min-h-dvh flex-col bg-background text-foreground">
      <SiteHeader content href="/" sticky>
        <ContentHeaderLinks path={page.path} />
      </SiteHeader>
      <PublicPage page={page} standalone />
      <SiteLinks />
    </div>
  );
};

const fixtureSource = `${PROJECT_URL}/blob/main/scripts/fixtures/pdf-fixtures.mjs`;
