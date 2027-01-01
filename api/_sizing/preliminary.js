/* =========================================================
   Fynd — a preliminary estimate from store charts nobody has checked

   A verified answer (./decision.js, ./estimate.js) needs a human approval
   of every record it rests on (schema.isVerified). Until one exists, the
   charts Fynd holds can still say something useful, as long as it is never
   mistaken for that. This module makes that second, separate answer:

     { verificationStatus: 'UNVERIFIED_PRELIMINARY',
       label: 'Based on unchecked store charts', … }

   It travels beside the verified decision (`preliminary` on POST
   ?estimate=1), never in it: it carries no `outcome`, is never "OK", and
   changes nothing the decision said. It is made only while the decision is
   missing or INSUFFICIENT_DATA and at least one of the two records lacks
   its approval; with both approved, or a decision of OK or NO_MATCH, there
   is none (null). The server alone decides that. No request can ask for it.

   ---------------------------------------------------------
   What may be read
   ---------------------------------------------------------
     the garment owned   only by its own link (estimate.ownedRecord), in
                         exactly the size on its label; never by brand or
                         name, never one with the shopper's own measurements
     both records        schema.preliminaryRecord: complete, sourced, and
                         not captured from a shopper's browser
     each measurement    schema.preliminaryEligibility: every rule an
                         approved one is held to, but the approval

   ---------------------------------------------------------
   What is compared with what
   ---------------------------------------------------------
     both publish the garment    garment against garment
                                 (engine.rankedComparison): the engine's
                                 ranking, its three-measurements-with-the-
                                 chest minimum, and the decision's own bands
                                 (decision.walkRanking). If that can't be
                                 done, that is the answer: never a body
                                 chart in its place
     else both publish the body  body chart against body chart
                                 (engine.recommend, bodyChartOnly), held to
                                 the decision's policy (fromRecommend)
     one of each                 nothing. A flat garment width and the way
                                 around a body are never subtracted, and no
                                 assumed room stands in between them
   No score, tolerance or class is defined here.
   ========================================================= */

'use strict';

const sizingSchema = require('./schema');
const engine = require('./engine');
const decision = require('./decision');
const estimates = require('./estimate');
const sizing = require('./records');
const sizeCheck = require('./size-check');
const ProfileSchema = require('../../assets/fit-profile-schema.js');
const Families = require('../../assets/garment-families.js');

const CONTRACT = 'fynd-preliminary-estimate/1';
const VERIFICATION_STATUS = 'UNVERIFIED_PRELIMINARY';
const LABEL = 'Based on unchecked store charts';
const STATUSES = { ESTIMATE: 'estimate', NO_MATCH: 'no-match', UNAVAILABLE: 'unavailable' };

/* why there is none, in a shopper's words; the codes ./estimate.js already has keep its words */
const REASONS = {
  'ineligible-record': 'The size chart Fynd holds for one of these garments isn’t complete enough to use, even for a preliminary estimate.',
  'body-vs-garment': 'One of these charts measures the body each size is for and the other measures the garment itself. Those are different measurements, so they can’t be compared, even as a preliminary estimate.'
};
const reason = (code, message) => ({ code, message: message || REASONS[code] || estimates.REASONS[code] });

/* the reasons ./estimate.js refuses a garment owned for that hold for any
   preliminary reading; its others are about the body chart or the sizing line,
   which garment against garment doesn't read */
const ANY_REASON = ['no-record', 'category-not-covered', 'type-mismatch', 'measured-reference', 'size-not-given', 'size-not-sold'];
const BODY_REASON = ['no-body-chart', 'size-not-in-chart', 'line-mismatch', 'line-unknown'];

/* a product with its brand, said once: "Nike Club", never "Nike Nike Club" */
const named = (r) => (r.product.name.toLowerCase().startsWith(r.brand.toLowerCase()) ? r.product.name : `${r.brand} ${r.product.name}`);
const hasBody = (r) => Boolean(r.charts.body && r.sizes.some((s) => engine.bodyRange(r, s)));

/* which product and which chart: where its numbers came from, and that nobody has checked them */
function side(record, kind, size) {
  const chart = record.charts[kind];
  return {
    id: record.id,
    brand: record.brand,
    name: record.product.name,
    words: named(record),
    url: record.product.url,
    size: size || null,
    verified: sizingSchema.isVerified(record),
    chart: chart ? { measures: chart.measures, title: chart.title || null, source: chart.source, retrievedAt: chart.retrievedAt, unit: record.units, provenance: sizing.recordFrom(record) } : null
  };
}

