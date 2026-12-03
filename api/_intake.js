/* =========================================================
   Fynd — shared product and chart intake (Phase 1)

   A shopper who has read a product's size chart with the extension can
   choose to share it with Fynd. It is kept as a submission "pending
   review": never verified, never compared, never a sizing record. A
   person may later turn one into a record, through the same evidence
   and approval process as any other (api/_sizing/schema.js).

     POST /api/size-recommendation?submit=1  { payload, review }
          -> 201 { ok, submissionId, status }            stored
             200 { ok, duplicate: true[, submissionId, status] }
             400 invalid · 401 signed out · 403 CSRF · 409 in progress
             413 too large · 429 limited · 503 unavailable or unknown
     GET  /api/size-recommendation?submission=<id>
          -> 200 { submissionId, status } for its own submitter only, else 404

   ---------------------------------------------------------
   Switched off until a person switches it on
   ---------------------------------------------------------
   Intake answers 503 unless every one of these holds:
     * the store is Redis (store.durable()): memory keeps nothing
     * INTAKE_GLOBAL_DAILY_CAP is a positive whole number
     * in a deployment, INTAKE_CLIENT_IP_HEADER names the header that a
       live check through the production request path showed to carry
       the caller's own address (x-vercel-forwarded-for,
       x-forwarded-for or x-real-ip); no other header, no fallback
     * INTAKE_STORE_PROBE_FINGERPRINT equals store.fingerprint(), the
       value scripts/probe-store-atomic.js prints once it has shown the
       deployed store runs its atomic scripts. A different store or
       token is a different fingerprint, so intake stays off until the
       probe has run against it.
   Any store error while answering is a 503 too: a probe that passed
   once says nothing about whether Redis is answering now.

   ---------------------------------------------------------
   What keeps it correct
   ---------------------------------------------------------
   Not a time budget: nothing bounds how long this function runs, and a
   command given up on may still run on Redis later. `timeoutMs` only
   bounds waiting. Correctness rests on atomic operations in Redis:
     * a reservation (SET NX) holds a unique token; this request keeps
       its exact serialised string, reservationRaw, and never reads it
       back to learn what it is
     * every index pointer is written by store.setRawIfReservation: one
       script that writes only while the dedup key is exactly this
       reservation, and only where the pointer is absent or already this
       exact value
     * the submission is committed by store.compareAndSet against
       reservationRaw, with its 90-day expiry
   Once a reservation has expired or belongs to another request, every
   delayed write from this one is refused inside Redis. Nothing here
   deletes a key unconditionally: release and cleanup compare first.

   ---------------------------------------------------------
   Keys (UTC dates)
   ---------------------------------------------------------
     intake:rl:u:<day>:<HMAC user>      per-user limit          48 h
     intake:rl:a:<day>:<HMAC address>   per-address limit       48 h
     intake:rl:g:<day>                  global limit            48 h
     intake:dedup:<dedupKey>            reservation (300 s), then the
                                        committed submission    90 days
     intake:qcount:<day>                queue slot counter      92 days
     intake:queue:<day>:<n>             queue slot              91 days
     intake:id:<submissionId>           ID pointer              90 days
     intake:urlcount:<urlHash>:<day>    URL slot counter        91 days
     intake:url:<urlHash>:<day>:<n>     URL pointer             90 days
     intake:minecount:<HMAC>:<day>      submitter slot counter  91 days
     intake:mine:<HMAC>:<day>:<n>       submitter pointer       90 days
   A counter's expiry starts at its first increment; a day's last slot is
   written less than 24 hours later, so each counter outlives every slot
   it numbered (92 > 91, 91 > 90) and no slot key is ever reused while a
   slot under it lives. The reviewer (scripts/review-intake.js) walks 92
   UTC dates, today and the 91 before it.
   ========================================================= */

'use strict';

const crypto = require('crypto');
const net = require('net');

const store = require('./_store');
const Payload = require('../assets/fynd-payload.js');
const charts = require('./_sizing/chart');
const schema = require('./_sizing/schema');
const methods = require('./_sizing/methods');

const DAY = 24 * 60 * 60;
const TTL = {
  rate: 48 * 60 * 60,
  reservation: 300,
  qcount: 92 * DAY,
  queue: 91 * DAY,
  indexCount: 91 * DAY,
  pointer: 90 * DAY,
  commit: 90 * DAY
};
const REVIEW_DAYS = 92;
const LIMITS = { user: 20, address: 60 };
const MAX_BODY = 32 * 1024;
const MAX_CELL = 60;
const STORE_WAIT_MS = 2000;
const CAPTURE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const CLOCK_SKEW_MS = 5 * 60 * 1000;
const IP_HEADERS = ['x-vercel-forwarded-for', 'x-forwarded-for', 'x-real-ip'];
const WAIT = { timeoutMs: STORE_WAIT_MS };

