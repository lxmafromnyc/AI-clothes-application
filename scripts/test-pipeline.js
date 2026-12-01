#!/usr/bin/env node
/* =========================================================
   Fynd — product pipeline test

   Exercises the whole server side of a search without touching the
   network: interpreted intent -> adapter query -> provider response ->
   verification gate -> the JSON the browser receives.

   The provider's HTTP call is stubbed with a payload in the shape the
   OpenWeb Ninja Real-Time Product Search API documents, so what is being
   tested is FindWear's handling of it — the mapping, the gate, and the
   rules about which links and which missing fields are unacceptable.

   A live check of the real response shape is a separate script:
     OPENWEBNINJA_API_KEY=... node scripts/probe-openwebninja.js

   Usage: node scripts/test-pipeline.js
   ========================================================= */

'use strict';

/* OpenWeb Ninja counts as configured only on a subscription marked
   active; these tests stand it in, so they mark it so */
process.env.OPENWEBNINJA_SUBSCRIPTION = 'active';

const assert = require('assert');
const provider = require('../api/_providers/openwebninja');
const { verifyAll, linkFault, toHttpsUrl } = require('../api/_providers/product-source');
const cache = require('../api/_cache');

let passed = 0;
const failures = [];

/* Every test starts on an empty cache.

   Without this the suite would be testing itself: the fixtures reuse
   product ids and reuse `nikeIntent`, so a second test asking for `p1`
   would be answered by the first test's stub rather than its own, and a
   search whose lookups this file is counting would make none at all.
   What the cache does when it is warm is scripts/test-cache.js's
   subject; here it must never be. */
const fresh = () => cache.reset();

function test(name, fn) {
  try {
    fresh();
    fn();
    passed += 1;
    console.log(`  ok    ${name}`);
  } catch (err) {
    failures.push({ name, message: err && err.message });
    console.log(`  FAIL  ${name}\n        ${err && err.message}`);
  }
}

async function testAsync(name, fn) {
  try {
    fresh();
    await fn();
    passed += 1;
    console.log(`  ok    ${name}`);
  } catch (err) {
    failures.push({ name, message: err && err.message });
    console.log(`  FAIL  ${name}\n        ${err && err.message}`);
  }
}

/* ---------------------------------------------------------
   Fixtures, in the documented response shape
   --------------------------------------------------------- */

/* A search record in the shape a LIVE response returns: the commerce
   fields at the top level, and product_page_url pointing at Google. */
const product = (over) => Object.assign({
  product_id: 'p1',
  product_title: "Nike Men's Air Force 1 '07 Sneakers",
  price: '$87.97',
  store_name: 'nike.com',
  product_photos: ['https://img.example-cdn.com/nike/af1-white-1.jpg'],
  product_page_url: 'https://www.google.com/search?q=nike+air+force+1&tbm=shop',
  product_attributes: { Brand: 'Nike', Material: 'Leather' }
}, over);

/* The older shape, with an embedded offer carrying a real retailer link.
   Both have been observed, so both are covered. */
const productWithInlineOffer = (over) => Object.assign({
  product_id: 'p2',
  product_title: 'Champion Reverse Weave Oversized Hoodie, Black',
  product_photos: ['https://img.example-cdn.com/champion/hoodie-black-1.jpg'],
  product_page_url: 'https://www.google.com/shopping/product/111',
  product_attributes: { Brand: 'Champion' },
  offer: {
    store_name: 'Nordstrom',
    price: '$68.00',
    offer_page_url: 'https://www.nordstrom.com/s/reverse-weave-hoodie/7654321'
  }
}, over);

/* One page of /product-offers for a product_id. */
const offersPayload = (offers) => ({ status: 'OK', request_id: 'req-offers', data: offers });

const offer = (store, price, url) => ({ store_name: store, price, offer_page_url: url, product_condition: 'NEW' });

const envelope = (products) => ({ status: 'OK', request_id: 'req-1', data: products });

/* ---------------------------------------------------------
   1. Intent -> query
   --------------------------------------------------------- */

console.log('\nattachment rules');

const A = require('../assets/attachments.js');
const { shapeAttachments } = require('../api/search');

const fileOf = (name, type, size, modified) => ({ name, type, size: size || 1024, lastModified: modified || 1 });

test('takes the image types a shopper actually has', () => {
  ['photo.jpg', 'photo.jpeg', 'shot.png', 'pic.webp', 'anim.gif']
    .forEach((name) => assert.ok(A.isImage(fileOf(name, 'image/' + name.split('.').pop().replace('jpg', 'jpeg'))), name));
});

test('takes documents, and does not call them images', () => {
  const pdf = fileOf('receipt.pdf', 'application/pdf');
  assert.ok(A.isDocument(pdf));
  assert.ok(!A.isImage(pdf), 'a PDF must never be previewed as a picture');
});

test('falls back to the extension when the browser gives no type', () => {
  assert.strictEqual(A.typeOf(fileOf('from-phone.HEIC', '')), 'image/heic');
  assert.strictEqual(A.typeOf(fileOf('notes.pdf', '')), 'application/pdf');
});

test('refuses a type FindWear does not take', () => {
  const bad = fileOf('malware.exe', 'application/x-msdownload');
  assert.ok(/does not take/.test(A.reject(bad, [])), A.reject(bad, []));
  assert.ok(/does not take/.test(A.reject(fileOf('clip.mp4', 'video/mp4'), [])));
  assert.ok(/does not take/.test(A.reject(fileOf('archive.zip', 'application/zip'), [])));
});

test('refuses a file over the per-file limit', () => {
  const huge = fileOf('huge.png', 'image/png', A.MAX_FILE_BYTES + 1);
  assert.ok(/limit is .* per file/.test(A.reject(huge, [])), A.reject(huge, []));
  assert.strictEqual(A.reject(fileOf('ok.png', 'image/png', A.MAX_FILE_BYTES), []), null, 'exactly the limit is fine');
});

test('refuses more than the file count allows', () => {
  const existing = Array.from({ length: A.MAX_FILES }, (_, i) => fileOf(`f${i}.png`, 'image/png'));
  assert.ok(/up to 8 files/.test(A.reject(fileOf('one-more.png', 'image/png'), existing)));
});

test('refuses a batch that busts the total, counting cumulatively', () => {
  const big = () => fileOf(Math.random() + '.png', 'image/png', 9 * 1024 * 1024);
  const batch = Array.from({ length: 6 }, big);
  const { kept, errors } = A.sift(batch, []);
  assert.ok(kept.length < batch.length, 'some must be refused');
  assert.ok(errors.some((e) => /altogether/.test(e)), errors.join(' | '));
  assert.ok(kept.reduce((n, f) => n + f.size, 0) <= A.MAX_TOTAL_BYTES);
});

test('the same file dropped twice is attached once', () => {
  const file = fileOf('same.png', 'image/png');
  const first = A.sift([file], []);
  const second = A.sift([file], first.kept);
  assert.strictEqual(first.kept.length, 1);
  assert.strictEqual(second.kept.length, 0, 'no duplicate');
  assert.strictEqual(second.errors.length, 0, 'and no complaint about it either');
});

test('a mixed batch keeps the good and reports the bad', () => {
  const { kept, errors } = A.sift([
    fileOf('good.png', 'image/png'),
    fileOf('bad.exe', 'application/x-msdownload'),
    fileOf('good.pdf', 'application/pdf')
  ], []);
  assert.strictEqual(kept.length, 2);
  assert.strictEqual(errors.length, 1);
});

test('labels a document by its type rather than guessing a picture', () => {
  assert.strictEqual(A.labelFor(fileOf('a.pdf', 'application/pdf')), 'PDF');
  assert.strictEqual(A.labelFor(fileOf('a.png', 'image/png')), 'PNG');
  assert.strictEqual(A.labelFor(fileOf('a.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')), 'DOCX');
});

test('the manifest carries names, types and sizes — and no content', () => {
  const m = A.manifest([fileOf('photo.jpg', 'image/jpeg', 2048), fileOf('spec.pdf', 'application/pdf', 4096)]);
  assert.deepStrictEqual(m, [
    { name: 'photo.jpg', type: 'image/jpeg', size: 2048, kind: 'image' },
    { name: 'spec.pdf', type: 'application/pdf', size: 4096, kind: 'document' }
  ]);
  const serialised = JSON.stringify(m);
  assert.ok(!/data:|base64|content|bytes/i.test(serialised), 'no file content may be in the manifest');
});

test('the server shapes the manifest and refuses anything else in it', () => {
  const shaped = shapeAttachments([
    { name: 'photo.jpg', type: 'image/jpeg', size: 2048, kind: 'image', content: 'data:image/jpeg;base64,AAAA' },
    { name: '', type: 'image/png', size: 1 },
    'not an object',
    { name: 'doc.pdf', type: 'application/pdf', size: -5, kind: 'nonsense' }
  ]);
  assert.strictEqual(shaped.length, 2, 'the nameless and the non-object are dropped');
  assert.ok(!('content' in shaped[0]), 'a smuggled payload is not carried through');
  assert.strictEqual(shaped[1].size, 0, 'a negative size is normalised');
  assert.strictEqual(shaped[1].kind, 'document', 'an unknown kind falls back');
});

test('the server caps how many attachments it will consider', () => {
  const many = Array.from({ length: 50 }, (_, i) => ({ name: `f${i}.png`, type: 'image/png', size: 1 }));
  assert.ok(shapeAttachments(many).length <= 8);
});

test('sizes read the way a person would say them', () => {
  assert.strictEqual(A.formatSize(512), '512 B');
  assert.strictEqual(A.formatSize(2048), '2 KB');
  assert.strictEqual(A.formatSize(1024 * 1024 * 2.5), '2.5 MB');
});

console.log('\nconfiguration reporting');

const { envReport, stateOf, REPORTED } = require('../api/_env-report');

const SECRET = 'sk-proj-DO-NOT-LOG-abcdef0123456789';

const withReported = (env, fn) => {
  const saved = {};
  REPORTED.forEach((k) => { saved[k] = process.env[k]; delete process.env[k]; });
  Object.assign(process.env, env);
  try { return fn(); }
  finally { REPORTED.forEach((k) => { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }); }
};

test('reports the three states the 503 needs told apart', () => {
  withReported({ OPENAI_API_KEY: SECRET, OPENWEBNINJA_API_KEY: '', VERCEL_ENV: 'production' }, () => {
    assert.strictEqual(stateOf('OPENAI_API_KEY'), 'present');
    assert.strictEqual(stateOf('OPENWEBNINJA_API_KEY'), 'empty', 'a blank value looks configured in a dashboard');
    assert.strictEqual(stateOf('ALLOWED_ORIGIN'), 'absent');
    assert.strictEqual(stateOf('VERCEL_ENV'), 'present');
  });
});

