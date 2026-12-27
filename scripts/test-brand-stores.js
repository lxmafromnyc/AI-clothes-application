#!/usr/bin/env node
/* =========================================================
   Fynd — Find Fit step 2's brand links (assets/brand-stores.js)

   Offline: the registry and its reading of the shopper's words only.
   Nothing is fetched — a link only opens the brand's own site.

   What is asserted:
     * one brand named, by name, alias or signature product → that brand;
       none, or two → none chosen
     * a brand whose name is also an everyday word (Gap, Supreme) only when
       that word opens the words, alone or before a garment word; H&M only
       as "H&M" / "h and m", never "h m"
     * links: only the search addresses confirmed in a browser, with the
       words encoded exactly as typed; every other brand a home page, said
       as a visit
     * Google Shopping: its own product search for any words, built from
       a fixed address
     * no Shopify storefront is searched: the candidates' outcomes are a
       record only

   Usage: node scripts/test-brand-stores.js
   ========================================================= */

'use strict';

const assert = require('assert');
const Brands = require('../assets/brand-stores.js');

let passed = 0;
let failed = 0;
function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ok    ${name}`);
  } catch (err) {
    failed += 1;
    console.log(`  FAIL  ${name}\n        ${err && err.message ? err.message : err}`);
  }
}
const read = (q) => { const r = Brands.recognize(q); return [r.state, r.brand ? r.brand.id : null, (r.brands || []).map((b) => b.id).sort()]; };

console.log('\nwhich brand the words name');

test('the required cases: everyday words are not brands; the brands named plainly are; two brands or none choose none', () => {
  assert.deepStrictEqual(read('thigh gap jeans'), ['none', null, []]);
  assert.deepStrictEqual(read('supreme comfort hoodie'), ['none', null, []]);
  assert.deepStrictEqual(read('h m tee'), ['none', null, []]);
  assert.deepStrictEqual(read('Gap jeans'), ['one', 'gap', []]);
  assert.deepStrictEqual(read('Supreme hoodie'), ['one', 'supreme', []]);
  assert.deepStrictEqual(read('H&M tee'), ['one', 'hm', []]);
  assert.deepStrictEqual(read('nike vs adidas'), ['ambiguous', null, ['adidas', 'nike']]);
  assert.deepStrictEqual(read('black leggings'), ['none', null, []]);
});

test('Gap and Supreme: alone, in any case, or before a garment word — never later in the words or before an ordinary word', () => {
  for (const q of ['gap', 'GAP', 'Gap hoodie', 'gap  sweatshirt', 'supreme', 'SUPREME tee', 'supreme jacket']) assert.strictEqual(read(q)[0], 'one', q);
  for (const q of ['mind the gap hoodie', 'black gap jeans', 'gap year sweatshirt', 'supreme quality jeans', 'the supreme leader tee', 'gapjeans', 'supremely soft hoodie']) assert.deepStrictEqual(read(q), ['none', null, []], q);
});

test('names, aliases, misspellings and signature products: that one brand', () => {
  const one = (q, id) => assert.deepStrictEqual(read(q), ['one', id, []], q);
  one('super puff', 'aritzia');
  one('lululemon align', 'lululemon');
  one('zara blazer', 'zara');
  one('gymshark hoodie', 'gymshark');
  one('quince cashmere', 'quince');
  one('Lululemmon define jacket', 'lululemon');
  one('abercrombe hoodie', 'abercrombie');
  one('Abercrombie & Fitch sweatshirt', 'abercrombie');
  one('aritza wilfred', 'aritzia');
  one('patgonia fleece', 'patagonia');
  one('h & m hoodie', 'hm');
  one('H and M tee', 'hm');
  one('Stüssy hoodie', 'stussy');
  one('the north face nuptse', 'the-north-face');
  one('aritzia super puff', 'aritzia');
  one('old navy jeans', 'old-navy');
});

test('two brands named: none chosen, whichever words join them', () => {
  for (const q of ['nike or adidas hoodie', 'zara h&m blazer', 'gymshark lululemon leggings', 'nike super puff', 'gap hoodie nike']) {
    const r = Brands.recognize(q);
    assert.strictEqual(r.state, 'ambiguous', q);
    assert.ok(r.brands.length >= 2, q);
  }
});

test('words naming no brand Fynd lists: none (the shopper keeps the product link and Use … anyway)', () => {
  for (const q of ['oversized grey hoodie', 'navy crewneck sweatshirt', 'lulu', 'align leggings', 'revolve dress', 'carhartt detroit jacket', 'hm', 'h-m tee', '', '   ']) {
    assert.deepStrictEqual(read(q), ['none', null, []], JSON.stringify(q));
  }
});

console.log('\nthe links');

/* every search address here was opened in a browser on 2026-12-25 and showed that site's results */
const CONFIRMED = {
  everlane: 'https://www.everlane.com/search?q=', reformation: 'https://www.thereformation.com/search?q=', gymshark: 'https://www.gymshark.com/search?q=',
  allbirds: 'https://www.allbirds.com/search?q=', quince: 'https://www.quince.com/search?q=', asos: 'https://www.asos.com/us/search/?q=',
  'fashion-nova': 'https://www.fashionnova.com/search?query=', boohoo: 'https://us.boohoo.com/search?text=', prettylittlething: 'https://www.prettylittlething.us/search?text=',
  zara: 'https://www.zara.com/us/en/search?searchTerm=', hm: 'https://www2.hm.com/en_us/search-results.html?q=', uniqlo: 'https://www.uniqlo.com/us/en/search?q=',
  gap: 'https://www.gap.com/browse/search.do?searchText=', 'old-navy': 'https://oldnavy.gap.com/browse/search.do?searchText=',
  'banana-republic': 'https://bananarepublic.gap.com/browse/search.do?searchText=', abercrombie: 'https://www.abercrombie.com/shop/us/search?searchTerm=',
  nike: 'https://www.nike.com/w?q=', adidas: 'https://www.adidas.com/us/search?q=', lululemon: 'https://shop.lululemon.com/search?Ntt=',
  alo: 'https://www.aloyoga.com/search?q=', vuori: 'https://vuoriclothing.com/search?q=', 'the-north-face': 'https://www.thenorthface.com/en-us/search?q=',
  aritzia: 'https://www.aritzia.com/us/en/search?q=', 'ralph-lauren': 'https://www.ralphlauren.com/search?q=', 'louis-vuitton': 'https://us.louisvuitton.com/eng-us/search/',
  stussy: 'https://www.stussy.com/search?q=', nordstrom: 'https://www.nordstrom.com/sr?keyword=', depop: 'https://www.depop.com/search/?q=',
  poshmark: 'https://poshmark.com/search?query=', stockx: 'https://stockx.com/search?s=', grailed: 'https://www.grailed.com/shop?query='
};
const VISIT_ONLY = {
  bombas: 'https://bombas.com/', shein: 'https://us.shein.com/', patagonia: 'https://www.patagonia.com/home/', gucci: 'https://www.gucci.com/us/en/',
  prada: 'https://www.prada.com/us/en.html', supreme: 'https://us.supreme.com/', amazon: 'https://www.amazon.com/', thredup: 'https://www.thredup.com/'
};

test('31 confirmed site searches and 8 home pages, and nothing else', () => {
  assert.strictEqual(Object.keys(CONFIRMED).length, 31);
  assert.strictEqual(Object.keys(VISIT_ONLY).length, 8);
  assert.deepStrictEqual(Brands.BRANDS.map((b) => b.id).sort(), Object.keys(CONFIRMED).concat(Object.keys(VISIT_ONLY)).sort());
});

test('a search link: the confirmed address, the words exactly as typed (spaces collapsed), encoded so they change only the query', () => {
  const typed = '  Grey   Hoodie & M/size?x=1#y  ';
  for (const b of Brands.BRANDS.filter((x) => CONFIRMED[x.id])) {
    const cut = Brands.shortcut(b, typed);
    assert.strictEqual(cut.kind, 'search', b.id);
    assert.strictEqual(b.search.split('{q}').length, 2, b.id);
    assert.strictEqual(cut.url, `${CONFIRMED[b.id]}${encodeURIComponent('Grey Hoodie & M/size?x=1#y')}`, b.id);
    const u = new URL(cut.url);
    assert.strictEqual(u.protocol, 'https:', b.id);
    assert.strictEqual(u.origin, new URL(CONFIRMED[b.id]).origin, b.id);
    assert.ok(!u.hash, b.id);
    assert.strictEqual(cut.label, `Search “Grey Hoodie & M/size?x=1#y” on ${b.name}`, b.id);
  }
  assert.strictEqual(Brands.shortcut(Brands.byId('aritzia'), 'super puff').url, 'https://www.aritzia.com/us/en/search?q=super%20puff');
  assert.strictEqual(Brands.shortcut(Brands.byId('lululemon'), 'lululemon align').url, 'https://shop.lululemon.com/search?Ntt=lululemon%20align');
  assert.strictEqual(Brands.shortcut(Brands.byId('zara'), 'zara blazer').url, 'https://www.zara.com/us/en/search?searchTerm=zara%20blazer');
  assert.strictEqual(new URL(Brands.shortcut(Brands.byId('zara'), 'zara blazer&searchTerm=x').url).searchParams.get('searchTerm'), 'zara blazer&searchTerm=x');
});

