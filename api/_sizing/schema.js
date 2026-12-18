/* =========================================================
   Fynd — product sizing records: their shape, and what they may claim

   One record per product, region and sizing line, in
   api/_sizing/records/*.json. A record holds what the brand itself
   publishes about that product's sizes, and nothing else:

     charts.body      who each size is cut for: body measurements, as a
                      range ("37 ¾ - 41") or a single value ("40") —
                      whichever the brand publishes
     charts.garment   what the finished piece measures, per size

   Two different things, and each chart says which it is (`measures`:
   "body" or "finished-garment"). A body chest and a garment chest are
   never compared directly: a 40 in chest and a 47 in garment are a fit,
   not a mismatch.

   Every dimension names how it was measured (`method`, from the lists
   below — a flat width armpit to armpit is not a circumference; a
   sleeve from the centre back is not one from the shoulder seam) and
   the brand's own words that say so (`methodSource`: a URL on the
   brand's site and what it says). Two measurements are only compared
   when their method is the same.

   ---------------------------------------------------------
   What each value is
   ---------------------------------------------------------
   Each published value keeps the exact text it was copied from, so it
   can be checked against its source. A value the brand does not publish
   is absent — never filled in from a neighbouring size or another
   product. The engine reports every attribute as one of:

     verified     copied from the brand's own page, on a record somebody
                  has checked against its sources
     unverified   copied from the brand's own page, not yet checked
     estimated    worked out from published values by a stated rule
                  (the engine says which), never stored here
     unknown      not published

   A record is "verified" only when `verification.status` is "verified",
   it names who checked it and when, no review is pending, AND a human
   approval in ./approvals.json names it (approvalOf, below): approved
   by a named person — never an automated audit, script or test —
   bound to the record's current content by its hash, listing archived
   evidence for every source the record cites (each archive an entry in
   ./evidence/manifest.json), and recording the review behind it
   (reviewProblems: identity, sizes, every cell, each method as stated
   by the product's own page, construction, no open conflict). A field on the
   record itself ("approvedBy" or any other) is never an approval. Only
   a check against the record's sources, approved by the people who own
   this data, sets either; the code never does.

   Who a product is sold to (`product.audience`) is not the same as what
   its chart is called: Nike sells the Club hoodie to men, on a chart it
   titles "Gender Neutral (Men's Based)". A chart keeps its own `title`
   and `designation` when the brand gives one.

   ---------------------------------------------------------
   Each garment measurement, and how far it may be trusted
   ---------------------------------------------------------
   A garment chart's cell is one measurement: its value (positive, a
   physical length — never signed), in the record's `units`, by the
   method its dimension names, from the chart's `source`. Its status is
   worked out, never stored on the cell (measurementStatus, below):

     verified       the record is verified, the measurement is eligible
                    (garmentEligibility: a finished-garment chart, a
                    stated method with the brand's quoted words from an
                    archived source, and — for a measurement taken from
                    a seam — the sleeve construction stated), and
                    nothing below lowers it
     crowdsourced   the chart's numbers were gathered from shoppers'
                    own measurements (`origin: "crowdsourced"`), or the
                    dimension says so (`status: "crowdsourced"`)
     unverified     anything else, including a dimension a reviewer
                    marked `status: "unverified"` on a checked record

   A dimension's `status` can only lower what the record says, never
   raise it: "verified" is not accepted there. Crowdsourced numbers are
   never verified, whoever checked the rest of the record. The size
   engine compares and recommends only from verified measurements.

   The three measurements a comparison rests on most are chestWidth
   (chest width), bodyLength (garment length) and shoulderWidth
   (shoulder width); sleeveLength is the fourth. These are the only
   names: the shopper's fit profile uses the same ones
   (assets/fit-profile-schema.js GARMENT_MEASURES).

   A flat garment width is not a circumference. A record holding one
   says how a circumference is worked out from it
   (`derivedCircumference`: always "estimated", the factor, and why),
   and that worked-out value is never stored.
   ========================================================= */

'use strict';

const crypto = require('crypto');
const methods = require('./methods');
/* the human approvals (see the header); an array the code only reads */
const APPROVALS = require('./approvals.json').approvals;
/* the archived copies that evidence points at (./evidence/manifest.json): the
   list only — the archived files themselves are never loaded here */
const MANIFEST = require('./evidence/manifest.json').artifacts;

const SIZING_VERSION = 2;

const CATEGORIES = ['hoodies', 'sweatshirts', 'tshirts'];
/* The lines a product's sizes are cut for. A unisex product also says
   which scale its sizes follow (`sizeScale`). */
const LINES = ['men', 'women', 'unisex'];
const SCALES = ['men', 'women'];
const UNITS = ['in', 'cm'];
/* The brand's own words, mapped to one of these. "loose" is Carhartt's
   word for a cut roomier than relaxed. */
const FIT_CLASSES = ['slim', 'regular', 'relaxed', 'loose', 'oversized'];
const STRETCH = ['none', 'low', 'moderate', 'high'];
const VERIFICATION = ['unverified', 'verified'];
/* How the sleeves are set, where the brand says (construction.sleeve);
   null when it doesn't. Said beside a comparison, never scored. */
const SLEEVE_TYPES = ['set-in', 'raglan', 'drop-shoulder'];
/* Where a garment chart's numbers come from (charts.garment.origin):
     official-published     the brand's own published finished-garment
                            measurements (every record so far)
     physical-measurement   somebody measured the garment itself, laid
                            flat; names who and when
   Absent reads as official-published. Estimates are never stored. */
/*   crowdsourced           gathered from shoppers' own measurements of
                            the garment; names who gathered them and
                            when, and is never verified */
