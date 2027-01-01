# Fit panel fixtures

Invented pages for the Fit panel's browser tests. Every page carries a FIXTURE
banner. None is a copy of a real retailer's page, and none of their
measurements is a real product's.

- **The top-level pages** (`garment-tee.html`, `body-chart.html`,
  `unlabelled.html`, `no-chart.html`, `item-size-chart.html`,
  `heading-blocks.html`, `sections.html`, `software-claim.html`,
  `chart-button-hoodie.html`, `size-guide-variants.html`) are used by
  `scripts/test-fit-panel-browser.js`, which runs headless, together with
  `scripts/fixtures/extension-panel/`. `chart-button-hoodie.html` keeps its
  chart only in a dialog opened by a "Size Chart" button beside the size
  selector (shaped like the way some shops, Ralph Lauren among them, show
  theirs); `?mode=` switches what the button and the dialog do (a garment
  chart, a Body Size chart, a shell that never fills, a move to another
  product, two controls, a link away, a form-submitting button, none).
  `size-guide-variants.html` is one product whose guide control takes a
  different shape in each `?control=` (an icon named only by `aria-label`,
  `aria-labelledby`, a custom element, open and closed shadow DOM,
  `aria-controls`, an in-page link, an unrelated product's own guide, help
  links) and whose guide shows a different chart in each `?chart=` (garment,
  body, body-named columns, both, one that says neither).
- **`shop/`** is used by `scripts/test-fit-panel-real-chrome.js`, in a visible
  Chrome clicked through its toolbar button. These are shaped like shop pages:
  structured product data with size variants, size buttons, and a size guide
  that is built only when opened (a `<dialog>` with Body and Product tabs).

Passing these tests shows the panel works on pages shaped like these. It
doesn't show that any live retailer page works: that is
`node scripts/test-fit-panel-real-chrome.js --live <url> …`, run where
retailers can be reached.
