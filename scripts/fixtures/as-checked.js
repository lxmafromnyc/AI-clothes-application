/* =========================================================
   Fynd — test helper: records marked checked and approved, in memory

   No production record is both verified and approved (api/_sizing/
   approvals.json is empty), so production compares none of their
   garment measurements. A test of the engine's, the endpoint's or the
   interface's own logic on real published numbers stands in an approved
   copy of the live record for its own duration only — in that
   process's memory, never on disk — and puts the original back however
   it ends, a thrown error or a rejected promise included.

     asChecked(ids, fn)   runs fn (sync or async) with those records
                          replaced by approved copies, then restores
     approvedCopy(r)      a copy of r, verified, its review done, and an
                          in-memory approval for it (approveInMemory)
     approveInMemory(r)   adds an approval for r to the schema's list in
                          this process's memory; returns a function that
                          takes it out again
     UQ_PAIR              the two UNIQLO record ids

   Nothing is assumed: a copy keeps the record's own construction, so a
   record that doesn't say how its sleeves are attached (UNIQLO's, Zara's)
   still has its seam measurements left out (schema.garmentEligibility).

   Isolation: asChecked never touches the shared catalogue, sizing.RECORDS
   (frozen: no entry can be added, removed, replaced or changed). It builds
   an isolated collection — the catalogue's records with the named ones
   replaced by approved copies — and runs the callback inside
   sizing.withCollection(), so the engine, the decision and the endpoints,
   which read sizing.all() and sizing.byId(), see that collection for the
   callback's duration. Nothing is written to a file; test-sizing proves
   the shared list and every production record are unchanged throughout.

   The approval's approver names a fixture, its "archives" are manifest
   entries made up in memory (fixtureEvidence: paths under
   api/_sizing/evidence/fixture/, no file behind any of them), and its
   review is synthetic: every method marked stated with the record's own
   quoted words. None of it is evidence about any product; it exists only
   so a test can reach the logic past the gate. test-sizing proves the
   committed approvals list and the committed manifest hold no such entry.
   ========================================================= */

'use strict';

const crypto = require('crypto');
const sizing = require('../../api/_sizing/records');
const schema = require('../../api/_sizing/schema');

const UQ_PAIR = ['uniqlo-e475378-sweat-pullover-hoodie-us', 'uniqlo-e475377-sweatshirt-us'];
const FIXTURE_APPROVER = 'Fixture reviewer (in-memory, test only)';
/* who "captured" the synthetic evidence: never the approver (schema.approvalProblems
   refuses an approval by whoever captured its evidence) */
const FIXTURE_CAPTURER = 'Fixture capturer (in-memory, test only)';
const FIXTURE_DIR = `${schema.EVIDENCE_DIR}fixture/`;

/* Synthetic, in-memory evidence for a record: a manifest entry for its
   product page and one for each URL it cites, the approval's evidence
   pointing at them, and a review that names them. Never written to disk. */
function fixtureEvidence(record, approvedBy) {
  const code = record.product.code;
  const artifacts = [];
  const add = (url, page, productCode) => {
    const sha = crypto.createHash('sha256').update(`fixture|${record.id}|${artifacts.length}|${url}`).digest('hex');
    const a = {
      id: `fixture-${record.id}-${artifacts.length}`, brand: record.brand, productCode, sourceUrl: url, finalUrl: url,
      capturedAt: '2026-11-26', capturedBy: FIXTURE_CAPTURER, type: 'rendered-html',
      path: `${FIXTURE_DIR}${record.id}/${artifacts.length}.${sha.slice(0, 12)}.html`, sha256: sha,
      page, tab: page === 'size-guide' ? 'product' : null, unit: page === 'size-guide' ? record.units : null
    };
    artifacts.push(a);
    return a;
  };
  const productPage = add(record.product.url, 'product-page', code);
  const byUrl = {};
  /* a chart's source is this product's page; a method source on another page is the brand's guide */
  const charts = Object.values(record.charts || {});
  charts.forEach((c) => { if (c.source && !byUrl[c.source]) byUrl[c.source] = add(c.source, 'size-guide', code); });
  schema.citedUrls(record).forEach((url) => { if (!byUrl[url]) byUrl[url] = add(url, 'method-guide', null); });
  const methods = {};
  Object.entries(record.charts || {}).forEach(([kind, chart]) => {
    methods[kind] = {};
    const shown = byUrl[chart.source] || productPage;
    Object.entries(chart.dimensions || {}).forEach(([dim, spec]) => {
      /* the record's own label; a made-up test record without one gets a heading named as fixture data */
      const heading = spec.label || `FIXTURE heading: ${dim}`;
      methods[kind][dim] = spec.method === 'not-stated'
        ? { heading, basis: 'not-stated', artifact: shown.id }
        : { heading, basis: 'stated', quote: `FIXTURE: ${spec.methodSource ? spec.methodSource.says : ''}`, artifact: shown.id };
    });
  });
  const sleeve = record.construction && schema.SLEEVE_TYPES.includes(record.construction.sleeve) ? record.construction.sleeve : null;
  const stored = charts.reduce((n, c) => n + Object.values(c.sizes || {}).reduce((k, row) => k + Object.keys(row || {}).length, 0), 0);
  const review = {
    identity: { productCode: code, productId: 'FIXTURE', title: record.product.pageTitle || record.product.name, artifact: productPage.id },
    sizes: record.sizes.slice(),
    cells: record.units === 'cm' ? { inches: 0, centimetres: stored } : { inches: stored, centimetres: 0 },
    methods,
    construction: sleeve ? { sleeve, basis: 'stated', quote: `FIXTURE: ${record.construction.source}`, artifact: productPage.id } : { sleeve: null, basis: 'not-stated' },
    conflicts: []
  };
  const evidence = artifacts.map((a) => ({ url: a.sourceUrl, archive: a.path, sha256: a.sha256 }));
  return { artifacts, evidence, review };
}

