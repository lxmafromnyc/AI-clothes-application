/* =========================================================
   Fynd — Find Fit: Quick-Test Sample Items, in step 2

   A small demonstration of what Fynd can compare on this page: products
   Fynd holds a checked, approved sizing record for. It is not a catalogue
   and claims none: the way to any other product is the store page itself,
   through the Fynd extension (index.html #ffl).

   Which records are shown comes from the server's own answer (GET
   ?records=1, `browse`: api/_sizing/chart.js browseEvidence), never
   worked out here: `browse` 'ready', `comparable` and `garment`
   'verified', all three — an approved record with as many eligible
   garment measurements as the engine needs (three, the chest among them).
   Nothing else is a card: a record stored but not reviewed, a body-size
   guide, a review still open, a missing chest. Only the hoodies and
   sweatshirts Fynd focuses on, at most four.

   Each card is a product's identity only (its record id and its own
   link) and one action, Compare Instantly: the record is looked up
   through the one lookup (FindFitItem.hint, then FindFitItem.pick), the
   server answers for that record only when the id and the link belong
   together, and an approved record is compared at once against the
   garment kept in step 1 (assets/find-fit-manual.js) — one request, by
   the record path, the size the engine's own. Whether anything is
   compared, and what is said, is the lookup's and the engine's alone.

   With no record ready (today: no approval is committed), one line says
   so and no card is drawn. With a list that can't be read, one line says
   that instead. Never a card that can't compare.
   ========================================================= */

(function (global) {
  'use strict';

  const doc = global.document;
  const $ = (id) => doc.getElementById(id);
  const sizing = global.Account && global.Account.sizing;
  const shelf = { box: $('ffk'), list: $('ffk-list'), none: $('ffk-none') };
  if (!shelf.box || !shelf.list || !shelf.none || !sizing || typeof sizing.records !== 'function') return;

  const MAX = 4;
  const KINDS = { hoodies: 'Hoodie', sweatshirts: 'Sweatshirt' };
  const RECORD_ID = /^[a-z0-9-]{1,120}$/;
  const SIZE = /^[A-Za-z0-9 ./-]{1,12}$/;
  const https = (u) => (typeof u === 'string' && /^https:\/\/[^\s"'<>]+$/i.test(u) ? u : null);
  const text = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  const SAY = {
    none: 'No sample item is ready to compare yet: Fynd’s sizing records are still waiting for review.',
    unreadable: 'Sample items can’t be loaded right now.'
  };

  /* 'ready' only when the server says all three at once; anything else (null) is left out */
  function kindOf(r) {
    if (!r || !RECORD_ID.test(r.id) || !https(r.url) || !text(r.brand) || !text(r.name) || !KINDS[r.category]) return null;
    return r.browse === 'ready' && r.comparable === true && r.garment === 'verified' ? 'ready' : null;
  }

  function el(tag, cls, words) {
    const n = doc.createElement(tag);
    if (cls) n.className = cls;
    if (words != null) n.textContent = words;
    return n;
  }

  /* the product page's own title where the record holds one (two Nike records are both
     named "Nike Club"), else its name — the brand said once, beside it */
  function nameOf(r) {
    const said = text(r.title) || r.name;
    const brand = `${r.brand} `.toLowerCase();
    return said.toLowerCase().startsWith(brand) && said.length > brand.length ? said.slice(brand.length) : said;
  }

  /* the sizes the record's own chart publishes, as it lists them: "Sizes XS–XXL" — what can be compared,
     never what is in stock */
  function sizesOf(r) {
    const list = (Array.isArray(r.sizes) ? r.sizes : []).filter((s) => typeof s === 'string' && SIZE.test(s.trim())).map((s) => s.trim());
    if (!list.length) return null;
    return list.length === 1 ? `Size ${list[0]}` : `Sizes ${list[0]}–${list[list.length - 1]}`;
  }

  function compareNow(r, src) {
    const item = global.FindFitItem;
    if (!item || typeof item.hint !== 'function' || typeof item.pick !== 'function') return;
    item.hint({ url: r.url, recordId: r.id, imageUrl: src, code: text(r.code), category: KINDS[r.category], name: text(r.title) || r.name, brand: r.brand });
    item.pick(r.url);
    const head = $('ffi-head');
    if (head && typeof head.scrollIntoView === 'function') head.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  function card(r) {
    const li = el('li', 'ffk-item');
    li.dataset.recordId = r.id;
    /* the product's photo, or its kind in words: never an empty tile */
    const photo = el('span', 'ffk-photo');
    photo.setAttribute('aria-hidden', 'true');
    const said = el('span', 'ffk-photo-kind', KINDS[r.category]);
    const src = https(r.imageUrl);
    if (src) {
      const img = el('img');
      img.alt = '';
      img.loading = 'lazy';
      img.decoding = 'async';
      img.referrerPolicy = 'no-referrer';
      img.src = src;
      img.addEventListener('error', () => img.replaceWith(said));
      photo.append(img);
    } else {
      photo.append(said);
    }
    const words = el('span', 'ffk-words');
    const name = el('span', 'ffk-name', nameOf(r));
    name.id = `ffk-name-${r.id}`;
    words.append(name, el('span', 'ffk-brand', r.brand));
    const sizes = sizesOf(r);
    if (sizes) words.append(el('span', 'ffk-sizes', sizes));
    const b = el('button', 'btn btn-secondary btn-sm ffk-go', 'Compare Instantly');
    b.type = 'button';
    b.dataset.recordId = r.id;
    b.setAttribute('aria-describedby', name.id);
    b.addEventListener('click', () => compareNow(r, src));
    li.append(photo, words, b);
    return li;
  }

  function fill(cards, say) {
    shelf.list.replaceChildren(...cards);
    shelf.list.hidden = cards.length === 0;
    shelf.none.textContent = cards.length ? '' : say;
    shelf.none.hidden = cards.length > 0;
  }

  async function load() {
    let got = null;
    try { got = await sizing.records(); } catch (e) { got = null; }
    const read = Boolean(got && got.ok && got.data && Array.isArray(got.data.records));
    const records = read ? got.data.records : [];
    fill(records.filter((r) => kindOf(r) === 'ready').slice(0, MAX).map(card), read ? SAY.none : SAY.unreadable);
  }
  load();

  global.FindFitQuickPicks = { kindOf, nameOf, sizesOf, reload: load };
})(typeof window !== 'undefined' ? window : globalThis);
