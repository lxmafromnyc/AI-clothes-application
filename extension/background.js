/* =========================================================
   Fynd extension — the toolbar button

   A press on Fynd's toolbar button opens the Fit panel beside the page
   and asks it to read that page. The press is what gives Fynd access to
   the tab (activeTab): nothing is read before it, and only that tab.

   sidePanel.open() must be called in the click itself, before anything
   is awaited, or Chrome refuses it as not coming from the shopper.

   The panel may not be loaded yet when the press arrives (the first
   press opens it), so the tab is also kept in session storage, which
   the panel reads as it starts. Session storage is memory only: cleared
   when the browser closes, never written to disk or synced. The same
   store keeps which tab opened which, for Send to Find Fit (below).
   ========================================================= */

'use strict';

/* FyndRetailers.match: the one place that says whether an address is a shop's product page (retailers.js);
   FyndClothingPage.pageKey: which page a universal button's press was made on, without keeping its address */
importScripts('retailers.js', 'clothing-page.js');

/* Each press has its own random id. The panel compares on its own at most once per press id
   (sidepanel.js autoCompare), and only for the press it was given — never for a panel reopened, a
   page read again or a redraw. The id is kept with the press, before the panel is told of it.
   `opening` is the panel's sidePanel.open(), already called in the click itself.
   `code`: the product the press was made on, as FyndRetailers reads it from the address at the click (null on a
   page no retailer module knows). A product code only, never the address: the panel reads the tab as it is when
   it gets there, and compares on its own only while that is still this product (UNIQLO moves between products
   without loading a page, so the tab may have moved on).
   `page` (the universal button only): FyndClothingPage.pageKey of the click's address — a short hash of its origin and
   path, never the address — so the panel compares on its own only while the tab is still on that page. */
const productCode = (href) => { const m = href ? FyndRetailers.match(href) : null; return m && m.product ? m.product.code : null; };
function keepPress(tab, opening, code, page) {
  const pressed = { tabId: tab.id, windowId: tab.windowId, at: Date.now(), id: crypto.randomUUID(), code: code || null };
  if (page) pressed.page = page;
  const kept = chrome.storage.session.set({ fyndPressed: pressed }).catch((err) => console.warn('[Fynd] could not keep the pressed tab', err));
  opening
    .then(() => kept)
    /* every open panel hears this; only the panel of the window it was made in reads it (sidepanel.js inThisWindow) */
    .then(() => chrome.runtime.sendMessage({ type: 'fynd:read', tabId: tab.id, windowId: tab.windowId, pressId: pressed.id }))
    /* no panel listening yet: it reads fyndPressed as it starts */
    .catch((err) => { if (!/Receiving end does not exist/.test(String(err && err.message))) console.warn('[Fynd] opening the Fit panel failed', err); });
}
chrome.action.onClicked.addListener((tab) => {
  const opening = chrome.sidePanel.open({ windowId: tab.windowId });
  keepPress(tab, opening, productCode(tab.url));
});

/* ---------- the on-page "Check Fit with Fynd" button: UNIQLO US only, and only once the shopper allows it ----------
   The manifest asks for nothing on UNIQLO at install: https://www.uniqlo.com/* is an optional host permission,
   requested only when the shopper presses "Add the button on UNIQLO" in the Fit panel (sidepanel.js), and taken
   back with "Turn off" there or on chrome://extensions. While it is granted, and only then, onpage.js (with
   retailers.js) is registered for that origin: it adds the button on a UNIQLO product page and reads nothing.
   Whether it is registered follows the permission, whenever it changes and whenever the worker starts. */
