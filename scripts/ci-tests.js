#!/usr/bin/env node
/* =========================================================
   Fynd — the offline test suites CI runs

   The lists below are the whole of what .github/workflows/ci.yml
   checks. Every suite on them is offline and needs no key:

     * each one stubs its own network, and scripts/ci-offline.js
       refuses any connection off this machine — a suite that tries
       one fails, even if it handled the refusal
     * each one is started with a clean environment (ENV_PASSED
       below), so a key, a Redis URL or a PRODUCT_SOURCE in the shell
       that runs this never reaches a test; the suites set the
       stand-ins they need themselves

   A suite counts as passed only when it exits 0 AND prints its own
   "N passed, 0 failed" with nothing skipped. A suite that skips
   itself ("Chromium could not launch here — skipping interface
   tests.") exits 0 and prints no count: here that is a failure,
   never a pass.

   Every scripts/test-*.js has to be named below — in a group, or in
   NOT_RUN with the reason — so a new suite never goes unrun without
   anyone deciding it should.

   Usage:
     node scripts/ci-tests.js                 the required suites, all three groups
     node scripts/ci-tests.js node            no browser needed: npm ci, and ffmpeg on
                                                the PATH (test-demo-film unpacks the
                                                recorded session with it)
     node scripts/ci-tests.js browser         needs Playwright's Chromium:
                                                npm ci && npx playwright install chromium
                                                (or CHROME_PATH and PLAYWRIGHT_PATH naming others)
     node scripts/ci-tests.js browser-shard N one of BROWSER_SHARDS (1-6): part of the browser
                                                group, as CI runs it on its own runner; the
                                                same needs, checks and verdict as "browser"
     node scripts/ci-tests.js shards          only checks the shards: every browser suite in
                                                exactly one, and .github/workflows/ci.yml
                                                running exactly these shards; no suite runs
                                                (that check runs first on every invocation, so
                                                each needs the workflow file in the checkout)
     node scripts/ci-tests.js real-chrome     a visible Chromium on a virtual display, clicked
                                                with real X11 input: the browser group's needs,
                                                plus Xvfb, ImageMagick and python3 with
                                                python-xlib and Pillow
     sudo node scripts/ci-tests.js sftp       the SFTP integration: root, and openssh-server,
                                                for a throwaway server and account it removes
                                                again (not part of "required", which needs no root)
     node scripts/ci-tests.js known-failing   NOT_RUN's failing suites, on their own;
                                                CI runs this where it cannot fail the check
   ========================================================= */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const REPO = path.join(__dirname, '..');

