/* =========================================================
   Fynd — a body-size estimate from the garment the shopper owns, by its
   exact product and the size on its label

   A shopper who owns, say, a Nike Club Fleece hoodie in M hasn't measured
   it. If Fynd holds that exact product's record, checked and approved,
   and the record carries the brand's body-size chart, the chart says who
   an M is cut for: a body-chest range. That range is evidence about the
   shopper's body, from a label — never a measurement of their garment.

   This module decides whether such an estimate may be made, and makes it
   with the engine's existing method alone (engine.recommend, held to the
   decision's policy, ./decision.js):

     the owned product   found only by its own link (chart.recordFor), or
                         by an id from Fynd's own list when the link is
                         exactly that record's stored link
                         (chart.recordById), or, with no id (a garment
                         saved on the fit profile keeps its link alone),
                         when exactly one record stores that very link —
                         never by brand or name, and never another record
                         of the same brand
     its record          verified (schema.isVerified: a human approval the
                         schema reads), of a covered kind, with a body
                         chest for the size on the label
     the sizing line     the shopper's, when it agrees with the record's
                         size scale; else the record's own, said so
                         (lineFrom 'record'); a disagreement refuses
     the garment         known by its label only: a garment with
                         measurements of its own is compared garment to
                         garment instead (compare(), via 'compare') —
                         never this estimate
     the target          the same family of top (fleece with fleece,
                         T-shirts with T-shirts); verified, which the
                         decision checks before anything else

   The estimate is built from a profile holding only the brand, the size,
   the line and the shopper's own fit answers — no product, no
   measurements — so decide() can only take the recommend() path, and
   recommend() reads the label against the one record passed to it
   (decision opts.records), the exact product owned. Only the body chest
   is read (schema BODY_DIMENSIONS); the guide's waist, hip and height are
   display-only (./body-guide.js). The answer's resultType is the
   decision's own ('body-estimate' whenever the engine made the estimate,
   whatever the outcome — a size only with OK; null when the decision
   stopped before it, an unverified target), never 'garment-comparison':
   a garment comparison here is a fault, thrown, never returned.
   ========================================================= */

'use strict';

const sizingSchema = require('./schema');
const engine = require('./engine');
const chart = require('./chart');
const records = require('./records');
const decision = require('./decision');
const ProfileSchema = require('../../assets/fit-profile-schema.js');

/* a sizing line's size scale, as the engine reads it (engine scaleOf) */
const SCALE = { men: 'men', unisex: 'men', women: 'women' };
const RECORD_ID = /^[a-z0-9-]{1,120}$/;

/* why an estimate can't be made, each in a shopper's words */
const REASONS = {
  'no-product-link': 'Fynd needs the link to the exact product you own to read its size chart.',
  'no-record': 'Fynd holds no sizing record for that exact product.',
  'unverified-data': 'This product’s size chart hasn’t been checked against the brand’s own page and approved yet, so Fynd won’t estimate from it.',
  'category-not-covered': 'Estimates cover hoodies, sweatshirts and T-shirts so far.',
  'no-body-chart': 'Fynd holds no body-size chart for this product, so it has no body chest to estimate from.',
  'type-mismatch': 'That product isn’t the kind of garment you said it is.',
  'size-not-given': 'Choose the size on your garment’s label.',
  'size-not-sold': 'That product isn’t sold in that size.',
  'size-not-in-chart': 'The brand’s chart gives no body chest for that size.',
  'line-mismatch': 'The sizing line you chose isn’t the one this product is sized in.',
  'line-unknown': 'Fynd can’t tell whether this product is sized men’s, women’s or unisex.',
  'measured-reference': 'Your garment has measurements of its own, so Fynd compares it garment to garment instead of estimating.',
  'family-mismatch': 'A T-shirt’s size says nothing about a hoodie’s, or the other way round, so Fynd won’t estimate across them.'
};
const reason = (code) => ({ code, message: REASONS[code] });

/* The record of the exact product at this link, or null: its own link, or
   an id from Fynd's list used only when the link is exactly that record's.
   With no id, the one record that stores exactly this link; an id that is
   given and isn't that record's is never passed over */
function ownedRecord(url, recordId) {
  if (typeof url !== 'string' || !url) return null;
  const checked = chart.checkUrl(url);
  if (checked.error || !checked.brand) return null;
  const found = chart.recordFor(checked);
  if (found) return found;
  if (recordId !== undefined && recordId !== null) return typeof recordId === 'string' && RECORD_ID.test(recordId) ? chart.recordById(recordId, checked) : null;
  const stored = records.all().filter((r) => chart.recordById(r.id, checked));
  return stored.length === 1 ? stored[0] : null;
}

/* the sizes whose body chest the record's chart gives (engine.bodyRange) */
const chartSizes = (r) => (r.charts && r.charts.body && r.charts.body.dimensions && r.charts.body.dimensions.chest
  ? r.sizes.filter((s) => engine.bodyRange(r, s)) : []);

/* Whether a product's record, owned in some size, can stand for an
   estimate at all — before the size or the line is known:
   { eligible, reasons, sizes, line } */
