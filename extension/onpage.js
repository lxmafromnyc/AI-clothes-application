/* =========================================================
   Fynd extension — the on-page "Check Fit with Fynd" button (UNIQLO US only)

   Registered by background.js only while the shopper has allowed Fynd on
   https://www.uniqlo.com (an optional host permission, asked for in the Fit
   panel), and only for that origin. It runs after retailers.js, in the
   extension's own isolated world.

   It reads nothing from the page: no product, no size chart, no form. It
   looks only at the page's address, with FyndRetailers.match (the same
   recogniser the rest of the extension uses), and while that address is a
   UNIQLO product page it shows one small button, fixed in the page's
   bottom-right corner, drawn in its own closed shadow root so the page's
   styles and the button's never touch. It never moves, clicks or changes
   anything of the shop's own: its size picker, size guide and bag are left
   as they are. Off a product page (UNIQLO's own navigation between pages
   included) the button is taken away.

   A press is the shopper's own click, and only that (event.isTrusted: a
   page's script can't make one). It sends background.js one message, with
   nothing in it: the worker takes the tab and the address from Chrome, opens
   the Fit panel in the click itself, and the panel reads this product as it
   does on a toolbar press.

   Running it again in the same page (a registration made twice, the script
   injected again) adds no second button.

   Taken back (the shopper turns the button off, or removes Fynd's access to
   UNIQLO on chrome://extensions), background.js tells every open tab: this
   page takes its button away and presses nothing more, without a reload. A
   page that missed being told asks again when it comes back into view.
   Allowed again, it is told (or run again) and shows the button once.
   ========================================================= */

(function () {
  'use strict';

  /* already here in this page (injected again, or allowed again): on, once — never a second button */
  if (window.fyndOnPage && typeof window.fyndOnPage.on === 'function') { window.fyndOnPage.on(); return; }

  const HOST_ID = 'fynd-check-fit';
  const isProductPage = () => {
    const match = typeof FyndRetailers !== 'undefined' ? FyndRetailers.match(location.href) : null;
    return Boolean(match && match.retailer && match.retailer.id === 'uniqlo-us' && match.product);
  };

  let host = null;
  function build() {
    const h = document.createElement('div');
    h.id = HOST_ID;
    /* fixed in the corner, above the page, taking no room in its layout */
    h.style.cssText = 'all: initial; position: fixed; right: 16px; bottom: 16px; z-index: 2147483646;';
    const root = h.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    /* the system's own colours: readable in light and dark, and nothing of the shop's restyled */
    style.textContent = 'button { font: 600 14px/1.2 system-ui, sans-serif; padding: 10px 16px; border: 2px solid CanvasText; border-radius: 999px; background: Canvas; color: CanvasText; cursor: pointer; } button:focus-visible { outline: 3px solid Highlight; outline-offset: 2px; }';
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = 'Check Fit with Fynd';
    button.title = 'Open Fynd’s Fit panel for this product';
    button.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      /* the shopper's own click only */
      if (!event.isTrusted || off) return;
      try {
        chrome.runtime.sendMessage({ type: 'fynd:page-press' }).catch(() => {});
      } catch (err) {
        /* the extension was reloaded or removed since this page loaded: the button goes */
        stop();
      }
    });
    root.append(style, button);
    return h;
  }

  /* Off: the shopper took back Fynd's access to UNIQLO (background.js says so to every open tab, as Chrome tells it),
     or the extension went. Unregistering a content script leaves pages it already ran in as they are, so this page
     takes its own button away, and no press is sent from it any more. Allowed again, background.js says so (or runs
     this script again): the button comes back, once. */
  let off = false;
  let ticking = null;
  function sync() {
    const shown = document.getElementById(HOST_ID);
    if (!off && isProductPage()) {
      if (!shown) document.documentElement.append(host || (host = build()));
    } else if (shown) {
      shown.remove();
    }
  }
  function stop() {
    off = true;
    if (ticking) { clearInterval(ticking); ticking = null; }
    sync();
  }
  function on() {
    off = false;
    /* UNIQLO moves between pages without loading a new one: look again now and then (the address may have changed,
       or the page took the button away while redrawing) */
    if (!ticking) ticking = setInterval(sync, 1000);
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
    if (msg.type === 'fynd:page-off') stop();
    if (msg.type === 'fynd:page-on') on();
  });

  window.fyndOnPage = { on };
  on();
  window.addEventListener('popstate', sync);
  if (window.navigation && typeof window.navigation.addEventListener === 'function') window.navigation.addEventListener('navigatesuccess', sync);
  document.addEventListener('visibilitychange', check);
  window.addEventListener('pageshow', (event) => { if (event.persisted) check(); });
})();
