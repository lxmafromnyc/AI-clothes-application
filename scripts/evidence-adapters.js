/* =========================================================
   Fynd — retailer adapters for scripts/capture-evidence.js

   Each adapter says, for one retailer and market, exactly how its
   product page and size guide are driven and how each captured state is
   proved to be the state asked for. Nothing is assumed to carry over
   from one retailer to another: a retailer without an adapter here is
   refused, and an adapter is used only for the brand and region it
   names.

   uniqlo-us — every selector below was read from UNIQLO US's own Size
   Guide drawer as captured on 2026-11-28 (scripts/fixtures/fit-panel/
   shop/uniqlo-*.html, the drawer's outerHTML as rendered). They are
   tested against local fixtures only; no live page is read until a
   person enables UNIQLO in page-access.js DOMAINS after reviewing its terms:
     * the drawer          [data-testid="ITODrawer"]
     * its two tabs        [data-testid="ITOSegmentedButton"], named
                           "Product Size" and "Body Size"; the selected
                           one carries the class ito-white-bg
     * what each tab says  "The dimensions shown below are the actual
                           measurements of the product." / "… are body
                           size measurements that correspond with a
                           product's size."
     * the unit switch     radios #drawer-unit-inch and #drawer-unit-cm
                           (name drawer-measurement-unit)
     * the opener          an element whose whole text is "Size Guide"
     * Product ID          the product page's line "Product ID: …", which
                           may list more than one number
   If UNIQLO changes any of these, a capture fails its checks and says
   which; it never captures a state it could not prove.

   Used by scripts/capture-evidence.js and scripts/test-evidence-capture.js.
   ========================================================= */

'use strict';

const ADAPTERS = {
  'uniqlo-us': {
    id: 'uniqlo-us',
    brand: 'UNIQLO',
    region: 'US',
    opener: { exactText: 'Size Guide' },
    drawer: '[data-testid="ITODrawer"]',
    tabButton: '[data-testid="ITOSegmentedButton"]',
    tabSelectedClass: 'ito-white-bg',
    tabs: { product: 'Product Size', body: 'Body Size' },
    tabSays: {
      product: 'The dimensions shown below are the actual measurements of the product.',
      body: 'The dimensions shown below are body size measurements that correspond with a product\'s size.'
    },
    unitRadio: { in: '#drawer-unit-inch', cm: '#drawer-unit-cm' },
    /* the product page's own label; numbers only, commas between */
    productIdPattern: 'Product ID:?\\s*([0-9][0-9,\\s]*[0-9])',
    /* the five product-specific states, in the order they are captured */
    states: [
      { state: 'product-page', page: 'product-page', tab: null, unit: null },
      { state: 'product-size-in', page: 'size-guide', tab: 'product', unit: 'in' },
      { state: 'product-size-cm', page: 'size-guide', tab: 'product', unit: 'cm' },
      { state: 'body-size-in', page: 'size-guide', tab: 'body', unit: 'in' },
      { state: 'body-size-cm', page: 'size-guide', tab: 'body', unit: 'cm' }
    ]
  }
};

/* The adapter for a record: its brand and region must be the adapter's. */
function adapterFor(record, id) {
  const a = id ? ADAPTERS[id] : Object.values(ADAPTERS).find((x) => record && x.brand === record.brand && x.region === record.region);
  if (!a) return null;
  if (!record || record.brand !== a.brand || record.region !== a.region) return null;
  return a;
}

module.exports = { ADAPTERS, adapterFor };
