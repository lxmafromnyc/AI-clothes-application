#!/usr/bin/env node
/* =========================================================
   Fynd — the universal "Check Fit with Fynd" button, in Chromium

     node scripts/test-universal-check-fit.js

   Two parts, both in Playwright's headless Chromium:

     detection   clothing-page.js's FyndClothingPage.detect on invented
                 FIXTURE pages answered at invented https addresses (and at
                 Google's, YouTube's and Gmail's, with invented content):
                 which are one clothing product with sizes, and which never
                 are — a home page, a listing, a search, a cart, a checkout,
                 an earbuds page with S/M/L tips, a book, a sofa, a blog
                 post, a hoodie with no sizes, sizes with no product data.
     extension   the extension's own background.js, onpage.js,
                 clothing-page.js and Fit panel, loaded unpacked: a copy that
                 holds https://* from install, standing in for the shopper's
                 yes to Chrome's prompt (headless Chromium can't answer it).
                 Real: the registration, the script in the pages, the
                 shopper's clicks (Playwright's input is the browser's own,
                 trusted), sidePanel.open in the pill's click, the panel's
                 read and its one comparison against Fynd's real handlers on
                 this machine, and Chrome's own permission being taken back
                 and given again (chrome://extensions' API, developerPrivate).
                 Stands in: the "Turn on" prompt's answer (above), and a
                 shopper's "No" (the panel's chrome.permissions.request
                 answered false in the panel's own page, in the manifest-as-
                 shipped copy — never granted there).

   Passing here says nothing about any real shop's pages: every page is
   invented, and no retailer is reached. Nothing leaves this machine.
   ========================================================= */

'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

process.env.AUTH_SECRET = 'universal-check-fit-secret-of-sufficient-length';
delete process.env.ALLOWED_ORIGIN;
delete process.env.RESEND_API_KEY;
delete process.env.POSTMARK_SERVER_TOKEN;
const quiet = !process.env.SHOW_LOGS;
['log', 'warn', 'error'].forEach((level) => { const o = console[level]; console[level] = (...a) => { if (!quiet || (level === 'log' && /^(\s{2}(ok|FAIL)|\n|\d+ passed|Chromium)/.test(String(a[0])))) o(...a); }; });

const REPO = path.join(__dirname, '..');
const CHROME = process.env.CHROME_PATH || '/opt/pw-browsers/chromium-1194/chrome-linux/chrome';
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT_PATH || 'playwright')); } catch (err) { chromium = null; }

const HANDLERS = {
  '/api/fit-profile': require('../api/fit-profile'),
  '/api/size-recommendation': require('../api/size-recommendation')
};

