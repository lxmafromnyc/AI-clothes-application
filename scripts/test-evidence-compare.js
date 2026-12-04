#!/usr/bin/env node
/* =========================================================
   Fynd — an extraction beside its record (scripts/compare-evidence.js)

     node scripts/test-evidence-compare.js

   Every stored cell compared with its source cell; title, code and every
   Product ID; sizes missing, extra or reordered; headings; methods the
   record states that the product's chart doesn't; construction; the inch
   and centimetre tables beyond rounding; evidence missing for a cited
   source; a blank, independent review form; outputs only outside the
   repository; and nothing changed, verified or made comparable.
   Offline, in Node, on an invented product (scripts/fixtures/evidence-shop.js).
   ========================================================= */

'use strict';

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

global.fetch = async (url) => { throw new Error(`unexpected outbound request to ${url}`); };

const ROOT = path.join(__dirname, '..');
const schema = require('../api/_sizing/schema');
const sizing = require('../api/_sizing/records');
const Extract = require('./extract-evidence');
const Compare = require('./compare-evidence');
const { ADAPTERS } = require('./evidence-adapters');
const Shop = require('./fixtures/evidence-shop');

let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed += 1; console.log(`  ok    ${name}`); }
  catch (err) { failures.push(name); console.log(`  FAIL  ${name}\n        ${String(err && err.stack || err).split('\n').slice(0, 8).join('\n        ')}`); }
}

const A = ADAPTERS['uniqlo-us'];
const E455365 = 'uniqlo-e455365-supima-cotton-tshirt-us';
const BASE = Shop.fixtureRecord(sizing.byId(E455365));
const record = (edit) => { const r = JSON.parse(JSON.stringify(BASE)); if (edit) edit(r); return r; };
const PRODUCT_BEFORE = 'Size Guide Product SizeBody SizeThe dimensions shown below are the actual measurements of the product. Click here for measuring instructions.CMIN';
const BODY_BEFORE = 'Size Guide Product SizeBody SizeThe dimensions shown below are body size measurements that correspond with a product\'s size. Click here for measuring instructions.CMIN';
const table = (rows, before, selected) => ({ rows, grid: rows, caption: null, before, heading: null, tab: null, visible: true, inDialog: false, unitSwitch: { offered: ['cm', 'in'], selected, conflict: false } });
const snap = (tables, text, title) => ({ raw: { url: 'about:blank', canonical: null, title: title || null, retailer: '', product: {}, fit: null, tables, guides: [], guideButtons: [], dialogOpen: false }, text: text || '' });
const meta = (state, tab, unit) => ({ state, page: tab ? 'size-guide' : 'product-page', tab, unit, verified: true, finalUrl: Shop.PRODUCT_URL });

