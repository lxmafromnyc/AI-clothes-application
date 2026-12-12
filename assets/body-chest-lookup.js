/* =========================================================
   Fynd — Body-chart chest lookup (Find Fit, body-only items)

   Informational only. A retailer that publishes a body-size chart (who
   each size is cut for) but no garment measurements can still answer one
   plain question: "which of its sizes does the chart list for a body
   chest like mine?" This module answers it from the chart's own
   published ranges, and nothing else:

     chestTables(charts)   the body tables (measures: 'body') with a known
                           unit and exactly one body-chest column — headed
                           Chest/Bust with no garment wording (width, flat,
                           half, pit to pit), its dimension (if named)
                           `chest` and its method (if stated) a body
                           circumference; never a garment's flat chest.
                           Each: { unit, title, heading, kind, rows }
                             kind 'ranges'  every filled cell a range
                                            (min < max): a lookup is
                                            possible
                                  'points'  single values (Carhartt's
                                            "40"): shown, never matched
                                  'unusable' anything else: no lookup
     lookupTable(tables)   the first 'ranges' table, or null
     match(table, chest)   { kind: 'one' | 'several' | 'none', sizes,
                           value (the chest in the table's unit), lo, hi,
                           between } — inclusive at both ends, so a value
                           on a shared boundary (Nike's L 41–44 and XL
                           44–48.5) is in both, and is said to be.
                           Never extrapolated beyond the chart.
     validChest(text, unit) the shopper's typed chest, checked against the
                           fit profile's own plausible range for that unit
                           (FitProfileSchema.rangeOf): { chest } | { error }
     savedChest(profile)   the fit profile's own body chest
                           (profile.measurements: { unit, chest }) when it
                           is valid — never a garment's measurements
                           (garments.*.anchor.measurements), never a
                           reference garment's chest width.

   Nothing here touches the comparison engine, a candidate, a source to
   compare or a recommendation: it is a reading of the chart.
   ========================================================= */

