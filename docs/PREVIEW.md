# Page preview

`src/components/pdf-preview.tsx` renders a small, read-only page preview with EmbedPDF Engine 3.6.0, using the app's own controls: previous and next page, a page number field, and zoom from 50% to 200%. The preview is an image, so it does not support text selection, annotation editing or picking rendered content to find its PDF object.

## Privacy

The engine is PDFium compiled to WebAssembly and runs in a Web Worker. Vite bundles the worker, the WASM and the fallback fonts, and the app serves them from its own origin. The preview opens a copy of the file's bytes; nothing is uploaded and no document-dependent URL is requested.

## Render size

At zoom Z the preview asks for a render 1000 × Z pixels wide and fits it to the pane with CSS, so a page's height in pixels grows with its height-to-width ratio. A narrow page can therefore ask for a huge bitmap: a 10 × 6000 point strip would need 1000 × 600,000 pixels, about 2.2 GiB. `previewRenderPlan` in `src/lib/pdf/preview-render.ts` keeps each render within `MAX_RENDER_SIDE` (30,000 pixels) and `MAX_RENDER_PIXELS` (8192 × 8192, 256 MiB of RGBA) from `src/lib/pdf/limits.ts`. It works out the size with the engine's own `pageTransform`, so page rotation and rounding match the render.

- The engine encodes each render through a canvas, so a render the browser can't encode fails after PDFium has allocated the bitmap. A 1000 × 30,000 render encodes in Chromium, Firefox and WebKit. A 1000 × 100,000 render fails in Chromium and Firefox, and a 1000 × 400,000 one fails in all three.
- At the widest zoom a render is 2000 pixels wide, so the side limit decides every planned size: 2000 × 30,000 is 60 megapixels, under the area budget. Letter, A4, A0 and landscape pages fit at every zoom, as do receipts up to 15 times longer than wide (a metre-long receipt is 2000 × 24,978 at 200%) and pages up to 30 times longer than wide at 100%.
- A page over the limits renders narrower, with a note above the image. The image is never shown wider than its width in pixels, taken as CSS pixels.
- A narrower render has to stay at least as wide as the page is in points (72 dpi), or as wide as the 50% zoom renders it, whichever is less. Below that the text isn't legible, so a page that can't fit at that width shows "Page too large to preview" instead. The toolbar stays usable, so other pages still preview.
- Each render also passes `maxOutputPixels`, so if the plan and the engine ever disagree about a page's size, the engine refuses a render over the area budget before it allocates the bitmap. That check covers the area only, not the side limit.
- The limits weren't checked on mobile browsers, whose canvases can be smaller.

## Image previews

The image cards in Resources don't use PDFium. `imagePlan` in `src/lib/pdf/resource-tools.ts` decides from an image's dictionary whether it can be shown, and gives the reason in plain words when it can't.

The browser decodes JPEGs, up to 64 megapixels (`MAX_JPEG_PIXELS`), and scales them to the card. A worker (`src/workers/image.worker.ts`) does this one image at a time, because WebKit decodes on the thread that asks: a 64-megapixel progressive JPEG would freeze the page for over 5 seconds. Firefox decodes on the page's thread even when a worker asks, so a very large image can still hold it up there. A card scrolled past before its turn is skipped until it is in view again.

`previewJpeg` in `src/lib/pdf/jpeg.ts` reads the header before anything is decoded:

- It refuses a lossless, hierarchical or arithmetic-coded JPEG, and one without exactly 8 bits per channel. WebKit draws arithmetic-coded ones and ones with more bits, which PDFium leaves black.
- It refuses a JPEG whose size or channels differ from the dictionary, one without an end marker, and one with less data than its size needs. WebKit draws a cut-off JPEG partly grey and gives no error.
- It leaves out the rotation and the colour profile inside the JPEG. PDF readers ignore both, but Chromium and WebKit apply the rotation whatever `createImageBitmap` is asked, and WebKit the profile too.
- It keeps one of the segments that say how the colours are stored. When a three-channel JPEG has both a JFIF and an Adobe segment, PDFium goes by JFIF and WebKit by Adobe.

