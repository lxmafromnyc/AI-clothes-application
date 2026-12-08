/* =========================================================
   Fynd — test helper: an invented shop for the evidence pipeline suites

   TEST FIXTURE ONLY. Every number, name, code (E000001-000) and Product
   ID below is invented; none is UNIQLO's or any brand's. The page copies
   only the shape of UNIQLO US's Size Guide drawer, as scripts/
   evidence-adapters.js describes it (its data-testid hooks, its two tabs,
   its CM / IN radios), so the uniqlo-us adapter can be exercised offline.
   It is served from an in-process transport — no request leaves the
   machine — under an injected test policy; api/_sizing/page-access.js
   DOMAINS stays empty.

   Used by scripts/test-evidence-capture.js, test-evidence-extract.js and
   test-evidence-compare.js.
   ========================================================= */

'use strict';

const SIZES = ['XXS', 'XS', 'S', 'M', 'L', 'XL', 'XXL', '3XL'];
const CODE = 'E000001-000';
const PRODUCT_URL = `https://www.uniqlo.com/us/en/products/${CODE}/00`;
const TITLE = 'TEST FIXTURE Tee | invented, offline';
const PRODUCT_IDS = ['900001', '900002'];
const HEADINGS = { bodyLength: 'Length (back)', shoulderWidth: 'Shoulder width (seam to seam)', chestWidth: 'Chest', sleeveLength: 'Sleeve Length (center back)' };
const ORDER = ['bodyLength', 'shoulderWidth', 'chestWidth', 'sleeveLength'];

/* invented values; the cm tables round to the inch tables, as a brand's would */
const GARMENT = {
  in: { bodyLength: [25, 26, 27, 28, 29, 30, 30, 31], shoulderWidth: [16, 16.5, 17, 17.5, 18, 18.5, 19, 19.5], chestWidth: [18, 19, 20, 21, 22, 23, 24, 25], sleeveLength: [15, 15.5, 16, 16.5, 17, 17.5, 18, 18.5] },
  cm: { bodyLength: [63.5, 66, 68.5, 71, 73.5, 76, 76.5, 79], shoulderWidth: [40.5, 42, 43, 44.5, 45.5, 47, 48.5, 49.5], chestWidth: [45.5, 48.5, 51, 53.5, 56, 58.5, 61, 63.5], sleeveLength: [38, 39.5, 40.5, 42, 43, 44.5, 45.5, 47] }
};
const BODY = {
  in: [[30, 33], [32, 35], [35, 38], [38, 41], [41, 44], [44, 47], [47, 50], [50, 53]],
  cm: [[76, 84], [81, 89], [89, 97], [97, 104], [104, 112], [112, 119], [119, 127], [127, 135]]
};
const FR = { 0.25: '¼', 0.5: '½', 0.75: '¾' };
const fmt = (v) => { const w = Math.floor(v); const f = Math.round((v - w) * 100) / 100; return f ? (FR[f] ? `${w} ${FR[f]}` : String(v)) : String(w); };

/* the record Fynd would hold for the invented product: every value as the fixture shows it in inches */
function fixtureRecord(base) {
  const r = JSON.parse(JSON.stringify(base));
  r.id = 'fixture-e000001-test-tee-us';
  r.product = Object.assign({}, r.product, { name: 'TEST FIXTURE Tee', pageTitle: TITLE, code: CODE, url: PRODUCT_URL });
  delete r.product.retailerProductId;
  delete r.product.audience;
  r.charts.body.source = PRODUCT_URL;
  r.charts.body.dimensions.chest.methodSource.url = PRODUCT_URL;
  r.charts.garment.source = PRODUCT_URL;
  r.charts.body.sizes = {};
  r.charts.garment.sizes = {};
  SIZES.forEach((s, i) => {
    const [min, max] = BODY.in[i];
    r.charts.body.sizes[s] = { chest: { min, max, text: `${fmt(min)} - ${fmt(max)}` } };
    r.charts.garment.sizes[s] = {};
    ORDER.forEach((d) => { r.charts.garment.sizes[s][d] = { value: GARMENT.in[d][i], text: fmt(GARMENT.in[d][i]) }; });
  });
  r.sources = [{ url: PRODUCT_URL, what: 'TEST FIXTURE', retrievedAt: '2026-12-03' }, r.sources[1]];
  r.notes = ['TEST FIXTURE: an invented product for the evidence pipeline suites.'];
  delete r.capture;
  delete r.review;
  r.verification = { status: 'unverified', checkedBy: null, checkedAt: null };
  return r;
}

