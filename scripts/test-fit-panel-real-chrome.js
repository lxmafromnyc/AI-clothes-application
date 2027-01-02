#!/usr/bin/env node
/* =========================================================
   Fynd — the Fit panel end to end, in a real, visible Chrome

     node scripts/test-fit-panel-real-chrome.js
     node scripts/test-fit-panel-real-chrome.js --live URL [URL ...]

   What this does that the other browser suites can't:

     - Chromium runs headed, on a virtual display (Xvfb), with the
       extension loaded exactly as shipped from extension/ — no test copy,
       no extra host permission, no ?tab= hook, its config.js unchanged.
     - Fynd's toolbar button is clicked with a real X11 mouse click
       (scripts/real-chrome/xinput.py, via XTEST). That click is what
       Chrome turns into activeTab access and what opens the side panel;
       nothing else can stand in for it.
     - Fynd's API is reached at its production address,
       https://ai-clothes-application.vercel.app — Chrome is told to
       resolve that name to this machine, where Fynd's own handlers
       (/api/auth, /api/fit-profile, /api/size-recommendation) answer
       over TLS with a throwaway certificate. The shopper signs in on
       that origin as on the site, so the panel's requests carry the
       real session cookie (SameSite=Lax; Secure), from the extension's
       real origin, through api/_cors.js's own allow-list. Nothing
       reaches the real Vercel deployment.
     - The panel is then driven like a shopper would: open a product
       page, click Fynd (which opens the page's own closed size guide for
       that click, once), check the measurements, choose a saved garment,
       compare every size; then other pages, a page on another site, a
       page Chrome won't let any extension read, and signing out. Every
       request the panel makes and every console error is recorded.

   The shop pages (scripts/fixtures/fit-panel/shop/) are served from this
   machine. They are built like shop pages — structured product data,
   size buttons, a size guide that is a closed <dialog> with Body and
   Product tabs — but they are invented, and passing here says nothing
   about any real retailer.

   --live: opens each URL given, clicks Fynd, and reports what the panel
   read (the product, the tables and what each measures), with a
   screenshot. That is the check against real retailer pages; it needs
   network access to them, compares nothing, and makes no assertions
   about their content.

   Needs: Xvfb and ImageMagick's `import`, python3 with python-xlib and
   Pillow, openssl, Playwright, and Chromium (CHROME_PATH). Screenshots
   go to FYND_SHOTS (default: a temporary folder, printed at the end).
   ========================================================= */

'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const https = require('https');
const net = require('net');
const crypto = require('crypto');
const { spawn, execFileSync, spawnSync } = require('child_process');

process.env.AUTH_SECRET = 'real-chrome-secret-of-sufficient-length';
delete process.env.ALLOWED_ORIGIN;
delete process.env.RESEND_API_KEY;
delete process.env.POSTMARK_SERVER_TOKEN;
['warn', 'error'].forEach((level) => { const o = console[level]; console[level] = (...a) => { if (process.env.SHOW_LOGS) o(...a); }; });
const API_HOST = 'ai-clothes-application.vercel.app';
const API = `https://${API_HOST}`;
const HANDLERS = {
  '/api/auth': require('../api/auth'),
  '/api/account': require('../api/account'),
  '/api/fit-profile': require('../api/fit-profile'),
  '/api/size-recommendation': require('../api/size-recommendation')
};
const Schema = require('../assets/fit-profile-schema.js');
const users = require('../api/_users');
const fitProfiles = require('../api/_fit-profile');
const fitFeedback = require('../api/_fit-feedback');

const REPO = path.join(__dirname, '..');
const EXT = path.join(REPO, 'extension');
const SHOP = path.join(__dirname, 'fixtures/fit-panel/shop');
/* the extension panel's own invented pages too: variants-hoodie.html, whose garment chart Fynd reads on its own */
const PANEL_SHOP = path.join(__dirname, 'fixtures/extension-panel');
const XINPUT = path.join(__dirname, 'real-chrome/xinput.py');
const CHROME = process.env.CHROME_PATH || '/opt/pw-browsers/chromium-1194/chrome-linux/chrome';
const LIVE = process.argv.includes('--live') ? process.argv.slice(process.argv.indexOf('--live') + 1) : null;
const SHOTS = process.env.FYND_SHOTS || fs.mkdtempSync(path.join(os.tmpdir(), 'fynd-real-chrome-'));
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT_PATH || 'playwright')); } catch (err) { chromium = null; }

let passed = 0;
const failures = [];
async function test(name, fn) {
  try { await fn(); passed += 1; console.log(`  ok    ${name}`); }
  catch (err) { failures.push(name); console.log(`  FAIL  ${name}\n        ${String(err && err.stack || err).split('\n').slice(0, 10).join('\n        ')}`); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let chromeLog = '';
const chromeTail = () => chromeLog.split('\n').filter(Boolean).slice(-15).join('\n          ');

/* ---------- prerequisites: say what's missing, never pass silently ---------- */

function missing() {
  const need = [];
  if (!chromium) need.push('Playwright (npm i -g playwright, or PLAYWRIGHT_PATH)');
  if (!fs.existsSync(CHROME)) need.push(`Chromium at ${CHROME} (CHROME_PATH)`);
  for (const bin of ['Xvfb', 'import', 'openssl']) { try { execFileSync('which', [bin], { stdio: 'ignore' }); } catch (err) { need.push(bin); } }
  try { execFileSync('python3', ['-c', 'import Xlib.ext.xtest, PIL'], { stdio: 'ignore' }); } catch (err) { need.push('python3 with python-xlib and Pillow (pip install python-xlib pillow)'); }
  return need;
}

/* ---------- the machinery ---------- */

const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });

/* the extension's id: its manifest key, hashed, in a–p (the key pins it, wherever it is loaded from) */
const extensionId = () => {
  const key = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'), 'utf8')).key;
  return [...crypto.createHash('sha256').update(Buffer.from(key, 'base64')).digest('hex').slice(0, 32)].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('');
};

function serve() {
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const file = u.pathname.startsWith('/shop/') ? [SHOP, PANEL_SHOP].map((d) => path.join(d, path.basename(u.pathname))).find((f) => fs.existsSync(f)) || null : null;
    if (!file || !fs.existsSync(file)) { res.writeHead(404, { 'content-type': 'text/plain' }); return res.end('not found'); }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r(server)));
}

/* Fynd's API under its production name, over TLS, on this machine */
function certificate() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fynd-cert-'));
  const key = path.join(dir, 'key.pem');
  const cert = path.join(dir, 'cert.pem');
  const made = spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-keyout', key, '-out', cert, '-subj', '/CN=fynd-real-chrome-test', '-addext', `subjectAltName=DNS:${API_HOST}`], { encoding: 'utf8' });
  if (made.status !== 0) throw new Error(`openssl could not make a test certificate: ${made.error ? made.error.message : made.stderr}`);
  const pair = { key: fs.readFileSync(key), cert: fs.readFileSync(cert) };
  fs.rmSync(dir, { recursive: true, force: true });
  return pair;
}
const apiHits = [];
function serveApi() {
  const readBody = (req) => new Promise((resolve) => { let d = ''; req.on('data', (c) => { d += c; }); req.on('end', () => resolve(d)); req.on('error', () => resolve('')); });
  const server = https.createServer(certificate(), async (req, res) => {
    const u = new URL(req.url, API);
    res.status = (c) => { res.statusCode = c; return res; };
    res.json = (p) => { if (!res.getHeader('Content-Type')) res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(p)); return res; };
    /* the site's sign-in, standing in for account.html: the same /api/auth, same origin */
    if (u.pathname === '/__test/signin') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end(`<!doctype html><title>Sign in (test)</title><p id="s">signing in…</p><script>
        fetch('/api/auth', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'signup', name: 'Shopper', email: ${JSON.stringify('EMAIL')}.replace('EMAIL', new URLSearchParams(location.search).get('email')), password: 'correct-horse-battery-staple', confirmPassword: 'correct-horse-battery-staple' }) })
          .then((r) => { document.getElementById('s').textContent = 'status ' + r.status; });
      </script>`);
    }
    const handler = HANDLERS[u.pathname];
    if (!handler) { res.statusCode = 404; return res.end('{}'); }
    const raw = req.method === 'POST' ? await readBody(req) : '';
    if (raw) { try { req.body = JSON.parse(raw); } catch (err) { req.body = raw; } }
    req.query = Object.fromEntries(u.searchParams);
    const hit = { method: req.method, path: u.pathname + u.search, origin: req.headers.origin || null, cookie: /fynd_session=/.test(req.headers.cookie || ''), body: req.body || null, status: null };
    /* the anonymous counters are kept apart: they never stand in for a comparison */
    if (u.search !== '?metrics=1') apiHits.push(hit);
    try { await handler(req, res); } catch (err) { if (!res.writableEnded) { res.statusCode = 500; res.end('{}'); } }
    if (!res.writableEnded) res.end();
    hit.status = res.statusCode;
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r(server)));
}

