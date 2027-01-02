/* =========================================================
   Fynd extension — from what was read on the page to what the shopper
   confirms

   Plain functions over what collect.js read (`raw`) and the tables
   FyndPayload labelled (vendor/fynd-payload.js, the same labelling Fynd's
   server uses). No browser API, no network: the panel calls them, and
   scripts/test-extension-extract.js runs them in Node on fixtures.

     detectProduct(raw)    the product: name, brand, address, code, SKU,
                           colour, sizes (with whether each is on offer),
                           where each part came from, and what is missing;
                           found (enough to read its sizing here) and
                           identified (a name, an address, and the page's
                           own word that it is a product page, never a
                           list, search or article: enough to send it to
                           Find Fit as a product alone)
     guessType(name)       hoodie / sweatshirt / T-shirt from the product's
                           own name — a suggestion the shopper confirms,
                           null when the name doesn't say
     charts(raw)           every size table on the page, labelled: what it
                           measures (finished garment, body, not stated),
                           its unit, its columns and rows
     planColumns(chart)    each column: the measurement it is, if its
                           heading says so plainly, and the method its
                           words state — never a method the page doesn't
                           state, and never a body column as a garment's
     parseValue(text)      one cell: a number, a fraction, ½ — or not a
                           number (a range "56-58" is ambiguous, said so)
     buildChart(review)    the request body's `chart` (assets/
                           fit-candidate.js readChart): only what the
                           shopper confirmed, each value with where it
                           came from and whether they corrected it

   Fynd never calls a page's chart "verified": it is read, then confirmed
   by the shopper, and the server compares it as their own numbers. The
   comparison itself is the server's (api/_sizing/engine.js); nothing here
   ranks, scores or recommends.
   ========================================================= */

