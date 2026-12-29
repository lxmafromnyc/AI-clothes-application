#!/usr/bin/env node
/* =========================================================
   Fynd — a product's preview from its link (assets/product-preview.js,
   api/_sizing/chart.js previewFor and chartFor's `preview`,
   GET /api/size-recommendation?preview=)

   Offline: every page is invented markup served by a stubbed transport;
   the shops are marked permitted for this suite only (page-access.js
   setPolicy). Nothing is real retailer verification.

   What is asserted:
     * Open Graph, twitter:*, <title>, canonical and JSON-LD Product
       (single, array, @graph, several blocks, malformed skipped) read,
       each field in its stated order
     * a brand as a string or an object; og:site_name is the retailer,
       never the brand; a URL alone names no brand unless an explicit
       single-brand host mapping does
     * titles from the path: ids, extensions, query and fragment dropped;
       a neutral fallback when the path names nothing
     * images: https only; data:, javascript: and tracking pixels refused
     * canonical links on another site refused
     * a page not permitted, refused (403, 429) or unreachable: the
       address's preview, nothing else tried
     * the chart lookup's own response carries the preview: one page
       fetch, no second request
     * one metadata request per link per page life; another link's
       answer is never merged into a card

   Usage: node scripts/test-product-preview.js
   ========================================================= */

'use strict';

process.env.AUTH_SECRET = process.env.AUTH_SECRET || 'preview-test-secret-of-sufficient-length';