let passed = 0;
const failures = [];
const ONLY = process.env.FYND_TEST_ONLY ? new RegExp(process.env.FYND_TEST_ONLY, 'i') : null;
async function test(name, fn) {
  if (ONLY && !ONLY.test(name)) return;
  try { await fn(); passed += 1; console.log(`  ok    ${name}`); }
  catch (err) { failures.push(name); console.log(`  FAIL  ${name}\n        ${String(err && err.stack || err).split('\n').slice(0, 8).join('\n        ')}`); }
}
const section = (s) => console.log(`\n${s}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms, what) => { const end = Date.now() + (ms || 6000); while (Date.now() < end) { if (await fn()) return; await sleep(150); } throw new Error(`never: ${what}`); };

/* ---------- this machine's Fynd API: every comparison counted where it is received ---------- */
const hits = [];
function serve() {
  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://localhost');
    const handler = HANDLERS[u.pathname];
    if (!handler) { res.writeHead(404); return res.end(); }
    res.status = (code) => { res.statusCode = code; return res; };
    res.json = (payload) => { if (!res.getHeader('Content-Type')) res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(payload)); return res; };
    const raw = req.method === 'POST' ? await new Promise((r) => { let d = ''; req.on('data', (c) => { d += c; }); req.on('end', () => r(d)); }) : '';
    if (raw) { try { req.body = JSON.parse(raw); } catch (err) { req.body = raw; } }
    req.query = Object.fromEntries(u.searchParams);
    if (u.search !== '?metrics=1' && req.method !== 'OPTIONS') hits.push({ method: req.method, path: u.pathname + u.search, origin: req.headers.origin || null });
    try { await handler(req, res); } catch (err) { if (!res.writableEnded) { res.statusCode = 500; res.end('{}'); } }
    if (!res.writableEnded) res.end();
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}
const compares = () => hits.filter((h) => h.method === 'POST' && h.path === '/api/size-recommendation?compare=1&candidate=1');

/* ---------- invented pages at invented addresses ---------- */
const FIXTURE = (rel) => fs.readFileSync(path.join(__dirname, 'fixtures', rel), 'utf8');
const BANNER = '<p class="fixture-banner">FIXTURE — invented for Fynd’s tests. Not a real retailer’s page; no real product or measurement.</p>';
const SHOP = 'https://shop.fynd-fixture.test';
const ld = (o) => `<script type="application/ld+json">${JSON.stringify(Object.assign({ '@context': 'https://schema.org' }, o))}</script>`;
const page = (head, body) => `<!doctype html><html lang="en"><head><meta charset="utf-8">${head}</head><body>${BANNER}${body}</body></html>`;
const variants = (sizes) => sizes.map((size) => ({ '@type': 'Product', size, sku: `FIX-${size}`, offers: { '@type': 'Offer', availability: 'https://schema.org/InStock' } }));
const sizeButtons = (sizes) => `<div role="radiogroup" aria-label="Size" class="pdp-sizes" style="display:inline-flex;gap:6px">${sizes.map((s) => `<button type="button" role="radio" aria-checked="false" style="min-width:44px;min-height:44px">${s}</button>`).join('')}</div>`;
/* the body-size chart page, as a hoodie with sizes: recognised, and its chart never compared */
const BODY_HOODIE = FIXTURE('fit-panel/body-chart.html').replace('<h1>Illustrative Pullover Hoodie</h1>', `<h1>Illustrative Pullover Hoodie</h1><fieldset><legend>Size</legend>${['S', 'M', 'L', 'XL'].map((s) => `<label><input type="radio" name="size"> ${s}</label>`).join('')}</fieldset>`);
const P = {
  hoodie: `${SHOP}/products/heavyweight-hoodie`,
  sweatshirt: `${SHOP}/products/crew-sweatshirt`,
  jacket: `${SHOP}/products/rain-jacket`,
  tee: `${SHOP}/products/organic-tee`,
  fleece: `${SHOP}/products/fleece-crewneck`,
  late: `${SHOP}/products/late-hoodie`,
  spa: `${SHOP}/products/spa-hoodie`,
  bodyOnly: `${SHOP}/products/body-chart-hoodie`,
  sweatpant: `${SHOP}/products/ultra-baggy-sweatpant`,
  pullover: `${SHOP}/products/half-zip-pullover`,
  home: `${SHOP}/`,
  locale: `${SHOP}/us/en/`,
  category: `${SHOP}/collections/hoodies`,
  edit: `${SHOP}/edit/winter-hoodies`,
  search: `${SHOP}/search?q=hoodie`,
  cart: `${SHOP}/cart`,
  checkout: `${SHOP}/checkout/shipping`,
  earbuds: `${SHOP}/products/wireless-earbuds`,
  book: `${SHOP}/products/the-hoodie-handbook`,
  sofa: `${SHOP}/products/linen-sofa`,
  noSizes: `${SHOP}/products/mystery-hoodie`,
  noData: `${SHOP}/p/sweatshirt-no-data`,
  two: `${SHOP}/products/hoodie-and-tee`,
  blog: 'https://blog.fynd-fixture.test/posts/s-m-or-l',
  google: 'https://www.google.com/search?q=heavyweight+hoodie',
  youtube: 'https://www.youtube.com/watch?v=hoodie-review',
  gmail: 'https://mail.google.com/mail/u/0/#inbox'
};
const HOODIE_PAGE = FIXTURE('extension-panel/variants-hoodie.html');
const PAGES = {
  [P.hoodie]: HOODIE_PAGE,
  [P.sweatshirt]: page(`<title>Crew Sweatshirt</title>${ld({ '@type': 'Product', name: 'Illustrative Crew Sweatshirt', category: 'Apparel & Accessories > Clothing > Sweatshirts' })}`,
    `<main style="max-width:420px;margin:40px"><h1>Illustrative Crew Sweatshirt</h1><p>Size</p>${sizeButtons(['XS', 'S', 'M', 'L', 'XL'])}<p><button type="button" id="add">Add to bag</button></p></main>`),
  [P.jacket]: page(`<title>Rain Jacket</title>${ld({ '@type': 'ProductGroup', name: 'Illustrative Rain Jacket', hasVariant: variants(['S', 'M', 'L', 'XL']) })}`, '<h1>Illustrative Rain Jacket</h1><p>Sizes are chosen in the next step.</p>'),
  [P.tee]: page('<title>Organic Tee</title>', '<div itemscope itemtype="https://schema.org/Product"><h1 itemprop="name">Illustrative Organic Cotton T-Shirt</h1><label for="size-select">Size</label><select id="size-select" name="size"><option>Select a size</option><option>XS</option><option>S</option><option>M</option><option>L</option><option>XL</option></select></div>'),
  [P.fleece]: page('<title>Fleece Crewneck</title><meta property="og:type" content="product"><meta property="og:title" content="Illustrative Fleece Crewneck Sweatshirt">', `<h1>Illustrative Fleece Crewneck Sweatshirt</h1><div><span>Size</span><ul>${['S', 'M', 'L', 'XL', 'XXL'].map((s) => `<li><button type="button">${s}</button></li>`).join('')}</ul></div>`),
  [P.late]: page(`<title>Late Hoodie</title>${ld({ '@type': 'Product', name: 'Illustrative Zip Hoodie' })}`,
    `<h1>Illustrative Zip Hoodie</h1><div id="picker"></div><script>setTimeout(() => { document.getElementById('picker').innerHTML = '<fieldset><legend>Size</legend>' + ['S','M','L','XL'].map((s) => '<label><input type="radio" name="s"> ' + s + '</label>').join('') + '</fieldset>'; }, 1200);</script>`),
  [P.spa]: HOODIE_PAGE.replace('</body>', `<script>
    /* FIXTURE: a shop that moves between pages without loading one — the page's own pushState and redraw */
    const views = {
      sweatshirt: ['/products/crew-sweatshirt-spa', ${JSON.stringify(JSON.stringify({ '@context': 'https://schema.org', '@type': 'Product', name: 'Illustrative Crew Sweatshirt', category: 'Sweatshirts' }))}, '<h1>Illustrative Crew Sweatshirt</h1><fieldset><legend>Size</legend><label><input type="radio" name="s"> S</label><label><input type="radio" name="s"> M</label><label><input type="radio" name="s"> L</label></fieldset>'],
      hoodie: ['/products/spa-hoodie', document.querySelector('script[type="application/ld+json"]').textContent, document.body.innerHTML],
      home: ['/', ${JSON.stringify(JSON.stringify({ '@context': 'https://schema.org', '@type': 'WebSite', name: 'Illustrative Outfitters' }))}, '<h1>Illustrative Outfitters</h1><p>New in: hoodies and sweatshirts.</p>'],
      search: ['/search?q=hoodie', ${JSON.stringify(JSON.stringify({ '@context': 'https://schema.org', '@type': 'SearchResultsPage' }))}, '<h1>Results for hoodie</h1><ul><li>Hoodie</li><li>Hoodie</li></ul>'],
      earbuds: ['/products/wireless-earbuds-spa', ${JSON.stringify(JSON.stringify({ '@context': 'https://schema.org', '@type': 'Product', name: 'Illustrative Wireless Earbuds' }))}, '<h1>Illustrative Wireless Earbuds</h1><fieldset><legend>Size</legend><label><input type="radio" name="t"> S</label><label><input type="radio" name="t"> M</label><label><input type="radio" name="t"> L</label></fieldset>']
    };
    window.fixtureGo = (name, how) => {
      const [url, data, body] = views[name];
      history[how === 'replace' ? 'replaceState' : 'pushState']({}, '', url);
      document.querySelector('script[type="application/ld+json"]').textContent = data;
      const keep = [...document.body.querySelectorAll('script')];
      document.body.innerHTML = body;
      keep.forEach((s) => document.body.append(s));
    };
  </script></body>`),
  [P.bodyOnly]: BODY_HOODIE,
  [P.home]: page(`<title>Illustrative Outfitters</title>${ld({ '@type': 'WebSite', name: 'Illustrative Outfitters' })}`, '<h1>Hoodies and sweatshirts</h1><p>Size S, M or L — free returns.</p>'),
  [P.locale]: page(`<title>Illustrative Outfitters US</title>${ld({ '@type': 'Product', name: 'Illustrative Heavyweight Hoodie', hasVariant: variants(['S', 'M', 'L']) })}`, `<h1>Featured: Heavyweight Hoodie</h1>${sizeButtons(['S', 'M', 'L'])}`),
  [P.category]: page(`<title>Hoodies</title>${ld({ '@type': 'ItemList', itemListElement: [1, 2, 3].map((i) => ({ '@type': 'ListItem', position: i, item: { '@type': 'Product', name: `Hoodie ${i}` } })) })}`, `<h1>Hoodies</h1>${sizeButtons(['S', 'M', 'L', 'XL'])}`),
  [P.edit]: page(`<title>Winter hoodies</title>${ld({ '@type': 'ItemList', itemListElement: [1, 2, 3].map((i) => ({ '@type': 'ListItem', position: i, item: { '@type': 'Product', name: `Hoodie ${i}` } })) })}`, `<h1>Winter hoodies</h1>${sizeButtons(['S', 'M', 'L', 'XL'])}`),
  [P.search]: page(`<title>Search</title>${ld({ '@type': 'Product', name: 'Illustrative Heavyweight Hoodie', hasVariant: variants(['S', 'M', 'L']) })}`, `<h1>Hoodie</h1>${sizeButtons(['S', 'M', 'L'])}`),
  [P.cart]: page(`<title>Bag</title>${ld({ '@type': 'Product', name: 'Illustrative Heavyweight Hoodie', hasVariant: variants(['S', 'M', 'L']) })}`, `<h1>Your bag: Heavyweight Hoodie</h1>${sizeButtons(['S', 'M', 'L'])}`),
  [P.checkout]: page(`<title>Checkout</title>${ld({ '@type': 'Product', name: 'Illustrative Heavyweight Hoodie', hasVariant: variants(['S', 'M', 'L']) })}`, `<h1>Checkout: Heavyweight Hoodie</h1>${sizeButtons(['S', 'M', 'L'])}`),
  [P.earbuds]: page(`<title>Earbuds</title>${ld({ '@type': 'Product', name: 'Illustrative Wireless Earbuds', category: 'Electronics > Audio' })}`, `<h1>Illustrative Wireless Earbuds</h1><p>Ear tip size</p>${sizeButtons(['S', 'M', 'L'])}`),
  [P.book]: page(`<title>The Hoodie Handbook</title>${ld({ '@type': ['Product', 'Book'], name: 'The Hoodie Handbook', category: 'Books' })}`, '<h1>The Hoodie Handbook</h1><p>Hardcover · 240 pages</p>'),
  [P.sofa]: page(`<title>Linen Sofa</title>${ld({ '@type': 'Product', name: 'Illustrative Linen Sofa', category: 'Furniture' })}`, '<h1>Illustrative Linen Sofa</h1><label for="sz">Size</label><select id="sz" name="size"><option>Small</option><option>Medium</option><option>Large</option></select>'),
  [P.noSizes]: page(`<title>Mystery Hoodie</title>${ld({ '@type': 'Product', name: 'Illustrative Mystery Hoodie' })}`, '<h1>Illustrative Mystery Hoodie</h1><p>One colour.</p>'),
  [P.noData]: page('<title>Sweatshirt</title>', `<h1>Illustrative Sweatshirt</h1><p>Size</p>${sizeButtons(['S', 'M', 'L', 'XL'])}`),
  [P.two]: page(`<title>Hoodie and tee</title>${ld({ '@type': 'Product', name: 'Illustrative Hoodie' })}${ld({ '@type': 'Product', name: 'Illustrative Tee' })}`, `<h1>Illustrative Hoodie</h1>${sizeButtons(['S', 'M', 'L'])}`),
  /* a bottom by its name, in the singular as some shops name it: recognised as a clothing product (its category),
     and never one Fynd compares */
  [P.sweatpant]: page(`<title>Sweatpant</title>${ld({ '@type': 'ProductGroup', name: 'Illustrative Essential Ultra Baggy Open Hem Sweatpant', brand: { '@type': 'Brand', name: 'Illustrative Outfitters' }, category: 'Apparel & Accessories > Clothing > Pants', image: `${SHOP}/images/ultra-baggy-sweatpant.jpg`, hasVariant: variants(['XS', 'S', 'M', 'L', 'XL', 'XXL']) })}`,
    `<main><h1>Illustrative Essential Ultra Baggy Open Hem Sweatpant</h1><p>Size</p>${sizeButtons(['XS', 'S', 'M', 'L', 'XL', 'XXL'])}</main>`),
  /* a name that says no kind: the shopper is still asked what it is */
  [P.pullover]: page(`<title>Half-Zip Pullover</title>${ld({ '@type': 'ProductGroup', name: 'Illustrative Half-Zip Pullover', category: 'Apparel & Accessories > Clothing', hasVariant: variants(['S', 'M', 'L', 'XL']) })}`,
    `<main><h1>Illustrative Half-Zip Pullover</h1><p>Size</p>${sizeButtons(['S', 'M', 'L', 'XL'])}</main>`),
  [P.blog]: page('<title>S, M or L?</title>', '<article><h1>How a hoodie should fit</h1><h2>Size</h2><ul><li>S</li><li>M</li><li>L</li><li>XL</li></ul></article>')
};
/* Google's, YouTube's and Gmail's addresses answered with a hoodie product page: the address alone rules them out */
[P.google, P.youtube, P.gmail].forEach((u) => { PAGES[u] = HOODIE_PAGE; });
const keyOf = (u) => { const x = new URL(u); return `${x.origin}${x.pathname}${x.search}`; };
const BY_KEY = Object.fromEntries(Object.entries(PAGES).map(([u, body]) => [keyOf(u), body]));
async function answerPages(context, api) {
  await context.route((u) => /^https?:/.test(String(u)) && !String(u).startsWith(api), (route) => {
    const u = route.request().url();
    const body = BY_KEY[keyOf(u)] || BY_KEY[keyOf(u.split('?')[0])];
    return body ? route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body }) : route.fulfill({ status: 404, contentType: 'text/html', body: '<!doctype html><title>404</title>' });
  });
}

/* ---------- the extension: a copy talking to this machine's API ---------- */
function copy(api, allowedAll) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fynd-universal-'));
  fs.cpSync(path.join(REPO, 'extension'), dir, { recursive: true });
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  /* this machine's Fynd; and, for "allowed" only, every https site from install (the optional permission, given) */
  manifest.host_permissions = ['http://127.0.0.1/*', 'http://localhost/*'].concat(allowedAll ? ['https://*/*'] : []);
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  fs.writeFileSync(path.join(dir, 'config.js'), `const FYND_SITE = '${api}';\nconst FYND_API = FYND_SITE;\nconst FYND_API_TIMEOUT_MS = 2000;\n`);
  return dir;
}
async function launch(dir, viewport, profile) {
  const debug = 9200 + Math.floor(Math.random() * 700);
  const context = await chromium.launchPersistentContext(profile || '', { executablePath: CHROME, headless: true, viewport: viewport || { width: 1280, height: 860 }, args: [`--disable-extensions-except=${dir}`, `--load-extension=${dir}`, `--remote-debugging-port=${debug}`] });
  const sw = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  return { context, sw, id: new URL(sw.url()).host, debug };
}
/* the side panel, once Chrome has opened it: Playwright sees it only through a new CDP connection */
async function sidePanel(debug, id) {
  for (let i = 0; i < 40; i++) {
    const targets = await (await fetch(`http://127.0.0.1:${debug}/json/list`)).json();
    if (targets.some((t) => t.url.startsWith(`chrome-extension://${id}/sidepanel.html`))) {
      const cdp = await chromium.connectOverCDP(`http://127.0.0.1:${debug}`);
      const p = cdp.contexts()[0].pages().find((x) => x.url().startsWith(`chrome-extension://${id}/sidepanel.html`));
      if (p) return { panel: p, cdp };
    }
    await sleep(250);
  }
  return null;
}
/* Settings & Store Access, opened as the shopper opens it — a real click on its summary, only when it is closed */
const openSettings = async (pg) => { if (!(await pg.evaluate(() => document.getElementById('settings').open))) await pg.click('#settings-summary'); };
const pills = (pg) => pg.evaluate(() => document.querySelectorAll('#fynd-check-fit').length);
const HOODIE_KEPT = { favorite: 'perfect', anchor: { brand: 'Owned Brand', size: 'L', construction: 'set-in', measurements: { unit: 'cm', chestWidth: 58, bodyLength: 68, shoulderWidth: 50, sleeveLength: 62 }, alternates: [{ dimension: 'sleeveLength', value: 84 }] } };

