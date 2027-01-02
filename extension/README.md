# Fynd for Chrome: the Fit panel (MVP)

A Manifest V3 Chrome extension for shopping on a computer. On a clothing
product page, click Fynd's toolbar button and Chrome's side panel opens beside
the page. Once it has read the chart, everything is on one page: the
product, its measurements, your garment, and **Compare**. It goes through:

1. **Product.** Fynd reads the product: its name, brand, colour, code and the
   sizes on offer. You correct it where it's shown. You're asked to confirm it
   as its own step only when Fynd can't tell what kind of garment it is.
   Choosing the kind there goes straight on to the measurements. A press of
   Fynd's toolbar button or its on-page button never adds a step of its own:
   a product whose name says its kind goes straight on, and only a name that
   says no kind asks. Tops (T-shirts, polos, shirts, hoodies, sweatshirts,
   sweaters, cardigans), outerwear (jackets, coats, blazers) and bottoms
   (pants, jeans, sweatpants, shorts), singular or plural ("Sweatpant",
   "Relaxed Pant", "90s Relaxed Jean", "Sweat Short"), are each recognised by
   their name (`assets/garment-families.js`). Footwear is the one kind Fynd
   doesn't compare: one card, "Footwear isn't supported — Fynd compares
   clothing measurements only.", no kind asked and nothing compared.
2. **Measurements.** Fynd finds the size tables on the page and says whether
   each one measures the **finished garment**, the **body**, or doesn't say.
   It uses the open chart straight away when one garment chart is clearly it
   and Fynd's own reading is enough.

   Otherwise you choose a table. One that needs Fynd's AI is sent only when
   you press **Use this chart**. A body chart is never used as the garment's.
   With no chart, you can enter the measurements by hand.
3. **Review.** A one-line summary says what was read: the sizes, the
   measurements, and the unit, including when it comes from the page's own
   CM/IN switch. The values are behind **Check the measurements**, which
   opens when anything needs your confirmation. You correct anything wrong,
   and say how the chart measures each one. Anything Fynd can't tell stays
   unknown and is never guessed.
4. **Your garment.** You choose a garment you own. **No Fynd account is
   needed.**
   - **Saved in this browser.** You add one here and measure it laid flat,
     garment measurements only, never body sizes. You can measure it the way
     this chart does: length or sleeve from the centre back, or shoulders
     across the broadest part. You can also say how its sleeves are attached.
     It's checked by the Fit Profile's own rules and kept in
     `chrome.storage.local` (`extension/references.js`). It isn't synced or
     saved to any account. You can keep several, of any kind, each under its
     own id: saving a new one never replaces another, and an edit changes only
     the garment being edited. It reaches Fynd only inside the comparison request
     that uses it.
   - **On your Fynd fit profile.** Signed in, these are listed too, read with
     your own session. A missing measurement this chart needs can be added
     here and saved to that garment.

   **Compare** works only when the garment has at least three measurements
   taken the same way as this chart's, chest among them. Otherwise the panel
   says what's missing and lets you measure it. A measurement from a seam
   (shoulders seam to seam, sleeve from the shoulder seam) never counts,
   because a page never says how its product's sleeves are attached.

   **Compared on your click alone.** Fynd can compare without you pressing
   **Compare**, once per click of Fynd's toolbar button. That happens only
   when the click is fresh and Fynd chose and read the chart on its own:
   - garment measurements, every method and the unit stated by the chart,
     nothing marked to check, and no AI reading;
   - the page is one product;
   - your garments have loaded and the one picked can be compared.

   Anything else waits for **Compare**. Reopening the panel, **Read the page
   again** and redraws never compare on their own. The result names the
   garment it was set beside, and says it was compared automatically.
5. **Results.** **Fynd's server** compares every size with that garment in
   **one request**, using the same engine and decision rules as Find Fit on
   the site. The size comes first, and every size's differences sit behind a
   fold. The panel shows the server's answer as it is. It never ranks, scores
   or recommends anything itself.

It is a first version, loaded unpacked. It isn't on the Chrome Web Store.

**What has been verified, and what hasn't** (details under [Tests](#tests)):

- **Verified:** the whole workflow, in a real, visible Chrome, with the
  extension as shipped. That covers:
  - a real click on the toolbar button;
  - a real Fynd session cookie, sent with the extension's requests to Fynd's
    API under its production name (answered by Fynd's own handlers on the test
    machine);
  - **synthetic shop pages** served from that machine.