const PAGE_ORIGIN = 'https://www.uniqlo.com';
const PAGE_ORIGINS = [`${PAGE_ORIGIN}/*`];
const PAGE_SCRIPT = { id: 'fynd-onpage-uniqlo', matches: PAGE_ORIGINS, js: ['retailers.js', 'onpage.js'], runAt: 'document_idle', allFrames: false, persistAcrossSessions: true };
/* whether Fynd may be on UNIQLO, as last known: true, false, or null while the worker hasn't looked since it started
   (every start: Chrome stops an idle worker and starts it again for the next event, a press included). It only lets a
   press be refused at once; a press is never taken on it alone — Chrome is asked again for every one (below). A
   permission change counts it (pageSeq), so an answer Chrome gave before that change is never kept over it. */
let pageAllowed = null;
let pageSeq = 0;
const mentionsPage = (p) => Boolean(p && Array.isArray(p.origins) && p.origins.some((o) => PAGE_ORIGINS.includes(o)));
/* Every open tab is told; only a tab where onpage.js runs hears it (the others' "no receiving end" is let go). No
   host access is needed to tell it, so this reaches pages Fynd may no longer read. */
async function tellPages(type, scope) {
  let tabs = [];
  try { tabs = await chrome.tabs.query({}); } catch (err) { tabs = []; }
  /* no scope: UNIQLO's button, as ever; 'universal': the universal one (onpage.js hears only its own) */
  const msg = scope ? { type, scope } : { type };
  return Promise.all(tabs.filter((t) => typeof t.id === 'number').map((t) => chrome.tabs.sendMessage(t.id, msg).then(() => true, () => false)));
}
/* allowed again: pages still open on UNIQLO get the button back without a reload — said to the script already there,
   or the script run for the first time in a page opened while Fynd wasn't allowed (never twice: onpage.js) */
async function restorePages() {
  let tabs = [];
  try { tabs = await chrome.tabs.query({ url: PAGE_ORIGINS }); } catch (err) { tabs = []; }
  await Promise.all(tabs.filter((t) => typeof t.id === 'number').map((t) => chrome.tabs.sendMessage(t.id, { type: 'fynd:page-on' })
    .catch(() => chrome.scripting.executeScript({ target: { tabId: t.id }, files: PAGE_SCRIPT.js }).catch(() => {}))));
}
/* One look at a time: each waits for the one before it to finish, registering or unregistering included, and only
   then asks Chrome. So the last look always sees Chrome's permission as it is now and the script as the earlier ones
   left it — a registration begun while Fynd was allowed can never land after the unregistering that followed it being
   taken back (or the other way round), and the script ends as the permission is. */
let syncing = Promise.resolve();
function syncPageButton() {
  const run = syncing.then(syncPageButtonOnce);
  syncing = run.catch(() => {});
  return run;
}
async function syncPageButtonOnce() {
  const seq = pageSeq;
  let granted = false;
  try { granted = await chrome.permissions.contains({ origins: PAGE_ORIGINS }); } catch (err) { granted = false; }
  if (seq === pageSeq) pageAllowed = granted;
  let registered = [];
  try { registered = await chrome.scripting.getRegisteredContentScripts({ ids: [PAGE_SCRIPT.id] }); } catch (err) { registered = []; }
  if (granted && !registered.length) await chrome.scripting.registerContentScripts([PAGE_SCRIPT]).catch((err) => console.warn('[Fynd] could not add the UNIQLO button', err));
  if (!granted && registered.length) await chrome.scripting.unregisterContentScripts({ ids: [PAGE_SCRIPT.id] }).catch((err) => console.warn('[Fynd] could not remove the UNIQLO button', err));
}
/* taken back: known at once (no press is taken from now on), every open page told to take its button away, and the
   script unregistered; given again: registered, and the pages still open told */
