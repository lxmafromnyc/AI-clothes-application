/* =========================================================
   Fynd extension — is this page one clothing product? (the universal
   "Check Fit with Fynd" button only)

   Loaded by onpage.js's universal registration (background.js, only after
   the shopper turns on "Auto-show Check Fit on clothing sites" and Chrome
   grants https://* (every https site)), and by the worker and the Fit panel for pageKey.

   detect(doc, loc) answers one question, conservatively: does this page
   show a single clothing product a shopper could pick a size of? Yes only
   when every one of these holds:

     the address   not a search engine, video, mail or social site; not a
                   store's home page; not a cart, bag, checkout, search,
                   account, sign-in, wishlist or order page
     one product   the page's own structured data says it is a product
                   (schema.org Product / ProductGroup in JSON-LD or
                   microdata, or og:type product) — and names one product
                   only: a listing (ItemList, CollectionPage,
                   SearchResultsPage, several products) is never one
     clothing      the product's own name, category or breadcrumb names a
                   kind of clothing (hoodie, sweatshirt, jacket, jeans…)
     sizes         a visible size selector — a group the page itself labels
                   "size", whose options are mostly clothing sizes, at least
                   three of them — or clothing sizes in the product's own
                   structured data

   Structured data saying "Product" is never enough on its own, and letters
   such as S, M and L count only inside a group the page labels as sizes.
   Anything uncertain is a no.

   It only looks: it reads the page's structured data, its meta tags, its
   heading and the words of its size options, in this page, and returns
   { product, anchor } — anchor the size selector it found (where the button
   may sit beside it), or null. It changes nothing, clicks nothing, reads no
   form field's value, keeps nothing, and sends nothing anywhere.

   pageKey(href) is a short hash of a page's origin, path and query (never
   its hash): how the Fit panel checks that the page it reads is the page
   the button was clicked on — a shop that names its product in the query
   (/p?id=123) included — without the address itself being kept
   (background.js keepPress).
   ========================================================= */

