/* =========================================================
   Fynd — a sizing chart read by the browser extension

   The Fynd extension (extension/) reads the product page open in the
   shopper's own browser, when they ask it to. This module turns what it
   collected into one small, bounded, plainly structured payload, and
   back into the chart Find Fit and the extension's popup both draw
   (assets/size-chart.js):

     candidates(raw)   the size tables on the page, labelled and ranked,
                       and whether one of them is clearly the chart
     build(raw, i)     the payload for table i (or for none: then with
                       chartAbsent, why no chart goes with it). Optional
                       fields are added without a new version: validate
                       keeps only the fields it knows, so an older Find
                       Fit page drops a newer field and reads the rest
     validate(p)       a payload that came from anywhere, checked: every
                       string bounded, every link a plain web page, a
                       chart's rows as wide as its columns, at least one
                       number in each row. Anything else is refused, never
                       repaired
     encode / decode   base64url JSON, for Find Fit's address fragment
                       (#fynd-chart=…), which never reaches a server
     toChart(p)        the chart to draw: from the browser, its own words
                       for what it measures and its unit, and never
                       verified or comparable — reading is not checking
     importable(p)     a checked payload Find Fit may take as the item:
                       its product page an https address, never a shop's
                       home page — or why not
     productOnly(p)    a checked payload with no chart that Find Fit may
                       still take as the item, by its product page and the
                       name the page gives it (Send to Find Fit, when no
                       chart can go with it) — or why not. importable is
                       unchanged: a chart is still checked as a chart
     readyForFindFit(p) importable, and a garment chart Find Fit can set
                       out for the shopper to confirm (a unit, the chest,
                       a stated method for every measurement it names) —
                       the same rules as Find Fit's item card; the
                       extension offers "Compare in Find Fit" only then
     encodeGarment(type, garment, id) / decodeGarment(text)
                       a garment the shopper measured and saved in the
                       extension, for Find Fit's #fynd-garment=… fragment
                       (Use in Find Fit): { kind, v, id, type, garment:
                       { line, anchor } }, bounded and plainly shaped.
                       Only the shape is checked here: the garment itself
                       is held to the fit profile's own validator
                       (FitProfileSchema.normaliseGuide) where it is used

   Nothing here fetches, stores or runs anything. Used by Find Fit
   (index.html) and by the extension, which carries an identical copy in
   extension/vendor/ (scripts/sync-extension.js; test-extension fails if
   the two differ).
   ========================================================= */

