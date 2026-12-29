#!/usr/bin/env node
/* =========================================================
   Fynd — a merchant's own catalogue: config, import, validation,
   duplicates, search, sizing apart from listing, and that test data
   never reaches customers
   Offline, no key:
     node scripts/test-merchant-catalog.js

   Every product here is a FIXTURE: scripts/fixtures/merchant/ holds an
   invented merchant ("FIXTURE Northwind Apparel"), its config marked
   "fixture": true, and its exports — 62 variant rows of 7 products
   (northwind-variants.csv), the same products as a structured feed
   (northwind-feed.json), and a file of broken rows, one fault each
   (northwind-invalid.csv); a Shopify merchant and its exports in both of
   Shopify's column layouts (northwind-shopify*.csv); and a Merchant
   Center XML merchant, its feed and a feed declaring an entity
   (northwind-xml-*.json, northwind-merchant-feed.xml,
   northwind-xml-entity.xml). Every host is on the reserved .example
   domain. Catalogues are written to a temporary directory only.
   ========================================================= */

'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const REPO = path.join(__dirname, '..');
const FIX = path.join(__dirname, 'fixtures/merchant');
const CONFIG = path.join(FIX, 'northwind-merchant.json');
const CSV = path.join(FIX, 'northwind-variants.csv');
const FEED = path.join(FIX, 'northwind-feed.json');
const INVALID = path.join(FIX, 'northwind-invalid.csv');
const DATA = path.join(REPO, 'api/_catalog/data');

const { createMerchantSource, validateConfig } = require('../api/_catalog/sources/merchant');
const { read } = require('../api/_catalog/import');
const store = require('../api/_catalog/store');
const registry = require('../api/_catalog/merchants');
const { main } = require('./sync-catalog');

const out = (text) => process.stdout.write(text);
let passed = 0;
const failures = [];
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    out(`  ok    ${name}\n`);
  } catch (err) {
    failures.push(name);
    out(`  FAIL  ${name}\n        ${String(err && err.stack || err).split('\n').slice(0, 8).join('\n        ')}\n`);
  }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fynd-merchant-'));
const config = () => JSON.parse(fs.readFileSync(CONFIG, 'utf8'));
const writeJson = (name, value) => { const f = path.join(tmp, name); fs.writeFileSync(f, JSON.stringify(value)); return f; };
const writeJsonRaw = (name, text) => { const f = path.join(tmp, name); fs.writeFileSync(f, text); return f; };
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const NOW = new Date().toISOString();

/* one CLI run, in this process, with its own output files */
async function sync(name, args, env) {
  const logs = [];
  const errors = [];
  const files = { out: path.join(tmp, `${name}.json`), status: path.join(tmp, `${name}.status.json`), report: path.join(tmp, `${name}.report.json`) };
  const code = await main(args.concat(['--out', files.out, '--status', files.status, '--report', files.report, '--now', NOW]), { env: env || {}, log: (l) => logs.push(l), error: (l) => errors.push(l) });
  return Object.assign({ code, logs: logs.join('\n'), errors: errors.join('\n') }, files);
}
/* the export, made now (--generated-at): its prices and stock are as current as it is */
const importCsv = (name, extra, cfg) => sync(name, ['--merchant', cfg || CONFIG, '--file', CSV, '--complete', '--allow-fixture', '--generated-at', NOW].concat(extra || []));

/* a fresh process, so the registry and brands load from the env given */
function inChild(env, code) {
  const childEnv = Object.assign({ PATH: process.env.PATH, HOME: process.env.HOME }, env);
  const js = `(async () => { ${code} })().then((v) => process.stdout.write(JSON.stringify(v)), (e) => { console.error(e && e.stack); process.exit(1); });`;
  return JSON.parse(execFileSync(process.execPath, ['-e', js], { cwd: REPO, env: childEnv, stdio: ['ignore', 'pipe', 'pipe'] }).toString());
}