/* A photo is kept as the product's own only on its brand's image host —
   the hosts Fynd already reads product photos from
   (api/size-recommendation.js RECORD_PHOTOS, api/_sizing/brands/uniqlo.js).
   Any other address is kept as text only, never fetched or shown. */
const IMAGE_HOSTS = {
  UNIQLO: ['image.uniqlo.com'],
  Nike: ['static.nike.com'],
  Carhartt: ['imgcdn.carhartt.com'],
  'H&M': ['image.hm.com'],
  Zara: ['static.zara.net']
};

/* Names only the server writes. A request carrying any of them, anywhere
   in its body, is refused rather than quietly cleaned. */
const SERVER_ONLY = /^(submissionid|status|provenance|submitterhmac|receivedat|verification|verified|approv.*|origin|contenthash|recordid|cleanupkeys|charthash|dedupkey|state|token|reserveduntil)$/i;

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const now = () => Date.now();

/* ---------------------------------------------------------
   Switched on?
   --------------------------------------------------------- */

const deployed = (env) => Boolean(env.VERCEL) || env.NODE_ENV === 'production';

function globalCap(env) {
  const n = Number(env.INTAKE_GLOBAL_DAILY_CAP);
  return Number.isInteger(n) && n > 0 ? n : 0;
}

function ipHeader(env) {
  const h = String(env.INTAKE_CLIENT_IP_HEADER || '').trim().toLowerCase();
  return IP_HEADERS.includes(h) ? h : null;
}

function activation(env) {
  const e = env || process.env;
  const missing = [];
  if (!store.durable()) missing.push('store');
  if (!globalCap(e)) missing.push('global-cap');
  if (deployed(e) && !ipHeader(e)) missing.push('client-ip-header');
  const print = store.fingerprint();
  if (!print || String(e.INTAKE_STORE_PROBE_FINGERPRINT || '').trim() !== print) missing.push('store-probe');
  if (!String(e.AUTH_SECRET || '').trim()) missing.push('auth-secret');
  return { on: missing.length === 0, missing };
}

/* The caller's address, from the one header a live check confirmed — in
   a deployment only that header, never a fallback. Outside one (vercel
   dev, tests), the socket's. null when it isn't a plain IP address. */
function trustedClientIp(req, env) {
  const e = env || process.env;
  let value;
  if (deployed(e)) {
    const header = ipHeader(e);
    if (!header) return null;
    value = String((req.headers && req.headers[header]) || '').split(',')[0].trim();
  } else {
    value = String((req.socket && req.socket.remoteAddress) || '').trim();
  }
  return value && net.isIP(value) ? value : null;
}

const hmac = (label, value, env) => crypto.createHmac('sha256', String((env || process.env).AUTH_SECRET || '').trim()).update(`${label}:${value}`).digest('hex');

/* ---------------------------------------------------------
   Time
   --------------------------------------------------------- */

const utcDay = (ms) => new Date(ms).toISOString().slice(0, 10);

/* whole seconds until the next UTC midnight, at least 1 */
function untilUtcMidnight(ms) {
  const d = new Date(ms);
  const next = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
  return Math.max(1, Math.ceil((next - ms) / 1000));
}

/* ---------------------------------------------------------
   The request body
   --------------------------------------------------------- */

/* { body } | { tooLarge } | { invalid } — at most MAX_BODY bytes, from a
   host that parsed it already or a stream */
function readBody(req) {
  const parse = (text) => {
    if (Buffer.byteLength(text) > MAX_BODY) return { tooLarge: true };
    try {
      const v = JSON.parse(text);
      return v && typeof v === 'object' && !Array.isArray(v) ? { body: v } : { invalid: true };
    } catch (err) { return { invalid: true }; }
  };
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
    let text;
    try { text = JSON.stringify(req.body); } catch (err) { return Promise.resolve({ invalid: true }); }
    return Promise.resolve(parse(text));
  }
  if (Buffer.isBuffer(req.body) || typeof req.body === 'string') return Promise.resolve(parse(String(req.body)));
  return new Promise((resolve) => {
    let data = '';
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    req.on('data', (chunk) => {
      data += chunk;
      if (Buffer.byteLength(data) > MAX_BODY) { finish({ tooLarge: true }); req.destroy(); }
    });
    req.on('end', () => finish(parse(data)));
    req.on('error', () => finish({ invalid: true }));
  });
}

/* any key, at any depth, that only the server may set */
function serverOnlyKeys(value, depth, found) {
  const out = found || [];
  if ((depth || 0) > 6 || !value || typeof value !== 'object') return out;
  if (Array.isArray(value)) { value.forEach((v) => serverOnlyKeys(v, (depth || 0) + 1, out)); return out; }
  Object.keys(value).forEach((k) => {
    if (SERVER_ONLY.test(k)) out.push(k);
    serverOnlyKeys(value[k], (depth || 0) + 1, out);
  });
  return out;
}

const fold = (s) => String(s).replace(/\s+/g, ' ').trim();
/* control characters and the two Unicode line separators */
const CONTROL = new RegExp('[\u0000-\u001f\u007f-\u009f' + String.fromCharCode(0x2028, 0x2029) + ']', 'g');

