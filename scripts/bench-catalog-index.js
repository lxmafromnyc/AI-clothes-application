#!/usr/bin/env node
/* =========================================================
   Fynd — how the catalogue search holds up at 1,000, 10,000 and 50,000
   products, measured on this machine

     node scripts/bench-catalog-index.js [--sizes 1000,10000,50000] [--merchants 50] [--repeat 10]
     node scripts/bench-catalog-index.js --brand-counts 50,100,101,250,500 [--per-brand 20]

   Offline and keyless. Unlike the other bench-* scripts it calls no API:
   it writes synthetic FIXTURE merchants and their catalogues to the
   operating system's temporary folder (never under api/_catalog/data,
   never committed), lists them the way a test does (FYND_TEST_MERCHANTS
   and FYND_CATALOG_<ID>, which a deployment ignores), and measures each
   layout in a fresh Node process, so one size's memory and warm caches
   never leak into the next:

     one        all N products in one merchant's catalogue
     spread     the same N products across --merchants merchants

   For each it reports, from that process:
     load       requiring api/_sizing/brands: reading every catalogue and
                re-checking every product (api/_catalog/store.js), as a
                cold function does once
     build      the brand menu and the first search, which build each
                brand's index once
     heap       heap used after a forced GC, before loading and after the
                first search (node --expose-gc)
     search     each of the queries below, --repeat times, through
                browseAll (one request, every brand) and, for "one",
                browse (the brand's own route): median, 95th percentile, max
     deep page  a page far into the results (offset near the end)
     cold       the whole process, from start to the first answer

   With --brand-counts, one layout per count of merchants (--per-brand
   products each) instead, and for each: whether one search across every
   brand (no ids) answers for every merchant — none left out — its time,
   and the size of its JSON response; and that naming more than 100 ids
   is the only thing refused (the optional filter's own limit).

   These are local measurements on one machine. They say nothing about a
   deployed function's speed or memory: run the same queries against a
   deployment to know that. Not part of CI (scripts/ci-tests.js runs
   test-*.js only).
   ========================================================= */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const REPO = path.join(__dirname, '..');
const QUERIES = ['hoodie', 'black hoodie', 'crew neck sweatshirt', 'tshirt', 'slim fit jeans', 'merino', 'organic cotton', 'navy', 'zip', 'heavyweight', 'boxy tee', 'lined', 'xx', '', 'nothing-matches-this'];

/* ---------- the synthetic catalogue (FIXTURE products, on .example hosts) ---------- */
const NOUNS = [['Hoodie', 'Fleece', 'sweatshirts-hoodies'], ['Crew Neck Sweatshirt', 'Fleece', 'sweatshirts-hoodies'], ['Pocket Tee', 'Tees', 'tshirts'], ['Boxy Tee', 'Tees', 'tshirts'], ['Slim Fit Jeans', 'Jeans', 'jeans'], ['Merino Sweater', 'Knitwear', 'knitwear'], ['Field Jacket', 'Outerwear', 'outerwear'], ['Oxford Shirt', 'Shirts', 'shirts'], ['Jogger', 'Pants', 'pants'], ['Zip Hoodie', 'Fleece', 'sweatshirts-hoodies']];
const ADJ = ['Heavyweight', 'Organic Cotton', 'Lined', 'Relaxed', 'Oversized', 'Washed', 'Garment-Dyed', 'Brushed', 'Recycled', 'Classic', 'Vintage', 'Everyday'];
const COLOURS = [['BLK', 'Black'], ['NVY', 'Navy'], ['GRY', 'Heather Grey'], ['OLV', 'Olive'], ['WHT', 'Off White'], ['RED', 'Burgundy']];
const SIZES = ['XS', 'S', 'M', 'L', 'XL', 'XXL'];
const LINES = ['men', 'women', 'unisex'];