const ORIGINS = ['official-published', 'physical-measurement', 'crowdsourced'];
/* what one measurement may be called (measurementStatus); a dimension
   may lower its own to one of DIMENSION_STATUSES */
const MEASUREMENT_STATUSES = ['verified', 'crowdsourced', 'unverified'];
const DIMENSION_STATUSES = ['crowdsourced', 'unverified'];
/* the garment each category holds, stored apart from the brand's own
   name for the product */
const GARMENT_TYPES = { hoodies: ['pullover-hoodie'], sweatshirts: ['crewneck-sweatshirt'], tshirts: ['crewneck-tshirt'] };
const MEASURES = { body: 'body', garment: 'finished-garment' };

/* Every dimension a record may hold, and the methods each may be
   measured by. A new category adds its own here (jeans: waist, inseam,
   rise). */
const BODY_DIMENSIONS = {
  chest: { kinds: ['range', 'point'], methods: ['body-circumference'] }
};
/* "not-stated": the brand publishes the value but doesn't say how it
   was taken — a column called "chest" or "chest_circumference" with no
   instruction. Kept as published, and never compared (engine.js). */
/* The methods themselves are the canonical registry's (./methods.js).
   "broadest-part-of-shoulders" is UNIQLO's own instruction ("the length
   between the broadest part of the shoulders"), kept apart from seam to
   seam when the product's table doesn't say seam to seam: a
   drop-shoulder hoodie's broadest point need not be its seams. */
const GARMENT_DIMENSIONS = Object.fromEntries(methods.DIMENSIONS.map((d) => [d, { methods: methods.methodsOf(d) }]));

/* How a record's values reached Fynd (`capture.how`). Absent reads as
   "copied-from-page", which is how every record before it was made.
     copied-from-page        copied from the brand's page by whoever made
                             the record
     supplied-transcription  transcribed from the brand's official table
                             by someone else and supplied to Fynd; Fynd
                             didn't read the page itself
     browser-extension       read by the Fynd extension from the page
                             open in a shopper's browser
     server-read             read by Fynd's server from the page
   None of them is a check: a record is verified only by its own
   verification, never by how it was captured. */
const CAPTURES = ['copied-from-page', 'supplied-transcription', 'browser-extension', 'server-read'];

/* The brands' own sites. A source on any other host is refused. */
const OFFICIAL_HOSTS = {
  UNIQLO: ['www.uniqlo.com', 'faq-us.uniqlo.com'],
  Nike: ['www.nike.com'],
  Carhartt: ['www.carhartt.com'],
  'H&M': ['www2.hm.com'],
  Zara: ['www.zara.com']
};

/* How each brand writes a product's code in its own links, around the
   code a record keeps: Zara after a "p" (…-p00761810.html); H&M with a
   three-digit colour after it (productpage.0685816001.html), which a
   record's chart doesn't depend on. Every other brand: the code alone. */
const CODE_FORMS = { Zara: { before: 'p?' }, 'H&M': { after: '(?:\\d{3})?' } };

/* Whether a link's path names this product: its whole code, never part
   of a longer one (K121 is not K1210; E475378 is not E4753780). */
function codeIn(path, brand, code) {
  const form = CODE_FORMS[brand] || {};
  const own = String(code).split('-')[0].toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!own) return false;
  return new RegExp(`(?:^|[^a-z0-9])${form.before || ''}${own}${form.after || ''}(?:[^a-z0-9]|$)`).test(String(path).toLowerCase());
}

/* The market a brand's address names, or null: "/us/en/…", "/en_us/…",
   "/en-gb/…" say it; an address that doesn't is not guessed. A record is
   of one region, and a link to another market's page is not that
   product there: its sizes, its chart, even its code can differ. */
function marketOf(path) {
  const parts = String(path || '').split('/').filter(Boolean).slice(0, 2);
  for (const p of parts) {
    const pair = /^[a-z]{2}[_-]([a-z]{2})$/i.exec(p);
    if (pair) return pair[1].toUpperCase();
    if (/^[a-z]{2}$/i.test(p) && !/^(en|fr|es|de|it|ja|zh|ko|pt|nl|sv|da|pl|t|p)$/i.test(p)) return p.toUpperCase();
  }
  return null;
}

const isPlainObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const isNumber = (v) => typeof v === 'number' && Number.isFinite(v) && v > 0;
const isDate = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));
const ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function officialUrl(brand, url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && (OFFICIAL_HOSTS[brand] || []).includes(u.hostname);
  } catch (err) {
    return false;
  }
}

/* Every problem with a record, as { field, message }. An empty list
   means the record may be loaded. */
