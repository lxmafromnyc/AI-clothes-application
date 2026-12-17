/* =========================================================
   Fynd — Find Fit: the garment that fits

   The reference the item is compared with, in one of two places:

     saved      the garments on the shopper's fit profile — read with
                their own session (Account.fitProfile.read: the server
                takes no id from the page) — each with a way to change it
     this visit a garment described right here, by anyone, account or
                not: kept in this tab's sessionStorage until the tab
                closes, and sent only in the body of a comparison
                (Account.sizing.compareWith), which keeps nothing.
                Saving it to a fit profile is a separate, explicit step
                (assets/find-fit-save.js)

   The form asks only for what the fit profile itself holds, in its own
   shape — one type's answers, { favorite, line, anchor: { brand, size,
   product, measurements } } — and checks it with the profile's own
   validator (FitProfileSchema.normaliseGuide), so there is one
   reference format. The four measurements are optional, each said how
   to take, and never asked for when the shopper can't take them; no
   value is filled in or suggested. Nothing invented is ever shown as
   theirs.

     signed-out / none   the form, or the garment described this visit
     saved               the saved garments, each with Change

   Which of those it is, is said first, above everything else in the
   section (#ff-ref-account): the saved garment in use; signed in with
   none saved yet; or signed out, with a way to sign in for one saved
   before. A returning shopper never has to wonder whether to type
   their garment again.

   The form is there from the start, as step 1: the garment comes first,
   and the item's step opens (Next) only once this garment can be the
   reference (usable(), below). Changing the item never takes away what
   was typed. Whether the two can be compared is the server's to say,
   when they are compared (assets/find-fit-manual.js).

   Find your garment: a box at the top of the form searches Fynd's
   catalogue and its checked records as the shopper types
   (assets/catalog-suggest.js), a size typed with the words read apart.
   A product picked fills the fields below — type, brand, product, fit
   line, and a letter size the form takes — and is then checked on the
   server (POST ?check=1, the product as the item): what Fynd holds for
   it is said from that answer alone. Its sizes are then shown under the
   search — only those Fynd's data lists for it — and picking one keeps
   the garment through the same checks "Use this garment" runs. The type,
   the size on its label and the measurements wait behind "Can't find
   your garment? Enter measurements manually". Picking proves nothing:
   whether a product's measurements stand in for theirs is the size
   engine's to decide when it compares (engine.js referenceEntry).

   Search shops: the same box, with Search shops (or Enter when nothing
   on Fynd's list is offered), searches real listings across retailers
   through the item's own search (assets/find-fit-search.js:
   /api/search, 20 a page, Load more from the server, one live product
   search per new search and none per page; no AI). A listing is only a
   product's identity — never measurements. Picking one asks the server
   what it holds for that exact product (POST ?check=1 by its link):
   a checked record of it is used as any found product is; anything else
   is said plainly ("no verified measurements for this exact garment"),
   the hand measurements open, and the garment can't be used until they
   are entered — no brand chart, no other model's measurements, nothing
   guessed. The engine's own rule (engine.js prepare: an exact, verified
   record in the label's size, or the shopper's own measurements) is what
   any comparison then uses.

   Popular Wardrobe Anchors: products a shopper may own, offered as the
   garment in one click — only those Fynd's records hold checked
   finished-garment measurements for (GET ?anchors=1, records.summary
   comparable), so none is ever offered on data nobody checked. Picking
   one fills the form with its type, brand and product; the size on its
   label is still the shopper's to say.

   Which reference a comparison uses is the size engine's to decide
   (api/_sizing/engine.js referenceEntry): the one of the item's own
   kind, or for a hoodie or sweatshirt the other fleece top's. A saved
   one is used whenever the shopper has one; otherwise this visit's.

     FindFitReference.refresh()   read the profile again and redraw
     FindFitReference.unsaved()   this visit's garment, { type, garment },
                                  when no saved reference is in use
     FindFitReference.current()   this visit's garment, saved or not in use
     FindFitReference.forget()    clear this visit's garment
     FindFitReference.unlock()    kept for older callers: the form is always open
     FindFitReference.locked()    false: the garment never waits for the item
     FindFitReference.useAnchor(a)  the form, filled from one wardrobe anchor
   ========================================================= */