/* an extraction of the invented shop, through extract-evidence's own pure layer; `o` changes what the page shows */
function extraction(o) {
  const opt = o || {};
  const sizes = opt.sizes || Shop.SIZES;
  const garment = (u) => {
    const rows = [['Size'].concat(Shop.ORDER.map((d) => (opt.headings && opt.headings[d]) || Shop.HEADINGS[d]))];
    sizes.forEach((s) => { const i = Shop.SIZES.indexOf(s); rows.push([s].concat(Shop.ORDER.map((d) => { const v = (opt.garment && opt.garment[u] && opt.garment[u][d] && opt.garment[u][d][i] !== undefined) ? opt.garment[u][d][i] : Shop.GARMENT[u][d][i]; return u === 'cm' ? String(v) : Shop.fmt(v); }))); });
    return rows;
  };
  const body = (u) => {
    const rows = [['Size', 'Chest']];
    sizes.forEach((s) => { const i = Shop.SIZES.indexOf(s); const [a, b] = ((opt.body && opt.body[i]) || Shop.BODY[u][i]).map((v) => (u === 'cm' ? String(v) : Shop.fmt(v))); rows.push([s, `${a} - ${b}`]); });
    return rows;
  };
  const text = `TEST FIXTURE Tee\n${opt.productIdLine === undefined ? `Product ID: ${Shop.PRODUCT_IDS.join(',')}` : opt.productIdLine}\n${opt.construction || ''}`;
  return {
    recordId: BASE.id,
    problems: [],
    verified: false,
    states: [
      Extract.extractState(snap([], text, opt.title || Shop.TITLE), meta('product-page'), A),
      Extract.extractState(snap([table(garment('in'), PRODUCT_BEFORE, 'in')]), meta('product-size-in', 'product', 'in'), A),
      Extract.extractState(snap([table(garment('cm'), PRODUCT_BEFORE, 'cm')]), meta('product-size-cm', 'product', 'cm'), A),
      Extract.extractState(snap([table(body('in'), BODY_BEFORE, 'in')]), meta('body-size-in', 'body', 'in'), A),
      Extract.extractState(snap([table(body('cm'), BODY_BEFORE, 'cm')]), meta('body-size-cm', 'body', 'cm'), A)
    ].map((s) => Object.assign(s, { captured: true }))
  };
}
const LOG = { tool: 'scripts/capture-evidence.js (automated capture)', toolVersion: '1.0.0', operator: 'Grace Operator', browser: 'chromium', browserVersion: 'test', finalUrl: Shop.PRODUCT_URL, drafts: [{ sourceUrl: Shop.PRODUCT_URL }] };
const run = (x, r) => Compare.compare(x || extraction(), r || record(), LOG);
const of = (findings, kind, severity) => findings.filter((f) => f.kind === kind && (!severity || f.severity === severity));

console.log('test-evidence-compare');

test('all 40 stored cells (32 garment, 8 body) compared, and every one matches its source cell', () => {
  const f = run();
  assert.deepStrictEqual(of(f, 'cell'), []);
  const cells = Object.values(BASE.charts).reduce((n, c) => n + Object.values(c.sizes).reduce((k, row) => k + Object.keys(row).length, 0), 0);
  assert.strictEqual(cells, 40);
  assert.match(Compare.report(BASE, f, LOG, []), /Stored cells compared: 40; cell differences: 0\./);
});

test('one changed garment value, and one changed body range: each flagged, with the record\'s text and the source\'s', () => {
  const g = run(extraction({ garment: { in: { chestWidth: [18, 19, 20, 21.5, 22, 23, 24, 25] } } }));
  assert.deepStrictEqual(of(g, 'cell').map((x) => [x.where, x.record, x.source]), [['garment M chestWidth', '21 (21)', '21 ½ (21.5)']]);
  const b = run(extraction({ body: { 4: [41, 45] } }));
  assert.deepStrictEqual(of(b, 'cell').map((x) => x.where), ['body L chest']);
});

test('title, product code and Product IDs: a different title is a conflict; a record that keeps none is asked; several IDs shown is asked; an ID the record or its notes name that the page doesn\'t show is a conflict', () => {
  assert.ok(of(run(extraction({ title: 'Another Tee | UNIQLO US' })), 'identity', 'conflict').some((x) => x.where === 'page title'));
  const ids = of(run(), 'identity');
  assert.ok(ids.some((x) => x.where === 'Product ID' && x.severity === 'open' && /keeps no Product ID/.test(x.note)));
  assert.ok(ids.some((x) => x.where === 'Product ID' && x.severity === 'open' && /shows 2 Product IDs/.test(x.note)));
  const kept = of(run(undefined, record((r) => { r.product.retailerProductId = '900009'; })), 'identity', 'conflict');
  assert.ok(kept.some((x) => x.where === 'Product ID' && x.record === '900009'));
  const noted = of(run(undefined, record((r) => { r.notes.push('Source audit: Product ID 482297, code E000001-000.'); })), 'identity', 'conflict');
  assert.ok(noted.some((x) => x.where === 'Product ID in the notes' && x.record === '482297'));
  assert.ok(of(run(extraction({ productIdLine: '' })), 'identity', 'open').some((x) => /no Product ID line/.test(x.note)));
});

