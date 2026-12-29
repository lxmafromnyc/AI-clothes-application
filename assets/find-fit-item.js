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
                 visit only) is read against them (chestLookup): the size
                 whose published range holds it, every size when the ranges
                 overlap, none outside them — a body-chart indication, never
                 a garment comparison, never ready, never a source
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
  /* a link's product card, shared with step 1 (assets/product-preview.js): identity only */
  const Preview = global.FyndProductPreview || null;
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
  /* the item's one header (identityOf, View on store, Change item), above the result: the rest of
     the card — its chart, its status, its checks — is drawn in #ffi-found, under the result */
  const headBox = $('ffi-head') || null;
  const cancelChange = $('ffi-change-cancel');
  /* What a pick from Fynd's own list already says about a product (its photo,
     code and category, as the catalogue holds them): shown on the item's card
     only when the lookup is for that same link. Never what can be compared —
     that is the lookup's alone. */
  let hint = null;
  const webLink = (u) => (typeof u === 'string' && /^https:\/\/[^\s"'<>]+$/i.test(u) ? u : null);
  const words = (v, max) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max || 160) : null);
  /* An item the shopper named themself (Use this item anyway, assets/find-fit-search.js): what
     they typed, read apart — kept in this page's memory only, for the chart they paste next. It is
     no product Fynd knows: no id, no record, no link it has read, no status; its name is theirs.
     Given up when any other item is picked or looked up. */
  let custom = null;
  /* the clipboard's own table, for the text pasted with it (Paste Size Chart): dropped once the text is edited */
  let pasted = null;
  let pasteSeq = 0;
  function setHint(h) {
    custom = null;
    hint = h && webLink(h.url) ? { url: h.url, recordId: typeof h.recordId === 'string' && /^[a-z0-9-]{1,120}$/.test(h.recordId) ? h.recordId : null, imageUrl: webLink(h.imageUrl), code: words(h.code, 40), category: words(h.category, 60), name: words(h.name), brand: words(h.brand, 80),
      /* the shop's own name for itself, only as the product's page gave it (Send to Find Fit) */
      retailer: h.from === 'page' ? words(h.retailer, 80) : null,
      /* the colour the page names, and why no chart came with it (FyndPayload CHART_ABSENT): Send to Find Fit only */
      color: h.from === 'page' ? words(h.color, 40) : null,
      chartAbsent: h.from === 'page' && ['none-on-page', 'guide-not-open', 'not-sendable', 'several-charts'].includes(h.chartAbsent) ? h.chartAbsent : null,
      /* a shop's listing (Search shops) is not Fynd's list, and neither is the product's own page as the
         Fynd extension read it in the shopper's browser (Send to Find Fit): each said apart on the card */
      from: h.from === 'listing' ? 'listing' : h.from === 'page' ? 'page' : 'list' } : null;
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
  const guessType = (name) => Candidate.typeFromName(name);
  /* never from a name only a link's preview gave (its address or its page's metadata): a preview is
     identity, never sizing evidence, so the kind is then the shopper's to say */
  const kindOf = (product) => (product && product.nameFrom === 'preview' ? null : guessType(product && product.name));

  function changed(by) {
    remember();
    try { doc.dispatchEvent(new global.CustomEvent('fynd:item-change', { detail: { type: item ? item.type : null, state, by: by || 'page' } })); } catch (err) { /* no events here */ }
  }
  /* ---------- the item kept for this visit ----------
     The item as it stands — its product, the chart it brought, the shopper's answers for how the
     chart is measured, its kind and its tick — kept in this tab's sessionStorage, as the garment in
     step 1 is (assets/find-fit-reference.js), so a visit to the fit profile and back (Back to Find Fit
     reloads this page) finds it where it was. Nothing new is read or looked up for it, and it is never
     sent anywhere but in the comparison it is used for. Only an item the shopper brought or looked
     up: never Fynd's checked record (automatic) itself, of which only its link (and the pick's hint)
     is kept, so it is looked up again by that link (restore → lookUp, as the page's own) and drawn
     from the server's answer, never from a stored copy; a link still being looked up is kept the
     same way. Gone when the item is changed or cleared, or the tab closes. */
  const ITEM_KEY = 'fynd:find-fit:item';
  const RESTORABLE = ['assisted', 'incomplete', 'body-only', 'unavailable'];
  function remember() {
    try {
      if (!global.sessionStorage) return;
      /* Fynd's checked record: its link only, looked up again */
      if (item && state === 'automatic' && askedUrl) { global.sessionStorage.setItem(ITEM_KEY, JSON.stringify({ v: 1, state: 'lookup', askedUrl, hint })); return; }
      /* on its way: the link being looked up, so a reload asks for it again (never the item it replaces) */
      if (state === 'loading') {
        if (productPageOf(askedUrl)) global.sessionStorage.setItem(ITEM_KEY, JSON.stringify({ v: 1, state: 'lookup', askedUrl, hint }));
        else global.sessionStorage.removeItem(ITEM_KEY);
        return;
      }
      if (!item || !RESTORABLE.includes(state)) { global.sessionStorage.removeItem(ITEM_KEY); return; }
      global.sessionStorage.setItem(ITEM_KEY, JSON.stringify({ v: 1, state, item, askedUrl, hint }));
    } catch (err) { /* kept in this page only */ }
  }
  function restore() {
    let kept = null;
    try { kept = JSON.parse(global.sessionStorage.getItem(ITEM_KEY) || 'null'); } catch (err) { kept = null; }
    /* Fynd's checked record, by its link: looked up again through the same path as any link */
    if (kept && kept.v === 1 && kept.state === 'lookup' && productPageOf(kept.askedUrl)) {
      hint = kept.hint && typeof kept.hint === 'object' && kept.hint.url === kept.askedUrl ? kept.hint : null;
      linkInput.value = kept.askedUrl;
      lookUp(false, 'page');
      return true;
    }
    if (!kept || kept.v !== 1 || !RESTORABLE.includes(kept.state) || !kept.item || typeof kept.item !== 'object' || kept.item.state !== kept.state) return false;
    item = kept.item;
    askedUrl = typeof kept.askedUrl === 'string' ? kept.askedUrl : null;
    hint = kept.hint && typeof kept.hint === 'object' ? kept.hint : null;
    if (askedUrl) linkInput.value = askedUrl;
    linkOpen = false;
    set(kept.state, 'page');
    return true;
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
    /* the product's preview (assets/product-preview.js): what the lookup's own response read of the
       page, else what the link itself says — its name, photo, brand and retailer, used only where
       nothing better names them, and never as anything to compare */
    const pv = Preview ? (Preview.normalise(c.preview, url) || Preview.fromUrl(url)) : null;
    const product = {
      /* the product's brand only: never the shop that sells it (that is `retailer`) */
      brand: (c.product && c.product.brand) || (h && h.brand) || (pv && pv.brand) || null,
      /* the brand only as the product (or the list) named it: never the shop or host name */
      brandSaid: (c.product && c.product.brand) || (h && h.brand) || null,
      /* a pick from Fynd's list that the answer ties to the same record: the list's title (the record's own page title) */
      name: (h && h.recordId && h.recordId === c.productId && h.name) || (c.product && c.product.name) || (h && h.name) || (pv && pv.title) || null,
      /* whether that name is only the preview's (kindOf reads no kind from it) */
      nameFrom: (c.product && c.product.name) || (h && h.name) ? null : pv && pv.title ? 'preview' : null,
      url,
      canonical,
      /* the store page to open: never a shop's home page (productPageOf) */
      store: productPageOf(canonical) || productPageOf(url),
      /* what is shown of the product, each part only where the answer or Fynd's list gives it */
      /* a plain link the server previewed: its retailer (og:site_name, Fynd's store list, then the host); otherwise the answer's */
      retailer: (c.from !== 'fynd-record' && h && h.retailer) || (c.from !== 'fynd-record' && !h && c.preview && pv && pv.retailer) || words(c.retailer, 80) || (pv && pv.retailer) || null,
      host: pv ? pv.sourceDomain : null,
      code: words(c.product && c.product.code, 40) || (h && h.code) || null,
      color: words(c.product && c.product.color, 40) || (h && h.color) || null,
      /* why the extension sent no chart with it, as it said (Send to Find Fit): for the card's words only */
      chartAbsent: h ? h.chartAbsent || null : null,
      /* the photo of the record the lookup matched (the server's, https only), else the list's for this link */
      imageUrl: webLink(c.imageUrl) || (h ? h.imageUrl : null) || (pv && pv.image) || null,
      category: h ? h.category : null,
      /* where the item came from: a Fynd record (approved or not), Fynd's list, a shop's listing, or a link */
      provenance: c.from === 'fynd-record' ? (c.verification === 'verified' ? 'approved-record' : 'record') : h ? h.from : 'link',
      /* a record's chart, where the server's answer establishes it (api/_sizing/chart.js chartSourceOf):
         'product-page' | 'size-guide' | null — for its label only, never a check */
      chartSource: c.from === 'fynd-record' && ['product-page', 'size-guide'].includes(c.chartSource) ? c.chartSource : null,
      /* the record's own brand, as the server's answer names it: never the list's or the link's */
      recordBrand: c.from === 'fynd-record' && c.product && typeof c.product.brand === 'string' ? words(c.product.brand, 40) : null
    };
    return product;
  }
  /* How a chart the shopper brought is measured, where the chart itself doesn't say: the shopper's own
     answer for each such column, from the retailer's chart or its how-to-measure guide (the method
     rows on the item's card) — never filled in, never guessed from a heading, a name or a shop. Only
     for a chart the shopper pasted or the Fynd extension read, and only once that chart itself says it
     measures the finished garment: a body chart, or one that doesn't say, is never made the garment's.
     "The guide doesn't say" (not-stated) leaves that column out of the comparison (the engine never
     compares an unstated method). Nothing here makes the chart checked or verified */
  const ASKABLE = ['shopper-paste', 'browser-extension'];
  const choiceOf = (dim, id) => (Candidate.METHODS[dim] && Candidate.METHODS[dim].some((m) => m.id === id) ? id : null);
  function fromAnswer(c, url, chosen) {
    const product = productOf(c, url);
    const charts = Array.isArray(c.charts) ? c.charts : [];
    const garment = charts.find((x) => x.measures === 'finished-garment');
    const type = TYPES.includes(c.category) ? c.category : kindOf(product);
    /* Fynd's record of the item, as the server's answer names it (whatever it holds of the garment):
       what a body-size estimate is asked for (find-fit-manual.js) — never a source to compare */
    const recordId = c.from === 'fynd-record' && typeof c.productId === 'string' && /^[a-z0-9-]{1,120}$/.test(c.productId) ? c.productId : null;
    const base = { product, recordId, answer: c, sizes: Array.isArray(c.sizes) ? c.sizes : [], type, typeFrom: TYPES.includes(c.category) ? 'record' : type ? 'name' : null, checked: false };
    if (c.status === 'unavailable' || !charts.length) return Object.assign(base, { state: 'unavailable', note: c.note || null, reason: typeof c.reason === 'string' ? c.reason : null });
    if (!garment && charts.some((x) => x.measures === 'not-stated')) return Object.assign(base, { state: 'incomplete', why: ['The chart doesn’t say whether it measures the garment or the body.'], measuresUnsaid: true });
    /* body-only: the lookup's own answer is kept as it came, to show (SizeChart.render) — never
       read into garment measurements, never a source to compare (no `source`) */
    if (!garment) return Object.assign(base, { state: 'body-only', why: [], bodyChart: c, chartOpen: false });
    /* the record path: checked measurements for this exact product */
    if (c.from === 'fynd-record' && c.comparable && c.productId) {
      return Object.assign(base, { state: 'automatic', source: { mode: 'record', productId: c.productId }, unit: garment.unit, summary: summarise(garment), retrievedAt: garment.retrievedAt || null });
    }
    /* Fynd's own stored copy that no person has approved: never compared — not even as numbers
       the shopper confirms (the server refuses that too: compareCandidate, reason
       record-not-reviewed). No `source`, so ready() is false. It can never give a size, so its
       published values are shown at once (the shopper can fold them), as published */
    if (c.from === 'fynd-record') return Object.assign(base, { state: 'incomplete', held: 'not-reviewed', why: [], storedChart: c, chartOpen: true });
    /* a chart to compare as the shopper's confirmed numbers: every column read, or none */
    const unit = garment.unit === 'cm' || garment.unit === 'in' ? garment.unit : null;
    const columns = (garment.columns || []).map((header, i) => {
      const dim = Array.isArray(garment.dims) && Candidate.DIMS.includes(garment.dims[i]) ? garment.dims[i] : Reading.dimOf(header);
      const fromRecord = Array.isArray(garment.methodIds) ? garment.methodIds[i] : null;
      const method = dim ? (Candidate.METHODS[dim].some((m) => m.id === fromRecord) ? fromRecord : Reading.methodSaid(dim, `${header} ${(garment.methods && garment.methods[i]) || ''}`)) : null;
      return { i, header, dim, method };
    }).filter((x) => x.dim);
    const why = [];
    /* the columns whose method the chart doesn't state */
    const unsaid = columns.filter((x) => !x.method || x.method === 'not-stated');
    const askable = ASKABLE.includes(c.from);
    if (!unit) why.push('The chart doesn’t say whether it is in centimetres or inches.');
    if (!askable) unsaid.forEach((x) => why.push(`The chart doesn’t say how “${x.header}” is measured.`));
    if (!columns.some((x) => x.dim === 'chestWidth')) why.push('The chart has no chest measurement, which every comparison needs.');
    if (new Set(columns.map((x) => x.dim)).size !== columns.length) why.push('The chart names a measurement twice.');
    if (why.length) return Object.assign(base, { state: 'incomplete', why });
    /* the shopper's answers for those columns: each one theirs, or still to give */
    const answers = chosen && typeof chosen === 'object' ? chosen : {};
    const ask = unsaid.map((x) => ({ dim: x.dim, header: String(x.header).slice(0, 60), choice: choiceOf(x.dim, answers[x.dim]) }));
    if (ask.some((a) => !a.choice)) return Object.assign(base, { state: 'incomplete', why: [], methodsAsk: ask });
    ask.forEach((a) => { columns.find((x) => x.dim === a.dim).method = a.choice; });
    /* how the chest is measured is what every comparison rests on: unsaid, nothing can be compared */
    if (ask.some((a) => a.dim === 'chestWidth' && a.choice === 'not-stated')) {
      return Object.assign(base, { state: 'incomplete', methodsAsk: ask, why: ['Without how the chest is measured, Fynd can’t compare this chart: every comparison needs the chest.'] });
    }
    const methodsBy = ask.length ? 'shopper' : null;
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
    return Object.assign(base, { state: 'assisted', origin, source: { mode: 'chart', chart }, unit, summary: summarise(garment, columns), retrievedAt: garment.retrievedAt || null },
      methodsBy ? { methodsAsk: ask, methodsBy } : {});
  }
  /* The shopper's answers for how the chart's columns are measured (the method rows): the same chart
     read again with them, the item's identity and the shopper's other choices (its kind, its tick)
     kept as they were. answers null: the rows shown again, with the shopper's own earlier answers */
  function applyMethods(answers) {
    if (!item || !item.answer) return;
    const was = item;
    const next = fromAnswer(was.answer, was.answerUrl || null, answers);
    if (!answers) { delete next.methodsBy; next.state = 'incomplete'; next.why = []; next.source = undefined; next.summary = undefined; }
    item = Object.assign(next, {
      product: was.product, type: was.type || next.type, typeFrom: was.type ? was.typeFrom : next.typeFrom, typeOpen: was.typeOpen,
      importedFrom: was.importedFrom, pasteId: was.pasteId, answerUrl: was.answerUrl || null,
      /* a pasted chart is the shopper's own numbers (nothing to tick); a page's chart keeps its tick */
      checked: was.importedFrom === 'paste' ? next.state === 'assisted' : Boolean(was.checked),
      detailsOpen: was.importedFrom === 'paste' && next.state === 'assisted' ? true : was.detailsOpen
    });
    if (!answers) item.methodsAsk = (was.methodsAsk || []).map((a) => Object.assign({}, a));
    set(item.state, 'shopper');
  }
  /* what was found, in a line: the measurements and how each is taken */
  function summarise(garment, columns) {
    const cols = columns || (garment.dims || []).map((dim, i) => ({ i, dim, header: garment.columns[i], method: garment.methodIds ? garment.methodIds[i] : null, status: Array.isArray(garment.statuses) ? garment.statuses[i] : null }));
    return { columns: cols, rows: garment.rows || [], unit: garment.unit };
  }

  /* ---------- drawing ---------- */
  /* ---------- a body-only item: its body-size guide, as a size chart ----------
     Informational only: no source, never ready — nothing here is compared,
     ranked or recommended. Every chart family the lookup returned keeps its
     own table (its own title, sizes and rows); a measurement's sizes run
     across, its label stays in the first column. Values are the guide's own
     text; a cell the guide leaves empty is "—", never filled in. The in | cm
     toggle shows the guide's own values in a unit it publishes; in a unit it
     doesn't, each plain number or range is converted (1 in = 2.54 cm,
     rounded to 0.1) and said to be converted. A cell that can't be read as a
     number, and a column that isn't a length (an equivalent size, a weight),
     is shown as published and never converted. */
  /* a stored record's whole published guide (api/_sizing/body-guide.js: waist, hip, height, Tall
     columns, equivalent sizes, the brand's own centimetres) is shown in place of its chest-only chart,
     keeping that chart's provenance; it is only ever drawn, never compared */
  const asGuide = (c) => (c.guide && Array.isArray(c.guide.columns) && Array.isArray(c.guide.rows) ? Object.assign({}, c, c.guide, { measures: 'body' }) : c);
  const bodyTables = () => (item && item.bodyChart && Array.isArray(item.bodyChart.charts)
    ? item.bodyChart.charts.filter((c) => c && c.measures === 'body' && Array.isArray(c.columns) && Array.isArray(c.rows)).map(asGuide)
    : []);
  const filled = (v) => typeof v === 'string' && v.trim() !== '';
  const UNITS = ['in', 'cm'];
  const UNIT_NAME = { in: 'inches', cm: 'centimetres' };
  /* the unit a heading names: "Chest (cm)", "Chest, inches" */
  const headingUnit = (h) => (/\(\s*cm\s*\)|\bcm\b|centimet(?:er|re)s?/i.test(h) ? 'cm'
    : /\(\s*in\.?\s*\)|\binch(?:es)?\b|["″]/i.test(h) ? 'in' : null);
  /* the heading without its unit, as the row's label */
  const labelOf = (h) => String(h).replace(/\s*\(\s*(?:cm|in\.?|inch(?:es)?|centimet(?:er|re)s?)\s*\)\s*$/i, '').replace(/,?\s*(?:in\s+)?(?:cm|inch(?:es)?|centimet(?:er|re)s?)$/i, '').trim() || String(h);
  /* a body length the toggle may convert: the record's own dimension, else a heading that names one.
     An equivalent size, a weight or anything else is never converted */
  const LENGTH_HEADING = /\b(chest|bust|waist|hips?|seat|neck|sleeves?|arms?|length|inseam|outseam|height|shoulders?|torso|thigh|collar)\b/i;
  const NOT_LENGTH = /\b(weight|kg|lbs?|pounds?|size|equivalent|eu|uk|us|fr|it|jp|cn|age)\b/i;
  const isLength = (t, i) => (Array.isArray(t.dims) && typeof t.dims[i] === 'string' && t.dims[i] !== '' && !NOT_LENGTH.test(t.dims[i]))
    || (LENGTH_HEADING.test(String(t.columns[i])) && !NOT_LENGTH.test(String(t.columns[i])));
  /* "41", "30 ¾", "28.5 - 31.5", "41–44 in": the numbers, or null when the cell is anything else */
  const FRACTIONS = { '¼': 0.25, '½': 0.5, '¾': 0.75, '⅛': 0.125, '⅜': 0.375, '⅝': 0.625, '⅞': 0.875 };
  const NUM = '(\\d+(?:\\.\\d+)?(?:\\s*[¼½¾⅛⅜⅝⅞])?|[¼½¾⅛⅜⅝⅞])';
  const CELL = new RegExp(`^${NUM}(?:\\s*(?:-|–|—|to)\\s*${NUM})?\\s*(cm|in\\.?|inch(?:es)?|["″])?$`, 'i');
  const numberOf = (part) => {
    const whole = /\d+(?:\.\d+)?/.exec(part);
    const frac = /[¼½¾⅛⅜⅝⅞]/.exec(part);
    return (whole ? Number(whole[0]) : 0) + (frac ? FRACTIONS[frac[0]] : 0);
  };
  function numbersOf(text) {
    const m = CELL.exec(String(text).trim());
    if (!m) return null;
    const values = [numberOf(m[1])].concat(m[2] !== undefined ? [numberOf(m[2])] : []);
    return { values, said: m[3] ? (/^c/i.test(m[3]) ? 'cm' : 'in') : null };
  }
  const round1 = (n) => { const r = Math.round(n * 10) / 10; return String(r); };
  const convert = (n, from) => (from === 'in' ? n * 2.54 : n / 2.54);
  /* one chart family as a model: its sizes, and one row per measurement (an inches and a centimetres
     column of the same measurement are one row, each unit the guide's own) */
  function bodyModel(t) {
    const sizes = t.rows.filter((r) => r && r.size != null).map((r) => String(r.size));
    const rows = [];
    t.columns.forEach((h, i) => {
      const unit = headingUnit(String(h)) || (UNITS.includes(t.unit) ? t.unit : null);
      const label = labelOf(h);
      const length = isLength(t, i);
      let row = rows.find((r) => r.length && length && r.label.toLowerCase() === label.toLowerCase() && unit && !r.cols[unit]);
      if (!row) { row = { label, length, cols: {}, plain: null }; rows.push(row); }
      if (length && unit) row.cols[unit] = i;
      else row.plain = i;
    });
    const cell = (size, i) => {
      const r = t.rows.find((x) => x && String(x.size) === size);
      return r && Array.isArray(r.values) && filled(r.values[i]) ? r.values[i].trim() : null;
    };
    return { sizes, rows, cell };
  }
  /* Regular | Tall: read from the published labels alone. Only a label that says "Tall" is a Tall size;
     a chart is split only when it publishes both, and never when a label names another cut (Short,
     Petite, Long, Big) or both at once — that chart is shown whole rather than sorted by a guess */
  const isTall = (size) => /\btall\b/i.test(size);
  const OTHER_CUT = /\b(?:short|petite|long|big)\b|\breg(?:ular)?\b.*\btall\b|\btall\b.*\breg(?:ular)?\b/i;
  const hasCuts = (sizes) => sizes.some(isTall) && !sizes.every(isTall) && !sizes.some((s) => OTHER_CUT.test(s));
  const CUTS = ['regular', 'tall'];
  const CUT_NAME = { regular: 'Regular', tall: 'Tall' };
  /* a chart family as it is shown: the sizes of the cut chosen (every size, when the chart has only one
     cut), in the guide's own order and words, and the rows that publish anything for them — a row empty
     for every one of these sizes is left out. The chart itself is never changed */
  function bodyView(t) {
    const model = bodyModel(t);
    const split = hasCuts(model.sizes);
    const sizes = split ? model.sizes.filter((s) => isTall(s) === (item.bodyCut === 'tall')) : model.sizes;
    const said = (r) => sizes.some((s) => Object.values(r.cols).concat(r.plain === null ? [] : [r.plain]).some((i) => model.cell(s, i) !== null));
    const rows = model.rows.filter(said);
    return Object.assign({}, model, { sizes, rows: rows.length ? rows : model.rows, split });
  }
  /* a row's cell for one size, in the unit shown: { text, how } — how is 'published', 'converted',
     'as-published' (a cell that couldn't be converted, shown as the guide wrote it) or 'missing' */
  function bodyCell(model, row, size, shown) {
    if (row.plain !== null && !Object.keys(row.cols).length) {
      const text = model.cell(size, row.plain);
      return text === null ? { text: '—', how: 'missing' } : { text, how: 'published' };
    }
    if (row.cols[shown] !== undefined) {
      const text = model.cell(size, row.cols[shown]);
      return text === null ? { text: '—', how: 'missing' } : { text, how: 'published' };
    }
    const from = UNITS.find((u) => row.cols[u] !== undefined);
    const text = model.cell(size, row.cols[from]);
    if (text === null) return { text: '—', how: 'missing' };
    const n = numbersOf(text);
    if (!n || (n.said && n.said !== from)) return { text, how: 'as-published', from };
    return { text: n.values.map((v) => round1(convert(v, from))).join('–'), how: 'converted', from };
  }
  /* the unit the guide itself publishes first: the default shown */
  function bodyUnits() {
    const out = [];
    bodyTables().forEach((t) => bodyModel(t).rows.forEach((r) => UNITS.forEach((u) => { if (r.cols[u] !== undefined && !out.includes(u)) out.push(u); })));
    return out;
  }
  /* a segmented pair of real buttons, the shown one pressed; a press redraws the card and keeps focus */
  function segmented(kind, label, options, shown, onPick) {
    const seg = el('div', `ffi-sct-${kind}s`);
    seg.setAttribute('role', 'group');
    seg.setAttribute('aria-label', label);
    options.forEach(([value, text, name]) => {
      const b = el('button', `ffi-sct-${kind}`, text);
      b.type = 'button';
      b.dataset[kind] = value;
      b.setAttribute('aria-pressed', String(value === shown));
      if (name) b.setAttribute('aria-label', name);
      b.addEventListener('click', () => {
        if (value === shown) return;
        onPick(value);
        draw();
        box.querySelectorAll('.ffi-sct-family').forEach(revealChosen);
        const again = box.querySelector(`.ffi-sct-${kind}[data-${kind}="${value}"]`);
        if (again) again.focus({ preventScroll: true });
      });
      seg.append(b);
    });
    return seg;
  }
  /* the chart as the shopper's own helper — asked the size they usually wear, over the sizes; a chest
     finder folded under them; the full table behind its button — unless the server's answer already set sizes beside the garment or gave one: that view
     keeps the whole table in sight and asks for nothing */
  const asHelper = () => !item.compared && !item.markSize;
  const brandOf = () => (item.product && (item.product.recordBrand || item.product.brandSaid)) || null;
  /* one heading: whose guide it is and, when it is the only one, the guide's published title without
     the words the heading already says ("Gender Neutral (Men's Based) Size Chart"); else that it is
     body measurements, so an untitled chart still says what it measures */
  function guideHeading(tables) {
    const brand = brandOf();
    let name = tables.length === 1 ? String(tables[0].title || '').replace(/\s*\bsize\s+(?:chart|guide)\s*$/i, '').trim() : '';
    if (brand && name.toLowerCase().startsWith(`${brand.toLowerCase()} `)) name = name.slice(brand.length).trim();
    return `${brand ? `${brand} ` : ''}Size Guide · ${name || 'Body measurements'}`;
  }
  /* the question over the sizes: the brand's garment as the item is known (its type, in the plural), the
     brand alone when its type isn't known. The answer is the shopper's: no size is chosen for them */
  const TYPE_PLURALS = { hoodies: 'hoodies', sweatshirts: 'sweatshirts', tshirts: 'T-shirts' };
  function usualSizeAsk() {
    const what = [brandOf(), TYPE_PLURALS[item.type]].filter(Boolean).join(' ');
    return `What size do you usually wear${what ? ` in ${what}` : ''}?`;
  }
  /* a size's label without its cut: "M" and "M Tall" are the same size in the two views */
  const withoutCut = (size) => size.replace(/\b(?:tall|reg(?:ular)?)\b/ig, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
  function showCut(cut) {
    item.bodyCut = cut;
    /* the size inspected stays, as its column in the view now shown; one this view doesn't publish is let go */
    bodyTables().forEach((t, n) => {
      const was = item.bodySel && item.bodySel[n];
      const sizes = bodyView(t).sizes;
      if (!was || sizes.includes(was)) return;
      selectSize(n, sizes.find((sz) => withoutCut(sz) === withoutCut(was)) || null, item.bodyAuto[n]);
    });
  }
  function bodySizeChart() {
    const tables = bodyTables();
    const units = bodyUnits();
    if (!UNITS.includes(item.bodyUnit) || !units.length) item.bodyUnit = units[0] || null;
    if (!CUTS.includes(item.bodyCut)) item.bodyCut = 'regular';
    const shown = item.bodyUnit;
    const wrap = el('section', 'ffi-sct');
    wrap.id = 'ffi-sct';
    wrap.setAttribute('aria-labelledby', 'ffi-sct-title');
    const head = el('div', 'ffi-sct-head');
    const h = el('h4', 'ffi-sct-title', guideHeading(tables));
    h.id = 'ffi-sct-title';
    const controls = el('div', 'ffi-sct-controls');
    /* Regular | Tall, only where a chart publishes both */
    if (tables.some((t) => hasCuts(bodyModel(t).sizes))) {
      controls.append(segmented('cut', 'Fit type', CUTS.map((c) => [c, CUT_NAME[c]]), item.bodyCut, showCut));
    }
    if (units.length) controls.append(segmented('unit', 'Units', UNITS.map((u) => [u, u, UNIT_NAME[u]]), shown, (u) => { item.bodyUnit = u; chestInUnit(u); }));
    head.append(h);
    if (controls.childNodes.length) head.append(controls);
    wrap.append(head);
    /* the product's store page is in the item's header (identityOf): one per item */
    if (asHelper()) {
      const ask = el('p', 'ffi-sct-ask', usualSizeAsk());
      ask.id = 'ffi-sct-ask';
      wrap.append(ask);
    }
    tables.forEach((t, n) => wrap.append(bodyFamily(t, n, shown, tables.length > 1)));
    return wrap;
  }

  /* ---------- one chart family: its size selector, summary, table and notes ----------
     A size is picked by the shopper, from a pill, or by the chest they gave when one published range
     alone holds it (followChest) — never because of the garment they own. Its published values come
     right under the pills, the chest finder after them, folded. The table's headings are plain labels. The size's whole column is marked, its published values said in a short summary (the values the table
     shows, in the unit shown), and, where the shopper's fit profile already holds a body
     measurement the guide publishes a readable range for, whether it falls inside that range. The
     full table waits behind its button (asHelper). Inspection only: the selection lives on the item for redraws, fires no item change, sets no
     source, asks the server nothing. */
  const pickedByChest = (n) => Boolean(item.bodyAuto && item.bodyAuto[n]);
  const selectedIn = (n) => (item && item.bodySel && typeof item.bodySel[n] === 'string' && (asHelper() || !pickedByChest(n)) ? item.bodySel[n] : null);
  function selectSize(n, size, byChest) {
    if (!item.bodySel) { item.bodySel = {}; item.bodyAuto = {}; }
    if (size) { item.bodySel[n] = size; item.bodyAuto[n] = Boolean(byChest); } else { delete item.bodySel[n]; delete item.bodyAuto[n]; }
  }
  function bodyFamily(t, n, shown, named) {
    const model = bodyView(t);
    const helper = asHelper();
    const finds = helper && offersChest(t, model);
    if (finds) followChest(t, model, n, false);
    const chosen = model.sizes.includes(selectedIn(n)) ? selectedIn(n) : null;
    const fam = el('div', 'ffi-sct-family');
    fam.dataset.chart = String(n);
    /* several families: each named as the guide names it (one alone is named by the heading) */
    if (named && t.title) fam.append(el('p', 'ffi-sct-name', String(t.title)));
    /* a size stays chosen until another is, or until its cut is no longer shown */
    const pick = (size) => { selectSize(n, size, false); redrawFamily(n, size); };
    /* the sizes as pills, in the guide's own order and words */
    const pills = el('div', 'ffi-sct-pills');
    pills.setAttribute('role', 'group');
    pills.setAttribute('aria-label', `Choose a size to inspect${t.title ? ` in ${t.title}` : ''}`);
    if (helper) pills.setAttribute('aria-describedby', 'ffi-sct-ask');
    model.sizes.forEach((sz) => {
      const b = el('button', 'ffi-sct-pill', sz);
      b.type = 'button';
      b.dataset.size = sz;
      b.setAttribute('aria-pressed', String(sz === chosen));
      b.addEventListener('click', () => pick(sz));
      pills.append(b);
    });
    fam.append(pills);
    const scroll = el('div', 'ffi-sct-scroll');
    scroll.tabIndex = 0;
    scroll.setAttribute('role', 'region');
    scroll.setAttribute('aria-label', `${t.title || 'Body-size guide'}, scrolls sideways`);
    const table = el('table', 'ffi-sct-table');
    const thead = el('thead');
    const hr = el('tr');
    const corner = el('th', 'ffi-sct-corner', 'Size');
    corner.scope = 'col';
    hr.append(corner);
    model.sizes.forEach((sz) => {
      const th = el('th', null, sz);
      th.scope = 'col';
      th.dataset.size = sz;
      if (sz === chosen) { th.classList.add('is-selected'); th.setAttribute('aria-current', 'true'); }
      hr.append(th);
    });
    thead.append(hr);
    const tbody = el('tbody');
    const hows = new Set();
    /* a row the guide publishes only in the other unit: converted, and said so */
    const converts = (r) => Boolean(shown) && Object.keys(r.cols).length > 0 && r.cols[shown] === undefined;
    const shownCell = (r, sz) => {
      const c = shown ? bodyCell(model, r, sz, shown) : { text: model.cell(sz, r.plain !== null ? r.plain : Object.values(r.cols)[0]) || '—', how: 'published' };
      if (c.how === 'missing') c.text = '—';
      return c;
    };
    model.rows.forEach((r) => {
      const tr = el('tr');
      const th = el('th', null, r.label);
      th.scope = 'row';
      tr.append(th);
      model.sizes.forEach((sz) => {
        const c = shownCell(r, sz);
        const td = el('td', null, c.text);
        td.dataset.how = c.how;
        td.dataset.size = sz;
        if (sz === chosen) td.classList.add('is-selected');
        if (c.how === 'as-published') td.append(el('span', 'ffi-sct-mark', '*'));
        hows.add(c.how);
        tr.append(td);
      });
      if (converts(r)) tr.dataset.converted = 'true';
      tbody.append(tr);
    });
    table.append(thead, tbody);
    scroll.append(table);
    /* what is being inspected: an instruction until a size is chosen, then its published values */
    if (!chosen) fam.append(el('p', 'ffi-sct-hint', 'Choose a size to inspect its measurements.'));
    if (chosen) {
      const sum = el('div', 'ffi-sct-sel');
      sum.setAttribute('aria-live', 'polite');
      sum.append(...inspected(t, model, n, chosen, shown, shownCell));
      /* the saved chest too, as the finder that says where it falls is folded — until another is typed there */
      const typed = finds && Boolean(item.chestCheck && item.chestCheck.edited);
      profileNotes(t, model, chosen, shown).filter((x) => !typed || x.dim !== 'chest').forEach((x) => {
        const p = el('p', 'ffi-sct-fit', x.words);
        p.dataset.dim = x.dim;
        p.dataset.within = String(x.within);
        sum.append(p);
      });
      fam.append(sum);
    }
    if (finds) fam.append(chestFinder(t, model, n, shown));
    /* the whole table, behind its own button: shown or hidden where it stands, nothing drawn again */
    const region = el('div', 'ffi-sct-full');
    region.id = `ffi-sct-full-${n}`;
    region.append(scroll);
    if (hows.has('as-published')) region.append(el('p', 'ffi-sct-unit-note ffi-sct-asis', '* Shown as published: this value can’t be converted.'));
    if (helper) {
      const isOpen = () => Boolean(item.tableOpen && item.tableOpen[n]);
      const toggle = el('button', 'link-btn ffi-sct-toggle');
      toggle.type = 'button';
      toggle.id = `${region.id}-toggle`;
      toggle.setAttribute('aria-controls', region.id);
      const sync = () => {
        region.hidden = !isOpen();
        toggle.textContent = isOpen() ? 'Hide full size table' : 'View full size table';
        toggle.setAttribute('aria-expanded', String(isOpen()));
      };
      toggle.addEventListener('click', () => {
        item.tableOpen = Object.assign({}, item.tableOpen, { [n]: !isOpen() });
        sync();
        if (isOpen()) revealChosen(fam);
      });
      sync();
      fam.append(toggle);
    }
    fam.append(region);
    /* how the unit shown was reached, said under the table and in view without it */
    const withUnit = model.rows.filter((r) => Object.keys(r.cols).length);
    const conv = withUnit.filter(converts);
    const how = shown ? `converted from ${UNIT_NAME[shown === 'in' ? 'cm' : 'in']} (1 in = 2.54 cm, rounded to 0.1) — not published in ${UNIT_NAME[shown]}` : '';
    const sayUnit = !shown || !withUnit.length ? 'Unit not stated by the guide · shown as published'
      : !conv.length ? `${shown} · as published`
        : conv.length === withUnit.length ? `${shown} · ${how}`
          : `${shown} · ${conv.map((r) => r.label).join(', ')} ${how}; the rest as published`;
    const note = el('p', 'ffi-sct-unit-note', sayUnit);
    note.dataset.converted = String(conv.length > 0);
    fam.append(note);
    return fam;
  }
  /* the size inspected: its name, whose guide says so, the equivalent sizes it gives, then one line per
     measurement — only what the guide publishes for that size, a blank cell left out. Information
     only: never a recommendation, an estimate or a match */
  const EQUIVALENT = /^(.+?)\s+equivalent(?:\s+size)?$/i;
  const SIZE_ROW = /\b(?:size|equivalent|eu|uk|us|fr|it|jp|cn)\b/i;
  const isEquivalent = (t, r) => r.plain !== null && !Object.keys(r.cols).length
    && (Array.isArray(t.kinds) && t.kinds[r.plain] ? t.kinds[r.plain] === 'size-equivalent' : SIZE_ROW.test(r.label));
  function inspected(t, model, n, size, shown, shownCell) {
    const said = model.rows.map((r) => ({ r, c: shownCell(r, size) })).filter((x) => x.c.how !== 'missing' && x.c.text !== '—');
    const title = el('p', 'ffi-sct-sel-title', `Inspecting Size ${size}`);
    title.id = `ffi-sct-sel-${n}`;
    const out = [title];
    const same = said.filter((x) => isEquivalent(t, x.r));
    if (same.length < said.length) {
      const brand = brandOf();
      out.push(el('p', 'ffi-sct-sel-from', `${brand ? `${brand}’s` : 'This'} guide lists these body measurements for Size ${size}.`));
    }
    if (same.length) {
      out.push(el('p', 'ffi-sct-sel-equiv', same.map((x) => {
        const m = EQUIVALENT.exec(x.r.label);
        return `${m ? `${m[1]} equivalent` : x.r.label}: ${x.c.text}`;
      }).join(' · ')));
    }
    const rows = said.filter((x) => !same.includes(x));
    if (!rows.length) return out;
    /* a plain range's dash drawn one way, its numbers as published; a unit only after a plain number or
       range in a measured row, never after a value that says its own or one shown as published */
    const words = (r, c) => {
      const got = numbersOf(c.text);
      const range = got && got.values.length === 2 ? c.text.replace(/\s*(?:-|–|—|to)\s*/i, '–') : c.text;
      const unit = Object.keys(r.cols).length && shown && c.how !== 'as-published' && got && !got.said ? ` ${shown}` : '';
      return `${range}${unit}${c.how === 'converted' ? ' (converted)' : ''}`;
    };
    const single = rows.some((x) => { const got = numbersOf(x.c.text); return got && got.values.length === 1; });
    const table = el('table', 'ffi-sct-sel-table');
    table.setAttribute('aria-labelledby', title.id);
    const hr = el('tr');
    ['Measurement', single ? 'Published value' : 'Published range'].forEach((w) => { const th = el('th', null, w); th.scope = 'col'; hr.append(th); });
    const thead = el('thead');
    thead.append(hr);
    const tbody = el('tbody');
    rows.forEach((x) => {
      const tr = el('tr');
      const th = el('th', null, x.r.label);
      th.scope = 'row';
      tr.append(th, el('td', null, words(x.r, x.c)));
      tbody.append(tr);
    });
    table.append(thead, tbody);
    out.push(table);
    return out;
  }
  /* the chosen column brought into view inside its own scroller (never the page), clear of the
     sticky first column. The pills wrap, so each is always in view */
  function revealChosen(fam) {
    const sc = fam.querySelector('.ffi-sct-scroll');
    const th = fam.querySelector('thead th.is-selected');
    if (sc && th) {
      const stuck = fam.querySelector('.ffi-sct-corner');
      const left = th.offsetLeft - (stuck ? stuck.offsetWidth : 0);
      const right = th.offsetLeft + th.offsetWidth - sc.clientWidth;
      if (sc.scrollLeft > left) sc.scrollLeft = left;
      else if (sc.scrollLeft < right) sc.scrollLeft = right;
    }
  }
  /* one family drawn again in place: its table's scroll position kept, the chosen column shown, focus
     back on the pill used. The chest finder itself is never replaced, only what is around it, so it stays
     open or folded, typing keeps its focus and caret and its result stays one live region. The rest of the card is untouched */
  function redrawFamily(n, focusSize) {
    const old = box.querySelector(`.ffi-sct-family[data-chart="${n}"]`);
    const tables = bodyTables();
    const t = tables[n];
    if (!old || !t) return;
    const at = old.contains(doc.activeElement) ? doc.activeElement : null;
    const back = focusSize || (at && at.classList.contains('ffi-sct-pill') ? at.dataset.size : null);
    const backId = !back && at ? at.id : null;
    const scrolled = old.querySelector('.ffi-sct-scroll').scrollLeft;
    const fresh = bodyFamily(t, n, item.bodyUnit, tables.length > 1);
    const kept = old.querySelector('.ffi-chest');
    const drawn = fresh.querySelector('.ffi-chest');
    let fam = fresh;
    if (kept && drawn) {
      fam = old;
      [...old.childNodes].forEach((x) => { if (x !== kept) x.remove(); });
      const nodes = [...fresh.childNodes];
      kept.before(...nodes.slice(0, nodes.indexOf(drawn)));
      kept.after(...nodes.slice(nodes.indexOf(drawn) + 1));
      const input = kept.querySelector('.ffi-chest-input');
      if (input.value !== item.chestCheck.text) input.value = item.chestCheck.text;
      drawChestResult(kept.querySelector('.ffi-chest-result'), t, bodyView(t), n);
    } else old.replaceWith(fresh);
    fam.querySelector('.ffi-sct-scroll').scrollLeft = scrolled;
    revealChosen(fam);
    if (item.markSize) markSize(item.markSize);
    const again = back ? fam.querySelector(`.ffi-sct-pill[data-size="${CSS.escape(back)}"]`) : backId ? doc.getElementById(backId) : null;
    if (again && again !== doc.activeElement) again.focus({ preventScroll: true });
  }

  /* ---------- the shopper's saved body measurements, beside a chosen size: information only ----------
     Read from the fit profile Find Fit already loaded (FindFitReference.savedProfile: the
     shopper's own, server-kept; never the device's storage, never another request), and only
     its top-level body measurements — never a saved garment's. A note is said only for a
     dimension the guide publishes as a readable range (a low and a high end) for that size, in
     a unit the guide itself publishes: the profile's own unit where it can, else the other with
     1 in = 2.54 cm exactly, nothing rounded before the check. A single value, an open-ended or
     worded cell, a converted cell, or a missing or implausible measurement says nothing. Never a
     recommendation: whether one number falls inside one published range, and no more. */
  const PROFILE_DIMS = ['chest', 'waist', 'hip', 'height'];
  const DIM_WORDS = { chest: 'chest', waist: 'waist', hip: 'hip', height: 'height' };
  function savedBody() {
    const R = global.FindFitReference;
    let p = null;
    try { p = R && typeof R.savedProfile === 'function' ? R.savedProfile() : null; } catch (err) { p = null; }
    const m = p && p.measurements && typeof p.measurements === 'object' ? p.measurements : null;
    if (!m || !UNITS.includes(m.unit)) return null;
    const S = global.FitProfileSchema;
    const out = {};
    PROFILE_DIMS.forEach((d) => {
      const v = m[d];
      if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) return;
      const range = S && typeof S.rangeOf === 'function' ? S.rangeOf(d, m.unit) : null;
      if (range && (v < range[0] || v > range[1])) return;
      out[d] = v;
    });
    return Object.keys(out).length ? { unit: m.unit, values: out } : null;
  }
  /* which body dimension a row is: the record's own, else its heading's */
  function rowDim(t, r) {
    const idx = Object.values(r.cols);
    const named = idx.map((i) => (Array.isArray(t.dims) ? t.dims[i] : null)).find((d) => PROFILE_DIMS.includes(d));
    if (named) return named;
    if (!idx.length) return null;
    return /^(chest|bust|chest\/bust)\b/i.test(r.label) ? 'chest' : /^waist\b/i.test(r.label) ? 'waist' : /\bhips?\b/i.test(r.label) ? 'hip' : /^height\b/i.test(r.label) ? 'height' : null;
  }
  const fmtVal = (n) => String(Math.round(n * 10) / 10);
  /* a row's published range for one size: a low and a high end, in a unit the guide itself
     publishes for that row, tried in the order given. A single value, an open-ended or worded
     cell, a cell whose own unit disagrees with its column, or a row with no unit is no range */
  function publishedRange(model, r, size, order) {
    let range = null;
    order.filter((u) => r.cols[u] !== undefined).some((u) => {
      const text = model.cell(size, r.cols[u]);
      const got = text === null ? null : numbersOf(text);
      if (!got || got.values.length !== 2 || (got.said && got.said !== u) || !(got.values[0] < got.values[1])) return false;
      range = { lo: got.values[0], hi: got.values[1], unit: u };
      return true;
    });
    return range;
  }
  const otherUnit = (u) => (u === 'in' ? 'cm' : 'in');
  function profileNotes(t, model, size, shown) {
    const mine = savedBody();
    if (!mine) return [];
    const notes = [];
    model.rows.forEach((r) => {
      const dim = rowDim(t, r);
      if (!dim || mine.values[dim] === undefined || notes.some((x) => x.dim === dim)) return;
      /* a published range only: the profile's own unit first, else the other */
      const range = publishedRange(model, r, size, [mine.unit, otherUnit(mine.unit)]);
      if (!range) return;
      const v = mine.values[dim];
      const inRangeUnit = range.unit === mine.unit ? v : convert(v, mine.unit);
      const within = inRangeUnit >= range.lo && inRangeUnit <= range.hi;
      const shownUnit = UNITS.includes(shown) ? shown : mine.unit;
      const said = shownUnit === mine.unit ? `${fmtVal(v)} ${mine.unit}` : `${fmtVal(convert(v, mine.unit))} ${shownUnit}`;
      notes.push({ dim, within, words: `Your saved ${DIM_WORDS[dim]} measurement (${said}) is ${within ? 'within' : 'outside'} this size’s published body range.` });
    });
    return notes;
  }

  /* ---------- the shopper's chest: which published chest ranges it falls in ----------
     Folded under the sizes and the size inspected ("Know your chest measurement?"; open or folded stays
     with the item), for a guide family that publishes a readable chest range (a low and a high end) for
     at least one size; never for single values (Carhartt). One number, in the card's own in | cm unit —
     the saved profile's chest to start with, when there is one — checked as it is typed against the
     ranges of the sizes in view with publishedRange: the same reading as the saved-profile notes,
     both ends inclusive, 1 in = 2.54 cm exactly, nothing rounded before the check, and always from the
     number and unit it was given in, so switching units never drifts or changes the answer. One range
     alone holding it: that size is inspected. Several (a shared end): each is offered, none chosen.
     Between, below or above the ranges: said so. Information only: nothing saved, nothing sent, no
     source, never ready — a body chest against a body range, never a fit of the garment */
  const chestRowOf = (t, model) => model.rows.find((r) => Object.keys(r.cols).length && rowDim(t, r) === 'chest') || null;
  function offersChest(t, model) {
    const row = chestRowOf(t, model);
    return Boolean(row) && model.sizes.some((sz) => publishedRange(model, row, sz, UNITS));
  }
  const plausibleChest = (u) => {
    const S = global.FitProfileSchema;
    return S && typeof S.rangeOf === 'function' ? S.rangeOf('chest', u) : null;
  };
  /* the chest given, as a number a body can be; null while there is none */
  function chestGiven(cc) {
    const v = cc.typed;
    if (!filled(cc.text) || typeof v !== 'number' || !Number.isFinite(v) || v <= 0) return null;
    const range = plausibleChest(cc.typedUnit);
    return range && (v < range[0] || v > range[1]) ? null : v;
  }
  const chestSaid = (v, from, to) => (from === to ? String(v) : round1(convert(v, from)));
  /* what the box holds: the saved profile's chest until the shopper types their own */
  function chestState(shown) {
    if (!item.chestCheck) item.chestCheck = { text: '', typed: null, typedUnit: null, edited: false };
    const cc = item.chestCheck;
    if (cc.edited) return cc;
    const mine = savedBody();
    const v = mine ? mine.values.chest : undefined;
    return Object.assign(cc, v === undefined ? { text: '', typed: null, typedUnit: null } : { text: chestSaid(v, mine.unit, shown), typed: v, typedUnit: mine.unit });
  }
  /* the unit switched: the same chest said in the other unit. A number that was no chest in the old
     unit (99 in) is nothing to convert: it stays as typed, read in the unit now chosen */
  function chestInUnit(u) {
    const cc = item.chestCheck;
    if (!cc || !cc.edited) return;
    const v = chestGiven(cc);
    if (v === null) cc.typedUnit = u;
    else cc.text = chestSaid(v, cc.typedUnit, u);
  }
  /* where the chest given falls among the ranges in view: { state, sizes: [{ size, range }], unit } —
     'one' or 'several' ranges hold it, 'between' two, 'below' or 'above' them all. Said in the unit
     shown; where the guide's own figures in that unit are rounded past this chest (41 in is 104.1 cm,
     its M ends at 41 in and at 104 cm), in the unit it was given in */
  function chestLookup(t, model, shown) {
    const cc = item.chestCheck;
    const v = cc ? chestGiven(cc) : null;
    const row = chestRowOf(t, model);
    if (v === null || !row) return null;
    const u = cc.typedUnit;
    const at = (rg) => { const x = rg.unit === u ? v : convert(v, u); return x < rg.lo ? -1 : x > rg.hi ? 1 : 0; };
    const all = model.sizes.map((size) => ({ size, range: publishedRange(model, row, size, [u, otherUnit(u)]) })).filter((x) => x.range);
    if (!all.length) return null;
    const end = (x, k) => (x.range.unit === u ? x.range[k] : convert(x.range[k], x.range.unit));
    const matches = all.filter((x) => at(x.range) === 0);
    const under = all.filter((x) => at(x.range) === 1).reduce((a, x) => (a && end(a, 'hi') >= end(x, 'hi') ? a : x), null);
    const over = all.filter((x) => at(x.range) === -1).reduce((a, x) => (a && end(a, 'lo') <= end(x, 'lo') ? a : x), null);
    const state = matches.length === 1 ? 'one' : matches.length ? 'several' : under && over ? 'between' : over ? 'below' : 'above';
    const sizes = matches.length ? matches : [under, over].filter(Boolean);
    const inShown = sizes.map((x) => ({ size: x.size, range: publishedRange(model, row, x.size, [shown, otherUnit(shown)]) }));
    return inShown.every((x, i) => at(x.range) === at(sizes[i].range)) ? { state, sizes: inShown, unit: shown } : { state, sizes, unit: u };
  }
  /* the one size the chest falls in is the size inspected. A size the shopper picked themselves stays
     until they give another chest; one picked here goes when the chest no longer says it */
  function followChest(t, model, n, typed) {
    const had = item.bodySel && item.bodySel[n];
    const own = Boolean(had) && !pickedByChest(n);
    if (own && !typed) return;
    chestState(item.bodyUnit);
    const got = chestLookup(t, model, item.bodyUnit);
    const only = got && got.state === 'one' ? got.sizes[0].size : null;
    if (only && only !== had) selectSize(n, only, true);
    else if (!only && !own) selectSize(n, null);
  }
  const plainNum = (x) => String(Math.round(x * 1000) / 1000);
  const rangeSaid = (rg) => `${plainNum(rg.lo)}–${plainNum(rg.hi)} ${rg.unit}`;
  function chestWords(got, model) {
    const cc = item.chestCheck;
    const brand = brandOf();
    const whose = brand ? `${brand}’s` : 'this guide’s';
    const [a, b] = got.sizes;
    /* a guide in one unit only: its ranges are said as published, the chest in that unit too */
    const other = a.range.unit !== got.unit ? ` (${chestSaid(cc.typed, cc.typedUnit, a.range.unit)} ${a.range.unit})` : '';
    const mine = `Your ${cc.edited ? '' : 'saved '}${chestSaid(cc.typed, cc.typedUnit, got.unit)} ${got.unit} chest${other}`;
    const ranges = `published ${model.split ? `${CUT_NAME[item.bodyCut]} ` : ''}size ranges`;
    if (got.state === 'one') return `${mine} falls within ${whose} published Size ${a.size} range (${rangeSaid(a.range)}).`;
    if (got.state === 'several') return `${mine} falls within more than one of ${whose} ${ranges}. Choose one to inspect:`;
    if (got.state === 'between') return `${mine} falls between ${whose} published ranges for Size ${a.size} (${rangeSaid(a.range)}) and Size ${b.size} (${rangeSaid(b.range)}).`;
    if (got.state === 'below') return `${mine} is below ${whose} ${ranges}, which start at ${plainNum(a.range.lo)} ${a.range.unit} (Size ${a.size}).`;
    return `${mine} is above ${whose} ${ranges}, which end at ${plainNum(a.range.hi)} ${a.range.unit} (Size ${a.size}).`;
  }
  function drawChestResult(out, t, model, n) {
    const cc = item.chestCheck;
    const got = chestLookup(t, model, item.bodyUnit);
    out.replaceChildren();
    out.hidden = !filled(cc.text);
    out.dataset.state = out.hidden ? 'empty' : got ? got.state : 'invalid';
    if (out.hidden) return;
    if (!got) {
      const number = typeof cc.typed === 'number' && Number.isFinite(cc.typed) && cc.typed > 0;
      const range = number ? plausibleChest(cc.typedUnit) : null;
      out.append(el('p', null, chestGiven(cc) !== null ? 'This guide publishes no readable chest range for these sizes.'
        : range ? `Enter a body chest measurement between ${range[0]} and ${range[1]} ${cc.typedUnit}.` : 'Enter your chest measurement as a number, like 39 or 99.'));
      return;
    }
    out.append(el('p', null, chestWords(got, model)));
    /* every size that holds it, in the guide's order, none ranked: offered unless the one is already inspected */
    const chosen = selectedIn(n);
    if (got.state !== 'several' && !(got.state === 'one' && got.sizes[0].size !== chosen)) return;
    const options = el('div', 'ffi-chest-options');
    options.setAttribute('role', 'group');
    options.setAttribute('aria-label', 'Sizes whose published chest range includes your measurement');
    got.sizes.forEach((x) => {
      const b = el('button', 'ffi-sct-pill ffi-chest-match', `${x.size} · ${rangeSaid(x.range)}`);
      b.type = 'button';
      b.dataset.match = x.size;
      b.setAttribute('aria-pressed', String(x.size === chosen));
      b.addEventListener('click', () => { selectSize(n, x.size, false); redrawFamily(n, x.size); });
      options.append(b);
    });
    out.append(options);
  }
  function chestFinder(t, model, n, shown) {
    const cc = chestState(shown);
    const id = `ffi-chest-in-${n}`;
    const wrap = el('details', 'ffi-chest');
    wrap.open = Boolean(item.chestOpen && item.chestOpen[n]);
    const mine = item;
    wrap.addEventListener('toggle', () => { mine.chestOpen = Object.assign({}, mine.chestOpen, { [n]: wrap.open }); });
    const body = el('div', 'ffi-chest-body');
    const label = el('label', 'ffi-chest-label', 'Enter your chest measurement');
    label.htmlFor = id;
    const help = el('p', 'ffi-chest-help', 'Measure around the fullest part of your chest.');
    help.id = `${id}-help`;
    const line = el('div', 'ffi-chest-row');
    const input = el('input', 'profile-input ffi-chest-input');
    input.id = id;
    input.type = 'text';
    input.inputMode = 'decimal';
    input.autocomplete = 'off';
    input.value = cc.text;
    const unit = el('span', 'ffi-chest-in', shown);
    unit.id = `${id}-unit`;
    input.setAttribute('aria-describedby', `${unit.id} ${help.id} ${id}-result`);
    input.addEventListener('input', () => {
      const text = input.value;
      const num = /^\s*\d+(?:[.,]\d*)?\s*$/.test(text) ? Number(text.trim().replace(',', '.')) : NaN;
      Object.assign(item.chestCheck, { text, typed: num, typedUnit: item.bodyUnit, edited: true });
      bodyTables().forEach((x, i) => {
        const m = bodyView(x);
        if (!offersChest(x, m)) return;
        followChest(x, m, i, true);
        redrawFamily(i);
      });
    });
    /* Enter never submits the page's form: there is nothing to compare here */
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') e.preventDefault(); });
    line.append(input, unit);
    const out = el('div', 'ffi-chest-result');
    out.id = `${id}-result`;
    out.setAttribute('aria-live', 'polite');
    body.append(label, help, line, out);
    wrap.append(el('summary', 'ffi-chest-summary', 'Know your chest measurement?'), body);
    drawChestResult(out, t, model, n);
    return wrap;
  }

  /* whether the guide publishes body-chest ranges or single values (assets/body-chest-lookup.js):
     only to say so in the card's one sentence. Nothing is matched against the shopper's chest */
  const Chest = global.FyndBodyChest || null;
  function chestTablesOf() {
    if (!Chest || !item || !item.bodyChart) return [];
    try { return Chest.chestTables(item.bodyChart.charts); } catch (err) { return []; }
  }

  /* The shopper's own garment is named once, above the item, by step 2's own line ("Comparing
     against: …", find-fit-manual.js drawAgainst, with its Change): the item's card doesn't
     repeat it. */
  function syncReference() {
    if (box.hidden || state === 'loading') return;
    /* the fit profile read (or let go) after a body guide was drawn: its chest finder and notes follow */
    if (state === 'body-only' && item) bodyTables().forEach((t, n) => redrawFamily(n));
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
  /* How each column the chart doesn't explain is measured, as the shopper reads it in the retailer's
     own chart or how-to-measure guide: one choice per column, none chosen for them (only their own
     earlier answer, shown again), "The guide doesn't say" always there. Use these reads the chart
     again with the answers (applyMethods); nothing is compared before then */
  const GUIDE_SILENT = 'The guide doesn’t say';
  function methodRows() {
    const wrap = el('div', 'ffi-methods');
    wrap.id = 'ffi-methods';
    const asks = item.methodsAsk || [];
    const answers = {};
    const all = () => asks.every((a) => choiceOf(a.dim, answers[a.dim]));
    const use = el('button', 'btn btn-primary ffi-methods-use', 'Use these');
    use.type = 'button';
    use.id = 'ffi-methods-use';
    asks.forEach((a) => {
      const id = `ffi-method-${a.dim}`;
      const row = el('div', 'ffi-type ffi-method');
      const label = el('label', 'profile-label', `How is “${a.header}” measured?`);
      label.htmlFor = id;
      const s = el('select', 'profile-input profile-select');
      s.id = id;
      s.dataset.dim = a.dim;
      [['', 'Choose…']].concat(Candidate.METHODS[a.dim].map((m) => [m.id, m.id === 'not-stated' ? GUIDE_SILENT : m.label]))
        .forEach(([v, t]) => { const o = el('option', null, t); o.value = v; s.append(o); });
      s.value = a.choice || '';
      answers[a.dim] = a.choice || '';
      s.addEventListener('change', () => {
        answers[a.dim] = s.value;
        /* kept on the item as the shopper's own, so a visit to the fit profile and back keeps it */
        a.choice = choiceOf(a.dim, s.value);
        use.disabled = !all();
        remember();
      });
      const w = el('span', 'select-wrap');
      w.append(s);
      row.append(label, w);
      wrap.append(row);
    });
    use.disabled = !all();
    use.addEventListener('click', () => { if (!all()) return; metrics.manualInput('ffi-methods'); applyMethods(Object.assign({}, answers)); });
    const actions = el('div', 'ffi-card-actions');
    actions.append(use);
    wrap.append(actions);
    return wrap;
  }
  /* said wherever the shopper's own answers set how the chart is measured: theirs, never Fynd's */
  const METHODS_BY_SHOPPER = 'Measurement methods selected by you from the retailer’s information. Not independently verified by Fynd.';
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
  /* said in the shopper's words: where the numbers come from and whether Fynd has checked them —
     never the catalogue's own words for a record's state */
  const PROVENANCE = {
    'approved-record': 'Measurements checked by Fynd',
    /* a record no person has checked yet: where it came from when the record establishes it
       (recordWords), else who published it — its meaning one click away (UNVERIFIED_HELP) */
    record: 'Published size information',
    list: 'From Fynd’s list — not verified',
    listing: 'From a shop listing — not verified',
    /* the same words on step 1's card for a link (assets/product-preview.js TRUST) */
    link: Preview ? Preview.TRUST : 'From external link · Not verified',
    /* a chart the shopper brought: read by the extension from the page open in their browser, or pasted */
    extension: 'Shopper-imported chart — not verified by Fynd',
    paste: 'Shopper-imported chart — pasted by you, not verified by Fynd',
    /* a product sent by the extension with no chart: its name, brand and photo as its own page gave them */
    page: 'Read from the product page in your browser — not verified by Fynd'
  };
  const UNVERIFIED_HELP = 'This is the size information the brand publishes for this product, as Fynd copied it. Fynd hasn’t yet checked it against the brand’s own page, so it shows it as published, and a size worked out from it is preliminary, not verified.';
  /* a record's label: its source only as the server's answer establishes it (chartSourceOf), with
     the record's own brand — never from a brand name alone, never a product page called a size guide */
  function recordWords(p) {
    if (p.recordBrand && p.chartSource === 'product-page') return `From ${p.recordBrand}’s product page`;
    if (p.recordBrand && p.chartSource === 'size-guide') return `From ${p.recordBrand}’s body-size guide`;
    return p.recordBrand ? `Published by ${p.recordBrand}` : PROVENANCE.record;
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
  /* the product's own store page (productPageOf: never a shop's home page), opened in a new tab;
     none without one. Drawn once per card: in the identity line, or a body-size guide's actions */
  function storeLink(p, cls) {
    if (!p || !p.store) return null;
    const a = el('a', cls, 'View on store');
    a.href = p.store;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    return a;
  }
  function identityOf(given) {
    /* the item shown, or the provisional one drawn from a link while its lookup is on its way */
    const it = given || item;
    const p = it.product;
    const wrap = el('div', 'ffi-id');
    if (p.provenance === 'link') wrap.dataset.preview = 'link';
    const media = el('div', 'ffi-media');
    /* no photo: a garment's outline, with its kind when known — the kind of the item this card
       was drawn for: a photo can fail after the shopper has moved on (item is null while the
       next link loads, or another item) */
    const kind = it.type;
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
    /* a link's card names where it is sold and its site, as step 1's does (FyndProductPreview.where) */
    if (p.provenance === 'link' && Preview && (p.retailer || p.host)) meta.push(`at ${Preview.where({ retailer: p.retailer, sourceDomain: p.host })}`);
    else if (p.retailer && (!p.brand || p.retailer.toLowerCase() !== p.brand.toLowerCase())) meta.push(`at ${p.retailer}`);
    const category = it.type ? TYPE_WORDS[it.type] : p.category;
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
      const [b, text] = info('ffi-unverified-help', 'About this size information', UNVERIFIED_HELP);
      line.append(doc.createTextNode(' '), b);
      prov.setAttribute('aria-describedby', 'ffi-unverified-help');
      help = text;
    }
    /* the product's store page, once, in the header */
    const a = storeLink(p, 'guide-link ffi-store');
    if (a) line.append(doc.createTextNode(' · '), a);
    text.append(line);
    if (help) text.append(help);
    /* named by the shopper, not identified: said under its name */
    if (p.named === 'shopper') text.append(el('p', 'ffr-hint ffi-named', 'Named by you — Fynd hasn’t identified this product.'));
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
    /* only when there is no guide to draw, whose own heading would name it: why it can't be set beside
       the garment is said once, in the result (find-fit-manual.js) */
    if (state === 'body-only') return 'Body-size chart';
    if (state === 'incomplete' && item.methodsAsk) return 'The chart says these are the garment’s own measurements, but not how each one is taken. Choose what the retailer’s chart or its how-to-measure guide says — Fynd won’t guess. Any the guide doesn’t give are left out of the comparison.';
    if (state === 'incomplete' && item.importedFrom === 'paste') return 'Fynd read the chart you pasted, but can’t compare it reliably:';
    if (state === 'incomplete') return 'Fynd found a chart for this product, but can’t read it reliably enough to compare:';
    /* the server's note leads with its reason (api/_sizing/chart.js REASONS) */
    const first = Array.isArray(item.note) ? item.note.find((t) => typeof t === 'string') : typeof item.note === 'string' ? item.note : null;
    return first || 'Fynd couldn’t get a size chart for this product from its server.';
  }
  /* a product the extension sent with no chart: why, as the extension said (its payload's chartAbsent),
     or the general words for a payload that doesn't say */
  const FROM_PAGE_SAYS = {
    unsaid: 'The Fynd extension read this product from its page in your browser, but found no size chart Find Fit can use. If the page has a size guide, open it and press the Fynd icon again.',
    'none-on-page': 'The Fynd extension read this product from its page in your browser and found no size table on it. If the page has a size guide, open it and press the Fynd icon again.',
    'guide-not-open': 'The Fynd extension read this product from its page in your browser. The page has a size guide that wasn’t open when it was read: open the size guide on the product page, then press the Fynd icon again.',
    'not-sendable': 'The Fynd extension found a size table on this product’s page, but not one Find Fit can compare with your garment: it measures the body, or doesn’t itself say that it measures the garment, or in which unit.',
    'several-charts': 'The Fynd extension found more than one size chart on this product’s page, and Fynd doesn’t choose between them for you. Pick the one you mean in the extension and press Use chart, then send it again — or copy that chart and paste it here.'
  };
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
    /* sent by the extension with no chart (Send to Find Fit), and Fynd holds none for its link: the
       extension already read its page, so the card says no chart came with it — never "tap the Fynd icon"
       as if nothing had been tried */
    const fromPage = state === 'unavailable' && item.product.provenance === 'page';
    const title = el('h3', 'ffi-card-title', state === 'body-only' ? (brand ? `${brand} body-size chart` : 'Body-size chart')
      : state === 'incomplete' && item.held ? `${item.product.recordBrand ? `${item.product.recordBrand}’s` : 'The brand’s'} published size chart`
        : state === 'incomplete' && item.methodsAsk ? 'How is this chart measured?'
        : state === 'incomplete' ? 'Size chart found, but it can’t be read reliably'
        : fromPage ? 'No size chart came with this product'
        : notFetched ? 'We don’t have this product’s size chart yet'
          : 'Size chart not yet captured');
    title.id = 'ffi-card-title';
    const reason = el('p', 'ffi-status ffi-card-reason', fromPage
      ? FROM_PAGE_SAYS[item.product.chartAbsent] || FROM_PAGE_SAYS.unsaid
      : notFetched
      ? (page ? 'Fynd doesn’t read this shop’s pages itself, so it has no size chart for this product yet.' : 'Fynd doesn’t hold this product’s size chart yet.')
      : reasonOf());
    reason.dataset.state = state;
    /* a body-size guide names itself (guideHeading), and is the whole card; a label only where there is none to draw */
    /* a record not yet checked: its title says so; why no size follows is said once, in the result */
    if (state === 'body-only') {
      if (bodyTables().length) card.removeAttribute('aria-labelledby');
      else { reason.id = 'ffi-card-title'; card.append(reason); }
    } else if (state === 'incomplete' && item.held) card.append(title); else card.append(title, reason);
    /* sizes are already set beside the garment above (showChart, compared): the whole chart waits behind
       one control, which names it — the same chart, drawn by the same renderer, once opened */
    const full = item.compared ? fullChart() : null;
    if (full) {
      card.removeAttribute('aria-labelledby');
      card.setAttribute('aria-label', full.name);
      card.dataset.folded = 'true';
      card.replaceChildren(...chartViewer(full.draw, full.id, full.label, [`View ${full.name}`, `Hide ${full.name}`]));
      return card;
    }
    /* a garment chart the shopper brought whose methods it doesn't state: the shopper's answers, one row
       per column, then Use these — and the product page, to read the retailer's own guide. Nothing else */
    if (state === 'incomplete' && item.methodsAsk && !item.held) {
      card.append(methodRows());
      if ((item.why || []).length) {
        const ul = el('ul', 'ffi-why');
        item.why.forEach((t) => ul.append(el('li', null, t)));
        card.append(ul);
      }
      if (page) {
        const site = new URL(page).hostname.replace(/^www\./, '');
        const line = el('p', 'ffi-card-alt');
        const open = el('a', 'guide-link ffi-open', `Open the product page on ${site} ↗`);
        open.href = page;
        open.target = '_blank';
        open.rel = 'noopener noreferrer';
        line.append(doc.createTextNode('Its size guide is there: '), open);
        card.append(line);
      }
      return card;
    }
    if (state === 'incomplete' && !item.held) {
      const ul = el('ul', 'ffi-why');
      (item.why || []).forEach((t) => ul.append(el('li', null, t)));
      card.append(ul);
      /* a pasted chart that doesn't itself say what it measures: the words copied with it are what
         Fynd reads (chart-paste.js), so the way on is to copy them too — never a guess */
      if (item.importedFrom === 'paste' && item.measuresUnsaid) {
        card.append(el('p', 'ffi-card-hint ffi-paste-hint', 'Copy the chart again together with its title and any “how to measure” notes beside it, then paste it here: Fynd reads those words to tell whether it measures the garment or the body. If the retailer doesn’t say, Fynd can’t compare it.'));
      }
    }
    /* the existing hand entry and the Paste Size Chart box, offered only where the page has them:
       Find Fit has the paste box (shopper-supplied, never verified) and no hand entry */
    const byHandButton = (cls, words) => {
      if (!manual) return null;
      const b = el('button', `${cls} ffi-by-hand`, words);
      b.type = 'button';
      b.addEventListener('click', () => openManual(true));
      return b;
    };
    /* the Paste Size Chart fallback, opened from here: a chart the shopper copies is compared as their own numbers */
    const pasteLine = (lead, words, cls) => {
      if (!$('ffi-chart-paste')) return null;
      const p = el('p', cls || 'ffi-card-alt ffi-card-paste');
      if (lead) p.append(doc.createTextNode(lead));
      const b = el('button', 'link-btn ffi-paste-chart', words);
      b.type = 'button';
      b.addEventListener('click', () => openChartPaste(true));
      p.append(b);
      return p;
    };
    /* one quiet line: the hand entry as a link-like button (hidden, with its line, once the hand entry is open) */
    const quiet = (lead, words) => {
      if (!manual) return null;
      const p = el('p', 'ffi-card-alt');
      if (lead) p.append(doc.createTextNode(lead));
      p.append(byHandButton('link-btn', words));
      p.hidden = Boolean(manual && manual.open);
      return p;
    };
    /* published, not yet checked by Fynd: the record's own chart, as published — its values, units,
       sizes, labels and stated methods, a body chart apart from a garment one — open from the start
       (the shopper can fold it), drawn in the shopper's words (SizeChart.render, shopper). Then the
       hand entry where the page has it (Find Fit has none), and no paste box (below). Nothing
       here compares: no `source`, so ready() stays false, and nothing is set beside the shopper's
       garment or turned into a difference */
    if (state === 'incomplete' && item.held) {
      /* no paste box here: the card shows Fynd's own unreviewed numbers, and a paste would bring them
         back as the shopper's own. Unreviewed stays unreviewed until a source audit approves it */
      const actions = el('div', 'ffi-card-actions ffi-stored-actions');
      if (item.storedChart) {
        const [toggle, region] = chartViewer(drawStored, 'ffi-stored-chart', STORED_LABEL, ['Show the published measurements', 'Hide the published measurements']);
        actions.append(toggle);
        card.append(region);
      }
      const byHand = byHandButton('btn btn-secondary', 'Enter measurements manually');
      if (byHand) { byHand.hidden = Boolean(manual && manual.open); actions.append(byHand); }
      if (actions.childNodes.length) card.append(actions);
      return card;
    }
    /* a body chart Fynd holds: information only — the guide itself, in view, and nothing after it.
       No action of its own: the paste box stays under the search, and nothing here compares */
    if (state === 'body-only') {
      if (bodyTables().length) card.append(bodySizeChart());
      return card;
    }
    if (page) {
      /* the product's own page, named by its own address (never a shop's home page: productPageOf) */
      const site = new URL(page).hostname.replace(/^www\./, '');
      const siteName = site.charAt(0).toUpperCase() + site.slice(1);
      const actions = el('div', 'ffi-card-actions');
      /* Fynd can't read this page itself (never fetched, or the extension sent no chart): pasting its
         chart works for every shopper, so it leads; the extension, which not every shopper has, is the
         other way, said once */
      const pasteFirst = (notFetched || fromPage) && Boolean($('ffi-chart-paste')) && !pasteRefused();
      if (pasteFirst) {
        const b = el('button', 'btn btn-primary ffi-paste-chart', 'Paste its size chart');
        b.type = 'button';
        b.addEventListener('click', () => openChartPaste(true));
        actions.append(b);
      }
      const open = el('a', `btn ${pasteFirst ? 'btn-secondary' : 'btn-primary'} ffi-open`, `Open on ${siteName} ↗`);
      open.href = page;
      open.target = '_blank';
      open.rel = 'noopener noreferrer';
      open.setAttribute('aria-label', `Open on ${siteName} (opens in a new tab)`);
      actions.append(open);
      card.append(actions);
      if (pasteFirst) {
        /* the extension already read the page (fromPage): its reason says what happened, the button what to do */
        if (!fromPage) card.append(el('p', 'ffi-card-hint', 'Copy the size chart from the product page — its headings and every size — and paste it here. Have the Fynd extension? Press its icon on the product page instead.'));
        const byHand = quiet(null, 'Or enter the garment measurements manually');
        if (byHand) card.append(byHand);
        return card;
      }
      if (!notFetched && !fromPage) card.append(el('p', 'ffi-card-hint', 'Then tap the Fynd icon in your browser toolbar on that page to try reading its size chart.'));
      [pasteLine(null, 'Or copy its size chart and paste it here'), quiet(null, 'Or enter the garment measurements manually')].forEach((n) => { if (n) card.append(n); });
      return card;
    }
    const byHand = byHandButton('btn btn-primary', 'Enter measurements manually');
    if (byHand) {
      const actions = el('div', 'ffi-card-actions');
      byHand.hidden = Boolean(manual && manual.open);
      actions.append(byHand);
      card.append(actions);
    }
    const pasteAlt = pasteLine(null, 'Or paste a size chart');
    if (pasteAlt) card.append(pasteAlt);
    return card;
  }

  const STORED_LABEL = 'Published measurements, not yet checked by Fynd';
  /* the card's one sentence already says why it can't be compared; the chart names itself as body measurements */
  const drawStored = () => global.SizeChart.render(item.storedChart, item.product.url, { linked: true, shopper: true });
  /* the item's whole published chart, whichever kind its card shows, for the one control that opens it */
  function fullChart() {
    const brand = item.product.recordBrand || item.product.brandSaid;
    const name = `full ${brand ? `${brand} ` : ''}size chart`;
    if (state === 'incomplete' && item.held && item.storedChart) return { id: 'ffi-stored-chart', label: STORED_LABEL, name, draw: drawStored };
    if (state === 'body-only' && bodyTables().length) return { id: 'ffi-body-chart', label: 'Published body-size chart', name, draw: () => [bodySizeChart()] };
    return null;
  }
  /* A chart behind its own button. A stored record's chart that no one has checked yet
     (id ffi-stored-chart) is open from the start and folded on request: the lookup's own answer drawn
     by the size chart's renderer in the shopper's words (assets/size-chart.js, shopper: "Not yet
     checked by Fynd"). Under a comparison either kind starts folded (fullChart). Open or closed stays
     with the item, so a redraw keeps it. Nothing is fetched. */
  function chartViewer(fill, id, label, words, weight) {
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
    if (open) region.append(...fill());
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
  /* the product is known (its lookup answered, whatever it found): the search folds away behind
     Change item. A lookup that failed, or one under way, leaves the search where it is */
  const identified = () => Boolean(item) && !['none', 'loading', 'error'].includes(state);
  function syncChrome() {
    if (linkBox) linkBox.hidden = identified() && !linkOpen;
    /* Change item open over a product already chosen: Cancel goes back to it, unchanged */
    if (cancelChange) cancelChange.hidden = !(identified() && linkOpen);
    /* the hand entry is opened from the status card's one button; its own toggle shows only once open */
    if (manual) manual.hidden = !manual.open;
    const byHand = box.querySelector('.ffi-by-hand');
    if (byHand) (byHand.closest('.ffi-card-alt') || byHand).hidden = Boolean(manual && manual.open);
  }

  function putHead(node) {
    if (!headBox) return;
    if (node) headBox.replaceChildren(node); else headBox.replaceChildren();
    headBox.hidden = !node;
    /* the item's state, as on its card (#ffi-found), for styling and tests */
    if (node) headBox.dataset.state = state; else headBox.removeAttribute('data-state');
  }
  function draw() {
    syncChrome();
    if (state === 'none') { box.hidden = true; box.replaceChildren(); putHead(null); return; }
    box.hidden = false;
    box.dataset.state = state;
    if (state === 'loading') {
      /* a web listing picked (Search shops): the retailer named by its own link's domain while its chart is checked */
      let site = null;
      if (hint && hint.from === 'listing' && hint.url === askedUrl) { try { site = new URL(hint.url).hostname.toLowerCase().replace(/^www\d*\./, ''); } catch (e) { site = null; } }
      const p = el('p', 'ffi-status ffi-loading', site ? `Checking the size chart from ${site}…` : 'Checking its size chart…');
      p.setAttribute('role', 'status');
      box.replaceChildren(p);
      /* the product's card at once, from the link alone (and Fynd's list, for a pick from it): the
         same card the answer fills in, so nothing jumps when it comes — never anything to compare */
      const provisional = askedUrl ? productOf({}, askedUrl) : null;
      if (!provisional) { putHead(null); return; }
      const head = el('div', 'ffi-head');
      head.dataset.provisional = 'true';
      head.append(identityOf({ product: provisional, type: kindOf(provisional) }));
      putHead(head);
      return;
    }
    const card = [];
    const head = el('div', 'ffi-head');
    /* one header: the product as Fynd read it, and Change item. No checkmark: choosing an item checks nothing */
    if (found()) head.dataset.found = 'true';
    head.append(identityOf());
    if (!linkOpen) {
      const edit = el('button', 'link-btn ffi-edit', 'Change item');
      edit.type = 'button';
      edit.id = 'ffi-edit';
      edit.setAttribute('aria-label', 'Change item: choose a different item to consider');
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
    /* the sizes are the chart's own rows and columns: no separate list of labels that looks clickable */
    if (found()) {
      const status = el('p', 'ffi-status');
      if (state === 'automatic') {
        status.textContent = 'Fynd holds this product’s checked garment measurements for every size. Nothing to enter: it compares every size with your garment.';
      } else {
        status.textContent = item.importedFrom === 'paste'
            ? `You pasted this chart, so Fynd compares it as your own numbers, each measured as ${item.methodsBy === 'shopper' ? 'you said the retailer gives it' : 'the chart’s headings say'}. Fynd hasn’t checked it against the product page.`
          : item.importedFrom === 'extension'
            ? 'Fynd cannot confirm that these measurements came from the product page. Confirm they match the published size chart before comparing.'
            : 'Fynd read the garment measurements for every size from the product page. Check them against the chart there, then compare.';
      }
      status.dataset.state = state;
      card.push(status);
      /* how the chart is measured, where the shopper's answers said it: said so, with a way to change them */
      if (state === 'assisted' && item.methodsBy === 'shopper') {
        const by = el('p', 'ffr-hint ffi-methods-by', `${METHODS_BY_SHOPPER} `);
        by.dataset.basis = 'shopper-methods';
        const change = el('button', 'link-btn ffi-methods-change', 'Change');
        change.type = 'button';
        change.setAttribute('aria-label', 'Change how each measurement is taken');
        change.addEventListener('click', () => applyMethods(null));
        by.append(change);
        card.push(by);
      }
      card.push(nextStep());
    } else card.push(statusCard());
    if ((state === 'automatic' || state === 'assisted') && item.summary) {
      const d = el('details', 'ffi-details');
      d.id = 'ffi-details';
      /* opened by the shopper, or by the result when it gives no size (showChart) */
      if (item.detailsOpen) d.open = true;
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
    if (headBox) {
      putHead(head);
      box.replaceChildren(...card.filter(Boolean));
      box.hidden = !box.childNodes.length;
    } else box.replaceChildren(head, ...card.filter(Boolean));
    if (item.markSize) markSize(item.markSize);
  }
  /* The size the server's own OK estimate gave, picked out where the item's published sizes are
     shown — its size pill, its row (or a body guide's column) in each table. Only that exact size;
     nothing else marked, nothing worked out here. */
  function markSize(size) {
    const same = (n) => n.textContent.trim() === size;
    box.querySelectorAll('table').forEach((t) => {
      t.querySelectorAll('tbody tr').forEach((tr) => { const th = tr.firstElementChild; if (th && same(th)) tr.classList.add('is-estimated'); });
      t.querySelectorAll('thead th').forEach((th, i) => { if (i > 0 && same(th)) th.classList.add('is-estimated'); });
    });
  }
  /* After an answer about the item (find-fit-manual.js): with no recommended size, the item's own
     published chart is opened so it can be read as published — and an estimate's own size marked.
     { open, size }: open the chart; mark exactly that size (or nothing). { compared: true }: the answer
     set sizes beside the garment, so the chart is folded behind its one control instead — until an
     answer that didn't. Redrawn only on a change. */
  function showChart(o) {
    if (!item) return;
    const want = o || {};
    const size = typeof want.size === 'string' && want.size ? want.size : null;
    let changedNow = item.markSize !== size;
    item.markSize = size;
    const compared = want.compared === true;
    if (Boolean(item.compared) !== compared) { item.compared = compared; changedNow = true; }
    if (compared && item.chartOpen) { item.chartOpen = false; changedNow = true; }
    if (want.open) {
      if (item.held && item.storedChart && !item.chartOpen) { item.chartOpen = true; changedNow = true; }
      if ((state === 'automatic' || state === 'assisted') && item.summary && !item.detailsOpen) { item.detailsOpen = true; changedNow = true; }
    }
    if (changedNow && state !== 'none' && state !== 'loading') draw();
  }

  /* What the item's published chart can honestly be used for by hand, for the result's one tip when no
     size is given (find-fit-manual.js): 'body' — a body-size chart with readable chest ranges;
     'garment' — a finished-garment chart in a known unit whose every published measurement says how it
     was taken; else null, and no tip is shown. Reads the chart only: nothing is compared */
  function chartUse() {
    if (!item) return null;
    if (state === 'body-only') return Chest && Chest.lookupTable(chestTablesOf()) ? 'body' : null;
    const stored = state === 'incomplete' && item.held && item.storedChart
      ? (item.storedChart.charts || []).find((c) => c && c.measures === 'finished-garment') : null;
    const sum = stored ? summarise(stored) : found() ? item.summary : null;
    if (!sum || !UNITS.includes(sum.unit)) return null;
    const published = sum.columns.filter((x) => Candidate.DIMS.includes(x.dim) && sum.rows.some((r) => r && Array.isArray(r.values) && filled(r.values[x.i])));
    return published.length && published.every((x) => x.method && x.method !== 'not-stated') ? 'garment' : null;
  }

  /* whether the item's body-size guide has the chest finder, for the result to point to */
  const hasChestFinder = () => Boolean(item) && state === 'body-only' && bodyTables().some((t) => offersChest(t, bodyView(t)));

  /* a reset retires any lookup still on its way: its answer is for another link */
  function reset(by) { ask += 1; askedUrl = null; item = null; set('none', by); }

  /* ---------- the lookup ---------- */
  const URLISH = /^https?:\/\/[^\s]+\.[^\s]+/i;
  /* explicit: Check link or Enter, which say when the address isn't one, and
     may ask again for a link whose lookup failed. A link pasted or typed is
     looked up by itself, once, and nothing is said about a half-typed one */
  async function lookUp(explicit, by) {
    /* who asked: the shopper, unless the page itself looks an item up again (restore) */
    const who = by === 'page' ? 'page' : 'shopper';
    global.clearTimeout(typingTimer);
    /* always the box's value now, never one captured when the lookup was scheduled */
    const url = linkInput.value.trim();
    /* a link looked up is another item than one the shopper named */
    if (URLISH.test(url)) dropCustom();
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
      if (linkOpen && identified()) { linkOpen = false; draw(); }
      return;
    }
    err.textContent = '';
    err.classList.remove('show');
    linkInput.removeAttribute('aria-invalid');
    metrics.event('candidate_started');
    /* another item: the paste box, opened and filled for the last one, shuts and empties */
    shutPaste();
    const mine = ++ask;
    askedUrl = url;
    item = null;
    set('loading', who);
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
      const type = kindOf(product);
      item = { state: 'error', product, sizes: [], type, typeFrom: type ? 'name' : null, checked: false };
      set('error', who); metrics.event('extraction_unavailable'); return; }
    item = fromAnswer(c, url);
    metrics.event({ automatic: 'extraction_automatic', assisted: 'extraction_assisted', 'body-only': 'extraction_body_only' }[item.state] || 'extraction_unavailable');
    if (item.state === 'automatic' || item.state === 'assisted') metrics.event('candidate_ready_link');
    /* a product identified (whatever its chart): the search folds back behind Change item */
    linkOpen = false;
    set(item.state, who);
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
    if (e.key === 'Escape' && linkOpen && identified() && linkInput.value.trim() === askedUrl) closeChange();
  });
  /* Change item cancelled (Cancel, or Escape in its search): the item chosen stays, unchanged */
  function closeChange() {
    linkOpen = false;
    draw();
    const b = $('ffi-edit');
    if (b) b.focus();
  }
  if (cancelChange) cancelChange.addEventListener('click', closeChange);
  /* the search's own popup (its list, or its Check product link) closes first (find-fit-search.js);
     a second Escape leaves Change item — whether a popup was open is read before the search's own
     handler closes it */
  let listWasOpen = false;
  if (linkBox) {
    linkBox.addEventListener('keydown', (e) => { if (e.key === 'Escape') { listWasOpen = ['ffq-box', 'ffq-url'].some((id) => { const n = $(id); return Boolean(n && !n.hidden); }); } }, true);
    linkBox.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || !linkOpen || !identified() || listWasOpen) return;
      closeChange();
    });
  }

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
    if (!stepShown() || inEditable(e.target) || inEditable(doc.activeElement)) return;
    const text = e.clipboardData ? String(e.clipboardData.getData('text/plain') || '').trim() : '';
    if (ONE_URL.test(text)) {
      e.preventDefault();
      takeLink(text);
      return;
    }
    /* anything else pasted outside a field, a size chart included, is not read: a chart is taken
       only in the Paste Size Chart box, opened by Use this item anyway or a card that can't read
       its page — so it is always for an item the shopper named or picked */
  });
  listen(global, 'pagehide', (e) => { if (!e.persisted && pageWatch) pageWatch.abort(); });

  /* on a desktop, the link box is ready for typing or pasting the moment the page opens */
  const desktop = () => Boolean(global.matchMedia && global.matchMedia('(min-width: 900px) and (hover: hover) and (pointer: fine)').matches);
  /* the item step waits for the shopper's garment (step 1): nothing is focused or taken in while it is hidden */
  const stepShown = () => { const s = doc.getElementById('ff-step-target'); return !(s && s.hidden); };
  if (stepShown() && desktop() && !(linkBox && linkBox.hidden) && (!doc.activeElement || doc.activeElement === doc.body)) linkInput.focus({ preventScroll: true });

  /* the unit strip: only while something is typed by hand (here, or the garment's measurements) */
  const strip = $('ff-units-strip');
  /* it sits inside the hand-entry form being filled in — the one opened last —
     so the choice is beside the numbers it applies to; with none open, it is hidden.
     A form inside a hidden section (the garment step, until there is an item to
     compare) doesn't count: the choice is never left where it can't be reached */
  const stripHome = strip ? strip.parentNode : null;
  const stripBefore = strip ? strip.nextSibling : null;
  let lastOpened = null;
  function placeStrip(into) {
    if (!strip) return;
    if (into && into.open) lastOpened = into.id;
    const last = lastOpened && doc.getElementById(lastOpened);
    const target = usable(last) ? last : [manual, doc.getElementById('ffr-manual')].find(usable);
    if (target) {
      const summary = target.querySelector(':scope > summary');
      if (strip.parentNode !== target) (summary || target.firstChild).after(strip);
    } else if (strip.parentNode !== stripHome) stripHome.insertBefore(strip, stripBefore);
  }
  const usable = (d) => Boolean(d && d.open && !d.closest('[hidden]'));
  function syncStrip(into) {
    if (!strip) return;
    strip.hidden = ![manual, doc.getElementById('ffr-manual')].some(usable);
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
    /* 'shopper' when the shopper's answers set how some of the chart's columns are measured (methodRows) */
    methodsBy: () => (item && item.state === 'assisted' && item.methodsBy === 'shopper' ? 'shopper' : null),
    /* the item waits for the shopper's answers on how its chart is measured (methodRows), with nothing else wrong */
    methodsWanted: () => Boolean(item && item.state === 'incomplete' && item.methodsAsk && !(item.why || []).length),
    METHODS_BY_SHOPPER,
    /* a record Fynd holds that no one has checked yet: shown as published, never compared */
    held: () => Boolean(item && item.held),
    showChart,
    /* the lookup's whole answer for the item, only where it is Fynd's record with that very id, or null:
       the result shows the item's own garment chart from it (fit-compare.js garmentView). Nothing is asked */
    recordChart: (id) => (item && item.recordId && item.recordId === id && item.answer) || null,
    chartUse,
    hasChestFinder,
    /* Fynd's record of the item, whatever it holds — or null (fromAnswer) */
    recordId: () => (item && item.recordId) || (item && item.source && item.source.mode === 'record' ? item.source.productId : null) || null,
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
    version: () => (item && item.source ? [item.source.mode, item.origin || 'record', item.retrievedAt || null, item.checked ? 'confirmed' : 'as-found',
      /* the shopper's answers for how it is measured, changed: another comparison */
      item.methodsBy === 'shopper' && item.source.chart ? JSON.stringify(item.source.chart.methods) : ''].join('|') : null),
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
    /* a #fynd-chart=… fragment from the Fynd extension, as index.html's head took it out of the address */
    takeFragment: (text) => takeFragment(text, 'shopper'),
    /* what Fynd's list says of a product about to be looked up (its photo, code, category) */
    hint: setHint,
    /* the page-wide paste listener and its page-hide listener, removed */
    destroy: () => { if (pageWatch) pageWatch.abort(); },
    /* the Paste Size Chart box, opened (and focused when asked) */
    openChartPaste,
    /* an item the shopper names themself: kept for the chart they paste, the box opened (useCustom) */
    useCustom: (ctx) => useCustom(ctx),
    custom: () => (custom ? Object.assign({}, custom, { colours: custom.colours.slice(), years: custom.years.slice() }) : null),
    /* the shopper's words changed: the item they named before is let go */
    forgetCustom: () => dropCustom(),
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
  function htmlTable(html) {
    const Paste = global.FyndChartPaste;
    if (!html || !Paste || typeof global.DOMParser !== 'function' || !/<table[\s>]/i.test(html)) return null;
    try {
      const grid = Paste.htmlGrid(new global.DOMParser().parseFromString(String(html).slice(0, 200000), 'text/html'));
      return grid && grid.rows.length ? grid : null;
    } catch (err) { return null; }
  }
  /* the item as the shopper named it, said over the paste box (#ffi-chart-for): their words, never Fynd's */
  const chartFor = $('ffi-chart-for');
  /* shut and emptied: its text, the clipboard's table and any error said with it */
  function shutPaste() {
    const box = $('ffi-chart-paste');
    if (!box) return;
    box.hidden = true;
    const text = $('ffi-chart-text');
    if (text) { text.value = ''; text.removeAttribute('aria-invalid'); }
    pasted = null;
    const said = $('ffi-chart-error');
    if (said) { said.textContent = ''; said.classList.remove('show'); }
  }
  function dropCustom() {
    custom = null;
    if (chartFor) { chartFor.textContent = ''; chartFor.hidden = true; }
  }
  const LINES_SAID = ['men', 'women', 'unisex', 'kids'];
  function useCustom(ctx) {
    const c = ctx && typeof ctx === 'object' ? ctx : {};
    const name = words(c.name) || words(c.query);
    if (!name || !chartBox) return false;
    /* another item named over a held record or a body-size guide shown: that item gives way, so the
       box opens empty for the item named — never over Fynd's own numbers (pasteRefused) */
    if (pasteRefused()) reset('shopper');
    custom = {
      query: words(c.query) || name,
      name,
      /* a brand only as the shopper's words named one exactly (FyndSuggest.parseDiscovery) */
      brand: words(c.brand, 80),
      type: TYPES.includes(c.type) ? c.type : null,
      line: LINES_SAID.includes(c.line) ? c.line : null,
      colours: (Array.isArray(c.colours) ? c.colours : []).map((x) => words(x, 20)).filter(Boolean).slice(0, 3),
      years: (Array.isArray(c.years) ? c.years : []).filter((y) => typeof y === 'string' && /^\d{4}$/.test(y)).slice(0, 2),
      size: words(c.size, 20),
      /* a link only as the shopper gave it: not one Fynd has read */
      url: webLink(c.url)
    };
    if (chartFor) {
      chartFor.textContent = `For “${custom.name}”, as you named it — Fynd hasn’t identified this product. Copy the size chart from its product page and paste it here.`;
      chartFor.hidden = false;
    }
    openChartPaste(true);
    return true;
  }
  /* Fynd's own unreviewed numbers (a held record) or a body-size guide it holds: nothing to paste over,
     so a copy of what the card shows never comes back as the shopper's own. A pasted chart of the
     shopper's (importedFrom 'paste') may be pasted again */
  const pasteRefused = () => Boolean(item && item.importedFrom !== 'paste' && (item.held || state === 'body-only'));
  function openChartPaste(focus) {
    if (!chartBox || pasteRefused()) return;
    /* the box sits in the link box, folded away behind any item shown (a card whose page couldn't
       be read included): unfolded first, so the box can be seen and its field take focus */
    if (identified() && !linkOpen) { linkOpen = true; draw(); }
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
    /* what the chart is for, as the shopper gave it: the item they named (useCustom), else the
       link they gave or picked whose page couldn't be read — its name, brand and link as the card
       showed them. Display only: the chart stays theirs, unverified, and nothing is looked up */
    if (pasteRefused()) { shutPaste(); return; }
    /* only an item whose page couldn't be read (or a chart of the shopper's own, pasted again):
       never a held record's or a body-size guide's */
    const shown = item && item.product && (['error', 'unavailable'].includes(state) || (state === 'incomplete' && !item.held) || item.importedFrom === 'paste') ? item.product : null;
    const ctx = custom ? { name: custom.name, brand: custom.brand, url: custom.url, type: custom.type, named: 'shopper' }
      : shown && (shown.name || shown.url) ? { name: shown.name, brand: shown.brandSaid, url: shown.url, type: item.type, named: shown.provenance === 'paste' ? shown.named : 'link', preview: shown.nameFrom === 'preview' } : null;
    const answer = Paste.toAnswer(Paste.read(grid || { text }), Object.assign({ unit: chartUnit ? chartUnit.value : null }, ctx && ctx.name && !ctx.preview ? { name: ctx.name } : {}, ctx && ctx.brand ? { brand: ctx.brand } : {}));
    if (answer.error) { sayPaste(PASTE_SAYS[answer.error] || PASTE_SAYS['no-table']); return; }
    sayPaste('');
    /* any lookup still on its way is for another item */
    ask += 1;
    askedUrl = null;
    if (manual && manual.open) manual.open = false;
    item = fromAnswer(answer, null);
    /* a name only the link's preview gave is shown, never read for a kind (kindOf) */
    Object.assign(item.product, { name: (ctx && ctx.name) || 'Your pasted size chart', provenance: 'paste', named: ctx ? ctx.named : null, nameFrom: ctx && ctx.preview ? 'preview' : null },
      ctx && webLink(ctx.url) ? { url: ctx.url, store: productPageOf(ctx.url) } : {},
      /* a product the extension sent with no chart (Send to Find Fit): what its own page said of it —
         its photo, shop, code, colour and category — stays on its card, for display only. The chart
         is still the shopper's paste, never the page's, never verified */
      !custom && shown && (shown.provenance === 'page' || shown.fromPage) ? { imageUrl: webLink(shown.imageUrl), retailer: shown.retailer || null, code: shown.code || null, color: shown.color || null, category: shown.category || null, fromPage: true } : {});
    /* the kind the shopper said, where the chart's name gives none */
    if (!item.type && ctx && TYPES.includes(ctx.type)) { item.type = ctx.type; item.typeFrom = 'shopper'; }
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

  /* ---------- a product or chart from the Fynd extension ----------
     index.html's head takes #fynd-chart=… out of the address — as the page
     opens, and again each time Send to Find Fit puts one into this open tab
     (a hashchange: the page is never reloaded) — and hands it here once
     (takeFragment; one that came before this code ran waits in
     FyndChartFragment, read below as it starts). It is checked
     (FyndPayload.decode: the format, every string bounded, every link a
     plain web page, every row as wide as its columns), then:
       with a chart   importable: an https product page, never a shop's home
                      page. It becomes the item the same way a lookup's
                      answer does (fromAnswer): a body chart or one that
                      doesn't say what it measures is set apart as for any
                      link, and a garment chart waits for the shopper's tick
                      before anything is compared — as their own confirmed
                      numbers, never verified
       no chart       productOnly: the same product page, and a name its page
                      gives it. Its link goes through the existing lookup
                      (takeLink: a Fynd record if Fynd holds one, else the
                      card's honest no-chart answer), and what the page said
                      of it — its name, brand, photo, code and shop — is
                      shown as read from the product page, never as Fynd's
                      list or a listing (setHint, from 'page'). Nothing in it
                      is compared: it carries no measurements
     Each transfer once: a payload's id (made by the extension for each press)
     is remembered, the last TAKEN_MAX of them, and the same id again is let
     go. A newer one replaces the item in hand through the same paths as any
     other item (the lookup's own ask counter drops an answer for an older
     one). An import that fails says so once, in place of any earlier one.
     It lives only in this page's memory: nothing here writes it anywhere,
     and a reload has nothing to read. */
  const TAKEN_MAX = 20;
  const taken = [];
  function sayImport(words) {
    const old = doc.getElementById('ffi-import-error');
    if (old) old.remove();
    if (!words) return;
    const said = el('p', 'form-error show ffi-import-error', words);
    said.id = 'ffi-import-error';
    said.setAttribute('role', 'alert');
    if (linkBox && linkBox.parentNode) linkBox.parentNode.insertBefore(said, linkBox);
  }
  function takeFragment(text, by) {
    const who = by || 'shopper';
    const P = global.FyndPayload;
    const read = P ? P.decode(text) : { error: 'unavailable' };
    const sent = read.payload || null;
    if (sent && sent.id) {
      if (taken.includes(sent.id)) return false;
      taken.push(sent.id);
      if (taken.length > TAKEN_MAX) taken.shift();
    }
    const usable = !sent ? read : sent.chart ? P.importable(sent) : P.productOnly(sent);
    if (usable.error) {
      const what = sent && !sent.chart ? 'The product' : 'The chart';
      sayImport(usable.error === 'not-a-product-page'
        ? `${what} from the Fynd extension wasn’t used: its product link isn’t a product page on a secure (https) address. Nothing was imported — find the item here, or open the extension on the product page again.`
        : `${what} from the Fynd extension couldn’t be read: it was incomplete, or not in the form Find Fit expects. Nothing was imported — find the item here, or open the extension on the product page again.`);
      return false;
    }
    sayImport(null);
    const p = usable.payload;
    const url = p.page.url;
    /* the hand entry, if open, gives way to the item sent, as to any link */
    if (manual && manual.open) manual.open = false;
    if (!p.chart) {
      setHint({ url, name: p.product.name || p.page.title, brand: p.product.brand, imageUrl: p.product.imageUrl, code: p.product.code || p.product.sku, retailer: p.retailer,
        color: p.product.color, category: p.product.category, chartAbsent: p.chartAbsent, from: 'page' });
      /* the same link already shown (pasted before, say): looked up once more, so its card is drawn with
         what the page said of it rather than kept as it was */
      if (url === askedUrl && state !== 'loading') askedUrl = null;
      takeLink(url);
    } else {
      /* whatever was in hand, or on its way, is not this item: an older lookup's answer is dropped */
      ask += 1;
      setHint(null);
      shutPaste();
      const answer = P.toChart(p);
      /* how each column is measured only as the chart itself says (never text near it): anything
         else is the shopper's to say from the retailer's guide, or left out (fromAnswer) */
      if (answer.charts[0] && typeof P.ownMethods === 'function') answer.charts[0].methods = P.ownMethods(p.chart);
      item = fromAnswer(answer, url);
      item.answerUrl = url;
      /* what the page itself said of the product, and where it came from */
      Object.assign(item.product, {
        name: (item.product.nameFrom !== 'preview' && item.product.name) || p.page.title || item.product.name || null,
        nameFrom: (item.product.nameFrom !== 'preview' && item.product.name) || p.page.title ? null : item.product.nameFrom || null,
        code: item.product.code || p.product.sku || null,
        imageUrl: p.product.imageUrl || null,
        provenance: 'extension'
      });
      if (!item.type) { item.type = kindOf(item.product); item.typeFrom = item.type ? 'name' : null; }
      /* a garment chart only as the chart itself says it: whatever rests on text near
         the table alone (FyndPayload.nearbyOnly) leaves it to be entered, not confirmed */
      /* what it measures and its unit only as the chart itself says them: never made the garment's
         by text near it, nor by any answer of the shopper's */
      const nearby = (item.state === 'assisted' || item.methodsAsk) && typeof P.nearbyOnly === 'function' ? P.nearbyOnly(p.chart, { methods: false }) : [];
      if (nearby.length) item = Object.assign(item, { state: 'incomplete', why: nearby, methodsAsk: null, methodsBy: null, source: undefined, summary: undefined });
      item.importedFrom = 'extension';
      dropCustom();
      askedUrl = url;
      linkInput.value = url;
      linkOpen = false;
      set(item.state, who);
    }
    /* sent into this open tab (not as it opened): the item, where the shopper will look for it */
    if (who === 'shopper') {
      const head = $('ffi-head');
      if (head && head.scrollIntoView) head.scrollIntoView({ block: 'nearest' });
    }
    return true;
  }
  /* one sent before this code ran (as the page opened): taken now, as the page's own */
  const fromExtension = typeof global.FyndChartFragment === 'string' ? global.FyndChartFragment : null;
  try { delete global.FyndChartFragment; } catch (err) { global.FyndChartFragment = undefined; }
  if (fromExtension !== null) takeFragment(fromExtension, 'page');
  /* else the item this tab had, as it was left (a visit to the fit profile and back) */
  else restore();
})(typeof window !== 'undefined' ? window : globalThis);
