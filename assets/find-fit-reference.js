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
   shape — one type's answers, { line, anchor: { brand, size, product,
   measurements } }, never a favorite answer (Step 1 never asks it) — and checks it with the profile's own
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
   the size on its label is the shopper's to press — nothing on Find Fit asks
   for a measurement. Picking proves nothing:
   whether a product's measurements stand in for theirs is the size
   engine's to decide when it compares (engine.js referenceEntry).

   Find & grab link: under Fynd's own matches, in the same box, step 2's
   zero-cost discovery (assets/brand-stores.js) — for words naming exactly
   one brand Fynd knows, that brand's own site (its search for the words as
   typed, or its home page, said as a visit), and for any words Google
   Shopping's search for them, each in a new tab. Nothing is fetched by
   Fynd: no words typed, pressed or Entered here reach /api/search, and no
   live product search is spent. Back from one, Paste copied link
   (FyndClipReturn, shared with step 2) reads the clipboard only when
   pressed, and a product link from it goes to this step's own useLink —
   the same lookup and preview as a link pasted into the field.

   Use … without a link: the garment exactly as the shopper named it
   (useNamed), picked with the label sizes and its kind to choose — no
   link, no brand read from the words, no record, no measurement. Kept by
   its label alone (keepNamed), in the fit profile's own shape for its type
   (anchor.product.name only where the type keeps a product). Never a
   reference garment: step 2 opens for it, where the server's estimate can
   only say it has no product link.

   Popular Wardrobe Anchors: products a shopper may own, offered as the
   garment in one click — only those Fynd's records hold checked
   finished-garment measurements for (GET ?anchors=1, records.summary
   comparable), so none is ever offered on data nobody checked. Picking
   one fills the form with its type, brand and product; the size on its
   label is still the shopper's to say.

   Which reference a comparison uses is the size engine's to decide
   (api/_sizing/engine.js referenceEntry): the one of the item's own
   kind, or else any other top's (the family's rule). A saved
   one is used whenever the shopper has one; otherwise this visit's.

     FindFitReference.refresh()   read the profile again and redraw
     FindFitReference.unsaved()   this visit's garment, { type, garment },
                                  when no saved reference is in use
     FindFitReference.current()   this visit's garment, saved or not in use
     FindFitReference.forget()    clear this visit's garment
     FindFitReference.unlock()    kept for older callers: the form is always open
     FindFitReference.locked()    false: the garment never waits for the item
     FindFitReference.useAnchor(a)  the form, filled from one wardrobe anchor
     FindFitReference.takeGarment(t)  a #fynd-garment=… fragment from the Fynd
                                  extension (Use in Find Fit): offered above the
                                  garment, used only once the shopper chooses it
   ========================================================= */