chrome.permissions.onRemoved.addListener((p) => {
  if (mentionsPage(p)) { pageSeq += 1; pageAllowed = false; tellPages('fynd:page-off'); }
  /* the universal permission taken back (turned off in the panel, or on chrome://extensions): the universal button
     goes at once from every page, its script is unregistered — and UNIQLO's, if only the universal grant covered it */
  if (mentionsAll(p)) {
    allSeq += 1;
    allOn = false;
    /* a later grant on chrome://extensions alone doesn't turn it back on: that waits for "Turn on" again */
    allWanted = false;
    keepChoice(false);
    tellPages('fynd:page-off', 'universal');
    syncPageButton().then(() => { if (pageAllowed === false && !mentionsPage(p)) tellPages('fynd:page-off'); });
    syncUniversal();
    return;
  }
  syncPageButton();
});
chrome.permissions.onAdded.addListener((p) => {
  if (mentionsPage(p)) { pageSeq += 1; pageAllowed = true; syncPageButton().then(restorePages); return; }
  /* the universal permission given: the universal button still waits for the shopper's own "Turn on" in the panel
     (a grant made on chrome://extensions alone turns nothing on) */
  if (mentionsAll(p)) { allSeq += 1; syncUniversal(); syncPageButton().then(() => { if (pageAllowed) restorePages(); }); return; }
  syncPageButton();
});
chrome.runtime.onInstalled.addListener(() => { syncPageButton(); syncUniversal(); });
chrome.runtime.onStartup.addListener(() => { syncPageButton(); syncUniversal(); });
syncPageButton();

/* ---------- the universal "Check Fit with Fynd" button: every https site, only once the shopper turns it on ----------
   The manifest asks for nothing at install: https://* (every https site) is an optional host permission, requested only by the
   shopper's press of "Turn on" under "Auto-show Check Fit on clothing sites" in the Fit panel (sidepanel.js, in that
   click). Chrome grants it for every https site; Fynd's script then decides page by page (clothing-page.js) whether a
   page is one clothing product, and shows its button only there.
   Whether it is on is two things at once: Chrome's own answer (permissions.contains, always asked again, never
   remembered in its place) and the shopper's choice — their "Turn on" (fynd:autoshow), kept as one boolean
   (fyndAutoShow) in chrome.storage.local, so it outlives browser restarts and extension updates (Chrome clears
   dynamically registered scripts when the extension is reloaded or updated: seen in Chromium 153, so the registration
   alone can't be the choice). The script is registered while both hold, again at every worker start if Chrome has
   cleared it, and unregistered on "Turn off" or when Chrome's permission goes (the choice then cleared too). A
   permission given on chrome://extensions alone registers nothing. The worker keeps nothing else there.
   UNIQLO keeps its own registration (above): this one leaves www.uniqlo.com out, and the sites that are never a shop. */
const ALL_ORIGINS = ['https://*/*'];
const ALL_SCRIPT = {
  id: 'fynd-onpage-universal',
  matches: ALL_ORIGINS,
  excludeMatches: [`${PAGE_ORIGIN}/*`, 'https://*.google.com/*', 'https://*.youtube.com/*', 'https://*.youtu.be/*', 'https://*.gmail.com/*'],
  js: ['retailers.js', 'clothing-page.js', 'onpage.js'],
  runAt: 'document_idle',
  allFrames: false,
  persistAcrossSessions: true
};
const mentionsAll = (p) => Boolean(p && Array.isArray(p.origins) && p.origins.some((o) => ALL_ORIGINS.includes(o)));
/* on (registered and granted), off, or null while the worker hasn't looked since it started. Like pageAllowed it only
   lets a press be refused at once; a press is never taken on it alone — Chrome is asked again for every one */