const GROUPS = {
  node: [
    ['test-pipeline', 'intent, mapping, the verification gate, and the JSON /api/search returns; probe and route link shapes'],
    ['test-deadline', 'the request clock, offer lookups past their cap, the deadline race, probe vs /api/search parity'],
    ['test-messy', 'misspelt, slang, negative and conversational requests'],
    ['test-concepts', 'descriptive requests: what they mean, and what must not change'],
    ['test-reading', "the model's reading held to the shopper's words"],
    ['test-gemini', 'the interpreters (/api/interpret), and what did not change'],
    ['test-search', "the page's own reader and catalogue ranking, when no interpreter answers"],
    ['test-bench-messy-live', "the benchmark's requests and grading, through the real handlers on stand-ins"],
    ['test-cache', 'the search and offer caches, and what they may not change'],
    ['test-search-pages', "product discovery past Fynd's own five products: different requests reach the source, Load more fetches the source's next page through a server-held cursor (single use, tied to who paid, five pages at most), nothing repeats across pages, endings and failures, a new search metered once and Load more not, no fit-analysis or AI allowance touched; a listing kept as the garment owned brings no measurements — only the exact checked product, or the shopper's own"],
    ['test-brand-stores', "Find Fit step 2's Find & grab link: one brand recognised or none chosen (two brands, everyday words, misspellings), links only to confirmed search addresses with the words encoded as typed, home pages said as visits, and Google Shopping's own product search for any words from a fixed address"],
    ['test-product-preview', "a link's product preview, the same in Find Fit steps 1 and 2: Open Graph and JSON-LD read in their stated order, a URL's title with ids dropped, no brand from a retailer or a guess, unsafe images refused, the page read only where page-access.js permits (refused, 403, 429 and network errors answer from the address with nothing else tried), the chart lookup's own response carrying it, and one request per link"],
    ['test-serper', 'the Serper fallback and its links'],
    ['test-serpapi', 'the SerpApi adapter, its links and its costs'],
    ['test-live-organic', "the Serper fallback end to end: organic results, read off the retailers' own pages"],
    ['test-auth', 'accounts, sessions, tokens, OAuth'],
    ['test-stripe', 'payments and subscriptions'],
    ['test-fit-profile', 'the shopper fit profile: its schema, units, and who may read or change it'],
    ['test-sizing', 'sizing records, the size engine, /api/size-recommendation and fit feedback'],
    ['test-intake', "shared-chart intake on a Redis stand-in and the memory driver: the store's exact-string and ownership-checked calls, activation gates, trusted client IP, server-only fields, body charts kept body charts, limits and Retry-After, reservation fencing at every pointer and the commit, delayed and lost writes, collisions, timeout recovery, expiries, the reviewer's window and cleanup"],
    ['test-measurement-methods', 'measurements compared only when genuinely comparable: the canonical method registry, every method pair, saved reference methods and their migration, labels never garments, no body fallback, per-dimension statuses, unchanged rankings'],
    ['test-chart-paste', 'Paste Size Chart: a chart the shopper pasted, read by the shared table labelling only (garment, body or not stated; methods only as its headings say; the unit the chart’s own, or the shopper’s only where it gives none), never verified — and the existing engine alone compares it, as the shopper’s own numbers'],
    ['test-body-guide', 'the five records’ whole body-size guides (Nike Gender Neutral and Men’s Tops, Carhartt men’s body chart): exact published values and sources, chest agreeing with each record, sizes not sold left out, the validator’s refusals — display only, never compared, never verified'],
    ['test-body-chest-lookup', 'the body-chart chest lookup on Find Fit: only a body chart’s published body-chest ranges, inches and centimetres, every size when ranges overlap, none outside or between them, single values and malformed charts never matched, only the fit profile’s own body chest — informational, never the comparison engine'],
    ['test-find-fit-manual', 'Find Fit with the item entered by hand: the shared reader, unit conversion, methods from the registry, a shopper-entered item compared by the existing rules — OK, NO_MATCH, INSUFFICIENT_DATA — and its route'],
    ['test-body-estimate', 'a body-size estimate from the garment owned, by its exact product and label: no approved record today so none made, the engine’s existing body-chart and body-plus-ease methods held to the decision, only the exact product’s record read, only the body chest, every refusal, the garment comparison untouched, the route and ?check=1'],
    ['test-preliminary', 'the preliminary estimate from store charts nobody has checked: never a decision of OK and never called verified, approved records unchanged, only eligible records and measurements, exact product and size, three measurements with the chest, no body chart against a garment chart, one size checked by targetSize, nothing a request can switch on'],
    ['test-fit-decision', 'the fit decision policy: OK, INSUFFICIENT_DATA or NO_MATCH with reason codes — out-of-range shoppers, missing and incompatible measurements, unverified data, conflicts, category requirements'],
    ['test-sizing-cross-brand', 'the size engine on UNIQLO records and an illustrative Everlane fixture: provenance, signed differences, units, methods, trade-offs, unverified data'],
    ['test-page-access', 'which retailer pages the sizing reader may fetch: reviewed terms, then robots.txt, and nothing otherwise; every redirect checked before it is followed (scheme, no downgrade, the destination’s own permission), robots.txt redirects included, within their limits'],
    ['test-evidence-extract', 'reading a local evidence capture, deterministically: identity and every Product ID, construction words only as stated, each chart’s cells and values through Fynd’s own parser, body ranges, methods only as the chart states them (else not-stated), the unit and its evidence, files re-hashed first, an AI proposal checked and never trusted for a value'],
    ['test-evidence-compare', 'an extraction beside its sizing record: all 40 cells, title, code and Product IDs, sizes, headings, stated vs not-stated methods, construction, inch vs centimetre rounding, missing evidence, a blank independent review form; outputs outside the repository, nothing changed or verified'],
    ['test-garment-families', 'garment families: tops, outerwear and bottoms by their own measurements, never footwear — upper-body subtypes on the tops’ rule and bands (a layering line, words only), lower-body pairs their real differences and no size while no tolerance is set, never a reference of another family; saved garments and registry-1 methods as before'],
    ['test-fit-anchor', 'the Fit Anchor comparison: units, methods, broken charts, categories, fit preferences, outcomes and confidence'],
    ['test-extension', 'the browser extension: its permissions (Fynd’s API the one host), its one route to the network, its copies of the shared sizing code, and the chart payload it hands to Find Fit'],
    ['test-fit-metrics', 'the anonymous product counters: only named events from a fixed list and two numbers, kept as daily totals, nothing identifying stored, anything else refused, paced per address'],
    ['test-chart-ai', 'the AI-assisted chart reading offline, Gemini SCRIPTED (a check of Fynd’s validation, not a measurement of any model): regressions for the merged-heading and injected-unit misreadings, no wrong automatic reading, fast path vs AI path, grounding in the chart’s own words, every value from the page’s own cells, evidence checked against the page, units never inferred, body charts never the garment’s, prompt injection, malformed answers, provider failures, caching, sign-in, rate limit and AI allowance — and a confirmed reading through the existing engine'],
    ['test-extension-extract', 'the extension’s reading and its one request: product, columns, methods only as stated, values, body against garment, corrections and provenance; every size compared in one request by the existing engine, saved garments by session, 401/404/429, the extension’s CORS origin, and api.js failures'],
    ['test-size-eval', 'the size engine against hand-worked expectations from published charts'],
    ['test-catalog-audit', 'the catalogue audit: every card proved from its row'],
    ['test-rakuten-preflight', "the Rakuten SFTP preflight (every setting, no credential printed) and a feed sample through the sync's own import"],
    ['test-catalog-suggest', 'every brand Fynd holds sizing records of, listed from those records only (each brand and market once, coverage counted, never the full range, sizing as unverified as it was), and Find Fit’s suggestions ranked together across brands and sources: exact codes first, each product once, readiness only between equals, the same words the same list'],
    ['test-merchant-catalog', "a merchant's own catalogue: config, CSV, JSON, Shopify CSV (both column layouts) and Merchant Center XML import (DTDs and entities refused), licensed fields, validation and duplicates, the authorization's dates and its withdrawal, the declared format, the dry run's report and --write, Find Fit's search over it, sizing apart from listing, and that no test product can reach customers"],
    ['test-catalog-unified', "one search across every brand (?catalog=1): each brand's answer exactly its own, the 16 products origin/main 9efbaccc listed all still listed and found, Find Fit's suggestions identical in one request instead of one per brand, a page two merchants list sent once, a merchant with no catalogue taking nothing, a merchant's product never comparable"],
    ['test-catalog-feed',"a brand's authorized catalogue: feed import, sync, the API fetch, search, filters, pages, staleness, and each product's sizing by its exact code"],
    ['test-demo-audio', "the landing demo's sound: loudness, ducking, captions"],
    ['test-demo-film', "the landing demo film: length, order, every store frame real"]
  ],
  browser: [
    ['test-ui', 'the interface: the search box, its progress and allowance, palette, contrast, pricing and account pages'],
    ['test-e2e', 'the whole sign-in flow in a real browser, against the real handlers'],
    ['test-fit-panel-browser', "the extension's Fit panel in Chromium against Fynd's real handlers: product, charts (garment, body, unlabelled, none), review and corrections, saved garments, one batch comparison, each failure — signed out, none saved, 401, 400, 429, 5xx, timeout — and the AI-assisted chart reading (Gemini scripted): fast path, suggestions to confirm, unavailable, skipped"],
    ['test-extension-browser', 'the unpacked browser extension in Chromium, on fixture pages, handing its charts to Find Fit'],
    ['test-onpage-button', "the on-page Check Fit with Fynd button on UNIQLO in Chromium (invented pages answered at UNIQLO's and Zara's addresses): nothing registered without the optional permission; with it, one button on a product page only, none elsewhere, still one when run again or after UNIQLO's own navigation; UNIQLO's own moves between products without a reload (pushState, replaceState, Back, Forward, the page redrawn — an invented router over the reconstructed E493507 and E450544 pages): the button follows, every click reads the product shown then, a page still drawing the last product is waited for, a late answer never replaces a newer product; knitwear, a jacket and pants shown with one blocker, their measurements folded, never compared; a real click opens the Fit panel for that tab, which reads that product and compares once; body sizes never compared; access taken back through chrome://extensions, and the worker stopped and started again by a click on a button left behind: no press kept, nothing read or compared, and a panel opened by it says access is off"],
    ['test-universal-check-fit', "the universal Check Fit with Fynd button in Chromium (invented pages at invented https addresses, and at Google's, YouTube's and Gmail's): clothing-product detection (five ways yes; home, listing, search, cart, checkout, non-clothing products, no sizes, no product data, blog, Google, YouTube, Gmail no); the extension with every https site optional and never granted (the opt-in shown, nothing asked before the press, a No leaves nothing registered), and held from install standing in for the shopper's yes (nothing on until Turn on; registered once; the open page shows one button without a reload; placement, keyboard, no button off product pages; late sizes; SPA moves never two; one real click opens the panel for that tab and compares once; a body chart never compared; taken back and given again on chrome://extensions; Turn off)"],
    ['test-evidence-capture', "the local evidence capture in Chromium on an invented shop under an injected test policy (DOMAINS stays empty; as deployed every retailer is refused): five states proved by tab, unit and every size; FyndSizing on every request; domain, robots.txt and redirect refusals with nothing fetched; artifacts hashed from their bytes, named by their hash, never overwritten; DOM snapshots typed as such; complete automated draft manifest entries; extraction with scripts disabled; comparison; nothing written in the repository, nothing verified — a fixture, not live verification"],
    ['test-uniqlo-capture', "the real collect.js and extract.js on a captured UNIQLO Size Guide (Product Size and Body Size tabs): every size and value, the methods its headings state and those left unresolved, the unit left to the shopper, body kept apart from garment, and one comparison on the server's engine against an invented reference — a fixture, not live verification"],
    ['test-cross-origin', 'the GitHub Pages copy calling the API across origins: preflights, cross-site cookies, logout, checkout (an open tab from before the move to Vercel)'],
    ['test-site-move-browser', 'the move from the GitHub Pages copy to Vercel in Chromium: all nine pages to the same path, query and fragment kept, no Pages entry in history, no move elsewhere; #guide, #fynd-chart= and #fynd-garment= still taken; the Step 1 garment carried and offered, used only after Continue, a product garment held until Fynd confirms its exact product and size, a late answer never over the shopper’s choice, nothing offered until the account and fit profile are known; the remembered garments a separate offer added without overwriting or choosing a default; what had no room said; malformed, oversized and crafted carries refused; an old open Pages tab still working; the carry in no request'],
    ['test-catalog-images', "the catalogue image extractor's gates, including its browser path"],
    ['test-catalog-prices', "the catalogue price extractor's gates: markup only confirms, the page's own data answers"],
    ['test-record-demo', "the demo recorder's tool paths and rules, and its retailer test in a browser"],
    ['test-catalog-browser', "Find Fit searching and paging an authorized catalogue in a browser, and a chosen product's page and Size Guide"],
    ['test-merchant-browser', "a merchant's own catalogue in Find Fit and on its product page in a browser: the brand menu, photos from its own host only, brand, colour and size filters, price order, and no size from a label"],
    ['test-catalog-rakuten',"UNIQLO's catalogue from a Rakuten Product Catalog file: reader, sync at catalogue scale, refresh, coverage, and the popup over it"],
    ['test-provider-unavailable', 'with no paid product source: OpenWeb Ninja never asked, no silent fallback, and what Find Fit and the Search page show'],
    ['test-chart-import-browser', 'a shopper-imported chart on Find Fit in Chromium against the real /api/size-recommendation: pasted into its box or anywhere on the page, compared at once as the shopper’s own numbers; body, unstated and unit-conflicting charts said so, never compared; Browse Size Guides offering the paste, unreviewed records still held; the extension’s chart labelled and compared only after the tick'],
    ['test-find-fit-search-browser', "Find Fit's search in Chromium against the real /api/search and /api/size-recommendation: the item asked for by its link alone, with no search competing — and step 01's zero-cost discovery for the garment owned: Fynd's catalog, the brand's own site and Google Shopping, Paste copied link into step 01's own link lookup, Use … without a link kept by its label in the schema's shape, no paid search, a checked record by its link compared and saved, 320/375/1280px"],
    ['test-find-fit-step2-browser', "Find Fit's step 2 in Chromium against the real /api/size-recommendation: exactly two cards directly under the garment it compares against (the launcher, How it works), six store shortcuts (UNIQLO, Zara, Abercrombie & Fitch, ASOS, Everlane, Ralph Lauren) opening each brand-stores.js home address in a new tab with the garment kept, three steps matching the extension's code, an extension status that claims nothing it can't check, no outdated or unsupported-store wording, Quick-Test Sample Items (hidden entirely while loading, with none ready and when the list can't be read; with an in-memory approval, the committed approvals untouched, one comparison and the engine's own size; a forged ready list compares nothing), the manual URL fallbacks gone, an item from the extension still arriving, desktop and 375px layout"],
    ['test-fit-states', "Find Fit's comparison states drawn by the real renderer from real engine answers: unsupported, body-only, methods, closest-mismatch, recommended, malformed"]
  ],
  /* root, and a local OpenSSH server: CI's "SFTP integration" job, as root */
  sftp: [
    ['test-rakuten-sftp', 'scripts/rakuten-sftp.sh against a real SFTP server and a new, uniquely named temporary account: host-key refusal before authentication, listing, whole and sampled fetches, and cleanup however the run ends']
  ],
  'real-chrome': [
    ['test-fit-panel-real-chrome', 'the Fit panel end to end in a visible Chrome: the extension as shipped, a real click on its toolbar button, a size guide opened and read, a saved garment from the Fynd API under its production name with the real session cookie, every size compared, other pages, errors, signed out — on invented shop pages']
  ]
};

