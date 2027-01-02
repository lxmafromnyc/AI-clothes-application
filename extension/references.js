/* =========================================================
   Fynd extension — the shopper's reference garments

   A reference garment is one the shopper already owns and likes, with
   its own finished-garment measurements, laid flat. Two kinds:

     saved in this browser   kept in chrome.storage.local, as many as the
                             shopper saves (any kind, each with its own
                             stable id), and nowhere else: never sent to
                             Fynd's server except inside the one
                             comparison request it is used for, and never
                             synced to a Fynd account
     on the Fynd profile     the signed-in shopper's own, read with their
                             session (api.js savedGarments)

   Both have the Fit Profile's own shape and rules (vendor/
   fit-profile-schema.js, the one the server reads a garment sent with a
   comparison by): the four measurements by the form's methods, and the
   other ways the guide allows (length and sleeve from the centre back,
   shoulders across their broadest part), each in its plausible range.

   eligibility(garment, review) is a check before asking, never a
   comparison: whether the garment has at least three measurements taken
   the same way as this chart's, chest among them (the engine's own
   minimum), and for each one it hasn't, why and what would add it. A
   measurement taken from a seam is never counted: how the product's
   sleeves are attached isn't known from its page. Fynd's server still
   decides everything; this only keeps a request that can't succeed from
   being made, and says what to measure instead.
   ========================================================= */

