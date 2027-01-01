/* =========================================================
   Fynd extension — the on-page "Check Fit with Fynd" button

   Two registrations run this script (background.js), each only while the
   shopper has allowed it, and each in the extension's own isolated world:

     UNIQLO      https://www.uniqlo.com, with retailers.js: the optional
                 permission asked for by "Add the button on UNIQLO" in the
                 Fit panel. Unchanged: the button shows on a UNIQLO product
                 page as FyndRetailers.match reads its address.
     universal   every other https site, with retailers.js and
                 clothing-page.js: only after the shopper turns on
                 "Auto-show Check Fit on clothing sites" in the Fit panel
                 and Chrome grants every https site (optional too). The button
                 shows only where FyndClothingPage.detect says the page is
                 one clothing product with sizes — conservatively: anything
                 uncertain shows nothing.

   On UNIQLO it reads nothing from the page: it looks only at the page's
   address. Elsewhere, clothing-page.js looks at the page's structured data,
   heading and size options, in the page, to decide; nothing it finds is kept
   or sent. Either way the button reads no product, no size chart and no
   form, and never moves, clicks or changes anything of the shop's own: its
   size picker, size guide and bag are left as they are. It is drawn in its
   own closed shadow root, so the page's styles and the button's never touch.
   Off a qualifying page (the shop's own navigation between pages included)
   the button is taken away.

   Where it sits. On UNIQLO, fixed in the page's bottom-right corner. On
   other sites, beside the size selector clothing-page.js found — only when
   that spot is inside the window, not in a fixed or sticky layer, and free
   of the page's own controls and content (the points it would cover are the
   page's background or the selector's own container) — and otherwise in the
   bottom-right corner.

   A press is the shopper's own click, and only that (event.isTrusted: a
   page's script can't make one). It sends background.js one message, with
   the page's address as it is at that click (location.href, read in the
   click, never kept from when this script first ran): the worker checks it
   against the tab's own address as Chrome has it now, opens the Fit panel
   in the click itself, and the panel reads this product as it does on a
   toolbar press, and compares it once.

   Shops move between products without loading a new document
   (history.pushState / replaceState, Back and Forward, the hash). Chrome's
   MessageSender.url stays at the address the document was LOADED at
   through all of that (seen in Chromium 153: landed on /us/en/men, then
   pushState to a product, sender.url still said /us/en/men), so neither
   this script nor the worker ever takes an address from it. The button
   follows the address through the Navigation API's navigatesuccess (fired
   in this isolated world too for every push, replace and traversal),
   popstate and hashchange, and is put back if the page's redraw takes it out
   of <html> (a MutationObserver on <html>'s own children). On other sites a
   product's details and size options often arrive after the address
   changes, so the page is looked at again a few times after each move (at
   most three, the last 3 s later), and — only while the page has product
   data — again after its content changes (at most once per 0.4 s). Nothing
   of the page's own scripts is overridden or wrapped.

   Running it again in the same page (two registrations, the script injected
   again) adds no second button.

   Taken back (the shopper turns the button off, or removes Fynd's access on
   chrome://extensions), background.js tells every open tab: this page takes
   its button away and presses nothing more, without a reload. Each message
   names which button it is for (no name: UNIQLO's), so turning one off never
   takes the other away. A page that missed being told asks again when it
   comes back into view. Allowed again, it is told (or run again) and shows
   the button once.
   ========================================================= */

