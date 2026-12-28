/* =========================================================
   Fynd extension — Send to Find Fit: into the Find Fit tab already open

   The Fit panel's Send to Find Fit (sidepanel.js) hands the product, or
   the product and its chart, to Find Fit as #fynd-chart=… — the address
   fragment Find Fit already reads (assets/fynd-payload.js), which never
   reaches a server. Use in Find Fit hands a garment saved in this browser
   the same way, as #fynd-garment=… (opts.prefix), for the shopper to
   choose on Find Fit before it is used. This module only decides which
   tab gets it:

     1  the tab the product was read from, and the tabs that opened it,
        up to HOPS back (Find Fit's Official store or Google Shopping
        link, then the shop's own page opened from there) — the first that
        is Find Fit. Chrome lets a tab's openerTabId go as tabs are opened
        and switched (seen in Chromium: a Google Shopping tab opened from
        Find Fit had lost it once a shop tab was opened from it), so where
        Chrome no longer says, the opener background.js kept as the tab
        was made is used (openerOf)
     2  else, when exactly one Find Fit tab is open on Fynd's site
        (tabs.query by the site's own address, which the manifest's one
        host permission lets this extension match), that one
     3  else, with several open and none traced to the product, nothing is
        sent: { how: 'ambiguous' } — the panel lets the shopper choose
        (sendTo the one used last, or a new tab). A product never goes to
        a Find Fit session it can't be traced to, unasked
     4  else, as before, Find Fit in a new tab

   A Find Fit tab is Fynd's own site (FYND_SITE's origin), at its home
   page or index.html — never another of its pages. Its address keeps its
   path and query: only the fragment changes (tabs.update), so the page
   is not reloaded — a hashchange that Find Fit takes (index.html), with
   everything the tab already holds, the garment kept for the visit
   included. A new tab holds none of that, and the result says which it
   was.

   Nothing here reads a page, fetches, stores or asks for access: tab ids,
   openers and Fynd's own tabs' addresses are what Chrome already gives
   this extension (no "tabs" permission). UMD-style, for the node test.
   ========================================================= */