(async () => {
  out('Merchant catalogues\n\n');

  /* ---------- the config ---------- */

  await test('the fixture config is valid, and makes a source the catalogue components can use', () => {
    assert.deepStrictEqual(validateConfig(config()), []);
    const s = createMerchantSource(config());
    assert.deepStrictEqual([s.id, s.brand, s.merchant, s.fixture, s.market, s.currency], ['northwind-fixture', 'FIXTURE Northwind Apparel', true, true, 'US', 'USD']);
    assert.deepStrictEqual(s.LICENSED, ['images', 'colours', 'sizes', 'price', 'stock', 'description']);
    assert.deepStrictEqual(s.FEED_HOSTS, [], 'nothing is ever fetched for a merchant');
  });

  await test('a config that can\'t be used names each problem: id, hosts, authorization, fields, brands, categories', () => {
    const bad = (change, field) => {
      const c = config();
      change(c);
      const errs = validateConfig(c).map((e) => e.field);
      assert.ok(errs.includes(field), `${field} expected in ${JSON.stringify(errs)}`);
      assert.throws(() => createMerchantSource(c));
    };
    bad((c) => { c.id = 'Bad_ID'; }, 'id');
    bad((c) => { c.id = 'uniqlo'; }, 'id');
    bad((c) => { c.productPages.hosts = ['https://www.northwind.example']; }, 'productPages.hosts');
    bad((c) => { c.productPages.hosts = ['10.0.0.8']; }, 'productPages.hosts');
    bad((c) => { c.imageHosts = ['localhost']; }, 'imageHosts');
    bad((c) => { delete c.productPages.codeInPath; }, 'productPages.codeInPath');
    bad((c) => { delete c.authorization; }, 'authorization');
    bad((c) => { c.authorization.grantedBy = ' '; }, 'authorization.grantedBy');
    bad((c) => { c.authorization.grantedAt = '1 Jan 2026'; }, 'authorization.grantedAt');
    bad((c) => { c.authorization.expiresAt = '2025-12-31'; }, 'authorization.expiresAt');
    bad((c) => { c.authorization.licensedFields = ['photos']; }, 'authorization.licensedFields');
    bad((c) => { c.brands = ['Acme', 'acme']; }, 'brands');
    bad((c) => { c.currency = 'usd'; }, 'currency');
    bad((c) => { c.categories = { Hats: 'headwear' }; }, 'categories');
    bad((c) => { c.fixture = 'yes'; }, 'fixture');
  });

  /* ---------- import: one row per variant ---------- */

  await test('the CSV export — 62 variant rows — becomes 7 products, each variant kept under its product', async () => {
    const r = await importCsv('csv');
    assert.strictEqual(r.code, 0, r.errors);
    const cat = readJson(r.out);
    assert.strictEqual(cat.products.length, 7);
    const report = readJson(r.report);
    assert.deepStrictEqual([report.ok, report.report.read, report.report.rejected, report.report.duplicateCount], [true, 7, 0, 0]);
    const hoodie = cat.products.find((p) => p.code === 'NW-HD-1001');
    assert.deepStrictEqual([hoodie.name, hoodie.brand, hoodie.line, hoodie.url], ['Heavyweight Pullover Hoodie', 'FIXTURE Northwind', 'men', 'https://www.northwind.example/products/NW-HD-1001']);
    assert.deepStrictEqual(hoodie.colours.map((c) => [c.code, c.name]), [['BLK', 'Black'], ['HGR', 'Heather Grey']]);
    assert.deepStrictEqual(hoodie.sizes, ['S', 'M', 'L', 'XL']);
    assert.strictEqual(hoodie.variants.length, 8, '2 colours × 4 sizes');
    assert.ok(hoodie.images.every((u) => u.startsWith('https://images.northwind.example/p/NW-HD-1001/')));
    assert.deepStrictEqual(hoodie.price, { currency: 'USD', amount: 6800, was: null });
    /* the merchant's own category words first, then the general rules */
    assert.strictEqual(hoodie.category, 'sweatshirts-hoodies', '"Fleece" is mapped by the config');
    assert.strictEqual(cat.products.find((p) => p.code === 'NW-HB-5001').category, 'outerwear', '"Workwear" is mapped by the config');
    assert.strictEqual(cat.products.find((p) => p.code === 'NW-PT-4001').category, 'pants');
    /* a sale price and its was-price, in minor units */
    assert.deepStrictEqual(cat.products.find((p) => p.code === 'NW-HD-1002').price, { currency: 'USD', amount: 5900, was: 7400 });
    /* stock exactly as the merchant reported it, per variant */
    const states = new Set(cat.products.flatMap((p) => p.variants.map((v) => v.availability)));
    assert.deepStrictEqual([...states].sort(), ['in_stock', 'limited', 'out_of_stock']);
  });

  await test('the snapshot keeps its source and the merchant\'s authorization, and is marked as the fixture it is', async () => {
    const r = await importCsv('attribution');
    const cat = readJson(r.out);
    assert.deepStrictEqual([cat.format, cat.source, cat.merchant, cat.fixture, cat.sourceKind], ['fynd-catalog', 'northwind-fixture', 'northwind-fixture', true, 'file']);
    assert.strictEqual(cat.sourceName, 'FIXTURE Northwind Apparel — supplied by the merchant');
    assert.strictEqual(cat.licence, 'FIXTURE test authorization (not an agreement)');
    assert.deepStrictEqual(cat.authorization, { grantedBy: 'FIXTURE — nobody: this is test data', reference: 'FIXTURE test authorization (not an agreement)', grantedAt: '2026-01-01', expiresAt: null, licensedFields: ['images', 'colours', 'sizes', 'price', 'stock', 'description'] });
    assert.deepStrictEqual(cat.licensed, ['colours', 'description', 'images', 'price', 'sizes', 'stock']);
    assert.strictEqual(readJson(r.status).lastAttemptOk, true);
  });

  await test('price and stock only when licensed: a merchant authorizing photos, colours and sizes only gets neither, and --licensed can\'t widen it', async () => {
    const c = config();
    c.authorization.licensedFields = ['images', 'colours', 'sizes'];
    const narrow = writeJson('cfg-narrow.json', c);
    const r = await importCsv('narrow', [], narrow);
    assert.strictEqual(r.code, 0, r.errors);
    const cat = readJson(r.out);
    cat.products.forEach((p) => {
      assert.ok(p.colours && p.sizes && p.images, 'what is licensed is kept');
      ['price', 'wasPrice', 'availability', 'sizeAvailability', 'variants', 'description'].forEach((k) => assert.strictEqual(p[k], undefined, `${p.code} keeps no ${k}`));
    });
    const wider = await importCsv('wider', ['--licensed', 'images,price'], narrow);
    assert.strictEqual(wider.code, 2);
    assert.ok(/doesn't cover/.test(wider.errors), wider.errors);
    /* narrowing is allowed */
    const fewer = await importCsv('fewer', ['--licensed', 'images']);
    assert.strictEqual(fewer.code, 0, fewer.errors);
    assert.ok(readJson(fewer.out).products.every((p) => p.images && !p.colours && !p.sizes && !p.price));
  });

  await test('the structured JSON export gives the same products as the CSV', async () => {
    const csv = readJson((await importCsv('same-csv')).out);
    const json = await sync('same-json', ['--merchant', CONFIG, '--file', FEED, '--allow-fixture']);
    assert.strictEqual(json.code, 0, json.errors);
    const cat = readJson(json.out);
    const key = (p) => [p.code, p.name, p.brand, p.category, p.line, p.sizes.join('/'), p.colours.map((c) => c.code).join('/'), p.url].join('|');
    assert.deepStrictEqual(cat.products.map(key), csv.products.map(key));
    assert.strictEqual(cat.feedFormat, 'fynd-catalog-feed/1');
  });

  /* ---------- validation and duplicates ---------- */

  await test('every broken row is refused with its own reason, naming its rows; a dropped photo or price keeps the product, said in the notes', () => {
    const source = createMerchantSource(config());
    const r = read(fs.readFileSync(INVALID, 'utf8'), source, { licensed: source.LICENSED });
    const why = r.rejected.map((x) => [x.code || null, x.rows ? x.rows.join() : `row ${x.row}`, x.error]);
    assert.deepStrictEqual(why, [
      ['NW-HD-1001', 'row 2', 'the row id (SKU) NW-HD-1001-BLK-S is already used by an earlier row'],
      ['NW-HD-1001', 'row 3', 'the same colour and size as an earlier row of NW-HD-1001'],
      ['NW-HD-1001', 'row 4', 'a different brand from NW-HD-1001’s earlier rows'],
      [null, 'row 5', 'a row for merchant "another-merchant", not northwind-fixture'],
      [null, 'row 6', 'item_group_id (or id) is not the brand’s exact product ID'],
      ['NW-TS-3009', '7', 'no product page on the brand’s own site carrying this product’s ID'],
      ['NW-TS-3010', '8', 'no product page on the brand’s own site carrying this product’s ID'],
      ['NW-TS-3012', '10', 'no plain-text name (≤ 160 characters, no markup or control characters)'],
      ['NW-TS-3013', '11', 'no line (men, women, unisex, kids or baby)'],
      ['NW-TS-3014', '12', 'a brand this merchant isn’t authorized to list (or none, where it lists several)']
    ]);
    assert.deepStrictEqual(r.products.map((p) => p.code), ['NW-HD-1001', 'NW-TS-3011', 'NW-TS-3015']);
    assert.strictEqual(r.products.find((p) => p.code === 'NW-TS-3011').images, undefined, 'the off-host photo is dropped');
    assert.strictEqual(r.products.find((p) => p.code === 'NW-TS-3015').price, undefined, 'the unreadable price is dropped, never guessed');
    assert.deepStrictEqual(r.notes, [
      'NW-TS-3011: an image off the brand’s image host, or not this product’s, was dropped',
      'NW-TS-3015: a price that isn’t a plain amount in the market’s currency was dropped'
    ]);
  });

  await test('an export this broken is refused whole: nothing written, the report and status say why', async () => {
    const r = await sync('invalid', ['--merchant', CONFIG, '--file', INVALID, '--allow-fixture']);
    assert.strictEqual(r.code, 1);
    assert.ok(/too-many-rejected/.test(r.errors), r.errors);
    assert.strictEqual(fs.existsSync(r.out), false, 'no catalogue written');
    const report = readJson(r.report);
    assert.deepStrictEqual([report.ok, report.reason, report.written, report.report.rejected], [false, 'too-many-rejected', null, 10]);
    assert.strictEqual(readJson(r.status).lastAttemptOk, false);
  });

  await test('one duplicate SKU in a good export: that row is refused, the rest imported, and the report names it', async () => {
    const lines = fs.readFileSync(CSV, 'utf8').trim().split('\n');
    const dup = lines[1].replace(/,S,68\.00 USD/, ',M,68.00 USD');
    assert.notStrictEqual(dup, lines[1]);
    const file = path.join(tmp, 'one-dup.csv');
    fs.writeFileSync(file, `${lines.concat([dup]).join('\n')}\n`);
    const r = await sync('one-dup', ['--merchant', CONFIG, '--file', file, '--complete', '--allow-fixture']);
    assert.strictEqual(r.code, 0, r.errors);
    const report = readJson(r.report).report;
    assert.deepStrictEqual([report.read, report.rejected], [7, 1]);
    assert.ok(/already used by an earlier row/.test(report.rejectedRows[0].error));
    assert.strictEqual(readJson(r.out).products.find((p) => p.code === 'NW-HD-1001').variants.length, 8, 'the duplicate added nothing');
  });

  await test('the same product twice in a structured export is listed once, and counted as a duplicate', () => {
    const feed = readJson(FEED);
    feed.products.push(Object.assign({}, feed.products[0], { name: 'A second entry under the same code' }));
    const source = createMerchantSource(config());
    const r = read(JSON.stringify(feed), source, { licensed: source.LICENSED });
    assert.deepStrictEqual(r.duplicates, ['NW-HD-1001']);
    assert.strictEqual(r.products.filter((p) => p.code === 'NW-HD-1001').length, 1);
    assert.strictEqual(r.products.find((p) => p.code === 'NW-HD-1001').name, 'Heavyweight Pullover Hoodie', 'the first is kept');
  });

  await test('another merchant\'s structured export is refused whole', async () => {
    const feed = readJson(FEED);
    feed.source.merchant = 'someone-else';
    const r = await sync('wrong-merchant', ['--merchant', CONFIG, '--file', writeJson('wrong-merchant-feed.json', feed), '--allow-fixture']);
    assert.strictEqual(r.code, 1);
    assert.ok(/wrong-merchant/.test(r.errors), r.errors);
    assert.strictEqual(fs.existsSync(r.out), false);
  });

  await test('nothing is imported outside the authorization\'s dates', async () => {
    const ended = config();
    ended.authorization.grantedAt = '2025-01-01';
    ended.authorization.expiresAt = '2025-12-31';
    const r = await importCsv('ended', [], writeJson('cfg-ended.json', ended));
    assert.strictEqual(r.code, 1);
    assert.ok(/not-authorized/.test(r.errors), r.errors);
    assert.strictEqual(fs.existsSync(r.out), false);
    const future = config();
    future.authorization.grantedAt = '2099-01-01';
    assert.strictEqual((await importCsv('future', [], writeJson('cfg-future.json', future))).code, 1);
  });

  /* ---------- test data never reaches customers ---------- */

  await test('the CLI never writes a test merchant\'s catalogue or status into api/_catalog/data — nothing is created there', async () => {
    const before = fs.readdirSync(DATA).sort();
    const logs = [];
    const code = await main(['--merchant', CONFIG, '--file', CSV, '--complete'], { env: {}, log: (l) => logs.push(l), error: (l) => logs.push(l) });
    assert.strictEqual(code, 2);
    assert.ok(/test merchant \(a fixture\)/.test(logs.join('\n')));
    /* --allow-fixture into the customer-facing path is refused too */
    assert.strictEqual(await main(['--merchant', CONFIG, '--file', CSV, '--allow-fixture'], { env: {}, log: () => {}, error: () => {} }), 2);
    assert.deepStrictEqual(fs.readdirSync(DATA).sort(), before);
  });

  await test('a real merchant\'s config with a fixture export is refused at the customer-facing path', async () => {
    const real = config();
    delete real.fixture;
    const feed = readJson(FEED);
    const before = fs.readdirSync(DATA).sort();
    const code = await main(['--merchant', writeJson('cfg-real.json', real), '--file', writeJson('fixture-feed.json', feed), '--status', path.join(tmp, 'real.status.json')], { env: {}, log: () => {}, error: () => {} });
    assert.strictEqual(code, 1);
    assert.deepStrictEqual(fs.readdirSync(DATA).sort(), before);
  });

  await test('the registry refuses a fixture listed for customers, an unmarked test merchant, and every test merchant in a deployment', () => {
    const quiet = { log: () => {} };
    assert.deepStrictEqual(registry.fromEntries([{ config: config() }], quiet), [], 'a fixture in COMMITTED is never listed');
    const unmarked = config();
    delete unmarked.fixture;
    assert.deepStrictEqual(registry.fromEntries([{ config: unmarked }], Object.assign({ test: true }, quiet)), [], 'a test merchant must be marked');
    const env = { FYND_TEST_MERCHANTS: CONFIG };
    assert.strictEqual(registry.testEntries(env).length, 1);
    assert.deepStrictEqual(registry.testEntries(Object.assign({ VERCEL: '1' }, env)), []);
    assert.deepStrictEqual(registry.testEntries(Object.assign({ NODE_ENV: 'production' }, env)), []);
    assert.deepStrictEqual(registry.load(Object.assign({ NODE_ENV: 'production' }, env)).map((s) => s.id), []);
  });

  await test('the store refuses a fixture snapshot as a merchant\'s committed catalogue', async () => {
    const r = await importCsv('as-committed');
    const real = config();
    delete real.fixture;
    const source = createMerchantSource(real, { committed: () => readJson(r.out) });
    const loaded = store.load(source);
    assert.deepStrictEqual([loaded.state, loaded.why, loaded.products.length], ['invalid', 'fixture', 0]);
  });

  await test('what is committed holds no test data: no merchant listed, no fixture in api/_catalog/data, no fixture name anywhere in api/', () => {
    assert.ok(registry.COMMITTED.every((e) => e.config.fixture !== true));
    fs.readdirSync(DATA).filter((f) => f.endsWith('.json')).forEach((f) => {
      const body = JSON.parse(fs.readFileSync(path.join(DATA, f), 'utf8'));
      assert.notStrictEqual(body.fixture, true, `${f} is a fixture`);
    });
    const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
    walk(path.join(REPO, 'api')).forEach((f) => {
      const body = fs.readFileSync(f, 'utf8');
      assert.ok(!/northwind/i.test(body), `${path.relative(REPO, f)} mentions the test merchant`);
    });
  });

  await test('as deployed — no test merchant named, or one named in a production environment — Find Fit browses UNIQLO and the brands listed from Fynd’s own records only, no merchant', () => {
    const plain = inChild({}, 'return require("./api/_sizing/brands").list().map((b) => b.id);');
    assert.deepStrictEqual(plain, ['uniqlo', 'carhartt', 'hm', 'nike', 'zara']);
    const r = path.join(tmp, 'deployed.json');
    fs.copyFileSync(path.join(tmp, 'csv.json'), r);
    const prod = inChild({ NODE_ENV: 'production', FYND_TEST_MERCHANTS: CONFIG, FYND_CATALOG_NORTHWIND_FIXTURE: r }, 'return require("./api/_sizing/brands").list().map((b) => b.id);');
    assert.deepStrictEqual(prod, ['uniqlo', 'carhartt', 'hm', 'nike', 'zara']);
  });

  /* ---------- the snapshot held to the reviewed authorization ---------- */

  const imagesOnly = () => { const c = config(); c.authorization.licensedFields = ['images']; return c; };
  const committedFrom = (catalogue) => () => JSON.parse(JSON.stringify(catalogue));

  await test('a snapshot claiming price and stock under a config that permits only images is refused whole — nothing from it loads', () => {
    const snapshot = readJson(path.join(tmp, 'csv.json'));
    assert.deepStrictEqual(snapshot.licensed, ['colours', 'description', 'images', 'price', 'sizes', 'stock']);
    assert.ok(snapshot.products.some((p) => p.price) && snapshot.products.some((p) => p.variants), 'the snapshot does carry price and stock');
    const real = imagesOnly();
    delete real.fixture;
    const forged = Object.assign({}, snapshot, { fixture: false, licensed: ['images', 'price', 'stock'] });
    const loaded = store.load(createMerchantSource(real, { committed: committedFrom(forged) }), { env: {} });
    assert.deepStrictEqual([loaded.state, loaded.why, loaded.products.length, loaded.catalog], ['invalid', 'licence-exceeds-authorization', 0, null]);
    /* a field no licence can cover is refused the same way */
    const odd = Object.assign({}, forged, { licensed: ['images', 'everything'] });
    assert.strictEqual(store.load(createMerchantSource(real, { committed: committedFrom(odd) }), { env: {} }).why, 'licence-exceeds-authorization');
  });

  await test('narrowing an existing merchant\'s authorization takes its stored catalogue out of service at once: no product, price or stock served from it', () => {
    const snapshot = path.join(tmp, 'csv.json');
    const browse = `
      const b = require('./api/_sizing/brands');
      const m = b.get('northwind-fixture');
      const r = b.browse(m, { limit: '48' });
      return { total: r.total, prices: r.products.filter((p) => p.price).length, stock: r.facets.inStock, notice: r.brand.notice, detail: m.detail('NW-HD-1001') };`;
    /* as authorized when it was imported: listed, with prices */
    const wide = inChild({ FYND_TEST_MERCHANTS: CONFIG, FYND_CATALOG_NORTHWIND_FIXTURE: snapshot }, browse);
    assert.deepStrictEqual([wide.total, wide.prices, wide.stock], [7, 7, true]);
    /* the same stored file, after the reviewed config is narrowed to images */
    const narrowed = writeJson('cfg-images-only.json', imagesOnly());
    const now = inChild({ FYND_TEST_MERCHANTS: narrowed, FYND_CATALOG_NORTHWIND_FIXTURE: snapshot }, browse);
    assert.deepStrictEqual([now.total, now.prices, now.stock, now.detail], [0, 0, false, null]);
    assert.strictEqual(now.notice, 'FIXTURE Northwind Apparel\'s catalogue doesn’t match its current authorization, so none of its products are shown until it is imported again.');
  });

  await test('the authorization served is always the reviewed config\'s: a snapshot\'s own metadata can\'t replace it, and another agreement or merchant is refused', () => {
    const snapshot = Object.assign(readJson(path.join(tmp, 'csv.json')), { fixture: false });
    const real = config();
    delete real.fixture;
    const load = (raw) => store.load(createMerchantSource(real, { committed: committedFrom(raw) }), { env: {} });
    /* metadata rewritten in the file, under the same agreement: loads, but says what the config says */
    const rewritten = load(Object.assign({}, snapshot, { authorization: Object.assign({}, snapshot.authorization, { grantedBy: 'Someone else', expiresAt: '2099-12-31', licensedFields: ['images'] }) }));
    assert.strictEqual(rewritten.state, 'loaded');
    assert.deepStrictEqual(rewritten.catalog.authorization, { grantedBy: real.authorization.grantedBy, reference: real.authorization.reference, grantedAt: real.authorization.grantedAt, expiresAt: null, licensedFields: real.authorization.licensedFields });
    assert.strictEqual(rewritten.catalog.merchant, 'northwind-fixture');
    /* imported under another agreement, or none recorded */
    assert.strictEqual(load(Object.assign({}, snapshot, { authorization: Object.assign({}, snapshot.authorization, { reference: 'A different agreement' }) })).why, 'authorization-mismatch');
    const unrecorded = Object.assign({}, snapshot);
    delete unrecorded.authorization;
    assert.strictEqual(load(unrecorded).why, 'authorization-mismatch');
    /* another merchant's snapshot, or one that names none */
    assert.strictEqual(load(Object.assign({}, snapshot, { merchant: 'someone-else' })).why, 'not this merchant\'s catalogue');
    const anonymous = Object.assign({}, snapshot);
    delete anonymous.merchant;
    assert.strictEqual(load(anonymous).why, 'not this merchant\'s catalogue');
  });

  /* ---------- the test override, never in a deployment ---------- */

  await test('in Vercel or production, FYND_CATALOG_<ID> is ignored: a committed merchant serves only its committed catalogue, never the fixture the variable names', () => {
    const fixtureFile = path.join(tmp, 'csv.json');
    const committed = Object.assign(readJson(fixtureFile), { fixture: false, products: readJson(fixtureFile).products.slice(0, 2) });
    const real = config();
    delete real.fixture;
    const source = createMerchantSource(real, { committed: committedFrom(committed) });
    const named = { FYND_CATALOG_NORTHWIND_FIXTURE: fixtureFile };
    /* outside a deployment the override still works, as tests need */
    const test = store.load(source, { env: named });
    assert.deepStrictEqual([test.state, test.products.length, test.catalog.fixture], ['loaded', 7, true]);
    [{ VERCEL: '1' }, { NODE_ENV: 'production' }].forEach((where) => {
      const loaded = store.load(source, { env: Object.assign({}, named, where) });
      assert.deepStrictEqual([loaded.state, loaded.products.length, loaded.catalog.fixture], ['loaded', 2, false], JSON.stringify(where));
    });
  });

  await test('in Vercel or production, a fixture never loads for a committed merchant — not committed in its place, and not named by FYND_CATALOG_<ID>', () => {
    const fixtureFile = path.join(tmp, 'csv.json');
    const real = config();
    delete real.fixture;
    const named = { FYND_CATALOG_NORTHWIND_FIXTURE: fixtureFile };
    /* the fixture committed in the merchant's place */
    const asCommitted = createMerchantSource(real, { committed: committedFrom(readJson(fixtureFile)) });
    /* no committed catalogue at all */
    const none = createMerchantSource(real);
    /* in the process's own environment, as a deployment sets it, put back after */
    const withEnv = (vars, fn) => {
      const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
      Object.assign(process.env, vars);
      try { return fn(); } finally { Object.entries(saved).forEach(([k, v]) => { if (v === undefined) delete process.env[k]; else process.env[k] = v; }); }
    };
    [{ VERCEL: '1' }, { NODE_ENV: 'production' }].forEach((where) => {
      const vars = Object.assign({}, named, where);
      const a = withEnv(vars, () => store.load(asCommitted));
      assert.deepStrictEqual([a.state, a.why, a.products.length], ['invalid', 'fixture', 0], JSON.stringify(where));
      const b = withEnv(vars, () => store.load(none));
      assert.deepStrictEqual([b.state, b.products.length], ['none', 0], JSON.stringify(where));
    });
    /* outside a deployment the named test catalogue still loads */
    assert.strictEqual(withEnv(named, () => store.load(none)).state, 'loaded');
  });

  await test('the same for UNIQLO: FYND_CATALOG_UNIQLO_US connects a test catalogue outside a deployment, and nothing in Vercel or production', async () => {
    const r = await sync('uq-fixture', ['--source', 'uniqlo-us', '--file', path.join(__dirname, 'fixtures/catalog-feed/uniqlo-feed-v1.json'), '--allow-fixture', '--licensed', 'images,colours,sizes,price,stock']);
    assert.strictEqual(r.code, 0, r.errors);
    const ask = 'const u = require("./api/_sizing/brands").get("uniqlo"); return { connected: u.catalogue().connected, listed: u.products().length };';
    const test = inChild({ FYND_CATALOG_UNIQLO_US: r.out }, ask);
    assert.strictEqual(test.connected, true);
    assert.ok(test.listed > 5);
    [{ VERCEL: '1' }, { NODE_ENV: 'production' }].forEach((where) => {
      assert.deepStrictEqual(inChild(Object.assign({ FYND_CATALOG_UNIQLO_US: r.out }, where), ask), { connected: false, listed: 5 }, JSON.stringify(where));
    });
  });

  /* ---------- in Find Fit's search ---------- */

  const TEST_ENV = { FYND_TEST_MERCHANTS: CONFIG, FYND_CATALOG_NORTHWIND_FIXTURE: path.join(tmp, 'csv.json') };

  await test('imported, the test merchant is a brand Find Fit browses: searched, filtered by category, brand, colour and size, paged and sorted', () => {
    const r = inChild(TEST_ENV, `
      const b = require('./api/_sizing/brands');
      const m = b.get('northwind-fixture');
      const s = (q) => { const r = b.browse(m, q); return { total: r.total, codes: r.products.map((p) => p.code) }; };
      return {
        list: b.list().map((x) => [x.id, x.count]),
        all: s({}), hoodie: s({ q: 'hoodie' }), tees: s({ category: 'tshirts' }), black: s({ colour: 'black' }),
        xs: s({ size: 'XS' }), harbor: s({ vendor: 'fixture-harbor-supply' }), women: s({ line: 'women' }),
        page2: s({ limit: '2', offset: '2' }), cheap: s({ sort: 'price-asc' }), byName: s({ sort: 'name' }),
        facets: b.browse(m, {}).facets
      };`);
    assert.deepStrictEqual(r.list, [['uniqlo', 5], ['carhartt', 2], ['hm', 1], ['nike', 3], ['zara', 5], ['northwind-fixture', 7]]);
    assert.strictEqual(r.all.total, 7);
    assert.deepStrictEqual(r.hoodie.codes.slice(0, 2), ['NW-HD-1001', 'NW-HD-1002']);
    assert.deepStrictEqual(r.tees.codes, ['NW-TS-3001', 'NW-TS-3002']);
    assert.deepStrictEqual(r.black.codes.sort(), ['NW-CR-2001', 'NW-HD-1001', 'NW-TS-3001']);
    assert.deepStrictEqual(r.xs.codes.sort(), ['NW-CR-2001', 'NW-HD-1002', 'NW-TS-3002']);
    assert.deepStrictEqual(r.harbor.codes, ['NW-HB-5001']);
    assert.ok(r.women.codes.includes('NW-CR-2001') && r.women.codes.includes('NW-HD-1002'), 'a unisex hoodie is in women\'s too');
    assert.deepStrictEqual([r.page2.total, r.page2.codes.length], [7, 2]);
    assert.deepStrictEqual(r.cheap.codes, ['NW-TS-3001', 'NW-TS-3002', 'NW-CR-2001', 'NW-HD-1002', 'NW-PT-4001', 'NW-HD-1001', 'NW-HB-5001']);
    /* names A–Z: Harbor, Heavyweight, Midweight, Organic, Relaxed, Straight, Zip-Front */
    assert.deepStrictEqual(r.byName.codes, ['NW-HB-5001', 'NW-HD-1001', 'NW-CR-2001', 'NW-TS-3001', 'NW-TS-3002', 'NW-PT-4001', 'NW-HD-1002']);
    assert.deepStrictEqual(r.facets.vendors.map((v) => [v.value, v.count]), [['fixture-harbor-supply', 1], ['fixture-northwind', 6]]);
    assert.deepStrictEqual(r.facets.sorts, ['featured', 'name', 'price-asc', 'price-desc']);
    assert.strictEqual(r.facets.inStock, true);
  });

  await test('listed apart from sized: every product is shown with "no saved chart", and its sizing decision is INSUFFICIENT_DATA — no size from a label', () => {
    const r = inChild(TEST_ENV, `
      const b = require('./api/_sizing/brands');
      const m = b.get('northwind-fixture');
      const cards = b.browse(m, { limit: '48' }).products;
      const d = m.detail('NW-HD-1002');
      return { cards, d };`);
    assert.strictEqual(r.cards.length, 7);
    r.cards.forEach((c) => {
      assert.deepStrictEqual(c.status, { catalogue: 'merchant', chart: 'none', garment: 'none', comparable: false });
      assert.strictEqual(c.holds, 'live-only');
      assert.ok(c.imageUrl.startsWith('https://images.northwind.example/'));
    });
    assert.deepStrictEqual([r.d.sizing.record, r.d.sizing.decision.outcome, r.d.sizing.decision.reasons], [null, 'INSUFFICIENT_DATA', [{ code: 'no-record' }]]);
    assert.strictEqual(r.d.sizes.source, 'FIXTURE Northwind Apparel\'s own catalogue, updated ' + NOW.slice(0, 10) + ' — size labels only, not measurements');
    assert.ok(r.d.missing.includes('fit') && r.d.missing.includes('fabric'));
    assert.deepStrictEqual([r.d.retailer, r.d.brand, r.d.imageHosts, r.d.pageHosts], ['FIXTURE Northwind Apparel', 'FIXTURE Northwind', ['images.northwind.example'], ['www.northwind.example']]);
    assert.deepStrictEqual(r.d.price, { currency: 'USD', amount: 5900, was: 7400, source: r.d.price.source });
    assert.strictEqual(r.d.catalogue.authorization.reference, 'FIXTURE test authorization (not an agreement)');
  });

  await test('through the real endpoint: ?brands=1 lists it, ?brand= searches it, ?brand=&detail= opens a product', () => {
    const r = inChild(TEST_ENV, `
      const handler = require('./api/size-recommendation');
      const call = (query) => new Promise((resolve) => {
        const res = { headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.code = c; return this; }, json(p) { resolve({ code: this.code, body: p }); return this; }, end() { resolve({ code: this.code }); } };
        handler({ method: 'GET', query, headers: {} }, res);
      });
      return { brands: await call({ brands: '1' }), search: await call({ brand: 'northwind-fixture', q: 'tee', size: 'XS' }), detail: await call({ brand: 'northwind-fixture', detail: 'NW-TS-3002' }), missing: await call({ brand: 'northwind-fixture', detail: 'NW-XX-0000' }) };`);
    assert.deepStrictEqual(r.brands.body.brands.map((b) => b.id), ['uniqlo', 'carhartt', 'hm', 'nike', 'zara', 'northwind-fixture']);
    assert.deepStrictEqual([r.search.code, r.search.body.total, r.search.body.products.map((p) => p.code)], [200, 1, ['NW-TS-3002']]);
    assert.deepStrictEqual([r.search.body.brand.merchant, r.search.body.brand.imageHosts], [true, ['images.northwind.example']]);
    assert.deepStrictEqual([r.detail.code, r.detail.body.product.code, r.detail.body.product.sizing.decision.outcome], [200, 'NW-TS-3002', 'INSUFFICIENT_DATA']);
    assert.strictEqual(r.missing.code, 404);
  });

  await test('prices and stock stop showing after 48 hours, the catalogue after 30 days, and every product once the authorization ends', async () => {
    /* the store reads `now` as a timestamp, as every catalogue caller passes it */
    const days = (n) => Date.now() + n * 86400000;
    const isoDay = (n) => new Date(days(n)).toISOString().slice(0, 10);
    const r = inChild(TEST_ENV, `
      const b = require('./api/_sizing/brands');
      const m = b.get('northwind-fixture');
      const at = (iso) => { const s = m.search({}, iso); return { total: s.total, price: Boolean(s.products[0] && s.products[0].price), stock: s.facets.inStock, notice: m.noticeAt(iso) }; };
      return { now: at(${JSON.stringify(days(0))}), later: at(${JSON.stringify(days(3))}), stale: at(${JSON.stringify(days(31))}) };`);
    assert.deepStrictEqual([r.now.total, r.now.price, r.now.stock, r.now.notice], [7, true, true, null]);
    assert.deepStrictEqual([r.later.total, r.later.price, r.later.stock], [7, false, false]);
    assert.ok(/Prices and stock aren’t shown/.test(r.later.notice));
    assert.deepStrictEqual([r.stale.total], [0]);
    /* an authorization that ends tomorrow: listed today, gone the day after */
    const ending = config();
    ending.authorization.expiresAt = isoDay(1);
    const cfg = writeJson('cfg-ending.json', ending);
    const e = inChild({ FYND_TEST_MERCHANTS: cfg, FYND_CATALOG_NORTHWIND_FIXTURE: path.join(tmp, 'csv.json') }, `
      const m = require('./api/_sizing/brands').get('northwind-fixture');
      return { today: m.search({}).total, after: m.search({}, ${JSON.stringify(days(2))}).total, notice: m.noticeAt(${JSON.stringify(days(2))}) };`);
    assert.deepStrictEqual([e.today, e.after], [7, 0]);
    assert.ok(/authorization .* isn’t current/.test(e.notice), e.notice);
  });

  /* ---------- a Shopify export, a Merchant Center XML feed, revocation, the dry run ---------- */
  const SHOPIFY_CONFIG = path.join(FIX, 'northwind-shopify-merchant.json');
  const SHOPIFY_CSV = path.join(FIX, 'northwind-shopify.csv');
  const SHOPIFY_NEW = path.join(FIX, 'northwind-shopify-new-columns.csv');
  const XML_CONFIG = path.join(FIX, 'northwind-xml-merchant.json');
  const XML_FEED = path.join(FIX, 'northwind-merchant-feed.xml');
  const XML_ENTITY = path.join(FIX, 'northwind-xml-entity.xml');
  const shopifyConfig = () => JSON.parse(fs.readFileSync(SHOPIFY_CONFIG, 'utf8'));
  const readWith = (cfg, file, opts) => {
    const a = createMerchantSource(cfg);
    return read(fs.readFileSync(file, 'utf8'), a, Object.assign({ licensed: a.LICENSED, complete: true }, opts || {}));
  };
  const MEASUREMENT_KEYS = /chest|length|sleeve|shoulder|waist|inseam|measure/i;

  await test('a Shopify export is read as Shopify writes it: one product per handle, its variants, colours, sizes, photos, sale price and tracked stock; a draft is never listed; a handle that can’t be a code is refused by its own line', () => {
    const r = readWith(shopifyConfig(), SHOPIFY_CSV);
    assert.strictEqual(r.header.format, 'shopify-csv');
    assert.deepStrictEqual(r.products.map((p) => p.code), ['FIXTURE-LOOP-BACK-HOODIE', 'FIXTURE-POCKET-TEE', 'FIXTURE-ONE-SIZE-BEANIE']);
    const hoodie = r.products[0];
    assert.strictEqual(hoodie.url, 'https://shop.northwind.example/products/fixture-loop-back-hoodie', 'the page from the config’s productUrl and the handle');
    assert.deepStrictEqual([hoodie.brand, hoodie.category, hoodie.line], ['FIXTURE Northwind', 'sweatshirts-hoodies', 'men']);
    assert.deepStrictEqual(hoodie.sizes, ['S', 'M', 'L'], 'size labels as sold');
    assert.deepStrictEqual(hoodie.colours.map((c) => c.name), ['Heather Grey', 'Navy']);
    assert.deepStrictEqual(hoodie.images, ['https://cdn.northwind.example/files/lbh-grey.jpg', 'https://cdn.northwind.example/files/lbh-grey-back.jpg', 'https://cdn.northwind.example/files/lbh-navy.jpg']);
    /* the navy variant's compare-at price makes 60.00 a sale price; prices vary across variants */
    assert.deepStrictEqual(hoodie.price, { currency: 'USD', amount: 6000, was: 7200, varies: true });
    /* tracked stock only: 4 → in stock, 0 with "deny" → out of stock, 0 with "continue" → not known */
    assert.deepStrictEqual(hoodie.variants, [{ colour: 'HEATHERG', size: 'S', availability: 'in_stock' }, { colour: 'HEATHERG', size: 'M', availability: 'out_of_stock' }, { colour: 'HEATHERG', size: 'L', availability: 'in_stock' }]);
    /* untracked stock is never guessed; a one-variant product has no size or colour made up */
    assert.strictEqual(r.products[1].availability, undefined);
    assert.deepStrictEqual([r.products[2].sizes, r.products[2].colours], [undefined, undefined]);
    /* a draft, unpublished product: read as discontinued, never listed */
    assert.deepStrictEqual(r.discontinued, ['FIXTURE-DRAFT-CREW']);
    assert.strictEqual(r.header.notLive, 1);
    assert.deepStrictEqual(r.products[1].sizes, ['S', 'M', 'L']);
    /* the bad handle: refused, named by its line in Shopify's file (header = line 1) */
    assert.deepStrictEqual(r.rejected, [{ row: 11, error: 'item_group_id (or id) is not the brand’s exact product ID' }]);
    assert.ok(r.notes.some((n) => /row 11: the handle "Fixture_Bad Handle!"/.test(n)), r.notes.join('\n'));
    /* an off-host photo is dropped, said for that product only (a photo repeated on rows is not "dropped") */
    assert.deepStrictEqual(r.notes.filter((n) => /image off/.test(n)), ['FIXTURE-POCKET-TEE: an image off the brand’s image host, or not this product’s, was dropped']);
    /* a feed's sizes are labels: no product carries a measurement */
    r.products.forEach((p) => assert.ok(!Object.keys(p).some((k) => MEASUREMENT_KEYS.test(k)), JSON.stringify(Object.keys(p))));
  });

  await test('Shopify’s newer export, with its renamed columns (URL handle, SKU, Price, Product image URL…), reads into the same product', () => {
    const legacy = readWith(shopifyConfig(), SHOPIFY_CSV).products[0];
    const renamed = readWith(shopifyConfig(), SHOPIFY_NEW).products;
    assert.strictEqual(renamed.length, 1);
    assert.deepStrictEqual(renamed[0], legacy);
  });

  await test('a Shopify export is read only for a merchant whose config says so, and with a product page address; a config’s declared format refuses any other file', () => {
    const errorOf = (fn) => { try { fn(); return null; } catch (err) { return err.reason; } };
    /* the generic merchant (no feed.format) is never handed a Shopify file as if it were its rows */
    assert.strictEqual(errorOf(() => readWith(config(), SHOPIFY_CSV)), 'wrong-format');
    /* the Shopify merchant is never handed the generic rows, a Fynd feed or an XML feed */
    assert.strictEqual(errorOf(() => readWith(shopifyConfig(), CSV)), 'wrong-format');
    const ownFeed = readJson(FEED);
    ownFeed.source.merchant = 'northwind-shopify-fixture';
    assert.strictEqual(errorOf(() => readWith(shopifyConfig(), writeJson('own-feed.json', ownFeed))), 'wrong-format');
    assert.strictEqual(errorOf(() => readWith(shopifyConfig(), XML_FEED)), 'wrong-format');
    /* the config's own checks */
    const bad = (change) => { const c = shopifyConfig(); change(c); return validateConfig(c).map((e) => e.field); };
    assert.deepStrictEqual(bad((c) => { delete c.feed.productUrl; }), ['feed.productUrl']);
    assert.deepStrictEqual(bad((c) => { c.feed.productUrl = 'https://elsewhere.example/products/{handle}'; }), ['feed.productUrl'], 'off the merchant’s page hosts');
    assert.deepStrictEqual(bad((c) => { c.feed.productUrl = 'http://shop.northwind.example/products/{handle}'; }), ['feed.productUrl'], 'https only');
    assert.deepStrictEqual(bad((c) => { c.feed.productUrl = 'https://shop.northwind.example/products/x?h={handle}'; }), ['feed.productUrl'], 'the handle in the path');
    assert.deepStrictEqual(bad((c) => { c.productPages.codeInPath = false; }), ['productPages.codeInPath']);
    assert.deepStrictEqual(bad((c) => { c.feed.format = 'magento-xml'; }), ['feed.format', 'feed.productUrl'], 'an unknown format, and a productUrl only Shopify’s may have');
    assert.deepStrictEqual(bad((c) => { c.feed = { format: 'product-feed-rows', productUrl: 'https://shop.northwind.example/products/{handle}' }; }), ['feed.productUrl']);
  });

  await test('a Google Merchant Center XML feed is read item by item — CDATA, the five entities and character references — a nested field skipped, an off-site page refused; a DTD or entity declaration, an unknown entity, or no Google namespace refuses the whole feed', () => {
    const cfg = JSON.parse(fs.readFileSync(XML_CONFIG, 'utf8'));
    const r = readWith(cfg, XML_FEED);
    assert.strictEqual(r.header.format, 'google-merchant-xml');
    assert.deepStrictEqual(r.products.map((p) => [p.code, p.name, p.brand, p.category, p.line]), [
      ['NW-HD-1001', 'Heavyweight Pullover Hoodie', 'FIXTURE Northwind', 'sweatshirts-hoodies', 'men'],
      ['NW-TS-2002', 'Pocket Tee & Co. — White', 'FIXTURE Harbor Supply', 'tshirts', 'unisex']
    ]);
    assert.strictEqual(r.products[0].description, 'A 400 gsm cotton-blend hoodie with a lined hood.', 'from CDATA');
    assert.deepStrictEqual(r.products[0].price, { currency: 'USD', amount: 6800, was: null }, 'never the nested <g:shipping><g:price>');
    assert.deepStrictEqual(r.products[1].price, { currency: 'USD', amount: 2100, was: 2800 });
    assert.deepStrictEqual(r.rejected, [{ row: 3, code: 'NW-JK-3003', error: 'no product page on the brand’s own site carrying this product’s ID', rows: [4] }]);
    const errorOf = (body) => { try { read(body, createMerchantSource(cfg), { licensed: [] }); return null; } catch (err) { return err.reason; } };
    assert.strictEqual(errorOf(fs.readFileSync(XML_ENTITY, 'utf8')), 'xml-dtd');
    const xml = fs.readFileSync(XML_FEED, 'utf8');
    assert.strictEqual(errorOf(xml.replace('Heavyweight Pullover Hoodie', 'Heavyweight &copy; Hoodie')), 'xml-entity');
    assert.strictEqual(errorOf(xml.replace('xmlns:g="http://base.google.com/ns/1.0"', '')), 'not-merchant-xml');
    /* an HTML page is no feed of any kind: refused as the import always has */
    assert.strictEqual(errorOf('<html><body>not a feed</body></html>'), 'unknown-format');
    assert.strictEqual(errorOf(xml.replace('</rss>', '').replace(/<\/item>\s*<\/channel>/, '</channel>')), 'bad-xml');
    /* a comment never yields a field */
    const commented = readWith(cfg, writeJsonRaw('commented.xml', xml.replace('<g:size>S</g:size>', '<!-- <g:size>XXL</g:size> --><g:size>S</g:size>')));
    assert.deepStrictEqual(commented.products[0].sizes, ['S', 'M']);
  });

  await test('an authorization the merchant withdrew (revokedAt) is checked like an end date: refused in the config when malformed, refused by the CLI from that day (reason "revoked"), and its catalogue served to no one from then', async () => {
    const c = config();
    c.authorization.revokedAt = '2025-12-31';
    assert.deepStrictEqual(validateConfig(c).map((e) => e.field), ['authorization.revokedAt'], 'withdrawn before it was granted');
    c.authorization.revokedAt = '31/12/2026';
    assert.deepStrictEqual(validateConfig(c).map((e) => e.field), ['authorization.revokedAt']);
    const today = NOW.slice(0, 10);
    const revoked = config();
    revoked.authorization.revokedAt = today;
    const src = createMerchantSource(revoked);
    assert.deepStrictEqual([src.authorizedAt(NOW), /^withdrawn by the merchant on /.test(src.authorizationGap(NOW))], [false, true]);
    const yesterday = new Date(Date.parse(NOW) - 86400000).toISOString();
    assert.strictEqual(src.authorizedAt(yesterday), true, 'in force before the day it was withdrawn');
    const run = await sync('revoked', ['--merchant', writeJson('cfg-revoked.json', revoked), '--file', CSV, '--complete', '--allow-fixture']);
    assert.strictEqual(run.code, 1);
    assert.strictEqual(readJson(run.report).reason, 'revoked');
    assert.ok(/withdrawn/.test(run.errors), run.errors);
    assert.ok(!fs.existsSync(run.out), 'nothing written');
    /* a catalogue already imported is served to no one once the authorization is withdrawn */
    const listed = await importCsv('revoke-served');
    assert.strictEqual(listed.code, 0);
    const later = config();
    later.authorization.revokedAt = today;
    const served = inChild({ FYND_TEST_MERCHANTS: writeJson('cfg-revoked-served.json', later), FYND_CATALOG_NORTHWIND_FIXTURE: listed.out }, `
      const m = require('./api/_sizing/brands').get('northwind-fixture');
      return { total: m.search({}).total, notice: m.noticeAt() };`);
    assert.strictEqual(served.total, 0);
    assert.ok(/isn’t current/.test(served.notice), served.notice);
  });

  await test('the dry run says what a sync would do, product by product — added, updated, removed with its reason — in plain lines and in the report; nothing is written', async () => {
    const first = await sync('dry-first', ['--merchant', SHOPIFY_CONFIG, '--file', SHOPIFY_CSV, '--complete', '--allow-fixture', '--dry-run']);
    assert.strictEqual(first.code, 0);
    assert.ok(!fs.existsSync(first.out) && !fs.existsSync(first.status), 'a dry run writes no catalogue or status');
    const report = readJson(first.report);
    assert.deepStrictEqual(report.report.changes.added, ['FIXTURE-LOOP-BACK-HOODIE', 'FIXTURE-POCKET-TEE', 'FIXTURE-ONE-SIZE-BEANIE'], 'in the feed’s own order');
    assert.strictEqual(report.written, null);
    assert.ok(/Dry run for FIXTURE Northwind Shopify Store \(northwind-shopify-fixture\): a shopify-csv feed, complete\./.test(first.logs), first.logs);
    assert.ok(/would add 3 \(FIXTURE-LOOP-BACK-HOODIE, FIXTURE-POCKET-TEE, FIXTURE-ONE-SIZE-BEANIE\); update 0; keep unchanged 0; remove 0/.test(first.logs), first.logs);
    assert.ok(/rejected row 11: item_group_id/.test(first.logs));
    assert.ok(/not live 1/.test(first.logs));
    /* written, then the same export without the beanie (and the bad row) and with a new price: updated and removed, by name */
    const written = await sync('dry-second', ['--merchant', SHOPIFY_CONFIG, '--file', SHOPIFY_CSV, '--complete', '--allow-fixture']);
    assert.strictEqual(written.code, 0);
    const changed = fs.readFileSync(SHOPIFY_CSV, 'utf8').split('\n').filter((l) => !l.startsWith('fixture-one-size-beanie') && !l.startsWith('Fixture_Bad')).join('\n').replace('NWS-PT-S,200,,,deny,manual,28.00', 'NWS-PT-S,200,,,deny,manual,26.00');
    const next = await main(['--merchant', SHOPIFY_CONFIG, '--file', writeJsonRaw('changed.csv', changed), '--complete', '--allow-fixture', '--dry-run', '--out', written.out, '--status', written.status, '--report', path.join(tmp, 'dry-third.report.json'), '--now', NOW], { env: {}, log: () => {}, error: () => {} });
    assert.strictEqual(next, 0);
    const third = readJson(path.join(tmp, 'dry-third.report.json')).report;
    assert.deepStrictEqual([third.changes.added, third.changes.updated, third.changes.removed], [[], ['FIXTURE-POCKET-TEE'], [{ code: 'FIXTURE-ONE-SIZE-BEANIE', reason: 'absent-from-complete-feed' }]]);
    /* where the catalogue came from and under what, kept with it */
    const cat = readJson(written.out);
    assert.deepStrictEqual([cat.merchant, cat.feedFormat, cat.sourceName, cat.authorization.reference, cat.authorization.licensedFields], ['northwind-shopify-fixture', 'shopify-csv', 'FIXTURE Northwind Shopify Store — supplied by the merchant', 'FIXTURE test authorization for a Shopify export (not an agreement)', ['images', 'colours', 'sizes', 'price', 'stock']]);
  });

  await test('a merchant’s catalogue reaches the customer-facing path only with --write: without it the run is a dry run, says how to write it, and nothing is created there', async () => {
    const real = config();
    delete real.fixture;
    const cfg = writeJson('cfg-real-held.json', real);
    const before = fs.readdirSync(DATA).sort();
    const logs = [];
    const code = await main(['--merchant', cfg, '--file', CSV, '--complete', '--now', NOW], { env: {}, log: (l) => logs.push(l), error: (l) => logs.push(l) });
    assert.strictEqual(code, 0);
    assert.ok(/Dry run: nothing written\. To write FIXTURE Northwind Apparel's catalogue to api[\\/]_catalog[\\/]data[\\/]northwind-fixture\.json, read this report, then run again with --write\./.test(logs.join('\n')), logs.join('\n'));
    assert.deepStrictEqual(fs.readdirSync(DATA).sort(), before, 'nothing written to api/_catalog/data');
    assert.strictEqual(await main(['--merchant', cfg, '--file', CSV, '--dry-run', '--write'], { env: {}, log: () => {}, error: () => {} }), 2, 'one of --dry-run or --write');
  });

  await test('an export without an authorization, or whose merchant isn’t listed, is never imported or served', async () => {
    const none = config();
    delete none.authorization;
    const logs = [];
    assert.strictEqual(await main(['--merchant', writeJson('cfg-none.json', none), '--file', CSV, '--dry-run'], { env: {}, log: () => {}, error: (l) => logs.push(l) }), 2);
    assert.ok(/authorization: Record who authorized Fynd/.test(logs.join('\n')));
    /* a merchant not in COMMITTED (and no test merchant named) is not a brand Find Fit lists */
    const listed = inChild({}, `return require('./api/_sizing/brands').list().map((b) => b.id);`);
    assert.ok(!listed.includes('northwind-fixture') && !listed.includes('northwind-shopify-fixture'), listed.join(','));
  });

  fs.rmSync(tmp, { recursive: true, force: true });
  out(`\n${passed} passed, ${failures.length} failed\n\n`);
  process.exit(failures.length ? 1 : 0);
})();
