#!/usr/bin/env node
/* =========================================================
   Fynd — compare an extraction with a sizing record, for a person to review

     node scripts/compare-evidence.js --record <record id> --extraction <extraction.json>
                                      --capture <capture folder> [--out <folder outside the repo>]

   Sets what scripts/extract-evidence.js read from a capture beside the
   record as it stands, and writes, outside the repository:
     review-report.md          every difference, in words
     draft-manifest.json       the capture's draft manifest entries, re-checked
                               (schema.manifestEntryProblems)
     review-form.json          a blank independent review, in the shape
                               schema.reviewProblems reads, for a person to fill
     unresolved.json           the final list of what is still open

   It flags: title, product code and Product ID differences; missing or
   extra sizes; every stored cell against its source cell (text and value);
   differences between the inch and centimetre tables beyond rounding
   (worked out here only to compare, never stored); headings missing or
   differing; methods the record states that the product's own chart
   doesn't (and the reverse); construction; and every cited source with no
   captured evidence.

   It never changes a record, the approvals, the evidence manifest or a
   test, never marks a record verified or comparable, and is no approval:
   the form it writes is blank, and only a named person, independent of
   whoever captured the evidence, may complete it.
   ========================================================= */

'use strict';

const fs = require('fs');
const path = require('path');
const schema = require('../api/_sizing/schema');

const REPO = path.resolve(__dirname, '..');
const CM_PER_IN = 2.54;
/* UNIQLO and most brands publish inches to the nearest quarter: a cm value
   whose inch reading is within this of the stored inch value is rounding */
const ROUNDING_IN = 0.25;

function insideRepo(dir) {
  const rel = path.relative(REPO, path.resolve(dir));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}
const squash = (s) => String(s || '').replace(/\s+/g, '').toLowerCase();
const GARMENT_DIMS = ['bodyLength', 'shoulderWidth', 'chestWidth', 'sleeveLength'];

function stateOf(x, page, tab, unit) {
  return (x.states || []).find((s) => s.page === page && (tab === undefined || s.tab === tab) && (unit === undefined || s.unit === unit)) || null;
}
const firstChart = (s) => (s && s.captured !== false && s.charts && s.charts.length === 1 ? s.charts[0] : null);

