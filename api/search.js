/* =========================================================
   FindWear — product search

   Takes the structured intent produced by /api/interpret and asks the
   configured product source for real listings. Every record passes the
   verification gate in _providers/product-source.js before it is returned,
   so a product missing its title, brand, price, image or exact product
   URL never reaches the browser.

   This endpoint holds provider credentials server-side, the same way
   /api/interpret holds the OpenAI key. Nothing here is ever sent to a
   browser except verified product records.

   Environment
     PRODUCT_SOURCE   name of the adapter to use. Unset, or naming an
                      adapter that is not configured, makes this endpoint
                      answer 503 and the interface says no product source
                      is connected.
     ALLOWED_ORIGIN   origins allowed to call this from a browser, beyond
                      the deployment's own. Comma-separated. See _cors.js.

   Metering
     A live search spends product-search quota, so each one is counted
     against the caller's plan — 3 a day on Free, 100 a month on Pro,
     500 on Max. The plan is read from the stored user record, which is
     derived from a Stripe subscription; nothing in the request can
     change it. A caller with none left gets a 429 saying when theirs
     comes back. See api/_meter.js.

     A cache hit is still a search. The shopper asked, and they were
     answered, so it costs them exactly what a cold search costs them:
     one. What the cache changes is what it costs US — see below.

   Time
     The request answers within REQUEST_BUDGET_MS below, whatever the
     product source does. The search leg is capped short of that so the
     offer lookups — which is where the retailer links come from — still
     have a window, and a lookup still in flight when the deadline
     arrives is aborted rather than waited for. What verified inside the
     budget is what comes back: a short page of real products, not an
     error. See api/_providers/openwebninja.js. SerpApi and Serper are
     held to the same clock (api/_providers/deadline.js), and a provider
     that does not answer inside it fails with an error that says it
     timed out, and which provider it was.

   Serper's organic fallback
     When a source's whole batch names no shop — Serper's /shopping
     results are Google's own cards — and the source has an organic
     endpoint, that endpoint is asked too, and each listing it offers is
     read off its own page by discovery's price and image gates before
     it reaches the verification gate below. See recordsFrom().

   Pages ("Load more")
     A request with `paginate: true` is answered with `page`, `hasMore`
     and, when there is more, `nextCursor`. Sending `{ cursor }` back
     asks the SAME source for its NEXT page of the SAME search — the
     intent, page size and source are held on the server under the
     cursor (api/_providers/pages.js), never re-read from the request.
     Products shown on an earlier page are not shown again.

     A cursor page is not charged as another search: the shopper paid
     for this search on page 1, and Load more is browsing it. It is held
     to provider-cost limits instead — at most pages.MAX_PAGES pages per
     paid search, each cursor single-use and unguessable, 30 minutes of
     life, and the `search:more` rate limit per caller
     (api/_ratelimit.js). Only a source that declares `paginates: true`
     is offered more than one page; any other answers hasMore: false.
     A request without `paginate` is answered exactly as before.

   Caching
     Both halves of a search are cached in api/_cache.js: the records a
     search produced, for 30 minutes, and each product's offer, for two
     hours. What is stored is RECORDS, never products, so a cache hit
     runs through verifyAll below exactly as a live answer does and a
     record that would fail the gate today fails it today. Only a search
     that verified something is stored, and a provider failure is never
     stored at all.
   ========================================================= */

'use strict';

const { getProvider, verifyAll, providerChain, outOfSearches, linkless, failureKind } = require('./_providers/product-source');
const { withoutContradictions } = require('./_providers/garment-filter');

/* the refusal a verified product is counted under when it is plainly a
   different garment from the one asked for */
const GARMENT_CONTRADICTION = 'contradicts-the-requested-garment';
/* ...and when it is a garment the request said it did not want */
const RULED_OUT = 'ruled-out-by-the-request';
const { readListings } = require('./_providers/retailer-page');
const { queryFrom, shapeConcepts, shapePhrase } = require('./_providers/query');
const { rankByIntent } = require('./_providers/relevance');
const { timedOut } = require('./_providers/deadline');
const { handledPreflight } = require('./_cors');
const { envReport } = require('./_env-report');
const meter = require('./_meter');
const cache = require('./_cache');
const { SEARCHES } = require('./_plans');
const pages = require('./_providers/pages');
const limits = require('./_ratelimit');
const { PROVIDERS } = require('./_providers/product-source');

const MAX_LIMIT = 24;
const DEFAULT_LIMIT = 12;

