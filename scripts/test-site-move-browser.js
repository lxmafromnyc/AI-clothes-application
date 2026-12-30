/* =========================================================
   Fynd — the move from the GitHub Pages copy to Vercel, in Chromium

   assets/site-move.js, loaded first on every page: on the Pages copy
   (https://lxmafromnyc.github.io/AI-clothes-application/) it sends the
   visit to the same page on Vercel with location.replace, its query and
   fragment kept, and carries this tab's Step 1 garment and the device's
   remembered garments once, in the fragment only. Find Fit offers them,
   checked with the existing validators, and uses nothing before the
   shopper chooses it (assets/find-fit-reference.js).

   Both production hostnames are served from this checkout: every request
   the browser makes to either is answered here (Playwright routes), the
   pages from the repository, the API by the real handlers in-process. The
   browser resolves no other name, and nothing leaves this machine. This
   is a fixture of the two sites, not the live deployment.

     * all nine pages, and the Pages root: the same path on Vercel, the
       query and fragment kept; no Pages entry left in history
     * no move on Vercel or a local server
     * #guide, #fynd-chart=… and #fynd-garment=… still taken as before
     * the Step 1 garment: carried, offered, used only after Continue;
       Not now uses nothing; with an existing fragment both arrive; a
       product garment's check asked again, never carried
     * the remembered garments: a separate offer, added without changing
       or overwriting anything held here, nothing past the closet's limit
     * malformed, oversized and crafted carries refused whole
     * an open Pages tab that hasn't reloaded keeps working (the API still
       allows the Pages origin) and moves on its next page
     * the carry never in a request: no address, referrer or body

   Usage: node scripts/test-site-move-browser.js
   ========================================================= */

'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const REPO = path.join(__dirname, '..');
const PORT = 8981;
const LOCAL = `http://127.0.0.1:${PORT}`;
const CHROME = process.env.CHROME_PATH || '/opt/pw-browsers/chromium';

const PAGES_HOST = 'lxmafromnyc.github.io';
const VERCEL_HOST = 'ai-clothes-application.vercel.app';
const PAGES = `https://${PAGES_HOST}/AI-clothes-application`;
const VERCEL = `https://${VERCEL_HOST}`;
const PAGE_FILES = ['about.html', 'account.html', 'compare.html', 'discover.html', 'find-clothes.html', 'fit-profile.html', 'index.html', 'pricing.html', 'product.html'];

process.env.AUTH_SECRET = 'site-move-secret-of-sufficient-length';
['ALLOWED_ORIGIN', 'VERCEL_URL', 'VERCEL_BRANCH_URL', 'VERCEL_PROJECT_PRODUCTION_URL', 'KV_REST_API_URL', 'UPSTASH_REDIS_REST_URL', 'OPENWEBNINJA_API_KEY', 'SERPER_API_KEY', 'SERPAPI_API_KEY']
  .forEach((key) => { delete process.env[key]; });

const store = require('../api/_store');
const users = require('../api/_users');
const auth = require('../api/_auth');
const fitProfiles = require('../api/_fit-profile');
const Schema = require('../assets/fit-profile-schema.js');
const cors = require('../api/_cors');
const chart = require('../api/_sizing/chart');
chart.setTransport(async () => { throw Object.assign(new Error('offline'), { name: 'AbortError' }); });
const Payload = require('../assets/fynd-payload.js');
const SiteMove = require('../assets/site-move.js');

const HANDLERS = {
  '/api/account': require('../api/account'),
  '/api/auth': require('../api/auth'),
  '/api/fit-profile': require('../api/fit-profile'),
  '/api/size-recommendation': require('../api/size-recommendation')
};
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.json': 'application/json' };

/* every request the browser made, and every one the handlers answered */
const seen = [];
const apiHits = [];
/* paths the Pages copy serves as it was before the move (an open tab's old document) */
const oldOnPages = new Set();
const withoutMove = (html) => html.split(/\r?\n/).filter((l) => !/assets\/site-move\.js/.test(l)).join('\n');

const quietly = async (fn) => {
  const saved = [console.warn, console.error, console.log];
  console.warn = () => {};
  console.error = () => {};
  console.log = () => {};
  try { return await fn(); } finally { [console.warn, console.error, console.log] = saved; }
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, LOCAL);
  const handler = HANDLERS[url.pathname];
  if (handler) {
    apiHits.push({ host: req.headers.host, origin: req.headers.origin || null, method: req.method, path: url.pathname + url.search });
    res.status = (code) => { res.statusCode = code; return res; };
    res.json = (payload) => { if (!res.getHeader('Content-Type')) res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(payload)); return res; };
    req.query = Object.fromEntries(url.searchParams);
    if (req.method === 'POST' || req.method === 'PUT') {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      try { req.body = raw ? JSON.parse(raw) : {}; } catch (err) { req.body = {}; }
    }
    try { await quietly(() => handler(req, res)); } catch (err) { if (!res.writableEnded) { res.statusCode = 500; res.end('{}'); } }
    if (!res.writableEnded) res.end();
    return undefined;
  }
  if (url.pathname.startsWith('/api/')) { res.statusCode = 503; res.setHeader('Content-Type', 'application/json'); return res.end('{"error":"not here"}'); }
  const rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.replace(/^\/+/, ''));
  const file = path.join(REPO, rel);
  if (!file.startsWith(REPO + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.statusCode = 404; return res.end('Not Found'); }
  res.setHeader('Content-Type', TYPES[path.extname(file)] || 'application/octet-stream');
  return res.end(fs.readFileSync(file));
});

/* one request to the local server, as the given host */
function relay(method, pathAndQuery, headers, body) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port: PORT, method, path: pathAndQuery, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    r.on('error', reject);
    if (body) r.write(body);
    r.end();
  });
}
/* requests a test holds until it says, or fails */
const holds = { check: null, checkFails: false, profile: null };
const held = () => { let release; const promise = new Promise((r) => { release = r; }); return { promise, release }; };
/* the two production hosts, answered from this checkout: Pages serves files only, under the project's path */
async function answer(route) {
  const request = route.request();
  const u = new URL(request.url());
  let p = u.pathname;
  if (u.hostname === PAGES_HOST) {
    const base = '/AI-clothes-application';
    if (p !== base && !p.startsWith(`${base}/`)) return route.fulfill({ status: 404, body: 'Not Found' });
    p = p.slice(base.length) || '/';
    if (p.startsWith('/api/')) return route.fulfill({ status: 404, contentType: 'text/html', body: 'Not Found' });
    const file = p === '/' ? '/index.html' : p;
    if (oldOnPages.has(file)) return route.fulfill({ status: 200, contentType: 'text/html', body: withoutMove(fs.readFileSync(path.join(REPO, file.slice(1)), 'utf8')) });
  }
  /* Fynd's product check (POST ?check=1) and the fit profile's read, held or failed on a test's say */
  if (u.hostname === VERCEL_HOST && p === '/api/size-recommendation' && u.searchParams.get('check') === '1') {
    if (holds.check) await holds.check.promise;
    if (holds.checkFails) return route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"unavailable"}' });
  }
  if (u.hostname === VERCEL_HOST && p === '/api/fit-profile' && request.method() === 'GET' && holds.profile) await holds.profile.promise;
  const all = await request.allHeaders();
  const headers = {};
  Object.entries(all).forEach(([k, v]) => { if (!k.startsWith(':')) headers[k] = v; });
  headers.host = u.hostname;
  const body = request.postDataBuffer();
  const out = await relay(request.method(), p + u.search, headers, body);
  const back = {};
  Object.entries(out.headers).forEach(([k, v]) => { if (!['transfer-encoding', 'connection', 'content-length', 'keep-alive'].includes(k)) back[k] = Array.isArray(v) ? v.join('\n') : String(v); });
  return route.fulfill({ status: out.status, headers: back, body: out.body });
}

