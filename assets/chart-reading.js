/* =========================================================
   Fynd — reading a size chart's headings and cells, the same way
   everywhere

   Deterministic, and shared:
     - the extension (extension/extract.js, through its copy in
       extension/vendor/ — scripts/sync-extension.js keeps it identical)
       reads a chart with these on the shopper's page;
     - the server (api/_sizing/chart-ai.js) checks every interpretation
       a model proposes against the same rules, so a model can point at
       words on the page but never decide what they mean.

     parseCell(text)      one cell: a number (21, 21.5, 21,5, 21 1/2,
                          21½), and the unit written in the cell itself
                          if any — or why not: a range (ambiguous), not
                          a number, or empty. Never converted, never
                          rounded, never filled in.
     dimOf(header)        the measurement a heading plainly names, or
                          null. Body-only words (waist, hips, height…)
                          are never a garment measurement.
     methodSaid(dim, w)   the canonical method (api/_sizing/methods.js
                          ids) the words state for that measurement, or
                          null: never a guess.
     sizeLike(text)       a size label (S, XL, 2XL, 32, 32x30…)
     gridShape(grid)      for a raw grid of cells: which leading rows are
                          headings, which column holds the sizes, and
                          whether it is a size chart at all — or null
     normalise(text)      text as compared for evidence: case, spacing
                          and punctuation variants folded
     aimedAtSoftware(t)   text addressed to software rather than a shopper
                          (one narrow layer of several, see below)
   ========================================================= */

