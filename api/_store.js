/* =========================================================
   Fynd — durable key/value store

   Everything the billing system has to remember outlives a request:
   who a user is, which Stripe customer they are, what plan their
   subscription entitles them to, how much of it they have used, and
   which webhook deliveries have already been applied. A serverless
   function keeps nothing between invocations, so all of it lives here.

   ---------------------------------------------------------
   Which driver runs
   ---------------------------------------------------------
   1. Redis over HTTP — Vercel KV or Upstash. Selected when a URL and a
      token are both present, under either naming:

        KV_REST_API_URL          / KV_REST_API_TOKEN            (Vercel KV)
        UPSTASH_REDIS_REST_URL   / UPSTASH_REDIS_REST_TOKEN     (Upstash)

      Chosen because it is reachable with fetch alone: this repository
      has no build step and no node_modules, and adding a database
      driver would give it both.

   2. Memory, when nothing is configured. It survives one warm function
      instance and nothing more, which is right for `node scripts/…`
      and for reading the site locally, and wrong for anything else.
      `durable()` answers false so callers can say so out loud rather
      than quietly appearing to have saved something.

   The store deliberately exposes very little: get, set, delete, an
   atomic add, and a set-if-absent. Two of those carry the weight —
   `add` is what makes a usage counter safe under concurrent requests,
   and `setIfAbsent` is what makes a duplicate webhook delivery a no-op.
   Doing either by read-then-write would be a race, so neither is.
   ========================================================= */

'use strict';

const crypto = require('crypto');

const memory = new Map();

const now = () => Date.now();

function memoryRead(key) {
  const row = memory.get(key);
  if (!row) return null;
  if (row.expires && row.expires <= now()) {
    memory.delete(key);
    return null;
  }
  return row;
}

/* ---------------------------------------------------------
   The Redis-over-HTTP driver
   --------------------------------------------------------- */

function redisConfig() {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || '';
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || '';
  if (!url.trim() || !token.trim()) return null;
  return { url: url.trim().replace(/\/+$/, ''), token: token.trim() };
}

/* One command, sent as the JSON array the REST API takes. Errors are
   thrown rather than swallowed: a store that silently fails to write
   would hand out a plan nobody paid for, or forget one somebody did. */
async function redisCommand(config, command, timeoutMs) {
  /* An optional ceiling on how long to WAIT for the answer. It proves
     nothing about the command: one already received may still run after
     the wait is given up, so nothing may rely on a timeout for safety. */
  const wait = Number(timeoutMs) > 0 ? Math.floor(Number(timeoutMs)) : 0;
  const controller = wait ? new AbortController() : null;
  const timer = wait ? setTimeout(() => controller.abort(), wait) : null;
  let response;
  try {
    response = await fetch(config.url, Object.assign({
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(command.map((part) => String(part)))
    }, controller ? { signal: controller.signal } : {}));
  } catch (err) {
    if (controller && controller.signal.aborted) throw Object.assign(new Error(`store ${command[0]} timed out`), { timedOut: true });
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
  }

  if (!response.ok) {
    /* the command is named, never its arguments — a value here may be a
       session token or a Stripe customer id */
    throw new Error(`store ${command[0]} failed with ${response.status}`);
  }

  const payload = await response.json();
  if (payload && payload.error) throw new Error(`store ${command[0]} rejected`);
  return payload ? payload.result : null;
}

/* ---------------------------------------------------------
   The interface both drivers answer
   --------------------------------------------------------- */

/* JSON in, JSON out. Callers store objects; nothing below this line
   cares what shape they are. */
async function get(key) {
  const config = redisConfig();
  if (config) {
    const raw = await redisCommand(config, ['GET', key]);
    if (raw === null || raw === undefined) return null;
    try { return JSON.parse(raw); } catch (err) { return null; }
  }
  const row = memoryRead(key);
  return row ? JSON.parse(row.value) : null;
}

