# Design system

Components are styled with Tailwind utilities, shadcn variants on Base UI and the theme tokens. There is no component stylesheet, and class names are utilities. Tests select by role, label or `data-*` attribute. Use the semantic tokens rather than hard-coded values.

## Where styles live

- `src/index.css` holds the tokens (colours, radii, the type scale, the popover and menu shadows, the `font-mono` family, the `reference`, `pdf-string`, `byte-selection`, `byte-cursor`, `byte-range`, `preview-highlight` and `brand-*` colour utilities, dark-mode mappings, the `--header-height` shared by the header and what has to clear it) and a `base` layer with the page reset: full-height `html`, `body` and `#root`, a `scroll-padding-top` of the header height plus 16px on `html`, the `text-body` size on `body`, selection colours, thin scrollbars, pointer cursors on buttons, `text-small` monospace on `code` and `pre`, the rounded focus outline on `button`, `a`, `select` and `summary`, and the reduced-motion rule.
- `src/styles/breakpoints.css` defines the breakpoint tokens. See Layout.
- `src/styles/surfaces.css` defines the `surface-dark` utility, which gives an element the plum header colours in both themes by redefining the colour tokens, so everything inside follows it.
- `src/styles/home-motion.css` defines the home page's keyframes and the `home-*` utilities that run them. See Home page.
- `src/styles/shadcn.css` is the vendored shadcn stylesheet. Don't edit it.
- The CSS layers are Tailwind's own: `properties`, `theme`, `base`, `components` and `utilities`, in that order. Global element rules go in the `base` layer, below the utilities, so a utility or a shadcn variant overrides them without `!`. Tailwind's preflight, also in `base`, gives form controls `font: inherit`. Don't add a layer above the utilities or an unlayered element rule.
- No selector may restyle a shadcn component from outside. Change its variant or pass utilities to it.
- The vendored files in `src/components/ui` are edited where the app's look differs from shadcn's. The `Button`, `Input` and `TabsTrigger` variants set the control type the app renders: `text-body` in normal weight, the same as body text. Every button size uses it. A call site whose container uses other type passes its own size, such as `text-detail` in the panes or `text-sm` inside a tab panel, and that size's line height comes with it. `HeaderLink` in `content-navigation.tsx` gives header links the small ghost button's shape with their own `text-nav` medium type.
- The inspector panes share small components from `src/components/inspector/`: `PaneHeading`, `PaneBody`, `PaneIntro`, `PaneSubtitle` and `SectionHeading` in `pane.tsx`, `Note`, `IssueNote` and `Notice` in `notes.tsx`, and `Warning`, `LoadingMessage`, `SourceCode`, `ReferenceButton`, `ActionRow`, `ActionButton` and `SeverityPill` in their own files. Each owns its element and classes and passes `className` and the other props through. `Warning`, `LoadingMessage` and `SeverityPill` take a Base UI `render` prop for a different element, such as `render={<div />}` or `render={<Badge variant="outline" />}`. Pass extra classes through `className`, not on the `render` element: Base UI joins the element's own classes without tailwind-merge, so they can lose to the component's. A tab panel renders a pane body with `<TabsContent render={<PaneBody />}>`.
- `SEVERITY_TONE` in `src/components/inspector/severity-tone.ts` maps each issue severity to the `--issue-ink` and `--issue-soft` colours. The Actions panel uses the warning tone to mark actions that run scripts, open files or move form data. It stays a class map because it goes on several kinds of element, often an ancestor of the pills, icons and counts that read the colours.
- The hex view keeps its grid, rows and range outline in `src/components/hex-view.tsx` and its status bar in `src/components/hex-status.tsx`. The byte button and text cell classes stay module constants, one per state, because a row renders one of each per byte and the list is merged once instead of once per cell. `src/lib/hex-selection.ts` works out the outline's path and the marks and names of bytes.
- The About page and the public articles share `src/components/reading-page.tsx` (page layout, section navigation and the related-reading list) and `src/components/prose.tsx`. `Prose` styles the plain HTML elements of an article from its wrapper and skips any element with a `class`, so a styled paragraph or link carries its own utilities. `Lead`, `ExamplePreview` and `ComparisonTable` cover the rest.
- Import `cn` from `@/lib/utils`, not from the `cn` package. The configured `cn` knows the type scale and the shadow tokens: the package's default reads `text-detail` as a colour and drops it next to `text-muted-foreground`, and reads `shadow-popover` as a shadow colour, so `shadow-none` wouldn't replace it. It also keeps a `leading-*` that comes before a size, because in Tailwind 4 a `leading-*` utility wins over a size's own line height whatever the class order.

