#!/usr/bin/env node
/* =========================================================
   Fynd — the shared-chart intake (api/_intake.js) and the store calls
   it rests on (api/_store.js), offline.

   Redis is a stand-in behind a stubbed fetch: it runs GET, SET (EX, NX),
   DEL, INCRBY, EXPIRE, TTL and the store's three Lua scripts, on a fake
   clock, and can be told to fail a command, run it and lose the answer,
   or hold it back and run it later (a delayed EVAL). The store's own
   calls are also run against its memory driver. No network, no key.
   ========================================================= */

'use strict';

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const START = Date.UTC(2026, 11, 3, 12, 0, 0);
let clock = START;
Date.now = () => clock;

const REDIS_ENV = { KV_REST_API_URL: 'https://kv.fynd.test', KV_REST_API_TOKEN: 'stand-in-token' };
Object.assign(process.env, REDIS_ENV, { AUTH_SECRET: 'intake-test-secret', INTAKE_GLOBAL_DAILY_CAP: '1000' });
delete process.env.VERCEL;
delete process.env.NODE_ENV;
delete process.env.INTAKE_CLIENT_IP_HEADER;

const store = require('../api/_store');
const intake = require('../api/_intake');
const charts = require('../api/_sizing/chart');
const methods = require('../api/_sizing/methods');
process.env.INTAKE_STORE_PROBE_FINGERPRINT = store.fingerprint();

/* ---------------- the Redis stand-in ---------------- */

const redis = { data: new Map(), log: [], hook: null, pending: [], down: false };
const SCRIPT_NAMES = Object.fromEntries(Object.entries(store.SCRIPTS).map(([k, v]) => [v, k]));

function alive(key) {
  const row = redis.data.get(key);
  if (!row) return null;
  if (row.exp && row.exp <= clock) { redis.data.delete(key); return null; }
  return row;
}

function runScript(name, keys, args) {
  if (name === 'compareAndSet') {
    const r = alive(keys[0]);
    if (!r || r.value !== args[0]) return 0;
    redis.data.set(keys[0], { value: args[1], exp: clock + Number(args[2]) * 1000 });
    return 1;
  }
  if (name === 'compareAndDelete') {
    const r = alive(keys[0]);
    if (!r || r.value !== args[0]) return 0;
    redis.data.delete(keys[0]);
    return 1;
  }
  if (name === 'setRawIfReservation') {
    const r = alive(keys[0]);
    if (!r || r.value !== args[0]) return 0;
    const cur = alive(keys[1]);
    if (!cur) { redis.data.set(keys[1], { value: args[1], exp: clock + Number(args[2]) * 1000 }); return 1; }
    return cur.value === args[1] ? 2 : -1;
  }
  throw new Error(`unknown script ${name}`);
}

function exec(cmd) {
  const [op, ...a] = cmd;
  switch (op) {
    case 'GET': { const r = alive(a[0]); return r ? r.value : null; }
    case 'SET': {
      const [key, value, ...rest] = a;
      let ex = 0;
      let nx = false;
      for (let i = 0; i < rest.length; i += 1) {
        if (rest[i] === 'EX') { ex = Number(rest[i + 1]); i += 1; } else if (rest[i] === 'NX') nx = true;
      }
      if (nx && alive(key)) return null;
      redis.data.set(key, { value, exp: ex ? clock + ex * 1000 : 0 });
      return 'OK';
    }
    case 'DEL': { const had = Boolean(alive(a[0])); redis.data.delete(a[0]); return had ? 1 : 0; }
    case 'INCRBY': {
      const r = alive(a[0]);
      const v = (r ? Number(r.value) : 0) + Number(a[1]);
      redis.data.set(a[0], { value: String(v), exp: r ? r.exp : 0 });
      return v;
    }
    case 'EXPIRE': { const r = alive(a[0]); if (!r) return 0; r.exp = clock + Number(a[1]) * 1000; return 1; }
    case 'TTL': { const r = alive(a[0]); if (!r) return -2; if (!r.exp) return -1; return Math.ceil((r.exp - clock) / 1000); }
    case 'EVAL': {
      const [script, n, ...rest] = a;
      const name = SCRIPT_NAMES[script];
      return runScript(name, rest.slice(0, Number(n)), rest.slice(Number(n)));
    }
    default: throw new Error(`stand-in has no ${op}`);
  }
}

const scriptOf = (cmd) => (cmd[0] === 'EVAL' ? SCRIPT_NAMES[cmd[1]] : null);
const keysOf = (cmd) => (cmd[0] === 'EVAL' ? cmd.slice(3, 3 + Number(cmd[2])) : [cmd[1]]);

global.fetch = async (url, init) => {
  assert.strictEqual(url, REDIS_ENV.KV_REST_API_URL, 'only the Redis stand-in is called');
  const cmd = JSON.parse(init.body);
  redis.log.push(cmd);
  if (redis.down) throw new Error('stand-in: Redis is down');
  const hook = redis.hook ? redis.hook(cmd) : null;
  if (hook) {
    if (hook.before) hook.before(cmd);
    if (hook.mode === 'fail') throw new Error('stand-in: injected failure');
    if (hook.mode === 'lost') { exec(cmd); throw new Error('stand-in: ran, answer lost'); }
    if (hook.mode === 'delay') { redis.pending.push(() => exec(cmd)); throw new Error('stand-in: held back'); }
  }
  const result = exec(cmd);
  return { ok: true, status: 200, json: async () => ({ result }) };
};

/* a hook that fires once, on the first command matching `test` */
function once(test, action) {
  let fired = false;
  redis.hook = (cmd) => {
    if (fired || !test(cmd)) return null;
    fired = true;
    return action;
  };
}

function resetAll() {
  redis.data.clear();
  redis.log = [];
  redis.hook = null;
  redis.pending = [];
  redis.down = false;
  clock = START;
  store.reset();
  intake.ids.submission = ORIGINAL_ID;
}
const ORIGINAL_ID = intake.ids.submission;

/* ---------------- requests ---------------- */

const URL_OK = 'https://www.zara.com/us/en/basic-hoodie-p00761350.html';
const iso = (ms) => new Date(ms).toISOString();