async function set(key, value, options) {
  const ttl = options && Number(options.ttlSeconds) > 0 ? Math.floor(Number(options.ttlSeconds)) : 0;
  const raw = JSON.stringify(value);
  const config = redisConfig();
  if (config) {
    await redisCommand(config, ttl ? ['SET', key, raw, 'EX', ttl] : ['SET', key, raw]);
    return true;
  }
  memory.set(key, { value: raw, expires: ttl ? now() + ttl * 1000 : 0 });
  return true;
}

/* Writes only when the key is absent, and reports which happened.

   This is the whole of the webhook's duplicate protection: Stripe
   retries a delivery it did not hear a 2xx for, and at-least-once means
   the same event can arrive twice, or twice at the same moment on two
   instances. Whoever wins this write applies the event; the other one
   sees false and stops. A read followed by a write would let both
   through. */
async function setIfAbsent(key, value, options) {
  const ttl = options && Number(options.ttlSeconds) > 0 ? Math.floor(Number(options.ttlSeconds)) : 0;
  const raw = JSON.stringify(value);
  const config = redisConfig();
  if (config) {
    const command = ttl ? ['SET', key, raw, 'EX', ttl, 'NX'] : ['SET', key, raw, 'NX'];
    return (await redisCommand(config, command)) !== null;
  }
  if (memoryRead(key)) return false;
  memory.set(key, { value: raw, expires: ttl ? now() + ttl * 1000 : 0 });
  return true;
}

/* Reads a key and deletes it in one step, returning what was there.

   This is what makes a single-use token single-use. A read followed by
   a delete is a race: two requests carrying the same verification link,
   or one link clicked twice by an email scanner and then by the person,
   can both read the token before either deletes it, and both would be
   honoured. GETDEL is one round trip and one winner.

   The memory driver is safe by construction — nothing else runs between
   these two lines in a single-threaded process. */
async function takeOnce(key) {
  const config = redisConfig();
  if (config) {
    const raw = await redisCommand(config, ['GETDEL', key]);
    if (raw === null || raw === undefined) return null;
    try { return JSON.parse(raw); } catch (err) { return null; }
  }
  const row = memoryRead(key);
  if (!row) return null;
  memory.delete(key);
  return JSON.parse(row.value);
}

async function remove(key) {
  const config = redisConfig();
  if (config) {
    await redisCommand(config, ['DEL', key]);
    return true;
  }
  memory.delete(key);
  return true;
}

/* Atomic increment, returning the new total. Usage counters are read by
   every search and every interpretation, sometimes at once from the same
   shopper's two tabs; incrementing them by hand would lose counts and
   hand out more than the plan allows.

   The expiry is set only when the counter is created — reapplying it on
   every increment would push the reset time forward all day and the
   period would never end. */
async function add(key, amount, options) {
  const step = Math.floor(Number(amount) || 0);
  const ttl = options && Number(options.ttlSeconds) > 0 ? Math.floor(Number(options.ttlSeconds)) : 0;
  const config = redisConfig();

  if (config) {
    const total = Number(await redisCommand(config, ['INCRBY', key, step]));
    if (ttl && total === step) await redisCommand(config, ['EXPIRE', key, ttl]);
    return total;
  }

  const row = memoryRead(key);
  const total = (row ? Number(row.value) : 0) + step;
  memory.set(key, {
    value: String(total),
    expires: row ? row.expires : (ttl ? now() + ttl * 1000 : 0)
  });
  return total;
}

async function readNumber(key) {
  const config = redisConfig();
  if (config) {
    const raw = await redisCommand(config, ['GET', key]);
    return raw === null || raw === undefined ? 0 : (Number(raw) || 0);
  }
  const row = memoryRead(key);
  return row ? (Number(row.value) || 0) : 0;
}