(function (global) {
  'use strict';

  const doc = global.document;
  const root = doc && doc.getElementById('ff-reference');
  const Schema = global.FitProfileSchema;
  if (!root || !global.SizeChart || !Schema) return;
  const { el } = global.SizeChart;

  /* the kinds the size engine can compare, in the order a shopper thinks of them */
  const KINDS = ['hoodies', 'sweatshirts', 'tshirts'].filter((id) => Schema.SIZED_TYPES.includes(id));
  const LINE_WORDS = { men: 'men’s', women: 'women’s', unisex: 'unisex' };
  const KEY = 'fynd:find-fit:reference';
  const cap = (t) => t.replace(/^./, (c) => c.toUpperCase());

  const setupHref = (kind) => `fit-profile.html?${new URLSearchParams(Object.assign(kind ? { for: kind } : {}, { from: 'find-fit' }))}`;
  function link(href, text, cls) {
    const a = el('a', cls || 'guide-link', text);
    a.href = href;
    return a;
  }

  /* ---------- this visit's garment ---------- */

  /* { type, garment } as the profile's validator reads it, or null */
  function checked(value) {
    if (!value || typeof value !== 'object' || !KINDS.includes(value.type)) return null;
    const { answers, errors } = Schema.normaliseGuide({ garments: { [value.type]: value.garment } });
    const garment = !errors.length && answers.garments && answers.garments[value.type];
    return garment && garment.anchor ? { type: value.type, garment } : null;
  }
  function stored() {
    try { return checked(JSON.parse(global.sessionStorage.getItem(KEY) || 'null')); } catch (err) { return null; }
  }
  let visit = stored();
  /* Find Fit checks the item again whenever the reference changes; a
     change the shopper made says so (detail.by), so Find Fit may go on
     to compare — a profile read on its own never starts one */
  const changed = (by) => { try { doc.dispatchEvent(new global.CustomEvent('fynd:reference-change', { detail: { by: by || 'page' } })); } catch (err) { /* no events here */ } };
  function keep(value, by) {
    visit = value;
    global.setTimeout(() => changed(by), 0);
    try {
      if (value) global.sessionStorage.setItem(KEY, JSON.stringify(value));
      else global.sessionStorage.removeItem(KEY);
    } catch (err) { /* kept in this page only */ }
  }

  /* the shopper's state, as last read: whether a saved reference is in use */
  let savedInUse = false;
  let editing = false;
  /* a wardrobe anchor picked: the form's starting values, until used or cancelled */
  let prefill = null;
  /* how this visit's garment was found, for the anonymous counters: 'search' | 'link' | 'manual' */
  let pickedHow = null;
  let visitHow = null;
  /* a listing picked from the live search that Fynd holds no checked
     record of: usable only with the shopper's own measurements */
  let needsMeasures = false;
  /* the item's kind, once Find Fit knows it (assets/find-fit-item.js) */
  let itemType = null;
  const itemKind = () => itemType || (global.FindFitItem && global.FindFitItem.type ? global.FindFitItem.type() : null);
  /* the saved garment the shopper chose, or null for Fynd's own choice */
  let chosenKind = null;
  const FAMILY = { hoodies: 'fleece', sweatshirts: 'fleece', tshirts: 'tees' };

  /* ---------- the form ---------- */

  function field(labelText, control, hint) {
    const wrap = el('div', 'ffr-field');
    const label = el('label', 'profile-label', labelText);
    label.htmlFor = control.id;
    /* a select drawn as the site's own, its arrow in the palette — as the item's are */
    let shown = control;
    if (control.tagName === 'SELECT') {
      control.classList.add('profile-select');
      shown = el('span', 'select-wrap');
      shown.append(control);
    }
    wrap.append(label, shown);
    if (hint) {
      const p = el('p', 'ffr-hint', hint);
      p.id = `${control.id}-hint`;
      control.setAttribute('aria-describedby', p.id);
      wrap.append(p);
    }
    const err = el('p', 'form-error ffr-error');
    err.id = `${control.id}-error`;
    err.setAttribute('role', 'alert');
    wrap.append(err);
    return wrap;
  }
  function select(id, options, value) {
    const s = el('select', 'profile-input');
    s.id = id;
    options.forEach(([v, t]) => {
      const o = el('option', null, t);
      o.value = v;
      if (v === value) o.selected = true;
      s.append(o);
    });
    return s;
  }
  /* a short explanation behind a small, keyboard-reachable info button —
     opened and closed by assets/find-fit-manual.js, read by screen readers
     either way (the control points at it) */
  function info(id, label, text) {
    const b = el('button', 'ff-info', 'i');
    b.type = 'button';
    b.setAttribute('aria-expanded', 'false');
    b.setAttribute('aria-controls', id);
    b.setAttribute('aria-label', label);
    const p = el('p', 'ff-info-text', text);
    p.id = id;
    p.hidden = true;
    return [b, p];
  }
  /* what the shopper is shopping for, and the unit, chosen at the top of Find Fit */
  const topChoice = (name, fallback) => { const r = doc.querySelector(`input[name="${name}"]:checked`); return r ? r.value : fallback; };
  /* the kinds Find Fit compares for now — a garment kept as another keeps its own */
  const FIND_FIT_KINDS = ['hoodies', 'sweatshirts'].filter((k) => KINDS.includes(k));

  /* One measurement, as the item's are drawn beside it: its label and an
     info button, the value with its unit in the box, and — never hidden —
     how this form measures it (one way: GARMENT_MEASURES). */
  /* an example to type, never a value: in the garment's likely range, in the unit shown
     (find-fit-manual.js labelUnits picks the one for the unit chosen) */
  const EXAMPLES = { chestWidth: ['22.5', '57'], shoulderWidth: ['19.5', '49.5'], bodyLength: ['27.5', '70'], sleeveLength: ['25', '63.5'] };
  function measureRow(k, value) {
    const spec = Schema.GARMENT_MEASURES[k];
    const row = el('div', 'ff-mrow');
    row.dataset.dim = k;
    const id = `ffr-m-${k}`;
    const fieldBox = el('div', 'ff-mfield');
    const head = el('div', 'ff-mlabel');
    /* the item's own words for each, so both columns say the same */
    const label = el('label', 'profile-label', (global.FitCandidate && global.FitCandidate.LABELS[k]) || spec.label);
    label.htmlFor = id;
    const [button, text] = info(`${id}-info`, `How to measure: ${label.textContent.toLowerCase()}`, spec.how);
    head.append(label, button);
    /* how this form measures it (one way: GARMENT_MEASURES), in a few words — never hidden */
    const words = global.FitCandidate ? (global.FitCandidate.METHODS[k].find((m) => m.id === spec.method) || {}).label : null;
    const fixed = el('p', 'ff-method-fixed', words || spec.how);
    fixed.id = `${id}-method`;
    fixed.dataset.method = spec.method;
    const box = el('span', 'measure');
    const [inEx, cmEx] = EXAMPLES[k] || ['', ''];
    const control = input(id, 'text', value, { inputmode: 'decimal', autocomplete: 'off', 'data-measure': '', 'data-example-in': inEx, 'data-example-cm': cmEx, placeholder: inEx, 'aria-describedby': `${id}-method ${id}-info ${id}-error` });
    box.append(control, el('span', 'measure-unit', ''));
    box.lastChild.dataset.part = 'unit-label';
    const err = el('p', 'form-error ffr-error');
    err.id = `${id}-error`;
    err.setAttribute('role', 'alert');
    fieldBox.append(head, fixed, box, text, err);
    row.append(fieldBox);
    return row;
  }
  /* A garment laid flat, drawn inline, with where each of the three is measured as this form
     measures them (GARMENT_MEASURES): the chest straight across from armpit to armpit, the body
     length from the top of the shoulder beside the collar down to the hem, the sleeve from the
     shoulder seam to the cuff. No image is fetched. */
  function measureCue() {
    const svg = doc.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 160 120');
    svg.setAttribute('class', 'ffr-cue');
    svg.setAttribute('role', 'img');
    svg.setAttribute('focusable', 'false');
    svg.setAttribute('aria-label', 'A garment laid flat: chest straight across from armpit to armpit; body length from the top of the shoulder beside the collar to the hem; sleeve from the shoulder seam to the cuff.');
    const part = (tag, attrs) => { const n = doc.createElementNS(SVG_NS, tag); Object.entries(attrs).forEach(([a, v]) => n.setAttribute(a, v)); svg.append(n); return n; };
    part('path', { class: 'ffr-cue-garment', d: 'M70 14 Q80 24 90 14 L105 20 L142 74 L130 80 L103 42 L103 108 L57 108 L57 42 L30 80 L18 74 L55 20 Z' });
    /* chest: armpit to armpit */
    part('line', { class: 'ffr-cue-line', 'data-dim': 'chestWidth', x1: '58', y1: '46', x2: '102', y2: '46' });
    /* body length: the top of the shoulder, beside the collar, straight down to the hem */
    part('line', { class: 'ffr-cue-line', 'data-dim': 'bodyLength', x1: '68', y1: '16', x2: '68', y2: '107' });
    /* sleeve: the shoulder seam to the cuff */
    part('line', { class: 'ffr-cue-line', 'data-dim': 'sleeveLength', x1: '106', y1: '22', x2: '136', y2: '76' });
    [['Chest', '80', '41'], ['Length', '72', '90'], ['Sleeve', '128', '44']].forEach(([t, x, y]) => {
      const n = part('text', { class: 'ffr-cue-text', x, y, 'text-anchor': t === 'Chest' ? 'middle' : 'start' });
      n.textContent = t;
    });
    return svg;
  }

  function input(id, type, value, attrs) {
    const i = el('input', 'profile-input');
    i.id = id;
    i.type = type;
    if (value !== undefined && value !== null) i.value = String(value);
    Object.entries(attrs || {}).forEach(([k, v]) => i.setAttribute(k, v));
    return i;
  }

  function form(from) {
    const g = from ? from.garment : {};
    const a = (g && g.anchor) || {};
    const m = a.measurements || {};
    const box = el('div', 'ffr-form');
    box.setAttribute('role', 'group');
    box.setAttribute('aria-labelledby', 'ffr-form-title');
    /* the column's own heading says what this is; this names the group for screen readers */
    const title = el('p', 'ffr-title sr-only', 'Find a garment you own that fits the way you like. No account needed.');
    title.id = 'ffr-form-title';
    const find = finder();
    box.append(title, find);
    /* the garment found: its sizes, as Fynd's own data lists them, right under the search */
    const findRow = find.querySelector('.ffr-find-row');
    if (findRow && !find.hidden) findRow.after(pickArea()); else box.append(pickArea());
    /* the products Fynd holds checked measurements for, as one-click picks */
    if (anchorsHome) box.append(anchorsHome);

    /* the hand-entry fallback — the kind, the size on its label, the
       measurements — behind one link, and folded away until wanted */
    const manualLink = el('button', 'link-btn ffr-manual-link', 'Can’t find your garment? Enter measurements manually');
    manualLink.type = 'button';
    manualLink.id = 'ffr-manual-link';
    manualLink.setAttribute('aria-controls', 'ffr-manual-area');
    manualLink.setAttribute('aria-expanded', 'false');
    manualLink.addEventListener('click', () => {
      revealManual(true);
      const first = doc.getElementById('ffr-type-field') && !doc.getElementById('ffr-type-field').hidden ? doc.getElementById('ffr-type') : doc.getElementById('ffr-size');
      if (first) first.focus();
    });
    box.append(manualLink);
    const area = el('div', 'ffr-manual-area');
    area.id = 'ffr-manual-area';
    area.hidden = true;
    area.setAttribute('role', 'group');
    area.setAttribute('aria-label', 'Your garment, entered by hand');
    box.append(area);

    /* the one question after a product is found: the size on its label. The
       kind of garment is asked only while nothing else says it */
    const row = el('div', 'ffr-row');
    /* the kind: from the garment kept, the item's own kind, or the kind chosen for the item by hand —
       otherwise the shopper's to choose, never assumed */
    const typeField = field('Type', select('ffr-type', [['', 'Choose…']].concat(FIND_FIT_KINDS.concat(from && from.type && !FIND_FIT_KINDS.includes(from.type) ? [from.type] : []).map((k) => [k, cap(Schema.garmentOf(k).one)])),
      from ? from.type : (itemKind() && FIND_FIT_KINDS.includes(itemKind()) ? itemKind() : FIND_FIT_KINDS.includes(topChoice('ff-type', null)) ? topChoice('ff-type', null) : '')));
    typeField.id = 'ffr-type-field';
    row.append(
      typeField,
      field('Size on its label', select('ffr-size', [['', 'Choose…']].concat(Schema.LETTER_SIZES.map((s) => [s, s])), a.size || ''))
    );
    area.append(row);
    const brand = input('ffr-brand', 'text', a.brand, { maxlength: String(Schema.LIMITS.brandLength), autocomplete: 'off', list: 'ffr-brands', spellcheck: 'false' });
    const brands = el('datalist');
    brands.id = 'ffr-brands';
    Schema.ANCHOR_BRANDS.forEach((b) => { const o = el('option'); o.value = b; brands.append(o); });
    /* the rest is optional, and folded away: filled in from a product found, or left at its default —
       the brand too, which only a garment with neither a product nor measurements needs */
    const details = el('details', 'ffr-more');
    details.id = 'ffr-details';
    if (a.product || (a.brand && !a.measurements) || (g && (g.line || g.favorite === 'close'))) details.open = true;
    details.append(el('summary', 'ffr-more-summary', 'Brand, product, and how it fits (optional)'));
    details.append(field('Brand', brand), brands);
    const product = a.product ? (a.product.url || a.product.name || '') : '';
    const productField = field('Product name or link (optional)', input('ffr-product', 'text', product, { maxlength: '2000', autocomplete: 'off', spellcheck: 'false' }));
    const [productInfo, productText] = info('ffr-product-info', 'About the product name or link', 'If Fynd holds checked measurements for this exact product, it uses them for your garment.');
    /* the label and its information button on one line */
    const productLabel = productField.querySelector('label');
    const productHead = el('div', 'ff-mlabel');
    productLabel.before(productHead);
    productHead.append(productLabel, productInfo);
    productField.querySelector('input').after(productText);
    productField.querySelector('input').setAttribute('aria-describedby', 'ffr-product-info');
    details.append(productField);
    const row2 = el('div', 'ffr-row');
    row2.append(
      field('Sold as', select('ffr-line', [['not-sure', 'Not sure'], ['men', 'Men’s'], ['women', 'Women’s'], ['unisex', 'Unisex']], (g && g.line) || 'not-sure')),
      field('How it fits', select('ffr-favorite', [['perfect', 'Just how I like'], ['close', 'Close to how I like']], (g && g.favorite) || 'perfect'))
    );
    details.append(row2);

    /* the four measurements, laid flat, in the unit chosen at the top of
       Find Fit (kept in step by assets/find-fit-manual.js); any can be left
       blank — nothing is filled in */
    /* the fallback: its measurements, taken at home — open only when they're already there */
    const more = el('details', 'ffr-measure');
    more.id = 'ffr-manual';
    if (a.measurements) more.open = true;
    /* step 2 of the card: three quick measurements. The unit choice (#ff-units-strip, shared with
       the item and kept by find-fit-manual.js) is placed right after this summary while it is open */
    const summary = el('summary', 'ffr-more-summary ffr-step-title');
    summary.append(el('span', 'ffr-step-num', '2. '), doc.createTextNode('Enter 3 quick measurements from your garment'));
    more.append(summary);
    const intro = el('div', 'ffr-measure-intro');
    intro.append(el('p', 'ffr-measure-how', 'Lay your garment flat and measure across. These measurements let Fynd compare the garment you own with the item you’re considering.'), measureCue());
    more.append(intro);
    /* the unit: the garment's own, or the one chosen at the top — never assumed */
    const unit = input('ffr-unit', 'hidden', m.unit || topChoice('ff-unit', ''));
    more.append(unit);
    /* the three every comparison leans on, then the shoulder — optional, as every one is */
    const CORE = ['chestWidth', 'bodyLength', 'sleeveLength'].filter((k) => Schema.GARMENT_MEASURE_KEYS.includes(k));
    const grid = el('div', 'ff-measures ffr-core');
    CORE.forEach((k) => grid.append(measureRow(k, m[k])));
    more.append(grid);
    const rest = Schema.GARMENT_MEASURE_KEYS.filter((k) => !CORE.includes(k));
    if (rest.length) {
      const extra = el('div', 'ff-measures ffr-optional');
      extra.append(el('p', 'ffr-optional-title', 'Optional'));
      rest.forEach((k) => extra.append(measureRow(k, m[k])));
      more.append(extra);
    }
    /* how its sleeves are attached, only as the shopper says it: seam measurements are compared
       only between garments stated to be made the same way, never assumed (api/_sizing/engine.js) */
    const sleeves = select('ffr-construction', [['', 'Don’t know'], ['set-in', 'Set-in: a seam around the top of the arm'], ['raglan', 'Raglan: a seam from the underarm to the collar'], ['drop-shoulder', 'Dropped: the shoulder seam sits down the arm']], a.construction || '');
    sleeves.addEventListener('change', () => { if (global.FyndMetrics) global.FyndMetrics.manualInput('ffr-construction'); });
    more.append(field('How the sleeves are attached', sleeves,
      'Shoulders and sleeves measured from a seam are compared only when both garments are made the same way. Fynd doesn’t guess.'));
    area.append(more);
    /* the brand, product and fit: optional, after the measurements */
    area.append(details);

    /* the card's one action, outside the hand-entry fields so a product picked shows it while its
       measurements stay folded away: a verified product is kept with its size, anything else asks
       for the garment's own measurements first (useGarment) */
    const actions = el('div', 'ffr-actions ffr-use-row');
    actions.id = 'ffr-actions';
    const use = el('button', 'btn btn-secondary ffr-use', 'Use this garment');
    use.type = 'button';
    use.id = 'ffr-use';
    use.addEventListener('click', useGarment);
    const useNote = el('p', 'ffr-use-note');
    useNote.id = 'ffr-use-note';
    useNote.setAttribute('role', 'status');
    useNote.setAttribute('aria-live', 'polite');
    useNote.hidden = true;
    actions.append(useNote, use);
    box.append(actions);
    if (from || adding) {
      /* editing a kept garment, or adding another: back to it, unchanged */
      const cancel = el('button', 'btn btn-secondary ffr-cancel', 'Cancel');
      cancel.type = 'button';
      cancel.addEventListener('click', () => { editing = false; adding = false; closetTarget = null; prefill = null; pick = null; pickAsk += 1; redraw(); });
      const cancelRow = el('div', 'ffr-actions ffr-cancel-row');
      cancelRow.append(cancel);
      box.append(cancelRow);
    }
    /* open from the start when what it holds can't be shown any other way:
       measurements of its own, or a garment kept with no product to pick sizes from */
    if (a.measurements || (from && !pick)) {
      area.hidden = false;
      manualLink.hidden = true;
      manualLink.setAttribute('aria-expanded', 'true');
    }
    /* Use shows only with something to use: a product picked, or the hand-entry fields open */
    actions.hidden = area.hidden && !pick;
    if (pick) manualLink.hidden = true;
    /* Enter uses the garment here, as Use does, never the item's form around it —
       except in the search box, where Enter picks a match */
    box.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && e.target && e.target.tagName === 'INPUT') {
        e.preventDefault();
        if (e.target.id !== 'ffr-search') useGarment();
      }
    });
    return box;
  }

  /* ---------- the garment found, and its sizes ----------
     After a product is picked, its sizes are shown as buttons right under
     the search — only the sizes Fynd's own data lists for that product:
     its checked record (GET ?anchors=1, `sizes`) or the brand's product
     page (GET ?brand=&detail=, `sizes.list`). None is ever made up: with
     none listed, the size is the shopper's to choose by hand. A size the
     fit profile can't keep (FitProfileSchema.LETTER_SIZES) is shown, and
     said so, but can't be picked. Picking a size keeps the garment at
     once, through the same checks "Use this garment" runs (apply). */

  /* the pick: { url, name, brand, sizes: [label] | null, status: 'loading' | 'ready' | 'none' } */
  let pick = null;
  const PICK_KEY = 'fynd:find-fit:reference-pick';
  /* the pick behind this visit's garment, for its card and for Edit: kept beside it, never in it */
  let visitPick = (() => { try { const v = JSON.parse(global.sessionStorage.getItem(PICK_KEY) || 'null'); return v && typeof v.url === 'string' ? v : null; } catch (err) { return null; } })();
  function keepPick(value) {
    visitPick = value;
    try { if (value) global.sessionStorage.setItem(PICK_KEY, JSON.stringify(value)); else global.sessionStorage.removeItem(PICK_KEY); } catch (err) { /* this page only */ }
  }
  /* ---------- the v1 garment remembered on this device ----------
     Before the closet (below), one garment found by search and kept with a
     size picked was remembered under `fynd_saved_garment_v1`:
       { v: 1, url, brandId, code, name, brand, type, line, size, savedAt }
     It is only read now, to move it into the closet once; v1 data that
     doesn't read is dropped. */
  const SAVED_KEY = 'fynd_saved_garment_v1';
  const SAVED_VERSION = 1;
  function readSaved() {
    let raw = null;
    try { raw = global.localStorage.getItem(SAVED_KEY); } catch (err) { return null; }
    if (raw === null) return null;
    let v = null;
    try { v = JSON.parse(raw); } catch (err) { v = null; }
    const ok = v && typeof v === 'object' && v.v === SAVED_VERSION && typeof v.url === 'string' && /^https:\/\//.test(v.url) && v.url.length <= 2000
      && KINDS.includes(v.type) && typeof v.size === 'string' && Schema.LETTER_SIZES.includes(v.size)
      && (v.name === null || typeof v.name === 'string') && (v.brand === null || typeof v.brand === 'string');
    if (!ok) { clearSaved(); return null; }
    return v;
  }
  function clearSaved() {
    try { global.localStorage.removeItem(SAVED_KEY); } catch (err) { /* nothing kept */ }
  }

  /* ---------- the closet: up to three garments remembered on this device ----------
     localStorage `fynd_closet_v2`:
       { v: 2, activeId, items: [{ id, url, brandId, code, name, brand, type,
         line, size, savedAt, validatedAt, status, problem }], migratedFrom }
     Each item says only which product it is and the size the shopper
     picked — never measurements. Before one is used it is checked again
     with the server (validateItem) and held to the profile's own
     validator (checked); one that no longer holds is marked as needing an
     update and kept until the shopper changes or removes it. The default
     (activeId) is the one used on a return visit. A v1 garment is moved in
     once, when no closet exists yet; the v1 entry is removed only after
     the closet has been written and read back. */
  const CLOSET_KEY = 'fynd_closet_v2';
  const CLOSET_VERSION = 2;
  const CLOSET_MAX = 3;
  /* the fit profile's own sizing lines, 'not-sure' among them (FitProfileSchema SIZING_LINES) */
  const LINES = ['men', 'women', 'unisex', 'not-sure'];
  const RECORD_ID = /^[a-z0-9-]{1,120}$/;
  const recordIdOf = (x) => (typeof x === 'string' && RECORD_ID.test(x) ? x : null);
  /* one garment: the same product, kind and size — the same product in another size is another garment */
  const sameGarment = (x, y) => Boolean(x && y) && x.type === y.type && x.size === y.size && sameUrl(x.url, y.url);
  const optText = (x, max) => x === null || x === undefined || (typeof x === 'string' && x.length <= max);
  const when = (x) => (typeof x === 'string' && x.length <= 40 && !Number.isNaN(Date.parse(x)) ? x : null);
  /* one stored item, read field by field: anything else it holds is ignored */
  function closetItem(x) {
    if (!x || typeof x !== 'object') return null;
    if (typeof x.id !== 'string' || !/^g_[a-z0-9]{4,40}$/.test(x.id)) return null;
    if (typeof x.url !== 'string' || !/^https:\/\//.test(x.url) || x.url.length > 2000) return null;
    if (!KINDS.includes(x.type) || typeof x.size !== 'string' || !Schema.LETTER_SIZES.includes(x.size)) return null;
    if (!optText(x.name, 500) || !optText(x.brand, 200) || !optText(x.brandId, 100) || !optText(x.code, 100)) return null;
    /* Fynd's record of the exact product, when it was picked from Fynd's list: sent only beside its own link */
    if (!(x.recordId === null || x.recordId === undefined || (typeof x.recordId === 'string' && RECORD_ID.test(x.recordId)))) return null;
    if (!(x.line === null || x.line === undefined || LINES.includes(x.line))) return null;
    const flagged = x.status === 'needs-update';
    return {
      id: x.id, url: x.url, brandId: x.brandId || null, code: x.code || null, recordId: x.recordId || null, name: x.name || null, brand: x.brand || null,
      type: x.type, line: x.line || null, size: x.size, savedAt: when(x.savedAt), validatedAt: when(x.validatedAt),
      status: flagged ? 'needs-update' : x.status === 'ok' ? 'ok' : null,
      problem: flagged && typeof x.problem === 'string' ? x.problem.slice(0, 300) : null
    };
  }
  const emptyCloset = () => ({ v: CLOSET_VERSION, activeId: null, items: [], migratedFrom: null });
  /* the closet as stored, or null when there is none; one that doesn't read is removed */
  function readCloset() {
    let raw = null;
    try { raw = global.localStorage.getItem(CLOSET_KEY); } catch (err) { return null; }
    if (raw === null) return null;
    let v = null;
    try { v = JSON.parse(raw); } catch (err) { v = null; }
    if (!v || typeof v !== 'object' || v.v !== CLOSET_VERSION || !Array.isArray(v.items)) {
      try { global.localStorage.removeItem(CLOSET_KEY); } catch (err) { /* nothing kept */ }
      return null;
    }
    const items = [];
    v.items.forEach((x) => {
      const it = closetItem(x);
      if (it && items.length < CLOSET_MAX && !items.some((o) => o.id === it.id || sameGarment(o, it))) items.push(it);
    });
    const activeId = items.some((i) => i.id === v.activeId) ? v.activeId : (items[0] ? items[0].id : null);
    return { v: CLOSET_VERSION, activeId, items, migratedFrom: v.migratedFrom === 'v1' ? 'v1' : null };
  }
  /* kept in this page, and on the device when it can be: true once written and read back */
  let closet = null;
  function writeCloset(next) {
    closet = next;
    try {
      const text = JSON.stringify(next);
      global.localStorage.setItem(CLOSET_KEY, text);
      return global.localStorage.getItem(CLOSET_KEY) === text;
    } catch (err) { return false; }
  }
  /* the closet now: the device's copy (another tab may have changed it), else this page's */
  function currentCloset() {
    const stored = readCloset();
    if (stored) closet = stored;
    if (!closet) closet = emptyCloset();
    return { v: closet.v, activeId: closet.activeId, items: closet.items.map((i) => Object.assign({}, i)), migratedFrom: closet.migratedFrom };
  }
  const newId = () => {
    const c = global.crypto;
    const raw = c && typeof c.randomUUID === 'function' ? c.randomUUID().replace(/-/g, '') : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
    return `g_${raw.toLowerCase().slice(0, 24)}`;
  };
  /* the v1 garment's id: the same every time, so moving it in twice makes one item */
  function legacyId(url, type) {
    let h = 0x811c9dc5;
    const s = `${url}|${type}`;
    for (let i = 0; i < s.length; i += 1) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    return `g_v1${h.toString(36)}`;
  }
  /* once per page: the closet as stored; else the v1 garment moved into a new one */
  function migrate() {
    const existing = readCloset();
    if (existing) { closet = existing; return existing; }
    const legacy = readSaved();
    if (!legacy) return null;
    const item = closetItem({
      id: legacyId(legacy.url, legacy.type), url: legacy.url, brandId: legacy.brandId, code: legacy.code, name: legacy.name,
      brand: legacy.brand, type: legacy.type, line: legacy.line, size: legacy.size,
      savedAt: when(legacy.savedAt) || new Date().toISOString(), validatedAt: null, status: null
    });
    if (!item) return null;
    const next = { v: CLOSET_VERSION, activeId: item.id, items: [item], migratedFrom: 'v1' };
    /* the v1 entry goes only once the closet holding it reads back */
    if (writeCloset(next)) {
      const back = readCloset();
      if (back && back.items.some((i) => i.id === item.id)) clearSaved();
    }
    return next;
  }
  const garmentLabel = (i) => [i.brand, i.name].filter(Boolean).join(' · ') || cap(Schema.garmentOf(i.type).one);
  /* the closet item this visit's garment is, or null (a garment entered by hand never is) */
  function inUseItem() {
    const a = visit && visit.garment && visit.garment.anchor;
    if (!a || a.measurements || !a.product || !a.product.url || !closet) return null;
    return closet.items.find((i) => i.type === visit.type && i.size === a.size && sameUrl(i.url, a.product.url)) || null;
  }
  /* A garment found and its size picked, put in the closet:
       target { mode: 'use', id }      that item, checked again (the same garment only)
       target { mode: 'replace', id }  that item, changed to this garment
       otherwise                       the same garment's item (product and size), or a new one while there's room
     'full' when there's no room — nothing is overwritten, another size of a product held included. */
  function remember(entry, target) {
    const c = currentCloset();
    const now = new Date().toISOString();
    const fresh = (old) => Object.assign({ id: old ? old.id : newId(), savedAt: old && sameGarment(old, entry) && old.savedAt ? old.savedAt : now },
      entry, { validatedAt: now, status: 'ok', problem: null });
    let at = -1;
    if (target && target.id) {
      const t = c.items.findIndex((i) => i.id === target.id);
      /* a replacement only of the very item the flow began with: gone, or changed
         since (another tab, say), and this garment is saved as any new one is */
      const intact = t >= 0 && (target.mode !== 'replace' || sameGarment(c.items[t], target));
      if (intact && (target.mode === 'replace' || sameGarment(c.items[t], entry))) at = t;
    }
    if (at < 0) at = c.items.findIndex((i) => sameGarment(i, entry));
    if (at < 0 && c.items.length >= CLOSET_MAX) return 'full';
    const item = fresh(at >= 0 ? c.items[at] : null);
    if (at >= 0) c.items[at] = item; else c.items.push(item);
    /* one item per garment: another now holding the very same one (product and size) is merged, its default passed on */
    c.items = c.items.filter((i) => {
      const twin = i.id !== item.id && sameGarment(i, item);
      if (twin && c.activeId === i.id) c.activeId = item.id;
      return !twin;
    });
    if (!c.activeId || !c.items.some((i) => i.id === c.activeId)) c.activeId = item.id;
    writeCloset(c);
    return item;
  }
  /* an item that no longer holds: marked, never removed */
  function flagItem(id, problem) {
    const c = currentCloset();
    const it = c.items.find((i) => i.id === id);
    if (!it) return;
    it.status = 'needs-update';
    it.problem = problem;
    writeCloset(c);
  }
  const sameUrl = (x, y) => {
    const n = (u) => String(u || '').trim().replace(/[?#].*$/, '').replace(/\/+$/, '').toLowerCase();
    return Boolean(x && y) && n(x) === n(y);
  };
  /* a size label as the fit profile writes it ("2XL" is its "XXL"), or null when it can't keep it */
  const LABEL_FORM = { '2XL': 'XXL', XXXL: '3XL' };
  const keepable = (label) => {
    const up = String(label || '').trim().toUpperCase();
    const form = LABEL_FORM[up] || up;
    return Schema.LETTER_SIZES.includes(form) ? form : null;
  };
  /* the sizes Fynd's data lists for one product, or null */
  async function sizesFor(product, brandId) {
    await anchorsReady;
    const record = anchors.find((x) => sameUrl(x.url, product.url));
    if (record && Array.isArray(record.sizes) && record.sizes.length) return record.sizes.filter((x) => typeof x === 'string' && x);
    const sizing = global.Account && global.Account.sizing;
    if (brandId && product.code && sizing && sizing.detail) {
      const got = await sizing.detail(brandId, product.code);
      const list = got && got.ok && got.data && got.data.product && got.data.product.sizes && got.data.product.sizes.list;
      if (Array.isArray(list) && list.length) return list.filter((x) => typeof x === 'string' && x);
    }
    return null;
  }
  /* what Fynd's check (POST ?check=1) said of the product picked, kept as state with that exact
     product's link — { url, status, text } — apart from its size list and from what the card shows.
     A new pick clears it; it is only ever read back for the same link */
  let pickHeld = null;
  const heldFor = (url) => (pickHeld && url && sameUrl(pickHeld.url, url) ? { status: pickHeld.status, text: pickHeld.text, record: Boolean(pickHeld.record) } : null);
  /* whether the server's check answered for one of Fynd's own records (target.status 'record') */
  const isRecord = (check) => Boolean(check && check.target && check.target.status === 'record');
  /* a product picked: its sizes looked up, and drawn when they come — unless another pick came since */
  async function startPick(product, brandName, brandId) {
    const mine = pickAsk;
    /* a record's body-size guide goes with this exact product only: display, never a measurement */
    const guide = global.FyndSuggest && global.FyndSuggest.guideOf ? global.FyndSuggest.guideOf(product.guide) : null;
    /* its photo only as Fynd's list or records gave it (an https address), else its kind's outline */
    const imageUrl = typeof product.imageUrl === 'string' && /^https:\/\/[^\s"'<>]+$/i.test(product.imageUrl) ? product.imageUrl : null;
    pick = { url: product.url, name: product.name || null, brand: brandName || null, brandId: brandId || null, code: product.code || null,
      recordId: recordIdOf(product.recordId), line: LINES.includes(product.line) ? product.line : null,
      category: KINDS.includes(product.category) ? product.category : null, imageUrl, sizes: null, guide, chosen: null, status: 'loading' };
    drawPick();
    let list = null;
    /* the sizes the record of this exact product lists, else Fynd's other data */
    const own = Array.isArray(product.sizes) && product.sizes.length && product.sizes.every((x) => typeof x === 'string' && x) ? product.sizes.slice() : null;
    try { list = own || await sizesFor(product, brandId); } catch (err) { list = null; }
    if (mine !== pickAsk || !pick || !sameUrl(pick.url, product.url)) return;
    pick.sizes = list;
    pick.status = list ? 'ready' : 'none';
    drawPick();
    /* no sizes listed: the size on its label is chosen by hand */
    if (!list) { if (doc.getElementById('ffr-manual-area') && doc.getElementById('ffr-manual-area').hidden) pickOpened = true; revealManual(false); }
  }
  function pickArea() {
    const wrap = el('div', 'ffr-pick');
    wrap.id = 'ffr-pick';
    wrap.hidden = true;
    /* filled by unsavedState once the form is on the page (drawPick), in the
       same step that draws it — never left empty for a moment after a redraw */
    return wrap;
  }

  /* ---------- the garment picked: its header, its size, its brand's guide ---------- */

  /* a plain outline of the garment's kind, drawn inline: no image is fetched */
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const OUTLINES = {
    /* a hood above a long-sleeved body */
    hoodies: 'M18 12 Q24 2 30 12 L38 15 L45 34 L39 37 L35 27 L35 44 L13 44 L13 27 L9 37 L3 34 L10 15 Z M20 13 Q24 20 28 13',
    /* a crew neck, long sleeves */
    sweatshirts: 'M18 9 Q24 15 30 9 L38 12 L45 33 L39 36 L35 25 L35 44 L13 44 L13 25 L9 36 L3 33 L10 12 Z',
    /* a crew neck, short sleeves */
    tshirts: 'M18 9 Q24 15 30 9 L38 12 L45 22 L39 26 L35 21 L35 44 L13 44 L13 21 L9 26 L3 22 L10 12 Z'
  };
  function outline(kind) {
    const svg = doc.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 48 48');
    svg.setAttribute('class', 'ffr-product-outline');
    svg.setAttribute('focusable', 'false');
    svg.setAttribute('aria-hidden', 'true');
    svg.dataset.kind = OUTLINES[kind] ? kind : 'sweatshirts';
    const path = doc.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', OUTLINES[kind] || OUTLINES.sweatshirts);
    svg.append(path);
    return svg;
  }
  /* the product picked, as a shop shows one: its photo (or its kind's outline), its name, brand and code, and Change */
  function productHeader(p) {
    const head = el('div', 'ffr-product');
    head.id = 'ffr-product-head';
    const media = el('div', 'ffr-product-media');
    media.setAttribute('aria-hidden', 'true');
    const fallback = () => { media.replaceChildren(outline(p.category)); media.dataset.media = 'outline'; };
    if (p.imageUrl) {
      const img = el('img');
      img.alt = '';
      img.decoding = 'async';
      img.referrerPolicy = 'no-referrer';
      img.addEventListener('error', fallback);
      img.src = p.imageUrl;
      media.dataset.media = 'photo';
      media.append(img);
    } else fallback();
    const text = el('div', 'ffr-product-text');
    text.append(el('p', 'ffr-product-name', p.name || 'Product'));
    const meta = [p.brand, p.code ? `Style ${p.code}` : null].filter(Boolean).join(' · ');
    if (meta) text.append(el('p', 'ffr-product-meta', meta));
    const change = el('button', 'link-btn ffr-product-change', 'Change');
    change.type = 'button';
    change.id = 'ffr-change';
    change.setAttribute('aria-label', `Change the garment (${[p.brand, p.name].filter(Boolean).join(' ')})`);
    change.addEventListener('click', clearPick);
    head.append(media, text, change);
    return head;
  }
  /* Change: the product let go — its photo, size, guide and Fynd's check of it — and the search back */
  function clearPick() {
    pickAsk += 1;
    needsMeasures = false;
    pickHeld = null;
    pick = null;
    pickedHow = null;
    ['ffr-product', 'ffr-size', 'ffr-brand'].forEach((id) => { const n = doc.getElementById(id); if (n) n.value = ''; });
    const tf = doc.getElementById('ffr-type-field');
    if (tf) tf.hidden = false;
    const held = doc.getElementById('ffr-held');
    if (held) { held.hidden = true; held.replaceChildren(); delete held.dataset.status; }
    concealPicked();
    drawPick();
    const search = doc.getElementById('ffr-search');
    if (search) { search.value = ''; search.focus(); }
  }
  /* the unit a measurement column of a guide is in, from its own heading (body-guide.js: "(in)" or "(cm)") */
  const guideUnit = (g, j) => (g.kinds && g.kinds[j] === 'measurement' ? ((/\((in|cm)\)$/.exec(g.columns[j]) || [])[1] || null) : null);
  const guideUnits = (g) => [...new Set(g.columns.map((_, j) => guideUnit(g, j)).filter(Boolean))];
  /* the unit the guide is shown in: the one chosen, else the first it publishes */
  const guideShownUnit = (p) => {
    const units = guideUnits(p.guide);
    return units.includes(p.guideUnit) ? p.guideUnit : units[0] || null;
  };
  /* the size chosen for the pick, in the form the fit profile keeps (or null): pressed by the
     shopper, else the size of the garment being edited, else one read from the search that the
     product is sold in (said in the held line, to check against its label) */
  function chosenForm(p) {
    if (p.chosen) return keepable(p.chosen);
    const kept = visit && visit.garment && visit.garment.anchor && visit.garment.anchor.product && sameUrl(visit.garment.anchor.product.url, p.url) ? visit.garment.anchor.size : null;
    if (editing && kept) return kept;
    const typed = doc.getElementById('ffr-size') ? doc.getElementById('ffr-size').value : '';
    /* no size list for it (none, or still loading): the size chosen in its own select */
    if (!Array.isArray(p.sizes)) return typed ? keepable(typed) : null;
    return typed && p.sizes.some((s) => keepable(s) === typed) ? typed : null;
  }
  function drawPick() {
    const wrap = doc.getElementById('ffr-pick');
    if (!wrap) return;
    drawAnchors();
    const hint = doc.getElementById('ffr-search-hint');
    if (hint) hint.hidden = Boolean(pick);
    /* the search folds away behind the product's header while one is picked; Change brings it back */
    const find = wrap.closest('.ffr-find');
    if (find) { if (pick) find.dataset.picked = ''; else delete find.dataset.picked; }
    /* the size's own select stands in only when there are no size buttons to press */
    const sizeField = doc.getElementById('ffr-size') && doc.getElementById('ffr-size').closest('.ffr-field');
    if (sizeField) sizeField.hidden = Boolean(pick && pick.status === 'ready');
    if (global.FindFitManual && global.FindFitManual.progress) global.FindFitManual.progress();
    syncUse();
    if (!pick) { wrap.hidden = true; wrap.replaceChildren(); return; }
    wrap.hidden = false;
    wrap.dataset.status = pick.status;
    const nodes = [productHeader(pick)];
    const step = el('section', 'ffr-step ffr-step-size');
    step.setAttribute('aria-labelledby', 'ffr-size-title');
    const title = el('h3', 'ffr-step-title', '1. Which size do you wear in this?');
    title.id = 'ffr-size-title';
    step.append(title);
    if (pick.status === 'loading') step.append(el('p', 'ffr-hint', 'Finding its sizes…'));
    else if (pick.status === 'none') step.append(el('p', 'ffr-hint', 'Fynd doesn’t list this garment’s sizes. Choose the size on its label below.'));
    else {
      const list = el('div', 'ffr-sizes');
      list.setAttribute('role', 'group');
      list.setAttribute('aria-labelledby', 'ffr-size-title');
      const chosen = chosenForm(pick);
      let unkeepable = false;
      [...new Set(pick.sizes)].forEach((label) => {
        const form = keepable(label);
        const b = el('button', 'ffr-size-pill', label);
        b.type = 'button';
        b.dataset.size = label;
        if (!form) {
          b.disabled = true;
          b.title = 'Fynd can’t compare this size yet';
          unkeepable = true;
        } else {
          b.setAttribute('aria-pressed', String(pick.chosen ? pick.chosen === label : chosen === form));
          b.addEventListener('click', () => chooseSize(form, b));
        }
        list.append(b);
      });
      /* the arrow keys, Home and End move between the sizes that can be picked */
      list.addEventListener('keydown', (e) => {
        const pills = [...list.querySelectorAll('.ffr-size-pill:not([disabled])')];
        const at = pills.indexOf(doc.activeElement);
        if (at < 0) return;
        const to = { ArrowRight: at + 1, ArrowDown: at + 1, ArrowLeft: at - 1, ArrowUp: at - 1, Home: 0, End: pills.length - 1 }[e.key];
        if (to === undefined) return;
        e.preventDefault();
        pills[(to + pills.length) % pills.length].focus();
      });
      step.append(list);
      if (unkeepable) step.append(el('p', 'ffr-hint', 'Sizes struck through can’t be compared yet.'));
      const err = el('p', 'form-error ffr-error');
      err.id = 'ffr-sizes-error';
      err.setAttribute('role', 'alert');
      step.append(err);
    }
    if (pick.guide) step.append(bodyGuideBox(pick));
    nodes.push(step);
    wrap.replaceChildren(...nodes);
  }
  /* A record's whole published body-size guide (api/_sizing/body-guide.js toChart, as the server
     sent it), shown under the sizes: its title, units, headings and values as stored, each value as
     text — measurements down the side, sizes across. It measures the body each size fits, not the
     garment: shown to help choose the size on the label only. Nothing here is copied into a field,
     compared, converted, or makes the garment usable. A guide in both units shows one unit's own
     rows at a time (in | cm): a filter of what it publishes, never a conversion. The size chosen is
     marked down its whole column, and a column's heading chooses that size as its button does. */
  function bodyGuideBox(p) {
    const g = p.guide;
    const box = el('section', 'ffr-guide');
    box.id = 'ffr-guide';
    box.dataset.measures = 'body';
    box.setAttribute('aria-labelledby', 'ffr-guide-title');
    const body = el('div', 'ffr-guide-body');
    const title = el('h4', 'ffr-guide-title', g.title);
    title.id = 'ffr-guide-title';
    body.append(title, el('p', 'ffr-guide-kind', 'Body measurements — the body each size fits, not the garment’s own measurements.'));
    const units = guideUnits(g);
    const table = el('table', 'ffr-guide-table');
    const draw = () => {
      const shown = guideShownUnit(p);
      table.querySelectorAll('tbody tr').forEach((tr) => {
        const unit = tr.dataset.unit;
        tr.hidden = Boolean(unit && units.length > 1 && unit !== shown);
      });
      box.querySelectorAll('.ffr-guide-unit-btn').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.unit === shown)));
      box.dataset.unit = shown || '';
      markColumn(box, p, false);
    };
    if (units.length > 1) {
      const seg = el('div', 'ffr-guide-units');
      seg.setAttribute('role', 'group');
      seg.setAttribute('aria-label', 'Show the guide’s own values in');
      units.forEach((u) => {
        const b = el('button', 'ffr-guide-unit-btn', u);
        b.type = 'button';
        b.dataset.unit = u;
        b.addEventListener('click', () => { p.guideUnit = u; draw(); });
        seg.append(b);
      });
      body.append(seg);
    } else {
      const words = { in: 'Inches', cm: 'Centimetres' };
      body.append(el('p', 'ffr-guide-unit', units.length ? `${words[units[0]]}, as ${p.brand || 'the brand'} publishes them` : 'Units as each heading says'));
    }
    const scroll = el('div', 'ffr-guide-scroll');
    scroll.tabIndex = 0;
    scroll.setAttribute('role', 'region');
    scroll.setAttribute('aria-labelledby', 'ffr-guide-title');
    table.append(el('caption', 'sr-only', `${g.title}: body measurements by size`));
    const head = el('thead');
    const hr = el('tr');
    const corner = el('th', 'ffr-guide-corner', 'Size');
    corner.scope = 'col';
    hr.append(corner);
    g.rows.forEach((r) => {
      const th = el('th');
      th.scope = 'col';
      th.dataset.size = r.size;
      /* a size this product is sold in, and the fit profile keeps: its heading chooses it, as its button does */
      const form = keepable(r.size);
      const sold = form && Array.isArray(p.sizes) ? p.sizes.find((s) => keepable(s) === form) : null;
      if (sold) {
        const b = el('button', 'ffr-guide-size', r.size);
        b.type = 'button';
        b.dataset.size = sold;
        b.setAttribute('aria-label', `Choose size ${r.size}`);
        b.addEventListener('click', () => {
          const pill = doc.querySelector(`#ffr-pick .ffr-size-pill[data-size="${global.CSS && global.CSS.escape ? global.CSS.escape(sold) : sold}"]:not([disabled])`);
          if (pill) chooseSize(form, pill);
        });
        th.append(b);
      } else th.textContent = r.size;
      hr.append(th);
    });
    head.append(hr);
    const tbody = el('tbody');
    g.columns.forEach((heading, j) => {
      const tr = el('tr');
      const unit = guideUnit(g, j);
      if (unit) tr.dataset.unit = unit;
      tr.dataset.kind = (g.kinds && g.kinds[j]) || 'measurement';
      const th = el('th', null, heading);
      th.scope = 'row';
      tr.append(th, ...g.rows.map((r) => { const td = el('td', null, r.values[j] || '—'); td.dataset.size = r.size; return td; }));
      tbody.append(tr);
    });
    table.append(head, tbody);
    scroll.append(table);
    body.append(scroll);
    const src = el('p', 'ffr-guide-source');
    const url = g.source && g.source.url;
    if (url && global.SizeChart && global.SizeChart.safeLink) src.append(el('span', null, 'Source: '), global.SizeChart.safeLink(url, `${p.brand || 'The brand'}’s size guide`));
    if (g.retrievedAt) src.append(el('span', null, `${url ? ' · ' : ''}copied ${g.retrievedAt}`));
    if (src.childNodes.length) body.append(src);
    box.append(body);
    draw();
    return box;
  }
  /* the guide's column for the size chosen marked, header to foot; `scroll` brings it into view
     inside the guide's own scroll box (never the page), at once where motion is reduced */
  function markColumn(box, p, scroll) {
    if (!box) return;
    const form = chosenForm(p);
    let head = null;
    box.querySelectorAll('[data-size]').forEach((n) => {
      if (n.tagName === 'BUTTON') { n.setAttribute('aria-pressed', String(Boolean(form) && keepable(n.dataset.size) === form)); return; }
      const on = Boolean(form) && keepable(n.dataset.size) === form;
      n.classList.toggle('is-chosen', on);
      if (on && n.tagName === 'TH') head = n;
    });
    box.dataset.chosen = head ? head.dataset.size : '';
    const pane = box.querySelector('.ffr-guide-scroll');
    if (!scroll || !head || !pane) return;
    const corner = pane.querySelector('.ffr-guide-corner');
    const stuck = corner ? corner.getBoundingClientRect().width : 0;
    const view = pane.clientWidth - stuck;
    const at = head.getBoundingClientRect().left - pane.getBoundingClientRect().left + pane.scrollLeft;
    const left = Math.max(0, Math.round(at - stuck - (view - head.getBoundingClientRect().width) / 2));
    const still = global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (pane.scrollTo) pane.scrollTo({ left, behavior: still ? 'auto' : 'smooth' }); else pane.scrollLeft = left;
  }
  /* a size chosen, by its button or its column in the guide: the size and its column marked —
     nothing is kept until Use this garment is pressed */
  function chooseSize(form, button) {
    const size = doc.getElementById('ffr-size');
    if (!size) return;
    size.value = form;
    const wrap = doc.getElementById('ffr-pick');
    if (wrap) wrap.querySelectorAll('.ffr-size-pill').forEach((b) => { if (!b.disabled) b.setAttribute('aria-pressed', String(b === button)); });
    if (pick && button) pick.chosen = button.dataset.size;
    const err = doc.getElementById('ffr-sizes-error');
    if (err) { err.textContent = ''; err.classList.remove('show'); }
    if (pick) markColumn(doc.getElementById('ffr-guide'), pick, true);
    if (global.FyndMetrics) global.FyndMetrics.manualInput('ffr-size');
  }
  /* Use only where there's something to use: a product picked, or the hand-entry fields open;
     the hand-entry link only while neither is */
  function syncUse() {
    const area = doc.getElementById('ffr-manual-area');
    const actions = doc.getElementById('ffr-actions');
    const linkBtn = doc.getElementById('ffr-manual-link');
    const open = Boolean(area && !area.hidden);
    if (actions) actions.hidden = !open && !pick;
    if (linkBtn) { linkBtn.hidden = open || Boolean(pick); linkBtn.setAttribute('aria-expanded', String(open)); }
    if (!pick && !open) useSay('');
  }
  /* what Use has to say beside it (empty: nothing) */
  function useSay(text) {
    const n = doc.getElementById('ffr-use-note');
    if (!n) return;
    if (n.textContent !== text) n.textContent = text;
    n.hidden = !text;
  }
  /* whether the hand-entry fields were opened for the product picked (by Use, or its missing sizes),
     rather than by the shopper's own choice: those fold away again when the product goes */
  let pickOpened = false;
  /* the hand-entry fields shown; `measure` opens the measurements too */
  function revealManual(measure) {
    const area = doc.getElementById('ffr-manual-area');
    if (area) area.hidden = false;
    if (measure) { const m = doc.getElementById('ffr-manual'); if (m && !m.open) m.open = true; }
    syncUse();
  }
  /* the product let go: fields it opened folded away again, unless the shopper typed a measurement */
  function concealPicked() {
    if (!pickOpened) return;
    pickOpened = false;
    const typed = Schema.GARMENT_MEASURE_KEYS.some((k) => { const n = doc.getElementById(`ffr-m-${k}`); return n && n.value.trim(); });
    if (typed) return;
    const area = doc.getElementById('ffr-manual-area');
    if (area) area.hidden = true;
    const m = doc.getElementById('ffr-manual');
    if (m) m.open = false;
    useSay('');
    syncUse();
  }
  /* Use this garment: the card's one action.
     - Nothing picked (the hand-entry fields, a link or listing Fynd doesn't hold): kept by apply,
       with every check it has always run; Next then opens the item step.
     - A product picked: only once Fynd's check of that exact product has answered, and with the
       size on its label chosen. Where the check says it holds checked garment measurements
       (heldSay 'checked'), the product and size are kept by apply, as before: a garment the
       comparison can use. Anything else is kept by its label alone (keepLabel): the exact product,
       its record and the size — never a measurement, and never through apply's measured-garment
       checks. Either way the item step opens at once (commit). What a label can support is the
       server's to say in step 2 (POST ?estimate=1): nothing here makes it a reference garment, and
       the brand's body-size guide never fills, or stands in for, a garment measurement. */
  let opening = false;
  function useGarment() {
    if (!pick) { apply(); return; }
    const held = heldFor(pick.url);
    if (!held) {
      useSay('Fynd is still checking this product. Try again in a moment.');
      return;
    }
    useSay('');
    /* the shopper opened the hand-entry fields and typed the garment's own measurements: kept as a
       measured garment, with the product, by the same rules as ever — the chest and at least two
       more, then apply's own checks (unit, validator). Never mixed with the label */
    const area = doc.getElementById('ffr-manual-area');
    const typed = Schema.GARMENT_MEASURE_KEYS.filter((k) => { const n = doc.getElementById(`ffr-m-${k}`); return n && n.value.trim(); });
    if (area && !area.hidden && typed.length) {
      if (!typed.includes('chestWidth') || typed.length < MIN_OWN) {
        const first = !typed.includes('chestWidth') ? 'chestWidth' : ['bodyLength', 'sleeveLength', 'shoulderWidth'].find((k) => !typed.includes(k));
        showErrors([{ id: `ffr-m-${first}`, message: 'Enter the chest and at least two more measurements from your garment.' }]);
        return;
      }
      if (held.status !== 'checked') needsMeasures = true;
      apply();
      return;
    }
    /* the check never answered: nothing is known of this product — nothing kept, and asked again */
    if (held.status === 'unknown') {
      useSay('Fynd couldn’t check this product just now. Try again in a moment.');
      askPick(pick.url, recordIdOf(pick.recordId));
      return;
    }
    /* not one of Fynd's records after all: only the garment's own measurements can stand for it */
    if (held.status !== 'checked' && !held.record) {
      useSay('Fynd holds no sizing record for this product. Enter its measurements by hand instead.');
      pickOpened = true;
      revealManual(true);
      return;
    }
    opening = true;
    try {
      if (held.status === 'checked') apply();
      else keepLabel(held);
    } finally { opening = false; }
  }
  /* A product picked, kept by the size on its label only: { type, garment } in the fit profile's
     own shape, its anchor the brand, the size and the product's link — no measurements, whatever
     the hand-entry fields hold. Held to the profile's own validator (checked), then kept as any
     garment found and its size picked is (keepSaid). */
  function keepLabel(held) {
    const size = pick ? chosenForm(pick) : null;
    /* its sizes still on their way: nothing to choose from yet, and no hand-entry field opened for it */
    if (!size && pick.status === 'loading') { useSay('Fynd is still finding this product’s sizes. Try again in a moment.'); return; }
    if (!size) { showErrors([{ id: 'ffr-size', message: 'Choose the size on its label.' }]); return; }
    const typeNow = (doc.getElementById('ffr-type') || {}).value || '';
    const type = pick.category || (KINDS.includes(typeNow) ? typeNow : null);
    if (!type) { showErrors([{ id: 'ffr-type', message: 'Choose whether it’s a hoodie or a sweatshirt.' }]); return; }
    const lineNow = (doc.getElementById('ffr-line') || {}).value || '';
    const line = pick.line || (['men', 'women', 'unisex'].includes(lineNow) ? lineNow : null);
    const said = { type, garment: { favorite: 'perfect', line, anchor: { brand: pick.brand || null, size, product: { url: pick.url } } } };
    if (!checked(said)) { showErrors([{ id: 'ffr-size', message: 'This garment can’t be kept as it is. Choose it again.' }]); return; }
    keepSaid(said, false, held);
  }
  /* anything that opens one of its folds shows the hand-entry fields */
  doc.addEventListener('toggle', (e) => {
    if (e.target && (e.target.id === 'ffr-manual' || e.target.id === 'ffr-details') && e.target.open) revealManual(false);
  }, true);

  /* ---------- Find your garment ---------- */

  let pickAsk = 0;
  let pickDone = Promise.resolve();
  function finder() {
    const wrap = el('div', 'ffr-find');
    /* the card's own heading says what this is: the label is for screen readers */
    const label = el('label', 'profile-label sr-only', 'Search a garment you own');
    label.htmlFor = 'ffr-search';
    const smart = el('div', 'ff-smart');
    const search = input('ffr-search', 'text', '', {
      placeholder: 'Search a brand & item you own, e.g. Uniqlo Hoodie', maxlength: '2000', autocomplete: 'off', spellcheck: 'false',
      role: 'combobox', 'aria-autocomplete': 'list', 'aria-expanded': 'false', 'aria-controls': 'ffr-suggest', 'aria-describedby': 'ffr-search-hint'
    });
    const box = el('div', 'ff-suggest');
    box.id = 'ffr-suggest-box';
    box.hidden = true;
    const list = el('ul', 'ff-suggest-list');
    list.id = 'ffr-suggest';
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-label', 'Matching products');
    const status = el('p', 'ff-suggest-status');
    status.id = 'ffr-suggest-status';
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    box.append(list, status);
    smart.append(search, box);
    /* the live search across shops: the item's own search, used for this garment */
    const row = el('div', 'ffr-find-row');
    const go = el('button', 'btn btn-secondary ffr-live-go', 'Search shops');
    go.type = 'button';
    go.id = 'ffr-live-go';
    row.append(smart, go);
    const hint = el('p', 'ffr-hint', 'Pick it from Fynd’s list as you type, or press Search shops.');
    hint.id = 'ffr-search-hint';
    const held = el('div', 'ffr-held');
    held.id = 'ffr-held';
    held.setAttribute('role', 'status');
    held.setAttribute('aria-live', 'polite');
    held.hidden = true;
    const liveBox = el('div', 'ffs ffr-live');
    liveBox.id = 'ffr-live';
    const liveStatus = el('p', 'ffs-status');
    liveStatus.id = 'ffr-live-status';
    liveStatus.setAttribute('role', 'status');
    liveStatus.setAttribute('aria-live', 'polite');
    const liveList = el('ul', 'ffs-results');
    liveList.id = 'ffr-live-results';
    liveList.setAttribute('aria-label', 'Products found across shops');
    const liveMore = el('button', 'btn btn-secondary ffs-more', 'Load more');
    liveMore.type = 'button';
    liveMore.id = 'ffr-live-more';
    liveMore.hidden = true;
    const liveNote = el('p', 'ffr-hint ffs-note');
    liveNote.id = 'ffr-live-note';
    liveBox.append(liveStatus, liveList, liveMore, liveNote);
    wrap.append(label, row, hint, held, liveBox);
    if (!global.FyndSuggest) { wrap.hidden = true; return wrap; }
    /* made on first use: the search module loads after this one */
    let live = null;
    let liveSize = null;
    const liveSearch = () => {
      const Live = global.FyndLiveSearch;
      if (!Live) return;
      if (!live) {
        live = Live.create({
          input: search, go: null, list: liveList, status: liveStatus, more: liveMore, note: liveNote, box: liveBox,
          enterSearches: false,
          pickLabel: 'This is mine',
          fallback: 'Enter its measurements below',
          coverageTail: 'A listing is only the product: Fynd uses measurements for your garment only when it holds verified ones for that exact product, or you enter your own.',
          onPick: (picked) => {
            if (picked.from === 'catalogue') {
              const p = picked.product;
              pickedHow = 'search';
              usePicked({ brand: { id: p.brandId || null, name: p.brandName }, product: p }, liveSize, search, held, null, true);
            } else useListing(picked.product, liveSize, search, held);
          }
        });
      }
      suggest.close();
      /* a size typed with the words is read apart, as Fynd's list reads it */
      const parsed = global.FyndSuggest.parseQuery(search.value);
      liveSize = parsed.size;
      live.submit(parsed.words);
    };
    go.addEventListener('click', liveSearch);
    const suggest = global.FyndSuggest.attach({
      /* every product Fynd holds a record of, as well as its list and the checked records: each
         says what Fynd holds of the garment's own measurements (catalog-suggest.js `owned`) */
      input: search, box, list, status, idPrefix: 'ffr-suggest', anchors: true, casual: true, owned: true,
      onPick: (f, size) => usePicked(f, size, search, held),
      say: {
        unavailable: 'Fynd’s list isn’t available right now. Press Search shops, or enter its measurements below.',
        empty: (words) => `Nothing on Fynd’s list matches “${words}”. Press Search shops (or Enter) to look across retailers, or enter its measurements below.`,
        ready: (n) => `${n} on Fynd’s list. Not listed? Press Search shops, or enter its measurements below.`
      }
    });
    search.addEventListener('input', () => {
      pickAsk += 1;
      needsMeasures = false;
      held.hidden = true;
      /* a new search: what Fynd's check said of the last product no longer stands */
      pickHeld = null;
      /* a new search: the last garment's sizes no longer stand, nor the fields it opened */
      pick = null;
      concealPicked();
      drawPick();
      /* a new search: what the last product said about its kind no longer stands */
      const tf = doc.getElementById('ffr-type-field');
      if (tf) tf.hidden = false;
      pickedHow = null;
      if (/^https?:\/\//i.test(search.value.trim())) { suggest.soon(''); return; }
      suggest.soon(search.value);
    });
    search.addEventListener('keydown', (e) => {
      /* a link: Fynd looks the product up itself */
      if (e.key === 'Enter' && /^https?:\/\//i.test(search.value.trim())) { e.preventDefault(); useLink(search.value.trim(), search, held); return; }
      if (suggest.key(e)) return;
      /* Enter with nothing on Fynd's list offered: search the shops */
      if (e.key === 'Enter' && search.value.trim().length >= 2) { e.preventDefault(); liveSearch(); }
    });
    search.addEventListener('paste', () => global.setTimeout(() => { if (/^https?:\/\/\S+\.\S+/i.test(search.value.trim())) useLink(search.value.trim(), search, held); }, 0));
    return wrap;
  }

  /* what the server holds for a product, said from its answer alone */
  function heldSay(check) {
    const v = (check && check.validation) || {};
    if (global.FyndSuggest.heldChecked(check)) return ['checked', 'Fynd holds checked garment measurements for this product. When it compares, it can use them for yours.'];
    if (v.code === 'unverified-data' || v.code === 'crowdsourced-data') return ['unchecked', 'Fynd has this product’s size chart, but it hasn’t been reviewed yet.'];
    if (v.code === 'body-chart-only') return ['body-only', 'Fynd holds this product’s body-size chart, not the garment’s own measurements.'];
    if (v.code === 'category-not-covered') return ['not-covered', 'Fynd doesn’t compare this kind of garment yet.'];
    return ['none', 'Fynd holds no measurements for this product.'];
  }
  const UNKNOWN_SAID = 'What Fynd holds for this product couldn’t be checked just now.';
  /* a link pasted: the server says which product it is (POST ?check=1 —
     nothing is fetched to answer), and that is used as a pick */
  async function useLink(url, search, held) {
    const mine = ++pickAsk;
    pickHeld = null;
    held.dataset.status = 'checking';
    held.replaceChildren(el('p', null, 'Looking up that link…'));
    held.hidden = false;
    const sizing = global.Account && global.Account.sizing;
    const got = sizing && sizing.check ? await sizing.check({ url }, null) : null;
    if (mine !== pickAsk) return;
    const t = got && got.ok && got.data && got.data.check && got.data.check.target;
    if (!t || t.status === 'invalid-url' || t.status === 'blocked-address') {
      held.dataset.status = 'none';
      held.replaceChildren(el('p', null, 'That doesn’t look like a product page’s address.'));
      return;
    }
    if (t.status === 'record') {
      pickedHow = 'link';
      await usePicked({ brand: { id: null, name: t.brand }, product: { name: t.name, url: t.url, category: t.category, line: t.line, code: null } }, null, search, held, got);
      return;
    }
    /* not a product Fynd knows: kept as the product, and its measurements are the way on */
    pick = null;
    drawPick();
    const set = (id, value) => { const n = doc.getElementById(id); if (n) n.value = value; };
    set('ffr-product', t.url || url);
    if (t.brand) set('ffr-brand', t.brand);
    pickedHow = 'link';
    const noneSaid = `Fynd holds no measurements for this product${t.brand ? ` from ${t.brand}` : ''}. Choose the size on its label and, if you can, enter its measurements below.`;
    /* the server's answer, kept with this exact link: no checked measurements of it */
    pickHeld = { url: t.url || url, status: 'none', text: noneSaid };
    held.dataset.status = 'none';
    held.replaceChildren(el('p', null, noneSaid));
    const manualBox = doc.getElementById('ffr-manual');
    if (manualBox) manualBox.open = true;
  }

  /* a match picked: the fields filled from what the server listed, then the server asked what it holds */
  async function usePicked(f, size, search, held, already, fromLive) {
    if (!already) pickedHow = 'search';
    pickHeld = null;
    needsMeasures = false;
    const set = (id, value) => { const n = doc.getElementById(id); if (n && value !== null && value !== undefined) n.value = value; };
    if (KINDS.includes(f.product.category)) {
      set('ffr-type', f.product.category);
      /* the product says what kind it is: not asked */
      const tf = doc.getElementById('ffr-type-field');
      if (tf) tf.hidden = true;
    }
    const details = doc.getElementById('ffr-details');
    if (details) details.open = false;
    set('ffr-brand', f.brand.name);
    set('ffr-product', f.product.url);
    if (['men', 'women', 'unisex'].includes(f.product.line)) set('ffr-line', f.product.line);
    const lines = [];
    /* a new product: the size chosen for the last one never carries over to it */
    set('ffr-size', '');
    if (size && size.kind === 'letter' && Schema.LETTER_SIZES.includes(size.letter)) {
      set('ffr-size', size.letter);
      lines.push(el('p', 'ffr-held-size', `Size ${size.letter} is from your search — check it’s the size on its label.`));
    } else if (size) {
      lines.push(el('p', 'ffr-held-size', size.kind === 'waist-inseam'
        ? `${size.label} is a waist and inseam; here, choose the size on the label of a top.`
        : `Size ${size.label} isn’t one this form takes — choose the size on its label.`));
    }
    search.value = `${f.brand.name} · ${f.product.name}`;
    held.dataset.status = 'checking';
    held.replaceChildren(el('p', null, 'Checking what Fynd holds for this product…'), ...lines);
    held.hidden = false;
    const mine = ++pickAsk;
    /* a new product: fields the last one opened fold away again */
    concealPicked();
    /* its sizes, from Fynd's data, looked up beside the check. A body-size guide is shown only for
       a product Fynd holds no garment measurements of (readiness 'none'): never beside a garment chart */
    pickDone = startPick(f.readiness === 'none' ? f.product : Object.assign({}, f.product, { guide: null }), f.brand.name, f.brand.id);
    /* a record holding only the brand's body-size guide, no checked garment measurements: the
       guide is shown to choose the size on its label, and the garment's own measurements are the
       only way on — asked for before the garment is kept, and opened by Use this garment. Fynd's
       check, below, still decides what it holds; nothing here makes the garment usable */
    const bodyOnly = Boolean(pick && pick.guide) && f.readiness !== 'verified';
    if (bodyOnly) needsMeasures = true;
    const sizing = global.Account && global.Account.sizing;
    /* a record picked names itself: the server uses it only for exactly that record's own link */
    const target = f.brand.id && f.product.code ? { brand: f.brand.id, code: f.product.code }
      : Object.assign({ url: f.product.url }, typeof f.product.recordId === 'string' ? { recordId: f.product.recordId } : {});
    const got = already || (sizing && sizing.check ? await sizing.check(target, null) : null);
    if (mine !== pickAsk) return;
    const check = got && got.ok && got.data && got.data.check;
    const [status, text] = check && typeof check === 'object' ? heldSay(check) : ['unknown', UNKNOWN_SAID];
    /* the answer, kept with this product at once: whatever its size list or its card does next */
    pickHeld = { url: f.product.url, status, text, record: isRecord(check) };
    held.dataset.status = status;
    held.replaceChildren(el('p', null, text), ...lines);
    /* only checked garment measurements of this exact product can stand in for the shopper's own:
       anything else is kept by its label alone by Use this garment (useGarment) — never as a
       measured garment — and the hand-entry fields stay folded away */
    needsMeasures = status !== 'checked';
  }

  /* the kind of garment, only from a listing's own name */
  function kindFromName(name) {
    const n = String(name || '').toLowerCase();
    if (/\bhood(ie|y|ed)\b/.test(n)) return 'hoodies';
    if (/\bsweat ?shirt\b|\bcrew ?neck\b/.test(n)) return 'sweatshirts';
    if (/\bt-?shirt\b|\btee\b/.test(n)) return 'tshirts';
    return null;
  }

  /* A listing picked from the live search: who sells it and what it's
     called — nothing about its measurements. Fynd asks its own records
     about that exact product (POST ?check=1, by its link; nothing is
     fetched). A record of it is used as any found product is. Anything
     else keeps the listing as the product and needs the shopper's own
     measurements: no brand chart, no other model's numbers. */
  async function useListing(p, size, search, held) {
    const mine = ++pickAsk;
    pickHeld = null;
    pickedHow = 'search';
    needsMeasures = false;
    held.dataset.status = 'checking';
    held.replaceChildren(el('p', null, 'Checking what Fynd holds for this exact product…'));
    held.hidden = false;
    const sizing = global.Account && global.Account.sizing;
    const got = sizing && sizing.check ? await sizing.check({ url: p.productUrl }, null) : null;
    if (mine !== pickAsk) return;
    const t = got && got.ok && got.data && got.data.check && got.data.check.target;
    if (t && t.status === 'record') {
      await usePicked({ brand: { id: null, name: t.brand }, product: { name: t.name, url: t.url, category: t.category, line: t.line, code: null } }, size, search, held, got, true);
      return;
    }
    pick = null;
    drawPick();
    const set = (id, value) => { const n = doc.getElementById(id); if (n && value !== null && value !== undefined) n.value = value; };
    set('ffr-product', p.productUrl);
    /* the brand only when the listing names one: a shop is not a brand */
    set('ffr-brand', p.brand || '');
    const kind = kindFromName(p.name);
    if (kind && FIND_FIT_KINDS.includes(kind)) set('ffr-type', kind);
    if (size && size.kind === 'letter' && Schema.LETTER_SIZES.includes(size.letter)) set('ffr-size', size.letter);
    search.value = [p.brand, p.name].filter(Boolean).join(' · ');
    needsMeasures = true;
    pickHeld = { url: p.productUrl, status: 'listing', text: 'Fynd doesn’t have verified measurements for this exact garment yet.' };
    held.dataset.status = 'listing';
    const brandWords = p.brand ? `a general ${p.brand} size chart` : 'a general size chart';
    held.replaceChildren(
      el('p', null, `Fynd doesn’t have verified measurements for this exact garment yet, so the listing can’t stand in for yours — and Fynd won’t use ${brandWords} or another model’s measurements instead.`),
      el('p', null, 'To use it as your garment, measure it laid flat below: the chest and at least two more. (The Fynd extension reads size charts for the item you’re buying, not for a garment you already own.)')
    );
    revealManual(true);
    const first = doc.querySelector('#ffr-manual input[data-measure]');
    if (first) first.focus();
  }

  /* what the form says, in the profile's own shape */
  function read() {
    const v = (id) => { const n = doc.getElementById(id); return n ? n.value.trim() : ''; };
    const type = v('ffr-type');
    const productText = v('ffr-product');
    const product = productText ? (/^https?:\/\//i.test(productText) ? { url: productText } : { name: productText }) : null;
    const measurements = {};
    let anyMeasure = false;
    Schema.GARMENT_MEASURE_KEYS.forEach((k) => { const t = v(`ffr-m-${k}`); measurements[k] = t || null; if (t) anyMeasure = true; });
    const anchor = { brand: v('ffr-brand') || null, size: v('ffr-size') || null };
    if (product) anchor.product = product;
    if (anyMeasure) anchor.measurements = Object.assign({ unit: v('ffr-unit') }, measurements);
    if (anyMeasure && v('ffr-construction')) anchor.construction = v('ffr-construction');
    return { type, garment: { favorite: v('ffr-favorite') || 'perfect', line: v('ffr-line') || null, anchor } };
  }

  const FIELD_IDS = { brand: 'ffr-brand', size: 'ffr-size', 'product.name': 'ffr-product', 'product.url': 'ffr-product', 'measurements.unit': 'ffr-unit', construction: 'ffr-construction' };
  Schema.GARMENT_MEASURE_KEYS.forEach((k) => { FIELD_IDS[`measurements.${k}`] = `ffr-m-${k}`; });
  function showErrors(list) {
    root.querySelectorAll('.ffr-error').forEach((n) => { n.textContent = ''; n.classList.remove('show'); });
    root.querySelectorAll('[aria-invalid]').forEach((n) => n.removeAttribute('aria-invalid'));
    let first = null;
    list.forEach(({ id, message }) => {
      /* the size asked for while its buttons stand in for the select: said under the buttons, the first focused */
      const sizeField = id === 'ffr-size' && doc.getElementById('ffr-size') && doc.getElementById('ffr-size').closest('.ffr-field');
      const pill = sizeField && sizeField.hidden ? doc.querySelector('#ffr-pick .ffr-size-pill:not([disabled])') : null;
      const pillsErr = pill && doc.getElementById('ffr-sizes-error');
      if (pillsErr) {
        if (!pillsErr.textContent) { pillsErr.textContent = message; pillsErr.classList.add('show'); }
        if (!first) first = pill;
        return;
      }
      const target = doc.getElementById(id) || doc.getElementById('ffr-brand');
      if (target.closest('#ffr-manual-area')) revealManual(false);
      const err = doc.getElementById(`${target.id}-error`);
      if (err && !err.textContent) { err.textContent = message; err.classList.add('show'); }
      target.setAttribute('aria-invalid', 'true');
      if (!first) first = target;
    });
    if (first) {
      const details = first.closest('details');
      if (details) details.open = true;
      first.focus();
    }
  }

  function apply(quietly) {
    /* a click handler is handed its event: only a literal true is quiet */
    const quiet = quietly === true;
    const said = read();
    const missing = [];
    const a2 = said.garment.anchor;
    if (needsMeasures && !a2.measurements) {
      const manualBox = doc.getElementById('ffr-manual');
      if (manualBox) manualBox.open = true;
      missing.push({ id: 'ffr-m-chestWidth', message: 'Fynd has no verified measurements for this exact garment. Enter its measurements, laid flat, to use it as yours.' });
    }
    /* measurements of its own need nothing else; a product needs the size on its
       label; with neither, the brand and size are all Fynd has to go on */
    if (!a2.measurements) {
      if (!a2.size) missing.push({ id: 'ffr-size', message: 'Choose the size on its label.' });
      if (!a2.brand && !a2.product) {
        missing.push({ id: 'ffr-brand', message: 'Enter the brand on its label, find the product above, or enter its measurements.' });
        /* the brand is folded with the optional details: shown where its problem is said */
        const d = doc.getElementById('ffr-details');
        if (d) d.open = true;
      }
    }
    if (!said.type) missing.unshift({ id: 'ffr-type', message: 'Choose whether it’s a hoodie or a sweatshirt.' });
    if (missing.length) { showErrors(missing); return; }
    /* measurements need the unit they were taken in: chosen at the top, never assumed */
    if (a2.measurements && !a2.measurements.unit) {
      const err = doc.getElementById('ff-unit-error');
      if (err) { err.textContent = 'Choose cm or in for the measurements you typed.'; err.classList.add('show'); }
      const radio = doc.querySelector('input[name="ff-unit"]');
      if (radio) radio.focus();
      return;
    }
    const { errors } = Schema.normaliseGuide({ garments: { [said.type]: said.garment } });
    if (errors.length) {
      showErrors(errors.map((e) => ({ id: FIELD_IDS[e.field.replace(/^garments\.[a-z]+\.(anchor\.)?/, '')] || 'ffr-brand', message: e.message })));
      return;
    }
    keepSaid(said, quiet);
  }
  /* a garment that passed its checks, kept: with the product picked (and what Fynd's check said of
     it) beside it, and into the closet on this device when it was found and its size picked */
  function keepSaid(said, quiet, heldNow0) {
    visitHow = pickedHow || 'manual';
    needsMeasures = false;
    const kept = said.garment.anchor.product;
    /* the product picked, kept with it: what Fynd's check said of it stands on its own, whether or
       not the separate lookup of its size list has finished (a pick still 'loading' its sizes) */
    const same = pick && kept && kept.url && sameUrl(kept.url, pick.url) ? pick : null;
    const picked = same && same.status !== 'loading' ? same : null;
    /* what Fynd said it holds for it: the answer kept with this exact product (pickHeld), else as its card shows it */
    const heldBox = doc.getElementById('ffr-held');
    const heldNow = heldNow0 || heldFor(kept && kept.url) || (same && heldBox && !heldBox.hidden && heldBox.dataset.status && heldBox.dataset.status !== 'checking'
      ? { status: heldBox.dataset.status, text: (heldBox.firstChild && heldBox.firstChild.textContent) || '' } : null);
    const pickValue = same ? { url: same.url, name: same.name, brand: same.brand, sizes: same.sizes, held: heldNow, recordId: same.recordId || null }
      : heldNow ? { url: kept.url, name: kept.name || null, brand: said.garment.anchor.brand || null, sizes: null, held: heldNow, recordId: null } : null;
    const value = checked(said);
    const target = closetTarget;
    closetTarget = null;
    /* into the closet on this device: a garment found and its size picked, with
       no measurements of the shopper's (those are never stored here). A garment
       entered by hand is for this visit only, and leaves the closet as it is */
    if (picked && !said.garment.anchor.measurements && said.garment.anchor.size) {
      const entry = { url: picked.url, brandId: picked.brandId || null, code: picked.code || null, recordId: picked.recordId || null, name: picked.name || null, brand: picked.brand || said.garment.anchor.brand || null, type: said.type, line: said.garment.line || null, size: said.garment.anchor.size };
      if (remember(entry, target) === 'full') {
        /* three already: which one to replace, or compare this one once — nothing overwritten */
        pendingFull = { value, pickValue, entry };
        pick = null;
        editing = false;
        adding = false;
        prefill = null;
        redraw();
        global.setTimeout(() => { const f = doc.querySelector('#ff-closet-full button'); if (f) f.focus(); }, 0);
        return;
      }
    }
    commit(value, pickValue, quiet);
  }
  /* a garment kept: used for this visit, and the section drawn with it */
  function commit(value, pickValue, quiet) {
    closetTarget = null;
    keepPick(pickValue);
    pick = null;
    pendingFull = null;
    closetNote = null;
    keep(value, 'shopper');
    editing = false;
    adding = false;
    prefill = null;
    redraw();
    /* on to Next, when the garment can be the reference — never when restoring by itself. After
       the change is said (keep: a task later), so Next is already enabled for it. A product picked
       and kept by Use this garment opens the item step itself (fynd:reference-use, heard by
       assets/find-fit-manual.js), which still decides whether that garment may open it */
    if (!quiet) {
      const open = opening;
      global.setTimeout(() => {
        if (open) { try { doc.dispatchEvent(new global.CustomEvent('fynd:reference-use')); } catch (err) { /* no events here */ } }
        const next = doc.getElementById('ff-next');
        if (next && !next.disabled && !next.closest('[hidden]')) next.focus();
      }, 0);
    }
  }

  /* ---------- using a garment from the closet ----------
     Never on what the device remembers alone: the server is asked again
     what it holds for that product (POST ?check=1, as a fresh pick is),
     its sizes looked up again (sizesFor), and the garment held to the fit
     profile's own validator (checked) — the same three a pick goes
     through before apply keeps it. One that no longer holds is marked as
     needing an update, kept, and not used; nothing is compared on it. */
  /* the closet item a Change or Update is replacing: which one, and what it held
     when the flow began — so a stale flow never writes over another garment */
  let closetTarget = null;
  const replaceTarget = (item) => ({ mode: 'replace', id: item.id, url: item.url, type: item.type, size: item.size });
  let pendingFull = null;
  let adding = false;
  let checkingId = null;
  let closetNote = null;
  let useAsk = 0;
  /* items whose check couldn't be made on this page: said so, never stored */
  const unreachable = new Set();
  /* Whether the server answered, and what: a closet item is marked as needing an
     update only on the server's own answer — a request that fails, times out
     or meets a server error says nothing about the garment, and leaves it
     as it was (reason 'unreachable'), unused this time. */
  const UNREACHABLE = 'Fynd couldn’t reach its server to check it just now, so it isn’t used yet. It’s still saved — choose it again to try once more.';
  const answered = (got) => Boolean(got && got.ok && got.data && typeof got.data === 'object');
  /* The sizes Fynd lists for a closet item, from the same two places as
     sizesFor (its checked record, else its brand's product page), and
     whether that is the server's own answer: { sure: true, sizes } or
     { sure: false } when neither could be asked. */
  async function listedSizes(item) {
    await anchorsReady;
    /* the records' list failed when the page opened: asked once more */
    if (!anchorsLoaded) { try { await loadAnchorList(); } catch (err) { /* still unanswered */ } }
    const record = anchors.find((x) => sameUrl(x.url, item.url));
    if (record && Array.isArray(record.sizes) && record.sizes.length) return { sure: true, sizes: record.sizes.filter((x) => typeof x === 'string' && x) };
    const sizing = global.Account && global.Account.sizing;
    if (item.brandId && item.code && sizing && sizing.detail) {
      let got = null;
      try { got = await sizing.detail(item.brandId, item.code); } catch (err) { got = null; }
      if (answered(got)) {
        const list = got.data.product && got.data.product.sizes && got.data.product.sizes.list;
        return { sure: true, sizes: Array.isArray(list) && list.length ? list.filter((x) => typeof x === 'string' && x) : null };
      }
      /* the server says plainly it lists no such product or brand */
      if (got && got.status === 404 && got.data && ['unknown-product', 'unknown-brand'].includes(got.data.reason)) return { sure: true, sizes: null };
      return { sure: false };
    }
    /* a record's garment: the records' own list, answered without it, is the answer */
    return anchorsLoaded ? { sure: true, sizes: null } : { sure: false };
  }
  async function validateItem(item) {
    const sizing = global.Account && global.Account.sizing;
    const target = item.brandId && item.code ? { brand: item.brandId, code: item.code } : Object.assign({ url: item.url }, item.recordId ? { recordId: item.recordId } : {});
    let got = null;
    let listed = { sure: false };
    try {
      [got, listed] = await Promise.all([
        sizing && sizing.check ? sizing.check(target, null) : null,
        listedSizes(item).catch(() => ({ sure: false }))
      ]);
    } catch (err) { got = null; }
    const check = answered(got) && got.data.check;
    if (!check || typeof check !== 'object') return { ok: false, reason: 'unreachable', text: UNREACHABLE };
    let held = null;
    try { held = heldSay(check); } catch (err) { held = null; }
    if (!held) return { ok: false, reason: 'unreachable', text: UNREACHABLE };
    if (held[0] === 'not-covered') return { ok: false, reason: 'not-covered', text: 'Fynd doesn’t compare this kind of garment any more. Replace it or remove it.' };
    if (!listed || !listed.sure) return { ok: false, reason: 'unreachable', text: UNREACHABLE };
    const sizes = listed.sizes;
    if (!sizes || !sizes.some((l) => keepable(l) === item.size)) return { ok: false, reason: 'size-missing', text: `Size ${item.size} isn’t listed for this garment any more. Update it with the size you own, or remove it.` };
    const value = checked({ type: item.type, garment: { favorite: 'perfect', line: item.line || null, anchor: { brand: item.brand || null, size: item.size, product: { url: item.url } } } });
    if (!value) return { ok: false, reason: 'invalid', text: 'This garment can’t be used as it was saved. Update it or remove it.' };
    return { ok: true, value, sizes, held: { status: held[0], text: held[1], record: isRecord(check) } };
  }
  /* one closet item, checked again and then used: how is 'restore' (a return visit) or 'switch' (chosen) */
  async function useItem(id, how) {
    const item = currentCloset().items.find((i) => i.id === id);
    if (!item) return;
    const now = inUseItem();
    /* already being checked: no second request */
    if (checkingId === id) return;
    /* already in use: nothing to ask — and a switch to another still being checked is called off */
    if (now && now.id === id && !editing && !adding && !pendingFull) {
      if (checkingId) { useAsk += 1; checkingId = null; root.dataset.restore = 'superseded'; drawCloset(); }
      return;
    }
    /* switching: any Change, Update, Add another or full-closet choice is left, its target with it */
    if (how === 'switch') {
      closetTarget = null;
      if (editing || adding || pendingFull) {
        editing = false;
        adding = false;
        pendingFull = null;
        prefill = null;
        pick = null;
        pickAsk += 1;
        redraw();
      }
    }
    const mine = ++useAsk;
    const pickedAt = pickAsk;
    checkingId = id;
    closetNote = null;
    root.dataset.restore = 'checking';
    drawCloset();
    const r = await validateItem(item);
    /* another garment chosen meanwhile: that one wins */
    if (mine !== useAsk) return;
    checkingId = null;
    /* the shopper moved on (a new search, or a garment kept another way): theirs wins */
    if (pickedAt !== pickAsk || (how === 'restore' && visit)) { root.dataset.restore = 'superseded'; drawCloset(); return; }
    if (!r.ok) {
      /* only the server's own answer marks it; a failed request leaves it as saved */
      if (r.reason === 'unreachable') unreachable.add(id);
      else { unreachable.delete(id); flagItem(id, r.text); }
      closetNote = { id, text: `${garmentLabel(item)}, size ${item.size}: ${r.text}` };
      root.dataset.restore = r.reason === 'unreachable' ? 'unchecked' : 'needs-update';
      redraw();
      return;
    }
    unreachable.delete(id);
    remember({ url: item.url, brandId: item.brandId, code: item.code, recordId: item.recordId || null, name: item.name, brand: item.brand, type: item.type, line: item.line, size: item.size }, { mode: 'use', id });
    visitHow = 'search';
    commit(r.value, { url: item.url, name: item.name, brand: item.brand, sizes: r.sizes, held: r.held, recordId: item.recordId || null }, true);
    root.dataset.restore = 'restored';
  }
  /* a return visit: the default garment, once */
  let restoreTried = false;
  function restoreSaved() {
    if (restoreTried) return;
    restoreTried = true;
    const c = migrate();
    if (!c || !c.activeId) return;
    useItem(c.activeId, 'restore');
  }
  /* one item taken out; the default, when it goes, passes to the first remaining that holds */
  function removeItem(id) {
    const c = currentCloset();
    if (!c.items.some((i) => i.id === id)) return;
    const wasInUse = Boolean(inUseItem() && inUseItem().id === id);
    c.items = c.items.filter((i) => i.id !== id);
    if (c.activeId === id) c.activeId = ((c.items.find((i) => i.status !== 'needs-update') || c.items[0]) || {}).id || null;
    writeCloset(c);
    if (checkingId === id) { checkingId = null; useAsk += 1; }
    if (closetNote && closetNote.id === id) closetNote = null;
    unreachable.delete(id);
    /* the item a Change or Update was replacing is gone: that flow ends with it */
    if (closetTarget && closetTarget.id === id) {
      closetTarget = null;
      editing = false;
      prefill = null;
      pick = null;
      pickAsk += 1;
    }
    if (!wasInUse) { redraw(); return; }
    keep(null, 'shopper');
    keepPick(null);
    pick = null;
    redraw();
    const next = c.items.find((i) => i.id === c.activeId);
    if (next) useItem(next.id, 'switch');
    else { const f = doc.getElementById('ffr-search'); if (f) f.focus(); }
  }
  function setDefault(id) {
    const c = currentCloset();
    if (!c.items.some((i) => i.id === id) || c.activeId === id) return;
    c.activeId = id;
    writeCloset(c);
    redraw();
  }
  /* a closet item to change: found again through the usual pick, its size picked anew */
  function updateItem(id) {
    const item = currentCloset().items.find((i) => i.id === id);
    if (!item) return;
    useAsk += 1;
    checkingId = null;
    pendingFull = null;
    adding = false;
    editing = true;
    prefill = { type: item.type, garment: { favorite: 'perfect', line: item.line || null, anchor: { brand: item.brand, size: null, product: { url: item.url } } } };
    pick = null;
    redraw();
    closetTarget = replaceTarget(item);
    const search = doc.getElementById('ffr-search');
    const held = doc.getElementById('ffr-held');
    if (search && held) {
      pickedHow = 'search';
      usePicked({ brand: { id: item.brandId || null, name: item.brand || '' }, product: { name: item.name, url: item.url, category: item.type, line: item.line, code: item.code } }, null, search, held);
    }
  }

  /* the closet, drawn above the garment: each item one click to use, the default marked */
  function closetBox() {
    const c = closet;
    if (!c || !c.items.length) return null;
    const box = el('div', 'ff-closet');
    box.id = 'ff-closet';
    box.setAttribute('role', 'group');
    box.setAttribute('aria-labelledby', 'ff-closet-title');
    const head = el('p', 'ff-closet-title', 'Your closet');
    head.id = 'ff-closet-title';
    head.append(el('span', 'ff-closet-count', ` · ${c.items.length} of ${CLOSET_MAX}, on this device`));
    const list = el('ul', 'ff-closet-list');
    const now = inUseItem();
    c.items.forEach((item) => {
      const li = el('li', 'ff-closet-item');
      li.dataset.id = item.id;
      li.dataset.default = String(item.id === c.activeId);
      li.dataset.inUse = String(Boolean(now && now.id === item.id));
      if (item.status === 'needs-update') li.dataset.status = 'needs-update';
      else if (unreachable.has(item.id)) li.dataset.status = 'unreachable';
      if (checkingId === item.id) li.dataset.checking = 'true';
      const use = el('button', 'ff-closet-use');
      use.type = 'button';
      use.setAttribute('aria-pressed', String(Boolean(now && now.id === item.id)));
      use.append(el('span', 'ff-closet-name', garmentLabel(item)), el('span', 'ff-closet-size', `Size ${item.size}`));
      if (item.id === c.activeId) use.append(el('span', 'ff-closet-badge', 'Default'));
      if (checkingId === item.id) use.append(el('span', 'ff-closet-flag', 'Checking…'));
      else if (item.status === 'needs-update') use.append(el('span', 'ff-closet-flag ff-closet-flag--warn', 'Needs update'));
      else if (unreachable.has(item.id)) use.append(el('span', 'ff-closet-flag', 'Couldn’t check'));
      use.addEventListener('click', () => useItem(item.id, 'switch'));
      const tools = el('span', 'ff-closet-tools');
      if (item.status === 'needs-update') {
        const upd = el('button', 'link-btn ff-closet-update', 'Update');
        upd.type = 'button';
        upd.setAttribute('aria-label', `Update ${garmentLabel(item)}, size ${item.size}`);
        upd.addEventListener('click', () => updateItem(item.id));
        tools.append(upd);
      }
      const rm = el('button', 'link-btn ff-closet-remove', 'Remove');
      rm.type = 'button';
      rm.setAttribute('aria-label', `Remove ${garmentLabel(item)}, size ${item.size}, from your closet`);
      rm.addEventListener('click', () => removeItem(item.id));
      tools.append(rm);
      li.append(use, tools);
      list.append(li);
    });
    box.append(head, list);
    if (closetNote) {
      const n = el('p', 'ff-closet-note', closetNote.text);
      n.id = 'ff-closet-note';
      n.setAttribute('role', 'status');
      box.append(n);
    }
    /* another garment: added while there's room; once full, picked and then placed (fullPrompt) */
    if (visit && !editing && !adding && !pendingFull) {
      const add = el('button', 'link-btn ff-closet-add', c.items.length < CLOSET_MAX ? '+ Add another' : 'Use a different garment');
      add.type = 'button';
      add.addEventListener('click', () => {
        adding = true;
        editing = false;
        prefill = null;
        pick = null;
        closetTarget = null;
        pickAsk += 1;
        redraw();
        const f = doc.getElementById('ffr-search');
        if (f) f.focus();
      });
      box.append(add);
    }
    return box;
  }
  function drawCloset() {
    const old = doc.getElementById('ff-closet');
    const next = closetBox();
    if (old && next) old.replaceWith(next);
    else if (old) old.remove();
    else if (next && root.dataset.state !== 'saved' && root.dataset.state !== 'error') root.prepend(next);
  }
  /* a full closet and another garment picked: replace one, or compare it once */
  function fullPrompt() {
    const p = pendingFull;
    const box = el('div', 'ff-closet-full');
    box.id = 'ff-closet-full';
    box.setAttribute('role', 'group');
    box.setAttribute('aria-labelledby', 'ff-closet-full-title');
    const title = el('p', 'ff-closet-full-title', `Your closet already holds ${CLOSET_MAX} garments.`);
    title.id = 'ff-closet-full-title';
    box.append(title, el('p', 'ffr-hint', `Replace one with ${garmentLabel(p.entry)}, size ${p.entry.size} — or compare it once without saving it. Nothing is replaced until you choose.`));
    const list = el('div', 'ff-closet-full-list');
    currentCloset().items.forEach((item) => {
      const b = el('button', 'btn btn-secondary ff-closet-replace', `Replace ${garmentLabel(item)}, size ${item.size}`);
      b.type = 'button';
      b.dataset.id = item.id;
      b.addEventListener('click', () => {
        const c = currentCloset();
        const at = c.items.findIndex((i) => i.id === item.id);
        if (!pendingFull) return;
        /* gone, or changed since the choice was drawn: asked again, nothing replaced */
        if (at < 0 || !sameGarment(c.items[at], item)) { redraw(); return; }
        const stamp = new Date().toISOString();
        const fresh = Object.assign({ id: newId(), savedAt: stamp }, pendingFull.entry, { validatedAt: stamp, status: 'ok', problem: null });
        if (c.activeId === item.id) c.activeId = fresh.id;
        c.items[at] = fresh;
        writeCloset(c);
        visitHow = pickedHow || 'search';
        commit(pendingFull.value, pendingFull.pickValue, false);
      });
      list.append(b);
    });
    const once = el('button', 'btn btn-secondary ff-closet-once', 'Compare once without saving');
    once.type = 'button';
    once.addEventListener('click', () => { if (!pendingFull) return; visitHow = pickedHow || 'search'; commit(pendingFull.value, pendingFull.pickValue, false); });
    const cancel = el('button', 'link-btn ff-closet-cancel', 'Cancel');
    cancel.type = 'button';
    cancel.addEventListener('click', () => { pendingFull = null; closetTarget = null; redraw(); });
    box.append(list, once, cancel);
    return box;
  }

  /* ---------- drawing ---------- */

  /* what the reference garment is missing, said as dimensions — never as
     if the shopper had nothing of their own to give */
  function missingDimensions(hasProduct) {
    return hasProduct
      ? 'No measurements of your own yet. We’ll use this product’s measurements if we have them — or edit it to add any you can measure, laid flat.'
      : 'No measurements yet. Edit it to add any you can measure, laid flat.';
  }

  /* a small drawing of the garment's kind, for its card: decoration only */
  const GLYPH = {
    hoodies: 'M12 9c0-3 2.5-5 6-5s6 2 6 5l7 3 3 9-5 2-2-5v17H11V18l-2 5-5-2 3-9 7-3Zm3 0c0 2 1.5 4 3 4s3-2 3-4',
    sweatshirts: 'M13 6h10l8 4 3 11-5 2-2-6v19H11V17l-2 6-5-2 3-11 6-4Zm0 0c1 3 3 4 5 4s4-1 5-4',
    tshirts: 'M13 6h10l9 5-3 6-4-2v21H11V15l-4 2-3-6 9-5Zm0 0c1 3 3 4 5 4s4-1 5-4'
  };
  function glyph(kind) {
    const wrap = el('span', 'ff-ref-icon');
    wrap.setAttribute('aria-hidden', 'true');
    const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 36 40');
    const path = doc.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', GLYPH[kind] || GLYPH.sweatshirts);
    svg.append(path);
    wrap.append(svg);
    return wrap;
  }

  function visitCard(value) {
    const g = Schema.garmentOf(value.type);
    const a = value.garment.anchor;
    const said = Schema.describeFavorite(value.garment) || {};
    const card = el('div', 'ff-ref ff-ref--visit');
    card.dataset.kind = value.type;
    card.append(glyph(value.type));
    const top = el('div', 'ff-ref-top');
    const actions = el('span', 'ff-ref-actions');
    /* found by search: the product's own name and the size picked */
    const named = visitPick && a.product && a.product.url && sameUrl(visitPick.url, a.product.url) && visitPick.name ? visitPick : null;
    const item = inUseItem();
    const remembered = Boolean(named && item);
    top.append(el('span', 'ff-ref-kind', remembered ? cap(g.one) : `${cap(g.one)} · this visit`));
    if (remembered && closet && closet.activeId !== item.id) {
      const def = el('button', 'link-btn ff-ref-default', 'Set as default');
      def.type = 'button';
      def.setAttribute('aria-label', 'Use this garment first on your next visit');
      def.addEventListener('click', () => setDefault(item.id));
      actions.append(def);
    }
    const edit = el('button', 'link-btn ff-ref-edit', 'Change');
    edit.type = 'button';
    edit.setAttribute('aria-label', 'Change your garment or its size');
    edit.addEventListener('click', () => {
      editing = true;
      pickAsk += 1;
      /* a closet garment changed: that item is replaced by what's picked — none added */
      closetTarget = remembered ? replaceTarget(item) : null;
      /* its sizes again, to change the size — or the search, to change the garment */
      pick = named ? { url: named.url, name: named.name, brand: named.brand, recordId: recordIdOf(named.recordId), line: value.garment.line || null, category: value.type, sizes: named.sizes || null, status: named.sizes && named.sizes.length ? 'ready' : 'none' } : null;
      redraw();
      if (named) askPick(named.url, recordIdOf(named.recordId));
      const search = doc.getElementById('ffr-search');
      if (search && named) search.value = [named.brand || a.brand, named.name].filter(Boolean).join(' · ');
      global.setTimeout(() => {
        const pressed = doc.querySelector('#ffr-pick .ffr-size-pill[aria-pressed="true"]');
        const f = pressed || (named ? search : doc.getElementById('ffr-brand')) || search;
        if (f) f.focus();
      }, 0);
    });
    const remove = el('button', 'link-btn ff-ref-remove', 'Remove');
    remove.type = 'button';
    remove.setAttribute('aria-label', 'Remove your garment');
    remove.setAttribute('aria-label', remembered ? 'Remove your garment from your closet' : 'Remove your garment');
    remove.addEventListener('click', () => {
      /* a closet garment: out of the closet, and the default (or the first that holds) used next */
      if (remembered) { removeItem(item.id); return; }
      keep(null, 'shopper'); keepPick(null); pick = null; redraw(); const f = doc.getElementById('ffr-search') || doc.getElementById('ffr-brand'); if (f) f.focus();
    });
    actions.append(edit, remove);
    top.append(actions);
    card.append(top);
    if (named) {
      /* one line: ✓ the product's name — Size L */
      const tick = el('span', 'ff-ref-tick', '✓');
      tick.setAttribute('aria-hidden', 'true');
      const name = el('p', 'ff-ref-name', [named.brand || a.brand, named.name].filter(Boolean).join(' · '));
      name.prepend(tick);
      name.append(el('span', 'ff-ref-size', ` — ${[a.size ? `Size ${a.size}` : null, value.garment.line ? LINE_WORDS[value.garment.line] : null].filter(Boolean).join(' · ')}`));
      card.append(name);
      /* what Fynd holds for it, in the server's words from its check — warnings kept */
      if (named.held && named.held.text) {
        const heldLine = el('p', 'ff-ref-detail ff-ref-held', named.held.text);
        heldLine.dataset.status = named.held.status;
        card.append(heldLine);
      } else card.append(el('p', 'ff-ref-detail', missingDimensions(true)));
    } else {
      card.append(el('p', 'ff-ref-name', [a.brand, a.size ? `size ${a.size}` : null, value.garment.line ? LINE_WORDS[value.garment.line] : null].filter(Boolean).join(' · ')));
      if (said.product) card.append(el('p', 'ff-ref-detail', said.product));
      card.append(el('p', 'ff-ref-detail', said.measurements ? `Measured: ${said.measurements}` : missingDimensions(Boolean(said.product))));
    }
    card.dataset.remembered = String(remembered);
    card.append(el('p', 'ff-ref-status', remembered ? 'Remembered on this device. Not saved to an account.'
      : named && closet && closet.items.length >= CLOSET_MAX ? 'Compared once: not saved to your closet.' : 'Kept for this visit. Not saved to an account.'));
    return card;
  }

  /* ---------- the account line, atop the section ---------- */
  const accountBox = doc.getElementById('ff-ref-account');
  function drawAccount(state) {
    if (!accountBox) return;
    accountBox.dataset.state = state;
    /* signed out: nothing above the search — Sign in is in the header */
    if (state === 'none') {
      accountBox.replaceChildren(el('span', null, visit
        ? 'No garment saved on your fit profile yet. After comparing, you can save this one for next time.'
        : 'No garment saved on your fit profile yet. Add one below — after comparing, you can save it for next time.'));
    } else { accountBox.hidden = true; accountBox.replaceChildren(); return; }
    accountBox.hidden = false;
  }

  /* the wardrobe anchors live with the form they fill: put back in their
     own place before the section is redrawn, so a redraw never loses them */
  const anchorsHome = doc.getElementById('ff-anchors');
  const anchorsAfter = anchorsHome ? anchorsHome.nextSibling : null;
  function homeAnchors() {
    if (anchorsHome && anchorsAfter && anchorsHome.nextSibling !== anchorsAfter) anchorsAfter.before(anchorsHome);
  }
  let signedIn = false;
  function unsavedState() {
    homeAnchors();
    const nodes = [];
    if (!closet) closet = readCloset();
    const shelf = closetBox();
    if (shelf) nodes.push(shelf);
    if (pendingFull) nodes.push(fullPrompt());
    else if (adding) nodes.push(form(null));
    else if (visit && !editing) nodes.push(visitCard(visit));
    else if (editing) nodes.push(form(prefill || visit));
    else nodes.push(form(prefill));
    root.dataset.locked = 'false';
    drawAccount(signedIn ? 'none' : 'signed-out');
    root.replaceChildren(...nodes);
    root.dataset.state = signedIn ? 'none' : 'signed-out';
    root.dataset.visit = visit ? 'set' : 'empty';
    /* the garment found and its sizes, drawn with the form (and the anchors with them) */
    drawPick();
    drawAnchors();
  }

  /* the saved garment Fynd would choose for the item: the same kind, else the
     same family (a hoodie for a sweatshirt) — never one of another family */
  function autoKind(profile) {
    const kinds = savedKinds(profile || lastProfile || {});
    const want = itemKind();
    if (!want) return kinds[0] || null;
    return kinds.find((k) => k === want) || kinds.find((k) => FAMILY[k] === FAMILY[want]) || null;
  }
  const chosen = () => (chosenKind && lastProfile && savedKinds(lastProfile).includes(chosenKind) ? chosenKind : autoKind());

  /* one kind's saved reference, as the shopper saved it — a choice when there are several */
  function referenceCard(kind, entry, readiness, many) {
    const g = Schema.garmentOf(kind);
    const a = entry.anchor || {};
    const said = Schema.describeFavorite(entry) || {};
    const card = el('li', `ff-ref ff-ref--${readiness.level}`);
    card.dataset.kind = kind;
    card.append(glyph(kind));
    const want = itemKind();
    const other = Boolean(want) && FAMILY[want] !== FAMILY[kind];
    card.dataset.chosen = String(chosen() === kind);
    if (other) card.dataset.other = 'true';
    const top = el('div', 'ff-ref-top');
    if (many) {
      const label = el('label', 'ff-ref-pick');
      const radio = el('input');
      radio.type = 'radio';
      radio.name = 'ffr-saved';
      radio.value = kind;
      radio.checked = chosen() === kind;
      radio.disabled = other;
      radio.addEventListener('change', () => { chosenKind = kind; if (global.FyndMetrics) global.FyndMetrics.manualInput('ffr-saved'); redraw(); changed('shopper'); });
      label.append(radio, el('span', 'ff-ref-kind', cap(g.one)));
      top.append(label);
    } else top.append(el('span', 'ff-ref-kind', cap(g.one)));
    top.append(link(setupHref(kind), 'Change', 'guide-link ff-ref-change'));
    card.append(top);
    const label = [a.brand, a.size ? `size ${a.size}` : null, entry.line ? LINE_WORDS[entry.line] : null].filter(Boolean).join(' · ');
    card.append(el('p', 'ff-ref-name', label || `Your ${g.one}`));
    if (said.product) card.append(el('p', 'ff-ref-detail', said.product));
    card.append(el('p', 'ff-ref-detail', said.measurements ? `Measured: ${said.measurements}` : missingDimensions(Boolean(said.product))));
    const status = el('p', 'ff-ref-status');
    status.textContent = other
      ? `A different kind of garment from the ${Schema.garmentOf(want).one} you’re considering: not compared with it.`
      : chosen() === kind && want ? 'Compared with the item.'
        : readiness.level === 'compare' ? 'Ready to compare.' : (readiness.improve[0] || readiness.label);
    card.append(status);
    return card;
  }

  let lastProfile = null;
  function redraw() {
    if (lastProfile && savedKinds(lastProfile).length) saved(lastProfile);
    else unsavedState();
  }
  const savedKinds = (profile) => KINDS.filter((kind) => {
    const entry = profile.garments && profile.garments[kind];
    return entry && entry.anchor && entry.favorite !== 'none';
  });

  function saved(profile) {
    const listed = savedKinds(profile);
    const list = el('ul', 'ff-refs');
    listed.forEach((kind) => list.append(referenceCard(kind, profile.garments[kind], Schema.readiness(profile, kind), listed.length > 1)));
    const note = el('p', 'ff-muted', listed.length > 1
      ? 'Fynd uses the one that matches the item’s kind (a hoodie and a sweatshirt can stand in for each other). Choose another if you like.'
      : 'A hoodie and a sweatshirt can stand in for each other; the result says when one does.');
    const missing = KINDS.filter((k) => !listed.includes(k));
    const more = el('p', 'ff-muted');
    if (missing.length) {
      more.append(doc.createTextNode('Add another: '));
      missing.forEach((kind, i) => {
        if (i) more.append(doc.createTextNode(' · '));
        more.append(link(setupHref(kind), Schema.garmentOf(kind).one));
      });
    }
    homeAnchors();
    root.replaceChildren(list, ...(listed.length > 1 ? [note] : []), ...(missing.length ? [more] : []));
    drawAccount('saved');
    root.dataset.state = 'saved';
    root.dataset.locked = 'false';
    root.dataset.visit = visit ? 'set' : 'empty';
    drawAnchors();
  }

  /* ---------- Popular Wardrobe Anchors ---------- */

  const anchorsBox = doc.getElementById('ff-anchors');
  const anchorList = anchorsBox && anchorsBox.querySelector('.ff-anchor-list');
  let anchors = [];
  /* whether the records' list was answered (an empty list is an answer; a failed request isn't) */
  let anchorsLoaded = false;
  /* only what the server listed, each with what a garment needs: a kind
     the form takes, a brand, a name and its brand's https page */
  const usable = (a) => a && typeof a.id === 'string' && KINDS.includes(a.category) && typeof a.brand === 'string' && a.brand
    && typeof a.name === 'string' && a.name && typeof a.url === 'string' && /^https:\/\//.test(a.url);
  function anchorCard(a) {
    const b = el('button', 'ff-anchor');
    b.type = 'button';
    b.dataset.id = a.id;
    b.append(el('span', 'ff-anchor-kind', cap(Schema.garmentOf(a.category).one)), el('span', 'ff-anchor-brand', a.brand), el('span', 'ff-anchor-name', a.name));
    b.addEventListener('click', () => useAnchor(a));
    return b;
  }
  /* shown wherever the form is the shopper's way in: not over saved garments */
  function drawAnchors() {
    if (!anchorsBox || !anchorList) return;
    const show = anchors.length > 0 && root.dataset.state !== 'saved' && root.dataset.state !== 'error'
      && !(visit && !editing && !adding) && !pick && !pendingFull;
    anchorsBox.hidden = !show;
    if (show && anchorList.childElementCount !== anchors.length) anchorList.replaceChildren(...anchors.map(anchorCard));
  }
  let anchorsDone = null;
  const anchorsReady = new Promise((resolve) => { anchorsDone = resolve; });
  async function loadAnchors() {
    try { await loadAnchorList(); } finally { anchorsDone(); }
  }
  async function loadAnchorList() {
    const sizing = global.Account && global.Account.sizing;
    const got = sizing && sizing.anchors ? await sizing.anchors() : null;
    anchors = got && got.ok && got.data && Array.isArray(got.data.anchors) ? got.data.anchors.filter(usable) : [];
    anchorsLoaded = Boolean(got && got.ok && got.data && Array.isArray(got.data.anchors));
    if (anchorsBox) anchorsBox.dataset.state = 'ready';
    drawAnchors();
  }
  /* one picked: the form, filled with what the record says — the size on
     its label is the shopper's to choose */
  function useAnchor(a) {
    const line = ['men', 'women', 'unisex'].includes(a.line) ? a.line : null;
    prefill = { type: a.category, garment: { favorite: 'perfect', line, anchor: { brand: a.brand, size: null, product: { url: a.url } } } };
    editing = true;
    /* adding to the closet: the form is drawn from this anchor now */
    adding = false;
    pickAsk += 1;
    pickedHow = 'search';
    const sizes = Array.isArray(a.sizes) ? a.sizes.filter((x) => typeof x === 'string' && x) : [];
    pick = { url: a.url, name: a.name, brand: a.brand, recordId: recordIdOf(a.id), line, category: KINDS.includes(a.category) ? a.category : null, sizes: sizes.length ? sizes : null, status: sizes.length ? 'ready' : 'none' };
    redraw();
    askPick(a.url, recordIdOf(a.id));
    const search = doc.getElementById('ffr-search');
    if (search) search.value = `${a.brand} · ${a.name}`;
    if (anchorList) anchorList.querySelectorAll('.ff-anchor').forEach((n) => n.setAttribute('aria-pressed', String(n.dataset.id === a.id)));
    global.setTimeout(() => {
      const first = doc.querySelector('#ffr-pick .ffr-size-pill:not([disabled])') || doc.getElementById('ffr-size');
      if (first) first.focus();
    }, 0);
  }

  /* a product picked without a search (a one-click pick, or a kept garment opened again): what Fynd
     holds for that exact product asked afresh (POST ?check=1), as any pick is — Use waits for it */
  function askPick(url, recordId) {
    pickHeld = null;
    needsMeasures = false;
    const mine = pickAsk;
    const sizing = global.Account && global.Account.sizing;
    Promise.resolve(sizing && sizing.check ? sizing.check(Object.assign({ url }, recordId ? { recordId } : {}), null) : null).then((got) => got, () => null).then((got) => {
      if (mine !== pickAsk || !pick || !sameUrl(pick.url, url)) return;
      const check = got && got.ok && got.data && got.data.check;
      const [status, text] = check && typeof check === 'object' ? heldSay(check) : ['unknown', UNKNOWN_SAID];
      pickHeld = { url, status, text, record: isRecord(check) };
      needsMeasures = status !== 'checked';
    });
  }

  function unavailable() {
    const p = el('p', 'ff-reference-intro');
    p.append(doc.createTextNode('Your saved garments couldn’t be loaded just now. '), link(setupHref(null), 'Open your fit profile'), doc.createTextNode('.'));
    homeAnchors();
    root.replaceChildren(p);
    drawAccount('error');
    root.dataset.state = 'error';
  }

  let asked = 0;
  let migrated = false;
  async function refresh() {
    const ask = ++asked;
    const account = global.Account;
    signedIn = false;
    savedInUse = false;
    lastProfile = null;
    if (account) {
      if (!account.state()) await account.load();
      if (ask !== asked) return;
      const state = account.state();
      signedIn = Boolean(state && state.signedIn);
    }
    /* the header's account link, where a shopper looks for it: "Sign in" while signed out */
    doc.querySelectorAll('.nav-links a[href="account.html"], .footer-links a[href="account.html"]').forEach((n) => { n.textContent = signedIn ? 'Account' : 'Sign in'; });
    /* the closet read (and a v1 garment moved in) before anything is drawn */
    if (!migrated) { migrated = true; migrate(); }
    if (!signedIn) { unsavedState(); changed(); if (!visit) restoreSaved(); return; }
    const got = await account.fitProfile.read();
    if (ask !== asked) return;
    if (!got.ok) { unavailable(); return; }
    /* the server keeps and returns the profile in its current shape */
    lastProfile = (got.data && got.data.profile) || Schema.empty();
    savedInUse = savedKinds(lastProfile).length > 0;
    redraw();
    changed();
    /* the fit profile's own garments come first: the device's memory only when there are none */
    if (!savedInUse && !visit) restoreSaved();
  }

  /* ---------- whether the garment can be the reference (step 1's Next) ----------
     Only a garment with measurements Fynd can use: the shopper's own, taken from the actual
     garment (its chest and at least two more), or an exact product, in the size on its label,
     that Fynd's own check (POST ?check=1) says it holds checked garment measurements for. A
     size label alone is not a measurement, and nothing stands in for one: no brand chart, no
     body-size guide, no other model. This only decides when the item step opens; whether the
     two garments really share enough is still the size engine's, on the server */
  const MEASURES = ['chestWidth', 'shoulderWidth', 'bodyLength', 'sleeveLength'];
  const MIN_OWN = 3;
  const measuredDims = (anchor) => {
    const m = anchor && anchor.measurements;
    return m ? MEASURES.filter((d) => typeof m[d] === 'number' && Number.isFinite(m[d]) && m[d] > 0) : [];
  };
  /* a garment known by its product, with no answer of Fynd's check kept for it (a saved garment,
     or one kept before the check answered): what Fynd holds for it, asked once per link */
  const savedHeld = {};
  /* and whether that answer was for one of Fynd's own records */
  const savedRecord = {};
  function heldForSaved(anchor) {
    const url = anchor && anchor.product && anchor.product.url;
    if (!url) return null;
    if (savedHeld[url]) return savedHeld[url];
    savedHeld[url] = 'checking';
    const sizing = global.Account && global.Account.sizing;
    const ask = sizing && sizing.check ? sizing.check({ url }, null) : Promise.resolve(null);
    Promise.resolve(ask).then((got) => {
      const check = got && got.ok && got.data && got.data.check;
      savedRecord[url] = isRecord(check);
      savedHeld[url] = check && typeof check === 'object' ? heldSay(check)[0] : 'unknown';
    }, () => { savedHeld[url] = 'unknown'; }).then(() => changed('page'));
    return 'checking';
  }
  function referenceUsable() {
    const c = global.FindFitReference && global.FindFitReference.choice();
    /* a closet garment being checked before it is used (a switch, or the next one after a removal): not decided yet */
    if ((!c || !c.garment) && checkingId) return { ok: false, why: 'checking' };
    if (!c || !c.garment || !c.garment.anchor) return { ok: false, why: 'none' };
    const a = c.garment.anchor;
    const dims = measuredDims(a);
    if (dims.includes('chestWidth') && dims.length >= MIN_OWN) return { ok: true, how: 'measured' };
    const url = a.product && a.product.url;
    if (url && a.size) {
      const kept = c.source === 'visit' && visitPick && sameUrl(visitPick.url, url) && visitPick.held ? visitPick.held.status : null;
      const held = kept && kept !== 'checking' ? kept : heldForSaved(a);
      if (held === 'checked') return { ok: true, how: 'checked-product' };
      if (held === 'checking') return { ok: false, why: 'checking' };
    }
    if (dims.length) return { ok: false, why: dims.includes('chestWidth') ? 'too-few' : 'no-chest', have: dims.length };
    return { ok: false, why: 'label-only' };
  }
  /* A garment kept by its label alone: one of Fynd's own records (the server's check said so),
     the size on its label, and no measurement of the shopper's. Its own state, apart from
     usable() above — never a reference garment, never ok there: it may open the item step, where
     only the server can say what its label supports (POST ?estimate=1, through its exact record),
     or the garment comparison when Fynd holds checked garment measurements of it (usable ok).
     { type, source, url, recordId, brand, name, size, line } or null — null while Fynd's check of
     it is still on its way, or for anything Fynd holds no record of. */
  function labelReference() {
    const c = global.FindFitReference && global.FindFitReference.choice();
    if (!c || !c.garment || !c.garment.anchor) return null;
    const a = c.garment.anchor;
    if (measuredDims(a).length || !a.size) return null;
    const url = a.product && a.product.url;
    if (!url) return null;
    const kept = c.source === 'visit' && visitPick && sameUrl(visitPick.url, url) ? visitPick : null;
    let record = false;
    if (kept && kept.held && kept.held.status !== 'checking') record = Boolean(kept.held.record);
    else {
      if (heldForSaved(a) === 'checking') return null;
      record = Boolean(savedRecord[url]);
    }
    if (!record) return null;
    return {
      type: c.type, source: c.source, url, recordId: kept ? recordIdOf(kept.recordId) : null,
      brand: (kept && kept.brand) || a.brand || null, name: kept ? kept.name || null : null, size: a.size, line: c.garment.line || null
    };
  }
  /* the garment kept, in a few words for the item step: { brand, name, size } or null */
  function describeKept() {
    const c = global.FindFitReference && global.FindFitReference.choice();
    if (!c || !c.garment || !c.garment.anchor) return null;
    const a = c.garment.anchor;
    const url = a.product && a.product.url;
    const kept = c.source === 'visit' && url && visitPick && sameUrl(visitPick.url, url) ? visitPick : null;
    return { brand: (kept && kept.brand) || a.brand || null, name: kept ? kept.name || null : null, size: a.size || null, type: c.type, measured: measuredDims(a).length > 0 };
  }

  /* the item's kind known or changed: the matching saved garment is chosen, unless the shopper chose */
  doc.addEventListener('fynd:item-change', (event) => {
    const t = event && event.detail ? event.detail.type : null;
    if (t === itemType) return;
    itemType = t;
    if (lastProfile && savedKinds(lastProfile).length) saved(lastProfile);
    else { const tf = doc.getElementById('ffr-type'); if (tf && t && !visit && [...tf.options].some((o) => o.value === t) && !(doc.getElementById('ffr-held') && !doc.getElementById('ffr-held').hidden)) tf.value = t; }
  });
  /* the first time the shopper touches the garment half */
  let startedOnce = false;
  root.addEventListener('input', () => { if (!startedOnce && global.FyndMetrics) { startedOnce = true; global.FyndMetrics.event('reference_started'); } });

  refresh();
  loadAnchors();
  global.FindFitReference = {
    /* the garment a comparison uses: { source: 'saved', type, garment, isDefault } or { source: 'visit', type, garment, how } */
    choice: () => {
      if (savedInUse && lastProfile) {
        const kind = chosen();
        return kind ? { source: 'saved', type: kind, garment: lastProfile.garments[kind], isDefault: kind === autoKind() } : null;
      }
      return visit ? { source: 'visit', type: visit.type, garment: visit.garment, how: visitHow || 'manual' } : null;
    },
    refresh,
    unsaved: () => (savedInUse ? null : visit),
    current: () => visit,
    /* this visit's garment only: the closet on this device stays as it is */
    forget: () => { closetTarget = null; keep(null); keepPick(null); redraw(); },
    /* the closet on this device, as stored (for tests and the page) */
    closet: () => readCloset(),
    /* the closet's default garment, as stored */
    remembered: () => { const c = readCloset(); return c && c.activeId ? c.items.find((i) => i.id === c.activeId) || null : null; },
    savedProfile: () => lastProfile,
    unlock: () => {},
    locked: () => false,
    /* whether the garment chosen can be the reference: { ok, how } or { ok: false, why } */
    usable: referenceUsable,
    /* a garment kept by its label alone (labelReference): its own state, never usable() */
    labelReference,
    describe: describeKept,
    useAnchor,
    /* a garment found by search whose size is still to be picked: not yet a garment to compare */
    picking: () => Boolean(pick) && !((doc.getElementById('ffr-size') || {}).value),
    /* this visit's garment, with measurements taken another way merged in
       (one per dimension), held to the profile's own validator: { ok, errors } */
    addAlternates: (type, list) => {
      if (!visit || visit.type !== type || !visit.garment.anchor || !visit.garment.anchor.measurements) return { ok: false, errors: [{ message: 'Describe your garment’s measurements first.' }] };
      const kept = (visit.garment.anchor.alternates || []).filter((a) => !list.some((g) => g.dimension === a.dimension)).map((a) => ({ dimension: a.dimension, value: a.value }));
      const garment = Object.assign({}, visit.garment, { anchor: Object.assign({}, visit.garment.anchor, { alternates: kept.concat(list) }) });
      const { answers, errors } = Schema.normaliseGuide({ garments: { [type]: garment } });
      if (errors.length) return { ok: false, errors };
      keep(checked({ type, garment: answers.garments[type] }), 'page');
      redraw();
      return { ok: true, errors: [] };
    }
  };
})(typeof window !== 'undefined' ? window : globalThis);
