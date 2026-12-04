#!/usr/bin/env node
/* =========================================================
   Fynd — read what a capture shows, deterministically

     node scripts/extract-evidence.js --capture <capture folder> [--out <folder outside the repo>]
                                      [--ai-proposal <state>=<file.json> ...]

   Reads the folder scripts/capture-evidence.js wrote (its capture-log.json
   and the files it lists) and reports, per captured state:
     product identity   title, heading, product code in the address, every
                        displayed Product ID, any sleeve-construction words
     each chart         what it measures (finished garment / body / not
                        stated), its size labels, each heading exactly as
                        read, the measurement it names and the method its
                        own words state, every cell's text and the value
                        Fynd's own parser reads from it, the unit and the
                        evidence for it, and what is ambiguous or unread
     sources            each file it read, by name and sha256

   How it reads, so nothing a retailer wrote can run:
     * every file is re-hashed first; a file whose bytes don't match its
       recorded sha256 (or whose name doesn't carry it) is refused
     * a DOM snapshot (dom-snapshot-html) is loaded into a Chromium page
       with JavaScript disabled, every request refused and no network of
       its own; extension/collect.js and extension/extract.js read it —
       the same code the extension uses — evaluated from outside the page
     * every value comes from its own cell through assets/chart-reading.js
       parseCell; a body range "a - b" is two parseCell values, and a cell
       that repeats its range for screen readers ("30 ¾ - 3330 ¾ to 33") is
       accepted only when both renderings are the same numbers
     * a method is stated only when the chart's own words state it
       (extension/extract.js planColumns → methodSaid); anything else is
       "not-stated". A brand-wide measuring guide is not read here.
     * AI is optional and never run by this script (no model requests are
       made). A proposal supplied with --ai-proposal is checked by
       api/_sizing/chart-ai.js validate(), which recovers every value from
       the original cells; it may suggest structure or point at words,
       never supply a value, unit, conversion, product ID or decision.

   Writes extraction.json and extraction.md outside the repository. It
   never marks anything verified.
   ========================================================= */

'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const X = require('../extension/extract.js');
const Reading = require('../assets/chart-reading.js');
const chartAi = require('../api/_sizing/chart-ai');
const { ADAPTERS } = require('./evidence-adapters');

const REPO = path.resolve(__dirname, '..');
const NO_NETWORK_PROXY = 'http://127.0.0.1:9';
const COLLECT_SRC = fs.readFileSync(path.join(REPO, 'extension', 'collect.js'), 'utf8');
const COLLECT_EXPR = `(() => {\n${COLLECT_SRC}\nreturn fyndCollect();\n})()`;
const MAX_TEXT = 200000;

