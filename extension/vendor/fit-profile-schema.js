/* =========================================================
   Fynd — the Shopper Fit Profile: its shape, and what it may hold

   The foundation brand-specific size recommendations will be built on.
   Every part of it is optional:

     measurements     height and chest for tops; waist and hip kept for
                      bottoms. One unit for all of them, chosen by the
                      shopper: inches or centimetres.
     brandSizes       the size somebody usually buys in a brand, for a
                      category, and how it fits them.
     fitPreferences   fitted, regular, relaxed or oversized — per
                      category, so a hoodie and a sweatshirt can differ.

   From version 3, the fit guide on the home page (assets/guide.js)
   answers per type of clothing — T-shirts, hoodies, sweatshirts, pants,
   sweatpants, jeans, or something else:

     garments         { <type>: { anchor, fitGoal, troubleZones } }, one
                      entry for each type the shopper has answered, keyed
                      by its id in GARMENTS. Nothing answered for one
                      type is ever read as an answer for another: a
                      T-shirt that fits is not a pair of jeans that fits.

       anchor         a piece of that type the shopper owns that fits
                      perfectly: its brand and its size, and for jeans
                      and pants sized by the waist, its length. A
                      reference point, not a measurement — nothing here
                      turns "Levi's 32 × 32" into a waist. That needs the
                      brand's verified size chart, which recommendation
                      code will have to look up before it estimates
                      anything.
       fitGoal        how they like that type to fit: slim, true to size,
                      or relaxed/oversized. Oversized hoodies and
                      regular jeans are two answers, not one.
       troubleZones   where that type usually goes wrong on them, from
                      that type's own list — sleeves for tops, legs and
                      seat for jeans. About garments, not bodies. An
                      empty list means "none of these"; null means the
                      question was not answered.
       name           "Something else" only: what the garment is, in the
                      shopper's words ("shorts"), or null. A label, not an
                      answer — kept only beside at least one of the three.
       line           (version 4) the sizing line the shopper's size is
                      in and they shop: men, women, unisex or not-sure,
                      exactly as chosen; null when not answered. A label
                      like name: kept only beside an answer. Size
                      recommendations (api/_sizing/engine.js) read it and
                      never guess it.

       favorite       (version 5; T-shirts, hoodies and sweatshirts — the
                      types marked `favorite` in GARMENTS) the answer to
                      "Do you own a T-shirt (hoodie, sweatshirt) that
                      fits you exactly how you like?": perfect,
                      close or none; null when not answered. "none" is an
                      answer, and clears the anchor.

       For those types the anchor may also carry, each optional:

         product        { name, url }: the product, in the shopper's
                        words or as a link. Kept as said; a link keeps
                        only its address (no query or fragment) and is
                        never fetched. The size engine matches it against
                        Fynd's own sizing records; nothing here claims a
                        match.
         likes          what makes its fit good, from FAVORITE_LIKES.
                        An empty list is not kept: not said is null.
         measurements   the garment itself, measured at home, laid flat:
                        { unit, chestWidth, shoulderWidth, sleeveLength,
                        bodyLength }, each by the method in
                        GARMENT_MEASURES — chest is a flat width armpit
                        to armpit, never a circumference. Stored as
                        entered, in the unit said; never converted here.
                        Plausible ranges depend on the sleeve: short for
                        T-shirts, long for hoodies and sweatshirts.
         notes          what they like about its fit, in their own words
                        (up to 200 characters): the profile's only free
                        text, read by nothing that scores, never logged.

       Together these are the shopper's fit reference for that type: a
       hoodie reference never stands in for a T-shirt one.

     Each of the three is null until it is answered, and a type with all
     three (and `favorite`, where asked) unanswered is not kept at all.

   And, kept from version 2, the first guide's three answers, which were
   about "a top", not about any one type:

     anchor, fitGoal, troubleZones   at the top level, exactly as saved.
                      Version 3 never moves them into a type — the shopper
                      never said whether that top was a T-shirt or a
                      hoodie — and the new guide never writes them. The
                      fit profile page shows them, in the words they were
                      asked in, and can clear them.

   One file, loaded by the page and required by api/fit-profile.js, so
   the rules the page checks while somebody types are the rules the
   server enforces. The page's check is a courtesy; the server's is the
   one that decides, and it runs every save through normalise() below.

   ---------------------------------------------------------
   Units are never guessed
   ---------------------------------------------------------
   A measurement is stored exactly as entered, beside the unit the
   shopper said it was in. Nothing here converts on the way in, and a
   value with no unit is refused rather than given a default: "40" is a
   chest in inches or a mistake in centimetres, and only the shopper
   knows which. The ranges below are stated separately for each unit, so
   a value that is only plausible in the other one is refused with a
   message that says so — it is never quietly read as the other unit.

   ---------------------------------------------------------
   Growing without breaking anybody
   ---------------------------------------------------------
   Every stored profile carries `schemaVersion`. upgrade() reads any
   version this file knows and returns the current shape, filling what
   an older profile never had with "not said". A new version adds a step
   to UPGRADES; a new type of clothing is a row in GARMENTS. Neither
   touches a profile already saved: a version 1 or 2 profile reads as
   version 3 with no types answered, and its measurements, usual sizes,
   per-category fits and version 2 answers exactly as they were.

   A save that leaves out a field added after version 1 keeps the stored
   value (api/_fit-profile.js), so a page that predates the field cannot
   erase it. A profile written by a later version than this file knows
   is never read as this one, and never saved over.

   Nothing else is collected. There is no weight, no photograph and no
   free-text note here, and a field this file does not name is dropped
   rather than stored.
   ========================================================= */

