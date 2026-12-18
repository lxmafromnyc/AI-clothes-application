/* Body-chart chest lookup (assets/body-chest-lookup.js): which sizes a
   retailer's published body-chest ranges list for the shopper's body
   chest. Informational only — read from the chart's own ranges, never
   extrapolated, never a garment comparison. Offline: the real records
   are read through the server's own answer shape (chart.fromRecord). */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Chest = require('../assets/body-chest-lookup.js');
const chart = require('../api/_sizing/chart.js');
const records = require('../api/_sizing/records');

let passed = 0;
let failed = 0;
function test(name, fn) {
  try { fn(); passed += 1; console.log(`  ok    ${name}`); } catch (err) { failed += 1; console.log(`  FAIL  ${name}\n        ${err && err.message}`); }
}

const answerOf = (id) => chart.fromRecord(records.byId(id), null);
const tableOf = (id) => Chest.lookupTable(Chest.chestTables(answerOf(id).charts));
const body = (unit, rows, extra) => Object.assign({ measures: 'body', unit, columns: ['Chest'], rows: rows.map(([size, v]) => ({ size, values: [v] })) }, extra || {});

test('Nike FN3859: the published inch ranges, read as published', () => {
  const t = tableOf('nike-fn3859-club-pullover-fleece-hoodie-us');
  assert.strictEqual(t.kind, 'ranges');
  assert.strictEqual(t.unit, 'in');
  assert.deepStrictEqual(t.rows.find((r) => r.size === 'L'), { size: 'L', min: 41, max: 44, text: '41–44' });
  assert.strictEqual(t.title, 'Gender Neutral (Men\'s Based) Size Chart, Chest/Bust (in)', 'the chart as the record names it');
});

test('an unambiguous chest gives exactly one size; inches and centimetres both read correctly', () => {
  const t = tableOf('nike-fn3859-club-pullover-fleece-hoodie-us');
  assert.deepStrictEqual([Chest.match(t, { value: 42, unit: 'in' }).kind, Chest.match(t, { value: 42, unit: 'in' }).sizes], ['one', ['L']]);
  /* 106 cm is 41.73 in: L, not M */
  const cm = Chest.match(t, { value: 106, unit: 'cm' });
  assert.deepStrictEqual([cm.kind, cm.sizes], ['one', ['L']]);
  assert.ok(Math.abs(cm.value - 106 / 2.54) < 1e-9, 'converted exactly, not rounded, for matching');
  /* 95 cm is 37.4 in: S (35–37.5), never read as 95 in */
  assert.deepStrictEqual(Chest.match(t, { value: 95, unit: 'cm' }).sizes, ['S']);
  assert.strictEqual(Chest.chestWords({ value: 106, unit: 'cm' }, 'in'), '106 cm, about 41.7 in');
  assert.strictEqual(Chest.chestWords({ value: 42, unit: 'in' }, 'in'), '42 in');
});

test('overlapping or shared-boundary ranges give every matching size, never one picked', () => {
  const nike = tableOf('nike-fn3859-club-pullover-fleece-hoodie-us');
  assert.deepStrictEqual([Chest.match(nike, { value: 44, unit: 'in' }).kind, Chest.match(nike, { value: 44, unit: 'in' }).sizes], ['several', ['L', 'XL']]);
  /* UNIQLO's published ranges overlap outright: XXS 30 ¾–33, XS 31 ½–34 ¾ */
  const uq = Chest.lookupTable(Chest.chestTables(answerOf('uniqlo-e475378-sweat-pullover-hoodie-us').charts));
  assert.deepStrictEqual(Chest.match(uq, { value: 32, unit: 'in' }).sizes, ['XXS', 'XS']);
  assert.strictEqual(uq.rows[0].text, '30 ¾–33');
});

test('outside the chart, or between its ranges: no size, nothing extrapolated', () => {
  const t = tableOf('nike-fn3859-club-pullover-fleece-hoodie-us');
  const over = Chest.match(t, { value: 65, unit: 'in' });
  assert.deepStrictEqual([over.kind, over.sizes, over.between, over.lo, over.hi], ['none', [], false, 28.5, 63]);
  const under = Chest.match(t, { value: 26, unit: 'in' });
  assert.deepStrictEqual([under.kind, under.sizes], ['none', []]);
  const gap = Chest.lookupTable(Chest.chestTables([body('cm', [['S', '88-92'], ['M', '96-100']])]));
  const between = Chest.match(gap, { value: 94, unit: 'cm' });
  assert.deepStrictEqual([between.kind, between.between], ['none', true]);
});

