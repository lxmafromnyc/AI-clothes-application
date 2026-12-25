/* =========================================================
   Fynd — Find Fit: searching real listings, for either half

   One search, used twice (FyndLiveSearch.create): for the item the
   shopper is thinking of buying (step 02, below), and for the garment
   they already own (step 01, assets/find-fit-reference.js). Each use
   says what a pick does; the search, its pages and its costs are the
   same code either way.

   Step 02: the shopper types what they're thinking of buying — "Levi's 501
   jeans", "black oversized hoodie" — and picks it from real listings.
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
   Comparing is still only what Compare fit does. Step 02 searches the
   online stores once the shopper pauses typing, one search at a time,
   and never twice for the same words on one page (want, below).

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
        const asked = (named.length ? named : brands).map((b) => {
          const rest = named.includes(b) ? said.replace(new RegExp(`(^| )${fold(b.name)}( |$)`, 'g'), ' ').trim() : words;
          return rest ? sizing.catalog(b.id, { q: rest, limit: CATALOGUE_MAX }) : null;
        });
        const answers = await Promise.all(asked);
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
     and under them, apart from the listbox, two real buttons for any words
     typed, whether Fynd's list has matches or none: Search shops for the
     words (one live search, only when pressed) and Use the words anyway
     (the item as named, for its pasted chart). Fynd's list is never the
     whole choice. Search shops' listings join the same popup, under Fynd's
     catalog as their own section (Online stores), drawn as rows like
     Fynd's: one surface scrolls both, the two buttons pinned under it. A
     product link typed or pasted gets its own popup
     (#ffq-url) with Check product link, looked up only when pressed or on
     Enter. Clear (×) empties the words and the popups, nothing else. */
  const qInput = $('ffq-input');
  const qBox = $('ffq-box');
  const qWrap = $('ffq');
  const qField = $('ffq-field');
  const paste = $('ffi-paste');
  const toggle = $('ffi-paste-toggle');
  if (qInput && qBox && $('ffq-list') && $('ffq-status') && global.FyndSuggest && global.FyndSuggest.attach && global.SizeChart) {
    let pickedName = null;
    /* focus put back in the field by the page itself (after Search shops, Clear or Escape): the
       popup is not opened again by that focus */
    let quiet = false;
    const focusField = () => { quiet = true; try { qInput.focus({ preventScroll: true }); } finally { quiet = false; } };
    /* the words as shown (spaces collapsed), and as compared for "already searched" (case too) */
    const collapse = (t) => String(t || '').replace(/\s+/g, ' ').trim();
    const norm = (t) => collapse(t).toLowerCase();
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
      /* a short heading over the list; Search shops, under it, is the way past Fynd's list */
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
      /* set by the page, not typed: no search follows it */
      stopAuto();
      syncClear();
      closeUrl();
      /* the shops' answer was for other words */
      clearLive();
      /* what Fynd's list holds of it, for the item's card: its photo, code and kind */
      if (global.FindFitItem && typeof global.FindFitItem.hint === 'function') {
        global.FindFitItem.hint({ url: f.product.url, recordId: f.from === 'record' ? f.product.recordId : null, imageUrl: f.product.imageUrl, code: f.product.code, category: f.product.kindLabel, name: f.product.title || f.product.name, brand: f.brand && f.brand.name });
      }
      choose(f.product.url);
    }
    qInput.addEventListener('input', () => {
      syncClear();
      if (pickedName !== null && qInput.value !== pickedName) pickedName = null;
      /* other words: the shops' last answer was for the old ones */
      if (liveText !== null && key(qInput.value) !== liveText) clearLive();
      /* other words: the item named before (Use this item anyway) is let go */
      const named = global.FindFitItem && typeof global.FindFitItem.custom === 'function' ? global.FindFitItem.custom() : null;
      if (named && named.query !== qInput.value.trim() && typeof global.FindFitItem.forgetCustom === 'function') global.FindFitItem.forgetCustom();
      /* a product link typed or pasted here: its own popup, Check product link — nothing is looked
         up while it is edited, only when the shopper asks (checkLink) */
      if (linkish(qInput.value)) { stopAuto(); costLine(false); suggest.close(); drawUrl(); return; }
      closeUrl();
      suggest.soon(qInput.value);
      /* and once the shopper pauses, the online stores too (autoSoon) */
      autoSoon();
    });
    /* back in the field (focus or a click), the words' popup again — never when the page itself put focus there */
    const reopen = () => {
      if (quiet) return;
      if (linkish(qInput.value)) { drawUrl(); return; }
      if (pickedName === null && qInput.value.trim() && qBox.hidden) { suggest.soon(qInput.value); autoSoon(); }
    };
    qInput.addEventListener('focus', reopen);
    qInput.addEventListener('click', reopen);
    /* Enter never submits Find Fit's form from here; the arrows, Enter and Escape drive the list.
       A product link: Enter checks it. With no match on Fynd's list for these words, Enter searches
       the shops — once, as Search shops does; with Fynd's list still answering, it waits for that
       answer first. With matches listed, Enter picks one (the highlighted one, else the first) and
       never searches the shops */
    qInput.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && urlBox && !urlBox.hidden) { e.preventDefault(); closeUrl(); return; }
      if (suggest.key(e) || e.key !== 'Enter') return;
      e.preventDefault();
      const said = qInput.value.trim();
      if (linkish(said)) { checkLink(); return; }
      if (said.length < 2) return;
      /* once per words: the shops' answer for them already shown (or on its way) is not asked again —
         each new search is one of the plan's — unless that answer was an error, which may be retried */
      if (local.text === said && (local.state === 'empty' || local.state === 'error')) enterSearch();
      else if (local.text === said && local.state === 'loading') enterWaits = said;
      else if (local.text !== said) { enterWaits = said; suggest.soon(qInput.value); }
      else suggest.soon(qInput.value);
    });

    /* ---------- Online stores, and the popup's two actions, for any words, matches or none ----------
       Online stores: once the shopper pauses typing (AUTO_WAIT), words of at least AUTO_MIN
       characters that aren't a link are searched in the existing live product search
       (FyndLiveSearch → ProductSearch.find → /api/search), with the words themselves as the
       product name the provider is asked (o.phrase). Fynd's catalog is drawn first, as the words
       change, and stays where it is above them. Each new set of words is one of the plan's live
       product searches, said under its results; Load more is not. Only one search is ever on its
       way (FyndLiveSearch want): typing on while one is out waits for it, and then only the words
       still in the field are searched. Words already searched on this page (compared without case,
       extra spaces or a size read apart) are drawn from what was kept, never asked again — when
       typed again, refocused or asked again by Search shops or Enter. Nothing is searched for words
       the page itself put in the field (a pick), for a link, with the popup closed (Escape, a click
       away) or focus gone from the field. A search whose words failed is not tried again as the
       shopper types (Search shops tries it again); once the plan's searches are used up, or no
       product source is connected here, none is started automatically again on this page.
       Search shops: the same search for the words now, at once (and Enter, with no match on Fynd's
       catalog to pick) — never a second one for words already searched or on their way: the
       button says so and shows the results. Its results are listings only, drawn in the same popup
       under Online stores, below Fynd's catalog: a pick goes to the same lookup as any link
       (choose), carrying the listing's own name and brand, so they stay on the card if the page
       can't be read. Use the words anyway: the item exactly as the shopper named it, kept for the
       chart they paste (FindFitItem.useCustom) — no product is made up for it, and nothing is kept
       past this page. */
    const AUTO_WAIT = 400;
    const AUTO_MIN = 3;
    const liveGo = $('ffq-live-go');
    const anyway = $('ffq-anyway');
    const liveBox = $('ffq-live');
    const scroller = $('ffq-scroll');
    const beyond = $('ffq-beyond');
    /* the line's two wordings: before a search by the pause (said as soon as the popup opens for such
       words, so the cost is read before the first one is spent), and for Search shops alone */
    const BEYOND_PRESSED = beyond ? beyond.textContent : '';
    const BEYOND_PAUSE = 'Online stores are searched when you pause typing. Each new search uses one of your plan’s live product searches.';
    const HINT_IDS = qInput.getAttribute('aria-describedby') || '';
    let local = { state: null, text: null, parsed: null };
    let enterWaits = null;
    /* the words the Online stores section is for, compared (key: the words the shops are asked) */
    let liveText = null;
    let live = null;
    let autoTimer = null;
    /* no automatic search for the rest of the page: the plan's searches are used up, or no source is connected */
    let autoOff = false;
    /* words whose search failed: tried again only when asked (Search shops) */
    const autoFailed = new Set();
    /* the words the shops are asked: the shopper's own, the size read apart as Fynd's list reads it */
    const asking = (t) => global.FyndSuggest.parseQuery(collapse(t)).words;
    const key = (t) => norm(asking(t));
    /* a label with the shopper's words in it, quoted: one line, shortened at its end to fit (the
       button's name stays whole) */
    const quoted = (btn, before, text, after) => { if (btn) btn.replaceChildren(el('span', 'ffq-say', `${before}“${text}”${after}`)); };
    /* words that are searched as the shopper pauses: long enough, not a link, not put there by a pick */
    const autoFor = (text) => !autoOff && pickedName === null && collapse(text).length >= AUTO_MIN && !linkish(text) && key(text).length >= AUTO_MIN;
    /* the cost line shown (with its wording) or gone, and the field's description with it */
    function costLine(show, wording) {
      if (!beyond) return;
      if (wording) beyond.textContent = wording;
      beyond.hidden = !show;
      /* on a phone the popup's list gives the line its room (styles.css) */
      if (show) qBox.dataset.cost = 'said'; else delete qBox.dataset.cost;
      qInput.setAttribute('aria-describedby', show ? `${HINT_IDS} ffq-beyond`.trim() : HINT_IDS);
    }
    function label() {
      const text = collapse(qInput.value);
      /* no words to search (cleared, too short, a link): no cost to say */
      if (!text || linkish(text) || key(text).length < 2) { costLine(false); return; }
      const state = liveState();
      const mine = liveText !== null && liveText === key(text);
      if (liveGo) {
        if (mine && state === 'loading') quoted(liveGo, 'Searching shops for ', text, '…');
        else if (mine && state !== 'error') quoted(liveGo, 'Shops searched for ', text, ' — see results');
        else quoted(liveGo, 'Search shops for ', text, '');
        liveGo.dataset.searched = String(Boolean(mine && state !== 'error' && state !== 'loading'));
        /* busy while its search is on its way: said, never disabled (a disabled button drops focus) */
        if (mine && state === 'loading') liveGo.setAttribute('aria-disabled', 'true'); else liveGo.removeAttribute('aria-disabled');
      }
      quoted(anyway, 'Use ', text, ' anyway');
      /* what a search costs, under any words the pause will search (matches on Fynd's catalog or none, before
         the first search and after it); else, with nothing on Fynd's catalog and the shops not yet asked,
         where Search shops looks and what it costs. Read with the field while it shows */
      const pause = autoFor(text);
      costLine(pause || ((local.state === 'empty' || local.state === 'error') && !mine), pause ? BEYOND_PAUSE : BEYOND_PRESSED);
    }
    function clearLive() {
      liveText = null;
      if (live) live.forget();
      if (liveBox) liveBox.hidden = true;
    }
    function drawn(s, q, got) {
      const text = q && typeof q.text === 'string' ? q.text.trim() : null;
      local = { state: s, text, parsed: got && got.parsed ? got.parsed : local.text === text ? local.parsed : null };
      const none = s === 'empty' || s === 'error';
      if (s === null || (s === 'ready' && liveText !== key(text))) clearLive();
      if (s !== null) { label(); place(qBox, true); } else costLine(false);
      if (none && enterWaits === text) enterSearch();
      if (s !== 'loading') enterWaits = null;
    }
    function liveNow() {
      if (live) return live;
      const Live = global.FyndLiveSearch;
      if (!Live || !liveBox || !$('ffq-live-results') || !$('ffq-live-status') || !$('ffq-live-more')) return null;
      live = Live.create({
        input: qInput, go: null, list: $('ffq-live-results'), status: $('ffq-live-status'), more: $('ffq-live-more'), note: $('ffq-live-note'), box: liveBox,
        enterSearches: false,
        /* rows in the popup, under Fynd's catalog: the row is the pick */
        rows: true,
        /* the words asked as the product name they are, and each set of words' answer kept for this page */
        phrase: true,
        keep: true,
        pickLabel: 'Check its size chart',
        fallback: 'Paste the product’s link',
        coverageTail: 'A listing is only the product: what Fynd can compare is said once you pick one.',
        /* each answer drawn (a search, a page): the popup shown whole as it grew, or held to the room in view */
        drawn: () => { if (!qBox.hidden) { label(); place(qBox, true); } },
        refocus: focusField,
        onPick: (picked) => pickListing(picked)
      });
      return live;
    }
    const liveState = () => (liveBox && !liveBox.hidden ? liveBox.dataset.state || null : null);
    /* the popup shut by one of its own buttons: focus back in the field (a button pressed by
       keyboard is about to be hidden), without opening the popup again */
    function shutPopup() {
      stopAuto();
      if (qField && qField.contains(doc.activeElement) && doc.activeElement !== qInput) focusField();
      suggest.close();
      closeUrl();
    }
    /* the popup open for the words (Fynd's catalog asked again: free), and its Online stores section
       scrolled into view inside it — the page itself is moved only by place(), as for any answer */
    function showLive() {
      if (qBox.hidden) suggest.soon(qInput.value);
      if (!scroller || !liveBox || liveBox.hidden) return;
      const by = liveBox.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
      if (by > 0) scroller.scrollTop += by;
    }
    /* ---------- the pause: Online stores searched without a press ---------- */
    function stopAuto() {
      if (autoTimer !== null) global.clearTimeout(autoTimer);
      autoTimer = null;
    }
    function autoSoon() {
      stopAuto();
      if (!autoFor(qInput.value)) return;
      autoTimer = global.setTimeout(autoRun, AUTO_WAIT);
    }
    function autoRun() {
      autoTimer = null;
      const text = qInput.value;
      /* still wanted: the same kind of words, the popup open, and the shopper in the field */
      if (!autoFor(text) || qBox.hidden || !(qField ? qField.contains(doc.activeElement) : doc.activeElement === qInput)) return;
      const k = key(text);
      if (liveText === k || autoFailed.has(k)) return;
      liveSearch(true);
    }
    /* Search shops, or Enter (now or once Fynd's list has answered): the words' search at once. Words
       already searched, or on their way: their results shown, nothing spent — unless the shops'
       answer for them was an error, which may be tried again */
    function enterSearch() {
      stopAuto();
      if (liveText === key(qInput.value) && liveState() !== 'error') {
        enterWaits = null;
        if (qField && qField.contains(doc.activeElement) && doc.activeElement !== qInput) focusField();
        showLive();
        return;
      }
      liveSearch();
    }
    /* byPause: started by the pause, not by a press — the shopper is left where they are: focus stays where it is (on
       Clear, a listing or an action they tabbed to), and the popup is not scrolled to Online stores, so Fynd's catalog
       stays in view above them. A press (Search shops, Enter) brings its results into view, focus back in the field */
    function liveSearch(byPause) {
      const said = qInput.value.trim();
      if (said.length < 2 || linkish(said) || !liveNow()) return;
      const words = asking(said);
      const k = norm(words);
      if (k.length < 2) return;
      stopAuto();
      enterWaits = null;
      /* focus back in the field (the arrows and Enter work from there), the popup kept open */
      if (!byPause && qField && qField.contains(doc.activeElement) && doc.activeElement !== qInput) focusField();
      closeUrl();
      liveText = k;
      liveBox.hidden = false;
      /* drawn from what was kept, waiting for the search on its way, or one new search (FyndLiveSearch want) */
      const asked = live.want(words);
      label();
      if (!byPause) showLive();
      place(qBox, true);
      const settled = (state) => {
        if (state === 'limit' || state === 'not-configured') { autoOff = true; stopAuto(); }
        if (state === 'unavailable') autoFailed.add(k);
        else if (state === 'ok' || state === 'empty') autoFailed.delete(k);
        label();
      };
      Promise.resolve(asked).then(settled, () => label());
    }
    /* a listing picked: the popup closes, and the existing lookup runs by its link, with what the
       listing itself names (kept on the card whatever the lookup finds) */
    function pickListing(picked) {
      const p = picked.product || {};
      const brand = picked.from === 'catalogue' ? p.brandName : p.brand;
      shutPopup();
      if (global.FindFitItem && typeof global.FindFitItem.hint === 'function') {
        global.FindFitItem.hint({ url: picked.url, imageUrl: p.imageUrl, code: picked.from === 'catalogue' ? p.code : null, category: picked.from === 'catalogue' ? p.kindLabel : null, name: p.name, brand: brand || null, from: picked.from === 'catalogue' ? 'list' : 'listing' });
      }
      choose(picked.url);
    }
    /* the item as the shopper named it: their words exactly (spaces collapsed) are its name, for this
       page only; a brand only when the words name one of Fynd's brands exactly. A chart pasted for it
       stays the shopper's own (FindFitItem.takePaste): the name is display, never its identity */
    function useAnyway() {
      stopAuto();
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
    if (liveGo) liveGo.addEventListener('click', enterSearch);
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
    function checkLink() {
      const link = readLink(qInput.value);
      if (!link || link.home || !global.FindFitItem || typeof global.FindFitItem.takeLink !== 'function') return;
      stopAuto();
      closeUrl();
      qInput.value = '';
      syncClear();
      setPaste(true);
      global.FindFitItem.takeLink(link.url);
    }
    if (urlGo) urlGo.addEventListener('click', checkLink);

    /* ---------- Clear: the words and the popups only ----------
       The garment kept (step 1), an item already chosen and its sizing are left as they are; the
       shops' answer and an item named from these words go with them, as on any edit of the words */
    const clear = $('ffq-clear');
    function syncClear() { if (clear) clear.hidden = !qInput.value; }
    if (clear) {
      clear.addEventListener('click', () => {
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
       the shops, Load more), scrolled or resized. It grows at once; it is given back once nothing
       is still on its way (while the catalog or the shops are loading the popup is briefly shorter,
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
    /* Fynd's catalog or the shops still on their way: the popup is shorter now than it is about to be */
    const settling = () => [qBox.dataset.state, liveBox && !liveBox.hidden ? liveBox.dataset.state : null].some((st) => st === 'loading' || st === 'loading-more');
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
      if (open) { stopAuto(); suggest.close(); closeUrl(); }
      toggle.setAttribute('aria-expanded', String(open));
      toggle.textContent = open ? 'Or search by name' : 'Or paste a product link';
      const f = open ? $('ffi-link') : qInput;
      if (f) f.focus();
    };
    if (toggle) toggle.addEventListener('click', () => setPaste(paste.hidden));
    /* on a desktop, the search is ready for typing the moment the page opens */
    const desktop = Boolean(global.matchMedia && global.matchMedia('(min-width: 900px) and (hover: hover) and (pointer: fine)').matches);
    if (desktop && (!doc.activeElement || doc.activeElement === doc.body)) qInput.focus({ preventScroll: true });
    global.FindFitQuick = { setPaste, close: () => { suggest.close(); closeUrl(); }, pick: pickFound };
  }
})(typeof window !== 'undefined' ? window : globalThis);
