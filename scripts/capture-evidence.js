#!/usr/bin/env node
/* =========================================================
   Fynd — capture a product's sizing evidence, locally, with a browser

     node scripts/capture-evidence.js --record <record id> --operator "<your name>"
                                      [--out <folder outside the repo>] [--adapter uniqlo-us] [--headed]

   Run by a person on their own machine; never in CI, never on Vercel.
   It drives a fresh Chromium through one retailer adapter
   (scripts/evidence-adapters.js) to each product-specific state — for
   UNIQLO US: the product page, and the Size Guide's Product Size and
   Body Size tabs, each in inches and in centimetres — proves each state
   is the one asked for, and saves it, outside the repository, as:

     <state>.<first 12 hex of sha256>.mhtml   the page as Chromium archives it
                                              (Page.captureSnapshot)
     <state>.<sha12>.png                      a full-page screenshot
     <state>.<sha12>.html                     the DOM serialised after it
                                              rendered (type dom-snapshot-html):
                                              the whole document for the product
                                              page, the Size Guide drawer for a
                                              chart state. Form controls' live
                                              checked state is written into the
                                              copy (the page itself is not
                                              changed). Never the raw HTTP response.

   and prints draft manifest entries (api/_sizing/evidence/manifest.json
   shape) with capturedBy = the operator, captureMethod automated-browser
   and the tool, browser and moment. It writes nothing in the repository:
   a person reviews the files and adds them, by hand, in a reviewed change.

   What it may fetch — the one permission system (api/_sizing/page-access.js):
     * every request the browser makes, the page, each redirect and every
       subresource, is intercepted before it leaves: its domain must be
       permitted by DOMAINS (reviewed terms) and its robots.txt must allow
       it, for Fynd's product token. Anything else is refused.
     * requests are made by Node through api/_sizing/chart.js's guarded
       transport (public addresses only), with Fynd's own User-Agent
       (chart.js UA, "FyndSizing/1.0"); the browser carries the same one.
     * the browser has no network of its own: it is pointed at a proxy
       that doesn't exist, so a request that escaped interception fails.
     * redirects are never handed to the browser. Playwright does not
       intercept the request a fulfilled redirect leads to (checked: it
       goes straight to the network), so a redirect is followed only for
       the main page, by this tool, after redirectProblem() and check()
       allow it; a subresource redirect is refused.
     * GET only. No sign-in, no saved profile, no CAPTCHA or bot-defence
       workaround, no stealth, no proxy rotation: 401, 403, 429 or a
       refusal stops the capture and says so.
   As deployed, DOMAINS is empty: every retailer is refused, before the
   browser starts.

   Each chart state is accepted only when, on the live page: the drawer is
   open, the tab asked for is the selected one and says what that tab says,
   the unit asked for is the one switched on (and the other off), and the
   Size Guide's table lists exactly the record's sizes, in order (read with
   extension/collect.js, evaluated without changing the page). A state
   that fails is not saved, and the run fails.

   An automated capture is evidence collection, never approval: capturedBy
   is the person who ran it, and schema.approvalProblems refuses an
   approval by that person or by the tool.
   ========================================================= */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const charts = require('../api/_sizing/chart');
const pageAccess = require('../api/_sizing/page-access');
const schema = require('../api/_sizing/schema');
const { adapterFor, ADAPTERS } = require('./evidence-adapters');

const TOOL = 'scripts/capture-evidence.js (automated capture)';
const TOOL_VERSION = '1.0.0';
const REPO = path.resolve(__dirname, '..');
/* nothing listens here: the browser's own requests can only fail */
const NO_NETWORK_PROXY = 'http://127.0.0.1:9';
const REQUEST_TIMEOUT_MS = 15000;
const MAX_RESOURCE_BYTES = 8 * 1024 * 1024;
const STATE_WAIT_MS = 8000;
const COLLECT_SRC = fs.readFileSync(path.join(REPO, 'extension', 'collect.js'), 'utf8');
/* collect.js, run as an expression: it declares nothing on the page and changes nothing */
const COLLECT_EXPR = `(() => {\n${COLLECT_SRC}\nreturn fyndCollect();\n})()`;
const DROP_HEADERS = new Set(['content-encoding', 'content-length', 'transfer-encoding', 'connection', 'keep-alive']);

const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const today = () => new Date().toISOString().slice(0, 10);

