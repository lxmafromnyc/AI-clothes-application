/* =========================================================
   Fynd — a size chart the shopper pasted

   The Paste Size Chart fallback on Find Fit: the shopper copies a size
   chart from any shop's page and pastes it. This module turns what was
   pasted into the same server-shaped chart answer Find Fit's item card
   already reads for a link or the extension (assets/find-fit-item.js
   fromAnswer), so the reading, the method checks and the comparison are
   the existing ones:

     gridOf(text)        pasted text → rows of cells: tab-separated (what
                         a browser copies from a table), "|" columns, or
                         columns two spaces apart. One-cell lines are
                         words around the table, not rows
     htmlGrid(doc)       a parsed HTML fragment (the clipboard's
                         text/html, through the browser's DOMParser) →
                         { rows, words } from its first table, merged
                         cells repeated
     read(input)         { text } or { rows, words } → the size table,
                         labelled by assets/sizing-tables.js labelTable
                         (garment, body or not stated; its unit; how each
                         column is measured) — only from the pasted words
                         themselves — or { error }
     toAnswer(read, o)   the chart answer for the item card:
                         from 'shopper-paste', never verified, never
                         comparable as a record. o.unit is the unit the
                         shopper says the chart uses, taken only when the
                         chart itself doesn't say; a unit at odds with the
                         chart's own is refused, never chosen between

   Nothing is filled in, converted or guessed: a value is a cell, a
   method is the chart's own words (assets/chart-reading.js methodSaid),
   a body chart stays a body chart. The engine alone compares
   (POST /api/size-recommendation?compare=1&candidate=1), and every value
   goes as the shopper's own (provenance source 'shopper'), so the item
   stays shopper-entered whatever the paste says. Nothing here fetches,
   stores or runs anything.
   ========================================================= */

