/* =========================================================
   Fynd — a photo for a record Fynd's list doesn't carry

   By the record's product code, from the brand's own photo file
   (brands/<brand>-photos.json, each with where it was read) — only an
   https address on that brand's own image host, the one its official
   product pages name, else none. A photo identifies the product: it never
   touches the record, its hash or whether it is verified. UNIQLO's photos
   stay with its list (./uniqlo.js).

   Used by GET ?records=1 (api/size-recommendation.js) and by the brands
   listed from Fynd's records (./records-brand.js).
   ========================================================= */

'use strict';

const RECORD_PHOTOS = {
  Nike: { hosts: ['static.nike.com'], photos: require('./nike-photos.json').photos },
  Carhartt: { hosts: ['imgcdn.carhartt.com'], photos: require('./carhartt-photos.json').photos },
  'H&M': { hosts: ['image.hm.com'], photos: require('./hm-photos.json').photos },
  Zara: { hosts: ['static.zara.net'], photos: require('./zara-photos.json').photos }
};

function recordPhoto(r) {
  const brand = RECORD_PHOTOS[r.brand];
  const url = brand && r.product && r.product.code ? brand.photos[r.product.code] : null;
  if (typeof url !== 'string') return null;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && brand.hosts.includes(u.hostname) ? url : null;
  } catch (err) { return null; }
}

/* the image hosts a brand's record photos may come from */
const photoHosts = (brand) => (RECORD_PHOTOS[brand] ? RECORD_PHOTOS[brand].hosts.slice() : []);

module.exports = { recordPhoto, photoHosts };
