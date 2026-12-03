#!/usr/bin/env node
/* =========================================================
   Fynd — does the deployed Redis run the intake's atomic scripts?

   Run by a person, once, with the deployment's own store credentials
   (KV_REST_API_* or UPSTASH_REDIS_REST_*), and again whenever the store
   or its token changes. It refuses the memory driver: that would prove
   nothing about Redis. Not part of CI: it talks to the live store.

   On throwaway keys under intake:probe:<random>:, it checks:
     1  EVAL runs
     2  compareAndSet succeeds on an exact match, applies its expiry,
        and fails on a mismatch (one byte; key order) without writing
     3  compareAndDelete deletes only on an exact match
     4  setRawIfReservation: written (with expiry), unchanged (expiry
        kept), collision (nothing written), reservation-lost (nothing
        written)
     5  add sets its expiry once, on the first increment
     6  a key written with a 2-second expiry is gone after it, and
        compareAndSet on it then fails
     7  N concurrent compareAndSet calls from one value: exactly one wins
   Its keys are removed afterwards (each by compare-and-delete), and
   anything it couldn't remove expires within minutes.

   If every check passes it prints the store's fingerprint. A person sets
   it as INTAKE_STORE_PROBE_FINGERPRINT in the deployment, together with
   the client-IP header confirmed through the production request path
   (INTAKE_CLIENT_IP_HEADER) and INTAKE_GLOBAL_DAILY_CAP. Intake stays off
   until all three are set (api/_intake.js).
   ========================================================= */

'use strict';

const crypto = require('crypto');
const store = require('../api/_store');

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

async function main() {
  if (!store.durable()) {
    console.error('Refusing to run: no Redis is configured. This probe must run against the deployed store, never the memory driver.');
    process.exit(2);
  }
  const prefix = `intake:probe:${crypto.randomBytes(8).toString('hex')}:`;
  const k = (name) => prefix + name;
  const results = [];
  const check = (name, ok, detail) => { results.push({ name, ok: Boolean(ok) }); console.log(`${ok ? 'pass' : 'FAIL'}  ${name}${detail ? ` (${detail})` : ''}`); };
  const owned = [];
  const remember = (key, raw) => owned.push({ key, raw });

  try {
    /* 1 */
    await store.setRaw(k('eval'), 'v', { ttlSeconds: 120 });
    remember(k('eval'), 'v');
    let evalOk = true;
    try { await store.compareAndDelete(k('eval'), 'nope'); } catch (err) { evalOk = false; }
    check('EVAL runs', evalOk);
    if (!evalOk) throw new Error('EVAL is not available on this store');

    /* 2 */
    await store.setRaw(k('cas'), '{"a":1,"b":2}', { ttlSeconds: 120 });
    check('compareAndSet refuses one byte different', !(await store.compareAndSet(k('cas'), '{"a":1,"b":3}', 'x', { ttlSeconds: 120 })) && (await store.getRaw(k('cas'))) === '{"a":1,"b":2}');
    check('compareAndSet refuses another key order', !(await store.compareAndSet(k('cas'), '{"b":2,"a":1}', 'x', { ttlSeconds: 120 })));
    check('compareAndSet replaces an exact match', await store.compareAndSet(k('cas'), '{"a":1,"b":2}', 'new', { ttlSeconds: 90 }) && (await store.getRaw(k('cas'))) === 'new');
    const casTtl = await store.expiresIn(k('cas'));
    check('compareAndSet applies its expiry', casTtl > 80 && casTtl <= 90, `${casTtl}s`);
    remember(k('cas'), 'new');

    /* 3 */
    await store.setRaw(k('cad'), 'mine', { ttlSeconds: 120 });
    check('compareAndDelete keeps what it doesn’t own', !(await store.compareAndDelete(k('cad'), 'theirs')) && (await store.getRaw(k('cad'))) === 'mine');
    check('compareAndDelete deletes what it owns', (await store.compareAndDelete(k('cad'), 'mine')) && (await store.getRaw(k('cad'))) === null);

    /* 4 */
    await store.setRaw(k('dedup'), 'reservation', { ttlSeconds: 120 });
    remember(k('dedup'), 'reservation');
    check('setRawIfReservation: reservation-lost writes nothing', (await store.setRawIfReservation(k('dedup'), 'other', k('p'), 'ptr', { ttlSeconds: 60 })) === 'reservation-lost' && (await store.getRaw(k('p'))) === null);
    check('setRawIfReservation: written', (await store.setRawIfReservation(k('dedup'), 'reservation', k('p'), 'ptr', { ttlSeconds: 60 })) === 'written' && (await store.getRaw(k('p'))) === 'ptr');
    remember(k('p'), 'ptr');
    const pTtl = await store.expiresIn(k('p'));
    check('setRawIfReservation applies its expiry', pTtl > 50 && pTtl <= 60, `${pTtl}s`);
    check('setRawIfReservation: unchanged', (await store.setRawIfReservation(k('dedup'), 'reservation', k('p'), 'ptr', { ttlSeconds: 600 })) === 'unchanged');
    const pTtl2 = await store.expiresIn(k('p'));
    check('setRawIfReservation: unchanged keeps the expiry', pTtl2 <= 60, `${pTtl2}s`);
    check('setRawIfReservation: collision writes nothing', (await store.setRawIfReservation(k('dedup'), 'reservation', k('p'), 'different', { ttlSeconds: 60 })) === 'collision' && (await store.getRaw(k('p'))) === 'ptr');

    /* 5 */
    await store.add(k('count'), 1, { ttlSeconds: 100 });
    await sleep(2100);
    await store.add(k('count'), 1, { ttlSeconds: 100 });
    const cTtl = await store.expiresIn(k('count'));
    check('add sets its expiry on the first increment only', cTtl > 90 && cTtl <= 98, `${cTtl}s`);
    remember(k('count'), String(await store.readNumber(k('count'))));

    /* 6 */
    await store.setRaw(k('short'), 'brief', { ttlSeconds: 2 });
    await sleep(3100);
    check('a key expires on time', (await store.getRaw(k('short'))) === null);
    check('compareAndSet fails once the key has expired', !(await store.compareAndSet(k('short'), 'brief', 'late', { ttlSeconds: 60 })) && (await store.getRaw(k('short'))) === null);

    /* 7 */
    await store.setRaw(k('race'), 'start', { ttlSeconds: 120 });
    const n = 12;
    const wins = (await Promise.all(Array.from({ length: n }, (_, i) => store.compareAndSet(k('race'), 'start', `winner-${i}`, { ttlSeconds: 120 })))).filter(Boolean).length;
    check(`${n} concurrent compareAndSet calls: exactly one wins`, wins === 1, `${wins} won`);
    const final = await store.getRaw(k('race'));
    if (final) remember(k('race'), final);
  } catch (err) {
    check('the probe ran to the end', false, err.message);
  } finally {
    for (const o of owned) await store.compareAndDelete(o.key, o.raw).catch(() => {});
  }

  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed} passed, ${failed} failed`);
  if (failed) {
    console.log('Intake must stay off on this store.');
    process.exit(1);
  }
  console.log(`\nINTAKE_STORE_PROBE_FINGERPRINT=${store.fingerprint()}`);
  console.log('Set it in the deployment only with INTAKE_CLIENT_IP_HEADER confirmed through the production request path, and INTAKE_GLOBAL_DAILY_CAP.');
}

main();