/* Every difference between the extraction and the record: [{ severity, kind, where, record, source, note }]. */
function compare(extraction, record, captureLog) {
  const out = [];
  const add = (severity, kind, where, rec, src, note) => out.push({ severity, kind, where, record: rec === undefined ? null : rec, source: src === undefined ? null : src, note: note || null });
  const x = extraction || { states: [] };
  const log = captureLog || {};

  if (x.recordId && x.recordId !== record.id) add('conflict', 'identity', 'record', record.id, x.recordId, 'the capture was made for another record');
  (x.problems || []).forEach((p) => add('conflict', 'evidence-integrity', 'files', null, p));

  /* the five states */
  const expected = [['product-page', null, null], ['size-guide', 'product', record.units], ['size-guide', 'product', record.units === 'in' ? 'cm' : 'in'], ['size-guide', 'body', record.units], ['size-guide', 'body', record.units === 'in' ? 'cm' : 'in']];
  expected.forEach(([page, tab, unit]) => {
    if (tab === 'body' && !record.charts.body) return;
    const s = page === 'product-page' ? stateOf(x, page) : stateOf(x, page, tab, unit);
    if (!s || s.captured === false) add('missing', 'evidence', `${page}${tab ? ` ${tab} ${unit}` : ''}`, null, null, s && s.problems ? s.problems.join('; ') : 'not captured');
  });

  /* identity */
  const ps = stateOf(x, 'product-page');
  const id = ps && ps.identity;
  if (id) {
    if (record.product.pageTitle !== undefined && id.title !== record.product.pageTitle) add('conflict', 'identity', 'page title', record.product.pageTitle, id.title);
    if (record.product.pageTitle === undefined) add('open', 'identity', 'page title', null, id.title, 'the record keeps no page title');
    if (!id.finalUrl || !schema.codeIn(new URL(id.finalUrl).pathname, record.brand, record.product.code)) add('conflict', 'identity', 'product code', record.product.code, id.finalUrl, 'the page reached doesn\'t name this product code');
    if (id.codeFromPage && !schema.codeIn(`/${id.codeFromPage}/`, record.brand, record.product.code)) add('open', 'identity', 'product code on the page', record.product.code, id.codeFromPage);
    const kept = record.product.retailerProductId ? [String(record.product.retailerProductId)] : [];
    if (!id.productIds.length) add('open', 'identity', 'Product ID', kept.join(',') || null, null, 'no Product ID line found on the page');
    else {
      if (!kept.length) add('open', 'identity', 'Product ID', null, id.productIdLine, 'the record keeps no Product ID');
      kept.filter((k) => !id.productIds.includes(k)).forEach((k) => add('conflict', 'identity', 'Product ID', k, id.productIdLine, 'the record\'s Product ID is not among those the page shows'));
      if (id.productIds.length > 1) add('open', 'identity', 'Product ID', kept.join(',') || null, id.productIdLine, `the page shows ${id.productIds.length} Product IDs`);
      /* an ID named only in the record's notes */
      (record.notes || []).forEach((n) => {
        const m = /Product ID (\d+)/.exec(n);
        if (m && !id.productIds.includes(m[1])) add('conflict', 'identity', 'Product ID in the notes', m[1], id.productIdLine);
        else if (m && id.productIds.length > 1) add('open', 'identity', 'Product ID in the notes', m[1], id.productIdLine, 'the notes name one Product ID; the page shows several');
      });
    }
    /* construction */
    const sleeve = record.construction && record.construction.sleeve ? record.construction.sleeve : null;
    const said = id.construction || [];
    if (sleeve && !said.some((c) => c.sleeve === sleeve)) add('conflict', 'construction', 'sleeves', sleeve, said.map((c) => c.text).join(' | ') || null, 'the record names a construction the product page doesn\'t state');
    if (!sleeve && said.length) add('open', 'construction', 'sleeves', null, said.map((c) => `${c.sleeve}: "${c.text}"`).join(' | '), 'the page has construction words the record doesn\'t keep');
    if (!sleeve && !said.length) add('open', 'construction', 'sleeves', null, null, 'not stated on the product page: seam-to-seam and shoulder-seam measurements stay ineligible');
  }

  /* each chart, in the record's own unit and the other */
  [['garment', 'product'], ['body', 'body']].forEach(([kind, tab]) => {
    const rc = record.charts[kind];
    if (!rc) return;
    const own = firstChart(stateOf(x, 'size-guide', tab, record.units));
    const other = firstChart(stateOf(x, 'size-guide', tab, record.units === 'in' ? 'cm' : 'in'));
    if (!own) { add('missing', 'chart', `${kind} (${record.units})`, null, null, 'no single chart read in this state'); return; }
    const wantMeasures = kind === 'garment' ? 'finished-garment' : 'body';
    if (own.measures !== wantMeasures) add('conflict', 'chart', `${kind} measures`, wantMeasures, own.measures);
    const unitSeen = own.unit.verifiedAtCapture || own.unit.fromSnapshot;
    if (unitSeen !== record.units) add('conflict', 'unit', kind, record.units, unitSeen);
    if (!own.unit.fromSnapshot) add('open', 'unit', kind, record.units, own.unit.verifiedAtCapture, 'the DOM snapshot alone doesn\'t settle the unit; the capture verified it live');
    /* sizes */
    record.sizes.filter((s) => !own.sizes.includes(s)).forEach((s) => add('conflict', 'sizes', `${kind} ${s}`, s, null, 'missing from the source'));
    own.sizes.filter((s) => !record.sizes.includes(s)).forEach((s) => add('conflict', 'sizes', `${kind} ${s}`, null, s, 'in the source, not in the record'));
    if (JSON.stringify(own.sizes.filter((s) => record.sizes.includes(s))) !== JSON.stringify(record.sizes.filter((s) => own.sizes.includes(s)))) add('conflict', 'sizes', kind, record.sizes.join(','), own.sizes.join(','), 'a different order');
    /* headings and methods */
    const dims = rc.dimensions || {};
    const colFor = (dim) => own.columns.find((c) => c.dimension === dim);
    Object.entries(dims).forEach(([dim, spec]) => {
      const col = colFor(dim);
      if (!col) { add('conflict', 'heading', `${kind}.${dim}`, spec.label || dim, null, 'no source column for it'); return; }
      if (spec.label !== undefined && spec.label !== col.heading) {
        if (squash(spec.label) === squash(col.heading)) add('info', 'heading', `${kind}.${dim}`, spec.label, col.heading, 'the same words; only spacing differs as read');
        else add('conflict', 'heading', `${kind}.${dim}`, spec.label, col.heading);
      }
      if (spec.method !== col.method) {
        if (col.method === 'not-stated') add('conflict', 'method', `${kind}.${dim}`, spec.method, 'not-stated', `the product's own chart ("${col.heading}") doesn't state it; the record's method rests on ${spec.methodSource ? spec.methodSource.url : 'nothing'}. A future, reviewed correction would record not-stated.`);
        else add('conflict', 'method', `${kind}.${dim}`, spec.method, col.method, `the chart's words: "${col.methodWords}"`);
      } else if (spec.methodSource && spec.methodSource.url !== record.product.url && spec.methodSource.url !== rc.source) {
        add('open', 'method', `${kind}.${dim}`, spec.methodSource.url, col.methodWords, 'the method is stated by the product\'s chart, but the record cites a brand-wide guide as its source');
      }
      if (schema.isSeamMethod(dim, spec.method) && !(record.construction && record.construction.sleeve)) add('open', 'construction', `${kind}.${dim}`, spec.method, null, 'measured from a seam with no stated sleeve construction: stays ineligible');
    });
    own.columns.filter((c) => c.dimension && !dims[c.dimension]).forEach((c) => add('open', 'heading', `${kind}.${c.dimension}`, null, c.heading, 'in the source, not in the record'));
    own.columns.filter((c) => !c.dimension).forEach((c) => add('open', 'heading', kind, null, c.heading, 'a source column naming no compared measurement'));
    /* every stored cell */
    record.sizes.forEach((size) => {
      const stored = (rc.sizes || {})[size] || {};
      const srow = own.rows.find((r) => r.size === size);
      Object.entries(stored).forEach(([dim, cell]) => {
        const where = `${kind} ${size} ${dim}`;
        const scell = srow ? srow.cells.find((c) => c.dimension === dim) : null;
        if (!scell || scell.text === null) { add('conflict', 'cell', where, cell.text, null, 'no source cell'); return; }
        if (kind === 'body') {
          if (scell.min !== cell.min || scell.max !== cell.max) add('conflict', 'cell', where, `${cell.text} (${cell.min}–${cell.max})`, `${scell.text} (${scell.min}–${scell.max})`, scell.problem || null);
          else if (squash(scell.text).indexOf(squash(cell.text)) !== 0) add('info', 'cell-text', where, cell.text, scell.text, 'same range, written differently');
        } else if (scell.value !== cell.value) add('conflict', 'cell', where, `${cell.text} (${cell.value})`, `${scell.text} (${scell.value})`, scell.problem || null);
        else if (squash(scell.text) !== squash(cell.text)) add('info', 'cell-text', where, cell.text, scell.text, 'same value, written differently');
      });
    });
    /* the other unit: rounding, never stored */
    if (!other) { add('missing', 'evidence', `${kind} (${record.units === 'in' ? 'cm' : 'in'})`, null, null, 'no chart read in the other unit'); return; }
    if (kind !== 'garment' || record.units !== 'in') return;
    GARMENT_DIMS.filter((d) => dims[d]).forEach((dim) => {
      const seen = [];
      record.sizes.forEach((size) => {
        const ocell = (other.rows.find((r) => r.size === size) || { cells: [] }).cells.find((c) => c.dimension === dim);
        const stored = ((rc.sizes || {})[size] || {})[dim];
        if (!ocell || ocell.value === null || !stored) return;
        const inches = ocell.value / CM_PER_IN;
        if (Math.abs(inches - stored.value) > ROUNDING_IN + 1e-9) add('conflict', 'unit-conversion', `${size} ${dim}`, `${stored.text} in`, `${ocell.text} cm (≈ ${inches.toFixed(2)} in, worked out to compare only)`, 'differs by more than rounding to a quarter inch');
        seen.push({ size, inText: stored.text, inValue: stored.value, cmText: ocell.text, cmValue: ocell.value });
      });
      /* distinct cm values that share one inch value */
      seen.forEach((a, i) => seen.slice(i + 1).forEach((b) => {
        if (a.inValue === b.inValue && a.cmValue !== b.cmValue) add('info', 'rounding', `${a.size} and ${b.size} ${dim}`, `${a.inText} in and ${b.inText} in`, `${a.cmText} cm and ${b.cmText} cm`, 'two centimetre values round to one inch value');
      }));
    });
  });

  /* every source the record cites, and whether it was captured */
  const captured = new Set((log.drafts || []).map((d) => d.sourceUrl));
  schema.citedUrls(record).forEach((u) => {
    if (!captured.has(u)) add('missing', 'evidence', u, null, null, /faq|measure/i.test(u) ? 'a brand-wide method guide: not part of this product capture; it can never make a method stated for this product' : 'no captured evidence for this cited source');
  });
  if (record.capture && record.capture.how === 'supplied-transcription') add('open', 'provenance', 'capture', record.capture.by, 'automated capture', 'the record\'s values were supplied as a transcription; this capture is the first reading of the page by Fynd\'s own tool');
  return out;
}