test('the report never contains a value, however hostile', () => {
  const hostile = [SECRET, 'a'.repeat(200), 'present', 'absent', 'OPENAI_API_KEY=leaked', '\n\nOPENAI_API_KEY=leaked'];
  hostile.forEach((value) => {
    withReported({ OPENAI_API_KEY: value, OPENWEBNINJA_API_KEY: value, ALLOWED_ORIGIN: value, VERCEL_ENV: value }, () => {
      const report = envReport();
      assert.ok(!report.includes(SECRET), 'a key must never appear');
      assert.ok(!report.includes('leaked'), 'a crafted value must not forge a field');
      assert.ok(!report.includes('aaaa'), 'no value fragment may appear');
      /* the only strings it may emit are the fixed names and three words */
      report.split(' ').forEach((pair) => {
        const [name, state] = pair.split('=');
        assert.ok(REPORTED.includes(name), `unexpected name ${name}`);
        assert.ok(['present', 'empty', 'absent'].includes(state), `unexpected state ${state}`);
      });
    });
  });
});

test('the report cannot reveal a value length', () => {
  const short = withReported({ OPENAI_API_KEY: 'x' }, envReport);
  const long = withReported({ OPENAI_API_KEY: 'x'.repeat(500) }, envReport);
  assert.strictEqual(short, long, 'a short and a long key must be indistinguishable');
});

/* The list is pinned rather than merely non-empty. Every name on it is
   a variable whose STATE this deployment is willing to put in a log, and
   adding one should be a decision somebody made on purpose — so a name
   arriving without this test being updated fails the build. */
test('only the named variables are ever reported', () => {
  assert.deepStrictEqual(REPORTED, [
    'OPENAI_API_KEY', 'OPENWEBNINJA_API_KEY', 'OPENWEBNINJA_SUBSCRIPTION', 'ALLOWED_ORIGIN', 'VERCEL_ENV',
    /* added on purpose: a 503 from /api/interpret on a deployment that
       is testing an alternative interpreter is one of these two, and
       their states say which. Neither value can be printed. */
    'AI_PROVIDER', 'GEMINI_API_KEY',
    'STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET', 'STRIPE_PRICE_PRO', 'STRIPE_PRICE_MAX',
    'AUTH_SECRET', 'KV_REST_API_URL', 'KV_REST_API_TOKEN',
    'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET',
    'RESEND_API_KEY', 'POSTMARK_SERVER_TOKEN', 'EMAIL_FROM'
  ]);
});

console.log('\nthe shape of the deployment');

/* Vercel turns every file under api/ into its own Serverless Function,
   except the ones whose path carries an underscore-prefixed segment —
   and the Hobby plan will not deploy more than twelve of them.

   That is why the product-source adapters live in api/_providers/. They
   are helper modules, not endpoints: exporting an object rather than a
   handler, they were three functions that could never answer a request,
   and they took three of the twelve slots. A deployment failed on
   exactly this once, at thirteen.

   This test is here so the next helper file dropped into api/ fails
   locally rather than at deploy time. */
const VERCEL_FUNCTION_LIMIT = 12;

const routedFunctions = () => {
  const walk = (dir) => require('fs').readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name.startsWith('_')) return [];
    const full = require('path').join(dir, entry.name);
    if (entry.isDirectory()) return walk(full);
    return entry.name.endsWith('.js') ? [full] : [];
  });
  return walk(require('path').join(__dirname, '..', 'api'));
};

test('every file api/ deploys as a function is actually an endpoint', () => {
  routedFunctions().forEach((file) => {
    const exported = require(file);
    assert.strictEqual(typeof exported, 'function',
      `${require('path').relative(process.cwd(), file)} is deployed as a Serverless Function but does not export a handler. ` +
      'A helper module belongs in an underscore-prefixed path, where Vercel will not route it.');
  });
});

test('the deployment stays inside the Serverless Function limit', () => {
  const routed = routedFunctions();
  assert.ok(routed.length <= VERCEL_FUNCTION_LIMIT,
    `${routed.length} routed functions, and the limit is ${VERCEL_FUNCTION_LIMIT}:\n  ` +
    routed.map((f) => require('path').relative(process.cwd(), f)).join('\n  '));
});

console.log('\ncross-origin access control');

const { isAllowed, configuredOrigins, handledPreflight } = require('../api/_cors');

const withEnv = (env, fn) => {
  const keys = ['ALLOWED_ORIGIN', 'VERCEL_PROJECT_PRODUCTION_URL', 'VERCEL_BRANCH_URL', 'VERCEL_URL'];
  const saved = {};
  keys.forEach((k) => { saved[k] = process.env[k]; delete process.env[k]; });
  Object.assign(process.env, env);
  try { return fn(); }
  finally { keys.forEach((k) => { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }); }
};

const reqFrom = (origin, host) => ({ headers: Object.assign({}, origin ? { origin } : {}, host ? { host } : {}) });

test('the published site is allowed with no environment variables at all', () => {
  withEnv({}, () => {
    const origin = 'https://lxmafromnyc.github.io';
    assert.ok(isAllowed(reqFrom(origin), origin),
      'the site must never be locked out of its own API by a missing env var');
  });
});

test('ALLOWED_ORIGIN adds to the built-in list and cannot remove from it', () => {
  withEnv({ ALLOWED_ORIGIN: 'https://somewhere.else' }, () => {
    assert.ok(isAllowed(reqFrom('https://lxmafromnyc.github.io'), 'https://lxmafromnyc.github.io'));
    assert.ok(isAllowed(reqFrom('https://somewhere.else'), 'https://somewhere.else'));
  });
});

test('building the site origin in does not widen the allowlist', () => {
  withEnv({}, () => {
    ['https://evil.example.com', 'https://lxmafromnyc.github.io.evil.com', 'https://notlxmafromnyc.github.io']
      .forEach((origin) => assert.ok(!isAllowed(reqFrom(origin), origin), `${origin} must stay refused`));
  });
});

test('an origin named in ALLOWED_ORIGIN is allowed', () => {
  withEnv({ ALLOWED_ORIGIN: 'https://lxmafromnyc.github.io' }, () => {
    assert.ok(isAllowed(reqFrom('https://lxmafromnyc.github.io'), 'https://lxmafromnyc.github.io'));
  });
});

test('ALLOWED_ORIGIN accepts a comma-separated list', () => {
  withEnv({ ALLOWED_ORIGIN: 'https://a.example, https://b.example' }, () => {
    assert.ok(isAllowed(reqFrom('https://a.example'), 'https://a.example'));
    assert.ok(isAllowed(reqFrom('https://b.example'), 'https://b.example'));
    assert.ok(!isAllowed(reqFrom('https://c.example'), 'https://c.example'));
  });
});

test('a trailing slash in the configured value is tolerated', () => {
  withEnv({ ALLOWED_ORIGIN: 'https://lxmafromnyc.github.io/' }, () => {
    assert.ok(isAllowed(reqFrom('https://lxmafromnyc.github.io'), 'https://lxmafromnyc.github.io'),
      'the pasted-URL slash must not break the match');
  });
});

test("the deployment's own Vercel origins are allowed without configuration", () => {
  withEnv({ VERCEL_PROJECT_PRODUCTION_URL: 'ai-clothes-application.vercel.app', VERCEL_URL: 'ai-clothes-application-abc.vercel.app' }, () => {
    assert.ok(isAllowed(reqFrom('https://ai-clothes-application.vercel.app'), 'https://ai-clothes-application.vercel.app'));
    assert.ok(isAllowed(reqFrom('https://ai-clothes-application-abc.vercel.app'), 'https://ai-clothes-application-abc.vercel.app'));
  });
});

test('a page on the same host as the function is allowed with no configuration at all', () => {
  withEnv({}, () => {
    assert.ok(isAllowed(reqFrom('https://anything.example', 'anything.example'), 'https://anything.example'));
    assert.ok(!configuredOrigins().has('https://anything.example'),
      'the Host match allows it, not the configured list');
  });
});

[
  ['another site', 'https://evil.example.com'],
  ['a different Vercel app', 'https://somebody-else.vercel.app'],
  ['a file:// page', 'null'],
  ['http where https is allowed', 'http://lxmafromnyc.github.io'],
  ['an origin carrying a trailing slash', 'https://lxmafromnyc.github.io/']
].forEach(([label, origin]) => {
  test(`rejects ${label}`, () => {
    withEnv({ ALLOWED_ORIGIN: 'https://lxmafromnyc.github.io' }, () => {
      assert.ok(!isAllowed(reqFrom(origin), origin));
    });
  });
});

test('no wildcard: nothing is allowed just for being on vercel.app', () => {
  withEnv({ VERCEL_PROJECT_PRODUCTION_URL: 'ai-clothes-application.vercel.app' }, () => {
    assert.ok(!isAllowed(reqFrom('https://attacker.vercel.app'), 'https://attacker.vercel.app'));
  });
});

const fakeCorsRes = () => {
  const res = { statusCode: null, headers: {}, body: null };
  res.setHeader = (k, v) => { res.headers[k.toLowerCase()] = v; };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  res.end = () => res;
  return res;
};

test('a rejected preflight answers 403, never a headerless 204', () => {
  withEnv({ ALLOWED_ORIGIN: 'https://lxmafromnyc.github.io' }, () => {
    const res = fakeCorsRes();
    const stop = handledPreflight(Object.assign(reqFrom('https://evil.example.com'), { method: 'OPTIONS' }), res);
    assert.strictEqual(stop, true);
    assert.strictEqual(res.statusCode, 403, 'a 204 here would read as success in the log');
    assert.strictEqual(res.headers['access-control-allow-origin'], undefined);
  });
});

test('an accepted preflight answers 204 and echoes the caller, with Vary', () => {
  withEnv({ ALLOWED_ORIGIN: 'https://lxmafromnyc.github.io' }, () => {
    const res = fakeCorsRes();
    handledPreflight(Object.assign(reqFrom('https://lxmafromnyc.github.io'), { method: 'OPTIONS' }), res);
    assert.strictEqual(res.statusCode, 204);
    assert.strictEqual(res.headers['access-control-allow-origin'], 'https://lxmafromnyc.github.io');
    assert.strictEqual(res.headers['vary'], 'Origin');
    assert.ok(/POST/.test(res.headers['access-control-allow-methods']));
    assert.ok(/Content-Type/i.test(res.headers['access-control-allow-headers']));
  });
});

/* What Chrome sends before a signed-in POST from the Pages site to
   Vercel: the JSON body's Content-Type and the CSRF header. A preflight
   answer missing either is a refusal the server never hears about. */
const signedInPreflight = (origin) => ({
  method: 'OPTIONS',
  headers: {
    host: 'ai-clothes-application.vercel.app',
    origin,
    'access-control-request-method': 'POST',
    'access-control-request-headers': 'content-type,x-fynd-csrf'
  }
});

const allowedHeaders = (res) => String(res.headers['access-control-allow-headers'] || '')
  .split(',').map((h) => h.trim().toLowerCase()).filter(Boolean);