const assert = require('assert');
const P = require('../assets/product-preview.js');
const charts = require('../api/_sizing/chart');
const pageAccess = require('../api/_sizing/page-access');

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ok    ${name}`);
  } catch (err) {
    failed += 1;
    console.log(`  FAIL  ${name}\n        ${err && err.message ? err.message : err}`);
  }
}

/* ILLUSTRATIVE FIXTURES — invented markup; nothing here is evidence about any shop */
const SHOP = 'https://shop.example.test/products/harbour-fleece-hoodie-123456';
const LD = (data) => `<script type="application/ld+json">${JSON.stringify(data)}</script>`;
const page = (head) => `<!doctype html><html><head>${head}</head><body><p>No size table here.</p></body></html>`;
const POLICY = { 'example.test': { access: 'permitted', termsUrl: 'https://terms.example.test/', reviewedAt: '2026-12-07', reviewedBy: 'test suite (invented review)', includeSubdomains: true, basis: 'this test suite only; stubbed pages; invented terms that cover every subdomain' } };
const NO_ROBOTS = { status: 404, headers: { 'content-type': 'text/plain' }, body: 'not found' };
const fakeFetch = (routes, log) => async (url) => {
  const robots = /\/robots\.txt$/.test(url);
  if (log && !robots) log.push(url);
  const r = routes[url] || (robots ? NO_ROBOTS : null);
  if (!r) throw new Error('unreachable');
  if (r.throws) throw new Error(r.throws);
  const headers = new Map(Object.entries(Object.assign({ 'content-type': 'text/html; charset=utf-8' }, r.headers || {})));
  return { status: r.status || 200, ok: (r.status || 200) < 300, headers: { get: (k) => headers.get(k.toLowerCase()) || null }, text: async () => r.body || '' };
};

(async () => {
  console.log('\nfrom the address alone');

  await test('the example link: title from its path, retailer from Fynd’s store list, no brand, not verified', () => {
    const p = P.fromUrl('https://www.aritzia.com/product/the-super-puff-shorty/84568?utm_source=x#reviews');
    assert.deepStrictEqual(p, {
      title: 'The Super Puff Shorty', brand: null, retailer: 'Aritzia', image: null,
      url: 'https://www.aritzia.com/product/the-super-puff-shorty/84568?utm_source=x#reviews',
      canonicalUrl: null, sourceDomain: 'aritzia.com', previewSource: 'url_slug', sku: null, category: null, verified: false
    });
  });

  await test('numeric ids, codes, file extensions and markets are dropped; a short number in a name stays', () => {
    assert.strictEqual(P.slugTitle('https://www.zara.com/us/en/oversized-hoodie-p00761810.html'), 'Oversized Hoodie');
    assert.strictEqual(P.slugTitle('https://www.nike.com/t/club-fleece-pullover-hoodie/FN3859-010'), 'Club Fleece Pullover Hoodie');
    assert.strictEqual(P.slugTitle('https://www.levi.com/US/en_US/clothing/men/jeans/501-original-fit-mens-jeans/p/005010000'), '501 Original Fit Mens Jeans');
    assert.strictEqual(P.slugTitle('https://shop.example.test/products/12345678'), null);
  });

  await test('a path that names nothing: a neutral fallback, never an invented name', () => {
    assert.strictEqual(P.fromUrl('https://www.aritzia.com/').title, 'Product from aritzia.com');
    assert.strictEqual(P.fromUrl('https://shop.example.test/p/998877').title, 'Product from shop.example.test');
    assert.strictEqual(P.fromUrl('https://shop.example.test/p/998877').retailer, 'shop.example.test', 'an unlisted shop: its host');
  });

  await test('an endpoint or page-kind path is never a name (Gap’s browse/product.do read as “Product Do”, found on a real Gap link): the shop and the link kept, a neutral fallback', () => {
    for (const url of ['https://www.gap.com/browse/product.do?pid=821270242&vid=REGULAR',
      'https://www.gap.com/browse/product.do?pid=821270242&vid=REGULAR&searchText=men%27s%20oversized%20black%20hoodie']) {
      const p = P.fromUrl(url);
      assert.deepStrictEqual([p.title, p.retailer, p.sourceDomain, p.url, p.previewSource, p.verified], ['Product from gap.com', 'Gap', 'gap.com', url, 'url_slug', false], url);
    }
    /* generic words alone, ids, numeric product numbers: nothing to name */
    for (const [url, site] of [['https://www2.hm.com/en_us/productpage.1232566001.html', 'hm.com'], ['https://shop.example.test/product/84736251', 'shop.example.test'],
      ['https://shop.example.test/item.view?id=1', 'shop.example.test'], ['https://shop.example.test/product-detail/99887766', 'shop.example.test'],
      ['https://shop.example.test/p/123456789?utm_source=google&gclid=abc', 'shop.example.test'], ['https://shop.example.test/catalog/product.jsp?productId=5521', 'shop.example.test'],
      ['https://www.uniqlo.com/us/en/products/E485735-000/00?colorDisplayCode=34', 'uniqlo.com']]) {
      assert.strictEqual(P.slugTitle(url), null, url);
      assert.strictEqual(P.fromUrl(url).title, `Product from ${site}`, url);
    }
    /* a real readable slug still names the product; tracking parameters and fragments never do */
    assert.strictEqual(P.fromUrl('https://shop.example.test/products/heavyweight-oversized-hoodie-black?utm_source=google&utm_medium=cpc&gclid=abc123').title, 'Heavyweight Oversized Hoodie Black');
    assert.strictEqual(P.fromUrl('https://www.asos.com/us/asos-design/asos-design-oversized-hoodie-in-black/prd/203915678#colourWayId-203915679').title, 'Asos Design Oversized Hoodie In Black');
    assert.strictEqual(P.fromUrl('https://www.nordstrom.com/s/oversized-fleece-hoodie/7654321?origin=category').title, 'Oversized Fleece Hoodie');
    assert.strictEqual(P.fromUrl('https://shop.example.test/products/browse-hoodie').title, 'Browse Hoodie', 'a generic word beside a real one stays');
  });

  await test('not an http(s) product address: no preview', () => {
    ['javascript:alert(1)', 'data:text/html,x', 'ftp://shop.example.test/a', 'https://user:pw@shop.example.test/a', 'not a link', '', null].forEach((u) => assert.strictEqual(P.fromUrl(u), null, String(u)));
  });

  await test('a brand from the address only through an explicit single-brand host mapping', () => {
    assert.strictEqual(P.fromUrl('https://www.nike.com/t/club-hoodie/FN3859-010').brand, null, 'the page’s own module has no host → brand map');
    assert.strictEqual(P.fromUrl('https://www.nike.com/t/club-hoodie/FN3859-010', { brandFor: (h) => (h === 'www.nike.com' ? 'Nike' : null) }).brand, 'Nike');
    /* the server's mapping (schema.js OFFICIAL_HOSTS): a retailer on Fynd's store list is not one of them */
    return charts.previewFor('https://www.aritzia.com/product/the-super-puff-shorty/84568').then((got) => {
      assert.strictEqual(got.preview.brand, null, 'Aritzia sells it; that doesn’t make Aritzia the product’s brand');
      assert.strictEqual(got.preview.retailer, 'Aritzia');
    });
  });

  console.log('\nfrom a page already read');

  await test('Open Graph and JSON-LD Product: name, brand object, image, sku, category; site name is the retailer only', () => {
    const html = page(`<title>Harbour Hoodie | Example Shop</title>
      <meta property="og:title" content="OG Harbour Hoodie"><meta property="og:site_name" content="Example Shop">
      <meta property="og:image" content="https://cdn.example.test/og.jpg"><link rel="canonical" href="https://shop.example.test/products/harbour">
      ${LD({ '@context': 'https://schema.org', '@type': 'Product', name: 'Harbour Fleece Hoodie', brand: { '@type': 'Brand', name: 'Example Brand' }, image: ['https://cdn.example.test/ld.jpg'], sku: 'HFH-1', category: 'Hoodies' })}`);
    const p = P.fromHtml(html, SHOP);
    assert.deepStrictEqual(p, {
      title: 'Harbour Fleece Hoodie', brand: 'Example Brand', retailer: 'Example Shop', image: 'https://cdn.example.test/ld.jpg', url: SHOP,
      canonicalUrl: 'https://shop.example.test/products/harbour', sourceDomain: 'shop.example.test', previewSource: 'og_jsonld', sku: 'HFH-1', category: 'Hoodies', verified: false
    });
  });

  await test('JSON-LD in an array, in a @graph, across several blocks, a malformed block skipped; a brand as a string', () => {
    const graph = page(`<script type="application/ld+json">{ not json </script>
      ${LD([{ '@type': 'BreadcrumbList' }])}${LD({ '@context': 'https://schema.org', '@graph': [{ '@type': 'WebPage' }, { '@type': ['Product'], name: 'Graph Hoodie', brand: 'String Brand', image: { '@type': 'ImageObject', url: 'https://cdn.example.test/g.jpg' } }] })}`);
    const p = P.fromHtml(graph, SHOP);
    assert.deepStrictEqual([p.title, p.brand, p.image], ['Graph Hoodie', 'String Brand', 'https://cdn.example.test/g.jpg']);
    const arr = P.fromHtml(page(LD([{ '@type': 'Organization', name: 'Shop Inc' }, { '@type': 'Product', name: 'Array Hoodie', brand: [{ name: 'First Brand' }] }])), SHOP);
    assert.deepStrictEqual([arr.title, arr.brand], ['Array Hoodie', 'First Brand']);
  });

  await test('the order: og:title, then twitter:title, then <title>, then the path; product:brand; og:site_name never the brand', () => {
    const og = P.fromHtml(page('<title>T</title><meta name="twitter:title" content="Tw"><meta content="OG first" property="og:title"><meta property="product:brand" content="Meta Brand"><meta property="og:site_name" content="Example Shop">'), SHOP);
    assert.deepStrictEqual([og.title, og.brand, og.retailer], ['OG first', 'Meta Brand', 'Example Shop']);
    assert.strictEqual(P.fromHtml(page('<title>T</title><meta name="twitter:title" content="Tw">'), SHOP).title, 'Tw');
    assert.strictEqual(P.fromHtml(page('<title>Plain &amp; Simple</title>'), SHOP).title, 'Plain & Simple');
    const bare = P.fromHtml(page('<meta property="og:site_name" content="Example Shop">'), SHOP);
    assert.deepStrictEqual([bare.title, bare.brand, bare.retailer], ['Harbour Fleece Hoodie', null, 'Example Shop'], 'site name is no brand');
    const none = P.fromHtml('<html><body>nothing</body></html>', SHOP);
    assert.deepStrictEqual([none.title, none.previewSource], ['Harbour Fleece Hoodie', 'url_slug']);
  });

  await test('images: twitter:image after og:image; data:, javascript:, http and tracking pixels refused; relative made absolute', () => {
    assert.strictEqual(P.fromHtml(page('<meta name="twitter:image" content="https://cdn.example.test/tw.jpg">'), SHOP).image, 'https://cdn.example.test/tw.jpg');
    assert.strictEqual(P.fromHtml(page('<meta property="og:image" content="/img/rel.jpg">'), SHOP).image, 'https://shop.example.test/img/rel.jpg');
    ['data:image/png;base64,AAAA', 'javascript:alert(1)', 'http://cdn.example.test/a.jpg', 'https://www.facebook.com/tr?id=1', 'https://cdn.example.test/pixel.gif',
      'https://cdn.example.test/img.gif?width=1&height=1', 'https://cdn.example.test/spacer.png'].forEach((src) => {
      assert.strictEqual(P.imageUrl(src, SHOP), null, src);
      assert.strictEqual(P.fromHtml(page(`<meta property="og:image" content="${src}">`), SHOP).image, null, src);
    });
    assert.strictEqual(P.fromHtml(page(`${LD({ '@type': 'Product', name: 'X', image: ['data:image/png;base64,AA', 'https://cdn.example.test/ok.jpg'] })}`), SHOP).image, 'https://cdn.example.test/ok.jpg', 'the first valid one');
  });

  await test('canonical: the page’s own site only (www. or not); another domain or a downgrade refused', () => {
    assert.strictEqual(P.canonicalUrl('https://www.shop.example.test/products/x', 'https://shop.example.test/products/x?colour=red'), 'https://www.shop.example.test/products/x');
    assert.strictEqual(P.canonicalUrl('https://evil.example/products/x', SHOP), null);
    assert.strictEqual(P.canonicalUrl('http://shop.example.test/products/x', SHOP), null);
    assert.strictEqual(P.canonicalUrl('javascript:alert(1)', SHOP), null);
  });

  console.log('\nthe server: one guarded fetch, or none');

  await test('production policy: no domain permitted, so nothing is fetched and the address answers', async () => {
    pageAccess.setPolicy({});
    const log = [];
    const got = await charts.previewFor(SHOP, { noCache: true, fetch: fakeFetch({ [SHOP]: { body: page('<meta property="og:title" content="Never read">') } }, log) });
    assert.deepStrictEqual(log, [], 'no request, robots.txt included');
    assert.deepStrictEqual([got.ok, got.preview.title, got.preview.previewSource, got.preview.verified], [true, 'Harbour Fleece Hoodie', 'url_slug', false]);
    pageAccess.setPolicy(null);
  });

  await test('permitted: the page is read once and its metadata answers', async () => {
    pageAccess.setPolicy(POLICY);
    const log = [];
    const got = await charts.previewFor(SHOP, { noCache: true, fetch: fakeFetch({ [SHOP]: { body: page(`<meta property="og:title" content="Read Hoodie"><meta property="og:image" content="https://cdn.example.test/r.jpg">`) } }, log) });
    assert.deepStrictEqual(log, [SHOP]);
    assert.deepStrictEqual([got.preview.title, got.preview.image, got.preview.previewSource, got.preview.verified], ['Read Hoodie', 'https://cdn.example.test/r.jpg', 'og_jsonld', false]);
    pageAccess.setPolicy(null);
  });

  await test('refused (403, 429), an error or unreachable: the address’s preview, and no other request is tried', async () => {
    pageAccess.setPolicy(POLICY);
    for (const r of [{ status: 403 }, { status: 429 }, { status: 500 }, { throws: 'boom' }]) {
      const log = [];
      const got = await charts.previewFor(SHOP, { noCache: true, fetch: fakeFetch({ [SHOP]: r }, log) });
      assert.deepStrictEqual(log, [SHOP], `${JSON.stringify(r)}: the page once, nothing else`);
      assert.deepStrictEqual([got.ok, got.preview.title, got.preview.previewSource], [true, 'Harbour Fleece Hoodie', 'url_slug'], JSON.stringify(r));
    }
    /* robots.txt disallowing the path: the page is never asked for */
    const log = [];
    const got = await charts.previewFor(SHOP, { noCache: true, fetch: fakeFetch({ 'https://shop.example.test/robots.txt': { headers: { 'content-type': 'text/plain' }, body: 'User-agent: *\nDisallow: /products/' }, [SHOP]: { body: page('<title>No</title>') } }, log) });
    assert.deepStrictEqual(log, []);
    assert.strictEqual(got.preview.previewSource, 'url_slug');
    pageAccess.setPolicy(null);
  });

  await test('an address Fynd won’t take answers no preview', async () => {
    for (const u of ['http://localhost/products/x', 'https://10.0.0.1/products/x', 'ftp://shop.example.test/x', '']) {
      const got = await charts.previewFor(u, { noCache: true, fetch: () => { throw new Error('fetched'); } });
      assert.strictEqual(got.ok, false, u);
    }
  });

  await test('the chart lookup carries the preview from the same response: one fetch, and it stays when no chart is found', async () => {
    pageAccess.setPolicy(POLICY);
    const log = [];
    const chart = await charts.chartFor(SHOP, { noCache: true, fetch: fakeFetch({ [SHOP]: { body: page(`${LD({ '@type': 'Product', name: 'Chartless Hoodie', brand: 'Example Brand' })}`) } }, log) });
    assert.deepStrictEqual(log, [SHOP], 'the page once: no second fetch for its metadata');
    assert.strictEqual(chart.status, 'unavailable');
    assert.deepStrictEqual([chart.preview.title, chart.preview.brand, chart.preview.url, chart.preview.verified], ['Chartless Hoodie', 'Example Brand', SHOP, false]);
    const blocked = await charts.chartFor(SHOP, { noCache: true, fetch: fakeFetch({ [SHOP]: { status: 403 } }) });
    assert.deepStrictEqual([blocked.reason, blocked.preview.title, blocked.preview.previewSource], ['refused', 'Harbour Fleece Hoodie', 'url_slug']);
    pageAccess.setPolicy(null);
    const unreviewed = await charts.chartFor('https://www.aritzia.com/product/the-super-puff-shorty/84568', { noCache: true, fetch: () => { throw new Error('fetched'); } });
    assert.deepStrictEqual([unreviewed.reason, unreviewed.preview.title, unreviewed.preview.retailer, unreviewed.preview.brand], ['unreviewed', 'The Super Puff Shorty', 'Aritzia', null]);
    assert.strictEqual(unreviewed.charts.length, 0, 'a preview is never a chart');
  });

  await test('GET ?preview= answers { ok, preview } and refuses what isn’t a product address', async () => {
    const handler = require('../api/size-recommendation');
    const call = async (q) => {
      const res = { statusCode: 200, headers: {}, payload: null, setHeader(n, v) { this.headers[n.toLowerCase()] = v; }, getHeader(n) { return this.headers[n.toLowerCase()]; }, status(c) { this.statusCode = c; return this; }, json(p) { this.payload = p; return this; }, end() { return this; } };
      await handler({ method: 'GET', url: `/api/size-recommendation?${q}`, query: Object.fromEntries(new URLSearchParams(q)), headers: { host: 'fynd.test' }, socket: { remoteAddress: '203.0.113.40' }, on() { return this; } }, res);
      return res;
    };
    const ok = await call(`preview=${encodeURIComponent('https://www.aritzia.com/product/the-super-puff-shorty/84568')}`);
    assert.strictEqual(ok.statusCode, 200);
    assert.deepStrictEqual(Object.keys(ok.payload), ['ok', 'preview']);
    assert.deepStrictEqual([ok.payload.ok, ok.payload.preview.title, ok.payload.preview.verified, 'charts' in ok.payload.preview], [true, 'The Super Puff Shorty', false, false]);
    const bad = await call('preview=javascript%3Aalert(1)');
    assert.deepStrictEqual([bad.statusCode, bad.payload.ok, /fetch|ECONN|stack/i.test(JSON.stringify(bad.payload))], [400, false, false]);
  });

  console.log('\non the page: one request per link, never another link’s answer');

  await test('the same link asks once; a failed request answers null and is not retried', async () => {
    P._reset();
    let calls = 0;
    const fetcher = async (u) => { calls += 1; return { ok: true, data: { preview: { title: 'Server Hoodie', url: u, retailer: 'Example Shop', image: 'javascript:x', previewSource: 'og_jsonld', verified: true } } }; };
    const [a, b] = await Promise.all([P.request(SHOP, fetcher), P.request(SHOP, fetcher)]);
    assert.strictEqual(calls, 1);
    assert.strictEqual(a, b);
    assert.deepStrictEqual([a.title, a.image, a.verified], ['Server Hoodie', null, false], 'held to the shape: no unsafe image, never verified');
    let tries = 0;
    const failing = async () => { tries += 1; throw new Error('network'); };
    assert.strictEqual(await P.request('https://shop.example.test/products/other-hoodie', failing), null);
    assert.strictEqual(await P.request('https://shop.example.test/products/other-hoodie', failing), null);
    assert.strictEqual(tries, 1);
  });

  await test('merge: fills a card only from an answer for its own link', () => {
    const base = P.fromUrl(SHOP);
    const stale = Object.assign(P.fromUrl('https://shop.example.test/products/older-hoodie'), { title: 'Older Hoodie', image: 'https://cdn.example.test/o.jpg' });
    assert.strictEqual(P.merge(base, stale), base, 'another link’s answer changes nothing');
    const next = Object.assign({}, base, { title: 'Enriched', image: 'https://cdn.example.test/e.jpg', previewSource: 'og_jsonld' });
    assert.deepStrictEqual([P.merge(base, next).title, P.merge(base, next).image, P.merge(base, next).verified], ['Enriched', 'https://cdn.example.test/e.jpg', false]);
    assert.strictEqual(P.where({ retailer: 'Aritzia', sourceDomain: 'aritzia.com' }), 'Aritzia · aritzia.com');
    assert.strictEqual(P.where({ retailer: 'shop.example.test', sourceDomain: 'shop.example.test' }), 'shop.example.test');
    assert.strictEqual(P.TRUST, 'From external link · Not verified');
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