function payload(over) {
  const p = {
    v: 1,
    kind: 'fynd-extension-chart',
    readAt: iso(clock),
    page: { url: URL_OK, title: 'Basic hoodie' },
    product: { name: 'Basic hoodie', brand: 'Zara', code: '00761350', imageUrl: 'https://static.zara.net/photos/hoodie.jpg' },
    retailer: 'Zara',
    fit: null,
    sizes: ['S', 'M'],
    guide: null,
    chart: {
      where: 'size-guide-dialog',
      measures: 'finished-garment',
      unit: 'cm',
      title: 'Measurements',
      columns: ['Chest', 'Length'],
      methods: ['Measured flat, armpit to armpit', null],
      rows: [{ size: 'S', values: ['54', '70'] }, { size: 'M', values: ['56–58', '72'] }]
    }
  };
  return Object.assign(p, over || {});
}

function review(over) {
  return Object.assign({
    category: 'hoodies',
    measures: 'finished-garment',
    unit: 'cm',
    columns: [{ dimension: 'chestWidth', method: 'flat-width-armpit-to-armpit' }, { dimension: 'bodyLength', method: 'high-point-shoulder-to-hem' }],
    corrections: [{ row: 0, col: 0, value: '55' }]
  }, over || {});
}

function response() {
  return {
    statusCode: null,
    headers: {},
    body: null,
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; }
  };
}

const deps = (user, over) => Object.assign({
  identify: async () => (user === null ? { user: null } : { user: { id: user || 'user-1' }, sessionToken: 'session' }),
  csrfOk: (req) => req.headers['x-fynd-csrf'] === 'ok'
}, over || {});

async function submit(body, opts) {
  const o = opts || {};
  const req = { method: 'POST', headers: Object.assign({ 'x-fynd-csrf': 'ok' }, o.headers || {}), body, socket: { remoteAddress: o.ip || '203.0.113.5' } };
  const res = response();
  await intake.submit(req, res, deps(o.user, { env: o.env }));
  return res;
}

const good = (over) => ({ payload: payload(over && over.payload), review: review(over && over.review) });

/* the keys a submission by `user` for URL_OK writes today */
const hmacOf = (label, v) => crypto.createHmac('sha256', process.env.AUTH_SECRET).update(`${label}:${v}`).digest('hex');
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const canonicalUrl = charts.checkUrl(URL_OK).url;
const urlHash = sha(canonicalUrl);
const day = () => intake.utcDay(clock);
const ttl = (key) => { const r = alive(key); return !r ? -2 : !r.exp ? -1 : Math.round((r.exp - clock) / 1000); };
const raw = (key) => { const r = alive(key); return r ? r.value : null; };
const dedupKeys = () => [...redis.data.keys()].filter((k) => k.startsWith('intake:dedup:') && alive(k));
const pointerKeys = () => [...redis.data.keys()].filter((k) => /^intake:(queue|id|url|mine):/.test(k) && alive(k));
const DAYS = 24 * 60 * 60;

/* ---------------- the runner ---------------- */

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

/* =========================================================
   The store calls, on both drivers
   ========================================================= */

function onDriver(driverName, fn) {
  return async () => {
    if (driverName === 'memory') { delete process.env.KV_REST_API_URL; delete process.env.KV_REST_API_TOKEN; }
    try {
      assert.strictEqual(store.driver(), driverName);
      await fn();
    } finally {
      Object.assign(process.env, REDIS_ENV);
    }
  };
}

['redis', 'memory'].forEach((driver) => {
  test(`${driver}: setRaw, setIfAbsentRaw and getRaw keep the exact string`, onDriver(driver, async () => {
    const text = '{"b":1,"a":"Größe – ½ 😀 \\u2028"}';
    assert.strictEqual(await store.setRaw('k:raw', text, { ttlSeconds: 60 }), true);
    assert.strictEqual(await store.getRaw('k:raw'), text, 'not serialised again, not parsed');
    assert.strictEqual(await store.setIfAbsentRaw('k:raw', 'other', { ttlSeconds: 60 }), false);
    assert.strictEqual(await store.setIfAbsentRaw('k:new', text, { ttlSeconds: 60 }), true);
    assert.strictEqual(await store.getRaw('k:new'), text);
    assert.strictEqual(await store.getRaw('k:none'), null);
    await assert.rejects(store.setRaw('k', { not: 'a string' }), TypeError);
  }));

  test(`${driver}: compareAndSet replaces only an exact match, always with an expiry`, onDriver(driver, async () => {
    await store.setRaw('k:cas', '{"a":1,"b":2}', { ttlSeconds: 60 });
    assert.strictEqual(await store.compareAndSet('k:cas', '{"b":2,"a":1}', 'x', { ttlSeconds: 90 }), false, 'key order differs');
    assert.strictEqual(await store.compareAndSet('k:cas', '{"a":1,"b":3}', 'x', { ttlSeconds: 90 }), false, 'one byte differs');
    assert.strictEqual(await store.getRaw('k:cas'), '{"a":1,"b":2}');
    assert.strictEqual(await store.compareAndSet('k:cas', '{"a":1,"b":2}', 'new', { ttlSeconds: 90 * DAYS }), true);
    assert.strictEqual(await store.getRaw('k:cas'), 'new');
    assert.strictEqual(await store.expiresIn('k:cas'), 90 * DAYS);
    assert.strictEqual(await store.compareAndSet('k:absent', 'a', 'b', { ttlSeconds: 9 }), false);
    await assert.rejects(store.compareAndSet('k:cas', 'new', 'y'), TypeError, 'nothing committed without an expiry');
  }));

  test(`${driver}: compareAndDelete deletes only what it owns`, onDriver(driver, async () => {
    await store.setRaw('k:own', 'mine', { ttlSeconds: 60 });
    assert.strictEqual(await store.compareAndDelete('k:own', 'theirs'), false);
    assert.strictEqual(await store.getRaw('k:own'), 'mine');
    assert.strictEqual(await store.compareAndDelete('k:own', 'mine'), true);
    assert.strictEqual(await store.getRaw('k:own'), null);
    assert.strictEqual(await store.compareAndDelete('k:own', 'mine'), false);
  }));

  test(`${driver}: setRawIfReservation — written, unchanged (expiry kept), collision, reservation-lost`, onDriver(driver, async () => {
    await store.setRaw('k:dedup', 'reservation-A', { ttlSeconds: 300 });
    assert.strictEqual(await store.setRawIfReservation('k:dedup', 'reservation-B', 'k:p', 'ptr', { ttlSeconds: 60 }), 'reservation-lost');
    assert.strictEqual(await store.getRaw('k:p'), null, 'nothing written when the reservation differs');
    assert.strictEqual(await store.setRawIfReservation('k:dedup', 'reservation-A', 'k:p', 'ptr', { ttlSeconds: 60 }), 'written');
    assert.strictEqual(await store.getRaw('k:p'), 'ptr');
    clock += 30 * 1000;
    assert.strictEqual(await store.setRawIfReservation('k:dedup', 'reservation-A', 'k:p', 'ptr', { ttlSeconds: 600 }), 'unchanged');
    assert.strictEqual(await store.expiresIn('k:p'), 30, 'an identical retry keeps the original expiry');
    assert.strictEqual(await store.setRawIfReservation('k:dedup', 'reservation-A', 'k:p', 'other', { ttlSeconds: 60 }), 'collision');
    assert.strictEqual(await store.getRaw('k:p'), 'ptr', 'a collision writes nothing');
    clock += 301 * 1000;
    assert.strictEqual(await store.setRawIfReservation('k:dedup', 'reservation-A', 'k:q', 'ptr', { ttlSeconds: 60 }), 'reservation-lost', 'an expired reservation writes nothing');
    assert.strictEqual(await store.getRaw('k:q'), null);
    await assert.rejects(store.setRawIfReservation('k:dedup', 'reservation-A', 'k:q', 'ptr'), TypeError);
  }));

  test(`${driver}: add sets its expiry only when it creates the counter`, onDriver(driver, async () => {
    assert.strictEqual(await store.add('k:count', 1, { ttlSeconds: 100 }), 1);
    clock += 40 * 1000;
    assert.strictEqual(await store.add('k:count', 1, { ttlSeconds: 100 }), 2);
    assert.strictEqual(await store.expiresIn('k:count'), 60, 'the expiry runs from the first increment');
  }));
});

