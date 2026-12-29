/* =========================================================
   Fynd — what a saved fit profile can say about a chart

   Shared by Find Fit (assets/find-fit-manual.js) and the product page's Size
   Guide (assets/product-page.js). Only a chart Fynd has checked
   finished-garment measurements for is set beside the shopper's saved
   reference garment (Account.sizing.compare: the engine's own
   comparison, read from their own profile on the server — nothing from
   the profile travels in any address). Any other chart says why it
   can't be compared; a body chart never is.

     FitCompare.show(chart, container, stillCurrent?)   (a promise)
     FitCompare.focus(container, size)

   What is shown is the server's decision (data.decision,
   api/_sizing/decision.js), never the comparison's own status: a size is
   drawn as recommended only when the decision is OK, the closest only
   when it is NO_MATCH, and no size at all otherwise — nor when the
   decision is missing or doesn't hold together. The comparison supplies
   the figures. The measurements are drawn as garments laid flat (a
   diagram of where each is taken, and each size's value beside the
   reference's), never as a body or a fit.

   A comparison the decision stands behind (OK) is drawn
   compactly: the size it recommends, the reference it was set beside
   (brand and the size on its label), how that size differs in plain
   words, and — folded away — each compared dimension's signed
   difference (this size minus the reference: "−1.0 in chest width" is
   an inch narrower), and each measurement it still misses (the
   engine's tradeoffs). When the closest size misses every compared
   measurement's tolerance (withheld "outside-tolerance"), it is shown
   as the closest size — "not a recommendation" — with why, and the
   same differences. Every figure is the engine's own. Anything less (a
   partial comparison on too little, or none) recommends nothing and
   says there isn't enough reliable measurement evidence, then the
   engine's reason.

   Find Fit asks for its verdict layout (show(chart, container,
   stillCurrent, { verdict: true })): the same engine answer, led by
   what the shopper came for — the size, or a heading that says there
   is none and why — with a fit scale per compared measurement (tighter,
   similar or roomier; shorter, similar or longer), placed from the
   engine's own answer for each difference, the sources (each side's
   recorded origin and check, never assumed from the brand), and every
   caveat. The container says which it drew (data-verdict):

     recommended       an "ok" answer: the size, any trade-off it has
     closest-mismatch  partial, withheld "outside-tolerance": the
                       closest size, never called a recommendation
     no-recommendation partial on too little evidence
     unsupported       no checked garment measurements: a chart not
                       checked, or the engine's no-record /
                       unverified-data / crowdsourced-data /
                       category-not-covered
     body-only         only body measurements (body-chart-only)
     methods           a table that doesn't say what it measures, or
                       nothing measured the same way (nothing-comparable),
                       each measurement with the engine's reason
     needs-reference   nothing saved to compare with
     sign-in, error    signed out; an answer missing or malformed, which
                       draws no size and no figure

   Each offers only the action that can change it: the fit profile for
   methods and needs-reference, Compare for a size, nothing otherwise.
   Every word from the engine or a record is set as text. The product
   page's Size Guide keeps the layout below, with the same reasons.

   focus() adds, to a comparison already drawn, how one size differs
   from the reference, measurement by measurement — the engine's own
   figures for that size, nothing worked out here — and redraws only
   that when the size changes, without asking again. The product page's
   Size Guide uses it for the size being considered.
   ========================================================= */

