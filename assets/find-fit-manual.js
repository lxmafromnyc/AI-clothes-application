/* =========================================================
   Fynd — Find Fit: does one size of an item fit like a garment the
   shopper already owns?

     top            what they're shopping for (a hoodie or a sweatshirt),
                    and the unit both garments are entered in
     01  your garment   saved on the fit profile, or described for this
                        visit (assets/find-fit-reference.js)
     02  the item       one size of any product: its finished-garment
                        measurements, copied by hand from the product's own
                        chart, each with how the chart measures it — or
                        "the chart doesn't say", never compared
     →  Compare fit     both go to the server (Account.sizing
                        .compareCandidate), and the answer is drawn below
                        by assets/fit-compare.js: a size only when the
                        server's decision is OK; otherwise why not,
                        measurement by measurement

   The item is read by assets/fit-candidate.js, the same reader the server
   uses: what is wrong is said beside the field it is about, and nothing is
   sent until it reads. A blank measurement stays blank — nothing is filled
   in. Compare fit says what is still missing and looks unavailable until
   both garments are there; pressed anyway, it shows where, and sends
   nothing. While a comparison runs it is busy, so it can't be sent twice.

   Units: one choice, at the top, for both garments, and never made for
   the shopper: until they choose, a hand-entered item can't be read and
   a hand-measured garment can't be kept. A value typed before the choice
   takes the unit then chosen; one drawn from a garment already kept
   brings its own, which becomes the choice. Each measurement
   remembers what was typed and in which unit; switching shows each one
   converted once from what was typed (centimetres to a tenth, inches to a
   hundredth), never converted again from a converted value, so switching
   back and forth never drifts and a value never silently changes its
   meaning. A garment's form drawn in another unit — a kept garment opened
   to edit — is shown converted the same way. What is sent is what is
   shown, in the unit chosen.

   Information buttons (.ff-info): a short explanation behind each, opened
   by click, tap, Enter or Space, closed by the same, Escape or a click
   elsewhere — never on hover alone. The field points at the explanation,
   so a screen reader hears it either way.

   Nothing here is saved, and nothing travels in the address.
   ========================================================= */