/* a cell that is not one plain number, said so; never repaired */
function ambiguity(text) {
  const t = fold(text);
  if (!t) return 'empty';
  if (!/\d/.test(t)) return 'not-a-number';
  if (/\d\s*(?:-|–|—|to)\s*\d/i.test(t)) return 'range';
  if ((t.match(/\d+(?:[.,]\d+)?/g) || []).length > 1 && !/\d\s+\d\/\d/.test(t)) return 'several-numbers';
  return null;
}

function chartHashOf(extracted) {
  return sha256(schema.canonical({
    measures: extracted.measures,
    unit: extracted.unit,
    columns: extracted.columns.map((c) => fold(c.label).toLowerCase()),
    rows: extracted.rows.map((r) => ({ size: fold(r.size).toLowerCase(), values: r.values.map(fold) }))
  }));
}

/* The shopper's request, checked whole. Returns { errors } or { built }:
   everything the server will store apart from what it writes itself. */
function readSubmission(body, at) {
  const errors = [];
  const fail = (field, why) => { errors.push({ field, why }); };
  const forbidden = serverOnlyKeys(body);
  if (forbidden.length) return { errors: [{ field: forbidden[0], why: 'set by Fynd only' }] };
  const extra = Object.keys(body).filter((k) => k !== 'payload' && k !== 'review');
  if (extra.length) return { errors: [{ field: extra[0], why: 'not part of a submission' }] };

  const checked = Payload.validate(body.payload);
  if (checked.error) return { errors: [{ field: 'payload', why: checked.error }] };
  const p = checked.payload;
  if (!p.chart) return { errors: [{ field: 'payload.chart', why: 'no chart' }] };

  const page = charts.checkUrl(p.page.url);
  if (page.error || !Payload.productPage(page.url)) return { errors: [{ field: 'payload.page.url', why: 'not a product page Fynd can name' }] };

  const review = body.review === undefined ? {} : body.review;
  if (!review || typeof review !== 'object' || Array.isArray(review)) return { errors: [{ field: 'review', why: 'not an object' }] };
  const reviewExtra = Object.keys(review).filter((k) => !['category', 'measures', 'unit', 'columns', 'corrections'].includes(k));
  if (reviewExtra.length) return { errors: [{ field: `review.${reviewExtra[0]}`, why: 'not part of a review' }] };

  const c = p.chart;
  /* what the page gave: never changed by anything the shopper says */
  const extracted = {
    measures: c.measures,
    unit: c.unit,
    unitFrom: c.unitFrom || null,
    title: c.title || null,
    caption: c.caption || null,
    columns: c.columns.map((label, i) => ({ label, pageMethod: c.methods ? c.methods[i] : null })),
    rows: c.rows.map((r) => ({ size: r.size, values: r.values.slice() })),
    ambiguous: []
  };
  extracted.rows.forEach((r, row) => r.values.forEach((v, col) => {
    const why = ambiguity(v);
    if (why) extracted.ambiguous.push({ row, col, why });
  }));

  /* what the shopper says, kept apart */
  const category = review.category === undefined || review.category === null ? null : review.category;
  if (category !== null && !schema.CATEGORIES.includes(category)) fail('review.category', 'not a category Fynd knows');
  const measures = review.measures === undefined || review.measures === null ? null : review.measures;
  if (measures !== null && measures !== 'body' && measures !== 'finished-garment') fail('review.measures', 'body or finished-garment');
  if (measures === 'finished-garment' && extracted.measures === 'body') fail('review.measures', 'the page says this chart measures the body; it can’t be shared as the garment’s');
  const unit = review.unit === undefined || review.unit === null ? null : review.unit;
  if (unit !== null && unit !== 'in' && unit !== 'cm') fail('review.unit', 'in or cm');
  const bodyChart = extracted.measures === 'body' || measures === 'body';

  let columns = [];
  if (review.columns !== undefined && review.columns !== null) {
    if (!Array.isArray(review.columns) || review.columns.length !== extracted.columns.length) fail('review.columns', 'one entry per chart column');
    else {
      columns = review.columns.map((col, i) => {
        const o = col && typeof col === 'object' && !Array.isArray(col) ? col : null;
        if (!o || Object.keys(o).some((k) => k !== 'dimension' && k !== 'method')) { fail(`review.columns.${i}`, 'dimension and method only'); return null; }
        const dimension = o.dimension === undefined || o.dimension === null ? null : o.dimension;
        const method = o.method === undefined || o.method === null ? null : o.method;
        if (bodyChart && (dimension !== null || method !== null)) { fail(`review.columns.${i}`, 'a body chart’s columns aren’t garment measurements'); return null; }
        if (dimension !== null && !methods.DIMENSIONS.includes(dimension)) { fail(`review.columns.${i}.dimension`, 'not a garment measurement Fynd knows'); return null; }
        if (method !== null && (dimension === null || !methods.methodsOf(dimension).includes(method))) { fail(`review.columns.${i}.method`, 'not a way that measurement is taken'); return null; }
        return { dimension, method };
      });
    }
  } else {
    columns = extracted.columns.map(() => ({ dimension: null, method: null }));
  }

  const corrections = [];
  if (review.corrections !== undefined && review.corrections !== null) {
    if (!Array.isArray(review.corrections) || review.corrections.length > extracted.rows.length * extracted.columns.length) fail('review.corrections', 'a list, at most one per cell');
    else {
      const seen = new Set();
      review.corrections.forEach((x, i) => {
        const ok = x && typeof x === 'object' && !Array.isArray(x)
          && Object.keys(x).every((k) => ['row', 'col', 'value'].includes(k))
          && Number.isInteger(x.row) && x.row >= 0 && x.row < extracted.rows.length
          && Number.isInteger(x.col) && x.col >= 0 && x.col < extracted.columns.length
          && typeof x.value === 'string' && x.value.length <= MAX_CELL;
        if (!ok) { fail(`review.corrections.${i}`, 'row, column and a short value'); return; }
        const at2 = `${x.row}:${x.col}`;
        if (seen.has(at2)) { fail(`review.corrections.${i}`, 'one correction per cell'); return; }
        seen.add(at2);
        corrections.push({ row: x.row, col: x.col, value: fold(x.value.replace(CONTROL, ' ')) });
      });
    }
  }
  if (bodyChart && corrections.length && measures === 'finished-garment') fail('review.corrections', 'a body chart can’t become the garment’s');

  /* the moment the page was read, as the shopper's extension says */
  let capturedAt = null;
  if (p.readAt) {
    const t = Date.parse(p.readAt);
    if (!Number.isFinite(t) || t > at + CLOCK_SKEW_MS || at - t > CAPTURE_MAX_AGE_MS) fail('payload.readAt', 'read within the last day');
    else capturedAt = new Date(t).toISOString();
  }
  if (errors.length) return { errors };

  const officialBrand = page.brand || null;
  const code = p.product.code || null;
  const codeConfirmed = Boolean(code && officialBrand && schema.codeIn(new URL(page.url).pathname, officialBrand, code));
  const image = p.product.imageUrl || null;
  const imageHost = image ? new URL(image).hostname : null;
  const trusted = Boolean(image && officialBrand && (IMAGE_HOSTS[officialBrand] || []).includes(imageHost));

  const chartHash = chartHashOf(extracted);
  return {
    built: {
      capturedAt,
      canonicalUrl: page.url,
      host: page.host,
      officialBrand,
      market: page.market || null,
      productId: codeConfirmed ? code : null,
      claimed: code && !codeConfirmed ? { code } : {},
      brand: p.product.brand || null,
      productName: p.product.name || null,
      imageUrl: trusted ? image : null,
      untrustedImageUrl: image && !trusted ? image : null,
      sourcePage: { title: p.page.title || null, where: c.where, guide: p.guide || null, retailer: p.retailer || null },
      extracted,
      shopperConfirmed: { category, measures, unit, columns, corrections },
      chartHash,
      dedupKey: sha256(`${page.url}\n${chartHash}`)
    }
  };
}