The original JPEG can always be saved. Damage in the middle of the data isn't always found: the browser may refuse the image, or show part of it grey or in the wrong colours.

Browsers take the ink values of a CMYK JPEG as inverted. PDFium does so only when `/Decode` says it, so a CMYK JPEG without that has no preview. Any other `/Decode` that changes colours, and `/ColorTransform 0`, rule out a preview too.

The inspector converts other images to PNG itself. They have 1, 2, 4 or 8 bits per channel and are grey, RGB or indexed with a grey or RGB palette. `/Decode` may swap every value for its opposite, and any other change to the colours is refused. Data after the last row is ignored, as PDFium does: pdfTeX 1.40.17 writes soft masks with twice the data they need. An image or a mask with too little data is refused. The same worker makes the pixels (`src/lib/pdf/image-pixels.ts`), and `tests/pdfium-image.test.ts` compares them with PDFium's drawing.

Transparency comes from one of these, and a soft mask is used first:

- A soft mask (`/SMask`) in `/DeviceGray`.
- A 1-bit mask (`/Mask` with a stream).
- A range of the image's own colours (`/Mask` with an array). This is left out of a JPEG, because decoded JPEG colours aren't exact enough to compare.

The PNG takes the larger width and the larger height of the image and its mask, because a 2 × 2 image can get its whole shape from a mask of 1264 × 273. Pixels are repeated to fill it. PDFium smooths them when one size isn't a multiple of the other, and the browser smooths a JPEG that it enlarges, so edges can then differ from the page.

The image, its mask and the result must each fit in 4 megapixels and 4096 pixels per side. All three sizes are checked from the dictionaries, before any data is read. Each stream is also limited to 32 MiB of decoded data.

A JPEG with a mask within those limits is converted too, and its card has a second button for the original JPEG. When the mask can't be used, a JPEG is shown without it and the card says so. Any other image is refused. A mask can't be used when it is stored as a JPEG or in another format the inspector doesn't decode, or when it has a `/Matte`. `/Matte` means the image's colours were already mixed with a background, so its edges would come out in the wrong colours.

An image that is itself a mask (`/ImageMask`) has no colours. It is shown in black on a transparent background.

A colour profile isn't applied: one channel is shown as grey and three as RGB, and the card says that colours may differ. An image whose profile is for other colours, such as Lab, is refused. So is a `/CalRGB` image with 1 or 2 bits per channel or swapped colours, because PDFium converts the colours of those. It draws other `/CalRGB` images as plain RGB, apart from palettes, whose colours can differ.

## Separate from inspection

The inspector uses its own parser ([PARSER.md](PARSER.md)). A rendered page says nothing about exact object or stream spans, and preview output is never shown in place of the original bytes. Preview errors do not affect the inspector. The preview component is loaded on first use, so after a deploy a tab opened earlier can fail to load it or the engine's worker and wasm. Both failures offer a reload (see [HOSTING.md](HOSTING.md#deployment)). When the engine can't start, the preview says so in plain words and keeps the engine's own message under Technical details. It does the same when PDFium can't open the document, which EmbedPDF reports as `DocOpenFailed`, and when the document is still locked (`src/lib/pdf/unopened-document.ts`). EmbedPDF looks up the object number of every page before it lists or renders any, so when PDFium gives one page none, no page previews (`src/lib/pdf/unloadable-page.ts`). PDFium gives none for a page it loads from a stream and for most pages it can't load, and the engine's error is the same for both. The preview therefore doesn't say whether PDFium loads the page. It names the first page without a number, as PDFium counts pages, gives the common causes, and points to Issues and to the limitations page, which lists every cause. It also keeps the engine's message under Technical details. Page text search says the same, without the engine's message.

## Time limits