function validate(record) {
  const errors = [];
  const fail = (field, message) => errors.push({ field, message });
  if (!isPlainObject(record)) return [{ field: 'record', message: 'A sizing record is an object.' }];
  const r = record;

  if (r.sizingVersion !== SIZING_VERSION) fail('sizingVersion', `Expected sizingVersion ${SIZING_VERSION}.`);
  if (typeof r.id !== 'string' || !ID.test(r.id)) fail('id', 'The id is lower-case words joined by hyphens.');
  if (!Object.prototype.hasOwnProperty.call(OFFICIAL_HOSTS, r.brand)) fail('brand', `Brand must be one of ${Object.keys(OFFICIAL_HOSTS).join(', ')}.`);
  const product = isPlainObject(r.product) ? r.product : {};
  if (typeof product.name !== 'string' || !product.name) fail('product.name', 'Give the product\'s name as the brand displays it.');
  if (product.pageTitle !== undefined && (typeof product.pageTitle !== 'string' || !product.pageTitle)) fail('product.pageTitle', 'A page title, when kept, is the page\'s own.');
  if (product.audience !== undefined && !LINES.includes(product.audience)) fail('product.audience', `Audience, when kept, is one of ${LINES.join(', ')}.`);
  if (!officialUrl(r.brand, product.url)) fail('product.url', 'The product URL must be on the brand\'s own site.');
  if (!CATEGORIES.includes(r.category)) fail('category', `Category must be one of ${CATEGORIES.join(', ')}.`);
  else if (!GARMENT_TYPES[r.category].includes(product.garmentType)) fail('product.garmentType', `A ${r.category} record's garment type is ${GARMENT_TYPES[r.category].join(' or ')}.`);
  if (typeof r.region !== 'string' || !/^[A-Z]{2}$/.test(r.region)) fail('region', 'Region is a two-letter country code.');
  if (!LINES.includes(r.line)) fail('line', `Line must be one of ${LINES.join(', ')}.`);
  if (!SCALES.includes(r.sizeScale)) fail('sizeScale', `Size scale must be one of ${SCALES.join(', ')}.`);
  if (r.line !== 'unisex' && r.sizeScale !== r.line) fail('sizeScale', 'A men\'s or women\'s product is sized on its own scale.');
  if (!UNITS.includes(r.units)) fail('units', 'Units are in or cm.');

  const sizes = Array.isArray(r.sizes) ? r.sizes : [];
  if (!sizes.length || sizes.some((s) => typeof s !== 'string' || !s) || new Set(sizes).size !== sizes.length) {
    fail('sizes', 'List each size once, smallest first.');
  }

  if (!isPlainObject(r.fit) || !FIT_CLASSES.includes(r.fit.fitClass) || typeof r.fit.brandWords !== 'string') {
    fail('fit', `Give the brand's fit words and a fit class (${FIT_CLASSES.join(', ')}).`);
  }
  if (!isPlainObject(r.material) || (r.material.stretch !== null && !STRETCH.includes(r.material.stretch))) {
    fail('material.stretch', `Stretch is ${STRETCH.join(', ')}, or null when the brand does not say.`);
  }

  if (r.construction !== undefined) {
    const c = r.construction;
    if (!isPlainObject(c) || (c.sleeve !== null && !SLEEVE_TYPES.includes(c.sleeve))) {
      fail('construction.sleeve', `Sleeves are ${SLEEVE_TYPES.join(', ')}, or null when the brand does not say.`);
    } else if (c.sleeve && (typeof c.source !== 'string' || !c.source)) {
      fail('construction.source', 'Say where the brand describes how the sleeves are set.');
    } else if (c.notes !== undefined && c.notes !== null && (typeof c.notes !== 'string' || !c.notes)) {
      fail('construction.notes', 'Construction notes, when kept, are the brand\'s own words.');
    }
  }

  const charts = isPlainObject(r.charts) ? r.charts : {};
  if (isPlainObject(charts.garment) && charts.garment.origin !== undefined) {
    const g = charts.garment;
    if (!ORIGINS.includes(g.origin)) fail('charts.garment.origin', `Origin is ${ORIGINS.join(' or ')}.`);
    else if ((g.origin === 'physical-measurement' || g.origin === 'crowdsourced') && (typeof g.measuredBy !== 'string' || !g.measuredBy.trim() || !isDate(g.measuredAt))) {
      fail('charts.garment.origin', g.origin === 'crowdsourced'
        ? 'Crowdsourced measurements name who gathered them and the date.'
        : 'A garment measured by hand names who measured it and the date.');
    }
  }
  if (!charts.body && !charts.garment) fail('charts', 'A record needs a body chart, a garment chart, or both.');
  const checkChart = (kind, table) => {
    const chart = charts[kind];
    if (chart === undefined) return;
    const at = `charts.${kind}`;
    if (!isPlainObject(chart)) { fail(at, 'A chart is an object.'); return; }
    if (chart.measures !== MEASURES[kind]) fail(`${at}.measures`, `A ${kind} chart measures "${MEASURES[kind]}".`);
    ['title', 'designation'].forEach((k) => {
      if (chart[k] !== undefined && (typeof chart[k] !== 'string' || !chart[k])) fail(`${at}.${k}`, `A chart's ${k}, when kept, is the brand's own.`);
    });
    if (!officialUrl(r.brand, chart.source)) fail(`${at}.source`, 'A chart\'s source must be on the brand\'s own site.');
    if (!isDate(chart.retrievedAt)) fail(`${at}.retrievedAt`, 'Give the date the chart was read, as YYYY-MM-DD.');
    const dims = isPlainObject(chart.dimensions) ? chart.dimensions : {};
    if (!Object.keys(dims).length) fail(`${at}.dimensions`, 'Name the dimensions the chart holds.');
    Object.entries(dims).forEach(([dim, spec]) => {
      const allowed = table[dim];
      if (!allowed) { fail(`${at}.dimensions.${dim}`, `${dim} is not a ${kind} dimension.`); return; }
      if (!isPlainObject(spec) || !allowed.methods.includes(spec.method)) fail(`${at}.dimensions.${dim}.method`, `Method must be one of ${allowed.methods.join(', ')}.`);
      const src = isPlainObject(spec) && isPlainObject(spec.methodSource) ? spec.methodSource : {};
      if (!officialUrl(r.brand, src.url) || typeof src.says !== 'string' || !src.says) {
        fail(`${at}.dimensions.${dim}.methodSource`, 'Say where the brand states how this was measured: its URL and what it says.');
      }
      if (isPlainObject(spec) && spec.method === 'flat-width-armpit-to-armpit') {
        const d = spec.derivedCircumference;
        if (!isPlainObject(d) || d.status !== 'estimated' || d.factor !== 2 || typeof d.derivation !== 'string' || !d.derivation) {
          fail(`${at}.dimensions.${dim}.derivedCircumference`, 'A flat width says how a circumference is worked out from it: status "estimated", factor 2, and the derivation.');
        }
      }
      if (allowed.kinds && !allowed.kinds.includes(spec.kind)) fail(`${at}.dimensions.${dim}.kind`, `Kind must be one of ${allowed.kinds.join(', ')}.`);
      if (isPlainObject(spec) && spec.status !== undefined && (kind !== 'garment' || !DIMENSION_STATUSES.includes(spec.status))) {
        fail(`${at}.dimensions.${dim}.status`, kind !== 'garment'
          ? 'Only a garment measurement keeps its own status.'
          : `A measurement's own status, when kept, is ${DIMENSION_STATUSES.join(' or ')}: only the record's verification makes it verified.`);
      }
    });
    const rows = isPlainObject(chart.sizes) ? chart.sizes : {};
    Object.keys(rows).forEach((size) => {
      if (!sizes.includes(size)) fail(`${at}.sizes.${size}`, `${size} is not one of this product's sizes.`);
    });
    sizes.forEach((size) => {
      const row = rows[size];
      if (!isPlainObject(row)) return;           /* a size the chart leaves out is unknown */
      Object.entries(row).forEach(([dim, cell]) => {
        const spec = dims[dim];
        const where = `${at}.sizes.${size}.${dim}`;
        if (!spec) { fail(where, `${dim} is not declared in this chart.`); return; }
        if (!isPlainObject(cell) || typeof cell.text !== 'string' || !cell.text) { fail(where, 'Keep the text the value was copied from.'); return; }
        if (spec.kind === 'range') {
          if (!isNumber(cell.min) || !isNumber(cell.max) || cell.min >= cell.max) fail(where, 'A range has a min below its max.');
        } else if (!isNumber(cell.value)) {
          fail(where, 'A value is a positive number.');
        }
      });
    });
  };
  checkChart('body', BODY_DIMENSIONS);
  checkChart('garment', GARMENT_DIMENSIONS);

  const sources = Array.isArray(r.sources) ? r.sources : [];
  if (!sources.length) fail('sources', 'List the sources the record was copied from.');
  sources.forEach((s, i) => {
    if (!isPlainObject(s) || !officialUrl(r.brand, s.url)) fail(`sources.${i}.url`, 'Each source must be on the brand\'s own site.');
    else if (!isDate(s.retrievedAt)) fail(`sources.${i}.retrievedAt`, 'Give the date it was read, as YYYY-MM-DD.');
  });

  if (r.capture !== undefined) {
    const c = r.capture;
    if (!isPlainObject(c) || !CAPTURES.includes(c.how)) fail('capture.how', `How the values reached Fynd is one of ${CAPTURES.join(', ')}.`);
    else if (!isDate(c.at) || typeof c.by !== 'string' || !c.by.trim()) fail('capture', 'Say who captured the values and when.');
  }

  if (!isDate(r.retrievedAt)) fail('retrievedAt', 'Give the date the record was read from its sources, as YYYY-MM-DD.');

  /* what a reviewer still has to check: a record waiting on that check
     is "pending" and can't also be verified */
  if (r.review !== undefined) {
    const rv = r.review;
    if (!isPlainObject(rv) || !['pending', 'done'].includes(rv.status) || typeof rv.needs !== 'string' || !rv.needs) fail('review', 'A review is "pending" or "done", and says what it checks.');
    else if (rv.status === 'pending' && isPlainObject(r.verification) && r.verification.status === 'verified') fail('review', 'A record still pending review can\'t be verified.');
  }

  const v = isPlainObject(r.verification) ? r.verification : {};
  if (!VERIFICATION.includes(v.status)) fail('verification.status', 'Verification is "unverified" or "verified".');
  if (v.status === 'verified' && (typeof v.checkedBy !== 'string' || !v.checkedBy.trim() || !isDate(v.checkedAt))) {
    fail('verification', 'A verified record names who checked it and the date.');
  }
  return errors;
}

