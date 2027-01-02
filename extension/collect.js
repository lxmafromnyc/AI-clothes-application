/* =========================================================
   Fynd extension — what is read from the page, and nothing more

   fyndCollect runs once in the page open in the active tab, only when
   the shopper presses "Check sizing with Fynd" (popup.js passes it to
   chrome.scripting.executeScript under the activeTab grant that press
   gives). It must stand alone: Chrome serialises the function itself,
   so it may use nothing from outside its own body.

   It reads, as plain text and within fixed limits:
     * the page's address, its canonical address and title
     * the product's name, brand, code, category and sizes from the page's
       own structured data (JSON-LD), or its og: tags and main heading
     * the address of the product's photo, as the page names it (its
       og:image, else its JSON-LD Product image), https only — read as
       text, never fetched
     * a fit the page states under a "Fit" label
     * what kind of page it says it is: its og:type, whether it has
       product: meta tags or schema.org Product microdata, and the types
       its JSON-LD declares
     * up to 12 tables (<table>, or ARIA role="table"/"grid" built from
       other elements): their cells (never one the page itself hides, such
       as a CM / IN chart's other unit), caption and the words just before
       them (in a tabbed size guide, its tab's name; in a dialog that walls
       the table off in sections of its own, the dialog's title), whether each is in
       view, and whether it sits in an open dialog (a size guide the
       shopper opened)
     * up to 3 links whose words say "size guide" / "size chart", and
       the words of up to 3 buttons that do (to say what to open)

   It never reads form fields or anything typed — the one control state
   it reads is which unit a size guide's own CM / IN switch has on — skips any table holding
   a form control, clicks nothing, opens nothing, and runs nothing it
   finds: JSON-LD is parsed as data. What it returns stays in the Fit
   panel (or the popup) unless the shopper chooses "Open in Find Fit".
   ========================================================= */

