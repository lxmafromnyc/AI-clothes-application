/* =========================================================
   Fynd — one size, checked against the garment the shopper owns

   A shopper looking at a product's sizes may ask about any one of them
   (`targetSize` on POST /api/size-recommendation?estimate=1 and
   ?compare=1). The answer is that size's own figures, read out of an
   answer the engine has already given: nothing is scored, ranked or
   worked out here but the wording.

     read(record, value)   the size asked for, held to the record's own
                           published labels: exactly one of them, spelled
                           as published — never a near one. A label the
                           product's body-size guide lists in another view
                           (Nike's "L Tall") is its own answer, "not in the
                           chart compared", never read as L
     garmentCheck(…)       garment against garment, from engine.compare():
                           for each measurement compared, both values, the
                           signed difference (this size minus the garment
                           owned), the unit, the method, and the engine's own
                           class for it (engine.recommend's fitBySize)
     bodyCheck(…)          body chart against body chart, from
                           engine.recommend(): the two published chest ranges
                           and where the owned size's falls in this one — no
                           difference, and no tighter or roomier: a body chart
                           says nothing about how much room a garment has

   A size check is never a recommendation, and says so (`note`).
   ========================================================= */

'use strict';

const engine = require('./engine');
const methods = require('./methods');
const decision = require('./decision');

const MAX_LABEL = 40;
const NOTE = 'Checking a size shows how it compares. It isn’t a recommendation.';
const DIM_LABELS = { chestWidth: 'Chest', bodyLength: 'Length', shoulderWidth: 'Shoulders', sleeveLength: 'Sleeves', waistWidth: 'Waist', hipWidth: 'Hips', inseam: 'Inseam', frontRise: 'Rise', thighWidth: 'Thigh', outseam: 'Outseam' };

/* { size: null } when none is asked for; { size }; { size: null, elsewhere }
   for a label only the product's body-size guide lists; or { error } */
function read(record, value) {
  if (value === undefined || value === null) return { size: null };
  if (typeof value !== 'string' || !value.trim() || value.length > MAX_LABEL) {
    return { error: { error: 'Choose one of this product’s sizes.', reason: 'invalid-target-size', sizes: record.sizes.slice() } };
  }
  if (record.sizes.includes(value)) return { size: value };
  const guide = record.bodyGuide && Array.isArray(record.bodyGuide.sizes) ? record.bodyGuide.sizes : [];
  if (guide.includes(value)) return { size: null, elsewhere: value };
  return { error: { error: 'That isn’t one of this product’s sizes.', reason: 'unknown-target-size', sizes: record.sizes.slice() } };
}

const unavailable = (size, code, message, comparisonType) => ({ size, status: 'unavailable', comparisonType: comparisonType || null, reasons: [{ code, message }], rows: [], notCompared: [], note: NOTE });

/* a size that is only in the product's body-size guide, in another view of it */
const elsewhereCheck = (label) => unavailable(label, 'size-not-in-compared-chart', `${label} is in this product’s body-size guide, but not in the chart Fynd compares, so it can’t be checked. Nothing is read from another size in its place.`);

/* a difference as a shopper reads it, to the hundredth — the engine's own
   figure and direction; "about the same" where the engine calls it the same */
function differenceWords(dim, x, unit) {
  const said = `${x.difference > 0 ? '+' : x.difference < 0 ? '−' : ''}${Math.abs(x.difference)} ${unit}`;
  if (x.direction === 'same') return x.difference === 0 ? 'the same' : `about the same (${said})`;
  return `${Math.abs(x.difference)} ${unit} ${engine.COMPARE_WORDS[dim][x.direction]}`;
}

/* c: engine.compare()'s answer; fitBySize: engine.recommend()'s classes for
   the same two garments, or [] when it gave none */
function garmentCheck(c, record, size, fitBySize) {
  const type = 'garment-to-garment';
  const row = c && Array.isArray(c.sizes) ? c.sizes.find((s) => s.size === size) : null;
  if (!row) return unavailable(size, 'size-not-measured', `${record.brand} publishes no garment measurements for size ${size} that Fynd can compare.`, type);
  const classes = ((fitBySize || []).find((f) => f.size === size) || {}).dimensions || {};
  const dims = engine.dimsOf(record.category).filter((d) => row.dimensions[d]);
  const rows = dims.filter((d) => row.dimensions[d].compared).map((d) => {
    const x = row.dimensions[d];
    const method = x.measurement ? x.measurement.method : null;
    const fit = classes[d] && classes[d].class ? classes[d].class : null;
    return {
      dim: d,
      label: DIM_LABELS[d],
      reference: x.reference,
      target: x.candidate,
      difference: x.difference,
      unit: c.unit,
      differenceWords: differenceWords(d, x, c.unit),
      direction: x.direction,
      method,
      methodWords: methods.methodWords(d, method),
      withinTolerance: x.withinTolerance,
      estimated: x.estimated || null,
      fitClass: fit,
      fitWords: fit ? engine.CLASS_WORDS[fit] : null
    };
  });
  const notCompared = dims.filter((d) => !row.dimensions[d].compared).map((d) => ({ dim: d, label: DIM_LABELS[d], why: row.dimensions[d].why }));
  /* a size missing a measurement the others are compared on: its figures stand, its place doesn't */
  const ranked = row.score !== null && row.score !== undefined;
  const outside = ranked ? decision.bandReasons(c, record, row) : [];
  return {
    size,
    status: 'compared',
    comparisonType: type,
    /* inside the same limits a recommended size is held to; null when it isn't ranked */
    meetsCriteria: ranked ? outside.length === 0 : null,
    reasons: ranked ? outside.map((r) => ({ code: r.code, dim: r.dim || null })) : [{ code: 'size-not-ranked', message: row.unranked || null }],
    rows,
    notCompared,
    note: NOTE
  };
}

const POSITION_WORDS = { inside: 'falls inside this size’s range', below: 'falls below this size’s range', above: 'falls above this size’s range' };

/* r: engine.recommend()'s body-chart answer; owned and ownedSize: the exact
   product the shopper owns, whose chart the body range was read from */
function bodyCheck(r, record, size, owned, ownedSize) {
  const type = 'body-to-body-chart';
  if (!r || r.method !== 'body-chart') return unavailable(size, 'no-body-chart', 'There’s no body-size chart on both sides to set this size beside.');
  const row = (r.fitBySize || []).find((f) => f.size === size);
  const chart = row && row.dimensions.chestWidth && row.dimensions.chestWidth.chart;
  const own = engine.bodyRange(owned, ownedSize);
  if (!chart || !own) return unavailable(size, 'size-not-measured', `${record.brand}’s body-size chart gives no chest for size ${size}.`, type);
  return {
    size,
    status: 'compared',
    comparisonType: type,
    meetsCriteria: null,
    reasons: [],
    rows: [{
      dim: 'chest',
      label: 'Body chest',
      /* each chart's own published text; never subtracted from one another */
      reference: own.text,
      referenceUnit: owned.units,
      target: chart.text,
      targetUnit: record.units,
      difference: null,
      method: 'body-circumference',
      methodWords: methods.methodWords('chest', 'body-circumference'),
      position: chart.yourChest,
      positionWords: POSITION_WORDS[chart.yourChest] || null,
      estimated: chart.estimated ? `${record.brand} gives one chest value per size, so each size’s range is Fynd’s estimate` : null,
      fitClass: null,
      fitWords: null
    }],
    notCompared: [],
    note: NOTE
  };
}

module.exports = { read, garmentCheck, bodyCheck, elsewhereCheck, unavailable, NOTE };