test('a home page: said as a visit to the official store, never as a search', () => {
  for (const b of Brands.BRANDS.filter((x) => VISIT_ONLY[x.id])) {
    assert.strictEqual(b.search, null, b.id);
    const cut = Brands.shortcut(b, 'anything at all');
    assert.deepStrictEqual([cut.kind, cut.url, cut.label], ['visit', VISIT_ONLY[b.id], `Visit ${b.name}’s official store`], b.id);
    assert.ok(!/search/i.test(cut.label), b.id);
  }
  assert.strictEqual(Brands.shortcut({ id: 'not-a-brand' }, 'x'), null);
  assert.strictEqual(Brands.shortcut(null, 'x'), null);
});

test('Google Shopping: for any words, branded or not, its own product search (udm=28) for the whole of them, from the fixed address — never a home page', () => {
  for (const q of ['nike tech fleece', 'black leggings', 'revolve slip dress', 'nike vs adidas', 'super puff']) {
    const cut = Brands.shoppingSearch(q);
    const u = new URL(cut.url);
    assert.deepStrictEqual([cut.kind, u.protocol, u.host, u.pathname, u.searchParams.get('udm'), u.searchParams.get('q'), [...u.searchParams.keys()], u.hash, cut.site, cut.label],
      ['shopping', 'https:', 'www.google.com', '/search', '28', q, ['udm', 'q'], '', 'google.com', `Find “${q}” across stores`], q);
  }
  assert.strictEqual(Brands.shoppingSearch('nike tech fleece').url, 'https://www.google.com/search?udm=28&q=nike+tech+fleece');
  /* special characters and a long query: kept whole, encoded, the address unchanged */
  const odd = `Levi’s 501 & co #1 / 100% "cotton" ?q=x&udm=2 ${'washed '.repeat(40).trim()}`;
  const u = new URL(Brands.shoppingSearch(`  ${odd}  `).url);
  assert.deepStrictEqual([u.origin, u.pathname, u.searchParams.get('q'), u.searchParams.getAll('udm'), u.hash], ['https://www.google.com', '/search', odd, ['28'], '']);
  assert.strictEqual(Brands.shoppingSearch('   '), null);
  assert.strictEqual(Brands.shoppingSearch(''), null);
});

test('no Shopify storefront is searched: the candidates checked are a record, and the registry offers no product search', () => {
  for (const id of ['gymshark', 'vuori', 'quince', 'alo', 'allbirds', 'bombas', 'fashion-nova', 'stussy', 'kith', 'skims', 'faherty', 'buck-mason', 'marine-layer']) {
    assert.ok(['robots-disallowed', 'robots-unreadable', 'no-endpoint', 'terms-prohibit'].includes(Brands.STOREFRONT_CHECKS[id]), id);
  }
  assert.deepStrictEqual(Object.keys(Brands).sort(), ['BRANDS', 'CHECKED', 'STOREFRONT_CHECKS', 'byId', 'fold', 'recognize', 'shoppingSearch', 'shortcut']);
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