(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./vendor/fynd-payload.js'), require('./vendor/chart-reading.js'), require('./vendor/sizing-tables.js'), require('./vendor/garment-families.js'));
  else root.FyndExtract = factory(root.FyndPayload, root.FyndChartReading, root.FyndSizingTables, root.FyndGarmentFamilies);
})(typeof self !== 'undefined' ? self : this, function (Payload, Reading, Tables, Families) {
  'use strict';

  const DIMS = ['chestWidth', 'shoulderWidth', 'bodyLength', 'sleeveLength'];
  /* the lower body's own (pants, jeans, sweatpants, shorts): read only from a lower-body garment's chart */
  const LOWER_DIMS = ['waistWidth', 'hipWidth', 'inseam', 'frontRise', 'thighWidth', 'outseam'];
  const LABELS = { chestWidth: 'Chest width', shoulderWidth: 'Shoulder width', bodyLength: 'Body length', sleeveLength: 'Sleeve length',
    waistWidth: 'Waist', hipWidth: 'Hips', inseam: 'Inseam', frontRise: 'Front rise', thighWidth: 'Thigh', outseam: 'Outseam' };
  /* every kind Fynd compares, by its card's word (assets/garment-families.js) */
  const TYPES = Object.fromEntries(Families.IDS.map((id) => [id, Families.labelOf(id)]));
  const familyOf = (type) => Families.familyOf(type);
  const dimsFor = (type) => (familyOf(type) === 'lower_body' ? LOWER_DIMS : DIMS);
  const clean = (v, max) => (typeof v === 'string' || typeof v === 'number' ? String(v).replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max || 160) : '');

  /* a plain web page's address, without its fragment or tracking */
  const TRACKING = /^(utm_[a-z]+|gclid|fbclid|msclkid|mc_[a-z]+|ref|ref_src|_ga|igshid|srsltid)$/i;
  function pageUrl(raw) {
    if (typeof raw !== 'string' || !raw || raw.length > 2000) return null;
    let u;
    try { u = new URL(raw); } catch (err) { return null; }
    if (!/^https?:$/.test(u.protocol) || u.username || u.password || !u.hostname.includes('.')) return null;
    [...u.searchParams.keys()].forEach((k) => { if (TRACKING.test(k)) u.searchParams.delete(k); });
    u.hash = '';
    return u.href;
  }

  /* ---------- a product's sizes, in the order a shopper reads them ----------
     Letter sizes on the usual apparel scale (XXS → XS → S → M → L → XL → XXL → 3XL → 4XL…, "2XL" the same step as
     "XXL"), and plain numbers by their value — never by their characters, so 10 follows 8. Each kind is ordered only
     among its own places in the list: a label that is neither ("One Size", "L Tall", "32x30") keeps its place, and
     every label keeps its own spelling. Only an order, for showing: no size is renamed, merged with another or dropped
     but an exact repeat (case aside) of one already listed. */
  const LETTER_STEPS = { XXXS: -1, '3XS': -1, XXS: 0, '2XS': 0, XS: 1, S: 2, SMALL: 2, M: 3, MEDIUM: 3, L: 4, LARGE: 4, XL: 5, XLARGE: 5, EXTRALARGE: 5, XXL: 6, '2XL': 6, XXLARGE: 6, XXXL: 7, '3XL': 7, XXXXL: 8, '4XL': 8, '5XL': 9, '6XL': 10 };
  function sizeStep(label) {
    const t = clean(label, 20);
    const letters = t.toUpperCase().replace(/[\s.\-]/g, '');
    if (Object.prototype.hasOwnProperty.call(LETTER_STEPS, letters)) return { kind: 'letter', at: LETTER_STEPS[letters] };
    if (/^\d{1,3}(?:\.\d)?$/.test(t)) return { kind: 'number', at: Number(t) };
    return { kind: null, at: null };
  }
  function orderSizes(labels) {
    const seen = new Set();
    const list = (Array.isArray(labels) ? labels : []).map((x) => clean(x, 20)).filter((x) => {
      const key = x.toLowerCase();
      if (!x || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    const steps = list.map(sizeStep);
    const out = list.slice();
    ['letter', 'number'].forEach((kind) => {
      const places = steps.map((s, i) => (s.kind === kind ? i : -1)).filter((i) => i >= 0);
      /* a stable sort: two spellings of one step ("XXL", "2XL") keep the page's own order */
      const sorted = places.slice().sort((a, b) => steps[a].at - steps[b].at || a - b).map((i) => list[i]);
      places.forEach((p, n) => { out[p] = sorted[n]; });
    });
    return out;
  }

  /* ---------- the product ---------- */
  function detectProduct(raw) {
    const r = raw || {};
    const p = r.product || {};
    const from = p.from || {};
    const offered = Array.isArray(p.pageSizes) ? p.pageSizes : [];
    const variants = Array.isArray(p.variants) ? p.variants : [];
    /* each size once, with whether it is on offer: the page's picker first, else its variants, else not known */
    const sizes = (Array.isArray(p.sizes) ? p.sizes : []).map((s) => clean(s, 20)).filter(Boolean).map((size) => {
      const onPage = offered.find((x) => x.size === size);
      const inVariants = variants.filter((v) => v.size === size && typeof v.available === 'boolean');
      const available = onPage ? onPage.available : inVariants.length ? inVariants.some((v) => v.available) : null;
      return { size, available };
    });
    const out = {
      name: clean(p.name) || null,
      brand: clean(p.brand, 80) || null,
      url: pageUrl(r.canonical) || pageUrl(p.url) || pageUrl(r.url),
      /* the address the page was read at, as the browser gave it (collect.js location.href) — never its canonical link,
         which any page can set to another site's address */
      readFrom: pageUrl(r.url),
      code: clean(p.code, 60) || null,
      sku: clean(p.sku, 60) || null,
      color: clean(p.color, 40) || null,
      sizes,
      variants: variants.slice(0, 60).map((v) => ({ sku: clean(v.sku, 60) || null, size: clean(v.size, 20) || null, color: clean(v.color, 40) || null, available: typeof v.available === 'boolean' ? v.available : null })),
      retailer: clean(r.retailer, 60) || null,
      from: { name: from.name || null, brand: from.brand || null, sizes: from.sizes || null, color: from.color || null, code: from.code || null }
    };
    out.missing = ['name', 'brand', 'sizes'].filter((k) => (k === 'sizes' ? !sizes.length : !out[k]));
    /* what kind of page it is, as the page itself says (pageIdentity): one product, plainly not one, or
    not known. A page that plainly isn't one product (a collection, search results, an article, a home
    page) is no product here, whatever product data it also holds */
    const identity = out.name && out.url ? pageIdentity(r, out.url, from) : { is: null, why: null };
    out.pageIs = identity.is;
    out.pageWhy = identity.why;
    /* a page with no product name, no structured data and no sizes is not a product page Fynd can read */
    out.found = Boolean(out.name && (from.name === 'json-ld' || sizes.length || out.brand)) && out.pageIs !== 'not-product';
    /* enough to send as a product alone (Send to Find Fit, FyndPayload.productOnly): a page that says it
       is one product — or, only once the shopper confirms it, one that may be (uncertain). Never a page
       that plainly isn't one, whatever the shopper says */
    out.identified = out.pageIs === 'product' || out.pageIs === 'uncertain';
    out.type = guessType(out.name);
    /* what the name says when it names no kind Fynd compares: knitwear, a jacket or coat, a bottom (said to the shopper, never made a kind) */
    out.kindSaid = out.type ? null : kindNamed(out.name);
    return out;
  }

  /* What kind of page this is, from what the page itself says (collect.js pageKind) and its address —
     nothing guessed from its words or its look. { is, why }:

       not-product  it plainly isn't one product's page:
                      * the page declares so, and nothing it also carries overrides that (no og:type,
                        meta tag or Product data): its structured data — at its top, or as a page's main
                        entity — is a collection, search results, an article or another kind of page
                        (NOT_PRODUCT_TYPES); or a list (ItemList, ProductCollection…) with no one product
                        of its own beside it, or a list as the page's main entity; or several products
                        and no one product group; or several Product microdata items and nothing else;
                        or its og:type is article
                      * its address is no product page's: none at all, a home page (no path, only a
                        market, or /home, /index.html), or a "search" path segment
                      * its address looks like a search (a search query), an article (/blog/, /journal/…)
                        or a collection with no product in its path — and the page holds no product of
                        its own in its structured data (one Product or ProductGroup, at its top or as its
                        main entity, or one Product microdata item). An address's words never outweigh
                        that: a shop may keep a product under /category/… or carry a search's ?q= on
                        it. They do outweigh an og:type or product: tags alone
       product      it says it is one product's page: one product of its own in its structured data (as
                    above), an og:type of product, or product: meta tags
       uncertain    neither: a page with a name and an address that may be one product. Sent only once
                    the shopper confirms it (sidepanel.js), never on its own */
  const NOT_PRODUCT_TYPES = /^(CollectionPage|SearchResultsPage|Article|BlogPosting|NewsArticle|TechArticle|Report|Blog|FAQPage|QAPage|AboutPage|ContactPage|ProfilePage)$/i;
  const LIST_TYPES = /^(ItemList|OfferCatalog|ProductCollection)$/i;
  const SEARCH_QUERY = /^(q|query|search|searchterm|search_query|keyword|keywords|text)$/i;
  const ARTICLE_PATH = /^(blog|blogs|news|journal|articles?|stories|story|magazine|editorial)$/i;
  const COLLECTION_PATH = /^(collections?|categor(y|ies)|catalog|catalogue|shop-all)$/i;
  const PRODUCT_PATH = /^(products?|p|dp|items?|itm|pd|prd)$/i;
  const HOME_PATH = /^(home|index\.html?|index\.php|default\.aspx?)$/i;
  const MARKET = /^[a-z]{2}(?:[_-][a-z]{2})?$/i;
  function pageIdentity(raw, url, from) {
    const k = raw && raw.pageKind && typeof raw.pageKind === 'object' ? raw.pageKind : {};
    const og = typeof k.ogType === 'string' ? k.ogType.trim().toLowerCase() : '';
    const words = (v) => (Array.isArray(v) ? v.filter((t) => typeof t === 'string') : []);
    const types = words(k.ldTypes);
    const mainTypes = words(k.mainTypes);
    const count = (v, fallback) => (typeof v === 'number' && v >= 0 ? v : fallback);
    /* a reading from before pageKind counted them: its own structured data's product, if it named one */
    const ldProducts = count(k.ldProducts, from && from.name === 'json-ld' ? 1 : 0);
    const ldGroups = count(k.ldGroups, 0);
    const mainProducts = count(k.mainProducts, 0);
    const microdata = count(k.microdataProducts, k.microdata === true ? 1 : 0);
    const ogProduct = /^(og:)?product(\.item|\.group)?$/.test(og);
    /* one product of its own: one group, or one product, at the top — or, with none there, one as its main entity */
    const oneProduct = ldGroups === 1 || (ldGroups === 0 && ldProducts === 1) || (ldProducts === 0 && mainProducts === 1);
    const structured = oneProduct || microdata === 1;
    const no = (why) => ({ is: 'not-product', why });
    /* what the page declares it is, before anything that says otherwise */
    const declared = types.concat(mainTypes).find((t) => NOT_PRODUCT_TYPES.test(t));
    if (declared) return no(declared.toLowerCase());
    if (/^article\b/.test(og)) return no('article');
    if (mainTypes.some((t) => LIST_TYPES.test(t))) return no('list');
    if (types.some((t) => LIST_TYPES.test(t)) && !oneProduct) return no('list');
    if (ldGroups > 1 || (ldGroups === 0 && ldProducts > 1)) return no('list');
    if (microdata > 1 && !ldProducts && !mainProducts && !ogProduct && k.productMeta !== true) return no('list');
    /* an address that is no product page's */
    let u = null;
    try { u = new URL(url); } catch (err) { return no('no-address'); }
    const parts = u.pathname.split('/').filter(Boolean);
    if (!parts.length || parts.every((x) => MARKET.test(x)) || (HOME_PATH.test(parts[parts.length - 1]) && parts.slice(0, -1).every((x) => MARKET.test(x)))) return no('home-page');
    if (parts.some((x) => /^search$/i.test(x))) return no('search');
    /* an address's words: they never outweigh a product of the page's own */
    if (!structured) {
      if ([...u.searchParams.keys()].some((x) => SEARCH_QUERY.test(x))) return no('search');
      if (parts.some((x) => ARTICLE_PATH.test(x))) return no('article');
      if (parts.some((x) => COLLECTION_PATH.test(x)) && !parts.some((x) => PRODUCT_PATH.test(x))) return no('collection');
    }
    if (structured || ogProduct || k.productMeta === true) return { is: 'product', why: null };
    return { is: 'uncertain', why: null };
  }

  /* The kind of garment, only from the product's own words (assets/garment-families.js classify — the one list the
     server sizes by too): a subtype Fynd compares, upper or lower body, or null. Footwear is never one: it is said
     (kindNamed), never made a garment. A name that names no kind is the shopper's to say. */
  function guessType(name) {
    const c = Families.classify(name);
    return c && c.family !== 'footwear' ? c.subtype : null;
  }
  /* Knitwear by the product's own words — a sweater, jumper or knit ("Cashmere Quarter-Zip Sweater"): an upper-body
     subtype Fynd compares, beside a hoodie or sweatshirt of the shopper's. A material ("Cashmere") or a closure
     ("Quarter-Zip") alone is not knitwear. */
  function isKnitwear(name) {
    const c = Families.classify(name);
    return Boolean(c && c.subtype === 'knitwear');
  }
  /* A kind the product's name says that Fynd's sizing doesn't compare: 'footwear' (shoes, sneakers, boots, loafers,
     sandals, heels…) — said to the shopper, never made a garment. null otherwise. */
  function kindNamed(name) {
    const c = Families.classify(name);
    return c && c.family === 'footwear' ? 'footwear' : null;
  }

  /* ---------- the size tables ---------- */
  function charts(raw) {
    const found = Payload.candidates(raw || {});
    const read = new Set(found.list.map((c) => c.index));
    return {
      confident: found.confident,
      /* tables shaped like a size chart (a column of sizes, numbers beside
         it) that the deterministic reader couldn't label: unknown headings,
         headings over two rows. Only the AI-assisted reading is offered for them. */
      unread: ((raw && raw.tables) || []).slice(0, 12).map((t, rawIndex) => ({ t, rawIndex }))
        .filter(({ t, rawIndex }) => !read.has(rawIndex) && Reading.gridShape(t.grid || t.rows))
        .map(({ t, rawIndex }) => {
          const grid = t.grid || t.rows;
          const shape = Reading.gridShape(grid);
          return { rawIndex, title: clean(t.caption || t.heading || '', 80) || null, inDialog: Boolean(t.inDialog), visible: Boolean(t.visible), columns: grid[0].filter((h, i) => i !== shape.sizeColumn && h).map((h) => clean(h, 40)), sizes: shape.bodyRows.length };
        }),
      list: found.list.map((c, i) => ({
        index: i,
        rawIndex: c.index,
        measures: c.chart.measures,
        unit: c.chart.unit,
        /* 'selected-control': the size guide's own CM / IN switch has it on */
        unitFrom: c.chart.unitFrom || null,
        title: c.chart.title || c.heading || null,
        tab: c.tab,
        inDialog: c.inDialog,
        visible: c.visible,
        columns: c.chart.columns,
        methodsSaid: c.chart.methods || null,
        rows: c.chart.rows
      }))
    };
  }

  /* which measurement a heading is, and the method its words state: the shared,
     deterministic readers (assets/chart-reading.js) — the server checks a model's
     proposals with the same ones */
  const dimOf = Reading.dimOf;
  const methodSaid = Reading.methodSaid;

  /* family: the garment's (assets/garment-families.js) — a lower-body chart's waist, hip, inseam, rise, thigh and
     outseam; a top's chest, length, sleeves and shoulders. Never one family's heading read as the other's */
  function planColumns(chart, family) {
    const used = new Set();
    return (chart.columns || []).map((header, i) => {
      let dim = chart.measures === 'body' ? null : dimOf(header, family === 'lower_body' ? 'lower_body' : undefined);
      /* a measurement named twice: the first column only; the shopper can move it */
      if (dim && used.has(dim)) dim = null;
      if (dim) used.add(dim);
      const words = `${header} ${(chart.methodsSaid && chart.methodsSaid[i]) || ''}`;
      return { index: i, header, dim, method: dim ? methodSaid(dim, words) : null, said: (chart.methodsSaid && chart.methodsSaid[i]) || null };
    });
  }

  /* one cell: a number (21, 21.5, 21,5, 21 1/2, 21½) — or not: a range is ambiguous (assets/chart-reading.js) */
  function parseValue(text) {
    const p = Reading.parseCell(text);
    return { value: p.value, problem: p.problem };
  }

  /* ---------- the review: what the shopper sees and corrects ---------- */
  /* from one labelled chart: each size's cell for each mapped column */
  /* Where each part of Fynd's own reading came from. Only the chart itself —
     its caption and its headings — is ground for filling something in
     automatically. A unit, a method or a "garment measurements" claim that
     comes only from text near the table (a paragraph above it, which may be
     about something else, or written to mislead) is kept as a proposal the
     shopper confirms. Text addressed to software is not used at all. */
  /* A table's own container saying, in so many words, that its values are the finished product's actual
     measurements ("The dimensions shown below are the actual measurements of the product." — UNIQLO's Product Size
     view): the page's explicit statement, kept with its words, and as good as the chart's own heading for what it
     measures. Never a body size view (whose words say "body size measurements"), never text addressed to software,
     never a looser phrase. It says nothing of how any one measurement is taken. */
  const GARMENT_STATEMENT = /(?:the\s+)?(?<![a-z])(?:dimensions|measurements)\s+(?:shown\s+)?(?:below|above)\s+are\s+(?:the\s+)?actual\s+(?:measurements|dimensions)\s+of\s+the\s+(?:product|garment|item)\b[^.]{0,80}\./i;
  const BODY_WORDS = /\bbody\s+(?:size\s+)?measurements?\b/i;
  function garmentStatement(before) {
    const t = String(before || '');
    const m = GARMENT_STATEMENT.exec(t);
    return m && !BODY_WORDS.test(t) && !Reading.aimedAtSoftware(t) ? clean(m[0], 200) : null;
  }
  /* the chart's own word for what it measures: its caption and headings, or the page's explicit statement with it */
  const chartsOwn = (g) => Boolean(g) && !g.aimed && !g.ragged && (g.measures === 'chart' || g.measures === 'stated');
  function grounding(chart, plan, rawTable) {
    if (!rawTable) return null;
    const caption = String(rawTable.caption || '');
    const before = String(rawTable.before || '');
    const aimed = Reading.aimedAtSoftware(before) || Reading.aimedAtSoftware(caption);
    const chartWords = `${Reading.aimedAtSoftware(caption) ? '' : caption} ${(chart.columns || []).join(' ')}`;
    const ownMethods = chart.columns ? Tables.methodsOf(chart.columns, Reading.aimedAtSoftware(caption) ? '' : caption) : null;
    /* the rows the deterministic reading used */
    const grid = rawTable.rows || rawTable.grid || [];
    const shape = Reading.gridShape(grid);
    /* rows that don't line up with the headings: any heading row narrower than the data
       (a merged heading cell read once shifts every later column) */
    const extent = (r) => r.reduce((w, c, i) => (c ? i + 1 : w), 0);
    const dataWidth = shape ? Math.max(...shape.bodyRows.map((ri) => extent(grid[ri]))) : 0;
    const ragged = Boolean(shape) && grid.slice(0, shape.headerRows).some((r) => r.length < dataWidth || extent(r) < dataWidth);
    return {
      aimed,
      ragged,
      /* the size guide's own unit switch, set to this unit, is the page's own
         word for it — as good as the chart's, never text near the table */
      unit: chart.unit === 'cm' || chart.unit === 'in'
        ? (Tables.unitOf(chartWords) === chart.unit ? 'chart'
          : chart.unitFrom === 'selected-control' && rawTable.unitSwitch && rawTable.unitSwitch.selected === chart.unit ? 'selected' : 'nearby')
        : null,
      measures: chart.measures === 'finished-garment' ? (Tables.kindOf(chartWords, chart.columns || []) === 'finished-garment' ? 'chart' : garmentStatement(before) ? 'stated' : 'nearby') : null,
      statement: chart.measures === 'finished-garment' ? garmentStatement(before) : null,
      methods: Object.fromEntries(plan.filter((c) => c.dim && c.method).map((c) => [c.index,
        methodSaid(c.dim, `${c.header} ${(ownMethods && ownMethods[c.index]) || ''}`) === c.method ? 'chart' : 'nearby']))
    };
  }

  /* How a bare "Chest" is measured, from the chart's own numbers — only when they leave one answer.
     A chest measured all the way around is about twice the garment's width across; a width across, laid flat,
     sits close to the shoulders' own span across the back. Fynd's sizing records whose chest is published laid flat
     (UNIQLO and Zara hoodies, sweatshirts and T-shirts) run 0.92–1.35 times their shoulder width; around, it would
     be about 1.8–2.7 times. So the chest is taken as laid flat, armpit to armpit, only when, all at once:
       - the chart is the finished garment's, and that is already confirmed (by the chart or the page's statement);
       - the product is one of the tops Fynd sizes (hoodie, sweatshirt, T-shirt) — never knitwear or a kind unknown;
       - its chest heading states no method, and a shoulder column measured across (seam to seam or the broadest
         part) is there, said by the chart's own heading;
       - at least three sizes give both, both rise (or hold) from size to size, and the chest is 0.85–1.45 times the
         shoulder at every one.
     Anything else stays unstated, for the shopper. Recorded as inferred, with its numbers, and the shopper can change it.
     Never a circumference: nothing here ever says a chest is measured around.
     The evidence behind it is UNIQLO's (its Product Size charts, read live, and Fynd's UNIQLO records), so it applies
     to UNIQLO US's Product Size view only: read at a UNIQLO US product page's own address (the pattern retailers.js
     recognises), under UNIQLO's own words "The dimensions shown below are the actual measurements of the product."
     Any other shop, however close its numbers, is unchanged. A Body Size view is never evidence for it (only one
     view is in the page at a time, and a body chart maps no garment measurement). */
  const UNIQLO_PRODUCT_PAGE = /^https:\/\/www\.uniqlo\.com\/us\/en\/products\/E\d{6}-\d{3}(?:\/\d{2})?\/?(?:[?#]|$)/;
  const UNIQLO_STATEMENT = 'The dimensions shown below are the actual measurements of the product.';
  const uniqloProductSize = (readFrom, evidence) => typeof readFrom === 'string' && UNIQLO_PRODUCT_PAGE.test(readFrom)
    && Boolean(evidence) && evidence.source === 'page-statement' && evidence.text === UNIQLO_STATEMENT;
  const SIZED_TOPS = ['hoodies', 'sweatshirts', 'tshirts'];
  const FLAT_TO_SHOULDER = { min: 0.85, max: 1.45 };
  const ACROSS_SHOULDERS = ['seam-to-seam', 'broadest-part-of-shoulders'];
  function chestFromProportions(plan, rows, confirmed, type, readFrom, evidence) {
    if (!confirmed || !SIZED_TOPS.includes(type) || !uniqloProductSize(readFrom, evidence)) return null;
    const chest = plan.find((c) => c.dim === 'chestWidth');
    const shoulder = plan.find((c) => c.dim === 'shoulderWidth');
    if (!chest || chest.method || chest.said || !shoulder || shoulder.nearby || !ACROSS_SHOULDERS.includes(shoulder.method)) return null;
    const pairs = rows.map((r) => [r.cells[chest.index] && r.cells[chest.index].value, r.cells[shoulder.index] && r.cells[shoulder.index].value]);
    if (pairs.length < 3 || pairs.some(([c, sh]) => typeof c !== 'number' || typeof sh !== 'number' || !(c > 0) || !(sh > 0))) return null;
    const rising = (i) => pairs.every((p, k) => k === 0 || p[i] >= pairs[k - 1][i]);
    if (!rising(0) || !rising(1)) return null;
    const ratios = pairs.map(([c, sh]) => c / sh);
    const lo = Math.min(...ratios);
    const hi = Math.max(...ratios);
    if (lo < FLAT_TO_SHOULDER.min || hi > FLAT_TO_SHOULDER.max) return null;
    const r2 = (x) => Math.round(x * 100) / 100;
    return {
      method: 'flat-width-armpit-to-armpit',
      rule: 'chest-to-shoulder',
      sizes: pairs.length,
      min: r2(lo),
      max: r2(hi),
      text: `Inferred from this chart: at all ${pairs.length} sizes the chest is ${r2(lo)}–${r2(hi)} times the shoulder width. Measured all the way around, a chest is about twice the garment’s width across, so this one is measured flat, armpit to armpit.`
    };
  }

  function startReview(chart, product, rawTable, kind) {
    const type = kind !== undefined ? kind : product && product.type;
    const family = familyOf(type) === 'lower_body' ? 'lower_body' : 'upper_body';
    const plan = planColumns(chart, family);
    const rows = (chart.rows || []).map((row) => {
      const cells = {};
      plan.forEach((col) => {
        const raw = row.values[col.index];
        const parsed = parseValue(raw);
        cells[col.index] = { raw: clean(raw, 40), value: parsed.value, problem: parsed.problem, corrected: false };
      });
      const offered = product && product.sizes ? product.sizes.find((s) => s.size === row.size) : null;
      return { size: clean(row.size, 20), cells, available: offered ? offered.available : null };
    });
    const g = grounding(chart, plan, rawTable);
    const checks = [];
    const notes = [];
    let unit = chart.unit === 'in' || chart.unit === 'cm' ? chart.unit : null;
    let measuresConfirmed = chart.measures === 'finished-garment';
    let nearbyMeasures = false;
    /* the page's own statement that these are the product's actual measurements: recorded, with its words */
    let measuresEvidence = null;
    if (g) {
      if (g.measures === 'stated') measuresEvidence = { source: 'page-statement', text: g.statement };
      if (g.aimed) notes.push('Text near this table is addressed to software, not shoppers. Fynd didn’t use it.');
      if (g.unit === 'nearby') {
        if (g.aimed) unit = null;
        else checks.push(`The unit (${unit === 'cm' ? 'centimetres' : 'inches'}) comes from text near the table, not the chart itself.`);
      }
      /* "garment measurements" only from nearby text: the shopper confirms it, as for a chart that doesn't say */
      if (g.measures === 'nearby') { measuresConfirmed = false; nearbyMeasures = true; }
      plan.forEach((c) => {
        if (g.methods[c.index] !== 'nearby') return;
        if (g.aimed) { c.method = null; return; }
        c.nearby = true;
        checks.push(`How “${c.header}” is measured comes from text near the table, not the chart itself.`);
      });
      if (g.ragged) checks.push('The chart’s rows don’t line up with its headings: check that each column’s values are under the right heading.');
    }
    /* a bare "Chest", from the chart's own proportions (chestFromProportions): recorded as inferred, never as said */
    const inferred = chartsOwn(g) ? chestFromProportions(plan, rows, measuresConfirmed, kind !== undefined ? kind : product && product.type, product && product.readFrom, measuresEvidence) : null;
    if (inferred) {
      const chest = plan.find((c) => c.dim === 'chestWidth');
      chest.method = inferred.method;
      chest.inferred = inferred;
    }
    return {
      source: 'page-table',
      /* the family its columns were read for: a lower-body chart's own measurements, or a top's */
      family,
      measures: chart.measures,
      measuresConfirmed,
      unit,
      unitSaid: chart.unit,
      columns: plan,
      rows,
      /* "garment measurements" said only near the table, not by the chart: the shopper confirms it */
      nearbyMeasures,
      /* or said by the page's own statement with the table: confirmed from it, its words kept (the shopper can still untick it) */
      measuresEvidence,
      /* text near the table (or its caption) is addressed to software: what it says is never
         carried into an AI reading, as Fynd's server drops it there (api/_sizing/chart-ai.js) */
      nearbyAimed: Boolean(g && g.aimed),
      /* anything uncertain, for the shopper to check before continuing; none: the automatic path */
      checks,
      checked: false,
      notes
    };
  }

  /* no table on the page: the product's sizes, every value to be typed in */
  function emptyReview(product, type) {
    const kind = type !== undefined ? type : product && product.type;
    const plan = dimsFor(kind).map((dim, i) => ({ index: i, header: LABELS[dim], dim, method: null, said: null }));
    const sizes = product && product.sizes && product.sizes.length ? product.sizes : [];
    return {
      source: 'shopper',
      family: familyOf(kind) === 'lower_body' ? 'lower_body' : 'upper_body',
      measures: 'not-stated',
      measuresConfirmed: false,
      unit: null,
      unitSaid: null,
      columns: plan,
      rows: sizes.map((s) => ({ size: s.size, available: s.available, cells: Object.fromEntries(plan.map((c) => [c.index, { raw: '', value: null, problem: 'empty', corrected: false }])) }))
    };
  }

  /* What a chart read from the page measures is the page's to say, never
     the shopper's. A table whose own words (or the words just before it)
     don't say whether it gives the garment or the body is "not stated",
     and stays so: no confirmation makes it the garment's. The shopper
     confirms only a garment claim the page itself makes (one said only
     near the table), or the measurements they typed in themselves. */
  const SUBJECT_UNKNOWN = 'The retailer’s chart does not specify whether these measurements describe the garment or the body. Fynd will not guess, so this chart cannot be used for garment-to-garment comparison.';
  const subjectUnknown = (review) => Boolean(review) && review.source !== 'shopper' && review.measures !== 'finished-garment' && review.measures !== 'body';
  /* whether the shopper's confirmation may make this review the garment's */
  const confirmable = (review) => Boolean(review) && (review.measures === 'finished-garment' || (review.source === 'shopper' && review.measures !== 'body'));

  /* the request's `chart`: the confirmed columns, the readable values, and where each came from */
  function buildChart(review, product, type) {
    const cols = review.columns.filter((c) => c.dim);
    /* named under the first registry version holding them (api/_sizing/methods.js): a top's four are version 1's, as
       they always were; the lower body's were added in version 2 */
    const methods = { registry: cols.some((c) => LOWER_DIMS.includes(c.dim)) ? 2 : 1 };
    cols.forEach((c) => { methods[c.dim] = c.method || 'not-stated'; });
    return {
      measures: review.measuresConfirmed && confirmable(review) ? 'finished-garment' : review.measures,
      type,
      brand: product && product.brand ? product.brand : null,
      name: product && product.name ? product.name : null,
      url: product && product.url ? product.url : null,
      unit: review.unit,
      methods,
      sizes: review.rows.map((row) => {
        const measurements = {};
        const provenance = {};
        cols.forEach((c) => {
          const cell = row.cells[c.index];
          if (!cell || typeof cell.value !== 'number') return;
          measurements[c.dim] = cell.value;
          provenance[c.dim] = Object.assign({ source: review.source === 'shopper' || (cell.corrected && !cell.raw) ? 'shopper' : 'page-table', header: c.header, corrected: Boolean(cell.corrected) }, review.interpretedBy === 'ai' ? { interpretedBy: 'ai' } : {});
        });
        return { size: row.size, measurements, provenance };
      }).filter((s) => Object.keys(s.measurements).length)
    };
  }

  /* ---------- when the deterministic reading needs help ---------- */
  /* Why a chart Fynd read can't be interpreted reliably on its own: [] means
     the fast path — no model is asked. A body chart is never sent: no reading
     could make it the garment's. */
  const METHOD_HINT = /\b(flat|half|around|circumference|cent(?:er|re)|back|hps|high[\s-]*point|shoulder|seam|armpit|pit|cuff|hem)\b|½|1\/2/i;
  function interpretationNeeds(review, rawTable) {
    if (!review || review.measures === 'body') return [];
    /* a lower-body chart: Fynd's AI-assisted reading knows a top's measurements only, so it is never asked — an
       unnamed column stays unread, a method unsaid stays "the chart doesn't say" */
    if (review.family === 'lower_body') return [];
    const out = [];
    const grid = rawTable && (rawTable.grid || rawTable.rows);
    const shape = grid ? Reading.gridShape(grid) : null;
    /* a layout the AI-assisted reading never takes — no column of sizes, such as a chart with its sizes across the top
       (Zara's "Zone" table): Fynd's server refuses it (api/_sizing/parse-chart.js, the same gridShape), so it is never
       asked and the table's text is never sent. Fynd's own reading stands, with whatever it left for the shopper */
    if (grid && !shape) return [];
    const words = `${(rawTable && rawTable.caption) || ''} ${(rawTable && rawTable.before) || ''}`;
    const cols = review.columns.filter((c) => c.dim);
    /* a second heading row (its size cell empty) the deterministic reader skips */
    if (shape && shape.headerRows > 1) out.push('heading-rows');
    /* rows that don't line up with the headings */
    if (review.checks && review.checks.some((t) => /don’t line up/.test(t))) out.push('structure');
    /* a measurement-like column whose heading Fynd can't name */
    if (review.columns.some((c) => !c.dim && /\b(chest|pit|width|length|sleeve|shoulder|back|arm|body|across)\b/i.test(c.header))) out.push('column');
    /* a method the headings don't state, when the page's other words might */
    if (cols.some((c) => !c.method) && METHOD_HINT.test(words)) out.push('method');
    /* a unit only where Fynd's own reading didn't look: a later heading row, or earlier text */
    if (!review.unit && review.unitSaid !== 'both' && (out.includes('heading-rows') || String((rawTable && rawTable.before) || '').length > 120)) out.push('unit');
    return out;
  }

  /* what is sent to Fynd's server for the AI-assisted reading: the table's
     cell text, caption and the words before it — nothing else from the page,
     and nothing about the shopper */
  const MAX_AI_CHARS = 9000;
  function aiRequest(rawTable, type) {
    const grid = ((rawTable && (rawTable.grid || rawTable.rows)) || []).slice(0, 43).map((r) => r.slice(0, 12).map((c) => clean(c, 60)));
    const body = { table: { grid, caption: clean(rawTable && rawTable.caption, 160), before: clean(rawTable && rawTable.before, 300) }, type: type || null };
    while (JSON.stringify(body).length > MAX_AI_CHARS && body.table.grid.length > 4) body.table.grid.pop();
    return body;
  }

  /* The server's checked proposal (api/_sizing/parse-chart.js) as a review: every
     value is the page's own cell as Fynd parsed it; each mapping is a
     suggestion the shopper must confirm (checked); anything the server
     couldn't support stays unmapped, with its reason. */
  /* base: Fynd's own reading of the same table (startReview), when it had one. What the
     table measures is never the AI's to say: the server keeps it "not stated" unless the
     chart itself says (api/_sizing/chart-ai.js), so a garment claim the page makes only
     near the table comes from Fynd's own reading of those words, still for the shopper
     to confirm — and a table nothing on the page says is the garment's stays not stated.
     A claim resting on text addressed to software is never carried: the server leaves
     that text out of its own reading (withoutAimed), so it can't come back this way. */
  function reviewFromInterpretation(result, product, base) {
    const out = interpreted(result, product);
    if (out.measures === 'not-stated' && base && base.measures === 'finished-garment' && base.nearbyAimed === false) Object.assign(out, { measures: 'finished-garment', nearbyMeasures: true, measuresConfirmed: false });
    return out;
  }
  function interpreted(result, product) {
    const columns = (result.columns || []).map((c) => ({
      index: c.col,
      header: c.header,
      dim: c.dim || null,
      method: c.method || null,
      said: null,
      ai: { status: c.status, basis: c.basis, reasons: c.reasons || [], evidence: c.evidence || {}, uncertain: Boolean(c.uncertain), suggestion: c.suggestion || null }
    }));
    const rows = (result.rows || []).map((r) => {
      const offered = product && product.sizes ? product.sizes.find((s) => s.size === r.size) : null;
      const cells = {};
      columns.forEach((c) => {
        const x = r.cells && r.cells[c.index];
        cells[c.index] = x ? { raw: clean(x.raw, 40), value: typeof x.value === 'number' ? x.value : null, problem: x.problem || null, corrected: false } : { raw: '', value: null, problem: 'empty', corrected: false };
      });
      return { size: clean(r.size, 20), cells, available: offered ? offered.available : null };
    });
    return {
      source: 'page-table',
      interpretedBy: 'ai',
      measures: result.measures,
      measuresConfirmed: result.measures === 'finished-garment',
      unit: result.unit && (result.unit.value === 'cm' || result.unit.value === 'in') ? result.unit.value : null,
      unitSaid: result.unit ? result.unit.status : null,
      columns,
      rows,
      /* every AI suggestion is checked by the shopper: an AI-assisted reading is never automatic */
      checks: columns.filter((c) => c.ai.status === 'proposed' || c.ai.suggestion).map((c) => `“${c.header}”`).concat(result.unit && result.unit.suggestion ? ['the unit'] : []),
      checked: false,
      notes: [],
      ai: {
        status: result.status,
        cached: Boolean(result.cached),
        unit: result.unit || null,
        aiSuggestsMeasures: result.aiSuggestsMeasures || null,
        unresolved: result.unresolved || [],
        ambiguities: result.ambiguities || [],
        ignoredText: result.ignoredText || null
      }
    };
  }

  /* what is still missing before the chart can be sent, in the shopper's words */
  function reviewProblems(review, type) {
    const out = [];
    if (!type) out.push('Choose what kind of garment this is.');
    if (review.interpretedBy === 'ai' && !review.checked) out.push('Check the reading Fynd’s AI suggested, then confirm it.');
    else if (review.checks && review.checks.length && !review.checked) out.push('Check what Fynd marked as uncertain against the chart, then confirm it.');
    if (review.ai && review.ai.unit && review.ai.unit.status === 'conflicting' && !review.unit) out.push('The page gives more than one unit: say which these measurements are in.');
    /* values marked in the cells themselves ("56 cm", "22 in") in two units, or against the chart's: never converted */
    const marks = new Set();
    review.columns.filter((c) => c.dim).forEach((c) => review.rows.forEach((r) => { const cell = r.cells[c.index]; const u = cell && !cell.corrected ? Reading.parseCell(cell.raw).unit : null; if (u) marks.add(u); }));
    if (marks.size > 1 || (marks.size === 1 && review.unit && !marks.has(review.unit))) out.push('Some values are marked in centimetres and others in inches. Fynd never converts them: correct them, or enter the chart by hand in one unit.');
    if (review.measures === 'body') out.push('This chart measures the body, not the garment: Fynd can’t compare it with your garment.');
    else if (subjectUnknown(review)) out.push(SUBJECT_UNKNOWN);
    else if (!review.measuresConfirmed) out.push('Confirm these are the garment’s own measurements (laid flat or around the garment), not body sizes.');
    if (!review.unit) out.push('Say whether the chart is in centimetres or inches.');
    const cols = review.columns.filter((c) => c.dim);
    /* the one measurement the family requires: a top's chest, a lower-body garment's waist */
    if (familyOf(type) === 'lower_body') {
      if (!cols.some((c) => c.dim === 'waistWidth')) out.push('Every comparison of pants, jeans, sweatpants or shorts needs the waist: say which column is the waist.');
    } else if (!cols.some((c) => c.dim === 'chestWidth')) out.push('Every comparison needs the chest: say which column is the chest width.');
    /* a column read for one family, under a kind of the other: chosen again for the kind it now is */
    if (type && familyOf(type) && cols.some((c) => !dimsFor(type).includes(c.dim))) out.push(`This chart was read for ${familyOf(type) === 'lower_body' ? 'a top' : 'pants or shorts'}: read the page again so its columns are read as ${Families.labelOf(type).toLowerCase()} measurements.`);
    cols.filter((c) => !c.method).forEach((c) => out.push(`Choose how the chart measures the ${LABELS[c.dim].toLowerCase()} — or “The chart doesn’t say”.`));
    const unreadable = review.rows.filter((r) => cols.some((c) => r.cells[c.index] && r.cells[c.index].problem && r.cells[c.index].problem !== 'empty'));
    const measured = review.rows.filter((r) => cols.some((c) => r.cells[c.index] && typeof r.cells[c.index].value === 'number'));
    if (measured.some((r) => !r.size)) out.push('Give every size with measurements its label (S, M, L…).');
    const labels = measured.map((r) => r.size.toLowerCase()).filter(Boolean);
    if (new Set(labels).size !== labels.length) out.push('Each size can be listed once only.');
    if (measured.length > 30) out.push('Fynd compares up to 30 sizes at once.');
    if (unreadable.length) out.push(`Some values aren’t single numbers (sizes ${unreadable.map((r) => r.size).join(', ')}): correct them or leave them out.`);
    if (!review.rows.some((r) => cols.some((c) => r.cells[c.index] && typeof r.cells[c.index].value === 'number'))) out.push('There are no measurements to compare yet.');
    return out;
  }

  /* an AI-assisted or uncertain reading is never automatic */
  /* automatic: read from the chart itself, complete, and nothing uncertain — the only reading that needs no check */
  const isAutomatic = (review) => Boolean(review) && review.source === 'page-table' && review.interpretedBy !== 'ai'
    && !(review.checks && review.checks.length) && review.measuresConfirmed && confirmable(review) && Boolean(review.unit)
    && review.columns.some((c) => c.dim) && review.columns.filter((c) => c.dim).every((c) => c.method);

  return { orderSizes, sizeStep, isAutomatic, isKnitwear, kindNamed, DIMS, LOWER_DIMS, dimsFor, familyOf, LABELS, TYPES, SUBJECT_UNKNOWN, subjectUnknown, confirmable, pageUrl, detectProduct, guessType, charts, dimOf, methodSaid, planColumns, parseValue, startReview, emptyReview, buildChart, reviewProblems, interpretationNeeds, aiRequest, reviewFromInterpretation, MAX_AI_CHARS };
});
