/* =========================================================
   Fynd — brands' own stores, for Find Fit step 2

   A short, curated list of clothing brands and the one thing Fynd can
   offer for each without a paid product search: a link to the brand's
   own site. Read by the page (assets/find-fit-search.js); UMD, so the
   test suite (scripts/test-brand-stores.js) reads the same list.

   recognize(words) names a brand only when the words name exactly ONE
   brand on this list — by its name, a listed alias (a common misspelling
   such as "lululemmon"), or a signature product listed for it ("super
   puff" is Aritzia's). No brand, or two ("nike vs adidas"), names none:
   Fynd never guesses which shop was meant and never asks several. A
   brand whose name is also an everyday word (Gap, Supreme) is named only
   when that word opens the words, alone or followed by a garment word:
   "Gap jeans", never "thigh gap jeans"; "Supreme hoodie", never "supreme
   comfort hoodie". H&M is named by "H&M" (or "h and m"), never "h m".

   shortcut(brand, words) is the link:
     search   the brand's own site search for the shopper's words, as
              typed. Only where the search address was opened in a
              browser on 2026-12-25 and showed that site's results for a
              test term (CHECKED below).
     site     where its search address could not be confirmed: Google's
              web search limited to the brand's own domain
              ("site:patagonia.com fleece"), said as a search via Google,
              never as the shop's own search.
     visit    the brand's official home page, for no words. Said as a
              store visit, never as a product search.

   discover(words) is Shop beyond Fynd's set for any words: Google
   Shopping's search, a few of these stores that sell the kind of
   clothing the words name (CONTEXTS, then BROAD), and every other store
   on the list after them. Only these stores, only these addresses.

   shoppingSearch(words) is the one link for any words, brand or none:
   Google Shopping's own product search for them, as Google Shopping's
   search box sends it (GET www.google.com/search with udm=28 and q,
   read from www.google.com/shopping on 2026-12-25). Built from that
   fixed address with URLSearchParams; nothing of Google's is fetched.

   Fynd lists no products from these stores: a link only opens the
   brand's own site. STOREFRONT_CHECKS records why no candidate's public
   Shopify predictive search (/search/suggest.json) could be used as of
   2026-12-26 — the basis for any future product search, which would need
   a store whose endpoint, robots.txt and terms all pass.

   No addresses come from anything the shopper types: every host here is
   fixed. Nothing here is a measurement, a size chart or a verification
   of a product; a link only opens the brand's site.
   ========================================================= */