/* The browser group, split for CI: each shard runs on its own runner (the
   "browser-shard" matrix in .github/workflows/ci.yml), so no runner carries
   every browser suite one after another. Every browser suite is in
   exactly one shard, and the workflow runs exactly these shards: checked on
   every run (shardProblems), so a suite can't drop out of CI by being left
   out of a shard or a shard out of the matrix. Within a shard, suites run in
   the browser group's own order. "browser" still runs them all. */
const BROWSER_SHARDS = {
  1: { label: 'core Find Fit', suites: ['test-find-fit-search-browser', 'test-find-fit-step2-browser', 'test-fit-states', 'test-fit-panel-browser', 'test-extension-browser'] },
  2: { label: 'interface', suites: ['test-ui'] },
  3: { label: 'end-to-end', suites: ['test-e2e'] },
  4: { label: 'catalogue', suites: ['test-catalog-images', 'test-catalog-prices', 'test-catalog-rakuten'] },
  5: { label: 'remaining browser suites', suites: ['test-evidence-capture', 'test-uniqlo-capture', 'test-onpage-button', 'test-universal-check-fit', 'test-cross-origin', 'test-site-move-browser', 'test-record-demo', 'test-catalog-browser', 'test-merchant-browser', 'test-provider-unavailable'] },
  /* on its own fresh runner: CI run #256 lost its runner (exit 143, MemAvailable 13.7 GB -> 259 MB)
     in this suite's last test, after shard 1's other suites had passed on the same machine */
  6: { label: 'chart import', suites: ['test-chart-import-browser'] }
};
const WORKFLOW = path.join(REPO, '.github', 'workflows', 'ci.yml');

