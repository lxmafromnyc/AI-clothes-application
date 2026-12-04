#!/usr/bin/env node
/* =========================================================
   Fynd — reading a capture, deterministically (scripts/extract-evidence.js)

     node scripts/test-evidence-extract.js

   The extraction's pure layer, in Node, on readings shaped exactly as
   extension/collect.js returns them (the browser layer — DOM snapshots
   read with scripts disabled — is exercised by test-evidence-capture):
   identity and every displayed Product ID; construction words, found
   and never inferred; each chart's measures, sizes, headings, cells and
   values through Fynd's own parser; body ranges and their repeated
   screen-reader text; methods only as the chart states them, else
   not-stated; the unit and its evidence; cells under no heading; files
   re-hashed before they are read; an AI proposal checked by chart-ai,
   never trusted for a value. Offline, no browser, no model requests.
   ========================================================= */

'use strict';

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

global.fetch = async (url) => { throw new Error(`unexpected outbound request to ${url}`); };

const Extract = require('./extract-evidence');
const { ADAPTERS } = require('./evidence-adapters');
const Shop = require('./fixtures/evidence-shop');

let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed += 1; console.log(`  ok    ${name}`); }
  catch (err) { failures.push(name); console.log(`  FAIL  ${name}\n        ${String(err && err.stack || err).split('\n').slice(0, 8).join('\n        ')}`); }
}

const A = ADAPTERS['uniqlo-us'];
const PRODUCT_BEFORE = 'Size Guide Product SizeBody SizeThe dimensions shown below are the actual measurements of the product. Click here for measuring instructions.CMIN';
const BODY_BEFORE = 'Size Guide Product SizeBody SizeThe dimensions shown below are body size measurements that correspond with a product\'s size. Click here for measuring instructions.CMIN';
const table = (rows, before, selected) => ({ rows, grid: rows, caption: null, before, heading: null, tab: null, visible: true, inDialog: false, unitSwitch: { offered: ['cm', 'in'], selected, conflict: false } });
const garmentRows = (unit, edit) => {
  const rows = [['Size'].concat(Shop.ORDER.map((d) => Shop.HEADINGS[d]))];
  Shop.SIZES.forEach((s, i) => rows.push([s].concat(Shop.ORDER.map((d) => (unit === 'cm' ? String(Shop.GARMENT.cm[d][i]) : Shop.fmt(Shop.GARMENT.in[d][i]))))));
  if (edit) edit(rows);
  return rows;
};
const bodyRows = (edit) => {
  const rows = [['Size', 'Chest']];
  Shop.SIZES.forEach((s, i) => { const [a, b] = Shop.BODY.in[i].map(Shop.fmt); rows.push([s, `${a} - ${b}${a} to ${b}`]); });
  if (edit) edit(rows);
  return rows;
};
const snap = (tables, text) => ({ raw: { url: 'about:blank', canonical: null, title: null, retailer: '', product: {}, fit: null, tables, guides: [], guideButtons: [], dialogOpen: false }, text: text || '' });
const meta = (state, tab, unit) => ({ state, page: tab ? 'size-guide' : 'product-page', tab, unit, verified: true, finalUrl: Shop.PRODUCT_URL });

console.log('test-evidence-extract');

test('identity: the title, every displayed Product ID (several on one line), the final URL — read, never supplied', () => {
  const s = snap([], 'TEST FIXTURE Tee\nProduct ID: 900001,900002, 900003\nSize Guide');
  s.raw.title = Shop.TITLE;
  const x = Extract.extractState(s, meta('product-page'), A);
  assert.strictEqual(x.identity.title, Shop.TITLE);
  assert.deepStrictEqual(x.identity.productIds, ['900001', '900002', '900003']);
  assert.strictEqual(x.identity.productIdLine, 'Product ID: 900001,900002, 900003');
  assert.strictEqual(x.identity.finalUrl, Shop.PRODUCT_URL);
  const none = Extract.extractState(snap([], 'no such line here'), meta('product-page'), A);
  assert.deepStrictEqual([none.identity.productIds, none.identity.productIdLine], [[], null]);
});

test('construction: only words the page states, with the sentence; nothing found is nothing said', () => {
  assert.deepStrictEqual(Extract.constructionStatements('A classic crew neck. Set-in sleeves for a clean shoulder line.').map((c) => c.sleeve), ['set-in']);
  assert.deepStrictEqual(Extract.constructionStatements('Raglan sleeves. Dropped shoulders for a relaxed look.').map((c) => c.sleeve).sort(), ['drop-shoulder', 'raglan']);
  assert.deepStrictEqual(Extract.constructionStatements('Soft cotton jersey with a regular fit. Shoulder width (seam to seam).'), [], 'a seam-to-seam heading says nothing about how the sleeves are set');
  const x = Extract.extractState(snap([], 'Regular fit.'), meta('product-page'), A);
  assert.deepStrictEqual(x.identity.construction, []);
});