test('sizes: one missing from the source, one the record doesn\'t have, and a different order — each a conflict', () => {
  const missing = of(run(extraction({ sizes: Shop.SIZES.filter((s) => s !== 'XXL') })), 'sizes');
  assert.ok(missing.some((x) => x.where === 'garment XXL' && /missing from the source/.test(x.note)));
  assert.ok(missing.some((x) => x.where === 'body XXL'));
  const extra = of(run(undefined, record((r) => { r.sizes = r.sizes.filter((s) => s !== 'XXS'); delete r.charts.garment.sizes.XXS; delete r.charts.body.sizes.XXS; })), 'sizes');
  assert.ok(extra.some((x) => x.where === 'garment XXS' && /not in the record/.test(x.note)));
  const order = of(run(extraction({ sizes: ['XS', 'XXS', 'S', 'M', 'L', 'XL', 'XXL', '3XL'] })), 'sizes');
  assert.ok(order.some((x) => /a different order/.test(x.note)));
});

test('headings: words that differ are a conflict; only spacing, as collect.js joins a wrapped heading, is a note', () => {
  const differ = of(run(extraction({ headings: { sleeveLength: 'Sleeve Length (from shoulder)' } })), 'heading', 'conflict');
  assert.ok(differ.some((x) => x.where === 'garment.sleeveLength'));
  const spacing = of(run(extraction({ headings: { bodyLength: 'Length(back)' } })), 'heading', 'info');
  assert.ok(spacing.some((x) => x.where === 'garment.bodyLength' && /only spacing/.test(x.note)));
});

test('methods: the record\'s flat chest, unstated by the product\'s chart, is a conflict naming the future not-stated correction; a method the chart does state but the record sources from a brand-wide guide is asked', () => {
  const f = run();
  const chest = of(f, 'method', 'conflict').find((x) => x.where === 'garment.chestWidth');
  assert.deepStrictEqual([chest.record, chest.source], ['flat-width-armpit-to-armpit', 'not-stated']);
  assert.match(chest.note, /doesn't state it; the record's method rests on https:\/\/faq-us\.uniqlo\.com\/.*would record not-stated/);
  assert.ok(of(f, 'method', 'open').some((x) => x.where === 'garment.bodyLength' && /brand-wide guide/.test(x.note)));
  assert.ok(!of(f, 'method', 'conflict').some((x) => x.where === 'garment.sleeveLength'), 'sleeve: the heading states centre back, as the record does');
});

test('construction: none stated leaves seam measurements ineligible; a record naming one the page doesn\'t state is a conflict; words the record doesn\'t keep are asked', () => {
  const none = of(run(), 'construction', 'open');
  assert.ok(none.some((x) => x.where === 'sleeves' && /not stated on the product page/.test(x.note)));
  assert.ok(none.some((x) => x.where === 'garment.shoulderWidth' && /stays ineligible/.test(x.note)));
  const named = of(run(undefined, record((r) => { r.construction = { sleeve: 'set-in', notes: null, source: 'TEST' }; })), 'construction', 'conflict');
  assert.ok(named.some((x) => x.record === 'set-in'));
  const said = of(run(extraction({ construction: 'Raglan sleeves for an easy fit.' })), 'construction', 'open');
  assert.ok(said.some((x) => /raglan: "Raglan sleeves for an easy fit\."/.test(x.source)));
});