/* What one method measures, as a class a comparison can reason about:
     flat            a garment width laid flat (chest, armpit to armpit)
     circumference   a garment measured all the way around
     length          a garment length (body, sleeve)
     width           a garment width across the shoulders
     body            the body a size is cut for — never the garment
     unknown         the source doesn't say how it was taken
   From the method alone, never from a column's name: a column called
   "chest_circumference" is "unknown" until its source states the method. */
const METHOD_KINDS = methods.METHOD_KINDS;
const methodKind = methods.methodKind;

/* ---------------------------------------------------------
   Human approval (./approvals.json)
   ---------------------------------------------------------
   A record's content, as the hash an approval is bound to: every field
   but `verification` (which the approval itself completes), keys in a
   fixed order. Change any value, method, source or note after approval
   and the approval no longer matches. */
function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (isPlainObject(v)) return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
  return JSON.stringify(v === undefined ? null : v);
}
function contentHash(record) {
  const rest = Object.assign({}, record);
  delete rest.verification;
  return crypto.createHash('sha256').update(canonical(rest)).digest('hex');
}

/* names an automated check goes by: never a person's approval */
const AUTOMATED_APPROVER = /claude|automat|audit|\bbot\b|-bot|script|\bci\b|github|pipeline|extract|scrap|crawler|validator|\bllm\b|\bmodel\b/i;
const SHA256 = /^[a-f0-9]{64}$/;

/* Every URL a record cites for its numbers and methods: each chart's
   source and each dimension's methodSource. */
function citedUrls(record) {
  const urls = new Set();
  Object.values((record && record.charts) || {}).forEach((chart) => {
    if (!isPlainObject(chart)) return;
    if (chart.source) urls.add(chart.source);
    Object.values(chart.dimensions || {}).forEach((d) => { if (d && d.methodSource && d.methodSource.url) urls.add(d.methodSource.url); });
  });
  return [...urls];
}

