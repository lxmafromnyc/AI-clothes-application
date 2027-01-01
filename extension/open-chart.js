/* =========================================================
   Fynd extension — opening the page's own size chart, once

   fyndOpenChart runs in the page only when the Fit panel reads a fresh,
   explicit press (Fynd's toolbar button or its on-page "Check Fit with
   Fynd") and the page holds no size table yet (sidepanel.js openChart).
   Like collect.js it must stand alone: Chrome serialises the function
   itself, so it uses nothing from outside its own body.

   It clicks at most one control, and only one it is sure of:
     * its accessible name or visible words are a size chart's and
       nothing else: "Size Chart", "Size Guide", "Sizing Guide" (with an
       optional "View" / "Open" / "See" / "Show" before them)
     * it is shown, enabled and not hidden from assistive technology
     * it sits beside the product's own size selector (a group the page
       labels "size"), never in the site's navigation, header or footer,
       and never one of the sizes itself
     * it stays on this page: a button that submits no form, a summary,
       or a link to this page's own fragment — never a link elsewhere,
       a new tab or a download
     * it is the only such control: two or more, and none is clicked
   Having clicked, it waits, a bounded time, for a size-chart-shaped table that
   wasn't shown before the click to appear and stop changing — never
   only a dialog's shell — and says what happened. It reads nothing but
   those controls' words and whether a table is shown; the panel reads
   the page again (collect.js) and checks it is still the same product.

   With { find: true } it only says which control that would be (its
   words), by the same rules, and clicks nothing: the panel names it to
   the shopper — never a control in the site's navigation, header or
   footer, and none when two qualify or no size selector is there.
   ========================================================= */

