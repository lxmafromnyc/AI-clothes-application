/* =========================================================
   Fynd — a size suggestion for one product, from the shopper's own fit
   profile

   GET                      -> { products: [...] }     what Fynd has sizing for
   GET ?product=<id>        -> { recommendation }      for the signed-in shopper
   GET ?product=<id>&compare=1[&unit=in|cm]
                            -> { comparison }          their fit reference beside
                                                       every size (engine.compare)
   POST ?check=1  { target: { url, recordId? } | { brand, code }, reference? }
                            -> { check }               before comparing: can this
                                                       item be compared with this
                                                       reference? (see Checking first)
                                                       recordId: a pick from Fynd's
                                                       list, used only when url is
                                                       exactly that record's own
   POST ?product=<id>&estimate=1  { reference: { type, garment } } | { referenceType }
                            -> { estimate, decision,   a body-size estimate from the
                                 recommendation,       exact product the shopper owns,
                                 resultType }          by the size on its label (see An
                                                       estimate from the garment owned)
                                                       beside it, only while those records
                                                       aren't all approved: `preliminary`,
                                                       an estimate from store charts nobody
                                                       has checked, never a decision (see
                                                       A preliminary estimate). targetSize
                                                       in the body: one size's own figures
   POST ?product=<id>&compare=1[&unit=in|cm]  { reference: { type, garment }, targetSize? }
                            -> { comparison }          the same, for a reference
                                                       garment not saved: a visitor
                                                       without an account trying Find
                                                       Fit (see A reference not saved)
   GET ?fit=<type>&items=<JSON [{ brand, name, url }]>
                            -> { fit }                 search results, each matched
                                                       to a sizing record where one
                                                       answers to it, and sized from
                                                       that type's own profile

   GET ?chart=<listing link>   -> { chart }           that product's sizing chart,
                                                       read from its brand's own page
                                                       (api/_sizing/chart.js); needs
                                                       no account and reads no profile.
                                                       chart.imageUrl, only when the lookup
                                                       matched a record, or the link is exactly
                                                       a record's stored product link: that
                                                       record's photo (recordPhoto) or null;
                                                       chart.preview, the product's identity
                                                       (title, brand, retailer, image) from
                                                       the same response
   GET ?preview=<product link> -> { ok, preview }     the product's identity alone, never a
                                                       chart (chart.js previewFor): the page
                                                       read only where page-access.js permits,
                                                       else from the address; verified: false
   POST ?metrics=1 { events }  -> { ok }             anonymous daily counters of how much
                                                       work a comparison took (api/_metrics.js)
   POST ?submit=1 { payload, review } -> 201/200/4xx/503  a shopper sharing a chart read by
                                                       the extension, kept pending review:
                                                       never verified, never compared; off
                                                       until switched on (api/_intake.js)
   GET ?submission=<id>        -> { submissionId, status }  that shared chart's status, for
                                                       its own submitter only, else 404
   GET ?brands=1               -> { brands, planned } the brands Find Fit can browse
   GET ?anchors=1              -> { anchors }      the products a shopper can name as
                                                       the garment they own and have Fynd
                                                       use its measurements: only checked
                                                       records that publish the finished
                                                       garment's (records.summary
                                                       comparable); public, read-only
   GET ?records=1              -> { records }      every product Fynd holds a sizing
                                                       record for (region: its market), and what the record
                                                       holds of the finished garment:
                                                       'verified' (approved), 'unverified'
                                                       (published, not approved) or
                                                       'none' — for Find Fit's item
                                                       search; public, read-only.
                                                       title: the product page's own
                                                       title the record holds, if any;
                                                       imageUrl: the product's photo from
                                                       its brand's photo file
                                                       (_sizing/brands/<brand>-photos.json),
                                                       https on that brand's own image
                                                       host only (record-photos.js), else
                                                       null — never from the record;
                                                       comparable: records.summary's own
                                                       answer; bodyGuide: the record holds
                                                       the brand's body-size chart; browse:
                                                       its Quick Picks group (chart.js
                                                       browseEvidence: ready, garment-stored,
                                                       body-guide or null); sizes: the
                                                       product's own sizes; guide: its
                                                       body-size guide (body-guide.js
                                                       toChart), display only, or null
   GET ?brand=<id>[&q=<words>][&category=][&line=][&inStock=1][&offset=][&limit=]
                               -> { brand, products, total, offset, limit, facets,
                                    partial, unmatched }  one page of a brand's products
                                                       matching a search (api/_sizing/brands,
                                                       api/_catalog/search.js); at most 48
   GET ?catalog=1[&ids=<id>,<id>…][&q=][&category=][&line=][&limit=]
                               -> { answers, asked, coverage, coverageCount, trimmed, failed, unknown }
                                                       the same search across every brand
                                                       Find Fit lists (or those named, up to
                                                       100), in one request: each answer is
                                                       exactly ?brand=<id>'s, for the brands
                                                       with a match for every word only; a
                                                       page two brands list kept once
                                                       (api/_sizing/brands browseAll)
   GET ?brand=<id>&detail=<code> -> { product }     its product page: photos by colour,
                                                       sizes, fabric, fit, each sourced
   GET ?brand=<id>&item=<code> -> { chart, item }     the chosen product's chart, looked
                                                       up from the address the brand
                                                       module holds for that code — never
                                                       one the browser sent. Like ?chart=,
                                                       no account, no profile

   The fit mode is the search page's: up to 24 listings it is showing, as
   the listing itself names them (brand, name, link — nothing about the
   shopper). A listing is matched only the way a favourite piece is
   (engine.matchProduct: the brand's own link with the product's code,
   or a name only one record answers to), never guessed; a listing with
   no match is left out of the answer, so the page says nothing about
   its size. Only the type asked for is read from the profile: a jeans
   search is never sized from a hoodie.

   ---------------------------------------------------------
   The decision
   ---------------------------------------------------------
   Whether a size is given at all is decided in one place,
   api/_sizing/decision.js: { decision: { outcome: OK |
   INSUFFICIENT_DATA | NO_MATCH, size, closest, reasons: [{ code, … }],
   qualifiers, method, via, confidence, requirements } }. It rides beside
   the engine's own answers (`recommendation`, `comparison`), which keep
   their fields; a search listing's `status` follows it — "ok" only when
   the decision is OK, "no-match" (no size, the closest named) when the
   evidence is complete but no size is acceptable.

   Read-only: it reads the caller's own fit profile and one sizing
   record (api/_sizing), runs api/_sizing/engine.js, and changes
   nothing, so it needs no CSRF token — like reading the fit profile.
   Only the product id travels in the address; nothing about the
   shopper does.

   ---------------------------------------------------------
   Whose profile
   ---------------------------------------------------------
   Always the signed-in caller's, from the session cookie; no id in the
   query or headers is read. Signed out, every GET that reads a profile
   answers 401.

   ---------------------------------------------------------
   Checking first
   ---------------------------------------------------------
   POST ?check=1 says, before any chart is read, whether a comparison
   can happen: the item from a pasted link (checked and cleaned as a
   chart lookup would, chart.checkUrl) or a listed product (the brand
   module's own address for its code), matched to Fynd's record of it
   (chart.recordFor) — nothing is fetched, ever, to answer it. Then the
   engine's own preconditions (engine.validate): the reference sent, or
   else the signed-in shopper's saved profile. It says apart whether
   the retailer's pages can be read at all (page-access permission, from
   the reviewed list alone, no request), whether Fynd holds a record or
   a general chart for the item, and why a comparison can or can't go
   ahead. Read-only, no-store, kept nowhere, and paced per address.

   ---------------------------------------------------------
   A reference not saved
   ---------------------------------------------------------
   POST compares one product with a reference garment sent in the body
   — never the address — as { type, garment }: one type's answers in the
   fit profile's own shape, checked by its own validator
   (FitProfileSchema.normaliseGuide), so there is no second reference
   format. It is used for this one answer through the same engine, with
   the same verification and method rules, and kept nowhere: no session
   or stored profile is read or written, nothing is logged, and the
   answer is no-store. It needs no account and changes nothing, so no
   CSRF token either. Saving the garment is a separate, explicit step on
   /api/fit-profile, with an account.
   Answers are no-store, and nothing about the profile or the
   suggestion is logged.

   ---------------------------------------------------------
   An estimate from the garment owned
   ---------------------------------------------------------
   POST ?product=<id>&estimate=1 estimates a size of that product from a
   garment the shopper owns, known only by its exact product and the size
   on its label (./_sizing/estimate.js): the reference sent in the body,
   or the signed-in shopper's saved garment of `referenceType` (else the
   one Find Fit would compare with). `ownedRecordId`, a pick from Fynd's
   own list, is used only when the garment's link is exactly that
   record's. The owned product's record must be verified and carry a body
   chart for that size; the answer is the decision's own, by
   engine.recommend on that one record — `resultType` "body-estimate"
   whenever the engine made the estimate (a size only when the decision
   is OK), never "garment-comparison". Not eligible: 200,
   `estimate.eligible` false with its reasons, no decision. Paced with
   the other comparisons; read-only, kept nowhere. ?check=1 also says,
   as `estimate`, whether the product checked could stand for one.

   ---------------------------------------------------------
   A preliminary estimate, and one size checked
   ---------------------------------------------------------
   ?estimate=1 also carries `preliminary` (./_sizing/preliminary.js) when
   the decision is missing or INSUFFICIENT_DATA and either record still
   lacks its human approval: what those unchecked charts say, with
   verificationStatus "UNVERIFIED_PRELIMINARY" and its own label. The
   decision beside it is unchanged, and it is never "OK". With both
   records approved the answer is exactly what it always was. The server
   alone decides this: nothing in a request asks for it, or for
   unverified data.

   `targetSize` (in the body) asks for one size's figures: on
   ?estimate=1 as preliminary.sizeCheck, or `sizeCheck` beside a verified
   answer; on ?compare=1 for a record, as `sizeCheck`. It is held to the
   record's own labels: 400 "unknown-target-size" for one the product
   doesn't have, 400 "invalid-target-size" for anything that isn't a
   label, and "size-not-in-compared-chart" for one only its body-size
   guide lists (a Tall size): never read as another. A size check is
   never a recommendation.

   ---------------------------------------------------------
   Honest by construction
   ---------------------------------------------------------
   A product whose sizing nobody has checked against the brand's own
   chart gets { status: "insufficient", missing: [{ code:
   "unverified-data" }] } — never a size. So does a sizing line the data
   does not cover, or a profile with nothing to measure against.
   ========================================================= */