/* How long the whole request has before it answers with whatever it has
   got. The browser stops listening at 15s (assets/search.js), so
   answering inside nine leaves room for a cold start, TLS and the trip
   back — and means a slow product source produces a short page rather
   than an error the shopper waited fifteen seconds to be told.

   Every provider call is bounded by what remains of this, so no single
   upstream request can spend the browser's whole window on its own. */
const DEFAULT_REQUEST_BUDGET_MS = 9000;
const requestBudget = () => Number(process.env.FYND_REQUEST_BUDGET_MS) || DEFAULT_REQUEST_BUDGET_MS;

const asArray = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim()) : []);

function asNumber(v) {
  const n = typeof v === 'string' ? Number(v.replace(/[^0-9.]/g, '')) : v;
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : null;
}

/* Accepts only the intent fields /api/interpret produces, so a caller
   cannot smuggle arbitrary parameters through to a provider. */
function shapeIntent(raw) {
  const i = raw && typeof raw === 'object' ? raw : {};
  const shaped = {
    categories: asArray(i.categories),
    colors: asArray(i.colors),
    occasions: asArray(i.occasions),
    fits: asArray(i.fits),
    brands: asArray(i.brands),
    styles: asArray(i.styles),
    /* the garment and its descriptors in the shopper's words, when the
       interpreter read them: "hoodie", "pleated", "double-breasted" */
    garments: asArray(i.garments),
    descriptors: asArray(i.descriptors),
    keywords: asArray(i.keywords),
    maxPrice: asNumber(i.maxPrice),
    minPrice: asNumber(i.minPrice),
    season: typeof i.season === 'string' ? i.season.trim() : null,
    gender: typeof i.gender === 'string' ? i.gender.trim() : null,
    /* what a descriptive request most likely means, held to its shape;
       null for a request that named its garment in shop words, which is
       then searched exactly as it always was */
    concepts: shapeConcepts(i.concepts)
  };
  /* a product name as the shopper typed it, searched in their own words
     and order (Find Fit step 2; see api/_providers/query.js). Only when
     sent: any other request is shaped exactly as it always was */
  const phrase = shapePhrase(i.phrase);
  if (phrase) shaped.phrase = phrase;
  return shaped;
}

/* The attachment manifest the browser sends: name, type and size only.
   Nothing here reads a file, because no file content is transmitted —
   see assets/search.js. It is shaped and counted so the request format
   is settled and a future reader has something defined to consume, and
   so the reply can state plainly that it changed nothing. */
const MAX_ATTACHMENTS = 8;

function shapeAttachments(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, MAX_ATTACHMENTS).map((item) => {
    const a = item && typeof item === 'object' ? item : {};
    return {
      name: typeof a.name === 'string' ? a.name.slice(0, 200) : '',
      type: typeof a.type === 'string' ? a.type.slice(0, 100) : '',
      size: Number.isFinite(Number(a.size)) && Number(a.size) >= 0 ? Number(a.size) : 0,
      kind: a.kind === 'image' || a.kind === 'document' ? a.kind : 'document'
    };
  }).filter((a) => a.name);
}

function readBody(req) {
  if (req.body && typeof req.body === 'object') return Promise.resolve(req.body);
  if (typeof req.body === 'string') {
    try { return Promise.resolve(JSON.parse(req.body)); } catch (e) { return Promise.resolve({}); }
  }
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (chunk) => { data += chunk; if (data.length > 20000) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(data)); } catch (e) { resolve({}); } });
    req.on('error', () => resolve({}));
  });
}

/* One search, through the cache and the gate.

   Three outcomes, and the caller can tell them apart:

     * a cache hit — no provider request of any kind was made
     * a coalesced miss — an identical search was already in flight, and
       this one waited on it rather than buying the same answer twice
     * a miss — the provider was asked, and if the gate liked the answer
       it was stored for the next shopper

   The gate runs on all three. That is the point of storing records
   rather than products: the rules about what may be shown live in one
   place and apply to a cached answer at the moment it is served, not at
   the moment it was stored.

   Throws whatever the provider throws, so the handler can answer 502 —
   and so nothing about a failure reaches the cache. */
/* The search a shopper's request runs: the configured source, and — only
   when that source says its allowance is spent — the fallback the
   product source names (see providerChain in _providers/product-source).
   Every answer, from either, goes through findProducts and so through
   the same verification gate. Any other failure is thrown as it always
   was. The answer says which source it came from and, when it fell
   back, from what and why. */