test('the inch and centimetre tables: two cm values rounding to one inch value are noted, never stored; a cm value beyond rounding is a conflict', () => {
  const f = run();
  assert.deepStrictEqual(of(f, 'rounding').map((x) => [x.where, x.source]), [['XL and XXL bodyLength', '76 cm and 76.5 cm']]);
  assert.deepStrictEqual(of(f, 'unit-conversion'), []);
  const off = of(run(extraction({ garment: { cm: { shoulderWidth: [40.5, 42, 43, 44.5, 45.5, 47, 48.5, 52] } } })), 'unit-conversion');
  assert.deepStrictEqual(off.map((x) => x.where), ['3XL shoulderWidth']);
  assert.match(off[0].source, /worked out to compare only/);
});

test('missing evidence: the brand-wide How-to-Measure page the record cites, and any state not captured', () => {
  const f = run();
  assert.ok(of(f, 'evidence', 'missing').some((x) => x.where === 'https://faq-us.uniqlo.com/articles/en_US/FAQ/How-to-Measure' && /can never make a method stated/.test(x.note)));
  const x = extraction();
  x.states[4] = { state: 'body-size-cm', page: 'size-guide', tab: 'body', unit: 'cm', captured: false, problems: ['the cm switch is not on'] };
  assert.ok(of(run(x), 'evidence', 'missing').some((y) => y.where === 'size-guide body cm' && /cm switch/.test(y.note)));
  assert.ok(of(run(x), 'evidence', 'missing').some((y) => y.where === 'body (cm)'));
});

test('the review form is blank, bound to the record\'s current content, and names the capture operator it must be independent of', () => {
  const form = Compare.reviewForm(BASE, LOG);
  assert.strictEqual(form.contentHash, schema.contentHash(BASE));
  assert.deepStrictEqual([form.approvedBy, form.approvedAt, form.evidence, form.review.conflicts], ['', '', [], []]);
  assert.deepStrictEqual(Object.keys(form.review.methods.garment).sort(), ['bodyLength', 'chestWidth', 'shoulderWidth', 'sleeveLength']);
  assert.ok(Object.values(form.review.methods.garment).every((m) => m.basis === '' && m.quote === ''));
  assert.match(form.note, /BLANK.*did not capture this evidence \(capture operator: Grace Operator\)/);
  /* filled with the operator's own name, schema refuses it */
  assert.strictEqual(schema.sameHuman(' grace  OPERATOR', LOG.operator), true);
});

test('outputs only outside the repository; nothing changed in the record or the repository; nothing verified or comparable', () => {
  const tracked = [path.join(ROOT, 'api', '_sizing', 'approvals.json'), path.join(ROOT, 'api', '_sizing', 'evidence', 'manifest.json'), path.join(ROOT, 'api', '_sizing', 'records', `${E455365}.json`)];
  const hash = () => tracked.map((f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex'));
  const before = hash();
  const rec = record();
  const copy = JSON.stringify(rec);
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'fynd-compare-'));
  const r = Compare.writeOutputs(out, rec, extraction(), LOG);
  assert.deepStrictEqual(fs.readdirSync(out).sort(), ['draft-manifest.json', 'review-form.json', 'review-report.md', 'unresolved.json']);
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(out, 'unresolved.json'), 'utf8')).verified, false);
  assert.ok(r.unresolved.every((u) => u.severity !== 'info'));
  assert.throws(() => Compare.writeOutputs(path.join(ROOT, 'scripts', 'review-out'), rec, extraction(), LOG), /inside the repository/);
  assert.ok(!fs.existsSync(path.join(ROOT, 'scripts', 'review-out')));
  assert.strictEqual(JSON.stringify(rec), copy, 'the record object unchanged');
  assert.deepStrictEqual(hash(), before);
  assert.strictEqual(schema.isVerified(rec), false);
  assert.strictEqual(sizing.summary(sizing.byId(E455365)).comparable, false);
  assert.ok(!/"verified":\s*true|comparable":\s*true/.test(fs.readFileSync(path.join(out, 'review-form.json'), 'utf8') + fs.readFileSync(path.join(out, 'unresolved.json'), 'utf8')));
});

console.log(`\n${passed} passed, ${failures.length} failed`);
process.exit(failures.length ? 1 : 0);