## Look and feel

A compact developer workspace in the logo's colours: a deep plum header (`surface-dark`), white inspection surfaces, a pale lilac explorer, fine borders and small type that leave room for PDF structure and bytes. Geist is used for interface text and explanations. The `font-mono` token covers PDF syntax, code, object IDs, offsets and bytes. It starts with `ui-monospace`, which gives SF Mono in Safari; other browsers fall through to SF Mono, Menlo, Consolas or Liberation Mono, whichever is installed.

The app follows the device's light or dark setting until the visitor picks one with the header's sun and moon button. `public/theme.js` applies the choice before the first render. Dark mode keeps every colour role on plum surfaces.

## Type

Font sizes come from the type scale in `src/index.css`, named by what each size is for:

| Class             | Size   | Used for                                                                                     |
| ----------------- | ------ | -------------------------------------------------------------------------------------------- |
| `text-micro`      | 9px    | Hex column labels, explorer group labels, stream filter badges, status text on small screens |
| `text-caption`    | 10px   | Counts, small badges, offsets, uppercase eyebrow labels, the status bar                      |
| `text-detail`     | 11px   | Pane headings, explorer rows, actions, values and other secondary text                       |
| `text-small`      | 12px   | Pane text, notes, tables, `code` and `pre`                                                   |
| `text-nav`        | 12.8px | Header links                                                                                 |
| `text-body`       | 13px   | Body text and the controls                                                                   |
| `text-reading`    | 14px   | Article text, site navigation, the search field on mobile                                    |
| `text-subheading` | 16px   | Article and failure headings, the search field on iOS, where a smaller field zooms the page  |
| `text-heading`    | 18px   | Object titles and article lead paragraphs                                                    |
| `text-title`      | 21px   | Pane titles                                                                                  |

- Every size has a 1.5 line height, the page default, apart from `text-nav`, which keeps the `text-sm` line height. Reading text and notes set a looser `leading-*` next to the size, from 1.6 to 1.85.
- A size sets its own line height, so it doesn't take a line height inherited from its container. Inside a container with another line height, give the sized element its own `leading-*`. An element that follows the text around it in more than one kind of container, such as `ReferenceButton`, the dictionary rows in a tab panel or the severity pills, uses `leading-[inherit]`. It copies the container's line height only while the element's size has no breakpoint variant: a `narrow:text-*` on the same element falls back to the size's own line height, so give that element an explicit `leading-*` instead.
- Tailwind's `text-xs` and `text-sm` stay in the shadcn components and the panels that use them, with their own line heights: 16px and 20px. The scale is in pixels apart from `text-nav`; text that should follow the visitor's browser font size, such as figure captions, uses `text-sm`.
- Don't add `text-[Npx]`. Add a size to the scale and to the `font-size` group in `src/lib/utils.ts`. The fluid display sizes (the article title, the home page's headings, hero text and rendered sample page, and the drop overlay) keep arbitrary `text-[clamp(…)]` sizes, and the status bar's links use `text-[length:inherit]` to match the text around them.

## Radii, shadows and spacing