(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.FyndBrandStores = api;
})(typeof window !== 'undefined' ? window : null, function () {
  'use strict';

  const CHECKED = '2026-12-25';

  /* id, name, aliases (folded: lowercase, accents gone, "&" read as "and"),
     signature products, home (the official home page), search (its site
     search, {q} the shopper's words) */
  const BRANDS = [
    /* DTC */
    { id: 'everlane', name: 'Everlane', aliases: ['everlane'], home: 'https://www.everlane.com/', search: 'https://www.everlane.com/search?q={q}' },
    { id: 'reformation', name: 'Reformation', aliases: ['reformation', 'the reformation'], home: 'https://www.thereformation.com/', search: 'https://www.thereformation.com/search?q={q}' },
    { id: 'gymshark', name: 'Gymshark', aliases: ['gymshark', 'gym shark'], home: 'https://www.gymshark.com/', search: 'https://www.gymshark.com/search?q={q}' },
    { id: 'allbirds', name: 'Allbirds', aliases: ['allbirds'], home: 'https://www.allbirds.com/', search: 'https://www.allbirds.com/search?q={q}' },
    /* bombas.com/search?q= opened a blank page: the home page only */
    { id: 'bombas', name: 'Bombas', aliases: ['bombas'], home: 'https://bombas.com/', search: null },
    { id: 'quince', name: 'Quince', aliases: ['quince'], home: 'https://www.quince.com/', search: 'https://www.quince.com/search?q={q}' },
    /* global / fast fashion. SHEIN's search answered a bot challenge: the home page only */
    { id: 'shein', name: 'SHEIN', aliases: ['shein'], home: 'https://us.shein.com/', search: null },
    { id: 'asos', name: 'ASOS', aliases: ['asos'], home: 'https://www.asos.com/us/', search: 'https://www.asos.com/us/search/?q={q}' },
    { id: 'fashion-nova', name: 'Fashion Nova', aliases: ['fashion nova', 'fashionnova'], home: 'https://www.fashionnova.com/', search: 'https://www.fashionnova.com/search?query={q}' },
    { id: 'boohoo', name: 'boohoo', aliases: ['boohoo'], home: 'https://us.boohoo.com/', search: 'https://us.boohoo.com/search?text={q}' },
    { id: 'prettylittlething', name: 'PrettyLittleThing', aliases: ['prettylittlething', 'pretty little thing', 'plt'], home: 'https://www.prettylittlething.us/', search: 'https://www.prettylittlething.us/search?text={q}' },
    { id: 'zara', name: 'Zara', aliases: ['zara'], home: 'https://www.zara.com/us/', search: 'https://www.zara.com/us/en/search?searchTerm={q}' },
    { id: 'hm', name: 'H&M', aliases: ['h and m'], home: 'https://www2.hm.com/en_us/index.html', search: 'https://www2.hm.com/en_us/search-results.html?q={q}' },
    { id: 'uniqlo', name: 'UNIQLO', aliases: ['uniqlo'], home: 'https://www.uniqlo.com/us/en/', search: 'https://www.uniqlo.com/us/en/search?q={q}' },
    /* classic / mall */
    { id: 'gap', name: 'Gap', aliases: ['gap'], commonWord: true, home: 'https://www.gap.com/', search: 'https://www.gap.com/browse/search.do?searchText={q}' },
    { id: 'old-navy', name: 'Old Navy', aliases: ['old navy', 'oldnavy'], home: 'https://oldnavy.gap.com/', search: 'https://oldnavy.gap.com/browse/search.do?searchText={q}' },
    { id: 'banana-republic', name: 'Banana Republic', aliases: ['banana republic'], home: 'https://bananarepublic.gap.com/', search: 'https://bananarepublic.gap.com/browse/search.do?searchText={q}' },
    { id: 'abercrombie', name: 'Abercrombie & Fitch', aliases: ['abercrombie and fitch', 'abercrombie', 'abercrombe'], home: 'https://www.abercrombie.com/shop/us', search: 'https://www.abercrombie.com/shop/us/search?searchTerm={q}' },
    /* activewear / outdoor */
    { id: 'nike', name: 'Nike', aliases: ['nike'], home: 'https://www.nike.com/', search: 'https://www.nike.com/w?q={q}' },
    { id: 'adidas', name: 'adidas', aliases: ['adidas'], home: 'https://www.adidas.com/us', search: 'https://www.adidas.com/us/search?q={q}' },
    { id: 'lululemon', name: 'lululemon', aliases: ['lululemon', 'lululemmon', 'lulu lemon'], home: 'https://shop.lululemon.com/', search: 'https://shop.lululemon.com/search?Ntt={q}' },
    { id: 'alo', name: 'Alo Yoga', aliases: ['alo yoga', 'alo'], home: 'https://www.aloyoga.com/', search: 'https://www.aloyoga.com/search?q={q}' },
    { id: 'vuori', name: 'Vuori', aliases: ['vuori'], home: 'https://vuoriclothing.com/', search: 'https://vuoriclothing.com/search?q={q}' },
    /* Patagonia's own search form gave /search/?q=, but the site was down for maintenance: not confirmed */
    { id: 'patagonia', name: 'Patagonia', aliases: ['patagonia', 'patgonia'], home: 'https://www.patagonia.com/home/', search: null },
    { id: 'the-north-face', name: 'The North Face', aliases: ['the north face', 'north face', 'tnf'], home: 'https://www.thenorthface.com/en-us', search: 'https://www.thenorthface.com/en-us/search?q={q}' },
    /* contemporary / luxury. Gucci's and Prada's search addresses answered "not found": home pages only;
       Supreme's site has no search */
    { id: 'aritzia', name: 'Aritzia', aliases: ['aritzia', 'aritza'], signatures: ['super puff'], home: 'https://www.aritzia.com/us/en/home', search: 'https://www.aritzia.com/us/en/search?q={q}' },
    { id: 'ralph-lauren', name: 'Ralph Lauren', aliases: ['ralph lauren', 'polo ralph lauren'], home: 'https://www.ralphlauren.com/', search: 'https://www.ralphlauren.com/search?q={q}' },
    { id: 'gucci', name: 'Gucci', aliases: ['gucci'], home: 'https://www.gucci.com/us/en/', search: null },
    { id: 'prada', name: 'Prada', aliases: ['prada'], home: 'https://www.prada.com/us/en.html', search: null },
    { id: 'louis-vuitton', name: 'Louis Vuitton', aliases: ['louis vuitton'], home: 'https://us.louisvuitton.com/eng-us/homepage', search: 'https://us.louisvuitton.com/eng-us/search/{q}' },
    { id: 'supreme', name: 'Supreme', aliases: ['supreme'], commonWord: true, home: 'https://us.supreme.com/', search: null },
    { id: 'stussy', name: 'Stüssy', aliases: ['stussy'], home: 'https://www.stussy.com/', search: 'https://www.stussy.com/search?q={q}' },
    /* marketplaces / resale. Amazon's search could not be opened here and ThredUp's own search address
       holds the shopper to women's clothing: home pages only. Revolve's site could not be reached at all,
       so it isn't listed */
    { id: 'nordstrom', name: 'Nordstrom', aliases: ['nordstrom'], home: 'https://www.nordstrom.com/', search: 'https://www.nordstrom.com/sr?keyword={q}' },
    { id: 'amazon', name: 'Amazon', aliases: ['amazon fashion', 'amazon'], home: 'https://www.amazon.com/', search: null },
    { id: 'depop', name: 'Depop', aliases: ['depop'], home: 'https://www.depop.com/', search: 'https://www.depop.com/search/?q={q}' },
    { id: 'poshmark', name: 'Poshmark', aliases: ['poshmark'], home: 'https://poshmark.com/', search: 'https://poshmark.com/search?query={q}' },
    { id: 'thredup', name: 'ThredUp', aliases: ['thredup', 'thred up'], home: 'https://www.thredup.com/', search: null },
    { id: 'stockx', name: 'StockX', aliases: ['stockx', 'stock x'], home: 'https://stockx.com/', search: 'https://stockx.com/search?s={q}' },
    { id: 'grailed', name: 'Grailed', aliases: ['grailed'], home: 'https://www.grailed.com/', search: 'https://www.grailed.com/shop?query={q}' }
  ];

  /* What was found for each Shopify predictive-search candidate when last checked, on 2026-12-26
     (first checked 2026-12-25), one request each: robots.txt first, the endpoint only where
     robots.txt allowed it, then the store's own terms (/policies/terms-of-service) only where the
     endpoint answered. None could be used, so Fynd searches none of them:
       robots-disallowed   robots.txt disallows /search (or every address with a query) for all agents
       robots-unreadable   robots.txt itself answered a bot challenge or a 429: no rules could be read
       no-endpoint         the endpoint answered 404: there is no predictive search to use
       terms-prohibit      robots.txt allows it and the endpoint answers, but the store's terms forbid
                           automated access (robots, spiders, scripts, crawling or scraping) */
  const STOREFRONT_CHECKS = {
    gymshark: 'robots-disallowed', vuori: 'robots-disallowed', 'buck-mason': 'robots-disallowed',
    'fashion-nova': 'robots-disallowed', stussy: 'robots-disallowed',
    bombas: 'robots-unreadable',
    skims: 'no-endpoint', quince: 'no-endpoint',
    kith: 'terms-prohibit', faherty: 'terms-prohibit', allbirds: 'terms-prohibit', alo: 'terms-prohibit', 'marine-layer': 'terms-prohibit'
  };

  const fold = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();
  const has = (said, phrase) => phrase && (` ${said} `).includes(` ${phrase} `);
  /* garment words: what may follow a brand whose name is also an everyday word ("gap jeans") */
  const GARMENTS = new Set(['hoodie', 'hoodies', 'sweatshirt', 'sweatshirts', 'crewneck', 'pullover', 'zip', 'tee', 'tees', 't', 'tshirt', 'shirt', 'shirts',
    'top', 'tops', 'tank', 'polo', 'jacket', 'jackets', 'coat', 'coats', 'puffer', 'parka', 'vest', 'fleece', 'sweater', 'sweaters', 'cardigan',
    'jeans', 'denim', 'pants', 'trousers', 'chinos', 'khakis', 'joggers', 'sweatpants', 'shorts', 'leggings', 'dress', 'dresses', 'skirt',
    'blazer', 'hat', 'cap', 'beanie', 'socks', 'shoes', 'sneakers', 'boots', 'bag', 'backpack']);
  /* A brand whose one-word name is also an everyday word (commonWord: "gap", "supreme") is named only when
     that word opens the words and nothing follows it, or a garment word does: "Gap jeans", "Supreme hoodie",
     "gap" — never "thigh gap jeans" or "supreme comfort hoodie". Every other alias counts anywhere, as a
     whole word or words. */
  function names(said, brand, alias) {
    const a = fold(alias);
    if (!brand.commonWord) return has(said, a);
    if (said !== a && !said.startsWith(`${a} `)) return false;
    const next = said.slice(a.length).trim().split(' ')[0];
    return !next || GARMENTS.has(next);
  }
  const collapse = (t) => String(t || '').replace(/\s+/g, ' ').trim();

  const byId = new Map(BRANDS.map((b) => [b.id, b]));

  /* the brands the words name: [] none, [one], or several (ambiguous) */
  function named(words) {
    const said = fold(words);
    if (!said) return [];
    return BRANDS.filter((b) => b.aliases.some((a) => names(said, b, a)) || (b.signatures || []).some((s) => has(said, fold(s))));
  }

  /* { state: 'one', brand } | { state: 'none' } | { state: 'ambiguous', brands } */
  function recognize(words) {
    const found = named(words);
    if (found.length === 1) return { state: 'one', brand: found[0] };
    if (found.length > 1) return { state: 'ambiguous', brands: found };
    return { state: 'none' };
  }

  const siteOf = (url) => { try { return new URL(url).hostname.replace(/^(www\d*|us|shop)\./, ''); } catch (err) { return null; } };

  /* Google's own web search for the words on one site only: GET www.google.com/search with
     q = "site:<domain> <words>", the operator Google documents for limiting results to a site
     (opened in a browser on 2026-12-29: it answers that site's pages). Built from that fixed
     address with URLSearchParams, the domain from the brand's own home page here, never from
     anything typed. A search of Google, said as one: never a search of the shop itself. */
  const WEB = 'https://www.google.com/search';
  function siteSearchUrl(site, text) {
    const u = new URL(WEB);
    u.search = new URLSearchParams([['q', `site:${site} ${text}`]]).toString();
    return u.toString();
  }

  /* the link for a brand and the shopper's words: { kind: 'search' | 'site' | 'visit', url, site, label }
       search  the brand's own site search (its address confirmed: CHECKED)
       site    no confirmed site search: Google's web search limited to the brand's own domain
       visit   no words: the brand's official home page */
  function shortcut(brand, words) {
    if (!brand || !byId.has(brand.id)) return null;
    const b = byId.get(brand.id);
    const text = collapse(words);
    const site = siteOf(b.home);
    if (b.search && text) {
      return { kind: 'search', url: b.search.replace('{q}', encodeURIComponent(text)), site, label: `Search “${text}” on ${b.name}` };
    }
    if (text && site) {
      return { kind: 'site', url: siteSearchUrl(site, text), site, label: `Search “${text}” on ${b.name} via Google` };
    }
    return { kind: 'visit', url: b.home, site, label: `Visit ${b.name}’s official store` };
  }

  /* ---------- Shop beyond Fynd: which of these stores to offer for the words ----------
     A few stores from this list that sell the kind of clothing the words name, never a store
     the list doesn't hold. Read from the words only, by whole words (fold): resale words first
     (the shopper asked for second-hand), then activewear, outerwear and denim; any words get
     the broad clothing stores after those. A brand the words name (recognize) comes first.
     Nothing is fetched and nothing is ranked by what the stores hold: it is only where to look. */
  const CONTEXTS = [
    { id: 'resale', words: ['vintage', 'used', 'secondhand', 'second hand', 'thrift', 'thrifted', 'resale', 'preowned', 'pre owned', 'preloved', 'pre loved'],
      stores: ['depop', 'poshmark', 'grailed', 'thredup'] },
    { id: 'active', words: ['leggings', 'legging', 'joggers', 'jogger', 'sweatpants', 'running', 'gym', 'yoga', 'workout', 'athletic', 'training', 'sports bra', 'track pants', 'tracksuit', 'activewear'],
      stores: ['nike', 'adidas', 'lululemon', 'gymshark', 'vuori', 'alo'] },
    { id: 'outer', words: ['jacket', 'jackets', 'coat', 'coats', 'puffer', 'parka', 'fleece', 'vest', 'raincoat', 'rain jacket', 'shell', 'anorak', 'windbreaker', 'outerwear'],
      stores: ['the-north-face', 'patagonia', 'uniqlo', 'nordstrom'] },
    { id: 'denim', words: ['jeans', 'denim'],
      stores: ['gap', 'abercrombie', 'old-navy', 'asos'] }
  ];
  /* sold by every kind of shopper, every kind of garment */
  const BROAD = ['nordstrom', 'asos', 'amazon', 'uniqlo', 'hm', 'gap'];
  const FEATURED = 6;
  /* { shopping, stores: [cut + { id, name }], more: [cut + { id, name }], contexts } — or null for no words.
     stores: the few offered first (FEATURED at most); more: every other store on the list, in its order */
  function discover(words) {
    const text = collapse(words);
    if (!text) return null;
    const said = fold(text);
    const contexts = CONTEXTS.filter((c) => c.words.some((w) => has(said, fold(w))));
    const seen = recognize(text);
    const order = [];
    const add = (id) => { if (byId.has(id) && !order.includes(id)) order.push(id); };
    if (seen.state === 'one') add(seen.brand.id);
    contexts.forEach((c) => c.stores.forEach(add));
    BROAD.forEach(add);
    const cut = (id) => Object.assign(shortcut(byId.get(id), text), { id, name: byId.get(id).name });
    const first = order.slice(0, FEATURED);
    return {
      shopping: shoppingSearch(text),
      stores: first.map(cut),
      more: BRANDS.filter((b) => !first.includes(b.id)).map((b) => cut(b.id)),
      contexts: contexts.map((c) => c.id)
    };
  }

  /* Google Shopping's product search for the words exactly as typed (spaces collapsed): { kind: 'shopping',
     url, site, label }, or null for no words */
  const SHOPPING = 'https://www.google.com/search';
  function shoppingSearch(words) {
    const text = collapse(words);
    if (!text) return null;
    const u = new URL(SHOPPING);
    u.search = new URLSearchParams([['udm', '28'], ['q', text]]).toString();
    return { kind: 'shopping', url: u.toString(), site: 'google.com', label: `Find “${text}” across stores` };
  }

  return { CHECKED, BRANDS, STOREFRONT_CHECKS, CONTEXTS, BROAD, fold, recognize, shortcut, shoppingSearch, discover, byId: (id) => byId.get(id) || null };
});
