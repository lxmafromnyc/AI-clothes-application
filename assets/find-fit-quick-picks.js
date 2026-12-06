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

   Which records, from the server's own answer (GET ?records=1):

     Ready to compare   `comparable`: records.summary's answer — a checked,
                        approved record with at least one garment
                        measurement the schema lets be compared
     View size guide    no garment measurements at all, and the brand's
                        body-size chart (`bodyGuide`): informational,
                        never compared (the item card's body-only state)

   Anything else — a record with unapproved or incomplete garment
   measurements — is left out: never shown to fill the row. Only the
   hoodies and sweatshirts Fynd focuses on, at most six, the comparable
   ones first. When no record qualifies, or the list can't be read, the
   row stays hidden.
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

  /* what a record may be offered as, from the server's own words; null to leave it out */
  function kindOf(r) {
    if (!r || !RECORD_ID.test(r.id) || !https(r.url) || !text(r.brand) || !text(r.name) || !KINDS[r.category]) return null;
    if (r.comparable === true && r.garment === 'verified') return 'ready';
    if (r.comparable !== true && r.garment === 'none' && r.bodyGuide === true) return 'guide';
    return null;
  }
  const WORDS = {
    ready: { badge: 'Ready to compare', action: 'Compare' },
    guide: { badge: 'Body-size guide only', action: 'View size guide' }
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
    const records = got && got.ok && got.data && Array.isArray(got.data.records) ? got.data.records : [];
    const picks = records.map((r) => ({ r, kind: kindOf(r) })).filter((x) => x.kind);
    const ordered = picks.filter((x) => x.kind === 'ready').concat(picks.filter((x) => x.kind === 'guide')).slice(0, MAX);
    list.replaceChildren(...ordered.map((x) => card(x.r, x.kind)));
    /* the heading promises only what the row holds: comparison only when the server said a record allows it */
    const title = $('ffk-title');
    if (title) title.textContent = ordered.some((x) => x.kind === 'ready') ? 'Quick picks' : 'Browse size guides';
    box.hidden = ordered.length === 0;
  }
  load();

  global.FindFitQuickPicks = { kindOf, nameOf, reload: load };
})(typeof window !== 'undefined' ? window : globalThis);
