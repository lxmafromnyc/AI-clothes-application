#!/usr/bin/env node
/* =========================================================
   Fynd — the local evidence capture, in Chromium, offline

     node scripts/test-evidence-capture.js

   scripts/capture-evidence.js against an invented shop
   (scripts/fixtures/evidence-shop.js) served from an in-process transport
   under an injected test policy — api/_sizing/page-access.js DOMAINS stays
   empty, and as deployed every retailer is refused. Then
   scripts/extract-evidence.js reads what was saved, in a script-disabled
   browser, and scripts/compare-evidence.js sets it beside the record.

   Checks: the five states captured and proved (tab, unit, every size);
   FyndSizing on every request; domain, robots.txt and redirect refusals,
   nothing fetched from a refused address; a unit switch that doesn't
   switch and a missing size refused; each file's sha256 from its bytes and
   in its name, never overwritten; the DOM snapshot typed as one; draft
   manifest entries complete for an automated capture; nothing written in
   the repository, nothing verified.

   A fixture test: no request leaves this machine, and passing says
   nothing about any retailer's page.
   ========================================================= */

'use strict';

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

global.fetch = async (url) => { throw new Error(`unexpected outbound request to ${url}`); };

const ROOT = path.join(__dirname, '..');
const pageAccess = require('../api/_sizing/page-access');
const charts = require('../api/_sizing/chart');
const schema = require('../api/_sizing/schema');
const sizing = require('../api/_sizing/records');
const Capture = require('./capture-evidence');
const Extract = require('./extract-evidence');
const Compare = require('./compare-evidence');
const { ADAPTERS } = require('./evidence-adapters');
const Shop = require('./fixtures/evidence-shop');

let passed = 0;
const failures = [];
async function test(name, fn) {
  try { await fn(); passed += 1; console.log(`  ok    ${name}`); }
  catch (err) { failures.push(name); console.log(`  FAIL  ${name}\n        ${String(err && err.stack || err).split('\n').slice(0, 8).join('\n        ')}`); }
}

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const E455365 = 'uniqlo-e455365-supima-cotton-tshirt-us';
const RECORD = Shop.fixtureRecord(sizing.byId(E455365));
const OPERATOR = 'Grace Operator';
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'fynd-capture-'));

/* every tracked file the pipeline must never touch, by hash */
function repoState() {
  const files = [path.join(ROOT, 'api', '_sizing', 'approvals.json'), path.join(ROOT, 'api', '_sizing', 'evidence', 'manifest.json')]
    .concat(fs.readdirSync(path.join(ROOT, 'api', '_sizing', 'records')).map((f) => path.join(ROOT, 'api', '_sizing', 'records', f)));
  return { files: files.map((f) => [path.relative(ROOT, f), sha(fs.readFileSync(f))]), evidence: fs.readdirSync(path.join(ROOT, 'api', '_sizing', 'evidence')).sort() };
}