(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./sizing-tables'), require('./chart-reading'));
  else root.FyndPayload = factory(root.FyndSizingTables, root.FyndChartReading);
})(typeof self !== 'undefined' ? self : this, function (Tables, Reading) {
  'use strict';

  const VERSION = 1;
  const KIND = 'fynd-extension-chart';
  const MAX_TEXT = 160;
  const MAX_URL = 2000;
  const MAX_SIZES = 30;
  const MAX_ENCODED = 24000;
  const MEASURES = ['body', 'finished-garment', 'not-stated'];
  const UNITS = ['in', 'cm', 'both', null];
  const WHERE = ['product-page', 'size-guide-dialog'];
  /* why a payload carries no chart (optional, only on a payload without one): no size table on the
     page; none, but the page links to or opens a size guide that wasn't read; or a size table the
     extension saw but doesn't send (a body chart, or one that doesn't itself say what it measures,
     its unit or how) */
  /* 'several-charts': the page has more than one chart Find Fit could take and the shopper chose none
     (extension/sidepanel.js): none is chosen for them */
  const CHART_ABSENT = ['none-on-page', 'guide-not-open', 'not-sendable', 'several-charts'];
  const TRACKING = /^(utm_[a-z]+|gclid|fbclid|msclkid|mc_[a-z]+|ref|ref_src|_ga|igshid|srsltid)$/i;
  const SIZE_WORDS = /\bsize|sizing|measurement|fit guide\b/i;
  /* one press of Send to Find Fit: an id the extension makes for each transfer, so Find Fit takes each
     transfer once (optional: a payload without one is checked as before) */
  const TRANSFER_ID = /^[A-Za-z0-9_-]{16,64}$/;

  /* plain text: no control characters, spaces folded, bounded */
  const clean = (v, max) => (typeof v === 'string' || typeof v === 'number'
    ? String(v).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max || MAX_TEXT)
    : '');
  const textOrNull = (v, max) => clean(v, max) || null;

  /* a plain public web page's address, without tracking or fragment */
  function pageUrl(raw) {
    if (typeof raw !== 'string' || raw.length > MAX_URL) return null;
    let u;
    try { u = new URL(raw); } catch (err) { return null; }
    if (!/^https?:$/.test(u.protocol) || u.username || u.password || !u.hostname.includes('.')) return null;
    [...u.searchParams.keys()].forEach((k) => { if (TRACKING.test(k)) u.searchParams.delete(k); });
    u.hash = '';
    return u.href;
  }
  /* the same, on a secure (https) address only: a product image, or the product page Find Fit opens */
  const httpsUrl = (raw) => { const u = pageUrl(raw); return u && /^https:/.test(u) ? u : null; };
  /* a page under a shop's home page: never the home page itself (no path, or only a market such as /us/en) */
  function productPage(raw) {
    const u = httpsUrl(raw);
    if (!u) return null;
    const parts = new URL(u).pathname.split('/').filter(Boolean);
    return parts.length && !parts.every((x) => /^[a-z]{2}(?:[_-][a-z]{2})?$/i.test(x)) ? u : null;
  }

  /* ---------- the tables on the page ---------- */

  /* Every size table the extension saw, labelled the way the server
     labels one, best first; and whether the best is clearly the chart
     (the only one, or the only one in view, or the only one in an open
     size guide). Otherwise the shopper chooses.

     Within one size guide — both tables in the open dialog, or in
     sibling tab panels — the garment's own measurements come first,
     even when the guide opened on its body-size tab: a shop's "Body
     size" tab is often the one in view, its "Product size" tab beside
     it. The garment table is then clearly the chart when no other
     garment table shares that guide. Nothing is promoted across guides,
     so a hidden garment table elsewhere never displaces the one open. */
  function candidates(raw) {
    const list = [];
    ((raw && raw.tables) || []).slice(0, 12).forEach((t, index) => {
      /* words addressed to software count for nothing: they never say what a table
         measures, its unit or a method — the same rule as a pasted chart's words
         (chart-paste.js) and the AI reading's (api/_sizing/chart-ai.js withoutAimed) */
      const aimed = (s) => Boolean(Reading && Reading.aimedAtSoftware(s));
      const chart = Tables.labelTable({ rows: t.rows, caption: aimed(t.caption) ? '' : clean(t.caption), before: aimed(t.before) ? '' : clean(t.before, 300) });
      if (!chart) return;
      /* the size guide's own unit switch (collect.js unitSwitch): the unit it
         has on is the values' unit; one switching CM and IN with nothing
         clearly on leaves the unit unknown, whatever nearby words say; and
         a switch at odds with the chart's own words is no unit at all */
      const sw = t.unitSwitch && typeof t.unitSwitch === 'object' ? t.unitSwitch : null;
      const selected = sw && (sw.selected === 'cm' || sw.selected === 'in') ? sw.selected : null;
      if (selected) {
        chart.unit = !chart.unit || chart.unit === selected ? selected : null;
        if (chart.unit) chart.unitFrom = 'selected-control';
      } else if (sw && Array.isArray(sw.offered) && sw.offered.length > 1) {
        chart.unit = null;
      }
      const words = `${t.caption || ''} ${t.before || ''}`;
      const score = (t.visible ? 4 : 0) + (t.inDialog ? 3 : 0) + (SIZE_WORDS.test(words) ? 2 : 0) + Math.min(chart.columns.length, 4) * 0.5;
      list.push({ index, chart, visible: Boolean(t.visible), inDialog: Boolean(t.inDialog), tab: clean(t.tab, 60) || null, heading: clean(t.heading || t.caption || t.before, 80) || null, score });
    });
    list.sort((a, b) => b.score - a.score || a.index - b.index);
    const garment = (c) => c.chart.measures === 'finished-garment';
    const sameGuide = (a, b) => (a.inDialog && b.inDialog) || Boolean(a.tab && b.tab);
    const top = list[0];
    const own = top && !garment(top) ? list.find((c) => garment(c) && sameGuide(c, top)) : null;
    if (own) list.splice(0, list.length, own, ...list.filter((c) => c !== own));
    const [first, second] = list;
    const onlyGarment = (c) => garment(c) && list.filter((x) => garment(x) && sameGuide(x, c)).length === 1;
    const confident = list.length === 1 || Boolean(first && second && (
      (first.visible && !second.visible) || (first.inDialog && !second.inDialog) ||
      (onlyGarment(first) && !garment(second) && sameGuide(first, second))));
    return { list, confident };
  }

  /* The payload for one candidate (its position in candidates().list),
     or for none: the page's product facts and its size-guide link. */
  function build(raw, pick) {
    const found = candidates(raw);
    const c = typeof pick === 'number' ? found.list[pick] : null;
    const r = raw || {};
    const url = pageUrl(r.canonical) || pageUrl(r.url);
    const guide = (r.guides || []).map((g) => ({ url: pageUrl(g && g.url), text: textOrNull(g && g.text, 80) })).find((g) => g.url) || null;
    return Object.assign({
      v: VERSION,
      kind: KIND,
      /* the moment it was read; shown as a date in the viewer's own time zone */
      readAt: new Date().toISOString(),
      page: { url, title: textOrNull(r.title) },
      product: Object.assign({ name: textOrNull(r.product && r.product.name), brand: textOrNull(r.product && r.product.brand, 60), code: textOrNull(r.product && r.product.code, 60) },
        /* only what the page itself names: its SKU, and its own https photo (og:image or its Product's image) */
        r.product && textOrNull(r.product.sku, 60) ? { sku: textOrNull(r.product.sku, 60) } : {},
        r.product && httpsUrl(r.product.imageUrl) ? { imageUrl: httpsUrl(r.product.imageUrl) } : {},
        /* the colour and category the page names: shown with the product, never sizing */
        r.product && textOrNull(r.product.color, 40) ? { color: textOrNull(r.product.color, 40) } : {},
        r.product && textOrNull(r.product.category, 60) ? { category: textOrNull(r.product.category, 60) } : {}),
      retailer: textOrNull(r.retailer, 60),
      fit: textOrNull(r.fit, 60),
      sizes: ((r.product && r.product.sizes) || []).map((s) => clean(s, 20)).filter(Boolean).slice(0, MAX_SIZES),
      guide,
      chart: c ? Object.assign({
        where: c.inDialog ? 'size-guide-dialog' : 'product-page',
        measures: c.chart.measures,
        unit: c.chart.unit,
        title: textOrNull(c.chart.title || c.heading),
        columns: c.chart.columns.slice(),
        rows: c.chart.rows.map((row) => ({ size: row.size, values: row.values.slice() }))
      }, c.chart.methods ? { methods: c.chart.methods.slice() } : {},
      /* the chart's own words apart from the text near it: its caption (labelTable's
         title), and whether its unit is the size guide's own CM / IN switch */
      textOrNull(c.chart.title) ? { caption: textOrNull(c.chart.title) } : {},
      c.chart.unitFrom === 'selected-control' ? { unitFrom: 'selected-control' } : {}) : null
    }, c ? {} : { chartAbsent: absentWhy(raw, found) });
  }
  /* why no chart goes with the product: a size table was seen (labelled, or shaped like one), else a
     size guide the page links to or opens, else nothing at all */
  function absentWhy(raw, found) {
    const r = raw || {};
    const shaped = (r.tables || []).slice(0, 12).some((t) => Boolean(t && Reading && Reading.gridShape && Reading.gridShape(t.grid || t.rows)));
    if (found.list.length || shaped) return 'not-sendable';
    if ((r.guides || []).length || (r.guideButtons || []).length) return 'guide-not-open';
    return 'none-on-page';
  }

  /* ---------- checking a payload from anywhere ---------- */

  function validate(p) {
    const fail = (why) => ({ error: why });
    if (!p || typeof p !== 'object' || Array.isArray(p)) return fail('not an object');
    if (p.v !== VERSION || p.kind !== KIND) return fail('not a Fynd extension chart');
    const url = pageUrl(p.page && p.page.url);
    if (!url) return fail('no product page address');
    if (p.readAt !== undefined && !/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z)?$/.test(String(p.readAt))) return fail('bad date');
    const str = (v, max) => (v === null || v === undefined ? null : typeof v === 'string' && v.length <= max * 2 ? textOrNull(v, max) : undefined);
    const out = {
      v: VERSION,
      kind: KIND,
      readAt: p.readAt || null,
      page: { url, title: str(p.page.title, MAX_TEXT) },
      product: { name: str((p.product || {}).name, MAX_TEXT), brand: str((p.product || {}).brand, 60), code: str((p.product || {}).code, 60) },
      retailer: str(p.retailer, 60),
      fit: str(p.fit, 60),
      sizes: [],
      guide: null,
      chart: null
    };
    if ([out.page.title, out.product.name, out.product.brand, out.product.code, out.retailer, out.fit].includes(undefined)) return fail('a text field is not text, or too long');
    if (p.id !== undefined && p.id !== null) {
      if (typeof p.id !== 'string' || !TRANSFER_ID.test(p.id)) return fail('bad transfer id');
      out.id = p.id;
    }
    /* optional: the product's SKU, and its photo — an https address only, never fetched here */
    const prod = p.product || {};
    if (prod.sku !== undefined && prod.sku !== null) {
      const sku = str(prod.sku, 60);
      if (sku === undefined) return fail('a text field is not text, or too long');
      if (sku) out.product.sku = sku;
    }
    if (prod.imageUrl !== undefined && prod.imageUrl !== null) {
      const img = httpsUrl(prod.imageUrl);
      if (!img) return fail('bad image address');
      out.product.imageUrl = img;
    }
    /* optional: the colour and category the page names — text only, shown, never sizing */
    for (const [key, max] of [['color', 40], ['category', 60]]) {
      if (prod[key] === undefined || prod[key] === null) continue;
      const said = str(prod[key], max);
      if (said === undefined) return fail('a text field is not text, or too long');
      if (said) out.product[key] = said;
    }
    /* optional: why no chart came — only on a payload without one */
    if (p.chartAbsent !== undefined && p.chartAbsent !== null) {
      if (!CHART_ABSENT.includes(p.chartAbsent) || p.chart) return fail('bad chart note');
      out.chartAbsent = p.chartAbsent;
    }
    if (p.sizes !== undefined) {
      if (!Array.isArray(p.sizes) || p.sizes.length > MAX_SIZES || p.sizes.some((s) => typeof s !== 'string' || !clean(s, 20) || s.length > 20)) return fail('bad sizes');
      out.sizes = p.sizes.map((s) => clean(s, 20));
    }
    if (p.guide) {
      const g = pageUrl(p.guide.url);
      if (!g) return fail('bad size-guide link');
      out.guide = { url: g, text: str(p.guide.text, 80) || null };
    }
    if (p.chart) {
      const c = p.chart;
      if (!WHERE.includes(c.where) || !MEASURES.includes(c.measures) || !UNITS.includes(c.unit === undefined ? null : c.unit)) return fail('bad chart labels');
      if (!Array.isArray(c.columns) || !c.columns.length || c.columns.length > Tables.MAX_COLUMNS) return fail('bad columns');
      if (!Array.isArray(c.rows) || c.rows.length < 2 || c.rows.length > Tables.MAX_ROWS) return fail('bad rows');
      const cell = (v) => typeof v === 'string' && v.length <= Tables.MAX_CELL;
      if (!c.columns.every((h) => cell(h) && clean(h))) return fail('bad column name');
      for (const row of c.rows) {
        if (!row || !cell(row.size) || !clean(row.size)) return fail('bad size label');
        if (!Array.isArray(row.values) || row.values.length !== c.columns.length || !row.values.every(cell)) return fail('a row is not as wide as the columns');
        if (!row.values.some((v) => /\d/.test(v))) return fail('a row has no measurement');
      }
      const title = str(c.title, MAX_TEXT);
      if (title === undefined) return fail('bad chart title');
      /* optional: the chart's own caption, and its unit as the guide's own switch has it */
      const caption = c.caption === undefined ? null : str(c.caption, MAX_TEXT);
      if (caption === undefined) return fail('bad chart caption');
      if (c.unitFrom !== undefined && c.unitFrom !== 'selected-control') return fail('bad unit source');
      if (c.unitFrom && c.unit !== 'cm' && c.unit !== 'in') return fail('bad unit source');
      /* how each column was measured, in the page's words: optional, one
         per column, only for a garment chart */
      if (c.methods !== undefined && (c.measures !== 'finished-garment' || !Array.isArray(c.methods) || c.methods.length !== c.columns.length
        || !c.methods.every((m) => m === null || (cell(m) && clean(m))))) return fail('bad methods');
      out.chart = {
        where: c.where, measures: c.measures, unit: c.unit === undefined ? null : c.unit, title,
        columns: c.columns.map((h) => clean(h, Tables.MAX_CELL)),
        rows: c.rows.map((row) => ({ size: clean(row.size, Tables.MAX_CELL), values: row.values.map((v) => clean(v, Tables.MAX_CELL)) }))
      };
      if (c.methods) out.chart.methods = c.methods.map((m) => (m === null ? null : clean(m, Tables.MAX_CELL)));
      if (caption) out.chart.caption = caption;
      if (c.unitFrom) out.chart.unitFrom = c.unitFrom;
    }
    return { payload: out };
  }

  /* ---------- carrying it in an address fragment ---------- */

  function toBase64Url(text) {
    const bytes = new TextEncoder().encode(text);
    let bin = '';
    bytes.forEach((b) => { bin += String.fromCharCode(b); });
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function fromBase64Url(text) {
    const bin = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
    return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(bin, (ch) => ch.charCodeAt(0)));
  }
  const encode = (payload) => toBase64Url(JSON.stringify(payload));
  function decode(text) {
    if (typeof text !== 'string' || !text || text.length > MAX_ENCODED || !/^[A-Za-z0-9_-]+$/.test(text)) return { error: 'not a Fynd chart link' };
    let parsed;
    try { parsed = JSON.parse(fromBase64Url(text)); } catch (err) { return { error: 'not a Fynd chart link' }; }
    return validate(parsed);
  }

  /* ---------- a measured garment, from the extension to Find Fit ---------- */

  const GARMENT_KIND = 'fynd-extension-garment';
  const GARMENT_TYPES = ['hoodies', 'sweatshirts', 'tshirts'];
  const MAX_GARMENT_ENCODED = 6000;
  const plainObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
  /* only its fit line and its anchor: no favourite answer, nothing else the extension keeps */
  function encodeGarment(type, garment, id) {
    const g = plainObject(garment) ? garment : {};
    return toBase64Url(JSON.stringify({ kind: GARMENT_KIND, v: VERSION, id, type, garment: { line: g.line || null, anchor: g.anchor } }));
  }
  /* { id, type, garment } in the shape it was sent, or { error }: never repaired */
  function decodeGarment(text) {
    const no = { error: 'not a Fynd garment link' };
    if (typeof text !== 'string' || !text || text.length > MAX_GARMENT_ENCODED || !/^[A-Za-z0-9_-]+$/.test(text)) return no;
    let p;
    try { p = JSON.parse(fromBase64Url(text)); } catch (err) { return no; }
    if (!plainObject(p) || p.kind !== GARMENT_KIND || p.v !== VERSION) return no;
    if (typeof p.id !== 'string' || !TRANSFER_ID.test(p.id) || !GARMENT_TYPES.includes(p.type)) return no;
    if (!plainObject(p.garment) || !plainObject(p.garment.anchor)) return no;
    const line = typeof p.garment.line === 'string' ? p.garment.line : null;
    return { id: p.id, type: p.type, garment: Object.assign(line ? { line } : {}, { anchor: p.garment.anchor }) };
  }

  /* ---------- the chart to draw ---------- */

  const listOf = (items) => {
    const xs = items.map((x) => x.toLowerCase());
    return xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`;
  };

  /* The brief note: what the chart is, in the page's own terms. */
  function notesFor(p) {
    const lines = ['Read by the Fynd extension from the page open in your browser. Not checked by Fynd.'];
    const c = p.chart;
    if (c) {
      if (c.where === 'size-guide-dialog') lines.push('Read from the retailer’s size guide open on the page — it may be a general chart, not one for this product only.');
      if (c.measures === 'body') lines.push('This is a body-size chart, not the physical dimensions of the garment.');
      else if (c.measures === 'finished-garment') lines.push(`Finished-garment measurements are available for ${listOf(c.columns)} only.`);
      else lines.push('The table’s measurement type could not be established from the page.');
      if (!c.unit) lines.push('The page doesn’t state the unit for these values — check the product page.');
    } else if (p.sizes.length) {
      lines.push(`The page lists sizes ${p.sizes[0]}${p.sizes.length > 1 ? `–${p.sizes[p.sizes.length - 1]}` : ''}, but no measurements were found on it.`);
    } else {
      lines.push('No sizing table was found on the page.');
    }
    return lines;
  }

  function toChart(p) {
    const c = p.chart;
    return {
      status: c ? 'ok' : p.sizes.length ? 'labels-only' : 'unavailable',
      reason: c || p.sizes.length ? undefined : (p.guide ? 'guide-not-open' : 'no-chart'),
      from: 'browser-extension',
      product: { brand: p.product.brand, name: p.product.name, code: p.product.code },
      details: { fit: p.fit, material: null },
      retailer: p.retailer,
      source: { title: p.page.title || p.page.url, url: p.page.url, kind: 'product-page', retrievedAt: p.readAt },
      scope: c && c.where === 'size-guide-dialog' ? 'browser-size-guide' : 'browser-page',
      market: null,
      line: null,
      charts: c ? [Object.assign({ measures: c.measures, origin: c.where === 'size-guide-dialog' ? 'browser-size-guide' : 'browser-page', verification: 'not-verified', title: c.title, unit: c.unit, source: { url: p.page.url, title: p.page.title }, columns: c.columns, rows: c.rows }, c.methods ? { methods: c.methods } : {})] : [],
      /* a table read without the garment's own measurements: said, and
         where else they may be (another tab of the same guide) */
      productSize: c && c.measures !== 'finished-garment' ? { status: 'not-in-browser', checkedAt: p.readAt } : undefined,
      sizes: p.sizes,
      otherSources: p.guide ? [{ url: p.guide.url, what: `The page’s size guide link${p.guide.text ? ` (“${p.guide.text}”)` : ''}` }] : [],
      verification: 'not-verified',
      comparable: false,
      note: notesFor(p)
    };
  }

  /* ---------- what Find Fit may take ---------- */

  /* A checked payload Find Fit may take as the item: { payload } or { error }.
     Its product page must be an https address that isn't a shop's home page,
     and it must carry a chart. What the chart measures is not decided here:
     Find Fit's item card sets a body chart or one that doesn't say apart, as
     for any lookup. */
  function importable(p) {
    if (!p || !p.page || !productPage(p.page.url)) return { error: 'not-a-product-page' };
    if (!p.chart) return { error: 'no-chart' };
    return { payload: p };
  }

  /* A checked payload Find Fit may take as the item with no chart: { payload } or { error }. The same
     product page as importable (https, never a shop's home page), and a name the page itself gives the
     product (its own name, else its title). It carries no chart, so nothing in it can be compared:
     Find Fit looks the link up as it would any link, and shows what the page said of the product. */
  function productOnly(p) {
    if (!p || !p.page || !productPage(p.page.url)) return { error: 'not-a-product-page' };
    if (p.chart) return { error: 'has-chart' };
    if (!(p.product && p.product.name) && !p.page.title) return { error: 'no-name' };
    return { payload: p };
  }

  /* What, in a garment chart, rests on text near the table rather than on the
     chart itself — its caption and its column headings, or for the unit the
     size guide's own CM / IN switch (the side panel's rule, extension/extract.js
     grounding). A caption written at software counts for nothing. Each as the
     shopper would read it; [] when the chart itself says all of it.
     { methods: false }: only what it measures and its unit — how each column is
     measured left for the shopper to say from the retailer's own guide (Find Fit's
     item card), never filled in here. */
  /* How each column is measured as the chart itself says (its headings, and its caption's "laid flat"
     for a width), never text near it: one entry per column, null where it says nothing */
  function ownMethods(c) {
    if (!Tables || !c || !Array.isArray(c.columns)) return [];
    const caption = c.caption && Reading && !Reading.aimedAtSoftware(c.caption) ? c.caption : '';
    return Tables.methodsOf(c.columns, caption) || c.columns.map(() => null);
  }
  function nearbyOnly(c, opts) {
    if (!Reading) return ['The chart can’t be checked here.'];
    const caption = c.caption && !Reading.aimedAtSoftware(c.caption) ? c.caption : '';
    const own = `${caption} ${c.columns.join(' ')}`;
    const out = [];
    if (Tables.kindOf(own, c.columns) !== 'finished-garment') out.push('The chart’s own caption and headings don’t say these are the garment’s measurements; only text near it does.');
    if (Tables.unitOf(own) !== c.unit && c.unitFrom !== 'selected-control') out.push('The chart itself doesn’t give its unit; only text near it does.');
    if (opts && opts.methods === false) return out;
    const methods = Tables.methodsOf(c.columns, caption) || [];
    c.columns.forEach((h, i) => {
      const dim = Reading.dimOf(h);
      if (dim && !Reading.methodSaid(dim, `${h} ${methods[i] || ''}`)) out.push(`The chart’s own heading doesn’t say how “${h}” is measured.`);
    });
    return out;
  }

  /* importable, and a garment chart Find Fit can set out for the shopper to
     confirm — the same rules as its item card (assets/find-fit-item.js
     fromAnswer): finished-garment, in cm or inches, the chest among the
     measurements its headings name, each named once, each with a method its
     own words state, and a number for at least one size — and every one of
     those said by the chart itself, never only by text near it (nearbyOnly). */
  function readyForFindFit(p) {
    if (!confirmableInFindFit(p)) return false;
    const c = p.chart;
    const cols = c.columns.map((h, i) => ({ i, dim: Reading.dimOf(h), words: `${h} ${(c.methods && c.methods[i]) || ''}` })).filter((x) => x.dim);
    if (!cols.every((x) => Reading.methodSaid(x.dim, x.words))) return false;
    return !nearbyOnly(c).length;
  }

  /* A garment chart Find Fit may set out for the shopper to finish, before any comparison: what
     readyForFindFit asks, except how each column is measured — the chart itself (its caption and
     headings, never only text near it) says these are the garment's own measurements and gives its
     unit, the chest is among them, each named once, with a number for at least one size. A column
     whose method the chart doesn't state stays not-stated: Find Fit's item card asks the shopper
     what the retailer's own guide says (no answer chosen for them, "The guide doesn't say" always
     there), and a column left unsaid is never compared. A body chart, or one that doesn't itself
     say what it measures, is never one: no answer makes it the garment's. */
  function confirmableInFindFit(p) {
    if (importable(p).error || !Reading) return false;
    const c = p.chart;
    if (c.measures !== 'finished-garment' || (c.unit !== 'cm' && c.unit !== 'in')) return false;
    const cols = c.columns.map((h, i) => ({ i, dim: Reading.dimOf(h) })).filter((x) => x.dim);
    if (!cols.some((x) => x.dim === 'chestWidth') || new Set(cols.map((x) => x.dim)).size !== cols.length) return false;
    if (nearbyOnly(c, { methods: false }).length) return false;
    return c.rows.some((r) => cols.some((x) => typeof Reading.parseCell(r.values[x.i]).value === 'number'));
  }

  return { VERSION, KIND, MAX_ENCODED, CHART_ABSENT, GARMENT_KIND, MAX_GARMENT_ENCODED, pageUrl, productPage, candidates, build, validate, encode, decode, encodeGarment, decodeGarment, toChart, notesFor, importable, productOnly, readyForFindFit, confirmableInFindFit, ownMethods, nearbyOnly };
});
