/* =========================================================
   Fynd — a record's whole body-size guide, for display only

   A record's body chart (charts.body, schema.js) holds what the engine
   may read: the body chest, for the product's own sizes. A brand's
   body-size guide publishes more — waist, hip, height, Tall columns,
   equivalent sizes, centimetres — and a shopper choosing a size wants to
   see all of it. `bodyGuide` keeps that table as the brand published it,
   beside the record, for Find Fit's Size Chart table only:

     title, source, retrievedAt   the guide, on the brand's own site
     sizes                        its size columns: the product's own sizes,
                                  and "<size> Tall" only where the product
                                  is sold in Tall — never a size it isn't
                                  sold in
     rows                         [{ heading, kind, values }]: one per row
                                  the guide publishes, each value its text
                                  ('' where the guide leaves it empty)
                                    kind "measurement": a body measurement
                                      in one unit (`unit`, in or cm, said in
                                      its heading too) of one dimension (`dim`)
                                    kind "size-equivalent": another size
                                      name (a men's, women's or numeric
                                      size) — never a measurement, no unit

   Nothing here is ever compared, ranked or used to recommend: the engine
   and the schema never read it, and it adds no garment measurement. Its
   chest row, in the record's own unit, must agree cell for cell with the
   record's body chest, so the guide can't drift from what was copied.
   A guide that breaks any rule is left out and reported (records.js).
   ========================================================= */

'use strict';

const schema = require('./schema');

const KINDS = ['measurement', 'size-equivalent'];
const DIMS = ['chest', 'waist', 'hip', 'height'];
const UNITS = ['in', 'cm'];
const UNIT_IN_HEADING = /\((in|cm)\)$/;
const isDate = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));
const text = (v) => typeof v === 'string' && v.trim() !== '';

/* Every problem with a record's guide, as strings; empty when it may be shown. */
function validate(record) {
  const g = record && record.bodyGuide;
  if (g === undefined) return [];
  const errors = [];
  const fail = (m) => errors.push(m);
  if (!g || typeof g !== 'object' || Array.isArray(g)) return ['bodyGuide is an object'];
  const body = record.charts && record.charts.body;
  if (!body) fail('a body-size guide belongs to a record with a body chart');
  if (!text(g.title)) fail('title: the guide’s own name');
  if (!schema.officialUrl(record.brand, g.source)) fail('source: on the brand’s own site');
  if (!isDate(g.retrievedAt)) fail('retrievedAt: YYYY-MM-DD');
  const sizes = Array.isArray(g.sizes) ? g.sizes : [];
  const tall = Array.isArray(record.lengthOptions) && record.lengthOptions.includes('tall');
  if (!sizes.length) fail('sizes: the guide’s size columns');
  if (new Set(sizes).size !== sizes.length) fail('sizes: each once');
  sizes.forEach((s) => {
    const base = typeof s === 'string' ? s.replace(/ Tall$/, '') : null;
    const ok = typeof s === 'string' && record.sizes.includes(base) && (base === s || tall);
    if (!ok) fail(`sizes: ${s} is not a size this product is sold in`);
  });
  const rows = Array.isArray(g.rows) ? g.rows : [];
  if (!rows.length) fail('rows: the guide’s rows');
  const headings = new Set();
  rows.forEach((r, i) => {
    const at = `rows.${i}`;
    if (!r || typeof r !== 'object') { fail(`${at}: an object`); return; }
    if (!text(r.heading)) fail(`${at}.heading`);
    else if (headings.has(r.heading)) fail(`${at}.heading: each once`);
    headings.add(r.heading);
    if (!KINDS.includes(r.kind)) fail(`${at}.kind: ${KINDS.join(' or ')}`);
    if (!Array.isArray(r.values) || r.values.length !== sizes.length || !r.values.every((v) => typeof v === 'string')) fail(`${at}.values: one text per size ('' when the guide leaves it empty)`);
    if (r.kind === 'measurement') {
      if (!UNITS.includes(r.unit)) fail(`${at}.unit: in or cm`);
      if (!DIMS.includes(r.dim)) fail(`${at}.dim: ${DIMS.join(', ')}`);
      const said = UNIT_IN_HEADING.exec(r.heading || '');
      if (!said || said[1] !== r.unit) fail(`${at}.heading: says its unit, (${r.unit})`);
      if (Array.isArray(r.values) && r.values.some((v) => v !== '' && !/\d/.test(v))) fail(`${at}.values: a measurement has a number in it`);
    } else if (r.kind === 'size-equivalent') {
      if (r.unit !== undefined || r.dim !== undefined) fail(`${at}: a size equivalent has no unit or dimension`);
      if (UNIT_IN_HEADING.test(r.heading || '')) fail(`${at}.heading: a size equivalent names no unit`);
    }
  });
  /* the record's own body chest, cell for cell, in its own unit */
  if (body && body.sizes && errors.length === 0) {
    const chest = rows.filter((r) => r.kind === 'measurement' && r.dim === 'chest' && r.unit === record.units);
    if (chest.length !== 1) fail(`one chest row in the record’s unit (${record.units})`);
    else {
      record.sizes.forEach((s) => {
        const cell = body.sizes[s] && body.sizes[s].chest;
        if (!cell) return;
        const i = sizes.indexOf(s);
        if (i < 0) fail(`sizes: ${s} has a body chest in the record but no column in the guide`);
        else if (chest[0].values[i] !== String(cell.text)) fail(`chest ${s}: “${chest[0].values[i]}” disagrees with the record’s “${cell.text}”`);
      });
    }
  }
  return errors;
}

/* The guide as Find Fit's size chart reads a chart: its rows' headings as
   columns, one row per size column. Units are each heading's own. */
function toChart(record) {
  const g = record && record.bodyGuide;
  if (!g || validate(record).length) return null;
  const units = [...new Set(g.rows.filter((r) => r.kind === 'measurement').map((r) => r.unit))];
  return {
    title: g.title,
    unit: units.length > 1 ? 'both' : units[0] || null,
    source: { url: g.source, title: null },
    retrievedAt: g.retrievedAt,
    columns: g.rows.map((r) => r.heading),
    dims: g.rows.map((r) => (r.kind === 'measurement' ? r.dim : null)),
    kinds: g.rows.map((r) => r.kind),
    rows: g.sizes.map((s, i) => ({ size: s, values: g.rows.map((r) => r.values[i]) }))
  };
}

module.exports = { validate, toChart, KINDS, DIMS };