async function searchWithFallback(primary, intent, limit, stats, deadline, paging) {
  const page = paging && paging.page > 1 ? paging.page : 1;
  /* a later page is asked of the source that answered page 1, and only
     of it: another source's "page 2" is a different list */
  const chain = page > 1 ? [primary] : providerChain(primary);
  let refused = null;
  for (let at = 0; at < chain.length; at += 1) {
    const provider = chain[at];
    try {
      const found = await findProducts(provider, intent, limit, stats, deadline, page);
      return Object.assign(found, {
        provider: provider.name,
        fellBackFrom: refused
      });
    } catch (err) {
      const said = err && err.message ? String(err.message).split('\n')[0] : String(err);
      /* When the fallback fails too, its error is what the search answers
         with — unchanged, so the handler and every rule reading it see
         what they always saw. The primary's refusal rides along on it as
         a property, so a log line or a benchmark can say why the primary
         was passed over instead of showing only the fallback's error.
         Adapters redact their keys out of every message before throwing. */
      if (refused && err && typeof err === 'object' && !err.fellBackFrom) {
        try { err.fellBackFrom = refused; } catch (ignored) { /* a frozen error is reported as it came */ }
      }
      if (!outOfSearches(err) || (err && err.internal) || at + 1 >= chain.length) throw err;
      refused = { provider: provider.name, reason: said.slice(0, 200) };
      console.warn('Product source out of searches; falling back.', provider.name, '->', chain[at + 1].name);
    }
  }
  throw new Error('no product source answered');
}

/* What one provider has to offer the gate for one search.

   The adapter's search, and — only when not one record it returned
   names a shop, and only from a source that has an organic endpoint —
   that endpoint too, with each organic listing read off its own page
   (see _providers/retailer-page.js). That is catalogue discovery's rule,
   shared through product-source.js, and today it means Serper: its
   /shopping results are Google's own cards and carry no retailer URL,
   while its web results are the shops' own pages.

   Nothing here loosens anything. The shopping records still go to the
   gate and are still refused, and counted, for having no link. The
   organic records go after them, in the engine's order, carrying only
   what their own pages proved; a listing whose page proved nothing goes
   to the gate as it came and is refused there. A failed organic search
   is recorded and the shopping batch is answered as it was. */
