/* =========================================================
   Fynd — a product's preview, from its link: Find Fit steps 1 and 2

   Product identity and sizing evidence are separate. A link pasted in
   either step gets a product card at once, whatever its size chart
   turns out to be: what the product is called, its photo, who sells it
   and where it lives. Nothing here is a measurement, a size or a
   verification, and a preview is never sizing evidence: what can be
   compared is still decided only by the chart lookup and the engine.

     fromUrl(url, opts)        the card from the address alone, at once:
                               a title read from the path (ids, file
                               extensions, query and fragment dropped;
                               "Product from <host>" when the path names
                               nothing), the retailer from Fynd's list of
                               stores (brand-stores.js) else the host.
                               The product's brand is null unless
                               opts.brandFor(host) names one — an
                               explicit single-brand mapping already
                               held elsewhere (api/_sizing/schema.js
                               OFFICIAL_HOSTS, server-side). A retailer is
                               never taken as the product's brand.
     fromHtml(html, url, opts) the same card, from a page the server was
                               already permitted to read (page-access.js):
                               JSON-LD Product (single, array, @graph,
                               several blocks; malformed ones skipped),
                               Open Graph, product:brand, twitter:*,
                               <title> and the canonical link. In order:
                                 title     Product name, og:title,
                                           twitter:title, <title>, path
                                 brand     Product brand, product:brand,
                                           opts.brandFor, else null —
                                           never og:site_name
                                 retailer  og:site_name, Fynd's store
                                           list, host
                                 image     Product image, og:image,
                                           twitter:image — https only;
                                           data:, javascript: and
                                           tracking pixels refused
                                 canonical a canonical link on the same
                                           site, else null
     normalise(p)              a preview as it came over the network,
                               held to the same shape, or null
     merge(base, next)         base, with what next found
     request(url, fetcher)     one metadata request per link for the
                               life of the page: the same link never
                               asks twice
     where(p)                  "Aritzia · aritzia.com", or the host alone

   The shape, always: { title (never empty), brand|null, retailer,
   image|null, url (as given), canonicalUrl|null, sourceDomain,
   previewSource: 'og_jsonld' | 'url_slug', sku|null, category|null,
   verified: false }. Shared with the server (api/_sizing/chart.js), so
   a page reads the same either way.
   ========================================================= */

