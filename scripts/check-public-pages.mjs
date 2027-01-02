/** Verify the deployed HTML contract, independently of client rendering. */
import assert from 'node:assert/strict'
import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'

const origin = 'https://pdfinternals.com'
const sitemap = await readFile('dist/sitemap.xml', 'utf8')
const urls = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(([, url]) => { return new URL(url) })

assert.equal(urls.length, 26, 'Publish home, About, features, two overview articles, guide, six tutorials, eleven example pages, privacy, limitations, and reader differences')
const routes = new Set(urls.map(url => { return url.pathname }))

for (const url of urls) {
  assert.equal(url.origin, origin)
  const file = join('dist', url.pathname === '/' ? 'index.html' : `${url.pathname.slice(1)}.html`)
  const html = await readFile(file, 'utf8')

  assert.match(html, /<html lang="en">/)
  assert.equal([...html.matchAll(/<h1\b/g)].length, 1, `${url.pathname}: one readable main heading`)
  assert.match(html, /<main\b/)
  assert.ok(html.includes('<script src="/theme.js"></script>'), 'All pages initialise appearance before rendering')
  assert.ok(html.includes('data-theme-control=""'), 'All pages provide an appearance button')
  assert.doesNotMatch(html, /<div id="root"><\/div>/)
  assert.doesNotMatch(html, /noindex|nosnippet/i)
  assert.equal([...html.matchAll(/<title>/g)].length, 1)
  assert.equal([...html.matchAll(/name="description"/g)].length, 1)
  assert.ok(html.includes(`<link rel="canonical" href="${url.href}"`))
  assert.ok(html.includes(`property="og:url" content="${url.href}"`))
  const schema = JSON.parse(html.match(/<script type="application\/ld\+json" id="site-schema">([\s\S]*?)<\/script>/)?.[1] ?? 'null')

  assert.ok(schema?.['@graph'].some(node => { return node.url === url.href }))
  if (url.pathname !== '/' && url.pathname !== '/about') {
    assert.doesNotMatch(html.replace('<script src="/theme.js"></script>', ''), /<script[^>]*\bsrc=/, 'Static articles must not require inspector JavaScript')
    assert.doesNotMatch(html, /Back to the workspace<\/a>/, 'A page opened directly has no workspace to go back to')
    assert.equal(
      /<a [^>]*href="\/"[^>]*>Open your own PDF<\/a>\. It stays on your device and isn’t uploaded\./.test(html),
      /^\/(?:examples|guides)\//.test(url.pathname),
      `${url.pathname}: examples and guides, and no other pages, offer to open the reader's own PDF`
    )
    assert.match(html, /aria-label="Main navigation"/)
    assert.match(html, /<summary[^>]*>On this site<\/summary>/)
    assert.match(html, /aria-label="Content navigation"/)
    assert.match(html, /aria-current="page"/)
    assert.match(html, /aria-label="Related reading"/)
    const related = html.match(/<aside[^>]*aria-label="Related reading"[\s\S]*?<\/aside>/)?.[0] ?? ''

    assert.equal([...related.matchAll(/<li[\s>]/g)].length, 3, 'Three curated next steps per article')
  }

  for (const [, href] of html.matchAll(/href="(\/[^"#]*)"/g)) {
    const target = new URL(href.replaceAll('&amp;', '&'), origin)

    if (routes.has(target.pathname)) { continue }

    assert.ok((await stat(join('dist', target.pathname))).isFile(), `${url.pathname}: missing local link ${href}`)
  }
}

// Pages serves 404.html for every missing path, at any depth.
const notFound = await readFile('dist/404.html', 'utf8')
const notFoundMain = notFound.match(/<main\b[\s\S]*?<\/main>/)?.[0] ?? ''

assert.match(notFound, /<meta name="robots" content="noindex" \/>/, '404 page must not be indexed')
assert.ok(notFound.includes('<script src="/theme.js"></script>'), '404 page must load the theme script from the root')
assert.match(notFound, /<link\b[^>]*rel="stylesheet"[^>]*href="\/assets\//, '404 page must load the site stylesheet from the root')
assert.match(notFound, /aria-label="Main navigation"/, '404 page must have the site header')
assert.match(notFound, /aria-label="Project"/, '404 page must have the site footer')

// The header and footer link to these too, so look only at the page's own content.
for (const href of ['/', '/guide', '/examples']) {
  assert.ok(notFoundMain.includes(`href="${href}"`), `404 page content must link to ${href}`)
}

for (const [, url] of notFound.matchAll(/\b(?:href|src)="([^"]*)"/g)) {
  assert.match(url, /^(?:\/|https:\/\/)/, `404 page must not use a relative URL: ${url}`)
  const target = new URL(url, origin)

  if (target.origin !== origin || routes.has(target.pathname)) { continue }

  assert.ok((await stat(join('dist', target.pathname))).isFile(), `404 page: missing local link ${url}`)
}

assert.ok(!routes.has('/404') && !routes.has('/404.html'), 'Sitemap must not list the 404 page')

const robots = await readFile('dist/robots.txt', 'utf8')

assert.match(robots, /User-agent: \*\s+Allow: \//)
assert.ok(robots.includes(`Sitemap: ${origin}/sitemap.xml`))
const privacy = await readFile('dist/privacy.html', 'utf8')

assert.ok(privacy.includes('Notes created while inspecting an encrypted PDF remain readable'))
const about = await readFile('dist/about.html', 'utf8')

assert.ok(about.includes('Saved places and notes are kept in this browser'))
assert.doesNotMatch(about, /Documents, bookmarks, and notes\s+stay in memory/)
console.log(`Verified ${urls.length} readable public pages, canonical metadata, structured data, internal links, sitemap, robots policy and the 404 page.`)