/* ---------------------------------------------------------
   Reading what a dedup key holds
   --------------------------------------------------------- */

function stateOf(raw) {
  if (raw === null || raw === undefined) return { kind: 'absent' };
  let v;
  try { v = JSON.parse(raw); } catch (err) { return { kind: 'unknown' }; }
  if (v && v.state === 'stored' && v.submission && typeof v.submission.submissionId === 'string') return { kind: 'stored', submission: v.submission };
  if (v && v.state === 'reserved' && typeof v.submissionId === 'string') return { kind: 'reserved', submissionId: v.submissionId, submitterHmac: v.submitterHmac, reservedUntil: Number(v.reservedUntil) || 0 };
  return { kind: 'unknown' };
}

/* the answer for a dedup key someone else holds, or holds already */
function answerFor(state, submitterHmac, at) {
  if (state.kind === 'stored') {
    return state.submission.submitterHmac === submitterHmac
      ? { status: 200, body: { ok: true, duplicate: true, submissionId: state.submission.submissionId, status: state.submission.status } }
      : { status: 200, body: { ok: true, duplicate: true } };
  }
  if (state.kind === 'reserved') {
    return { status: 409, retryAfter: Math.max(1, Math.ceil((state.reservedUntil - at) / 1000)), body: { ok: false, reason: 'in-progress', error: 'This chart is being shared right now. Try again in a moment.' } };
  }
  return null;
}

/* ---------------------------------------------------------
   Cleaning a submission's pointers, owner by owner
   ---------------------------------------------------------
   Order: URL, submitter, ID, queue slot last — so while anything is left
   the queue slot still leads the reviewer to it. Each key: absent is
   done; exactly the expected string is deleted by compareAndDelete; any
   other value stops here and is reported, never deleted. A store error
   stops here too (it throws). Only ever called once the reservation is
   no longer this submission's: from then on no delayed write of its can
   land (setRawIfReservation refuses), so nothing reappears behind it. */