/* Why an approval entry can't stand for this record ([] when it can). */
function approvalProblems(record, entry) {
  const problems = [];
  if (!isPlainObject(entry)) return ['no approval'];
  const by = typeof entry.approvedBy === 'string' ? entry.approvedBy.trim() : '';
  if (!by) problems.push('names no approver');
  else if (AUTOMATED_APPROVER.test(by)) problems.push('approver is an automated check, not a person');
  if (!isDate(entry.approvedAt)) problems.push('no approval date');
  if (entry.contentHash !== contentHash(record)) problems.push('record changed since it was approved');
  const evidence = Array.isArray(entry.evidence) ? entry.evidence : [];
  const valid = evidence.filter((e) => isPlainObject(e) && officialUrl(record.brand, e.url) && typeof e.archive === 'string' && e.archive.trim() && SHA256.test(String(e.sha256)));
  if (valid.length !== evidence.length) problems.push('evidence entry without an official URL, an archived copy and its sha256');
  const covered = new Set(valid.map((e) => e.url));
  const missing = citedUrls(record).filter((u) => !covered.has(u));
  if (!evidence.length) problems.push('no archived evidence');
  else if (missing.length) problems.push(`no archived evidence for ${missing.join(', ')}`);
  /* each archive is one the manifest lists, for exactly this source, hash and brand */
  valid.forEach((e) => {
    const m = MANIFEST.find((a) => isPlainObject(a) && a.path === e.archive);
    if (!m) { problems.push(`evidence ${e.archive} is not in the evidence manifest`); return; }
    if (m.sha256 !== e.sha256) problems.push(`evidence ${e.archive}: its sha256 is not the manifest's`);
    if (m.sourceUrl !== e.url) problems.push(`evidence ${e.archive}: the manifest archives ${m.sourceUrl}, not ${e.url}`);
    if (m.brand !== record.brand) problems.push(`evidence ${e.archive}: archived for ${m.brand}, not ${record.brand}`);
    if (m.productCode !== null && record.product && m.productCode !== record.product.code) problems.push(`evidence ${e.archive}: archived for product ${m.productCode}, not ${record.product.code}`);
    manifestEntryProblems(m).forEach((p) => problems.push(`evidence ${e.archive}: ${p}`));
    /* independent: whoever captured the evidence doesn't approve it (by name; see normaliseName) */
    if (by && sameHuman(by, m.capturedBy)) problems.push(`approver captured evidence ${e.archive}: the approval must be independent of the capture`);
    if (by && sameHuman(by, m.captureTool)) problems.push(`approver is the tool that captured ${e.archive}, not a person`);
  });
  /* nor whoever supplied the record's values */
  if (by && isPlainObject(record.capture) && sameHuman(by, record.capture.by)) problems.push('approver supplied the record\'s values (capture.by): the approval must be independent of the capture');
  reviewProblems(record, entry, valid).forEach((p) => problems.push(p));
  return problems;
}

/* ---------------------------------------------------------
   The evidence manifest (./evidence/manifest.json)
   ---------------------------------------------------------
   One entry per archived file. The file's own name carries the first 12
   hex digits of its sha256, so a file whose bytes change no longer matches
   its name or its entry; a new capture should be a new file (rewriting an
   entry with its file is left to review of the change). A matching hash proves the file is
   the one reviewed — never that the page it shows is authentic. */
/* 'dom-snapshot-html': the page's (or one element's) DOM serialised by a
   browser after it had rendered — never the raw HTTP response. */
const ARTIFACT_TYPES = ['screenshot-png', 'screenshot-jpeg', 'rendered-html', 'pdf', 'mhtml', 'dom-snapshot-html'];
/* How an artifact was captured (captureMethod; absent reads as
   'manual-browser', how every entry before it was made):
     manual-browser     a person saved it from a browser they operated
     automated-browser  a tool drove the browser (scripts/capture-evidence.js),
                        started by the person named in capturedBy
   capturedBy is always that person, never the tool: the tool is named in
   captureTool and captureToolVersion, the browser in browser and
   browserVersion, and the moment in capturedAtTime (ISO 8601 with its
   offset, whose date is capturedAt). An automated capture names all of
   them. A tool can collect evidence; it is never an approver. */
const CAPTURE_METHODS = ['manual-browser', 'automated-browser'];
const ISO_TIME = /^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;
const PAGE_TYPES = ['product-page', 'size-guide', 'method-guide'];
const CHART_TABS = ['product', 'body', null];
const ARTIFACT_UNITS = ['in', 'cm', null];
const EVIDENCE_DIR = 'api/_sizing/evidence/';

/* Every problem with one manifest entry ([] when it is complete). */
function manifestEntryProblems(m) {
  if (!isPlainObject(m)) return ['not a manifest entry'];
  const p = [];
  const text = (v) => typeof v === 'string' && v.trim() !== '';
  if (!text(m.id)) p.push('no id');
  if (!OFFICIAL_HOSTS[m.brand]) p.push('no known brand');
  if (m.productCode !== null && !text(m.productCode)) p.push('no product code');
  if (m.productCode === null && m.page !== 'method-guide') p.push('only a brand-wide method guide may name no product');
  if (!officialUrl(m.brand, m.sourceUrl)) p.push('source URL not on the brand\'s own site');
  if (!officialUrl(m.brand, m.finalUrl)) p.push('final URL not on the brand\'s own site');
  if (!isDate(m.capturedAt)) p.push('no capture date');
  if (!text(m.capturedBy)) p.push('names no one who captured it');
  else if (AUTOMATED_APPROVER.test(m.capturedBy)) p.push('captured by an automated check, not a person');
  if (!ARTIFACT_TYPES.includes(m.type)) p.push(`type is not one of ${ARTIFACT_TYPES.join(', ')}`);
  if (!SHA256.test(String(m.sha256))) p.push('no full sha256');
  if (!text(m.path) || !m.path.startsWith(EVIDENCE_DIR) || m.path.split('/').includes('..') || m.path.includes('\\')) p.push(`path not under ${EVIDENCE_DIR}`);
  else if (SHA256.test(String(m.sha256)) && !m.path.split('/').pop().includes(`.${m.sha256.slice(0, 12)}.`)) p.push('file name does not carry its sha256\'s first 12 digits');
  if (!PAGE_TYPES.includes(m.page)) p.push(`page is not one of ${PAGE_TYPES.join(', ')}`);
  if (!CHART_TABS.includes(m.tab)) p.push('tab is not product, body or null');
  if (!ARTIFACT_UNITS.includes(m.unit)) p.push('unit is not in, cm or null');
  captureProblems(m).forEach((x) => p.push(x));
  return p;
}