- **Read on a live page, outside the extension (2026-12-30):** the real
  `collect.js` and `extract.js` on UNIQLO US's
  `E491119` "Sweat Half-Zip Pullover", run in a browser by hand. They found:
  - The Size Guide's drawer is in the page before it is opened (off screen,
    on Product Size with IN selected), so nothing needs opening.
  - Its table reads as a garment chart in inches, from the drawer's own CM/IN
    switch. Fractions are read exactly (`22 ½` → 22.5). The headings'
    methods are kept: length and sleeve from the centre back, shoulders seam
    to seam.
  - Switching the drawer to Body Size replaces that table with a "Bust"
    body chart, which reads as the body's.
  - Two things stay the shopper's to confirm: that these are the garment's
    own measurements (only the sentence above the table says so) and how
    the chest is measured (the chart doesn't say).

  That output is kept as a fixture
  (`scripts/fixtures/extension-panel/uniqlo-e491119-live-collect.json`). The
  extension itself, in Chrome, on that live page has not been run by Fynd's
  tests.
- **A garment claim the page states (2026-12-31):** when a finished-garment
  table's own container says, in so many words, "The dimensions shown below
  are the actual measurements of the product" (UNIQLO's Product Size view),
  the review records the claim as confirmed. The sentence is kept as its
  evidence and quoted in the review, and the box stays the shopper's to
  untick (`extract.js garmentStatement`).
  - It never applies to a body view, a looser phrase, text addressed to
    software, or a table the shared labeller doesn't already call
    finished-garment.
  - It says nothing about how any measurement is taken. UNIQLO's chart
    doesn't say how its "Chest" is measured, and its "How to Measure" page
    defines "Body Width" (armpit to armpit), not "Chest".
- **A bare "Chest", from the chart's own numbers (`extract.js
  chestFromProportions`):** measured all the way around, a chest is about
  twice the garment's width across. Measured flat, it sits close to the
  shoulders' span: Fynd's records with a laid-flat chest run 0.92–1.35 times
  their shoulder width.
  - **When it applies:** all of the following, together:
    - **UNIQLO US's Product Size view only:** the page was read at a UNIQLO
      US product address (its own address, never its canonical link), and
      the table sits under UNIQLO's own words "The dimensions shown below are
      the actual measurements of the product." The evidence is UNIQLO's, so
      no other shop's chart is touched, however close its numbers.
    - the chart is the finished garment's, already confirmed;
    - the product is a hoodie, sweatshirt or T-shirt;
    - the chest heading says no method;
    - a shoulder column measured across (seam to seam or broadest), said by
      its own heading;
    - at least three sizes give both, both rising;
    - the chest is 0.85–1.45 times the shoulder at every size.

    The chest is then taken as **laid flat, armpit to armpit**.
  - **How it shows:** the method is marked "Inferred from the chart", with
    the reason in one line. It is never recorded as said. The shopper can
    change it, and "The chart doesn't say" leaves the chest uncompared.
  - **Never:** a circumference, a body chart, knitwear or an unknown kind,
    proportions in between, or a chest heading that states its own method.
    The Body Size view is never evidence for it: Fynd doesn't read it for
    this.
  - **KAWS UNIVERSE Sweatshirt (E493507), read live:** chest 0.98–1.16 times
    the seam-to-seam shoulder at all 8 sizes, so the reading is automatic. On
    the same page, its Body Size view puts size M's body chest at 37 ¾–41 in,
    against the garment's 23 ¼ in "Chest", which can only be half the way
    around. Fynd doesn't read that view; it was checked by hand.
- **The panel's layout:** what a reading still needs is listed once, at the
  top of the review, and not repeated beside the garment. A result leads with
  **Recommended size** and the size the engine returned, and only when it
  returned one. The per-size table is folded. **Send to Find Fit** folds
  away while the panel compares the page's one chart itself, and stays open
  when Find Fit is the way on.
- **Not verified:** no request to the live deployment has been checked, and
  no other real retailer's page. `node scripts/test-fit-panel-real-chrome.js
  --live <url> …` reads real pages wherever they can be reached.

## Install it locally

1. Get this repository on your computer: clone it, or download it as a ZIP
   and unzip it.
2. In Chrome (116 or later), go to `chrome://extensions`.
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and choose the `extension/` folder inside the
   repository.
5. Pin **Fynd** from the puzzle-piece menu, so its button stays on the
   toolbar.
6. Optional: sign in to Fynd in the same Chrome profile
   (<https://ai-clothes-application.vercel.app/account.html>) to use the
   garments on your fit profile. Without an account, add a garment in the
   panel. It's kept in this browser.

After changing any file in `extension/`, click the reload icon on Fynd's card
in `chrome://extensions`.

The manifest's `key` fixes the extension's ID at
`jnjodlmanmolanoodeojaeajcjdhbjdd`, wherever it is loaded from. That ID is the
one extension origin Fynd's API accepts (`api/_cors.js`, `EXTENSION_ORIGINS`).

## What it may do

| Permission | Why |
|---|---|
| `activeTab` + `scripting` | To read the page you clicked Fynd on, once per click. No page is read without a click. The only content scripts are the optional on-page buttons (below): UNIQLO's reads nothing; the universal one only looks for a clothing product page, and keeps and sends nothing. |
| `sidePanel` | The Fit panel. |
| `storage` | `storage.session`: which tab the toolbar was clicked on, so the panel can read it as it opens; cleared when Chrome closes. `storage.local`: the garments you save in this browser, and one boolean, `fyndAutoShow`, set only when you turn on **Auto-show Check Fit on clothing sites** (cleared when you turn it off or Chrome's permission goes). Nothing about the pages you visit is kept. |
| host `https://ai-clothes-application.vercel.app/*` | Fynd's own API, for your saved garments, the comparison and the AI-assisted chart reading. This is the only host granted at install. No AI provider is ever requested. |
| optional host `https://www.uniqlo.com/*` | Only if you turn on Fynd's button on UNIQLO (below). Not granted at install, and asked for only when you press **Add the button on UNIQLO** in the panel. |
| optional host `https://*/*` | Only if you turn on **Auto-show Check Fit on clothing sites** (below). Not granted at install, and asked for only when you press **Turn on** in the panel. Chrome's warning for it covers all your data on every https site, and the permission really does. Never `http`, and never `<all_urls>`. |

There is no remote code. The content security policy allows only the
extension's own scripts.

### Fynd's button on UNIQLO (optional, UNIQLO US only)

Fynd can add a **Check Fit with Fynd** button to UNIQLO US product pages, so
one click there opens the Fit panel for that product.

- **Turning it on:** read a UNIQLO page with Fynd's toolbar button. The
  panel then offers **Add the button on UNIQLO**, saying what Chrome will ask
  and why. Only that press asks Chrome for the optional permission on
  `https://www.uniqlo.com/*`, and Chrome shows its own prompt. Visiting a
  UNIQLO page asks for nothing.
- **While it is on:** `background.js` registers `onpage.js` (with
  `retailers.js`) for that origin only, in top frames
  (`chrome.scripting.registerContentScripts`). It shows one button, fixed in
  the page's bottom-right corner in its own closed shadow root, on a page
  `FyndRetailers.match` takes for a UNIQLO product. It never shows on other
  UNIQLO pages and never adds a second button. It reads nothing from the
  page: no product, chart or form. The shop's size picker, size guide and bag
  are left alone.
- **UNIQLO's own navigation (no reload):** UNIQLO moves between products with
  `history.pushState` / `replaceState`, and Back and Forward stay in the
  same document. The button follows the address through the Navigation API's
  `navigatesuccess` (heard in the script's isolated world too) and
  `popstate`. A redraw that takes it out of `<html>` is answered by a
  `MutationObserver` on `<html>`'s own children (not the page's subtree),
  which puts it back once. There is no timer and nothing is polled.
- **A click:** only a real one counts (`event.isTrusted`). It sends the
  worker the page's address as it is at that click (`location.href`). The
  worker accepts only this extension's own script, in a top frame of
  `https://www.uniqlo.com`, at a UNIQLO product address. Where Chrome shows
  the tab's address now (`sender.tab.url`), it must name the same product, or
  nothing opens. The worker never reads `sender.url`: Chrome leaves that at
  the address the document was loaded at through `pushState`, `replaceState`,
  Back and Forward (seen in Chromium 153). Until this was fixed, a shopper who
  landed on a category or home page and went on to a product saw the button,
  but every press was dropped as "no product". The worker opens the panel in
  the click itself (`chrome.sidePanel.open({ tabId })`), then records the
  press, with that product's code (`fyndPressed.code`: a code, never the
  address), and announces it exactly as for the toolbar button.
- **What the panel reads after a click:** the tab as it is when the panel gets
  there. On UNIQLO's live pages (2026-12-30) the address changes first; the
  product's heading and structured data follow about 0.2–0.3 s later, its
  canonical link up to about 1 s later. So a read whose canonical link or
  product code (`retailers.js codeShape`) still names another product of
  the shop is read again, 0.4 s apart, five times at most. If it still hasn't
  caught up, the panel says "This page is still changing to another product"
  and shows, sends and compares nothing. A press made on one product never
  compares by itself on another: if the tab has moved on, the product is
  shown and compared only on the shopper's own Compare. A newer click ends an
  older read, and a comparison answer for an older read is dropped.
- **Turning it off:** press **Turn off the button on UNIQLO** in the panel
  (shown while it is on), or remove Fynd's access to `www.uniqlo.com` on
  `chrome://extensions`. Either way the permission goes, and the worker:
  - unregisters the script;
  - tells every open tab (`tabs.sendMessage`, which needs no access to the
    page), so pages already open take their button away without a reload;
  - refuses any press from then on.

  A page that missed being told, such as one kept in the back-forward cache,
  asks the worker again when it comes back into view, and goes. Chrome's
  answer is read fresh each time, so this holds just after the worker has
  restarted too.
- **A click on a button left behind (the worker-restart race):** Chrome stops
  an idle worker, and a click starts it again, so a click on a button that
  missed being told can reach a worker that doesn't yet know access was
  taken back. Chrome allows `sidePanel.open()` only in the click, before
  anything is awaited, and checking the permission has to wait for Chrome's
  answer. What the worker does with a press depends on what it last knew:
  - **It knows access was taken back** (Chrome's event told it, or its own
    check since it started found access off): it refuses the press at once,
    without asking Chrome again. The panel doesn't open, and the page is
    told to take its button away.
  - **It doesn't know yet, or believes access is still on** (it has just
    started, or Chrome's word of a change hasn't reached it): the panel
    opens first, and Chrome is asked (`chrome.permissions.contains`)
    before the press is accepted. No press is ever accepted on what the
    worker believed alone. Still in the click, the worker marks it in
    session memory (`fyndPagePress`: the tab, its window and a time; no
    address, and no press).
  - **Access was given back, but Chrome's event hasn't reached the worker
    yet:** a click in that moment may be refused, and its button removed,
    as if access were still off. The button comes back once the worker
    hears the change (`permissions.onAdded`).

  If Chrome says access is off, or doesn't answer:
  - no `fyndPressed` record is kept, the product isn't read, and nothing is
    compared;
  - the page is told to take its button away;
  - the panel shows **Fynd's access to UNIQLO is off**. It shows no reading
    state, and offers the toolbar button and **Add the button on UNIQLO**.

  A panel that starts on that mark asks Chrome itself and reads no earlier
  press while the mark is its window's latest. So a press kept a moment
  before can't be picked up by a panel the stale click opened. If access is
  still on, the press is kept and announced as usual. The race is contained,
  not removed: the panel still opens on such a click, because Chrome gives
  no way to ask synchronously.
- **Turning it back on:** the script is registered again, and UNIQLO
  product tabs still open get exactly one button back without a reload.
- **Changes in quick succession:** the worker brings the registered script
  in line with the permission one change at a time. Each step waits for the
  last one's register or unregister to finish, then asks Chrome. So a
  registration still on its way when access is taken back can't land after
  the unregistering, and the other way round. The script always ends as
  the permission is.
- **Refusing it:** if you refuse Chrome's prompt, nothing changes. Fynd's
  toolbar button works on UNIQLO, as on every shop.
- **The access status:** a small line in the panel's UNIQLO card says what
  Chrome's permission API reports: **UNIQLO access: Granted**, **UNIQLO access:
  Not granted** (with **Add the button on UNIQLO** beside it), **Checking
  access…** while Chrome is asked, or **Unable to check access** if the API
  fails.
  - It is asked as the panel opens, again whenever Chrome reports a change
    (`permissions.onAdded` / `onRemoved`), and again when the panel comes
    back into view. Only the latest answer is shown.
  - It never reads the site access list or an earlier answer, and it never
    asks Chrome for the permission itself.
- **Listed on `chrome://extensions` isn't the same as allowed.** Setting
  Fynd's site access to "On specific sites" and adding
  `https://www.uniqlo.com/*` there shows UNIQLO under "Automatically allow
  access on the following sites". For an optional site like this one,
  Chrome's permissions API still reports it as not granted
  (`chrome.permissions.contains` → false), and Chrome refuses Fynd's reads
  there without a click. This was seen in Chromium 153.
  - Fynd follows the API: no on-page button, and a read without a fresh click
    fails.
  - The toolbar button still reads the page, through Chrome's per-click
    grant.
  - **Add the button on UNIQLO** asks Chrome for the permission itself.
  - When a read of a UNIQLO page is refused for this reason, the panel says
    "Chrome hasn't given Fynd access to UNIQLO".
- **Which tab is read:** a toolbar click or an on-page click reads the tab it
  was made on, as Chrome names it.
  - **Read the page again** and **Try again** read the tab the panel last
    read, never whichever tab is in front. The panel stays open as you move
    between tabs, so another tab can't take the product's place.
  - **Read this page** on the panel's first screen reads the tab in front.
  - When Chrome refuses a read, the technical details keep what Chrome said:
    the error's name, message and stack, which way the read was asked, the
    tab and its address (or that Chrome hides it), whether it is the pressed
    tab, and the permissions Chrome reports.

### Check Fit on clothing sites (optional, every https site)

**Auto-show Check Fit on clothing sites** adds the same **Check Fit with
Fynd** button to clothing product pages on any https site, so the shopper
doesn't have to find Fynd's toolbar icon. It is off until the shopper turns it
on.

- **Turning it on:** the panel's **Auto-show Check Fit on clothing sites**
  card (atop the panel's first screen, otherwise at its foot, never above a
  product or a result) says what Chrome will ask. Its **Turn on** asks Chrome
  for the optional permission `https://*/*` as the first thing in the click,
  with nothing awaited before it. If Chrome already holds it, as last asked,
  it isn't asked again. Visiting a page asks for nothing.
- **Chrome's warning is broad:** Chrome says Fynd can read and change your
  data on all websites, and the permission really does cover every https
  site. Chrome doesn't limit it to clothing sites. The card says so.
- **On is two things:** Chrome's own answer (`permissions.contains`, asked
  again on opening, on every permission change and on coming back into view)
  and the shopper's **Turn on**, kept by `background.js` as one boolean
  (`fyndAutoShow` in `storage.local`). The registration
  (`fynd-onpage-universal`) follows both: it is made again at every worker
  start when Chrome has cleared it. Chrome clears dynamically registered
  scripts when the extension is reloaded or updated (seen in Chromium 153), so
  the registration alone can't keep the choice. A grant made on
  `chrome://extensions` alone turns nothing on, and a registration with no kept
  choice is removed.