let allOn = null;
let allSeq = 0;
/* the shopper's last choice in this worker's life: true (Turn on), false (Turn off), or null — then the one kept */
let allWanted = null;
const CHOICE = 'fyndAutoShow';
const keptChoice = () => chrome.storage.local.get(CHOICE).then((x) => Boolean(x && x[CHOICE] === true), () => false);
const keepChoice = (on) => (on ? chrome.storage.local.set({ [CHOICE]: true }) : chrome.storage.local.remove(CHOICE)).catch((err) => console.warn('[Fynd] could not keep the Check Fit choice', err));
function syncUniversal() {
  const run = syncing.then(syncUniversalOnce);
  syncing = run.catch(() => {});
  return run;
}
async function syncUniversalOnce() {
  const seq = allSeq;
  let granted = false;
  try { granted = await chrome.permissions.contains({ origins: ALL_ORIGINS }); } catch (err) { granted = false; }
  let registered = [];
  try { registered = await chrome.scripting.getRegisteredContentScripts({ ids: [ALL_SCRIPT.id] }); } catch (err) { registered = []; }
  const wanted = allWanted === null ? await keptChoice() : allWanted;
  if (granted && wanted && !registered.length) await chrome.scripting.registerContentScripts([ALL_SCRIPT]).catch((err) => console.warn('[Fynd] could not add the Check Fit button', err));
  if ((!granted || !wanted) && registered.length) await chrome.scripting.unregisterContentScripts({ ids: [ALL_SCRIPT.id] }).catch((err) => console.warn('[Fynd] could not remove the Check Fit button', err));
  if (seq === allSeq) allOn = Boolean(granted && wanted);
  return Boolean(granted && wanted);
}
/* turned on: pages already open get the button now, without a reload (onpage.js never adds two) — every open https tab
   but UNIQLO's and those whose address is never one product; the script decides for each page, as on any other */
async function showOnOpenTabs() {
  let tabs = [];
  try { tabs = await chrome.tabs.query({}); } catch (err) { tabs = []; }
  /* Chrome's own address of each tab (granted now), to leave out UNIQLO's and the pages that are never a product */
  const eligible = tabs.filter((tab) => typeof tab.id === 'number' && typeof tab.url === 'string' && /^https:\/\//.test(tab.url)
    && !tab.url.startsWith(`${PAGE_ORIGIN}/`) && !FyndClothingPage.addressSays(new URL(tab.url)));
  await Promise.all(eligible.map((t) => chrome.tabs.sendMessage(t.id, { type: 'fynd:page-on', scope: 'universal' })
    .catch(() => chrome.scripting.executeScript({ target: { tabId: t.id }, files: ALL_SCRIPT.js }).catch(() => {}))));
}
syncUniversal();

/* A press of the on-page button: the shopper's click, carried from onpage.js. The tab is Chrome's (sender): this
   extension's own content script, in a tab's top frame of https://www.uniqlo.com. The address is the one onpage.js
   read in the click (msg.href), on a UNIQLO product page as FyndRetailers.match reads it — never sender.url, which
   Chrome leaves at the address the document was LOADED at through UNIQLO's own moves between pages (pushState,
   replaceState, Back, Forward): a shopper who landed on a category page and went on to a product had every press
   dropped here as "no product". Where Chrome shows the tab's address now (sender.tab.url: Fynd holds UNIQLO's host
   permission), it must be the same product: a press that raced a move to another page opens nothing.
   sidePanel.open() is called first, before anything is awaited, so it is still in the shopper's click; then the
   press is kept, with its product's code, and said to the panel exactly as for the toolbar button. */
const uniqloProduct = (href) => {
  let u = null;
  try { u = new URL(href); } catch (err) { return null; }
  const known = u.origin === PAGE_ORIGIN ? FyndRetailers.match(u.href) : null;
  return known && known.retailer.id === 'uniqlo-us' && known.product ? known.product : null;
};
/* "Turn on" / "Turn off" under "Auto-show Check Fit on clothing sites": from the Fit panel only (this extension's own
   page), after the panel has asked Chrome for the permission (or taken it back) in the shopper's click. On:
   registered only if Chrome granted it, and pages already open get the button now. Off: unregistered, and
   every page takes the universal button away. Answered with whether it is now on. */