test('redis: the three scripts are single EVAL commands naming their keys', async () => {
  await store.setRaw('k:d', 'r', { ttlSeconds: 60 });
  redis.log = [];
  await store.compareAndSet('k:d', 'r', 'n', { ttlSeconds: 5 });
  await store.compareAndDelete('k:d', 'n');
  await store.setRawIfReservation('k:d', 'r', 'k:p', 'v', { ttlSeconds: 5 });
  assert.deepStrictEqual(redis.log.map((c) => [c[0], scriptOf(c), keysOf(c)]), [
    ['EVAL', 'compareAndSet', ['k:d']],
    ['EVAL', 'compareAndDelete', ['k:d']],
    ['EVAL', 'setRawIfReservation', ['k:d', 'k:p']]
  ]);
});

/* =========================================================
   Switched off until switched on
   ========================================================= */

test('intake is off without Redis, the cap, the probe fingerprint or AUTH_SECRET — and touches nothing', async () => {
  const cases = [
    { INTAKE_GLOBAL_DAILY_CAP: '' },
    { INTAKE_GLOBAL_DAILY_CAP: '0' },
    { INTAKE_STORE_PROBE_FINGERPRINT: '' },
    { INTAKE_STORE_PROBE_FINGERPRINT: 'f'.repeat(64) },
    { AUTH_SECRET: '' }
  ];
  for (const over of cases) {
    redis.log = [];
    const res = await submit(good(), { env: Object.assign({}, process.env, over) });
    assert.strictEqual(res.statusCode, 503, JSON.stringify(over));
    assert.strictEqual(res.body.reason, 'intake-unavailable');
    assert.strictEqual(redis.log.length, 0, 'no store call');
  }
  delete process.env.KV_REST_API_URL;
  try {
    const res = await submit(good());
    assert.strictEqual(res.statusCode, 503, 'the memory driver is never used for intake');
  } finally { Object.assign(process.env, REDIS_ENV); }
});

test('in a deployment, only the confirmed client-IP header is read — no fallback, no "unknown"', async () => {
  const deployed = Object.assign({}, process.env, { VERCEL: '1' });
  let res = await submit(good(), { env: deployed, headers: { 'x-forwarded-for': '198.51.100.7' } });
  assert.strictEqual(res.statusCode, 503, 'no header configured: off');
  assert.strictEqual(res.body.reason, 'intake-unavailable');
  res = await submit(good(), { env: Object.assign({}, deployed, { INTAKE_CLIENT_IP_HEADER: 'x-client-ip' }) });
  assert.strictEqual(res.statusCode, 503, 'a header not on the list: off');
  const env = Object.assign({}, deployed, { INTAKE_CLIENT_IP_HEADER: 'x-vercel-forwarded-for' });
  res = await submit(good(), { env, headers: { 'x-forwarded-for': '198.51.100.7' } });
  assert.strictEqual(res.statusCode, 503, 'the configured header missing: never another one');
  assert.strictEqual(res.body.reason, 'client-address-unavailable');
  res = await submit(good(), { env, headers: { 'x-vercel-forwarded-for': 'unknown' } });
  assert.strictEqual(res.body.reason, 'client-address-unavailable', 'not an IP address');
  res = await submit(good(), { env, headers: { 'x-vercel-forwarded-for': '198.51.100.7, 10.0.0.1' } });
  assert.strictEqual(res.statusCode, 201);
  const addr = hmacOf('intake-ip', '198.51.100.7');
  assert.strictEqual(raw(`intake:rl:a:${day()}:${addr}`), '1', 'the address key is an HMAC of the first entry');
  assert.ok(![...redis.data.keys()].some((k) => k.includes('198.51.100.7')), 'no address in any key');
});