async function cleanupPointers(entries) {
  for (const entry of entries) {
    const current = await store.getRaw(entry.key, WAIT);
    if (current === null) continue;
    if (current !== entry.raw) return { done: false, stoppedAt: entry.key, reason: 'not-this-submissions' };
    if (await store.compareAndDelete(entry.key, entry.raw, WAIT)) continue;
    if ((await store.getRaw(entry.key, WAIT)) === null) continue;
    return { done: false, stoppedAt: entry.key, reason: 'changed' };
  }
  return { done: true };
}

/* the cleanup order for a submission whose pointer strings are known */
function cleanupOrder(plan, idRaw) {
  const find = (role) => plan.cleanupKeys.find((e) => e.role === role);
  return [find('url'), find('mine'), { role: 'id', key: plan.idKey, raw: idRaw }, find('queue')].filter((e) => e && typeof e.raw === 'string');
}

/* ---------------------------------------------------------
   POST ?submit=1
   --------------------------------------------------------- */

const ids = {
  submission() {
    const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';
    const bytes = crypto.randomBytes(17);
    let bits = 0;
    let value = 0;
    let out = '';
    for (const b of bytes) {
      value = (value << 8) | b;
      bits += 8;
      while (bits >= 5 && out.length < 26) { out += alphabet[(value >>> (bits - 5)) & 31]; bits -= 5; }
    }
    return `sub_${out}`;
  },
  token: () => crypto.randomBytes(16).toString('hex')
};

function send(res, result) {
  if (result.retryAfter) res.setHeader('Retry-After', String(result.retryAfter));
  return res.status(result.status).json(result.body);
}

const unavailable = (reason, extra) => ({ status: 503, body: Object.assign({ ok: false, reason, error: 'Fynd couldn’t take this chart right now. Nothing was saved. Try again later.' }, extra || {}) });
const unknownOutcome = (submissionId) => ({ status: 503, body: { ok: false, reason: 'outcome-unknown', submissionId, error: 'Fynd couldn’t confirm whether this chart was saved. Check its status, or share it again: a chart already saved isn’t saved twice.' } });

async function submit(req, res, deps) {
  const d = deps || {};
  const env = d.env || process.env;
  const gate = activation(env);
  if (!gate.on) return send(res, unavailable('intake-unavailable'));

  const identity = await d.identify(req, res);
  if (!identity || !identity.user) return send(res, { status: 401, body: { ok: false, reason: 'sign-in', error: 'Sign in to share a chart with Fynd.' } });
  if (!d.csrfOk(req, identity.sessionToken)) return send(res, { status: 403, body: { ok: false, reason: 'csrf', error: 'Missing or invalid CSRF token.' } });

  const read = await readBody(req);
  if (read.tooLarge) return send(res, { status: 413, body: { ok: false, reason: 'too-large', error: 'That chart is too large to share.' } });
  if (read.invalid) return send(res, { status: 400, body: { ok: false, reason: 'invalid-submission', errors: [{ field: 'body', why: 'not a JSON object' }] } });

  const ip = trustedClientIp(req, env);
  if (!ip) return send(res, unavailable('client-address-unavailable'));

  const at = now();
  const checked = readSubmission(read.body, at);
  if (checked.errors) return send(res, { status: 400, body: { ok: false, reason: 'invalid-submission', errors: checked.errors } });
  const built = checked.built;
  return send(res, await admit(built, {
    submitterHmac: hmac('intake-user', identity.user.id, env),
    addressHmac: hmac('intake-ip', ip, env),
    cap: globalCap(env),
    at
  }));
}

/* Everything after validation: limits, reservation, pointers, commit.
   Returns { status, body, retryAfter? }. */
