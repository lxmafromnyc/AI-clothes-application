#!/usr/bin/env node
/* =========================================================
   Fynd — every brand Fynd holds sizing records of, searchable; and Find
   Fit's suggestions ranked together, each product once

   Offline, no key:
     node scripts/test-catalog-suggest.js

   The brands listed from Fynd's own records (api/_sizing/brands/
   records-brand.js): each brand and market once, only its own records,
   their exact identity, coverage counted from them and never the full
   range, and sizing as unverified as it was. Then the suggestions
   (assets/catalog-suggest.js), asked through the real
   /api/size-recommendation handler: exact codes first, names next, every
   source ranked together before the list is cut, one row per product,
   readiness only between equals, the same words the same list — and
   nothing found for words no product has.
   ========================================================= */

'use strict';

const assert = require('assert');
const path = require('path');

process.env.AUTH_SECRET = 'catalog-suggest-test-secret-of-sufficient-length';

const REPO = path.join(__dirname, '..');
const records = require('../api/_sizing/records');
const schema = require('../api/_sizing/schema');
const brands = require('../api/_sizing/brands');
const recordsBrand = require('../api/_sizing/brands/records-brand');
const endpoint = require('../api/size-recommendation');
const SUGGEST = path.join(REPO, 'assets/catalog-suggest.js');