test('a garment chart: finished-garment from its own words, the unit from the drawer\'s own switch, every size and value from its cell', () => {
  ['in', 'cm'].forEach((u) => {
    const x = Extract.extractState(snap([table(garmentRows(u), PRODUCT_BEFORE, u)]), meta(`product-size-${u}`, 'product', u), A);
    assert.strictEqual(x.charts.length, 1);
    const c = x.charts[0];
    assert.strictEqual(c.measures, 'finished-garment');
    assert.deepStrictEqual([c.unit.fromSnapshot, c.unit.verifiedAtCapture], [u, u]);
    assert.match(c.unit.fromSnapshotEvidence, /CM \/ IN switch/);
    assert.deepStrictEqual(c.sizes, Shop.SIZES);
    assert.deepStrictEqual(c.headings, ['Size'].concat(Shop.ORDER.map((d) => Shop.HEADINGS[d])));
    Shop.ORDER.forEach((d) => assert.deepStrictEqual(c.rows.map((r) => r.cells.find((cell) => cell.dimension === d).value), Shop.GARMENT[u][d], `${u} ${d}`));
    assert.strictEqual(c.rows[0].cells[0].text, u === 'in' ? '25' : '63.5', 'the cell text kept as read');
  });
});

test('methods: stated only by the chart\'s own headings — "Chest" alone is not-stated, never a flat width from a measuring guide or the size of the numbers', () => {
  const c = Extract.extractState(snap([table(garmentRows('in'), PRODUCT_BEFORE, 'in')]), meta('product-size-in', 'product', 'in'), A).charts[0];
  const by = Object.fromEntries(c.columns.map((col) => [col.dimension, [col.method, col.basis]]));
  assert.deepStrictEqual(by, {
    bodyLength: ['center-back-to-hem', 'stated'],
    shoulderWidth: ['seam-to-seam', 'stated'],
    chestWidth: ['not-stated', 'not-stated'],
    sleeveLength: ['center-back-to-cuff', 'stated']
  });
  assert.strictEqual(c.columns.find((col) => col.dimension === 'chestWidth').methodWords, null);
  const x = Extract.extractState(snap([table(garmentRows('in'), PRODUCT_BEFORE, 'in')]), meta('product-size-in', 'product', 'in'), A);
  assert.ok(x.ambiguities.some((a) => /"Chest": how it is measured isn't stated/.test(a)));
});

test('a body chart: body, its chest a body circumference stated by the tab\'s own sentence; each range read from its cell, the screen-reader repeat accepted only when it agrees', () => {
  const x = Extract.extractState(snap([table(bodyRows(), BODY_BEFORE, 'in')]), meta('body-size-in', 'body', 'in'), A);
  const c = x.charts[0];
  assert.strictEqual(c.measures, 'body');
  assert.deepStrictEqual([c.columns[0].dimension, c.columns[0].method, c.columns[0].basis], ['chest', 'body-circumference', 'stated']);
  assert.match(c.columns[0].methodWords, /body size measurements/);
  assert.deepStrictEqual(c.rows.map((r) => [r.cells[0].min, r.cells[0].max]), Shop.BODY.in);
  const bad = Extract.extractState(snap([table(bodyRows((rows) => { rows[3][1] = '35 - 3836 to 38'; }), BODY_BEFORE, 'in')]), meta('body-size-in', 'body', 'in'), A);
  assert.deepStrictEqual([bad.charts[0].rows[2].cells[0].min, bad.charts[0].rows[2].cells[0].problem], [null, 'not-a-range']);
  assert.ok(bad.ambiguities.some((a) => /^S "Chest": not-a-range/.test(a)));
});

test('the range reader: plain ranges, fractions, a repeated rendering, and nothing guessed', () => {
  const R = Extract.parseRange;
  assert.deepStrictEqual([R('78 - 84').min, R('78 - 84').max], [78, 84]);
  assert.deepStrictEqual([R('30 ¾ - 3330 ¾ to 33').min, R('30 ¾ - 3330 ¾ to 33').max], [30.75, 33], 'as collect.js reads a UNIQLO body cell');
  assert.deepStrictEqual([R('47 ¼ - 50 ½47 ¼ to 50 ½').min, R('47 ¼ - 50 ½47 ¼ to 50 ½').max], [47.25, 50.5]);
  assert.deepStrictEqual([R('104 - 112104 to 112').min, R('104 - 112104 to 112').max], [104, 112]);
  ['33 - 30', '30', 'S - M', '', '30 - 3331 to 33', '30 to 33'].forEach((t) => assert.strictEqual(R(t).min, null, JSON.stringify(t)));
});

test('cells under no heading, a cell that isn\'t a number, and a second table: each said, nothing filled in', () => {
  const rows = bodyRows((r) => { r[2].push('26 - 28 ¼26 to 28 ¼'); });
  const x = Extract.extractState(snap([table(rows, BODY_BEFORE, 'in')]), meta('body-size-in', 'body', 'in'), A);
  assert.ok(x.ambiguities.some((a) => /^XS: 1 cell\(s\) under no heading/.test(a)), x.ambiguities.join(' | '));
  const g = Extract.extractState(snap([table(garmentRows('in', (r) => { r[4][3] = '2l'; }), PRODUCT_BEFORE, 'in')]), meta('product-size-in', 'product', 'in'), A);
  const cell = g.charts[0].rows[3].cells.find((c) => c.dimension === 'chestWidth');
  assert.deepStrictEqual([cell.text, cell.value, cell.problem], ['2l', null, 'not-a-number']);
  const two = Extract.extractState(snap([table(garmentRows('in'), PRODUCT_BEFORE, 'in'), table(garmentRows('in'), PRODUCT_BEFORE, 'in')]), meta('product-size-in', 'product', 'in'), A);
  assert.ok(two.ambiguities.some((a) => /size charts read in this state; expected one/.test(a)));
});

test('the unit: a snapshot whose switch is unsettled reads none, and the capture\'s live check is kept apart as its own evidence', () => {
  const t = table(garmentRows('cm'), PRODUCT_BEFORE, null);
  t.unitSwitch.conflict = true;
  const c = Extract.extractState(snap([t]), meta('product-size-cm', 'product', 'cm'), A).charts[0];
  assert.deepStrictEqual([c.unit.fromSnapshot, c.unit.verifiedAtCapture], [null, 'cm']);
  assert.match(c.unit.verifiedAtCaptureEvidence, /live switch/);
  const unverified = Extract.extractState(snap([t]), Object.assign(meta('product-size-cm', 'product', 'cm'), { verified: false }), A).charts[0];
  assert.strictEqual(unverified.unit.verifiedAtCapture, null);
});

test('files are re-hashed before they are read: a changed byte, a name without its hash, or a path is refused', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fynd-extract-'));
  const bytes = Buffer.from('<div>captured</div>');
  const sha = crypto.createHash('sha256').update(bytes).digest('hex');
  const name = `body-size-in.${sha.slice(0, 12)}.html`;
  fs.writeFileSync(path.join(dir, name), bytes);
  assert.ok(Extract.verifiedBytes(dir, name, sha).equals(bytes));
  fs.writeFileSync(path.join(dir, name), '<div>changed</div>');
  assert.throws(() => Extract.verifiedBytes(dir, name, sha), /not the recorded/);
  fs.writeFileSync(path.join(dir, 'plain.html'), bytes);
  assert.throws(() => Extract.verifiedBytes(dir, 'plain.html', sha), /doesn't carry its sha256/);
  assert.throws(() => Extract.verifiedBytes(dir, '../x.html', sha), /not a plain file name/);
});

test('AI is optional and only proposes: a proposal is checked by chart-ai, which reads every value from the cells; one that supplies a value or claims verification is refused whole', () => {
  const s = snap([table(garmentRows('in'), PRODUCT_BEFORE, 'in')]);
  const proposal = { tableKind: 'finished-garment', unit: null, headerRows: 1, sizeColumn: 0, columns: [{ col: 3, measurement: 'chestWidth', method: null, headerEvidence: { text: 'Chest', source: 'cell', row: 0, col: 3 } }] };
  const ok = Extract.checkProposal(s, proposal);
  assert.strictEqual(ok.ok, true, JSON.stringify(ok));
  assert.strictEqual(ok.verified, false);
  assert.match(ok.note, /recovered from the original cells/);
  const withValue = Extract.checkProposal(s, Object.assign({}, proposal, { columns: [Object.assign({}, proposal.columns[0], { value: 21 })] }));
  assert.deepStrictEqual([withValue.ok, withValue.reason], [false, 'invalid-response']);
  const verified = Extract.checkProposal(s, Object.assign({}, proposal, { verified: true }));
  assert.strictEqual(verified.ok, false);
  const productIds = Extract.checkProposal(s, Object.assign({}, proposal, { productIds: ['1'] }));
  assert.strictEqual(productIds.ok, false);
});

test('the reading never claims verification, and the folder it writes to must be outside the repository', () => {
  const x = Extract.extractState(snap([table(garmentRows('in'), PRODUCT_BEFORE, 'in')]), meta('product-size-in', 'product', 'in'), A);
  assert.ok(!JSON.stringify(x).includes('"verified":true'));
  assert.strictEqual(Extract.insideRepo(path.join(__dirname, '..', 'api')), true);
  assert.strictEqual(Extract.insideRepo(path.join(__dirname, '..')), true);
  assert.strictEqual(Extract.insideRepo(os.tmpdir()), false);
  assert.match(Extract.markdown({ recordId: 'x', operator: 'Grace Operator', problems: [], states: [] }), /Not verified; not an approval/);
});

console.log(`\n${passed} passed, ${failures.length} failed`);
process.exit(failures.length ? 1 : 0);