/* exported fyndCollect */
function fyndCollect() {
  'use strict';
  const MAX_TABLES = 12;
  const MAX_ROWS = 41;
  const MAX_COLUMNS = 12;
  const MAX_CELL = 60;
  /* the same words assets/sizing-tables.js calls a size guide link */
  const GUIDE_WORDS = /\bsize[\s_-]*(guide|chart|table|info|information)\b|\bsizing( guide| chart| info)?\b|\bmeasurement guide\b|\b(?:product|garment) measurements?\b|\bfind your size\b/i;

  const fold = (s, max) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, max || 160);
  const text = (n, max) => (n ? fold(n.textContent, max) : '');
  /* the last `max` characters, folded: the words that end nearest what follows */
  const tail = (s, max) => String(s || '').slice(-(max * 20)).replace(/\s+/g, ' ').trim().slice(-max).trim();
  const meta = (sel) => {
    const m = document.querySelector(sel);
    return m ? fold(m.getAttribute('content'), 200) : '';
  };
  const webUrl = (href) => {
    try {
      const u = new URL(href, location.href);
      return /^https?:$/.test(u.protocol) ? u.href : null;
    } catch (err) {
      return null;
    }
  };

  /* ---- the product, from the page's own structured data ---- */
  /* `from` says where each part came from: the page's structured data
     (JSON-LD), its meta tags, its visible heading or its size picker */
  const product = { name: null, brand: null, code: null, sku: null, color: null, category: null, url: null, sizes: [], variants: [], from: {} };
  let fit = null;
  const isProduct = (o) => o && typeof o === 'object' && /Product/.test([].concat(o['@type'] || []).join(' '));
  const str = (v) => (typeof v === 'string' || typeof v === 'number' ? fold(v, 160) || null : null);
  const named = (v) => str(v && typeof v === 'object' ? v.name : v);
  const inStock = (o) => {
    const a = o && typeof o === 'object' ? String(o.availability || '') : '';
    return !a ? null : /InStock|LimitedAvailability|PreOrder|OnlineOnly/i.test(a) ? true : /OutOfStock|SoldOut|Discontinued/i.test(a) ? false : null;
  };
  const addSize = (v, from) => {
    const x = str(v);
    if (x && x.length <= 20 && !product.sizes.includes(x)) { product.sizes.push(x); product.from.sizes = product.from.sizes || from; }
  };
  let ldImage = null;
  /* every type the page's structured data declares at its top (Product, CollectionPage, Article…), and how many
     products and product groups it declares there — never one nested in a list — for what kind of page it is */
  const ldTypes = [];
  let ldProducts = 0;
  let ldGroups = 0;
  /* what a top-level item says is its main entity (a WebPage's mainEntity): its types, and how many products there
     — one level down only, and only for what kind of page this is */
  const mainTypes = [];
  let mainProducts = 0;
  /* a product of its own, by its exact type — never a ProductCollection, which is a list */
  const OWN_PRODUCT = /^(Product|ProductGroup|ProductModel|IndividualProduct|SomeProducts)$/;
  const typesOf = (o) => (o && typeof o === 'object' ? [].concat(o['@type'] || []).filter((t) => typeof t === 'string') : []);
  const ownProduct = (o) => typesOf(o).some((t) => OWN_PRODUCT.test(t));
  const scripts = Array.from(document.querySelectorAll('script[type="application/ld+json"]')).slice(0, 20);
  for (const s of scripts) {
    const raw = s.textContent || '';
    if (raw.length > 300000) continue;
    let data;
    try { data = JSON.parse(raw); } catch (err) { continue; }
    const items = [].concat(data && data['@graph'] ? data['@graph'] : data);
    items.forEach((o) => [].concat((o && typeof o === 'object' && o['@type']) || []).forEach((t) => {
      const x = typeof t === 'string' ? fold(t, 40) : '';
      if (x && ldTypes.length < 20 && !ldTypes.includes(x)) ldTypes.push(x);
    }));
    items.forEach((o) => {
      if (ownProduct(o)) {
        ldProducts += 1;
        if (typesOf(o).includes('ProductGroup')) ldGroups += 1;
      }
      [].concat((o && typeof o === 'object' && o.mainEntity) || []).slice(0, 5).forEach((m) => {
        typesOf(m).forEach((t) => { const x = fold(t, 40); if (x && mainTypes.length < 10 && !mainTypes.includes(x)) mainTypes.push(x); });
        if (ownProduct(m)) mainProducts += 1;
      });
    });
    const found = items.find(isProduct);
    if (!found) continue;
    if (!product.name && str(found.name)) { product.name = str(found.name); product.from.name = 'json-ld'; }
    if (!product.brand && named(found.brand)) { product.brand = named(found.brand); product.from.brand = 'json-ld'; }
    product.code = product.code || str(found.productGroupID) || str(found.productID) || str(found.sku) || str(found.mpn);
    product.sku = product.sku || str(found.sku);
    product.color = product.color || str(found.color);
    /* the category its structured data names, as text (a string, or a thing with a name): shown, never sizing */
    product.category = product.category || [].concat(found.category || []).map(named).find(Boolean) || null;
    product.url = product.url || (typeof found.url === 'string' ? webUrl(found.url) : null);
    /* the Product's own photo, as its structured data names it: an address, never fetched */
    const pic = [].concat(found.image || []).map((x) => (x && typeof x === 'object' ? x.url || x.contentUrl : x)).find((x) => typeof x === 'string');
    if (!ldImage && pic) ldImage = webUrl(pic);
    [].concat(found.size || []).forEach((v) => addSize(v, 'json-ld'));
    /* each variant: its own size, colour, code and whether it's in stock */
    const variants = [].concat(found.hasVariant || []).filter((v) => v && typeof v === 'object').slice(0, 60);
    variants.forEach((v) => {
      const offer = [].concat(v.offers || [])[0];
      product.variants.push({ sku: str(v.sku), size: str([].concat(v.size || [])[0]), color: str(v.color), available: inStock(offer) });
      [].concat(v.size || []).forEach((x) => addSize(x, 'json-ld'));
    });
    [].concat(found.offers || []).forEach((o) => {
      if (!o || typeof o !== 'object') return;
      [].concat(o.size || []).forEach((x) => addSize(x, 'json-ld'));
      if (o.sku && (o.size || o.color)) product.variants.push({ sku: str(o.sku), size: str([].concat(o.size || [])[0]), color: str(o.color), available: inStock(o) });
    });
    const props = [].concat(found.additionalProperty || []).filter((x) => x && typeof x === 'object');
    const fitProp = props.find((x) => /^fit$/i.test(String(x.name || '')));
    if (fitProp && !fit) fit = str(fitProp.value);
  }
  product.variants = product.variants.slice(0, 60);
  if (product.code) product.from.code = 'json-ld';
  /* the product's photo, only as the page names it: its og:image, else its
     Product's image — an https address only, read as text and never fetched */
  const ogTag = document.querySelector('meta[property="og:image:secure_url"]') || document.querySelector('meta[property="og:image"]');
  const ogRaw = ogTag ? String(ogTag.getAttribute('content') || '').trim() : '';
  const og = ogRaw && ogRaw.length <= 2000 ? webUrl(ogRaw) : null;
  const photo = [og, ldImage].find((u) => u && /^https:/.test(u)) || null;
  product.imageUrl = photo && photo.length <= 2000 ? photo : null;
  if (product.imageUrl) product.from.image = product.imageUrl === og ? 'meta' : 'json-ld';
  if (!product.name) {
    const og = meta('meta[property="og:title"]');
    const h1 = text(document.querySelector('h1'), 160);
    product.name = og || h1 || null;
    if (product.name) product.from.name = og ? 'meta' : 'heading';
  }
  if (!product.brand) {
    const brandMeta = meta('meta[property="product:brand"]') || meta('meta[itemprop="brand"]') || meta('meta[name="brand"]');
    const brandEl = document.querySelector('[itemprop="brand"]');
    const b = brandMeta || (brandEl ? fold(brandEl.getAttribute('content') || brandEl.textContent, 80) : '');
    if (b) { product.brand = b; product.from.brand = 'meta'; }
  }

  /* ---- the sizes and colour the page offers, from its own pickers ----
     a group the page labels "size" (a fieldset's legend, a radio group's
     or select's label) — each option's words, and whether it's on offer;
     the colour chosen in a group labelled "colour". Nothing is clicked,
     and no value the shopper typed is read: only the options' labels. */
  const labelled = (el) => fold([el.getAttribute('aria-label'), el.getAttribute('name'), el.id, el.querySelector && text(el.querySelector('legend, [role="heading"]'), 40),
    el.getAttribute('aria-labelledby') && text(document.getElementById(el.getAttribute('aria-labelledby')), 40)].filter(Boolean).join(' '), 120);
  const SIZE_GROUP = /\bsize\b/i;
  const COLOUR_GROUP = /\bcolou?r\b/i;
  const LOOKS_SIZE = /^(?:[2-6]?x{0,4}[sml]|xx?s|xx?l|[2-6]xl|one size|os|\d{1,3}(?:\s*[x/×]\s*\d{1,2})?)$/i;
  const optionWords = (el) => fold(el.getAttribute('aria-label') || el.getAttribute('data-size') || el.getAttribute('value') || el.textContent, 20);
  const offered = (el) => !(el.disabled || el.getAttribute('aria-disabled') === 'true' || /\b(disabled|unavailable|sold-?out|out-of-stock)\b/i.test(el.className || ''));
  const pageSizes = [];
  const groups = Array.from(document.querySelectorAll('fieldset, [role="radiogroup"], [role="group"], [role="listbox"], select, [data-size-picker]')).slice(0, 30)
    .filter((g) => SIZE_GROUP.test(labelled(g)) || g.hasAttribute('data-size-picker'));
  groups.forEach((g) => {
    const opts = g.tagName === 'SELECT' ? Array.from(g.options) : Array.from(g.querySelectorAll('input[type="radio"], [role="radio"], [role="option"], button, label')).slice(0, 40);
    opts.forEach((o) => {
      /* a label around its own control: the control says whether it's on offer, so it is read instead */
      if (o.tagName === 'LABEL' && o.querySelector('input, [role="radio"], [role="option"], button')) return;
      const label = o.tagName === 'INPUT' ? (o.id && document.querySelector(`label[for="${CSS.escape(o.id)}"]`)) || o.closest('label') : null;
      let words = o.tagName === 'INPUT' ? fold((label && label.textContent) || o.getAttribute('value'), 20) : optionWords(o);
      words = words.replace(/\s*\((sold out|out of stock|unavailable)\)\s*$/i, '');
      if (!LOOKS_SIZE.test(words) || pageSizes.some((x) => x.size === words)) return;
      pageSizes.push({ size: words, available: offered(o) });
    });
  });
  Array.from(document.querySelectorAll('button[data-size], [role="radio"][data-size]')).slice(0, 40).forEach((o) => {
    const words = fold(o.getAttribute('data-size'), 20);
    if (LOOKS_SIZE.test(words) && !pageSizes.some((x) => x.size === words)) pageSizes.push({ size: words, available: offered(o) });
  });
  product.pageSizes = pageSizes.slice(0, 30);
  if (!product.sizes.length && pageSizes.length) { pageSizes.forEach((x) => addSize(x.size, 'page')); }
  product.sizes = product.sizes.slice(0, 30);
  if (!product.color) {
    const colourGroup = Array.from(document.querySelectorAll('fieldset, [role="radiogroup"], [role="listbox"], [data-colour-picker], [data-color-picker]')).slice(0, 30)
      .find((g) => COLOUR_GROUP.test(labelled(g)) || g.hasAttribute('data-colour-picker') || g.hasAttribute('data-color-picker'));
    const chosen = colourGroup && colourGroup.querySelector('[aria-checked="true"], [aria-pressed="true"], [aria-selected="true"], input[type="radio"]:checked');
    const words = chosen ? fold(chosen.getAttribute('aria-label') || chosen.getAttribute('title') || (chosen.id && (document.querySelector(`label[for="${CSS.escape(chosen.id)}"]`) || {}).textContent) || chosen.getAttribute('value') || chosen.textContent, 40) : '';
    if (words) { product.color = words; product.from.color = 'page'; }
  } else product.from.color = 'json-ld';

  /* ---- a fit the page states under its own "Fit" label ---- */
  if (!fit) {
    for (const label of Array.from(document.querySelectorAll('dt, th')).slice(0, 300)) {
      if (!/^fit:?$/i.test(text(label, 10))) continue;
      const value = label.tagName === 'DT' ? label.nextElementSibling : label.parentElement && label.parentElement.querySelector('td');
      const said = text(value, 40);
      if (said) { fit = said; break; }
    }
  }

  /* ---- tables ---- */
  const inView = (el) => {
    if (!el.getClientRects().length) return false;
    const style = getComputedStyle(el);
    return style.visibility !== 'hidden' && style.display !== 'none';
  };
  /* the tab a tab panel belongs to (role="tab"), by the panel's
     aria-labelledby or the tab's aria-controls: its name, or '' */
  const tabOf = (panel) => {
    if (!panel) return '';
    const ids = fold(panel.getAttribute('aria-labelledby'), 200).split(' ').filter(Boolean);
    const named = ids.map((id) => text(document.getElementById(id), 60)).filter(Boolean).join(' ');
    if (named) return named;
    const tab = panel.id && Array.from(document.querySelectorAll('[role="tab"][aria-controls]')).slice(0, 50)
      .find((t) => t.getAttribute('aria-controls').split(/\s+/).includes(panel.id));
    return text(tab, 60);
  };
  /* the words just before a table: its heading, a tab's name — never
     past another table, so a "Body size" heading over one table doesn't
     speak for the "Product size" table that follows it. In a tab panel,
     only the panel's own words and its tab's name: the tab list beside
     it names every tab, so it would speak for all of them */
  const HEADING = 'h1, h2, h3, h4, h5, h6, [role="heading"]';
  /* the containers that make a section of a page of their own */
  const SECTION = 'section, article, aside, nav, main, header, footer, form, fieldset, details, dialog, [role="region"], [role="dialog"], [role="article"], [role="complementary"], [role="main"], [role="form"]';
  /* a heading or a short line of text — a title for what follows, not content of its own */
  const labelLike = (el) => el.matches(HEADING) || (!el.querySelector('img, svg, picture, figure, video, canvas, iframe, ul, ol, dl')
    && !el.matches('img, svg, picture, figure, video, canvas, iframe, ul, ol, dl') && fold(el.textContent, 400).length <= 160);
  const wordsBefore = (table) => {
    let heading = '';
    const parts = [];
    /* the headings passed on the way, nearest first: a heading opening a
       long block ("Body measurements" over a paragraph) must survive its
       block being cut to the words nearest the table */
    const heads = [];
    const panel = table.closest('[role="tabpanel"]');
    const tab = tabOf(panel);
    let node = table;
    /* how many levels the walk has climbed out of the table's own parent: past
       there, only a label-like sibling (a heading or a short line of text,
       with no picture, list or table of its own) still speaks for the table —
       never another section's content, such as an image chart and its title */
    let climbed = 0;
    for (let steps = 0; node && steps < 12 && parts.join(' ').length < 300; steps++) {
      const prev = node.previousElementSibling;
      if (prev) {
        node = prev;
        if (prev.matches('table, [role="table"], [role="grid"]') || prev.querySelector('table, [role="table"], [role="grid"]')) break;
        if (prev.tagName === 'SCRIPT' || prev.tagName === 'STYLE') continue;
        if (climbed && !labelLike(prev)) break;
        /* an element's own words nearest the table: its end */
        const t = tail(prev.textContent, 300);
        if (t) parts.unshift(t);
        const own = prev.matches(HEADING) ? [prev] : Array.from(prev.querySelectorAll(HEADING)).slice(-3).reverse();
        own.forEach((h) => { const w = fold(h.textContent, 80); if (w && !heads.includes(w)) heads.push(w); });
        if (!heading && /^H[1-6]$/.test(prev.tagName)) heading = t;
      } else {
        if (node.parentElement === panel) break;
        node = node.parentElement;
        if (!node || node === document.body) break;
        /* never out of the table's own section: what comes before a section is another one's */
        if (node.matches(SECTION)) break;
        climbed += 1;
      }
    }
    /* a table in a size guide dialog, walled off from the dialog's own title by the sections it sits in (Zara's
       "Product dimensions" and the line under it, above an image and the unit switch): when the walk found no words,
       the dialog's last heading before the table — with no other table between them — and the short line just after
       it. Never a heading after the table, or one that speaks for another table */
    const dialog = table.closest('dialog[open], [role="dialog"], [aria-modal="true"]');
    if (dialog && !parts.length && !tab) {
      const FOLLOWS = Node.DOCUMENT_POSITION_FOLLOWING;
      const others = Array.from(dialog.querySelectorAll('table, [role="table"], [role="grid"]')).filter((t) => t !== table && !t.contains(table) && !table.contains(t));
      const title = Array.from(dialog.querySelectorAll(HEADING)).slice(0, 20)
        .filter((h) => !h.contains(table) && h.getClientRects().length && (h.compareDocumentPosition(table) & FOLLOWS)
          && !others.some((t) => (h.compareDocumentPosition(t) & FOLLOWS) && (t.compareDocumentPosition(table) & FOLLOWS)))
        .pop();
      const w = title ? fold(title.textContent, 80) : '';
      if (w) {
        const next = title.nextElementSibling;
        const line = next && next !== table && !next.contains(table) && !next.matches('table, [role="table"], [role="grid"]')
          && !next.querySelector('table, [role="table"], [role="grid"]') && !next.matches(HEADING) && labelLike(next) ? fold(next.textContent, 160) : '';
        parts.push(line ? `${w} ${line}` : w);
        heads.push(w);
        if (!heading && /^H[1-6]$/.test(title.tagName)) heading = w;
      }
    }
    /* the words nearest the table are kept: a long description above a
       short "Item Size Chart" line must never push that line out — and so
       is every heading between this table and the one before it, ahead of
       them, farthest first, as the page orders them */
    const near = tail(parts.join(' '), 300);
    const lead = fold(heads.filter((h) => !near.includes(h)).reverse().join(' '), 160);
    const words = lead ? `${lead} ${tail(parts.join(' '), Math.max(0, 299 - lead.length))}`.trim() : near;
    return { before: tab ? fold(`${tab} ${words.slice(-(299 - tab.length))}`, 300) : words.slice(-300), heading: heading || tab || null, tab: tab || null };
  };
  /* A size chart is a <table>, or a grid built from other elements with
     the standard ARIA table roles (role="table" or "grid", its rows
     role="row", its cells role="cell", "gridcell", "columnheader" or
     "rowheader") — how many shops draw theirs. Each is read the same way. */
  const CELL_ROLES = '[role="cell"], [role="gridcell"], [role="columnheader"], [role="rowheader"]';
  const rowsOf = (table) => (table.tagName === 'TABLE'
    ? Array.from(table.rows).map((tr) => Array.from(tr.cells))
    : Array.from(table.querySelectorAll('[role="row"]')).filter((r) => r.closest('table, [role="table"], [role="grid"]') === table)
      .map((r) => Array.from(r.querySelectorAll(CELL_ROLES)).filter((c) => c.closest('[role="row"]') === r)));
  /* The table with merged cells repeated where they sit (colspan,
     rowspan, aria-colspan, aria-rowspan). A merged heading read once
     ("Chest" over two columns) would shift every later column one to the
     left — a "Length" column reading the circumference column's values —
     so both readings, deterministic and AI-assisted, use this grid. */
  /* A cell the page itself hides — display: none, or hidden — such as a CM / IN chart's other unit, kept beside the
     one shown in the same row (a header "Chest" over two cells, 100 and 39.5", only one of them drawn): left out, so
     every heading keeps its own column and no value is read under another's heading. Only the cell's own style
     counts: a cell hidden because its whole table is (a tab not chosen) is kept, as the table is. */
  const hiddenCell = (cell) => cell.hidden || getComputedStyle(cell).display === 'none';
  const spanOf = (cell, prop, aria, max) => {
    const n = Number(cell[prop] || cell.getAttribute(aria)) || 1;
    return Math.min(Math.max(n, 1), max);
  };
  const gridOf = (table) => {
    const out = [];
    rowsOf(table).slice(0, MAX_ROWS).forEach((cells, r) => {
      out[r] = out[r] || [];
      let c = 0;
      cells.forEach((cell) => {
        if (hiddenCell(cell)) return;
        while (out[r][c] !== undefined) c += 1;
        const t = text(cell, MAX_CELL);
        const cs = spanOf(cell, 'colSpan', 'aria-colspan', MAX_COLUMNS);
        const rs = spanOf(cell, 'rowSpan', 'aria-rowspan', 3);
        for (let dr = 0; dr < rs && r + dr < MAX_ROWS; dr++) {
          out[r + dr] = out[r + dr] || [];
          for (let dc = 0; dc < cs && c + dc < MAX_COLUMNS; dc++) out[r + dr][c + dc] = t;
        }
        c += cs;
      });
    });
    return out.map((row) => Array.from({ length: Math.min(row.length, MAX_COLUMNS) }, (_, i) => (row[i] === undefined ? '' : row[i])))
      .filter((cells) => cells.some(Boolean));
  };
  /* The unit a size guide's own unit switch has selected (a CM / IN radio
     pair or toggle beside the table): the one control state collect reads,
     and only whether each unit's control is on — never a value typed.
     A control's live state (.checked) and what it announces (aria-checked,
     aria-pressed, aria-selected, or aria-current — Zara's CM / IN buttons) must agree, or nothing is selected; so
     must there be exactly one unit on. { offered: ['cm', 'in'], selected:
     'cm' | 'in' | null, conflict } for the nearest switch around the
     table, or null when there is none. Nothing is guessed from the brand,
     the address or the numbers. */
  const UNIT_OF_CONTROL = (words) => {
    const t = fold(words, 24).toLowerCase();
    if (/^(in|inch|inches)$/.test(t)) return 'in';
    if (/^(cm|centimet(?:er|re)s?)$/.test(t)) return 'cm';
    return null;
  };
  const controlWords = (c) => {
    if (c.tagName === 'INPUT') {
      const label = (c.id && document.querySelector(`label[for="${CSS.escape(c.id)}"]`)) || c.closest('label');
      return label ? label.textContent : c.getAttribute('aria-label') || '';
    }
    return c.getAttribute('aria-label') || c.textContent;
  };
  /* true, false, null (states nothing), or undefined (its two signals disagree) */
  const controlOn = (c) => {
    const said = ['aria-checked', 'aria-pressed', 'aria-selected', 'aria-current'].map((a) => c.getAttribute(a)).find((v) => v === 'true' || v === 'false');
    const announced = said === undefined ? null : said === 'true';
    const live = c.tagName === 'INPUT' ? Boolean(c.checked) : null;
    if (announced !== null && live !== null && announced !== live) return undefined;
    return live !== null ? live : announced;
  };
  const unitSwitch = (table) => {
    let node = table.parentElement;
    for (let steps = 0; node && node !== document.body && steps < 8; steps++, node = node.parentElement) {
      const controls = Array.from(node.querySelectorAll('input[type="radio"], [role="radio"], [role="tab"], [aria-pressed], [aria-selected], [aria-current]'))
        .slice(0, 40).filter((c) => !table.contains(c))
        .map((c) => ({ c, unit: UNIT_OF_CONTROL(controlWords(c)) })).filter((x) => x.unit);
      if (!controls.length) continue;
      const offered = ['cm', 'in'].filter((u) => controls.some((x) => x.unit === u));
      const states = controls.map((x) => ({ unit: x.unit, on: controlOn(x.c) }));
      const conflict = states.some((s) => s.on === undefined);
      const on = [...new Set(states.filter((s) => s.on === true).map((s) => s.unit))];
      return { offered, selected: !conflict && offered.length === 2 && on.length === 1 ? on[0] : null, conflict };
    }
    return null;
  };

  const tables = [];
  const found = Array.from(document.querySelectorAll('table, [role="table"], [role="grid"]'))
    .filter((t) => t.tagName === 'TABLE' || !t.closest('table'))
    .slice(0, 40);
  for (const table of found) {
    if (tables.length >= MAX_TABLES) break;
    if (table.querySelector('input, select, textarea, button')) continue;
    const rows = gridOf(table);
    if (rows.length < 2) continue;
    const around = wordsBefore(table);
    tables.push({
      rows,
      grid: rows,
      caption: text(table.tagName === 'TABLE' ? table.caption : document.getElementById(table.getAttribute('aria-labelledby') || '') || null, 160) || fold(table.getAttribute('aria-label'), 160) || null,
      before: around.before,
      heading: around.heading,
      tab: around.tab,
      visible: inView(table),
      inDialog: Boolean(table.closest('dialog[open], [role="dialog"], [aria-modal="true"]')),
      unitSwitch: unitSwitch(table)
    });
  }

  /* ---- links to the retailer's own size guide ---- */
  const guides = [];
  for (const a of Array.from(document.querySelectorAll('a[href]')).slice(0, 2000)) {
    if (guides.length >= 3) break;
    const words = `${text(a, 80)} ${fold(a.getAttribute('aria-label'), 80)} ${fold(a.getAttribute('title'), 80)}`;
    if (!GUIDE_WORDS.test(words)) continue;
    const url = webUrl(a.getAttribute('href'));
    if (url && !guides.some((g) => g.url === url)) guides.push({ url, text: text(a, 80) || null });
  }

  /* size-guide buttons (many shops open their guide from a button, not a
     link): their words only, to tell the shopper what to open */
  const guideButtons = [];
  for (const b of Array.from(document.querySelectorAll('button, [role="button"], summary')).slice(0, 2000)) {
    if (guideButtons.length >= 3) break;
    const words = text(b, 80) || fold(b.getAttribute('aria-label'), 80);
    if (words && GUIDE_WORDS.test(words) && !guideButtons.includes(words)) guideButtons.push(words);
  }

  /* ---- what kind of page this is, as the page itself says: its og:type, whether it carries
     product: meta tags (product:price:amount…) or schema.org Product microdata, and the types its
     structured data declares. Read for one thing only: whether a page that names something and
     nothing more is a product page (extract.js pageIs), never a category, search or article ---- */
  /* schema.org Product microdata: each item not inside another (a variant inside its product counts once) */
  const PRODUCT_ITEM = '[itemtype*="schema.org/Product" i]';
  const microdataProducts = Array.from(document.querySelectorAll(PRODUCT_ITEM)).slice(0, 40)
    .filter((el) => !(el.parentElement && el.parentElement.closest(PRODUCT_ITEM))).length;
  const pageKind = {
    ogType: meta('meta[property="og:type"]').slice(0, 40) || null,
    productMeta: Boolean(document.querySelector('meta[property^="product:"]')),
    microdata: microdataProducts > 0,
    microdataProducts: Math.min(microdataProducts, 20),
    ldTypes,
    ldProducts: Math.min(ldProducts, 20),
    ldGroups: Math.min(ldGroups, 20),
    mainTypes,
    mainProducts: Math.min(mainProducts, 20)
  };

  const canonical = document.querySelector('link[rel="canonical"]');
  return {
    pageKind,
    url: location.href,
    canonical: canonical ? webUrl(canonical.getAttribute('href')) : null,
    title: fold(document.title, 160) || null,
    retailer: meta('meta[property="og:site_name"]') || location.hostname.replace(/^www\d?\./, ''),
    product,
    fit,
    tables,
    guides,
    guideButtons,
    dialogOpen: Boolean(document.querySelector('dialog[open], [role="dialog"], [aria-modal="true"]'))
  };
}