/* what is and isn't checked, said with every preliminary answer */
function disclaimerFor(owned, target) {
  const unchecked = [owned, target].filter((r) => r && !sizingSchema.isVerified(r));
  const whose = [...new Set(unchecked.map((r) => r.brand))].map((b) => `${b}’s`).join(' and ');
  return `This isn’t a verified match. Nobody has checked ${whose} published size chart${unchecked.length > 1 ? 's' : ''} for ${unchecked.length > 1 ? 'these garments' : owned && !sizingSchema.isVerified(owned) ? 'your garment' : 'this item'} yet, so treat it as a starting point.`;
}
const sourceLimits = (owned, target) => [owned, target].filter((r) => !sizingSchema.isVerified(r))
  .map((r) => `${named(r)}’s chart was ${sizing.recordFrom(r)}. Nobody has checked it since.`);

/* The garment owned as the engine reads a reference: its exact product and the
   size on its label — and, as in the fit profile, how well it fits and what is
   liked about it. Never a measurement of the shopper's. */
function referenceProfile(owned, garment, size) {
  const profile = ProfileSchema.empty();
  const anchor = garment.anchor || {};
  profile.garments = {
    [owned.category]: {
      favorite: typeof garment.favorite === 'string' ? garment.favorite : null,
      anchor: { brand: owned.brand, size, product: { url: owned.product.url, name: owned.product.name }, likes: Array.isArray(anchor.likes) ? anchor.likes : null }
    }
  };
  return profile;
}

/* each half returns { status, size, closest, alternative, summary, reasons, qualifiers, limitations,
   compared, notCompared, check(size) } */
const none = (reasons, extra) => Object.assign({ status: STATUSES.UNAVAILABLE, size: null, closest: null, alternative: null, summary: null, reasons, qualifiers: [], limitations: [], compared: [], notCompared: [], check: null }, extra || {});
const ownWords = (owned, size) => `your ${named(owned)}, Size ${size}`;

function garmentToGarment(owned, garment, size, target, unit) {
  const profile = referenceProfile(owned, garment, size);
  const options = { records: [owned], preliminary: true, unit };
  const { result, describe } = engine.rankedComparison(profile, target, options);
  if (!describe) {
    const why = result.missing[0];
    return none([reason(why.code, why.message)], { notCompared: result.notCompared || [] });
  }
  /* the exact product owned, in its own size, or nothing */
  if (!result.reference.product || result.reference.product.id !== owned.id || result.reference.size !== size) throw new Error('preliminary: compared with another garment');
  const walk = decision.walkRanking(result, target);
  const fit = engine.recommend(profile, target, options);
  const fitBySize = fit.status === 'ok' && fit.method === 'reference-garment' ? fit.fitBySize : [];
  const shared = { compared: result.dimensionsCompared, notCompared: result.notCompared, check: (s) => sizeCheck.garmentCheck(result, target, s, fitBySize) };
  if (!walk.chosen) {
    return none(walk.topReasons.map((r) => reason(r.code, decision.customerMessage(r, { brand: target.brand }))),
      Object.assign(shared, { status: STATUSES.NO_MATCH, closest: result.closest, limitations: result.caveats }));
  }
  const described = describe(walk.chosen.size);
  const above = walk.passedOver.map((r) => r.size);
  return Object.assign(none([]), shared, {
    status: STATUSES.ESTIMATE,
    size: walk.chosen.size,
    alternative: described.alternative && walk.acceptable(described.alternative) ? described.alternative : null,
    summary: `${target.brand} Size ${walk.chosen.size} is the closest eligible chart comparison to ${ownWords(owned, size)}.${above.length ? ` ${above.join(' and ')} ${above.length === 1 ? 'ranks' : 'rank'} closer overall, but ${above.length === 1 ? 'differs' : 'differ'} too much on at least one measurement.` : ''}`,
    qualifiers: walk.passedOver,
    limitations: described.caveats
  });
}

function bodyToBody(owned, garment, size, line, target) {
  const profile = estimates.estimateProfile(owned, garment, size, line, target.category);
  const r = engine.recommend(profile, target, { records: [owned], preliminary: true, bodyChartOnly: true });
  if (r.status !== 'ok') return none(r.missing.map((m) => reason(m.code, m.message)));
  if (r.method !== 'body-chart') throw new Error('preliminary: a body range was set against a garment');
  const held = decision.fromRecommend(r, target);
  const shared = { compared: ['chest'], qualifiers: held.qualifiers, limitations: r.caveats, check: (s) => sizeCheck.bodyCheck(r, target, s, owned, size) };
  if (held.outcome === decision.OUTCOMES.NO_MATCH) {
    const why = held.reasons.map((x) => reason(x.code, x.code === 'outside-size-range'
      ? `The chest range ${owned.brand}’s chart gives size ${size} is ${x.side === 'above-largest' ? 'above' : 'below'} everything ${target.brand}’s chart covers (its ${x.side === 'above-largest' ? 'largest' : 'smallest'} size is ${x.size}).`
      : decision.customerMessage(x, { brand: target.brand })));
    return none(why, Object.assign(shared, { status: STATUSES.NO_MATCH, closest: held.closest }));
  }
  if (held.outcome !== decision.OUTCOMES.OK) return none(held.reasons.map((x) => reason(x.code, decision.customerMessage(x, { brand: target.brand }))), shared);
  return Object.assign(none([]), shared, {
    status: STATUSES.ESTIMATE,
    size: held.size,
    alternative: held.alternative,
    summary: `${target.brand} Size ${held.size} is cut for the body chest closest to the one ${owned.brand}’s chart gives ${ownWords(owned, size)}. Both charts describe the body each size is for, not the garment.`
  });
}

