/* =========================================================
   Fynd extension — the Fit panel

   One product beside one garment the shopper already owns, compared by
   Fynd's own engine on Fynd's server. The panel reads and asks; it never
   compares, ranks or recommends.

     1  product     a press on Fynd's toolbar button opens this panel
                    (background.js) and lets it read that tab once
                    (activeTab). collect.js reads the page; extract.js
                    says what the product is and where each part came
                    from. The shopper confirms or corrects it.
     2  measure     the size tables on the page, each said to measure the
                    finished garment, the body, or not stated
                    (vendor/sizing-tables.js — the server's own labelling).
                    A body chart is never offered as the garment's. With
                    no chart, the measurements can be entered by hand.
     3  review      every value the chart gave, editable, with how the
                    chart measures each (the canonical methods; "the chart
                    doesn't say" is never compared), the unit, and — for a
                    chart that doesn't say what it measures — the
                    shopper's own confirmation that it is the garment.
     4  reference   a garment the shopper owns: one saved in this browser
                    (references.js, chrome.storage.local — no account
                    needed), or, signed in, one on their Fynd fit profile
                    (GET /api/fit-profile, with their own session). One
                    can be added or measured here. It is compared only
                    when it has three measurements taken the same way as
                    this chart's, chest among them (references.js
                    eligibility); otherwise the panel says what to
                    measure. Never a garment or a value made up.
     5  results     one request for every size (api.js compareChart), made
                    on the shopper's Compare — or, for a fresh toolbar
                    press only, on its own (autoCompare), once, when the
                    chart was chosen and read by Fynd with nothing to
                    check (X.isAutomatic, no review problem), the product
                    is one product as its page says, the garments are
                    known and the one chosen can be compared: the
                    server's comparison and decision, drawn as they are —
                    a recommended size only when the decision is OK, the
                    closest only when it is NO_MATCH, and for
                    INSUFFICIENT_DATA the reasons, measurement by
                    measurement.

   Steps 1–4 are one page once the chart is read: the product, its
   measurements (details behind a fold) and your garment, with Compare
   as the one action; the result shows the size first, the differences
   behind a fold. Separately, a chart read from the page can be shared
   with Fynd for review (v-share): only on the shopper's press, after
   seeing exactly what is sent. A garment saved in this browser stays in this browser
   (chrome.storage.local): it is sent to Fynd only inside a comparison
   request, and never saved to an account. Nothing else is stored: no
   browsing, no product measurements. The tab Fynd was pressed on is
   kept in session memory only (background.js), so the panel can read it
   as it opens.

   For tests only, ?tab=<id> names the tab to read (it reaches nothing
   the extension isn't already allowed to read).
   ========================================================= */