/* How it was captured (CAPTURE_METHODS): each field, when given, well
   formed; an automated capture names its tool, version, browser, browser
   version and moment, beside the person in capturedBy. */
function captureProblems(m) {
  const p = [];
  const text = (v) => typeof v === 'string' && v.trim() !== '';
  const method = m.captureMethod === undefined ? 'manual-browser' : m.captureMethod;
  if (!CAPTURE_METHODS.includes(method)) { p.push(`capture method is not one of ${CAPTURE_METHODS.join(', ')}`); return p; }
  const automated = method === 'automated-browser';
  ['captureTool', 'captureToolVersion', 'browser', 'browserVersion'].forEach((k) => {
    if (m[k] === undefined || m[k] === null) { if (automated) p.push(`an automated capture names its ${k}`); }
    else if (!text(m[k]) || m[k].length > 120) p.push(`${k} is not a short text`);
  });
  if (m.capturedAtTime === undefined || m.capturedAtTime === null) {
    if (automated) p.push('an automated capture gives capturedAtTime');
  } else {
    const t = ISO_TIME.exec(String(m.capturedAtTime));
    if (!t || Number.isNaN(Date.parse(m.capturedAtTime))) p.push('capturedAtTime is not an ISO 8601 time with its offset');
    else if (t[1] !== m.capturedAt) p.push('capturedAtTime is not on capturedAt');
  }
  /* the tool's name is never the person's */
  if (text(m.captureTool) && text(m.capturedBy) && sameHuman(m.captureTool, m.capturedBy)) p.push('capturedBy names the tool, not the person who ran it');
  return p;
}

/* ---------------------------------------------------------
   Independent approval: names compared as written
   ---------------------------------------------------------
   A person's name as a comparable form: Unicode NFKC, trimmed, runs of
   whitespace one space, case folded. This is a name-based safeguard,
   not identity: two people may share a name, and one person may write
   theirs two ways. It catches the plain case — the same name capturing
   evidence (or supplying the record's values) and approving it — and
   nothing more; the review of the change is what knows who is who. */
function normaliseName(v) {
  return String(v === undefined || v === null ? '' : v).normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('en-US');
}
const sameHuman = (a, b) => normaliseName(a) !== '' && normaliseName(a) === normaliseName(b);

/* ---------------------------------------------------------
   The review an approval records (entry.review)
   ---------------------------------------------------------
   What the person checked, against which archived artifact (by manifest
   id; each one also among the approval's own evidence):
     identity      { productCode, productId, title, artifact }: the
                   product page archived for this very product
     sizes         the size labels, exactly the record's, in its order
     cells         { inches, centimetres }: cells checked in each unit;
                   the record's own unit covers every cell it stores
     methods       { <chart>: { <dimension>: { heading, basis, quote,
                   artifact } } } for every dimension of every chart:
                   heading exactly as the chart prints it (the record's
                   label); basis "stated" (the product's own page or
                   chart says how, quoted), "not-stated" (it doesn't, and
                   the record says not-stated) or "inferred" (refused)
     construction  { sleeve, basis, quote, artifact }: "stated" whenever
                   the record names a sleeve construction, which seam
                   measurements rely on; otherwise "not-stated", and
                   those measurements stay out (garmentEligibility)
     conflicts     what the source and the record disagree on: empty
   A generic measuring guide is never "stated" for a product: a stated
   basis cites an artifact archived for this product. */
const METHOD_BASES = ['stated', 'not-stated', 'inferred'];