(async () => {
  console.log('test-evidence-capture');
  const before = repoState();

  let chromium = null;
  try { ({ chromium } = require('playwright')); } catch (err) { chromium = null; }
  let probe = null;
  if (chromium) { try { probe = await chromium.launch(); await probe.close(); } catch (err) { probe = null; } }
  await test('Chromium launches (a suite that can’t run its browser fails, never skips)', () => assert.ok(probe, 'Chromium did not launch'));

  const run = async (opts) => {
    const shop = Shop.shopTransport(opts.routes || Shop.shopRoutes(opts.page));
    const outDir = opts.outDir || tmp();
    const r = await Capture.capture(Object.assign({ record: RECORD, adapter: ADAPTERS['uniqlo-us'], operator: OPERATOR, outDir, transport: shop.fetch, noCache: true, chromium, timeoutMs: 15000 }, opts.extra || {}));
    return { r, shop, outDir };
  };

  console.log('\nas deployed');

  await test('as deployed, DOMAINS is empty and the real E455365 capture is refused before a browser starts: nothing fetched, nothing written', async () => {
    pageAccess.setPolicy(null);
    assert.deepStrictEqual(Object.keys(pageAccess.DOMAINS), []);
    const outDir = tmp();
    const asked = [];
    const neverLaunch = { launch: async () => { throw new Error('the browser must not start'); } };
    const r = await Capture.capture({ record: sizing.byId(E455365), operator: OPERATOR, outDir, transport: async (u) => { asked.push(u); throw new Error('no'); }, chromium: neverLaunch });
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.refused, 'unreviewed');
    assert.match(r.problems[0], /no reviewed terms permitting automated retrieval/);
    assert.deepStrictEqual(asked, []);
    assert.deepStrictEqual(fs.readdirSync(outDir), []);
  });

  if (!probe) { console.log(`\n${passed} passed, ${failures.length + 1} failed`); process.exit(1); }

  pageAccess.setPolicy(Shop.TEST_POLICY);

  console.log('\nthe five states, captured');
  const good = await run({});
  const files = () => fs.readdirSync(good.outDir).filter((f) => f !== 'capture-log.json').sort();

  await test('all five states are captured and proved: product page; Product Size and Body Size, each in inches and centimetres', () => {
    assert.deepStrictEqual(good.r.problems, []);
    assert.strictEqual(good.r.ok, true);
    assert.deepStrictEqual(good.r.states.map((s) => [s.state, s.ok]), [['product-page', true], ['product-size-in', true], ['product-size-cm', true], ['body-size-in', true], ['body-size-cm', true]]);
    assert.deepStrictEqual(good.r.states[0].identity.productIds, Shop.PRODUCT_IDS);
    assert.strictEqual(good.r.states[0].identity.title, Shop.TITLE);
  });

  await test('three forms per state, each named <state>.<first 12 of its sha256>.<ext>, the name and hash from the bytes on disk', () => {
    assert.strictEqual(files().length, 15);
    files().forEach((f) => {
      const m = /^([a-z-]+)\.([0-9a-f]{12})\.(mhtml|png|html)$/.exec(f);
      assert.ok(m, f);
      const h = sha(fs.readFileSync(path.join(good.outDir, f)));
      assert.strictEqual(h.slice(0, 12), m[2], f);
      const draft = good.r.drafts.find((d) => d.path.endsWith(`/${f}`));
      assert.ok(draft, `${f} has a draft entry`);
      assert.strictEqual(draft.sha256, h, f);
    });
    const mh = files().find((f) => f.startsWith('product-size-in.') && f.endsWith('.mhtml'));
    assert.match(fs.readFileSync(path.join(good.outDir, mh), 'utf8').slice(0, 400), /MIME-Version|Content-Type: multipart\/related/i, 'an MHTML archive');
    const png = files().find((f) => f.endsWith('.png'));
    assert.deepStrictEqual([...fs.readFileSync(path.join(good.outDir, png)).subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47], 'a PNG');
  });

  await test('draft manifest entries: complete for an automated capture, the person in capturedBy, the DOM snapshot typed dom-snapshot-html — and none is written to the repository', () => {
    assert.strictEqual(good.r.drafts.length, 15);
    good.r.drafts.forEach((d) => {
      assert.deepStrictEqual(schema.manifestEntryProblems(d), [], d.id);
      assert.strictEqual(d.capturedBy, OPERATOR);
      assert.strictEqual(d.captureMethod, 'automated-browser');
      assert.strictEqual(d.captureTool, Capture.TOOL);
      assert.ok(d.browserVersion && d.captureToolVersion && d.capturedAtTime.startsWith(d.capturedAt));
      assert.strictEqual(d.productCode, Shop.CODE);
      assert.strictEqual(d.sourceUrl, Shop.PRODUCT_URL);
      assert.ok(d.path.startsWith(`${schema.EVIDENCE_DIR}UNIQLO/${Shop.CODE}/`), d.path);
    });
    assert.deepStrictEqual([...new Set(good.r.drafts.map((d) => d.type))].sort(), ['dom-snapshot-html', 'mhtml', 'screenshot-png']);
    assert.ok(!good.r.drafts.some((d) => d.type === 'rendered-html'), 'a serialised DOM is never called raw or rendered HTML');
    const tabs = good.r.drafts.filter((d) => d.type === 'mhtml').map((d) => [d.page, d.tab, d.unit]);
    assert.deepStrictEqual(tabs, [['product-page', null, null], ['size-guide', 'product', 'in'], ['size-guide', 'product', 'cm'], ['size-guide', 'body', 'in'], ['size-guide', 'body', 'cm']]);
  });

  await test('FyndSizing identifies every request — robots.txt, the page and its subresources — and the browser itself', () => {
    assert.ok(good.shop.asked.length >= 3);
    good.shop.asked.forEach((a) => {
      const ua = a.headers['user-agent'] || a.headers['User-Agent'];
      assert.strictEqual(ua, charts.UA, a.url);
    });
    assert.match(charts.UA, /FyndSizing\/1\.0/);
    assert.strictEqual(good.r.navigatorUserAgent, charts.UA);
  });

  await test('every subresource passes the gate: an unreviewed host is never asked for, and a subresource redirect is never followed', () => {
    assert.ok(!good.shop.asked.some((a) => a.url.includes('unreviewed.example')), good.shop.asked.map((a) => a.url).join(', '));
    const img = good.r.log.find((e) => e.url === 'https://images.unreviewed.example/tee.png');
    assert.deepStrictEqual([img.decision, img.reason], ['refused', 'unreviewed']);
    const moved = good.r.log.find((e) => e.url === 'https://www.uniqlo.com/us/en/moved.png');
    assert.strictEqual(moved.decision, 'refused');
    assert.match(moved.reason, /redirect/);
    assert.ok(good.r.log.some((e) => e.url === 'https://www.uniqlo.com/us/en/fixture.css' && e.decision === 'fetched'));
  });

  await test('an existing artifact is never overwritten with different bytes', () => {
    const dir = tmp();
    const a = Capture.saveArtifact(dir, 'product-page', 'html', Buffer.from('first'));
    const again = Capture.saveArtifact(dir, 'product-page', 'html', Buffer.from('first'));
    assert.strictEqual(again.reused, true);
    fs.writeFileSync(path.join(dir, `body-size-in.${sha(Buffer.from('second')).slice(0, 12)}.html`), 'tampered');
    assert.throws(() => Capture.saveArtifact(dir, 'body-size-in', 'html', Buffer.from('second')), /already exists with different bytes/);
    assert.strictEqual(fs.readFileSync(path.join(dir, `body-size-in.${sha(Buffer.from('second')).slice(0, 12)}.html`), 'utf8'), 'tampered');
    assert.strictEqual(fs.readFileSync(a.full, 'utf8'), 'first');
  });

  console.log('\nrefusals');

  await test('robots.txt disallowing the product page: refused, the page never asked for, nothing saved', async () => {
    const routes = Shop.shopRoutes();
    routes['https://www.uniqlo.com/robots.txt'] = { body: 'User-agent: FyndSizing\nDisallow: /us/en/products/\n' };
    const { r, shop, outDir } = await run({ routes });
    assert.strictEqual(r.ok, false);
    assert.match(r.problems[0], /robots-disallowed/);
    assert.ok(!shop.asked.some((a) => a.url === Shop.PRODUCT_URL));
    assert.deepStrictEqual(fs.readdirSync(outDir), []);
  });

  await test('a product-page redirect to an unapproved domain is not followed: nothing asked of it, nothing saved', async () => {
    const routes = Shop.shopRoutes();
    routes[Shop.PRODUCT_URL] = { status: 301, headers: { location: 'https://www.unreviewed.example/p/1' } };
    routes['https://www.unreviewed.example/p/1'] = { body: Shop.pageHtml() };
    const { r, shop, outDir } = await run({ routes });
    assert.strictEqual(r.ok, false);
    assert.match(r.problems[0], /redirect refused \(redirect-not-permitted\)/);
    assert.ok(!shop.asked.some((a) => a.url.includes('unreviewed.example')));
    assert.deepStrictEqual(fs.readdirSync(outDir), []);
  });

  await test('https to http on the same host: not followed', async () => {
    const routes = Shop.shopRoutes();
    routes[Shop.PRODUCT_URL] = { status: 302, headers: { location: Shop.PRODUCT_URL.replace('https:', 'http:') } };
    const { r, shop } = await run({ routes });
    assert.strictEqual(r.ok, false);
    assert.match(r.problems[0], /insecure-redirect/);
    assert.ok(!shop.asked.some((a) => a.url.startsWith('http:')));
  });

  await test('a redirect within the permitted domain to the same product is followed by the tool, checked first, and recorded as the final URL', async () => {
    const routes = Shop.shopRoutes();
    const to = `${Shop.PRODUCT_URL}?colorDisplayCode=09`;
    routes[to] = routes[Shop.PRODUCT_URL];
    routes[Shop.PRODUCT_URL] = { status: 301, headers: { location: to } };
    const { r } = await run({ routes });
    assert.deepStrictEqual(r.problems, []);
    assert.deepStrictEqual(r.redirects, [Shop.PRODUCT_URL, to]);
    assert.strictEqual(r.finalUrl, to);
    assert.ok(r.drafts.every((d) => d.finalUrl === to && d.sourceUrl === Shop.PRODUCT_URL));
  });

  await test('a redirect to another product, or another market, of the same brand: refused as not this product', async () => {
    for (const to of ['https://www.uniqlo.com/us/en/products/E000002-000/00', 'https://www.uniqlo.com/uk/en/products/E000001-000/00']) {
      const routes = Shop.shopRoutes();
      routes[to] = { body: Shop.pageHtml() };
      routes[Shop.PRODUCT_URL] = { status: 302, headers: { location: to } };
      const { r, outDir, shop } = await run({ routes });
      assert.strictEqual(r.ok, false, to);
      assert.match(r.problems[0], /redirect-not-this-product/, to);
      assert.ok(!shop.asked.some((a) => a.url === to), `${to} never asked for`);
      assert.deepStrictEqual(fs.readdirSync(outDir), [], to);
    }
  });

  await test('a 403 from the site is said and never worked around', async () => {
    const routes = Shop.shopRoutes();
    routes[Shop.PRODUCT_URL] = { status: 403, body: 'blocked' };
    const { r } = await run({ routes });
    assert.strictEqual(r.ok, false);
    assert.match(r.problems[0], /refused by the site \(HTTP 403\); not worked around/);
  });

  await test('a unit switch that doesn\'t switch: the centimetre states are refused and not saved; the inch states still are', async () => {
    const { r, outDir } = await run({ page: { brokenUnit: true } });
    assert.strictEqual(r.ok, false);
    const by = Object.fromEntries(r.states.map((s) => [s.state, s]));
    assert.deepStrictEqual([by['product-size-in'].ok, by['product-size-cm'].ok, by['body-size-in'].ok, by['body-size-cm'].ok], [true, false, true, false]);
    assert.ok(by['product-size-cm'].problems.some((p) => /cm switch is not on/.test(p)), by['product-size-cm'].problems.join('; '));
    assert.ok(!fs.readdirSync(outDir).some((f) => f.startsWith('product-size-cm.') || f.startsWith('body-size-cm.')));
  });

  await test('a Size Guide missing one of the record\'s sizes: every chart state refused', async () => {
    const { r } = await run({ page: { sizes: Shop.SIZES.slice(0, 7) } });
    assert.strictEqual(r.ok, false);
    r.states.filter((s) => s.page === 'size-guide').forEach((s) => {
      assert.strictEqual(s.ok, false, s.state);
      assert.ok(s.problems.some((p) => /doesn't list exactly the sizes/.test(p)), s.problems.join('; '));
    });
    assert.strictEqual(r.states[0].ok, true, 'the product page itself is still captured');
  });

  await test('the operator is a person, and the captures stay outside the repository', async () => {
    const shop = Shop.shopTransport(Shop.shopRoutes());
    const auto = await Capture.capture({ record: RECORD, operator: 'capture script', outDir: tmp(), transport: shop.fetch, chromium });
    assert.match(auto.problems[0], /a person, not a tool/);
    const inside = await Capture.capture({ record: RECORD, operator: OPERATOR, outDir: path.join(ROOT, 'api', '_sizing', 'evidence', 'x'), transport: shop.fetch, chromium });
    assert.match(inside.problems[0], /inside the repository/);
    assert.ok(!fs.existsSync(path.join(ROOT, 'api', '_sizing', 'evidence', 'x')));
    assert.deepStrictEqual(shop.asked, []);
  });

  console.log('\nextraction and comparison, from the saved files');

  let extraction = null;
  await test('extraction re-hashes every file, reads each DOM snapshot with scripts disabled and every request refused, and the retailer\'s scripts never run', async () => {
    extraction = await Extract.extract({ captureDir: good.outDir, chromium });
    assert.deepStrictEqual(extraction.problems, []);
    assert.strictEqual(extraction.verified, false);
    assert.strictEqual(extraction.states.length, 5);
    extraction.states.forEach((s) => assert.strictEqual(s.scriptsRanWhileReading, false, s.state));
    const id = extraction.states[0].identity;
    assert.deepStrictEqual([id.title, id.productIds], [Shop.TITLE, Shop.PRODUCT_IDS]);
  });

  await test('every value read from its own cell: garment inches and centimetres, body ranges (their screen-reader repeats agreeing), methods only as the chart states them', () => {
    const state = (name) => extraction.states.find((s) => s.state === name);
    const chart = (name) => { const s = state(name); assert.strictEqual(s.charts.length, 1, name); return s.charts[0]; };
    ['in', 'cm'].forEach((u) => {
      const c = chart(`product-size-${u}`);
      assert.strictEqual(c.measures, 'finished-garment');
      assert.strictEqual(c.unit.verifiedAtCapture, u);
      assert.strictEqual(c.unit.fromSnapshot, u, 'the snapshot keeps the live switch state');
      assert.deepStrictEqual(c.sizes, Shop.SIZES);
      Shop.ORDER.forEach((d) => {
        const col = c.columns.find((x) => x.dimension === d);
        assert.strictEqual(col.heading, Shop.HEADINGS[d]);
        assert.deepStrictEqual(c.rows.map((r) => r.cells.find((x) => x.dimension === d).value), Shop.GARMENT[u][d], `${u} ${d}`);
      });
      assert.deepStrictEqual(Object.fromEntries(c.columns.map((x) => [x.dimension, x.method])), { bodyLength: 'center-back-to-hem', shoulderWidth: 'seam-to-seam', chestWidth: 'not-stated', sleeveLength: 'center-back-to-cuff' });
    });
    ['in', 'cm'].forEach((u) => {
      const c = chart(`body-size-${u}`);
      assert.strictEqual(c.measures, 'body');
      assert.deepStrictEqual(c.rows.map((r) => [r.cells[0].min, r.cells[0].max]), Shop.BODY[u], u);
      assert.ok(c.rows.every((r) => /second rendering/.test(r.cells[0].note)), 'each cell\'s repeat agreed');
    });
  });

  let compared = null;
  await test('comparison: all 40 stored cells match; chest flagged as stated by the record but not by the chart; the cm rounding pair noted; the brand-wide guide listed as missing evidence', () => {
    compared = Compare.compare(extraction, RECORD, JSON.parse(fs.readFileSync(path.join(good.outDir, 'capture-log.json'), 'utf8')));
    assert.deepStrictEqual(compared.filter((f) => f.kind === 'cell'), []);
    assert.ok(compared.some((f) => f.kind === 'method' && f.where === 'garment.chestWidth' && f.severity === 'conflict' && f.source === 'not-stated'));
    assert.ok(compared.some((f) => f.kind === 'rounding' && f.where === 'XL and XXL bodyLength'));
    assert.ok(compared.some((f) => f.kind === 'evidence' && f.severity === 'missing' && /How-to-Measure/.test(f.where)));
    assert.ok(compared.some((f) => f.kind === 'construction' && f.severity === 'open'));
    assert.ok(!compared.some((f) => f.kind === 'unit-conversion'));
  });

  await test('the outputs go outside the repository, and the record stays unverified and not comparable', () => {
    const out = tmp();
    const r = Compare.writeOutputs(out, RECORD, extraction, JSON.parse(fs.readFileSync(path.join(good.outDir, 'capture-log.json'), 'utf8')));
    assert.deepStrictEqual(fs.readdirSync(out).sort(), ['draft-manifest.json', 'review-form.json', 'review-report.md', 'unresolved.json']);
    assert.ok(r.unresolved.length > 0);
    assert.match(fs.readFileSync(path.join(out, 'review-report.md'), 'utf8'), /This report is not an approval/);
    assert.throws(() => Compare.writeOutputs(path.join(ROOT, 'tmp-review'), RECORD, extraction, {}), /inside the repository/);
    assert.strictEqual(schema.isVerified(RECORD), false);
    assert.strictEqual(sizing.summary(sizing.byId(E455365)).comparable, false);
  });

  pageAccess.setPolicy(null);
  await test('nothing in the repository changed: records, approvals, the evidence manifest and folder', () => {
    assert.deepStrictEqual(repoState(), before);
    assert.deepStrictEqual(Object.keys(pageAccess.DOMAINS), []);
  });

  console.log(`\n${passed} passed, ${failures.length} failed`);
  process.exit(failures.length ? 1 : 0);
})();
