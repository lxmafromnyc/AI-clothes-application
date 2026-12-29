/* =========================================================
   Fynd — the brands Find Fit can browse

   Each brand is one module answering the same few questions:

     id, name, market   who it is
     coverage           one honest line on how much of its range is here
     products()         the products a shopper can pick from: { code,
                        name, url, category, categoryLabel, line,
                        imageUrl, holds, holdsText }
     search(query)      optional: one page of them matching a query and
                        filters ({ q, category, line, inStock, offset,
                        limit } → { products, total, facets, … }); a
                        brand without it is paged from products()
     find(code)         one product by its exact code, or null — the
                        product's address always comes from here
     detail(code)       the product's page: photos by colour, sizes,
                        fabric, fit — each with its source — and a list
                        of what isn't known (price, reviews, stock…)

   The chart for a chosen product is then looked up exactly as a pasted
   link is (api/_sizing/chart.js: Fynd's record, the live page, an
   official fallback, or why there is none), from the address the brand
   module gives — never one the browser sent.

   Only brands with a working way to pick a product are listed. Every
   other brand Fynd holds a sizing record of (Nike, Carhartt, H&M, Zara…)
   is listed from those records alone (./records-brand.js): only the
   products recorded, and its coverage says so. To give a brand its own
   catalogue, write its module beside uniqlo.js and add it to BRANDS;
   Find Fit needs no change.
   ========================================================= */

'use strict';

const { createIndex } = require('../../_catalog/search');

/* UNIQLO, then every other brand Fynd holds sizing records of, listed from
   those records only, then every participating merchant whose own
   catalogue a person has listed (api/_catalog/merchants) — none yet */
const { MERCHANTS } = require('../../_catalog/merchants');
const { createMerchantBrand } = require('./merchant');
const { recordsBrands } = require('./records-brand');

const OWN = [require('./uniqlo')];
const MERCHANT_BRANDS = MERCHANTS.map(createMerchantBrand);
const BRANDS = OWN.concat(recordsBrands(OWN.concat(MERCHANT_BRANDS)), MERCHANT_BRANDS);

const get = (id) => (typeof id === 'string' ? BRANDS.find((b) => b.id === id) || null : null);

/* what the brand menu shows */
const list = () => BRANDS.map((b) => ({ id: b.id, name: b.name, market: b.market, count: b.products().length, coverage: b.coverage }));

/* the fields a card may carry to the browser; bookkeeping stays here */
const CARD = ['code', 'name', 'brand', 'url', 'category', 'group', 'categoryLabel', 'kind', 'kindLabel', 'line', 'imageUrl', 'holds', 'holdsText', 'status', 'sizeRange', 'price', 'availability'];
const pick = (p) => Object.fromEntries(CARD.filter((k) => p[k] !== undefined).map((k) => [k, p[k]]));

/* A brand without a search of its own (./records-brand.js) is paged from
   one index of its list, built once per list: never again per request */
const INDEXES = new WeakMap();
function indexOf(brand) {
  const products = brand.products();
  const kept = INDEXES.get(brand);
  if (kept && kept.products === products) return kept.index;
  const index = createIndex(products);
  INDEXES.set(brand, { products, index });
  return index;
}

/* One page of a brand's products for Find Fit: the brand's own search
   where it has one, else its whole list, paged the same way. Nothing here
   calls a product source: Find Fit's list is the products Fynd holds. */
function browse(brand, query) {
  const found = typeof brand.search === 'function' ? brand.search(query || {}) : indexOf(brand).search(query || {});
  return {
    brand: {
      id: brand.id,
      name: brand.name,
      market: brand.market,
      coverage: brand.coverage,
      notice: brand.notice || null,
      catalogue: typeof brand.catalogue === 'function' ? brand.catalogue() : null,
      /* a merchant's own photo hosts, for the page to load its photos from; UNIQLO's page knows its own */
      ...(brand.merchant ? { merchant: true, imageHosts: brand.imageHosts } : {})
    },
    products: (found.products || found.items).map(pick),
    /* how many products the brand lists in all, and how many match */
    listed: Number.isInteger(found.listed) ? found.listed : brand.products().length,
    total: found.total,
    offset: found.offset,
    limit: found.limit,
    query: found.query,
    partial: found.partial,
    unmatched: found.unmatched,
    facets: found.facets
  };
}