/* Every other scripts/test-*.js, and why CI does not hold a pull request
   to it. */
const NOT_RUN = {};

/* What a suite inherits from the shell. Nothing else: no key, no store
   URL, no provider choice. */
const ENV_PASSED = ['PATH', 'HOME', 'TMPDIR', 'TMP', 'TEMP', 'LANG', 'LC_ALL', 'TZ', 'CI', 'GITHUB_ACTIONS',
  'CHROME_PATH', 'PLAYWRIGHT_PATH', 'PLAYWRIGHT_BROWSERS_PATH', 'FFMPEG_PATH', 'DISPLAY', 'XDG_RUNTIME_DIR', 'FYND_SHOTS'];

const SUITE_TIMEOUT_MS = 10 * 60 * 1000;
const COUNT = /(\d+) passed, (\d+) failed(?:, (\d+) skipped)?/g;
const ACTIONS = process.env.GITHUB_ACTIONS === 'true';

function unlisted() {
  const named = new Set(Object.values(GROUPS).flat().map(([name]) => name).concat(Object.keys(NOT_RUN)));
  return fs.readdirSync(__dirname)
    .filter((f) => /^test-.*\.js$/.test(f))
    .map((f) => f.replace(/\.js$/, ''))
    .filter((name) => !named.has(name));
}