chrome.runtime.onMessage.addListener((msg, sender, answer) => {
  /* this extension's own page (the Fit panel, in the side panel or a tab): its id and its own origin — a content script's
     message comes from its page's origin, never this one */
  if (!msg || msg.type !== 'fynd:autoshow' || !sender || sender.id !== chrome.runtime.id || sender.origin !== `chrome-extension://${chrome.runtime.id}`) return undefined;
  allSeq += 1;
  allWanted = msg.on === true;
  /* kept before it is acted on: a worker stopped midway starts again with the shopper's choice */
  keepChoice(allWanted).then(syncUniversal).then(async (on) => {
    if (on) await showOnOpenTabs();
    else await tellPages('fynd:page-off', 'universal');
    answer({ on });
  }, () => answer({ on: false }));
  return true;
});

/* A press of the universal button, on any https site but UNIQLO's (whose own button is below). The tab is Chrome's
   (sender); the address is the one onpage.js read in the click, on the sender's own origin, and — where Chrome shows
   the tab's address now — on the same page (origin, path and query): a press that raced a move to another page opens
   nothing. Never a page clothing-page.js would never call one product (a home page, cart, checkout, search…).
   sidePanel.open() is called first, before anything is awaited, so it is still in the shopper's click. Then, as for
   UNIQLO: the click marked (fyndPagePress, with its scope), Chrome asked whether the universal permission is still
   granted and the button still on, and only then the press kept — with the page's key, never its address — and said
   to the panel exactly as for the toolbar. Not on (or Chrome didn't answer): nothing kept, read or compared; the
   page is told to take its button away, and the panel says the button is off. */
const universalSender = (sender) => typeof sender.origin === 'string' && /^https:\/\//.test(sender.origin) && sender.origin !== PAGE_ORIGIN;
const urlOf = (href) => { try { return typeof href === 'string' ? new URL(href) : null; } catch (err) { return null; } };
const universalOn = () => Promise.all([chrome.permissions.contains({ origins: ALL_ORIGINS }), chrome.scripting.getRegisteredContentScripts({ ids: [ALL_SCRIPT.id] })])
  .then(([ok, reg]) => ok === true && Array.isArray(reg) && reg.length > 0);
function universalPress(msg, sender) {
  const tab = sender.tab;
  if (!tab || typeof tab.id !== 'number' || typeof tab.windowId !== 'number') return undefined;
  const at = urlOf(msg.href);
  if (!at || at.protocol !== 'https:' || at.origin !== sender.origin || FyndClothingPage.addressSays(at)) return undefined;
  if (typeof tab.url === 'string' && tab.url) {
    const now = urlOf(tab.url);
    if (!now || now.origin !== at.origin || now.pathname !== at.pathname || now.search !== at.search) return undefined;
  }
  /* turned off: a button left on a page that missed being told opens nothing, and is told again */
  if (allOn === false) { chrome.tabs.sendMessage(tab.id, { type: 'fynd:page-off', scope: 'universal' }).catch(() => {}); return undefined; }
  const opening = chrome.sidePanel.open({ tabId: tab.id });
  const seq = allSeq;
  chrome.storage.session.set({ fyndPagePress: { tabId: tab.id, windowId: tab.windowId, at: Date.now(), scope: 'universal' } }).catch(() => {});
  const refuse = () => {
    chrome.tabs.sendMessage(tab.id, { type: 'fynd:page-off', scope: 'universal' }).catch(() => {});
    opening
      .then(() => chrome.runtime.sendMessage({ type: 'fynd:page-refused', tabId: tab.id, windowId: tab.windowId, scope: 'universal' }))
      .catch(() => {});
  };
  universalOn().then((on) => {
    if (seq === allSeq) allOn = on;
    if (on) keepPress(tab, opening, productCode(at.href), FyndClothingPage.pageKey(at.href));
    else refuse();
  }, refuse);
  return undefined;
}

