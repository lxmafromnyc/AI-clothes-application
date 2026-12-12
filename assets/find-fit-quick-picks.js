/* =========================================================
   Fynd — Find Fit: Quick Picks, under the item search

   A row of products Fynd already holds a sizing record for, so a shopper
   can start without finding and pasting a product link. Each pick is
   only a product's identity (its record id and its own link): it goes
   through the same path as a pick from the search's list
   (FindFitQuick.pick → FindFitItem.hint + lookUp), and the server
   answers for that record only when the id and the link belong
   together. What the item card then shows, and whether anything is
   compared, is the lookup's alone.

   Which records, from the server's own answer (GET ?records=1, `browse`:
   api/_sizing/chart.js browseEvidence): only Ready to compare — 'ready',
   `comparable` and `garment` 'verified': a checked, approved record with as
   many eligible garment measurements as the engine needs to recommend
   (three, the chest among them). Nothing else is ever a pick: a stored
   garment chart not yet reviewed ('garment-stored'), a body-size guide
   ('body-guide'), a review still open or a missing chest can't be
   compared, so none is offered as a start here (the search and a pasted
   link still reach them, and their item card says what they are). Only
   the hoodies and sweatshirts Fynd focuses on, at most six.

   When the list was read and no record is Ready, the row shows no
   heading and no cards: an empty state (#ffk-empty) says no Fynd-approved
   product is ready yet and offers the ways that compare now — the Paste
   Size Chart fallback (FindFitItem.openChartPaste), the Fynd Chrome
   extension, and hand entry (FindFitItem.openManual). Nothing unapproved
   becomes comparable. When the list can't be read, the row stays hidden
   (the ways on under the search still stand).
   ========================================================= */

(function (global) {
  'use strict';

  const doc = global.document;
  const $ = (id) => doc.getElementById(id);
  const box = $('ffk');
  const list = $('ffk-list');
  const sizing = global.Account && global.Account.sizing;
  if (!box || !list || !sizing || typeof sizing.records !== 'function') return;

  const MAX = 6;
  const KINDS = { hoodies: 'Hoodie', sweatshirts: 'Sweatshirt' };
  const RECORD_ID = /^[a-z0-9-]{1,120}$/;
  const https = (u) => (typeof u === 'string' && /^https:\/\/[^\s"'<>]+$/i.test(u) ? u : null);
  const text = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);

  /* 'ready' only where the server's own words say the record may be compared; null leaves it out */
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
    const b = el('button', 'ffk-pick');
    b.type = 'button';
    b.dataset.recordId = r.id;
    b.dataset.kind = kind;
    const photo = el('span', 'ffk-photo');
    photo.setAttribute('aria-hidden', 'true');
    const src = https(r.imageUrl);
    if (src) {
      const img = el('img');
      img.alt = '';
      img.loading = 'lazy';
      img.decoding = 'async';
      img.referrerPolicy = 'no-referrer';
      img.src = src;
      /* a photo that doesn't load leaves the plain tile */
      img.addEventListener('error', () => img.remove());
      photo.append(img);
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

  async function load() {
    let got = null;
    try { got = await sizing.records(); } catch (e) { got = null; }
    const read = Boolean(got && got.ok && got.data && Array.isArray(got.data.records));
    const picks = (read ? got.data.records : []).filter((r) => kindOf(r) === 'ready').slice(0, MAX);
    list.replaceChildren(...picks.map((r) => card(r, 'ready')));
    const some = picks.length > 0;
    /* no heading over nothing and no card that can't compare: with no Ready record, the empty state */
    const title = $('ffk-title');
    if (title) title.hidden = !some;
    list.hidden = !some;
    const empty = $('ffk-empty');
    if (empty) empty.hidden = some || !read;
    box.hidden = !some && !(read && empty);
  }
  const item = () => global.FindFitItem || {};
  const on = (id, fn) => { const b = $(id); if (b) b.addEventListener('click', fn); };
  on('ffk-paste', () => { if (typeof item().openChartPaste === 'function') item().openChartPaste(true); });
  on('ffk-manual', () => { if (typeof item().openManual === 'function') item().openManual(true); });
  load();

  global.FindFitQuickPicks = { kindOf, nameOf, reload: load };
})(typeof window !== 'undefined' ? window : globalThis);
