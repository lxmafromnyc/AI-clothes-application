/* =========================================================
   Fynd — Find Fit: Fynd Verified Picks, under the item search

   One shelf of products Fynd holds a checked, approved sizing record for,
   so a shopper can start without finding and pasting a product link. Each
   card is only a product's identity (its record id and its own link): it
   goes through the same path as a pick from the search's list
   (FindFitQuick.pick → FindFitItem.hint + lookUp), and the server answers
   for that record only when the id and the link belong together. What the
   item card then shows, and whether anything is compared, is the
   lookup's alone.

   Which records are shown comes from the server's own answer (GET
   ?records=1, `browse`: api/_sizing/chart.js browseEvidence), never
   worked out here: `browse` 'ready', `comparable` and `garment`
   'verified', all three — an approved record with as many eligible
   garment measurements as the engine needs (three, the chest among them).
   Nothing else is shown: a record stored but not reviewed, a body-size
   guide, a review still open, a missing chest. Those stay reachable by
   the search and by their links, where the item card says what they are;
   they are never a homepage card. Only the hoodies and sweatshirts Fynd
   focuses on, at most six. With nothing to show, or a list that can't be
   read, the shelf and its heading stay hidden: no placeholder card. The
   ways to compare anything else — Paste a size chart and the extension —
   are the "Compare any item" block above the search (#ffh), never
   repeated here.
   ========================================================= */

(function (global) {
  'use strict';

  const doc = global.document;
  const $ = (id) => doc.getElementById(id);
  const sizing = global.Account && global.Account.sizing;
  const shelf = { box: $('ffk'), list: $('ffk-list') };
  if (!shelf.box || !shelf.list || !sizing || typeof sizing.records !== 'function') return;

  const MAX = 6;
  const KINDS = { hoodies: 'Hoodie', sweatshirts: 'Sweatshirt' };
  const RECORD_ID = /^[a-z0-9-]{1,120}$/;
  const https = (u) => (typeof u === 'string' && /^https:\/\/[^\s"'<>]+$/i.test(u) ? u : null);
  const text = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);

  /* 'ready' only when the server says all three at once; anything else (null) is left out */
  function kindOf(r) {
    if (!r || !RECORD_ID.test(r.id) || !https(r.url) || !text(r.brand) || !text(r.name) || !KINDS[r.category]) return null;
    return r.browse === 'ready' && r.comparable === true && r.garment === 'verified' ? 'ready' : null;
  }
  const WORDS = { ready: { badge: 'Ready to compare', action: 'Compare' } };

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

  function card(r, kind) {
    const li = el('li', 'ffk-item');
    const b = el('button', `ffk-pick ffk-pick--${kind}`);
    b.type = 'button';
    b.dataset.recordId = r.id;
    b.dataset.kind = kind;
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
    words.append(el('span', 'ffk-brand', r.brand), el('span', 'ffk-name', nameOf(r)),
      el('span', `ffk-badge ffk-badge--${kind}`, WORDS[kind].badge));
    b.append(photo, words, el('span', 'ffk-action', WORDS[kind].action));
    b.addEventListener('click', () => {
      const quick = global.FindFitQuick;
      if (!quick || typeof quick.pick !== 'function') return;
      quick.pick({
        from: 'record',
        brand: { id: null, name: r.brand },
        product: { recordId: r.id, code: text(r.code), name: r.name, url: r.url, category: r.category, line: r.line, title: text(r.title), imageUrl: src }
      });
    });
    li.append(b);
    return li;
  }

  function fill(cards) {
    shelf.list.replaceChildren(...cards);
    shelf.box.hidden = cards.length === 0;
  }

  async function load() {
    let got = null;
    try { got = await sizing.records(); } catch (e) { got = null; }
    const records = got && got.ok && got.data && Array.isArray(got.data.records) ? got.data.records : [];
    fill(records.filter((r) => kindOf(r) === 'ready').slice(0, MAX).map((r) => card(r, 'ready')));
  }
  load();

  global.FindFitQuickPicks = { kindOf, nameOf, reload: load };
})(typeof window !== 'undefined' ? window : globalThis);