function recordEligibility(owned) {
  if (!owned) return { eligible: false, reasons: [reason('no-record')], sizes: [], line: null };
  const reasons = [];
  /* a top with a body method (its EASE): the other tops, outerwear and bottoms are compared garment to garment only */
  if (!engine.CATEGORY_PARAMS[owned.category] || !engine.CATEGORY_PARAMS[owned.category].ease) reasons.push(reason('category-not-covered'));
  if (!sizingSchema.isVerified(owned)) reasons.push(reason('unverified-data'));
  const sizes = chartSizes(owned);
  if (!sizes.length) reasons.push(reason('no-body-chart'));
  return { eligible: !reasons.length, reasons, sizes, line: SCALE[owned.line] ? owned.line : null };
}

/* any measurement of the garment's own, by the fit profile's keys */
const measured = (anchor) => Boolean(anchor && anchor.measurements
  && ProfileSchema.GARMENT_MEASURE_KEYS.some((k) => typeof anchor.measurements[k] === 'number' && Number.isFinite(anchor.measurements[k])));

/* Whether this garment — the owned record, the size on its label, its
   line — can stand for an estimate:
   { eligible, reasons, size, line, lineFrom, sizes } */
function eligibility(owned, garment, type) {
  const base = recordEligibility(owned);
  const reasons = base.reasons.slice();
  const anchor = garment && garment.anchor;
  if (!owned) return { eligible: false, reasons, size: null, line: null, lineFrom: null, sizes: [] };
  if (type && owned.category !== type) reasons.push(reason('type-mismatch'));
  if (measured(anchor)) reasons.push(reason('measured-reference'));
  /* the record's own label, as the shopper chose it from the product's sizes */
  const asked = anchor && typeof anchor.size === 'string' ? anchor.size.trim().toUpperCase() : '';
  const size = asked ? owned.sizes.find((s) => s.toUpperCase() === asked) || null : null;
  if (!asked) reasons.push(reason('size-not-given'));
  else if (!size) reasons.push(reason('size-not-sold'));
  else if (base.sizes.length && !base.sizes.includes(size)) reasons.push(reason('size-not-in-chart'));
  let line = null;
  let lineFrom = null;
  const said = garment && typeof garment.line === 'string' ? garment.line : null;
  if (said && said !== 'not-sure') {
    if (SCALE[said] !== owned.sizeScale) reasons.push(reason('line-mismatch'));
    else { line = said; lineFrom = 'shopper'; }
  } else if (base.line && SCALE[base.line] === owned.sizeScale) {
    line = base.line;
    lineFrom = 'record';
  } else reasons.push(reason('line-unknown'));
  return { eligible: !reasons.length, reasons, size, line, lineFrom, sizes: base.sizes };
}

/* The profile the estimate is made from: the target's kind of top holding
   only the owned brand, the size on its label, the line and the shopper's
   own fit answers — no product and no measurements, so it is never a
   reference garment (decision hasReference) and never a garment */
function estimateProfile(owned, garment, size, line, category) {
  const profile = ProfileSchema.empty();
  profile.garments = {
    [category]: {
      favorite: garment && typeof garment.favorite === 'string' ? garment.favorite : null,
      line,
      fitGoal: garment && typeof garment.fitGoal === 'string' ? garment.fitGoal : null,
      troubleZones: garment && Array.isArray(garment.troubleZones) ? garment.troubleZones.filter((z) => typeof z === 'string') : null,
      anchor: { brand: owned.brand, size }
    }
  };
  return profile;
}

/* The estimate for one target, from one garment the shopper owns
   (`garment`: one type's answers in the fit profile's shape; `type`: that
   type). { estimate: { eligible, reasons, owned }, decision,
   recommendation, resultType } — decision null when not eligible. */
function estimateFor(garment, type, target, recordId) {
  const anchor = garment && garment.anchor;
  const url = anchor && anchor.product && typeof anchor.product.url === 'string' ? anchor.product.url : null;
  const owned = url ? ownedRecord(url, recordId) : null;
  const check = url ? eligibility(owned, garment, type) : { eligible: false, reasons: [reason('no-product-link')], size: null, line: null, lineFrom: null };
  const reasons = check.reasons.slice();
  if (owned && target && engine.FAMILY[owned.category] !== engine.FAMILY[target.category]) reasons.push(reason('family-mismatch'));
  const ownedOut = owned ? { id: owned.id, brand: owned.brand, name: owned.product.name, category: owned.category, size: check.size, line: check.line, lineFrom: check.lineFrom } : null;
  if (reasons.length) return { estimate: { eligible: false, reasons, owned: ownedOut }, decision: null, recommendation: null, resultType: null };

  const profile = estimateProfile(owned, garment, check.size, check.line, target.category);
  const { decision: d, detail } = decision.decideWithDetail(profile, target, { via: 'recommend', records: [owned] });
  /* never a garment comparison: the profile holds no garment to compare */
  if (d.comparison === 'garment-to-garment' || d.method === 'reference-garment' || d.via === 'compare') {
    throw new Error('estimate: a body-size estimate became a garment comparison');
  }
  const r = detail.recommend;
  return {
    estimate: { eligible: true, reasons: [], owned: ownedOut },
    decision: d,
    recommendation: r ? decision.heldRecommendation(r, d) : null,
    resultType: decision.resultTypeOf(d)
  };
}

module.exports = { REASONS, ownedRecord, recordEligibility, eligibility, estimateProfile, estimateFor };
