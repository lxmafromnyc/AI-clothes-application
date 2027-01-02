/* =========================================================
   Fynd — the item being considered, entered by hand

   The shopper copies one size's finished-garment measurements from the
   product's own measurement chart: the measurements the garment itself
   has, laid flat — never a body chart, which says who a size is cut for.
   Each value says how the chart measures it, in plain words: one of the
   canonical methods (api/_sizing/methods.js, kept equal to this list by
   scripts/test-find-fit-manual.js), or "the chart doesn't say", which is
   never compared.

   readCandidate(raw) → { candidate, errors } — the one reader, shared by
   the page (assets/find-fit-manual.js) and the server
   (api/size-recommendation.js): a candidate is
     { type, brand, name, size, unit, measurements: { chestWidth, … },
       methods: { registry, chestWidth, … }, construction? }
   with only the values given. `construction` is how the sleeves are
   attached, as the shopper says of the item they copied by hand (set-in,
   raglan or drop-shoulder); left out when not said — never assumed — and
   a measurement taken from a seam is then never compared
   (api/_sizing/engine.js). readChart (a chart read from a product page by
   a link or the extension) never reads one: that is a catalogue
   candidate, whose construction only product evidence can give. Nothing is filled in: a value left blank
   stays missing.

   Plausible values: where a value is measured the way the reference form
   measures it, it must fall in that form's own range for the type
   (FitProfileSchema.measureRange); a chest all the way around, in twice
   that range — the registry's stated factor. A length or sleeve from the
   centre back, or shoulders at their broadest, falls in the range the Fit
   Profile allows the shopper's own garment measured that way
   (FitProfileSchema.methodRange). Any other method is checked only as a
   positive number: Fynd has no range of its own for it.
   ========================================================= */