'use strict';

const { handledPreflight } = require('./_cors');
const { identify, csrfOk } = require('./_auth');
/* shared product and chart intake: POST ?submit=1, GET ?submission= (api/_intake.js) */
const intake = require('./_intake');
const users = require('./_users');
const fitProfiles = require('./_fit-profile');
const sizing = require('./_sizing/records');
/* a record's published body-size guide, validated, for display only (GET ?records=1) */
const bodyGuide = require('./_sizing/body-guide');
const sizingSchema = require('./_sizing/schema');
const engine = require('./_sizing/engine');
/* the one place a size is decided: the engine's answers held to one policy */
const decision = require('./_sizing/decision');
const selectMeasurements = require('./_sizing/select-measurements');
/* a body-size estimate from the exact product the shopper owns, by its label */
const estimates = require('./_sizing/estimate');
/* beside it, never in it: an estimate from charts nobody has checked yet; and one size's own figures */
const preliminary = require('./_sizing/preliminary');
const sizeCheck = require('./_sizing/size-check');
/* a record's photo, by its code, on its brand's own image host only (_sizing/brands/record-photos.js) */
const { recordPhoto } = require('./_sizing/brands/record-photos');
const Candidate = require('../assets/fit-candidate.js');
const brands = require('./_sizing/brands');