(function (global) {
  'use strict';

  const doc = global.document;
  if (!doc || !global.SizeChart) return;
  const { el } = global.SizeChart;
  /* what each container last drew, so a new size redraws only its part */
  const drawn = new WeakMap();

  /* Why a chart the server called not comparable can't be set beside a
     garment, from what the chart itself says (chart.charts[].measures,
     chart.verification — api/_sizing/chart.js):
       body-only     every table describes bodies, not garments
       methods       its tables don't say whether they measure the body
                     or the garment, so how each was taken is unknown
       unsupported   anything else: no checked garment measurements
                     (a Fynd record not yet checked, or a table read from
                     a page or the shopper's browser, which nobody has) */
  function chartState(chart) {
    const kinds = (Array.isArray(chart && chart.charts) ? chart.charts : []).map((c) => c && c.measures);
    if (kinds.length && kinds.every((k) => k === 'body')) return 'body-only';
    if (!kinds.includes('finished-garment') && kinds.includes('not-stated')) return 'methods';
    return 'unsupported';
  }
  function whyNot(chart, verdict) {
    const state = chartState(chart);
    if (state === 'body-only') return verdict ? [BODY_ONLY_REST] : [BODY_ONLY_LEAD, BODY_ONLY_REST];
    if (state === 'methods') {
      return ['The page doesn’t say whether these measure the body or the garment, or how each was taken, so Fynd can’t set them beside a garment you own.']
        .concat(verdict ? ['What would change that: the brand saying what each measurement is and how it’s taken.'] : []);
    }
    if (chart && chart.verification === 'unverified') {
      return ['These measurements haven’t been checked against the brand yet, so Fynd won’t compare them with a garment you own.']
        .concat(verdict ? ['What would change that: a person checking this chart against the brand’s own page.'] : []);
    }
    return ['Fynd holds no checked garment measurements for this item, so it won’t compare it with a garment you own.']
      .concat(verdict ? ['What would change that: a checked record of this product’s garment measurements in Fynd’s catalogue.'] : []);
  }

  async function show(chart, compare, current, opts) {
    const stillCurrent = current || (() => true);
    const verdict = Boolean(opts && opts.verdict);
    /* where the fit profile's links come back to */
    const profileHref = verdict ? 'fit-profile.html?from=find-fit' : 'fit-profile.html';
    drawn.delete(compare);
    const lines = [];
    if (!chart || !chart.comparable) {
      const state = chartState(chart);
      put(compare, whyNot(chart, verdict), verdict && state === 'body-only' ? bodyOnlyActions() : [], verdict ? HEADING[state] : null, verdict && state);
      return;
    }
    const account = global.Account;
    /* a garment described on Find Fit and not saved: compared through
       the same engine, sent in the request body, by anyone */
    const unsaved = opts && opts.reference;
    let got;
    if (unsaved) {
      got = await account.sizing.compareWith(chart.productId, unsaved);
    } else {
      if (!account.state()) await account.load();
      if (!stillCurrent()) return;
      const state = account.state();
      if (!state || !state.signedIn) {
        if (verdict) {
          /* Find Fit asks for the garment right on the page */
          const p = el('p', null, 'These finished-garment measurements are checked. Describe a garment that fits you well — no account needed — and Fynd compares every size with it.');
          const go = el('p', 'fit-compare-action');
          go.append(safeLinkLocal('#ff-step-reference', 'Describe a garment that fits'));
          put(compare, [], [p, go], 'Add a garment that fits to compare', 'sign-in');
        } else {
          const p = el('p', null, 'These finished-garment measurements are checked. With a reference garment saved on ');
          p.append(safeLinkLocal(profileHref, 'your fit profile'), doc.createTextNode(', Fynd can compare every size with it.'));
          put(compare, [], [p], null, null);
        }
        return;
      }
      got = await account.sizing.compare(chart.productId);
    }
    if (!stillCurrent()) return;
    drawAnswer(got, compare, { verdict, unsaved, profileHref, lines });
  }

  /* An item entered by hand (assets/fit-candidate.js): one size's
     finished-garment measurements from the product's own chart, set
     beside the reference — this visit's garment, sent in the body, or
     the saved one — by the same engine and decision, and drawn the same
     way: a size only when the decision is OK. */
  async function showCandidate(candidate, compare, current, opts) {
    const stillCurrent = current || (() => true);
    drawn.delete(compare);
    const reference = opts && opts.reference;
    const got = await global.Account.sizing.compareCandidate(candidate, reference || null);
    if (!stillCurrent()) return;
    drawAnswer(got, compare, { verdict: true, unsaved: reference || null, profileHref: 'fit-profile.html?from=find-fit', lines: [], candidate: true });
    return got;
  }

  /* An answer already fetched — a whole chart or a record, every size —
     drawn exactly as the others (Find Fit's link path), with every size's
     differences folded away beneath it */
  function showAnswer(got, compare, opts) {
    const o = opts || {};
    drawn.delete(compare);
    /* only a garment-to-garment answer is drawn as one: any other result type (a body-size estimate
       has its own renderer, showEstimate) is never read as a comparison */
    const type = got && got.ok && got.data && typeof got.data === 'object' ? got.data.resultType : undefined;
    if (type !== undefined && type !== 'garment-comparison') { showEstimate(null, compare, { storeUrl: o.storeUrl || null }); return; }
    drawAnswer(got, compare, { verdict: true, unsaved: o.unsaved || null, profileHref: 'fit-profile.html?from=find-fit', lines: [], candidate: Boolean(o.single), everySize: !o.single, basis: o.basis || null, methodsNote: typeof o.methodsNote === 'string' ? o.methodsNote : null });
  }
  /* every size the engine set beside the reference: its signed difference per
     compared measurement, the ones within tolerance marked — figures only, the
     decision above is the only verdict */
  function everySize(c, decided) {
    const d = el('details', 'ff-every');
    const dims = c.dimensionsCompared.filter((x) => DIM_LABEL[x]);
    d.append(el('summary', null, `Every size beside your garment (${c.sizes.length})`));
    const t = el('table', 'ff-every-table');
    const head = el('tr');
    head.append(el('th', null, 'Size'), ...dims.map((x) => el('th', null, DIM_LABEL[x])));
    const thead = el('thead');
    thead.append(head);
    const tbody = el('tbody');
    c.sizes.forEach((sz) => {
      if (!sz || typeof sz.size !== 'string') return;
      const tr = el('tr');
      if (decided.outcome === 'OK' && sz.size === decided.size) tr.dataset.pick = 'recommended';
      tr.append(el('th', null, sz.size), ...dims.map((x) => {
        const v = sz.dimensions && sz.dimensions[x];
        const td = el('td', null, v && v.compared ? signed(v.difference, c.unit) : '—');
        if (v && v.withinTolerance) td.dataset.within = 'true';
        return td;
      }));
      tbody.append(tr);
    });
    t.append(el('caption', null, `This size minus your garment, in ${c.unit === 'in' ? 'inches' : 'centimetres'}; in bold, within Fynd’s tolerance.`), thead, tbody);
    d.append(t);
    return d;
  }

  /* One answer from the server — the comparison and the decision beside
     it — drawn: a size only where the decision is OK, the closest only
     where it is NO_MATCH, and otherwise why there is none. */
  function drawAnswer(got, compare, o) {
    const { verdict, unsaved, profileHref, lines } = o;
    const c = got && got.ok && got.data && got.data.comparison;
    /* the server's decision is the only authority for a size: without a
       well-formed one, nothing is drawn as recommended */
    const decided = decisionOf(got && got.ok && got.data && got.data.decision);
    if (!c || typeof c !== 'object' || !['ok', 'partial', 'insufficient'].includes(c.status) || !decided) { failed(compare, verdict); return; }
    if (c.status === 'ok' || c.status === 'partial') {
      if (!wellFormed(c)) { failed(compare, verdict); return; }
      const view = viewOf(c, decided);
      if (!view) { failed(compare, verdict); return; }
      /* an item entered by hand is one size: when it doesn't match it is
         that size that fails the comparison — never "the closest" of others */
      const outcome = o.candidate && view.outcome === 'closest-mismatch' ? 'no-match' : view.outcome;
      view.candidate = Boolean(o.candidate);
      const lead = outcome === 'no-recommendation'
        ? [el('p', 'fit-compare-fallback', NOT_ENOUGH), ...(decided.messages.length ? decided.messages : [WITHHELD]).map((t) => el('p', null, t))]
        : recommendation(c, verdict, view, decided, o.basis || null, o.methodsNote || null);
      const rest = [];
      /* a reliability belongs to a recommendation: none is said without one */
      if (c.reliability && view.recommended) rest.push(`Reliability: ${c.reliability}.`);
      (c.caveats || []).slice(0, verdict ? undefined : 2).forEach((x) => rest.push(x));
      const more = o.everySize ? everySize(c, decided) : el('p');
      if (!o.everySize) more.append(safeLinkLocal('compare.html', 'See every size beside your reference on Compare'));
      /* an item entered by hand is one size: there is no other to see */
      const title = outcome === 'no-match' ? `Size ${view.size} doesn’t match your garment` : null;
      drawn.set(compare, { comparison: c, decision: decided, lead, rest, extra: o.candidate ? [] : [more], outcome, title, verdict: verdict && outcome });
      focus(compare, null);
      return;
    }
    if (o.candidate) { candidateInsufficient(compare, decided, c, unsaved); return; }
    /* insufficient: the engine's own reason (missing[0].code), as one of
       Find Fit's states, with only the action that can change it */
    const why = Array.isArray(c.missing) && c.missing[0] && typeof c.missing[0] === 'object' ? c.missing[0] : {};
    let reason = INSUFFICIENT[why.code] || 'no-recommendation';
    /* a garment described on Find Fit, but with nothing to set beside the
       item: its own measurements, or a product Fynd holds checked ones for */
    if (verdict && unsaved && reason === 'needs-reference') reason = 'needs-measurements';
    if (!verdict || reason === 'no-recommendation') lines.push(NOT_ENOUGH);
    if (verdict && reason === 'body-only') lines.push(BODY_ONLY_REST);
    else if (reason === 'needs-measurements') lines.push('Fynd compares measurements, not size labels. Add this garment’s measurements — laid flat — or pick a product we have measurements for.');
    else if (typeof why.message === 'string' && why.message) lines.push(why.message);
    const next = Array.isArray(c.next) && typeof c.next[0] === 'string' ? c.next[0] : null;
    if (next && ACTIONABLE[reason] && reason !== 'needs-measurements') lines.push(next);
    const extra = [];
    if (reason === 'methods' || reason === 'too-few') extra.push(notComparedList(c));
    if (verdict && reason === 'body-only') bodyOnlyActions().forEach((n) => extra.push(n));
    /* too few in common: the profile helps only where the reference is what's missing (the engine says so in next) */
    if (ACTIONABLE[reason] && (reason !== 'too-few' || next)) {
      const fix = el('p', 'fit-compare-action');
      /* on Find Fit the garment is described right there, beside the item */
      if (verdict && (unsaved || reason === 'needs-reference')) fix.append(safeLinkLocal('#ff-step-reference', reason === 'needs-reference' ? 'Describe a garment that fits' : 'Add its measurements'));
      else fix.append(safeLinkLocal(profileHref, reason === 'needs-reference' ? 'Add a garment on your fit profile' : 'Check your reference’s measurements'));
      extra.push(fix);
    }
    put(compare, lines, extra, verdict ? HEADING[reason] : null, verdict && reason);
  }

  /* An item entered by hand that can't be compared: one of Find Fit's
     states, by the engine's own reason (missing[0].code), said in the
     decision's own words — then each measurement and why it was or wasn't
     compared, the server's, never worked out here — and, where the
     shopper's garment is what's missing, the way to add it. */
  function candidateInsufficient(compare, decided, c, unsaved) {
    drawn.delete(compare);
    const why = Array.isArray(c.missing) && c.missing[0] && typeof c.missing[0] === 'object' ? c.missing[0] : {};
    let reason = INSUFFICIENT[why.code] || 'no-recommendation';
    /* a garment described here, with no measurements to set beside the item */
    if (unsaved && reason === 'needs-reference') reason = 'needs-measurements';
    const yours = reason === 'needs-reference' || reason === 'needs-measurements';
    const said = decided.messages.length ? decided.messages : [WITHHELD];
    /* a garment described here by its label alone: what it still needs */
    const lines = reason === 'needs-measurements' ? ['Fynd compares measurements, not size labels. Add your garment’s measurements, laid flat — at least the chest.']
      : reason === 'no-recommendation' ? [NOT_ENOUGH].concat(said) : said;
    const extra = [];
    if (!yours && decided.dimensions.length) {
      const list = el('ul', 'ff-dims');
      list.setAttribute('aria-label', 'Each measurement, and whether it could be compared');
      decided.dimensions.forEach((d) => {
        if (!d || !DIM_LABEL[d.dim] || typeof d.message !== 'string') return;
        const li = el('li', `ff-dim ff-dim--${['compatible', 'convertible-estimated'].includes(d.status) ? 'compared' : 'not-compared'}`, d.message);
        li.dataset.dim = d.dim;
        li.dataset.status = typeof d.status === 'string' ? d.status : 'unknown';
        list.append(li);
      });
      extra.push(list);
    }
    if (yours) {
      const fix = el('p', 'fit-compare-action');
      fix.append(safeLinkLocal('#ff-step-reference', reason === 'needs-reference' ? 'Describe a garment that fits' : 'Add its measurements'));
      extra.push(fix);
    }
    put(compare, lines, extra, HEADING[reason], reason);
  }

  /* An answer that doesn't hold together draws nothing from it: no
     size, no figure — only that it couldn't be worked out. */
  function failed(compare, verdict) {
    drawn.delete(compare);
    put(compare, ['The comparison with your fit profile couldn’t be worked out just now, so no size is shown.'], [], verdict ? NO_SIZE : null, verdict && 'error');
  }

  /* Whether an ok or partial answer has what its drawing reads, each of
     the expected type: a unit, the sizes, the size it names among them,
     a reference. Anything else is refused whole, never half drawn. */
  function wellFormed(c) {
    if (c.unit !== 'in' && c.unit !== 'cm') return false;
    if (!Array.isArray(c.sizes) || !Array.isArray(c.dimensionsCompared) || !c.reference || typeof c.reference !== 'object') return false;
    if (!c.sizes.every((s) => s && typeof s.size === 'string' && s.dimensions && typeof s.dimensions === 'object')) return false;
    const named = c.status === 'ok' ? c.recommended : c.closest;
    if (c.status === 'ok' && (typeof named !== 'string' || !c.sizes.some((s) => s.size === named))) return false;
    if (c.status === 'partial' && named != null && (typeof named !== 'string' || !c.sizes.some((s) => s.size === named))) return false;
    if (c.tradeoffs !== undefined && !Array.isArray(c.tradeoffs)) return false;
    return typeof c.summary === 'string';
  }

  /* what can still be done with a body-size chart on Find Fit: see it,
     or pick a product with garment measurements (the brand browser) */
  function bodyOnlyActions() {
    const row = el('p', 'fit-compare-action');
    const details = doc.getElementById('fit-chart-details');
    if (details) {
      const view = el('button', 'link-btn fit-compare-view-chart', 'View the chart');
      view.type = 'button';
      view.addEventListener('click', () => {
        details.open = true;
        const summary = details.querySelector('summary');
        if (summary) summary.focus();
      });
      row.append(view);
    }
    const browse = doc.querySelector('.fit-brand-choice');
    if (browse) {
      if (row.childNodes.length) row.append(doc.createTextNode(' · '));
      const pick = el('button', 'link-btn fit-compare-browse', 'Try a product with garment measurements');
      pick.type = 'button';
      pick.addEventListener('click', () => browse.click());
      row.append(pick);
    }
    return row.childNodes.length ? [row] : [];
  }

  /* each measurement the engine couldn't set beside the reference, and its reason */
  function notComparedList(c) {
    const box = el('ul', 'fit-compare-not-compared');
    (Array.isArray(c.notCompared) ? c.notCompared : []).forEach((x) => {
      if (!x || !DIM_LABEL[x.dim] || typeof x.why !== 'string') return;
      const li = el('li', null, `${DIM_LABEL[x.dim]}: ${x.why}`);
      li.dataset.dim = x.dim;
      box.append(li);
    });
    return box;
  }

  /* A length as the Compare page shows it: centimetres to the
     millimetre, inches to the quarter. */
  function measure(v, unit) {
    if (typeof v !== 'number') return '—';
    if (unit === 'cm') return `${Math.round(v * 10) / 10} cm`;
    const q = Math.round(v * 4) / 4;
    const whole = Math.floor(q);
    const glyph = { 0: '', 0.25: '¼', 0.5: '½', 0.75: '¾' }[Math.round((q - whole) * 100) / 100];
    /* "¾ in", not "0¾ in"; nothing at all is "0 in" */
    return `${whole || !glyph ? whole : ''}${glyph} in`;
  }
  const DIM_LABEL = { chestWidth: 'Chest', bodyLength: 'Body length', shoulderWidth: 'Shoulders', sleeveLength: 'Sleeves' };
  const DIM_NAME = { chestWidth: 'chest width', bodyLength: 'garment length', shoulderWidth: 'shoulder width', sleeveLength: 'sleeve length' };
  const NOT_ENOUGH = 'No size recommendation: there isn’t enough reliable measurement evidence for this product and your reference.';
  const NO_SIZE = 'No size recommendation for this item';
  /* the three things a comparison can say (data-verdict in Find Fit):
       recommended        a size the engine recommends (status "ok"),
                          with any measurement it misses named
       closest-mismatch   the closest size misses every compared
                          measurement's tolerance (withheld
                          "outside-tolerance"): shown, never recommended
       no-recommendation  too little checked, comparable evidence */
  const OUTCOMES = ['OK', 'NO_MATCH', 'INSUFFICIENT_DATA'];
  /* the server's decision (api/_sizing/decision.js), checked for what this
     page reads: its outcome, the size it names (OK only), the closest size
     (NO_MATCH only), and its messages and dimensions as lists. Anything
     else is no decision at all. */
  function decisionOf(d) {
    if (!d || typeof d !== 'object' || !OUTCOMES.includes(d.outcome)) return null;
    if (d.outcome === 'OK' && typeof d.size !== 'string') return null;
    if (d.outcome !== 'OK' && d.size !== null) return null;
    if (d.outcome === 'NO_MATCH' && typeof d.closest !== 'string') return null;
    return {
      outcome: d.outcome,
      size: d.outcome === 'OK' ? d.size : null,
      closest: d.outcome === 'NO_MATCH' ? d.closest : null,
      messages: Array.isArray(d.messages) ? d.messages.filter((m) => typeof m === 'string') : [],
      /* only the code and side of each reason: what decides which way to offer to fix it */
      reasons: Array.isArray(d.reasons) ? d.reasons.filter((r) => r && typeof r.code === 'string').map((r) => ({ code: r.code, side: typeof r.side === 'string' ? r.side : null, dim: typeof r.dim === 'string' ? r.dim : null })) : [],
      dimensions: Array.isArray(d.dimensions) ? d.dimensions.filter((x) => x && DIM_LABEL[x.dim] && typeof x.status === 'string') : []
    };
  }
  /* what to draw, from the decision alone (data-verdict in Find Fit):
     its size when OK, the closest when NO_MATCH, none otherwise — and
     never a size the comparison doesn't hold */
  /* what's said when a decision gives no size and no words of its own */
  const WITHHELD = 'No size is recommended for this item.';
  function viewOf(c, decided) {
    const held = (size) => c.sizes.some((s) => s.size === size);
    if (decided.outcome === 'OK') return held(decided.size) ? { outcome: 'recommended', size: decided.size, recommended: true } : null;
    if (decided.outcome === 'NO_MATCH') return held(decided.closest) ? { outcome: 'closest-mismatch', size: decided.closest, recommended: false } : null;
    return { outcome: 'no-recommendation', size: null, recommended: false };
  }
  const TITLE = { recommended: 'Compared with your reference', 'closest-mismatch': 'No size matches your reference', 'no-recommendation': NO_SIZE };
  /* Find Fit's headings when nothing is compared, by why (data-verdict):
       unsupported      no checked garment measurements for this item
       body-only        only the body each size is cut for
       methods          measured in ways that can't be matched to the
                        reference, or not said how
       needs-reference  nothing saved to compare with */
  /* a body-size chart, in the same words wherever it can't be compared */
  const BODY_ONLY_LEAD = 'This chart measures the body, not the finished garment.';
  const BODY_ONLY_REST = 'Fynd cannot directly compare these measurements with your reference garment. No size recommendation is available from this chart alone.';
  const HEADING = {
    unsupported: 'Fynd can’t compare this item yet',
    'body-only': BODY_ONLY_LEAD,
    methods: 'These measurements can’t be matched to your reference',
    'needs-reference': 'Add a garment that fits to compare',
    'needs-measurements': 'Fynd needs this garment’s measurements',
    'too-few': 'Too few measurements in common to compare',
    'no-recommendation': NO_SIZE
  };
  /* the engine's insufficient reasons (compare(): missing[0].code) */
  const INSUFFICIENT = {
    'no-record': 'unsupported',
    'category-not-covered': 'unsupported',
    'unverified-data': 'unsupported',
    'crowdsourced-data': 'unsupported',
    'body-chart-only': 'body-only',
    'nothing-comparable': 'methods',
    'too-few-dimensions': 'too-few',
    'no-reference': 'needs-reference',
    'no-reference-measurements': 'needs-reference'
  };
  /* where the shopper's own profile can change the answer */
  const ACTIONABLE = { methods: true, 'needs-reference': true, 'needs-measurements': true, 'too-few': true };
  const GIRTH = { chestWidth: true, shoulderWidth: true };

  /* The engine's signed difference, to a tenth: "+0.5 in", "−1.0 in"
     (a true minus sign), and "0.0 in" with no sign when it rounds to
     nothing. */
  function signed(v, unit) {
    if (typeof v !== 'number' || !Number.isFinite(v)) return '—';
    const tenth = Math.round(v * 10) / 10;
    if (tenth === 0) return `0.0 ${unit}`;
    return `${tenth > 0 ? '+' : '\u2212'}${Math.abs(tenth).toFixed(1)} ${unit}`;
  }
  /* what one compared difference measures: a chest taken around the
     body is a circumference, not a width (twice as far for the same cut) */
  const nameOf = (d, x) => (d === 'chestWidth' && x.measurement && x.measurement.method === 'garment-circumference' ? 'chest circumference' : DIM_NAME[d]);
  /* the engine's words for one difference, without its dimension name */
  const meaning = (x) => (typeof x.words === 'string' ? x.words.replace(/^[^:]+: /, '') : '');

  /* the reference, as the shopper knows it: its brand and the size on
     its label, and where its measurements came from */
  function referenceWords(ref) {
    if (ref.source === 'product' && ref.product) return `${ref.product.brand} ${ref.product.name}, size ${ref.size || '—'} (${originWords(originOf(ref.measurements), 'reference')})`;
    const named = [ref.brand, ref.size].filter(Boolean).join(' ');
    return `${named || 'Your reference garment'} (measured at home)`;
  }

  /* the engine's trade-offs that can be drawn whole — a known dimension,
     its words and its signed difference; the box shows only when one is */
  const shownTradeoffs = (c) => (Array.isArray(c.tradeoffs) ? c.tradeoffs : [])
    .filter((t) => t && DIM_LABEL[t.dim] && typeof t.words === 'string' && typeof t.difference === 'number');

  /* Each measurement of that size further from the reference than the
     engine treats as similar, with the tolerance it used — the scoring's
     working values, said to be no more than that. */
  function tradeoffList(c, size, recommended) {
    const box = el('div', 'fit-compare-tradeoffs');
    box.append(el('p', 'fit-compare-tradeoffs-title', recommended ? `Where size ${size} still differs` : `Why size ${size} isn’t recommended`));
    const ul = el('ul');
    shownTradeoffs(c).forEach((t) => {
      const li = el('li', null, `${t.words} — Fynd treats up to ${measure(t.tolerance, c.unit)} as similar`);
      li.dataset.dim = t.dim;
      li.dataset.difference = String(t.difference);
      ul.append(li);
    });
    box.append(ul);
    box.append(el('p', 'fit-compare-tradeoffs-note', '“Similar” uses Fynd’s working tolerances, not tested fit limits.'));
    return box;
  }

  /* Each measurement, set beside the reference garment's, as garments laid
     flat — never as a body, a fit, or how the size will feel. For each
     compared measurement: the two values on one scale, the signed
     difference, which way it goes (the server's own `direction`, never
     read from its words) and whether it is within the working tolerance
     the scoring uses. For each one not compared: the decision's own
     reason, in its words. Above them, a flat-garment drawing marks which
     measurements were compared. */
  const DIRECTION_WORDS = { girth: { less: 'Narrower', same: 'The same', more: 'Wider' }, length: { less: 'Shorter', same: 'The same', more: 'Longer' } };
  const DIM_ORDER = ['chestWidth', 'bodyLength', 'shoulderWidth', 'sleeveLength'];
  function garmentComparison(c, compared, row, size, decided) {
    const fig = el('figure', 'ff-garment');
    const statusOf = Object.fromEntries(decided.dimensions.map((x) => [x.dim, x]));
    fig.append(garmentDrawing(compared, statusOf));
    const list = el('ul', 'ff-scale');
    list.setAttribute('aria-label', `Size ${size} beside your reference garment, measurement by measurement`);
    compared.forEach((d) => {
      const x = row.dimensions[d];
      const direction = ['less', 'same', 'more'].includes(x.direction) ? x.direction : null;
      if (!direction) return;
      const li = el('li', 'ff-scale-row');
      li.dataset.dim = d;
      li.dataset.direction = direction;
      li.dataset.similar = String(x.withinTolerance === true);
      li.append(el('span', 'ff-scale-name', nameOf(d, x).replace(/^./, (ch) => ch.toUpperCase())));
      const bars = el('span', 'ff-bars');
      const top = Math.max(x.reference, x.candidate);
      [['Your garment', x.reference, 'ff-bar--reference'], [`Size ${size}`, x.candidate, 'ff-bar--candidate']].forEach(([label, v, cls]) => {
        const line = el('span', 'ff-bar-line');
        const bar = el('span', `ff-bar ${cls}`);
        bar.style.width = `${top > 0 ? Math.max(4, Math.round((v / top) * 100)) : 0}%`;
        line.append(el('span', 'ff-bar-label', label), el('span', 'ff-bar-track'), el('span', 'ff-bar-value', measure(v, c.unit)));
        line.querySelector('.ff-bar-track').append(bar);
        bars.append(line);
      });
      const words = DIRECTION_WORDS[GIRTH[d] ? 'girth' : 'length'][direction];
      const diff = el('span', 'ff-diff', `${words}: ${signed(x.difference, c.unit)}${x.estimated ? ' (estimated)' : ''}`);
      bars.append(diff);
      if (x.withinTolerance === true) bars.append(el('span', 'ff-similar', 'Within Fynd’s working tolerance'));
      li.append(bars);
      list.append(li);
    });
    DIM_ORDER.filter((d) => !compared.includes(d) && statusOf[d]).forEach((d) => {
      const li = el('li', 'ff-scale-skip');
      li.dataset.dim = d;
      li.dataset.status = statusOf[d].status;
      li.append(el('span', 'ff-scale-name', DIM_LABEL[d]), el('span', 'ff-skip-why', typeof statusOf[d].message === 'string' ? statusOf[d].message : 'Not compared.'));
      list.append(li);
    });
    fig.append(list);
    fig.append(el('figcaption', 'ff-garment-caption', 'Garment measurements laid flat: how this size differs from your garment, not how either fits your body. Matching measurements don’t guarantee the same fit — fabric, stretch and cut aren’t measured.'));
    return fig;
  }

  /* a top laid flat, with where each measurement is taken: drawn solid
     where it was compared, dashed where it wasn't — a diagram of the
     measurements, never of a body */
  const SVG = 'http://www.w3.org/2000/svg';
  const LINES = {
    chestWidth: [62, 92, 158, 92],
    bodyLength: [128, 44, 128, 214],
    shoulderWidth: [70, 50, 150, 50],
    sleeveLength: [150, 50, 206, 132]
  };
  function garmentDrawing(compared, statusOf) {
    const svg = doc.createElementNS(SVG, 'svg');
    svg.setAttribute('viewBox', '0 0 220 230');
    svg.setAttribute('class', 'ff-garment-drawing');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    const shape = doc.createElementNS(SVG, 'path');
    shape.setAttribute('d', 'M70 50 L94 40 Q110 52 126 40 L150 50 L210 128 L190 142 L158 104 L158 214 L62 214 L62 104 L30 142 L10 128 Z');
    shape.setAttribute('class', 'ff-garment-shape');
    svg.append(shape);
    DIM_ORDER.forEach((d) => {
      const [x1, y1, x2, y2] = LINES[d];
      const line = doc.createElementNS(SVG, 'line');
      [['x1', x1], ['y1', y1], ['x2', x2], ['y2', y2]].forEach(([k, v]) => line.setAttribute(k, String(v)));
      const shown = compared.includes(d);
      line.setAttribute('class', `ff-garment-line ${shown ? 'is-compared' : 'is-not-compared'}`);
      line.setAttribute('data-dim', d);
      line.setAttribute('data-status', shown ? 'compared' : (statusOf[d] ? statusOf[d].status : 'missing'));
      svg.append(line);
    });
    return svg;
  }

  /* Where a side's measurements came from, as each one's record says
     (sizingSchema.measurementOf: source.origin) — never assumed from the
     brand: "official-published" (the brand's own table),
     "physical-measurement" (someone measured the garment, as the record
     names), or none known. */
  function originOf(measurements) {
    const all = Object.values(measurements && typeof measurements === 'object' ? measurements : {})
      .map((m) => m && m.source && m.source.origin).filter(Boolean);
    return all.length && all.every((o) => o === all[0]) ? all[0] : null;
  }
  function originWords(origin, side) {
    if (origin === 'official-published') return side === 'reference' ? 'published measurements' : 'published finished-garment measurements';
    if (origin === 'physical-measurement') return side === 'reference' ? 'measured from the garment' : 'finished-garment measurements taken from the garment itself';
    return side === 'reference' ? 'its recorded measurements' : 'recorded finished-garment measurements';
  }
  /* where the numbers came from, and how far each side is checked */
  function sources(c, size) {
    const row = c.sizes.find((s) => s.size === size);
    const origin = originOf(row ? Object.fromEntries(Object.entries(row.dimensions).map(([d, x]) => [d, x && x.measurement])) : null);
    const brand = c.product && typeof c.product.brand === 'string' ? c.product.brand : null;
    /* an item entered by hand: the shopper's numbers, from its chart — never called checked */
    if (c.dataStatus === 'shopper-entered') {
      const ref = c.reference.source === 'product'
        ? `your reference’s ${originWords(originOf(c.reference.measurements), 'reference')}${c.reference.product && c.reference.product.brand ? ` (${c.reference.product.brand})` : ''}`
        : 'the measurements you took of your garment at home';
      const item = c.enteredFrom === 'fynd-record'
        ? `${brand ? `${brand}’s` : 'the brand’s'} published measurements, from Fynd’s own copy of the product page, which you confirmed match its size chart — not verified by Fynd`
        : c.enteredFrom === 'page'
          ? 'the measurements read from the product page and confirmed by you, which Fynd hasn’t checked'
          : 'the measurements you entered from this item’s chart, which Fynd hasn’t checked';
      return el('p', 'ff-sources', `Sources: ${item}; ${ref}.`);
    }
    const item = `${brand ? `${brand}’s` : 'This item’s'} ${originWords(origin, 'item')} for this item`;
    const checked = c.dataStatus !== 'verified' ? 'not yet checked'
      : origin === 'official-published' ? 'checked against the brand’s page' : 'checked against its sources';
    const ref = c.reference.source === 'product'
      ? `your reference’s ${originWords(originOf(c.reference.measurements), 'reference')}${c.reference.product && c.reference.product.brand ? ` (${c.reference.product.brand})` : ''}`
      : 'the measurements you took of your reference at home';
    return el('p', 'ff-sources', `Sources: ${item}, ${checked}; ${ref}.`);
  }

  /* Find Fit's compact provenance label, from the comparison's own data
     status — never upgraded by the caller. Only a record the server calls
     verified (an approved source audit) is said to be Fynd-reviewed; a
     chart the shopper pasted is said to be theirs only when the server
     also has its numbers as the shopper's own (enteredFrom 'shopper'). */
  function basisOf(c, basis) {
    /* both sides approved records: the exact product owned (reference source 'product', which the
       server sets beside an item only from a verified record) and the item's own */
    if (c.dataStatus === 'verified' && c.reference && c.reference.source === 'product') return { id: 'verified-garments', words: 'Based on verified garment measurements' };
    if (c.dataStatus === 'verified') return { id: 'reviewed-record', words: 'Fynd-reviewed garment measurements' };
    if (c.dataStatus === 'shopper-entered' && c.enteredFrom === 'shopper') {
      return basis === 'paste'
        ? { id: 'shopper-paste', words: 'Based on your pasted chart — shopper-provided chart, not independently verified' }
        : { id: 'shopper-entered', words: 'Based on measurements you entered — not independently verified' };
    }
    if (c.dataStatus === 'shopper-entered' && c.enteredFrom === 'page') return { id: 'page-confirmed', words: 'Based on the product page’s chart, confirmed by you — not verified by Fynd' };
    return { id: 'unverified', words: 'Not verified by Fynd' };
  }
  /* the reference, short, as the shopper knows it */
  function referenceShort(ref) {
    if (ref.source === 'product' && ref.product && ref.product.brand) return `your ${ref.product.brand} ${ref.product.name || 'garment'}`.trim();
    const named = [ref.brand, ref.size].filter(Boolean).join(' ');
    return named ? `your ${named}` : 'your reference garment';
  }
  /* One plain sentence for a recommended size, from the engine's own
     figures: which garment it was set beside, and its chest difference
     (the measurement every comparison has) — nothing else said of fit. */
  function explanation(c, row, compared) {
    const head = `Closest to ${referenceShort(c.reference)}.`;
    const chest = compared.includes('chestWidth') ? row.dimensions.chestWidth : null;
    if (!chest) return head;
    const name = nameOf('chestWidth', chest).replace(/^./, (ch) => ch.toUpperCase());
    const shown = signed(chest.difference, c.unit);
    /* an estimate (the engine converted one side's method) is said to be one, here as in the breakdown */
    const est = chest.estimated ? ' (estimated)' : '';
    return `${head} ${name} ${/^0\.0 /.test(shown) ? `matches to within 0.1 ${c.unit}${est}` : `differs by ${shown}${est}`}.`;
  }
  /* how a measurement was taken, in the hand-entry form's own words (assets/fit-candidate.js) */
  function methodWords(d, x) {
    const id = x && x.measurement && typeof x.measurement.method === 'string' ? x.measurement.method : null;
    const C = global.FitCandidate;
    const list = id && C && C.METHODS && Array.isArray(C.METHODS[d]) ? C.METHODS[d] : [];
    const m = list.find((k) => k.id === id && k.id !== 'not-stated');
    return m ? m.label : null;
  }
  /* The calculation, dimension by dimension: only those the engine
     compared for this size, each side's value, the signed difference
     (this size minus the reference), all the engine's own figures. */
  function breakdown(c, compared, row, size) {
    const box = el('div', 'ff-breakdown');
    const unitWord = c.unit === 'in' ? 'inches' : 'centimetres';
    const estimated = compared.filter((d) => row.dimensions[d].estimated).length;
    box.append(el('p', 'ff-breakdown-count', `${compared.length} measurement${compared.length === 1 ? '' : 's'} compared, in ${unitWord}: ${estimated
      ? `${estimated} estimated by the engine from a different measuring method, the rest measured the same way on both garments`
      : 'each measured the same way on both garments'}.`));
    const table = el('table', 'fit-compare-table ff-breakdown-table');
    const head = el('tr');
    const labels = ['Your garment', `Size ${size}`, 'Difference'];
    ['Measurement', ...labels].forEach((h) => { const th = el('th', null, h); th.scope = 'col'; head.append(th); });
    const thead = el('thead');
    thead.append(head);
    const tbody = el('tbody');
    compared.forEach((d) => {
      const x = row.dimensions[d];
      const tr = el('tr');
      tr.dataset.dim = d;
      const th = el('th', null, nameOf(d, x).replace(/^./, (ch) => ch.toUpperCase()));
      th.scope = 'row';
      const how = methodWords(d, x);
      if (how) th.append(el('span', 'ff-breakdown-method', how));
      const cells = [measure(x.reference, c.unit), measure(x.candidate, c.unit), `${signed(x.difference, c.unit)}${x.estimated ? ' (estimated)' : ''}`]
        .map((t, i) => { const td = el('td', null, t); td.dataset.label = labels[i]; return td; });
      cells[2].dataset.difference = String(x.difference);
      tr.append(th, ...cells);
      tbody.append(tr);
    });
    table.append(thead, tbody);
    const wrap = el('div', 'size-chart-scroll');
    wrap.append(table);
    box.append(wrap);
    return box;
  }

  /* A size the engine recommends, or — when every measurement compared
     misses its tolerance — the closest one, said not to be a
     recommendation. Either way: the reference, how that size differs,
     each measurement it misses (c.tradeoffs), and its signed
     differences folded away. */
  function recommendation(c, verdict, view, decided, basis, methodsNote) {
    const recommended = view.recommended;
    const size = view.size;
    const row = (c.sizes || []).find((s) => s.size === size);
    const compared = row ? c.dimensionsCompared.filter((d) => DIM_LABEL[d] && row.dimensions[d] && row.dimensions[d].compared && typeof row.dimensions[d].difference === 'number') : [];
    const nodes = [];
    if (recommended) {
      const pick = el('p', 'fit-compare-recommended');
      /* on Find Fit, a size that rests on approved records on both sides says so; any other is only recommended */
      const both = verdict && basisOf(c, basis).id === 'verified-garments';
      if (both) nodes.push(el('p', 'ff-verified-tag', 'Verified Fit Match'));
      pick.append(doc.createTextNode(both ? 'Verified Recommended Size: ' : 'Recommended size: '), el('strong', null, size));
      nodes.push(pick);
      /* on Find Fit, the engine's own reliability beside the size it recommends — said only with a recommendation */
      if (verdict && typeof c.reliability === 'string' && c.reliability) {
        const conf = el('p', 'ff-confidence ff-fold', `Reliability: ${c.reliability}`);
        conf.dataset.level = c.reliability;
        nodes.push(conf);
      }
    } else if (view.candidate) {
      /* the one size entered: it didn't meet the criteria — no "closest" */
      const pick = el('p', 'fit-compare-mismatch');
      pick.append(doc.createTextNode('Size '), el('strong', null, size), doc.createTextNode(' doesn’t meet the comparison criteria — not recommended'));
      nodes.push(pick);
    } else {
      const pick = el('p', 'fit-compare-closest');
      pick.append(doc.createTextNode('Closest size: '), el('strong', null, size), doc.createTextNode(' — not a recommendation'));
      nodes.push(pick);
    }
    /* Find Fit's default view: the size, one sentence from the engine's own
       figures, and where the numbers came from; everything else is folded
       beneath "How Fynd calculated this" (focus(): the ff-fold nodes) */
    if (verdict) {
      /* the size's signed differences, in view: chest, length, shoulders and sleeves as the engine
         compared them (its own figures, this size minus your garment) — the sentence above them
         then only says which garment it was set beside */
      const shortList = recommended ? ['chestWidth', 'bodyLength', 'shoulderWidth', 'sleeveLength'].filter((d) => compared.includes(d)) : [];
      if (recommended && compared.length) nodes.push(el('p', 'ff-explain', shortList.length ? `Closest to ${referenceShort(c.reference)}.` : explanation(c, row, compared)));
      if (shortList.length) {
        const ul = el('ul', 'ff-diffs');
        ul.setAttribute('aria-label', `Size ${size} minus your garment, in ${c.unit === 'in' ? 'inches' : 'centimetres'}`);
        shortList.forEach((d) => {
          const x = row.dimensions[d];
          const li = el('li');
          li.dataset.dim = d;
          li.dataset.difference = String(x.difference);
          li.append(el('span', 'ff-diffs-name', d === 'bodyLength' ? 'Length' : DIM_LABEL[d]), el('span', 'ff-diffs-value', `${signed(x.difference, c.unit)}${x.estimated ? ' (estimated)' : ''}`));
          ul.append(li);
        });
        nodes.push(ul);
      }
      const b = basisOf(c, basis);
      const label = el('p', 'ff-basis', b.words);
      label.dataset.basis = b.id;
      nodes.push(label);
      /* how the item's chart is measured was the shopper's own answer (Find Fit's method rows): said under the basis */
      if (methodsNote) { const m = el('p', 'ff-basis ff-basis-methods', methodsNote); m.dataset.basis = 'shopper-methods'; nodes.push(m); }
      if (compared.length) nodes.push(breakdown(c, compared, row, size));
    }
    nodes.push(el('p', `fit-compare-reference${verdict ? ' ff-fold' : ''}`, `Compared with: ${referenceWords(c.reference)}.`));
    /* a size Fynd recommends says why in the comparison's words; one it
       doesn't, in the decision's own, from its reason codes */
    /* never the engine's own summary for a size not recommended: it may name the size the decision didn't give */
    (recommended ? [c.summary] : decided.messages.length ? decided.messages : [WITHHELD]).forEach((t) => nodes.push(el('p', recommended ? (verdict ? 'fit-compare-summary ff-fold' : null) : 'fit-compare-why', t)));
    if (shownTradeoffs(c).length) {
      const list = tradeoffList(c, size, recommended);
      /* a recommended size's remaining differences are detail; why a size isn't recommended stays in view */
      if (verdict && recommended) list.classList.add('ff-fold');
      nodes.push(list);
    }
    if (compared.length) {
      nodes.push(el('p', 'fit-compare-differs', `Size ${size} against your reference: ${compared.map((d) => `${nameOf(d, row.dimensions[d])} ${meaning(row.dimensions[d])}`).join(', ')}.`));
      if (verdict) { const fig = garmentComparison(c, compared, row, size, decided); fig.classList.add('ff-fold'); nodes.push(fig); }
      const box = el('details', 'size-chart-details fit-compare-differences');
      box.append(el('summary', null, verdict ? 'What each difference means' : 'Measurement differences'));
      box.append(el('p', 'fit-compare-size-note', `Size ${size} minus your reference, in ${c.unit}: positive is larger, negative is smaller.`));
      const table = el('table', 'fit-compare-table');
      const head = el('tr');
      ['Measurement', 'Difference', 'Means'].forEach((h) => { const th = el('th', null, h); th.scope = 'col'; head.append(th); });
      const thead = el('thead');
      thead.append(head);
      const tbody = el('tbody');
      compared.forEach((d) => {
        const x = row.dimensions[d];
        const tr = el('tr');
        const th = el('th', null, nameOf(d, x).replace(/^./, (ch) => ch.toUpperCase()));
        th.scope = 'row';
        const diff = el('td', null, signed(x.difference, c.unit));
        diff.dataset.label = 'Difference';
        diff.dataset.difference = String(x.difference);
        const means = el('td', null, x.estimated ? `${meaning(x)} (estimated)` : meaning(x));
        means.dataset.label = 'Means';
        tr.dataset.dim = d;
        tr.append(th, diff, means);
        tbody.append(tr);
      });
      table.append(thead, tbody);
      const wrap = el('div', 'size-chart-scroll');
      wrap.append(table);
      box.append(wrap);
      nodes.push(box);
    }
    if (verdict) nodes.push(sources(c, size));
    return nodes;
  }

  /* The chosen size beside the reference: for each dimension the
     engine compared, the reference's value, this size's and the
     difference — the engine's own figures, in the comparison's unit,
     nothing worked out here. A dimension it couldn't compare says why,
     and shows no difference. */
  function focus(compare, size) {
    const d = drawn.get(compare);
    if (!d) return;
    const nodes = [];
    if (size) {
      const row = (d.comparison.sizes || []).find((s) => s.size === size);
      const unit = d.comparison.unit;
      const box = el('div', 'fit-compare-size');
      box.append(el('p', 'fit-compare-size-title', `Size ${size} beside your reference`));
      if (row) {
        const table = el('table', 'fit-compare-table');
        const head = el('tr');
        ['', 'Yours', `Size ${size}`, 'Difference'].forEach((h) => { const th = el('th', null, h); th.scope = 'col'; head.append(th); });
        const thead = el('thead');
        thead.append(head);
        const tbody = el('tbody');
        const notes = [];
        const labels = ['Yours', `Size ${size}`, 'Difference'];
        Object.keys(DIM_LABEL).filter((k) => row.dimensions[k]).forEach((k) => {
          const x = row.dimensions[k];
          const tr = el('tr');
          const th = el('th', null, DIM_LABEL[k]);
          th.scope = 'row';
          if (x.compared) {
            tr.append(th, el('td', null, measure(x.reference, unit)), el('td', null, measure(x.candidate, unit)), el('td', null, meaning(x)));
            if (x.estimated) notes.push(`${DIM_LABEL[k]}: yours is ${x.estimated}, estimated.`);
          } else {
            tr.classList.add('is-skipped');
            /* why is said once, in the engine's caveat under the table */
            tr.append(th, el('td', null, '—'), el('td', null, measure(x.candidate, unit)), el('td', null, 'Not compared'));
          }
          tbody.append(tr);
        });
        /* each value says what it is, for a phone, where the table reads as a list */
        tbody.querySelectorAll('tr').forEach((tr) => tr.querySelectorAll('td').forEach((td, i) => { td.dataset.label = labels[i]; }));
        table.append(thead, tbody);
        const wrap = el('div', 'size-chart-scroll');
        wrap.append(table);
        box.append(wrap);
        notes.forEach((t) => box.append(el('p', 'fit-compare-size-note', t)));
        if (row.unranked) box.append(el('p', null, row.unranked));
      } else {
        box.append(el('p', null, `Fynd has no garment measurements for size ${size} to set beside your reference.`));
      }
      nodes.push(box);
    }
    /* the summary (and, when recommended, the size and its differences),
       then the size being considered, then the caveats */
    const rest = d.verdict ? [limits(d.rest)] : d.rest.map((t) => el('p', null, t));
    if (d.verdict) {
      /* Find Fit: the size, its confidence and each measurement first; the
         sentence restating them, the table of differences, the sources and
         the limits folded beneath — all still there, nothing reworded */
      const FOLD = ['ff-breakdown', 'ff-fold', 'fit-compare-differs', 'fit-compare-differences', 'ff-sources'];
      const folded = (n) => n.classList && FOLD.some((k) => n.classList.contains(k));
      const how = el('details', 'ff-how');
      how.append(el('summary', null, 'How Fynd calculated this'), ...d.lead.filter(folded), ...rest);
      put(compare, [], [...d.lead.filter((n) => !folded(n)), ...nodes, how, ...d.extra], d.title || TITLE[d.outcome], d.verdict);
      return;
    }
    put(compare, [], [...d.lead, ...nodes, ...rest, ...d.extra], 'Compared with your reference', d.verdict);
  }

  /* the caveats, as a list a shopper can scan */
  function limits(lines) {
    const box = el('div', 'ff-limits');
    box.append(el('p', 'ff-limits-title', 'Limits of this comparison'));
    const ul = el('ul');
    lines.forEach((t) => ul.append(el('li', null, t)));
    box.append(ul);
    return box;
  }

  function safeLinkLocal(href, text) {
    const a = el('a', 'guide-link', text);
    a.href = href;
    return a;
  }

  function put(compare, lines, extra, title, verdict) {
    compare.replaceChildren(el('h3', 'fit-compare-title', title || 'Your fit profile'), ...lines.map((t) => el('p', null, t)), ...(extra || []));
    if (verdict) compare.dataset.verdict = verdict; else delete compare.dataset.verdict;
    compare.hidden = false;
  }

  /* ---------- a body-size estimate (POST ?estimate=1) ----------
     For a garment kept by the size on its label. Everything comes from the server's answer: its
     eligibility (estimate), its decision and the recommendation held to it. A size is drawn only
     when the server says the estimate was eligible, its decision is OK, its result type is a
     body estimate and its recommendation leads with that same size; the card says it is an
     estimate from the owned product's body-size chart, its confidence, the chest range used and
     the engine's own reason and caveats — never a garment comparison, never "verified". Anything
     else draws no size at all: one plain sentence, and the server's own reason when it gave one.
     Returns what it drew: 'estimate', 'unavailable' or 'error'. */
  const UNAVAILABLE = 'No automatic size match yet';
  const num = (v) => String(Math.round(v * 100) / 100);
  function storeLink(href) {
    if (typeof href !== 'string' || !/^https:\/\/[^\s"'<>]+$/i.test(href)) return null;
    const p = el('p', 'ff-store');
    const a = el('a', 'guide-link', 'View on store');
    a.href = href;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    p.append(a);
    return p;
  }
  function showEstimate(got, compare, ctx) {
    const o = ctx || {};
    drawn.delete(compare);
    const store = storeLink(o.storeUrl);
    const done = (nodes, verdict) => {
      compare.replaceChildren(...nodes.filter(Boolean));
      compare.dataset.verdict = verdict;
      compare.hidden = false;
    };
    /* the request itself failed: no answer about the item at all */
    if (got && !got.ok && (!got.status || got.status === 429 || got.status >= 500)) {
      const said = got.data && typeof got.data.error === 'string' ? got.data.error : 'Fynd couldn’t reach its sizing service just now. Press Compare sizes to try again.';
      done([el('h3', 'fit-compare-title', 'The size check didn’t go through'), el('p', null, said)], 'error');
      return 'error';
    }
    const data = got && got.ok && got.data && typeof got.data === 'object' ? got.data : null;
    const raw = data && data.decision;
    const decided = decisionOf(raw);
    const est = data && data.estimate && typeof data.estimate === 'object' ? data.estimate : null;
    const rec = data && data.recommendation && typeof data.recommendation === 'object' ? data.recommendation : null;
    const ok = Boolean(est && est.eligible === true && decided && decided.outcome === 'OK' && data.resultType === 'body-estimate'
      && rec && rec.leading === decided.size);
    /* one short neutral line, then — when the caller knows it — one plain sentence saying why
       (ctx.why, find-fit-manual.js whyNoSize: from the server's own decision or reasons and what the
       item is), and the item's own store page: no size, no closest size, no reason that reads as a
       measuring task */
    if (!ok) {
      const why = typeof o.why === 'string' && o.why ? el('p', 'ff-unavailable-why', o.why) : null;
      /* ctx.tip: how the item's published chart can be read by hand (find-fit-manual.js TIPS) — help
         beneath the reason, never part of it and never a fit */
      const tip = typeof o.tip === 'string' && o.tip ? el('p', 'ff-unavailable-tip', o.tip) : null;
      /* ctx.detail: why these two charts give no preliminary estimate either (the server's own words) */
      const detail = typeof o.detail === 'string' && o.detail && o.detail !== o.why ? el('p', 'ff-unavailable-detail', o.detail) : null;
      /* ctx.methodsNote: how the item's chart is measured was the shopper's own answer — said so */
      const methods = typeof o.methodsNote === 'string' && o.methodsNote ? el('p', 'ff-basis ff-basis-methods', o.methodsNote) : null;
      if (methods) methods.dataset.basis = 'shopper-methods';
      /* ctx.title: what the item's own guide can still be used for, where the caller knows (chartsDiffer) */
      done([el('h3', 'fit-compare-title', typeof o.title === 'string' && o.title ? o.title : UNAVAILABLE), why, detail, tip, methods, store], 'estimate-unavailable');
      return 'unavailable';
    }
    const owned = est.owned && typeof est.owned === 'object' ? est.owned : (o.owned || {});
    const brand = typeof owned.brand === 'string' ? owned.brand : 'your garment’s brand';
    const ownedSize = typeof owned.size === 'string' ? owned.size : '';
    const title = el('h3', 'fit-compare-title ff-estimate-title');
    title.append(doc.createTextNode('Estimated size: '), el('strong', null, decided.size));
    /* said to be an estimate before anything else: never a garment comparison */
    const tag = el('p', 'ff-estimate-tag', 'Estimate');
    const basis = el('p', 'ff-basis', `Estimated from ${brand} Size ${ownedSize} body-size chart`);
    basis.dataset.basis = 'body-estimate';
    const level = typeof raw.confidence === 'string' ? raw.confidence : 'low';
    const conf = el('p', 'ff-confidence', `${level.replace(/^./, (ch) => ch.toUpperCase())} confidence`);
    conf.dataset.level = level;
    const body = rec.evidence && rec.evidence.body;
    const units = rec.evidence && (rec.evidence.units === 'in' || rec.evidence.units === 'cm') ? rec.evidence.units : null;
    const range = body && typeof body.lo === 'number' && typeof body.hi === 'number' && units
      ? el('p', 'ff-estimate-range', `Chest range used: ${num(body.lo)}–${num(body.hi)} ${units}, the body chest ${brand}’s chart gives size ${ownedSize}.`) : null;
    const reason = Array.isArray(rec.reasons) && typeof rec.reasons[0] === 'string' ? el('p', 'ff-explain', rec.reasons[0]) : null;
    const altSize = typeof raw.alternative === 'string' ? raw.alternative : null;
    const alt = altSize && rec.alternative && rec.alternative.size === altSize
      ? el('p', 'ff-estimate-alt', `Also possible: ${altSize}${typeof rec.alternative.why === 'string' ? ` — ${rec.alternative.why}` : ''}.`) : null;
    const kind = el('p', 'ff-estimate-kind', 'An estimate from body-size charts: not a comparison of garment measurements, and not a promise of fit.');
    const caveats = Array.isArray(rec.caveats) ? rec.caveats.filter((t) => typeof t === 'string') : [];
    let limitsBox = null;
    if (caveats.length) {
      limitsBox = el('details', 'ff-limits ff-estimate-limits');
      limitsBox.append(el('summary', null, 'Limits of this estimate'));
      const ul = el('ul');
      caveats.forEach((t) => ul.append(el('li', null, t)));
      limitsBox.append(ul);
    }
    done([tag, title, basis, conf, range, reason, alt, kind, limitsBox, store], 'estimate');
    return 'estimate';
  }

  /* ---------- a preliminary estimate (`preliminary`, api/_sizing/preliminary.js) ----------
     What store charts nobody has checked say, when there is no verified answer. Drawn only from an
     answer that calls itself UNVERIFIED_PRELIMINARY; never called recommended, a match with the
     shopper or verified. The size leads ("Best Chart Match"), with one sentence saying what the charts
     show and one badge saying where they come from. What kind of charts they are, how they were
     measured, the limits, that Fynd hasn't reviewed them and the charts themselves, linked, wait in
     one closed "Details & limitations" at the foot. Every size, figure,
     class and sentence about fit is the server's: nothing is worked out here. ctx.check(size) asks
     the server for one size's figures and resolves to { check } or { error }.
     The garment owned and the item being the very same record (their ids, never a name) is no match
     to announce: the card says it is the same product, and compares only its other sizes.
     ctx.chart: the item's own chart answer, as its lookup gave it. Where body charts were compared and
     that answer also holds the item's finished-garment chart, the chart is shown under the result
     (garmentView): information about the item, never part of the match.
     Returns 'preliminary', or null when the answer gives no size and no nearest one (or doesn't
     hold together), so the caller shows its own "no size" state instead. */
  const PRELIMINARY = 'UNVERIFIED_PRELIMINARY';
  const text = (v) => (typeof v === 'string' && v ? v : null);
  const strings = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x) : []);
  const listed = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
  /* whether the server set one size's figures beside the garment: what folds the item's full chart
     away (find-fit-manual.js). An answer alone, or a chart alone, is not one */
  const hasBreakdown = (p) => Boolean(p && p.sizeCheck && p.sizeCheck.status === 'compared' && Array.isArray(p.sizeCheck.rows) && p.sizeCheck.rows.length);
  function showPreliminary(p, compare, ctx) {
    const o = ctx || {};
    if (!p || typeof p !== 'object' || p.verificationStatus !== PRELIMINARY || !text(p.label) || !text(p.disclaimer)) return null;
    const sizes = strings(p.sizes);
    const estimate = p.status === 'estimate' && sizes.includes(p.estimatedSize) && text(p.summary);
    const noMatch = p.status === 'no-match' && p.estimatedSize === null && sizes.includes(p.closest);
    if (!estimate && !noMatch) return null;
    drawn.delete(compare);
    const own = ownSize(p, sizes);
    const title = el('h3', 'fit-compare-title ff-prelim-title');
    const nodes = [title];
    if (own) title.setAttribute('aria-live', 'polite');
    else {
      /* a real space between the two, each on its own line: one heading, read as one */
      if (estimate) title.append(el('span', 'ff-hero-label', byPreference(p) ? 'Chart Match for the Fit You Like' : 'Best Chart Match'), doc.createTextNode(' '), el('strong', 'ff-hero-size', `Size ${p.estimatedSize}`));
      else title.append(doc.createTextNode('Preliminary check: no size fits like yours'));
      (estimate ? [explanationOf(p)] : (Array.isArray(p.reasons) ? p.reasons : []).map((r) => r && text(r.message)).filter(Boolean)).forEach((t) => nodes.push(el('p', 'ff-explain', t)));
      const alt = estimate && sizes.includes(p.alternative) ? p.alternative : null;
      if (alt) nodes.push(el('p', 'ff-estimate-alt', `Also possible: ${alt}.`));
    }
    const view = garmentView(p, o.chart, estimate && !own ? p.estimatedSize : null);
    const details = prelimDetails(p, view);
    nodes.push(prelimBadge(p));
    if (view) nodes.push(view.section);
    nodes.push(sizePicker(p, sizes, o.check, own, title, details.sized, view));
    if (view) nodes.push(view.body);
    nodes.push(details.box);
    compare.replaceChildren(...nodes);
    compare.dataset.verdict = own ? 'preliminary-same-product' : estimate ? 'preliminary' : 'preliminary-no-match';
    compare.hidden = false;
    return 'preliminary';
  }
  /* ---------- the item's own clothes, under a body-chart result ----------
     Two body charts say which size is meant for the same body; the item's finished-garment chart says
     what its clothes measure. Where the item publishes one it is shown whole, right under the result:
     the existing renderer's own table (SizeChart.render), every size and value as published. It is read
     here only to be drawn: no figure in it reaches the match, a range or a difference. Only the very
     record the server compared (its id, never a name), and only Fynd's record of that product, never a
     general guide. The body figures behind the match wait in a disclosure of their own, so the two kinds
     are never one table. Null when the item has no such chart: the result is then drawn as before. */
  function garmentView(p, chart, best) {
    if (p.comparisonType !== 'body-to-body-chart' || !chart || chart.from !== 'fynd-record' || !p.target || !text(p.target.id) || chart.productId !== p.target.id) return null;
    const usable = (c) => Boolean(c && c.measures === 'finished-garment' && c.origin === 'fynd-record' && Array.isArray(c.columns) && Array.isArray(c.rows)
      && c.rows.some((r) => r && Array.isArray(r.values) && r.values.some((v) => text(v))));
    const garment = (Array.isArray(chart.charts) ? chart.charts : []).find(usable);
    if (!garment) return null;
    const drawnChart = el('div');
    drawnChart.append(...global.SizeChart.render(chart, null, { linked: true, shopper: true }));
    const tableOf = (measures) => drawnChart.querySelector(`.size-chart-table[data-measures="${measures}"]`);
    const section = tableOf('finished-garment');
    const bodyChart = tableOf('body');
    /* under the result the heading says who published the chart and its unit; whether Fynd has checked it
       is said in the details (prelimDetails), with the other charts' review */
    [section, bodyChart].filter(Boolean).forEach((s) => {
      const status = s.querySelector('.size-chart-meta > span');
      if (status) { status.nextSibling.textContent = status.nextSibling.textContent.replace(/^ · /, ''); status.remove(); }
      s.querySelector('table').removeAttribute('id');
    });
    section.classList.add('ff-garment');
    /* a size chosen is said once, by the line under the buttons (note) */
    [section, bodyChart].filter(Boolean).forEach((s) => s.setAttribute('aria-live', 'off'));
    const rows = [section, bodyChart].filter(Boolean).flatMap((s) => [...s.querySelectorAll('tbody tr')]).map((tr) => {
      const th = tr.firstElementChild;
      const size = th.textContent;
      const tag = el('span', 'ff-row-tag');
      /* a real space between the two: "M Best match" */
      th.append(' ', tag);
      return { tr, size, tag };
    });
    const listed = (size) => garment.rows.some((r) => r && r.size === size);
    /* a size the shopper's saved fit moved off their own chest range is their chart match, not the best one */
    const bestWords = byPreference(p) ? 'Chart match' : 'Best match';
    const note = el('p', 'ff-size-note ff-garment-note');
    note.setAttribute('role', 'status');
    /* the size matched keeps its label whichever size is looked at; the size looked at is the row
       marked. Only that exact label: a size the chart doesn't list marks nothing */
    const mark = (size) => {
      rows.forEach((r) => {
        const words = r.size === best ? bestWords : r.size === size ? 'Selected' : '';
        r.tr.classList.toggle('is-estimated', r.size === size);
        r.tag.textContent = words;
        r.tag.hidden = !words;
      });
      const missing = !listed(size);
      note.classList.toggle('sr-only', !missing);
      note.textContent = missing ? `Size ${size} isn’t listed in this item’s finished-garment chart, so its measurements aren’t shown.` : `Size ${size} is marked in the finished-garment measurements.`;
    };
    /* the body figures are folded: a size that couldn't be checked is said in view too, until the next press */
    const failed = (words) => {
      const before = note.classList.contains('sr-only') ? '' : `${note.textContent} `;
      note.textContent = `${before}Body-size comparison: ${words}`;
      note.classList.remove('sr-only');
    };
    rows.forEach((r) => { r.tag.hidden = r.size !== best; r.tag.textContent = r.size === best ? bestWords : ''; });
    const body = el('details', 'ff-limits ff-body-chart');
    body.append(el('summary', null, 'Show body-size chart'));
    return { section, body, note, mark, failed, garment, bodyChart, source: drawnChart.querySelector('.size-chart-details') };
  }
  /* a chart's own published text, set for a sentence: "37 ¾ - 41" reads "37¾–41". Only the spacing
     and the dash change, never a number; the item's own chart below keeps the text as published */
  const inSentence = (v) => v.replace(/(\d)\s+(?=[\u00bc-\u00be\u2150-\u215e])/g, '$1').replace(/([\d\u00bc-\u00be\u2150-\u215e])\s*[-\u2013]\s*(?=\d)/g, '$1\u2013');
  /* Why this size, in one sentence of the server's own facts; its summary stands whenever a part is
     missing or the sentence wouldn't be true of this answer. */
  const explanationOf = (p) => (p.comparisonType === 'body-to-body-chart' ? bodyExplanation(p) : garmentExplanation(p)) || p.summary;
  /* the body-chest row of exactly the size matched, or null */
  const matchedChest = (p) => { const c = p.sizeCheck; return (c && c.status === 'compared' && c.size === p.estimatedSize && Array.isArray(c.rows) ? c.rows.find((r) => r && r.dim === 'chest') : null) || null; };
  /* whether a fit the shopper saved as theirs moved the size off their own chest range: the server
     says when none was given and it assumed one. Such a size is their preference, not the nearest */
  function byPreference(p) {
    const row = p.comparisonType === 'body-to-body-chart' && matchedChest(p);
    return Boolean(row && ['above', 'below'].includes(row.position) && Array.isArray(p.qualifiers) && !p.qualifiers.some((q) => q && q.code === 'fit-goal-assumed'));
  }
  /* two body-size charts: the body chest each publishes for its size, as sent for the size matched,
     so it stays true while another size is checked below. "Inside" is the server's word for the
     middle of the owned size's range falling in this size's: two ranges then do overlap. Any other
     position proves no overlap, so none is claimed */
  function bodyExplanation(p) {
    const row = matchedChest(p);
    const preferred = byPreference(p);
    if (!row || (row.position !== 'inside' && !preferred) || ![p.reference, p.target].every((s) => s && text(s.brand)) || ![p.reference.size, row.reference, row.referenceUnit, row.target, row.targetUnit].every(text)) return null;
    const mine = `${inSentence(row.reference)} ${row.referenceUnit}`;
    const its = `${inSentence(row.target)} ${row.targetUnit}`;
    const yours = `${p.reference.brand} Size ${p.reference.size}`;
    const matched = `${p.target.brand} Size ${p.estimatedSize}`;
    if (yours === matched && mine === its) return `Both charts give ${yours} the same body chest: ${mine}.`;
    /* a brand that gives one chest value per size publishes no range to overlap */
    const lead = preferred ? 'This size reflects the fit you like, not the nearest body-chest range'
      : [mine, its].every((v) => v.includes('\u2013')) ? 'The published body-chest ranges overlap' : 'The published body-chest sizes are close';
    return `${lead}: ${yours} is ${mine}, and ${matched} is ${its}.`;
  }
  /* two finished-garment charts: the size, the garment owned and only the measurements the server
     compared. Not when a size ranked closer was passed over: the server's summary says so */
  const DIM_IN_LIST = { chestWidth: 'chest', bodyLength: 'length', shoulderWidth: 'shoulder', sleeveLength: 'sleeve' };
  function garmentExplanation(p) {
    const dims = strings(p.dimensionsCompared);
    if (p.comparisonType !== 'garment-to-garment' || !dims.length || !dims.every((d) => DIM_IN_LIST[d]) || !Array.isArray(p.qualifiers) || p.qualifiers.length) return null;
    if (![p.reference, p.target].every((s) => s && text(s.brand)) || !text(p.reference.size)) return null;
    const words = DIM_ORDER.filter((d) => dims.includes(d)).map((d) => DIM_IN_LIST[d]);
    const said = words.length > 2 ? `${words.slice(0, -1).join(', ')}, and ${words[words.length - 1]}` : words.join(' and ');
    return `${p.target.brand} Size ${p.estimatedSize} is the closest chart match to your saved ${p.reference.brand} Size ${p.reference.size} across ${said} measurements.`;
  }
  /* the size owned, when the item is the same record as the garment owned and publishes that very
     label; else null */
  function ownSize(p, sizes) {
    const r = p.reference;
    return r && p.target && text(r.id) && r.id === p.target.id && sizes.includes(r.size) ? r.size : null;
  }
  /* The charts an answer rests on, one per record. A chart counts only with its brand, where its
     numbers came from and its own address: the server reads a record for this only when that address
     is on the brand's own site (schema.preliminaryRecord), so these are charts the brand publishes.
     Null when a side lacks any of them: the source is then not named at all */
  function chartsOf(p) {
    const sides = [p.reference, p.target].filter(Boolean);
    const whole = (s) => text(s.id) && text(s.brand) && s.chart && text(s.chart.provenance) && /^https:\/\/[^\s"'<>]+$/i.test(String(s.chart.source || ''));
    if (sides.length !== 2 || !sides.every(whole)) return null;
    return sides.filter((s, i) => sides.findIndex((x) => x.id === s.id) === i);
  }
  const brandsOf = (sides) => [...new Set(sides.map((s) => s.brand))];
  const possessive = (brands) => listed(brands.map((b) => `${b}’s`));
  /* the card's one source badge: the brands' own size guides, said only where both sides hold up as
     charts the brands publish (chartsOf). It says where the numbers come from, never that Fynd checked
     them: that is in the details (reviewOf). Without whole sources, the server's own label */
  function prelimBadge(p) {
    const sides = chartsOf(p);
    const badge = el('p', 'ff-prelim-label', sides ? `Official Brand Size Guide${guidesIn(sides) > 1 ? 's' : ''}` : p.label);
    badge.dataset.verificationStatus = p.verificationStatus;
    return badge;
  }
  /* two of a brand's products can share its one guide */
  const guidesIn = (sides) => new Set(sides.map((s) => s.chart.source)).size;
  /* which of the charts Fynd hasn't reviewed (each side's own `verified`), and what that makes this */
  function reviewOf(p) {
    const sides = chartsOf(p);
    if (!sides) return p.disclaimer;
    const open = sides.filter((s) => s.verified !== true);
    const which = open.length === sides.length ? (guidesIn(sides) > 1 ? 'either of these size charts' : 'this size chart')
      : brandsOf(sides).length > 1 ? `${possessive(brandsOf(open))} size chart` : 'one of these size charts';
    return `Fynd hasn’t reviewed ${which} yet, so this is a preliminary comparison, not a verified result.`;
  }
  /* where the numbers came from, each chart linked: one line at the foot of the details */
  function sourceFootnote(p) {
    const sides = chartsOf(p);
    if (!sides) return null;
    const link = (s, words) => {
      const a = el('a', 'guide-link', words);
      a.href = s.chart.source;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      return a;
    };
    const foot = el('p', 'ff-prelim-source');
    if (brandsOf(sides).length === sides.length) {
      foot.append(doc.createTextNode('Calculated from '));
      sides.forEach((s, i) => foot.append(doc.createTextNode(i ? ' and ' : ''), link(s, `${s.brand}’s published size chart`)));
    } else {
      foot.append(doc.createTextNode(`Calculated from ${sides[0].brand}’s published size charts: `));
      sides.forEach((s, i) => foot.append(doc.createTextNode(i ? ' and ' : ''), link(s, text(s.name) || s.brand)));
    }
    foot.append(doc.createTextNode('.'));
    return foot;
  }
  /* the card's one disclosure, closed until the shopper opens it: what kind of charts these are, how
     the measurements of the size looked at were taken, what limits the comparison, whether Fynd has
     reviewed the charts, and the charts themselves. It stays as they left it from one size to the
     next: sized(check) redraws only the methods, for that size's figures, or clears them with none */
  function prelimDetails(p, view) {
    const box = el('details', 'ff-limits ff-prelim-details');
    const part = (cls, title) => { const d = el('div', cls); d.append(el('h4', 'ff-limits-title', title), el('ul')); return d; };
    const fill = (d, lines) => { d.querySelector('ul').replaceChildren(...lines.map((t) => el('li', null, t))); d.hidden = !lines.length; };
    const kind = part('ff-prelim-kind', 'What is compared');
    const how = part('ff-size-how', 'How these measurements are taken');
    const limits = part('ff-prelim-limits', 'Limits of this comparison');
    const sources = part('ff-prelim-review', 'Sources and review');
    const said = prelimLimits(p);
    /* the garment chart shown under the result took no part in it, and its own review is said here */
    const g = view && view.garment;
    fill(kind, (KIND_WORDS[p.comparisonType] || []).concat(g ? ['The finished-garment measurements are shown as extra information about this item. They weren’t used in this comparison.'] : []));
    fill(limits, said);
    fill(sources, provenanceOf(p).concat(g && g.verification !== 'verified' ? ['The finished-garment measurements are shown as published. Fynd hasn’t checked them yet.'] : [], reviewOf(p)));
    const foot = sourceFootnote(p);
    if (foot) sources.append(foot);
    /* the item's chart answer, as the renderer says it: its market, status, notes and every page it came from */
    if (view && view.source) sources.append(view.source);
    box.append(el('summary', null, 'Details & limitations'), kind, how, limits, sources);
    const sized = (c) => fill(how, methodLines(c, said));
    sized(null);
    return { box, sized };
  }
  /* what each kind of chart measures, and what it can't say. A body chart's range match is the
     server's: the middle of the owned size's range, against this size's own */
  const KIND_WORDS = {
    'body-to-body-chart': [
      'This compares body-size charts: the body each size is made for, not the measurements of either garment.',
      '“Range match” means the middle of your size’s chest range falls inside the range of the size you’re checking. “Above range” and “Below range” mean it falls above or below it.',
      'Body-size charts can’t show how much room, length or stretch the garment itself has, so this doesn’t predict how it will fit.'
    ],
    'garment-to-garment': ['This compares finished-garment charts: the measurements of the clothes themselves, not of the body.']
  };
  /* how one size's measurements were taken, converted or left out, in the server's words. Why one was
     left out isn't said again where the limits below already give that very reason for it */
  function methodLines(c, limits) {
    if (!c || c.status !== 'compared') return [];
    const rows = (Array.isArray(c.rows) ? c.rows : []).filter((r) => r && text(r.label));
    return rows.filter((r) => text(r.methodWords)).map((r) => `${r.label}: ${r.methodWords}.`)
      .concat(rows.filter((r) => text(r.estimated)).map((r) => `${r.label}: ${r.estimated}.`),
        notCompared(c).filter((x) => !limits.some((t) => t.includes(`${x.label.toLowerCase()}: ${x.why}`))).map((x) => `${x.label}, not compared: ${x.why}.`));
  }
  const notCompared = (c) => (Array.isArray(c.notCompared) ? c.notCompared : []).filter((x) => x && text(x.label) && text(x.why));
  /* how each chart reached Fynd, as its record says: copied, transcribed */
  const provenanceOf = (p) => (chartsOf(p) || []).map((s) => `${s.words}: size chart ${s.chart.provenance}.`);
  /* what limits the comparison, in the server's words. How the charts reached Fynd and that nobody has
     checked them is said once, under the sources, so the server's lines that only repeat it are left out */
  function prelimLimits(p) {
    const sides = chartsOf(p) || [];
    const repeats = (t) => sides.some((s) => t.includes(`chart was ${s.chart.provenance}`)) || /^The measurements used for your .*reference haven't been checked yet\.$/.test(t);
    const note = p.sizeCheck && text(p.sizeCheck.note);
    return [...new Set(strings(p.limitations).filter((t) => !repeats(t)).concat(note ? [note] : []))];
  }
  /* the product's own sizes, each checked on request: its breakdown is the server's answer for exactly
     that label. The sizes are the compared chart's: a body-size guide's Regular | Tall view, below,
     is its own and changes nothing here. own: the size owned, when this is the same product — that
     one has nothing to compare, and the title says so. sized(check): told the figures now shown, or
     null with none. view: the item's garment chart under the result (garmentView), or null. With it, a
     size pressed is marked there at once, with nothing asked, and the body figures go into its
     disclosure, above the item's whole body chart */
  function sizePicker(p, sizes, check, own, title, sized, view) {
    const box = el('section', 'ff-size-check');
    const head = el('h4', 'ff-size-check-title', 'Check any size');
    head.id = 'ff-size-check-title';
    box.setAttribute('aria-labelledby', head.id);
    const pills = el('div', 'ff-size-pills');
    pills.setAttribute('role', 'group');
    pills.setAttribute('aria-labelledby', head.id);
    const out = el('div', 'ff-size-out');
    out.setAttribute('aria-live', 'polite');
    const known = new Map();
    const first = p.sizeCheck && sizes.includes(p.sizeCheck.size) ? p.sizeCheck : null;
    if (first) known.set(first.size, first);
    let asked = 0;
    const press = (size) => {
      pills.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.size === size)));
      if (view) view.mark(size);
      if (own) title.textContent = size === own ? `You already own this exact product in Size ${own}.` : `Same product as your saved garment (Size ${own}). You’re checking Size ${size}.`;
    };
    const say = (words) => { out.replaceChildren(el('p', 'ff-size-note', words)); sized(null); };
    const draw = (c) => { out.replaceChildren(...sizeBreakdown(c, p)); sized(c); };
    const sayOwn = () => say('Choose another size to see how it compares with yours.');
    async function pick(size) {
      const mine = ++asked;
      press(size);
      if (size === own) { sayOwn(); return; }
      if (!known.has(size)) {
        say(`Checking size ${size}…`);
        let got = null;
        try { got = typeof check === 'function' ? await check(size) : null; } catch (err) { got = null; }
        const c = got && got.check;
        if (c && c.size === size && c.verificationStatus === PRELIMINARY) known.set(size, c);
        /* another size chosen while it ran: that one is what's shown */
        if (mine !== asked) return;
        if (!known.has(size)) {
          const words = text(got && got.error) || `Size ${size} couldn’t be checked just now. Choose it again to retry.`;
          say(words);
          if (view) view.failed(words);
          return;
        }
      }
      draw(known.get(size));
    }
    sizes.forEach((s) => {
      const b = el('button', 'ff-size-pill', s);
      b.type = 'button';
      b.dataset.size = s;
      b.setAttribute('aria-pressed', 'false');
      b.addEventListener('click', () => { pick(s); });
      pills.append(b);
    });
    if (own && (!first || first.size === own)) { press(own); sayOwn(); } else if (first) { press(first.size); draw(first); }
    box.append(head, pills);
    if (view) {
      box.append(view.note);
      view.body.append(out);
      if (view.bodyChart) view.body.append(view.bodyChart);
    } else box.append(out);
    return box;
  }
  /* the server's signed difference, this size minus the garment owned: "+1.75 in", "−1.25 in".
     "Exact match" only for two published values that are the same, never one that rounds to nothing
     or rests on a converted value */
  function signedDifference(r) {
    if (typeof r.difference !== 'number') return '—';
    if (r.difference === 0 && r.reference === r.target && !r.estimated) return 'Exact match';
    const sign = r.difference > 0 ? '+' : r.difference < 0 ? '\u2212' : '';
    return `${sign}${num(Math.abs(r.difference))} ${r.unit}${r.estimated ? ' (estimated)' : ''}`;
  }
  /* where the middle of the owned size's body range falls in this size's, as the server says it:
     a short label, and — off the range — one line saying whose chart is the larger */
  const POSITION = { inside: 'Range match', below: 'Below range', above: 'Above range' };
  function offRange(r, c, p) {
    const own = p && p.reference;
    if (!['above', 'below'].includes(r.position) || ![own, p.target].every((s) => s && text(s.brand)) || !text(own.size)) return null;
    return `${own.brand}’s chart puts your Size ${own.size} at a ${r.position === 'above' ? 'larger' : 'smaller'} chest than ${p.target.brand}’s puts Size ${c.size}.`;
  }
  /* one size's figures, as the server sent them: p names whose they are */
  function sizeBreakdown(c, p) {
    const nodes = [el('h5', 'ff-size-title', `How Size ${c.size} Compares`)];
    const rows = Array.isArray(c.rows) ? c.rows.filter((r) => r && text(r.label)) : [];
    const reasons = (Array.isArray(c.reasons) ? c.reasons : []).map((r) => r && text(r.message)).filter(Boolean);
    if (c.status !== 'compared' || !rows.length) {
      reasons.forEach((t) => nodes.push(el('p', 'ff-size-note', t)));
      return nodes;
    }
    const body = c.comparisonType === 'body-to-body-chart';
    const heads = body ? ['Measurement', 'Your size’s body chart', 'This size’s body chart', 'Fit match'] : ['Measurement', 'Your garment', 'This size', 'Difference', 'Fit'];
    const table = el('table', `fit-compare-table ff-breakdown-table ff-size-table${body ? ' ff-size-table--body' : ''}`);
    const hr = el('tr');
    heads.forEach((h) => { const th = el('th', null, h); th.scope = 'col'; hr.append(th); });
    const thead = el('thead');
    thead.append(hr);
    const tbody = el('tbody');
    const value = (v, unit) => (typeof v === 'number' ? `${num(v)} ${unit}` : text(v) ? `${inSentence(v)} ${unit}` : '—');
    rows.forEach((r) => {
      const tr = el('tr');
      tr.dataset.dim = r.dim;
      const th = el('th', null, r.label);
      th.scope = 'row';
      const cells = (body ? [value(r.reference, r.referenceUnit), value(r.target, r.targetUnit), POSITION[r.position] ? null : '—']
        : [value(r.reference, r.unit), value(r.target, r.unit), signedDifference(r), text(r.fitWords) ? null : '—'])
        .map((t, i) => { const td = el('td', null, t); td.dataset.label = heads[i + 1]; return td; });
      /* the server's own class for the difference, or where a body range falls, as a badge; a row it
         gave neither has none */
      if (body ? POSITION[r.position] : text(r.fitWords)) {
        const badge = el('span', 'ff-fit-badge', body ? POSITION[r.position] : r.fitWords);
        if (body) badge.dataset.position = r.position; else badge.dataset.fit = text(r.fitClass) || '';
        cells[cells.length - 1].append(badge);
      }
      tr.append(th, ...cells);
      if (typeof r.difference === 'number') tr.dataset.difference = String(r.difference);
      tbody.append(tr);
    });
    table.append(thead, tbody);
    const wrap = el('div', 'size-chart-scroll');
    wrap.append(table);
    nodes.push(wrap);
    if (body) rows.map((r) => offRange(r, c, p)).filter(Boolean).forEach((t) => nodes.push(el('p', 'ff-size-note', t)));
    /* a measurement not compared is named apart from the table; why is in the details below */
    const skipped = notCompared(c);
    if (skipped.length) nodes.push(el('p', 'ff-size-note ff-size-skipped', `Not compared: ${listed(skipped.map((x) => x.label.toLowerCase()))}.`));
    if (c.meetsCriteria === false) nodes.push(el('p', 'ff-size-note', `Size ${c.size} differs from your garment by more than Fynd’s comparison accepts.`));
    /* a size the server set beside the garment but couldn't rank says why */
    if (c.meetsCriteria === null) reasons.forEach((t) => nodes.push(el('p', 'ff-size-note', t)));
    return nodes;
  }

  global.FitCompare = { show, showCandidate, showAnswer, showEstimate, showPreliminary, hasBreakdown, focus, whyNot, chartState, HEADING };
})(typeof window !== 'undefined' ? window : globalThis);