(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./sizing-tables.js'), require('./chart-reading.js'));
  else root.FyndChartPaste = factory(root.FyndSizingTables, root.FyndChartReading);
})(typeof self !== 'undefined' ? self : this, function (Tables, Reading) {
  'use strict';

  /* how much of a paste is read: a chart, never a page */
  const MAX_TEXT = 20000;
  const MAX_LINES = 80;
  const MAX_WORDS = 400;

  const cell = (v) => Reading.clean(v, Tables.MAX_CELL);

  /* one line → its cells, by the way the whole paste separates them */
  function splitter(lines) {
    if (lines.some((l) => l.includes('\t'))) return (l) => l.split('\t');
    if (lines.filter((l) => l.includes('|')).length >= 2) return (l) => l.replace(/^\s*\|/, '').replace(/\|\s*$/, '').split('|');
    return (l) => l.trim().split(/\s{2,}/);
  }

  function gridOf(text) {
    const lines = String(text || '').slice(0, MAX_TEXT).split(/\r\n|\r|\n/).filter((l) => l.trim()).slice(0, MAX_LINES);
    const split = splitter(lines);
    const rows = [];
    const words = [];
    lines.forEach((l) => {
      const cells = split(l).map(cell);
      while (cells.length && !cells[cells.length - 1]) cells.pop();
      if (cells.filter(Boolean).length >= 2) rows.push(cells.slice(0, Tables.MAX_COLUMNS + 1));
      else if (cells.join(' ').trim()) words.push(cells.join(' ').trim());
    });
    return { rows, words };
  }

  /* the first table of a parsed HTML fragment: its rows (colspan repeated,
     rowspan carried down) and the words outside it (its caption, the
     heading copied with it) */
  function htmlGrid(doc) {
    const table = doc && doc.querySelector ? doc.querySelector('table') : null;
    if (!table) return null;
    const rows = [];
    const carried = [];
    [...table.querySelectorAll('tr')].slice(0, MAX_LINES).forEach((tr) => {
      const out = [];
      let col = 0;
      const take = () => { while (carried[col] && carried[col].left > 0) { out.push(carried[col].text); carried[col].left -= 1; col += 1; } };
      take();
      [...tr.children].filter((c) => /^(td|th)$/i.test(c.tagName)).forEach((c) => {
        const text = cell(c.textContent);
        const span = Math.min(Math.max(parseInt(c.getAttribute('colspan'), 10) || 1, 1), Tables.MAX_COLUMNS);
        const down = Math.min(Math.max(parseInt(c.getAttribute('rowspan'), 10) || 1, 1), MAX_LINES);
        for (let i = 0; i < span; i++) {
          out.push(text);
          if (down > 1) carried[col] = { text, left: down - 1 };
          col += 1;
          take();
        }
      });
      if (out.some(Boolean)) rows.push(out.slice(0, Tables.MAX_COLUMNS + 1));
    });
    const caption = table.querySelector('caption');
    const words = [];
    if (caption) words.push(cell(caption.textContent));
    /* the words copied with the table, outside it */
    const body = doc.body ? doc.body.cloneNode(true) : null;
    if (body) {
      body.querySelectorAll('table, script, style').forEach((n) => n.remove());
      const rest = Reading.clean(body.textContent, MAX_WORDS);
      if (rest) words.push(rest);
    }
    return { rows, words: words.filter(Boolean) };
  }

  /* the size table in what was pasted, labelled only from the pasted words */
  function read(input) {
    const given = input && typeof input === 'object' ? input : {};
    const grid = Array.isArray(given.rows) ? { rows: given.rows, words: Array.isArray(given.words) ? given.words : [] } : gridOf(given.text);
    if (!grid.rows.length) return { error: 'no-table' };
    /* words written at software count for nothing (chart-reading.js aimedAtSoftware) */
    const caption = Reading.clean(grid.words.filter((w) => !Reading.aimedAtSoftware(w)).join(' · '), MAX_WORDS);
    const rows = grid.rows.map((r) => r.map(cell));
    /* the heading row may follow a few rows that aren't the table's (a title split into cells) */
    for (let start = 0; start < Math.min(4, rows.length - 2); start++) {
      const chart = Tables.labelTable({ rows: rows.slice(start), caption, before: '' });
      if (chart) {
        if (chart.columns.length > Tables.MAX_COLUMNS) return { error: 'too-wide' };
        /* no unit in its words, but one written in its cells ("54 cm"): the chart's own, when every
           value with a number says the same one — a mix, or any value without one, says nothing */
        if (!chart.unit) {
          const units = chart.rows.flatMap((r) => r.values).filter((v) => /\d/.test(v)).map((v) => Reading.parseCell(v).unit);
          if (units.length && units.every((u) => u && u === units[0])) chart.unit = units[0];
        }
        return { chart, caption: caption || null };
      }
    }
    return { error: 'no-table' };
  }

  /* the chart answer Find Fit's item card reads (find-fit-item.js fromAnswer) */
  function toAnswer(got, options) {
    if (!got || !got.chart) return { error: (got && got.error) || 'no-table' };
    const o = options || {};
    const c = got.chart;
    const said = o.unit === 'cm' || o.unit === 'in' ? o.unit : null;
    let unit = c.unit === 'cm' || c.unit === 'in' ? c.unit : null;
    if (said && unit && said !== unit) return { error: 'unit-conflict', chartUnit: unit };
    /* the shopper's word for the unit, only where the chart gives none at all */
    if (!unit && !c.unit && said) unit = said;
    const text = (v, max) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
    const brand = text(o.brand, 60);
    const name = text(o.name, 160);
    return {
      status: 'ok',
      from: 'shopper-paste',
      product: { brand, name, code: null },
      retailer: null,
      source: null,
      charts: [Object.assign({
        measures: c.measures,
        origin: 'shopper-paste',
        verification: 'not-verified',
        title: c.title || null,
        unit: unit || (c.unit === 'both' ? 'both' : null),
        columns: c.columns.slice(),
        rows: c.rows.map((r) => ({ size: r.size, values: r.values.slice() }))
      }, c.methods ? { methods: c.methods.slice() } : {})],
      sizes: c.rows.map((r) => r.size),
      verification: 'not-verified',
      comparable: false,
      unitFrom: unit && !c.unit ? 'shopper' : unit ? 'chart' : null,
      note: ['Pasted by you. Not checked by Fynd.']
    };
  }

  return { MAX_TEXT, gridOf, htmlGrid, read, toAnswer };
});