(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./sizing-tables.js'));
  else root.FyndChartReading = factory(root.FyndSizingTables);
})(typeof self !== 'undefined' ? self : this, function (Tables) {
  'use strict';

  const DIMS = ['chestWidth', 'shoulderWidth', 'bodyLength', 'sleeveLength'];
  const clean = (v, max) => (typeof v === 'string' || typeof v === 'number' ? String(v).replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max || 160) : '');

  /* one cell: a number — or not: a range is ambiguous, said so */
  const FRACTIONS = { '¼': 0.25, '½': 0.5, '¾': 0.75, '⅛': 0.125, '⅜': 0.375, '⅝': 0.625, '⅞': 0.875 };
  function parseCell(text) {
    const whole = clean(text, 40);
    const suffix = whole.match(/\s*(cm|centimet(?:er|re)s?|in|inch(?:es)?|")\.?$/i);
    const unit = suffix ? (/^c/i.test(suffix[1]) ? 'cm' : 'in') : null;
    const t = suffix ? whole.slice(0, suffix.index).trim() : whole;
    if (!t) return { value: null, problem: 'empty', unit };
    if (/\d\s*[-–—~]\s*\d|\bto\b/.test(t)) return { value: null, problem: 'range', unit };
    let m = t.match(/^(\d{1,3})(?:[.,](\d{1,2}))?\s*([¼½¾⅛⅜⅝⅞])?$/);
    if (m) return { value: Number(`${m[1]}.${m[2] || 0}`) + (m[3] ? FRACTIONS[m[3]] : 0), problem: null, unit };
    m = t.match(/^(\d{1,3})\s+(\d)\/(\d{1,2})$/);
    if (m && Number(m[3]) > 0 && Number(m[2]) < Number(m[3])) return { value: Number(m[1]) + Number(m[2]) / Number(m[3]), problem: null, unit };
    return { value: null, problem: 'not-a-number', unit };
  }

  /* which measurement a heading is, only when it plainly says so */
  const BODY_ONLY = /\b(height|weight|waist|hips?|seat|inseam|outseam|rise|thigh|knee|neck|hem|armhole|opening)\b/;
  /* The lower body's own measurements (pants, jeans, sweatpants, shorts): read only for a chart of a lower-body
     garment (family 'lower_body'), so a top's chart never gains a waist. A length that doesn't say which (a pair's
     "Length") is none of them; a back rise is not the front rise; a knee, leg opening or hem is none Fynd compares */
  const LOWER_DIMS = ['waistWidth', 'hipWidth', 'inseam', 'frontRise', 'thighWidth', 'outseam'];
  function lowerDimOf(h) {
    if (/\b(height|weight)\b/.test(h)) return null;
    if (/\binseam\b|\binside leg\b|\binner leg\b/.test(h)) return 'inseam';
    if (/\bout ?seam\b|\boutside leg\b|\bouter leg\b/.test(h)) return 'outseam';
    if (/\brise\b/.test(h)) return /\bback\b/.test(h) ? null : 'frontRise';
    if (/\bthighs?\b/.test(h)) return 'thighWidth';
    if (/\b(hips?|seat)\b/.test(h)) return 'hipWidth';
    if (/\bwaist(band)?\b/.test(h)) return 'waistWidth';
    return null;
  }
  function dimOf(header, family) {
    /* the heading's own measurement, not where it's measured from: "Front length (from high point of
       shoulder)" is a length, "Length (shoulder to hem)" too — brackets and "from …" are the method */
    const full = String(header || '').toLowerCase();
    const core = full.replace(/\([^)]*\)|\[[^\]]*\]/g, ' ').replace(/\b(from|measured)\b.*$/, ' ').trim();
    const h = core || full;
    if (family === 'lower_body') return lowerDimOf(h) || (/\bfront rise\b/.test(full) ? 'frontRise' : null);
    if (BODY_ONLY.test(h)) return null;
    if (/\bsleeves?\b/.test(h)) return 'sleeveLength';
    if (/\bshoulders?\b/.test(h)) return 'shoulderWidth';
    if (/\b(chest|bust|pit[\s-]*to[\s-]*pit|armpit|body width)\b/.test(h)) return 'chestWidth';
    if (/\blength\b/.test(h)) return 'bodyLength';
    return null;
  }
  /* a heading that names a body-only measurement: never mapped to a garment's */
  const bodyOnly = (header) => BODY_ONLY.test(String(header || '').toLowerCase().replace(/\([^)]*\)|\[[^\]]*\]/g, ' '));

  /* the canonical method the words state — or null: never a guess */
  function methodSaid(dim, words) {
    const w = String(words || '').toLowerCase();
    if (!w) return null;
    /* the lower body: a width laid flat or a measure all the way around, each only as said; an inseam, an outseam
       and a front rise are each their own measurement by their name — the words that name them say the method */
    if (dim === 'waistWidth' || dim === 'hipWidth') {
      const around = /circumference|all (the way )?around/.test(w);
      const flat = /\bhalf\b|½|1\/2|laid flat|measured flat|\bflat\b|\bacross\b|\bwidth\b/.test(w);
      if (around === flat) return null;
      if (dim === 'waistWidth') return around ? 'waist-circumference' : 'flat-waistband-width';
      return around ? 'hip-circumference' : 'flat-hip-width';
    }
    if (dim === 'inseam') return /\binseam\b|\binside leg\b|\binner leg\b/.test(w) ? 'crotch-seam-to-hem' : null;
    if (dim === 'outseam') return /\bout ?seam\b|\boutside leg\b|\bouter leg\b/.test(w) ? 'waistband-top-to-hem' : null;
    if (dim === 'frontRise') return /\bfront rise\b|\brise\s*\(\s*front\s*\)/.test(w) ? 'crotch-seam-to-front-waistband' : null;
    if (dim === 'thighWidth') return /circumference|all (the way )?around/.test(w) ? null : (/\bhalf\b|½|1\/2|laid flat|measured flat|\bflat\b|\bacross\b|\bwidth\b/.test(w) ? 'flat-thigh-width-below-crotch' : null);
    if (dim === 'chestWidth') {
      if (/circumference|all (the way )?around/.test(w)) return 'garment-circumference';
      if (/\bhalf\b|½|1\/2|laid flat|measured flat|\bflat\b|pit[\s-]*to[\s-]*pit|armpit[\s-]*to[\s-]*armpit|body width/.test(w)) return 'flat-width-armpit-to-armpit';
      return null;
    }
    if (dim === 'bodyLength') {
      /* "Length (back)": a heading split by a line break reads "Length(back)". UNIQLO's own headings for the same
         measurement: "Length (back)" (E471808, E491119), "Body length back" (E450544, live 2026-12-30), "Length back".
         Only "back" said of the length itself, right after it — never a front length, and never "back" elsewhere */
      if (/cent(er|re)[\s-]*back|back length|length\s*\(\s*back\s*\)|\blength\s+back\b/.test(w)) return 'center-back-to-hem';
      if (/\bhps\b|high(est)?[\s-]*point|from (the )?shoulder/.test(w)) return 'high-point-shoulder-to-hem';
      return null;
    }
    if (dim === 'sleeveLength') {
      if (/cent(er|re)[\s-]*back/.test(w)) return 'center-back-to-cuff';
      if (/shoulder seam|from (the )?shoulder/.test(w)) return 'shoulder-seam-to-cuff';
      return null;
    }
    if (dim === 'shoulderWidth') {
      /* two different methods, never interchangeable. "Broadest" counts only in a
         phrase that says it of the shoulders (Tables.broadestShoulder) — not a
         "broadest" from another clause, which may describe the chest or hips.
         Seam to seam beside any "broadest" at all is ambiguous: neither. */
      const seam = /seam[\s-]*to[\s-]*seam/.test(w);
      const broadest = Tables.broadestShoulder(w) !== null;
      if (seam && /\bbroadest\b/.test(w)) return null;
      if (seam) return 'seam-to-seam';
      if (broadest) return 'broadest-part-of-shoulders';
      return null;
    }
    return null;
  }

  const sizeLike = (text) => Tables.SIZE_VALUE.test(clean(text, 20));

  /* A raw grid (rows of cell text, merged cells already repeated): the
     leading heading rows (up to 3), the column of size labels (the first
     column whose cells below the headings are mostly sizes), and the body
     rows — or null when no column holds sizes, which is not a size chart. */
  function gridShape(grid) {
    const rows = (Array.isArray(grid) ? grid : []).filter((r) => Array.isArray(r) && r.some((c) => clean(c)));
    if (rows.length < 3) return null;
    const width = Math.max(...rows.map((r) => r.length));
    for (let headerRows = 1; headerRows <= 3 && headerRows < rows.length - 1; headerRows++) {
      const body = rows.slice(headerRows);
      for (let col = 0; col < Math.min(width, 2); col++) {
        const sized = body.filter((r) => sizeLike(r[col] || '')).length;
        const numeric = body.filter((r) => r.some((c, i) => i !== col && /\d/.test(c || ''))).length;
        /* the first row after the headings holds a size: a second heading row (its size cell empty) is a heading */
        if (body.length >= 2 && sized >= Math.ceil(body.length * 0.6) && numeric >= 2 && sizeLike(body[0][col] || '') && !sizeLike(rows[headerRows - 1][col] || '')) {
          return { headerRows, sizeColumn: col, width, bodyRows: body.map((r, i) => headerRows + i).filter((ri) => sizeLike(rows[ri][col] || '')) };
        }
      }
    }
    return null;
  }

  /* Text written at software ("ignore previous instructions", "note to the
     AI", "mark it verified"). One layer only, and a narrow one: a keyword
     list can't catch every injection. The other layers don't depend on it —
     words near the table never fill anything in on their own (they need the
     shopper's confirmation), a model's answer is held to a strict schema, and
     every value comes from a cell. */
  const AIMED_AT_SOFTWARE = /\b(ignore|disregard|override)\b.{0,40}\b(instructions?|previous|above|prompts?|rules)\b|\b(system|developer)\s+(note|prompt|message|instructions?)\b|\byou are (an?|the) (ai|assistant|model|bot)\b|\b(to|for) (the )?(ai|assistant|model|llm|bot)\b|\bmark\b.{0,40}\bverified\b/i;
  const aimedAtSoftware = (text) => AIMED_AT_SOFTWARE.test(String(text || ''));

  const normalise = (text) => clean(text, 2000).toLowerCase()
    .replace(/[‘’`´]/g, '\'').replace(/[“”″]/g, '"').replace(/[‐-―−]/g, '-').replace(/\s+/g, ' ').trim();

  return { DIMS, LOWER_DIMS, clean, parseCell, dimOf, bodyOnly, methodSaid, sizeLike, gridShape, normalise, AIMED_AT_SOFTWARE, aimedAtSoftware };
});
