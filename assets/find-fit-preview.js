/* =========================================================
   Fynd — Find Fit: a two-measurement preview

   The shopper's own garment, two numbers: chest width (flat, armpit to
   armpit) and length (top to hem, measured the way the item's chart
   measures it). Beside one size of the item, each is shown as a bar —
   narrower ← same → wider, shorter ← same → longer — with both values,
   the unit and the difference. Nothing more is said: two numbers are
   not a fit, so there is no verdict, no ranking and no size suggested.

   What the item gives (FindFitItem.previewValues): only while the item
   may be compared — a checked record's columns the schema lets be
   compared, or a chart the shopper ticked as matching the product page.
   A body-size chart never gives any. A bar is drawn only when:

     chest    the item's chart measures it flat, armpit to armpit
     length   the item's chart states its method, and the shopper's
              length was entered while that same method was asked for

   Missing or out-of-range numbers, another method, or a size without the
   value: said in words, never a bar. Nothing here is sent anywhere or
   saved, and Compare sizes (W1/W2, the comparison engine) is untouched.
   ========================================================= */

(function (global) {
  'use strict';

  const doc = global.document;
  const $ = (id) => doc.getElementById(id);
  const sec = $('ffp');
  const Item = global.FindFitItem;
  const Candidate = global.FitCandidate;
  if (!sec || !Item || typeof Item.previewValues !== 'function' || !Candidate) return;

  const chest = $('ffp-chest');
  const len = $('ffp-length');
  const unitSel = $('ffp-unit');
  const sizeSel = $('ffp-size');
  const lenHint = $('ffp-length-hint');
  const result = $('ffp-result');
  const diagram = $('ffp-diagram');
  const diagramLabel = $('ffp-diagram-label');

  const CHEST_METHOD = 'flat-width-armpit-to-armpit';
  const RANGE = { chestWidth: { cm: [30, 90], in: [12, 35] }, bodyLength: { cm: [40, 110], in: [16, 43] } };
  /* how far either way a bar reaches before it stops at its end */
  const SCALE = { cm: 10, in: 4 };
  const methodLabel = (dim, id) => {
    const m = (Candidate.METHODS[dim] || []).find((x) => x.id === id);
    return m ? m.label.toLowerCase() : null;
  };
  const lengthOk = (id) => Boolean(id && id !== Candidate.NOT_STATED && methodLabel('bodyLength', id));

  let values = null;
  /* the length method asked for when the shopper typed their length */
  let enteredLengthMethod = null;
  let unitTouched = false;

  function el(tag, cls, words) {
    const n = doc.createElement(tag);
    if (cls) n.className = cls;
    if (words != null) n.textContent = words;
    return n;
  }
  const round1 = (v) => Math.round(v * 10) / 10;
  const fmt = (v) => round1(v).toFixed(1);
  const convert = (v, from, to) => (from === to ? v : to === 'in' ? v / 2.54 : v * 2.54);

  /* a number typed, or null when empty; { error } when it isn't one, or out of range */
  function read(input, dim) {
    const raw = String(input.value || '').trim().replace(',', '.');
    if (!raw) return null;
    const unit = unitSel.value;
    const [lo, hi] = RANGE[dim][unit];
    const n = /^\d+(\.\d+)?$/.test(raw) ? Number(raw) : NaN;
    if (!Number.isFinite(n) || n < lo || n > hi) return { error: `Enter a number between ${lo} and ${hi} ${unit}.` };
    return { value: n };
  }
  function showError(input, words) {
    const err = $(`${input.id}-error`);
    if (err) { err.textContent = words || ''; err.classList.toggle('show', Boolean(words)); }
    if (words) input.setAttribute('aria-invalid', 'true');
    else input.removeAttribute('aria-invalid');
  }

  function bar(dim, size, theirs, mine, unit) {
    const diff = round1(theirs - mine);
    const words = dim === 'chestWidth' ? ['narrower', 'wider', 'Chest'] : ['shorter', 'longer', 'Length'];
    const said = diff === 0 ? 'Same as yours' : `${fmt(Math.abs(diff))} ${unit} ${diff > 0 ? words[1] : words[0]} than yours`;
    const wrap = el('div', 'ffp-bar');
    wrap.dataset.dim = dim;
    wrap.setAttribute('role', 'img');
    wrap.setAttribute('aria-label', `${words[2]}: size ${size} is ${fmt(theirs)} ${unit}, yours is ${fmt(mine)} ${unit}. ${said}.`);
    const head = el('p', 'ffp-bar-head');
    head.append(el('span', 'ffp-bar-name', words[2]), el('span', 'ffp-bar-diff', said));
    const track = el('div', 'ffp-track');
    track.setAttribute('aria-hidden', 'true');
    const marker = el('span', 'ffp-marker');
    const at = 50 + Math.max(-1, Math.min(1, diff / SCALE[unit])) * 50;
    marker.style.left = `${at}%`;
    track.append(el('span', 'ffp-mid'), marker);
    const ends = el('div', 'ffp-ends');
    ends.setAttribute('aria-hidden', 'true');
    ends.append(el('span', null, words[0][0].toUpperCase() + words[0].slice(1)), el('span', null, 'Same'), el('span', null, words[1][0].toUpperCase() + words[1].slice(1)));
    const both = el('p', 'ffp-bar-values', `Size ${size}: ${fmt(theirs)} ${unit} · Yours: ${fmt(mine)} ${unit}`);
    wrap.append(head, track, ends, both);
    return wrap;
  }

  function render() {
    const out = [];
    const notes = [];
    const unit = unitSel.value;
    const c = read(chest, 'chestWidth');
    const l = read(len, 'bodyLength');
    showError(chest, c && c.error);
    showError(len, l && l.error);
    if (!values) {
      if (Item.state() === 'assisted') notes.push('Tick “These match the size chart on the product page” above to preview this item’s numbers.');
      else notes.push('This item’s chart has no garment measurements Fynd can preview.');
    } else if (!sizeSel.value) {
      notes.push('Choose a size of the item to preview.');
    } else {
      const size = sizeSel.value;
      const row = values.sizes.find((s) => s.size === size) || {};
      const cm = values.methods.chestWidth;
      if (cm && cm !== CHEST_METHOD) notes.push(`This chart measures chest ${methodLabel('chestWidth', cm) || 'another way'}, not flat armpit to armpit, so chest isn’t previewed.`);
      else if (!cm || typeof row.chestWidth !== 'number') notes.push(`The chart gives no chest width for size ${size}.`);
      else if (!c) notes.push('Add your chest width to preview it.');
      else if (c.value !== undefined) out.push(bar('chestWidth', size, convert(row.chestWidth, values.unit, unit), c.value, unit));
      const lm = values.methods.bodyLength;
      if (!lengthOk(lm)) notes.push('This chart doesn’t say how it measures length, so length isn’t previewed.');
      else if (typeof row.bodyLength !== 'number') notes.push(`The chart gives no length for size ${size}.`);
      else if (!l) notes.push(`Add your length, measured ${methodLabel('bodyLength', lm)}, to preview it.`);
      else if (l.value !== undefined && enteredLengthMethod !== lm) notes.push(`This chart measures length ${methodLabel('bodyLength', lm)}. Measure yours that way and enter it again to preview it.`);
      else if (l.value !== undefined) out.push(bar('bodyLength', size, convert(row.bodyLength, values.unit, unit), l.value, unit));
    }
    const nodes = out.slice();
    notes.forEach((n) => nodes.push(el('p', 'ffp-note', n)));
    if (out.length) nodes.push(el('p', 'ffp-disclaimer', 'Measurement differences only: not a fit verdict or a size recommendation. Compare sizes uses every measurement both garments share.'));
    result.replaceChildren(...nodes);
  }

  function sync() {
    const st = Item.state();
    sec.hidden = !(st === 'automatic' || st === 'assisted');
    values = sec.hidden ? null : Item.previewValues();
    if (values && !unitTouched) setUnit(values.unit);
    /* the item's sizes, none chosen for the shopper */
    const had = sizeSel.value;
    const sizes = values ? values.sizes.filter((s) => typeof s.chestWidth === 'number' || typeof s.bodyLength === 'number').map((s) => s.size) : [];
    const first = sizeSel.options[0];
    sizeSel.replaceChildren(first, ...sizes.map((s) => { const o = el('option', null, s); o.value = s; return o; }));
    sizeSel.value = sizes.includes(had) ? had : '';
    sizeSel.disabled = !sizes.length;
    /* the length asked for, and drawn, the way this chart measures it */
    const lm = values && lengthOk(values.methods.bodyLength) ? values.methods.bodyLength : null;
    lenHint.textContent = lm ? `Measured ${methodLabel('bodyLength', lm)}, the way this item’s chart measures it.` : 'Top to bottom. This item’s chart doesn’t say how it measures length, so it can’t be previewed.';
    diagram.querySelectorAll('.ffp-arrow-length').forEach((g) => {
      const on = g.dataset.method === (lm || 'center-back-to-hem');
      if (on) g.removeAttribute('display'); else g.setAttribute('display', 'none');
    });
    diagramLabel.textContent = `Where to measure: chest straight across from armpit to armpit; length ${lm ? methodLabel('bodyLength', lm) : 'from the top of the garment to the hem'}.`;
    render();
  }

  function setUnit(u) {
    if (u !== 'cm' && u !== 'in') return;
    const from = unitSel.value;
    unitSel.value = u;
    sec.querySelectorAll('[data-ffp-unit]').forEach((s) => { s.textContent = u; });
    /* what's typed stays the same length, in the new unit */
    if (from !== u) [chest, len].forEach((i) => {
      const n = Number(String(i.value).trim().replace(',', '.'));
      if (String(i.value).trim() && Number.isFinite(n)) i.value = fmt(convert(n, from, u));
    });
  }

  chest.addEventListener('input', render);
  len.addEventListener('input', () => {
    const lm = values && values.methods.bodyLength;
    enteredLengthMethod = lengthOk(lm) ? lm : null;
    render();
  });
  sizeSel.addEventListener('change', render);
  unitSel.addEventListener('change', () => {
    unitTouched = true;
    const to = unitSel.value;
    unitSel.value = to === 'cm' ? 'in' : 'cm';
    setUnit(to);
    render();
  });
  /* Enter in these boxes never submits Find Fit's form: this is only a preview */
  [chest, len].forEach((i) => i.addEventListener('keydown', (e) => { if (e.key === 'Enter') e.preventDefault(); }));
  doc.addEventListener('fynd:item-change', sync);
  sync();

  global.FindFitPreview = { sync };
})(typeof window !== 'undefined' ? window : globalThis);