(function () {
  'use strict';

  /* already here in this page (injected again, or allowed again): on, once — never a second button */
  if (window.fyndOnPage && typeof window.fyndOnPage.on === 'function') { window.fyndOnPage.on(); return; }

  const HOST_ID = 'fynd-check-fit';
  /* which button this page's is: UNIQLO's own, or the universal one */
  const MODE = location.hostname === 'www.uniqlo.com' ? 'uniqlo' : 'universal';
  /* what clothing-page.js last said of this page (universal only) */
  let found = null;
  const isProductPage = () => {
    if (MODE === 'universal') {
      found = typeof FyndClothingPage !== 'undefined' ? FyndClothingPage.detect(document, location) : null;
      return Boolean(found && found.product);
    }
    const match = typeof FyndRetailers !== 'undefined' ? FyndRetailers.match(location.href) : null;
    return Boolean(match && match.retailer && match.retailer.id === 'uniqlo-us' && match.product);
  };

  /* the system's own colours on UNIQLO, as before; Fynd's own on every other site. Both readable on any page */
  const STYLE = {
    uniqlo: 'button { font: 600 14px/1.2 system-ui, sans-serif; padding: 10px 16px; border: 2px solid CanvasText; border-radius: 999px; background: Canvas; color: CanvasText; cursor: pointer; } button:focus-visible { outline: 3px solid Highlight; outline-offset: 2px; }',
    universal: 'button { all: initial; box-sizing: border-box; display: inline-flex; align-items: center; gap: 8px; min-height: 40px; padding: 8px 16px 8px 8px; border: 1px solid rgba(255, 255, 255, .22); border-radius: 999px; background: #111; color: #fff; font: 600 14px/1.2 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; letter-spacing: -.005em; white-space: nowrap; cursor: pointer; box-shadow: 0 1px 2px rgba(0, 0, 0, .14), 0 10px 28px -10px rgba(0, 0, 0, .45); transition: background .15s ease, transform .1s ease; }'
      + ' button:hover { background: #2b2b2b; } button:active { transform: scale(.98); }'
      + ' button:focus-visible { outline: 3px solid #3e5bd8; outline-offset: 3px; }'
      + ' .mark { display: inline-flex; align-items: center; justify-content: center; width: 24px; height: 24px; border-radius: 999px; background: #fff; color: #111; font: 800 13px/1 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }'
      + ' @media (prefers-reduced-motion: reduce) { button { transition: none; } button:active { transform: none; } }'
  };

  let host = null;
  function build() {
    const h = document.createElement('div');
    h.id = HOST_ID;
    /* fixed in the corner, above the page, taking no room in its layout (place() may set it beside the size selector) */
    h.style.cssText = 'all: initial; position: fixed; right: 16px; bottom: 16px; z-index: 2147483646;';
    const root = h.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    style.textContent = STYLE[MODE];
    const button = document.createElement('button');
    button.type = 'button';
    if (MODE === 'universal') {
      const mark = document.createElement('span');
      mark.className = 'mark';
      mark.setAttribute('aria-hidden', 'true');
      mark.textContent = 'F';
      button.append(mark, document.createTextNode('Check Fit with Fynd'));
    } else {
      button.textContent = 'Check Fit with Fynd';
    }
    button.title = 'Open Fynd’s Fit panel for this product';
    button.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      /* the shopper's own click only */
      if (!event.isTrusted || off) return;
      /* the address now, in the click: a button left on a page that is no longer a product presses nothing, and goes */
      const href = location.href;
      if (!isProductPage()) { sync(); return; }
      try {
        chrome.runtime.sendMessage({ type: 'fynd:page-press', href }).catch(() => {});
      } catch (err) {
        /* the extension was reloaded or removed since this page loaded: the button goes */
        stop();
      }
    });
    root.append(style, button);
    return h;
  }

  /* ---------- where the universal button sits: beside the size selector when that spot is clear, else the corner ---------- */
  const corner = () => {
    Object.assign(host.style, { position: 'fixed', left: '', top: '', right: '16px', bottom: '16px' });
    host.dataset.place = 'corner';
  };
  const inFixedLayer = (el) => {
    for (let n = el, i = 0; n && n !== document.documentElement && i < 30; n = n.parentElement, i++) {
      const p = getComputedStyle(n).position;
      if (p === 'fixed' || p === 'sticky') return true;
    }
    return false;
  };
  function place() {
    if (MODE !== 'universal' || !host || !host.isConnected) return;
    const a = found && found.anchor;
    if (!a || !a.isConnected || window.innerWidth < 720 || inFixedLayer(a)) { corner(); return; }
    const r = a.getBoundingClientRect();
    const w = host.offsetWidth || 190;
    const h = host.offsetHeight || 40;
    const x = r.right + 12;
    const y = r.top + Math.max(0, Math.min(r.height, 56) / 2 - h / 2);
    if (r.height <= 0 || x + w > window.innerWidth - 12 || y < 0 || y + h > window.innerHeight) { corner(); return; }
    /* what the button would cover: only the page's background, or the selector's own container around empty space */
    host.style.visibility = 'hidden';
    const hits = [[x + 4, y + 4], [x + w / 2, y + h / 2], [x + w - 4, y + h - 4]].map(([px, py]) => document.elementFromPoint(px, py));
    host.style.visibility = '';
    const clear = hits.every((el) => el && (el === document.documentElement || el === document.body || el.contains(a)));
    if (!clear) { corner(); return; }
    Object.assign(host.style, { position: 'absolute', right: '', bottom: '', left: `${Math.round(x + window.scrollX)}px`, top: `${Math.round(y + window.scrollY)}px` });
    host.dataset.place = 'beside';
  }
  /* universal only: the one frame's wait before placing (UNIQLO's button is fixed, and its script uses no timer at all) */
  let placing = 0;
  const placeSoon = () => { if (MODE === 'universal' && !placing) placing = requestAnimationFrame(() => { placing = 0; place(); }); };

  /* Off: the shopper took back Fynd's access (background.js says so to every open tab, as Chrome tells it), or the
     extension went. Unregistering a content script leaves pages it already ran in as they are, so this page takes its
     own button away, and no press is sent from it any more. Allowed again, background.js says so (or runs this script
     again): the button comes back, once. */
  let off = false;
  /* The page's redraw taking the button out: React (or the shop's own script) replacing <html>'s children, or <html>
     itself. Only those children are watched here — never the page's subtree, whose every redraw would wake this script. */
  let watched = null;
  const redraws = new MutationObserver(() => sync());
  function watch() {
    if (watched === document.documentElement) return;
    redraws.disconnect();
    redraws.observe(document, { childList: true });
    if (document.documentElement) redraws.observe(document.documentElement, { childList: true });
    watched = document.documentElement;
  }
  function sync() {
    if (!off) watch();
    /* every one this page holds: never more than one, whatever put another there */
    const shown = [...document.querySelectorAll(`#${HOST_ID}`)];
    if (!off && isProductPage() && document.documentElement) {
      if (shown.length > 1) shown.slice(1).forEach((n) => n.remove());
      if (!shown.length) document.documentElement.append(host || (host = build()));
      if (MODE === 'universal') placeSoon();
    } else {
      shown.forEach((n) => n.remove());
    }
    if (MODE === 'universal') followContent();
  }

  /* ---------- universal only: looked at again as the shop fills the page in ----------
     after a move (the address changed), a few times; and, only while the page has product data, after its content
     changes — debounced, never more often than every 0.4 s. A page with no product data is not watched at all. */
  let later = [];
  function lookAgainSoon() {
    if (MODE !== 'universal' || off) return;
    later.forEach(clearTimeout);
    later = [400, 1200, 3000].map((ms) => setTimeout(() => sync(), ms));
  }
  let contentTimer = 0;
  const content = new MutationObserver(() => {
    if (MODE !== 'universal' || contentTimer) return;
    contentTimer = setTimeout(() => { contentTimer = 0; sync(); }, 400);
  });
  let following = false;
  function followContent() {
    const want = !off && Boolean(found) && found.reason !== 'no product data' && Boolean(document.body);
    if (want && !following) { content.observe(document.body, { childList: true, subtree: true }); following = true; }
    if (!want && following) { content.disconnect(); following = false; }
  }
  function moved() {
    sync();
    lookAgainSoon();
  }

  function stop() {
    off = true;
    redraws.disconnect();
    watched = null;
    later.forEach(clearTimeout);
    later = [];
    sync();
  }
  function on() {
    off = false;
    sync();
  }
  /* back on a page that may have missed being told (one kept in the back-forward cache, a tab long in the background):
     ask whether Fynd is still allowed here, and go if not */
  function check() {
    if (off || document.visibilityState !== 'visible') return;
    try {
      chrome.runtime.sendMessage({ type: 'fynd:page-allowed' }).then((answer) => { if (!answer || answer.allowed !== true) stop(); }, () => {});
    } catch (err) {
      stop();
    }
  }
  chrome.runtime.onMessage.addListener((msg, sender) => {
    if (!msg || !sender || sender.id !== chrome.runtime.id) return;
    /* each message is for one button: UNIQLO's (no scope, as ever) or the universal one ('universal') */
    if ((msg.scope || 'uniqlo') !== MODE) return;
    if (msg.type === 'fynd:page-off') stop();
    if (msg.type === 'fynd:page-on') on();
  });

  window.fyndOnPage = { on };
  on();
  lookAgainSoon();
  /* the shop's own moves between pages (pushState, replaceState, Back, Forward): the Navigation API says each one, once
     it has happened, in this world too (Chrome 102+; the side panel this button opens needs 114+). popstate as well,
     for Back and Forward, and hashchange for a shop that moves by its address's hash. */
  window.addEventListener('popstate', () => moved());
  window.addEventListener('hashchange', () => moved());
  if (window.navigation && typeof window.navigation.addEventListener === 'function') window.navigation.addEventListener('navigatesuccess', () => moved());
  if (MODE === 'universal') {
    window.addEventListener('resize', placeSoon, { passive: true });
    /* from the corner to beside the selector once it scrolls into view */
    window.addEventListener('scroll', () => { if (host && host.isConnected && host.dataset.place === 'corner' && found && found.anchor) placeSoon(); }, { passive: true });
  }
  document.addEventListener('visibilitychange', check);
  window.addEventListener('pageshow', (event) => { if (event.persisted) check(); });
})();