- Radii come from the theme where one matches: `rounded-xs` (2px), `rounded-sm` (6px), `rounded-md` (8px) and `rounded-lg` (10px). The home page's larger cards and screenshots use `rounded-xl` (14px). The 4px and 5px corners of small controls and rows, and a few one-off shapes such as the drop overlay, keep arbitrary values.
- Floating surfaces use the shadow tokens: `shadow-popover` for the search results popover, `shadow-menu` for the search scope menu and `shadow-nav-menu` for the public pages' mobile menu. The home page uses `shadow-page` for the rendered sample page, `shadow-screenshot` for the inspector screenshot and `shadow-raised` for the paper layer and hovered cards, and `drop-shadow-sticker` and `drop-shadow-mascot` for its cut-out artwork. Add a token to `src/index.css` and to the `shadow` theme scale in `src/lib/utils.ts` for a new floating surface instead of writing `shadow-[…]`. Inset rings, the header's red rule, the footer's top shadow and the glows of the drop overlay and the home page's scan line stay arbitrary.
- Spacing and sizing use the spacing scale. A step is 0.25rem, 4px at the browser's default font size: `px-3.75` is 15px and `h-10.5` is 42px. Don't write `px-[15px]`; any whole number of pixels has a step. Steps follow the visitor's font-size setting, while the type scale stays in pixels.
- A size that has to match a pixel value elsewhere stays in pixels, or shares one constant with it: the virtualised explorer rows and hex rows take their height from the constant their script positions them with, and the hex view's column widths are pixel constants that both its CSS variables and the range outline read. Bracketed values also stay for `calc()`, `min()`, `max()` and CSS variables.

## Colour roles

- Red (`--primary`) is for primary actions only.
- Violet (`--reference`, `--ring`) marks navigable PDF references, keyboard focus and active navigation. As a solid fill (`--byte-cursor`) it marks the one selected byte in the hex view, and as text that byte's row offset and column number.
- Amber (`--byte-range`, with its own outline, text and muted text colours) marks the selected object or other range in the hex view. Peach (`--byte-selection`) marks matched text elsewhere, such as search snippets and content stream lines. Orange tokens are small source and graphic accents.
- Green (`--pdf-string`) is for PDF string syntax.
- Yellow (`--preview-highlight`) marks search matches over the rendered page preview. The page stays white in both themes, so the colour does too.
- `--destructive` is for invalid controls only.
- The home page is the one exception to the red and peach rules. Red marks its screenshot pins and spotlight, the hero's callout dots, caret and scan line. Peach is the hover on the feature index, whose rows are styled as cross-reference entries. The app itself keeps the rules above.
- Document and reading surfaces stay white. Saturated colour is never used for large surfaces.
- Use a colour's utility where the theme has one (`text-reference`, `bg-byte-selection`), not `text-(--reference)`. Colours without a utility, such as `--brand-red-ink` and the local `--issue-*` colours, are written as `text-(--brand-red-ink)` or `bg-(--issue-soft)`.

## Brand artwork

The About page shows `public/brand/pdf-internals-logo.png` in light mode and `pdf-internals-logo-dark.png` in dark mode, at their full aspect ratio. The home page's hero is plum in both themes, so its logo sticker always uses the dark logo, the die-cut version with a white border, as a 600px lossless WebP copy in `public/home/logo-sticker.webp`. Headers use the square mascot `pdf-internals-icon.png`, and `public/favicon.png` is the favicon. Link previews use the 1280×640 `pdf-internals-social.png`, the same image as the GitHub repo's social preview.

## Layout

- The workspace fills the viewport: header, three resizable panes (explorer, inspector, original bytes) that scroll independently, and a status bar.
- The explorer's object list and page tree keep at least 240px of height. When the pane is too short for that, the whole pane scrolls and the list still scrolls on its own, since it renders only the rows in view.
- At 900px and below, buttons switch between panes instead, and the header stays on one row with icon-only actions. Breakpoints are theme tokens in `src/styles/breakpoints.css`. They use the `w360`, `w400`, `w480`, `w600`, `w760`, `w900` and `w1200` tokens: `max-w900:` and `width < theme(--breakpoint-w900)` both match widths below 901px.
- App components use only these breakpoints, not Tailwind's default `sm:` to `2xl:`; only the vendored shadcn files keep those. The object comparison puts the pinned and current columns side by side from 601px (`min-w600:`).
- The mobile ranges have named variants, defined in the same file: `narrow:` for 900px and below, and `w360-w900:` for 361px to 900px. Use them instead of `max-w900:` and `min-w360:max-w900:`. `short:` matches the wide layout on a viewport shorter than 1100px, as on most laptops; only the home page's first screen uses it.
- Named variants come after every built-in variant in the CSS, so a `narrow:` class beats a class on the same property whose variants add no selector specificity: smaller breakpoints, `md:`, `pointer-coarse:` and shadcn's `data-open:`-style variants. `narrow:gap-3` beats `max-w600:gap-2`, for example. `hover:`, `dark:`, `aria-*:` and `data-[…]:` still win through specificity. When a smaller breakpoint has to win, bound the range (`min-w600:narrow:max-w-[25vw]`) or stack it under the named variant that sets the property (`narrow:max-w480:block`, or `w360-w900:max-w480:` against a `w360-w900:` class).
- Search fits on one row on mobile, dropping to two rows at 360px and below. Touch targets are at least 44px.
- Public pages use a white reading layout with a section sidebar that becomes an expandable menu on narrow screens. Their footer shows only when no document is open.
- The 404 page (`src/content/not-found-page.tsx`, written to `dist/404.html` at build time) is a static page too: the public pages' header, a vertically centred heading and text with buttons for the inspector, the guide and the examples, and the site links below.
- The header stays at the top on every public page. About and the pages reached from it scroll inside the app shell. Static pages opened directly have no app JavaScript and scroll the document instead, so their header is sticky, the sidebar sticks below it with the same 48px gap as in the app shell, and the `html` scroll padding keeps anchors and focused links from landing under it.