/* An approval entry for a record, with its synthetic evidence; `manifest` (not enumerable) holds the
   artifacts to put in the schema's manifest, in memory, while the entry stands */
function fixtureApproval(record, approvedBy) {
  const { artifacts, evidence, review } = fixtureEvidence(record, approvedBy);
  const entry = { recordId: record.id, contentHash: schema.contentHash(record), approvedBy: approvedBy || FIXTURE_APPROVER, approvedAt: '2026-11-26', evidence, review };
  Object.defineProperty(entry, 'manifest', { value: artifacts, enumerable: false, writable: true, configurable: true });
  return entry;
}

/* puts entries (and their in-memory artifacts) in the schema's lists; returns a function that takes them out again */
function standInMemory(entries) {
  const artifacts = entries.flatMap((e) => e.manifest || []);
  artifacts.forEach((a) => schema.MANIFEST.push(a));
  entries.forEach((e) => schema.APPROVALS.push(e));
  return () => {
    entries.forEach((e) => { const i = schema.APPROVALS.indexOf(e); if (i >= 0) schema.APPROVALS.splice(i, 1); });
    artifacts.forEach((a) => { const i = schema.MANIFEST.indexOf(a); if (i >= 0) schema.MANIFEST.splice(i, 1); });
  };
}

function approveInMemory(record) {
  return standInMemory([fixtureApproval(record)]);
}

/* How a test states a garment's sleeves, when its subject needs seam measurements compared: test
   data, named as such in its own source — never the brand's word, never applied unless a test asks. */
const FIXTURE_CONSTRUCTION = (sleeve) => ({ sleeve, notes: null, source: `TEST FIXTURE: ${sleeve} stated for this test; not the brand's word` });

/* a copy with its approval; `release` takes the approval out again. opts.construction states the
   copy's sleeves as test data (FIXTURE_CONSTRUCTION) — only when the test asks */
function approvedCopy(record, opts) {
  const copy = JSON.parse(JSON.stringify(record));
  if (opts && opts.construction) copy.construction = FIXTURE_CONSTRUCTION(opts.construction);
  if (copy.review) copy.review.status = 'done';
  copy.verification = { status: 'verified', checkedBy: FIXTURE_APPROVER, checkedAt: '2026-11-26' };
  const release = approveInMemory(copy);
  Object.defineProperty(copy, 'release', { value: release, enumerable: false });
  return copy;
}

function asChecked(ids, fn, opts) {
  /* built on the collection readers see now: the shared catalogue, or — called inside another asChecked — that one's
     isolated collection, so a nested call keeps the outer call's approved copies */
  const current = sizing.all();
  ids.forEach((id) => { if (!current.some((r) => r.id === id)) throw new Error(`asChecked: no record ${id}`); });
  const copies = ids.map((id) => Object.freeze(approvedCopy(current.find((r) => r.id === id), opts)));
  /* an isolated collection: the current records, the named ones as their approved copies */
  const isolated = current.map((r) => copies.find((c) => c.id === r.id) || r);
  const release = () => copies.forEach((c) => c.release());
  let out;
  try { out = sizing.withCollection(isolated, fn); } catch (err) { release(); throw err; }
  if (out && typeof out.then === 'function') return out.finally(release);
  release();
  return out;
}

module.exports = { asChecked, approvedCopy, approveInMemory, fixtureApproval, fixtureEvidence, standInMemory, UQ_PAIR, FIXTURE_APPROVER, FIXTURE_CAPTURER, FIXTURE_CONSTRUCTION, FIXTURE_DIR };