/* exported fyndOpenChart */
async function fyndOpenChart(opts) {
  'use strict';
  const o = opts && typeof opts === 'object' ? opts : {};
  const WAIT_MS = Math.min(Math.max(Number(o.waitMs) || 5000, 300), 10000);
  const SETTLE_MS = 150;
  const fold = (s, max) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, max || 80);
  const NAME = /^(?:(?:view|open|see|show)\s+(?:the\s+)?)?(?:size|sizing)\s+(?:chart|guide)s?$/i;
  const PURCHASE = /\b(add to (bag|cart|basket)|buy|checkout|check out|purchase|pay)\b/i;
  const AWAY = 'nav, header, footer, [role="navigation"], [role="banner"], [role="contentinfo"], [role="menu"], [role="menubar"]';
  const start = location.href.split('#')[0];

  const shown = (el) => {
    if (!el || !el.getClientRects().length) return false;
    const style = getComputedStyle(el);
    return style.visibility !== 'hidden' && style.display !== 'none' && !el.closest('[hidden], [aria-hidden="true"], [inert]');
  };
  const byIds = (ids) => fold(String(ids || '').split(/\s+/).filter(Boolean).map((id) => { const n = document.getElementById(id); return n ? n.textContent : ''; }).join(' '));
  const accessibleName = (el) => byIds(el.getAttribute('aria-labelledby')) || fold(el.getAttribute('aria-label')) || fold(el.textContent) || fold(el.getAttribute('title'));

  /* ---- the product's own size selector: a group the page labels "size" (as collect.js reads it) ---- */
  const labelled = (el) => fold([el.getAttribute('aria-label'), el.getAttribute('name'), el.id, el.querySelector && (el.querySelector('legend, [role="heading"]') || {}).textContent,
    byIds(el.getAttribute('aria-labelledby'))].filter(Boolean).join(' '), 120);
  const sizeGroups = Array.from(document.querySelectorAll('fieldset, [role="radiogroup"], [role="group"], [role="listbox"], select, [data-size-picker]')).slice(0, 30)
    .filter((g) => (/\bsize\b/i.test(labelled(g)) || g.hasAttribute('data-size-picker')) && shown(g));
  if (!sizeGroups.length) return { outcome: 'no-size-selector', clicked: false };
  /* beside it: the control and the selector share a container within a few levels of the control */
  const NEAR_LEVELS = 6;
  const nearSizes = (el) => {
    let node = el.parentElement;
    for (let i = 0; node && node !== document.body && node !== document.documentElement && i < NEAR_LEVELS; i++, node = node.parentElement) {
      if (sizeGroups.some((g) => node.contains(g))) return true;
    }
    return false;
  };

  /* ---- the controls whose words are a size chart's ---- */
  const named = Array.from(document.querySelectorAll('button, [role="button"], a, summary')).slice(0, 3000).filter((el) => {
    const name = accessibleName(el);
    const words = fold(el.textContent);
    if (!(NAME.test(name) || NAME.test(words)) || PURCHASE.test(`${name} ${words}`)) return false;
    if (!shown(el) || el.closest(AWAY)) return false;
    /* never one of the sizes, or a control inside the selector */
    if (sizeGroups.some((g) => g.contains(el))) return false;
    return true;
  });
  /* a control nested in another (a span-wrapped button in a link) counts once: the outermost */
  const controls = named.filter((el) => !named.some((other) => other !== el && other.contains(el)));
  if (!controls.length) return { outcome: 'none', clicked: false };
  const near = controls.filter(nearSizes);
  if (!near.length) return { outcome: 'not-near', clicked: false, count: controls.length };
  if (near.length > 1) return { outcome: 'ambiguous', clicked: false, count: near.length };
  const control = near[0];
  const words = accessibleName(control).slice(0, 60);

  /* ---- only a control that stays on this page ---- */
  const disabled = control.disabled || control.getAttribute('aria-disabled') === 'true';
  let stays = !disabled;
  if (control.tagName === 'A') {
    const href = control.getAttribute('href');
    const target = fold(control.getAttribute('target')).toLowerCase();
    const inPage = href === null || /^#/.test(href.trim()) || /^javascript:\s*(void\s*\(\s*0\s*\)\s*;?|;)?$/i.test(href.trim());
    stays = stays && inPage && !control.hasAttribute('download') && (!target || target === '_self');
  }
  /* a button in a form submits it unless the page says it is a plain button */
  if (control.tagName === 'BUTTON' && control.form && String(control.getAttribute('type') || '').toLowerCase() !== 'button') stays = false;
  /* opts.find: only which control is the product's own, by the same rules — for the panel's words to the shopper
     (sidepanel.js findChartControl). Nothing is clicked. */
  if (o.find === true) return { outcome: stays ? 'found' : 'unsafe', clicked: false, words };
  if (!stays) return { outcome: 'unsafe', clicked: false, words };

  /* ---- a size chart's shape: a table (or ARIA grid) shown, with rows of numbers, no form control ---- */
  const TABLES = 'table, [role="table"], [role="grid"]';
  const chartLike = (t) => {
    if (t.querySelector('input, select, textarea, button')) return false;
    const rows = t.tagName === 'TABLE' ? Array.from(t.rows) : Array.from(t.querySelectorAll('[role="row"]'));
    if (rows.length < 3) return false;
    const numeric = rows.reduce((n, r) => n + Array.from(r.tagName === 'TR' ? r.cells : r.querySelectorAll('[role="cell"], [role="gridcell"]')).filter((c) => /\d/.test(c.textContent || '')).length, 0);
    return numeric >= 4;
  };
  const charts = () => Array.from(document.querySelectorAll(TABLES)).slice(0, 60).filter((t) => (t.tagName === 'TABLE' || !t.closest('table')) && shown(t) && chartLike(t));
  const before = new Set(charts());
  const rowsOf = (list) => list.map((t) => (t.tagName === 'TABLE' ? t.rows.length : t.querySelectorAll('[role="row"]').length)).join(',');

  control.click();

  /* ---- the chart itself, rendered: watched for a bounded time, then let go ---- */
  return new Promise((resolve) => {
    const began = Date.now();
    let last = null;
    let steadySince = 0;
    let done = false;
    let observer = null;
    let timer = null;
    const finish = (out) => {
      if (done) return;
      done = true;
      if (observer) observer.disconnect();
      if (timer) clearInterval(timer);
      resolve(Object.assign({ clicked: true, words }, out));
    };
    const look = () => {
      if (done) return;
      if (location.href.split('#')[0] !== start) { finish({ outcome: 'navigated' }); return; }
      const fresh = charts().filter((t) => !before.has(t));
      if (fresh.length) {
        const shape = rowsOf(fresh);
        if (shape !== last) { last = shape; steadySince = Date.now(); }
        else if (Date.now() - steadySince >= SETTLE_MS) { finish({ outcome: 'opened', tables: fresh.length }); return; }
      }
      if (Date.now() - began >= WAIT_MS) {
        const dialog = Boolean(document.querySelector('dialog[open], [role="dialog"], [aria-modal="true"]'));
        finish({ outcome: 'timeout', dialog });
      }
    };
    observer = new MutationObserver(look);
    observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true, characterData: true });
    timer = setInterval(look, 50);
    look();
  });
}