/* What is wrong with the split, in words; [] when every browser suite is in
   exactly one shard and ci.yml's matrix runs exactly the shards above */
function shardProblems() {
  const problems = [];
  const browser = GROUPS.browser.map(([name]) => name);
  const where = new Map();
  for (const [shard, { suites }] of Object.entries(BROWSER_SHARDS)) {
    if (!suites.length) problems.push(`shard ${shard} has no suite`);
    for (const name of suites) {
      if (!browser.includes(name)) problems.push(`${name} (shard ${shard}) is not in the browser group`);
      if (where.has(name)) problems.push(`${name} is in shard ${where.get(name)} and in shard ${shard}`);
      else where.set(name, shard);
    }
  }
  for (const name of browser) if (!where.has(name)) problems.push(`${name} is in no browser shard`);
  /* the workflow side, read as text (no YAML parser here): its matrix lists "- shard: N" once per
     shard, nothing excludes one, and a run: line (not a comment) runs "browser-shard ${{ matrix.shard }}" */
  let workflow = null;
  try { workflow = fs.readFileSync(WORKFLOW, 'utf8'); } catch (err) { problems.push(`can't read ${path.relative(REPO, WORKFLOW)}`); }
  if (workflow !== null) {
    const listed = [...workflow.matchAll(/^\s*-\s*shard:\s*(\d+)\s*$/gm)].map((m) => m[1]);
    const wanted = Object.keys(BROWSER_SHARDS);
    const dup = listed.filter((x, i) => listed.indexOf(x) !== i);
    if (dup.length) problems.push(`ci.yml lists shard ${[...new Set(dup)].join(', ')} more than once`);
    for (const shard of wanted) if (!listed.includes(shard)) problems.push(`ci.yml's matrix doesn't run browser shard ${shard}`);
    for (const shard of listed) if (!wanted.includes(shard)) problems.push(`ci.yml's matrix runs shard ${shard}, which scripts/ci-tests.js doesn't define`);
    if (/^\s*exclude:/m.test(workflow)) problems.push('ci.yml has a matrix "exclude:", which could leave a browser shard unrun');
    if (!/^\s*run:\s*node scripts\/ci-tests\.js browser-shard \$\{\{ matrix\.shard \}\}\s*$/m.test(workflow)) problems.push('ci.yml has no step running "node scripts/ci-tests.js browser-shard ${{ matrix.shard }}"');
  }
  return problems;
}