test("an allowed origin's preflight lets the CSRF header through, so signed-in POSTs work cross-origin", () => {
  withEnv({}, () => {
    const req = signedInPreflight('https://lxmafromnyc.github.io');
    const res = fakeCorsRes();
    assert.strictEqual(handledPreflight(req, res), true);
    assert.strictEqual(res.statusCode, 204);
    const allowed = allowedHeaders(res);
    req.headers['access-control-request-headers'].split(',').forEach((h) => assert.ok(allowed.includes(h),
      `the browser asked to send ${h} and was answered "${res.headers['access-control-allow-headers']}" — ` +
      'logout, checkout and the billing portal would be blocked from the Pages site'));
    assert.ok(allowed.includes(require('../api/_auth').CSRF_HEADER.toLowerCase()),
      'the header _auth.js checks must be the one the preflight allows');
  });
});

test('a disallowed origin asking to send the CSRF header still gets 403 and no CORS headers', () => {
  withEnv({}, () => {
    const res = fakeCorsRes();
    assert.strictEqual(handledPreflight(signedInPreflight('https://evil.example.com'), res), true);
    assert.strictEqual(res.statusCode, 403);
    assert.strictEqual(res.headers['access-control-allow-origin'], undefined);
    assert.strictEqual(res.headers['access-control-allow-headers'], undefined);
    assert.strictEqual(res.headers['access-control-allow-credentials'], undefined);
  });
});

test('every header assets/account.js sets on a request is one the preflight allows', () => {
  withEnv({}, () => {
    const source = require('fs').readFileSync(require('path').join(__dirname, '..', 'assets', 'account.js'), 'utf8');
    const sent = [...source.matchAll(/headers\[\s*['"]([^'"]+)['"]\s*\]\s*=/g)].map((m) => m[1].toLowerCase());
    assert.ok(sent.length, "found no headers['…'] = assignment in assets/account.js — this test needs updating");
    const res = fakeCorsRes();
    handledPreflight(signedInPreflight('https://lxmafromnyc.github.io'), res);
    const allowed = allowedHeaders(res);
    sent.forEach((h) => assert.ok(allowed.includes(h), `assets/account.js sends ${h}, which the preflight does not allow`));
  });
});

test('the allowed headers are a fixed list, never an echo of what a preflight asks for', () => {
  withEnv({}, () => {
    const req = signedInPreflight('https://lxmafromnyc.github.io');
    req.headers['access-control-request-headers'] = 'content-type,x-fynd-csrf,authorization,cookie,x-anything';
    const res = fakeCorsRes();
    handledPreflight(req, res);
    assert.deepStrictEqual(allowedHeaders(res), ['content-type', 'x-fynd-csrf'],
      'a header is allowed because our pages send it, not because a caller asked');
    assert.strictEqual(res.headers['access-control-allow-origin'], 'https://lxmafromnyc.github.io', 'one named origin, never *');
  });
});

test('a request with no Origin is left alone, so curl still works', () => {
  withEnv({}, () => {
    const res = fakeCorsRes();
    const stop = handledPreflight({ headers: {}, method: 'POST' }, res);
    assert.strictEqual(stop, false, 'it must fall through to the handler');
    assert.strictEqual(res.headers['access-control-allow-origin'], undefined);
  });
});

console.log('\nprovider selection');

const { getProvider, DEFAULT_SOURCE } = require('../api/_providers/product-source');

const selectWith = (env) => {
  const saved = {};
  ['PRODUCT_SOURCE', 'OPENWEBNINJA_API_KEY', 'ETSY_API_KEY'].forEach((k) => { saved[k] = process.env[k]; delete process.env[k]; });
  Object.assign(process.env, env);
  try { return getProvider(); }
  finally {
    ['PRODUCT_SOURCE', 'OPENWEBNINJA_API_KEY', 'ETSY_API_KEY'].forEach((k) => {
      if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
    });
  }
};

test('the key alone is enough to go live — PRODUCT_SOURCE is optional', () => {
  assert.strictEqual(selectWith({ OPENWEBNINJA_API_KEY: 'k' }).name, 'openwebninja');
});

test('naming the default explicitly selects the same provider', () => {
  assert.strictEqual(selectWith({ PRODUCT_SOURCE: 'openwebninja', OPENWEBNINJA_API_KEY: 'k' }).name, 'openwebninja');
});

test('no key and no setting selects nothing, so /api/search answers 503', () => {
  const p = selectWith({});
  assert.strictEqual(p.name, 'none');
  assert.strictEqual(p.configured(), false);
});

test('Etsy is never selected unless it is asked for by name', () => {
  assert.notStrictEqual(selectWith({ ETSY_API_KEY: 'k' }).name, 'etsy');
  assert.strictEqual(selectWith({ PRODUCT_SOURCE: 'etsy', ETSY_API_KEY: 'k' }).name, 'etsy');
});

test('a misspelt PRODUCT_SOURCE selects nothing rather than silently defaulting', () => {
  assert.strictEqual(selectWith({ PRODUCT_SOURCE: 'openwebninjaa', OPENWEBNINJA_API_KEY: 'k' }).name, 'none');
});

test('the default source is the OpenWeb Ninja adapter', () => {
  assert.strictEqual(DEFAULT_SOURCE, 'openwebninja');
});

console.log('\nintent -> search query');

/* what /api/interpret produces for "black oversized Nike hoodie under $80" */
const nikeIntent = {
  categories: ['hoodie'], colors: ['black'], occasions: [], fits: ['oversized'],
  brands: ['Nike'], styles: [], keywords: ['hoodie', 'black'],
  maxPrice: 80, minPrice: null, season: null, gender: null
};

test('reads as a shopper would type it', () => {
  assert.strictEqual(provider.queryFrom(nikeIntent), 'black oversized nike hoodie');
});

test('duplicate keywords do not repeat in the query', () => {
  assert.strictEqual((provider.queryFrom(nikeIntent).match(/hoodie/g) || []).length, 1);
});

test('gender leads the phrase when the request stated one', () => {
  assert.strictEqual(
    provider.queryFrom({ gender: 'women', colors: ['black'], categories: ['hoodie'] }),
    'women black hoodie'
  );
});

test('season is left out of the query', () => {
  assert.strictEqual(provider.queryFrom({ categories: ['coat'], season: 'fall' }), 'coat');
});

test('an empty intent produces an empty query, not an invented one', () => {
  assert.strictEqual(provider.queryFrom({}), '');
});

/* ---------------------------------------------------------
   2. Mapping one product
   --------------------------------------------------------- */

console.log('\nproduct -> record');

test('maps the live top-level fields', () => {
  const r = provider.toRecord(product());
  assert.strictEqual(r.title, "Nike Men's Air Force 1 '07 Sneakers");
  assert.strictEqual(r.imageUrl, 'https://img.example-cdn.com/nike/af1-white-1.jpg');
  assert.strictEqual(r.brand, 'Nike');
});

test('a Google product_page_url yields NO product URL, price or retailer', () => {
  const r = provider.toRecord(product());
  assert.strictEqual(r.productUrl, undefined, 'Google is never the retailer page');
  assert.strictEqual(r.price, undefined, 'price without a link to it is not shown');
  assert.strictEqual(r.retailer, undefined);
  assert.ok(!JSON.stringify(r).includes('google.'), 'no Google URL may survive into a record');
});

test('no URL is ever built out of the store domain', () => {
  const r = provider.toRecord(product());
  assert.ok(!JSON.stringify(r).includes('nike.com/'), 'a domain is not a product page');
});

[
  ['a Google search URL', 'https://www.google.com/search?q=nike&tbm=shop'],
  ['a Google Shopping product page', 'https://www.google.com/shopping/product/111'],
  ['a Google country domain', 'https://www.google.co.uk/shopping/product/111'],
  ['googleusercontent', 'https://lh3.googleusercontent.com/thing'],
  ['not a URL at all', 'nike.com'],
  ['a javascript: URL', 'javascript:alert(1)']
].forEach(([label, url]) => {
  test(`looksDirect refuses ${label}`, () => {
    assert.strictEqual(provider.looksDirect(url), null);
  });
});

test('looksDirect accepts a real retailer URL', () => {
  assert.strictEqual(provider.looksDirect('https://www.nike.com/t/air-force-1-07-shoe/CW2288-111'),
    'https://www.nike.com/t/air-force-1-07-shoe/CW2288-111');
});

test('an inline offer with a real link is used without a second call', () => {
  const r = provider.toRecord(productWithInlineOffer());
  assert.strictEqual(r.productUrl, 'https://www.nordstrom.com/s/reverse-weave-hoodie/7654321');
  assert.strictEqual(r.price, 68);
  assert.strictEqual(r.retailer, 'Nordstrom');
});

test('reads brand out of product_attributes', () => {
  assert.strictEqual(provider.brandFrom(product()), 'Nike');
});

test('omits brand rather than borrowing the store domain', () => {
  const r = provider.toRecord(product({ product_attributes: {} }));
  assert.strictEqual(r.brand, undefined);
});

test('parses live price strings', () => {
  assert.strictEqual(provider.toPrice('$87.97'), 87.97);
  assert.strictEqual(provider.toPrice('$1,299.00'), 1299);
  assert.strictEqual(provider.toPrice('Out of stock'), null);
});

test('takes the first usable photo, and none at all when there are none', () => {
  assert.strictEqual(provider.imageFrom({ product_photos: [] }), null);
  assert.strictEqual(provider.imageFrom({ product_photos: ['', 'https://a/b.jpg'] }), 'https://a/b.jpg');
});

console.log('\nproduct photos');

/* The photo a shopper sees is the source's own, unchanged, and it is
   held to one extra rule the link is not held to: https. The pages are
   served over https, where a browser refuses an http image before it
   makes a request, so an http photo is not a photo that might fail. */

const PHOTO = 'https://img.example-cdn.com/nike/af1-white-1.jpg?w=800';

/* the same gate the section below uses, named here because these tests
   run as they are declared and that one is not defined yet */
const photoGate = (records) => verifyAll(records, { retailer: provider.defaultRetailer });

test("product_photos[0] is the photo, exactly as the source spelled it", () => {
  const record = provider.toRecord(product({ product_photos: [PHOTO, 'https://img.example-cdn.com/nike/af1-white-2.jpg'] }));
  assert.strictEqual(record.imageUrl, PHOTO, 'the adapter must not rewrite it');

  const { products } = photoGate([provider.toRecord(productWithInlineOffer({ product_photos: [PHOTO] }))]);
  assert.strictEqual(products.length, 1);
  assert.strictEqual(products[0].imageUrl, PHOTO, 'and neither may the gate');
});

/* Every field the adapter is willing to read a photo out of, one at a
   time, so a source using any of these shapes is not silently dropped. */
