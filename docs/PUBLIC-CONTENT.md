# Public content and samples

Besides the inspector, the site has an About page, a features page, overview pages, task guides, examples, and privacy, limitations and reader differences pages. They are rendered to static HTML at build time and work without JavaScript.

## Where the content lives

| File                                            | Contents                                                                                                                                                |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/lib/site-content.ts`                       | `SITE_PAGES` (every route with its title and description), page metadata and structured data, and the sample allowlists `SAMPLES` and `EXAMPLE_SAMPLES` |
| `src/lib/site-navigation.ts`                    | `CONTENT_GROUPS` (navigation groups and labels) and the three related pages for each route                                                              |
| `src/content/public-page.tsx`                   | The article shell, `/guide`, the objects, streams and fonts guides, `/privacy` and `/limitations`                                                       |
| `src/content/task-guides.tsx`                   | The attachments, search and suspicious-features guides                                                                                                  |
| `src/content/overview-pages.tsx`                | `/who-its-for` and `/pdf-inspector-vs-viewer`                                                                                                           |
| `src/content/reader-differences-page.tsx`       | `/reader-differences`: when PDFium reads other objects than the inspector. The suspicious-features guide links to it instead of explaining each case    |
| `src/content/features-page.tsx`                 | `/features`, the list of everything the inspector can do. Update it whenever a user-facing feature changes                                              |
| `src/content/examples.tsx`, `more-examples.tsx` | `/examples` and the ten examples                                                                                                                        |
| `src/components/about-page.tsx`                 | The About page                                                                                                                                          |
| `src/components/reading-page.tsx`, `prose.tsx`  | The page layout, section navigation and article typography shared by every page above                                                                   |

The 404 page is `src/content/not-found-page.tsx`. It isn't in `SITE_PAGES`, so it has no canonical URL and stays out of `sitemap.xml`, and it is marked `noindex`. Cloudflare Pages serves it for a missing path at any depth, so its links and assets must start with `/`.

## Adding a page

1. Add the route to `SITE_PAGES`.
2. Give it a label in `CONTENT_GROUPS` and three related pages in `site-navigation.ts`.
3. Render it from `public-page.tsx`. Write the body as plain HTML; use `Lead` for the opening paragraph, `ExamplePreview` for a preview image and `ComparisonTable` for a table.
   A guide has `OpenYourOwnPdf` after its `Lead`. An example gets it from `ExampleActions`. The public page check fails without it.
4. Update the sitemap URL count asserted in `scripts/check-public-pages.mjs`.

`pnpm run build` prerenders every route (`scripts/build-prerender.mjs`) and generates `404.html` and `sitemap.xml`. `/` and `/about` are hydrated by the app, so their first render must not use browser APIs; read browser state in effects. Every other route is static HTML with no app JavaScript. After each build, `check:public-pages` checks the metadata, structured data, navigation and links of every page, and the 404 page.

Guides and examples show a "Reviewed" date and a `dateModified` value. Change them only after checking the content against the current app.

## Samples

`/?sample=<id>` opens a bundled sample. The other public pages ignore the parameter, About included. Only IDs in `SAMPLES` or `EXAMPLE_SAMPLES` are accepted, and local files, notes and passwords never go into a URL. On the workspace URL, the parameter names the last sample opened: it is set as the sample starts loading and stays if the download fails, so a reload tries again. Opening another sample replaces it, and closing the document or opening a local file removes it. These updates replace the current history entry instead of adding one.

Going to a public page while a sample is still opening cancels it, as the Cancel button does. The history entry it was opened from keeps the parameter until the reader returns to it. Returning to the home page with nothing open and no error showing removes the parameter. A local file that is still opening carries on.

The thirteen sample PDFs in `public/samples/` are original fixtures, defined in `scripts/fixtures/pdf-fixtures.mjs` (three starters) and `scripts/fixtures/example-fixtures.mjs` (ten examples). Regenerate them with `node scripts/fixtures/generate-samples.mjs`; `tests/example-fixtures.test.ts` checks that every sample matches its builder byte for byte and that the examples contain the object relationships they rely on. The example font is regenerated with `python3 scripts/fixtures/generate-example-font.py` (fonttools 4.63.0).

Each example has a preview image in `public/examples/`, rendered with Poppler (except `broken-xref.png`, a screenshot of the Issues panel). After changing a fixture, refresh its image:

```sh
pdftoppm -scale-to 900 -singlefile -png public/samples/<name>.pdf public/examples/<name>
```

## Search engines

`robots.txt` allows all crawling. The only third-party script is Cloudflare Web Analytics, which Cloudflare adds when it serves the pages; see [hosting](HOSTING.md#analytics). `public/google12102f9747494f61.html` and `public/BingSiteAuth.xml` verify the site with Google Search Console and Bing Webmaster Tools; keep them in `public/`.