async function recordsFrom(provider, intent, limit, deadline, page) {
  const at = page > 1 ? { page } : {};
  const hasOrganic = typeof provider.searchOrganic === 'function';
  const started = Date.now();
  const timing = {};

  /* On a live search — one with a deadline — the organic search is
     STARTED alongside the product search rather than after it. Which
     records are used does not change: the organic ones only when the
     product batch names no shop (or its search ran out of time), exactly
     as before. What changes is that the organic search no longer waits
     for the product search, and no longer gets only what is left after
     it: it has the same share of the clock it would have had if it had
     gone first, and the product search is bounded by the same reserve —
     the time the pages need — rather than by room for a second search on
     top. A live benchmark showed the cost of the old order: /shopping
     taking its full share, timing out, and handing the organic search
     about a second, which it could not answer in.

     Catalogue discovery passes no deadline and keeps the old order: the
     organic endpoint is asked only after a linkless batch. On a live
     search, a product batch that DOES name a shop leaves the organic
     request it did not need to finish in the background, unread. */
  let early = null;
  if (hasOrganic && deadline) {
    early = provider.searchOrganic(intent, Object.assign({ limit, deadline }, at)).then(
      (value) => { timing.organicMs = Date.now() - started; return { value }; },
      (error) => { timing.organicMs = Date.now() - started; return { error }; }
    );
  }

  /* A product search that runs out of its share of the clock is, for a
     source with an organic endpoint, a batch that named no shop. So is
     one that FAILS while the organic search is already under way beside
     it: an HTTP error, an error payload, a body that is not JSON. The
     organic answer was already being paid for, and throwing the query
     away over the other endpoint's failure is how a live run lost three
     queries it could have answered. Only when the organic search fails
     too is the product search's error what the query answers with — its
     message first, so the fallback rule reads exactly what it read
     before. Without an organic search in flight, only a timeout falls
     through, as before. */
  let batch;
  let productTimeout = null;
  try {
    batch = await provider.search(intent, Object.assign({ limit, deadline, organicInFlight: Boolean(early) }, at));
  } catch (err) {
    timing.productSearchMs = Date.now() - started;
    if (!hasOrganic || !(timedOut(err) || early)) throw err;
    productTimeout = err;
    batch = [];
  }
  if (timing.productSearchMs === undefined) timing.productSearchMs = Date.now() - started;
  /* the adapter carries its funnel on the array itself; a cache
     entry and a coalesced follower both need it as a plain field */
  let records = Array.from(batch || []);
  let diagnostics = (batch && batch.diagnostics) || null;
  if (!linkless(records) || !hasOrganic) {
    return { records, diagnostics: early ? Object.assign({}, diagnostics || {}, { timing }) : diagnostics };
  }

  const organic = {
    asked: productTimeout ? (timedOut(productTimeout) ? 'after the product search timed out' : 'after the product search failed') : 'after a linkless batch',
    /* whether it was already under way when the product batch came back */
    startedAlongside: Boolean(early),
    productSearchTimedOut: productTimeout && timedOut(productTimeout) ? String(productTimeout.message).slice(0, 200) : null,
    productSearchFailed: productTimeout && !timedOut(productTimeout) ? String(productTimeout.message).split('\n')[0].slice(0, 200) : null,
    offered: 0, failed: null, diagnostics: null, pages: null
  };
  try {
    let found;
    if (early) {
      const settled = await early;
      if (settled.error) throw settled.error;
      found = settled.value;
    } else {
      found = await provider.searchOrganic(intent, Object.assign({ limit, deadline }, at));
      timing.organicMs = Date.now() - started;
    }
    const listings = Array.from(found || []);
    organic.offered = listings.length;
    organic.diagnostics = (found && found.diagnostics) || null;
    /* the shopper's own phrase, which a category page's products are
       held to before any of them is read */
    const pagesFrom = Date.now();
    const read = await readListings(listings, { limit, deadline, query: queryFrom(intent) });
    timing.pagesMs = Date.now() - pagesFrom;
    organic.pages = read.diagnostics;
    records = records.concat(read.records);
  } catch (err) {
    const said = err && err.message ? String(err.message).split('\n')[0].slice(0, 200) : String(err);
    /* both halves failed: the answer names both, the product search's
       timeout first so the fallback rule reads it exactly as before */
    if (productTimeout) throw new Error(`${productTimeout.message}; the organic search failed too: ${said}`);
    organic.failed = said;
  }
  timing.totalMs = Date.now() - started;
  organic.timing = timing;
  diagnostics = Object.assign({}, diagnostics || {}, { organic });
  return { records, diagnostics };
}

/* A stage of the search that runs on what the provider already answered:
   the gate, the garment filter, the ranking. If one of these throws, the
   provider is not at fault and must not be reported as unavailable — a
   bug of ours reading as "the product source is unavailable right now"
   sends whoever reads it after an outage that is not there. So the error
   is marked as ours, and says which stage. */
function ownStage(stage, run) {
  try {
    return run();
  } catch (err) {
    throw Object.assign(new Error(`Fynd's ${stage} stage failed: ${err && err.message ? err.message : err}`), { internal: true, stage, cause: err });
  }
}