[
  ['product_photos', { product_photos: [PHOTO] }],
  ['productPhotos', { productPhotos: [PHOTO] }],
  ['photos', { photos: [PHOTO] }],
  ['images', { images: [PHOTO] }],
  ['product_images', { product_images: [PHOTO] }],
  ['a list of objects', { product_photos: [{ url: PHOTO }] }],
  ['a list of objects keyed link', { product_photos: [{ link: PHOTO }] }],
  ['product_photo', { product_photo: PHOTO }],
  ['productPhoto', { productPhoto: PHOTO }],
  ['product_image', { product_image: PHOTO }],
  ['thumbnail', { thumbnail: PHOTO }],
  ['image', { image: PHOTO }],
  ['image_url', { image_url: PHOTO }]
].forEach(([label, shape]) => {
  test(`reads the photo out of ${label}`, () => {
    const raw = Object.assign({ product_photos: [] }, shape);
    assert.strictEqual(provider.imageFrom(raw), PHOTO);
  });
});

test('the list is preferred over the single field, in the source\'s own order', () => {
  assert.strictEqual(provider.imageFrom({ product_photos: [PHOTO], thumbnail: 'https://other/x.jpg' }), PHOTO);
});

test('an http photo is refused, and an https one is kept', () => {
  assert.strictEqual(toHttpsUrl('http://img.example-cdn.com/a.jpg'), null);
  assert.strictEqual(toHttpsUrl(PHOTO), PHOTO);
  assert.strictEqual(toHttpsUrl('//img.example-cdn.com/a.jpg'), null, 'protocol-relative is not absolute');
  assert.strictEqual(toHttpsUrl('/photos/a.jpg'), null, 'a path is not a URL');
  assert.strictEqual(toHttpsUrl('javascript:alert(1)'), null);
  assert.strictEqual(toHttpsUrl(''), null);
});

test('a record whose only photo is http is rejected, and says so', () => {
  const { products, rejected } = photoGate([provider.toRecord(productWithInlineOffer({
    product_photos: ['http://img.example-cdn.com/champion/hoodie-black-1.jpg']
  }))]);
  assert.strictEqual(products.length, 0, 'a photo no browser will load is no photo');
  assert.strictEqual(rejected['image-url-not-https'], 1, JSON.stringify(rejected));
});

test('a record with no photo at all is rejected as missing, not as insecure', () => {
  const { products, rejected } = photoGate([provider.toRecord(productWithInlineOffer({ product_photos: [] }))]);
  assert.strictEqual(products.length, 0);
  assert.strictEqual(rejected['missing-image-url'], 1, JSON.stringify(rejected));
});

test('an https photo further down the list saves a product an http first entry would have lost', () => {
  const second = 'https://img.example-cdn.com/champion/hoodie-black-2.jpg';
  const { products, rejected } = photoGate([provider.toRecord(productWithInlineOffer({
    product_photos: ['http://img.example-cdn.com/champion/hoodie-black-1.jpg', second]
  }))]);
  assert.deepStrictEqual(rejected, {});
  assert.strictEqual(products.length, 1);
  assert.strictEqual(products[0].imageUrl, second);
});

/* The probe is what answers "does this URL actually return a picture",
   so the parts of it that read a response are held to the same standard
   as the pipeline: it must name a URL without quoting one. */
const probe = require('./probe-openwebninja');

test('the probe names a photo host and scheme, and never a query value', () => {
  const seen = probe.describeUrl('https://cdn.example.com/p/1.jpg?X-Amz-Signature=deadbeef&X-Amz-Expires=300');
  assert.ok(seen.safe.includes('https://cdn.example.com'), seen.safe);
  assert.ok(seen.safe.includes('X-Amz-Signature'), 'the key NAME is useful');
  assert.ok(!seen.safe.includes('deadbeef'), 'the key VALUE is a credential and must never be printed');
  assert.ok(!seen.safe.includes('/p/1.jpg'), 'the path is measured, not quoted');
});

test('the probe flags a signed or expiring photo URL', () => {
  assert.strictEqual(probe.describeUrl('https://cdn.example.com/p/1.jpg?sig=x&expires=1').signed, 'sig, expires');
  assert.strictEqual(probe.describeUrl('https://encrypted-tbn0.gstatic.com/images?q=tbn:ABC').signed, null);
});

test('the probe reports an http photo as not https', () => {
  assert.strictEqual(probe.describeUrl('http://cdn.example.com/p/1.jpg').https, false);
  assert.strictEqual(probe.describeUrl('https://cdn.example.com/p/1.jpg').https, true);
});

test('the probe lists every photo field, in the order the adapter reads them', () => {
  const found = probe.photoCandidates({
    product_photos: ['https://a/1.jpg', { url: 'https://a/2.jpg' }],
    thumbnail: 'https://a/3.jpg'
  });
  assert.deepStrictEqual(found.map((c) => c.field), ['product_photos[0]', 'product_photos[1].url', 'thumbnail']);
  assert.deepStrictEqual(found.map((c) => c.url), ['https://a/1.jpg', 'https://a/2.jpg', 'https://a/3.jpg']);
});

test('no photo is invented for a product that has none', () => {
  const record = provider.toRecord(productWithInlineOffer({ product_photos: [] }));
  assert.ok(!('imageUrl' in record), 'the field must be absent, not filled in from anywhere');
});

console.log('\noffer resolution');

test('pickOffer prefers the store the search result named', () => {
  const chosen = provider.pickOffer([
    offer('walmart.com', '$92.00', 'https://www.walmart.com/ip/af1/123'),
    offer('nike.com', '$87.97', 'https://www.nike.com/t/air-force-1-07-shoe/CW2288-111')
  ], 'nike.com');
  assert.strictEqual(chosen.retailer, 'nike.com');
  assert.strictEqual(chosen.productUrl, 'https://www.nike.com/t/air-force-1-07-shoe/CW2288-111');
  assert.strictEqual(chosen.price, 87.97, 'the price must be the one at the shop being linked to');
});

test('pickOffer falls back to the first seller with a usable link', () => {
  const chosen = provider.pickOffer([
    offer('somewhere.com', '$50.00', 'https://www.google.com/shopping/product/9'),
    offer('target.com', '$91.00', 'https://www.target.com/p/af1/-/A-123')
  ], 'nike.com');
  assert.strictEqual(chosen.retailer, 'target.com');
});

/* The link shapes live /product-offers answers carry since early October:
   every one of 30 seller links production read on 9 October failed to
   parse as an absolute address. Each is read by the Serper adapter's
   own rule for Google links, and refused unless a shop's own address
   comes out of it. */
[
  ['a link written relative to Google, forwarding to the shop', '/url?q=https%3A%2F%2Fwww.target.com%2Fp%2Faf1%2F-%2FA-123&sa=U', 'https://www.target.com/p/af1/-/A-123'],
  ['a protocol-relative link to the shop', '//www.target.com/p/af1/-/A-123', 'https://www.target.com/p/af1/-/A-123'],
  ['an absolute Google forwarder', 'https://www.google.com/url?url=https://www.target.com/p/af1/-/A-123', 'https://www.target.com/p/af1/-/A-123']
].forEach(([label, link, expected]) => {
  test(`a seller's ${label} gives the shop's own page, with that seller's price`, () => {
    const chosen = provider.pickOffer([offer('target.com', '$91.00', link)], 'target.com');
    assert.ok(chosen, `${link} gave no link`);
    assert.strictEqual(chosen.productUrl, expected);
    assert.strictEqual(chosen.price, 91, 'the price is the one on the offer the link came from');
    assert.strictEqual(chosen.retailer, 'target.com');
  });
});

[
  ['Google\'s own product page, written relative to it', '/shopping/product/123?prds=x'],
  ['a relative forwarder that forwards back to Google', '/url?q=https://www.google.com/search?q=af1'],
  ['a forwarder carrying something that is not an address', '/url?q=target.com/p/1'],
  ['a link with no scheme, which is not guessed at', 'www.target.com/p/af1/-/A-123'],
  ['a javascript: link', 'javascript:alert(1)'],
  ['a relative path that is not Google\'s forwarder', '/p/af1/-/A-123']
].forEach(([label, link]) => {
  test(`a seller's ${label} is still no link`, () => {
    assert.strictEqual(provider.pickOffer([offer('target.com', '$91.00', link)], 'target.com'), null);
  });
});

test('the diagnostics name a link\'s kind and field, never the link', () => {
  assert.deepStrictEqual(provider.linkKind({ offer_page_url: '/url?q=https://www.target.com/p/1' }), { kind: 'relative-google-forwarder', field: 'offer_page_url' });
  assert.deepStrictEqual(provider.linkKind({ link: '//www.target.com/p/1' }), { kind: 'protocol-relative-direct', field: 'link' });
  assert.deepStrictEqual(provider.linkKind({ offer_page_url: 'www.target.com/p/1' }), { kind: 'schemeless', field: 'offer_page_url' });
  assert.deepStrictEqual(provider.linkKind({ offer_page_url: '/shopping/product/1' }), { kind: 'relative-google', field: 'offer_page_url' });
  assert.deepStrictEqual(provider.linkKind({ price: '$1' }), { kind: 'missing', field: null });
});

test('pickOffer returns nothing when no seller has a real link', () => {
  assert.strictEqual(provider.pickOffer([
    offer('a.com', '$1.00', 'https://www.google.com/search?q=x'),
    offer('b.com', '$2.00', '')
  ], 'nike.com'), null);
});

test('price, retailer and link always come from ONE offer', () => {
  const chosen = provider.pickOffer([
    offer('target.com', '$91.00', 'https://www.target.com/p/af1/-/A-123'),
    offer('walmart.com', '$12.00', 'https://www.walmart.com/ip/af1/999')
  ], null);
  assert.strictEqual(chosen.retailer, 'target.com');
  assert.strictEqual(chosen.price, 91);
  assert.ok(chosen.productUrl.includes('target.com'), 'never the cheap price with the other shop\'s link');
});

console.log('\nimage and product URL belong to the same product');

test('each record keeps its own photo and its own link', () => {
  const batch = [
    product({ product_id: 'a', product_photos: ['https://img/a.jpg'], offer: { store_name: 'Target', price: '$40.00', offer_page_url: 'https://www.target.com/p/a/-/A-111' } }),
    product({ product_id: 'b', product_photos: ['https://img/b.jpg'], offer: { store_name: 'Walmart', price: '$45.00', offer_page_url: 'https://www.walmart.com/ip/b/222' } })
  ];
  const records = batch.map(provider.toRecord);
  assert.strictEqual(records[0].imageUrl, 'https://img/a.jpg');
  assert.strictEqual(records[0].productUrl, 'https://www.target.com/p/a/-/A-111');
  assert.strictEqual(records[1].imageUrl, 'https://img/b.jpg');
  assert.strictEqual(records[1].productUrl, 'https://www.walmart.com/ip/b/222');
});