(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./vendor/fit-profile-schema.js'));
  else root.FyndReferences = factory(root.FitProfileSchema);
})(typeof self !== 'undefined' ? self : this, function (Schema) {
  'use strict';

  const KEY = 'fyndGuestGarments';
  /* the list as kept: { v: 2, items: [{ id, type, garment }] }. A save never replaces another
     garment: a new one gets a new id; only the id being edited is changed. */
  const VERSION = 2;
  const MAX_ITEMS = 30;
  const ID = /^[a-z0-9-]{1,40}$/;
  const newId = (taken) => {
    let id;
    do { id = `g-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`; } while (taken.has(id));
    return id;
  };
  /* a top's four, and the lower body's own (pants, jeans, sweatpants, shorts): each garment measured by its family's */
  const UPPER_DIMS = ['chestWidth', 'bodyLength', 'shoulderWidth', 'sleeveLength'];
  const LOWER_DIMS = Schema.LOWER_MEASURE_KEYS.slice();
  const DIMS = UPPER_DIMS.concat(LOWER_DIMS);
  /* the kinds a garment may be saved as: the three tops, and pants, jeans, sweatpants and shorts */
  const TYPES = Schema.REFERENCE_TYPES.slice();
  const isLower = (type) => Schema.LOWER_TYPES.includes(type);
  const dimsFor = (type) => (isLower(type) ? LOWER_DIMS : UPPER_DIMS);
  /* a garment's family by what it holds, when its kind isn't given: a waist or an inseam is a lower-body garment's */
  const typeOf = (garment, type) => type || (LOWER_DIMS.some((d) => garment && garment.anchor && garment.anchor.measurements && typeof garment.anchor.measurements[d] === 'number') ? 'jeans' : 'hoodies');
  /* measured from a seam: comparable only when both garments' sleeves are known to be attached the same way */
  const SEAM = { shoulderWidth: 'seam-to-seam', sleeveLength: 'shoulder-seam-to-cuff' };
  /* the chest taken flat or around: the engine converts one to the other, marked estimated */
  const CHEST_CONVERTS = ['flat-width-armpit-to-armpit', 'garment-circumference'];

  /* the ways the guide takes each measurement: the form's own, then the other way it allows */
  const WAYS = Object.fromEntries(DIMS.map((d) => [d, [Schema.ALL_MEASURES[d].method].concat(Schema.ALTERNATE_MEASURES[d] ? [Schema.ALTERNATE_MEASURES[d].method] : [])]));
  const WAY_WORDS = {
    'flat-width-armpit-to-armpit': 'flat, armpit to armpit',
    'high-point-shoulder-to-hem': 'from the top of the shoulder to the hem',
    'center-back-to-hem': 'from the centre back of the neck to the hem',
    'seam-to-seam': 'seam to seam',
    'broadest-part-of-shoulders': 'across the broadest part of the shoulders',
    'shoulder-seam-to-cuff': 'from the shoulder seam to the cuff',
    'center-back-to-cuff': 'from the centre back of the neck to the cuff',
    'garment-circumference': 'all the way around',
    'flat-waistband-width': 'laid flat, across the waistband',
    'waist-circumference': 'all the way around the waistband',
    'flat-hip-width': 'laid flat, across the hips',
    'hip-circumference': 'all the way around the hips',
    'crotch-seam-to-hem': 'from the crotch seam to the hem',
    'crotch-seam-to-front-waistband': 'from the crotch seam to the front waistband',
    'flat-thigh-width-below-crotch': 'laid flat, across the thigh below the crotch',
    'waistband-top-to-hem': 'from the top of the waistband to the hem'
  };
  const LABEL = { chestWidth: 'Chest', bodyLength: 'Length', shoulderWidth: 'Shoulders', sleeveLength: 'Sleeve', waistWidth: 'Waist', hipWidth: 'Hips', inseam: 'Inseam', frontRise: 'Front rise', thighWidth: 'Thigh', outseam: 'Outseam' };

  /* ---------- reading and writing the browser's own copy ---------- */
  /* a garment as the guide reads it, or its errors: the server's own rules */
  function check(type, garment) {
    if (!TYPES.includes(type)) return { garment: null, errors: [{ field: 'type', message: 'Choose a top (a T-shirt, hoodie, sweater, shirt, jacket or any other) or a pair of pants, jeans, sweatpants or shorts.' }] };
    const got = Schema.normaliseGuide({ garments: { [type]: garment } });
    const read = got.answers && got.answers.garments && got.answers.garments[type];
    if (got.errors.length || !read || !read.anchor) return { garment: null, errors: got.errors.length ? got.errors : [{ field: 'measurements', message: 'Add the garment’s measurements.' }] };
    return { garment: read, errors: [] };
  }
  /* every item as stored, readable or not: a list kept by the first version (one garment per kind)
     is read as items with stable ids. Writes keep each item they don't target exactly as it was —
     one the guide can't read today (an older shape, a rule since tightened) is never dropped. */
  async function stored(storage) {
    let kept = null;
    try { kept = ((await storage.get(KEY)) || {})[KEY] || null; } catch (err) { kept = null; }
    if (kept && Array.isArray(kept.items)) return kept.items.slice();
    if (kept && typeof kept === 'object') return Object.keys(kept).filter((k) => k !== 'v' && k !== 'items' && kept[k]).map((k) => ({ id: `legacy-${k}`, type: k, garment: kept[k] }));
    return [];
  }
  /* what can be used, as [{ id, type, garment }]: only garments the guide still reads, each as it reads it */
  async function load(storage) {
    const raw = await stored(storage);
    const seen = new Set();
    const out = [];
    raw.slice(0, MAX_ITEMS).forEach((x) => {
      if (!x || typeof x.id !== 'string' || !ID.test(x.id) || seen.has(x.id)) return;
      const c = check(x.type, x.garment);
      if (!c.garment) return;
      seen.add(x.id);
      out.push({ id: x.id, type: x.type, garment: c.garment });
    });
    return out;
  }
  /* a new garment (no id) is added beside the others; one with an id replaces only itself */
  async function save(storage, type, garment, id) {
    const c = check(type, garment);
    if (!c.garment) return { ok: false, errors: c.errors };
    const all = await stored(storage);
    const at = id ? all.findIndex((x) => x && x.id === id) : -1;
    if (id && at < 0) return { ok: false, errors: [{ field: 'id', message: 'That garment is no longer saved in this browser.' }] };
    if (at < 0 && all.length >= MAX_ITEMS) return { ok: false, errors: [{ field: 'id', message: `This browser keeps up to ${MAX_ITEMS} garments: remove one first.` }] };
    const item = { id: at >= 0 ? id : newId(new Set(all.map((x) => x && x.id))), type, garment: c.garment };
    if (at >= 0) all[at] = item; else all.push(item);
    await storage.set({ [KEY]: { v: VERSION, items: all } });
    return { ok: true, item, garment: c.garment, errors: [] };
  }
  /* only the garment asked: every other item stays as stored */
  async function remove(storage, id) {
    const all = await stored(storage);
    await storage.set({ [KEY]: { v: VERSION, items: all.filter((x) => !(x && x.id === id)) } });
  }

  /* ---------- what a garment holds, measurement by measurement ---------- */
  /* { dim: { method: value } }, from its four (by its own methods) and its other ways */
  function measured(garment) {
    const a = garment && garment.anchor;
    const m = (a && a.measurements) || {};
    const out = Object.fromEntries(DIMS.map((d) => [d, {}]));
    DIMS.forEach((d) => {
      const v = typeof m[d] === 'number' ? m[d] : null;
      if (v !== null) out[d][(a.methods && a.methods[d]) || Schema.ALL_MEASURES[d].method] = v;
    });
    ((a && a.alternates) || []).forEach((x) => { if (x && out[x.dimension] && typeof x.value === 'number' && x.method) out[x.dimension][x.method] = x.value; });
    return out;
  }
  const countMeasured = (garment, type) => dimsFor(typeOf(garment, type)).filter((d) => Object.keys(measured(garment)[d]).length).length;

  /* ---------- before asking: could this garment be compared with this chart? ----------
     type: the garment's own kind. A top: at least three measurements taken the same way as the chart's, the chest
     among them (the engine's minimum, as ever). A pair of pants, jeans, sweatpants or shorts: the waist and at
     least one more of the lower body's own. Whether the kinds go together at all (a top beside jeans never does)
     is assets/garment-families.js compatible, asked first by the panel */
  function eligibility(garment, review, type) {
    const kind = typeOf(garment, type);
    const lower = isLower(kind);
    const key = lower ? 'waistWidth' : 'chestWidth';
    const minimum = lower ? 2 : 3;
    const own = dimsFor(kind);
    const have = measured(garment);
    const lines = [];
    const asks = [];
    const compatible = [];
    const unit = garment && garment.anchor && garment.anchor.measurements && garment.anchor.measurements.unit;
    if (!unit || !have[key] || !Object.keys(have[key]).length || countMeasured(garment, kind) < minimum) {
      lines.push({ dim: null, why: 'unmeasured', text: lower
        ? 'This pair needs its own measurements, laid flat — the waist and at least one more — before Fynd can compare it.'
        : 'This garment needs its own measurements, laid flat — at least three, chest included — before Fynd can compare it.' });
    }
    const cols = review ? review.columns.filter((c) => c.dim && review.rows.some((r) => r.cells[c.index] && typeof r.cells[c.index].value === 'number')) : [];
    own.forEach((d) => {
      const col = cols.find((c) => c.dim === d);
      if (!col) { lines.push({ dim: d, why: 'not-in-chart', text: `${LABEL[d]}: this chart doesn’t give it.` }); return; }
      const m = col.method;
      if (!m || m === 'not-stated') { lines.push({ dim: d, why: 'method-not-stated', text: `${LABEL[d]}: the chart doesn’t say how it’s measured, so it isn’t compared.` }); return; }
      if (SEAM[d] === m) { lines.push({ dim: d, why: 'construction', text: `${LABEL[d]}: the chart measures it ${WAY_WORDS[m]}, from a seam, and how this product’s sleeves are attached isn’t known — Fynd doesn’t assume it, so it isn’t compared.` }); return; }
      const same = typeof have[d][m] === 'number';
      const converts = d === 'chestWidth' && CHEST_CONVERTS.includes(m) && CHEST_CONVERTS.some((x) => typeof have[d][x] === 'number');
      if (same || converts) { compatible.push(d); return; }
      const can = WAYS[d].includes(m);
      if (can) asks.push({ dim: d, method: m });
      lines.push({ dim: d, why: can ? 'measure' : 'method-unsupported', text: can
        ? `${LABEL[d]}: the chart measures it ${WAY_WORDS[m]}. Add your garment’s ${LABEL[d].toLowerCase()} measured that way.`
        : `${LABEL[d]}: the chart measures it ${WAY_WORDS[m] || 'another way'}, which Fynd can’t take from your garment here.` });
    });
    const enough = compatible.length >= minimum && compatible.includes(key);
    const eligible = enough && !lines.some((l) => l.why === 'unmeasured');
    if (!enough && !lines.some((l) => l.why === 'unmeasured')) {
      lines.unshift({ dim: null, why: 'too-few', text: lower
        ? `Fynd needs the waist and at least one more measurement taken the same way on both — this pair has ${compatible.length} for this chart${compatible.includes(key) || !cols.some((c) => c.dim === key) ? '' : ', and not the waist'}.`
        : `Fynd needs at least three measurements taken the same way on both, chest included — this garment has ${compatible.length} for this chart${compatible.includes(key) || !cols.some((c) => c.dim === key) ? '' : ', and not the chest'}.` });
    }
    return { eligible, compatible, lines, asks };
  }

  /* the garment as a comparison request carries it (the server reads it with the same guide) */
  const reference = (type, garment) => ({ type, garment: { favorite: 'perfect', anchor: garment.anchor } });

  return { KEY, VERSION, MAX_ITEMS, DIMS, UPPER_DIMS, LOWER_DIMS, dimsFor, isLower, TYPES, WAYS, WAY_WORDS, LABEL, SEAM, check, load, save, remove, measured, countMeasured, eligibility, reference };
});