const ProfileSchema = require('../assets/fit-profile-schema.js');
const charts = require('./_sizing/chart');
const limits = require('./_ratelimit');
const auth = require('./_auth');
const { readJson } = require('./_body');
const pageAccess = require('./_sizing/page-access');
const officialCharts = require('./_sizing/official-charts');
/* the extension's AI-assisted chart reading (POST ?parse=1): its own rules, in its own module */
const parseChart = require('./_sizing/parse-chart');
/* anonymous, aggregate product counters (POST ?metrics=1): see api/_metrics.js */
const metrics = require('./_metrics');

const PRODUCT_ID = /^[a-z0-9]+(?:-[a-z0-9]+){0,12}$/;
const MAX_ITEMS = 24;
const ITEM_LIMITS = { brand: 80, name: 200, url: 600 };

/* The listings the search page sent, as plain strings within their
   limits, or null for anything that is not that. */
function readItems(raw) {
  if (typeof raw !== 'string' || raw.length > 20000) return null;
  let list;
  try { list = JSON.parse(raw); } catch (err) { return null; }
  if (!Array.isArray(list) || list.length > MAX_ITEMS) return null;
  const text = (v, max) => (typeof v === 'string' && v.trim() && v.length <= max ? v.trim() : null);
  return list.map((item) => (item && typeof item === 'object' ? {
    brand: text(item.brand, ITEM_LIMITS.brand),
    name: text(item.name, ITEM_LIMITS.name),
    url: text(item.url, ITEM_LIMITS.url)
  } : { brand: null, name: null, url: null }));
}

/* One matched listing, sized: a comparison with the shopper's reference
   garment where one can be made — and where it is too thin to recommend
   ("partial"), that is the answer, never overruled by a looser reading
   of the same reference — else a suggestion from the rest of the type's
   profile, else what is missing, in the words the engine gave. */
function sizeListing(given, record) {
  const profile = selectMeasurements.select(given, record).profile;
  /* verified only with its human approval (schema.isVerified) — a record's own status, checkedBy or any label is never proof */
  const base = { productId: record.id, product: { brand: record.brand, name: record.product.name }, verified: sizingSchema.isVerified(record) };
  /* the decision is the answer (api/_sizing/decision.js); the fields
     beside it keep the shape this listing has always had, so a page
     reading `status` and `size` still works — but `status` is "ok"
     only when the decision is OK */
  const { decision: d, detail } = decision.decideWithDetail(profile, record);
  const withDecision = (out) => Object.assign(out, { decision: d });
  const compared = detail.compare || engine.compare(profile, record);
  const suggested = detail.recommend || (d.via === 'compare' ? null : engine.recommend(profile, record));
  if (d.outcome === decision.OUTCOMES.OK) {
    if (d.via === 'compare') {
      return withDecision(Object.assign(base, { status: 'ok', by: 'reference', resultType: 'garment-comparison', size: d.size, alternative: d.alternative, reliability: d.confidence, summary: compared.summary, caveats: compared.caveats }));
    }
    /* a body estimate: its own result type, never a size called the
       shopper's — `size` stays null, the estimate is `estimate`. The
       decision's confidence: the engine's, lowered where the policy
       found the answer rests on an estimate (a mirrored chart edge) */
    return withDecision(Object.assign(base, { status: 'estimate', by: 'body', resultType: 'body-estimate', size: null, estimate: d.size, alternative: d.alternative, reliability: d.confidence, summary: suggested.reasons[0] || null, caveats: suggested.caveats || [] }));
  }
  if (d.outcome === decision.OUTCOMES.NO_MATCH) {
    /* compare()'s own "closest, not recommended" keeps its shape */
    if (d.via === 'compare' && compared.status === 'partial') {
      return withDecision(Object.assign(base, { status: 'partial', by: 'reference', resultType: 'garment-comparison', size: null, closest: compared.closest, reliability: compared.reliability, summary: compared.summary, caveats: compared.caveats }));
    }
    return withDecision(Object.assign(base, {
      status: 'no-match',
      resultType: decision.resultTypeOf(d),
      by: d.via === 'compare' ? 'reference' : 'profile',
      size: null,
      closest: d.closest,
      /* a shopper's words, chosen from the reason codes (decision.customerMessage) */
      missing: decision.customerMessages(d, { brand: record.brand }),
      next: []
    }));
  }
  const said = new Set();
  const engineSaid = ((suggested && suggested.missing) || []).concat(compared.missing || []).map((m) => m.message);
  /* reasons only the policy found (a conflict, a range) are said too */
  const policySaid = d.reasons.filter((r) => ['conflicting-references', 'measurement-out-of-supported-range', 'reference-range-too-wide'].includes(r.code)).map((r) => decision.customerMessage(r, { brand: record.brand }));
  const missing = policySaid.concat(engineSaid).filter((m) => !said.has(m) && said.add(m));
  return withDecision(Object.assign(base, { status: 'insufficient', resultType: decision.resultTypeOf(d), size: null, missing, next: [...new Set(((suggested && suggested.next) || []).concat(compared.next || []))] }));
}

/* The search page's listings for one type: each matched to a record,
   or left out. Pure — the profile is the caller's, read by the handler. */