async function admit(built, who) {
  const day = utcDay(who.at);
  const dedup = `intake:dedup:${built.dedupKey}`;
  const limited = () => ({ status: 429, retryAfter: untilUtcMidnight(now()), body: { ok: false, reason: 'rate-limited', error: 'That’s as many charts as Fynd can take today. Try again tomorrow.' } });

  /* 2 · per user, then per address: duplicates count here too */
  try {
    if (await store.add(`intake:rl:u:${day}:${who.submitterHmac}`, 1, { ttlSeconds: TTL.rate }) > LIMITS.user) return limited();
    if (await store.add(`intake:rl:a:${day}:${who.addressHmac}`, 1, { ttlSeconds: TTL.rate }) > LIMITS.address) return limited();
  } catch (err) { return unavailable('store-unavailable'); }

  /* 3 · already shared, or being shared */
  let current;
  try { current = await store.getRaw(dedup, WAIT); } catch (err) { return unavailable('store-unavailable'); }
  const early = answerFor(stateOf(current), who.submitterHmac, now());
  if (early) return early;
  if (current !== null) return unavailable('store-unavailable');

  /* 4 · reserve: this request's own exact string, kept */
  const submissionId = ids.submission();
  const reservationRaw = JSON.stringify({ state: 'reserved', token: ids.token(), submissionId, submitterHmac: who.submitterHmac, reservedUntil: now() + TTL.reservation * 1000 });
  try {
    let owned = await store.setIfAbsentRaw(dedup, reservationRaw, { ttlSeconds: TTL.reservation, timeoutMs: STORE_WAIT_MS });
    if (!owned) {
      const again = await store.getRaw(dedup, WAIT);
      const answer = answerFor(stateOf(again), who.submitterHmac, now());
      if (answer) return answer;
      if (again !== null) return unavailable('store-unavailable');
      owned = await store.setIfAbsentRaw(dedup, reservationRaw, { ttlSeconds: TTL.reservation, timeoutMs: STORE_WAIT_MS });
      if (!owned) {
        const third = await store.getRaw(dedup, WAIT);
        return answerFor(stateOf(third), who.submitterHmac, now()) || unavailable('store-unavailable');
      }
    }
  } catch (err) {
    /* a reservation whose write may or may not have landed: release only
       if it is ours; it expires in 300 s either way */
    await store.compareAndDelete(dedup, reservationRaw, WAIT).catch(() => {});
    return unavailable('store-unavailable');
  }

  /* releases this request's reservation, and only it */
  const release = async () => store.compareAndDelete(dedup, reservationRaw, WAIT).catch(() => false);

  /* 5 · global: new submissions only, counted once the reservation is held */
  try {
    if (await store.add(`intake:rl:g:${day}`, 1, { ttlSeconds: TTL.rate }) > who.cap) { await release(); return limited(); }
  } catch (err) { await release(); return unavailable('store-unavailable'); }

  /* 6 · every slot, then every key and exact string, before any pointer */
  let plan;
  try {
    const urlHash = sha256(built.canonicalUrl);
    const q = await store.add(`intake:qcount:${day}`, 1, { ttlSeconds: TTL.qcount });
    const u = await store.add(`intake:urlcount:${urlHash}:${day}`, 1, { ttlSeconds: TTL.indexCount });
    const m = await store.add(`intake:minecount:${who.submitterHmac}:${day}`, 1, { ttlSeconds: TTL.indexCount });
    plan = planPointers({ submissionId, dedupKey: built.dedupKey, day, urlHash, submitterHmac: who.submitterHmac, q, u, m, createdAt: new Date(now()).toISOString() });
  } catch (err) { await release(); return unavailable('store-unavailable'); }

  /* 7 · queue, ID, URL, submitter — each only while the reservation is ours */
  const written = [];
  for (const pointer of plan.writes) {
    let result;
    try {
      result = await store.setRawIfReservation(dedup, reservationRaw, pointer.key, pointer.raw, { ttlSeconds: pointer.ttl, timeoutMs: STORE_WAIT_MS });
    } catch (err) {
      return pointerTimeout(dedup, reservationRaw, plan, submissionId);
    }
    if (result === 'written' || result === 'unchanged') { written.push(pointer); continue; }
    if (result === 'reservation-lost') {
      /* not ours any more: delayed writes of ours are refused from here on;
         what was written waits for the reviewer */
      return unavailable('reservation-lost');
    }
    /* collision: another submission's pointer is there. Stop, don't commit,
       release, and clean only what this request wrote — never that key. */
    return collision(dedup, reservationRaw, plan, written, submissionId, pointer.key);
  }

  /* 8 · commit, against this request's own reservation */
  const submission = {
    schema: 'fynd-intake-submission',
    version: 1,
    submissionId,
    status: 'pending_review',
    provenance: 'extension-submission',
    submitterHmac: who.submitterHmac,
    receivedAt: new Date(who.at).toISOString(),
    capturedAt: built.capturedAt,
    canonicalUrl: built.canonicalUrl,
    host: built.host,
    officialBrand: built.officialBrand,
    market: built.market,
    productId: built.productId,
    claimed: built.claimed,
    brand: built.brand,
    productName: built.productName,
    imageUrl: built.imageUrl,
    untrustedImageUrl: built.untrustedImageUrl,
    sourcePage: built.sourcePage,
    extracted: built.extracted,
    shopperConfirmed: built.shopperConfirmed,
    chartHash: built.chartHash,
    dedupKey: built.dedupKey,
    cleanupKeys: plan.cleanupKeys
  };
  const committedRaw = JSON.stringify({ state: 'stored', submission });
  let committed;
  try {
    committed = await store.compareAndSet(dedup, reservationRaw, committedRaw, { ttlSeconds: TTL.commit, timeoutMs: STORE_WAIT_MS });
  } catch (err) {
    return commitTimeout(dedup, reservationRaw, committedRaw, plan, submissionId);
  }
  if (committed) return { status: 201, body: { ok: true, submissionId, status: 'pending_review' } };
  return unavailable('reservation-lost');
}

