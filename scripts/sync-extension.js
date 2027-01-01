#!/usr/bin/env node
/* =========================================================
   Fynd — copy the shared sizing code into the browser extension

   Chrome loads an unpacked extension from its own folder only, so the
   extension carries copies of seven files the site and server use:

     assets/sizing-tables.js   how a size table is recognised and labelled
     assets/chart-reading.js   how a chart's headings and cells are read
     assets/fynd-payload.js    the chart payload, checked both ways
     assets/size-chart.js      how a chart is drawn
     assets/fit-feedback-form.js  "Bought it? Tell Fynd how it fit" under a
                               result: makes no request, is handed api.js
     assets/fit-profile-schema.js the Fit Profile's rules, so a reference
                               garment saved in this browser is checked as
                               the server will read it (references.js)
     assets/garment-families.js  garment families and subtypes: what a
                               product is, for sizing (extract.js, the panel)

   No comparison code is copied: the extension never compares. Fynd's
   server does (api/_sizing/engine.js), when the panel asks it.

   Run after changing any of them:  node scripts/sync-extension.js
   test-extension fails while a copy differs from its original.
   ========================================================= */

'use strict';

const fs = require('fs');
const path = require('path');

const REPO = path.join(__dirname, '..');
const SHARED = ['sizing-tables.js', 'chart-reading.js', 'fynd-payload.js', 'size-chart.js', 'fit-feedback-form.js', 'fit-profile-schema.js', 'garment-families.js'];

function sync() {
  fs.mkdirSync(path.join(REPO, 'extension/vendor'), { recursive: true });
  SHARED.forEach((name) => fs.copyFileSync(path.join(REPO, 'assets', name), path.join(REPO, 'extension/vendor', name)));
}

if (require.main === module) {
  sync();
  console.log(`Copied ${SHARED.join(', ')} into extension/vendor/.`);
}

module.exports = { SHARED, sync };
