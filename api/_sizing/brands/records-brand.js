/* =========================================================
   Fynd — a brand Find Fit lists from Fynd's own sizing records only

   createRecordsBrand({ brand, market }) answers the same questions as
   the UNIQLO module (./uniqlo.js) and a merchant's (./merchant.js) —
   products(), search() (paged by ./index.js), find(), detail(),
   coverage, notice — for a brand Fynd has no catalogue of, only the
   products it keeps a sizing record of (api/_sizing/records/).

   That is a short list, and it says so: its coverage is the count of
   those records, never the brand's range. Each product is the record's
   own identity — brand, market, exact code, the record's own product
   link, category and line — and its photo only from the brand's own
   image host (./record-photos.js). Nothing here reads a website, and
   nothing is filled in that a record doesn't hold.

   Being listed says nothing about sizing. What Fynd holds is said
   apart, as the UNIQLO list says it (status: chart, garment,
   comparable), from the record and schema.isVerified alone: a record
   listed here is as unverified as it was, and one holding only a body
   chart is no more comparable for being listed.
   ========================================================= */

'use strict';

const { CATEGORIES } = require('../../_catalog/product');
const sizingRecords = require('../records');
const { summary, recordFrom } = sizingRecords;
const schema = require('../schema');
const decision = require('../decision');
const { recordPhoto, photoHosts } = require('./record-photos');

const HOLDS_TEXT = {
  'checked-chart': 'Fynd has this product’s chart, checked',
  'unchecked-chart': 'Fynd has this product’s chart, not yet checked'
};
/* hoodies and sweatshirts under one filter, as the UNIQLO list groups them; the record's own
   category stays the narrower type */
const GROUPS = { hoodies: 'sweatshirts-hoodies', sweatshirts: 'sweatshirts-hoodies' };
const KINDS = { hoodies: 'Hoodies', sweatshirts: 'Sweatshirts' };
const RANK = { 'checked-chart': 0, 'unchecked-chart': 1 };
const CODE = /^[A-Z0-9][A-Z0-9-]{2,30}$/;

/* the brand's id in Find Fit's links: "nike", "hm"; a market other than the US after it */
const idFor = (brand, market) => `${String(brand).toLowerCase().replace(/[^a-z0-9]/g, '')}${market === 'US' ? '' : `-${String(market).toLowerCase()}`}`;