/* the four pointers, their exact strings, and cleanupKeys */
function planPointers(o) {
  const queueKey = `intake:queue:${o.day}:${o.q}`;
  const urlKey = `intake:url:${o.urlHash}:${o.day}:${o.u}`;
  const mineKey = `intake:mine:${o.submitterHmac}:${o.day}:${o.m}`;
  const idKey = `intake:id:${o.submissionId}`;
  const cleanupKeys = [
    { role: 'queue', key: queueKey, raw: JSON.stringify({ submissionId: o.submissionId, dedupKey: o.dedupKey }) },
    { role: 'url', key: urlKey, raw: JSON.stringify({ submissionId: o.submissionId }) },
    { role: 'mine', key: mineKey, raw: JSON.stringify({ submissionId: o.submissionId }) }
  ];
  const idRaw = JSON.stringify({ submissionId: o.submissionId, dedupKey: o.dedupKey, cleanupKeys, createdAt: o.createdAt });
  const by = (role) => cleanupKeys.find((e) => e.role === role);
  return {
    idKey,
    idRaw,
    cleanupKeys,
    writes: [
      { role: 'queue', key: queueKey, raw: by('queue').raw, ttl: TTL.queue },
      { role: 'id', key: idKey, raw: idRaw, ttl: TTL.pointer },
      { role: 'url', key: urlKey, raw: by('url').raw, ttl: TTL.pointer },
      { role: 'mine', key: mineKey, raw: by('mine').raw, ttl: TTL.pointer }
    ]
  };
}

/* A pointer write whose outcome isn't known. Fence first: only once this
   request's own reservation is deleted can no delayed write of its land,
   and only then is cleanup safe. */
async function pointerTimeout(dedup, reservationRaw, plan, submissionId) {
  try {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (await store.compareAndDelete(dedup, reservationRaw, WAIT)) {
        await cleanupPointers(cleanupOrder(plan, plan.idRaw)).catch(() => null);
        return unavailable('not-stored');
      }
      const current = await store.getRaw(dedup, WAIT);
      /* not ours: nothing overwritten, nothing cleaned while ownership is
         uncertain — the reviewer finds what is left */
      if (current !== reservationRaw) return unavailable('not-stored');
    }
    return unknownOutcome(submissionId);
  } catch (err) {
    return unknownOutcome(submissionId);
  }
}

/* Another submission's pointer is where this one's should go. */
async function collision(dedup, reservationRaw, plan, written, submissionId, collidedKey) {
  console.error('Shared chart intake: index collision', collidedKey.replace(/:[a-f0-9]{64}:/, ':…:'));
  try {
    if (await store.compareAndDelete(dedup, reservationRaw, WAIT)) {
      const mine = new Set(written.map((w) => w.key));
      await cleanupPointers(cleanupOrder(plan, plan.idRaw).filter((e) => mine.has(e.key) && e.key !== collidedKey)).catch(() => null);
      return unavailable('index-collision');
    }
    await store.getRaw(dedup, WAIT);
    return unavailable('index-collision');
  } catch (err) {
    return unknownOutcome(submissionId);
  }
}

/* The commit's outcome isn't known: read, and decide only from what is there. */
async function commitTimeout(dedup, reservationRaw, committedRaw, plan, submissionId) {
  try {
    const current = await store.getRaw(dedup, WAIT);
    if (current === committedRaw) return { status: 201, body: { ok: true, submissionId, status: 'pending_review' } };
    if (current !== reservationRaw) return unavailable('not-stored');
    if (await store.compareAndDelete(dedup, reservationRaw, WAIT)) {
      await cleanupPointers(cleanupOrder(plan, plan.idRaw)).catch(() => null);
      return unavailable('not-stored');
    }
    const again = await store.getRaw(dedup, WAIT);
    if (again === committedRaw) return { status: 201, body: { ok: true, submissionId, status: 'pending_review' } };
    return unavailable('not-stored');
  } catch (err) {
    return unknownOutcome(submissionId);
  }
}

/* ---------------------------------------------------------
   GET ?submission=<id> — the submitter's own, else 404
   --------------------------------------------------------- */

const ID = /^sub_[a-z2-7]{26}$/;