test('missing or malformed chart data gives no lookup at all', () => {
  assert.deepStrictEqual(Chest.chestTables(null), []);
  assert.strictEqual(Chest.lookupTable(Chest.chestTables([])), null);
  /* one cell that isn't a range: the whole table is unusable, so no size is said to be missing */
  const bad = Chest.chestTables([body('in', [['S', '35-37.5'], ['M', 'see guide']])]);
  assert.deepStrictEqual([bad[0].kind, Chest.lookupTable(bad)], ['unusable', null]);
  /* a reversed range, or a unit the cell names that isn't the table's */
  assert.strictEqual(Chest.chestTables([body('in', [['S', '37.5-35']])])[0].kind, 'unusable');
  assert.strictEqual(Chest.chestTables([body('in', [['S', '88-92 cm']])])[0].kind, 'unusable');
  /* no unit, or a unit Fynd can't read: not a table at all */
  assert.deepStrictEqual(Chest.chestTables([body(null, [['S', '35-37']]), body('both', [['S', '35-37']])]), []);
  /* no chest column */
  assert.deepStrictEqual(Chest.chestTables([Object.assign(body('cm', [['S', '72-76']]), { columns: ['Waist'] })]), []);
  /* every cell empty */
  assert.strictEqual(Chest.chestTables([body('cm', [['S', ''], ['M', '']])])[0].kind, 'unusable');
  assert.strictEqual(Chest.match(null, { value: 40, unit: 'in' }), null);
  assert.strictEqual(Chest.match(tableOf('nike-fn3859-club-pullover-fleece-hoodie-us'), { value: 40, unit: null }), null);
});

test('Carhartt K121 publishes one chest value per size: shown, never matched', () => {
  const tables = Chest.chestTables(answerOf('carhartt-k121-loose-fit-midweight-hoodie-us').charts);
  assert.strictEqual(tables[0].kind, 'points');
  assert.deepStrictEqual(tables[0].rows.find((r) => r.size === 'M'), { size: 'M', point: true, value: 40, text: '40' });
  assert.strictEqual(Chest.lookupTable(tables), null);
});

test('only a body chest: never a garment chart, a flat chest, or a method that isn’t a body circumference', () => {
  assert.deepStrictEqual(Chest.chestTables([Object.assign(body('cm', [['S', '50-52']]), { measures: 'finished-garment' })]), []);
  assert.deepStrictEqual(Chest.chestTables([Object.assign(body('cm', [['S', '50-52']]), { columns: ['Chest width (laid flat)'] })]), []);
  assert.deepStrictEqual(Chest.chestTables([Object.assign(body('cm', [['S', '50-52']]), { columns: ['Pit to pit'] })]), []);
  assert.deepStrictEqual(Chest.chestTables([Object.assign(body('in', [['S', '35-37']]), { dims: ['chest'], methodIds: ['flat-width-armpit-to-armpit'] })]), []);
  assert.deepStrictEqual(Chest.chestTables([Object.assign(body('in', [['S', '35-37']]), { dims: ['chestWidth'], methodIds: ['body-circumference'] })]), []);
  assert.strictEqual(Chest.chestTables([Object.assign(body('in', [['S', '35-37']]), { dims: ['chest'], methodIds: ['body-circumference'] })])[0].kind, 'ranges');
  /* a record's garment chart is never read: the UNIQLO answer's garment chart is skipped, its body chart used */
  const uq = Chest.chestTables(answerOf('uniqlo-e475378-sweat-pullover-hoodie-us').charts);
  assert.strictEqual(uq.length, 1);
});

