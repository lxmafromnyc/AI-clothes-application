/* =========================================================
   Fynd — garment families and subtypes: the one list

   What a product is, for sizing, in two parts kept apart:

     family    which measurements and reference garments can be set
               beside it at all: upper_body (chest, length, sleeves,
               shoulders), lower_body (waist, hip, inseam, rise, thigh,
               outseam) — or footwear, which Fynd doesn't compare
     subtype   what it is within that family: it picks the words shown,
               the reference garments tried first, and what its
               comparison needs

   The subtype id is the category id everywhere else (a sizing record's
   `category`, a saved garment's key on the fit profile, a chart's
   `type`). The three ids Fynd compared first — hoodies, sweatshirts,
   tshirts — are unchanged.

   classify(name) reads a product's own name, never a guess past it:
   footwear first (so "Leather Sneakers" is never a top), then each
   subtype by its own words, with the words that only look like another
   kind set aside first ("Bootcut", "Sneaker Graphic T-Shirt",
   "Short-Sleeve Shirt", "Hooded Jacket"). A name that says no kind is
   null — the shopper says what it is.

   Which saved garments may be a product's reference is its family's
   rule alone (referenceOrder): any top for any top — a T-shirt beside a
   hoodie, a jacket beside a sweater — and any pair for any pair, a long
   pair beside shorts only on the measurements a leg's length doesn't
   change. Never a top for a pair, or a pair for a top. Whether they are
   then compared is the engine's, as for any reference: three measurements
   taken the same way, chest among them (a pair: the waist and one more),
   methods and construction matched, units normalised.
   `group` only orders them (the nearest kind first) and names the
   engine's body-chart groups (engine.js FAMILY: a size label read as a
   chest range stays within hoodies and sweatshirts, or T-shirts).
   Outerwear beside a reference that isn't outerwear carries a layering
   note — words only.

   Shared by the server (api/_sizing/engine.js, decision.js) and the
   browser (the extension's vendor copy, extract.js and sidepanel.js).
   ========================================================= */

