/* =========================================================
   Fynd — Find Fit: searching real listings, for either half

   The live search (FyndLiveSearch.create) is kept, but no step of Find
   Fit asks it any more: no paid product search is asked from this page.
   Step 01 (assets/find-fit-reference.js) is Fynd's own list, the brand's
   own site and Google Shopping as links (assets/brand-stores.js), Paste
   copied link (FyndClipReturn, below), or the words as named. Step 02 has
   no search: its item comes from the store page, through the Fynd
   extension, or from Quick-Test Sample Items (index.html #ffl, #ffk).

   A listing picked: the shopper types what they're thinking of buying —
   "Levi's 501 jeans", "black oversized hoodie" — and picks it from real listings.
   Picking one hands its link to the existing lookup
   (FindFitItem.lookUp, assets/find-fit-item.js), so everything after
   that is the Find Fit flow as it was: Fynd's record, the product's
   chart, or an honest "can't be read" with the extension and hand
   entry as the ways on.

   Where results come from:

     live listings   /api/search (assets/search.js), 20 at a time from
                     the product source the deployment has connected.
                     "Load more" asks the server for that source's NEXT
                     page (a cursor the server holds), never a longer
                     slice of what is already on screen. Products shown
                     already are dropped by the server, and again here.
     Fynd's list     the catalogue Find Fit browses (GET ?brand=&q=,
                     free and unmetered): only products matching every
                     word, shown above the live listings with their own
                     label. Today that is a handful of UNIQLO products.

   The words are read by the page's own reader (Interpreter.localInterpret)
   — never sent to the AI interpreter, so searching spends no AI tokens.
   A NEW search is one of the plan's live product searches (as on the
   search page); Load more, opening a listing and picking one are not.
   Comparing is still only what Compare fit does.

   A pick is only a product's identity. What Fynd may compare it with is
   decided after it, by the existing checks: the item's chart lookup
   (step 02), and for a garment owned, POST ?check=1 and the engine's
   exact-record rule (step 01) — a listing never brings measurements.

   Every search, and every page, is tied to the search that asked for
   it: an answer to an older search never draws over a newer one, and
   Load more is ignored while a page is already on its way.
   ========================================================= */

