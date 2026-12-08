#!/usr/bin/env node
/* =========================================================
   Fynd — which retailer pages the sizing reader may fetch

   api/_sizing/page-access.js: a page is fetched only where the site's
   terms were reviewed and permit it AND its robots.txt allows the path.
   Unreviewed is not permitted; robots.txt alone never is permission.
   What a shopper then gets: Fynd's record or the brand's official chart
   where it has one, otherwise an honest "unavailable" — with nothing
   fetched.

   Offline: every request goes to an in-process stub, counted.

   Usage: node scripts/test-page-access.js
   ========================================================= */

'use strict';

const assert = require('assert');
const access = require('../api/_sizing/page-access');
const charts = require('../api/_sizing/chart');

let passed = 0;
const failures = [];
async function test(name, fn) {
  try { await fn(); passed += 1; console.log(`  ok    ${name}`); }
  catch (err) { failures.push(name); console.log(`  FAIL  ${name}\n        ${err && err.message ? err.message.split('\n').slice(0, 12).join('\n        ') : err}`); }
}

/* a stub transport: routes by URL, every request counted; a missing
   robots.txt is a 404, anything else missing can't be reached */
const shop = (routes) => {
  const asked = [];
  const fetch = async (url) => {
    asked.push(url);
    const r = routes[url] || (/\/robots\.txt$/.test(url) ? { status: 404, body: '' } : null);
    if (!r) throw new Error('unreachable');
    if (r.throws) throw Object.assign(new Error(r.throws), r.throws === 'blocked' ? { code: 'EBLOCKED' } : {});
    const headers = new Map(Object.entries(Object.assign({ 'content-type': /robots/.test(url) ? 'text/plain' : 'text/html' }, r.headers || {})));
    return { status: r.status || 200, ok: (r.status || 200) < 300, headers: { get: (k) => headers.get(k.toLowerCase()) || null }, text: async () => r.body || '' };
  };
  return { fetch, asked };
};

const GARMENT = `<!doctype html><html><head><title>Illustrative Tee</title></head><body><main><h1>Illustrative Tee</h1>
  <p>${'A plain cotton tee in a regular fit, described at length so the page reads as a real page rather than an empty shell. '.repeat(6)}</p>
  <h2>Garment measurements</h2><p>Measured laid flat, in cm.</p>
  <table><caption>Product size (cm)</caption><tr><th>Size</th><th>Chest width</th><th>Body length</th></tr>
  <tr><td>S</td><td>51</td><td>70</td></tr><tr><td>M</td><td>54</td><td>72</td></tr></table></main></body></html>`;

/* a complete, invented terms review: every field page-access.js requires
   of a permitted entry, none of it about a real retailer */
const REVIEW = { termsUrl: 'https://terms.example.test/reviewed', reviewedAt: '2026-12-07', reviewedBy: 'test suite (invented review)' };
const PERMITTED = { 'reviewed.example': Object.assign({ access: 'permitted', includeSubdomains: true, basis: 'invented test shop; its invented terms cover every subdomain' }, REVIEW), 'forbidden.example': { access: 'not-permitted', basis: 'invented: terms forbid automated access' } };
const COMPLETE = Object.assign({ access: 'permitted', basis: 'invented: clause 4 allows automated retrieval of product pages' }, REVIEW);
/* exact-only: one reviewed hostname, no subdomains */
const EXACT = { 'www.exact.example': Object.assign({}, COMPLETE) };