(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.FyndGarmentFamilies = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const FAMILIES = ['upper_body', 'lower_body', 'footwear'];
  const FAMILY_WORDS = { upper_body: 'upper-body', lower_body: 'lower-body', footwear: 'footwear' };

  /* Every subtype Fynd compares. `one` is how a sentence names one; `label` the card's word; `group` the nearest
     kinds (see above); `reference` whether a shopper may save one as a reference garment — every subtype, so any
     top stands in for any top either way round (a sweater for a hoodie, a hoodie for a sweater) */
  const SUBTYPES = [
    { id: 'tshirts', family: 'upper_body', group: 'tees', label: 'T-shirt', one: 'T-shirt', reference: true },
    { id: 'polos', family: 'upper_body', group: 'tees', label: 'Polo', one: 'polo', reference: true },
    { id: 'shirts', family: 'upper_body', group: 'tees', label: 'Shirt', one: 'shirt', reference: true },
    { id: 'hoodies', family: 'upper_body', group: 'fleece', label: 'Hoodie', one: 'hoodie', reference: true },
    { id: 'sweatshirts', family: 'upper_body', group: 'fleece', label: 'Sweatshirt', one: 'sweatshirt', reference: true },
    { id: 'knitwear', family: 'upper_body', group: 'fleece', label: 'Sweater', one: 'sweater', reference: true },
    { id: 'cardigans', family: 'upper_body', group: 'fleece', label: 'Cardigan', one: 'cardigan', reference: true },
    { id: 'outerwear', family: 'upper_body', group: 'outerwear', label: 'Outerwear', one: 'jacket or coat', layer: true, reference: true },
    { id: 'pants', family: 'lower_body', group: 'long-bottoms', label: 'Pants', one: 'pair of pants', reference: true },
    { id: 'jeans', family: 'lower_body', group: 'long-bottoms', label: 'Jeans', one: 'pair of jeans', reference: true },
    { id: 'sweatpants', family: 'lower_body', group: 'long-bottoms', label: 'Sweatpants', one: 'pair of sweatpants', reference: true },
    { id: 'shorts', family: 'lower_body', group: 'shorts', label: 'Shorts', one: 'pair of shorts', reference: true }
  ];
  const BY_ID = Object.fromEntries(SUBTYPES.map((s) => [s.id, s]));
  const IDS = SUBTYPES.map((s) => s.id);
  const UPPER = IDS.filter((id) => BY_ID[id].family === 'upper_body');
  const LOWER = IDS.filter((id) => BY_ID[id].family === 'lower_body');
  const REFERENCE_TYPES = IDS.filter((id) => BY_ID[id].reference);

  const familyOf = (id) => (BY_ID[id] ? BY_ID[id].family : null);
  const groupOf = (id) => (BY_ID[id] ? BY_ID[id].group : null);
  const labelOf = (id) => (BY_ID[id] ? BY_ID[id].label : null);
  const oneOf = (id) => (BY_ID[id] ? BY_ID[id].one : null);
  const sameFamily = (a, b) => Boolean(familyOf(a) && familyOf(a) === familyOf(b));

  /* The references a product of this subtype may be compared with, best first: its own subtype, then its group's,
     then every other reference of its family — never one of another family. Compatibility is the family alone; the
     order only prefers the nearest kind when the shopper has several. `lengthsApart`: a long pair beside shorts
     (either way) — compared only on the measurements a leg's length doesn't change */
  function referenceOrder(id) {
    const s = BY_ID[id];
    if (!s || s.family === 'footwear') return [];
    const kin = IDS.filter((x) => BY_ID[x].family === s.family && BY_ID[x].reference);
    const own = kin.filter((x) => x === id);
    const group = kin.filter((x) => x !== id && BY_ID[x].group === s.group);
    /* outerwear: a fleece top before a T-shirt, the nearer layer — an order only, never a restriction */
    const near = (x) => (s.layer && BY_ID[x].group === 'fleece' ? 0 : 1);
    const rest = kin.filter((x) => x !== id && BY_ID[x].group !== s.group).sort((x, y) => near(x) - near(y));
    return own.concat(group, rest);
  }
  const compatible = (product, reference) => referenceOrder(product).includes(reference);
  /* a long pair (pants, jeans, sweatpants) beside shorts, either way: the leg's length isn't comparable */
  const lengthsApart = (a, b) => familyOf(a) === 'lower_body' && familyOf(b) === 'lower_body' && (groupOf(a) === 'shorts') !== (groupOf(b) === 'shorts');
  /* outerwear set beside a reference that isn't: room for what is worn under it isn't measured */
  const layering = (product, reference) => Boolean(BY_ID[product] && BY_ID[product].layer && BY_ID[reference] && !BY_ID[reference].layer && sameFamily(product, reference));

  /* ---------- the product's own name ---------- */
  const lower = (name) => String(name || '').toLowerCase().replace(/[’`]/g, "'");
  /* words that name a cut, a print or socks, set aside before footwear is looked for: "Bootcut Jeans", "Boot-Leg
     Trousers", "Sneaker Graphic T-Shirt", "Ankle Socks" are no footwear */
  const NOT_FOOTWEAR = /\bboot[\s-]?(cut|leg)\b|\bsneaker[\s-]?(graphic|print|logo)\b|\b(boot|sneaker|ankle|no[\s-]?show|crew|dress)?[\s-]?socks?\b/g;
  const FOOTWEAR = /\b(shoes?|sneakers?|trainers?|boots?|booties|loafers?|sandals?|heels|stilettos?|pumps|flats|clogs?|slides|slippers?|mules|espadrilles?|oxfords|brogues?|moccasins?|flip[\s-]?flops?|footwear)\b/;
  /* a clothing word: the product is clothing whatever else its name says ("Oxford Shirt", "Trainer Jacket") */
  const APPAREL = /\b(t-?shirts?|tees?|hood(ie|y|ed)|hoodies|sweatshirts?|sweaters?|jumpers?|cardigans?|knit(s|wear|ted)?|shirts?|polos?|jackets?|coats?|blazers?|parkas?|vests?|pants?|trousers?|jeans?|chinos?|joggers?|sweatpants?|shorts|leggings?)\b/;
  /* the extension's own rules, as they were (extract.js before this module): outerwear before anything else ("Hooded
     Parka" is no hoodie), a bottom before any top word ("Sweat Shorts" is no sweatshirt). "Short" alone is a sleeve
     ("Short-Sleeve T-Shirt") — shorts only as the name's last word or after a bottom's own fabric or form ("Sweat
     Short", "Denim Short"); "Jean" alone is a bottom only as the name's last word ("90s Relaxed Jean"), never a name
     in a title ("Jean-Michel Basquiat Tee") */
  const OUTERWEAR = /\b(jackets?|coats?|overcoats?|pea ?coats?|rain ?coats?|top ?coats?|trench ?coats?|car ?coats?|parkas?|blazers?|blousons?|windbreakers?|anoraks?|puffers?|gilets?|shackets?)\b/;
  const SHORTS = /\bshorts\b|\bshort\s*$|\b(sweat|denim|jean|cargo|chino|linen|fleece|board|swim|running|gym|bike|biker|athletic|pull-?on|mesh|nylon|twill)\s+short\b(?![-\s]*sleeve)/;
  const JEANS = /\bjeans\b|\bjean\s*$|\bdenim (pants?|trousers?)\b/;
  const SWEATPANTS = /\bsweat ?pants?\b|\bjoggers?\b|\btrack ?pants?\b/;
  const PANTS = /\bpants?\b|\btrousers?\b|\bchinos?\b|\bslacks\b|\bcargos\b/;
  /* skirts and leggings are bottoms Fynd names no subtype for: never made pants */
  const OTHER_BOTTOMS = /\b(skirts?|leggings?|skorts?)\b/;
  const RULES = [
    ['outerwear', (n) => OUTERWEAR.exec(n)],
    ['shorts', (n) => SHORTS.exec(n)],
    ['jeans', (n) => JEANS.exec(n)],
    ['sweatpants', (n) => SWEATPANTS.exec(n)],
    ['pants', (n) => PANTS.exec(n)],
    ['hoodies', (n) => /\bhood(ie|y|ed)\b|\bhoodies\b/.exec(n)],
    /* "crew neck sweat" as a whole word: a crew neck sweater is knitwear, not a sweatshirt. "Sweat" as its own word
       names a sweatshirt's fabric only beside a top's own form (UNIQLO's "Sweat Half-Zip Pullover") */
    ['sweatshirts', (n) => /\bsweat ?shirts?\b|\bcrew ?neck sweats?\b/.exec(n)
      || (/\bsweat\b/.test(n) && /\bpull-?over\b|\b(half|quarter|1\/4|1\/2)[\s-]?zip\b|\bcrew ?neck\b|\bmock ?neck\b/.exec(n))],
    ['tshirts', (n) => /\bt-?shirts?\b|\btees?\b/.exec(n)],
    ['polos', (n) => /\bpolos?\b/.exec(n)],
    ['cardigans', (n) => /\bcardigans?\b/.exec(n)],
    /* a sweater, jumper or knit — never a material alone ("Cashmere", "Fleece") or a closure ("Quarter-Zip") */
    ['knitwear', (n) => /\bsweaters?\b|\bjumpers?\b|\bknit(s|wear|ted)?\b/.exec(n)],
    ['shirts', (n) => /\b(over)?shirts?\b/.exec(n)]
  ];
  /* "Short-Sleeve" and "Long-Sleeve" are sleeves, set aside before any word is read as a kind */
  const SET_ASIDE = /\b(short|long)[\s-]?sleeve[ds]?\b/g;

  /* { family, subtype, noun } for a name that says what it is, or null */
  function classify(name) {
    const raw = lower(name);
    if (!raw.trim()) return null;
    const n = raw.replace(NOT_FOOTWEAR, ' ').replace(SET_ASIDE, ' ');
    const foot = FOOTWEAR.exec(n);
    if (foot && !APPAREL.test(n)) return { family: 'footwear', subtype: 'footwear', noun: foot[1] };
    if (OTHER_BOTTOMS.test(n) && !SHORTS.test(n) && !JEANS.test(n) && !SWEATPANTS.test(n) && !PANTS.test(n)) return null;
    for (const [id, test] of RULES) {
      const m = test(n);
      if (m) return { family: BY_ID[id].family, subtype: id, noun: nounOf(id, m[0]) };
    }
    return null;
  }
  /* the word a sentence uses for this product: "jacket", "coat", "blazer" — the name's own, or the subtype's */
  function nounOf(id, said) {
    const w = String(said || '').trim().replace(/\s+/g, ' ');
    if (id === 'outerwear' && w) return w.replace(/s$/, '');
    return oneOf(id);
  }
  /* a product's noun from its name, within the subtype it is known to be (a jacket, a coat, a blazer) */
  function nounFor(id, name) {
    const c = classify(name);
    return c && c.subtype === id ? c.noun : oneOf(id);
  }

  return { FAMILIES, FAMILY_WORDS, SUBTYPES, IDS, UPPER, LOWER, REFERENCE_TYPES, familyOf, groupOf, labelOf, oneOf, sameFamily, referenceOrder, compatible, lengthsApart, layering, classify, nounFor };
});