(function (global) {
  'use strict';

  const doc = global.document;
  const form = doc && doc.getElementById('ff-form');
  const Candidate = global.FitCandidate;
  if (!form || !Candidate || !global.FitCompare || !global.SizeChart) return;

  const $ = (id) => doc.getElementById(id);
  const { el } = global.SizeChart;
  const result = $('fit-result');
  const compare = $('fit-compare');
  const submit = $('ff-submit');
  const note = $('ff-submit-note');
  const refArea = $('ff-reference');
  const DIMS = Candidate.DIMS;
  const measureInput = (d) => $(`ffc-m-${d}`);
  const checked = (name) => { const r = form.querySelector(`input[name="${name}"]:checked`); return r ? r.value : null; };
  const metrics = global.FyndMetrics || { event: () => {}, completed: () => {}, manualInput: () => {} };
  /* the item from its link (assets/find-fit-item.js), when that is the way it's given */
  const Item = () => global.FindFitItem || null;
  const linkState = () => (Item() ? Item().state() : 'none');
  const usingLink = () => !['none', 'manual'].includes(linkState());
  const unitNow = () => checked('ff-unit');
  const typeNow = () => checked('ff-type');
  const BUTTON_TEXT = submit.textContent;

  /* ---------- what's being shopped for ---------- */
  /* the measurements each type is compared on: the four, for both today */
  const TYPE_DIMS = { hoodies: DIMS, sweatshirts: DIMS };
  function applyType() {
    const type = typeNow();
    const shown = TYPE_DIMS[type] || DIMS;
    form.querySelectorAll('#ff-step-target .ff-mrow').forEach((row) => { row.hidden = !shown.includes(row.dataset.dim); });
    /* the garment's form follows, while it's being filled in */
    const refType = $('ffr-type');
    if (refType && [...refType.options].some((o) => o.value === type)) refType.value = type;
  }
  form.querySelectorAll('input[name="ff-type"]').forEach((r) => r.addEventListener('change', () => { applyType(); stale(); }));

  /* ---------- units, for both garments ---------- */
  /* what was typed in each measurement box, and in which unit */
  const typed = new WeakMap();
  const NUMBER = /^\s*\d{1,4}(\.\d+)?\s*$/;
  const display = (v) => String(Number(v.toFixed(2)));
  const measures = () => [...form.querySelectorAll('input[data-measure]')];
  /* the unit a box's value is in now: the garment's form records its own */
  const unitOf = (input) => (input.closest('#ff-reference') && $('ffr-unit') ? $('ffr-unit').value : shownUnit);
  let shownUnit = unitNow();
  form.addEventListener('input', (event) => {
    const t = event.target;
    if (t && t.matches && t.matches('input[data-measure]')) typed.set(t, NUMBER.test(t.value) ? { value: Number(t.value), unit: unitNow() } : null);
  });
  /* each box shown in `to`, converted once from what was typed */
  function convertBoxes(boxes, to) {
    boxes.forEach((input) => {
      let source = typed.get(input);
      if (source === undefined && NUMBER.test(input.value)) {
        /* a value drawn into the box (a garment opened to edit): its own unit is its source */
        source = { value: Number(input.value), unit: unitOf(input) };
        typed.set(input, source);
      }
      /* typed before any unit was chosen: it was meant in the one chosen now */
      if (source && !source.unit && to) { source.unit = to; return; }
      /* a value that isn't a number yet is left exactly as typed */
      if (source && source.unit && to) input.value = display(Candidate.convertValue(source.value, source.unit, to));
    });
  }
  function labelUnits() {
    const u = unitNow();
    /* written only when it changes: the garment's form is watched for changes, and this is inside it */
    form.querySelectorAll('[data-part="unit-label"]').forEach((n) => { if (n.textContent !== (u || '')) n.textContent = u || ''; });
    /* each example to type, in the unit chosen (inches until one is): a placeholder, never a value */
    form.querySelectorAll('input[data-example-in]').forEach((n) => {
      const ex = n.getAttribute(u === 'cm' ? 'data-example-cm' : 'data-example-in') || '';
      if (n.getAttribute('placeholder') !== ex) n.setAttribute('placeholder', ex);
    });
  }
  /* the garment's form, drawn or redrawn: shown in the chosen unit */
  function syncReferenceUnit() {
    const hidden = $('ffr-unit');
    /* a garment kept with its own unit, and none chosen yet: its unit is the choice — the shopper's own, not a guess */
    if (hidden && hidden.value && !unitNow()) {
      const radio = form.querySelector(`input[name="ff-unit"][value="${hidden.value}"]`);
      if (radio) { radio.checked = true; shownUnit = hidden.value; }
    }
    const to = unitNow();
    if (hidden && to && hidden.value !== to) {
      convertBoxes([...refArea.querySelectorAll('input[data-measure]')], to);
      hidden.value = to;
    }
    labelUnits();
  }
  form.querySelectorAll('input[name="ff-unit"]').forEach((r) => r.addEventListener('change', () => {
    const to = unitNow();
    const unitError = $('ff-unit-error');
    if (unitError) { unitError.textContent = ''; unitError.classList.remove('show'); }
    convertBoxes(measures(), to);
    if ($('ffr-unit')) $('ffr-unit').value = to;
    shownUnit = to;
    labelUnits();
    stale();
  }));
  if (refArea && global.MutationObserver) {
    /* the unit only: the form takes the top choice of type as its own default when drawn, and the shopper may change it */
    /* a redrawn garment form takes the unit choice with it if it held it: put back beside what is typed */
    new global.MutationObserver(() => { if (Item() && Item().syncStrip) Item().syncStrip(); syncReferenceUnit(); progress(); }).observe(refArea, { childList: true, subtree: true });
  }
  labelUnits();

  /* ---------- information buttons ---------- */
  const panelOf = (button) => $(button.getAttribute('aria-controls'));
  function setOpen(button, open) {
    const panel = panelOf(button);
    if (!panel) return;
    button.setAttribute('aria-expanded', String(open));
    panel.hidden = !open;
  }
  const openButtons = () => [...doc.querySelectorAll('#ff-form .ff-info[aria-expanded="true"]')];
  doc.addEventListener('click', (event) => {
    const button = event.target && event.target.closest ? event.target.closest('#ff-form .ff-info') : null;
    if (button) {
      event.preventDefault();
      const open = button.getAttribute('aria-expanded') !== 'true';
      openButtons().forEach((b) => { if (b !== button) setOpen(b, false); });
      setOpen(button, open);
      return;
    }
    /* a click anywhere but an open explanation closes it */
    openButtons().forEach((b) => { const p = panelOf(b); if (!(p && p.contains(event.target))) setOpen(b, false); });
  });
  doc.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    const open = openButtons();
    if (!open.length) return;
    const focusIn = open.find((b) => b === doc.activeElement || (panelOf(b) && panelOf(b).contains(doc.activeElement)));
    open.forEach((b) => setOpen(b, false));
    if (focusIn) focusIn.focus();
  });

  /* ---------- reading the item ---------- */
  /* the hand-entry form, where a page still has one: Find Fit itself has none (search and pick only) */
  const handEntry = () => Boolean($('ff-manual'));
  function raw() {
    const v = (id) => ($(id) ? $(id).value : '');
    const measurements = {};
    const methods = { registry: Candidate.REGISTRY };
    DIMS.forEach((d) => { measurements[d] = v(`ffc-m-${d}`); methods[d] = v(`ffc-how-${d}`) || null; });
    /* how its sleeves are attached, only when the shopper says (assets/fit-candidate.js) */
    const construction = $('ffc-construction') ? v('ffc-construction') : '';
    return Object.assign({ type: typeNow(), brand: v('ffc-brand'), name: v('ffc-name'), size: v('ffc-size'), unit: unitNow(), measurements, methods }, construction ? { construction } : {});
  }
  /* the reader speaks for every kind it knows; this form offers two */
  const SAID = { type: 'Choose whether it’s a hoodie or a sweatshirt.' };
  const say = (e) => SAID[e.field] || e.message;
  const FIELD = (field) => {
    if (field.startsWith('measurements.')) return `ffc-m-${field.slice(13)}`;
    if (field.startsWith('methods.')) return `ffc-how-${field.slice(8)}`;
    return { type: 'ff-type', brand: 'ffc-brand', name: 'ffc-name', size: 'ffc-size', unit: 'ff-unit', measurements: 'ffc-measurements', construction: 'ffc-construction' }[field] || 'ffc-measurements';
  };
  function clearErrors() {
    form.querySelectorAll('#ff-step-target .ffr-error, .ff-setup .ffr-error, #ff-garment-error').forEach((n) => { n.textContent = ''; n.classList.remove('show'); });
    form.querySelectorAll('#ff-step-target [aria-invalid]').forEach((n) => n.removeAttribute('aria-invalid'));
  }
  /* each problem beside its field; focus on the first */
  function showErrors(errors, garmentMissing) {
    clearErrors();
    let first = null;
    /* the garment missing: said beside its own step, which is always shown (step 1) */
    if (garmentMissing) {
      const err = $('ff-garment-error');
      err.textContent = 'Add your garment: search for it and pick the size on its label.';
      err.classList.add('show');
      first = $('ffr-search') || $('ffr-brand') || $('ff-step-reference');
    }
    errors.forEach((e) => {
      const { field } = e;
      const message = say(e);
      const id = FIELD(field);
      const err = $(`${id}-error`);
      if (err && !err.textContent) { err.textContent = message; err.classList.add('show'); }
      const control = id === 'ff-unit' || id === 'ff-type' ? form.querySelector(`input[name="${id}"]`) : $(id);
      if (control && control.setAttribute && id !== 'ffc-measurements') control.setAttribute('aria-invalid', 'true');
      if (!first && control && control.focus) first = control;
    });
    if (first && first.focus) first.focus();
  }

  /* ---------- where the two halves stand ---------- */
  const progressBox = $('ff-progress');
  function setPill(id, text) {
    const t = $(id) && $(id).querySelector('.ff-progress-text');
    if (t) t.textContent = text;
  }
  /* the first thing a hand-entered item still needs, in the reader's own words */
  let itemProblem = null;
  /* the fewest measurements a hand-entered item needs before Compare sizes is offered: the
     engine compares only on at least three shared dimensions, chest among them, so fewer can
     never give a size. This is the page's minimum only — whether the garment and the item
     really share three compatible measurements is still the server's to decide */
  const MIN_MEASURED = 3;
  let itemShort = 0;
  function itemState() {
    itemProblem = null;
    itemShort = 0;
    if (usingLink()) {
      const st = linkState();
      if (st === 'loading') return 'looking';
      if (st === 'automatic' || st === 'assisted') return Item().ready() ? 'ready' : !Item().type() ? 'needs-type' : 'needs-check';
      return 'cannot';
    }
    const r = raw();
    const anyValue = DIMS.some((d) => r.measurements[d] && r.measurements[d].trim());
    if (!anyValue && !(r.size || '').trim()) return 'empty';
    const read = Candidate.readCandidate(r);
    if (read.errors.length) { itemProblem = say(read.errors[0]); return 'incomplete'; }
    /* every comparison needs the chest: without it the item can't be compared */
    if (!read.candidate.measurements.chestWidth) return 'no-chest';
    /* the chest is there (the garment step is shown), but too few to compare yet */
    const measured = DIMS.filter((d) => read.candidate.measurements[d] != null).length;
    if (measured < MIN_MEASURED) { itemShort = MIN_MEASURED - measured; return 'few'; }
    return 'ready';
  }
  /* "add 2 more measurements…", for a hand-entered item with its chest but too few */
  const moreNeeded = () => `To compare sizes, add ${itemShort} more measurement${itemShort === 1 ? '' : 's'} from the item’s chart — Fynd needs at least ${MIN_MEASURED}, chest included.`;
  /* the garment form, filled in but not yet kept: Compare fit uses it */
  /* anything typed that could make a garment: a brand, a size, a product, or a measurement */
  const formFilled = () => Boolean($('ffr-use')) && ['ffr-brand', 'ffr-size', 'ffr-product', 'ffr-m-chestWidth', 'ffr-m-shoulderWidth', 'ffr-m-bodyLength', 'ffr-m-sleeveLength'].some((id) => $(id) && $(id).value.trim());
  function garmentState() {
    const ref = global.FindFitReference;
    if (refArea && refArea.dataset.state === 'saved') return ref && ref.choice && !ref.choice() ? 'mismatch' : 'saved';
    if (ref && ref.current && ref.current()) return 'ready';
    /* found by search, its size still to pick: nothing to compare yet */
    if (ref && ref.picking && ref.picking()) return 'empty';
    return formFilled() ? 'filled' : 'empty';
  }
  let busy = false;
  /* ---------- two steps: the garment the shopper owns, then the item ----------
     Step 1 (#ff-step-reference) is there from the start. Step 2 (#ff-step-target) opens — by
     Next, or at once when a product picked is kept by Use this garment (fynd:reference-use) —
     for one of two kinds of garment, kept apart:
       a reference garment   FindFitReference.usable(): measurements taken from the actual
                             garment, its chest and at least two more, or an exact product, in
                             the size on its label, that Fynd's own check says it holds checked
                             garment measurements for. Compared garment to garment (compare=1).
       a label               FindFitReference.labelReference(): one of Fynd's own records and
                             the size on its label, nothing measured. Never compared garment to
                             garment: the server alone says whether its exact record supports a
                             body-size estimate (estimate=1), and opening step 2 promises none.
     A size label typed by hand, a listing or a link Fynd holds no record of never opens it. The
     garment let go, or changed to one that can't open it, closes step 2 again: the item stays as
     it was, its result goes (stale). */
  const itemStep = $('ff-step-target');
  const nextBox = $('ff-next-step');
  const nextBtn = $('ff-next');
  const nextNote = $('ff-next-note');
  const refNeed = $('ff-ref-need');
  let stepTwo = false;
  /* the shopper changed the garment (fynd:reference-change by 'shopper'): only that closes step 2.
     A change the page made itself — the account read after signing in, the garment just saved to
     the profile and read back — leaves step 2 and its result where they are */
  let shopperChanged = false;
  const REF_SAY = {
    none: 'Choose a garment you own and the size on its label.',
    picking: 'Pick the size on its label.',
    filled: 'Press “Use this garment” to keep the garment you’ve described.',
    checking: 'Checking what Fynd holds for this product…',
    'label-only': 'Search for the exact garment you own, pick the size on its label, then press “Use this garment”.',
    'no-chest': 'Search for the exact garment you own, pick the size on its label, then press “Use this garment”.'
  };
  const refSay = (u) => REF_SAY[u.why] || REF_SAY['label-only'];
  function referenceState() {
    const R = global.FindFitReference;
    if (garmentState() === 'filled') return { ok: false, why: 'filled' };
    if (R && R.picking && R.picking()) return { ok: false, why: 'picking' };
    const u = R && R.usable ? R.usable() : { ok: false, why: 'none' };
    if (u.ok || u.why === 'checking') return u;
    /* a garment kept by its label: its own state, never ok — it opens the item step only */
    const label = R && R.labelReference ? R.labelReference() : null;
    return label ? { ok: false, why: 'label', label } : u;
  }
  /* whether the garment kept may open the item step: a reference garment, or a label */
  const opens = (ref) => Boolean(ref.ok || ref.label);
  /* An item already in step 2 — sent by the Fynd extension into this tab, or kept from before this
     page reloaded (assets/find-fit-item.js remember) — while step 2 is closed: said in step 1, where the
     shopper is, so it is never waiting out of sight */
  const itemWaitingBox = $('ff-item-waiting');
  const WAITING_STATES = ['assisted', 'incomplete', 'body-only', 'unavailable'];
  const itemWaiting = () => Boolean(Item() && WAITING_STATES.includes(Item().state()));
  function drawWaiting(ref) {
    if (!itemWaitingBox) return;
    const show = !stepTwo && itemWaiting();
    let text = '';
    if (show) {
      const p = (Item().product && Item().product()) || {};
      const from = p.retailer || p.brandSaid || null;
      text = `The item you brought${from ? ` from ${from}` : ''} is waiting in step 2. ${opens(ref) ? 'Press Next to compare it with your garment.' : 'Choose your garment above, then press Next to compare it.'}`;
    }
    if (itemWaitingBox.textContent !== text) itemWaitingBox.textContent = text;
    itemWaitingBox.hidden = !show;
  }
  /* step 2 was open when this page last went (the fit profile, and Back to Find Fit, or a reload): opened
     again by itself once the garment can open it and the item is still there, or the words searched in
     step 2 are (fynd:find-fit:query, kept by assets/find-fit-search.js, which puts them back with Shop
     beyond Fynd and no popup) — never over a change the shopper made. Opening it this way moves no focus,
     searches nothing and looks nothing up */
  const STEP_KEY = 'fynd:find-fit:step';
  let resumeTwo = false;
  try { resumeTwo = global.sessionStorage.getItem(STEP_KEY) === '2'; } catch (err) { resumeTwo = false; }
  const searchKept = () => {
    try { const q = global.sessionStorage.getItem('fynd:find-fit:query'); return typeof q === 'string' && q.trim().length >= 2; } catch (err) { return false; }
  };
  function stepsFor() {
    const ref = referenceState();
    if (resumeTwo && (shopperChanged || stepTwo)) resumeTwo = false;
    if (resumeTwo && ref.why !== 'checking' && opens(ref) && (itemWaiting() || searchKept())) {
      resumeTwo = false;
      stepTwo = true;
      global.setTimeout(maybeCompare, 0);
    }
    /* a saved garment of another kind than the item (mismatch) keeps step 2: the item is what changed */
    /* while Fynd's check of a newly chosen product is on its way, nothing is decided yet: the
       shopper's change is kept until it answers (a closet switch, a pick kept before its check) */
    if (ref.why !== 'checking') {
      if (stepTwo && !opens(ref) && shopperChanged && garmentState() !== 'mismatch') {
        stepTwo = false;
        /* its result was for the garment that went: never left on the page */
        dropResult();
      }
      shopperChanged = false;
    }
    const was = form.dataset.step;
    if (itemStep) itemStep.hidden = !stepTwo;
    /* the whole Next bar only once the garment can be the reference (FindFitReference.usable,
       through referenceState): never for a garment still loading, a size label alone or one Fynd
       can't use, and never beside step 2 */
    /* never beside the garment's own Use this garment (a product being picked): one primary action */
    const pickOpen = Boolean($('ffr-pick') && !$('ffr-pick').hidden);
    if (nextBox) nextBox.hidden = stepTwo || !opens(ref) || pickOpen;
    /* the bar hidden for a garment kept that can't be the reference yet: what it still needs,
       said in the step itself (never for nothing chosen yet, a size still to pick, or a check under way) */
    if (refNeed) {
      const need = !stepTwo && !ref.ok && ['label-only', 'too-few', 'no-chest'].includes(ref.why) ? refSay(ref) : '';
      if (refNeed.textContent !== need) refNeed.textContent = need;
      refNeed.hidden = !need;
    }
    if (nextBtn) nextBtn.disabled = !opens(ref);
    if (nextNote) {
      const text = ref.ok ? 'Your garment can be compared with. Next, choose the item you’re considering.'
        : ref.label ? 'Your garment is kept by the size on its label. Next, choose the item you’re considering.' : refSay(ref);
      if (nextNote.textContent !== text) nextNote.textContent = text;
      nextNote.dataset.state = ref.ok ? 'ready' : ref.why;
    }
    drawAgainst(ref);
    drawTypeCopy();
    drawWaiting(ref);
    /* kept for this tab, so a return from the fit profile can open it again (resumeTwo) */
    if (!resumeTwo) { try { if (stepTwo) global.sessionStorage.setItem(STEP_KEY, '2'); else global.sessionStorage.removeItem(STEP_KEY); } catch (err) { /* this page only */ } }
    form.dataset.step = stepTwo ? '2' : '1';
    /* the unit choice follows: never left inside a hidden step */
    if (was !== form.dataset.step && Item() && Item().syncStrip) Item().syncStrip();
  }
  function openStepTwo() {
    if (!opens(referenceState())) return;
    stepTwo = true;
    progress();
    const paste = $('ffi-paste');
    const field = paste && paste.hidden && $('ffq-input') ? $('ffq-input') : $('ffi-link');
    if (field) field.focus();
    /* an item already found (from the extension, say) compares now, by the same rules */
    maybeCompare();
  }
  if (nextBtn) nextBtn.addEventListener('click', openStepTwo);
  /* a product picked and kept by Use this garment: on to the item at once */
  doc.addEventListener('fynd:reference-use', () => { if (!stepTwo) openStepTwo(); });
  /* the garment step 2 is set against, atop it (#ff-against), with Change back to step 1 */
  const against = $('ff-against');
  const againstText = $('ff-against-text');
  function drawAgainst(ref) {
    if (!against || !againstText) return;
    const R = global.FindFitReference;
    const d = stepTwo && opens(ref) && R && R.describe ? R.describe() : null;
    against.hidden = !d;
    if (!d) return;
    const kind = d.type && Candidate.TYPE_LABELS[d.type] ? Candidate.TYPE_LABELS[d.type].toLowerCase() : 'garment';
    /* the brand once: a product named with it already ("Nike Club") isn't said twice */
    const brand = d.brand && !(d.name && d.name.toLowerCase().startsWith(d.brand.toLowerCase())) ? d.brand : null;
    const named = [brand, d.name].filter(Boolean).join(' ') || (d.brand ? `${d.brand} ${kind}` : `Your ${kind}`);
    const text = `Comparing against: ${named}${d.size ? ` · Size ${d.size}` : ''}${d.measured && !d.name ? ' · your measurements' : ''}`;
    if (againstText.textContent !== text) againstText.textContent = text;
    against.dataset.kind = ref.ok ? 'reference' : 'label';
    /* its kind, as a label beside it — none when the kind isn't known */
    const pill = $('ff-against-type');
    if (pill) {
      const label = Candidate.TYPE_LABELS[d.type] || '';
      if (pill.textContent !== label) pill.textContent = label;
      if (label) pill.dataset.type = d.type; else delete pill.dataset.type;
      pill.hidden = !label;
    }
  }
  /* The page's lead and step 2's search hint follow the garment kept in step 1
     (FindFitReference.choice, read each time — the same garment the bar above shows):
     its family is the best match, and any item can still be searched. */
  const lead = $('ff-lead');
  const searchHint = $('ffq-hint');
  const TYPE_COPY = {
    fleece: { lead: 'Compare a new hoodie or sweatshirt with one you already own.', hint: 'Best match: another hoodie or sweatshirt. Search by brand, product name, or style code — or paste a product link.' },
    tees: { lead: 'Compare a new T-shirt with one you already own.', hint: 'Best match: another T-shirt. Search by brand, product name, or style code — or paste a product link.' }
  };
  const NEUTRAL_COPY = { lead: 'Compare an item with one you already own.', hint: 'Search by brand, product name, or style code — or paste a product link.' };
  function drawTypeCopy() {
    const R = global.FindFitReference;
    const c = R && R.choice ? R.choice() : null;
    const copy = (c && TYPE_COPY[Candidate.FAMILY[c.type]]) || NEUTRAL_COPY;
    if (lead && lead.textContent !== copy.lead) lead.textContent = copy.lead;
    if (searchHint && searchHint.textContent !== copy.hint) searchHint.textContent = copy.hint;
  }
  if ($('ff-against-change')) $('ff-against-change').addEventListener('click', () => {
    /* back to step 1: the garment as kept, its Change opened; the item stays as it is */
    stepTwo = false;
    dropResult();
    progress();
    const step = $('ff-step-reference');
    const still = global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (step && step.scrollIntoView) step.scrollIntoView({ block: 'start', behavior: still ? 'auto' : 'smooth' });
    const edit = doc.querySelector('#ff-reference .ff-ref-edit');
    if (edit) { edit.click(); return; }
    const first = doc.querySelector('#ff-reference button, #ff-reference input');
    if (first) first.focus();
  });
  /* the Compare area (its progress, button and note), in step 2, appears only once there is
     an item that can be compared: a checked record (automatic), a garment chart Fynd read
     (assisted, even before the shopper confirms it or names its kind), or measurements typed by
     hand that pass the candidate's own checks, chest included. Nothing chosen, a lookup under
     way, a body-size guide (information only), or an item that can't be compared keeps it
     hidden. Showing it never makes Compare sizes ready: that is still itemState(). */
  const actionArea = form.querySelector('.ff-action');
  /* a hand-entered item started but not yet comparable: its first problem, said in the form
     itself, since Compare sizes (and its note) aren't shown to say it */
  const itemNext = $('ffc-next');
  function sayItemNext(st) {
    if (!itemNext) return;
    const item = st === 'manual' ? itemState() : null;
    const text = item === 'no-chest' ? 'To compare sizes, enter the item’s chest width — every comparison needs it.'
      : item === 'incomplete' ? `Still needed for the item: ${itemProblem || 'finish its measurements.'}`
        : item === 'few' ? moreNeeded() : '';
    if (itemNext.textContent !== text) itemNext.textContent = text;
    itemNext.hidden = !text;
  }
  function builderFor(st) {
    /* a valid chest is enough to show the Compare area; Compare sizes waits for the minimum (progress) */
    const shown = stepTwo && (st === 'automatic' || st === 'assisted' || (st === 'manual' && ['ready', 'few'].includes(itemState())));
    if (actionArea) actionArea.hidden = !shown;
    form.dataset.builder = shown ? 'shown' : 'hidden';
    sayItemNext(st);
  }
  function progress() {
    stepsFor();
    builderFor(linkState());
    if (!progressBox) return;
    const item = itemState();
    const garment = garmentState();
    progressBox.dataset.item = item;
    progressBox.dataset.garment = garment === 'empty' ? 'empty' : 'ready';
    setPill('ff-progress-garment', garment === 'saved' ? 'Your garment: from your fit profile' : garment === 'mismatch' ? 'Your garment: none of this kind saved' : garment === 'ready' ? 'Your garment: added' : garment === 'filled' ? 'Your garment: being entered' : 'Your garment: not added yet');
    setPill('ff-progress-item', { empty: 'Item: not entered yet', incomplete: 'Item: still being entered', 'no-chest': 'Item: chest width needed', few: 'Item: more measurements needed', ready: usingLink() ? 'Item: every size found' : 'Item: ready', looking: 'Item: looking it up', 'needs-check': 'Item: check the measurements', 'needs-type': 'Item: say what kind it is', cannot: 'Item: can’t be compared yet' }[item]);
    /* ready only with a garment that can open the item step (step 1's own test) and an item that can be compared */
    const refNow = referenceState();
    const ready = garment !== 'empty' && garment !== 'mismatch' && opens(refNow) && (item === 'ready' || (!refNow.ok && labelItemReady()) || itemUnsupported());
    submit.textContent = busy ? submit.textContent : BUTTON_TEXT;
    let next;
    if (busy) next = 'Comparing…';
    else if (garment === 'mismatch') next = 'Your saved garments are a different kind from this item. Add one of its kind on your fit profile.';
    else if (item === 'looking') next = 'Checking the link…';
    else if (item === 'needs-check') next = 'Tick the box once the measurements match the size chart on the product page.';
    else if (item === 'needs-type') next = 'Say whether the item is a hoodie or a sweatshirt.';
    else if (item === 'cannot') next = 'The item can’t be compared yet: its card above says why.';
    else if (ready && !result.hidden && result.dataset.state === 'error') next = 'The comparison didn’t go through. Press Compare sizes to try again.';
    else if (ready) next = !result.hidden && result.dataset.state === 'done' ? 'Your comparison is shown above.' : 'Ready to compare.';
    else if (garment === 'empty' && item === 'few') next = 'Now find your garment and pick its size.';
    else if (garment === 'empty' && item !== 'ready') next = 'Find the item, then your garment.';
    else if (garment === 'empty') next = 'Now find your garment and pick its size.';
    else if (item === 'no-chest') next = 'Enter the item’s chest width — every comparison needs it.';
    else if (item === 'few') next = moreNeeded();
    else if (item === 'incomplete') next = `For the item: ${itemProblem || 'finish its measurements.'}`;
    else next = 'Now find the item you’re considering.';
    note.textContent = next;
    /* never looking available while something it needs is missing */
    submit.setAttribute('aria-disabled', String(!ready || busy));
    /* one primary action at a time: Check link until a chart is found (or
       while it is being looked up), then Compare sizes once it can compare */
    const st = linkState();
    form.dataset.linkAction = st === 'loading' ? 'loading' : (st === 'automatic' || st === 'assisted' || ready) ? 'secondary' : 'primary';
    submit.classList.toggle('is-waiting', !ready && !busy);
  }

  /* ---------- the comparison ---------- */
  let latest = 0;
  /* anything changed: a result for what was there before goes */
  function stale() {
    dropResult();
    progress();
  }
  /* whatever was compared, or failed, before no longer stands: the same
     two selections may be compared again, and an answer still on its way is dropped */
  function dropResult() {
    latest += 1;
    autoDone = '';
    failedKey = '';
    if (!result.hidden && !busy) {
      result.hidden = true;
      if (global.FindFitSave) global.FindFitSave.hide();
      if (global.FindFitMeasureMore) global.FindFitMeasureMore.hide();
      hideFeedback();
    }
  }
  /* the link box speaks through the item's own events (fynd:item-change): a
     keystroke, or leaving the box, changes nothing until the item does */
  /* the preview (#ffp) is display only: its boxes, size and unit never change the item, so they never
     retire a comparison (stale) — one under way would be dropped and asked for again. Nor does the chest
     finder on a body-size guide (#ffi-sct): it reads the chart, and the result stays as it is */
  const changesItem = (t) => Boolean(t.closest('#ff-step-target')) && !t.closest('#ffp') && !t.closest('#ffi-sct') && !t.closest('#fit-result') && t.id !== 'ffi-link' && t.id !== 'ffq-input';
  form.addEventListener('input', (event) => { if (changesItem(event.target)) stale(); else progress(); });
  form.addEventListener('change', (event) => { if (changesItem(event.target)) stale(); else progress(); });
  /* the shopper changed their garment: a result for the old one goes. A
     change the page made itself — the account read after signing in, say
     — leaves the result, and any offer to save, where they are */
  doc.addEventListener('fynd:reference-change', (event) => {
    if (event && event.detail && event.detail.by === 'shopper') { shopperChanged = true; stale(); }
    else progress();
    maybeCompare();
  });
  doc.addEventListener('fynd:item-change', (event) => {
    if (event && event.detail && event.detail.by === 'shopper') stale(); else progress();
    maybeCompare();
  });
  /* Fynd did the work, or the shopper confirmed what it found: compare at once,
     once for each item and garment — by hand, Compare sizes is still the shopper's.

     Which comparison: the item by its stable identity (Fynd's product id, or
     the address the server read when it holds none — FindFitItem.identity)
     and its kind, beside the garment kept — saved, by its kind; this
     visit's, by its product, label size and measurements. One comparison
     per key: claimed while it runs (inFlightKey), done once it answered
     (autoDone), or failed (failedKey) — a failure is retried by Compare
     sizes, never in a loop. Any change by the shopper (stale) clears both. */
  let autoDone = '';
  let failedKey = '';
  let inFlightKey = '';
  /* the item a label can be estimated against: one of Fynd's records, by its id (or null) */
  const itemRecord = () => (Item() && Item().recordId ? Item().recordId() : null);
  /* a garment kept by its label: what step 2 needs of the item is only that its lookup has answered —
     a record is asked about (estimate=1); anything else can only be said to have no size available */
  const labelItemReady = () => usingLink() && !['loading', 'error'].includes(linkState());
  /* an item whose lookup answered but that can't be compared garment to garment (no checked
     garment chart, a body chart only, a chart that can't be read): said to have no size available */
  const UNSUPPORTED = ['unavailable', 'body-only', 'incomplete'];
  /* never while the item waits for the shopper's answers on how its chart is measured: those rows are the one next step */
  const itemUnsupported = () => usingLink() && UNSUPPORTED.includes(linkState()) && !(Item() && Item().methodsWanted && Item().methodsWanted());
  function compareKey() {
    const item = Item();
    /* an item with nothing to compare (no source) is still one product: its record, else its page */
    const page = item && item.product && item.product() ? item.product().url || null : null;
    const id = item && item.identity ? item.identity() || (itemRecord() ? `record:${itemRecord()}` : page ? `page:${page}` : null) : null;
    const ref = global.FindFitReference && global.FindFitReference.choice ? global.FindFitReference.choice() : null;
    if (!id || !ref || !ref.garment) return null;
    const a = ref.garment.anchor || {};
    /* a saved garment by its kind and what it now holds: measurements saved on the fit profile since
       (read again on the way back to this tab) are another comparison, never the last one's answer */
    const garment = ref.source === 'saved' ? ['saved', ref.type, a.size || null, a.measurements || null, a.alternates || null]
      : ['visit', ref.type, a.product ? (a.product.url || a.product.name || null) : null, a.brand || null, a.size || null, a.measurements || null, a.alternates || null];
    return JSON.stringify([id, item.version ? item.version() : null, item.type(), garment]);
  }
  /* a garment typed by hand but not yet kept: the comparison keeps it first,
     by the form's own checks (keepTypedGarment) — its key is the item's until then */
  function typedKey() {
    const item = Item();
    const id = item && item.identity ? item.identity() : null;
    return id ? JSON.stringify([id, item.version ? item.version() : null, item.type(), 'typed']) : null;
  }
  function maybeCompare() {
    /* never before step 2 is open, nor with a garment Fynd can't (yet) use: the garment first, then the item */
    const refNow = referenceState();
    if (busy || !stepTwo || !usingLink() || !opens(refNow) || !(itemState() === 'ready' || (!refNow.ok && labelItemReady()) || itemUnsupported())) return;
    const g = garmentState();
    if (g !== 'saved' && g !== 'ready' && g !== 'filled') return;
    const key = g === 'filled' ? typedKey() : compareKey();
    if (!key || key === autoDone || key === failedKey || key === inFlightKey) return;
    inFlightKey = key;
    global.setTimeout(() => {
      /* still the same two, and nothing running: compare them */
      if (busy || (garmentState() === 'filled' ? typedKey() : compareKey()) !== key) { if (inFlightKey === key) inFlightKey = ''; maybeCompare(); return; }
      if (form.requestSubmit) form.requestSubmit(); else submit.click();
    }, 0);
  }

  function itemWords(c) {
    const type = Candidate.TYPE_LABELS[c.type].toLowerCase();
    const named = [c.brand, c.name].filter(Boolean).join(' · ');
    return named ? `${named} — size ${c.size}` : `The ${type} you’re considering — size ${c.size}`;
  }

  /* the garment typed in but not yet kept: kept now, by the form's own
     button, so its own checks run; resolves once it is kept, or not */
  function keepTypedGarment() {
    return new Promise((resolve) => {
      let done = false;
      const finish = () => { if (!done) { done = true; doc.removeEventListener('fynd:reference-change', onChange); resolve(garmentState() === 'ready' || garmentState() === 'saved'); } };
      const onChange = () => global.setTimeout(finish, 0);
      doc.addEventListener('fynd:reference-change', onChange);
      $('ffr-use').click();
      /* a form that didn't read says so beside its fields, and keeps nothing */
      global.setTimeout(finish, 400);
    });
  }

  function outcomeOf(verdict) {
    return verdict === 'recommended' ? 'ok' : verdict === 'closest-mismatch' || verdict === 'no-match' ? 'no_match' : verdict === 'error' ? 'error' : 'insufficient';
  }
  function noteReference(ref) {
    metrics.event('reference_ready');
    metrics.event(ref && ref.source === 'saved' ? 'reference_ready_saved' : `reference_ready_${(ref && ref.how) || 'manual'}`);
  }

  /* After a comparison that set sizes beside the garment: "Bought it? Tell
     Fynd how it fit" (assets/fit-feedback-form.js), saved through the fit
     profile's own feedback. Only the sizes the server compared are offered;
     the size it recommended, when the decision was OK, is the default. */
  const feedbackBox = $('ff-feedback');
  const Feedback = global.FitFeedbackForm;
  function hideFeedback() { if (feedbackBox) { feedbackBox.replaceChildren(); feedbackBox.hidden = true; } }
  const feedbackApi = {
    signedIn: async () => {
      const A = global.Account;
      if (!A.state()) await A.load();
      const st = A.state();
      return Boolean(st && st.signedIn);
    },
    read: async () => asProblem(await global.Account.fitProfile.feedback.read()),
    consent: async () => asProblem(await global.Account.fitProfile.feedback.consent({ store: true })),
    add: async (entry) => asProblem(await global.Account.fitProfile.feedback.add(entry))
  };
  function asProblem(r) {
    if (r && r.ok) return r;
    return { ok: false, problem: { kind: r && r.status === 401 ? 'sign-in' : 'server', errors: (r && r.data && Array.isArray(r.data.errors)) ? r.data.errors : [] } };
  }
  function offerFeedback(got, ctx) {
    if (!feedbackBox || !Feedback || !global.Account) return;
    const c = got && got.ok && got.data && got.data.comparison;
    const d = got && got.ok && got.data && got.data.decision;
    const sizes = c && Array.isArray(c.sizes) ? c.sizes.map((x) => x && x.size).filter((x) => typeof x === 'string') : [];
    if (!sizes.length) { hideFeedback(); return; }
    Feedback.mount(feedbackBox, Object.assign({ sizes, recommendedSize: d && d.outcome === 'OK' ? d.size : null }, ctx), feedbackApi, { signInHref: 'account.html' });
  }

  /* Why no size is given, in one plain sentence (FitCompare.showEstimate's ctx.why) — said once, in
     the result, not again on the item's card. Only what is certain: the server's own answer (its
     decision, or why it wouldn't estimate: api/_sizing/estimate.js REASONS, by code) and what the
     item is (a record not yet checked, a body-size chart, no chart). Nothing about sizes is worked
     out here. Null when there is nothing certain to add to the neutral line. */
  const ESTIMATE_SAYS = {
    'no-record': 'Fynd doesn’t have size information for the exact garment you own, so it can’t estimate a size from its label.'
  };
  /* What a chart from another shop needs of the garment, said plainly: an imported chart is compared
     on the chest, the length, and the sleeve from the centre back or the shoulders at their broadest —
     never a seam measurement, since how its sleeves are attached isn't known (assets/fit-candidate.js
     readChart). The fit profile page records them under "Measured another way" (assets/fit-profile-ui.js),
     and the Fynd extension with a garment kept in it. Said once, in the result */
  const LABEL_ONLY_CHART = {
    visit: 'This item’s chart can only be compared with your garment’s own measurements, and a size on a label isn’t one. A chart from another shop needs your garment’s chest, its length, and its sleeve from the centre back or its shoulders at the broadest point. Save your garment with them on your fit profile (under “Measured another way”), or measure it in the Fynd extension. This item stays here meanwhile.',
    saved: 'This item’s chart can only be compared with your garment’s own measurements, and a size on a label isn’t one. A chart from another shop needs your garment’s chest, its length, and its sleeve from the centre back or its shoulders at the broadest point. Add them to your garment on your fit profile, under “Measured another way”. This item stays here meanwhile.'
  };
  /* said with every answer about a chart whose methods the shopper's answers set (FindFitItem.methodsBy) */
  const methodsNote = (item) => (item && typeof item.methodsBy === 'function' && item.methodsBy() === 'shopper' ? item.METHODS_BY_SHOPPER : null);
  /* The measurements the server says would let the two garments be compared, taken the way this chart
     takes them (api/_sizing/select-measurements.js request, the comparison's measurementRequest): named
     here, and where each can be recorded — never asked for on this page, never estimated. Null when none */
  function measureMoreWhy(got, ref) {
    const ask = got && got.ok && got.data && got.data.measurementRequest;
    const dims = ask && Array.isArray(ask.dimensions) ? ask.dimensions.filter((d) => d && typeof d.label === 'string') : [];
    if (!dims.length) return null;
    const names = dims.map((d) => d.label.toLowerCase());
    const list = names.length < 2 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
    const them = names.length < 2 ? 'it' : 'them';
    const where = ref && ref.source === 'saved'
      ? ` Add ${them} to your garment on your fit profile, under “Measured another way”. This item stays here meanwhile.`
      : ` Add ${them} to your garment in the Fynd extension and press Use in Find Fit again, or save your garment with ${them} on your fit profile.`;
    return `These garments don’t share enough measurements taken the same way yet. Your garment’s ${list} — measured the way this chart measures — would let Fynd compare them.${where}`;
  }
  function whyNoSize(o) {
    const item = Item();
    const state = linkState();
    const product = (item && item.product && item.product()) || {};
    const targetBrand = product.recordBrand || product.brand || null;
    const theirs = targetBrand ? `${targetBrand}’s` : 'The brand’s';
    /* the item's published numbers not yet checked: a record Fynd holds but no one has checked, or the
       server's own decision saying so of the item (reason unverified-data, side target) */
    const decisionReasons = o.decision && Array.isArray(o.decision.reasons) ? o.decision.reasons.filter((r) => r && typeof r.code === 'string') : [];
    const held = Boolean(item && item.held && item.held()) || decisionReasons.some((r) => r.code === 'unverified-data' && r.side === 'target');
    const est = o.est && o.est.ok && o.est.data && typeof o.est.data.estimate === 'object' ? o.est.data.estimate : null;
    const reasons = est && est.eligible === false && Array.isArray(est.reasons) ? est.reasons.filter((r) => r && typeof r.code === 'string') : [];
    const ownedBrand = (est && est.owned && typeof est.owned.brand === 'string' && est.owned.brand) || (o.owned && typeof o.owned.brand === 'string' && o.owned.brand) || null;
    const ownedUnchecked = reasons.some((r) => r.code === 'unverified-data');
    if (held && ownedUnchecked) {
      return 'We haven’t checked the published size charts for both garments yet, so we won’t guess your size. You can inspect the published measurements below.';
    }
    if (held) return `We haven’t checked ${targetBrand ? theirs : 'the brand’s'} published size chart for this item yet, so we won’t guess your size. You can inspect the published measurements below.`;
    if (ownedUnchecked) return `We haven’t checked ${ownedBrand ? `${ownedBrand}’s` : 'the'} published size chart for your garment yet, so we won’t guess your size.`;
    if (reasons.length) {
      const r = reasons[0];
      return ESTIMATE_SAYS[r.code] || (typeof r.message === 'string' ? r.message : null);
    }
    const outcome = o.decision && typeof o.decision.outcome === 'string' ? o.decision.outcome : null;
    if (outcome === 'NO_MATCH') return 'None of this item’s sizes meets the current fit criteria.';
    if (outcome === 'INSUFFICIENT_DATA') {
      return o.kind === 'estimate' ? 'Fynd doesn’t have enough matching size information for these two garments to estimate a size.'
        : 'These garments don’t share enough measurements taken the same way for a reliable size recommendation.';
    }
    if (state === 'body-only') return 'This item has only a body-size chart, which describes the wearer rather than the garment, so it can’t be set beside your garment’s measurements.';
    if (state === 'unavailable') return 'Fynd doesn’t have this item’s size chart.';
    if (state === 'incomplete') return 'This item’s size chart can’t be read reliably enough to compare.';
    /* a garment chart the shopper brought (pasted, or handed over by the extension), beside a garment kept by
       its label: the chart needs the garment's own measurements, which step 1 never asks for — so the
       two ways a measured garment reaches Find Fit (a saved garment in use: its fit profile only) */
    if (o.labelOnly && state === 'assisted') return LABEL_ONLY_CHART[o.owned && o.owned.source === 'saved' ? 'saved' : 'visit'];
    if (o.labelOnly) return 'Fynd can estimate a size from your garment’s label only for items it holds size information for.';
    return null;
  }

  /* The server's own reason that a saved garment's chart (the finished garment) can't be set beside the
     item's (the body each size is for): one explanation naming both, under a heading that says what the
     item's guide is for instead, and — where the guide has the chest finder — a line naming the
     disclosure it is folded under (find-fit-item.js chestFinder).
     Never a size, a match or a fit. Only for that reason, with each chart the server's own answer names being of that
     kind; null for anything else, whose reasons are said as they are */
  function chartsDiffer(p) {
    const code = p && Array.isArray(p.reasons) && p.reasons[0] ? p.reasons[0].code : null;
    const of = (s, measures) => Boolean(s && typeof s.brand === 'string' && s.brand && s.chart && s.chart.measures === measures);
    if (code !== 'body-vs-garment' || !of(p.reference, 'finished-garment') || !of(p.target, 'body')) return null;
    const { brand } = p.target;
    const item = Item();
    return {
      title: `Find Your ${brand} Size`,
      why: `${brand} publishes body measurements, while your saved ${p.reference.brand} chart describes the finished garment. They cannot be compared directly.`,
      tip: item && item.hasChestFinder && item.hasChestFinder() ? `Open “Know your chest measurement?” below to check where your measurement falls in ${brand}’s published body-size ranges.` : null
    };
  }

  /* Beneath that reason, how to read the item's own published chart by hand — only for what the chart is
     and publishes (FindFitItem.chartUse), and never after the server compared the two garments' own
     measurements: its answer stands alone. What to do, never the reason again; it changes nothing the
     server said. The brand only as the product names it, never a shop's or host's name */
  const TIPS = {
    body: (brand) => `Measure around the fullest part of your chest, then find the ${brand ? `${brand} ` : ''}size range that includes your measurement.`,
    garment: () => 'Tip: Compare these measurements with a garment you own that fits well. Make sure both garments are measured using the same method.'
  };
  function tipFor(item) {
    const tip = item.chartUse ? TIPS[item.chartUse()] : null;
    const product = (item.product && item.product()) || {};
    return tip ? tip(product.recordBrand || product.brandSaid || null) : null;
  }

  /* the item from its link: every size, one request */
  async function compareLink() {
    const garment = garmentState();
    const refState = referenceState();
    if (!stepTwo || !opens(refState)) { inFlightKey = ''; progress(); return; }
    const itemOk = itemState() === 'ready' || (!refState.ok && labelItemReady()) || itemUnsupported();
    if (garment === 'empty' || garment === 'mismatch' || !itemOk) { inFlightKey = ''; progress(); if (garment === 'empty') showErrors([], true); return; }
    clearErrors();
    busy = true;
    submit.disabled = true;
    submit.textContent = 'Comparing…';
    submit.setAttribute('aria-busy', 'true');
    try {
      if (garment === 'filled' && !(await keepTypedGarment())) {
        /* the garment didn't read: its own fields say why; the shopper fixes it and
           compares — never asked again by itself while it still doesn't read */
        failedKey = typedKey() || '';
        return;
      }
      const ref = global.FindFitReference.choice();
      if (!ref) return;
      const key = compareKey();
      inFlightKey = key || '';
      const ask = ++latest;
      const item = Item();
      const product = item.product() || {};
      if (global.FindFitSave) global.FindFitSave.hide();
      if (global.FindFitMeasureMore) global.FindFitMeasureMore.hide();
      hideFeedback();
      result.hidden = false;
      result.dataset.state = 'loading';
      const direct = refState.ok && itemState() === 'ready';
      /* the item is named once, in its header right above: the result card doesn't repeat it */
      compare.hidden = false;
      compare.dataset.verdict = 'loading';
      compare.replaceChildren(el('h3', 'fit-compare-title', direct ? 'Comparing…' : 'Checking…'),
        el('p', 'size-chart-loading', direct ? 'Setting every size beside your garment…' : 'Asking Fynd what it can say about this item’s sizes…'));
      progress();
      metrics.event('comparison_started');
      noteReference(ref);
      $('fit-result-title').focus({ preventScroll: true });
      result.scrollIntoView({ block: 'start', behavior: 'auto' });
      const sizing = global.Account.sizing;
      const src = item.source() || {};
      const reference = { type: ref.type, garment: ref.garment };
      /* a garment kept by its label: never compared garment to garment — the server's body-size
         estimate for this exact item, when it is one of Fynd's records; nothing asked otherwise */
      if (!refState.ok || itemState() !== 'ready') {
        let est = null;
        /* asked only for a label, of an item that is one of Fynd's records: a reference garment set
           beside an item that can't be compared garment to garment gets no estimate in its place */
        const target = refState.ok ? null : itemRecord();
        let body = null;
        if (target && sizing.estimate) {
          body = Object.assign(ref.source === 'saved' ? { referenceType: ref.type } : { reference }, refState.label && refState.label.recordId ? { ownedRecordId: refState.label.recordId } : {});
          try { est = await sizing.estimate(target, body); } catch (err) { est = { ok: false, status: 0, data: null }; }
        }
        if (ask !== latest) { result.hidden = true; delete result.dataset.state; return; }
        const estDecision = target && est && est.ok && est.data ? est.data.decision : null;
        const why = whyNoSize({ est: target ? est : null, decision: estDecision, kind: 'estimate', owned: refState.label || null, labelOnly: !refState.ok && !target });
        /* beside the verified answer, when there is none yet: what the unchecked store charts say
           (api/_sizing/preliminary.js), under its own label. It never replaces a verified size, a
           verified "no size", or an error: the server sends one only when none of those stands */
        const early = target && est && est.ok && est.data && est.data.preliminary ? est.data.preliminary : null;
        const checkSize = async (size) => {
          const one = await sizing.estimate(target, Object.assign({}, body, { targetSize: size }));
          const p = one && one.ok && one.data ? one.data.preliminary : null;
          return p && p.sizeCheck ? { check: p.sizeCheck } : { error: one && one.data && typeof one.data.error === 'string' ? one.data.error : null };
        };
        if (early && global.FitCompare.showPreliminary(early, compare, { check: checkSize, chart: item.recordChart ? item.recordChart(target) : null })) {
          /* the item's whole chart steps back only when the server set a size beside the garment, or the
             result itself shows the item's garment chart (its card's copy is then out of view: styles.css) */
          const compared = global.FitCompare.hasBreakdown(early) || Boolean(compare.querySelector('.ff-garment'));
          if (item.showChart) item.showChart({ open: !compared, compared, size: null });
          autoDone = key || '';
          failedKey = '';
          result.dataset.state = 'done';
          /* no verified size was given: counted as before */
          metrics.completed('insufficient');
          return;
        }
        const differ = chartsDiffer(early);
        const detail = !differ && early && Array.isArray(early.reasons) && early.reasons[0] && typeof early.reasons[0].message === 'string' ? early.reasons[0].message : null;
        const shown = global.FitCompare.showEstimate(target ? est : null, compare, Object.assign({ owned: refState.label || null, why, detail, tip: tipFor(item), methodsNote: methodsNote(item) }, differ));
        if (shown === 'error') { if (item.showChart) item.showChart({ open: true, size: null }); failedKey = key || ''; result.dataset.state = 'error'; metrics.completed('error'); return; }
        /* no recommended size: the item's own published chart opened to read — and an estimate's
           own size (the server's OK decision, as FitCompare checked it) marked on it */
        if (item.showChart) item.showChart({ open: true, size: shown === 'estimate' && estDecision ? estDecision.size : null });
        autoDone = key || '';
        failedKey = '';
        result.dataset.state = 'done';
        metrics.completed(shown === 'estimate' ? 'ok' : 'insufficient');
        return;
      }
      let got = null;
      try {
        if (src.mode === 'record') {
          got = ref.source === 'saved' && ref.isDefault ? await sizing.compare(src.productId) : await sizing.compareWith(src.productId, reference);
        } else {
          got = await sizing.compareChart(Object.assign({}, src.chart, { type: item.type() }), ref.source === 'saved' ? { referenceType: ref.type } : { reference });
        }
      } catch (err) { got = null; }
      /* the selections changed while it ran: this answer is for something no longer chosen */
      if (ask !== latest) { result.hidden = true; delete result.dataset.state; return; }
      if (!got || !got.ok) {
        /* failed: said so, never shown as a comparison, and Compare sizes tries again */
        failedKey = key || '';
        if (got) global.FitCompare.showAnswer(got, compare, { unsaved: ref.source === 'visit' ? reference : null, basis: typeof item.basis === 'function' ? item.basis() : null });
        else {
          compare.replaceChildren(el('h3', 'fit-compare-title', 'The comparison didn’t go through'), el('p', null, 'Fynd couldn’t reach its sizing service just now. Press Compare sizes to try again.'));
          compare.dataset.verdict = 'error';
        }
        result.dataset.state = 'error';
        metrics.completed('error');
        return;
      }
      autoDone = key || '';
      failedKey = '';
      /* a size only from the server's own OK decision on a garment-to-garment answer: anything else
         (INSUFFICIENT_DATA, NO_MATCH, another result type) is one neutral line, no closest size and
         nothing to measure — the item and its store link stay where they are */
      const decided = got.data && got.data.decision;
      if (!(decided && decided.outcome === 'OK' && got.data.resultType === 'garment-comparison')) {
        const more = decided && decided.outcome === 'INSUFFICIENT_DATA' ? measureMoreWhy(got, ref) : null;
        global.FitCompare.showEstimate(null, compare, { why: more || whyNoSize({ decision: decided, kind: 'garment' }), methodsNote: methodsNote(item) });
        if (item.showChart) item.showChart({ open: true, size: null });
        result.dataset.state = 'done';
        metrics.completed(outcomeOf(decided && decided.outcome === 'NO_MATCH' ? 'no-match' : 'insufficient'));
        /* the garment described here may still be saved, as after any comparison: that offer is about the garment, not a size */
        if (global.FindFitSave) global.FindFitSave.offer();
        return;
      }
      global.FitCompare.showAnswer(got, compare, { unsaved: ref.source === 'visit' ? reference : null, basis: typeof item.basis === 'function' ? item.basis() : null, methodsNote: methodsNote(item) });
      if (item.showChart) item.showChart({ open: false, size: null });
      offerFeedback(got, {
        productId: src.mode === 'record' ? src.productId : null,
        product: src.mode === 'chart' && src.chart ? { url: src.chart.url, brand: product.brand, name: product.name } : null,
        category: item.type(),
        referenceType: ref.source === 'saved' ? ref.type : null
      });
      result.dataset.state = 'done';
      metrics.completed(outcomeOf(compare.dataset.verdict));
      if (global.FindFitSave) global.FindFitSave.offer();
    } finally {
      busy = false;
      inFlightKey = '';
      submit.disabled = false;
      submit.removeAttribute('aria-busy');
      progress();
      /* a change made while it ran: compared now */
      global.setTimeout(maybeCompare, 0);
    }
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (busy) return;
    /* step 1 only (Enter in the garment's fields), or a garment Fynd can't use: nothing is compared */
    const refNow = referenceState();
    if (!stepTwo || !opens(refNow)) { progress(); return; }
    if (usingLink()) { await compareLink(); return; }
    /* no item found yet, and no hand entry on this page: nothing to compare */
    if (!handEntry()) { progress(); return; }
    /* a garment kept by its label and an item typed by hand: no record of the item to estimate
       from, so no size — said plainly, nothing sent */
    if (!refNow.ok) {
      dropResult();
      result.hidden = false;
      if ($('fit-result-product')) $('fit-result-product').textContent = 'The item you entered';
      global.FitCompare.showEstimate(null, compare, { owned: refNow.label, storeUrl: null });
      result.dataset.state = 'done';
      progress();
      return;
    }
    const read = Candidate.readCandidate(raw());
    const garment = garmentState();
    if (read.errors.length) { showErrors(read.errors, garment === 'empty'); progress(); return; }
    /* nothing is sent unless the item itself is ready (the form's Enter, or a press past
       aria-disabled): without a chest, the form keeps saying it is needed and focus goes to it;
       with too few measurements, it says how many more and focus goes to the first one empty */
    const item = itemState();
    if (item !== 'ready') {
      clearErrors();
      progress();
      const at = item === 'no-chest' ? $('ffc-m-chestWidth')
        : item === 'few' ? DIMS.map((d) => $(`ffc-m-${d}`)).find((n) => n && !n.value.trim()) : null;
      if (at) at.focus();
      return;
    }
    if (garment === 'empty') { showErrors([], true); progress(); return; }
    clearErrors();
    busy = true;
    submit.disabled = true;
    submit.textContent = 'Comparing…';
    submit.setAttribute('aria-busy', 'true');
    try {
      if (garment === 'filled' && !(await keepTypedGarment())) {
        const first = refArea.querySelector('.ffr-error.show');
        const control = first && $(first.id.replace(/-error$/, ''));
        if (control && control.focus) control.focus();
        return;
      }
      const ask = ++latest;
      const candidate = read.candidate;
      if (global.FindFitSave) global.FindFitSave.hide();
      if (global.FindFitMeasureMore) global.FindFitMeasureMore.hide();
      hideFeedback();
      result.hidden = false;
      result.dataset.state = 'loading';
      if ($('fit-result-product')) $('fit-result-product').textContent = itemWords(candidate);
      compare.hidden = false;
      compare.dataset.verdict = 'loading';
      compare.replaceChildren(el('h3', 'fit-compare-title', 'Comparing…'), el('p', 'size-chart-loading', 'Setting this item beside your garment…'));
      progress();
      $('fit-result-title').focus({ preventScroll: true });
      result.scrollIntoView({ block: 'start', behavior: 'auto' });
      const reference = global.FindFitReference ? global.FindFitReference.unsaved() : null;
      metrics.event('comparison_started');
      metrics.event('candidate_ready_manual');
      noteReference(global.FindFitReference && global.FindFitReference.choice ? global.FindFitReference.choice() : null);
      const got = await global.FitCompare.showCandidate(candidate, compare, () => ask === latest, reference ? { reference } : {});
      if (ask === latest) {
        if (global.FindFitMeasureMore) global.FindFitMeasureMore.show(got && got.ok ? got.data : null);
        const chosen = !reference && global.FindFitReference && global.FindFitReference.choice ? global.FindFitReference.choice() : null;
        offerFeedback(got, {
          product: candidate.url ? { url: candidate.url, brand: candidate.brand, name: candidate.name } : null,
          category: candidate.type,
          referenceType: chosen && chosen.source === 'saved' ? chosen.type : null
        });
        metrics.completed(outcomeOf(compare.dataset.verdict));
        result.dataset.state = got && got.ok ? 'done' : 'error';
        if (got && got.ok && global.FindFitSave) global.FindFitSave.offer();
      }
    } finally {
      busy = false;
      submit.disabled = false;
      submit.textContent = BUTTON_TEXT;
      submit.removeAttribute('aria-busy');
      progress();
    }
  });

  applyType();
  progress();
  /* the first time the shopper types the item by hand */
  let candidateOnce = false;
  form.addEventListener('input', (e) => { if (!candidateOnce && e.target && e.target.closest && e.target.closest('#ff-manual')) { candidateOnce = true; metrics.event('candidate_started'); } });
  global.FindFitManual = { read: () => Candidate.readCandidate(raw()), progress };
})(typeof window !== 'undefined' ? window : globalThis);