function xinput(display, ...args) {
  return execFileSync('python3', [XINPUT, display, ...args], { encoding: 'utf8' }).trim();
}

async function launch(display, port, apiPort) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'fynd-profile-'));
  const id = extensionId();
  /* pinned, so its button is on the toolbar as a shopper would pin it */
  fs.mkdirSync(path.join(profile, 'Default'), { recursive: true });
  fs.writeFileSync(path.join(profile, 'Default', 'Preferences'), JSON.stringify({ extensions: { pinned_extensions: [id] } }));
  const debug = await freePort();
  const args = [
    '--no-sandbox', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check',
    /* DisableLoadExtensionCommandLineSwitch: newer Chrome builds (137+)
       ignore --load-extension unless this is switched back off */
    '--disable-features=Translate,OptimizationHints,MediaRouter,HttpsUpgrades,HttpsFirstBalancedModeAutoEnable,DisableLoadExtensionCommandLineSwitch', '--password-store=basic',
    '--window-position=0,0', '--window-size=1400,900', `--remote-debugging-port=${debug}`,
    /* draw on the X display, never another backend */
    '--ozone-platform=x11',
    `--load-extension=${EXT}`, `--disable-extensions-except=${EXT}`,
    /* Fynd's production API name, answered here; the throwaway certificate accepted */
    `--host-resolver-rules=MAP ${API_HOST}:443 127.0.0.1:${apiPort}, MAP localhost:${port} 127.0.0.1:${port}`,
    '--ignore-certificate-errors',
    /* and never through a proxy: nothing here leaves this machine */
    '--no-proxy-server',
    'about:blank'
  ];
  const proc = spawn(CHROME, args, { env: Object.assign({}, process.env, { DISPLAY: display }), stdio: ['ignore', 'ignore', 'pipe'] });
  /* Chrome's own complaints, for when something goes wrong */
  proc.stderr.on('data', (d) => { chromeLog = (chromeLog + d).slice(-20000); });
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(`http://127.0.0.1:${debug}/json/version`); if (r.ok) break; } catch (err) { /* starting */ }
    await sleep(250);
  }
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${debug}`);
  /* the extension must actually be running before anything is clicked:
     its background worker is the proof */
  let targets = [];
  let loaded = false;
  for (let i = 0; i < 40 && !loaded; i++) {
    targets = await (await fetch(`http://127.0.0.1:${debug}/json/list`)).json();
    loaded = targets.some((t) => t.url === `chrome-extension://${id}/background.js`);
    if (!loaded) await sleep(250);
  }
  if (!loaded) {
    const version = await browser.version();
    proc.kill();
    console.log(`Chrome’s last output:\n          ${chromeTail()}`);
    throw new Error(`the extension did not load in ${version} (no chrome-extension://${id}/background.js worker; targets: ${targets.map((t) => `${t.type} ${t.url}`).join(', ') || 'none'})`);
  }
  /* and Chrome must have drawn its window: it maps the window seconds
     before it paints into it, and the extension's worker can be running
     long before that. Until then the display is one flat colour — CI saw
     "2 colours, (246, 245, 244)" and found no toolbar button to click. */
  try { xinput(display, 'painted'); } catch (err) {
    proc.kill();
    throw new Error(`Chrome never drew its window (${String(err.stdout || '').trim() || err.message})\n        Chrome’s last output:\n          ${chromeTail() || '(none)'}`);
  }
  return { proc, browser, id, profile, debug };
}

/* ---------- the run ---------- */

