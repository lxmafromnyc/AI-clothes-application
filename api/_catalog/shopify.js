/* =========================================================
   Fynd — a merchant's own Shopify product export, as product-feed rows

   A Shopify merchant can export its products from its own admin
   (Products → Export, a CSV file). This turns that file, as Shopify
   writes it, into the product-feed rows ./import.js already reads (one
   row per variant: id, item_group_id, title, link, …), so every check
   after it — the product rules (./product.js), the licence, duplicates,
   the sync's thresholds (./sync.js) — is the same as for any merchant.
   It is used only for a merchant whose reviewed config says its export
   is "shopify-csv" (sources/merchant.js feed), and nothing here reads a
   store: the file arrives by hand.

   How Shopify's file is read
     one product      every row with the same handle. The first of them
                      carries the product (its title, vendor, type…);
                      each row with an option value or a SKU is one
                      variant; a row with only an image adds a photo
     its code         the handle, in capitals ("loop-back-hoodie" →
                      "LOOP-BACK-HOODIE"): Shopify's export carries no
                      product ID a shopper sees, and the handle is what
                      its product page address carries. A handle that
                      isn't 3–64 letters, digits and hyphens is refused,
                      never shortened or changed
     its page         the merchant's productUrl with the handle in it
                      (config feed.productUrl) — Shopify's export has no
                      page address — checked like any page (on the
                      merchant's own hosts, carrying the code)
     colour, size     the option whose name is Color/Colour, and the one
                      named Size; any other option is not read. A size is
                      a label as sold, never a measurement
     price            the variant's price in the merchant's currency; a
                      compare-at price above it makes it a sale price
     stock            only where Shopify tracks the variant's inventory:
                      a quantity above 0 is in stock; 0 or less is out of
                      stock only when the variant may not be sold out of
                      stock (policy "deny"); otherwise it isn't known
     not live         a product whose status isn't "active", or that isn't
                      published, is read as discontinued: never listed
     description      Shopify's description is HTML: product.js refuses
                      markup, so it is dropped and said, never stripped
                      into something the merchant didn't write

   Header names: the column names Shopify's export has used (Handle,
   Body (HTML), Variant SKU, Image Src, Variant Price, …) and the names
   its newer export uses for the same columns (URL handle, Description,
   SKU, Product image URL, Price, …). A column this file doesn't name is
   ignored. Every value is read as text, never evaluated.
   ========================================================= */

'use strict';

/* each field Fynd reads, by every header Shopify has given it (lower case) */
const COLUMNS = {
  handle: ['handle', 'url handle'],
  title: ['title'],
  description: ['body (html)', 'description'],
  vendor: ['vendor'],
  type: ['type'],
  category: ['product category'],
  published: ['published', 'published on online store'],
  status: ['status'],
  option1Name: ['option1 name'],
  option1Value: ['option1 value'],
  option2Name: ['option2 name'],
  option2Value: ['option2 value'],
  option3Name: ['option3 name'],
  option3Value: ['option3 value'],
  sku: ['variant sku', 'sku'],
  price: ['variant price', 'price'],
  compareAt: ['variant compare at price', 'compare-at price'],
  tracker: ['variant inventory tracker', 'inventory tracker'],
  quantity: ['variant inventory qty', 'inventory quantity'],
  policy: ['variant inventory policy', 'continue selling when out of stock'],
  image: ['image src', 'product image url'],
  variantImage: ['variant image', 'variant image url'],
  gender: ['google shopping / gender'],
  ageGroup: ['google shopping / age group']
};

const HANDLE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

class ShopifyError extends Error {
  constructor(message, reason) { super(message); this.reason = reason || 'not-shopify'; }
}

/* whether a header row is Shopify's product export: a handle and a title, and a variant or image column */
function isShopifyHeader(header) {
  const has = (field) => COLUMNS[field].some((h) => header.includes(h));
  return Array.isArray(header) && has('handle') && has('title') && (has('sku') || has('option1Value') || has('image') || has('price'));
}

/* header → { field: column index } for the fields this file names */
function columnsOf(header) {
  const at = {};
  Object.entries(COLUMNS).forEach(([field, names]) => {
    const i = header.findIndex((h) => names.includes(h));
    if (i >= 0) at[field] = i;
  });
  return at;
}

const cell = (record, at, field) => (at[field] === undefined ? '' : String(record[at[field]] === undefined ? '' : record[at[field]]).trim());
const truthy = (v) => /^(true|yes|1)$/i.test(v);
const falsy = (v) => /^(false|no|0)$/i.test(v);

/* "29.5", "29.50" → "29.50"; anything else → null (the import then says the price was dropped) */
function amount(v) {
  if (!/^\d{1,6}(?:\.\d{1,2})?$/.test(v)) return null;
  const n = Number(v);
  return n > 0 ? n.toFixed(2) : null;
}