/* A blank independent review, in the shape schema.reviewProblems reads. */
function reviewForm(record, captureLog) {
  const methods = {};
  Object.entries(record.charts).forEach(([kind, chart]) => {
    methods[kind] = {};
    Object.keys(chart.dimensions || {}).forEach((dim) => { methods[kind][dim] = { heading: '', basis: '', quote: '', artifact: '' }; });
  });
  return {
    note: `BLANK. To be completed by a named person who did not capture this evidence (capture operator: ${captureLog && captureLog.operator ? captureLog.operator : 'unknown'}) and did not supply the record's values. Not an approval until a person adds it, by hand, in a reviewed change. basis is "stated" (the product's own page says how, quoted) or "not-stated"; "inferred" is refused.`,
    recordId: record.id,
    contentHash: schema.contentHash(record),
    approvedBy: '',
    approvedAt: '',
    evidence: [],
    review: {
      identity: { productCode: record.product.code, productId: '', title: '', artifact: '' },
      sizes: [],
      cells: { inches: null, centimetres: null },
      methods,
      construction: { sleeve: null, basis: '', quote: '', artifact: '' },
      conflicts: []
    }
  };
}

function report(record, findings, captureLog, drafts) {
  const by = (sev) => findings.filter((f) => f.severity === sev);
  const line = (f) => `- **${f.kind}** — ${f.where}: record ${f.record === null ? '—' : `\`${f.record}\``}; source ${f.source === null ? '—' : `\`${f.source}\``}${f.note ? ` — ${f.note}` : ''}`;
  const cells = Object.values(record.charts).reduce((n, c) => n + Object.values(c.sizes || {}).reduce((k, r) => k + Object.keys(r).length, 0), 0);
  const cellConflicts = findings.filter((f) => f.kind === 'cell').length;
  const lines = [
    `# Evidence review — ${record.id}`,
    '',
    `Automated capture by ${captureLog.tool || 'scripts/capture-evidence.js'} ${captureLog.toolVersion || ''}, operated by ${captureLog.operator || 'unknown'}, browser ${captureLog.browser || ''} ${captureLog.browserVersion || ''}, started ${captureLog.startedAt || 'unknown'}.`,
    `Final URL: ${captureLog.finalUrl || 'unknown'}.`,
    '',
    '**This report is not an approval.** The record is unchanged and stays unverified. A named person, independent of the capture, reviews the archived files themselves before anything is approved.',
    '',
    `Record content hash (schema.contentHash): \`${schema.contentHash(record)}\``,
    `Stored cells compared: ${cells}; cell differences: ${cellConflicts}.`,
    `Draft manifest entries: ${drafts.length}.`,
    ''
  ];
  [['conflict', 'Conflicts'], ['missing', 'Missing evidence'], ['open', 'Open questions'], ['info', 'Notes']].forEach(([sev, title]) => {
    const list = by(sev);
    lines.push(`## ${title} (${list.length})`, ...(list.length ? list.map(line) : ['- none']), '');
  });
  return `${lines.join('\n')}\n`;
}