function createRecordsBrand({ brand, market }) {
  const mine = () => sizingRecords.all().filter((r) => r.brand === brand && r.region === market);

  function build() {
    return mine().map((r) => {
      const s = summary(r);
      const holds = schema.isVerified(r) ? 'checked-chart' : 'unchecked-chart';
      const group = GROUPS[r.category] || (CATEGORIES[r.category] ? r.category : 'other');
      const kind = KINDS[r.category] ? r.category : null;
      return Object.freeze({
        code: r.product.code,
        name: r.product.name,
        brand: r.brand,
        url: r.product.url,
        category: r.category,
        group,
        categoryLabel: CATEGORIES[group],
        kind,
        kindLabel: kind ? KINDS[kind] : null,
        line: r.line,
        imageUrl: recordPhoto(r),
        /* the sizes it is sold in, from Fynd's record, so a size filter finds it */
        sizeLabels: r.sizes.slice(),
        holds,
        holdsText: HOLDS_TEXT[holds],
        /* listed from Fynd's own records, and — separately — what they hold for its sizing */
        status: Object.freeze({
          catalogue: 'fynd-records',
          chart: 'own',
          garment: s.garmentDimensions.length ? (s.verified ? 'verified' : 'unverified') : 'none',
          comparable: Boolean(s.comparable)
        }),
        /* bookkeeping, never on a card: the record this product is */
        recordId: r.id
      });
    }).sort((a, b) => (RANK[a.holds] - RANK[b.holds]) || a.categoryLabel.localeCompare(b.categoryLabel) || a.name.localeCompare(b.name) || a.code.localeCompare(b.code));
  }

  let VIEW = null;
  const view = () => {
    if (!VIEW) {
      const products = build();
      /* an exact code names one product: a code two records share (two lines, say) names neither */
      const seen = new Map();
      products.forEach((p) => seen.set(p.code, seen.has(p.code) ? null : p));
      VIEW = { products, byCode: seen };
    }
    return VIEW;
  };

  const find = (code) => (typeof code === 'string' && CODE.test(code) ? view().byCode.get(code) || null : null);

  /* the product's page: what Fynd's record holds, each with its source, and by name what it doesn't */
  function detail(code) {
    const p = find(code);
    if (!p) return null;
    const record = sizingRecords.byId(p.recordId);
    const from = recordFrom(record);
    const colours = p.imageUrl ? [{ code: null, label: 'Photo', image: p.imageUrl, chip: null }] : [];
    const missing = ['price', 'description', 'care', 'reviews', 'availability'];
    if (!record.material || !record.material.composition) missing.push('fabric');
    if (!record.fit) missing.push('fit');
    const verified = schema.isVerified(record);
    return {
      brand,
      retailer: brand,
      market,
      code: p.code,
      name: p.name,
      url: p.url,
      buyUrl: p.url,
      imageHosts: photoHosts(brand),
      pageHosts: (schema.OFFICIAL_HOSTS[brand] || []).slice(),
      category: p.category,
      categoryLabel: p.categoryLabel,
      line: p.line,
      holds: p.holds,
      holdsText: p.holdsText,
      status: Object.assign({}, p.status),
      colours,
      defaultColour: null,
      coloursNote: 'Only one photo of this product is known to Fynd, so its other colours aren’t shown.',
      gallery: [],
      sizes: { list: record.sizes.slice(), source: `Fynd’s record of this product, ${from}` },
      fit: record.fit && record.fit.brandWords ? { words: record.fit.brandWords, source: record.fit.source } : null,
      material: record.material && record.material.composition ? { text: record.material.composition, source: record.material.source } : null,
      recordedAt: record.retrievedAt,
      recordFrom: from,
      recordVerified: verified,
      imagesFrom: p.imageUrl ? `${photoHosts(brand).join(', ')}, the photo ${brand}’s own page names for this product` : null,
      missing,
      /* sizing, apart from being listed: the record itself, and the decision without a profile */
      sizing: { record: record.id, verified, decision: decision.decide(null, record) }
    };
  }

  const count = () => view().products.length;
  const products = (n) => `${n} ${brand} ${market} ${n === 1 ? 'product' : 'products'}`;
  return {
    id: idFor(brand, market),
    name: brand,
    market,
    /* how much is here, in one honest line: Fynd's own records, never the brand's range */
    get coverage() { return `${products(count())} in Fynd’s saved sizing records — not ${brand}’s full range.`; },
    get notice() {
      return `Fynd’s list holds only the ${products(count())} it keeps a sizing record of — it isn’t connected to ${brand}’s catalogue. For any other ${brand} product, close this list and paste the product’s link in Find Fit: Fynd shows its size chart where it holds one, and says so plainly when it can’t.`;
    },
    records: true,
    products: () => view().products,
    find,
    detail
  };
}

/* Every brand and market Fynd holds a record of that no module above lists already (UNIQLO's
   own, a merchant's): one records-backed brand each, in name order. */
function recordsBrands(taken) {
  const listed = new Set(taken.map((b) => `${b.name}\n${b.market}`));
  const ids = new Set(taken.map((b) => b.id));
  const pairs = new Map();
  sizingRecords.all().forEach((r) => {
    const key = `${r.brand}\n${r.region}`;
    if (!listed.has(key) && !pairs.has(key)) pairs.set(key, { brand: r.brand, market: r.region });
  });
  /* an id already taken — by a module above, or by an earlier brand here ("H&M" and "HM") — is
     never listed twice: get() could reach only one */
  return [...pairs.values()]
    .sort((a, b) => a.brand.localeCompare(b.brand) || a.market.localeCompare(b.market))
    .filter((p) => {
      const id = idFor(p.brand, p.market);
      if (ids.has(id)) return false;
      ids.add(id);
      return true;
    })
    .map(createRecordsBrand);
}

module.exports = { createRecordsBrand, recordsBrands, idFor };
