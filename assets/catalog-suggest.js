/* =========================================================
   Fynd — product suggestions as a shopper types, for Find Fit's garment
   owned (assets/find-fit-reference.js)

   Where the suggestions come from — only what Fynd's server lists:

     Fynd's catalogue   the brands Find Fit lists (GET ?brands=1) and,
                        for each, the products matching the words typed
                        (GET ?brand=&q=, api/_catalog/search.js): free,
                        unmetered, and no shopper data travels
     checked records    with `anchors`, the products whose records are
                        checked and publish finished-garment measurements
                        (GET ?anchors=1), matched against the words here

   Not the live product search (api/search.js): that takes the intent
   /api/interpret produces, spends product-search quota and is metered
   per shopper — three searches a day on Free — so a box that asks once
   typing pauses would spend a day's searches in a few words. What the
   catalogue covers is said with every answer, in the server's own words
   (brand.coverage): never a claim to the whole of a brand's range.

   A size in the words — "Uniqlo hoodie M", "Levi's 511 32x32", "W32
   L30", "size L" — is read apart from the product's words, so it is
   never searched as part of a name (parseQuery). It is only what was
   typed: nothing here says it is right, or that a product comes in it.

   Nothing here says whether a product can be compared. A suggestion is
   only a product's identity; whether Fynd holds a checked record for it
   is the server's to say (POST ?check=1), after it is picked.

   Every answer is tied to the words that asked for it: an older, slower
   one never draws over a newer one. One request per pause in typing.

     FyndSuggest.parseQuery(text)  { words, size }
     FyndSuggest.attach(options)   a box's suggestions: see attach()
   ========================================================= */