PDFium has 60 seconds to open a file (`PREVIEW_OPEN_TIMEOUT_MS`). After that the preview terminates the engine's worker, which can't answer while PDFium is stuck, and says that PDFium didn't finish. The rest of the inspector keeps working, and the next preview starts a new engine. `openPreview` in `src/lib/pdf/preview-open.ts` first opens a blank PDF, as page text search does, so downloading and starting the engine doesn't count. The first time a phone suspends the tab doesn't count either; [PARSER.md](PARSER.md) describes the timer. The limit is longer than the search's 15 seconds so that large files still preview on slow computers. PDFium took up to 4.6 seconds to open 60 MB of tiny objects without a cross-reference table, and 28 seconds with the CPU slowed down seven times.

Each page then has 60 seconds to draw (`PREVIEW_DRAW_TIMEOUT_MS` in `src/lib/pdf/preview-engine.ts`). The slowest real pages found were scanned and geological maps of 18 to 36 MB. They took up to 4 seconds in Chromium and WebKit and 8 in Firefox, and 32 seconds with the CPU slowed down seven times. The time includes encoding the image. It is counted in steps of 5 seconds, so when a phone suspends the tab, the time it slept doesn't count. When a page takes longer, the preview says so and cancels the draw, and the other pages still preview:

- PDFium draws in short slices and checks between them whether the draw was cancelled. A page with thousands of transparency groups stops that way within milliseconds, and the same engine draws the next page.
- Some single steps can't be interrupted, such as decoding one large image, filling a shape with a pattern of millions of tiles, or drawing one form that holds thousands of groups. The longest in a real page, a scanned map's image, took over 3 seconds, and 22 with the CPU slowed down seven times. If PDFium hasn't stopped 5 seconds after a cancel (`PREVIEW_STOP_TIMEOUT_MS`), or for as long as opening the file took if that is longer, the preview terminates the worker and opens the file again in a new engine, with the same password. A page written directly in `/Kids` has a number that PDFium made up, so the file is opened and listed in the same order as before and the page keeps its number. On a slow computer this can happen to a real page too. PDFium doesn't keep the decoded image for another zoom, so waiting longer wouldn't draw the next one sooner.

Turning the page or changing the zoom cancels a draw in the same way, without a message. The engine takes one request at a time and doesn't say when a cancelled draw has ended, so the preview asks it to open a blank PDF and waits for the answer. The next page's time starts after that, so a page is never blamed for the one before it. The preview remembers which pages took too long and at what width, and shows the message straight away when someone goes back to one. Closing and reopening the preview tries them again.

Chromium and Firefox stop a terminated worker straight away. WebKit doesn't interrupt a WebAssembly loop when its worker is terminated, so there the stuck engine keeps its memory and a processor core until the step ends or the tab is closed. The page has no other way to stop it. The same happens when someone leaves a preview that is stuck, or when page text search stops at its own limit. A draw that PDFium stops itself leaves nothing running.

Listing the pages has no limit. A very long flat page tree is slow but does finish (90,000 pages took 17 seconds in Chromium and 66 in Firefox), and nothing shows how far the engine has got.

## Which page it shows

The preview shows only pages the engine lists. A page listed in Pages comes with its object when it is selected in the inspector, and `previewPosition` in `src/lib/pdf/preview-page.ts` looks for that object in the engine's list, first under the same number. A page can have another number there when Pages leaves out repeats past its limit. Later listings of a repeated page are matched in order, so one PDFium doesn't reach isn't taken for an earlier one. A page object that Pages doesn't list has no page number, so it comes with its object alone, and the preview shows it if the engine lists it. Such an object is a page when its `/Type` is `/Page`, written in its own dictionary or reached through a reference, or when it's a dictionary without `/Kids` that the page tree leads to or that names a page tree node as its `/Parent`. All objects and the search still name an object's type without following the reference.