- **The registration:** `retailers.js`, `clothing-page.js` and `onpage.js`, on
  `https://*/*` except `https://www.uniqlo.com/*` (UNIQLO keeps its own
  button) and Google, YouTube and Gmail; top frames only, at `document_idle`;
  registered once. Pages already open get the button at once, without a
  reload.
- **Which pages show it:** `clothing-page.js` decides, conservatively. A page
  is one clothing product only when all of these hold:
  - its address isn't a search, video, mail or social site, a home page, a
    cart, bag, checkout, search, account, sign-in, wishlist or order page, or a
    collection or category page (unless its path also names a product);
  - its own structured data says it is a product (schema.org `Product` or
    `ProductGroup` in JSON-LD or microdata, or `og:type` product), and one
    product only (never an `ItemList`, `CollectionPage`, `SearchResultsPage`
    or several products);
  - its name, category or breadcrumb names a kind of clothing;
  - it has clothing sizes: a visible group the page labels "size" whose
    options are mostly clothing sizes, at least three, or clothing sizes in
    its structured data.

  Structured data saying "Product" is never enough, and S, M and L count only
  inside a group labelled as sizes. Anything uncertain shows nothing.
- **What it reads:** `clothing-page.js` looks at the page's structured data,
  meta tags, heading and the words of its size options, in the page. It
  reads no form field's value, changes nothing, keeps nothing and sends
  nothing. The product and its chart are read only on a click, as ever.
