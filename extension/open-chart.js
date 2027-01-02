/* =========================================================
   Fynd extension — opening the page's own size chart, once

   fyndOpenChart runs in the page only when the Fit panel reads a fresh,
   explicit press (Fynd's toolbar button or its on-page "Check Fit with
   Fynd") and the page holds no size table yet (sidepanel.js openChart).
   Like collect.js it must stand alone: Chrome serialises the function
   itself, so it uses nothing from outside its own body.

   It clicks at most one control, and only one it is sure of:
     * it can be pressed: a button, a link, a summary, or any element —
       a shop's own custom element too — that says it is one (a button
       or link role, aria-haspopup, a place in the tab order)
     * its accessible name (aria-labelledby, aria-label, its words,
       title; for an icon with none, the name of what its aria-controls
       opens) or its visible words are a size guide's and nothing else:
       "Size Chart", "Size Guide", "Sizing Guide", "Size Measurements",
       "Size Information", "Product Measurements", "Garment
       Measurements", "Measurements", in any case, with an optional
       "View" / "Open" / "See" / "Show" before them
     * it is shown, enabled and not hidden from assistive technology
     * it sits beside the product's own size selector (a group the page
       labels "size", or — a plain list the page doesn't label — two or
       more options each named as a size by its own accessible name,
       "Select Size: XS", "Size M", or — sizes not listed until "Add" is
       pressed, as Zara's — the container the page's own class or id
       names a size selector or picker), never in the site's navigation,
       header or footer, and never one of the sizes itself
     * it stays on this page — itself and any link or button it sits
       in: a button that submits no form, a summary, or a link to this
       page's own fragment; never a link elsewhere, a new tab or a
       download
     * it is the only such control: two or more, and none is clicked
   The page is looked through with the open shadow roots it holds (a
   shop's web components); a closed shadow root gives no way in, and
   none is tried.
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
  const MAX_NODES = 20000;
  const fold = (s, max) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, max || 80);
  /* a size guide's own words, and nothing else: "Size Chart", "Size Guide", "Sizing Guide", "Size Measurements",
     "Size Information", "Product Measurements" (Zara's), "Garment Measurements", "Measurements" — in any case, with an
     optional "View" / "Open" / "See" / "Show" before them */
  const NAME = /^(?:(?:view|open|see|show)\s+(?:the\s+)?)?(?:(?:size|sizing)\s+(?:chart|guide|measurements?|information|info)s?|(?:product|garment)\s+measurements?|measurements)$/i;
  const PURCHASE = /\b(add to (bag|cart|basket)|buy|checkout|check out|purchase|pay)\b/i;
  const AWAY = 'nav, header, footer, [role="navigation"], [role="banner"], [role="contentinfo"], [role="menu"], [role="menubar"]';
  /* what can be pressed: a button, a link, a summary, or any element — a shop's own custom element included — that
     says it is one (a button or link role, a popup it opens, a place in the tab order) */
  const INTERACTIVE = 'button, a, summary, [role="button"], [role="link"], [aria-haspopup]:not([aria-haspopup="false"]), [tabindex]:not([tabindex="-1"])';
  const FIELDS = 'input, select, textarea, option, label';
  const GROUPS = 'fieldset, [role="radiogroup"], [role="group"], [role="listbox"], select, [data-size-picker]';
  const TABLES = 'table, [role="table"], [role="grid"]';
  const start = location.href.split('#')[0];

  /* ---- the page, with every open shadow root in it: a closed one gives no way in, and none is tried ---- */
  const everything = () => {
    const out = [];
    const walk = (root) => {
      for (const el of root.querySelectorAll('*')) {
        if (out.length >= MAX_NODES) return;
        out.push(el);
        if (el.shadowRoot) walk(el.shadowRoot);
      }
    };
    walk(document);
    return out;
  };
  /* the element an element sits in, across a shadow root's edge to its host */
  const up = (el) => el.parentElement || (el.parentNode && el.parentNode.host) || null;
  const within = (el, test) => { for (let n = el; n; n = up(n)) if (test(n)) return n; return null; };
  const inside = (outer, el) => Boolean(within(el, (n) => n === outer));
  const shown = (el) => {
    if (!el || !el.getClientRects().length) return false;
    const style = getComputedStyle(el);
    return style.visibility !== 'hidden' && style.display !== 'none' && !within(el, (n) => n.hasAttribute('hidden') || n.getAttribute('aria-hidden') === 'true' || n.hasAttribute('inert'));
  };
  /* an id, in the document or shadow root the element is in */
  const byId = (el, id) => { const root = el.getRootNode(); return root && typeof root.getElementById === 'function' ? root.getElementById(id) : document.getElementById(id); };
  const byIds = (el, ids) => fold(String(ids || '').split(/\s+/).filter(Boolean).map((id) => { const n = byId(el, id); return n ? n.textContent : ''; }).join(' '));
  const accessibleName = (el) => byIds(el, el.getAttribute('aria-labelledby')) || fold(el.getAttribute('aria-label')) || fold(el.textContent) || fold(el.getAttribute('title'));
  /* a control with no name of its own (an icon): the name of what it opens, by aria-controls */
  const relatedName = (el) => {
    const id = fold(el.getAttribute('aria-controls')).split(' ')[0];
    const t = id ? byId(el, id) : null;
    if (!t) return '';
    return byIds(t, t.getAttribute('aria-labelledby')) || fold(t.getAttribute('aria-label')) || fold((t.querySelector('h1, h2, h3, h4, [role="heading"]') || {}).textContent);
  };
  const all = everything();

  /* ---- the product's own size selector: a group the page labels "size" (as collect.js reads it) ---- */
  const labelled = (el) => fold([el.getAttribute('aria-label'), el.getAttribute('name'), el.id, el.querySelector && (el.querySelector('legend, [role="heading"]') || {}).textContent,
    byIds(el, el.getAttribute('aria-labelledby'))].filter(Boolean).join(' '), 120);
  const labelledGroups = all.filter((g) => g.matches(GROUPS)).slice(0, 30)
    .filter((g) => (/\bsize\b/i.test(labelled(g)) || g.hasAttribute('data-size-picker')) && shown(g));
  /* a size selector the page doesn't label as a group — a plain list of links or buttons — known by its options: each
     one's own accessible name says it is a size ("Select Size: XS", "Size M", "Size: 32"), the words after "size" a
     size's (as collect.js reads a size). The selector is the nearest element holding two or more of them; one such
     option alone is no selector. Never in the site's navigation, header or footer */
  const SIZE_NAMED = /^(?:(?:select|choose|pick)\s+)?size\s*[:\-–]?\s*(\S.{0,14})$/i;
  const LOOKS_SIZE = /^(?:[2-6]?x{0,4}[sml]|xx?s|xx?l|[2-6]xl|one size|os|\d{1,3}(?:\s*[x/×]\s*\d{1,2})?)$/i;
  const sizeNamed = (el) => { const m = SIZE_NAMED.exec(accessibleName(el)); return Boolean(m && LOOKS_SIZE.test(m[1].trim())); };
  const options = all.filter((el) => el.matches('a, button, [role="radio"], [role="option"]')).slice(0, 3000)
    .filter((el) => sizeNamed(el) && shown(el) && !within(el, (n) => n.matches(AWAY))).slice(0, 200);
  const OPTION_LEVELS = 4;
  const listed = [];
  options.forEach((opt) => {
    let node = up(opt);
    for (let i = 0; node && node !== document.body && node !== document.documentElement && i < OPTION_LEVELS; i++, node = up(node)) {
      if (options.some((other) => other !== opt && inside(node, other))) { if (!listed.includes(node)) listed.push(node); return; }
    }
  });
  /* each selector once: a list inside (or the same as) a group already labelled "size" is that group */
  const optionGroups = labelledGroups.concat(listed.filter((g) => !labelledGroups.some((lg) => inside(lg, g)) && shown(g)));
  /* a size selector the page itself names as one — a class or id that says "size selector" / "size picker"
     (product-detail-size-selector-std, sizePicker) — though it lists no size yet: Zara's shows its sizes only once its
     "Add" button is pressed, which is never pressed here. Shown, never in the site's navigation, header or footer; the
     outermost once. Unlike a group or list of sizes, a control inside it is not one of the sizes, so it stays a candidate */
  const SELECTOR_WORDS = (s) => /(?:^|\s)size\s?(?:selector|picker)(?:\s|$)/.test(` ${String(s || '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[-_]+/g, ' ').toLowerCase()} `);
  const namesSelector = (el) => String(el.getAttribute('class') || '').split(/\s+/).concat(el.id || '').some(SELECTOR_WORDS);
  const namedSelectors = all.filter((el) => (el.id || el.hasAttribute('class')) && namesSelector(el)).slice(0, 30)
    .filter((el) => shown(el) && !within(el, (n) => n.matches(AWAY)));
  const pageNamed = namedSelectors.filter((el) => !namedSelectors.some((other) => other !== el && inside(other, el)) && !optionGroups.some((g) => inside(g, el)));
  const sizeGroups = optionGroups.concat(pageNamed);
  if (!sizeGroups.length) return { outcome: 'no-size-selector', clicked: false };
  /* beside it: the control and the selector share a container within a few levels of the control */
  const NEAR_LEVELS = 6;
  const nearSizes = (el) => {
    let node = up(el);
    for (let i = 0; node && node !== document.body && node !== document.documentElement && i < NEAR_LEVELS; i++, node = up(node)) {
      if (sizeGroups.some((g) => inside(node, g))) return true;
    }
    return false;
  };

  /* ---- the controls whose words are a size guide's ---- */
  const named = all.filter((el) => el.matches(INTERACTIVE) && !el.matches(FIELDS)).slice(0, 3000).filter((el) => {
    const name = accessibleName(el) || relatedName(el);
    const words = fold(el.textContent);
    if (!(NAME.test(name) || NAME.test(words)) || PURCHASE.test(`${name} ${words}`)) return false;
    if (!shown(el) || within(el, (n) => n.matches(AWAY))) return false;
    /* never one of the sizes, or a control inside a group or list of them */
    if (optionGroups.some((g) => inside(g, el))) return false;
    return true;
  });
  /* a control wrapped in another (a button inside a custom element that says it is one) counts once: the innermost,
     whose click reaches both — and whatever it sits in is checked below as well */
  const controls = named.filter((el) => !named.some((other) => other !== el && inside(el, other)));
  if (!controls.length) return { outcome: 'none', clicked: false };
  const near = controls.filter(nearSizes);
  if (!near.length) return { outcome: 'not-near', clicked: false, count: controls.length };
  if (near.length > 1) return { outcome: 'ambiguous', clicked: false, count: near.length };
  const control = near[0];
  const words = (accessibleName(control) || relatedName(control)).slice(0, 60);

  /* ---- only a control that stays on this page — itself, and any link or button it sits in ---- */
  const disabled = control.disabled === true || control.getAttribute('aria-disabled') === 'true';
  let stays = !disabled;
  const link = within(control, (n) => n.tagName === 'A' && n.hasAttribute('href'));
  if (link) {
    const href = link.getAttribute('href').trim();
    const target = fold(link.getAttribute('target')).toLowerCase();
    const inPage = /^#/.test(href) || /^javascript:\s*(void\s*\(\s*0\s*\)\s*;?|;)?$/i.test(href);
    stays = stays && inPage && !link.hasAttribute('download') && (!target || target === '_self');
  }
  /* a button in a form submits it unless the page says it is a plain button */
  const button = within(control, (n) => n.tagName === 'BUTTON');
  if (button && button.form && String(button.getAttribute('type') || '').toLowerCase() !== 'button') stays = false;
  /* opts.find: only which control is the product's own, by the same rules — for the panel's words to the shopper
     (sidepanel.js findChartControl). Nothing is clicked. */
  if (o.find === true) return { outcome: stays ? 'found' : 'unsafe', clicked: false, words };
  if (!stays) return { outcome: 'unsafe', clicked: false, words };

  /* ---- a size chart's shape: a table (or ARIA grid) shown, with rows of numbers, no form control ---- */
  const chartLike = (t) => {
    if (t.querySelector('input, select, textarea, button')) return false;
    const rows = t.tagName === 'TABLE' ? Array.from(t.rows) : Array.from(t.querySelectorAll('[role="row"]'));
    if (rows.length < 3) return false;
    const numeric = rows.reduce((n, r) => n + Array.from(r.tagName === 'TR' ? r.cells : r.querySelectorAll('[role="cell"], [role="gridcell"]')).filter((c) => /\d/.test(c.textContent || '')).length, 0);
    return numeric >= 4;
  };
  /* in the page and its open shadow roots: a chart drawn in a shadow root is seen here, though collect.js reads only
     the page's own light DOM — the panel then says it found no table it could read */
  const charts = () => everything().filter((t) => t.matches(TABLES) && (t.tagName === 'TABLE' || !(up(t) && within(up(t), (n) => n.tagName === 'TABLE'))))
    .slice(0, 60).filter((t) => shown(t) && chartLike(t));
  const before = new Set(charts());
  const rowsOf = (list) => list.map((t) => (t.tagName === 'TABLE' ? t.rows.length : t.querySelectorAll('[role="row"]').length)).join(',');

  control.click();

  /* ---- the chart itself, rendered: looked for every 100 ms for a bounded time, then let go ---- */
  return new Promise((resolve) => {
    const began = Date.now();
    let last = null;
    let steadySince = 0;
    let done = false;
    let timer = null;
    const finish = (out) => {
      if (done) return;
      done = true;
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
        const dialog = everything().some((n) => n.matches('dialog[open], [role="dialog"], [aria-modal="true"]'));
        finish({ outcome: 'timeout', dialog });
      }
    };
    timer = setInterval(look, 100);
    look();
  });
}