(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.FyndProductPreview = api;
})(typeof window !== 'undefined' ? window : null, function (root) {
  'use strict';

  /* said on every card made from a link: never "verified", whatever was read */
  const TRUST = 'From external link · Not verified';
  const SOURCES = ['og_jsonld', 'url_slug'];
  const MAX_URL = 2000;
  const MAX_TITLE = 120;

  /* ---------- the address ---------- */

  /* an http(s) address with a real host and no credentials, as a URL, or null */
  function httpUrl(raw, base) {
    if (typeof raw !== 'string' || !raw.trim() || raw.length > MAX_URL) return null;
    let u;
    try { u = base ? new URL(raw.trim(), base) : new URL(raw.trim()); } catch (err) { return null; }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    if (u.username || u.password) return null;
    const host = u.hostname.toLowerCase().replace(/\.$/, '');
    if (!host.includes('.') || !/[a-z]/.test(host)) return null;
    return u;
  }
  const siteOf = (host) => String(host || '').toLowerCase().replace(/\.$/, '').replace(/^www\d*\./, '');

  /* Fynd's own list of stores (brand-stores.js): a store's name by its home page's site. A store
     is a retailer, never the brand of what it sells */
  let stores = null;
  function storeList() {
    if (stores) return stores;
    let lib = root && root.FyndBrandStores;
    if (!lib && typeof require === 'function') { try { lib = require('./brand-stores'); } catch (err) { lib = null; } }
    if (!lib || !Array.isArray(lib.BRANDS)) return new Map();
    stores = new Map();
    lib.BRANDS.forEach((b) => { const u = httpUrl(b.home); if (u) stores.set(siteOf(u.hostname), b.name); });
    return stores;
  }
  const retailerFor = (host) => storeList().get(siteOf(host)) || null;

  /* ---------- text ---------- */

  const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };
  function decode(t) {
    return String(t).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+|#39);/gi, (all, e) => {
      const k = e.toLowerCase();
      if (k[0] === '#') {
        const n = k[1] === 'x' ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10);
        return Number.isFinite(n) && n > 31 && n < 0x110000 ? String.fromCodePoint(n) : ' ';
      }
      return Object.prototype.hasOwnProperty.call(ENTITIES, k) ? ENTITIES[k] : all;
    });
  }
  /* plain, short text: tags gone, entities read, control characters and runs of space collapsed */
  function clean(v, max) {
    if (typeof v !== 'string' && typeof v !== 'number') return null;
    const t = decode(String(v).replace(/<[^>]*>/g, ' '))
      .replace(/[\u0000-\u001f\u007f\u200b-\u200f\u2028-\u202e]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!t) return null;
    return t.length > (max || MAX_TITLE) ? `${t.slice(0, (max || MAX_TITLE) - 1)}…` : t;
  }

  /* ---------- the title a path gives ---------- */

  /* path parts that name a kind of page, never the product */
  const GENERIC = new Set(['product', 'products', 'p', 'pd', 'dp', 'ip', 'prd', 't', 'shop', 'store', 'item', 'items', 'buy', 'view', 'detail', 'details',
    'collections', 'collection', 'catalog', 'catalogue', 'category', 'categories', 'c', 'clothing', 'apparel', 'men', 'mens', 'women', 'womens', 'kids',
    'index', 'home', 'html', 'en', 'us', 'uk', 'ca', 'au', 'gp', 'goods', 'listing', 'listings', 'itm', 'a', 's',
    /* a page's kind in a shop's own address (Gap's /browse/, H&M's productpage.<id>.html) */
    'browse', 'productpage', 'productdetail', 'productdetails', 'page', 'pages', 'pdp', 'sku', 'search', 'results', 'all', 'sale']);
  const MARKET = /^[a-z]{2}(?:[_-][a-z]{2})?$/i;
  /* a word worth keeping: letters (any script), a short number ("501") or a short size-like mix
     ("2xl"); an id — a long number, or letters and digits run together past four characters
     ("p00761810", "FN3859", "00eeWNwD") — is not */
  function keepToken(t) {
    if (!t) return false;
    if (/^\d+$/.test(t)) return t.length <= 3;
    if (/\d/.test(t)) return t.length <= 4 && /\p{L}/u.test(t);
    return /\p{L}/u.test(t);
  }
  function words(segment) {
    let s;
    try { s = decodeURIComponent(segment); } catch (err) { s = segment; }
    /* a page's file ending, a script's as much as a document's (Gap's "product.do"), is never part of a name */
    s = s.replace(/\.(html?|xhtml|shtml|php|aspx?|jspx?|jsf|cfm|htm|do|action|cgi|pl)$/i, '');
    if (MARKET.test(s) || GENERIC.has(s.toLowerCase())) return [];
    const tokens = s.split(/[-_+\s.,~]+/).filter(keepToken);
    /* generic words alone, once the ids went ("product", "product-detail", "item.view") name nothing */
    if (tokens.every((t) => GENERIC.has(t.toLowerCase()))) return [];
    return tokens.some((t) => /\p{L}{2,}/u.test(t)) ? tokens : [];
  }
  const titleCase = (tokens) => tokens.map((t) => (/^\p{Ll}/u.test(t) ? t[0].toUpperCase() + t.slice(1) : t)).join(' ');
  /* the most telling part of the path: the one with the most words (the later on a tie) */
  function slugTitle(u) {
    const parts = u.pathname.split('/').filter(Boolean);
    let best = [];
    parts.forEach((p) => { const w = words(p); if (w.length && w.length >= best.length) best = w; });
    return best.length ? clean(titleCase(best), MAX_TITLE) : null;
  }

  /* ---------- images and the canonical link ---------- */

  /* a photo that can be shown: https (or made so by the page's own https address), never data:,
     javascript: or a tracking pixel */
  const PIXEL_PATH = /(^|[/_.-])(pixel|spacer|blank|1x1|transparent|tracking|beacon|clear)\.(gif|png|jpe?g|webp)$/i;
  const PIXEL_HOST = /(^|\.)(facebook\.com|doubleclick\.net|google-analytics\.com|googletagmanager\.com|bat\.bing\.com|analytics\.[a-z.]+|pixel\.[a-z.]+)$/i;
  function imageUrl(raw, base) {
    if (typeof raw !== 'string') return null;
    const t = raw.trim();
    if (!t || /^(data|javascript|blob|file|vbscript):/i.test(t)) return null;
    const u = httpUrl(t, base);
    if (!u || u.protocol !== 'https:') return null;
    if (PIXEL_HOST.test(u.hostname) || PIXEL_PATH.test(u.pathname) || /\/(tr|pixel|beacon|track)\/?$/i.test(u.pathname)) return null;
    const w = u.searchParams.get('width') || u.searchParams.get('w');
    const h = u.searchParams.get('height') || u.searchParams.get('h');
    if ((w === '1' || w === '0') && (h === '1' || h === '0')) return null;
    if (/["'<>\s]/.test(u.toString())) return null;
    return u.toString();
  }
  /* a canonical link on the page's own site (www. or not), else null: never another domain's */
  function canonicalUrl(raw, pageUrl) {
    const page = httpUrl(pageUrl);
    const u = page && httpUrl(raw, page.toString());
    if (!u || siteOf(u.hostname) !== siteOf(page.hostname)) return null;
    if (page.protocol === 'https:' && u.protocol !== 'https:') return null;
    u.hash = '';
    return u.toString();
  }

  /* ---------- from the address alone ---------- */

  function fromUrl(raw, opts) {
    const u = httpUrl(raw);
    if (!u) return null;
    const host = u.hostname.toLowerCase().replace(/\.$/, '');
    const site = siteOf(host);
    const brandFor = opts && typeof opts.brandFor === 'function' ? opts.brandFor : null;
    return {
      title: slugTitle(u) || `Product from ${site}`,
      brand: (brandFor && clean(brandFor(host), 80)) || null,
      retailer: retailerFor(host) || site,
      image: null,
      url: raw.trim(),
      canonicalUrl: null,
      sourceDomain: site,
      previewSource: 'url_slug',
      sku: null,
      category: null,
      verified: false
    };
  }

  /* ---------- from a page already read ---------- */

  function attrs(tag) {
    const out = {};
    const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
    let m;
    while ((m = re.exec(tag))) out[m[1].toLowerCase()] = m[2] !== undefined ? m[2] : m[3] !== undefined ? m[3] : m[4];
    return out;
  }
  function metaOf(html) {
    const meta = {};
    (html.match(/<meta\b[^>]*>/gi) || []).slice(0, 400).forEach((tag) => {
      const a = attrs(tag);
      const key = String(a.property || a.name || a.itemprop || '').toLowerCase();
      if (key && typeof a.content === 'string' && !(key in meta)) meta[key] = a.content;
    });
    let canonical = null;
    (html.match(/<link\b[^>]*>/gi) || []).slice(0, 200).some((tag) => {
      const a = attrs(tag);
      if (String(a.rel || '').toLowerCase().split(/\s+/).includes('canonical') && a.href) { canonical = a.href; return true; }
      return false;
    });
    const title = (/<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html) || [])[1] || null;
    return { meta, canonical, title };
  }

  const isType = (n, t) => [].concat(n['@type'] || []).some((x) => String(x).replace(/^.*[/#]/, '') === t);
  /* the first Product (else ProductGroup) in any JSON-LD block: a single object, an array or a @graph */
  function productNode(html) {
    const blocks = html.match(/<script\b[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>[\s\S]*?<\/script\s*>/gi) || [];
    const nodes = [];
    blocks.slice(0, 20).forEach((block) => {
      const json = block.replace(/^<script\b[^>]*>/i, '').replace(/<\/script\s*>$/i, '').trim();
      let data;
      try { data = JSON.parse(json); } catch (err) { return; }
      const walk = (n, depth) => {
        if (!n || typeof n !== 'object' || depth > 5 || nodes.length > 200) return;
        if (Array.isArray(n)) { n.forEach((x) => walk(x, depth + 1)); return; }
        nodes.push(n);
        if (n['@graph']) walk(n['@graph'], depth + 1);
      };
      walk(data, 0);
    });
    return nodes.find((n) => isType(n, 'Product')) || nodes.find((n) => isType(n, 'ProductGroup')) || null;
  }
  const first = (v) => (Array.isArray(v) ? v.find((x) => x !== null && x !== undefined) : v);
  const nameOf = (v) => { const x = first(v); return x && typeof x === 'object' ? clean(x.name, 80) : clean(x, 80); };
  const imageOf = (v, base) => {
    const list = [].concat(v || []);
    for (const x of list.slice(0, 10)) {
      const src = x && typeof x === 'object' ? (x.url || x.contentUrl || x['@id']) : x;
      const ok = imageUrl(typeof src === 'string' ? src : '', base);
      if (ok) return ok;
    }
    return null;
  };

  function fromHtml(html, pageUrl, opts) {
    const o = opts || {};
    const given = typeof o.url === 'string' && httpUrl(o.url) ? o.url : pageUrl;
    const base = fromUrl(given, o);
    if (!base) return null;
    const page = httpUrl(pageUrl) ? pageUrl : given;
    if (typeof html !== 'string' || !html) return base;
    const text = html.length > 3000000 ? html.slice(0, 3000000) : html;
    const product = productNode(text);
    const { meta, canonical, title } = metaOf(text);
    const found = {
      title: (product && clean(product.name)) || clean(meta['og:title']) || clean(meta['twitter:title']) || clean(title),
      brand: (product && nameOf(product.brand)) || clean(meta['product:brand'], 80),
      retailer: clean(meta['og:site_name'], 60),
      image: (product && imageOf(product.image, page)) || imageUrl(meta['og:image:secure_url'] || '', page) || imageUrl(meta['og:image'] || '', page)
        || imageUrl(meta['twitter:image'] || '', page) || imageUrl(meta['twitter:image:src'] || '', page),
      canonicalUrl: canonicalUrl(canonical || '', page),
      sku: product ? clean(first(product.sku || product.productID || product.mpn), 40) : null,
      category: product ? nameOf(product.category) : null
    };
    const any = Object.values(found).some(Boolean);
    return {
      title: found.title || base.title,
      brand: found.brand || base.brand,
      retailer: found.retailer || base.retailer,
      image: found.image,
      url: base.url,
      canonicalUrl: found.canonicalUrl,
      sourceDomain: base.sourceDomain,
      previewSource: any ? 'og_jsonld' : 'url_slug',
      sku: found.sku,
      category: found.category,
      verified: false
    };
  }

  /* ---------- on the page ---------- */

  /* a preview as it came over the network, held to the shape above (or null) */
  function normalise(p, url) {
    if (!p || typeof p !== 'object') return null;
    const own = httpUrl(typeof url === 'string' ? url : p.url);
    if (!own) return null;
    const title = clean(p.title);
    if (!title) return null;
    return {
      title,
      brand: clean(p.brand, 80),
      retailer: clean(p.retailer, 60) || siteOf(own.hostname),
      image: imageUrl(typeof p.image === 'string' ? p.image : ''),
      url: typeof url === 'string' ? url.trim() : String(p.url).trim(),
      canonicalUrl: canonicalUrl(typeof p.canonicalUrl === 'string' ? p.canonicalUrl : '', own.toString()),
      sourceDomain: siteOf(own.hostname),
      previewSource: SOURCES.includes(p.previewSource) ? p.previewSource : 'url_slug',
      sku: clean(p.sku, 40),
      category: clean(p.category, 80),
      verified: false
    };
  }
  /* base, with what next found: never a field next doesn't have, never another link */
  function merge(base, next) {
    if (!base) return next || null;
    if (!next || next.url !== base.url) return base;
    const out = Object.assign({}, base);
    ['title', 'brand', 'retailer', 'image', 'canonicalUrl', 'sku', 'category'].forEach((k) => { if (next[k]) out[k] = next[k]; });
    if (next.previewSource === 'og_jsonld') out.previewSource = 'og_jsonld';
    out.verified = false;
    return out;
  }
  /* one request per link for the life of the page: a link asked for before answers from the
     first answer (null when it failed), never by asking again */
  const asked = new Map();
  function request(url, fetcher) {
    if (typeof url !== 'string' || !httpUrl(url) || typeof fetcher !== 'function') return Promise.resolve(null);
    const key = url.trim();
    if (!asked.has(key)) {
      asked.set(key, Promise.resolve().then(() => fetcher(key)).then((got) => {
        const p = got && got.ok && got.data && got.data.preview;
        return normalise(p, key);
      }, () => null));
    }
    return asked.get(key);
  }
  /* where the product is sold: "Aritzia · aritzia.com", or the host alone */
  function where(p) {
    if (!p) return null;
    const r = p.retailer || null;
    const host = p.sourceDomain || null;
    if (!r) return host;
    return host && r.toLowerCase() !== host.toLowerCase() ? `${r} · ${host}` : r;
  }

  return { TRUST, SOURCES, fromUrl, fromHtml, normalise, merge, request, where, slugTitle: (url) => { const u = httpUrl(url); return u ? slugTitle(u) : null; }, imageUrl, canonicalUrl, retailerFor, _reset: () => asked.clear() };
});