test('a product with photos but no obtainable link yields no link, not another product\'s', () => {
  const batch = [
    product({ product_id: 'a', product_photos: ['https://img/a.jpg'] }),
    productWithInlineOffer({ product_id: 'b', product_photos: ['https://img/b.jpg'] })
  ];
  const records = batch.map(provider.toRecord);
  assert.strictEqual(records[0].productUrl, undefined, 'a Google-only record gets no link');
  assert.strictEqual(records[0].imageUrl, 'https://img/a.jpg', 'it keeps its own photo');
  assert.strictEqual(records[1].productUrl, 'https://www.nordstrom.com/s/reverse-weave-hoodie/7654321');
});

test('price, retailer and link always come from one and the same offer', () => {
  const r = provider.toRecord(productWithInlineOffer({
    offer: { store_name: 'REI', price: '$88.50', offer_page_url: 'https://www.rei.com/product/999/hoodie' },
    offers: [{ store_name: 'Zappos', price: '$12.00', offer_page_url: 'https://www.zappos.com/p/other' }]
  }));
  assert.strictEqual(r.retailer, 'REI');
  assert.strictEqual(r.price, 88.5);
  assert.strictEqual(r.productUrl, 'https://www.rei.com/product/999/hoodie');
});

/* The two lookups below are asynchronous, so they run inside the async
   block further down rather than here: `test()` cannot wait for a
   promise, and an unawaited one would still be holding its fetch stub
   when the next test installed its own. See "offer resolution
   (asynchronous)" there. */

/* ---------------------------------------------------------
   4. The verification gate
   --------------------------------------------------------- */

console.log('\nverification gate');

const gate = (records) => verifyAll(records, { retailer: provider.defaultRetailer });

test('a complete record passes', () => {
  const { products, rejected } = gate([provider.toRecord(productWithInlineOffer())]);
  assert.strictEqual(products.length, 1);
  assert.deepStrictEqual(rejected, {});
  assert.strictEqual(products[0].retailer, 'Nordstrom');
});

test('a record with no brand still passes, and carries no brand key', () => {
  const { products } = gate([provider.toRecord(productWithInlineOffer({ product_attributes: {} }))]);
  assert.strictEqual(products.length, 1);
  assert.ok(!('brand' in products[0]), 'brand must be absent, not empty');
});

[
  ['missing title', { product_title: '' }, 'missing-title'],
  ['missing image', { product_photos: [] }, 'missing-image-url'],
  ['missing price', { offer: { store_name: 'Target', offer_page_url: 'https://www.target.com/p/x/-/A-1' } }, 'missing-price'],
  ['missing retailer', { offer: { price: '$20.00', offer_page_url: 'https://www.target.com/p/x/-/A-1' } }, 'missing-retailer'],
  ['no obtainable product URL', { offer: undefined }, 'missing-price'],
  ['zero price', { offer: { store_name: 'Target', price: '$0.00', offer_page_url: 'https://www.target.com/p/x/-/A-1' } }, 'missing-price'],
  ['unparseable price', { offer: { store_name: 'Target', price: 'see site', offer_page_url: 'https://www.target.com/p/x/-/A-1' } }, 'missing-price']
].forEach(([label, over, reason]) => {
  test(`rejects a record with a ${label}`, () => {
    const { products, rejected } = gate([provider.toRecord(productWithInlineOffer(over))]);
    assert.strictEqual(products.length, 0, 'nothing may pass');
    assert.strictEqual(rejected[reason], 1, `expected ${reason}, got ${JSON.stringify(rejected)}`);
  });
});

/* Adversarial: a provider that hands back a Google URL despite the
   adapter. The gate is the second line of defence and must refuse it. */
const rawRecord = (url) => ({
  title: "Nike Men's Air Force 1 '07 Sneakers",
  imageUrl: 'https://img.example-cdn.com/nike/af1-white-1.jpg',
  price: '$87.97',
  retailer: 'nike.com',
  productUrl: url
});

[
  ['a Google Shopping product page', 'https://www.google.com/shopping/product/111', 'product-url-not-a-retailer-page'],
  ['a Google search URL', 'https://www.google.com/search?q=nike+air+force+1&tbm=shop', 'product-url-not-a-retailer-page'],
  ['a Google country domain', 'https://www.google.co.uk/shopping/product/111', 'product-url-not-a-retailer-page'],
  ['a Google ad click', 'https://www.googleadservices.com/pagead/aclk?adurl=https%3A%2F%2Fshop.com%2Fp', 'product-url-not-a-retailer-page'],
  ['a redirector', 'https://www.example.com/aclk?u=https://shop.com/p/1', 'product-url-is-a-redirect'],
  ['a homepage', 'https://www.uniqlo.com/', 'product-url-not-a-product-page'],
  ['a search listing', 'https://www.uniqlo.com/search', 'product-url-not-a-product-page'],
  ['a category listing', 'https://www.uniqlo.com/collections', 'product-url-not-a-product-page']
].forEach(([label, url, reason]) => {
  test(`the gate refuses ${label} even if a provider returns it`, () => {
    const { products, rejected } = gate([rawRecord(url)]);
    assert.strictEqual(products.length, 0, 'nothing may pass');
    assert.strictEqual(rejected[reason], 1, `expected ${reason}, got ${JSON.stringify(rejected)}`);
  });
});

test('the adapter strips a Google URL before the gate ever sees it', () => {
  const record = provider.toRecord(product());
  assert.strictEqual(record.productUrl, undefined, 'defence in depth: refused twice');
});

test('keeps a real product URL that carries a tracking parameter', () => {
  assert.strictEqual(linkFault('https://www.gap.com/browse/product.do?pid=525built&returnUrl=https://www.gap.com/cart'), null);
});

test('two products sharing a URL are counted once', () => {
  const records = [provider.toRecord(productWithInlineOffer()), provider.toRecord(productWithInlineOffer({ product_id: 'pX' }))];
  const { products } = gate(records);
  assert.strictEqual(products.length, 1);
});

/* ---------------------------------------------------------
   5. The adapter's request, and the budget
   --------------------------------------------------------- */

function withStubbedFetch(handler, run) {
  const real = global.fetch;
  global.fetch = handler;
  return Promise.resolve(run()).finally(() => { global.fetch = real; });
}

const okResponse = (body) => ({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) });

/* The live integration is two endpoints: /search for products, then
   /product-offers per product for the seller links. This answers both,
   and records every URL called so the request shape can be asserted. */
function twoEndpointStub(searchPayload, offersByProductId) {
  const calls = [];
  const impl = async (url) => {
    calls.push(String(url));
    if (String(url).includes('/product-offers')) {
      const id = new URL(String(url)).searchParams.get('product_id');
      return okResponse(offersPayload((offersByProductId || {})[id] || []));
    }
    return okResponse(searchPayload);
  };
  impl.calls = calls;
  return impl;
}

