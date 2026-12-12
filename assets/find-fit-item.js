/* =========================================================
   Fynd — Find Fit: the item, from its link

   The shopper pastes the product's link; Fynd does the rest where it can
   (Account.sizing.chart: the server's own lookup, api/_sizing/chart.js),
   and asks only for what it can't establish:

     automatic   Fynd holds checked garment measurements for this exact
                 product: every size is compared at once, nothing to check
                 (Account.sizing.compare / compareWith — the record path)
     assisted    Fynd read the product's garment chart from the page itself
                 (the extension, or the server's own reading) — with every
                 column's measurement, method and unit known: shown as a
                 short summary for one confirmation ("these match the chart
                 on the product page"), every value one click away; then
                 every size in one request (Account.sizing.compareChart, the
                 extension's batch comparison), compared as the shopper's
                 confirmed numbers, never "verified"
     incomplete  a chart, but a method, the unit or the chest isn't known
                 from it: said so, with the extension and hand entry as the
                 ways on — nothing guessed
     body-only   only a body-size chart: never compared with a garment.
                 Where the chart publishes body-chest ranges, the shopper's
                 body chest (their fit profile's own, or typed here for this
                 visit only) is read against them (assets/body-chest-lookup.js):
                 the size whose published range holds it, every size when the
                 ranges overlap, none outside them — a body-chart indication,
                 never a garment comparison, never ready, never a source
     unavailable the page can't be read from Fynd's server (no record, and
                 the retailer isn't cleared for reading): the extension,
                 which reads it in the shopper's own browser, or hand entry

   A Fynd record no person has approved is never compared, nor offered for
   the shopper to confirm: its chart is shown on request (incomplete, held
   'not-reviewed'), and the server refuses it as a chart to compare.

   A shopper-imported chart is one the shopper brought: from the Fynd
   extension (#fynd-chart=…, ticked before it is compared) or pasted
   (Paste Size Chart, assets/chart-paste.js: compared at once as their own
   numbers, as hand entry is). Each is labelled "Shopper-imported chart",
   never a Fynd record, and goes through fromAnswer like any lookup. Every
   card that can't compare offers the paste as a way on.

   The kind of garment comes from Fynd's record or the product's own name;
   it is asked only when neither says, and either is shown with Change,
   so the shopper can correct it. Units come with the chart. Nothing
   is typed that Fynd already knows.

     FindFitItem.state()    'none' | 'loading' | one of the above | 'error'
     FindFitItem.ready()    true when the item can be compared now
     FindFitItem.source()   { mode: 'record', productId } | { mode: 'chart', chart }
     FindFitItem.type()     the kind of garment, once known
     FindFitItem.product()  { brand, name } as Fynd read them
     FindFitItem.automatic() true for the automatic path (no check needed)
     FindFitItem.hint(h)    what Fynd's list holds of a product about to be
                            looked up (photo, code, kind), for its card only

   The card shows the product (identityOf) and, when no chart can be
   compared, one status card (statusCard) with the lookup's own reason,
   Open product page and Enter measurements manually.
   Fires "fynd:item-change" (detail: { type, state, by }) whenever any of
   that changes, so the reference half can pick the matching garment and
   the controller (assets/find-fit-manual.js) can compare.
   ========================================================= */