## Components

- Buttons: solid red for the main action; outline, secondary and ghost variants for everything else.
- Object header: the Copy as Markdown action is a small outline button at the end of the title row, after the type badge. Its status text sits to its left. At 900px and below a successful copy shows only the check icon, so the row doesn't wrap; an error still shows its text.
- Inspector tabs: a flat line list, with the active tab in violet and a red underline. An object's warnings sit above the tabs. Once expanded past the first five, they scroll on their own within 40% of the pane, with the Show more button below them, so the tabs and the tab content stay in view.
- Badges label data and are never actions.
- References are violet, underline on hover and keep a visible focus ring.
- Keyboard focus on buttons, tab triggers, links, selects and summaries is one 2px solid `--ring` outline with a 2px offset and rounded corners, the same on native and shadcn controls. An outline follows the element's border radius, so the `base` rule in `index.css` gives every `button`, `a`, `select` and `summary` a 4px radius while focused, as well as the outline, unless it sets its own. It also gives them an 8px scroll margin, so Tab never scrolls a control flush with the edge of a scroll area and cuts off its outline. A list item or scroll area that takes focus through `tabIndex` sets `focus-visible:rounded-[4px]` with its outline. A focus outline is never clipped or covered: rows positioned on top of each other, such as the object list and the home page index, draw it inside their edge, and the content sidebar's scroll area has room for it on the left. The hex view's rows, range shape and overlay scrollbars would paint over an outline on the scroll area itself, so the grid draws the same outline, inside its edge, on a layer above them. The shadcn button and tab trigger variants set the same outline in place of shadcn's ring and border, so a focused control never shows more than one ring. The search scope and the search result rows draw the 2px ring inside their edge so it isn't clipped. The shadcn `Input` keeps its violet border and soft ring, and the search field shows that highlight only while the query input has focus. When the last "Show more" button of a list disappears, focus stays in the list: an array moves it to a hidden marker just before the first item that click revealed, so Tab continues there. Download lists and the Resources, Issues and Actions lists move it to the first row that click revealed, and the page tree to the first page or entry it revealed. The warning list takes focus itself and draws the ring inside its edge. A page tree node does the same, so the tree's scroll pane doesn't clip the ring.
- The byte grid keeps offsets, hex and text in fixed-width columns. A 16-byte row has a 12px gap between bytes 7 and 8; an 8-byte row has none. The column header stays above the rows and scrolls sideways with them.
- The selected byte is a solid violet cell in the hex and text columns that stays inside its own cell. A selected range is one outlined amber shape per column, drawn behind the rows as an SVG path, so it has no seams. It steps in on a partial first or last row, and an end outside the rendered rows is never drawn as an edge.
- The text column shows a line feed as `↵`, a carriage return as `␍`, a tab as `→` and any other unprintable byte as `·`, all in the muted colour. Printable characters use the same colour as the hex bytes. Leading zeros of an offset are lighter than its other digits.
- The hex status bar names the selected byte and the object, each with a swatch in its colour, a semibold label and muted values. A range that isn't an object gives the number of bytes selected instead. Messages about jumps and copies follow them. It is a live region, and each part is read out whole when it changes.
- Notices use neutral surfaces with an icon and short explanatory text.
- Opening a PDF: "Opening PDF…" and the Cancel button take the place of the exploration trail in the toolbar. If the file fails to open, the error takes the same place, with a warning icon, a muted background and a Dismiss button. Neither gets a row of its own, so the panes stay where they are when a file opens, when it fails and when the error is dismissed, and a click in progress still lands. A long error is cut off after two lines, and the Inspector shows all of it under Technical details. The home page and the public pages have no toolbar, so an error there is a banner above the page.
- Executable attachments: the first click on the download button of an attachment that can run code when opened, such as an `.exe`, `.lnk` or `.html` file, opens a warning in its row instead of saving. The warning names the file and its type and has Save anyway and Cancel buttons. Focus moves to Cancel, and Cancel or Escape returns it to the download button. Another click on the download button closes the warning. Opening the warning can scroll it under the pointer, so Save anyway ignores the second click of a double-click. `executableExtension` in `src/lib/executable-file.ts` holds the list.
- Page preview: a page rendered below its zoom's resolution to fit the pixel budget shows a muted note with an info icon above the image, and the image is never shown wider than its width in pixels, taken as CSS pixels. A page that can't fit shows the same centred warning layout as a preview error, headed "Page too large to preview", and the toolbar stays usable so other pages can be previewed.
- Panel failures: each pane, each inspector tab, the object comparison and the search results sit inside a `PanelBoundary`. When one fails to render, it shows a warning icon, a "Couldn't show …" heading, one line saying the rest of the workspace still works, a Technical details disclosure with the error message, and outline buttons: Try again, plus a way to move on (another tab, the overview, Unpin or Clear search) where there is one. Choosing another object, section or tab clears the failure. When the failure is a file of the app that didn't load, the heading says "Couldn't load …", the line says PDF Internals may have been updated since the page opened and whether the file reopens after a reload, and Reload page replaces Try again. The failure uses neutral colours, like other notices.
- Transitions and animations respect reduced-motion preferences.