function fitFor(profile, type, items) {
  /* the three tops Fynd holds checked records for: every other kind the engine compares garment to garment only, on a
     chart read from its page — never a search listing sized from a record */
  const covered = ProfileSchema.SIZED_TYPES.includes(type) && Boolean(engine.CATEGORY_PARAMS[type]);
  const sized = [];
  if (covered) {
    items.forEach((item, index) => {
      if (!item.url && !item.name) return;
      const match = engine.matchProduct({ brand: item.brand, product: { url: item.url, name: item.name } }, sizing.all(), type);
      if (match) sized.push(Object.assign({ index, matchedBy: match.by }, sizeListing(profile || null, match.record)));
    });
  }
  return { type, covered, items: sized };
}

/* a reference garment sent in a body, read by the fit profile's own
   validator: { profile } (a profile holding just that garment), or
   { error } with what was wrong */
/* types: the kinds this route reads a reference as — every reference type for a garment comparison; the three tops
   only for a body estimate, which reads a top's body chart */
function unsavedProfile(reference, types) {
  const allowed = types || ProfileSchema.REFERENCE_TYPES;
  const type = reference && typeof reference.type === 'string' ? reference.type : '';
  if (!allowed.includes(type) || !reference.garment || typeof reference.garment !== 'object' || Array.isArray(reference.garment)) {
    return { error: { error: allowed === ProfileSchema.SIZED_TYPES ? 'Describe a hoodie, sweatshirt or T-shirt that fits you, to estimate from.' : 'Describe a hoodie, sweatshirt, T-shirt, or pants, jeans, sweatpants or shorts that fit you, to compare with.', reason: 'invalid-reference' } };
  }
  const { answers, errors } = ProfileSchema.normaliseGuide({ garments: { [type]: reference.garment } });
  if (errors.length || !answers.garments || !answers.garments[type]) {
    return { error: { error: (errors[0] && errors[0].message) || 'That garment couldn’t be read.', reason: 'invalid-reference', errors: errors.map((e) => ({ field: e.field, message: e.message })) } };
  }
  const profile = ProfileSchema.empty();
  profile.garments = ProfileSchema.mergeGarments({}, answers.garments);
  return { profile };
}

/* Before comparing (see "Checking first"): the item, whether Fynd may
   read its retailer's pages, what Fynd holds for it, and the engine's
   own verdict on comparing it with this reference. Nothing fetched. */
async function checkFirst(req, res) {
  const address = auth.addressSubject(req);
  const gate = await limits.check('sizing:check', address);
  if (!gate.allowed) {
    res.setHeader('Retry-After', String(gate.retryAfter || 60));
    return res.status(429).json({ error: 'Too many checks at once. Try again in a few minutes.', reason: 'rate-limited' });
  }
  await limits.note('sizing:check', address);
  const body = await readJson(req);
  const target = body && typeof body === 'object' && body.target && typeof body.target === 'object' ? body.target : {};
  let link = null;
  /* a product listed from Fynd's own records names its record (records-brand.js) */
  let listedRecord;
  if (typeof target.brand === 'string' && typeof target.code === 'string') {
    const brand = brands.get(target.brand);
    const item = brand ? brand.find(target.code) : null;
    if (!item) return res.status(404).json({ error: 'That product isn’t one Find Fit lists.', reason: 'unknown-product' });
    link = item.url;
    if (typeof item.recordId === 'string') listedRecord = item.recordId;
  } else if (typeof target.url === 'string') {
    link = target.url;
  } else {
    return res.status(400).json({ error: 'Paste a product link, or pick a product.', reason: 'invalid-target' });
  }
  const checked = charts.checkUrl(link);
  if (checked.error) {
    return res.status(200).json({ check: { target: { status: checked.error === 'blocked-address' ? 'blocked-address' : 'invalid-url' }, chart: 'none', validation: null, comparable: false } });
  }
  const access = pageAccess.permission(checked.host);
  /* a pick from Fynd's own list names its record: used only when this link is exactly that
     record's own (chart.recordById, as ?chart= does) — FN3859's own link names no style code */
  const recordId = typeof target.recordId === 'string' && /^[a-z0-9-]{1,120}$/.test(target.recordId) ? target.recordId : listedRecord;
  const record = checked.brand ? charts.recordFor(checked) || charts.recordById(recordId, checked) : null;
  const general = !record && checked.brand ? officialCharts.fallbackFor(checked) : null;
  /* what a chart lookup would be able to show, without anyone reading anything now */
  const chart = record ? 'record' : general ? 'general' : access.allowed ? 'page' : 'none';
  const targetOut = {
    status: record ? 'record' : checked.brand || access.allowed ? 'no-record' : 'unsupported-retailer',
    url: checked.url,
    host: checked.host,
    brand: checked.brand,
    name: record ? record.product.name : null,
    /* the kind of garment, when Fynd's record says it: a page needn't ask */
    category: record ? record.category : null,
    line: record && record.line ? record.line : null,
    /* may Fynd read this retailer's pages at all — from the reviewed list only */
    pages: access.allowed ? 'readable' : access.reason
  };
  let profile = null;
  if (body && body.reference !== undefined && body.reference !== null) {
    const read = unsavedProfile(body.reference);
    if (read.error) return res.status(400).json(read.error);
    profile = read.profile;
  } else {
    const identity = await identify(req, res, users);
    if (identity.user) {
      const stored = await fitProfiles.read(identity.user.id);
      profile = stored.profile || null;
    }
  }
  const validation = record ? engine.validate(selectMeasurements.select(profile, record).profile, record)
    : {
      status: 'missing-target',
      ready: false,
      canRecommend: false,
      code: 'no-record',
      explanation: general
        ? `Fynd holds only ${checked.brand}’s general body-size chart for this product — not the garment’s own measurements — so it can’t be compared.`
        : checked.brand
          ? `Fynd holds no checked garment measurements for this ${checked.brand} product, so it can’t be compared.`
          : `Fynd holds no sizing for products from ${checked.host}${access.allowed ? '' : ', and hasn’t been cleared to read its pages'}, so it can’t compare this one.`,
      next: chart === 'none' ? ['You can still open the product’s own page.'] : ['You can still view the chart Fynd can show for it.'],
      product: null,
      dimensions: []
    };
  /* whether this product, owned in a size its chart covers, could stand for a body-size estimate
     (./_sizing/estimate.js): never a garment comparison, and never makes it `comparable` */
  const estimate = record ? estimates.recordEligibility(record) : null;
  return res.status(200).json({ check: { target: targetOut, chart, validation, comparable: Boolean(validation.ready), estimate } });
}

