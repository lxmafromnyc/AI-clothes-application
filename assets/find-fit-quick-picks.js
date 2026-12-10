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

   Which records, and in which order, from the server's own answer
   (GET ?records=1, `browse`: api/_sizing/chart.js browseEvidence):

     1 Ready to compare   'ready', and `comparable`: a checked, approved
                          record with as many eligible garment measurements
                          as the engine needs to recommend (three, the chest
                          among them; an approved record with fewer is left
                          out)
     2 Garment measure-   'garment-stored': the brand's finished-garment
       ments stored ·     chart, stored but not approved — never compared
       not yet reviewed   (the item card holds it: shown, not compared)
     3 Body-size guide    'body-guide': no garment measurements, the
       only               brand's body-size chart; never compared

   Anything else — a review still open, a transcription Fynd hasn't read,
   a question about how it's measured, a missing chest — is left out:
   never shown to fill the row. Only the hoodies and sweatshirts Fynd
   focuses on, at most six. The heading says "Quick picks" only when a
   pick can be compared. When no pick can be, a lead line (#ffk-lead)
   says so before the picks and offers the way that compares now — the
   Paste Size Chart fallback (FindFitItem.openChartPaste) or the
   extension — so the row is never a way into a card that can't compare;
   the picks stay as they are, nothing unapproved becomes comparable.
   When no record qualifies, or the list can't be read, the row stays
   hidden.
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
    if (r.browse === 'ready' && r.comparable === true && r.garment === 'verified') return 'ready';
    if (r.browse === 'garment-stored' && r.comparable !== true && r.garment === 'unverified') return 'stored';
    if (r.browse === 'body-guide' && r.comparable !== true && r.garment === 'none' && r.bodyGuide === true) return 'guide';
    return null;
  }
  const ORDER = ['ready', 'stored', 'guide'];
  const WORDS = {
    ready: { badge: 'Ready to compare', action: 'Compare' },
    stored: { badge: 'Garment measurements stored · not yet reviewed', action: 'View measurements' },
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
    const ordered = ORDER.flatMap((k) => picks.filter((x) => x.kind === k)).slice(0, MAX);
    list.replaceChildren(...ordered.map((x) => card(x.r, x.kind)));
    /* the heading promises only what the row holds: comparison only when the server said a record allows it */
    const title = $('ffk-title');
    const ready = ordered.some((x) => x.kind === 'ready');
    if (title) title.textContent = ready ? 'Quick picks' : 'Browse size guides';
    /* with nothing here that can be compared, the row says so first and offers the way that
       compares now (the Paste Size Chart fallback): a pick is a guide to look at, not a start */
    const lead = $('ffk-lead');
    if (lead) lead.hidden = ready || ordered.length === 0;
    box.hidden = ordered.length === 0;
  }
  const pasteNow = $('ffk-paste');
  if (pasteNow) pasteNow.addEventListener('click', () => {
    const item = global.FindFitItem;
    if (item && typeof item.openChartPaste === 'function') item.openChartPaste(true);
  });
  load();

  global.FindFitQuickPicks = { kindOf, nameOf, reload: load };
})(typeof window !== 'undefined' ? window : globalThis);