The preview finds the page tree's objects in the values kept for display. Those can leave out part of a long `/Kids` array (see [PARSER.md](PARSER.md)), so when any array of a file is cut short, the worker reads the whole page tree and sends the numbers of its objects (`pageTreeMembers`, from `src/lib/pdf/page-tree-members.ts`). Nodes written inside each other past the 60-level nesting limit aren't kept either, and don't set off that read, so the preview can miss a page only they lead to.

PDFium can read another copy of the page tree, which leads to pages the inspector knows nothing about. A dictionary with a `/MediaBox` and no `/Kids` that isn't known to be a page is therefore passed to the preview as a possible page, with the page selected before it. Once the engine has listed its pages, the preview shows the last selected object that is one of them, or that earlier page if none is. Object numbers alone don't prove that the selected object is the page PDFium loaded:

- PDFium can read another copy of the selected object too, so its copy can be a page when the inspector's is a font. The inspector doesn't always know that, which is why the selected object needs a `/MediaBox` of its own. Without one, the preview stays on the page it had, even if PDFium loads the object as a page.
- PDFium makes up an object number for a page written directly in a `/Kids` array, and the inspector can index an object PDFium doesn't know under the same number. The preview reads the engine's next free number when it opens the file, and matches no page numbered from there on.

Selecting anything else, such as a font or a content stream, leaves the preview on the page it had.

When the engine doesn't list the selected page, the preview says PDFium doesn't load it and gives the number of pages it does load. This happens when the root `/Count` is above 0 but lower than the number of pages, when the root gives no such `/Count` and a nested `/Pages` node's is too low, when a loop in the page tree uses up the count, or when PDFium reads another copy of the page tree. A page object that neither Pages nor the engine lists comes after the last page PDFium loads. Its message has the same heading but gives its object number and other reasons: no `/Kids` entry leads to the page, it comes after the number of pages in `/Count`, or it has `/Kids` of its own. The previous and next buttons lead to the pages PDFium loads. Page text search results and those buttons use the engine's own page numbers, and so does the toolbar.

## What the Inspect button opens

The preview keeps its own page, so going to another one changes neither the selected object nor Back and Forward. `previewReturn` in `src/lib/pdf/preview-page.ts` decides where the button leads:

- Back to the selection, as "Inspect", while the preview shows the selected page or the page the selected object was reached from. A selection without a page, such as the overview or a font opened from All objects, counts until the reader goes to another page, unless the page shown has no page object. The button also leads back while the preview shows no page.
- To the page shown, as "Inspect page 4". The number is the engine's, like the one in the toolbar. The page opens by its object number, because Pages can have another page under that number, as it can when the page tree has a loop. A repeated page opens under the listing the preview shows.
- Back to the selection, as "Close preview", when the inspector has no page object for the page. PDFium makes up a number for a page written directly in a `/Kids` array, and the inspector's copy of an object may not be a page when PDFium's is. A line below the page says it can't be opened, from the first page the preview shows.

## Search highlights

Page text search highlights come from the engine's text geometry, drawn as an SVG overlay that follows zoom, rotation and pane size. They work even when the inspector cannot map a match to source bytes, and they never change the PDF. Replacing the document or closing the preview cancels outstanding work and destroys the engine worker.

## Tests

The browser tests in `tests/e2e.spec.ts` check that the preview renders without external requests or runtime errors, that search highlights follow rotation, zoom and page navigation, that a strip page renders at a lower resolution with a note and an oversized page says it's too large while other pages still preview, that an encrypted file previews after it is unlocked, that a missing preview chunk or engine worker offers a reload, that the preview stops with a message when PDFium doesn't finish opening a file and doesn't count a slow engine download towards that limit, that a page PDFium takes too long to draw gets a message while other pages still preview, whether or not PDFium stops when asked, that a page PDFium gives no object number gets a plain message in both the preview and page text search, that a selected page that PDFium doesn't load gets a message and never another page's image, whether or not Pages lists it, that a page only PDFium's copy of the page tree lists is shown, and that a typed page number and the Inspect button lead to the right page.