function reviewProblems(record, entry, evidence) {
  const rv = entry.review;
  if (!isPlainObject(rv)) return ['no review recorded'];
  const p = [];
  const text = (v) => typeof v === 'string' && v.trim() !== '';
  const code = record.product && record.product.code;
  /* an artifact the approval itself archives: by manifest id, with the same path and hash */
  const artifact = (id, what) => {
    const m = text(id) ? MANIFEST.find((a) => isPlainObject(a) && a.id === id) : null;
    if (!m) { p.push(`${what}: no archived artifact named`); return null; }
    if (!evidence.some((e) => e.archive === m.path && e.sha256 === m.sha256)) { p.push(`${what}: artifact ${id} is not among this approval's evidence`); return null; }
    return m;
  };
  const ownArtifact = (id, what) => {
    const m = artifact(id, what);
    if (m && (m.brand !== record.brand || m.productCode !== code)) { p.push(`${what}: artifact ${id} is not archived for this product`); return null; }
    return m;
  };

  /* identity */
  const id = isPlainObject(rv.identity) ? rv.identity : {};
  if (id.productCode !== code) p.push(`identity: product code ${id.productCode} is not the record's ${code}`);
  if (!text(id.productId)) p.push('identity: no product ID');
  if (!text(id.title)) p.push('identity: no page title');
  else if (record.product && record.product.pageTitle !== undefined && id.title !== record.product.pageTitle) p.push('identity: the page title is not the record\'s');
  const page = ownArtifact(id.artifact, 'identity');
  if (page && page.page !== 'product-page') p.push(`identity: artifact ${id.artifact} is not a product page`);

  /* size labels */
  if (!Array.isArray(rv.sizes) || JSON.stringify(rv.sizes) !== JSON.stringify(record.sizes)) p.push('sizes: the labels reviewed are not exactly the record\'s');

  /* every stored cell, in the record's own unit; the other unit counted too */
  const stored = Object.values(record.charts || {}).reduce((n, c) => n + Object.values((c && c.sizes) || {}).reduce((k, row) => k + Object.keys(row || {}).length, 0), 0);
  const cells = isPlainObject(rv.cells) ? rv.cells : {};
  const count = (v) => Number.isInteger(v) && v >= 0;
  if (!count(cells.inches) || !count(cells.centimetres)) p.push('cells: say how many were checked in inches and in centimetres');
  else if (cells[record.units === 'cm' ? 'centimetres' : 'inches'] !== stored) p.push(`cells: ${cells[record.units === 'cm' ? 'centimetres' : 'inches']} of ${stored} checked in the record's own unit`);

  /* every dimension of every chart, its heading and how its method is known */
  const reviewed = isPlainObject(rv.methods) ? rv.methods : {};
  Object.entries(record.charts || {}).forEach(([kind, chart]) => {
    const dims = (isPlainObject(chart) && chart.dimensions) || {};
    const got = isPlainObject(reviewed[kind]) ? reviewed[kind] : {};
    Object.keys(got).filter((d) => !dims[d]).forEach((d) => p.push(`${kind}.${d}: reviewed, but not in the record`));
    Object.entries(dims).forEach(([dim, spec]) => {
      const at = `${kind}.${dim}`;
      const r = got[dim];
      if (!isPlainObject(r)) { p.push(`${at}: not reviewed`); return; }
      if (!text(r.heading)) p.push(`${at}: no chart heading`);
      else if (spec.label !== undefined && r.heading !== spec.label) p.push(`${at}: heading "${r.heading}" is not the record's "${spec.label}"`);
      if (!METHOD_BASES.includes(r.basis)) { p.push(`${at}: basis is not stated, not-stated or inferred`); return; }
      if (r.basis === 'inferred') { p.push(`${at}: method inferred, not stated by the source`); return; }
      if (r.basis === 'stated') {
        if (spec.method === methods.NOT_STATED) p.push(`${at}: reviewed as stated, but the record says not-stated`);
        if (!text(r.quote)) p.push(`${at}: a stated method without the source's words`);
        ownArtifact(r.artifact, at);
        return;
      }
      /* not-stated: the record must say so, and the heading is still read off this product's own chart */
      if (spec.method !== methods.NOT_STATED) p.push(`${at}: reviewed as not stated, but the record names ${spec.method}`);
      ownArtifact(r.artifact, at);
    });
  });

  /* construction: what seam measurements rely on */
  const c = isPlainObject(rv.construction) ? rv.construction : null;
  const sleeve = isPlainObject(record.construction) && SLEEVE_TYPES.includes(record.construction.sleeve) ? record.construction.sleeve : null;
  if (!c || !METHOD_BASES.includes(c.basis)) p.push('construction: not reviewed');
  else if (c.basis === 'inferred') p.push('construction: inferred, not stated by the source');
  else if (sleeve) {
    if (c.basis !== 'stated') p.push(`construction: the record names ${sleeve} sleeves, unsupported by the source`);
    else {
      if (c.sleeve !== sleeve) p.push(`construction: reviewed as ${c.sleeve}, but the record names ${sleeve}`);
      if (!text(c.quote)) p.push('construction: stated without the source\'s words');
      ownArtifact(c.artifact, 'construction');
    }
  } else if (c.basis === 'stated') p.push('construction: reviewed as stated, but the record names none');

  if (!Array.isArray(rv.conflicts)) p.push('conflicts: not recorded');
  else if (rv.conflicts.length) p.push(`conflicts: ${rv.conflicts.length} unresolved`);
  return p;
}

/* The human approval that stands for this record, or null. */
function approvalOf(record) {
  if (!isPlainObject(record) || typeof record.id !== 'string') return null;
  return APPROVALS.find((a) => isPlainObject(a) && a.recordId === record.id && approvalProblems(record, a).length === 0) || null;
}

/* Verified: its own verification says so, names who checked it and
   when, no review is pending, and a human approval stands for it. */
function isVerified(record) {
  const v = record && record.verification;
  if (!v || v.status !== 'verified' || typeof v.checkedBy !== 'string' || !v.checkedBy.trim() || !isDate(v.checkedAt)) return false;
  if (record.review && record.review.status === 'pending') return false;
  return approvalOf(record) !== null;
}

/* the methods that start or end at a seam: where that seam sits depends
   on how the sleeves are set (a raglan has no shoulder seam; a dropped
   shoulder puts it on the upper arm), so they need the construction */
const SEAM_METHODS = { sleeveLength: 'shoulder-seam-to-cuff', shoulderWidth: 'seam-to-seam' };
const isSeamMethod = (dim, method) => SEAM_METHODS[dim] === method;

/* Whether one garment measurement of a sizing record may be compared:
   { eligible, reasons: [{ code, why }] }. The one place that decides it
   (measurementStatus, and through it the engine's usableDim; the method
   itself is also held by methods.relation in the engine's comparable(),
   which says "method not stated" in its own words). */