(function (global) {
  'use strict';

  const doc = global.document;
  const box = doc && doc.getElementById('ffi-found');
  const linkInput = doc && doc.getElementById('ffi-link');
  const go = doc && doc.getElementById('ffi-link-go');
  const Candidate = global.FitCandidate;
  const Reading = global.FyndChartReading;
  if (!box || !linkInput || !go || !Candidate || !Reading || !global.SizeChart) return;
  const { el } = global.SizeChart;
  const $ = (id) => doc.getElementById(id);
  const manual = $('ff-manual');
  const metrics = global.FyndMetrics || { event: () => {}, manualInput: () => {} };

  const TYPE_WORDS = Candidate.TYPE_LABELS || { hoodies: 'Hoodie', sweatshirts: 'Sweatshirt', tshirts: 'T-shirt' };
  const TYPES = Object.keys(TYPE_WORDS);
  const METHOD_WORDS = Object.fromEntries(Object.entries(Candidate.METHODS).flatMap(([, list]) => list.map((m) => [m.id, m.label])));

  let state = 'none';
  let item = null;     /* { product, sizes, type, typeFrom, source, unit, summary, checked } */
  let ask = 0;
  /* the link being looked up, or last looked up for the item shown: the
     same link is never asked for twice (a paste fires both paste and
     input; a click of Check link may follow) */
  let askedUrl = null;
  /* the link box reopened over a found item (Edit) */
  let linkOpen = false;
  const linkBox = $('ffi-link-box');
  /* What a pick from Fynd's own list already says about a product (its photo,
     code and category, as the catalogue holds them): shown on the item's card
     only when the lookup is for that same link. Never what can be compared —
     that is the lookup's alone. */
  let hint = null;
  const webLink = (u) => (typeof u === 'string' && /^https:\/\/[^\s"'<>]+$/i.test(u) ? u : null);
  const words = (v, max) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max || 160) : null);
  function setHint(h) {
    hint = h && webLink(h.url) ? { url: h.url, recordId: typeof h.recordId === 'string' && /^[a-z0-9-]{1,120}$/.test(h.recordId) ? h.recordId : null, imageUrl: webLink(h.imageUrl), code: words(h.code, 40), category: words(h.category, 60), name: words(h.name), brand: words(h.brand, 80) } : null;
  }
  /* A link to a page under the shop's home page, or null: never the home page
     itself (no path, or only a market such as /us/en). A product page needn't
     carry its code (Nike's /t/<name>-<id> pages don't). Nothing is substituted
     when there is none. */
  function productPageOf(u) {
    const link = webLink(u);
    if (!link) return null;
    let parts;
    try { parts = new URL(link).pathname.split('/').filter(Boolean); } catch (e) { return null; }
    return parts.length && !parts.every((x) => /^[a-z]{2}(?:[_-][a-z]{2})?$/i.test(x)) ? link : null;
  }

  /* the kind of garment, only from the product's own name (as the extension reads it) */
  function guessType(name) {
    const n = String(name || '').toLowerCase();
    if (/\bhood(ie|y|ed)\b/.test(n)) return 'hoodies';
    if (/\bsweat ?shirt\b|\bcrew ?neck sweat/.test(n)) return 'sweatshirts';
    if (/\bt-?shirt\b|\btee\b/.test(n)) return 'tshirts';
    return null;
  }

  function changed(by) {
    try { doc.dispatchEvent(new global.CustomEvent('fynd:item-change', { detail: { type: item ? item.type : null, state, by: by || 'page' } })); } catch (err) { /* no events here */ }
  }
  /* Check link says when it is at work: busy, and said so, while the chart is looked up */
  const GO_TEXT = go.textContent;
  function syncGo() {
    const loading = state === 'loading';
    go.textContent = loading ? 'Checking…' : GO_TEXT;
    go.setAttribute('aria-busy', String(loading));
  }
  function set(next, by) {
    state = next;
    /* a chart from the extension that couldn't be used: said until another item is given */
    const failedImport = doc.getElementById('ffi-import-error');
    if (failedImport && next !== 'none') failedImport.remove();
    syncGo(); draw(); changed(by);
  }

  /* ---------- from the server's chart answer to what can be compared ---------- */
  /* the product as shown on its card: from the server's answer (empty when the
     lookup failed) and, for the same link, what Fynd's list said of it */
  function productOf(c, url) {
    /* the address the server read, cleaned (api/_sizing/chart.js checkUrl): the
       item's identity when Fynd holds no product id for it */
    const canonical = c.source && typeof c.source.url === 'string' && /^https?:/.test(c.source.url) ? c.source.url : url;
    const h = hint && hint.url === url ? hint : null;
    const product = {
      brand: (c.product && c.product.brand) || c.retailer || (h && h.brand) || null,
      /* the brand only as the product (or the list) named it: never the shop or host name */
      brandSaid: (c.product && c.product.brand) || (h && h.brand) || null,
      /* a pick from Fynd's list that the answer ties to the same record: the list's title (the record's own page title) */
      name: (h && h.recordId && h.recordId === c.productId && h.name) || (c.product && c.product.name) || (h && h.name) || null,
      url,
      canonical,
      /* the store page to open: never a shop's home page (productPageOf) */
      store: productPageOf(canonical) || productPageOf(url),
      /* what is shown of the product, each part only where the answer or Fynd's list gives it */
      retailer: words(c.retailer, 80),
      code: words(c.product && c.product.code, 40) || (h && h.code) || null,
      color: words(c.product && c.product.color, 40),
      /* the photo of the record the lookup matched (the server's, https only), else the list's for this link */
      imageUrl: webLink(c.imageUrl) || (h ? h.imageUrl : null),
      category: h ? h.category : null,
      /* where the item came from: a Fynd record (approved or not), Fynd's list, or a link */
      provenance: c.from === 'fynd-record' ? (c.verification === 'verified' ? 'approved-record' : 'record') : h ? 'list' : 'link',
      /* a record's chart, where the server's answer establishes it (api/_sizing/chart.js chartSourceOf):
         'product-page' | 'size-guide' | null — for its label only, never a check */
      chartSource: c.from === 'fynd-record' && ['product-page', 'size-guide'].includes(c.chartSource) ? c.chartSource : null,
      /* the record's own brand, as the server's answer names it: never the list's or the link's */
      recordBrand: c.from === 'fynd-record' && c.product && typeof c.product.brand === 'string' ? words(c.product.brand, 40) : null
    };
    return product;
  }
  function fromAnswer(c, url) {
    const product = productOf(c, url);
    const charts = Array.isArray(c.charts) ? c.charts : [];
    const garment = charts.find((x) => x.measures === 'finished-garment');
    const type = TYPES.includes(c.category) ? c.category : guessType(product.name);
    const base = { product, sizes: Array.isArray(c.sizes) ? c.sizes : [], type, typeFrom: TYPES.includes(c.category) ? 'record' : type ? 'name' : null, checked: false };
    if (c.status === 'unavailable' || !charts.length) return Object.assign(base, { state: 'unavailable', note: c.note || null, reason: typeof c.reason === 'string' ? c.reason : null });
    if (!garment && charts.some((x) => x.measures === 'not-stated')) return Object.assign(base, { state: 'incomplete', why: ['The page’s chart doesn’t say whether it measures the garment or the body.'] });
    /* body-only: the lookup's own answer is kept as it came, to show (SizeChart.render) — never
       read into garment measurements, never a source to compare (no `source`) */
    if (!garment) return Object.assign(base, { state: 'body-only', why: [], bodyChart: c, chartOpen: false });
    /* the record path: checked measurements for this exact product */
    if (c.from === 'fynd-record' && c.comparable && c.productId) {
      return Object.assign(base, { state: 'automatic', source: { mode: 'record', productId: c.productId }, unit: garment.unit, summary: summarise(garment), retrievedAt: garment.retrievedAt || null });
    }
    /* Fynd's own stored copy that no person has approved: shown on request, never compared —
       not even as numbers the shopper confirms (the server refuses that too: compareCandidate,
       reason record-not-reviewed). No `source`, so ready() is false */
    if (c.from === 'fynd-record') return Object.assign(base, { state: 'incomplete', held: 'not-reviewed', why: [], storedChart: c, chartOpen: false });
    /* a chart to compare as the shopper's confirmed numbers: every column read, or none */
    const unit = garment.unit === 'cm' || garment.unit === 'in' ? garment.unit : null;
    const columns = (garment.columns || []).map((header, i) => {
      const dim = Array.isArray(garment.dims) && Candidate.DIMS.includes(garment.dims[i]) ? garment.dims[i] : Reading.dimOf(header);
      const fromRecord = Array.isArray(garment.methodIds) ? garment.methodIds[i] : null;
      const method = dim ? (Candidate.METHODS[dim].some((m) => m.id === fromRecord) ? fromRecord : Reading.methodSaid(dim, `${header} ${(garment.methods && garment.methods[i]) || ''}`)) : null;
      return { i, header, dim, method };
    }).filter((x) => x.dim);
    const why = [];
    if (!unit) why.push('The chart doesn’t say whether it is in centimetres or inches.');
    columns.filter((x) => !x.method || x.method === 'not-stated').forEach((x) => why.push(`The chart doesn’t say how “${x.header}” is measured.`));
    if (!columns.some((x) => x.dim === 'chestWidth')) why.push('The chart has no chest measurement, which every comparison needs.');
    if (new Set(columns.map((x) => x.dim)).size !== columns.length) why.push('The chart names a measurement twice.');
    if (why.length) return Object.assign(base, { state: 'incomplete', why });
    /* a chart the shopper pasted is their own numbers (chart-paste.js): never a page's table */
    const origin = c.from === 'fynd-record' ? 'fynd-record' : c.from === 'shopper-paste' ? 'shopper' : 'page-table';
    const methods = Object.assign({ registry: Candidate.REGISTRY }, Object.fromEntries(columns.map((x) => [x.dim, x.method])));
    const sizes = (garment.rows || []).map((row) => {
      const measurements = {};
      const provenance = {};
      columns.forEach((x) => {
        const parsed = Reading.parseCell(row.values[x.i]);
        if (typeof parsed.value !== 'number') return;
        measurements[x.dim] = parsed.value;
        provenance[x.dim] = { source: origin, header: String(x.header).slice(0, 60), corrected: false };
      });
      return { size: String(row.size).slice(0, 20), measurements, provenance };
    }).filter((s) => Object.keys(s.measurements).length);
    if (!sizes.length) return Object.assign(base, { state: 'incomplete', why: ['No size in the chart has a measurement Fynd can read.'] });
    const chart = { measures: 'finished-garment', brand: product.brand, name: product.name, url: /^https?:/.test(url) ? url : null, unit, methods, sizes };
    return Object.assign(base, { state: 'assisted', origin, source: { mode: 'chart', chart }, unit, summary: summarise(garment, columns), retrievedAt: garment.retrievedAt || null });
  }
  /* what was found, in a line: the measurements and how each is taken */
  function summarise(garment, columns) {
    const cols = columns || (garment.dims || []).map((dim, i) => ({ i, dim, header: garment.columns[i], method: garment.methodIds ? garment.methodIds[i] : null, status: Array.isArray(garment.statuses) ? garment.statuses[i] : null }));
    return { columns: cols, rows: garment.rows || [], unit: garment.unit };
  }

  /* ---------- drawing ---------- */
  function chips(sizes) {
    const ul = el('ul', 'ffi-sizes');
    ul.setAttribute('aria-label', 'Sizes');
    sizes.slice(0, 30).forEach((s) => ul.append(el('li', null, s)));
    return ul;
  }
  /* ---------- a body-only item: its sizes as pills, each showing the brand's own body-size guide ----------
     Informational only. A pick redraws this card and nothing else: no
     "fynd:item-change", no source, never ready — nothing is compared, ranked
     or recommended. Each value is the guide's own text under its own heading,
     in the unit the chart gives; a cell the chart leaves empty is not shown. */
  const bodyTables = () => (item && item.bodyChart && Array.isArray(item.bodyChart.charts)
    ? item.bodyChart.charts.filter((c) => c && c.measures === 'body' && Array.isArray(c.columns) && Array.isArray(c.rows))
    : []);
  const filled = (v) => typeof v === 'string' && v.trim() !== '';
  /* the published body measurements for one size: [{ heading, text, unit }] */
  function bodyValues(size) {
    const out = [];
    bodyTables().forEach((t) => {
      const row = t.rows.find((r) => r && String(r.size) === size);
      if (!row || !Array.isArray(row.values)) return;
      t.columns.forEach((heading, i) => {
        const text = row.values[i];
        if (!filled(text)) return;
        out.push({ heading: String(heading), text: text.trim(), unit: t.unit === 'in' || t.unit === 'cm' ? t.unit : null, dim: Array.isArray(t.dims) && typeof t.dims[i] === 'string' ? t.dims[i] : null });
      });
    });
    return out;
  }
  function bodyPills(sizes) {
    const found = chestMatch();
    const single = found && found.result.kind === 'one' ? found.result.sizes[0] : null;
    const ul = el('ul', 'ffi-sizes ffi-body-sizes');
    ul.setAttribute('aria-label', 'Sizes in the body-size guide');
    sizes.slice(0, 30).forEach((s) => {
      const li = el('li');
      if (!bodyValues(String(s)).length) { li.textContent = s; ul.append(li); return; }
      const b = el('button', 'ffi-size-pill', s);
      b.type = 'button';
      b.dataset.size = s;
      const on = item.bodySize === s;
      b.setAttribute('aria-pressed', String(on));
      b.setAttribute('aria-controls', 'ffi-body-size');
      /* the one size whose published chest range holds the shopper's chest: marked, never pressed for them */
      if (single === String(s)) { b.classList.add('is-match'); b.dataset.match = 'true'; b.setAttribute('aria-describedby', 'ffi-body-match'); }
      b.addEventListener('click', () => {
        item.bodySize = item.bodySize === s ? null : s;
        item.bodySizeBy = 'shopper';
        draw();
        const again = box.querySelector(`.ffi-size-pill[data-size="${CSS.escape(String(s))}"]`);
        if (again) again.focus();
      });
      li.append(b);
      ul.append(li);
    });
    return ul;
  }
  /* The chosen size's published body values, read at a glance: "L · Chest: 41–44 in".
     Each value is the chart's own text under its own dimension, in the chart's unit:
     a body measurement, never a garment's, never a recommendation. */
  function bodySizePanel() {
    const panel = el('div', 'ffi-body-size');
    panel.id = 'ffi-body-size';
    panel.setAttribute('aria-live', 'polite');
    const size = item.bodySize;
    const values = size ? bodyValues(size) : [];
    if (!size || !values.length) {
      panel.append(el('p', 'ffi-body-size-prompt', 'Tap a size above to see its body measurements.'));
      return panel;
    }
    /* the size's published body-chest range, in plain words; anything else the chart lists for it after */
    const chest = chestRangeWords(size);
    const more = values.filter((v) => !isChestValue(v));
    if (chest && pointsOnly()) {
      /* single published values (no ranges): the size the shopper picked and the chart's own value for it, said as
         just that — a published body measurement, never a recommendation, never matched against the shopper's chest */
      const line = (cls, key, value) => {
        const p = el('p', `ffi-body-point ${cls}`);
        p.append(el('span', 'ffi-body-point-key', key), el('strong', 'ffi-body-point-value', value));
        return p;
      };
      panel.classList.add('ffi-body-size--point');
      panel.append(line('ffi-body-point-size', 'Selected chart size: ', String(size)), line('ffi-body-point-chest', 'Published body chest: ', chest));
      if (more.length) panel.append(el('p', 'ffi-body-size-more', `Also listed: ${more.map(bodyValueText).join(' · ')}`));
    } else if (chest) {
      const brand = item.product && item.product.brandSaid;
      panel.append(el('p', 'ffi-body-size-label', values.length > 1 ? 'Body measurements' : 'Body measurement'));
      panel.append(el('p', 'ffi-body-size-readout', `Size ${size} — ${brand ? `${brand}’s chart` : 'The chart'} lists this size for a body chest of ${chest}.`));
      if (more.length) panel.append(el('p', 'ffi-body-size-more', `Also listed: ${more.map(bodyValueText).join(' · ')}`));
    } else {
      panel.append(el('p', 'ffi-body-size-label', values.length > 1 ? 'Body measurements' : 'Body measurement'));
      panel.append(el('p', 'ffi-body-size-readout', [size].concat(values.map(bodyValueText)).join(' · ')));
    }
    if (values.some((v) => !v.unit)) panel.append(el('p', 'ffi-body-size-note', 'The chart doesn’t say which unit these are in.'));
    if (item.bodySizeBy === 'saved') {
      const brand = item.product && item.product.brandSaid;
      panel.append(el('p', 'ffi-body-size-note ffi-body-size-saved', `Pre-selected from your saved ${brand} size (not a fit recommendation).`));
    }
    return panel;
  }
  /* one value as "Chest: 41–44 in": the record's own body dimension where it names one,
     else the chart's heading as published (a bracketed unit dropped: the unit is said once, after) */
  const BODY_DIM_LABELS = { chest: 'Chest', waist: 'Waist', hips: 'Hips', hip: 'Hip' };
  const PLAIN = /^\d+(?:\.\d+)?(?:\s*[-–]\s*\d+(?:\.\d+)?)?$/;
  function bodyValueText(v) {
    const name = BODY_DIM_LABELS[v.dim] || v.heading.replace(/\s*\((?:cm|in|inch|inches)\)\s*$/i, '') || v.heading;
    const text = PLAIN.test(v.text) ? v.text.replace(/\s*[-–]\s*/, '–') : v.text;
    /* its unit added only where the cell doesn't already say it */
    const says = /\d\s*(?:cm|in|inch|inches|")\s*$/i.test(text);
    return `${name}: ${v.unit && !says ? `${text} ${v.unit}` : text}`;
  }
  const isChestValue = (v) => v.dim === 'chest' || (!v.dim && /\b(chest|bust)\b/i.test(v.heading));

  /* ---------- the body-chest lookup (assets/body-chest-lookup.js) ----------
     Read from the chart's own published ranges only. The shopper's chest is
     their fit profile's own body chest (measurements.chest, with its unit),
     or one typed here: kept in this page's memory for this visit, never
     saved, never written over the profile. Nothing here is a source, a
     candidate or a recommendation: the engine never sees it. */
  const Chest = global.FyndBodyChest || null;
  let typedChest = null;
  function chestTablesOf() {
    if (!Chest || !item || !item.bodyChart) return [];
    try { return Chest.chestTables(item.bodyChart.charts); } catch (err) { return []; }
  }
  function shopperChest() {
    if (!Chest) return null;
    if (typedChest) return { chest: typedChest, from: 'typed' };
    const R = global.FindFitReference;
    let p = null;
    try { p = R && typeof R.savedProfile === 'function' ? R.savedProfile() : null; } catch (err) { p = null; }
    const saved = Chest.savedChest(p);
    return saved ? { chest: saved, from: 'saved' } : null;
  }
  /* { tables, table, mine, result } — a result only for a chart with published ranges and a valid chest */
  function chestMatch() {
    if (state !== 'body-only') return null;
    const tables = chestTablesOf();
    const table = Chest ? Chest.lookupTable(tables) : null;
    const mine = table ? shopperChest() : null;
    const result = mine ? Chest.match(table, mine.chest) : null;
    return result ? { tables, table, mine, result } : null;
  }
  /* a size's published body-chest range: "41–44 in", with any other table's own "(104–112 cm)" — never converted */
  function chestRangeWords(size) {
    const parts = [];
    chestTablesOf().filter((t) => t.kind !== 'unusable').forEach((t) => {
      const r = t.rows.find((x) => x.size === String(size));
      const words = r ? `${r.text} ${t.unit}` : null;
      if (words && !parts.includes(words)) parts.push(words);
    });
    if (!parts.length) return null;
    return parts.length > 1 ? `${parts[0]} (${parts.slice(1).join(', ')})` : parts[0];
  }
  /* a chart whose body chest is one published value per size, not a range: nothing to match a chest against */
  const pointsOnly = () => {
    const tables = chestTablesOf();
    return Boolean(Chest) && !Chest.lookupTable(tables) && tables.some((t) => t.kind === 'points');
  };
  const listWords = (xs) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}` : xs[0]);
  /* the lookup itself, in the body-only card: the chest used (or the form for one), then what the chart lists for it */
  function chestLookup() {
    const tables = chestTablesOf();
    const table = Chest ? Chest.lookupTable(tables) : null;
    const brand = item.product && item.product.brandSaid;
    if (!table) {
      const points = tables.find((t) => t.kind === 'points');
      return points ? bodyRead(points) : null;
    }
    const wrap = el('div', 'ffi-body-lookup');
    wrap.id = 'ffi-body-lookup';
    const mine = shopperChest();
    if (!mine || item.chestEditing) wrap.append(chestForm(mine));
    else {
      const line = el('p', 'ffi-body-chest-line');
      line.append(el('span', 'ffi-body-chest-label', 'Your body chest: '), el('strong', 'ffi-body-chest-value', `${mine.chest.value} ${mine.chest.unit}`),
        doc.createTextNode(mine.from === 'saved' ? ' · from your fit profile ' : ' · entered here, not saved '));
      const change = el('button', 'link-btn ffi-body-chest-change', 'Change');
      change.type = 'button';
      change.id = 'ffi-body-chest-change';
      change.addEventListener('click', () => { item.chestEditing = true; draw(); const f = $('ffi-body-chest'); if (f) f.focus(); });
      line.append(change);
      const m = Chest.match(table, mine.chest);
      const who = brand ? `${brand}’s` : 'the chart’s';
      const shown = Chest.chestWords(mine.chest, table.unit);
      const range = (s) => chestRangeWords(s);
      let words;
      if (m.kind === 'one') words = `Your chest (${shown}) matches ${who} published ${m.sizes[0]} body-size range: ${range(m.sizes[0])}.`;
      else if (m.kind === 'several') words = `Your chest (${shown}) is within ${who} published ranges for ${listWords(m.sizes.map((s) => `${s} (${range(s)})`))}. The chart doesn’t point to one size.`;
      else {
        const first = table.rows.find((r) => r.min === m.lo);
        const last = table.rows.slice().reverse().find((r) => r.max === m.hi);
        words = m.between
          ? `Your chest (${shown}) falls between ${who} published body-size ranges, so none of its sizes lists it.`
          : `Your chest (${shown}) isn’t within any of ${who} published body-size ranges, which run from ${first.size} (${range(first.size)}) to ${last.size} (${range(last.size)}). Fynd doesn’t extend the chart.`;
      }
      /* the answer first, in one line: every size the chart lists for the chest (never one picked
         from several), or that it lists none — then the sentence saying why, then where it's from */
      const head = el('p', 'ffi-body-result');
      head.id = 'ffi-body-result';
      head.dataset.match = m.kind;
      if (m.kind === 'none') head.textContent = 'No size on this chart lists your chest';
      else head.append(el('span', 'ffi-body-result-label', 'Body-chart size indication: '), el('strong', null, m.sizes.join(' or ')));
      const res = el('p', 'ffi-body-match', words);
      res.id = 'ffi-body-match';
      res.dataset.match = m.kind;
      res.setAttribute('aria-live', 'polite');
      const garment = item.type ? TYPE_WORDS[item.type].toLowerCase() : 'garment';
      const source = `${brand ? `${brand}’s` : 'The retailer’s'} body-size chart${table.title ? ` (“${table.title}”)` : ''}`;
      wrap.append(head, res, el('p', 'ffi-body-match-note', `Body-chart size indication from ${source} — not a garment comparison, and not a promise of how this ${garment} will fit.`), line, bodyHow(table, mine, m, source));
    }
    return wrap;
  }
  /* What the indication was worked out from, folded: the chart, the shopper's chest as given,
     every published range (the matching ones marked) and what kind of answer it is. No garment
     measurement, difference or ease: there is none to show. */
  function bodyHow(table, mine, m, source) {
    const d = el('details', 'ffi-how');
    d.id = 'ffi-body-how';
    d.open = Boolean(item.bodyHowOpen);
    d.addEventListener('toggle', () => { item.bodyHowOpen = d.open; });
    d.append(el('summary', null, 'How Fynd calculated this'));
    d.append(el('p', 'ffi-how-line', `Chart: ${source}, body-chest column “${table.heading}”, in ${table.unit === 'in' ? 'inches' : 'centimetres'}.`));
    d.append(el('p', 'ffi-how-line', `Your body chest: ${Chest.chestWords(mine.chest, table.unit)} (${mine.from === 'saved' ? 'from your fit profile' : 'entered here'}).`));
    const ul = el('ul', 'ffi-how-ranges');
    ul.setAttribute('aria-label', 'Published body-chest ranges');
    table.rows.forEach((r) => {
      const hit = m.sizes.includes(r.size);
      const li = el('li', hit ? 'is-match' : null, `${r.size}: ${r.text} ${table.unit}${hit ? ' — includes your chest' : ''}`);
      li.dataset.size = r.size;
      ul.append(li);
    });
    d.append(ul);
    d.append(el('p', 'ffi-how-line', m.kind === 'one' ? 'Result: your chest is inside exactly one published range.'
      : m.kind === 'several' ? 'Result: your chest is inside more than one published range (they overlap or share a boundary), so every one is shown and none is picked.'
        : m.between ? 'Result: your chest falls in a gap between published ranges, so no size is indicated.'
          : 'Result: your chest is outside every published range, so no size is indicated. Fynd doesn’t extend the chart.'));
    d.append(el('p', 'ffi-how-line', 'This reads the retailer’s body chart only. It isn’t a garment comparison: no garment measurement or difference is worked out.'));
    return d;
  }
  /* A point-only chart, read for the shopper, folded: where it is from, what it measures, the whole
     published table, why there is no chest match, and that it isn't a garment comparison. Nothing is
     worked out, so it doesn't say "calculated". */
  function bodyRead(points) {
    const d = el('details', 'ffi-how ffi-body-read');
    d.id = 'ffi-body-read';
    d.open = Boolean(item.bodyReadOpen);
    d.addEventListener('toggle', () => { item.bodyReadOpen = d.open; });
    d.append(el('summary', null, 'How Fynd reads this chart'));
    const brand = item.product && item.product.brandSaid;
    const garment = item.type ? TYPE_WORDS[item.type].toLowerCase() : 'garment';
    const tables = bodyTables();
    let host = null;
    tables.some((t) => {
      try { host = t.source && t.source.url ? new URL(t.source.url).hostname.replace(/^www\./, '') : null; } catch (err) { host = null; }
      return Boolean(host);
    });
    d.append(el('p', 'ffi-how-line', `Source: ${brand ? `${brand}’s` : 'the retailer’s'} body-size chart${points.title ? ` (“${points.title}”)` : ''}${host ? `, from ${host}` : ''}.`));
    d.append(el('p', 'ffi-how-line', `These are measurements of the wearer’s body, not of the finished ${garment}.`));
    tables.forEach((t) => { const scroll = el('div', 'size-chart-scroll'); scroll.append(bodyTable(t)); d.append(scroll); });
    d.append(el('p', 'ffi-how-line', 'Each size lists a single body-chest value, not a range, so there is no published span for your chest to fall inside. Fynd doesn’t guess which size a chest between two listed values belongs to.'));
    d.append(el('p', 'ffi-how-line', 'This isn’t a garment comparison: no garment measurement is compared with your saved garment, and no size is recommended. For that, paste the garment’s own size chart.'));
    return d;
  }
  /* a body chart's whole table as published: every size, every column, the chart's own text and unit */
  function bodyTable(t) {
    const table = el('table', 'ffi-values ffi-read-table');
    const unit = t.unit === 'in' ? 'inches' : t.unit === 'cm' ? 'centimetres' : null;
    table.append(el('caption', null, `${t.title || 'Body measurements'}${unit ? `, in ${unit}` : ''}`));
    const head = el('tr');
    head.append(el('th', null, 'Size'), ...t.columns.map((c) => el('th', null, String(c))));
    head.querySelectorAll('th').forEach((th) => th.setAttribute('scope', 'col'));
    const thead = el('thead');
    thead.append(head);
    const tbody = el('tbody');
    t.rows.forEach((r) => {
      if (!r || r.size == null) return;
      const tr = el('tr');
      tr.dataset.size = String(r.size);
      const th = el('th', null, String(r.size));
      th.setAttribute('scope', 'row');
      tr.append(th, ...t.columns.map((c, i) => el('td', null, Array.isArray(r.values) && filled(r.values[i]) ? r.values[i].trim() : '—')));
      tbody.append(tr);
    });
    table.append(thead, tbody);
    return table;
  }
  function chestForm(mine) {
    const f = el('form', 'ffi-body-chest-form');
    f.noValidate = true;
    const label = el('label', 'profile-label', 'Your body chest');
    label.htmlFor = 'ffi-body-chest';
    const hint = el('p', 'ffr-hint ffi-body-chest-hint', 'Around the fullest part of your chest. Used on this page only — not saved to your fit profile.');
    hint.id = 'ffi-body-chest-hint';
    const row = el('div', 'ffi-body-chest-row');
    const input = el('input', 'profile-input ffi-body-chest-input');
    input.id = 'ffi-body-chest';
    input.type = 'text';
    input.inputMode = 'decimal';
    input.autocomplete = 'off';
    input.setAttribute('aria-describedby', 'ffi-body-chest-hint ffi-body-chest-error');
    if (mine) input.value = String(mine.chest.value);
    const unitLabel = el('label', 'sr-only', 'Unit');
    unitLabel.htmlFor = 'ffi-body-chest-unit';
    const unit = el('select', 'profile-input profile-select');
    unit.id = 'ffi-body-chest-unit';
    [['', 'Unit…'], ['in', 'Inches'], ['cm', 'Centimetres']].forEach(([v, t]) => { const o = el('option', null, t); o.value = v; if (mine && mine.chest.unit === v) o.selected = true; unit.append(o); });
    const wrapUnit = el('span', 'select-wrap');
    wrapUnit.append(unit);
    const go = el('button', 'btn btn-secondary ffi-body-chest-go', 'Show my size range');
    go.type = 'submit';
    row.append(input, unitLabel, wrapUnit, go);
    if (mine) {
      const cancel = el('button', 'link-btn ffi-body-chest-cancel', 'Cancel');
      cancel.type = 'button';
      cancel.addEventListener('click', () => { item.chestEditing = false; draw(); const c = $('ffi-body-chest-change'); if (c) c.focus(); });
      row.append(cancel);
    }
    const err = el('p', 'form-error ffi-body-chest-error');
    err.id = 'ffi-body-chest-error';
    err.setAttribute('role', 'alert');
    f.addEventListener('submit', (e) => {
      e.preventDefault();
      const got = Chest.validChest(input.value, unit.value);
      if (got.error) {
        err.textContent = got.error;
        err.classList.add('show');
        const bad = /inches or centimetres/.test(got.error) ? unit : input;
        bad.setAttribute('aria-invalid', 'true');
        bad.focus();
        return;
      }
      typedChest = got.chest;
      item.chestEditing = false;
      draw();
      const c = $('ffi-body-chest-change');
      if (c) c.focus();
    });
    f.append(label, hint, row, err);
    return f;
  }

  /* The shopper's saved size, picked for them only when their saved garment names a
     brand, it is this chart's brand, and that exact size has values in the chart.
     Information only: never a recommendation, never compared. */
  const sameBrand = (a, b) => typeof a === 'string' && typeof b === 'string' && a.trim() !== '' && a.trim().toLowerCase() === b.trim().toLowerCase();
  function savedSize() {
    const R = global.FindFitReference;
    let c = null;
    try { c = R && typeof R.choice === 'function' ? R.choice() : null; } catch (err) { c = null; }
    const a = c && c.garment && c.garment.anchor;
    if (!a || typeof a.size !== 'string' || !sameBrand(a.brand, item.product && item.product.brandSaid)) return null;
    const s = item.sizes.find((x) => String(x) === a.size);
    return s !== undefined && bodyValues(String(s)).length ? String(s) : null;
  }
  function preselect() {
    if (state !== 'body-only' || !item || item.bodySizeBy === 'shopper') return;
    const s = savedSize();
    item.bodySize = s;
    item.bodySizeBy = s ? 'saved' : null;
  }

  /* the shopper's own garment, named at the top of the item's card (FindFitReference.choice) */
  function referenceLine() {
    const R = global.FindFitReference;
    let c = null;
    try { c = R && typeof R.choice === 'function' ? R.choice() : null; } catch (err) { c = null; }
    if (!c || !c.garment) return null;
    const S = global.FitProfileSchema;
    const g = S && typeof S.garmentOf === 'function' ? S.garmentOf(c.type) : null;
    const a = c.garment.anchor || {};
    const p = el('p', 'ffi-ref');
    p.append(el('span', 'ffi-ref-label', `Your ${(g && g.one) || 'garment'}`));
    const detail = [a.brand, a.size ? `size ${a.size}` : null].filter(Boolean).join(' · ');
    if (detail) p.append(el('span', 'ffi-ref-detail', detail));
    return p;
  }
  function syncReference() {
    if (box.hidden || state === 'loading') return;
    /* a body-only item the shopper hasn't picked a size on: the saved size may now apply, or no longer */
    /* a body-only item: the saved size or the saved body chest may now apply, or no longer —
       redrawn unless the shopper is typing their chest into it */
    const typing = doc.activeElement && doc.activeElement.closest && doc.activeElement.closest('#ffi-body-lookup');
    if (state === 'body-only' && item && !typing) { draw(); return; }
    const now = box.querySelector('.ffi-ref');
    const next = referenceLine();
    if (now && next) now.replaceWith(next);
    else if (now) now.remove();
    else if (next) box.prepend(next);
    /* a garment just chosen (or let go): the next-step line goes, or comes back */
    const step = box.querySelector('.ffi-next');
    const want = found() ? nextStep() : null;
    if (step && want) step.replaceWith(want);
    else if (step) step.remove();
    else if (want) { const status = box.querySelector('.ffi-status'); if (status) status.after(want); }
  }
  /* An item found (a pasted or imported chart, a checked record) with no garment of the shopper's to
     compare it with yet: one line saying so, and a button to the garment step — the existing one
     (find-fit-reference.js: a saved garment, a search, or measurements entered). Nothing is compared,
     assumed or filled in here; Compare sizes still needs both, as the engine does. */
  function hasReference() {
    const R = global.FindFitReference;
    let c = null;
    try { c = R && typeof R.choice === 'function' ? R.choice() : null; } catch (err) { c = null; }
    return Boolean(c && c.garment);
  }
  function nextStep() {
    if (hasReference()) return null;
    const p = el('p', 'ffi-next');
    p.id = 'ffi-next';
    p.append(doc.createTextNode('Next, add a garment you already own to compare it with. '));
    const go = el('button', 'link-btn ffi-next-go', 'Add your garment');
    go.type = 'button';
    go.addEventListener('click', () => {
      const step = $('ff-step-reference');
      const f = $('ffr-search') || $('ffr-brand');
      if (step && typeof step.scrollIntoView === 'function') step.scrollIntoView({ block: 'start' });
      if (f) f.focus({ preventScroll: true });
    });
    p.append(go);
    return p;
  }
  doc.addEventListener('fynd:reference-change', syncReference);

  function valuesTable(summary) {
    const t = el('table', 'ffi-values');
    const cap = el('caption', null, `In ${summary.unit === 'in' ? 'inches' : 'centimetres'}, each measured as the chart says`);
    const head = el('tr');
    head.append(el('th', null, 'Size'), ...summary.columns.map((x) => {
      const th = el('th', null, Candidate.LABELS[x.dim] || x.header);
      if (x.method && METHOD_WORDS[x.method]) th.append(el('span', 'ffi-method', METHOD_WORDS[x.method]));
      return th;
    }));
    const thead = el('thead');
    thead.append(head);
    const tbody = el('tbody');
    summary.rows.forEach((r) => {
      const tr = el('tr');
      tr.append(el('th', null, r.size), ...summary.columns.map((x) => el('td', null, r.values[x.i] || '—')));
      tbody.append(tr);
    });
    t.append(cap, thead, tbody);
    return t;
  }
  function typeChooser() {
    const wrap = el('div', 'ffi-type');
    const label = el('label', 'profile-label', 'What kind of garment is it?');
    label.htmlFor = 'ffi-type';
    const s = el('select', 'profile-input profile-select');
    s.id = 'ffi-type';
    [['', 'Choose…']].concat(TYPES.map((t) => [t, TYPE_WORDS[t]])).forEach(([v, t]) => { const o = el('option', null, t); o.value = v; if (v === (item.type || '')) o.selected = true; s.append(o); });
    s.addEventListener('change', () => { item.type = s.value || null; item.typeFrom = s.value ? 'shopper' : null; metrics.manualInput('ffi-type'); draw(); changed('shopper'); });
    const w = el('span', 'select-wrap');
    w.append(s);
    wrap.append(label, w);
    return wrap;
  }
  /* The product itself: its photo (only one Fynd's list holds for it) or its
     kind of garment, its name, where it's sold, its code, where it came from
     and its store page. Nothing here is filled in when it isn't known. */
  const PROVENANCE = {
    'approved-record': 'Fynd record — approved',
    /* a record no person has checked yet: where it came from when the record establishes it
       (recordWords), else this — its meaning one click away (UNVERIFIED_HELP) */
    record: 'Stored measurements',
    list: 'From Fynd’s list — not verified',
    link: 'From the link you gave — not verified',
    /* a chart the shopper brought: read by the extension from the page open in their browser, or pasted */
    extension: 'Shopper-imported chart — not verified by Fynd',
    paste: 'Shopper-imported chart — pasted by you, not verified by Fynd'
  };
  const UNVERIFIED_HELP = 'Stored by Fynd, but not independently checked against the brand’s source. This does not mean the chart is approved for comparison.';
  /* a record's label: its source only as the server's answer establishes it (chartSourceOf), with
     the record's own brand — never from a brand name alone, never a product page called a size guide */
  function recordWords(p) {
    if (p.recordBrand && p.chartSource === 'product-page') return `From ${p.recordBrand}’s product page`;
    if (p.recordBrand && p.chartSource === 'size-guide') return `From ${p.recordBrand}’s body-size guide`;
    return PROVENANCE.record;
  }
  /* a short explanation behind a small info button: the page's own pattern
     (.ff-info, opened and closed by assets/find-fit-manual.js) */
  function info(id, label, text) {
    const b = el('button', 'ff-info', 'i');
    b.type = 'button';
    b.setAttribute('aria-expanded', 'false');
    b.setAttribute('aria-controls', id);
    b.setAttribute('aria-label', label);
    const p = el('p', 'ff-info-text', text);
    p.id = id;
    p.hidden = true;
    return [b, p];
  }
  /* a plain garment outline (a sweatshirt's), drawn inline: no image is fetched */
  const SVG = 'http://www.w3.org/2000/svg';
  function silhouette() {
    const svg = doc.createElementNS(SVG, 'svg');
    svg.setAttribute('viewBox', '0 0 48 48');
    svg.setAttribute('class', 'ffi-silhouette');
    svg.setAttribute('focusable', 'false');
    const path = doc.createElementNS(SVG, 'path');
    path.setAttribute('d', 'M17 6 L10 9 L3 20 L9 24 L12 20 L12 42 L36 42 L36 20 L39 24 L45 20 L38 9 L31 6 Q24 12 17 6 Z');
    svg.append(path);
    return svg;
  }
  function identityOf() {
    const p = item.product;
    const wrap = el('div', 'ffi-id');
    const media = el('div', 'ffi-media');
    /* no photo: a garment's outline, with its kind when known — the kind of the item this card
       was drawn for: a photo can fail after the shopper has moved on (item is null while the
       next link loads, or another item) */
    const kind = item.type;
    const fallback = () => {
      media.replaceChildren(silhouette());
      if (kind) media.append(el('span', 'ffi-media-type', TYPE_WORDS[kind]));
      media.classList.add('is-empty');
    };
    if (p.imageUrl) {
      const img = el('img');
      img.src = p.imageUrl;
      img.alt = '';
      img.decoding = 'async';
      img.referrerPolicy = 'no-referrer';
      img.addEventListener('error', fallback);
      media.append(img);
    } else fallback();
    media.setAttribute('aria-hidden', 'true');
    const text = el('div', 'ffi-id-text');
    /* the brand once: not over a name that already starts with it ("Nike Club") */
    if (p.brand && !(p.name && p.name.toLowerCase().startsWith(p.brand.toLowerCase()))) text.append(el('p', 'ffi-brand', p.brand));
    text.append(el('p', 'ffi-name', p.name || 'Product name not found'));
    const meta = [];
    if (p.retailer && (!p.brand || p.retailer.toLowerCase() !== p.brand.toLowerCase())) meta.push(`at ${p.retailer}`);
    const category = item.type ? TYPE_WORDS[item.type] : p.category;
    if (category) meta.push(category);
    if (p.code) meta.push(`Style ${p.code}`);
    if (p.color) meta.push(p.color);
    if (meta.length) text.append(el('p', 'ffi-meta', meta.join(' · ')));
    const prov = el('span', 'ffi-provenance', p.provenance === 'record' ? recordWords(p) : PROVENANCE[p.provenance] || PROVENANCE.link);
    prov.dataset.provenance = p.provenance || 'link';
    const line = el('p', 'ffi-id-line');
    line.append(prov);
    /* what "unverified" means, behind an info button: the status itself is unchanged */
    let help = null;
    if (p.provenance === 'record') {
      const [b, text] = info('ffi-unverified-help', 'About these stored measurements', UNVERIFIED_HELP);
      line.append(doc.createTextNode(' '), b);
      prov.setAttribute('aria-describedby', 'ffi-unverified-help');
      help = text;
    }
    const store = p.store;
    if (store) {
      const a = el('a', 'guide-link ffi-store', 'View on store');
      a.href = store;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      line.append(doc.createTextNode(' · '), a);
    }
    text.append(line);
    if (help) text.append(help);
    wrap.append(media, text);
    return wrap;
  }

  /* When the link doesn't give a chart to compare: one card, its reason the
     lookup's own, and the two ways on. */
  const NO_PAGE = ['invalid-url', 'blocked-address', 'redirected-away', 'bad-redirect', 'not-html'];
  /* the page was never asked for (api/_sizing/chart.js NOT_FETCHED) */
  const NOT_FETCHED = ['unreviewed', 'not-permitted', 'robots-disallowed', 'robots-unavailable'];
  function reasonOf() {
    if (state === 'error') return 'Fynd couldn’t look up this link just now. Try again in a moment.';
    if (state === 'body-only') {
      /* said once on the card, in plain words: what the chart is, what it can tell the shopper, and the way to a comparison */
      const brand = item.product && item.product.brandSaid;
      const garment = item.type ? TYPE_WORDS[item.type].toLowerCase() : 'garment';
      /* single published values: the one sentence the card needs; the rest is under "How Fynd reads this chart" */
      if (pointsOnly()) return `${brand || 'This retailer'} publishes individual body measurements, not chest ranges, so Fynd cannot match your chest to a size automatically.`;
      const ranges = Boolean(Chest && Chest.lookupTable(chestTablesOf()));
      return `${brand ? `${brand} publishes` : 'This chart gives'} body-size ${ranges ? 'ranges' : 'measurements'}, not exact ${garment} measurements.${ranges ? ' Enter your body-chest measurement to see which size range its chart lists.' : ''} For a garment comparison, paste a chart with actual garment measurements.`;
    }
    if (state === 'incomplete' && item.held) {
      const brand = item.product && item.product.recordBrand;
      return `Fynd stores ${brand ? `${brand}’s` : 'the'} garment measurements for this product, but they haven’t been reviewed against the brand’s source yet, so Fynd doesn’t compare them.`;
    }
    if (state === 'incomplete' && item.importedFrom === 'paste') return 'Fynd read the chart you pasted, but can’t compare it reliably:';
    if (state === 'incomplete') return 'Fynd found a chart for this product, but can’t read it reliably enough to compare:';
    /* the server's note leads with its reason (api/_sizing/chart.js REASONS) */
    const first = Array.isArray(item.note) ? item.note.find((t) => typeof t === 'string') : typeof item.note === 'string' ? item.note : null;
    return first || 'Fynd couldn’t get a size chart for this product from its server.';
  }
  function statusCard() {
    const card = el('section', 'ffi-card');
    card.setAttribute('aria-labelledby', 'ffi-card-title');
    card.dataset.reason = state === 'unavailable' ? item.reason || 'unavailable' : state === 'error' ? 'lookup-failed' : item.held || state;
    /* not captured (unreadable from the server, or the lookup failed) is said apart from captured but not comparable */
    /* the brand only as the product named it; a shop or host name is never shown as one */
    const brand = item.product && item.product.brandSaid;
    /* never fetched (api/_sizing/chart.js NOT_FETCHED): said plainly, without the server's policy words */
    const notFetched = state === 'unavailable' && NOT_FETCHED.includes(item.reason);
    const page = !NO_PAGE.includes(item.reason) ? item.product.store : null;
    const title = el('h3', 'ffi-card-title', state === 'body-only' ? (brand ? `${brand} body-size chart` : 'Body-size chart')
      : state === 'incomplete' && item.held ? 'Garment measurements stored · not yet reviewed'
        : state === 'incomplete' ? 'Size chart found, but it can’t be read reliably'
        : notFetched ? 'We don’t have this product’s size chart yet'
          : 'Size chart not yet captured');
    title.id = 'ffi-card-title';
    const reason = el('p', 'ffi-status ffi-card-reason', notFetched
      ? (page ? 'Open the product page and tap the Fynd icon in your browser toolbar to try reading its size chart.' : 'Enter the garment’s measurements manually to compare it.')
      : reasonOf());
    reason.dataset.state = state;
    card.append(title, reason);
    if (state === 'incomplete' && !item.held) {
      const ul = el('ul', 'ffi-why');
      (item.why || []).forEach((t) => ul.append(el('li', null, t)));
      card.append(ul);
    }
    /* the existing hand entry, opened from here */
    const byHandButton = (cls, words) => {
      const b = el('button', `${cls} ffi-by-hand`, words);
      b.type = 'button';
      b.addEventListener('click', () => openManual(true));
      return b;
    };
    /* the Paste Size Chart fallback, opened from here: a chart the shopper copies is compared as their own numbers */
    const pasteLine = (lead, words, cls) => {
      const p = el('p', cls || 'ffi-card-alt ffi-card-paste');
      if (lead) p.append(doc.createTextNode(lead));
      const b = el('button', 'link-btn ffi-paste-chart', words);
      b.type = 'button';
      b.addEventListener('click', () => openChartPaste(true));
      p.append(b);
      return p;
    };
    /* the same paste box, opened from a button: the card's primary way on */
    const pasteButton = (words) => {
      const b = el('button', 'btn btn-primary ffi-paste-chart', words);
      b.type = 'button';
      b.setAttribute('aria-controls', 'ffi-chart-paste');
      b.addEventListener('click', () => openChartPaste(true));
      return b;
    };
    /* one quiet line: the hand entry as a link-like button (hidden, with its line, once the hand entry is open) */
    const quiet = (lead, words) => {
      const p = el('p', 'ffi-card-alt');
      if (lead) p.append(doc.createTextNode(lead));
      p.append(byHandButton('link-btn', words));
      p.hidden = Boolean(manual && manual.open);
      return p;
    };
    /* stored, not reviewed: Fynd already holds the garment chart, so the card's one primary action is
       to see it (as the lookup gave it, marked "Pending review" by the renderer), never to go and read
       a chart Fynd already has. Then one way on, the shopper's own copy of the retailer's chart pasted
       (the paste box opens empty: nothing of the stored chart is ever put in it), and hand entry. The
       product page is the identity's "View on store", the extension the line under the search: not
       repeated here. Nothing here compares: no `source`, so ready() stays false */
    if (state === 'incomplete' && item.held) {
      /* one primary action: the shopper's own copy of the retailer's live chart, pasted (the existing
         paste box, opened empty — nothing of the stored chart is ever put in it); then, secondary, the
         stored chart to read (read-only, marked "Pending review") and hand entry */
      const actions = el('div', 'ffi-card-actions ffi-stored-actions');
      actions.append(pasteButton('Paste the retailer’s size chart'));
      if (item.storedChart) {
        const [toggle, region] = chartViewer(item.storedChart, 'ffi-stored-chart', 'Saved garment measurements, not yet reviewed', ['View saved measurements', 'Hide saved measurements']);
        actions.append(toggle);
        card.append(region);
      }
      const byHand = byHandButton('btn btn-secondary', 'Enter measurements manually');
      byHand.hidden = Boolean(manual && manual.open);
      actions.append(byHand);
      card.append(actions);
      return card;
    }
    /* a body chart Fynd holds: its sizes are above; the chart (when open), then one footer row:
       the chart's toggle and the shopper's own flat measurements, side by side */
    if (state === 'body-only') {
      const lookup = chestLookup();
      if (lookup) card.append(lookup);
      /* one footer row, last: the garment's own chart pasted (the way to a comparison) first and primary,
         then the full body table and hand entry */
      const actions = el('div', 'ffi-card-actions ffi-body-actions');
      actions.append(pasteButton('Paste garment size chart'));
      let region = null;
      if (item.bodyChart) {
        const [toggle, chartRegion] = chartViewer(item.bodyChart, 'ffi-body-chart', 'Body measurements', ['View full size table', 'Hide full size table']);
        region = chartRegion;
        actions.append(toggle);
      }
      const byHand = byHandButton('btn btn-secondary', 'Enter measurements manually');
      byHand.hidden = Boolean(manual && manual.open);
      actions.append(byHand);
      if (region) card.append(region);
      card.append(actions);
      return card;
    }
    if (page) {
      /* the product's own page, named by its own address (never a shop's home page: productPageOf) */
      const site = new URL(page).hostname.replace(/^www\./, '');
      const siteName = site.charAt(0).toUpperCase() + site.slice(1);
      const actions = el('div', 'ffi-card-actions');
      const open = el('a', 'btn btn-primary ffi-open', `Open on ${siteName} ↗`);
      open.href = page;
      open.target = '_blank';
      open.rel = 'noopener noreferrer';
      open.setAttribute('aria-label', `Open on ${siteName} (opens in a new tab)`);
      actions.append(open);
      card.append(actions);
      if (!notFetched) card.append(el('p', 'ffi-card-hint', 'Then tap the Fynd icon in your browser toolbar on that page to try reading its size chart.'));
      card.append(pasteLine(null, 'Or copy its size chart and paste it here'));
      card.append(quiet(null, 'Or enter the garment measurements manually'));
      return card;
    }
    const actions = el('div', 'ffi-card-actions');
    const byHand = byHandButton('btn btn-primary', 'Enter measurements manually');
    byHand.hidden = Boolean(manual && manual.open);
    actions.append(byHand);
    card.append(actions);
    card.append(pasteLine(null, 'Or paste a size chart'));
    return card;
  }

  /* A body-only item's chart, shown on request: the lookup's own answer drawn by the size
     chart's renderer (each table named "Body measurements", in its own units, its rows as
     published). Open or closed stays with the item, so a redraw keeps it. Nothing is fetched. */
  /* the same viewer shows a stored record's garment chart that isn't reviewed (id ffi-stored-chart):
     drawn the same way, its "Pending review" mark the renderer's own (assets/size-chart.js) */
  function chartViewer(chart, id, label, words, weight) {
    const open = Boolean(item.chartOpen);
    const toggle = el('button', `btn ${weight || 'btn-secondary'} ${id}-toggle`, open ? words[1] : words[0]);
    toggle.type = 'button';
    toggle.id = `${id}-toggle`;
    toggle.setAttribute('aria-expanded', String(open));
    toggle.setAttribute('aria-controls', id);
    const region = el('div', id);
    region.id = id;
    region.setAttribute('role', 'region');
    region.setAttribute('aria-label', label);
    region.hidden = !open;
    /* the card's one sentence already says why it can't be compared; the chart names itself as body measurements */
    if (open) region.append(...global.SizeChart.render(chart, item.product.url, { linked: true }));
    toggle.addEventListener('click', () => {
      item.chartOpen = !item.chartOpen;
      draw();
      const again = $(`${id}-toggle`);
      if (again) again.focus();
    });
    return [toggle, region];
  }

  /* found: the item compares from what was found, so the link box folds away */
  const found = () => state === 'automatic' || state === 'assisted';
  /* the hand-entry fallback is offered only once the link has actually
     failed to give the item — or while the shopper is already using it */
  const FAILED = ['error', 'unavailable', 'body-only', 'incomplete'];
  /* the existing hand entry, opened (and its first field focused when asked) */
  function openManual(focus) {
    if (!manual) return;
    manual.hidden = false;
    manual.open = true;
    syncChrome();
    const f = $('ffc-size');
    if (focus && f) f.focus();
  }
  function syncChrome() {
    if (linkBox) linkBox.hidden = found() && !linkOpen;
    /* the hand entry is opened from the status card's one button; its own toggle shows only once open */
    if (manual) manual.hidden = !manual.open;
    const byHand = box.querySelector('.ffi-by-hand');
    if (byHand) (byHand.closest('.ffi-card-alt') || byHand).hidden = Boolean(manual && manual.open);
  }

  function draw() {
    syncChrome();
    if (state === 'none') { box.hidden = true; box.replaceChildren(); return; }
    box.hidden = false;
    box.dataset.state = state;
    if (state === 'loading') {
      const p = el('p', 'ffi-status ffi-loading', 'Looking up the product…');
      p.setAttribute('role', 'status');
      box.replaceChildren(p);
      return;
    }
    const card = [];
    const head = el('div', 'ffi-head');
    /* found: a compact confirmation — checkmark, the name Fynd read, Edit */
    if (found()) {
      const tick = el('span', 'ffi-tick', '✓');
      tick.setAttribute('aria-hidden', 'true');
      head.append(tick);
      head.dataset.found = 'true';
    }
    head.append(identityOf());
    if (!linkOpen) {
      const edit = el('button', 'link-btn ffi-edit', 'Edit');
      edit.type = 'button';
      edit.id = 'ffi-edit';
      edit.setAttribute('aria-label', 'Change the item you’re considering');
      edit.addEventListener('click', () => {
        linkOpen = true;
        draw();
        /* back to whichever way the item was given: the link box if open, else the search */
        const paste = $('ffi-paste');
        const chartText = $('ffi-chart-text');
        const field = item && item.importedFrom === 'paste' && chartText ? (openChartPaste(false), chartText)
          : paste && paste.hidden && $('ffq-input') ? $('ffq-input') : linkInput;
        field.focus();
        field.select();
      });
      head.append(edit);
    }
    card.push(referenceLine(), head);
    if (state === 'body-only' && item.sizes.length && bodyTables().length) { preselect(); card.push(bodyPills(item.sizes), bodySizePanel()); }
    else if (item.sizes.length) card.push(chips(item.sizes));
    if (found()) {
      const status = el('p', 'ffi-status');
      if (state === 'automatic') {
        status.textContent = 'Fynd holds this product’s checked garment measurements for every size. Nothing to enter: it compares every size with your garment.';
      } else {
        status.textContent = item.importedFrom === 'paste'
            ? 'You pasted this chart, so Fynd compares it as your own numbers, each measured as the chart’s headings say. Fynd hasn’t checked it against the product page.'
          : item.importedFrom === 'extension'
            ? 'Fynd cannot confirm that these measurements came from the product page. Confirm they match the published size chart before comparing.'
            : 'Fynd read the garment measurements for every size from the product page. Check them against the chart there, then compare.';
      }
      status.dataset.state = state;
      card.push(status, nextStep());
    } else card.push(statusCard());
    if ((state === 'automatic' || state === 'assisted') && item.summary) {
      const d = el('details', 'ffi-details');
      d.id = 'ffi-details';
      if (state === 'assisted' && item.detailsOpen) d.open = true;
      d.addEventListener('toggle', () => { item.detailsOpen = d.open; });
      /* folded: the confirmation stays compact; the figures are one click away */
      const words = item.summary.columns.map((x) => (Candidate.LABELS[x.dim] || x.header).toLowerCase()).join(', ');
      const sum = el('summary', null, 'View measurements');
      sum.setAttribute('aria-label', `View measurements: ${words}, in ${item.summary.unit === 'in' ? 'inches' : 'centimetres'}`);
      d.append(sum, valuesTable(item.summary));
      card.push(d);
    }
    if ((state === 'automatic' || state === 'assisted') && (!item.type || item.typeFrom === 'shopper' || item.typeOpen)) card.push(typeChooser());
    else if (item.type && (state === 'automatic' || state === 'assisted')) {
      const kind = el('p', 'ffr-hint ffi-kind', `Kind: ${TYPE_WORDS[item.type].toLowerCase()} — ${item.typeFrom === 'name' ? 'from its name' : 'from Fynd’s record'}. `);
      const change = el('button', 'link-btn ffi-kind-change', 'Change');
      change.type = 'button';
      change.addEventListener('click', () => { item.typeOpen = true; draw(); const s = $('ffi-type'); if (s) s.focus(); });
      kind.append(change);
      card.push(kind);
    }
    /* the tick is for a chart read from a page; one the shopper pasted is already theirs, as hand entry is */
    if (state === 'assisted' && item.importedFrom !== 'paste') {
      const label = el('label', 'fp-check ffi-confirm');
      const cb = el('input');
      cb.type = 'checkbox';
      cb.id = 'ffi-confirm';
      cb.checked = item.checked;
      cb.addEventListener('change', () => { item.checked = cb.checked; metrics.manualInput('ffi-confirm'); changed('shopper'); });
      label.append(cb, doc.createTextNode(' These match the size chart on the product page'));
      card.push(label);
    }
    box.replaceChildren(...card.filter(Boolean));
  }

  /* a reset retires any lookup still on its way: its answer is for another link */
  function reset(by) { ask += 1; askedUrl = null; item = null; set('none', by); }

  /* ---------- the lookup ---------- */
  const URLISH = /^https?:\/\/[^\s]+\.[^\s]+/i;
  /* explicit: Check link or Enter, which say when the address isn't one, and
     may ask again for a link whose lookup failed. A link pasted or typed is
     looked up by itself, once, and nothing is said about a half-typed one */
  async function lookUp(explicit) {
    global.clearTimeout(typingTimer);
    /* always the box's value now, never one captured when the lookup was scheduled */
    const url = linkInput.value.trim();
    const err = $('ffi-link-error');
    if (!URLISH.test(url)) {
      if (explicit !== true) return;
      err.textContent = 'Paste the product page’s full address, starting https://';
      err.classList.add('show');
      linkInput.setAttribute('aria-invalid', 'true');
      linkInput.focus();
      return;
    }
    /* this link is being looked up, or is the item shown: not asked again —
       unless its lookup failed and the shopper asks once more */
    if (url === askedUrl && (state === 'loading' || !(explicit === true && FAILED.includes(state)))) {
      /* the same found item, its link left as it was: folded back to it */
      if (linkOpen && found()) { linkOpen = false; draw(); }
      return;
    }
    err.textContent = '';
    err.classList.remove('show');
    linkInput.removeAttribute('aria-invalid');
    metrics.event('candidate_started');
    const mine = ++ask;
    askedUrl = url;
    item = null;
    set('loading', 'shopper');
    const sizing = global.Account && global.Account.sizing;
    let got = null;
    /* a pick from Fynd's own list names its record; the server uses it only for that record's own link */
    const picked = hint && hint.url === url ? hint.recordId : null;
    try { got = sizing ? await sizing.chart(url, picked) : null; } catch (e) { got = null; }
    /* a newer link, or a reset, since: this answer is for something no longer asked */
    if (mine !== ask || linkInput.value.trim() !== url) return;
    const c = got && got.ok && got.data && got.data.chart;
    if (!c || typeof c !== 'object') {
      /* the lookup itself failed: the card shows only what the link and Fynd's list say */
      const product = productOf({}, url);
      const type = guessType(product.name);
      item = { state: 'error', product, sizes: [], type, typeFrom: type ? 'name' : null, checked: false };
      set('error', 'shopper'); metrics.event('extraction_unavailable'); return; }
    item = fromAnswer(c, url);
    metrics.event({ automatic: 'extraction_automatic', assisted: 'extraction_assisted', 'body-only': 'extraction_body_only' }[item.state] || 'extraction_unavailable');
    if (item.state === 'automatic' || item.state === 'assisted') { metrics.event('candidate_ready_link'); linkOpen = false; }
    set(item.state, 'shopper');
  }
  let typingTimer = null;
  go.addEventListener('click', () => lookUp(true));
  linkInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); lookUp(true); } });
  linkInput.addEventListener('input', () => {
    metrics.manualInput('ffi-link');
    /* a link typed or pasted by hand (takeLink too) names no record: only a pick from Fynd's list does (choose sets the box without this event) */
    if (hint) hint.recordId = null;
    const url = linkInput.value.trim();
    /* a different link from the one asked for: what was found, or is being found, no longer stands */
    if (state !== 'none' && url !== askedUrl) reset('shopper');
    const err = $('ffi-link-error');
    if (err.textContent) { err.textContent = ''; err.classList.remove('show'); linkInput.removeAttribute('aria-invalid'); }
    /* typed: looked up once the typing pauses on a whole address */
    global.clearTimeout(typingTimer);
    if (URLISH.test(url)) typingTimer = global.setTimeout(() => lookUp(false), 600);
  });
  /* pasted: looked up at once, from the value the paste left (the input event comes first) */
  linkInput.addEventListener('paste', () => global.setTimeout(() => lookUp(false), 0));
  /* Escape while editing a found item: back to it, unchanged */
  linkInput.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && linkOpen && found() && linkInput.value.trim() === askedUrl) { linkOpen = false; draw(); const b = $('ffi-edit'); if (b) b.focus(); }
  });

  /* ---------- a product link pasted anywhere on the page ----------
     A paste outside every editable field that is one http(s) address is
     the item's link: put in the link box and looked up through the same
     path as typing it (the input event, then lookUp) — so the same link is
     never looked up twice. A paste into any input, textarea, select or
     contenteditable is left alone: the garment search keeps its own text,
     and the link box handles its own paste. Removed when the page goes
     away, or when this script is set up again. */
  if (global.FindFitItem && typeof global.FindFitItem.destroy === 'function') global.FindFitItem.destroy();
  const pageWatch = typeof global.AbortController === 'function' ? new global.AbortController() : null;
  const listen = (target, type, fn) => target.addEventListener(type, fn, pageWatch ? { signal: pageWatch.signal } : false);
  const EDITABLE = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])';
  const ONE_URL = /^https?:\/\/[^\s]+\.[^\s]+$/i;
  const inEditable = (n) => Boolean(n && n.closest && n.closest(EDITABLE));
  function takeLink(url) {
    /* already the item shown, or being looked up: nothing to do */
    if (url === askedUrl && (state === 'loading' || found())) return;
    /* a link given: the item's hand entry, if open, gives way to it */
    if (manual && manual.open) manual.open = false;
    linkInput.value = url;
    linkInput.dispatchEvent(new global.Event('input', { bubbles: true }));
    lookUp(false);
  }
  listen(doc, 'paste', (e) => {
    if (inEditable(e.target) || inEditable(doc.activeElement)) return;
    const text = e.clipboardData ? String(e.clipboardData.getData('text/plain') || '').trim() : '';
    if (ONE_URL.test(text)) {
      e.preventDefault();
      takeLink(text);
      return;
    }
    /* a size chart copied from a shop's page and pasted anywhere here: the Paste Size Chart
       fallback, exactly as if pasted into its own box — only when a size table is read from it */
    const html = e.clipboardData ? String(e.clipboardData.getData('text/html') || '') : '';
    const grid = htmlTable(html);
    const Paste = global.FyndChartPaste;
    if (!chartText || !Paste || Paste.read(grid || { text }).error) return;
    e.preventDefault();
    openChartPaste(false);
    chartText.value = text.slice(0, Paste.MAX_TEXT);
    pasted = grid ? { text: chartText.value, grid } : null;
    takePaste();
  });
  listen(global, 'pagehide', (e) => { if (!e.persisted && pageWatch) pageWatch.abort(); });

  /* on a desktop, the link box is ready for typing or pasting the moment the page opens */
  const desktop = () => Boolean(global.matchMedia && global.matchMedia('(min-width: 900px) and (hover: hover) and (pointer: fine)').matches);
  if (desktop() && !(linkBox && linkBox.hidden) && (!doc.activeElement || doc.activeElement === doc.body)) linkInput.focus({ preventScroll: true });

  /* the unit strip: only while something is typed by hand (here, or the garment's measurements) */
  const strip = $('ff-units-strip');
  /* it sits inside the hand-entry form being filled in — the one opened last —
     so the choice is beside the numbers it applies to; with none open, it is hidden */
  const stripHome = strip ? strip.parentNode : null;
  const stripBefore = strip ? strip.nextSibling : null;
  let lastOpened = null;
  function placeStrip(into) {
    if (!strip) return;
    if (into && into.open) lastOpened = into.id;
    const last = lastOpened && doc.getElementById(lastOpened);
    const target = last && last.open ? last : [manual, doc.getElementById('ffr-manual')].find((d) => d && d.open);
    if (target) {
      const summary = target.querySelector(':scope > summary');
      if (strip.parentNode !== target) (summary || target.firstChild).after(strip);
    } else if (strip.parentNode !== stripHome) stripHome.insertBefore(strip, stripBefore);
  }
  function syncStrip(into) {
    if (!strip) return;
    strip.hidden = !((manual && manual.open) || Boolean(doc.querySelector('#ffr-manual[open]')));
    placeStrip(into);
  }
  doc.addEventListener('toggle', (e) => {
    if (!e.target) return;
    if (e.target.id === 'ffr-manual') syncStrip(e.target);
    /* the item's own hand entry opened or closed: which item is compared changes */
    if (e.target.id === 'ff-manual') { syncChrome(); syncStrip(e.target); changed('shopper'); }
  }, true);
  syncStrip();
  syncChrome();

  const ready = () => {
    if (manual && manual.open) return false;
    if (!item || !item.type) return false;
    return item.state === 'automatic' || (item.state === 'assisted' && item.checked);
  };
  global.FindFitItem = {
    state: () => (manual && manual.open ? 'manual' : state),
    ready,
    automatic: () => Boolean(item && item.state === 'automatic'),
    source: () => (item ? item.source : null),
    type: () => (item ? item.type : null),
    product: () => (item ? item.product : null),
    /* what the result card may call the item's numbers: 'paste' only for a chart the
       shopper pasted and Fynd read as their own (origin 'shopper'); never a record's */
    basis: () => (item && item.source && item.source.mode === 'chart' && item.importedFrom === 'paste' && item.origin === 'shopper' ? 'paste' : null),
    sizes: () => (item ? item.sizes : []),
    /* the item's stable identity: Fynd's product id where it holds a record,
       else the address the server read — never one made up */
    identity: () => {
      if (!item || !item.source) return null;
      if (item.source.mode === 'record' && item.source.productId) return `record:${item.source.productId}`;
      /* a pasted chart has no address: each paste is its own item */
      if (item.importedFrom === 'paste') return `paste:${item.pasteId}`;
      return item.product && item.product.canonical ? `url:${item.product.canonical}` : null;
    },
    /* which data the item was read from: a newer read of the same product is another comparison */
    version: () => (item && item.source ? [item.source.mode, item.origin || 'record', item.retrievedAt || null, item.checked ? 'confirmed' : 'as-found'].join('|') : null),
    /* For the two-measurement preview (assets/find-fit-preview.js): the item's
       chest width and body length per size, each with the method its chart
       states — only while the item may be compared (ready(): a checked
       record, or a chart the shopper has ticked as checked), else null.
       { unit, methods: { chestWidth, bodyLength }, sizes: [{ size, chestWidth, bodyLength }] } */
    previewValues: () => {
      if (!ready() || !item.summary) return null;
      const unit = item.unit === 'cm' || item.unit === 'in' ? item.unit : null;
      if (!unit) return null;
      const want = ['chestWidth', 'bodyLength'];
      /* a checked record: only the columns the schema lets be compared (statuses);
         a chart the shopper confirmed: its columns, as they confirmed them */
      const cols = (item.summary.columns || []).filter((c) => want.includes(c.dim) && (item.state !== 'automatic' || c.status === 'verified'));
      const methods = {};
      cols.forEach((c) => { methods[c.dim] = typeof c.method === 'string' ? c.method : null; });
      const sizes = (item.summary.rows || []).map((row) => {
        const out = { size: String(row.size).slice(0, 20) };
        cols.forEach((c) => {
          const cell = row.values ? row.values[c.i] : null;
          const parsed = Reading.parseCell(cell == null ? '' : String(cell));
          if (typeof parsed.value === 'number') out[c.dim] = parsed.value;
        });
        return out;
      });
      return { unit, methods, sizes };
    },
    lookUp,
    takeLink,
    /* what Fynd's list says of a product about to be looked up (its photo, code, category) */
    hint: setHint,
    /* the page-wide paste listener and its page-hide listener, removed */
    destroy: () => { if (pageWatch) pageWatch.abort(); },
    /* the Paste Size Chart box, opened (and focused when asked) */
    openChartPaste,
    syncStrip
  };

  /* ---------- Paste Size Chart ----------
     The fallback for any shop: the shopper copies a size chart from the
     product page and pastes it (its own box, #ffi-chart-paste, or anywhere
     on the page outside a field). The clipboard's own table (text/html,
     read by the browser's DOMParser — never run, never fetched) is used
     where there is one, else the plain text. assets/chart-paste.js reads
     it with the same table labelling as every other chart, and it becomes
     the item exactly as a lookup's answer does (fromAnswer): a body chart
     or one that doesn't say what it measures, or how, is set apart and
     said so — nothing compared. A garment chart with everything stated is
     compared at once: the shopper supplied it, as with hand entry, so
     there is no tick; every value goes as theirs (provenance 'shopper'),
     shopper-entered and never verified, and the engine alone decides.
     Kept in this page's memory only. */
  const chartBox = $('ffi-chart-paste');
  const chartToggle = $('ffi-chart-toggle');
  const chartText = $('ffi-chart-text');
  const chartUnit = $('ffi-chart-unit');
  const chartGo = $('ffi-chart-go');
  const chartErr = $('ffi-chart-error');
  /* the clipboard's own table, for the text pasted with it: dropped once the text is edited */
  let pasted = null;
  let pasteSeq = 0;
  function htmlTable(html) {
    const Paste = global.FyndChartPaste;
    if (!html || !Paste || typeof global.DOMParser !== 'function' || !/<table[\s>]/i.test(html)) return null;
    try {
      const grid = Paste.htmlGrid(new global.DOMParser().parseFromString(String(html).slice(0, 200000), 'text/html'));
      return grid && grid.rows.length ? grid : null;
    } catch (err) { return null; }
  }
  function openChartPaste(focus) {
    if (!chartBox) return;
    if (found() && !linkOpen) { linkOpen = true; draw(); }
    chartBox.hidden = false;
    if (chartToggle) chartToggle.setAttribute('aria-expanded', 'true');
    if (focus && chartText) chartText.focus();
  }
  const PASTE_SAYS = {
    'no-table': 'Fynd couldn’t find a size table in what you pasted. Copy the whole chart from the product page — its heading row (Size, Chest…) and every size — then paste it here.',
    'too-wide': 'That table has more columns than a size chart. Copy just the size chart, then paste it here.',
    'unit-conflict': 'The chart itself gives a different unit from the one chosen. Choose “As the chart says”, or check the chart on the product page.',
    unavailable: 'Pasting a chart isn’t available on this page right now. Enter the measurements yourself instead.'
  };
  function sayPaste(words) {
    if (!chartErr) return;
    chartErr.textContent = words || '';
    chartErr.classList.toggle('show', Boolean(words));
    if (chartText) { if (words) chartText.setAttribute('aria-invalid', 'true'); else chartText.removeAttribute('aria-invalid'); }
  }
  function takePaste() {
    const Paste = global.FyndChartPaste;
    if (!chartText) return;
    if (!Paste) { sayPaste(PASTE_SAYS.unavailable); return; }
    const text = chartText.value;
    const grid = pasted && pasted.text === text ? pasted.grid : null;
    if (!text.trim() && !grid) { sayPaste('Paste a size chart first: copy the table from the product page, with its headings, then paste it here.'); chartText.focus(); return; }
    const answer = Paste.toAnswer(Paste.read(grid || { text }), { unit: chartUnit ? chartUnit.value : null });
    if (answer.error) { sayPaste(PASTE_SAYS[answer.error] || PASTE_SAYS['no-table']); return; }
    sayPaste('');
    /* any lookup still on its way is for another item */
    ask += 1;
    askedUrl = null;
    if (manual && manual.open) manual.open = false;
    item = fromAnswer(answer, null);
    Object.assign(item.product, { name: 'Your pasted size chart', provenance: 'paste' });
    item.importedFrom = 'paste';
    item.pasteId = ++pasteSeq;
    /* the shopper's own numbers, as hand entry's are: nothing to tick */
    if (item.state === 'assisted') { item.checked = true; item.detailsOpen = true; }
    linkOpen = false;
    metrics.event({ assisted: 'extraction_assisted', 'body-only': 'extraction_body_only' }[item.state] || 'extraction_unavailable');
    set(item.state, 'shopper');
  }
  if (chartBox && chartText) {
    if (chartToggle) chartToggle.addEventListener('click', () => {
      const open = chartBox.hidden;
      chartBox.hidden = !open;
      chartToggle.setAttribute('aria-expanded', String(open));
      if (open) chartText.focus();
    });
    chartText.addEventListener('paste', (e) => {
      const grid = htmlTable(e.clipboardData ? String(e.clipboardData.getData('text/html') || '') : '');
      /* the browser puts the plain text in; then it is read, at once */
      global.setTimeout(() => { pasted = grid ? { text: chartText.value, grid } : null; takePaste(); }, 0);
    });
    chartText.addEventListener('input', () => sayPaste(''));
    if (chartGo) chartGo.addEventListener('click', takePaste);
    /* the unit said by the shopper reads the same paste again */
    if (chartUnit) chartUnit.addEventListener('change', () => { if (chartText.value.trim() || pasted) takePaste(); });
  }

  /* ---------- a chart from the Fynd extension ----------
     index.html's head took #fynd-chart=… out of the address as the page
     opened and left it here, in memory, once. It is checked
     (FyndPayload.decode: the format, every string bounded, every link a
     plain web page, every row as wide as its columns; importable: an https
     product page, never a shop's home page, and a chart) and becomes the
     item the same way a lookup's answer does (fromAnswer): a body chart or
     one that doesn't say what it measures is set apart as for any link,
     and a garment chart waits for the shopper's tick before anything is
     compared — as their own confirmed numbers, never verified. It lives
     only in this page's memory: nothing here writes it anywhere, and a
     reload has nothing to read. */
  const fromExtension = typeof global.FyndChartFragment === 'string' ? global.FyndChartFragment : null;
  try { delete global.FyndChartFragment; } catch (err) { global.FyndChartFragment = undefined; }
  if (fromExtension !== null) {
    const P = global.FyndPayload;
    const read = P ? P.decode(fromExtension) : { error: 'unavailable' };
    const usable = read.payload ? P.importable(read.payload) : read;
    if (usable.error) {
      const said = el('p', 'form-error show ffi-import-error', usable.error === 'not-a-product-page'
        ? 'The chart from the Fynd extension wasn’t used: its product link isn’t a product page on a secure (https) address. Nothing was imported — find the item here, or open the extension on the product page again.'
        : 'The chart from the Fynd extension couldn’t be read: it was incomplete, or not in the form Find Fit expects. Nothing was imported — find the item here, or open the extension on the product page again.');
      said.id = 'ffi-import-error';
      said.setAttribute('role', 'alert');
      if (linkBox && linkBox.parentNode) linkBox.parentNode.insertBefore(said, linkBox);
    } else {
      const p = usable.payload;
      const url = p.page.url;
      item = fromAnswer(P.toChart(p), url);
      /* what the page itself said of the product, and where it came from */
      Object.assign(item.product, {
        name: item.product.name || p.page.title || null,
        code: item.product.code || p.product.sku || null,
        imageUrl: p.product.imageUrl || null,
        provenance: 'extension'
      });
      if (!item.type) { item.type = guessType(item.product.name); item.typeFrom = item.type ? 'name' : null; }
      /* a garment chart only as the chart itself says it: whatever rests on text near
         the table alone (FyndPayload.nearbyOnly) leaves it to be entered, not confirmed */
      const nearby = item.state === 'assisted' && typeof P.nearbyOnly === 'function' ? P.nearbyOnly(p.chart) : [];
      if (nearby.length) item = Object.assign(item, { state: 'incomplete', why: nearby, source: undefined, summary: undefined });
      item.importedFrom = 'extension';
      askedUrl = url;
      linkInput.value = url;
      linkOpen = false;
      set(item.state, 'page');
    }
  }
})(typeof window !== 'undefined' ? window : globalThis);