/* One search across every brand Find Fit lists (or the brands `ids`
   names), in one request, for Find Fit's suggestions: each brand answered
   exactly as browse() answers it alone — its own index, relevance, filters
   and page limit — so nothing a brand's own search finds is lost or ranked
   differently, less its filter facets (a brand's own page draws its
   filters from ?brand=; a suggestion has none, and with hundreds of brands
   they would be most of the answer). Then:
     kept       only the brands with a match for every word: a brand with
                none, or only a "partial" one (the closest, not a match),
                is never offered by any caller, so it isn't sent
     one each   a product page two brands both list (the same canonical
                url) is kept once, by the first brand in BRANDS order —
                Fynd's own sources first, then merchants, as listed. Each
                product kept is its own brand's, as that brand listed it
                (its code, photo and link): nothing is merged across
                brands, and a brand's own products are never deduplicated
                against each other (its answer is its own). A brand's
                `total` still counts a product another brand sent
     budget     when the brands with a match would send more than
                PRODUCT_BUDGET products between them, each sends its own
                best matches only — the same share for every brand, never
                fewer than one — so every brand with a match is still in
                the answer, and the answer stays small however many brands
                are listed. Said as `trimmed` (the share, and how many
                products were held back); below the budget nothing changes
     coverage   every brand's own coverage line, as each says it, the
                first COVERAGE_LINES of them, and how many there are; with
                more, a last line says how many more brands are listed
   A brand whose search throws is named in `failed` and the rest still
   answer. Nothing here calls a product source. */
const COVERAGE_LINES = 24;
/* the most products one answer across brands carries before each brand's share is trimmed */
const PRODUCT_BUDGET = 240;
/* the optional `ids` filter only: how many brands one request may name. Without ids every brand is searched */
const MAX_IDS = 100;
function browseAll(query, ids) {
  const asked = Array.isArray(ids) && ids.length ? [...new Set(ids)].slice(0, MAX_IDS).map(get).filter(Boolean) : BRANDS;
  const unknown = Array.isArray(ids) ? [...new Set(ids)].slice(0, MAX_IDS).filter((id) => !get(id)) : [];
  /* each product page, by the brand that sent it first */
  const seen = new Map();
  const answers = [];
  const coverage = [];
  const failed = [];
  asked.forEach((brand) => {
    let answer;
    try { answer = browse(brand, query); } catch (err) { failed.push(brand.id); return; }
    delete answer.facets;
    if (typeof answer.brand.coverage === 'string' && answer.brand.coverage) coverage.push(answer.brand.coverage);
    if (answer.partial || !answer.products.length) return;
    answer.products = answer.products.filter((p) => {
      if (typeof p.url !== 'string') return false;
      const by = seen.get(p.url);
      if (by && by !== brand.id) return false;
      seen.set(p.url, brand.id);
      return true;
    });
    if (answer.products.length) answers.push(answer);
  });
  const sent = answers.reduce((n, a) => n + a.products.length, 0);
  let trimmed = null;
  if (sent > PRODUCT_BUDGET) {
    /* each brand's own best first (its index's order), the same share for all, at least one */
    const share = Math.max(1, Math.floor(PRODUCT_BUDGET / answers.length));
    let held = 0;
    answers.forEach((a) => { if (a.products.length > share) { held += a.products.length - share; a.products = a.products.slice(0, share); } });
    trimmed = { share, held, brands: answers.length };
  }
  const lines = coverage.slice(0, COVERAGE_LINES);
  if (coverage.length > COVERAGE_LINES) lines.push(`${coverage.length - COVERAGE_LINES} more brands are in Fynd’s list.`);
  return { answers, asked: asked.length, coverage: lines, coverageCount: coverage.length, trimmed, failed, unknown };
}

/* the brands planned but not yet browsable, named so the page can say
   which are coming rather than offer choices that do nothing: none listed above */
const PLANNED = ['Nike', 'Zara', 'H&M'].filter((name) => !BRANDS.some((b) => b.name === name));

module.exports = { BRANDS, get, list, browse, browseAll, PLANNED, MAX_IDS, COVERAGE_LINES, PRODUCT_BUDGET };