/* A garment comparison's answer, wherever it's asked: the engine's every
   size beside the reference, and the decision — the comparison held to
   it, so no field names a size the decision didn't recommend. Never a
   body estimate: decide() with via "compare" sets garment beside garment
   or abstains. */
function comparedAnswer(profile, record, unit, asked) {
  /* the saved garment's measurements taken the way this chart measures, where it has them —
     the same selected profile to the decision and the comparison (./_sizing/select-measurements.js) */
  const selected = selectMeasurements.select(profile, record);
  /* the comparison the decision rests on — for the size it chose, from its one ranking; the
     engine is asked again only when the decision stopped before comparing at all */
  const { decision: d, detail } = decision.decideWithDetail(selected.profile, record, { via: 'compare', unit });
  const compared = detail.compare || engine.compare(selected.profile, record, { unit });
  const out = { comparison: decision.heldComparison(compared, d), decision: d, resultType: 'garment-comparison' };
  if (selected.used.length) out.alternatesUsed = selected.used;
  /* asked for only when measuring another way would make a comparison possible */
  const ask = selectMeasurements.request(compared, selected, record);
  if (ask) out.measurementRequest = ask;
  /* one size's own figures, read out of the same comparison (./_sizing/size-check.js) */
  if (asked && asked.elsewhere) out.sizeCheck = sizeCheck.elsewhereCheck(asked.elsewhere);
  else if (asked && asked.size) {
    const fit = engine.recommend(selected.profile, record);
    out.sizeCheck = sizeCheck.garmentCheck(out.comparison, record, asked.size, fit.status === 'ok' && fit.method === 'reference-garment' ? fit.fitBySize : []);
  }
  return out;
}

/* A body-size estimate from the garment the shopper owns (see "An
   estimate from the garment owned"): the reference sent in the body, or
   the signed-in shopper's saved one. Read-only, kept nowhere. */
async function estimateFromOwned(req, res) {
  const query = req.query || Object.fromEntries(new URL(req.url || '/', 'http://fynd.local').searchParams);
  const product = typeof query.product === 'string' ? query.product.trim() : '';
  if (!PRODUCT_ID.test(product)) return res.status(400).json({ error: 'That is not a product id.', reason: 'invalid-product' });
  const record = sizing.byId(product);
  if (!record) return res.status(404).json({ error: 'Fynd has no sizing data for that product.', reason: 'unknown-product' });
  const address = auth.addressSubject(req);
  const gate = await limits.check('sizing:compare-unsaved', address);
  if (!gate.allowed) {
    res.setHeader('Retry-After', String(gate.retryAfter || 60));
    return res.status(429).json({ error: 'Too many comparisons at once. Try again in a few minutes.', reason: 'rate-limited' });
  }
  await limits.note('sizing:compare-unsaved', address);
  const body = await readJson(req);
  const sent = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  const asked = sizeCheck.read(record, sent.targetSize);
  if (asked.error) return res.status(400).json(asked.error);
  let profile = null;
  let type = null;
  if (sent.reference !== undefined && sent.reference !== null) {
    const read = unsavedProfile(sent.reference, ProfileSchema.SIZED_TYPES);
    if (read.error) return res.status(400).json(read.error);
    profile = read.profile;
    type = sent.reference.type;
  } else {
    const identity = await identify(req, res, users);
    if (!identity.user) return res.status(401).json({ error: 'Sign in to Fynd to estimate from a garment saved on your fit profile.', reason: 'sign-in-required' });
    const stored = await fitProfiles.read(identity.user.id);
    if (stored.reason === 'unsupported-version') return res.status(409).json({ error: 'Your fit profile was saved by a newer version of Fynd. Reload the page.', reason: 'unsupported-version' });
    profile = stored.profile || null;
    if (sent.referenceType !== undefined) type = ProfileSchema.SIZED_TYPES.includes(sent.referenceType) ? sent.referenceType : null;
    else {
      const found = engine.referenceEntry(profile, record.category);
      type = found ? found.category : null;
    }
  }
  const garment = type && profile && profile.garments ? profile.garments[type] : null;
  if (!garment || !garment.anchor) return res.status(404).json({ error: 'Choose the garment you own, and the size on its label.', reason: 'reference-not-found' });
  const answer = estimates.estimateFor(garment, type, record, sent.ownedRecordId);
  const unit = query.unit === 'in' || query.unit === 'cm' ? query.unit : undefined;
  const early = preliminary.preliminaryFor(garment, type, record, answer, { recordId: sent.ownedRecordId, unit, targetSize: asked });
  if (early) answer.preliminary = early;
  else if (asked.elsewhere) answer.sizeCheck = sizeCheck.elsewhereCheck(asked.elsewhere);
  else if (asked.size) {
    const url = garment.anchor.product && garment.anchor.product.url;
    const owned = answer.estimate.owned ? estimates.ownedRecord(url, sent.ownedRecordId) : null;
    answer.sizeCheck = sizeCheck.bodyCheck(owned ? answer.recommendation : null, record, asked.size, owned, answer.estimate.owned && answer.estimate.owned.size);
  }
  return res.status(200).json(answer);
}

/* A comparison with a reference garment that isn't saved (see "A
   reference not saved"): validated, used once, kept nowhere. */