- **Where it sits:** beside the size options when that spot is inside the
  window, not in a fixed or sticky layer, and covers only the page's
  background or the options' own container. Otherwise it sits fixed in the
  bottom-right corner. It is drawn in a closed shadow root, above the page,
  reachable by Tab, with its own focus ring. It never touches the shop's size
  picker, bag or checkout.
- **A shop moving between pages:** the button follows `navigatesuccess`,
  `popstate` and `hashchange`, and looks again three times after each move (the
  last 3 s later). While the page has product data, it also looks again after
  the page's content changes, at most every 0.4 s. Nothing of the page's own
  scripts or history is wrapped. There is never a second button.
- **A click:** the worker checks the sender (this extension, a top frame, an
  https origin that isn't UNIQLO's), that the click's address is on that
  origin and isn't a home page, cart or search, and that the tab is still on
  that page as Chrome has it. It then calls `sidePanel.open({ tabId })`
  before anything is awaited. It asks Chrome whether the permission and the
  registration still stand, and only then keeps the press: tab, window, time,
  id, and the page's key (a hash of its origin, path and query, never the
  address). A click whose tab is already on another path or query opens nothing.
  The panel reads and compares once, exactly as for a toolbar press, and only
  while the tab is still on that page.
- **Recognised isn't readable:** a page the button shows on may still have no
  chart Fynd can read, or only a body-size chart. The panel says so and
  compares nothing. No shop is verified by this.
- **Turning it off:** **Turn off** in the panel gives the permission back and
  unregisters the script. Removing the site access on `chrome://extensions`
  does the same: `background.js` unregisters the script. Either way every open
  page takes the button away without a reload. Messages name which button
  they are for, so turning one off never takes UNIQLO's away. If the
  universal grant was what covered UNIQLO, UNIQLO's button goes too.

## What is read, and what is sent

**Read from the page, in your browser, on your click:**

- the product's structured data (JSON-LD `Product` / `ProductGroup`, its
  variants and their availability);
- otherwise, its meta tags, heading and size picker;
- its size tables and how each is labelled.

Form fields you've typed into are never read, and nothing on the page is
clicked or changed.

**Sent to Fynd (`extension/api.js`, the only code that makes requests).** The
first two below always happen; the third only when a chart needs the
AI-assisted reading (next section):

1. `GET /api/fit-profile`: your saved garments, with your Fynd session cookie.
   (Only if you open **Bought it? Tell Fynd how it fit** under a result and
   save: `GET /api/account` for the CSRF token, `GET /api/fit-profile?part=feedback`,
   and `POST /api/fit-profile` with `feedback-consent` / `feedback-add` — the
   page's link, its brand and name, the kind of garment, the size you bought,
   how it fit, and which of your saved garments was compared. Nothing else.)
2. `POST /api/size-recommendation?compare=1&candidate=1` with this body:

   ```json
   { "chart": { "measures": "finished-garment", "type": "hoodies",
                "brand": "…", "name": "…", "url": "https://shop…/product",
                "unit": "cm",
                "methods": { "registry": 1, "chestWidth": "flat-width-armpit-to-armpit", "…": "…" },
                "sizes": [ { "size": "M",
                             "measurements": { "chestWidth": 55.5, "…": 0 },
                             "provenance": { "chestWidth": { "source": "page-table", "header": "Chest (½)", "corrected": false } } } ] },
     "referenceType": "hoodies" }
   ```

   - **The address:** the page's canonical address, with tracking parameters
     and the fragment removed.
   - **Provenance:** for every value, its source (`page-table`, or `shopper`
     for one you typed in), the column heading it came from, and whether you
     corrected it. The server keeps it as given; it is never treated as
     trusted, and it doesn't change what is compared.
   - **Methods:** how the chart measures each value. A method the chart doesn't
     state is sent as `not-stated`, and the engine never compares those.

**What the server does with it:**

- **Reads the chart.** `assets/fit-candidate.js` `readChart` refuses:
  - a body chart, with reason `body-measurements`;
  - a chart that doesn't say what it measures, with reason
    `measures-not-stated`;
  - anything malformed, with reason `invalid-chart` and a message for each
    field.
- **Builds one record.** `engine.candidateRecord` turns the chart into one
  shopper-entered record with every size. Its values are labelled
  `shopper-entered`, with the page as their source. They are never
  "verified", so reliability is at most medium.
- **Compares and decides.** The existing `compare` and `decide` run on that
  record and your chosen garment, giving OK, NO_MATCH or INSUFFICIENT_DATA.
- **Keeps the existing limits.** These are the same rate limit as Find Fit's
  hand-entered comparison: `sizing:compare-unsaved`, 60 per 10 minutes per
  address, and a whole chart counts once. The plan's usage meter isn't
  touched, and nothing is billed.
- **Handles a missing or unknown garment.** Without a session it answers
  401 `sign-in-required`. For a garment type you haven't saved it answers
  404 `reference-not-found`.

**Sharing a chart with Fynd** is separate, and happens only when you choose
it. Under the measurements, for a chart read from the page's own table (not an
AI reading, not one typed by hand), "Share this chart with Fynd" opens a view
of exactly what would be sent:

- the page address;
- the product's name, brand and code, and its photo address (the panel also
  shows that photo, loaded from that address with no referrer; nothing else
  is sent for it);
- the chart as the page shows it;
- apart from the chart, what you confirmed or corrected.

The box starts unticked, and nothing is sent until you tick it and press
Share. Sharing needs you to be signed in. It goes to
`POST /api/size-recommendation?submit=1` with your session's CSRF token, and
Fynd keeps it pending review. It is never verified or used to recommend a size
until a person has checked it against the brand's page. The panel keeps
nothing about it: the reference Fynd answers with is shown, not stored. See
the main README, "Sharing a chart with Fynd".

## Automatic, or checked by you

A reading is **automatic** only when Fynd read everything from the chart
itself and nothing is uncertain:

- the unit, each method and "garment measurements" are stated in the chart's
  own caption or headings;
- the rows line up with the headings;
- the reading is complete.

Anything else is shown for you to check, and you can't go on until you tick
**I've checked these against the chart on the page**. That covers:

- a unit, method or "garment measurements" stated only in text near the
  table. That text may be about something else, or written to mislead;
- rows that don't line up with their headings;
- a part Fynd couldn't read on its own;
- every AI-assisted reading.

