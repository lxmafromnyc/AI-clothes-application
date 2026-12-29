/* =========================================================
   Fynd — a Google Merchant Center XML product feed, as product-feed rows

   Many merchants already keep a product feed for Google Merchant
   Center: an RSS 2.0 file (or Atom 1.0) with one <item> (or <entry>)
   per variant, its fields in Google's namespace (<g:id>, <g:title>,
   <g:link>, <g:item_group_id>, <g:size>…). This reads exactly that
   shape into the product-feed rows ./import.js already reads, so every
   check after it is the same as for a merchant's CSV.

   It is deliberately not an XML parser. It reads only:
     items      each <item>…</item> or <entry>…</entry>, in order
     fields     each child element of an item whose content is plain
                text (or one CDATA section): <g:size>M</g:size>. A child
                holding elements of its own (<g:shipping>…</g:shipping>)
                is skipped, never flattened
     text       the five predefined entities and numeric character
                references; any other entity refuses the feed
   and refuses, before reading anything, a file that declares a DTD or
   an entity (<!DOCTYPE, <!ENTITY, <!ELEMENT, <!ATTLIST), so nothing can
   expand, include or fetch anything. Attributes are never read. A field
   Fynd doesn't use is ignored.
   ========================================================= */

'use strict';

class MerchantXmlError extends Error {
  constructor(message, reason) { super(message); this.reason = reason || 'bad-xml'; }
}

/* Google's field → the product-feed row field ./import.js reads */
const FIELDS = {
  id: 'id', item_group_id: 'item_group_id', title: 'title', description: 'description', link: 'link',
  image_link: 'image_link', additional_image_link: 'additional_image_link', product_type: 'product_type',
  gender: 'gender', age_group: 'age_group', color: 'color', size: 'size', price: 'price', sale_price: 'sale_price',
  availability: 'availability', brand: 'brand'
};
/* a field that may be given more than once: its values, comma-separated */
const REPEATED = new Set(['additional_image_link']);
const ENTITIES = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

/* whether a body is XML at all: its first character, past a byte-order mark and white space, is "<" */
const looksXml = (body) => typeof body === 'string' && body.replace(/^\uFEFF/, '').trimStart().startsWith('<');
/* whether it is meant as a product feed: its root, past an XML declaration and comments, is <rss>
   or <feed> — or it declares a DTD, which is refused (read()) whatever its root. Anything else (an
   HTML error page) is no feed of this kind, and is left for ./import.js to refuse as it always has */
function isMerchantXml(body) {
  if (!looksXml(body)) return false;
  const head = body.replace(/^\uFEFF/, '').slice(0, 65536);
  if (/<!\s*(DOCTYPE|ENTITY|ELEMENT|ATTLIST|NOTATION)/i.test(head)) return true;
  const start = head.replace(/^\s*<\?xml[^>]*\?>/, '').replace(/^(\s*<!--[\s\S]*?-->)+/, '').trimStart();
  return /^<(rss|feed)[\s>]/.test(start);
}

function decode(raw) {
  const cdata = /^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/.exec(raw);
  if (cdata) return cdata[1];
  if (raw.includes('<')) return null;
  return raw.replace(/&(#x[0-9a-fA-F]{1,6}|#\d{1,7}|[a-zA-Z]+);/g, (m, e) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      if (!Number.isFinite(code) || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) throw new MerchantXmlError('The feed has a character reference that isn’t a character.', 'bad-xml');
      return String.fromCodePoint(code);
    }
    if (!Object.prototype.hasOwnProperty.call(ENTITIES, e)) throw new MerchantXmlError(`The feed uses an entity (&${e.slice(0, 20)};) that isn’t one of XML’s five: entities aren’t read.`, 'xml-entity');
    return ENTITIES[e];
  });
}