(async () => {
  console.log('\nthe policy');

  await test('as deployed, no retailer domain is permitted: permission was not established for any', () => {
    access.setPolicy(null);
    assert.deepStrictEqual(Object.keys(access.DOMAINS), []);
    const hosts = ['www.uniqlo.com', 'faq-us.uniqlo.com', 'www.nike.com', 'www.carhartt.com', 'www2.hm.com', 'www.zara.com', 'www.gap.com', 'bananarepublic.gap.com',
      'bananarepublicfactory.gapfactory.com', 'www.jcrew.com', 'www.llbean.com', 'www.madewell.com', 'www.ae.com', 'www.eileenfisher.com', 'unboundmerino.com', 'shop.example.test'];
    hosts.forEach((h) => assert.deepStrictEqual(access.permission(h), { allowed: false, reason: 'unreviewed', domain: null }, h));
  });

  await test('a domain listed with includeSubdomains covers its subdomains; not-permitted is said as such; a look-alike is not covered', () => {
    access.setPolicy(PERMITTED);
    assert.strictEqual(access.permission('www.reviewed.example').allowed, true);
    assert.strictEqual(access.permission('reviewed.example').allowed, true);
    assert.strictEqual(access.permission('notreviewed.example').reason, 'unreviewed');
    assert.strictEqual(access.permission('reviewed.example.evil.test').reason, 'unreviewed');
    assert.strictEqual(access.permission('www.forbidden.example').reason, 'not-permitted');
  });

  console.log('\nhostname scope');

  await test('by default a permission covers its exact hostname only: siblings, children and the parent are unreviewed', () => {
    access.setPolicy(EXACT);
    assert.deepStrictEqual(access.permission('www.exact.example'), { allowed: true, domain: 'www.exact.example' });
    assert.deepStrictEqual(access.permission('WWW.Exact.Example.'), { allowed: true, domain: 'www.exact.example' }, 'case and a trailing dot');
    assert.deepStrictEqual(access.permission('shop.exact.example'), { allowed: false, reason: 'unreviewed', domain: null }, 'an unlisted sibling');
    assert.deepStrictEqual(access.permission('exact.example'), { allowed: false, reason: 'unreviewed', domain: null }, 'the parent');
    assert.deepStrictEqual(access.permission('cdn.www.exact.example'), { allowed: false, reason: 'unreviewed', domain: null, outOfScope: 'www.exact.example' }, 'a child');
    access.setPolicy({ 'exact.example': Object.assign({}, COMPLETE) });
    assert.strictEqual(access.permission('exact.example').allowed, true);
    assert.deepStrictEqual(access.permission('www.exact.example'), { allowed: false, reason: 'unreviewed', domain: null, outOfScope: 'exact.example' });
    access.setPolicy({ 'exact.example': Object.assign({}, COMPLETE, { includeSubdomains: false }) });
    assert.strictEqual(access.permission('www.exact.example').allowed, false, 'false is the default, said');
  });

  await test('includeSubdomains: true covers the subdomains, and only when its basis says why the terms cover them', () => {
    const wide = Object.assign({}, COMPLETE, { includeSubdomains: true, basis: 'invented: clause 4 of the terms applies to the site and all its subdomains' });
    access.setPolicy({ 'wide.example': wide });
    assert.deepStrictEqual(access.permission('shop.wide.example'), { allowed: true, domain: 'wide.example' });
    assert.deepStrictEqual(access.permission('a.b.wide.example'), { allowed: true, domain: 'wide.example' });
    assert.strictEqual(access.permission('wide.example').allowed, true);
    const unexplained = Object.assign({}, wide, { basis: 'invented: clause 4 allows automated retrieval of product pages' });
    assert.deepStrictEqual(access.reviewProblems(unexplained), ['basis']);
    access.setPolicy({ 'wide.example': unexplained });
    assert.deepStrictEqual([access.permission('shop.wide.example').allowed, access.permission('wide.example').allowed], [false, false], 'refused for every host, the exact one too');
    for (const value of ['true', 1, 'yes', null, {}]) {
      assert.deepStrictEqual(access.reviewProblems(Object.assign({}, wide, { includeSubdomains: value })), ['includeSubdomains'], JSON.stringify(value));
      access.setPolicy({ 'wide.example': Object.assign({}, wide, { includeSubdomains: value }) });
      assert.strictEqual(access.permission('shop.wide.example').allowed, false, JSON.stringify(value));
    }
  });

  await test('the nearest listed entry decides: an exact-only host is not widened by a parent, and a refusal still reaches down', () => {
    const wide = Object.assign({}, COMPLETE, { includeSubdomains: true, basis: 'invented: terms cover all subdomains' });
    access.setPolicy({ 'nest.example': wide, 'www.nest.example': Object.assign({}, COMPLETE) });
    assert.strictEqual(access.permission('www.nest.example').allowed, true);
    assert.strictEqual(access.permission('cdn.www.nest.example').allowed, false, 'the nearer exact-only entry decides');
    assert.strictEqual(access.permission('shop.nest.example').allowed, true);
    access.setPolicy({ 'no.example': { access: 'not-permitted', basis: 'invented' } });
    assert.strictEqual(access.permission('a.b.no.example').reason, 'not-permitted');
  });

  await test('a redirect to an uncovered sibling or child host is not followed, and nothing is asked of it', async () => {
    access.setPolicy(EXACT);
    assert.strictEqual(access.redirectProblem('https://www.exact.example/a', '/b'), null, 'the same host');
    assert.strictEqual(access.redirectProblem('https://www.exact.example/a', 'https://shop.exact.example/a'), 'redirect-not-permitted');
    assert.strictEqual(access.redirectProblem('https://www.exact.example/a', 'https://exact.example/a'), 'redirect-not-permitted');
    for (const to of ['https://shop.exact.example/p/1', 'https://exact.example/p/1', 'https://m.www.exact.example/p/1']) {
      const s = shop({ 'https://www.exact.example/p/1': { status: 301, headers: { location: to } }, [to]: { body: GARMENT } });
      const r = await charts.chartFor('https://www.exact.example/p/1', { noCache: true, fetch: s.fetch });
      assert.strictEqual(r.status, 'unavailable', to);
      const host = new URL(to).host;
      assert.ok(!s.asked.some((u) => new URL(u).host === host), `${to}: ${s.asked.join(', ')}`);
    }
    const robots = shop({ 'https://www.exact.example/robots.txt': { status: 301, headers: { location: 'https://exact.example/robots.txt' } } });
    const r = await access.check('https://www.exact.example/p/1', robots.fetch, {}, null, { noCache: true });
    assert.deepStrictEqual([r.allowed, r.reason, r.why, robots.asked.length], [false, 'robots-unavailable', 'redirect-not-permitted', 1], 'a robots.txt redirect too');
  });

  await test('a linked size guide on an uncovered host is never asked for, robots.txt included; on the same host it is read', async () => {
    access.setPolicy(EXACT);
    const linking = (href) => GARMENT.replace(/<h2>Garment[\s\S]*<\/table>/, `<a href="${href}">Size guide</a>`);
    for (const guide of ['https://help.exact.example/size-guide', 'https://exact.example/size-guide']) {
      const s = shop({ 'https://www.exact.example/p/1': { body: linking(guide) }, [guide]: { body: GARMENT } });
      const r = await charts.chartFor('https://www.exact.example/p/1', { noCache: true, fetch: s.fetch });
      const host = new URL(guide).host;
      assert.ok(!s.asked.some((u) => new URL(u).host === host), `${guide}: ${s.asked.join(', ')}`);
      assert.deepStrictEqual([r.status, r.reason, r.charts], ['unavailable', 'guide-unreadable', []], guide);
      assert.deepStrictEqual(r.guides.map((g) => [g.url, g.read, g.reason]), [[guide, false, 'unreviewed']]);
    }
    const same = shop({ 'https://www.exact.example/p/1': { body: linking('/size-guide') }, 'https://www.exact.example/size-guide': { body: GARMENT } });
    const ok = await charts.chartFor('https://www.exact.example/p/1', { noCache: true, fetch: same.fetch });
    assert.deepStrictEqual([ok.status, ok.scope], ['ok', 'linked-size-guide']);
    /* with includeSubdomains and a basis that says why, the help host is covered */
    access.setPolicy({ 'exact.example': Object.assign({}, COMPLETE, { includeSubdomains: true, basis: 'invented: the terms cover exact.example and all its subdomains' }) });
    const wide = shop({ 'https://www.exact.example/p/1': { body: linking('https://help.exact.example/size-guide') }, 'https://help.exact.example/size-guide': { body: GARMENT } });
    const read = await charts.chartFor('https://www.exact.example/p/1', { noCache: true, fetch: wide.fetch });
    assert.deepStrictEqual([read.status, read.scope], ['ok', 'linked-size-guide']);
    assert.ok(wide.asked.includes('https://help.exact.example/robots.txt'), 'its own robots.txt checked first');
  });

  console.log('\nrobots.txt (RFC 9309)');

  await test('Fynd’s own group, else `*`; longest match wins; Allow wins a tie; `*` and `$` patterns; /robots.txt always allowed', () => {
    const txt = `# comment
User-agent: *
Disallow: /checkout
Disallow: /*.pdf$
Allow: /products/public

User-agent: OtherBot
Disallow: /

User-agent: FyndSizing
User-agent: SomethingElse
Disallow: /products/
Allow: /products/E1
`;
    const groups = access.parseRobots(txt);
    const own = access.rulesFor(groups);
    assert.strictEqual(access.allowedBy(own, '/products/E123'), true, 'longer Allow');
    assert.strictEqual(access.allowedBy(own, '/products/X9'), false);
    assert.strictEqual(access.allowedBy(own, '/checkout'), true, 'Fynd’s own group replaces `*`');
    const star = access.rulesFor(access.parseRobots(txt.split('User-agent: OtherBot')[0]));
    assert.strictEqual(access.allowedBy(star, '/checkout/step'), false);
    assert.strictEqual(access.allowedBy(star, '/guide.pdf'), false);
    assert.strictEqual(access.allowedBy(star, '/guide.pdf?x=1'), true, '$ anchors the end');
    assert.strictEqual(access.allowedBy(star, '/robots.txt'), true);
    assert.strictEqual(access.allowedBy(access.rulesFor(access.parseRobots('User-agent: *\nDisallow:\n')), '/anything'), true, 'an empty Disallow allows all');
    assert.strictEqual(access.allowedBy(access.rulesFor(access.parseRobots('User-agent: *\nDisallow: /\nAllow: /\n')), '/x'), true, 'tie: Allow');
    assert.strictEqual(access.allowedBy(access.rulesFor(access.parseRobots('User-agent: *\nDisallow: /%7Eproducts\n')), '/~products/1'), false, 'percent-encoded unreserved characters match');
  });

  await test('the product token: FyndSizing in any case, with or without a version, selects Fynd’s group', () => {
    for (const agent of ['FyndSizing', 'fyndsizing', 'FYNDSIZING', 'fyndSizing', 'FyndSizing/1.0', 'fyndsizing/2.3', '  FyndSizing  ']) {
      const rules = access.rulesFor(access.parseRobots(`User-agent: *\nAllow: /\n\nUser-agent: ${agent}\nDisallow: /p/\n`));
      assert.strictEqual(access.allowedBy(rules, '/p/1'), false, agent);
      assert.strictEqual(access.allowedBy(rules, '/other'), true, agent);
    }
    assert.strictEqual(access.agentToken('FyndSizing/1.0'), access.PRODUCT_TOKEN);
    assert.strictEqual(access.agentToken('*'), '*');
  });

  await test('the outbound User-Agent still says FyndSizing/1.0, and its product token is the one robots.txt groups are matched on', () => {
    assert.match(charts.UA, /\bFyndSizing\/1\.0\b/);
    const sent = /\b(FyndSizing\/1\.0)\b/.exec(charts.UA)[1];
    assert.strictEqual(access.agentToken(sent), access.PRODUCT_TOKEN, 'a robots.txt need not name /1.0');
  });

  await test('a look-alike token is not Fynd’s: FyndSizingBot or Fynd fall back to `*`', () => {
    for (const agent of ['FyndSizingBot', 'Fynd', 'XFyndSizing', 'Fynd-Sizing']) {
      const rules = access.rulesFor(access.parseRobots(`User-agent: ${agent}\nDisallow: /\n\nUser-agent: *\nDisallow: /checkout\n`));
      assert.strictEqual(access.allowedBy(rules, '/p/1'), true, agent);
      assert.strictEqual(access.allowedBy(rules, '/checkout'), false, agent);
    }
  });

  await test('wildcard only: `*` rules apply; a robots.txt naming neither sets no rules', () => {
    const star = access.rulesFor(access.parseRobots('User-agent: *\nDisallow: /p/\nAllow: /p/public\n'));
    assert.strictEqual(access.allowedBy(star, '/p/1'), false);
    assert.strictEqual(access.allowedBy(star, '/p/public/1'), true, 'longest match wins');
    assert.strictEqual(access.allowedBy(star, '/x'), true);
    assert.deepStrictEqual(access.rulesFor(access.parseRobots('User-agent: OtherBot\nDisallow: /\n')), []);
  });

  await test('Fynd’s groups replace `*` — never merged with it — and Fynd’s own groups merge with each other', () => {
    const txt = 'User-agent: *\nDisallow: /checkout\n\nUser-agent: FyndSizing/1.0\nDisallow: /p/\n\nUser-agent: other\nUser-agent: fyndsizing\nDisallow: /cart\n';
    const rules = access.rulesFor(access.parseRobots(txt));
    assert.strictEqual(access.allowedBy(rules, '/checkout'), true, '`*` not applied');
    assert.strictEqual(access.allowedBy(rules, '/p/1'), false);
    assert.strictEqual(access.allowedBy(rules, '/cart'), false, 'both Fynd groups apply');
    assert.strictEqual(rules.length, 2);
  });

  console.log('\nthe terms review behind a permission');

  await test('a permitted entry with no review metadata at all is refused as unreviewed, naming what is missing', () => {
    access.setPolicy({ 'bare.example': { access: 'permitted' }, 'legacy.example': { access: 'permitted', basis: 'old shape: basis only' } });
    assert.deepStrictEqual(access.permission('bare.example'), { allowed: false, reason: 'unreviewed', domain: 'bare.example', incomplete: ['termsUrl', 'reviewedAt', 'reviewedBy', 'basis'] });
    assert.deepStrictEqual(access.permission('legacy.example').incomplete, ['termsUrl', 'reviewedAt', 'reviewedBy']);
  });

  await test('a complete review passes for its exact hostname, and covers no subdomain unless it says so', () => {
    assert.deepStrictEqual(access.reviewProblems(COMPLETE), []);
    access.setPolicy({ 'complete.example': COMPLETE });
    assert.deepStrictEqual(access.permission('complete.example'), { allowed: true, domain: 'complete.example' });
    assert.deepStrictEqual(access.permission('shop.complete.example'), { allowed: false, reason: 'unreviewed', domain: null, outOfScope: 'complete.example' });
    assert.deepStrictEqual(access.REVIEW_FIELDS, ['termsUrl', 'reviewedAt', 'reviewedBy', 'basis']);
  });

  await test('each review field is required on its own: missing, empty or blank, only it is named', () => {
    for (const field of access.REVIEW_FIELDS) {
      for (const value of [undefined, '', '   ', null]) {
        const entry = Object.assign({}, COMPLETE, { [field]: value });
        if (value === undefined) delete entry[field];
        assert.deepStrictEqual(access.reviewProblems(entry), [field], `${field}=${JSON.stringify(value)}`);
        access.setPolicy({ 'partial.example': entry });
        assert.deepStrictEqual([access.permission('partial.example').allowed, access.permission('partial.example').reason], [false, 'unreviewed'], field);
      }
    }
  });

  await test('invalid terms URLs, dates and review fields fail closed', () => {
    const bad = {
      termsUrl: ['http://terms.example.test/', 'ftp://terms.example.test/', '/terms', 'terms.example.test/terms', 'not a url', 'https://user:pw@terms.example.test/', 'javascript:alert(1)', 42, {}],
      reviewedAt: ['2026-02-30', '2026-13-01', '2026-00-10', '07/12/2026', '2026-12-7', '2026-12-07T10:00:00Z', ' 2026-12-07', 20261207, 'yesterday'],
      reviewedBy: [42, ['someone'], {}],
      basis: [42, true, ['clause 4']]
    };
    Object.entries(bad).forEach(([field, values]) => values.forEach((value) => {
      assert.deepStrictEqual(access.reviewProblems(Object.assign({}, COMPLETE, { [field]: value })), [field], `${field}=${JSON.stringify(value)}`);
    }));
    assert.deepStrictEqual(access.reviewProblems(Object.assign({}, COMPLETE, { access: 'Permitted' })), ['access'], 'access must be exactly permitted');
    access.setPolicy({ 'odd.example': Object.assign({}, COMPLETE, { access: 'yes' }) });
    assert.strictEqual(access.permission('odd.example').reason, 'not-permitted', 'anything but permitted is refused, as before');
  });

  await test('an entry whose review is incomplete is never fetched: no robots.txt, no page, no redirect into it', async () => {
    const half = Object.assign({}, COMPLETE);
    delete half.reviewedBy;
    access.setPolicy({ 'www.half.example': half, 'reviewed.example': PERMITTED['reviewed.example'] });
    assert.deepStrictEqual(access.permission('www.half.example').incomplete, ['reviewedBy'], 'refused for its review, not its scope');
    const s = shop({ 'https://www.half.example/robots.txt': { body: 'User-agent: *\nAllow: /\n' }, 'https://www.half.example/p/1': { body: GARMENT } });
    const r = await charts.chartFor('https://www.half.example/p/1', { noCache: true, fetch: s.fetch });
    assert.deepStrictEqual([r.status, r.reason, s.asked], ['unavailable', 'unreviewed', []]);
    const viaCheck = await access.check('https://www.half.example/p/1', s.fetch, {}, null, { noCache: true });
    assert.deepStrictEqual([viaCheck.allowed, viaCheck.reason, s.asked], [false, 'unreviewed', []]);
    assert.strictEqual(access.redirectProblem('https://www.reviewed.example/a', 'https://www.half.example/a'), 'redirect-not-permitted');
    const away = shop({ 'https://www.reviewed.example/p/1': { status: 301, headers: { location: 'https://www.half.example/p/1' } }, 'https://www.half.example/p/1': { body: GARMENT } });
    await charts.chartFor('https://www.reviewed.example/p/1', { noCache: true, fetch: away.fetch });
    assert.ok(!away.asked.some((u) => u.includes('half.example')), away.asked.join(', '));
  });

  console.log('\nhttps only, from the first address');
  access.setPolicy(PERMITTED);

  await test('an initial http address is refused before any request, robots.txt included', async () => {
    const s = shop({ 'http://www.reviewed.example/robots.txt': { body: 'User-agent: *\nAllow: /\n' }, 'http://www.reviewed.example/p/1': { body: GARMENT } });
    const viaCheck = await access.check('http://www.reviewed.example/p/1', s.fetch, {}, null, { noCache: true });
    assert.deepStrictEqual([viaCheck.allowed, viaCheck.reason], [false, 'insecure-url']);
    const r = await charts.chartFor('http://www.reviewed.example/p/1', { noCache: true, fetch: s.fetch });
    assert.deepStrictEqual([r.status, r.reason, r.charts], ['unavailable', 'insecure-url', []]);
    assert.match(r.note[0], /secure \(https:\/\/\) connection/);
    const page = await charts.fetchPage(charts.checkUrl('http://www.reviewed.example/p/1'), s.fetch, null, { noCache: true });
    assert.strictEqual(page.failed, 'insecure-url');
    assert.deepStrictEqual(s.asked, [], 'nothing asked for');
  });

  await test('other schemes are refused before any request too', async () => {
    const s = shop({});
    for (const url of ['ftp://www.reviewed.example/p/1', 'file:///etc/passwd', 'data:text/html,<table></table>', 'javascript:alert(1)', 'ws://www.reviewed.example/p/1', 'not a url']) {
      const viaCheck = await access.check(url, s.fetch, {}, null, { noCache: true });
      assert.strictEqual(viaCheck.allowed, false, url);
      const r = await charts.chartFor(url, { noCache: true, fetch: s.fetch });
      assert.deepStrictEqual([r.status, r.reason], ['unavailable', 'invalid-url'], url);
    }
    assert.deepStrictEqual(s.asked, []);
  });

  await test('an https address on the same permitted shop is still read', async () => {
    const s = shop({ 'https://www.reviewed.example/p/1': { body: GARMENT } });
    const r = await charts.chartFor('https://www.reviewed.example/p/1', { noCache: true, fetch: s.fetch });
    assert.strictEqual(r.status, 'ok');
  });

  console.log('\nthe reader, page by page');
  access.setPolicy(PERMITTED);

  await test('a permitted shop whose robots.txt allows the page: read, and its chart shown', async () => {
    const s = shop({ 'https://www.reviewed.example/robots.txt': { body: 'User-agent: *\nDisallow: /account\n' }, 'https://www.reviewed.example/p/1': { body: GARMENT } });
    const r = await charts.chartFor('https://www.reviewed.example/p/1', { noCache: true, fetch: s.fetch });
    assert.deepStrictEqual([r.status, r.charts[0].measures], ['ok', 'finished-garment']);
    assert.deepStrictEqual(s.asked, ['https://www.reviewed.example/robots.txt', 'https://www.reviewed.example/p/1'], 'robots.txt first');
  });

  await test('robots.txt disallowing the page: not fetched, and said — whether for `*` or for FyndSizing by name', async () => {
    for (const body of ['User-agent: *\nDisallow: /p/\n', 'User-agent: *\nAllow: /\n\nUser-agent: FyndSizing\nDisallow: /\n']) {
      const s = shop({ 'https://www.reviewed.example/robots.txt': { body }, 'https://www.reviewed.example/p/1': { body: GARMENT } });
      const r = await charts.chartFor('https://www.reviewed.example/p/1', { noCache: true, fetch: s.fetch });
      assert.deepStrictEqual([r.status, r.reason, r.charts], ['unavailable', 'robots-disallowed', []]);
      assert.deepStrictEqual(s.asked, ['https://www.reviewed.example/robots.txt'], 'the page itself never asked for');
      assert.match(r.note[0], /robots\.txt asks automated readers not to fetch this page/);
    }
  });

  await test('a robots.txt that can’t be read (5xx, 429, no answer) means nothing is fetched; one that doesn’t exist (404) sets no rules', async () => {
    for (const robots of [{ status: 503 }, { status: 500 }, { status: 429 }, { throws: 'reset' }]) {
      const s = shop({ 'https://www.reviewed.example/robots.txt': robots, 'https://www.reviewed.example/p/1': { body: GARMENT } });
      const r = await charts.chartFor('https://www.reviewed.example/p/1', { noCache: true, fetch: s.fetch });
      assert.deepStrictEqual([r.reason, s.asked.length], ['robots-unavailable', 1], JSON.stringify(robots));
    }
    const none = shop({ 'https://www.reviewed.example/robots.txt': { status: 404 }, 'https://www.reviewed.example/p/1': { body: GARMENT } });
    assert.strictEqual((await charts.chartFor('https://www.reviewed.example/p/1', { noCache: true, fetch: none.fetch })).status, 'ok');
  });

  await test('robots.txt alone is never permission: an unreviewed or forbidden shop is not fetched at all, robots.txt included', async () => {
    for (const host of ['www.unreviewed.example', 'www.forbidden.example']) {
      const s = shop({ [`https://${host}/robots.txt`]: { body: 'User-agent: *\nAllow: /\n' }, [`https://${host}/p/1`]: { body: GARMENT } });
      const r = await charts.chartFor(`https://${host}/p/1`, { noCache: true, fetch: s.fetch });
      assert.deepStrictEqual([r.status, r.reason, s.asked], ['unavailable', host.includes('forbidden') ? 'not-permitted' : 'unreviewed', []], host);
      assert.ok(r.note.some((n) => /You can open the original product page/.test(n)), 'the shopper is pointed to the page itself');
    }
  });

  await test('a redirect is checked again: to an unreviewed site, or to a path robots.txt disallows, it is not followed', async () => {
    const away = shop({ 'https://www.reviewed.example/p/1': { status: 301, headers: { location: 'https://www.elsewhere.example/p/1' } }, 'https://www.elsewhere.example/p/1': { body: GARMENT } });
    const r1 = await charts.chartFor('https://www.reviewed.example/p/1', { noCache: true, fetch: away.fetch });
    assert.strictEqual(r1.reason, 'unreviewed');
    assert.ok(!away.asked.some((u) => u.startsWith('https://www.elsewhere.example')));
    const inside = shop({ 'https://www.reviewed.example/robots.txt': { body: 'User-agent: *\nDisallow: /private/\n' }, 'https://www.reviewed.example/p/1': { status: 302, headers: { location: '/private/p/1' } }, 'https://www.reviewed.example/private/p/1': { body: GARMENT } });
    const r2 = await charts.chartFor('https://www.reviewed.example/p/1', { noCache: true, fetch: inside.fetch });
    assert.strictEqual(r2.reason, 'robots-disallowed');
    assert.ok(!inside.asked.includes('https://www.reviewed.example/private/p/1'));
  });

  await test('a size guide robots.txt disallows is not read: the page says it links a guide that couldn’t be read', async () => {
    const page = GARMENT.replace(/<h2>Garment[\s\S]*<\/table>/, '<a href="/size-guide">Size guide</a>');
    const s = shop({ 'https://www.reviewed.example/robots.txt': { body: 'User-agent: *\nDisallow: /size-guide\n' }, 'https://www.reviewed.example/p/1': { body: page }, 'https://www.reviewed.example/size-guide': { body: GARMENT } });
    const r = await charts.chartFor('https://www.reviewed.example/p/1', { noCache: true, fetch: s.fetch });
    assert.ok(!s.asked.includes('https://www.reviewed.example/size-guide'), s.asked.join(' '));
    assert.strictEqual(r.status, 'unavailable');
    assert.strictEqual(r.charts.length, 0);
  });

  console.log('\nwhat a shopper gets, as deployed');
  access.setPolicy(null);

  await test('the five UNIQLO products: the four with records answer from them, unchanged, with nothing fetched; the one without says so', async () => {
    const s = shop({});
    /* each record's own status: the UNIQLO pair is pending review */
    const expect = { 'E475378-000': 'unverified', 'E475377-000': 'unverified', 'E471808-000': 'unverified', 'E455365-000': 'unverified' };
    for (const code of ['E475378-000', 'E475377-000', 'E471808-000', 'E455365-000', 'E429066-000']) {
      const r = await charts.chartFor(`https://www.uniqlo.com/us/en/products/${code}/00`, { noCache: true, fetch: s.fetch });
      if (expect[code]) {
        assert.deepStrictEqual([r.status, r.from, r.verification], ['ok', 'fynd-record', expect[code]], code);
        assert.ok(r.charts.length > 0, code);
      } else {
        assert.deepStrictEqual([r.status, r.reason, r.charts], ['unavailable', 'unreviewed', []], code);
      }
    }
    assert.deepStrictEqual(s.asked, [], 'no UNIQLO page, and no robots.txt, was requested');
  });

  await test('a body-only record (Nike) keeps its chart and says the product’s own measurements weren’t looked for — not that the page failed', async () => {
    const s = shop({});
    const r = await charts.chartFor('https://www.nike.com/t/club-mens-fleece-crew-RU1Il4yl/FN3886-010', { noCache: true, fetch: s.fetch });
    assert.deepStrictEqual([r.status, r.from, s.asked], ['ok', 'fynd-record', []]);
    assert.ok(r.charts.length > 0 && r.charts.every((c) => c.measures === 'body'));
    assert.ok(r.note.some((n) => /weren’t looked for: Fynd doesn’t read Nike’s pages without confirmed permission\./.test(n)), r.note.join('\n'));
  });

  await test('another shop’s link: nothing fetched, an honest unavailable, and the page linked', async () => {
    const s = shop({});
    const r = await charts.chartFor('https://www.gap.com/browse/product.do?pid=821270112', { noCache: true, fetch: s.fetch });
    assert.deepStrictEqual([r.status, r.reason, r.charts, s.asked], ['unavailable', 'unreviewed', [], []]);
    assert.strictEqual(r.source.url, 'https://www.gap.com/browse/product.do?pid=821270112');
    assert.match(r.note[0], /hasn’t confirmed that this retailer allows its pages to be read automatically/);
  });

  console.log('\nredirects, checked before they are followed');

  access.setPolicy(PERMITTED);
  const robotsAt = (routes) => shop(routes);
  const PAGE = 'https://www.reviewed.example/p/1';

  await test('robots.txt redirected to another, unreviewed domain: not followed (nothing asked of it), and the page is not fetched', async () => {
    const s = robotsAt({ 'https://www.reviewed.example/robots.txt': { status: 301, headers: { location: 'https://cdn.unreviewed.example/robots.txt' } }, 'https://cdn.unreviewed.example/robots.txt': { body: 'User-agent: *\nAllow: /\n' } });
    const r = await access.check(PAGE, s.fetch, {}, null, { noCache: true });
    assert.deepStrictEqual([r.allowed, r.reason, r.why], [false, 'robots-unavailable', 'redirect-not-permitted']);
    assert.deepStrictEqual(s.asked, ['https://www.reviewed.example/robots.txt']);
    const page = shop(Object.assign({}, { 'https://www.reviewed.example/robots.txt': { status: 301, headers: { location: 'https://cdn.unreviewed.example/robots.txt' } } }, { [PAGE]: { body: GARMENT } }));
    const shown = await charts.chartFor(PAGE, { noCache: true, fetch: page.fetch });
    assert.strictEqual(shown.reason, 'robots-unavailable');
    assert.ok(!page.asked.includes(PAGE), 'the page itself never asked for');
  });

  await test('robots.txt redirected to a forbidden domain: not followed', async () => {
    const s = robotsAt({ 'https://www.reviewed.example/robots.txt': { status: 302, headers: { location: 'https://www.forbidden.example/robots.txt' } } });
    const r = await access.check(PAGE, s.fetch, {}, null, { noCache: true });
    assert.deepStrictEqual([r.allowed, r.why, s.asked.length], [false, 'redirect-not-permitted', 1]);
  });

  await test('robots.txt redirected from https to http, or to another scheme: not followed', async () => {
    for (const location of ['http://www.reviewed.example/robots.txt', 'ftp://www.reviewed.example/robots.txt', 'javascript:alert(1)', 'https://user:pw@www.reviewed.example/robots.txt']) {
      const s = robotsAt({ 'https://www.reviewed.example/robots.txt': { status: 301, headers: { location } } });
      const r = await access.check(PAGE, s.fetch, {}, null, { noCache: true });
      assert.strictEqual(r.allowed, false, location);
      assert.ok(['insecure-redirect', 'bad-redirect'].includes(r.why), `${location}: ${r.why}`);
      assert.strictEqual(s.asked.length, 1, location);
    }
  });

  await test('robots.txt redirected within the permitted domain (www to its apex, or a subdomain): followed, and its rules applied', async () => {
    const s = robotsAt({ 'https://www.reviewed.example/robots.txt': { status: 301, headers: { location: 'https://reviewed.example/robots.txt' } }, 'https://reviewed.example/robots.txt': { body: 'User-agent: *\nDisallow: /p/\n' } });
    const r = await access.check(PAGE, s.fetch, {}, null, { noCache: true });
    assert.deepStrictEqual([r.allowed, r.reason], [false, 'robots-disallowed'], 'the redirected robots.txt is the one obeyed');
    assert.deepStrictEqual(s.asked, ['https://www.reviewed.example/robots.txt', 'https://reviewed.example/robots.txt']);
  });

  await test('robots.txt redirect limit: past it, nothing is fetched (fail closed)', async () => {
    const routes = {};
    for (let i = 0; i <= access.ROBOTS_MAX_REDIRECTS + 1; i += 1) routes[i ? `https://www.reviewed.example/r${i}` : 'https://www.reviewed.example/robots.txt'] = { status: 302, headers: { location: `https://www.reviewed.example/r${i + 1}` } };
    const s = robotsAt(routes);
    const r = await access.check(PAGE, s.fetch, {}, null, { noCache: true });
    assert.deepStrictEqual([r.allowed, r.why], [false, 'too-many-redirects']);
    assert.strictEqual(s.asked.length, access.ROBOTS_MAX_REDIRECTS + 1);
  });

  await test('redirectProblem: the one rule for a redirect before it is followed', () => {
    assert.strictEqual(access.redirectProblem('https://www.reviewed.example/a', '/b'), null, 'relative, same host');
    assert.strictEqual(access.redirectProblem('https://www.reviewed.example/a', 'https://shop.reviewed.example/b'), null, 'a subdomain of the permitted domain');
    assert.strictEqual(access.redirectProblem('http://www.reviewed.example/a', 'https://www.reviewed.example/a'), null, 'an upgrade');
    assert.strictEqual(access.redirectProblem('https://www.reviewed.example/a', 'http://www.reviewed.example/a'), 'insecure-redirect');
    assert.strictEqual(access.redirectProblem('https://www.reviewed.example/a', 'https://www.unreviewed.example/a'), 'redirect-not-permitted');
    assert.strictEqual(access.redirectProblem('https://www.reviewed.example/a', 'https://reviewed.example.evil.test/a'), 'redirect-not-permitted', 'a look-alike');
    assert.strictEqual(access.redirectProblem('https://www.reviewed.example/a', 'data:text/html,x'), 'bad-redirect');
    assert.strictEqual(access.redirectProblem('not a url', '/b'), 'bad-redirect');
  });

  await test('a page redirect to an unapproved domain is never fetched — nor its robots.txt — whatever the status code', async () => {
    for (const status of [301, 302, 303, 307, 308]) {
      const s = shop({ [PAGE]: { status, headers: { location: 'https://www.unreviewed.example/p/1' } }, 'https://www.unreviewed.example/p/1': { body: GARMENT } });
      const r = await charts.chartFor(PAGE, { noCache: true, fetch: s.fetch });
      assert.strictEqual(r.status, 'unavailable', String(status));
      assert.ok(!s.asked.some((u) => u.includes('unreviewed.example')), `${status}: ${s.asked.join(', ')}`);
    }
  });

  await test('a page redirect from https to http is not followed, even on the same permitted host', async () => {
    const s = shop({ [PAGE]: { status: 301, headers: { location: 'http://www.reviewed.example/p/1' } }, 'http://www.reviewed.example/p/1': { body: GARMENT } });
    const r = await charts.chartFor(PAGE, { noCache: true, fetch: s.fetch });
    assert.strictEqual(r.status, 'unavailable');
    assert.ok(!s.asked.includes('http://www.reviewed.example/p/1'));
    assert.ok(!s.asked.includes('http://www.reviewed.example/robots.txt'));
  });

  await test('page redirect limit: past it, nothing more is fetched', async () => {
    const routes = { [PAGE]: { status: 302, headers: { location: 'https://www.reviewed.example/h1' } } };
    for (let i = 1; i <= charts.MAX_REDIRECTS + 2; i += 1) routes[`https://www.reviewed.example/h${i}`] = { status: 302, headers: { location: `https://www.reviewed.example/h${i + 1}` } };
    const s = shop(routes);
    const r = await charts.chartFor(PAGE, { noCache: true, fetch: s.fetch });
    assert.strictEqual(r.status, 'unavailable');
    const pages = s.asked.filter((u) => !u.endsWith('/robots.txt'));
    assert.strictEqual(pages.length, charts.MAX_REDIRECTS + 1, pages.join(', '));
  });

  await test('an approved redirect within the permitted domain is still followed, its robots.txt checked first', async () => {
    const s = shop({ [PAGE]: { status: 301, headers: { location: '/p/1-new' } }, 'https://www.reviewed.example/p/1-new': { body: GARMENT } });
    const r = await charts.chartFor(PAGE, { noCache: true, fetch: s.fetch });
    assert.strictEqual(r.status, 'ok');
    /* uncached here, so robots.txt is read again before the redirected address */
    assert.deepStrictEqual(s.asked, ['https://www.reviewed.example/robots.txt', PAGE, 'https://www.reviewed.example/robots.txt', 'https://www.reviewed.example/p/1-new']);
  });

  await test('the reader identifies itself as FyndSizing on every request, robots.txt included', async () => {
    const seen = [];
    const s = shop({ [PAGE]: { body: GARMENT } });
    const spy = async (url, init) => { seen.push([url, init && init.headers && init.headers['User-Agent']]); return s.fetch(url, init); };
    await charts.chartFor(PAGE, { noCache: true, fetch: spy });
    assert.ok(seen.length >= 2);
    seen.forEach(([url, ua]) => assert.ok(/FyndSizing\//.test(ua || ''), `${url}: ${ua}`));
    assert.strictEqual(charts.UA, seen[0][1]);
  });

  access.setPolicy(null);
  await test('as deployed, still no retailer domain is permitted after these checks', () => {
    assert.deepStrictEqual(Object.keys(access.DOMAINS), []);
    assert.strictEqual(access.redirectProblem('https://www.uniqlo.com/us/en/', 'https://www.uniqlo.com/us/en/x'), 'redirect-not-permitted');
    const source = require('fs').readFileSync(require.resolve('../api/_sizing/page-access'), 'utf8');
    assert.strictEqual((source.match(/^const DOMAINS = \{\};\r?$/gm) || []).length, 1, 'the production declaration is exactly `const DOMAINS = {};`');
  });

  console.log(`\n${passed} passed, ${failures.length} failed`);
  if (failures.length) process.exit(1);
})();