(async () => {
  if (!chromium || !fs.existsSync(CHROME)) { console.log('Chromium could not launch here — skipping universal Check Fit tests.'); return; }
  const server = await serve();
  const API = `http://localhost:${server.address().port}`;
  const DETECT = fs.readFileSync(path.join(REPO, 'extension', 'clothing-page.js'), 'utf8');

  /* ======================================= detection ======================================= */
  section('detection: clothing-page.js on invented pages (no extension)');
  let plain;
  try { plain = await chromium.launch({ executablePath: CHROME, headless: true }); } catch (err) { console.log(`Chromium could not launch here — skipping universal Check Fit tests. (${err.message})`); server.close(); return; }
  console.log(`\nChromium ${plain.version()}`);
  const pctx = await plain.newContext({ viewport: { width: 1280, height: 860 } });
  await answerPages(pctx, API);
  const detect = async (u) => {
    const pg = await pctx.newPage();
    await pg.goto(u, { waitUntil: 'load' });
    await pg.addScriptTag({ content: DETECT });
    const got = await pg.evaluate(() => { const d = FyndClothingPage.detect(document, location); return { product: d.product, reason: d.reason, anchor: d.anchor ? (d.anchor.getAttribute('aria-label') || d.anchor.tagName.toLowerCase()) : null }; });
    await pg.close();
    return got;
  };

  await test('one clothing product with sizes, five ways: JSON-LD ProductGroup with a Size fieldset; a JSON-LD Product with an apparel category and a Size radiogroup; a ProductGroup whose variants are its sizes (no selector shown); microdata with a Size select; og:type product with a “Size” label over its buttons', async () => {
    assert.deepStrictEqual(await detect(P.hoodie), { product: true, reason: null, anchor: 'fieldset' });
    assert.deepStrictEqual(await detect(P.sweatshirt), { product: true, reason: null, anchor: 'Size' });
    assert.deepStrictEqual(await detect(P.jacket), { product: true, reason: null, anchor: null });
    assert.deepStrictEqual(await detect(P.tee), { product: true, reason: null, anchor: 'select' });
    const fleece = await detect(P.fleece);
    assert.deepStrictEqual([fleece.product, fleece.anchor], [true, 'ul']);
  });

  await test('never one product by the address: a home page (and a locale home), a search, a cart, a checkout — even holding a hoodie’s product data and sizes; and Google, YouTube and Gmail, even showing a hoodie page', async () => {
    for (const [u, why] of [[P.home, 'home page'], [P.locale, 'home page'], [P.search, 'cart, search or account page'], [P.cart, 'cart, search or account page'], [P.checkout, 'cart, search or account page'], [P.google, 'not a shop'], [P.youtube, 'not a shop'], [P.gmail, 'not a shop']]) {
      assert.deepStrictEqual(await detect(u), { product: false, reason: why, anchor: null }, u);
    }
  });

  await test('never a clothing product by the page: a collection’s address, a listing (ItemList) at any address, two products, product data naming no clothing (earbuds with S/M/L tips, a book called The Hoodie Handbook, a sofa in Small/Medium/Large), a hoodie with no sizes anywhere, sizes with no product data, a blog post listing S, M, L', async () => {
    const cases = [[P.category, 'a listing page'], [P.edit, 'a listing of products'], [P.two, 'a listing of products'], [P.earbuds, 'not clothing'], [P.sofa, 'not clothing'], [P.book, 'no clothing sizes'], [P.noSizes, 'no clothing sizes'], [P.noData, 'no product data'], [P.blog, 'no product data']];
    for (const [u, why] of cases) assert.deepStrictEqual(await detect(u), { product: false, reason: why, anchor: null }, u);
  });

  await test('the page’s own sizes arriving late: no before the size options are drawn, yes after', async () => {
    const pg = await pctx.newPage();
    await pg.goto(P.late);
    await pg.addScriptTag({ content: DETECT });
    assert.strictEqual(await pg.evaluate(() => FyndClothingPage.detect(document, location).product), false);
    await pg.waitForSelector('fieldset');
    assert.strictEqual(await pg.evaluate(() => FyndClothingPage.detect(document, location).product), true);
    await pg.close();
  });
  await plain.close();

  /* ======================================= the extension ======================================= */
  section('the manifest as shipped: every https site optional, never granted here');
  let off;
  try { off = await launch(copy(API, false)); } catch (err) { console.log(`Chromium could not launch here — skipping universal Check Fit tests. (${err.message})`); server.close(); return; }
  await answerPages(off.context, API);

  await test('nothing asked for, nothing registered, no button on a clothing product page; the panel shows the opt-in with Chrome’s warning said plainly, and asks Chrome nothing until pressed', async () => {
    assert.strictEqual(await off.sw.evaluate(() => chrome.permissions.contains({ origins: ['https://*/*'] })), false);
    assert.deepStrictEqual(await off.sw.evaluate(() => chrome.scripting.getRegisteredContentScripts().then((s) => s.map((x) => x.id))), []);
    const shop = await off.context.newPage();
    await shop.goto(P.hoodie);
    await sleep(2000);
    assert.strictEqual(await pills(shop), 0);
    const panel = await off.context.newPage();
    await panel.goto(`chrome-extension://${off.id}/sidepanel.html`);
    await panel.waitForFunction(() => document.getElementById('autoshow-state').dataset.state !== 'checking', null, { timeout: 5000 });
    assert.strictEqual(await panel.textContent('#autoshow-title'), 'Auto-show Check Fit on clothing sites');
    assert.strictEqual(await panel.textContent('#autoshow-text'), 'Show a Check Fit button automatically when you’re viewing clothing product pages. This requires permission to inspect pages across HTTPS websites.');
    assert.match(await panel.textContent('#autoshow-warning'), /^Chrome will warn that Fynd can read and change your data on all websites\. That is what this permission allows, on every HTTPS site — Chrome doesn’t limit it to clothing sites\./);
    assert.deepStrictEqual([await panel.textContent('#autoshow-state'), await panel.textContent('#autoshow-toggle')], ['Auto-show Check Fit: Off', 'Turn on']);
    /* atop the first screen, before "Read this page" */
    /* in Settings & Store Access, which opens by itself on this first run because auto-show is off */
    assert.deepStrictEqual(await panel.evaluate(() => [document.getElementById('settings').contains(document.getElementById('autoshow')), document.getElementById('settings').open]), [true, true]);
    await panel.close(); await shop.close();
  });

  await test('Turn on, and the shopper says No (a stand-in answer: headless Chromium can’t show Chrome’s prompt): Chrome asked exactly once, inside the click’s own user activation; nothing registered; the toolbar’s and UNIQLO’s own buttons untouched', async () => {
    const panel = await off.context.newPage();
    await panel.goto(`chrome-extension://${off.id}/sidepanel.html`);
    await panel.waitForFunction(() => document.getElementById('autoshow-state').dataset.state !== 'checking', null, { timeout: 5000 });
    await panel.evaluate(() => {
      window.fyndAsks = [];
      chrome.permissions.request = (p) => { window.fyndAsks.push({ origins: p.origins, active: navigator.userActivation.isActive }); return Promise.resolve(false); };
    });
    assert.deepStrictEqual(await panel.evaluate(() => window.fyndAsks), [], 'nothing asked before the press');
    /* not the first run any more: the drawer stays shut until the shopper opens it */
    assert.strictEqual(await panel.evaluate(() => document.getElementById('settings').open), false);
    await openSettings(panel);
    await panel.click('#autoshow-toggle');
    await panel.waitForFunction(() => document.getElementById('autoshow-status').textContent !== '', null, { timeout: 5000 });
    assert.deepStrictEqual(await panel.evaluate(() => window.fyndAsks), [{ origins: ['https://*/*'], active: true }]);
    assert.strictEqual(await panel.textContent('#autoshow-status'), 'Not turned on: Chrome’s permission wasn’t given. Fynd’s toolbar button still works on any page.');
    assert.deepStrictEqual(await off.sw.evaluate(() => chrome.scripting.getRegisteredContentScripts().then((s) => s.map((x) => x.id))), []);
    /* UNIQLO's own permission never asked for, and the toolbar's press unaffected (no permission touched) */
    assert.strictEqual(await off.sw.evaluate(() => chrome.permissions.contains({ origins: ['https://www.uniqlo.com/*'] })), false);
    assert.ok(await panel.$('#pagebutton-toggle'), 'the UNIQLO control is still there');
    await panel.close();
  });
  await off.context.close();

  section('allowed (a copy holding every https site from install, standing in for the shopper’s yes)');
  /* a profile of its own, kept on disk: the browser is closed and started again on it below */
  const onDir = copy(API, true);
  const onProfile = fs.mkdtempSync(path.join(os.tmpdir(), 'fynd-universal-profile-'));
  let on = await launch(onDir, null, onProfile);
  await answerPages(on.context, API);
  const registered = () => on.sw.evaluate(() => chrome.scripting.getRegisteredContentScripts().then((s) => s.map((x) => ({ id: x.id, matches: x.matches, excludeMatches: (x.excludeMatches || []).slice().sort(), js: x.js, allFrames: x.allFrames, runAt: x.runAt, persistAcrossSessions: x.persistAcrossSessions }))));
  const universalRegistered = async () => (await registered()).filter((x) => x.id === 'fynd-onpage-universal');
  let ext = await on.context.newPage();
  await ext.goto('chrome://extensions');
  const dev = (fn, args) => ext.evaluate(({ fn, args }) => new Promise((res) => chrome.developerPrivate[fn](...args, () => res(chrome.runtime.lastError ? `error: ${chrome.runtime.lastError.message}` : 'ok'))), { fn, args });
  let shop;
  let settings;

  await test('the permission alone (held from install) turns nothing on: no universal registration, no button on a clothing product page', async () => {
    await sleep(600);
    assert.strictEqual(await on.sw.evaluate(() => chrome.permissions.contains({ origins: ['https://*/*'] })), true);
    assert.deepStrictEqual(await universalRegistered(), []);
    shop = await on.context.newPage();
    await shop.goto(P.hoodie);
    await sleep(2000);
    assert.strictEqual(await pills(shop), 0);
  });

  await test('Turn on, Chrome already holding the permission: nothing asked again; the script registered once for every https site but UNIQLO’s and the never-shops, top frame, document_idle, kept across sessions — and the product page already open shows one button without a reload', async () => {
    settings = await on.context.newPage();
    await settings.goto(`chrome-extension://${on.id}/sidepanel.html`);
    await settings.waitForFunction(() => document.getElementById('autoshow-state').dataset.state === 'granted', null, { timeout: 5000 });
    assert.strictEqual(await settings.textContent('#autoshow-state'), 'Auto-show Check Fit: Off — Chrome’s permission is given, the button isn’t turned on');
    await settings.evaluate(() => { window.fyndAsks = 0; const r = chrome.permissions.request; chrome.permissions.request = (...a) => { window.fyndAsks += 1; return r.apply(chrome.permissions, a); }; });
    await openSettings(settings);
    await settings.click('#autoshow-toggle');
    await settings.waitForFunction(() => document.getElementById('autoshow-state').dataset.state === 'on', null, { timeout: 6000 });
    assert.strictEqual(await settings.evaluate(() => window.fyndAsks), 0, 'not asked again');
    assert.deepStrictEqual(await universalRegistered(), [{ id: 'fynd-onpage-universal', matches: ['https://*/*'], excludeMatches: ['https://www.uniqlo.com/*', 'https://*.google.com/*', 'https://*.youtube.com/*', 'https://*.youtu.be/*', 'https://*.gmail.com/*'].sort(), js: ['retailers.js', 'clothing-page.js', 'onpage.js'], allFrames: false, runAt: 'document_idle', persistAcrossSessions: true }]);
    assert.deepStrictEqual([await settings.textContent('#autoshow-toggle'), await settings.textContent('#autoshow-status')], ['Turn off', 'On. Open a clothing product page to see “Check Fit with Fynd”. The page open now shows it if it is one.']);
    await shop.bringToFront();
    await until(async () => (await pills(shop)) === 1, 6000, 'the open page shows the button');
    /* on again: never a second registration, never a second button */
    await settings.bringToFront();
    await settings.evaluate(() => chrome.runtime.sendMessage({ type: 'fynd:autoshow', on: true }));
    await sleep(600);
    assert.deepStrictEqual([(await universalRegistered()).length, await pills(shop)], [1, 1]);
  });

  await test('the button: in its own closed shadow root (the page sees none), above the page, keyboard-reachable by Tab; beside the size options when there is clear room, in the corner otherwise (a full-width fieldset, a phone-width window)', async () => {
    const info = await shop.evaluate(() => { const h = document.getElementById('fynd-check-fit'); return { shadow: h.shadowRoot, place: h.dataset.place, z: getComputedStyle(h).zIndex }; });
    assert.deepStrictEqual(info, { shadow: null, place: 'corner', z: '2147483646' }, 'closed: the page sees no shadow root');
    const sweat = await on.context.newPage();
    await sweat.goto(P.sweatshirt);
    await until(async () => (await pills(sweat)) === 1, 6000, 'a button on the sweatshirt page');
    await until(async () => (await sweat.evaluate(() => document.getElementById('fynd-check-fit').dataset.place)) === 'beside', 4000, 'beside the size options');
    const [pill, group] = await sweat.evaluate(() => [document.getElementById('fynd-check-fit'), document.querySelector('[aria-label="Size"]')].map((n) => { const r = n.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }; }));
    assert.ok(pill.left >= group.right && pill.left - group.right < 30 && pill.top < group.bottom && pill.bottom > group.top, `beside: ${JSON.stringify({ pill, group })}`);
    /* what it covers: nothing of the page's own controls */
    const under = await sweat.evaluate(() => { const h = document.getElementById('fynd-check-fit'); const r = h.getBoundingClientRect(); h.style.visibility = 'hidden'; const el = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); h.style.visibility = ''; return el && el.closest('button, a, input, select, label') ? 'a control' : 'clear'; });
    assert.strictEqual(under, 'clear');
    /* keyboard: Tab reaches it; its focus ring is drawn */
    await sweat.evaluate(() => document.getElementById('add').focus());
    let reached = false;
    for (let i = 0; i < 10 && !reached; i++) { await sweat.keyboard.press('Tab'); reached = await sweat.evaluate(() => document.activeElement && document.activeElement.id === 'fynd-check-fit'); }
    assert.ok(reached, 'Tab reaches the button');
    await sweat.setViewportSize({ width: 375, height: 800 });
    await until(async () => (await sweat.evaluate(() => document.getElementById('fynd-check-fit').dataset.place)) === 'corner', 4000, 'the corner on a narrow window');
    await sweat.close();
  });

  await test('no button where the page is no clothing product: home, locale home, category listing, search, cart, checkout, earbuds, a book, a sofa, a hoodie without sizes, sizes without product data, two products, a blog post, Google, YouTube, Gmail', async () => {
    const pages = await Promise.all([P.home, P.locale, P.category, P.edit, P.search, P.cart, P.checkout, P.earbuds, P.book, P.sofa, P.noSizes, P.noData, P.two, P.blog, P.google, P.youtube, P.gmail].map(async (u) => { const pg = await on.context.newPage(); await pg.goto(u); return [u, pg]; }));
    await sleep(3600);
    for (const [u, pg] of pages) { assert.strictEqual(await pills(pg), 0, u); await pg.close(); }
  });

  await test('sizes drawn late by the page: the button comes once they are there', async () => {
    const pg = await on.context.newPage();
    await pg.goto(P.late);
    assert.strictEqual(await pills(pg), 0);
    await until(async () => (await pills(pg)) === 1, 6000, 'the button after the sizes arrive');
    await pg.close();
  });

  await test('a shop moving between pages without loading one (its own pushState / replaceState / Back): product → another product → home → product → search → a non-clothing product → Back — the button follows, never two, and twenty moves leave at most one', async () => {
    const pg = await on.context.newPage();
    await pg.goto(P.spa);
    await until(async () => (await pills(pg)) === 1, 6000, 'on the first product');
    const go = async (name, want, how) => { await pg.evaluate(([n, h]) => window.fixtureGo(n, h), [name, how]); await until(async () => (await pills(pg)) === want, 6000, `${name}: ${want}`); };
    await go('sweatshirt', 1);
    await go('home', 0);
    await go('hoodie', 1);
    await go('search', 0);
    await go('earbuds', 0);
    await go('hoodie', 1, 'replace');
    for (let i = 0; i < 20; i++) await pg.evaluate((n) => window.fixtureGo(n), ['sweatshirt', 'hoodie', 'home'][i % 3]);
    await pg.evaluate(() => window.fixtureGo('hoodie'));
    await sleep(3500);
    assert.strictEqual(await pills(pg), 1, 'one, after twenty moves');
    await pg.close();
  });

  let side = null;
  await test('ONE CLICK — the pill, another tab in front: the Fit panel opens for the pill’s own tab, the press is that tab’s with the page’s key (never its address), and the panel reads that product and compares it once — size L, with no second click', async () => {
    await on.sw.evaluate((g) => chrome.storage.local.set({ fyndGuestGarments: { v: 2, items: [{ id: 'g-universal', type: 'hoodies', garment: g }] } }), HOODIE_KEPT);
    await settings.close();
    const mine = await on.sw.evaluate((u) => chrome.tabs.query({}).then((ts) => ts.find((t) => t.url === u)), shop.url());
    const front = await on.context.newPage();
    await front.goto('about:blank');
    await front.bringToFront();
    const start = compares().length;
    /* the page's own controls: the pill's click reaches none of them */
    await shop.evaluate(() => { window.fyndPageClicks = 0; document.addEventListener('click', () => { window.fyndPageClicks += 1; }); });
    const chosen = await shop.evaluate(() => [...document.querySelectorAll('input[name="s"]')].map((i) => i.checked));
    await shop.click('#fynd-check-fit');
    side = await sidePanel(on.debug, on.id);
    assert.ok(side, 'the side panel opened');
    const kept = await on.sw.evaluate(() => chrome.storage.session.get('fyndPressed').then((x) => x.fyndPressed));
    assert.deepStrictEqual([Object.keys(kept).sort(), kept.tabId, kept.windowId, kept.code, /^[0-9a-f]{8}$/.test(kept.page)], [['at', 'code', 'id', 'page', 'tabId', 'windowId'], mine.id, mine.windowId, null, true]);
    assert.ok(!JSON.stringify(kept).includes('fynd-fixture'), 'no address kept');
    const mark = await on.sw.evaluate(() => chrome.storage.session.get('fyndPagePress').then((x) => x.fyndPagePress));
    assert.strictEqual(mark.scope, 'universal');
    await side.panel.waitForFunction(() => document.body.dataset.view === 'results', null, { timeout: 15000 });
    assert.strictEqual(await side.panel.inputValue('#p-name'), 'Illustrative Heavyweight Hoodie', 'the pill’s product, not the tab in front');
    assert.strictEqual(await side.panel.textContent('#result-size'), 'L');
    assert.match(await side.panel.textContent('#result-with'), /Fynd compared it automatically when you clicked Fynd/);
    await sleep(1500);
    assert.strictEqual(compares().length - start, 1, 'one click, one comparison');
    assert.strictEqual(compares().slice(-1)[0].origin, `chrome-extension://${on.id}`);
    assert.deepStrictEqual([await shop.evaluate(() => window.fyndPageClicks), await shop.evaluate(() => [...document.querySelectorAll('input[name="s"]')].map((i) => i.checked))], [0, chosen], 'the shop’s page untouched');
    /* the auto-show card, beside a result: at the panel's foot, never above the result */
    /* auto-show on: Settings & Store Access collapsed, at the panel's foot, never above the result */
    assert.deepStrictEqual(await side.panel.evaluate(() => [document.getElementById('settings').open, document.querySelector('main').lastElementChild.id]), [false, 'settings']);
    await front.close();
  });

  await test('a second click: one more comparison, never two', async () => {
    assert.ok(side, 'the panel from the first click');
    const start = compares().length;
    await side.panel.evaluate(() => { document.getElementById('result-size').textContent = '(the last click’s result)'; });
    await shop.click('#fynd-check-fit');
    await side.panel.waitForFunction(() => document.body.dataset.view === 'results' && document.getElementById('result-size').textContent === 'L', null, { timeout: 15000 });
    await sleep(1500);
    assert.strictEqual(compares().length - start, 1);
  });

  await test('a recognised hoodie whose page gives body sizes only: the pill opens the panel, which says the chart measures the body — and nothing is compared', async () => {
    assert.ok(side, 'the panel from the first click');
    const start = compares().length;
    await shop.goto(P.bodyOnly);
    await until(async () => (await pills(shop)) === 1, 6000, 'a button on the body-chart hoodie');
    await shop.click('#fynd-check-fit');
    await side.panel.waitForFunction(() => document.body.dataset.view === 'measure', null, { timeout: 15000 });
    assert.match(await side.panel.textContent('#measure-text'), /measures the body each size is for, not the garment, so Fynd can’t compare it with your garment/);
    await sleep(1500);
    assert.strictEqual(compares().length - start, 0, 'a body chart is never compared');
    await shop.goto(P.hoodie);
    await until(async () => (await pills(shop)) === 1, 6000, 'back on the hoodie');
  });

  /* ---------- a press of the pill is the shopper's choice of this product: no second "This is the product" ---------- */
  /* every view the panel passes through from now on, as its body says it */
  const watchViews = () => side.panel.evaluate(() => {
    window.fyndViews = [];
    if (!window.fyndViewWatch) window.fyndViewWatch = new MutationObserver(() => window.fyndViews.push(document.body.dataset.view));
    window.fyndViewWatch.disconnect();
    window.fyndViewWatch.observe(document.body, { attributes: true, attributeFilter: ['data-view'] });
  });
  const viewsSeen = () => side.panel.evaluate(() => window.fyndViews.slice());
  const mainWords = () => side.panel.evaluate(() => document.querySelector('main').innerText);

  await test('a press of the pill on a hoodie: straight on from reading to the result — never the product step, never “This is the product”', async () => {
    assert.ok(side, 'the panel from the first click');
    await watchViews();
    await shop.click('#fynd-check-fit');
    await side.panel.waitForFunction(() => document.body.dataset.view === 'results', null, { timeout: 15000 });
    const seen = await viewsSeen();
    assert.ok(seen.includes('reading') && !seen.includes('product'), JSON.stringify(seen));
    assert.strictEqual(await side.panel.isVisible('#confirm-product'), false);
  });

  await test('a press of the pill on “Essential Ultra Baggy Open Hem Sweatpant”: bottoms by its name — at once the one card “Bottoms aren’t supported yet”, with the product’s own brand, name and sizes; no “Choose kind…”, no kind menu, no “This is the product”, no chart to look for or type in, no garment or Compare — nothing compared', async () => {
    assert.ok(side, 'the panel from the first click');
    const start = compares().length;
    await shop.goto(P.sweatpant);
    await until(async () => (await pills(shop)) === 1, 6000, 'a button on the sweatpant');
    await watchViews();
    await shop.click('#fynd-check-fit');
    await side.panel.waitForFunction(() => document.body.dataset.view === 'unsupported', null, { timeout: 15000 });
    assert.ok(!(await viewsSeen()).includes('product'), 'never the product step');
    assert.deepStrictEqual(await side.panel.evaluate(() => ['p-unsupported-title', 'p-unsupported-text', 'p-kind-tag', 'p-title', 'p-brand-badge'].map((id) => document.getElementById(id).textContent)),
      ['Bottoms aren’t supported yet', 'Fynd currently compares T-shirts, hoodies, and sweatshirts.', 'Bottoms · Unsupported', 'Illustrative Essential Ultra Baggy Open Hem Sweatpant', 'Illustrative Outfitters']);
    assert.deepStrictEqual(await side.panel.evaluate(() => [...document.querySelectorAll('#p-sizes li')].map((n) => n.textContent)), ['XS', 'S', 'M', 'L', 'XL', 'XXL']);
    const shown = await side.panel.evaluate(() => ['p-unsupported', 'p-kind-tag', 'p-type', 'p-type-pill', 'confirm-product', 'v-measure', 'manual-entry', 'v-baseline', 'v-reference', 'compare'].map((id) => Boolean(document.getElementById(id).getClientRects().length)));
    assert.deepStrictEqual(shown, [true, true, false, false, false, false, false, false, false, false]);
    assert.ok(!/Choose kind|This is the product|Enter measurements manually/.test(await mainWords()), await mainWords());
    /* a photo the page names that can't be loaded: the plain tile */
    await side.panel.waitForFunction(() => document.getElementById('p-thumb').dataset.photo === 'none', null, { timeout: 8000 });
    assert.strictEqual(await side.panel.isVisible('#p-image'), false);
    await sleep(1200);
    assert.strictEqual(compares().length - start, 0, 'nothing compared');
  });

  await test('a press of the pill on a rain jacket: outerwear by its name — at once “Outerwear isn’t supported yet”, the same one card, no kind menu or product step, nothing compared', async () => {
    const start = compares().length;
    await shop.goto(P.jacket);
    await until(async () => (await pills(shop)) === 1, 6000, 'a button on the jacket');
    await watchViews();
    await shop.click('#fynd-check-fit');
    await side.panel.waitForFunction(() => document.body.dataset.view === 'unsupported' && document.getElementById('p-title').textContent === 'Illustrative Rain Jacket', null, { timeout: 15000 });
    assert.ok(!(await viewsSeen()).includes('product'), 'never the product step');
    assert.deepStrictEqual(await side.panel.evaluate(() => ['p-unsupported-title', 'p-unsupported-text', 'p-kind-tag'].map((id) => document.getElementById(id).textContent)),
      ['Outerwear isn’t supported yet', 'Fynd currently compares T-shirts, hoodies, and sweatshirts.', 'Outerwear · Unsupported']);
    assert.deepStrictEqual(await side.panel.evaluate(() => ['p-type-pill', 'confirm-product', 'v-measure', 'compare'].map((id) => Boolean(document.getElementById(id).getClientRects().length))), [false, false, false, false]);
    assert.ok(!/Choose kind|This is the product/.test(await mainWords()));
    await sleep(1200);
    assert.strictEqual(compares().length - start, 0);
  });

  await test('a press of the pill on a product whose name says no kind (“Half-Zip Pullover”): the press alone can’t say what it is — the shopper is still asked, “Choose kind…” and “This is the product” kept; nothing compared', async () => {
    const start = compares().length;
    await shop.goto(P.pullover);
    await until(async () => (await pills(shop)) === 1, 6000, 'a button on the pullover');
    await shop.click('#fynd-check-fit');
    await side.panel.waitForFunction(() => document.body.dataset.view === 'product' && document.getElementById('p-title').textContent === 'Illustrative Half-Zip Pullover', null, { timeout: 15000 });
    assert.deepStrictEqual([await side.panel.isVisible('#p-type'), await side.panel.inputValue('#p-type'), await side.panel.isVisible('#confirm-product'), await side.panel.isVisible('#p-unsupported')], [true, '', true, false]);
    await sleep(1200);
    assert.strictEqual(compares().length - start, 0);
    await shop.goto(P.hoodie);
    await until(async () => (await pills(shop)) === 1, 6000, 'back on the hoodie');
  });

  await test('the browser closed and started again (Chromium clears the registration as it reloads the unpacked extension): the kept choice registers it again, once — and a clothing product page shows one button', async () => {
    if (side) { await side.cdp.close().catch(() => {}); side = null; }
    await on.context.close();
    on = await launch(onDir, null, onProfile);
    await answerPages(on.context, API);
    await until(async () => (await universalRegistered()).length === 1, 8000, 'registered again after the restart');
    assert.strictEqual(await on.sw.evaluate(() => chrome.storage.local.get('fyndAutoShow').then((x) => x.fyndAutoShow)), true, 'the choice kept');
    await sleep(800);
    assert.strictEqual((await universalRegistered()).length, 1, 'never twice');
    shop = await on.context.newPage();
    await shop.goto(P.hoodie);
    await until(async () => (await pills(shop)) === 1, 6000, 'one button after the restart');
    await ext.close().catch(() => {});
    ext = await on.context.newPage();
    await ext.goto('chrome://extensions');
    /* the panel again, for the tests below: opened by the pill's own click */
    await shop.click('#fynd-check-fit');
    side = await sidePanel(on.debug, on.id);
    assert.ok(side, 'the side panel opened after the restart');
    await side.panel.waitForFunction(() => document.body.dataset.view === 'results', null, { timeout: 15000 });
  });

  await test('taken back on chrome://extensions (Chrome’s own permission change, not mocked): the button goes from the open page without a reload, the script is unregistered, the panel says Off — and the permission given again there turns nothing back on', async () => {
    const box = await shop.locator('#fynd-check-fit').boundingBox();
    const start = compares().length;
    assert.strictEqual(await dev('updateExtensionConfiguration', [{ extensionId: on.id, hostAccess: 'ON_SPECIFIC_SITES' }]), 'ok');
    for (const host of ['http://127.0.0.1/*', 'http://localhost/*']) assert.strictEqual(await dev('addHostPermission', [on.id, host]), 'ok');
    assert.strictEqual(await on.sw.evaluate(() => chrome.permissions.contains({ origins: ['https://*/*'] })), false);
    await until(async () => (await pills(shop)) === 0, 6000, 'the button gone');
    await until(async () => (await universalRegistered()).length === 0, 6000, 'unregistered');
    await until(async () => (await side.panel.textContent('#autoshow-state')) === 'Auto-show Check Fit: Off', 6000, 'the panel says Off');
    /* a click where the button was: nothing */
    await shop.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await sleep(1200);
    assert.strictEqual(compares().length - start, 0);
    /* given back on chrome://extensions alone: still off until Turn on */
    assert.strictEqual(await dev('updateExtensionConfiguration', [{ extensionId: on.id, hostAccess: 'ON_ALL_SITES' }]), 'ok');
    await until(() => on.sw.evaluate(() => chrome.permissions.contains({ origins: ['https://*/*'] })), 6000, 'granted again');
    await sleep(1200);
    assert.deepStrictEqual([(await universalRegistered()).length, await pills(shop)], [0, 0], 'waits for Turn on');
  });

  await test('Turn off in the panel: the script unregistered and the button gone from the open page; the toolbar’s own press still opens the panel for a page as ever', async () => {
    assert.ok(side, 'the panel');
    await side.panel.evaluate(() => chrome.runtime.sendMessage({ type: 'fynd:autoshow', on: true }));
    await until(async () => (await pills(shop)) === 1, 6000, 'on again');
    await side.panel.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await side.panel.waitForFunction(() => document.getElementById('autoshow-toggle').textContent === 'Turn off', null, { timeout: 5000 });
    await openSettings(side.panel);
    await side.panel.click('#autoshow-toggle');
    await until(async () => (await universalRegistered()).length === 0, 6000, 'unregistered');
    await until(async () => (await pills(shop)) === 0, 6000, 'the button gone');
    assert.strictEqual(await side.panel.textContent('#autoshow-toggle'), 'Turn on');
    assert.match(await side.panel.textContent('#autoshow-status'), /^Turned off\./);
    /* turned off on purpose: the next time the panel opens, Settings stays collapsed */
    await side.panel.reload();
    await side.panel.waitForFunction(() => document.getElementById('autoshow-state').dataset.state !== 'checking', null, { timeout: 5000 });
    await sleep(500);
    assert.strictEqual(await side.panel.evaluate(() => document.getElementById('settings').open), false, 'never forced open after turning it off');
  });

  if (side) await side.cdp.close().catch(() => {});
  await on.context.close();
  server.close();
  console.log(`\n${passed} passed, ${failures.length} failed`);
  process.exit(failures.length ? 1 : 0);
})();
