/* =========================================================
   Fynd — Find Fit: Quick Picks and Browse Size Guides, under the item search

   Two shelves of products Fynd already holds a sizing record for, so a
   shopper can start without finding and pasting a product link. Each card
   is only a product's identity (its record id and its own link): it goes
   through the same path as a pick from the search's list
   (FindFitQuick.pick → FindFitItem.hint + lookUp), and the server
   answers for that record only when the id and the link belong
   together. What the item card then shows, and whether anything is
   compared, is the lookup's alone.

   Which records go where, from the server's own answer (GET ?records=1,
   `browse`: api/_sizing/chart.js browseEvidence), never worked out here:

     Quick Picks (#ffk)          'ready', `comparable` and `garment`
                                 'verified', all three: a checked, approved
                                 record with as many eligible garment
                                 measurements as the engine needs (three,
                                 the chest among them). The only cards that
                                 say "Ready to compare" or "Compare".
     Browse Size Guides (#ffg)   informational only, never compared:
       stored                    'garment-stored', not comparable, garment
                                 'unverified': the brand's finished-garment
                                 chart, stored, pending review
       guide                     'body-guide', not comparable, garment
                                 'none', bodyGuide: the brand's body-size
                                 chart only

   Anything else — a review still open, a transcription Fynd hasn't read,
   a question about how it's measured, a missing chest (the server's
   `browse` null) — is on neither shelf, never shown to fill one. Only the
   hoodies and sweatshirts Fynd focuses on, at most six a shelf. A shelf
   with nothing on it, or a list that can't be read, stays hidden: no
   empty heading. The ways to compare a product Fynd can't — paste its
   link, paste its size chart, the Fynd extension — are the one line under
   the search (#ffi-ext-tip), never repeated here.
   ========================================================= */

(function (global) {
  'use strict';

  const doc = global.document;
  const $ = (id) => doc.getElementById(id);
  const sizing = global.Account && global.Account.sizing;
  const SHELVES = {
    ready: { box: $('ffk'), list: $('ffk-list') },
    info: { box: $('ffg'), list: $('ffg-list') }
  };
  if (!SHELVES.ready.box || !SHELVES.ready.list || !sizing || typeof sizing.records !== 'function') return;

  const MAX = 6;
  const KINDS = { hoodies: 'Hoodie', sweatshirts: 'Sweatshirt' };
  const RECORD_ID = /^[a-z0-9-]{1,120}$/;
  const https = (u) => (typeof u === 'string' && /^https:\/\/[^\s"'<>]+$/i.test(u) ? u : null);
  const text = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);

  /* what a record may be shown as, from the server's own words, all of them at once; null leaves it out */
  function kindOf(r) {
    if (!r || !RECORD_ID.test(r.id) || !https(r.url) || !text(r.brand) || !text(r.name) || !KINDS[r.category]) return null;
    if (r.browse === 'ready' && r.comparable === true && r.garment === 'verified') return 'ready';
    if (r.browse === 'garment-stored' && r.comparable === false && r.garment === 'unverified') return 'stored';
    if (r.browse === 'body-guide' && r.comparable === false && r.garment === 'none' && r.bodyGuide === true) return 'guide';
    return null;
  }
  const WORDS = {
    ready: { badge: 'Ready to compare', action: 'Compare' },
    stored: { badge: 'Stored chart · pending review', action: 'View saved measurements' },
    guide: { badge: 'Body-size guide', action: 'View size guide' }
  };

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

  function fill(shelf, cards) {
    if (!shelf.box || !shelf.list) return;
    shelf.list.replaceChildren(...cards);
    shelf.box.hidden = cards.length === 0;
  }

  async function load() {
    let got = null;
    try { got = await sizing.records(); } catch (e) { got = null; }
    const records = got && got.ok && got.data && Array.isArray(got.data.records) ? got.data.records : [];
    const sorted = records.map((r) => ({ r, kind: kindOf(r) })).filter((x) => x.kind);
    fill(SHELVES.ready, sorted.filter((x) => x.kind === 'ready').slice(0, MAX).map((x) => card(x.r, x.kind)));
    /* stored charts first (garment measurements, to look at), then body-size guides */
    const info = ['stored', 'guide'].flatMap((k) => sorted.filter((x) => x.kind === k)).slice(0, MAX);
    fill(SHELVES.info, info.map((x) => card(x.r, x.kind)));
  }
  load();

  global.FindFitQuickPicks = { kindOf, nameOf, reload: load };
})(typeof window !== 'undefined' ? window : globalThis);