function product(i, host, imageHost) {
  const [noun, , category] = NOUNS[i % NOUNS.length];
  const adj = ADJ[Math.floor(i / NOUNS.length) % ADJ.length];
  const code = `BENCH-${String(i).padStart(6, '0')}`;
  const colours = COLOURS.filter((_, k) => (i + k) % 3 === 0).slice(0, 3);
  const cols = colours.length ? colours : [COLOURS[i % COLOURS.length]];
  return {
    code,
    name: `${adj} ${noun} ${i % 97}`,
    url: `https://${host}/products/${code}`,
    category,
    line: LINES[i % LINES.length],
    brand: 'FIXTURE Bench',
    images: [`https://${imageHost}/p/${code}/1.jpg`],
    colours: cols.map(([c, name]) => ({ code: c, name, image: `https://${imageHost}/p/${code}/${c}.jpg` })),
    sizes: SIZES.slice(i % 2, SIZES.length - (i % 3 === 0 ? 1 : 0)),
    price: { currency: 'USD', amount: 2000 + (i % 80) * 100, was: null },
    availability: i % 7 === 0 ? 'out_of_stock' : 'in_stock',
    description: `A ${adj.toLowerCase()} ${noun.toLowerCase()} made for everyday wear.`
  };
}

function writeMerchants(dir, total, merchants) {
  const configs = [];
  const env = {};
  const per = Math.ceil(total / merchants);
  for (let m = 0; m < merchants; m += 1) {
    const id = `bench-${String(m).padStart(3, '0')}-fixture`;
    const host = `www.bench${m}.example`;
    const imageHost = `images.bench${m}.example`;
    const config = {
      format: 'fynd-merchant', version: 1, fixture: true,
      about: 'FIXTURE — a synthetic merchant for scripts/bench-catalog-index.js, written to the temporary folder only.',
      id, name: `FIXTURE Bench ${m}`, market: 'US', currency: 'USD', brands: ['FIXTURE Bench'],
      productPages: { hosts: [host], codeInPath: true }, imageHosts: [imageHost],
      authorization: { grantedBy: 'FIXTURE — nobody', reference: `FIXTURE bench ${m}`, grantedAt: '2026-01-01', expiresAt: null, licensedFields: ['images', 'colours', 'sizes', 'price', 'stock', 'description'] }
    };
    const products = [];
    for (let i = m * per; i < Math.min(total, (m + 1) * per); i += 1) products.push(product(i, host, imageHost));
    const catalog = {
      format: 'fynd-catalog', version: 1, source: id, merchant: id, fixture: true,
      authorization: { reference: config.authorization.reference }, licensed: config.authorization.licensedFields,
      lastSuccessfulSync: new Date().toISOString(), products
    };
    const cfgFile = path.join(dir, `${id}.config.json`);
    const catFile = path.join(dir, `${id}.catalog.json`);
    fs.writeFileSync(cfgFile, JSON.stringify(config));
    fs.writeFileSync(catFile, JSON.stringify(catalog));
    configs.push(cfgFile);
    env[`FYND_CATALOG_${id.toUpperCase().replace(/[^A-Z0-9]/g, '_')}`] = catFile;
  }
  env.FYND_TEST_MERCHANTS = configs.join(',');
  return env;
}