/* Where the browser suites find Playwright and its Chromium when the
   shell does not say: the copy npm ci installed, and the browser
   npx playwright install put beside it. */
function browserPaths() {
  const found = {};
  try {
    found.PLAYWRIGHT_PATH = process.env.PLAYWRIGHT_PATH || path.dirname(require.resolve('playwright/package.json', { paths: [REPO] }));
    const chrome = process.env.CHROME_PATH || require(found.PLAYWRIGHT_PATH).chromium.executablePath();
    if (fs.existsSync(chrome)) found.CHROME_PATH = chrome;
  } catch (err) { /* not installed: the suites' own defaults, and a skip is a failure */ }
  return found;
}

/* Diagnostics on GitHub Actions: a suite's output is written to the log as it
   arrives (still kept whole for the verdict), so a run stopped mid-suite shows
   how far it got; and on a Linux runner, every 15 seconds, a line with the
   machine's free memory and swap (/proc/meminfo), this runner's own RSS, the
   cgroup's memory.current, memory.max and memory.events where they exist, and
   the largest Chromium processes by RSS (summed RSS counts shared pages once
   per process, so it overstates what they hold together).
   Neither changes what passes. */
const HEARTBEAT_MS = 15 * 1000;
const STREAM = ACTIONS;
const HEARTBEAT = ACTIONS && process.platform === 'linux';

/* "MemAvailable 1234 MB, SwapFree 0 MB" — or "n/a" for anything /proc can't say */
function memoryLine() {
  let info = '';
  try { info = fs.readFileSync('/proc/meminfo', 'utf8'); } catch (err) { info = ''; }
  const field = (key) => {
    const m = info.match(new RegExp(`^${key}:\\s+(\\d+)\\s*kB`, 'm'));
    return m ? `${Math.round(Number(m[1]) / 1024)} MB` : 'n/a';
  };
  let rss = 'n/a';
  try { rss = `${Math.round(process.memoryUsage().rss / (1024 * 1024))} MB`; } catch (err) { rss = 'n/a'; }
  return `MemAvailable ${field('MemAvailable')}, SwapFree ${field('SwapFree')}, runner RSS ${rss}; ${cgroupLine()}; ${chromiumLine()}`;
}

const readText = (file) => { try { return fs.readFileSync(file, 'utf8').trim(); } catch (err) { return null; } };
const mb = (bytes) => `${Math.round(Number(bytes) / (1024 * 1024))} MB`;

/* cgroup v2 memory: this process's own cgroup (from /proc/self/cgroup) when it has the
   files, else /sys/fs/cgroup itself; "n/a" for any file that isn't there */
function cgroupLine() {
  const own = (readText('/proc/self/cgroup') || '').split('\n').map((l) => l.match(/^0::(\/.*)$/)).find(Boolean);
  const dirs = [own && own[1] !== '/' ? path.join('/sys/fs/cgroup', own[1]) : null, '/sys/fs/cgroup'].filter(Boolean);
  const dir = dirs.find((d) => readText(path.join(d, 'memory.current')) !== null) || '/sys/fs/cgroup';
  const current = readText(path.join(dir, 'memory.current'));
  const max = readText(path.join(dir, 'memory.max'));
  const events = readText(path.join(dir, 'memory.events'));
  return `cgroup ${dir}: memory.current ${current === null ? 'n/a' : mb(current)}, ` +
    `memory.max ${max === null ? 'n/a' : (max === 'max' ? 'max' : mb(max))}, ` +
    `memory.events ${events === null ? 'n/a' : events.replace(/\s*\n\s*/g, ', ')}`;
}

/* the Chromium processes on the machine (chrome, chromium, headless_shell and their
   helpers), biggest RSS first: their count, total RSS, and the five largest with their type */