/* ---------------------------------------------------------
   Exact strings, and writes that check who owns a key
   ---------------------------------------------------------
   Everything above stores JSON: `set` serialises what it is given and
   `get` parses what it finds. The calls below store and compare the
   exact string they are handed — never serialised again, never parsed —
   because an ownership check is only as good as the bytes it compares.
   The shared-chart intake (api/_intake.js) is their caller.

   compareAndSet, compareAndDelete and setRawIfReservation are each ONE
   Lua script (EVAL) on Redis: the read, the comparison and the write run
   as a single step, so nothing else can run between them. The memory
   driver does the same synchronously, which in one process is the same
   guarantee. `timeoutMs` only bounds the wait (see redisCommand). */

const ttlOf = (options) => (options && Number(options.ttlSeconds) > 0 ? Math.floor(Number(options.ttlSeconds)) : 0);
const waitOf = (options) => (options && options.timeoutMs) || 0;
const mustBeString = (value, what) => {
  if (typeof value !== 'string') throw new TypeError(`${what} must be a string`);
};
const mustExpire = (ttl, what) => {
  if (!ttl) throw new TypeError(`${what} needs ttlSeconds: nothing written here is kept indefinitely`);
};

const SCRIPTS = {
  compareAndSet: "if redis.call('GET', KEYS[1]) == ARGV[1] then redis.call('SET', KEYS[1], ARGV[2], 'EX', ARGV[3]) return 1 end return 0",
  compareAndDelete: "if redis.call('GET', KEYS[1]) == ARGV[1] then redis.call('DEL', KEYS[1]) return 1 end return 0",
  /* 0 reservation-lost · 1 written · 2 unchanged (its expiry kept) · -1 collision */
  setRawIfReservation: "if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end "
    + "local cur = redis.call('GET', KEYS[2]) "
    + "if not cur then redis.call('SET', KEYS[2], ARGV[2], 'EX', ARGV[3]) return 1 end "
    + "if cur == ARGV[2] then return 2 end "
    + 'return -1'
};
const RESERVATION_RESULTS = { 0: 'reservation-lost', 1: 'written', 2: 'unchanged', '-1': 'collision' };

/* the exact stored string, or null */
async function getRaw(key, options) {
  const config = redisConfig();
  if (config) {
    const raw = await redisCommand(config, ['GET', key], waitOf(options));
    return raw === null || raw === undefined ? null : String(raw);
  }
  const row = memoryRead(key);
  return row ? row.value : null;
}

async function setRaw(key, raw, options) {
  mustBeString(raw, 'raw');
  const ttl = ttlOf(options);
  const config = redisConfig();
  if (config) {
    await redisCommand(config, ttl ? ['SET', key, raw, 'EX', ttl] : ['SET', key, raw], waitOf(options));
    return true;
  }
  memory.set(key, { value: raw, expires: ttl ? now() + ttl * 1000 : 0 });
  return true;
}

async function setIfAbsentRaw(key, raw, options) {
  mustBeString(raw, 'raw');
  const ttl = ttlOf(options);
  const config = redisConfig();
  if (config) {
    const command = ttl ? ['SET', key, raw, 'EX', ttl, 'NX'] : ['SET', key, raw, 'NX'];
    return (await redisCommand(config, command, waitOf(options))) !== null;
  }
  if (memoryRead(key)) return false;
  memory.set(key, { value: raw, expires: ttl ? now() + ttl * 1000 : 0 });
  return true;
}

/* Replaces the value only while it is exactly expectedRaw. */
async function compareAndSet(key, expectedRaw, newRaw, options) {
  mustBeString(expectedRaw, 'expectedRaw');
  mustBeString(newRaw, 'newRaw');
  const ttl = ttlOf(options);
  mustExpire(ttl, 'compareAndSet');
  const config = redisConfig();
  if (config) {
    return Number(await redisCommand(config, ['EVAL', SCRIPTS.compareAndSet, 1, key, expectedRaw, newRaw, ttl], waitOf(options))) === 1;
  }
  const row = memoryRead(key);
  if (!row || row.value !== expectedRaw) return false;
  memory.set(key, { value: newRaw, expires: now() + ttl * 1000 });
  return true;
}