/* whether a preliminary answer may stand beside this verified one */
function wanted(owned, target, answer) {
  const outcome = answer && answer.decision ? answer.decision.outcome : null;
  if (outcome === decision.OUTCOMES.OK || outcome === decision.OUTCOMES.NO_MATCH) return false;
  return [owned, target].some((r) => r && !sizingSchema.isVerified(r));
}

/* The preliminary estimate for one target from one garment the shopper owns,
   or null when none may stand. `answer`: what estimate.estimateFor gave for
   the same two. opts: { recordId, unit, targetSize } — targetSize as
   sizeCheck.read() returned it; with none, the size named is the one checked. */
function preliminaryFor(garment, type, target, answer, opts) {
  const o = opts || {};
  const anchor = garment && garment.anchor;
  const url = anchor && anchor.product && typeof anchor.product.url === 'string' ? anchor.product.url : null;
  const owned = url ? estimates.ownedRecord(url, o.recordId) : null;
  if (!wanted(owned, target, answer)) return null;

  let comparisonType = null;
  let kind = null;
  let found;
  const check = owned ? estimates.eligibility(owned, garment, type) : { reasons: [{ code: url ? 'no-record' : 'no-product-link' }], size: null };
  const only = (codes) => check.reasons.filter((r) => codes.includes(r.code)).map((r) => reason(r.code));
  const blocked = owned ? only(ANY_REASON) : check.reasons.map((r) => reason(r.code));
  if (blocked.length) found = none(blocked);
  /* garment against garment: any top beside any top (the garment families' rule); body chart against body chart:
     within the engine's body-chart groups, as ever (engine FAMILY) */
  else if ((owned.charts.garment && target.charts.garment) ? !Families.sameFamily(owned.category, target.category) : engine.FAMILY[owned.category] !== engine.FAMILY[target.category]) found = none([reason('family-mismatch')]);
  else if (![owned, target].every((r) => sizingSchema.preliminaryRecord(r).eligible)) found = none([reason('ineligible-record')]);
  else if (owned.charts.garment && target.charts.garment) {
    comparisonType = 'garment-to-garment';
    kind = 'garment';
    found = garmentToGarment(owned, garment, check.size, target, o.unit);
  } else if (hasBody(owned) && hasBody(target)) {
    comparisonType = 'body-to-body-chart';
    kind = 'body';
    const bodyBlocked = only(BODY_REASON);
    found = bodyBlocked.length ? none(bodyBlocked) : bodyToBody(owned, garment, check.size, check.line, target);
  } else found = none([reason('body-vs-garment')]);

  const asked = o.targetSize || { size: null };
  const shown = asked.size || found.size || found.closest;
  const checked = asked.elsewhere ? sizeCheck.elsewhereCheck(asked.elsewhere)
    : !shown ? null
      : found.check ? found.check(shown)
        : sizeCheck.unavailable(shown, found.reasons[0].code, found.reasons[0].message);
  const first = (r) => (r.charts.garment ? 'garment' : 'body');
  return {
    contract: CONTRACT,
    verificationStatus: VERIFICATION_STATUS,
    label: LABEL,
    status: found.status,
    comparisonType,
    /* an estimate's size: never called recommended, and never the decision's */
    estimatedSize: found.size,
    alternative: found.alternative,
    /* no-match: the nearest size, as explanation only */
    closest: found.closest,
    summary: found.summary,
    disclaimer: disclaimerFor(owned, target),
    reference: owned ? side(owned, kind || first(owned), check.size) : null,
    target: side(target, kind || first(target)),
    reasons: found.reasons,
    qualifiers: found.qualifiers,
    dimensionsCompared: found.compared,
    notCompared: found.notCompared.map((x) => ({ dim: x.dim, code: x.code, why: x.why })),
    limitations: owned && found.status !== STATUSES.UNAVAILABLE ? sourceLimits(owned, target).concat(found.limitations) : [],
    /* the sizes that can be asked about (targetSize), as published */
    sizes: found.check ? target.sizes.slice() : [],
    /* one size's figures, under the same status and label as everything else here */
    sizeCheck: checked ? Object.assign({ verificationStatus: VERIFICATION_STATUS, label: LABEL, isEstimate: Boolean(found.size) && checked.size === found.size }, checked) : null
  };
}

module.exports = { preliminaryFor, CONTRACT, VERIFICATION_STATUS, LABEL, STATUSES, REASONS };