/* Everything, as files outside the repository. */
function writeOutputs(outDir, record, extraction, captureLog) {
  if (insideRepo(outDir)) throw new Error(`refused: ${outDir} is inside the repository`);
  const findings = compare(extraction, record, captureLog);
  const drafts = (captureLog.drafts || []).map((d) => Object.assign({}, d, { problems: schema.manifestEntryProblems(d) }));
  const unresolved = findings.filter((f) => f.severity !== 'info');
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'review-report.md'), report(record, findings, captureLog, drafts));
  fs.writeFileSync(path.join(outDir, 'draft-manifest.json'), `${JSON.stringify({ note: 'DRAFT. Not part of api/_sizing/evidence/manifest.json; a person adds entries by hand, with their files, in a reviewed change.', artifacts: drafts }, null, 2)}\n`);
  fs.writeFileSync(path.join(outDir, 'review-form.json'), `${JSON.stringify(reviewForm(record, captureLog), null, 2)}\n`);
  fs.writeFileSync(path.join(outDir, 'unresolved.json'), `${JSON.stringify({ recordId: record.id, verified: false, unresolved }, null, 2)}\n`);
  return { findings, drafts, unresolved };
}

function args(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) if (argv[i].startsWith('--')) { out[argv[i].slice(2)] = argv[i + 1]; i += 1; }
  return out;
}

function main() {
  const a = args(process.argv.slice(2));
  if (!a.record || !a.extraction || !a.capture) { console.error('Usage: node scripts/compare-evidence.js --record <id> --extraction <extraction.json> --capture <capture folder> [--out <folder>]'); process.exit(2); }
  const sizing = require('../api/_sizing/records');
  const record = sizing.byId(a.record);
  if (!record) { console.error(`No record ${a.record}.`); process.exit(2); }
  const extraction = JSON.parse(fs.readFileSync(a.extraction, 'utf8'));
  const captureLog = JSON.parse(fs.readFileSync(path.join(a.capture, 'capture-log.json'), 'utf8'));
  const outDir = a.out || a.capture;
  const r = writeOutputs(outDir, record, extraction, captureLog);
  console.log(`Wrote review-report.md, draft-manifest.json, review-form.json and unresolved.json to ${outDir}: ${r.unresolved.length} unresolved.`);
}

if (require.main === module) {
  try { main(); } catch (err) { console.error(err && err.message ? err.message : err); process.exit(1); }
}

module.exports = { compare, reviewForm, report, writeOutputs, insideRepo };