/* ---------- one measurement, in its own process ---------- */
function child(spec) {
  const started = Number(process.env.BENCH_STARTED);
  const heap = () => { global.gc(); return process.memoryUsage().heapUsed; };
  const heapBefore = heap();
  let t = process.hrtime.bigint();
  const brands = require(path.join(REPO, 'api/_sizing/brands'));
  const loadMs = Number(process.hrtime.bigint() - t) / 1e6;
  /* the brand menu and the first search build every brand's index (lazily, once) */
  t = process.hrtime.bigint();
  const listed = brands.list().reduce((n, b) => n + b.count, 0);
  const first = brands.browseAll({ q: 'hoodie', limit: '8' });
  const buildMs = Number(process.hrtime.bigint() - t) / 1e6;
  const coldMs = Date.now() - started;
  const heapAfter = heap();
  const time = (fn) => { const s = process.hrtime.bigint(); fn(); return Number(process.hrtime.bigint() - s) / 1e6; };
  const stats = (xs) => { const s = xs.slice().sort((a, b) => a - b); const q = (p) => s[Math.min(s.length - 1, Math.floor(p * s.length))]; return { median: +q(0.5).toFixed(3), p95: +q(0.95).toFixed(3), max: +s[s.length - 1].toFixed(3), runs: s.length }; };
  const all = [];
  for (let r = 0; r < spec.repeat; r += 1) QUERIES.forEach((q) => all.push(time(() => brands.browseAll({ q, limit: '8' }))));
  const result = { layout: spec.layout, products: spec.total, merchants: spec.merchants, listed, loadMs: +loadMs.toFixed(1), buildMs: +buildMs.toFixed(1), coldMs, heapMB: { before: +(heapBefore / 1048576).toFixed(1), after: +(heapAfter / 1048576).toFixed(1) }, browseAll: stats(all), firstAnswers: first.answers.length };
  const bench = brands.BRANDS.filter((b) => /^bench-/.test(b.id));
  if (spec.layout === 'brands') {
    /* every merchant has hoodies: one search, no ids, must answer for every one of them */
    const answer = brands.browseAll({ q: 'hoodie', limit: '8' });
    const answered = new Set(answer.answers.map((a) => a.brand.id));
    result.brandsListed = bench.length;
    result.brandsAnswered = bench.filter((b) => answered.has(b.id)).length;
    result.missing = bench.filter((b) => !answered.has(b.id)).map((b) => b.id).slice(0, 10);
    result.responseKB = +(Buffer.byteLength(JSON.stringify(answer)) / 1024).toFixed(1);
    result.productsSent = answer.answers.reduce((n, a) => n + a.products.length, 0);
    result.coverageLines = [answer.coverage.length, answer.coverageCount];
    result.trimmed = answer.trimmed;
    const hoodie = [];
    for (let r = 0; r < spec.repeat; r += 1) hoodie.push(time(() => JSON.stringify(brands.browseAll({ q: 'hoodie', limit: '8' }))));
    result.hoodieAll = stats(hoodie);
    /* the optional filter: up to 100 ids answer; more is refused by the route (size-recommendation.js) */
    result.idsFilter100 = brands.browseAll({ q: 'hoodie', limit: '8' }, bench.slice(0, 100).map((b) => b.id)).asked;
  }
  if (spec.layout === 'one') {
    const one = [];
    for (let r = 0; r < spec.repeat; r += 1) QUERIES.forEach((q) => one.push(time(() => brands.browse(bench[0], { q, limit: '24' }))));
    result.browse = stats(one);
    const deep = [];
    const offset = String(Math.max(0, spec.total - 30));
    for (let r = 0; r < spec.repeat * 5; r += 1) deep.push(time(() => brands.browse(bench[0], { limit: '24', offset })));
    result.deepPage = Object.assign(stats(deep), { offset: Number(offset) });
  }
  process.stdout.write(JSON.stringify(result));
}