async function compareUnsaved(req, res) {
  const query = req.query || Object.fromEntries(new URL(req.url || '/', 'http://fynd.local').searchParams);
  if (query.compare !== '1') return res.status(405).json({ error: 'Use GET.' });
  const product = typeof query.product === 'string' ? query.product.trim() : '';
  if (!PRODUCT_ID.test(product)) return res.status(400).json({ error: 'That is not a product id.', reason: 'invalid-product' });
  const record = sizing.byId(product);
  if (!record) return res.status(404).json({ error: 'Fynd has no sizing data for that product.', reason: 'unknown-product' });
  const address = auth.addressSubject(req);
  const gate = await limits.check('sizing:compare-unsaved', address);
  if (!gate.allowed) {
    res.setHeader('Retry-After', String(gate.retryAfter || 60));
    return res.status(429).json({ error: 'Too many comparisons at once. Try again in a few minutes.', reason: 'rate-limited' });
  }
  await limits.note('sizing:compare-unsaved', address);
  const body = await readJson(req);
  const sent = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  const asked = sizeCheck.read(record, sent.targetSize);
  if (asked.error) return res.status(400).json(asked.error);
  const read = unsavedProfile(sent.reference === undefined ? null : sent.reference);
  if (read.error) return res.status(400).json(read.error);
  const profile = read.profile;
  const unit = query.unit === 'in' || query.unit === 'cm' ? query.unit : undefined;
  return res.status(200).json(comparedAnswer(profile, record, unit, asked));
}

/* A comparison with an item entered by hand (see "The item, entered by
   hand"): one size's finished-garment measurements, copied by the
   shopper from the product's own chart and read by the one shared reader
   (assets/fit-candidate.js), set beside the shopper's garment — one sent
   in the body for this visit, or the signed-in shopper's saved one. The
   same engine and decision as any other comparison: a size only when the
   decision is OK. Nothing is kept. */
async function compareCandidate(req, res) {
  const query = req.query || Object.fromEntries(new URL(req.url || '/', 'http://fynd.local').searchParams);
  if (query.compare !== '1') return res.status(405).json({ error: 'Use GET.' });
  const address = auth.addressSubject(req);
  const gate = await limits.check('sizing:compare-unsaved', address);
  if (!gate.allowed) {
    res.setHeader('Retry-After', String(gate.retryAfter || 60));
    return res.status(429).json({ error: 'Too many comparisons at once. Try again in a few minutes.', reason: 'rate-limited' });
  }
  await limits.note('sizing:compare-unsaved', address);
  const body = await readJson(req);
  const sent = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  /* one size typed on Find Fit, or a whole chart from the extension — every size in this one request */
  let item;
  if (sent.chart !== undefined) {
    const read = Candidate.readChart(sent.chart);
    if (read.errors.length) return res.status(400).json({ error: read.errors[0].message, reason: read.reason, errors: read.errors });
    item = { chart: read.chart };
  } else {
    const read = Candidate.readCandidate(sent.candidate);
    if (read.errors.length) return res.status(400).json({ error: read.errors[0].message, reason: 'invalid-candidate', errors: read.errors });
    item = { candidate: read.candidate };
  }
  /* Fynd's own stored copy of a record is compared only through the record path,
     once a person has approved it: never sent back here as a chart to confirm */
  const fromRecordCopy = (sizes) => (sizes || []).some((s) => Object.values(s.provenance || {}).some((p) => p && p.source === 'fynd-record'));
  if (item.chart && fromRecordCopy(item.chart.sizes)) {
    return res.status(409).json({ error: 'Fynd’s stored measurements for this product haven’t been reviewed yet, so they aren’t compared. Enter the size’s measurements from the product page instead.', reason: 'record-not-reviewed', errors: [] });
  }
  const record = engine.candidateRecord(item.chart || item.candidate);
  if (!record) return res.status(400).json({ error: 'Enter at least one measurement from the product’s chart.', reason: 'invalid-candidate', errors: [] });
  let profile = null;
  let chosen = null;
  if (sent.reference !== undefined && sent.reference !== null) {
    const ref = unsavedProfile(sent.reference);
    if (ref.error) return res.status(400).json(ref.error);
    profile = ref.profile;
  } else {
    const identity = await identify(req, res, users);
    /* one saved garment, named by its type: only the signed-in shopper's own */
    if (sent.referenceType !== undefined && !identity.user) {
      return res.status(401).json({ error: 'Sign in to Fynd to compare with a garment saved on your fit profile.', reason: 'sign-in-required' });
    }
    if (identity.user) {
      const stored = await fitProfiles.read(identity.user.id);
      if (stored.reason === 'unsupported-version') return res.status(409).json({ error: 'Your fit profile was saved by a newer version of Fynd. Reload the page.', reason: 'unsupported-version' });
      profile = stored.profile || null;
    }
    if (sent.referenceType !== undefined) {
      const type = typeof sent.referenceType === 'string' ? sent.referenceType : '';
      const garment = ProfileSchema.REFERENCE_TYPES.includes(type) && profile && profile.garments ? profile.garments[type] : null;
      if (!garment || !garment.anchor) return res.status(404).json({ error: 'That garment isn’t saved on your fit profile.', reason: 'reference-not-found' });
      /* that garment alone: the comparison never reaches for another the shopper didn't choose */
      profile = Object.assign({}, profile, { garments: { [type]: garment } });
      chosen = { type };
    }
  }
  const unit = query.unit === 'in' || query.unit === 'cm' ? query.unit : (item.chart || item.candidate).unit;
  return res.status(200).json(Object.assign(comparedAnswer(profile, record, unit), item, chosen ? { reference: chosen } : {}));
}

