/* =========================================================
   Fynd — drawing a product’s sizing chart

   The drawing of one sizing-chart answer, shared by Find Fit
   (index.html, assets/find-fit.js) and the search page.

   Each real search listing carries a "View sizing chart" button (drawn by
   productCard in assets/app.js). Pressed, it asks the server for that
   one product's chart — /api/size-recommendation?chart=<its link>, see
   api/_sizing/chart.js — and shows the answer in a dialog over the
   results, so the shopper never leaves them. Nothing is fetched until
   a button is pressed.

   What it shows is what the server said, and only that. In view: each
   table, what it measures (the body, the garment, or not stated), its
   unit, the values as the brand wrote them, and one line on where it is
   from (the product's own chart, a size guide, or the brand's general
   chart). When there is no chart, a short status and reason. Under
   "Source details", closed: the server's notes, the market, the chart's
   scope and status, every source link, and what was tried. Everything
   read from a page is drawn as text.
   ========================================================= */

(function (global) {
  'use strict';

  const doc = global.document;
  if (!doc) return;

  const el = (tag, cls, text) => {
    const n = doc.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = text;
    return n;
  };
  /* only plain web pages are ever linked */
  const safeLink = (url, text) => {
    const a = el('a', 'guide-link', text);
    if (/^https?:\/\/[^\s"'<>]+$/i.test(String(url || ''))) {
      a.href = url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
    }
    return a;
  };

  /* what a chart measures: a short name, and the line under it */
  const KIND = {
    body: 'Body measurements — the body each size fits, not the garment',
    'finished-garment': 'Finished-garment measurements — the clothing itself',
    'not-stated': 'Not stated — the page doesn’t say whether these measure the body or the garment'
  };
  const KIND_NAME = { body: 'Body measurements', 'finished-garment': 'Finished-garment measurements', 'not-stated': 'Measurements' };
  /* opts.shopper (Find Fit's step 2): a record's chart named for what it is and whether Fynd has
     checked it, in the shopper's words — never the catalogue's own states. Only the words change:
     every value, unit, size, label and stated method is drawn exactly as without it */
  const SHOPPER_NAME = { body: 'Published body-size chart', 'finished-garment': 'Published finished-garment measurements', 'not-stated': 'Published measurements' };
  const SHOPPER_STATUS = {
    verified: 'Checked by Fynd against the brand’s page',
    unverified: 'Not yet checked by Fynd — shown as the brand published it'
  };
  const SHOPPER_EXTRACTED = { 'fynd-record': 'Copied from the brand’s own page' };
  const SCOPE = {
    'product-specific': 'This product’s own chart',
    'product-page': 'Published on this product’s page',
    'linked-size-guide': 'The retailer’s size guide linked from the product page — possibly a general chart, not this product’s own',
    'brand-general': 'The brand’s general chart for this kind of product — a fallback, not this product’s own',
    'browser-page': 'Read by the Fynd extension from the product page open in your browser',
    'browser-size-guide': 'Read by the Fynd extension from the retailer’s size guide open in your browser — possibly a general chart, not this product’s own'
  };
  const STATUS = {
    verified: 'Verified — checked against the brand’s page',
    unverified: 'Unverified — copied from the brand’s page, not yet checked',
    'not-verified': 'Not verified — read automatically just now',
    'official-general': 'Official values, copied from the brand’s own pages — not read from this product’s page'
  };
  const UNIT = { in: 'inches, as published', cm: 'centimetres, as published', both: 'inches and centimetres, as published', null: 'not stated — check the source' };
  const UNIT_SHORT = { in: 'Inches', cm: 'Centimetres', both: 'Inches and centimetres', null: 'Units not stated' };
  const LINE = { men: 'men’s', women: 'women’s', unisex: 'unisex' };

  /* A date to show. A calendar date as recorded ("2026-10-10", a
     record's own) is shown as it is. A moment — a lookup's ISO
     timestamp — is shown as its calendar date in the viewer's own time
     zone, named, so a lookup late in the evening never reads as
     tomorrow (the UTC date it once was). `timeZone` only for tests. */
  function dateOf(value, timeZone) {
    const text = String(value || '');
    if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(text) || Number.isNaN(Date.parse(text))) return '';
    const opts = { year: 'numeric', month: 'short', day: 'numeric', timeZoneName: 'short' };
    if (timeZone) opts.timeZone = timeZone;
    try {
      return new Intl.DateTimeFormat('en-US', opts).format(new Date(text));
    } catch (err) {
      return `${new Date(text).toISOString().slice(0, 10)} (UTC)`;
    }
  }

  /* how the chart's values reached Fynd — never a check in itself */
  const EXTRACTED = {
    'fynd-record': 'Copied from the brand’s own page into Fynd’s record',
    'live-page': 'Read automatically from the page just now',
    'official-fallback': 'Copied from the brand’s own pages',
    'browser-extension': 'Read by the Fynd extension in your browser'
  };
  /* Whether the source states how each value was measured: a record
     names each column's method (methodIds); a page's own words are
     shown as the page wrote them, unconfirmed. */
  function methodsFact(chart) {
    const garment = (chart.charts || []).filter((c) => c && c.measures === 'finished-garment');
    if (!garment.length) return (chart.charts || []).some((c) => c && c.measures === 'body') ? 'Body measurements — not the garment’s' : null;
    const ids = garment.flatMap((c) => (Array.isArray(c.methodIds) ? c.methodIds : []));
    if (ids.length) {
      const unstated = garment.flatMap((c) => (c.methodIds || []).map((m, i) => (m === 'not-stated' ? c.columns[i] : null))).filter(Boolean);
      return unstated.length ? `Not stated by the source for: ${unstated.join(', ')}` : 'Stated by the source for each measurement';
    }
    return garment.some((c) => Array.isArray(c.methods) && c.methods.some(Boolean)) ? 'As the page words them — not confirmed' : 'Not stated';
  }

  /* The one line a shopper needs about where a chart is from — the rest
     is under "Source details". */
  function caveatOf(chart, shopper) {
    const brand = (chart.product && chart.product.brand) || chart.retailer || 'the brand';
    if (chart.scope === 'brand-general') return `A general ${brand} sizing guide — not measurements confirmed for this exact product.`;
    if (chart.scope === 'browser-size-guide') return 'Read from the retailer’s size guide open in your browser — possibly a general chart. Not checked by Fynd.';
    if (chart.scope === 'browser-page') return 'Read from the product page open in your browser. Not checked by Fynd.';
    if (chart.scope === 'linked-size-guide') return 'From the retailer’s size guide — possibly a general chart, not this product’s own.';
    if (chart.verification === 'verified') return `This product’s own chart, checked against ${brand}’s page.`;
    if (chart.verification === 'unverified') return shopper ? `This product’s own chart, as ${brand} publishes it.` : `This product’s own chart, ${chart.recordFrom || `copied from ${brand}’s page`} — pending review, not yet checked.`;
    return 'Read from the product page just now — not checked by a person.';
  }

  /* An unavailable answer, said briefly: a status and one reason. */
  const SHORT = {
    'no-answer': 'The retailer’s site didn’t respond in time.',
    'slow-page': 'The retailer’s page didn’t finish loading in time.',
    refused: 'The retailer’s site doesn’t allow Fynd to read this page.',
    unreviewed: 'Fynd doesn’t read this retailer’s pages: it hasn’t confirmed their terms allow it.',
    'not-permitted': 'This retailer’s terms don’t allow Fynd to read its pages.',
    'robots-disallowed': 'This retailer’s robots.txt asks Fynd not to read this page.',
    'robots-unavailable': 'Fynd couldn’t check this retailer’s robots.txt, so it didn’t read the page.',
    'http-error': 'The retailer’s page returned an error.',
    unreachable: 'The retailer’s site couldn’t be reached.',
    'not-html': 'This link doesn’t lead to a product page Fynd can read.',
    'too-large': 'This link doesn’t lead to a product page Fynd can read.',
    'bad-redirect': 'This link doesn’t lead to a product page Fynd can read.',
    'redirected-away': 'This link doesn’t lead to a product page Fynd can read.',
    'too-many-redirects': 'This link doesn’t lead to a product page Fynd can read.',
    'no-chart': 'The product page doesn’t include a sizing chart Fynd can read.',
    'needs-script': 'The product page loads its sizing with JavaScript, which Fynd doesn’t run.',
    'guide-unreadable': 'The product page links to a size guide, but that guide couldn’t be read.',
    'guide-not-open': 'The page links to a size guide, but it isn’t open. Open the retailer’s size guide on the page, then check again.'
  };
  const PAGE_READ = ['no-chart', 'needs-script', 'guide-unreadable', 'guide-not-open'];
  const NOT_FETCHED = ['unreviewed', 'not-permitted', 'robots-disallowed', 'robots-unavailable'];
  const statusOf = (chart) => (PAGE_READ.includes(chart.reason) ? 'No sizing chart found on this page'
    : NOT_FETCHED.includes(chart.reason) ? 'Fynd doesn’t read this site’s pages' : 'Couldn’t read the product page');

  /* The nodes for one answer from /api/size-recommendation?chart=:
     what the server said, drawn as text. The visible part is the chart,
     what it measures, and one line on where it is from; everything else
     — the server's notes, sources, status and what was tried — is under
     "Source details", closed. `asked` is the link the shopper gave.
     `opts.linked`: the caller already shows a link to the product.
     `opts.garment`: the product page's Size Guide, naming the garment
     ("hoodie"): each table says once what it measures and in what unit,
     a general chart is called a general guide to the body, not to this
     garment, and there is one note on what the chart can't say.
     `opts.shopper`: Find Fit's step 2 — a record's chart named for what it is
     and whether Fynd has checked it, in the shopper's words (SHOPPER_NAME,
     SHOPPER_STATUS); the values themselves are drawn the same. */
  function render(chart, asked, opts) {
    const o = opts || {};
    const out = [];
    const src = chart.source || {};
    const pageUrl = src.url || asked;
    const unavailable = chart.status === 'unavailable';

    if (unavailable) {
      out.push(el('p', 'size-chart-status', statusOf(chart)));
      out.push(el('p', 'size-chart-note', SHORT[chart.reason] || (chart.note || [])[0] || 'Fynd couldn’t read a sizing chart for this product.'));
      if (chart.from === 'browser-extension') {
        if (chart.reason !== 'guide-not-open') out.push(el('p', 'size-chart-hint', 'If the retailer has a size guide button, open it on the page, then check again.'));
      } else if (src.url) {
        const hint = el('p', 'size-chart-hint');
        if (o.linked) hint.textContent = 'The product page may have its own size guide.';
        else hint.append(el('span', null, 'The product page may have its own size guide: '), safeLink(src.url, 'open the product page'));
        out.push(hint);
        if (!PAGE_READ.includes(chart.reason)) out.push(el('p', 'size-chart-hint', EXTENSION_HINT));
      }
    }

    const brand = (chart.product && chart.product.brand) || chart.retailer;
    const general = chart.scope === 'brand-general';
    /* the product's own measurements come first; when none were found,
       that is said first, before any body chart */
    if (chart.productSize && ((chart.charts || []).length || chart.status === 'labels-only')) {
      out.push(el('p', 'size-chart-missing', missingLine(chart, o.garment)));
      if (chart.productSize.status === 'not-retrieved') out.push(el('p', 'size-chart-hint', EXTENSION_HINT));
    }
    /* an answer whose charts come from different places says, chart by
       chart, where each is from and whether it was checked */
    const mixed = new Set((chart.charts || []).map((c) => c.origin || '')).size > 1;
    (chart.charts || []).map(withGuide).forEach((c, i) => {
      const section = el('section', 'size-chart-table');
      /* a brand's general chart is called one, whether it is the whole
         answer or sits beside the product's own */
      const generalOne = general || c.origin === 'official-general';
      const name = (text) => {
        const h = el('h3', 'size-chart-name', text);
        /* a record's chart nobody has checked yet says so where it is named: a body-size
           guide is the brand's reference for the wearer, never a garment chart awaiting
           approval, so it says "Reference only"; a garment chart says "Pending review" */
        if (c.origin === 'fynd-record' && c.verification === 'unverified') h.append(el('span', 'size-chart-pending', o.shopper ? 'Not yet checked by Fynd' : c.measures === 'body' ? 'Reference only' : 'Pending review'));
        return h;
      };
      if (o.shopper) {
        /* Find Fit: one heading, then one compact line — who published it, whether Fynd has
           checked it, its unit. What it measures stays in the table's caption for assistive
           technology; it isn't said again under the heading */
        section.dataset.measures = c.measures || 'not-stated';
        section.append(el('h3', 'size-chart-name', generalOne ? `${[brand, chart.market].filter(Boolean).join(' ')} ${c.measures === 'body' ? 'body-size' : 'size'} chart`
          : c.measures === 'body' ? 'Body-size chart' : KIND_NAME[c.measures] || KIND_NAME['not-stated']));
        const meta = el('p', 'size-chart-meta');
        const published = c.origin === 'fynd-record' || chart.from === 'fynd-record' || chart.from === 'official-fallback';
        meta.append(doc.createTextNode(`${published && brand ? `Published by ${brand}` : 'Read from the product page'} · `));
        meta.append(el('span', c.verification === 'unverified' ? 'size-chart-pending' : 'size-chart-checked',
          c.verification === 'verified' ? 'Checked by Fynd' : c.verification === 'unverified' ? 'Not yet checked by Fynd' : 'Not checked by Fynd'));
        meta.append(doc.createTextNode(` · ${UNIT_SHORT[c.unit] || UNIT_SHORT.null}`));
        section.append(meta);
      } else if (o.garment) {
        section.append(name(generalOne ? `General ${[brand, chart.market].filter(Boolean).join(' ')} sizing guide` : KIND_NAME[c.measures] || KIND_NAME['not-stated']));
        section.append(el('p', 'size-chart-kind', `${kindFor(c.measures, o.garment, generalOne)} · ${UNIT_SHORT[c.unit] || UNIT_SHORT.null}`));
      } else {
        section.append(name(generalOne ? `${[brand, chart.market].filter(Boolean).join(' ')} ${c.measures === 'body' ? 'body-size' : 'size'} chart`
          : (o.shopper && c.origin === 'fynd-record' ? SHOPPER_NAME : KIND_NAME)[c.measures] || KIND_NAME['not-stated']));
        section.append(el('p', 'size-chart-kind', generalOne
          ? `General sizing guide · ${c.measures === 'body' ? 'Body measurements, not garment measurements' : KIND[c.measures]}`
          : KIND[c.measures] || KIND['not-stated']));
        section.append(el('p', 'size-chart-unit', `Units: ${UNIT[c.unit] || UNIT.null}`));
      }
      /* Find Fit's meta line already names a record's publisher and status: not said twice */
      if (mixed && ORIGIN[c.origin] && !(o.shopper && c.origin === 'fynd-record')) section.append(el('p', 'size-chart-origin', o.shopper && c.origin === 'fynd-record'
        ? `${brand || 'The brand'}’s published chart for this product${c.verification === 'verified' ? ', checked by Fynd' : ''}.`
        : ORIGIN[c.origin](c, brand)));
      /* how each column was measured, when the source says: Fynd's
         records in the engine's words, a page read just now only in its
         own — a flat width is never mistaken for a circumference */
      const how = (c.methods || []).map((m, j) => (m ? `${c.columns[j]}: ${m}` : null)).filter(Boolean);
      const missing = c.columns.filter((_, j) => c.rows.some((r) => !r.values[j]));
      /* Find Fit: the numbers first; every stated method, word for word, one click away */
      const howBox = how.length && o.shopper ? el('details', 'size-chart-how') : null;
      if (howBox) howBox.append(el('summary', null, 'How these measurements are taken'), el('p', 'size-chart-method', `${c.origin === 'fynd-record' ? 'How it’s measured' : 'How it’s measured, in the page’s words'} — ${how.join(' · ')}`));
      else if (how.length) section.append(el('p', 'size-chart-method', `${c.origin === 'fynd-record' ? 'How it’s measured' : 'How it’s measured, in the page’s words'} — ${how.join(' · ')}`));
      if (missing.length && !o.shopper) section.append(el('p', 'size-chart-gaps', `Not published for every size: ${missing.join(', ')} (shown as —).`));
      const wrap = el('div', 'size-chart-scroll');
      const table = el('table', 'compare-table');
      table.id = `size-chart-t${i}`;
      const caption = el('caption', 'sr-only', `${KIND[c.measures] || ''}, by size`);
      const head = el('thead');
      const hr = el('tr');
      ['Size'].concat(c.columns).forEach((h) => { const th = el('th', null, h); th.scope = 'col'; hr.append(th); });
      head.append(hr);
      const tbody = el('tbody');
      c.rows.forEach((r) => {
        const tr = el('tr');
        const th = el('th', null, r.size);
        th.scope = 'row';
        tr.append(th, ...r.values.map((v) => el('td', null, v || '—')));
        tbody.append(tr);
      });
      table.append(caption, head, tbody);
      wrap.append(table);
      section.append(wrap);
      if (missing.length && o.shopper) section.append(el('p', 'size-chart-gaps', `Not published for every size: ${missing.join(', ')} (shown as —).`));
      if (howBox) section.append(howBox);
      out.push(section);
    });
    /* Find Fit: a garment chart and a body chart are never one table, and the body chart never
       reads as the garment's: with both, the garment's is shown and the body's waits behind its
       own disclosure. A body chart alone is shown as it is, named as one */
    if (o.shopper) {
      const sections = out.filter((n) => n.classList && n.classList.contains('size-chart-table'));
      const body = sections.filter((n) => n.dataset.measures === 'body');
      if (body.length && body.length < sections.length) {
        const more = el('details', 'size-chart-body-more');
        more.append(el('summary', null, 'Show body-size chart'));
        body.forEach((n) => { out.splice(out.indexOf(n), 1); more.append(n); });
        /* right after the last garment chart */
        out.splice(out.indexOf(sections.filter((n) => n.dataset.measures !== 'body').pop()) + 1, 0, more);
      }
    }
    /* one caveat for the answer — unless its charts each said their own */
    /* Find Fit names a chart's publisher and status beside its heading: the caveat is added only
       where the chart may not be this product's own (a general guide, one read in the browser) */
    const ownChart = !['brand-general', 'browser-size-guide', 'browser-page', 'linked-size-guide'].includes(chart.scope);
    if (!unavailable && (chart.charts || []).length && !mixed && !(o.shopper && ownChart)) {
      out.push(el('p', 'size-chart-caveat', o.garment && general && chart.charts.every((c) => c.measures === 'body')
        ? `These describe the body each size fits, not this ${o.garment} itself.`
        : caveatOf(chart, o.shopper)));
    }
    if (chart.status === 'labels-only' && chart.sizes.length) {
      out.push(el('p', 'size-chart-labels', `Sizes listed: ${chart.sizes.join(', ')} — the page gives no measurements.`));
    }

    /* what the page said about the product, in its words */
    const details = o.garment ? {} : chart.details || {};
    const said = el('dl', 'size-chart-facts');
    if (details.fit) said.append(el('dt', null, 'Fit, as the page says'), el('dd', null, details.fit));
    if (details.material) said.append(el('dt', null, 'Fabric, as the page says'), el('dd', null, details.material));
    if (said.childNodes.length) out.push(said);

    out.push(detailsOf(chart, pageUrl, o.shopper));
    return out;
  }

  /* A stored record's body chart that carries the brand's whole published
     guide (api/_sizing/body-guide.js: waist, hip, height, Tall sizes,
     equivalent sizes, the brand's own centimetres) is drawn as that guide,
     keeping the chart's own provenance — what it measures, where it is
     from, whether it was checked. Only the chest column keeps a method:
     the guide's other columns say none, and none is made up. Drawing only:
     nothing here is compared. */
  function withGuide(c) {
    const g = c && c.measures === 'body' ? c.guide : null;
    if (!g || !Array.isArray(g.columns) || !Array.isArray(g.rows) || !g.columns.length || !g.rows.length) return c;
    const dims = Array.isArray(g.dims) ? g.dims : [];
    const at = Array.isArray(c.dims) ? c.dims.indexOf('chest') : -1;
    const chestWords = at >= 0 && Array.isArray(c.methods) ? c.methods[at] || null : null;
    return Object.assign({}, c, {
      unit: g.unit || c.unit,
      /* the values drawn are the guide's, so its page is the source named */
      source: g.source && g.source.url ? g.source : c.source,
      retrievedAt: g.retrievedAt || c.retrievedAt,
      columns: g.columns.map(String),
      rows: g.rows.map((r) => ({ size: String(r.size), values: g.columns.map((_, j) => (Array.isArray(r.values) && typeof r.values[j] === 'string' ? r.values[j] : '')) })),
      dims,
      methods: g.columns.map((_, j) => (dims[j] === 'chest' ? chestWords : null))
    });
  }

  /* Where one chart in a mixed answer is from. */
  const ORIGIN = {
    'fynd-record': (c, brand) => `From Fynd’s record of this product, ${c.recordFrom || `copied from ${brand || 'the brand'}’s page${c.retrievedAt ? ` on ${c.retrievedAt}` : ''}`} — ${c.verification === 'verified' ? 'checked' : 'pending review, not yet checked'}.`,
    'product-page': () => 'Read from this product’s page just now — not checked.',
    'linked-size-guide': () => 'From the size guide this product’s page links to — possibly a general chart. Not checked.',
    'official-general': (c, brand) => `${brand || 'The brand'}’s general chart — not this product’s own.`
  };

  /* Where else the measurements can be read when Fynd's server can't
     read the page: the shopper's own browser, when they ask */
  const EXTENSION_HINT = 'With the Fynd browser extension: open the size guide on the retailer’s page, choose its Product Size tab if it has one, and check from there.';

  /* What is said when the product's own measurements weren't found. */
  function missingLine(chart, garment) {
    const ps = chart.productSize;
    const what = `Product measurements${garment ? ` of this ${garment}` : ''}`;
    if (ps.status === 'not-in-browser') return `${what}: none in the table read from your browser. If the retailer’s size guide has a Product Size tab, open it and check again.`;
    if (ps.status === 'not-retrieved') return `${what}: not available. This product’s page couldn’t be read, so its own measurements weren’t found. None are shown or estimated.`;
    return `${what}: none found on this product’s page${ps.guides ? ' or the size guide it links to' : ''}. None are shown or estimated.`;
  }

  /* What one table measures, in the product page's words: once, with
     the garment named — a body chart is never the garment's own. */
  function kindFor(measures, garment, general) {
    /* a general chart's one note says what its body measurements aren't */
    if (measures === 'body') return general ? 'Body measurements' : `The body each size fits, not the ${garment} itself`;
    if (measures === 'finished-garment') return general ? 'Garment measurements for this kind of product, not this one’s own' : `The ${garment} itself, as the brand measured it`;
    return 'The page doesn’t say whether these measure the body or the garment';
  }

  /* "Source details": closed until asked for. Every note the server
     wrote, where each chart came from, its status, and what was tried. */
  function detailsOf(chart, pageUrl, shopper) {
    const box = el('details', 'size-chart-details');
    box.append(el('summary', null, 'Source details'));
    const notes = el('ul', 'size-chart-notes');
    (chart.note || []).forEach((line) => notes.append(el('li', null, line)));
    if (notes.childNodes.length) box.append(notes);

    const facts = el('dl', 'size-chart-facts');
    const fact = (label, value) => { if (value) facts.append(el('dt', null, label), el('dd', null, value)); };
    fact('Retailer', chart.retailer);
    if (chart.status !== 'unavailable') {
      fact('Market', chart.market ? `${chart.market}${chart.line && LINE[chart.line] ? ` · ${LINE[chart.line]} sizing` : ''}` : 'Not stated');
      fact('Chart', SCOPE[chart.scope]);
      /* three different things, said apart: how the chart reached Fynd,
         whether its source says how each value was measured, and
         whether the garment's measurements have been verified */
      fact('Extracted', (shopper && SHOPPER_EXTRACTED[chart.from]) || EXTRACTED[chart.from] || null);
      fact('Measuring methods', methodsFact(chart));
      fact('Status', (shopper && SHOPPER_STATUS[chart.verification]) || STATUS[chart.verification]);
    }
    if (chart.productSize) {
      const said = { 'not-retrieved': 'Not retrieved — the page couldn’t be read', 'not-found': 'Not found on the page', 'not-in-browser': 'Not in the table read from your browser' };
      const when = dateOf(chart.productSize.checkedAt);
      fact('Product Size', `${said[chart.productSize.status] || 'Not found'}${when ? ` (looked for ${when})` : ''}`);
    }
    if (facts.childNodes.length) box.append(facts);
    if (chart.productSize && (chart.productSize.tried || []).length) {
      box.append(el('p', 'size-chart-tried-head', 'Where else the Product Size chart was looked for:'));
      const tried = el('ul', 'size-chart-tried');
      chart.productSize.tried.forEach((t) => tried.append(el('li', null, t)));
      box.append(tried);
    }

    const src = chart.source || {};
    const link = (label, url, text) => {
      const p = el('p', 'size-chart-source');
      p.append(el('span', null, label), safeLink(url, text || url));
      box.append(p);
    };
    /* the product page is a source only when a chart was read from it */
    const fromPage = chart.status === 'ok' || chart.status === 'labels-only';
    link(fromPage ? 'Source: ' : 'Product page: ', pageUrl, src.title || pageUrl);
    if (dateOf(src.retrievedAt) && fromPage) box.lastChild.append(el('span', null, ` · read ${dateOf(src.retrievedAt)}`));
    (chart.charts || []).map(withGuide).forEach((c) => {
      if (c.source && c.source.url && c.source.url !== pageUrl) link('Chart from: ', c.source.url, c.source.title || c.source.url);
    });
    (chart.otherSources || []).forEach((s2) => link('Also: ', s2.url, s2.what || s2.url));
    (chart.guides || []).filter((g) => !g.read).forEach((g) => link('Size guide (couldn’t be read): ', g.url));
    if ((chart.trace || []).length) box.append(traceOf(chart.trace));
    return box;
  }

  /* What Fynd asked for and what came back, step by step — so a failure
     can be told apart from a missing chart. */
  const STEP = { connect: 'no answer', body: 'the page was still arriving', done: 'read' };
  function traceOf(trace) {
    const box = el('div', 'size-chart-trace');
    box.append(el('p', 'size-chart-trace-title', 'What Fynd tried'));
    const list = el('ul');
    trace.forEach((t) => {
      const bits = [];
      bits.push(t.status ? `answered ${t.status}` : STEP[t.phase] || 'no answer');
      if (t.contentType) bits.push(t.contentType.split(';')[0]);
      if (typeof t.bytes === 'number') bits.push(`${Math.round(t.bytes / 1024)} KB`);
      if (t.phase === 'body') bits.push('stopped while the page was arriving');
      if (typeof t.ms === 'number') bits.push(`${(t.ms / 1000).toFixed(1)} s`);
      const li = el('li', null, `${t.url}: ${bits.join(' · ')}`);
      (t.redirects || []).forEach((r) => li.append(el('span', 'size-chart-hop', ` → redirected (${r.status}) to ${r.to}`)));
      list.append(li);
    });
    box.append(list);
    return box;
  }

  /* When the server's own call failed: why, and the page itself. */
  function renderFailure(result, asked, opts) {
    const why = result.status === 429 ? 'Fynd has been asked for a lot of sizing charts just now. Try again in a few minutes.'
      : result.unreachable ? 'Fynd’s sizing service couldn’t be reached, so no chart could be read.'
        : 'Fynd couldn’t read a sizing chart for this product just now.';
    const out = [el('p', 'size-chart-note', why)];
    if (!(opts && opts.linked)) {
      const p = el('p', 'size-chart-source');
      p.append(safeLink(cleanUrl(asked), 'Open the product page'));
      out.push(p);
    }
    return out;
  }

  /* The heading for an answer: the product, when it is known, or that
     there is no chart. */
  function headingFor(chart) {
    const p = chart.product || {};
    const named = [p.brand, p.name].filter(Boolean).join(' · ');
    if (p.name) return named;
    return chart.status === 'unavailable' ? 'Sizing chart unavailable' : named || 'Sizing chart';
  }

  /* A link as shown: without tracking parameters or a fragment. */
  const TRACKING = /^(utm_[a-z]+|gclid|fbclid|msclkid|mc_[a-z]+|ref|ref_src|_ga|igshid|srsltid)$/i;
  function cleanUrl(url) {
    try {
      const u = new URL(url);
      [...u.searchParams.keys()].forEach((k) => { if (TRACKING.test(k)) u.searchParams.delete(k); });
      u.hash = '';
      return u.href;
    } catch (err) {
      return url;
    }
  }

  global.SizeChart = { render, renderFailure, headingFor, cleanUrl, el, safeLink, dateOf };

  /* ---------- the search page's dialog ---------- */

  const dialog = doc.getElementById('size-chart');
  if (!dialog) return;
  const body = doc.getElementById('size-chart-body');
  let asking = 0;
  let opener = null;

  function open(button) {
    opener = button;
    const ask = ++asking;
    body.replaceChildren(el('p', 'size-chart-loading', 'Finding this product’s sizing…'));
    dialog.dataset.state = 'loading';
    doc.getElementById('size-chart-product').textContent = [button.dataset.brand, button.dataset.name].filter(Boolean).join(' · ');
    if (!dialog.open) dialog.showModal();
    const sizing = global.Account && global.Account.sizing;
    const request = sizing ? sizing.chart(button.dataset.chart) : Promise.resolve({ ok: false, unreachable: true });
    request.then((result) => {
      if (ask !== asking) return;
      if (result.ok && result.data && result.data.chart) {
        const chart = result.data.chart;
        dialog.dataset.state = chart.status;
        const product = chart.product || {};
        doc.getElementById('size-chart-product').textContent = [product.brand || button.dataset.brand, product.name || button.dataset.name].filter(Boolean).join(' · ');
        const nodes = render(chart, button.dataset.chart);
        /* a chart isn't a recommendation: only a checked garment chart can
           be set beside a reference, and that is the fit profile's job */
        if (chart.comparable) nodes.push(el('p', 'size-chart-fit', 'These finished-garment measurements are checked, so Fynd can compare this product with a reference garment saved on your fit profile. A size from that comparison shows on the product’s card.'));
        body.replaceChildren(...nodes);
      } else {
        dialog.dataset.state = 'error';
        body.replaceChildren(...renderFailure(result, button.dataset.chart));
      }
    });
  }

  doc.addEventListener('click', (event) => {
    const button = event.target.closest && event.target.closest('.item-chart');
    if (button) { event.preventDefault(); open(button); return; }
    if (event.target === dialog) dialog.close();
  });
  doc.getElementById('size-chart-close').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => {
    asking += 1;
    if (opener && opener.isConnected) opener.focus();
  });

  global.SizeChart.open = open;
})(typeof window !== 'undefined' ? window : globalThis);