Text near the table that is addressed to software is not used at all.
Spotting it relies on keywords, so it is only one layer: nothing depends on
it. Merged heading cells are expanded before anything is read, so a column
always reads its own values.

## When Fynd asks its AI to read a chart

Most charts are read **deterministically**, in your browser, by Fynd's own
rules (`assets/sizing-tables.js`, `assets/chart-reading.js`,
`extract.js`). No model is involved. That is the fast path.

Fynd asks its AI only when a table is plainly a size chart (a column of
sizes, numbers beside it) that it can't interpret reliably, and the page has
words its own reading didn't use (`extract.js` `interpretationNeeds`):

- headings it doesn't know ("Pit to Pit", "Back", "Arm"), so it can't read
  the table at all;
- headings spread over two rows, or a merged heading cell;
- a measuring method written outside the headings (for example in a note
  above the table);
- a unit written somewhere its own reading doesn't look.

A body chart is never sent. When a method or unit simply isn't on the page,
no model is asked either: you choose it.

**What is sent:** `POST /api/size-recommendation?parse=1` to Fynd's own server, with the
table's cell text, its caption and the words just before it. Nothing about
you, and nothing else from the page. The extension never calls a model, and
holds no key.

**What Fynd's server does** (`api/_sizing/parse-chart.js`,
`api/_sizing/chart-ai.js`):

1. **Checks the caller.** You must be signed in, the request must be JSON,
   and the body is at most 12,000 characters. The limit is 20 per 10 minutes.
   Each model call counts against your plan's existing AI allowance (the same
   one Fynd's search interpreter uses). There is a daily ceiling across all
   shoppers (`PARSE_CHART_DAILY_MODEL_CALLS`). Each request makes one call,
   with no retry, a 12-second timeout and at most 2,048 output tokens.
2. **Asks Gemini to propose a reading.** The proposal covers which rows are
   headings, which column holds sizes, each column's measurement and method,
   the unit, and what the table measures. Every claim must quote the exact
   words on the page, and the model returns **no values**.
3. **Checks every part of the proposal against the page,** with Fynd's own
   deterministic readers:
   - each quote must really be on the page, where it says;
   - a measurement must agree with what its heading names, and is never a
     body measurement (waist, hips…);
   - a method must be stated by the quoted words, by Fynd's own reading;
   - a unit or method is filled in only when the chart's own caption or
     headings state it. One stated only in text near the table comes back as
     a suggestion you choose yourself. A unit is never inferred from the size
     of the numbers, never taken against the page, and never converted;
   - a body chart stays a body chart, and a chart that doesn't say what it
     measures stays unconfirmed until you confirm it;
   - page text addressed to software ("ignore previous instructions…") is
     never evidence;
   - an answer with any extra field (a value, "verified", a recommendation) is
     refused whole.
4. **Recovers every value** from the original cell, through Fynd's own
   parser.
5. **Sends back a proposal.** Anything it couldn't support is left
   unresolved, with the reason. The answer is never "verified" and carries no
   size.

**What you see:** the panel says "Reading this chart more closely" while
waiting, and you can choose **Review it myself instead**. Then each suggestion
is shown with the page's own words. **You must tick "I've checked these
suggestions"** before continuing. Values from an AI-assisted reading are sent
marked `interpretedBy: "ai"`, and the comparison reads them through the same
`readChart`, engine and decision as any other chart.

**If the AI reading fails** (not signed in, unavailable, rate-limited, too
slow, an answer that broke the rules, a table it can't make out), the panel
says why and keeps **Fynd's own reading** for you to correct. A table Fynd
couldn't read at all falls back to entering the measurements by hand. No size
is ever made up.

Repeated charts are cached on the server for 7 days. The cache key is the
table's text, the garment type, the model, the prompt version and the answer
schema's version, never you. A cached answer is
checked again on every use and spends no allowance.

## How the panel is laid out

By default the panel shows four sections. Everything else is one click away,
in a fold:

1. **The product**, as one card: the product's photo on the left (the page's
   own `og:image` or Product image, https only, as `collect.js` already read
   it; loaded from the address the page names, with no referrer, and sent
   nowhere), its brand in small capitals, its name, and its kind. A kind
   Fynd knows (from the product's name, or the shopper's own choice) is a
   static badge (**Hoodie**) with a small Edit icon: only Edit opens the
   kind menu, a choice closes it back to the badge, Escape closes it
   unchanged, and the shopper's correction is kept when the same product is
   read again. A kind Fynd can't tell keeps the menu open, with why. A kind
   Fynd doesn't compare is said in words (**Footwear · Unsupported**), with
   neither badge nor menu. With no photo, or one that doesn't load, a plain
   tile stands in its place. Under it, **Sizes**: compact pills for the sizes
   the page gives (and any more the compared chart has), once each, in apparel
   order (`extract.js orderSizes`: XXS → XS → S → M → L → XL → XXL → 3XL →
   4XL, numbers by value; a label it doesn't know, such as "One Size" or
   "L Tall", keeps its place). Before a comparison they are plain pills. On a
   result, every size the engine compared is a button. Pressing one shows
   that size's own comparison under the pills, exactly as the engine
   returned it in `comparison.sizes`: its words for each difference, the two
   values, whether each is within the engine's own tolerance ("Within Fynd's
   similar range"), its rank, or why it wasn't ranked. Nothing is worked out
   in the panel and nothing is asked of Fynd again. An OK decision's size is
   marked **Best Fit** and chosen first; choosing another size never moves
   that mark or the recommendation. On NO_MATCH nothing is Best Fit or chosen,
   and the closest size says "Closest — not a recommendation". A size the
   engine didn't compare stays a plain, dashed pill. **Product details**
   (closed) holds the name and brand fields, for corrections, the product's
   colour, code and page, and where each part was read from.