/* one item's text → a product-feed row */
function rowOf(inner) {
  const row = {};
  const re = /<([A-Za-z_][\w.-]*(?::[A-Za-z_][\w.-]*)?)(\s[^<>]*?)?(\/)?>/g;
  let m;
  while ((m = re.exec(inner))) {
    const tag = m[1];
    if (m[3]) continue; /* <g:x/>: empty */
    const close = `</${tag}>`;
    /* the nearest close of this tag; a CDATA section may hold "<" */
    let end = inner.indexOf(close, re.lastIndex);
    const cdataAt = inner.indexOf('<![CDATA[', re.lastIndex);
    if (cdataAt >= 0 && cdataAt < end) {
      const cdataEnd = inner.indexOf(']]>', cdataAt);
      if (cdataEnd < 0) throw new MerchantXmlError('The feed ends inside a CDATA section.', 'bad-xml');
      end = inner.indexOf(close, cdataEnd);
    }
    if (end < 0) throw new MerchantXmlError(`An item’s <${tag.slice(0, 40)}> is never closed.`, 'bad-xml');
    const content = inner.slice(re.lastIndex, end);
    re.lastIndex = end + close.length;
    const name = tag.includes(':') ? tag.slice(tag.indexOf(':') + 1) : tag;
    const field = FIELDS[name];
    if (!field) continue;
    const value = decode(content);
    /* a child holding elements of its own is not a plain field: skipped */
    if (value === null) continue;
    const text = value.trim();
    if (!text) continue;
    if (REPEATED.has(field) && row[field]) row[field] = `${row[field]},${text}`;
    else if (row[field] === undefined) row[field] = text;
  }
  return row;
}

/* A Google Merchant Center XML feed → { rows }. options.maxRows caps the items read. */
function read(body, options) {
  const o = options || {};
  if (!looksXml(body)) throw new MerchantXmlError('This isn’t an XML feed.', 'not-xml');
  /* comments say nothing about a product, and are never read for one */
  const text = body.replace(/^\uFEFF/, '').replace(/<!--[\s\S]*?-->/g, '');
  /* nothing that could declare, expand or fetch anything is read at all */
  if (/<!\s*(DOCTYPE|ENTITY|ELEMENT|ATTLIST|NOTATION)/i.test(text)) throw new MerchantXmlError('The feed declares a DTD or an entity: such a feed isn’t read, since nothing in a product feed needs one.', 'xml-dtd');
  const start = text.replace(/^\s*<\?xml[^>]*\?>/, '').trimStart();
  const root = /^<(rss|feed)[\s>]/.exec(start);
  if (!root) throw new MerchantXmlError('This isn’t a Google Merchant Center feed: its root is neither <rss> nor <feed>.', 'not-merchant-xml');
  const itemTag = root[1] === 'rss' ? 'item' : 'entry';
  if (root[1] === 'rss' && !/xmlns:g\s*=\s*["']http:\/\/base\.google\.com\/ns\/1\.0["']/.test(start.slice(0, 2000))) {
    throw new MerchantXmlError('This RSS file doesn’t declare Google’s product namespace (xmlns:g="http://base.google.com/ns/1.0").', 'not-merchant-xml');
  }
  const rows = [];
  const open = new RegExp(`<${itemTag}(\\s[^<>]*)?>`, 'g');
  const close = `</${itemTag}>`;
  let m;
  while ((m = open.exec(text))) {
    const end = text.indexOf(close, open.lastIndex);
    if (end < 0) throw new MerchantXmlError(`An <${itemTag}> is never closed.`, 'bad-xml');
    rows.push(rowOf(text.slice(open.lastIndex, end)));
    if (o.maxRows && rows.length > o.maxRows) throw new MerchantXmlError(`The feed has more than ${o.maxRows} items.`, 'too-many-rows');
    open.lastIndex = end + close.length;
  }
  if (!rows.length) throw new MerchantXmlError(`The feed has no <${itemTag}> items.`, 'empty');
  return { rows };
}

module.exports = { read, looksXml, isMerchantXml, decode, MerchantXmlError, FIELDS };