async function handler(req, res) {
  if (handledPreflight(req, res)) return;
  if (req.method !== 'GET' && req.method !== 'POST') return res.status(405).json({ error: 'Use GET.' });

  res.setHeader('Cache-Control', 'no-store, private');
  if (req.method === 'POST') {
    try {
      const q = req.query || Object.fromEntries(new URL(req.url || '/', 'http://fynd.local').searchParams);
      if (q.submit === '1') return await intake.submit(req, res, { identify: (r, w) => identify(r, w, users), csrfOk });
      if (q.parse === '1') return await parseChart(req, res);
      if (q.metrics === '1') return await metrics.handler(req, res);
      if (q.check === '1') return await checkFirst(req, res);
      if (q.candidate === '1') return await compareCandidate(req, res);
      if (q.estimate === '1') return await estimateFromOwned(req, res);
      return await compareUnsaved(req, res);
    } catch (err) {
      console.error('Size comparison failed', err && err.message);
      return res.status(500).json({ error: 'Could not work out a comparison. Try again in a moment.' });
    }
  }

  const early = req.query || Object.fromEntries(new URL(req.url || '/', 'http://fynd.local').searchParams);
  /* a shared chart's status, for its own submitter only (api/_intake.js) */
  if (early.submission !== undefined) return intake.status(req, res, { identify: (r, w) => identify(r, w, users) });
  /* the brands and products Find Fit browses: public, read-only */
  if (early.brands !== undefined) {
    return res.status(200).json({ brands: brands.list(), planned: brands.PLANNED });
  }
  /* Find Fit's wardrobe anchors: what Fynd's own records say, nothing
     about the caller, and only a record a comparison can use */
  if (early.anchors !== undefined) {
    const anchors = sizing.all().map(sizing.summary).filter((s) => s.comparable)
      .map(({ id, brand, name, category, line, region, sizes, url }) => ({ id, brand, name, category, line, region, sizes, url }));
    return res.status(200).json({ anchors });
  }
  /* Find Fit's item search: every record and what it holds of the
     finished garment, in the catalogue status's own three words */
  if (early.records !== undefined) {
    const records = sizing.all().map((r) => {
      const s = sizing.summary(r);
      /* the product page's own title as the record copied it, without the shop's name
         after it ("… | UNIQLO US", "…. Nike.com"); null when the record has none */
      const page = typeof r.product.pageTitle === 'string' ? r.product.pageTitle.replace(/\s*\|\s*[^|]*$/, '').replace(/\.\s+[\w-]+\.com$/i, '').trim() : '';
      return { id: s.id, brand: s.brand, region: r.region, name: s.name, title: page || null, code: r.product.code || null, category: s.category, line: s.line, url: s.url,
        garment: s.garmentDimensions.length ? (s.verified ? 'verified' : 'unverified') : 'none', imageUrl: recordPhoto(r),
        /* the record's own two answers, for Find Fit's Quick Picks: a comparison is possible
           (records.summary comparable: checked, approved, a garment measurement eligible),
           and the brand publishes a body-size guide for it */
        comparable: s.comparable === true, bodyGuide: s.charts.includes('body'),
        /* the exact product's own sizes, and its whole published body-size guide as validated
           (_sizing/body-guide.js toChart), or null: for Find Fit's garment owned to show and
           pick a size from only. A guide measures the body each size fits, never the garment:
           nothing here is compared, and no value is ever a garment measurement */
        sizes: s.sizes.slice(), guide: bodyGuide.toChart(r),
        /* which Browse group it may be listed in, worked out here from the record alone
           (api/_sizing/chart.js browseEvidence): ready, garment-stored, body-guide or null */
        browse: charts.browseEvidence(r) };
    });
    return res.status(200).json({ records });
  }
  /* one search across every brand Find Fit lists, or the brands named: public, read-only */
  if (early.catalog !== undefined) {
    const raw = typeof early.ids === 'string' ? early.ids.split(',').map((x) => x.trim()).filter(Boolean) : [];
    if (raw.length > brands.MAX_IDS || raw.some((x) => !/^[a-z0-9-]{2,30}$/.test(x))) {
      return res.status(400).json({ error: `Name at most ${brands.MAX_IDS} brands, by their ids.`, reason: 'bad-ids' });
    }
    return res.status(200).json(brands.browseAll(early, raw));
  }
  if (early.brand !== undefined) {
    const brand = typeof early.brand === 'string' ? brands.get(early.brand) : null;
    if (!brand) return res.status(404).json({ error: 'Find Fit doesn’t browse that brand yet.', reason: 'unknown-brand' });
    /* one product's page, from what Fynd holds */
    if (early.detail !== undefined) {
      const product = typeof brand.detail === 'function' ? brand.detail(early.detail) : null;
      if (!product) return res.status(404).json({ error: 'That product isn’t one Find Fit lists.', reason: 'unknown-product' });
      return res.status(200).json({ product });
    }
    if (early.item === undefined) return res.status(200).json(brands.browse(brand, early));
    const item = brand.find(early.item);
    if (!item) return res.status(404).json({ error: 'That product isn’t one Find Fit lists.', reason: 'unknown-product' });
    const address = auth.addressSubject(req);
    const gate = await limits.check('sizing:chart', address);
    if (!gate.allowed) {
      res.setHeader('Retry-After', String(gate.retryAfter || 60));
      return res.status(429).json({ error: 'Too many sizing charts at once. Try again in a few minutes.', reason: 'rate-limited' });
    }
    await limits.note('sizing:chart', address);
    try {
      /* a product listed from Fynd's records names its own record, as a pick's ?chart=&record= does */
      const chart = await charts.chartFor(item.url, typeof item.recordId === 'string' ? { recordId: item.recordId } : undefined);
      return res.status(200).json({ chart, item: { brand: brand.id, code: item.code, name: item.name, url: item.url } });
    } catch (err) {
      console.error('Sizing chart failed', err && err.message);
      return res.status(500).json({ error: 'Could not read the sizing chart. Try again in a moment.' });
    }
  }

  /* a product's identity from its link, for either Find Fit step: metadata only, no chart */
  if (early.preview !== undefined) {
    const address = auth.addressSubject(req);
    const gate = await limits.check('sizing:preview', address);
    if (!gate.allowed) {
      res.setHeader('Retry-After', String(gate.retryAfter || 60));
      return res.status(429).json({ ok: false, error: 'Too many product previews at once. Try again in a few minutes.', reason: 'rate-limited' });
    }
    await limits.note('sizing:preview', address);
    try {
      const got = await charts.previewFor(typeof early.preview === 'string' ? early.preview : '');
      if (!got.ok) return res.status(400).json({ ok: false, error: 'That isn’t a product page’s address.', reason: got.reason === 'blocked-address' ? 'blocked-address' : 'invalid-url' });
      return res.status(200).json({ ok: true, preview: got.preview });
    } catch (err) {
      console.error('Product preview failed', err && err.message);
      return res.status(500).json({ ok: false, error: 'Could not preview that product just now.' });
    }
  }

  /* a product's sizing chart: for anyone browsing, signed in or not */
  if (early.chart !== undefined) {
    const address = auth.addressSubject(req);
    const gate = await limits.check('sizing:chart', address);
    if (!gate.allowed) {
      res.setHeader('Retry-After', String(gate.retryAfter || 60));
      return res.status(429).json({ error: 'Too many sizing charts at once. Try again in a few minutes.', reason: 'rate-limited' });
    }
    await limits.note('sizing:chart', address);
    try {
      const asked = typeof early.chart === 'string' ? early.chart : '';
      /* a pick from Fynd's own list names its record: used only when this link is that record's own (chart.recordById) */
      const recordId = typeof early.record === 'string' && /^[a-z0-9-]{1,120}$/.test(early.record) ? early.record : undefined;
      const chart = await charts.chartFor(asked, recordId ? { recordId } : undefined);
      /* The record this lookup itself matched (chart.js recordFor: its brand's site and its
         whole code in the link) names its photo, or null. For the photo only, a link that is
         exactly a record's stored product link (as the server cleans it: chart.checkUrl) is
         that record too — FN3859's own link names no style code. It changes nothing else in
         the answer: no product id, no measurements, no comparison. No match, no photo. */
      const cleaned = charts.checkUrl(asked);
      const byLink = cleaned && !cleaned.error ? sizing.all().filter((r) => r.product && r.product.url === cleaned.url) : [];
      const matched = chart && typeof chart.productId === 'string' ? sizing.byId(chart.productId) : byLink.length === 1 ? byLink[0] : null;
      if (matched) chart.imageUrl = recordPhoto(matched);
      return res.status(200).json({ chart });
    } catch (err) {
      console.error('Sizing chart failed', err && err.message);
      return res.status(500).json({ error: 'Could not read the sizing chart. Try again in a moment.' });
    }
  }

  const identity = await identify(req, res, users);
  if (!identity.user) {
    return res.status(401).json({ error: 'Sign in to get a size suggestion.', reason: 'sign-in-required' });
  }

  const query = req.query || Object.fromEntries(new URL(req.url || '/', 'http://fynd.local').searchParams);
  const product = typeof query.product === 'string' ? query.product.trim() : '';

  /* the search page's listings, sized from one type's profile */
  if (query.fit !== undefined) {
    const garment = typeof query.fit === 'string' ? ProfileSchema.garmentOf(query.fit) : null;
    if (!garment) return res.status(400).json({ error: 'Choose a type of clothing.', reason: 'invalid-type' });
    const items = readItems(query.items);
    if (!items) return res.status(400).json({ error: `Send up to ${MAX_ITEMS} listings, each with a brand, name or link.`, reason: 'invalid-items' });
    try {
      const { profile, reason } = await fitProfiles.read(identity.user.id);
      if (reason === 'unsupported-version') {
        return res.status(409).json({ error: 'Your fit profile was saved by a newer version of Fynd. Reload the page.', reason });
      }
      return res.status(200).json({ fit: fitFor(profile, garment.id, items) });
    } catch (err) {
      console.error('Size recommendation failed', err && err.message);
      return res.status(500).json({ error: 'Could not work out a size suggestion. Try again in a moment.' });
    }
  }

  if (!product) {
    return res.status(200).json({ products: sizing.all().map(sizing.summary) });
  }
  if (!PRODUCT_ID.test(product)) {
    return res.status(400).json({ error: 'That is not a product id.', reason: 'invalid-product' });
  }
  const record = sizing.byId(product);
  if (!record) {
    return res.status(404).json({ error: 'Fynd has no sizing data for that product.', reason: 'unknown-product' });
  }

  try {
    const { profile, reason } = await fitProfiles.read(identity.user.id);
    if (reason === 'unsupported-version') {
      return res.status(409).json({ error: 'Your fit profile was saved by a newer version of Fynd. Reload the page.', reason });
    }
    /* compare before buying: the shopper's own fit reference beside
       every size (engine.compare), in the unit asked for, if any */
    if (query.compare === '1') {
      const unit = query.unit === 'in' || query.unit === 'cm' ? query.unit : undefined;
      return res.status(200).json(comparedAnswer(profile || null, record, unit));
    }
    /* held to the decision: no leading size it didn't give */
    const d = decision.decide(profile || null, record, { via: 'recommend' });
    return res.status(200).json({ recommendation: decision.heldRecommendation(engine.recommend(profile || null, record), d), decision: d, resultType: decision.resultTypeOf(d) });
  } catch (err) {
    console.error('Size recommendation failed', err && err.message);
    return res.status(500).json({ error: 'Could not work out a size suggestion. Try again in a moment.' });
  }
}

module.exports = handler;
/* for the interface tests' stand-in server, which has no sessions */
module.exports.fitFor = fitFor;
module.exports.readItems = readItems;
