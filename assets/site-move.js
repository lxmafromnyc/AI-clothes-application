/* =========================================================
   Fynd — one address: GitHub Pages hands over to the Vercel copy

   Fynd is served twice from this repository: by GitHub Pages
   (https://lxmafromnyc.github.io/AI-clothes-application/) and by Vercel
   (https://ai-clothes-application.vercel.app), which also runs the API
   and is the one site the browser extension and the session cookie
   belong to. Every page loads this script first, before anything else
   in its <head>.

   On the Pages copy (that exact host, under the project's path) it sends
   the visit to the same page on Vercel with location.replace, so the
   Pages address is not left in the tab's history:

     /AI-clothes-application/<page>?<query>#<fragment>
       → https://ai-clothes-application.vercel.app/<page>?<query>#<fragment>

   The path, the whole query and the fragment are kept as they are
   (#guide, #fynd-chart=…, #fynd-garment=… and any other). A fragment
   never reaches a server.

   The two copies are different origins, so this tab's Step 1 garment
   (sessionStorage) and the garments remembered on the device
   (localStorage fynd_closet_v2) can't be read across. So the hand-over
   carries them once, in the fragment only, never in the query:

     #fynd-carry=<base64url JSON>[.<the original fragment, without its #>]

     { k: 'fynd-carry', v: 1,
       reference: { type, garment } | null,          this tab's Step 1 garment, as kept
       pick: { url, name, brand, named } | null,     what its card needs to name it
       closet: [item, …] }                           the device's remembered garments
       omitted: { reference: true, closet: n }       optional: what had no room in the carry

   Nothing here checks it: Find Fit does (assets/find-fit-reference.js,
   with the fit profile's own validator and the closet's own), and offers
   it to the shopper before anything is used. When the carry is larger
   than MAX_CARRY, remembered garments are left out first, then the garment
   itself only if it alone doesn't fit; what was left out is said in the
   carry (omitted), and Find Fit tells the shopper.

   Everywhere else (Vercel, a local server, a test server) it changes
   nothing, except this: a #fynd-carry=… in the address as the page opens
   is moved into this tab's sessionStorage (fynd:find-fit:carry, for Find
   Fit to offer when the shopper gets there, on this page or a later one)
   and taken out of the address at once with replaceState, which puts the
   original fragment back for the page's own scripts to read. A carry is
   never sent anywhere, and is offered, never used, until the shopper
   chooses it.
   ========================================================= */