function garmentEligibility(record, dim) {
  const reasons = [];
  const no = (code, why) => reasons.push({ code, why });
  const chart = record && record.charts && record.charts.garment;
  const spec = chart && chart.dimensions && chart.dimensions[dim];
  if (!spec) return { eligible: false, reasons: [{ code: 'no-measurement', why: 'no such garment measurement' }] };
  if (chart.measures !== MEASURES.garment) no('not-garment', 'not marked as a finished-garment measurement');
  if (chart.origin === 'crowdsourced' || spec.status === 'crowdsourced') no('crowdsourced', 'gathered from shoppers');
  else if (chart.origin !== undefined && !['official-published', 'physical-measurement'].includes(chart.origin)) no('origin', 'where the numbers come from isn\'t one Fynd accepts');
  if (spec.status === 'unverified') no('marked-unverified', 'marked unverified by its reviewer');
  if (!methods.isMethod(dim, spec.method) || spec.method === methods.NOT_STATED) no('method-not-stated', 'how it was measured isn\'t stated');
  const src = isPlainObject(spec.methodSource) ? spec.methodSource : {};
  if (!officialUrl(record.brand, src.url) || typeof src.says !== 'string' || !src.says.trim()) no('method-source', 'no method source on the brand\'s own site');
  if (!officialUrl(record.brand, chart.source)) no('chart-source', 'chart source not on the brand\'s own site');
  if (isSeamMethod(dim, spec.method)) {
    const c = record.construction;
    if (!isPlainObject(c) || !SLEEVE_TYPES.includes(c.sleeve) || typeof c.source !== 'string' || !c.source) no('construction', 'measured from a seam, and how the sleeves are set isn\'t stated');
  }
  if (!isVerified(record)) no('not-approved', 'record not verified with a human approval');
  return { eligible: reasons.length === 0, reasons };
}

/* ---------------------------------------------------------
   Preliminary eligibility (./preliminary.js only)
   ---------------------------------------------------------
   Whether a record nobody has approved may be read for a PRELIMINARY
   chart estimate. It approves nothing: isVerified, measurementStatus and
   garmentEligibility are unchanged, and a record read this way stays
   "unverified" everywhere it is shown.

   A record: passes this schema (so its product, units, what each chart
   measures, its official sources and every method are stated), and was
   not captured from a shopper's browser. */
function preliminaryRecord(record) {
  const reasons = [];
  const no = (code, why) => reasons.push({ code, why });
  if (!isPlainObject(record) || validate(record).length) no('invalid-record', 'not a complete sizing record');
  else if (record.capture && record.capture.how === 'browser-extension') no('shopper-submitted', 'captured from a shopper\'s browser');
  return { eligible: reasons.length === 0, reasons };
}

/* One garment measurement of it: every rule an approved measurement is
   held to (garmentEligibility: a finished-garment chart, never
   crowdsourced or marked unverified by a reviewer, its method stated and
   sourced, a seam measurement only with the construction stated) — the
   human approval is the one thing it may lack. */
function preliminaryEligibility(record, dim) {
  const own = preliminaryRecord(record);
  if (!own.eligible) return own;
  const reasons = garmentEligibility(record, dim).reasons.filter((r) => r.code !== 'not-approved');
  return { eligible: reasons.length === 0, reasons };
}

/* One garment dimension's status (see the header): "verified",
   "crowdsourced" or "unverified"; null when the record has no such
   garment dimension. A value published without its method can still be
   a checked copy of what the brand publishes — it is never compared
   all the same (methods.relation), and the engine says why. */
function measurementStatus(record, dim) {
  const chart = record && record.charts && record.charts.garment;
  const spec = chart && chart.dimensions && chart.dimensions[dim];
  if (!spec) return null;
  if (chart.origin === 'crowdsourced' || spec.status === 'crowdsourced') return 'crowdsourced';
  if (spec.status === 'unverified') return 'unverified';
  return garmentEligibility(record, dim).reasons.every((r) => r.code === 'method-not-stated') ? 'verified' : 'unverified';
}

/* One size's garment measurement as a whole: { value, unit, method,
   source, status }, read from the record (never stored apart from it),
   or null when the record publishes none for that size. */
function measurementOf(record, size, dim) {
  const chart = record && record.charts && record.charts.garment;
  const cell = chart && chart.sizes && chart.sizes[size] && chart.sizes[size][dim];
  if (!cell || !chart.dimensions[dim]) return null;
  return {
    value: cell.value,
    unit: record.units,
    method: chart.dimensions[dim].method,
    source: { url: chart.source || null, origin: chart.origin || 'official-published', retrievedAt: chart.retrievedAt || null },
    status: measurementStatus(record, dim)
  };
}

module.exports = {
  SIZING_VERSION,
  CATEGORIES,
  LINES,
  FIT_CLASSES,
  STRETCH,
  SLEEVE_TYPES,
  ORIGINS,
  MEASUREMENT_STATUSES,
  CAPTURES,
  GARMENT_TYPES,
  BODY_DIMENSIONS,
  GARMENT_DIMENSIONS,
  OFFICIAL_HOSTS,
  officialUrl,
  codeIn,
  marketOf,
  validate,
  isVerified,
  canonical,
  contentHash,
  approvalOf,
  approvalProblems,
  citedUrls,
  APPROVALS,
  MANIFEST,
  manifestEntryProblems,
  ARTIFACT_TYPES,
  CAPTURE_METHODS,
  captureProblems,
  normaliseName,
  sameHuman,
  PAGE_TYPES,
  EVIDENCE_DIR,
  AUTOMATED_APPROVER,
  SEAM_METHODS,
  isSeamMethod,
  garmentEligibility,
  preliminaryRecord,
  preliminaryEligibility,
  measurementStatus,
  measurementOf,
  METHOD_KINDS,
  methodKind
};