/* one variant's stock, only as far as Shopify's own columns say it */
function stockOf(record, at) {
  if (!cell(record, at, 'tracker')) return null;
  const qty = cell(record, at, 'quantity');
  if (!/^-?\d+$/.test(qty)) return null;
  if (Number(qty) > 0) return 'in stock';
  const policy = cell(record, at, 'policy').toLowerCase();
  /* the older export: "deny" / "continue"; the newer: whether it may be sold out of stock */
  return policy === 'deny' || falsy(policy) ? 'out of stock' : null;
}

/* Shopify's file (its header and records, as ./import.js table() splits them) → product-feed
   rows for this merchant. options: { productUrl, currency }. Returns { rows, notes, skipped }. */
function toFeedRows(table, options) {
  const o = options || {};
  const header = table.header;
  if (!isShopifyHeader(header)) throw new ShopifyError('This isn’t a Shopify product export: its header row names no Handle and Title with variant or image columns.', 'not-shopify');
  if (typeof o.productUrl !== 'string' || o.productUrl.split('{handle}').length !== 2) {
    throw new ShopifyError('A Shopify export needs the merchant’s product page address (config feed.productUrl) with {handle} in it.', 'no-product-url');
  }
  const at = columnsOf(header);
  const products = new Map();
  const order = [];
  const notes = [];
  table.records.forEach((record, index) => {
    const handle = cell(record, at, 'handle');
    const entry = { record, file: index + 2 };
    if (!products.has(handle)) { products.set(handle, []); order.push(handle); }
    products.get(handle).push(entry);
  });
  const rows = [];
  /* each row's line in Shopify's own file (its header is line 1), so a refused row is named there */
  const fileRows = [];
  let skipped = 0;
  order.forEach((handle) => {
    const group = products.get(handle);
    const first = group.find((e) => cell(e.record, at, 'title')) || group[0];
    const fr = first.record;
    /* a handle Fynd can't use as a code: one row, refused by the import with its reason */
    const code = HANDLE.test(handle) ? handle.toUpperCase() : null;
    const link = code ? o.productUrl.replace('{handle}', encodeURIComponent(handle)) : null;
    const images = [];
    group.forEach((e) => { const src = cell(e.record, at, 'image'); if (src && !images.includes(src)) images.push(src); });
    const optionNames = [1, 2, 3].map((n) => cell(fr, at, `option${n}Name`).toLowerCase());
    const optionIndex = (re) => optionNames.findIndex((n) => re.test(n));
    const colourAt = optionIndex(/^colou?rs?$/);
    const sizeAt = optionIndex(/^sizes?$/);
    const status = cell(fr, at, 'status').toLowerCase();
    const published = cell(fr, at, 'published');
    const live = (!status || status === 'active') && !falsy(published);
    if (!live) skipped += 1;
    const base = {
      item_group_id: code || handle,
      brand: cell(fr, at, 'vendor') || undefined,
      title: cell(fr, at, 'title') || undefined,
      description: cell(fr, at, 'description') || undefined,
      link: link || undefined,
      product_type: cell(fr, at, 'type') || cell(fr, at, 'category') || undefined,
      gender: cell(fr, at, 'gender').toLowerCase() || undefined,
      age_group: cell(fr, at, 'ageGroup').toLowerCase() || undefined
    };
    if (!live) base.status = 'discontinued';
    const variants = group.filter((e) => cell(e.record, at, 'sku') || cell(e.record, at, 'option1Value') || cell(e.record, at, 'price'));
    if (!variants.length) variants.push(first);
    variants.forEach((e, n) => {
      const r = e.record;
      const value = (i) => (i >= 0 ? cell(r, at, `option${i + 1}Value`) : '');
      const own = cell(r, at, 'variantImage');
      const price = amount(cell(r, at, 'price'));
      const compare = amount(cell(r, at, 'compareAt'));
      const onSale = price && compare && Number(compare) > Number(price);
      const row = Object.assign({}, base, {
        id: cell(r, at, 'sku') || `${code || handle.toUpperCase()}-V${n + 1}`,
        image_link: own || images[0] || undefined,
        additional_image_link: images.filter((u) => u !== (own || images[0])).join(',') || undefined,
        color: value(colourAt) || undefined,
        size: value(sizeAt) || undefined
      });
      const given = cell(r, at, 'price');
      if (onSale) { row.price = `${compare} ${o.currency}`; row.sale_price = `${price} ${o.currency}`; } else if (price) row.price = `${price} ${o.currency}`;
      else if (given) row.price = given; /* not a plain amount: the import drops it and says so */
      const stock = stockOf(r, at);
      if (stock) row.availability = stock;
      Object.keys(row).forEach((k) => row[k] === undefined && delete row[k]);
      rows.push(row);
      fileRows.push(e.file);
    });
    if (!code) notes.push(`row ${first.file}: the handle "${handle.slice(0, 64)}" isn’t 3–64 lower-case letters, digits and hyphens, so it can’t be the product’s code`);
  });
  return { rows, fileRows, notes, skipped };
}

module.exports = { toFeedRows, isShopifyHeader, columnsOf, COLUMNS, ShopifyError };