test('a record’s dim: chest never qualifies a garment-style heading; ambiguity fails closed', () => {
  const tagged = (heading) => Object.assign(body('in', [['S', '35-37']]), { columns: [heading], dims: ['chest'], methodIds: ['body-circumference'] });
  ['Chest width', 'Chest (laid flat)', 'Chest laid flat', 'Pit to pit', 'Half chest', '1/2 Chest', '½ chest', 'Chest across', 'Garment chest'].forEach((h) => {
    assert.deepStrictEqual(Chest.chestTables([tagged(h)]), [], `“${h}” is a garment chest, never a body circumference`);
  });
  /* the heading must say chest or bust at all */
  assert.deepStrictEqual(Chest.chestTables([tagged('Size range')]), []);
  assert.deepStrictEqual(Chest.chestTables([tagged('')]), []);
  /* headings the real records use still read */
  ['Chest', 'Chest/Bust (in)', 'Chest (in)', 'Chest inch', 'Bust'].forEach((h) => {
    assert.strictEqual(Chest.chestTables([tagged(h)]).length, 1, `“${h}” is a body chest`);
  });
  /* two columns that both qualify: neither is read */
  const two = Object.assign(body('in', [['S', '35-37']]), { columns: ['Chest', 'Bust'], rows: [{ size: 'S', values: ['35-37', '34-36'] }] });
  assert.deepStrictEqual(Chest.chestTables([two]), []);
  /* a heading-only chest column whose stated method is something else */
  assert.deepStrictEqual(Chest.chestTables([Object.assign(body('in', [['S', '35-37']]), { methodIds: ['flat-width-armpit-to-armpit'] })]), []);
  /* incomplete rows: a row without a size or values is skipped, a row with a malformed cell spoils the table */
  const rows = Object.assign(body('in', [['S', '35-37'], ['M', '38-40']]), {});
  rows.rows.push({ size: null, values: ['41-43'] }, { size: 'L' });
  const t = Chest.lookupTable(Chest.chestTables([rows]));
  assert.deepStrictEqual(t.rows.map((r) => r.size), ['S', 'M']);
  assert.strictEqual(Chest.match(t, { value: NaN, unit: 'in' }), null, 'no value, no match');
  assert.strictEqual(Chest.match(t, { value: 40, unit: 'mm' }), null, 'no readable unit, no match');
});

test('the saved chest is the fit profile’s own body chest, valid and with its unit — never a garment’s measurement', () => {
  assert.deepStrictEqual(Chest.savedChest({ measurements: { unit: 'in', chest: 42, height: null } }), { value: 42, unit: 'in' });
  assert.deepStrictEqual(Chest.savedChest({ measurements: { unit: 'cm', chest: 106 } }), { value: 106, unit: 'cm' });
  assert.strictEqual(Chest.savedChest({ measurements: { unit: null, chest: 42 } }), null, 'no unit, no chest');
  assert.strictEqual(Chest.savedChest({ measurements: { unit: 'in', chest: null } }), null);
  assert.strictEqual(Chest.savedChest({ measurements: { unit: 'in', chest: 106 } }), null, 'implausible in its own unit: never reread as the other');
  /* a reference garment's flat chest width is never the shopper's body chest */
  assert.strictEqual(Chest.savedChest({ measurements: { unit: null, chest: null }, garments: { hoodies: { anchor: { measurements: { unit: 'cm', chestWidth: 57 } } } } }), null);
  assert.strictEqual(Chest.savedChest(null), null);
});

test('a typed chest needs a number, an explicit unit, and a plausible adult value in that unit', () => {
  assert.deepStrictEqual(Chest.validChest('42', 'in'), { chest: { value: 42, unit: 'in' } });
  assert.deepStrictEqual(Chest.validChest(' 101,5 ', 'cm'), { chest: { value: 101.5, unit: 'cm' } });
  assert.ok(Chest.validChest('42', '').error, 'no unit guessed');
  assert.ok(Chest.validChest('42', 'mm').error);
  assert.ok(Chest.validChest('', 'in').error);
  assert.ok(Chest.validChest('forty', 'in').error);
  assert.ok(Chest.validChest('106', 'in').error, '106 in is not a chest');
  assert.ok(Chest.validChest('42', 'cm').error, '42 cm is not a chest');
});

test('the lookup never reaches the comparison: no network, no engine, no candidate, no source', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'assets', 'body-chest-lookup.js'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(!/fetch\(|XMLHttpRequest|Account|sizing\.|compare|engine|candidate|source\s*:/i.test(src), 'the module reads a chart, nothing else');
  /* the item card keeps body-only items out of every comparison path: no source, never ready */
  const item = fs.readFileSync(path.join(__dirname, '..', 'assets', 'find-fit-item.js'), 'utf8');
  /* the body-only card's Size Chart and its use of this module: from the body tables to the shopper's garment line */
  const lookup = item.slice(item.indexOf('const bodyTables'), item.indexOf('The shopper\'s own garment is named once, above the item'));
  assert.ok(lookup.length > 500 && lookup.includes('function chestTablesOf'), 'the body-chart code was found');
  assert.ok(!/Account|sizing\.|compare\(|changed\(|item\.source|\.source\s*=/.test(lookup), 'no comparison, no item change, no source from the body chart');
  assert.ok(/state: 'body-only', why: \[\], bodyChart: c, chartOpen: false \}/.test(item), 'a body-only item still has no source');
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