(function (global) {
  'use strict';

  const doc = global.document;
  const root = doc && doc.getElementById('ff-reference');
  const Schema = global.FitProfileSchema;
  if (!root || !global.SizeChart || !Schema || !global.FitCandidate) return;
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
  /* counts every change of this visit's garment, so an answer that arrives after one (a carried
     garment's check, below) never replaces what the shopper chose meanwhile */
  let keptSeq = 0;
  function keep(value, by) {
    keptSeq += 1;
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
  /* the garment's Manage panel (visitCard, saved): closed by default */
  let manageOpen = false;
  /* a wardrobe anchor picked: the form's starting values, until used or cancelled */
  let prefill = null;
  /* how this visit's garment was found, for the anonymous counters: 'search' | 'link' | 'manual' */
  let pickedHow = null;
  let visitHow = null;
  /* a garment from the Fynd extension, waiting for the shopper's choice (takeGarment, below):
     { value } or { problem: 'unreadable' | 'too-few' }, or null */
  let incoming = null;
  /* a listing picked from the live search that Fynd holds no checked
     record of: usable only with the shopper's own measurements */
  let needsMeasures = false;
  /* the item's kind, once Find Fit knows it (assets/find-fit-item.js) */
  let itemType = null;
  const itemKind = () => itemType || (global.FindFitItem && global.FindFitItem.type ? global.FindFitItem.type() : null);
  /* the saved garment the shopper chose, or null for Fynd's own choice */
  let chosenKind = null;
  /* the comparison family of each kind and the kind's label (assets/fit-candidate.js), shared
     with the type labels on the summary, step 2 and the suggestions */
  const Candidate = global.FitCandidate;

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
  /* the kinds Find Fit compares for now — a garment kept as another keeps its own */
  const FIND_FIT_KINDS = ['hoodies', 'sweatshirts'].filter((k) => KINDS.includes(k));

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

    /* No hand entry: nothing on Find Fit asks for a measurement. The product picked carries the
       garment; what it says is kept in hidden fields — its brand, link and fit line, and the size
       pressed among its pills — read by apply() for an exact product Fynd holds approved garment
       measurements for, and by keepLabel() for anything else. The kind is asked (#ffr-type-field)
       only while a product is picked that doesn't say what it is. */
    const hidden = (id, value) => input(id, 'hidden', value === undefined || value === null ? '' : value);
    const product = a.product ? (a.product.url || a.product.name || '') : '';
    /* no favorite: that is the shopper's answer to "Do you own a … that fits you exactly how you like?",
       asked only on the fit profile page — Step 1 never asks it, so it never sets one */
    box.append(hidden('ffr-size', a.size || ''), hidden('ffr-brand', a.brand || ''), hidden('ffr-product', product),
      hidden('ffr-line', (g && g.line) || ''));
    /* the kind: from the garment kept, the item's own kind — otherwise the shopper's to choose, never assumed */
    const typeField = field('Is it a hoodie or a sweatshirt?', select('ffr-type', [['', 'Choose…']].concat(FIND_FIT_KINDS.concat(from && from.type && !FIND_FIT_KINDS.includes(from.type) ? [from.type] : []).map((k) => [k, cap(Schema.garmentOf(k).one)])),
      from ? from.type : (itemKind() && FIND_FIT_KINDS.includes(itemKind()) ? itemKind() : '')));
    typeField.id = 'ffr-type-field';
    typeField.hidden = true;
    box.append(typeField);

    /* the card's one action: the exact product and the size on its label, kept (useGarment) */
    const actions = el('div', 'ffr-actions ffr-use-row');
    actions.id = 'ffr-actions';
    const use = el('button', 'btn btn-primary ffr-use', 'Use this garment');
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
    /* Use shows only with something to use: a product picked */
    actions.hidden = !pick;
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
  let visitPick = (() => { try { const v = JSON.parse(global.sessionStorage.getItem(PICK_KEY) || 'null'); return v && (typeof v.url === 'string' || (v.named === true && typeof v.name === 'string')) ? v : null; } catch (err) { return null; } })();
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
    /* no default only when none was ever chosen (garments carried from the Pages copy into an empty
       closet): one that names a garment no longer held passes to the first, as before */
    const activeId = items.some((i) => i.id === v.activeId) ? v.activeId : (v.activeId === null ? null : (items[0] ? items[0].id : null));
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
  /* Every record Fynd holds (GET ?records=1), checked or not, asked for once it is needed and again
     only if it wasn't answered. Never the wardrobe anchors (?anchors=1): those are the approved
     records alone, so a product missing from them may well be one Fynd holds and lists sizes for */
  let recordList = null;
  /* The record of exactly this link: { sure: true, record } (null when Fynd holds none), or
     { sure: false } when the list wasn't answered. An id kept with the link must be that record's own */
  async function recordAt(url, recordId) {
    if (!recordList) {
      const sizing = global.Account && global.Account.sizing;
      let got = null;
      try { got = sizing && sizing.records ? await sizing.records() : null; } catch (err) { got = null; }
      if (!answered(got) || !Array.isArray(got.data.records)) return { sure: false, record: null };
      recordList = got.data.records.filter((r) => r && typeof r.id === 'string' && typeof r.url === 'string');
    }
    const record = recordList.find((r) => sameUrl(r.url, url)) || null;
    return { sure: true, record: record && recordId && record.id !== recordId ? null : record };
  }
  const recordSizes = (r) => {
    const list = r && Array.isArray(r.sizes) ? r.sizes.filter((x) => typeof x === 'string' && x) : [];
    return list.length ? list : null;
  };
  /* the sizes Fynd's data lists for one product, or null */
  async function sizesFor(product, brandId) {
    await anchorsReady;
    const record = anchors.find((x) => sameUrl(x.url, product.url));
    if (recordSizes(record)) return recordSizes(record);
    const sizing = global.Account && global.Account.sizing;
    if (brandId && product.code && sizing && sizing.detail) {
      const got = await sizing.detail(brandId, product.code);
      const list = got && got.ok && got.data && got.data.product && got.data.product.sizes && got.data.product.sizes.list;
      if (Array.isArray(list) && list.length) return list.filter((x) => typeof x === 'string' && x);
    }
    /* one of Fynd's records, named by its id: its own sizes, checked or not */
    const id = recordIdOf(product.recordId);
    return id ? recordSizes((await recordAt(product.url, id)).record) : null;
  }
  /* what Fynd's check (POST ?check=1) said of the product picked, kept as state with that exact
     product's link — { url, status, text } — apart from its size list and from what the card shows.
     A new pick clears it; it is only ever read back for the same link */
  let pickHeld = null;
  /* the product preview of the link pasted last (assets/product-preview.js, shared with step 2):
     { url, preview } — its card at once from the link, filled in when the server's metadata
     comes. Identity only: never a size, a measurement or a check */
  const Preview = global.FyndProductPreview || null;
  let linkPreview = null;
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
    /* a link pasted (useLink): its preview card goes on with the pick — identity only */
    const preview = linkPreview && product.previewFor && linkPreview.url === product.previewFor ? linkPreview.preview : null;
    /* the preview's brand is shown on the card only: the brand kept with the garment (keepLabel) is the server's */
    pick = { url: product.url, name: product.name || (preview && preview.title) || null, brand: brandName || null, brandId: brandId || null, code: product.code || null,
      recordId: recordIdOf(product.recordId), line: LINES.includes(product.line) ? product.line : null,
      category: KINDS.includes(product.category) ? product.category : null, imageUrl: imageUrl || (preview && preview.image) || null, sizes: null, guide, chosen: null, status: 'loading',
      preview, previewFor: preview ? product.previewFor : null, nameFrom: product.name ? 'check' : preview ? 'preview' : null };
    drawPick();
    let list = null;
    /* the sizes the record of this exact product lists, else Fynd's other data */
    const own = Array.isArray(product.sizes) && product.sizes.length && product.sizes.every((x) => typeof x === 'string' && x) ? product.sizes.slice() : null;
    try { list = own || await sizesFor(product, brandId); } catch (err) { list = null; }
    if (mine !== pickAsk || !pick || !sameUrl(pick.url, product.url)) return;
    pick.sizes = list;
    pick.status = list ? 'ready' : 'none';
    drawPick();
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
    const meta = [p.brand || (p.preview && p.preview.brand), p.code ? `Style ${p.code}` : null].filter(Boolean).join(' · ');
    if (meta) text.append(el('p', 'ffr-product-meta', meta));
    /* named without a link: said so, as step 2 says it of an item named */
    if (p.named) text.append(el('p', 'ffr-product-where ffr-product-named', 'Named by you — no product link'));
    /* a link pasted: where it is sold and its site, its page, and that Fynd hasn't verified it —
       the same fields and words as step 2's card for a link (FyndProductPreview) */
    if (p.preview && Preview) {
      head.dataset.preview = p.preview.previewSource;
      text.append(el('p', 'ffr-product-where', `at ${Preview.where(p.preview)}`));
      const line = el('p', 'ffr-product-trust');
      line.append(el('span', 'ffi-provenance', Preview.TRUST));
      if (/^https:\/\/[^\s"'<>]+$/i.test(p.preview.url)) {
        const a = el('a', 'guide-link ffr-product-store', 'View on store');
        a.href = p.preview.url;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        line.append(doc.createTextNode(' · '), a);
      }
      text.append(line);
    }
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
    const held = doc.getElementById('ffr-held');
    if (held) { held.hidden = true; held.replaceChildren(); delete held.dataset.status; }
    useSay('');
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
    /* the kind asked only for a product picked that doesn't say what it is */
    const typeField = doc.getElementById('ffr-type-field');
    if (typeField) typeField.hidden = !(pick && !pick.category);
    if (global.FindFitManual && global.FindFitManual.progress) global.FindFitManual.progress();
    syncUse();
    if (!pick) { wrap.hidden = true; wrap.replaceChildren(); return; }
    wrap.hidden = false;
    wrap.dataset.status = pick.status;
    const nodes = [productHeader(pick)];
    const step = el('section', 'ffr-step ffr-step-size');
    step.setAttribute('aria-labelledby', 'ffr-size-title');
    const title = el('h3', 'ffr-step-title', 'Which size is on its label?');
    title.id = 'ffr-size-title';
    step.append(title);
    if (pick.status === 'loading') step.append(el('p', 'ffr-hint', 'Finding its sizes…'));
    else {
      /* the sizes Fynd's data lists for it, only those a label can be kept as (keepable); with none
         listed, the label sizes the fit profile keeps — the shopper says which their label shows */
      const labels = pick.status === 'none' ? Schema.LETTER_SIZES : [...new Set(pick.sizes)].filter((label) => keepable(label));
      const list = el('div', 'ffr-sizes');
      list.setAttribute('role', 'group');
      list.setAttribute('aria-labelledby', 'ffr-size-title');
      const chosen = chosenForm(pick);
      labels.forEach((label) => {
        const form = keepable(label);
        const b = el('button', 'ffr-size-pill', label);
        b.type = 'button';
        b.dataset.size = label;
        b.setAttribute('aria-pressed', String(pick.chosen ? pick.chosen === label : chosen === form));
        b.addEventListener('click', () => chooseSize(form, b));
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
  /* Use only where there's something to use: a product picked */
  function syncUse() {
    const actions = doc.getElementById('ffr-actions');
    if (actions) actions.hidden = !pick;
    if (!pick) useSay('');
  }
  /* what Use has to say beside it (empty: nothing) */
  function useSay(text) {
    const n = doc.getElementById('ffr-use-note');
    if (!n) return;
    if (n.textContent !== text) n.textContent = text;
    n.hidden = !text;
  }
  /* Use this garment: the card's one action, for a product picked — nothing else can be used here.
     Only once Fynd's check of that exact product has answered, and with the size on its label
     chosen. Two states, kept apart:
       - the check says Fynd holds approved garment measurements of it (heldSay 'checked'): kept by
         apply, as before — a reference garment, usable() ok, compared garment to garment (compare=1);
       - anything else (a record not reviewed, a body-size chart only, a listing or link Fynd holds no
         record of): kept by its label alone (keepLabel) — the exact product, its record when it has
         one, and the size, never a measurement and never through apply's measured-garment checks.
     Either way the item step opens at once (commit): Use is the shopper's word that this is their
     garment, not a promise of a size. What a label supports is the server's to say in step 2
     (POST ?estimate=1); the brand's body-size guide never fills, or stands in for, a measurement. */
  let opening = false;
  function useGarment() {
    if (!pick) return;
    /* named without a link (useNamed): nothing for Fynd to check — kept by its label alone */
    if (pick.named) {
      useSay('');
      opening = true;
      try { keepNamed(); } finally { opening = false; }
      return;
    }
    const held = heldFor(pick.url);
    if (!held) {
      useSay('Fynd is still checking this product. Try again in a moment.');
      return;
    }
    useSay('');
    /* the check never answered: nothing is known of this product — nothing kept, and asked again */
    if (held.status === 'unknown') {
      useSay('Fynd couldn’t check this product just now. Try again in a moment.');
      askPick(pick.url, recordIdOf(pick.recordId));
      return;
    }
    opening = true;
    try {
      if (held.status === 'checked') apply();
      else keepLabel(held);
    } finally { opening = false; }
  }
  /* A product picked, kept by the size on its label only: { type, garment } in the fit profile's
     own shape, its anchor the brand, the size and the product's link — no measurements. Held to the profile's own validator (checked), then kept as any
     garment found and its size picked is (keepSaid). */
  function keepLabel(held) {
    const size = pick ? chosenForm(pick) : null;
    /* its sizes still on their way: nothing to choose from yet */
    if (!size && pick.status === 'loading') { useSay('Fynd is still finding this product’s sizes. Try again in a moment.'); return; }
    if (!size) { showErrors([{ id: 'ffr-size', message: 'Choose the size on its label.' }]); return; }
    const typeNow = (doc.getElementById('ffr-type') || {}).value || '';
    const type = pick.category || (KINDS.includes(typeNow) ? typeNow : null);
    if (!type) { showErrors([{ id: 'ffr-type', message: 'Choose whether it’s a hoodie or a sweatshirt.' }]); return; }
    const lineNow = (doc.getElementById('ffr-line') || {}).value || '';
    const line = pick.line || (['men', 'women', 'unisex'].includes(lineNow) ? lineNow : null);
    const said = { type, garment: { line, anchor: { brand: pick.brand || null, size, product: { url: pick.url } } } };
    if (!checked(said)) { showErrors([{ id: 'ffr-size', message: 'This garment can’t be kept as it is. Choose it again.' }]); return; }
    keepSaid(said, false, held);
  }

  /* ---------- Find your garment ---------- */

  let pickAsk = 0;
  let pickDone = Promise.resolve();
  function finder() {
    const wrap = el('div', 'ffr-find');
    /* the step's one question, said above its search box */
    const label = el('label', 'ffq-label ffr-search-label', 'Search a garment you own');
    label.htmlFor = 'ffr-search';
    const smart = el('div', 'ff-smart');
    const search = input('ffr-search', 'text', '', {
      placeholder: 'e.g. Uniqlo hoodie or Nike Club fleece', maxlength: '2000', autocomplete: 'off', spellcheck: 'false',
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
    /* Find & grab link, under Fynd's own matches in the same box: for words naming exactly one brand
       Fynd knows, that brand's own site (FyndBrandStores.shortcut — its search for the words as typed,
       or its home page, said as a visit); for any words, Google Shopping's search for them
       (FyndBrandStores.shoppingSearch). Links that open in a new tab: nothing is fetched by Fynd,
       nothing of the plan is spent, and no words typed here ever reach /api/search */
    const grab = el('div', 'ffq-live ffr-grab');
    grab.id = 'ffr-grab';
    grab.setAttribute('role', 'group');
    grab.setAttribute('aria-labelledby', 'ffr-grab-title');
    grab.hidden = true;
    const grabTitle = el('p', 'ffq-live-title');
    grabTitle.id = 'ffr-grab-title';
    grabTitle.append(el('span', 'ff-suggest-heading', 'Find & grab link'));
    const storeList = el('ul', 'ffq-rows ffq-brand');
    storeList.id = 'ffr-store';
    storeList.setAttribute('aria-label', 'The brand’s own store');
    storeList.hidden = true;
    const shopList = el('ul', 'ffq-rows ffq-shop');
    shopList.id = 'ffr-shop';
    shopList.setAttribute('aria-label', 'Search across stores');
    shopList.hidden = true;
    const grabNote = el('p', 'ffr-hint ffq-brand-note', 'Opens in a new tab and doesn’t use your plan’s live product searches. Copy the product’s link there, then come back to paste it.');
    grabNote.id = 'ffr-grab-note';
    grab.append(grabTitle, storeList, shopList, grabNote);
    /* Use the words without a link: the garment as the shopper named it, kept by the size on its label (useNamed) */
    const more = el('div', 'ffq-more ffr-more');
    more.id = 'ffr-more';
    more.setAttribute('role', 'group');
    more.setAttribute('aria-labelledby', 'ffr-more-title');
    more.hidden = true;
    const moreTitle = el('p', 'ffq-live-title ffr-more-title');
    moreTitle.id = 'ffr-more-title';
    moreTitle.append(el('span', 'ff-suggest-heading', 'Use without a link'));
    const anyway = el('button', 'link-btn ffq-anyway ffr-anyway');
    anyway.type = 'button';
    anyway.id = 'ffr-anyway';
    more.append(moreTitle, anyway);
    box.append(list, status, grab, more);
    smart.append(search, box);
    const row = el('div', 'ffr-find-row');
    row.append(smart);
    const hint = el('p', 'ffr-hint', 'Pick it from Fynd’s list as you type, or paste the product’s link.');
    hint.id = 'ffr-search-hint';
    /* Paste copied link: back from a launcher above (FyndClipReturn, shared with step 2) */
    const clip = el('div', 'ffq-clip ffr-clip');
    clip.id = 'ffr-clip';
    clip.setAttribute('role', 'group');
    clip.setAttribute('aria-label', 'The link you copied');
    clip.hidden = true;
    const clipGo = el('button', 'btn btn-secondary btn-sm ffq-clip-go', 'Paste copied link');
    clipGo.type = 'button';
    clipGo.id = 'ffr-clip-go';
    const clipClose = el('button', 'ffq-clip-close');
    clipClose.type = 'button';
    clipClose.id = 'ffr-clip-close';
    clipClose.setAttribute('aria-label', 'Dismiss Paste copied link');
    const x = el('span', null, '×');
    x.setAttribute('aria-hidden', 'true');
    clipClose.append(x);
    const clipSay = el('p', 'ffr-hint ffq-clip-status');
    clipSay.id = 'ffr-clip-status';
    clipSay.setAttribute('role', 'status');
    clipSay.setAttribute('aria-live', 'polite');
    clip.append(clipGo, clipClose, clipSay);
    const held = el('div', 'ffr-held');
    held.id = 'ffr-held';
    held.setAttribute('role', 'status');
    held.setAttribute('aria-live', 'polite');
    held.hidden = true;
    wrap.append(label, row, hint, clip, held);
    if (!global.FyndSuggest) { wrap.hidden = true; return wrap; }
    clipGo.addEventListener('click', () => { const r = clipFor(); if (r) r.paste(); });
    clipClose.addEventListener('click', hideClip);
    const suggest = global.FyndSuggest.attach({
      /* every product Fynd holds a record of, as well as its list and the checked records: each
         row its name, brand, category and line; what Fynd holds of it is said after the pick */
      input: search, box, list, status, idPrefix: 'ffr-suggest', anchors: true, casual: true, owned: true,
      /* Tab from the field to the box's own links and button keeps it open */
      within: smart,
      onPick: (f, size) => usePicked(f, size, search, held),
      drawn: () => drawGrab(search),
      say: {
        unavailable: 'Fynd’s catalog isn’t available right now.',
        empty: () => 'No match in Fynd’s catalog.',
        ready: (n) => `Fynd catalog · ${n} ${n === 1 ? 'match' : 'matches'}.`
      }
    });
    /* pressed, not clicked: focus stays in the field, so the box doesn't close before the press lands */
    [grab, more].forEach((n) => n.addEventListener('mousedown', (e) => e.preventDefault()));
    /* Escape on one of the box's own links or its button: the box closes, the words stay, focus back in the field */
    box.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); suggest.close(); search.focus(); } });
    /* a launcher opened: the box has done its part and closes (after the link is followed), so the pill
       under the field is in view on the way back */
    const launched = () => { const r = clipFor(); if (r) r.arm(); global.setTimeout(() => { suggest.close(); search.focus({ preventScroll: true }); }, 0); };
    [storeList, shopList].forEach((n) => {
      n.addEventListener('click', (e) => { if (e.target.closest && e.target.closest('a')) launched(); });
      n.addEventListener('auxclick', (e) => { if (e.button === 1 && e.target.closest && e.target.closest('a')) launched(); });
    });
    anyway.addEventListener('click', () => { suggest.close(); useNamed(search, held); });
    search.addEventListener('input', () => {
      pickAsk += 1;
      needsMeasures = false;
      held.hidden = true;
      /* a new search: what Fynd's check said of the last product no longer stands */
      pickHeld = null;
      /* a new search: the last garment's sizes no longer stand */
      pick = null;
      drawPick();
      pickedHow = null;
      /* the words emptied: no copied link offered for them */
      if (!search.value.trim()) hideClip();
      if (/^https?:\/\//i.test(search.value.trim())) { suggest.soon(''); drawGrab(search); return; }
      suggest.soon(search.value);
      drawGrab(search);
    });
    search.addEventListener('keydown', (e) => {
      /* a link: Fynd looks the product up itself */
      if (e.key === 'Enter' && /^https?:\/\//i.test(search.value.trim())) { e.preventDefault(); useLink(search.value.trim(), search, held); return; }
      if (suggest.key(e)) return;
      /* Enter with nothing on Fynd's list offered searches nothing: the box shows the ways on */
      if (e.key === 'Enter') e.preventDefault();
    });
    search.addEventListener('paste', () => global.setTimeout(() => { if (/^https?:\/\/\S+\.\S+/i.test(search.value.trim())) useLink(search.value.trim(), search, held); }, 0));
    return wrap;
  }

  /* ---------- Find & grab link, Paste copied link, Use … without a link ----------
     Step 2's zero-cost discovery for the garment owned, through the same builders
     (assets/brand-stores.js) and the same clipboard return (FyndClipReturn,
     assets/find-fit-search.js): a link the shopper copies on the store's site comes
     back through this step's own useLink, never step 2's item lookup. Both modules
     load after this one, so they are read when used. */
  const collapse = (t) => String(t || '').replace(/\s+/g, ' ').trim();
  const linkish = (t) => /^https?:\/\//i.test(String(t || '').trim());
  let clipR = null;
  function clipFor() {
    if (clipR || !global.FyndClipReturn) return clipR;
    const search = () => doc.getElementById('ffr-search');
    clipR = global.FyndClipReturn.create({
      nodes: () => ({ pill: doc.getElementById('ffr-clip'), go: doc.getElementById('ffr-clip-go'), status: doc.getElementById('ffr-clip-status') }),
      /* the clipboard's product link (already read as one), into this step's own link lookup and preview */
      take: (text) => {
        const link = global.FyndClipReturn.readLink(text);
        const s = search();
        const held = doc.getElementById('ffr-held');
        if (!link || link.home || !s || !held) return;
        s.value = link.url;
        useLink(link.url, s, held);
      },
      focusBack: () => { const s = search(); if (s) s.focus({ preventScroll: true }); }
    });
    return clipR;
  }
  function hideClip() { if (clipR) clipR.hide(); else { const c = doc.getElementById('ffr-clip'); if (c) c.hidden = true; } }
  /* one launcher row: a link drawn like a catalog row, its ↗ where a row's chevron is */
  function launcherRow(cut, label, from, src) {
    const li = el('li', 'ffq-row-item');
    li.dataset.from = from;
    const a = el('a', `ffq-row ffq-store${from === 'shopping' ? ' ffq-shopping' : ''}`);
    a.href = cut.url;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.dataset.kind = cut.kind;
    const media = el('span', 'ff-suggest-media');
    media.setAttribute('aria-hidden', 'true');
    media.dataset.media = 'outline';
    if (global.FyndSuggest && global.FyndSuggest.outline) media.append(global.FyndSuggest.outline());
    const head = el('span', 'ff-suggest-head');
    head.append(el('span', 'ff-suggest-name', label));
    const meta = el('span', 'ff-suggest-meta');
    meta.append(el('span', 'ffq-row-site', cut.site || ''), doc.createTextNode(' '), el('span', 'ffq-row-src', src));
    const body = el('span', 'ff-suggest-body');
    body.append(head, meta);
    const out = el('span', 'ffq-store-out', '↗');
    out.setAttribute('aria-hidden', 'true');
    a.append(media, body, out);
    a.setAttribute('aria-label', `${label} — ${cut.site}, ${src.toLowerCase()} (opens in a new tab)`);
    li.append(a);
    return li;
  }
  function setRow(list, cut, label, from, src) {
    if (!list) return;
    if (!cut) { list.replaceChildren(); delete list.dataset.url; list.hidden = true; return; }
    if (list.dataset.url !== cut.url) {
      list.replaceChildren(launcherRow(cut, label, from, src));
      list.dataset.url = cut.url;
    }
    list.hidden = false;
  }
  /* Find & grab link and Use … without a link for the words in the field: for two characters or more
     that aren't a link, with no garment picked. One brand recognized (never two, never an everyday word
     taken for a brand: FyndBrandStores.recognize) gets its own site; any words get Google Shopping */
  function drawGrab(search) {
    const grab = doc.getElementById('ffr-grab');
    const more = doc.getElementById('ffr-more');
    if (!grab || !more) return;
    const B = global.FyndBrandStores || null;
    const text = collapse(search.value);
    const usable = !pick && text.length >= 2 && !linkish(text);
    const seen = usable && B ? B.recognize(text) : null;
    const cut = seen && seen.state === 'one' ? B.shortcut(seen.brand, text) : null;
    const storeLabel = cut ? (cut.kind === 'search' ? `Find “${text}” on ${seen.brand.name}` : cut.label) : '';
    /* no confirmed site search: Google's search of the brand's own domain, said as Google's
       (FyndBrandStores.shortcut, 'site') */
    setRow(doc.getElementById('ffr-store'), cut, storeLabel, 'brand', cut && cut.kind === 'site' ? 'Via Google' : 'Official store');
    const shop = usable && B ? B.shoppingSearch(text) : null;
    setRow(doc.getElementById('ffr-shop'), shop, `Find “${text}” across all stores`, 'shopping', 'Google Shopping');
    grab.hidden = !shop;
    more.hidden = !usable;
    const anyway = doc.getElementById('ffr-anyway');
    if (anyway && usable) anyway.replaceChildren(el('span', 'ffq-say', `Use “${text}” without a link`));
  }

  /* Use … without a link: the garment exactly as the shopper named it (spaces collapsed), picked like
     any product with the label sizes to choose from and its kind asked — no link, no brand (never read
     from the words), no record and no measurement. Kept by the size on its label alone (keepNamed);
     its name is what the shopper called it, never evidence of a size: the server's estimate for it can
     only say it has no product link, and it is never a reference garment */
  const NAMED_SAID = 'Named by you — Fynd hasn’t identified this product. It’s kept by the size on its label; Fynd holds no measurements for it.';
  function useNamed(search, held) {
    const said = collapse(search.value);
    if (said.length < 2 || linkish(said)) return;
    pickAsk += 1;
    needsMeasures = false;
    linkPreview = null;
    hideClip();
    ['ffr-product', 'ffr-brand', 'ffr-size'].forEach((id) => { const n = doc.getElementById(id); if (n) n.value = ''; });
    /* the kind is the shopper's to choose (its question is shown): only offered from their own words */
    const typeField = doc.getElementById('ffr-type');
    const guess = kindFromName(said);
    if (typeField && guess && [...typeField.options].some((o) => o.value === guess)) typeField.value = guess;
    pickedHow = 'search';
    pick = { url: null, name: said, named: true, brand: null, brandId: null, code: null, recordId: null, line: null, category: null, imageUrl: null,
      sizes: null, guide: null, chosen: null, status: 'none', preview: null, previewFor: null, nameFrom: 'shopper' };
    pickHeld = { url: null, status: 'named', text: NAMED_SAID, record: false };
    held.dataset.status = 'named';
    held.replaceChildren(el('p', null, NAMED_SAID));
    held.hidden = false;
    drawPick();
  }
  /* The garment named without a link, in the fit profile's own shape for its type: where the type keeps
     a product (GARMENTS' `favorite`), the shopper's words as anchor.product.name and nothing else of a
     product; where the type is a named one (`named`: Other), the words as its name; any other type keeps
     only its label's size. Brand null (never inferred), no measurements. `favorite` — the shopper's answer
     to "Do you own a … that fits you exactly how you like?" (perfect, close or none), which the engine
     reads (its wording, and "close" lowers its reliability) — is never set: naming a garment answers
     nothing, so it stays unanswered (null), as the schema allows. The schema's own validator (checked,
     through normaliseGuide) decides whether it can be kept */
  function namedGarment(type, said, size, line) {
    const g = Schema.garmentOf(type);
    const name = collapse(said);
    if (!g || !name) return null;
    const anchor = { brand: null, size: size || null };
    if (g.favorite) anchor.product = { name };
    const garment = { line: line || null, anchor };
    if (g.named) garment.name = name;
    return { type, garment };
  }
  function keepNamed() {
    const size = chosenForm(pick);
    if (!size) { showErrors([{ id: 'ffr-size', message: 'Choose the size on its label.' }]); return; }
    const typeNow = (doc.getElementById('ffr-type') || {}).value || '';
    const type = KINDS.includes(typeNow) ? typeNow : null;
    if (!type) { showErrors([{ id: 'ffr-type', message: 'Choose whether it’s a hoodie or a sweatshirt.' }]); return; }
    const lineNow = (doc.getElementById('ffr-line') || {}).value || '';
    /* no favorite answer: the shopper gave none */
    const said = namedGarment(type, pick.name, size, ['men', 'women', 'unisex'].includes(lineNow) ? lineNow : null);
    if (!said || !checked(said)) { showErrors([{ id: 'ffr-size', message: 'This garment can’t be kept as it is. Choose it again.' }]); return; }
    keepSaid(said, false, { status: 'named', text: NAMED_SAID, record: false });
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
    /* the product's card at once, from the link alone (FyndProductPreview.fromUrl, as step 2's):
       its name from the address, its retailer and site, no brand unless one is established — and
       its metadata asked for once (?preview=, read only where page-access.js permits), filled in
       when it comes unless another link or pick came since. Nothing here is compared */
    const pv = Preview ? Preview.fromUrl(url) : null;
    linkPreview = pv ? { url, preview: pv } : null;
    if (pv) {
      pick = { url, name: pv.title, brand: null, brandId: null, code: null, recordId: null, line: null, category: null, imageUrl: null,
        sizes: null, guide: null, chosen: null, status: 'loading', preview: pv, previewFor: url, nameFrom: 'preview' };
      drawPick();
      Preview.request(url, sizing && sizing.preview).then((more) => {
        if (!more || !linkPreview || linkPreview.url !== url) return;
        linkPreview = { url, preview: Preview.merge(linkPreview.preview, more) };
        if (!pick || pick.previewFor !== url) return;
        const p = linkPreview.preview;
        pick.preview = p;
        if (pick.nameFrom === 'preview') pick.name = p.title;
        if (!pick.imageUrl && p.image) pick.imageUrl = p.image;
        drawPick();
      });
    }
    const got = sizing && sizing.check ? await sizing.check({ url }, null) : null;
    if (mine !== pickAsk) return;
    const t = got && got.ok && got.data && got.data.check && got.data.check.target;
    if (!t || t.status === 'invalid-url' || t.status === 'blocked-address') {
      /* not a page Fynd takes: no card for it */
      if (pick && pick.previewFor === url) { pick = null; linkPreview = null; drawPick(); }
      held.dataset.status = 'none';
      held.replaceChildren(el('p', null, 'That doesn’t look like a product page’s address.'));
      return;
    }
    if (t.status === 'record') {
      pickedHow = 'link';
      await usePicked({ brand: { id: null, name: t.brand }, product: { name: t.name, url: t.url, category: t.category, line: t.line, code: null } }, null, search, held, got);
      return;
    }
    /* not a product Fynd knows: picked as the exact product all the same, its size the shopper's
       to choose from the label sizes — kept by its label alone (keepLabel), never measured */
    pickedHow = 'link';
    await pickUnknown({ url: t.url || url, name: t.name || null, brand: t.brand || null, category: t.category || null, line: t.line || null, previewFor: url },
      `Fynd holds no sizing record for this product${t.brand ? ` from ${t.brand}` : ''} yet.`, 'none', search, held);
  }
  /* A product Fynd holds no record of (a link or a listing): the same pick as any — its header,
     the label sizes, Use — with Fynd's answer kept beside it (record: false). Nothing about its
     measurements is known or asked for: step 2 can only say no size is available for it. */
  async function pickUnknown(p, said, status, search, held) {
    const set = (id, value) => { const n = doc.getElementById(id); if (n) n.value = value === null || value === undefined ? '' : value; };
    const kind = KINDS.includes(p.category) ? p.category : kindFromName(p.name);
    set('ffr-product', p.url);
    set('ffr-brand', p.brand);
    set('ffr-size', '');
    if (KINDS.includes(kind)) set('ffr-type', kind);
    const shown = p.previewFor && linkPreview && linkPreview.url === p.previewFor ? linkPreview.preview : null;
    search.value = [p.brand, p.name || (shown && shown.title)].filter(Boolean).join(' · ') || p.url;
    held.dataset.status = status;
    held.replaceChildren(el('p', null, said));
    held.hidden = false;
    pickHeld = { url: p.url, status, text: said, record: false };
    pickDone = startPick({ url: p.url, name: p.name || null, category: kind, line: p.line, imageUrl: p.imageUrl, sizes: null, guide: null, previewFor: p.previewFor || null }, p.brand || null, null);
    await pickDone;
  }

  /* a match picked: the fields filled from what the server listed, then the server asked what it holds */
  async function usePicked(f, size, search, held, already) {
    if (!already) pickedHow = 'search';
    pickHeld = null;
    needsMeasures = false;
    const set = (id, value) => { const n = doc.getElementById(id); if (n && value !== null && value !== undefined) n.value = value; };
    if (KINDS.includes(f.product.category)) set('ffr-type', f.product.category);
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
    return { type, garment: { line: v('ffr-line') || null, anchor } };
  }

  const FIELD_IDS = { brand: 'ffr-brand', size: 'ffr-size', 'product.name': 'ffr-product', 'product.url': 'ffr-product', 'measurements.unit': 'ffr-unit', construction: 'ffr-construction' };
  Schema.GARMENT_MEASURE_KEYS.forEach((k) => { FIELD_IDS[`measurements.${k}`] = `ffr-m-${k}`; });
  function showErrors(list) {
    root.querySelectorAll('.ffr-error').forEach((n) => { n.textContent = ''; n.classList.remove('show'); });
    root.querySelectorAll('[aria-invalid]').forEach((n) => n.removeAttribute('aria-invalid'));
    let first = null;
    list.forEach(({ id, message }) => {
      /* the size: said under its buttons, the first focused */
      const pill = id === 'ffr-size' ? doc.querySelector('#ffr-pick .ffr-size-pill:not([disabled])') : null;
      const pillsErr = pill && doc.getElementById('ffr-sizes-error');
      if (pillsErr) {
        if (!pillsErr.textContent) { pillsErr.textContent = message; pillsErr.classList.add('show'); }
        if (!first) first = pill;
        return;
      }
      const target = doc.getElementById(id);
      /* a field the shopper can't see (a hidden value of the product picked): said beside Use */
      if (!target || target.type === 'hidden') { useSay(message); return; }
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
    /* only an exact product Fynd holds approved garment measurements for comes here: anything else
       is kept by its label (keepLabel), never as a measured garment */
    if (needsMeasures && !a2.measurements) {
      missing.push({ id: 'ffr-size', message: 'This product can’t be used that way. Choose it again.' });
    }
    /* measurements of its own need nothing else; a product needs the size on its
       label; with neither, the brand and size are all Fynd has to go on */
    if (!a2.measurements) {
      if (!a2.size) missing.push({ id: 'ffr-size', message: 'Choose the size on its label.' });
      if (!a2.brand && !a2.product) missing.push({ id: 'ffr-search', message: 'Find the garment you own above.' });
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
      : heldNow ? Object.assign({ url: (kept && kept.url) || null, name: (kept && kept.name) || null, brand: said.garment.anchor.brand || null, sizes: null, held: heldNow, recordId: null },
        /* named without a link: the shopper's words, kept beside the garment for its card (never a product found) */
        heldNow.status === 'named' ? { named: true } : {}) : null;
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
    /* a garment newly kept from the search starts with its Manage panel closed; a closet switch
       (quiet) keeps it as the shopper left it */
    if (!quiet) manageOpen = false;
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
     sizesFor (its brand's product page, else the record of its exact link),
     and whether that is the server's own answer: { sure: true, sizes } or
     { sure: false } when neither could be asked. */
  async function listedSizes(item) {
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
    /* any other: the record of its exact link. The records' list, answered without it, is the answer */
    const held = await recordAt(item.url, item.recordId);
    return held.sure ? { sure: true, sizes: recordSizes(held.record) } : { sure: false };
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
    /* no size list at all is not the same as a list without this size: each is said as it is */
    if (!sizes) return { ok: false, reason: 'not-listed', text: 'Fynd holds no size list for this exact garment, so the size you saved can’t be checked. Update it or remove it.' };
    if (!sizes.some((l) => keepable(l) === item.size)) return { ok: false, reason: 'size-missing', text: `Size ${item.size} isn’t listed for this garment any more. Update it with the size you own, or remove it.` };
    const value = checked({ type: item.type, garment: { line: item.line || null, anchor: { brand: item.brand || null, size: item.size, product: { url: item.url } } } });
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
  /* Garments marked for a size "not listed … any more" by the check that once read the approved records
     alone: asked about again, once a page. The mark goes only when the server confirms the exact
     product and that very size; anything else — and a request that fails — leaves the item as it was.
     Nothing but the mark changes: the product, size, default and the garment in use stay the shopper's */
  const SIZE_MARK = /^Size \S+ isn’t listed for this garment any more\./;
  let rechecked = false;
  async function recheckMarked() {
    if (rechecked) return;
    rechecked = true;
    const marked = currentCloset().items.filter((i) => i.status === 'needs-update' && SIZE_MARK.test(i.problem || '') && i.id !== checkingId);
    for (const item of marked) {
      const r = await validateItem(item);
      if (!r.ok) continue;
      const c = currentCloset();
      const it = c.items.find((i) => i.id === item.id);
      /* removed, changed or already seen to since it was asked about: left alone */
      if (!it || it.status !== 'needs-update' || !sameGarment(it, item)) continue;
      Object.assign(it, { status: 'ok', problem: null, validatedAt: new Date().toISOString() });
      writeCloset(c);
      if (closetNote && closetNote.id === it.id) closetNote = null;
      if (root.dataset.state === 'saved' || root.dataset.state === 'error') continue;
      drawCloset();
      const said = root.querySelector('.ff-ref-attention');
      const now = needsUpdateNote();
      if (said && now) said.replaceWith(now); else if (said) said.remove();
    }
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
    prefill = { type: item.type, garment: { line: item.line || null, anchor: { brand: item.brand, size: null, product: { url: item.url } } } };
    pick = null;
    redraw();
    closetTarget = replaceTarget(item);
    const search = doc.getElementById('ffr-search');
    const held = doc.getElementById('ffr-held');
    if (search && held) {
      pickedHow = 'search';
      usePicked({ brand: { id: item.brandId || null, name: item.brand || '' }, product: { name: item.name, url: item.url, category: item.type, line: item.line, code: item.code, recordId: item.recordId } }, null, search, held);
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
      use.dataset.fkey = `use:${item.id}`;
      use.addEventListener('click', () => useItem(item.id, 'switch'));
      const tools = el('span', 'ff-closet-tools');
      if (item.status === 'needs-update') {
        const upd = el('button', 'link-btn ff-closet-update', 'Update');
        upd.type = 'button';
        upd.setAttribute('aria-label', `Update ${garmentLabel(item)}, size ${item.size}`);
        upd.dataset.fkey = `update:${item.id}`;
        upd.addEventListener('click', () => updateItem(item.id));
        tools.append(upd);
      }
      const rm = el('button', 'link-btn ff-closet-remove', 'Remove');
      rm.type = 'button';
      rm.setAttribute('aria-label', `Remove ${garmentLabel(item)}, size ${item.size}, from your closet`);
      rm.dataset.fkey = `remove:${item.id}`;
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
      add.dataset.fkey = 'add';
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
    const key = focusKey();
    const panel = doc.getElementById('ff-ref-panel');
    if (old && next) old.replaceWith(next);
    else if (old) old.remove();
    else if (next && panel && root.contains(panel)) panel.append(next);
    else if (next && root.dataset.state !== 'saved' && root.dataset.state !== 'error') root.prepend(next);
    refocus(key);
  }
  /* a redraw keeps the shopper's place: the control focused before it (data-fkey) is focused again
     when it is drawn again and can be reached; otherwise the panel's own toggle, while it is open */
  function focusKey() {
    const a = doc.activeElement;
    return a && a !== doc.body && root.contains(a) && a.dataset && a.dataset.fkey ? a.dataset.fkey : null;
  }
  function refocus(key) {
    if (!key) return;
    const a = doc.activeElement;
    if (a && a !== doc.body && root.contains(a)) return;
    if (a && a !== doc.body && !root.contains(a) && doc.contains(a)) return;
    const reachable = (n) => n && !n.closest('[hidden]');
    const again = [...root.querySelectorAll('[data-fkey]')].find((n) => n.dataset.fkey === key);
    const toggle = doc.getElementById('ff-ref-manage');
    const target = reachable(again) ? again : manageOpen && reachable(toggle) ? toggle : null;
    if (target) target.focus({ preventScroll: true });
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

  /* a garment kept with no measurements: said plainly, with nothing asked of the shopper */
  function missingDimensions(hasProduct) {
    return hasProduct ? 'Kept by the size on its label.' : 'Kept by the size on its label. Change it to pick the exact product.';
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

  /* the garment's kind beside its name — "Hoodie" — from the kind it is kept as; nothing when unknown */
  function appendTypePill(line, kind) {
    const label = Candidate.TYPE_LABELS[kind];
    if (!label) return;
    const pill = el('span', 'ff-type-pill', label);
    pill.dataset.type = kind;
    line.append(doc.createTextNode(' '), pill);
  }
  /* a garment's name for one line: the brand once, not over a name that already starts with it ("Nike Club") */
  const shortName = (brand, name) => {
    const b = brand && !(name && name.toLowerCase().startsWith(brand.toLowerCase())) ? brand : null;
    return [b, name].filter(Boolean).join(' ');
  };
  /* The Manage panel under the one summary line: closed by default, its state kept across redraws
     (a Set as default or a switch redraws the section) and closed again with Escape or its toggle,
     focus going back to the toggle. A closed panel is hidden, so nothing in it can be tabbed to.
     Its open state (manageOpen) is declared with the section's other state, above. */
  function manageToggle(words, label) {
    const b = el('button', 'link-btn ff-ref-manage', words);
    b.type = 'button';
    b.id = 'ff-ref-manage';
    b.dataset.fkey = 'manage';
    b.setAttribute('aria-expanded', String(manageOpen));
    b.setAttribute('aria-controls', 'ff-ref-panel');
    b.setAttribute('aria-label', label);
    b.addEventListener('click', () => {
      manageOpen = !manageOpen;
      const panel = doc.getElementById('ff-ref-panel');
      if (panel) panel.hidden = !manageOpen;
      b.setAttribute('aria-expanded', String(manageOpen));
    });
    return b;
  }
  function managePanel(label) {
    const panel = el('div', 'ff-ref-panel');
    panel.id = 'ff-ref-panel';
    panel.setAttribute('role', 'group');
    panel.setAttribute('aria-label', label);
    panel.hidden = !manageOpen;
    panel.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      manageOpen = false;
      panel.hidden = true;
      const t = doc.getElementById('ff-ref-manage');
      if (t) { t.setAttribute('aria-expanded', 'false'); t.focus(); }
    });
    return panel;
  }
  /* how many closet garments, other than the one in use, need an update: said beside Change, never hidden */
  function needsUpdateNote() {
    const now = inUseItem();
    const n = closet ? closet.items.filter((i) => i.status === 'needs-update' && !(now && now.id === i.id)).length : 0;
    if (!n) return null;
    const p = el('span', 'ff-ref-attention', n === 1 ? '1 saved garment needs an update' : `${n} saved garments need an update`);
    return p;
  }

  /* The garment kept, as one compact line — "Your garment: Nike Club · Size M" — with Change, which
     opens everything else about it: what Fynd holds for it, changing it or its size, Set as default,
     Remove, whether it is remembered on this device or kept for this visit, and the closet (each
     garment one click to use, Needs update with its Update, Remove, Add another). No checkmark:
     choosing a garment checks nothing. Whether it can be the reference is said once, under the
     section (#ff-ref-need, assets/find-fit-manual.js), only when it can't. */
  function visitCard(value) {
    const g = Schema.garmentOf(value.type);
    const a = value.garment.anchor;
    const said = Schema.describeFavorite(value.garment) || {};
    const card = el('div', 'ff-ref ff-ref--visit ff-ref-summary');
    card.dataset.kind = value.type;
    /* found by search: the product's own name and the size picked */
    const named = visitPick && a.product && a.product.url && sameUrl(visitPick.url, a.product.url) && visitPick.name ? visitPick : null;
    /* named without a link: the shopper's own words for it */
    const typed = !named && namedVisit({ source: 'visit', garment: value.garment }) ? visitPick : null;
    const item = inUseItem();
    const remembered = Boolean(named && item);
    card.dataset.remembered = String(remembered);
    const top = el('div', 'ff-ref-top');
    const line = el('p', 'ff-ref-name');
    line.append(el('span', 'ff-ref-lead', 'Your garment: '));
    const garmentName = named ? shortName(named.brand || a.brand, named.name) : typed ? typed.name : (a.brand ? `${a.brand} ${g.one}` : `Your ${g.one}`);
    line.append(el('strong', 'ff-ref-garment', garmentName));
    const sizeWords = [a.size ? `Size ${a.size}` : null, value.garment.line ? LINE_WORDS[value.garment.line] : null].filter(Boolean).join(' · ');
    if (sizeWords) line.append(el('span', 'ff-ref-size', ` · ${sizeWords}`));
    /* its kind, as a label beside the name: "Hoodie" */
    appendTypePill(line, value.type);
    const tools = el('span', 'ff-ref-tools');
    const attention = needsUpdateNote();
    if (attention) tools.append(attention);
    tools.append(manageToggle('Change', 'Change or manage your garment'));
    top.append(line, tools);
    card.append(top);

    const panel = managePanel('Manage your garment');
    /* what Fynd holds for it, in the server's words from its check — warnings kept */
    if (named) {
      if (named.held && named.held.text) {
        const heldLine = el('p', 'ff-ref-detail ff-ref-held', named.held.text);
        heldLine.dataset.status = named.held.status;
        panel.append(heldLine);
      } else panel.append(el('p', 'ff-ref-detail', missingDimensions(true)));
    } else if (typed && typed.held && typed.held.text) {
      const heldLine = el('p', 'ff-ref-detail ff-ref-held', typed.held.text);
      heldLine.dataset.status = typed.held.status;
      panel.append(heldLine);
    } else {
      if (said.product) panel.append(el('p', 'ff-ref-detail', said.product));
      panel.append(el('p', 'ff-ref-detail', said.measurements ? `Measured: ${said.measurements}` : missingDimensions(Boolean(said.product))));
    }
    panel.append(el('p', 'ff-ref-status', remembered ? 'Remembered on this device. Not saved to an account.'
      : named && closet && closet.items.length >= CLOSET_MAX ? 'Compared once: not saved to your closet.' : 'Kept for this visit. Not saved to an account.'));
    const actions = el('div', 'ff-ref-actions');
    const edit = el('button', 'link-btn ff-ref-edit', 'Change garment or size');
    edit.type = 'button';
    edit.dataset.fkey = 'edit';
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
    actions.append(edit);
    if (remembered && closet && closet.activeId !== item.id) {
      const def = el('button', 'link-btn ff-ref-default', 'Set as default');
      def.type = 'button';
      def.dataset.fkey = 'default';
      def.setAttribute('aria-label', 'Use this garment first on your next visit');
      def.addEventListener('click', () => setDefault(item.id));
      actions.append(def);
    } else if (remembered) actions.append(el('span', 'ff-ref-default-mark', 'Your default garment'));
    const remove = el('button', 'link-btn ff-ref-remove', 'Remove');
    remove.type = 'button';
    remove.dataset.fkey = 'remove-visit';
    remove.setAttribute('aria-label', remembered ? 'Remove your garment from your closet' : 'Remove your garment');
    remove.addEventListener('click', () => {
      /* a closet garment: out of the closet, and the default (or the first that holds) used next */
      if (remembered) { removeItem(item.id); return; }
      keep(null, 'shopper'); keepPick(null); pick = null; redraw(); const f = doc.getElementById('ffr-search') || doc.getElementById('ffr-brand'); if (f) f.focus();
    });
    actions.append(remove);
    panel.append(actions);
    /* the closet itself, with Add another: inside the panel, never a second card beside the summary */
    const shelf = closetBox();
    if (shelf) panel.append(shelf);
    card.append(panel);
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
    const key = focusKey();
    /* a garment in use: one summary line, the closet inside its Manage panel. Otherwise the shopper
       is choosing: the closet stays in view above the search, its garments one click to use */
    const summary = Boolean(visit && !editing && !adding && !pendingFull);
    const shelf = summary ? null : closetBox();
    if (shelf) nodes.push(shelf);
    if (pendingFull) nodes.push(fullPrompt());
    else if (adding) nodes.push(form(null));
    else if (summary) nodes.push(visitCard(visit));
    else if (editing) nodes.push(form(prefill || visit));
    else nodes.push(form(prefill));
    root.dataset.locked = 'false';
    drawAccount(signedIn ? 'none' : 'signed-out');
    root.replaceChildren(...nodes);
    refocus(key);
    root.dataset.state = signedIn ? 'none' : 'signed-out';
    root.dataset.visit = visit ? 'set' : 'empty';
    /* the garment found and its sizes, drawn with the form (and the anchors with them) */
    drawPick();
    drawAnchors();
    drawIncoming();
    drawCarry();
  }

  /* the saved garment Fynd would choose for the item: the same kind, else one of its family (any top for a top,
     as the engine chooses: FitCandidate.familyOf) — never one of another family */
  function autoKind(profile) {
    const kinds = savedKinds(profile || lastProfile || {});
    const want = itemKind();
    if (!want) return kinds[0] || null;
    return kinds.find((k) => k === want) || kinds.find((k) => Candidate.familyOf(k) === Candidate.familyOf(want)) || null;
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
    const other = Boolean(want) && Candidate.otherFamily(want, kind);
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
      radio.dataset.fkey = `saved:${kind}`;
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
    /* one summary line for the saved garment Fynd uses, with Change opening the rest: each saved
       garment (a choice when there are several), its Change on the fit profile, and Add another */
    const key = focusKey();
    const kind = chosen();
    const summary = el('div', 'ff-ref-summary ff-ref-summary--saved');
    const top = el('div', 'ff-ref-top');
    const line = el('p', 'ff-ref-name');
    let status = null;
    if (kind) {
      const entry = profile.garments[kind];
      const a = entry.anchor || {};
      const product = a.product && typeof a.product.name === 'string' ? a.product.name : null;
      const name = shortName(a.brand || null, product) || (a.brand ? `${a.brand} ${Schema.garmentOf(kind).one}` : `Your ${Schema.garmentOf(kind).one}`);
      line.append(el('span', 'ff-ref-lead', 'Your garment: '), el('strong', 'ff-ref-garment', name));
      const sizeWords = [a.size ? `Size ${a.size}` : null, entry.line ? LINE_WORDS[entry.line] : null].filter(Boolean).join(' · ');
      if (sizeWords) line.append(el('span', 'ff-ref-size', ` · ${sizeWords}`));
      /* its kind, as a label beside the name: "Hoodie" */
      appendTypePill(line, kind);
      summary.dataset.kind = kind;
      /* one concise status, only when this garment can't be compared yet */
      const readiness = Schema.readiness(profile, kind);
      if (readiness.level !== 'compare') status = el('p', 'ff-ref-need-saved', readiness.improve[0] || readiness.label);
    } else {
      const want = itemKind();
      line.append(el('span', 'ff-ref-lead', want ? `None of your saved garments is a ${Schema.garmentOf(want).one} or its kind.` : 'Your saved garments'));
    }
    const tools = el('span', 'ff-ref-tools');
    tools.append(manageToggle('Change', 'Change or manage your saved garments'));
    top.append(line, tools);
    summary.append(top);
    if (status) summary.append(status);
    const panel = managePanel('Your saved garments');
    panel.append(list, ...(listed.length > 1 ? [note] : []), ...(missing.length ? [more] : []));
    summary.append(panel);
    root.replaceChildren(summary);
    refocus(key);
    drawAccount('saved');
    root.dataset.state = 'saved';
    root.dataset.locked = 'false';
    root.dataset.visit = visit ? 'set' : 'empty';
    drawAnchors();
    drawIncoming();
    drawCarry();
  }

  /* ---------- Popular Wardrobe Anchors ---------- */

  const anchorsBox = doc.getElementById('ff-anchors');
  const anchorList = anchorsBox && anchorsBox.querySelector('.ff-anchor-list');
  let anchors = [];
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
    if (anchorsBox) anchorsBox.dataset.state = 'ready';
    drawAnchors();
  }
  /* one picked: the form, filled with what the record says — the size on
     its label is the shopper's to choose */
  function useAnchor(a) {
    const line = ['men', 'women', 'unisex'].includes(a.line) ? a.line : null;
    prefill = { type: a.category, garment: { line, anchor: { brand: a.brand, size: null, product: { url: a.url } } } };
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
  /* whether who is signed in, and their fit profile, are known as this page now stands: false while
     they are being read (again), 'error' when the profile couldn't be read. A carried garment is
     offered only once this is true (drawCarry), so no answer still on its way can change what it meant */
  let accountKnown = false;
  async function refresh() {
    const ask = ++asked;
    const account = global.Account;
    signedIn = false;
    savedInUse = false;
    lastProfile = null;
    accountKnown = false;
    drawCarry();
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
    if (!signedIn) { accountKnown = true; unsavedState(); changed(); if (!visit) restoreSaved(); recheckMarked(); return; }
    const got = await account.fitProfile.read();
    if (ask !== asked) return;
    if (!got.ok) { accountKnown = 'error'; unavailable(); return; }
    /* the server keeps and returns the profile in its current shape */
    lastProfile = (got.data && got.data.profile) || Schema.empty();
    savedInUse = savedKinds(lastProfile).length > 0;
    accountKnown = true;
    redraw();
    changed();
    /* the fit profile's own garments come first: the device's memory only when there are none */
    if (!savedInUse && !visit) restoreSaved();
    if (!savedInUse) recheckMarked();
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
  /* A garment kept by its label alone: an exact product (one of Fynd's own records, or a link or
     listing it holds none of) and the size on its label, with no measurement of the shopper's. Its
     own state, apart from usable() above — never a reference garment, never ok there: it may open
     the item step (canAdvanceToStep2), where only the server can say what its label supports
     (POST ?estimate=1, through its exact record), or the garment comparison when Fynd holds
     approved garment measurements of it (usable ok). { type, source, url, record, recordId, brand,
     name, size, line } or null — null while Fynd's check of it is still on its way. */
  function labelReference() {
    const c = global.FindFitReference && global.FindFitReference.choice();
    if (!c || !c.garment || !c.garment.anchor) return null;
    const a = c.garment.anchor;
    if (measuredDims(a).length || !a.size) return null;
    const url = a.product && a.product.url;
    /* named without a link this visit (Use … without a link): kept by its label, no record, no link —
       step 2 opens, where the server's estimate can only say it has no product link */
    if (!url && namedVisit(c)) {
      return { type: c.type, source: c.source, url: null, record: false, recordId: null, brand: a.brand || null, name: a.product.name, size: a.size, line: c.garment.line || null, named: true };
    }
    if (!url) return null;
    const kept = c.source === 'visit' && visitPick && sameUrl(visitPick.url, url) ? visitPick : null;
    let record = false;
    if (kept && kept.held && kept.held.status !== 'checking') record = Boolean(kept.held.record);
    else {
      if (heldForSaved(a) === 'checking') return null;
      record = Boolean(savedRecord[url]);
    }
    /* a product Fynd holds no record of is still the shopper's exact garment: kept (record false),
       and step 2 asks the server, which can only refuse — never a size made up for it */
    return {
      type: c.type, source: c.source, url, record, recordId: record && kept ? recordIdOf(kept.recordId) : null,
      brand: (kept && kept.brand) || a.brand || null, name: kept ? kept.name || null : null, size: a.size, line: c.garment.line || null
    };
  }
  /* this visit's garment as the shopper named it without a link (useNamed → keepNamed), or false */
  function namedVisit(c) {
    const a = c && c.source === 'visit' && c.garment && c.garment.anchor;
    return Boolean(a && a.product && !a.product.url && typeof a.product.name === 'string' && visitPick && visitPick.named && visitPick.name === a.product.name);
  }
  /* the garment kept, in a few words for the item step: { brand, name, size } or null */
  function describeKept() {
    const c = global.FindFitReference && global.FindFitReference.choice();
    if (!c || !c.garment || !c.garment.anchor) return null;
    const a = c.garment.anchor;
    const url = a.product && a.product.url;
    const kept = c.source === 'visit' && url && visitPick && sameUrl(visitPick.url, url) ? visitPick : null;
    return { brand: (kept && kept.brand) || a.brand || null, name: kept ? kept.name || null : namedVisit(c) ? a.product.name : null, size: a.size || null, type: c.type, measured: measuredDims(a).length > 0 };
  }

  /* ---------- a garment from the Fynd extension (Use in Find Fit) ----------
     Step 1 asks for no measurement of its own; a garment the shopper measured
     and saved in the Fynd extension reaches it as #fynd-garment=… (index.html's
     head takes it out of the address and hands it here). It is decoded
     (FyndPayload.decodeGarment: its shape only), held to the fit profile's own
     validator (checked), and offered only when Find Fit could use it — its chest
     and at least two more (MIN_OWN, as usable() asks). It is never used unasked:
     the shopper chooses it ("Use this garment"), and it is then this visit's
     garment like any other (commit), kept in this tab only. While a garment saved
     on the fit profile is in use, it is said and not used. Each transfer once. */
  const takenGarments = [];
  function takeGarment(text) {
    const Payload = global.FyndPayload;
    const got = Payload && typeof Payload.decodeGarment === 'function' ? Payload.decodeGarment(text) : { error: 'unreadable' };
    if (got.error) { incoming = { problem: 'unreadable' }; redraw(); return; }
    if (takenGarments.includes(got.id)) return;
    takenGarments.push(got.id);
    if (takenGarments.length > 20) takenGarments.shift();
    const value = checked({ type: got.type, garment: got.garment });
    const dims = value ? measuredDims(value.garment.anchor) : [];
    incoming = !value ? { problem: 'unreadable' } : dims.includes('chestWidth') && dims.length >= MIN_OWN ? { value } : { problem: 'too-few' };
    redraw();
  }
  function useIncoming() {
    const value = incoming && incoming.value;
    if (!value || savedInUse) { drawIncoming(); return; }
    incoming = null;
    /* measured by the shopper, as a garment described by hand is */
    visitHow = 'manual';
    commit(value, null, false);
  }
  const INCOMING_WORDS = {
    unreadable: 'Find Fit couldn’t read the garment sent from the Fynd extension, so it didn’t use it. Press Use in Find Fit in the extension again.',
    'too-few': 'Find Fit can’t use the garment sent from the Fynd extension: it needs the garment’s chest and at least two more of its measurements. Add them in the extension, then press Use in Find Fit again.'
  };
  function drawIncoming() {
    const old = doc.getElementById('ffr-incoming');
    if (old) old.remove();
    if (!incoming || !root) return;
    const box = el('div', 'ff-ref ff-ref-summary ffr-incoming');
    box.id = 'ffr-incoming';
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', 'A garment from the Fynd extension');
    const actions = el('div', 'ff-ref-actions');
    const later = el('button', 'link-btn ffr-incoming-dismiss', incoming.value && !savedInUse ? 'Not now' : 'Dismiss');
    later.type = 'button';
    later.addEventListener('click', () => { incoming = null; drawIncoming(); });
    if (incoming.problem) {
      box.append(el('p', 'ff-ref-detail', INCOMING_WORDS[incoming.problem]));
    } else {
      const v = incoming.value;
      const a = v.garment.anchor;
      const g = Schema.garmentOf(v.type);
      const said = Schema.describeFavorite(v.garment) || {};
      const line = el('p', 'ff-ref-name');
      line.append(el('span', 'ff-ref-lead', 'From the Fynd extension: '), el('strong', 'ff-ref-garment', a.brand ? `${a.brand} ${g.one}` : `Your ${g.one}`));
      if (a.size) line.append(el('span', 'ff-ref-size', ` · Size ${a.size}`));
      box.append(line);
      if (said.measurements) box.append(el('p', 'ff-ref-detail', `Measured: ${said.measurements}`));
      if (savedInUse) {
        box.append(el('p', 'ff-ref-detail', 'Find Fit is comparing with the garments saved on your fit profile, so this one isn’t used here. You can compare with it in the extension’s Fit panel.'));
      } else {
        box.append(el('p', 'ff-ref-detail', 'Measured by you and saved in the Fynd extension in this browser, not checked by Fynd. Used for this visit only once you choose it.'));
        const use = el('button', 'btn btn-primary ffr-incoming-use', 'Use this garment');
        use.type = 'button';
        use.addEventListener('click', useIncoming);
        actions.append(use);
      }
    }
    actions.append(later);
    box.append(actions);
    root.prepend(box);
  }

  /* ---------- carried over from Fynd's GitHub Pages copy (assets/site-move.js) ----------
     The Pages copy hands each visit to the same page on Vercel, and carries this tab's Step 1
     garment and the device's remembered garments with it once, in the address fragment only.
     site-move.js keeps it in this tab's sessionStorage (fynd:find-fit:carry) until Find Fit is
     open; it is read here, field by field, and refused whole when anything in it is malformed,
     too large or unexpected: the garment held to the fit profile's own validator (checked), the
     pick's few fields to its garment's own link, each remembered garment to the closet's own
     (closetItem). Nothing carried says what Fynd holds for a product: no record id, sizes or
     check answer is taken from it.
     Nothing is offered until the account is known (refresh): signed in, whether the fit
     profile's own garments are in use decides whether the carried one can be used here at all.
     Two separate offers, each the shopper's choice, and nothing used before it:
       Continue with this garment   this visit's garment, exactly as it was carried. A garment
                                    known only by its product (not measured by the shopper) is
                                    first checked with Fynd as a closet garment is (validateItem:
                                    Fynd's own check of that exact product, and the size among
                                    the sizes its record lists); only Fynd's answer then says
                                    what it holds for it. Until that answer nothing changes; if
                                    the product or size can't be confirmed, the garment in use
                                    stays as it is and the shopper is told; and an answer that
                                    comes after the shopper chose another garment is let go
       Add them                     the remembered garments added to this browser's closet:
                                    only those it doesn't already hold, while there's room —
                                    nothing here is changed or overwritten, no default is chosen
                                    for the shopper, and each is checked with Fynd again before
                                    it is used, as any closet garment is
     When the carry had no room for everything (site-move.js MAX_CARRY), it says what was left
     out (omitted), and that is said here too: never that everything came. */
  const CARRY_KEY = 'fynd:find-fit:carry';
  const CARRY_MAX = 16000;
  const CARRY_FIELDS = ['k', 'v', 'reference', 'pick', 'closet', 'omitted'];
  const CARRY_PICK_FIELDS = ['url', 'name', 'brand', 'named'];
  const CARRY_CLOSET_FIELDS = ['id', 'url', 'brandId', 'code', 'recordId', 'name', 'brand', 'type', 'line', 'size', 'savedAt', 'validatedAt', 'status', 'problem'];
  const plainObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
  const onlyFields = (o, fields) => Object.keys(o).every((k) => fields.includes(k));
  const upTo = (v, max) => v === null || v === undefined || (typeof v === 'string' && v.length <= max);
  /* { reference, pick, closet, omitted } as checked here, or null */
  function readCarry(text) {
    if (typeof text !== 'string' || !text || text.length > CARRY_MAX || !/^[A-Za-z0-9_-]+$/.test(text)) return null;
    let p = null;
    try {
      const bin = global.atob(text.replace(/-/g, '+').replace(/_/g, '/'));
      p = JSON.parse(new global.TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(bin, (ch) => ch.charCodeAt(0))));
    } catch (err) { return null; }
    if (!plainObject(p) || !onlyFields(p, CARRY_FIELDS) || p.k !== 'fynd-carry' || p.v !== 1) return null;
    let reference = null;
    if (p.reference !== null && p.reference !== undefined) {
      if (!plainObject(p.reference) || !onlyFields(p.reference, ['type', 'garment'])) return null;
      reference = checked(p.reference);
      if (!reference) return null;
    }
    let pickValue = null;
    if (p.pick !== null && p.pick !== undefined) {
      const k = p.pick;
      if (!reference || !plainObject(k) || !onlyFields(k, CARRY_PICK_FIELDS)) return null;
      if (!upTo(k.url, 2000) || !upTo(k.name, 500) || !upTo(k.brand, 200) || !(k.named === undefined || k.named === true)) return null;
      const a = reference.garment.anchor;
      const own = a.product && a.product.url;
      /* a pick names its own garment's product, or (named) a garment with no link at all */
      if (k.url && !(/^https:\/\/[^\s"'<>]+$/i.test(k.url) && own && sameUrl(k.url, own))) return null;
      if (k.named && (k.url || own || !k.name)) return null;
      pickValue = Object.assign({ url: k.url || null, name: k.name || null, brand: k.brand || null }, k.named ? { named: true } : {});
    }
    const list = p.closet === undefined || p.closet === null ? [] : p.closet;
    if (!Array.isArray(list) || list.length > CLOSET_MAX) return null;
    const items = [];
    for (const raw of list) {
      if (!plainObject(raw) || !onlyFields(raw, CARRY_CLOSET_FIELDS)) return null;
      const it = closetItem(raw);
      if (!it || items.some((o) => o.id === it.id || sameGarment(o, it))) return null;
      items.push(it);
    }
    /* what had no room: the garment (only when none came), and how many remembered garments */
    let omitted = null;
    if (p.omitted !== undefined && p.omitted !== null) {
      const o = p.omitted;
      if (!plainObject(o) || !onlyFields(o, ['reference', 'closet'])) return null;
      if (!(o.reference === undefined || (o.reference === true && !reference))) return null;
      if (!(o.closet === undefined || (Number.isInteger(o.closet) && o.closet >= 1 && items.length + o.closet <= CLOSET_MAX))) return null;
      if (!o.reference && !o.closet) return null;
      omitted = { reference: o.reference === true, closet: o.closet || 0 };
    }
    if (!reference && !items.length && !omitted) return null;
    return { reference, pick: pickValue, closet: items, omitted };
  }
  let carried = null;
  let carryNote = null;
  /* a Continue waiting for Fynd's check: its number, and the garment's state as it began */
  let carryAsk = 0;
  let carryPending = null;
  const carryLeft = () => Boolean(carried && (carried.reference || carried.closet.length || carried.omitted));
  function endIfDone() { if (!carryLeft()) carried = null; }
  /* what is still to be offered: the garment unless this visit already holds it, the remembered
     garments this browser doesn't already hold */
  function settleCarry() {
    if (!carried) return;
    if (carried.reference && visit && JSON.stringify(visit) === JSON.stringify(carried.reference)) { carried.reference = null; carried.pick = null; }
    const here = currentCloset().items;
    carried.closet = carried.closet.filter((i) => !here.some((o) => sameGarment(o, i)));
    endIfDone();
  }
  /* what is left of the carry, kept for this tab (a reload offers the same), or gone */
  function keepCarry() {
    try {
      if (!carried) { global.sessionStorage.removeItem(CARRY_KEY); return; }
      const json = JSON.stringify(Object.assign({
        k: 'fynd-carry', v: 1,
        reference: carried.reference,
        pick: carried.reference && carried.pick ? carried.pick : null,
        closet: carried.closet
      }, carried.omitted ? { omitted: Object.assign(carried.omitted.reference ? { reference: true } : {}, carried.omitted.closet ? { closet: carried.omitted.closet } : {}) } : {}));
      const bytes = new global.TextEncoder().encode(json);
      let bin = '';
      bytes.forEach((b) => { bin += String.fromCharCode(b); });
      global.sessionStorage.setItem(CARRY_KEY, global.btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''));
    } catch (err) { /* this page only */ }
  }
  /* the garment carried, now this visit's garment */
  function useCarried(value, pickValue) {
    carried.reference = null;
    carried.pick = null;
    endIfDone();
    keepCarry();
    visitHow = measuredDims(value.garment.anchor).length ? 'manual' : 'search';
    commit(value, pickValue, false);
  }
  const CARRY_REFUSED = {
    'not-covered': 'Fynd doesn’t compare this kind of garment any more',
    'not-listed': 'Fynd holds no size list for this exact garment, so its size can’t be confirmed',
    'size-missing': 'that size isn’t listed for this garment any more',
    invalid: 'it can’t be used as it was saved'
  };
  async function continueCarried() {
    if (!carried || !carried.reference || savedInUse || accountKnown !== true || carryPending) { drawCarry(); return; }
    const value = carried.reference;
    const a = value.garment.anchor;
    const dims = measuredDims(a);
    const url = a.product && a.product.url;
    /* the shopper's own measurements, or a garment named without a link: theirs as carried */
    if (!url || (dims.includes('chestWidth') && dims.length >= MIN_OWN)) { carryNote = null; useCarried(value, carried.pick ? Object.assign({ sizes: null, held: null, recordId: null }, carried.pick) : null); return; }
    /* known by its product: Fynd's own answer for that exact product and size first. The shopper's
       choice wins over a closet garment still being restored on its own */
    if (checkingId) { useAsk += 1; checkingId = null; root.dataset.restore = 'superseded'; }
    const mine = ++carryAsk;
    carryPending = { keptAt: keptSeq, pickedAt: pickAsk };
    carryNote = null;
    drawCarry();
    const r = await validateItem({ url, type: value.type, size: a.size, line: value.garment.line || null, brand: a.brand || null, name: (carried && carried.pick && carried.pick.name) || null, brandId: null, code: null, recordId: null });
    if (mine !== carryAsk) return;
    const began = carryPending;
    carryPending = null;
    if (!carried || !carried.reference) { drawCarry(); return; }
    /* the shopper chose, removed or changed a garment meanwhile, or the profile's garments are now in use: theirs stays */
    if (keptSeq !== began.keptAt || pickAsk !== began.pickedAt || savedInUse || accountKnown !== true) {
      carried.reference = null;
      carried.pick = null;
      endIfDone();
      keepCarry();
      carryNote = 'You chose another garment while Fynd was checking the carried one, so the carried garment wasn’t used.';
      drawCarry();
      return;
    }
    if (!r.ok) {
      if (r.reason === 'unreachable') {
        carryNote = 'Fynd couldn’t be reached to check the carried garment, so it isn’t used yet. Try Continue again in a moment.';
        drawCarry();
        return;
      }
      carried.reference = null;
      carried.pick = null;
      endIfDone();
      keepCarry();
      carryNote = `The garment carried from Fynd’s GitHub Pages address couldn’t be restored: ${CARRY_REFUSED[r.reason] || CARRY_REFUSED.invalid}. The garment you have here is unchanged.`;
      drawCarry();
      return;
    }
    /* Fynd's answer for this exact product and size, never the carried one's */
    const pk = carried.pick || {};
    useCarried(value, { url, name: pk.name || null, brand: pk.brand || a.brand || null, sizes: r.sizes, held: r.held, recordId: null });
  }
  function declineCarried() {
    if (!carried) return;
    carryAsk += 1;
    carryPending = null;
    carried.reference = null;
    carried.pick = null;
    endIfDone();
    keepCarry();
    drawCarry();
  }
  /* the remembered garments added where they are new and there's room: nothing here overwritten,
     and no default chosen for the shopper (an empty closet stays without one) */
  function importCarried() {
    if (!carried || !carried.closet.length) return;
    const c = currentCloset();
    const hadItems = c.items.length > 0;
    let added = 0;
    let full = 0;
    carried.closet.forEach((it) => {
      if (c.items.some((o) => sameGarment(o, it))) return;
      if (c.items.length >= CLOSET_MAX) { full += 1; return; }
      const id = c.items.some((o) => o.id === it.id) ? newId() : it.id;
      /* never checked here yet: whatever the other address last said of it is not carried as an answer */
      c.items.push(Object.assign({}, it, { id, validatedAt: null, status: it.status === 'needs-update' ? 'needs-update' : null, problem: it.status === 'needs-update' ? it.problem : null }));
      added += 1;
    });
    if (!hadItems) c.activeId = null;
    const ok = added ? writeCloset(c) : true;
    if (!ok) {
      carryNote = 'Fynd couldn’t remember those garments in this browser: its storage refused them. Nothing was added.';
    } else {
      const words = (n) => (n === 1 ? '1 garment' : `${n} garments`);
      carryNote = [added ? `Added ${words(added)} to the garments Fynd remembers in this browser.` : '',
        full ? `${words(full)} couldn’t be added: this browser already remembers ${CLOSET_MAX}, the most it keeps.` : ''].filter(Boolean).join(' ') || 'Those garments are already remembered in this browser.';
      carried.closet = [];
      if (carried.omitted) carried.omitted.closet = 0;
      if (carried.omitted && !carried.omitted.reference) carried.omitted = null;
      endIfDone();
    }
    keepCarry();
    redraw();
  }
  function declineCarriedCloset() {
    if (!carried) return;
    carried.closet = [];
    if (carried.omitted) carried.omitted.closet = 0;
    if (carried.omitted && !carried.omitted.reference) carried.omitted = null;
    endIfDone();
    keepCarry();
    drawCarry();
  }
  function dismissOmitted() {
    if (!carried) return;
    carried.omitted = null;
    endIfDone();
    keepCarry();
    drawCarry();
  }
  const plural = (n, one, many) => (n === 1 ? one : `${n} ${many}`);
  function drawCarry() {
    const old = doc.getElementById('ffr-carry');
    if (old) old.remove();
    if ((!carried && !carryNote) || !root) return;
    /* an account still being read, or one that couldn't be: nothing offered yet */
    if (carried && accountKnown !== true && !carryNote) return;
    const box = el('div', 'ff-ref ff-ref-summary ffr-incoming ffr-carry');
    box.id = 'ffr-carry';
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', 'Carried over from Fynd’s previous address');
    const known = accountKnown === true;
    if (carried && carried.reference && known) {
      const v = carried.reference;
      const a = v.garment.anchor;
      const g = Schema.garmentOf(v.type);
      const said = Schema.describeFavorite(v.garment) || {};
      const named = (carried.pick && carried.pick.name) || (a.product && a.product.name) || null;
      const line = el('p', 'ff-ref-name');
      line.append(el('span', 'ff-ref-lead', 'From Fynd’s previous address: '), el('strong', 'ff-ref-garment', named || (a.brand ? `${a.brand} ${g.one}` : `Your ${g.one}`)));
      if (a.size) line.append(el('span', 'ff-ref-size', ` · Size ${a.size}`));
      box.append(line);
      if (said.measurements) box.append(el('p', 'ff-ref-detail', `Measured: ${said.measurements}`));
      const actions = el('div', 'ff-ref-actions');
      if (savedInUse) {
        box.append(el('p', 'ff-ref-detail', 'The garment you chose on Fynd’s GitHub Pages address. Find Fit is comparing with the garments saved on your fit profile, so this one isn’t used here.'));
      } else if (carryPending) {
        box.append(el('p', 'ff-ref-detail ffr-carry-checking', 'Checking this garment with Fynd before it’s used…'));
      } else {
        box.append(el('p', 'ff-ref-detail', 'The garment you chose on Fynd’s GitHub Pages address, carried over in this tab. It isn’t used until you choose it.'));
        const use = el('button', 'btn btn-primary ffr-carry-use', 'Continue with this garment');
        use.type = 'button';
        use.addEventListener('click', continueCarried);
        actions.append(use);
      }
      const later = el('button', 'link-btn ffr-carry-dismiss', savedInUse ? 'Dismiss' : 'Not now');
      later.type = 'button';
      later.addEventListener('click', declineCarried);
      actions.append(later);
      box.append(actions);
    }
    if (carried && carried.omitted && carried.omitted.reference && known) {
      box.append(el('p', 'ff-ref-detail ffr-carry-omitted', 'The garment you chose on Fynd’s GitHub Pages address couldn’t be carried over: there wasn’t room for it. Choose it again here.'));
    }
    const left = carried && carried.omitted ? carried.omitted.closet : 0;
    if (carried && carried.closet.length && known) {
      const n = carried.closet.length;
      const names = carried.closet.map((i) => `${garmentLabel(i)}, size ${i.size}`).join('; ');
      box.append(el('p', 'ff-ref-detail ffr-carry-closet', `This device also remembered ${n === 1 ? 'a garment' : `${n} garments`} on Fynd’s GitHub Pages address: ${names}. Add ${n === 1 ? 'it' : 'them'} to the garments Fynd remembers in this browser? Nothing already here is changed, none is made your default, and each is checked with Fynd again before it’s used.`));
      if (left) box.append(el('p', 'ff-ref-detail ffr-carry-omitted', `${plural(left, 'One more garment', 'more garments')} remembered there couldn’t be carried over: there wasn’t room for ${left === 1 ? 'it' : 'them'}, so only ${n === 1 ? 'this one' : `these ${n}`} can be added.`));
      const actions = el('div', 'ff-ref-actions');
      const add = el('button', 'btn btn-secondary ffr-carry-import', n === 1 ? 'Add it' : `Add ${n} garments`);
      add.type = 'button';
      add.addEventListener('click', importCarried);
      const no = el('button', 'link-btn ffr-carry-import-dismiss', 'No thanks');
      no.type = 'button';
      no.addEventListener('click', declineCarriedCloset);
      actions.append(add, no);
      box.append(actions);
    } else if (left && known) {
      box.append(el('p', 'ff-ref-detail ffr-carry-omitted', `${plural(left, 'A garment', 'garments')} remembered on Fynd’s GitHub Pages address couldn’t be carried over: there wasn’t room for ${left === 1 ? 'it' : 'them'}.`));
    }
    if (carried && carried.omitted && known && !carried.reference && !carried.closet.length) {
      const actions = el('div', 'ff-ref-actions');
      const ok = el('button', 'link-btn ffr-carry-omitted-dismiss', 'Dismiss');
      ok.type = 'button';
      ok.addEventListener('click', dismissOmitted);
      actions.append(ok);
      box.append(actions);
    }
    if (carryNote) {
      box.append(el('p', 'ff-ref-detail ffr-carry-note', carryNote));
      if (!carried) {
        const ok = el('button', 'link-btn ffr-carry-note-dismiss', 'Dismiss');
        ok.type = 'button';
        ok.addEventListener('click', () => { carryNote = null; drawCarry(); });
        const actions = el('div', 'ff-ref-actions');
        actions.append(ok);
        box.append(actions);
      }
    }
    if (!box.childNodes.length) return;
    root.prepend(box);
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
  /* Back to this tab from another (the fit profile opened beside it, say): the account and its saved
     garments read again, so a garment saved or measured there meanwhile is the one compared next —
     never the profile this page read before. A page loaded afresh reads them as it opens (above) */
  let hiddenSince = false;
  async function onReturn() {
    const account = global.Account;
    if (!account || typeof account.load !== 'function') return;
    const was = signedIn;
    try { await account.load(); } catch (err) { return; }
    const st = account.state();
    const now = Boolean(st && st.signedIn);
    /* signed out before and after: nothing on a profile to read again, and this visit's garment stays as it is */
    if (now || now !== was) refresh();
  }
  doc.addEventListener('visibilitychange', () => {
    if (doc.visibilityState === 'hidden') { hiddenSince = true; return; }
    if (doc.visibilityState === 'visible' && hiddenSince) { hiddenSince = false; onReturn(); }
  });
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
    /* the garment named without a link, in the profile's shape for a type (keepNamed's own builder): { type, garment } */
    namedGarment,
    /* this visit's garment is one named without a link (keepNamed): display and a label only, never
       saved to an account (find-fit-save.js refuses it) — a name is never sizing evidence */
    namedOnly: () => Boolean(visit && namedVisit({ source: 'visit', garment: visit.garment })),
    /* a #fynd-garment=… fragment from the Fynd extension (index.html's head): offered, never used unasked */
    takeGarment,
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
  /* a carry from the GitHub Pages copy, kept for this tab by assets/site-move.js: offered, never used unasked */
  try {
    const text = global.sessionStorage ? global.sessionStorage.getItem(CARRY_KEY) : null;
    if (text) {
      carried = readCarry(text);
      settleCarry();
      keepCarry();
      drawCarry();
    }
  } catch (err) { carried = null; }
  /* a garment fragment that arrived before this code ran (index.html's head kept it): taken once */
  if (typeof global.FyndGarmentFragment === 'string') {
    const pending = global.FyndGarmentFragment;
    global.FyndGarmentFragment = null;
    takeGarment(pending);
  }
})(typeof window !== 'undefined' ? window : globalThis);