/* the product page, its Size Guide drawn by its own script on request */
function pageHtml(opts) {
  const o = opts || {};
  const sizes = o.sizes || SIZES;
  const data = { sizes, garment: GARMENT, body: BODY, headings: ORDER.map((d) => HEADINGS[d]), order: ORDER, brokenUnit: Boolean(o.brokenUnit) };
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>${TITLE}</title>
<link rel="canonical" href="${PRODUCT_URL}">
<link rel="stylesheet" href="https://www.uniqlo.com/us/en/fixture.css">
</head><body>
<!-- TEST FIXTURE: invented page, offline -->
<main>
  <h1>TEST FIXTURE Tee</h1>
  <p>Product ID: ${PRODUCT_IDS.join(',')}</p>
  ${o.construction ? `<p>${o.construction}</p>` : ''}
  <img src="https://images.unreviewed.example/tee.png" alt="">
  <img src="https://www.uniqlo.com/us/en/moved.png" alt="">
  <span id="opener" role="button" tabindex="0">Size Guide</span>
  <div id="slot"></div>
</main>
<script>
window.__fyndRetailerScriptRan = true;
(function () {
  var D = ${JSON.stringify(data)};
  var FR = { '0.25': '¼', '0.5': '½', '0.75': '¾' };
  function fmt(v) { var w = Math.floor(v); var f = Math.round((v - w) * 100) / 100; return f ? (FR[String(f)] ? w + ' ' + FR[String(f)] : String(v)) : String(w); }
  var tab = 'product', unit = 'in';
  function table() {
    var rows = '';
    if (tab === 'product') {
      rows += '<tr><th>Size</th>' + D.headings.map(function (h) { return '<th>' + h + '</th>'; }).join('') + '</tr>';
      D.sizes.forEach(function (s, i) { rows += '<tr><td>' + s + '</td>' + D.order.map(function (d) { var v = D.garment[unit][d][i]; return '<td>' + (unit === 'cm' ? String(v) : fmt(v)) + '</td>'; }).join('') + '</tr>'; });
    } else {
      rows += '<tr><th>Size</th><th>Chest</th></tr>';
      D.sizes.forEach(function (s, i) { var r = D.body[unit][i]; var a = unit === 'cm' ? String(r[0]) : fmt(r[0]); var b = unit === 'cm' ? String(r[1]) : fmt(r[1]); rows += '<tr><td>' + s + '</td><td><span>' + a + ' - ' + b + '</span><span class="sr-only">' + a + ' to ' + b + '</span></td></tr>'; });
    }
    return '<table>' + rows + '</table>';
  }
  function draw() {
    var says = tab === 'product' ? 'The dimensions shown below are the actual measurements of the product.' : "The dimensions shown below are body size measurements that correspond with a product's size.";
    document.getElementById('slot').innerHTML =
      '<div class="drawer drawer--open" data-testid="ITODrawer"><div>Size Guide</div>' +
      '<script>window.__fyndRetailerScriptRan = true;<\\/script>' +
      '<div data-testid="ITOSegmentedButtonGroup">' +
      '<button class="segmented__button ' + (tab === 'product' ? 'ito-white-bg' : 'ito-tertiary-background-color') + '" data-testid="ITOSegmentedButton">Product Size</button>' +
      '<button class="segmented__button ' + (tab === 'body' ? 'ito-white-bg' : 'ito-tertiary-background-color') + '" data-testid="ITOSegmentedButton">Body Size</button></div>' +
      '<p>' + says + '</p>' +
      /* as UNIQLO's drawer is built: both radios in one grid, so their words run together ("CMIN") and name no unit */
      '<div class="units"><div class="grid" data-testid="ECGrid"><label><input type="radio" name="drawer-measurement-unit" id="drawer-unit-cm" aria-checked="' + (unit === 'cm') + '"' + (unit === 'cm' ? ' checked' : '') + '><span>CM</span></label>' +
      '<label><input type="radio" name="drawer-measurement-unit" id="drawer-unit-inch" aria-checked="' + (unit === 'in') + '"' + (unit === 'in' ? ' checked' : '') + '><span>IN</span></label></div>' +
      table() + '</div></div>';
    var buttons = document.querySelectorAll('[data-testid="ITOSegmentedButton"]');
    buttons[0].onclick = function () { tab = 'product'; draw(); };
    buttons[1].onclick = function () { tab = 'body'; draw(); };
    document.getElementById('drawer-unit-cm').onchange = function () { if (!D.brokenUnit) { unit = 'cm'; draw(); } };
    document.getElementById('drawer-unit-inch').onchange = function () { unit = 'in'; draw(); };
  }
  document.getElementById('opener').onclick = draw;
})();
</script>
</body></html>`;
}

/* An in-process transport for the capture: routes by URL, every request
   (and its headers) recorded. A missing robots.txt is a 404; anything else
   missing can't be reached. */
function shopTransport(routes) {
  const asked = [];
  const fetch = async (url, init) => {
    asked.push({ url, headers: Object.assign({}, (init && init.headers) || {}) });
    const r = routes[url] || (/\/robots\.txt$/.test(url) ? { status: 404, body: '' } : null);
    if (!r) throw new Error('unreachable');
    const body = Buffer.from(r.body || '', 'utf8');
    const headers = Object.assign({ 'content-type': /robots/.test(url) ? 'text/plain' : /\.png$/.test(url) ? 'image/png' : /\.css$/.test(url) ? 'text/css' : 'text/html; charset=utf-8' }, r.headers || {});
    return {
      status: r.status || 200,
      ok: (r.status || 200) < 300,
      headers: { get: (k) => headers[String(k).toLowerCase()] || null, all: () => Object.assign({}, headers) },
      text: async () => body.toString('utf8'),
      bytes: async () => body,
      discard: () => {}
    };
  };
  return { fetch, asked };
}

/* the routes of a working shop */
function shopRoutes(opts) {
  return {
    'https://www.uniqlo.com/robots.txt': { body: 'User-agent: *\nDisallow: /account\n' },
    [PRODUCT_URL]: { body: pageHtml(opts) },
    'https://www.uniqlo.com/us/en/fixture.css': { body: 'body{font-family:sans-serif}' },
    'https://www.uniqlo.com/us/en/moved.png': { status: 302, headers: { location: 'https://images.unreviewed.example/moved.png' } }
  };
}

const TEST_POLICY = { 'uniqlo.com': { access: 'permitted', termsUrl: 'https://terms.example.test/', reviewedAt: '2026-12-07', reviewedBy: 'test suite (invented review)', includeSubdomains: true, basis: 'TEST ONLY: an injected policy for an invented, offline shop. DOMAINS stays empty.; invented terms that cover every subdomain' } };

module.exports = { SIZES, CODE, PRODUCT_URL, TITLE, PRODUCT_IDS, HEADINGS, ORDER, GARMENT, BODY, fmt, fixtureRecord, pageHtml, shopTransport, shopRoutes, TEST_POLICY };