/* =========================================================
   What a submission may say
   ========================================================= */

test('signed out, CSRF, too large, not JSON', async () => {
  assert.strictEqual((await submit(good(), { user: null })).statusCode, 401);
  assert.strictEqual((await submit(good(), { headers: { 'x-fynd-csrf': 'no' } })).statusCode, 403);
  const big = good();
  big.payload.page.title = 'x'.repeat(40000);
  assert.strictEqual((await submit(big)).statusCode, 413);
  assert.strictEqual((await submit('[1,2]')).statusCode, 400);
});

test('server-only fields from the client are refused, at any depth', async () => {
  const cases = [
    Object.assign(good(), { submitterHmac: 'f'.repeat(64) }),
    Object.assign(good(), { status: 'verified' }),
    { payload: payload(), review: review({ approved: true }) },
    { payload: Object.assign(payload(), { verification: { status: 'verified' } }), review: review() },
    { payload: payload(), review: Object.assign(review(), { columns: [{ dimension: 'chestWidth', method: 'garment-circumference', submissionId: 'sub_x' }, { dimension: null, method: null }] }) }
  ];
  for (const body of cases) {
    redis.log = [];
    const res = await submit(body);
    assert.strictEqual(res.statusCode, 400, JSON.stringify(Object.keys(body)));
    assert.strictEqual(redis.log.length, 0, 'refused before any store call');
  }
});

test('a body chart can never be shared as the garment’s', async () => {
  const bodyChart = { chart: Object.assign(payload().chart, { measures: 'body', methods: undefined }) };
  delete bodyChart.chart.methods;
  let res = await submit({ payload: payload(bodyChart), review: review() });
  assert.strictEqual(res.statusCode, 400, 'confirmed as garment');
  res = await submit({ payload: payload(bodyChart), review: review({ measures: 'body' }) });
  assert.strictEqual(res.statusCode, 400, 'garment dimensions on a body chart');
  res = await submit({ payload: payload(bodyChart), review: { category: 'hoodies', measures: 'body', unit: 'cm', corrections: [] } });
  assert.strictEqual(res.statusCode, 201, 'shared as what it is');
  const sub = JSON.parse(raw(dedupKeys()[0])).submission;
  assert.strictEqual(sub.extracted.measures, 'body');
  assert.strictEqual(sub.shopperConfirmed.measures, 'body');
  assert.ok(sub.shopperConfirmed.columns.every((c) => c.dimension === null && c.method === null));
});

test('methods and categories are checked against the registry', async () => {
  assert.strictEqual((await submit(good({ review: { category: 'jeans' } }))).statusCode, 400);
  assert.strictEqual((await submit(good({ review: { columns: [{ dimension: 'chestWidth', method: 'seam-to-seam' }, { dimension: null, method: null }] } }))).statusCode, 400);
  assert.strictEqual((await submit(good({ review: { columns: [{ dimension: 'waist', method: null }, { dimension: null, method: null }] } }))).statusCode, 400);
  assert.strictEqual((await submit(good({ payload: { readAt: iso(clock - 2 * DAYS * 1000) } }))).statusCode, 400, 'read more than a day ago');
  assert.ok(methods.methodsOf('chestWidth').includes('flat-width-armpit-to-armpit'));
});

/* =========================================================
   A submission stored
   ========================================================= */

test('stored: the server’s own fields, the page’s chart untouched beside the shopper’s, exact expiries', async () => {
  const res = await submit(good());
  assert.strictEqual(res.statusCode, 201);
  assert.match(res.body.submissionId, /^sub_[a-z2-7]{26}$/);
  const [dedup] = dedupKeys();
  const stored = JSON.parse(raw(dedup));
  const sub = stored.submission;
  assert.strictEqual(stored.state, 'stored');
  assert.strictEqual(sub.status, 'pending_review');
  assert.strictEqual(sub.provenance, 'extension-submission');
  assert.strictEqual(sub.submitterHmac, hmacOf('intake-user', 'user-1'), 'the server’s own HMAC');
  assert.strictEqual(sub.canonicalUrl, canonicalUrl);
  assert.strictEqual(sub.productId, '00761350');
  assert.strictEqual(sub.imageUrl, 'https://static.zara.net/photos/hoodie.jpg');
  assert.strictEqual(sub.untrustedImageUrl, null);
  assert.deepStrictEqual(sub.extracted.rows, payload().chart.rows, 'original cells kept');
  assert.strictEqual(sub.extracted.rows[0].values[0], '54', 'a correction never overwrites the page');
  assert.deepStrictEqual(sub.shopperConfirmed.corrections, [{ row: 0, col: 0, value: '55' }]);
  assert.deepStrictEqual(sub.extracted.ambiguous, [{ row: 1, col: 0, why: 'range' }]);
  assert.strictEqual(sub.extracted.columns[0].pageMethod, 'Measured flat, armpit to armpit');
  assert.strictEqual(dedup, `intake:dedup:${sub.dedupKey}`);
  assert.strictEqual(sub.dedupKey, sha(`${canonicalUrl}\n${sub.chartHash}`));
  assert.deepStrictEqual(sub.cleanupKeys.map((e) => e.role), ['queue', 'url', 'mine'], 'never the ID pointer itself');

  assert.strictEqual(ttl(dedup), 90 * DAYS, 'committed submission: 90 days');
  const d = day();
  const mine = hmacOf('intake-user', 'user-1');
  assert.strictEqual(ttl(`intake:qcount:${d}`), 92 * DAYS);
  assert.strictEqual(ttl(`intake:queue:${d}:1`), 91 * DAYS);
  assert.strictEqual(ttl(`intake:urlcount:${urlHash}:${d}`), 91 * DAYS);
  assert.strictEqual(ttl(`intake:minecount:${mine}:${d}`), 91 * DAYS);
  assert.strictEqual(ttl(`intake:id:${sub.submissionId}`), 90 * DAYS);
  assert.strictEqual(ttl(`intake:url:${urlHash}:${d}:1`), 90 * DAYS);
  assert.strictEqual(ttl(`intake:mine:${mine}:${d}:1`), 90 * DAYS);
  ['u', 'a', 'g'].forEach((axis) => {
    const key = [...redis.data.keys()].find((k) => k.startsWith(`intake:rl:${axis}:${d}`));
    assert.strictEqual(ttl(key), 48 * 60 * 60, `rate counter ${axis}: 48 hours`);
  });
  assert.ok([...redis.data.keys()].every((k) => ttl(k) > 0), 'nothing kept indefinitely');
  assert.ok(redis.log.every((c) => c[0] !== 'SET' || c.includes('EX')), 'every SET carries an expiry');
  assert.strictEqual(raw(`intake:queue:${d}:1`), sub.cleanupKeys[0].raw, 'each pointer is exactly the string recorded');
});