let passed = 0;
const failures = [];
const ONLY = process.env.FYND_TEST_ONLY ? new RegExp(process.env.FYND_TEST_ONLY) : null;
const TEST_LIMIT_MS = 120000;
async function test(name, fn) {
  if (ONLY && !ONLY.test(name)) return;
  store.reset();
  oldOnPages.clear();
  apiHits.length = 0;
  holds.check = null;
  holds.checkFails = false;
  holds.profile = null;
  let timer;
  try {
    await Promise.race([fn(), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`timed out after ${TEST_LIMIT_MS / 1000}s`)), TEST_LIMIT_MS); })]);
    passed += 1;
    console.log(`  ok    ${name}`);
  } catch (err) {
    failures.push(name);
    console.log(`  FAIL  ${name}\n        ${err && err.message ? String(err.message).slice(0, 1500) : err}\n        ${err && err.stack ? err.stack.split('\n').find((l) => /test-site-move/.test(l)) : ''}`);
  } finally {
    clearTimeout(timer);
  }
}

/* ---------- fixtures ---------- */
const b64 = (obj) => Buffer.from(typeof obj === 'string' ? obj : JSON.stringify(obj), 'utf8').toString('base64url');
const MEASURED = { type: 'hoodies', garment: { favorite: 'perfect', line: null, anchor: { brand: 'Carhartt', size: 'L', measurements: { unit: 'cm', chestWidth: 58, bodyLength: 68, shoulderWidth: 50, sleeveLength: 62 }, construction: 'set-in' } } };
const UQ_URL = 'https://www.uniqlo.com/us/en/products/E475377-000/00';
const ZARA_URL = 'https://www.zara.com/us/en/basic-relaxed-fit-hoodie-p00761350.html';
const PRODUCT_GARMENT = { type: 'sweatshirts', garment: { favorite: 'perfect', line: null, anchor: { brand: 'UNIQLO', size: 'M', product: { url: UQ_URL } } } };
const PRODUCT_PICK = { url: UQ_URL, name: 'UNIQLO Sweatshirt', brand: 'UNIQLO', sizes: ['S', 'M', 'L'], held: { status: 'checked', text: 'held' }, recordId: null };
const item = (id, url, name, size, extra) => Object.assign({ id, url, brandId: null, code: null, recordId: null, name, brand: 'Shop', type: 'hoodies', line: null, size, savedAt: '2026-12-01T10:00:00.000Z', validatedAt: '2026-12-01T10:00:00.000Z', status: 'ok', problem: null }, extra || {});
const closetOf = (items, activeId) => ({ v: 2, activeId: activeId || (items[0] && items[0].id) || null, items, migratedFrom: null });
const CHART = (() => {
  const raw = { v: 1, kind: 'fynd-extension-chart', readAt: '2026-12-29T10:00:00.000Z', page: { url: 'https://www.shop.example/p/hoodie-1', title: 'Shop Hoodie' }, product: { name: 'Shop Hoodie', brand: 'Shop', code: null }, retailer: 'Shop', fit: null, sizes: ['S', 'M'], guide: null,
    chart: { where: 'product-page', measures: 'finished-garment', unit: 'in', title: 'Size chart', columns: ['Chest', 'Length'], rows: [{ size: 'S', values: ['20', '27'] }, { size: 'M', values: ['21', '28'] }] }, id: 'SiteMoveChartTransfer01' };
  const checked = Payload.validate(raw);
  if (checked.error) throw new Error(`fixture chart: ${checked.error}`);
  return Payload.encode(checked.payload);
})();
const GARMENT = Payload.encodeGarment('hoodies', { favorite: 'perfect', anchor: { brand: 'Owned Brand', size: 'M', measurements: { unit: 'cm', chestWidth: 58, bodyLength: 68, shoulderWidth: 50, sleeveLength: 62 } } }, 'SiteMoveGarmentXfer01');

/* ---------- helpers ---------- */
async function openContext(browser) {
  const context = await browser.newContext();
  await context.route(`https://${PAGES_HOST}/**`, answer);
  await context.route(`https://${VERCEL_HOST}/**`, answer);
  context.on('request', (r) => { seen.push({ url: r.url(), referer: r.headers().referer || '', body: r.postData() || '' }); });
  return context;
}
/* every address the tab's own frame went to, in order */
function track(page) {
  const went = [];
  page.on('framenavigated', (f) => { if (f === page.mainFrame()) went.push(f.url()); });
  return went;
}
const until = async (page, pred, what, ms) => {
  const end = Date.now() + (ms || 15000);
  while (Date.now() < end) {
    if (await pred()) return;
    await page.waitForTimeout(50);
  }
  throw new Error(`waited for ${what}; at ${page.url()}`);
};
const go = (page, url) => page.goto(url, { waitUntil: 'commit' }).catch((err) => { if (!/interrupted|ERR_ABORTED/.test(String(err && err.message))) throw err; });
/* a Pages tab with this Step 1 garment (and this device closet) kept, as an open tab from before the move holds it */
async function pagesTabWith(context, keep) {
  oldOnPages.add('/index.html');
  const page = await context.newPage();
  const went = track(page);
  await page.goto(`${PAGES}/index.html`, { waitUntil: 'domcontentloaded' });
  await page.evaluate((k) => {
    if (k.reference) sessionStorage.setItem('fynd:find-fit:reference', JSON.stringify(k.reference));
    if (k.pick) sessionStorage.setItem('fynd:find-fit:reference-pick', JSON.stringify(k.pick));
    if (k.closet) localStorage.setItem('fynd_closet_v2', JSON.stringify(k.closet));
  }, keep);
  oldOnPages.clear();
  return { page, went };
}
/* signed in to Fynd on Vercel, with garments saved on the fit profile or none */
async function signedIn(context, withSaved) {
  const { user } = await users.create({ email: `shopper-${Date.now()}@site-move.test`, emailVerified: true });
  if (withSaved) {
    const profile = Schema.empty();
    profile.garments.hoodies = Object.assign(Schema.emptyGarment('hoodies'), { favorite: 'perfect', line: 'men', anchor: { brand: 'Saved Brand', size: 'L', measurements: { unit: 'cm', chestWidth: 58, bodyLength: 68, shoulderWidth: 50, sleeveLength: 62 } } });
    const saved = await fitProfiles.save(user.id, profile);
    assert.deepStrictEqual(saved.errors, [], 'the fixture profile saves');
  }
  const token = await auth.issueSession(user.id, { epoch: Number(user.sessionEpoch || 0) });
  await context.addCookies([{ name: 'fynd_session', value: token, url: VERCEL, secure: true, httpOnly: true, sameSite: 'Lax' }]);
}
const onVercel = (page) => page.url().startsWith(`${VERCEL}/`);
const carryBox = (page) => page.$('#ffr-carry');
const stash = (page) => page.evaluate(() => sessionStorage.getItem('fynd:find-fit:carry'));
const current = (page) => page.evaluate(() => (window.FindFitReference ? window.FindFitReference.current() : 'no module'));
const closetHere = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('fynd_closet_v2') || 'null'));
async function arriveAtFindFit(page) {
  await until(page, async () => onVercel(page) && /\/index\.html/.test(page.url()), 'Find Fit on Vercel');
  await page.waitForSelector('#ff-reference', { state: 'attached' });
  await page.waitForFunction(() => Boolean(window.FindFitReference));
}

