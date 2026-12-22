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

/* One page of a brand's products for Find Fit: the brand's own search
   where it has one, else its whole list, paged the same way. Nothing here
   calls a product source: Find Fit's list is the products Fynd holds. */
function browse(brand, query) {
  const found = typeof brand.search === 'function' ? brand.search(query || {}) : createIndex(brand.products()).search(query || {});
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

/* the brands planned but not yet browsable, named so the page can say
   which are coming rather than offer choices that do nothing: none listed above */
const PLANNED = ['Nike', 'Zara', 'H&M'].filter((name) => !BRANDS.some((b) => b.name === name));

module.exports = { BRANDS, get, list, browse, PLANNED };