let passed = 0;
const failures = [];
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ok    ${name}`);
  } catch (err) {
    failures.push(name);
    console.log(`  FAIL  ${name}\n        ${String(err && err.stack || err).split('\n').slice(0, 6).join('\n        ')}`);
  }
}

/* ---------- the real handler, as the page's Account.sizing calls it ---------- */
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
async function call(query, o) {
  const opts = o || {};
  const res = makeRes();
  address += 1;
  const req = {
    method: opts.method || 'GET', url: `/api/size-recommendation?${new URLSearchParams(query)}`, query, body: opts.body,
    headers: { host: 'fynd.test', 'x-forwarded-for': `198.51.100.${address % 250}` }, socket: { remoteAddress: '198.51.100.1' }, on() { return this; }
  };
  await endpoint(req, res);
  return { ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, data: res.payload };
}
const asked = [];
const realSizing = {
  brands: () => call({ brands: '1' }),
  anchors: () => call({ anchors: '1' }),
  records: () => call({ records: '1' }),
  /* as Account.sizing.catalog sends it: q, category and limit when given */
  catalog: (brand, q) => { asked.push(brand); return call(Object.assign({ brand }, q && q.q ? { q: q.q } : {}, q && q.category ? { category: q.category } : {}, q && q.limit ? { limit: String(q.limit) } : {})); }
};
/* a fresh copy of the suggestions module (its lists are kept once loaded), on a given Account.sizing */
function suggestOn(sizing) {
  delete require.cache[require.resolve(SUGGEST)];
  globalThis.Account = { sizing };
  return require(SUGGEST);
}
const codesOf = (got) => got.found.map((f) => f.product.code);
const keyOf = (f) => `${f.product.brand || f.brand.name}|${f.market || ''}|${f.product.url}`;

(async () => {
  console.log('\nRecords-backed brands');

  const OWN = ['UNIQLO'];
  const pairs = [...new Set(records.all().map((r) => `${r.brand}|${r.region}`))].filter((k) => !OWN.includes(k.split('|')[0]));

  await test('every brand and market Fynd holds a record of is listed exactly once, UNIQLO by its own module, none empty', () => {
    const listed = brands.list();
    const ids = listed.map((b) => b.id);
    assert.strictEqual(new Set(ids).size, ids.length, 'no id twice');
    assert.strictEqual(ids[0], 'uniqlo', 'UNIQLO first, by its own module');
    assert.strictEqual(listed.filter((b) => b.name === 'UNIQLO').length, 1);
    pairs.forEach((k) => {
      const [brand, market] = k.split('|');
      assert.strictEqual(listed.filter((b) => b.name === brand && b.market === market).length, 1, `${brand} ${market} once`);
    });
    ['Nike', 'Carhartt', 'H&M', 'Zara'].forEach((name) => assert.ok(listed.some((b) => b.name === name), `${name} listed`));
    listed.forEach((b) => assert.ok(b.count > 0, `${b.name} has products`));
    assert.deepStrictEqual(brands.PLANNED, [], 'no brand is both listed and "planned"');
  });

  await test('each records-backed brand lists exactly its own records: brand, market, exact code, the record’s own link, name, category and line', () => {
    brands.BRANDS.filter((b) => b.records).forEach((b) => {
      const own = records.all().filter((r) => r.brand === b.name && r.region === b.market);
      const products = b.products();
      assert.strictEqual(products.length, own.length, b.name);
      assert.deepStrictEqual(products.map((p) => p.recordId).sort(), own.map((r) => r.id).sort());
      products.forEach((p) => {
        const r = records.byId(p.recordId);
        assert.deepStrictEqual([p.brand, p.code, p.url, p.name, p.category, p.line], [r.brand, r.product.code, r.product.url, r.product.name, r.category, r.line]);
        assert.strictEqual(b.market, r.region);
        assert.deepStrictEqual(p.sizeLabels, r.sizes);
      });
    });
    assert.deepStrictEqual(brands.get('nike').products().map((p) => p.code).sort(), ['FN3859', 'FN3886', 'IH1121']);
    assert.deepStrictEqual(brands.get('carhartt').products().map((p) => p.code).sort(), ['K121', 'K124']);
    assert.deepStrictEqual(brands.get('hm').products().map((p) => p.code), ['0685816']);
    assert.deepStrictEqual(brands.get('zara').products().map((p) => p.code).sort(), ['00761350', '00761810', '01887411', '08054350', '08054370']);
  });

  await test('coverage is counted from the products listed, says they are Fynd’s saved records, and never claims the range', () => {
    brands.BRANDS.filter((b) => b.records).forEach((b) => {
      const n = b.products().length;
      assert.strictEqual(b.coverage, `${n} ${b.name} ${b.market} ${n === 1 ? 'product' : 'products'} in Fynd’s saved sizing records — not ${b.name}’s full range.`);
      assert.match(b.notice, /isn’t connected to/);
    });
    const nike = brands.list().find((b) => b.id === 'nike');
    assert.strictEqual(nike.coverage, '3 Nike US products in Fynd’s saved sizing records — not Nike’s full range.');
  });

  await test('being listed changes nothing about sizing: checked only as schema.isVerified says, comparable only as records.summary says, body-only charts still say no garment measurements', () => {
    brands.BRANDS.filter((b) => b.records).forEach((b) => b.products().forEach((p) => {
      const r = records.byId(p.recordId);
      const s = records.summary(r);
      assert.strictEqual(p.holds, schema.isVerified(r) ? 'checked-chart' : 'unchecked-chart');
      assert.strictEqual(p.status.garment, s.garmentDimensions.length ? (schema.isVerified(r) ? 'verified' : 'unverified') : 'none');
      assert.strictEqual(p.status.comparable, Boolean(s.comparable), 'comparable only as records.summary says');
      assert.strictEqual(p.status.catalogue, 'fynd-records');
      if (!r.charts.garment) assert.strictEqual(p.status.garment, 'none', `${r.id}: a body chart is never garment measurements`);
    }));
  });

  await test('a photo only from the brand’s own image host; find() by the exact code only; detail() from the record, nothing it lacks', () => {
    const HOSTS = { Nike: 'static.nike.com', Carhartt: 'imgcdn.carhartt.com', 'H&M': 'image.hm.com', Zara: 'static.zara.net' };
    brands.BRANDS.filter((b) => b.records).forEach((b) => b.products().forEach((p) => {
      if (p.imageUrl) assert.strictEqual(new URL(p.imageUrl).hostname, HOSTS[b.name]);
    }));
    const nike = brands.get('nike');
    assert.strictEqual(nike.find('FN3859').recordId, 'nike-fn3859-club-pullover-fleece-hoodie-us');
    [null, 'fn3859', 'FN385', 'FN3859-503', ' FN3859'].forEach((c) => assert.strictEqual(nike.find(c), null, String(c)));
    const d = nike.detail('FN3859');
    const r = records.byId('nike-fn3859-club-pullover-fleece-hoodie-us');
    assert.deepStrictEqual(d.sizes.list, r.sizes);
    assert.deepStrictEqual([d.brand, d.market, d.code, d.url, d.recordVerified, d.sizing.record, d.sizing.verified], ['Nike', 'US', 'FN3859', r.product.url, false, r.id, false]);
    ['price', 'reviews', 'availability'].forEach((m) => assert.ok(d.missing.includes(m), m));
    assert.strictEqual(d.price, undefined);
    assert.strictEqual(nike.detail('NOPE1'), null);
  });

  await test('the brand id is the brand’s name in a link, a market other than the US after it — and no id is ever listed twice', () => {
    assert.deepStrictEqual([recordsBrand.idFor('H&M', 'US'), recordsBrand.idFor('Nike', 'US'), recordsBrand.idFor('Zara', 'GB')], ['hm', 'nike', 'zara-gb']);
    const ids = recordsBrand.recordsBrands([{ id: 'nike', name: 'Nike Inc', market: 'US' }]).map((b) => b.id);
    assert.ok(!ids.includes('nike'), 'an id a module above already has');
    assert.strictEqual(new Set(ids).size, ids.length);
  });

  await test('the endpoint: ?brands=1 lists them, ?brand= searches them, an unknown brand still 404s', async () => {
    const listed = await call({ brands: '1' });
    assert.deepStrictEqual(listed.data.brands.map((b) => b.name), brands.list().map((b) => b.name));
    assert.deepStrictEqual(listed.data.planned, []);
    const club = await call({ brand: 'nike', q: 'club' });
    assert.deepStrictEqual(club.data.products.map((p) => p.code).sort(), ['FN3859', 'FN3886']);
    assert.strictEqual(club.data.brand.coverage, brands.get('nike').coverage);
    club.data.products.forEach((p) => assert.strictEqual(p.recordId, undefined, 'bookkeeping stays on the server'));
    const k121 = await call({ brand: 'carhartt', q: 'K121' });
    assert.deepStrictEqual(k121.data.products.map((p) => p.code), ['K121']);
    const none = await call({ brand: 'levis' });
    assert.deepStrictEqual([none.status, none.data.reason], [404, 'unknown-brand']);
  });

  await test('a records-backed product picked by brand and code finds its own record, though its link names no style code (FN3859)', async () => {
    const check = await call({ check: '1' }, { method: 'POST', body: { target: { brand: 'nike', code: 'FN3859' } } });
    assert.strictEqual(check.status, 200);
    assert.strictEqual(check.data.check.target.status, 'record');
    assert.strictEqual(check.data.check.comparable, false, 'a body chart only: never comparable');
    const item = await call({ brand: 'nike', item: 'FN3859' });
    assert.strictEqual(item.status, 200);
    assert.strictEqual(item.data.item.url, records.byId('nike-fn3859-club-pullover-fleece-hoodie-us').product.url);
    /* its record's own chart, read from nothing: the link alone would find no record */
    assert.deepStrictEqual([item.data.chart.status, item.data.chart.from, item.data.chart.productId], ['ok', 'fynd-record', 'nike-fn3859-club-pullover-fleece-hoodie-us']);
  });

  await test('?records=1 carries each record’s market', async () => {
    const got = await call({ records: '1' });
    got.data.records.forEach((r) => assert.strictEqual(r.region, records.byId(r.id).region));
  });

  console.log('\nSuggestions: ranked together, each product once');

  const search = async (words, opts) => {
    const S = suggestOn(realSizing);
    const o = opts || {};
    return S.search(S.parseQuery(words).words, Boolean(o.anchors), o.casual !== false);
  };

  for (const [q, code] of [['FN3886', 'FN3886'], ['FN3859', 'FN3859'], ['IH1121', 'IH1121'], ['E471808', 'E471808-000'], ['00761350', '00761350'], ['Carhartt K121', 'K121'], ['fn3886', 'FN3886'], ['E471808-000', 'E471808-000']]) {
    await test(`“${q}” ranks the product with that exact code first`, async () => {
      const got = await search(q);
      assert.strictEqual(codesOf(got)[0], code, JSON.stringify(codesOf(got)));
    });
  }

  await test('“Nike Club” finds both Nike Club products, each once; “Nike Club hoodie” and “Nike hoodie” only the hoodie — every word matched', async () => {
    assert.deepStrictEqual(codesOf(await search('Nike Club')).sort(), ['FN3859', 'FN3886']);
    assert.deepStrictEqual(codesOf(await search('Nike Club hoodie')), ['FN3859']);
    assert.deepStrictEqual(codesOf(await search('Nike hoodie')), ['FN3859']);
  });

  await test('a records-backed brand’s product is one row: its record (readiness, record id) — never its catalogue copy beside it', async () => {
    const got = await search('nike');
    assert.deepStrictEqual(codesOf(got).sort(), ['FN3859', 'FN3886', 'IH1121']);
    got.found.forEach((f) => {
      assert.strictEqual(f.from, 'record');
      assert.strictEqual(f.readiness, 'none', 'a body chart only');
      assert.strictEqual(typeof f.product.recordId, 'string');
    });
  });

  await test('“UNIQLO hoodie”: the hoodies before the sweatshirt the catalogue files with them; nothing from another brand', async () => {
    const got = await search('UNIQLO hoodie');
    const codes = codesOf(got);
    assert.ok(codes.includes('E471808-000') && codes.includes('E475378-000'), JSON.stringify(codes));
    const sweat = codes.indexOf('E475377-000');
    if (sweat >= 0) assert.ok(sweat > codes.indexOf('E471808-000') && sweat > codes.indexOf('E475378-000'));
    got.found.forEach((f) => assert.strictEqual(f.brand.name, 'UNIQLO'));
  });

  await test('no product appears twice, whatever is typed', async () => {
    for (const q of ['nike', 'Nike Club', 'uniqlo', 'hoodie', 'zara hood', 'carhartt', 'tee', 'sweat', 'E471808', 'club']) {
      const got = await search(q);
      const keys = got.found.map(keyOf);
      assert.strictEqual(new Set(keys).size, keys.length, `${q}: ${JSON.stringify(keys)}`);
      const urls = got.found.map((f) => f.product.url);
      assert.strictEqual(new Set(urls).size, urls.length, q);
    }
  });

  await test('words no product has find nothing — no made-up product, and the catalogues still answered', async () => {
    const got = await search('qwertyzz plimsoll');
    assert.deepStrictEqual(got.found, []);
    assert.strictEqual(got.failed, false);
  });

  await test('the same words give the same list, every time', async () => {
    for (const q of ['hoodie', 'nike', 'zara hood', 'uniqlo hoodie']) {
      const a = codesOf(await search(q));
      const b = codesOf(await search(q));
      assert.deepStrictEqual(a, b, q);
    }
  });

  await test('the list keeps its length: 8 for the item search, 6 otherwise', async () => {
    const many = await search('hood');
    assert.ok(many.found.length <= 8);
    const S = suggestOn(realSizing);
    const plain = await S.search('hood', false, false);
    assert.ok(plain.found.length <= 6);
  });

  await test('a size typed is read apart from the product’s words, as before', () => {
    const S = suggestOn(realSizing);
    assert.deepStrictEqual(S.parseQuery('Nike Club hoodie M'), { words: 'Nike Club hoodie', size: { kind: 'letter', letter: 'M', label: 'M' } });
    assert.deepStrictEqual(S.parseQuery('Carhartt K121').size, null);
  });

  /* ---------- the ranking itself, on stand-in candidates ---------- */
  const S = suggestOn(realSizing);
  const cand = (o) => ({ from: o.from || 'catalogue', brand: { id: null, name: o.brand || 'Brand' }, market: o.market || 'US', product: { code: o.code || null, name: o.name, url: o.url || `https://www.example.test/${encodeURIComponent(o.name)}/${o.code || ''}`, category: o.category || null, title: o.title || null }, readiness: o.readiness || 'none' });

  await test('an exact code outranks a weak name match; a few of a code’s characters are never an exact code', () => {
    const exact = cand({ name: 'Plain Crew', code: 'FN3886' });
    const named = cand({ name: 'FN3886 Tribute Hoodie', code: 'ZZ0001' });
    assert.deepStrictEqual(S.rank('FN3886', [named, exact]).map((f) => f.product.code), ['FN3886', 'ZZ0001']);
    assert.strictEqual(S.relevance('FN38', exact).tier < S.relevance('FN3886', exact).tier, true);
    assert.strictEqual(S.relevance('3886', exact).tier, 0);
    assert.strictEqual(S.relevance('000', cand({ name: 'Hoodie', code: 'E471808-000' })).tier, 0, 'a colour code is not the style');
  });

  await test('an exact name outranks every word found; every word in the name outranks words found only elsewhere', () => {
    const exact = cand({ brand: 'Nike', name: 'Nike Club', code: 'AA1111' });
    const longer = cand({ brand: 'Nike', name: 'Nike Club Fleece', code: 'AA2222' });
    const elsewhere = cand({ brand: 'Nike', name: 'Fleece', code: 'AA3333', category: 'club' });
    assert.deepStrictEqual(S.rank('Nike Club', [elsewhere, longer, exact]).map((f) => f.product.code), ['AA1111', 'AA2222', 'AA3333']);
  });

  await test('ranked across sources, never in source order: a strong record after weak catalogue rows comes first', () => {
    const weak = Array.from({ length: 10 }, (_, i) => cand({ name: `Hooded Thing ${i}`, code: `WK${1000 + i}` }));
    const strong = cand({ from: 'record', name: 'Hoodie', code: 'HD0001' });
    const ranked = S.rank('hoodie', weak.concat(strong));
    assert.strictEqual(ranked[0].product.code, 'HD0001');
  });

  await test('readiness decides only between equals, and only as the server said it', () => {
    const plainV = cand({ name: 'Club Hoodie', code: 'AB0001', readiness: 'verified' });
    const plainU = cand({ name: 'Club Hoodie', code: 'AB0002', readiness: 'unverified' });
    const plainN = cand({ name: 'Club Hoodie', code: 'AB0003', readiness: 'none' });
    assert.deepStrictEqual(S.rank('club hoodie', [plainN, plainU, plainV]).map((f) => f.product.code), ['AB0001', 'AB0002', 'AB0003']);
    const exactNone = cand({ name: 'Club Hoodie', code: 'CD0001', readiness: 'none' });
    const weakVerified = cand({ name: 'Club Hoodie Zip', code: 'CD0002', readiness: 'verified' });
    assert.strictEqual(S.rank('club hoodie', [weakVerified, exactNone])[0].product.code, 'CD0001', 'relevance first');
  });

  await test('ties broken the same way whatever order they came in: brand, then name, then link', () => {
    const list = [
      cand({ brand: 'Zara', name: 'Hoodie', code: 'Z1' }), cand({ brand: 'Carhartt', name: 'Hoodie', code: 'C1' }),
      cand({ brand: 'Carhartt', name: 'Hoodie', code: 'C2', url: 'https://www.example.test/a' }), cand({ brand: 'H&M', name: 'Hoodie', code: 'H1' })
    ];
    const want = S.rank('hoodie', list).map((f) => f.product.code);
    assert.deepStrictEqual(want, ['C2', 'C1', 'H1', 'Z1']);
    for (let i = 0; i < 6; i += 1) {
      const shuffled = list.slice().sort(() => (i % 2 ? 1 : -1)).reverse();
      assert.deepStrictEqual(S.rank('hoodie', shuffled).map((f) => f.product.code), want);
    }
  });

  await test('one product by its identity: same brand, market and link (host case, a trailing slash, a #fragment aside) — never a shared name', () => {
    const a = { brand: 'Nike', market: 'US', url: 'https://www.nike.com/t/club-hoodie/FN3859' };
    assert.strictEqual(S.sameProduct(a, { brand: 'NIKE', market: 'US', url: 'https://WWW.nike.com/t/club-hoodie/FN3859/#top' }), true);
    assert.strictEqual(S.sameProduct(a, { brand: 'Nike', market: null, url: a.url }), true, 'a market unsaid on one side');
    assert.strictEqual(S.sameProduct(a, { brand: 'Nike', market: 'GB', url: a.url }), false);
    assert.strictEqual(S.sameProduct(a, { brand: 'Zara', market: 'US', url: a.url }), false);
    assert.strictEqual(S.sameProduct(a, { brand: 'Nike', market: 'US', url: 'https://www.nike.com/t/club-crew/FN3886' }), false, 'two "Nike Club"s');
    assert.strictEqual(S.sameProduct(a, { brand: 'Nike', market: 'US', url: `${a.url}?colour=010` }), false, 'a query is part of a link');
  });

  /* ---------- merging, on a stand-in server ---------- */
  const STUB_URL = 'https://www.uniqlo.com/us/en/products/E000001-000/00';
  const stub = (catalogueGarment, recordGarment, catalogue) => ({
    brands: async () => ({ ok: true, data: { brands: [{ id: 'uniqlo', name: 'UNIQLO', market: 'US' }] } }),
    anchors: async () => ({ ok: true, data: { anchors: [] } }),
    records: async () => ({ ok: true, data: { records: [{ id: 'uniqlo-e000001-test', brand: 'UNIQLO', region: 'US', name: 'Test Hoodie', title: null, code: 'E000001-000', category: 'hoodies', line: 'men', url: STUB_URL, garment: recordGarment, imageUrl: null, comparable: false, sizes: ['S', 'M'], guide: null }] } }),
    catalog: async () => ({ ok: true, data: { brand: { id: 'uniqlo', name: 'UNIQLO', market: 'US', coverage: '1 test product.' }, partial: false, products: [{ code: 'E000001-000', name: 'Test Hoodie', url: `${STUB_URL}/`, category: 'hoodies', kind: 'hoodies', line: 'men', status: { catalogue: catalogue || 'fynd-list', garment: catalogueGarment } }] } })
  });

  await test('a catalogue product and its record are one row, with the record’s readiness whatever the catalogue said', async () => {
    for (const [cat, rec] of [['verified', 'unverified'], ['unverified', 'verified'], ['none', 'unverified']]) {
      const T = suggestOn(stub(cat, rec));
      const got = await T.search('test hoodie', false, true);
      assert.strictEqual(got.found.length, 1, `${cat}/${rec}: ${JSON.stringify(got.found)}`);
      assert.strictEqual(got.found[0].from, 'catalogue');
      assert.strictEqual(got.found[0].readiness, rec);
      assert.strictEqual(got.found[0].product.recordId, 'uniqlo-e000001-test');
    }
  });

  await test('a catalogue listed from records alone defers to the record: one row, the record’s, found by the record’s own words', async () => {
    const T = suggestOn(stub('none', 'unverified', 'fynd-records'));
    const got = await T.search('test hoodie', false, true);
    assert.deepStrictEqual(got.found.map((f) => [f.from, f.readiness, f.product.recordId]), [['record', 'unverified', 'uniqlo-e000001-test']]);
    /* without the records (the plain search), the catalogue's own row */
    const P = suggestOn(stub('none', 'unverified', 'fynd-records'));
    const plain = await P.search('test hoodie', false, false);
    assert.deepStrictEqual(plain.found.map((f) => f.from), ['catalogue']);
  });

  /* ---------- Step 2's discovery (attach({ discover: true })): open-ended words ---------- */
  console.log('\nStep 2 discovery: brand slips, synonyms, types kept apart, attributes kept');
  globalThis.FitCandidate = require('../assets/fit-candidate.js');
  const BRANDS = brands.list().map((b) => ({ id: b.id, name: b.name }));
  const discover = async (words) => {
    const D = suggestOn(realSizing);
    return D.search(words, false, true, true);
  };
  const typesOf = (got) => got.found.map((f) => S.typeOf(f));
  const brandsOfFound = (got) => [...new Set(got.found.map((f) => f.brand.name))];
  const parse = (q, list) => S.parseDiscovery(q, list || BRANDS);

  await test('a brand slipped or begun is the brand Fynd lists: Uniqo, Carhart, Nikee, Zar — and its products come back as that brand’s own', async () => {
    for (const [q, name] of [['Uniqo', 'UNIQLO'], ['Carhart', 'Carhartt'], ['Nikee', 'Nike'], ['Zar', 'Zara'], ['nkie', 'Nike'], ['H & M', 'H&M'], ['hm', 'H&M'], ['H&M', 'H&M']]) {
      assert.strictEqual(parse(q).brand && parse(q).brand.name, name, q);
      const got = await discover(q);
      assert.ok(got.found.length > 0, q);
      assert.deepStrictEqual(brandsOfFound(got), [name], `${q}: ${JSON.stringify(brandsOfFound(got))}`);
      /* each product's own brand (a record's, else the catalogue's) is the brand named */
      const key = (b) => String(b).toLowerCase().replace(/[^a-z0-9]/g, '');
      got.found.forEach((f) => { const rec = records.all().find((r) => r.product.url === f.product.url); assert.strictEqual(key(rec ? rec.brand : f.product.brand || f.brand.name), key(name), `${q}: ${f.product.name}`); });
    }
  });

  await test('the exact name wins: an exact brand is "exact"; a slip only when one brand alone is that close; a word is never a brand ("nice", "zura"); a code never', () => {
    assert.strictEqual(parse('UNIQLO hoodie').brandHow, 'exact');
    assert.strictEqual(parse('Uniqo hoodie').brandHow, 'slip');
    assert.strictEqual(parse('nice tee').brand, null);
    assert.strictEqual(parse('zura hoodie').brand, null);
    assert.strictEqual(parse('K121').brand, null);
    assert.strictEqual(parse('N1KE').brand, null, 'a word with a digit is never corrected');
    const two = parse('Marmat jacket', [{ id: 'a', name: 'Marmot' }, { id: 'b', name: 'Marmut' }]);
    assert.deepStrictEqual([two.brand, two.ambiguous], [null, ['Marmot', 'Marmut']], 'two as close: none guessed');
    const pre = parse('car hoodie', [{ id: 'a', name: 'Carhartt' }, { id: 'b', name: 'Cardinal' }]);
    assert.strictEqual(pre.brand, null, 'a start two brands share: none guessed');
  });

  await test('a T-shirts group is not a type: a polo filed there is no tee, and nor is a product whose group only says so', async () => {
    const polo = { from: 'catalogue', brand: { name: 'UNIQLO' }, product: { name: 'AIRism Cotton Polo Shirt', url: 'https://x.example/polo', category: 'tshirts' } };
    const tee = { from: 'catalogue', brand: { name: 'UNIQLO' }, product: { name: 'Supima Cotton Crew Neck T-Shirt', url: 'https://x.example/tee', category: 'tshirts' } };
    const d = parse('uniqlo tee');
    assert.deepStrictEqual([S.discoverMatch(d, polo, true), S.discoverMatch(d, tee, true)], [false, true]);
  });

  await test('tee, t-shirt, tshirt and t shirts find the same T-shirts, and only T-shirts', async () => {
    const want = codesOf(await discover('nike tee'));
    assert.deepStrictEqual(want, ['IH1121']);
    for (const q of ['nike t-shirt', 'nike tshirt', 'nike t shirts', 'Nike Tees']) assert.deepStrictEqual(codesOf(await discover(q)), want, q);
    const all = await discover('tee');
    assert.ok(all.found.length > 0);
    assert.ok(typesOf(all).every((t) => t === 'tshirts'), JSON.stringify(typesOf(all)));
  });

  await test('crewneck, crew neck and crew-neck agree, and a crewneck is never a hoodie or a T-shirt', async () => {
    const want = codesOf(await discover('crewneck'));
    assert.ok(want.includes('K124') && want.includes('FN3886'), JSON.stringify(want));
    for (const q of ['crew neck', 'crew-neck', 'Crew Necks']) assert.deepStrictEqual(codesOf(await discover(q)), want, q);
    /* a sweatshirt, or a product of no known type whose own name says crew (a crew-neck sweater) — never a hoodie or a T-shirt */
    const crew = await discover('crewneck');
    crew.found.forEach((f) => assert.ok(S.typeOf(f) === 'sweatshirts' || (!S.typeOf(f) && /crew/i.test(`${f.product.name} ${f.product.title || ''}`)), f.product.name));
    assert.ok(!typesOf(crew).includes('hoodies') && !typesOf(crew).includes('tshirts'));
  });

  await test('a hoodie search offers hoodies only, a sweatshirt search sweatshirts only — never a broad "Sweatshirts & Hoodies" group standing in', async () => {
    const hoodies = await discover('uniqlo hoodie');
    assert.deepStrictEqual(codesOf(hoodies).sort(), ['E471808-000', 'E475378-000']);
    assert.ok(!codesOf(hoodies).includes('E475377-000'), 'the UNIQLO sweatshirt the catalogue files with hoodies');
    assert.deepStrictEqual(codesOf(await discover('uniqlo sweatshirt')), ['E475377-000']);
    assert.deepStrictEqual(codesOf(await discover('Nike Club hoodie')), ['FN3859']);
    assert.ok(typesOf(await discover('hoodie')).every((t) => t === 'hoodies'));
    assert.ok(typesOf(await discover('sweatshirt')).every((t) => t === 'sweatshirts'));
  });

  await test('pullover is a word, never a type; trousers, slacks and pants only a product filed as pants — no top', async () => {
    const pull = await discover('pullover');
    assert.ok(pull.found.every((f) => /pullover/i.test(`${f.product.name} ${f.product.title || ''}`)), JSON.stringify(pull.found.map((f) => f.product.name)));
    /* "pullover" is no type: the hoodies called pullovers are found as words, so hoodies may be among them */
    assert.ok(typesOf(pull).includes('hoodies'), JSON.stringify(typesOf(pull)));
    for (const q of ['trousers', 'slacks', 'pants']) assert.deepStrictEqual((await discover(q)).found, [], `${q}: Fynd lists no pants`);
    const stub = { from: 'catalogue', brand: { name: 'X' }, product: { name: 'Wide Trousers', url: 'https://x.example/p', category: 'pants' } };
    const top = { from: 'catalogue', brand: { name: 'X' }, product: { name: 'Pants Print Tee', url: 'https://x.example/t', category: 'tshirts' } };
    const d = parse('slacks', []);
    assert.deepStrictEqual([S.discoverMatch(d, stub, false), S.discoverMatch(d, top, false)], [true, false]);
    /* filed as shorts, named pants: its category says what it is */
    const shorts = { from: 'catalogue', brand: { name: 'X' }, product: { name: 'Sweat Pants Shorts', url: 'https://x.example/s', category: 'shorts' } };
    assert.strictEqual(S.discoverMatch(parse('pants', []), shorts, false), false);
  });

  await test('words in another order find the same product; men’s, black and 2025 are read apart and kept, never left out or claimed', async () => {
    assert.deepStrictEqual(codesOf(await discover('club nike')).sort(), ['FN3859', 'FN3886']);
    assert.deepStrictEqual(codesOf(await discover('oversized hoodie uniqlo')), ['E471808-000']);
    const d = parse('Nike men’s black hoodie 2025');
    assert.deepStrictEqual([d.brand.name, d.line, d.colours, d.years, d.type, d.size], ['Nike', 'men', ['black'], ['2025'], 'hoodies', null]);
    assert.strictEqual(d.text, 'Nike men’s black hoodie 2025', 'the text as typed');
    /* no colour or year on FN3859's record: unknown, not a mismatch */
    assert.deepStrictEqual(codesOf(await discover('Nike men’s black hoodie 2025')), ['FN3859']);
  });

  await test('a known contradiction lowers a product, never removes it; agreement raises it', () => {
    const mk = (code, line, name) => ({ from: 'record', brand: { name: 'B' }, product: { code, name: name || 'Club Hoodie', url: `https://b.example/${code}`, category: 'hoodies', line }, readiness: 'none' });
    const d = parse('club hoodie women', [{ id: 'b', name: 'B' }]);
    const ranked = S.rankDiscover(d, [mk('M1', 'men'), mk('W1', 'women'), mk('U1', 'unisex')]).map((f) => f.product.code);
    assert.deepStrictEqual(ranked, ['W1', 'U1', 'M1']);
    const black = parse('black club hoodie', []);
    /* none of them named exactly "Club Hoodie": an exact name outranks every attribute */
    const byColour = S.rankDiscover(black, [mk('R1', 'men', 'Club Fleece Hoodie Red'), mk('N1', 'men', 'Club Fleece Hoodie'), mk('K1', 'men', 'Club Fleece Hoodie Black')]).map((f) => f.product.code);
    assert.deepStrictEqual(byColour, ['K1', 'N1', 'R1']);
  });

  await test('a size is read apart as before; 511 and 2025 are never sizes', () => {
    assert.deepStrictEqual(parse('Nike tee size L').size, { kind: 'letter', letter: 'L', label: 'L' });
    assert.strictEqual(parse('Levi’s 511').size, null);
    assert.strictEqual(parse('Nike hoodie 2025').size, null);
    assert.deepStrictEqual(parse('Levi’s 511 32x32').size.label, '32x32');
    assert.deepStrictEqual(S.parseQuery('H & M'), { words: 'H &', size: { kind: 'letter', letter: 'M', label: 'M' } }, 'step 1’s parseQuery as it was');
  });

  await test('exact codes first and never invented: FN3886, FN3859, IH1121, K121, E471808; a few of a code’s characters are never exact', async () => {
    for (const [q, code] of [['FN3886', 'FN3886'], ['FN3859', 'FN3859'], ['IH1121', 'IH1121'], ['Carhart K121', 'K121'], ['E471808', 'E471808-000']]) {
      assert.strictEqual(codesOf(await discover(q))[0], code, q);
    }
    const partial = await discover('fn38');
    const fn38 = parse('fn38');
    assert.ok(partial.found.every((f) => S.relevance('fn38', f).tier < 3), 'never an exact code');
    assert.strictEqual(fn38.brand, null);
    assert.deepStrictEqual(codesOf(await discover('FN3887')), [], 'a code one digit off finds nothing: codes are never corrected');
  });

  await test('the same words, the same list; each product once; nothing for words no product has', async () => {
    for (const q of ['hoodie', 'Uniqo', 'crewneck', 'nike tee']) {
      const a = await discover(q);
      const b = await discover(q);
      assert.deepStrictEqual(codesOf(a), codesOf(b), q);
      const keys = a.found.map(keyOf);
      assert.strictEqual(new Set(keys).size, keys.length, q);
    }
    assert.deepStrictEqual((await discover('qwertyzz')).found, []);
    assert.deepStrictEqual((await discover('Zara wool coat')).found, [], 'no wool coat in Fynd’s list: none made up');
  });

  await test('step 1’s search is as it was: the same rows for the same words, discovery off', async () => {
    const one = async (q) => codesOf(await suggestOn(realSizing).search(S.parseQuery(q).words, true, true));
    assert.deepStrictEqual(await one('Uniqo'), [], 'no slips in step 1');
    assert.deepStrictEqual((await one('Nike Club')).sort(), ['FN3859', 'FN3886']);
    assert.deepStrictEqual(await one('Nike Club hoodie'), ['FN3859']);
    assert.deepStrictEqual(await one('nike tee'), [], 'no synonyms in step 1');
  });

  console.log(`\n${passed} passed, ${failures.length} failed\n`);
  process.exit(failures.length ? 1 : 0);
})();