/* exported FyndHandoff */
const FyndHandoff = (function () {
  'use strict';

  const HOPS = 4;
  const PREFIX = '#fynd-chart=';
  /* the only fragments Find Fit takes: a product or chart, or a garment the shopper saved here (Use in Find Fit) */
  const GARMENT_PREFIX = '#fynd-garment=';
  const prefixOf = (opts) => (opts && opts.prefix === GARMENT_PREFIX ? GARMENT_PREFIX : PREFIX);

  /* Find Fit itself, on Fynd's own site: its home page or index.html, never another of its pages */
  function isFindFit(url, site) {
    let u;
    let s;
    try { u = new URL(url); s = new URL(site); } catch (err) { return false; }
    return u.origin === s.origin && /^\/(index\.html)?$/.test(u.pathname);
  }
  /* the match pattern for the site's own tabs (a pattern names no port: the origin is checked after) */
  function patternOf(site) {
    try { const s = new URL(site); return `${s.protocol}//${s.hostname}/*`; } catch (err) { return null; }
  }
  /* the tab's own address with only its fragment replaced: same path, same query, so no reload */
  function addressFor(tabUrl, fragment, prefix) {
    return `${String(tabUrl).split('#')[0]}${prefix === GARMENT_PREFIX ? GARMENT_PREFIX : PREFIX}${fragment}`;
  }

  /* { tab, how: 'opener' | 'open-tab' } | { how: 'ambiguous', tabs } | null. tabs: chrome.tabs (or a
     stand-in); openerOf(id): the opener kept for a tab (background.js), for when Chrome no longer says */
  async function findTab(tabs, site, fromTabId, openerOf) {
    let windowId = null;
    const seen = new Set();
    let id = fromTabId;
    for (let hop = 0; hop <= HOPS && typeof id === 'number' && !seen.has(id); hop += 1) {
      seen.add(id);
      let t = null;
      try { t = await tabs.get(id); } catch (err) { t = null; }
      /* closed, or gone: the chain ends here */
      if (!t) break;
      if (hop === 0) windowId = t.windowId;
      else if (t.url && isFindFit(t.url, site)) return { tab: t, how: 'opener' };
      id = t.openerTabId;
      if (typeof id !== 'number' && typeof openerOf === 'function') {
        try { id = await openerOf(t.id); } catch (err) { id = undefined; }
      }
    }
    const pattern = patternOf(site);
    let open = [];
    if (pattern) {
      try { open = await tabs.query({ url: pattern }); } catch (err) { open = []; }
    }
    const found = (open || []).filter((t) => t && typeof t.id === 'number' && t.url && isFindFit(t.url, site));
    found.sort((a, b) => (Number(b.windowId === windowId) - Number(a.windowId === windowId))
      || ((b.lastAccessed || 0) - (a.lastAccessed || 0))
      || (a.id - b.id));
    if (found.length === 1) return { tab: found[0], how: 'open-tab' };
    /* several, none traced to the product: the shopper's to choose, the one used last first */
    return found.length ? { how: 'ambiguous', tabs: found } : null;
  }

  /* the tab's fragment replaced, the tab brought forward (throws when the tab is gone) */
  async function deliver(chromeApi, tab, fragment, prefix) {
    await chromeApi.tabs.update(tab.id, { url: addressFor(tab.url, fragment, prefix), active: true });
    if (chromeApi.windows && typeof chromeApi.windows.update === 'function' && typeof tab.windowId === 'number') {
      try { await chromeApi.windows.update(tab.windowId, { focused: true }); } catch (err) { /* the tab is still the one sent to */ }
    }
  }
  /* Find Fit in a new tab, as before: { how: 'new-tab' | 'failed', tabId } */
  async function openNew(chromeApi, site, fragment, opts) {
    try {
      const t = await chromeApi.tabs.create({ url: `${String(site).replace(/\/$/, '')}/index.html${prefixOf(opts)}${fragment}` });
      return { how: 'new-tab', tabId: t && typeof t.id === 'number' ? t.id : null };
    } catch (err) {
      return { how: 'failed', tabId: null };
    }
  }

  /* Hands the encoded payload over. { how: 'opener' | 'open-tab' | 'new-tab' | 'failed', tabId }, or
     { how: 'ambiguous', choices } — nothing sent, the Find Fit tabs open (the one used last first).
     chromeApi: chrome (or a stand-in), its tabs and, where there is one, windows; opts.openerOf as findTab;
     opts.prefix: GARMENT_PREFIX for a garment, else the product or chart's own */
  async function send(chromeApi, site, fragment, fromTabId, opts) {
    const found = await findTab(chromeApi.tabs, site, fromTabId, opts && opts.openerOf);
    if (found && found.how === 'ambiguous') return { how: 'ambiguous', choices: found.tabs.map((t) => t.id) };
    if (found) {
      try {
        await deliver(chromeApi, found.tab, fragment, prefixOf(opts));
        return { how: found.how, tabId: found.tab.id };
      } catch (err) {
        /* closed in the meantime: Find Fit in a new tab instead */
      }
    }
    return openNew(chromeApi, site, fragment, opts);
  }
  /* The shopper's choice: this Find Fit tab, if it still is one — else a new tab, never another */
  async function sendTo(chromeApi, site, fragment, tabId, opts) {
    let t = null;
    try { t = await chromeApi.tabs.get(tabId); } catch (err) { t = null; }
    if (t && t.url && isFindFit(t.url, site)) {
      try {
        await deliver(chromeApi, t, fragment, prefixOf(opts));
        return { how: 'chosen', tabId: t.id };
      } catch (err) {
        /* closed in the meantime */
      }
    }
    return openNew(chromeApi, site, fragment, opts);
  }

  return { HOPS, PREFIX, GARMENT_PREFIX, isFindFit, patternOf, addressFor, findTab, send, sendTo, openNew };
})();

if (typeof module === 'object' && module.exports) module.exports = FyndHandoff;