(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const X = window.FyndExtract;
  const P = window.FyndPayload;
  const API = window.FyndApi;
  const SITE = String(typeof FYND_SITE !== 'undefined' ? FYND_SITE : '').replace(/\/$/, ''); // config.js: a global binding, not a window property
  const fixedTab = Number(new URLSearchParams(location.search).get('tab')) || null;

  const state = {
    view: 'start',
    reading: 0,
    tab: null,
    /* the tab the last read was asked of: { id, windowId, url } — what "Read the page again" reads */
    readTab: null,
    raw: null,
    product: null,
    type: null,
    charts: null,
    chartIndex: null,
    review: null,
    garments: null,
    /* garments saved in this browser (references.js), the profile's state, the one chosen, the editor */
    guests: [],
    profileState: 'unknown',
    /* each profile request numbered: an answer arriving after a newer request was made is dropped */
    profileAsk: 0,
    refKey: null,
    editing: null,
    comparedWith: null,
    referenceType: null,
    /* the comparison in flight, by its number (0: none); each one numbered, so an answer to an older one is dropped */
    comparing: 0,
    compareAsk: 0,
    /* the one automatic comparison a fresh toolbar press may make, until it is made or the shopper acts (autoCompare) */
    auto: null,
    /* whether the result on show was compared automatically */
    autoResult: false,
    result: null,
    lastProblem: null,
    /* the shopper's own word that a page Fynd can't tell is one product (pageIs uncertain) is the product they
       mean: asked before it is sent to Find Fit, and let go with every new read */
    identityConfirmed: false,
    /* how the review in hand was read: 'deterministic', 'ai', 'ai-insufficient', 'ai-unavailable', 'skipped', 'manual' */
    path: null,
    aiProblem: null,
    interpreting: 0,
    /* the kind's menu opened by the shopper's Edit (a kind Fynd knows is a badge until then: drawKind) */
    typeEditing: false,
    /* what opening the page's own size chart did for this read, or null (openChart) */
    chartOpen: null,
    /* the words of the one product-level chart control open-chart.js is sure of, for the next-step card, or null */
    chartControl: null,
    /* the size the shopper is looking at in the result (drawSizes): one the engine compared, never a pick of Fynd's */
    sizePick: null
  };

  /* ---------- how much work this took (anonymous counters, api.js metrics) ---------- */
  const touched = new Set();
  let openedAt = Date.now();
  const track = (...names) => { if (API.metrics) API.metrics(names.map((n) => (typeof n === 'string' ? { name: n } : n))); };
  ['v-product', 'v-review', 'v-reference', 'v-measure'].forEach((id) => {
    const view = document.getElementById(id);
    if (!view) return;
    const count = (e) => { const t = e.target; if (e.isTrusted && t && t.matches && t.matches('input, select, textarea')) touched.add(`${id}:${t.id || t.name || (t.dataset && `${t.dataset.role}-${t.dataset.row}-${t.dataset.col}`)}`); };
    view.addEventListener('input', count);
    view.addEventListener('change', count);
  });

  /* ---------- small helpers ---------- */
  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = String(text);
    return n;
  }
  const VIEWS = ['start', 'reading', 'problem', 'product', 'unsupported', 'baseline', 'measure', 'interpreting', 'review', 'reference', 'comparing', 'results', 'error', 'share', 'shared', 'pageoff'];
  /* one page: once the chart is read, the product, the garment it is compared with, its measurements and your garments
     show together; a kind Fynd doesn't compare, the product and what it is alone (unsupported) */
  const TOGETHER = { measure: ['product', 'measure'], review: ['product', 'baseline', 'review', 'reference'], results: ['product', 'baseline', 'results'], unsupported: ['product'] };
  function show(view) {
    state.view = view;
    document.body.dataset.view = view;
    VIEWS.forEach((v) => { const n = $(`v-${v}`); if (n) n.hidden = !(v === view || (TOGETHER[view] || []).includes(v)); });
    /* a kind Fynd doesn't compare: said once at the top, the garment and Compare left out */
    drawUnsupported();
    /* confirming the product is its own step only when Fynd needs the shopper to say what it is */
    $('product-actions').hidden = view !== 'product';
    /* with the size in hand, the garments aren't chosen here: Change goes back to the measurements, the list open */
    $('ref-choose').hidden = view === 'results';
    drawSizes();
    placeFindFit();
    /* the product shown (on its own, with its charts, or with the chart in hand), or a page that only
       names one (name-only): Send to Find Fit as it now stands */
    if (view === 'product' || view === 'measure' || view === 'review' || view === 'problem') syncFindFit();
  }
  /* the one Send to Find Fit block: in Settings & Store Access, at the panel's foot (sidepanel.html #settings). Where it
     is the way on — a page that names a product and no more (name-only, uncertain) — the drawer is opened for it */
  function placeFindFit() {
    const block = $('findfit');
    const home = $('settings-findfit');
    if (block && home && block.parentNode !== home) home.append(block);
  }
  const safeHost = (u) => { try { return new URL(u).host; } catch (err) { return null; } };
  /* What went wrong, as Chrome or the code said it: an Error's name, message and stack; an object's own message, or
     its fields — never "[object Object]" in place of what was said */
  function describe(err) {
    if (err && typeof err === 'object' && typeof err.message === 'string') {
      return { name: typeof err.name === 'string' ? err.name : null, message: err.message, stack: typeof err.stack === 'string' ? err.stack.split('\n').slice(0, 6).join('\n') : null };
    }
    if (err && typeof err === 'object') {
      let said = '';
      try { said = JSON.stringify(err); } catch (e) { said = Object.prototype.toString.call(err); }
      return { name: null, message: String(said).slice(0, 500), stack: null };
    }
    return { name: null, message: err === undefined || err === null ? '' : String(err), stack: null };
  }
  function note(step, err, extra) {
    const d = describe(err);
    const entry = { at: new Date().toISOString(), step, name: d.name, message: d.message, stack: d.stack, extra: extra || null };
    /* the console keeps every technical detail; the panel shows the shopper what to do */
    console.warn('[Fynd]', step, d.name ? `${d.name}: ${d.message}` : d.message, extra || '', d.stack || '');
    return entry;
  }

  /* ---------- 1. reading the page ---------- */
  function classify(err, tab) {
    const m = String(err && err.message || err || '');
    if (/showing error page/i.test(m)) return 'error-page';
    if (/No tab with id|tab was closed/i.test(m)) return 'gone';
    if (/Cannot access a chrome|chrome:\/\/|extensions gallery|cannot be scripted|Cannot access contents of url "(?:chrome|edge|about|devtools|view-source|chrome-extension)/i.test(m)) return 'restricted';
    if (/Cannot access contents of|Missing host permission|must request permission|permission to access/i.test(m)) return 'no-access';
    if (tab && tab.url && !/^https?:/i.test(tab.url)) return 'restricted';
    return 'unknown';
  }
  const PROBLEMS = {
    /* the page is UNIQLO's, and Chrome says Fynd may not read it (chrome.permissions): chrome://extensions can list a
       site that Chrome still hasn't given Fynd — the toolbar's click reads it anyway, or the panel's own control asks Chrome */
    'no-access-uniqlo': ['Chrome hasn’t given Fynd access to UNIQLO', 'Chrome says Fynd may not read www.uniqlo.com pages right now, even if chrome://extensions lists the site. Click the Fynd button in Chrome’s toolbar on the product page to read it, or press “Add the button on UNIQLO” below so Chrome can give Fynd access.'],
    'no-access': ['Click Fynd to read this page', 'Click the Fynd button in Chrome’s toolbar while this page is open. Chrome only lets Fynd read a page you choose, and a click on another page doesn’t count for this one.'],
    restricted: ['Chrome doesn’t let extensions read this page', 'Pages like Chrome’s settings, the Web Store and PDFs can’t be read by any extension. Open a clothing product page on a shop’s site.'],
    'error-page': ['This page didn’t load', 'The tab is showing an error page. Reload it, then click Fynd again.'],
    gone: ['That tab is closed', 'Open a clothing product page and click Fynd.'],
    'no-tab': ['No page to read', 'Open a clothing product page in this window and click Fynd.'],
    unknown: ['Fynd couldn’t read this page', 'Reload the page and click Fynd again. If it keeps happening, the technical details say what Chrome reported.'],
    'empty-result': ['Fynd couldn’t read this page', 'The page didn’t answer. It may still be loading: wait a moment and read it again.'],
    /* the shop moved to another product without loading a page, and the page still shows the last one's (pageBehind) */
    'page-behind': ['This page is still changing to another product', 'The page’s address names one product while the page still shows another’s details, so Fynd read nothing from it and compared nothing. Wait until the product has finished loading, then click Fynd again.'],
    /* the page moved to another product (or another page) while Fynd opened its size chart (openChart) */
    'chart-stale': ['This page changed while Fynd opened its size chart', 'The page moved to another product or page while Fynd was opening its size chart, so Fynd read nothing from it and compared nothing. Open the product you mean, then click Fynd again.'],
    'no-product': ['No product found on this page', 'Fynd couldn’t find a product here — its name, brand or sizes. Open the product’s own page, or enter the product by hand.'],
    /* a name and a product page address, and nothing else Fynd reads sizing by: sendable as a product alone */
    'name-only': ['Fynd can’t read this product’s sizing here', 'This product page gives no brand, sizes or product data, so Fynd can’t read its sizing in this panel. You can still send it to Find Fit, or enter the product by hand.'],
    /* a name and an address, and nothing that says whether the page is one product or not: sendable only once the shopper confirms it */
    uncertain: ['Fynd can’t tell whether this page is one product', 'This page names something, but nothing on it says it is one specific product rather than a category, a search or an article, so Fynd can’t read its sizing here. If it is the product you mean, you can confirm that and send it to Find Fit, or enter the product by hand.']
  };
  function problem(kind, entry) {
    const [title, text] = PROBLEMS[kind] || PROBLEMS.unknown;
    $('problem-title').textContent = title;
    $('problem-text').textContent = text;
    $('problem-manual').hidden = !['no-product', 'name-only', 'uncertain'].includes(kind);
    $('problem-details').hidden = !entry;
    $('problem-diag').textContent = entry ? JSON.stringify(entry, null, 2) : '';
    state.lastProblem = kind;
    show('problem');
  }
  /* What Chrome said of the read that failed, for the technical details: which way it was asked, the tab, its address
     (or that Chrome hides it), whether it is the tab last pressed on, and the permissions Chrome reports Fynd holds */
  async function readFacts(tab, o, lastUrl) {
    const pageUrl = tab.url || lastUrl || null;
    const Retail = typeof FyndRetailers !== 'undefined' ? FyndRetailers : null;
    const known = pageUrl && Retail ? Retail.match(pageUrl) : null;
    const facts = {
      how: o.how || null,
      tabId: tab.id,
      windowId: tab.windowId,
      active: Boolean(tab.active),
      url: tab.url || null,
      host: tab.url ? safeHost(tab.url) : 'hidden by Chrome until Fynd is clicked',
      lastReadUrl: tab.url ? null : lastUrl,
      pressedTab: null,
      uniqloPage: Boolean(known && known.retailer && known.retailer.id === 'uniqlo-us'),
      uniqloAllowed: null,
      origins: null,
      scripting: null
    };
    try { const p = (await chrome.storage.session.get('fyndPressed')).fyndPressed; facts.pressedTab = p ? p.tabId === tab.id : false; } catch (err) { facts.pressedTab = null; }
    try { facts.uniqloAllowed = await chrome.permissions.contains(PAGE_BUTTON); } catch (err) { facts.uniqloAllowed = null; }
    try { const all = await chrome.permissions.getAll(); facts.origins = all.origins || []; facts.scripting = (all.permissions || []).includes('scripting'); } catch (err) { facts.origins = null; }
    return facts;
  }
  async function targetTab(tabId) {
    const id = fixedTab || tabId;
    if (id) return chrome.tabs.get(id);
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    return tab || null;
  }
  /* ---------- a fresh press of Fynd's toolbar button: the only thing that lets the panel compare on its own ----------
     background.js keeps each press, with its own random id, in session memory. A read may compare on its own
     only for a press made in the last minute, on the tab it reads, and only once: the press is claimed in session
     memory as the read starts, so a panel reopened (or a second panel) never compares for it again, and this panel
     compares for it at most once (fired), however often the page is read or the panel redrawn. */
  const PRESS_FRESH_MS = 60000;
  const claimed = new Set();
  const fired = new Set();
  /* The window this panel is drawn in. A side panel belongs to one browser window, and chrome.windows.getCurrent(),
     called from the panel, names that window — not the focused or last-focused one, which may be another window's.
     A press is this panel's only when it was made in this window (background.js keeps the clicked tab's windowId):
     a press in another window is that window's panel's, never read or compared here. Not known (the call failed):
     no press is taken here; the panel's own Read this page still works. */
  const ownWindow = chrome.windows.getCurrent().then((w) => (w && typeof w.id === 'number' ? w.id : null), () => null);
  const inThisWindow = async (windowId) => typeof windowId === 'number' && windowId === await ownWindow;
  async function freshPress(tabId, pressId) {
    let pressed = null;
    try { pressed = (await chrome.storage.session.get('fyndPressed')).fyndPressed; } catch (err) { return null; }
    if (!pressed || typeof pressed.id !== 'string' || !pressed.id || typeof pressed.at !== 'number') return null;
    const age = Date.now() - pressed.at;
    if (age < 0 || age > PRESS_FRESH_MS || pressed.tabId !== tabId) return null;
    if (!(await inThisWindow(pressed.windowId))) return null;
    /* a message names the press it is for: only that one, as kept */
    if (pressId !== undefined && pressId !== pressed.id) return null;
    return pressed;
  }
  /* ---------- a shop that moves between products without loading a page (UNIQLO) ----------
     Seen live on UNIQLO US (2026-12-30: E493507 → E493506, E450544 → E474146 and Back / Forward between them): the
     address changes at once, the product's heading and structured data about 0.2–0.3 s later, its canonical link up to
     about 1 s later. A read in between is the last product's page under this one's address — its name, its code, its
     link. So a read whose address a retailer module knows (FyndRetailers) is taken only once the page's canonical link
     and its own product code, where they name a product of that shop, name the same one; until then it is read again,
     a little later, a few times at most, and then said — never shown, sent or compared as this product. */
  const BEHIND_WAIT_MS = 400;
  const BEHIND_TRIES = 5;
  const Retailers = () => (typeof FyndRetailers !== 'undefined' ? FyndRetailers : null);
  /* the product the read's own address names (collect.js location.href), by its code — or null */
  function readCode(raw) {
    const R = Retailers();
    const at = R && raw && raw.url ? R.match(raw.url) : null;
    return at && at.product ? at.product.code : null;
  }
  function pageBehind(raw) {
    const R = Retailers();
    const at = R && raw && raw.url ? R.match(raw.url) : null;
    if (!at || !at.product) return null;
    const code = at.product.code;
    const canon = raw.canonical ? R.match(raw.canonical) : null;
    if (canon && canon.retailer === at.retailer && canon.product && canon.product.code !== code) return { address: code, canonical: canon.product.code };
    const own = raw.product && typeof raw.product.code === 'string' ? raw.product.code.trim() : '';
    if (own && at.retailer.codeShape && at.retailer.codeShape.test(own) && own.toUpperCase() !== code.toUpperCase()) return { address: code, productData: own };
    return null;
  }
  async function claimPress(press) {
    if (!press || fired.has(press.id)) return null;
    if (claimed.has(press.id)) return press.id;
    try {
      if ((await chrome.storage.session.get('fyndPressUsed')).fyndPressUsed === press.id) return null;
      await chrome.storage.session.set({ fyndPressUsed: press.id });
    } catch (err) { return null; }
    claimed.add(press.id);
    return press.id;
  }

  async function read(opts) {
    const o = opts || {};
    const ticket = ++state.reading;
    /* a new read: no automatic comparison is owed for an earlier one, and an answer still on its way to an earlier comparison is not this page's */
    state.auto = null;
    state.comparing = 0;
    if (o.how !== 'retry') { touched.clear(); openedAt = Date.now(); track('session_start', 'candidate_started'); }
    /* a new read: what was said of the last product's send, and any choice it asked for, are not this one's */
    $('review-findfit-status').textContent = '';
    choosing = null;
    $('review-findfit-choose').hidden = true;
    /* a new product: the garment list back to its own default (opened only when there is something to do there) */
    if (o.how !== 'retry') $('ref-choose').dataset.chosen = '';
    show('reading');
    let tab = null;
    /* "Read the page again" and "Try again" read the page this panel last read (or tried to), never whichever tab is in
       front: the panel stays open as the shopper moves between tabs, and another tab can't take that product's place */
    const tabId = o.tabId || (o.how === 'retry' && state.readTab ? state.readTab.id : undefined);
    try { tab = await targetTab(tabId); } catch (err) {
      if (ticket !== state.reading) return;
      const gone = /No tab with id/i.test(describe(err).message);
      problem(gone ? 'gone' : 'no-tab', note('find the tab', err, { how: o.how || null, tabId: tabId || null }));
      return;
    }
    if (ticket !== state.reading) return;
    if (!tab) { problem('no-tab'); return; }
    /* the tab asked, and its address as Chrome last showed it to Fynd (Chrome hides it from a tab Fynd may not read) */
    const lastUrl = state.readTab && state.readTab.id === tab.id ? state.readTab.url : null;
    state.readTab = { id: tab.id, windowId: tab.windowId, url: tab.url || lastUrl || null };
    /* only a toolbar press, fresh, for this tab: a read the shopper asked for in the panel compares only on their Compare */
    const press = o.how === 'toolbar' ? await freshPress(tab.id, o.pressId) : null;
    let pressId = press ? await claimPress(press) : null;
    if (ticket !== state.reading) return;
    let raw = null;
    /* Read, and — while the page still shows the last product under this one's address (pageBehind) — read again a
       little later, a few times at most: never a timer left running, and a newer read (a click on another product)
       ends this one at once (ticket). */
    for (let tries = 0; ; tries++) {
      let results = null;
      try {
        results = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: fyndCollect });
      } catch (err) {
        if (ticket !== state.reading) return;
        const kind = classify(err, tab);
        const facts = await readFacts(tab, o, lastUrl);
        if (ticket !== state.reading) return;
        const uniqloBlocked = kind === 'no-access' && facts.uniqloPage && facts.uniqloAllowed === false;
        problem(uniqloBlocked ? 'no-access-uniqlo' : kind, note('read the page', err, Object.assign({ kind }, facts)));
        if (uniqloBlocked) refreshPageButton();
        return;
      }
      if (ticket !== state.reading) return;
      raw = results && results[0] && results[0].result;
      if (!raw || typeof raw !== 'object') { problem('empty-result', note('read the page', 'the page returned nothing', { host: safeHost(tab.url) })); return; }
      const behind = pageBehind(raw);
      if (!behind) break;
      if (tries >= BEHIND_TRIES) { problem('page-behind', note('read the page', 'the page still names another product than its address', behind)); return; }
      await new Promise((r) => setTimeout(r, BEHIND_WAIT_MS));
      if (ticket !== state.reading) return;
    }
    /* the press was made on one product; the tab has since moved to another (UNIQLO's own navigation): this one is
       read and shown, and compared only on the shopper's own Compare — never for a press made on another product */
    if (pressId && press.code && readCode(raw) !== press.code) pressId = null;
    /* the same for the universal button: its press names the page it was made on by its key (origin, path and query) */
    if (pressId && press.page && (typeof FyndClothingPage === 'undefined' || FyndClothingPage.pageKey(raw.url) !== press.page)) pressId = null;
    state.tab = tab;
    drawPageButton();
    drawAutoShow();
    state.raw = raw;
    const before = state.product;
    state.product = X.detectProduct(raw);
    /* another product: nothing chosen for the last one carries over (the same one, read again, keeps its kind) */
    if (!before || before.url !== state.product.url || before.name !== state.product.name) { state.type = null; state.referenceType = null; }
    state.review = null;
    state.identityConfirmed = false;
    state.chartIndex = null;
    state.path = null;
    state.aiProblem = null;
    state.aiBase = null;
    state.interpreting += 1;
    state.charts = X.charts(raw);
    /* a fresh page read asks Fynd again who is signed in (once, when its page is drawn): a session that
       ended, or began, since the last read is never taken from what the panel last knew */
    state.profileState = 'unknown';
    state.result = null;
    state.recommended = null;
    state.typeEditing = false;
    state.chartOpen = null;
    state.chartControl = null;
    state.sizePick = null;
    /* a fresh, explicit press on a product page that holds no size table yet: the page's own size-chart control opened,
       once (openChart), and the page read again — the same product, at the same address, or nothing is read at all */
    if (pressId && state.product.found && !unsupportedKind() && noChartYet()) {
      const opened = await openChart(tab, ticket, raw, pressId);
      if (ticket !== state.reading) return;
      if (opened.stale) { problem('chart-stale', note('open the size chart', 'the page changed while its size chart opened', opened.stale)); return; }
      state.chartOpen = opened;
      if (opened.raw) { raw = opened.raw; state.raw = raw; state.charts = X.charts(raw); }
    }
    /* the page's own chart control, for the next-step card's words: only one open-chart.js is sure is the product's
       (beside its sizes, never the site's navigation, header or footer). Taken from the opening above when there was
       one; otherwise looked for, clicking nothing. None: the card's neutral words */
    if (state.product.found && !unsupportedKind() && !usableChart()) {
      const o = state.chartOpen && state.chartOpen.outcome !== 'once' ? state.chartOpen : await findChartControl(tab);
      if (ticket !== state.reading) return;
      state.chartControl = o && CONTROL_NAMED.includes(o.outcome) && o.words ? o.words : null;
    }
    /* nothing to read sizing by: still a product to send when the page names one (productOnlyPayload) */
    if (!state.product.found) { problem(!productOnlyPayload() ? 'no-product' : state.product.pageIs === 'uncertain' ? 'uncertain' : 'name-only'); return; }
    drawProduct();
    /* the kind of garment as the product's own name says it, never one the shopper chose for an earlier read */
    advance(pressId && state.type && state.type === state.product.type ? { pressId, ticket } : null);
  }
  /* ---------- the page's own size chart, opened once for a fresh press (open-chart.js) ----------
     Only for a press of Fynd's toolbar button or its on-page Check Fit (pressId: claimed by this panel, fresh, on this
     tab), only when the page read holds no size table at all, and at most once per press (chartOpened), however often
     the press is said or the page read. open-chart.js clicks one control it is sure of and waits, a bounded time, for a
     chart to render; then the page is read again with collect.js, and that reading is used only when the address is
     the same and the product the same (its page, name and code, and pageBehind) — otherwise nothing is read. The chart
     then goes through the one reading and comparison as any other: a body chart stays a body chart. */
  const CHART_WAIT_MS = typeof FYND_CHART_WAIT_MS === 'number' ? FYND_CHART_WAIT_MS : 5000; // config.js may set it (test copies)
  const chartOpened = new Set();
  const noChartYet = () => !(state.charts && ((state.charts.list || []).length || (state.charts.unread || []).length));
  /* a chart Fynd can use: one that isn't a body chart, or a table only the AI-assisted reading can try */
  const usableChart = () => Boolean(state.charts && ((state.charts.list || []).some((c) => c.measures !== 'body') || (state.charts.unread || []).length));
  /* what open-chart.js said of the one control it is sure of: named to the shopper only then */
  const CONTROL_NAMED = ['found', 'unsafe', 'opened', 'timeout'];
  async function findChartControl(tab) {
    try {
      const results = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: fyndOpenChart, args: [{ find: true }] });
      const got = results && results[0] ? results[0].result : null;
      return got && typeof got === 'object' ? { outcome: typeof got.outcome === 'string' ? got.outcome : null, words: typeof got.words === 'string' && got.words.trim() ? got.words.trim().slice(0, 60) : null } : null;
    } catch (err) { note('find the size chart control', err); return null; }
  }
  const sameAddress = (a, b) => typeof a === 'string' && typeof b === 'string' && a.split('#')[0] === b.split('#')[0];
  async function openChart(tab, ticket, raw, pressId) {
    if (chartOpened.has(pressId)) return { outcome: 'once' };
    chartOpened.add(pressId);
    $('reading-text').textContent = 'Opening size chart…';
    let got = null;
    try {
      const results = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: fyndOpenChart, args: [{ waitMs: CHART_WAIT_MS }] });
      got = results && results[0] ? results[0].result : null;
    } catch (err) { note('open the size chart', err); got = null; }
    $('reading-text').textContent = 'Reading the page…';
    if (ticket !== state.reading) return {};
    if (!got || typeof got !== 'object') return { outcome: 'failed' };
    const out = { outcome: typeof got.outcome === 'string' ? got.outcome : 'failed', words: typeof got.words === 'string' && got.words.trim() ? got.words.trim().slice(0, 60) : null, clicked: got.clicked === true };
    if (out.outcome === 'navigated') return Object.assign(out, { stale: { after: 'the click', host: safeHost(raw.url) } });
    if (out.outcome !== 'opened') return out;
    let again = null;
    try {
      const results = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: fyndCollect });
      again = results && results[0] ? results[0].result : null;
    } catch (err) { note('read the opened size chart', err); return Object.assign(out, { outcome: 'failed' }); }
    if (ticket !== state.reading) return {};
    const was = state.product;
    const now = again && typeof again === 'object' ? X.detectProduct(again) : null;
    const same = Boolean(now && now.found && sameAddress(again.url, raw.url) && !pageBehind(again) && now.url === was.url && now.name === was.name && now.code === was.code);
    if (!same) return Object.assign(out, { stale: { after: 'the chart opened', host: safeHost(raw.url) } });
    return Object.assign(out, { raw: again });
  }
  /* The Body Size verdict: the chart read from this page — opened by Fynd for this press, or already open — lists body
     measurements only: every table Fynd read says so in its own words, none it could compare, none left for the
     AI-assisted reading. Said of what was read, by the page's own brand, at once, with no Read again asked. Not when
     this shop's own instruction says where its garment chart is (shopInstruction: UNIQLO's Product Size tab, Zara's
     Product measurements) — there the body chart is one tab of two. A table whose words say neither is never this
     verdict (not stated, offered with why), and no retailer's name ever makes a chart a body chart. */
  const bodyVerdict = () => Boolean(state.charts && (state.charts.list || []).length && !usableChart() && !shopInstruction());
  function bodyVerdictText() {
    const brand = pageBrand();
    return `${brand || 'This product’s size chart'} lists body measurements rather than actual garment dimensions, so Fynd can’t verify a garment-to-garment size match here.`;
  }
  /* the brand as the page's own product data or tags name it (collect.js), never one typed or guessed */
  function pageBrand() {
    const p = state.raw && state.raw.product;
    const from = p && p.from ? p.from.brand : null;
    const b = p && typeof p.brand === 'string' ? p.brand.replace(/\s+/g, ' ').trim().slice(0, 60) : '';
    return b && (from === 'json-ld' || from === 'meta') ? b : null;
  }
  /* what opening it did, said beside the chart choice — never that a chart was read when none was */
  function drawOpened() {
    const o = state.chartOpen;
    const line = $('measure-opened');
    const w = o && o.words ? `“${o.words}”` : 'size chart';
    const list = state.charts ? state.charts.list || [] : [];
    const readable = list.some((c) => c.measures !== 'body') || (state.charts && (state.charts.unread || []).length);
    let said = '';
    if (o && o.outcome === 'opened') {
      /* a body-only chart is said once, in the card's own text (drawCharts) */
      said = readable ? `Fynd opened the page’s ${w} and read it.`
        : list.length ? ''
          : `Fynd opened the page’s ${w}, but found no size table in it that it could read.`;
    } else if (o && o.outcome === 'timeout') said = `Fynd opened the page’s ${w}, but no chart appeared in time, so nothing was read from it.`;
    else if (o && o.outcome === 'ambiguous') said = 'This page has more than one size-chart control, so Fynd didn’t open one itself.';
    else if (o && o.outcome === 'unsafe') said = `Fynd didn’t open the page’s ${w} itself: it would leave this page or send a form.`;
    else if (o && o.outcome === 'failed') said = 'Fynd couldn’t open the page’s size chart itself.';
    line.textContent = said;
    line.hidden = !said;
  }

  /* straight on to the chart: the kind of garment is known, and one garment chart is clearly the one open.
     auto: this read's claim on a fresh toolbar press — kept only for a chart Fynd chose and read on its own */
  /* Knitwear, a jacket or coat, or a bottom by its name (extract.js kindNamed), with no kind chosen: the product is
     known well enough to go on to its chart, but it is no kind Fynd's sizing compares (SIZED_TYPES) — so it is never
     made one, and nothing is compared. Said once, at the top of the panel (drawUnsupported); its measurements are kept
     folded away below, there to open; no garment is asked for and Compare isn't offered.
     Three states, kept apart:
       known supported    the name says hoodie, sweatshirt or T-shirt (extract.js guessType): compared as usual;
       known unsupported  the name says knitwear, a jacket or coat, or a bottom (kindNamed): locked — no kind can be
                          chosen for it, by the menu, the form or anything else, and compare() refuses it;
       unclear            the name says neither: the shopper may identify it as a kind Fynd compares, and every
                          check of the chart and the garment still applies.
     A shopper's choice never overrides a kind the product's own name positively says. */
  /* the one kind Fynd doesn't compare: footwear (extract.js kindNamed, assets/garment-families.js) — said in one card */
  const UNSUPPORTED_WORDS = { footwear: 'Footwear isn’t supported — Fynd compares clothing measurements only.' };
  const UNSUPPORTED_KIND = { footwear: 'Footwear' };
  const UNSUPPORTED_TEXT = '';
  const unsupportedKind = () => (state.product && UNSUPPORTED_WORDS[state.product.kindSaid] ? state.product.kindSaid : null);
  /* the one place the panel says so, and what it leaves out: the garment and Compare, the list of what a chart still
     needs (nothing is compared, so nothing is asked), the measurements open */
  function drawUnsupported() {
    const kind = unsupportedKind();
    $('p-unsupported-title').textContent = kind ? UNSUPPORTED_WORDS[kind] : '';
    $('p-unsupported-text').textContent = kind ? UNSUPPORTED_TEXT : '';
    $('p-unsupported-text').hidden = !$('p-unsupported-text').textContent;
    $('p-unsupported').hidden = !kind;
    /* the product's own kind, said in the card where a kind Fynd compares would be its pill */
    $('p-kind-tag').textContent = kind ? `${UNSUPPORTED_KIND[kind]} · Unsupported` : '';
    $('p-kind-tag').hidden = !kind;
    /* locked: no kind is held for it, and no menu suggests choosing one would make it comparable */
    if (kind) { state.type = null; $('p-type').value = ''; }
    $('p-type').disabled = Boolean(kind);
    drawKind();
    document.body.dataset.unsupported = kind || '';
    if (state.view === 'review') $('v-reference').hidden = Boolean(kind);
    if (state.view === 'review' || state.view === 'results') $('v-baseline').hidden = Boolean(kind);
    $('review-problems').hidden = Boolean(kind);
    $('review-details-summary').textContent = kind ? 'Measurements read from the page' : 'Measurement details';
    /* the words for a page's own chart (drawReview's), or for one Fynd doesn't compare; a chart typed by hand keeps its own */
    if (state.review && state.review.source !== 'shopper') {
      $('review-text').textContent = kind
        ? 'Fynd read these from the page. They aren’t compared: Fynd doesn’t compare this kind of garment yet.'
        : 'Fynd read these from the page. Correct anything it got wrong, and say how the chart measures each one: Fynd compares only measurements taken the same way as your garment’s.';
    }
    return kind;
  }
  /* The kind, as the card says it. Known (the product's name says a kind Fynd compares, or the shopper chose one): a
     plain badge, with an Edit button that alone opens the menu — a correction the shopper makes stays theirs (the
     same product read again keeps it: read). Not known: the menu itself, open, with why. A kind Fynd doesn't compare:
     neither (drawUnsupported says it once). */
  function drawKind() {
    const unsupported = Boolean(unsupportedKind());
    const words = !unsupported && state.type ? TYPE_WORDS[state.type] : null;
    const editing = Boolean(words && state.typeEditing);
    $('p-type-badge').hidden = !words || editing;
    $('p-type-badge-text').textContent = words || '';
    $('p-type-edit').setAttribute('aria-label', words ? `Edit kind of garment: ${words}` : 'Edit kind of garment');
    $('p-type-edit').setAttribute('aria-expanded', String(editing));
    const menu = !unsupported && (!words || editing);
    ['p-type-label', 'p-type-pill', 'p-type'].forEach((id) => { $(id).hidden = !menu; });
    /* why the menu is open: only while Fynd can't tell the kind */
    $('p-type-note').hidden = unsupported || Boolean(words);
  }
  function advance(auto) {
    if (!state.type && !unsupportedKind()) { show('product'); return; }
    const c = state.charts;
    const first = c && c.list[0];
    /* only when Fynd's own reading is enough: asking its AI sends the table's text, so that waits for the shopper's choice */
    const tables = (state.raw && state.raw.tables) || [];
    if (c && c.confident && first && first.measures === 'finished-garment' && !(c.unread || []).length
      && !X.interpretationNeeds(X.startReview(first, state.product, tables[first.rawIndex], state.type), tables[first.rawIndex]).length) { useChartAt(first, auto); return; }
    /* a kind Fynd doesn't compare: no chart to look for, choose or type in — the product and what it is, and no more */
    if (unsupportedKind()) { show('unsupported'); return; }
    drawCharts();
  }

  /* ---------- 2. the product, to confirm ---------- */
  const FROM_WORDS = { 'json-ld': 'the page’s product data', meta: 'the page’s description tags', heading: 'the page’s heading', page: 'the page’s size picker' };
  function drawProduct() {
    const p = state.product;
    $('p-name').value = p.name || '';
    $('p-brand').value = p.brand || '';
    state.type = state.type || p.type;
    $('p-type').value = state.type || '';
    /* known (by its name, or the shopper's choice): a badge, nothing to say (drawKind) */
    $('p-type-note').textContent = p.type || state.type ? ''
      /* a kind Fynd doesn't compare by its name: locked, said once at the top, and no menu offered (drawUnsupported) */
      : UNSUPPORTED_WORDS[p.kindSaid] ? ''
        /* unclear: the shopper identifies it — never an override of a kind the name says */
        : 'The product’s name doesn’t say what kind of garment this is. If you know what it is — a top, outerwear, or a pair of pants or shorts — choose it: Fynd still checks every measurement before it compares anything.';
    drawKind();
    drawPhoto();
    drawSizes();
    const found = [];
    if (p.from.name) found.push(`name from ${FROM_WORDS[p.from.name] || p.from.name}`);
    if (p.from.brand) found.push(`brand from ${FROM_WORDS[p.from.brand] || p.from.brand}`);
    if (p.from.sizes) found.push(`sizes from ${FROM_WORDS[p.from.sizes] || p.from.sizes}`);
    const missing = p.missing.map((m) => ({ name: 'its name', brand: 'its brand', sizes: 'its sizes' }[m]));
    $('product-found').textContent = `Read ${found.join(', ') || 'from the page'}.${missing.length ? ` Not found on the page: ${missing.join(', ')}.` : ''}`;
    const meta = [p.color ? `Colour: ${p.color}` : null, p.code ? `Code: ${p.code}` : null, p.url ? `Page: ${safeHost(p.url)}` : null].filter(Boolean);
    $('p-meta').textContent = meta.join(' · ');
    $('product-error').textContent = '';
    drawProductHead();
  }
  /* the product in one line of words and a row of pills: its name (as corrected in Product details), its brand as a
     badge — both only as the page or the shopper gave them, never made up */
  function drawProductHead() {
    const name = $('p-name').value.trim();
    const brand = $('p-brand').value.trim();
    $('p-title').textContent = name || 'Product name not found';
    $('p-title').dataset.missing = String(!name);
    $('p-brand-badge').textContent = brand;
    $('p-brand-badge').hidden = !brand;
    $('p-sizes-row').hidden = !$('p-sizes').children.length;
    const img = $('p-image');
    if (!img.hidden) img.alt = name ? `Photo of ${name}` : 'Product photo';
  }
  /* The product's photo, only as the page itself names it (collect.js: its og:image or Product image, an https address
     of at most 2,000 characters, read as text): shown here, sent nowhere, with no referrer. None, or one that doesn't
     load: a plain tile in its place, never a broken image. */
  function photoUrl() {
    const u = state.raw && state.raw.product ? state.raw.product.imageUrl : null;
    if (typeof u !== 'string' || !u || u.length > 2000) return null;
    try { const p = new URL(u); return p.protocol === 'https:' && p.hostname ? p.href : null; } catch (err) { return null; }
  }
  function drawPhoto() {
    const img = $('p-image');
    const url = photoUrl();
    const tile = $('p-thumb');
    if (!url) { img.hidden = true; img.removeAttribute('src'); tile.dataset.photo = 'none'; return; }
    if (img.getAttribute('src') === url && tile.dataset.photo !== 'none') return;
    tile.dataset.photo = 'loading';
    img.hidden = true;
    img.onload = () => { if (img.getAttribute('src') === url) { img.hidden = false; tile.dataset.photo = 'shown'; img.alt = $('p-name').value.trim() ? `Photo of ${$('p-name').value.trim()}` : 'Product photo'; } };
    img.onerror = () => { if (img.getAttribute('src') === url) { img.hidden = true; tile.dataset.photo = 'none'; } };
    img.src = url;
  }
  /* ---------- the product's sizes, as pills ----------
     The sizes the page gives, with any more the chart compared, once each, in apparel order (extract.js orderSizes).
     Before Fynd's comparison is in, plain pills. On the result, each size the engine compared is a button: pressed,
     it shows that size's own comparison beside the shopper's garment, as the engine returned it (comparison.sizes —
     its differences, whether each is within the engine's own tolerance, its rank, or why it wasn't ranked); nothing is
     worked out here and nothing is asked again. The engine's size — an OK decision's, held in the comparison — is
     marked Best Fit, and chosen first; choosing another never moves that mark. A size the engine didn't compare stays
     a plain pill. */
  const sizeKey = (s) => String(s || '').trim().toLowerCase();
  /* the engine's sizes, on the result on show only */
  function comparedSizes() {
    if (state.view !== 'results' || !state.result) return null;
    const c = state.result.comparison || {};
    return Array.isArray(c.sizes) ? c.sizes.filter((s) => s && typeof s.size === 'string' && s.size) : [];
  }
  /* the size the decision chose, when it is OK and the comparison holds it — else none */
  function bestSize() {
    const sizes = comparedSizes();
    const d = sizes && state.result.decision ? state.result.decision : null;
    return d && d.outcome === 'OK' && typeof d.size === 'string' && sizes.some((x) => x.size === d.size) ? d.size : null;
  }
  function drawSizes() {
    const p = state.product;
    const page = p && Array.isArray(p.sizes) ? p.sizes : [];
    const compared = comparedSizes();
    const best = bestSize();
    if (state.sizePick && !(compared || []).some((x) => x.size === state.sizePick)) state.sizePick = null;
    const labels = X.orderSizes(page.map((s) => s.size).concat((compared || []).map((s) => s.size)));
    let marked = false;
    $('p-sizes').replaceChildren(...labels.map((label) => {
      const offered = page.find((s) => sizeKey(s.size) === sizeKey(label));
      const row = compared ? compared.find((s) => sizeKey(s.size) === sizeKey(label)) : null;
      const li = el('li', 'fp-size');
      li.dataset.available = offered && offered.available === false ? 'false' : offered && offered.available === true ? 'true' : 'unknown';
      if (row) {
        const b = el('button', 'fp-size-pill');
        b.type = 'button';
        b.dataset.size = row.size;
        b.setAttribute('aria-pressed', String(state.sizePick === row.size));
        b.append(el('span', 'fp-size-label', label));
        if (row.size === best) {
          li.dataset.best = 'true';
          marked = true;
          b.append(el('span', 'fp-size-best', 'Best Fit'));
        }
        if (offered && offered.available === false) b.title = 'Not on offer on the page';
        li.append(b);
      } else {
        const s = el('span', 'fp-size-pill', label);
        if (compared) { li.dataset.compared = 'false'; s.title = 'Not in the chart Fynd compared'; }
        else if (offered && offered.available === false) s.title = 'Not on offer on the page';
        li.append(s);
      }
      return li;
    }));
    $('p-sizes-row').hidden = !labels.length;
    $('p-sizes-row').dataset.compared = String(Boolean(compared && compared.length));
    /* the engine's size, said in words only when no pill carries it */
    $('p-recommended').textContent = best && !marked ? `Best Fit: ${best}` : '';
    $('p-recommended').hidden = !(best && !marked);
    $('p-recommended').dataset.marked = String(marked);
    drawSizeDetail();
  }
  /* the size chosen: its pill pressed, and its own comparison beside the garment */
  function pickSize(size) {
    if (!(comparedSizes() || []).some((x) => x.size === size)) return;
    state.sizePick = size;
    [...$('p-sizes').querySelectorAll('button[data-size]')].forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.size === size)));
    drawSizeDetail();
  }
  const round1 = (v) => Math.round(v * 10) / 10;
  function drawSizeDetail() {
    const box = $('p-size-detail');
    const compared = comparedSizes();
    const row = compared && state.sizePick ? compared.find((s) => s.size === state.sizePick) : null;
    [...$('result-table').querySelectorAll('tbody tr')].forEach((tr) => { if (row && tr.dataset.size === row.size) tr.dataset.selected = 'true'; else delete tr.dataset.selected; });
    if (!row) { box.replaceChildren(); box.hidden = true; delete box.dataset.size; return; }
    const c = state.result.comparison || {};
    const d = state.result.decision || {};
    const unit = c.unit === 'cm' ? 'cm' : 'in';
    const dims = Array.isArray(c.dimensionsCompared) ? c.dimensionsCompared : [];
    const best = bestSize();
    const head = el('p', 'fp-size-detail-head');
    head.append(el('span', 'fp-size-detail-size', `Size ${row.size}`));
    const tag = row.size === best ? 'Best Fit' : d.outcome === 'NO_MATCH' && d.closest === row.size ? 'Closest — not a recommendation' : null;
    if (tag) {
      const t = el('span', 'fp-size-detail-tag', tag);
      t.dataset.kind = row.size === best ? 'best' : 'closest';
      head.append(t);
    }
    const items = dims.map((dim) => {
      const x = row.dimensions && row.dimensions[dim];
      const li = el('li', 'fp-size-dim');
      li.dataset.dim = dim;
      if (x && x.compared && typeof x.difference === 'number') {
        /* the engine's own words for the difference, its two values, and whether it is within the engine's tolerance */
        /* the tolerance said only as the engine said it: no flag, no word about it */
        const judged = typeof x.withinTolerance === 'boolean';
        li.dataset.within = judged ? String(x.withinTolerance) : 'unknown';
        li.append(el('span', 'fp-size-dim-words', typeof x.words === 'string' ? x.words : `${X.LABELS[dim] || dim}: ${round1(x.difference)} ${unit}`));
        const values = typeof x.candidate === 'number' && typeof x.reference === 'number' ? `${round1(x.candidate)} vs your ${round1(x.reference)} ${unit}` : '';
        const fit = [judged ? (x.withinTolerance ? 'Within Fynd’s similar range' : 'More than Fynd treats as similar') : '', values].filter(Boolean).join(' · ');
        if (fit) li.append(el('span', 'fp-size-dim-fit', fit));
      } else {
        li.dataset.within = 'not-compared';
        li.append(el('span', 'fp-size-dim-words', `${X.LABELS[dim] || dim}: not compared${x && typeof x.why === 'string' && x.why ? ` — ${x.why}` : ''}`));
      }
      return li;
    });
    const list = el('ul', 'fp-size-dims');
    list.append(...items);
    const ranked = compared.filter((s) => typeof s.rank === 'number').length;
    const foot = typeof row.unranked === 'string' && row.unranked ? row.unranked
      : typeof row.rank === 'number' ? `Ranked ${row.rank} of ${ranked} by Fynd’s comparison.` : '';
    const offered = (state.product && Array.isArray(state.product.sizes) ? state.product.sizes : []).find((s) => sizeKey(s.size) === sizeKey(row.size));
    const parts = [head, list];
    if (foot) parts.push(el('p', 'fp-small', foot));
    if (offered && offered.available === false) parts.push(el('p', 'fp-small', 'Not on offer on the page.'));
    box.replaceChildren(...parts);
    box.dataset.size = row.size;
    box.hidden = false;
  }
  function confirmProduct(event) {
    event.preventDefault();
    const name = $('p-name').value.trim();
    /* locked: a kind the product's name says Fynd doesn't compare is never replaced by one chosen here */
    if (unsupportedKind()) {
      state.product = Object.assign({}, state.product, { name: name || null, brand: $('p-brand').value.trim() || null });
      drawUnsupported();
      if (state.view === 'review') { drawReviewProblems(); drawReferences(); return; }
      advance();
      return;
    }
    const type = $('p-type').value;
    if (!type) { $('product-error').textContent = 'Choose what kind of garment this is: Fynd compares hoodies, sweatshirts and T-shirts.'; $('p-type').focus(); return; }
    state.type = type;
    state.product = Object.assign({}, state.product, { name: name || null, brand: $('p-brand').value.trim() || null });
    /* on the one page, the product is edited in place: the chart read stays as it is */
    if (state.view === 'review') { drawReviewProblems(); drawReferences(); return; }
    advance();
  }

  /* ---------- 3. the size charts on the page ---------- */
  const KIND_WORDS = { 'finished-garment': 'Garment measurements', body: 'Body measurements', 'not-stated': 'Doesn’t say' };
  /* What to open on the page for the garment's own measurements: this retailer's own instruction (retailers.js),
     else the page's own product-level chart control, by its words (state.chartControl: open-chart.js's rules — beside
     the sizes, never the site's navigation, header or footer); else nothing. Fynd opens nothing itself here
     (only a fresh press may open the page's own chart control, once: openChart).
     The instruction ends with the card's own primary action, Read again (read({ how: 'retry' })): it reads the page
     again and shows the chart, and the shopper's Compare compares — it never compares on its own (only a fresh press
     of the toolbar or the on-page button does, autoCompare). So no instruction here sends the shopper back to Fynd's
     button. For UNIQLO and Zara, whose pages Fynd knows, the card's own words; for any other known shop, its hint
     with the card's action named. */
  const READ_AGAIN = {
    'uniqlo-us': 'Open “Size guide” on the page and choose its Product Size tab, then click Read again.',
    'zara-us': 'Click “Product measurements” under the size selector, then click Read again.'
  };
  /* this shop's own instruction for where its garment chart is (retailers.js), or null. A shop's note that its guide
     shows body measurements only is no instruction and no verdict: what a chart lists is read from the chart itself
     (bodyVerdict), never taken from the retailer's name — the note stays for Find Fit's store tips, which pick the
     shops whose garment charts can be read */
  function shopInstruction() {
    const Retail = typeof FyndRetailers !== 'undefined' ? FyndRetailers : null; // retailers.js: a global binding, not a window property
    const known = state.tab && state.tab.url && Retail ? Retail.match(state.tab.url) : null;
    if (known && known.retailer && READ_AGAIN[known.retailer.id]) return READ_AGAIN[known.retailer.id];
    const hint = known && known.retailer && typeof known.retailer.chartHint === 'string' ? known.retailer.chartHint : '';
    if (hint && !/body measurements only/i.test(hint)) return hint.replace(/click Fynd again/g, 'click Read again');
    return null;
  }
  function chartWhere() {
    const shop = shopInstruction();
    if (shop) return shop;
    /* the one product-level chart control open-chart.js is sure of (state.chartControl), never the first one the page has */
    const button = typeof state.chartControl === 'string' && state.chartControl.trim() ? state.chartControl : null;
    return button ? `This page has “${button.trim().slice(0, 60)}”: open it, show the garment’s own measurements (often “product” or “garment” measurements, not body sizes), then click Read again.` : null;
  }
  /* The next-step card's heading, when no chart Fynd can use is on the page yet: this retailer's own control, only for a
     shop whose page Fynd knows (retailers.js); the size-guide button collect.js found, by its own words; else a neutral
     step. The instruction under it is measure-text's, as ever */
  const OPEN_WORDS = { 'uniqlo-us': 'Open UNIQLO’s “Size guide”', 'zara-us': 'Open Zara’s “Product measurements”' };
  function nextStepTitle(bodyOnly) {
    /* the chart read lists body measurements only: the verdict, never "open the chart" for a chart already read */
    if (bodyVerdict()) return 'Body measurements only';
    const Retail = typeof FyndRetailers !== 'undefined' ? FyndRetailers : null;
    const known = state.tab && state.tab.url && Retail ? Retail.match(state.tab.url) : null;
    if (known && known.retailer && OPEN_WORDS[known.retailer.id]) return OPEN_WORDS[known.retailer.id];
    if (bodyOnly) return 'Only body sizes on this page';
    /* the one product-level chart control open-chart.js is sure of (state.chartControl), never the first one the page has */
    const button = typeof state.chartControl === 'string' && state.chartControl.trim() ? state.chartControl : null;
    if (button) return `Open the page’s “${button.trim().slice(0, 40)}”`;
    return 'Open the product’s size chart';
  }
  /* the card as a next step (no chart to use yet: Read again first, manual entry beside it), or as the chart choice */
  function drawMeasureStep(next, bodyOnly) {
    $('measure-eyebrow').hidden = !next;
    $('measure-title').textContent = next ? nextStepTitle(bodyOnly) : 'Its measurements';
    $('v-measure').dataset.next = String(next);
    /* beside the verdict, Read again is there (a product tab the shopper opens later), never the step asked for */
    $('measure-reread').className = next && !bodyVerdict() ? 'btn btn-primary' : 'btn btn-secondary';
  }
  function drawCharts() {
    const list = state.charts ? state.charts.list : [];
    const unread = state.charts && state.charts.unread ? state.charts.unread : [];
    const box = $('charts');
    box.replaceChildren();
    drawOpened();
    const hint = chartWhere();
    drawMeasureStep(!list.some((c) => c.measures !== 'body') && !unread.length, list.length > 0 && !unread.length);
    /* typed-in measurements would be a comparison Fynd doesn't make for this kind */
    $('manual-entry').hidden = Boolean(unsupportedKind());
    if (!list.length && !unread.length) {
      track('extraction_unavailable');
      /* no control Fynd is sure is this product's (open-chart.js): said as that, never a control elsewhere on the page */
      $('measure-text').textContent = hint
        ? `No size chart found on this page. ${hint} Or enter the garment’s measurements by hand from its chart.`
        : 'Fynd couldn’t identify an accessible size chart on this product page. If the page has one for this product, open it and show the garment’s own measurements (not body sizes), then click Read again. Or enter the garment’s measurements by hand from its chart.';
      $('use-chart').hidden = true;
      show('measure');
      ensureReferences();
      return;
    }
    const usable = list.filter((c) => c.measures !== 'body');
    if (!usable.length && !unread.length) track('extraction_body_only');
    /* a table whose words say neither garment nor body: offered, and said so — never taken for the garment's */
    const unstated = usable.length && !usable.some((c) => c.measures === 'finished-garment') ? ' Its words don’t say whether it measures the garment or the body, so Fynd can’t verify what the measurements represent.' : '';
    $('measure-text').textContent = usable.length
      ? `${list.length + unread.length > 1 ? 'Fynd found more than one table. Choose the one with the garment’s own measurements.' : 'Fynd found this table on the page.'}${unstated}`
      : unread.length
        ? 'Fynd found a table that looks like a size chart, but couldn’t read its headings on its own. It can ask its AI to suggest how to read it, for you to check.'
        /* the chart read lists body measurements only (bodyVerdict): said at once, by what was read */
        : bodyVerdict()
          ? bodyVerdictText()
          : `This page’s chart measures the body each size is for, not the garment, so Fynd can’t compare it with your garment. ${hint || 'If the shop also has product (garment) measurements, open them on the page, then click Read again.'} Or enter the garment’s measurements by hand.`;
    $('use-chart').hidden = !usable.length && !unread.length;
    const preferred = list.find((c) => c.measures === 'finished-garment') || usable[0] || null;
    list.forEach((c) => {
      const li = el('li');
      const label = el('label', 'fp-option');
      const radio = el('input');
      radio.type = 'radio';
      radio.name = 'chart';
      radio.value = String(c.index);
      radio.disabled = c.measures === 'body';
      radio.checked = preferred === c;
      if (radio.disabled) label.dataset.disabled = 'true';
      const head = el('span', 'fp-option-head');
      const kind = el('span', 'fp-kind', KIND_WORDS[c.measures]);
      kind.dataset.kind = c.measures;
      head.append(radio, el('span', null, c.title || c.tab || `Table ${c.index + 1}`), kind);
      const detail = el('span', 'fp-option-detail', `${c.rows.length} sizes · ${c.columns.join(', ')} · ${c.unit === 'in' ? 'inches' : c.unit === 'cm' ? 'centimetres' : c.unit === 'both' ? 'inches and centimetres' : 'unit not stated'}${c.inDialog ? ' · in the open size guide' : ''}`);
      label.append(head, detail);
      if (c.measures === 'body') label.append(el('span', 'fp-option-detail', 'Body sizes — who each size is made for — can’t be compared with a garment.'));
      li.append(label);
      box.append(li);
    });
    /* tables shaped like a size chart that the deterministic reading couldn't label */
    unread.forEach((u, i) => {
      const li = el('li');
      const label = el('label', 'fp-option');
      const radio = el('input');
      radio.type = 'radio';
      radio.name = 'chart';
      radio.value = `u${u.rawIndex}`;
      radio.checked = !preferred && i === 0;
      const head = el('span', 'fp-option-head');
      const kind = el('span', 'fp-kind', 'Not read automatically');
      kind.dataset.kind = 'unread';
      head.append(radio, el('span', null, u.title || `Table ${u.rawIndex + 1}`), kind);
      label.append(head, el('span', 'fp-option-detail', `${u.sizes} sizes · ${u.columns.join(', ')}${u.inDialog ? ' · in the open size guide' : ''} · Fynd can ask its AI how to read it`));
      li.append(label);
      box.append(li);
    });
    show('measure');
    /* the shopper's garments, said beside the chart list (drawGarmentStatus): a comparison waits on the chart, not on them */
    ensureReferences();
  }
  function useChart() {
    const picked = document.querySelector('input[name="chart"]:checked');
    if (!picked) return;
    const tables = (state.raw && state.raw.tables) || [];
    if (picked.value.startsWith('u')) {
      /* a table only the AI-assisted reading can try */
      const rawTable = tables[Number(picked.value.slice(1))];
      state.chartIndex = null;
      if (rawTable) interpret(rawTable, null, ['unread']);
      return;
    }
    const chart = state.charts.list[Number(picked.value)];
    if (!chart || chart.measures === 'body') return;
    useChartAt(chart);
  }
  function useChartAt(chart, auto) {
    const tables = (state.raw && state.raw.tables) || [];
    state.chartIndex = chart.index;
    /* the kind as it now stands (Fynd's from the name, or the shopper's): a chest's method is inferred only for a top Fynd sizes */
    const review = X.startReview(chart, state.product, tables[chart.rawIndex], state.type);
    /* the fast path: Fynd's own reading, when it is enough — no model is asked */
    const needs = X.interpretationNeeds(review, tables[chart.rawIndex]);
    if (needs.length && tables[chart.rawIndex]) { interpret(tables[chart.rawIndex], review, needs); return; }
    state.review = review;
    state.path = 'deterministic';
    state.aiProblem = null;
    /* compared on its own only once the garments are known (ensureReferences → autoCompare), and only a reading
       that needs no one's check (X.isAutomatic); anything else waits for the shopper's Compare */
    state.auto = auto && X.isAutomatic(review) ? Object.assign({ review }, auto) : null;
    track(X.isAutomatic(review) ? 'extraction_automatic' : 'extraction_assisted');
    drawReview();
  }
  function manualEntry() {
    state.chartIndex = null;
    state.path = 'manual';
    state.aiProblem = null;
    state.review = X.emptyReview(state.product, state.type);
    if (!state.review.rows.length) state.review.rows.push({ size: '', available: null, cells: Object.fromEntries(state.review.columns.map((c) => [c.index, { raw: '', value: null, problem: 'empty', corrected: false }])) });
    drawReview();
  }

  /* ---------- 3b. the AI-assisted reading, on Fynd's server ---------- */
  const NEED_WORDS = {
    unread: 'its headings aren’t ones Fynd knows',
    'heading-rows': 'its headings run over more than one row',
    column: 'a column’s heading isn’t one Fynd can name',
    method: 'how some measurements are taken is written outside the headings',
    unit: 'its unit isn’t stated where Fynd looks'
  };
  function aiProblemWords(p) {
    if (!p) return 'The AI reading didn’t answer.';
    const why = {
      'sign-in': 'Sign in to Fynd to use its AI chart reading.',
      'rate-limited': p.reason === 'over-limit' ? 'You’ve used your plan’s AI allowance for now.' : 'Too many chart readings just now — try again in a few minutes.',
      'too-large': 'This table is too large for the AI reading.',
      unsupported: 'Fynd’s AI reading can’t make out this table’s layout.',
      unavailable: p.reason === 'ai-rate-limited' ? 'The AI reading is busy right now.' : 'The AI reading isn’t available right now.',
      timeout: 'The AI reading took too long.',
      offline: 'Fynd couldn’t be reached.',
      invalid: 'Fynd couldn’t send this table.',
      server: p.reason === 'ai-invalid-response' ? 'The AI’s answer didn’t follow Fynd’s rules, so Fynd ignored it.' : 'The AI reading failed.'
    };
    return why[p.kind] || 'The AI reading failed.';
  }
  /* base: Fynd's own reading of the chart (kept on any failure), or null for a table it couldn't read */
  async function interpret(rawTable, base, needs) {
    const ticket = ++state.interpreting;
    state.aiBase = base;
    $('interpreting-text').textContent = `Fynd read what it could, but ${needs.map((n) => NEED_WORDS[n] || n).join(', and ')}. Asking Fynd’s AI to suggest how to read it…`;
    show('interpreting');
    const got = await API.interpretChart(X.aiRequest(rawTable, state.type));
    if (ticket !== state.interpreting) return;
    if (got.ok && got.data && (got.data.status === 'proposed' || (got.data.status === 'insufficient-evidence' && (got.data.rows || []).length))) {
      track('extraction_ai_assisted');
      state.review = X.reviewFromInterpretation(got.data, state.product, state.aiBase);
      state.path = got.data.status === 'proposed' ? 'ai' : 'ai-insufficient';
      state.aiProblem = null;
      drawReview();
      return;
    }
    if (got.ok && got.data && got.data.status === 'body-chart') {
      /* the page's own words say body measurements: never compared, whatever anyone suggests */
      drawCharts();
      $('measure-text').textContent = 'This table gives body measurements — who each size is made for — not the garment’s own, so Fynd can’t compare it with your garment. Open the garment measurements on the page and read it again, or enter them by hand.';
      return;
    }
    track(state.aiBase ? 'extraction_assisted' : 'extraction_unavailable');
    /* any failure: Fynd's own reading is kept, for the shopper to correct — never a made-up one */
    state.aiProblem = got.ok ? { kind: 'unsupported', reason: got.data && got.data.status } : got.problem;
    keepOwnReading('ai-unavailable');
  }
  function keepOwnReading(path) {
    state.path = path;
    if (state.aiBase) {
      state.review = state.aiBase;
      /* what made Fynd ask is still unresolved: the shopper checks it */
      const why = 'Fynd couldn’t read part of this chart reliably on its own: check every column, method and the unit against the chart.';
      if (!state.review.checks.includes(why)) state.review.checks.unshift(why);
    }
    else { state.review = X.emptyReview(state.product, state.type); if (!state.review.rows.length) state.review.rows.push({ size: '', available: null, cells: Object.fromEntries(state.review.columns.map((c) => [c.index, { raw: '', value: null, problem: 'empty', corrected: false }])) }); }
    drawReview();
  }

  /* ---------- 4. review and correct ---------- */
  const METHOD_CHOICES = {
    chestWidth: [['flat-width-armpit-to-armpit', 'Flat, armpit to armpit'], ['garment-circumference', 'All the way around'], ['not-stated', 'The chart doesn’t say']],
    shoulderWidth: [['seam-to-seam', 'Seam to seam'], ['broadest-part-of-shoulders', 'Broadest part of the shoulders'], ['not-stated', 'The chart doesn’t say']],
    bodyLength: [['high-point-shoulder-to-hem', 'Top of the shoulder to hem'], ['center-back-to-hem', 'Centre back of the neck to hem'], ['not-stated', 'The chart doesn’t say']],
    sleeveLength: [['shoulder-seam-to-cuff', 'Shoulder seam to cuff'], ['center-back-to-cuff', 'Centre back of the neck to cuff'], ['not-stated', 'The chart doesn’t say']],
    /* the lower body's own, each as the registry names it (api/_sizing/methods.js) — a flat width and one all the way
       around are different measurements, never converted */
    waistWidth: [['flat-waistband-width', 'Flat, across the waistband'], ['waist-circumference', 'All the way around'], ['not-stated', 'The chart doesn’t say']],
    hipWidth: [['flat-hip-width', 'Flat, across the hips'], ['hip-circumference', 'All the way around'], ['not-stated', 'The chart doesn’t say']],
    inseam: [['crotch-seam-to-hem', 'Crotch seam to hem'], ['not-stated', 'The chart doesn’t say']],
    frontRise: [['crotch-seam-to-front-waistband', 'Crotch seam to the front waistband'], ['not-stated', 'The chart doesn’t say']],
    thighWidth: [['flat-thigh-width-below-crotch', 'Flat, just below the crotch'], ['not-stated', 'The chart doesn’t say']],
    outseam: [['waistband-top-to-hem', 'Waistband to hem'], ['not-stated', 'The chart doesn’t say']]
  };
  function select(options, value, label) {
    const s = el('select');
    s.setAttribute('aria-label', label);
    options.forEach(([v, t]) => { const o = el('option', null, t); o.value = v; if (v === value) o.selected = true; s.append(o); });
    return s;
  }
  /* why a method was inferred, once, in words — and its column's mark — while that method is still the one chosen */
  function drawInferred() {
    const r = state.review;
    const kept = r ? r.columns.filter((c) => c.inferred && c.method === c.inferred.method) : [];
    $('review-inferred').textContent = kept.map((c) => c.inferred.text).join(' ');
    $('review-inferred').hidden = !kept.length;
    document.querySelectorAll('[data-inferred-col]').forEach((n) => { n.hidden = !kept.some((c) => String(c.index) === n.dataset.inferredCol); });
  }
  function drawReview() {
    const r = state.review;
    const manual = r.source === 'shopper';
    $('review-title').textContent = manual ? 'Enter the measurements' : 'Check the measurements';
    $('review-text').textContent = manual
      ? 'Enter each size’s finished-garment measurements from the product’s chart — not body sizes — and how the chart measures each. Leave blank any it doesn’t give.'
      : 'Fynd read these from the page. Correct anything it got wrong, and say how the chart measures each one: Fynd compares only measurements taken the same way as your garment’s.';
    $('review-kind').textContent = manual ? ''
      /* the page's own statement with the table: quoted, as the evidence the confirmation was recorded from */
      : r.measures === 'finished-garment' && r.measuresEvidence ? `The page says, with this table: “${r.measuresEvidence.text}”`
      : r.measures === 'finished-garment' && r.nearbyMeasures
      ? 'Text near this table says it gives the garment’s own measurements; the chart itself doesn’t say.'
      : r.measures === 'finished-garment'
        ? 'The page says this table measures the garment itself.'
        : X.SUBJECT_UNKNOWN;
    drawPath(r);
    /* the shopper confirms only a garment claim the page makes near the table, or their own typed
       measurements: never a chart the page doesn't say is the garment's (X.confirmable) */
    $('review-confirm-row').hidden = (r.measures === 'finished-garment' && !r.nearbyMeasures && !r.measuresEvidence) || !X.confirmable(r);
    $('review-confirm').checked = r.measuresConfirmed;
    $('review-unit').value = r.unit || '';
    const table = $('review-table');
    const head = el('tr');
    head.append(el('th', null, 'Size'));
    r.columns.forEach((c) => {
      const th = el('th');
      const box = el('div', 'fp-col-head');
      /* the chart's own family's measurements: a lower-body chart's waist, hips, inseam, rise, thigh and outseam */
      const dimChoices = [['', 'Not compared']].concat((r.family === 'lower_body' ? X.LOWER_DIMS : X.DIMS).map((d) => [d, X.LABELS[d]]));
      const dimSel = select(dimChoices, c.dim || '', `What the “${c.header}” column measures`);
      dimSel.dataset.col = String(c.index);
      dimSel.dataset.role = 'dim';
      box.append(el('span', null, c.header), dimSel);
      if (c.dim) {
        const how = select([['', 'How is it measured?']].concat(METHOD_CHOICES[c.dim]), c.method || '', `How the chart measures the ${X.LABELS[c.dim].toLowerCase()}`);
        how.dataset.col = String(c.index);
        how.dataset.role = 'method';
        box.append(how);
      }
      if (c.said) box.append(el('span', 'fp-col-said', `The page says: ${c.said}`));
      /* a method Fynd inferred from the chart's own proportions, never one the page said: marked so, while it is still the one chosen */
      if (c.inferred) { const n = el('span', 'fp-col-said', 'Inferred from the chart'); n.dataset.inferredCol = String(c.index); box.append(n); }
      if (c.nearby) { const n = el('span', 'fp-col-ai', 'Method from text near the table — check it'); n.dataset.status = 'unresolved'; box.append(n); }
      if (c.ai) {
        const note = el('span', 'fp-col-ai', c.ai.status === 'proposed'
          ? (c.ai.basis === 'ai-reading' ? 'Suggested by AI' : c.ai.evidence && c.ai.evidence.method ? 'Method found by AI' : 'Read from the heading')
          : c.ai.status === 'unresolved' ? `Not resolved: ${c.ai.reasons[0] || 'choose it yourself'}` : 'Not a measurement Fynd compares');
        note.dataset.status = c.ai.status;
        box.append(note);
      }
      th.append(box);
      head.append(th);
    });
    const thead = el('thead');
    thead.append(head);
    const tbody = el('tbody');
    r.rows.forEach((row, ri) => {
      const tr = el('tr');
      const th = el('th');
      if (manual) {
        const size = el('input');
        size.value = row.size;
        size.dataset.row = String(ri);
        size.dataset.role = 'size';
        size.setAttribute('aria-label', 'Size');
        th.append(size);
      } else th.textContent = row.size;
      tr.append(th);
      r.columns.forEach((c) => {
        const cell = row.cells[c.index];
        const td = el('td');
        const input = el('input');
        input.inputMode = 'decimal';
        input.value = typeof cell.value === 'number' ? String(cell.value) : cell.raw;
        input.dataset.row = String(ri);
        input.dataset.col = String(c.index);
        input.dataset.role = 'value';
        input.setAttribute('aria-label', `Size ${row.size || ri + 1}, ${c.header}`);
        if (cell.problem && cell.problem !== 'empty') input.dataset.problem = cell.problem;
        if (cell.corrected) input.dataset.corrected = 'true';
        if (cell.raw && typeof cell.value !== 'number') input.title = `The page says “${cell.raw}”, which isn’t a single number`;
        td.append(input);
        tr.append(td);
      });
      tbody.append(tr);
    });
    if (manual) {
      const tr = el('tr');
      const td = el('td');
      td.colSpan = r.columns.length + 1;
      const add = el('button', 'link-button', 'Add a size');
      add.type = 'button';
      add.id = 'review-add-size';
      td.append(add);
      tr.append(td);
      tbody.append(tr);
    }
    table.replaceChildren(thead, tbody);
    show('review');
    drawSummary(r);
    const problems = drawReviewProblems();
    /* open when there's anything to check or enter; a clean automatic reading stays folded — and so does a kind Fynd
       doesn't compare, whose measurements are there to look at, not to correct */
    $('review-details').open = !unsupportedKind() && (manual || problems.length > 0 || !X.isAutomatic(r));
    drawInferred();
    syncFindFit();
    ensureReferences();
  }
  /* "Send to Find Fit": the product as its page names it (FyndPayload.build, the popup's own
     payload), on the shopper's press only. With it, the chart the page gave — only when the
     chart in hand is the page's own table, read without the AI, and Find Fit can set it out
     for the shopper to confirm (readyForFindFit). Never the shopper's corrections, an
     AI-assisted reading, or a chart typed by hand. Otherwise the product goes alone, without
     a chart (productOnly): a product whose chart can't go is still a product. Nothing is
     stored here: a press hands it, in the address fragment (#fynd-chart=…), to the Find Fit
     tab already open, else a new one (handoff.js), each press with its own transfer id. */
  let toSend = null;
  let sending = false;
  /* the product alone, as its page names it (FyndPayload.build with no chart), when Find Fit may
     take it (productOnly: an https product page, a name the page gives it) — else null */
  function productOnlyPayload() {
    const p = state.product;
    if (!P || !SITE || !state.raw || !p || !(p.found || p.identified)) return null;
    const bare = P.validate(P.build(state.raw, null));
    return bare.payload && !P.productOnly(bare.payload).error ? bare.payload : null;
  }
  /* several Find Fit tabs open, none traced to the product: the press's own transfer, held for the shopper's choice */
  let choosing = null;
  function syncFindFit() {
    toSend = null;
    /* what can be sent has been worked out again: a choice held for an earlier press is let go */
    choosing = null;
    $('review-findfit-choose').hidden = true;
    const r = state.review;
    /* a page that only names a product (name-only): the product alone, never a chart */
    const nameOnly = state.view === 'problem';
    /* the chart list on show, with more than one chart Find Fit could take: none chosen for the shopper */
    let several = false;
    if (nameOnly ? ['name-only', 'uncertain'].includes(state.lastProblem) : Boolean(P && SITE && state.raw && state.product && state.product.found)) {
      /* a chart as the page gives it, that Find Fit can set out (FyndPayload.confirmableInFindFit): ready to
         compare once ticked there (readyForFindFit), or with how some columns are measured still to be
         said by the shopper from the retailer's own guide — never filled in here */
      const sendable = (i) => {
        const checked = P.validate(P.build(state.raw, i));
        return checked.payload && P.confirmableInFindFit(checked.payload) && P.encode(checked.payload).length <= P.MAX_ENCODED ? checked.payload : null;
      };
      if (state.view === 'review' && r && r.source === 'page-table' && r.interpretedBy !== 'ai' && typeof state.chartIndex === 'number') {
        const payload = sendable(state.chartIndex);
        if (payload) toSend = { payload, chart: true, ready: P.readyForFindFit(payload) };
      } else if (state.view === 'measure' && state.charts && state.charts.list.length) {
        /* the chart list, before Use chart: the one chart Find Fit could take goes with the product —
           only when exactly one could; with several, the shopper picks one first */
        const fits = state.charts.list.map((c, i) => sendable(i)).filter(Boolean);
        if (fits.length === 1) toSend = { payload: fits[0], chart: true, ready: P.readyForFindFit(fits[0]) };
        several = fits.length > 1;
      }
      if (!toSend) {
        const bare = productOnlyPayload();
        if (bare) toSend = { payload: several ? Object.assign({}, bare, { chartAbsent: 'several-charts' }) : bare, chart: false };
      }
    }
    const charts = state.charts ? state.charts.list.length + (state.charts.unread || []).length : 0;
    /* What the product-only note says of the page's charts: a garment chart this panel has read is compared here,
       in the panel — never "no chart" when the panel holds one; a page whose charts all measure the body says so */
    const list = state.charts ? state.charts.list : [];
    const garmentChart = list.some((c) => c.measures === 'finished-garment');
    const bodyOnly = list.length > 0 && list.every((c) => c.measures === 'body') && !(state.charts.unread || []).length;
    const unsent = garmentChart && unsupportedKind()
      ? 'Only the product goes to Find Fit: it can’t take this chart as read from the page.'
      : garmentChart
      ? 'Fynd has read this page’s garment chart and compares it here, in this panel. Only the product goes to Find Fit: it can’t take this chart as read from the page.'
      : bodyOnly ? 'No chart goes with it: this page’s chart measures the body, not the garment.'
        : 'No chart goes with it: Find Fit can’t set this page’s chart out for you to check.';
    $('review-findfit-note').textContent = !toSend ? ''
      : toSend.chart
        ? `Sends this product and its chart, as read from the page, to Find Fit — into the Find Fit tab you have open, or a new one — for you to check against the product page there before anything is compared.${toSend.ready ? '' : ' The chart doesn’t say how some measurements are taken: Find Fit asks you what the retailer’s own size guide says, and leaves out any it doesn’t say.'} Corrections made here aren’t carried over. Nothing is saved. Find Fit shows it as a shopper-imported chart, never a reviewed or verified Fynd record.`
        : `Sends this product as its page names it — its name, brand, photo and link — to Find Fit: into the Find Fit tab you have open, or a new one. ${several ? 'No chart goes with it: this page has more than one chart Find Fit could use — choose one and press Use chart to send it with the product.' : charts ? unsent : 'No size chart was found on this page, so none goes with it.'} ${garmentChart && !several ? 'Find Fit compares nothing for it until it has a chart it can use.' : 'Nothing is compared until Find Fit has a chart it can use.'} Nothing is saved.`;
    $('review-findfit-row').hidden = !toSend;
    $('review-findfit-note').hidden = !toSend;
    /* the panel compares this page's chart itself: Send to Find Fit is folded away, there for the shopper to open;
       Find Fit the way on (no chart here, or one it takes): open. Set only when that changes — a fold the shopper
       opened or closed stays as they left it */
    const fold = $('findfit-fold');
    fold.hidden = !toSend;
    if (nameOnly && toSend) $('settings').open = true;
    const folded = Boolean(toSend && !toSend.chart && garmentChart && !several);
    if (fold.dataset.folded !== String(folded)) { fold.open = !folded; fold.dataset.folded = String(folded); }
    syncConfirm();
    $('review-share-row').hidden = !shareBody();
  }
  /* A page Fynd can't tell is one product (extract.js pageIs uncertain): nothing goes to Find Fit until the
     shopper ticks that it is the product they mean — said plainly, with its name as the page gives it.
     A page that plainly isn't one product never gets this far (no Send at all) */
  const mustConfirm = () => Boolean(toSend && state.product && state.product.pageIs === 'uncertain');
  function syncConfirm() {
    const ask = mustConfirm();
    $('review-findfit-confirm-row').hidden = !ask;
    $('review-findfit-confirm').checked = ask && state.identityConfirmed;
    $('review-findfit-confirm-label').textContent = ask ? `This page is one specific product: “${(toSend.payload.product && toSend.payload.product.name) || toSend.payload.page.title}”` : '';
    $('review-findfit').disabled = ask && !state.identityConfirmed;
    /* why Send waits, for a screen reader too: the confirmation's own words */
    if (ask) $('review-findfit').setAttribute('aria-describedby', 'review-findfit-confirm-note'); else $('review-findfit').removeAttribute('aria-describedby');
  }
  /* each press its own transfer: 16 random bytes, base64url */
  function transferId() {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  const SENT_WORDS = {
    opener: 'Sent to the Find Fit tab you opened this shop from.',
    'open-tab': 'Sent to the Find Fit tab you have open.',
    chosen: 'Sent to the Find Fit tab you chose.',
    'new-tab': 'No Find Fit tab was open, so Find Fit opened in a new tab. A garment you chose in another Find Fit tab, for that visit only, isn’t in this one: choose it again, or sign in to use one you saved.',
    failed: 'Find Fit couldn’t be opened. Press Send to Find Fit again.'
  };
  /* the opener background.js kept for a tab as Chrome made it (handoff.js uses it where Chrome no longer says) */
  async function openerOf(tabId) {
    const key = `opener:${tabId}`;
    try { const got = await chrome.storage.session.get(key); return typeof got[key] === 'number' ? got[key] : undefined; } catch (err) { return undefined; }
  }
  async function sendToFindFit() {
    if (!toSend || sending) return;
    /* never without the shopper's word, where Fynd can't tell it is one product */
    if (mustConfirm() && !state.identityConfirmed) return;
    choosing = null;
    $('review-findfit-choose').hidden = true;
    const text = P.encode(Object.assign({}, toSend.payload, { id: transferId() }));
    const status = $('review-findfit-status');
    if (text.length > P.MAX_ENCODED) { status.textContent = 'This product is too long to send to Find Fit.'; return; }
    const Handoff = typeof FyndHandoff !== 'undefined' ? FyndHandoff : null; // handoff.js: a global binding
    if (!Handoff) { status.textContent = SENT_WORDS.failed; return; }
    sending = true;
    $('review-findfit').setAttribute('aria-busy', 'true');
    status.textContent = 'Sending to Find Fit…';
    let got;
    try { got = await Handoff.send(chrome, SITE, text, state.tab ? state.tab.id : null, { openerOf }); } catch (err) { note('send to Find Fit', err); got = { how: 'failed' }; }
    sending = false;
    $('review-findfit').setAttribute('aria-busy', 'false');
    if (got && got.how === 'ambiguous' && got.choices.length) {
      /* never a guess: nothing sent until the shopper says where */
      choosing = { text, tabId: got.choices[0] };
      status.textContent = `You have ${got.choices.length} Find Fit tabs open, and Fynd can’t tell which one you came from. Nothing has been sent: choose where it goes.`;
      $('review-findfit-choose').hidden = false;
      return;
    }
    status.textContent = SENT_WORDS[got && got.how] || SENT_WORDS.failed;
  }
  /* the shopper's choice, for the transfer held: the Find Fit tab used last, or a new one */
  async function sendChosen(toNew) {
    const Handoff = typeof FyndHandoff !== 'undefined' ? FyndHandoff : null;
    if (!choosing || sending || !Handoff) return;
    /* the held transfer goes only while the shopper's word still stands, where Fynd can't tell it is one product */
    if (mustConfirm() && !state.identityConfirmed) { choosing = null; $('review-findfit-choose').hidden = true; return; }
    const { text, tabId } = choosing;
    choosing = null;
    $('review-findfit-choose').hidden = true;
    sending = true;
    $('review-findfit-status').textContent = 'Sending to Find Fit…';
    let got;
    try { got = toNew ? await Handoff.openNew(chrome, SITE, text) : await Handoff.sendTo(chrome, SITE, text, tabId); } catch (err) { note('send to Find Fit', err); got = { how: 'failed' }; }
    sending = false;
    $('review-findfit-status').textContent = toNew && got && got.how === 'new-tab' ? 'Opened Find Fit in a new tab.' : SENT_WORDS[got && got.how] || SENT_WORDS.failed;
  }

  /* ---------- sharing the chart with Fynd (api/_intake.js) ----------
     Offered for a chart read from the page's own table (not an AI reading,
     not one typed by hand), whose columns and rows are still the page's.
     What is sent: the page's chart exactly as read (FyndPayload.build) and,
     apart from it, what the shopper confirmed or corrected — a body chart
     stays a body chart. Nothing is sent until the shopper has seen it all,
     ticked the box and pressed Share. Nothing about it is kept in this
     browser: the reference Fynd answers with is shown, not stored. */
  const SHARE_TYPES = ['hoodies', 'sweatshirts', 'tshirts'];
  function shareBody() {
    const r = state.review;
    if (!P || !API.shared || !r || r.source !== 'page-table' || r.interpretedBy === 'ai' || typeof state.chartIndex !== 'number' || !state.raw) return null;
    const checked = P.validate(P.build(state.raw, state.chartIndex));
    const payload = checked.payload;
    if (!payload || !payload.chart || !P.productPage(payload.page.url)) return null;
    const c = payload.chart;
    if (c.rows.length !== r.rows.length || r.columns.some((col) => c.columns[col.index] !== col.header)) return null;
    const body = c.measures === 'body';
    const columns = c.columns.map((header, i) => {
      const col = r.columns.find((x) => x.index === i);
      if (body || !col || !col.dim) return { dimension: null, method: null };
      return { dimension: col.dim, method: col.method || null };
    });
    const corrections = [];
    r.rows.forEach((row, i) => r.columns.forEach((col) => {
      const cell = row.cells[col.index];
      if (cell && cell.corrected) corrections.push({ row: i, col: col.index, value: cell.value === null || cell.value === undefined ? '' : String(cell.value) });
    }));
    return {
      payload,
      review: {
        category: SHARE_TYPES.includes(state.type) ? state.type : null,
        measures: body ? 'body' : r.measuresConfirmed && X.confirmable(r) ? 'finished-garment' : null,
        unit: r.unit === 'in' || r.unit === 'cm' ? r.unit : null,
        columns,
        corrections: body ? [] : corrections
      }
    };
  }
  let sharing = null;
  async function openShare() {
    sharing = shareBody();
    if (!sharing) return;
    const { payload, review } = sharing;
    const c = payload.chart;
    const summary = $('share-summary');
    summary.replaceChildren();
    [
      ['Page', payload.page.url],
      ['Product', [payload.product.brand, payload.product.name].filter(Boolean).join(' · ') || 'not named on the page'],
      ['Product code', payload.product.code || 'not on the page'],
      ['Photo address', payload.product.imageUrl || 'none'],
      ['What the chart measures', c.measures === 'body' ? 'the body each size is for' : c.measures === 'finished-garment' ? 'the garment itself' : 'not stated by the page'],
      ['Unit on the page', c.unit || 'not stated']
    ].forEach(([k, v]) => summary.append(el('li', null, `${k}: ${v}`)));
    const table = $('share-table');
    table.replaceChildren();
    const head = el('tr');
    head.append(el('th', null, 'Size'));
    c.columns.forEach((h) => head.append(el('th', null, h)));
    table.append(head);
    c.rows.forEach((row) => {
      const tr = el('tr');
      tr.append(el('th', null, row.size));
      row.values.forEach((v) => tr.append(el('td', null, v)));
      table.append(tr);
    });
    const yours = $('share-yours');
    yours.replaceChildren();
    if (review.category) yours.append(el('li', null, `Type: ${X.TYPES ? X.TYPES[review.category] || review.category : review.category}`));
    yours.append(el('li', null, `Measures: ${review.measures === 'body' ? 'the body' : review.measures === 'finished-garment' ? 'the garment itself (you confirmed)' : 'not confirmed'}`));
    if (review.unit) yours.append(el('li', null, `Unit: ${review.unit === 'cm' ? 'centimetres' : 'inches'}`));
    review.columns.forEach((col, i) => { if (col.dimension) yours.append(el('li', null, `“${c.columns[i]}”: ${X.LABELS[col.dimension] || col.dimension}${col.method ? ` — ${col.method}` : ''}`)); });
    review.corrections.forEach((x) => yours.append(el('li', null, `Corrected ${c.rows[x.row].size}, “${c.columns[x.col]}”: ${c.rows[x.row].values[x.col]} → ${x.value || '(blank)'}`)));
    $('share-consent').checked = false;
    $('share-send').disabled = true;
    $('share-error').textContent = '';
    $('share-signin').hidden = true;
    $('share-consent-row').hidden = false;
    show('share');
    const signed = await API.shared.signedIn().catch(() => false);
    if (!signed) { $('share-signin').hidden = false; $('share-consent-row').hidden = true; $('share-send').disabled = true; }
  }
  async function sendShare() {
    if (!sharing || !$('share-consent').checked) return;
    $('share-send').disabled = true;
    $('share-error').textContent = '';
    const got = await API.shared.share(sharing);
    if (got.ok) {
      const d = got.data || {};
      $('shared-title').textContent = 'Shared — awaiting review';
      $('shared-text').textContent = d.duplicate
        ? 'This chart had already been shared with Fynd, and is awaiting review. It isn’t used for anyone’s size until a person at Fynd has checked it against the brand’s page.'
        : 'Thank you. A person at Fynd will check it against the brand’s own page. Until then it isn’t used for anyone’s size.';
      $('shared-id').textContent = d.submissionId ? `Reference: ${d.submissionId}` : '';
      sharing = null;
      show('shared');
      return;
    }
    const p = got.problem || {};
    $('share-error').textContent = p.reason === 'outcome-unknown'
      ? `Fynd couldn’t confirm whether this chart was saved. Sharing it again is safe: a chart already saved isn’t saved twice.${p.submissionId ? ` Reference: ${p.submissionId}` : ''}`
      : p.kind === 'sign-in' ? 'Sign in to Fynd in this browser to share a chart.'
      : p.kind === 'rate-limited' ? 'That’s as many charts as Fynd can take for now. Try again tomorrow.'
        : p.message || 'Fynd couldn’t take this chart just now. Nothing was saved.';
    $('share-send').disabled = !$('share-consent').checked;
  }
  /* what was read, in one line: sizes, measurements and where the unit came from */
  function drawSummary(r) {
    const cols = r.columns.filter((c) => c.dim);
    const listed = state.charts && typeof state.chartIndex === 'number' ? state.charts.list[state.chartIndex] : null;
    const unit = r.unit === 'in' ? 'inches' : r.unit === 'cm' ? 'centimetres' : null;
    const from = listed && listed.unitFrom === 'selected-control' && listed.unit === r.unit ? ' (the unit the page’s own switch has selected)' : '';
    const sizes = r.rows.filter((row) => cols.some((c) => row.cells[c.index] && typeof row.cells[c.index].value === 'number')).length;
    $('review-summary').textContent = r.source === 'shopper'
      ? 'Enter the product’s measurements from its chart below.'
      : `${sizes} size${sizes === 1 ? '' : 's'} · ${cols.map((c) => X.LABELS[c.dim].toLowerCase()).join(', ') || 'no measurement mapped yet'} · ${unit ? `in ${unit}${from}` : 'unit not stated — choose it below'}`;
  }
  /* how this reading was made, and — for the AI-assisted one — each suggestion, its evidence, and what stays open */
  const PATH_WORDS = {
    deterministic: 'Read automatically from the page.',
    ai: 'Fynd’s AI suggested how to read this chart. Every value below is the page’s own; check each suggestion against the chart, then confirm.',
    'ai-insufficient': 'Fynd’s AI couldn’t find enough on the page to read this chart (no chest measurement it could show). Map the columns yourself, or enter the measurements by hand.',
    skipped: 'Fynd’s own reading, without the AI. Check and correct it.',
    manual: ''
  };
  function drawPath(r) {
    const path = state.path || (r.source === 'shopper' ? 'manual' : 'deterministic');
    const p = $('review-path');
    p.dataset.path = path;
    p.textContent = path === 'ai-unavailable'
      ? `${aiProblemWords(state.aiProblem)} Fynd kept its own reading${state.aiBase ? '' : ' — enter the measurements by hand'}; check and correct it.`
      /* Fynd's own reading of the page's table that still needs the shopper (X.isAutomatic: a claim or method only
         from text near it, a method the chart doesn't state, something uncertain): said as that — every value kept */
      : path === 'deterministic' && r.source === 'page-table' && !X.isAutomatic(r)
        ? 'Fynd read this table from the page and kept every value it read. Some of how it is read needs your confirmation: check the points below.'
        : (PATH_WORDS[path] || '');
    const ai = r.interpretedBy === 'ai';
    const items = [];
    const notes = (r.notes || []).slice();
    if (ai) {
      const label = (c) => (c.dim ? `${X.LABELS[c.dim]}${c.method ? `, ${(METHOD_CHOICES[c.dim].find(([v]) => v === c.method) || [null, c.method])[1].toLowerCase()}` : ''}` : 'not mapped');
      r.columns.filter((c) => c.ai && c.ai.status !== 'not-a-measurement').forEach((c) => {
        const quotes = [c.ai.evidence.header, c.ai.evidence.method].filter(Boolean).map((e) => `“${e.text}”`);
        items.push(`“${c.header}” → ${label(c)}${quotes.length ? ` (the page says ${quotes.join(' and ')})` : ''}`);
        if (c.ai.suggestion) notes.push(`“${c.header}”: text near the table says “${c.ai.suggestion.text}”. Choose that method yourself only if it applies to this chart.`);
      });
      if (r.ai.unit && r.ai.unit.status === 'conflicting') notes.push('The page gives more than one unit: choose the right one, or correct the values.');
      if (r.ai.unit && r.ai.unit.status === 'missing') notes.push('The chart doesn’t state its unit: choose it.');
      if (r.ai.unit && r.ai.unit.suggestion) notes.push(`Text near the table says “${r.ai.unit.suggestion.text}”. Choose that unit only if it applies to this chart.`);
      /* only where the shopper may confirm it: a model's claim alone (one a page's text aimed at it may
         have planted) never makes a chart the garment's, so it is never offered as something to confirm */
      if (r.ai.aiSuggestsMeasures && X.confirmable(r)) notes.push('These may be the garment’s own measurements, but the chart doesn’t say so: confirm it below only if you’re sure.');
      r.columns.filter((c) => c.ai && c.ai.status === 'unresolved').forEach((c) => notes.push(`“${c.header}”: ${c.ai.reasons.join(' ')}`));
      r.ai.ambiguities.forEach((a) => notes.push(`The AI noted: ${a}`));
      if (r.ai.ignoredText) notes.push(r.ai.ignoredText);
    } else (r.checks || []).forEach((t) => items.push(t));
    const box = $('review-check');
    box.hidden = !ai && !items.length && !notes.length;
    $('review-check-title').textContent = ai ? 'Fynd’s AI suggests:' : items.length ? 'Check before going on:' : '';
    $('review-check-list').replaceChildren(...items.map((t) => el('li', null, t)));
    $('review-check-notes').replaceChildren(...notes.map((t) => el('li', null, t)));
    $('review-check-confirm-row').hidden = !ai && !items.length;
    $('review-check-confirm-text').textContent = ai ? 'I’ve checked these suggestions against the chart on the page' : 'I’ve checked these against the chart on the page';
    $('review-check-confirm').checked = Boolean(r.checked);
  }
  function drawReviewProblems() {
    /* a kind Fynd doesn't compare: nothing is compared, so nothing is asked of the chart — said once, at the top (drawUnsupported) */
    const problems = unsupportedKind() ? [] : X.reviewProblems(state.review, state.type);
    $('review-problems').replaceChildren(...problems.map((t) => el('li', null, t)));
    updateCompare();
    return problems;
  }
  function onReviewChange(event) {
    const t = event.target;
    const r = state.review;
    if (!t || !r) return;
    if (t.id === 'review-unit') { r.unit = t.value || null; drawReviewProblems(); return; }
    if (t.id === 'review-confirm') { r.measuresConfirmed = t.checked && X.confirmable(r); drawReviewProblems(); return; }
    if (t.id === 'review-check-confirm') { r.checked = t.checked; drawReviewProblems(); return; }
    const col = r.columns.find((c) => String(c.index) === t.dataset.col);
    if (t.dataset.role === 'dim' && col) {
      const dim = t.value || null;
      /* one column per measurement: a measurement moved here leaves the column it was in */
      if (dim) r.columns.forEach((c) => { if (c !== col && c.dim === dim) { c.dim = null; c.method = null; } });
      col.dim = dim;
      col.method = dim ? X.methodSaid(dim, `${col.header} ${col.said || ''}`) : null;
      drawReview();
      return;
    }
    if (t.dataset.role === 'method' && col) { col.method = t.value || null; drawInferred(); drawReviewProblems(); return; }
    if (t.dataset.role === 'size') { r.rows[Number(t.dataset.row)].size = t.value.trim(); drawReviewProblems(); return; }
    if (t.dataset.role === 'value') {
      const cell = r.rows[Number(t.dataset.row)].cells[t.dataset.col];
      const parsed = X.parseValue(t.value);
      const was = cell.value;
      cell.value = parsed.value;
      cell.problem = t.value.trim() ? parsed.problem : 'empty';
      /* a value the shopper changed is theirs: marked, and sent as corrected */
      cell.corrected = r.source === 'shopper' ? false : (parsed.value !== was || Boolean(cell.corrected));
      if (r.source !== 'shopper') t.dataset.corrected = String(cell.corrected);
      if (cell.problem && cell.problem !== 'empty') t.dataset.problem = cell.problem; else delete t.dataset.problem;
      drawReviewProblems();
    }
  }

  /* ---------- 5. your garment: saved in this browser, on the Fynd profile, or added here ---------- */
  const Families = window.FyndGarmentFamilies;
  /* every kind's card word (assets/garment-families.js) */
  const TYPE_WORDS = Object.fromEntries(Families.IDS.map((id) => [id, Families.labelOf(id)]));
  /* a kind named inside a sentence: lower case, but a T-shirt keeps its capital */
  const kindWord = (t) => (TYPE_WORDS[t] || '').toLowerCase().replace(/^t-shirt/, 'T-shirt');
  /* the engine's own reference groups (api/_sizing/engine.js FAMILY; test-extension holds them equal) — a hint only: the server decides */
  const FAMILY = { hoodies: 'fleece', sweatshirts: 'fleece', knitwear: 'fleece', cardigans: 'fleece', tshirts: 'tees', polos: 'tees', shirts: 'tees', outerwear: 'outerwear', pants: 'long-bottoms', jeans: 'long-bottoms', sweatpants: 'long-bottoms', shorts: 'shorts' };
  /* Whether a saved garment may be this product's reference at all (assets/garment-families.js referenceOrder: any
     top for a top, any pair for a pair — never a top for bottoms, or bottoms for a top), and how near */
  const compatibleRef = (o) => Boolean(o && state.type && Families.compatible(state.type, o.type));
  const refRank = (o) => { const at = Families.referenceOrder(state.type).indexOf(o.type); return at < 0 ? 99 : at; };
  /* why a saved garment can't be this product's reference, in words: only ever another family altogether — any top
     stands in for any top, any pair for any pair */
  function notStandingIn(o) {
    const product = TYPE_WORDS[state.type] ? kindWord(state.type) : 'this product';
    return `Can’t be compared with ${product}: ${Families.familyOf(o.type) === 'lower_body' ? 'it is a lower-body garment' : 'it is a top'}, and Fynd never compares tops with bottoms.`;
  }
  /* what this product needs as its reference, in words: the kinds that may stand in for it */
  function needWords() {
    const kinds = Families.referenceOrder(state.type).filter((t) => R.TYPES.includes(t)).map((t) => kindWord(t));
    const list = kinds.length < 2 ? kinds.join('') : `${kinds.slice(0, -1).join(', ')} or ${kinds[kinds.length - 1]}`;
    const product = TYPE_WORDS[state.type] ? kindWord(state.type) : 'this product';
    return Families.familyOf(state.type) === 'lower_body'
      ? `Comparing ${product} needs a lower-body reference garment: add ${list} you own, measured laid flat. A top can’t stand in for it.`
      : `Comparing this ${product} needs a top you own as its reference — a T-shirt, hoodie, sweater, shirt or jacket alike — measured laid flat. Pants or shorts can’t stand in for it.`;
  }
  const R = window.FyndReferences;
  const store = chrome.storage.local;
  function link(text, path) {
    const a = el('a', null, text);
    a.href = `${SITE}${path}`;
    a.target = '_blank';
    a.rel = 'noopener';
    return a;
  }
  const keyOf = (source, type) => `${source}:${type}`;
  /* every garment the shopper can compare with: this browser's own, then the profile's (signed in) */
  function referenceOptions() {
    const out = [];
    (state.guests || []).forEach((x) => out.push({ key: keyOf('guest', x.id), source: 'guest', id: x.id, type: x.type, garment: x.garment }));
    R.TYPES.forEach((type) => { const g = state.garments && state.garments[type]; if (g && g.anchor) out.push({ key: keyOf('profile', type), source: 'profile', type, garment: g }); });
    return out;
  }
  const selectedReference = () => referenceOptions().find((o) => o.key === state.refKey) || null;
  /* "Use in Find Fit": a garment saved in this browser, handed to Find Fit as #fynd-garment=… (handoff.js),
     on the shopper's press only. Find Fit's step 1 asks for no measurement, so this is how a garment
     measured here reaches it: Find Fit checks it with the fit profile's own validator and uses it only
     once the shopper chooses it there. Offered for a garment Find Fit could compare with (its chest and
     at least two more, on the garment's own four), each press its own transfer id. Nothing is stored. */
  const FIND_FIT_DIMS = ['chestWidth', 'bodyLength', 'shoulderWidth', 'sleeveLength'];
  function findFitReady(garment) {
    const m = (garment && garment.anchor && garment.anchor.measurements) || {};
    const have = FIND_FIT_DIMS.filter((d) => typeof m[d] === 'number' && m[d] > 0);
    return Boolean(P && P.encodeGarment && SITE && typeof FyndHandoff !== 'undefined') && have.includes('chestWidth') && have.length >= 3;
  }
  const GARMENT_SENT = {
    opener: 'Sent to the Find Fit tab you opened this shop from.',
    'open-tab': 'Sent to the Find Fit tab you have open.',
    chosen: 'Sent to the Find Fit tab you used last.',
    'new-tab': 'Find Fit opened in a new tab with it.'
  };
  let sendingGarment = false;
  async function sendGarment(id) {
    const status = $('reference-findfit-status');
    const g = (state.guests || []).find((x) => x.id === id);
    if (!g || sendingGarment || !findFitReady(g.garment)) return;
    const text = P.encodeGarment(g.type, g.garment, transferId());
    if (text.length > P.MAX_GARMENT_ENCODED) { status.textContent = 'This garment is too long to send to Find Fit.'; return; }
    sendingGarment = true;
    status.textContent = 'Sending to Find Fit…';
    const opts = { openerOf, prefix: FyndHandoff.GARMENT_PREFIX };
    let got;
    try {
      got = await FyndHandoff.send(chrome, SITE, text, state.tab ? state.tab.id : null, opts);
      /* several Find Fit tabs: the one used last. Nothing is used there until the shopper chooses it */
      if (got && got.how === 'ambiguous' && got.choices.length) got = await FyndHandoff.sendTo(chrome, SITE, text, got.choices[0], opts);
    } catch (err) { note('send a garment to Find Fit', err); got = { how: 'failed' }; }
    sendingGarment = false;
    const where = GARMENT_SENT[got && got.how];
    status.textContent = where ? `${where} Choose “Use this garment” there to compare with it.` : 'Find Fit couldn’t be opened. Press Use in Find Fit again.';
  }
  /* the browser's garments at once; the profile's when Fynd answers — signed out is no obstacle */
  async function ensureReferences(again) {
    /* an ordinary redraw: what is known is drawn again, nothing asked */
    if (state.profileState !== 'unknown' && !again) { drawReferences(); return; }
    const ask = ++state.profileAsk;
    state.profileState = 'loading';
    state.guests = await R.load(store);
    if (ask !== state.profileAsk) return;
    drawReferences();
    const got = await API.savedGarments();
    if (ask !== state.profileAsk) return;
    if (got.ok) { state.garments = (got.data.profile && got.data.profile.garments) || {}; state.profileState = 'signed-in'; }
    else { state.garments = {}; state.profileState = got.problem.kind === 'sign-in' ? 'signed-out' : 'unavailable'; }
    drawReferences();
    /* every garment the shopper could choose is now known: the one place an automatic comparison is considered */
    autoCompare();
  }

  /* The comparison a fresh toolbar press asked for, without a second press — made only when nothing is left for the
     shopper to check or choose, by the same rules the Compare button follows (never looser), and at most once per
     press. Anything short of that leaves the one page as it is, with Compare. Considered once per read: the
     claim is let go here whatever happens, and any action of the shopper's in the panel lets it go too. */
  function autoCompare() {
    const a = state.auto;
    state.auto = null;
    if (!a || a.ticket !== state.reading || !claimed.has(a.pressId) || fired.has(a.pressId)) return;
    /* the reading this read made, unchanged, on the one page — Fynd's own, from the chart it chose */
    if (state.view !== 'review' || state.review !== a.review || state.path !== 'deterministic' || state.comparing) return;
    if (!X.isAutomatic(state.review) || X.reviewProblems(state.review, state.type).length) return;
    /* one product, as the page says it is (never a page Fynd can't tell is one) */
    if (!state.product || !state.product.found || state.product.pageIs !== 'product' || state.type !== state.product.type) return;
    /* the garments known: signed in, or signed out with this browser's own — never while loading, or when the profile couldn't be read */
    if (state.profileState !== 'signed-in' && state.profileState !== 'signed-out') return;
    /* (the garment editor may be open on its own, from before the profile answered: typing in it is the shopper's own action, which lets the claim go) */
    const o = selectedReference();
    if (!o || !compatibleRef(o) || !R.eligibility(o.garment, state.review, o.type).eligible) return;
    if (updateCompare().length || $('compare').disabled) return;
    fired.add(a.pressId);
    compare({ auto: true });
  }
  /* the shopper's own action in the panel, before Fynd compared on its own: from then on, comparing is theirs to press */
  ['input', 'change', 'click'].forEach((type) => document.addEventListener(type, (e) => { if (e.isTrusted) state.auto = null; }, true));
  function drawReferences() {
    /* the garments that may stand in for this product first, nearest kind first; the rest after, never chosen */
    const all = referenceOptions();
    const kin = all.filter(compatibleRef).sort((x, y) => refRank(x) - refRank(y));
    const options = kin.concat(all.filter((o) => !compatibleRef(o)));
    const review = state.review;
    /* chosen only beside a chart read: the one that can be compared with it (in the chart list, none is chosen yet) —
       and never one of another family, not even the only garment saved */
    const held = options.find((o) => o.key === state.refKey);
    if (review && (!held || !compatibleRef(held))) {
      const pick = kin.find((o) => R.eligibility(o.garment, review, o.type).eligible) || kin[0] || null;
      state.refKey = pick ? pick.key : null;
    }
    $('references').replaceChildren(...options.map((o) => {
      const a = o.garment.anchor;
      const unit = (a.measurements && a.measurements.unit) || '';
      const e = R.eligibility(o.garment, review, o.type);
      const fits = compatibleRef(o);
      const li = el('li');
      li.dataset.key = o.key;
      li.dataset.source = o.source;
      li.dataset.eligible = String(fits && e.eligible);
      li.dataset.compatible = String(fits);
      const label = el('label', 'fp-option');
      const radio = el('input');
      radio.type = 'radio';
      radio.name = 'reference';
      radio.value = o.key;
      radio.checked = fits && o.key === state.refKey;
      /* another family's garment: listed, never chosen */
      radio.disabled = !fits;
      if (!fits) label.dataset.disabled = 'true';
      const head = el('span', 'fp-option-head');
      head.append(radio, el('span', null, `${[a.brand, kindWord(o.type)].filter(Boolean).join(' ')}${a.size ? `, size ${a.size}` : ''}`));
      const have = R.measured(o.garment);
      const parts = R.DIMS.flatMap((d) => Object.entries(have[d]).map(([m, v]) => `${R.LABEL[d]} ${v} ${unit}${m === R.WAYS[d][0] ? '' : ` (${R.WAY_WORDS[m]})`}`));
      label.append(head,
        el('span', 'fp-option-detail', o.source === 'guest' ? 'Your own measurements, saved in this browser' : 'On your Fynd fit profile'),
        el('span', 'fp-option-detail', parts.length ? `Measured: ${parts.join(' · ')}` : 'No measurements yet'));
      const status = el('span', 'fp-option-status', !fits ? notStandingIn(o) : e.eligible
        ? `Compares with this chart on: ${e.compatible.map((d) => R.LABEL[d].toLowerCase()).join(', ')}.`
        : (e.lines.find((l) => l.why === 'unmeasured' || l.why === 'too-few') || e.lines[0] || { text: '' }).text);
      status.dataset.eligible = String(fits && e.eligible);
      label.append(status);
      /* another kind of the same family (a T-shirt beside a hoodie): its kind said, the comparison's own rules unchanged */
      if (fits && o.type !== state.type) label.append(el('span', 'fp-option-detail', `A ${Families.oneOf(o.type) || kindWord(o.type)} beside this ${Families.oneOf(state.type) || 'product'}: compared only on the measurements taken the same way.`));
      li.append(label);
      /* the browser's own: edited here; the profile's: only the other ways a chart asks for, saved to it */
      const askable = fits && o.source === 'profile' && !e.eligible && e.asks.length && e.asks.every((x) => R.WAYS[x.dim][1] === x.method);
      if ((o.source === 'guest' && fits) || askable) {
        const b = el('button', 'link-button', o.source === 'guest' ? (e.eligible ? 'Edit' : 'Add the missing measurements') : 'Add the missing measurements');
        b.type = 'button';
        b.dataset.edit = o.key;
        li.append(b);
      }
      /* this browser's own garment, to Find Fit (which asks no measurement of its own): only one Find Fit could compare with */
      if (o.source === 'guest' && findFitReady(o.garment)) {
        const b = el('button', 'link-button', 'Use in Find Fit');
        b.type = 'button';
        b.dataset.findfit = o.id;
        b.setAttribute('aria-label', `Use your ${[a.brand, kindWord(o.type)].filter(Boolean).join(' ')} in Find Fit`);
        li.append(b);
      }
      return li;
    }));
    $('reference-text').textContent = options.length
      ? 'Fynd compares every size with the garment you choose.'
      : `Add a garment you already own and like, with its own measurements laid flat. It’s kept in this browser — no Fynd account needed. ${LABEL_ONLY}`;
    const links = [];
    if (state.profileState === 'signed-out') links.push(el('span', null, 'Have a Fynd account? '), link('Sign in on Fynd', '/account.html'), el('span', null, ' to use your fit profile’s garments too.'));
    if (state.profileState === 'unavailable') links.push(el('span', null, 'Your Fynd profile’s garments couldn’t be loaded just now.'));
    if (state.profileState === 'signed-in') links.push(link('Edit your garments on Fynd', '/fit-profile.html'));
    $('reference-links').replaceChildren(...links);
    /* signed out is no obstacle; once signed in on Fynd, the profile's garments are one press away */
    $('reference-retry').hidden = !['unavailable', 'signed-out'].includes(state.profileState);
    $('reference-retry').textContent = state.profileState === 'signed-out' ? 'Load my Fynd garments' : 'Try again';
    $('ref-add').hidden = !$('ref-editor').hidden;
    /* no garment to compare with: the editor opened for one (marked as opened by itself). Once a garment is there — the
       profile's answered after the page was read — an editor opened only by that, untouched, closes again */
    /* no garment that may stand in for this product: the editor opened for one of a kind that may (marked as opened by
       itself) — a top saved for jeans is no reason not to ask for a pair */
    if (!kin.length && $('ref-editor').hidden && state.view === 'review' && !unsupportedKind()) { openEditor(null); $('ref-editor').dataset.auto = 'true'; }
    if (kin.length && !$('ref-editor').hidden && $('ref-editor').dataset.auto === 'true') { closeEditor(); $('ref-add').hidden = false; }
    updateCompare();
    drawGarmentStatus();
    drawRefSummary();
  }
  /* The garment in one row: the one chosen, or what to do when there is none. The garments, how they are kept and the
     links to the profile open behind Change — and open by themselves when the shopper has something to do there: no
     garment chosen yet, or the one chosen can't be compared with this chart */
  function drawRefSummary() {
    const o = state.view === 'results' && state.comparedWith ? state.comparedWith : selectedReference();
    const e = o && state.review ? R.eligibility(o.garment, state.review, o.type) : null;
    $('ref-summary-text').textContent = o ? garmentSummary(o) : (state.type && referenceOptions().length && !referenceOptions().some(compatibleRef) ? `No ${Families.familyOf(state.type) === 'lower_body' ? 'lower-body' : 'matching'} reference garment yet` : 'No garment chosen yet');
    $('ref-change').textContent = o ? 'Change' : 'Choose reference garment';
    /* opened for the shopper while there is something to do there, and closed again once there isn't — unless the
       shopper opened or closed it themselves, which stays as they left it */
    const needs = !o || Boolean(e && !e.eligible);
    const fold = $('ref-choose');
    if (fold.dataset.chosen !== 'true') {
      if (needs && !fold.open) { fold.open = true; fold.dataset.auto = 'true'; }
      if (!needs && fold.open && fold.dataset.auto === 'true') { fold.open = false; fold.dataset.auto = 'false'; }
    }
    $('ref-change').setAttribute('aria-expanded', String(fold.open));
  }
  /* "Nike hoodie · Size M": the garment as the shopper saved it, in the row's few words */
  function garmentSummary(o) {
    const a = o.garment.anchor;
    return `${[a.brand, kindWord(o.type)].filter(Boolean).join(' ')}${a.size ? ` · Size ${a.size}` : ''}`;
  }
  /* A garment the shopper picked on Fynd's website by its name and the size on its label (Find Fit's closet,
     assets/find-fit-reference.js) is kept in that site's own storage, which the extension can't read, and holds no
     measurements: it can't be compared garment to garment. Said where the shopper would look for it. */
  const LABEL_ONLY = 'A garment chosen on Fynd’s website by its name and size alone isn’t measured, so it can’t be compared here.';
  /* In the chart list, before any chart is read: whether a garment of the shopper's is there to compare with — by its
     own measurements (references.js eligibility: at least three, chest among them), never whether it will compare with
     this product, which only the product's garment measurements can say. */
  function drawGarmentStatus() {
    const line = $('measure-garment');
    if (!line) return;
    if (state.profileState === 'unknown' || state.profileState === 'loading') { line.textContent = 'Looking for your saved garments…'; return; }
    const kin = referenceOptions().filter(compatibleRef).sort((x, y) => refRank(x) - refRank(y));
    const measured = kin.filter((o) => !R.eligibility(o.garment, null, o.type).lines.some((l) => l.why === 'unmeasured'));
    const lowerBody = Families.familyOf(state.type) === 'lower_body';
    const rule = lowerBody ? 'the waist and at least one more taken the same way' : 'at least three taken the same way, chest included';
    const unavailable = state.profileState === 'unavailable' ? ' Your Fynd profile’s garments couldn’t be loaded just now.' : '';
    if (measured.length) {
      const o = measured.find((x) => x.key === state.refKey) || measured[0];
      line.textContent = `Your garment: ${garmentWords(o)}, ${o.source === 'guest' ? 'saved in this browser' : 'on your Fynd fit profile'}. Once Fynd reads this product’s garment measurements, it compares them with this garment if ${lowerBody ? 'the waist and at least one more are' : 'at least three are'} taken the same way${lowerBody ? '' : ', chest included'}.${unavailable}`;
      return;
    }
    if (kin.length) {
      const o = kin[0];
      line.textContent = `Your ${garmentWords(o)} doesn’t have enough measurements of its own yet — Fynd needs ${rule.replace(' taken the same way', '')}. ${o.source === 'profile' ? 'Add them on your Fynd fit profile, or here' : 'Add them here'} once this product’s measurements are read.${unavailable}`;
      return;
    }
    /* another family's garment saved, and none of this one's: said, and what is needed instead */
    if (referenceOptions().length && state.type) { line.textContent = `${needWords()}${unavailable}`; return; }
    line.textContent = `No ${TYPE_WORDS[state.type] ? kindWord(state.type) : 'garment'} of yours is saved with its measurements yet. Once this product’s measurements are read, Fynd asks for one you own, measured laid flat${state.profileState === 'signed-out' ? ' — or sign in to Fynd to use your fit profile’s' : ''}. ${LABEL_ONLY}${unavailable}`;
  }
  /* Compare is the one action, and only for a garment that can be compared with this chart */
  const openMethod = (dim) => Boolean(state.review && state.review.columns.some((c) => c.dim === dim && !c.method));
  function updateCompare() {
    const problems = [];
    const o = selectedReference();
    const e = o ? R.eligibility(o.garment, state.review, o.type) : null;
    /* a kind Fynd doesn't compare: no comparison, whatever the garment (the garment and Compare aren't shown: drawUnsupported) */
    if (!o) problems.push(state.type && referenceOptions().length ? needWords() : 'Add a garment you own, with its measurements, to compare with.');
    /* never a garment of another family, whatever is ticked */
    else if (!compatibleRef(o)) problems.push(needWords());
    /* a measurement whose method the review is still asking for is said there, once — not again beside the garment */
    else if (!e.eligible) e.lines.filter((l) => !(l.why === 'method-not-stated' && openMethod(l.dim))).forEach((l) => problems.push(l.text));
    $('reference-problems').replaceChildren(...problems.map((t) => el('li', null, t)));
    const reviewOk = Boolean(state.review) && !X.reviewProblems(state.review, state.type).length;
    $('compare').hidden = false;
    $('compare').disabled = !reviewOk || !o || !compatibleRef(o) || !e.eligible || state.comparing || unsupportedKind();
    return problems;
  }

  /* ---------- 5b. a garment measured here ---------- */
  /* mode 'guest': the whole garment, kept in this browser; 'profile': only the other ways a chart needs, saved to the profile */
  function openEditor(key) {
    /* opened for the shopper (Add, Edit): theirs; the empty state marks its own opening after this */
    $('ref-editor').dataset.auto = 'false';
    const o = key ? referenceOptions().find((x) => x.key === key) : null;
    const mode = o && o.source === 'profile' ? 'profile' : 'guest';
    const a = o ? o.garment.anchor : null;
    const have = o ? R.measured(o.garment) : Object.fromEntries(R.DIMS.map((d) => [d, {}]));
    const e = o ? R.eligibility(o.garment, state.review, o.type) : null;
    state.editing = { key: o ? o.key : null, id: o && o.source === 'guest' ? o.id : null, type: o ? o.type : null, mode, values: Object.fromEntries(R.DIMS.map((d) => [d, Object.fromEntries(Object.entries(have[d]).map(([m, v]) => [m, String(v)]))])), method: {}, only: mode === 'profile' ? e.asks.map((x) => x.dim) : null };
    const chartMethod = (d) => { const c = state.review && state.review.columns.find((x) => x.dim === d); return c && R.WAYS[d].includes(c.method) ? c.method : null; };
    R.DIMS.forEach((d) => { state.editing.method[d] = (mode === 'profile' ? (e.asks.find((x) => x.dim === d) || {}).method : null) || chartMethod(d) || R.WAYS[d][0]; });
    $('ref-editor-title').textContent = mode === 'profile' ? 'Measure your garment the way this chart does' : o ? 'Your garment' : 'A garment you own that fits well';
    ['ref-type', 'ref-brand', 'ref-size', 'ref-unit', 'ref-construction'].forEach((id) => { $(id).disabled = mode === 'profile'; });
    /* a new garment: this product's own kind where it can be saved as one, else the nearest kind that may stand in */
    $('ref-type').value = (o && o.type) || (R.TYPES.includes(state.type) ? state.type : Families.referenceOrder(state.type).find((t) => R.TYPES.includes(t)) || 'hoodies');
    $('ref-editor-need').textContent = !o && state.type && !referenceOptions().some(compatibleRef) && referenceOptions().length ? needWords() : '';
    $('ref-editor-need').hidden = !$('ref-editor-need').textContent;
    $('ref-brand').value = (a && a.brand) || '';
    $('ref-size').value = (a && a.size) || '';
    $('ref-unit').value = (a && a.measurements && a.measurements.unit) || (state.review && state.review.unit) || 'in';
    $('ref-construction').value = (a && a.construction) || '';
    $('ref-delete').hidden = !(o && o.source === 'guest');
    $('ref-errors').replaceChildren();
    drawMeasureFields();
    $('ref-editor').hidden = false;
    $('ref-add').hidden = true;
  }
  function drawMeasureFields() {
    const ed = state.editing;
    const unit = $('ref-unit').value === 'cm' ? 'cm' : 'in';
    /* the kind's own measurements: a top's four, or a pair's waist, hips, inseam, rise, thigh and outseam */
    const kind = ed.mode === 'profile' ? ed.type : $('ref-type').value;
    const lowerBody = R.isLower(kind);
    ['ref-construction', 'ref-construction-label'].forEach((id) => { $(id).hidden = lowerBody; });
    $('ref-measures').replaceChildren(...R.dimsFor(kind).filter((d) => !ed.only || ed.only.includes(d)).map((d) => {
      const box = el('div', 'fp-ref-measure');
      const input = el('input', 'fp-input');
      Object.assign(input, { id: `ref-m-${d}`, inputMode: 'decimal', autocomplete: 'off' });
      input.dataset.dim = d;
      input.value = (ed.values[d] && ed.values[d][ed.method[d]]) || '';
      const label = el('label', 'fp-label', R.LABEL[d]);
      label.htmlFor = input.id;
      const how = el('select', 'fp-input');
      how.id = `ref-w-${d}`;
      how.dataset.dim = d;
      how.setAttribute('aria-label', `How the ${R.LABEL[d].toLowerCase()} is measured`);
      (ed.only ? [ed.method[d]] : R.WAYS[d]).forEach((m) => { const opt = el('option', null, R.WAY_WORDS[m]); opt.value = m; if (m === ed.method[d]) opt.selected = true; how.append(opt); });
      const row = el('div', 'fp-ref-measure-row');
      row.append(input, el('span', 'fp-small', unit), how);
      const c = state.review && state.review.columns.find((x) => x.dim === d);
      const hint = c && c.method && c.method !== 'not-stated' && c.method !== ed.method[d] ? `This chart measures it ${R.WAY_WORDS[c.method] || 'another way'}.` : '';
      box.append(label, row);
      if (hint) box.append(el('span', 'fp-small', hint));
      return box;
    }));
  }
  /* the value in a field belongs to the method chosen beside it */
  function keepEditorValues() {
    const ed = state.editing;
    if (!ed) return;
    R.DIMS.forEach((d) => { const i = $(`ref-m-${d}`); if (i) ed.values[d][ed.method[d]] = i.value.trim(); });
  }
  function closeEditor() {
    state.editing = null;
    $('ref-editor').hidden = true;
    $('ref-add').hidden = false;
  }
  async function saveEditor(event) {
    event.preventDefault();
    keepEditorValues();
    const ed = state.editing;
    const say = (list) => $('ref-errors').replaceChildren(...list.map((t) => el('li', null, t)));
    const num = (v) => (v === '' || v === undefined ? null : Number.isFinite(Number(v)) ? Number(v) : v);
    if (ed.mode === 'profile') {
      const list = ed.only.map((d) => ({ dimension: d, value: num(ed.values[d][ed.method[d]]) }));
      if (list.some((x) => typeof x.value !== 'number' || x.value <= 0)) { say(['Enter each measurement as a number.']); return; }
      const got = await API.addAlternates(ed.type, list);
      if (!got.ok) { say([(got.problem && got.problem.message) || 'Fynd couldn’t save that just now.']); return; }
      closeEditor();
      await ensureReferences(true);
      return;
    }
    const type = $('ref-type').value;
    const measurements = { unit: $('ref-unit').value };
    const alternates = [];
    /* only the kind's own measurements: a chest typed before the kind was changed to jeans isn't kept */
    R.dimsFor(type).forEach((d) => {
      const [main, other] = R.WAYS[d];
      if (ed.values[d][main]) measurements[d] = ed.values[d][main];
      if (other && ed.values[d][other]) alternates.push({ dimension: d, value: num(ed.values[d][other]) });
    });
    const construction = R.isLower(type) ? '' : $('ref-construction').value;
    const garment = { favorite: 'perfect', anchor: Object.assign({ brand: $('ref-brand').value.trim() || null, size: $('ref-size').value.trim() || null, measurements }, alternates.length ? { alternates } : {}, construction ? { construction } : {}) };
    /* a new garment is added beside the others; an edit changes only the one being edited */
    const got = await R.save(store, type, garment, ed.id || undefined);
    if (!got.ok) { say(got.errors.map((x) => x.message)); return; }
    state.guests = await R.load(store);
    state.refKey = keyOf('guest', got.item.id);
    track('reference_started', 'reference_ready_manual');
    closeEditor();
    drawReferences();
  }
  async function deleteGuest() {
    const ed = state.editing;
    if (!ed || ed.mode !== 'guest' || !ed.id) return;
    await R.remove(store, ed.id);
    state.guests = await R.load(store);
    if (state.refKey === keyOf('guest', ed.id)) state.refKey = null;
    closeEditor();
    drawReferences();
  }

  /* ---------- 6. the comparison: one request, every size ---------- */
  /* the garment as the shopper saved it: its brand, kind and the size on its label */
  function garmentWords(o) {
    const a = o.garment.anchor;
    return `${[a.brand, kindWord(o.type)].filter(Boolean).join(' ')}${a.size ? `, size ${a.size}` : ''}`;
  }
  /* opts.auto: asked by autoCompare for a fresh toolbar press, not by the shopper's Compare */
  async function compare(opts) {
    if (state.comparing) return;
    /* a kind Fynd doesn't compare: never a request, whatever is pressed */
    if (unsupportedKind()) return;
    /* never a request that can't succeed: a garment without three comparable measurements, chest among them, stays here */
    if (updateCompare().length || $('compare').disabled) return;
    const auto = Boolean(opts && opts.auto === true);
    const o = selectedReference();
    state.referenceType = o.type;
    state.comparedWith = o;
    const chart = X.buildChart(state.review, state.product, state.type);
    /* this comparison's number, and the read it is for: an answer that comes after a newer one of either is dropped */
    const ask = ++state.compareAsk;
    const ticket = state.reading;
    state.comparing = ask;
    track('candidate_ready', 'candidate_ready_extension', 'comparison_started', 'reference_ready', o.source === 'guest' ? 'reference_ready_manual' : 'reference_ready_saved');
    $('comparing-text').textContent = `${auto ? 'Checking this product with your saved garment. ' : ''}Comparing ${chart.sizes.length} size${chart.sizes.length === 1 ? '' : 's'} with your ${garmentWords(o)} on Fynd…`;
    show('comparing');
    let got;
    try { got = await (o.source === 'guest' ? API.compareChart(chart, null, R.reference(o.type, o.garment)) : API.compareChart(chart, o.type)); } finally { if (state.comparing === ask) state.comparing = 0; }
    if (ask !== state.compareAsk || ticket !== state.reading) return;
    state.autoResult = auto;
    if (!got.ok) { compareError(got.problem); track('result_error'); return; }
    state.result = got.data;
    drawResults(got.data);
    const outcome = got.data.decision && got.data.decision.outcome;
    track('comparison_completed', outcome === 'OK' ? 'result_ok' : outcome === 'NO_MATCH' ? 'result_no_match' : 'result_insufficient',
      { name: 'manual_inputs', value: touched.size }, { name: 'seconds_to_result', value: Math.round((Date.now() - openedAt) / 1000) });
    touched.clear();
    openedAt = Date.now();
  }
  function compareError(p) {
    const say = {
      'sign-in': ['Sign in to Fynd', 'Your Fynd sign-in has ended in this browser. Sign in on Fynd, then try again.'],
      'not-found': ['That garment isn’t on your profile', 'It may have been changed or removed on Fynd. Choose your garment again.'],
      'rate-limited': ['Too many comparisons just now', `Fynd limits how often it compares, to keep the service fair. Try again${p.retryAfter ? ` in ${Math.ceil(p.retryAfter / 60)} min` : ' in a few minutes'}.`],
      invalid: ['Fynd couldn’t read these measurements', 'Fix what it says below, then try again.'],
      timeout: ['Fynd didn’t answer in time', 'Nothing was compared. Check your connection and try again.'],
      offline: ['Fynd couldn’t be reached', 'Nothing was compared. Check your connection and try again.'],
      server: ['Fynd couldn’t compare just now', 'Nothing was compared. Try again in a moment.']
    }[p.kind] || ['Fynd couldn’t compare just now', 'Try again in a moment.'];
    $('error-title').textContent = say[0];
    $('error-text').textContent = say[1];
    const items = p.kind === 'invalid' ? (p.errors.length ? p.errors.map((e) => e.message) : [p.message]) : [];
    $('error-list').replaceChildren(...items.map((t) => el('li', null, t)));
    $('error-retry').textContent = p.kind === 'sign-in' || p.kind === 'not-found' ? 'Choose your garment again' : 'Try again';
    $('error-retry').dataset.kind = p.kind;
    show('error');
  }

  /* ---------- 7. the results, as the server decided them ---------- */
  function drawResults(data) {
    const d = data.decision || {};
    const c = data.comparison || {};
    const sizes = Array.isArray(c.sizes) ? c.sizes : [];
    const held = (s) => typeof s === 'string' && sizes.some((x) => x.size === s);
    const ok = d.outcome === 'OK' && held(d.size);
    const noMatch = d.outcome === 'NO_MATCH' && held(d.closest);
    /* every size set beside the garment, with no tolerance to judge them by (the lower body, so far): said as that */
    const untoleranced = !ok && !noMatch && Array.isArray(d.reasons) && d.reasons.some((r) => r && r.code === 'tolerance-not-established') && sizes.length > 0;
    $('result-title').textContent = ok ? 'The size that meets Fynd’s comparison criteria'
      : noMatch ? 'No size meets Fynd’s comparison criteria'
        : untoleranced ? 'Each size beside your garment — no size recommended yet'
          : 'Fynd can’t compare these sizes reliably';
    $('result-size').hidden = !(ok || noMatch);
    /* the engine's own pick, first and plain; a closest size is never called a recommendation */
    $('result-size-label').hidden = !ok;
    $('result-size').textContent = ok ? d.size : noMatch ? `Closest: ${d.closest} — not a recommendation` : '';
    const messages = ok ? [c.summary].filter((t) => typeof t === 'string') : (Array.isArray(d.messages) && d.messages.length ? d.messages : ['Fynd doesn’t have enough comparable measurements to suggest a size.']);
    $('result-messages').replaceChildren(...messages.map((t) => el('p', null, t)));
    /* outerwear beside a reference that isn't: the engine's one line about room for layering — words only */
    if (typeof c.layering === 'string' && c.layering) $('result-messages').append(el('p', 'fp-note fp-layering', c.layering));
    /* which garment this is beside, said where the size is — and, compared on the toolbar press alone, that it was */
    const w = state.comparedWith;
    $('result-with').textContent = w ? `Compared with your ${garmentWords(w)}, ${w.source === 'guest' ? 'saved in this browser: its measurements went to Fynd for this comparison only, and aren’t kept there' : 'on your Fynd fit profile'}.${state.autoResult ? ' Fynd compared it automatically when you clicked Fynd, as nothing on this page’s chart needed your check. To compare with another garment, change it below.' : ''}` : '';
    $('result-with').dataset.auto = String(Boolean(state.autoResult));
    state.recommended = ok ? d.size : null;
    /* the size pills (drawSizes, on show): the engine's size chosen first, when it gave one — else none */
    state.sizePick = ok ? d.size : null;
    drawRefSummary();
    drawMeasureMore(data);
    /* every size, as the engine set it beside the garment: never a pick the decision didn't make */
    const table = $('result-table');
    if (sizes.length) {
      const dims = Array.isArray(c.dimensionsCompared) ? c.dimensionsCompared : [];
      const cap = el('caption', null, `Each size beside your garment, in ${c.unit === 'cm' ? 'centimetres' : 'inches'}`);
      const head = el('tr');
      head.append(el('th', null, 'Size'), ...dims.map((dim) => el('th', null, X.LABELS[dim] || dim)), el('th', null, 'Compared'));
      const rows = sizes.map((s) => {
        const tr = el('tr');
        tr.dataset.size = s.size;
        if (ok && s.size === d.size) tr.dataset.pick = 'recommended';
        if (noMatch && s.size === d.closest) tr.dataset.pick = 'closest';
        tr.append(el('th', null, s.size));
        dims.forEach((dim) => {
          const x = s.dimensions && s.dimensions[dim];
          /* rounded first, so a difference under 0.05 reads 0, never −0 */
          const r = x && typeof x.difference === 'number' ? Math.round(x.difference * 10) / 10 : null;
          const words = x && x.compared && r !== null
            ? `${r > 0 ? '+' : r < 0 ? '−' : ''}${Math.abs(r)}${x.withinTolerance ? ' · similar' : ''}`
            : '—';
          tr.append(el('td', null, words));
        });
        tr.append(el('td', null, s.unranked ? 'Not ranked: a measurement is missing' : typeof s.rank === 'number' ? `#${s.rank}` : '—'));
        return tr;
      });
      const thead = el('thead');
      thead.append(head);
      const tbody = el('tbody');
      tbody.append(...rows);
      table.replaceChildren(cap, thead, tbody);
      table.hidden = false;
    } else { table.replaceChildren(); table.hidden = true; }
    $('result-dims').replaceChildren(...(Array.isArray(d.dimensions) ? d.dimensions : []).filter((x) => x && typeof x.message === 'string').map((x) => {
      const li = el('li', null, x.message);
      li.dataset.dim = x.dim;
      li.dataset.status = x.status;
      return li;
    }));
    $('result-reliability').textContent = ok && c.reliability ? `Reliability: ${c.reliability} — the item’s measurements are the ones you confirmed from the page; Fynd hasn’t checked them.` : '';
    $('result-caveats').replaceChildren(...(ok && Array.isArray(c.caveats) ? c.caveats : []).map((t) => el('li', null, t)));
    $('result-source').textContent = state.review && state.review.interpretedBy === 'ai'
      ? `Measurements: read from ${state.product && state.product.url ? safeHost(state.product.url) : 'the page'}, interpreted with Fynd’s AI and confirmed by you${state.review.rows.some((r) => Object.values(r.cells).some((x) => x.corrected)) ? ', with your corrections' : ''}. Not verified by Fynd.`
      : state.review && state.review.source === 'shopper'
      ? 'Measurements: entered by you from the product’s chart.'
      : `Measurements: read from ${state.product && state.product.url ? safeHost(state.product.url) : 'the page'} and confirmed by you${state.review && state.review.rows.some((r) => Object.values(r.cells).some((x) => x.corrected)) ? ', with your corrections' : ''}. Not verified by Fynd.`;
    $('result-source').textContent += state.comparedWith && state.comparedWith.source === 'guest'
      ? ' Your garment: measured by you, saved in this browser.'
      : ' Your garment: from your Fynd fit profile.';
    /* after a purchase: how it fit, kept with this page's product, the size bought and the saved garment compared */
    if (window.FitFeedbackForm) {
      window.FitFeedbackForm.mount($('result-feedback'), {
        product: state.product ? { url: state.product.url, brand: state.product.brand, name: state.product.name } : null,
        category: state.type,
        sizes: sizes.map((x) => x.size).filter((x) => typeof x === 'string'),
        recommendedSize: ok ? d.size : null,
        referenceType: state.referenceType
      }, API.feedback, { signInHref: `${SITE}/account.html`, newTab: true });
    }
    show('results');
  }

  /* The garment measured another way: asked for only when the server says
     this chart measures a dimension by a method the saved garment lacks,
     and that adding it would make a comparison possible
     (api/_sizing/select-measurements.js). Saved to that garment on Fynd,
     then compared again. Which ones a comparison used is said too. */
  const MEASURED_WORDS = { 'center-back-to-hem': 'length from the centre back', 'center-back-to-cuff': 'sleeve from the centre back', 'broadest-part-of-shoulders': 'shoulders at the broadest point' };
  function drawMeasureMore(data) {
    const box = $('result-more');
    const ask = data && data.measurementRequest;
    const used = data && Array.isArray(data.alternatesUsed) ? data.alternatesUsed : [];
    if (!ask || !Array.isArray(ask.dimensions) || !ask.dimensions.length) {
      box.replaceChildren(...(used.length ? [el('p', 'fp-small', `Compared using your ${used.map((u) => MEASURED_WORDS[u.method] || u.dimension).join(' and ')}, measured the way this chart measures.`)] : []));
      box.hidden = !used.length;
      return;
    }
    const unit = ask.unit === 'cm' ? 'cm' : 'in';
    const form = el('form', 'fp-more-form');
    form.noValidate = true;
    form.append(el('p', 'fp-more-title', `Measure ${ask.dimensions.length === 1 ? 'one more thing' : `${ask.dimensions.length} more things`} to compare`),
      el('p', 'fp-small', `${ask.retailer || 'This shop'} measures ${ask.dimensions.length === 1 ? 'this' : 'these'} differently from your saved garment. Measure your garment this way, laid flat:`));
    ask.dimensions.forEach((x) => {
      const id = `more-${x.dimension}`;
      const field = el('div', 'fp-more-field');
      const label = el('label', null, x.label);
      label.htmlFor = id;
      const input = el('input');
      Object.assign(input, { id, type: 'text', inputMode: 'decimal', autocomplete: 'off' });
      input.dataset.dimension = x.dimension;
      field.append(label, el('p', 'fp-small', x.how), input, el('span', 'fp-small', ` ${unit}`));
      form.append(field);
    });
    const error = el('p', 'fp-error');
    error.setAttribute('role', 'alert');
    const save = el('button', 'btn btn-primary', 'Save to my garment and compare again');
    save.type = 'submit';
    form.append(error, save);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const list = [];
      for (const x of ask.dimensions) {
        const v = Number(String($(`more-${x.dimension}`).value).trim());
        if (!Number.isFinite(v) || v <= 0 || (Array.isArray(x.range) && (v < x.range[0] || v > x.range[1]))) {
          error.textContent = `${x.label} should be a number${Array.isArray(x.range) ? ` between ${x.range[0]} and ${x.range[1]} ${unit}` : ''}.`;
          $(`more-${x.dimension}`).focus();
          return;
        }
        list.push({ dimension: x.dimension, value: v });
      }
      save.disabled = true;
      save.textContent = 'Saving…';
      const o = state.comparedWith;
      let got;
      if (o && o.source === 'guest') {
        const a = o.garment.anchor;
        const kept = (a.alternates || []).filter((x) => !list.some((y) => y.dimension === x.dimension)).map((x) => ({ dimension: x.dimension, value: x.value }));
        const saved = await R.save(store, o.type, { favorite: 'perfect', anchor: Object.assign({}, a, { alternates: kept.concat(list) }) }, o.id);
        got = saved.ok ? { ok: true } : { ok: false, problem: { message: saved.errors.map((x) => x.message).join(' ') } };
        if (saved.ok) state.guests = await R.load(store);
      } else got = await API.addAlternates(ask.garmentType, list);
      save.disabled = false;
      save.textContent = 'Save to my garment and compare again';
      if (!got.ok) { error.textContent = (got.problem && got.problem.message) || 'Fynd couldn’t save that just now.'; return; }
      compare();
    });
    box.replaceChildren(form);
    box.hidden = false;
  }

  /* ---------- wiring ---------- */
  $('read').addEventListener('click', () => read({ how: 'button' }));
  $('problem-retry').addEventListener('click', () => read({ how: 'retry' }));
  $('problem-manual').addEventListener('click', () => {
    state.type = null;
    state.product = Object.assign({ name: null, brand: null, url: state.raw ? X.pageUrl(state.raw.url) : null, code: null, sku: null, color: null, sizes: [], variants: [], from: {}, missing: ['name', 'brand', 'sizes'], found: false, type: null });
    drawProduct();
    show('product');
  });
  $('product-form').addEventListener('submit', confirmProduct);
  $('product-reread').addEventListener('click', () => read({ how: 'retry' }));
  $('use-chart').addEventListener('click', useChart);
  $('interpreting-skip').addEventListener('click', () => { state.interpreting += 1; state.aiProblem = null; keepOwnReading(state.aiBase ? 'skipped' : 'manual'); });
  $('measure-reread').addEventListener('click', () => read({ how: 'retry' }));
  ['p-name', 'p-brand'].forEach((id) => $(id).addEventListener('input', drawProductHead));
  /* the fold's toggle event comes later, so Change states the new state itself, in the same press */
  $('ref-change').addEventListener('click', () => {
    const fold = $('ref-choose');
    fold.dataset.chosen = 'true';
    /* on the result: back to the measurements and the garment, the garments open — a new choice compares anew */
    if (state.view === 'results') {
      drawReview();
      fold.open = true;
      $('ref-change').setAttribute('aria-expanded', 'true');
      return;
    }
    fold.open = !fold.open;
    $('ref-change').setAttribute('aria-expanded', String(fold.open));
  });
  $('ref-choose-summary').addEventListener('click', (ev) => { if (ev.isTrusted) $('ref-choose').dataset.chosen = 'true'; });
  $('ref-choose').addEventListener('toggle', () => $('ref-change').setAttribute('aria-expanded', String($('ref-choose').open)));
  $('manual-entry').addEventListener('click', manualEntry);
  $('v-review').addEventListener('change', onReviewChange);
  $('v-review').addEventListener('input', (e) => { if (e.target && e.target.dataset && (e.target.dataset.role === 'value' || e.target.dataset.role === 'size')) onReviewChange(e); });
  $('v-review').addEventListener('click', (e) => {
    if (!e.target || e.target.id !== 'review-add-size') return;
    state.review.rows.push({ size: '', available: null, cells: Object.fromEntries(state.review.columns.map((c) => [c.index, { raw: '', value: null, problem: 'empty', corrected: false }])) });
    drawReview();
  });
  $('review-back').addEventListener('click', drawCharts);
  $('review-reread').addEventListener('click', () => read({ how: 'retry' }));
  /* the shopper's own press: the product (and its chart, where it can go) to Find Fit, in its address fragment */
  $('review-findfit').addEventListener('click', sendToFindFit);
  $('review-findfit-confirm').addEventListener('change', (e) => {
    state.identityConfirmed = Boolean(e.target.checked);
    /* the shopper's word taken back: a transfer held for their choice of tab is let go with it */
    if (!state.identityConfirmed) { choosing = null; $('review-findfit-choose').hidden = true; }
    syncConfirm();
  });
  $('review-findfit-last').addEventListener('click', () => sendChosen(false));
  $('review-findfit-new').addEventListener('click', () => sendChosen(true));
  $('review-share').addEventListener('click', openShare);
  $('share-consent').addEventListener('change', () => { $('share-send').disabled = !$('share-consent').checked || $('share-consent-row').hidden; });
  $('share-send').addEventListener('click', sendShare);
  $('share-cancel').addEventListener('click', () => { sharing = null; show('review'); });
  $('shared-back').addEventListener('click', () => show('review'));
  $('reference-retry').addEventListener('click', () => ensureReferences(true));
  $('references').addEventListener('change', (e) => { if (e.target && e.target.name === 'reference') { state.refKey = e.target.value; updateCompare(); } });
  $('references').addEventListener('click', (e) => { const b = e.target && e.target.closest && e.target.closest('button[data-edit]'); if (b) openEditor(b.dataset.edit); });
  $('references').addEventListener('click', (e) => { const b = e.target && e.target.closest && e.target.closest('button[data-findfit]'); if (b) sendGarment(b.dataset.findfit); });
  $('ref-add').addEventListener('click', () => openEditor(null));
  $('ref-cancel').addEventListener('click', () => { closeEditor(); drawReferences(); });
  /* the shopper's own use of the editor makes it theirs: never closed for them */
  ['input', 'change'].forEach((type) => $('ref-editor').addEventListener(type, (e) => { if (e.isTrusted) $('ref-editor').dataset.auto = 'false'; }));
  $('ref-delete').addEventListener('click', deleteGuest);
  $('ref-editor').addEventListener('submit', saveEditor);
  $('ref-editor').addEventListener('change', (e) => {
    const t = e.target;
    if (t && t.id && t.id.startsWith('ref-w-')) { keepEditorValues(); state.editing.method[t.dataset.dim] = t.value; drawMeasureFields(); }
    if (t && (t.id === 'ref-unit' || t.id === 'ref-type')) { keepEditorValues(); drawMeasureFields(); }
  });
  /* the product, edited where it is shown */
  /* a kind Fynd knows, corrected: the menu only on the shopper's Edit, closed again by a choice or Escape */
  $('p-type-edit').addEventListener('click', () => {
    if (unsupportedKind() || !state.type) return;
    state.typeEditing = true;
    drawKind();
    $('p-type').focus();
  });
  $('p-type').addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !state.typeEditing) return;
    state.typeEditing = false;
    drawKind();
    $('p-type-edit').focus();
  });
  /* a size the engine compared: its own comparison shown, at once — nothing asked of Fynd again */
  $('p-sizes').addEventListener('click', (e) => {
    const b = e.target && e.target.closest && e.target.closest('button[data-size]');
    if (b) pickSize(b.dataset.size);
  });
  $('p-type').addEventListener('change', () => {
    /* locked (a known unsupported kind): the choice is undone, and nothing else changes */
    if (unsupportedKind()) { drawUnsupported(); return; }
    /* chosen: the menu closes back to the badge, which says the shopper's own choice */
    state.typeEditing = false;
    /* the kind of garment was the one thing the product step waited for: choosing it goes on to the chart, the
       measurements and your garment, exactly as "This is the product" does (confirmProduct) — never a choice made that
       leaves the panel where it was */
    if (state.view === 'product') { if ($('p-type').value) $('product-form').requestSubmit(); return; }
    /* corrected beside the chart list: kept, and the list drawn again; beside a result: back to the measurements, as the
       result was for the kind before — nothing is compared until the shopper's Compare */
    if (state.view === 'measure' || state.view === 'results') {
      state.type = $('p-type').value || null;
      if (state.view === 'results') drawReview(); else drawCharts();
      return;
    }
    if (state.view !== 'review') { drawKind(); return; }
    state.type = $('p-type').value || null;
    drawUnsupported();
    drawReviewProblems();
    drawReferences();
    /* what the Send to Find Fit note says of the chart follows the kind as it now stands */
    syncFindFit();
  });
  ['p-name', 'p-brand'].forEach((id) => $(id).addEventListener('input', () => {
    if (state.view !== 'review' || !state.product) return;
    state.product = Object.assign({}, state.product, { name: $('p-name').value.trim() || null, brand: $('p-brand').value.trim() || null });
  }));
  $('compare').addEventListener('click', compare);
  $('result-measurements').addEventListener('click', drawReview);
  $('result-reread').addEventListener('click', () => read({ how: 'retry' }));
  $('error-retry').addEventListener('click', () => {
    const kind = $('error-retry').dataset.kind;
    if (kind === 'sign-in' || kind === 'not-found') { state.refKey = null; ensureReferences(true).then(drawReview); } else compare();
  });
  $('error-back').addEventListener('click', drawReview);

  /* a press on Fynd's toolbar button, with the panel already open */
  /* ---------- the on-page "Check Fit with Fynd" button on UNIQLO (background.js, onpage.js) ----------
     Off until the shopper presses "Add the button on UNIQLO" here: that press, and only that, asks Chrome for the
     optional permission on https://www.uniqlo.com (Chrome shows its own prompt). Turned off here, or on
     chrome://extensions, the permission goes and background.js stops adding the button. Offered only beside a
     UNIQLO page Fynd has read, and shown while it is on, so it can be turned off. The toolbar button works the same
     whether it is on, off or refused. */
  const PAGE_BUTTON = { origins: ['https://www.uniqlo.com/*'] };
  let pageButtonOn = false;
  /* UNIQLO access as Chrome's permission API says it, and only that — never the site access list on
     chrome://extensions (which can list a site Chrome hasn't given Fynd) or what was last known:
     'checking' while Chrome is asked, 'granted', 'absent', or 'error' when the API itself fails */
  let pageAccess = 'checking';
  let accessAsk = 0;
  const ACCESS_WORDS = { checking: 'Checking access…', granted: 'UNIQLO access: Granted', absent: 'UNIQLO access: Not granted', error: 'Unable to check access' };
  const onUniqlo = () => {
    const Retail = typeof FyndRetailers !== 'undefined' ? FyndRetailers : null;
    const known = state.tab && state.tab.url && Retail ? Retail.match(state.tab.url) : null;
    return Boolean(known && known.retailer && known.retailer.id === 'uniqlo-us');
  };
  function drawPageButton() {
    const box = $('pagebutton');
    if (!box) return;
    box.hidden = !(pageButtonOn || onUniqlo() || state.view === 'pageoff' || (state.view === 'problem' && state.lastProblem === 'no-access-uniqlo'));
    $('pagebutton-text').textContent = pageButtonOn
      ? 'The “Check Fit with Fynd” button is on for UNIQLO product pages. Open or reload one to see it in the page’s corner, and click it to check that product here.'
      : 'Fynd can add a “Check Fit with Fynd” button to UNIQLO product pages, so one click there opens this panel for that product. Chrome will ask to let Fynd read and change pages on www.uniqlo.com: Fynd uses that only to show its button there, and reads a product only when you click it or Fynd’s toolbar button. Nothing is added on any other site.';
    $('pagebutton-toggle').textContent = pageButtonOn ? 'Turn off the button on UNIQLO' : 'Add the button on UNIQLO';
    const access = $('pagebutton-access');
    access.dataset.state = pageAccess;
    access.textContent = ACCESS_WORDS[pageAccess];
  }
  /* asked again on opening, on every permission change Chrome reports, and on coming back into view; only the latest
     question's answer is drawn (an earlier one arriving late never overwrites it) */
  async function refreshPageButton() {
    const ask = ++accessAsk;
    pageAccess = 'checking';
    drawPageButton();
    let access = 'error';
    try { access = (await chrome.permissions.contains(PAGE_BUTTON)) === true ? 'granted' : 'absent'; } catch (err) { note('check UNIQLO access', err); access = 'error'; }
    if (ask !== accessAsk) return;
    pageAccess = access;
    pageButtonOn = access === 'granted';
    drawPageButton();
  }
  /* chrome.permissions.request/remove are called first thing in the press, as Chrome asks */
  function togglePageButton() {
    const status = $('pagebutton-status');
    status.textContent = '';
    const asking = pageButtonOn ? chrome.permissions.remove(PAGE_BUTTON) : chrome.permissions.request(PAGE_BUTTON);
    const turningOn = !pageButtonOn;
    Promise.resolve(asking).then((done) => {
      status.textContent = turningOn
        ? (done ? 'On. Open or reload a UNIQLO product page to see the button.' : 'Not turned on: Chrome’s permission wasn’t given. Fynd’s toolbar button still works on UNIQLO.')
        : (done ? 'Turned off. Fynd no longer adds its button on UNIQLO; its toolbar button still works there.' : 'Fynd couldn’t turn it off just now. You can also remove its access to www.uniqlo.com on chrome://extensions.');
    }, (err) => { note('the UNIQLO button', err); status.textContent = 'Chrome didn’t answer. Try again.'; })
      .then(refreshPageButton);
  }
  $('pagebutton-toggle').addEventListener('click', togglePageButton);
  if (chrome.permissions && chrome.permissions.onAdded) {
    chrome.permissions.onAdded.addListener(refreshPageButton);
    chrome.permissions.onRemoved.addListener(refreshPageButton);
  }
  /* back into view (the panel reopened, or the window shown again): Chrome is asked again */
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refreshPageButton(); });
  refreshPageButton();

  /* ---------- "Auto-show Check Fit on clothing sites": the universal on-page button (background.js, onpage.js) ----------
     Off until the shopper presses Turn on here: that press, and only that, asks Chrome for the optional permission on
     https://* (every https site) (Chrome shows its own warning), as the first thing in the click — unless Chrome already holds it, as
     last asked, when nothing is asked again. Then background.js registers the button's script (fynd:autoshow), and the
     page open in each window gets the button. Turned off here, the permission is given back and the script
     unregistered; taken back on chrome://extensions, background.js turns it off itself. On is Chrome's answer
     (permissions.contains) and the registration together, asked again on opening, on every permission change and on
     coming back into view — never remembered in their place. The toolbar button, and UNIQLO's own button, work the
     same whether it is on, off or refused.
     Where the card sits: at the top of the panel's first screen (beside "Read this page"), otherwise at the foot of the
     panel with the UNIQLO button's settings — never above a product or a result. */
  const ALL_SITES = { origins: ['https://*/*'] };
  const AUTOSHOW_ID = 'fynd-onpage-universal';
  let autoAccess = 'checking';
  let autoOn = false;
  let autoAsk = 0;
  const AUTO_WORDS = { checking: 'Checking…', on: 'On', granted: 'Off — Chrome’s permission is given, the button isn’t turned on', absent: 'Off', error: 'Unable to check' };
  function drawAutoShow() {
    const box = $('autoshow');
    if (!box) return;
    const shown = autoOn ? 'on' : autoAccess;
    $('autoshow-state').dataset.state = shown;
    $('autoshow-state').textContent = `Auto-show Check Fit: ${AUTO_WORDS[shown]}`;
    $('autoshow-toggle').textContent = autoOn ? 'Turn off' : 'Turn on';
    $('autoshow-toggle').className = autoOn ? 'link-button' : 'btn btn-primary';
    $('autoshow-warning').hidden = autoOn;
    $('autoshow-on-text').hidden = !autoOn;
  }
  async function refreshAutoShow() {
    const ask = ++autoAsk;
    let access = 'error';
    let registered = false;
    try { access = (await chrome.permissions.contains(ALL_SITES)) === true ? 'granted' : 'absent'; } catch (err) { note('check the Check Fit permission', err); access = 'error'; }
    try { registered = (await chrome.scripting.getRegisteredContentScripts({ ids: [AUTOSHOW_ID] })).length > 0; } catch (err) { registered = false; }
    if (ask !== autoAsk) return;
    autoAccess = access;
    autoOn = access === 'granted' && registered;
    drawAutoShow();
    settingsFirstRun();
  }
  /* Settings & Store Access is collapsed by default. On the first run only, while Auto-show Check Fit is off, it opens
     by itself so the shopper finds it — once: a UI-only mark (fyndSettingsShown, beside the garments in this browser's
     store, never the worker's fyndAutoShow) says it was shown, so turning it off later never forces it open again.
     Opening it asks Chrome for nothing. */
  const SETTINGS_SHOWN = 'fyndSettingsShown';
  let settingsLooked = false;
  function settingsFirstRun() {
    if (settingsLooked || autoAccess === 'checking' || autoAccess === 'error') return;
    settingsLooked = true;
    store.get(SETTINGS_SHOWN).then((x) => {
      if (x && x[SETTINGS_SHOWN] === true) return;
      if (!autoOn) $('settings').open = true;
      return store.set({ [SETTINGS_SHOWN]: true });
    }).catch((err) => note('the settings drawer', err));
  }
  const tellWorker = (on) => chrome.runtime.sendMessage({ type: 'fynd:autoshow', on }).then((a) => Boolean(a && a.on), () => false);
  function toggleAutoShow() {
    const status = $('autoshow-status');
    status.textContent = '';
    if (autoOn) {
      /* off: Chrome's permission given back, then the script unregistered (even if Chrome kept the permission) */
      Promise.resolve(chrome.permissions.remove(ALL_SITES)).catch((err) => { note('give back the Check Fit permission', err); return false; })
        .then(() => tellWorker(false))
        .then((on) => { status.textContent = on ? 'Fynd couldn’t turn it off just now. You can also remove its site access on chrome://extensions.' : 'Turned off. Fynd no longer adds its button on clothing sites. Its toolbar button still works on any page.'; })
        .then(refreshAutoShow);
      return;
    }
    /* on: Chrome asked first thing in the click — nothing awaited before it — unless it already holds the permission */
    const asking = autoAccess === 'granted' ? Promise.resolve(true) : chrome.permissions.request(ALL_SITES);
    Promise.resolve(asking).then((granted) => {
      if (!granted) { status.textContent = 'Not turned on: Chrome’s permission wasn’t given. Fynd’s toolbar button still works on any page.'; return; }
      return tellWorker(true).then((on) => {
        status.textContent = on ? 'On. Open a clothing product page to see “Check Fit with Fynd”. The page open now shows it if it is one.' : 'Chrome gave the permission, but Fynd couldn’t turn the button on. Try again.';
      });
    }, (err) => { note('the Check Fit permission', err); status.textContent = 'Chrome didn’t answer. Try again.'; })
      .then(refreshAutoShow);
  }
  $('autoshow-toggle').addEventListener('click', toggleAutoShow);
  if (chrome.permissions && chrome.permissions.onAdded) {
    chrome.permissions.onAdded.addListener(refreshAutoShow);
    chrome.permissions.onRemoved.addListener(refreshAutoShow);
  }
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refreshAutoShow(); });
  refreshAutoShow();

  /* a newer press reads its page even while a comparison is on its way: that comparison's answer is then dropped (compare) */
  /* every open panel hears every press (runtime messages reach all of the extension's pages): only the panel of the
     window it was made in reads it — another window's panel reads nothing and compares nothing for it */
  chrome.runtime.onMessage.addListener((msg) => {
    if (!msg || (msg.type !== 'fynd:read' && msg.type !== 'fynd:page-refused')) return;
    inThisWindow(msg.windowId).then((mine) => {
      if (!mine) return;
      if (msg.type === 'fynd:page-refused') pageOff(msg.scope);
      else read({ tabId: msg.tabId, how: 'toolbar', pressId: typeof msg.pressId === 'string' ? msg.pressId : null });
    });
  });

  /* ---------- a click on Fynd's button left on a UNIQLO page after its access there was taken back ----------
     background.js opens the panel in the click (Chrome allows it then or never) and only then hears from Chrome
     whether Fynd is still allowed on UNIQLO. Not allowed: it keeps no press, reads nothing and compares nothing, and
     the panel says so here — that Fynd's access to UNIQLO is off, never that it is reading. Anything this panel was
     reading or comparing is dropped (a new ticket), as for any newer press. The toolbar button works as ever. */
  /* the universal button's click the same way (scope 'universal'): the button was turned off, or Chrome's permission
     for it taken back, since that page drew it — said as that, never as UNIQLO's */
  const PAGEOFF = {
    uniqlo: null,
    universal: ['Fynd’s Check Fit button is off', 'That “Check Fit with Fynd” button was left on the page from before it was turned off (or its permission was removed on chrome://extensions), so Fynd hasn’t read this product and hasn’t compared anything. To check it, click Fynd in Chrome’s toolbar on the product page, or turn the button on again below.']
  };
  let pageOffWords = null;
  function pageOff(scope) {
    state.reading += 1;
    state.auto = null;
    state.comparing = 0;
    const words = PAGEOFF[scope === 'universal' ? 'universal' : 'uniqlo'];
    if (!pageOffWords) pageOffWords = [$('pageoff-title').textContent, $('pageoff-text').textContent];
    [$('pageoff-title').textContent, $('pageoff-text').textContent] = words || pageOffWords;
    show('pageoff');
    refreshPageButton();
    if (scope === 'universal') refreshAutoShow();
  }
  /* A panel opened by the page's button starts before background.js knows whether Fynd is still allowed there. The
     worker marks the click (fyndPagePress) in the click itself, before it asks Chrome; a press it keeps for that
     click comes later. So while that mark is this window's latest, the panel reads no earlier press: it asks Chrome
     itself, says Fynd's access is off when it is, and otherwise waits for the press the worker is keeping (fynd:read
     — heard by the listener above, added before this looks; or found here, kept before it is said). */
  async function pagePressFirst(mark, pressed) {
    if (!mark || typeof mark.at !== 'number') return false;
    const age = Date.now() - mark.at;
    if (age < 0 || age > PRESS_FRESH_MS) return false;
    if (pressed && typeof pressed.at === 'number' && pressed.at >= mark.at) return false;
    return inThisWindow(mark.windowId);
  }

  (async () => {
    show('start');
    /* opened by a toolbar press: read the tab it was pressed on (a panel reopened within the minute reads it too,
       but compares on its own only for a press no panel has claimed yet: claimPress) */
    let pressed = null;
    let mark = null;
    try { ({ fyndPressed: pressed, fyndPagePress: mark } = await chrome.storage.session.get(['fyndPressed', 'fyndPagePress'])); } catch (err) { note('read the toolbar press', err); }
    if (!fixedTab && await pagePressFirst(mark, pressed)) {
      let allowed = false;
      /* the click's own button: UNIQLO's (its permission), or the universal one (its permission and registration) */
      const universal = mark.scope === 'universal';
      try {
        allowed = universal
          ? (await chrome.permissions.contains(ALL_SITES)) === true && (await chrome.scripting.getRegisteredContentScripts({ ids: [AUTOSHOW_ID] })).length > 0
          : await chrome.permissions.contains(PAGE_BUTTON);
      } catch (err) { allowed = false; }
      if (!allowed) pageOff(universal ? 'universal' : undefined);
      return;
    }
    if (fixedTab || (pressed && Date.now() - pressed.at < PRESS_FRESH_MS && await inThisWindow(pressed.windowId))) read({ tabId: pressed ? pressed.tabId : null, how: 'toolbar', pressId: pressed && typeof pressed.id === 'string' ? pressed.id : null });
  })();
})();