async function findProducts(provider, intent, limit, stats, deadline, page) {
  /* whatever this adapter says changes its results beyond the intent; a
     later page is its own entry, and page 1 keeps the key it always had */
  const own = typeof provider.cacheContext === 'function' ? provider.cacheContext() : {};
  const context = page > 1 ? Object.assign({}, own, { page }) : own;
  const key = cache.searchKey({ provider: provider.name, intent, limit, context });

  const cached = await cache.readSearch(key, stats);
  let payload = cached;
  let storeable = false;

  if (!payload) {
    const run = await cache.coalesce(key, () => recordsFrom(provider, intent, limit, deadline, page));
    payload = run.value;
    /* the request that made the provider call writes the entry; a
       follower would only write the same thing over the top of it */
    storeable = !run.coalesced;
    if (run.coalesced) stats.searchCache.coalesced += 1;
  }

  const funnel = payload.diagnostics ? Object.assign({}, payload.diagnostics) : null;
  if (funnel) {
    /* the adapter's own offer-cache counters belong to this request only
       when this request really ran a search: replaying the counters
       stored with a hit would report lookups nobody made */
    if (!cached) cache.merge(stats, funnel.cache);
    delete funnel.cache;
  }

  const { products, rejected } = ownStage('verification', () => verifyAll(payload.records, { retailer: provider.defaultRetailer }));

  /* Stored only here, and only because the gate has just produced real
     products out of these records. A search that verified nothing is not
     stored: it may be the provider having a bad minute, and half an hour
     of that is not worth keeping. */
  if (storeable && products.length) {
    await cache.writeSearch(key, {
      records: payload.records,
      diagnostics: funnel,
      /* what the cold search cost, and therefore what each hit saves */
      providerRequests: 1 + ((funnel && funnel.offers && Number(funnel.offers.lookupsMade)) || 0)
    }, stats);
  }

  /* After the gate, and only removing: a verified product that is plainly
     a different garment from every one the request names (see
     _providers/garment-filter.js). The order is the provider's, less
     those. Counted with the gate's own refusals, so a thinner page says
     why. */
  const filtered = ownStage('garment filter', () => withoutContradictions(products, intent));
  const refusedAll = Object.assign({}, rejected);
  const contradicted = filtered.removed.filter((one) => one.kind !== 'ruled-out').length;
  const excluded = filtered.removed.length - contradicted;
  if (contradicted) refusedAll[GARMENT_CONTRADICTION] = contradicted;
  if (excluded) refusedAll[RULED_OUT] = excluded;

  /* Last, and only ever reordering: a DESCRIPTIVE request ("something
     like a hoodie but cleaner") was searched with concepts the shopper
     never typed, so its verified products are put in order of how
     plainly each one's own title is what the request most likely means
     (see _providers/relevance.js). A request that named its garment in
     shop words is shown in the provider's order, exactly as before. The
     same products either way: nothing is added, removed or rewritten. */
  const ordered = ownStage('ranking', () => rankByIntent(filtered.products, intent));

  return {
    records: payload.records,
    products: ordered.products,
    /* whether the order above is ours or the provider's */
    reordered: ordered.applied,
    rejected: refusedAll,
    /* which verified products were removed, where each stood among them,
       and why — for the benchmark and the server; the browser gets the count */
    semanticRemoved: filtered.removed,
    funnel,
    servedFromCache: Boolean(cached)
  };
}

/* The organic stage's sample refusals and reason tally carry the
   gates' own words about particular listings. The benchmark reads them off findProducts directly;
   the browser gets the counts and nothing out of a record. */
function withoutSamples(funnel) {
  if (!funnel || !funnel.organic || !funnel.organic.pages) return funnel;
  const pages = Object.assign({}, funnel.organic.pages);
  delete pages.samples;
  delete pages.reasons;
  delete pages.failedPages;
  delete pages.discoveryPages;
  return Object.assign({}, funnel, { organic: Object.assign({}, funnel.organic, { pages }) });
}

/* The page size a request asks for, held to what the endpoint serves. */
const limitOf = (raw) => Math.min(Math.max(Number(raw) || DEFAULT_LIMIT, 1), MAX_LIMIT);

/* The search a request runs, from its body to the answer the browser is
   sent — everything /api/search does except checking and charging the
   shopper's allowance. The handler below wraps exactly this, and so does
   scripts/probe-openwebninja.js, so a probe that works or fails has run
   the route's own request, deadline, cache, gate, filter and ranking —
   not a copy of them.

   Returns { status, body } for an answer that is final as it stands (a
   failure), or { status: 200, found, compose } for a search that
   happened: `compose(usage)` builds the 200 body, read at the moment it
   is called so its timing includes whatever the caller did in between. */
