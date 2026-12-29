#!/usr/bin/env node
/* =========================================================
   Fynd — one search across every brand Find Fit lists, and the catalogue
   it started from, kept
   Offline, no key:
     node scripts/test-catalog-unified.js

   1  The catalogue as it stood on origin/main 9efbaccc (scripts/fixtures/
      catalog-baseline-9efbaccc.json: every product's brand, code, page,
      photo, category, line and size labels, read then from
      api/_sizing/brands): still listed, field for field, and each still
      found by its own name.
   2  GET ?catalog=1 (api/_sizing/brands browseAll), through the real
      handler: each brand's answer exactly its own ?brand= answer; only
      brands with a match; ids, limits, filters, paging; bad ids refused.
   3  Find Fit's suggestions (assets/catalog-suggest.js) asked through
      ?catalog=1 give exactly what they give asked brand by brand, in one
      catalogue request instead of one per brand.
   5  Authorization and freshness at runtime: a withdrawn or ended
      authorization takes a merchant out of every route and nobody else;
      prices and stock as old as the export; hundreds of merchants in one
      search, none left out; exact-code sizing identity for longer codes.
   4  With test merchants listed (fixtures only, in a child process): the
      original products all still there, a merchant's products added, a
      page two merchants list kept once, a merchant with no catalogue
      taking nothing from anyone, and a merchant's product never
      comparable — its size labels are labels, its sizing decision
      INSUFFICIENT_DATA with no record.
   ========================================================= */

'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const REPO = path.join(__dirname, '..');
process.env.AUTH_SECRET = 'catalog-unified-test-secret-of-sufficient-length';
const brands = require('../api/_sizing/brands');
const endpoint = require('../api/size-recommendation');
const SUGGEST = path.join(REPO, 'assets/catalog-suggest.js');
const FIX = path.join(__dirname, 'fixtures/merchant');
const { main } = require('./sync-catalog');

const out = (t) => process.stdout.write(t);
let passed = 0;
const failures = [];
async function test(name, fn) {
  try { await fn(); passed += 1; out(`  ok    ${name}\n`); } catch (err) {
    failures.push(name);
    out(`  FAIL  ${name}\n        ${String(err && err.stack || err).split('\n').slice(0, 8).join('\n        ')}\n`);
  }
}

/* ---------- the catalogue on origin/main 9efbaccc, as api/_sizing/brands listed it ---------- */
/* the inventory captured from origin/main before this change: brand id → code → { url, imageUrl, category, line, sizeLabels } */
const BASELINE = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/catalog-baseline-9efbaccc.json'), 'utf8'));