chrome.runtime.onMessage.addListener((msg, sender, answer) => {
  if (!msg || !sender || sender.id !== chrome.runtime.id || !sender.tab || sender.frameId !== 0) return undefined;
  /* the button's page, back in view, asking whether Fynd is still allowed there (the universal button: still on) */
  if (msg.type === 'fynd:page-allowed') {
    if (universalSender(sender)) { universalOn().then((ok) => answer({ allowed: ok }), () => answer({ allowed: false })); return true; }
    chrome.permissions.contains({ origins: PAGE_ORIGINS }).then((ok) => answer({ allowed: ok }), () => answer({ allowed: false }));
    return true;
  }
  if (msg.type !== 'fynd:page-press') return undefined;
  if (universalSender(sender)) return universalPress(msg, sender);
  /* taken back: a button left on a page that missed being told opens nothing, and is told again */
  if (pageAllowed === false) { chrome.tabs.sendMessage(sender.tab.id, { type: 'fynd:page-off' }).catch(() => {}); return undefined; }
  const tab = sender.tab;
  if (!tab || typeof tab.id !== 'number' || typeof tab.windowId !== 'number') return;
  if (sender.origin !== undefined && sender.origin !== PAGE_ORIGIN) return undefined;
  const pressed = typeof msg.href === 'string' ? uniqloProduct(msg.href) : null;
  if (!pressed) return undefined;
  if (typeof tab.url === 'string' && tab.url) {
    const now = uniqloProduct(tab.url);
    if (!now || now.code !== pressed.code) return undefined;
  }
  const opening = chrome.sidePanel.open({ tabId: tab.id });
  /* Chrome can't be asked whether Fynd is still allowed without waiting for its answer, and the panel can't wait: it
     opens in the click or never. So the panel opens first, and every press is then checked with Chrome — after the
     worker has just started (pageAllowed null), and when it believes Fynd allowed too. Still in the click, before
     anything is awaited, the panel is told it was opened by the page's button (fyndPagePress: that tab, its window,
     a time — no address, and no press: nothing reads or compares on it). A panel starting on it asks Chrome too, and
     until a press for it is kept reads no earlier press (sidepanel.js pagePressFirst).
     Allowed: the press is kept and said to the panel, exactly as for the toolbar. Not allowed (or Chrome didn't
     answer): nothing is kept, read or compared; the page is told to take its button away, and the panel says Fynd's
     access to UNIQLO is off (fynd:page-refused) — never that it is reading. */
  const seq = pageSeq;
  chrome.storage.session.set({ fyndPagePress: { tabId: tab.id, windowId: tab.windowId, at: Date.now() } }).catch(() => {});
  const refuse = () => {
    chrome.tabs.sendMessage(tab.id, { type: 'fynd:page-off' }).catch(() => {});
    opening
      .then(() => chrome.runtime.sendMessage({ type: 'fynd:page-refused', tabId: tab.id, windowId: tab.windowId }))
      /* no panel listening yet: it finds fyndPagePress as it starts, and asks Chrome itself */
      .catch(() => {});
  };
  chrome.permissions.contains({ origins: PAGE_ORIGINS }).then((ok) => {
    if (seq === pageSeq) pageAllowed = ok;
    if (ok === true) keepPress(tab, opening, pressed.code);
    else refuse();
  }, refuse);
  return undefined;
});

/* Which tab opened which, as Chrome says it the moment a tab is made: for Send to Find Fit
   (handoff.js), which follows a shop's page back to the Find Fit tab it came from. Chrome lets a
   tab's openerTabId go later, as tabs are opened and switched, so it is kept here: one entry per
   tab, `opener:<id>` → the opener's id — tab ids only, never an address — in session storage
   (memory only, cleared when the browser closes), and dropped as the tab closes. */
chrome.tabs.onCreated.addListener((tab) => {
  if (!tab || typeof tab.id !== 'number' || typeof tab.openerTabId !== 'number') return;
  chrome.storage.session.set({ [`opener:${tab.id}`]: tab.openerTabId }).catch(() => {});
});
chrome.tabs.onRemoved.addListener((tabId) => {
  chrome.storage.session.remove(`opener:${tabId}`).catch(() => {});
});