async function runSearch(body, options) {
  const o = options || {};
  const provider = o.provider || getProvider();
  const startedAt = o.startedAt || Date.now();
  const budgetMs = o.budgetMs || requestBudget();
  const deadline = o.deadline || startedAt + budgetMs;
  const b = body && typeof body === 'object' ? body : {};
  /* a cursor page brings its own intent and page size, from the server */
  const intent = o.intent || shapeIntent(b.intent);
  const attachments = shapeAttachments(b.attachments);
  const limit = o.limit || limitOf(b.limit);
  const paginate = Boolean(o.paginate || b.paginate === true);
  const page = paginate && Number(o.page) > 1 ? Math.floor(Number(o.page)) : 1;

  const cacheStats = cache.counters();

  let found;
  try {
    found = await searchWithFallback(provider, intent, limit, cacheStats, deadline, { page });
  } catch (err) {
    /* A stage of ours failed on an answer the provider did give: that is
       not the source being unavailable, and is not reported as if it
       were. A 500, naming the stage — never the provider's records, the
       request or a key. */
    if (err && err.internal) {
      console.error('Search failed inside Fynd', provider.name, `${Date.now() - startedAt}ms`, `stage: ${err.stage}`, err.message,
        err.cause && err.cause.stack ? String(err.cause.stack).split('\n').slice(1, 3).join(' | ').trim() : '');
      return {
        status: 500,
        error: err,
        body: { error: 'The search failed inside Fynd.', reason: 'internal', stage: err.stage, source: provider.name }
      };
    }
    /* Only the search itself can reach here. An offer lookup that fails
       or runs out of time leaves its own record without a link, and the
       gate drops that one record — never the search. So a 502 means the
       search produced nothing usable at all, and a search that came back
       with something and then ran short of time is answered below with
       what it did verify. */
    /* A network failure's message is only "fetch failed"; what failed is
       on its cause, so the cause's code is logged with it. */
    const cause = err && err.cause ? (err.cause.code || err.cause.message || '') : '';
    console.error('Product source failed', provider.name, `${Date.now() - startedAt}ms`, err && err.message,
      cause ? `(cause: ${String(cause).slice(0, 120)})` : '',
      err && err.fellBackFrom ? `(after ${err.fellBackFrom.provider} refused: ${err.fellBackFrom.reason})` : '');
    /* A source that answered too slowly for the budget is told apart
       from one that failed: both left nothing to verify, so both are a
       502, but "unavailable" for a source that was merely slow sends
       whoever reads it looking for an outage that is not there. */
    const late = timedOut(err);
    return {
      status: 502,
      error: err,
      body: {
        error: late ? 'The product source did not answer in time.' : 'The product source is unavailable right now.',
        reason: late ? 'timeout' : 'failed',
        /* Which failure, so it can be read off the browser's own network
           panel: the kind (invalid-key, bad-request, rate-limited,
           server-error, network, timeout, ...) and the status the source
           answered with, when it answered at all. A status and a word —
           never the source's message, a URL or a key. */
        kind: failureKind(err),
        upstreamStatus: Number.isInteger(err && err.status) ? err.status : null,
        source: provider.name
      }
    };
  }

  /* The source answered with records, every one of them still needed a
     seller's price and link, and the lookups for them ran out of time
     before a single one came back usable. That is not "nothing matched":
     the products may well be there, and the page must not say they are
     not. It is answered as what it is — the source not answering in
     time — with the same counts the 200 would have carried, so whoever
     reads it can see how far the search got. A page with even one
     verified product is still a 200 with that product; a search whose
     lookups ANSWERED and showed nothing usable is still an honest empty
     200. Like any search that failed upstream, it is not charged. */
  if (pricesNotConfirmedInTime(found)) {
    const counts = composeBody(found, { provider, limit, attachments, budgetMs, startedAt, deadline, cacheStats }, null);
    console.warn('Search confirmed no prices in time', provider.name, `${Date.now() - startedAt}ms`, JSON.stringify(counts.diagnostics.offers || {}));
    return {
      status: 502,
      body: {
        error: 'The product source did not confirm any prices in time.',
        reason: 'timeout',
        kind: 'timeout',
        stage: 'offers',
        upstreamStatus: null,
        source: counts.source,
        returned: counts.returned,
        rejected: counts.rejected,
        diagnostics: counts.diagnostics
      }
    };
  }

  /* Pages: what this page adds to the ones before it. Applied only to a
     paginated request, so the search page's answer is what it was. */
  let paging = null;
  if (paginate) {
    const fresh = pages.unseen(found.products, o.seen, limit);
    found = Object.assign({}, found, { products: fresh.products });
    const answered = PROVIDERS[found.provider] || provider;
    const supported = pages.supports(answered);
    paging = {
      page,
      pageSize: limit,
      /* more is offered only from a source that pages, only when it
         answered with at least a full page (a short page is its last),
         and inside the depth one paid search may be browsed */
      hasMore: supported && page < pages.MAX_PAGES && Array.isArray(found.records) && found.records.length >= limit,
      supported,
      maxPages: pages.MAX_PAGES,
      repeatedRemoved: fresh.repeated,
      seen: fresh.seen
    };
  }

  const compose = (usage) => {
    const answer = composeBody(found, { provider, limit, attachments, budgetMs, startedAt, deadline, cacheStats }, usage);
    if (paging) {
      Object.assign(answer, {
        page: paging.page,
        hasMore: paging.hasMore,
        nextCursor: null,
        pagination: { supported: paging.supported, pageSize: paging.pageSize, maxPages: paging.maxPages, repeatedRemoved: paging.repeatedRemoved }
      });
    }
    return answer;
  };

  return { status: 200, found, intent, limit, paging, compose };
}