/* inside the repository (the folder itself included)? */
function insideRepo(dir) {
  const rel = path.relative(REPO, path.resolve(dir));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/* Saves bytes once, as <state>.<sha12>.<ext>, and proves the file on disk
   is those bytes. A file already there with the same name keeps its bytes:
   identical, it is reused; different, the capture stops. */
function saveArtifact(outDir, state, ext, bytes) {
  const sha = sha256(bytes);
  const file = `${state}.${sha.slice(0, 12)}.${ext}`;
  const full = path.join(outDir, file);
  if (fs.existsSync(full)) {
    if (sha256(fs.readFileSync(full)) !== sha) throw new Error(`${file} already exists with different bytes: not overwritten`);
    return { file, full, sha256: sha, size: bytes.length, reused: true };
  }
  fs.writeFileSync(full, bytes, { flag: 'wx' });
  const back = fs.readFileSync(full);
  if (sha256(back) !== sha || back.length !== bytes.length) throw new Error(`${file}: the bytes on disk are not the bytes captured`);
  return { file, full, sha256: sha, size: bytes.length, reused: false };
}

/* the URL a record cites for each state: the product page for identity, each chart's own source */
function sourceUrlOf(record, st) {
  if (st.page === 'product-page') return record.product.url;
  const chart = record.charts && record.charts[st.tab === 'body' ? 'body' : 'garment'];
  return (chart && chart.source) || record.product.url;
}

/* Where the page sits: the brand's own https host, this product's code, this record's market. */
function identityProblems(record, url) {
  const p = [];
  let u;
  try { u = new URL(url); } catch (err) { return ['not an address']; }
  if (!schema.officialUrl(record.brand, url)) p.push(`${u.host} is not ${record.brand}'s own https site`);
  if (!schema.codeIn(u.pathname, record.brand, record.product.code)) p.push(`the address doesn't name product ${record.product.code}`);
  const market = schema.marketOf(u.pathname);
  if (market !== record.region) p.push(`the address is for market ${market || 'unknown'}, not ${record.region}`);
  return p;
}

/* The gate every browser request passes through. Logs each decision. */
function makeGate({ transport, noCache, log }) {
  const headers = { 'User-Agent': charts.UA };
  return {
    async check(url) {
      const access = await pageAccess.check(url, transport, headers, null, { noCache: Boolean(noCache) });
      return access;
    },
    log
  };
}

/* Fetches one intercepted request by Node, after the gate. */
async function handleRoute(route, ctx) {
  const req = route.request();
  const url = req.url();
  const entry = { url: url.slice(0, 500), method: req.method(), type: req.resourceType(), decision: null, reason: null };
  ctx.log.push(entry);
  /* 'aborted' for a redirect the tool follows itself: Chromium then shows no error page that could interrupt the next navigation */
  const refuse = async (reason, code) => {
    entry.decision = 'refused';
    entry.reason = reason;
    try { await route.abort(code || 'blockedbyclient'); } catch (err) { /* already handled */ }
  };
  let u;
  try { u = new URL(url); } catch (err) { return refuse('not-an-address'); }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return refuse('scheme');
  if (req.method() !== 'GET') return refuse('not-get');
  const access = await ctx.gate.check(url);
  if (!access.allowed) return refuse(access.why ? `${access.reason}:${access.why}` : access.reason);
  const isMain = req.isNavigationRequest() && req.frame() === ctx.page.mainFrame();
  const sent = {};
  Object.entries(req.headers()).forEach(([k, v]) => { sent[k.toLowerCase()] = v; });
  sent['user-agent'] = charts.UA;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  let response;
  try {
    response = await ctx.transport(url, { redirect: 'manual', signal: controller.signal, headers: sent });
  } catch (err) {
    clearTimeout(timer);
    return refuse(err && (err.code === 'EBLOCKED' || err.message === 'blocked-address') ? 'blocked-address' : 'unreachable');
  }
  entry.status = response.status;
  if (response.status >= 300 && response.status < 400) {
    clearTimeout(timer);
    const location = response.headers.get('location');
    if (response.discard) response.discard();
    let next = null;
    try { next = location ? new URL(location, url).href : null; } catch (err) { next = null; }
    const problem = next ? pageAccess.redirectProblem(url, next) : 'bad-redirect';
    entry.redirectTo = next ? next.slice(0, 500) : null;
    if (!isMain) return refuse(problem || 'subresource-redirect-not-followed');
    if (problem) { ctx.redirectRefused = { from: url, to: next, problem }; return refuse(problem); }
    /* still this product, in this market, on the brand's own site — or not followed at all */
    const elsewhere = identityProblems(ctx.record, next);
    if (elsewhere.length) { ctx.redirectRefused = { from: url, to: next, problem: `redirect-not-this-product: ${elsewhere.join('; ')}` }; return refuse('redirect-not-this-product'); }
    /* the main page's redirect: followed by this tool, as a new navigation, once its target passes the gate */
    ctx.pendingRedirect = next;
    return refuse('redirect-followed-by-tool', 'aborted');
  }
  let body;
  try { body = response.bytes ? await response.bytes(MAX_RESOURCE_BYTES) : Buffer.from((await response.text()) || '', 'utf8'); } catch (err) { clearTimeout(timer); return refuse('unreadable'); }
  clearTimeout(timer);
  if (body === null) return refuse('too-large');
  const all = response.headers.all ? response.headers.all() : { 'content-type': response.headers.get('content-type') || 'application/octet-stream' };
  const out = {};
  Object.entries(all).forEach(([k, v]) => {
    if (DROP_HEADERS.has(k.toLowerCase()) || v === undefined || v === null) return;
    out[k] = Array.isArray(v) ? v.join(k.toLowerCase() === 'set-cookie' ? '\n' : ', ') : String(v);
  });
  entry.decision = 'fetched';
  entry.bytes = body.length;
  await route.fulfill({ status: response.status, headers: out, body });
  return undefined;
}

/* Navigates to url; a redirect is followed only by this tool, after the gate. */
async function navigate(ctx, url) {
  let target = url;
  const chain = [url];
  for (let hop = 0; hop <= charts.MAX_REDIRECTS; hop += 1) {
    ctx.pendingRedirect = null;
    ctx.redirectRefused = null;
    let response = null;
    let error = null;
    try { response = await ctx.page.goto(target, { waitUntil: 'load', timeout: ctx.timeoutMs }); } catch (err) { error = err; }
    if (ctx.pendingRedirect) { target = ctx.pendingRedirect; chain.push(target); continue; }
    if (ctx.redirectRefused) return { failed: `redirect refused (${ctx.redirectRefused.problem}): ${ctx.redirectRefused.to}`, chain };
    if (!response) {
      const last = [...ctx.log].reverse().find((e) => e.url === target.slice(0, 500));
      return { failed: last && last.reason ? `not fetched: ${last.reason}` : `navigation failed${error ? `: ${String(error.message).split('\n')[0]}` : ''}`, chain };
    }
    const status = response.status();
    if (status === 401 || status === 403 || status === 429) return { failed: `refused by the site (HTTP ${status}); not worked around`, chain };
    if (status < 200 || status >= 300) return { failed: `HTTP ${status}`, chain };
    return { finalUrl: ctx.page.url(), chain };
  }
  return { failed: 'too many redirects', chain };
}

/* ---------- in the page: read-only checks ---------- */

/* What the live page shows for this state (nothing is changed). */
async function readState(page, adapter, st) {
  const out = await page.evaluate(({ a, s }) => {
    const out = { drawer: false, tab: null, tabSays: false, units: {}, tables: [] };
    const drawer = document.querySelector(a.drawer);
    if (drawer) {
      const box = drawer.getBoundingClientRect();
      out.drawer = box.width > 0 && box.height > 0;
      const selected = Array.from(drawer.querySelectorAll(a.tabButton)).filter((b) => b.classList.contains(a.tabSelectedClass));
      out.tab = selected.length === 1 ? selected[0].textContent.replace(/\s+/g, ' ').trim() : (selected.length ? 'several' : null);
      out.tabSays = s.tab ? drawer.textContent.replace(/\s+/g, ' ').includes(a.tabSays[s.tab]) : false;
      Object.entries(a.unitRadio).forEach(([unit, sel]) => {
        const r = drawer.querySelector(sel);
        out.units[unit] = r ? { checked: Boolean(r.checked), aria: r.getAttribute('aria-checked') } : null;
      });
    }
    return out;
  }, { a: adapter, s: st });
  /* collect.js as an expression through the debugger protocol: the page's own script policy doesn't apply, and nothing is added to it */
  const raw = await page.evaluate(COLLECT_EXPR);
  out.tables = raw.tables.map((t) => ({ sizes: t.rows.slice(1).map((r) => r[0]), header: t.rows[0], unit: t.unitSwitch ? t.unitSwitch.selected : null }));
  return out;
}

/* Why the state on the page isn't the one asked for ([] when it is). */
function stateProblems(seen, adapter, st, sizes) {
  const p = [];
  if (!seen.drawer) return ['the Size Guide drawer is not open'];
  if (seen.tab !== adapter.tabs[st.tab]) p.push(`the selected tab is ${JSON.stringify(seen.tab)}, not "${adapter.tabs[st.tab]}"`);
  if (!seen.tabSays) p.push(`the tab doesn't say "${adapter.tabSays[st.tab]}"`);
  const want = seen.units[st.unit];
  const other = seen.units[st.unit === 'in' ? 'cm' : 'in'];
  if (!want || !want.checked || want.aria !== 'true') p.push(`the ${st.unit} switch is not on`);
  if (!other || other.checked || other.aria === 'true') p.push(`the ${st.unit === 'in' ? 'cm' : 'in'} switch is not off`);
  const matching = seen.tables.filter((t) => JSON.stringify(t.sizes) === JSON.stringify(sizes));
  if (matching.length !== 1) {
    const shown = seen.tables.map((t) => t.sizes.join(',')).join(' | ') || 'no table';
    p.push(`the Size Guide doesn't list exactly the sizes ${sizes.join(', ')} (shown: ${shown})`);
  } else if (matching[0].unit !== st.unit) p.push(`the table's own unit switch reads ${matching[0].unit || 'nothing'}, not ${st.unit}`);
  return p;
}

async function waitForState(page, adapter, st, sizes) {
  const until = Date.now() + STATE_WAIT_MS;
  let problems = [];
  do {
    // eslint-disable-next-line no-await-in-loop
    problems = stateProblems(await readState(page, adapter, st), adapter, st, sizes);
    if (!problems.length) return [];
    // eslint-disable-next-line no-await-in-loop
    await page.waitForTimeout(200);
  } while (Date.now() < until);
  return problems;
}

/* The actions: open the guide, pick the tab, pick the unit — by the adapter's selectors only. */
async function openGuide(page, adapter) {
  const drawer = page.locator(adapter.drawer);
  if (await drawer.count() && await drawer.first().isVisible()) return;
  await page.getByText(adapter.opener.exactText, { exact: true }).first().click({ timeout: STATE_WAIT_MS });
  await drawer.first().waitFor({ state: 'visible', timeout: STATE_WAIT_MS });
}
async function pickTab(page, adapter, tab) {
  const button = page.locator(`${adapter.drawer} ${adapter.tabButton}`).filter({ hasText: adapter.tabs[tab] });
  if (await button.count() !== 1) throw new Error(`no single "${adapter.tabs[tab]}" tab`);
  await button.click({ timeout: STATE_WAIT_MS });
}
async function pickUnit(page, adapter, unit) {
  const radio = page.locator(`${adapter.drawer} ${adapter.unitRadio[unit]}`);
  if (await radio.count() !== 1) throw new Error(`no single ${unit} switch`);
  try { await radio.check({ timeout: 3000 }); } catch (err) {
    /* a styled radio whose input isn't itself clickable: its label */
    await radio.evaluate((el) => { (el.closest('label') || (el.id && document.querySelector(`label[for="${el.id}"]`)) || el).click(); });
  }
}

/* The three forms of one state. */
async function snapshot(page, cdp, adapter, st) {
  const { data } = await cdp.send('Page.captureSnapshot', { format: 'mhtml' });
  const mhtml = Buffer.from(data, 'utf8');
  const png = await page.screenshot({ fullPage: true, type: 'png' });
  const dom = await page.evaluate(({ sel, whole }) => {
    const source = whole ? document.documentElement : document.querySelector(sel);
    if (!source) return null;
    const copy = source.cloneNode(true);
    /* the live checked state, written into the copy only */
    const live = source.querySelectorAll('input[type="radio"], input[type="checkbox"]');
    const copied = copy.querySelectorAll('input[type="radio"], input[type="checkbox"]');
    live.forEach((el, i) => { if (copied[i]) { if (el.checked) copied[i].setAttribute('checked', ''); else copied[i].removeAttribute('checked'); } });
    return whole ? `<!DOCTYPE html>\n${copy.outerHTML}` : copy.outerHTML;
  }, { sel: adapter.drawer, whole: st.page === 'product-page' });
  if (dom === null) throw new Error('nothing to serialise');
  return { mhtml, png, dom: Buffer.from(dom, 'utf8') };
}

/* A draft manifest entry for one saved file (never written to the manifest). */
function draftEntry({ record, st, saved, type, finalUrl, operator, at, browserVersion }) {
  const code = record.product.code;
  const brandDir = String(record.brand).replace(/[^A-Za-z0-9-]/g, '');
  const date = at.slice(0, 10);
  return {
    id: `${brandDir.toLowerCase()}-${code.toLowerCase()}-${date}-${st.state}-${type}`,
    brand: record.brand,
    productCode: code,
    sourceUrl: sourceUrlOf(record, st),
    finalUrl,
    capturedAt: date,
    capturedAtTime: at,
    capturedBy: operator,
    captureMethod: 'automated-browser',
    captureTool: TOOL,
    captureToolVersion: TOOL_VERSION,
    browser: 'chromium',
    browserVersion,
    type,
    path: `${schema.EVIDENCE_DIR}${brandDir}/${code}/${date}/${saved.file}`,
    sha256: saved.sha256,
    page: st.page,
    tab: st.tab,
    unit: st.unit
  };
}

/* The whole capture. Returns { ok, refused?, states, drafts, log, ... }. */
async function capture(options) {
  const o = options || {};
  const record = o.record;
  const operator = typeof o.operator === 'string' ? o.operator.trim() : '';
  const result = { ok: false, tool: TOOL, toolVersion: TOOL_VERSION, recordId: record && record.id, operator, states: [], drafts: [], log: [], problems: [] };
  const fail = (why) => { result.problems.push(why); return result; };
  if (!record || !record.product) return fail('no record');
  const adapter = o.adapter || adapterFor(record);
  if (!adapter) return fail(`no adapter for ${record.brand} ${record.region}: refused (each retailer needs its own, tested adapter)`);
  if (!operator) return fail('name the person running the capture (--operator)');
  if (schema.AUTOMATED_APPROVER.test(operator) || schema.sameHuman(operator, TOOL)) return fail('the operator is a person, not a tool');
  if (!o.outDir) return fail('no output folder');
  if (insideRepo(o.outDir)) return fail(`refused: ${o.outDir} is inside the repository; captures are kept outside it`);
  const sizes = record.sizes;
  if (!Array.isArray(sizes) || !sizes.length) return fail('the record lists no sizes');
  const startProblems = identityProblems(record, record.product.url);
  if (startProblems.length) return fail(`the record's product URL: ${startProblems.join('; ')}`);

  /* permission first: an unreviewed or forbidden retailer is refused before a browser starts */
  const may = pageAccess.permission(new URL(record.product.url).hostname);
  if (!may.allowed) { result.refused = may.reason; return fail(`not fetched: ${may.reason} — ${new URL(record.product.url).hostname} has no reviewed terms permitting automated retrieval (api/_sizing/page-access.js DOMAINS)`); }

  const transport = o.transport || ((url, init) => charts.request(url, init, charts.guardedLookup));
  let chromium = o.chromium;
  if (!chromium) ({ chromium } = require('playwright'));
  fs.mkdirSync(o.outDir, { recursive: true });
  const browser = await chromium.launch({ headless: !o.headed, proxy: { server: NO_NETWORK_PROXY, bypass: '' } });
  result.browser = 'chromium';
  result.browserVersion = browser.version();
  result.userAgent = charts.UA;
  result.startedAt = new Date().toISOString();
  try {
    const context = await browser.newContext({ userAgent: charts.UA, serviceWorkers: 'block', acceptDownloads: false, locale: 'en-US', viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    const ctx = { record, page, transport, log: result.log, gate: makeGate({ transport, noCache: o.noCache }), timeoutMs: o.timeoutMs || 30000, pendingRedirect: null, redirectRefused: null };
    await context.route('**/*', (route) => handleRoute(route, ctx).catch(() => route.abort('failed').catch(() => {})));
    const nav = await navigate(ctx, record.product.url);
    result.redirects = nav.chain;
    if (nav.failed) return fail(`the product page: ${nav.failed}`);
    result.finalUrl = nav.finalUrl;
    const where = identityProblems(record, nav.finalUrl);
    if (where.length) return fail(`the page reached (${nav.finalUrl}): ${where.join('; ')}`);
    result.navigatorUserAgent = await page.evaluate(() => navigator.userAgent);
    const cdp = await context.newCDPSession(page);

    for (const st of adapter.states) {
      const one = { state: st.state, page: st.page, tab: st.tab, unit: st.unit, ok: false, problems: [], artifacts: [] };
      result.states.push(one);
      try {
        if (st.page === 'product-page') {
          one.identity = await page.evaluate((pattern) => {
            const text = document.body ? document.body.innerText : '';
            const m = new RegExp(pattern).exec(text);
            const h1 = document.querySelector('h1');
            return { title: document.title || null, heading: h1 ? h1.textContent.replace(/\s+/g, ' ').trim() : null, productIdLine: m ? m[0].replace(/\s+/g, ' ').trim() : null, productIds: m ? m[1].split(',').map((x) => x.trim()).filter(Boolean) : [] };
          }, adapter.productIdPattern);
          if (!one.identity.title) one.problems.push('the page has no title');
        } else {
          await openGuide(page, adapter);
          await pickTab(page, adapter, st.tab);
          await pickUnit(page, adapter, st.unit);
          one.problems.push(...await waitForState(page, adapter, st, sizes));
        }
        const finalUrl = page.url();
        const moved = identityProblems(record, finalUrl);
        if (moved.length) one.problems.push(`the page is now ${finalUrl}: ${moved.join('; ')}`);
        if (one.problems.length) continue;
        const forms = await snapshot(page, cdp, adapter, st);
        const at = new Date().toISOString();
        [['mhtml', 'mhtml', forms.mhtml], ['png', 'screenshot-png', forms.png], ['html', 'dom-snapshot-html', forms.dom]].forEach(([ext, type, bytes]) => {
          const saved = saveArtifact(o.outDir, st.state, ext, bytes);
          const draft = draftEntry({ record, st, saved, type, finalUrl, operator, at, browserVersion: result.browserVersion });
          const bad = schema.manifestEntryProblems(draft);
          if (bad.length) throw new Error(`draft manifest entry ${draft.id}: ${bad.join('; ')}`);
          one.artifacts.push({ file: saved.file, type, sha256: saved.sha256, bytes: saved.size, reused: saved.reused });
          result.drafts.push(draft);
        });
        one.finalUrl = finalUrl;
        one.capturedAtTime = at;
        one.ok = true;
      } catch (err) {
        one.problems.push(String(err && err.message ? err.message : err).split('\n')[0]);
      }
    }
    await context.close();
  } finally {
    await browser.close();
  }
  result.finishedAt = new Date().toISOString();
  const failed = result.states.filter((s) => !s.ok);
  if (failed.length) result.problems.push(`${failed.length} of ${result.states.length} states not captured: ${failed.map((s) => `${s.state} (${s.problems.join('; ')})`).join(' · ')}`);
  result.ok = !result.problems.length;
  /* the run's own account, beside the files (not evidence: the files are) */
  fs.writeFileSync(path.join(o.outDir, 'capture-log.json'), `${JSON.stringify(Object.assign({ adapter: adapter.id }, result), null, 2)}\n`);
  return result;
}

/* ---------- command line ---------- */

function args(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--headed') out.headed = true;
    else if (a.startsWith('--')) { out[a.slice(2)] = argv[i + 1]; i += 1; }
  }
  return out;
}

async function main() {
  const a = args(process.argv.slice(2));
  if (!a.record || !a.operator) {
    console.error('Usage: node scripts/capture-evidence.js --record <record id> --operator "<your name>" [--out <folder outside the repo>] [--adapter uniqlo-us] [--headed]');
    process.exit(2);
  }
  const sizing = require('../api/_sizing/records');
  const record = sizing.byId(a.record);
  if (!record) { console.error(`No record ${a.record}.`); process.exit(2); }
  if (a.adapter && !ADAPTERS[a.adapter]) { console.error(`No adapter ${a.adapter}.`); process.exit(2); }
  const adapter = adapterFor(record, a.adapter);
  const outDir = a.out || path.join(os.homedir(), 'fynd-evidence', `${record.product.code}-${today()}`);
  const r = await capture({ record, adapter, operator: a.operator, outDir, headed: a.headed });
  console.log(JSON.stringify({ ok: r.ok, problems: r.problems, outDir, states: r.states.map((s) => ({ state: s.state, ok: s.ok, problems: s.problems, artifacts: s.artifacts })), drafts: r.drafts }, null, 2));
  process.exit(r.ok ? 0 : (r.refused ? 3 : 1));
}

if (require.main === module) main().catch((err) => { console.error(err && err.stack ? err.stack : err); process.exit(1); });

module.exports = { TOOL, TOOL_VERSION, NO_NETWORK_PROXY, capture, saveArtifact, insideRepo, identityProblems, stateProblems, sourceUrlOf, draftEntry, sha256 };