## Home page

- The home page is the app's view while no document is open, in `src/components/home/`. It is prerendered and then hydrated like the rest of the app. The hero keeps the Open a PDF button, the Open invoice example sample, the drop hint and the three starter samples above the fold. Each sample is a card with its name and one line on what it shows, so a visitor can pick one without opening it. Dropping a file works anywhere, because the app shell handles it.
- Every example on it is real output from `find-text-source.pdf`: the rendered page, its instructions, the page object and the first bytes of the file. The byte rows in the descent come from the decoded content stream and are labelled as decoded. The offsets in the feature index's cross-reference entries are decorative and don't come from a file.
- The hero and the closing section use `surface-dark`. The rendered sample page and the paper layer stay white with the sample's own text colours in both themes, like the preview.
- The section below the byte ticker starts above the fold on a laptop screen, so the page doesn't look finished at the ticker. The hero's headline scales down with the viewport height, and under `short:` the hero, its gaps, the ticker and the descent's top padding are tighter and the sticker sits higher. The descent's heading doesn't use a scroll reveal: it starts at the fold, where a reveal would keep it transparent.
- At 1200px and below the hero's right callouts and its sticker stick out less from the x-ray page, so the callouts stay inside the window and the sticker stays off the sample cards. The page keeps its size, because its instruction lines don't wrap.
- At 900px and below the hero drops the x-ray page and its sticker, its buttons and the closing section's buttons stack and fill the width, and the sample cards stack in one column.
- The site links sit at the end of the home page and scroll with it. On public pages they stay pinned below the page.
- The numbered pins on the inspector screenshot and the notes below it are buttons. Choosing one dims the screenshot around the part it describes; choosing it again clears it. A pin's dot is 32px, or 24px at 600px and below, and a transparent `::before` gives it a 44px tap area at every width.
- Screenshots of the inspector live in `public/home/` as lossless WebP files. They are light-mode captures, shown in a bordered frame in both themes, and load lazily with their width and height set.
- All motion is CSS, from the `home-*` utilities in `src/styles/home-motion.css`, so the prerendered page animates before the app loads. Each utility animates only under `prefers-reduced-motion: no-preference`; with reduced motion the element keeps its resting state, such as the x-ray band's fixed position. Scroll reveals use scroll-driven animations and stay visible in browsers without them. The pulse on the screenshot pins and the hero callout dots animates only opacity and transform, so it doesn't repaint each frame: it scales and fades a ring behind the element. `home-pulse-<n>` takes the element's size in spacing steps, as in `size-8`; the ring rests hidden. An element sets `--home-delay` to start later.
- Looping motion follows WCAG 2.2.2: it stops within five seconds or the visitor can pause it. The hero callout dots pulse twice (`--home-pulses: 2`), then rest. The byte ticker, the x-ray band and scan line, and the pulse on the screenshot pins loop until paused. The heading caret blinks twenty times, longer than five seconds, so it pauses too; it hides once it stops, whether it finished or was paused. The pause button sits at the right end of the ticker, over a fade of the ticker text: a 44px round outline button named "Pause animations" with `aria-pressed`, showing a pause icon, or a play icon on a muted fill while paused. `public/theme.js` handles its click, so it works on the prerendered page before the app hydrates. It sets `data-home-motion="paused"` on the root and saves the choice in local storage, and applies a saved choice before the page paints. The button's icon and fill use the `home-paused:` variant, which reads that root attribute. Paused loops freeze where they are (`animation-play-state`), the caret hides and the pulse rings stop at rest. The x-ray band and scan line start 2.294s into their cycle, so a page loaded paused shows them at the same resting position as reduced motion. A looping utility reads `var(--home-play, running)` for its play state, or stops under `home-paused`. With reduced motion nothing loops, so the button and its fade are hidden. Without JavaScript they are hidden too, and the loops stay paused at their start.