(function (global) {
  'use strict';

  const doc = global.document;
  if (!doc) return;
  const $ = (id) => doc.getElementById(id);

  const PAGE_SIZE = 20;
  const CATALOGUE_MAX = 6;

  const el = (tag, cls, text) => {
    const n = doc.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = text;
    return n;
  };
  const isWebLink = (url) => /^https:\/\/[^\s"'<>]+$/i.test(String(url || ''));
  const money = (price, currency) => {
    if (typeof price !== 'number' || !Number.isFinite(price)) return null;
    try { return new Intl.NumberFormat('en-US', { style: 'currency', currency: currency || 'USD' }).format(price); } catch (err) { return `$${price.toFixed(2)}`; }
  };
  /* the same rule the server dedupes by, less strictly: the link without
     its query's tracking, and the retailer with the name */
  const fold = (t) => String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const linkKey = (url) => {
    try { const u = new URL(url); return `${u.hostname.replace(/^www\./, '')}${u.pathname.replace(/\/+$/, '')}`.toLowerCase(); } catch (err) { return null; }
  };

  const SOURCE_NAMES = { openwebninja: 'OpenWeb Ninja (Google Shopping listings)', serper: 'Serper (Google Shopping and web results)', serpapi: 'SerpApi (Google Shopping listings)', etsy: 'Etsy' };

  /* the retailer's own domain, as its validated product link names it ("uniqlo.com"), or null:
     never read from a product's name */
  const siteOf = (url) => {
    if (!isWebLink(url)) return null;
    try { return new URL(url).hostname.toLowerCase().replace(/^www\d*\./, '') || null; } catch (err) { return null; }
  };

  /* ---------- one search box and its results ----------
     create({ input, go, list, status, more, note, box, onPick,
              pickLabel, fallback, coverageTail, enterSearches,
              rows, drawn, refocus, phrase, keep })
     onPick({ from: 'live' | 'catalogue', product, url }, card) is the
     caller's: this module never decides what a pick means.
     rows (step 2's popup): each listing is one row — a button that is the
     pick — under the caller's own catalog section, so Fynd's own matches are
     not drawn again here (they are still remembered, so the same product link
     is never listed twice). drawn(): called once results are drawn (a search,
     a page); refocus(): focus put back where the caller keeps it, when the
     control that held it goes. phrase (step 2): the words are also sent as the product
     name the provider is asked, as typed (api/_providers/query.js). keep (step 2): want(words)
     in place of search — each set of words' answer kept for this page, one search at a time. */
  function create(o) {
    const { input, go, list, status, more, note, box, onPick } = o;
    const rows = Boolean(o.rows);
    const pickLabel = o.pickLabel || 'Choose';
    const fallback = o.fallback || 'Paste the product’s link';
    const fallbackLower = fallback.replace(/^./, (c) => c.toLowerCase());
    const coverageTail = o.coverageTail || '';
    const drawnNow = () => { if (typeof o.drawn === 'function') o.drawn(); };
    /* one search, start to end */
    let run = 0;
    let cursor = null;
    let loading = false;
    let shownKeys = new Set();
    let shownCount = 0;
    let lastQuery = '';
    /* step 2 (o.keep): each set of words' answer, kept for this page (want, below) */
    const keep = o.keep ? new Map() : null;
    let current = null;
    let lastUsage = null;
    let paging = false;

    function say(text, state) {
      status.textContent = text || '';
      box.dataset.state = state || '';
    }
    function setMore(show, busy) {
      more.hidden = !show;
      /* in a popup (rows), busy is said, never disabled: a disabled button drops the focus it holds,
         and the popup would close under the shopper (a press while busy is ignored by loadMore) */
      if (rows) { if (busy) more.setAttribute('aria-disabled', 'true'); else more.removeAttribute('aria-disabled'); }
      else more.disabled = Boolean(busy);
      more.setAttribute('aria-busy', busy ? 'true' : 'false');
      more.textContent = busy ? 'Loading more…' : 'Load more';
    }

    function remember(product) {
      const keys = [linkKey(product.productUrl || product.url), product.retailer ? `${fold(product.retailer)}|${fold(product.name)}` : null].filter(Boolean);
      if (keys.some((k) => shownKeys.has(k))) return false;
      keys.forEach((k) => shownKeys.add(k));
      return true;
    }

    /* ---------- a card ---------- */
    function card(p, from) {
      const url = from === 'catalogue' ? p.url : p.productUrl;
      const li = el('li', 'ffs-card');
      li.dataset.from = from;
      const media = el('div', 'ffs-media');
      if (isWebLink(p.imageUrl)) {
        const img = el('img');
        img.src = p.imageUrl;
        img.alt = '';
        img.loading = 'lazy';
        img.decoding = 'async';
        img.referrerPolicy = 'no-referrer';
        img.addEventListener('error', () => { img.remove(); media.classList.add('is-empty'); });
        media.append(img);
      } else media.classList.add('is-empty');
      const body = el('div', 'ffs-body');
      const brand = from === 'catalogue' ? (p.brandName || null) : (p.brand || null);
      if (brand) body.append(el('span', 'ffs-brand', brand));
      body.append(el('span', 'ffs-name', p.name));
      const meta = [];
      const price = from === 'catalogue' ? null : money(p.price, p.currency);
      if (price) meta.push(price);
      if (from !== 'catalogue' && p.retailer) meta.push(`at ${p.retailer}`);
      if (from === 'catalogue') meta.push('Fynd’s list');
      body.append(el('span', 'ffs-meta', meta.join(' · ')));
      if (from === 'catalogue' && p.holdsText) body.append(el('span', 'ffs-holds', p.holdsText));
      const actions = el('div', 'ffs-actions');
      const pick = el('button', 'btn btn-primary btn-sm ffs-pick', pickLabel);
      pick.type = 'button';
      pick.setAttribute('aria-label', `${pickLabel}: ${p.name}`);
      pick.addEventListener('click', () => {
        list.querySelectorAll('.ffs-card.is-picked').forEach((n) => n.classList.remove('is-picked'));
        li.classList.add('is-picked');
        onPick({ from, product: p, url }, li);
      });
      actions.append(pick);
      if (isWebLink(url)) {
        const open = el('a', 'ffs-open', 'View product');
        open.href = url;
        open.target = '_blank';
        open.rel = 'noopener noreferrer';
        open.append(el('span', 'sr-only', ` ${p.name} (opens the retailer’s page)`));
        actions.append(open);
      }
      li.append(media, body, actions);
      return li;
    }

    /* ---------- a row (step 2's popup): one web listing, the row itself the pick ----------
       Drawn as Fynd's catalog rows are (catalog-suggest.js richRow): its photo or the garment
       outline, then the provider's own title (its brand before it, when the provider names one the
       title doesn't start with), then the retailer's domain from the listing's own link and "Web
       listing", then a chevron. No style code, kind or status: a listing carries none Fynd has
       checked — what can be compared is said by the lookup once it is picked. A listing with no
       product link it can be checked by is not drawn. */
    function row(p) {
      const url = p.productUrl;
      const site = siteOf(url);
      if (!site) return null;
      const li = el('li', 'ffq-row-item');
      li.dataset.from = 'live';
      /* the listing's own link, for scripts only (a catalog row carries its code the same way) */
      li.dataset.url = url;
      const b = el('button', 'ffq-row');
      b.type = 'button';
      const media = el('span', 'ff-suggest-media');
      media.setAttribute('aria-hidden', 'true');
      const empty = () => { media.replaceChildren(global.FyndSuggest && global.FyndSuggest.outline ? global.FyndSuggest.outline() : ''); media.dataset.media = 'outline'; };
      if (isWebLink(p.imageUrl)) {
        const img = el('img');
        img.alt = '';
        img.loading = 'lazy';
        img.decoding = 'async';
        img.referrerPolicy = 'no-referrer';
        img.addEventListener('error', empty);
        img.src = p.imageUrl;
        media.append(img);
        media.dataset.media = 'photo';
      } else empty();
      const name = String(p.name || '').trim();
      const brandName = typeof p.brand === 'string' ? p.brand.trim() : '';
      const brand = brandName && !name.toLowerCase().startsWith(brandName.toLowerCase()) ? brandName : null;
      const head = el('span', 'ff-suggest-head');
      if (brand) head.append(el('span', 'ffq-row-brand', brand), doc.createTextNode(' '));
      head.append(el('span', 'ff-suggest-name', name));
      const meta = el('span', 'ff-suggest-meta');
      meta.append(el('span', 'ffq-row-site', site), doc.createTextNode(' '), el('span', 'ffq-row-src', 'Web listing'));
      const body = el('span', 'ff-suggest-body');
      body.append(head, meta);
      const chevron = el('span', 'ff-suggest-chevron');
      chevron.setAttribute('aria-hidden', 'true');
      b.append(media, body, chevron);
      b.setAttribute('aria-label', `${pickLabel}: ${brand ? `${brand} ` : ''}${name} — ${site}, web listing`);
      b.addEventListener('click', () => onPick({ from: 'live', product: p, url }, li));
      li.append(b);
      return li;
    }

    /* ---------- Fynd's own list: matches for every word, free ---------- */
    async function catalogueMatches(words) {
      const sizing = global.Account && global.Account.sizing;
      if (!sizing || !sizing.brands || !sizing.catalog) return [];
      try {
        const got = await sizing.brands();
        const brands = got && got.ok && got.data && Array.isArray(got.data.brands) ? got.data.brands : [];
        /* a brand named in the words narrows to that brand, and its name is
           not one of the product's own words (as in catalog-suggest.js) */
        const said = fold(words);
        const named = brands.filter((b) => b && typeof b.name === 'string' && new RegExp(`(^| )${fold(b.name)}( |$)`).test(said));
        const restFor = (b) => (named.includes(b) ? said.replace(new RegExp(`(^| )${fold(b.name)}( |$)`, 'g'), ' ').trim() : words);
        let answers = null;
        /* one request for every brand (GET ?catalog=1), when every brand asked is asked the same words:
           each answer exactly its own ?brand= request's. A server too old to answer it is asked brand by brand */
        if (typeof sizing.catalogAll === 'function' && named.length <= 1) {
          const rest = named.length ? restFor(named[0]) : words;
          if (!rest) return [];
          const got = await sizing.catalogAll({ q: rest, limit: CATALOGUE_MAX }, named.map((b) => b.id));
          if (got && got.ok && got.data && Array.isArray(got.data.answers)) answers = got.data.answers.map((data) => ({ ok: true, data }));
          else if (!(got && got.ok)) return [];
        }
        if (!answers) {
          const asked = (named.length ? named : brands).map((b) => {
            const rest = restFor(b);
            return rest ? sizing.catalog(b.id, { q: rest, limit: CATALOGUE_MAX }) : null;
          });
          answers = await Promise.all(asked);
        }
        const out = [];
        answers.forEach((a) => {
          const data = a && a.ok && a.data;
          /* "partial" means not every word matched: never offered as a match */
          if (!data || data.partial || !Array.isArray(data.products) || !data.brand) return;
          data.products.forEach((p) => {
            if (p && typeof p.name === 'string' && isWebLink(p.url)) out.push(Object.assign({}, p, { brandName: data.brand.name, brandId: data.brand.id }));
          });
        });
        return out.slice(0, CATALOGUE_MAX);
      } catch (err) { return []; }
    }

    function coverage(source) {
      const live = source ? `listings from ${SOURCE_NAMES[source] || 'Fynd’s connected product source'}` : null;
      /* in rows, Fynd's own list is the caller's section above, never these results */
      if (rows) return live ? `Web listings are ${live}. That covers many shops, not every retailer. ${coverageTail}` : coverageTail;
      const parts = [live, 'Fynd’s own product list'].filter(Boolean).join(' and ');
      return `Results are ${parts}. That covers many shops, not every retailer. ${coverageTail}`;
    }

    function usageLine(usage) {
      if (!usage || typeof usage.remaining !== 'number') return '';
      const left = usage.remaining === 1 ? '1 live search' : `${usage.remaining} live searches`;
      const today = usage.period === 'day' ? ' today' : '';
      /* step 2 searches as the shopper pauses: what that costs, said where its results are */
      if (keep) return ` Online stores are searched once you pause typing. Each new set of words uses one of your plan’s live product searches (${left} left${today}); the same words again, Load more and picking a product don’t.`;
      return ` Each new search uses one of your plan’s live product searches (${left} left${today}); Load more and picking a product don’t.`;
    }

    /* ---------- a search: asked, then drawn ---------- */
    /* the words read by the page's own reader (never the AI interpreter); with o.phrase (step 2), the
       words themselves go with that reading, so the provider is asked the product name as typed */
    async function ask(text) {
      const reader = global.Interpreter && global.Interpreter.localInterpret;
      const read = reader ? reader(text) : null;
      let intent = read && read.preferences ? read.preferences : read || { keywords: text.split(/\s+/) };
      if (o.phrase) intent = Object.assign({}, intent, { phrase: text });
      const find = global.ProductSearch && global.ProductSearch.find;
      const [catalogue, live] = await Promise.all([
        catalogueMatches(text),
        find ? find(intent, PAGE_SIZE, [], { paginate: true }) : Promise.resolve({ state: 'unavailable', products: [] })
      ]);
      if (live && live.usage) lastUsage = live.usage;
      return { catalogue, live };
    }
    function reset(text, saying) {
      cursor = null;
      loading = true;
      shownKeys = new Set();
      shownCount = 0;
      lastQuery = text;
      current = null;
      list.replaceChildren();
      setMore(false);
      if (note) note.textContent = '';
      say(saying, 'loading');
    }
    async function search(text) {
      const mine = ++run;
      reset(text, 'Searching…');
      const got = await ask(text);
      if (mine !== run) return;
      loading = false;
      draw(text, got.catalogue, got.live, got.live.usage);
    }

    /* ---------- step 2 (o.keep): the box is for one set of words at a time ----------
       want(words): what the box shows is these words' answer. Words already answered on this page
       (in the last KEEP_MS) are drawn from what was kept — nothing asked, nothing spent. Otherwise
       one new search, and only one at a time: words wanted while another search is on its way wait
       for it, and are searched after it only if they are still the words wanted then — so typing
       quickly never puts two searches in flight, and an answer for older words is kept (it was
       paid for) but never drawn over newer ones. An answer that failed, or ran out of allowance,
       is never kept: the same words asked again are asked again. forget(): no words wanted now.
       Resolves with the answer's state
       ('ok', 'empty', 'limit', 'not-configured', 'unavailable'), or 'replaced' when other words
       were wanted before these were asked. */
    const KEEP_MS = 30 * 60 * 1000;
    const KEEP_MAX = 20;
    const keepKey = (t) => String(t || '').replace(/\s+/g, ' ').trim().toLowerCase();
    let wanted = null;
    let flying = null;
    function kept(k) {
      const entry = keep ? keep.get(k) : null;
      if (entry && Date.now() - entry.at < KEEP_MS) return entry;
      if (entry) keep.delete(k);
      return null;
    }
    function keepAnswer(k, text, got) {
      const live = got.live || {};
      if (!keep || !(live.state === 'ok' || live.state === 'empty')) return null;
      /* text: the words as they were searched, which its results are said to be for */
      const entry = { at: Date.now(), text, state: live.state, notice: live.notice || null, source: live.source || null, catalogue: got.catalogue, products: Array.isArray(live.products) ? live.products.slice() : [], cursor: live.hasMore ? live.nextCursor : null };
      keep.delete(k);
      keep.set(k, entry);
      while (keep.size > KEEP_MAX) keep.delete(keep.keys().next().value);
      return entry;
    }
    function restore(entry) {
      reset(entry.text, '');
      loading = false;
      current = entry;
      draw(entry.text, entry.catalogue, { state: entry.products.length ? 'ok' : entry.state, notice: entry.notice, source: entry.source, products: entry.products, hasMore: Boolean(entry.cursor), nextCursor: entry.cursor }, lastUsage);
    }
    function want(text) {
      const k = keepKey(text);
      wanted = k;
      /* whatever the list held, and whatever page it was loading, is not these words' answer */
      run += 1;
      const entry = kept(k);
      if (entry) { restore(entry); return Promise.resolve(entry.state); }
      reset(text, 'Searching online stores…');
      if (flying && flying.key === k) return flying.done;
      if (flying) return flying.done.then(() => (wanted === k ? want(text) : 'replaced'), () => (wanted === k ? want(text) : 'replaced'));
      const done = (async () => {
        let got;
        try { got = await ask(text); } finally { flying = null; }
        const saved = keepAnswer(k, text, got);
        if (wanted === k) {
          loading = false;
          current = saved;
          draw(text, got.catalogue, got.live, lastUsage);
        }
        return got.live.state;
      })();
      flying = { key: k, done };
      return done;
    }
    /* the words wanted are gone from the field (edited, cleared, a pick): words waiting for the search
       on its way are not asked after it. Its own answer is still kept for when its words come back */
    function forget() { wanted = null; }

    function draw(text, catalogue, live, usage) {
      const cards = [];
      /* rows: Fynd's own matches are the caller's catalog section — remembered here, not drawn again */
      catalogue.forEach((p) => { if (remember({ url: p.url, name: p.name }) && !rows) cards.push(card(p, 'catalogue')); });
      const products = Array.isArray(live.products) ? live.products : [];
      products.forEach((p) => { if (remember(p)) { const n = rows ? row(p) : card(p, 'live'); if (n) cards.push(n); } });
      shownCount = cards.length;
      list.replaceChildren(...cards);
      cursor = live.hasMore ? live.nextCursor : null;
      setMore(Boolean(cursor));
      if (note) note.textContent = coverage(products.length ? live.source : null) + usageLine(usage);

      const n = shownCount;
      const found = `${n} ${n === 1 ? 'product' : 'products'} for “${text}”.`;
      if (live.state === 'ok') say(`${found}${cursor ? '' : ' That’s everything this search returned.'}`, 'ready');
      else if (live.state === 'limit') say(`${n ? found + ' ' : ''}${live.notice} ${fallback} instead, or wait for your searches to come back.`, n ? 'ready' : 'error');
      else if (live.state === 'not-configured') say(n ? `${found} Live product search isn’t connected here, so only Fynd’s own list was searched.` : `Live product search isn’t connected here, and Fynd’s own list has no match. ${fallback} instead.`, n ? 'ready' : 'empty');
      else if (live.state === 'empty') say(n ? found : `No products found for “${text}”. Try other words, or ${fallbackLower}.`, n ? 'ready' : 'empty');
      else say(`${n ? found + ' ' : ''}${live.notice || 'The product search failed.'} You can search again, or ${fallbackLower}.`, n ? 'ready' : 'error');
      drawnNow();
    }

    /* ---------- the next page, from the server ---------- */
    async function loadMore() {
      /* one page at a time, and none while a new search is on its way */
      if (loading || paging || flying || !cursor) return;
      const mine = run;
      const asked = cursor;
      /* step 2: the words' kept answer grows with the page, even when other words are shown by the
         time it comes (the cursor is spent either way) */
      const entry = current;
      /* a keyboard press on Load more: focus follows the list as it grows */
      const keyed = doc.activeElement === more;
      loading = true;
      paging = true;
      setMore(true, true);
      say('Loading more…', 'loading-more');
      let got;
      try { got = await global.ProductSearch.find(null, null, null, { cursor: asked }); } finally { paging = false; }
      if (entry) {
        if (got.state === 'ok' || got.state === 'empty') {
          (Array.isArray(got.products) ? got.products : []).forEach((p) => entry.products.push(p));
          entry.cursor = got.hasMore ? got.nextCursor : null;
        } else if (got.state === 'expired') entry.cursor = null;
      }
      if (mine !== run) return;
      loading = false;
      const added = [];
      (Array.isArray(got.products) ? got.products : []).forEach((p) => { if (remember(p)) { const n = rows ? row(p) : card(p, 'live'); if (n) added.push(n); } });
      list.append(...added);
      shownCount += added.length;
      const total = `${shownCount} products for “${lastQuery}”.`;
      if (got.state === 'ok' || got.state === 'empty') {
        cursor = got.hasMore ? got.nextCursor : null;
        setMore(Boolean(cursor));
        const end = cursor ? '' : ' That’s everything this search returned.';
        say(added.length ? `${added.length} more. ${total}${end}` : `No new products on that page. ${total}${end}`, 'ready');
        /* the first new card takes focus, so a keyboard shopper is where the list grew (in rows, only
           when Load more was pressed by keyboard: a click leaves focus in the search field) */
        const first = added[0] && added[0].querySelector(rows ? '.ffq-row' : '.ffs-pick');
        if (first && (!rows || keyed)) first.focus({ preventScroll: false });
      } else if (got.state === 'busy') {
        /* the same cursor is kept: nothing was shown */
        setMore(true);
        say(got.notice, 'ready');
      } else if (got.state === 'expired') {
        cursor = null;
        setMore(false);
        say(`${total} ${got.notice}`, 'ready');
      } else {
        /* the server gave the cursor back: the same page can be tried again */
        setMore(true);
        say(`${total} ${got.notice || 'More results could not be loaded.'} Try Load more again.`, 'ready');
      }
      /* Load more pressed by keyboard and gone with the last page: focus back where the caller keeps it */
      if (rows && keyed && more.hidden && [more, doc.body, null].includes(doc.activeElement) && typeof o.refocus === 'function') o.refocus();
      drawnNow();
    }

    function submit(given) {
      const text = String(typeof given === 'string' ? given : input.value).replace(/\s+/g, ' ').trim();
      if (text.length < 2) {
        say('Type what you’re looking for — a name, a brand, or a description.', 'error');
        input.focus();
        return Promise.resolve();
      }
      /* settled once the search has drawn (step 02's item search waits on it) */
      return search(text);
    }
    if (go) go.addEventListener('click', () => submit());
    /* Enter searches here — it must never submit Find Fit's own form. A
       caller that keeps Enter for itself (step 01's box) says so. */
    if (o.enterSearches !== false) input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } });
    more.addEventListener('click', loadMore);

    return { search, submit, want, forget, loadMore, state: () => ({ loading, hasMore: Boolean(cursor), shown: shownCount, query: lastQuery, searching: flying ? flying.key : null }) };
  }

  global.FyndLiveSearch = { create };
  /* ---------- a product link, as Check product link and Paste copied link read one ----------
     { url, site, home } — home: the address is a shop's home page (or a country's), not a product's —
     or null for anything that isn't an http(s) address with a host. Shared by both steps */
  function readLink(text) {
    const t = String(text || '').trim();
    if (!/^https?:\/\/[^\s]+\.[^\s]+$/i.test(t)) return null;
    let u;
    try { u = new URL(t); } catch (err) { return null; }
    if (!/^https?:$/.test(u.protocol) || !/\.[a-z]{2,}$/i.test(u.hostname)) return null;
    const parts = u.pathname.split('/').filter(Boolean);
    const home = !parts.length || parts.every((x) => /^[a-z]{2}(?:[_-][a-z]{2})?$/i.test(x));
    return { url: t, site: u.hostname.replace(/^www\./i, ''), home };
  }

  /* ---------- Paste copied link: back from a search opened in a new tab ----------
     One per search box (step 2's, and step 1's: find-fit-reference.js). A launcher pressed arms it
     (arm); once the page has been left (another tab, another window) and comes back, the pill
     (nodes().pill) is shown, offering to paste the link the shopper copied there. Nothing reads the
     clipboard until its button is pressed (paste) — never on focus, a tab coming back, a timer or the
     page opening — and then once (navigator.clipboard.readText, in a secure context, as the browser
     permits). The text is taken only as a product link (readLink) and handed to the box's own
     lookup (take). Nothing of it is kept or logged. Shown once per launch and return; hide() closes
     it. Access refused: said once, and the pill is not offered again on this page.
       nodes()       { pill, go, status }: read each time (step 1's are drawn again with its form)
       take(text)    the product link's text, for the box's own lookup
       focusBack()   focus back in the box's field when the pill closes with focus inside it */
  const CLIP_UNAVAILABLE = 'Clipboard unavailable — paste the product link into the field instead.';
  function clipReturn(o) {
    const nodes = () => (o.nodes && o.nodes()) || {};
    let armed = false;
    let away = false;
    let refused = false;
    /* the page was left: its focus coming back is the return, never a reason to reopen a popup */
    let returning = false;
    const say = (t) => { const s = nodes().status; if (s) s.textContent = t; };
    function arm() {
      if (!nodes().pill || refused) return;
      armed = true;
      away = false;
    }
    function hide() {
      armed = false;
      away = false;
      const { pill } = nodes();
      if (!pill) return;
      if (pill.contains(doc.activeElement) && o.focusBack) o.focusBack();
      pill.hidden = true;
      say('');
    }
    function left() {
      returning = true;
      if (armed) away = true;
    }
    function back() {
      global.setTimeout(() => { returning = false; }, 0);
      const { pill } = nodes();
      if (!pill || !armed || !away || refused) return;
      /* this launch's return: shown once; another launch arms it again */
      armed = false;
      away = false;
      say('');
      pill.hidden = false;
    }
    global.addEventListener('blur', left);
    doc.addEventListener('visibilitychange', () => { if (doc.visibilityState === 'hidden') left(); else back(); });
    global.addEventListener('focus', back);
    async function paste() {
      const board = global.navigator && global.navigator.clipboard;
      if (!global.isSecureContext || !board || typeof board.readText !== 'function') { say(CLIP_UNAVAILABLE); return; }
      let text;
      try {
        text = await board.readText();
      } catch (err) {
        /* refused (or not allowed here): said once, never asked again on this page */
        refused = true;
        say(CLIP_UNAVAILABLE);
        const { go } = nodes();
        if (go) go.hidden = true;
        return;
      }
      text = String(text || '').trim();
      if (!text) { say('Nothing copied yet — copy the product page’s link, then press Paste copied link.'); return; }
      const link = readLink(text);
      if (!link) { say('That isn’t a product link — copy the product page’s address, or paste it into the field.'); return; }
      if (link.home) { say('That’s a shop’s home page — copy the link of the product’s own page.'); return; }
      hide();
      o.take(text);
    }
    return { arm, hide, paste, returning: () => returning };
  }
  global.FyndClipReturn = { create: clipReturn, readLink };

})(typeof window !== 'undefined' ? window : globalThis);