(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./chart-reading.js'), require('./fit-profile-schema.js'));
  else root.FyndBodyChest = factory(root.FyndChartReading, root.FitProfileSchema);
})(typeof self !== 'undefined' ? self : this, function (Reading, Schema) {
  'use strict';

  /* the same factor as the fit profile's (fit-profile-schema.js CM_PER_INCH);
     the shopper's chest is converted exactly for matching, rounded only for display */
  const CM_PER_INCH = 2.54;
  const EPS = 1e-9;
  const UNITS = ['in', 'cm'];
  const isUnit = (u) => UNITS.includes(u);
  const round1 = (v) => Math.round(v * 10) / 10;

  /* a garment's chest heading, never a body chest: flat, half, pit to pit, width */
  const GARMENT_WORDS = /\b(flat|half|width|across|pit|armpit|laid|garment)\b|½|1\/2/i;
  /* A body-chest column needs all the evidence it has to agree: its own
     heading says Chest or Bust and nothing garment-like (a record's
     `dim: 'chest'` alone never qualifies a "Chest width" or "Pit to pit"
     column), any dimension it names is `chest`, and any method it states is
     a body circumference. Two columns that both qualify are ambiguous, so
     neither is read: fail closed. */
  function chestColumn(t) {
    const cols = Array.isArray(t.columns) ? t.columns : [];
    const found = [];
    for (let i = 0; i < cols.length; i += 1) {
      const dim = Array.isArray(t.dims) ? t.dims[i] : undefined;
      const method = Array.isArray(t.methodIds) ? t.methodIds[i] : undefined;
      const heading = String(cols[i] || '');
      if (!/\b(chest|bust)\b/i.test(heading) || GARMENT_WORDS.test(heading)) continue;
      if (dim != null && dim !== 'chest') continue;
      if (method != null && method !== 'body-circumference') continue;
      found.push(i);
    }
    return found.length === 1 ? found[0] : -1;
  }

  const unitWord = (u) => (/^c/i.test(u) ? 'cm' : 'in');
  /* one side of a range, by the shared cell reader (fractions like ¾ and 1/2 included) */
  function side(text) {
    const p = Reading.parseCell(text);
    return typeof p.value === 'number' && Number.isFinite(p.value) ? { value: p.value, unit: p.unit } : null;
  }
  /* "41 - 44", "30 ¾ - 33", "104–112 cm": { min, max, text } | { empty } | { point, value, text } | null */
  function readCell(raw, unit) {
    if (typeof raw !== 'string' && typeof raw !== 'number') return { empty: true };
    const text = String(raw).replace(/\s+/g, ' ').trim();
    if (!text) return { empty: true };
    const m = text.match(/^(.+?)\s*(?:[-–—~]|\bto\b)\s*(.+)$/i);
    if (m) {
      const a = side(m[1]);
      const b = side(m[2]);
      if (!a || !b) return null;
      /* a unit written in the cell must be the table's */
      if ((a.unit && a.unit !== unit) || (b.unit && b.unit !== unit)) return null;
      if (!(a.value < b.value)) return null;
      return { min: a.value, max: b.value, text: tidy(text) };
    }
    const one = side(text);
    if (!one || (one.unit && one.unit !== unit)) return null;
    return { point: true, value: one.value, text: tidy(text) };
  }
  /* as published, its dash an en dash and any written unit dropped (the unit is said once, after) */
  function tidy(text) {
    return text.replace(/\s*(?:cm|centimet(?:er|re)s?|in|inch(?:es)?|")\.?\s*$/i, '').replace(/\s*(?:[-–—~]|\bto\b)\s*/i, '–').trim();
  }

  function chestTables(charts) {
    const list = Array.isArray(charts) ? charts : [];
    const out = [];
    list.forEach((t) => {
      if (!t || t.measures !== 'body' || !isUnit(t.unit) || !Array.isArray(t.rows)) return;
      const i = chestColumn(t);
      if (i < 0) return;
      const rows = [];
      let ranges = 0;
      let points = 0;
      let bad = 0;
      t.rows.forEach((r) => {
        if (!r || r.size == null || !Array.isArray(r.values)) return;
        const cell = readCell(r.values[i], t.unit);
        if (!cell) { bad += 1; return; }
        if (cell.empty) return;
        if (cell.point) points += 1; else ranges += 1;
        rows.push(Object.assign({ size: String(r.size) }, cell));
      });
      const kind = bad || !rows.length ? 'unusable' : ranges && !points ? 'ranges' : points && !ranges ? 'points' : 'unusable';
      out.push({ unit: t.unit, title: typeof t.title === 'string' && t.title.trim() ? t.title.trim() : null, heading: String(t.columns[i]), kind, rows });
    });
    return out;
  }

  const lookupTable = (tables) => (Array.isArray(tables) ? tables.find((t) => t.kind === 'ranges') || null : null);

  /* the shopper's chest in a table's unit, exactly */
  function inUnit(chest, unit) {
    if (chest.unit === unit) return chest.value;
    return chest.unit === 'cm' ? chest.value / CM_PER_INCH : chest.value * CM_PER_INCH;
  }

  function match(table, chest) {
    if (!table || table.kind !== 'ranges' || !chest || !isUnit(chest.unit) || !Number.isFinite(chest.value)) return null;
    const value = inUnit(chest, table.unit);
    const sizes = table.rows.filter((r) => value >= r.min - EPS && value <= r.max + EPS).map((r) => r.size);
    const lo = Math.min(...table.rows.map((r) => r.min));
    const hi = Math.max(...table.rows.map((r) => r.max));
    const kind = sizes.length === 1 ? 'one' : sizes.length > 1 ? 'several' : 'none';
    return { kind, sizes, value, lo, hi, between: kind === 'none' && value > lo && value < hi };
  }

  /* typed: digits with at most one decimal mark, a unit chosen, and plausible for an adult in that unit */
  function validChest(text, unit) {
    const t = String(text == null ? '' : text).trim();
    if (!t) return { error: 'Enter your body-chest measurement.' };
    if (!isUnit(unit)) return { error: 'Choose inches or centimetres.' };
    if (!/^\d{1,3}(?:[.,]\d{1,2})?$/.test(t)) return { error: 'Enter the measurement as a number, like 40 or 101.5.' };
    const value = Number(t.replace(',', '.'));
    const range = Schema && typeof Schema.rangeOf === 'function' ? Schema.rangeOf('chest', unit) : null;
    if (!range) return { error: 'Fynd can’t check that measurement here.' };
    if (value < range[0] || value > range[1]) return { error: `That isn’t a body chest Fynd can use in ${unit === 'in' ? 'inches' : 'centimetres'} (${range[0]}–${range[1]}). Check the number and the unit.` };
    return { chest: { value, unit } };
  }

  /* the fit profile's own body chest (top-level measurements), only when valid */
  function savedChest(profile) {
    const m = profile && typeof profile === 'object' ? profile.measurements : null;
    if (!m || typeof m !== 'object' || !isUnit(m.unit) || typeof m.chest !== 'number' || !Number.isFinite(m.chest)) return null;
    const range = Schema && typeof Schema.rangeOf === 'function' ? Schema.rangeOf('chest', m.unit) : null;
    if (!range || m.chest < range[0] || m.chest > range[1]) return null;
    return { value: m.chest, unit: m.unit };
  }

  /* "42 in", or "106 cm, about 41.7 in" when the chart is in the other unit */
  function chestWords(chest, unit) {
    const own = `${round1(chest.value)} ${chest.unit}`;
    return chest.unit === unit ? own : `${own}, about ${round1(inUnit(chest, unit))} ${unit}`;
  }

  return { chestTables, lookupTable, match, validChest, savedChest, chestWords, readCell };
});