/* exported FyndClothingPage */
const FyndClothingPage = (function () {
  'use strict';

  /* sites that are never a shop's product page, whatever they show */
  const NOT_SHOPS = /(^|\.)(google\.[a-z.]+|youtube\.com|youtu\.be|gmail\.com|googlemail\.com|bing\.com|duckduckgo\.com|yahoo\.com|facebook\.com|instagram\.com|twitter\.com|x\.com|tiktok\.com|reddit\.com|wikipedia\.org|github\.com|linkedin\.com|pinterest\.com)$/i;
  /* pages of a shop that are never one product */
  const NOT_PRODUCT_PATH = /(^|\/)(cart|basket|bag|shopping-bag|checkout|search|account|my-account|login|signin|sign-in|register|wishlist|favorites|favourites|orders?)(\/|$|\.)/i;
  /* a category or collection page, unless its path also names one product (Shopify's /collections/x/products/y) */
  const LISTING_PATH = /(^|\/)(collections?|category|categories|c|catalog|catalogue|browse)(\/|$)/i;
  const PRODUCT_PATH = /(^|\/)(products?|p|pd|item|items|dp)(\/|$)/i;
  /* a locale alone ("/us/en/", "/en-gb") is a home page */
  const LOCALE = /^[a-z]{2}([-_][a-z]{2,4})?$/i;

  const APPAREL = /\b(hoodies?|hoody|sweatshirts?|sweaters?|pullovers?|cardigans?|jumpers?|fleeces?|t-?shirts?|tees?|shirts?|overshirts?|polos?|blouses?|tops?|tank tops?|camisoles?|jackets?|coats?|parkas?|anoraks?|blazers?|vests?|gilets?|dress(es)?|skirts?|jeans|denim|pants|trousers|chinos|joggers|sweatpants|leggings|shorts|jumpsuits?|rompers?|bodysuits?|knitwear|outerwear|apparel|clothing|activewear|loungewear|sweatsuits?|tracksuits?)\b/i;

  /* clothing sizes: letter sizes, spelled out or short, and (only inside a size group) numeric ones */
  const LETTER = /^(xxxs|xxs|xs|s|m|l|xl|xxl|xxxl|[2-6]xs|[2-6]xl|x-?small|small|medium|large|x-?large|xx-?large|xxx-?large|extra small|extra large|petite|tall)$/i;
  const NUMERIC = /^(00|0|[2468]|1[02468]|2[02468]|[2-5][0-9]|[2-5][0-9]\s*[x\/]\s*[2-3][0-9]|w?[2-4][0-9](\s*l[2-3][0-9])?)$/i;
  const cleanSize = (t) => String(t || '').replace(/\s+/g, ' ').trim().replace(/\s*(\(.*\)|–.*|-\s*(sold out|out of stock|low stock).*)$/i, '').trim();

  const typesOf = (node) => {
    const t = node && node['@type'];
    return (Array.isArray(t) ? t : [t]).filter((x) => typeof x === 'string').map((x) => x.replace(/^(https?:\/\/)?schema\.org\//i, '').replace(/^schema:/i, ''));
  };
  const textOf = (v) => {
    if (typeof v === 'string') return v;
    if (Array.isArray(v)) return v.map(textOf).join(' ');
    if (v && typeof v === 'object') return textOf(v.name || v['@value'] || '');
    return '';
  };

  /* every JSON-LD node, flattened out of arrays and @graph — a bounded amount, parse errors skipped */
  function jsonLd(doc) {
    const nodes = [];
    const scripts = [...doc.querySelectorAll('script[type="application/ld+json"]')].slice(0, 30);
    const walk = (v, depth) => {
      if (!v || typeof v !== 'object' || depth > 4 || nodes.length > 400) return;
      if (Array.isArray(v)) { v.forEach((x) => walk(x, depth + 1)); return; }
      nodes.push({ node: v, depth });
      if (Array.isArray(v['@graph'])) v['@graph'].forEach((x) => walk(x, depth + 1));
    };
    scripts.forEach((s) => {
      const raw = s.textContent || '';
      if (raw.length > 300000) return;
      try { walk(JSON.parse(raw), 0); } catch (err) { /* not JSON: not this page's word */ }
    });
    return nodes.map((x) => x.node);
  }

  function visible(el) {
    if (!el || !el.getClientRects || !el.getClientRects().length) return false;
    const view = el.ownerDocument && el.ownerDocument.defaultView;
    const s = view ? view.getComputedStyle(el) : null;
    return !s || (s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) !== 0);
  }

  /* a group the page itself labels as sizes: by its own attributes, its legend or aria-labelledby, or a short
     "Size" label just before it. Only these are looked at — never every element of the page */
  const SIZE_LABEL = /^\s*((select|choose|pick)\s+)?((a|your)\s+)?sizes?\b/i;
  const short = (el) => Boolean(el) && el.childElementCount < 4 && (el.textContent || '').length <= 40;
  function ownSize(el) {
    const own = [el.getAttribute('aria-label'), el.getAttribute('name'), el.id, el.getAttribute('data-testid'), el.getAttribute('data-test'), typeof el.className === 'string' ? el.className : ''].filter(Boolean).join(' ');
    if (/size/i.test(own) && !/font-?size|size-?(chart|guide)|sizing-?guide/i.test(own)) return true;
    const by = el.getAttribute('aria-labelledby');
    if (by) { const l = el.ownerDocument.getElementById(by.split(/\s+/)[0]); if (short(l) && SIZE_LABEL.test(l.textContent || '')) return true; }
    const legend = el.querySelector && el.querySelector(':scope > legend');
    return Boolean(legend && short(legend) && SIZE_LABEL.test(legend.textContent || ''));
  }
  function sizeGroups(doc) {
    const out = new Set();
    [...doc.querySelectorAll('select, fieldset, [role="radiogroup"], [role="listbox"], [aria-label*="size" i], [id*="size" i], [class*="size" i], [name*="size" i], [data-testid*="size" i]')]
      .slice(0, 300).forEach((el) => { if (ownSize(el)) out.add(el); });
    /* a "Size" label, then the options: the element after it, or the two together in one parent */
    [...doc.querySelectorAll('label, legend, h2, h3, h4, h5, h6, dt, p, span, strong')].slice(0, 3000).forEach((l) => {
      if (!short(l) || !SIZE_LABEL.test(l.textContent || '')) return;
      if (l.nextElementSibling) out.add(l.nextElementSibling);
      if (l.parentElement && l.parentElement.childElementCount <= 4) out.add(l.parentElement);
    });
    return [...out];
  }
  const OPTIONS = 'button, [role="radio"], [role="option"], input[type="radio"], option, li';
  function optionWords(el) {
    if (el.tagName === 'INPUT') {
      const l = el.labels && el.labels[0];
      return (l && l.textContent) || el.getAttribute('aria-label') || '';
    }
    return el.getAttribute('aria-label') && !(el.textContent || '').trim() ? el.getAttribute('aria-label') : (el.textContent || '');
  }
  /* the page's size selector: a visible, size-labelled group whose options are mostly clothing sizes, three or more */
  function sizeSelector(doc) {
    const groups = sizeGroups(doc);
    let best = null;
    for (const g of groups) {
      if (!visible(g)) continue;
      const opts = [...g.querySelectorAll(OPTIONS)].slice(0, 80).filter((o) => !o.querySelector(OPTIONS));
      const words = opts.map((o) => cleanSize(optionWords(o))).filter((w) => w && w.length <= 16 && !/^(select|choose|pick)\b/i.test(w));
      if (words.length < 3) continue;
      const sizes = [...new Set(words.filter((w) => LETTER.test(w) || NUMERIC.test(w)).map((w) => w.toUpperCase()))];
      const letters = sizes.filter((w) => LETTER.test(w));
      if (sizes.length < 3 || sizes.length / new Set(words.map((w) => w.toUpperCase())).size < 0.6) continue;
      /* numbers alone (quantities, ratings) only with at least one letter size or a select named for sizes */
      if (!letters.length && !(g.tagName === 'SELECT' && /size/i.test(`${g.name} ${g.id}`))) continue;
      /* the smallest such group: the options' own list, not a wrapper around half the page */
      if (!best || best.contains(g)) best = g;
    }
    return best;
  }

  function structuredSizes(products) {
    const out = new Set();
    const add = (v) => { (Array.isArray(v) ? v : [v]).forEach((x) => { const w = cleanSize(textOf(x)); if (LETTER.test(w)) out.add(w.toUpperCase()); }); };
    products.forEach((p) => {
      add(p.size);
      (Array.isArray(p.hasVariant) ? p.hasVariant : []).slice(0, 100).forEach((v) => add(v && v.size));
      (Array.isArray(p.additionalProperty) ? p.additionalProperty : []).forEach((a) => { if (a && /size/i.test(textOf(a.name))) add(a.value); });
    });
    return out.size;
  }

  function addressSays(loc) {
    if (!loc || loc.protocol !== 'https:') return 'not https';
    if (NOT_SHOPS.test(loc.hostname)) return 'not a shop';
    const path = loc.pathname || '/';
    const parts = path.split('/').filter(Boolean);
    if (!parts.length || parts.every((p) => LOCALE.test(p) || /^(index|home)(\.html?)?$/i.test(p))) return 'home page';
    if (NOT_PRODUCT_PATH.test(path)) return 'cart, search or account page';
    if (LISTING_PATH.test(path) && !PRODUCT_PATH.test(path)) return 'a listing page';
    return null;
  }

  function detect(doc, loc) {
    const no = (reason) => ({ product: false, reason, anchor: null });
    const away = addressSays(loc);
    if (away) return no(away);
    const nodes = jsonLd(doc);
    const listing = nodes.some((n) => typesOf(n).some((t) => /^(ItemList|CollectionPage|SearchResultsPage|OfferCatalog)$/.test(t)) && !typesOf(n).includes('Product'));
    /* the products the page names at its top level (a ProductGroup's variants are one product) */
    const products = nodes.filter((n) => typesOf(n).some((t) => t === 'Product' || t === 'ProductGroup'));
    const variants = new Set(products.flatMap((p) => (Array.isArray(p.hasVariant) ? p.hasVariant : [])));
    const own = products.filter((p) => !variants.has(p));
    const names = new Set(own.map((p) => textOf(p.name).trim().toLowerCase()).filter(Boolean));
    const micro = [...doc.querySelectorAll('[itemtype*="schema.org/Product" i]')].filter((el) => !el.parentElement || !el.parentElement.closest('[itemtype*="schema.org/Product" i]'));
    const og = doc.querySelector('meta[property="og:type"]');
    const ogProduct = Boolean(og && /^(og:)?product(\.item)?$/i.test((og.getAttribute('content') || '').trim()));
    if (listing || names.size > 1 || micro.length > 1) return no('a listing of products');
    if (!own.length && !micro.length && !ogProduct) return no('no product data');

    /* what the product is, in the page's own words */
    const words = [];
    own.forEach((p) => words.push(textOf(p.name), textOf(p.category), textOf(p.additionalType)));
    micro.forEach((m) => { const n = m.querySelector('[itemprop="name"]'); if (n) words.push(n.textContent || ''); const c = m.querySelector('[itemprop="category"]'); if (c) words.push(c.getAttribute('content') || c.textContent || ''); });
    nodes.filter((n) => typesOf(n).includes('BreadcrumbList')).forEach((b) => (Array.isArray(b.itemListElement) ? b.itemListElement : []).slice(0, 8).forEach((e) => words.push(textOf(e && (e.name || e.item)))));
    ['og:title', 'product:category', 'product:type'].forEach((p) => { const m = doc.querySelector(`meta[property="${p}"]`); if (m) words.push(m.getAttribute('content') || ''); });
    const h1 = doc.querySelector('h1');
    if (h1) words.push(h1.textContent || '');
    const said = words.join(' ').replace(/\s+/g, ' ').slice(0, 4000);
    if (!APPAREL.test(said)) return no('not clothing');

    const anchor = sizeSelector(doc);
    if (!anchor && structuredSizes(own) < 2) return no('no clothing sizes');
    return { product: true, reason: null, anchor };
  }

  /* FNV-1a over the page's origin, path and query: the same page gives the same key, and the key gives back no address */
  function pageKey(href) {
    let u;
    try { u = new URL(href); } catch (err) { return null; }
    const s = `${u.origin}${u.pathname}`.toLowerCase() + u.search;
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    return h.toString(16).padStart(8, '0');
  }

  return { detect, pageKey, addressSays };
})();