function chromiumLine() {
  let pids = [];
  try { pids = fs.readdirSync('/proc').filter((p) => /^\d+$/.test(p)); } catch (err) { return 'Chromium processes n/a'; }
  const found = [];
  for (const pid of pids) {
    const comm = readText(`/proc/${pid}/comm`);
    if (!comm || !/chrom|headless_shell/i.test(comm)) continue;
    const status = readText(`/proc/${pid}/status`) || '';
    const m = status.match(/^VmRSS:\s+(\d+)\s*kB/m);
    if (!m) continue;
    const cmd = (readText(`/proc/${pid}/cmdline`) || '').split('\0');
    const type = (cmd.find((a) => a.startsWith('--type=')) || '--type=browser').slice(7);
    found.push({ pid, comm, type, kb: Number(m[1]) });
  }
  if (!found.length) return 'Chromium processes: none';
  found.sort((a, b) => b.kb - a.kb);
  const total = found.reduce((sum, p) => sum + p.kb, 0);
  const top = found.slice(0, 5).map((p) => `${p.pid} ${p.comm}/${p.type} ${Math.round(p.kb / 1024)} MB`).join(', ');
  return `Chromium processes: ${found.length}, total RSS ${Math.round(total / 1024)} MB; largest: ${top}`;
}

function run(name, offlineLog) {
  const env = browserPaths();
  for (const key of ENV_PASSED) if (process.env[key] !== undefined) env[key] = process.env[key];
  env.NODE_OPTIONS = `--require ${path.join(__dirname, 'ci-offline.js')}`;
  env.FYND_OFFLINE_LOG = offlineLog;

  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(process.execPath, [path.join(__dirname, `${name}.js`)], { cwd: REPO, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    const take = (d) => {
      output += d;
      if (STREAM) process.stdout.write(d);
    };
    child.stdout.on('data', take);
    child.stderr.on('data', take);
    const beat = HEARTBEAT
      ? setInterval(() => { console.log(`[ci-tests] heartbeat ${name} ${new Date().toISOString()}: ${memoryLine()}`); }, HEARTBEAT_MS)
      : null;
    const timer = setTimeout(() => { take(`\n[ci-tests] killed after ${SUITE_TIMEOUT_MS / 1000}s\n`); child.kill('SIGKILL'); }, SUITE_TIMEOUT_MS);
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      if (beat) clearInterval(beat);
      resolve({ name, code, signal, output, seconds: (Date.now() - started) / 1000 });
    });
  });
}

/* passed only on exit 0, a count, nothing failed, nothing skipped, and
   no connection off this machine */
function verdict(result, offlineLog) {
  const counts = [...result.output.matchAll(COUNT)].pop();
  const refused = fs.existsSync(offlineLog) ? fs.readFileSync(offlineLog, 'utf8').trim() : '';
  const problems = [];
  if (result.code !== 0) problems.push(result.signal ? `killed (${result.signal})` : `exited ${result.code}`);
  if (!counts) problems.push('printed no "N passed, N failed" count — it did not run its tests');
  else {
    if (Number(counts[1]) === 0) problems.push('ran no tests');
    if (Number(counts[2]) > 0) problems.push(`${counts[2]} failed`);
    if (Number(counts[3]) > 0) problems.push(`${counts[3]} skipped`);
  }
  if (refused) problems.push(`tried to reach the network:\n${refused.replace(/^/gm, '      ')}`);
  return { counts: counts ? counts[0] : 'no count', problems };
}

async function runAll(names, label) {
  const results = [];
  for (const name of names) {
    const offlineLog = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'fynd-ci-')), 'refused.log');
    /* said before the suite runs, so if the run is stopped while a suite is running, the log
       shows which one, and since when (off Actions, its own output is held until it exits) */
    console.log(`[ci-tests] starting ${name} at ${new Date().toISOString()}`);
    /* on Actions the suite's output streams into this group as it runs (run() above), once */
    if (STREAM) console.log(`::group::${name}`);
    const result = await run(name, offlineLog);
    if (STREAM) {
      if (!result.output.endsWith('\n')) process.stdout.write('\n');
      console.log('::endgroup::');
    }
    const { counts, problems } = verdict(result, offlineLog);
    const ok = problems.length === 0;
    results.push({ name, ok, counts, problems, seconds: result.seconds });

    /* streamed output was already written as it came: never repeated */
    if (!STREAM && !ok) process.stdout.write(result.output);
    console.log(`${ok ? 'pass' : 'FAIL'}  ${name.padEnd(22)} ${counts.padEnd(32)} ${result.seconds.toFixed(1)}s`);
    for (const problem of problems) console.log(`      ${problem}`);
    if (!ok && ACTIONS) console.log(`::error title=${label}: ${name}::${problems.join('; ').replace(/\n\s*/g, ' ')}`);
  }
  return results;
}

