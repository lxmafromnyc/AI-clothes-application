/* =========================================================
   Fynd — Find Fit: searching real listings, for either half

   The live search (FyndLiveSearch.create) is kept, but neither step of
   Find Fit asks it any more: no paid product search is asked from this
   page. Step 02 (below) and step 01 (assets/find-fit-reference.js) are
   Fynd's own list, the brand's own site and Google Shopping as links
   (assets/brand-stores.js), Paste copied link (FyndClipReturn, below),
   a product link, or the words as named.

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

  /* ---------- step 02: the item — a pick goes to the existing link lookup ---------- */
  function choose(url) {
    const link = $('ffi-link');
    const item = global.FindFitItem;
    if (!link || !item || typeof item.lookUp !== 'function' || !isWebLink(url)) return;
    link.value = url;
    /* explicit: a pick may ask again for an item whose lookup failed */
    item.lookUp(true);
    const found = $('ffi-found');
    if (found && found.scrollIntoView) found.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  global.FyndLiveSearch = { create };
  const itemBox = $('ffs');
  const itemSearch = itemBox && $('ffs-q') && $('ffs-results') && $('ffs-status') && $('ffs-more') ? create({
    input: $('ffs-q'), go: $('ffs-go'), list: $('ffs-results'), status: $('ffs-status'), more: $('ffs-more'), note: $('ffs-note'), box: itemBox,
    pickLabel: 'Check its fit',
    fallback: 'Paste the product’s link',
    coverageTail: 'Not every product can be fit-checked: Fynd says what it can read once you pick one.',
    onPick: (picked) => choose(picked.url)
  }) : null;
  if (itemSearch) global.FindFitSearch = itemSearch;

  /* ---------- step 02: typed casually, picked from Fynd's own list ----------
     "uniqlo hoodie", "oversized hood", "471808": as the shopper types,
     the products in Fynd's catalogue and sizing records matching every
     word (FyndSuggest.attach, casual) — free and unmetered, so typing
     never spends a live product search. Each match is its photo (or a
     garment outline), its name and kind, then its brand, line and its own
     style code: what Fynd holds of it is said after the
     pick, never in the list. A pick goes straight to the existing link lookup
     (choose → FindFitItem.lookUp), which alone decides what can be
     compared: nothing is read from the pick but its address. The link
     box and the extension stay one click away.

     The popup (#ffq-box) is Fynd's matches — a listbox of options only —
     and under them, apart from the listbox, Find & grab link: for words
     naming one brand Fynd knows (assets/brand-stores.js), that brand's own
     site search for the words as typed (or its home page, as a visit), and
     for any words, Google Shopping's search for them — links that open in a
     new tab. Back from one, a Paste copied link pill reads the clipboard
     only when pressed. Then, for any words, Use the words without a link
     (the item as named, for its pasted chart), pinned at its foot. Step 02
     never asks a paid product search: no words typed, pressed or reopened
     here reach /api/search. A product link typed or pasted gets its own popup
     (#ffq-url) with Check product link, looked up only when pressed or on
     Enter. Clear (×) empties the words and the popups, nothing else. */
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

  const qInput = $('ffq-input');
  const qBox = $('ffq-box');
  const qWrap = $('ffq');
  const qField = $('ffq-field');
  const paste = $('ffi-paste');
  const toggle = $('ffi-paste-toggle');
  if (qInput && qBox && $('ffq-list') && $('ffq-status') && global.FyndSuggest && global.FyndSuggest.attach && global.SizeChart) {
    let pickedName = null;
    /* focus put back in the field by the page itself (after Clear, Escape or a pick): the
       popup is not opened again by that focus */
    let quiet = false;
    const focusField = () => { quiet = true; try { qInput.focus({ preventScroll: true }); } finally { quiet = false; } };
    /* the words as shown (spaces collapsed) */
    const collapse = (t) => String(t || '').replace(/\s+/g, ' ').trim();
    /* starts like a link: never a product-name query, never a shop search */
    const linkish = (t) => /^https?:\/\//i.test(String(t || '').trim());
    const suggest = global.FyndSuggest.attach({
      input: qInput, box: qBox, list: $('ffq-list'), status: $('ffq-status'), idPrefix: 'ffq-opt', casual: true,
      /* step 2's own reading of open-ended words: brand slips, garment synonyms, line, colour and
         year (FyndSuggest.parseDiscovery) — step 1's search is as it was */
      discover: true,
      /* Tab from the field to Clear and the popup's buttons keeps the popup open */
      within: qField || null,
      drawn: (s, q, got) => drawn(s, q, got),
      /* the kind of the garment kept in step 1, read as each list is drawn: a row of another family says so */
      reference: () => {
        const c = global.FindFitReference && global.FindFitReference.choice ? global.FindFitReference.choice() : null;
        return c ? c.type : null;
      },
      /* each row its photo (or a garment outline), its name and kind, then what tells alike names
         apart: its brand, line and own style code (FyndSuggest.attach, rich) */
      rich: true,
      /* a short heading over the list; the brand's own site and Use … anyway, under it, are the ways past Fynd's list */
      say: {
        unavailable: 'Fynd’s list isn’t answering right now.',
        empty: () => 'No match in Fynd’s catalog',
        ready: (n) => `Fynd catalog · ${n} ${n === 1 ? 'match' : 'matches'}`
      },
      onPick: (f) => pickFound(f)
    });
    /* a product from Fynd's own list, picked here or from Fynd Verified Picks
       (assets/find-fit-quick-picks.js): the same identity, the same lookup */
    function pickFound(f) {
      /* the brand once: "Nike Club" is Nike's own name for it, never "Nike Nike Club" */
      const brandName = f.brand && f.brand.name;
      pickedName = brandName && !String(f.product.name).toLowerCase().startsWith(brandName.toLowerCase()) ? `${brandName} ${f.product.name}` : f.product.name;
      qInput.value = pickedName;
      syncClear();
      closeUrl();
      /* a name the page put there: no brand's link for it */
      drawBrand();
      /* what Fynd's list holds of it, for the item's card: its photo, code and kind */
      if (global.FindFitItem && typeof global.FindFitItem.hint === 'function') {
        global.FindFitItem.hint({ url: f.product.url, recordId: f.from === 'record' ? f.product.recordId : null, imageUrl: f.product.imageUrl, code: f.product.code, category: f.product.kindLabel, name: f.product.title || f.product.name, brand: f.brand && f.brand.name });
      }
      choose(f.product.url);
    }
    qInput.addEventListener('input', () => {
      syncClear();
      if (pickedName !== null && qInput.value !== pickedName) pickedName = null;
      /* the words emptied: no launchers for them, and no copied link offered for the item they named */
      if (!qInput.value.trim()) { drawBrand(); hideClip(); }
      /* other words: the item named before (Use this item anyway) is let go */
      const named = global.FindFitItem && typeof global.FindFitItem.custom === 'function' ? global.FindFitItem.custom() : null;
      if (named && named.query !== qInput.value.trim() && typeof global.FindFitItem.forgetCustom === 'function') global.FindFitItem.forgetCustom();
      /* a product link typed or pasted here: its own popup, Check product link — nothing is looked
         up while it is edited, only when the shopper asks (checkLink) */
      if (linkish(qInput.value)) { costLine(false); suggest.close(); drawUrl(); return; }
      closeUrl();
      suggest.soon(qInput.value);
    });
    /* back in the field (focus or a click), the words' popup again — never when the page itself put focus there */
    /* words put back by the page (a reload: keptQuery, below): the page's own focus on the field doesn't
       open the popup for them; the shopper's click, typing or keys do */
    let putBack = false;
    const reopen = (e) => {
      if (putBack) { if (e && e.type === 'focus') return; putBack = false; }
      if (quiet || clipR.returning()) return;
      if (linkish(qInput.value)) { drawUrl(); return; }
      if (pickedName === null && qInput.value.trim() && qBox.hidden) suggest.soon(qInput.value);
    };
    qInput.addEventListener('focus', reopen);
    qInput.addEventListener('click', reopen);
    /* Enter never submits Find Fit's form from here; the arrows, Enter and Escape drive the list.
       A product link: Enter checks it. With matches listed, Enter picks one (the highlighted one,
       else the first: FyndSuggest.attach). With none, Enter searches nothing: the popup shows the
       brand's own link, if the words name one, and the ways on (Use … anyway, a product link) */
    qInput.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && urlBox && !urlBox.hidden) { e.preventDefault(); closeUrl(); return; }
      if (suggest.key(e) || e.key !== 'Enter') return;
      e.preventDefault();
      const said = qInput.value.trim();
      if (linkish(said)) { checkLink(); return; }
      if (said.length < 2) return;
      if (qBox.hidden) suggest.soon(qInput.value);
    });

    /* ---------- Find & grab link: the brand's own site and Google Shopping; Use … without a link ----------
       Words naming exactly one brand Fynd knows (FyndBrandStores.recognize: never two, never an everyday
       word taken for a brand) get that brand's own site search for the words exactly as typed, or its
       home page where no search address was confirmed (said as a visit, not a search). Any words that
       aren't a link get Google Shopping's search for them (FyndBrandStores.shoppingSearch). Both open in a
       new tab; nothing is fetched by Fynd, and nothing of the plan is spent. Words with no match on Fynd's
       catalog get the line under the popup naming the ways on. Use the words without a link: the item
       exactly as the shopper named it, kept for the chart they paste (FindFitItem.useCustom); no product
       is made up for it, and nothing is kept past this page. */
    const anyway = $('ffq-anyway');
    const liveBox = $('ffq-live');
    const beyond = $('ffq-beyond');
    const brandList = $('ffq-brand');
    const shopList = $('ffq-shop');
    const launchNote = $('ffq-brand-note');
    const Brands = global.FyndBrandStores || null;
    const HINT_IDS = qInput.getAttribute('aria-describedby') || '';
    let local = { state: null, text: null, parsed: null };
    /* a label with the shopper's words in it, quoted: one line, shortened at its end to fit (the
       button's name stays whole) */
    const quoted = (btn, before, text, after) => { if (btn) btn.replaceChildren(el('span', 'ffq-say', `${before}“${text}”${after}`)); };
    /* the line under the popup (shown or gone), and the field's description with it */
    function costLine(show) {
      if (!beyond) return;
      beyond.hidden = !show;
      /* on a phone the popup's list gives the line its room (styles.css) */
      if (show) qBox.dataset.cost = 'said'; else delete qBox.dataset.cost;
      qInput.setAttribute('aria-describedby', show ? `${HINT_IDS} ffq-beyond`.trim() : HINT_IDS);
    }
    /* the brand these words name, or null */
    const recognized = (t) => {
      const text = collapse(t);
      if (!Brands || !text || linkish(text)) return null;
      const seen = Brands.recognize(text);
      return seen.state === 'one' ? seen.brand : null;
    };
    /* one launcher row: a link drawn like a catalog row, its ↗ where a row's chevron is */
    function launcher(cut, from, src) {
      const li = el('li', 'ffq-row-item');
      li.dataset.from = from;
      const a = el('a', `ffq-row ffq-store${from === 'shopping' ? ' ffq-shopping' : ''}`);
      a.href = cut.url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.dataset.kind = cut.kind;
      const media = el('span', 'ff-suggest-media');
      media.setAttribute('aria-hidden', 'true');
      media.replaceChildren(global.FyndSuggest && global.FyndSuggest.outline ? global.FyndSuggest.outline() : '');
      media.dataset.media = 'outline';
      const head = el('span', 'ff-suggest-head');
      head.append(el('span', 'ff-suggest-name', cut.label));
      const meta = el('span', 'ff-suggest-meta');
      meta.append(el('span', 'ffq-row-site', cut.site || ''), doc.createTextNode(' '), el('span', 'ffq-row-src', src));
      const body = el('span', 'ff-suggest-body');
      body.append(head, meta);
      const out = el('span', 'ffq-store-out', '↗');
      out.setAttribute('aria-hidden', 'true');
      a.append(media, body, out);
      a.setAttribute('aria-label', `${cut.label} — ${cut.site}, ${src.toLowerCase()} (opens in a new tab)`);
      /* opened: the shopper is off to find the product — back here, the copied link can be pasted. The popup
         has done its part and closes (after the link has been followed), so the pill under the field is in
         view on the way back; focus stays in the field */
      const launched = () => { armClip(); global.setTimeout(shutPopup, 0); };
      a.addEventListener('click', launched);
      a.addEventListener('auxclick', (e) => { if (e.button === 1) launched(); });
      li.append(a);
      return li;
    }
    /* a list shown with one row for this link, or emptied and hidden */
    function setRow(list, cut, from, src) {
      if (!list) return;
      if (!cut) {
        if (!list.hidden && list.contains(doc.activeElement)) focusField();
        list.replaceChildren();
        delete list.dataset.url;
        list.hidden = true;
        return;
      }
      if (list.dataset.url !== cut.url) {
        list.replaceChildren(launcher(cut, from, src));
        list.dataset.url = cut.url;
      }
      list.hidden = false;
    }
    /* Find & grab link for the words in the field: the brand's own site (one brand named) and Google
       Shopping (any words that aren't a link) — or nothing, for no words, a link or a name the page put there */
    function drawBrand() {
      const text = collapse(qInput.value);
      const usable = pickedName === null && Brands && text.length >= 2 && !linkish(text);
      const brand = usable ? recognized(text) : null;
      const cut = brand ? Brands.shortcut(brand, text) : null;
      /* no confirmed site search: Google's search of the brand's own domain, said as Google's */
      setRow(brandList, cut, 'brand', cut && cut.kind === 'site' ? 'Via Google' : 'Official store');
      setRow(shopList, usable ? Brands.shoppingSearch(text) : null, 'shopping', 'Google Shopping');
      const shown = Boolean(usable);
      if (launchNote) launchNote.hidden = !shown;
      if (liveBox) liveBox.hidden = !shown;
      drawDiscover();
    }

    /* ---------- Paste copied link: back from a search opened here ----------
       A launcher pressed arms it; once the page has been left (another tab, another window) and comes back,
       a small pill under the field offers to paste the link the shopper copied there. Nothing reads the
       clipboard until the pill is pressed — never on focus, a tab coming back, a timer or the page opening —
       and then once (navigator.clipboard.readText, in a secure context, as the browser permits). The text is
       taken only as a product link (readLink, as Check product link reads one) and goes to the same lookup
       (takeLinkText → FindFitItem.takeLink). Nothing of it is kept or logged. Shown once per launch and
       return; closed by ×, by Clear, or once a link is taken. Access refused: said once, and the pill is not
       offered again on this page. */
    const clip = $('ffq-clip');
    const clipGo = $('ffq-clip-go');
    const clipClose = $('ffq-clip-close');
    const clipSay = $('ffq-clip-status');
    /* the pill's own behaviour is shared with step 1 (FyndClipReturn, above): a product link read from
       the clipboard goes to the same lookup as one typed (takeLinkText → FindFitItem.takeLink) */
    const clipR = clipReturn({ nodes: () => ({ pill: clip, go: clipGo, status: clipSay }), take: (text) => takeLinkText(text, true), focusBack: focusField });
    const armClip = clipR.arm;
    const hideClip = clipR.hide;
    if (clipGo) clipGo.addEventListener('click', clipR.paste);
    if (clipClose) clipClose.addEventListener('click', hideClip);

    /* ---------- the words searched, kept for this tab ----------
       The words the shopper typed (never a link, never a name a pick from Fynd's list put there) are
       kept in this tab's sessionStorage, as the garment in step 1 and the item are, so a reload, a visit
       to the fit profile and back, or a return from a store opened in another tab finds them where they
       were. Written as they change and again before a store is opened; gone when the field is emptied or
       the tab closes. sessionStorage is this tab's own: a Fynd tab opened apart starts empty. Nothing is
       searched for words put back: only Shop beyond Fynd is drawn for them. */
    const QUERY_KEY = 'fynd:find-fit:query';
    function keepQuery() {
      const store = global.sessionStorage;
      if (!store) return;
      const text = collapse(qInput.value);
      try {
        if (!text) store.removeItem(QUERY_KEY);
        else if (pickedName === null && text.length >= 2 && !linkish(text)) store.setItem(QUERY_KEY, text.slice(0, 300));
      } catch (err) { /* kept on this page only */ }
    }
    function keptQuery() {
      try {
        const t = global.sessionStorage ? global.sessionStorage.getItem(QUERY_KEY) : null;
        return typeof t === 'string' && t.length >= 2 && t.length <= 300 && !linkish(t) ? t : null;
      } catch (err) { return null; }
    }
    qInput.addEventListener('input', () => { putBack = false; keepQuery(); drawDiscover(); });

    /* ---------- Shop beyond Fynd: where else to look for the words ----------
       Under the field, for any words that aren't a link (and aren't a name a pick put there): Google
       Shopping's search for the whole of them (FyndBrandStores.shoppingSearch), then a few of Fynd's own
       listed stores that sell that kind of clothing and the rest of the list folded under More stores
       (FyndBrandStores.discover: each store's confirmed search, or Google's search limited to its own
       domain, said "via Google"). Every link opens a new tab (noopener noreferrer), so this tab — the
       garment, the words, an item — stays as it is. Pressing one keeps the words first and arms Paste
       copied link for the way back. Then how to bring a product found there back: its link (the link
       box, the same lookup as ever) or its size chart (Use … without a link, then Paste Size Chart).
       Nothing is fetched by Fynd, no product is listed, and no live product search is spent. */
    const disc = $('ffd');
    const discShop = $('ffd-shopping');
    const discShopSay = $('ffd-shopping-say');
    const discStores = $('ffd-stores');
    const discMore = $('ffd-more');
    const discMoreSum = $('ffd-more-sum');
    const discMoreList = $('ffd-more-list');
    const discLink = $('ffd-link');
    const discChart = $('ffd-chart');
    function departed() { keepQuery(); armClip(); }
    function outLink(a) {
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.addEventListener('click', departed);
      a.addEventListener('auxclick', (e) => { if (e.button === 1) departed(); });
    }
    function storeItem(s) {
      const li = el('li', 'ffd-store-item');
      const a = el('a', 'ffd-store');
      a.href = s.url;
      a.dataset.kind = s.kind;
      a.dataset.store = s.id;
      outLink(a);
      a.append(el('span', 'ffd-store-name', s.name));
      if (s.kind === 'site') a.append(el('span', 'ffd-via', 'via Google'));
      const out = el('span', 'ffd-out', '↗');
      out.setAttribute('aria-hidden', 'true');
      a.append(out);
      a.setAttribute('aria-label', `${s.label} (opens in a new tab)`);
      li.append(a);
      return li;
    }
    let discFor = null;
    function drawDiscover() {
      if (!disc) return;
      const text = collapse(qInput.value);
      const usable = pickedName === null && Brands && typeof Brands.discover === 'function' && text.length >= 2 && !linkish(text);
      const d = usable ? Brands.discover(text) : null;
      if (!d) {
        if (disc.contains(doc.activeElement)) focusField();
        disc.hidden = true;
        /* nothing of the last words' links is left in the page */
        if (discStores) discStores.replaceChildren();
        if (discMoreList) discMoreList.replaceChildren();
        discFor = null;
        return;
      }
      disc.hidden = false;
      if (discFor === text) return;
      discFor = text;
      if (discShop) {
        discShop.href = d.shopping.url;
        discShop.setAttribute('aria-label', `Search Google Shopping for “${text}” (opens in a new tab)`);
      }
      if (discShopSay) discShopSay.textContent = `Search Google Shopping for “${text}”`;
      if (discStores) discStores.replaceChildren(...d.stores.map(storeItem));
      if (discMoreList) discMoreList.replaceChildren(...d.more.map(storeItem));
      if (discMoreSum) discMoreSum.textContent = `More stores (${d.more.length})`;
      if (discMore) discMore.hidden = !d.more.length;
    }
    if (discShop) outLink(discShop);
    /* back with a product link: the link box (its existing lookup); the words searched stay */
    if (discLink) discLink.addEventListener('click', () => { keepQuery(); setPaste(true); });
    /* back with its size chart: the item as the words name it, and Paste Size Chart */
    if (discChart) discChart.addEventListener('click', () => { keepQuery(); useAnyway(); });

    function label() {
      const text = collapse(qInput.value);
      /* Find & grab link for these words: the brand's own site, Google Shopping */
      drawBrand();
      /* no words (cleared, too short, a link): nothing to say */
      if (!text || linkish(text) || text.length < 2) { costLine(false); return; }
      quoted(anyway, 'Use ', text, ' without a link');
      /* nothing on Fynd's catalog for these words: the ways on, said under the popup */
      costLine(local.state === 'empty' || local.state === 'error');
    }
    function drawn(s, q, got) {
      const text = q && typeof q.text === 'string' ? q.text.trim() : null;
      local = { state: s, text, parsed: got && got.parsed ? got.parsed : local.text === text ? local.parsed : null };
      if (s !== null) { label(); place(qBox, true); } else costLine(false);
    }
    /* the popup shut by one of its own buttons: focus back in the field (a button pressed by
       keyboard is about to be hidden), without opening the popup again */
    function shutPopup() {
      if (qField && qField.contains(doc.activeElement) && doc.activeElement !== qInput) focusField();
      suggest.close();
      closeUrl();
    }
    /* the item as the shopper named it: their words exactly (spaces collapsed) are its name, for this
       page only; a brand only when the words name one of Fynd's brands exactly. A chart pasted for it
       stays the shopper's own (FindFitItem.takePaste): the name is display, never its identity */
    function useAnyway() {
      const said = qInput.value.trim();
      if (said.length < 2 || linkish(said) || !global.FindFitItem || typeof global.FindFitItem.useCustom !== 'function') return;
      const d = local.text === said && local.parsed ? local.parsed : global.FyndSuggest.parseDiscovery(said, []);
      shutPopup();
      global.FindFitItem.useCustom({
        query: said,
        name: collapse(said),
        brand: d.brand && d.brandHow === 'exact' ? d.brand.name : null,
        type: d.type, line: d.line, colours: d.colours, years: d.years, size: d.size ? d.size.label : null
      });
    }
    if (anyway) anyway.addEventListener('click', useAnyway);

    /* ---------- a product link in the search: Check product link ----------
       A link that reads as a page under a shop (never its home page alone, as
       FindFitItem's productPageOf reads it) is offered as "Check product link: <shop>".
       Pressed, or Enter, it goes to the link box and its existing lookup (takeLink →
       lookUp), with the same https, page-access and error handling as any link. Nothing
       is asked while the link is being typed or edited. */
    const urlBox = $('ffq-url');
    const urlGo = $('ffq-url-go');
    const urlNote = $('ffq-url-note');
    function drawUrl() {
      if (!urlBox) return;
      const link = readLink(qInput.value);
      /* a link still being typed: nothing to offer yet */
      if (!link) { closeUrl(); return; }
      urlBox.dataset.state = link.home ? 'home' : 'link';
      if (urlGo) {
        urlGo.hidden = link.home;
        urlGo.replaceChildren(el('span', 'ffq-say', `Check product link: ${link.site}`));
      }
      if (urlNote) {
        urlNote.textContent = link.home ? 'That’s a shop’s home page. Paste the link of the product’s own page.' : 'Product link. Press Enter or Check product link.';
        urlNote.classList.toggle('sr-only', !link.home);
      }
      urlBox.hidden = false;
      place(urlBox, true);
    }
    function closeUrl() {
      if (urlBox) urlBox.hidden = true;
    }
    /* a product link (typed, pasted, or from the clipboard by Paste copied link) to its existing lookup,
       once. A link that was the field's text goes to the link box, and the field empties: a link is never
       kept as the words searched. A link from the clipboard (fromClip) leaves the words searched where
       they are, and the search with them, so Change item comes back to them and their store links —
       unless the field holds a link itself, which goes as before */
    function takeLinkText(text, fromClip) {
      const link = readLink(text);
      if (!link || link.home || !global.FindFitItem || typeof global.FindFitItem.takeLink !== 'function') return false;
      closeUrl();
      if (fromClip && qInput.value.trim() && !linkish(qInput.value)) suggest.close();
      else {
        qInput.value = '';
        syncClear();
        setPaste(true);
      }
      global.FindFitItem.takeLink(link.url);
      return true;
    }
    function checkLink() { takeLinkText(qInput.value); }
    if (urlGo) urlGo.addEventListener('click', checkLink);

    /* ---------- Clear: the words and the popups only ----------
       The garment kept (step 1), an item already chosen and its sizing are left as they are; the
       shops' answer and an item named from these words go with them, as on any edit of the words */
    const clear = $('ffq-clear');
    function syncClear() { if (clear) clear.hidden = !qInput.value; }
    if (clear) {
      clear.addEventListener('click', () => {
        /* the item cleared: no copied link is offered for it any more */
        hideClip();
        qInput.value = '';
        qInput.dispatchEvent(new global.Event('input', { bubbles: true }));
        focusField();
      });
    }
    /* pressed, not clicked: focus stays in the field, so nothing closes before the press lands
       (a keyboard still reaches every button by Tab) */
    [qBox, urlBox, clear].forEach((n) => { if (n) n.addEventListener('mousedown', (e) => e.preventDefault()); });
    /* Escape on one of the popup's buttons, or on Clear: the popup closes, the words stay, focus is back in the field */
    [qBox, urlBox, clear].forEach((n) => {
      if (n) n.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); shutPopup(); focusField(); } });
    });
    /* ---------- a popup's room: always below the field ----------
       The popup opens under the field (styles.css: top, never bottom) — never above it, where it
       would cover the field and step 1. Drawn (it opened, or its answer came) with too little room
       in view below, the page scrolls just enough to show it whole, never so far that the field
       goes under the sticky site header. Whatever room is still short, its list gives: its height is
       held to the room in view (never below a row's worth with the status and actions whole), the
       list scrolls, and the status and both actions stay pinned at its foot. As the shopper scrolls
       or resizes, it is held again and the page is never moved. On a phone (styles.css, max-width
       560px) the popup is in the page's flow, never held: drawn with its foot past the visible
       screen (the visual viewport, so not under an on-screen keyboard), the page scrolls by just
       what's missing, under the same header rule — and not at all when it is already in view.
       Held, it is its one scrolling surface (Fynd's catalog, then Online stores) that gives.
       Laid over the page (not on a phone), a popup taller than what's under the field in step 2's
       card makes the card itself that much taller while it is open, so the card's edge goes round
       it and the page's footer moves down below it — never the footer's words or the card's
       corners showing beside its edges. That room follows the popup's own drawn height (its whole
       height, as when nothing holds it) each time it is placed: drawn, answered (Fynd's catalog,
       the brand's link), scrolled or resized. It grows at once; it is given back once nothing
       is still on its way (while the catalog is loading the popup is briefly shorter,
       and typing would make the page under it jump), and no faster than the page under the screen
       allows, so the page never shortens under the shopper's view — what is left goes as they
       scroll, or at the next answer. It goes whole once both popups are closed */
    const stepCard = qField ? qField.closest('.ff-step') : null;
    let roomPx = 0;
    function setRoom(px) {
      if (!stepCard || px === roomPx) return;
      stepCard.style.paddingBottom = '';
      if (px > 0) stepCard.style.paddingBottom = `${(parseFloat(global.getComputedStyle(stepCard).paddingBottom) || 0) + px}px`;
      roomPx = px;
    }
    /* Fynd's catalog still on its way: the popup is shorter now than it is about to be */
    const settling = () => qBox.dataset.state === 'loading';
    function reserve(box, height) {
      if (!stepCard) return;
      const card = stepCard.getBoundingClientRect();
      const pad = (parseFloat(global.getComputedStyle(stepCard).paddingBottom) || 0) - roomPx;
      /* the room the popup needs under the field, its foot as far above the card's edge as the card's own padding */
      const need = Math.max(0, Math.ceil(box.getBoundingClientRect().top + height + pad - (card.bottom - roomPx)));
      if (need >= roomPx) { if (need > roomPx) setRoom(need); return; }
      if (box === qBox && settling()) return;
      /* given back only as far as the page reaches below the screen: the page never shortens under the shopper's view */
      const root = doc.documentElement;
      const slack = Math.max(0, Math.floor(root.scrollHeight - (global.scrollY + global.innerHeight)));
      const next = Math.max(need, roomPx - slack);
      if (next < roomPx) setRoom(next);
    }
    const control = qField ? qField.querySelector('.ffq-control') : null;
    const header = doc.querySelector('.site-header');
    const GAP = 6;
    const EDGE = 8;
    const ROW = 64;
    const HEAD = 32;
    function topEdge() {
      if (!header) return 0;
      const how = global.getComputedStyle(header).position;
      return how === 'sticky' || how === 'fixed' ? Math.max(0, header.getBoundingClientRect().bottom) : 0;
    }
    /* the page scrolled down by what's missing, never so far that the field goes under the header
       (instant: the page's own smooth scrolling would measure mid-way); focus stays where it is */
    function scrollDown(missing) {
      const most = Math.floor(control.getBoundingClientRect().top - topEdge() - EDGE);
      const by = Math.min(Math.ceil(missing), most);
      if (by <= 0) return;
      /* an engine that doesn't know "instant" refuses the whole call: scrolled the plain way then */
      try { global.scrollBy({ top: by, left: 0, behavior: 'instant' }); } catch (err) { global.scrollBy(0, by); }
    }
    function place(box, reveal) {
      if (!box || box.hidden || !control) return;
      /* its own height first, as the stylesheet caps it */
      box.style.maxHeight = '';
      if (global.getComputedStyle(box).position !== 'absolute') {
        /* a phone: in the page's flow, never held — only scrolled to, when drawn past the visible screen */
        setRoom(0);
        if (!reveal) return;
        const vv = global.visualViewport;
        const foot = vv ? Math.min(global.innerHeight, vv.offsetTop + vv.height) : global.innerHeight;
        const missing = box.getBoundingClientRect().bottom - (foot - EDGE);
        if (missing > 0.5) scrollDown(missing);
        return;
      }
      const want = box.getBoundingClientRect().height;
      /* the card's room for it first, so the page has the length to scroll it into view */
      reserve(box, want);
      const roomBelow = () => Math.floor(global.innerHeight - control.getBoundingClientRect().bottom - GAP - EDGE);
      if (reveal && want > roomBelow()) scrollDown(want - roomBelow());
      const room = roomBelow();
      if (want <= room) return;
      /* the least it is held to: the actions whole, and a heading and a row of its scrolling surface
         (Fynd's catalog, then Online stores) when it has one */
      const list = box.querySelector('.ffq-scroll');
      const listH = list ? list.getBoundingClientRect().height : 0;
      const least = Math.ceil(want - listH + Math.min(listH, ROW + HEAD));
      box.style.maxHeight = `${Math.min(want, Math.max(room, least))}px`;
    }
    let placing = 0;
    const placeSoon = () => {
      if (placing) return;
      placing = global.requestAnimationFrame(() => { placing = 0; place(qBox, false); place(urlBox, false); });
    };
    global.addEventListener('scroll', placeSoon, { passive: true });
    global.addEventListener('resize', placeSoon);
    /* both popups closed: the card's room for them goes */
    if (typeof global.MutationObserver === 'function') {
      const watch = new global.MutationObserver(() => { if ([qBox, urlBox].every((b) => !b || b.hidden)) setRoom(0); });
      [qBox, urlBox].forEach((b) => { if (b) watch.observe(b, { attributes: true, attributeFilter: ['hidden'] }); });
    }

    /* focus anywhere outside the field and its popups (a click away included) closes the link's popup;
       the words' popup closes the same way (FyndSuggest.attach, within) */
    if (qField) qField.addEventListener('focusout', () => { global.setTimeout(() => { if (!qField.contains(doc.activeElement)) closeUrl(); }, 0); });
    syncClear();

    /* the fallbacks: paste a link instead (the existing Check link flow), or back to searching */
    const setPaste = (open) => {
      if (!paste || !toggle) return;
      paste.hidden = !open;
      if (qWrap) qWrap.hidden = open;
      if (open) { suggest.close(); closeUrl(); }
      toggle.setAttribute('aria-expanded', String(open));
      toggle.textContent = open ? 'Or search by name' : 'Or paste a product link';
      const f = open ? $('ffi-link') : qInput;
      if (f) f.focus();
    };
    if (toggle) toggle.addEventListener('click', () => setPaste(paste.hidden));
    /* on a desktop, the search is ready for typing the moment the page opens */
    const desktop = Boolean(global.matchMedia && global.matchMedia('(min-width: 900px) and (hover: hover) and (pointer: fine)').matches);
    /* the words this tab searched before (a reload, the fit profile and back): put back with Shop beyond Fynd
       for them, the popup left shut and nothing searched until the shopper types or comes back into the field */
    const before = keptQuery();
    if (before && !qInput.value) { qInput.value = before; putBack = true; syncClear(); drawBrand(); }
    if (desktop && (!doc.activeElement || doc.activeElement === doc.body)) focusField();
    global.FindFitQuick = { setPaste, close: () => { suggest.close(); closeUrl(); }, pick: pickFound };
  }
})(typeof window !== 'undefined' ? window : globalThis);