/* Whether a search that showed nothing did so because the offer lookups
   ran out of time, rather than because what came back was unusable.
   Read off the adapter's own tally; a source without offer lookups never
   answers this way. */
function pricesNotConfirmedInTime(found) {
  const offers = found && found.funnel && found.funnel.offers;
  if (!offers || found.servedFromCache) return false;
  if (found.products.length || !Array.isArray(found.records) || !found.records.length) return false;
  if (Number(offers.resolvedFromOffers) > 0) return false;
  return Number(offers.lookupsTimedOut) > 0 || offers.budgetExpired === true;
}

/* The 200 body, built when it is sent so its timing includes whatever
   the caller did in between. */
function composeBody(found, context, usage) {
  const { provider, limit, attachments, budgetMs, startedAt, deadline, cacheStats } = context;
  const { records, products, rejected } = found;

  /* An adapter may carry a stage-by-stage account of what it did. Without
     one, a search that returns nothing looks identical whether the source
     had no stock, the records could not be parsed, the links could not be
     obtained, or the budget filter took them all.

     `cache` is always present, on every answer, so "this was free" and
     "this cost us fourteen requests" are never a guess. It carries
     counts and nothing else: no key, no digest, nothing a record or an
     intent was stored under. */
  const diagnostics = Object.assign({}, withoutSamples(found.funnel) || {}, {
    reachedGate: records.length,
    /* which source answered, and from which one it fell back and why */
    provider: found.provider || provider.name,
    fellBackFrom: found.fellBackFrom || null,
    verified: products.length,
    /* verified, and then removed as plainly a different garment: a count,
       never a title */
    removedAsAnotherGarment: Array.isArray(found.semanticRemoved) ? found.semanticRemoved.length : 0,
    /* whether a descriptive request's results were put in the order of
       what it most likely means: a yes or no, never a score */
    reorderedByIntent: Boolean(found.reordered),
    rejected,
    cache: cache.report(cacheStats, { servedFromCache: found.servedFromCache }),
    /* where the time went, so "the page is short" and "the source was
       slow" are never the same question. Milliseconds and nothing else:
       no key, no term, nothing out of a record. */
    timing: {
      budgetMs,
      totalMs: Date.now() - startedAt,
      deadlineExpired: Date.now() >= deadline
    }
  });

  if (!products.length) {
    /* server log only; counts and key names, never a value from a record */
    console.warn('Search verified nothing.', JSON.stringify(diagnostics));
  }

  return {
    /* the source that actually answered: the fallback, when it was used */
    source: found.provider || provider.name,
    products: products.slice(0, limit),
    /* how many the source returned that could not be verified, and why —
       so a badly behaved provider shows up instead of silently thinning */
    returned: Array.isArray(records) ? records.length : 0,
    rejected,
    diagnostics,
    /* said out loud so an attachment is never mistaken for something
       that shaped these results. It did not. */
    attachments: { received: attachments.length, used: 0, reason: attachments.length ? 'Attachments are not read yet.' : null },
    /* so the meter on screen moves without a second round trip */
    usage
  };
}

module.exports = async function handler(req, res) {
  /* answers the preflight, and refuses an origin that is not allowed */
  if (handledPreflight(req, res)) return;
  if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST.' });

  /* The clock this whole request answers by. Started here so everything
     it does — reading the plan, the search, the offer lookups — runs
     inside one budget, rather than each step holding a timeout of its
     own that nothing adds up. */
  const startedAt = Date.now();
  const budgetMs = requestBudget();
  const deadline = startedAt + budgetMs;

  const provider = getProvider();
  if (!provider.configured()) {
    /* No real source is connected. Saying so is the whole point: the
       alternative would be serving something invented.

       The log records which variables this function can actually see, so
       "never configured" and "configured somewhere this deployment
       cannot read" can be told apart. States only — never values. */
    console.warn('No product source configured. env:', envReport());
    return res.status(503).json({
      error: 'No product source is configured.',
      source: null
    });
  }

  /* Checked before the provider is called, so a shopper with nothing
     left costs no quota. Counted after it answers, so a search that
     failed upstream is not charged to them. */
  const { identity, state, blocked } = await meter.guard(req, res, SEARCHES);
  const body = await readBody(req);

  /* Load more on a search already paid for: see "Pages" above */
  if (typeof body.cursor === 'string' && body.cursor) {
    return nextPage(req, res, body.cursor, { identity, state, provider, startedAt, budgetMs, deadline });
  }

  if (blocked) return meter.overLimit(res, state);

  const outcome = await runSearch(body, { provider, startedAt, budgetMs, deadline });
  if (outcome.status !== 200) return res.status(outcome.status).json(outcome.body);

  /* The search happened — from the provider or from the cache — whatever
     the gate then makes of the records: the quota was spent either way,
     and it is the shopper's one search either way. */
  const after = await meter.spend(identity, SEARCHES, 1);
  const answer = outcome.compose(meter.report(after || state));
  if (outcome.paging && outcome.paging.hasMore) {
    answer.nextCursor = await issueCursor(outcome, 2);
    if (!answer.nextCursor) answer.hasMore = false;
  }
  return res.status(200).json(answer);
};