function summarise(label, results) {
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${label}: ${results.length - failed.length} of ${results.length} suites passed` +
    (failed.length ? ` — failed: ${failed.map((r) => r.name).join(', ')}` : ''));
  if (process.env.GITHUB_STEP_SUMMARY) {
    const rows = results.map((r) => `| ${r.ok ? '✅' : '❌'} | \`${r.name}\` | ${r.counts} | ${r.seconds.toFixed(1)}s | ${r.problems.join('; ').replace(/\n\s*/g, ' ').replace(/\|/g, '\\|')} |`);
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,
      `### ${label}\n\n| | Suite | Count | Time | Problem |\n| --- | --- | --- | --- | --- |\n${rows.join('\n')}\n\n`);
  }
  return failed.length;
}

function reportNotRun() {
  console.log('\nNot run as required checks:');
  for (const [name, { why }] of Object.entries(NOT_RUN)) {
    console.log(`  ${name}: ${why}`);
    if (ACTIONS) console.log(`::notice title=Not a required check: ${name}::${why}`);
  }
}

async function main() {
  const which = process.argv[2] || 'required';
  const choices = ['required', 'node', 'browser', 'browser-shard', 'shards', 'real-chrome', 'sftp', 'known-failing'];
  const shard = which === 'browser-shard' ? process.argv[3] : null;
  if (!choices.includes(which) || (which === 'browser-shard' && !Object.prototype.hasOwnProperty.call(BROWSER_SHARDS, shard))) {
    console.error(`usage: node scripts/ci-tests.js [${choices.join('|')}]` +
      `\n       node scripts/ci-tests.js browser-shard <${Object.keys(BROWSER_SHARDS).join('|')}>`);
    process.exit(2);
  }

  const missing = unlisted();
  if (missing.length) {
    console.error(`Not named in scripts/ci-tests.js: ${missing.join(', ')}.\n` +
      'Add each to a group, or to NOT_RUN with the reason CI should not run it.');
    process.exit(1);
  }

  /* the split is checked on every run, whichever group: a suite left out of every shard, or in two, or a
     shard the workflow doesn't run, fails here before anything starts */
  const split = shardProblems();
  if (split.length) {
    console.error(`The browser shards don't cover the browser group exactly once:\n  ${split.join('\n  ')}\n` +
      'Fix BROWSER_SHARDS in scripts/ci-tests.js or the browser-shard matrix in .github/workflows/ci.yml.');
    if (ACTIONS) for (const problem of split) console.log(`::error title=Browser shards::${problem}`);
    process.exit(1);
  }
  if (which === 'shards') {
    for (const [n, { label, suites }] of Object.entries(BROWSER_SHARDS)) console.log(`shard ${n} (${label}): ${suites.join(', ')}`);
    console.log(`\nEvery one of the ${GROUPS.browser.length} browser suites is in exactly one of ${Object.keys(BROWSER_SHARDS).length} shards, and ci.yml runs each shard.`);
    process.exit(0);
  }

  if (which === 'browser-shard') {
    const { label, suites } = BROWSER_SHARDS[shard];
    /* the browser group's own order, the shard's suites only */
    const names = GROUPS.browser.map(([name]) => name).filter((name) => suites.includes(name));
    const title = `Required (browser shard ${shard}: ${label})`;
    console.log(`\nbrowser suites, shard ${shard} of ${Object.keys(BROWSER_SHARDS).length} (${label}): ${names.join(', ')}\n`);
    const failed = summarise(title, await runAll(names, title));
    reportNotRun();
    process.exit(failed ? 1 : 0);
  }

  if (which === 'known-failing') {
    const names = Object.keys(NOT_RUN).filter((name) => NOT_RUN[name].knownFailing);
    reportNotRun();
    console.log('');
    const results = await runAll(names, 'Known failing (not a required check)');
    const failed = summarise('Known failing (not a required check)', results);
    for (const r of results) {
      if (ACTIONS) {
        console.log(r.ok
          ? `::warning title=${r.name} now passes::Move it from NOT_RUN back into the "browser" group in scripts/ci-tests.js.`
          : `::warning title=Known failure: ${r.name}::${r.problems.join('; ').replace(/\n\s*/g, ' ')} — not a required check; see NOT_RUN in scripts/ci-tests.js.`);
      }
    }
    process.exit(failed ? 1 : 0);
  }

  const groups = which === 'required' ? ['node', 'browser', 'real-chrome'] : [which];
  let failed = 0;
  for (const group of groups) {
    console.log(`\n${group} suites\n`);
    failed += summarise(`Required (${group})`, await runAll(GROUPS[group].map(([name]) => name), `Required (${group})`));
  }
  reportNotRun();
  process.exit(failed ? 1 : 0);
}

main().catch((err) => { console.error(err); process.exit(1); });