## Writing Tailwind classes

- Write classes at the element they style. A list used by a single element goes inline.
- When several elements share a list, extract a small component that renders the element with those classes, even when the list is short. Name it after what it renders (`SectionHeading`, `Note`, `ReferenceButton`), not how it looks (`MutedText`). It passes `className` through `cn()` and spreads the other props, so a call site can add classes. A component used by one module stays in that module; one used across modules goes in a module of its own, such as `src/components/inspector/`.
- A class constant is only for a list that has to go on different kinds of element, such as a class map keyed by severity or a list given to both a `Button` and a `HeaderLink`, or one kept out of a hot render path. Say why in a comment. Don't keep a class constant just to keep a component under react-doctor's size limit: extract a subcomponent instead.
- A single utility, such as `text-muted-foreground`, stays inline even when it repeats.
- A list of up to about 100 characters stays one plain string.
- A longer list uses `cn()` and splits into groups, in this order: positioning, layout, sizing, spacing, typography, appearance, borders and effects, interaction, component states (`hover:`, `focus-visible:`, `data-*`, `aria-*`), responsive, dark mode, animation, overrides (`!` modifiers). Skip the groups an element doesn't use.
- Short neighbouring groups share a string, such as layout and spacing in `'flex items-center gap-2 px-3'`. States, responsive, dark mode and overrides always get their own string.
- Each group is its own `cn()` argument, so formatting keeps the groups apart. Oxfmt sorts the classes inside each string, and `preserveWhitespace` in `.oxfmtrc.json` leaves the spacing inside a string as written.
- Conditional classes go last in the call, as `condition && 'classes'` or an array.
- Font families come from the tokens: `font-sans`, `font-heading` and `font-mono`. Don't set an arbitrary family; add a token to `src/index.css` instead.
- Add a comment to a group only when its reason isn't visible in the classes.
- Write a static style as a utility, not a `style` prop. A `style` prop is for values computed at render time, such as virtualised row offsets, the preview zoom and CSS variables set from props.

```tsx
className={cn(
  'flex h-10.5 w-full items-center',
  'gap-2.5 px-2.25 text-left text-detail text-muted-foreground',
  'rounded-[4px] bg-transparent',
  'hover:bg-accent hover:text-foreground',
  'narrow:h-11',
  selected && 'bg-accent text-accent-foreground'
)}
```

## Rules

- Distinguish original file bytes, decoded data and the rendered preview.
- Keep saturated colour tied to actions, navigation or selection.
- Do not use reference violet as decoration. In the hex view it marks only the selected byte; ranges are amber.
- Do not replace the panes with a dashboard of cards, remove focus indicators or force desktop panes side by side on mobile.