/* ---------- the real handler ---------- */
function makeRes() {
  return {
    statusCode: 200, headers: {}, payload: null,
    setHeader(n, v) { this.headers[n.toLowerCase()] = v; },
    getHeader(n) { return this.headers[String(n).toLowerCase()]; },
    status(c) { this.statusCode = c; return this; },
    json(p) { this.payload = p; return this; },
    end() { return this; }
  };
}
let address = 10;
async function call(query) {
  const res = makeRes();
  address += 1;
  const req = { method: 'GET', url: `/api/size-recommendation?${new URLSearchParams(query)}`, query, headers: { host: 'fynd.test', 'x-forwarded-for': `198.51.100.${address % 250}` }, socket: { remoteAddress: '198.51.100.1' }, on() { return this; } };
  await endpoint(req, res);
  return { ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, data: res.payload };
}
/* Account.sizing as assets/account.js sends it: the per-brand route, and the one-request route */
const params = (q) => Object.fromEntries(Object.entries(q || {}).filter(([k, v]) => ['q', 'category', 'line', 'limit', 'offset'].includes(k) && v !== undefined && v !== null && v !== '').map(([k, v]) => [k, String(v)]));
const calls = { catalog: 0, catalogAll: 0 };
const perBrand = {
  brands: () => call({ brands: '1' }),
  anchors: () => call({ anchors: '1' }),
  records: () => call({ records: '1' }),
  catalog: (brand, q) => { calls.catalog += 1; return call(Object.assign({ brand }, params(q))); }
};
const unified = Object.assign({}, perBrand, {
  catalogAll: (q, ids) => { calls.catalogAll += 1; return call(Object.assign({ catalog: '1' }, ids && ids.length ? { ids: ids.join(',') } : {}, params(q))); }
});
function suggestOn(sizing) {
  delete require.cache[require.resolve(SUGGEST)];
  globalThis.Account = { sizing };
  return require(SUGGEST);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fynd-unified-'));
function inChild(env, code) {
  const childEnv = Object.assign({ PATH: process.env.PATH, HOME: process.env.HOME, SYSTEMROOT: process.env.SYSTEMROOT, AUTH_SECRET: process.env.AUTH_SECRET }, env);
  const js = `(async () => { ${code} })().then((v) => process.stdout.write(JSON.stringify(v)), (e) => { console.error(e && e.stack); process.exit(1); });`;
  return JSON.parse(execFileSync(process.execPath, ['-e', js], { cwd: REPO, env: childEnv, stdio: ['ignore', 'pipe', 'pipe'] }).toString());
}

(async () => {
  out('\nThe catalogue as it stood, kept\n');

  await test('every brand and every product origin/main listed is still listed, field for field: brand, code, page, photo, category, line and size labels', () => {
    assert.deepStrictEqual(brands.list().map((b) => [b.id, b.count]), BASELINE.brands.map((b) => [b.id, b.count]));
    const now = [];
    brands.list().forEach((b) => brands.get(b.id).products().forEach((p) => now.push(p)));
    assert.strictEqual(now.length, 16);
    BASELINE.products.forEach((was) => {
      const p = brands.get(was.brand).products().find((x) => x.code === was.code);
      assert.ok(p, `${was.brand} ${was.code} still listed`);
      assert.deepStrictEqual([p.url, p.imageUrl || null, p.category, p.line || null, p.sizeLabels || []], [was.url, was.imageUrl, was.category, was.line, was.sizeLabels], `${was.brand} ${was.code}`);
    });
  });

  await test('each of them is found by its own name, both by its brand’s own search and by the one search across every brand', () => {
    BASELINE.products.forEach((was) => {
      const own = brands.browse(brands.get(was.brand), { q: was.name, limit: '48' });
      assert.ok(!own.partial && own.products.some((p) => p.url === was.url), `${was.brand}: "${was.name}"`);
      const all = brands.browseAll({ q: was.name, limit: '48' });
      const answer = all.answers.find((a) => a.brand.id === was.brand);
      assert.ok(answer && answer.products.some((p) => p.url === was.url), `across brands: "${was.name}"`);
    });
  });

  out('\nOne search across every brand (GET ?catalog=1)\n');

  const QUERIES = ['', 'hoodie', 'hoodies', 'tshirt', 'sweat', 'sweatshirt', 'fleece', 'club', 'heavyweight', 'merino crew', 'oversized pullover hoodie', 'loose fit', 'zzzz-no-such-thing'];

  await test('each brand’s answer is exactly its own ?brand= answer — products, order, totals, coverage, all but the filter facets its own page draws — and only brands matching every word are sent', async () => {
    for (const q of QUERIES) {
      for (const limit of ['8', '48']) {
        const got = await call({ catalog: '1', q, limit });
        assert.strictEqual(got.status, 200);
        const expected = [];
        for (const b of brands.list()) {
          const one = await call({ brand: b.id, q, limit });
          /* its own answer, less the filter facets its own page draws (never sent across brands) */
          if (!one.data.partial && one.data.products.length) { const { facets, ...rest } = one.data; assert.ok(facets); expected.push(rest); }
        }
        assert.deepStrictEqual(got.data.answers, expected, `"${q}" limit ${limit}`);
        assert.strictEqual(got.data.asked, 5);
        assert.deepStrictEqual(got.data.coverage, brands.list().map((b) => b.coverage));
        assert.deepStrictEqual([got.data.coverageCount, got.data.failed, got.data.unknown], [5, [], []]);
      }
    }
  });

  await test('ids narrow it to the brands named, in their order; an unknown id is said; a malformed or overlong list is refused (400); filters and paging are each brand’s own', async () => {
    const two = await call({ catalog: '1', ids: 'zara,nike', q: 'hoodie' });
    assert.deepStrictEqual(two.data.answers.map((a) => a.brand.id), ['zara', 'nike']);
    assert.strictEqual(two.data.asked, 2);
    const unknown = await call({ catalog: '1', ids: 'zara,no-such-brand' });
    assert.deepStrictEqual([unknown.status, unknown.data.unknown, unknown.data.asked], [200, ['no-such-brand'], 1]);
    for (const ids of ['Zara', 'zara,,../x', 'a', Array.from({ length: 101 }, (_, i) => `brand-${i}`).join(',')]) {
      const bad = await call({ catalog: '1', ids });
      assert.deepStrictEqual([bad.status, bad.data.reason], [400, 'bad-ids'], ids.slice(0, 30));
    }
    const filtered = await call({ catalog: '1', category: 'tshirts' });
    filtered.data.answers.forEach((a) => a.products.forEach((p) => assert.strictEqual(p.group, 'tshirts', `${a.brand.id} ${p.code}`)));
    assert.ok(filtered.data.answers.length >= 2, 'T-shirts from more than one brand');
    const page1 = await call({ catalog: '1', ids: 'zara', limit: '2' });
    const page2 = await call({ catalog: '1', ids: 'zara', limit: '2', offset: '2' });
    const own2 = await call({ brand: 'zara', limit: '2', offset: '2' });
    const { facets: ownFacets, ...own2Rest } = own2.data;
    assert.ok(ownFacets);
    assert.deepStrictEqual(page2.data.answers[0], own2Rest, 'a later page, as the brand pages it');
    assert.ok(page1.data.answers[0].products.every((p) => !page2.data.answers[0].products.some((x) => x.code === p.code)), 'no product on both pages');
  });

  out('\nFind Fit’s suggestions, asked in one request\n');

  const WORDS = ['hoodie', 'uniqlo hoodie', 'uniq', 'nike club fleece', 'zara', 'tee', 'sweatshirt m', 'carhartt loose fit hoodie', 'h&m', 'merino', 'heavyweight hoodie', 'no such garment'];

  await test('every search a suggestion box makes — the garment owned, Find Fit’s item search, and step 2’s discovery — finds exactly what it found brand by brand, with the same coverage and failure', async () => {
    for (const words of WORDS) {
      for (const [anchors, casual, discover] of [[true, false, false], [false, true, false], [false, true, true], [false, false, false]]) {
        const before = { ...calls };
        const old = await suggestOn(perBrand).search(suggestOn(perBrand).parseQuery(words).words, anchors, casual, discover);
        const askedPerBrand = calls.catalog - before.catalog;
        const mid = { ...calls };
        const now = await suggestOn(unified).search(suggestOn(unified).parseQuery(words).words, anchors, casual, discover);
        assert.deepStrictEqual(now, old, `"${words}" ${JSON.stringify({ anchors, casual, discover })}`);
        /* one catalogue request where there were several, and never one per brand */
        assert.strictEqual(calls.catalog - mid.catalog, 0, 'no per-brand request');
        assert.ok(calls.catalogAll - mid.catalogAll <= 1, 'at most one catalogue request');
        if (askedPerBrand > 1) assert.strictEqual(calls.catalogAll - mid.catalogAll, 1);
      }
    }
  });

  await test('a server too old to answer ?catalog=1 is asked brand by brand, as before; one that can’t be reached says the catalogue failed — never a different list', async () => {
    const old = Object.assign({}, perBrand, { catalogAll: async () => ({ ok: true, status: 200, data: { products: [] } }) });
    const before = calls.catalog;
    const a = await suggestOn(old).search('hoodie', false, false);
    const b = await suggestOn(perBrand).search('hoodie', false, false);
    assert.deepStrictEqual(a, b);
    assert.ok(calls.catalog - before >= 10, 'brand by brand');
    const down = Object.assign({}, perBrand, { brands: perBrand.brands, catalogAll: async () => ({ ok: false, status: 0, data: null }) });
    const c = await suggestOn(down).search('hoodie', false, false);
    assert.deepStrictEqual([c.found, c.failed], [[], true]);
  });

  out('\nMerchants beside the catalogue (fixtures only)\n');

  /* two fixture merchants imported to temporary catalogues, and a twin of the first listing the same pages */
  const write = (name, value) => { const f = path.join(tmp, name); fs.writeFileSync(f, JSON.stringify(value)); return f; };
  const northwind = JSON.parse(fs.readFileSync(path.join(FIX, 'northwind-merchant.json'), 'utf8'));
  const twin = Object.assign(JSON.parse(JSON.stringify(northwind)), { id: 'northwind-twin-fixture', name: 'FIXTURE Northwind Twin' });
  const absent = Object.assign(JSON.parse(JSON.stringify(northwind)), { id: 'northwind-absent-fixture', name: 'FIXTURE Northwind Absent' });
  const cfg = { northwind: path.join(FIX, 'northwind-merchant.json'), twin: write('twin.json', twin), absent: write('absent.json', absent), shopify: path.join(FIX, 'northwind-shopify-merchant.json') };
  const quiet = { env: {}, log: () => {}, error: () => {} };
  const NOW = new Date().toISOString();
  const imported = {};
  /* the twin's own copy of the export: every row names its merchant, so it names the twin */
  const twinFeed = path.join(tmp, 'twin-variants.csv');
  fs.writeFileSync(twinFeed, fs.readFileSync(path.join(FIX, 'northwind-variants.csv'), 'utf8').replace(/^northwind-fixture,/gm, 'northwind-twin-fixture,'));
  for (const [key, file, feed] of [['northwind', cfg.northwind, path.join(FIX, 'northwind-variants.csv')], ['twin', cfg.twin, twinFeed], ['shopify', cfg.shopify, path.join(FIX, 'northwind-shopify.csv')]]) {
    imported[key] = path.join(tmp, `${key}-catalog.json`);
    const code = await main(['--merchant', file, '--file', feed, '--complete', '--allow-fixture', '--out', imported[key], '--status', path.join(tmp, `${key}.status.json`), '--now', NOW], quiet);
    assert.strictEqual(code, 0, `${key} imported`);
  }
  const ENV = {
    FYND_TEST_MERCHANTS: [cfg.northwind, cfg.twin, cfg.absent, cfg.shopify].join(','),
    FYND_CATALOG_NORTHWIND_FIXTURE: imported.northwind,
    FYND_CATALOG_NORTHWIND_TWIN_FIXTURE: imported.twin,
    FYND_CATALOG_NORTHWIND_ABSENT_FIXTURE: path.join(tmp, 'never-written.json'),
    FYND_CATALOG_NORTHWIND_SHOPIFY_FIXTURE: imported.shopify
  };
  const baseline = JSON.stringify(BASELINE.products.map((p) => [p.brand, p.code, p.url]));

  await test('with merchants listed, every original product is still listed and found; the merchants’ products are added; a page two merchants list is sent once; a merchant with no catalogue takes nothing from anyone', () => {
    const r = inChild(ENV, `
      const b = require('./api/_sizing/brands');
      const base = ${baseline};
      const kept = base.every(([id, code, url]) => { const p = b.get(id) && b.get(id).products().find((x) => x.code === code); return p && p.url === url; });
      const found = base.every(([id, code, url]) => b.browseAll({ q: b.get(id).products().find((x) => x.code === code).name, limit: '48' }).answers.some((a) => a.products.some((p) => p.url === url)));
      const all = b.browseAll({ q: 'hoodie', limit: '48' });
      const ids = b.list().map((x) => [x.id, x.count]);
      const twinPages = all.answers.filter((a) => a.brand.id === 'northwind-twin-fixture').length;
      const nw = all.answers.find((a) => a.brand.id === 'northwind-fixture');
      return { kept, found, ids, twinPages, nwCodes: nw ? nw.products.map((p) => p.code) : null, shopify: all.answers.some((a) => a.brand.id === 'northwind-shopify-fixture'),
        absentCount: b.get('northwind-absent-fixture').products().length, absentNotice: b.get('northwind-absent-fixture').notice };`);
    assert.deepStrictEqual([r.kept, r.found], [true, true], 'the original catalogue, all of it, still listed and found');
    assert.deepStrictEqual(r.ids.slice(0, 5), BASELINE.brands.map((x) => [x.id, x.count]), 'the original brands first, with their counts');
    assert.deepStrictEqual(r.ids.slice(5).map((x) => x[0]), ['northwind-fixture', 'northwind-twin-fixture', 'northwind-absent-fixture', 'northwind-shopify-fixture']);
    assert.ok(r.nwCodes && r.nwCodes.length >= 2, 'the first merchant’s hoodies found');
    assert.strictEqual(r.twinPages, 0, 'the twin lists the very same pages: sent once, by the merchant listed first');
    assert.strictEqual(r.shopify, true, 'the Shopify merchant’s hoodie found too');
    assert.deepStrictEqual([r.absentCount, /hasn’t been imported yet/.test(r.absentNotice)], [0, true], 'no catalogue: nothing listed, said so, and nobody else’s products touched');
  });

  await test('a merchant’s product is listed, never comparable: its sizes are labels, its sizing decision INSUFFICIENT_DATA with no record', () => {
    const r = inChild(ENV, `
      const b = require('./api/_sizing/brands');
      const m = b.get('northwind-shopify-fixture');
      const p = m.products()[0];
      const d = m.detail(p.code);
      return { status: p.status, holds: p.holds, sizesSource: d.sizes && d.sizes.source, outcome: d.sizing.decision.outcome, codes: d.sizing.decision.reasons.map((x) => x.code), record: d.sizing.record, keys: Object.keys(p.catalogue) };`);
    assert.deepStrictEqual(r.status, { catalogue: 'merchant', chart: 'none', garment: 'none', comparable: false });
    assert.strictEqual(r.holds, 'live-only');
    assert.ok(/size labels only, not measurements/.test(r.sizesSource), r.sizesSource);
    assert.deepStrictEqual([r.outcome, r.record], ['INSUFFICIENT_DATA', null]);
    assert.ok(r.codes.includes('no-record'), r.codes.join(','));
    assert.ok(!r.keys.some((k) => /chest|length|sleeve|shoulder|measure/i.test(k)), r.keys.join(','));
  });

  await test('taking a merchant out of the list removes its products only: every other source’s products stay', () => {
    const r = inChild(Object.assign({}, ENV, { FYND_TEST_MERCHANTS: [cfg.twin, cfg.shopify].join(',') }), `
      const b = require('./api/_sizing/brands');
      return { ids: b.list().map((x) => [x.id, x.count]), hoodie: b.browseAll({ q: 'hoodie', limit: '48' }).answers.map((a) => a.brand.id) };`);
    assert.deepStrictEqual(r.ids.slice(0, 5), BASELINE.brands.map((x) => [x.id, x.count]));
    assert.deepStrictEqual(r.ids.slice(5).map((x) => x[0]), ['northwind-twin-fixture', 'northwind-shopify-fixture']);
    assert.ok(r.hoodie.includes('northwind-twin-fixture'), 'the twin now lists the pages the first merchant no longer does');
  });

  await test('in a deployment no test merchant is listed: the catalogue is exactly origin/main’s', () => {
    const r = inChild(Object.assign({}, ENV, { NODE_ENV: 'production' }), `return require('./api/_sizing/brands').list().map((x) => [x.id, x.count]);`);
    assert.deepStrictEqual(r, BASELINE.brands.map((x) => [x.id, x.count]));
  });

  out('\nAuthorization, expiry and freshness at runtime (fixtures only)\n');

  /* a merchant's authorization withdrawn or ended: every route gives nothing of it, and nothing of anyone else is touched */
  await test('a withdrawn or ended authorization takes the merchant’s catalogue out of every route at once — the brand menu, its search, the search across brands, a product by code, its page — and leaves every other merchant’s and Fynd’s own products as they were', () => {
    const today = new Date().toISOString().slice(0, 10);
    const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
    for (const [what, change] of [['withdrawn today', (a) => { a.revokedAt = today; }], ['ended yesterday', (a) => { a.expiresAt = yesterday; }]]) {
      const cut = JSON.parse(fs.readFileSync(cfg.northwind, 'utf8'));
      change(cut.authorization);
      const cutFile = write(`cut-${what.replace(/\W+/g, '-')}.json`, cut);
      const r = inChild(Object.assign({}, ENV, { FYND_TEST_MERCHANTS: [cutFile, cfg.shopify].join(',') }), `
        const b = require('./api/_sizing/brands');
        const m = b.get('northwind-fixture');
        const s = b.get('northwind-shopify-fixture');
        const all = b.browseAll({ q: 'hoodie', limit: '48' });
        return {
          listed: b.list().find((x) => x.id === 'northwind-fixture').count,
          search: m.search({}).total,
          products: m.products().length,
          across: all.answers.some((a) => a.brand.id === 'northwind-fixture'),
          find: m.find('NW-HD-1001'), detail: m.detail('NW-HD-1001'),
          catalogue: m.catalogue(), notice: m.notice,
          other: { listed: s.products().length, across: all.answers.some((a) => a.brand.id === 'northwind-shopify-fixture') },
          own: b.list().slice(0, 5).map((x) => [x.id, x.count])
        };`);
      assert.deepStrictEqual([r.listed, r.search, r.products, r.across, r.find, r.detail], [0, 0, 0, false, null, null], what);
      assert.deepStrictEqual([r.catalogue.connected, r.catalogue.authorized, r.catalogue.pricesShown], [false, false, false], what);
      assert.ok(/isn’t current/.test(r.notice), `${what}: ${r.notice}`);
      assert.deepStrictEqual([r.other.listed > 0, r.other.across], [true, true], `${what}: another merchant untouched`);
      assert.deepStrictEqual(r.own, BASELINE.brands.map((x) => [x.id, x.count]), `${what}: Fynd’s own untouched`);
    }
  });

  await test('a merchant’s prices and stock are as old as its export: shown while it was made within 48 hours, never when it was made earlier or doesn’t say when — in its own search and across brands alike; a catalogue with no sync time is never served', async () => {
    const at = async (name, extra) => {
      const file = path.join(tmp, `fresh-${name}.json`);
      const code = await main(['--merchant', cfg.northwind, '--file', path.join(FIX, 'northwind-variants.csv'), '--complete', '--allow-fixture', '--out', file, '--status', path.join(tmp, `fresh-${name}.status.json`)].concat(extra), quiet);
      assert.strictEqual(code, 0, name);
      return inChild({ FYND_TEST_MERCHANTS: cfg.northwind, FYND_CATALOG_NORTHWIND_FIXTURE: file }, `
        const b = require('./api/_sizing/brands');
        const m = b.get('northwind-fixture');
        const own = m.search({ q: 'hoodie' });
        const across = b.browseAll({ q: 'hoodie' }).answers.find((a) => a.brand.id === 'northwind-fixture');
        return { own: own.products.some((p) => p.price || p.availability), across: across.products.some((p) => p.price || p.availability), inStock: own.facets.inStock, detailPrice: Boolean(m.detail(own.products[0].code).price), notice: m.notice, total: own.total };`);
    };
    const nowIso = new Date().toISOString();
    const fresh = await at('now', ['--generated-at', nowIso]);
    assert.deepStrictEqual([fresh.own, fresh.across, fresh.inStock, fresh.detailPrice, fresh.notice], [true, true, true, true, null]);
    const old = await at('old', ['--generated-at', new Date(Date.now() - 72 * 3600000).toISOString()]);
    assert.deepStrictEqual([old.own, old.across, old.inStock, old.detailPrice, old.total > 0], [false, false, false, false, true], 'listed, without its 3-day-old prices and stock');
    assert.ok(/comes from an export made on .*too long ago/.test(old.notice), old.notice);
    const unsaid = await at('unsaid', []);
    assert.deepStrictEqual([unsaid.own, unsaid.across, unsaid.detailPrice, unsaid.total > 0], [false, false, false, true], 'listed, never with prices of unknown age');
    assert.ok(/doesn’t say when it was made/.test(unsaid.notice), unsaid.notice);
    /* the dry run says so before anything is written */
    const logs = [];
    await main(['--merchant', cfg.northwind, '--file', path.join(FIX, 'northwind-variants.csv'), '--complete', '--allow-fixture', '--dry-run', '--out', path.join(tmp, 'dry-unsaid.json'), '--status', path.join(tmp, 'dry-unsaid.status.json')], { env: {}, log: (l) => logs.push(l), error: (l) => logs.push(l) });
    assert.ok(/doesn’t say when it was made, so its prices and stock will never be shown as current/.test(logs.join('\n')));
    /* a generation time in the future is refused as a usage error */
    assert.strictEqual(await main(['--merchant', cfg.northwind, '--file', path.join(FIX, 'northwind-variants.csv'), '--dry-run', '--generated-at', new Date(Date.now() + 3 * 86400000).toISOString()], quiet), 2);
    /* a catalogue without a sync time: never served */
    const broken = JSON.parse(fs.readFileSync(path.join(tmp, 'fresh-now.json'), 'utf8'));
    delete broken.lastSuccessfulSync;
    const none = inChild({ FYND_TEST_MERCHANTS: cfg.northwind, FYND_CATALOG_NORTHWIND_FIXTURE: write('no-sync-time.json', broken) }, `
      const m = require('./api/_sizing/brands').get('northwind-fixture');
      return { total: m.search({}).total, notice: m.notice };`);
    assert.strictEqual(none.total, 0);
    assert.ok(/can’t be shown right now/.test(none.notice), none.notice);
  });

  out('\nHundreds of brands in one search (fixtures only)\n');

  /* n FIXTURE merchants, three products each, every one with a hoodie */
  function manyMerchants(n) {
    const dir = fs.mkdtempSync(path.join(tmp, `many-${n}-`));
    const configs = [];
    const env = {};
    for (let m = 0; m < n; m += 1) {
      const id = `many-${String(m).padStart(3, '0')}-fixture`;
      const host = `www.many${m}.example`;
      const config = { format: 'fynd-merchant', version: 1, fixture: true, id, name: `FIXTURE Many ${m}`, market: 'US', currency: 'USD', brands: ['FIXTURE Many'],
        productPages: { hosts: [host], codeInPath: true }, imageHosts: [`images.many${m}.example`],
        authorization: { grantedBy: 'FIXTURE — nobody', reference: `FIXTURE many ${m}`, grantedAt: '2026-01-01', expiresAt: null, licensedFields: ['sizes'] } };
      const products = ['Hoodie', 'Pocket Tee', 'Crew Sweatshirt'].map((noun, k) => ({ code: `MANY-${m}-${k}`, name: `FIXTURE ${noun} ${m}`, url: `https://${host}/products/MANY-${m}-${k}`,
        category: k === 1 ? 'tshirts' : 'sweatshirts-hoodies', line: 'unisex', brand: 'FIXTURE Many', sizes: ['S', 'M', 'L'] }));
      const catalog = { format: 'fynd-catalog', version: 1, source: id, merchant: id, fixture: true, authorization: { reference: config.authorization.reference }, licensed: ['sizes'], lastSuccessfulSync: new Date().toISOString(), products };
      const c = path.join(dir, `${id}.config.json`);
      const k = path.join(dir, `${id}.catalog.json`);
      fs.writeFileSync(c, JSON.stringify(config));
      fs.writeFileSync(k, JSON.stringify(catalog));
      configs.push(c);
      env[`FYND_CATALOG_${id.toUpperCase().replace(/[^A-Z0-9]/g, '_')}`] = k;
    }
    env.FYND_TEST_MERCHANTS = configs.join(',');
    return env;
  }

  await test('with 101 and 250 merchants, one search with no ids answers for every one of them — none left out, each keeping its own best match within the product budget — and says how many more brands its coverage lines stand for; only an ids filter of more than 100 is refused', async () => {
    for (const n of [101, 250]) {
      const r = inChild(manyMerchants(n), `
        const b = require('./api/_sizing/brands');
        const ids = b.BRANDS.filter((x) => /^many-/.test(x.id)).map((x) => x.id);
        const all = b.browseAll({ q: 'hoodie', limit: '8' });
        const answered = new Set(all.answers.map((a) => a.brand.id));
        const tee = b.browseAll({ q: 'pocket tee ${Math.floor(n / 2)}', limit: '8' });
        return { listed: ids.length, missing: ids.filter((id) => !answered.has(id)), sent: all.answers.reduce((s, a) => s + a.products.length, 0), trimmed: all.trimmed,
          everyBest: all.answers.filter((a) => /^many-/.test(a.brand.id)).every((a) => a.products.length >= 1 && /Hoodie/.test(a.products[0].name)),
          coverage: [all.coverage.length, all.coverage[all.coverage.length - 1], all.coverageCount],
          tee: tee.answers.map((a) => a.brand.id), all100: b.browseAll({ q: 'hoodie' }, ids.slice(0, 100)).asked };`);
      assert.deepStrictEqual([r.listed, r.missing], [n, []], `${n}: every merchant answered`);
      assert.ok(r.everyBest, `${n}: each brand’s own best match kept`);
      assert.ok(r.sent <= Math.max(brands.PRODUCT_BUDGET, n + 5), `${n}: ${r.sent} products sent`);
      /* trimmed only past the budget: then every brand keeps the same share, at least one */
      assert.ok(r.trimmed === null ? r.sent <= brands.PRODUCT_BUDGET : r.trimmed.share >= 1 && r.trimmed.brands >= n, JSON.stringify([r.sent, r.trimmed]));
      if (n * 1 > brands.PRODUCT_BUDGET) assert.ok(r.trimmed, `${n}: past the budget, trimmed`);
      assert.deepStrictEqual([r.coverage[0], r.coverage[2]], [brands.COVERAGE_LINES + 1, n + 5]);
      assert.strictEqual(r.coverage[1], `${n + 5 - brands.COVERAGE_LINES} more brands are in Fynd’s list.`);
      assert.deepStrictEqual(r.tee, [`many-${String(Math.floor(n / 2)).padStart(3, '0')}-fixture`], `${n}: one merchant’s own product found by its own words`);
      assert.strictEqual(r.all100, 100, 'an ids filter of 100 is answered');
    }
    const over = await call({ catalog: '1', ids: Array.from({ length: 101 }, (_, i) => `many-${i}-fixture`).join(',') });
    assert.deepStrictEqual([over.status, over.data.reason], [400, 'bad-ids'], 'only the filter has a limit');
  });

  await test('below the budget nothing is trimmed: Fynd’s own five brands answer in full, as each answers alone', async () => {
    const got = await call({ catalog: '1', q: 'hoodie', limit: '48' });
    assert.strictEqual(got.data.trimmed, null);
    assert.ok(got.data.answers.reduce((s, a) => s + a.products.length, 0) <= brands.PRODUCT_BUDGET);
  });

  out('\nA merchant’s longer codes, and sizing identity (fixtures only)\n');

  await test('a merchant’s product is matched to a sizing record only by brand, market and the exact code — never a longer code that starts with it — and even then is never comparable without an approved record; codes up to 64 characters, never 65', async () => {
    const nike = { format: 'fynd-merchant', version: 1, fixture: true, id: 'nike-reseller-fixture', name: 'FIXTURE Nike Reseller', market: 'US', currency: 'USD', brands: ['Nike'],
      productPages: { hosts: ['www.reseller.example'], codeInPath: true }, imageHosts: ['images.reseller.example'],
      authorization: { grantedBy: 'FIXTURE — nobody', reference: 'FIXTURE reseller', grantedAt: '2026-01-01', expiresAt: null, licensedFields: ['sizes'] } };
    const long = 'FN3859-' + 'X'.repeat(57);
    const rows = [['id', 'item_group_id', 'brand', 'title', 'link', 'product_type', 'gender', 'size'],
      ['R1', 'FN3859', 'Nike', 'FIXTURE Club Fleece Hoodie', 'https://www.reseller.example/products/FN3859', 'Men > Fleece > Hoodies', 'men', 'M'],
      ['R2', 'FN3859-EXTENDED', 'Nike', 'FIXTURE Club Fleece Hoodie Extended', 'https://www.reseller.example/products/FN3859-EXTENDED', 'Men > Fleece > Hoodies', 'men', 'M'],
      ['R3', long, 'Nike', 'FIXTURE Long Code Hoodie', `https://www.reseller.example/products/${long}`, 'Men > Fleece > Hoodies', 'men', 'M'],
      ['R4', `${long}Y`, 'Nike', 'FIXTURE Too Long Code Hoodie', `https://www.reseller.example/products/${long}Y`, 'Men > Fleece > Hoodies', 'men', 'M'],
      ['R5', 'FN3886', 'Adidas', 'FIXTURE Another Brand', 'https://www.reseller.example/products/FN3886', 'Men > Fleece', 'men', 'M']];
    const csv = rows.map((r) => r.join(',')).join('\n');
    const nikeCfg = write('nike-reseller.json', nike);
    const csvFile = path.join(tmp, 'nike-reseller.csv');
    fs.writeFileSync(csvFile, csv);
    const out1 = path.join(tmp, 'nike-reseller-catalog.json');
    const reportFile = path.join(tmp, 'nike-reseller-report.json');
    /* two of five rows refused (too long a code, a brand it may not list): over the threshold, so allowed only by narrowing the file */
    const okRows = rows.filter((r) => r[0] !== 'R4' && r[0] !== 'R5').map((r) => r.join(',')).join('\n');
    const okFile = path.join(tmp, 'nike-reseller-ok.csv');
    fs.writeFileSync(okFile, okRows);
    const code = await main(['--merchant', nikeCfg, '--file', okFile, '--complete', '--allow-fixture', '--out', out1, '--status', path.join(tmp, 'nr.status.json'), '--report', reportFile], quiet);
    assert.strictEqual(code, 0);
    /* the refusals, on their own: the 65-character code and the other brand */
    const { read } = require('../api/_catalog/import');
    const { createMerchantSource } = require('../api/_catalog/sources/merchant');
    const r = read(csv, createMerchantSource(nike), { licensed: ['sizes'], complete: true });
    assert.deepStrictEqual(r.products.map((p) => p.code), ['FN3859', 'FN3859-EXTENDED', long]);
    assert.deepStrictEqual(r.rejected.map((x) => [x.code || null, x.error]), [[null, 'item_group_id (or id) is not the brand’s exact product ID'], ['FN3886', 'a brand this merchant isn’t authorized to list (or none, where it lists several)']], 'the 65-character code, and the brand it may not list');
    const got = inChild({ FYND_TEST_MERCHANTS: nikeCfg, FYND_CATALOG_NIKE_RESELLER_FIXTURE: out1 }, `
      const m = require('./api/_sizing/brands').get('nike-reseller-fixture');
      const s = (code) => { const p = m.find(code); return p && { status: p.status, record: p.recordId, decision: m.detail(code).sizing.decision.outcome }; };
      return { exact: s('FN3859'), longer: s('FN3859-EXTENDED'), long: s(${JSON.stringify(long)}), tooLong: m.find(${JSON.stringify(long + 'Y')}) };`);
    assert.deepStrictEqual(got.exact.record, 'nike-fn3859-club-pullover-fleece-hoodie-us', 'the exact code, brand and market: Fynd’s record of it');
    /* matched to the record (its chart is Fynd's own), and never comparable: no record is approved (the record holds the brand's body chart only) */
    assert.deepStrictEqual([got.exact.status.catalogue, got.exact.status.chart, got.exact.status.comparable], ['merchant', 'own', false], 'an unapproved record: never comparable');
    assert.notStrictEqual(got.exact.status.garment, 'verified');
    assert.notStrictEqual(got.exact.decision, 'OK');
    assert.deepStrictEqual([got.longer.record, got.longer.status.chart, got.longer.status.comparable, got.longer.decision], [null, 'none', false, 'INSUFFICIENT_DATA'], 'a code that only starts with the record’s: no record');
    assert.deepStrictEqual([got.long.record, got.long.status.comparable], [null, false], 'a 64-character code: listed, never comparable');
    assert.strictEqual(got.tooLong, null);
    /* Find Fit's product page takes the same codes the server does */
    const page = fs.readFileSync(path.join(REPO, 'assets/product-page.js'), 'utf8');
    const merchantSource = fs.readFileSync(path.join(REPO, 'api/_catalog/sources/merchant.js'), 'utf8');
    const shape = /const CODE = (\/\^\[A-Z0-9\]\[A-Z0-9-\]\{2,63\}\$\/);/;
    assert.ok(shape.test(page) && shape.test(merchantSource), 'one code shape for the page and the server');
    /* a record's own code shape is unchanged */
    assert.ok(/const CODE = \/\^\[A-Z0-9\]\[A-Z0-9-\]\{2,30\}\$\/;/.test(fs.readFileSync(path.join(REPO, 'api/_sizing/brands/records-brand.js'), 'utf8')));
  });

  fs.rmSync(tmp, { recursive: true, force: true });
  out(`\n${passed} passed, ${failures.length} failed\n\n`);
  process.exit(failures.length ? 1 : 0);
})();