const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
function insideRepo(dir) {
  const rel = path.relative(REPO, path.resolve(dir));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/* A captured file, only if its bytes are what was recorded. */
function verifiedBytes(dir, file, expected) {
  if (path.basename(file) !== file) throw new Error(`${file}: not a plain file name`);
  const full = path.join(dir, file);
  if (!fs.existsSync(full)) throw new Error(`${file}: missing`);
  const bytes = fs.readFileSync(full);
  const sha = sha256(bytes);
  if (sha !== expected) throw new Error(`${file}: its sha256 is ${sha}, not the recorded ${expected}`);
  if (!file.includes(`.${sha.slice(0, 12)}.`)) throw new Error(`${file}: its name doesn't carry its sha256's first 12 digits`);
  return bytes;
}

/* ---------- cells ---------- */

const NUM = '(?:\\d{1,3}\\s+\\d\\/\\d{1,2}|\\d{1,3}(?:[.,]\\d{1,2})?(?:\\s*[¼½¾⅛⅜⅝⅞])?)';
const FIRST = new RegExp(`^(${NUM})\\s*[-–]\\s*(.+)$`);
const SECOND = new RegExp(`^\\s*(${NUM})\\s*(?:-|–|to)\\s*(${NUM})$`);
const value = (t) => Reading.parseCell(t).value;
/* A body range from one cell: { min, max, problem, note }. A cell may repeat
   its range in a second rendering written straight after it (screen-reader
   text: "30 ¾ - 3330 ¾ to 33"); that is accepted only where some split of
   the text gives two renderings of the same two numbers. */
function parseRange(text) {
  const t = Reading.clean(text, 80);
  const m = FIRST.exec(t);
  const none = (problem, note) => ({ min: null, max: null, problem, note: note || null });
  if (!m) return none('not-a-range');
  const a = value(m[1]);
  const rest = m[2].trim();
  if (a === null) return none('not-a-range');
  /* the plain case: "a - b" */
  const plain = value(rest);
  if (plain !== null) return a < plain ? { min: a, max: plain, problem: null, note: null } : none('not-a-range');
  /* a second rendering straight after b: every split, and exactly one that agrees */
  const agree = [];
  for (let k = 1; k < rest.length; k += 1) {
    const b = value(rest.slice(0, k));
    const s = SECOND.exec(rest.slice(k));
    if (b === null || !s) continue;
    if (value(s[1]) === a && value(s[2]) === b && a < b) agree.push(b);
  }
  const distinct = [...new Set(agree)];
  if (distinct.length === 1) return { min: a, max: distinct[0], problem: null, note: 'the cell repeats its range in a second rendering (screen-reader text); both are the same numbers' };
  return none(distinct.length ? 'ambiguous-renderings' : 'not-a-range', distinct.length ? `more than one reading of "${t}"` : null);
}

/* ---------- identity ---------- */

const CONSTRUCTION_WORDS = [
  ['set-in', /\bset[-\s]in sleeves?\b/i],
  ['raglan', /\braglan\b/i],
  ['drop-shoulder', /\bdrop(?:ped)?[-\s]shoulders?\b/i]
];
function constructionStatements(text) {
  const out = [];
  String(text || '').split(/(?<=[.!?])\s+|\n+/).forEach((sentence) => {
    const s = sentence.replace(/\s+/g, ' ').trim();
    if (!s || s.length > 300) return;
    CONSTRUCTION_WORDS.forEach(([sleeve, re]) => { if (re.test(s) && !out.some((o) => o.text === s && o.sleeve === sleeve)) out.push({ sleeve, text: s }); });
  });
  return out.slice(0, 10);
}

function identityOf(snapshot, meta, adapter) {
  const raw = snapshot.raw || {};
  const product = X.detectProduct(raw);
  const text = String(snapshot.text || '');
  const m = adapter && adapter.productIdPattern ? new RegExp(adapter.productIdPattern).exec(text) : null;
  return {
    title: raw.title || null,
    name: product.name,
    codeFromPage: product.code,
    finalUrl: meta.finalUrl || null,
    productIdLine: m ? m[0].replace(/\s+/g, ' ').trim() : null,
    productIds: m ? m[1].split(',').map((x) => x.trim()).filter(Boolean) : [],
    construction: constructionStatements(text),
    constructionNote: 'Words found on the product page only; a person confirms what they say. Nothing here is inferred.'
  };
}

/* ---------- charts ---------- */

function chartOf(snapshot, meta) {
  const raw = snapshot.raw || { tables: [] };
  const found = X.charts(raw);
  const out = { state: meta.state, tab: meta.tab, unitAskedFor: meta.unit, charts: [], ambiguities: [], unread: [] };
  found.unread.forEach((u) => {
    const t = raw.tables[u.rawIndex];
    const input = chartAi.readTableInput({ table: { grid: t.grid || t.rows, caption: t.caption || '', before: t.before || '' } });
    out.unread.push({ rawIndex: u.rawIndex, columns: u.columns, sizes: u.sizes, aiInput: input.table, note: 'Not labelled by Fynd\'s reader. An AI-assisted reading may be proposed and checked (chart-ai validate); none is run here.' });
  });
  if (found.list.length !== 1) out.ambiguities.push(`${found.list.length} size charts read in this state; expected one`);
  found.list.forEach((chart) => {
    const rawTable = raw.tables[chart.rawIndex] || {};
    const header = (rawTable.rows || [])[0] || [];
    const plan = X.planColumns(chart);
    const isBody = chart.measures === 'body';
    const columns = plan.map((c) => {
      const bodyDim = isBody && Reading.dimOf(c.header) === 'chestWidth' ? 'chest' : null;
      const dim = isBody ? bodyDim : c.dim;
      const method = isBody ? (bodyDim ? 'body-circumference' : 'not-stated') : (c.method || 'not-stated');
      return {
        index: c.index,
        heading: c.header,
        dimension: dim,
        method,
        basis: method === 'not-stated' ? 'not-stated' : 'stated',
        methodWords: method === 'not-stated' ? null : (isBody ? `the tab says: ${Reading.clean(rawTable.before || '', 200)}` : (c.said ? `${c.header} (${c.said})` : c.header))
      };
    });
    const rows = chart.rows.map((row) => ({
      size: Reading.clean(row.size, 20),
      cells: columns.map((col) => {
        const text = row.values[col.index] === undefined ? null : String(row.values[col.index]);
        if (text === null) return { heading: col.heading, dimension: col.dimension, text: null, problem: 'missing' };
        if (isBody) {
          const r = parseRange(text);
          return { heading: col.heading, dimension: col.dimension, text, min: r.min, max: r.max, problem: r.problem, note: r.note };
        }
        const p = Reading.parseCell(text);
        return { heading: col.heading, dimension: col.dimension, text, value: p.value, problem: p.problem };
      })
    }));
    /* cells past the headings: a column the chart doesn't name */
    const width = header.length;
    (rawTable.rows || []).slice(1).forEach((r) => { if (r.length > width) out.ambiguities.push(`${Reading.clean(r[0], 20)}: ${r.length - width} cell(s) under no heading (${r.slice(width).map((x) => JSON.stringify(Reading.clean(x, 40))).join(', ')})`); });
    columns.filter((c) => !c.dimension).forEach((c) => out.ambiguities.push(`heading "${c.heading}" names no measurement Fynd compares`));
    columns.filter((c) => c.dimension && c.basis === 'not-stated').forEach((c) => out.ambiguities.push(`"${c.heading}": how it is measured isn't stated by this chart (not-stated)`));
    rows.forEach((r) => r.cells.forEach((c) => { if (c.problem) out.ambiguities.push(`${r.size} "${c.heading}": ${c.problem} (${JSON.stringify(c.text)})`); }));
    const snapUnit = chart.unit === 'in' || chart.unit === 'cm' ? chart.unit : null;
    out.charts.push({
      measures: chart.measures,
      headings: header.slice(),
      sizes: rows.map((r) => r.size),
      unit: {
        fromSnapshot: snapUnit,
        fromSnapshotEvidence: chart.unitFrom === 'selected-control' ? 'the Size Guide\'s own CM / IN switch, as serialised' : (snapUnit ? 'the chart\'s words' : null),
        verifiedAtCapture: meta.verified ? meta.unit : null,
        verifiedAtCaptureEvidence: meta.verified ? 'the live switch checked on and the other off when the state was captured (capture-log.json)' : null
      },
      columns,
      rows
    });
    if (snapUnit && meta.unit && snapUnit !== meta.unit) out.ambiguities.push(`the snapshot's unit (${snapUnit}) is not the unit captured (${meta.unit})`);
  });
  return out;
}

/* An AI proposal for one state's table, checked by chart-ai: structure and words only. */
function checkProposal(snapshot, proposal) {
  const raw = snapshot.raw || { tables: [] };
  const t = raw.tables[0];
  if (!t) return { ok: false, reason: 'no table' };
  const input = chartAi.readTableInput({ table: { grid: t.grid || t.rows, caption: t.caption || '', before: t.before || '' } });
  if (!input.table) return { ok: false, reason: 'unreadable table' };
  const v = chartAi.validate(proposal, input.table);
  if (!v.ok) return { ok: false, reason: v.reason, errors: v.errors };
  return { ok: true, status: v.result.status, verified: false, unresolved: v.result.unresolved, rejected: v.result.rejected, note: 'Every value in it was recovered from the original cells by Fynd\'s parser; the proposal supplies none.' };
}

/* One captured state, from its DOM snapshot reading. Pure: no files, no browser. */
function extractState(snapshot, meta, adapter) {
  const base = { state: meta.state, page: meta.page, tab: meta.tab, unit: meta.unit, sources: meta.sources || [] };
  if (meta.page === 'product-page') return Object.assign(base, { identity: identityOf(snapshot, meta, adapter) });
  return Object.assign(base, chartOf(snapshot, meta));
}

/* ---------- reading snapshots in a script-disabled browser ---------- */

async function openReader(chromium) {
  const browser = await chromium.launch({ proxy: { server: NO_NETWORK_PROXY, bypass: '' } });
  const context = await browser.newContext({ javaScriptEnabled: false, serviceWorkers: 'block', acceptDownloads: false });
  const refused = [];
  await context.route('**/*', (route) => { refused.push(route.request().url().slice(0, 200)); return route.abort('blockedbyclient'); });
  return {
    refused,
    async read(html, whole) {
      const page = await context.newPage();
      try {
        const doc = whole ? html : `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body>${html}</body></html>`;
        await page.setContent(doc, { waitUntil: 'domcontentloaded' });
        const raw = await page.evaluate(COLLECT_EXPR);
        const text = await page.evaluate(() => (document.body ? document.body.innerText : ''));
        const ran = await page.evaluate(() => Boolean(window.__fyndRetailerScriptRan));
        return { raw, text: String(text).slice(0, MAX_TEXT), scriptsRan: ran };
      } finally {
        await page.close();
      }
    },
    close: () => browser.close()
  };
}

/* The whole folder. */
async function extract(options) {
  const o = options || {};
  const dir = o.captureDir;
  const log = JSON.parse(fs.readFileSync(path.join(dir, 'capture-log.json'), 'utf8'));
  const adapter = ADAPTERS[log.adapter] || null;
  const drafts = Array.isArray(log.drafts) ? log.drafts : [];
  const out = { recordId: log.recordId, adapter: log.adapter, operator: log.operator, captureMethod: 'automated-browser', finalUrl: log.finalUrl || null, verified: false, states: [], problems: [], refusedRequests: [] };
  /* every file the capture lists, re-hashed */
  const bytesOf = {};
  drafts.forEach((d) => {
    const file = path.basename(d.path);
    try { bytesOf[file] = verifiedBytes(dir, file, d.sha256); } catch (err) { out.problems.push(err.message); }
  });
  let chromium = o.chromium;
  if (!chromium) ({ chromium } = require('playwright'));
  const reader = await openReader(chromium);
  try {
    for (const st of log.states || []) {
      if (!st.ok) { out.states.push({ state: st.state, page: st.page, tab: st.tab, unit: st.unit, captured: false, problems: st.problems }); continue; }
      const domDraft = drafts.find((d) => d.type === 'dom-snapshot-html' && d.page === st.page && d.tab === st.tab && d.unit === st.unit);
      const file = domDraft ? path.basename(domDraft.path) : null;
      if (!file || !bytesOf[file]) { out.states.push({ state: st.state, captured: true, problems: ['its DOM snapshot is missing or failed its hash'] }); continue; }
      // eslint-disable-next-line no-await-in-loop
      const snapshot = await reader.read(bytesOf[file].toString('utf8'), st.page === 'product-page');
      const sources = drafts.filter((d) => d.page === st.page && d.tab === st.tab && d.unit === st.unit).map((d) => ({ file: path.basename(d.path), type: d.type, sha256: d.sha256, id: d.id }));
      const meta = { state: st.state, page: st.page, tab: st.tab, unit: st.unit, finalUrl: st.finalUrl || log.finalUrl, verified: st.ok, sources };
      const one = extractState(snapshot, meta, adapter);
      one.captured = true;
      one.scriptsRanWhileReading = snapshot.scriptsRan;
      if (o.aiProposals && o.aiProposals[st.state]) one.aiProposal = checkProposal(snapshot, o.aiProposals[st.state]);
      out.states.push(one);
    }
  } finally {
    out.refusedRequests = reader.refused.slice(0, 50);
    await reader.close();
  }
  return out;
}

/* ---------- report ---------- */

function markdown(x) {
  const lines = [`# Extraction — ${x.recordId}`, '', `Read from an automated capture (operator: ${x.operator}). Not verified; not an approval.`, ''];
  if (x.problems.length) lines.push('## Problems', ...x.problems.map((p) => `- ${p}`), '');
  x.states.forEach((s) => {
    lines.push(`## ${s.state}`);
    if (s.captured === false) { lines.push(`Not captured: ${(s.problems || []).join('; ')}`, ''); return; }
    if (s.identity) {
      const i = s.identity;
      lines.push(`- Title: ${i.title}`, `- Heading: ${i.name || '—'}`, `- Final URL: ${i.finalUrl}`, `- Product ID line: ${i.productIdLine || 'not found'}`, `- Construction words: ${i.construction.length ? i.construction.map((c) => `${c.sleeve} — "${c.text}"`).join('; ') : 'none found'}`);
    }
    (s.charts || []).forEach((c) => {
      lines.push(`- Measures: ${c.measures}; unit: snapshot ${c.unit.fromSnapshot || 'unresolved'}, at capture ${c.unit.verifiedAtCapture || '—'}`);
      lines.push('', `| Size | ${c.columns.map((col) => `${col.heading} (${col.method})`).join(' | ')} |`, `|---|${c.columns.map(() => '---').join('|')}|`);
      c.rows.forEach((r) => lines.push(`| ${r.size} | ${r.cells.map((cell) => `${cell.text === null ? '—' : cell.text}${cell.problem ? ` ⚠ ${cell.problem}` : ''}`).join(' | ')} |`));
    });
    if ((s.ambiguities || []).length) lines.push('', 'Ambiguities:', ...s.ambiguities.map((a) => `- ${a}`));
    lines.push('');
  });
  return `${lines.join('\n')}\n`;
}

function args(argv) {
  const out = { proposals: [] };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--ai-proposal') { out.proposals.push(argv[i + 1]); i += 1; } else if (argv[i].startsWith('--')) { out[argv[i].slice(2)] = argv[i + 1]; i += 1; }
  }
  return out;
}