async function status(req, res, deps) {
  const d = deps || {};
  const env = d.env || process.env;
  if (!activation(env).on) return send(res, unavailable('intake-unavailable'));
  const identity = await d.identify(req, res);
  if (!identity || !identity.user) return send(res, { status: 401, body: { ok: false, reason: 'sign-in' } });
  const query = req.query || Object.fromEntries(new URL(req.url || '/', 'http://fynd.local').searchParams);
  const id = typeof query.submission === 'string' ? query.submission : '';
  const notFound = { status: 404, body: { ok: false, reason: 'not-found' } };
  if (!ID.test(id)) return send(res, notFound);
  const mine = hmac('intake-user', identity.user.id, env);
  try {
    const pointer = await store.getRaw(`intake:id:${id}`, WAIT);
    if (pointer === null) return send(res, notFound);
    let p;
    try { p = JSON.parse(pointer); } catch (err) { return send(res, notFound); }
    if (!p || p.submissionId !== id || typeof p.dedupKey !== 'string') return send(res, notFound);
    const state = stateOf(await store.getRaw(`intake:dedup:${p.dedupKey}`, WAIT));
    if (state.kind === 'stored' && state.submission.submissionId === id && state.submission.submitterHmac === mine) {
      return send(res, { status: 200, body: { ok: true, submissionId: id, status: state.submission.status, receivedAt: state.submission.receivedAt } });
    }
    if (state.kind === 'reserved' && state.submissionId === id && state.submitterHmac === mine) {
      return send(res, { status: 200, body: { ok: true, submissionId: id, status: 'in-progress' } });
    }
    return send(res, notFound);
  } catch (err) {
    return send(res, unavailable('store-unavailable'));
  }
}

/* ---------------------------------------------------------
   For the reviewer (scripts/review-intake.js)
   --------------------------------------------------------- */

/* today and the REVIEW_DAYS - 1 UTC dates before it */
function reviewDays(ms) {
  const out = [];
  const d = new Date(ms);
  for (let i = 0; i < REVIEW_DAYS; i += 1) out.push(utcDay(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - i)));
  return out;
}

/* One queue slot, as the reviewer sees it:
     { kind: 'incomplete' }               no ID pointer: nothing else was written
     { kind: 'committed', submission }    stored under its dedup key, same submissionId
     { kind: 'in-progress' }              its own reservation, still live
     { kind: 'stale', idRaw, pointer }    neither: its pointers are left over
     { kind: 'unreadable' }               a slot or pointer that isn't Fynd's shape */
async function inspectSlot(slotKey) {
  const slotRaw = await store.getRaw(slotKey);
  if (slotRaw === null) return { kind: 'gone' };
  let slot;
  try { slot = JSON.parse(slotRaw); } catch (err) { return { kind: 'unreadable', slotKey }; }
  if (!slot || typeof slot.submissionId !== 'string' || typeof slot.dedupKey !== 'string') return { kind: 'unreadable', slotKey };
  const idKey = `intake:id:${slot.submissionId}`;
  const idRaw = await store.getRaw(idKey);
  if (idRaw === null) return { kind: 'incomplete', slotKey, submissionId: slot.submissionId };
  let pointer;
  try { pointer = JSON.parse(idRaw); } catch (err) { return { kind: 'unreadable', slotKey }; }
  if (!pointer || pointer.submissionId !== slot.submissionId || pointer.dedupKey !== slot.dedupKey || !Array.isArray(pointer.cleanupKeys)) return { kind: 'unreadable', slotKey };
  const dedupRaw = await store.getRaw(`intake:dedup:${slot.dedupKey}`);
  const state = stateOf(dedupRaw);
  const base = { slotKey, submissionId: slot.submissionId, dedupKey: slot.dedupKey, idKey, idRaw, pointer };
  if (state.kind === 'stored' && state.submission.submissionId === slot.submissionId) return Object.assign(base, { kind: 'committed', submission: state.submission, dedupRaw });
  if (state.kind === 'reserved' && state.submissionId === slot.submissionId) return Object.assign(base, { kind: 'in-progress' });
  return Object.assign(base, { kind: 'stale' });
}

/* the pointers of an inspected entry, in cleanup order, each with the
   exact string to compare — the ID pointer as just read and checked */
function entryCleanup(entry) {
  return cleanupOrder({ idKey: entry.idKey, cleanupKeys: entry.pointer.cleanupKeys }, entry.idRaw);
}

/* stale: its pointers only, never a dedup key */
async function cleanStale(entry) {
  if (entry.kind !== 'stale') return { done: false, reason: 'not-stale' };
  return cleanupPointers(entryCleanup(entry));
}

/* reject or promote: the committed value deleted only if it is exactly
   what was read, then its pointers */
async function closeCommitted(entry) {
  if (entry.kind !== 'committed' || entry.submission.status !== 'pending_review') return { done: false, reason: 'not-committed' };
  if (!(await store.compareAndDelete(`intake:dedup:${entry.dedupKey}`, entry.dedupRaw))) return { done: false, reason: 'changed' };
  return cleanupPointers(entryCleanup(entry));
}

module.exports = {
  submit,
  status,
  admit,
  activation,
  trustedClientIp,
  readSubmission,
  readBody,
  stateOf,
  planPointers,
  cleanupPointers,
  untilUtcMidnight,
  utcDay,
  reviewDays,
  inspectSlot,
  cleanStale,
  closeCommitted,
  chartHashOf,
  ids,
  TTL,
  LIMITS,
  MAX_BODY,
  REVIEW_DAYS,
  IMAGE_HOSTS,
  IP_HEADERS
};