(function (global) {
  'use strict';

  const Schema = global.FitProfileSchema || (typeof require === 'function' ? require('./fit-profile-schema.js') : null);

  /* api/_sizing/methods.js REGISTRY_VERSION: 2 added the lower body; every version-1 id stands */
  const REGISTRY = 2;
  const NOT_STATED = 'not-stated';
  /* how a chart may measure each one, in plain words; the form's own
     method first */
  const METHODS = {
    chestWidth: [
      { id: 'flat-width-armpit-to-armpit', label: 'Flat, armpit to armpit' },
      { id: 'garment-circumference', label: 'All the way around' },
      { id: NOT_STATED, label: 'The chart doesn’t say' }
    ],
    shoulderWidth: [
      { id: 'seam-to-seam', label: 'Seam to seam' },
      { id: 'broadest-part-of-shoulders', label: 'Broadest part of the shoulders' },
      { id: NOT_STATED, label: 'The chart doesn’t say' }
    ],
    bodyLength: [
      { id: 'high-point-shoulder-to-hem', label: 'Top of the shoulder to hem' },
      { id: 'center-back-to-hem', label: 'Centre back of the neck to hem' },
      { id: NOT_STATED, label: 'The chart doesn’t say' }
    ],
    sleeveLength: [
      { id: 'shoulder-seam-to-cuff', label: 'Shoulder seam to cuff' },
      { id: 'center-back-to-cuff', label: 'Centre back of the neck to cuff' },
      { id: NOT_STATED, label: 'The chart doesn’t say' }
    ]
  };
  const DIMS = ['chestWidth', 'shoulderWidth', 'bodyLength', 'sleeveLength'];
  const LABELS = { chestWidth: 'Chest width', shoulderWidth: 'Shoulder width', bodyLength: 'Body length', sleeveLength: 'Sleeve length' };
  /* Find Fit's own form (readCandidate, one size): the three tops, as ever */
  const TYPES = ['hoodies', 'sweatshirts', 'tshirts'];
  const TYPE_LABELS = { hoodies: 'Hoodie', sweatshirts: 'Sweatshirt', tshirts: 'T-shirt' };
  /* every kind a chart may be, by its word (readChart's messages) */
  const CHART_TYPE_LABELS = Object.assign({}, TYPE_LABELS, { polos: 'Polo', shirts: 'Shirt', knitwear: 'Sweater', cardigans: 'Cardigan', outerwear: 'Jacket or coat', pants: 'Pants', jeans: 'Jeans', sweatpants: 'Sweatpants', shorts: 'Shorts' });
  /* A whole chart read from a product page (readChart, the extension): every kind Fynd compares
     (assets/garment-families.js) — the lower body by its own measurements, each one way, never converted */
  const UPPER_TYPES = ['tshirts', 'polos', 'shirts', 'hoodies', 'sweatshirts', 'knitwear', 'cardigans', 'outerwear'];
  const LOWER_TYPES = ['pants', 'jeans', 'sweatpants', 'shorts'];
  const CHART_TYPES = UPPER_TYPES.concat(LOWER_TYPES);
  const LOWER_DIMS = ['waistWidth', 'hipWidth', 'inseam', 'frontRise', 'thighWidth', 'outseam'];
  const LOWER_LABELS = { waistWidth: 'Waist', hipWidth: 'Hips', inseam: 'Inseam', frontRise: 'Front rise', thighWidth: 'Thigh', outseam: 'Outseam' };
  const LOWER_METHODS = {
    waistWidth: [{ id: 'flat-waistband-width', label: 'Flat, across the waistband' }, { id: 'waist-circumference', label: 'All the way around' }, { id: 'not-stated', label: 'The chart doesn’t say' }],
    hipWidth: [{ id: 'flat-hip-width', label: 'Flat, across the hips' }, { id: 'hip-circumference', label: 'All the way around' }, { id: 'not-stated', label: 'The chart doesn’t say' }],
    inseam: [{ id: 'crotch-seam-to-hem', label: 'Crotch seam to hem' }, { id: 'not-stated', label: 'The chart doesn’t say' }],
    frontRise: [{ id: 'crotch-seam-to-front-waistband', label: 'Crotch seam to the front waistband' }, { id: 'not-stated', label: 'The chart doesn’t say' }],
    thighWidth: [{ id: 'flat-thigh-width-below-crotch', label: 'Flat, just below the crotch' }, { id: 'not-stated', label: 'The chart doesn’t say' }],
    outseam: [{ id: 'waistband-top-to-hem', label: 'Waistband to hem' }, { id: 'not-stated', label: 'The chart doesn’t say' }]
  };
  const dimsFor = (type) => (LOWER_TYPES.includes(type) ? LOWER_DIMS : DIMS);
  /* the first registry version naming every measurement used: a top's four are version 1's, as they always were */
  const registryFor = (dims) => ([...dims].some((d) => LOWER_DIMS.includes(d)) ? REGISTRY : 1);
  const labelOf = (dim) => LABELS[dim] || LOWER_LABELS[dim] || dim;
  /* the comparison family of each kind: a hoodie and a sweatshirt stand in for each other, a
     T-shirt never does (assets/find-fit-reference.js chooses a saved garment by it) */
  /* the engine's own groups, every kind (api/_sizing/engine.js FAMILY; test-find-fit-manual holds them equal) */
  const FAMILY = { hoodies: 'fleece', sweatshirts: 'fleece', knitwear: 'fleece', cardigans: 'fleece', tshirts: 'tees', polos: 'tees', shirts: 'tees', outerwear: 'outerwear', pants: 'long-bottoms', jeans: 'long-bottoms', sweatpants: 'long-bottoms', shorts: 'shorts' };
  /* a catalogue's one category for both fleece tops ("Sweatshirts & Hoodies"): never a kind on its own */
  const BROAD = ['sweatshirts-hoodies'];
  /* the kind a product's own name says, or null */
  function typeFromName(name) {
    const n = String(name || '').toLowerCase();
    if (/\bhood(ie|y|ed)\b/.test(n)) return 'hoodies';
    if (/\bsweat ?shirt\b|\bcrew ?neck sweat/.test(n)) return 'sweatshirts';
    if (/\bt-?shirt\b|\btee\b/.test(n)) return 'tshirts';
    return null;
  }
  /* A product's kind, only from what it says: its exact category; else, with no category or only
     the broad fleece one, its own name. A category of another kind of clothing (outerwear, say)
     is never overruled by a name ("Hooded Jacket"). Unknown is null — never a guess. */
  function typeOf(category, name) {
    if (TYPES.includes(category)) return category;
    if (category && !BROAD.includes(category)) return null;
    return typeFromName(name);
  }
  /* a kind's garment family: every top one family, every pair another (assets/garment-families.js) */
  const familyOf = (type) => (UPPER_TYPES.includes(type) ? 'upper_body' : LOWER_TYPES.includes(type) ? 'lower_body' : null);
  /* two known kinds of different families (a top beside a pair); unknown is never different. A T-shirt beside a
     hoodie is one family: either may be the other's reference */
  const otherFamily = (a, b) => Boolean(familyOf(a) && familyOf(b) && familyOf(a) !== familyOf(b));
  const LIMITS = { brand: 80, name: 80, size: 20 };

  const blank = (v) => v === null || v === undefined || (typeof v === 'string' && !v.trim());
  const clean = (v) => String(v).normalize('NFC').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  const isMethod = (dim, id) => Boolean((METHODS[dim] || LOWER_METHODS[dim] || []).some((m) => m.id === id));

  /* the plausible range for one value as its method measures it, or null:
     the reference form's own range where the method is the form's, twice
     it for a chest all the way around, and the Fit Profile's own range for
     the other ways its guide measures (FitProfileSchema.methodRange:
     length and sleeve from the centre back, shoulders at their broadest,
     by the garment's sleeve length). None otherwise */
  function rangeFor(type, dim, method, unit) {
    const r = Schema.measureRange(type, dim, unit);
    if (!r) return null;
    if (dim === 'chestWidth' && method === 'garment-circumference') return [r[0] * 2, r[1] * 2];
    return Schema.methodRange(type, dim, method, unit);
  }

  const CONSTRUCTIONS = ['set-in', 'raglan', 'drop-shoulder'];
  /* how the sleeves are attached, when said: one of CONSTRUCTIONS, or null */
  function readConstruction(r, fail) {
    if (blank(r.construction)) return null;
    if (!CONSTRUCTIONS.includes(r.construction)) { fail('construction', 'Choose how the sleeves are attached — set-in, raglan or dropped — or “Don’t know”.'); return null; }
    return r.construction;
  }

  function readCandidate(raw) {
    const errors = [];
    const fail = (field, message) => errors.push({ field, message });
    const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const type = typeof r.type === 'string' ? r.type : '';
    if (!TYPES.includes(type)) fail('type', 'Choose the type of garment: a hoodie, a sweatshirt or a T-shirt.');
    const text = (key, label, required) => {
      if (blank(r[key])) { if (required) fail(key, `Enter the ${label}.`); return null; }
      if (typeof r[key] !== 'string') { fail(key, `Enter the ${label} as text.`); return null; }
      const t = clean(r[key]);
      if (t.length > LIMITS[key]) { fail(key, `Keep the ${label} to ${LIMITS[key]} characters.`); return null; }
      return t || null;
    };
    const brand = text('brand', 'brand', false);
    const name = text('name', 'product name', false);
    const size = text('size', 'size you’re considering, as the chart labels it (like M or 42)', true);

    const unit = blank(r.unit) ? null : String(r.unit).trim().toLowerCase();
    const given = r.measurements && typeof r.measurements === 'object' ? r.measurements : {};
    const how = r.methods && typeof r.methods === 'object' ? r.methods : {};
    const measurements = {};
    const methods = { registry: 1 };
    let any = false;
    DIMS.forEach((dim) => {
      const read = Schema.readNumber(given[dim]);
      if (read.blank) return;
      if (!read.ok || !(read.value > 0)) { fail(`measurements.${dim}`, `Enter the ${LABELS[dim].toLowerCase()} as a number above zero, like 56 or 22.5.`); return; }
      any = true;
      const method = how[dim];
      if (!isMethod(dim, method)) { fail(`methods.${dim}`, `Choose how the chart measures the ${LABELS[dim].toLowerCase()} — or “The chart doesn’t say”.`); return; }
      measurements[dim] = Math.round(read.value * 100) / 100;
      methods[dim] = method;
    });
    if (!any && !errors.some((e) => e.field.startsWith('measurements.'))) fail('measurements', 'Enter at least one measurement from the product’s chart — the chest width first, which every comparison needs.');
    if (any && unit !== 'in' && unit !== 'cm') fail('unit', 'Choose centimetres or inches, so the measurements mean what the chart says.');
    if (!errors.length && TYPES.includes(type)) {
      Object.keys(measurements).forEach((dim) => {
        const range = rangeFor(type, dim, methods[dim], unit);
        if (range && (measurements[dim] < range[0] || measurements[dim] > range[1])) {
          let message = `${LABELS[dim]} measured this way should be between ${range[0]} and ${range[1]} ${unit} for a ${TYPE_LABELS[type].toLowerCase()}.`;
          if (dim === 'chestWidth' && methods[dim] !== 'garment-circumference' && measurements[dim] > range[1]) message += ' If the chart gives the chest all the way around, choose that method.';
          fail(`measurements.${dim}`, message);
        }
      });
    }
    const construction = readConstruction(r, fail);
    if (errors.length) return { candidate: null, errors };
    return { candidate: Object.assign({ type, brand, name, size, unit, measurements, methods }, construction ? { construction } : {}), errors: [] };
  }

  /* ---------- a whole chart: several sizes at once ----------
     What the Fynd extension sends (extension/sidepanel.js): one product's
     finished-garment chart, read from the page open in the shopper's
     browser and confirmed — or corrected — by them, every size of it
     compared in one request. The same rules as one size: numbers above
     zero, a canonical method for every value (one per measurement, as a
     chart has), the reference form's own ranges where they apply, and
     nothing filled in. Only a chart that measures the finished garment
     is read: a body chart, or one that doesn't say which it measures, is
     refused with a reason saying so — never compared as a garment.

     Each value may carry where it came from — the page's table, its
     structured data, or the shopper — the column it was read under, and
     whether the shopper corrected it, and whether the column's reading
     was proposed by Fynd's AI (interpretedBy: 'ai', confirmed by the
     shopper). Recorded and returned, never trusted: the item stays
     "shopper-entered" whatever it says. */
  const MAX_SIZES = 30;
  /* fynd-record: Fynd's own copy of the brand's published chart, not yet checked
     against it — offered on Find Fit for the shopper to check, never "verified" */
  const SOURCES = ['page-table', 'page-structured-data', 'shopper', 'fynd-record'];
  const MEASURES = ['finished-garment', 'body', 'not-stated'];
  function pageAddress(raw) {
    if (typeof raw !== 'string' || !raw || raw.length > 2000) return null;
    try {
      const u = new URL(raw);
      return /^https?:$/.test(u.protocol) && !u.username && !u.password && u.hostname.includes('.') ? u.href : null;
    } catch (err) { return null; }
  }
  function readProvenance(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const source = SOURCES.includes(raw.source) ? raw.source : null;
    if (!source) return null;
    const header = typeof raw.header === 'string' ? clean(raw.header).slice(0, 60) || null : null;
    /* the column's reading was proposed by Fynd's AI and confirmed by the shopper: recorded, never trusted */
    return Object.assign({ source, header, corrected: raw.corrected === true }, raw.interpretedBy === 'ai' ? { interpretedBy: 'ai' } : {});
  }
  function readChart(raw) {
    const errors = [];
    const fail = (field, message) => errors.push({ field, message });
    const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    if (r.measures !== 'finished-garment') {
      const what = MEASURES.includes(r.measures) ? r.measures : 'not-stated';
      fail('measures', what === 'body'
        ? 'This chart measures the body each size is for, not the garment, so it can’t be set beside your garment.'
        : 'The chart doesn’t say whether it measures the garment or the body, so it can’t be compared. If it is the garment’s own measurements, confirm that first.');
      return { chart: null, errors, reason: what === 'body' ? 'body-measurements' : 'measures-not-stated' };
    }
    const type = typeof r.type === 'string' ? r.type : '';
    if (!CHART_TYPES.includes(type)) fail('type', 'Choose the kind of garment it is: a top, outerwear, or pants, jeans, sweatpants or shorts.');
    const text = (key, label) => {
      if (blank(r[key])) return null;
      if (typeof r[key] !== 'string') { fail(key, `Give the ${label} as text.`); return null; }
      const t = clean(r[key]);
      if (t.length > LIMITS[key]) { fail(key, `Keep the ${label} to ${LIMITS[key]} characters.`); return null; }
      return t || null;
    };
    const brand = text('brand', 'brand');
    const name = text('name', 'product name');
    const url = blank(r.url) ? null : pageAddress(r.url);
    if (!blank(r.url) && !url) fail('url', 'The product’s address isn’t a plain web page address.');
    const unit = blank(r.unit) ? null : String(r.unit).trim().toLowerCase();
    if (unit !== 'in' && unit !== 'cm') fail('unit', 'Say whether the chart is in centimetres or inches, so the measurements mean what it says.');
    const how = r.methods && typeof r.methods === 'object' ? r.methods : {};
    const methods = { registry: 1 };
    const sizes = Array.isArray(r.sizes) ? r.sizes : [];
    if (!sizes.length) fail('sizes', 'The chart has no sizes to compare.');
    if (sizes.length > MAX_SIZES) fail('sizes', `Send at most ${MAX_SIZES} sizes.`);
    const seen = new Set();
    const out = [];
    const used = new Set();
    sizes.slice(0, MAX_SIZES).forEach((entry, i) => {
      const at = `sizes.${i}`;
      const e = entry && typeof entry === 'object' && !Array.isArray(entry) ? entry : {};
      const size = typeof e.size === 'string' ? clean(e.size) : '';
      if (!size || size.length > LIMITS.size) { fail(`${at}.size`, 'Each size needs its label, as the chart shows it.'); return; }
      const key = size.toLowerCase();
      if (seen.has(key)) { fail(`${at}.size`, `Size ${size} is in the chart twice.`); return; }
      seen.add(key);
      const given = e.measurements && typeof e.measurements === 'object' ? e.measurements : {};
      const prov = e.provenance && typeof e.provenance === 'object' ? e.provenance : {};
      const measurements = {};
      const provenance = {};
      /* the kind's own measurements only: a chest on jeans, or a waist on a hoodie, is never read */
      dimsFor(type).forEach((dim) => {
        const read = Schema.readNumber(given[dim]);
        if (read.blank) return;
        if (!read.ok || !(read.value > 0)) { fail(`${at}.measurements.${dim}`, `Size ${size}: the ${labelOf(dim).toLowerCase()} must be a number above zero.`); return; }
        measurements[dim] = Math.round(read.value * 100) / 100;
        const p = readProvenance(prov[dim]);
        if (p) provenance[dim] = p;
        used.add(dim);
      });
      out.push({ size, measurements, provenance });
    });
    if (!used.size && !errors.some((x) => /measurements/.test(x.field))) fail('sizes', 'No size has a measurement Fynd can read.');
    methods.registry = registryFor(used);
    used.forEach((dim) => {
      if (!isMethod(dim, how[dim])) fail(`methods.${dim}`, `Choose how the chart measures the ${labelOf(dim).toLowerCase()} — or “The chart doesn’t say”.`);
      else methods[dim] = how[dim];
    });
    if (!errors.length && CHART_TYPES.includes(type)) {
      out.forEach((e, i) => Object.keys(e.measurements).forEach((dim) => {
        const range = rangeFor(type, dim, methods[dim], unit);
        if (range && (e.measurements[dim] < range[0] || e.measurements[dim] > range[1])) {
          fail(`sizes.${i}.measurements.${dim}`, `Size ${e.size}: ${labelOf(dim).toLowerCase()} measured this way should be between ${range[0]} and ${range[1]} ${unit} for ${LOWER_TYPES.includes(type) ? CHART_TYPE_LABELS[type].toLowerCase() : `a ${CHART_TYPE_LABELS[type].toLowerCase()}`}.`);
        }
      }));
    }
    /* a chart read from a product page (a link, the extension) is a catalogue candidate: how its sleeves are
       attached comes only from evidence about the product, never from the shopper — so any `construction`
       sent with it is not read, and its seam measurements stay unknown */
    if (errors.length) return { chart: null, errors, reason: 'invalid-chart' };
    return { chart: { type, brand, name, url, unit, methods, measures: 'finished-garment', sizes: out }, errors: [], reason: null };
  }

  /* one value in the other unit, converted once from what was typed:
     centimetres to a tenth, inches to a hundredth (a quarter inch is
     kept exactly) */
  const CM_PER_INCH = 2.54;
  function convertValue(value, from, to) {
    if (from === to) return value;
    return from === 'in' ? Math.round(value * CM_PER_INCH * 10) / 10 : Math.round((value / CM_PER_INCH) * 100) / 100;
  }

  const FitCandidate = { readCandidate, readChart, MAX_SIZES, SOURCES, convertValue, rangeFor, METHODS, DIMS, LABELS, TYPES, TYPE_LABELS, CHART_TYPE_LABELS, CHART_TYPES, registryFor, familyOf, UPPER_TYPES, LOWER_TYPES, LOWER_DIMS, LOWER_LABELS, LOWER_METHODS, dimsFor, labelOf, FAMILY, typeFromName, typeOf, otherFamily, LIMITS, REGISTRY, NOT_STATED, CONSTRUCTIONS };
  global.FitCandidate = FitCandidate;
  if (typeof module !== 'undefined' && module.exports) module.exports = FitCandidate;
})(typeof window !== 'undefined' ? window : globalThis);