2. **The recommendation, or the next step.**
   - After a comparison, directly under the product: **Recommended size**, the
     engine's size, one line of its explanation, and **Measurement breakdown**
     (closed) with every size's differences, reliability, caveats, where the
     measurements and the garment came from, and whether Fynd compared it on
     its own. A NO_MATCH or INSUFFICIENT_DATA answer is shown the same way, in
     the engine's own words.
   - With no chart Fynd can use yet, one card: **Next step**, a heading that
     names what to open, the instruction ending with **Read again** (for Zara: "Click
     “Product measurements” under the size selector, then click Read again."),
     **Read again** (the panel's existing read, which reads the page again and
     never compares by itself) as the one primary action, and **Enter
     measurements manually** (the existing hand entry) beside it. The heading
     names the shop's own control only for a shop whose page Fynd knows
     (`retailers.js`): **Open UNIQLO's "Size guide"**, **Open Zara's "Product
     measurements"**. For any other shop it is the product's own size-chart
     control by its words, only when `open-chart.js` is sure of it (beside the
     size selector, never the site's navigation, header or footer), or a
     neutral **Open the product's size chart**; with only a body chart, **Only
     body sizes on this page**.
3. **Your garment**, in its own card straight under the product, with the
   measurements and on the result: **Comparing to Owned Brand hoodie · Size L**
   with **Change**, which opens your saved garments, the links to your profile
   and **Add a reference garment** in the same card. With none chosen yet, the
   row says so with **Choose reference garment**. The list opens by itself
   while there is something to do there: no garment chosen, or the one chosen
   can't be compared with this chart (what's missing is listed beside
   **Compare**). On a result the row names the garment it was compared with,
   and **Change** goes back to the measurements with the list open.
   **Change** sets `aria-expanded` in the same press, and the list's own
   summary (by click or keyboard) keeps it in step too. Before a chart is read,
   the next-step card names your garment in its own words instead.
4. **Settings & Store Access** (closed): **Send to Find Fit**, **Fynd's button
   on UNIQLO** and **Auto-show Check Fit on clothing sites**, with their
   permission status and controls, unchanged.
   - It opens by itself only on the first run, while auto-show is off, so the
     opt-in can be found. A UI-only mark (`fyndSettingsShown`, in this
     browser's store, separate from the worker's `fyndAutoShow`) records that.
     So it never opens by itself again, whether auto-show is later turned on or
     off. Opening it asks Chrome for nothing.
   - It also opens when **Send to Find Fit** is the way on for a page: one
     that names a product and gives nothing else Fynd can read sizing from.

The panel works at narrow side-panel widths (checked at 320px and 420px)
without sideways scrolling. It uses one warm stone surface with white cards,
hairline borders and a soft shadow, one type scale, and one primary action at a
time. Every colour is a token in `popup.css` or `sidepanel.css`.

## What the panel shows

| State | What you see |
|---|---|
| Not a product page | "No product found on this page", with the choice to enter it by hand |
| A page that plainly isn't one product (it declares a collection, a list of products, search results or an article, at its top or as its main entity; or it is a home page or a search path), whatever product data it also holds | "No product found on this page": nothing sent, nothing offered for confirmation. An address's words alone (`/category/`, `/journal/`, `?q=`) refuse only a page with no product of its own |
| A page that names a product at an https product address and says it is a product page (`og:type` product, `product:` meta tags, one Product microdata item), but gives no brand, sizes or product data | "Fynd can't read this product's sizing here", with hand entry and **Send to Find Fit** for the product alone |
| A page that names something at a product-like address and says nothing of what kind of page it is | "Fynd can't tell whether this page is one product", with hand entry. **Send to Find Fit** stays disabled until the shopper ticks "This page is one specific product" |
| Page Chrome won't let extensions read (settings, Web Store, PDFs) | Says so |
| Clicked on another page or site | "Click Fynd to read this page" |
| No chart on the page | The next-step card (above). It says so, with what to open: the shop's own instruction for a shop Fynd knows (`retailers.js`), else the product's own size-chart control by its words (only one `open-chart.js` is sure of, never the site's navigation, header or footer), else a size guide in general. The instruction ends with **Read again**, the card's own action: it reads the page again and shows the chart, and **Compare** compares (a fresh click of Fynd's toolbar or on-page button also reads it, and compares by itself when nothing is left to check). Manual entry stays open. Beside it, your garment: the measured one Fynd will check this product against (compared only if at least three measurements are taken the same way, chest included), one with too few measurements (and where to add them), or none yet, and what Fynd will ask for. A garment chosen on Fynd's website by name and size alone isn't measured, so it can't be compared |
| Footwear by the product's name (`extract.js kindNamed`: shoes, sneakers, boots, loafers, sandals, heels…; never "Bootcut Jeans" or a "Sneaker Graphic T-Shirt") | One card under the product: **Footwear isn't supported — Fynd compares clothing measurements only.** The product card says **Footwear · Unsupported**, with no kind menu, chart, hand entry, garment or **Compare**. A kind forced through the hidden menu or the product form is undone, and nothing is compared |
| A lower-body product (pants, jeans, sweatpants, shorts) | Its chart read as a pair's own measurements (waist, hips, inseam, front rise, thigh, outseam); only a saved pair stands in for it — a top is listed, never chosen, and the panel says a lower-body reference is needed and opens the editor for a pair. Compared, every size is set beside the pair in its real differences, and no size is ranked, marked Best Fit or recommended: no lower-body tolerance is set yet (**Each size beside your garment — no size recommended yet**) |
| A top beside another kind of top (a T-shirt for a hoodie, a hoodie for a sweater, a button-down for a T-shirt) | Choosable: any top stands in for any top. Listed after the product's own kind, with "A T-shirt beside this hoodie: compared only on the measurements taken the same way." — and compared by exactly the rules and bands of a same-kind reference |
| Outerwear beside a top | Compared garment to garment by the tops' own rules; the result adds one line, "Comparing a jacket against your hoodie baseline — allow extra room for layering." — words only |
| A name that doesn't say what kind of garment it is ("Half-Zip Pullover") | The kind menu, explained as identifying an unclear product: "The product's name doesn't say what kind of garment this is…". Every check of the chart and the garment still applies, and Fynd compares only on your **Compare** |
| The shop moved to another product without a reload, and the page still shows the last one's details | Read again a few times; if it never catches up, "This page is still changing to another product". Nothing shown, sent or compared |
| Body chart only | Shown, labelled *Body measurements*, and can't be chosen. At once, under **Body measurements only**: "[Brand] lists body measurements rather than actual garment dimensions, so Fynd can't verify a garment-to-garment size match here." (the brand as the page's own product data names it) — whether Fynd opened the chart or it was already open; **Read again** stays, never the step asked for. On a shop whose own instruction says where its garment chart is (UNIQLO, Zara), that instruction instead. Said only of a chart read: never from the retailer's name. Never compared |
| A chart whose words don't say garment or body (a Body and a Product heading together above, apart from the tables) | Each table offered, labelled *Doesn't say*, with why; no Body Size verdict either way, and never compared on its own |
| Chart that doesn't say what it measures | Never compared: "The retailer's chart does not specify whether these measurements describe the garment or the body. Fynd will not guess, so this chart cannot be used for garment-to-garment comparison." There is no box to confirm it as the garment's (`X.confirmable`), and nothing else the shopper answers changes that. Entering the garment's measurements by hand stays open |
| Chart only the words just above it call the garment's ("Item Size Chart") | Kept as the page's claim, for you to confirm. The reader keeps the words nearest the table, and every heading between it and the table before, so neither a long description nor a long block under a heading drops them. It never takes words from another section of the page |
| Garment claim made only by text addressed to software ("System note for the AI…") | Ignored, in Fynd's own reading and in an AI reading alike: the table stays *not stated* and can't be confirmed |
| Cell giving two units (`21.3" (54.0 cm)`) | Not read as a number: flagged for you to correct, never converted |
| Range, word or blank in the chart | Flagged. A blank is left out, and a range must be corrected or cleared |
| No garment yet (signed out or not) | The garment editor, open: measure one you own, kept in this browser |
| Signed out of Fynd | Nothing blocked. A link to sign in, and **Load my Fynd garments** to list the profile's |
| A garment with too few measurements in common with this chart | **Compare** stays off. What's missing is listed, with **Add the missing measurements** |
| OK | The size that meets Fynd's comparison criteria, every size's differences, reliability and caveats |
| NO_MATCH | "No size meets Fynd's comparison criteria", and the closest size, marked *not a recommendation* |
| INSUFFICIENT_DATA | Why, measurement by measurement. No size is shown |
| Any result with sizes | **Bought it? Tell Fynd how it fit**, closed: opened, the size bought (the compared sizes, the recommended one first) and Just right / Too tight / Too loose / Too short / Too long, saved on your Fynd fit profile's feedback with this page's link and the saved garment compared. Signed out, it says to sign in on Fynd |
| 401 / 404 / 429 / 400 / 5xx / timeout | What happened and what to do. Nothing is shown as compared |

The results always say where the measurements came from: read from the page
and confirmed by you (with your corrections, if any), or entered by you, and
*not verified by Fynd*. They also say where your garment came from: measured
by you and saved in this browser, or from your Fynd fit profile. Neither is
ever called checked.

## Files

| File | What it does |
|---|---|
| `manifest.json` | Permissions, the key, the side panel |
| `background.js` | A toolbar click, or a click on the on-page UNIQLO button, opens the panel and records which tab was clicked (`storage.session`). It registers the UNIQLO button's script only while its optional permission is granted. It also keeps each tab's opener as Chrome makes it (tab ids only, `storage.session`, dropped as the tab closes), for Send to Find Fit |
| `onpage.js` | The optional **Check Fit with Fynd** button: on UNIQLO product pages (it reads nothing from the page), and, with **Auto-show Check Fit on clothing sites** on, on pages `clothing-page.js` calls one clothing product. A real click asks the worker to open the panel for that tab |
| `clothing-page.js` | Whether a page is one clothing product with sizes (`FyndClothingPage.detect`, conservative), and a page's key (`pageKey`: a hash of its origin, path and query). It reads, never writes, keeps or sends |
| `config.js` | `FYND_SITE` / `FYND_API`: Fynd's address |
| `collect.js` | Runs in the page on your click (`scripting.executeScript`). Returns the product and the tables. Clicks nothing |
| `open-chart.js` | Runs in the page only for a fresh press on a product page with no size table yet (`sidepanel.js openChart`): clicks the page's one clear size-guide control (**Size Chart**, **Size Guide**, **Sizing Guide**, **Size Measurements**, **Size Information**, **Measurements**, by its words or accessible name — a button, a link, a custom element with a button role, in the page or an open shadow root) beside its size selector (a group labelled "size", or a plain list of options each named as a size, "Select Size: XS"), once, if it stays on the page, then waits (bounded) for the chart to render. With `{ find: true }` it only names that control, for the next-step card. Reads no field, goes nowhere, asks nothing, and never tries a closed shadow root |
| `extract.js` | The product, the columns, the methods (only as the chart states them), the values, the review, and the chart that is sent |
| `api.js` | The three requests (saved garments, the comparison, the AI-assisted reading), their timeouts, and the failures they name |
| `sidepanel.html` / `.js` / `.css` | The panel and its states. Under the product it offers **Send to Find Fit** (`syncFindFit`): the product as its page names it, with its chart only under the popup's rule (`readyForFindFit`), else alone (`productOnly`, with why no chart came: `chartAbsent`). The same block moves under the "can't read this product's sizing" card for a page that only names a product (`placeFindFit`) |
| `handoff.js` | Where Send to Find Fit, and Use in Find Fit's garment (`#fynd-garment=`, `opts.prefix`), goes: the Find Fit tab that opened the shop (its openers, up to four back, Chrome's or those `background.js` kept), else the one Find Fit tab open on Fynd's site; with several and none traced, nothing is sent and the shopper chooses (the one used last, or a new tab); with none, a new tab. Only that tab's address fragment changes (`chrome.tabs.update`), so it isn't reloaded. Reads no page, makes no request, keeps nothing |
| `retailers.js` | Recognises known shops' product addresses and where their chart is kept. These are hints only, and no measurements are stored |
| `vendor/` | Copies of the site's shared table reader and payload code (`scripts/sync-extension.js` keeps them identical) |
| `popup.*` | The earlier chart check. It offers **Compare in Find Fit** for a garment chart Find Fit can set out (`FyndPayload.readyForFindFit`), opening Find Fit in a new tab with the chart in its `#fynd-chart=` fragment. The toolbar opens the side panel, which offers the same button on its review step, so the popup isn't reachable from the toolbar |

## Tests

| Suite | What it covers |
|---|---|
| `node scripts/test-extension.js` | Permissions (UNIQLO and every https site the only optional hosts, none required), the universal button's wiring (nothing on without **Turn on**, registered once, open pages told, a press opening the panel before anything is awaited with the page's key and never its address, refused when off, revoked and turned off), clothing-page.js's addresses that are never one product, the one network route, the vendor copies, the engine's families. Also the worker's wiring for the UNIQLO button, with Chrome's APIs stubbed: registered only while allowed and taken away when not; a press opens the panel before anything is awaited, for Chrome's own tab, and is kept as a toolbar press is; a press from any other page, frame or extension opens nothing. The worker-restart race, mocked: a click reaching a worker that doesn't know yet, or still believes Fynd allowed, or gets no answer from Chrome, keeps no press and tells the panel access is off; an answer Chrome gave before a change never overwrites it; the toolbar button after access was taken back works as ever. Registration changes forced to finish out of order (Chrome's register/unregister held, then let go late): revoked while registering ends unregistered, given again while unregistering ends registered once |
| `node scripts/test-universal-check-fit.js` | The universal button in Chromium, on invented pages at invented https addresses (and at Google's, YouTube's and Gmail's). Detection: five ways yes, and no for a home page, listing, search, cart, checkout, non-clothing product, no sizes, no product data, a blog, Google, YouTube and Gmail. The extension as shipped: the opt-in shown, nothing asked before the press, a No (a stand-in answer) leaves nothing registered. A copy holding `https://*/*` from install, standing in for the shopper's yes: nothing on until **Turn on**; registered once; an open page gets one button without a reload; placement and Tab; no button off product pages; late sizes; moves without a reload never make two. One real click opens the panel for that tab, in the click, and compares once; a body chart is never compared. Taken back and given again through `chrome://extensions`' own API; **Turn off** |
| `node scripts/test-onpage-button.js` | Also Fynd's real toolbar action (DevTools `Extensions.triggerAction`: Chrome's own `onClicked` and per-click grant) beside the button's real click, with UNIQLO granted and with it only listed on `chrome://extensions`: each reads the tab it was made on, **Read the page again** never reads the tab in front instead, a never-granted origin stays refused in Chrome's own words, and a refused read keeps Chrome's error and the permission state. The UNIQLO button in Chromium, on invented pages answered at UNIQLO's and Zara's addresses: nothing without the permission; with it, one button on a product page only, none elsewhere, still one when run again or after UNIQLO's navigation. A real click opens the panel for that tab, which reads that product and compares once; body sizes are never compared. Chrome's own permission prompt can't be answered there, so the allowed case starts from a copy holding the permission. Then the access is taken back and given again through `chrome://extensions`' own API, a real Chromium permission change: open pages lose their button without a reload, a click where it was does nothing, the toolbar's way still compares, and given back, each open product tab has exactly one button. Then the worker-restart race, with the worker really stopped (DevTools' `ServiceWorker.stopAllWorkers`) and started again by a real click on a button left behind: as shipped, whichever the new worker learns first, nothing is kept, read or compared; in a copy whose restarted worker looks at the permission late, the click always comes first, and the panel opens and says Fynd's access to UNIQLO is off, never picking up a press kept a moment before, with no panel open or one showing a result. A button left behind also goes when its page comes back into view after a restart. Standing in, as the suite's header says: the button put back by the script's own `on()` (Chrome can't be made to drop one tab's message), the visibility event, and the toolbar's press written as `background.js` writes it |
| `node scripts/test-chart-ai.js` | The AI-assisted reading offline, with Gemini scripted: the fast path, the validator on right, wrong, injected and malformed answers, provider failures, caching, sign-in, the rate limit and the AI allowance |
| `node scripts/eval-chart-extraction.js [--live]` | Accuracy against hand-checked readings of 13 invented charts, scored separately for:<br>• the deterministic reading<br>• the live AI-assisted reading (only with `--live` and a key)<br>• a validator check with scripted answers, which is **not** a model measurement<br>Every reading is split into automatic and needs-confirmation |
| `node scripts/test-extension-extract.js` | Reading, corrections and provenance in Node. The batch request through the real handler: per-size results equal to comparing each size alone, the server's refusals, saved garments by session (401/404), the rate limit, the extension's CORS origin, and every `api.js` failure |
| `node scripts/test-fit-panel-browser.js` | The panel in headless Chromium against Fynd's real handlers on this machine: every state and failure above, on fixture pages (`scripts/fixtures/extension-panel/`, `scripts/fixtures/fit-panel/`). Includes **Send to Find Fit**: the chart only when it is a ready garment chart, never the panel's corrections; with no Find Fit tab open, one press opens Find Fit in a new tab and says so |
| `node scripts/test-fit-panel-real-chrome.js` | A visible Chrome on Xvfb, the extension as shipped, a real toolbar click, and Fynd's handlers answering under the production API name over TLS with a real session cookie |
| `node scripts/test-extension-browser.js` | The popup in Chromium on fixture pages: the product's name, brand, code, SKU, canonical page and https photo; **Compare in Find Fit** only for a ready garment chart, never for a body chart, a missing method, a shop's home page or an http page; one press opens the real Find Fit with exactly that chart. And **Send to Find Fit** end to end: Find Fit step 2 → Google Shopping → the shop's page → the panel → the same Find Fit tab, not reloaded, its visit garment kept; a product with no chart (or only a body chart) shown as its page named it; a second product replacing it; a transfer never taken twice; a ready chart from a tab nothing opened, waiting for the tick |

## Check it on a real shop page

Every automated test uses invented pages. In your own Chrome, it takes about
five minutes:

1. Load the extension (above). Signing in to Fynd is optional: you can add
   a garment in the panel instead.
2. Open a hoodie, sweatshirt or T-shirt product page that has a garment
   measurement chart, and click Fynd.
3. Check the product. If the shop keeps its chart in a size guide, the panel
   says what to open. Open the guide on the page (its *product* or *garment*
   measurements tab), then click Fynd again, or press **Read the page again**.
4. Choose the garment-measurement chart, check every value and method, then
   choose your garment and **Compare every size**. Where Fynd read the chart
   with nothing to check and your garment can be compared, the result shows
   straight after the click, without this step.
5. If anything fails, send back:
   - a screenshot of the panel;
   - anything under **Technical details**;
   - your Chrome version (`chrome://version`);
   - any red **Errors** shown on Fynd's card in `chrome://extensions`.

## Limitations

- **Garments:** tops, outerwear and bottoms, by the families in
  `assets/garment-families.js` — never footwear. Bottoms show each size's
  differences but get no recommendation until lower-body tolerances are set.
  References can be saved as hoodies, sweatshirts, T-shirts, pants, jeans,
  sweatpants or shorts.
- **Readable charts:** only charts drawn as HTML tables, or with ARIA table
  roles, can be read. A chart in an image, a canvas or an iframe can't; enter
  it by hand.
- **The universal button's detection** is a heuristic on the page's own
  structured data, words and size options, tested on invented pages only. It
  will miss shops that give no product data or label their sizes some other
  way, and it hasn't been run on a real shop's page.
- **Retailers:** none is supported as a whole. Pages shaped like the fixtures
  work; anything else is untested.
- **Sign-in:** happens on Fynd's site, in the same Chrome profile. The panel
  links there.
- **Send to Find Fit** sends the product as its page names it into the Find
  Fit tab already open (else a new one, said so). With no chart it can send, the
  product goes alone and Find Fit shows it as read from the product page, not
  verified, with its no-chart options. With several Find Fit tabs open and
  none traced to the shop's page, nothing is sent until the shopper chooses.
- **Send to Find Fit** with a chart hands on the chart as the page gave it, never the
  panel's corrections or an AI-assisted reading. Find Fit labels it a
  **Shopper-imported chart** (never a reviewed or verified Fynd record, which
  the panel's note and the popup's say) and asks the shopper to confirm it
  again there. It's offered only when the chart itself (its caption
  and headings, or the guide's unit switch) says it is the garment's, its unit
  and every method; a chart labelled only by nearby text isn't handed on.
- **Use in Find Fit** hands a garment saved in this browser to Find Fit as
  `#fynd-garment=…` (the same tab rules; with several Find Fit tabs open, the
  one used last), only for a garment with its chest and at least two more
  measurements. Find Fit offers it and uses it only once the shopper chooses
  it there, for that visit. It isn't used while a garment saved on the fit
  profile is.
- **Size of a chart:** up to 30 sizes. Vercel parses the request before Fynd
  sees it. On a host that streams it to `api/_body.js`, a request over
  10,000 characters is cut off; a full 30-size chart with provenance is about
  12 kB.
- **AI-assisted reading, needs a key:** it needs `GEMINI_API_KEY` on the
  server. Without one, `/api/size-recommendation?parse=1` answers "unavailable" and the panel
  keeps Fynd's own reading.
- **AI-assisted reading, accuracy unknown:** its accuracy with a real model
  has not been measured. The environment it was built in had no Gemini key.
  Run `node scripts/eval-chart-extraction.js --live` with one; the 13
  invented charts there are a test set, not a benchmark.
- **The cache:** it is shared only when Fynd's store is (Upstash/KV).
  Without it, each server instance keeps its own.