/* The cursor for the page after this one, or null when the store could
   not keep it — in which case no more is offered rather than a Load
   more that could only fail. */
async function issueCursor(outcome, nextPageNumber) {
  try {
    return await pages.issue({
      provider: outcome.found.provider,
      intent: outcome.intent,
      limit: outcome.limit,
      page: nextPageNumber,
      seen: outcome.paging.seen
    });
  } catch (err) {
    console.error('Could not keep a search cursor.', err && err.message);
    return null;
  }
}

/* One later page of a paid search. Not metered as a search; held to
   the cursor's own limits and the `search:more` rate limit instead. */
async function nextPage(req, res, cursor, context) {
  const { identity, state, startedAt, budgetMs, deadline } = context;
  const gate = await limits.check('search:more', identity.subject);
  if (!gate.allowed) {
    if (typeof res.setHeader === 'function') res.setHeader('Retry-After', String(gate.retryAfter || 60));
    return res.status(429).json({ error: 'Too many pages at once. Try again in a few minutes.', reason: 'rate-limited', retryAfter: gate.retryAfter || 60 });
  }

  let taken;
  try {
    taken = await pages.take(cursor);
  } catch (err) {
    console.error('Could not read a search cursor.', err && err.message);
    return res.status(503).json({ error: 'More results are not available right now. Search again to see more.', reason: 'cursor-unavailable' });
  }
  if (taken.refused === 'in-use') {
    return res.status(409).json({ error: 'That page is already loading.', reason: 'cursor-in-use' });
  }
  if (taken.refused) {
    return res.status(410).json({ error: 'These results have expired. Search again to see more.', reason: 'cursor-expired' });
  }
  await limits.note('search:more', identity.subject);

  const held = taken.state;
  const provider = PROVIDERS[held.provider];
  if (!provider || !provider.configured() || !pages.supports(provider) || !(held.page > 1) || held.page > pages.MAX_PAGES) {
    return res.status(410).json({ error: 'These results have expired. Search again to see more.', reason: 'cursor-expired' });
  }

  const outcome = await runSearch({}, {
    provider, startedAt, budgetMs, deadline,
    intent: shapeIntent(held.intent),
    limit: limitOf(held.limit),
    paginate: true,
    page: held.page,
    seen: held.seen
  });
  if (outcome.status !== 200) {
    /* nothing was shown, so the shopper may try this page again */
    await pages.giveBack(cursor, held).catch(() => {});
    return res.status(outcome.status).json(outcome.body);
  }
  const answer = outcome.compose(meter.report(state));
  if (outcome.paging.hasMore) {
    answer.nextCursor = await issueCursor(outcome, held.page + 1);
    if (!answer.nextCursor) answer.hasMore = false;
  }
  return res.status(200).json(answer);
}

module.exports.shapeIntent = shapeIntent;
module.exports.shapeAttachments = shapeAttachments;
/* exported for scripts/test-cache.js and scripts/bench-offer-resolution.js,
   so both measure the path a shopper actually takes */
module.exports.findProducts = findProducts;
module.exports.recordsFrom = recordsFrom;
/* exported for scripts/test-live-organic.js: what the browser is sent */
module.exports.withoutSamplesForTest = withoutSamples;
module.exports.searchWithFallback = searchWithFallback;
/* the endpoint's own budget and page size, for scripts/bench-live.js */
module.exports.requestBudget = requestBudget;
module.exports.DEFAULT_LIMIT = DEFAULT_LIMIT;
/* the route's search without the allowance around it, for
   scripts/probe-openwebninja.js and scripts/bench-messy-live.js */
module.exports.runSearch = runSearch;
module.exports.limitOf = limitOf;