(function (global) {
  'use strict';

  const SCHEMA_VERSION = 7;
  /* The version of Fynd's canonical measurement methods
     (api/_sizing/methods.js REGISTRY_VERSION) a saved reference's
     methods are named under. The server checks every id against that
     registry; one it doesn't know is "not stated", and never compared. */
  /* 2: the lower body's measurements (waist, hips, inseam, rise, thigh, outseam); every version-1 id is unchanged */
  const METHODS_REGISTRY_VERSION = 2;
  const METHOD_ID = /^[a-z][a-z-]{1,39}$/;

  const UNITS = ['in', 'cm'];
  const UNIT_NAME = { in: 'inches', cm: 'centimetres' };
  const CM_PER_INCH = 2.54;

  /* What is plausible for an adult, in each unit, stated rather than
     converted so each bound is a round number somebody can read. The
     ranges overlap a little at the edges (a 60 cm chest and a 60 in
     chest are both possible), which is exactly why the unit is asked
     for rather than inferred. */
  const MEASUREMENTS = {
    height: { label: 'Height', tops: true, range: { in: [48, 90], cm: [120, 230] } },
    chest: { label: 'Chest', tops: true, range: { in: [24, 67], cm: [60, 170] } },
    waist: { label: 'Waist', tops: false, range: { in: [20, 67], cm: [50, 170] } },
    hip: { label: 'Hip', tops: false, range: { in: [24, 71], cm: [60, 180] } }
  };
  const MEASUREMENT_KEYS = Object.keys(MEASUREMENTS);

  /* The categories the fit profile page's usual sizes and preferred fit
     cover: tops, hoodies and sweatshirts. The guide's types of clothing
     are GARMENTS below; bringing these two lists together is later work,
     and until then neither is read as the other. */
  const CATEGORIES = [
    { id: 'hoodies', label: 'Hoodies', group: 'tops' },
    { id: 'sweatshirts', label: 'Sweatshirts', group: 'tops' }
  ];
  const CATEGORY_IDS = CATEGORIES.map((c) => c.id);

  const FIT_FEEDBACK = [
    { id: 'too-small', label: 'Too small' },
    { id: 'about-right', label: 'About right' },
    { id: 'too-large', label: 'Too large' }
  ];
  const FIT_FEEDBACK_IDS = FIT_FEEDBACK.map((f) => f.id);

  const FIT_PREFERENCES = [
    { id: 'fitted', label: 'Fitted' },
    { id: 'regular', label: 'Regular' },
    { id: 'relaxed', label: 'Relaxed' },
    { id: 'oversized', label: 'Oversized' }
  ];
  const FIT_PREFERENCE_IDS = FIT_PREFERENCES.map((f) => f.id);

  /* Offered as suggestions. A brand's own label — 38, M Tall, 2XL — is
     accepted as typed. */
  const COMMON_SIZES = ['XXS', 'XS', 'S', 'M', 'L', 'XL', 'XXL', '3XL', '4XL'];

  const LIMITS = { brands: 50, brandLength: 60, sizeLength: 16, garmentNameLength: 40 };

  /* ---------- the fit guide: types of clothing (version 3) ----------
     `label` is the card; `one` and `many` are the words a question uses
     ("What brand and size of T-shirt…", "How do you like your jeans…").
     Only the id is ever stored, so no stored answer depends on how a
     label is spelled or pluralised.

     `group` picks the trouble spots, the brands offered and the fit
     cards' wording; `sizes` the sizes offered; `lengths` whether a waist
     size can carry a length, as jeans and pants are sold. "Something
     else" is anything the guide does not cover by name: the shopper may
     say what it is (`named`), and it is asked about in words that fit
     any garment. */
  const GARMENTS = [
    { id: 'tshirts', label: 'T-shirts', one: 'T-shirt', many: 'T-shirts', group: 'tops', sizes: 'letter', favorite: true, sleeves: 'short' },
    { id: 'hoodies', label: 'Hoodies', one: 'hoodie', many: 'hoodies', group: 'tops', sizes: 'letter', favorite: true, sleeves: 'long' },
    { id: 'sweatshirts', label: 'Sweatshirts', one: 'sweatshirt', many: 'sweatshirts', group: 'tops', sizes: 'letter', favorite: true, sleeves: 'long' },
    /* `measured`: a lower-body reference garment may keep its own measurements (LOWER_MEASURES) and how well it
       fits, like a favourite top — kept by the extension and the server; the guide's cards still ask only for a
       brand, a size and a length (the guide shows the favourite-piece questions for `favorite` types alone) */
    { id: 'pants', label: 'Pants', one: 'pants', many: 'pants', group: 'trousers', sizes: 'waist-or-letter', lengths: true, measured: true },
    { id: 'sweatpants', label: 'Sweatpants', one: 'sweatpants', many: 'sweatpants', group: 'sweatpants', sizes: 'letter', measured: true },
    { id: 'jeans', label: 'Jeans', one: 'jeans', many: 'jeans', group: 'trousers', sizes: 'waist', lengths: true, measured: true },
    /* `guide: false`: a reference type only (the extension's saved garments) — never one of the guide's cards */
    { id: 'shorts', label: 'Shorts', one: 'shorts', many: 'shorts', group: 'trousers', sizes: 'waist-or-letter', measured: true, guide: false },
    /* the other tops, as references only: a top's own four measurements (GARMENT_MEASURES), by their sleeves' ranges
       (`sleeves: 'any'`: a shirt's may be short or long) */
    { id: 'polos', label: 'Polos', one: 'polo', many: 'polos', group: 'tops', sizes: 'letter', measured: true, guide: false, sleeves: 'short' },
    { id: 'shirts', label: 'Shirts', one: 'shirt', many: 'shirts', group: 'tops', sizes: 'letter', measured: true, guide: false, sleeves: 'any' },
    { id: 'knitwear', label: 'Sweaters', one: 'sweater', many: 'sweaters', group: 'tops', sizes: 'letter', measured: true, guide: false, sleeves: 'long' },
    { id: 'cardigans', label: 'Cardigans', one: 'cardigan', many: 'cardigans', group: 'tops', sizes: 'letter', measured: true, guide: false, sleeves: 'long' },
    { id: 'outerwear', label: 'Jackets and coats', one: 'jacket or coat', many: 'jackets and coats', group: 'tops', sizes: 'letter', measured: true, guide: false, sleeves: 'long' },
    { id: 'other', label: 'Something else', one: null, many: 'clothes', group: 'other', sizes: 'letter', named: true }
  ];
  const GARMENT_IDS = GARMENTS.map((g) => g.id);

  /* The sizes the guide offers. "Not sure" is stored as null, never as a
     size. Letter sizes from COMMON_SIZES and any whole waist in
     WAIST_RANGE are accepted too, for a later editor that offers more. */
  const LETTER_SIZES = ['XS', 'S', 'M', 'L', 'XL', 'XXL', '3XL'];
  const WAIST_SIZES = ['26', '27', '28', '29', '30', '31', '32', '33', '34', '36', '38', '40', '42'];
  const LENGTHS = ['28', '29', '30', '31', '32', '33', '34', '36'];
  const WAIST_RANGE = [24, 50];
  const LENGTH_RANGE = [26, 38];

  /* Offered in the guide's brand list for each group; anything else is
     typed under "Other brand", with BRAND_SUGGESTIONS to pick from. Any
     of these typed in any case is stored as spelled here. */
  const BRANDS = {
    tops: ['Nike', 'UNIQLO', 'Zara', 'H&M', 'Carhartt'],
    trousers: ['Levi’s', 'UNIQLO', 'Zara', 'Gap', 'Carhartt'],
    sweatpants: ['Nike', 'Adidas', 'UNIQLO', 'Champion', 'Lululemon'],
    other: ['Nike', 'UNIQLO', 'Zara', 'H&M', 'Gap']
  };
  const ANCHOR_BRANDS = Object.keys(BRANDS).reduce((all, group) => all.concat(BRANDS[group].filter((b) => !all.includes(b))), []);
  const BRAND_SUGGESTIONS = ['Abercrombie & Fitch', 'Adidas', 'American Eagle', 'Banana Republic', 'Champion', 'Dickies',
    'Everlane', 'Gap', 'H&M', 'J.Crew', 'Lacoste', 'Lee', 'Levi’s', 'Lululemon', 'Madewell', 'Old Navy', 'Patagonia',
    'Puma', 'Ralph Lauren', 'The North Face', 'Under Armour', 'Wrangler'];

  /* `nearest` is the per-category fit each goal sits closest to, for
     code that has to read the two together. Relaxed/oversized spans two
     of them, and is kept as one answer rather than forced into either.
     `hint` is the card's second line, in words for the group. */
  const FIT_GOALS = [
    {
      id: 'slim', label: 'Tight / Slim', nearest: ['fitted'],
      hint: { tops: 'Close to the body', trousers: 'Slim or skinny leg', sweatpants: 'Tapered and close', other: 'Close to the body' }
    },
    {
      id: 'true-to-size', label: 'True to Size', nearest: ['regular'],
      hint: { tops: 'Just as it’s labelled', trousers: 'Regular, straight leg', sweatpants: 'Regular, not baggy', other: 'Just as it’s labelled' }
    },
    {
      id: 'oversized', label: 'Relaxed / Oversized', nearest: ['relaxed', 'oversized'],
      hint: { tops: 'Room to move', trousers: 'Loose or baggy leg', sweatpants: 'Baggy and roomy', other: 'Room to move' }
    }
  ];
  const FIT_GOAL_IDS = FIT_GOALS.map((g) => g.id);

  /* Each group's own list. A spot from one list is refused for a type
     in another: legs are not a T-shirt's problem. */
  const TROUBLE_ZONES = {
    tops: [
      { id: 'sleeves-short', label: 'Sleeves are too short' },
      { id: 'torso-short', label: 'Torso is too short' },
      { id: 'neckline-tight', label: 'Neckline is too tight' },
      { id: 'chest-tight', label: 'Too tight across the chest' },
      { id: 'waist-loose', label: 'Fits my chest but is too loose around the waist' }
    ],
    trousers: [
      { id: 'legs-short', label: 'Legs are too short' },
      { id: 'legs-long', label: 'Legs are too long' },
      { id: 'waist-tight', label: 'Too tight around the waist' },
      { id: 'hips-tight', label: 'Too tight around the hips or seat' },
      { id: 'thighs-tight', label: 'Too tight around the thighs' },
      { id: 'legs-loose', label: 'Waist fits but legs are too loose' }
    ],
    sweatpants: [
      { id: 'legs-length', label: 'Legs are too short or too long' },
      { id: 'waist-fit', label: 'Waist is too tight or too loose' },
      { id: 'thighs-tight', label: 'Too tight around the thighs' },
      { id: 'legs-baggy', label: 'Too baggy through the legs' }
    ],
    other: [
      { id: 'too-short', label: 'Too short' },
      { id: 'too-long', label: 'Too long' },
      { id: 'too-tight', label: 'Too tight' },
      { id: 'too-loose', label: 'Too loose' }
    ]
  };

  /* The version 2 guide asked about "a top", in these words. Its answers
     are kept and shown as they were asked, never re-read through the
     lists above. */
  const LEGACY_GUIDE = {
    fitGoals: { slim: 'Tight / Slim Fit', 'true-to-size': 'True to Size', oversized: 'Cozy / Oversized' },
    troubleZones: [
      { id: 'sleeves-short', label: 'Sleeves are always too short' },
      { id: 'torso-short', label: 'Torso is always too short' },
      { id: 'neckline-tight', label: 'Necklines are too tight' },
      { id: 'waist-loose', label: 'Fits my chest but bags out at my waist' }
    ]
  };
  const LEGACY_ZONE_IDS = LEGACY_GUIDE.troubleZones.map((z) => z.id);
  /* The version 2 sizes, for its anchor; still accepted from a page
     loaded before version 3. */
  const ANCHOR_SIZES = ['XS', 'S', 'M', 'L', 'XL', 'XXL'];

  /* The fields added after version 1. A save that leaves one out keeps
     what is stored (see the header). */
  /* The sizing lines the guide offers beside the size that fits.
     "Not sure" is kept as itself: it is an answer, and it is not men's. */
  const SIZING_LINES = [
    { id: 'men', label: 'Men’s' },
    { id: 'women', label: 'Women’s' },
    { id: 'unisex', label: 'Unisex' },
    { id: 'not-sure', label: 'Not sure' }
  ];
  const SIZING_LINE_IDS = SIZING_LINES.map((l) => l.id);

  /* ---------- the favourite-fitting piece (version 5) ----------
     For a type marked `favorite` (T-shirts, so far). The question, its
     three answers, what may make that piece's fit good, and the
     measurements a shopper can take of it at home. */
  const FAVORITE_ANSWERS = [
    { id: 'perfect', label: 'Yes, I have the perfect fit.' },
    { id: 'close', label: 'I have one that’s close.' },
    { id: 'none', label: 'Not really / I’m not sure.' }
  ];
  const FAVORITE_IDS = FAVORITE_ANSWERS.map((a) => a.id);

  const FAVORITE_LIKES = [
    { id: 'shoulders', label: 'Shoulder fit' },
    { id: 'chest', label: 'Chest' },
    { id: 'sleeves', label: 'Sleeve length' },
    { id: 'length', label: 'Body length' },
    { id: 'looseness', label: 'Overall looseness or tightness' },
    { id: 'feel', label: 'The overall feel' }
  ];
  const FAVORITE_LIKE_IDS = FAVORITE_LIKES.map((l) => l.id);

  /* How each is measured, laid flat — the same names and methods as
     api/_sizing/schema.js's garment dimensions, so the size engine can
     set them beside a brand's own chart where the methods match. The
     ranges are stated per unit like MEASUREMENTS, and per kind of
     sleeve (GARMENTS' `sleeves`): `range` for a short-sleeved T-shirt,
     `longRange` for a hoodie or sweatshirt. A chest past its range is
     most often a circumference, and the message says so. */
  const GARMENT_MEASURES = {
    chestWidth: {
      label: 'Chest, flat', method: 'flat-width-armpit-to-armpit',
      how: 'Lay it flat and measure straight across, armpit to armpit.',
      range: { in: [14, 36], cm: [35, 92] },
      longRange: { in: [16, 40], cm: [40, 102] }
    },
    shoulderWidth: {
      label: 'Shoulders', method: 'seam-to-seam',
      how: 'Across the back, from one shoulder seam to the other.',
      range: { in: [12, 30], cm: [30, 76] },
      longRange: { in: [12, 32], cm: [30, 82] }
    },
    sleeveLength: {
      label: 'Sleeve', method: 'shoulder-seam-to-cuff',
      how: 'From the shoulder seam to the end of the sleeve (the cuff).',
      range: { in: [3, 16], cm: [7, 40] },
      longRange: { in: [14, 34], cm: [35, 87] }
    },
    bodyLength: {
      label: 'Length', method: 'high-point-shoulder-to-hem',
      how: 'From the top of the shoulder, beside the collar, straight down to the hem.',
      range: { in: [18, 40], cm: [45, 102] },
      longRange: { in: [18, 40], cm: [45, 102] }
    }
  };
  const GARMENT_MEASURE_KEYS = Object.keys(GARMENT_MEASURES);
  /* A lower-body reference garment's own measurements, laid flat or along a seam — the same names and methods as
     api/_sizing/methods.js's lower-body dimensions. Each one way only: a waist or hip laid flat and one all the way
     around are different measurements, never converted. Ranges span an adult's shorts to full-length trousers. */
  const LOWER_MEASURES = {
    waistWidth: {
      label: 'Waist, flat', method: 'flat-waistband-width',
      how: 'Button it, lay it flat, and measure straight across the top of the waistband, edge to edge.',
      range: { in: [10, 32], cm: [25, 82] }
    },
    hipWidth: {
      label: 'Hips, flat', method: 'flat-hip-width',
      how: 'Lay it flat and measure straight across the widest part of the hips, just above the crotch seam.',
      range: { in: [13, 36], cm: [33, 92] }
    },
    inseam: {
      label: 'Inseam', method: 'crotch-seam-to-hem',
      how: 'Along the inside of one leg, from the crotch seam down to the hem.',
      range: { in: [1, 40], cm: [3, 102] }
    },
    frontRise: {
      label: 'Front rise', method: 'crotch-seam-to-front-waistband',
      how: 'From the crotch seam up the front to the top of the waistband.',
      range: { in: [5, 18], cm: [13, 46] }
    },
    thighWidth: {
      label: 'Thigh, flat', method: 'flat-thigh-width-below-crotch',
      how: 'Lay one leg flat and measure straight across it, just below the crotch.',
      range: { in: [6, 20], cm: [15, 51] }
    },
    outseam: {
      label: 'Outseam', method: 'waistband-top-to-hem',
      how: 'Along the outside of one leg, from the top of the waistband down to the hem.',
      range: { in: [8, 50], cm: [20, 127] }
    }
  };
  const LOWER_MEASURE_KEYS = Object.keys(LOWER_MEASURES);
  /* the lower-body types a reference may be measured for */
  const LOWER_TYPES = ['pants', 'jeans', 'sweatpants', 'shorts'];
  /* every garment measurement the profile knows, upper and lower, by key */
  const ALL_MEASURES = Object.assign({}, GARMENT_MEASURES, LOWER_MEASURES);
  const ALL_MEASURE_KEYS = Object.keys(ALL_MEASURES);
  /* a type's own measurements: the lower body's for pants, jeans, sweatpants and shorts; the four of a top otherwise */
  const measuresFor = (garmentId) => (LOWER_TYPES.includes(garmentId) ? LOWER_MEASURES : GARMENT_MEASURES);
  const measureKeysFor = (garmentId) => Object.keys(measuresFor(garmentId));
  /* the plausible range of one measurement, for one type, in one unit (null for a measurement the type doesn't take) */
  const measureRange = (garmentId, key, unit) => {
    const own = measuresFor(garmentId)[key];
    if (!own) return null;
    if (own.longRange === undefined) return own.range[unit];
    const g = GARMENTS.find((x) => x.id === garmentId);
    /* a top the guide has no card for, or one whose sleeves may be either (a shirt): short or long sleeves alike */
    if (!g || g.sleeves === 'any') return [Math.min(own.range[unit][0], own.longRange[unit][0]), Math.max(own.range[unit][1], own.longRange[unit][1])];
    return ((g.sleeves === 'long') ? own.longRange : own.range)[unit];
  };
  /* Another legitimate way to measure the same dimension of the same
     garment, kept beside the form's own measurement — never instead of
     it, never converted from it. Retailers differ: UNIQLO measures length
     and sleeve from the centre back of the neck, Zara from the shoulder.
     A saved garment may hold one of each of these, asked for only when a
     product's chart uses that method (api/_sizing/select-measurements.js)
     and stored as { dimension, method, value } in the measurements' own
     unit. Only these three, each with its own plausible range: a sleeve
     from the centre back runs across half the back as well. */
  const ALTERNATE_MEASURES = {
    bodyLength: {
      method: 'center-back-to-hem', label: 'Length from the centre back',
      how: 'Lay it flat, face down. From the centre of the back of the neck, where the collar meets the body, straight down to the hem.',
      range: { in: [16, 38], cm: [40, 97] },
      longRange: { in: [16, 38], cm: [40, 97] }
    },
    sleeveLength: {
      method: 'center-back-to-cuff', label: 'Sleeve from the centre back',
      how: 'Lay it flat, face down, the sleeve straight out. From the centre of the back of the neck, across the shoulder and down the sleeve to the end of the cuff.',
      range: { in: [8, 26], cm: [20, 66] },
      longRange: { in: [24, 46], cm: [60, 117] }
    },
    shoulderWidth: {
      method: 'broadest-part-of-shoulders', label: 'Shoulders at the broadest point',
      how: 'Lay it flat, face down. Straight across the back at the widest part of the shoulders — not seam to seam.',
      range: { in: [12, 30], cm: [30, 76] },
      longRange: { in: [12, 32], cm: [30, 82] }
    }
  };
  const ALTERNATE_KEYS = Object.keys(ALTERNATE_MEASURES);
  const MAX_ALTERNATES = ALTERNATE_KEYS.length;
  /* the plausible range for one value as the method it was taken by measures it, or null for a method the profile doesn't take */
  const methodRange = (garmentId, key, method, unit) => {
    const own = measuresFor(garmentId)[key];
    if (own && method === own.method) return measureRange(garmentId, key, unit);
    const alt = measuresFor(garmentId) === GARMENT_MEASURES ? ALTERNATE_MEASURES[key] : null;
    if (!alt || alt.method !== method) return null;
    const g = GARMENTS.find((x) => x.id === garmentId);
    if (!g || g.sleeves === 'any') return [Math.min(alt.range[unit][0], alt.longRange[unit][0]), Math.max(alt.range[unit][1], alt.longRange[unit][1])];
    return ((g.sleeves === 'long') ? alt.longRange : alt.range)[unit] || null;
  };

  /* notes: what the shopper likes about its fit, in their own words —
     the only free text in the profile, kept short and never logged */
  const PRODUCT_LIMITS = { name: 80, url: 300, notes: 200 };

  const LEGACY_FIELDS = ['anchor', 'fitGoal', 'troubleZones'];
  const GUIDE_FIELDS = LEGACY_FIELDS.concat('garments');

  /* What somebody types when they do not know their size. Each is read
     as "unknown" — never as a size. */
  const UNKNOWN_SIZE = new Set(['unknown', 'not sure', 'not-sure', 'unsure', 'dont know', 'don’t know', "don't know", 'idk', '?', 'n/a', 'na', '-']);
  const LETTER_SIZE = /^(?:[2-6]?x{0,4}[sl]|m|[2-6]x)$/i;
  const SIZE_CHARACTERS = /^[\p{L}\p{N} ./+\-()]+$/u;

  /* ---------- small helpers ---------- */

  const isPlainObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
  const has = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
  const round1 = (value) => Math.round(value * 10) / 10;
  const blank = (value) => value === null || value === undefined || (typeof value === 'string' && !value.trim());

  const cleanText = (raw) => String(raw).normalize('NFC')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  /* One brand however it is typed: "H&M", "h & m" and "H & M " are the
     same brand, so they share a key and cannot be listed twice. */
  const brandKey = (name) => cleanText(name || '')
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '');

  const rangeOf = (key, unit) => (MEASUREMENTS[key] && MEASUREMENTS[key].range[unit]) || null;

  const garmentOf = (id) => GARMENTS.find((g) => g.id === id) || null;
  const zonesFor = (id) => { const g = garmentOf(id); return g ? TROUBLE_ZONES[g.group] : []; };
  const brandsFor = (id) => { const g = garmentOf(id); return g ? BRANDS[g.group] : []; };
  const isWaistSize = (size) => typeof size === 'string' && /^\d{2}$/.test(size);
  const inRange = (text, [min, max]) => /^\d{2}$/.test(text) && Number(text) >= min && Number(text) <= max;

  /* The sizes the guide offers for a type: letter sizes, waist sizes,
     or both (pants come either way), and lengths where a waist can
     carry one. */
  function sizesFor(id) {
    const g = garmentOf(id);
    if (!g) return null;
    return {
      letter: g.sizes === 'waist' ? null : LETTER_SIZES,
      waist: g.sizes === 'letter' ? null : WAIST_SIZES,
      lengths: g.lengths ? LENGTHS : null
    };
  }

  /* A converted value, shown as such. Used by the page when the shopper
     switches unit, never by normalise(). */
  function convert(value, from, to) {
    if (from === to) return value;
    return round1(from === 'in' ? value * CM_PER_INCH : value / CM_PER_INCH);
  }

  /* 70 -> { feet: 5, inches: 10 }. Rounded once, so 71.96 is 6 ft 0 in
     and never 5 ft 12 in. */
  function feetAndInches(totalInches) {
    const total = round1(totalInches);
    const feet = Math.floor(total / 12);
    const inches = round1(total - feet * 12);
    return inches >= 12 ? { feet: feet + 1, inches: 0 } : { feet, inches };
  }

  const formatNumber = (value) => String(round1(value));

  const formatHeightInches = (value) => {
    const { feet, inches } = feetAndInches(value);
    return `${feet} ft ${formatNumber(inches)} in`;
  };

  /* A number, as JSON sends it or a form field holds it. Anything else —
     "5'10", "40in", "1e2", true — is not read at all. */
  function readNumber(raw) {
    if (blank(raw)) return { blank: true };
    if (typeof raw === 'number') return Number.isFinite(raw) ? { ok: true, value: raw } : { ok: false };
    if (typeof raw === 'string') {
      const text = raw.trim();
      return /^\d{1,4}(\.\d+)?$/.test(text) ? { ok: true, value: Number(text) } : { ok: false };
    }
    return { ok: false };
  }

  function rangeMessage(key, value, unit) {
    const { label } = MEASUREMENTS[key];
    const [min, max] = rangeOf(key, unit);
    const other = unit === 'in' ? 'cm' : 'in';
    const [otherMin, otherMax] = rangeOf(key, other);

    const span = key === 'height' && unit === 'in'
      ? `${formatHeightInches(min)} and ${formatHeightInches(max)} (${min}–${max} in)`
      : `${min} and ${max} ${unit}`;
    let message = `${label} should be between ${span}.`;

    /* Said, never done: a value that fits the other unit is pointed out
       so the shopper can change the unit themselves. */
    if (value >= otherMin && value <= otherMax) {
      message += ` ${formatNumber(value)} looks like ${UNIT_NAME[other]} — if that is how you measured, switch the unit to ${UNIT_NAME[other]}.`;
    }
    return message;
  }

  /* ---------- the empty profile, and reading a stored one ---------- */

  function empty() {
    const measurements = { unit: null };
    MEASUREMENT_KEYS.forEach((key) => { measurements[key] = null; });
    return {
      schemaVersion: SCHEMA_VERSION,
      measurements,
      brandSizes: [],
      fitPreferences: {},
      anchor: null,
      fitGoal: null,
      troubleZones: null,
      garments: {}
    };
  }

  const emptyGarment = (id) => {
    const g = garmentOf(id);
    const entry = g && g.named
      ? { anchor: null, fitGoal: null, troubleZones: null, name: null, line: null }
      : { anchor: null, fitGoal: null, troubleZones: null, line: null };
    if (g && g.favorite) entry.favorite = null;
    return entry;
  };

  /* Nothing said about this type. "None of these" is an answer, so an
     empty list of trouble spots is not empty; nor is "Not really" to the
     favourite question. */
  const garmentIsEmpty = (entry) => !entry || (!entry.anchor && !entry.fitGoal && !Array.isArray(entry.troubleZones) && !entry.favorite);

  /* Each step takes a profile of version N and returns version N + 1.
     Version 1 had no guide; version 2's guide asked about "a top". Each
     step adds what is new, unanswered, and touches nothing older. */
  const UPGRADES = {
    1: (profile) => Object.assign({}, profile, { schemaVersion: 2, anchor: null, fitGoal: null, troubleZones: null }),
    2: (profile) => Object.assign({}, profile, { schemaVersion: 3, garments: {} }),
    /* version 4 adds each type's sizing line, unanswered; upgrade()
       shapes it in */
    3: (profile) => Object.assign({}, profile, { schemaVersion: 4 }),
    /* version 5 adds the favourite T-shirt's answer and details,
       unanswered; upgrade() shapes them in */
    4: (profile) => Object.assign({}, profile, { schemaVersion: 5 }),
    /* version 6 records how each of a reference garment's measurements
       was taken. Every one saved before was entered by this form, which
       measures each dimension one way (GARMENT_MEASURES), so that is the
       method recorded for it — named, so a later change to the form can
       never relabel it */
    5: (profile) => {
      const garments = isPlainObject(profile.garments) ? Object.fromEntries(Object.entries(profile.garments).map(([type, entry]) => {
        const anchor = isPlainObject(entry) && isPlainObject(entry.anchor) ? entry.anchor : null;
        if (!anchor || !isPlainObject(anchor.measurements) || isPlainObject(anchor.methods)) return [type, entry];
        const given = GARMENT_MEASURE_KEYS.filter((key) => typeof anchor.measurements[key] === 'number' && Number.isFinite(anchor.measurements[key]));
        const methods = given.length ? Object.assign({ registry: 1 }, Object.fromEntries(given.map((key) => [key, GARMENT_MEASURES[key].method]))) : null;
        return [type, methods ? Object.assign({}, entry, { anchor: Object.assign({}, anchor, { methods }) }) : entry];
      })) : profile.garments;
      return Object.assign({}, profile, { schemaVersion: 6, garments });
    },
    /* version 7 lets a saved garment keep alternate measurements
       (ALTERNATE_MEASURES). None was taken before, so nothing changes:
       every garment keeps its measurements and methods as they were */
    6: (profile) => Object.assign({}, profile, { schemaVersion: 7 })
  };

  /* the form's own method for each measurement given, under this registry
     version; null when none is given */
  function methodsFor(measurements, garmentId) {
    const form = garmentId ? measuresFor(garmentId) : ALL_MEASURES;
    const given = Object.keys(form).filter((key) => typeof measurements[key] === 'number' && Number.isFinite(measurements[key]));
    if (!given.length) return null;
    /* named under the first registry version that holds every method given: a top's four are version 1's, as they
       always were (a top saved again keeps exactly the methods block it had); a lower-body measurement is version 2's */
    const registry = given.every((key) => GARMENT_MEASURE_KEYS.includes(key)) ? 1 : METHODS_REGISTRY_VERSION;
    return Object.assign({ registry }, Object.fromEntries(given.map((key) => [key, form[key].method])));
  }

  /* a stored methods block, shaped: its registry version and an id for
     each measurement given, as stored — never filled in. Null with no
     measurements. */
  function shapeMethods(raw, measurements) {
    if (!measurements || !isPlainObject(raw)) return null;
    const out = { registry: Number.isInteger(raw.registry) ? raw.registry : null };
    ALL_MEASURE_KEYS.forEach((key) => {
      if (measurements[key] !== null && measurements[key] !== undefined && typeof raw[key] === 'string' && METHOD_ID.test(raw[key])) out[key] = raw[key];
    });
    return out;
  }

  /* A stored anchor in its shape for the type: a length only where the
     type has lengths. Null when nothing in it was said. */
  function shapeAnchor(garment, raw) {
    if (!isPlainObject(raw)) return null;
    const brand = typeof raw.brand === 'string' ? raw.brand : null;
    const size = typeof raw.size === 'string' ? raw.size : null;
    const length = garment && garment.lengths && typeof raw.length === 'string' ? raw.length : null;
    const details = garment && (garment.favorite || garment.measured) ? shapeDetails(raw, garment) : null;
    if (!brand && !size && !length && !hasDetails(details)) return null;
    if (garment && garment.lengths) return Object.assign({ brand, size, length }, garment.measured ? onlySaid(details) : {});
    return Object.assign({ brand, size }, onlySaid(details));
  }

  /* Details not said are left out, so an anchor with none keeps the
     { brand, size } shape every earlier version stored. */
  const onlySaid = (details) => {
    const out = {};
    if (details) DETAIL_KEYS.forEach((k) => { if (details[k]) out[k] = details[k]; });
    return out;
  };

  /* The favourite piece's details, as stored: only named fields, each
     null when not said. */
  function shapeDetails(raw, garment) {
    const p = isPlainObject(raw.product) ? raw.product : null;
    const product = p && (typeof p.name === 'string' || typeof p.url === 'string')
      ? { name: typeof p.name === 'string' ? p.name : null, url: typeof p.url === 'string' ? p.url : null }
      : null;
    const likes = Array.isArray(raw.likes) ? FAVORITE_LIKE_IDS.filter((id) => raw.likes.includes(id)) : [];
    const m = isPlainObject(raw.measurements) ? raw.measurements : null;
    let measurements = null;
    /* the type's own measurements, as stored (a top's four; a lower-body garment's own) */
    const keys = garment ? measureKeysFor(garment.id) : GARMENT_MEASURE_KEYS;
    if (m && UNITS.includes(m.unit)) {
      measurements = { unit: m.unit };
      keys.forEach((key) => {
        measurements[key] = typeof m[key] === 'number' && Number.isFinite(m[key]) ? m[key] : null;
      });
      if (keys.every((key) => measurements[key] === null)) measurements = null;
    }
    const notes = typeof raw.notes === 'string' && raw.notes ? raw.notes : null;
    const construction = SLEEVE_CONSTRUCTIONS.includes(raw.construction) ? raw.construction : null;
    return { product, likes: likes.length ? likes : null, measurements, methods: shapeMethods(raw.methods, measurements), alternates: shapeAlternates(raw.alternates, measurements), notes, construction };
  }
  /* stored alternates, as stored: each a known dimension with its one
     alternate method and a number — never filled in, never re-derived.
     Null without measurements (their unit) or with none. */
  function shapeAlternates(raw, measurements) {
    if (!measurements || !Array.isArray(raw)) return null;
    const seen = new Set();
    const out = raw.filter((a) => isPlainObject(a) && ALTERNATE_MEASURES[a.dimension] && a.method === ALTERNATE_MEASURES[a.dimension].method
      && typeof a.value === 'number' && Number.isFinite(a.value) && a.value > 0 && !seen.has(a.dimension) && seen.add(a.dimension))
      .map((a) => ({ dimension: a.dimension, method: a.method, value: a.value }));
    return out.length ? out : null;
  }
  /* How the garment's sleeves are attached, as the shopper says (anchor.construction): a
     measurement taken from a seam (shoulders seam to seam, sleeve from the shoulder seam) is
     compared only with a garment stated to be made the same way (api/_sizing/engine.js). Not
     said is null — never assumed. */
  const SLEEVE_CONSTRUCTIONS = ['set-in', 'raglan', 'drop-shoulder'];
  const DETAIL_KEYS = ['product', 'likes', 'measurements', 'methods', 'alternates', 'notes', 'construction'];
  const hasDetails = (d) => Boolean(d && DETAIL_KEYS.some((k) => d[k]));

  /* The current shape of whatever was stored, or null for something
     this version cannot read (a later schema, or not a profile at all).
     It re-shapes rather than re-validates: a profile was validated when
     it was saved, and tightening a range later must not make somebody's
     saved profile unreadable. Only named fields survive. */
  function upgrade(record) {
    if (!isPlainObject(record)) return null;
    const version = record.schemaVersion === undefined ? 1 : record.schemaVersion;
    if (!Number.isInteger(version) || version < 1 || version > SCHEMA_VERSION) return null;

    let current = record;
    for (let v = version; v < SCHEMA_VERSION; v += 1) current = UPGRADES[v](current);

    const shaped = empty();
    const m = isPlainObject(current.measurements) ? current.measurements : {};
    shaped.measurements.unit = UNITS.includes(m.unit) ? m.unit : null;
    MEASUREMENT_KEYS.forEach((key) => {
      shaped.measurements[key] = typeof m[key] === 'number' && Number.isFinite(m[key]) ? m[key] : null;
    });

    shaped.brandSizes = (Array.isArray(current.brandSizes) ? current.brandSizes : [])
      .filter(isPlainObject)
      .map((entry) => ({
        brand: typeof entry.brand === 'string' ? entry.brand : '',
        category: typeof entry.category === 'string' ? entry.category : '',
        size: typeof entry.size === 'string' ? entry.size : null,
        fit: typeof entry.fit === 'string' ? entry.fit : null
      }));

    const prefs = isPlainObject(current.fitPreferences) ? current.fitPreferences : {};
    Object.keys(prefs).forEach((category) => {
      if (typeof prefs[category] === 'string') shaped.fitPreferences[category] = prefs[category];
    });

    /* version 2's answers about a top: as stored, where they were */
    shaped.anchor = shapeAnchor(null, current.anchor);
    shaped.fitGoal = typeof current.fitGoal === 'string' ? current.fitGoal : null;
    shaped.troubleZones = Array.isArray(current.troubleZones)
      ? current.troubleZones.filter((zone) => typeof zone === 'string')
      : null;

    /* version 3's answers, type by type, in GARMENTS order */
    const garments = isPlainObject(current.garments) ? current.garments : {};
    GARMENTS.forEach((garment) => {
      const raw = garments[garment.id];
      if (!isPlainObject(raw)) return;
      const entry = {
        anchor: shapeAnchor(garment, raw.anchor),
        fitGoal: typeof raw.fitGoal === 'string' ? raw.fitGoal : null,
        troubleZones: Array.isArray(raw.troubleZones) ? raw.troubleZones.filter((zone) => typeof zone === 'string') : null
      };
      if (garment.named) entry.name = typeof raw.name === 'string' ? raw.name : null;
      entry.line = typeof raw.line === 'string' ? raw.line : null;
      if (garment.favorite) entry.favorite = typeof raw.favorite === 'string' ? raw.favorite : null;
      else if (garment.measured && typeof raw.favorite === 'string') entry.favorite = raw.favorite;
      if (!garmentIsEmpty(entry)) shaped.garments[garment.id] = entry;
    });

    if (typeof current.createdAt === 'string') shaped.createdAt = current.createdAt;
    if (typeof current.updatedAt === 'string') shaped.updatedAt = current.updatedAt;
    return shaped;
  }

  /* Whether version 2's answers about a top are there at all. */
  const hasLegacyGuide = (profile) => Boolean(profile)
    && Boolean(profile.anchor || profile.fitGoal || Array.isArray(profile.troubleZones));

  /* Whether anything has been said at all. */
  function isEmpty(profile) {
    if (!profile) return true;
    const m = profile.measurements || {};
    return MEASUREMENT_KEYS.every((key) => m[key] === null || m[key] === undefined)
      && !(profile.brandSizes || []).length
      && !Object.keys(profile.fitPreferences || {}).length
      && !hasLegacyGuide(profile)
      && !Object.keys(profile.garments || {}).length;
  }

  /* ---------- saying the answers in words ----------
     For every page that shows them. Never a size suggestion: only what
     the shopper said. */

  /* Version 2's answers about a top, in the words it asked them in. */
  function describeGuide(profile) {
    const p = profile || {};
    const a = p.anchor;
    const goal = LEGACY_GUIDE.fitGoals[p.fitGoal];
    const zones = Array.isArray(p.troubleZones)
      ? p.troubleZones.map((id) => (LEGACY_GUIDE.troubleZones.find((z) => z.id === id) || {}).label).filter(Boolean)
      : null;
    return {
      anchor: a && (a.brand || a.size) ? `${a.brand || 'Brand not said'} · ${a.size || 'size not sure'}` : 'Not answered',
      fitGoal: goal || 'Not answered',
      troubleZones: zones === null ? 'Not answered' : (zones.length ? zones.join('; ') : 'None of these')
    };
  }

  /* One type's size, as somebody would say it: "M", "32 × 32",
     "waist 32", "size not sure". */
  function describeSize(anchor) {
    if (anchor.size && anchor.length) return `${anchor.size} × ${anchor.length}`;
    if (anchor.size) return isWaistSize(anchor.size) ? `waist ${anchor.size}` : anchor.size;
    if (anchor.length) return `length ${anchor.length}, waist not sure`;
    return 'size not sure';
  }

  /* One type's answers, in the words its own questions use. */
  function describeGarment(id, entry) {
    const garment = garmentOf(id);
    const e = entry || {};
    const a = e.anchor;
    const goal = FIT_GOALS.find((g) => g.id === e.fitGoal);
    const zones = Array.isArray(e.troubleZones)
      ? e.troubleZones.map((zone) => (zonesFor(id).find((z) => z.id === zone) || {}).label).filter(Boolean)
      : null;
    const said = {
      garment: garment ? (garment.named && e.name ? `${garment.label}: ${e.name}` : garment.label) : id,
      anchor: a && (a.brand || a.size || a.length) ? `${a.brand || 'Brand not said'} · ${describeSize(a)}` : 'Not answered',
      fitGoal: goal ? goal.label : 'Not answered',
      troubleZones: zones === null ? 'Not answered' : (zones.length ? zones.join('; ') : 'None of these'),
      line: (SIZING_LINES.find((l) => l.id === e.line) || {}).label || null
    };
    if (garment && garment.favorite) said.favorite = describeFavorite(e);
    return said;
  }

  /* The favourite piece, in words: the answer, then each detail said,
     null when nothing was. Never a measurement the shopper did not give. */
  function describeFavorite(entry) {
    const e = entry || {};
    const a = e.anchor || {};
    const answer = (FAVORITE_ANSWERS.find((f) => f.id === e.favorite) || {}).label || null;
    const product = a.product ? (a.product.name || a.product.url) : null;
    const likes = Array.isArray(a.likes) ? a.likes.map((id) => (FAVORITE_LIKES.find((l) => l.id === id) || {}).label).filter(Boolean) : [];
    const m = a.measurements;
    const measured = m ? GARMENT_MEASURE_KEYS.filter((key) => m[key] !== null && m[key] !== undefined)
      .map((key) => `${GARMENT_MEASURES[key].label} ${formatNumber(m[key])} ${m.unit}`) : [];
    /* and any taken another way, said by how they were taken */
    if (m && Array.isArray(a.alternates)) a.alternates.forEach((x) => { const spec = ALTERNATE_MEASURES[x.dimension]; if (spec && typeof x.value === 'number') measured.push(`${spec.label} ${formatNumber(x.value)} ${m.unit}`); });
    if (!answer && !product && !likes.length && !measured.length) return null;
    return {
      answer,
      product,
      likes: likes.length ? likes.join(', ') : null,
      measurements: measured.length ? measured.join(' · ') : null,
      notes: a.notes || null
    };
  }

  /* The types the size engine can size so far (api/_sizing/engine.js's
     CATEGORY_PARAMS; scripts/test-sizing.js holds the two together). */
  const SIZED_TYPES = ['tshirts', 'hoodies', 'sweatshirts'];
  /* The types a reference garment may be saved as and compared by (the size engine's garment-to-garment comparison):
     the three tops above, every other top (polos, shirts, sweaters, cardigans, outerwear), and the lower body's own. The guide's readiness still speaks only of SIZED_TYPES: no
     lower-body product has a checked record yet, and a lower-body comparison ranks no size (no tolerance is set) */
  const REFERENCE_TYPES = SIZED_TYPES.concat(['polos', 'shirts', 'knitwear', 'cardigans', 'outerwear'], LOWER_TYPES);

  /* What one type's saved answers can support, said without promising
     more than the data holds:

       empty     nothing saved for the type
       saved     answers kept, but Fynd cannot size this type yet
       partial   answers that can help, and what would help more
       compare   a reference garment with enough of its own measurements
                 (chest and two more), or its product: sizes can be set
                 beside it — where a product's measurements are checked

     `improve` lists, in the shopper's words, what would make it more
     useful. Never "complete": answering every question is not accuracy. */
  function readiness(profile, id) {
    const g = garmentOf(id);
    if (!g) return null;
    const entry = profile && profile.garments ? profile.garments[id] : null;
    const sized = SIZED_TYPES.includes(id);
    const noun = g.id === 'other' ? 'it' : g.many;
    if (garmentIsEmpty(entry)) {
      return { level: 'empty', sized, improve: [], label: 'Nothing saved yet' };
    }
    const a = entry.anchor || null;
    const improve = [];
    if (!sized) {
      if (!a) improve.push(`Add a ${g.id === 'other' ? 'piece' : g.one} that fits you, with its brand and size.`);
      if (!entry.fitGoal) improve.push(`Say how you like ${noun} to fit.`);
      return {
        level: 'saved', sized, improve,
        label: `Kept for when you shop. Fynd can’t compare ${g.id === 'other' ? 'these' : g.many} sizes yet — it has no checked measurements for them.`
      };
    }
    const m = a && entry.favorite !== 'none' ? a.measurements : null;
    const measured = m ? GARMENT_MEASURE_KEYS.filter((key) => typeof m[key] === 'number') : [];
    const comparable = Boolean(a && entry.favorite !== 'none' && (a.product || (measured.includes('chestWidth') && measured.length >= 3)));
    if (!comparable) {
      if (entry.favorite === 'none' || !a) improve.push(`Add a ${g.one} you own that fits well, as your reference.`);
      else if (!measured.length) improve.push(`Measure your reference ${g.one} laid flat, so other ${g.many} can be compared with it.`);
      else improve.push(`Add the rest of your reference’s measurements — the chest and at least two more.`);
    }
    if (a && a.size && !entry.line) improve.push('Say whether that size is men’s, women’s or unisex.');
    if (!entry.fitGoal) improve.push(`Say how you like ${g.many} to fit.`);
    return comparable
      ? { level: 'compare', sized, improve, label: `Ready to compare sizes with your reference, wherever Fynd has a product’s checked measurements.` }
      : { level: 'partial', sized, improve, label: 'Used when you shop. A reference garment with its measurements would let Fynd compare sizes.' };
  }

  /* ---------- checking the guide's answers ---------- */

  const isUnknown = (text) => UNKNOWN_SIZE.has(text.toLowerCase());

  function readBrand(raw, field, fail) {
    if (blank(raw)) return { ok: true, brand: null };
    const text = typeof raw === 'string' ? cleanText(raw) : '';
    if (!text || !brandKey(text)) { fail(field, 'Use letters or numbers for the brand name.'); return { ok: false }; }
    if (text.length > LIMITS.brandLength) { fail(field, `Brand names can be up to ${LIMITS.brandLength} characters.`); return { ok: false }; }
    return { ok: true, brand: ANCHOR_BRANDS.find((b) => brandKey(b) === brandKey(text)) || text };
  }

  function sizeMessage(garment) {
    const letters = `a size from ${LETTER_SIZES[0]} to ${LETTER_SIZES[LETTER_SIZES.length - 1]}`;
    if (garment.sizes === 'waist') return `Choose a waist size for ${garment.many}, like 32, or Not sure.`;
    if (garment.sizes === 'waist-or-letter') return `Choose a waist size, like 32, or ${letters}, or Not sure.`;
    return `Choose ${letters}, or Not sure.`;
  }

  /* One type's anchor: brand, a size from that type's own sizes, and a
     length only where the type has lengths and the size is a waist. */
  function readGarmentAnchor(garment, raw, at, fail) {
    if (raw === null) return { ok: true, anchor: null };
    if (!isPlainObject(raw)) { fail(at, 'Send the piece that fits as a brand and a size.'); return { ok: false }; }
    let ok = true;

    const brand = readBrand(raw.brand, `${at}.brand`, fail);
    if (!brand.ok) ok = false;

    const sizes = sizesFor(garment.id);
    let size = null;
    if (!blank(raw.size)) {
      const text = typeof raw.size === 'string' || typeof raw.size === 'number' ? cleanText(raw.size) : '';
      if (text && isUnknown(text)) size = null;
      else if (sizes.letter && COMMON_SIZES.includes(text.toUpperCase())) size = text.toUpperCase();
      else if (sizes.waist && inRange(text, WAIST_RANGE)) size = text;
      else { fail(`${at}.size`, sizeMessage(garment)); ok = false; }
    }

    let length = null;
    if (!blank(raw.length)) {
      const text = typeof raw.length === 'string' || typeof raw.length === 'number' ? cleanText(raw.length) : '';
      if (!sizes.lengths) { fail(`${at}.length`, `${garment.label} are not sized by length.`); ok = false; }
      else if (text && isUnknown(text)) length = null;
      else if (!inRange(text, LENGTH_RANGE)) { fail(`${at}.length`, `Choose a length from ${LENGTHS[0]} to ${LENGTHS[LENGTHS.length - 1]}, or Not sure.`); ok = false; }
      else if (size !== null && !isWaistSize(size)) { fail(`${at}.length`, 'A length goes with a waist size, like 32 × 32.'); ok = false; }
      else length = text;
    }

    let details = null;
    if (garment.favorite || garment.measured) {
      details = readDetails(raw, at, fail, garment);
      if (!details) ok = false;
    } else if (['product', 'likes', 'measurements', 'notes'].some((k) => raw[k] !== undefined && raw[k] !== null)) {
      fail(at, `Only ${GARMENTS.filter((g) => g.favorite || g.measured).map((g) => g.many).join(', ')} keep a product, what fits well, or measurements.`);
      ok = false;
    }

    if (!ok) return { ok: false };
    if (!brand.brand && !size && !length && !hasDetails(details)) return { ok: true, anchor: null };
    if (garment.lengths) return { ok: true, anchor: Object.assign({ brand: brand.brand, size, length }, garment.measured ? onlySaid(details) : {}) };
    return { ok: true, anchor: Object.assign({ brand: brand.brand, size }, onlySaid(details)) };
  }

  /* A link as kept: http(s) only, its address without query or
     fragment (where trackers and session ids live). Never fetched. */
  function readProductUrl(raw) {
    let u;
    try { u = new URL(raw); } catch (err) { return null; }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    if (u.username || u.password || !u.hostname.includes('.')) return null;
    return `${u.protocol}//${u.host.toLowerCase()}${u.pathname}`;
  }

  /* The favourite piece's details: { product, likes, measurements },
     each null when not said, or null with the failures reported. */
  function readDetails(raw, at, fail, garment) {
    let ok = true;
    let product = null;
    if (!blank(raw.product)) {
      const p = raw.product;
      if (!isPlainObject(p)) { fail(`${at}.product`, 'Send the product as a name, a link, or both.'); ok = false; } else {
        let name = null;
        let url = null;
        if (!blank(p.name)) {
          const text = typeof p.name === 'string' ? cleanText(p.name) : '';
          if (!text || !brandKey(text)) { fail(`${at}.product.name`, 'Write the product name in letters or numbers.'); ok = false; } else if (text.length > PRODUCT_LIMITS.name) { fail(`${at}.product.name`, `Keep the product name to ${PRODUCT_LIMITS.name} characters.`); ok = false; } else name = text;
        }
        if (!blank(p.url)) {
          const text = typeof p.url === 'string' ? p.url.trim() : '';
          const kept = text.length <= 2000 ? readProductUrl(text) : null;
          if (!kept) { fail(`${at}.product.url`, 'Paste the product’s web address, starting with https://, or leave it blank.'); ok = false; } else if (kept.length > PRODUCT_LIMITS.url) { fail(`${at}.product.url`, 'That link is too long to keep. Leave it blank, or give the product name instead.'); ok = false; } else url = kept;
        }
        if (name || url) product = { name, url };
      }
    }

    let likes = null;
    if (!blank(raw.likes)) {
      if (!Array.isArray(raw.likes) || raw.likes.some((id) => !FAVORITE_LIKE_IDS.includes(id))) {
        fail(`${at}.likes`, `Choose from: ${FAVORITE_LIKES.map((l) => l.label).join(', ')}.`);
        ok = false;
      } else if (raw.likes.length) likes = FAVORITE_LIKE_IDS.filter((id) => raw.likes.includes(id));
    }

    let measurements = null;
    if (!blank(raw.measurements)) {
      const m = raw.measurements;
      if (!isPlainObject(m)) { fail(`${at}.measurements`, 'Send the measurements as an object.'); ok = false; } else {
        const said = {};
        let any = false;
        const form = measuresFor(garment.id);
        /* a measurement this type doesn't take (a chest on jeans, a waist on a hoodie): said, never kept */
        Object.keys(m).filter((key) => key !== 'unit' && ALL_MEASURES[key] && !form[key] && !blank(m[key])).forEach((key) => {
          fail(`${at}.measurements.${key}`, `${garment.label} don’t take a ${ALL_MEASURES[key].label.toLowerCase().replace(/, flat$/, '')} measurement.`);
          ok = false;
        });
        Object.keys(form).forEach((key) => {
          const read = readNumber(m[key]);
          if (read.blank) { said[key] = null; return; }
          if (!read.ok) { fail(`${at}.measurements.${key}`, `Enter the ${form[key].label.toLowerCase()} as a number, like 21 or 21.5.`); ok = false; return; }
          said[key] = round1(read.value);
          any = true;
        });
        const unit = blank(m.unit) ? null : String(m.unit).trim().toLowerCase();
        if (any && !UNITS.includes(unit)) {
          fail(`${at}.measurements.unit`, 'Choose inches or centimetres, so the measurements mean what you meant.');
          ok = false;
        } else if (any && ok) {
          Object.keys(form).forEach((key) => {
            if (said[key] === null) return;
            const [min, max] = measureRange(garment.id, key, unit);
            if (said[key] < min || said[key] > max) {
              let message = `${form[key].label} should be between ${min} and ${max} ${unit} for ${garment.measured ? garment.many : `a ${garment.one}`}.`;
              if (key === 'chestWidth' && said[key] > max) message += ' Measure it laid flat, armpit to armpit — about half the way around.';
              fail(`${at}.measurements.${key}`, message);
              ok = false;
            }
          });
          if (ok) measurements = Object.assign({ unit }, said);
        }
      }
    }
    let notes = null;
    if (!blank(raw.notes)) {
      const text = typeof raw.notes === 'string' ? cleanText(raw.notes) : '';
      if (!text) { fail(`${at}.notes`, 'Write your notes in words, or leave them blank.'); ok = false; } else if (text.length > PRODUCT_LIMITS.notes) { fail(`${at}.notes`, `Keep your notes to ${PRODUCT_LIMITS.notes} characters.`); ok = false; } else notes = text;
    }
    const alternates = blank(raw.alternates) ? null : readAlternates(raw.alternates, measurements, at, (field, message) => { fail(field, message); ok = false; }, garment);
    let construction = null;
    if (!blank(raw.construction)) {
      if (!SLEEVE_CONSTRUCTIONS.includes(raw.construction)) { fail(`${at}.construction`, 'Choose how the sleeves are attached — set-in, raglan or dropped — or leave it as “Don’t know”.'); ok = false; } else construction = raw.construction;
    }
    /* how each was taken: the form's own method for it, under the current
       registry version — never what a client says it measured */
    return ok ? { product, likes, measurements, methods: measurements ? methodsFor(measurements, garment.id) : null, alternates, notes, construction } : null;
  }

  /* Alternate measurements, as sent: [{ dimension, value }], each one of
     ALTERNATE_MEASURES, in the garment's measurements' unit, within the
     range of the method it names — the method is the dimension's one
     alternate, never what a client says (a method sent must be that one).
     One per dimension; none without the garment's own measurements. */
  function readAlternates(raw, measurements, at, fail, garment) {
    if (!Array.isArray(raw)) { fail(`${at}.alternates`, 'Send alternate measurements as a list.'); return null; }
    if (!raw.length) return null;
    if (!measurements) { fail(`${at}.alternates`, 'Add the garment’s own measurements, laid flat, before any taken another way.'); return null; }
    if (raw.length > MAX_ALTERNATES) { fail(`${at}.alternates`, `At most ${MAX_ALTERNATES} alternate measurements.`); return null; }
    const out = [];
    const seen = new Set();
    raw.forEach((a, i) => {
      const where = `${at}.alternates.${i}`;
      const spec = isPlainObject(a) ? ALTERNATE_MEASURES[a.dimension] : null;
      if (!spec) { fail(where, `Choose one of: ${ALTERNATE_KEYS.map((k) => ALTERNATE_MEASURES[k].label.toLowerCase()).join(', ')}.`); return; }
      if (!blank(a.method) && a.method !== spec.method) { fail(`${where}.method`, `${spec.label} is measured one way only.`); return; }
      if (seen.has(a.dimension)) { fail(where, `${spec.label} is given twice.`); return; }
      seen.add(a.dimension);
      const read = readNumber(a.value);
      if (read.blank || !read.ok) { fail(`${where}.value`, `Enter the ${spec.label.toLowerCase()} as a number, like 31 or 31.5.`); return; }
      const value = round1(read.value);
      const [min, max] = methodRange(garment.id, a.dimension, spec.method, measurements.unit);
      if (value < min || value > max) { fail(`${where}.value`, `${spec.label} should be between ${min} and ${max} ${measurements.unit} for a ${garment.one}.`); return; }
      out.push({ dimension: a.dimension, method: spec.method, value });
    });
    return out.length ? out : null;
  }

  /* One type's answers: only the fields that were sent, so a skipped
     step stays out and keeps its saved value. Null clears the whole
     type. Undefined when anything in it was wrong. */
  function readGarment(garment, raw, report) {
    const at = `garments.${garment.id}`;
    if (raw === null) return null;
    let failed = false;
    const fail = (field, message) => { failed = true; report(field, message); };
    if (!isPlainObject(raw)) { fail(at, `Send the answers for ${garment.many} as an object.`); return undefined; }
    const out = {};

    if (raw.anchor !== undefined) {
      const read = readGarmentAnchor(garment, raw.anchor, `${at}.anchor`, fail);
      if (read.ok) out.anchor = read.anchor;
    }

    if (raw.fitGoal !== undefined) {
      if (blank(raw.fitGoal)) out.fitGoal = null;
      else if (FIT_GOAL_IDS.includes(raw.fitGoal)) out.fitGoal = raw.fitGoal;
      else fail(`${at}.fitGoal`, `Choose how you like ${garment.many} to fit: ${FIT_GOALS.map((g) => g.label).join(', ')}.`);
    }

    if (raw.troubleZones !== undefined) {
      const list = zonesFor(garment.id).map((z) => z.id);
      const zones = raw.troubleZones;
      if (zones === null) out.troubleZones = null;
      else if (!Array.isArray(zones)) fail(`${at}.troubleZones`, 'Send the trouble spots as a list.');
      else if (zones.some((zone) => !list.includes(zone))) {
        fail(`${at}.troubleZones`, `Choose from the trouble spots listed for ${garment.id === 'other' ? 'this clothing' : garment.many}, or None of these.`);
      } else out.troubleZones = list.filter((id) => zones.includes(id));
    }

    if (raw.line !== undefined) {
      if (blank(raw.line)) out.line = null;
      else if (SIZING_LINE_IDS.includes(raw.line)) out.line = raw.line;
      else fail(`${at}.line`, 'Choose Men’s, Women’s, Unisex or Not sure.');
    }

    if (raw.favorite !== undefined) {
      if (!garment.favorite && !garment.measured) fail(`${at}.favorite`, `Only ${GARMENTS.filter((g) => g.favorite || g.measured).map((g) => g.many).join(', ')} ask about a favourite that fits.`);
      else if (blank(raw.favorite)) out.favorite = null;
      else if (FAVORITE_IDS.includes(raw.favorite)) {
        out.favorite = raw.favorite;
        /* "Not really" has no piece to describe: whatever was said
           about one goes */
        if (raw.favorite === 'none') out.anchor = null;
      } else fail(`${at}.favorite`, 'Choose Yes, Close, or Not really.');
    }

    if (raw.name !== undefined) {
      if (!garment.named) fail(`${at}.name`, `Only Something else takes a name; ${garment.many} are named already.`);
      else if (blank(raw.name)) out.name = null;
      else {
        const text = typeof raw.name === 'string' ? cleanText(raw.name) : '';
        if (!text || !brandKey(text)) fail(`${at}.name`, 'Say what it is in letters or numbers, like shorts.');
        else if (text.length > LIMITS.garmentNameLength) fail(`${at}.name`, `Keep it to ${LIMITS.garmentNameLength} characters, like shorts.`);
        else out.name = text;
      }
    }

    return failed ? undefined : out;
  }

  /* ---------- the guide's answers ----------
     Takes any of:

       garments                     { <type>: { anchor, fitGoal, troubleZones } }
       anchor, fitGoal, troubleZones   version 2's answers about a top

     and returns { answers, errors }, with only what was sent in
     `answers` — per type, only the fields sent. A field sent as null
     clears the answer; a field not sent is not in `answers` at all,
     which is how a skipped step leaves a saved answer alone. Errors are
     named like the rest: "garments.jeans.anchor.size", "fitGoal". */
  function normaliseGuide(input) {
    const errors = [];
    const answers = {};
    const fail = (field, message) => errors.push({ field, message });
    const source = isPlainObject(input) ? input : {};

    /* ---- version 3: per type of clothing ---- */
    if (source.garments !== undefined) {
      const raw = source.garments;
      if (raw === null) {
        answers.garments = null;
      } else if (!isPlainObject(raw)) {
        fail('garments', 'Send the answers for each type of clothing as an object.');
      } else {
        const out = {};
        let unknown = false;
        Object.keys(raw).forEach((id) => {
          const garment = garmentOf(id);
          if (!garment) { unknown = true; return; }
          const entry = readGarment(garment, raw[id], fail);
          if (entry !== undefined) out[id] = entry;
        });
        if (unknown) fail('garments', `Choose a type of clothing: ${GARMENTS.map((g) => g.label).join(', ')}.`);
        answers.garments = out;
      }
    }

    /* ---- version 2: about a top, from a page loaded before version 3 ---- */
    if (source.anchor !== undefined) {
      const raw = source.anchor;
      if (raw === null) {
        answers.anchor = null;
      } else if (!isPlainObject(raw)) {
        fail('anchor', 'Send the top that fits as a brand and a size.');
      } else {
        const before = errors.length;
        const brand = readBrand(raw.brand, 'anchor.brand', fail);
        let size = null;
        if (!blank(raw.size)) {
          const text = typeof raw.size === 'string' ? cleanText(raw.size) : '';
          if (text && isUnknown(text)) size = null;
          else if (COMMON_SIZES.includes(text.toUpperCase())) size = text.toUpperCase();
          else fail('anchor.size', `Choose a size from ${ANCHOR_SIZES[0]} to ${ANCHOR_SIZES[ANCHOR_SIZES.length - 1]}, or Not sure.`);
        }
        if (errors.length === before) answers.anchor = brand.brand || size ? { brand: brand.brand, size } : null;
      }
    }

    if (source.fitGoal !== undefined) {
      if (blank(source.fitGoal)) answers.fitGoal = null;
      else if (FIT_GOAL_IDS.includes(source.fitGoal)) answers.fitGoal = source.fitGoal;
      else fail('fitGoal', `Choose how you like clothes to sit: ${FIT_GOAL_IDS.map((id) => LEGACY_GUIDE.fitGoals[id]).join(', ')}.`);
    }

    if (source.troubleZones !== undefined) {
      const raw = source.troubleZones;
      if (raw === null) {
        answers.troubleZones = null;
      } else if (!Array.isArray(raw)) {
        fail('troubleZones', 'Send the trouble spots as a list.');
      } else if (raw.some((zone) => !LEGACY_ZONE_IDS.includes(zone))) {
        fail('troubleZones', 'Choose from the trouble spots listed, or None of these.');
      } else {
        /* the listed order, each once */
        answers.troubleZones = LEGACY_ZONE_IDS.filter((id) => raw.includes(id));
      }
    }

    return { answers: errors.length ? {} : answers, errors };
  }

  /* A whole map of types, as a save sends it: what is not said in an
     entry is null, and a type with nothing said is left out. */
  function fullGarments(partial) {
    const out = {};
    if (!partial) return out;
    GARMENT_IDS.forEach((id) => {
      if (!partial[id]) return;
      const entry = Object.assign(emptyGarment(id), partial[id]);
      if (!garmentIsEmpty(entry)) out[id] = entry;
    });
    return out;
  }

  /* What the guide sent, merged into what was stored: per type, a field
     sent replaces the stored one, a field not sent keeps it, and a type
     sent as null is removed. Types not sent are not touched. */
  function mergeGarments(stored, partial) {
    if (partial === null) return {};
    const out = {};
    GARMENT_IDS.forEach((id) => {
      let entry = stored && stored[id] ? Object.assign(emptyGarment(id), stored[id]) : null;
      if (partial && has(partial, id)) {
        entry = partial[id] === null ? null : Object.assign(entry || emptyGarment(id), partial[id]);
      }
      if (entry && !garmentIsEmpty(entry)) out[id] = entry;
    });
    return out;
  }

  /* ---------- the one validator ----------
     Takes what a page sent and returns { profile, errors }. Every error
     names its field the way the page names its inputs —
     "measurements.chest", "brandSizes.2.brand", "fitPreferences.hoodies",
     "garments.jeans.anchor.size" — and says what to do about it. With
     any error, profile is null and nothing should be saved. */

  function normalise(input) {
    const errors = [];
    const fail = (field, message) => errors.push({ field, message });

    if (!isPlainObject(input)) {
      fail('profile', 'Send the fit profile as an object.');
      return { profile: null, errors };
    }

    let source = input;
    if (input.schemaVersion !== undefined) {
      const version = input.schemaVersion;
      if (!Number.isInteger(version) || version < 1 || version > SCHEMA_VERSION) {
        fail('schemaVersion', 'This page is out of date. Reload it and try again.');
        return { profile: null, errors };
      }
      for (let v = version; v < SCHEMA_VERSION; v += 1) source = UPGRADES[v](source);
    }

    const profile = empty();

    /* ---- measurements ---- */
    const m = source.measurements === undefined || source.measurements === null ? {} : source.measurements;
    if (!isPlainObject(m)) {
      fail('measurements', 'Send measurements as an object.');
    } else {
      let unit = null;
      if (!blank(m.unit)) {
        const said = String(m.unit).trim().toLowerCase();
        if (UNITS.includes(said)) unit = said;
        else fail('measurements.unit', 'Measurements are in inches (in) or centimetres (cm).');
      }
      profile.measurements.unit = unit;

      let askedForUnit = errors.some((e) => e.field === 'measurements.unit');
      MEASUREMENT_KEYS.forEach((key) => {
        const read = readNumber(m[key]);
        if (read.blank) return;
        const { label } = MEASUREMENTS[key];
        if (!read.ok) {
          fail(`measurements.${key}`, `Enter your ${label.toLowerCase()} as a number, like ${key === 'height' ? '70' : '40'} or ${key === 'height' ? '70.5' : '40.5'}.`);
          return;
        }
        if (!unit) {
          if (!askedForUnit) fail('measurements.unit', 'Choose inches or centimetres, so your measurements mean what you meant.');
          askedForUnit = true;
          return;
        }
        const value = round1(read.value);
        const [min, max] = rangeOf(key, unit);
        if (value < min || value > max) {
          fail(`measurements.${key}`, rangeMessage(key, value, unit));
          return;
        }
        profile.measurements[key] = value;
      });
    }

    /* ---- usual sizes by brand ---- */
    const list = source.brandSizes === undefined || source.brandSizes === null ? [] : source.brandSizes;
    if (!Array.isArray(list)) {
      fail('brandSizes', 'Send usual sizes as a list.');
    } else if (list.length > LIMITS.brands) {
      fail('brandSizes', `You can list up to ${LIMITS.brands} brands.`);
    } else {
      const seen = new Map();
      list.forEach((entry, i) => {
        const at = `brandSizes.${i}`;
        if (!isPlainObject(entry)) {
          fail(at, 'Each usual size needs a brand and a category.');
          return;
        }
        let ok = true;

        const brand = typeof entry.brand === 'string' ? cleanText(entry.brand) : '';
        if (!brand) {
          fail(`${at}.brand`, 'Name the brand, or remove this row.');
          ok = false;
        } else if (brand.length > LIMITS.brandLength) {
          fail(`${at}.brand`, `Brand names can be up to ${LIMITS.brandLength} characters.`);
          ok = false;
        } else if (!brandKey(brand)) {
          fail(`${at}.brand`, 'Use letters or numbers for the brand name.');
          ok = false;
        }

        const category = typeof entry.category === 'string' ? entry.category.trim().toLowerCase() : '';
        if (!CATEGORY_IDS.includes(category)) {
          fail(`${at}.category`, `Choose a category: ${CATEGORIES.map((c) => c.label.toLowerCase()).join(' or ')}.`);
          ok = false;
        }

        /* Unknown stays unknown: blank, or any of the ways of saying "not
           sure", is stored as null and never as a guess. */
        let size = null;
        if (!blank(entry.size) && (typeof entry.size === 'string' || typeof entry.size === 'number')) {
          const text = cleanText(entry.size);
          if (UNKNOWN_SIZE.has(text.toLowerCase())) {
            size = null;
          } else if (text.length > LIMITS.sizeLength) {
            fail(`${at}.size`, `Sizes can be up to ${LIMITS.sizeLength} characters.`);
            ok = false;
          } else if (!SIZE_CHARACTERS.test(text)) {
            fail(`${at}.size`, 'Write the size the way the brand labels it, like M or 38.');
            ok = false;
          } else {
            size = LETTER_SIZE.test(text) ? text.toUpperCase() : text;
          }
        } else if (!blank(entry.size)) {
          fail(`${at}.size`, 'Write the size the way the brand labels it, like M or 38.');
          ok = false;
        }

        let fit = null;
        if (!blank(entry.fit)) {
          if (FIT_FEEDBACK_IDS.includes(entry.fit)) fit = entry.fit;
          else {
            fail(`${at}.fit`, 'Fit is too small, about right or too large.');
            ok = false;
          }
        }

        if (!ok) return;

        /* the same brand and category twice is a mistake, not two facts */
        const key = `${brandKey(brand)}|${category}`;
        if (seen.has(key)) {
          const label = CATEGORIES.find((c) => c.id === category).label.toLowerCase();
          fail(`${at}.brand`, `${seen.get(key)} ${label} are already listed above. Change that row instead.`);
          return;
        }
        seen.set(key, brand);
        profile.brandSizes.push({ brand, category, size, fit });
      });
    }

    /* ---- preferred fit, per category ---- */
    const prefs = source.fitPreferences === undefined || source.fitPreferences === null ? {} : source.fitPreferences;
    if (!isPlainObject(prefs)) {
      fail('fitPreferences', 'Send fit preferences as an object.');
    } else {
      Object.keys(prefs).forEach((category) => {
        if (!CATEGORY_IDS.includes(category)) {
          fail('fitPreferences', `Fit preferences are for ${CATEGORIES.map((c) => c.label.toLowerCase()).join(' and ')}.`);
          return;
        }
        const value = prefs[category];
        if (blank(value)) return;
        if (!FIT_PREFERENCE_IDS.includes(value)) {
          fail(`fitPreferences.${category}`, 'Preferred fit is fitted, regular, relaxed or oversized.');
          return;
        }
        profile.fitPreferences[category] = value;
      });
    }

    /* ---- the guide's answers ----
       Validated by the same rules the guide's own save uses. A field not
       sent stays empty here; api/_fit-profile.js keeps the stored value
       for it, so leaving it out never erases it. Sent, `garments` is the
       whole map: a type left out of it is removed. */
    const guide = normaliseGuide(source);
    guide.errors.forEach((e) => errors.push(e));
    LEGACY_FIELDS.forEach((field) => {
      if (has(guide.answers, field)) profile[field] = guide.answers[field];
    });
    if (has(guide.answers, 'garments')) profile.garments = fullGarments(guide.answers.garments);

    return errors.length ? { profile: null, errors } : { profile, errors };
  }

  const FitProfileSchema = {
    SCHEMA_VERSION,
    METHODS_REGISTRY_VERSION,
    UNITS,
    UNIT_NAME,
    MEASUREMENTS,
    MEASUREMENT_KEYS,
    CATEGORIES,
    FIT_FEEDBACK,
    FIT_PREFERENCES,
    COMMON_SIZES,
    LIMITS,
    GARMENTS,
    SIZING_LINES,
    FAVORITE_ANSWERS,
    FAVORITE_LIKES,
    GARMENT_MEASURES,
    GARMENT_MEASURE_KEYS,
    LOWER_MEASURES,
    LOWER_MEASURE_KEYS,
    LOWER_TYPES,
    ALL_MEASURES,
    ALL_MEASURE_KEYS,
    measuresFor,
    measureKeysFor,
    SLEEVE_CONSTRUCTIONS,
    measureRange,
    ALTERNATE_MEASURES,
    ALTERNATE_KEYS,
    methodRange,
    PRODUCT_LIMITS,
    LETTER_SIZES,
    WAIST_SIZES,
    LENGTHS,
    BRANDS,
    ANCHOR_BRANDS,
    BRAND_SUGGESTIONS,
    ANCHOR_SIZES,
    FIT_GOALS,
    TROUBLE_ZONES,
    LEGACY_GUIDE,
    LEGACY_FIELDS,
    GUIDE_FIELDS,
    normalise,
    normaliseGuide,
    mergeGarments,
    describeGuide,
    describeGarment,
    describeFavorite,
    readiness,
    SIZED_TYPES,
    REFERENCE_TYPES,
    upgrade,
    empty,
    emptyGarment,
    garmentIsEmpty,
    hasLegacyGuide,
    isEmpty,
    garmentOf,
    zonesFor,
    brandsFor,
    sizesFor,
    isWaistSize,
    brandKey,
    rangeOf,
    readNumber,
    convert,
    feetAndInches
  };

  global.FitProfileSchema = FitProfileSchema;
  if (typeof module !== 'undefined' && module.exports) module.exports = FitProfileSchema;
})(typeof window !== 'undefined' ? window : globalThis);