(async () => {
  const need = missing();
  if (need.length) {
    console.log(`Real-Chrome test NOT RUN — missing: ${need.join('; ')}`);
    process.exit(2);
  }
  const display = `:${90 + Math.floor(Math.random() * 9)}`;
  const xvfb = spawn('Xvfb', [display, '-screen', '0', '1400x900x24', '-nolisten', 'tcp'], { stdio: 'ignore' });
  /* Chrome must not start before the display accepts it */
  try { xinput(display, 'ready'); } catch (err) {
    console.log(`  FAIL  the virtual display ${display} starts\n        it never accepted a connection\n\n0 passed, 1 failed`);
    xvfb.kill();
    process.exit(1);
  }
  const server = await serve();
  const port = server.address().port;
  const local = (p) => `http://127.0.0.1:${port}${p}`;
  const otherSite = (p) => `http://localhost:${port}${p}`;
  let apiServer;
  try { apiServer = await serveApi(); } catch (err) {
    console.log(`  FAIL  Fynd’s API starts on this machine\n        ${err.message}\n\n0 passed, 1 failed`);
    xvfb.kill(); server.close();
    process.exit(1);
  }
  let launched;
  try { launched = await launch(display, port, apiServer.address().port); } catch (err) {
    console.log(`  FAIL  Chromium starts with the extension loaded\n        ${err.message}\n\n0 passed, 1 failed`);
    xvfb.kill(); server.close(); apiServer.close();
    process.exit(1);
  }
  const { proc, browser, id, debug } = launched;
  const context = browser.contexts()[0];
  const shot = (name) => { const file = path.join(SHOTS, `${name}.png`); xinput(display, 'shot', file); return file; };

  /* everything the panel asks the network for, and every console error */
  const requests = [];
  const errors = [];
  /* everything the panel says in its console, every level, with when:
     its note() logs each problem as console.warn('[Fynd]', step, …) */
  const panelLog = [];
  const watch = (page) => {
    page.on('console', (m) => panelLog.push(`${new Date().toISOString().slice(11, 23)} ${m.type()}: ${m.text()}`));
    page.on('request', (r) => { if (!/^(chrome-extension|data|blob):/.test(r.url())) requests.push(r.url()); });
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
  };
  /* Playwright doesn't surface a side panel that opens after it
     connected: once Chrome lists the panel's target, connect again */
  const panelUrl = `chrome-extension://${id}/sidepanel.html`;
  const panelPage = async () => {
    if (panel) return panel;
    for (let i = 0; i < 40; i++) {
      const targets = await (await fetch(`http://127.0.0.1:${debug}/json/list`)).json();
      if (targets.some((t) => t.url.startsWith(panelUrl))) {
        const again = await chromium.connectOverCDP(`http://127.0.0.1:${debug}`);
        const p = again.contexts()[0].pages().find((x) => x.url().startsWith(panelUrl));
        if (p) return p;
      }
      await sleep(250);
    }
    const file = shot(`no-panel-${Date.now()}`);
    const targets = context.pages().map((x) => x.url()).concat(context.serviceWorkers().map((w) => `worker ${w.url()}`));
    throw new Error(`the side panel never opened (screen: ${file}; targets: ${targets.join(', ')})`);
  };
  let panel = null;
  let watched = false;
  /* when the extension last received a press on its toolbar button:
     background.js keeps it in session storage on every action.onClicked */
  const pressedAt = async () => (panel ? panel.evaluate(async () => {
    const got = await chrome.storage.session.get('fyndPressed');
    return got.fyndPressed && got.fyndPressed.at ? got.fyndPressed.at : 0;
  }) : 0);
  /* the shop tab has finished loading, as Chrome itself reports it (an
     error page too, which Playwright's goto doesn't wait for): a click
     made before a navigation commits grants access to the page being
     left, and the commit takes it away again */
  const tabSettled = async (label) => {
    if (!panel) { await shop.waitForLoadState('load').catch(() => {}); return; }
    const until = Date.now() + 15000;
    let calm = 0;
    let last = null;
    while (Date.now() < until) {
      last = await panel.evaluate(async () => { const [t] = await chrome.tabs.query({ active: true, currentWindow: true }); return t ? t.status : null; });
      calm = last === 'complete' ? calm + 1 : 0;
      if (calm >= 2) return;
      await sleep(100);
    }
    throw new Error(`the shop tab never finished loading ${label || ''} (Chrome says: ${last})`);
  };
  const clickFynd = async () => {
    const before = await pressedAt();
    let at = 'none';
    try { at = xinput(display, 'click-fynd'); } catch (err) { at = String(err.stdout || '').trim() || 'none'; }
    if (at === 'none') {
      let screen = '';
      try { screen = xinput(display, 'describe'); } catch (err) { screen = `couldn’t describe it: ${err.message}`; }
      throw new Error(`Fynd’s toolbar button wasn’t found on screen (${screen}; saved: ${shot(`no-button-${Date.now()}`)})\n        Chrome’s last output:\n          ${chromeTail() || '(none)'}`);
    }
    panel = await panelPage();
    if (!watched) { watch(panel); watched = true; }
    /* the press reached Fynd: not a fixed wait, the extension's own record */
    const until = Date.now() + 10000;
    let received = await pressedAt();
    while (received <= before && Date.now() < until) { await sleep(100); received = await pressedAt(); }
    if (received <= before) throw new Error(`Fynd never received the toolbar click at ${at} (fyndPressed unchanged since ${before || 'never'})\n        ${await diagnose('click')}`);
    return at;
  };
  const text = (sel) => panel.locator(sel).innerText();
  const shop = context.pages()[0];

  /* What the panel and the page actually show, for a failure message:
     the panel's visible sections, its status and problem, the product it
     identified, its references (drawn, and in chrome.storage), the
     shop page's own state, the panel's console, and a screenshot. */
  const diagnose = async (label) => {
    const out = { at: new Date().toISOString() };
    try {
      out.panel = await panel.evaluate(async () => {
        const el = (id) => document.getElementById(id);
        const session = await chrome.storage.session.get(null).catch(() => ({}));
        return {
          view: document.body.dataset.view,
          problem: document.body.dataset.view === 'problem' ? { title: el('problem-title').textContent, details: el('problem-diag').textContent } : null,
          product: { name: el('p-name').value, brand: el('p-brand').value, type: el('p-type').value },
          charts: Array.from(document.querySelectorAll('#charts .fp-option')).map((x) => x.innerText.replace(/\s+/g, ' ').slice(0, 160)),
          reviewProblems: Array.from(document.querySelectorAll('#review-problems li')).map((x) => x.textContent),
          /* the garment row and what lies behind its Change: enough to tell a reference never loaded from one listed
             but not chosen, or one chosen but not eligible */
          reference: {
            summary: el('ref-summary-text') ? el('ref-summary-text').textContent : null,
            change: el('ref-change') ? { text: el('ref-change').textContent, ariaExpanded: el('ref-change').getAttribute('aria-expanded') } : null,
            chooseOpen: el('ref-choose') ? Boolean(el('ref-choose').open) : null,
            baselineHidden: el('v-baseline') ? el('v-baseline').hidden : null,
            listed: Array.from(document.querySelectorAll('#references li')).map((li) => ({ key: li.dataset.key || null, compatible: li.dataset.compatible || null, eligible: li.dataset.eligible || null, text: li.innerText.replace(/\s+/g, ' ').slice(0, 200) })),
            editorVisible: el('ref-editor') ? Boolean(!el('ref-editor').hidden && el('ref-editor').getClientRects().length) : null
          },
          pressed: session.fyndPressed ? Object.assign({}, session.fyndPressed, { ageMs: Date.now() - session.fyndPressed.at }) : null,
          text: document.body.innerText.slice(0, 1200)
        };
      });
    } catch (err) { out.panel = `couldn’t read the panel: ${err.message}`; }
    try {
      out.shop = await shop.evaluate(() => ({ url: location.href, ready: document.readyState, guideOpen: Boolean(document.querySelector('dialog[open]')) }));
    } catch (err) { out.shop = `couldn’t read the page: ${err.message}`; }
    /* the profile reads: status, and whether the session cookie went with each (never the cookie itself) */
    out.profileReads = apiHits.filter((h) => h.method === 'GET' && h.path.split('?')[0] === '/api/fit-profile').map((h) => ({ path: h.path, status: h.status, origin: h.origin, sessionCookieSent: h.cookie }));
    out.panelConsole = panelLog.slice(-25);
    try { out.screenshot = shot(`diagnose-${label}-${Date.now()}`); } catch (err) { out.screenshot = `none: ${err.message}`; }
    return JSON.stringify(out, null, 2).split('\n').join('\n        ');
  };

  console.log(`Chromium ${(await browser.version())}, headed on Xvfb ${display}; extension ${id} loaded unpacked from extension/ as shipped; Fynd’s API at ${API}, answered on this machine.`);

  const view = (v, ms) => panel.waitForFunction((want) => document.body.dataset.view === want, v, { timeout: ms || 10000 }).catch(async (err) => { throw new Error(`the panel never showed “${v}” (${err.message.split('\n')[0]})\n        ${await diagnose(v)}`); });
  const texts = (sel) => panel.$$eval(sel, (ns) => ns.map((x) => x.textContent.trim()));
  /* where the panel stopped on its own: the one page once a chart is read, or the step it needs the shopper for */
  const settled = async () => {
    await panel.waitForFunction(() => ['product', 'measure', 'review', 'problem', 'results', 'error'].includes(document.body.dataset.view), null, { timeout: 15000 });
    return panel.evaluate(() => document.body.dataset.view);
  };
  /* the table chooser, wherever the panel stopped (a chart it read on its own is chosen again from there) */
  const toChooser = async () => {
    let v = await settled();
    if (v === 'product') { await panel.click('#confirm-product'); v = await settled(); }
    if (v === 'review') { await panel.click('#review-back'); await view('measure'); }
  };

  if (LIVE) {
    for (const url of LIVE) {
      console.log(`\n--- ${url}`);
      try {
        await shop.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
        await sleep(3000);
        await clickFynd();
        await panel.waitForFunction(() => !['start', 'reading'].includes(document.body.dataset.view), null, { timeout: 15000 });
        if (await panel.evaluate(() => document.body.dataset.view === 'product')) { await panel.selectOption('#p-type', (await panel.inputValue('#p-type')) || 'tshirts'); await panel.click('#confirm-product'); await sleep(500); }
        const report = await panel.evaluate(() => ({
          view: document.body.dataset.view,
          problem: document.body.dataset.view === 'problem' ? `${document.getElementById('problem-title').textContent} — ${document.getElementById('problem-text').textContent}` : null,
          product: { name: document.getElementById('p-name').value, brand: document.getElementById('p-brand').value, type: document.getElementById('p-type').value, found: document.getElementById('product-found').textContent, sizes: [...document.querySelectorAll('#p-sizes li')].map((x) => `${x.textContent}${x.dataset.available === 'false' ? ' (not on offer)' : ''}`) },
          measurements: document.getElementById('measure-text').textContent,
          tables: [...document.querySelectorAll('#charts .fp-option')].map((x) => x.innerText.replace(/\s+/g, ' ').slice(0, 200))
        }));
        console.log(JSON.stringify(report, null, 2));
        console.log(`screenshot: ${shot(`live-${LIVE.indexOf(url) + 1}`)}`);
      } catch (err) {
        console.log(`could not check: ${err.message}`);
        console.log(`screenshot: ${shot(`live-${LIVE.indexOf(url) + 1}-failed`)}`);
      }
    }
    console.log(`\nrequests from the panel: ${requests.length ? requests.join(', ') : 'none'}`);
    console.log(`console errors: ${errors.length ? errors.join(' | ') : 'none'}`);
    await browser.close().catch(() => {});
    proc.kill(); xvfb.kill(); server.close(); apiServer.close();
    return;
  }

  /* the shopper's saved T-shirt (invented), measured flat in inches. The shop's chart is a catalogue candidate: nothing
     about the product says how its sleeves are attached, so a measurement taken from a seam is never compared there.
     So the sleeve is compared from the centre back — the shopper's "measure more" alternate, the one way a saved garment
     keeps a value taken another way than the form's — beside chest and length: three of the four, chest among them. The
     shoulders, seam to seam on both, stay out. */
  const TEE = { unit: 'in', chestWidth: 22, bodyLength: 28.75, shoulderWidth: 18.75, sleeveLength: 8.25 };
  const TEE_ALTERNATES = [{ dimension: 'sleeveLength', method: 'center-back-to-cuff', value: 17.8 }];
  /* how the shop's chart measures each column, as its headings say */
  const METHODS = { registry: 1, chestWidth: 'flat-width-armpit-to-armpit', bodyLength: 'high-point-shoulder-to-hem', shoulderWidth: 'seam-to-seam', sleeveLength: 'center-back-to-cuff' };

  console.log('\nsigning in to Fynd, as on the site');

  await test('the shopper signs in on Fynd’s own origin: the session cookie is set in this Chrome, and a T-shirt is saved on their fit profile', async () => {
    const email = 'real.chrome.shopper@example.test';
    await shop.goto(`${API}/__test/signin?email=${encodeURIComponent(email)}`);
    await shop.waitForFunction(() => /^status /.test(document.getElementById('s').textContent), null, { timeout: 10000 });
    assert.strictEqual(await shop.textContent('#s'), 'status 200');
    const cookies = await context.cookies(API);
    const session = cookies.find((c) => c.name === 'fynd_session');
    assert.ok(session, `no session cookie: ${cookies.map((c) => c.name).join(', ')}`);
    assert.deepStrictEqual([session.sameSite, session.secure, session.httpOnly], ['Lax', true, true]);
    const user = await users.byEmail(email);
    const p = Schema.empty();
    p.garments = { tshirts: Object.assign(Schema.emptyGarment('tshirts'), { favorite: 'perfect', anchor: { brand: 'Owned Brand', size: 'L', measurements: TEE, alternates: TEE_ALTERNATES } }) };
    await fitProfiles.save(user.id, p);
  });

  console.log('\nthe workflow, with a real toolbar click');

  await test('a product page, a real click on Fynd’s toolbar button: the side panel opens beside the page and reads the product', async () => {
    await shop.goto(local('/shop/tee.html'));
    await shop.bringToFront();
    shot('00-shop-before-click');
    await clickFynd();
    /* its kind known from its name: no step to confirm it — the product shown above its chart, which Fynd opened on the
       page itself for this click (the page's own “Size guide”: sidepanel.js openChart) */
    await view('review', 20000);
    assert.strictEqual(await panel.isVisible('#v-product'), true);
    assert.strictEqual(await panel.isHidden('#confirm-product'), true);
    assert.strictEqual(await panel.inputValue('#p-name'), 'Everyday Crew Tee');
    assert.strictEqual(await panel.inputValue('#p-brand'), 'Northwind');
    assert.strictEqual(await panel.inputValue('#p-type'), 'tshirts');
    /* a kind known from its name: a badge, its menu behind Edit */
    assert.deepStrictEqual([await panel.textContent('#p-type-badge-text'), await panel.isVisible('#p-type-badge'), await panel.isVisible('#p-type')], ['T-shirt', true, false]);
    assert.deepStrictEqual(await texts('#p-sizes li'), ['XS', 'S', 'M', 'L', 'XL', 'XXL']);
    /* one click, straight to the panel: no popup in between */
    const targets = await (await fetch(`http://127.0.0.1:${debug}/json/list`)).json();
    assert.ok(!targets.some((t) => /popup\.html/.test(t.url)), `a popup opened: ${targets.map((t) => t.url).join(', ')}`);
    shot('01-panel-product');
  });

  await test('the size guide was closed: Fynd opened it on the page once, for the click, and read it — no Read again', async () => {
    await view('review');
    assert.strictEqual(await shop.evaluate(() => document.getElementById('guide').open), true, 'the page’s own guide, opened');
    shot('02-guide-opened-by-fynd');
  });

  await test('back to the chart list: the product table is offered, the body table shown but not choosable — and the panel says it opened the guide', async () => {
    await toChooser();
    assert.strictEqual(await panel.textContent('#measure-opened'), 'Fynd opened the page’s “Size guide” and read it.');
    const options = await panel.$$eval('#charts .fp-option', (ns) => ns.map((x) => ({ kind: x.querySelector('.fp-kind').dataset.kind, disabled: x.querySelector('input').disabled, checked: x.querySelector('input').checked })));
    assert.deepStrictEqual(options.map((o) => o.kind).sort(), ['body', 'finished-garment']);
    assert.ok(options.every((o) => (o.kind === 'body') === o.disabled), JSON.stringify(options));
    assert.ok(options.find((o) => o.kind === 'finished-garment').checked);
    shot('03-guide-read');
  });

  await test('the measurements to check: each method read from the headings; the unit and “the garment’s own measurements” stated only in the paragraph above the table, so the shopper confirms both before going on', async () => {
    await panel.click('#use-chart');
    await view('review');
    assert.strictEqual(await panel.inputValue('#review-unit'), 'in');
    const dims = await panel.$$eval('select[data-role="dim"]', (ns) => ns.map((s) => s.value));
    const how = await panel.$$eval('select[data-role="method"]', (ns) => ns.map((s) => s.value));
    assert.deepStrictEqual(dims, ['chestWidth', 'bodyLength', 'sleeveLength', 'shoulderWidth']);
    assert.deepStrictEqual(how, [METHODS.chestWidth, METHODS.bodyLength, METHODS.sleeveLength, METHODS.shoulderWidth]);
    /* this page says "in inches" and "the garment's own measurements" only above the table, not in it */
    assert.match((await texts('#review-check-list li')).join(' '), /The unit \(inches\) comes from text near the table/);
    assert.strictEqual(await panel.isDisabled('#compare'), true, 'not until checked');
    /* something to confirm: the measurements are open on the one page */
    assert.strictEqual(await panel.evaluate(() => document.getElementById('review-details').open), true);
    await panel.check('#review-confirm');
    await panel.check('#review-check-confirm');
    assert.deepStrictEqual(await texts('#review-problems li'), []);
    shot('04-review');
  });

  await test('the shopper’s saved garment, read from Fynd with their own session; one request compares every size; the server’s decision is shown as it is', async () => {
    const before = apiHits.length;
    /* the saved garment, read with the shopper's own session, chosen in the one compact row on the same page as the
       measurements; it can be compared, so the list stays behind Change, as the shopper sees it */
    await panel.waitForFunction(() => document.getElementById('ref-summary-text').textContent === 'Owned Brand T-shirt · Size L' && document.getElementById('ref-change').getAttribute('aria-expanded') === 'false', null, { timeout: 10000 })
      .catch(async (err) => { throw new Error(`the garment row never showed the saved T-shirt, list closed: ${err.message.split('\n')[0]}\n        ${await diagnose('reference-row')}`); });
    assert.deepStrictEqual([await panel.textContent('#ref-change'), await panel.isVisible('#references')], ['Change', false]);
    /* the shopper presses Change: the saved garments show, the profile's T-shirt among them */
    await panel.click('#ref-change');
    await panel.waitForSelector('input[name="reference"][value="profile:tshirts"]', { state: 'visible', timeout: 10000 }).catch(async (err) => { throw new Error(`no saved garment listed: ${err.message.split('\n')[0]}\n        ${await diagnose('reference')}`); });
    assert.match(await panel.$eval('input[name="reference"][value="profile:tshirts"]', (r) => r.closest('label').textContent), /Owned Brand T-shirt, size L.*On your Fynd fit profile/);
    assert.ok(apiHits.some((h) => h.method === 'GET' && h.path === '/api/fit-profile' && h.status === 200 && h.cookie), 'the profile read with the session cookie');
    await panel.waitForFunction(() => !document.getElementById('compare').disabled, null, { timeout: 10000 });
    shot('05-garment');
    await panel.click('#compare');
    await view('results');
    assert.strictEqual(await panel.textContent('#result-size'), 'L');
    assert.strictEqual(await panel.textContent('#result-title'), 'The size that meets Fynd’s comparison criteria');
    assert.deepStrictEqual(await panel.$$eval('#result-table tr[data-size]', (ns) => ns.map((r) => r.dataset.size)), ['XS', 'S', 'M', 'L', 'XL', 'XXL']);
    assert.match(await panel.textContent('#result-source'), /read from shop\.northwind\.example\.test/);
    assert.match(await panel.textContent('#result-source'), /Not verified by Fynd/);
    const mine = apiHits.slice(before).filter((h) => h.method !== 'OPTIONS');
    assert.deepStrictEqual(mine.map((h) => [h.method, h.path, h.status]), [['POST', '/api/size-recommendation?compare=1&candidate=1', 200]]);
    assert.ok(mine.every((h) => h.cookie), 'the session cookie went with the comparison');
    assert.strictEqual(mine[0].origin, `chrome-extension://${id}`);
    assert.strictEqual(mine[0].body.chart.sizes.length, 6);
    assert.strictEqual(mine[0].body.referenceType, 'tshirts');
    shot('06-results');
  });

  await test('after a purchase: “Bought it? Tell Fynd how it fit” in the same panel — consent, then the entry, kept on the fit profile’s feedback with this page’s link, the size bought and the saved T-shirt', async () => {
    const before = apiHits.length;
    await panel.click('#result-feedback summary');
    await panel.waitForSelector('#result-feedback form', { timeout: 10000 });
    assert.deepStrictEqual(await panel.$$eval('#result-feedback select option', (ns) => ns.map((o) => o.value)), ['XS', 'S', 'M', 'L', 'XL', 'XXL']);
    assert.strictEqual(await panel.inputValue('#result-feedback select'), 'L', 'the size the decision chose, first');
    assert.deepStrictEqual(await texts('#result-feedback .fyf-choice'), ['Just right', 'Too tight', 'Too loose', 'Too short', 'Too long']);
    await panel.check('#result-feedback input[value="too-wide"]');
    await panel.check('#result-feedback .fyf-consent input');
    shot('06b-feedback');
    await panel.click('#result-feedback .fyf-save');
    await panel.waitForFunction(() => /Saved: how size L fit/.test(document.querySelector('#result-feedback .fyf-status').textContent), null, { timeout: 10000 });
    const user = await users.byEmail('real.chrome.shopper@example.test');
    const kept = (await fitFeedback.read(user.id)).entries;
    assert.strictEqual(kept.length, 1);
    const e = kept[0];
    assert.deepStrictEqual([e.category, e.brand, e.product.name, e.sizeTried, e.recommendedSize, e.asExpected, e.issues.join(), e.referenceType, e.reference && e.reference.brand],
      ['tshirts', 'Northwind', 'Everyday Crew Tee', 'L', 'L', false, 'too-wide', 'tshirts', 'Owned Brand']);
    assert.strictEqual(e.product.url, 'https://shop.northwind.example.test/products/everyday-crew-tee', 'the page’s canonical link, tracking dropped');
    const mine = apiHits.slice(before).filter((h) => h.method !== 'OPTIONS');
    assert.deepStrictEqual(mine.map((h) => [h.method, h.path, h.body && h.body.action, h.status]),
      [['GET', '/api/account', null, 200], ['GET', '/api/fit-profile?part=feedback', null, 200], ['POST', '/api/fit-profile', 'feedback-consent', 200], ['POST', '/api/fit-profile', 'feedback-add', 200]]);
    assert.ok(mine.every((h) => h.cookie), 'the real session cookie on every request');
    assert.ok(mine.filter((h) => h.method === 'POST').every((h) => h.origin === `chrome-extension://${id}`), 'from the extension’s own origin');
    shot('06c-feedback-saved');
  });

  await test('another page on the same site: Read another page needs no second click — and a body chart is never offered as the garment’s', async () => {
    await shop.goto(local('/shop/body-only.html'));
    await tabSettled('body-only');
    await panel.click('#result-reread');
    await view('measure');
    assert.strictEqual(await panel.inputValue('#p-name'), 'Relaxed Tee');
    assert.strictEqual(await panel.isHidden('#use-chart'), true);
    /* the chart read lists body measurements only: the verdict, by the page's own brand */
    assert.strictEqual(await panel.textContent('#measure-text'), 'Harbor & Main lists body measurements rather than actual garment dimensions, so Fynd can’t verify a garment-to-garment size match here.');
    shot('07-body-only');
  });

  await test('a page on another site: access doesn’t carry over, and the panel says to click Fynd — with technical details kept', async () => {
    await shop.goto(otherSite('/shop/no-chart.html'));
    await tabSettled('another site');
    await panel.click('#measure-reread');
    await view('problem');
    assert.strictEqual(await panel.textContent('#problem-title'), 'Click Fynd to read this page');
    assert.match(await panel.textContent('#problem-diag'), /"kind": "no-access"/);
    shot('08-other-site');
  });

  await test('a click on Fynd there: the product read, its sizes listed, no chart — and the measurements can be entered by hand', async () => {
    await clickFynd();
    await view('measure');
    assert.strictEqual(await panel.inputValue('#p-name'), 'Pocket Tee');
    assert.match(await panel.textContent('#measure-text'), /^Fynd couldn’t identify an accessible size chart on this product page\./);
    assert.strictEqual(await panel.isHidden('#manual-entry'), false);
    shot('09-no-chart');
  });

  await test('a page Chrome won’t let any extension read: an explanation, not an empty panel', async () => {
    await shop.goto('chrome://version');
    await tabSettled('chrome://version');
    await clickFynd();
    await view('problem');
    assert.strictEqual(await panel.textContent('#problem-title'), 'Chrome doesn’t let extensions read this page');
    shot('10-restricted');
  });

  await test('signed out of Fynd: nothing blocked — the panel asks for a garment you own, kept in this browser, with a link to sign in for the profile’s', async () => {
    await context.clearCookies();
    await shop.goto(local('/shop/tee.html'));
    await tabSettled('tee again');
    /* the guide closed again on a fresh page: Fynd opens it for this click, and the chart is read */
    await clickFynd();
    await view('review', 20000);
    assert.strictEqual(await shop.evaluate(() => document.getElementById('guide').open), true);
    await panel.check('#review-confirm');
    await panel.check('#review-check-confirm');
    await panel.waitForSelector('#ref-editor:not([hidden])', { timeout: 10000 });
    assert.strictEqual(await panel.getAttribute('#reference-links a', 'href'), `${API}/account.html`);
    assert.strictEqual(await panel.$$eval('input[name="reference"]', (ns) => ns.length), 0);
    assert.strictEqual(await panel.isDisabled('#compare'), true, 'no garment, no comparison');
    shot('11-signed-out');
  });

  console.log('\none real click, compared on its own');

  /* The shopper's hoodie, kept in this browser: test-fit-panel-browser.js's HOODIE (Owned Brand, size L, set-in),
     with the centre-back sleeve it is measured by there. Saved through the panel's own references.js, checked by the
     Fit Profile's rules. Beside variants-hoodie.html's chart, Fynd's handler compares chest, length and the
     centre-back sleeve (the seam-to-seam shoulder stays out, the product's construction unknown), and its decision is
     OK, size L. Nothing about the press is written here: only Fynd's toolbar button, clicked, makes one. */
  const HOODIE_KEPT = { favorite: 'perfect', anchor: { brand: 'Owned Brand', size: 'L', construction: 'set-in', measurements: { unit: 'cm', chestWidth: 58, bodyLength: 68, shoulderWidth: 50, sleeveLength: 62 }, alternates: [{ dimension: 'sleeveLength', value: 84 }] } };
  /* counted where Fynd's API receives them (serveApi), never in the panel */
  const comparisons = () => apiHits.filter((h) => h.method === 'POST' && h.path === '/api/size-recommendation?compare=1&candidate=1');
  const calls = (since) => apiHits.slice(since).filter((h) => h.method !== 'OPTIONS').map((h) => [h.method, h.path, h.status]);
  /* every page Chrome has open: a Fynd website tab would be one on Fynd's own origin */
  const pageTargets = async () => (await (await fetch(`http://127.0.0.1:${debug}/json/list`)).json()).filter((t) => t.type === 'page').map((t) => t.url);
  /* the shopper's presses of Compare, counted (the test never presses it): the comparison must come without one */
  const compareClicks = () => panel.evaluate(() => window.fyndTestCompareClicks || 0);

  await test('one real click on a page whose garment chart Fynd reads on its own: the panel compares with the saved hoodie by itself — one request reaches Fynd’s API, size L is shown in the panel beside “Owned Brand hoodie, size L”, with no Compare press and no Fynd tab', async () => {
    const saved = await panel.evaluate((g) => window.FyndReferences.save(chrome.storage.local, 'hoodies', g).then((r) => ({ ok: r.ok, errors: r.errors })), HOODIE_KEPT);
    assert.deepStrictEqual(saved, { ok: true, errors: [] });
    await panel.evaluate(() => { window.fyndTestCompareClicks = 0; document.getElementById('compare').addEventListener('click', () => { window.fyndTestCompareClicks += 1; }); });
    await shop.goto(local('/shop/variants-hoodie.html'));
    await tabSettled('variants-hoodie');
    const since = apiHits.length;
    const pagesBefore = await pageTargets();
    await clickFynd();
    await view('results', 20000);
    assert.strictEqual(await panel.inputValue('#p-name'), 'Illustrative Heavyweight Hoodie');
    assert.strictEqual(await panel.textContent('#result-title'), 'The size that meets Fynd’s comparison criteria');
    assert.strictEqual(await panel.textContent('#result-size'), 'L');
    assert.deepStrictEqual(await panel.$$eval('#result-table tr[data-size]', (ns) => ns.map((r) => [r.dataset.size, r.dataset.pick || ''])), [['S', ''], ['M', ''], ['L', 'recommended'], ['XL', '']]);
    assert.match(await panel.textContent('#result-with'), /^Compared with your Owned Brand hoodie, size L, saved in this browser: its measurements went to Fynd for this comparison only, and aren’t kept there\. Fynd compared it automatically when you clicked Fynd/);
    assert.strictEqual(await panel.getAttribute('#result-with', 'data-auto'), 'true');
    /* a moment more: nothing else follows */
    await sleep(1500);
    /* at Fynd's API: the garments asked for (signed out: none on a profile), then the one comparison */
    assert.deepStrictEqual(calls(since), [['GET', '/api/fit-profile', 401], ['POST', '/api/size-recommendation?compare=1&candidate=1', 200]]);
    const sent = comparisons().slice(-1)[0];
    assert.strictEqual(sent.origin, `chrome-extension://${id}`);
    assert.deepStrictEqual(Object.keys(sent.body).sort(), ['chart', 'reference']);
    assert.deepStrictEqual([sent.body.chart.measures, sent.body.chart.unit, sent.body.chart.type, sent.body.chart.sizes.length, sent.body.chart.url], ['finished-garment', 'cm', 'hoodies', 4, 'https://shop.example.test/products/heavyweight-hoodie']);
    assert.deepStrictEqual([sent.body.reference.type, sent.body.reference.garment.anchor.brand, sent.body.reference.garment.anchor.size], ['hoodies', 'Owned Brand', 'L']);
    assert.strictEqual(await compareClicks(), 0, 'no Compare press');
    const pagesAfter = await pageTargets();
    assert.deepStrictEqual(pagesAfter.filter((u) => !pagesBefore.includes(u)), [], 'no new tab');
    assert.ok(!pagesAfter.some((u) => u.startsWith(API)), `a Fynd website tab: ${pagesAfter.join(', ')}`);
    shot('12-one-click-result');
  });

  await test('a second real click on the same page: exactly one more request, and the result drawn again for this click — never the last one left standing', async () => {
    const since = apiHits.length;
    const before = comparisons().length;
    /* what the last click drew, marked: only a new comparison draws the size again */
    await panel.evaluate(() => { document.getElementById('result-size').textContent = '(the last click’s result)'; });
    await clickFynd();
    await panel.waitForFunction(() => document.body.dataset.view === 'results' && document.getElementById('result-size').textContent === 'L', null, { timeout: 20000 })
      .catch(async (err) => { throw new Error(`no new result (${err.message.split('\n')[0]})\n        ${await diagnose('second-click')}`); });
    await sleep(1500);
    assert.strictEqual(comparisons().length - before, 1);
    assert.deepStrictEqual(calls(since), [['GET', '/api/fit-profile', 401], ['POST', '/api/size-recommendation?compare=1&candidate=1', 200]]);
    assert.strictEqual(await panel.getAttribute('#result-with', 'data-auto'), 'true');
    assert.strictEqual(await compareClicks(), 0, 'no Compare press');
    shot('13-second-click');
  });

  await test('then another product, clicked: its body chart is never compared — no request, and the hoodie’s result is gone', async () => {
    const before = comparisons().length;
    await shop.goto(local('/shop/body-only.html'));
    await tabSettled('body-only after the hoodie');
    await clickFynd();
    await view('measure');
    await sleep(1500);
    assert.strictEqual(await panel.inputValue('#p-name'), 'Relaxed Tee');
    assert.strictEqual(await panel.isHidden('#v-results'), true);
    assert.strictEqual(comparisons().length - before, 0);
    await panel.evaluate(() => chrome.storage.local.remove('fyndGuestGarments'));
    shot('14-other-product');
  });

  console.log('\ntwo Chrome windows, each with its own Fynd panel');

  /* Two windows side by side, each asked for 700 px (Chrome may keep one wider: see ready). xinput.py looks for Fynd's
     toolbar button in the right half of the screen only, so the window at the right edge is the one a click reaches;
     the windows swap places to click the other. Chrome moves a window, and draws a new one, in its own time (it maps a
     window seconds before it paints into it, as launch() says), so nothing is clicked after a fixed wait: Fynd's
     button is looked for until it is drawn inside the intended window's toolbar, at the same place twice running,
     and only then is it clicked — a real X11 click there, which is what makes Chrome fire action.onClicked.
     background.js's own record of each press (fyndPressed: the clicked tab and its window, as Chrome gives them to
     onClicked) then says which window the click was made in, and every click is checked against it. Each panel is
     told apart by a name the test gives it (window.fyndTestPanel), and each is checked to name its own window. */
  const HALF = 700;
  /* xinput.py looks for the button no lower than this below the top of the screen (its toolbar band) */
  const TOOLBAR = 110;
  const place = (windowId, left, width) => panel.evaluate(({ windowId, left, width }) => chrome.windows.update(windowId, { left, top: 0, width, height: 900 }), { windowId, left, width: width || HALF });
  const boundsOf = (windowId) => panel.evaluate((id) => chrome.windows.get(id).then((w) => ({ left: w.left, top: w.top, width: w.width, height: w.height }), () => null), windowId);
  const keptPress = () => panel.evaluate(async () => (await chrome.storage.session.get('fyndPressed')).fyndPressed || null);
  const tabReady = async (tabId, label) => {
    const until = Date.now() + 15000;
    let calm = 0;
    let last = null;
    while (Date.now() < until) {
      last = await panel.evaluate((id) => chrome.tabs.get(id).then((t) => t.status, () => null), tabId);
      calm = last === 'complete' ? calm + 1 : 0;
      if (calm >= 2) return;
      await sleep(100);
    }
    throw new Error(`the tab never finished loading ${label} (Chrome says: ${last})`);
  };
  const win = { A: null, B: null };
  const tab = { A: null, B: null };
  let panelB = null;
  const requestsB = [];
  /* the last press each window's click made, as background.js recorded it */
  const pressOf = { A: null, B: null };
  /* why the two windows and their panels couldn't be set up: every scenario then fails saying so — as not run because
     of the setup, never as a failure of its own, and never on a missing panel */
  let setupFailed = 'the two-window setup didn’t run';
  const guard = () => { if (setupFailed) throw new Error(`not run: the two-window setup failed (${setupFailed})`); };
  /* the screen's own width, as xinput.py sees it (the Xvfb screen launch starts) */
  let SCREEN = 0;
  try { SCREEN = Number((/^(\d+)x\d+/.exec(xinput(display, 'describe')) || [])[1]) || 0; } catch (err) { SCREEN = 0; }
  /* Window `which` at the screen's right edge and the other at its left edge, each asked for HALF wide. Chrome keeps a
     window no narrower than its own minimum: in CI run 52814507936, window A, its side panel open, stayed 784 px wide
     when asked for 700, so its right edge was at 784, not 700. So nothing here assumes the width asked for. The window
     to click is put flush with the screen's right edge at whatever width Chrome gives it, which keeps its Fynd button
     (149 px in from its right edge in that run) inside the right half xinput.py searches; the other goes to the left
     edge. A button found counts only inside the window to click's toolbar and right of the other window's right edge
     (never the other window's own button, nor a part of the window to click that the other covers), and only at the
     same place on two looks running. */
  const ready = async (which) => {
    const other = which === 'A' ? 'B' : 'A';
    if (!SCREEN) throw new Error(`window placement failed: the screen’s width couldn’t be read (${xinput(display, 'describe')})`);
    await place(win[other], 0, HALF);
    await place(win[which], SCREEN - HALF, HALF);
    const until = Date.now() + 20000;
    /* how far it got, for the failure: placed as asked, the button found inside the window, the button found steady */
    let placedOnce = false;
    let insideOnce = false;
    const insideAt = [];
    let last = null;
    let seen = 'nothing looked for';
    let bounds = null;
    let otherBounds = null;
    while (Date.now() < until) {
      bounds = await boundsOf(win[which]);
      otherBounds = await boundsOf(win[other]);
      if (!bounds || !otherBounds) { last = null; await sleep(250); continue; }
      /* not flush with the right edge (wider than asked, or not moved yet): put it there, at the width Chrome gives it */
      if (Math.abs(bounds.left + bounds.width - SCREEN) > 8) { await place(win[which], SCREEN - bounds.width, bounds.width); last = null; await sleep(250); continue; }
      if (Math.abs(otherBounds.left) > 8) { await place(win[other], 0, HALF); last = null; await sleep(250); continue; }
      placedOnce = true;
      let found = 'none';
      try { found = xinput(display, 'find'); } catch (err) { found = String(err.stdout || '').trim() || 'none'; }
      const m = /^(\d+) (\d+)$/.exec(found);
      const x = m ? Number(m[1]) : null;
      const y = m ? Number(m[2]) : null;
      const inside = m !== null && x >= Math.max(bounds.left, otherBounds.left + otherBounds.width) && x < bounds.left + bounds.width && y >= bounds.top && y < bounds.top + TOOLBAR;
      if (inside) { insideOnce = true; insideAt.push(found); }
      if (inside && found === last) return { x, y };
      last = inside ? found : null;
      seen = found;
      await sleep(250);
    }
    const where = `window ${which}: ${JSON.stringify(bounds)}; window ${other}: ${JSON.stringify(otherBounds)}; screen ${SCREEN} px wide; last found: ${seen}; screen: ${shot(`no-button-${which}-${Date.now()}`)}`;
    if (!placedOnce) throw new Error(`window placement failed: window ${which} never sat flush with the screen’s right edge with window ${other} at its left edge (${where})`);
    if (!insideOnce) throw new Error(`icon location failed: Fynd’s button was never found inside window ${which}’s toolbar, right of window ${other} (${where})`);
    throw new Error(`icon stability failed: Fynd’s button was found inside window ${which}’s toolbar (${insideAt.slice(-6).join(', ')}) but never at the same place twice running (${where})`);
  };
  /* one real click there, and background.js's record that the press reached Fynd — made in that window */
  const clickAt = async (which, at) => {
    const before = await pressedAt();
    xinput(display, 'click', String(at.x), String(at.y));
    const until = Date.now() + 10000;
    let got = await keptPress();
    while ((!got || got.at <= before) && Date.now() < until) { await sleep(100); got = await keptPress(); }
    if (!got || got.at <= before) throw new Error(`Fynd never received the click at ${at.x} ${at.y} in window ${which}\n        ${await diagnose(`click-${which}`)}`);
    if (got.windowId !== win[which]) throw new Error(`the click was made in window ${got.windowId}, not window ${which} (${win[which]}) (screen: ${shot(`wrong-window-${Date.now()}`)})`);
    pressOf[which] = got;
    return got;
  };
  const clickIn = async (which) => clickAt(which, await ready(which));
  /* the second window's panel: the side panel page that isn't the first's */
  const findPanelB = async () => {
    for (let i = 0; i < 40; i++) {
      const again = await chromium.connectOverCDP(`http://127.0.0.1:${debug}`);
      for (const p of again.contexts()[0].pages()) {
        if (!p.url().startsWith(panelUrl)) continue;
        const name = await p.evaluate(() => window.fyndTestPanel || null).catch(() => 'gone');
        if (name === null) { await p.evaluate(() => { window.fyndTestPanel = 'B'; }); return p; }
      }
      await sleep(250);
    }
    throw new Error(`the second window’s side panel never opened\n        ${await diagnose('panel-b')}`);
  };
  const viewOf = (p) => p.evaluate(() => document.body.dataset.view);
  /* one comparison request, at Fynd's API: this page's chart, beside the shopper's hoodie */
  const comparedHoodie = (hit) => {
    assert.deepStrictEqual([hit.status, hit.origin, hit.body.chart.url, hit.body.chart.measures, hit.body.reference.type, hit.body.reference.garment.anchor.brand, hit.body.reference.garment.anchor.size],
      [200, `chrome-extension://${id}`, 'https://shop.example.test/products/heavyweight-hoodie', 'finished-garment', 'hoodies', 'Owned Brand', 'L']);
  };

  await test('two Chrome windows, each with its own Fynd side panel opened by a real click on its own toolbar: each panel names its own window; the second window’s panel reads its own page — the first’s reads nothing and asks Fynd nothing', async () => {
    let viewA;
    let asked;
    let since;
    try {
      assert.deepStrictEqual(await panel.evaluate((g) => window.FyndReferences.save(chrome.storage.local, 'hoodies', g).then((r) => r.ok), HOODIE_KEPT), true);
      await panel.evaluate(() => { window.fyndTestPanel = 'A'; });
      /* window A: the one the last click was made in, as background.js recorded it */
      const last = await keptPress();
      win.A = last.windowId;
      tab.A = last.tabId;
      const made = await panel.evaluate(({ url, left }) => chrome.windows.create({ url, left, top: 0, width: 700, height: 900, focused: true })
        .then((w) => (w.tabs && w.tabs[0] ? { win: w.id, tab: w.tabs[0].id } : chrome.tabs.query({ windowId: w.id }).then((ts) => ({ win: w.id, tab: ts[0].id })))), { url: local('/shop/no-chart.html'), left: HALF });
      win.B = made.win;
      tab.B = made.tab;
      assert.notStrictEqual(win.A, win.B);
      await tabReady(tab.B, 'in window B');
      await panel.evaluate(() => { document.getElementById('p-name').value = '(window A’s panel, untouched)'; });
      viewA = await viewOf(panel);
      asked = requests.length;
      since = apiHits.length;
      await clickIn('B');
      panelB = await findPanelB();
      panelB.on('request', (r) => { if (!/^(chrome-extension|data|blob):/.test(r.url())) requestsB.push(r.url()); });
      /* each panel in the window it is drawn in, as each says itself */
      const own = await Promise.all([panel, panelB].map((p) => p.evaluate(() => chrome.windows.getCurrent().then((w) => w.id))));
      assert.deepStrictEqual(own, [win.A, win.B], `the panels name windows ${own.join(' and ')}, not A (${win.A}) and B (${win.B})`);
      setupFailed = null;
    } catch (err) {
      setupFailed = String(err && err.message || err).split('\n')[0];
      throw err;
    }
    await panelB.waitForFunction(() => document.body.dataset.view === 'measure', null, { timeout: 15000 });
    assert.strictEqual(await panelB.inputValue('#p-name'), 'Pocket Tee');
    await sleep(1500);
    assert.deepStrictEqual([await panel.inputValue('#p-name'), await viewOf(panel)], ['(window A’s panel, untouched)', viewA], 'window A’s panel never read window B’s page');
    assert.strictEqual(requests.length, asked, 'window A’s panel asked nothing');
    /* a page with no chart: only the shopper's garments asked for (signed out: none on a profile), never a comparison */
    assert.deepStrictEqual(calls(since), [['GET', '/api/fit-profile', 401]], 'a page with no chart: only the garments asked for');
    shot('15-two-windows');
  });

  await test('scenario A — a real click in window A, both panels open: window A’s panel compares once, size L beside the saved hoodie; window B’s panel reads nothing and sends nothing', async () => {
    guard();
    await shop.goto(local('/shop/variants-hoodie.html'));
    await tabReady(tab.A, 'variants-hoodie in window A');
    await panelB.evaluate(() => { document.getElementById('p-name').value = '(window B’s panel, untouched)'; });
    const viewB = await viewOf(panelB);
    const askedB = requestsB.length;
    const before = comparisons().length;
    const since = apiHits.length;
    await clickIn('A');
    await view('results', 20000);
    assert.strictEqual(await panel.textContent('#result-size'), 'L');
    assert.match(await panel.textContent('#result-with'), /^Compared with your Owned Brand hoodie, size L, saved in this browser.*Fynd compared it automatically when you clicked Fynd/);
    await sleep(1500);
    assert.deepStrictEqual(calls(since), [['GET', '/api/fit-profile', 401], ['POST', '/api/size-recommendation?compare=1&candidate=1', 200]]);
    assert.strictEqual(comparisons().length - before, 1, 'one click, one comparison');
    comparedHoodie(comparisons().slice(-1)[0]);
    assert.deepStrictEqual([await panelB.inputValue('#p-name'), await viewOf(panelB)], ['(window B’s panel, untouched)', viewB], 'window B’s panel never read the page');
    assert.strictEqual(requestsB.length, askedB, 'window B’s panel asked nothing');
    assert.strictEqual(await compareClicks(), 0, 'no Compare press');
    shot('16-scenario-a');
  });

  await test('scenario B — a real click in window B: window B’s panel compares once, size L; window A’s result stands untouched and it asks nothing', async () => {
    guard();
    pressOf.B = null;
    await panel.evaluate((args) => chrome.tabs.update(args.tab, { url: args.url }), { tab: tab.B, url: local('/shop/variants-hoodie.html') });
    await tabReady(tab.B, 'variants-hoodie in window B');
    await panel.evaluate(() => { document.getElementById('result-size').textContent = '(window A’s result, untouched)'; });
    const asked = requests.length;
    const before = comparisons().length;
    const since = apiHits.length;
    await clickIn('B');
    await panelB.waitForFunction(() => document.body.dataset.view === 'results' && document.getElementById('result-size').textContent === 'L', null, { timeout: 20000 })
      .catch(async (err) => { throw new Error(`window B’s panel showed no result (${err.message.split('\n')[0]})\n        ${await diagnose('scenario-b')}`); });
    assert.match(await panelB.textContent('#result-with'), /^Compared with your Owned Brand hoodie, size L, saved in this browser.*Fynd compared it automatically/);
    await sleep(1500);
    assert.deepStrictEqual(calls(since), [['GET', '/api/fit-profile', 401], ['POST', '/api/size-recommendation?compare=1&candidate=1', 200]]);
    assert.strictEqual(comparisons().length - before, 1, 'one click, one comparison');
    comparedHoodie(comparisons().slice(-1)[0]);
    assert.deepStrictEqual([await panel.textContent('#result-size'), await viewOf(panel)], ['(window A’s result, untouched)', 'results'], 'window A’s panel untouched');
    assert.strictEqual(requests.length, asked, 'window A’s panel asked nothing');
    shot('17-scenario-b');
  });

  await test('scenario C — window B’s press delivered a second time, exactly as background.js sent it: window B’s panel reads its page again and compares nothing, the press record stays as it was, and the same message heard in window A is ignored there', async () => {
    guard();
    if (!pressOf.B) throw new Error('scenario B’s click in window B never reached Fynd, so there is no window B press to deliver again');
    /* the press to deliver again: the one scenario B's click made, as background.js recorded it */
    const kept = await keptPress();
    assert.deepStrictEqual([kept.id, kept.windowId, kept.tabId], [pressOf.B.id, win.B, tab.B], 'the last press is scenario B’s click in window B');
    const message = { type: 'fynd:read', tabId: kept.tabId, windowId: kept.windowId, pressId: kept.id };
    const before = comparisons().length;
    const since = apiHits.length;
    const asked = requests.length;
    /* Chrome sends a press once; a second delivery is the same message sent again. A page never hears its own
       message, so window A's panel sends it, and every other page of the extension hears it: window B's panel */
    await panelB.evaluate(() => { document.getElementById('p-name').value = '(before the second delivery)'; });
    await panel.evaluate((m) => chrome.runtime.sendMessage(m).catch(() => null), message);
    await panelB.waitForFunction(() => document.getElementById('p-name').value === 'Illustrative Heavyweight Hoodie', null, { timeout: 15000 });
    await panelB.waitForFunction(() => document.body.dataset.view === 'review', null, { timeout: 15000 });
    await sleep(1500);
    assert.strictEqual(comparisons().length - before, 0, 'the same press, delivered again, compares nothing');
    assert.deepStrictEqual(calls(since), [['GET', '/api/fit-profile', 401]], 'only the garments asked for again');
    assert.strictEqual(await panelB.isDisabled('#compare'), false, 'Compare is the shopper’s to press');
    /* and sent from window B's panel, heard by window A's: a press made in window B, never window A's */
    await panel.evaluate(() => { document.getElementById('p-name').value = '(window A’s panel, untouched)'; });
    await panelB.evaluate((m) => chrome.runtime.sendMessage(m).catch(() => null), message);
    await sleep(2000);
    assert.deepStrictEqual([await panel.inputValue('#p-name'), await panel.textContent('#result-size')], ['(window A’s panel, untouched)', '(window A’s result, untouched)']);
    assert.strictEqual(requests.length, asked, 'window A’s panel asked nothing');
    assert.strictEqual(comparisons().length - before, 0);
    /* delivering it again changed nothing about the press itself */
    assert.deepStrictEqual(await keptPress(), kept, 'the press record is unchanged');
    shot('18-scenario-c');
  });

  await test('scenario D — two real clicks in quick succession in window B: at most one comparison per click, every one of this page beside the saved hoodie, and the result left standing is the latest, never replaced by an older answer', async () => {
    guard();
    await panelB.evaluate(() => { document.getElementById('result-size').textContent = '(before these clicks)'; });
    const before = comparisons().length;
    const asked = requests.length;
    const at = await ready('B');
    const first = await clickAt('B', at);
    const second = await clickAt('B', at);
    assert.notStrictEqual(first.id, second.id, 'two presses, each its own');
    await panelB.waitForFunction(() => document.body.dataset.view === 'results' && document.getElementById('result-size').textContent === 'L', null, { timeout: 20000 })
      .catch(async (err) => { throw new Error(`no result after two clicks (${err.message.split('\n')[0]})\n        ${await diagnose('scenario-d')}`); });
    /* long enough for any answer to the first click to arrive: it must not replace the result */
    await sleep(3000);
    const made = comparisons().slice(before);
    assert.ok(made.length >= 1 && made.length <= 2, `two clicks made ${made.length} comparisons`);
    made.forEach(comparedHoodie);
    assert.deepStrictEqual([await viewOf(panelB), await panelB.textContent('#result-size'), await panelB.getAttribute('#result-with', 'data-auto')], ['results', 'L', 'true']);
    assert.strictEqual(requests.length, asked, 'window A’s panel asked nothing');
    assert.strictEqual(await panel.textContent('#result-size'), '(window A’s result, untouched)');
    shot('19-scenario-d');
  });

  await test('scenario D — a product switch in window A, clicked: its body chart is never compared and the hoodie’s result is gone there; window B’s result stands', async () => {
    guard();
    await shop.goto(local('/shop/body-only.html'));
    await tabReady(tab.A, 'body-only in window A');
    const before = comparisons().length;
    const askedB = requestsB.length;
    await clickIn('A');
    await view('measure');
    await sleep(1500);
    assert.strictEqual(await panel.inputValue('#p-name'), 'Relaxed Tee');
    assert.strictEqual(await panel.isHidden('#v-results'), true);
    assert.strictEqual(comparisons().length - before, 0);
    assert.deepStrictEqual([await viewOf(panelB), await panelB.textContent('#result-size')], ['results', 'L'], 'window B’s result stands');
    assert.strictEqual(requestsB.length, askedB, 'window B’s panel asked nothing');
    shot('20-switch');
  });

  /* back to one window, as the rest of the run expects, whatever happened above */
  await panel.evaluate(() => chrome.storage.local.remove('fyndGuestGarments')).catch(() => {});
  if (win.B) await panel.evaluate((w) => chrome.windows.remove(w), win.B).catch(() => {});
  if (win.A) await place(win.A, 0, 1400).catch(() => {});

  await test('the panel asked nothing of any host but Fynd’s API, and nothing failed in the console', async () => {
    const off = requests.filter((u) => !u.startsWith(`${API}/api/fit-profile`) && u !== `${API}/api/account` && !u.startsWith(`${API}/api/size-recommendation?compare=1&candidate=1`) && u !== `${API}/api/size-recommendation?metrics=1`);
    assert.deepStrictEqual(off, [], `the panel made other requests: ${off.join(', ')}`);
    assert.ok(requests.length >= 3);
    assert.deepStrictEqual(errors.filter((e) => !/Receiving end does not exist|401 \(Unauthorized\)/.test(e)), []);
  });

  await browser.close().catch(() => {});
  proc.kill();
  xvfb.kill();
  server.close();
  apiServer.close();
  console.log(`\nscreenshots: ${SHOTS}`);
  console.log('These pages are invented and served from this machine, and Fynd’s API answers here under its production name: this shows the extension’s own workflow in a real Chrome, not compatibility with any real retailer or the live deployment.');
  console.log(`\n${passed} passed, ${failures.length} failed`);
  process.exit(failures.length ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