test('a photo off its brand’s image host is kept as text only', async () => {
  const res = await submit(good({ payload: { product: { name: 'Basic hoodie', brand: 'Zara', code: '00761350', imageUrl: 'https://cdn.example.com/hoodie.jpg' } } }));
  assert.strictEqual(res.statusCode, 201);
  const sub = JSON.parse(raw(dedupKeys()[0])).submission;
  assert.strictEqual(sub.imageUrl, null);
  assert.strictEqual(sub.untrustedImageUrl, 'https://cdn.example.com/hoodie.jpg');
});

test('the image hosts are the photo files’ own', () => {
  const dir = path.join(ROOT, 'api/_sizing/brands');
  [['nike-photos.json', 'Nike'], ['carhartt-photos.json', 'Carhartt'], ['hm-photos.json', 'H&M'], ['zara-photos.json', 'Zara']].forEach(([file, brand]) => {
    const hosts = new Set(Object.values(JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')).photos).map((u) => new URL(u).hostname));
    assert.deepStrictEqual([...hosts], intake.IMAGE_HOSTS[brand], brand);
  });
});

/* =========================================================
   Duplicates and limits
   ========================================================= */

test('a duplicate: its own submitter gets the ID, anyone else learns nothing; per-user and per-address count it, global doesn’t', async () => {
  const first = await submit(good());
  const again = await submit(good());
  assert.strictEqual(again.statusCode, 200);
  assert.deepStrictEqual(again.body, { ok: true, duplicate: true, submissionId: first.body.submissionId, status: 'pending_review' });
  const other = await submit(good(), { user: 'user-2', ip: '203.0.113.9' });
  assert.strictEqual(other.statusCode, 200);
  assert.deepStrictEqual(other.body, { ok: true, duplicate: true }, 'no ID, time, submitter or status');
  const d = day();
  assert.strictEqual(raw(`intake:rl:g:${d}`), '1', 'global: new submissions only');
  assert.strictEqual(raw(`intake:rl:u:${d}:${hmacOf('intake-user', 'user-1')}`), '2');
  assert.strictEqual(raw(`intake:rl:a:${d}:${hmacOf('intake-ip', '203.0.113.5')}`), '2');
});

test('global cap: a new chart over it gets 429 to UTC midnight, stores nothing, releases its reservation, never decrements', async () => {
  const env = Object.assign({}, process.env, { INTAKE_GLOBAL_DAILY_CAP: '1' });
  assert.strictEqual((await submit(good(), { env })).statusCode, 201);
  const second = good({ payload: { page: { url: 'https://www.zara.com/us/en/other-hoodie-p00761810.html', title: 'Other' }, product: { name: 'Other', brand: 'Zara', code: '00761810' } } });
  const res = await submit(second, { env });
  assert.strictEqual(res.statusCode, 429);
  assert.strictEqual(res.headers['retry-after'], String(12 * 60 * 60), 'noon to midnight UTC');
  assert.strictEqual(dedupKeys().length, 1, 'only the first is there; the second’s reservation was released');
  assert.strictEqual(raw(`intake:rl:g:${day()}`), '2', 'the refused attempt still counted');
  const dup = await submit(good(), { env });
  assert.strictEqual(dup.statusCode, 200, 'a duplicate at the cap is still answered');
  assert.strictEqual(raw(`intake:rl:g:${day()}`), '2');
});

test('Retry-After is exact to the next UTC midnight', () => {
  assert.strictEqual(intake.untilUtcMidnight(Date.UTC(2026, 11, 3, 23, 59, 30)), 30);
  assert.strictEqual(intake.untilUtcMidnight(Date.UTC(2026, 11, 31, 23, 59, 59, 500)), 1);
  assert.strictEqual(intake.untilUtcMidnight(Date.UTC(2026, 11, 3, 0, 0, 0)), 24 * 60 * 60);
});

test('per user over the limit: 429, the address counter untouched by that request', async () => {
  const d = day();
  const u = `intake:rl:u:${d}:${hmacOf('intake-user', 'user-1')}`;
  redis.data.set(u, { value: String(intake.LIMITS.user), exp: clock + 2 * DAYS * 1000 });
  clock = Date.UTC(2026, 11, 3, 23, 59, 30);
  const res = await submit(good());
  assert.strictEqual(res.statusCode, 429);
  assert.strictEqual(res.headers['retry-after'], '30');
  assert.strictEqual(raw(`intake:rl:a:${d}:${hmacOf('intake-ip', '203.0.113.5')}`), null);
  assert.strictEqual(raw(u), String(intake.LIMITS.user + 1));
});

test('two identical requests at once: one stored, global counted once', async () => {
  const [a, b] = await Promise.all([submit(good()), submit(good())]);
  const codes = [a.statusCode, b.statusCode].sort();
  assert.ok(codes[0] === 200 || codes[0] === 201, codes.join());
  assert.ok(codes.includes(201));
  assert.ok(codes.every((c) => c === 201 || c === 200 || c === 409), codes.join());
  assert.strictEqual(raw(`intake:rl:g:${day()}`), '1');
  assert.strictEqual(dedupKeys().length, 1);
});

test('setIfAbsent refused, then found expired: the reservation is tried once more', async () => {
  /* the first SET NX answers "not set" without writing, as if another
     reservation had expired between that answer and the read after it */
  const realFetch = global.fetch;
  let refused = false;
  global.fetch = async (url, init) => {
    const cmd = JSON.parse(init.body);
    if (!refused && cmd[0] === 'SET' && cmd.includes('NX')) { refused = true; redis.log.push(cmd); return { ok: true, json: async () => ({ result: null }) }; }
    return realFetch(url, init);
  };
  try {
    const res = await submit(good());
    assert.strictEqual(res.statusCode, 201);
    assert.strictEqual(redis.log.filter((c) => c[0] === 'SET' && c.includes('NX')).length, 2);
  } finally { global.fetch = realFetch; }
});

/* =========================================================
   Reservation fencing, at every step
   ========================================================= */

const POSITIONS = ['queue', 'id', 'url', 'mine'];
const isPointerWrite = (role) => (c) => scriptOf(c) === 'setRawIfReservation' && keysOf(c)[1].startsWith(`intake:${role}:`);
const isCommit = (c) => scriptOf(c) === 'compareAndSet' && keysOf(c)[0].startsWith('intake:dedup:');
const otherReservation = JSON.stringify({ state: 'reserved', token: 'f'.repeat(32), submissionId: 'sub_' + 'z'.repeat(26), submitterHmac: 'other', reservedUntil: START + 300000 });

POSITIONS.concat(['commit']).forEach((step) => {
  const match = step === 'commit' ? isCommit : isPointerWrite(step);
  test(`replaced before the ${step} step: the stale request creates nothing, overwrites nothing, commits nothing`, async () => {
    let dedup;
    once(match, { before: (cmd) => { dedup = keysOf(cmd)[0]; redis.data.set(dedup, { value: otherReservation, exp: clock + 300000 }); } });
    const res = await submit(good());
    assert.strictEqual(res.statusCode, 503);
    assert.strictEqual(res.body.reason, 'reservation-lost');
    assert.strictEqual(raw(dedup), otherReservation, 'the newer reservation, byte for byte');
    if (step !== 'commit') assert.ok(!pointerKeys().some((k) => k.startsWith(`intake:${step}:`)), 'no pointer at that step');
  });
  test(`expired before the ${step} step: the stale request creates nothing and commits nothing`, async () => {
    let dedup;
    once(match, { before: (cmd) => { dedup = keysOf(cmd)[0]; clock += 301 * 1000; } });
    const res = await submit(good());
    assert.strictEqual(res.statusCode, 503);
    assert.strictEqual(res.body.reason, 'reservation-lost');
    assert.strictEqual(raw(dedup), null, 'nothing committed');
    if (step !== 'commit') assert.ok(!pointerKeys().some((k) => k.startsWith(`intake:${step}:`)));
  });
});

POSITIONS.forEach((role) => {
  test(`delayed ${role} write that lands before the release: the fence, then cleanup finds and deletes it`, async () => {
    once(isPointerWrite(role), { mode: 'lost' });
    const res = await submit(good());
    assert.strictEqual(res.statusCode, 503);
    assert.strictEqual(res.body.reason, 'not-stored');
    assert.deepStrictEqual(pointerKeys(), [], 'every pointer cleaned');
    assert.deepStrictEqual(dedupKeys(), [], 'reservation released');
  });
  test(`delayed ${role} write held until after the release: refused, nothing appears after cleanup`, async () => {
    once(isPointerWrite(role), { mode: 'delay' });
    const res = await submit(good());
    assert.strictEqual(res.body.reason, 'not-stored');
    assert.deepStrictEqual(pointerKeys(), []);
    assert.strictEqual(redis.pending.length, 1);
    assert.strictEqual(redis.pending[0](), 0, 'the delayed script answers reservation-lost');
    assert.deepStrictEqual(pointerKeys(), [], 'no pointer after cleanup removed the queue slot');
  });
  test(`delayed ${role} write, a newer submission since: refused, the newer one untouched`, async () => {
    once(isPointerWrite(role), { mode: 'delay' });
    await submit(good());
    const newer = await submit(good(), { user: 'user-2', ip: '203.0.113.9' });
    assert.strictEqual(newer.statusCode, 201);
    const before = new Map([...redis.data].map(([k, v]) => [k, v.value]));
    redis.pending[0]();
    const after = new Map([...redis.data].map(([k, v]) => [k, v.value]));
    assert.deepStrictEqual(after, before, 'nothing changed');
  });
  test(`collision at the ${role} pointer: stop, no commit, release, clean only this request’s own`, async () => {
    intake.ids.submission = () => 'sub_' + 'a'.repeat(26);
    const d = day();
    const keyFor = {
      queue: `intake:queue:${d}:1`,
      id: `intake:id:sub_${'a'.repeat(26)}`,
      url: `intake:url:${urlHash}:${d}:1`,
      mine: `intake:mine:${hmacOf('intake-user', 'user-1')}:${d}:1`
    };
    const foreign = '{"submissionId":"sub_someoneelse"}';
    redis.data.set(keyFor[role], { value: foreign, exp: clock + 1000 * 1000 });
    const res = await submit(good());
    assert.strictEqual(res.statusCode, 503);
    assert.strictEqual(res.body.reason, 'index-collision');
    assert.strictEqual(raw(keyFor[role]), foreign, 'the collided pointer is never touched');
    assert.deepStrictEqual(pointerKeys(), [keyFor[role]], 'this request’s own pointers cleaned');
    assert.deepStrictEqual(dedupKeys(), [], 'released, not committed');
  });
});

test('slot reuse: a reused queue slot collides, and the earlier submission stays whole', async () => {
  const a = await submit(good());
  assert.strictEqual(a.statusCode, 201);
  const snapshot = new Map([...redis.data].map(([k, v]) => [k, v.value]));
  redis.data.delete(`intake:qcount:${day()}`);
  const other = good({ payload: { page: { url: 'https://www.zara.com/us/en/other-hoodie-p00761810.html', title: 'Other' }, product: { name: 'Other', brand: 'Zara', code: '00761810' } } });
  const b = await submit(other, { user: 'user-2', ip: '203.0.113.9' });
  assert.strictEqual(b.statusCode, 503);
  assert.strictEqual(b.body.reason, 'index-collision');
  for (const [k, v] of snapshot) if (!k.startsWith('intake:rl:') && !k.startsWith('intake:qcount:')) assert.strictEqual(raw(k), v, k);
});

/* =========================================================
   Commit timeouts
   ========================================================= */

test('commit ran but its answer was lost: 201', async () => {
  once(isCommit, { mode: 'lost' });
  const res = await submit(good());
  assert.strictEqual(res.statusCode, 201);
  assert.strictEqual(JSON.parse(raw(dedupKeys()[0])).state, 'stored');
});

test('commit held back: the reservation is deleted, not-stored, and the delayed commit later lands nothing', async () => {
  once(isCommit, { mode: 'delay' });
  const res = await submit(good());
  assert.strictEqual(res.statusCode, 503);
  assert.strictEqual(res.body.reason, 'not-stored');
  assert.strictEqual(redis.pending[0](), 0);
  assert.deepStrictEqual(dedupKeys(), []);
  assert.deepStrictEqual(pointerKeys(), []);
});

test('race: the delayed commit lands between the read and the delete — 201, not not-stored', async () => {
  let commitLater = null;
  redis.hook = (cmd) => {
    if (isCommit(cmd) && !commitLater) return { mode: 'delay', before: () => {} };
    if (scriptOf(cmd) === 'compareAndDelete' && keysOf(cmd)[0].startsWith('intake:dedup:') && redis.pending.length) {
      return { before: () => { redis.pending.shift()(); } };
    }
    return null;
  };
  const res = await submit(good());
  assert.strictEqual(res.statusCode, 201);
  assert.strictEqual(JSON.parse(raw(dedupKeys()[0])).state, 'stored');
});

test('commit timeout with another request’s value there: 503, nothing overwritten', async () => {
  let dedup;
  redis.hook = (cmd) => {
    if (isCommit(cmd)) return { mode: 'fail', before: () => { dedup = keysOf(cmd)[0]; redis.data.set(dedup, { value: otherReservation, exp: clock + 300000 }); } };
    return null;
  };
  const res = await submit(good());
  assert.strictEqual(res.statusCode, 503);
  assert.strictEqual(res.body.reason, 'not-stored');
  assert.strictEqual(raw(dedup), otherReservation);
});

test('Redis gone at the commit: outcome-unknown, with the ID, every key left as it was', async () => {
  redis.hook = (cmd) => (isCommit(cmd) ? { mode: 'fail', before: () => { redis.down = true; } } : null);
  const before = () => new Map([...redis.data].map(([k, v]) => [k, v.value]));
  let snap;
  const realHook = redis.hook;
  redis.hook = (cmd) => { if (isCommit(cmd)) snap = before(); return realHook(cmd); };
  const res = await submit(good());
  assert.strictEqual(res.statusCode, 503);
  assert.strictEqual(res.body.reason, 'outcome-unknown');
  assert.match(res.body.submissionId, /^sub_/);
  assert.deepStrictEqual(before(), snap, 'untouched');
});

test('pointer timeout with Redis gone: outcome-unknown, nothing deleted', async () => {
  let snap;
  redis.hook = (cmd) => (isPointerWrite('url')(cmd) ? { mode: 'fail', before: () => { snap = new Map([...redis.data].map(([k, v]) => [k, v.value])); redis.down = true; } } : null);
  const res = await submit(good());
  assert.strictEqual(res.body.reason, 'outcome-unknown');
  assert.deepStrictEqual(new Map([...redis.data].map(([k, v]) => [k, v.value])), snap);
});

test('pointer timeout, fence refused because the reservation changed: no cleanup while ownership is uncertain', async () => {
  redis.hook = (cmd) => (isPointerWrite('url')(cmd) ? { mode: 'fail', before: () => { redis.data.set(keysOf(cmd)[0], { value: otherReservation, exp: clock + 300000 }); } } : null);
  const res = await submit(good());
  assert.strictEqual(res.statusCode, 503);
  assert.strictEqual(res.body.reason, 'not-stored');
  assert.strictEqual(pointerKeys().length, 2, 'queue and ID left for the reviewer');
});

/* =========================================================
   The reviewer
   ========================================================= */

const slotKey = (n) => `intake:queue:${day()}:${n}`;

test('the review window is 92 UTC dates, today and the 91 before; a counter outlives its last slot', async () => {
  const days = intake.reviewDays(START);
  assert.strictEqual(days.length, 92);
  assert.strictEqual(days[0], '2026-12-03');
  assert.strictEqual(days[91], intake.utcDay(START - 91 * DAYS * 1000));
  assert.ok(!days.includes(intake.utcDay(START - 92 * DAYS * 1000)));

  clock = Date.UTC(2026, 11, 3, 0, 0, 0);
  assert.strictEqual((await submit(good())).statusCode, 201);
  const counterExpires = alive('intake:qcount:2026-12-03').exp;
  clock = Date.UTC(2026, 11, 3, 23, 59, 59);
  const other = good({ payload: { page: { url: 'https://www.zara.com/us/en/other-hoodie-p00761810.html', title: 'Other' }, product: { name: 'Other', brand: 'Zara', code: '00761810' } } });
  assert.strictEqual((await submit(other, { user: 'user-2', ip: '203.0.113.9' })).statusCode, 201);
  const lastSlot = alive('intake:queue:2026-12-03:2');
  assert.ok(lastSlot && counterExpires > lastSlot.exp, 'the 92-day counter outlives the 91-day slot written almost a day later');
  clock = lastSlot.exp - 1000;
  assert.ok(intake.reviewDays(clock).includes('2026-12-03'), 'still inside the window while the slot lives');
  assert.ok(alive('intake:qcount:2026-12-03'), 'its counter still readable');
});

test('committed only when stored with the same submissionId; another submission’s value is never deleted', async () => {
  redis.hook = (cmd) => (isCommit(cmd) ? { before: () => { redis.data.set(keysOf(cmd)[0], { value: otherReservation, exp: clock + 300000 }); } } : null);
  await submit(good());
  redis.hook = null;
  const entry = await intake.inspectSlot(slotKey(1));
  assert.strictEqual(entry.kind, 'stale', 'the dedup key holds someone else’s reservation');
  const done = await intake.cleanStale(entry);
  assert.deepStrictEqual(done, { done: true });
  assert.deepStrictEqual(pointerKeys(), []);
  assert.strictEqual(raw(entry.idKey), null);
  assert.strictEqual(raw(`intake:dedup:${entry.dedupKey}`), otherReservation, 'never the dedup key');
});

test('cleanup order is URL, submitter, ID, queue — and stops on a failure, the queue slot kept to retry', async () => {
  for (let failAt = 1; failAt <= 4; failAt += 1) {
    resetAll();
    redis.hook = (cmd) => (isCommit(cmd) ? { before: () => { redis.data.set(keysOf(cmd)[0], { value: otherReservation, exp: clock + 300000 }); } } : null);
    await submit(good());
    const order = [];
    let n = 0;
    redis.hook = (cmd) => {
      if (scriptOf(cmd) !== 'compareAndDelete') return null;
      order.push(keysOf(cmd)[0].split(':')[1]);
      n += 1;
      return n === failAt ? { mode: 'fail' } : null;
    };
    const entry = await intake.inspectSlot(slotKey(1));
    await assert.rejects(intake.cleanStale(entry));
    assert.deepStrictEqual(order, ['url', 'mine', 'id', 'queue'].slice(0, failAt));
    assert.ok(raw(slotKey(1)), 'the queue slot is still there');
    redis.hook = null;
    const retry = await intake.inspectSlot(slotKey(1));
    if (failAt < 4) {
      assert.strictEqual(retry.kind, 'stale');
      assert.deepStrictEqual(await intake.cleanStale(retry), { done: true });
      assert.deepStrictEqual(pointerKeys(), []);
    } else {
      assert.strictEqual(retry.kind, 'incomplete', 'ID gone: the slot is skipped and expires on its own');
      assert.ok(ttl(slotKey(1)) > 0);
    }
    assert.strictEqual(raw(`intake:dedup:${entry.dedupKey}`), otherReservation);
  }
});

test('reject or promote: compare-and-delete of the exact committed value, then pointers; a newer submission’s survive', async () => {
  const a = await submit(good());
  const entryA = await intake.inspectSlot(slotKey(1));
  assert.strictEqual(entryA.kind, 'committed');
  assert.strictEqual(entryA.submissionId, a.body.submissionId);
  assert.deepStrictEqual(await intake.closeCommitted(entryA), { done: true });
  assert.deepStrictEqual(dedupKeys(), []);
  assert.deepStrictEqual(pointerKeys(), []);

  const b = await submit(good());
  assert.strictEqual(b.statusCode, 201, 'the same URL and submitter, shared again');
  const bKeys = pointerKeys();
  const bValues = new Map(bKeys.map((k) => [k, raw(k)]));
  assert.deepStrictEqual(await intake.cleanupPointers([].concat(entryA.pointer.cleanupKeys)), { done: true }, 'A’s cleanup again: its keys are gone');
  assert.deepStrictEqual(await intake.closeCommitted(entryA), { done: false, reason: 'changed' }, 'A’s committed value is not B’s');
  for (const [k, v] of bValues) assert.strictEqual(raw(k), v, `B’s ${k} intact`);
  assert.strictEqual(JSON.parse(raw(dedupKeys()[0])).submission.submissionId, b.body.submissionId);

  /* forced reuse: B’s value sitting at A’s URL key */
  const aUrl = entryA.pointer.cleanupKeys.find((e) => e.role === 'url');
  redis.data.set(aUrl.key, { value: JSON.stringify({ submissionId: b.body.submissionId }), exp: clock + 1000 * 1000 });
  const stopped = await intake.cleanupPointers([aUrl]);
  assert.strictEqual(stopped.done, false);
  assert.strictEqual(raw(aUrl.key), JSON.stringify({ submissionId: b.body.submissionId }), 'never another’s pointer');
});

test('an ID pointer that isn’t this entry’s is not deleted', async () => {
  redis.hook = (cmd) => (isCommit(cmd) ? { before: () => { redis.data.delete(keysOf(cmd)[0]); } } : null);
  await submit(good());
  redis.hook = null;
  const entry = await intake.inspectSlot(slotKey(1));
  redis.data.get(entry.idKey).value = entry.idRaw.replace('"createdAt"', '"createdAt2"');
  const res = await intake.cleanStale(entry);
  assert.strictEqual(res.done, false);
  assert.ok(raw(entry.idKey), 'changed between read and delete: kept');
  assert.ok(raw(slotKey(1)), 'queue slot kept');
});

/* =========================================================
   Status, and isolation from comparisons
   ========================================================= */

test('status: its own submitter only', async () => {
  const a = await submit(good());
  const ask = async (id, user) => {
    const res = response();
    await intake.status({ method: 'GET', query: { submission: id }, headers: {} }, res, deps(user));
    return res;
  };
  const own = await ask(a.body.submissionId);
  assert.strictEqual(own.statusCode, 200);
  assert.strictEqual(own.body.status, 'pending_review');
  assert.strictEqual((await ask(a.body.submissionId, 'user-2')).statusCode, 404);
  assert.strictEqual((await ask('sub_nope')).statusCode, 404);
  assert.strictEqual((await ask(a.body.submissionId, null)).statusCode, 401);
});

test('nothing that compares or decides sizes reads intake', () => {
  ['api/_sizing/engine.js', 'api/_sizing/decision.js', 'api/_sizing/records.js', 'api/_sizing/chart.js', 'api/_sizing/methods.js', 'api/_sizing/schema.js'].forEach((f) => {
    assert.ok(!fs.readFileSync(path.join(ROOT, f), 'utf8').includes('_intake'), f);
  });
});

/* ---------------- run ---------------- */

(async () => {
  let passed = 0;
  let failed = 0;
  for (const t of tests) {
    resetAll();
    try {
      await t.fn();
      passed += 1;
    } catch (err) {
      failed += 1;
      console.error(`✗ ${t.name}\n  ${err && err.stack ? err.stack.split('\n').slice(0, 3).join('\n  ') : err}`);
    }
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