(async () => {
  let chromium;
  try { chromium = require(process.env.PLAYWRIGHT_PATH || 'playwright').chromium; } catch (err) {
    console.log('Playwright is not installed: npm ci && npx playwright install chromium');
    console.log('\n0 passed, 1 failed');
    process.exit(1);
  }
  await new Promise((resolve) => server.listen(PORT, '127.0.0.1', resolve));
  let browser;
  try {
    browser = await chromium.launch({ executablePath: fs.existsSync(CHROME) ? CHROME : undefined, args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
  } catch (err) {
    console.log(`Chromium did not launch: ${err && err.message}`);
    console.log('\n0 passed, 1 failed');
    server.close();
    process.exit(1);
  }
  console.log('site move: GitHub Pages copy → Vercel, in Chromium (both hosts served from this checkout)');

  await test('every page loads assets/site-move.js as its first script, and the mapping is the same path on Vercel', () => {
    PAGE_FILES.forEach((f) => {
      const html = fs.readFileSync(path.join(REPO, f), 'utf8');
      const first = html.match(/<script\b[^>]*>/i);
      assert.ok(first && /src="assets\/site-move\.js"/.test(first[0]), `${f}: the move is its first script`);
      assert.strictEqual((html.match(/<script src="assets\/site-move\.js"><\/script>/g) || []).length, 1, `${f}: loaded once`);
    });
    const at = (u) => { const x = new URL(u); return { hostname: x.hostname, protocol: x.protocol, pathname: x.pathname, search: x.search, hash: x.hash }; };
    assert.strictEqual(SiteMove.targetFor(at(`${PAGES}/`)), `${VERCEL}/`);
    assert.strictEqual(SiteMove.targetFor(at(`https://${PAGES_HOST}/AI-clothes-application`)), `${VERCEL}/`);
    assert.strictEqual(SiteMove.targetFor(at(`${PAGES}/pricing.html?checkout=success&x=1`)), `${VERCEL}/pricing.html?checkout=success&x=1`);
    /* another project on the same host, the user's root, Vercel itself and a local server: none moved */
    ['https://lxmafromnyc.github.io/', 'https://lxmafromnyc.github.io/other-project/', `${VERCEL}/index.html`, `${LOCAL}/index.html`, 'http://localhost:8000/index.html']
      .forEach((u) => assert.strictEqual(SiteMove.targetFor(at(u)), null, u));
    /* the API still allows the Pages origin, for tabs open from before the move */
    assert.strictEqual(cors.isAllowed({ headers: { host: VERCEL_HOST, origin: `https://${PAGES_HOST}` } }, `https://${PAGES_HOST}`), true);
  });

  await test('all nine pages and the Pages root: the same page on Vercel, the query and fragment kept as they were', async () => {
    const context = await openContext(browser);
    for (const f of PAGE_FILES.concat([''])) {
      const page = await context.newPage();
      const went = track(page);
      const query = '?from=pages&x=a%20b';
      await go(page, `${PAGES}/${f}${query}#keep-this`);
      const want = `${VERCEL}/${f}${query}#keep-this`;
      await until(page, async () => went.includes(want), `${want} (went ${went.join(' → ')})`);
      const pagesSeen = went.filter((u) => u.startsWith(`https://${PAGES_HOST}`));
      assert.ok(pagesSeen.length <= 1, `${f}: the Pages page itself at most once`);
      if (f === 'discover.html') await until(page, async () => page.url().startsWith(`${VERCEL}/index.html`), 'discover → index on Vercel');
      else { await page.waitForTimeout(300); assert.strictEqual(page.url(), want, `${f}: stays where it landed`); }
      await page.close();
    }
    await context.close();
  });

  await test('no move on Vercel or a local server: one navigation each, nothing replaced', async () => {
    const context = await openContext(browser);
    for (const u of [`${VERCEL}/index.html?x=1#keep`, `${VERCEL}/pricing.html`, `${LOCAL}/index.html#keep`]) {
      const page = await context.newPage();
      const went = track(page);
      await page.goto(u, { waitUntil: 'load' });
      await page.waitForTimeout(800);
      assert.deepStrictEqual(went, [u], u);
      await page.close();
    }
    await context.close();
  });

  await test('location.replace: the Pages address is not left in the tab’s history', async () => {
    const context = await openContext(browser);
    const page = await context.newPage();
    await page.goto(`${VERCEL}/about.html`, { waitUntil: 'domcontentloaded' });
    await go(page, `${PAGES}/pricing.html?checkout=success`);
    await until(page, async () => page.url() === `${VERCEL}/pricing.html?checkout=success`, 'pricing on Vercel');
    await page.waitForLoadState('domcontentloaded');
    /* the tab's own history, as Chrome keeps it (a new tab starts with about:blank) */
    const cdp = await context.newCDPSession(page);
    const entries = (await cdp.send('Page.getNavigationHistory')).entries.map((e) => e.url).filter((u) => u !== 'about:blank');
    assert.deepStrictEqual(entries, [`${VERCEL}/about.html`, `${VERCEL}/pricing.html?checkout=success`], 'Vercel about, then Vercel pricing: no Pages entry between');
    await page.goBack({ waitUntil: 'domcontentloaded' });
    assert.strictEqual(page.url(), `${VERCEL}/about.html`, 'Back returns to the page before, never to the Pages copy');
    await context.close();
  });

  await test('supported fragments still taken: #guide, #fynd-chart=… and #fynd-garment=… arrive on Vercel and do what they did', async () => {
    const context = await openContext(browser);
    let page = await context.newPage();
    await go(page, `${PAGES}/index.html#guide`);
    await until(page, async () => page.url().startsWith(`${VERCEL}/fit-profile.html`), '#guide → the fit profile on Vercel');
    await page.close();

    page = await context.newPage();
    await go(page, `${PAGES}/index.html#fynd-chart=${CHART}`);
    await arriveAtFindFit(page);
    await page.waitForFunction(() => window.FindFitItem && window.FindFitItem.state() !== 'none' && window.FindFitItem.state() !== 'loading');
    assert.strictEqual(new URL(page.url()).hash, '', 'the chart taken out of the address, as before');
    assert.ok((await page.textContent('#ffi-head')).includes('Shop Hoodie'), 'the product from the extension is the item');
    await page.close();

    page = await context.newPage();
    await go(page, `${PAGES}/index.html#fynd-garment=${GARMENT}`);
    await arriveAtFindFit(page);
    await page.waitForSelector('#ffr-incoming .ffr-incoming-use');
    assert.strictEqual(await current(page), null, 'offered, not used');
    await page.close();
    await context.close();
  });

  await test('the Step 1 garment: carried, offered, and used only after Continue — exactly as it was', async () => {
    const context = await openContext(browser);
    const { page } = await pagesTabWith(context, { reference: MEASURED });
    await page.reload({ waitUntil: 'commit' }).catch(() => {});
    await arriveAtFindFit(page);
    await page.waitForSelector('#ffr-carry .ffr-carry-use');
    assert.strictEqual(new URL(page.url()).hash, '', 'the carry is out of the address at once');
    assert.strictEqual(await current(page), null, 'nothing used before the shopper chooses');
    assert.strictEqual(await page.evaluate(() => sessionStorage.getItem('fynd:find-fit:reference')), null, 'nor kept as this visit’s garment');
    const box = await page.textContent('#ffr-carry');
    assert.ok(/From Fynd’s previous address/.test(box) && /Carhartt/.test(box) && /Size L/.test(box) && /isn’t used until you choose it/.test(box), box);
    assert.ok(!(await page.$('#ffr-carry .ffr-carry-import')), 'no closet offer: none was carried');
    await page.click('#ffr-carry .ffr-carry-use');
    await page.waitForFunction(() => window.FindFitReference.current() !== null);
    const used = await current(page);
    assert.strictEqual(used.type, 'hoodies');
    assert.strictEqual(used.garment.anchor.brand, 'Carhartt');
    assert.strictEqual(used.garment.anchor.size, 'L');
    assert.deepStrictEqual(used.garment.anchor.measurements, MEASURED.garment.anchor.measurements);
    assert.strictEqual(await stash(page), null, 'the carry is gone once used');
    assert.ok(!(await carryBox(page)), 'and no longer offered');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.FindFitReference && window.FindFitReference.current() !== null);
    assert.ok(!(await carryBox(page)), 'a reload keeps the garment and offers nothing again');
    await context.close();
  });

  await test('Not now: nothing used, and nothing offered again', async () => {
    const context = await openContext(browser);
    const { page } = await pagesTabWith(context, { reference: MEASURED });
    await page.reload({ waitUntil: 'commit' }).catch(() => {});
    await arriveAtFindFit(page);
    await page.waitForSelector('#ffr-carry .ffr-carry-dismiss');
    await page.click('#ffr-carry .ffr-carry-dismiss');
    await page.waitForFunction(() => !document.getElementById('ffr-carry'));
    assert.strictEqual(await current(page), null);
    assert.strictEqual(await stash(page), null);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => Boolean(window.FindFitReference));
    await page.waitForTimeout(300);
    assert.ok(!(await carryBox(page)));
    assert.strictEqual(await current(page), null);
    await context.close();
  });

  await test('with an existing fragment: the extension’s chart and the carried garment both arrive', async () => {
    const context = await openContext(browser);
    const { page } = await pagesTabWith(context, { reference: MEASURED });
    /* another address (a fragment alone would not load the page again) */
    await go(page, `${PAGES}/index.html?from=open-tab#fynd-chart=${CHART}`);
    await arriveAtFindFit(page);
    await page.waitForFunction(() => window.FindFitItem && !['none', 'loading'].includes(window.FindFitItem.state()));
    await page.waitForSelector('#ffr-carry .ffr-carry-use');
    assert.ok((await page.textContent('#ffi-head')).includes('Shop Hoodie'), 'the chart’s product is the item');
    assert.strictEqual(new URL(page.url()).hash, '', 'both out of the address');
    assert.strictEqual(await current(page), null, 'the garment still waits for the shopper');
    await page.click('#ffr-carry .ffr-carry-use');
    await page.waitForFunction(() => window.FindFitReference.current() !== null);
    await context.close();
  });

  await test('a product garment: nothing changes until Fynd confirms the exact product and size; then Fynd’s own answer, never the carried one', async () => {
    const context = await openContext(browser);
    const { page } = await pagesTabWith(context, { reference: PRODUCT_GARMENT, pick: PRODUCT_PICK });
    holds.check = held();
    await page.reload({ waitUntil: 'commit' }).catch(() => {});
    await arriveAtFindFit(page);
    await page.waitForSelector('#ffr-carry .ffr-carry-use');
    assert.ok((await page.textContent('#ffr-carry')).includes('UNIQLO Sweatshirt'), 'named as its card named it');
    await page.click('#ffr-carry .ffr-carry-use');
    await page.waitForSelector('#ffr-carry .ffr-carry-checking');
    assert.ok(!(await page.$('#ffr-carry .ffr-carry-use')), 'no second Continue while it is checked');
    await page.waitForTimeout(300);
    assert.strictEqual(await current(page), null, 'not this visit’s garment while Fynd is asked');
    assert.strictEqual(await page.evaluate(() => sessionStorage.getItem('fynd:find-fit:reference')), null);
    holds.check.release();
    await page.waitForFunction(() => window.FindFitReference.current() !== null);
    assert.ok(apiHits.some((h) => /check=1/.test(h.path) && h.method === 'POST'), 'Fynd’s own check was asked');
    assert.strictEqual((await current(page)).garment.anchor.product.url, UQ_URL);
    assert.strictEqual((await current(page)).garment.anchor.size, 'M');
    const kept = await page.evaluate(() => JSON.parse(sessionStorage.getItem('fynd:find-fit:reference-pick')));
    assert.ok(kept.held && typeof kept.held.status === 'string', 'what Fynd holds is the check’s own answer');
    assert.ok(Array.isArray(kept.sizes) && kept.sizes.includes('M'), 'the sizes are the record’s, as Fynd lists them');
    assert.strictEqual(kept.recordId, null, 'no record id taken from anywhere but Fynd’s lookup');
    assert.strictEqual(await stash(page), null);
    await context.close();
  });

  await test('a product garment Fynd can’t confirm in that size: not restored, the garment here unchanged, and said so', async () => {
    const context = await openContext(browser);
    const mine = { type: 'hoodies', garment: { favorite: 'perfect', line: null, anchor: { brand: 'MineBrand', size: 'S', measurements: { unit: 'cm', chestWidth: 50, bodyLength: 60, shoulderWidth: 40, sleeveLength: 55 }, construction: 'set-in' } } };
    const page = await context.newPage();
    await page.goto(`${VERCEL}/about.html`, { waitUntil: 'domcontentloaded' });
    await page.evaluate((v) => sessionStorage.setItem('fynd:find-fit:reference', JSON.stringify(v)), mine);
    const before = await page.evaluate(() => sessionStorage.getItem('fynd:find-fit:reference'));
    /* Zara's record lists S to XXL: no 3XL */
    const zara = { type: 'hoodies', garment: { favorite: 'perfect', line: null, anchor: { brand: 'Zara', size: '3XL', product: { url: ZARA_URL } } } };
    await page.goto(`${VERCEL}/index.html#fynd-carry=${b64({ k: 'fynd-carry', v: 1, reference: zara, pick: { url: ZARA_URL, name: 'Basic relaxed fit hoodie', brand: 'Zara' }, closet: [] })}`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#ffr-carry .ffr-carry-use');
    await page.click('#ffr-carry .ffr-carry-use');
    await page.waitForSelector('#ffr-carry .ffr-carry-note');
    assert.ok(/couldn’t be restored: that size isn’t listed/.test(await page.textContent('#ffr-carry .ffr-carry-note')), await page.textContent('#ffr-carry'));
    assert.ok(/The garment you have here is unchanged/.test(await page.textContent('#ffr-carry .ffr-carry-note')));
    assert.strictEqual(await page.evaluate(() => sessionStorage.getItem('fynd:find-fit:reference')), before, 'the garment in use exactly as it was');
    assert.strictEqual(await stash(page), null, 'and the carry gone: it can’t be restored');
    /* a product Fynd holds no record of: no size list to confirm it by */
    const shop = { type: 'hoodies', garment: { favorite: 'perfect', line: null, anchor: { brand: 'Shop', size: 'M', product: { url: 'https://www.shop.example/p/hoodie-9' } } } };
    /* another address (a fragment alone would not load the page again) */
    await page.goto(`${VERCEL}/index.html?again=1#fynd-carry=${b64({ k: 'fynd-carry', v: 1, reference: shop, pick: null, closet: [] })}`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#ffr-carry .ffr-carry-use');
    await page.click('#ffr-carry .ffr-carry-use');
    await page.waitForSelector('#ffr-carry .ffr-carry-note');
    assert.ok(/couldn’t be restored: Fynd holds no size list/.test(await page.textContent('#ffr-carry .ffr-carry-note')), await page.textContent('#ffr-carry'));
    assert.strictEqual(await page.evaluate(() => sessionStorage.getItem('fynd:find-fit:reference')), before);
    await context.close();
  });

  await test('Fynd unreachable while checking a product garment: nothing changes, and Continue can be tried again', async () => {
    const context = await openContext(browser);
    holds.checkFails = true;
    const page = await context.newPage();
    await page.goto(`${VERCEL}/index.html#fynd-carry=${b64({ k: 'fynd-carry', v: 1, reference: PRODUCT_GARMENT, pick: null, closet: [] })}`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#ffr-carry .ffr-carry-use');
    await page.click('#ffr-carry .ffr-carry-use');
    await page.waitForSelector('#ffr-carry .ffr-carry-note');
    assert.ok(/couldn’t be reached/.test(await page.textContent('#ffr-carry .ffr-carry-note')));
    assert.strictEqual(await current(page), null);
    assert.ok(await stash(page), 'still carried');
    holds.checkFails = false;
    await page.click('#ffr-carry .ffr-carry-use');
    await page.waitForFunction(() => window.FindFitReference.current() !== null);
    await context.close();
  });

  await test('a late answer never replaces a garment the shopper chose meanwhile', async () => {
    const context = await openContext(browser);
    holds.check = held();
    const page = await context.newPage();
    await page.goto(`${VERCEL}/index.html#fynd-carry=${b64({ k: 'fynd-carry', v: 1, reference: PRODUCT_GARMENT, pick: null, closet: [] })}`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#ffr-carry .ffr-carry-use');
    await page.click('#ffr-carry .ffr-carry-use');
    await page.waitForSelector('#ffr-carry .ffr-carry-checking');
    /* meanwhile: a garment from the extension, chosen with its own Use this garment */
    await page.evaluate((g) => { window.location.hash = `#fynd-garment=${g}`; }, GARMENT);
    await page.waitForSelector('#ffr-incoming .ffr-incoming-use');
    await page.click('#ffr-incoming .ffr-incoming-use');
    await page.waitForFunction(() => window.FindFitReference.current() !== null);
    holds.check.release();
    await page.waitForSelector('#ffr-carry .ffr-carry-note');
    assert.ok(/You chose another garment/.test(await page.textContent('#ffr-carry .ffr-carry-note')));
    const used = await current(page);
    assert.strictEqual(used.garment.anchor.brand, 'Owned Brand', 'the shopper’s choice stays');
    assert.ok(!used.garment.anchor.product, 'not the carried product');
    assert.strictEqual(await stash(page), null);
    await context.close();
  });

  await test('signed in, the fit profile still loading: nothing offered until it is known; with saved garments it is shown and not used', async () => {
    const context = await openContext(browser);
    await signedIn(context, true);
    holds.profile = held();
    const page = await context.newPage();
    await page.goto(`${VERCEL}/index.html#fynd-carry=${b64({ k: 'fynd-carry', v: 1, reference: MEASURED, pick: null, closet: [] })}`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => Boolean(window.FindFitReference));
    await until(page, async () => apiHits.some((h) => h.path.startsWith('/api/account')), 'the account asked');
    await page.waitForTimeout(500);
    assert.ok(!(await carryBox(page)), 'no offer while the profile is read');
    assert.ok(await stash(page), 'still carried');
    holds.profile.release();
    await page.waitForSelector('#ffr-carry');
    assert.ok(/isn’t used here/.test(await page.textContent('#ffr-carry')), await page.textContent('#ffr-carry'));
    assert.ok(!(await page.$('#ffr-carry .ffr-carry-use')), 'no Continue over the profile’s own garments');
    const choice = await page.evaluate(() => window.FindFitReference.choice());
    assert.strictEqual(choice.source, 'saved', 'the saved garment is the one in use');
    await context.close();
  });

  await test('signed in with no saved garments: Continue only once the profile is known, and the carried garment then used', async () => {
    const context = await openContext(browser);
    await signedIn(context, false);
    holds.profile = held();
    const page = await context.newPage();
    await page.goto(`${VERCEL}/index.html#fynd-carry=${b64({ k: 'fynd-carry', v: 1, reference: MEASURED, pick: null, closet: [] })}`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => Boolean(window.FindFitReference));
    await page.waitForTimeout(500);
    assert.ok(!(await page.$('#ffr-carry .ffr-carry-use')), 'no Continue before the profile answers');
    holds.profile.release();
    await page.waitForSelector('#ffr-carry .ffr-carry-use');
    await page.click('#ffr-carry .ffr-carry-use');
    await page.waitForFunction(() => window.FindFitReference.current() !== null);
    const choice = await page.evaluate(() => window.FindFitReference.choice());
    assert.strictEqual(choice.source, 'visit');
    assert.strictEqual(choice.garment.anchor.brand, 'Carhartt');
    await context.close();
  });

  await test('consumed once: after Continue, another page and back offers nothing, nor does a new tab', async () => {
    const context = await openContext(browser);
    const { page } = await pagesTabWith(context, { reference: MEASURED });
    await page.reload({ waitUntil: 'commit' }).catch(() => {});
    await arriveAtFindFit(page);
    await page.waitForSelector('#ffr-carry .ffr-carry-use');
    await page.click('#ffr-carry .ffr-carry-use');
    await page.waitForFunction(() => window.FindFitReference.current() !== null);
    await page.goto(`${VERCEL}/fit-profile.html`, { waitUntil: 'domcontentloaded' });
    await page.goto(`${VERCEL}/index.html`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.FindFitReference && window.FindFitReference.current() !== null);
    await page.waitForTimeout(300);
    assert.ok(!(await carryBox(page)));
    const other = await context.newPage();
    await other.goto(`${VERCEL}/index.html`, { waitUntil: 'domcontentloaded' });
    await other.waitForFunction(() => Boolean(window.FindFitReference));
    await other.waitForTimeout(300);
    assert.ok(!(await carryBox(other)));
    await context.close();
  });

  await test('Not now over a garment already in use here: that garment exactly as it was', async () => {
    const context = await openContext(browser);
    const page = await context.newPage();
    const mine = { type: 'hoodies', garment: { favorite: 'perfect', line: null, anchor: { brand: 'MineBrand', size: 'S', measurements: { unit: 'cm', chestWidth: 50, bodyLength: 60, shoulderWidth: 40, sleeveLength: 55 }, construction: 'set-in' } } };
    await page.goto(`${VERCEL}/about.html`, { waitUntil: 'domcontentloaded' });
    await page.evaluate((v) => sessionStorage.setItem('fynd:find-fit:reference', JSON.stringify(v)), mine);
    await page.goto(`${VERCEL}/index.html#fynd-carry=${b64({ k: 'fynd-carry', v: 1, reference: MEASURED, pick: null, closet: [] })}`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#ffr-carry .ffr-carry-dismiss');
    const before = await page.evaluate(() => sessionStorage.getItem('fynd:find-fit:reference'));
    await page.click('#ffr-carry .ffr-carry-dismiss');
    await page.waitForFunction(() => !document.getElementById('ffr-carry'));
    assert.strictEqual(await page.evaluate(() => sessionStorage.getItem('fynd:find-fit:reference')), before);
    assert.strictEqual((await current(page)).garment.anchor.brand, 'MineBrand');
    assert.strictEqual(await stash(page), null);
    await context.close();
  });

  await test('a refused carry arriving on another page: kept unread until Find Fit, then removed, never shown later', async () => {
    const context = await openContext(browser);
    const page = await context.newPage();
    await page.goto(`${VERCEL}/fit-profile.html#fynd-carry=${b64({ k: 'fynd-carry', v: 1, reference: MEASURED, pick: null, closet: [], extra: 1 })}`, { waitUntil: 'domcontentloaded' });
    assert.ok(await stash(page), 'site-move.js only moves it: Find Fit is what reads it');
    await page.goto(`${VERCEL}/index.html`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => Boolean(window.FindFitReference));
    await page.waitForTimeout(300);
    assert.ok(!(await carryBox(page)));
    assert.strictEqual(await stash(page), null, 'removed once read and refused');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => Boolean(window.FindFitReference));
    await page.waitForTimeout(300);
    assert.ok(!(await carryBox(page)));
    await context.close();
  });

  await test('accept the garment, decline the closet: only the garment changes, the closet byte for byte as it was', async () => {
    const context = await openContext(browser);
    const here = item('g_here0001', 'https://www.shop.example/p/a', 'Held here', 'M');
    const seed = await context.newPage();
    await seed.goto(`${VERCEL}/about.html`, { waitUntil: 'domcontentloaded' });
    await seed.evaluate((c) => localStorage.setItem('fynd_closet_v2', JSON.stringify(c)), closetOf([here]));
    await seed.close();
    const { page } = await pagesTabWith(context, { reference: MEASURED, closet: closetOf([item('g_pages0002', 'https://www.shop.example/p/b', 'Another hoodie', 'L')]) });
    await page.reload({ waitUntil: 'commit' }).catch(() => {});
    await arriveAtFindFit(page);
    await page.waitForSelector('#ffr-carry .ffr-carry-use');
    const before = await page.evaluate(() => localStorage.getItem('fynd_closet_v2'));
    await page.click('#ffr-carry .ffr-carry-use');
    await page.waitForFunction(() => window.FindFitReference.current() !== null);
    assert.ok(await stash(page), 'the closet offer still waits');
    await page.click('#ffr-carry .ffr-carry-import-dismiss');
    await page.waitForFunction(() => !document.getElementById('ffr-carry'));
    assert.strictEqual(await page.evaluate(() => localStorage.getItem('fynd_closet_v2')), before, 'the closet untouched');
    assert.strictEqual((await current(page)).garment.anchor.brand, 'Carhartt');
    assert.strictEqual(await stash(page), null);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.FindFitReference && window.FindFitReference.current() !== null);
    await page.waitForTimeout(300);
    assert.ok(!(await carryBox(page)), 'not offered again');
    await context.close();
  });

  await test('into an empty closet: the garments added, none made the default, and none used on a later visit', async () => {
    const context = await openContext(browser);
    const a = item('g_pages0011', 'https://www.shop.example/p/c', 'First from Pages', 'M');
    const b = item('g_pages0012', 'https://www.shop.example/p/d', 'Second from Pages', 'L');
    const { page } = await pagesTabWith(context, { closet: closetOf([a, b], 'g_pages0012') });
    await page.reload({ waitUntil: 'commit' }).catch(() => {});
    await arriveAtFindFit(page);
    await page.waitForSelector('#ffr-carry .ffr-carry-import');
    assert.ok(/none is made your default/.test(await page.textContent('#ffr-carry .ffr-carry-closet')));
    await page.click('#ffr-carry .ffr-carry-import');
    await page.waitForSelector('#ffr-carry .ffr-carry-note');
    const c = await closetHere(page);
    assert.deepStrictEqual(c.items.map((i) => i.id), ['g_pages0011', 'g_pages0012']);
    assert.strictEqual(c.activeId, null, 'no default chosen for the shopper');
    assert.strictEqual(await current(page), null, 'nothing in use');
    const later = await context.newPage();
    await later.goto(`${VERCEL}/index.html`, { waitUntil: 'domcontentloaded' });
    await later.waitForFunction(() => Boolean(window.FindFitReference));
    await later.waitForTimeout(800);
    assert.strictEqual(await current(later), null, 'a later visit restores nothing by itself');
    assert.strictEqual(await later.evaluate(() => window.FindFitReference.remembered()), null);
    /* (the old Pages document, in setting this up, restored its own default as it always did: not Vercel's doing) */
    const fromVercel = apiHits.filter((h) => h.origin !== `https://${PAGES_HOST}`);
    assert.ok(!fromVercel.some((h) => /check=1/.test(h.path)), `and checks nothing by itself: ${JSON.stringify(fromVercel.filter((h) => /size-recommendation/.test(h.path)))}`);
    await context.close();
  });

  await test('what had no room is said: garments left out of the carry, and a garment that couldn’t come at all', async () => {
    /* the encoder keeps the garment and leaves remembered garments out first, saying how many */
    const long = (n) => item(`g_long000${n}`, `https://www.shop.example/p/${'x'.repeat(1900)}${n}`, 'n'.repeat(480), 'M', { brand: 'b'.repeat(190), problem: null });
    const ref = { type: 'hoodies', garment: { favorite: 'perfect', line: null, anchor: { brand: 'B', size: 'M', product: { url: `https://www.shop.example/p/${'r'.repeat(1900)}`, name: 'q'.repeat(4000) } } } };
    const text = SiteMove.encode({ k: 'fynd-carry', v: 1, reference: ref, pick: null, closet: [long(1), long(2), long(3), long(4)].slice(0, 3) });
    const back = JSON.parse(Buffer.from(text, 'base64url').toString('utf8'));
    assert.ok(text.length <= SiteMove.MAX_CARRY);
    assert.ok(back.omitted && back.omitted.closet >= 1, 'some remembered garments left out');
    assert.ok(back.reference && !back.omitted.reference, 'the garment kept while garments are left out');
    assert.strictEqual(back.closet.length + back.omitted.closet, 3, 'every remembered garment counted');
    const huge = SiteMove.encode({ k: 'fynd-carry', v: 1, reference: { type: 'hoodies', garment: { anchor: { size: 'M', brand: 'z'.repeat(30000) } } }, pick: null, closet: [] });
    assert.deepStrictEqual(JSON.parse(Buffer.from(huge, 'base64url').toString('utf8')).omitted, { reference: true });

    const context = await openContext(browser);
    let page = await context.newPage();
    await page.goto(`${VERCEL}/index.html#fynd-carry=${b64({ k: 'fynd-carry', v: 1, reference: MEASURED, pick: null, closet: [item('g_kept0001', 'https://www.shop.example/p/k', 'Kept one', 'M')], omitted: { closet: 2 } })}`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#ffr-carry .ffr-carry-import');
    const said = await page.textContent('#ffr-carry');
    assert.ok(/2 more garments remembered there couldn’t be carried over/.test(said) && /only this one can be added/.test(said), said);
    assert.ok(await page.$('#ffr-carry .ffr-carry-use'), 'the garment still offered on its own');
    await page.close();

    page = await context.newPage();
    await page.goto(`${VERCEL}/index.html#fynd-carry=${b64({ k: 'fynd-carry', v: 1, reference: null, pick: null, closet: [], omitted: { reference: true, closet: 3 } })}`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#ffr-carry .ffr-carry-omitted-dismiss');
    const told = await page.textContent('#ffr-carry');
    assert.ok(/The garment you chose on Fynd’s GitHub Pages address couldn’t be carried over/.test(told) && /3 garments remembered/.test(told), told);
    assert.ok(!(await page.$('#ffr-carry .ffr-carry-use')) && !(await page.$('#ffr-carry .ffr-carry-import')), 'nothing to accept');
    await page.click('#ffr-carry .ffr-carry-omitted-dismiss');
    await page.waitForFunction(() => !document.getElementById('ffr-carry'));
    assert.strictEqual(await stash(page), null);
    await page.close();

    /* an omission that doesn't add up is refused like anything else malformed */
    page = await context.newPage();
    await page.goto(`${VERCEL}/index.html#fynd-carry=${b64({ k: 'fynd-carry', v: 1, reference: MEASURED, pick: null, closet: [item('g_kept0002', 'https://www.shop.example/p/k2', 'x', 'M')], omitted: { closet: 3 } })}`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => Boolean(window.FindFitReference));
    await page.waitForTimeout(300);
    assert.ok(!(await carryBox(page)));
    assert.strictEqual(await stash(page), null);
    await context.close();
  });

  await test('the remembered garments: a separate offer, added without changing anything held here', async () => {
    const context = await openContext(browser);
    const here = item('g_here0001', 'https://www.shop.example/p/a', 'Held here', 'M');
    const seed = await context.newPage();
    await seed.goto(`${VERCEL}/about.html`, { waitUntil: 'domcontentloaded' });
    await seed.evaluate((c) => localStorage.setItem('fynd_closet_v2', JSON.stringify(c)), closetOf([here]));
    await seed.close();
    const twin = item('g_pages0001', 'https://www.shop.example/p/a', 'The same garment, named on Pages', 'M');
    const other = item('g_pages0002', 'https://www.shop.example/p/b', 'Another hoodie', 'L');
    const { page } = await pagesTabWith(context, { reference: MEASURED, closet: closetOf([twin, other]) });
    await page.reload({ waitUntil: 'commit' }).catch(() => {});
    await arriveAtFindFit(page);
    await page.waitForSelector('#ffr-carry .ffr-carry-import');
    const said = await page.textContent('#ffr-carry .ffr-carry-closet');
    assert.ok(/a garment/.test(said) && /Another hoodie/.test(said) && !/named on Pages/.test(said), `only the one not held here: ${said}`);
    assert.ok(/Nothing already here is changed/.test(said), said);
    /* continuing with the garment adds nothing to the closet */
    await page.click('#ffr-carry .ffr-carry-use');
    await page.waitForFunction(() => window.FindFitReference.current() !== null);
    let c = await closetHere(page);
    assert.deepStrictEqual(c.items.map((i) => i.id), ['g_here0001'], 'the closet untouched by Continue');
    await page.waitForSelector('#ffr-carry .ffr-carry-import');
    const beforeImport = await closetHere(page);
    await page.click('#ffr-carry .ffr-carry-import');
    await page.waitForSelector('#ffr-carry .ffr-carry-note');
    c = await closetHere(page);
    assert.deepStrictEqual(c.items[0], beforeImport.items[0], 'the garment held here never overwritten, field for field');
    assert.deepStrictEqual(c.items.map((i) => i.id), ['g_here0001', 'g_pages0002'], 'the one new garment added after those held');
    const held = c.items[0];
    ['id', 'url', 'name', 'brand', 'type', 'size', 'savedAt'].forEach((k) => assert.strictEqual(held[k], here[k], `held item's ${k} unchanged`));
    assert.strictEqual(c.activeId, 'g_here0001', 'the default unchanged');
    const added = c.items[1];
    assert.strictEqual(added.validatedAt, null, 'never said to be checked here');
    assert.strictEqual(added.status, null);
    assert.ok(/Added 1 garment/.test(await page.textContent('#ffr-carry .ffr-carry-note')));
    assert.strictEqual(await stash(page), null);
    await context.close();
  });

  await test('a full closet here: nothing added, nothing overwritten, and said so', async () => {
    const context = await openContext(browser);
    const mine = [1, 2, 3].map((n) => item(`g_here000${n}`, `https://www.shop.example/p/h${n}`, `Mine ${n}`, 'M'));
    const seed = await context.newPage();
    await seed.goto(`${VERCEL}/about.html`, { waitUntil: 'domcontentloaded' });
    await seed.evaluate((c) => localStorage.setItem('fynd_closet_v2', JSON.stringify(c)), closetOf(mine, 'g_here0002'));
    await seed.close();
    const { page } = await pagesTabWith(context, { closet: closetOf([item('g_pages0009', 'https://www.shop.example/p/z', 'From Pages', 'S')]) });
    await page.reload({ waitUntil: 'commit' }).catch(() => {});
    await arriveAtFindFit(page);
    await page.waitForSelector('#ffr-carry .ffr-carry-import');
    assert.ok(!(await page.$('#ffr-carry .ffr-carry-use')), 'no garment carried, none offered');
    await page.click('#ffr-carry .ffr-carry-import');
    await page.waitForSelector('#ffr-carry .ffr-carry-note');
    assert.ok(/couldn’t be added/.test(await page.textContent('#ffr-carry .ffr-carry-note')));
    const c = await closetHere(page);
    assert.deepStrictEqual(c.items.map((i) => i.id), ['g_here0001', 'g_here0002', 'g_here0003']);
    assert.strictEqual(c.activeId, 'g_here0002');
    await context.close();
  });

  await test('malformed, oversized and crafted carries are refused whole: nothing offered, kept or used', async () => {
    const context = await openContext(browser);
    const good = { k: 'fynd-carry', v: 1, reference: MEASURED, pick: null, closet: [] };
    const cases = {
      'not base64 JSON': b64('not json at all'),
      'invalid UTF-8': Buffer.from([0xff, 0xfe, 0xfd]).toString('base64url'),
      'oversized': 'A'.repeat(SiteMove.MAX_CARRY + 1),
      'another kind': b64(Object.assign({}, good, { k: 'something-else' })),
      'an unknown field': b64(Object.assign({}, good, { extra: true })),
      'a kind the engine doesn’t compare': b64(Object.assign({}, good, { reference: { type: 'jeans', garment: MEASURED.garment } })),
      'a garment the validator refuses': b64(Object.assign({}, good, { reference: { type: 'hoodies', garment: { anchor: { size: 'GIANT', measurements: { unit: 'cm', chestWidth: -5 } } } } })),
      'a pick claiming Fynd’s check': b64(Object.assign({}, good, { reference: PRODUCT_GARMENT, pick: { url: UQ_URL, name: 'x', brand: 'x', held: { status: 'checked' } } })),
      'a pick for another product': b64(Object.assign({}, good, { reference: PRODUCT_GARMENT, pick: { url: 'https://www.shop.example/p/other', name: 'x', brand: null } })),
      'a closet item with an unknown field': b64(Object.assign({}, good, { closet: [Object.assign(item('g_bad00001', 'https://www.shop.example/p/a', 'x', 'M'), { measurements: { chestWidth: 99 } })] })),
      'too many closet items': b64(Object.assign({}, good, { closet: [1, 2, 3, 4].map((n) => item(`g_many000${n}`, `https://www.shop.example/p/m${n}`, 'x', 'M')) })),
      'a closet item on an insecure link': b64(Object.assign({}, good, { closet: [item('g_http0001', 'http://www.shop.example/p/a', 'x', 'M')] }))
    };
    for (const [why, carry] of Object.entries(cases)) {
      const page = await context.newPage();
      await page.goto(`${VERCEL}/index.html#fynd-carry=${carry}`, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => Boolean(window.FindFitReference));
      await page.waitForTimeout(200);
      assert.strictEqual(new URL(page.url()).hash, '', `${why}: out of the address`);
      assert.ok(!(await carryBox(page)), `${why}: nothing offered`);
      assert.strictEqual(await stash(page), null, `${why}: nothing kept`);
      assert.strictEqual(await current(page), null, `${why}: nothing used`);
      await page.close();
    }
    /* a malformed carry is dropped and the fragment after it still taken */
    const page = await context.newPage();
    await go(page, `${VERCEL}/index.html#fynd-carry=not!base64.guide`);
    await until(page, async () => page.url().startsWith(`${VERCEL}/fit-profile.html`), '#guide after a refused carry');
    await page.close();
    /* a well-formed carry from a link someone else made is only ever offered */
    const crafted = await context.newPage();
    await crafted.goto(`${VERCEL}/index.html#fynd-carry=${b64(good)}`, { waitUntil: 'domcontentloaded' });
    await crafted.waitForSelector('#ffr-carry .ffr-carry-use');
    assert.strictEqual(await current(crafted), null, 'offered, never used unasked');
    await context.close();
  });

  await test('an open Pages tab that hasn’t reloaded keeps working, and its next page moves with its garment', async () => {
    const context = await openContext(browser);
    const { page, went } = await pagesTabWith(context, { reference: MEASURED });
    oldOnPages.add('/index.html');
    await page.waitForTimeout(800);
    assert.ok(page.url().startsWith(`${PAGES}/index.html`), 'the old document stays where it is');
    assert.ok(apiHits.some((h) => h.host === VERCEL_HOST && h.origin === `https://${PAGES_HOST}` && h.path.startsWith('/api/account')), 'and still reaches the API across origins');
    oldOnPages.clear();
    /* its next page is the new one: moved, the garment carried in this tab */
    await page.evaluate(() => { window.location.href = 'fit-profile.html'; });
    await until(page, async () => page.url().startsWith(`${VERCEL}/fit-profile.html`), 'the fit profile on Vercel');
    await page.waitForLoadState('domcontentloaded');
    assert.ok(went.some((u) => u.startsWith(`${PAGES}/index.html`)));
    assert.ok(await stash(page), 'kept for Find Fit, in this tab');
    await page.goto(`${VERCEL}/index.html`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#ffr-carry .ffr-carry-use');
    assert.strictEqual(await current(page), null);
    await context.close();
  });

  await test('the carry is never in a request: no address, referrer or body the browser sent holds it', () => {
    assert.ok(seen.length > 50, `requests were recorded (${seen.length})`);
    const leaks = seen.filter((r) => /fynd-carry/.test(r.url) || /fynd-carry/.test(r.referer) || /fynd-carry/.test(r.body)
      || /fynd-chart=|fynd-garment=/.test(r.url.split('#')[0]) || /#/.test(r.referer));
    assert.deepStrictEqual(leaks, []);
    const carryish = seen.filter((r) => /Carhartt/.test(decodeURIComponent(r.url)) && !/\/api\/size-recommendation/.test(r.url));
    assert.deepStrictEqual(carryish, [], 'the carried garment named in no request address');
    const offHost = seen.filter((r) => { try { const h = new URL(r.url).hostname; return ![PAGES_HOST, VERCEL_HOST, '127.0.0.1'].includes(h) && !/^(data|blob|about):/.test(r.url) && !/fonts\.(googleapis|gstatic)\.com$/.test(h); } catch (err) { return false; } });
    assert.deepStrictEqual(offHost.map((r) => r.url), [], 'nothing asked of any other host');
  });

  await browser.close();
  server.close();
  console.log(`\n${passed} passed, ${failures.length} failed`);
  process.exit(failures.length ? 1 : 0);
})();