(function (global) {
  'use strict';

  /* ---------- a size in the words ---------- */

  const LETTERS = ['XXXS', 'XXS', 'XS', 'S', 'M', 'L', 'XL', 'XXL', 'XXXL', '2XL', '3XL', '4XL'];
  const LETTER_FORM = { XXXL: '3XL', '2XL': 'XXL' };
  /* The size typed, read apart from the product's words. Only shapes a
     size takes on a label: a letter size as the last word (or after
     "size"), a waist and inseam ("32x32", "32/34", "W32 L30"), or a
     number after "size". A number on its own — "511" — is a product's,
     never taken for a size. */
  function parseQuery(raw) {
    let text = String(raw || '').replace(/\s+/g, ' ').trim();
    let size = null;
    const take = (re, make) => {
      if (size) return;
      const m = re.exec(text);
      const made = m && make(m);
      if (!made) return;
      size = made;
      text = (text.slice(0, m.index) + ' ' + text.slice(m.index + m[0].length)).replace(/\s+/g, ' ').trim();
    };
    take(/(?:^|\s)(?:size\s+)?w\s?(\d{2})\s*[x×/ ]?\s*l\s?(\d{2})(?=\s|$)/i, (m) => waistInseam(m[1], m[2]));
    take(/(?:^|\s)(?:size\s+)?(\d{2})\s*[x×/]\s*(\d{2})(?=\s|$)/i, (m) => waistInseam(m[1], m[2]));
    take(/(?:^|\s)size\s+([a-z0-9]{1,4})(?=\s|$)/i, (m) => letterOrNumber(m[1]));
    const words = text.split(' ');
    if (!size && words.length > 1) {
      const last = words[words.length - 1].toUpperCase();
      if (LETTERS.includes(last)) {
        size = letter(last);
        text = words.slice(0, -1).join(' ');
      }
    }
    return { words: text, size };
  }
  function waistInseam(w, l) {
    const waist = Number(w);
    const inseam = Number(l);
    if (waist < 22 || waist > 54 || inseam < 24 || inseam > 40) return null;
    return { kind: 'waist-inseam', waist, inseam, label: `${waist}x${inseam}` };
  }
  function letter(t) {
    const up = t.toUpperCase();
    return { kind: 'letter', letter: LETTER_FORM[up] || up, label: up };
  }
  function letterOrNumber(t) {
    if (LETTERS.includes(t.toUpperCase())) return letter(t);
    if (/^\d{1,3}$/.test(t)) return { kind: 'number', value: Number(t), label: t };
    return null;
  }
  const sizeWords = (size) => (size.kind === 'waist-inseam' ? `waist ${size.waist}, inseam ${size.inseam}` : `size ${size.label}`);

  /* ---------- what the server lists ---------- */

  const sizingApi = () => global.Account && global.Account.sizing;
  let brandsKnown = null;
  let anchorsKnown = null;
  async function brandsNow() {
    if (brandsKnown) return brandsKnown;
    const sizing = sizingApi();
    const got = sizing && sizing.brands ? await sizing.brands() : null;
    const list = got && got.ok && got.data && Array.isArray(got.data.brands)
      ? got.data.brands.filter((b) => b && typeof b.id === 'string' && typeof b.name === 'string' && b.name) : null;
    if (list) brandsKnown = list;
    return list || [];
  }
  async function anchorsNow() {
    if (anchorsKnown) return anchorsKnown;
    const sizing = sizingApi();
    const got = sizing && sizing.anchors ? await sizing.anchors() : null;
    const list = got && got.ok && got.data && Array.isArray(got.data.anchors)
      ? got.data.anchors.filter((a) => a && typeof a.id === 'string' && typeof a.brand === 'string' && typeof a.name === 'string'
        && typeof a.url === 'string' && /^https:\/\//.test(a.url)) : null;
    if (list) anchorsKnown = list;
    return list || [];
  }

  let recordsKnown = null;
  async function recordsNow() {
    if (recordsKnown) return recordsKnown;
    const sizing = sizingApi();
    const got = sizing && sizing.records ? await sizing.records() : null;
    const list = got && got.ok && got.data && Array.isArray(got.data.records)
      ? got.data.records.filter((r) => r && typeof r.id === 'string' && typeof r.brand === 'string' && typeof r.name === 'string'
        && typeof r.url === 'string' && /^https:\/\//.test(r.url)) : null;
    if (list) recordsKnown = list;
    return list || [];
  }

  const escapeRe = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const fold = (t) => String(t || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[’'`]/g, '');
  const MAX = 6;

  /* What Fynd holds of a product's finished-garment measurements, in the
     server's own words (the catalogue's status.garment, a record's
     `garment`): 'verified' only for an approved record
     (a person's approval, read only by schema.isVerified) — never decided here.
     Anything else said is 'none': no measurements are assumed. It travels with
     a suggestion (and on its row's data-readiness) but is never shown in the
     list: every row looks the same, and what Fynd holds is said once a product
     is picked, by the server's check. */
  const readinessOf = (said) => (said === 'verified' || said === 'unverified' ? said : 'none');
  /* a record's body-size guide as the server sent it (body-guide.js toChart), or null */
  const guideOf = (g) => (g && typeof g === 'object' && typeof g.title === 'string' && Array.isArray(g.columns) && g.columns.every((c) => typeof c === 'string')
    && Array.isArray(g.rows) && g.rows.length && g.rows.every((r) => r && typeof r.size === 'string' && Array.isArray(r.values) && r.values.length === g.columns.length && r.values.every((v) => typeof v === 'string'))
    ? g : null);
  /* a record's own sizes as the server listed them, or null */
  const sizesOf = (list) => (Array.isArray(list) && list.length && list.every((s) => typeof s === 'string' && s) ? list.slice() : null);
  /* what a record carries with its suggestion: its exact identity, sizes and body-size guide */
  const recordBits = (r) => ({ recordId: r.id, sizes: sizesOf(r.sizes), guide: guideOf(r.guide) });

  /* casual words against a record's brand, name, code and kind: every word
     the start of one of its words ("uniq hood", "471808"), in any order */
  const tokens = (t) => fold(t).split(/[^a-z0-9]+/).filter(Boolean);
  function casualMatch(words, r) {
    const hay = tokens(`${r.brand} ${r.name} ${r.code || ''} ${String(r.code || '').replace(/[^a-z0-9]/gi, '')} ${r.category || ''}`);
    const said = tokens(words);
    return said.length > 0 && said.every((w) => {
      const stem = w.length > 3 && w.endsWith('s') ? w.slice(0, -1) : w;
      return hay.some((h) => h.startsWith(w) || h.startsWith(stem) || (w.length >= 4 && /\d/.test(w) && h.includes(w)));
    });
  }

  /* ---------- one product, however many sources list it ----------
     A product is the same product only by its identity: the same brand,
     the same market (where both say one) and the same product link —
     never a similar name ("Nike Club" is two products). A link is
     compared as an address: its host's case, a trailing slash and a
     #fragment don't make another product; its path and query do. */
  const brandKey = (t) => fold(t).replace(/[^a-z0-9]/g, '');
  function linkKey(url) {
    try {
      const u = new URL(String(url));
      const path = u.pathname.length > 1 ? u.pathname.replace(/\/+$/, '') : u.pathname;
      return `${u.protocol}//${u.host}${path}${u.search}`;
    } catch (err) { return String(url || ''); }
  }
  function sameProduct(a, b) {
    return linkKey(a.url) === linkKey(b.url) && brandKey(a.brand) === brandKey(b.brand)
      && (!a.market || !b.market || a.market === b.market);
  }
  /* a found product's identity, as sameProduct reads it */
  const identityOf = (f) => ({ url: f.product.url, brand: f.product.brand || f.brand.name, market: f.market || null });

  /* ---------- the order of the list ----------
     Every product found is ranked together, whichever source listed it,
     before the list is cut to its length — never the order the sources
     answered in. By the words typed (brand and all, the size read apart):
       1  the product's exact code ("FN3886", "Carhartt K121", "E471808"
          for E471808-000 — the style before its colour): the whole code,
          never a few of its characters
       2  its exact name ("Nike Club"), with or without its brand
       3  every word found in its brand and name (or its page's title)
       4  then by how many words are whole words of it, then the start of
          one, then only inside one ("471808")
     Products alike in all of that: what Fynd's server says it holds of
     the garment's measurements first (verified, then unverified — never
     worked out here), then brand, name and link, so the same words
     always give the same list. */
  const compact = (t) => fold(t).replace(/[^a-z0-9]/g, '');
  const stemOf = (w) => (w.length > 3 && w.endsWith('s') ? w.slice(0, -1) : w);
  const READINESS_RANK = { verified: 2, unverified: 1, none: 0 };
  function relevance(words, f) {
    const said = tokens(words);
    const p = f.product;
    const brand = f.brand && f.brand.name ? f.brand.name : p.brand || '';
    const out = { tier: 0, whole: 0, start: 0, inside: 0 };
    if (!said.length) return out;
    /* the code: the whole of it, or its style before a colour or size ("E471808" of "E471808-000") */
    const code = compact(p.code);
    const style = String(p.code || '').split(/[^a-z0-9]+/i).filter(Boolean);
    const codes = [code].concat(style.length > 1 && style[0].length >= 4 ? [compact(style[0])] : []).filter((c) => c.length >= 3);
    const exactCode = codes.length > 0 && (codes.includes(said.join('')) || said.some((w) => codes.includes(w)));
    /* the name, with or without the brand before it */
    const brandT = tokens(brand);
    const names = [p.name, p.title].filter((n) => typeof n === 'string' && n).map(tokens);
    const asked = said.join(' ');
    const exactName = names.some((n) => n.join(' ') === asked
      || (n.slice(0, brandT.length).join(' ') !== brandT.join(' ') && brandT.concat(n).join(' ') === asked));
    const named = tokens(`${brand} ${p.name || ''} ${p.title || ''}`);
    const inName = said.every((w) => named.some((h) => h.startsWith(w) || h.startsWith(stemOf(w))));
    const hay = tokens(`${brand} ${p.name || ''} ${p.title || ''} ${p.code || ''} ${code} ${p.category || ''} ${p.kind || ''}`);
    said.forEach((w) => {
      const stem = stemOf(w);
      if (hay.some((h) => h === w || h === stem || stemOf(h) === stem)) out.whole += 1;
      else if (hay.some((h) => h.startsWith(w) || h.startsWith(stem))) out.start += 1;
      else if (hay.some((h) => h.includes(w))) out.inside += 1;
    });
    out.tier = exactCode ? 3 : exactName ? 2 : inName ? 1 : 0;
    return out;
  }
  function rank(words, found) {
    const scored = found.map((f) => ({ f, r: relevance(words, f) }));
    const by = (x) => fold(x || '');
    scored.sort((a, b) => (b.r.tier - a.r.tier) || (b.r.whole - a.r.whole) || (b.r.start - a.r.start) || (b.r.inside - a.r.inside)
      || ((READINESS_RANK[b.f.readiness] || 0) - (READINESS_RANK[a.f.readiness] || 0))
      || by(a.f.brand && a.f.brand.name).localeCompare(by(b.f.brand && b.f.brand.name))
      || by(a.f.product.name).localeCompare(by(b.f.product.name))
      || linkKey(a.f.product.url).localeCompare(linkKey(b.f.product.url))
      || String(a.f.from).localeCompare(String(b.f.from)));
    return scored.map((x) => x.f);
  }

  /* The products matching the words: a brand named narrows it to that
     brand, and only products matching every word are offered — never
     the "closest". `failed` is true when no source answered at all.
     With `casual` (Find Fit's item search): a brand named by the start of
     its name ("uniq") narrows too, and every record Fynd holds is
     searched as well, each found product carrying its `readiness`.
     Each product once (sameProduct), all of them ranked together (rank). */
  async function search(words, withAnchors, casual) {
    const sizing = sizingApi();
    const [brands, anchors, records] = await Promise.all([brandsNow(), withAnchors ? anchorsNow() : [], casual ? recordsNow() : []]);
    if (!casual && (!sizing || !sizing.catalog || !brands.length)) return { found: [], failed: true, coverage: [] };
    const said = fold(words);
    const saidWords = said.split(/\s+/).filter(Boolean);
    const named = brands.filter((b) => new RegExp(`(^|\\s)${escapeRe(fold(b.name))}(\\s|$)`).test(said)
      || (casual && saidWords.some((w) => w.length >= 3 && fold(b.name).startsWith(w))));
    let rest = said;
    named.forEach((b) => {
      rest = rest.replace(new RegExp(escapeRe(fold(b.name)), 'g'), ' ');
      if (casual) rest = rest.split(/\s+/).filter((w) => !(w.length >= 3 && fold(b.name).startsWith(w))).join(' ');
    });
    rest = rest.replace(/\s+/g, ' ').trim();
    const max = casual ? 8 : MAX;
    const answers = sizing && sizing.catalog ? await Promise.all((named.length ? named : brands).map((b) => sizing.catalog(b.id, { q: rest, limit: max }))) : [];
    const found = [];
    const coverage = [];
    let failed = 0;
    answers.forEach((got) => {
      const data = got && got.ok && got.data;
      if (!data || !Array.isArray(data.products) || !data.brand) { failed += 1; return; }
      if (typeof data.brand.coverage === 'string' && data.brand.coverage) coverage.push(data.brand.coverage);
      if (data.partial) return;
      data.products.forEach((p) => {
        if (p && typeof p.code === 'string' && typeof p.name === 'string' && typeof p.url === 'string') {
          const f = { from: 'catalogue', brand: data.brand, market: typeof data.brand.market === 'string' ? data.brand.market : null, product: p, readiness: readinessOf(p.status && p.status.garment) };
          /* a catalogue product Fynd also holds a record of: the record's own
             answer is the authority on its measurements (the catalogue's status
             is worked out once, when its list loads) */
          const r = records.find((x) => sameProduct(identityOf(f), { url: x.url, brand: x.brand, market: x.region || null }));
          if (r) {
            /* a brand listed from Fynd's records alone (status.catalogue 'fynd-records') lists
               nothing its record doesn't: the record stands for it, found by its own words below */
            if (p.status && p.status.catalogue === 'fynd-records') return;
            f.readiness = readinessOf(r.garment);
            /* the record of this exact product: its body-size guide goes with it (its sizes stay the
               catalogue's own, looked up as ever) */
            const { recordId, guide } = recordBits(r);
            f.product = Object.assign({}, p, { recordId, guide });
          }
          if (!found.some((g) => sameProduct(identityOf(g), identityOf(f)))) found.push(f);
        }
      });
    });
    /* the checked records, every word matched in their brand and name */
    const all = said.split(' ').filter(Boolean);
    anchors.forEach((a) => {
      const hay = fold(`${a.brand} ${a.name}`);
      if (!all.length || !all.every((w) => hay.includes(w))) return;
      const f = { from: 'record', brand: { id: null, name: a.brand }, market: typeof a.region === 'string' ? a.region : null, product: { recordId: a.id, code: null, name: a.name, url: a.url, category: a.category, line: a.line }, readiness: 'verified' };
      if (found.some((g) => sameProduct(identityOf(g), identityOf(f)))) return;
      found.push(f);
    });
    /* every record Fynd holds, matched casually (casual only) */
    records.forEach((r) => {
      if (!casualMatch(words, r) || found.some((f) => sameProduct(identityOf(f), { url: r.url, brand: r.brand, market: r.region || null }))) return;
      /* the record's photo, when the server names one (an https address only) */
      const imageUrl = typeof r.imageUrl === 'string' && /^https:\/\/[^\s"'<>]+$/i.test(r.imageUrl) ? r.imageUrl : null;
      found.push({ from: 'record', brand: { id: null, name: r.brand }, market: typeof r.region === 'string' ? r.region : null, product: Object.assign({ code: r.code || null, name: r.name, url: r.url, category: r.category, line: r.line, title: typeof r.title === 'string' ? r.title : null, imageUrl }, recordBits(r)), readiness: readinessOf(r.garment) });
    });
    const noneAnswered = (answers.length === 0 || failed === answers.length) && !(casual && recordsKnown);
    return { found: rank(words, found).slice(0, max), failed: noneAnswered && !found.length, coverage };
  }

  /* ---------- one box's suggestions ----------
     attach({ input, box, list, status, idPrefix, anchors, casual, owned, reference, onPick,
              say: { unavailable, empty(text), ready(n) } })
     `owned`: the box finds a garment the shopper owns (with `casual`).
     `reference`: () => the kind of the garment the item is set against, read
     each time the list is drawn (step 2): a row of another family says so.
     Each row is the product's name with its kind ("Hoodie") when the product
     says it, then its brand, category (when no kind is shown) and line — no
     chart kind or review status: those are said after the pick.
     The box is a combobox (role, aria-expanded, aria-activedescendant);
     the host calls soon(text) as the words change and key(event) on
     keydown, which returns true when it used the key. A match is
     picked by click, tap, or the arrow keys and Enter; Escape closes. */
  const LINE_WORDS = { men: 'Men', women: 'Women', unisex: 'Unisex', kids: 'Kids', baby: 'Baby' };
  /* A suggestion's kind and its label (assets/fit-candidate.js, loaded after this file: read when
     a list is drawn), or null when nothing says it. A record's category is exact. A catalogue's
     is its own grouping: its hoodie or sweatshirt as the server read it (`kind`), and its
     "T-shirts" — which files polos too — a T-shirt only when the product's name says so. */
  function typeOf(f) {
    const C = global.FitCandidate;
    const p = f && f.product;
    if (!C || !p) return null;
    if (f.from === 'catalogue') {
      if (C.TYPES.includes(p.kind)) return p.kind;
      if (p.category === 'tshirts') return C.typeFromName(p.name) === 'tshirts' ? 'tshirts' : null;
    }
    return C.typeOf(p.category, p.name);
  }
  const typeLabel = (type) => global.FitCandidate.TYPE_LABELS[type];
  function attach(o) {
    const doc = global.document;
    const el = global.SizeChart.el;
    const WAIT = 250;
    let ask = 0;
    let timer = null;
    let shown = [];
    let active = -1;
    let parsed = { words: '', size: null };
    const isOpen = () => !o.box.hidden && shown.length > 0;
    function state(text, s) {
      o.status.textContent = text;
      o.box.dataset.state = s;
    }
    function close() {
      global.clearTimeout(timer);
      ask += 1;
      shown = [];
      active = -1;
      o.list.replaceChildren();
      o.status.textContent = '';
      o.box.hidden = true;
      delete o.box.dataset.state;
      delete o.box.dataset.size;
      o.input.setAttribute('aria-expanded', 'false');
      o.input.removeAttribute('aria-activedescendant');
    }
    function soon(text) {
      global.clearTimeout(timer);
      const mine = ++ask;
      parsed = parseQuery(text);
      if (parsed.words.length < 2) { close(); return; }
      shown = [];
      active = -1;
      o.list.replaceChildren();
      o.box.hidden = false;
      o.input.setAttribute('aria-expanded', 'false');
      if (parsed.size) o.box.dataset.size = parsed.size.label; else delete o.box.dataset.size;
      state('Searching…', 'loading');
      timer = global.setTimeout(() => run(parsed, mine), WAIT);
    }
    async function run(q, mine) {
      const got = await search(q.words, Boolean(o.anchors), Boolean(o.casual));
      if (mine !== ask) return;
      draw(got, q);
    }
    function draw(got, q) {
      shown = got.found;
      active = -1;
      o.input.removeAttribute('aria-activedescendant');
      /* the garment kept, as it is now (step 2): never one read when the box was set up */
      const mine = typeof o.reference === 'function' ? o.reference() : null;
      o.list.replaceChildren(...shown.map((f, i) => {
        const li = el('li', 'ff-suggest-option');
        li.id = `${o.idPrefix}-${i}`;
        li.setAttribute('role', 'option');
        li.setAttribute('aria-selected', 'false');
        if (f.product.code) li.dataset.code = f.product.code;
        li.dataset.from = f.from;
        /* what Fynd holds of it rides on the row for scripts only, never as words: for a garment
           owned, a body-size guide with no garment measurements is 'body-only' */
        li.dataset.readiness = o.owned && (f.readiness || 'none') === 'none' && f.product.guide ? 'body-only' : f.readiness || 'none';
        /* its kind beside its name, when the product says it (typeOf): then the category isn't
           said again in the meta line; with step 2's garment (o.reference), a kind of another
           family is noted — a note only: the row stays as it is, in its place, and can be picked */
        const type = typeOf(f);
        const head = el('span', 'ff-suggest-head');
        head.append(el('span', 'ff-suggest-name', f.product.name));
        if (type) {
          li.dataset.type = type;
          /* the pill and its note kept together, wrapping as one */
          const kind = el('span', 'ff-suggest-kind');
          const pill = el('span', 'ff-type-pill', typeLabel(type));
          pill.dataset.type = type;
          kind.append(pill);
          if (global.FitCandidate.otherFamily(mine, type)) {
            li.dataset.differs = 'true';
            kind.append(doc.createTextNode(' '), el('span', 'ff-suggest-differs', 'Different type'));
          }
          head.append(doc.createTextNode(' '), kind);
        }
        li.append(head,
          el('span', 'ff-suggest-meta', [f.brand.name, type ? null : f.product.categoryLabel, LINE_WORDS[f.product.line]].filter(Boolean).join(' · ')));
        /* pressed, not clicked: the box keeps focus, so nothing closes first */
        li.addEventListener('mousedown', (event) => event.preventDefault());
        li.addEventListener('click', () => pick(i));
        return li;
      }));
      o.input.setAttribute('aria-expanded', String(shown.length > 0));
      const size = q.size ? ` ${q.size.kind === 'waist-inseam' ? 'Waist and inseam' : 'Size'} ${q.size.label} read apart from the product’s name.` : '';
      /* the item search keeps its dropdown short: its empty line says where else to look */
      const covers = got.coverage.length && (!o.casual || o.owned) ? ` Fynd’s list: ${got.coverage.join(' ')}` : '';
      if (got.failed) state(o.say.unavailable, 'error');
      else if (!shown.length) state(`${o.say.empty(q.words)}${size}${covers}`, 'empty');
      else state(`${o.say.ready(shown.length)}${size}${covers}`, 'ready');
    }
    function highlight(i) {
      active = i;
      o.list.querySelectorAll('.ff-suggest-option').forEach((li, n) => li.setAttribute('aria-selected', String(n === i)));
      if (i >= 0) {
        o.input.setAttribute('aria-activedescendant', `${o.idPrefix}-${i}`);
        const li = doc.getElementById(`${o.idPrefix}-${i}`);
        if (li && li.scrollIntoView) li.scrollIntoView({ block: 'nearest' });
      } else o.input.removeAttribute('aria-activedescendant');
    }
    function pick(i) {
      const f = shown[i];
      if (!f) return;
      const size = parsed.size;
      close();
      o.onPick(f, size);
    }
    function key(event) {
      if (event.key === 'ArrowDown' && isOpen()) { highlight(active < shown.length - 1 ? active + 1 : 0); }
      else if (event.key === 'ArrowUp' && isOpen()) { highlight(active > 0 ? active - 1 : shown.length - 1); }
      else if (event.key === 'Enter' && isOpen()) { pick(active >= 0 ? active : 0); }
      else if (event.key === 'Escape' && !o.box.hidden) { close(); }
      else return false;
      event.preventDefault();
      return true;
    }
    o.input.addEventListener('blur', () => { global.setTimeout(() => { if (doc.activeElement !== o.input) close(); }, 0); });
    return { soon, close, key, isOpen };
  }

  /* The engine's reasons that are about a product alone — decided before
     any reference is read (api/_sizing/engine.js prepare): with any
     other, the product holds checked garment measurements. Read from the
     server's answer (POST ?check=1), never worked out here. */
  const ITEM_GAPS = ['no-record', 'category-not-covered', 'unverified-data', 'crowdsourced-data', 'body-chart-only'];
  const heldChecked = (check) => Boolean(check && check.target && check.target.status === 'record' && check.validation
    && typeof check.validation.code !== 'undefined' && !ITEM_GAPS.includes(check.validation.code));

  global.FyndSuggest = { parseQuery, sizeWords, attach, ITEM_GAPS, heldChecked, readinessOf, casualMatch, guideOf, typeOf, rank, relevance, sameProduct };
  if (typeof module !== 'undefined' && module.exports) module.exports = { parseQuery, sizeWords, ITEM_GAPS, heldChecked, readinessOf, casualMatch, guideOf, typeOf, rank, relevance, sameProduct, search };
})(typeof window !== 'undefined' ? window : globalThis);
