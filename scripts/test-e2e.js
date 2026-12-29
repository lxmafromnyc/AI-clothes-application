#!/usr/bin/env node
/* =========================================================
   Fynd — end-to-end authentication test

   A real browser, driving the real pages, against the real serverless
   handlers over real HTTP. Nothing about Fynd is mocked here: the
   sign-up form posts to api/auth.js, the session is a real cookie the
   browser stores and re-sends, /api/account is the real endpoint, and
   the verification link is followed by actually navigating to it.

   Two things outside Fynd are stood in for, because they are not ours
   to run:

     Google      the authorize page is intercepted and answered with the
                 redirect Google would send. Everything after that — the
                 code exchange, the RS256 signature check against a JWKS,
                 the audience, issuer, expiry and nonce checks — is the
                 real code running against a real signature.

     the mailbox the email provider's HTTP API is answered locally, and
                 the message it was asked to send is kept so the test can
                 follow the link out of it, the way a person opens their
                 inbox and clicks.

   Usage: node scripts/test-e2e.js
   Needs Chromium; skips with a clear message if it is not present.
   ========================================================= */

'use strict';

/* OpenWeb Ninja counts as configured only on a subscription marked
   active; these tests stand it in, so they mark it so */
process.env.OPENWEBNINJA_SUBSCRIPTION = 'active';

const http = require('http');
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const crypto = require('crypto');

const REPO = path.join(__dirname, '..');
const PORT = 8901;
const ORIGIN = `http://127.0.0.1:${PORT}`;
/* The pages alone, on an origin of their own — the way GitHub Pages
   serves them apart from the functions on Vercel. Same host, another
   port: a different origin, so CORS and its preflight apply in full, but
   the same site, so the cookie still travels. See the cross-origin test
   for what that does and does not prove. */
const PAGE_PORT = 8902;
const PAGE_ORIGIN = `http://127.0.0.1:${PAGE_PORT}`;
const CHROME = process.env.CHROME_PATH || '/opt/pw-browsers/chromium-1194/chrome-linux/chrome';

let chromium;
try {
  chromium = require(process.env.PLAYWRIGHT_PATH || '/opt/node22/lib/node_modules/playwright').chromium;
} catch (err) {
  console.log('Playwright is not available here — skipping end-to-end tests.');
  process.exit(0);
}

/* ---------------------------------------------------------
   Configuration
   --------------------------------------------------------- */

process.env.AUTH_SECRET = 'end-to-end-secret-of-sufficient-length';
/* Find Fit's UNIQLO list: the products Fynd holds, plus a FIXTURE
   snapshot in the shape scripts/fetch-uniqlo-catalog.js writes — every
   code from E900001 and every "FIXTURE" name is invented */
process.env.FYND_UNIQLO_CATALOG = path.join(__dirname, 'fixtures/uniqlo-catalog-fixture.json');
process.env.ALLOWED_ORIGIN = `${ORIGIN},${PAGE_ORIGIN}`;
process.env.STRIPE_SECRET_KEY = 'sk_test_e2e';
process.env.STRIPE_WEBHOOK_SECRET = 'whsec_e2e';
process.env.STRIPE_PRICE_PRO = 'price_pro_e2e';
process.env.STRIPE_PRICE_MAX = 'price_max_e2e';
process.env.OPENWEBNINJA_API_KEY = 'e2e-product-source';

process.env.GOOGLE_CLIENT_ID = 'fynd-e2e.apps.googleusercontent.com';
process.env.GOOGLE_CLIENT_SECRET = 'e2e-google-secret';
/* Google's authorize page is served by this test's own server (see
   /__google/authorize below), so the browser follows a real redirect
   chain rather than an intercepted one. Everything after it — the code
   exchange and the signature check — is the real code. */
process.env.GOOGLE_AUTH_URL = `http://127.0.0.1:${PORT}/__google/authorize`;
process.env.GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.e2e/token';
process.env.GOOGLE_JWKS_URL = 'https://www.googleapis.e2e/oauth2/v3/certs';
process.env.GOOGLE_ISSUER = 'https://accounts.google.e2e';

process.env.RESEND_API_KEY = 're_e2e_key';
process.env.EMAIL_FROM = 'Fynd <hello@fynd.e2e>';

const store = require('../api/_store');
const users = require('../api/_users');
const auth = require('../api/_auth');
const fitProfiles = require('../api/_fit-profile');

/* ---------------------------------------------------------
   Google and the mailbox, answered in-process
   --------------------------------------------------------- */

const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const JWK = Object.assign(publicKey.export({ format: 'jwk' }), { kid: 'e2e-key', alg: 'RS256', use: 'sig' });

const inbox = [];
const pendingCodes = new Map();   /* code -> the nonce it was minted for */

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64')
  .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

function idTokenFor(nonce, claims) {
  const body = Object.assign({
    iss: process.env.GOOGLE_ISSUER,
    aud: process.env.GOOGLE_CLIENT_ID,
    azp: process.env.GOOGLE_CLIENT_ID,
    sub: '2200000000001',
    email: 'grace@gmail.e2e',
    email_verified: true,
    name: 'Grace Hopper',
    nonce,
    exp: Math.floor(Date.now() / 1000) + 3600,
    iat: Math.floor(Date.now() / 1000)
  }, claims || {});
  const header = b64({ alg: 'RS256', kid: 'e2e-key', typ: 'JWT' });
  const payload = b64(body);
  const signature = crypto.sign('RSA-SHA256', Buffer.from(`${header}.${payload}`), privateKey);
  return `${header}.${payload}.${signature.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`;
}

let googleClaims = {};

/* Every outbound call to a product source or an AI provider, so a test
   can say none was made. */
const PROVIDER = /openwebninja|openai\.com|serper\.dev|serpapi\.com|generativelanguage\.googleapis\.com|api\.etsy\.com/i;
const providerCalls = [];

const realFetch = global.fetch;
global.fetch = async (url, options) => {
  const href = String(url);
  if (PROVIDER.test(href)) providerCalls.push(href);
  /* the product source answers a real search, in-process, with nothing
     found — the search still happened, so it is still counted */
  if (href.startsWith('https://api.openwebninja.com/')) {
    return { ok: true, status: 200, json: async () => ({ status: 'OK', data: { products: [] } }), text: async () => '' };
  }
  const body = (options && options.body) || '';
  const reply = (payload, ok) => ({ ok: ok !== false, status: ok === false ? 400 : 200, json: async () => payload });

  if (href.startsWith(process.env.GOOGLE_JWKS_URL)) return reply({ keys: [JWK] });

  if (href.startsWith(process.env.GOOGLE_TOKEN_URL)) {
    const params = new URLSearchParams(body);
    const nonce = pendingCodes.get(params.get('code'));
    if (!nonce) return reply({ error: 'invalid_grant' }, false);
    return reply({ access_token: 'e2e-access', token_type: 'Bearer', id_token: idTokenFor(nonce, googleClaims) });
  }

  if (href.startsWith('https://api.resend.com/')) {
    inbox.push(JSON.parse(body));
    return reply({ id: `email_${inbox.length}` });
  }

  if (href.startsWith('https://api.stripe.com/')) {
    if (href.endsWith('/v1/customers')) return reply({ id: `cus_${crypto.randomBytes(5).toString('hex')}` });
    if (href.endsWith('/v1/checkout/sessions')) return reply({ id: 'cs_e2e', url: `${ORIGIN}/pricing.html?checkout=success` });
    if (href.endsWith('/v1/billing_portal/sessions')) return reply({ id: 'bps_e2e', url: `${ORIGIN}/account.html?portal=1` });
    return reply({ error: { message: 'not stubbed' } }, false);
  }

  if (realFetch) return realFetch(url, options);
  throw new Error(`unexpected request to ${href}`);
};

/* Product pages read for their sizing charts (api/_sizing/chart.js),
   answered in-process: invented pages in the shapes shops publish, a
   site that refuses automated readers, and nothing else — every other
   address is unreachable, so no test can reach a real shop. */
const charts = require('../api/_sizing/chart');
const transportAsked = [];
const SHOP_FILLER = '<p>' + 'An illustrative product page, invented for these tests, with enough words to read as a page. '.repeat(6) + '</p>';
const shopPage = (title, inner, head) => `<!doctype html><html><head><title>${title}</title><meta property="og:site_name" content="Illustrative Shop">${head || ''}</head><body>${SHOP_FILLER}${inner}</body></html>`;
const SHOP_PAGES = {
  'https://shop.example.test/products/garment-tee': shopPage('Illustrative Garment Tee | Illustrative Shop',
    '<h2>Garment measurements, laid flat (cm)</h2><table><tr><th>Size</th><th>Chest width</th><th>Body length</th></tr><tr><td>S</td><td>51</td><td>70</td></tr><tr><td>M</td><td>54</td><td>72</td></tr></table>',
    `<script type="application/ld+json">${JSON.stringify({ '@type': 'Product', name: 'Illustrative Garment Tee', brand: { name: 'Illustrative Brand' } })}</script>`),
  'https://shop.example.test/products/guide-tee': shopPage('Illustrative Guide Tee', '<a href="/pages/size-guide">Size guide</a>'),
  'https://shop.example.test/pages/size-guide': shopPage('Size guide | Illustrative Shop', '<h1>Tops size guide</h1><p>Body measurements in inches.</p><table><tr><th>Size</th><th>Chest</th></tr><tr><td>S</td><td>34-36</td></tr><tr><td>M</td><td>38-40</td></tr></table>'),
  'https://shop.example.test/products/script-tee': '<!doctype html><html><head><title>Shop</title></head><body><div id="root"></div></body></html>',
  'https://shop.example.test/products/labels-tee': shopPage('Illustrative Labels Tee', '<p>Choose a size.</p>',
    `<script type="application/ld+json">${JSON.stringify({ '@type': 'ProductGroup', name: 'Illustrative Labels Tee', hasVariant: ['S', 'M', 'L'].map((size) => ({ size })) })}</script>`),
  /* FIXTURE: a listed product with no record whose own page has both
     tabs' tables, the garment's laid out after the body's; and a product
     whose record holds only the body chart, its page the garment's.
     Every value invented. */
  'https://www.uniqlo.com/us/en/products/E900002-000/00': shopPage('FIXTURE Men’s Sweat Hoodie 02 | UNIQLO US',
    '<h3>Body Size</h3><p>The dimensions shown below are body size measurements that correspond with a product’s size. Inches</p><table><tr><th>Size</th><th>Chest</th></tr><tr><td>S</td><td>34 - 37</td></tr><tr><td>M</td><td>37 - 40</td></tr></table>'
    + '<h3>Product Size</h3><p>The dimensions shown below are the actual measurements of the product. Inches</p><table><tr><th>Size</th><th>Length (back)</th><th>Shoulder width (seam to seam)</th><th>Chest</th><th>Sleeve Length (center back)</th></tr><tr><td>S</td><td>26</td><td>21</td><td>23</td><td>33</td></tr><tr><td>M</td><td>27</td><td>22</td><td>24</td><td>34</td></tr></table>'),
  'https://www.nike.com/t/club-mens-fleece-crew-RU1Il4yl/FN3886-010': shopPage('FIXTURE Club Fleece Crew page',
    '<h3>Product measurements</h3><p>Garment measurements, laid flat, in inches.</p><table><tr><th>Size</th><th>Chest width</th><th>Body length</th><th>Sleeve length (center back)</th></tr><tr><td>S</td><td>20</td><td>26</td><td>33</td></tr><tr><td>M</td><td>21.5</td><td>27</td><td></td></tr></table>'),
  /* the shape of the first real failure: the page loads, names the
     product, its fit and fabric, and carries no chart at all */
  'https://shop.example.test/products/details-shorts': shopPage('Illustrative Sweat Shorts', '<p>Pick a size.</p>',
    `<script type="application/ld+json">${JSON.stringify({ '@type': 'Product', name: 'Illustrative Sweat Shorts', brand: { name: 'Illustrative Brand' }, material: '100% Cotton', additionalProperty: [{ '@type': 'PropertyValue', name: 'Fit', value: 'Relaxed' }] })}</script>`)
};
/* What Find Fit draws from a page it may read: these stubbed shops are
   marked permitted for this suite only (api/_sizing/page-access.js). As
   deployed, no domain is; scripts/test-page-access.js and
   scripts/test-provider-unavailable.js hold that. None has a robots.txt. */
require('../api/_sizing/page-access').setPolicy(Object.fromEntries(['example.test', 'uniqlo.com', 'nike.com', 'zara.com', 'carhartt.com', 'hm.com']
  .map((d) => [d, { access: 'permitted', termsUrl: 'https://terms.example.test/', reviewedAt: '2026-12-07', reviewedBy: 'test suite (invented review)', includeSubdomains: true, basis: 'this test suite only; stubbed pages, never fetched; invented terms that cover every subdomain' }])));
charts.setTransport(async (url) => {
  if (/\/robots\.txt$/.test(url)) return { status: 404, ok: false, headers: { get: () => null }, text: async () => '' };
  transportAsked.push(url);
  const html = (u) => ({ status: 200, ok: true, headers: { get: (k) => (k.toLowerCase() === 'content-type' ? 'text/html' : null) }, text: async () => u });
  if (url.startsWith('https://www.zara.com/')) return { status: 403, ok: false, headers: { get: () => null }, text: async () => 'Access denied' };
  /* a shop that never starts answering: the request is given up */
  if (url.startsWith('https://silent.example.test/')) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
  /* as the deployed site sees uniqlo.com: these product pages never answer */
  if (/^https:\/\/www\.uniqlo\.com\/us\/en\/products\/(E471808|E900001)-000\//.test(url)) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
  if (SHOP_PAGES[url]) return html(SHOP_PAGES[url]);
  throw new Error('unreachable');
});

/* ---------------------------------------------------------
   The server: real handlers, real HTTP
   --------------------------------------------------------- */

/* the UNIQLO pair, marked checked in memory for a test of the comparison on their real numbers */
const { UQ_PAIR } = require('./fixtures/as-checked');
/* UNIQLO and Zara don't say how their sleeves are attached; these tests' approved copies state set-in
   as TEST FIXTURE data (fixtures/as-checked.js), and the shoppers' garments say set-in too */
const asChecked = (ids, fn) => require('./fixtures/as-checked').asChecked(ids, fn, { construction: 'set-in' });
const Schema = require('../assets/fit-profile-schema.js');
const HANDLERS = {
  '/api/auth': require('../api/auth'),
  '/api/account': require('../api/account'),
  '/api/verify-email': require('../api/verify-email'),
  '/api/google-start': require('../api/google-start'),
  '/api/google-callback': require('../api/google-callback'),
  '/api/checkout': require('../api/checkout'),
  '/api/portal': require('../api/portal'),
  '/api/fit-profile': require('../api/fit-profile'),
  '/api/size-recommendation': require('../api/size-recommendation'),
  /* the search and the AI reader, so a search made in a test is a real,
     metered one — and so a page that should never make one is caught */
  '/api/search': require('../api/search'),
  '/api/interpret': require('../api/interpret')
};

/* Vercel's handlers answer with res.status().json(); a bare Node
   response has neither, so they are added here. This is the only
   adaptation between the test server and production. */
function adapt(res) {
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (payload) => {
    if (!res.getHeader('Content-Type')) res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(payload));
    return res;
  };
  return res;
}

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };

/* every API endpoint the browser reached, in order */
const apiHits = [];

/* every request a handler answered, with what CORS looks at, so the
   cross-origin test can show its requests really came from elsewhere */
const apiRequests = [];

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, ORIGIN);

  /* Standing in for Google's authorize page: it does what Google does —
     reads the request, and redirects the browser back to the registered
     redirect_uri with a code and the state it was given. */
  if (url.pathname === '/__google/authorize') {
    const code = `e2e-code-${crypto.randomBytes(6).toString('hex')}`;
    pendingCodes.set(code, url.searchParams.get('nonce'));
    const back = new URL(url.searchParams.get('redirect_uri'));
    back.searchParams.set('code', code);
    back.searchParams.set('state', url.searchParams.get('state'));
    res.statusCode = 302;
    res.setHeader('Location', back.toString());
    return res.end();
  }

  /* Find Fit's brand menu and product list are counted apart from
     sizing-chart lookups, so a count of lookups means lookups */
  const browsing = url.pathname === '/api/size-recommendation' && (url.searchParams.has('brands') || (url.searchParams.has('brand') && !url.searchParams.has('item')));
  /* checking an item before comparing reads nothing; counted apart too */
  const checking = url.pathname === '/api/size-recommendation' && url.searchParams.get('check') === '1';
  const anchoring = url.pathname === '/api/size-recommendation' && url.searchParams.has('anchors');
  /* an item entered by hand, compared */
  const byHand = url.pathname === '/api/size-recommendation' && url.searchParams.get('candidate') === '1';
  /* the anonymous product counters (api/_metrics.js), named apart from every lookup and comparison */
  const counting = url.pathname === '/api/size-recommendation' && url.searchParams.get('metrics') === '1';
  if (url.pathname.startsWith('/api/')) apiHits.push(browsing ? '/api/size-recommendation (browse)' : checking ? '/api/size-recommendation (check)' : anchoring ? '/api/size-recommendation (anchors)' : byHand ? '/api/size-recommendation (candidate)' : counting ? '/api/size-recommendation (metrics)' : url.pathname);
  const handler = HANDLERS[url.pathname];

  if (handler) {
    adapt(res);
    try {
      await handler(req, res);
    } catch (err) {
      console.error('handler threw', url.pathname, err && err.message);
      if (!res.writableEnded) { res.statusCode = 500; res.end('{}'); }
    }
    if (!res.writableEnded) res.end();
    apiRequests.push({
      method: req.method,
      path: url.pathname,
      search: url.search,
      origin: req.headers.origin || null,
      csrf: Boolean(req.headers[auth.CSRF_HEADER]),
      status: res.statusCode
    });
    return;
  }

  /* the interpreter and the product search are not what this suite is
     about; answered so the pages behave normally */
  if (url.pathname === '/api/interpret' || url.pathname === '/api/search') {
    res.setHeader('Content-Type', 'application/json');
    return res.end(JSON.stringify({ source: null, products: [], preferences: {} }));
  }

  return serveFile(url, res);
});

function serveFile(url, res) {
  const file = path.join(REPO, url.pathname === '/' ? 'index.html' : url.pathname.replace(/^\/+/, ''));
  if (!file.startsWith(REPO) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.statusCode = 404;
    return res.end('not found');
  }
  res.setHeader('Content-Type', TYPES[path.extname(file)] || 'application/octet-stream');
  res.end(fs.readFileSync(file));
}

/* The pages and nothing else, as a static host serves them: /api/ is a
   404 here, the answer assets/account.js reads as "no API on this
   origin". */
const pageServer = http.createServer((req, res) => {
  const url = new URL(req.url, PAGE_ORIGIN);
  if (url.pathname.startsWith('/api/')) {
    res.statusCode = 404;
    return res.end('not found');
  }
  return serveFile(url, res);
});

const closeServers = () => { server.close(); pageServer.close(); };

/* ---------------------------------------------------------
   Runner
   --------------------------------------------------------- */

let passed = 0;
const failures = [];

/* FYND_TEST_ONLY=<regex>: run only the tests whose names match — for
   working on one; unset (as CI runs it), every test runs */
const ONLY = process.env.FYND_TEST_ONLY ? new RegExp(process.env.FYND_TEST_ONLY) : null;
/* Step 1's garment is one line; its closet, Set as default, Change garment or size and Remove sit
   behind Change (the Manage panel), opened first when the control asked for is inside it */
async function clickIn(page, sel) {
  await page.waitForSelector(sel, { state: 'attached' });
  if (await page.$eval(sel, (n) => Boolean(n.closest('#ff-ref-panel[hidden]')))) await page.click('#ff-ref-manage');
  await page.click(sel);
}
/* Step 2 folds its search away once an item is identified: Change item opens it again */
async function reopenSearch(page) {
  if (await page.isHidden('#ffi-link-box') && await page.isVisible('#ffi-edit')) await page.click('#ffi-edit');
}

async function test(name, fn) {
  if (ONLY && !ONLY.test(name)) return;
  store.reset();
  inbox.length = 0;
  pendingCodes.clear();
  googleClaims = {};
  try {
    await fn();
    passed += 1;
    console.log(`  ok    ${name}`);
  } catch (err) {
    failures.push(name);
    console.log(`  FAIL  ${name}\n        ${err && err.message}`);
  }
}

/* The link out of the most recent message, followed the way a person
   clicks it in their mail client. */
const linkFromInbox = (pattern) => {
  const message = [...inbox].reverse().find((m) => pattern.test(m.text));
  if (!message) return null;
  return (message.text.match(/https?:\/\/\S+/g) || []).find((u) => pattern.test(u)) || null;
};

(async () => {
  await new Promise((r) => server.listen(PORT, r));
  await new Promise((r) => pageServer.listen(PAGE_PORT, r));

  let browser;
  try {
    browser = await chromium.launch({
      executablePath: CHROME,
      /* No hostname resolves; 127.0.0.1 is all there is. The same rule
         the route in openContext() enforces, at a level that intercepts
         nothing — which a context opened without that route relies on. */
      args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']
    });
  } catch (err) {
    console.log('Chromium could not launch here — skipping end-to-end tests.');
    closeServers();
    process.exit(0);
  }

  /* A fresh browser context per test: its own cookie jar, so one test's
     session cannot be another's. */
  async function openContext(options) {
    const context = await browser.newContext({ baseURL: ORIGIN });

    /* The pages carry a meta tag pointing at the production deployment,
       because that is what the published site needs. Here the endpoints
       are this test server, and the same window override the site
       documents is how that is said. */
    await context.addInitScript((origin) => {
      window.FINDWEAR_API = `${origin}/api/interpret`;
      window.FINDWEAR_SEARCH_API = `${origin}/api/search`;
    }, ORIGIN);

    /* Find Fit's hand-entry fallbacks — the item's one-size form, your
       garment's measurements and its optional details — are folded away
       until a shopper wants them. The tests of what those forms do open
       them first, as a shopper would, each the first time it appears
       (byHand: false leaves the page as a shopper first sees it). */
    if (!options || options.byHand !== false) {
      await context.addInitScript(() => {
        const open = () => ['ff-manual', 'ffr-manual', 'ffr-details'].forEach((id) => {
          const d = document.getElementById(id);
          if (d && !d.dataset.testOpened) { d.dataset.testOpened = '1'; d.open = true; }
        });
        document.addEventListener('DOMContentLoaded', () => {
          open();
          new MutationObserver(open).observe(document.body, { childList: true, subtree: true });
        });
      });
    }

    /* Short, so a selector that is never going to appear reports itself
       in seconds rather than after the default half-minute. */
    context.setDefaultTimeout(8000);
    context.setDefaultNavigationTimeout(8000);

    /* A script that threw is the usual reason a selector never appears,
       and without this the only symptom is a timeout that says nothing. */
    context.on('page', (page) => {
      page.on('pageerror', (err) => console.log(`      [page error] ${err && err.message}`));
      page.on('console', (msg) => {
        if (msg.type() === 'error') console.log(`      [console] ${msg.text()}`);
      });
    });
    /* Nothing off this origin is reachable here — the whole flow,
       Google's stand-in included, is served locally — so cutting
       everything else makes the pages deterministic.

       But while any route is installed, Playwright answers every CORS
       preflight itself, with a 204 allowing whatever was asked, and the
       server never sees it. A test about the server's own preflight
       answer opens its context with { intercept: false } and leaves the
       cutting to the launch flag above. */
    if (!(options && options.intercept === false)) {
      await context.route((url) => !String(url).includes('127.0.0.1'), (route) => route.abort());
    }

    return context;
  }

  /* Use this garment pressed, as a shopper does once a size is chosen: choosing a size keeps nothing. A
     press while Fynd's check of a product picked has yet to answer keeps nothing either, and says so — pressed
     again once it has */
  const pressUse = async (page) => {
    for (let i = 0; i < 50; i += 1) {
      await page.click('#ffr-use');
      const waiting = await page.evaluate(() => { const n = document.getElementById('ffr-use-note'); return Boolean(n && !n.hidden && /still checking/.test(n.textContent)); });
      if (!waiting) return;
      await page.waitForTimeout(100);
    }
    throw new Error('Fynd’s check of the product never answered');
  };
  const open = async (page, file, origin) => {
    await page.goto(`${origin || ORIGIN}/${file}`, { waitUntil: 'domcontentloaded' });
    return page;
  };
  /* Find Fit's item: the casual search is the default; the link box opens from its toggle */
  /* step 1 done (the garment kept, one Fynd can use): Next opens step 2, the item */
  const toItem = async (page) => {
    /* Step 2 opens by itself after Use this garment; a usable garment kept earlier waits behind Next.
       Wait for one of the two (never race the automatic opening), and press Next only when it is on screen. */
    let state;
    try {
      state = await (await page.waitForFunction(() => {
        if (!document.getElementById('ff-step-target').hidden) return 'open';
        const next = document.getElementById('ff-next');
        const bar = document.getElementById('ff-next-step');
        return next && !next.disabled && bar && !bar.hidden && next.offsetParent ? 'next' : false;
      })).jsonValue();
    } catch (err) { throw new Error(`Next not available: ${await page.textContent('#ff-next-note')} ${await page.evaluate(() => JSON.stringify([window.FindFitReference.choice(), window.FindFitReference.usable(), document.getElementById('ff-reference').dataset.state]))}`); }
    if (state === 'open') return;
    /* Next on screen: pressed — unless step 2 opened by itself in the meantime (Playwright never presses a hidden button) */
    await page.click('#ff-next', { timeout: 3000 }).catch(async (err) => { if (await page.isHidden('#ff-step-target')) throw err; });
    await page.waitForSelector('#ff-step-target:not([hidden])');
  };
  const openLinkBox = async (page) => {
    await toItem(page);
    await page.waitForSelector('#ffi-paste-toggle');
    if (await page.isHidden('#ffi-paste')) await page.click('#ffi-paste-toggle');
  };
  /* the item by its link, found (step 2: openLinkBox presses Next when it is still closed) */
  const itemByLink = async (page, url) => {
    await openLinkBox(page);
    await page.fill('#ffi-link', url);
    await page.press('#ffi-link', 'Enter');
    await page.waitForSelector('#ffi-found[data-state]:not([data-state="loading"])');
  };
  /* the UNIQLO sweatshirt of the checked pair (fixtures/as-checked.js), as an item */
  const UQ_SWEATSHIRT_LINK = 'https://www.uniqlo.com/us/en/products/E475377-000/00';

  /* Fills and submits the email form, from the front door each time. */
  async function signUpThroughTheUI(page, { name, email, password, confirm }, origin) {
    await open(page, 'account.html', origin);
    await page.waitForSelector('#panel-choose:not([hidden])');
    await page.click('#email-button');
    await page.waitForSelector('#panel-email:not([hidden])');
    await page.click('#auth-switch');
    await page.waitForSelector('#field-name:not([hidden])');

    await page.fill('#auth-name', name);
    await page.fill('#auth-email', email);
    await page.fill('#auth-password', password);
    await page.fill('#auth-confirm', confirm === undefined ? password : confirm);
    await page.click('#auth-submit');
  }

  const PASSWORD = 'end-to-end-password';

  console.log('\nthe Account link');

  await test('every page has an Account link that opens account.html', async () => {
    const context = await openContext();
    const page = await context.newPage();
    for (const file of ['index.html', 'find-clothes.html', 'fit-profile.html', 'pricing.html', 'about.html']) {
      await open(page, file);
      const link = await page.$('.nav-links a[href="account.html"]');
      assert.ok(link, `${file} should have an Account link in the main navigation`);
      /* Find Fit names it "Sign in" once it knows the shopper is signed out; every other page, "Account" */
      if (file === 'index.html') await page.waitForSelector('#ff-reference[data-state="signed-out"]', { state: 'attached' });
      assert.strictEqual((await link.textContent()).trim(), file === 'index.html' ? 'Sign in' : 'Account');
    }
    /* and it actually goes there */
    await open(page, 'index.html');
    await page.click('.nav-links a[href="account.html"]');
    await page.waitForURL(/account\.html/);
    assert.ok(await page.$('#panel-choose'), 'the account page should open');
    await context.close();
  });

  await test('the account page opens on two choices and nothing else', async () => {
    const context = await openContext();
    const page = await context.newPage();
    await open(page, 'account.html');
    await page.waitForSelector('#panel-choose:not([hidden])');

    assert.strictEqual((await page.textContent('#google-button')).trim(), 'Continue with Google');
    assert.strictEqual((await page.textContent('#email-button')).trim(), 'Continue with Email');

    /* the forms are not on screen until one is chosen */
    assert.strictEqual(await page.$eval('#panel-email', (n) => n.hidden), true);
    assert.strictEqual(await page.$eval('#panel-account', (n) => n.hidden), true);
    await context.close();
  });

  console.log('\nsigning up with email');

  await test('signing up creates an unverified account and sends one email', async () => {
    const context = await openContext();
    const page = await context.newPage();
    await signUpThroughTheUI(page, { name: 'Ada Lovelace', email: 'ada@e2e.test', password: PASSWORD });

    await page.waitForSelector('#panel-account:not([hidden])');
    assert.ok((await page.textContent('#account-identity')).includes('ada@e2e.test'));
    assert.ok((await page.textContent('#account-identity')).includes('Not confirmed'));

    const stored = await users.byEmail('ada@e2e.test');
    assert.ok(stored, 'the account should exist on the server');
    assert.strictEqual(stored.emailVerified, false);
    assert.strictEqual(inbox.length, 1);
    assert.strictEqual(inbox[0].to[0], 'ada@e2e.test');
    await context.close();
  });

  await test('the form catches a mismatched confirmation before anything is sent', async () => {
    const context = await openContext();
    const page = await context.newPage();
    await signUpThroughTheUI(page, { name: 'Ada', email: 'ada@e2e.test', password: PASSWORD, confirm: 'different' });

    await page.waitForSelector('#auth-error.show');
    assert.ok(/do not match/i.test(await page.textContent('#auth-error')));
    assert.strictEqual(inbox.length, 0);
    assert.strictEqual(await users.byEmail('ada@e2e.test'), null);
    await context.close();
  });

  await test('the unverified banner is on screen, with a way to fix it', async () => {
    const context = await openContext();
    const page = await context.newPage();
    await signUpThroughTheUI(page, { name: 'Ada', email: 'ada@e2e.test', password: PASSWORD });

    await page.waitForSelector('#verify-note:not([hidden])');
    const banner = await page.textContent('#verify-note');
    assert.ok(/confirm your email/i.test(banner), banner);
    assert.ok(/subscrib/i.test(banner), 'it should say what being unconfirmed costs them');
    /* and the row above states it flatly */
    assert.ok(/Not confirmed/.test(await page.textContent('#account-identity')));
    assert.ok(await page.$('#resend-button'), 'a resend button should be offered');
    await context.close();
  });

  console.log('\nconfirming the address');

  await test('following the emailed link verifies the account', async () => {
    const context = await openContext();
    const page = await context.newPage();
    await signUpThroughTheUI(page, { name: 'Ada', email: 'ada@e2e.test', password: PASSWORD });
    await page.waitForSelector('#panel-account:not([hidden])');

    const link = linkFromInbox(/verify-email/);
    assert.ok(link, 'the inbox should hold a confirmation link');

    /* opened the way a person opens it: a plain navigation */
    await page.goto(link, { waitUntil: 'domcontentloaded' });
    await page.waitForURL(/account\.html/);

    assert.strictEqual((await users.byEmail('ada@e2e.test')).emailVerified, true);
    await page.waitForSelector('#panel-account:not([hidden])');
    assert.ok((await page.textContent('#account-identity')).includes('Confirmed'));
    await context.close();
  });

  await test('the same link a second time reports itself used', async () => {
    const context = await openContext();
    const page = await context.newPage();
    await signUpThroughTheUI(page, { name: 'Ada', email: 'ada@e2e.test', password: PASSWORD });
    await page.waitForSelector('#panel-account:not([hidden])');

    const link = linkFromInbox(/verify-email/);
    await page.goto(link, { waitUntil: 'domcontentloaded' });
    await page.goto(link, { waitUntil: 'domcontentloaded' });

    await page.waitForSelector('#auth-note:not([hidden]), #panel-account:not([hidden])');
    /* still verified from the first click, and the second said nothing
       that suggests it did anything */
    assert.strictEqual((await users.byEmail('ada@e2e.test')).emailVerified, true);
    await context.close();
  });

  await test('an invented confirmation link is refused on screen', async () => {
    const context = await openContext();
    const page = await context.newPage();
    await page.goto(`${ORIGIN}/api/verify-email?token=${'A'.repeat(43)}`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#auth-note:not([hidden])');
    assert.ok(/not valid|expired/i.test(await page.textContent('#auth-note')));
    await context.close();
  });

  console.log('\nsessions in a real browser');

  await test('the session survives a reload and a new tab', async () => {
    const context = await openContext();
    const page = await context.newPage();
    await signUpThroughTheUI(page, { name: 'Ada', email: 'ada@e2e.test', password: PASSWORD });
    await page.waitForSelector('#panel-account:not([hidden])');

    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#panel-account:not([hidden])');

    const second = await context.newPage();
    await open(second, 'account.html');
    await second.waitForSelector('#panel-account:not([hidden])');
    assert.ok((await second.textContent('#account-identity')).includes('ada@e2e.test'));
    await context.close();
  });

  await test('the session cookie is HttpOnly, so no script on the page can read it', async () => {
    const context = await openContext();
    const page = await context.newPage();
    await signUpThroughTheUI(page, { name: 'Ada', email: 'ada@e2e.test', password: PASSWORD });
    await page.waitForSelector('#panel-account:not([hidden])');

    const visible = await page.evaluate(() => document.cookie);
    assert.ok(!/fynd_session/.test(visible), `document.cookie exposed the session: ${visible}`);

    const cookie = (await context.cookies()).find((c) => c.name === 'fynd_session');
    assert.ok(cookie, 'the browser should be holding one');
    assert.strictEqual(cookie.httpOnly, true);
    await context.close();
  });

  await test('nothing sensitive is written to browser storage', async () => {
    const context = await openContext();
    const page = await context.newPage();
    await signUpThroughTheUI(page, { name: 'Ada', email: 'ada@e2e.test', password: PASSWORD });
    await page.waitForSelector('#panel-account:not([hidden])');

    const stored = await page.evaluate(() => JSON.stringify({
      local: Object.entries(localStorage),
      session: Object.entries(sessionStorage)
    }));
    assert.ok(!stored.includes(PASSWORD), 'no password may be stored');
    assert.ok(!/fynd_session|token/i.test(stored), `storage held something credential-shaped: ${stored}`);
    await context.close();
  });

  await test('logging out ends the session and the page goes back to the choices', async () => {
    const context = await openContext();
    const page = await context.newPage();
    await signUpThroughTheUI(page, { name: 'Ada', email: 'ada@e2e.test', password: PASSWORD });
    await page.waitForSelector('#panel-account:not([hidden])');

    await page.click('#signout-button');
    await page.waitForSelector('#panel-choose:not([hidden])');

    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#panel-choose:not([hidden])');
    assert.strictEqual(await page.$eval('#panel-account', (n) => n.hidden), true);

    const cookie = (await context.cookies()).find((c) => c.name === 'fynd_session' && c.value);
    assert.ok(!cookie, 'the session cookie should be gone');
    await context.close();
  });

  await test('logging back in works, and lands on the account', async () => {
    const context = await openContext();
    const page = await context.newPage();
    await signUpThroughTheUI(page, { name: 'Ada', email: 'ada@e2e.test', password: PASSWORD });
    await page.waitForSelector('#panel-account:not([hidden])');
    await page.click('#signout-button');
    await page.waitForSelector('#panel-choose:not([hidden])');

    await page.click('#email-button');
    await page.waitForSelector('#panel-email:not([hidden])');
    await page.fill('#auth-email', 'ada@e2e.test');
    await page.fill('#auth-password', PASSWORD);
    await page.click('#auth-submit');

    await page.waitForSelector('#panel-account:not([hidden])');
    assert.ok((await page.textContent('#account-identity')).includes('ada@e2e.test'));
    await context.close();
  });

  await test('the wrong password is refused without saying which part was wrong', async () => {
    const context = await openContext();
    const page = await context.newPage();
    await signUpThroughTheUI(page, { name: 'Ada', email: 'ada@e2e.test', password: PASSWORD });
    await page.waitForSelector('#panel-account:not([hidden])');
    await page.click('#signout-button');
    await page.waitForSelector('#panel-choose:not([hidden])');

    await page.click('#email-button');
    await page.fill('#auth-email', 'ada@e2e.test');
    await page.fill('#auth-password', 'not-the-password');
    await page.click('#auth-submit');

    await page.waitForSelector('#auth-error.show');
    const message = await page.textContent('#auth-error');
    assert.ok(/do not match/i.test(message), message);
    assert.ok(!/no account|does not exist|unknown/i.test(message), message);
    assert.strictEqual(await page.$eval('#panel-account', (n) => n.hidden), true);
    await context.close();
  });

  console.log('\nsigning in with Google');

  await test('Continue with Google runs the whole flow and signs you in', async () => {
    const context = await openContext();
    const page = await context.newPage();
    await open(page, 'account.html');
    await page.waitForSelector('#panel-choose:not([hidden])');

    await page.click('#google-button');
    await page.waitForURL(/account\.html/, { timeout: 10000 });
    await page.waitForSelector('#panel-account:not([hidden])');

    assert.ok((await page.textContent('#account-identity')).includes('grace@gmail.e2e'));
    assert.ok((await page.textContent('#account-identity')).includes('Confirmed'),
      'Google proved the address, so it is confirmed');

    const stored = await users.byEmail('grace@gmail.e2e');
    assert.strictEqual(stored.googleSub, '2200000000001');
    assert.strictEqual(stored.passwordHash, null);
    assert.strictEqual(stored.emailVerified, true);
    await context.close();
  });

  await test('a Google sign-in whose token is for another app is refused on screen', async () => {
    googleClaims = { aud: 'someone-else.apps.googleusercontent.com', azp: 'someone-else.apps.googleusercontent.com' };
    const context = await openContext();
    const page = await context.newPage();
    await open(page, 'account.html');
    await page.waitForSelector('#panel-choose:not([hidden])');

    await page.click('#google-button');
    await page.waitForURL(/account\.html/, { timeout: 10000 });
    await page.waitForSelector('#auth-note:not([hidden])');

    assert.ok(/could not be verified|refused/i.test(await page.textContent('#auth-note')));
    assert.strictEqual(await page.$eval('#panel-account', (n) => n.hidden), true);
    assert.strictEqual(await users.byEmail('grace@gmail.e2e'), null, 'no account may be created');
    await context.close();
  });

  await test('a Google sign-in with a replayed state is refused', async () => {
    const context = await openContext();
    const page = await context.newPage();
    await open(page, 'account.html');
    await page.waitForSelector('#panel-choose:not([hidden])');

    /* capture the callback URL of a real flow, then replay it */
    let callbackUrl = null;
    page.on('request', (request) => {
      if (request.url().includes('/api/google-callback')) callbackUrl = request.url();
    });
    await page.click('#google-button');
    await page.waitForURL(/account\.html/, { timeout: 10000 });
    await page.waitForSelector('#panel-account:not([hidden])');
    assert.ok(callbackUrl, 'the callback should have been observed');

    await page.goto(callbackUrl, { waitUntil: 'domcontentloaded' });
    await page.waitForURL(/account\.html/);
    await page.waitForSelector('#auth-note:not([hidden])');
    assert.ok(/could not be verified|start again/i.test(await page.textContent('#auth-note')));
    await context.close();
  });

  console.log('\nthe account page shows what the server says');

  await test('an unverified account cannot start a checkout, and is told why', async () => {
    const context = await openContext();
    const page = await context.newPage();
    await signUpThroughTheUI(page, { name: 'Ada', email: 'ada@e2e.test', password: PASSWORD });
    await page.waitForSelector('#panel-account:not([hidden])');

    await open(page, 'pricing.html');
    await page.waitForSelector('.plan-banner:not([hidden])');
    await page.click('.plan-card[data-plan="pro"] [data-plan-action]');
    await page.waitForSelector('#billing-note:not([hidden])');

    assert.ok(/confirm your email/i.test(await page.textContent('#billing-note')));
    assert.ok(!page.url().includes('checkout.stripe.com'));
    await context.close();
  });

  await test('a verified account reaches Stripe Checkout', async () => {
    const context = await openContext();
    const page = await context.newPage();
    await signUpThroughTheUI(page, { name: 'Ada', email: 'ada@e2e.test', password: PASSWORD });
    await page.waitForSelector('#panel-account:not([hidden])');

    await page.goto(linkFromInbox(/verify-email/), { waitUntil: 'domcontentloaded' });
    await page.waitForURL(/account\.html/);

    await open(page, 'pricing.html');
    await page.waitForSelector('.plan-banner:not([hidden])');
    await page.click('.plan-card[data-plan="pro"] [data-plan-action]');

    /* the stub sends the browser where Stripe would send it back to */
    await page.waitForURL(/checkout=success/, { timeout: 10000 });
    const stored = await users.byEmail('ada@e2e.test');
    assert.ok(stored.stripeCustomerId, 'a Stripe customer should have been created for them');
    await context.close();
  });

  await test('the plan and usage on screen are the ones the server holds', async () => {
    const context = await openContext();
    const page = await context.newPage();
    await signUpThroughTheUI(page, { name: 'Ada', email: 'ada@e2e.test', password: PASSWORD });
    await page.waitForSelector('#panel-account:not([hidden])');
    await page.waitForSelector('.meter');

    const meters = await page.$$eval('.meter', (ns) => ns.map((n) => ({
      label: n.querySelector('.meter-label').textContent.trim(),
      value: n.querySelector('.meter-value').textContent.trim()
    })));
    assert.deepStrictEqual(meters.map((m) => m.label), ['AI tokens', 'Live product searches']);
    assert.strictEqual(meters[0].value, '0 of 20,000 used');
    assert.strictEqual(meters[1].value, '0 of 3 used');
    assert.strictEqual((await page.textContent('#banner-plan')).trim(), 'Free');

    /* the server counts a search, and the page reflects it on reload */
    const user = await users.byEmail('ada@e2e.test');
    await require('../api/_usage').record(`user:${user.id}`, 'free', 'searches', 1);

    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.meter');
    const after = await page.$$eval('.meter-value', (ns) => ns.map((n) => n.textContent.trim()));
    assert.strictEqual(after[1], '1 of 3 used');
    await context.close();
  });

  await test('Discover and the fit guide are retired: no page links to either, and their old addresses land on Find Fit and the fit profile', async () => {
    const context = await openContext();
    const page = await context.newPage();
    const PAGES = ['index.html', 'find-clothes.html', 'fit-profile.html', 'compare.html', 'pricing.html', 'about.html', 'account.html'];
    for (const file of PAGES) {
      await open(page, file);
      assert.deepStrictEqual(await page.$$eval('a[href*="discover"]', (ns) => ns.map((n) => n.getAttribute('href'))), [], `${file} still links to Discover`);
      assert.ok(!/\bDiscover\b/.test(await page.textContent('body')), `${file} still says Discover`);
      /* shopping first, and the fit profile the one place for sizing; no fit guide anywhere */
      /* Find Fit names the account link "Sign in" once it knows the shopper is signed out */
      if (file === 'index.html') await page.waitForSelector('#ff-reference[data-state="signed-out"]', { state: 'attached' });
      /* Find Fit's own header is the short one: Find Fit and Sign in — Compare, Fit profile,
         Pricing and About in its footer */
      assert.deepStrictEqual(await page.$$eval('.nav-links a', (ns) => ns.map((n) => n.textContent.trim())),
        file === 'index.html' ? ['Find Fit', 'Sign in'] : ['Find Fit', 'Pricing', 'About', 'Account'], `${file}: main navigation`);
      if (file === 'index.html') {
        assert.deepStrictEqual(await page.$$eval('.footer-links a', (ns) => ns.map((n) => n.textContent.trim())),
          ['Find Fit', 'Compare', 'Fit profile', 'Pricing', 'About', 'Sign in'], 'index.html: footer');
      } else {
        /* the Search page is reached from shopping and the footer, not the main navigation */
        assert.ok(await page.$('.footer-links a[href="find-clothes.html"]'), `${file}: the footer still links to Search`);
      }
      assert.ok(!/fit guide/i.test(await page.textContent('body')), `${file} still mentions the fit guide`);
      assert.deepStrictEqual(await page.$$eval('a[href*="#guide"]', (ns) => ns.map((n) => n.getAttribute('href'))), [], `${file} links to the old guide`);
      assert.ok(await page.$('.footer-links a[href="compare.html"]'), `${file}: the footer links to Compare`);
      assert.ok(await page.$('.footer-links a[href="fit-profile.html"]'), `${file}: the footer links to the fit profile`);
    }
    /* the fit profile is reached from the footer, not the main navigation */
    await open(page, 'index.html');
    await page.click('.footer-links a[href="fit-profile.html"]');
    await page.waitForURL(/\/fit-profile\.html$/);
    await page.waitForSelector('#profile-signed-out:not([hidden])');

    /* an old link or bookmark: lands on shopping, and nothing on the
       way searches, reads with the AI, or reaches a product source */
    apiHits.length = 0;
    providerCalls.length = 0;
    await open(page, 'discover.html');
    await page.waitForURL(/\/index\.html$/);
    await page.waitForSelector('#ff-form #ffr-search');
    assert.strictEqual((await page.textContent('.nav-links a[aria-current="page"]')).trim(), 'Find Fit');
    assert.deepStrictEqual(apiHits.filter((p) => p === '/api/search' || p === '/api/interpret'), [], 'the old address reached a search endpoint');
    assert.deepStrictEqual(providerCalls, [], 'the old address reached a product source or AI provider');

    /* the old fit guide's address lands on the fit profile, where it now lives */
    await page.goto(`${ORIGIN}/index.html#guide`);
    await page.waitForURL(/\/fit-profile\.html$/);
    await page.waitForSelector('#profile-signed-out:not([hidden])');
    await context.close();
  });

  /* The top navigation is Find Fit and the account link (plus Pricing and About off Find Fit):
     Compare and the fit profile live in every footer, and both still open from their own
     addresses. Checked as a screen reader meets the header as well as in the DOM, at a
     desktop width and at a phone width with the menu open. */
  await test('the top navigation leaves Compare and the fit profile to the footer, on desktop and on a phone', async () => {
    const context = await openContext();
    const page = await context.newPage();
    const PAGES = ['index.html', 'find-clothes.html', 'fit-profile.html', 'compare.html', 'pricing.html', 'about.html', 'account.html', 'product.html'];
    for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(viewport);
      const phone = viewport.width < 768;
      for (const file of PAGES) {
        const where = `${file} at ${viewport.width}px`;
        await open(page, file);
        if (file === 'index.html') await page.waitForSelector('#ff-reference[data-state="signed-out"]', { state: 'attached' });
        const expected = file === 'index.html' ? ['Find Fit', 'Sign in'] : ['Find Fit', 'Pricing', 'About', 'Account'];
        /* gone from the markup, not merely hidden */
        assert.strictEqual(await page.locator('header .nav-links a[href="compare.html"], header .nav-links a[href="fit-profile.html"]').count(), 0, `${where}: the header still links to Compare or the fit profile`);
        assert.ok(!/Compare|Fit profile/.test(await page.textContent('header.site-header')), `${where}: the header still says Compare or Fit profile`);
        if (phone) {
          assert.strictEqual(await page.isVisible('.nav-links'), false, `${where}: the menu starts closed`);
          await page.click('.nav-toggle');
          await page.waitForSelector('.nav-links.open');
          assert.strictEqual(await page.getAttribute('.nav-toggle', 'aria-expanded'), 'true', `${where}: the menu button says it is open`);
        }
        /* as a screen reader meets it: the Main navigation's links, by role and name */
        const nav = page.getByRole('navigation', { name: 'Main' });
        assert.strictEqual(await nav.getByRole('link').count(), expected.length, `${where}: links exposed in the Main navigation`);
        for (const name of expected) assert.ok(await nav.getByRole('link', { name, exact: true }).isVisible(), `${where}: ${name} is not visible in the header`);
        for (const name of ['Compare', 'Fit profile']) assert.strictEqual(await nav.getByRole('link', { name }).count(), 0, `${where}: ${name} is exposed in the Main navigation`);
        /* no gap left behind: one link per item, each drawn, evenly spaced, nothing wider than the screen */
        const layout = await page.$eval('.nav-links', (ul) => {
          const items = [...ul.children].map((li) => ({ links: li.querySelectorAll('a').length, box: li.getBoundingClientRect(), link: li.querySelector('a') }));
          return {
            items: items.map((i) => ({ links: i.links, w: i.box.width, h: i.box.height, top: i.box.top, left: i.box.left, right: i.box.right, bottom: i.box.bottom, linkH: i.link ? i.link.getBoundingClientRect().height : 0 })),
            right: ul.getBoundingClientRect().right,
            overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth
          };
        });
        assert.deepStrictEqual(await page.$$eval('.nav-links a', (ns) => ns.map((n) => n.textContent.trim())), expected, `${where}: main navigation`);
        assert.ok(layout.items.every((i) => i.links === 1 && i.w > 0 && i.h > 0), `${where}: an empty or undrawn navigation item`);
        assert.strictEqual(layout.overflow, 0, `${where}: the page scrolls sideways`);
        assert.ok(layout.right <= viewport.width, `${where}: the navigation runs off the screen`);
        const steps = layout.items.slice(1).map((i, n) => phone ? i.top - layout.items[n].bottom : i.left - layout.items[n].right);
        if (phone) {
          /* stacked rows, one under the next, every link the same height (rows after the first add a 1px divider) */
          assert.ok(steps.every((d) => Math.abs(d) < 1), `${where}: rows are not stacked flush: ${steps}`);
          assert.ok(layout.items.every((i) => i.linkH > 0 && Math.abs(i.linkH - layout.items[0].linkH) < 1), `${where}: rows differ in height`);
        } else {
          /* one row, the same gap between every pair */
          assert.ok(layout.items.every((i) => Math.abs(i.top - layout.items[0].top) < 1), `${where}: the links are not on one row`);
          assert.ok(steps.every((d) => d > 0 && Math.abs(d - steps[0]) < 1), `${where}: uneven gaps between links: ${steps}`);
        }
        /* the footer keeps both, once each */
        assert.deepStrictEqual(await page.$$eval('.footer-links a[href="compare.html"]', (ns) => ns.map((n) => n.textContent.trim())), ['Compare'], `${where}: footer Compare link`);
        assert.deepStrictEqual(await page.$$eval('.footer-links a[href="fit-profile.html"]', (ns) => ns.map((n) => n.textContent.trim())), ['Fit profile'], `${where}: footer Fit profile link`);
      }
    }

    /* both pages still open from their own addresses, and from the footer */
    await page.setViewportSize({ width: 1440, height: 900 });
    await open(page, 'compare.html');
    await page.waitForSelector('#compare-signed-out:not([hidden])');
    await open(page, 'fit-profile.html');
    await page.waitForSelector('#profile-signed-out:not([hidden])');
    await open(page, 'about.html');
    await page.click('.footer-links a[href="compare.html"]');
    await page.waitForURL(/\/compare\.html$/);
    await page.waitForSelector('#compare-signed-out:not([hidden])');
    await page.click('.footer-links a[href="fit-profile.html"]');
    await page.waitForURL(/\/fit-profile\.html$/);
    await page.waitForSelector('#profile-signed-out:not([hidden])');

    /* signed out, Find Fit's header offers Sign in, and it opens the account page's choices */
    await open(page, 'index.html');
    await page.waitForSelector('#ff-reference[data-state="signed-out"]', { state: 'attached' });
    await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Sign in', exact: true }).click();
    await page.waitForURL(/\/account\.html$/);
    await page.waitForSelector('#panel-choose:not([hidden])');
    await context.close();

    /* signed in, the same link says Account and opens the account itself — on a phone, from the menu */
    const signed = await openContext();
    const home = await signedIn(signed, 'nav@e2e.test');
    await home.setViewportSize({ width: 390, height: 844 });
    await open(home, 'index.html');
    await home.waitForFunction(() => document.querySelector('.nav-links a[href="account.html"]').textContent.trim() === 'Account');
    await home.click('.nav-toggle');
    await home.waitForSelector('.nav-links.open');
    const signedNav = home.getByRole('navigation', { name: 'Main' });
    assert.deepStrictEqual(await home.$$eval('.nav-links a', (ns) => ns.map((n) => n.textContent.trim())), ['Find Fit', 'Account'], 'signed in: main navigation');
    assert.strictEqual(await signedNav.getByRole('link').count(), 2, 'signed in: links exposed in the Main navigation');
    await signedNav.getByRole('link', { name: 'Account', exact: true }).click();
    await home.waitForURL(/\/account\.html$/);
    await home.waitForSelector('#panel-account:not([hidden])');
    await signed.close();
  });

  await test('a signed-out visitor sees no account information at all', async () => {
    const context = await openContext();
    const page = await context.newPage();
    await signUpThroughTheUI(page, { name: 'Ada Lovelace', email: 'ada@e2e.test', password: PASSWORD });
    await page.waitForSelector('#panel-account:not([hidden])');
    await page.click('#signout-button');
    await page.waitForSelector('#panel-choose:not([hidden])');

    const text = await page.textContent('body');
    assert.ok(!text.includes('ada@e2e.test'), 'the address must not still be on the page');
    assert.ok(!text.includes('Ada Lovelace'));

    /* and the endpoint itself gives an anonymous caller nothing */
    const payload = await page.evaluate(async () => {
      const response = await fetch('/api/account', { credentials: 'include' });
      return response.json();
    });
    assert.strictEqual(payload.signedIn, false);
    assert.strictEqual(payload.user, null);
    await context.close();
  });

  await test('a page cannot grant itself a plan by editing what it holds', async () => {
    const context = await openContext();
    const page = await context.newPage();
    await signUpThroughTheUI(page, { name: 'Ada', email: 'ada@e2e.test', password: PASSWORD });
    await page.waitForSelector('#panel-account:not([hidden])');

    /* the page's own copy of the state is rewritten to Max */
    await page.evaluate(() => {
      const state = window.Account.state();
      state.plan = { id: 'max', name: 'Max', amount: 39.99, interval: 'month', period: 'month',
        limits: { aiTokens: 5000000, searches: 500 }, tagline: '', features: [], purchasable: true };
      state.emailVerified = true;
      window.BillingUI.draw(state);
    });

    /* the server is unmoved */
    assert.strictEqual((await users.byEmail('ada@e2e.test')).plan, 'free');
    const payload = await page.evaluate(async () => {
      const response = await fetch('/api/account', { credentials: 'include' });
      return response.json();
    });
    assert.strictEqual(payload.plan.id, 'free');
    assert.strictEqual(payload.emailVerified, false);
    await context.close();
  });

  console.log('\nforgotten passwords');

  await test('a reset link sets a new password and signs the old sessions out', async () => {
    const context = await openContext();
    const page = await context.newPage();
    await signUpThroughTheUI(page, { name: 'Ada', email: 'ada@e2e.test', password: PASSWORD });
    await page.waitForSelector('#panel-account:not([hidden])');
    await page.click('#signout-button');
    await page.waitForSelector('#panel-choose:not([hidden])');

    await page.click('#email-button');
    await page.fill('#auth-email', 'ada@e2e.test');
    await page.click('#forgot-button');
    await page.waitForSelector('#auth-note:not([hidden])');
    assert.ok(/on its way/i.test(await page.textContent('#auth-note')));

    const link = linkFromInbox(/reset=/);
    assert.ok(link, 'a reset link should have been sent');

    await page.goto(link, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#panel-reset:not([hidden])');

    /* the token is taken straight out of the URL */
    assert.ok(!page.url().includes('reset='), `the token is still in the URL: ${page.url()}`);

    const NEW = 'a-brand-new-e2e-password';
    await page.fill('#reset-password', NEW);
    await page.fill('#reset-confirm', NEW);
    await page.click('#reset-submit');
    await page.waitForSelector('#panel-account:not([hidden])');

    /* the new password works and the old one does not */
    await page.click('#signout-button');
    await page.waitForSelector('#panel-choose:not([hidden])');
    await page.click('#email-button');
    await page.fill('#auth-email', 'ada@e2e.test');
    await page.fill('#auth-password', PASSWORD);
    await page.click('#auth-submit');
    await page.waitForSelector('#auth-error.show');

    await page.fill('#auth-password', NEW);
    await page.click('#auth-submit');
    await page.waitForSelector('#panel-account:not([hidden])');
    await context.close();
  });

  /* =========================================================
     The fit profile, through its page, against /api/fit-profile
     ========================================================= */

  console.log('\nthe fit profile');

  /* Signs up through the real form, then follows the account page's
     own link to the fit profile. */
  async function profilePage(context, email) {
    const page = await context.newPage();
    await signUpThroughTheUI(page, { name: 'Ada', email, password: PASSWORD });
    await page.waitForSelector('#panel-account:not([hidden])');
    await page.click('#fit-profile-link');
    await page.waitForURL(/fit-profile\.html/);
    await page.waitForSelector('#profile-form:not([hidden])');
    return page;
  }

  async function addBrand(page, { brand, category, size, fit }) {
    await page.click('#add-brand');
    const row = page.locator('#brand-list > .brand-row').last();
    await row.locator('[data-part="brand"] input').fill(brand);
    if (category) await row.locator('[data-part="category"] select').selectOption(category);
    if (size) await row.locator('[data-part="size"] input').fill(size);
    if (fit) await row.locator('[data-part="fit"] select').selectOption(fit);
  }

  const savedProfile = async (email) => (await fitProfiles.read((await users.byEmail(email)).id)).profile;

  const saveAndWait = async (page) => {
    await page.click('#profile-save');
    await page.waitForFunction(() => document.getElementById('profile-save-state').textContent === 'Saved');
  };

  const waitForDeleted = (page) => page.waitForFunction(() => {
    const note = document.getElementById('profile-note');
    return !note.hidden && /deleted/.test(note.textContent);
  });

  await test('signed out, the fit profile page asks you to sign in and never asks for the profile', async () => {
    const context = await openContext();
    const page = await context.newPage();
    apiHits.length = 0;
    await open(page, 'fit-profile.html');
    await page.waitForSelector('#profile-signed-out:not([hidden])');
    assert.strictEqual(await page.$eval('#profile-form', (n) => n.hidden), true, 'no form for somebody signed out');
    assert.ok(await page.isVisible('#profile-account #pa-email'), 'an account can be made, or signed into, right here');
    assert.match(await page.textContent('#profile-signed-out'), /searching never needs an account/);
    assert.ok(!apiHits.includes('/api/fit-profile'), 'nothing to ask for without an account');
    await context.close();
  });

  await test('the account page leads to an empty fit profile, every part marked optional', async () => {
    const context = await openContext();
    const page = await profilePage(context, 'ada@e2e.test');

    assert.strictEqual(await page.locator('.optional-tag').count(), 3);
    assert.ok(await page.isVisible('#brand-empty'));
    assert.strictEqual(await page.$eval('input[name="unit"][value="in"]', (n) => n.checked), true, 'the unit is visibly chosen');
    assert.strictEqual(await page.$eval('#measure-chest', (n) => n.value), '');
    assert.strictEqual(await page.isVisible('#profile-delete-area'), false, 'nothing saved, so nothing to delete');
    for (const id of ['height-ft', 'height-in', 'measure-chest', 'measure-waist', 'measure-hip']) {
      const named = await page.$eval(`#${id}`, (n) => Boolean(n.labels && n.labels.length && n.labels[0].textContent.trim()));
      assert.ok(named, `#${id} has a label`);
    }
    await context.close();
  });

  await test('a profile is saved, survives a reload, and can be edited', async () => {
    const context = await openContext();
    const page = await profilePage(context, 'ada@e2e.test');

    await page.fill('#height-ft', '5');
    await page.fill('#height-in', '10');
    await page.fill('#measure-chest', '40');
    await addBrand(page, { brand: 'Uniqlo', category: 'hoodies', size: 'm', fit: 'about-right' });
    await addBrand(page, { brand: 'Champion', category: 'sweatshirts' });
    assert.strictEqual(await page.textContent('#profile-save-state'), 'Unsaved changes');
    await saveAndWait(page);

    const stored = await savedProfile('ada@e2e.test');
    assert.deepStrictEqual(stored.measurements, { unit: 'in', height: 70, chest: 40, waist: null, hip: null });
    assert.deepStrictEqual(stored.brandSizes, [
      { brand: 'Uniqlo', category: 'hoodies', size: 'M', fit: 'about-right' },
      { brand: 'Champion', category: 'sweatshirts', size: null, fit: null }
    ]);
    assert.deepStrictEqual(stored.fitPreferences, {});
    assert.strictEqual(await page.$eval('#brand-list .brand-row [data-part="size"] input', (n) => n.value), 'M',
      'the page shows what the server kept');

    await page.reload();
    await page.waitForSelector('#profile-form:not([hidden])');
    assert.strictEqual(await page.$eval('#height-ft', (n) => n.value), '5');
    assert.strictEqual(await page.$eval('#height-in', (n) => n.value), '10');
    assert.strictEqual(await page.$eval('#measure-chest', (n) => n.value), '40');
    assert.strictEqual(await page.locator('#brand-list > .brand-row').count(), 2);
    assert.strictEqual(await page.isVisible('#section-fit'), false, 'how a type should fit is asked on its own card, not twice');
    assert.ok(await page.isVisible('#profile-delete-area'));

    /* edit: a new chest, one brand fewer */
    await page.fill('#measure-chest', '41.5');
    await page.click('#brand-list > .brand-row:nth-child(2) [data-remove]');
    await saveAndWait(page);
    const edited = await savedProfile('ada@e2e.test');
    assert.strictEqual(edited.measurements.chest, 41.5);
    assert.deepStrictEqual(edited.brandSizes.map((e) => e.brand), ['Uniqlo']);
    await context.close();
  });

  await test('usual sizes and one type’s fit alone save, with no measurement at all', async () => {
    const context = await openContext();
    const page = await profilePage(context, 'ada@e2e.test');
    await addBrand(page, { brand: 'Gap', category: 'hoodies', size: 'S', fit: 'too-small' });
    await page.selectOption('#garment-add-select', 'sweatshirts');
    await page.click('#garment-add');
    await page.check('input[name="g-sweatshirts-goal"][value="oversized"]');
    await saveAndWait(page);

    const stored = await savedProfile('ada@e2e.test');
    assert.deepStrictEqual([stored.measurements.height, stored.measurements.chest], [null, null]);
    assert.deepStrictEqual(stored.brandSizes, [{ brand: 'Gap', category: 'hoodies', size: 'S', fit: 'too-small' }]);
    assert.strictEqual(stored.garments.sweatshirts.fitGoal, 'oversized');
    assert.strictEqual(stored.garments.sweatshirts.anchor, null, 'nothing else had to be answered');
    await context.close();
  });

  await test('an earlier per-category preferred fit is shown only to a profile that has one, kept, and can be cleared', async () => {
    const context = await openContext();
    const page = await profilePage(context, 'ada@e2e.test');
    assert.strictEqual(await page.isVisible('#section-fit'), false);
    const user = await users.byEmail('ada@e2e.test');
    await fitProfiles.save(user.id, { schemaVersion: 5, fitPreferences: { hoodies: 'relaxed' } });
    await page.reload();
    await page.waitForSelector('#profile-form:not([hidden])');
    assert.strictEqual(await page.isVisible('#section-fit'), true);
    assert.strictEqual(await page.$eval('input[name="pref-hoodies"][value="relaxed"]', (n) => n.checked), true);
    await page.fill('#measure-chest', '40');
    await saveAndWait(page);
    assert.deepStrictEqual((await savedProfile('ada@e2e.test')).fitPreferences, { hoodies: 'relaxed' }, 'kept through a save');
    await page.check('input[name="pref-hoodies"][value=""]');
    await saveAndWait(page);
    assert.deepStrictEqual((await savedProfile('ada@e2e.test')).fitPreferences, {});
    await context.close();
  });

  await test('a value in the wrong unit is caught before it is sent, and nothing is saved', async () => {
    const context = await openContext();
    const page = await profilePage(context, 'ada@e2e.test');

    await page.fill('#measure-chest', '102');
    await page.locator('#measure-chest').blur();
    await page.waitForSelector('#error-measurements-chest:not(:empty)');
    assert.match(await page.textContent('#error-measurements-chest'), /102 looks like centimetres/);
    assert.strictEqual(await page.getAttribute('#measure-chest', 'aria-invalid'), 'true');

    await page.click('#profile-save');
    await page.waitForSelector('#profile-form-error.show');
    assert.match(await page.textContent('#profile-form-error'), /Nothing was saved/);
    assert.strictEqual(await page.evaluate(() => document.activeElement.id), 'measure-chest', 'focus goes to the problem');
    assert.strictEqual(await savedProfile('ada@e2e.test'), null);
    await context.close();
  });

  await test('switching unit converts what was valid, keeps what was typed for the other unit, and says which', async () => {
    const context = await openContext();
    const page = await profilePage(context, 'ada@e2e.test');

    await page.fill('#height-ft', '5');
    await page.fill('#height-in', '10');
    await page.fill('#measure-chest', '102');
    await page.locator('#measure-chest').blur();
    await page.check('input[name="unit"][value="cm"]');

    assert.strictEqual(await page.$eval('#height-cm', (n) => n.value), '177.8');
    assert.strictEqual(await page.$eval('#measure-chest', (n) => n.value), '102');
    const said = await page.textContent('#unit-note');
    assert.match(said, /now in centimetres/);
    assert.match(said, /height 5 ft 10 in to 177.8 cm/);
    assert.match(said, /Left as you typed it: chest/);
    assert.strictEqual(await page.textContent('#error-measurements-chest'), '', 'valid as centimetres');
    assert.strictEqual(await page.isVisible('#height-ft'), false);
    assert.strictEqual((await page.textContent('[data-field="measurements.chest"] .measure-unit')).trim(), 'cm');

    await saveAndWait(page);
    const stored = await savedProfile('ada@e2e.test');
    assert.deepStrictEqual(stored.measurements, { unit: 'cm', height: 177.8, chest: 102, waist: null, hip: null });

    /* and back: both convert now, because both are valid */
    await page.check('input[name="unit"][value="in"]');
    assert.strictEqual(await page.$eval('#height-ft', (n) => n.value), '5');
    assert.strictEqual(await page.$eval('#height-in', (n) => n.value), '10');
    assert.strictEqual(await page.$eval('#measure-chest', (n) => n.value), '40.2');
    assert.strictEqual(await page.textContent('#profile-save-state'), 'Unsaved changes');
    await context.close();
  });

  await test('the same brand and category twice is flagged on the second row and not saved', async () => {
    const context = await openContext();
    const page = await profilePage(context, 'ada@e2e.test');
    await addBrand(page, { brand: 'Uniqlo', category: 'hoodies', size: 'M' });
    await addBrand(page, { brand: 'UNIQLO', category: 'hoodies', size: 'L' });
    await page.click('#profile-save');

    const second = page.locator('#brand-list > .brand-row').nth(1);
    await second.locator('[data-part="brand"] .profile-error:not(:empty)').waitFor();
    assert.match(await second.locator('[data-part="brand"] .profile-error').textContent(), /Uniqlo hoodies are already listed/);
    assert.strictEqual(await savedProfile('ada@e2e.test'), null);

    /* a different category is a different entry */
    await second.locator('[data-part="category"] select').selectOption('sweatshirts');
    await saveAndWait(page);
    assert.strictEqual((await savedProfile('ada@e2e.test')).brandSizes.length, 2);
    await context.close();
  });

  await test('deleting asks first, then removes the profile from the account', async () => {
    const context = await openContext();
    const page = await profilePage(context, 'ada@e2e.test');
    await page.fill('#measure-chest', '40');
    await saveAndWait(page);

    await page.click('#profile-delete');
    await page.waitForSelector('#delete-confirm:not([hidden])');
    await page.click('#delete-cancel');
    assert.ok(await savedProfile('ada@e2e.test'), 'keeping it keeps it');

    await page.click('#profile-delete');
    await page.click('#delete-confirm-yes');
    /* the note may already be on screen saying the store is not durable,
       so wait for what it says, not for it to appear */
    await waitForDeleted(page);
    assert.strictEqual(await savedProfile('ada@e2e.test'), null);
    assert.strictEqual(await page.$eval('#measure-chest', (n) => n.value), '');
    assert.strictEqual(await page.isVisible('#profile-delete-area'), false);

    await page.reload();
    await page.waitForSelector('#profile-form:not([hidden])');
    assert.strictEqual(await page.$eval('#measure-chest', (n) => n.value), '');
    await context.close();
  });

  await test('a profile that cannot be read is never shown as an empty form, and Try again recovers it', async () => {
    const context = await openContext();
    const page = await profilePage(context, 'ada@e2e.test');
    await page.fill('#measure-chest', '40');
    await saveAndWait(page);

    await page.route('**/api/fit-profile', (route) => (route.request().method() === 'GET'
      ? route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'Could not read your fit profile. Try again in a moment.' }) })
      : route.continue()));
    await page.reload();
    await page.waitForSelector('#profile-load-failed:not([hidden])');
    assert.strictEqual(await page.$eval('#profile-form', (n) => n.hidden), true, 'no empty form to save over the real one');
    assert.match(await page.textContent('#profile-load-error'), /Could not read/);

    await page.unroute('**/api/fit-profile');
    await page.click('#profile-retry');
    await page.waitForSelector('#profile-form:not([hidden])');
    assert.strictEqual(await page.$eval('#measure-chest', (n) => n.value), '40');
    await context.close();
  });

  await test('a save that fails keeps everything typed and says nothing was saved', async () => {
    const context = await openContext();
    const page = await profilePage(context, 'ada@e2e.test');
    await page.route('**/api/fit-profile', (route) => (route.request().method() === 'POST' ? route.abort() : route.continue()));
    await page.fill('#measure-chest', '40');
    await addBrand(page, { brand: 'Uniqlo', category: 'hoodies', size: 'M' });
    await page.click('#profile-save');
    await page.waitForSelector('#profile-form-error.show');
    assert.match(await page.textContent('#profile-form-error'), /Nothing was saved/);
    assert.strictEqual(await page.$eval('#measure-chest', (n) => n.value), '40');
    assert.strictEqual(await page.textContent('#profile-save-state'), 'Unsaved changes');
    assert.strictEqual(await page.$eval('#profile-save', (n) => n.disabled), false, 'the button comes back');

    await page.unroute('**/api/fit-profile');
    await saveAndWait(page);
    assert.strictEqual((await savedProfile('ada@e2e.test')).measurements.chest, 40);
    await context.close();
  });

  await test('another account opens its own empty profile, never the first one’s', async () => {
    const adaContext = await openContext();
    const ada = await profilePage(adaContext, 'ada@e2e.test');
    await ada.fill('#measure-chest', '40');
    await addBrand(ada, { brand: 'Uniqlo', category: 'hoodies', size: 'M' });
    await saveAndWait(ada);

    const bobContext = await openContext();
    const bob = await profilePage(bobContext, 'bob@e2e.test');
    assert.strictEqual(await bob.$eval('#measure-chest', (n) => n.value), '');
    assert.strictEqual(await bob.locator('#brand-list > .brand-row').count(), 0);
    await bob.fill('#measure-chest', '38');
    await saveAndWait(bob);

    assert.strictEqual((await savedProfile('ada@e2e.test')).measurements.chest, 40);
    assert.strictEqual((await savedProfile('bob@e2e.test')).measurements.chest, 38);
    await adaContext.close();
    await bobContext.close();
  });

  await test('nothing from the fit profile is kept in browser storage', async () => {
    const context = await openContext();
    const page = await profilePage(context, 'ada@e2e.test');
    await page.fill('#measure-chest', '43.3');
    await addBrand(page, { brand: 'Quillborough', category: 'hoodies', size: 'M' });
    await saveAndWait(page);
    const kept = await page.evaluate(() => JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage), document.cookie]));
    assert.ok(!/43\.3|Quillborough/.test(kept), `found in browser storage: ${kept}`);
    await context.close();
  });

  await test('the fit profile fits a phone, with no sideways scroll, and every control is reachable', async () => {
    const context = await openContext();
    const page = await profilePage(context, 'ada@e2e.test');
    await page.setViewportSize({ width: 360, height: 740 });
    await addBrand(page, { brand: 'Uniqlo', category: 'hoodies', size: 'M' });
    await page.fill('#measure-chest', '102');
    await page.locator('#measure-chest').blur();
    const width = await page.evaluate(() => document.documentElement.scrollWidth);
    assert.ok(width <= 360, `the page is ${width}px wide on a 360px screen`);
    const offscreen = await page.$$eval('#profile-form input:not([type="radio"]), #profile-form select, #profile-form button, #profile-form .choice',
      (ns) => ns.filter((n) => n.offsetParent && n.getBoundingClientRect().right > 360).map((n) => n.id || n.className));
    assert.deepStrictEqual(offscreen, []);
    await context.close();
  });

  /* =========================================================
     Shopping first, and the fit profile as the one place for sizing
     ========================================================= */

  console.log('\nshopping, and the fit profile it uses');

  /* Listings the stand-in product search answers with: one UNIQLO hoodie
     whose link carries its product code (so Fynd has its sizing), and
     two pieces Fynd has no measurements for. */
  const UQ_HOODIE_LISTING = { id: 'uq-hoodie', name: 'Sweat Pullover Hoodie', brand: 'UNIQLO', retailer: 'UNIQLO', price: 39.9, currency: 'USD',
    productUrl: 'https://www.uniqlo.com/us/en/products/E475378-000/00?colorDisplayCode=09', imageUrl: null };
  const LISTINGS = [
    UQ_HOODIE_LISTING,
    { id: 'gap-hoodie', name: 'Arch Logo Hoodie', brand: 'Gap', retailer: 'Gap', price: 49.95, currency: 'USD', productUrl: 'https://www.gap.com/browse/product.do?pid=1', imageUrl: null },
    { id: 'zara-tee', name: 'Boxy T-shirt', brand: 'Zara', retailer: 'Zara', price: 19.9, currency: 'USD', productUrl: 'https://www.zara.com/us/en/boxy-t-shirt-p1.html', imageUrl: null }
  ];

  /* The product search, answering with these listings, for this page:
     what the search finds is not what these tests are about, and the
     listings have to be ones whose links name a product. */
  const listingsFor = async (page) => {
    await page.route(`${ORIGIN}/api/search`, (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ source: 'openwebninja', products: LISTINGS }) }));
  };

  /* Signed in through the real account page. */
  async function signedIn(context, email) {
    const page = await context.newPage();
    await signUpThroughTheUI(page, { name: 'Ada', email, password: PASSWORD });
    await page.waitForSelector('#panel-account:not([hidden])');
    return page;
  }

  /* the results on screen now, not the ones fading out from the search before */
  const NOW = '.results-body:not(.results-leaving)';
  const panelState = async (page) => {
    await page.waitForSelector(`${NOW} .fit-panel:not([data-state="loading"])`);
    return page.$eval(`${NOW} .fit-panel`, (n) => n.dataset.state);
  };











  /* A garment of the shopper's own kept for the visit, as the page keeps one (sessionStorage
     'fynd:find-fit:reference', the fit profile's own shape) and restores on load. Find Fit no longer has
     a form to type a garment's measurements in: this fixture stands in for a garment kept with them
     (from an earlier visit), so the item side and the server's comparison can still be exercised. */
  const describe = async (page, g) => {
    await page.waitForSelector('#ff-reference .ffr-form, #ff-reference .ff-ref');
    const product = g.product ? (/^https?:\/\//i.test(g.product) ? { url: g.product } : { name: g.product }) : undefined;
    const anchor = Object.assign({ brand: g.brand || null, size: g.size }, product ? { product } : {},
      g.measurements ? { measurements: Object.assign({}, g.measurements) } : {},
      g.measurements && (g.construction === undefined ? 'set-in' : g.construction) ? { construction: g.construction === undefined ? 'set-in' : g.construction } : {});
    await page.evaluate((v) => sessionStorage.setItem('fynd:find-fit:reference', JSON.stringify(v)), { type: g.type, garment: { favorite: 'perfect', line: null, anchor } });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#ff-reference[data-visit="set"] .ff-ref--visit');
  };
  /* ---------- Find Fit: search and pick only ----------
     Find Fit has no measurement form in either step. A garment with measurements of its own exists
     only as one kept earlier (describe/keepVisit: the page's own sessionStorage shape, restored on
     load); everything a shopper does here is a search, a pick, a size pressed, Use, and an item found. */
  const MINE_CM = { unit: 'cm', chestWidth: 58, bodyLength: 68, shoulderWidth: 50, sleeveLength: 62 };
  const MY_HOODIE = { type: 'hoodies', size: 'L', brand: 'Carhartt', measurements: MINE_CM };
  /* this visit's garment with any anchor the fit profile's own shape allows (methods and alternates
     included), kept as the page keeps one */
  const keepVisit = async (page, type, anchor) => {
    await page.waitForSelector('#ff-reference .ffr-form, #ff-reference .ff-ref');
    await page.evaluate((v) => sessionStorage.setItem('fynd:find-fit:reference', JSON.stringify(v)), { type, garment: { favorite: 'perfect', line: null, anchor } });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#ff-reference[data-visit="set"] .ff-ref--visit');
  };
  /* everything Find Fit no longer has, in either step: a hand-entry link or area, a measurement field,
     a unit or method choice, the flat-lay cue, the item's form, the preview, the chest check and the
     request to measure more. (Paste Size Chart is step 2's, shut until a card or Use this item anyway
     opens it: checked on its own, below) */
  const NO_FORM = '#ffr-manual-link, #ffr-manual-area, #ffr-manual, #ffr-unit, #ffr-details, #ffr-construction, .ffr-cue, #ff-units-strip, input[name="ff-unit"], input[data-measure], #ff-manual, #ffc-form, select[id^="ffc-how-"], #ffp, .ffi-chest-input, #ff-measure-more input, #ffi-found .ffi-by-hand';
  const formCount = (page) => page.$$(NO_FORM).then((ns) => ns.length);
  const NO_MEASURING = /Enter 3 quick measurements|Enter measurements manually|Enter its measurements|Lay your garment flat|laid flat|measure it|Check your chest measurement/i;
  const UNAVAILABLE_SAID = 'No automatic size match yet';
  /* the one neutral line: [its words, how many sizes of any kind are drawn under it] */
  const noSize = async (page) => {
    await page.waitForSelector('#fit-compare[data-verdict="estimate-unavailable"]:not([hidden])', { timeout: 15000 });
    return page.$eval('#fit-compare', (c) => [c.querySelector('.fit-compare-title').textContent,
      c.querySelectorAll('.fit-compare-recommended, .ff-estimate-title, .fit-compare-closest, .fit-compare-mismatch, .ff-every, .ff-scale, .ff-dim').length]);
  };
  /* step 1 by search and pick: the product found by its code, then its size pressed — which keeps nothing */
  const pickOwned = async (page, query, code, size) => {
    await page.waitForSelector('#ffr-search');
    await page.fill('#ffr-search', query);
    await page.waitForSelector(`#ffr-suggest .ff-suggest-option[data-code="${code}"]`);
    await page.click(`#ffr-suggest .ff-suggest-option[data-code="${code}"]`);
    await page.waitForSelector(`#ffr-pick[data-status="ready"] .ffr-size-pill[data-size="${size}"]`);
    await page.click(`#ffr-pick .ffr-size-pill[data-size="${size}"]`);
  };
  /* step 2: the item picked from Fynd's list, by its code */
  const pickItem = async (page, query, code) => {
    await page.waitForSelector('#ffq-input');
    await page.fill('#ffq-input', query);
    await page.waitForSelector(`#ffq-list .ff-suggest-option[data-code="${code}"]`);
    await page.click(`#ffq-list .ff-suggest-option[data-code="${code}"]`);
    await page.waitForSelector('#ffi-found[data-state]:not([data-state="loading"])');
  };
  /* step 2's line naming the garment set against, or null while hidden */
  const againstNow = (page) => page.evaluate(() => (document.getElementById('ff-against').hidden ? null : document.getElementById('ff-against-text').textContent));
  const step2Open = (page) => page.waitForFunction(() => !document.getElementById('ff-step-target').hidden);
  /* the sizes a size pill can be: only those the fit profile keeps (no struck-through pill) */
  const keepableSizes = (list) => list.filter((x) => Schema.LETTER_SIZES.includes(({ '2XL': 'XXL', XXXL: '3XL' })[String(x).toUpperCase()] || String(x).toUpperCase()));
  const NIKE_FN3859 = 'nike-fn3859-club-pullover-fleece-hoodie-us';
  const CARHARTT_K121 = 'carhartt-k121-loose-fit-midweight-hoodie-us';
  const recordUrl = (id) => require('../api/_sizing/records').byId(id).product.url;
  /* The item, by its product link: UNIQLO's hoodie, one of Fynd's own records — compared garment to
     garment on the record path only where the test itself has the pair checked in memory (UQ_PAIR,
     as these tests always have); never typed. Its answer drawn: a size only on an OK decision. */
  const UQ_HOODIE_ID = 'uniqlo-e475378-sweat-pullover-hoodie-us';
  const compareItem = async (page) => {
    await itemByLink(page, UQ_HOODIE_LINK);
    await page.waitForSelector('#fit-compare:not([hidden]):not([data-verdict="loading"]) .fit-compare-title', { timeout: 15000 });
  };
  /* the record path's answer for the hoodie, as the server sent it */
  const hoodieAnswer = (page) => page.waitForResponse((r) => new RegExp(`product=${UQ_HOODIE_ID}&compare=1`).test(r.url()), { timeout: 15000 }).then((r) => r.json());

  await test('Find Fit, two steps: the garment you own first, by one search, then — only once it can be the reference — Next and the item; plain headings, no measurement form in either step, nothing chosen for the shopper, and one Compare button', async () => {
    const context = await openContext({ byHand: false });
    const page = await context.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await open(page, 'index.html');
    await page.waitForSelector('#ff-reference[data-state="signed-out"] #ffr-search');
    assert.strictEqual((await page.textContent('#find-fit-title')).trim(), 'Find the size closest to the clothes you love.');
    /* no garment kept yet: the lead names no kind */
    assert.strictEqual((await page.textContent('#find-fit .ff-lead')).trim(), 'Compare an item with one you already own.');
    /* two steps, the garment first: two plain titles, no questionnaire */
    assert.strictEqual(await page.$('.ff-step-kicker, .ff-step-num, .ff-columns, #ffr-add'), null);
    assert.deepStrictEqual(await page.$$eval('#ff-form .ff-step-title', (hs) => hs.map((h) => h.textContent.replace(/\s+/g, ' ').trim())), ['Step 1 · A garment you already own', 'Step 2 · The item you’re considering']);
    /* signing in, easy to find in the header: the account link says so while signed out — and nothing above the cards asks again */
    assert.strictEqual((await page.textContent('.nav-links a[href="account.html"]')).trim(), 'Sign in');
    assert.strictEqual(await page.isHidden('#ff-ref-account'), true);
    assert.ok(!/Saved a garment with Fynd before/.test(await page.textContent('body')));
    /* no word against the link before it is tried */
    assert.ok(!/not every shop/i.test(await page.textContent('body')));
    assert.strictEqual(await page.$('#ffi-link-hint'), null);
    /* what a shopper sees first: the garment's one search, and Next waiting. The item step and Compare sizes are not shown */
    /* Playwright's own visibility: a closed <details> keeps its content's boxes in some Chromium builds */
    const visibleNow = async () => {
      const out = [];
      for (const handle of await page.$$('#ff-form input:not([type=hidden]), #ff-form select')) if (await handle.isVisible()) out.push(await handle.getAttribute('id'));
      return out;
    };
    assert.deepStrictEqual(await visibleNow(), ['ffr-search']);
    assert.deepStrictEqual(await page.evaluate(() => [document.getElementById('ff-step-target').hidden, document.querySelector('.ff-action').hidden, document.getElementById('ff-next').disabled]), [true, true, true]);
    assert.strictEqual(await page.textContent('#ff-next-note'), 'Choose a garment you own and the size on its label.');
    assert.strictEqual(await page.getAttribute('#ffr-search', 'placeholder'), 'e.g. Uniqlo hoodie or Nike Club fleece');
    assert.strictEqual(await page.textContent('label[for="ffr-search"]'), 'Search a garment you own');
    assert.strictEqual(await page.$('#ffs, #ffs-q'), null, 'no live search box of its own: step 2 asks no paid search (Fynd’s list, the brand’s own site, a product link)');
    assert.strictEqual(await page.$('#ffq-live-go'), null, 'no Search shops in step 2');
    assert.strictEqual(await page.textContent('label[for="ffi-link"]'), 'Paste a product link');
    assert.strictEqual((await page.textContent('#ffi-link-go')).trim(), 'Check link');
    /* step 1: no measurement form — no hand-entry link or area, no unit choice, no field, no cue, no measuring words */
    assert.strictEqual(await formCount(page), 0, 'no measurement form in step 1');
    assert.deepStrictEqual(await page.evaluate(() => { const b = document.getElementById('ffi-chart-paste'); return [Boolean(b.closest('#ff-step-target')), b.hidden]; }), [true, true], 'the paste box is step 2’s, shut');
    assert.ok(!NO_MEASURING.test(await page.$eval('#ff-step-reference', (n) => n.innerText)), 'no measuring instruction');
    /* the item's ways in, once its step is open: the search, then one quiet product-link line — no "Compare any item" card, no paste or extension row */
    assert.deepStrictEqual(await matched(page, '#ffh, #ffh-title, #ffh-lead, #ffh-ext, .ffh-actions, #ffi-tools, #ffi-chart-toggle, #ffi-ext-link'), []);
    assert.strictEqual((await page.textContent('#ffi-ext-tip')).replace(/\s+/g, ' ').trim(), 'Or paste a product link');
    assert.strictEqual(await page.textContent('label[for="ffq-input"]'), 'Search for the item');
    /* the garment's kind: asked only for a product that doesn't say it — hidden, and not assumed */
    assert.deepStrictEqual([await page.isHidden('#ffr-type-field'), await page.inputValue('#ffr-type')], [true, '']);
    /* the primary actions: Use this garment (only with a product picked), Next (waiting) and Compare sizes (not shown yet) */
    assert.deepStrictEqual(await page.$$eval('#ff-form .btn-primary', (bs) => bs.map((b) => b.id)), ['ffr-use', 'ff-next', 'ff-submit']);
    assert.strictEqual(await page.isVisible('#ffr-use'), false, 'nothing to use before a product is picked');
    /* a garment kept with measurements Fynd can use (kept on an earlier visit): Next */
    await describe(page, MY_HOODIE);
    assert.deepStrictEqual(await page.evaluate(() => [document.getElementById('ff-next').disabled, document.getElementById('ff-step-target').hidden]), [false, true]);
    /* a hoodie kept: the lead says its family */
    assert.strictEqual((await page.textContent('#find-fit .ff-lead')).trim(), 'Compare a new hoodie or sweatshirt with one you already own.');
    await page.click('#ff-next');
    await page.waitForSelector('#ff-step-target:not([hidden])');
    assert.strictEqual(await page.isHidden('#ff-next-step'), true);
    assert.strictEqual(await page.isVisible('#ffq-input'), true);
    assert.ok(!/Compare any item|Paste a size chart|Chrome extension/.test(await page.$eval('#ff-step-target', (n) => n.innerText)), 'nothing visible promoting a paste or the extension');
    /* before any link is checked, Check link is the one primary action; Compare sizes waits */
    assert.strictEqual(await page.getAttribute('#ff-form', 'data-link-action'), 'primary');
    assert.strictEqual(await page.$eval('#ff-submit', (b) => b.classList.contains('is-waiting')), true);
    /* step 2: no measurement form either */
    assert.strictEqual(await formCount(page), 0, 'no measurement form in step 2');
    /* a link Fynd can't read: said so in its card — and no hand entry offered in its place; no size made up */
    await openLinkBox(page);
    await page.fill('#ffi-link', 'https://shop.example.com/products/heavy-hood');
    await page.press('#ffi-link', 'Enter');
    await page.waitForSelector('#ffi-found[data-state="unavailable"]');
    assert.strictEqual(await formCount(page), 0, 'no hand entry for an item a link can’t give');
    assert.deepStrictEqual(await noSize(page), [UNAVAILABLE_SAID, 0]);
    /* one readable column, the garment above the item, nothing sideways */
    const box = await page.evaluate(() => {
      const r = (id) => document.getElementById(id).getBoundingClientRect();
      return { ref: r('ff-step-reference'), item: r('ff-step-target'), flow: r('ff-form'), scroll: document.documentElement.scrollWidth - window.innerWidth };
    });
    assert.ok(box.ref.bottom <= box.item.top + 1 && Math.abs(box.ref.left - box.item.left) < 2, 'the garment, then the item, in one column');
    assert.ok(box.flow.width <= 1100 && box.flow.width >= 960, `one workspace wide (${box.flow.width})`);
    assert.ok(box.scroll <= 0, 'no sideways scroll');
    /* one Compare button, never offered for an item that can't be compared */
    assert.deepStrictEqual(await page.$$eval('#find-fit button[type="submit"]', (bs) => bs.map((b) => b.textContent.trim())), ['Compare sizes']);
    assert.strictEqual(await page.isHidden('.ff-action'), true);
    /* no brand browser or catalogue on the page */
    assert.strictEqual(await page.$('#fit-url, #fit-browser, #fit-brands, #fit-brand-dialog, #ff-suggest, #ff-check, #ff-picked, #fit-link-alt, #ffc-type'), null);
    assert.deepStrictEqual(await page.evaluate(() => [typeof window.FindFit, typeof window.BrandBrowser]), ['undefined', 'undefined']);
    assert.ok(!apiHits.includes('/api/size-recommendation (browse)'), 'no brand list asked for');
    await context.close();
  });

  /* ---------- the redesigned flow: Fynd does the measuring ---------- */
  const ZARA_HOODIE = 'https://www.zara.com/us/en/basic-heavyweight-hoodie-p00761810.html';
  /* UNIQLO's oversized hoodie: Fynd's unchecked copy of its chart measures the length and sleeve from the centre back and
     the shoulders across their broadest part — none of which depends on how the sleeves are attached, which a chart read
     from a page (a catalogue candidate) never takes from the shopper */
  const UQ_OVERSIZED = 'https://www.uniqlo.com/us/en/products/E471808-000/00';
  const OVERSIZED_SIZES = ['XXS', 'XS', 'S', 'M', 'L', 'XL', 'XXL', '3XL'];
  /* a hoodie measured the form's way, and the three other ways too ("measure more"), as UNIQLO's M measures */
  const MEASURED_EVERY_WAY = { brand: 'UNIQLO', size: 'L', construction: 'set-in', measurements: { unit: 'in', chestWidth: 24.75, bodyLength: 27, shoulderWidth: 22, sleeveLength: 25 }, methods: { registry: 1, chestWidth: 'flat-width-armpit-to-armpit', bodyLength: 'high-point-shoulder-to-hem', shoulderWidth: 'seam-to-seam', sleeveLength: 'shoulder-seam-to-cuff' },
    alternates: [{ dimension: 'bodyLength', method: 'center-back-to-hem', value: 28.25 }, { dimension: 'sleeveLength', method: 'center-back-to-cuff', value: 34.75 }, { dimension: 'shoulderWidth', method: 'broadest-part-of-shoulders', value: 23.25 }] };
  const UQ_HOODIE_LINK = 'https://www.uniqlo.com/us/en/products/E475378-000/00';
  /* Fynd's stored copies of these products aren't approved, so they are held on the card, never offered to confirm
     (assets/find-fit-item.js). These journeys are about the one-tick path, which a chart read from the product page
     itself (the extension's or the server's reading) still takes: the lookup's answer for that link is served as one,
     the same numbers with no record behind them — no record id, no category, read from the page, not verified */
  const asPageRead = (context, link) => context.route((u) => {
    const x = new URL(String(u));
    return /\/api\/size-recommendation$/.test(x.pathname) && x.searchParams.get('chart') === link;
  }, async (route) => {
    const c = (await (await route.fetch()).json()).chart;
    const read = { status: 'ok', product: c.product, retailer: c.retailer, source: c.source, sizes: c.sizes, verification: 'not-verified',
      charts: c.charts.map((x) => { const y = Object.assign({}, x, { origin: 'page-table', verification: 'not-verified' }); delete y.recordFrom; return y; }) };
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ chart: read }) });
  });
  const SHOULDER_WAY = { registry: 1, chestWidth: 'flat-width-armpit-to-armpit', bodyLength: 'high-point-shoulder-to-hem', shoulderWidth: 'seam-to-seam', sleeveLength: 'shoulder-seam-to-cuff' };
  const itemFound = (page) => page.waitForSelector('#ffi-found[data-state]:not([data-state="loading"])');
  const resultDone = (page) => page.waitForFunction(() => document.getElementById('fit-result').dataset.state === 'done', null, { timeout: 15000 });
  /* only the shopper's own changes count as manual inputs (assets/fit-metrics.js) */
  const lastEffort = (page) => page.evaluate(() => window.FyndMetrics.last());

  await test('a returning shopper: the saved hoodie is chosen for a hoodie, the T-shirt marked a different kind; a pasted link finds every size and the measurements, one tick confirms them, and every size is compared in one request — two manual inputs in all', async () => {
    const context = await openContext({ byHand: false });
    await asPageRead(context, UQ_OVERSIZED);
    const page = await signedIn(context, 'returning@e2e.test');
    const p = Schema.empty();
    p.garments = {
      hoodies: Object.assign(Schema.emptyGarment('hoodies'), { favorite: 'perfect', anchor: MEASURED_EVERY_WAY }),
      tshirts: Object.assign(Schema.emptyGarment('tshirts'), { favorite: 'perfect', anchor: { brand: 'Gap', size: 'M', construction: 'set-in', measurements: { unit: 'in', chestWidth: 21, bodyLength: 28 }, methods: { registry: 1, chestWidth: SHOULDER_WAY.chestWidth, bodyLength: SHOULDER_WAY.bodyLength } } })
    };
    await fitProfiles.save((await users.byEmail('returning@e2e.test')).id, p);
    const posted = [];
    page.on('request', (r) => { if (r.method() === 'POST' && /candidate=1/.test(r.url())) posted.push(r.postDataJSON()); });
    await open(page, 'index.html');
    /* read at once, shown with the garment step once there is an item to compare */
    await page.waitForSelector('#ff-reference[data-state="saved"]', { state: 'attached' });
    assert.strictEqual(await page.isVisible('#ffr-search'), false, 'a saved garment: no form to fill');
    assert.strictEqual((await page.textContent('.nav-links a[href="account.html"]')).trim(), 'Account', 'signed in: the header says Account');
    await openLinkBox(page);
    await page.fill('#ffi-link', UQ_OVERSIZED);
    await page.click('#ffi-link-go');
    await itemFound(page);
    /* found: the product, its sizes, read from the page and said so, the kind from its name — the one thing asked is the check */
    assert.strictEqual(await page.getAttribute('#ffi-found', 'data-state'), 'assisted');
    assert.deepStrictEqual([await page.textContent('#ffi-head .ffi-brand'), await page.textContent('#ffi-head .ffi-name')], ['UNIQLO', 'Sweat Oversized Pullover Hoodie']);
    assert.deepStrictEqual(await page.$$eval('#ffi-found .ffi-values tbody tr', (trs) => trs.map((tr) => tr.firstElementChild.textContent)), OVERSIZED_SIZES);
    assert.deepStrictEqual(await matched(page, '#ffi-found .ffi-sizes, #ffi-head .ffi-sizes'), [], 'no size labels that look clickable and do nothing');
    assert.strictEqual(await page.textContent('#ffi-found .ffi-status'), 'Fynd read the garment measurements for every size from the product page. Check them against the chart there, then compare.');
    assert.strictEqual(await page.$('#ffi-type'), null, 'the kind is not asked: its name says it');
    /* the saved hoodie chosen for it; the T-shirt can't be */
    assert.deepStrictEqual(await page.$$eval('#ff-reference .ff-ref', (ns) => ns.map((n) => [n.dataset.kind, n.dataset.chosen, n.dataset.other || ''])), [['hoodies', 'true', ''], ['tshirts', 'false', 'true']]);
    assert.strictEqual(await page.isDisabled('#ff-reference input[value="tshirts"]'), true);
    /* the saved garment in use, named with its kind beside it — one pill — and the lead saying its family */
    assert.deepStrictEqual(await page.$$eval('#ff-reference .ff-ref-summary--saved .ff-ref-name .ff-type-pill', (ns) => ns.map((n) => [n.textContent, n.dataset.type])), [['Hoodie', 'hoodies']]);
    assert.strictEqual((await page.textContent('#find-fit .ff-lead')).trim(), 'Compare a new hoodie or sweatshirt with one you already own.');
    assert.strictEqual(posted.length, 0, 'nothing compared before the check');
    assert.strictEqual(await page.getAttribute('#ff-submit', 'aria-disabled'), 'true');
    /* one primary at a time: a chart found, Check link steps back; Compare sizes stays inactive until the check */
    assert.deepStrictEqual(await page.evaluate(() => [document.getElementById('ff-form').dataset.linkAction, document.getElementById('ffi-link-go').textContent, document.getElementById('ff-submit').classList.contains('is-waiting')]), ['secondary', 'Check link', true]);
    /* the check, and nothing else: compared at once */
    await page.check('#ffi-confirm');
    await resultDone(page);
    assert.strictEqual(await page.getAttribute('#fit-compare', 'data-verdict'), 'recommended');
    assert.strictEqual((await page.textContent('#fit-compare .fit-compare-recommended')).trim(), 'Recommended size: M');
    /* one request: every size, the saved garment named by its kind — never sent */
    assert.strictEqual(posted.length, 1);
    assert.deepStrictEqual(Object.keys(posted[0]).sort(), ['chart', 'referenceType']);
    assert.strictEqual(posted[0].referenceType, 'hoodies');
    assert.deepStrictEqual(posted[0].chart.sizes.map((x) => x.size), OVERSIZED_SIZES);
    assert.ok(!('construction' in posted[0].chart), 'no construction is sent for the product: the page doesn’t give one, and the shopper’s is for their own garment');
    assert.strictEqual(posted[0].chart.sizes[1].provenance.chestWidth.source, 'page-table');
    /* the result: the size, why, each measurement — and every size folded beneath it */
    assert.match(await page.textContent('#fit-compare'), /the measurements read from the product page and confirmed by you, which Fynd hasn’t checked/);
    assert.match(await page.textContent('#fit-compare .ff-every summary'), /Every size beside your garment \(8\)/);
    assert.strictEqual(await page.$$eval('#fit-compare .ff-every tbody tr', (rs) => rs.length), 8);
    assert.deepStrictEqual(await lastEffort(page).then((x) => x.manualInputs), 2, 'the link and the check');
    /* after buying: how it fit, kept with this product's link, the size bought and the saved hoodie compared */
    assert.strictEqual(await page.isVisible('#ff-feedback summary'), true);
    await page.click('#ff-feedback summary');
    await page.waitForSelector('#ff-feedback form');
    assert.deepStrictEqual(await page.$$eval('#ff-feedback select option', (ns) => ns.map((o) => o.value)), OVERSIZED_SIZES);
    assert.strictEqual(await page.inputValue('#ff-feedback select'), 'M', 'the recommended size first');
    await page.check('#ff-feedback input[value="too-long"]');
    await page.check('#ff-feedback .fyf-consent input');
    await page.click('#ff-feedback .fyf-save');
    await page.waitForFunction(() => /Saved: how size M fit/.test(document.querySelector('#ff-feedback .fyf-status').textContent));
    const kept = (await require('../api/_fit-feedback').read((await users.byEmail('returning@e2e.test')).id)).entries;
    assert.strictEqual(kept.length, 1);
    assert.deepStrictEqual([kept[0].category, kept[0].sizeTried, kept[0].recommendedSize, kept[0].asExpected, kept[0].issues.join(), kept[0].referenceType, kept[0].reference.brand],
      ['hoodies', 'M', 'M', false, 'too-long', 'hoodies', 'UNIQLO']);
    assert.ok(/^https:\/\/www\.uniqlo\.com\/us\/en\/products\/E471808/.test(kept[0].product.url), kept[0].product.url);
    await context.close();
  });

  await test('garment types and the mismatch kept as before: a saved T-shirt alone is named “T-shirt”, the lead says T-shirts; a hoodie found as the item finds no saved garment of its kind — no stale pill, the lead neutral, the same explanation and Change opening the saved garments with Add another for a hoodie', async () => {
    const context = await openContext({ byHand: false });
    await asPageRead(context, UQ_OVERSIZED);
    const page = await signedIn(context, 'tees-only@e2e.test');
    const p = Schema.empty();
    p.garments = { tshirts: Object.assign(Schema.emptyGarment('tshirts'), { favorite: 'perfect', anchor: { brand: 'Gap', size: 'M', construction: 'set-in', measurements: { unit: 'cm', chestWidth: 52, shoulderWidth: 45, bodyLength: 70, sleeveLength: 21 }, methods: SHOULDER_WAY } }) };
    await fitProfiles.save((await users.byEmail('tees-only@e2e.test')).id, p);
    await open(page, 'index.html');
    await page.waitForSelector('#ff-reference[data-state="saved"] .ff-ref-summary--saved', { state: 'attached' });
    /* no item yet: the saved T-shirt is the garment, named with its kind */
    assert.deepStrictEqual(await page.$$eval('#ff-reference .ff-ref-summary--saved .ff-type-pill', (ns) => ns.map((n) => [n.textContent, n.dataset.type])), [['T-shirt', 'tshirts']]);
    assert.strictEqual((await page.textContent('#find-fit .ff-lead')).trim(), 'Compare a new T-shirt with one you already own.');
    assert.strictEqual(await page.textContent('#ffq-hint'), 'Best match: another T-shirt. Search by brand, product name, or style code — or paste a product link.');
    /* a hoodie as the item: none of the saved garments is of its family — the existing mismatch, unchanged */
    await openLinkBox(page);
    await page.fill('#ffi-link', UQ_OVERSIZED);
    await page.click('#ffi-link-go');
    await itemFound(page);
    await page.waitForFunction(() => /None of your saved garments is a hoodie or its kind\./.test(document.querySelector('#ff-reference .ff-ref-summary--saved .ff-ref-name').textContent));
    assert.deepStrictEqual(await matched(page, '#ff-reference .ff-ref-summary--saved .ff-ref-name .ff-type-pill'), [], 'no pill left from the T-shirt');
    assert.strictEqual((await page.textContent('#find-fit .ff-lead')).trim(), 'Compare an item with one you already own.');
    assert.strictEqual(await page.textContent('#ff-progress-garment'), 'Your garment: none of this kind saved');
    assert.strictEqual(await page.textContent('#ff-submit-note'), 'Your saved garments are a different kind from this item. Add one of its kind on your fit profile.');
    /* its one action, Change: the saved T-shirt marked a different kind, and Add another for a hoodie */
    await page.click('#ff-ref-manage');
    assert.strictEqual(await page.isVisible('#ff-ref-panel'), true);
    assert.deepStrictEqual(await page.$$eval('#ff-reference .ff-ref', (ns) => ns.map((n) => [n.dataset.kind, n.dataset.other || ''])), [['tshirts', 'true']]);
    assert.ok(await page.$('#ff-ref-panel a[href*="for=hoodies"]'), 'Add another: a hoodie, on the fit profile');
    await context.close();
  });

  await test('a first-time guest with a garment kept from an earlier visit (measured from the shoulder): the product’s link and one tick — compared on the server without pressing Compare; the chart measures the length and sleeve another way, so no size: one neutral line, and nothing asked to be measured', async () => {
    const context = await openContext({ byHand: false });
    const page = await context.newPage();
    const posted = [];
    page.on('request', (r) => { if (r.method() === 'POST' && /candidate=1/.test(r.url())) posted.push(r.postDataJSON()); });
    await open(page, 'index.html');
    await page.waitForSelector('#ff-reference .ffr-form');
    assert.strictEqual(await formCount(page), 0, 'nothing to type');
    await keepVisit(page, 'hoodies', { brand: null, size: 'L', construction: 'set-in', measurements: { unit: 'cm', chestWidth: 63, shoulderWidth: 54, bodyLength: 70.5, sleeveLength: 65 } });
    /* step 2: the item by its link, found, ticked */
    await asPageRead(context, UQ_OVERSIZED);
    await openLinkBox(page);
    await page.fill('#ffi-link', UQ_OVERSIZED);
    await page.click('#ffi-link-go');
    await itemFound(page);
    await page.check('#ffi-confirm');
    await resultDone(page);
    /* UNIQLO measures the length and sleeve from the centre back and the shoulders across their broadest part: too few in
       common with a garment measured from the shoulder — no size, said in one line; never a request to measure more */
    assert.strictEqual(posted.length, 1, 'compared once, on the server');
    assert.deepStrictEqual(posted[0].reference.garment.anchor.measurements, { unit: 'cm', chestWidth: 63, shoulderWidth: 54, bodyLength: 70.5, sleeveLength: 65 }, 'the garment as kept');
    assert.deepStrictEqual(await noSize(page), [UNAVAILABLE_SAID, 0]);
    assert.strictEqual(await formCount(page), 0, 'nothing asked to be measured');
    assert.strictEqual((await lastEffort(page)).manualInputs, 2, 'the shopper’s own inputs: the link and the tick');
    assert.match(await page.textContent('.ff-ref--visit'), /Kept for this visit\. Not saved to an account\./);
    /* "Bought it?" is offered only beside sizes the server compared: none here */
    assert.strictEqual(await page.isHidden('#ff-feedback'), true);
    await context.close();
  });

  await test('a product Fynd holds checked measurements for: found from its link and compared at once — nothing to check, nothing to type for the item — through the record path, every size', () => asChecked(UQ_PAIR, async () => {
    const context = await openContext({ byHand: false });
    const page = await context.newPage();
    const posted = [];
    page.on('request', (r) => { if (r.method() === 'POST' && /size-recommendation\?product=/.test(r.url())) posted.push({ url: r.url(), body: r.postDataJSON() }); });
    await open(page, 'index.html');
    /* step 1: a guest's garment with measurements of its own, kept from an earlier visit (Find Fit has no form to type them) */
    await page.waitForSelector('#ff-reference .ffr-form');
    await describe(page, { type: 'hoodies', size: 'L', brand: null, measurements: { unit: 'cm', chestWidth: 59, bodyLength: 68, shoulderWidth: 51, sleeveLength: 62 } });
    assert.strictEqual(posted.length, 0, 'nothing compared without an item');
    /* step 2: the item by its link */
    await openLinkBox(page);
    const lookups = [];
    page.on('request', (r) => { if (/size-recommendation\?chart=/.test(r.url())) lookups.push(r.url()); });
    await page.fill('#ffi-link', UQ_HOODIE_LINK);
    /* the shopper's own submit from the link box (Enter, the Check link action's key), straight after
       typing: the box also looks a whole address up by itself 600 ms after typing pauses, and may
       already have found the product and folded the box away by now (a slow machine) — either way the
       link is looked up once. A click on Check link here would race that lookup (see the regression
       test below) */
    await page.keyboard.press('Enter');
    await itemFound(page);
    assert.strictEqual(await page.getAttribute('#ffi-found', 'data-state'), 'automatic');
    assert.strictEqual(lookups.length, 1, 'the link looked up once');
    assert.match(await page.textContent('#ffi-found .ffi-status'), /checked garment measurements for every size\. Nothing to enter/);
    assert.strictEqual(await page.$('#ffi-confirm'), null, 'nothing to check');
    await resultDone(page);
    assert.strictEqual(posted.length, 1, 'compared at once, once');
    assert.match(posted[0].url, /\?product=uniqlo-e475378-sweat-pullover-hoodie-us&compare=1$/);
    assert.strictEqual(posted[0].body.reference.type, 'hoodies');
    /* the server's decision decides what is drawn: a recommended size only when it is OK, else one neutral line */
    const verdict = await page.getAttribute('#fit-compare', 'data-verdict');
    /* measured from the shoulder against a chart measured from the centre back: never OK, so the neutral line */
    assert.strictEqual(verdict, 'estimate-unavailable');
    assert.deepStrictEqual(await noSize(page), [UNAVAILABLE_SAID, 0]);
    /* "Bought it?" is offered only beside sizes the server compared: none here, so none */
    assert.strictEqual(await page.isHidden('#ff-feedback'), true);
    await context.close();
  }));

  await test('a link typed and Check link pressed race no more: the lookup that starts by itself once typing pauses and the shopper’s own Check link (pressed while it runs, or first) look the link up once, and the found product stands', () => asChecked(UQ_PAIR, async () => {
    for (const order of ['automatic first', 'Check link first']) {
      const context = await openContext({ byHand: false });
      const page = await context.newPage();
      /* the lookup's answer held until the shopper has acted, so the order is the test's, not the machine's speed */
      const held = [];
      const lookups = [];
      await page.route(/size-recommendation\?chart=/, (route) => { lookups.push(route.request().url()); held.push(route); });
      await page.clock.install();
      await open(page, 'index.html');
      await describe(page, MY_HOODIE);
      await openLinkBox(page);
      await page.fill('#ffi-link', UQ_HOODIE_LINK);
      if (order === 'automatic first') {
        /* typing pauses: the box looks the address up by itself; Check link, pressed while it runs, asks nothing more */
        await page.clock.runFor(700);
        await page.waitForSelector('#ffi-found[data-state="loading"]');
        assert.strictEqual((await page.textContent('#ffi-link-go')).trim(), 'Checking…');
        await page.click('#ffi-link-go');
      } else {
        /* Check link first: the pending lookup on a typing pause is cancelled, never a second one */
        await page.click('#ffi-link-go');
        await page.waitForSelector('#ffi-found[data-state="loading"]');
        await page.clock.runFor(700);
      }
      await page.waitForFunction(() => document.getElementById('ffi-found').dataset.state === 'loading');
      assert.strictEqual(lookups.length, 1, `${order}: one lookup while it runs`);
      held.splice(0).forEach((route) => route.continue());
      await itemFound(page);
      assert.strictEqual(await page.getAttribute('#ffi-found', 'data-state'), 'automatic', order);
      /* found: the link box folds away; nothing later looks the same link up again */
      assert.strictEqual(await page.isHidden('#ffi-link-box'), true, order);
      await page.clock.runFor(1000);
      assert.strictEqual(lookups.length, 1, `${order}: the found product is not looked up twice`);
      assert.strictEqual(await page.getAttribute('#ffi-found', 'data-state'), 'automatic', order);
      await context.close();
    }
  }));

  await test('a guest finds their own garment by pasting its link: the product named, its kind and brand filled, the size on its label the only question — and the item by its link', () => asChecked(UQ_PAIR, async () => {
    const context = await openContext({ byHand: false });
    const page = await context.newPage();
    await open(page, 'index.html');
    await page.waitForSelector('#ff-reference .ffr-form');
    await page.fill('#ffr-search', UQ_HOODIE_LINK);
    await page.keyboard.press('Enter');
    await page.waitForSelector('#ffr-held:not([hidden]):not([data-status="checking"])', { state: 'attached' });
    assert.strictEqual(await page.getAttribute('#ffr-held', 'data-status'), 'checked');
    assert.strictEqual(await page.isHidden('#ffr-type-field'), true, 'the kind isn’t asked');
    assert.strictEqual(await page.inputValue('#ffr-brand'), 'UNIQLO');
    /* its sizes, right under the search: only the ones Fynd's record lists — none made up — and of those only the ones
       the fit profile can keep: no struck-through pill, no warning */
    await page.waitForSelector('#ffr-pick[data-status="ready"] .ffr-size-pill');
    const recordSizes = require('../api/_sizing/records').byId('uniqlo-e475378-sweat-pullover-hoodie-us').sizes;
    assert.deepStrictEqual(await page.$$eval('#ffr-pick .ffr-size-pill', (bs) => bs.map((b) => b.dataset.size)), keepableSizes(recordSizes));
    assert.deepStrictEqual(await page.$$eval('#ffr-pick .ffr-size-pill[disabled]', (bs) => bs.length), 0);
    assert.strictEqual(await formCount(page), 0, 'the size on its label is the one question, asked by the pills');
    /* the size chosen keeps nothing; Use this garment keeps it, and step 2 opens at once naming it */
    await page.click('#ffr-pick .ffr-size-pill[data-size="M"]');
    assert.strictEqual(await page.getAttribute('#ff-reference', 'data-visit'), 'empty', 'a size chosen keeps nothing');
    await pressUse(page);
    await page.waitForSelector('#ff-reference[data-visit="set"] .ff-ref--visit');
    await step2Open(page);
    assert.match(await againstNow(page), /^Comparing against: UNIQLO .+ · Size M$/);
    await page.waitForFunction(() => document.activeElement && document.activeElement.id === 'ffq-input');
    assert.match(await page.textContent('.ff-ref--visit .ff-ref-name'), /^Your garment: UNIQLO Sweat Pullover Hoodie · Size /);
    assert.match(await page.textContent('.ff-ref--visit .ff-ref-size'), /^ · Size M/);
    assert.ok(!/✓/.test(await page.textContent('.ff-ref--visit')), 'no checkmark: choosing a garment checks nothing');
    /* Edit: the sizes again, M pressed; another size keeps it at once */
    await clickIn(page, '.ff-ref-edit');
    await page.waitForSelector('#ffr-pick .ffr-size-pill[aria-pressed="true"]');
    assert.strictEqual(await page.getAttribute('#ffr-pick .ffr-size-pill[aria-pressed="true"]', 'data-size'), 'M');
    await page.click('#ffr-pick .ffr-size-pill[data-size="L"]');
    await pressUse(page);
    await page.waitForSelector('#ff-reference[data-visit="set"] .ff-ref--visit');
    assert.match(await page.textContent('.ff-ref--visit .ff-ref-size'), /^ · Size L/);
    await context.close();
  }));

  await test('automatic: a pasted link looked up once and folded into a confirmation, a garment and its size picked, compared once without pressing Compare — Edit on either compares again with nothing stale, and a failed comparison is said and retried', () => asChecked(UQ_PAIR, async () => {
    const context = await openContext({ byHand: false });
    const page = await context.newPage();
    const charts = [];
    const compares = [];
    page.on('request', (r) => {
      if (/size-recommendation\?chart=/.test(r.url())) charts.push(r.url());
      if (/[?&]compare=1/.test(r.url())) compares.push(r.url());
    });
    await open(page, 'index.html');
    /* step 1: one of Fynd's checked products, then its size — kept; nothing compared yet */
    await page.waitForSelector('#ff-anchors:not([hidden]) .ff-anchor');
    await page.click('#ff-anchors .ff-anchor[data-id="uniqlo-e475377-sweatshirt-us"]');
    await page.waitForSelector('#ffr-pick[data-status="ready"]');
    assert.strictEqual(await page.isDisabled('#ff-next'), true, 'a garment without its size is not ready');
    await page.click('#ffr-pick .ffr-size-pill[data-size="L"]');
    await pressUse(page);
    await page.waitForSelector('#ff-reference[data-visit="set"] .ff-ref--visit');
    assert.match(await page.textContent('.ff-ref--visit .ff-ref-name'), /^Your garment: UNIQLO Sweatshirt · Size /);
    assert.strictEqual(compares.length, 0, 'no item yet: nothing compared');
    /* step 2, pasted: the paste and the input it brings ask once — then compared at once, once */
    await openLinkBox(page);
    await page.focus('#ffi-link');
    await page.evaluate(() => document.getElementById('ffi-link').dispatchEvent(new ClipboardEvent('paste', { bubbles: true })));
    await page.keyboard.insertText(UQ_HOODIE_LINK);
    await page.waitForSelector('#ffi-found[data-state="automatic"]');
    await page.waitForTimeout(900);
    assert.strictEqual(charts.length, 1, 'one lookup for one paste');
    /* found: the box folds into the product Fynd read, a checkmark and Edit */
    assert.strictEqual(await page.isHidden('#ffi-link-box'), true);
    assert.match(await page.textContent('#ffi-head .ffi-head'), /^[^✓]*UNIQLOSweat Pullover Hoodie.*Change item$/);
    assert.strictEqual(await page.isHidden('#ff-manual'), true, 'no hand entry offered for a link that worked');
    await resultDone(page);
    await page.waitForTimeout(500);
    assert.strictEqual(compares.length, 1, 'one comparison');
    assert.match(compares[0], /product=uniqlo-e475378-sweat-pullover-hoodie-us&compare=1/);
    /* Edit the item: the old result goes as soon as the link changes; the new one is compared once */
    await page.click('#ffi-edit');
    assert.strictEqual(await page.isVisible('#ffi-link'), true);
    await openLinkBox(page);
    await page.fill('#ffi-link', 'https://www.uniqlo.com/us/en/products/E475377-000/00');
    await page.waitForFunction(() => document.getElementById('fit-result').hidden);
    /* the item named once, in its own header — the result card doesn't repeat it */
    await page.waitForFunction(() => /^Sweatshirt$/.test((document.querySelector('#ffi-head .ffi-name') || {}).textContent || '') && document.getElementById('fit-result').dataset.state === 'done', null, { timeout: 15000 });
    assert.strictEqual(await page.$('#fit-result-product'), null, 'the result doesn’t repeat the item’s identity');
    await page.waitForTimeout(500);
    assert.strictEqual(charts.length, 2);
    assert.strictEqual(compares.length, 2);
    assert.match(compares[1], /product=uniqlo-e475377-sweatshirt-us&compare=1/);
    /* a comparison that fails: said so, never as a result, not retried by itself — Compare sizes tries again */
    let failOnce = true;
    await page.route(/[?&]compare=1/, (route) => {
      if (!failOnce) return route.continue();
      failOnce = false;
      return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'Could not work out a comparison. Try again in a moment.' }) });
    });
    await clickIn(page, '.ff-ref-edit');
    await page.click('#ffr-pick .ffr-size-pill[data-size="M"]');
    await pressUse(page);
    await page.waitForFunction(() => document.getElementById('fit-result').dataset.state === 'error', null, { timeout: 15000 });
    await page.waitForTimeout(800);
    assert.strictEqual(compares.length, 3, 'tried once, not again by itself');
    assert.strictEqual(await page.getAttribute('#fit-compare', 'data-verdict'), 'error');
    assert.strictEqual(await page.textContent('#ff-submit-note'), 'The comparison didn’t go through. Press Compare sizes to try again.');
    assert.strictEqual(await page.getAttribute('#ff-submit', 'aria-disabled'), 'false');
    await page.click('#ff-submit');
    await resultDone(page);
    assert.strictEqual(compares.length, 4);
    assert.strictEqual(await page.getAttribute('#fit-compare', 'data-verdict'), 'recommended');
    await context.close();
  }));

  /* ---------- the zero-friction workspace ---------- */
  const SAVED_KEY = 'fynd_saved_garment_v1';
  const pasteOnPage = (page, text) => page.evaluate((t) => {
    if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
    const dt = new DataTransfer();
    dt.setData('text/plain', t);
    const e = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt });
    document.body.dispatchEvent(e);
    return e.defaultPrevented;
  }, text);
  const pasteInto = (page, selector, text) => page.evaluate(([sel, t]) => {
    const n = document.querySelector(sel);
    n.focus();
    const dt = new DataTransfer();
    dt.setData('text/plain', t);
    const e = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt });
    n.dispatchEvent(e);
    return e.defaultPrevented;
  }, [selector, text]);

  await test('a desktop opens ready for a link: the box focused (a phone not), and a product link pasted anywhere on the page — never into a field — is looked up once', () => asChecked(UQ_PAIR, async () => {
    const context = await openContext({ byHand: false });
    const page = await context.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    const charts = [];
    page.on('request', (r) => { if (/size-recommendation\?chart=/.test(r.url())) charts.push(r.url()); });
    await open(page, 'index.html');
    /* pasted into the garment search (step 1): theirs, untouched */
    await page.waitForSelector('#ff-reference .ffr-form #ffr-search');
    assert.strictEqual(await pasteInto(page, '#ffr-search', UQ_HOODIE_LINK), false);
    /* step 1 kept; Next opens the item step with its search focused */
    await describe(page, MY_HOODIE);
    await toItem(page);
    assert.strictEqual(await page.evaluate(() => document.activeElement.id), 'ffq-input', 'a desktop: the item search focused');
    /* pasted into a textarea or a contenteditable: theirs, untouched */
    await page.evaluate(() => {
      const t = document.createElement('textarea'); t.id = 'test-ta'; document.body.append(t);
      const c = document.createElement('div'); c.id = 'test-ce'; c.contentEditable = 'true'; document.body.append(c);
    });
    assert.strictEqual(await pasteInto(page, '#test-ta', UQ_HOODIE_LINK), false);
    assert.strictEqual(await pasteInto(page, '#test-ce', UQ_HOODIE_LINK), false);
    /* words that aren't one link: left alone */
    assert.strictEqual(await pasteOnPage(page, 'a hoodie I like'), false);
    assert.strictEqual(await pasteOnPage(page, `${UQ_HOODIE_LINK} and more`), false);
    await page.waitForTimeout(800);
    assert.deepStrictEqual(charts, [], 'nothing looked up');
    assert.strictEqual(await page.inputValue('#ffi-link'), '');
    /* a link pasted on the page itself: the link box filled and looked up — once, however often it is pasted */
    assert.strictEqual(await pasteOnPage(page, `  ${UQ_HOODIE_LINK}\n`), true);
    await pasteOnPage(page, UQ_HOODIE_LINK);
    await page.waitForSelector('#ffi-found[data-state="automatic"]');
    await pasteOnPage(page, UQ_HOODIE_LINK);
    await page.waitForTimeout(900);
    assert.strictEqual(await page.inputValue('#ffi-link'), UQ_HOODIE_LINK);
    assert.strictEqual(charts.length, 1, 'one lookup');
    /* the confirmation: checkmark, name, sizes, Edit — the figures behind View measurements, opened by
       themselves because the server's answer for this pair gives no size (INSUFFICIENT_DATA: the garment
       measured from the shoulder, UNIQLO's record from the centre back) */
    assert.match(await page.textContent('#ffi-head .ffi-head'), /^[^✓]*UNIQLOSweat Pullover Hoodie.*Change item$/);
    assert.ok((await page.$$eval('#ffi-found .ffi-values tbody tr', (ls) => ls.length)) > 0);
    assert.strictEqual((await page.textContent('#ffi-details > summary')).trim(), 'View measurements');
    await page.waitForSelector('#fit-compare[data-verdict="estimate-unavailable"]:not([hidden])');
    assert.strictEqual(await page.$eval('#ffi-details', (d) => d.open), true);
    /* another product pasted: that one, at once */
    await pasteOnPage(page, 'https://www.uniqlo.com/us/en/products/E475377-000/00');
    await page.waitForFunction(() => /Sweatshirt/.test((document.querySelector('#ffi-head .ffi-name') || {}).textContent || ''));
    assert.strictEqual(charts.length, 2);
    /* the page-wide listener is removed with the page */
    await page.evaluate(() => window.FindFitItem.destroy());
    await pasteOnPage(page, UQ_HOODIE_LINK);
    await page.waitForTimeout(700);
    assert.strictEqual(charts.length, 2, 'removed: nothing more looked up');
    /* a phone: no focus taken */
    const phone = await context.newPage();
    await phone.setViewportSize({ width: 390, height: 844 });
    await open(phone, 'index.html');
    await phone.waitForSelector('#ff-reference .ffr-form', { state: 'attached' });
    assert.ok(!['ffi-link', 'ffq-input'].includes(await phone.evaluate(() => document.activeElement.id)), 'a narrow screen: no keyboard pushed up');
    await context.close();
  }));

  /* ---------- the closet: up to three garments on this device ---------- */
  const CLOSET_KEY = 'fynd_closet_v2';
  const CLOSET_IDS = UQ_PAIR.concat(['zara-00761350-basic-relaxed-fit-hoodie-us', 'zara-00761810-basic-heavyweight-hoodie-us', 'uniqlo-e471808-sweat-oversized-pullover-hoodie-us', 'zara-08054370-compact-boxy-fit-hoodie-us']);
  const UQ_CREW = 'https://www.uniqlo.com/us/en/products/E475377-000/00';
  const ZR_RELAXED = 'https://www.zara.com/us/en/basic-relaxed-fit-hoodie-p00761350.html';
  const ZR_HEAVY = 'https://www.zara.com/us/en/basic-heavyweight-hoodie-p00761810.html';
  // UQ_OVERSIZED: declared with the link-flow tests above
  const ZARA_BOXY = 'https://www.zara.com/us/en/compact-boxy-fit-hoodie-p08054370.html';
  const ITEM_KEYS = ['brand', 'brandId', 'code', 'id', 'line', 'name', 'problem', 'recordId', 'savedAt', 'size', 'status', 'type', 'url', 'validatedAt'];
  const closetOf = (page) => page.evaluate((k) => JSON.parse(localStorage.getItem(k)), CLOSET_KEY);
  const watchSizing = (page) => {
    const seen = { checks: [], compares: [] };
    page.on('request', (r) => {
      if (/size-recommendation\?check=1/.test(r.url())) seen.checks.push(r.url());
      if (/[?&]compare=1/.test(r.url())) seen.compares.push(r.postDataJSON());
    });
    return seen;
  };
  const comparedWith = (b) => [b.reference.garment.anchor.product && b.reference.garment.anchor.product.url, b.reference.garment.anchor.size];
  const until = async (fn, what, ms) => {
    const end = Date.now() + (ms || 15000);
    while (!(await fn())) {
      if (Date.now() > end) throw new Error(`timed out: ${what}`);
      await new Promise((r) => setTimeout(r, 100));
    }
  };
  const pickAnchor = async (page, id, size) => {
    await page.click(`#ff-anchors .ff-anchor[data-id="${id}"]`);
    await page.click(`#ffr-pick .ffr-size-pill[data-size="${size}"]`);
    await pressUse(page);
  };
  const stored = (id, url, brand, name, type, size, extra) => Object.assign({ id, url, brandId: null, code: null, name, brand, type, line: 'men', size, savedAt: '2026-11-01T10:00:00.000Z', validatedAt: null, status: 'ok', problem: null }, extra || {});
  /* a page whose device holds these values before Fynd loads (written once per tab) */
  const seededPage = async (context, values, setup) => {
    const page = await context.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript((v) => {
      if (sessionStorage.getItem('seeded')) return;
      sessionStorage.setItem('seeded', '1');
      Object.entries(v).forEach(([k, x]) => localStorage.setItem(k, x));
    }, values);
    const seen = watchSizing(page);
    if (setup) await setup(page);
    await open(page, 'index.html');
    return { page, seen };
  };

  await test('the garment remembered on this device: picked by keyboard, put in the closet without measurements, restored next visit only after Fynd checks it again — then a pasted link is compared once; Remove empties the closet', () => asChecked(UQ_PAIR, async () => {
    const context = await openContext({ byHand: false });
    const page = await context.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await open(page, 'index.html');
    await page.waitForSelector('#ff-reference .ffr-form #ffr-search');
    /* found by keyboard: words, the arrow, Enter — then a size by the arrows and Enter */
    await page.click('#ffr-search');
    await page.keyboard.type('uniqlo sweatshirt');
    await page.waitForSelector('#ffr-suggest-box[data-state="ready"] #ffr-suggest-0');
    const firstName = await page.textContent('#ffr-suggest-0 .ff-suggest-name');
    await page.keyboard.press('ArrowDown');
    assert.strictEqual(await page.getAttribute('#ffr-search', 'aria-activedescendant'), 'ffr-suggest-0');
    await page.keyboard.press('Enter');
    await page.waitForSelector('#ffr-pick[data-status="ready"] .ffr-size-pill');
    assert.match(await page.inputValue('#ffr-search'), new RegExp(firstName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    await page.focus('#ffr-pick .ffr-size-pill[data-size="XS"]');
    for (let i = 0; i < 3; i += 1) await page.keyboard.press('ArrowRight');
    assert.strictEqual(await page.evaluate(() => document.activeElement.dataset.size), 'L');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Enter');
    assert.strictEqual(await page.getAttribute('#ffr-pick .ffr-size-pill[aria-pressed="true"]', 'data-size'), 'L');
    await pressUse(page);
    await page.waitForSelector('#ff-reference[data-visit="set"] .ff-ref--visit[data-remembered="true"]');
    /* in the closet: what identifies it and the size — never a measurement — and the default */
    const closet = await closetOf(page);
    assert.strictEqual(closet.v, 2);
    assert.strictEqual(closet.items.length, 1);
    assert.deepStrictEqual(Object.keys(closet.items[0]).sort(), ITEM_KEYS);
    assert.deepStrictEqual([closet.items[0].url, closet.items[0].size, closet.items[0].type, closet.items[0].status], [UQ_CREW, 'L', 'sweatshirts', 'ok']);
    assert.strictEqual(closet.activeId, closet.items[0].id);
    assert.strictEqual(await page.evaluate((k) => localStorage.getItem(k), SAVED_KEY), null, 'nothing written under the v1 key');
    assert.match(await page.textContent('.ff-ref--visit .ff-ref-name'), /^Your garment: UNIQLO Sweatshirt · Size L/);
    assert.match(await page.textContent('.ff-ref--visit'), /Remembered on this device\. Not saved to an account\./);
    assert.deepStrictEqual(await page.$$eval('.ff-ref--visit .ff-ref-actions button', (bs) => bs.map((b) => b.textContent)), ['Change garment or size', 'Remove']);
    assert.strictEqual(await page.textContent('.ff-ref--visit .ff-ref-default-mark'), 'Your default garment');
    /* the panel holding them is closed until Change opens it */
    assert.deepStrictEqual([await page.isHidden('#ff-ref-panel'), await page.getAttribute('#ff-ref-manage', 'aria-expanded')], [true, 'false']);
    /* the next visit (a new tab: this tab's own memory empty) */
    const next = await context.newPage();
    await next.setViewportSize({ width: 1440, height: 900 });
    const seen = watchSizing(next);
    await open(next, 'index.html');
    /* restored before any item; shown with the garment step once there is one */
    await next.waitForSelector('#ff-reference[data-restore="restored"] .ff-ref--visit[data-remembered="true"]', { state: 'attached' });
    assert.strictEqual(await next.isVisible('#ff-step-reference'), true, 'step 1, with the remembered garment');
    assert.strictEqual(seen.checks.length, 1, 'checked again with the server before it is used');
    assert.match(await next.textContent('.ff-ref--visit .ff-ref-name'), /^Your garment: UNIQLO Sweatshirt · Size L/);
    assert.match(await next.textContent('.ff-ref--visit .ff-ref-held'), /Fynd holds checked garment measurements for this product/);
    assert.ok((await closetOf(next)).items[0].validatedAt, 'its check recorded');
    assert.strictEqual(seen.compares.length, 0, 'no item yet: nothing compared');
    /* checked again, it can be the reference: Next, then paste the item anywhere: compared once */
    await toItem(next);
    await pasteOnPage(next, UQ_HOODIE_LINK);
    await resultDone(next);
    await next.waitForTimeout(600);
    assert.strictEqual(seen.compares.length, 1);
    assert.strictEqual(await next.getAttribute('#fit-compare', 'data-verdict'), 'recommended');
    assert.match(await next.textContent('#fit-compare'), /Sweatshirt, size L/);
    /* the same link pasted again: nothing new */
    await pasteOnPage(next, UQ_HOODIE_LINK);
    await next.waitForTimeout(800);
    assert.strictEqual(seen.compares.length, 1, 'no second comparison');
    /* Remove: out of the closet on this device too */
    await clickIn(next, '.ff-ref-remove');
    await next.waitForSelector('#ff-reference[data-visit="empty"] .ffr-form');
    assert.deepStrictEqual(await closetOf(next), { v: 2, activeId: null, items: [], migratedFrom: null });
    assert.strictEqual(await next.$('#ff-closet'), null);
    await next.waitForFunction(() => document.getElementById('fit-result').hidden, null, { timeout: 4000 });
    await context.close();
  }));

  await test('the closet: the first garment saved as the default, a second and third added, one click switches and compares once, a new default set, an inactive one removed, the default removed hands on to the next, and an empty closet is a plain search again', () => asChecked(CLOSET_IDS, async () => {
    const context = await openContext({ byHand: false });
    const page = await context.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    const seen = watchSizing(page);
    await open(page, 'index.html');
    await page.waitForSelector('#ff-anchors:not([hidden]) .ff-anchor', { state: 'attached' });
    assert.strictEqual(await page.$('#ff-closet'), null, 'an empty closet: nothing drawn');
    assert.strictEqual(await page.evaluate((k) => localStorage.getItem(k), CLOSET_KEY), null);
    /* the first: saved, the default, in use — then Next and the item, compared once */
    await pickAnchor(page, 'uniqlo-e475377-sweatshirt-us', 'L');
    await page.waitForSelector('#ff-reference[data-visit="set"] .ff-ref--visit[data-remembered="true"]');
    assert.strictEqual(seen.compares.length, 0, 'step 1 alone: nothing compared');
    await toItem(page);
    await pasteOnPage(page, UQ_HOODIE_LINK);
    await page.waitForSelector('#ffi-found[data-state="automatic"]');
    await until(() => seen.compares.length === 1, 'first comparison');
    let closet = await closetOf(page);
    assert.strictEqual(closet.items.length, 1);
    const uq = closet.items[0].id;
    assert.match(uq, /^g_[a-z0-9]+$/);
    assert.strictEqual(closet.activeId, uq);
    assert.strictEqual(await page.getAttribute(`.ff-closet-item[data-id="${uq}"]`, 'data-default'), 'true');
    assert.strictEqual(await page.getAttribute(`.ff-closet-item[data-id="${uq}"] .ff-closet-use`, 'aria-pressed'), 'true');
    assert.strictEqual(await page.textContent(`.ff-closet-item[data-id="${uq}"] .ff-closet-badge`), 'Default');
    /* a second and a third: added, used, the default unchanged */
    await clickIn(page, '.ff-closet-add');
    await pickAnchor(page, 'zara-00761350-basic-relaxed-fit-hoodie-us', 'M');
    await until(() => seen.compares.length === 2, 'second comparison');
    await clickIn(page, '.ff-closet-add');
    await pickAnchor(page, 'zara-00761810-basic-heavyweight-hoodie-us', 'L');
    await until(() => seen.compares.length === 3, 'third comparison');
    closet = await closetOf(page);
    assert.deepStrictEqual(closet.items.map((i) => [i.url, i.size]), [[UQ_CREW, 'L'], [ZR_RELAXED, 'M'], [ZR_HEAVY, 'L']]);
    assert.strictEqual(closet.activeId, uq, 'the first stays the default');
    const [, relaxed, heavy] = closet.items.map((i) => i.id);
    assert.strictEqual(await page.textContent('.ff-closet-add'), 'Use a different garment', 'full: no Add another');
    assert.match(await page.textContent('#ff-closet'), /3 of 3/);
    assert.deepStrictEqual(seen.compares.map(comparedWith), [[UQ_CREW, 'L'], [ZR_RELAXED, 'M'], [ZR_HEAVY, 'L']]);
    /* one click: checked again once, then compared once against the item */
    const checks = seen.checks.length;
    await clickIn(page, `.ff-closet-item[data-id="${uq}"] .ff-closet-use`);
    await until(() => seen.compares.length === 4, 'compared after switching');
    assert.strictEqual(seen.checks.length, checks + 1);
    assert.deepStrictEqual(comparedWith(seen.compares[3]), [UQ_CREW, 'L']);
    await resultDone(page);
    assert.match(await page.textContent('#fit-compare'), /Sweatshirt, size L/);
    /* the one in use clicked again: nothing asked, nothing compared */
    await clickIn(page, `.ff-closet-item[data-id="${uq}"] .ff-closet-use`);
    await page.waitForTimeout(800);
    assert.deepStrictEqual([seen.checks.length, seen.compares.length], [checks + 1, 4]);
    /* Set as default */
    await clickIn(page, `.ff-closet-item[data-id="${relaxed}"] .ff-closet-use`);
    await until(() => seen.compares.length === 5, 'compared after the second switch');
    await page.waitForSelector('.ff-ref-default', { state: 'attached' });
    await clickIn(page, '.ff-ref-default');
    await page.waitForSelector(`.ff-closet-item[data-id="${relaxed}"][data-default="true"]`, { state: 'attached' });
    assert.strictEqual((await closetOf(page)).activeId, relaxed);
    assert.strictEqual(await page.$('.ff-ref-default'), null, 'the default needs no Set as default');
    /* an inactive one removed: the one in use stays, nothing compared */
    await clickIn(page, `.ff-closet-item[data-id="${heavy}"] .ff-closet-remove`);
    await page.waitForTimeout(600);
    closet = await closetOf(page);
    assert.deepStrictEqual(closet.items.map((i) => i.id), [uq, relaxed]);
    assert.strictEqual(await page.getAttribute(`.ff-closet-item[data-id="${relaxed}"] .ff-closet-use`, 'aria-pressed'), 'true');
    assert.strictEqual(seen.compares.length, 5);
    assert.strictEqual(await page.textContent('.ff-closet-add'), '+ Add another', 'room again');
    /* the default, in use, removed: the first remaining becomes the default and is used */
    await clickIn(page, '.ff-ref--visit .ff-ref-remove');
    await until(() => seen.compares.length === 6, 'compared with the next garment');
    assert.deepStrictEqual(comparedWith(seen.compares[5]), [UQ_CREW, 'L']);
    closet = await closetOf(page);
    assert.deepStrictEqual([closet.items.map((i) => i.id), closet.activeId], [[uq], uq]);
    /* the last removed: an empty closet, the search again */
    await clickIn(page, '.ff-ref--visit .ff-ref-remove');
    await page.waitForSelector('#ff-reference[data-visit="empty"] .ffr-form');
    assert.deepStrictEqual(await closetOf(page), { v: 2, activeId: null, items: [], migratedFrom: null });
    assert.strictEqual(await page.$('#ff-closet'), null);
    await page.waitForTimeout(600);
    assert.strictEqual(seen.compares.length, 6, 'nothing compared without a garment');
    await context.close();
  }));

  await test('one garment is one product in one size: the same product in another size is saved beside it, never over it; the very same garment again adds nothing; a garment sold as Not sure stays in the closet', () => asChecked(CLOSET_IDS, async () => {
    const context = await openContext({ byHand: false });
    const page = await context.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await open(page, 'index.html');
    await page.waitForSelector('#ff-anchors:not([hidden]) .ff-anchor');
    /* sold as "Not sure" (the form's own choice), then its size picked */
    await page.click('#ff-anchors .ff-anchor[data-id="uniqlo-e475377-sweatshirt-us"]');
    await page.evaluate(() => { document.getElementById('ffr-line').value = 'not-sure'; });
    await page.click('#ffr-pick .ffr-size-pill[data-size="L"]');
    await pressUse(page);
    await page.waitForSelector('.ff-ref--visit[data-remembered="true"]');
    let first = (await closetOf(page)).items[0];
    assert.deepStrictEqual([first.url, first.size, first.line], [UQ_CREW, 'L', 'not-sure']);
    /* read back on another visit: kept, not dropped */
    const check = await context.newPage();
    await open(check, 'index.html');
    await check.waitForSelector('#ff-reference[data-restore="restored"]', { state: 'attached' });
    assert.deepStrictEqual((await closetOf(check)).items.map((i) => [i.id, i.line]), [[first.id, 'not-sure']]);
    await check.close();
    first = (await closetOf(page)).items[0];
    /* the same product in M: a second garment, L untouched */
    await clickIn(page, '.ff-closet-add');
    await pickAnchor(page, 'uniqlo-e475377-sweatshirt-us', 'M');
    await page.waitForSelector('.ff-closet-item:nth-child(2) .ff-closet-use[aria-pressed="true"]', { state: 'attached' });
    let closet = await closetOf(page);
    assert.deepStrictEqual(closet.items.map((i) => [i.url, i.size]), [[UQ_CREW, 'L'], [UQ_CREW, 'M']]);
    assert.deepStrictEqual(closet.items[0], first, 'L kept exactly as it was');
    assert.notStrictEqual(closet.items[1].id, first.id);
    assert.strictEqual(closet.activeId, first.id);
    /* the very same garment (L) picked again: no third entry — that entry refreshed with what the form says now */
    await clickIn(page, '.ff-closet-add');
    await pickAnchor(page, 'uniqlo-e475377-sweatshirt-us', 'L');
    await page.waitForSelector(`.ff-closet-item[data-id="${first.id}"] .ff-closet-use[aria-pressed="true"]`, { state: 'attached' });
    closet = await closetOf(page);
    assert.deepStrictEqual(closet.items.map((i) => [i.id, i.size]), [[first.id, 'L'], [closet.items[1].id, 'M']]);
    /* the next visit: both read back, neither dropped */
    const next = await context.newPage();
    await next.setViewportSize({ width: 1440, height: 900 });
    await open(next, 'index.html');
    await next.waitForSelector('#ff-reference[data-restore="restored"]', { state: 'attached' });
    assert.deepStrictEqual((await closetOf(next)).items.map((i) => [i.size, i.line]), [['L', 'men'], ['M', 'men']]);
    assert.strictEqual(await next.$$eval('.ff-closet-item', (ls) => ls.length), 2);
    await context.close();
  }));

  await test('one reference line, one item header, one result: the garment in use is said once with Change, its closet and every action behind a closed panel (keyboard, Escape, focus); a saved garment needing an update is said beside Change; step 2 folds its search once the item is found, Change item reopens it, Cancel or Escape goes back, another item replaces it; the result sits between the item’s header and its chart', () => asChecked(CLOSET_IDS, async () => {
    const context = await openContext({ byHand: false });
    const three = { v: 2, activeId: 'g_aaaa1111', migratedFrom: null, items: [
      stored('g_aaaa1111', UQ_CREW, 'UNIQLO', 'Sweatshirt', 'sweatshirts', 'L'),
      stored('g_bbbb2222', ZR_RELAXED, 'Zara', 'BASIC RELAXED FIT HOODIE', 'hoodies', 'M'),
      Object.assign(stored('g_cccc3333', ZR_HEAVY, 'Zara', 'BASIC HEAVYWEIGHT HOODIE', 'hoodies', 'L'), { status: 'needs-update', problem: 'Size L isn’t listed for this product any more.' })] };
    const { page, seen } = await seededPage(context, { [CLOSET_KEY]: JSON.stringify(three) });
    await page.waitForSelector('#ff-reference[data-restore="restored"]', { state: 'attached' });

    /* 1: the garment in use, once — one line, no checkmark, nothing else about it in view */
    assert.strictEqual(await page.$$eval('#ff-step-reference .ff-ref-summary', (ns) => ns.length), 1);
    /* the garment, then its kind in one pill beside it */
    assert.strictEqual((await page.textContent('#ff-reference .ff-ref-summary .ff-ref-name')).trim(), 'Your garment: UNIQLO Sweatshirt · Size L · men’s Sweatshirt');
    assert.deepStrictEqual(await page.$$eval('#ff-step-reference .ff-type-pill', (ns) => ns.filter((n) => n.offsetParent).map((n) => n.textContent)), ['Sweatshirt'], 'its kind said once');
    const seenText = await page.$eval('#ff-step-reference', (s) => s.innerText);
    assert.strictEqual(seenText.split('UNIQLO Sweatshirt').length - 1, 1, `the garment said once: ${seenText}`);
    assert.strictEqual(seenText.split('Sweatshirt').length - 1, 2, `its name and its kind, nothing more: ${seenText}`);
    assert.ok(!/✓/.test(seenText), 'no checkmark: choosing a garment checks nothing');
    /* a saved garment needing an update is never hidden: said beside Change */
    assert.strictEqual(await page.textContent('#ff-reference .ff-ref-attention'), '1 saved garment needs an update');

    /* 2: the panel closed by default, nothing in it reachable by Tab; every action inside it */
    assert.deepStrictEqual([await page.getAttribute('#ff-ref-manage', 'aria-expanded'), await page.getAttribute('#ff-ref-manage', 'aria-controls'), await page.isHidden('#ff-ref-panel')], ['false', 'ff-ref-panel', true]);
    assert.ok(await page.$eval('#ff-closet', (c) => Boolean(c.closest('#ff-ref-panel'))), 'the closet lives in the panel');
    await page.focus('#ff-ref-manage');
    await page.keyboard.press('Tab');
    assert.strictEqual(await page.evaluate(() => Boolean(document.activeElement.closest('#ff-ref-panel'))), false, 'hidden controls are not focusable');
    await page.focus('#ff-ref-manage');
    await page.keyboard.press('Enter');
    assert.deepStrictEqual([await page.getAttribute('#ff-ref-manage', 'aria-expanded'), await page.isVisible('#ff-ref-panel')], ['true', true]);
    const panel = await page.$eval('#ff-ref-panel', (p) => ({
      count: p.querySelector('.ff-closet-count').textContent,
      use: [...p.querySelectorAll('.ff-closet-use')].map((b) => [b.closest('li').dataset.id, b.getAttribute('aria-pressed')]),
      flags: [...p.querySelectorAll('.ff-closet-flag')].map((f) => [f.closest('li').dataset.id, f.textContent]),
      update: [...p.querySelectorAll('.ff-closet-update')].map((b) => b.closest('li').dataset.id),
      remove: p.querySelectorAll('.ff-closet-remove').length,
      add: (p.querySelector('.ff-closet-add') || {}).textContent || null,
      actions: [...p.querySelectorAll('.ff-ref-actions button')].map((b) => b.textContent),
      mark: (p.querySelector('.ff-ref-default-mark') || {}).textContent || null,
      status: p.querySelector('.ff-ref-status').textContent
    }));
    assert.deepStrictEqual(panel, {
      count: ' · 3 of 3, on this device',
      use: [['g_aaaa1111', 'true'], ['g_bbbb2222', 'false'], ['g_cccc3333', 'false']],
      flags: [['g_cccc3333', 'Needs update']],
      update: ['g_cccc3333'],
      remove: 3,
      add: 'Use a different garment',
      actions: ['Change garment or size', 'Remove'],
      mark: 'Your default garment',
      status: 'Remembered on this device. Not saved to an account.'
    });
    /* Escape closes it, focus back on Change */
    await page.focus('#ff-ref-panel .ff-closet-use');
    await page.keyboard.press('Escape');
    assert.deepStrictEqual([await page.isHidden('#ff-ref-panel'), await page.getAttribute('#ff-ref-manage', 'aria-expanded'), await page.evaluate(() => document.activeElement.id)], [true, 'false', 'ff-ref-manage']);

    /* 3: switching from the panel: checked again, the panel left open, the line names the new garment */
    await clickIn(page, '.ff-closet-item[data-id="g_bbbb2222"] .ff-closet-use');
    await page.waitForSelector('.ff-closet-item[data-id="g_bbbb2222"] .ff-closet-use[aria-pressed="true"]', { state: 'attached' });
    assert.match(await page.textContent('#ff-reference .ff-ref-summary .ff-ref-name'), /^Your garment: Zara BASIC RELAXED FIT HOODIE · Size M/);
    assert.strictEqual(await page.isVisible('#ff-ref-panel'), true, 'the panel stays as the shopper left it');
    /* Set as default: done, and focus kept in the panel (its toggle) rather than lost */
    await page.click('#ff-ref-panel .ff-ref-default');
    await page.waitForSelector('.ff-closet-item[data-id="g_bbbb2222"][data-default="true"]', { state: 'attached' });
    assert.strictEqual((await closetOf(page)).activeId, 'g_bbbb2222');
    assert.strictEqual(await page.evaluate(() => document.activeElement && document.activeElement.id), 'ff-ref-manage');
    await page.click('#ff-ref-manage');

    /* 4: step 2 — the item found: its search folded, one header, one result, in reading order */
    await toItem(page);
    assert.strictEqual(await page.isVisible('#ffq-input'), true, 'the search first, before an item is chosen');
    await page.click('#ffi-paste-toggle');
    await page.fill('#ffi-link', UQ_HOODIE_LINK);
    await page.press('#ffi-link', 'Enter');
    await itemFound(page);
    await until(() => seen.compares.length === 1, 'compared once');
    await resultDone(page);
    assert.deepStrictEqual([await page.isHidden('#ffi-link-box'), await page.isHidden('#ffq-input'), await page.isHidden('#ffi-link')], [true, true, true], 'the search folds away');
    assert.deepStrictEqual(await page.$$eval('#ff-step-target .ffi-head', (ns) => ns.length), 1, 'one item header');
    assert.deepStrictEqual(await page.$$eval('#ff-step-target .ffi-name', (ns) => ns.filter((n) => n.offsetParent).length), 1, 'the item named once');
    assert.deepStrictEqual(await page.$$eval('.fit-result-card, #fit-compare .fit-compare-title', (ns) => ns.length), 2, 'one result card, one headline');
    assert.deepStrictEqual(await page.$$eval('#ff-step-target #ffi-head, #ff-step-target #fit-result, #ff-step-target #ffi-found', (ns) => ns.map((n) => n.id)), ['ffi-head', 'fit-result', 'ffi-found'], 'header, then result, then the chart');
    const name = await page.textContent('#ffi-head .ffi-name');

    /* 5: Change item reopens the search, the item kept; Escape (Cancel) goes back to it, focus on Change item */
    await page.click('#ffi-edit');
    assert.deepStrictEqual([await page.isVisible('#ffi-link-box'), await page.isVisible('#ffi-change-cancel'), await page.textContent('#ffi-head .ffi-name')], [true, true, name]);
    assert.ok(['ffq-input', 'ffi-link'].includes(await page.evaluate(() => document.activeElement.id)));
    await page.keyboard.press('Escape');
    assert.deepStrictEqual([await page.isHidden('#ffi-link-box'), await page.evaluate(() => document.activeElement.id), seen.compares.length], [true, 'ffi-edit', 1], 'Cancel: back to the same item, nothing compared again');
    await page.click('#ffi-edit');
    await page.click('#ffi-change-cancel');
    assert.deepStrictEqual([await page.isHidden('#ffi-link-box'), await page.evaluate(() => document.activeElement.id)], [true, 'ffi-edit']);
    /* another item chosen: it replaces the first, and the search folds again */
    await page.click('#ffi-edit');
    if (await page.isHidden('#ffi-link')) await page.click('#ffi-paste-toggle');
    await page.fill('#ffi-link', UQ_OVERSIZED);
    await page.press('#ffi-link', 'Enter');
    await page.waitForFunction((n) => { const h = document.querySelector('#ffi-head .ffi-name'); return h && h.textContent !== n; }, name);
    await itemFound(page);
    assert.strictEqual(await page.isHidden('#ffi-link-box'), true, 'folded again once the new item is found');
    assert.strictEqual(await page.textContent('#ffi-head .ffi-name'), 'Sweat Oversized Pullover Hoodie');
    await context.close();
  }));

  await test('a full closet: another garment picked is never saved over one — the shopper chooses which to replace, or compares it once without saving; Cancel leaves everything as it was', () => asChecked(CLOSET_IDS, async () => {
    const context = await openContext({ byHand: false });
    const three = { v: 2, activeId: 'g_aaaa1111', migratedFrom: null, items: [
      stored('g_aaaa1111', UQ_CREW, 'UNIQLO', 'Sweatshirt', 'sweatshirts', 'L'),
      stored('g_bbbb2222', ZR_RELAXED, 'Zara', 'BASIC RELAXED FIT HOODIE', 'hoodies', 'M'),
      stored('g_cccc3333', ZR_HEAVY, 'Zara', 'BASIC HEAVYWEIGHT HOODIE', 'hoodies', 'L')] };
    const { page, seen } = await seededPage(context, { [CLOSET_KEY]: JSON.stringify(three) });
    await page.waitForSelector('#ff-reference[data-restore="restored"]', { state: 'attached' });
    assert.strictEqual(await page.getAttribute('.ff-closet-item[data-id="g_aaaa1111"] .ff-closet-use', 'aria-pressed'), 'true', 'the default restored');
    await toItem(page);
    await pasteOnPage(page, UQ_HOODIE_LINK);
    await until(() => seen.compares.length === 1, 'first comparison');
    const ids = async () => (await closetOf(page)).items.map((i) => [i.id, i.url, i.size]);
    const before = await ids();
    const pickFourth = async () => {
      await clickIn(page, '.ff-closet-add');
      await pickAnchor(page, 'uniqlo-e471808-sweat-oversized-pullover-hoodie-us', 'M');
      await page.waitForSelector('#ff-closet-full');
    };
    /* asked, nothing overwritten, nothing compared yet */
    await pickFourth();
    assert.match(await page.textContent('#ff-closet-full'), /already holds 3 garments/);
    assert.deepStrictEqual(await page.$$eval('#ff-closet-full .ff-closet-replace', (bs) => bs.map((b) => b.dataset.id)), ['g_aaaa1111', 'g_bbbb2222', 'g_cccc3333']);
    await page.waitForTimeout(600);
    assert.deepStrictEqual(await ids(), before);
    assert.strictEqual(seen.compares.length, 1);
    /* Cancel: as it was */
    await page.click('.ff-closet-cancel');
    await page.waitForSelector('.ff-ref--visit[data-remembered="true"]');
    assert.deepStrictEqual(await ids(), before);
    assert.strictEqual(seen.compares.length, 1);
    /* compared once, not saved */
    await pickFourth();
    await page.click('.ff-closet-once');
    await until(() => seen.compares.length === 2, 'the one-time comparison');
    assert.deepStrictEqual(comparedWith(seen.compares[1]), [UQ_OVERSIZED, 'M']);
    assert.deepStrictEqual(await ids(), before, 'the closet untouched');
    assert.match(await page.textContent('.ff-ref--visit .ff-ref-status'), /Compared once: not saved to your closet\./);
    assert.strictEqual(await page.$('.ff-closet-use[aria-pressed="true"]'), null, 'no closet garment in use');
    /* replaced, only once chosen: that one alone, in its place */
    await pickFourth();
    await page.click('#ff-closet-full .ff-closet-replace[data-id="g_bbbb2222"]');
    await page.waitForSelector('.ff-ref--visit[data-remembered="true"]');
    const after = await closetOf(page);
    assert.deepStrictEqual(after.items.map((i) => i.url), [UQ_CREW, UQ_OVERSIZED, ZR_HEAVY]);
    assert.deepStrictEqual([after.items[0].id, after.items[2].id, after.activeId], ['g_aaaa1111', 'g_cccc3333', 'g_aaaa1111']);
    assert.notStrictEqual(after.items[1].id, 'g_bbbb2222');
    assert.strictEqual(await page.getAttribute(`.ff-closet-item[data-id="${after.items[1].id}"] .ff-closet-use`, 'aria-pressed'), 'true');
    /* a product already held, in another size: asked as well — never written over the size kept */
    const held = await closetOf(page);
    await clickIn(page, '.ff-closet-add');
    await pickAnchor(page, 'uniqlo-e475377-sweatshirt-us', 'M');
    await page.waitForSelector('#ff-closet-full');
    assert.deepStrictEqual(await closetOf(page), held, 'UNIQLO Sweatshirt L kept as it was');
    await page.click('.ff-closet-cancel');
    assert.deepStrictEqual(await closetOf(page), held);
    await context.close();
  }));

  await test('the v1 garment moved into the closet: once, as the default, the old entry removed only after the closet reads back — run again, no duplicate; unreadable v1 data is dropped', () => asChecked(UQ_PAIR, async () => {
    const UQ = { v: 1, url: UQ_CREW, brandId: 'uniqlo', code: 'E475377-000', name: 'Sweatshirt', brand: 'UNIQLO', type: 'sweatshirts', line: 'men', size: 'L', savedAt: '2026-11-02T09:00:00.000Z' };
    const context = await openContext({ byHand: false });
    const first = await seededPage(context, { [SAVED_KEY]: JSON.stringify(UQ) });
    await first.page.waitForSelector('#ff-reference[data-restore="restored"] .ff-ref--visit[data-remembered="true"]', { state: 'attached' });
    const moved = await closetOf(first.page);
    assert.strictEqual(moved.migratedFrom, 'v1');
    assert.strictEqual(moved.items.length, 1);
    assert.match(moved.items[0].id, /^g_v1[a-z0-9]+$/);
    assert.strictEqual(moved.activeId, moved.items[0].id);
    assert.deepStrictEqual([moved.items[0].url, moved.items[0].size, moved.items[0].type, moved.items[0].brand, moved.items[0].savedAt], [UQ_CREW, 'L', 'sweatshirts', 'UNIQLO', '2026-11-02T09:00:00.000Z']);
    assert.strictEqual(await first.page.evaluate((k) => localStorage.getItem(k), SAVED_KEY), null, 'v1 removed once the closet held it');
    assert.strictEqual(first.seen.checks.length, 1, 'checked again before it is used');
    /* the v1 entry back again (another tab, an old copy): the closet is kept, nothing added */
    const again = await seededPage(context, { [SAVED_KEY]: JSON.stringify(UQ) });
    await again.page.waitForSelector('#ff-reference[data-restore="restored"]', { state: 'attached' });
    const still = await closetOf(again.page);
    assert.deepStrictEqual(still.items.map((i) => i.id), [moved.items[0].id]);
    /* migrated anew from scratch (the closet unreadable): the same id, still one */
    const other = await openContext({ byHand: false });
    const fresh = await seededPage(other, { [SAVED_KEY]: JSON.stringify(UQ), [CLOSET_KEY]: '{not json' });
    await fresh.page.waitForSelector('#ff-reference[data-restore="restored"]', { state: 'attached' });
    const rebuilt = await closetOf(fresh.page);
    assert.deepStrictEqual(rebuilt.items.map((i) => i.id), [moved.items[0].id], 'the same id every time');
    await other.close();
    /* a v1 garment sold as "Not sure": moved in too, and still there on the next visit */
    const unsure = await openContext({ byHand: false });
    const ns = await seededPage(unsure, { [SAVED_KEY]: JSON.stringify(Object.assign({}, UQ, { line: 'not-sure' })) });
    await ns.page.waitForSelector('#ff-reference[data-restore="restored"]', { state: 'attached' });
    assert.deepStrictEqual((await closetOf(ns.page)).items.map((i) => [i.size, i.line]), [['L', 'not-sure']]);
    assert.strictEqual(await ns.page.evaluate((k) => localStorage.getItem(k), SAVED_KEY), null);
    const nsNext = await unsure.newPage();
    await open(nsNext, 'index.html');
    await nsNext.waitForSelector('#ff-reference[data-restore="restored"]', { state: 'attached' });
    assert.deepStrictEqual((await closetOf(nsNext)).items.map((i) => [i.size, i.line]), [['L', 'not-sure']], 'not dropped when read again');
    await unsure.close();
    /* v1 data that doesn't read: dropped, no closet made */
    for (const bad of ['{not json', JSON.stringify(Object.assign({}, UQ, { v: 0 })), JSON.stringify(Object.assign({}, UQ, { size: 'XXXXL' })), JSON.stringify(Object.assign({}, UQ, { url: 'javascript:alert(1)' }))]) {
      const ctx = await openContext({ byHand: false });
      const { page } = await seededPage(ctx, { [SAVED_KEY]: bad });
      await page.waitForSelector('#ff-reference .ffr-form', { state: 'attached' });
      await page.waitForTimeout(400);
      assert.strictEqual(await page.evaluate((k) => localStorage.getItem(k), SAVED_KEY), null, `dropped: ${bad}`);
      assert.strictEqual(await page.evaluate((k) => localStorage.getItem(k), CLOSET_KEY), null);
      assert.strictEqual(await page.getAttribute('#ff-reference', 'data-visit'), 'empty');
      await ctx.close();
    }
    await context.close();
  }));

  await test('a closet garment that no longer holds: marked as needing an update, kept, never compared; a check that can’t be made leaves it unused; Update re-picks it in place; a switch overtaken by another never lands', () => asChecked(CLOSET_IDS, async () => {
    const context = await openContext({ byHand: false });
    const zara = stored('g_zzzz0001', ZARA_BOXY, 'Zara', 'COMPACT BOXY FIT HOODIE', 'hoodies', 'XXL');
    const uq = stored('g_uuuu0002', UQ_CREW, 'UNIQLO', 'Sweatshirt', 'sweatshirts', 'L');
    const relaxed = stored('g_nnnn0003', ZR_RELAXED, 'Zara', 'BASIC RELAXED FIT HOODIE', 'hoodies', 'M');
    let holdNext = false;
    let release = null;
    const { page, seen } = await seededPage(context, { [CLOSET_KEY]: JSON.stringify({ v: 2, activeId: zara.id, migratedFrom: null, items: [zara, uq, relaxed] }) }, (p) => p.route('**/api/size-recommendation?check=1', async (route) => {
      if (holdNext) { holdNext = false; await new Promise((r) => { release = r; }); }
      return route.continue();
    }));
    /* the default's size isn't listed any more: marked, kept, not used */
    await page.waitForSelector('#ff-reference[data-restore="needs-update"]', { state: 'attached' });
    let closet = await closetOf(page);
    assert.deepStrictEqual(closet.items.map((i) => i.id), [zara.id, uq.id, relaxed.id], 'kept');
    assert.strictEqual(closet.items[0].status, 'needs-update');
    assert.match(closet.items[0].problem, /Size XXL isn’t listed for this garment any more/);
    assert.strictEqual(await page.textContent(`.ff-closet-item[data-id="${zara.id}"] .ff-closet-flag`), 'Needs update');
    assert.match(await page.textContent('#ff-closet-note'), /Size XXL isn’t listed/);
    assert.strictEqual(await page.getAttribute('#ff-reference', 'data-visit'), 'empty');
    /* not a garment to compare with: Next waits, and a link pasted on the page is not taken */
    assert.strictEqual(await page.isDisabled('#ff-next'), true);
    await pasteOnPage(page, UQ_HOODIE_LINK);
    await page.waitForTimeout(700);
    assert.strictEqual(await page.evaluate(() => window.FindFitItem.state()), 'none');
    assert.strictEqual(seen.compares.length, 0, 'nothing compared with it');
    /* Update: found again, a listed size picked — the same item, in place */
    await clickIn(page, `.ff-closet-item[data-id="${zara.id}"] .ff-closet-update`);
    await page.waitForSelector('#ffr-pick[data-status="ready"] .ffr-size-pill[data-size="L"]');
    assert.strictEqual(await page.$('#ffr-pick .ffr-size-pill[data-size="XXL"]'), null, 'no size made up');
    await page.click('#ffr-pick .ffr-size-pill[data-size="L"]');
    await pressUse(page);
    /* updated, it can be the reference: Next, then the item, compared once */
    await toItem(page);
    await pasteOnPage(page, UQ_HOODIE_LINK);
    await until(() => seen.compares.length === 1, 'compared once updated');
    assert.deepStrictEqual(comparedWith(seen.compares[0]), [ZARA_BOXY, 'L']);
    closet = await closetOf(page);
    assert.deepStrictEqual([closet.items[0].id, closet.items[0].size, closet.items[0].status, closet.items[0].problem, closet.items.length], [zara.id, 'L', 'ok', null, 3]);
    /* switched to UNIQLO, then to the relaxed hoodie before UNIQLO's check answers: only that one lands */
    holdNext = true;
    await clickIn(page, `.ff-closet-item[data-id="${uq.id}"] .ff-closet-use`);
    await until(() => Boolean(release), 'the held check');
    await clickIn(page, `.ff-closet-item[data-id="${relaxed.id}"] .ff-closet-use`);
    await until(() => seen.compares.length === 2, 'compared with the relaxed hoodie');
    release();
    release = null;
    await page.waitForTimeout(900);
    assert.deepStrictEqual(seen.compares.map(comparedWith), [[ZARA_BOXY, 'L'], [ZR_RELAXED, 'M']], 'the overtaken switch compared nothing');
    assert.strictEqual(await page.getAttribute(`.ff-closet-item[data-id="${relaxed.id}"] .ff-closet-use`, 'aria-pressed'), 'true');
    /* a switch called off by choosing the one in use again */
    holdNext = true;
    await clickIn(page, `.ff-closet-item[data-id="${uq.id}"] .ff-closet-use`);
    await until(() => Boolean(release), 'the second held check');
    await clickIn(page, `.ff-closet-item[data-id="${relaxed.id}"] .ff-closet-use`);
    release();
    await page.waitForTimeout(900);
    assert.strictEqual(seen.compares.length, 2, 'called off: nothing compared');
    assert.strictEqual(await page.getAttribute(`.ff-closet-item[data-id="${relaxed.id}"] .ff-closet-use`, 'aria-pressed'), 'true');
    await page.close();
    /* the server can't be asked: not used, not marked, kept — the shopper told */
    const down = await seededPage(context, { [CLOSET_KEY]: JSON.stringify({ v: 2, activeId: uq.id, migratedFrom: null, items: [uq] }) }, (p) => p.route('**/api/size-recommendation?check=1', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: '{}' })));
    await down.page.waitForSelector('#ff-reference[data-restore="unchecked"]', { state: 'attached' });
    assert.match(await down.page.textContent('#ff-closet-note'), /couldn’t reach its server to check it just now, so it isn’t used yet/);
    assert.strictEqual(await down.page.getAttribute('#ff-reference', 'data-visit'), 'empty');
    const kept = await closetOf(down.page);
    assert.deepStrictEqual([kept.items.length, kept.items[0].status], [1, 'ok']);
    assert.strictEqual(down.seen.compares.length, 0);
    await context.close();
  }));

  await test('a closet garment the server couldn’t be asked about is never marked as needing an update: a failed records list, a timed-out check or a product-page error leaves it saved and unused, said so — only the server’s own answer marks it', () => asChecked(UQ_PAIR, async () => {
    const UQ_ITEM = stored('g_uuuu0002', UQ_CREW, 'UNIQLO', 'Sweatshirt', 'sweatshirts', 'L');
    const OVERSIZED = stored('g_oooo0004', UQ_OVERSIZED, 'UNIQLO', 'Sweat Oversized Pullover Hoodie', 'hoodies', 'M', { brandId: 'uniqlo', code: 'E471808-000' });
    const closetWith = (item) => ({ [CLOSET_KEY]: JSON.stringify({ v: 2, activeId: item.id, migratedFrom: null, items: [item] }) });
    const unused = async (page, seen, item) => {
      await page.waitForSelector('#ff-reference[data-restore="unchecked"]', { state: 'attached' });
      const c = await closetOf(page);
      assert.deepStrictEqual([c.items.length, c.items[0].id, c.items[0].status, c.items[0].problem], [1, item.id, 'ok', null], 'kept as saved, not marked');
      assert.strictEqual(await page.getAttribute(`.ff-closet-item[data-id="${item.id}"]`, 'data-status'), 'unreachable');
      assert.strictEqual(await page.textContent(`.ff-closet-item[data-id="${item.id}"] .ff-closet-flag`), 'Couldn’t check');
      assert.match(await page.textContent('#ff-closet-note'), /couldn’t reach its server to check it just now, so it isn’t used yet\. It’s still saved/);
      assert.strictEqual(await page.getAttribute('#ff-reference', 'data-visit'), 'empty');
      assert.strictEqual(seen.compares.length, 0);
    };
    /* the records' list (?records=1) fails (a server error), on opening and when asked again */
    const ctxA = await openContext({ byHand: false });
    let failRecords = true;
    const a = await seededPage(ctxA, closetWith(UQ_ITEM), (p) => p.route(/size-recommendation\?records=1/, (route) => (failRecords ? route.fulfill({ status: 500, contentType: 'application/json', body: '{}' }) : route.continue())));
    await unused(a.page, a.seen, UQ_ITEM);
    /* the server back: chosen again, it is checked, used, and compared once */
    failRecords = false;
    await clickIn(a.page, `.ff-closet-item[data-id="${UQ_ITEM.id}"] .ff-closet-use`);
    await a.page.waitForSelector('#ff-reference[data-restore="restored"]', { state: 'attached' });
    await toItem(a.page);
    await pasteOnPage(a.page, UQ_HOODIE_LINK);
    await a.page.waitForSelector('#ffi-found[data-state="automatic"]');
    await until(() => a.seen.compares.length === 1, 'compared once the check went through');
    assert.deepStrictEqual(comparedWith(a.seen.compares[0]), [UQ_CREW, 'L']);
    assert.strictEqual(await a.page.getAttribute(`.ff-closet-item[data-id="${UQ_ITEM.id}"]`, 'data-status'), null, 'the connection note gone');
    assert.strictEqual(await a.page.$('#ff-closet-note'), null);
    await ctxA.close();
    /* the check times out */
    const ctxB = await openContext({ byHand: false });
    const b = await seededPage(ctxB, closetWith(UQ_ITEM), (p) => p.route('**/api/size-recommendation?check=1', (route) => route.abort('timedout')));
    await unused(b.page, b.seen, UQ_ITEM);
    await ctxB.close();
    /* the brand's product page answers with a server error */
    const ctxC = await openContext({ byHand: false });
    const c = await seededPage(ctxC, closetWith(OVERSIZED), (p) => p.route(/size-recommendation\?brand=uniqlo&detail=/, (route) => route.fulfill({ status: 503, contentType: 'application/json', body: '{}' })));
    await unused(c.page, c.seen, OVERSIZED);
    await ctxC.close();
    /* the server's own answer — no such product listed — does mark it */
    const ctxD = await openContext({ byHand: false });
    const d = await seededPage(ctxD, closetWith(OVERSIZED), (p) => p.route(/size-recommendation\?brand=uniqlo&detail=/, (route) => route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: 'That product isn’t one Find Fit lists.', reason: 'unknown-product' }) })));
    await d.page.waitForSelector('#ff-reference[data-restore="needs-update"]', { state: 'attached' });
    const marked = await closetOf(d.page);
    assert.deepStrictEqual([marked.items.length, marked.items[0].status], [1, 'needs-update'], 'marked, and still saved');
    assert.strictEqual(await d.page.textContent(`.ff-closet-item[data-id="${OVERSIZED.id}"] .ff-closet-flag`), 'Needs update');
    assert.strictEqual(d.seen.compares.length, 0);
    await ctxD.close();
  }));

  await test('a Change or Update left behind never writes over a garment: switching away ends it, a removed or since-changed target is never replaced, and a full-closet choice that went stale replaces nothing', () => asChecked(CLOSET_IDS, async () => {
    /* Update on one, then a switch to another (whose check fails): the Update is over —
       the next garment picked is added, the one being updated left exactly as saved */
    const zara = stored('g_zzzz0001', ZARA_BOXY, 'Zara', 'COMPACT BOXY FIT HOODIE', 'hoodies', 'XXL');
    const uq = stored('g_uuuu0002', UQ_CREW, 'UNIQLO', 'Sweatshirt', 'sweatshirts', 'L');
    const ctx1 = await openContext({ byHand: false });
    let failCheck = false;
    const one = await seededPage(ctx1, { [CLOSET_KEY]: JSON.stringify({ v: 2, activeId: zara.id, migratedFrom: null, items: [zara, uq] }) }, (p) => p.route('**/api/size-recommendation?check=1', (route) => (failCheck ? route.fulfill({ status: 500, contentType: 'application/json', body: '{}' }) : route.continue())));
    await one.page.waitForSelector('#ff-reference[data-restore="needs-update"]', { state: 'attached' });
    const flagged = (await closetOf(one.page)).items[0];
    await clickIn(one.page, `.ff-closet-item[data-id="${zara.id}"] .ff-closet-update`);
    await one.page.waitForSelector('#ffr-pick[data-status="ready"] .ffr-size-pill[data-size="L"]');
    failCheck = true;
    await clickIn(one.page, `.ff-closet-item[data-id="${uq.id}"] .ff-closet-use`);
    await one.page.waitForSelector('#ff-reference[data-restore="unchecked"]', { state: 'attached' });
    assert.strictEqual(await one.page.$('#ffr-pick[data-status="ready"]'), null, 'the Update form closed by the switch');
    failCheck = false;
    await pickAnchor(one.page, 'uniqlo-e471808-sweat-oversized-pullover-hoodie-us', 'M');
    await one.page.waitForSelector('.ff-ref--visit[data-remembered="true"]');
    let closet = await closetOf(one.page);
    assert.deepStrictEqual(closet.items.map((i) => [i.id, i.url, i.size]), [[zara.id, ZARA_BOXY, 'XXL'], [uq.id, UQ_CREW, 'L'], [closet.items[2].id, UQ_OVERSIZED, 'M']], 'added, nothing replaced');
    assert.deepStrictEqual(closet.items[0], flagged, 'the garment being updated untouched');
    /* Change on the garment in use, then that garment removed: the Change ends with it */
    const oversizedId = closet.items[2].id;
    await clickIn(one.page, '.ff-ref--visit .ff-ref-edit');
    await one.page.waitForSelector('#ffr-pick .ffr-size-pill');
    await clickIn(one.page, `.ff-closet-item[data-id="${oversizedId}"] .ff-closet-remove`);
    await one.page.waitForSelector('#ff-reference[data-restore="needs-update"]', { state: 'attached' });
    assert.strictEqual(await one.page.$('.ffr-cancel'), null, 'no Change form left open');
    await pickAnchor(one.page, 'zara-00761810-basic-heavyweight-hoodie-us', 'L');
    await one.page.waitForSelector('.ff-ref--visit[data-remembered="true"]');
    closet = await closetOf(one.page);
    assert.deepStrictEqual(closet.items.map((i) => [i.url, i.size]), [[ZARA_BOXY, 'XXL'], [UQ_CREW, 'L'], [ZR_HEAVY, 'L']]);
    assert.deepStrictEqual(closet.items[0], flagged);
    await ctx1.close();
    /* Change begun on one, which another tab then changes: never written over */
    const three = { v: 2, activeId: 'g_aaaa1111', migratedFrom: null, items: [
      stored('g_aaaa1111', UQ_CREW, 'UNIQLO', 'Sweatshirt', 'sweatshirts', 'L'),
      stored('g_bbbb2222', ZR_RELAXED, 'Zara', 'BASIC RELAXED FIT HOODIE', 'hoodies', 'M'),
      stored('g_cccc3333', ZR_HEAVY, 'Zara', 'BASIC HEAVYWEIGHT HOODIE', 'hoodies', 'L')] };
    const ctx2 = await openContext({ byHand: false });
    const two = await seededPage(ctx2, { [CLOSET_KEY]: JSON.stringify(three) });
    const page = two.page;
    await page.waitForSelector('#ff-reference[data-restore="restored"]', { state: 'attached' });
    await itemByLink(page, UQ_HOODIE_LINK);
    await clickIn(page, '.ff-ref--visit .ff-ref-edit');
    await page.waitForSelector('#ffr-pick .ffr-size-pill[data-size="M"]');
    const elsewhere = (k, at, size) => page.evaluate(([key, i, sz]) => { const c = JSON.parse(localStorage.getItem(key)); c.items[i].size = sz; localStorage.setItem(key, JSON.stringify(c)); return c; }, [k, at, size]);
    const changed = await elsewhere(CLOSET_KEY, 0, 'S');
    await page.click('#ffr-pick .ffr-size-pill[data-size="M"]');
    await pressUse(page);
    await page.waitForSelector('#ff-closet-full');
    assert.deepStrictEqual((await closetOf(page)).items, changed.items, 'the changed garment kept; this one asks for a place instead');
    /* the full-closet choice, gone stale before it is made: nothing replaced, asked again */
    const changedAgain = await elsewhere(CLOSET_KEY, 1, 'S');
    await page.click('#ff-closet-full .ff-closet-replace[data-id="g_bbbb2222"]');
    await page.waitForSelector('#ff-closet-full');
    assert.deepStrictEqual((await closetOf(page)).items, changedAgain.items);
    assert.match(await page.textContent('#ff-closet-full .ff-closet-replace[data-id="g_bbbb2222"]'), /size S/, 'asked again with what is saved now');
    await page.click('.ff-closet-cancel');
    await page.waitForSelector('.ff-ref--visit');
    assert.deepStrictEqual((await closetOf(page)).items, changedAgain.items);
    await ctx2.close();
  }));

  await test('an answer for an old choice never shows: the size changed while its comparison is under way — that answer is dropped, the new one compared and shown', () => asChecked(UQ_PAIR, async () => {
    const context = await openContext({ byHand: false });
    const page = await context.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    const compares = [];
    let held = true;
    let release;
    const gate = new Promise((r) => { release = r; });
    await page.route(/[?&]compare=1/, async (route) => {
      compares.push(route.request().postDataJSON());
      if (held) { held = false; await gate; }
      return route.continue();
    });
    await open(page, 'index.html');
    await page.waitForSelector('#ff-anchors:not([hidden]) .ff-anchor');
    await page.click('#ff-anchors .ff-anchor[data-id="uniqlo-e475377-sweatshirt-us"]');
    await page.click('#ffr-pick .ffr-size-pill[data-size="L"]');
    await pressUse(page);
    await page.waitForSelector('#ff-reference[data-visit="set"] .ff-ref--visit');
    await toItem(page);
    await pasteOnPage(page, UQ_HOODIE_LINK);
    await page.waitForSelector('#ffi-found[data-state="automatic"]');
    await page.waitForFunction(() => document.getElementById('fit-result').dataset.state === 'loading');
    /* while L's answer is held back: the size changed to M */
    await clickIn(page, '.ff-ref-edit');
    await page.click('#ffr-pick .ffr-size-pill[data-size="M"]');
    await pressUse(page);
    await page.waitForTimeout(300);
    release();
    await page.waitForFunction(() => document.getElementById('fit-result').dataset.state === 'done' && /size M/.test(document.getElementById('fit-compare').textContent), null, { timeout: 15000 });
    await page.waitForTimeout(600);
    assert.deepStrictEqual(compares.map((b) => b.reference.garment.anchor.size), ['L', 'M'], 'one for each choice, none twice');
    assert.doesNotMatch(await page.textContent('#fit-compare'), /Sweatshirt, size L/);
    await context.close();
  }));

  await test('a link Fynd can’t read: an unreviewed retailer, or a body-only chart — said so in one card, with the product page as the way on and no hand entry; nothing compared, no size made up — one neutral line', () => asChecked([], async () => {
    const context = await openContext({ byHand: false });
    const page = await context.newPage();
    await open(page, 'index.html');
    await describe(page, MY_HOODIE);
    await toItem(page);
    /* no hand entry for the item, before a link has failed or after */
    assert.strictEqual(await formCount(page), 0);
    const compares = [];
    page.on('request', (r) => { if (/[?&](compare|estimate)=1/.test(r.url())) compares.push(r.url()); });
    await openLinkBox(page);
    await page.fill('#ffi-link', 'https://shop.example.com/products/plain-hoodie');
    await page.click('#ffi-link-go');
    await itemFound(page);
    assert.strictEqual(await page.getAttribute('#ffi-found', 'data-state'), 'unavailable');
    /* never fetched: said plainly (the server's reason kept as the card's data-reason), the product's own page — no hand entry */
    assert.strictEqual(await page.getAttribute('#ffi-found .ffi-card', 'data-reason'), 'unreviewed');
    assert.strictEqual(await page.textContent('#ffi-found .ffi-card-title'), 'We don’t have this product’s size chart yet');
    assert.strictEqual(await page.textContent('#ffi-found .ffi-card-reason'), 'Fynd doesn’t read this shop’s pages itself, so it has no size chart for this product yet.');
    assert.strictEqual(await page.textContent('#ffi-found .ffi-open'), 'Open on Shop.example.com ↗');
    assert.strictEqual(await page.getAttribute('#ffi-found .ffi-open', 'href'), 'https://shop.example.com/products/plain-hoodie');
    assert.strictEqual(await formCount(page), 0, 'no hand entry offered in its place');
    /* no size made up: one neutral line under the card, the product page linked, and nothing asked of the engine */
    assert.deepStrictEqual(await noSize(page), [UNAVAILABLE_SAID, 0]);
    assert.strictEqual(await page.getAttribute('#ffi-head .ffi-store', 'href'), 'https://shop.example.com/products/plain-hoodie');
    assert.strictEqual(await page.$('#fit-compare .ff-store'), null, 'View on store once, in the item’s header');
    assert.deepStrictEqual(compares, []);
    if (await page.$('#ffi-edit')) await page.click('#ffi-edit');
    await openLinkBox(page);
    await page.fill('#ffi-link', 'https://www.carhartt.com/product/K121/loose-fit-midweight-sweatshirt');
    await page.click('#ffi-link-go');
    await itemFound(page);
    assert.strictEqual(await page.getAttribute('#ffi-found', 'data-state'), 'body-only');
    /* Carhartt publishes one body-chest value per size: one heading, its sizes in view, no chest finder */
    assert.strictEqual(await page.$('#ffi-found .ffi-card-reason'), null);
    assert.strictEqual(await page.textContent('#ffi-sct-title'), "Carhartt Size Guide · Men's Body Measurement Chart");
    assert.strictEqual(await page.isVisible('#ffi-sct'), true);
    assert.strictEqual(await page.$('#ffi-sct input'), null);
    assert.deepStrictEqual(await matched(page, '#ffi-body-chest, #ffi-body-result, #ffi-body-lookup, #ffi-found .ffi-size-pill'), []);
    /* a body chart is never set beside a garment: the neutral line again, nothing compared */
    assert.deepStrictEqual(await noSize(page), [UNAVAILABLE_SAID, 0]);
    assert.deepStrictEqual(compares, []);
    await context.close();
  }));

  await test('the anonymous counters: only names from a fixed list and two numbers reach Fynd, kept as daily totals — and a comparison’s manual inputs are among them', async () => {
    const before = await require('../api/_metrics').summary(require('../api/_metrics').day());
    const done = (before.site.comparison_completed || { count: 0 }).count;
    const context = await openContext({ byHand: false });
    await asPageRead(context, ZARA_HOODIE);
    const page = await signedIn(context, 'counted@e2e.test');
    const p = Schema.empty();
    p.garments = { hoodies: Object.assign(Schema.emptyGarment('hoodies'), { favorite: 'perfect', anchor: { brand: 'UNIQLO', size: 'L', construction: 'set-in', measurements: { unit: 'cm', chestWidth: 63, bodyLength: 70.5, shoulderWidth: 54, sleeveLength: 65 }, methods: SHOULDER_WAY } }) };
    await fitProfiles.save((await users.byEmail('counted@e2e.test')).id, p);
    await open(page, 'index.html');
    await page.waitForSelector('#ff-reference[data-state="saved"]', { state: 'attached' });
    await openLinkBox(page);
    await page.fill('#ffi-link', ZARA_HOODIE);
    await page.click('#ffi-link-go');
    await itemFound(page);
    await page.check('#ffi-confirm');
    await resultDone(page);
    await page.waitForTimeout(1200);
    const after = await require('../api/_metrics').summary(require('../api/_metrics').day());
    assert.strictEqual(after.site.comparison_completed.count, done + 1);
    assert.ok(after.site.manual_inputs.count >= 1 && after.site.reference_ready_saved.count >= 1 && after.site.extraction_assisted.count >= 1);
    /* the endpoint refuses anything else */
    const bad = await context.request.post(`${ORIGIN}/api/size-recommendation?metrics=1`, { data: { events: [{ name: 'comparison_completed', url: 'https://x' }] } });
    assert.strictEqual(bad.status(), 400);
    const unknown = await context.request.post(`${ORIGIN}/api/size-recommendation?metrics=1`, { data: { events: [{ name: 'shopper_email' }] } });
    assert.strictEqual(unknown.status(), 400);
    await context.close();
  });

  /* an item measured the UNIQLO way — length and sleeve from the centre back of the neck — read from its
     product page and ticked by the shopper (asPageRead): compared on the server, never typed */
  const centreBackItem = async (context, page) => {
    await asPageRead(context, UQ_OVERSIZED);
    await openLinkBox(page);
    await page.fill('#ffi-link', UQ_OVERSIZED);
    await page.press('#ffi-link', 'Enter');
    await itemFound(page);
    await page.check('#ffi-confirm');
    await resultDone(page);
  };

  await test('a chart measuring the other way: a guest’s garment measured from the shoulder has too few in common with a chart measured from the centre back — no size, one neutral line, and Find Fit never asks for other measurements or changes the garment kept', async () => {
    const context = await openContext({ byHand: false });
    const page = await context.newPage();
    const posted = [];
    page.on('request', (r) => { if (r.method() === 'POST' && /candidate=1/.test(r.url())) posted.push(r.postDataJSON()); });
    await open(page, 'index.html');
    /* step 1: the garment, measured from the shoulder on an earlier visit */
    await page.waitForSelector('#ff-reference .ffr-form');
    await keepVisit(page, 'hoodies', { brand: null, size: 'L', construction: 'set-in', measurements: { unit: 'in', chestWidth: 23, shoulderWidth: 20, bodyLength: 27.5, sleeveLength: 25 } });
    const keptBefore = await page.evaluate(() => sessionStorage.getItem('fynd:find-fit:reference'));
    /* step 2: the item, read from its page and ticked, then compared */
    await centreBackItem(context, page);
    assert.strictEqual(posted.length, 1, 'compared once');
    assert.deepStrictEqual(await noSize(page), [UNAVAILABLE_SAID, 0], 'too few in common: no size');
    /* nothing asked for, nothing added: no field for the centre-back length or sleeve, no alternates kept */
    assert.strictEqual(await formCount(page), 0);
    assert.ok(!NO_MEASURING.test(await page.textContent('#fit-result')), 'no measuring instruction under the result');
    assert.strictEqual(await page.evaluate(() => sessionStorage.getItem('fynd:find-fit:reference')), keptBefore, 'the garment kept, unchanged');
    assert.strictEqual(posted[0].reference.garment.anchor.alternates, undefined, 'no measurement taken another way was added');
    await context.close();
  });

  await test('the same for a saved garment: too few in common, no size — nothing is asked for, nothing is saved to the fit profile, and the saved garment is used by its kind, never sent', async () => {
    const context = await openContext({ byHand: false });
    const page = await signedIn(context, 'centreback@e2e.test');
    const p = Schema.empty();
    p.garments = { hoodies: Object.assign(Schema.emptyGarment('hoodies'), { favorite: 'perfect', line: 'men', anchor: { brand: 'Carhartt', size: 'L', construction: 'set-in', measurements: { unit: 'in', chestWidth: 23, shoulderWidth: 20, bodyLength: 27.5, sleeveLength: 25 }, methods: { registry: 1, chestWidth: 'flat-width-armpit-to-armpit', shoulderWidth: 'seam-to-seam', bodyLength: 'high-point-shoulder-to-hem', sleeveLength: 'shoulder-seam-to-cuff' } } }) };
    const { id } = await users.byEmail('centreback@e2e.test');
    await fitProfiles.save(id, p);
    const before = JSON.stringify((await fitProfiles.read(id)).profile.garments.hoodies);
    const posted = [];
    page.on('request', (r) => { if (r.method() === 'POST' && /candidate=1/.test(r.url())) posted.push(r.postDataJSON()); });
    await open(page, 'index.html');
    await page.waitForSelector('#ff-reference[data-state="saved"]', { state: 'attached' });
    await centreBackItem(context, page);
    assert.deepStrictEqual(await noSize(page), [UNAVAILABLE_SAID, 0]);
    assert.strictEqual(await formCount(page), 0, 'nothing asked for');
    assert.strictEqual(posted.length, 1);
    assert.deepStrictEqual([posted[0].referenceType, 'reference' in posted[0]], ['hoodies', false], 'the saved garment, by its kind — never sent');
    assert.strictEqual(JSON.stringify((await fitProfiles.read(id)).profile.garments.hoodies), before, 'nothing saved to the fit profile');
    await context.close();
  });

  await test('the redesigned flow on a 360px phone: one column, the link and what was found readable, the result fits — nothing sideways', async () => {
    const context = await openContext({ byHand: false });
    await asPageRead(context, UQ_OVERSIZED);
    const page = await signedIn(context, 'phone-returning@e2e.test');
    const p = Schema.empty();
    p.garments = { hoodies: Object.assign(Schema.emptyGarment('hoodies'), { favorite: 'perfect', anchor: MEASURED_EVERY_WAY }) };
    await fitProfiles.save((await users.byEmail('phone-returning@e2e.test')).id, p);
    await page.setViewportSize({ width: 360, height: 780 });
    await open(page, 'index.html');
    await page.waitForSelector('#ff-reference[data-state="saved"]', { state: 'attached' });
    await openLinkBox(page);
    await page.fill('#ffi-link', UQ_OVERSIZED);
    await page.click('#ffi-link-go');
    await itemFound(page);
    await page.check('#ffi-confirm');
    await resultDone(page);
    /* "Bought it?" opened on the phone: its choices wrap, nothing sideways, each a full tap target */
    await page.click('#ff-feedback summary');
    await page.waitForSelector('#ff-feedback form');
    const taps = await page.$$eval('#ff-feedback .fyf-choice, #ff-feedback .fyf-save, #ff-feedback select', (ns) => ns.map((n) => n.getBoundingClientRect().height));
    assert.ok(taps.every((h) => h >= 44), `tap targets ${taps.join(', ')}`);
    const scroll = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(scroll <= 0, `no sideways scroll (${scroll})`);
    const cols = await page.evaluate(() => [document.getElementById('ff-step-reference').getBoundingClientRect(), document.getElementById('ff-step-target').getBoundingClientRect()]);
    assert.ok(cols[0].bottom <= cols[1].top + 1, 'garment, then item');
    await context.close();
  });

  await test('Find Fit’s information buttons work by keyboard and touch, not hover: the item card’s explanation of where its chart came from opens by Enter, Space or a tap, closes by Escape or a click elsewhere, focus comes back, and its line points at the explanation all along', async () => {
    const context = await openContext();
    const page = await context.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await open(page, 'index.html');
    await page.waitForSelector('#ff-reference .ffr-form');
    /* step 1 has no information button of a measurement: there is no measurement to explain */
    assert.deepStrictEqual(await matched(page, '#ff-step-reference .ff-info'), []);
    /* step 2: Carhartt K121 from Fynd's list — its card says where its chart came from, with the explanation behind a button */
    await describe(page, MY_HOODIE);
    await toItem(page);
    await pickItem(page, 'carhartt hoodie', 'K121');
    const info = '#ffi-head .ffi-id-line .ff-info';
    await page.waitForSelector(info);
    const panelId = await page.getAttribute(info, 'aria-controls');
    const panel = `[id="${panelId}"]`;
    assert.strictEqual(await page.isHidden(panel), true, 'closed to begin with');
    assert.strictEqual(await page.getAttribute('#ffi-head .ffi-provenance', 'aria-describedby'), panelId, 'read with its line, open or not');
    /* hover alone opens nothing */
    await page.hover(info);
    assert.strictEqual(await page.isHidden(panel), true);
    /* by keyboard: focused, opened with Enter, closed with Escape, focus back on the button */
    await page.focus(info);
    await page.keyboard.press('Enter');
    assert.deepStrictEqual([await page.getAttribute(info, 'aria-expanded'), await page.isVisible(panel)], ['true', true]);
    await page.keyboard.press('Escape');
    assert.deepStrictEqual([await page.getAttribute(info, 'aria-expanded'), await page.isHidden(panel)], ['false', true]);
    assert.strictEqual(await page.evaluate(() => document.activeElement.getAttribute('aria-controls')), panelId, 'focus back on its button');
    /* Space too */
    await page.keyboard.press('Space');
    assert.strictEqual(await page.isVisible(panel), true);
    await page.keyboard.press('Escape');
    /* a tap opens it; a click elsewhere closes it */
    await page.tap(info).catch(() => page.click(info));
    assert.strictEqual(await page.isVisible(panel), true);
    await page.click('#find-fit-title');
    assert.strictEqual(await page.isHidden(panel), true);
    await context.close();
  });

  await test('Find Fit signed out, by search and pick: Nike FN3859 found, size M pressed and used — step 2 names it; Carhartt K121 picked — the server is asked for an estimate with the exact owned record and nothing measured; neither record approved, so no verified size: only a preliminary estimate, under its label, with the store link', async () => {
    const context = await openContext();
    const page = await context.newPage();
    const sent = { estimate: [], compare: [] };
    page.on('request', (r) => {
      if (/[?&]estimate=1/.test(r.url())) sent.estimate.push({ url: r.url(), body: r.postDataJSON() });
      if (/[?&]compare=1/.test(r.url())) sent.compare.push(r.url());
    });
    await open(page, 'index.html');
    await pickOwned(page, 'Nike Club', 'FN3859', 'M');
    await pressUse(page);
    await step2Open(page);
    assert.strictEqual(await againstNow(page), 'Comparing against: Nike Club · Size M');
    await page.waitForFunction(() => document.activeElement && document.activeElement.id === 'ffq-input');
    assert.strictEqual(await formCount(page), 0, 'no measurement form in step 2');
    const answered = page.waitForResponse((r) => /[?&]estimate=1/.test(r.url()));
    await pickItem(page, 'carhartt hoodie', 'K121');
    const got = await (await answered).json();
    /* the server: no verified answer at all, and beside it one that says it isn't */
    assert.deepStrictEqual([got.decision, got.recommendation, got.resultType, got.estimate.eligible], [null, null, null, false]);
    assert.deepStrictEqual([got.preliminary.verificationStatus, got.preliminary.label], ['UNVERIFIED_PRELIMINARY', 'Based on unchecked store charts']);
    await page.waitForSelector('#fit-compare[data-verdict="preliminary"]:not([hidden])');
    assert.deepStrictEqual([await page.$$eval('#fit-compare .ff-prelim-label', (ns) => ns.map((n) => n.textContent)), await page.textContent('#fit-compare .fit-compare-title')], [['Official Brand Size Guides'], `Best Chart Match Size ${got.preliminary.estimatedSize}`]);
    assert.strictEqual(await page.$$eval('#fit-compare .fit-compare-recommended, #fit-compare .ff-estimate-title, #fit-compare .ff-verified-tag', (ns) => ns.length), 0, 'never a recommended, estimated or verified size');
    assert.strictEqual(sent.estimate.length, 1, 'the estimate route, once');
    assert.match(sent.estimate[0].url, new RegExp(`product=${CARHARTT_K121}&estimate=1`));
    assert.deepStrictEqual([sent.estimate[0].body.ownedRecordId, sent.estimate[0].body.reference.garment.anchor.size, sent.estimate[0].body.reference.garment.anchor.product.url, sent.estimate[0].body.reference.garment.anchor.measurements],
      [NIKE_FN3859, 'M', recordUrl(NIKE_FN3859), undefined], 'the exact product owned, its label size, nothing measured');
    assert.deepStrictEqual(sent.compare, [], 'never compared garment to garment');
    assert.strictEqual(await page.getAttribute('#ffi-head .ffi-store', 'href'), recordUrl(CARHARTT_K121));
    assert.ok(!page.url().includes('FN3859'), 'nothing in the address');
    await context.close();
  });

  await test('Find Fit: nothing is sent to compare or estimate before there is something to ask about — a garment kept by its label and an item whose link gives no chart and is no record of Fynd’s: no field to fix, no request, one neutral line', async () => {
    const context = await openContext();
    const page = await context.newPage();
    const sent = [];
    page.on('request', (r) => { if (/[?&](compare|estimate|candidate)=1/.test(r.url())) sent.push(r.url()); });
    await open(page, 'index.html');
    await pickOwned(page, 'Nike Club', 'FN3859', 'M');
    await pressUse(page);
    await step2Open(page);
    /* step 2 open, no item yet: nothing sent, Compare sizes not offered */
    assert.strictEqual(await page.isHidden('.ff-action'), true);
    assert.deepStrictEqual(sent, []);
    await openLinkBox(page);
    await page.fill('#ffi-link', 'https://shop.example.com/products/plain-hoodie');
    await page.press('#ffi-link', 'Enter');
    await page.waitForSelector('#ffi-found[data-state="unavailable"]');
    assert.strictEqual(await formCount(page), 0, 'no field to type the item into');
    assert.deepStrictEqual(await noSize(page), [UNAVAILABLE_SAID, 0]);
    assert.deepStrictEqual(sent, [], 'no record of the item: nothing to ask the server about it');
    await context.close();
  });

  await test('Find Fit, units: no unit to choose in either step — a garment kept in centimetres is sent exactly as kept, beside a chart read in its own unit, and the server compares them', async () => {
    const context = await openContext();
    const page = await context.newPage();
    const posted = [];
    page.on('request', (r) => { if (r.method() === 'POST' && /candidate=1/.test(r.url())) posted.push(r.postDataJSON()); });
    await open(page, 'index.html');
    await page.waitForSelector('#ff-reference .ffr-form');
    assert.deepStrictEqual(await matched(page, 'input[name="ff-unit"], #ff-units-strip, #ffr-unit'), [], 'no unit choice in step 1');
    await describe(page, MY_HOODIE);
    await toItem(page);
    assert.deepStrictEqual(await matched(page, 'input[name="ff-unit"], #ff-units-strip'), [], 'no unit choice in step 2');
    await centreBackItem(context, page);
    assert.strictEqual(posted.length, 1);
    assert.deepStrictEqual(posted[0].reference.garment.anchor.measurements, MINE_CM, 'what is sent is what was kept, in its own unit');
    assert.ok(posted[0].chart && Array.isArray(posted[0].chart.sizes) && posted[0].chart.sizes.length > 0, 'the chart as read, every size');
    /* the server's decision for this pair is not OK (too few measured the same way): no size drawn */
    assert.deepStrictEqual(await noSize(page), [UNAVAILABLE_SAID, 0]);
    await context.close();
  });

  await test('Change returns to step 1: the garment kept, its size still pressed, step 2 closed and Next waiting behind Use; another size pressed and Use opens step 2 again naming it — nothing corrupted, nothing measured', async () => {
    const context = await openContext();
    const page = await context.newPage();
    await open(page, 'index.html');
    await pickOwned(page, 'uniqlo hoodie', 'E475378-000', 'M');
    await pressUse(page);
    await step2Open(page);
    assert.match(await againstNow(page), /^Comparing against: UNIQLO .+ · Size M$/);
    const label = await page.evaluate(() => window.FindFitReference.labelReference());
    assert.deepStrictEqual([label.size, label.url, label.record], ['M', recordUrl(UQ_HOODIE_ID), true], 'the exact product and size, one of Fynd’s records');
    /* Change: back to step 1, the garment's sizes to change */
    await page.click('#ff-against-change');
    await page.waitForFunction(() => document.getElementById('ff-step-target').hidden);
    await page.waitForSelector('#ffr-pick[data-status="ready"] .ffr-size-pill[aria-pressed="true"][data-size="M"]');
    assert.deepStrictEqual(await page.evaluate(() => [window.FindFitReference.current().garment.anchor.size, window.FindFitReference.labelReference().size, window.FindFitReference.usable().ok]), ['M', 'M', false], 'still the same garment, still its label');
    assert.strictEqual(await page.isVisible('#ffr-use'), true);
    assert.strictEqual(await page.isHidden('#ff-next-step'), true, 'one primary action while its sizes are open');
    assert.strictEqual(await againstNow(page), null);
    assert.strictEqual(await formCount(page), 0);
    /* another size, then Use: step 2 again, naming it */
    await page.click('#ffr-pick .ffr-size-pill[data-size="L"]');
    assert.strictEqual(await page.evaluate(() => window.FindFitReference.current().garment.anchor.size), 'M', 'pressing a size keeps nothing');
    await pressUse(page);
    await step2Open(page);
    assert.match(await againstNow(page), /^Comparing against: UNIQLO .+ · Size L$/);
    assert.strictEqual(await page.evaluate(() => window.FindFitReference.current().garment.anchor.measurements), undefined, 'nothing measured');
    await context.close();
  });

  await test('Compare fit while it runs: busy, said so, and sent once however often it is pressed — then ready again, with the result beneath the steps and as wide as them', async () => {
    const context = await openContext();
    const page = await context.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await asPageRead(context, UQ_OVERSIZED);
    await open(page, 'index.html');
    await keepVisit(page, 'hoodies', MEASURED_EVERY_WAY);
    await openLinkBox(page);
    await page.fill('#ffi-link', UQ_OVERSIZED);
    await page.press('#ffi-link', 'Enter');
    await itemFound(page);
    let sent = 0;
    let release;
    const held = new Promise((r) => { release = r; });
    await page.route('**/api/size-recommendation?compare=1&candidate=1', async (route) => { sent += 1; await held; await route.continue(); });
    /* the tick: compared at once */
    await page.check('#ffi-confirm');
    await page.waitForSelector('#ff-submit[aria-busy="true"]');
    assert.deepStrictEqual(await page.evaluate(() => { const b = document.getElementById('ff-submit'); return [b.textContent, b.disabled, document.getElementById('ff-submit-note').textContent, document.getElementById('fit-compare').dataset.verdict]; }), ['Comparing…', true, 'Comparing…', 'loading']);
    /* pressed again, and by keyboard: nothing more is sent */
    await page.click('#ff-submit', { force: true });
    await page.evaluate(() => document.getElementById('ff-form').requestSubmit());
    await page.waitForTimeout(200);
    assert.strictEqual(sent, 1, 'one request');
    release();
    await resultDone(page);
    assert.deepStrictEqual(await page.evaluate(() => { const b = document.getElementById('ff-submit'); return [b.textContent, b.disabled, b.hasAttribute('aria-busy'), document.getElementById('ff-submit-note').textContent]; }), ['Compare sizes', false, false, 'Your comparison is shown above.']);
    assert.strictEqual(sent, 1);
    /* the result beneath both steps, aligned with them */
    /* the result right under the item's header, before its measurements — in the page's own order too */
    const geo = await page.evaluate(() => { const r = (sel) => document.querySelector(sel).getBoundingClientRect(); return { step: r('#ff-step-target'), head: r('#ffi-head'), card: r('#fit-result-card'), chart: r('#ffi-found') }; });
    assert.ok(geo.card.top >= geo.head.bottom && geo.card.bottom <= geo.chart.top, `between the item's header and its chart: ${JSON.stringify(geo)}`);
    assert.ok(geo.card.left >= geo.step.left - 1 && geo.card.right <= geo.step.right + 1, 'inside step 2');
    assert.deepStrictEqual(await page.$$eval('#ffi-head, #fit-result, #ffi-found, #ff-submit', (ns) => ns.map((n) => n.id)), ['ffi-head', 'fit-result', 'ffi-found', 'ff-submit']);
    await context.close();
  });

  await test('a size pressed keeps nothing: no garment kept, nothing saved to this tab or an account, Next and step 2 wait — until Use this garment, which keeps the exact product and size and opens step 2', async () => {
    const context = await openContext();
    const page = await context.newPage();
    const writes = [];
    page.on('request', (r) => { if (r.method() !== 'GET' && /fit-profile|account/.test(r.url())) writes.push(r.url()); });
    const compares = [];
    page.on('request', (r) => { if (/[?&](compare|estimate)=1/.test(r.url())) compares.push(r.url()); });
    await open(page, 'index.html');
    await pickOwned(page, 'uniqlo sweatshirt', 'E475377-000', 'L');
    assert.strictEqual(await page.getAttribute('#ff-reference', 'data-visit'), 'empty', 'nothing kept');
    assert.strictEqual(await page.evaluate(() => sessionStorage.getItem('fynd:find-fit:reference')), null, 'nothing kept in this tab');
    assert.deepStrictEqual(await page.evaluate(() => [document.getElementById('ff-step-target').hidden, document.getElementById('ff-next-step').hidden]), [true, true], 'step 2 and Next wait');
    assert.deepStrictEqual([writes, compares], [[], []], 'nothing saved, nothing compared');
    await pressUse(page);
    await step2Open(page);
    const kept = await page.evaluate(() => window.FindFitReference.current());
    assert.deepStrictEqual([kept.type, kept.garment.anchor.size, kept.garment.anchor.product.url, kept.garment.anchor.measurements], ['sweatshirts', 'L', recordUrl('uniqlo-e475377-sweatshirt-us'), undefined]);
    assert.deepStrictEqual(writes, [], 'Use keeps it for the visit, not to an account');
    await context.close();
  });

  await test('Find Fit, too few in common: the server’s own decision is not OK, so no size, no closest size and no figure — one neutral line and why, once; the item’s own measurements opened to read; nothing more is asked of the shopper', async () => {
    const context = await openContext();
    const page = await context.newPage();
    await open(page, 'index.html');
    await describe(page, MY_HOODIE);
    await toItem(page);
    const answer = page.waitForResponse((r) => /compare=1&candidate=1/.test(r.url())).then((r) => r.json());
    await centreBackItem(context, page);
    const got = await answer;
    assert.notStrictEqual(got.decision && got.decision.outcome, 'OK', 'the server gives no size for this pair');
    assert.deepStrictEqual(await noSize(page), [UNAVAILABLE_SAID, 0]);
    assert.doesNotMatch(await page.textContent('#fit-compare'), /Reliability|Recommended|Too few measurements|Enter more/);
    assert.strictEqual(got.decision.outcome, 'INSUFFICIENT_DATA');
    /* why, from the server's own decision, in one plain sentence — not repeated on the item's card */
    /* and, from the server's own measurementRequest, what measured this chart's way would let them be compared — named, never asked for on this page */
    assert.strictEqual(await page.textContent('#fit-compare .ff-unavailable-why'), 'These garments don’t share enough measurements taken the same way yet. Your garment’s length from the centre back, sleeve from the centre back and shoulders at the broadest point — measured the way this chart measures — would let Fynd compare them. Add them to your garment in the Fynd extension and press Use in Find Fit again, or save your garment with them on your fit profile.');
    assert.ok(!/share enough measurements/.test(await page.textContent('#ffi-found')));
    /* the item's measurements, as read from its page, opened by themselves — no size picked out on them */
    assert.strictEqual(await page.$eval('#ffi-details', (d) => d.open), true);
    assert.ok(await page.$$eval('#ffi-details tbody tr', (rs) => rs.length) > 0);
    assert.deepStrictEqual(await matched(page, '#ffi-found .is-estimated'), []);
    assert.strictEqual(await formCount(page), 0);
    await context.close();
  });

  await test('a saved hoodie with only its chest: never the reference — step 2 stays closed, Next hidden, step 1 says to search for the exact garment, and nothing is compared', async () => {
    const context = await openContext();
    const page = await signedIn(context, 'three@e2e.test');
    await fitProfiles.saveGuide((await users.byEmail('three@e2e.test')).id, { garments: { hoodies: { favorite: 'perfect', anchor: { brand: 'Carhartt', size: 'L', construction: 'set-in', measurements: { unit: 'cm', chestWidth: '58' } } } } });
    const compares = [];
    page.on('request', (r) => { if (/[?&](compare|estimate|candidate)=1/.test(r.url())) compares.push(r.url()); });
    await open(page, 'index.html');
    await page.waitForSelector('#ff-reference[data-state="saved"]', { state: 'attached' });
    await page.waitForFunction(() => window.FindFitReference && window.FindFitReference.usable().why === 'too-few');
    assert.deepStrictEqual(await page.evaluate(() => [document.getElementById('ff-step-target').hidden, document.getElementById('ff-next-step').hidden]), [true, true]);
    assert.strictEqual(await page.textContent('#ff-ref-need'), 'Search for the exact garment you own, pick the size on its label, then press “Use this garment”.');
    assert.ok(!/measure/i.test(await page.textContent('#ff-ref-need')), 'never asked to measure');
    await page.waitForTimeout(300);
    assert.deepStrictEqual(compares, []);
    await context.close();
  });

  await test('a saved hoodie with no chest (shoulders, length and sleeve): never the reference — nothing is compared by Enter or a forced press, and there is no field to focus', async () => {
    const context = await openContext();
    const page = await signedIn(context, 'nochest@e2e.test');
    await fitProfiles.saveGuide((await users.byEmail('nochest@e2e.test')).id, { garments: { hoodies: { favorite: 'perfect', anchor: { brand: 'Carhartt', size: 'L', construction: 'set-in', measurements: { unit: 'cm', bodyLength: '68', shoulderWidth: '50', sleeveLength: '62' } } } } });
    const compares = [];
    page.on('request', (r) => { if (/[?&](compare|estimate|candidate)=1/.test(r.url())) compares.push(r.url()); });
    await open(page, 'index.html');
    await page.waitForSelector('#ff-reference[data-state="saved"]', { state: 'attached' });
    await page.waitForFunction(() => window.FindFitReference && window.FindFitReference.usable().why === 'no-chest');
    /* a forced press and the form's own submit: nothing sent */
    await page.$eval('#ff-submit', (b) => b.click());
    await page.evaluate(() => document.getElementById('ff-form').requestSubmit());
    await page.waitForTimeout(300);
    assert.deepStrictEqual(compares, [], 'nothing sent');
    assert.strictEqual(await page.isHidden('#ff-step-target'), true);
    assert.strictEqual(await formCount(page), 0, 'no measurement field to focus');
    assert.strictEqual(await page.isHidden('#fit-result'), true);
    await context.close();
  });

  await test('Find Fit, methods: a chart measuring the sleeve and length from the centre back is never set beside a garment measured from the shoulder — the garment’s own methods travel unchanged, the server decides, and no size is drawn', async () => {
    const context = await openContext();
    const page = await context.newPage();
    const posted = [];
    page.on('request', (r) => { if (r.method() === 'POST' && /candidate=1/.test(r.url())) posted.push(r.postDataJSON()); });
    await open(page, 'index.html');
    const SHOULDER = { registry: 1, chestWidth: 'flat-width-armpit-to-armpit', bodyLength: 'high-point-shoulder-to-hem', shoulderWidth: 'seam-to-seam', sleeveLength: 'shoulder-seam-to-cuff' };
    await keepVisit(page, 'hoodies', { brand: 'Carhartt', size: 'L', construction: 'set-in', measurements: MINE_CM, methods: SHOULDER });
    await toItem(page);
    const answer = page.waitForResponse((r) => /compare=1&candidate=1/.test(r.url())).then((r) => r.json());
    await centreBackItem(context, page);
    const got = await answer;
    /* the server's own reason: the length, sleeve and shoulders are measured differently on the two garments */
    assert.strictEqual(got.decision.outcome, 'INSUFFICIENT_DATA');
    assert.deepStrictEqual(got.decision.reasons.filter((r) => r.code === 'incompatible-methods').map((r) => r.dim).sort(), ['bodyLength', 'shoulderWidth', 'sleeveLength']);
    assert.strictEqual(posted.length, 1);
    assert.deepStrictEqual(posted[0].reference.garment.anchor.methods, SHOULDER, 'the garment’s own methods, as kept');
    assert.ok(Array.isArray(posted[0].chart.sizes) && posted[0].chart.sizes.length > 0, 'the chart as read');
    assert.deepStrictEqual(await noSize(page), [UNAVAILABLE_SAID, 0]);
    await context.close();
  });

  await test('Find Fit, NO_MATCH: a decision that no size meets the comparison criteria draws no size — not the size that misses, not "the closest" — only the neutral line', async () => {
    const context = await openContext();
    const page = await context.newPage();
    await asPageRead(context, UQ_OVERSIZED);
    await open(page, 'index.html');
    await keepVisit(page, 'hoodies', MEASURED_EVERY_WAY);
    /* the server's own answer for this pair, then its decision turned to NO_MATCH, as the server sends one */
    const real = page.waitForResponse((r) => /compare=1&candidate=1/.test(r.url())).then((r) => r.json());
    await openLinkBox(page);
    await page.fill('#ffi-link', UQ_OVERSIZED);
    await page.press('#ffi-link', 'Enter');
    await itemFound(page);
    await page.check('#ffi-confirm');
    await resultDone(page);
    const answer = await real;
    assert.strictEqual(answer.decision.outcome, 'OK', 'the pair itself compares');
    const closest = answer.decision.size;
    const noMatch = Object.assign({}, answer, { comparison: Object.assign({}, answer.comparison, { status: 'partial', recommended: null, closest, withheld: 'outside-tolerance' }), decision: Object.assign({}, answer.decision, { outcome: 'NO_MATCH', size: null, confidence: null }) });
    await page.route('**/api/size-recommendation?compare=1&candidate=1', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(noMatch) }));
    /* the same item compared again: its tick taken back (the result goes), then given again */
    await page.uncheck('#ffi-confirm');
    await page.check('#ffi-confirm');
    assert.deepStrictEqual(await noSize(page), [UNAVAILABLE_SAID, 0]);
    assert.doesNotMatch(await page.textContent('#fit-compare'), new RegExp(`closest|Size ${closest}\\b|doesn’t match|Recommended|Reliability`, 'i'));
    /* why, from the decision itself: no size meets the criteria — no size named */
    assert.strictEqual(await page.textContent('#fit-compare .ff-unavailable-why'), 'None of this item’s sizes meets the current fit criteria.');
    assert.strictEqual(await page.$eval('#ffi-details', (d) => d.open), true, 'the item’s measurements opened to read');
    await context.close();
  });

  await test('Find Fit: the server’s decision is the only authority — an OK garment comparison shows its size; the same answer beside an INSUFFICIENT_DATA decision, with no decision, with a size the decision doesn’t give, or called another result type shows none; with no garment of yours, nothing is sent', async () => {
    const context = await openContext();
    const page = await context.newPage();
    const sent = [];
    page.on('request', (r) => { if (/[?&](compare|estimate|candidate)=1/.test(r.url())) sent.push(r.url()); });
    await asPageRead(context, UQ_OVERSIZED);
    await open(page, 'index.html');
    /* no garment yet: Next waits and says why; the item step and Compare sizes are not there, nothing is sent */
    await page.waitForSelector('#ff-reference .ffr-form');
    assert.deepStrictEqual(await page.evaluate(() => [document.getElementById('ff-next').disabled, document.getElementById('ff-step-target').hidden, document.querySelector('.ff-action').hidden]), [true, true, true]);
    assert.strictEqual(await page.textContent('#ff-next-note'), 'Choose a garment you own and the size on its label.');
    await page.press('#ffr-search', 'Enter');
    await page.waitForTimeout(300);
    assert.deepStrictEqual(sent, [], 'nothing sent');
    assert.strictEqual(await page.isHidden('#fit-result'), true);
    /* the real answer for a garment kept and the item read from its page: OK, and its size shown */
    await keepVisit(page, 'hoodies', MEASURED_EVERY_WAY);
    const real = page.waitForResponse((r) => /compare=1&candidate=1/.test(r.url())).then((r) => r.json());
    /* the item found and ticked; found already, its tick taken back and given again: compared afresh */
    const findItem = async () => {
      if (await page.$('#ffi-confirm')) {
        await page.uncheck('#ffi-confirm');
        await page.waitForFunction(() => document.getElementById('fit-result').hidden);
      } else {
        await openLinkBox(page);
        await page.fill('#ffi-link', UQ_OVERSIZED);
        await page.press('#ffi-link', 'Enter');
        await itemFound(page);
      }
      await page.check('#ffi-confirm');
      await page.waitForSelector('#fit-compare:not([hidden]):not([data-verdict="loading"]) .fit-compare-title', { timeout: 15000 });
    };
    await findItem();
    const answer = await real;
    assert.deepStrictEqual([answer.decision.outcome, answer.resultType], ['OK', 'garment-comparison']);
    assert.strictEqual((await page.textContent('#fit-compare .fit-compare-recommended')).trim(), `Recommended size: ${answer.decision.size}`, 'an OK decision: its own size');
    /* the same answer, overruled in ways the page must never trust */
    const bodies = [
      Object.assign({}, answer, { decision: Object.assign({}, answer.decision, { outcome: 'INSUFFICIENT_DATA', size: null, confidence: null, reasons: [{ code: 'missing-required-measurement', dim: 'chestWidth', side: 'target', required: true }], messages: ['Every comparison needs the chest width.'] }) }),
      Object.assign({}, answer, { decision: null }),
      Object.assign({}, answer, { decision: Object.assign({}, answer.decision, { outcome: 'OK', size: 'XXXL' }) }),
      Object.assign({}, answer, { resultType: 'body-estimate' })
    ];
    for (const body of bodies) {
      await page.unroute('**/api/size-recommendation?compare=1&candidate=1').catch(() => {});
      await page.route('**/api/size-recommendation?compare=1&candidate=1', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) }));
      await findItem();
      assert.strictEqual(await page.$$eval('#fit-compare .fit-compare-recommended, #fit-compare .ff-estimate-title', (ns) => ns.length), 0, 'no size the decision didn’t give');
      assert.doesNotMatch(await page.textContent('#fit-compare'), /Recommended size|Estimated size|Reliability/i);
    }
    await context.close();
  });

  await test('Find Fit signed in with a saved hoodie: the saved garment is used, never sent — the record path’s own answer, a size only on an OK decision', () => asChecked(UQ_PAIR, async () => {
    const context = await openContext();
    const page = await signedIn(context, 'mae@e2e.test');
    const user = await users.byEmail('mae@e2e.test');
    await fitProfiles.saveGuide(user.id, { garments: { hoodies: { favorite: 'perfect', anchor: { brand: 'Carhartt', size: 'L', construction: 'set-in', measurements: { unit: 'cm', chestWidth: '58', bodyLength: '68', shoulderWidth: '50', sleeveLength: '62' } } } } });
    await open(page, 'index.html');
    await page.waitForSelector('#ff-reference[data-state="saved"]', { state: 'attached' });
    assert.match(await page.textContent('#ff-reference'), /Carhartt/);
    const sent = [];
    page.on('request', (r) => { if (new RegExp(`product=${UQ_HOODIE_ID}&compare=1`).test(r.url())) sent.push(r.postData() ? JSON.parse(r.postData()) : null); });
    const answer = hoodieAnswer(page);
    await compareItem(page);
    const got = await answer;
    assert.strictEqual(sent.length, 1, 'one request');
    assert.ok(!sent[0] || !('reference' in sent[0]), 'the saved garment stays on the server');
    /* measured at home from the shoulder, UNIQLO's record from the centre back: the server decides INSUFFICIENT_DATA — no size */
    assert.deepStrictEqual([got.decision.outcome, got.resultType], ['INSUFFICIENT_DATA', 'garment-comparison']);
    assert.deepStrictEqual(await noSize(page), [UNAVAILABLE_SAID, 0]);
    await context.close();
  }));

  await test('Find Fit on a 360px phone: one column, the garment found and used, then the item picked — no sideways scroll, the neutral line readable', async () => {
    const context = await openContext();
    const page = await context.newPage();
    await page.setViewportSize({ width: 360, height: 740 });
    await open(page, 'index.html');
    await pickOwned(page, 'Nike Club', 'FN3859', 'M');
    await pressUse(page);
    await step2Open(page);
    /* Nike publishes only the body, Zara's hoodie only the garment: not even a preliminary estimate */
    await pickItem(page, 'zara heavyweight hoodie', '00761810');
    assert.deepStrictEqual(await noSize(page), [UNAVAILABLE_SAID, 0]);
    const geometry = await page.evaluate(() => ({
      scroll: document.documentElement.scrollWidth - window.innerWidth,
      ref: document.getElementById('ff-step-reference').getBoundingClientRect().top,
      item: document.getElementById('ff-step-target').getBoundingClientRect().top,
      width: document.getElementById('ff-step-target').getBoundingClientRect().width,
      result: document.getElementById('fit-compare').getBoundingClientRect().right
    }));
    assert.ok(geometry.scroll <= 0, `no sideways scroll (${geometry.scroll}px)`);
    assert.ok(geometry.ref < geometry.item, 'the garment first');
    assert.ok(geometry.width <= 360 && geometry.result <= 360, JSON.stringify(geometry));
    await context.close();
  });


  const CARHARTT = { type: 'hoodies', size: 'L', brand: 'Carhartt', measurements: { unit: 'cm', chestWidth: 58, bodyLength: 68, shoulderWidth: 50, sleeveLength: 62 } };
  /* the garment's form is never locked: it's there from the start (shown once the item can be compared) */
  const unlockWith = async (page) => {
    await page.waitForSelector('#ff-reference[data-locked="false"]', { state: 'attached' });
  };


  await test('a guest with a garment kept for the visit (UNIQLO pair checked in memory), without signing in, then the item by its link, gets the honest answer — then, only then, the offer to save; "Not now" leaves the result, and the garment stays for the visit', () => asChecked(UQ_PAIR, async () => {
    const context = await openContext();
    const page = await context.newPage();
    await open(page, 'index.html');
    await page.waitForSelector('#ff-reference[data-state="signed-out"][data-locked="false"] .ffr-form');
    await unlockWith(page);
    /* nothing to type and nothing to use before a product is picked: no form to say what's wrong in */
    assert.strictEqual(await formCount(page), 0);
    assert.strictEqual(await page.isVisible('#ffr-use'), false);
    assert.strictEqual(await page.$('#ff-reference .ff-ref--visit'), null);
    /* a garment kept on an earlier visit, with measurements of its own */
    await describe(page, CARHARTT);
    assert.match(await page.textContent('.ff-ref--visit'), /^Your garment: Carhartt hoodie · Size L[\s\S]*Measured: Chest, flat 58 cm[\s\S]*Kept for this visit\. Not saved to an account\./);
    assert.strictEqual(await page.isHidden('#ff-save'), true, 'still no offer: nothing compared yet');
    /* measured from the shoulder, UNIQLO from the centre back: too few in common, so no size — one neutral line */
    await compareItem(page);
    assert.deepStrictEqual(await noSize(page), [UNAVAILABLE_SAID, 0], 'no size invented for a guest');
    /* after the result: the offer, beneath it */
    await page.waitForSelector('#ff-save[data-state="offer"]');
    assert.strictEqual(await page.textContent('#ff-save .ff-save-title'), 'Save this garment for next time?');
    assert.match(await page.textContent('#ff-save'), /Sign in to save it to your free fit profile, so you can compare future items against it\.[\s\S]*Only your account can read your fit profile\./);
    assert.deepStrictEqual(await page.$$eval('#ff-save button', (bs) => bs.map((b) => b.textContent)), ['Sign in to save', 'Not now']);
    assert.ok(await page.$eval('#fit-compare', (v) => Boolean(v.compareDocumentPosition(document.getElementById('ff-save')) & Node.DOCUMENT_POSITION_FOLLOWING)), 'after the result, never in its place');
    const before = await page.textContent('#fit-compare');
    await page.click('#ff-save .ff-save-dismiss');
    assert.strictEqual(await page.isHidden('#ff-save'), true);
    assert.strictEqual(await page.textContent('#fit-compare'), before, 'the result is still there, unchanged');
    assert.strictEqual(await page.isVisible('#fit-compare'), true);
    /* nothing about the garment in any address, and nothing stored for a guest */
    assert.ok(!/Carhartt|chestWidth|58/.test(page.url()));
    assert.ok(!apiRequests.some((r) => /Carhartt|chestWidth/.test(r.search || '')));
    /* the garment stays for the visit; turned down once, the offer isn't repeated for it */
    await page.reload();
    /* kept for the visit, and the item with it: Fynd's checked record is kept by its link only and looked up again, then compared */
    await page.waitForSelector('#ff-reference .ff-ref--visit', { state: 'attached' });
    await page.waitForFunction(() => window.FindFitItem && window.FindFitItem.state() === 'automatic');
    assert.strictEqual(await page.evaluate(() => window.FindFitItem.product().url), UQ_HOODIE_LINK, 'the item looked up again by its link');
    if (await page.isHidden('#ff-step-target')) await page.click('#ff-next');
    await page.waitForSelector('#fit-compare:not([hidden]):not([data-verdict="loading"]) .fit-compare-title', { timeout: 15000 });
    assert.strictEqual(await page.isHidden('#ff-save'), true, 'not offered again for the same garment');
    /* removed: back to an empty form — the item compared again was checked again, so the garment is still asked for */
    await clickIn(page, '.ff-ref-remove');
    await page.waitForSelector('#ff-reference[data-visit="empty"][data-locked="false"] .ffr-form');
    await context.close();
  }));

  await test('a guest\'s garment is compared through the real engine on the record path (UNIQLO pair checked in memory): sent in the body, never the address — then signing in keeps it and the result, and saving waits for an explicit yes', () => asChecked(UQ_PAIR, async () => {
    const context = await openContext();
    const page = await context.newPage();
    const posted = [];
    const counters = [];
    page.on('request', (r) => {
      if (r.method() !== 'POST' || !/size-recommendation/.test(r.url())) return;
      /* the anonymous counters go apart: they must carry nothing of the shopper's */
      if (/[?&]check=1$/.test(r.url())) return;
      (/[?&]metrics=1$/.test(r.url()) ? counters : posted).push({ url: r.url(), body: r.postDataJSON() });
    });
    await open(page, 'index.html');
    await unlockWith(page);
    /* the garment: UNIQLO's sweatshirt by its link (its tracking dropped) and the size on its label — a checked product */
    await describe(page, { type: 'sweatshirts', size: 'M', brand: 'UNIQLO', product: 'https://www.uniqlo.com/us/en/products/E475377-000/00?colorDisplayCode=09' });
    /* the item, UNIQLO's hoodie by its link: compared on the record path, both records checked */
    const answer = hoodieAnswer(page);
    await compareItem(page);
    const expected = await answer;
    assert.deepStrictEqual([expected.decision.outcome, expected.resultType], ['OK', 'garment-comparison']);
    const ref77 = posted.find((p) => p.body && p.body.reference).body.reference;
    const engine77 = require('../api/_sizing/engine').compare(Object.assign(Schema.empty(), { garments: { [ref77.type]: Object.assign(Schema.emptyGarment(ref77.type), ref77.garment) } }), require('../api/_sizing/records').byId(UQ_HOODIE_ID));
    assert.deepStrictEqual([engine77.status, engine77.recommended], ['ok', expected.decision.size], 'the engine, called here, gives the same size');
    assert.strictEqual(await page.getAttribute('#fit-compare', 'data-verdict'), 'recommended');
    assert.strictEqual((await page.textContent('#fit-compare .fit-compare-recommended')).trim(), `Verified Recommended Size: ${expected.decision.size}`, 'the engine\'s own answer');
    assert.strictEqual(await page.textContent('#fit-compare .ff-verified-tag'), 'Verified Fit Match');
    assert.strictEqual(await page.textContent('#fit-compare .ff-basis'), 'Based on verified garment measurements');
    /* "Bought it?" for a guest: says to sign in, asks nothing of the feedback endpoint */
    const fbAsked = [];
    const onFb = (r) => { if (/fit-profile/.test(r.url())) fbAsked.push(r.url()); };
    page.on('request', onFb);
    await page.click('#ff-feedback summary');
    await page.waitForSelector('#ff-feedback .fyf-note a[href="account.html"]');
    assert.match(await page.textContent('#ff-feedback'), /Sign in to Fynd to keep how it fit/);
    assert.deepStrictEqual(fbAsked, []);
    page.off('request', onFb);
    await page.click('#ff-feedback summary');
    /* the one comparison that carried the garment: a POST, the garment and the item in its body, nothing in the address */
    assert.strictEqual(posted.length, 1);
    /* and the counters: event names and two numbers, nothing else — no garment, product, size or link */
    counters.forEach((c) => {
      assert.deepStrictEqual(Object.keys(c.body), ['events']);
      c.body.events.forEach((e) => assert.ok(Object.keys(e).every((k) => ['name', 'surface', 'value'].includes(k)) && (e.value === undefined || typeof e.value === 'number'), JSON.stringify(e)));
      assert.doesNotMatch(JSON.stringify(c.body), /UNIQLO|uniqlo|sweatshirt|"M"/);
    });
    assert.match(posted[0].url, new RegExp(`/api/size-recommendation\\?product=${UQ_HOODIE_ID}&compare=1$`));
    assert.deepStrictEqual(posted[0].body.reference.type, 'sweatshirts');
    assert.strictEqual(posted[0].body.reference.garment.anchor.product.url, 'https://www.uniqlo.com/us/en/products/E475377-000/00', 'the link kept without its tracking');
    assert.ok(!('candidate' in posted[0].body), 'nothing typed travels: the item is its record');
    const result = await page.textContent('#fit-compare');
    /* sign in to save: an account made right here, the page and the result kept */
    await page.waitForSelector('#ff-save[data-state="offer"]');
    await page.click('#ff-save .ff-save-signin');
    await page.waitForSelector('#ff-save[data-state="auth"]');
    await page.click('#ff-save .ff-save-mode');
    await page.fill('#ffs-name', 'Vera');
    await page.fill('#ffs-email', 'vera@e2e.test');
    await page.fill('#ffs-password', PASSWORD);
    await page.fill('#ffs-confirm', PASSWORD);
    await page.click('#ff-save .ff-save-submit');
    await page.waitForSelector('#ff-save[data-state="confirm"]');
    assert.ok(/index\.html$/.test(page.url()), 'still on Find Fit');
    assert.strictEqual(await page.textContent('#fit-compare'), result, 'the result untouched');
    assert.match(await page.textContent('#ff-save'), /Save your UNIQLO sweatshirt in size M to your free fit profile, so you can compare future items against it\./);
    /* signed in, and still nothing saved: saving is its own yes */
    assert.strictEqual(await savedProfile('vera@e2e.test'), null, 'signing in saved nothing');
    assert.match(await page.textContent('.ff-ref--visit'), /Your garment: UNIQLO sweatshirt · Size M/, 'the garment kept across signing in');
    /* saved on the yes; the saved garment is then the reference, and the item (found by its link) is compared
       again by itself against it — on the record path, the saved garment never sent */
    const recompared = page.waitForRequest((r) => new RegExp(`product=${UQ_HOODIE_ID}&compare=1`).test(r.url()) && !r.postData());
    await page.click('#ff-save .ff-save-confirm');
    await recompared;
    await page.waitForSelector('#fit-compare[data-verdict="recommended"]:not([hidden])');
    assert.strictEqual((await page.textContent('#fit-compare .fit-compare-recommended')).trim(), `Verified Recommended Size: ${expected.decision.size}`, 'the same answer, now against the saved garment');
    /* and the confirmation stays beside that result: Saved, with the way to the fit profile */
    await page.waitForSelector('#ff-save[data-state="saved"]:not([hidden])');
    assert.match(await page.textContent('#ff-save'), /Saved your .+ to your fit profile\. View your fit profile/);
    const stored = (await savedProfile('vera@e2e.test')).garments.sweatshirts;
    /* saved as the visit held it: this garment was kept by describe() (a stored fixture with its own answer), and
       Find Fit's save passes that answer on unchanged — it neither adds one nor takes one away */
    assert.deepStrictEqual([stored.favorite, stored.anchor.brand, stored.anchor.size, stored.anchor.product.url], ['perfect', 'UNIQLO', 'M', 'https://www.uniqlo.com/us/en/products/E475377-000/00']);
    /* now the saved one is the reference, and the visit's is cleared */
    await page.waitForSelector('#ff-reference[data-state="saved"] .ff-ref[data-kind="sweatshirts"]', { state: 'attached' });
    assert.strictEqual(await page.evaluate(() => sessionStorage.getItem('fynd:find-fit:reference')), null);
    await context.close();
  }));

  await test('a guest\'s garment with only a brand and a size: a label with no exact product is not a reference — Next waits and says to find the exact garment, nothing is compared; the exact product found and used, step 2 opens and the item is compared', () => asChecked(UQ_PAIR, async () => {
    const context = await openContext();
    const page = await context.newPage();
    const compares = [];
    page.on('request', (r) => { if (/[?&]compare=1/.test(r.url())) compares.push(r.url()); });
    await open(page, 'index.html');
    await unlockWith(page);
    await describe(page, { type: 'hoodies', size: 'L', brand: 'Champion' });
    assert.deepStrictEqual(await page.evaluate(() => [document.getElementById('ff-next').disabled, document.getElementById('ff-step-target').hidden, window.FindFitReference.labelReference()]), [true, true, null]);
    assert.match(await page.textContent('#ff-next-note'), /Search for the exact garment you own/);
    assert.deepStrictEqual(compares, [], 'nothing compared on a label');
    /* the exact garment, found and its size pressed, then Use: step 2 at once, then the item, compared */
    await clickIn(page, '#ff-reference .ff-ref-edit');
    await pickOwned(page, 'uniqlo hoodie', 'E475378-000', 'L');
    await pressUse(page);
    await step2Open(page);
    assert.match(await againstNow(page), /· Size L$/);
    await itemByLink(page, UQ_SWEATSHIRT_LINK);
    await page.waitForSelector('#fit-compare:not([hidden]):not([data-verdict="loading"]) .fit-compare-title', { timeout: 15000 });
    assert.strictEqual(compares.length, 1);
    await page.waitForSelector('#ff-save[data-state="offer"]');
    await context.close();
  }));

  await test('signing in to an account that already holds a garment of that kind: the offer says it would replace it, and "Not now" saves nothing', () => asChecked(UQ_PAIR, async () => {
    const context = await openContext();
    const setup = await signedIn(context, 'wren@e2e.test');
    await fitProfiles.saveGuide((await users.byEmail('wren@e2e.test')).id, { garments: { hoodies: { favorite: 'perfect', anchor: { brand: 'Nike', size: 'M' } } } });
    await setup.evaluate(() => window.Account.logout());
    const page = await context.newPage();
    await open(page, 'index.html');
    await unlockWith(page);
    await describe(page, CARHARTT);
    await compareItem(page);
    await page.waitForSelector('#ff-save[data-state="offer"]');
    await page.click('#ff-save .ff-save-signin');
    await page.fill('#ffs-email', 'wren@e2e.test');
    await page.fill('#ffs-password', 'wrong-password-here');
    await page.click('#ff-save .ff-save-submit');
    await page.waitForSelector('#ff-save .form-error.show');
    assert.strictEqual(await page.getAttribute('#ff-save', 'data-state'), 'auth', 'a wrong password keeps the form');
    await page.fill('#ffs-password', PASSWORD);
    await page.click('#ff-save .ff-save-submit');
    await page.waitForSelector('#ff-save[data-state="confirm"]');
    assert.match(await page.textContent('#ff-save .ff-save-replace'), /This replaces the hoodie saved on your fit profile \(Nike, M\)\./);
    await page.click('#ff-save .ff-save-dismiss');
    assert.strictEqual(await page.isHidden('#ff-save'), true);
    assert.strictEqual(await page.getAttribute('#fit-compare', 'data-verdict'), 'estimate-unavailable', 'the result stays');
    const stored = (await savedProfile('wren@e2e.test')).garments.hoodies;
    assert.deepStrictEqual([stored.anchor.brand, stored.anchor.size], ['Nike', 'M'], 'nothing replaced without a yes');
    await context.close();
  }));

  await test('signed in with a saved reference: Find Fit uses it as before — no form, no offer to save', async () => {
    const context = await openContext();
    const page = await signedIn(context, 'xia@e2e.test');
    await fitProfiles.saveGuide((await users.byEmail('xia@e2e.test')).id, { garments: { hoodies: { favorite: 'perfect', anchor: { brand: 'Carhartt', size: 'L', construction: 'set-in', measurements: { unit: 'cm', chestWidth: 58, bodyLength: 68, shoulderWidth: 50, sleeveLength: 62 } } } } });
    await open(page, 'index.html');
    await page.waitForSelector('#ff-reference[data-state="saved"] .ff-ref[data-kind="hoodies"]', { state: 'attached' });
    assert.strictEqual(await page.$('#ff-reference .ffr-form'), null);
    assert.strictEqual(await page.getAttribute('.ff-ref[data-kind="hoodies"] .ff-ref-change', 'href'), 'fit-profile.html?for=hoodies&from=find-fit');
    /* UNIQLO's hoodie, by its link: production approves no record, so it is held — no size, one neutral line; the saved garment used, nothing to save */
    await compareItem(page);
    assert.deepStrictEqual(await noSize(page), [UNAVAILABLE_SAID, 0]);
    assert.strictEqual(await page.isHidden('#ff-save'), true, 'nothing to save');
    await context.close();
  });

  await test('signed in with nothing saved: the same search, from the start; after a comparison the offer asks only for the yes, and saving keeps every other garment', () => asChecked(UQ_PAIR, async () => {
    const context = await openContext();
    const page = await signedIn(context, 'yael@e2e.test');
    await fitProfiles.saveGuide((await users.byEmail('yael@e2e.test')).id, { garments: { jeans: { anchor: { brand: 'Levi’s', size: '32', length: '32' } } } });
    await open(page, 'index.html');
    await page.waitForSelector('#ff-reference[data-state="none"][data-locked="false"] .ffr-form', { state: 'attached' });
    await unlockWith(page);
    await describe(page, CARHARTT);
    await compareItem(page);
    await page.waitForSelector('#ff-save[data-state="confirm"]');
    assert.deepStrictEqual(await page.$$eval('#ff-save button', (bs) => bs.map((b) => b.textContent)), ['Save to my fit profile', 'Not now']);
    await page.click('#ff-save .ff-save-confirm');
    await page.waitForSelector('#ff-save[data-state="saved"]');
    const stored = await savedProfile('yael@e2e.test');
    assert.deepStrictEqual(stored.garments.hoodies.anchor.measurements, { unit: 'cm', chestWidth: 58, shoulderWidth: 50, sleeveLength: 62, bodyLength: 68 });
    assert.strictEqual(stored.garments.jeans.anchor.brand, 'Levi’s', 'the rest of the profile kept');
    await page.waitForSelector('#ff-reference[data-state="saved"] .ff-ref[data-kind="hoodies"]', { state: 'attached' });
    await context.close();
  }));










  /* Find your garment: the garment form's own search, from Fynd's catalogue */
  /* a new search for the garment owned: with a product picked, the search is folded behind its
     header, so Change lets that product go first — as a shopper does */
  const refSearchFor = async (page, text) => {
    if (await page.isHidden('#ffr-search') && await page.isVisible('#ffr-change')) await page.click('#ffr-change');
    await page.fill('#ffr-search', text);
  };
  const refSettled = (page) => page.waitForSelector('#ffr-suggest-box:is([data-state="ready"], [data-state="empty"], [data-state="error"])');
  const refOptions = (page) => page.$$eval('#ffr-suggest .ff-suggest-option .ff-suggest-name', (ns) => ns.map((n) => n.textContent));
  const held = async (page) => {
    await page.waitForSelector('#ffr-held:not([hidden]):not([data-status="checking"])', { state: 'attached' });
    return page.getAttribute('#ffr-held', 'data-status');
  };

  await test('Find your garment: "Uniqlo hoodie M" searches Fynd’s catalogue for UNIQLO hoodies with the size read apart, a match picked by keyboard fills the form, and what Fynd holds for it is the server’s check — not checked, for production’s records — with nothing compared and nothing claimed', async () => {
    const context = await openContext();
    const page = await context.newPage();
    const searches = [];
    const checks = [];
    const compares = [];
    page.on('request', (r) => {
      const u = new URL(r.url());
      if (u.pathname === '/api/size-recommendation' && u.searchParams.has('brand') && u.searchParams.has('q')) searches.push(`${u.searchParams.get('brand')}:${u.searchParams.get('q')}`);
      /* the one search across brands (?catalog=1): the brands it names (every brand when none), and its words */
      if (u.pathname === '/api/size-recommendation' && u.searchParams.get('catalog') === '1' && u.searchParams.has('q')) searches.push(`${u.searchParams.get('ids') || '*'}:${u.searchParams.get('q')}`);
      if (/[?&]check=1$/.test(r.url())) checks.push(r.postDataJSON());
      if (/[?&]compare=1/.test(r.url())) compares.push(r.url());
    });
    await open(page, 'index.html');
    await page.waitForSelector('#ff-reference[data-state="signed-out"] .ffr-form #ffr-search');
    assert.strictEqual(await page.getAttribute('#ffr-search', 'role'), 'combobox');
    assert.strictEqual(await page.isHidden('#ffr-held'), true, 'nothing said before anything is picked');
    await page.click('#ffr-search');
    await page.keyboard.type('Uniqlo hoodie M', { delay: 30 });
    await refSettled(page);
    assert.deepStrictEqual(searches, ['uniqlo:hoodie'], 'one search, the brand named and the size read apart — neither searched as a word');
    const offered = await refOptions(page);
    assert.ok(offered.length > 0 && offered.every((n) => /hoodie|sweat/i.test(n)), offered.join(' | '));
    assert.ok((await page.$$eval('#ffr-suggest .ff-suggest-meta', (ns) => ns.map((n) => n.textContent))).every((t) => t.startsWith('UNIQLO · ')), 'each says its brand, as the server listed it');
    /* the catalogue's own matches (step 1's search asks the catalogue for up to 8, catalog-suggest.js,
       casual), ranked with the records' by the words typed — not in the order the sources answered */
    const listed = await page.evaluate(async () => (await (await fetch('/api/size-recommendation?brand=uniqlo&q=hoodie&limit=8')).json()).products.map((p) => p.code));
    const fromCatalogue = await page.$$eval('#ffr-suggest .ff-suggest-option[data-from="catalogue"]', (ns) => ns.map((n) => n.dataset.code));
    assert.ok(fromCatalogue.length > 0, 'the catalogue’s own matches');
    assert.ok(fromCatalogue.every((c) => listed.includes(c)), JSON.stringify([fromCatalogue, listed]));
    /* every match, the catalogue's and the records', is its name and brand · category · line alone — no chart
       kind and no review status in the row. What Fynd holds of the garment's own measurements still rides on the
       row, unseen: production's UNIQLO records are published but unapproved — never verified */
    const rows = await page.$$eval('#ffr-suggest .ff-suggest-option', (ns) => ns.map((n) => ({ readiness: n.dataset.readiness, parts: [...n.children].map((c) => c.className), head: [...n.firstElementChild.children].map((c) => c.className), text: n.textContent })));
    assert.ok(rows.length === offered.length && rows.every((r) => ['unverified', 'none', 'body-only'].includes(r.readiness)), JSON.stringify(rows));
    /* the name with its kind beside it (a hoodie or sweatshirt, as each product says) — never a "Different type" note in step 1 */
    assert.ok(rows.every((r) => r.parts.join() === 'ff-suggest-head,ff-suggest-meta' && r.head.join() === 'ff-suggest-name,ff-suggest-kind' && !/verified|published|measurement|chart|measure your|checked|Different type/i.test(r.text)), JSON.stringify(rows));
    assert.match(await page.textContent('#ffr-suggest-status'), /Size M read apart from the product’s name\. Fynd’s list: .*not UNIQLO’s full range\./);
    assert.deepStrictEqual(checks, [], 'nothing checked before a pick');
    /* picked by keyboard: the form filled from the server's listing */
    const pickAt = offered.indexOf('Sweat Pullover Hoodie');
    assert.ok(pickAt >= 0, offered.join(' | '));
    for (let i = 0; i <= pickAt; i += 1) await page.keyboard.press('ArrowDown');
    assert.strictEqual(await page.getAttribute('#ffr-search', 'aria-activedescendant'), `ffr-suggest-${pickAt}`);
    await page.keyboard.press('Enter');
    assert.strictEqual(await page.isHidden('#ffr-suggest-box'), true);
    assert.strictEqual(await page.$('#ff-reference .ff-ref--visit'), null, 'Enter picks a match — it never keeps the garment by itself');
    assert.deepStrictEqual(await page.evaluate(() => ['ffr-search', 'ffr-type', 'ffr-brand', 'ffr-product', 'ffr-size', 'ffr-line'].map((id) => document.getElementById(id).value)),
      ['UNIQLO · Sweat Pullover Hoodie', 'hoodies', 'UNIQLO', 'https://www.uniqlo.com/us/en/products/E475378-000/00', 'M', 'unisex']);
    /* what Fynd holds for it: the server's check of that product, and nothing else */
    assert.strictEqual(await held(page), 'unchecked');
    assert.deepStrictEqual(checks, [{ target: { brand: 'uniqlo', code: 'E475378-000' } }], 'the product picked, by brand and code — no garment sent');
    assert.match(await page.textContent('#ffr-held'), /^Fynd has this product’s size chart, but it hasn’t been reviewed yet\.Size M is from your search — check it’s the size on its label\.$/);
    assert.doesNotMatch(await page.textContent('#ffr-held'), /measure/i, 'what Fynd holds, never a measuring instruction');
    assert.deepStrictEqual(compares, [], 'nothing compared');
    /* Use: this unchecked product's chart never stands in for the garment — it is kept by its label alone
       (the size read from the search, M), never a reference garment and never measured; step 2 opens,
       with no result promised and nothing compared */
    await pressUse(page);
    await page.waitForSelector('#ff-reference .ff-ref--visit');
    await page.waitForFunction(() => !document.getElementById('ff-step-target').hidden);
    const kept = await page.evaluate(() => window.FindFitReference.current().garment.anchor);
    assert.deepStrictEqual([kept.size, kept.product.url, kept.measurements], ['M', 'https://www.uniqlo.com/us/en/products/E475378-000/00', undefined], 'its label, nothing measured');
    assert.strictEqual((await page.evaluate(() => window.FindFitReference.usable())).ok, false, 'never a reference garment');
    assert.strictEqual(await page.evaluate(() => window.FindFitReference.labelReference().size), 'M');
    assert.strictEqual(await page.isVisible('#ffr-m-chestWidth'), false, 'no measurement field opened');
    assert.deepStrictEqual(compares, [], 'never compared on a pick');
    await context.close();
  });

  await test('Find your garment: a brand alone lists its products for a click to choose between; "Levi’s 511 32x32" and "size 10" are read apart, unmatched, and said so — and with nothing suitable, nothing to type and nothing kept', async () => {
    const context = await openContext();
    const page = await context.newPage();
    const checks = [];
    page.on('request', (r) => { if (/[?&]check=1$/.test(r.url())) checks.push(r.postDataJSON()); });
    await open(page, 'index.html');
    await page.waitForSelector('#ffr-search');
    /* ambiguous: the brand alone — several products, none chosen for the shopper */
    await refSearchFor(page, 'uniqlo');
    await refSettled(page);
    const several = await refOptions(page);
    assert.ok(several.length > 1, several.join(' | '));
    assert.deepStrictEqual(checks, [], 'none picked for them');
    await page.click('#ffr-suggest .ff-suggest-option[data-code="E475377-000"]');
    assert.strictEqual(await page.inputValue('#ffr-search'), 'UNIQLO · Sweatshirt');
    assert.strictEqual(await page.inputValue('#ffr-type'), 'sweatshirts');
    assert.strictEqual(await page.inputValue('#ffr-size'), '', 'no size typed, none chosen');
    assert.strictEqual(await held(page), 'unchecked');
    assert.deepStrictEqual(checks, [{ target: { brand: 'uniqlo', code: 'E475377-000' } }]);
    /* jeans by waist and inseam: the size read apart, the model number kept as words, and nothing matched in Fynd's list */
    await refSearchFor(page, 'Levi’s 511 32x32');
    assert.strictEqual(await page.isHidden('#ffr-held'), true, 'the last product’s answer goes once the search changes');
    await refSettled(page);
    assert.strictEqual(await page.getAttribute('#ffr-suggest-box', 'data-state'), 'empty');
    assert.deepStrictEqual(await refOptions(page), []);
    assert.match(await page.textContent('#ffr-suggest-status'), /^No match in Fynd’s catalog\. Waist and inseam 32x32 read apart from the product’s name\. Fynd’s list: .*not UNIQLO’s full range\.( \d+ [^.]+ in Fynd’s saved sizing records — not [^.]+’s full range\.)*$/);
    assert.strictEqual(await page.getAttribute('#ffr-suggest-box', 'data-size'), '32x32');
    /* a number after "size" is a size; a size the form doesn't take is said, never chosen */
    await refSearchFor(page, 'supima tee size 10');
    await refSettled(page);
    assert.deepStrictEqual(await refOptions(page), ['SUPIMA® Cotton T-Shirt']);
    await page.keyboard.press('Enter');
    assert.strictEqual(await held(page), 'unchecked');
    assert.match(await page.textContent('#ffr-held'), /Size 10 isn’t one this form takes — choose the size on its label\./);
    assert.strictEqual(await page.inputValue('#ffr-size'), '', 'not chosen for them');
    /* nothing suitable: said, with no form to fill in instead, nothing to use and nothing kept */
    await refSearchFor(page, 'zzqx nothing');
    await refSettled(page);
    assert.strictEqual(await page.getAttribute('#ffr-suggest-box', 'data-state'), 'empty');
    assert.ok(!NO_MEASURING.test(await page.textContent('#ffr-suggest-status')), 'no measuring instruction');
    await page.keyboard.press('Escape');
    assert.strictEqual(await formCount(page), 0);
    assert.strictEqual(await page.isVisible('#ffr-use'), false);
    assert.strictEqual(await page.getAttribute('#ff-reference', 'data-visit'), 'empty');
    await context.close();
  });

  await test('Find your garment when things fail: the catalogue and Fynd’s records unavailable, and the brand list and records unreachable, are said, with the shops and a product link as the way on — Fynd’s records still answer when only the catalogue or brand list fails; a product’s check that fails is said as unknown — never as checked; an older, slower search never overwrites a newer one', async () => {
    const context = await openContext();
    const page = await context.newPage();
    /* Fynd's records answering 503 from the start (the page asks for them as it opens) */
    const recordsDown = (route) => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'down' }) });
    await page.route(/\/api\/size-recommendation\?records=1$/, recordsDown);
    await open(page, 'index.html');
    await page.waitForSelector('#ffr-search');
    /* the catalogue (every brand's list) and Fynd's records both answering 503: nothing to offer, said so */
    const catalogueDown = (route) => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'down' }) });
    await page.route('**/api/size-recommendation?brand=*&q=*', catalogueDown);
    await page.route('**/api/size-recommendation?catalog=1*', catalogueDown);
    await refSearchFor(page, 'hoodie');
    await page.waitForSelector('#ffr-suggest-box[data-state="error"]');
    assert.strictEqual(await page.textContent('#ffr-suggest-status'), 'Fynd’s catalog isn’t available right now.');
    assert.deepStrictEqual(await refOptions(page), []);
    /* the catalogue alone down: Fynd's own records still answer, each as a record */
    await page.unroute(/\/api\/size-recommendation\?records=1$/, recordsDown);
    await refSearchFor(page, 'carhartt');
    await page.waitForSelector('#ffr-suggest-box[data-state="ready"]');
    assert.deepStrictEqual(await page.$$eval('#ffr-suggest .ff-suggest-option', (ns) => ns.map((n) => [n.dataset.from, n.dataset.code]).sort()), [['record', 'K121'], ['record', 'K124']]);
    await page.unroute('**/api/size-recommendation?brand=*&q=*');
    await page.unroute('**/api/size-recommendation?catalog=1*');
    /* a product's check that fails: said as not known — the fields stay, and nothing says checked */
    await page.route('**/api/size-recommendation?check=1', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: '{}' }));
    await refSearchFor(page, 'sweatshirt');
    await refSettled(page);
    await page.click('#ffr-suggest .ff-suggest-option[data-code="E475377-000"]');
    assert.strictEqual(await held(page), 'unknown');
    assert.strictEqual(await page.textContent('#ffr-held'), 'What Fynd holds for this product couldn’t be checked just now.');
    assert.strictEqual(await page.inputValue('#ffr-brand'), 'UNIQLO');
    await page.unroute('**/api/size-recommendation?check=1');
    /* two searches, the first answered last: only the newer is drawn */
    /* the catalogue's answer for "sweat" (one request across every brand) held back */
    await page.route('**/api/size-recommendation?catalog=1&q=sweat*', async (route) => { await new Promise((r) => setTimeout(r, 1200)); await route.continue(); });
    const slow = page.waitForResponse((r) => /[?&]q=sweat(&|$)/.test(r.url()));
    await refSearchFor(page, 'sweat');
    await page.waitForRequest((r) => /[?&]q=sweat(&|$)/.test(r.url()));
    await refSearchFor(page, 'supima');
    await refSettled(page);
    assert.deepStrictEqual(await refOptions(page), ['SUPIMA® Cotton T-Shirt']);
    await slow;
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    assert.deepStrictEqual(await refOptions(page), ['SUPIMA® Cotton T-Shirt'], 'the older answer, arriving last, is dropped');
    await page.unroute('**/api/size-recommendation?catalog=1&q=sweat*');
    await context.close();
    /* Fynd's brand list unreachable: no search to offer, said, and the form all the same */
    const context2 = await openContext();
    const fresh = await context2.newPage();
    await fresh.route('**/api/size-recommendation?brands=1', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: '{}' }));
    /* Fynd's records unreachable too, from the start (the page asks for them as it opens) */
    await fresh.route(/\/api\/size-recommendation\?records=1$/, recordsDown);
    await open(fresh, 'index.html');
    await fresh.waitForSelector('#ffr-search');
    await refSearchFor(fresh, 'hoodie');
    await fresh.waitForSelector('#ffr-suggest-box[data-state="error"]');
    assert.strictEqual(await fresh.textContent('#ffr-suggest-status'), 'Fynd’s catalog isn’t available right now.');
    assert.ok(await fresh.isEditable('#ffr-search'), 'the search still there');
    assert.strictEqual(await formCount(fresh), 0, 'no form to fall back on');
    await context2.close();
    /* the brand list alone unreachable: Fynd's own records still answer, each as a record */
    const context3 = await openContext();
    const third = await context3.newPage();
    await third.route('**/api/size-recommendation?brands=1', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: '{}' }));
    await open(third, 'index.html');
    await third.waitForSelector('#ffr-search');
    await refSearchFor(third, 'K121');
    await third.waitForSelector('#ffr-suggest-box[data-state="ready"]');
    assert.deepStrictEqual(await third.$$eval('#ffr-suggest .ff-suggest-option', (ns) => ns.map((n) => [n.dataset.from, n.dataset.code])), [['record', 'K121']]);
    await context3.close();
  });

  await test('Find your garment with the UNIQLO pair checked in memory: the server says so for the product picked, Use opens step 2 at once, and its checked measurements are compared with the item found by its link — the engine’s own size, said to rest on verified garment measurements', () => asChecked(UQ_PAIR, async () => {
    const context = await openContext();
    const page = await context.newPage();
    const compares = [];
    page.on('request', (r) => { if (/[?&]compare=1/.test(r.url())) compares.push(r.postDataJSON()); });
    await open(page, 'index.html');
    await page.waitForSelector('#ffr-search');
    await refSearchFor(page, 'uniqlo sweatshirt M');
    await refSettled(page);
    await page.click('#ffr-suggest .ff-suggest-option[data-code="E475377-000"]');
    assert.strictEqual(await held(page), 'checked');
    assert.strictEqual((await page.textContent('#ffr-held')).split('Size')[0], 'Fynd holds checked garment measurements for this product. When it compares, it can use them for yours.');
    assert.strictEqual(await page.inputValue('#ffr-size'), 'M');
    await pressUse(page);
    await page.waitForSelector('#ff-reference[data-visit="set"] .ff-ref--visit');
    await step2Open(page);
    /* the item: UNIQLO's hoodie, by its link */
    const answer = hoodieAnswer(page);
    await compareItem(page);
    const expected = await answer;
    await page.waitForSelector('#fit-compare[data-verdict="recommended"]');
    assert.strictEqual(compares.length, 1);
    /* the garment sent as the shopper's fields — brand, size, product — with no verdict of its own */
    /* no favorite answer: Find Fit never asks it, so none is sent */
    assert.deepStrictEqual(compares[0].reference, { type: 'sweatshirts', garment: { line: 'men', anchor: { brand: 'UNIQLO', size: 'M', product: { name: null, url: 'https://www.uniqlo.com/us/en/products/E475377-000/00' } } } });
    assert.deepStrictEqual([expected.decision.outcome, expected.resultType], ['OK', 'garment-comparison']);
    const engine85 = require('../api/_sizing/engine').compare(Object.assign(Schema.empty(), { garments: { sweatshirts: Object.assign(Schema.emptyGarment('sweatshirts'), compares[0].reference.garment) } }), require('../api/_sizing/records').byId(UQ_HOODIE_ID));
    assert.deepStrictEqual([engine85.status, engine85.recommended], ['ok', expected.decision.size], 'the engine, called here, gives the same size');
    assert.strictEqual((await page.textContent('#fit-compare .fit-compare-recommended')).trim(), `Verified Recommended Size: ${expected.decision.size}`, 'the engine’s own answer');
    assert.strictEqual(await page.textContent('#fit-compare .ff-basis'), 'Based on verified garment measurements');
    await context.close();
  }));

  await test('the page cannot make a product verified: a garment kept with "verified" flags of its own, on production’s unchecked records, still gets no size — the server and the engine decide', async () => {
    const context = await openContext();
    const page = await context.newPage();
    const compares = [];
    page.on('request', (r) => { if (/[?&]compare=1/.test(r.url())) compares.push(r.url()); });
    await open(page, 'index.html');
    await page.waitForSelector('#ffr-search', { state: 'attached' });
    /* what a page could write for itself: flags no form sets */
    await page.evaluate(() => sessionStorage.setItem('fynd:find-fit:reference', JSON.stringify({
      type: 'sweatshirts', verified: true,
      garment: { favorite: 'perfect', verified: true, verification: { status: 'verified' }, anchor: { brand: 'UNIQLO', size: 'M', verified: true, product: { url: 'https://www.uniqlo.com/us/en/products/E475377-000/00', verified: true } } }
    })));
    const sent = [];
    page.on('request', (r) => { if (/size-recommendation/.test(r.url()) && r.method() === 'POST' && !/metrics=1/.test(r.url())) sent.push({ url: r.url(), body: r.postData() || '' }); });
    await page.reload();
    await page.waitForSelector('#ff-reference[data-state]', { state: 'attached' });
    /* the badge is never drawn from what the page holds */
    assert.strictEqual(await page.isHidden('#ffr-held'), true);
    /* the sweatshirt's chart is unchecked: Fynd's own check says so, whatever the page held — the garment is
       its label alone (one of Fynd's records), never a reference garment: nothing is compared garment to garment */
    await page.waitForFunction(() => document.getElementById('ff-next-note').dataset.state === 'label');
    assert.strictEqual((await page.evaluate(() => window.FindFitReference.usable())).ok, false, 'never usable, whatever the page held');
    assert.deepStrictEqual(await page.evaluate(() => [document.getElementById('ff-step-target').hidden]), [true]);
    assert.deepStrictEqual(compares, [], 'no size, nothing compared');
    /* and whatever the page held, no flag of its own reached the server */
    assert.ok(sent.length >= 1 && sent.every((x) => /[?&]check=1/.test(x.url) && !x.body.includes('verified')), JSON.stringify(sent));
    await context.close();
  });

  await test('in order: the garment first, then Next and the item — the line says what is next at each step, nothing is compared until the item is found, and the garment removed afterwards retires the result and closes step 2', () => asChecked(UQ_PAIR, async () => {
    const context = await openContext();
    const page = await context.newPage();
    const compares = [];
    page.on('request', (r) => { if (/[?&]compare=1/.test(r.url())) compares.push(r.url()); });
    await open(page, 'index.html');
    await page.waitForSelector('#ff-reference .ffr-form');
    /* step 1 first: the item step and Compare sizes not shown */
    assert.deepStrictEqual(await page.evaluate(() => [document.getElementById('ff-step-target').hidden, document.querySelector('.ff-action').hidden, document.getElementById('ff-next').disabled]), [true, true, true]);
    assert.strictEqual(await page.isHidden('#ff-next-step'), true, 'no Next bar before a garment can be the reference');
    await describe(page, MY_HOODIE);
    assert.strictEqual(await page.textContent('#ff-next-note'), 'Your garment can be compared with. Next, choose the item you’re considering.');
    assert.deepStrictEqual([await page.isVisible('#ff-next-step'), await page.isEnabled('#ff-next')], [true, true], 'the garment can be the reference: Next shown, enabled');
    /* then step 2: nothing compared while there is no item */
    await toItem(page);
    assert.deepStrictEqual(await page.evaluate(() => [document.getElementById('ff-step-target').hidden, document.querySelector('.ff-action').hidden]), [false, true]);
    assert.strictEqual(await page.textContent('#ff-submit-note'), 'Now find the item you’re considering.');
    assert.deepStrictEqual(compares, [], 'nothing compared until the item is found');
    /* the item found: compared by itself, once */
    await compareItem(page);
    assert.deepStrictEqual(await page.$$eval('#ff-progress .ff-progress-text', (ns) => ns.map((n) => n.textContent)), ['Your garment: added', 'Item: every size found']);
    assert.strictEqual(compares.length, 1, 'compared once');
    assert.strictEqual(await page.textContent('#ff-submit-note'), 'Your comparison is shown above.');
    /* the garment removed: the result for it goes, and step 2 waits for a garment again */
    await clickIn(page, '#ff-reference .ff-ref-remove');
    await page.waitForSelector('#ff-reference[data-visit="empty"] .ffr-form');
    await page.waitForFunction(() => document.getElementById('fit-result').hidden && document.getElementById('ff-step-target').hidden);
    assert.strictEqual(await page.isDisabled('#ff-next'), true);
    assert.strictEqual(await page.isHidden('#ff-next-step'), true, 'the garment let go: the Next bar hidden again');
    assert.strictEqual(compares.length, 1);
    await context.close();
  }));

  await test('a garment owned that Fynd holds only a body-size chart for (Nike FN3859, found by “Nike Club”): its chart shown, no measurement field; its size alone keeps nothing — Use keeps it by its label, step 2 opens at once naming it, the Next bar gone; nothing compared, no chart value in the garment', async () => {
    const context = await openContext();
    const page = await context.newPage();
    const compares = [];
    page.on('request', (r) => { if (/[?&](compare|candidate|estimate)=1/.test(r.url())) compares.push(r.url()); });
    await open(page, 'index.html');
    await page.waitForSelector('#ff-reference .ffr-form #ffr-search');
    assert.strictEqual(await page.isHidden('#ff-next-step'), true);
    await refSearchFor(page, 'Nike Club');
    await page.waitForSelector('#ffr-suggest .ff-suggest-option[data-code="FN3859"][data-readiness="body-only"]');
    await page.click('#ffr-suggest .ff-suggest-option[data-code="FN3859"]');
    await page.waitForSelector('#ffr-pick[data-status="ready"] #ffr-guide[data-measures="body"]');
    assert.match(await page.textContent('#ffr-guide .ffr-guide-kind'), /^Body measurements — the body each size fits, not the garment’s own measurements\.$/);
    await held(page);
    assert.strictEqual(await formCount(page), 0, 'no measurement field');
    await page.click('#ffr-pick .ffr-size-pill[data-size="M"]');
    assert.strictEqual(await page.isHidden('#ff-next-step'), true, 'its size alone');
    assert.strictEqual(await page.getAttribute('#ff-reference', 'data-visit'), 'empty');
    await pressUse(page);
    await page.waitForSelector('#ff-reference[data-visit="set"] .ff-ref--visit');
    await step2Open(page);
    assert.strictEqual(await againstNow(page), 'Comparing against: Nike Club · Size M');
    assert.strictEqual(await page.isHidden('#ff-next-step'), true, 'step 2 open: the Next bar hidden');
    const kept = await page.evaluate(() => window.FindFitReference.current().garment.anchor);
    assert.deepStrictEqual([kept.brand, kept.size, kept.product.url, kept.measurements], ['Nike', 'M', 'https://www.nike.com/t/club-mens-pullover-fleece-hoodie-00eeWNwD', undefined], 'its label: no chart value in it');
    assert.strictEqual((await page.evaluate(() => window.FindFitReference.usable())).ok, false, 'never a reference garment');
    assert.deepStrictEqual(compares, []);
    await context.close();
  });

  await test('a redraw never empties the sizes: the account answering after a wardrobe anchor is picked leaves its size pills on the page at every moment', () => asChecked(UQ_PAIR, async () => {
    const context = await openContext({ byHand: false });
    const page = await context.newPage();
    /* the account read held back until the anchor is picked, as on a slow runner */
    let release;
    const held = new Promise((r) => { release = r; });
    await page.route(/\/api\/account(\?|$)/, async (route) => { await held; return route.continue(); });
    await open(page, 'index.html');
    await page.waitForSelector('#ff-anchors:not([hidden]) .ff-anchor');
    assert.strictEqual(await page.$('#ff-reference .ffr-form'), null, 'the anchors are offered before the account has answered');
    /* every change to the section: a moment with a garment picked and no sizes is a gap */
    await page.evaluate(() => {
      window.__gaps = [];
      window.__forms = 0;
      const ref = document.getElementById('ff-reference');
      new MutationObserver((records) => {
        records.forEach((r) => r.addedNodes.forEach((n) => { if (n.nodeType === 1 && (n.matches('.ffr-form') || n.querySelector('.ffr-form'))) window.__forms += 1; }));
        if (!window.__picked) return;
        const pills = document.querySelectorAll('#ffr-pick .ffr-size-pill').length;
        if (!pills) window.__gaps.push({ form: Boolean(ref.querySelector('.ffr-form')), pickShown: Boolean(document.getElementById('ffr-pick') && !document.getElementById('ffr-pick').hidden) });
      }).observe(ref, { childList: true, subtree: true, attributes: true });
      window.__picked = true;
    });
    await page.click('#ff-anchors .ff-anchor[data-id="uniqlo-e475377-sweatshirt-us"]');
    /* the record's own sizes that the fit profile keeps (no struck-through pill) */
    const sizes = keepableSizes(['XXS', 'XS', 'S', 'M', 'L', 'XL', 'XXL', '3XL']);
    assert.deepStrictEqual(await page.$$eval('#ffr-pick .ffr-size-pill', (bs) => bs.map((b) => b.dataset.size)), sizes, 'the sizes, at once');
    /* the account answers now: the section is drawn again */
    const answered = page.waitForResponse(/\/api\/account(\?|$)/);
    release();
    await answered;
    await page.waitForFunction(() => window.__forms >= 2, null, { timeout: 4000 });
    assert.deepStrictEqual(await page.$$eval('#ffr-pick .ffr-size-pill', (bs) => bs.map((b) => b.dataset.size)), sizes, 'still there after the redraw');
    assert.deepStrictEqual(await page.evaluate(() => window.__gaps), [], 'never a moment with the garment picked and no sizes');
    assert.strictEqual(await page.inputValue('#ffr-product'), 'https://www.uniqlo.com/us/en/products/E475377-000/00', 'the pick itself kept');
    await context.close();
  }));

  await test('Popular Wardrobe Anchors: only products whose checked records publish the finished garment\'s measurements — none from production\'s unchecked records, the UNIQLO pair when checked — and picking one fills the garment, with the size on its label still the shopper\'s to choose', async () => {
    const context = await openContext();
    const page = await context.newPage();
    const anchorsFrom = (p) => p.evaluate(async () => (await (await fetch('/api/size-recommendation?anchors=1')).json()).anchors);
    await open(page, 'index.html');
    await page.waitForSelector('#ff-anchors[data-state="ready"]', { state: 'attached' });
    /* production's records: none checked with a garment chart, so none offered */
    assert.deepStrictEqual(await anchorsFrom(page), []);
    assert.strictEqual(await page.isHidden('#ff-anchors'), true);
    const records = require('../api/_sizing/records');
    assert.deepStrictEqual(records.RECORDS.map(records.summary).filter((r) => r.comparable), [], 'the list is the records, not a guess');
    await asChecked(UQ_PAIR, async () => {
      const listed = await anchorsFrom(page);
      assert.deepStrictEqual(listed.map((a) => a.id).sort(), [...UQ_PAIR].sort(), 'exactly the records a comparison can use');
      assert.ok(listed.every((a) => a.url.startsWith('https://www.uniqlo.com/')));
      const compares = [];
      page.on('request', (r) => { if (/[?&]compare=1/.test(r.url())) compares.push(r.url()); });
      await page.reload();
      await page.waitForSelector('#ff-anchors:not([hidden]) .ff-anchor');
      assert.strictEqual(await page.textContent('#ff-anchors-title'), 'Own one of these?');
      assert.deepStrictEqual((await page.$$eval('#ff-anchors .ff-anchor', (bs) => bs.map((b) => b.dataset.id))).sort(), [...UQ_PAIR].sort());
      assert.match(await page.textContent('#ff-anchors .ff-anchor[data-id="uniqlo-e475377-sweatshirt-us"]'), /Sweatshirt[\s\S]*UNIQLO[\s\S]*Sweatshirt/);
      /* picked: the form filled from the record — type, brand, product — and the size left to the shopper */
      await page.click('#ff-anchors .ff-anchor[data-id="uniqlo-e475377-sweatshirt-us"]');
      assert.strictEqual(await page.getAttribute('#ff-anchors .ff-anchor[data-id="uniqlo-e475377-sweatshirt-us"]', 'aria-pressed'), 'true');
      assert.strictEqual(await page.inputValue('#ffr-type'), 'sweatshirts');
      assert.strictEqual(await page.inputValue('#ffr-brand'), 'UNIQLO');
      assert.strictEqual(await page.inputValue('#ffr-product'), 'https://www.uniqlo.com/us/en/products/E475377-000/00');
      assert.strictEqual(await page.inputValue('#ffr-size'), '', 'no size chosen for them');
      /* the one thing left to say: the size, from the sizes the record lists */
      const sweatSizes = listed.find((a) => a.id === 'uniqlo-e475377-sweatshirt-us').sizes;
      assert.deepStrictEqual(await page.$$eval('#ffr-pick .ffr-size-pill', (bs) => bs.map((b) => b.dataset.size)), keepableSizes(sweatSizes));
      assert.deepStrictEqual(await page.$$eval('#ffr-pick .ffr-size-pill[aria-pressed="true"]', (bs) => bs.length), 0, 'none pressed for them');
      await page.waitForFunction(() => document.activeElement && document.activeElement.classList.contains('ffr-size-pill'));
      await page.click('#ffr-pick .ffr-size-pill[data-size="M"]');
      await pressUse(page);
      await page.waitForSelector('#ff-reference[data-visit="set"] .ff-ref--visit');
      /* then the item, UNIQLO's hoodie by its link, and compared */
      await compareItem(page);
      await page.waitForSelector('#fit-compare[data-verdict="recommended"]');
      assert.strictEqual(compares.length, 1);
      assert.match(await page.textContent('#fit-compare'), /UNIQLO/);
    });
    /* signed in with garments saved: the anchors give way to them */
    const saved = await signedIn(context, 'anchors@e2e.test');
    await fitProfiles.saveGuide((await users.byEmail('anchors@e2e.test')).id, { garments: { hoodies: { favorite: 'perfect', anchor: { brand: 'Carhartt', size: 'L' } } } });
    await asChecked(UQ_PAIR, async () => {
      await open(saved, 'index.html');
      await saved.waitForSelector('#ff-reference[data-state="saved"]', { state: 'attached' });
      await saved.waitForSelector('#ff-anchors[data-state="ready"]', { state: 'attached' });
      assert.strictEqual(await saved.isHidden('#ff-anchors'), true);
    });
    await context.close();
  });





  await test('the guest flow on a phone: the garment search in one column, then the item found, the result and the offer fit, nothing sideways', () => asChecked(UQ_PAIR, async () => {
    const context = await openContext();
    const page = await context.newPage();
    await page.setViewportSize({ width: 375, height: 760 });
    await open(page, 'index.html');
    await unlockWith(page);
    await page.waitForSelector('#ff-reference .ffr-form');
    const widths = await page.$$eval('#ff-reference .profile-input', (ns) => ns.filter((n) => n.offsetParent).map((n) => n.getBoundingClientRect().right));
    assert.ok(widths.length >= 1 && widths.every((r) => r <= 375), JSON.stringify(widths));
    assert.strictEqual(await formCount(page), 0);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'no sideways scroll with the search');
    await describe(page, CARHARTT);
    await compareItem(page);
    await page.waitForSelector('#ff-save[data-state="offer"]');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'no sideways scroll with the result and the offer');
    const buttons = await page.$$eval('#ff-save button', (bs) => bs.map((b) => { const r = b.getBoundingClientRect(); return [r.height, r.right]; }));
    assert.ok(buttons.every(([h, r]) => h >= 44 && r <= 375), JSON.stringify(buttons));
    await page.click('#ff-save .ff-save-signin');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'the sign-in fields fit');
    await context.close();
  }));



  await test('Find Fit with a checked reference product and a checked item (direct comparison): the recommended size, "Based on verified garment measurements", the reference, how it differs, and signed differences folded away — the engine’s own, through the real endpoint', () => asChecked(UQ_PAIR, async () => {
    const context = await openContext();
    const page = await signedIn(context, 'ines@e2e.test');
    const user = await users.byEmail('ines@e2e.test');
    /* UNIQLO's checked Sweatshirt, size S, found by its link: its published garment measurements are the reference */
    await fitProfiles.saveGuide(user.id, { garments: { sweatshirts: { favorite: 'perfect', anchor: { brand: 'UNIQLO', size: 'S', product: { url: 'https://www.uniqlo.com/us/en/products/E475377-000/00' } } } } });
    /* the item: UNIQLO's hoodie, by its link — its checked record compared every size on the record path */
    await open(page, 'index.html');
    await page.waitForSelector('#ff-reference[data-state="saved"]', { state: 'attached' });
    const answer = hoodieAnswer(page);
    await compareItem(page);
    const got = await answer;
    assert.deepStrictEqual([got.decision.outcome, got.resultType], ['OK', 'garment-comparison']);
    const expected = got.comparison;
    assert.strictEqual(expected.recommended, got.decision.size, 'the decision’s own size');
    /* the engine, called here on the saved profile and the item's record, independently of the server */
    const engine92 = require('../api/_sizing/engine').compare((await fitProfiles.read(user.id)).profile, require('../api/_sizing/records').byId(UQ_HOODIE_ID));
    assert.deepStrictEqual([engine92.status, engine92.recommended, engine92.summary], ['ok', got.decision.size, expected.summary], 'the engine’s own answer');
    await page.waitForSelector('#fit-compare:not([hidden]) .fit-compare-recommended');
    /* a size given: the comparison's own figures are the result — the item's stay folded, nothing marked on them */
    assert.strictEqual(await page.$eval('#ffi-details', (d) => d.open), false);
    assert.deepStrictEqual(await matched(page, '#ffi-found .is-estimated'), []);
    assert.strictEqual((await page.textContent('#fit-compare .fit-compare-recommended')).trim(), `Verified Recommended Size: ${expected.recommended}`);
    assert.strictEqual(await page.textContent('#fit-compare .fit-compare-reference'), 'Compared with: UNIQLO Sweatshirt, size S (published measurements).');
    assert.match(await page.textContent('#fit-compare'), new RegExp(expected.summary.replace(/[.*+?^${}()|[\]\\]/g, (m) => `\\${m}`)));
    assert.match(await page.textContent('#fit-compare .fit-compare-differs'), new RegExp(`^Size ${expected.recommended} against your reference: chest width .+, garment length .+, shoulder width .+, sleeve length .+\\.$`));
    assert.strictEqual(await page.$$eval('#fit-compare .fit-compare-fallback', (ns) => ns.length), 0);
    /* the verdict layout: a recommendation, a three-step scale drawn from the engine's own words, its sources and limits */
    assert.strictEqual(await page.getAttribute('#fit-compare', 'data-verdict'), 'recommended');
    assert.strictEqual(await page.textContent('#fit-compare .fit-compare-title'), 'Compared with your reference');
    /* the garment comparison: one row per compared measurement, the two
       garments' values side by side, which way the size differs and
       whether it is within the working tolerance — each the engine's own */
    const scale = await page.$$eval('#fit-compare .ff-garment .ff-scale-row', (ls) => ls.map((l) => ({
      dim: l.dataset.dim,
      direction: l.dataset.direction,
      similar: l.dataset.similar,
      bars: [...l.querySelectorAll('.ff-bar-line')].map((b) => [b.querySelector('.ff-bar-label').textContent, b.querySelector('.ff-bar-value').textContent, b.querySelector('.ff-bar').classList.contains('ff-bar--reference') ? 'reference' : b.querySelector('.ff-bar').classList.contains('ff-bar--candidate') ? 'candidate' : null]),
      diff: l.querySelector('.ff-diff').textContent,
      similarNote: l.querySelectorAll('.ff-similar').length
    })));
    const recRow = expected.sizes.find((x) => x.size === expected.recommended);
    assert.deepStrictEqual(scale.map((s) => s.dim), expected.dimensionsCompared, 'one row per compared measurement');
    /* the page's own formatting, restated: quarters of an inch; a signed tenth, a true minus, no sign on nothing */
    const quarterInches = (v) => { const q = Math.round(v * 4) / 4; const whole = Math.floor(q); const glyph = { 0: '', 0.25: '¼', 0.5: '½', 0.75: '¾' }[Math.round((q - whole) * 100) / 100]; return `${whole || !glyph ? whole : ''}${glyph} in`; };
    const signedDiff = (v) => { const t = Math.round(v * 10) / 10; return t === 0 ? '0.0 in' : `${t > 0 ? '+' : '−'}${Math.abs(t).toFixed(1)} in`; };
    const WORD = { girth: { less: 'Narrower', same: 'The same', more: 'Wider' }, length: { less: 'Shorter', same: 'The same', more: 'Longer' } };
    scale.forEach((s) => {
      const { words, withinTolerance, direction, difference, reference, candidate } = recRow.dimensions[s.dim];
      /* which way: the engine's own direction, and the same way its signed difference and its words go */
      assert.strictEqual(s.direction, direction, `${s.dim}: the engine's own direction`);
      const bySign = Math.round(difference * 10) / 10 === 0 ? 'same' : difference > 0 ? 'more' : 'less';
      assert.strictEqual(s.direction, bySign, `${s.dim}: the direction agrees with the signed difference ${difference}`);
      assert.match(words, { same: /the same/, more: /wider|longer/, less: /narrower|shorter/ }[s.direction], `${s.dim}: the direction agrees with the engine's words (${words})`);
      /* similar: exactly the engine's tolerance answer, said in words only when true */
      assert.strictEqual(s.similar, String(withinTolerance === true), `${s.dim}: similar is the engine's within-tolerance answer (${withinTolerance})`);
      assert.strictEqual(s.similarNote, withinTolerance === true ? 1 : 0);
      /* paired measurements: the reference garment's, then the size's, each the engine's own value */
      assert.deepStrictEqual(s.bars, [['Your garment', quarterInches(reference), 'reference'], [`Size ${expected.recommended}`, quarterInches(candidate), 'candidate']], `${s.dim}: both garments' measurements`);
      /* the exact signed difference, named the way it goes */
      const word = WORD[s.dim === 'chestWidth' || s.dim === 'shoulderWidth' ? 'girth' : 'length'][s.direction];
      assert.strictEqual(s.diff, `${word}: ${signedDiff(difference)}`, `${s.dim}: the engine's signed difference`);
    });
    /* nothing left out without its reason, and the drawing marks exactly what was compared */
    assert.strictEqual(await page.$$eval('#fit-compare .ff-scale-skip', (ns) => ns.length), 4 - expected.dimensionsCompared.length);
    assert.deepStrictEqual(await page.$$eval('#fit-compare .ff-garment-line.is-compared', (ns) => ns.map((n) => n.getAttribute('data-dim')).sort()), [...expected.dimensionsCompared].sort());
    assert.match(await page.textContent('#fit-compare .ff-garment-caption'), /not how either fits your body\. Matching measurements don’t guarantee the same fit/);
    /* the item and the reference, both UNIQLO's checked records */
    assert.match(await page.textContent('#fit-compare .ff-sources'), /^Sources: UNIQLO’s .+ for this item, checked .+; your reference’s published measurements/);
    assert.strictEqual(await page.textContent('#fit-compare .ff-limits-title'), 'Limits of this comparison');
    assert.ok(!/%|confiden/i.test(await page.textContent('#fit-compare')), 'no percentage or confidence invented');
    /* the engine's own reliability, beside the size it recommends */
    assert.match(await page.textContent('#fit-compare .ff-confidence'), /^Reliability: (high|medium|low)$/);
    /* the default view: the size, one sentence from the engine's own chest difference, where the item's numbers came from */
    const chestDiff = signedDiff(recRow.dimensions.chestWidth.difference);
    const chestEst = recRow.dimensions.chestWidth.estimated ? ' (estimated)' : '';
    assert.strictEqual(await page.textContent('#fit-compare .ff-explain'), 'Closest to your UNIQLO Sweatshirt.');
    /* in view beside the size: the signed difference of each of chest, length, shoulders and sleeves the engine compared — its own figures */
    const SHORT = ['chestWidth', 'bodyLength', 'shoulderWidth', 'sleeveLength'].filter((d) => expected.dimensionsCompared.includes(d));
    assert.deepStrictEqual(await page.$$eval('#fit-compare .ff-diffs li', (ls) => ls.map((l) => [l.dataset.dim, l.querySelector('.ff-diffs-value').textContent])),
      SHORT.map((d) => [d, `${signedDiff(recRow.dimensions[d].difference)}${recRow.dimensions[d].estimated ? ' (estimated)' : ''}`]));
    assert.strictEqual(chestDiff + chestEst, (await page.textContent('#fit-compare .ff-diffs li[data-dim="chestWidth"] .ff-diffs-value')));
    assert.deepStrictEqual([await page.getAttribute('#fit-compare .ff-basis', 'data-basis'), await page.textContent('#fit-compare .ff-basis')], ['verified-garments', 'Based on verified garment measurements']);
    assert.strictEqual(await page.textContent('#fit-compare .ff-how > summary'), 'How Fynd calculated this');
    assert.strictEqual(await page.$eval('#fit-compare .ff-how', (d) => d.open), false, 'collapsed on load');
    const shownNow = await page.$$eval('#fit-compare .fit-compare-recommended, #fit-compare .ff-explain, #fit-compare .ff-basis, #fit-compare .ff-breakdown, #fit-compare .ff-confidence, #fit-compare .ff-garment, #fit-compare .fit-compare-reference', (ns) => ns.map((n) => [n.className.split(' ')[0], n.checkVisibility()]));
    assert.deepStrictEqual(shownNow, [['fit-compare-recommended', true], ['ff-explain', true], ['ff-basis', true], ['ff-confidence', false], ['ff-breakdown', false], ['fit-compare-reference', false], ['ff-garment', false]]);
    /* the breakdown: only the dimensions compared, each side's value and the signed difference, the engine's own */
    const breakdown = await page.$$eval('#fit-compare .ff-breakdown tbody tr', (trs) => trs.map((tr) => [tr.dataset.dim, ...[...tr.children].slice(1).map((c) => c.textContent)]));
    assert.deepStrictEqual(breakdown, expected.dimensionsCompared.map((d) => [d, quarterInches(recRow.dimensions[d].reference), quarterInches(recRow.dimensions[d].candidate), `${signedDiff(recRow.dimensions[d].difference)}${recRow.dimensions[d].estimated ? ' (estimated)' : ''}`]));
    assert.ok(expected.dimensionsCompared.every((d) => !recRow.dimensions[d].estimated), 'this pair is measured the same way throughout');
    assert.strictEqual(await page.textContent('#fit-compare .ff-breakdown-count'), `${expected.dimensionsCompared.length} measurements compared, in inches: each measured the same way on both garments.`);
    /* folded away until asked for */
    assert.strictEqual(await page.$eval('#fit-compare .fit-compare-differences', (d) => d.open), false);
    await page.focus('#fit-compare .ff-how > summary');
    await page.keyboard.press('Enter');
    assert.strictEqual(await page.$eval('#fit-compare .ff-how', (d) => d.open), true, 'opens from the keyboard');
    assert.strictEqual(await page.isVisible('#fit-compare .ff-breakdown'), true);
    assert.ok(await page.$eval('#fit-compare', (n) => n.scrollWidth <= n.clientWidth + 1), 'no horizontal overflow on desktop');
    await page.setViewportSize({ width: 375, height: 800 });
    assert.ok(await page.$eval('#fit-compare', (n) => n.scrollWidth <= n.clientWidth + 1), 'no horizontal overflow on a phone');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'the page itself doesn’t scroll sideways on a phone');
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.click('#fit-compare .fit-compare-differences > summary');
    const rows = await page.$$eval('#fit-compare .fit-compare-differences tbody tr', (trs) => trs.map((tr) => ({ dim: tr.dataset.dim, diff: Number(tr.children[1].dataset.difference), shown: tr.children[1].textContent })));
    const row = expected.sizes.find((x) => x.size === expected.recommended);
    assert.deepStrictEqual(rows.map((r) => r.dim), expected.dimensionsCompared);
    rows.forEach((r) => {
      const want = row.dimensions[r.dim].difference;
      assert.strictEqual(r.diff, want, `${r.dim}: the engine's own signed difference`);
      const tenth = Math.round(want * 10) / 10;
      assert.strictEqual(r.shown, tenth === 0 ? '0.0 in' : `${tenth > 0 ? '+' : '\u2212'}${Math.abs(tenth).toFixed(1)} in`);
    });
    assert.ok(!/UNIQLO|E475377|Sweatshirt/.test(page.url()), 'nothing from the profile in the address');
    /* real records, a real nonzero difference: the Sweatshirt in M beside the hoodie's L, on the product page's Size Guide */
    const mContext = await openContext();
    const mPage = await signedIn(mContext, 'kofi@e2e.test');
    await fitProfiles.saveGuide((await users.byEmail('kofi@e2e.test')).id, { garments: { sweatshirts: { favorite: 'perfect', anchor: { brand: 'UNIQLO', size: 'M', product: { url: 'https://www.uniqlo.com/us/en/products/E475377-000/00' } } } } });
    await open(mPage, 'product.html?brand=uniqlo&item=E475378-000&size=L');
    await mPage.waitForSelector('#product[data-state="ready"]');
    await mPage.click('#pdp-size-guide');
    await mPage.waitForSelector('#pdp-guide-compare .fit-compare-size');
    assert.strictEqual((await mPage.textContent('#pdp-guide-compare .fit-compare-recommended')).trim(), 'Recommended size: M');
    const lTable = await mPage.$$eval('#pdp-guide-compare .fit-compare-size tbody tr', (trs) => trs.map((tr) => [...tr.children].map((c) => c.textContent)));
    assert.deepStrictEqual(lTable, [
      ['Chest', '23½ in', '25 in', '1½ in wider'],
      ['Body length', '26¾ in', '28 in', '1¼ in longer'],
      ['Shoulders', '20 in', '20¾ in', '¾ in wider'],
      ['Sleeves', '34¾ in', '35¾ in', '1 in longer']
    ], 'UNIQLO’s published L beside its published M');
    await mPage.click('#pdp-guide-sizes .pdp-size[data-size="S"]');
    const sChest = await mPage.$eval('#pdp-guide-compare .fit-compare-size tbody tr', (tr) => [...tr.children].map((c) => c.textContent));
    assert.deepStrictEqual(sChest, ['Chest', '23½ in', '22¼ in', '1¼ in narrower']);
    await mContext.close();
    /* no reference saved: no size, and why */
    const bareContext = await openContext();
    const bare = await signedIn(bareContext, 'jude@e2e.test');
    await open(bare, 'index.html');
    await bare.waitForSelector('#ff-reference .ffr-form');
    /* no garment: Next waits and says so; no item step, no comparison asked for */
    assert.deepStrictEqual(await bare.evaluate(() => [document.getElementById('ff-next').disabled, document.getElementById('ff-step-target').hidden]), [true, true]);
    assert.strictEqual(await bare.textContent('#ff-next-note'), 'Choose a garment you own and the size on its label.');
    assert.strictEqual(await bare.isHidden('#fit-result'), true, 'no size, and no comparison asked for');
    await bareContext.close();
    await context.close();
  }));

  await test('signed out, a type on the Search page is searched across brands, browsed without any profile, and personalising is offered only on request', async () => {
    const context = await openContext();
    const page = await context.newPage();
    await listingsFor(page);
    await open(page, 'find-clothes.html?shop=tshirts');
    await page.waitForSelector(`${NOW} .grid .item-card`);
    assert.strictEqual(await page.$eval('input[name="shop"][value="tshirts"]', (n) => n.checked), true, 'the type, chosen');
    assert.match(await page.textContent('.results-query'), /T-shirts/, 'the type alone is what was searched');
    assert.strictEqual(await page.locator(`${NOW} .grid .item-card`).count(), 3, 'every listing, with no account and no profile');
    assert.strictEqual(await panelState(page), 'no-profile');
    assert.strictEqual(await page.isVisible(`${NOW} .fit-panel-more`), false, 'no questionnaire in the way of shopping');
    assert.strictEqual(await page.locator(`${NOW} .item-fit`).count(), 0, 'no size is claimed for anyone signed out');

    await page.click(`${NOW} .fit-panel-ask`);
    assert.strictEqual((await page.textContent(`${NOW} .fit-panel-title`)).trim(), 'Get a more personalized fit recommendation.');
    assert.match(await page.textContent(`${NOW} .fit-panel-more`), /remember how you like T-shirts to fit/);
    assert.match(await page.textContent(`${NOW} .fit-panel-more`), /compare products against a T-shirt you already own/);
    const href = await page.getAttribute(`${NOW} #fit-panel-go`, 'href');
    assert.strictEqual(href, 'fit-profile.html?for=tshirts&from=search&q=T-shirts');
    await context.close();
  });

  await test('from the prompt to a saved T-shirt profile and back to the search: account made in place, partial answers enough, nothing private in the address', async () => {
    const context = await openContext();
    const page = await context.newPage();
    await listingsFor(page);
    await open(page, 'find-clothes.html');
    await page.check('input[name="shop"][value="tshirts"]');
    await page.fill('#ask', 'white');
    await page.click('#ask-form button[type="submit"]');
    await page.waitForSelector(`${NOW} .fit-panel[data-state="no-profile"]`);
    await page.click(`${NOW} .fit-panel-ask`);
    await page.click(`${NOW} #fit-panel-go`);
    await page.waitForURL(/fit-profile\.html\?for=tshirts&from=search&q=white\+T-shirts/);

    /* signed out: an account right here, and the way back kept */
    await page.waitForSelector('#profile-signed-out:not([hidden])');
    assert.match(await page.textContent('#profile-return'), /your search for “white T-shirts”/);
    await page.fill('#pa-name', 'Tess');
    await page.fill('#pa-email', 'tess@e2e.test');
    await page.fill('#pa-password', PASSWORD);
    await page.fill('#pa-confirm', PASSWORD);
    await page.click('#pa-submit');
    await page.waitForSelector('#profile-form:not([hidden])');

    /* the T-shirt card is open and in view, ready to fill in, and leaving it empty is no "unsaved change" */
    assert.strictEqual(await page.isVisible('#card-tshirts'), true);
    assert.strictEqual(await page.evaluate(() => document.activeElement.closest('#card-tshirts') !== null), true);
    assert.strictEqual(await page.textContent('#profile-save-state'), '');
    /* the old guide's questions, in its words */
    assert.match(await page.textContent('#card-tshirts'), /Do you own a T-shirt that fits you exactly how you like\?/);
    assert.match(await page.textContent('#card-tshirts'), /How do you like your T-shirts to fit\?/);
    assert.match(await page.textContent('#card-tshirts'), /What usually gets the fit wrong\?/);

    /* one answer is a profile: nothing else has to be filled in */
    await page.check('input[name="g-tshirts-goal"][value="true-to-size"]');
    await saveAndWait(page);
    const stored = await savedProfile('tess@e2e.test');
    assert.strictEqual(stored.garments.tshirts.fitGoal, 'true-to-size');
    assert.strictEqual(stored.garments.tshirts.anchor, null);
    assert.match(await page.textContent('#profile-return'), /Saved\. Your search will use it for T-shirts/);
    assert.ok(!/true-to-size|Tess|tess@/i.test(page.url()), `the address carries an answer: ${page.url()}`);

    /* back: the same search, run again, now using the T-shirt profile */
    await page.click('#profile-return-link');
    await page.waitForURL(/find-clothes\.html/);
    await page.waitForSelector(`${NOW} .grid .item-card`);
    assert.strictEqual(await page.$eval('input[name="shop"][value="tshirts"]', (n) => n.checked), true);
    assert.strictEqual(await page.$eval('#ask', (n) => n.value), 'white T-shirts');
    assert.strictEqual(await panelState(page), 'using');
    assert.match(await page.textContent(`${NOW} .fit-panel-title`), /Using your T-shirt fit profile/);
    assert.match(await page.textContent(`${NOW} .fit-panel`), /True to Size/);
    assert.match(await page.textContent(`${NOW} .fit-panel`), /A reference garment with its measurements would let Fynd compare sizes/);
    /* none of these listings is a product Fynd has checked T-shirt sizing for: no size is made up */
    await page.waitForSelector(`${NOW} .fit-panel-matched`);
    assert.match(await page.textContent(`${NOW} .fit-panel-matched`), /None of these listings has measurements Fynd has checked/);
    assert.strictEqual(await page.locator(`${NOW} .item-fit`).count(), 0);
    const kept = await page.evaluate(() => JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage)]));
    assert.ok(!/true-to-size|tshirts|garment|fit/i.test(kept), `found in browser storage: ${kept}`);
    await context.close();
  });

  /* ---------- an outside product, its chart's methods said by the shopper, and the fit profile and back ---------- */
  const METHODS_BY_SHOPPER = 'Measurement methods selected by you from the retailer’s information. Not independently verified by Fynd.';
  /* a hoodie chart whose own words say it is the product's measurements and its unit, but not how each is taken */
  const PLAIN_CHART = 'Product measurements (cm)\nSize\tChest\tLength\tSleeve\nS\t55\t66\t81\nM\t58\t68\t84\nL\t61\t70\t87';

  await test('an outside product, its chart pasted, how it is measured said by the shopper; a garment kept by its label, then the fit profile and back: the item, its chart and the shopper’s answers kept; the profile read again; the newly saved measurements — and, from another tab on the fit profile page, one more measured another way, then updated — are the ones compared; incompatible methods give no size', () => asChecked([], async () => {
    const context = await openContext({ byHand: false });
    const page = await signedIn(context, 'rita@e2e.test');
    const compares = [];
    page.on('request', (r) => { if (/[?&]compare=1/.test(r.url())) compares.push(r.postDataJSON()); });
    const answers = [];
    page.on('response', async (r) => { if (/[?&]compare=1/.test(r.url())) { try { answers.push(await r.json()); } catch (err) { answers.push(null); } } });
    /* each comparison's answer, once it has been read */
    const answer = async (i) => { for (let n = 0; n < 80 && !answers[i]; n += 1) await page.waitForTimeout(100); assert.ok(answers[i], `answer ${i}`); return answers[i]; };
    await open(page, 'index.html');
    /* step 1, as any shopper does it: the exact garment owned, found by search and picked in the size on its label (no measurement) */
    await pickOwned(page, 'uniqlo hoodie', 'E475378-000', 'M');
    await pressUse(page);
    await page.waitForSelector('#ff-reference[data-visit="set"] .ff-ref--visit');
    await toItem(page);
    /* an outside shop Fynd doesn't read: pasting its chart leads, every shopper can */
    await openLinkBox(page);
    await page.fill('#ffi-link', 'https://shop.example.com/products/plain-loop-hoodie');
    await page.click('#ffi-link-go');
    await itemFound(page);
    assert.strictEqual(await page.textContent('#ffi-found .ffi-card-reason'), 'Fynd doesn’t read this shop’s pages itself, so it has no size chart for this product yet.');
    assert.deepStrictEqual(await page.$$eval('#ffi-found .ffi-card-actions .btn', (bs) => bs.map((b) => [b.textContent, b.classList.contains('btn-primary')])), [['Paste its size chart', true], ['Open on Shop.example.com ↗', false]]);
    await page.click('#ffi-found .ffi-paste-chart');
    await page.waitForSelector('#ffi-chart-text', { state: 'visible' });
    await page.fill('#ffi-chart-text', PLAIN_CHART);
    await page.click('#ffi-chart-go');
    await page.waitForSelector('#ffi-methods');
    /* nothing chosen for the shopper; nothing compared while they answer */
    assert.deepStrictEqual(await page.$$eval('#ffi-methods select', (ss) => ss.map((x) => x.value)), ['', '', '']);
    await page.selectOption('#ffi-method-chestWidth', 'flat-width-armpit-to-armpit');
    await page.selectOption('#ffi-method-bodyLength', 'high-point-shoulder-to-hem');
    await page.selectOption('#ffi-method-sleeveLength', 'center-back-to-cuff');
    await page.click('#ffi-methods-use');
    await page.waitForSelector('#ffi-found[data-state="assisted"]');
    await page.selectOption('#ffi-type', 'hoodies');
    /* a size on a label is no measurement: said plainly, and what a chart from another shop needs */
    const LABEL_SAID = 'This item’s chart can only be compared with your garment’s own measurements, and a size on a label isn’t one. A chart from another shop needs your garment’s chest, its length, and its sleeve from the centre back or its shoulders at the broadest point. Save your garment with them on your fit profile (under “Measured another way”), or measure it in the Fynd extension. This item stays here meanwhile.';
    await page.waitForFunction((said) => { const n = document.querySelector('#fit-compare .ff-unavailable-why'); return Boolean(n && n.textContent === said); }, LABEL_SAID, { timeout: 15000 });
    assert.strictEqual(await page.textContent('#fit-compare [data-basis="shopper-methods"]'), METHODS_BY_SHOPPER);
    assert.deepStrictEqual(compares, [], 'a label is never compared garment to garment');

    /* to the fit profile, in this tab: the hoodie measured flat and saved */
    await open(page, 'fit-profile.html?for=hoodies&from=find-fit');
    await page.waitForSelector('#card-hoodies');
    await page.check('input[name="g-hoodies-favorite"][value="perfect"]');
    await page.selectOption('#g-hoodies-brand', 'UNIQLO');
    await page.selectOption('#g-hoodies-size', 'M');
    await page.click('#card-hoodies .garment-more-summary');
    await page.check('input[name="g-hoodies-unit"][value="cm"]');
    await page.fill('#g-hoodies-m-chestWidth', '58');
    await page.fill('#g-hoodies-m-bodyLength', '68');
    await page.fill('#g-hoodies-m-shoulderWidth', '50');
    await page.fill('#g-hoodies-m-sleeveLength', '62');
    await saveAndWait(page);
    assert.deepStrictEqual((await savedProfile('rita@e2e.test')).garments.hoodies.anchor.measurements, { unit: 'cm', chestWidth: 58, shoulderWidth: 50, sleeveLength: 62, bodyLength: 68 });
    await page.click('#profile-return-link');
    await page.waitForURL(/index\.html/);

    /* back: the item, its chart and the shopper's answers as they were — step 2 open again by itself — and the
       saved garment, read again, compared: on the measurements just saved */
    await page.waitForSelector('#ffi-found[data-state="assisted"]', { state: 'attached' });
    await page.waitForSelector('#ff-step-target:not([hidden])');
    assert.strictEqual(await page.textContent('#ffi-found .ffi-methods-by'), `${METHODS_BY_SHOPPER} Change`);
    assert.deepStrictEqual(await page.evaluate(() => [window.FindFitReference.choice().source, window.FindFitItem.type(), window.FindFitItem.basis()]), ['saved', 'hoodies', 'paste']);
    await page.waitForSelector('#fit-compare[data-verdict="estimate-unavailable"]:not([hidden])', { timeout: 15000 });
    assert.strictEqual(compares.length, 1);
    assert.deepStrictEqual([compares[0].referenceType, compares[0].reference], ['hoodies', undefined], 'the saved garment, read by the server itself');
    assert.deepStrictEqual(compares[0].chart.methods, { registry: 1, chestWidth: 'flat-width-armpit-to-armpit', bodyLength: 'high-point-shoulder-to-hem', sleeveLength: 'center-back-to-cuff' }, 'the shopper’s answers kept');
    assert.strictEqual((await answer(0)).decision.outcome, 'INSUFFICIENT_DATA', 'chest and length alike are too few');
    assert.deepStrictEqual((await answer(0)).comparison.dimensionsShared, ['chestWidth', 'bodyLength']);
    assert.strictEqual(await page.textContent('#fit-compare .ff-unavailable-why'), 'These garments don’t share enough measurements taken the same way yet. Your garment’s sleeve from the centre back — measured the way this chart measures — would let Fynd compare them. Add it to your garment on your fit profile, under “Measured another way”. This item stays here meanwhile.');
    assert.strictEqual(await page.$('#fit-compare .fit-compare-recommended'), null, 'no size from too few');

    /* from another tab, on the fit profile page itself: the sleeve from the centre back added under "Measured another
       way" and saved — then back to this tab, where the profile is read again and the new measurement compared */
    const switchBack = () => page.evaluate(() => {
      /* headless Chromium doesn't hide a tab behind another: the switch as the page sees it, hidden then shown */
      const say = (st) => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => st }); document.dispatchEvent(new Event('visibilitychange')); };
      say('hidden');
      say('visible');
    });
    const other = await context.newPage();
    await open(other, 'fit-profile.html?for=hoodies&from=find-fit');
    await other.waitForSelector('#card-hoodies');
    assert.strictEqual(await other.inputValue('#g-hoodies-m-chestWidth'), '58', 'the garment as saved');
    await other.fill('#g-hoodies-alt-sleeveLength', '84');
    await saveAndWait(other);
    assert.deepStrictEqual((await savedProfile('rita@e2e.test')).garments.hoodies.anchor.alternates, [{ dimension: 'sleeveLength', method: 'center-back-to-cuff', value: 84 }]);
    await page.bringToFront();
    await switchBack();
    await page.waitForFunction(() => document.getElementById('fit-compare').dataset.verdict === 'recommended', null, { timeout: 15000 });
    assert.strictEqual(compares.length, 2, 'compared again, on the profile as it now is');
    assert.deepStrictEqual((await answer(1)).comparison.dimensionsCompared.slice().sort(), ['bodyLength', 'chestWidth', 'sleeveLength'], 'three measured alike, chest among them, the sleeve from the centre back');
    assert.match(await page.textContent('#fit-compare .fit-compare-recommended'), /Recommended size: M/);
    assert.strictEqual(await page.getAttribute('#fit-compare .ff-basis:not(.ff-basis-methods)', 'data-basis'), 'shopper-paste');
    assert.strictEqual(await page.textContent('#fit-compare [data-basis="shopper-methods"]'), METHODS_BY_SHOPPER);
    assert.match(await page.textContent('#fit-compare'), /Reliability: medium/);

    /* the measurement updated there: a fresh comparison, on the new number (chart M 84 against 79) */
    await other.bringToFront();
    await other.fill('#g-hoodies-alt-sleeveLength', '79');
    await saveAndWait(other);
    await page.bringToFront();
    await switchBack();
    for (let i = 0; i < 60 && compares.length < 3; i += 1) await page.waitForTimeout(250);
    assert.strictEqual(compares.length, 3, 'compared again after the update');
    await page.waitForFunction(() => !['loading', ''].includes(document.getElementById('fit-compare').dataset.verdict || ''), null, { timeout: 15000 });
    const m = (await answer(2)).comparison.sizes.find((x) => x.size === 'M');
    assert.strictEqual(m.dimensions.sleeveLength.difference, 5, 'the server compared the sleeve just saved');

    /* the item's sleeve said to be from the shoulder seam: a seam measurement is never compared without the item's
       construction, so only chest and length are alike — too few, no size, whatever the profile holds */
    await page.click('#ffi-found .ffi-methods-change');
    await page.waitForSelector('#ffi-methods');
    await page.selectOption('#ffi-method-sleeveLength', 'shoulder-seam-to-cuff');
    await page.click('#ffi-methods-use');
    await page.waitForSelector('#fit-compare[data-verdict="estimate-unavailable"]:not([hidden])', { timeout: 15000 });
    assert.strictEqual(compares.length, 4);
    assert.strictEqual((await answer(3)).decision.outcome, 'INSUFFICIENT_DATA', 'incompatible methods: no size');
    assert.deepStrictEqual((await answer(3)).comparison.dimensionsShared, ['chestWidth', 'bodyLength']);
    assert.strictEqual(await page.$('#fit-compare .fit-compare-recommended'), null);
    await other.close();
    await context.close();
  }));

  await test('the fit profile’s garment card takes three measurements taken another way — length and sleeve from the centre back, shoulders at the broadest point — all optional, each told apart from the seam ones; none, one or all three saved through the form and kept across a reload; out of range or without the garment’s own measurements refused; emptied, cleared; other saved garments untouched', async () => {
    const context = await openContext({ byHand: false });
    const page = await signedIn(context, 'alma@e2e.test');
    /* a T-shirt saved before: it must come through every save below as it was */
    const user = await users.byEmail('alma@e2e.test');
    const TEE = { favorite: 'perfect', anchor: { brand: 'Nike', size: 'L', measurements: { unit: 'in', chestWidth: 21, bodyLength: 28, shoulderWidth: 18, sleeveLength: 8 } } };
    assert.deepStrictEqual((await fitProfiles.save(user.id, { schemaVersion: 7, garments: { tshirts: TEE } })).errors, []);
    const teeNow = async () => (await savedProfile('alma@e2e.test')).garments.tshirts.anchor;
    const teeBefore = await teeNow();
    const hoodie = async () => (await savedProfile('alma@e2e.test')).garments.hoodies.anchor;
    const ALT = ['bodyLength', 'sleeveLength', 'shoulderWidth'];
    const altValues = () => Promise.all(ALT.map((k) => page.inputValue(`#g-hoodies-alt-${k}`)));
    const toCard = async () => {
      await open(page, 'fit-profile.html?for=hoodies');
      await page.waitForSelector('#card-hoodies');
    };

    await toCard();
    await page.check('input[name="g-hoodies-favorite"][value="perfect"]');
    await page.selectOption('#g-hoodies-brand', 'UNIQLO');
    await page.selectOption('#g-hoodies-size', 'M');
    await page.click('#card-hoodies .garment-more-summary');
    await page.check('input[name="g-hoodies-unit"][value="cm"]');
    for (const [k, v] of [['chestWidth', '58'], ['bodyLength', '68'], ['shoulderWidth', '50'], ['sleeveLength', '62']]) await page.fill(`#g-hoodies-m-${k}`, v);
    /* easy to find, beside the seam ones: optional, in the card's own unit, each with where it starts and ends,
       and what it is not */
    assert.match(await page.textContent('#card-hoodies .garment-alternates legend'), /^Measured another way\s*optional$/);
    assert.deepStrictEqual(await page.$$eval('#card-hoodies [data-alternate] .profile-label', (ls) => ls.map((l) => l.textContent.replace(/\s+/g, ' ').trim())),
      ['Length from the centre back in centimetres', 'Sleeve from the centre back in centimetres', 'Shoulders at the broadest point in centimetres']);
    assert.deepStrictEqual(await page.$$eval('#card-hoodies [data-alternate] .measure-unit', (ns) => ns.map((n) => n.textContent)), ['cm', 'cm', 'cm']);
    assert.match(await page.textContent('#g-hoodies-alt-sleeveLength-how'), /centre of the back of the neck, across the shoulder and down the sleeve to the end of the cuff/);
    assert.match(await page.textContent('#g-hoodies-alt-sleeveLength-not'), /^Not the same as D · Sleeve above, which starts at the shoulder seam/);
    assert.match(await page.textContent('#g-hoodies-alt-shoulderWidth-not'), /^Not the same as C · Shoulders above, which runs seam to seam/);
    assert.match(await page.textContent('#g-hoodies-alt-bodyLength-not'), /^Not the same as B · Length above, which starts at the top of the shoulder/);
    assert.deepStrictEqual(await altValues(), ['', '', '']);

    /* none of them: the garment saves as ever */
    await saveAndWait(page);
    let a = await hoodie();
    assert.deepStrictEqual(a.measurements, { unit: 'cm', chestWidth: 58, shoulderWidth: 50, sleeveLength: 62, bodyLength: 68 });
    assert.ok(!a.alternates, 'nothing taken another way');
    assert.deepStrictEqual(await teeNow(), teeBefore);

    /* one: the sleeve from the centre back, saved, and there after a reload */
    await toCard();
    await page.fill('#g-hoodies-alt-sleeveLength', '84');
    await saveAndWait(page);
    a = await hoodie();
    assert.deepStrictEqual(a.alternates, [{ dimension: 'sleeveLength', method: 'center-back-to-cuff', value: 84 }]);
    assert.deepStrictEqual(a.measurements, { unit: 'cm', chestWidth: 58, shoulderWidth: 50, sleeveLength: 62, bodyLength: 68 }, 'the seam sleeve kept apart, as it was');
    await page.reload();
    await page.waitForSelector('#card-hoodies');
    assert.strictEqual(await page.evaluate(() => document.querySelector('#card-hoodies [data-part="more"]').open), true, 'opened: it holds them');
    assert.deepStrictEqual(await altValues(), ['', '84', '']);

    /* all three */
    await page.fill('#g-hoodies-alt-bodyLength', '66');
    await page.fill('#g-hoodies-alt-shoulderWidth', '55');
    await saveAndWait(page);
    assert.deepStrictEqual((await hoodie()).alternates, [
      { dimension: 'bodyLength', method: 'center-back-to-hem', value: 66 },
      { dimension: 'sleeveLength', method: 'center-back-to-cuff', value: 84 },
      { dimension: 'shoulderWidth', method: 'broadest-part-of-shoulders', value: 55 }]);
    await page.reload();
    await page.waitForSelector('#card-hoodies');
    assert.deepStrictEqual(await altValues(), ['66', '84', '55']);

    /* outside the range the Fit Profile allows that method: said under that box, nothing saved */
    await page.fill('#g-hoodies-alt-shoulderWidth', '200');
    await page.click('#profile-save');
    await page.waitForFunction(() => document.getElementById('g-hoodies-alt-shoulderWidth-error').textContent !== '');
    assert.strictEqual(await page.textContent('#g-hoodies-alt-shoulderWidth-error'), 'Shoulders at the broadest point should be between 30 and 82 cm for a hoodie.');
    assert.strictEqual(await page.getAttribute('#g-hoodies-alt-shoulderWidth', 'aria-invalid'), 'true');
    assert.strictEqual((await hoodie()).alternates[2].value, 55, 'nothing saved');

    /* never without the garment's own measurements, laid flat */
    await page.fill('#g-hoodies-alt-shoulderWidth', '55');
    for (const k of ['chestWidth', 'bodyLength', 'shoulderWidth', 'sleeveLength']) await page.fill(`#g-hoodies-m-${k}`, '');
    await page.click('#profile-save');
    await page.waitForFunction(() => document.querySelector('#card-hoodies .garment-alternates .profile-error').textContent !== '');
    assert.strictEqual(await page.textContent('#card-hoodies .garment-alternates .profile-error'), 'Add the garment’s own measurements, laid flat, before any taken another way.');
    assert.strictEqual((await hoodie()).alternates.length, 3, 'nothing saved');

    /* emptied: cleared — the garment's own measurements as they were */
    await page.reload();
    await page.waitForSelector('#card-hoodies');
    for (const k of ALT) await page.fill(`#g-hoodies-alt-${k}`, '');
    await saveAndWait(page);
    a = await hoodie();
    assert.ok(!a.alternates, 'cleared');
    assert.deepStrictEqual(a.measurements, { unit: 'cm', chestWidth: 58, shoulderWidth: 50, sleeveLength: 62, bodyLength: 68 });
    assert.deepStrictEqual(await teeNow(), teeBefore, 'the T-shirt saved before, untouched by every save');
    await context.close();
  });

  await test('a pasted chart is never made comparable by guessing: generic “Size / Chest / Length” headings stay apart, with no method to choose and the way on said; a body chart stays a body chart; nothing compared', () => asChecked([], async () => {
    const context = await openContext({ byHand: false });
    const page = await context.newPage();
    const compares = [];
    page.on('request', (r) => { if (/[?&](compare|estimate)=1/.test(r.url())) compares.push(r.url()); });
    await open(page, 'index.html');
    await describe(page, MY_HOODIE);
    await toItem(page);
    await openLinkBox(page);
    await page.fill('#ffi-link', 'https://shop.example.com/products/plain-loop-hoodie');
    await page.click('#ffi-link-go');
    await itemFound(page);
    const pasteIn = async (text) => {
      await page.click('#ffi-found .ffi-paste-chart');
      await page.waitForSelector('#ffi-chart-text', { state: 'visible' });
      await page.fill('#ffi-chart-text', text);
      await page.click('#ffi-chart-go');
    };
    /* headings alone: nothing says whether the numbers are the garment's or the body's */
    await pasteIn('Size\tChest\tLength\nS\t55\t66\nM\t58\t68\nL\t61\t70');
    await page.waitForSelector('#ffi-found[data-state="incomplete"]');
    assert.strictEqual(await page.$('#ffi-methods'), null, 'no method to choose: it isn’t the garment’s by its own words');
    assert.deepStrictEqual(await page.$$eval('#ffi-found .ffi-why li', (ls) => ls.map((l) => l.textContent)), ['The chart doesn’t say whether it measures the garment or the body.']);
    assert.match(await page.textContent('#ffi-found .ffi-paste-hint'), /^Copy the chart again together with its title and any “how to measure” notes beside it/);
    /* a body chart: a body chart, never set beside the garment */
    await pasteIn('Body measurements (cm)\nSize\tChest\tWaist\nS\t86-91\t71-76\nM\t96-101\t81-86');
    await page.waitForSelector('#ffi-found[data-state="body-only"]');
    assert.strictEqual(await page.$('#ffi-methods'), null);
    await page.waitForTimeout(300);
    assert.deepStrictEqual(compares, [], 'nothing compared');
    await context.close();
  }));

  await test('no size without the decision, on the real pages: a label-only hoodie is a body-size estimate on the search page, never "your size"; an exact product is; and Compare names an overruled size only as closest, with no reliability', () => asChecked(UQ_PAIR.concat(['zara-00761810-basic-heavyweight-hoodie-us']), async () => {
    const context = await openContext();
    const page = await signedIn(context, 'lena@e2e.test');
    const user = await users.byEmail('lena@e2e.test');
    const tagOf = async () => {
      await page.waitForSelector(`${NOW} .fit-panel-matched`);
      return page.$eval(`${NOW} .grid .item-card .item-fit`, (t) => ({ text: t.textContent, cls: t.className, result: t.dataset.result }));
    };
    const search = async () => {
      await listingsFor(page);
      await open(page, 'find-clothes.html');
      await page.fill('#ask', 'grey hoodie');
      await page.click('#ask-form button[type="submit"]');
    };
    /* a brand and size label alone: an estimate from body sizes and the brand's chart, said to be one */
    await fitProfiles.saveGuide(user.id, { garments: { hoodies: { favorite: 'perfect', line: 'men', fitGoal: 'true-to-size', anchor: { brand: 'UNIQLO', size: 'M' } } } });
    await search();
    let tag = await tagOf();
    assert.strictEqual(tag.result, 'body-estimate');
    assert.match(tag.cls, /\bitem-fit--estimate\b/);
    assert.match(tag.text, /^Body-size estimate: [A-Z0-9]+ · low confidence — from body sizes and the brand’s size chart, not compared with a garment of yours$/);
    assert.doesNotMatch(tag.text, /Your size|Recommended/);
    /* the garment comparison of the same profile abstains: on Find Fit a saved label is no reference, so Next waits */
    await open(page, 'index.html');
    await page.waitForSelector('#ff-reference[data-state="saved"]');
    await page.waitForFunction(() => document.getElementById('ff-next-note').dataset.state === 'label-only');
    assert.deepStrictEqual(await page.evaluate(() => [document.getElementById('ff-next').disabled, document.getElementById('ff-step-target').hidden, document.getElementById('fit-result').hidden]), [true, true, true], 'no size from a label');

    /* the exact product, by its link: a garment comparison — "your size" */
    await fitProfiles.saveGuide(user.id, { garments: { hoodies: { favorite: 'perfect', line: 'men', fitGoal: 'true-to-size', anchor: { brand: 'UNIQLO', size: 'L', product: { url: 'https://www.uniqlo.com/us/en/products/E475378-000/00' } } } } });
    await search();
    tag = await tagOf();
    assert.deepStrictEqual([tag.result, tag.text.replace(/ · .*$/, '')], ['garment-comparison', 'Your size: L']);
    assert.match(tag.cls, /\bitem-fit--ok\b/);

    /* Compare: a measured reference the engine alone would call S, the decision NO_MATCH (the chest 7 cm narrower) */
    const zara = require('../api/_sizing/records').byId('zara-00761810-basic-heavyweight-hoodie-us');
    const s = zara.charts.garment.sizes.S;
    await fitProfiles.saveGuide(user.id, { garments: { hoodies: { favorite: 'perfect', anchor: { brand: null, size: null, construction: 'set-in', measurements: { unit: 'cm', chestWidth: String(s.chestWidth.value - 7), bodyLength: String(s.bodyLength.value), shoulderWidth: String(s.shoulderWidth.value), sleeveLength: String(s.sleeveLength.value) } } } } });
    await open(page, 'compare.html');
    await page.waitForSelector('#ref-saved:not([hidden])');
    await page.click(`[data-product="${zara.id}"]`);
    await page.waitForSelector('#result-section:not([hidden]) .compare-tag');
    assert.deepStrictEqual(await page.$$eval('#result-section .compare-tag', (ts) => ts.map((t) => t.textContent)), ['Closest — not recommended']);
    assert.strictEqual(await page.isVisible('#result-reliability'), false, 'no reliability without a recommendation');
    const summary = await page.textContent('#result-summary');
    assert.doesNotMatch(summary, /\bS is the closest to your reference\b|Recommended/);
    assert.match(summary, /closest size, size S/i);
    await context.close();
  }));

  await test('a hoodie search uses the hoodie reference: the matched listing is compared, the rest say nothing, and a jeans search is never sized from it', () => asChecked(UQ_PAIR, async () => {
    const context = await openContext();
    const page = await signedIn(context, 'hugo@e2e.test');
    const user = await users.byEmail('hugo@e2e.test');
    await fitProfiles.saveGuide(user.id, { garments: {
      hoodies: { favorite: 'perfect', fitGoal: 'oversized', anchor: { brand: 'Carhartt', size: 'L', construction: 'set-in', measurements: { unit: 'cm', chestWidth: '58', bodyLength: '68', shoulderWidth: '50', sleeveLength: '62' } } },
      jeans: { anchor: { brand: 'Levi’s', size: '32', length: '30' }, fitGoal: 'slim' }
    } });
    await listingsFor(page);
    await open(page, 'find-clothes.html');
    await page.fill('#ask', 'grey hoodie');
    await page.click('#ask-form button[type="submit"]');
    assert.strictEqual(await panelState(page), 'using');
    assert.match(await page.textContent(`${NOW} .fit-panel-title`), /Using your hoodie fit profile/);
    assert.match(await page.textContent(`${NOW} .fit-panel`), /Carhartt · L/);
    assert.match(await page.textContent(`${NOW} .fit-panel`), /Ready to compare sizes with your reference/);
    await page.waitForSelector(`${NOW} .fit-panel-matched`);
    assert.match(await page.textContent(`${NOW} .fit-panel-matched`), /1 of 3 listings matched a product Fynd has sizing for\. The other 2 get no size/);
    /* UNIQLO measures sleeve and length from the centre back: chest and shoulders only — too few, so no size at all, not even a closest */
    const tags = await page.$$eval(`${NOW} .grid .item-card`, (cards) => cards.map((c) => (c.querySelector('.item-fit') || {}).textContent || null));
    assert.match(tags[0], /^No size for you: Only chest and shoulders are measured the same way/);
    assert.doesNotMatch(tags[0], /Closest|Recommended|\bsize [A-Z]{1,3}\b/);
    assert.deepStrictEqual(tags.slice(1), [null, null], 'no size invented for listings Fynd has no measurements for');

    /* jeans: the jeans answers, said to be uncomparable, and no listing sized */
    await page.fill('#ask', 'blue jeans');
    await page.click('#ask-form button[type="submit"]');
    await page.waitForSelector(`${NOW} .fit-panel[data-state="using"][data-type="jeans"]`);
    assert.match(await page.textContent(`${NOW} .fit-panel-title`), /Using your jeans fit profile/);
    assert.match(await page.textContent(`${NOW} .fit-panel`), /Levi’s · 32 × 30/);
    assert.match(await page.textContent(`${NOW} .fit-panel`), /can’t compare jeans sizes yet/);
    assert.strictEqual(await page.locator(`${NOW} .item-fit`).count(), 0);
    assert.ok(!(await page.textContent(`${NOW} .fit-panel`)).includes('Carhartt'), 'nothing from the hoodie is read for jeans');

    /* a type with nothing saved is sent to its own card, not to start over */
    await page.fill('#ask', 'track pants');
    await page.click('#ask-form button[type="submit"]');
    await page.waitForSelector(`${NOW} .fit-panel[data-state="missing-type"]`);
    assert.match(await page.textContent(`${NOW} .fit-panel-line`), /nothing for sweatpants yet/);
    await page.click(`${NOW} .fit-panel-ask`);
    assert.strictEqual((await page.textContent(`${NOW} #fit-panel-go`)).trim(), 'Add sweatpants to your fit profile');
    assert.match(await page.getAttribute(`${NOW} #fit-panel-go`, 'href'), /^fit-profile\.html\?for=sweatpants&from=search/);
    /* a request with no type: the panel asks which, and sizes nothing */
    await page.fill('#ask', 'something warm');
    await page.check('input[name="shop"][value=""]');
    await page.click('#ask-form button[type="submit"]');
    await page.waitForSelector(`${NOW} .fit-panel[data-state="no-type"]`);
    await context.close();
  }));

  await test('"View sizing chart" on a result: fetched only when pressed, shown over the results, honest about what it is — signed out, with no profile', async () => {
    const context = await openContext();
    const page = await context.newPage();
    await listingsFor(page);
    await open(page, 'find-clothes.html');
    await page.fill('#ask', 'hoodie');
    await page.click('#ask-form button[type="submit"]');
    await page.waitForSelector(`${NOW} .item-chart`);
    assert.strictEqual(await page.locator(`${NOW} .item-chart`).count(), 3, 'every real listing has one');
    const chartsAsked = () => apiHits.filter((p) => p === '/api/size-recommendation').length;
    const before = chartsAsked();

    /* the UNIQLO listing: Fynd's record, pending review, body and garment kept apart, values as published */
    await page.click(`${NOW} .item-card:nth-child(1) .item-chart`);
    await page.waitForSelector('#size-chart[data-state="ok"]');
    assert.strictEqual(chartsAsked(), before + 1, 'one request, for this product only');
    assert.match(await page.textContent('#size-chart-product'), /UNIQLO · Sweat Pullover Hoodie/);
    const kinds = await page.$$eval('#size-chart .size-chart-kind', (ns) => ns.map((n) => n.textContent));
    assert.deepStrictEqual(kinds, ['Finished-garment measurements — the clothing itself', 'Body measurements — the body each size fits, not the garment'], 'the garment’s own first');
    assert.match(await page.textContent('#size-chart'), /Unverified — copied from the brand’s page, not yet checked/);
    assert.ok(!/Verified —/.test(await page.textContent('#size-chart')), 'never called verified while pending review');
    assert.match(await page.textContent('#size-chart'), /This product’s own chart/);
    assert.match(await page.textContent('#size-chart'), /Units: inches/);
    /* the body chart, now second, keeps its values as published */
    const mRow = await page.$$eval('#size-chart-t1 tbody tr', (rows) => rows.map((r) => r.textContent).find((t) => t.startsWith('M')));
    assert.strictEqual(mRow, 'M37 ¾ - 41');
    assert.strictEqual(await page.getAttribute('#size-chart .size-chart-details .size-chart-source a', 'href'), 'https://www.uniqlo.com/us/en/products/E475378-000/00');
    assert.ok(!/runs (small|large)|true to size/i.test(await page.textContent('#size-chart')), 'no claim about how it runs');
    assert.ok(page.url().includes('find-clothes.html'), 'still on the search');

    /* closed with Escape: focus goes back to the button that opened it */
    await page.keyboard.press('Escape');
    assert.strictEqual(await page.$eval('#size-chart', (n) => n.open), false);
    assert.strictEqual(await page.evaluate(() => document.activeElement.classList.contains('item-chart')), true);

    /* any shop is tried; one that can't be reached says so, with nothing invented */
    await page.click(`${NOW} .item-card:nth-child(2) .item-chart`);
    await page.waitForSelector('#size-chart[data-state="unavailable"]');
    assert.strictEqual(await page.$$eval('#size-chart table', (ns) => ns.length), 0);
    /* a retailer whose terms Fynd hasn't reviewed: its page isn't fetched, and that is what is said */
    assert.strictEqual(await page.textContent('#size-chart .size-chart-note'), 'Fynd doesn’t read this retailer’s pages: it hasn’t confirmed their terms allow it.');
    assert.match(await page.textContent('#size-chart .size-chart-hint'), /open the product page/);
    await page.click('#size-chart-close');
    /* a brand page that refuses to be read: why, and the link, never a chart */
    await page.click(`${NOW} .item-card:nth-child(3) .item-chart`);
    await page.waitForSelector('#size-chart[data-state="unavailable"]');
    assert.strictEqual(await page.textContent('#size-chart .size-chart-note'), 'The retailer’s site doesn’t allow Fynd to read this page.');
    assert.strictEqual(await page.getAttribute('#size-chart .size-chart-hint a', 'href'), 'https://www.zara.com/us/en/boxy-t-shirt-p1.html', 'the page itself, to check by hand');
    assert.strictEqual(await page.$$eval('#size-chart table', (ns) => ns.length), 0);
    await context.close();
  });

  await test('everything the old guide saved is on the fit profile, filled in, and saving it changes nothing', async () => {
    const context = await openContext();
    const page = await signedIn(context, 'gwen@e2e.test');
    const user = await users.byEmail('gwen@e2e.test');
    await fitProfiles.save(user.id, { schemaVersion: 2, measurements: { unit: 'in', chest: 40 }, anchor: { brand: 'UNIQLO', size: 'M' }, fitGoal: 'slim', troubleZones: ['sleeves-short'] });
    await fitProfiles.saveGuide(user.id, { garments: {
      tshirts: { favorite: 'close', line: 'men', fitGoal: 'true-to-size', troubleZones: ['sleeves-short'],
        anchor: { brand: 'UNIQLO', size: 'M', product: { url: 'https://www.uniqlo.com/us/en/products/E455365-000/00' }, likes: ['shoulders', 'length'],
          measurements: { unit: 'in', chestWidth: '20', shoulderWidth: '17', sleeveLength: '8', bodyLength: '28' }, notes: 'roomy in the body' } },
      jeans: { anchor: { brand: 'Levi’s', size: '32', length: '30' }, fitGoal: 'slim', troubleZones: [] },
      other: { name: 'Swim trunks', fitGoal: 'oversized' }
    } });
    const before = await savedProfile('gwen@e2e.test');
    await open(page, 'fit-profile.html');
    await page.waitForSelector('#profile-form:not([hidden])');
    const value = (sel) => page.$eval(sel, (n) => n.value);
    const checked = (sel) => page.$eval(sel, (n) => n.checked);
    assert.strictEqual(await checked('input[name="g-tshirts-favorite"][value="close"]'), true);
    assert.deepStrictEqual([await value('#g-tshirts-brand'), await value('#g-tshirts-size'), await value('#g-tshirts-line')], ['UNIQLO', 'M', 'men']);
    assert.strictEqual(await page.$eval('#card-tshirts [data-part="more"]', (n) => n.open), true, 'saved details are shown, not folded away');
    assert.strictEqual(await value('#g-tshirts-product'), 'https://www.uniqlo.com/us/en/products/E455365-000/00');
    assert.deepStrictEqual(await page.$$eval('input[name="g-tshirts-likes"]:checked', (ns) => ns.map((n) => n.value)), ['shoulders', 'length']);
    assert.deepStrictEqual(await Promise.all(['chestWidth', 'shoulderWidth', 'sleeveLength', 'bodyLength'].map((k) => value(`#g-tshirts-m-${k}`))), ['20', '17', '8', '28']);
    /* the four laid flat, and the three measured another way */
    assert.strictEqual(await page.$$eval('#card-tshirts .compare-how', (ns) => ns.length), 7, 'each measurement says how to take it');
    assert.strictEqual(await page.$$eval('#card-tshirts [data-alternate] .compare-how', (ns) => ns.length), 3);
    assert.strictEqual(await value('#g-tshirts-notes'), 'roomy in the body');
    assert.strictEqual(await checked('input[name="g-tshirts-zones"][value="sleeves-short"]'), true);
    assert.match(await page.textContent('#card-tshirts .garment-status'), /Ready to compare sizes with your reference/);
    assert.deepStrictEqual([await value('#g-jeans-size'), await value('#g-jeans-length')], ['32', '30']);
    assert.strictEqual(await checked('input[name="g-jeans-zones"][value="none"]'), true);
    assert.strictEqual(await value('#g-other-name'), 'Swim trunks');
    assert.strictEqual(await page.isVisible('#legacy-guide'), true, 'the first questions’ answers about a top, as given');
    /* saved untouched, nothing is lost or changed */
    await page.fill('#measure-chest', '40.5');
    await saveAndWait(page);
    const after = await savedProfile('gwen@e2e.test');
    assert.deepStrictEqual(after.garments, before.garments);
    ['anchor', 'fitGoal', 'troubleZones'].forEach((k) => assert.deepStrictEqual(after[k], before[k], k));
    assert.strictEqual(after.measurements.chest, 40.5);
    await context.close();
  });

  await test('the fit profile asks how a saved garment’s sleeves are attached: an existing garment without an answer shows "Don’t know" and is saved without one; an answer is kept; "Don’t know" clears it — nothing filled in', async () => {
    const context = await openContext();
    const page = await signedIn(context, 'sleeves@e2e.test');
    const user = await users.byEmail('sleeves@e2e.test');
    /* a garment saved before the question existed: no construction */
    const p = Schema.empty();
    p.garments = { hoodies: Object.assign(Schema.emptyGarment('hoodies'), { favorite: 'perfect', anchor: { brand: 'Carhartt', size: 'L', measurements: { unit: 'cm', chestWidth: 58, bodyLength: 68, shoulderWidth: 50, sleeveLength: 62 } } }) };
    await fitProfiles.save(user.id, p);
    assert.ok(!('construction' in (await savedProfile('sleeves@e2e.test')).garments.hoodies.anchor));
    await open(page, 'fit-profile.html?for=hoodies');
    await page.waitForSelector('#card-hoodies');
    await page.evaluate(() => { document.querySelector('#card-hoodies [data-part="more"]').open = true; });
    assert.deepStrictEqual(await page.$$eval('#g-hoodies-construction option', (os) => os.map((o) => [o.value, o.textContent])),
      [['', 'Don’t know'], ['set-in', 'Set-in: a seam around the top of the arm'], ['raglan', 'Raglan: a seam from the underarm to the collar'], ['drop-shoulder', 'Dropped: the shoulder seam sits down the arm']]);
    assert.strictEqual(await page.inputValue('#g-hoodies-construction'), '', 'unknown stays unknown: "Don’t know"');
    assert.match(await page.textContent('#card-hoodies'), /compared only with a garment made the same way. Fynd doesn’t guess/);
    /* saved as it is: still none — never a default */
    await page.fill('#g-hoodies-notes', 'Roomy');
    await saveAndWait(page);
    assert.ok(!('construction' in (await savedProfile('sleeves@e2e.test')).garments.hoodies.anchor), 'saving without an answer adds none');
    /* answered: kept, and shown again */
    await page.selectOption('#g-hoodies-construction', 'raglan');
    await saveAndWait(page);
    assert.strictEqual((await savedProfile('sleeves@e2e.test')).garments.hoodies.anchor.construction, 'raglan');
    await open(page, 'fit-profile.html?for=hoodies');
    await page.waitForSelector('#card-hoodies');
    assert.strictEqual(await page.inputValue('#g-hoodies-construction'), 'raglan');
    assert.strictEqual(await page.evaluate(() => document.querySelector('#card-hoodies [data-part="more"]').open), true, 'opened: it holds an answer');
    /* "Don't know" again: cleared, not kept from before */
    await page.selectOption('#g-hoodies-construction', '');
    await saveAndWait(page);
    assert.ok(!('construction' in (await savedProfile('sleeves@e2e.test')).garments.hoodies.anchor), '"Don’t know" clears it');
    await context.close();
  });

  await test('a reference garment is added with its measurements, checked, replaced and removed on its card; Compare reads it and links there', () => asChecked(UQ_PAIR, async () => {
    const fitFeedback = require('../api/_fit-feedback');
    const context = await openContext();
    /* signed out, Compare only says why it needs an account */
    const out = await context.newPage();
    await open(out, 'compare.html');
    await out.waitForSelector('#compare-signed-out:not([hidden])');
    await out.close();

    const page = await signedIn(context, 'cora@e2e.test');
    await open(page, 'compare.html');
    await page.waitForSelector('#compare-root[data-ready]');
    assert.strictEqual(await page.isVisible('#ref-empty'), true, 'no reference yet, and products can still be looked at');
    assert.strictEqual(await page.$('#ref-form'), null, 'references are not edited here any more');
    assert.strictEqual(await page.getAttribute('#ref-add', 'href'), 'fit-profile.html?for=hoodies');
    await page.click('#ref-add');
    await page.waitForURL(/fit-profile\.html\?for=hoodies/);
    await page.waitForSelector('#card-hoodies');

    /* the hoodie card: a favourite, then the piece, laid flat */
    await page.check('input[name="g-hoodies-favorite"][value="perfect"]');
    await page.selectOption('#g-hoodies-brand', 'Carhartt');
    await page.selectOption('#g-hoodies-size', 'L');
    await page.click('#card-hoodies .garment-more-summary');
    assert.match(await page.textContent('#card-hoodies'), /measure the garment — not yourself/);
    await page.check('input[name="g-hoodies-unit"][value="cm"]');
    assert.strictEqual((await page.textContent('#card-hoodies [data-part="unit-label"]')).trim(), 'cm');
    await page.fill('#g-hoodies-m-chestWidth', '120');
    await page.click('#profile-save');
    await page.waitForSelector('[data-field="garments.hoodies.anchor.measurements.chestWidth"] .profile-error:not(:empty)');
    assert.match(await page.textContent('[data-field="garments.hoodies.anchor.measurements.chestWidth"] .profile-error'), /laid flat, armpit to armpit/);
    assert.strictEqual(await savedProfile('cora@e2e.test'), null, 'nothing saved while a measurement is wrong');
    await page.fill('#g-hoodies-m-chestWidth', '58');
    await page.fill('#g-hoodies-m-bodyLength', '68');
    await page.fill('#g-hoodies-m-shoulderWidth', '50');
    await page.fill('#g-hoodies-m-sleeveLength', '62');
    await page.check('input[name="g-hoodies-likes"][value="chest"]');
    await page.fill('#g-hoodies-notes', 'Roomy but not baggy');
    await saveAndWait(page);
    let stored = (await savedProfile('cora@e2e.test')).garments.hoodies;
    /* version 6: saved with how each value was measured — the form's own method for each, under the registry it was named by */
    assert.deepStrictEqual(stored.anchor, {
      brand: 'Carhartt', size: 'L', likes: ['chest'], notes: 'Roomy but not baggy',
      measurements: { unit: 'cm', chestWidth: 58, shoulderWidth: 50, sleeveLength: 62, bodyLength: 68 },
      methods: { registry: 1, chestWidth: 'flat-width-armpit-to-armpit', bodyLength: 'high-point-shoulder-to-hem', shoulderWidth: 'seam-to-seam', sleeveLength: 'shoulder-seam-to-cuff' }
    });
    /* saved at the current version: 7 lets a garment keep alternates, and this one has none */
    assert.strictEqual((await savedProfile('cora@e2e.test')).schemaVersion, 7);
    assert.match(await page.textContent('#card-hoodies .garment-status'), /Ready to compare sizes with your reference/);

    /* Compare reads it, and compares a checked product */
    await open(page, 'compare.html');
    await page.waitForSelector('#ref-saved:not([hidden])');
    assert.match(await page.textContent('#ref-saved-list'), /Chest, flat\s*58 cm/);
    assert.strictEqual(await page.getAttribute('#ref-edit', 'href'), 'fit-profile.html?for=hoodies');
    await page.click('[data-product="uniqlo-e475378-sweat-pullover-hoodie-us"]');
    /* the fit profile page doesn't ask how the sleeves are attached, so the seam-to-seam shoulders aren't compared either */
    await page.waitForFunction(() => /Only chest is measured the same way/.test(document.querySelector('#result-summary').textContent));
    assert.strictEqual(await page.isVisible('#result-table-wrap'), false, 'too few measured alike: no size table');
    assert.strictEqual(await page.locator('.compare-tag').count(), 0, 'neither "Recommended" nor "Closest" from too little');
    await page.click('[data-product="zara-00761810-basic-heavyweight-hoodie-us"]');
    await page.waitForFunction(() => /haven't been checked against Zara's own page yet/.test(document.querySelector('#result-summary').textContent));
    assert.strictEqual(await page.isVisible('#result-table-wrap'), false, 'an unchecked product shows no numbers');

    /* fit feedback, still on Compare, against the reference — once its answer is in, which redraws the form */
    await page.click('[data-product="uniqlo-e475378-sweat-pullover-hoodie-us"]');
    await page.waitForFunction(() => /Only chest is measured the same way/.test(document.querySelector('#result-summary').textContent));
    await page.waitForSelector('#feedback-section:not([hidden])');
    await page.selectOption('#fb-size', 'M');
    await page.check('input[name="fbExpected"][value="yes"]');
    await page.check('#fb-consent');
    await page.click('#fb-save');
    await page.waitForSelector('.compare-feedback-entry');
    const user = await users.byEmail('cora@e2e.test');
    assert.strictEqual((await fitFeedback.read(user.id)).entries[0].reference.brand, 'Carhartt');

    /* replaced: another hoodie, and the measurements of the first cleared */
    await page.click('#ref-edit');
    await page.waitForSelector('#card-hoodies');
    await page.selectOption('#g-hoodies-brand', 'Nike');
    await page.selectOption('#g-hoodies-size', 'M');
    for (const k of ['chestWidth', 'bodyLength', 'shoulderWidth', 'sleeveLength']) await page.fill(`#g-hoodies-m-${k}`, '');
    await saveAndWait(page);
    stored = (await savedProfile('cora@e2e.test')).garments.hoodies;
    assert.deepStrictEqual(stored.anchor, { brand: 'Nike', size: 'M', likes: ['chest'], notes: 'Roomy but not baggy' });
    assert.match(await page.textContent('#card-hoodies .garment-status'), /Measure your reference hoodie laid flat/);

    /* removed: the piece goes, how hoodies should fit stays */
    await page.check('input[name="g-hoodies-goal"][value="oversized"]');
    await page.click('#card-hoodies [data-remove-reference]');
    await saveAndWait(page);
    stored = (await savedProfile('cora@e2e.test')).garments.hoodies;
    assert.deepStrictEqual([stored.anchor, stored.favorite, stored.fitGoal], [null, null, 'oversized']);
    await open(page, 'compare.html');
    await page.waitForSelector('#ref-empty:not([hidden])');
    await context.close();
  }));

  await test('a reference saved at version 5 reads as version 6 with every value as it was and the method its form measured each by; shown, re-saved from its card and compared by those methods', () => asChecked(UQ_PAIR, async () => {
    const context = await openContext();
    const page = await signedIn(context, 'mira@e2e.test');
    const user = await users.byEmail('mira@e2e.test');
    /* as version 5 stored it: three of four values measured on the form, no methods; a sweatshirt by label alone */
    const measurements = { unit: 'cm', chestWidth: 58, bodyLength: 68, sleeveLength: 62, shoulderWidth: null };
    await store.set(fitProfiles.profileKey(user.id), Object.assign(Schema.empty(), { schemaVersion: 5, garments: {
      hoodies: { favorite: 'perfect', line: null, anchor: { brand: 'Carhartt', size: 'L', construction: 'set-in', measurements: Object.assign({}, measurements) } },
      sweatshirts: { favorite: 'perfect', line: null, anchor: { brand: 'UNIQLO', size: 'S' } }
    } }));
    /* the version 5 form measured each value one way: that method, named, for exactly the values held */
    const historical = { registry: 1, chestWidth: 'flat-width-armpit-to-armpit', bodyLength: 'high-point-shoulder-to-hem', sleeveLength: 'shoulder-seam-to-cuff' };
    let read = await savedProfile('mira@e2e.test');
    assert.strictEqual(read.schemaVersion, 7);
    assert.deepStrictEqual(read.garments.hoodies.anchor.measurements, measurements, 'every value as it was, the missing one still missing');
    assert.deepStrictEqual(read.garments.hoodies.anchor.methods, historical, 'the historical methods, only for the values held');
    assert.ok(!('methods' in read.garments.sweatshirts.anchor), 'a label is given no methods — it is never a measurement');

    /* Compare shows the migrated values */
    await open(page, 'compare.html');
    await page.waitForSelector('#ref-saved:not([hidden])');
    assert.match(await page.textContent('#ref-saved-list'), /Chest, flat\s*58 cm/);
    assert.match(await page.textContent('#ref-saved-list'), /Chest, flat58 cmBody length68 cmShouldersNot measuredSleeves62 cm/, 'every migrated value, and the missing one said so');

    /* the card holds them, and a save of something else keeps values and methods exactly */
    await open(page, 'fit-profile.html?for=hoodies');
    await page.waitForSelector('#card-hoodies');
    /* opened, not toggled: a card with a saved reference may already show its details */
    await page.$eval('#card-hoodies .garment-more-summary', (s) => { s.parentElement.open = true; });
    assert.deepStrictEqual(await Promise.all(['chestWidth', 'bodyLength', 'sleeveLength', 'shoulderWidth'].map((k) => page.inputValue(`#g-hoodies-m-${k}`))), ['58', '68', '62', '']);
    await page.fill('#g-hoodies-notes', 'Saved before methods were recorded');
    await saveAndWait(page);
    read = await savedProfile('mira@e2e.test');
    assert.strictEqual(read.garments.hoodies.anchor.notes, 'Saved before methods were recorded');
    assert.deepStrictEqual(read.garments.hoodies.anchor.measurements, measurements);
    assert.deepStrictEqual(read.garments.hoodies.anchor.methods, historical);

    /* the decision reads each value by its saved method, never relabelled to suit the product: UNIQLO
       measures length and sleeve from the centre back, so only chest is comparable — too little, no size */
    const decided = require('../api/_sizing/decision').decide(read, require('../api/_sizing/records').byId('uniqlo-e475378-sweat-pullover-hoodie-us'), { via: 'compare' });
    const byDim = Object.fromEntries(decided.dimensions.map((d) => [d.dim, d]));
    ['chestWidth', 'bodyLength', 'sleeveLength'].forEach((d) => assert.strictEqual(byDim[d].reference.method, historical[d], `${d}: read as the saved method`));
    assert.deepStrictEqual(['chestWidth', 'bodyLength', 'sleeveLength', 'shoulderWidth'].map((d) => byDim[d].status), ['compatible', 'incompatible-method', 'incompatible-method', 'missing-reference']);
    assert.strictEqual(decided.comparison, 'garment-to-garment');
    assert.strictEqual(decided.outcome, 'INSUFFICIENT_DATA');
    assert.strictEqual(decided.size, null);
    await context.close();
  }));

  await test('"Not really" hides the reference questions and saves no piece; a sweatshirt card is never filled from a hoodie', async () => {
    const context = await openContext();
    const page = await signedIn(context, 'nora@e2e.test');
    await open(page, 'fit-profile.html?for=sweatshirts');
    await page.waitForSelector('#card-sweatshirts');
    await page.check('input[name="g-sweatshirts-favorite"][value="none"]');
    assert.strictEqual(await page.isVisible('#card-sweatshirts [data-reference]'), false);
    await page.check('input[name="g-sweatshirts-zones"][value="sleeves-short"]');
    await page.check('input[name="g-sweatshirts-zones"][value="none"]');
    assert.strictEqual(await page.$eval('input[name="g-sweatshirts-zones"][value="sleeves-short"]', (n) => n.checked), false, '"None of these" and a spot rule each other out');
    await saveAndWait(page);
    const stored = await savedProfile('nora@e2e.test');
    assert.deepStrictEqual([stored.garments.sweatshirts.favorite, stored.garments.sweatshirts.anchor, stored.garments.sweatshirts.troubleZones], ['none', null, []]);
    assert.strictEqual(stored.garments.hoodies, undefined);
    /* each type's own lists: no waist sizes for a sweatshirt, no letters for jeans */
    await page.selectOption('#garment-add-select', 'jeans');
    await page.click('#garment-add');
    const sizes = await page.$$eval('#g-jeans-size option', (ns) => ns.map((n) => n.value));
    assert.ok(sizes.includes('32') && !sizes.includes('M'));
    assert.ok(!(await page.$$eval('#g-sweatshirts-size option', (ns) => ns.map((n) => n.value))).includes('32'));
    await context.close();
  });

  await test('the fit profile on a 360px phone, opened for a type: no sideways scroll, and every card control reachable', async () => {
    const context = await openContext();
    const page = await signedIn(context, 'pia@e2e.test');
    await page.setViewportSize({ width: 360, height: 740 });
    await open(page, 'fit-profile.html?for=tshirts&from=search&q=linen');
    await page.waitForSelector('#card-tshirts');
    await page.check('input[name="g-tshirts-favorite"][value="perfect"]');
    await page.click('#card-tshirts .garment-more-summary');
    const width = await page.evaluate(() => document.documentElement.scrollWidth);
    assert.ok(width <= 360, `the page is ${width}px wide on a 360px screen`);
    const offscreen = await page.$$eval('#card-tshirts input:not([type="radio"]):not([type="checkbox"]), #card-tshirts select, #card-tshirts button, #card-tshirts .choice, #profile-return a',
      (ns) => ns.filter((n) => n.offsetParent && n.getBoundingClientRect().right > 360).map((n) => n.id || n.className));
    assert.deepStrictEqual(offscreen, []);
    await context.close();
  });

  console.log('\nfrom a page on another origin');

  /* The deployment this project runs: pages on GitHub Pages, functions
     on Vercel. Every test above is same-origin, and a same-origin
     request is never preflighted — which is how a preflight that refused
     the CSRF header went unnoticed while logout, checkout and the billing
     portal were blocked from the Pages copy.

     Here the page is on PAGE_ORIGIN and the API on ORIGIN, so each call
     is a real CORS request and the browser decides for itself whether
     to send it. What this cannot show is a cross-SITE cookie. Production
     needs SameSite=None, a browser accepts that only with Secure, and
     Secure needs https, so _auth.js gives plain-http localhost Lax
     instead; it travels here only because both origins are the same
     site, 127.0.0.1. Whether a browser that blocks third-party cookies
     sends production's at all is a separate question this cannot
     answer — see "Cross-origin access" in the README. */
  await test('a signed-in logout from another origin gets past the preflight and ends the session', async () => {
    apiRequests.length = 0;
    /* no route: with one installed, Playwright would answer the
       preflights itself and this would pass whatever _cors.js said */
    const context = await openContext({ intercept: false });
    const page = await context.newPage();
    await signUpThroughTheUI(page, { name: 'Ada', email: 'ada@e2e.test', password: PASSWORD }, PAGE_ORIGIN);
    await page.waitForSelector('#panel-account:not([hidden])');

    assert.ok(apiRequests.some((r) => r.method === 'OPTIONS' && r.origin === PAGE_ORIGIN && r.status === 204),
      `no preflight from ${PAGE_ORIGIN} reached the server, so the browser was not asking it: ${JSON.stringify(apiRequests)}`);

    const session = (await context.cookies(ORIGIN)).find((c) => c.name === auth.SESSION_COOKIE && c.value);
    assert.ok(session, 'signing up from the other origin should have left the API a session cookie');
    assert.ok(await auth.readSession(session.value), 'and the server should hold that session');

    /* The note already says "check your email" from the sign-up; a
       failed logout turns it into a warning. */
    const WARNING = '#account-note.billing-note--warn:not([hidden])';
    assert.strictEqual(await page.$(WARNING), null, 'a warning was on screen before logging out');

    const before = apiRequests.length;
    await page.click('#signout-button');
    await page.waitForSelector(`#panel-choose:not([hidden]), ${WARNING}`);

    const said = await page.$eval('#account-note', (n) => (n.classList.contains('billing-note--warn') && !n.hidden ? n.textContent : ''));
    const logout = apiRequests.slice(before).find((r) => r.method === 'POST' && r.path === '/api/auth');
    assert.ok(!said && logout,
      `the logout never reached the API — the page said "${said}" and the API saw ${JSON.stringify(apiRequests.slice(before))}. ` +
      `The browser blocks a POST whose preflight does not allow ${auth.CSRF_HEADER}.`);
    assert.strictEqual(logout.origin, PAGE_ORIGIN, 'the logout has to come from the other origin, or this proves nothing');
    assert.strictEqual(logout.csrf, true, 'and has to carry the CSRF header');
    assert.strictEqual(logout.status, 200);

    assert.ok(page.url().startsWith(`${PAGE_ORIGIN}/`), `the page left its own origin: ${page.url()}`);
    assert.strictEqual(await auth.readSession(session.value), null,
      'the session must be dead on the server, not just forgotten by the browser');
    await context.close();
  });

  await test('a fit profile saved from another origin gets past the preflight, reads back after a reload, and deletes', async () => {
    apiRequests.length = 0;
    /* no route, for the same reason as the logout above */
    const context = await openContext({ intercept: false });
    const page = await context.newPage();
    await signUpThroughTheUI(page, { name: 'Ada', email: 'ada@e2e.test', password: PASSWORD }, PAGE_ORIGIN);
    await page.waitForSelector('#panel-account:not([hidden])');
    await page.click('#fit-profile-link');
    await page.waitForURL(`${PAGE_ORIGIN}/fit-profile.html`);
    await page.waitForSelector('#profile-form:not([hidden])');

    await page.fill('#measure-chest', '40');
    await addBrand(page, { brand: 'Uniqlo', category: 'hoodies', size: 'M' });
    await saveAndWait(page);

    const saved = apiRequests.filter((r) => r.method === 'POST' && r.path === '/api/fit-profile').pop();
    assert.ok(saved, `the save never reached the API: ${JSON.stringify(apiRequests)}`);
    assert.strictEqual(saved.origin, PAGE_ORIGIN, 'the save has to come from the other origin, or this proves nothing');
    assert.strictEqual(saved.csrf, true, 'and has to carry the CSRF header');
    assert.strictEqual(saved.status, 200);
    assert.strictEqual((await savedProfile('ada@e2e.test')).measurements.chest, 40);

    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#profile-form:not([hidden])');
    assert.strictEqual(await page.$eval('#measure-chest', (n) => n.value), '40');
    assert.strictEqual(await page.locator('#brand-list > .brand-row').count(), 1);
    const read = apiRequests.filter((r) => r.method === 'GET' && r.path === '/api/fit-profile').pop();
    assert.ok(read && read.origin === PAGE_ORIGIN && read.status === 200, 'read back across origins');

    await page.click('#profile-delete');
    await page.click('#delete-confirm-yes');
    await waitForDeleted(page);
    assert.strictEqual(await savedProfile('ada@e2e.test'), null);
    const deleted = apiRequests.filter((r) => r.method === 'POST' && r.path === '/api/fit-profile').pop();
    assert.ok(deleted.origin === PAGE_ORIGIN && deleted.csrf && deleted.status === 200);
    await context.close();
  });

  await browser.close();
  closeServers();
  console.log(`\n${passed} passed, ${failures.length} failed\n`);
  process.exit(failures.length ? 1 : 0);
})().catch((err) => { console.error(err); closeServers(); process.exit(1); });

/* what a selector matches, described as tag#id.class: a failed assertion on this prints a short list,
   where one on Playwright's element handles inspects the whole browser connection and can exhaust the heap */
function matched(page, selector) {
  return page.$$eval(selector, (ns) => ns.map((n) => n.tagName.toLowerCase() + (n.id ? `#${n.id}` : '')
    + (typeof n.className === 'string' && n.className.trim() ? `.${n.className.trim().split(/\s+/).join('.')}` : '')));
}