/* Deletes the key only while it is exactly expectedRaw. */
async function compareAndDelete(key, expectedRaw, options) {
  mustBeString(expectedRaw, 'expectedRaw');
  const config = redisConfig();
  if (config) {
    return Number(await redisCommand(config, ['EVAL', SCRIPTS.compareAndDelete, 1, key, expectedRaw], waitOf(options))) === 1;
  }
  const row = memoryRead(key);
  if (!row || row.value !== expectedRaw) return false;
  memory.delete(key);
  return true;
}

/* Writes pointerRaw at pointerKey only while dedupKey still holds this
   request's exact reservation, and only where the pointer is absent or
   already exactly this value. One of:
     'reservation-lost'  the reservation isn't this request's: nothing written
     'written'           the pointer was absent: written, with its expiry
     'unchanged'         the pointer already holds exactly this: its expiry kept
     'collision'         the pointer holds something else: nothing written */
async function setRawIfReservation(dedupKey, reservationRaw, pointerKey, pointerRaw, options) {
  mustBeString(reservationRaw, 'reservationRaw');
  mustBeString(pointerRaw, 'pointerRaw');
  const ttl = ttlOf(options);
  mustExpire(ttl, 'setRawIfReservation');
  const config = redisConfig();
  if (config) {
    const code = Number(await redisCommand(config, ['EVAL', SCRIPTS.setRawIfReservation, 2, dedupKey, pointerKey, reservationRaw, pointerRaw, ttl], waitOf(options)));
    const result = RESERVATION_RESULTS[code];
    if (!result) throw new Error('store EVAL gave an unexpected answer');
    return result;
  }
  const reservation = memoryRead(dedupKey);
  if (!reservation || reservation.value !== reservationRaw) return 'reservation-lost';
  const current = memoryRead(pointerKey);
  if (!current) {
    memory.set(pointerKey, { value: pointerRaw, expires: now() + ttl * 1000 });
    return 'written';
  }
  return current.value === pointerRaw ? 'unchanged' : 'collision';
}

/* Seconds until the key expires, as Redis's TTL answers it: -2 absent,
   -1 present with no expiry. For the probe and the tests. */
async function expiresIn(key, options) {
  const config = redisConfig();
  if (config) return Number(await redisCommand(config, ['TTL', key], waitOf(options)));
  const row = memoryRead(key);
  if (!row) return -2;
  if (!row.expires) return -1;
  return Math.max(0, Math.ceil((row.expires - now()) / 1000));
}

/* Which driver is running, so an endpoint can say plainly that nothing
   it just wrote will still be there tomorrow. */
const durable = () => Boolean(redisConfig());

/* Which Redis this is, as one value that changes when the URL or the
   token does and gives neither away: sha256(url + "
" + token). The
   shared-chart intake switches on only while it equals the value
   scripts/probe-store-atomic.js printed for this store. null for memory. */
const fingerprint = () => {
  const config = redisConfig();
  return config ? crypto.createHash('sha256').update(`${config.url}
${config.token}`).digest('hex') : null;
};
const driver = () => (redisConfig() ? 'redis' : 'memory');

/* Tests own the memory driver's contents; nothing in api/ calls this. */
const reset = () => memory.clear();

/* The same, for some keys only: scripts/record-demo.js drops the cached
   searches and the usage counters between two attempts at one search,
   and keeps the offers the provider really answered. Memory only;
   nothing in api/ calls this. */
const forget = (test) => {
  for (const key of [...memory.keys()]) if (test(key)) memory.delete(key);
};

module.exports = {
  get, set, setIfAbsent, takeOnce, remove, add, readNumber, durable, driver, reset, forget,
  getRaw, setRaw, setIfAbsentRaw, compareAndSet, compareAndDelete, setRawIfReservation, expiresIn, fingerprint, SCRIPTS
};