(async () => {
  console.log('\noffer resolution (asynchronous)');

  await testAsync('a resolved offer replaces price and retailer together with its link', async () => {
    const record = provider.toRecord(product());
    record.retailerHint = 'nike.com';
    assert.strictEqual(record.productUrl, undefined);

    process.env.OPENWEBNINJA_API_KEY = 'test-key';
    await withStubbedFetch(
      async () => ({ ok: true, status: 200, text: async () => '{}',
        json: async () => offersPayload([offer('nike.com', '$87.97', 'https://www.nike.com/t/air-force-1-07-shoe/CW2288-111')]) }),
      () => provider.resolveMissingOffers([record], 1, { country: 'us', language: 'en' }));

    assert.strictEqual(record.productUrl, 'https://www.nike.com/t/air-force-1-07-shoe/CW2288-111');
    assert.strictEqual(record.retailer, 'nike.com');
    assert.strictEqual(record.price, 87.97);
    assert.strictEqual(record.imageUrl, 'https://img.example-cdn.com/nike/af1-white-1.jpg', 'the photo is still its own');
  });

  await testAsync('a failed offer lookup leaves the record linkless rather than failing the search', async () => {
    const record = provider.toRecord(product());
    process.env.OPENWEBNINJA_API_KEY = 'test-key';
    await withStubbedFetch(
      async () => { throw new Error('offers endpoint down'); },
      () => provider.resolveMissingOffers([record], 1, { country: 'us', language: 'en' }));
    assert.strictEqual(record.productUrl, undefined);
  });

  console.log('\nadapter request');

  await testAsync('sends the query, the budget and the key as x-api-key', async () => {
    let seen = null;
    process.env.OPENWEBNINJA_API_KEY = 'test-key';
    const stub = twoEndpointStub(envelope([productWithInlineOffer()]));
    await withStubbedFetch(async (url, init) => { if (!seen) seen = { url, init }; return stub(url, init); },
      () => provider.search(nikeIntent, { limit: 12 }));

    const url = new URL(seen.url);
    assert.strictEqual(url.origin + url.pathname, provider.SEARCH_URL);
    assert.strictEqual(url.searchParams.get('q'), 'black oversized nike hoodie');
    assert.strictEqual(url.searchParams.get('max_price'), '80');
    assert.strictEqual(url.searchParams.get('country'), 'us');
    assert.strictEqual(seen.init.headers['x-api-key'], 'test-key');
    assert.ok(!seen.url.includes('test-key'), 'the key must not travel in the query string');
  });

  await testAsync('looks up offers only for products that arrived without a link', async () => {
    process.env.OPENWEBNINJA_API_KEY = 'test-key';
    const stub = twoEndpointStub(
      envelope([productWithInlineOffer({ product_id: 'has-link' }), product({ product_id: 'needs-link' })]),
      { 'needs-link': [offer('nike.com', '$54.00', 'https://www.nike.com/t/af1/CW2288-111')] }
    );
    const records = await withStubbedFetch(stub, () => provider.search(nikeIntent, { limit: 12 }));

    const offerCalls = stub.calls.filter((u) => u.includes('/product-offers'));
    assert.strictEqual(offerCalls.length, 1, 'the record that already had a link must not be looked up');
    assert.ok(offerCalls[0].includes('product_id=needs-link'));
    assert.strictEqual(records.length, 2);
  });

  await testAsync('offer lookups can be turned off entirely', async () => {
    process.env.OPENWEBNINJA_API_KEY = 'test-key';
    process.env.OPENWEBNINJA_RESOLVE_OFFERS = 'off';
    const stub = twoEndpointStub(envelope([product()]), { p1: [offer('nike.com', '$87.97', 'https://www.nike.com/t/af1/1')] });
    const records = await withStubbedFetch(stub, () => provider.search(nikeIntent, { limit: 12 }));
    assert.strictEqual(stub.calls.filter((u) => u.includes('/product-offers')).length, 0);
    assert.strictEqual(records[0].productUrl, undefined, 'and nothing is invented in its place');
    delete process.env.OPENWEBNINJA_RESOLVE_OFFERS;
  });

  await testAsync('never sends a limit above the endpoint maximum', async () => {
    let seen = null;
    process.env.OPENWEBNINJA_API_KEY = 'test-key';
    await withStubbedFetch(async (url) => { seen = url; return okResponse(envelope([])); },
      () => provider.search(nikeIntent, { limit: 100 }));
    assert.ok(Number(new URL(seen).searchParams.get('limit')) <= 120);
  });

  await testAsync('drops an offer above the stated budget', async () => {
    process.env.OPENWEBNINJA_API_KEY = 'test-key';
    const records = await withStubbedFetch(
      twoEndpointStub(envelope([
        productWithInlineOffer({ product_id: 'cheap', offer: { store_name: 'Target', price: '$54.00', offer_page_url: 'https://www.target.com/p/a/-/A-1' } }),
        productWithInlineOffer({ product_id: 'dear', offer: { store_name: 'Target', price: '$130.00', offer_page_url: 'https://www.target.com/p/b/-/A-2' } })
      ])),
      () => provider.search(nikeIntent, { limit: 12 }));
    assert.strictEqual(records.length, 1, 'the $130 offer must not survive "under $80"');
    assert.strictEqual(records[0].price, 54);
  });

  /* -------------------------------------------------------
     Which records are worth a lookup

     A lookup is one request. These are the rules that decide whether
     to spend one, and they are what keeps a search from paying for
     answers it cannot use.
     ------------------------------------------------------- */

  const lookupsIn = (stub) => stub.calls.filter((u) => u.includes('/product-offers'));
  const lookedUpIds = (stub) => lookupsIn(stub).map((u) => new URL(u).searchParams.get('product_id'));

  await testAsync('spends no lookup on a record no offer could rescue', async () => {
    process.env.OPENWEBNINJA_API_KEY = 'test-key';
    const stub = twoEndpointStub(envelope([
      product({ product_id: 'no-photo', product_photos: [] }),
      product({ product_id: 'no-title', product_title: '' }),
      product({ product_id: 'usable' })
    ]), {
      'no-photo': [offer('nordstrom.com', '$54.00', 'https://www.nordstrom.com/s/a/1')],
      'no-title': [offer('nordstrom.com', '$54.00', 'https://www.nordstrom.com/s/b/2')],
      usable: [offer('nordstrom.com', '$54.00', 'https://www.nordstrom.com/s/c/3')]
    });
    const records = await withStubbedFetch(stub, () => provider.search(nikeIntent, { limit: 12 }));

    assert.deepStrictEqual(lookedUpIds(stub), ['usable'], 'only the record a link could actually save');
    const skipped = records.diagnostics.offers.skippedUnfit;
    assert.strictEqual(skipped['missing-image-url'], 1, 'and the reason is the gate\'s own');
    assert.strictEqual(skipped['missing-title'], 1);
  });

  await testAsync('a record the gate would show is never skipped', async () => {
    process.env.OPENWEBNINJA_API_KEY = 'test-key';
    /* no brand, no category, no sizes: none of them is required, so a
       lookup must still be spent on it */
    const bare = product({ product_id: 'bare', product_attributes: {} });
    const stub = twoEndpointStub(envelope([bare]), { bare: [offer('nordstrom.com', '$54.00', 'https://www.nordstrom.com/s/d/4')] });
    const records = await withStubbedFetch(stub, () => provider.search(nikeIntent, { limit: 12 }));
    assert.deepStrictEqual(lookedUpIds(stub), ['bare']);
    assert.strictEqual(gate(records).products.length, 1);
  });

  await testAsync('asks for only as many lookups as the page still needs', async () => {
    process.env.OPENWEBNINJA_API_KEY = 'test-key';
    /* eleven products are already showable, so the page is one short */
    const have = Array.from({ length: 11 }, (_, i) => productWithInlineOffer({
      product_id: `have${i}`,
      offer: { store_name: 'Nordstrom', price: '$40.00', offer_page_url: `https://www.nordstrom.com/s/have/${i}` }
    }));
    const need = Array.from({ length: 4 }, (_, i) => product({ product_id: `need${i}` }));
    const offers = {};
    need.forEach((_, i) => { offers[`need${i}`] = [offer('nordstrom.com', '$50.00', `https://www.nordstrom.com/s/need/${i}`)]; });

    const stub = twoEndpointStub(envelope(have.concat(need)), offers);
    const records = await withStubbedFetch(stub, () => provider.search(nikeIntent, { limit: 12 }));

    assert.strictEqual(lookupsIn(stub).length, 1,
      `one product short must cost one lookup, not a batch of ${provider.OFFER_CONCURRENCY}`);
    assert.strictEqual(gate(records).products.length, 12);
  });

  await testAsync('fills the page with twelve shown, not twelve resolved links', async () => {
    process.env.OPENWEBNINJA_API_KEY = 'test-key';
    const many = Array.from({ length: 24 }, (_, i) => product({ product_id: `p${i}` }));
    const offers = {};
    many.forEach((_, i) => {
      /* every fifth seller offers nothing but a Google link: the lookup
         resolves, and the record still cannot be shown */
      offers[`p${i}`] = i % 5 === 0
        ? [offer('shop.com', '$50.00', 'https://www.google.com/shopping/product/x')]
        : [offer('nordstrom.com', '$50.00', `https://www.nordstrom.com/s/p/${i}`)];
    });
    const stub = twoEndpointStub(envelope(many), offers);
    const records = await withStubbedFetch(stub, () => provider.search(nikeIntent, { limit: 12 }));

    assert.strictEqual(gate(records).products.length, 12, 'the grid fills when the records allow it');
    assert.strictEqual(records.diagnostics.offers.targetMet, true);
  });

  await testAsync('two records resolving to one URL do not both fill a slot', async () => {
    process.env.OPENWEBNINJA_API_KEY = 'test-key';
    const pair = [product({ product_id: 'twin-a' }), product({ product_id: 'twin-b' }), product({ product_id: 'other' })];
    const same = 'https://www.nordstrom.com/s/same/1';
    const stub = twoEndpointStub(envelope(pair), {
      'twin-a': [offer('nordstrom.com', '$50.00', same)],
      'twin-b': [offer('nordstrom.com', '$50.00', same)],
      other: [offer('nordstrom.com', '$50.00', 'https://www.nordstrom.com/s/other/2')]
    });
    const records = await withStubbedFetch(stub, () => provider.search(nikeIntent, { limit: 12 }));
    assert.strictEqual(lookupsIn(stub).length, 3, 'the duplicate does not stop the search early');
    assert.strictEqual(gate(records).products.length, 2, 'and it is shown once');
  });

  await testAsync('the lookup ceiling is authoritative however poor the data', async () => {
    process.env.OPENWEBNINJA_API_KEY = 'test-key';
    const many = Array.from({ length: 24 }, (_, i) => product({ product_id: `p${i}` }));
    const offers = {};
    /* every seller links to Google: no lookup can ever fill a slot */
    many.forEach((_, i) => { offers[`p${i}`] = [offer('shop.com', '$50.00', 'https://www.google.com/shopping/product/x')]; });

    const stub = twoEndpointStub(envelope(many), offers);
    const records = await withStubbedFetch(stub, () => provider.search(nikeIntent, { limit: 12 }));

    const spent = lookupsIn(stub).length;
    assert.strictEqual(spent, 12 + provider.LOOKUP_SLACK, `the cap is the cap: ${spent} lookups made`);
    assert.strictEqual(records.diagnostics.offers.lookupsMade, spent, 'and it is reported as spent');
    assert.strictEqual(records.diagnostics.offers.ceilingReached, true, 'the short page is attributed to the cap');
    assert.strictEqual(gate(records).products.length, 0, 'nothing unshowable is shown to fill it');
  });

  await testAsync('the time budget still stops a search before the ceiling', async () => {
    process.env.OPENWEBNINJA_API_KEY = 'test-key';
    process.env.OPENWEBNINJA_OFFER_BUDGET_MS = '1';
    const many = Array.from({ length: 24 }, (_, i) => product({ product_id: `p${i}` }));
    const base = twoEndpointStub(envelope(many), {});
    const slow = async (url, init) => {
      if (String(url).includes('/product-offers')) await new Promise((r) => setTimeout(r, 12));
      return base(url, init);
    };
    const records = await withStubbedFetch(slow, () => provider.search(nikeIntent, { limit: 12 }));
    assert.strictEqual(records.diagnostics.offers.budgetExpired, true);
    assert.ok(base.calls.filter((u) => u.includes('/product-offers')).length <= 12 + provider.LOOKUP_SLACK);
    delete process.env.OPENWEBNINJA_OFFER_BUDGET_MS;
  });

  await testAsync('surfaces an upstream failure instead of returning nothing quietly', async () => {
    process.env.OPENWEBNINJA_API_KEY = 'test-key';
    await assert.rejects(
      withStubbedFetch(async () => ({ ok: false, status: 429, text: async () => 'rate limited' }),
        () => provider.search(nikeIntent, { limit: 12 })),
      /429/
    );
  });

  await testAsync('refuses to search without a key', async () => {
    delete process.env.OPENWEBNINJA_API_KEY;
    await assert.rejects(() => provider.search(nikeIntent, { limit: 12 }), /OPENWEBNINJA_API_KEY/);
  });

  /* -------------------------------------------------------
     6. End to end through /api/search
     ------------------------------------------------------- */

  console.log('\n/api/search end to end');

  function fakeRes() {
    const res = { statusCode: null, body: null, headers: {} };
    res.setHeader = (k, v) => { res.headers[k] = v; };
    res.status = (code) => { res.statusCode = code; return res; };
    res.json = (payload) => { res.body = payload; return res; };
    res.end = () => res;
    return res;
  }

  const callSearch = async (intent, payload) => {
    /* required in here so the provider registry reads the env we just set */
    const handler = require('../api/search');
    const res = fakeRes();
    await withStubbedFetch(async () => okResponse(payload),
      () => handler({ method: 'POST', body: { intent, limit: 12 }, on: () => {} }, res));
    return res;
  };

  await testAsync('answers 503, not a fabricated product, when no source is configured', async () => {
    delete process.env.OPENWEBNINJA_API_KEY;
    process.env.PRODUCT_SOURCE = 'openwebninja';
    const res = await callSearch(nikeIntent, envelope([product()]));
    assert.strictEqual(res.statusCode, 503);
    assert.deepStrictEqual(res.body, { error: 'No product source is configured.', source: null });
  });

  await testAsync('"black oversized hoodie under $80" reaches the browser as real records', async () => {
    process.env.OPENWEBNINJA_API_KEY = 'test-key';
    process.env.PRODUCT_SOURCE = 'openwebninja';

    /* live shape: commerce at the top level, product_page_url on Google */
    const payload = envelope([
      product({ product_id: '1', product_title: 'Champion Reverse Weave Oversized Hoodie, Black',
                product_photos: ['https://img.example-cdn.com/champion-black.jpg'],
                store_name: 'nordstrom.com', price: '$68.00', product_attributes: { Brand: 'Champion' } }),
      product({ product_id: '2', product_title: 'Hanes ComfortWash Garment Dyed Hoodie, Black',
                product_photos: ['https://img.example-cdn.com/hanes-black.jpg'],
                store_name: 'walmart.com', price: '$24.98', product_attributes: {} }),
      /* no photos: dropped whatever its offers say */
      product({ product_id: '3', product_photos: [], store_name: 'target.com', price: '$30.00' }),
      /* every seller links to Google: dropped, never shown */
      product({ product_id: '4', store_name: 'shop.com', price: '$40.00' }),
      /* over the stated budget */
      product({ product_id: '5', store_name: 'saks.com', price: '$240.00' })
    ]);

    const offers = {
      '1': [offer('nordstrom.com', '$68.00', 'https://www.nordstrom.com/s/reverse-weave-hoodie/7654321')],
      '2': [offer('walmart.com', '$24.98', 'https://www.walmart.com/ip/Hanes-ComfortWash-Hoodie/558123456')],
      '3': [offer('target.com', '$30.00', 'https://www.target.com/p/x/-/A-9')],
      '4': [offer('shop.com', '$40.00', 'https://www.google.com/shopping/product/999')],
      '5': [offer('saks.com', '$240.00', 'https://www.saks.com/product/hoodie-0400012345678')]
    };

    const handler = require('../api/search');
    const res = fakeRes();
    const stub = twoEndpointStub(payload, offers);
    await withStubbedFetch(stub,
      () => handler({ method: 'POST', headers: {}, body: { intent: nikeIntent, limit: 12 }, on: () => {} }, res));

    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(res.body.source, 'openwebninja');

    const products = res.body.products;
    assert.strictEqual(products.length, 2, `expected 2 verified products, got ${products.length}: ${JSON.stringify(res.body.rejected)}`);

    /* The photoless record is not looked up at all: no offer can supply
       a photo, so the request would buy nothing. It still reaches the
       gate and is still rejected — but now for having no price, since
       no offer was fetched for it, and the reason it was passed over is
       in the diagnostics with the gate's own name for the fault. */
    const lookedUp = stub.calls.filter((u) => u.includes('/product-offers')).map((u) => new URL(u).searchParams.get('product_id'));
    assert.ok(!lookedUp.includes('3'), 'no lookup may be spent on a record with no photo');
    assert.strictEqual(res.body.diagnostics.offers.skippedUnfit['missing-image-url'], 1);
    assert.strictEqual(res.body.rejected['missing-price'], 2, 'the photoless record and the one with no seller link');

    products.forEach((p) => {
      assert.ok(p.name, 'every card needs a title');
      assert.ok(/^https:\/\//.test(p.imageUrl), 'every card needs an absolute image URL');
      assert.ok(typeof p.price === 'number' && p.price > 0, 'every card needs a real price');
      assert.ok(p.retailer, 'every card names its retailer');
      assert.ok(/^https:\/\//.test(p.productUrl), 'every card links to a page');
      assert.strictEqual(linkFault(p.productUrl), null, 'every link is a retailer product page');
      assert.ok(p.price <= 80, 'nothing over the stated budget');
      assert.ok(!/google\./i.test(p.productUrl), 'no Google URL reaches the browser');
    });

    /* the pairing survives both calls */
    const nordstrom = products.find((p) => p.retailer === 'nordstrom.com');
    assert.strictEqual(nordstrom.imageUrl, 'https://img.example-cdn.com/champion-black.jpg');
    assert.strictEqual(nordstrom.productUrl, 'https://www.nordstrom.com/s/reverse-weave-hoodie/7654321');
    assert.strictEqual(nordstrom.price, 68);
    assert.strictEqual(nordstrom.brand, 'Champion');

    const walmart = products.find((p) => p.retailer === 'walmart.com');
    assert.strictEqual(walmart.imageUrl, 'https://img.example-cdn.com/hanes-black.jpg');
    assert.ok(!('brand' in walmart), 'a brandless product still shows, without a brand');
  });

  await testAsync('one shopper search is one metered search, whatever it costs us', async () => {
    process.env.OPENWEBNINJA_API_KEY = 'test-key';
    process.env.PRODUCT_SOURCE = 'openwebninja';

    const meter = require('../api/_meter');
    const realSpend = meter.spend;
    const spends = [];
    meter.spend = async (identity, metric, amount) => { spends.push({ metric, amount }); return realSpend(identity, metric, amount); };

    try {
      const many = Array.from({ length: 24 }, (_, i) => product({ product_id: `m${i}` }));
      const offers = {};
      many.forEach((_, i) => { offers[`m${i}`] = [offer('nordstrom.com', '$50.00', `https://www.nordstrom.com/s/m/${i}`)]; });

      const stub = twoEndpointStub(envelope(many), offers);
      const res = fakeRes();
      const handler = require('../api/search');
      await withStubbedFetch(stub,
        () => handler({ method: 'POST', headers: {}, body: { intent: nikeIntent, limit: 12 }, on: () => {} }, res));

      assert.strictEqual(res.statusCode, 200);
      assert.ok(stub.calls.filter((u) => u.includes('/product-offers')).length > 1,
        'the search must really have made several provider requests');
      assert.deepStrictEqual(spends, [{ metric: 'searches', amount: 1 }],
        'the shopper is charged for their search, not for our lookups');
    } finally {
      meter.spend = realSpend;
    }
  });

  await testAsync('an empty upstream answer returns no products rather than invented ones', async () => {
    process.env.OPENWEBNINJA_API_KEY = 'test-key';
    process.env.PRODUCT_SOURCE = 'openwebninja';
    const res = await callSearch(nikeIntent, envelope([]));
    assert.strictEqual(res.statusCode, 200);
    assert.deepStrictEqual(res.body.products, []);
  });

  await testAsync('a provider failure answers 502 without leaking the key or the upstream body', async () => {
    process.env.OPENWEBNINJA_API_KEY = 'test-key';
    process.env.PRODUCT_SOURCE = 'openwebninja';
    const handler = require('../api/search');
    const res = fakeRes();
    await withStubbedFetch(async () => ({ ok: false, status: 500, text: async () => 'upstream detail with test-key' }),
      () => handler({ method: 'POST', body: { intent: nikeIntent, limit: 12 }, on: () => {} }, res));
    assert.strictEqual(res.statusCode, 502);
    assert.ok(!JSON.stringify(res.body).includes('test-key'));
    assert.ok(!JSON.stringify(res.body).includes('upstream detail'));
  });

  /* -------------------------------------------------------
     7. What the page is allowed to show
     -------------------------------------------------------
     The sample catalogue may stand in only when nothing is connected.
     Once a source IS configured, a failed or empty search must say so
     rather than pad the page with demo rows. assets/search.js decides
     that, so it is loaded here and driven directly. */

  console.log('\nwhat reaches the log');

  const captureWarnings = async (fn) => {
    const real = console.warn; const lines = [];
    console.warn = (...args) => lines.push(args.join(' '));
    try { await fn(); } finally { console.warn = real; }
    return lines;
  };

  await testAsync('a 503 logs the configuration state, with no value in it', async () => {
    delete process.env.OPENWEBNINJA_API_KEY;
    delete process.env.PRODUCT_SOURCE;
    process.env.OPENAI_API_KEY = SECRET;
    const handler = require('../api/search');
    const lines = await captureWarnings(() => handler({ method: 'POST', headers: {}, body: { intent: {} }, on: () => {} }, fakeRes()));
    assert.strictEqual(lines.length, 1, 'exactly one line');
    assert.ok(/OPENWEBNINJA_API_KEY=absent/.test(lines[0]), lines[0]);
    assert.ok(/OPENAI_API_KEY=present/.test(lines[0]), lines[0]);
    assert.ok(!lines[0].includes(SECRET), 'the key must not be in the log');
    delete process.env.OPENAI_API_KEY;
  });

  await testAsync('a search that verifies something logs nothing at all', async () => {
    process.env.OPENWEBNINJA_API_KEY = 'test-key';
    delete process.env.PRODUCT_SOURCE;
    const handler = require('../api/search');
    const lines = await captureWarnings(() => withStubbedFetch(
      twoEndpointStub(envelope([productWithInlineOffer()])),
      () => handler({ method: 'POST', headers: {}, body: { intent: nikeIntent, limit: 3 }, on: () => {} }, fakeRes())));
    assert.strictEqual(lines.length, 0, 'no request contents, no env state, nothing');
  });

  await testAsync('a search that verifies nothing logs the funnel, with no record content', async () => {
    process.env.OPENWEBNINJA_API_KEY = 'test-key';
    delete process.env.PRODUCT_SOURCE;
    const handler = require('../api/search');
    const res = fakeRes();
    const lines = await captureWarnings(() => withStubbedFetch(
      twoEndpointStub(envelope([product()]), {}),
      () => handler({ method: 'POST', headers: {}, body: { intent: nikeIntent, limit: 3 }, on: () => {} }, res)));

    assert.strictEqual(lines.length, 1, 'exactly one line');
    assert.ok(/returnedByProvider/.test(lines[0]), lines[0]);
    assert.ok(!lines[0].includes('Air Force'), 'no product title in the log');
    assert.ok(!lines[0].includes('img.example-cdn'), 'no URL from a record in the log');

    const d = res.body.diagnostics;
    assert.strictEqual(d.returnedByProvider, 1);
    assert.strictEqual(d.normalized, 1);
    assert.strictEqual(d.withInlineLink, 0);
    assert.strictEqual(d.offers.neededOfferLookup, 1);
    assert.strictEqual(d.offers.lookupsEmpty, 1);
    assert.strictEqual(d.withAnyLink, 0);
    assert.strictEqual(d.verified, 0);
  });

  console.log('\nthe funnel accounts for every lost record');

  await testAsync('reports records lost to the budget filter separately', async () => {
    process.env.OPENWEBNINJA_API_KEY = 'test-key';
    const records = await withStubbedFetch(
      twoEndpointStub(envelope([product({ product_id: 'dear' })]), { dear: [offer('saks.com', '$240.00', 'https://www.saks.com/product/x-123')] }),
      () => provider.search(nikeIntent, { limit: 12 }));
    assert.strictEqual(records.length, 0);
    assert.strictEqual(records.diagnostics.withAnyLink, 1, 'it did get a link');
    assert.strictEqual(records.diagnostics.droppedOverBudget, 1, 'and was dropped for the price, not the link');
  });

  /* ---------------------------------------------------------
     Where /product-offers keeps its sellers

     Confirmed against a live Pro response: 200, top level
     { status, request_id, data }, and `data` is ONE PRODUCT — not a
     list — whose sellers are under `offers`, alongside product_photos,
     product_variants, videos and other arrays that are not offers.

     Reading only products/results/items is what made every lookup come
     back empty while the body held the sellers all along.
     --------------------------------------------------------- */

  /* the real envelope, key for key, as probed */
  const productOffersPayload = (offers) => ({
    status: 'OK',
    request_id: 'req-offers',
    data: {
      product_id: 'p1',
      product_title: "Nike Men's Air Force 1 '07 Sneakers",
      product_description: 'A leather trainer.',
      product_photos: ['https://img.example-cdn.com/nike/af1-white-1.jpg'],
      product_videos: [],
      product_attributes: { Brand: 'Nike' },
      product_rating: 4.6,
      product_num_reviews: 1200,
      product_num_offers: offers.length,
      typical_price_range: ['$70', '$110'],
      current_product_variant_properties: {},
      product_variants: [],
      reviews_insights: {},
      offers,
      top_insights: {},
      videos: [],
      discussions_and_forums: []
    }
  });

  test('data.offers is the array that is read', () => {
    const rows = provider.resultsFrom({ status: 'OK', data: { offers: [offer('nike.com', '$70', 'https://www.nike.com/t/x/1')] } });
    assert.strictEqual(rows.length, 1);
    assert.strictEqual(rows[0].store_name, 'nike.com');
  });

  test('data.product_offers is read too', () => {
    const rows = provider.resultsFrom({ status: 'OK', data: { product_offers: [offer('arket.com', '$70', 'https://www.arket.com/p/1')] } });
    assert.strictEqual(rows.length, 1);
    assert.strictEqual(rows[0].store_name, 'arket.com');
  });

  test('data.all_offers is read too', () => {
    const rows = provider.resultsFrom({ status: 'OK', data: { all_offers: [offer('uniqlo.com', '$70', 'https://www.uniqlo.com/p/1')] } });
    assert.strictEqual(rows.length, 1);
    assert.strictEqual(rows[0].store_name, 'uniqlo.com');
  });

  test('products still wins when a payload carries both', () => {
    const rows = provider.resultsFrom({
      status: 'OK',
      data: { products: [product()], offers: [offer('nike.com', '$70', 'https://www.nike.com/t/x/1')] }
    });
    assert.strictEqual(rows.length, 1);
    assert.strictEqual(rows[0].product_title, product().product_title, 'the search path reads products, unchanged');
  });

  test('the offer array is picked out from the arrays beside it', () => {
    /* data carries product_photos, product_variants, videos and
       discussions_and_forums as arrays too — none of them is an offer */
    const rows = provider.resultsFrom(productOffersPayload([offer('nike.com', '$70', 'https://www.nike.com/t/x/1')]));
    assert.strictEqual(rows.length, 1);
    assert.strictEqual(rows[0].offer_page_url, 'https://www.nike.com/t/x/1');
  });

  await testAsync('the real /product-offers shape resolves to price, retailer and a direct link', async () => {
    process.env.OPENWEBNINJA_API_KEY = 'test-key';
    const records = await withStubbedFetch(
      async (url) => (String(url).includes('/product-offers')
        ? okResponse(productOffersPayload([offer('Nordstrom', '$68.00', 'https://www.nordstrom.com/s/reverse-weave-hoodie/7654321')]))
        : okResponse(envelope([product()]))),
      () => provider.search(nikeIntent, { limit: 12 }));

    const d = records.diagnostics;
    assert.strictEqual(d.offers.lookupsEmpty, 0, 'the sellers were found');
    assert.strictEqual(d.offers.resolvedFromOffers, 1);
    assert.strictEqual(d.withAnyLink, 1);

    const { products } = verifyAll(records, { retailer: provider.defaultRetailer });
    assert.strictEqual(products.length, 1, 'and it passes the gate');
    assert.strictEqual(products[0].price, 68);
    assert.strictEqual(products[0].retailer, 'Nordstrom');
    assert.strictEqual(products[0].productUrl, 'https://www.nordstrom.com/s/reverse-weave-hoodie/7654321');
    assert.ok(/^https:\/\//.test(products[0].imageUrl), 'the photo is the source\u2019s own, over https');
  });

  await testAsync('a Google link inside data.offers is still refused', async () => {
    process.env.OPENWEBNINJA_API_KEY = 'test-key';
    const records = await withStubbedFetch(
      async (url) => (String(url).includes('/product-offers')
        ? okResponse(productOffersPayload([offer('Google Shopping', '$68.00', 'https://www.google.com/shopping/product/111')]))
        : okResponse(envelope([product()]))),
      () => provider.search(nikeIntent, { limit: 12 }));

    const d = records.diagnostics;
    assert.strictEqual(d.offers.lookupsEmpty, 0, 'the array was read');
    assert.strictEqual(d.offers.noDirectLinkInOffers, 1, 'and the link rule then refused it');
    assert.strictEqual(d.offers.resolvedFromOffers, 0);
    assert.strictEqual(d.withAnyLink, 0, 'the record gained no link from it');

    /* the record itself survives the adapter carrying no commerce at
       all — price, retailer and URL travel together or not at all — and
       it is the gate that refuses it. Reading more must never show
       more. */
    const { products, rejected } = verifyAll(records, { retailer: provider.defaultRetailer });
    assert.strictEqual(products.length, 0, 'nothing shown');
    assert.strictEqual(rejected['missing-price'], 1, 'dropped, with the reason named');
  });

  await testAsync('reports an unreadable offers payload as a shape, not as silence', async () => {
    process.env.OPENWEBNINJA_API_KEY = 'test-key';
    const records = await withStubbedFetch(
      async (url) => String(url).includes('/product-offers')
        /* an array under a key resultsFrom still does not read: the
           shape is reported rather than the key being guessed at */
        ? okResponse({ status: 'OK', request_id: 'r', data: { seller_results: [offer('nike.com', '$70', 'https://www.nike.com/t/x/1')] } })
        : okResponse(envelope([product()])),
      () => provider.search(nikeIntent, { limit: 12 }));

    const d = records.diagnostics;
    assert.strictEqual(d.offers.lookupsEmpty, 1);
    assert.ok(/data=\{.*seller_results.*\}/.test(d.offers.offersShape), `shape should name the key: ${d.offers.offersShape}`);
    assert.ok(!d.offers.offersShape.includes('nike.com'), 'shape carries key names only, never values');
  });

  await testAsync('reports a failed lookup separately from an empty one', async () => {
    process.env.OPENWEBNINJA_API_KEY = 'test-key';
    const records = await withStubbedFetch(
      async (url) => { if (String(url).includes('/product-offers')) throw new Error('down'); return okResponse(envelope([product()])); },
      () => provider.search(nikeIntent, { limit: 12 }));
    assert.strictEqual(records.diagnostics.offers.lookupsFailed, 1);
    assert.strictEqual(records.diagnostics.offers.lookupsEmpty, 0);
  });

  await testAsync('reports an expired offer budget', async () => {
    process.env.OPENWEBNINJA_API_KEY = 'test-key';
    process.env.OPENWEBNINJA_OFFER_BUDGET_MS = '1';
    const many = Array.from({ length: 8 }, (_, i) => product({ product_id: `p${i}` }));
    const base = twoEndpointStub(envelope(many), {});
    /* a real pause, so the deadline is genuinely passed rather than
       depending on how fast the machine happens to be */
    const slow = async (url, init) => {
      if (String(url).includes('/product-offers')) await new Promise((r) => setTimeout(r, 12));
      return base(url, init);
    };
    const records = await withStubbedFetch(slow, () => provider.search(nikeIntent, { limit: 12 }));
    assert.strictEqual(records.diagnostics.offers.budgetExpired, true);
    delete process.env.OPENWEBNINJA_OFFER_BUDGET_MS;
  });

  console.log('\nclient search states');

  const loadClient = () => {
    const g = { fetch: null, AbortController, setTimeout, clearTimeout, FINDWEAR_SEARCH_API: 'http://test/api/search' };
    const src = require('fs').readFileSync(require('path').join(__dirname, '../assets/search.js'), 'utf8');
    new Function('window', 'globalThis', `${src}`).call(g, g, g);
    return g.ProductSearch;
  };

  const clientAnswer = async (fetchImpl) => {
    const client = loadClient();
    const realFetch = global.fetch;
    global.fetch = fetchImpl;
    try { return await client.find({ categories: ['hoodie'] }, 12); }
    finally { global.fetch = realFetch; }
  };

  const jsonResponse = (status, body) => ({ status, ok: status >= 200 && status < 300, json: async () => body });

  await testAsync('verified products come back as state "ok"', async () => {
    const r = await clientAnswer(async () => jsonResponse(200, { source: 'openwebninja', products: [{ name: 'Hoodie', productUrl: 'https://shop.com/p/1' }] }));
    assert.strictEqual(r.state, 'ok');
    assert.strictEqual(r.products.length, 1);
  });

  await testAsync('503 is the only state that permits the sample catalogue', async () => {
    const r = await clientAnswer(async () => jsonResponse(503, { error: 'No product source is configured.' }));
    assert.strictEqual(r.state, 'not-configured');
  });

  await testAsync('a configured source that fails is "unavailable", not "not-configured"', async () => {
    const r = await clientAnswer(async () => jsonResponse(502, { error: 'unavailable' }));
    assert.strictEqual(r.state, 'unavailable', 'samples must not be shown for a 502');
    assert.ok(r.notice && !/sample/i.test(r.notice), 'the notice must not promise sample items');
  });

  await testAsync('prices not confirmed in time is said as that, not as an outage or as "nothing matched"', async () => {
    const late = await clientAnswer(async () => jsonResponse(502, { error: 'The product source did not confirm any prices in time.', reason: 'timeout', stage: 'offers' }));
    assert.strictEqual(late.state, 'unavailable');
    assert.strictEqual(late.products.length, 0);
    assert.ok(/could not confirm their prices in time/.test(late.notice), late.notice);
    /* any other 502 keeps the plain notice */
    const other = await clientAnswer(async () => jsonResponse(502, { error: 'The product source is unavailable right now.', reason: 'failed' }));
    assert.ok(!/prices in time/.test(other.notice) && /failed/.test(other.notice), other.notice);
  });

  await testAsync('an unreachable endpoint is "unavailable" rather than assumed unconfigured', async () => {
    const r = await clientAnswer(async () => { throw new Error('network down'); });
    assert.strictEqual(r.state, 'unavailable');
  });

  await testAsync('a source answering with nothing verifiable is "empty"', async () => {
    const r = await clientAnswer(async () => jsonResponse(200, { source: 'openwebninja', products: [], rejected: { 'missing-image-url': 3 } }));
    assert.strictEqual(r.state, 'empty');
    assert.strictEqual(r.products.length, 0);
    assert.deepStrictEqual(r.rejected, { 'missing-image-url': 3 });
  });

  await testAsync('no state but "not-configured" ever promises sample items', async () => {
    for (const [label, impl] of [
      ['502', async () => jsonResponse(502, {})],
      ['network failure', async () => { throw new Error('down'); }],
      ['empty result', async () => jsonResponse(200, { source: 'openwebninja', products: [] })]
    ]) {
      const r = await clientAnswer(impl);
      assert.ok(!/sample/i.test(r.notice || ''), `${label} must not offer sample items`);
    }
  });

  process.stdout.write(`\n${passed} passed, ${failures.length} failed\n\n`, () => process.exit(failures.length ? 1 : 0));
})();