function measure(layout, total, merchants, repeat) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fynd-bench-'));
  try {
    const env = Object.assign({ PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT, HOME: process.env.HOME, BENCH_STARTED: String(Date.now()) }, writeMerchants(dir, total, merchants));
    const r = spawnSync(process.execPath, ['--expose-gc', __filename, '--child', JSON.stringify({ layout, total, merchants, repeat })], { cwd: REPO, env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    if (r.status !== 0) { process.stderr.write(r.stderr); throw new Error(`${layout} ${merchants}: the measuring process failed`); }
    return JSON.parse(r.stdout);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function brandCounts() {
  const counts = arg('brand-counts', '50,100,101,250,500').split(',').map(Number).filter((n) => Number.isInteger(n) && n > 0);
  const per = Number(arg('per-brand', '20'));
  const repeat = Number(arg('repeat', '10'));
  const results = counts.map((n) => measure('brands', n * per, n, repeat));
  console.log(`Node ${process.version}, ${os.cpus()[0] && os.cpus()[0].model}, ${os.platform()} — local measurements, not a deployment's`);
  results.forEach((r) => {
    console.log(`\n${r.merchants} merchants × ${per} products (${r.products} products)`);
    console.log(`  every merchant answered: ${r.brandsAnswered} of ${r.brandsListed}${r.missing.length ? ` — missing ${r.missing.join(', ')}` : ''}`);
    console.log(`  load ${r.loadMs} ms · brand menu + first search ${r.buildMs} ms · cold process to first answer ${r.coldMs} ms · heap ${r.heapMB.before} → ${r.heapMB.after} MB`);
    console.log(`  "hoodie" across every brand: median ${r.hoodieAll.median} ms · p95 ${r.hoodieAll.p95} ms · ${r.productsSent} products, ${r.responseKB} KB of JSON · coverage lines ${r.coverageLines[0]} for ${r.coverageLines[1]} brands${r.trimmed ? ` · trimmed to ${r.trimmed.share} each (${r.trimmed.held} held back)` : ''}`);
    console.log(`  the 15 queries: median ${r.browseAll.median} ms · p95 ${r.browseAll.p95} ms · ids filter of 100 asked ${r.idsFilter100}`);
  });
  if (arg('json', null)) fs.writeFileSync(arg('json'), `${JSON.stringify(results, null, 2)}\n`);
}

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

function main() {
  if (process.argv[2] === '--child') return child(JSON.parse(process.argv[3]));
  if (arg('brand-counts', null)) return brandCounts();
  const sizes = arg('sizes', '1000,10000,50000').split(',').map(Number).filter((n) => Number.isInteger(n) && n > 0);
  const spreadAcross = Number(arg('merchants', '50'));
  const repeat = Number(arg('repeat', '10'));
  const results = [];
  for (const total of sizes) {
    for (const [layout, merchants] of [['one', 1], ['spread', spreadAcross]]) {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fynd-bench-'));
      try {
        const env = Object.assign({ PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT, HOME: process.env.HOME, BENCH_STARTED: String(Date.now()) }, writeMerchants(dir, total, merchants));
        const r = spawnSync(process.execPath, ['--expose-gc', __filename, '--child', JSON.stringify({ layout, total, merchants, repeat })], { cwd: REPO, env, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
        if (r.status !== 0) { process.stderr.write(r.stderr); throw new Error(`${layout} ${total}: the measuring process failed`); }
        results.push(JSON.parse(r.stdout));
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  }
  console.log(`Node ${process.version}, ${os.cpus()[0] && os.cpus()[0].model}, ${os.platform()} — local measurements, not a deployment's`);
  results.forEach((r) => {
    console.log(`\n${r.products} products, ${r.layout === 'one' ? 'one merchant' : `${r.merchants} merchants`} (listed ${r.listed} incl. Fynd's own)`);
    console.log(`  load ${r.loadMs} ms · brand menu + first search (index build) ${r.buildMs} ms · cold process to first answer ${r.coldMs} ms`);
    console.log(`  heap ${r.heapMB.before} MB → ${r.heapMB.after} MB`);
    console.log(`  browseAll (every brand, one request) median ${r.browseAll.median} ms · p95 ${r.browseAll.p95} ms · max ${r.browseAll.max} ms over ${r.browseAll.runs} queries`);
    if (r.browse) console.log(`  browse (one brand) median ${r.browse.median} ms · p95 ${r.browse.p95} ms · max ${r.browse.max} ms`);
    if (r.deepPage) console.log(`  deep page (offset ${r.deepPage.offset}) median ${r.deepPage.median} ms · p95 ${r.deepPage.p95} ms`);
  });
  if (arg('json', null)) fs.writeFileSync(arg('json'), `${JSON.stringify(results, null, 2)}\n`);
}

main();