async function main() {
  const a = args(process.argv.slice(2));
  if (!a.capture) { console.error('Usage: node scripts/extract-evidence.js --capture <capture folder> [--out <folder>] [--ai-proposal <state>=<file.json>]'); process.exit(2); }
  const outDir = a.out || a.capture;
  if (insideRepo(outDir)) { console.error(`Refused: ${outDir} is inside the repository.`); process.exit(2); }
  const aiProposals = {};
  a.proposals.forEach((p) => { const [state, file] = p.split('='); aiProposals[state] = JSON.parse(fs.readFileSync(file, 'utf8')); });
  const x = await extract({ captureDir: a.capture, aiProposals });
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'extraction.json'), `${JSON.stringify(x, null, 2)}\n`);
  fs.writeFileSync(path.join(outDir, 'extraction.md'), markdown(x));
  console.log(`Wrote extraction.json and extraction.md to ${outDir}${x.problems.length ? ` — ${x.problems.length} problem(s)` : ''}.`);
  process.exit(x.problems.length ? 1 : 0);
}

if (require.main === module) main().catch((err) => { console.error(err && err.stack ? err.stack : err); process.exit(1); });

module.exports = { extract, extractState, parseRange, constructionStatements, verifiedBytes, checkProposal, markdown, insideRepo, openReader, COLLECT_EXPR };