(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else {
    root.FyndSiteMove = api;
    api.run(root);
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const PAGES_HOST = 'lxmafromnyc.github.io';
  const PAGES_BASE = '/AI-clothes-application';
  const TARGET = 'https://ai-clothes-application.vercel.app';
  const PREFIX = '#fynd-carry=';
  const STASH_KEY = 'fynd:find-fit:carry';
  const MAX_CARRY = 16000;
  /* the keys the Pages copy keeps Step 1 and the closet under (assets/find-fit-reference.js) */
  const REFERENCE_KEY = 'fynd:find-fit:reference';
  const PICK_KEY = 'fynd:find-fit:reference-pick';
  const CLOSET_KEY = 'fynd_closet_v2';
  const CLOSET_FIELDS = ['id', 'url', 'brandId', 'code', 'recordId', 'name', 'brand', 'type', 'line', 'size', 'savedAt', 'validatedAt', 'status', 'problem'];

  /* the Vercel address for a Pages page, or null when this isn't the Pages copy of Fynd */
  function targetFor(loc) {
    if (!loc || loc.hostname !== PAGES_HOST || loc.protocol !== 'https:') return null;
    const p = String(loc.pathname || '');
    if (p !== PAGES_BASE && p.indexOf(`${PAGES_BASE}/`) !== 0) return null;
    const rest = p.slice(PAGES_BASE.length) || '/';
    return `${TARGET}${rest}${loc.search || ''}`;
  }

  function toBase64Url(text) {
    const bytes = new TextEncoder().encode(text);
    let bin = '';
    bytes.forEach((b) => { bin += String.fromCharCode(b); });
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  const read = (store, key) => {
    try { return JSON.parse(store.getItem(key) || 'null'); } catch (err) { return null; }
  };
  const plain = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
  const textOr = (v) => (typeof v === 'string' ? v : null);

  /* what this tab and device hold, in the carry's shape (unchecked: Find Fit checks it), or null */
  function collect(session, local) {
    const ref = session ? read(session, REFERENCE_KEY) : null;
    const reference = plain(ref) && typeof ref.type === 'string' && plain(ref.garment) ? { type: ref.type, garment: ref.garment } : null;
    const p = reference && session ? read(session, PICK_KEY) : null;
    const pick = plain(p) ? Object.assign({ url: textOr(p.url), name: textOr(p.name), brand: textOr(p.brand) }, p.named === true ? { named: true } : {}) : null;
    const c = local ? read(local, CLOSET_KEY) : null;
    const closet = plain(c) && Array.isArray(c.items)
      ? c.items.slice(0, 3).filter(plain).map((i) => {
        const out = {};
        CLOSET_FIELDS.forEach((f) => { if (i[f] !== undefined) out[f] = i[f]; });
        return out;
      })
      : [];
    if (!reference && !closet.length) return null;
    return { k: 'fynd-carry', v: 1, reference, pick, closet };
  }
  /* the encoded carry, within MAX_CARRY. The garment is kept whenever it fits: remembered garments
     are left out first, one at a time from the last, and then, only if it still doesn't fit, the
     garment itself. Whatever is left out is said in the carry (omitted: { reference, closet }), so
     Find Fit never says everything came when it didn't */
  function encode(carry) {
    if (!carry) return '';
    const all = carry.closet || [];
    const attempt = (withReference, n) => {
      const out = { k: 'fynd-carry', v: 1, reference: withReference ? carry.reference : null, pick: withReference ? carry.pick : null, closet: all.slice(0, n) };
      const omitted = Object.assign(carry.reference && !withReference ? { reference: true } : {}, n < all.length ? { closet: all.length - n } : {});
      if (Object.keys(omitted).length) out.omitted = omitted;
      return toBase64Url(JSON.stringify(out));
    };
    for (const withReference of carry.reference ? [true, false] : [false]) {
      for (let n = all.length; n >= 0; n -= 1) {
        const text = attempt(withReference, n);
        if (text.length <= MAX_CARRY) return text;
      }
    }
    return '';
  }
  /* the fragment to arrive with: the carry first, the original fragment kept after it */
  function fragmentFor(hash, carried) {
    const h = String(hash || '');
    if (!carried) return h;
    return `${PREFIX}${carried}${h.length > 1 ? `.${h.slice(1)}` : ''}`;
  }
  /* { carry, rest } from a fragment that begins with the carry, else null. The carry is base64url
     only, so the first '.' ends it; anything malformed or oversized is dropped, the rest kept */
  function split(hash) {
    const h = String(hash || '');
    if (h.indexOf(PREFIX) !== 0) return null;
    const body = h.slice(PREFIX.length);
    const dot = body.indexOf('.');
    const carry = dot < 0 ? body : body.slice(0, dot);
    const rest = dot < 0 ? '' : body.slice(dot + 1);
    const ok = carry.length > 0 && carry.length <= MAX_CARRY && /^[A-Za-z0-9_-]+$/.test(carry);
    return { carry: ok ? carry : null, rest: rest ? `#${rest}` : '' };
  }

  function run(win) {
    const loc = win.location;
    const target = targetFor(loc);
    if (target) {
      let carried = '';
      try { carried = encode(collect(win.sessionStorage, win.localStorage)); } catch (err) { carried = ''; }
      win.location.replace(`${target}${fragmentFor(loc.hash, carried)}`);
      return;
    }
    const got = split(loc.hash);
    if (!got) return;
    try {
      if (got.carry) win.sessionStorage.setItem(STASH_KEY, got.carry);
    } catch (err) { /* nothing kept: nothing will be offered */ }
    try { win.history.replaceState(win.history.state, '', `${loc.pathname}${loc.search}${got.rest}`); } catch (err) { /* left as it is */ }
  }

  return { PAGES_HOST, PAGES_BASE, TARGET, PREFIX, STASH_KEY, MAX_CARRY, targetFor, collect, encode, fragmentFor, split, run };
});
