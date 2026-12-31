# Fynd — AI clothing finder

Fynd finds the fit. The home page, **Find Fit**, asks two questions: *which
clothes already fit you the way you like?* and *what are you thinking of
buying?* Fynd does the rest where its data allows:

- it identifies the product from its link;
- it finds its sizes and garment measurements;
- it reads how each is measured and in what unit;
- it compares every size with the shopper's garment on its own server;
- it suggests a size only when the evidence holds.

Typing measurements is the fallback. The **Chrome extension** does the same
from the product page itself. See
[Find Fit: two questions](#find-fit-two-questions-fynd-does-the-measuring).

The Search page (keyword search across the product source) is still there,
reached from the footer; each of its results can open the same sizing chart.

The interface is deliberately plain: one typeface, three levels of neutral ink
(black for primary text, one step down for body copy, muted for metadata), and
two brand hues used only where they are saying something.

Hierarchy is carried by size, weight, space and surface. Every page opens on a
lightly tinted band — the stage — holding the headline and the page's one card
(choosing clothing at home, the search on the Search page), and
closes on one inverted block that carries the call to action and the footer
together. In between, the page is white. The search card is the only elevated
layer and the primary button the only filled control, so the thing to do next
is never in doubt.

## Colour

Every colour in the interface is a token in the `:root` block of
`assets/styles.css`, and no rule anywhere writes a raw value. The foundation —
pages, cards, type, rules — is neutral; the hues have jobs:

| Token | Job |
| --- | --- |
| `--color-primary` | Trust and action: the one filled control, the focus ring, the current page, links, the logo mark, and the retailer a product came from |
| `--color-accent` | Discovery and energy: the example searches, the numbered steps — the places that invite a try |
| `--color-success` | A live listing came back from a real product source |
| `--color-warning` | A caveat: sample data, or a request that needs fixing before it can run |

Each hue comes in weights — the solid for filled controls, an `-ink` dark enough
to set type on white, and where it is needed a `-soft` tint and a `-line` edge.
Every ink clears 4.5:1 both on the page and on its own tint.

`scripts/test-ui.js` holds the interface to all of this by walking the rendered
document rather than a fixed list of selectors: every piece of type must be set
in one of the declared inks and must clear its contrast requirement on the
ground it actually sits on, no rule may carry a raw colour value, no token may
go unused, and the palette must still be wired to the CTA, the logo, the current
page, the examples, the steps and the retailer labels. The fit profile's type
cards, with every detail open, and the search page's fit panel are audited too.

## Pages

| Page | File | What it does |
| --- | --- | --- |
| Find Fit (home) | `index.html` | Which clothes already fit you (a saved garment, one found by name or link, or measured), and what you're buying (its link, or by hand). Every size is compared on the server. `index.html#guide`, the old fit guide's address, goes to the fit profile |
| Search | `find-clothes.html` | Describe what you want in your own words, and say what kind of clothing it is ("Shopping for"); results are followed by how your fit profile was used. The demo film of four real searches sits under the box |
| Pricing | `pricing.html` | The three plans, which one you are on, and the way to change it |
| Account | `account.html` | Sign in with Google or email; your plan, usage and subscription |
| Fit profile | `fit-profile.html` | The one place for sizing: a card per type of clothing (a reference that fits, its product and measurements laid flat, how it should fit, what goes wrong), measurements, usual sizes by brand. Opened at a type's card from a search (`?for=<type>&from=search&q=…`), with the way back |
| About | `about.html` | What the site does and what it takes into account |

Discover, the catalogue browser, was retired when Fynd turned to fit. `discover.html`
is kept only so old links and bookmarks land on the home page: it redirects there,
loads no script and asks no API anything.

Every product, wherever it appears, is drawn by one function in `assets/app.js`
and carries the same six things in the same order — image, retailer, name,
price, attributes, action — so a grid always reads as one set of rows.

## Running it

The site itself is plain HTML, CSS and JavaScript with no build step.

```sh
python3 -m http.server 8000
# then open http://localhost:8000
```

Opening `find-clothes.html` directly in a browser also works. Without the interpreter
endpoint below, requests are read by a small local parser instead of the AI. The
page still returns results, and says on screen that the AI did not read the
request — a keyword match is never presented as an AI reading.

The fit profile needs an account, so it needs the functions: run it under
`npx vercel dev`.

`pricing.html` lists the plans from its own markup, so it reads correctly with
no server at all. Signing in, subscribing and the usage meters need the
functions in `api/`, and the page says plainly when they are not reachable.

## Structure

```
index.html, find-clothes.html, fit-profile.html, about.html, pricing.html, account.html
discover.html           retired; redirects old links to the home page
api/interpret.js        serverless endpoint; calls OpenAI, holds the API key
api/search.js           serverless endpoint; asks the product source for real listings
api/_providers/         product source adapters and the verification gate
api/account.js          what plan the caller is on, and what they have used
api/auth.js             sign up, sign in, sign out, verify, reset
api/verify-email.js     spends a confirmation link, once
api/google-start.js     begins a Google sign-in
api/google-callback.js  finishes one, and is the only thing that believes Google
api/_google.js          OAuth with PKCE, and ID token verification
api/_email.js           transactional email: Resend or Postmark
api/_tokens.js          single-use, expiring, unguessable links
api/_ratelimit.js       what stops guessing and mail-bombing
api/checkout.js         opens a Stripe Checkout Session for Pro or Max
api/portal.js           opens Stripe's billing portal
api/stripe-webhook.js   the ONLY thing that can change a plan
api/_plans.js           Free, Pro and Max, and what each entitles you to
api/_stripe.js          Stripe's REST API, and webhook signature verification
api/_usage.js           the token and search counters
api/_meter.js           what /api/interpret and /api/search ask before spending
api/_auth.js            password hashing, session cookies, who a request is
api/_users.js           user records, and the Stripe customer mapping
api/fit-profile.js      reads, saves and deletes the signed-in shopper's fit profile
api/_fit-profile.js     where a fit profile is kept: one record per account
api/size-recommendation.js  a size suggestion for one product, from the caller's own fit profile (read-only)
api/_fit-feedback.js    where fit feedback is kept, and its consent rules
api/_sizing/            product sizing records (records/*.json), their schema, and the size engine
api/_catalog/           a brand's authorized catalogue: feed import, sync, API fetch, the committed catalogue (data/), and its search
assets/fit-profile-schema.js  the fit profile's versioned schema; the page and the server share it
assets/fit-profile-ui.js       draws the fit profile page
assets/fit-for-you.js          the search page's fit panel: which type a search is for, and that type's profile, used on the results
scripts/test-fit-profile.js    offline test of the schema, units, per-type answers, readiness, and who may read or change a profile
scripts/test-sizing.js         offline test of the sizing records, the size engine and both of its endpoints
scripts/sync-catalog.js        syncs a brand's catalogue from its authorized feed (a file or the API)
scripts/rakuten-preflight.js   checks every Rakuten SFTP setting before anything connects; never prints a credential
scripts/rakuten-sftp.sh        lists or fetches from Rakuten's SFTP server, only one whose host key matches the fingerprint
scripts/rakuten-sample.js      validates a whole Rakuten file, or its first bytes, through the sync's own import; writes nothing
scripts/test-rakuten-preflight.js  offline test of the preflight and the sample validator
scripts/test-rakuten-sftp.js   the SFTP script against a throwaway local OpenSSH server and temporary account, removed however it ends (CI's root job; sudo node scripts/ci-tests.js sftp)
scripts/fixtures/temp-sftp-server.js  that server and account: a new uniquely named account only, a kernel-allocated port, guaranteed cleanup
scripts/test-catalog-feed.js   offline test of the catalogue: import, sync, fetch, search, staleness, and each product's sizing
scripts/test-catalog-browser.js  Find Fit searching and paging a catalogue, and a product's page, in a real browser
scripts/test-size-eval.js      the size engine against hand-worked expectations (scripts/fixtures/size-eval.json)
api/_store.js           the key/value store: Vercel KV / Upstash, or memory
api/_providers/openwebninja.js OpenWeb Ninja Real-Time Product Search adapter
api/_providers/etsy.js  Etsy Open API v3 adapter, kept as an alternative
api/_interpreters/gemini.js    Gemini interpreter, registered for measurement
api/_interpreters/index.js     which model reads a request; OpenAI unless told
assets/search.js        sends interpreted intent to /api/search
scripts/verify-api.sh          checks a deployed interpreter endpoint
scripts/verify-search.sh       checks a deployed search endpoint
scripts/verify-billing.sh      checks a deployed billing setup
scripts/probe-openwebninja.js  prints the provider's live response fields
scripts/diagnose-search.js     replays the browser's exact /api/search call; on a 502, prints what threw
scripts/bench-interpreters.js  OpenAI against Gemini, on twenty requests
scripts/test-gemini.js         offline test of the Gemini interpreter
scripts/test-pipeline.js       offline test of the whole server pipeline
scripts/test-stripe.js         offline test of payments and subscriptions
scripts/test-auth.js           offline test of accounts, sessions and OAuth
scripts/test-e2e.js            the whole sign-in flow, shopping, and the fit profile in a real browser
scripts/test-cross-origin.js   the Pages copy calling the API across origins, in a real browser
scripts/test-site-move-browser.js  the Pages copy handing each visit to Vercel, and the Step 1 carry
assets/site-move.js     first on every page: the move from the Pages copy to Vercel
scripts/test-ui.js             browser test of the interface: the search, the fit profile, palette and contrast
assets/attachments.js          drag-and-drop and file picker for the search box
assets/account.js       talks to the account and billing endpoints
assets/billing-ui.js    draws the pricing page
assets/account-ui.js    draws the account page and the sign-in flow
.env.example            template; the real .env is git-ignored
assets/products.js      data layer: normalises any source into one schema
assets/catalog.js       demo product source, replaceable by a real feed
assets/demo-video.js    lazy-loads the Search page's demo film, and decides autoplay
assets/demo/            the demo film: two shapes, two codecs, two posters; the session in footage/
scripts/record-demo.js  records the demo from four real searches, end to end
scripts/demo-narration.py  speaks the demo's narration lines
scripts/demo-audio.js   the demo's score and mix: composed to each video's timeline
scripts/demo-film.js    cuts the demo film from the recorded session
assets/interpret.js     sends the request to the endpoint; local fallback; reads descriptive requests
api/_providers/query.js the one search phrase every provider is asked
api/_providers/relevance.js  the order a descriptive request's results are shown in
scripts/test-concepts.js       offline test of descriptive requests, end to end
scripts/bench-concepts.js      before/after benchmark of descriptive requests
scripts/test-messy.js          offline test of messy, negative and misspelled requests
scripts/bench-messy.js         before/after benchmark of 88 messy requests
scripts/bench-messy-queries.js the benchmark's 107 requests: ids, types, intents and grading rules
scripts/bench-messy-live.js    runs them through the real route, live; compares checkouts
api/_reading.js                the model's reading, held to the shopper's words
scripts/test-reading.js        offline test of that: inventions, roles, exact requests unchanged
assets/app.js           rendering and page behaviour
scripts/audit-catalog.js     re-proves every field a catalogue card shows
scripts/test-catalog-audit.js  offline test of that audit, and of the shipped catalogue
assets/styles.css       colour tokens, design tokens and all shared components
```

Everything under `api/` is deployed as its own Serverless Function, **except**
paths carrying an underscore-prefixed segment. That is the whole reason for the
naming: `api/_plans.js`, `api/_providers/` and the rest are helper modules, not
endpoints, and an endpoint is exactly the set of files without a leading
underscore. The distinction is not cosmetic — hosts cap how many functions a
deployment may have, and a helper that gets routed is both a wasted slot and a
URL that answers nothing useful. `scripts/test-pipeline.js` holds the line:
every routed file must export a handler, and there must not be too many of them.

## Connecting the AI

`api/interpret.js` turns a written request into structured preferences. It runs
server-side so `OPENAI_API_KEY` is never sent to a browser. **Do not move this
call into the frontend** — a key in client JavaScript is a key anyone can take.

### Deploying to production

The live setup was: **GitHub Pages (site) → Vercel (interpreter) → OpenAI**. Pages
serves static files only and cannot run the function, which is why the two were
split. Vercel now serves the whole site as well as the functions, and is Fynd's
one address: the Pages copy hands every visit over to it (see
[One address: the move from GitHub Pages to Vercel](#one-address-the-move-from-github-pages-to-vercel)).
Run these from the repository root.

**1. Deploy the function.** No `vercel.json` is needed — Vercel treats `api/*.js`
as serverless functions and serves the rest as static files, which is exactly
this layout. Deploying the whole repo is fine and gives you a second, fully
working same-origin copy of the site at the Vercel URL.

```sh
npm i -g vercel        # once
vercel login
vercel --prod          # deployed: https://ai-clothes-application.vercel.app
```

**2. Store the key.** It lives only in Vercel's encrypted environment. It is
never committed, never bundled, and never sent to a browser.

```sh
vercel env add OPENAI_API_KEY production      # paste the key when prompted
vercel env add ALLOWED_ORIGIN production      # value: https://lxmafromnyc.github.io
vercel --prod                                 # redeploy so the vars take effect
```

`ALLOWED_ORIGIN` is scheme and host only — no path, no trailing slash. For this
repository's Pages site that is exactly `https://lxmafromnyc.github.io`.

**3. Point the site at the function.** Already done — `index.html` and
`find-clothes.html` each carry the tag. The tag name and the
`window.FINDWEAR_API` override keep their original spelling, so an existing
deployment needs no configuration change:

```html
<meta name="findwear-api" content="https://ai-clothes-application.vercel.app/api/interpret">
```

This is the only place the endpoint is configured. Change it here if the
deployment URL ever changes; `window.FINDWEAR_API` overrides it at runtime if
you need to point somewhere else without editing the file.

The account calls (`/api/account`, `/api/auth`, `/api/checkout`,
`/api/portal`) ask the page's own origin first. A page served by the app
itself, on the deployment or under `npx vercel dev`, talks to the API beside
it, which is the one its session cookie belongs to. The tag's deployment is
asked only when the page's origin has no API, as on GitHub Pages: a static host
answers 404 to the GET, or 405 to a POST. `window.FINDWEAR_API`, when set,
still overrides both.

**4. Verify the whole chain.**

```sh
./scripts/verify-api.sh https://ai-clothes-application.vercel.app/api/interpret https://lxmafromnyc.github.io
```

It sends the real request *"Find me a black oversized hoodie under $80"*, then
checks the response came back tagged `source: "openai"`, that a colour, a fit and
the $80 budget were extracted, that CORS allows your Pages origin, that preflight
works and lets through the `X-Fynd-CSRF` header signed-in requests carry, that
`GET` and empty queries are refused, and that no key material appears
in the response. It exits non-zero if anything fails and names the fix — a `503`
tells you the key is missing, a missing CORS header tells you `ALLOWED_ORIGIN`
is unset.

Then open the live Ask page, type the same request, and confirm no fallback
notice appears. A notice means the browser did not get an AI reading, and its
wording says which step failed.

### If you would rather not split the hosting

Deploying everything to Vercel removes steps 3 and 4's CORS entirely: the site
and the function share an origin, `/api/interpret` resolves by default, and
`ALLOWED_ORIGIN` can stay unset. The Pages site can then just redirect there.

### Environment variables

| Variable | Required | Purpose |
| --- | --- | --- |
| `OPENAI_API_KEY` | yes | Your OpenAI key. Without it the endpoint returns 503 and the frontend falls back to local parsing. |
| `OPENAI_MODEL` | no | Model to call. Defaults to `gpt-4o-mini`; set it to whatever your account has access to. |
| `AI_PROVIDER` | no | Which model reads a request. **Unset in production**, which is OpenAI. `gemini` runs the interpreter in `api/_interpreters/`. See [Trying another model](#trying-another-model). |
| `GEMINI_API_KEY` | only for `AI_PROVIDER=gemini` | A Google AI Studio key. Production does not need it, and never sees it: it is read inside the function, sent as a header, and redacted out of anything logged. |
| `GEMINI_MODEL` | no | Which model to call. Defaults to `gemini-3.6-flash`. |
| `GEMINI_THINKING_LEVEL` / `GEMINI_THINKING_BUDGET` | no | How much thinking to allow: `thinkingLevel` (`minimal`, the default, through `high`) on a 3.x model, `thinkingBudget` (`0`, off, by default) on a 2.5 one. |
| `OPENWEBNINJA_API_KEY` | for live search | The product source's key. Without it `/api/search` returns 503 and the frontend falls back to the sample catalogue, labelled as such. |
| `OPENWEBNINJA_SUBSCRIPTION` | for live search | `active` while the OpenWeb Ninja plan is paid for. Otherwise OpenWeb Ninja is never called, key or no key, and `/api/search` returns the same 503. Unset in production today: the plan has lapsed. |
| `PRODUCT_SOURCE` | no | Which adapter in `api/_providers/` finds the products. Unset runs `openwebninja` when its key is set and its subscription is marked active; otherwise no source, and `/api/search` answers 503. Nothing falls back to another paid source unless it is named here. |
| `ALLOWED_ORIGIN` | no | Extra browser origins allowed to call the endpoints, comma-separated. The deployment's own origin is always allowed without configuration, so this is only needed for a frontend hosted elsewhere — GitHub Pages calling functions on Vercel. See [Cross-origin access](#cross-origin-access). |
| `STRIPE_SECRET_KEY` | for billing | Your Stripe key. `sk_test_…` until launch. Without it the paid plans cannot be bought and the pricing page says so. |
| `STRIPE_WEBHOOK_SECRET` | for billing | The signing secret of the webhook endpoint (`whsec_…`). Without it every delivery is refused, so no plan ever changes. |
| `STRIPE_PRICE_PRO` | for billing | The Stripe Price Pro is sold at — recurring, monthly, $14.99. |
| `STRIPE_PRICE_MAX` | for billing | The Stripe Price Max is sold at — recurring, monthly, $39.99. |
| `AUTH_SECRET` | for accounts | Keys the HMAC that sessions, verification links, reset links and OAuth state are stored under; 16 characters or more. Without it nobody can sign in, so nobody can subscribe. |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | for Google sign-in | An OAuth 2.0 Web application client. Without them the account page does not offer the Google button. |
| `RESEND_API_KEY` *or* `POSTMARK_SERVER_TOKEN` | for verification | A transactional email provider. Without one, accounts are created unverified and cannot be confirmed — and therefore cannot subscribe. |
| `EMAIL_FROM` | for verification | The sending address, on a domain the provider has verified. |
| `EMAIL_PROVIDER`, `EMAIL_REPLY_TO`, `POSTMARK_MESSAGE_STREAM` | no | Pick a provider explicitly; set a reply-to; name a Postmark stream. |
| `KV_REST_API_URL` / `KV_REST_API_TOKEN` | for billing | Where accounts, subscriptions and usage counters are kept. Vercel KV sets these when a database is attached; `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` are read too. Without either, state is held in memory and lost on restart. |
| `INTAKE_GLOBAL_DAILY_CAP` | for chart sharing | How many new shared charts Fynd admits a day, across everyone. It counts admission attempts of charts not already shared, including attempts that then fail. Unset or `0` keeps intake off. See [Sharing a chart with Fynd](#sharing-a-chart-with-fynd-pending-review). |
| `INTAKE_CLIENT_IP_HEADER` | for chart sharing, deployed | The one header that carries the caller's own address, as a live request through the production path showed: `x-vercel-forwarded-for`, `x-forwarded-for` or `x-real-ip`. No other header is read and there is no fallback. Unset in a deployment keeps intake off. |
| `INTAKE_STORE_PROBE_FINGERPRINT` | for chart sharing | The value `scripts/probe-store-atomic.js` prints once it has shown that this store runs intake's atomic scripts. A different store or token no longer matches, which turns intake off until the probe is run again. |

See [Accounts and signing in](#accounts-and-signing-in) and
[Plans, payments and subscriptions](#plans-payments-and-subscriptions) for the
whole setup.

Both keys are server-side secrets. Set them in your host's dashboard or CLI
(`npx vercel env add OPENAI_API_KEY`, `npx vercel env add
OPENWEBNINJA_API_KEY`). Never put either in a file you commit, never prefix
one so a bundler would publish it, and never move either call into the frontend
— a key in client JavaScript is a key anyone can read.

### Attachments on the search box

Photos and documents can be dropped onto the search card or chosen with the
**Attach files** button. Images get a thumbnail; PDFs and other documents are
named and labelled with their type rather than rendered as a picture they are
not.

Accepted: JPEG, PNG, WEBP, GIF, AVIF, HEIC, BMP, PDF, TXT, CSV, RTF, DOC, DOCX,
ODT. Up to 8 files, 10 MB each, 40 MB together. A file whose type the browser
does not report is judged by its extension, so a photo straight off a phone is
not turned away.

**Nothing is uploaded.** Files are held in the page until the search is
submitted, and even then only a manifest travels — each file's name, type and
size. The bytes stay in the browser, because nothing on the server can read a
file yet, and sending megabytes to be discarded would spend the shopper's
bandwidth and put their photos on a server for no purpose.

`/api/search` accepts that manifest, shapes it, and reports back
`attachments: { received: n, used: 0 }`. The interface says the same thing in
words under the chips. An attachment is never presented as something that
influenced the results, because it did not.

When the backend can use them, `manifest()` in `assets/attachments.js` is the
one function that changes.

Interface behaviour is covered by `node scripts/test-ui.js`, which drives the
real page in a browser: dragging, dropping, the picker, multiple files,
refusals, removal and submission.

### Cross-origin access

Both endpoints spend money — one on OpenAI credit, the other on product-search
quota — so who may call them from a browser is decided in one place,
`api/_cors.js`, rather than twice with a chance of drifting apart.

Four sources of allowed origins, in order of how much configuration each needs:

1. **Fynd's own published site**, listed as `SITE_ORIGINS` in `api/_cors.js`.
   The Pages site is a fact about the project, not a deployment setting, so it
   lives in the repository where it cannot go missing. These are public
   origins, not secrets — the same hostname is already in the meta tag of every
   page — and keeping them here means the site cannot be locked out of its own
   API by a mistyped or undelivered environment variable.
2. **The deployment's own origin**, matched against the request's `Host`
   header. A page served from the same host as the function is same-origin by
   definition. No configuration, and it keeps working on production, preview
   and custom domains alike.
3. **The deployment's Vercel hostnames**, from the system environment variables
   Vercel injects at runtime (`VERCEL_PROJECT_PRODUCTION_URL`,
   `VERCEL_BRANCH_URL`, `VERCEL_URL`). Needs *Automatically expose System
   Environment Variables* left enabled in project settings, which is the
   default.
4. **`ALLOWED_ORIGIN`**, for anything the first three do not cover. It adds to
   the list and cannot remove from it. One origin or several, comma-separated. A trailing slash is tolerated and
   stripped, because pasting a URL out of an address bar brings one along and
   the resulting mismatch is invisible in a dashboard.

```
ALLOWED_ORIGIN=https://lxmafromnyc.github.io
ALLOWED_ORIGIN=https://lxmafromnyc.github.io,https://findwear.example
```

There is deliberately no wildcard and no blanket `*.vercel.app` rule: that
would let anybody's Vercel deployment spend this project's API credit.

**A rejected origin gets a 403, preflight included.** This matters more than it
looks. Answering a preflight `204` without the CORS headers is what a browser
treats as a rejection, but the log only records the `204` — so a misconfigured
deployment reads as a working one, and the failure appears to be somewhere else
entirely. A `403` puts the reason in the log where it can be found:

```
OPTIONS /api/search → 403    the Origin is not allowed
OPTIONS /api/search → 204    the Origin is allowed; the POST will follow
```

A request with no `Origin` header is not a browser cross-origin request —
`curl`, a server-to-server call — and is left alone, so the verification
scripts keep working.

**An allowed origin may send `Content-Type` and `X-Fynd-CSRF`.** The first
because every POST is JSON; the second because every signed-in POST carries the
[CSRF token](#csrf). The name is taken from `api/_auth.js`, which checks it, so
the two cannot drift apart. A header the page sends but the preflight answer
leaves out is a refusal the server never hears about: until the CSRF header was
listed, logout, checkout, the billing portal and resend-verification were all
blocked by the browser on the Pages copy, while the all-on-Vercel deployment —
same-origin, so never preflighted — showed nothing wrong. `scripts/test-e2e.js`
now logs out from a page on a second origin to keep it that way. That test runs
without a Playwright route, because while one is installed Playwright answers
every preflight itself and allows whatever was asked.

`scripts/test-cross-origin.js` goes one step further and uses the production
hostnames: the pages at `https://lxmafromnyc.github.io/AI-clothes-application/`
and the real handlers at `https://ai-clothes-application.vercel.app`, both served
from the test machine over TLS through a local proxy. The two are different
sites, so the session cookie really is a cross-site `SameSite=None; Secure`
cookie, which plain http on one host cannot test. It signs up, logs out and
checks out from the Pages origin, and shows that a page on another origin can
neither read the account nor end its session.

**Accounts on the Pages copy depend on third-party cookies.** The session
cookie belongs to the Vercel host. To a page on `lxmafromnyc.github.io` that is
a third-party cookie — `github.io` and `vercel.app` are both public suffixes, so
the two are different *sites*, not just different origins — and a browser that
refuses third-party cookies refuses it whatever the CORS headers say:

| Browser, default settings | Signed in on the Pages copy |
| --- | --- |
| Chrome, Edge | Works. Third-party cookies are allowed by default. |
| Safari 13.1 and later, and the other WebKit browsers on iPhone and iPad | Does not work. Cookies on cross-site requests are blocked outright. |
| Firefox | Email and password work, in a cookie jar kept for the Pages site alone (Total Cookie Protection). Continue with Google is not reliable: its cookie is set while the browser is on the Vercel host itself, which is a different jar. |
| Brave; Chrome in Incognito; any browser set to block third-party cookies | Does not work. |

"Does not work" looks like this: the sign-in request succeeds and the server
creates the session, but the browser drops the cookie, so the next request
arrives signed out. Searching needs no account and is unaffected.

So accounts and billing belong on the Vercel copy, where the page and the
functions share an origin and the cookie is first-party in every browser. The
fixes for the split hosting are about sites, not headers: serve the pages and
the functions under one registrable domain (`findwear.example` and
`api.findwear.example` are the same site, so the cookie is first-party), or
send the Pages copy's account and pricing links to the Vercel copy. A
`Partitioned` (CHIPS) cookie would cover email sign-in in Chrome with
third-party cookies blocked, but not Google sign-in, and Safari's support for it
has come and gone between releases.

### One address: the move from GitHub Pages to Vercel

The two copies are different origins, so each has its own sessionStorage and
localStorage, and the Fynd extension only ever opens and finds Find Fit on
Vercel (`extension/config.js`, its one host permission). A shopper who chose
their Step 1 garment on the Pages copy lost it when the extension sent a product
to a new Vercel tab. So Vercel is the one address, and the Pages copy hands each
visit over to it.

`assets/site-move.js` is the first script on all nine pages. On the Pages copy
(that exact host, under `/AI-clothes-application`) it calls `location.replace`
with the same page on Vercel, so the Pages address is not left in the tab's
history:

```
https://lxmafromnyc.github.io/AI-clothes-application/<page>?<query>#<fragment>
  → https://ai-clothes-application.vercel.app/<page>?<query>#<fragment>
```

It keeps the path, the whole query (`?checkout=success`, `?for=…&from=find-fit`)
and the fragment (`#guide`, `#fynd-chart=…`, `#fynd-garment=…`, any other).
Everywhere else (Vercel, a local server, a test server) it moves nothing.
Static files are not redirected.

**The one-time carry.** Before moving, it reads this tab's Step 1 garment
(`fynd:find-fit:reference`, and what its card needs from
`fynd:find-fit:reference-pick`: link, name, brand) and the device's remembered
garments (`fynd_closet_v2`), and carries them **in the fragment only**, never
the query: `#fynd-carry=<base64url JSON>`, with the original fragment kept after
it as `.<fragment>`. That way a chart or garment from the extension and the Step
1 garment both arrive. The carry is at most 16,000 characters. When it is
longer, remembered garments are left out first, one at a time, and the garment
itself only if it alone doesn't fit. Whatever was left out is recorded in the
carry (`omitted: { reference, closet }`), and Find Fit tells the shopper; it
never says everything came when it didn't.

On arrival, site-move.js moves the carry into this tab's sessionStorage
(`fynd:find-fit:carry`) and takes it out of the address with `replaceState`,
putting the original fragment back for the page's own scripts. Find Fit
(`assets/find-fit-reference.js`, `readCarry`) checks every field and refuses the
whole carry when anything is malformed, oversized or unexpected:

- the garment goes through the fit profile's own validator (`checked`);
- the pick's link must be its garment's own link;
- each remembered garment goes through the closet's own validator
  (`closetItem`): https links, letter sizes, at most three.

Nothing carried says what Fynd holds for a product: no record id, size list or
check answer is taken from the carry.

Nothing is offered until the account is known. While Find Fit is still reading
who is signed in and their fit profile, the offer waits, so a profile answer
that arrives late can't change what the offer meant. A profile that can't be
read leaves the carry unoffered.

Find Fit then makes two separate offers. Neither is used without the shopper's
choice, and a link made elsewhere is offered the same way, never used:

| Offer | What it does |
| --- | --- |
| **Continue with this garment** / Not now | Makes the carried garment, exactly as it was, this visit's garment. A garment the shopper measured (chest and at least two more), or one named without a link, is used at once. A garment known only by its product stays pending ("Checking this garment with Fynd…") until Fynd confirms the exact product and that its size is among the sizes the product's record lists (`validateItem`, the closet's own check). It then carries Fynd's own answer of what it holds, so it can be compared only if Fynd holds checked measurements for it. If Fynd can't confirm it, it isn't restored, the garment in use stays exactly as it was, and the shopper is told why. If Fynd can't be reached, nothing changes and Continue can be tried again. An answer that arrives after the shopper chose, changed or removed a garment is let go. Not now uses nothing and offers nothing again. While garments saved on the fit profile are in use, it is shown and not used. |
| **Add them** / No thanks | Adds the remembered garments this browser doesn't already hold, while there's room (three). Nothing held here is changed or overwritten, and the default stays. Added to an empty closet, none is made the default, so none is used on a later visit until the shopper chooses one. Each added garment is marked as not yet checked here (`validatedAt: null`), so it is checked with Fynd again before it is used. Accepting the garment and declining these, or the other way round, changes only what was accepted. |

**What doesn't move.** The Step 2 item, query and step aren't carried: the item
is found again by its link. Garments saved on the fit profile are on the server
and need no carry. Garments saved in the extension stay in the extension. A
Pages tab opened before the move keeps its old document and still reaches the
API, because the Pages origin stays on the CORS allow-list
(`test-cross-origin` drives exactly such tabs). Its next page moves.

**Sign-in after the move.** In Chrome and Edge, a sign-in made on the Pages copy
holds on Vercel: its cookie already belongs to the Vercel host. In Firefox, that
cookie was kept for the Pages site alone, so the shopper signs in once more on
Vercel. Safari, Brave and Incognito never held a Pages sign-in.

**Return links issued on the Pages copy.**

- **Stripe checkout:** `success_url` and `cancel_url` carry the project path
  (`…/AI-clothes-application/pricing.html?checkout=…`), so they land on the
  Pages copy and are moved with the query kept.
- **Email verification and Google sign-in:** they return to the recorded site
  origin plus `/account.html`, which on the Pages copy is
  `https://lxmafromnyc.github.io/account.html`. That is outside the project
  path and answers 404 (seen live on 2026-12-29). The move can't reach that
  address, so those links stay as broken as they already were. Flows started
  after the move begin on Vercel and return there.

**Not yet verified in production:**

- The Pages-to-Vercel redirect itself has not been checked on the real GitHub
  Pages and Vercel sites.
- Stripe checkout returns, and email verification and Google sign-in started on
  Vercel, still need live end-to-end checks.
- None of the return flows above has been checked against the live deployment.
- A Pages tab opened before the move keeps running the old code until it
  reloads or goes to another page.

`scripts/test-site-move-browser.js` covers all of this in Chromium, with both
production hostnames served from this checkout. It is a fixture, not live
verification.

### How a request flows

```
"a black oversized hoodie under $80"
        |
        v
  POST /api/interpret          browser sends the request plus the
        |                      vocabulary the catalogue can match
        v
  OpenAI chat completions      key lives here, server-side only
        |                      the model reads the request; it never
        |                      names a product, price, shop or URL
        v
  { categories: ["hoodie"], colors: ["Black"],
    fits: ["Oversized"], maxPrice: 80, ... }
        |
        v
  POST /api/search             the interpreted constraints, nothing else
        |
        v
  OpenWeb Ninja                q=black oversized hoodie, max_price=80
  Real-Time Product Search     key lives here, server-side only
        |
        v
  real products, each carrying its own photo
  and its own retailer offer
        |
        v
  the verification gate        drops anything without a title, price,
        |                      image, retailer or direct product URL
        v
  rendered, badged with the retailer, linking to its page
```

While that runs, the page says what is actually happening, and changes only
when something actually happened:

| From | Until | The page says |
| --- | --- | --- |
| the search is sent | the request has been read | **Understanding your request**, over the request as typed |
| the reading is back and the product search is sent | that search answers | **Finding matching products**, over what was understood: "Looking for black oversized hoodies under $80", "Looking for cozy sweaters, sweatshirts or cardigans to wear with jeans" |

`/api/search` finds the products and verifies each one in a single request, so
the page cannot see where one ends and the other begins, and it does not
pretend to with a timed "verifying" step. There is no timer in any of it: a
fast or cached search goes straight to its results, a slow one keeps its line
on screen while a hairline pulses quietly along the bottom edge of the search
box, and results, an empty answer or an error replace both the moment they
arrive. The hairline is the full width of the box at both stages, so it says
the box is working, not how far along it is; it lies inside the box's border
and padding, so the box keeps its size. While the search runs, the page keeps
the box and the stage line in view, and brings the results up when they come.
Nothing claims a count of shops or products. A garment named only as the
setting ("with jeans") is said as the setting. The lines keep their size
between stages, so the page does not move. The screen-reader status announces
each stage (the hairline itself is hidden from assistive technology), focus
stays where the shopper left it, and with reduced motion nothing moves at all.

If the interpreter fails, the frontend reads the request locally instead and
shows a notice saying so, naming the reason: no interpreter connected, deployed
without a key, unreachable, or an unusable reply.

What the page may show when there are no products depends on why:

| `/api/search` says | State | The page shows |
| --- | --- | --- |
| `503` / `404` | `not-configured` | the sample catalogue, with a notice and a `Sample` badge on every row that is not a real listing |
| `502`, or unreachable | `unavailable` | "Product search unavailable" — **no** sample rows |
| `200`, empty `products` | `empty` | "No matches found" — **no** sample rows |

The sample catalogue stands in only when nothing is connected at all. Once a
product source is configured, a failed or empty search says so plainly: a
deployment that can sell things must never pad the page with demo rows, however
clearly they are labelled. No product is ever invented to fill the gap.

A `502` says which failure it was, so it can be read straight off the
browser's network panel: `reason` is `timeout` or `failed`, `kind` is the
failure's class (`invalid-key`, `bad-request`, `rate-limited`,
`credits-exhausted`, `rate-limited-or-credits`, `server-error`, `network`,
`timeout`, `bad-response` for a 200 that is not JSON, `other`) and
`upstreamStatus` is the status the source answered with, or `null` when it
never answered. The source's own message, URLs and keys stay in the server log.

Only the source can produce a `502`. An offer lookup that fails, times out or
answers nonsense costs that one product its link and nothing else: the search
answers `200` with whatever did verify. The one exception is a search in which
NOTHING verified because the lookups ran out of time — the source returned
products, every one needed a seller's price and link, and not one lookup came
back usable before the deadline. That is a `502` with `reason: "timeout"`,
`stage: "offers"` and the same counts a `200` would carry, and the page says
the prices could not be confirmed in time; it is not charged. A search whose
lookups answered in time and showed nothing usable is still an honest empty
`200`. A cache or session store that cannot
be reached is a cache miss. A fault of Fynd's own after the source answered —
in the verification gate, the garment filter or the ranking — is a `500` with
`reason: "internal"` and the `stage`, never "the product source is
unavailable". A cached entry of another shape (written by another version into
the same store) is a miss, not a product without its link.

The OpenWeb Ninja key, country and language are read in one place
(`api/_providers/openwebninja.js`): the key is trimmed and unquoted, and the
region is sent as the two-letter codes the API takes (` US ` → `us`, `en-US` →
`en`; a value that is not a code is named in a warning and the default used).
`scripts/probe-openwebninja.js` runs `/api/search`'s own search —
`runSearch()` in `api/search.js`, everything the route does except check and
charge the shopper's allowance — on the body the page would post for the
words given (or a body copied from the browser with `--body`), under the
route's own deadline. It prints every request that reaches OpenWeb Ninja — and
Serper, when OpenWeb Ninja says its searches are spent and the route falls back
to it: source, path, parameters, header names (and whether the key sent is this
environment's, as a yes or no), status, time, and whether the clock cut it off;
then the answer `/api/search` would give, a failure classified exactly as the
route classifies it, and which source refused when it fell back.
`scripts/test-deadline.js` holds that equivalence: for the same body and
environment the probe and the route send identical requests, are cut off at the
same moment, answer every provider failure identically, fall back to Serper
with the same requests and answer, give the same 502 when the fallback is spent
too, and — with no OpenWeb Ninja key — neither asks anything (the route answers
503, the probe refuses to run). So a probe that
works with an environment means `/api/search` works with it; when one works and
the other fails, the two processes are not reading the same environment.

### Requests that describe rather than name

Shoppers often cannot name what they want: "something like a hoodie but
cleaner", "a shirt that looks like a jacket", "something cozy I can wear with
jeans". Searching those words finds hoodies, shirts and jeans — the wrong thing
each time. So every request is read a second time, deterministically and from
tables (`readConcepts` in `assets/interpret.js`), for how it names its garments:

| The request | Read as | Asked of the provider |
| --- | --- | --- |
| something like a hoodie but cleaner | compared with a hoodie; polished, minimal | `minimal quarter zip pullover crewneck sweatshirt knit pullover` |
| a shirt that looks like a jacket | a shirt crossed with a jacket | `overshirt shirt jacket chore jacket` |
| loose black pants that look nice | trousers; black; relaxed; polished | `black relaxed wide leg trousers pleated trousers` |
| something cozy I can wear with jeans | jeans only the setting; cozy | `cozy sweater sweatshirt cardigan` |
| that short jacket thing people wear over shirts | a jacket, unsure of the name; shirts the setting | `cropped jacket overshirt shirt jacket` |
| black oversized hoodie under $80 | not descriptive | exactly what it was asked before |

What it holds to:

- **Stated constraints stay strict.** Colour, budget, brand and gender are the
  shopper's, and a colour or fit that describes the setting ("with my baggy
  black jeans") is never taken for the thing wanted. "Not crazy expensive"
  prefers cheaper results; it never becomes a budget nobody stated.
- **Signals are soft.** "Cleaner", "cozy", "not too formal" order the results;
  they never filter them.
- **No guessing.** A request no table covers — "something nice for dinner" —
  is searched exactly as it always was: no dress, no black, no heels.
- **One search.** The concepts make one readable phrase — the strongest concept
  and at most two more — for one provider request, through the same fallback,
  cache, deadline and gate.
- **Ordering, not facts.** For a descriptive request, the verified products are
  put in order of how plainly each one's own title is what was meant, and the
  adapter's capped offer lookups are spent on those candidates first. Nothing is
  added to a product, and the internal score is never shown. A request that
  names its garment in shop words keeps the provider's order.

People also type badly: misspelled, in slang, in fragments, around what they do
not want. So before anything is read, the request is put in one plain form
(`normalize`): contractions are opened ("aren't" is "are not", so the "not" can be
seen), shorthand and slang are said in shop words ("trackies", "kicks"), plain
misspellings of known words are corrected ("hoddie", "jeens", "sweter") — but a
word that only looks like one ("dressed", "heather", "boat") is left alone — and
"find me" or "I'm looking for" comes off the front. Then what the request rules
out is read before anything else:

| The request | Read as | Asked of the provider |
| --- | --- | --- |
| pants that aren't skinny | trousers; not skinny | `straight leg pants relaxed trousers wide leg pants` |
| something warm but not a coat | warm; not a coat | `warm sweater fleece jacket overshirt` |
| something like a hoodie without the hood | a hoodie with no hood is a sweatshirt | `crewneck sweatshirt pullover sweatshirt knit pullover` |
| a shirt but heavier | a heavyweight shirt | `heavyweight shirt` |
| jacket that isn't really a jacket | compared with a jacket, not ruling one out | `overshirt shirt jacket light jacket` |
| i want a shirt thats kinda oversized | the talk taken out | `oversized shirt` |
| blak hoddie | black hoodie | `black hoodie` |

A garment ruled out is never the target and never searched, and a listing that
*is* one is removed after the gate (counted as `ruled-out-by-the-request`). A
fit, colour, material or logo ruled out is never searched, and listings that
have it rank below everything that does not. "Oversized but fitted" holds to
neither side. "Expensive-looking" is a look, never a price. A request that is
only talk ("something like what my mom wears") is searched as broadly as it
was asked, never as the talk itself.

Anything else after a "not" that a listing could be titled with is ruled out as
itself and as what the page's descriptors call it: "not ripped" rules out
*ripped* and *distressed*, "not see through" rules out *see through* and *sheer*
as one phrase, "no florals", "aren't chunky". "Not sure", "not into" and "not a
fan" rule out nothing. A name the request points at — "jackets like the ones in
top gun" — is neither a garment nor a search word. Thinking noises ("umm",
"uh", "fr") are dropped wherever they appear.

`/api/interpret` attaches the reading as `concepts`, only when there is one, so
the reply for an exact request is unchanged. `node scripts/test-messy.js` holds
the messy-input behaviour; `node scripts/bench-messy.js` measures it before and
after on 88 deliberately difficult requests. `node scripts/test-concepts.js`
holds all of this; `node scripts/bench-concepts.js` measures it before and after
against a fixed pool of listings (see the script for how).

### The model's reading, held to the words

The tables above are deterministic, and blind outside what they list. The served
interpreter is not blind, and is not trustworthy either: asked to read "something
nice for dinner" a model will happily answer *black dress, heels, women*. So the
two are used for what each is good at, in three layers, with one model call and
one provider search per request, exactly as before:

1. **The page's reader** (`assets/interpret.js`) puts the request in plain form
   and reads what it can: the garments and the role each plays — wanted,
   compared to, worn with, ruled out — and the shopper's own colours, fits and
   exclusions.
2. **The model** (`api/interpret.js`) answers the flat fields as it always did,
   plus a `reading`: what is wanted (`want`, up to three `alternatives`), what it
   is compared to (`comparedTo`), worn with (`wornWith`) and not wanted
   (`avoid`), and its fit, material, style and occasion.
3. **`api/_reading.js`** holds every part of that to the shopper's words before
   any of it is used:
   - a colour, brand, budget, gender, season, style or occasion is kept only
     when the request says it ("cheap" is not a budget, "denim" is not blue);
     a colour the shopper typed that the model filed under a catalogue family
     ("Bright" for red) is searched as typed;
   - a garment is kept only when the words name it or point at one (a sleeve,
     a hood, "what skaters wear", "over shirts"); a mood or an occasion never
     does, and neither does a garment the request rules out;
   - what it is worn with or compared to is never searched; an `avoid` needs a
     negation in the words; nothing ruled out is ever searched;
   - a misspelling the model corrected counts as the shopper's word when it is
     one slip from a word typed (two in a long word), and the word typed is not
     itself a word the tables know — "jumpr" is a jumper, "boat" is never boots.

   Then the two readings are reconciled. A request in shop words with no
   concepts is an **exact** search and is answered exactly as before. Where the
   tables understood the request, their reading stands and the model adds only
   exclusions and settings. Where the tables knew the garment but not what the
   comparison or the named reference asks for ("a cardigan but more structured",
   "jackets like the ones in top gun"), the model's kinds of that garment are
   searched. Where the tables found nothing, the model's checked reading is the
   reading. `understood.by` says which: `exact`, `reader`, `reader+model` or
   `model`, with what was refused and what was kept.

Everything ruled out — garments, and modifiers like *skinny*, *logo* or
*see through* — is enforced after the gate as well as kept out of the search.

#### Measuring it live

`scripts/bench-messy-queries.js` holds the requests, version-controlled: 99
messy ones and 8 plain ones as a control group. Every one has a stable id
(`M001`…, `P001`…), a type (misspelling, merged words, abbreviation, fragment,
natural language, several attributes, synonym, contradiction, size, negation,
worn-with, comparison, reference, slang, contraction, word order,
conversational, no-result, plain), its intent in words, and the rules it is
graded by. Three are requests nothing honest can answer ("cashmere sweater
under $5"): for those, zero products is the right answer.

`scripts/bench-messy-live.js` puts them through the real path. In process (the
default), each checkout runs in a process of its own: the page's own scripts
read the request as the browser does, the page's call to `/api/interpret` goes
to that checkout's real handler (which answers 503 when no interpreter is
configured, and the page reads the request locally), and the body the page
posts goes to that checkout's real `/api/search` handler — allowance, provider,
offer lookups, cache, deadline, gate, filter, ranking — for the HTTP status and
JSON the browser would get. Each request is a new anonymous visitor, and the
cache and allowance counters are kept in memory unless `--store env` is given,
so a run never writes into a configured Redis. With `--servers`, the page's two
requests go over HTTP to running servers instead (`vercel dev`, or a
deployment), with whatever environment they run with.

```sh
# this checkout against main, on the same requests, interleaved
git worktree add ../fynd-main origin/main
node --env-file=.env.local scripts/bench-messy-live.js --roots before=../fynd-main,after=.
# against running servers
node scripts/bench-messy-live.js --servers after=http://localhost:3005
```

Each run writes `results.json` (every request: HTTP status, latencies, the
failure's kind if any, the phrase asked, provider searches by source and offer
lookups, whether the route fell back, the products shown and how each was
graded) and `summary.md` to `bench-results/` (ignored by git). The summary
counts every dataset request as attempted, completed (200), failed, rate-limited
or skipped (left out by `--only`, `--set` or `--types`); says how each metric is
measured — relevance is graded automatically from patterns written before any
run, and no manual relevance judgment is made; and picks representative
successes and failures, with each kind of failure counted by kind of request. Each request is graded by the same rules
whichever checkout answered it: interpretation (target, exclusions, stated
constraints kept, nothing invented), relevant@4 and @8, strong matches and
clearly wrong in the top 8, hard-constraint violations (budget, stated colour
or gender contradicted, anything ruled out shown), products the filter removed
that were plainly what was asked, results missing where some were expected,
provider searches, offer lookups and latency. What "plainly" means is written
beside each request as patterns on the product title; a title that does not say
is counted neither way. `--reader local` measures the page's local fallback
instead of the model.

Every failure is recorded as whose it is — `environment` (503: nothing
configured), `provider` (502, with its kind), `fynd` (500, with the stage) or
`allowance` (429) — and none is ever counted as a search. A 502 that is
rate-limited, a server error, a network failure or a timeout is tried again
once after a pause (`--retries`, `--retry-delay-ms`); a refused key, a bad
request or spent credits never are. The record names each checkout's
configuration as states (provider configured or not, interpreter configured or
not, which store), never values. The run exits 2 when no search succeeded on a
checkout — the record then measures interpretation only, and its summary says
so in its first line — 1 when the judged checkout crashed, showed something
ruled out or made more than one provider search per request, and 0 otherwise.
A request the route answered from Serper after OpenWeb Ninja refused for want of
searches is counted as a fallback, not as a second search of ours.
`.github/workflows/live-validation.yml` runs the same checks on GitHub's
runners, which can reach the providers and the deployments when a sandbox
cannot. Its first job holds no key: it posts the page's request to production
and to the commit's Vercel preview (one search each, inside the anonymous Free
allowance) and prints the answer's diagnostics and `x-vercel-id`. Its second
job runs the probe, the diagnostic and the 107-request benchmark in process,
main at `9507da1` against the commit, with `OPENWEBNINJA_API_KEY` and
`OPENAI_API_KEY` from the repository's Actions secrets — and without them says
so and runs nothing. Each record is printed to the job log one line per request
and checked for the keys before it is uploaded. The benchmark is never pointed
at a deployment: a cookieless caller is metered at three searches a day, and
previews sit behind Vercel Authentication.

`scripts/diagnose-search.js --server` says whether the running server answered
as the diagnostic's own process does with the same environment, and exits 1
when either did not answer 200.

### Worth knowing

- The endpoint caps requests at 400 characters and asks the model for JSON only,
  then re-validates every field before returning it — a malformed or hostile
  reply cannot reach the matching code.
- Upstream errors are logged server-side but never echoed to the browser, since
  they can quote the request.
- Every interpretation is metered. The tokens OpenAI reports for the call are
  counted against the caller's plan — 20,000 a day on Free, a million a month on
  Pro, five million on Max — and a caller with nothing left gets a 429 before the
  model is called, so no credit is spent on a request that is over the limit. The
  frontend then reads the request locally and says on screen that it did. See
  [Plans, payments and subscriptions](#plans-payments-and-subscriptions).
- The plan comes from the stored user record, which is derived from a Stripe
  subscription. Nothing in the request reaches it: there is no header, cookie
  value or body field that raises a limit.

### Trying another model

Fynd runs on OpenAI. Whether it should is a question with an answer — how often
each model returns usable structured output, how often the fields are right,
what a search costs and how long a shopper waits — and answering it needs a
second model wired up well enough to be measured, without production moving an
inch. That is what `api/_interpreters/` is.

`AI_PROVIDER` decides which model reads a request:

| `AI_PROVIDER` | what runs |
| --- | --- |
| unset — **production** | the OpenAI path in `api/interpret.js`, unchanged |
| `openai` | the same path, named explicitly |
| `gemini` | `api/_interpreters/gemini.js`, on `gemini-3.6-flash` |
| anything else | nothing, so the endpoint answers 503 |

That last row is deliberate, and is the rule `PRODUCT_SOURCE` already follows: a
typo should be visible as a 503 rather than quietly answered by a model you did
not ask for.

An alternative interpreter returns the same raw object the OpenAI path returns,
and `/api/interpret` shapes it with its own `shapePreferences()`. So the JSON
the browser and `/api/search` receive is identical whichever model produced it —
same eleven fields, same validation, same 400-character cap, same metering on
the tokens the provider itself reported. The only difference in the reply is
`source`, which says `"gemini"` instead of `"openai"`. Nothing under `assets/`
knows any of this, and there is nothing to change there.

To try it on a preview deployment — never on production:

```sh
npx vercel env add GEMINI_API_KEY preview
npx vercel env add AI_PROVIDER preview     # value: gemini
```

`GEMINI_API_KEY` is a server-side secret like every other key here. It is read
only inside the function, sent as the `x-goog-api-key` **header** rather than as
a query parameter — so it cannot end up in a URL that something logs — and
redacted out of anything the adapter prints, including an upstream error body
that quotes it back.

**Measuring it.** `scripts/bench-interpreters.js` sends the same twenty
clothing requests to both models, with the same system prompt, the same
catalogue vocabulary and the same JSON mode, and reports valid structured
output rate, field accuracy against a fixed rubric, malformed-output rate,
latency, tokens in and out, and cost per 1,000 searches:

```sh
OPENAI_API_KEY=... GEMINI_API_KEY=... node scripts/bench-interpreters.js
node scripts/bench-interpreters.js --dry-run        # the plan, spending nothing
node scripts/bench-interpreters.js --queries=5 --only=gemini
node scripts/bench-interpreters.js --out=run.json   # every reading, for later
node scripts/bench-interpreters.js --compare=run.json   # read it back, no calls
node scripts/bench-interpreters.js --diagnose          # one call each, first
```

**Run `--diagnose` before trusting a benchmark.** It makes exactly one call per
provider and reports what came back: the HTTP status, the provider's own error
code and message, whether the request reached the provider at all, whether
authentication was accepted, and whether the reply was shaped the way the
adapter expects. A 400 costs one further call, asking again without the one
field most likely to have caused it — `response_format` for OpenAI,
`generationConfig.thinkingConfig` for Gemini — so a request-shape mismatch is
identified rather than guessed at. It exits non-zero unless both returned a
usable Fynd intent.

It exists because a whole run can fail for a reason that has nothing to do with
either model. An egress allowlist or a corporate proxy answers a blocked host
with a real HTTP response — a 403 with a `text/plain` body — which is a
perfectly ordinary upstream error as far as any client is concerned, and a run
of twenty of them looks exactly like a provider outage. So a failure now
carries its status, its headers and the provider's own message all the way into
the report and into `--out`, the error envelope is parsed from the whole body
*before* the body is truncated for logging, and a non-2xx that did not arrive
as JSON is named as what it is: something in the path answering on the
provider's behalf. A benchmark over a broken path measures the path.

It also reports, per query, where the two models actually disagree — on the
budget, colour, category, fit, brand, occasion and style — naming the reading
that matches the rubric where the rubric has an opinion, and saying so plainly
where it does not. Two models can post the same accuracy and still be wrong in
different places, which is the thing a rate cannot show you. `--compare` renders
the whole report from a file `--out` wrote, so a run made on a machine that has
both keys can be read on one that has neither.

It spends real credit on both accounts, and says how many calls it is about to
make before it makes any. Prices move, so the per-1M unit prices it costs with
are printed and overridable (`--gemini-out=2.50`). Neither key is ever printed.

Gemini's thinking is turned down to `minimal` by default: this is a short
extraction with a fixed output shape, and turning it down is what makes the
comparison against `gpt-4o-mini` a comparison of like work.
`GEMINI_THINKING_LEVEL` raises it, and thinking tokens are billed as output, so
the benchmark costs them as output.

**The Gemini 3 family changed two things this adapter sends**, so the request is
built to match the model it is going to. `temperature` is ignored by Gemini 3
and Google's guidance is to leave it out, so a 3.x request does not send it —
while a 2.5 request still gets `temperature: 0`. And `thinkingBudget` is the 2.5
field, deprecated in favour of `thinkingLevel`; sending both in one request is a
400, so exactly one is ever sent. One consequence is worth knowing before
reading a benchmark: `gpt-4o-mini` runs at temperature 0 and Gemini 3 runs at
its own default, so Gemini's readings are not as repeatable. Use `--repeat` for
a steadier number.

`gemini-2.5-flash` is not a working default any more. Google answers a request
for it with a 404 on an account that was not already using it, which is why
`--diagnose` asks the API which models the key can actually use whenever a model
404s.

**Why not the Interactions API.** Google now recommends it for new work and
calls `generateContent` legacy, but recommends is all it does: `generateContent`
remains fully supported and `gemini-3.6-flash` is served on both. The adapter
stays on `generateContent` because it is one stateless call in and one answer
out, which is exactly what the OpenAI path does — so the benchmark compares two
like things rather than a stateless call against a managed conversation. Moving
to Interactions is a separate decision, and nothing here forecloses it.

Neither model is given a response schema. Gemini has one available and OpenAI,
as called here, does not — using it would make the malformed-output rate measure
the schema rather than the model. Both replies are parsed with a plain
`JSON.parse`, and a fenced or chatty reply counts as malformed on both sides
rather than being repaired.

**Removing it** is a require and a marked block in `api/interpret.js`, plus the
`api/_interpreters/` directory. `node scripts/test-gemini.js` covers the whole
thing offline — the request, the parsing, every way a reply can be malformed, an
API error, a missing key, the key never reaching a log or a response, the shaped
output being the same object `/api/search` already reads — and holds the two
promises that matter: production with `AI_PROVIDER` unset still calls OpenAI and
nothing else, and nothing under `assets/` learns a second provider exists.

## Product search

The two halves of a search have separate jobs, and neither does the other's:

- **`/api/interpret` understands the request.** It turns "black oversized Nike
  hoodie under $80" into structured constraints. It never names a product,
  a price, a shop or a URL.
- **`/api/search` finds the products.** It hands those constraints to a product
  source, and everything shown on a card comes back from that source.

Nothing in between invents anything. The model is never asked what a product
costs or where to buy it, because it does not know — only the source does.

No provider is hard-coded: the registry in `api/_providers/product-source.js`
decides which adapter runs from `PRODUCT_SOURCE`. Unset, or naming an adapter
whose credentials are missing, and the endpoint answers 503 and the interface
says plainly that no product source is connected.

### Find Fit's product search

**Why there used to be only five products.** Find Fit's product search read
only Fynd's own catalogue (`GET /api/size-recommendation?brand=uniqlo&q=`,
`assets/catalog-suggest.js`). Its one brand module holds exactly five
hand-sourced UNIQLO US products (`api/_sizing/brands/uniqlo.js`), because no
authorized catalogue feed is connected — so whatever a shopper typed, those
five were the whole inventory, at most six suggestions, with no paging. The
live product search (`/api/search`) existed only on the Search page
(`find-clothes.html`), 12 results, one page.

**What it searches now.** Neither step of Find Fit asks the paid search: both
ask only Fynd's own list, and offer the brand's own site and Google Shopping as
links (see
[Step 02: no paid search](#step-02-no-paid-search-a-brands-own-site-instead) and
[Step 01](#step-01-searching-for-the-garment-you-own)). The Search page still
asks both:

| Source | What it holds | Cost | Asked by |
|---|---|---|---|
| `/api/search`, with `paginate: true` | live listings from the connected product source (`PRODUCT_SOURCE`: OpenWeb Ninja, Serper or SerpApi — Google Shopping and, for Serper, retailers' own pages), through the same verification gate, garment filter and caches as the Search page | one of the plan's **live product searches** per new search (3 a day on Free, as on the Search page); Load more is not one | the Search page only |
| Fynd's own list (`?brand=&q=`) | the catalogue Find Fit already browses — today five UNIQLO products, and the products of every other brand Fynd holds a sizing record of (Nike, Carhartt, H&M, Zara: see [Brands listed from Fynd's records](#brands-listed-from-fynds-records)); any merchant or authorized feed once connected. Only products matching every word | free, unmetered | both steps |

It is **not** every retailer on the internet: it is what the connected source
indexes and what Fynd's own list holds, and the page says so under the results.
With no product source connected, only Fynd's own list is searched.

The words are read by the page's own reader (`Interpreter.localInterpret`,
`assets/interpret.js`), so a Find Fit search never calls the AI interpreter and
spends no AI tokens. Every card shows only what the source returned: name,
brand when given, photo, price, retailer and the retailer's own link.

**Picking a result** fills the link box and calls `FindFitItem.lookUp()` — the
lookup a pasted link runs. A listing from a shop Fynd can't read from its
server (most of them, today) gets the existing "unavailable" answer, with the
extension and hand entry as the ways on; it is never presented as
fit-analysable. Searching, browsing and picking ask for no comparison:
comparing is still only what the existing flow does once both halves are
ready, with its own rate limits (`sizing:*`) and, for AI chart reading, the AI
allowance.

**Pages ("Load more").** `POST /api/search` with `{ intent, limit, paginate:
true }` answers as before plus:

```json
{ "page": 1, "hasMore": true, "nextCursor": "…",
  "pagination": { "supported": true, "pageSize": 20, "maxPages": 5, "repeatedRemoved": 0 } }
```

`POST /api/search { "cursor": "…" }` answers the next page in the same shape.

- **A real next page.** The cursor asks the same source that answered page 1
  for its next page of the same search: OpenWeb Ninja's `page` and Serper's
  `page` (both endpoints). Page 1 is sent exactly as before.
- **Held on the server.** The cursor is a random id in the store
  (`api/_providers/pages.js`); the intent, page size, source, page number and
  what has been shown stay server-side, so a request can't edit the cursor
  into another search, a bigger page or another source. Anything sent beside
  it is ignored.
- **No repeats.** Products already shown — by their link without tracking
  parameters, or by retailer and title — are dropped from later pages, and
  within a page.
- **What it costs.** A cursor page is **not** charged as another search: the
  shopper paid for the search on page 1. Provider cost is bounded instead: at
  most **5 pages** per paid search; each cursor is single use (a second click
  on the same one answers 409, an expired or unknown one 410) and lives 30
  minutes; and the `search:more` rate limit allows 40 pages per caller per 10
  minutes (429 `rate-limited`, apart from the plan's `over-limit`). A shopper
  whose allowance ran out can still browse the pages of a search already paid
  for, but can't start a new one.
- **Endings.** More is offered only when the source answered with at least a
  full page (before the gate), inside the 5-page depth, and only from a source
  that declares `paginates: true`. A short or empty page ends the list. A
  source can still answer a full page and then an empty next one; the page
  then says "No new products on that page" and that it's the end. **SerpApi** declares `false` (its
  light engine's paging hasn't been checked against a live answer), so over
  SerpApi there is one page and no Load more. A page that fails upstream (502)
  gives its cursor back, so Load more can be tried again.
- **Unchanged without `paginate`.** The Search page's requests carry no
  `paginate`, and are answered exactly as before, with no page fields.

**Deployment.** Cursors live in the same store as metering (`api/_store.js`).
With Redis (`KV_REST_API_URL`/`KV_REST_API_TOKEN`, as metering already
requires in production) they work across instances; on the in-memory store a
Load more that lands on another instance answers 410 and the page says to
search again. No new environment variable or key: provider keys stay
server-side as before.

#### Step 02: no paid search, a brand's own site instead

**What step 02 offers.** Fynd's own list (free, as you type), then **Find &
grab link**: for words naming one brand Fynd knows, a link to that brand's own
site search, and for any words, Google Shopping's search for them (see
[Find & grab link](#find--grab-link-google-shopping-and-paste-copied-link)).
Then **Use “…” without a link**. Step 02 never
asks `/api/search`, so it calls no paid product source (OpenWeb Ninja, Serper,
SerpApi) and spends none of the plan's live product searches. The typing
pause, Enter, reopening the popup, focus away and back, and Clear all ask
nothing. Step 01 does the same (see
[Step 01](#step-01-searching-for-the-garment-you-own)); only the Search page
still uses the paid search, metered as before.

**Why.** PR #174 searched the shops automatically from step 02 once the shopper
paused typing, spending one of the plan's searches per new set of words, and
with no source connected it said "Live product search isn't connected here".
Step 02 now finds the item without spending anything: Fynd's catalog first, the
brand's own site, a product link, or the item as named with its pasted chart.

**Which brand.** `assets/brand-stores.js` is a short, curated list of 39
clothing brands: their names, common misspellings (`lululemmon`, `abercrombe`,
`aritza`, `patgonia`) and one signature product (`super puff` → Aritzia).
`recognize(words)` names a brand only when the words name **exactly one**:
"black leggings" names none, and "nike vs adidas" or any two brands name none.
Fynd never guesses which shop was meant. Two brands' names are also everyday
words (Gap, Supreme). These are named only when the word opens the words,
alone or before a garment word: "Gap jeans" and "Supreme hoodie" do, "thigh
gap jeans" and "supreme comfort hoodie" don't. H&M is named by "H&M" or "h and
m", never "h m". The shopper's words are never rewritten.

**The link.** Under Online stores, words naming one brand get one row,
opened in a new tab (`noopener noreferrer`):

- **Search "…" on Brand ↗**: the brand's own site search for the words exactly
  as typed (spaces collapsed, encoded with `encodeURIComponent`). Listed only
  where that search address was opened in a browser on 2026-12-25 and showed
  the site's results for a test term: Everlane, Reformation, Gymshark,
  Allbirds, Quince, ASOS, Fashion Nova, boohoo, PrettyLittleThing, Zara, H&M,
  UNIQLO, Gap, Old Navy, Banana Republic, Abercrombie & Fitch, Nike, adidas,
  lululemon, Alo Yoga, Vuori, The North Face, Aritzia, Ralph Lauren, Louis
  Vuitton, Stüssy, Nordstrom, Depop, Poshmark, StockX, Grailed. Seen in that
  check: lululemon's first cold load went to its home page (the second showed
  results), Zara opens on women's results, and a North Face keyword with its
  own landing page ("nuptse") reached an error page.
- **Search "…" on Brand via Google ↗** (kind `site`, source "Via Google"):
  where no search address could be confirmed, Google's own web search for the
  words limited to the brand's domain (`https://www.google.com/search?q=site:<domain> <words>`,
  built with `URLSearchParams`; the domain from the list's own home page,
  never from the words). Opened on 2026-12-29: Google answers that site's
  pages. Used for Bombas (its search page came up blank), SHEIN (a bot
  challenge), Patagonia (its site was down for maintenance), Gucci and Prada
  (their guessed search addresses answered "not found"), Supreme (no site
  search), Amazon (couldn't be opened from the check's browser), ThredUp (its
  own search address only searches women's). It is a Google search, said as
  one: never the shop's own search. With no words, these brands still get
  **Visit Brand's official store ↗** (the home page). Until 2026-12-29 they
  got the home page for any words.
- Revolve couldn't be reached at all, so it isn't listed.

The section's note says that opening a link doesn't use the plan's live product
searches, and that a product found there can be copied and pasted back. Nothing
is fetched by Fynd for a link.

**Words with no match.** The line under the popup (`#ffq-beyond`) reads "Not in
Fynd's catalog? With the Fynd extension, open the product's page, press Fynd and
choose Send to Find Fit. Or paste the product's link, or use these words as its
name and paste its size chart." Step 2 stays zero-cost (no live product search,
decided 2026-12-26 and again 2026-12-28), so for a product Fynd's catalog doesn't
hold, the extension is the way to bring the exact product back without copying
its link: Send to Find Fit fills the item in the Find Fit tab the shop was opened
from. The note under the brand and Google Shopping links (`#ffq-brand-note`) says
the same, with copying the link as the other way. Neither brings a size chart: the
item card still asks the shopper to confirm the page's chart, or to paste one.
Use “…” without a link is always there for words typed.

#### Shop beyond Fynd: universal discovery, and the way back

**Why.** Fynd's catalog holds 16 products from 5 brands, so most items a
shopper wants aren't in it. Step 2 is the one search box, and it has to work
for any words ("Men's oversized black hoodie", "Carhartt work jacket"), not
only a brand Fynd lists. That means taking the shopper to where the product
is, at no cost, then bringing them back to this tab with what they found. It
does not make the catalog any larger: nothing found outside is listed, stored
or shared by Fynd.

**What it shows.** For any words of two characters or more that aren't a link
(and aren't a name a catalog pick put in the field), a panel under the field
(`#ffd`, `drawDiscover` in `assets/find-fit-search.js`) stays in view while
the popup is shut. It holds:

1. **Search Google Shopping for "…" ↗** (`#ffd-shopping`), the panel's one
   prominent action (secondary style: Compare sizes stays the page's one
   filled control). It opens the same address as the popup's row,
   `https://www.google.com/search?udm=28&q=<words>`
   (`FyndBrandStores.shoppingSearch`). Opened on 2026-12-29 for "men's oversized
   black hoodie", its tab was titled "… - Google Shopping", with Shopping the
   selected tab.
2. **Or search a store**: at most six of the directory's own stores, picked
   by `FyndBrandStores.discover(words)`. A brand the words name comes first.
   Then come stores for the kind of clothing the words name (`CONTEXTS`,
   whole words only):
   - resale (vintage, used, thrift…): Depop, Poshmark, Grailed, ThredUp
   - activewear (leggings, joggers, sweatpants, gym…): Nike, adidas, lululemon, Gymshark, Vuori, Alo Yoga
   - outerwear (jacket, coat, puffer, fleece…): The North Face, Patagonia, UNIQLO, Nordstrom
   - denim (jeans, denim): Gap, Abercrombie & Fitch, Old Navy, ASOS

   The broad stores fill the rest (`BROAD`: Nordstrom, ASOS, Amazon, UNIQLO,
   H&M, Gap). Each is a pill linking to that store's confirmed search (above),
   or Google's `site:` search of its domain, marked "via Google".
3. **More stores (N)**: every other store on the list, folded in a
   `<details>` that starts closed. No store outside the list, and no address
   made up.
4. **Found it? Bring it back here**: three short steps, then two buttons:
   - **Paste product link** opens the existing link box (`setPaste`), focused.
     The words stay in the field and in storage.
   - **Paste size chart** is the existing Use "…" without a link (`useAnyway`
     → Paste Size Chart).

   A closing line says what a link alone can't do. It gives Fynd no
   measurements, and sizes are compared only from a chart Fynd can read or
   the shopper pastes. The Fynd extension's Send to Find Fit is named as
   another way, never the only one.

Every link has `target="_blank"` and `rel="noopener noreferrer"`. Pressing
one (or middle-clicking it) first keeps the words, then arms **Paste copied
link** for the return. Nothing is fetched by Fynd, no external result is
shown as a product, and no live product search is spent. The popup's Find &
grab link rows are unchanged.

**What survives leaving and coming back** (all in this tab's
`sessionStorage`, which a separately opened Fynd tab does not share):

| What | Key | Notes |
|---|---|---|
| Step 1 garment and its label size | `fynd:find-fit:reference` | as before |
| Step 2 open | `fynd:find-fit:step` | Reopened by itself after a reload (`resumeTwo` in `assets/find-fit-manual.js`) once the garment can open it, when an item is waiting (as before) or, since 2026-12-29, when words searched in step 2 are kept. No Next, no focus moved, no popup, nothing searched or looked up. With neither, the page opens on step 1 with Next. |
| The words searched | `fynd:find-fit:query` | new. Written as they change and again before a store is opened. Never a link, never a pick's name, at most 300 characters. Removed when the field is emptied (Clear). After a reload they are put back with the panel. The page's own focus doesn't open the popup for them (`putBack`), but the shopper's click or typing does. Nothing is searched for them. |
| A product looked up by link, its pasted chart, the shopper's methods and tick | `fynd:find-fit:item` | as before (`assisted`, `incomplete`, `body-only`, `unavailable`) |
| A link still being looked up, or Fynd's checked record (`automatic`) | `fynd:find-fit:item` as `{ state: 'lookup', askedUrl, hint }` | new. Only the link is kept, never a copy of the record. After a reload it is looked up once more through the usual lookup, marked as the page's own (`lookUp(false, 'page')`), so it counts as no change by the shopper. Anything but an https product page is ignored. |

Returning to an open Fynd tab (the tab shown again) re-reads the signed-in
shopper's saved fit profile (`onReturn` in `assets/find-fit-reference.js`, as
before), so a change saved in another tab is the one used. The extension's
own de-duplication (payload ids) and the comparison keys are unchanged, so
returning neither imports nor compares twice.

**Private product reuse.** Not built. The account's fit profile has no field
for products being considered or for their charts (`api/_fit-profile.js`
merges only owned garments), and adding one would be new storage. Between
visits, a product found outside is kept only in the tab that found it.

**Not built yet.** Live results from Google Shopping or any shop inside Fynd
(no zero-cost source qualifies; see the Shopify check below). Reading a
product's name, photo, sizes or chart from its link alone (the link lookup
reads only what the server is allowed to fetch, and no retailer is cleared
for that today). Per-region store addresses. Stores beyond the directory's 38.

#### Find & grab link: Google Shopping, and Paste copied link

**Why.** A brand link helps only when the words name a brand Fynd lists. For
any words (a brand Fynd doesn't list, or none), the shopper still needs a way
to find the product's page. They also need an easy way back with its link,
without retyping anything.

**Google Shopping.** For any words that aren't a link, a row reads "Find “…”
across stores ↗" (`#ffq-shop`, **Google Shopping**). It opens
`https://www.google.com/search?udm=28&q=…`, built by
`FyndBrandStores.shoppingSearch` from that fixed address with `URLSearchParams`:
the words whole, encoded, never able to add a parameter or change the host.
`udm=28` is what Google Shopping's own search box sends: the form at
`www.google.com/shopping` is a GET to `/search` with a hidden `udm=28`, as read
on 2026-12-25. Opening it from this check's browser met Google's bot check, so
its results page itself wasn't seen from here. No Google API is called and
nothing of Google's is fetched or scraped. Two brands, none, or everyday words
taken for none ("thigh gap jeans") get Google Shopping alone. A recognised
brand gets its own site's row first. Pressing a link closes the popup (after
the link is followed), and focus stays in the field.

**Paste copied link.** A launcher pressed (click, or middle-click) arms it.
Once the page has been left (the window's `blur`, the tab hidden) and comes
back (`focus`, the tab shown), a small pill under the field offers **Paste copied
link** (`#ffq-clip`, with × to dismiss it and a `role="status"` line).

- **When the clipboard is read.** Nothing reads it until the pill is pressed:
  never on focus, a tab coming back, a timer or the page opening, so no
  permission prompt appears by itself. Pressed, it calls
  `navigator.clipboard.readText()` once, in a secure context, as the browser
  permits.
- **What it accepts.** The text, trimmed, is taken only as a product link, as
  Check product link reads one (`readLink`: http(s), a dotted host, not a
  shop's home page). `javascript:`, `data:`, `file:`, plain text and malformed
  addresses are refused. A link goes through the same lookup as one typed into
  the field (`takeLinkText` → `FindFitItem.takeLink`), once, with its usual
  answer and fallback (Paste Size Chart when the page can't be read).
- **The words stay.** A link from the pill leaves the words searched in the
  field and the search as it was (no link box opened), so **Change item** comes
  back to those words and their Official store and Google Shopping links, and
  another listing can be brought in without typing them again. A link that was
  the field's own text still empties the field and goes to the link box: a
  link is never kept as the words searched.
- **Fallbacks.** Nothing copied, not a link, or a home page: said, and the
  pill stays. Access refused, or no clipboard in this browser: "Clipboard
  unavailable — paste the product link into the field instead.", and the pill
  isn't offered again on that page. Pasting or typing a link into the field
  works as before.
- **When it goes.** It's shown once per launch and return. ×, Clear, emptying
  the field, or a link taken dismisses it; only another launch offers it again.
  Coming back never reopens the popup or moves focus. Nothing copied is stored,
  logged or sent before the press, and only the link itself is passed on.

**No product listings in Fynd.** These are links to search pages outside Fynd:
Fynd lists no Google Shopping or retailer products itself, and no in-app product
source qualifies (see the Shopify check above). A chart image or screenshot
isn't read anywhere in Fynd, so none is offered: the chart's text pasted
(Paste Size Chart) and the Fynd extension stay the ways in without a product's
page.

**No product search of brands' own stores.** Fynd lists no products from
these sites. Each Shopify candidate's public predictive search
(`/search/suggest.json`) was checked on 2026-12-25 and again on 2026-12-26,
one request each: robots.txt first, the endpoint only where robots.txt
allowed it, then the store's own terms (`/policies/terms-of-service`) only
where the endpoint answered. None could be used.
`STOREFRONT_CHECKS` in `assets/brand-stores.js` records why, as of
2026-12-26:

| Outcome | Stores |
|---|---|
| robots.txt disallows `/search` (or every address with a query) for all agents | Gymshark, Vuori, Buck Mason, Fashion Nova, Stüssy |
| robots.txt itself answered a bot challenge or 429: no rules could be read | Bombas |
| the endpoint answered 404 | Skims, Quince |
| robots.txt allows it and the endpoint answers, but the terms forbid automated access (robots, spiders, scripts, crawling or scraping) | Kith, Faherty, Allbirds, Alo Yoga, Marine Layer |

**Not built yet.** A product search of a brand's own store: it needs a store
whose endpoint, robots.txt and terms all pass. There's no per-region store
choice: the links are the US sites. Marketplace and resale links (Depop,
Poshmark, StockX, Grailed, Nordstrom) search that site, not the brand.
`FyndLiveSearch.create`'s `rows`, `keep` and `phrase` options (and
`want`/`forget`) were step 02's and are now unused.

#### Step 01: searching for the garment you own

Step 01's box ("Search a garment you own") offers what step 02 offers, for the
garment the shopper already owns, and never asks the paid search:

1. **Fynd catalog** — Fynd's own list as the shopper types (`FyndSuggest.attach`
   with `casual` and `owned`): the catalogue and every record Fynd holds, free
   and unmetered, first in the box. No match says "No match in Fynd's catalog."
   with the ways on still under it.
2. **Find & grab link** — for words naming exactly one brand Fynd knows
   (`FyndBrandStores.recognize`: never two, never an everyday word taken for a
   brand), **Find “…” on Brand ↗**: that brand's own site search for the words as
   typed (`FyndBrandStores.shortcut`), or "Visit Brand's official store" where
   only its home page was confirmed. For any words, **Find “…” across all
   stores ↗**: Google Shopping's search for them
   (`FyndBrandStores.shoppingSearch`). Both open in a new tab
   (`noopener noreferrer`); nothing is fetched by Fynd.
3. **Use without a link** — **Use “…” without a link**: the garment exactly as
   the shopper named it (below).

Fewer than two characters, or a link, shows none of it. Typing, Enter and the
box's own buttons never reach `/api/search` and spend no live product search;
Enter with nothing listed searches nothing. Step 01's old **Search shops**
button, its listings and Load more (`FyndLiveSearch.create`) were removed; the
module stays in `assets/find-fit-search.js` with no Find Fit caller.

**Paste copied link.** Back from a launcher, the same pill as step 02's
(`FyndClipReturn` in `assets/find-fit-search.js`, one per search box) offers
**Paste copied link** under the field. The clipboard is read only when it is
pressed, once, in a secure context; empty, not a link, a home page or access
refused are each said, and refused is not asked again on the page. A product
link from it goes to step 01's own `useLink` — the same lookup
(`POST ?check=1`) and product preview (`?preview=`, "From external link · Not
verified") as a link pasted into the field — never to step 02's item lookup.
Nothing of the clipboard is kept or logged.

**Use “…” without a link** (`useNamed`, `keepNamed`). The words become the
picked garment's name, with "Named by you — no product link" on its card; the
shopper chooses its kind and the size on its label from the label sizes. No
link, no brand (never read from the words), no record, no measurement. It is
kept in the fit profile's own shape for its type (`namedGarment`, held to
`normaliseGuide` through `checked`): where the type keeps a product (GARMENTS'
`favorite`: T-shirts, hoodies, sweatshirts) the words are
`anchor.product.name` and the product holds nothing else; a `named` type
(Other) keeps them as its `name`; any other type keeps only the size. Its
`favorite` is left unanswered (`null`): that field is the shopper's answer to "Do
you own a … that fits you exactly how you like?" (`perfect`, `close`, `none`),
which the engine reads, and naming a garment answers nothing.
It is never saved to the fit profile (`find-fit-save.js` refuses it through
`FindFitReference.namedOnly()`): there the engine may match a product's name
against Fynd's records, and a name is never sizing evidence.
It is never a reference garment (`usable()` is never ok for it): it is kept
by its label alone (`labelReference()`, `record: false`, `url: null`), so
step 02 opens, and the server's estimate for it can only answer
`no-product-link` (`api/_sizing/estimate.js`). It is not added to the closet
on this device (that is keyed by a product's link).

**No favorite answer from Step 1.** Step 1 never asks that question, so no garment
it keeps carries one: a product found by search or link (checked, or kept by its
label), a closet garment used again, and a wardrobe anchor are all kept with no
`favorite` key at all (it used to fill in `perfect` by itself, from a hidden
`ffr-favorite` field, now removed). The schema reads that as unanswered (`null`).
Nothing else changes: the engine treats unanswered as it treated `perfect` (only
`close` lowers its reliability, and only `none` drops the garment), so a
product-linked garment is compared exactly as before. Because the key is left out,
not sent as `null`, saving a Step 1 garment to the fit profile
(`saveGuide`) keeps an answer the shopper gave there; a new one is stored
unanswered. Answers the shopper gave on the fit profile page are read and used as
saved. Garments saved earlier with Step 1's made-up `perfect` are not rewritten.

**What a shopper is told about an unanswered garment.** The engine's `recommend()`
(`api/_sizing/engine.js` `reasonsFor`, `fitScale.relativeTo`, protected) words a
reference garment as one "you said fits" for any answer but `close`. No page shows
that text: a profile with a reference garment is decided through `compare()`
(`decision.js` `hasReference`), whose output never claims an answer (only `close`
adds its own "You said your reference is close…" caveat); the search page's sizes
(`?fit=`) take their summary from `compare()`, or from `recommend()` only for a body
estimate; the server's estimate and preliminary read `recommend()` only for its
numbers; and no page or the extension asks for `recommend()`'s answer itself
(`?product=` without `compare`, `estimate` or `candidate`). The compare page lists
"Exactly how I like it" or "Close to how I like it" only for an answer given.
`scripts/test-find-fit-search-browser.js` ("favorite wording") checks Find Fit, the
compare page and `?fit=` as drawn, unanswered against `perfect`, `close` and `none`.

**A link's product.** A link pasted, typed or taken from the clipboard is
checked against Fynd's own records (`POST /api/size-recommendation?check=1`;
nothing is fetched to answer):

| What Fynd holds for that exact product | What happens |
|---|---|
| A **checked** record (an exact link to the brand's own page for a record that is verified) | Said so; its published garment measurements in the label's size stand in for the shopper's, by the engine's existing rule |
| A record not yet checked, a body-only chart, or **nothing** | Said plainly; the product is kept by the size on its label alone (`keepLabel`) — never a general brand chart or another model's measurements |

What a comparison then uses is decided only by the engine
(`api/_sizing/engine.js` `prepare`): an exact match (`matchProduct`, exact
mode) to a **verified** record in the label's size, or the shopper's own
measurements, held to the method rules — never a brand-level chart, never
another model. A garment kept is saved with the existing save
(`assets/find-fit-save.js`, the fit profile's own shape), and a saved garment
is shown and used as before.

**Not built yet.** No in-app product feed for either step: the launchers only
open the brand's site or Google Shopping.

**Tested by** `scripts/test-search-pages.js` (the handler on a stand-in source
with a generated inventory: different queries, pages, cursors, endings,
metering, the adapters' `page` parameters) and
`scripts/test-find-fit-search-browser.js` (the page in Chromium against the
real handlers).

### OpenWeb Ninja (the provider Fynd runs on)

[Real-Time Product Search](https://www.openwebninja.com/api/real-time-product-search)
searches Google Shopping's cross-retailer index, so one query reaches Amazon,
Walmart, Target, Nordstrom, ASOS and the long tail of clothing merchants rather
than one shop's catalogue. Set these in the server environment:

| Variable | Required | Purpose |
| --- | --- | --- |
| `OPENWEBNINJA_API_KEY` | yes | Your API key, sent as the `x-api-key` header. |
| `OPENWEBNINJA_SUBSCRIPTION` | yes | `active` only while the OpenWeb Ninja plan is paid for. Anything else — unset included — and the adapter counts as not configured and makes **no request at all**, even with a key present: `/api/search` answers 503 and the Search page shows its labelled sample items. |
| `PRODUCT_SOURCE` | no | Which adapter to run. Left unset, the OpenWeb Ninja adapter is used when its key is present and `OPENWEBNINJA_SUBSCRIPTION` is `active`. Set it only to run a different one. |
| `OPENWEBNINJA_COUNTRY` | no | Marketplace to search, ISO 3166-1 alpha-2. Defaults to `us` |
| `OPENWEBNINJA_LANGUAGE` | no | Result language, ISO 639-1. Defaults to `en` |

Set them on the server only. The key is read inside the serverless function,
sent as a request header rather than in the query string, and never included in
a response — a 502 from the provider is logged server-side and reported to the
browser as a generic message, so neither the key nor the upstream body leaks.

```sh
vercel env add OPENWEBNINJA_API_KEY production
```

Setting `PRODUCT_SOURCE` is not necessary — an unset value runs the OpenWeb
Ninja adapter whenever its key is present, so there is no second variable that
has to agree with the first. An explicit value always wins, and one naming no
adapter selects none, so a typo surfaces as a 503 rather than quietly running
something else.

Environment variables apply to the next build, not the running deployment, so
redeploy after adding them.

#### Intent to query

The adapter builds one search phrase from the interpreter's output, in the
order a shopper would type it — gender, colour, fit, style, brand, garment,
occasion, then any remaining keywords:

```
{ colors: ["black"], fits: ["oversized"], brands: ["Nike"],
  categories: ["hoodie"], maxPrice: 80 }

  ->  q=black oversized nike hoodie & max_price=80 & country=us
```

Only words the shopper's own request produced are used. `season` is left out
deliberately: it reads as a keyword to the search engine and would narrow
results on a word used descriptively. The stated budget is passed to the source
as `max_price`, and any offer that still comes back above it is dropped.

#### Mapping

Confirmed against a live response: the commerce fields appear at the **top
level** of a search record, not only nested under `offer`. Both shapes are read.

| Fynd | OpenWeb Ninja |
| --- | --- |
| `title` | `product_title` |
| `imageUrl` | `product_photos[0]`, from that product's own photo list — the first entry that is an absolute **https** URL, since the pages are served over https and a browser refuses an http image before it requests it. A record whose photos are all unusable is rejected as `image-url-not-https`, one with no photos as `missing-image-url`. |
| `price` | `price`, or the price of the resolved offer |
| `retailer` | `store_name` — a domain, e.g. `nike.com` |
| `productUrl` | the resolved offer's `offer_page_url` — **never** `product_page_url` |
| `brand` | `product_attributes.Brand`, when present |

#### Where a direct retailer URL actually comes from

`/search` returns Google Shopping's **product view**. Its `product_page_url` is
a Google URL — a live response returned a `google.com/search?…` URL in it. It is
never the retailer's page, so it is never used as one. `store_name` is a domain,
and a domain is not a URL: no link is ever built from it.

The per-seller links live behind a second endpoint, confirmed in the vendor's
OpenAPI manifest:

```
GET /realtime-product-search/v2/product-offers?product_id=…
"Get all offers available for a product. Each page of offers contains
 offers from 10 sellers."
```

So the adapter:

1. uses whatever link the search record already carries, if it is a real
   retailer URL — some records have one
2. otherwise asks `/product-offers` for that `product_id` and takes the first
   offer that has one, preferring the shop the search result named
3. otherwise leaves the record without a URL, and the gate drops it

Nothing is inferred at any step.

**This costs one extra request per product that needs a link.** A page of 12
products is up to 13 requests rather than 1. On the $25/mo Pro plan that is
roughly 770 shopper searches a month rather than 10,000. Two knobs bound it:

| Variable | Default | Effect |
| --- | --- | --- |
| `OPENWEBNINJA_RESOLVE_OFFERS` | on | `off` skips the lookups entirely — cheaper, and almost everything is then dropped for having no retailer link |
| `OPENWEBNINJA_OFFER_BUDGET_MS` | 6000 | total wall-clock budget for the lookups; whatever resolved by then is what shows |
| `OPENWEBNINJA_OFFER_LOOKUP_TIMEOUT_MS` | 2500 | how long one lookup may hold a worker; a straggler's worker moves on to the next candidate, so slow sellers cannot starve the ones behind them. The straggler itself runs on to the request's deadline and its answer is used if it arrives in time — the same lookups start at the same moments either way. Each answer's time to headers and to the whole body is reported in `diagnostics.offers.lookupTiming` |

#### Which records are worth a lookup

Since a lookup is a whole request, it is only spent on a record that could
actually reach the page:

* **A record the gate could never show is never looked up.** No offer can
  supply a photo or a title, so a record missing one is passed over. The gate
  itself is asked — the record is put to `toProduct()` with a stand-in offer —
  rather than a copy of its rules being kept here, which would drift from it.
  Each one is counted in `diagnostics.offers.skippedUnfit` under the gate's own
  name for the fault.
* **The search stops when twelve products would be SHOWN**, not when twelve
  links have been resolved. A link can resolve and still not be displayable: it
  can be a redirect, its offer can carry no price or no shop, its price can be
  over the shopper's budget, or two records can resolve to the same URL, which
  the gate shows once. Counting links is what used to stop the search at twelve
  and leave the grid with nine cards in it.
* **Only as many lookups as the page still needs are in flight.** Four at a
  time as before, but a worker starts one only while the answers already
  outstanding could still leave the page short, so finishing one product short
  costs one lookup rather than four.
* **A hard cap of `wanted + LOOKUP_SLACK` lookups per search**, so poor data
  cannot run the request count down the whole candidate list. `LOOKUP_SLACK` is
  8, making the ceiling 20 lookups for a page of 12. Measured over 140 seeded
  searches, that costs what the uncapped behaviour cost — a tenth of a request
  per search — for one and a half more products and twice as many full pages,
  with a worst case of 21 requests where the old one could reach 25. Lower it
  to 4 when provider quota rather than a thin page is the binding constraint:
  1.9 requests a search cheaper, about one product thinner. The full table is
  in the comment on the constant.

A record's own stated price is deliberately **not** used to skip a lookup. It
is not a bound on what the sellers charge: the same record priced at $87.97 has
been seen with one seller offer at $54 and another at $240. The budget is
applied to the offer's own price, after the lookup.

Measure any of this offline, with no key and no network:

```sh
node scripts/bench-offer-resolution.js --out=before.json
node scripts/bench-offer-resolution.js --compare=before.json
```

It runs six scenarios of varying data quality through the adapter and the gate
with both endpoints stubbed, and reports requests, lookups, products shown,
gate pass rate, modelled latency and wasted lookups.

Lookups also stop early once enough records have a link, and only products
that need one are looked up at all.

#### Caching, and what it is allowed to change

Two shoppers asking for "black oversized hoodie under $80" ten minutes apart
used to cost the same eighteen OpenWeb Ninja requests each. `api/_cache.js` is
what stops that. It has two layers, both kept in the same Redis-over-HTTP store
(`api/_store.js`) that already holds accounts, sessions, usage counters and
rate limits — there is no second database and no new service.

| Layer | Key | TTL | What is stored |
| --- | --- | --- | --- |
| Search results | the normalized intent, the provider, the page size and the marketplace | 30 minutes | The **records** the adapter produced, and its funnel |
| Product offers | the product's own id, the marketplace, and the shop the search record named | 2 hours | The one offer the adapter picked: price, currency, retailer, retailer URL |
| No usable offer | the same | 5 minutes | That this product had nothing showable |

The shop is in the offer key because `pickOffer()` **prefers** the offer whose
seller matches the shop the search result named, falling back to the first
usable one. The same product id found by one search that named Nordstrom and
another that named Nike resolves to two different retailer offers — both real,
both correctly priced, and not interchangeable — so they are two entries. The
rest of the intent is deliberately absent: colour and budget do not change
which seller stocks an item, so two searches landing on the same product in the
same shop are still one lookup. It over-keys negatives slightly, since "no
seller had a usable link" does not depend on the preferred shop; one key shape
for both outcomes is worth that, and the error is in the safe direction.

Four rules hold the whole thing up:

- **What is cached is records, never products.** A hit runs through the same
  verification gate in `product-source.js` that a live answer does, at the
  moment it is served. A record whose link would fail the rules today is
  dropped today, whatever it was when it was stored.
- **Only a verified answer is stored.** A search that reached the gate and came
  back with nothing is not cached: it may be the provider having a bad minute,
  and half an hour of that is not worth keeping.
- **A failure is never an answer.** A 429, a 500, a timeout and a torn
  connection all mean "we do not know". None of them is written down, as a
  result or as a negative — so a provider that is briefly unwell does not
  become five minutes of a product that is actually in stock being hidden.
- **A cache hit is still the shopper's search.** It costs them exactly one
  metered search, the same as a cold one. What the cache changes is what it
  costs *us*.
- **A warm answer is the cold answer.** Every field that decides which offer
  comes back is in the key, so a hit shows the same shop, price and link a cold
  search would have shown. The benchmark asserts it pass by pass.

The key is a SHA-256 digest of the normalized intent plus everything else that
changes an answer — provider, page size, country, language, whether offer
resolution is on. Case and spacing are normalized away, so "Black" and " black "
are one search; order within a field is **not**, because the adapter builds its
query phrase in that order and `["black","white"]` asks the provider a
different question from `["white","black"]`. Every intent field is in the key,
so two budgets, two colours or two fits are never one entry. The prefix carries
a version — `fynd:cache:v1:` — so bumping one constant invalidates everything
without touching the store.

Ten identical searches arriving at once would all miss and all call the
provider, so the first one runs and the other nine wait on it, in process,
bounded at 64 keys in flight. A distributed lock would add a second failure
mode — a holder that dies, a lease that has to be renewed — to a problem that
does not need one; losing coalescing across instances costs at most one
duplicate search per instance.

Every reply carries `diagnostics.cache`: hits, misses, negative hits, what was
stored, and how many provider requests the hit saved. Counts only — no key, no
digest, nothing a search was stored under.

| Variable | Default | Purpose |
| --- | --- | --- |
| `FYND_CACHE` | on | Set to `off` to disable both layers and the coalescing with it. The provider then behaves exactly as it did before any of this existed. |
| `FYND_SEARCH_CACHE_TTL_SECONDS` | `1800` | How long a verified search answer is reused |
| `FYND_OFFER_CACHE_TTL_SECONDS` | `7200` | How long a resolved offer is reused |
| `FYND_OFFER_NEGATIVE_TTL_SECONDS` | `300` | How long "this product has no usable offer" is remembered |

With no Redis configured the cache falls back to the same per-instance memory
driver everything else falls back to, and a store that cannot be reached is
simply a miss: the search goes to the provider and the shopper is answered.

Measured on the seeded scenarios in `scripts/bench-offer-resolution.js`, which
runs each of them cold, warm, and warm-offers-only:

| Pass | Requests / search | Latency | Products shown | Cache hit rate |
| --- | --- | --- | --- | --- |
| Cold (and with `FYND_CACHE=off`) | 18.5 | 2200 ms | 9.83 | 0% |
| Warm, inside the search TTL | 0 | 1 ms | 9.83 | 100% |
| Search TTL expired, offers still warm | 5.5 | 909 ms | 9.83 | 71.8% |

The products shown are identical in all three, in the same order — the
benchmark asserts it rather than trusting it.

#### Response fields: what is verified, and what is not

The request parameters above are taken from the vendor's own OpenAPI-derived
manifest, shipped in `@openwebninja/mcp-server`. The response field names come
from the vendor's published documentation and have **not** been confirmed
against a live call in this repository.

The mapping is therefore written to fail closed. It accepts the documented
spellings and their obvious variants, and anything it does not recognise
produces a record missing its required fields — which the gate rejects and
counts. A wrong field name shows up as an empty result set with a populated
`rejected` tally. It can never show up as an invented product.

To confirm the live shape, run the probe with a real key:

```sh
OPENWEBNINJA_API_KEY=... node scripts/probe-openwebninja.js "black oversized hoodie"
```

It prints the response envelope's keys, every key on the first product and on
that product's offer, the record the adapter maps out of it, and the gate's
verdict for the batch — enough to see at a glance which alias to add if a name
differs.

The probe calls the provider directly with the words as typed. It does not go
through what a browser's search goes through — the page's reading of the
request, `/api/search`'s intent, its query, the cache, the offer lookups, the
gate and the garment filter — so a probe that works and a search that fails
are not a contradiction. To see the browser's search, run:

```sh
node --env-file=.env.local scripts/diagnose-search.js "a baggy hoodie thats light grey and its cozy"
node --env-file=.env.local scripts/diagnose-search.js --server http://localhost:3000 "..."
```

It builds the body the page sends with the page's own code (as it does when
`/api/interpret` is not configured), runs it through the real handler, lists
every provider request with its status, and on a 502 prints the exception the
search threw: name, message, cause and stack. With `--server` it also posts the
same body to a running local server, so a server whose environment differs
from `.env.local` shows up as the server failing where the script does not. It
prints no key, cookie or header value.

### Etsy (kept, unused)

`api/_providers/etsy.js` still works and is still registered, but production
never calls it: nothing selects Etsy unless `PRODUCT_SOURCE=etsy` names it
explicitly, and an unset `PRODUCT_SOURCE` runs OpenWeb Ninja instead. Deleting
one `require` and one registry line removes it entirely. It searches a single
catalogue, which is why it is no longer the default.

### SerpApi (registered, not in use)

`api/_providers/serpapi.js` reaches the same Google Shopping index through a
different vendor. It is registered so the two can be measured against each
other on the only question that matters here — how many records survive the
gate with a link to the retailer's own product page — and nothing selects it
unless `PRODUCT_SOURCE=serpapi` names it. Fynd still runs on OpenWeb Ninja.

It searches `engine=google_shopping_light`, the cheaper and faster Google
Shopping surface; `SERPAPI_ENGINE` switches it to the full `google_shopping`.

Two differences from the OpenWeb Ninja adapter are worth knowing:

* **The key travels in the query string.** SerpApi accepts no key header. The
  adapter reads `SERPAPI_API_KEY` only inside the function, never returns it,
  and puts every string it might log through `redact()` first, which replaces
  the key with `***`.
* **A shopping result's own links belong to Google.** `product_link` is
  Google's comparison page and `serpapi_immersive_product_api` is an API
  endpoint, so
  neither is ever shown as a product URL. Each candidate field goes through
  `looksDirect()`, which refuses every Google and SerpApi host, and a record
  left without a retailer URL is dropped by the gate rather than linked
  somewhere it should not be. When a result carries no direct link, the
  `google_immersive_product` endpoint is asked for that product's stores, by
  the page token the result carries — Google retired the Product service, and
  a call to it now answers "The Google Product service is no longer offered by
  Google." A failure that will repeat, a retired service or any 4xx, stops the
  lookups for the whole search and is reported once as
  `diagnostics.sellers.halted` rather than made once per record. One
  extra request per product, counted in `diagnostics.requests`, which is what
  the cost per search is computed from. `SERPAPI_RESOLVE_SELLERS=off` skips
  that step.

Which live field actually carries a merchant URL is answered against a real
response rather than assumed:

```sh
SERPAPI_API_KEY=... node scripts/probe-serpapi.js "black oversized hoodie"
```

It prints the plan and the searches left on it (the account endpoint is free),
every key on the first result with each URL classified — retailer page,
Google's own, SerpApi's own, redirector or listing page — how many of the batch
carry a usable link inline, the record the adapter maps, and the gate's verdict
for the whole batch. Add `--sellers` to spend one more request on seeing what
the sellers endpoint returns.

Then measure it:

```sh
SERPAPI_API_KEY=... node scripts/bench-serpapi.js --queries=5 --max-requests=40
```

It runs realistic shopper searches through the adapter and the gate and reports
usable products per search, products shown, full-page rate, direct retailer-link
rate, latency, duplicates, retailer diversity, requests per search and cost per
search — the last at the plan's own price per request, read from the account
rather than assumed. A run spends real quota, so it states the worst case
before it starts, refuses to start when that exceeds the searches left, and
stops at `--max-requests` whatever happens. `--out=path.json` writes the whole
result for comparing against another provider later.

#### The Serper fallback, and what its response actually carries

Serper (`api/_providers/serper.js`) is the source discovery falls back to when
SerpApi reports its search allowance gone. It answers `POST /shopping`, and the
open question about it is the same one the SerpApi probe exists for: whether a
result carries the retailer's own product URL anywhere, and under which key.

```sh
SERPER_API_KEY=... node scripts/probe-serper.js "Boxy Cotton Tee"
```

One live request. It prints the envelope's keys, `shopping[0]` raw and entire,
then **every** url-valued path anywhere in that result — nested objects and
arrays included, named by the exact path (`offers[0].link`, not "somewhere in
offers") — each classified by the gate's own rule: a retailer product page,
Google's own, a Google-hosted image, a forwarder and where it forwards to, or a
URL the gate refuses and why. Then the same question across the batch, the
record the adapter maps, and the gate's verdict.

If no result carries a retailer URL, it spends one more request on the web
`/search` endpoint and classifies the organic links the same way, because
whether ANOTHER Serper result type carries a merchant URL is the question a
`/shopping` response with none leaves behind. `--no-search` suppresses that,
`--search` forces it, `--all` walks every result rather than the first. Nothing
is written and the key is stripped by value out of every line, so a product URL
is printed whole rather than mangled by a redaction pattern.

#### What the probe found, and what discovery does about it

Run against a live key for one catalogue row: `/shopping` returned **40 results,
every one of them carrying a single url-valued field — `link` — and every one of
those a google.com Shopping URL**. No retailer URL anywhere in the response: not
under another key, not nested, not embedded in a forwarder. The shopping
endpoint cannot answer the question discovery asks, and reading it differently
will not change that.

The same query put to the web endpoint returned 9 organic results, all 9 of them
retailer URLs that pass the link rule. So discovery escalates:

1. Serper's `/shopping` is asked first, as before.
2. When that batch comes back with no retailer URL at all, `/search` is asked
   once for the same phrase, built by the same `queryFrom()`.
3. The rest of that row's phrasings go straight to `/search`, so a row pays for
   the linkless surface once rather than once per phrasing. Nothing is
   remembered across rows.

An organic record carries **a title and a link, and nothing else** — no price,
no photo, no retailer, because the endpoint supplies none of them and a
hostname is not a shop's name. That has two consequences, both deliberate:

* it can never reach `/api/search`, whose gate wants five fields from the
  source and would refuse a record with two. `searchOrganic` is not part of
  the provider contract either: `name`, `configured` and `search` are what
  `/api/search` runs on, and they are unchanged.
* it can feed catalogue discovery, which wants a page to read. The candidate
  goes through the link rule, the semantic gate on its title, the page stage
  and the four image gates in exactly the order a SerpApi listing does. The
  photo is read off the retailer's own page and proved to belong to that
  product, and the row keeps its own name, brand and price — discovery writes
  `productUrl`, `imageUrl` and `imageEvidence`, the same three fields as ever.

If nothing clears every gate, nothing is written. A fallback that cannot prove
a photo writes no row, which is the same rule the rest of discovery runs on.

### Testing the pipeline

Offline, with no key and no network — intent, mapping, the gate's rejection
rules, and the JSON `/api/search` returns:

```sh
node scripts/test-pipeline.js
```

The rest of the suites, all offline except the two that drive a browser:

```sh
node scripts/bench-offer-resolution.js  # what one search costs the provider
node scripts/test-concepts.js  # descriptive requests: what they mean, and what must not change
node scripts/test-messy.js     # misspelled, slang, negative and conversational requests
node scripts/test-reading.js   # the model's reading held to the shopper's words
node scripts/test-bench-messy-live.js  # the benchmark's requests and grading, and stand-in runs through the real handlers
node scripts/bench-messy.js --compare before.json after.json  # 88 messy requests, before and after
node scripts/bench-concepts.js --compare before.json after.json  # descriptive requests, before and after
node scripts/test-cache.js     # the search and offer caches, and what they may not change
node scripts/test-gemini.js    # the Gemini interpreter, and what did not change
node scripts/test-serpapi.js   # the SerpApi adapter, its links and its costs
node scripts/test-stripe.js    # payments and subscriptions
node scripts/test-auth.js      # accounts, sessions, tokens, OAuth
node scripts/test-catalog-images.js  # the catalogue image extractor's gates
node scripts/test-catalog-prices.js  # the catalogue price extractor's gates
node scripts/test-ui.js        # the interface, its palette, its contrast, and a search in progress
node scripts/record-demo.js    # re-records the Search page's demo video
node scripts/test-demo-audio.js     # the demo's sound: loudness, ducking, captions
node scripts/test-demo-film.js      # the demo film: length, order, every store frame real
node scripts/test-e2e.js       # the whole sign-in flow, in a real browser
```

#### Continuous integration

Every pull request into `main`, and every push to `main`, runs
`.github/workflows/ci.yml`: the suites named in `scripts/ci-tests.js`, in two
jobs, the Node suites and the browser suites (in Playwright's Chromium). The
same command runs them anywhere:

```sh
npm ci && npx playwright install chromium   # once; ffmpeg on the PATH too
npm test                                    # every required suite
node scripts/ci-tests.js node               # or one group: node | browser
```

Every suite is offline and keyless. It stubs its own network,
`scripts/ci-offline.js` refuses any connection off the machine, and each suite
starts with a clean environment, so a key in your shell never reaches a test;
the workflow references no secret. A suite passes only when it exits 0 and
reports a count with nothing failed and nothing skipped. A browser suite that
skips itself because Chromium would not start is a failure, not a pass. A new
`scripts/test-*.js` has to be added to a group, or to `NOT_RUN` with its
reason, or the run stops.

`test-catalog-prices` is back in the browser group. Its one failing test,
"the live shape: the endpoint the page asks answers instead" (expected `49.9`,
read `undefined`), was a fault in the extractor: a JSON-LD offer counted as
the evidence that confirmed the same page's schema.org record, so a stale
`$7.90` written for crawlers stood against the `$49.90` the page priced from,
and nothing was written. A JSON-LD offer no longer vouches for markup.
`NOT_RUN` is empty, so CI's known-failing step has nothing to run.

Against a live deployment, with the request the interpreter produces for
"black oversized hoodie under $80":

```sh
./scripts/verify-search.sh https://ai-clothes-application.vercel.app/api/search \
  https://lxmafromnyc.github.io
```

It checks that every product the browser receives has a title, an absolute
image URL, a real price, a named retailer and a direct retailer product URL,
that none links to Google or another aggregator, and that none is over the
stated budget.

Or call it by hand:

```sh
curl -s -X POST https://ai-clothes-application.vercel.app/api/search \
  -H 'Content-Type: application/json' \
  --data '{"intent":{"categories":["hoodie"],"colors":["black"],"fits":["oversized"],"maxPrice":80},"limit":6}'
```

What the reply tells you:

| Response | Meaning |
| --- | --- |
| `"source":"openwebninja"` with a populated `products` array | Live. Each entry carries a real title, price, image URL, retailer and product-page URL. |
| `"source":"openwebninja"`, `products` empty, `rejected` populated | The source answered but nothing passed the gate. `rejected` names the fault for each dropped record; run the probe above to compare with the live field names. |
| `503` `"No product source is configured."` | `PRODUCT_SOURCE` is unset, or names a provider whose credentials are missing. Environment variables only apply to deployments built after they were added, so a redeploy is usually what is missing. |
| `502` | The provider was reached but failed. The reason is in the function logs, never in the response. |

### Adding another provider

1. Create `api/_providers/<name>.js` exporting `{ name, configured, search }`:

```js
module.exports = {
  name: 'example',
  defaultRetailer: 'Example Store',
  configured: () => Boolean(process.env.EXAMPLE_API_KEY),
  async search(intent, { limit }) {
    // intent is the interpreter's output:
    //   categories, colors, occasions, fits, brands, styles,
    //   maxPrice, minPrice, season, gender, keywords
    // return raw records; field names are mapped for you
  }
};
```

2. Register it in `PROVIDERS` in `product-source.js`.
3. Set `PRODUCT_SOURCE=example` and the provider's credentials in Vercel.

That is the whole integration. The frontend, the schema and the rendering do
not change.

### The verification gate

Every record must arrive from the source with all five of:

```
title   price   imageUrl   productUrl   retailer
```

A record missing any one is dropped, never filled in.

`brand` is optional. A cross-retailer source often carries no separate brand
for a listing, and a hoodie is still a real hoodie without one — so a brandless
record passes, and the card simply shows no brand line. What is never done is
putting something else there: the retailer's name in the brand field would be
a fabricated attribution.

`productUrl` must address a specific product page on the retailer's own site.
Three kinds of link are rejected:

| Rejected | Reason |
| --- | --- |
| `https://www.uniqlo.com/`, `https://shop.com/search` | a homepage or listing is not the product the card claims to show |
| `https://www.google.com/shopping/product/…` | an aggregator's comparison page is not a retailer's product page |
| `https://…/aclk?u=https://…` | a redirector's destination cannot be read off the link |

Out-of-stock records are dropped; a source that says nothing about stock is not
assumed to be out of stock. Prices must parse to a positive number. The
response reports how many records were rejected and why, so a badly behaved
provider is visible rather than silently thinning the results.

Records are shown in the order the source returned them, with the retailer
named on the card. Fynd does not attach a match percentage to any result: it
did not score the provider's records, and a made-up score would be inventing
information about a real product. What the request was read as is said once,
above the grid, rather than claimed again on every card.

## Accounts and signing in

Searching still needs no account. The Free allowance is metered per browser
and the pages say what they always said. An account exists for one reason: a
subscription has to belong to somebody, and a Stripe webhook arriving later has
to be able to find them.

Two ways in, offered as one question with two answers:

| | |
| --- | --- |
| **Continue with Google** | A real OAuth 2.0 flow. Fynd never sees a Google password. |
| **Continue with Email** | Name, email and a password, confirmed by a link sent to that address. |

Both land on the same kind of account. Signing in with Google using an address
that already has a password account signs you into **that** account and
attaches Google to it — it does not create a second one, and it does not fork
your subscription or your usage away from what you had.

### The session

`fynd_session` holds 32 random bytes and nothing else. It is not a signed claim
about who you are; it is a lookup key for a record the server keeps. That is
what makes four things possible that a stateless token cannot do:

- **Logging out really ends it.** The record is deleted, so a copy of the
  cookie kept by anybody is dead too. Clearing a cookie is not logging out.
- **Authenticating rotates it.** The session the browser arrived with is
  destroyed and a new one issued, so a session id an attacker planted before
  sign-in is not the one used afterwards.
- **Expiry is enforced on the server**, not on a number the holder of the token
  also holds. Fourteen days, absolute — not extended on use, because a sliding
  window keeps a stolen cookie alive for exactly as long as the thief keeps
  using it.
- **Every session can be dropped at once.** Each record carries the account's
  `sessionEpoch`; raising it orphans all of them. A password reset does this,
  so resetting signs out every device without needing a list of them.

The store never holds the token: records live under `session:<HMAC(token)>`
keyed by `AUTH_SECRET`. A dump of the database is not a set of usable cookies.

The cookie is `HttpOnly` — no script on the page can read it, so no script can
leak it — `Secure` everywhere but plain-http localhost, and `SameSite=Lax`
same-origin or `SameSite=None` when the site and the functions are on different
hosts, decided per request so neither deployment has a setting to get wrong.
**Nothing is kept in `localStorage`.**

### CSRF

Two independent defences, because they fail differently.

The first is already there: `api/_cors.js` refuses a request whose `Origin` is
not on the allow-list, and it does that on the request itself rather than only
on the preflight — so a "simple" cross-site POST, the one shape that reaches a
server without a preflight, still gets a 403.

The second is a token. `/api/account` returns a `csrfToken` derived from the
session token, and state-changing authenticated requests must echo it in
`X-Fynd-CSRF`. It works because of what each side can see: the session cookie is
`HttpOnly`, so a page on another origin cannot read it and cannot compute the
token; and a cross-site form post cannot set a header at all.

### Email verification

1. The account is created **unverified**.
2. A link is sent to the address, carrying a token and nothing else.
3. Following it marks the address verified. The token is spent in the same
   store operation that reads it, so a link works exactly once — which matters,
   because mail scanners follow links before people do.
4. Until then the account is not treated as verified: `/api/checkout` refuses
   it, with `email-unverified`, and the account page says why and offers to
   send another.

Tokens are 32 bytes from `crypto.randomBytes`, expire (a day for verification,
an hour for a reset), and are stored as `token:<purpose>:<HMAC(token)>` — so
the raw token exists only in the email and the URL the reader clicks. They are
never logged, never returned in an API response, and never put in an error.

Resending is rate limited on two axes: one every 60 seconds and five an hour,
counted per account **and** per requesting address. One alone leaves the other
open — per-account stops many machines flooding one mailbox, per-address stops
one machine working through many mailboxes.

**Why "unverified" has teeth.** The receipt, the renewal notice and the
failed-payment warning all go to that address. An account that cannot receive
them should not be able to start a subscription, so the check is a concrete
refusal rather than a flag nothing acts on.

### Passwords

scrypt from node's own crypto — no dependency — with a per-password salt, the
parameters stored alongside the hash so they can be raised later without
invalidating anyone, and a constant-time comparison. Plaintext is never stored,
never logged and never leaves the request it arrived in.

Minimum ten characters, checked on the server. The page checks too, for a fast
message, but the server is the one that decides.

### What the endpoints will not tell you

Whether an address has an account.

- A wrong password and an unknown address give the same 401 with the same body,
  in the same time — the password is hashed either way, against a decoy when
  there is no user, so the two cannot be told apart by how long they took.
- "Forgot password" always answers identically, whether or not anything was
  sent, and an account with no password (a Google sign-in) is silently skipped
  rather than told about.

Sign-up is the one place that cannot hide it — the address either gets an
account or it does not — so it says so plainly and points at signing in, rather
than pretending to have worked and leaving somebody waiting for an email that
was never coming.

### Setting up Google sign-in

1. In the [Google Cloud console](https://console.cloud.google.com/apis/credentials),
   **Create credentials → OAuth client ID → Web application**.
2. Under **Authorized redirect URIs**, add exactly, with no query string:

   ```
   https://<your-deployment>/api/google-callback
   ```

   Google matches it character for character. That is also why the callback
   endpoint has no query string of its own.
3. Configure the OAuth consent screen. While it is in *Testing*, only accounts
   you list as test users can sign in; publishing it opens it to everyone. The
   scopes needed are only `openid`, `email` and `profile`.
4. Set the two variables and redeploy:

   ```sh
   vercel env add GOOGLE_CLIENT_ID production
   vercel env add GOOGLE_CLIENT_SECRET production
   vercel --prod
   ```

With them unset, the account page does not offer the button at all and
`/api/google-start` declines rather than half-starting a flow.

**What the flow actually does.** `/api/google-start` mints a PKCE verifier, a
nonce and a state token, stores all three server-side, and redirects. The
browser carries only the state. `/api/google-callback` then, in order: spends
the state (single-use, so a replay finds nothing); checks the binding cookie, so
the callback must reach the browser that started; exchanges the code with Google
directly, server to server, with the client secret and the verifier that never
left the server; and verifies the returned ID token — RS256 signature against
Google's published keys, issuer, audience, `azp`, expiry and nonce — before
reading a single claim from it.

Nothing on that URL says who anybody is, and there is no branch that would read
it if it did. Google's `email_verified` is honoured rather than assumed: where
Google has not proved the address, Fynd does not treat it as proved, and it
cannot be used to take over an existing account.

### Setting up email

Verification is not optional in the sense that matters — without it, nobody can
confirm an address, and an unconfirmed account cannot subscribe. Pick one:

**Resend** — create an API key and verify a sending domain:

```sh
vercel env add RESEND_API_KEY production
vercel env add EMAIL_FROM production        # e.g. Fynd <hello@yourdomain.com>
```

**Postmark** — create a server and use its **server token**:

```sh
vercel env add POSTMARK_SERVER_TOKEN production
vercel env add EMAIL_FROM production
```

`EMAIL_FROM` must be on a domain the provider has verified. Providers refuse
anything else; that is the anti-spoofing rule working, not a setting to fight.

**With no provider configured**, `/api/account` reports
`accounts.email.configured: false`, sign-up returns
`verification: { sent: false, reason: "no-provider" }`, and the account page
says in those words that no confirmation link can be sent. Nothing claims an
email went out, nothing prints the link to a log — that would publish a
credential meant for one mailbox — and nobody becomes verified by the absence
of a provider.

### Storage is a hard dependency

Accounts, sessions, verification tokens and usage counters all live in the
store. Without `KV_REST_API_URL` / `KV_REST_API_TOKEN` (or the Upstash pair) it
falls back to memory, which means signing up and signing back in a minute later
can land on two different function instances and find no account.

That fallback is right for `node scripts/…` and local development and wrong for
everything else, so it is stated rather than hidden: `/api/account` reports
`storage.durable: false` and both the account and pricing pages say so on
screen.

### Testing it

```sh
node scripts/test-auth.js    # offline: accounts, sessions, tokens, OAuth
node scripts/test-e2e.js     # a real browser, driving the real handlers
```

`test-auth.js` runs with no key, no Google project and no mailbox. Google is
stubbed at the `fetch` boundary, but the *verification* is not: an RSA key pair
is generated in the test, its public half is served as a JWKS, and ID tokens are
signed with the private half — so a token signed by the wrong key, with
`alg: none`, for another audience, from another issuer, expired, or with a
mismatched nonce is refused by the real production path.

`test-e2e.js` drives Chromium against the real handlers over real HTTP: it
clicks **Account** in the navigation, chooses email, signs up, reads the
confirmation link out of the captured message and navigates to it, checks the
session survives a reload and a new tab, logs out, logs back in, runs a whole
Google sign-in through the redirect chain, and checks that a page which rewrites
its own state does not change what the server says.

### Before authentication is live

- `AUTH_SECRET`, generated not chosen.
- A durable store. Without one, accounts do not survive.
- An email provider and a verified sending domain, or nobody can confirm an
  address and therefore nobody can subscribe.
- A Google OAuth client whose redirect URI matches the deployment exactly, and
  a consent screen that is published if you want anyone beyond your test users.
- Redeploy. Vercel applies variables to the next build, not the running one.

## Shopper Fit Profile

The foundation brand-specific size recommendations will be built on. It records
what a shopper knows about how clothes fit them; **nothing is recommended from
it yet**.

It lives on `fit-profile.html`, reached from the site footer, the account
page, Compare, and the Search page's fit panel — the one place it is seen and
edited. Every part is optional, and a profile with one answer is a profile:

| Group | What it holds | Set on |
| --- | --- | --- |
| Fit by type of clothing | For each type the shopper has answered — T-shirts, hoodies, sweatshirts, pants, sweatpants, jeans, something else (with what it is, in the shopper's words) — one of that type they own that fits perfectly (brand, size, and a length for jeans and pants sized by the waist), how they like that type to fit, and what usually gets its fit wrong. A reference point, not a measurement. | the fit profile page (and, until it was retired, the fit guide) |
| Earlier answers about a top | What the first guide (version 2) saved: a top that fits, how clothes should sit, and trouble spots. Kept as given, never read as any one type's answers. | shown on the fit profile page, which can remove them |
| Measurements | Height and chest (tops); waist and hip (bottoms). One unit for all of them: `in` or `cm`, chosen by the shopper. | the fit profile page |
| Usual sizes by brand | Brand, category (hoodies or sweatshirts), the size usually bought, and how it fits: too small, about right, too large. | the fit profile page |
| Preferred fit | Fitted, regular, relaxed or oversized — per category (hoodies, sweatshirts). | the fit profile page |

The fit profile page shows a card per answered type, built from that type's own
brands, sizes and trouble spots, so nothing typed for one type can be chosen
for another. A type can be added, edited or removed there; the guide's earlier
answers about a top are shown as given, with a way to remove them.

### The schema

`assets/fit-profile-schema.js` is the one definition. The page loads it to
check fields as they are typed; `api/fit-profile.js` runs every save through
its `normalise()` regardless. A stored profile looks like this:

```json
{
  "schemaVersion": 4,
  "measurements": { "unit": "in", "height": 70, "chest": 40.5, "waist": null, "hip": null },
  "brandSizes": [
    { "brand": "Uniqlo", "category": "hoodies", "size": "M", "fit": "about-right" },
    { "brand": "Champion", "category": "sweatshirts", "size": null, "fit": null }
  ],
  "fitPreferences": { "hoodies": "relaxed" },
  "anchor": { "brand": "UNIQLO", "size": "M" },
  "fitGoal": "true-to-size",
  "troubleZones": ["sleeves-short"],
  "garments": {
    "hoodies": { "anchor": { "brand": "Nike", "size": "L" }, "fitGoal": "oversized", "troubleZones": ["sleeves-short"], "line": "men" },
    "jeans": { "anchor": { "brand": "Levi’s", "size": "32", "length": "30" }, "fitGoal": "true-to-size", "troubleZones": [], "line": null }
  },
  "createdAt": "2026-10-10T14:00:00.000Z",
  "updatedAt": "2026-10-10T14:05:00.000Z"
}
```

- **Units are never guessed.** A measurement is stored as entered, beside its
  unit. A value with no unit is refused rather than defaulted. Each range is
  stated per unit, and a value that only fits the other unit is refused with a
  message that says so ("102 looks like centimetres…") — it is never read as the
  other unit. On the page, switching the unit converts every value that was
  valid in the old one, leaves one that was not exactly as typed, and says which
  was which.
- **Plausible ranges**, to one decimal place:

  | | Inches | Centimetres |
  | --- | --- | --- |
  | Height | 48–90 (4 ft 0 in – 7 ft 6 in) | 120–230 |
  | Chest | 24–67 | 60–170 |
  | Waist | 20–67 | 50–170 |
  | Hip | 24–71 | 60–180 |

- **An unknown size stays unknown.** A blank size, or "not sure", "unknown",
  "?" and the like, is stored as `null` — never as a default. Letter sizes are
  written in capitals (`m` → `M`); a brand's own label (`38`, `M Tall`) is kept as
  typed in usual sizes by brand.
- **No brand twice.** The same brand and category twice is refused, however the
  brand is typed (`H&M` / `h & m`, `Levi’s` / `Levis`). The same brand in two
  categories is two entries. Up to 50.
- **Nothing else is kept.** No weight, no photos, no notes. A field the schema
  does not name is dropped, not stored.
- **Versioned.** `upgrade()` reads any version it knows and returns the current
  shape, filling what an older profile never had with "not said". A new version
  adds a step to `UPGRADES`; a new type of clothing is a row in `GARMENTS`. A
  profile written by a later version than the deployment knows is reported (409)
  and never overwritten.
- **Version 2 added the first guide's answers** — `anchor`, `fitGoal` and
  `troubleZones`, about "a top", each `null` until answered.
- **Version 3 answers per type of clothing.** `garments` is keyed by the type's
  id (`tshirts`, `hoodies`, `sweatshirts`, `pants`, `sweatpants`, `jeans`,
  `other`, shown as "Something else"); only ids are stored, and labels and
  plurals live in the UI. Each entry is `{ anchor, fitGoal, troubleZones }`, each
  `null` until answered, and a type with all three unanswered is not kept.
  `other` also carries `name` — what the garment is, in the shopper's words (up
  to 40 characters), or `null` — a label kept only beside an answer; any other
  type sent a name is refused.
- **Version 4 adds each type's sizing line**, `line`: `men`, `women`, `unisex` or
  `not-sure`, exactly as chosen beside the size that fits ("Not sure" is an answer,
  not men's), or `null`. Like `name`, a label kept only beside an answer. A
  version 3 profile reads as version 4 with every line unanswered; a fit profile
  page from before version 4 that sends a type without `line` keeps the stored one.
  Size suggestions read it, and never guess it. A version 1 or 2 profile reads as version
  3 with `garments: {}` and everything else exactly as stored — **version 2's
  answers are not moved into any type**, because the shopper never said whether
  that top was a T-shirt, a hoodie or a sweatshirt. They stay at the top level,
  are shown in the words they were asked in, and the new guide never writes them.
- **Version 5 adds the favourite T-shirt** (T-shirts only — a type marked
  `favorite` in `GARMENTS`): `favorite` is the answer to "Do you own a T-shirt that
  fits you exactly how you like?" — `perfect`, `close` or `none` ("Not really / I'm
  not sure"), or `null`. `none` is an answer on its own and clears the anchor. The
  T-shirt anchor may also carry, each optional and left out when not said:
  `product` (`{ name, url }` — a link keeps only its address, without query or
  fragment, and is never fetched), `likes` (what makes its fit good: `shoulders`,
  `chest`, `sleeves`, `length`, `looseness`, `feel`) and `measurements` (the garment
  laid flat: `{ unit, chestWidth, shoulderWidth, sleeveLength, bodyLength }`, each by
  a stated method — chest is a flat width armpit to armpit, never a circumference;
  a chest past the flat range is refused with "about half the way around"). A
  version 4 profile reads as the current version with every anchor exactly as stored (version 6 adds each reference measurement's method). A fit
  profile page that sends a T-shirt's brand and size without the details keeps
  them; a different brand or size is a different piece, and its details go; sending
  them as `null` removes them. Any other type sent a favourite or details is refused.
- **Each type has its own lists**, and one type's values are refused for another:
  - sizes — letters (XS–3XL) for T-shirts, hoodies, sweatshirts, sweatpants and
    other; waist (26–42) for jeans; waist or letters for pants. A length (28–36)
    only for jeans and pants, and only with a waist size. `M` is refused for
    jeans, `32` for a T-shirt, a length for a hoodie.
  - fit — Tight / Slim, True to Size, Relaxed / Oversized (`slim`,
    `true-to-size`, `oversized`), per type, so oversized hoodies and regular
    jeans are two answers. The cards' second line is worded for the type ("Slim
    or skinny leg" for jeans). `fitGoal` sits beside `fitPreferences` and never
    rewrites them; `FIT_GOALS` records which per-category fit each goal is nearest.
  - trouble spots — tops: sleeves too short, torso too short, neckline too
    tight, too tight across the chest, fits the chest but loose at the waist.
    Pants and jeans: legs too short, legs too long, too tight at the waist, at the
    hips or seat, at the thighs, waist fits but legs too loose. Sweatpants: legs
    too short or long, waist too tight or loose, too tight at the thighs, too
    baggy through the legs. Something else: too short, too long, too tight, too loose.
    `troubleZones: []` means "none of these", which is different from not
    answered.
- **A save never erases what it does not send.** A `save` that leaves out any of
  `anchor`, `fitGoal`, `troubleZones` or `garments` keeps the stored value, so a
  fit profile page loaded before a version added them cannot wipe them. Sent as
  `null`, an answer is cleared. Sent, `garments` is the whole map: the fit
  profile page sends every card it shows, and a type it removed is gone.

### The endpoint

```
GET  /api/fit-profile                          -> { profile | null, storage }
POST /api/fit-profile { action: "save", profile }  -> { profile, storage, saved }
POST /api/fit-profile { action: "guide", answers } -> { profile, storage, saved }
POST /api/fit-profile { action: "delete" }         -> { profile: null, storage, deleted }
```

`guide` saves one type at a time (the retired fit guide used it; Compare and older pages may still): `{ garments: { <type>: { anchor, fitGoal,
troubleZones } } }`, merged into that type's entry. Within the type, a field
left out — a skipped step — keeps its saved value; every other type,
measurements, usual sizes and per-category fits are carried over on the server
and never travel, so the guide cannot lose them. A type sent as `null` is
removed. A guide page loaded before version 3 sends `{ anchor, fitGoal,
troubleZones }` instead; those are still accepted, kept where version 2 kept
them, and no type is touched.

Signed out, every method answers 401. The account is always the one the session
cookie resolves to: no id, email or key in the query, headers or body is read, so
no request can name somebody else's profile. Saving and deleting carry the CSRF
token, like logout and checkout. A refused save answers 400 with one error per
field (`measurements.chest`, `brandSizes.2.brand`, `garments.jeans.anchor.size`,
…) and changes nothing. POST with an action rather than PUT/DELETE keeps it
inside the existing cross-origin rules.

### Storage and privacy

The profile lives in the store the accounts already use, under
`fitprofile:<user id>` — no new database and no dependency. With Vercel KV or
Upstash configured it is durable; on the memory fallback it lasts as long as the
account does, and the page says so.

Responses carry `Cache-Control: no-store, private`. The profile appears in no
other response — `/api/account` is unchanged — and nothing logs a measurement,
brand, size or preference: a failure logs only the store's own message, which
names the command and never its arguments. Neither the fit profile page nor the
search's fit panel writes anything to browser storage, and no answer goes in a
URL: only the type being shopped for and the shopper's own search words do, to
open that type's card and come back. Deleting removes the record — every type's
answers included — straight away.

### The fit profile page: one card per type of clothing

The fit guide asked four things, one at a time, before shopping. They are now
the questions on each type's card on `fit-profile.html`, in the guide's own
words, and no shopper has to step through them to shop:

1. For T-shirts, hoodies and sweatshirts: **"Do you own a T-shirt that fits you
   exactly how you like?"** — Yes, I have the perfect fit / I have one that's
   close / Not really / Not said. Not really hides the piece's questions and
   saves no piece.
2. **The piece that fits** — brand (that type's brands, or Other brand), size
   (that type's sizes; a length beside a waist size for jeans and pants), and
   Sized as. For the three tops, folded under "Its product and measurements":
   the product's name or link, what makes its fit good, and its four
   measurements laid flat — with the diagram and how to take each — in inches or
   centimetres, then **Measured another way** (optional): its length and its
   sleeve from the centre back of the collar, and its shoulders at the broadest
   point (`FitProfileSchema.ALTERNATE_MEASURES`, one method each, saved as
   `anchor.alternates` in the card's own unit, within that method's range
   `methodRange`). Each says where it starts and ends and how it differs from
   the seam measurement above (`fit-profile-ui.js` `ALTERNATE_NOT`). None is
   needed to save. Saved only with the garment's own measurements; emptied here,
   they are cleared; not sent by an older page, they are kept
   (`api/_fit-profile.js` `carryAlternates`). Then notes. **Remove this reference** clears the piece, its answer
   and its details on save, and leaves how the type should fit.
3. **"How do you like your T-shirts to fit?"** — Tight / Slim, True to Size,
   Relaxed / Oversized, with the type's own wording.
4. **"What usually gets the fit wrong?"** — that type's trouble spots, or None
   of these.

Each card opens with what its answers can support
(`FitProfileSchema.readiness`): nothing yet; kept, but that type can't be
compared yet (jeans, pants, sweatpants, something else); usable, with what would
help (a reference, its measurements — the chest and two more —, the sizing line,
the fit); or ready to compare with the reference *wherever Fynd has a product's
checked measurements*. Answering every question is never called complete or
accurate. Every detail is shown in its own box, and every box is sent on save, so
clearing one clears it; a profile saved by the old guide opens with all of it
filled in, and saving it unchanged changes nothing (`test-e2e`).

The earlier per-category **preferred fit** (hoodies, sweatshirts) is shown only to
a profile that holds one, labelled as earlier, so how a type should fit is asked
in one place; the engine still reads a type's own answer first and that only where
it has none. Nothing was migrated or dropped: the schema is unchanged (version 5).

**Signed out**, the page makes the account right there (create one, or sign in),
so a shopper who came from a search keeps their place; Google sign-in is offered
where set up, and says it ends on the account page. **Compare** shows the hoodie
or sweatshirt reference read-only and links to that type's card to add, edit,
replace or remove it.

## Shopping with the fit profile

The Search page has **Shopping for** — Anything, T-shirts, Hoodies, Sweatshirts,
Jeans, Pants, Sweatpants. A request that names a type ("black hoodie") chooses it;
one that names none gets the chosen type's word added; a type alone is searched
for itself (the home page's cards hand it over as `find-clothes.html?shop=<type>`,
taken out of the address once run). Two types named at once are no type.

Under the results, one panel (`assets/fit-for-you.js`) says how the profile was
used — after the results, so their arrival never moves:

- **No type**: it asks which, and sizes nothing.
- **Signed out, or nothing saved for that type**: one line, "These sizes aren't
  personalised", and **Personalise my size**. Asked, it says **"Get a more
  personalized fit recommendation."**, what a profile is for, and links to that
  type's card: `fit-profile.html?for=<type>&from=search&q=<the search>`. The card
  is opened (added, empty, if there is none), and after saving the page offers
  **Back to your search**, which runs it again. Only the type and the shopper's own
  search words are ever in an address — never anything from the profile.
- **Saved**: "Using your T-shirt fit profile", what it holds, and its readiness.
  Then `GET /api/size-recommendation?fit=<type>&items=<listings>` matches each
  listing to a sizing record the way a favourite is matched (the brand's own link
  with the product's code, or a name only one record answers to; never guessed),
  and sizes a matched listing from that type's profile only: a comparison with the
  reference where there is one (partial stays partial — the closest size, never a
  recommendation), else the engine's suggestion, else what is missing. A matched
  listing shows its size on its own card; the others get nothing, and the panel
  says how many had no checked measurements. Jeans, pants and sweatpants are said
  to be uncomparable, and are never sized from a hoodie.

### Testing it

```sh
node scripts/test-fit-profile.js   # offline: schema, units, versions 1→2→3, every type's sizes and trouble spots, one type's
                                   #   answers refused for another, the per-type merge, endpoint, cross-account access, logs
node scripts/test-e2e.js           # shopping and the fit profile page against the real handlers: choosing clothing, the search's fit
                                   #   panel signed out and in, the prompt to the card and back, references added, replaced and removed,
                                   #   a guide-era profile shown whole, category isolation, "Not really", a 360px phone, units,
                                   #   save failure, deletion, cross-account access, browser storage; and from a second origin
node scripts/test-ui.js            # the fit profile's cards and account step, and the search's fit panel, in the palette and legibility audits
```

### Not built yet

- Size recommendations for shoppers: the engine and its API exist (see
  [Size recommendations](#size-recommendations-first-version)) and four of the
  six hoodie and sweatshirt records (Nike's and Carhartt's) are verified; UNIQLO's
  two are pending review. No page shows a suggestion yet.
  The favourite T-shirt is saved and read by the engine, but its four T-shirt
  records await verification.
- Usual sizes by brand still cover hoodies and sweatshirts only, beside each
  type's own answers; the earlier per-category preferred fit is kept, and shown
  only where saved.
- "Something else" is one type: its name is free text and is not read by
  anything, so it gets letter sizes and general trouble spots (too short, too
  long, too tight, too loose), and two different garments typed there share it.
- The earlier answers about a top stay as given; they are not turned into any
  one type's answers; a shopper who wants them per type answers that type's card.
- Google sign-in from the fit profile page ends on the account page, not back on
  the card or the search it came from.
- Few live listings match a sizing record (fourteen products), so most searches
  show no size — said, never filled in.
- Account deletion does not exist yet; when it is built it must also remove
  `fitprofile:<user id>`.
- Two tabs saving at once: the last save wins.
- On the GitHub Pages copy the profile is only as reachable as the account:
  saving passes the cross-origin preflight (`test-e2e` saves, reloads and deletes
  one from a second origin), but signing in there depends on third-party cookies,
  which Safari, Brave and Incognito refuse — see
  [Cross-origin access](#cross-origin-access).

## Size recommendations (first version)

A size suggestion for one product, from the shopper's fit profile and the
brand's own published sizing. It aims for the size closest to how the shopper
likes that kind of garment to fit — not a letter-to-letter conversion — and says
how sure it is from the quality of the data, not from its own score. It never
says a size will fit.

**No record is verified, so nothing is compared garment to garment yet.**
Four body-chart records (Carhartt K121 and K124, Nike FN3859 and FN3886) were
marked `{ "status": "verified", "checkedBy": "claude-code-source-audit", "checkedAt": "2026-10-10" }`.
That was an automated source audit, not a person's approval, so on 2026-11-26
they were set back to `unverified`. Every number and quote is kept, and a note
on each record says why. UNIQLO's two (Sweat Pullover Hoodie E475378,
Sweatshirt E475377) were withdrawn earlier for the same reason, and are
**pending review** (`review.status: "pending"`): no person has confirmed that
the two products really publish identical Product Size tables. Their
`review.needs` says what the check is. Every record keeps its official source
URLs and the brand's own words for every measurement. The engine refuses to
suggest from any record that is not verified ("not enough data: unverified"),
and the code never sets that status.

### What makes a measurement eligible for a comparison

A record's garment measurement is compared with another garment's only when all
of these hold. Each is checked in one place, `schema.garmentEligibility`, which
`schema.measurementStatus` and the engine's `comparable()` read. There is no
second list of rules.

1. **Garment, not body.** It comes from `charts.garment`, marked
   `measures: "finished-garment"`, from an official published chart or a
   recorded physical measurement. A body chart, a mixed chart, or a chart with no
   type is never compared with a garment. Crowdsourced numbers never are either.
2. **A stated method, from an archived source.** The method is a canonical one,
   not `not-stated`, and its `methodSource` is a URL on the brand's own site
   with the brand's words. A quoted excerpt alone isn't evidence: the approval
   (point 4) has to list an archived copy of every chart source and every
   `methodSource` URL the record cites.
3. **Construction, where it matters.** A measurement taken from a seam (sleeve
   from the shoulder seam, shoulders seam to seam) also needs
   `construction.sleeve` stated, with its source, because a raglan has no
   shoulder seam and a dropped shoulder puts the seam on the upper arm. Two such
   measurements are compared only when **both** garments state how their sleeves
   are attached, and state the same thing (engine `constructionClash`).
   - **The shopper's own garment** states it only through the shopper's answer
     to "How the sleeves are attached" (set-in, raglan, dropped, or "Don't
     know"). The question is on Find Fit's garment form and on the Fit Profile
     page's garment card, and the answer is stored as `anchor.construction`.
     A garment saved without an answer stays unknown, with no default, and
     "Don't know" clears an earlier answer.
   - **The item typed in by hand** on Find Fit (one size, copied from its
     chart) takes the shopper's answer for what they copied: `construction`
     on the hand-entered item (`assets/fit-candidate.js` `readCandidate`).
   - **A catalogue candidate** (a chart found from a pasted link, or read by
     the extension) takes construction only from evidence about the product:
     a catalogue record's own `construction`, on the record path. The
     shopper's answer never fills it in or confirms it. `readChart` doesn't
     read a `construction`, and `engine.candidateRecord` gives a whole chart
     none, so the link card and the extension don't ask. No page reading
     extracts it today, so a page's chart is unknown and its seam measurements
     are left out.
   - Unknown on either side is never assumed. That measurement is left out, the
     decision says why, and every other compatible measurement is still
     compared.

   Chest, body length, a sleeve from the centre back and shoulders across their
   broadest part don't depend on construction, so nothing more is asked of them.
   With the form's own methods (shoulders seam to seam, sleeve from the seam), a
   shopper who answers "Don't know" on either garment is left with chest and
   length. That is too few for a garment-to-garment answer, which needs three of
   the four, chest included, so the answer is INSUFFICIENT_DATA.
4. **A human approval, not just a status.** `verification.status: "verified"`
   with `checkedBy` and `checkedAt` is needed but isn't enough, and neither is
   any field on the record itself (an `approvedBy` there counts for nothing).
   `schema.isVerified` also needs an entry in `api/_sizing/approvals.json` that:
   - names the record (`recordId`);
   - matches its current content (`contentHash`: `schema.contentHash`, a
     sha256 of every field but `verification`, so any edit after approval undoes
     it);
   - names the person who approved it and the date (`approvedBy`,
     `approvedAt`). A name that reads as an automated check (an audit, a script,
     a bot, CI, an extractor, an AI model) is refused;
   - lists `evidence[]` of `{ url, archive, sha256 }`, with each archive saved
     under `api/_sizing/evidence/` and listed in
     `api/_sizing/evidence/manifest.json` with the same path, sha256 and source
     URL, for this brand and product;
   - records the review behind it (`review`, checked by
     `schema.reviewProblems`), described below.

   No review may be pending.

**The evidence manifest.** `api/_sizing/evidence/manifest.json` lists every
archived file: `id` (unique), `brand`, `productCode` (null only for a brand-wide
method guide), `sourceUrl` (the URL the record cites) and `finalUrl` (after
redirects), both on the brand's own site, `capturedAt`, `capturedBy` (a person),
`type` (`screenshot-png`, `screenshot-jpeg`, `rendered-html`, `pdf`, `mhtml`,
`dom-snapshot-html` — a DOM serialised by a browser after rendering, never the
raw HTTP response),
`path`, the full `sha256`, `page` (`product-page`, `size-guide`, `method-guide`),
`tab` (`product`, `body` or null) and `unit` (`in`, `cm` or null). By
convention, files go under `api/_sizing/evidence/<brand>/<product code>/<capture
date>/`. The code only requires a path under `api/_sizing/evidence/`. Each file
name must carry the first 12 hex digits of its own sha256
(`size-product-in.<sha12>.png`), so a file whose bytes change no longer matches
its name or its manifest hash. A new capture should be a new file and a new
entry. Rewriting an existing entry together with its file isn't detected
automatically, because nothing checks history, so that is left to review of the
change. `schema.js` reads only the manifest. The archived
files are never loaded at run time, so they stay out of the deployment.
`test-sizing` re-hashes every file and refuses the following:
- duplicate ids or paths;
- a missing file, a wrong hash, or a name whose sha prefix isn't the file's own;
- a file the manifest doesn't list;
- fixture evidence or a fixture approver;
- a `none:` archive.

A matching hash proves the file is the one reviewed. It does not prove that the
page it shows is authentic.

**How each file was captured** (`captureMethod`). Absent reads as
`manual-browser`, a person saving the page from a browser they operated.
`automated-browser` means a tool drove the browser
(`scripts/capture-evidence.js`). `capturedBy` is always the person who ran
the capture, never the tool, and still may not read as an automated check. An
automated entry must also name `captureTool`, `captureToolVersion`, `browser`,
`browserVersion` and `capturedAtTime` (ISO 8601 with its offset, on the date
`capturedAt` gives). `manifestEntryProblems` checks all of it.

**Independent approval.** `approvalProblems` refuses an approval whose
`approvedBy` is the `capturedBy` of any artifact the approval cites, the
`captureTool` of one, or the record's own `capture.by` (whoever supplied its
values). Names are compared after Unicode NFKC normalisation, trimming,
collapsing whitespace and folding case. This is a name-based safeguard, not
identity: two people can share a name and one person can write theirs two ways,
so the review of the change is still what knows who is who.

**The review an approval records** (`review`). Each item names its archived
artifact by manifest `id`, and that artifact must also be among the approval's
own `evidence`:
- `identity`: `{ productCode, productId, title, artifact }`. The record's own
  code and page title, and a `product-page` archived for this product.
- `sizes`: the size labels, exactly the record's, in its order.
- `cells`: `{ inches, centimetres }`, the cells checked in each unit. The
  record's own unit covers every cell it stores, across all of its charts.
- `methods`: `{ <chart>: { <dimension>: { heading, basis, quote, artifact } } }`
  for every dimension of every chart.
  - `heading` is exactly as the chart prints it, which is the record's `label`.
  - `basis` is `stated` when this product's own page or chart says how,
    quoted, from an artifact archived for this product. A generic measuring
    guide never counts.
  - `basis` is `not-stated` when it doesn't. The record then says
    `not-stated`, and the measurement is never compared.
  - `basis` is `inferred` when the method was worked out from values,
    diagrams or a generic guide. That is refused.

  A heading such as "Chest" therefore never establishes a method on its own.
- `construction`: `{ sleeve, basis, quote, artifact }`. If the record names a
  sleeve construction, which seam measurements rely on, it must be `stated`
  with the source's words. Otherwise it is `not-stated`, and those
  measurements stay out (`garmentEligibility`).
- `conflicts`: whatever the source and the record disagree on. It must be empty.
  Resolve each conflict in the record first.

**The approver name is not authentication.** `approvedBy` is a string anyone
with write access to the repository can type. Fynd checks that it isn't blank
and doesn't read as an automated check. It does not and cannot verify who wrote
it. An approval is only as good as the review behind it, so **a real person must
review the archived source evidence before an entry is added**:

1. Save each source page the record cites (every chart `source` and every
   `methodSource.url`), and the product page, under `api/_sizing/evidence/`, as
   it was read: inches and centimetres, product and body tabs. Add each file to
   the manifest.
2. Open each archive and compare every value, unit, size label and method in the
   record with it, cell by cell. Confirm that the chart describes the finished
   garment and not the body. Confirm the sleeve construction wherever a seam
   measurement relies on it. Mark each method `stated` only where this product's
   own page says it.
3. Only then add the entry to `approvals.json`, with `contentHash` worked out
   from the record as reviewed, each archive's sha256 and the `review`. Set the
   record's `verification`, and update the pinned lists in
   `scripts/test-sizing.js` (approvals and manifest), which re-hashes every
   archive.
4. Do all of this in its own change, for another person to review. An automated
   audit, a script, a test, an extractor or an AI assistant may help collect
   evidence, but must never add an entry or mark a record verified.

No code writes `approvals.json`: `test-sizing` checks that only `schema.js`
reads it. Validation, tests, the drafting script and the reference-data builder
can't create an approval. What the mechanism ensures is that an approval is a
separate, visible change, bound to the exact record content and its archived
sources. It cannot ensure the review happened.

**Tests** reach the logic past this gate with in-memory approvals
(`scripts/fixtures/as-checked.js`), never on disk. Their evidence is synthetic:
manifest entries made up in memory under `api/_sizing/evidence/fixture/`, with
no file behind them, and a review that marks each method stated with the
record's own quoted words, labelled `FIXTURE`. `test-sizing` refuses any such
entry in the committed files.
- A copy keeps the record's own construction. A test whose subject needs seam
  measurements compared states one explicitly
  (`asChecked(ids, fn, { construction: 'set-in' })`), labelled
  `TEST FIXTURE … not the brand's word` in the copy's `construction.source`.
- The shared catalogue `sizing.RECORDS` is frozen, and no test or helper ever
  replaces, mutates or swaps one of its entries. Every reader (engine,
  decision, endpoints, brand modules, the reference-data builder) goes through
  `sizing.all()` and `sizing.byId()`.
- `asChecked` builds an **isolated collection**: the shared records, with the
  named ones replaced by approved copies. It runs the callback inside
  `sizing.withCollection(isolated, fn)`, so those readers see that collection
  only for the callback. Production code never calls `withCollection`.
- `test-sizing` proves the shared list is frozen and keeps the same
  unchanged objects before, during and after.

**Local evidence capture** (`scripts/capture-evidence.js`,
`extract-evidence.js`, `compare-evidence.js`). A person runs these on their
own machine, never in CI or on Vercel. They collect and read evidence, and
approve nothing.

1. `node scripts/capture-evidence.js --record <id> --operator "<name>"` drives
   a fresh Chromium through a retailer adapter (`scripts/evidence-adapters.js`;
   only `uniqlo-us` exists, its selectors taken from UNIQLO's own drawer). For
   E455365 it covers five states: the product page, and Product Size and Body
   Size, each in inches and in centimetres.
   - A chart state is saved only when the live page proves it: the tab asked
     for is selected and says what that tab says, the unit asked for is on and
     the other off, and the table lists exactly the record's sizes in order.
   - Each state is saved as MHTML, a full-page PNG and a `dom-snapshot-html`,
     each named `<state>.<sha12>.<ext>`. The sha256 comes from the bytes on
     disk, and an existing file is never overwritten with different bytes.
   - Files are written outside the repository, with `capture-log.json` and
     draft manifest entries. Nothing is written to the manifest.
   - Every request the browser makes is intercepted and fetched by Node
     through `chart.js`'s guarded transport. Each one carries the
     `FyndSizing` User-Agent and must pass `page-access.check()`: the
     domain's reviewed terms, then robots.txt.
   - The browser has no network of its own; it is pointed at a dead proxy.
     Playwright doesn't intercept the request that a fulfilled redirect leads
     to, so redirects are never handed to the browser. The tool follows the
     main page's redirects itself after `redirectProblem()`, `check()` and an
     identity check (same product code, market and official host), and refuses
     subresource redirects.
   - GET only, no sign-in, no CAPTCHA or bot-defence workaround. A 401, 403 or
     429 stops the capture.
   - With `DOMAINS` empty, every retailer is refused before a browser starts.
2. `extract-evidence.js` re-hashes every file and reads each DOM snapshot in a
   Chromium page with JavaScript disabled and every request refused, using
   `extension/collect.js` and `extract.js`. Values come from the cells through
   `parseCell`. Methods are stated only by the chart's own words, otherwise
   `not-stated`. It makes no model requests. An AI proposal passed with
   `--ai-proposal` is checked by `chart-ai.js` `validate()` and never
   supplies a value.
3. `compare-evidence.js` sets the extraction beside the record and writes
   `review-report.md`, `draft-manifest.json`, a blank `review-form.json` and
   `unresolved.json`, all outside the repository.

Unit evidence: a DOM snapshot keeps the live radio state, written into the copy
only. The capture's live check of the switch is reported separately as its own
evidence.

Not built yet:
- No archived evidence exists for any record. The manifest
  (`api/_sizing/evidence/manifest.json`) is empty, so no record can be approved
  until someone saves its sources there and reviews them.
- No retailer domain is permitted, so the capture tool refuses every real
  product, UNIQLO included. It has run only against an invented offline shop
  (`test-evidence-capture`). Live capture first needs a person to review
  UNIQLO's terms into `DOMAINS`, and the adapter will need checking against
  the live drawer.
- The brand-wide How-to-Measure page isn't captured by the tool. Saving it is
  still manual, and it can never make a method stated for a product.
- The four UNIQLO garment charts say "Chest" without a method. Under these rules
  they could be approved only with the chest recorded as `not-stated`, which
  leaves them too few measurements to compare.
- No product evidence for construction is read from any page, so link and
  extension comparisons never use seam-to-seam shoulders or sleeves from the
  shoulder seam. Those comparisons rest on chest, length and the
  construction-free methods: sleeve from the centre back, shoulders across
  the broadest part, matched by the garment's "measure more" alternates.

There is no product-card panel yet; this is the API and its evaluation.

**Four T-shirt records are in, unverified.** Copied from each brand's own US page
on 2026-10-14, one product each, and waiting for the same source check before
the engine will use them:

| Record | What the brand publishes |
| --- | --- |
| UNIQLO SUPIMA® Cotton T-Shirt (E455365) | body chest ranges, and the garment: chest flat, shoulders, sleeve and length from the centre back |
| Nike Sportswear Premium Essentials (IH1121) | body chest ranges only (Nike's general men's tops chart) |
| H&M Regular Fit T-shirt (0685816) | body chest ranges only (H&M's general tops guide; its how-to-measure panel was not read) |
| Zara Basic Medium Weight T-shirt /02 (01887411) | the garment only: chest flat, back width, sleeve from the shoulder seam, front length |

Each record's notes list what needs checking (Zara's "arm circumference" values
equal its sleeve lengths as shown, for one).

**E471808's Product Size chart is in, pending review.** UNIQLO's Sweat Oversized
Pullover Hoodie (E471808, UNIQLO product ID 489933) has its own record:
- **Its values:** the Product Size table from UNIQLO's official Size Guide
  (`…/products/E471808-000/00/size?sizeDisplayCode=005&measurementUnit=inch`),
  in inches, eight sizes XXS–3XL. It has four columns, each under its own name:
  Length (back), Shoulder width, Chest, Sleeve length (center back). Values are
  kept exactly as supplied ("25 1/4").
- **How it reached Fynd:** the table was transcribed and supplied to Fynd on
  2026-10-20; Fynd has not read the page itself (`capture.how:
  "supplied-transcription"`).
- **Its status:** `verification.status: "unverified"` with
  `review.status: "pending"`. The schema refuses a record that is both pending
  and verified, and the engine refuses to compare it until it is checked.

How each column was measured:
- **Length and sleeve:** from the centre back. The headers say so, and UNIQLO's
  How to Measure page agrees.
- **Chest:** a flat width, armpit to armpit. This is UNIQLO's How to Measure
  instruction, as for its other records; the values can't be circumferences.
- **Shoulders:** "the broadest part of the shoulders", UNIQLO's own words. The
  supplied header doesn't say seam to seam, so it isn't recorded as seam to
  seam. Even once the record is checked, shoulders are never set beside a
  shoulder measured seam to seam.

**Its Body Size chart** (`charts.body`) is its own too: the chest range for each
size, XXS–3XL in inches, read on 2026-12-19 from the Body Size tab of this
product's own page, in a browser. It is never taken from another product or worked
out from the Product Size chart. The tab's second, unlabelled column (probably
waist) isn't recorded. It is shown after the garment chart and is unverified, like
the rest of the record. With it, a size owned in E471808 can be set beside a
product that publishes only a body chart (below, "A preliminary estimate from
unchecked store charts"): E471808 M beside Nike's Club crew (FN3886) gives "Closest
Chart Match: Size M", body chart against body chart. Before, the pair ended at
`body-vs-garment`.

Not built yet: `capture` describes a whole record, so the words for how a chart
reached Fynd (`recordFrom`) are the Product Size chart's ("transcribed … supplied
to Fynd on 2026-10-20 — Fynd hasn't read the page itself") for both of its charts.

**How a record's values reached Fynd** is part of the record (`capture.how`):
`copied-from-page` (every record before this one, and the default),
`supplied-transcription`, `browser-extension` or `server-read`. The chart,
the product page and the notes all say it in those words. None of them is a
check: only `verification` together with a human approval in
`api/_sizing/approvals.json` marks a record verified.

### The favourite T-shirt

For a T-shirt, the shopper's favourite (from the fit profile) is read strongest first:

1. **Its product**, found in the sizing records by its link (the brand's own
   site, with the product's code in the address) or, failing that, by a name only
   one record answers to: that product's published garment measurements, in the
   size on its label, compared with the product shopped for garment to garment.
2. **Its own measurements**, taken at home: compared the same way, capped at
   medium confidence and never called published.
3. **Brand and size only**: never another product's garment measurements — only
   the chest range that brand's T-shirt chart gives that size, an estimated and
   weaker reference (low confidence, and said so). Without a sizing line, it can't
   be read at all, and the answer says what would help.

Two garment measurements are compared only when measured the same way; a flat
chest and a circumference are related by × 2 (estimated). A sleeve from the
centre back and one from the shoulder seam, or a length from the centre back and
from the top of the shoulder, are **not compared**, and the reasons say so —
UNIQLO against Zara compares chest and shoulders only. What makes the favourite
fit well counts double; on a favourite that is only close, what wasn't named
counts half, and confidence drops a step. With a favourite and no fit goal, a
brand's fit words ("Loose fit") don't move the size. A favourite T-shirt is never
read for a hoodie, nor a hoodie for a T-shirt. Brand fits are never rules: the
engine's code names no brand, and each record's fit words are that product's
own. Every answer carries `anchor`: where its evidence came from, how it was used
(`garment`, `chest-range` or `not-used`), and which measurements were and weren't
compared, and why.

## Find Fit, and sizing charts from a product link

### Choosing a brand and a product

Find Fit no longer browses brands or catalogues: its item is entered by hand
(see *Find Fit: the item entered by hand* below). The brand modules and the
catalogue stay — searched, filtered and paged on the server
(`GET /api/size-recommendation?brand=uniqlo&q=…&offset=…`, `api/_catalog/search.js`)
— and each product keeps its Fynd page (`product.html?brand=uniqlo&item=…`), whose
Size Guide asks for that product's chart by brand and product code
(`GET /api/size-recommendation?brand=uniqlo&item=E475378-000`) and links to the
product on UNIQLO. What the catalogue lists is whatever the brand module holds:
today the five UNIQLO US products Fynd sourced itself, and, once an authorized
catalogue feed is synced (see *UNIQLO's authorized catalogue* below), that
catalogue, with the feed's photos, prices, colours, sizes and stock where its
licence covers them.

The server finds the product's address in its own brand module
(`api/_sizing/brands`) and looks it up through the same pipeline a pasted link
takes (`api/_sizing/chart.js`):
1. Fynd's record of that exact product, when it holds the garment's own
   measurements. A record without a body chart of its own gets the brand's
   general body chart after it, when one applies to that exact product,
   labelled general.
2. Otherwise its live page, and the size guide that page links to, looked
   through for the garment's own measurements first.
3. A record holding only the brand's body chart joins what the page gave, or
   answers alone when the page had no garment table.
4. Otherwise, a general official chart, only for a product listed under one.
5. Otherwise, the reason there is no chart.

**Every product, the same way.** Whichever way a product is chosen, its chart
comes from this one pipeline (`chartFor` in `api/_sizing/chart.js`), and its
tables are recognised by one shared reader (`assets/sizing-tables.js`):

| How the product is chosen | Asks |
|---|---|
| A card in the UNIQLO browser (Find Fit) | `?brand=uniqlo&item=<code>` → the product's address → `chartFor` |
| Size Guide on a product's page (`product.html`) | the same `?brand=&item=` lookup |
| A pasted or typed product link (Find Fit) | `?chart=<link>` → `chartFor` |
| "View sizing chart" on a search result | `?chart=<link>` → `chartFor` |
| The browser extension | reads the open page with the same shared reader; with no chart there, `#fynd-url=` asks `chartFor` |

No product's values live in this code: a chart belongs to the product whose
page or record it was read from.

No address the browser sends is used, and a code that isn't listed is refused
before anything is fetched. The listing and lookup modes are public and
read-only. They share the `sizing:chart` rate limit and never read a profile.

**UNIQLO** is the first and only brand so far. The list holds every UNIQLO US
product Fynd can source:

- **What Fynd holds already** (always listed, first):

  | Product | Code | What Fynd holds for its sizing |
  |---|---|---|
  | Sweat Pullover Hoodie | E475378-000 | its own body and garment charts, pending review (not yet checked) |
  | Sweatshirt | E475377-000 | its own body and garment charts, pending review (not yet checked) |
  | SUPIMA Cotton T-Shirt | E455365-000 | its own charts, not yet checked |
  | Sweat Oversized Pullover Hoodie | E471808-000 | its own Product Size chart, supplied as a transcription, and its own Body Size chart, both pending review |
  | Extra Fine Merino Crew Neck Sweater | E429066-000 | a listing only; its chart is looked up live |

- **A catalogue snapshot** — retired. Fynd used to be able to read UNIQLO's US
  category pages into `api/_sizing/brands/uniqlo-catalog.json`
  (`scripts/fetch-uniqlo-catalog.js`); that reader and its workflow have been
  removed, because Fynd doesn't build its catalogue by reading uniqlo.com
  without UNIQLO's permission. `uniqlo-snapshot.js` now reads a snapshot only
  from a test's own fixture (`FYND_UNIQLO_CATALOG`), never a committed file. In
  tests, a snapshot row is dropped if its code doesn't match its own canonical
  link, its category or line is unknown, or it wasn't listed on a uniqlo.com
  category page; a men's sweatshirt, hoodie or T-shirt listed there may fall
  back to UNIQLO's general men's body chart, labelled as general.

**Four facts per product, never folded together.** Every card (and a picked
product, and `?detail=`) carries the server's `status` — `catalogue`
(`authorized`: in UNIQLO's authorized catalogue / `fynd-list`: only on Fynd's
own list), `chart` (`own` / `general` / `none`), `garment` (`verified` /
`unverified` / `none`: the finished garment's measurements in Fynd's record,
verified only when the record is checked) and `comparable` (a checked record
publishing garment measurements, `records.summary`). The card says each in
words: *In UNIQLO's catalogue* or *Not from a catalogue feed*; *Sizing chart*,
*General chart only* or *No sizing chart saved*; *Garment measurements
verified / not verified*, or *No garment measurements*; *Can be compared* or
*Can't be compared yet*. Appearing in a catalogue never makes a product sized:
a catalogue holds no measurements. Picking a card still runs the server's
check (`POST ?check=1`, `engine.validate`) with the shopper's garment before
Compare fit is offered, and fetches the product's details (`?detail=`) for the
picked panel — its ID, type and sizes.

**What a card shows**, like a shop's grid: the photo (UNIQLO's image host
only, else drawn artwork), the type and who it's for ("Hoodies · Men"), the
name, the price (only while current), its size range ("Sizes XS–XXL": the
labels it is sold in, from Fynd's record or the catalogue — never
measurements), stock, the four facts above, and its product ID. Sizes, price
and photos for products beyond Fynd's own five arrive only with an authorized
catalogue; until then the grid holds those five.

**How many, said plainly.** Under the status line, the popup says
`<n> shown · <m> matching · <k> listed in all`: the page drawn, the server's
total for the search and filters, and every product the list holds
(`listed`, before any query).

The list shows products with a saved chart first, 24 at a time (**Show more**).
It can be filtered by type and by who it's for, and searched by what the
shopper types — on the server, a page at a time (see
[UNIQLO's authorized catalogue](#uniqlos-authorized-catalogue)). Each card
says what Fynd holds, never that a chart was read. Photos come from UNIQLO's
image host only. All five products listed today have one
(`uniqlo-photos.json`: found by `scripts/find-uniqlo-photos.js` at addresses
carrying each product's code).

**Where UNIQLO's product listings could come from, and what was found**
(18 October 2026):
- **Official channels:** none. UNIQLO publishes no product API, feed or affiliate
  catalogue. The only "UNIQLO APIs" on offer are third-party scrapers of its
  site's internal commerce backend, which Fynd doesn't use.
- **Its own site, from cloud machines:** the development container has no
  outbound network. The deployed server's requests to uniqlo.com go unanswered.
  From GitHub's runners (`.github/workflows/uniqlo-catalog.yml`, runs
  39081940293, 39082036637 and 39082168769), www.uniqlo.com accepted the
  connection and then reset every request (`HTTP/2 INTERNAL_ERROR`):
  robots.txt included, under curl's own user agent and Fynd's.
  `image.uniqlo.com` answered.
- **Fynd doesn't disguise itself** to get past this, so no snapshot was ever
  written. The category-page reader and its workflow have since been removed:
  a fuller list needs UNIQLO's permission, through an authorized feed.
- **Framing:** a page in an iframe can't tell Find Fit which product was clicked,
  so UNIQLO's site in a frame couldn't start a lookup. Its framing headers
  couldn't be read either: the reset came before any headers.

### UNIQLO's authorized catalogue

Find Fit is built to list UNIQLO's whole US range from an **authorized**
catalogue — an API or product-feed file UNIQLO (or a licensed distributor)
grants access to. **None has been granted yet**, so today Find Fit's UNIQLO popup lists
the five products above and says, above the list, that coverage is limited:

> Fynd's own list holds only 5 UNIQLO US products — it isn't connected to
> UNIQLO's full catalogue. For any other UNIQLO product, close this list and
> paste the product's link in Find Fit: Fynd shows its size chart where it
> holds one, and says so plainly when it can't.

Nothing here reads UNIQLO's website, and no catalogue — real or test — is
committed. Fynd will not claim full-catalogue support until a real feed has
been imported and validated.

**Coverage, as checked on 30 October 2026.** No authorized feed is connected:
there is no `api/_catalog/data/uniqlo-us.json` or status file, `FEED_HOSTS` and
`LICENSED` are empty, and every run of **UNIQLO catalogue sync** so far
(nine scheduled runs, 21–29 October) was skipped by its schedule gate. So the
popup lists **5** products, and every one is returned (`listed` 5, `total` 5).
How many UNIQLO US products exist is **not known** to Fynd: no feed has been
delivered to count against, and nothing here reads uniqlo.com to find out.
Once a feed is synced, its count, rejected rows and per-category coverage come
from the sync's status file — and the popup is not called complete unless the
feed itself says `complete` and that report has been checked against it.

**Where an authorized feed could come from** (looked into 20 October 2026, from
public listings only — none of it verified from inside a network account):

| Route | What was found | What it would take |
| --- | --- | --- |
| UNIQLO directly | No public product API, feed or data-licensing programme for the US site. | Written permission from UNIQLO USA naming the feed, the fields Fynd may show, refresh and retention terms. |
| Rakuten Advertising | Third-party directories list a "UNIQLO USA" programme on Rakuten. | A Rakuten publisher account, approval by UNIQLO's programme, then the programme's product-feed access (if it offers one) and its terms. |
| FlexOffers | FlexOffers' own listing shows the UNIQLO USA programme as **Deactivated** (last updated 31 July 2026). | Not available unless reactivated. |
| LinkConnector | A directory says the UNIQLO campaign's links come "from the product feed or link manager". | A LinkConnector publisher account and approval; then confirm the feed's coverage and terms. |
| Third-party scraping APIs (e.g. storefront scrapers) | Exist. | **Not used**: unauthorized. |

A daily-refreshed UNIQLO feed is mentioned only by secondary sources. Whether
any of these feeds covers the full US catalogue, carries online availability,
or may be stored and indexed by Fynd can only be read from the network's own
feed documentation and programme terms once approved. Until then the questions
in "Connecting a real feed" below are unanswered, and nothing is connected.

**The pieces** (`api/_catalog/`), each knowing nothing of the UI:

| File | Does |
| --- | --- |
| `sources/uniqlo-us.js` | Everything UNIQLO-specific: its ID format, its product-page and image hosts, how its category and gender words map to Fynd's, the hosts a feed may be fetched from (`FEED_HOSTS`, empty), the fields its licence covers (`LICENSED`, empty), how old a catalogue may be |
| `product.js` | The one product shape, and the checks every source's rows pass: plain text only, https on the brand's hosts only, the product's own ID in its own link |
| `import.js` | Reads a feed: the Fynd catalogue feed (JSON) or product-feed variant rows (JSON array or JSON Lines), row by row |
| `sync.js` | Merges a feed with the last catalogue: adds, updates, removes with a reason, or refuses |
| `fetch.js` | Fetches a feed from an authorized API |
| `store.js` | Loads the committed catalogue and checks every product again |
| `search.js` | The search index, filters and pages |

**Feed formats.** Either:

1. *Fynd catalogue feed v1*: `{ "format": "fynd-catalog-feed", "version": 1,
   "source": { "name", "licence", "licensedFields" }, "generatedAt",
   "complete", "products": [...] }`, one entry per product: `id`, `name`,
   `url`, `category` (the source's own path, e.g. `Men > Tops > T-Shirts`),
   `gender`, `status` (`active` / `discontinued`), and when licensed `images`,
   `colours` (`code`, `name`, `image`), `sizes`, `price`, `wasPrice`,
   `availability`, `sizeAvailability`, `variants` (`colour`, `size`,
   `availability`).
2. *Product-feed rows*, one per variant, in the field names of Google Merchant
   Center's product data specification, which affiliate networks' feeds
   commonly follow: `id`, `item_group_id` (the product's exact ID), `title`,
   `description`, `link`, `image_link`, `additional_image_link`,
   `product_type`, `gender`, `age_group`, `color`, `color_code`, `size`,
   `price` (`"39.90 USD"`), `sale_price`, `availability`. As a JSON array, JSON
   Lines, or a tab- or comma-separated file with a header row (quoted fields
   may hold the delimiter, quotes and line breaks). They carry no header
   saying what they cover, so `--complete` and `--generated-at` say what the
   file can't.

A real feed in another shape needs only a new reader in `import.js` mapping it
onto the same fields; nothing after the import changes.

**What is kept.** The ID, name, canonical link (rebuilt as
`https://www.uniqlo.com/us/en/products/<ID>/00`, and only from a link to that
product's own page), category and line, always. Photos, colours, sizes,
price, stock and a description **only when the feed supplies them and the
licence covers them**:
the licence is what the operator records (`UNIQLO_FEED_LICENSED_FIELDS` or
`--licensed`), narrowed by what the feed itself declares. A catalogue never
holds garment measurements.

**Every row is checked, never repaired.** A row is rejected, with its reason,
for an ID not in UNIQLO's exact format; a name with markup, control
characters or over 160 characters; a link off `www.uniqlo.com`, over http, with
credentials, a port or a fragment, or to another product's ID; an unmappable
category or line. A photo off `image.uniqlo.com`, or of another product, and a
price that isn't a plain amount in dollars, are dropped and the product kept.
A repeated ID keeps its first row. The feed is parsed as data only (no key that
could reach a prototype survives), within caps: 64 MB, 50,000 products,
400,000 rows.

**Syncing.** `node scripts/sync-catalog.js --source uniqlo-us --file <feed>` (or
`--api`) writes `api/_catalog/data/uniqlo-us.json` and a status file; a person
reads the report and the diff and commits it. A sync:

- adds and updates by exact ID, so nothing is listed twice;
- removes a product the feed marks discontinued, one a complete feed no
  longer lists, and one a partial feed hasn't mentioned in 30 days — each
  with its reason, kept in `removed`, never served;
- never carries last sync's price or stock as current, and strips whatever a
  narrower licence no longer covers;
- records `lastSuccessfulSync` only on success;
- writes `api/_catalog/data/uniqlo-us.status.json` on every attempt: when,
  whether it succeeded and why not, the last successful sync, the feed's rows
  read / rejected / duplicated with the first rejected rows and their reasons,
  and — on success — coverage: products by category and line, and how many
  carry photos, colours, sizes, a price, stock and a description. A thin feed
  shows up there; nothing assumes it is complete.

It **refuses**, leaving the catalogue byte for byte as it was and recording the
failed attempt, for: a feed with no valid products; more than 10% of rows
rejected (a format change); a complete feed removing over half the catalogue
(a truncated download — `--allow-mass-removal` when it is real); a feed older
than the one already imported; a fixture.

**Fetching from an API.** Only over https, only to a host listed in
`FEED_HOSTS` (added in a reviewed change once an agreement names it), with no
redirect followed. The credential (`UNIQLO_FEED_TOKEN`) is sent only as a
bearer header to that host and is never printed, logged or written. A timeout,
a size cap read as the body streams, and any answer but a 200 with JSON are
plain failures. `.github/workflows/catalog-sync.yml` runs it from repository
secrets, by hand or — only once the repository variable `UNIQLO_FEED_SCHEDULE`
is `enabled`, which it isn't — daily, and uploads the result; it commits
nothing, so what customers see changes only when a person commits a sync.

**Serving.** The deployed functions read only the committed file, and check
every product again as it loads. A file marked as a fixture is refused there.
Its age is asked on every request: prices and stock are shown for 48 hours
after the last successful sync, the catalogue itself for 30 days. After that
Find Fit falls back to the five products and says the catalogue is out of
date. The coverage line names the source, the count and the date — never
"full".

**Searching.** `GET /api/size-recommendation?brand=uniqlo&q=black+oversized+hoodie`
`[&category=][&line=][&colour=][&size=][&inStock=1][&offset=][&limit=]` answers
one page (24, at most 48) with the total and the filters' choices, from an
index built once. Every word must match the product's name, category, line, a
colour name, its description or its ID — names ranking first, the word being
typed as a prefix —
with plurals and shop words folded (`tee` → T-shirt, `hoody` → hoodie). When
nothing matches every word, the closest are shown and the words nothing
matched are named, so "black" is never quietly ignored. The page asks once
typing pauses and draws only the newest answer.

Filters are offered only where the data has them:

| Filter | From | Without a catalogue |
| --- | --- | --- |
| Type | the category the adapter mapped; inside Sweatshirts & Hoodies, **Hoodies** and **Sweatshirts** apart (`category=hoodies`) — by a record's own category, else the product's own name ("…Hoodie"); a name saying neither stays in the group only | the five products' types (two hoodies, one sweatshirt) |
| Men / Women / Kids | the source's gender and age words; unisex counts as both | Men / Women |
| Colour | the source's colour names, grouped into families (black, white, gray, navy, blue, green, beige, brown, red, pink, purple, yellow, orange); a name no family matches is found by search only, never guessed | none — Fynd holds no colour names |
| Size | the source's size labels, or Fynd's records' sizes | the four records' sizes |
| In stock only | the source's stock — per colour and size together where it gives stock per variant — only while current (48 hours) | none |
| Sort by | Featured (Fynd's order, or best match first for a search) and Name A–Z always; Price low–high and high–low only while the catalogue's prices are current (48 hours), a product with no price last — on the server, so every page is in the same order | Featured, Name |

**Sizing, by exact identity.** A catalogue product is matched to Fynd's
sizing by its exact code and canonical link only. One Fynd holds a record for
keeps that record's name, sizes, fit and chart, and gains the catalogue's
price and colours. Any other gets the same pipeline as a pasted link: its
live page, or UNIQLO's general body chart when the catalogue places it in that
chart's category and line (a men's hoodie, sweatshirt or T-shirt), labelled as
general and never compared; otherwise an honest "unavailable".

**Until a feed is approved: Fynd's list, and a pasted link.** Find Fit lists
only the products Fynd sourced itself (five UNIQLO US products, with the
sizing records Fynd holds for them), says so in its notice, and offers one other way in:
paste a product's link at the bottom of the box. There is no live UNIQLO
search. One existed, through OpenWeb Ninja's Real-Time Product Search; it was
removed when that subscription lapsed, rather than left as a box that would
only ever answer with an error. The box above Fynd's list filters that list
only, on the server, and asks no product source.

A pasted link goes through `chartFor` (`api/_sizing/chart.js`) and needs no
product source and no paid service: Fynd's record by the link's exact product
code, else the product's own page read once on request (and, from it, up to two
size-guide pages it links to) **where that site permits it** (below), else the
brand's official general body chart where Fynd holds one, labelled as general —
else an honest "unavailable". No retailer is permitted today, so a pasted link
is answered from Fynd's records and official charts only: the five UNIQLO
products answer from their records (four) or say no chart is available
(E429066, a listing without one), and any other shop's link says Fynd doesn't
read that retailer's pages, with the link to open it.

**Which pages may be read** (`api/_sizing/page-access.js`). A page is fetched
only when both hold, for the page, every redirect and every size guide:

1. **Permission.** The site's current terms of use were read and don't forbid
   automated retrieval of a product page. Each permitted domain is recorded in
   `DOMAINS` with the clause (or its absence), the URL and the date, and the
   code enforces it: a `permitted` entry counts only with `termsUrl` (an
   absolute https URL), `reviewedAt` (a real `YYYY-MM-DD` date), `reviewedBy`
   and `basis` (non-empty). An entry missing or misstating any of them is
   refused as unreviewed, before robots.txt is read. A permitted entry
   covers its exact hostname only; its subdomains only with
   `includeSubdomains: true`, and then its `basis` must say why the terms
   cover them (it must mention "subdomain"). The nearest listed entry
   decides; a `not-permitted` entry reaches every subdomain not listed
   itself. Redirects and linked size guides are held to the same rule.
   There is no per-path allowlist (robots.txt decides paths). A domain
   that isn't listed hasn't been reviewed and is treated as **not permitted** —
   nothing is fetched, robots.txt included. The list is **empty**: a first
   review of the 28 retailer domains Fynd links to (its five sizing-record
   brands and the demo catalogue's shops) couldn't retrieve a single terms page
   or robots.txt from the environment it ran in, so permission isn't
   established for any of them, and the common retail clause forbidding
   "robots, spiders, scrapers or other automated means" would rule most out.
2. **robots.txt** (RFC 9309), read with the same guarded transport and cached
   for a day: the group for Fynd's product token `FyndSizing` (any case, with
   or without a version such as `FyndSizing/1.0`; the reader itself sends
   `FyndSizing/1.0`), else `*`, never both; longest match wins, Allow on a
   tie. A 4xx means the site has none; a 5xx, 429, timeout or unreadable file
   means **nothing** is fetched.

Only `https://` addresses are fetched. An `http://` (or other) link is refused
as `insecure-url` before any request, robots.txt included; a pasted `http://`
link still finds Fynd's own record for the product, as before.

robots.txt is never taken as permission on its own: it can only narrow what a
reviewed domain allows. To permit a domain, record its review in `DOMAINS` and
add a test to `scripts/test-page-access.js`.

**Redirects** are checked before they are followed, by one rule
(`redirectProblem`). The address must be http(s) with no user name or password.
An https-to-http downgrade is refused. The destination's host must itself be
permitted, so a redirect to another domain is followed only where that domain
is. The page reader then checks the destination's robots.txt before asking for
it. robots.txt redirects follow the same rule (at most 5). A refused robots.txt
redirect means robots.txt is unavailable, so nothing is fetched.

A broader UNIQLO US list needs an authorized catalogue feed (below). Nothing
here falls back to another paid search or reads UNIQLO's site to build a list.

**The feed it is built for: UNIQLO USA's Product Catalog on Rakuten
Advertising.** UNIQLO USA runs its affiliate programme on Rakuten
Advertising, and Rakuten delivers an advertiser's whole catalogue to
approved publishers as a file — every product, with its page, photo, retail
and sale price, availability and, for clothing (Class 60), its colour, size,
gender and age — deposited daily over SFTP. Fynd reads that file as it is
(`api/_catalog/rakuten.js`, to Rakuten's *Product Catalog Data Feed
Implementation Guidelines for Publishers*, December 2023):

- `HDR|MID|name|time`, one product variant per line (38 pipe-delimited
  fields; 39 in a delta file), `TRL|count`. A file whose trailer doesn't
  match its lines, or that has no trailer, is refused whole; a file from
  another advertiser than `RAKUTEN_UNIQLO_MID` is refused.
- The Product URL is Rakuten's tracking link; the product's page is read
  from its `murl`, and only a UNIQLO US page with the product's code counts.
  The tracking link is kept (`affiliateUrl`) only when it leads to that same
  page, and "View on UNIQLO" uses it.
- Variants are grouped into products by that code, so colours, sizes, the
  lowest price (and the retail price it's discounted from) and per-variant
  stock come from the lines themselves.
- A full file is the whole catalogue: a product it no longer lists is
  removed. A delta file inserts, updates and deletes (I/U/D) only what it
  names. A product whose End Date has passed is discontinued.

Measured on a FIXTURE file at catalogue scale (`scripts/test-catalog-rakuten.js`:
2,400 products, 24,000 variant lines): the catalogue file is about 6 MB and a
cold start loads, checks and indexes it in about a quarter of a second. A real
UNIQLO file's size isn't known until one is delivered; if it is many times
that, the catalogue should move from a committed file to the KV store.

**Access status:** UNKNOWN. No evidence of a partnership, approval or
credentials was found in what could be inspected, which doesn't prove there
is none. What was checked, what Rakuten's documentation
says about the SFTP set-up, files and fields, what only a real UNIQLO file can
answer, and every approval still to confirm are in
[`api/_catalog/FEED-ACCESS.md`](api/_catalog/FEED-ACCESS.md).

**Connecting it**, once Rakuten and UNIQLO USA have approved Fynd's access to
UNIQLO's Product Catalog:

1. Record the agreement: the feed, which fields it licenses, and any display,
   caching or link terms.
2. Set, in the repository: secrets `RAKUTEN_SFTP_USER`,
   `RAKUTEN_SFTP_PASSWORD`; variables `RAKUTEN_UNIQLO_MID` (UNIQLO USA's
   advertiser ID), `RAKUTEN_SID` (Fynd's publisher channel ID),
   `RAKUTEN_SFTP_HOSTKEY_SHA256` (the server's host key, from Rakuten — never
   taken on first use) and `UNIQLO_FEED_LICENSED_FIELDS`.
3. Run **Rakuten feed inspection** by hand (`.github/workflows/rakuten-feed-inspect.yml`):
   it checks every setting (`scripts/rakuten-preflight.js`), lists the SFTP
   directory and, if asked, validates a sample of the file through the sync's
   own import (`scripts/rakuten-sample.js`). Set `RAKUTEN_SFTP_DIR` from its
   listing. Details, and why the host key is checked through `known_hosts`
   rather than curl's `--hostpubsha256`, are in
   [`api/_catalog/FEED-ACCESS.md`](api/_catalog/FEED-ACCESS.md).
4. Run **UNIQLO catalogue sync** by hand. It downloads `MID_SID_mp.txt.gz`,
   syncs it, measures coverage (`scripts/catalog-coverage.js`) and uploads the
   catalogue and report.
5. Read the report — products, rejected rows and why, field coverage — check
   a sample against UNIQLO's pages, and commit the catalogue in a pull request.
6. To keep it current without anyone adding products by hand: set
   `UNIQLO_FEED_AUTOPR` to `enabled` (each sync that changes anything opens or
   updates a pull request) and, if the terms allow a daily pull,
   `UNIQLO_FEED_SCHEDULE` to `enabled`. Prices and stock stop showing 48 hours
   after the last merged sync.

Any other feed (an HTTPS API in the Fynd or Merchant formats): add its host
to `FEED_HOSTS`, set `UNIQLO_FEED_URL` / `UNIQLO_FEED_TOKEN`, and run
`node scripts/sync-catalog.js --source uniqlo-us --api --dry-run` first.

**Testing it:** `node scripts/test-catalog-rakuten.js` (the Rakuten reader,
a 2,400-product sync, a removing full file, a delta, refused files, coverage,
the catalogue API, a product's page and chart, and the popup in Chromium),
`node scripts/test-catalog-feed.js` (import of the Fynd feed,
JSON/JSON Lines rows and a tab-separated Merchant-format file, duplicates,
URLs, licensing, descriptions, sync and stale removal, the status record, the
API fetch, the command, loading, search, colour/size/stock filters, pages,
staleness, product selection, sizing and verification status) and
`node scripts/test-catalog-browser.js` (Find Fit and the product page in
Chromium). They use FIXTURE feeds (in `scripts/fixtures/catalog-feed/`, or
written by the test); every code from E910001 or E960000 and every "FIXTURE"
name is invented. They prove the
importer and the page work; they say nothing about any real feed's coverage.

### Merchant catalogues, and one search across every brand

Any clothing merchant can supply its own catalogue, under written permission.
`api/_catalog/MERCHANTS.md` is the onboarding guide: the fields, the
permission record and the steps. Four export formats are read, each into the
same checked product shape (`api/_catalog/import.js`):
- **Row files:** Fynd's product-feed rows as CSV, TSV, JSON or JSON Lines
  (Google Merchant-style columns).
- **Shopify:** Shopify's own product CSV, in its older and newer column
  layouts (`api/_catalog/shopify.js`).
- **Merchant Center XML:** a Google Merchant Center XML feed. Its reader
  (`api/_catalog/merchant-xml.js`) is narrow, not a general XML parser. It
  refuses any DTD or entity declaration and never reads attributes, and it
  needs no dependency.
- **Fynd's structured feed.**

A merchant's reviewed config (`api/_catalog/merchants/<id>.json`) names the
format it supplies, and any other format is refused. It also records the
authorization:
- who granted it, and the agreement it rests on
- when it was granted, when it ends, and `revokedAt` once the merchant
  withdraws it
- the licensed fields

Outside those dates nothing is imported or served. A merchant import is a dry
run by default:
- **Without `--write`:** it reports every product it would add, update or
  remove (each removal with its reason), and every rejected row with its
  reason and line. It writes nothing where customers are served from.
- **With `--write`:** only then is a snapshot written. A person reviews it
  and commits it, together with the merchant's entry in
  `api/_catalog/merchants/index.js`.

**No merchant is listed yet**, so Find Fit's catalogue is still the 16 products
above: UNIQLO's 5, and the 11 Fynd holds records of. Nothing synthetic is ever
committed. Fixture merchants are marked `"fixture": true`, use `.example`
hosts, and are refused in a deployment.

**One search across every brand.** Find Fit's suggestions (the garment owned,
the item search, and step 2's discovery) and the search page's own-list
matches used to ask each brand separately, one request per brand. They now
ask once (`GET /api/size-recommendation?catalog=1[&ids=…]`,
`api/_sizing/brands` `browseAll`):
- **Same answers:** each brand is answered exactly as its own `?brand=`
  request answers it: its own index, relevance, filters, facets and page.
- **Only matching brands are sent:** a brand with no match for every word
  (none, or only the "closest") is left out of the answer, and its coverage
  line is still sent.
- **No duplicates:** a page two brands list is sent once, by the brand listed
  first, as that brand's own listing. A brand's own products are never
  deduplicated against each other.
- **No brand left out:** there is no limit on how many brands are searched.
  Only the optional `ids` filter is capped, at 100.
- **A bounded answer:** past 240 products between them, every brand with a
  match keeps the same share of its own best matches, at least one. The
  answer says it was trimmed. Each brand's filter facets (its own page's) are
  not sent.
- **Coverage lines:** the first 24, then a line saying how many more brands
  are listed.
- **Older servers still work:** a server too old to answer `?catalog=1` is
  asked brand by brand, as before.
- **Index built once:** a brand without a search of its own (the brands
  listed from records) now keeps one index per list, rather than building one
  per request.

**At scale**, measured locally with `node scripts/bench-catalog-index.js`, on
synthetic fixture merchants in the temporary folder only. These figures are
from one Windows machine, not a deployment:
- **Many brands** (`--brand-counts 50,100,101,250,500`, 20 products each):
  every merchant answered at every count. A broad search ("hoodie") took about
  3, 5, 5, 13 and 22 ms (median) and sent 165, 193, 195, 310 and 614 KB. A
  cold process reached its first answer in 0.4–1.9 s. Before the product
  budget, 500 brands sent 2.7 MB per search.
- **10,000 products:** a cold process reaches its first answer in about 0.6–1.3
  s across two runs, using about 42–45 MB of heap. A search across every brand
  takes about 1–5 ms (median).
- **50,000 products:** a cold process takes about 2.5–2.8 s, using about
  182–185 MB of heap. A search takes about 4–6 ms (median), with a 95th
  percentile of 15–23 ms.

The catalogues are committed JSON that every cold function reads and re-checks
in full. Past a few tens of thousands of products, that cold start and memory
are the limit to watch, more than the search itself. The import caps one
export at 50,000 products.

**Testing it:** `node scripts/test-merchant-catalog.js` covers the formats,
the authorization (including withdrawal), the declared format, the dry run and
`--write`. `node scripts/test-catalog-unified.js` covers the search across
brands:
- the 16 products origin/main 9efbaccc listed, each still listed and found
  (`scripts/fixtures/catalog-baseline-9efbaccc.json`)
- each answer identical to its brand's own
- every suggestion search identical, in one request
- merchants beside them, duplicates and missing catalogues
- a merchant's product never comparable

**Not built yet:**
- Affiliate network feeds (Awin, CJ, Impact): no account, approval or
  representative file exists to build or test them against. The Rakuten
  reader stays UNIQLO-only and unconnected.
- A Merchant Center XML feed's extra namespaces and attributes beyond the
  fields above.
- A refresh that runs by itself: merchant imports are run by hand.
- Prices and stock from Fynd's own UNIQLO source are still aged from the sync,
  not the feed's own time. Only merchant catalogues age them from their export.
- Moving catalogues out of the deployment bundle, if they outgrow it.

### A product's page

Clicking a product card opens its own page,
`product.html?brand=uniqlo&item=E475378-000` (`assets/product-page.js`). It is
laid out the way a shop lays out a product, in the order a shopper chooses: a
large photo with thumbnails, brand and name, colour swatches, then **Choose your
size** — large size buttons (the chosen one filled, ringed and ticked, and named
in the heading) with **View size measurements** directly under them, saying what
Fynd holds before it is pressed — then **View on UNIQLO**. Everything else sits
in closed sections: Description & features, Materials & care, Fit & sizing, and
**Source details** (product ID, record date, where sizes, colours and photos come
from, and what Fynd doesn't hold). On a phone the photo is shorter and the
colours scroll in one row, so the name, colours and sizes are on the first
screen.

Everything on it comes from `GET /api/size-recommendation?brand=uniqlo&detail=<code>`
(the brand module's `detail(code)`), and each fact carries its source:

- **Photos and colours:** photos only from `image.uniqlo.com`, at addresses
  carrying the product's code. A colour is one UNIQLO has photographed
  (`uniqlo-images.json`, found by `scripts/find-uniqlo-images.js`). It is
  named by UNIQLO's two-digit colour code ("Colour 09"), never a guessed name,
  and is not claimed to be on sale.
- **Sizes, fabric and fit:** only from Fynd's saved record for the product,
  with the date it was copied. Without a record, the page says Fynd doesn't
  hold them.
- **Not held, and not shown:** price, description, care, reviews, and stock or
  availability by size. No size is marked unavailable, and one line under the
  retailer button says price and stock are on the retailer's page.

**View size measurements** opens the product's real chart in a dialog, using the
same lookup as everywhere else (`?brand=&item=`) and the same renderer
(`assets/size-chart.js`, in its product-page form: `render(chart, url, { garment })`),
so its tables, units and sources are Find Fit's own. The dialog is a place to
choose a size:

- **Sizes first.** The product's sizes, from Fynd's record, as large buttons
  under "Choose your size". Choosing one marks it, marks its row ("Your size")
  in every table, and updates the product page and the address at once. Until a
  size is chosen, the foot says **Choose a size to continue**; after, it offers
  **Continue with size M**, which returns to the product. **Back to product** (or
  Esc) does too. The colour is named under the title and never changes here.
  Without a size list, the dialog says so and offers no sizes: a chart's rows
  aren't the product's sizes.
- **The chart, said once.** Each table has one heading and one line saying what
  it measures and in what unit ("The body each size fits, not the hoodie itself
  · Inches"; "The hoodie itself, as the brand measured it · Inches"). A general
  chart is titled **General UNIQLO US sizing guide**, labelled body measurements,
  and its one note says they describe the body, not the hoodie. Everything else,
  including that Fynd's record is per product rather than per colour, is under
  the closed **Source details**.
- **The fit profile.** `assets/fit-compare.js` (shared with Find Fit) adds what a
  saved fit profile can say. Only a checked finished-garment chart is compared,
  and then `FitCompare.focus(container, size)` also shows the size being
  considered beside the reference: for each of chest, body length, shoulders and
  sleeves, **yours**, **this size's** and the **difference** — the engine's own
  per-size figures (`engine.compare(...).sizes`), in the comparison's unit,
  following each new choice without asking again. A dimension measured
  differently, or not measured, shows this size's value and "Not compared", never
  a difference; the engine's caveat says why, once. On a phone each dimension
  reads as a heading over its three labelled values. A body or general chart is
  never compared; it says why.

The chosen colour and size stay in the address (`&colour=09&size=M`), so they
survive closing the dialog and reloading the page.

**Adding a brand:** write a module beside `api/_sizing/brands/uniqlo.js` with
`id`, `name`, `market`, `coverage`, `products()` and `find(code)`, and add it to
`BRANDS` in `api/_sizing/brands/index.js`. Find Fit needs no change. A brand
with no module of its own is already listed from its sizing records (below).

#### Brands listed from Fynd's records

Every brand and market Fynd holds a sizing record of, other than one listed by
its own module (UNIQLO) or a merchant's, is a brand Find Fit browses, made by
one factory (`createRecordsBrand`, `api/_sizing/brands/records-brand.js`) rather
than a module each. Today that is Carhartt (2 products), H&M (1), Nike (3) and
Zara (5), all US, in `brands.list()` after UNIQLO; `brands.PLANNED` drops any
brand that is listed, so it is now empty.

- **Only the records.** Each product is its record's own identity — brand,
  market (`region`), exact code, the record's product link, name, category and
  line — with its sizes as size labels and a photo only from the brand's own
  image host (`brands/record-photos.js`, the same photo files `?records=1`
  uses). Nothing a record lacks is filled in: `detail()` lists price, reviews,
  stock and the rest as missing.
- **Coverage says so:** "3 Nike US products in Fynd’s saved sizing records — not
  Nike’s full range.", counted from the products listed.
- **Listed is not comparable.** `status` is worked out as UNIQLO's is, from the
  record and `schema.isVerified` alone (`catalogue: 'fynd-records'`): with no
  approvals every one is `unchecked-chart`, and a body-chart-only record says
  `garment: 'none'`. Nothing here changes a record, an approval or the engine.
- **Picked by code, the record goes with it.** `find(code)` takes the exact code
  only. Its product carries its record's id on the server (never on a card), so
  `?brand=&item=` and `POST ?check=1` with `{ brand, code }` find FN3859's record
  although its link names no style code — through `chart.recordById`, which
  still answers only for the record's own link.

#### How suggestions are ordered

`FyndSuggest` (`assets/catalog-suggest.js`) gathers the catalogue answers,
the checked records (`anchors`) and, in casual mode, every record, then ranks
all of them together (`rank`, `relevance`) **before** cutting the list to its
length (8 for the item search, 6 otherwise). It used to keep them in source
order, so an exact code could fall off the end behind a page of catalogue rows.

1. The product's **exact code**: the whole code, or its style before a colour
   ("E471808" for E471808-000), typed alone or among other words ("Carhartt
   K121"), any case or punctuation. A few of a code's characters ("FN38",
   "3886") are never an exact code.
2. Its **exact name**, with or without its brand ("Nike Club").
3. **Every word** in its brand and name, or its page's own title.
4. Then more whole words, then more word starts, then words only inside one.

Between products alike in all of that, what the server says it holds of the
garment's measurements (`readiness`: verified, unverified, none) goes first —
never worked out in the page — then brand, name and link, so the same words
always give the same list. Which products match is as before: every word.
For a brand listed from records alone, that is its record's own words (brand,
name, code, category) in the item search, as before this list existed, so
"nike men" or "nike tee" finds nothing there, though the brand's own list
(`?brand=nike&q=`) matches its line and synonyms.

**Each product once.** A product is one product by its identity: brand, market
(where both say one) and its link, compared as an address (host case, a
trailing slash and a `#fragment` aside; path and query count). Two products
sharing a name ("Nike Club") stay two. A catalogue product with a record takes
the record's readiness and id, as before; a product listed from records alone
(`status.catalogue: 'fynd-records'`) is its record's row, found by the record's
own words, so "Nike Club hoodie" still offers only FN3859.

**The search hint** under Step 2's box says what it takes: "Search by brand,
product name, or style code — or paste a product link." (with a garment kept:
"Best match: another hoodie or sweatshirt. Search by brand, product name, or
style code — or paste a product link."). A link typed there is offered as
**Check product link**, and goes to the link box's own lookup only when
pressed; **Or paste a product link** stays beside it.

### Find Fit: two questions, Fynd does the measuring

The page asks for two things and does the rest (`index.html`,
`assets/find-fit-reference.js`, `assets/find-fit-item.js`,
`assets/find-fit-manual.js`, all on existing APIs):

The page is one workspace, not a questionnaire: no numbered steps and no card
around it. Under "Find the size closest to the clothes you love." come the
garment you love (a compact card with a drawing of its kind), the product link as
the focal point, and **Compare sizes**, quiet (dashed) until both garments are
ready and then the page's one solid action, with one line saying what is still
needed. Every setup and detail is folded away until asked for. While signed out,
the header's account link reads **Sign in**.

**The result** (`assets/fit-compare.js`, verdict layout) shows one answer by
default: **Recommended size: L** (only when the server's decision is OK), one
sentence built from the engine's own figures ("Closest to your UNIQLO
Sweatshirt. Chest width differs by +0.5 in."; never a fit description or ease),
and a compact provenance label taken from the comparison's own `dataStatus` /
`enteredFrom`, never upgraded by the page: "Fynd-reviewed garment measurements"
only for a record the server calls verified (an approved source audit); "Based
on your pasted chart — shopper-provided chart, not independently verified" only
when the item was pasted (`FindFitItem.basis()`) **and** the engine holds its
numbers as the shopper's own; "Based on measurements you entered…" for hand
entry; "Based on the product page's chart, confirmed by you…" for a page table;
otherwise "Not verified by Fynd". A closest size ("— not a recommendation")
keeps its reasons and the measurements it misses in view, with no "Closest to"
sentence. Everything else is folded under one native `<details>` disclosure,
**How Fynd calculated this ▾** (closed on load, keyboard-operable): the number
of measurements compared, a table of only the dimensions the engine compared
(each with how it was measured, the reference's value, the size's value and the
signed difference; a dimension not compared is never shown as zero), the
reference, the engine's reliability and summary, the recommended size's
remaining trade-offs, the flat-garment drawing, what each difference means, the
sources and the limits. Every figure is the engine's; nothing is recomputed.

**Your garment**

- **A saved garment is the starting point:** its card shows its kind, brand,
  labelled size and measurements, with **Change**; nothing is asked again.
- **None yet:** one action, **Add a garment you love** (`#ffr-add`), which
  reveals the setup: Fynd's list and Find & grab link, the kind and labelled size,
  the wardrobe anchors, optional details and hand measurements.
- **Signed out:** one quiet line, "Saved a garment with Fynd before? Sign in to
  use it" (to the fit profile, which signs in and links back). Signed in with
  none saved, the line says so.
- **Saved garments.** These are the fit profile's own; there is no second
  profile system.
  - The one of the item's kind is chosen automatically. For a hoodie or
    sweatshirt, the other can stand in.
  - One of another family is shown but can't be chosen.
  - With several saved, the shopper can pick another.
- **Find it by name or link** (`catalog-suggest.js`, `POST ?check=1`):
  - typing shows matches from Fynd's own list (free);
  - **Find & grab link** (the brand's own site, Google Shopping) and **Use “…”
    without a link** under the list — see
    [Step 01: searching for the garment you own](#step-01-searching-for-the-garment-you-own);
  - a found product fills in its kind and brand, so the size on its label is
    the only question;
  - its checked garment measurements, where Fynd holds them, stand in for the
    shopper's (the engine's `referenceEntry`).
- **Its measurements, laid flat**, behind "Or enter its measurements". A
  garment with measurements needs no brand or size. Kept for the visit in
  `sessionStorage`, as before, and saved only with the shopper's explicit yes.

**The item you're considering**

One primary input: a casual search, "Type an item casually, e.g. uniqlo
hoodie". One line beneath it holds the fallbacks: **Or paste a product link**,
which swaps in the existing link box with **Check link**, and **Use the Fynd
Chrome extension**. A link typed or pasted into the search box is offered as
**Check product link**, and goes to the link box's own lookup when pressed.

*Why step 2 searches only Fynd's own list.*
As the shopper types, matches come
from Fynd's catalogue (`GET ?brand=&q=`, prefix matching, any word order,
product codes such as `471808`) and every sizing record (`GET ?records=1`,
matched the same way in `FyndSuggest` casual mode, `assets/catalog-suggest.js`).
Both are free and unmetered. Step 2 asks no paid product search at all:
beyond Fynd's list it offers the brand's own site (see
[Step 02: no paid search](#step-02-no-paid-search-a-brands-own-site-instead)).
Any brand named, even partly ("uniq"), narrows the catalogue to that brand.

Each match shows the product's name with its kind beside it as a small pill
(**Hoodie**, **Sweatshirt**, **T-shirt**), then its brand, category and line
("UNIQLO · Men"), from the listing's own fields. The category is left out when
the pill already says the kind, and kept when no kind is known ("UNIQLO ·
Sweaters & Cardigans · Men").

*Why the kind comes only from what the product says.* `FyndSuggest.typeOf`
(`assets/catalog-suggest.js`, over `FitCandidate.typeOf` in
`assets/fit-candidate.js`) takes a record's exact category (`hoodies`,
`sweatshirts`, `tshirts`) first, so Carhartt's "Marquette Sweatshirt" (a
`hoodies` record) is a Hoodie. A catalogue's category is only its own grouping:
a hoodie or sweatshirt there is the server's own narrower `kind`, and its
"T-shirts" group, which files polos too, is a T-shirt only when the product's
name says so. Only when the category is missing, or is the catalogue's broad
"Sweatshirts & Hoodies" (which can't tell the two apart), is the product's own
name read, with the same patterns Find Fit's item already used (`typeFromName`;
a bare "crew neck" is no sweatshirt). A category of another kind of clothing
("Hooded Jacket" in outerwear) is never overruled by its name, and an unknown
kind gets no pill.

**Open-ended matching (step 2 only).** Step 2's list reads the words more
forgivingly than step 1's (`FyndSuggest.attach({ discover: true })` →
`discoverSearch`, `assets/catalog-suggest.js`). Step 1 keeps `parseQuery` and
its casual match unchanged. `parseDiscovery` reads the raw words, kept as typed,
into a brand, product codes, a kind, a line (men, women, unisex, kids), colours,
years (1950–2049, never sizes, so "511" and "2025" stay words), a size and the
remaining terms.

- **Brands, conservatively.** Only brands Fynd actually lists (`?brands=1`)
  are considered. An exact name wins, punctuation and spacing aside ("H & M",
  "hm"). Otherwise a unique prefix of 3+ letters ("Zar") counts, or one slip
  in a word of 4+ letters with the same first letter ("Uniqo", "Carhart",
  "Nikee"; two slips for names of 7+ letters). For a short brand name the
  slip must be one extra letter or a swap, so "nice" and "zura" stay words.
  Two brands equally near means no brand. Codes are never fuzzy-matched.
- **Kinds.** tee / t-shirt / tshirt / t shirts mean T-shirt. Crewneck /
  crew neck / crew-neck mean a sweatshirt, or an item of unknown kind whose
  name says crew. Pants / trousers / slacks only match pants and jeans
  categories. "Pullover" is not a kind. A kind named must equal the
  product's own (`FitCandidate`, as above), so "uniqlo hoodie" never lists a
  sweatshirt, and the broad "Sweatshirts & Hoodies" group never stands in
  for either. Two kinds named means no kind.
- **Attributes only rank.** A line, colour or year that agrees lifts a
  match; one that contradicts lowers it; one the product doesn't say counts
  as unknown. None removes a match.
- **Order** (`rankDiscover`): exact code, exact name, all core terms
  (synonyms read), brand plus strong terms, partial or slipped words,
  attributes, the server's readiness, then a stable tie-break. Dedupe stays
  brand + market + canonical link (`sameProduct`).

**Step 2's search popup.** Fynd's list is never presented as the whole
choice. For any words of two or more characters, the popup (`#ffq-box`)
shows Fynd's matches (the **Fynd catalog** section) and, for words naming one
brand, that brand's own site and, for any words, Google Shopping under them (**Find & grab link**), both in
one scrolling surface (`#ffq-scroll`). Pinned at its foot on a quieter band
and apart from the list is one real button: **Use “…” without a link** (`#ffq-anyway`).
It shows with one match, several, or none; with none the list is hidden and
the popup says only "No match in Fynd’s catalog" above it. With none, one line
over the button (`#ffq-beyond`) names the ways on: "Not in Fynd’s catalog? With
the Fynd extension, open the product’s page, press Fynd and choose Send to Find
Fit. Or paste the product’s link, or use these words as its name and paste its
size chart."
While it shows, the field's `aria-describedby` names it beside the
hint, so a screen reader hears it with the field. Over matches, a short heading reads "Fynd
catalog · N matches". The matches are a `role="listbox"` of `role="option"` rows
only (`ffq-opt-N` ids, `aria-selected`). Each row (`FyndSuggest.attach`
`rich`, `richRow` in `assets/catalog-suggest.js`) is a 40px photo, a name
with its kind, and a second line of brand (left out when the name starts
with it, as "Nike Club"), line and **Style CODE**, then a quiet chevron. The
photo is the product's own `imageUrl` (https only, the same one the item
card shows); with none, or one that fails to load, a garment outline. The
code is the product's own `code` from its catalogue or record (Nike
FN3886 and FN3859, both "Nike Club", are told apart by it and by their
kind): never a record id, nor read from a name or link. A long name
shortens first; the code never does. The chevron is drawn in the muted text
ink (darker on hover and on the highlighted row), so a row reads as something
to press. Step 1's list keeps its plainer rows.
Nothing focusable sits in a row, and the buttons are outside the listbox. The field keeps
`role="combobox"`, `aria-controls="ffq-list"`, `aria-expanded` (true only
while the listbox has options) and `aria-activedescendant`. The arrows move
through the matches with focus in the field; Enter picks the highlighted
match, else the first; Escape closes the popup and keeps the words. Tab
reaches **Clear search** (`#ffq-clear`, the × shown while there is text),
then the brand's own site when shown, Google Shopping, then Use “…” without a link, with the popup still open (`FyndSuggest.attach`
`within`, step 2 only); focus or a click anywhere else closes it. Escape on
a button or the brand's link closes it and puts focus back in the field. The popup always
opens below the field, its edges the field's (`top: calc(100% + 6px)`,
`bottom: auto`): never above it, where it covered step 1 and the field
itself. When it is drawn with too little room in view below (`place` in
`assets/find-fit-search.js`), the page scrolls just enough to show it whole,
but never so far that the field goes under the sticky site header. Room
still short (a short window), its height is held to the room below, never
less than its status, its buttons and one row, and the list scrolls inside
it while both buttons stay whole at its foot (it is the one scrolling
surface, both sections together, that gives). Laid over the page, a popup
taller than what is under the field in step 2's card makes the card itself
that much taller while it is open (`reserve`, padding on `#ff-step-target`):
the card's edge goes round the popup and the page's footer moves below it.
That room follows the popup's own drawn height each time it is placed
(opened, Fynd's matches or the brand's link drawn, scroll, resize): it grows at once, and is given back once nothing is still loading
(so typing never makes the page under it jump) and only as far as the page
reaches below the screen, so the page never shortens under the shopper's view;
the rest goes as they scroll or at the next answer. It goes whole once both
popups close, and a phone holds none. As the shopper
scrolls or resizes, it is held again; the page is moved only when it is
drawn, and focus stays put. On a phone (560px and narrower) the popup sits
in the page's flow, its scrolling surface short enough
(`min(340px, 50vh)`) that both buttons show at once,
and is never held; drawn with its foot past the visible screen (the visual
viewport, so not under an on-screen keyboard), the page scrolls by just
what is missing under the same header rule, and not at all when it is
already in view. While the shopper types, the page only ever moves down. Clear empties the words and the popups only: step 1's garment, an item
already chosen and its sizing are untouched (the shops' answer and an item
named from those words go, as on any edit). The hint reads "Search by
brand, product name, or style code — or paste a product link."

*Why the actions show over matches too.* A shopper typing "uniqlo hoodie"
saw only Fynd's few local rows and read them as everything there is. The
wider search and the shopper's own item are always one press away, and
neither spends anything until pressed.

*Why the card goes round it.* The popup is laid over the page, and it is
often taller than what sits under the field. It used to hang past step 2's
card over the site footer, so the card's rounded corners and the footer's
words showed right beside its lower edges and read as page text bleeding
round the dropdown. Its width and background were already the field's and
opaque: the fix is the room under it, not a wider or more opaque panel.

*Why always below.* Step 2's field sits low on the page with little under
it, so the popup used to open above it, over step 1 and the garment the
shopper had just chosen. Scrolling the page by what is missing keeps it
where a shopper looks for it. Two products of one name (Nike Club, a hoodie
and a crew) read alike in the list until their photo, kind and style code
are shown.

**A product link in the search.** A link typed or pasted there never runs
the name search or the shops. A link to a page under a shop gets its own
popup (`#ffq-url`) with **Check product link: shop.example.com**
(`#ffq-url-go`). Pressed, or Enter, it goes to the link box through
`FindFitItem.takeLink` and the existing lookup, with its https, page-access
and error handling. Nothing is looked up while the link is typed or
edited. A shop's home page alone (no path, or only a market such as
`/us/en`) is said to be one, with nothing to press.

**Find & grab link (step 2).** Under the heading **Find & grab link**
(`#ffq-live`, `role="group"`): for words naming exactly one brand Fynd knows, one
row (`#ffq-brand`), and for any words that aren't a link, Google Shopping's row
(`#ffq-shop`). Each is a link, not a button, drawn like a catalog row (the
garment outline, its label, the site's domain and **Official store** or
**Google Shopping**, a ↗ where a row's chevron is), named "Search “…” on Brand —
domain, official store (opens in a new tab)". Under them, a note says opening
one doesn't use the plan's live product searches. Nothing is searched in the shops from
step 2: PR #174's automatic search, Search shops, its listings and Load more
were removed from step 2 (see
[Step 02: no paid search](#step-02-no-paid-search-a-brands-own-site-instead)).

**Use this item without a link.** **Use “…” without a link** (`#ffq-anyway`, pinned in the popup
under its sections) keeps the item as the shopper named it, for this page only
(`FindFitItem.useCustom`): their words exactly (spaces collapsed, a size
included) as its name, a brand only when the
words named one of Fynd's brands exactly (a slip like "Nikee" gives none),
and the kind, line, colours, years and size they said. It creates no
product, record, link or id. It opens
[Paste Size Chart](#find-fit-a-size-chart-the-shopper-pastes) with "For
“…”, as you named it — Fynd hasn’t identified this product." A chart pasted
there keeps that name (provenance `paste`, identity `paste:N`, "Named by
you"). It is compared as the shopper's own numbers, never verified, by the
existing engine, which matches no record by name (`engine.candidateRecord`).
A body-only or unlabelled paste stays ineligible, as any paste does. Nothing
about it is stored or sent except the comparison. A link looked up afterwards
lets the named item go. A reload brings none of it back.

A new item looked up, or a new pick,
shuts and empties the paste box and lets the named item go, as do new words
typed in the search: a chart pasted is always for the item it was opened for.

Not built yet: an apparel-only filter on the provider's side (OpenWeb Ninja's
search has no category parameter this adapter uses, so a brand alone, such as
"Nike", can also list shoes or bags; picking one says what can be compared);
tolerance for typos in kinds or other words (only brands);
fuzzy matching across merchant feeds beyond the brands listed; keeping a
named item past a reload. Two known limits of the brand rule, latent with
today's five US brands: a brand listed in two markets counts as two names, so
it would be read as ambiguous (no brand) until `brandIn` groups a brand's
markets; and a three-letter start of a brand's name ("car", "uni") is read as
that brand when no other brand starts the same way.

*Why step 2 notes a different type but never removes it.* Step 2's list (and
only step 2's: in step 1 the shopper is choosing the garment they own) reads the
kind of the garment kept in step 1 each time it is drawn
(`FyndSuggest.attach({ reference })`, from `FindFitReference.choice()`). A row
whose known kind is of another comparison family adds **· Different type**
("T-shirt · Different type" beside a hoodie). The families are the engine's own
(`FitCandidate.FAMILY`, checked equal to `engine.FAMILY`): a hoodie and a
sweatshirt are one family, so they never note each other, and an unknown kind on
either side notes nothing. The note is information only. Rows are not filtered,
reordered or disabled, and a pick runs the same lookup. Whether the two can be
compared is still the server's to say after the pick, and a saved garment of
another family keeps its existing mismatch line and **Change**.

A row shows no chart kind and no review status, so an approved record and an
unapproved one look the same in the list. What Fynd holds of the finished
garment's measurements (catalogue `status.garment`, record `garment`:
verified only for a record approved in `api/_sizing/approvals.json`,
`schema.isVerified`) still travels with each match, on the row's
`data-readiness` for scripts, and is said after the pick: the item's card,
its provenance and "Details & limitations" (below). Picking one never makes
up numbers, and the list never decides what can be compared.

When the catalogue and a record list the same product, the record's own answer
sets that status, because the catalogue works out its status once, when its
list loads. The dropdown line says the matches come "from Fynd's list — not every
store yet".

How a pick is compared (`api/_sizing/chart.js` `chartFor`): a record with
garment measurements answers the link lookup by itself, and the product page is
never fetched. An approved record takes the record path, compared on the
server by its id. An unapproved one comes back as that record's own values and
methods, with each value's provenance marked `fynd-record`. The shopper
confirms them with one tick, and the server compares them as the shopper's
numbers, never called verified. A record whose link carries no product code
(the Nike and Carhartt records) can't be tied back to its link, so the lookup
reports it as unreadable. It is never compared.

A pick needs no confirmation. Its address goes straight to the link lookup
below (`FindFitItem.lookUp`), which alone decides what can be compared. The
row's `data-readiness` is never used as data. What the catalogue holds of the picked product
(its photo, style code and kind) is handed to the item's card
(`FindFitItem.hint`) and shown only for that same link.

*The item's card* (`assets/find-fit-item.js` `identityOf`) shows only what is
known: the catalogue's own photo, a sizing record's photo, or a garment outline
(an inline SVG, with the garment's kind when known) when there is none (a
pasted link to a product Fynd holds no record of, a photo that fails to load).

Record photos come from one file per brand, keyed by the record's product code:
`api/_sizing/brands/nike-photos.json`, `carhartt-photos.json`, `hm-photos.json`
and `zara-photos.json`. Each file says where each photo was read: the official
product page the record links, the colourway, the page data it came from
(`og:image` or the page's schema.org product data), and the date.
`GET ?records=1` carries a photo as `imageUrl` only when it is an https address
on that brand's own image host. The hosts are listed in `RECORD_PHOTOS` in
`api/size-recommendation.js`: `static.nike.com`, `imgcdn.carhartt.com`,
`image.hm.com` and `static.zara.net`. `catalog-suggest.js` passes the photo into
the pick's hint. `GET ?chart=` also carries the photo, as `chart.imageUrl`, but
only for a matched record. A record matches in one of three ways:
- the lookup itself matched it, by the record's own style code in the link
  (`chart.js` `recordFor`);
- a pick from Fynd's own list names its record (`GET ?records=1` carries each
  record's `id`; `catalog-suggest.js` keeps it as `product.recordId`, the pick's
  hint carries it, and `Account.sizing.chart(url, recordId)` sends
  `?chart=<link>&record=<id>`). The server uses that id (`chart.js`
  `recordById`) only when the link asked for is exactly that record's stored
  product link, as `chart.checkUrl` cleans both, and only for the record's own
  market. Then the answer is that record's, as for a `recordFor` match: its
  `productId`, product, body chart and verification, unchanged. An id with any
  other link, or an unknown id, answers exactly as the link alone would: never
  another product's measurements. No id is ever worked out from a brand, shop,
  host or name. A link typed or pasted by hand sends no id, even right after a
  pick from the list (the link box's own input clears it);
- for the photo only, the link is exactly the record's stored product link, as
  the server cleans it (`chart.checkUrl`).

The last two ways exist for FN3859, whose own link names no style code: picked
from Fynd's list it now shows its stored, unverified Nike body chart; pasted by
hand it stays unavailable, as before. The photo-only way adds nothing else: no
product id, no measurements, no comparison. A near miss, such
as another slug or a trailing slash, matches nothing. A record without a photo
gets `null`, and an unmatched link gets nothing. So a pasted product link shows
the photo without any hint, and the item card prefers that https photo over the
list's. The sizing records themselves hold no photo, and a photo changes
nothing about a record's hash or verification. Today every Nike, Carhartt, H&M
and Zara record has a photo, each checked on its official page on 2026-12-01
or 2026-12-02. UNIQLO's records take theirs from Fynd's list as before. The card
then gives the product's full name as its source gives it:
the lookup's own name, else the product page's title the picked record holds
(`title` in `GET ?records=1`, its `pageTitle` without the shop's name after
it), else the list's name (or "Product name not found"). Its brand is shown
unless the name already starts with it: FN3859 reads "Nike Club Men's Pullover
Fleece Hoodie", never "Nike Nike Club". Then the retailer
where it differs, its kind, its style code, a colour where the answer gives one
(none does today), and **View on store**. A provenance label says
where it came from: **Fynd record — approved** (an approved record); for a
record not yet approved, where its chart came from, only as the record itself
establishes it (`chartSource` in the lookup's answer, `chart.js`
`chartSourceOf`):

- **From [Brand]'s product page**: the chart's source is the record's own
  product link, on the brand's own site (`schema.officialUrl`), listed among the
  record's sources, and read by Fynd itself (not a supplied transcription).
  UNIQLO, Zara, Carhartt and H&M records.
- **From [Brand]'s body-size guide**: a body chart from another page on the
  brand's own site that the record lists (the size chart its product page links
  to). Nike's records.
- **Stored measurements**: anything else, such as UNIQLO E471808, a
  transcription supplied to Fynd.

The brand is the record's own, never inferred from a name, and a product page is
never called a size guide. An info button beside it says "Stored by Fynd, but
not independently checked against the brand's source. This does not mean the
chart is approved for comparison." The label is display only: the record's
`verification`, `approvals.json` and what may be compared are unchanged. The
other labels are **From Fynd's list — not verified** (a list pick the lookup
couldn't tie to a record) and **From the link you gave — not verified**. Fynd fetches no photos of its own: a pasted link never has one.

Above the product, the card names the shopper's own garment as the reference
half has it (`FindFitReference.choice()`): "Your hoodie", with its brand and
size where known. It is redrawn on `fynd:reference-change`, and is absent until
a garment is chosen.

*Store links* (`productPageOf`): **View on store** and **Open product page** are
never offered for a shop's home page (no path, or only a market such as
`/us/en/`). Nothing is substituted: with no product page, hand entry is the way
on. A product page needn't carry its code. FN3859's stored link,
`https://www.nike.com/t/club-mens-pullover-fleece-hoodie-00eeWNwD`, opened
Nike's page for it (style FN3859-503) in a manual check, and is offered as it
is. Its missing code
matters only for tying a link to its sizing record (`schema.codeIn`), which
stays a comparison safeguard: it never decides whether a store page is shown.

*A product or chart from the Fynd extension* (`#fynd-chart=…`, `assets/fynd-payload.js`).
The extension's side panel offers **Send to Find Fit** (`syncFindFit` in
`extension/sidepanel.js`, under the product wherever it is shown) for any
product it reads on an https product page that isn't a shop's home page, with a
name the page gives it. The chart goes with it only when
`FyndPayload.readyForFindFit` holds (see below). Otherwise the product goes
alone, with no chart (`FyndPayload.productOnly`): a product whose chart can't go
(none on the page, a body chart, one that doesn't itself say it measures the
garment or in which unit) is still a product. A garment chart that doesn't say
how its columns are measured goes too (`FyndPayload.confirmableInFindFit`), and
Find Fit asks the shopper (*how an imported chart is measured*, below). Whether a page is one product at all is decided three ways
(`extract.js` `pageIdentity`, from what the page itself says, read by
`collect.js` `pageKind`, and its address; nothing is guessed from its words or
its look):

- **Not a product** (`pageIs: 'not-product'`), in three tiers:
  - **What the page declares.** Its structured data, at the top level or as a
    page's `mainEntity`, is a `CollectionPage`, `SearchResultsPage`,
    `Article`, `BlogPosting` or another kind of page. Or it holds a list
    (`ItemList`, `ProductCollection`…) as its main entity, or at the top level
    with no single product of its own beside it. Or it has several Products and
    no product group, or several Product microdata items and nothing else. Or
    its `og:type` is article. Nothing the page also carries overrides this: not
    an `og:type` of product, `product:` tags, or a Product nested in its list or
    beside its article.
  - **An address that is no product page's:** a home page (no path, only a
    market, `/home`, `/index.html`), or a `search` path segment.
  - **An address's words:** a search query such as `q=`, an article path
    (`/blog/`, `/journal/`…), or a collection path with no product segment.
    These refuse a page only when it holds no product of its own: one Product or
    ProductGroup (top level or main entity), or one Product microdata item. A
    shop may keep a real product under `/category/…`, or carry a search's `?q=`
    on it. The words do outweigh an `og:type` of product or `product:` tags on
    their own.

  The panel says **No product found on this page**, and nothing is sent or
  offered for confirmation. The panel doesn't read its sizing either (`found` is
  false). Only an exact product type (`Product`, `ProductGroup`,
  `ProductModel`, `IndividualProduct`, `SomeProducts`) counts as a product of
  the page's own.
- **A product** (`'product'`). One product of its own in its structured data
  (as above), an `og:type` of product, or `product:` meta tags. Its product,
  with its chart or alone, is sent on the shopper's press as before. When the
  page names the product and no more, the panel shows **Fynd can't read this
  product's sizing here** (`name-only`), with the Send to Find Fit block under
  it (`placeFindFit`).
- **Uncertain** (`'uncertain'`). A name at a product-like address, and nothing
  that says either way. Nothing is sent on its own. Above Send to Find Fit, the
  panel says Fynd can't independently confirm that the page represents one
  specific product, and asks the shopper to tick **This page is one specific
  product: "…"**. Until then Send stays disabled (`sendToFindFit` refuses too),
  and the tick is let go with every new read. With several Find Fit tabs open,
  a press held for the shopper's choice of tab goes only while the tick stands:
  taking it back drops the held press, and both choices refuse it
  (`sendChosen`). The box and the waiting Send button both point to the
  confirmation's own words (`aria-describedby`) for screen readers. A page
  that names something and gives nothing else shows **Fynd can't tell whether
  this page is one product**.
  Once confirmed, it goes through the same `productOnly` / `#fynd-chart=`
  path, and Find Fit shows it as read from the page, not verified, and keeps it
  for the visit only.

A page with no https product page of its own still gets **No product found on
this page** and nothing to send. The popup (not on the toolbar) still offers **Compare in Find Fit**,
for a ready chart only, in a new tab. A chart goes only when
`FyndPayload.readyForFindFit` holds: a finished-garment chart in cm or inches,
the chest among its named measurements, each named once with a method its own
words state, on an https product page that isn't a shop's home page. Each of
"garment", the unit and every method must come from the chart itself: its own
caption and column headings, or for the unit the size guide's own CM / IN switch
(`FyndPayload.nearbyOnly`, the side panel's own grounding rule). The extension
never offers a chart whose labels rest on words near the table alone.

A press hands the checked payload, as base64url JSON in the address fragment
(which never reaches a server), to the Find Fit tab already open
(`extension/handoff.js`). That tab is found by the tabs that opened the shop's
page, up to four back (Find Fit's Google Shopping or Official store link, then
the shop's page opened from there). Chrome lets a tab's opener go as tabs are
opened and switched, so the extension's worker (`background.js`) keeps each
tab's opener as Chrome makes the tab: tab ids only, in memory-only session
storage, dropped as the tab closes. With no tab traced, the one Find Fit tab
open on Fynd's site is used. With several open and none traced, nothing is sent:
the panel says so and the shopper chooses, either the Find Fit tab used last or a
new tab. A product never goes, unasked, to a Find Fit session it can't be traced
to. Only the
fragment of that tab's address changes (`chrome.tabs.update`, same path and
query), so the page isn't reloaded and keeps everything it holds, including a
garment kept for the visit (sessionStorage). With no Find Fit tab open, Find Fit
opens in a new tab as before, and the panel says so: a garment kept only for
another visit isn't in it. No permission was added: tab ids and openers need
none, and the manifest's one host permission (Fynd's site) is what lets the
extension match Find Fit's tabs. Each press carries its own transfer id
(`id`, 16–64 base64url characters, optional in the format so older payloads
still read). The payload the extension builds holds only the product's name, brand,
code and SKU, its colour and its JSON-LD `category` (each only as the page names
it, shown and never used for sizing), its canonical page, its https photo
(og:image, else its JSON-LD Product image), the page's title, and the chart's
caption, columns, rows, unit and stated methods. A payload with no chart says
why (`chartAbsent`, `FyndPayload.CHART_ABSENT`): `not-sendable` (a size table
was seen but can't go: a body chart, or one that doesn't itself state that it's
the garment, its unit or a method), `guide-not-open` (no table, but a size-guide
link or button), or `none-on-page`. New fields are optional and stay under
`v: 1`: `validate` keeps only the fields it knows, so an older Find Fit page
drops a newer field and reads the rest, and a payload of any other version is
refused whole. It never holds page HTML, scripts, cookies or form values.
From the panel it is the chart
as the page gave it: the shopper's corrections there, an AI-assisted reading
and measurements typed by hand are never handed on.

Find Fit reads each one once, as the page opens and each time one arrives in
the open tab. An inline script in `index.html`'s head takes any `#fynd-chart`
fragment (on load, and on each `hashchange` by that event's own `newURL`, so two
arriving together are each taken, in order) and removes it from the address at once
(`history.replaceState`, which fires no `hashchange`, keeping the path, query
and history state), malformed or not. It hands it to
`FindFitItem.takeFragment`, or, before that code has run, leaves it in
`FyndChartFragment` for it to read as it starts. `find-fit-item.js` checks it
(`decode`, `validate`). A payload with a chart must be `importable` and
becomes the item through `fromAnswer`, like any lookup's answer. One with no
chart must be `productOnly`: its link goes through the existing lookup
(`takeLink`: a Fynd record if Fynd holds one, else the card's no-chart answer),
and what its page said of it (name, brand, photo, code, shop) is shown with
**Read from the product page in your browser — not verified by Fynd**, never as
Fynd's list or a listing, with the colour its page names. Its card says "No size
chart came with this product", gives the payload's own reason (`chartAbsent`;
the general words when an older extension sends none), and offers the product
page and Paste Size Chart. Nothing in it is compared. A chart pasted for it keeps
the product's photo, shop, code, colour and category on its card, for display
only. The chart is still the shopper's paste (**Shopper-imported chart — pasted
by you**), never the page's. A
transfer id already taken (the last 20) is let go, so the same press never
imports twice. A newer product replaces the one in hand through the usual
paths, and the lookup's own counter drops an answer for an older one. It applies
`nearbyOnly` again to whatever arrives: a garment chart whose payload doesn't
carry its labels in its own caption and headings gets the "can't be read
reliably" card, with each reason.

Not built yet: the panel reads only the page's top frame and its light DOM, and
only `<table>` or ARIA table/grid charts. A chart in an iframe or a shadow root,
one drawn from plain `div`s, one inside a table holding a button, or one that is
only an image is not read (there is no OCR), and the product goes alone. There
is no way to point the panel at the chart on the page. A category comes only
from JSON-LD `category`, never from breadcrumbs. A page that says nothing of what
it is is sent only once the shopper confirms it, and a category page that says
only that it is a product page (an `og:type` of product and nothing else, or
beside Product microdata tiles) would still be taken for one. None of this has been tried on live
retailer pages: the fixtures are invented.

*What the checks prove, and what they don't.* Every check is structural: a
fragment is well formed, bounded, consistent with itself, and its chart is
labelled by its own caption and headings. Nothing proves it came from the
extension or from a real page. The fragment is unsigned JSON, and a secret
shipped in the extension could be read out of it. Anyone can write a link whose
caption, headings, unit, methods and values pass. So the rules stop an accidental
bypass (a chart labelled only by nearby text, a truncated link, an http or home
page, a body or unlabelled chart), not deliberate fabrication. What a fabricated
link can do is bounded: every value must fall in the comparison's own plausible
range (`assets/fit-candidate.js` `readChart`), the item is said to be
unverified, nothing is compared until the shopper ticks that it matches the
product page, and nothing is stored, approved or added to the catalogue. A body
chart or one that doesn't say is set apart as usual, and a garment chart waits
for the shopper's tick before anything is compared. It is then compared through
the existing `candidate=1` path as the shopper's own numbers, never verified.
The card says **Shopper-imported chart — not verified by Fynd** (never a Fynd
record, reviewed or not), and its status line
says Fynd cannot confirm that the measurements came from the product page. The imported product
lives only in the page's memory: nothing writes it to any store, and a reload
has nothing to read. A payload that fails any check is said once
(`#ffi-import-error`, replacing any earlier one) and nothing is imported.

**Use in Find Fit: a garment measured in the extension.** Find Fit's step 1
stays search and pick only (no measurement forms, below), so a guest's garment
there is a product and the size on its label. Fynd holds no approved record
yet, so such a garment brings no measurements to a comparison
(`engine.js` `prepare`: `no-reference-measurements`). A garment the shopper
measured and saved in the extension (`chrome.storage.local`
`fyndGuestGarments`, `extension/references.js`) is how one with measurements
reaches Find Fit without an account. The side panel's garment list offers
**Use in Find Fit** on such a garment only when Find Fit could compare with
it: its chest and at least two more of its four (`findFitReady`, the same
rule as step 1's `usable`). A press hands
`FyndPayload.encodeGarment(type, garment, id)` as `#fynd-garment=…`
(`kind: 'fynd-extension-garment'`, its own transfer id, its fit line and
anchor only, no favourite answer, at most 6,000 characters) through the same
`handoff.js` tab rules (`opts.prefix`; no other fragment name can be asked
for). With several Find Fit tabs open and none traced, it goes to the one used
last, which is safe because Find Fit uses nothing unasked. No permission was
added and nothing is requested from a server. `index.html`'s head takes
`#fynd-garment` out of the address as it does `#fynd-chart`, and hands it to
`FindFitReference.takeGarment` (or `FyndGarmentFragment` until that code
runs). `takeGarment` checks the shape (`decodeGarment`), then the fit
profile's own validator (`checked`, `normaliseGuide`). It offers the garment
above step 1 (`#ffr-incoming`) with its measurements, said to be measured by
the shopper and not checked by Fynd. It is used only when the shopper presses
**Use this garment**: then it is this visit's garment like any other (`commit`,
sessionStorage, counted as `manual`). **Not now** drops it. One with too few
measurements, or a link it can't read, is said, with nothing to use. While a
garment saved on the fit profile is in use, it is said and not used in its
place. Each transfer id is taken once (the last 20). As with `#fynd-chart`,
the checks are structural: anyone can write such a link. That is why it is
only offered, never used unasked, and it reaches a comparison only as the
shopper's own measurements, held to the engine's usual rules.

**The item step's landing screen** (`#ffi-link-box`, in `index.html`). It opens
with the item search, labelled "Search by brand or item" (placeholder "e.g. Nike
Club or Uniqlo hoodie"), then one quiet line,
"Or paste a product link", and nothing else: no paste-a-chart or extension link,
and no promotional row in their place. Any words typed show Fynd's matches,
or "No match in Fynd’s catalog", with the brand's own site (when the words name
one), Google Shopping and **Use “…” without a link** under them (see
[Find Fit: two questions](#find-fit-two-questions-fynd-does-the-measuring)). The page first had a "Compare
any item" card, then a quiet line of two links (**Paste a size chart** and **Use
the Fynd Chrome extension**, `#ffi-tools`); both were removed to keep the screen
on finding the product. What they opened is unchanged. The one
[Paste Size Chart](#find-fit-a-size-chart-the-shopper-pastes) box
(`#ffi-chart-paste`) stays in the page, `hidden` at load
(`.ff .ffi-paste[hidden] { display: none }`). It opens from **Use this item
anyway**, from the quiet paste line of an item card whose page couldn't be
read, or from `FindFitItem.openChartPaste`. A chart pasted anywhere else on
the page is not read. A held record's card (Fynd's own published numbers,
not yet reviewed) and a body-size guide offer no paste: a paste there would
bring Fynd's unreviewed numbers back as the shopper's own. **Use “…” without a link**
pressed while one is shown names another item, so that item gives way
(cleared, as a new link would clear it) and the box opens empty for the item
named. The code that once referred to the toggle
checks for it first, so its absence raises no error. The extension, its
`#fynd-chart=` hand-off (now also live, into the open tab: see "A product or
chart from the Fynd extension") and its install guide (`extension/README.md`)
are otherwise unchanged. There is one chart textarea on the page, and no empty-state callout.
The whole entry folds away once an item is found.

The pasted chart (or one from the extension) is only half a comparison. When
it is found and the shopper has no garment chosen yet (`FindFitReference.choice`
empty), the item card says "Next, add a garment you already own to compare it
with." with **Add your garment**, which scrolls to the existing garment step and
focuses its search. The line goes once a garment is chosen. Nothing is compared
or filled in by it; Compare sizes still needs both, and the engine still
decides. A paste that the engine can't recommend on (for example a sleeve
measured from the shoulder seam, which is never compared without a stated
construction) gets the existing answer: what is missing, and where the server
asks for it, the existing "Measure one more thing" form for the chart's own
method.

**Fynd Verified Picks** (`assets/find-fit-quick-picks.js`). Under the search,
one shelf of products Fynd holds an approved record for, so a shopper can start
with one tap. A card is only an identity: it goes through the search's own pick
path (`FindFitQuick.pick`: `FindFitItem.hint` with the record id, then the link
lookup), and the server answers for that record only when the id and the link
belong together. Whether a record is shown comes only from the server's own
fields in `GET ?records=1` (`kindOf`): `browse` `ready` (`chart.js`
`browseEvidence`, worked out from the record alone), `comparable` true
(`records.summary`'s own answer) and `garment` `verified`, all three. `ready`
needs a checked, approved record with as many eligible garment measurements as
the engine needs before it recommends anything (`engine.enoughToRecommend`:
three of chest, length, shoulders and sleeves, the chest among them). An
approved record with fewer is left out: "Ready to compare" would promise a
comparison that always ends INSUFFICIENT_DATA. This matters for Zara: without a
stated sleeve construction its shoulder and sleeve stay out, leaving chest and
length. A card says **Ready to compare** / **Compare**.

Nothing else is ever a homepage card: not a stored chart pending review (Zara
00761350 and 00761810), not a body-size guide (Nike FN3859 and FN3886, Carhartt
K121 and K124), not a record whose review is open (UNIQLO E475378, E475377,
E471808) or with a note marked "NEEDS APPROVAL". The search and their links
still reach them, and the item card says what each is (held, or body-only).
Only hoodies and sweatshirts, at most six. No record is approved today, so the
shelf, heading included, is hidden: no placeholder card. It stays hidden when
the list can't be read. A card shows the product page's own title without the
brand, and its photo or its kind in words; cards sit two to a row, one to a row
at 480px and under. `?records=1` ignores anything else in the query. A list
forged in the browser could change a badge, but not the lookup's answer: the
item card follows only the server's chart for that record. An approval added
later (its own reviewed change) puts the record on the shelf through the same
server answer, with no change here.

A held record ("Garment measurements stored · not yet reviewed"), opened by
its link or the search, keeps its honest status and provenance. Its one row of
actions leads with the primary **Paste the retailer's size chart**, then two
secondary buttons: the read-only **View saved measurements** and **Enter
measurements manually**. The product page is the identity's "View on store", and
the extension is in the quiet line under the search, so neither is repeated on
the card. A body-size guide's card shows the guide itself as a Size Chart and
nothing after it: no badge and no action of its own (a chart pasted onto the
page still opens the paste box). The paste box opens empty: nothing of the stored chart is put in it,
and nothing offers to confirm the stored numbers as the shopper's. What the
shopper pastes is their own numbers (provenance `shopper`), never a review or an
approval of Fynd's record: the record stays held, and the server still refuses
its copy (`409 record-not-reviewed`).

**Measurement difference preview** (`assets/find-fit-preview.js`, `#ffp`). Shown
while the item has a garment chart. It has two labelled boxes for the shopper's
own garment, **Chest width** (flat, armpit to armpit) and **Garment length**,
plus a unit and one of the item's sizes, which is never chosen for the shopper.
A small inline SVG shows where to measure, with the length arrow drawn the way
the item's chart measures it. The item's values come from
`FindFitItem.previewValues()`, and only while the item may be compared
(`ready()`): a checked record's columns whose `statuses` (the record chart's
`schema.measurementStatus`, added to `chart.js` `fromRecord`) say `verified`,
or a chart the shopper ticked as matching the product page. A body chart never
gives any. A bar (narrower ← same → wider, shorter ← same → longer) shows both
values, the unit and the difference. It is drawn only when:

- the chart's chest is flat armpit to armpit (a circumference is said in
  words, never halved);
- the chart states its length method, and the shopper's length was typed while
  that same method was asked for. A later item measured another way asks for it
  again.

Missing, out-of-range or non-numeric values are said, never drawn. The words
are neutral ("1.0 in wider than yours", "Same as yours"): no verdict, ranking
or size suggestion. Its lead says it shows only how far one size differs and
isn't a fit verdict or a size recommendation, and the line under the bars says
"Measurement differences only". Nothing is sent or
saved, Enter in its boxes never submits the form, and Compare sizes (W1/W2, the
engine) is unchanged.

Not built yet: live retailer listings in the item search, and searching
retailers that Fynd's list doesn't cover. Fynd Verified Picks is empty, and
hidden, until a record is approved. No stored record can be compared on the
shopper's confirmation: whether a column's method is stated by the product's
own page (not a general measuring guide) is recorded only in an approval's
review, so no server rule can clear an unapproved record's columns. The preview doesn't prefill from a saved
garment.

The link: `GET ?chart=<link>` (`api/_sizing/chart.js`)
answers in one of these ways:

| What Fynd holds | What the shopper does |
|---|---|
| **A checked record:** verified garment measurements | Nothing. Every size is compared at once (`?product=<id>&compare=1`). |
| **Fynd's own stored copy of the brand's garment chart, not approved** (every unapproved record with a garment chart: the UNIQLO and Zara records) | Nothing to tick, nothing compared. The card is held (state `incomplete`, `data-reason` `not-reviewed`), titled "Garment measurements stored · not yet reviewed": "Fynd stores [Brand]'s garment measurements for this product, but they haven't been reviewed against the brand's source yet, so Fynd doesn't compare them." Its one primary action is **Paste the retailer's size chart**, which opens the existing paste box, empty. Beside it, secondary, **View saved measurements** (then **Hide saved measurements**) opens the record's chart as the lookup gave it (`SizeChart.render`, marked "Pending review"; the region is labelled "Saved garment measurements, not yet reviewed"). Fynd already holds this chart, so the card never sends the shopper to read it with the extension: there is no **Open on [Site]** button and no "tap the Fynd icon" line. The extension and product page are not repeated on the card; the row's third button, secondary, is **Enter measurements manually**. It has no `source`, so it is never ready and the preview stays hidden. The server refuses that copy sent back as a chart to compare (`?compare=1&candidate=1` with any size's provenance `fynd-record`: 409, `record-not-reviewed`). |
| **A garment chart read from the page itself** (the extension, or the server's own reading), with every column's measurement, method and unit known | One tick: "These match the size chart on the product page". The values are one click away. Every size is then compared in one request (`?compare=1&candidate=1` with `{ chart }`, the extension's batch endpoint), as the shopper's confirmed numbers, never verified. |
| **A chart that is incomplete, body-only, or unreadable from the server** (no retailer is cleared for server reading today), or a lookup that failed | One status card in the item's card. Its headline says what Fynd has: "We don't have this product's size chart yet" (the page was never fetched: `NOT_FETCHED` in `chart.js`), "Size chart not yet captured" (fetched but unreadable, or the lookup failed), a body-only card has no headline of its own, only the label below, or "Size chart found, but it can't be read reliably". Then one sentence: for a page never fetched, "Open the product page and tap the Fynd icon in your browser toolbar to try reading its size chart." (the server's policy reason stays only as the card's `data-reason`; with no product page, "Enter the garment's measurements manually to compare it."); otherwise the server's own reason (`REASONS` in `chart.js`, e.g. the page is built by script), for a body-only chart only the guide's own heading (below; a short label, "Body-size chart", only when there is no guide to draw; why it can't be set beside the garment is said once, in the result; whose chart it is, in the identity), that the chart can't be read reliably (with each reason), or that the lookup failed. A record label ("From [Brand]'s product page", "From [Brand]'s body-size guide", "Stored measurements") is only ever the provenance of an actual unapproved Fynd record, never of a link with no stored chart. **Size Chart** (body-only cards; `bodySizeChart` in `assets/find-fit-item.js`). The body-size guide the lookup already returned (a record's whole `bodyGuide` in place of its chest-only chart, where it has one: see "Body-size guides" below) is the whole card, under one heading (`guideHeading`): **[Brand] Size Guide · [published title]**, the title without its own "Size Chart" ("Nike Size Guide · Gender Neutral (Men's Based)"). An untitled guide, or an answer with several, says "Body measurements" there, and each of several keeps its own published title. Beside it is an **in | cm** segmented toggle (two real buttons, `aria-pressed`), then one table per chart family the answer holds (`measures: "body"`), with no badge (the record stays `unverified`), with its own sizes: the sizes across, one row per measurement down a first column that stays in view (`position: sticky`) while the table scrolls sideways. Rows are only the chart's own columns, their headings without a unit ("Chest/Bust (in)" → "Chest/Bust"); an inches and a centimetres column of the same measurement are one row. Values are the chart's own text, and a cell it leaves empty is "—", never filled in. Nothing Fynd doesn't hold is added (no waist, hip, tall, height or equivalent size), and nothing is Nike-specific. The toggle starts at the unit the guide publishes. In a unit it publishes, its own values are shown. In one it doesn't, each plain number or range (fractions such as "30 ¾" included) is converted, 1 in = 2.54 cm, rounded to 0.1, and the note under that table says so: "cm · converted from inches (1 in = 2.54 cm, rounded to 0.1) — not published in centimetres" (naming the rows, "the rest as published", when only some are). A cell that isn't a plain number or range is shown as published with a "*" and "Shown as published: this value can't be converted."; a column that isn't a body length (an equivalent size, a weight) or has no stated unit is never converted. A chart with no stated unit says "Unit not stated by the guide · shown as published", with no toggle. Nothing under the tables repeats the result's reason. **One tap first.** Over the sizes the guide asks **What size do you usually wear in [Brand] [hoodies | sweatshirts | T-shirts]?** (`usualSizeAsk`: the item's own brand and type; the brand alone when the type isn't known), and the size pills come right under it. A tap marks the size and shows its published values directly under the pills. The chest finder (below) comes after that, folded. The question is the shopper's to answer: no size is chosen by it. **The full table** waits behind **View full size table** / **Hide full size table** (`aria-expanded`, `aria-controls`), closed at first, shown and hidden in place with nothing drawn again; the toggles, the sizes, the summary and the chest finder's fold stay in view without it. When the server's answer set sizes beside the garment, or gave one (`asHelper`), the guide is drawn with its table in view, no question and no finder, as that answer's chart. **Choosing a size** (`bodyFamily` in `assets/find-fit-item.js`). Where a chart publishes both, a **Regular | Tall** toggle sits beside in | cm and starts at Regular (`bodyView`). It goes by the published labels alone: only a label with the word "Tall" is a Tall size, and a chart with one kind only, or a label naming another cut (Short, Petite, Long, Big), is shown whole with no toggle. The pills, the table and the summary show only that view's sizes, in the guide's own order and words; every published size is in one view or the other. A row with no value for any size in the view is left out; a gap in some sizes stays "—". Changing the view keeps the size inspected as that view's own column (M, M Tall) and clears one it doesn't publish; changing the unit keeps both. Above each chart family's table, its sizes are pills, the one place to choose a size to inspect (`aria-pressed`); the column headings are plain labels. No size is chosen because of the garment they own; one is inspected only when the shopper picks it, or when the chest they gave falls in its published range alone (below). Until then the card says "Choose a size to inspect its measurements." The chosen size's heading (`aria-current`) and every cell of its column are tinted, bold and ruled down both sides. The column is scrolled into view inside the table's own scroller, clear of the sticky first column, and the page never moves. Each family keeps its own choice, and the choice stays with the item across redraws and unit switches. A short summary right under the pills, **Inspecting Size M**, says "Nike's guide lists these body measurements for Size M.", then gives any equivalent sizes the guide publishes ("Men's equivalent: M · Women's equivalent: L") and one line per measurement with that size's values in the unit shown ("Chest/Bust", "37.5–41 in"; a converted value says "(converted)"). It is inspection only, never called a recommendation, an estimate or a match. Blank cells are left out. A unit is added only after a plain number or range, never after a size name or a value that carries its own. Where the shopper's fit profile already holds a body measurement, the summary is followed by a note for each dimension (chest, waist, hip, height; the chest only until another is typed in the finder) that the guide publishes as a readable range for that size. The note says whether the measurement is within or outside the range, e.g. "Your saved waist measurement (33 in) is within this size's published body range." The measurement comes from the profile's top-level `measurements` with its `unit`, as Find Fit already read it (`FindFitReference.savedProfile`: no other request, never the device's storage, never a saved garment's measurements). The check uses only a published low-and-high range for that size, in the profile's own unit where the guide publishes it, else the other unit at exactly 1 in = 2.54 cm, with nothing rounded before the check and both ends inclusive. A single value (Carhartt), an open-ended or worded cell, a row without a unit, a converted cell, or a measurement that is missing or implausible says nothing. The note never recommends a size. **Know your chest measurement?** (`chestFinder`, `chestLookup` in `assets/find-fit-item.js`): a `<details>` under the sizes and the summary, folded at first even with a saved chest (the saved-chest note then says why a size is already inspected); open or folded stays with the item, and its box is never replaced while the shopper types or taps a size. For a family that publishes a readable chest range (a low and a high end) for at least one size, one number in the card's in | cm unit is checked as it is typed against the ranges of the sizes in view, with the same reading as the saved notes (`publishedRange`: both ends inclusive, 1 in = 2.54 cm, nothing rounded before the check; a single value, an open-ended, worded or unitless cell is never a range). It starts from the saved profile's chest when there is one, which the shopper can change for this chart only. One range alone holding it: that size is inspected, and it says "Your 39 in chest falls within Nike's published Size M range (37.5–41 in)." Several (41 in ends M and starts L): each is a button, none chosen. Between two ranges, below the first or above the last: said so, with the ranges. An entry that is empty, no number or not a plausible chest gives no size, and a size the finder had picked goes with it; a size the shopper picked stays until they give another chest. The check always uses the number and unit it was given in, so switching units never drifts or changes the answer; where the guide's own figures in the other unit are rounded past it, the answer is said in the unit it was given in. Typing never retires the result (`changesItem` in `assets/find-fit-manual.js`), and Enter submits nothing. It is not offered for single values (Carhartt). It is the shopper's chest against the guide's body chest ranges only: no waist, hip or height unless the saved notes say them, nothing saved, nothing sent, never a fit of the garment. The product's store page (the identity's **View on store**, `storeLink`: the validated product page, never a home page) moves into the Size Chart as the card's one primary action when a guide is drawn, so there is one store link per card. Choosing a size fires no `fynd:item-change`, asks the server nothing and never makes the item ready. The pills wrap onto as many lines as they need, so only the table scrolls sideways, inside its own box. On a phone a long row label wraps so a size's column fits beside it. The card ends there: it is information only, with no badge and no action of its own beyond its store page (no paste or hand-entry button, no footer). For a body-only item the Compare area is not shown at all; see **Two steps** below. The identity's **Change item** button (formerly "Edit") reopens the item's own search or link. A chart pasted onto the page still opens the paste box. The unit chosen stays with the item across redraws. It is information only: switching units fetches nothing, fires no `fynd:item-change`, sets no `source` and is never ready, so it can't reach the engine, a verdict, a score or an alternative. A body-only card has no product-page button and no extension step. (It replaced the old body-chest lookup form; `assets/body-chest-lookup.js` now only tells the result's tip whether the guide publishes ranges.) Every other card with a product page (except the held card above) has one primary **Open on [Site] ↗** (a new tab; the site is the product link's own host, without `www.`; never a shop's home page), "Then tap the Fynd icon in your browser toolbar on that page to try reading its size chart." under it unless the reason already said so, and a quiet "**Or enter the garment measurements manually**". With no product page, **Enter measurements manually** is the one button. The hand entry's own toggle shows only once it is open. Above Compare, only a pointer to the card. |

The kind of garment comes from Fynd's record or the product's name, is shown
with **Change**, and is asked only when neither says. Units come with the chart. When both halves are ready,
whether by Fynd or by the shopper's tick, the comparison runs without another
click. By hand, **Compare fit** is still the shopper's.

**Two steps: the garment first, then the item** (`stepsFor` and `builderFor` in
`assets/find-fit-manual.js`, `FindFitReference.usable` in
`assets/find-fit-reference.js`). Step 1 (`#ff-step-reference`, "A garment you
already own") is in view from the start, with every existing way to give the
garment: a saved fit-profile garment, the closet remembered on this device, the
garment search and wardrobe anchors, a product link, or measurements typed by
hand.

**Step 1's garment, once it is chosen** (`visitCard` and `saved` in
`assets/find-fit-reference.js`). It is one line, "Your garment: Nike Club ·
Size M", with **Change**. There is no checkmark, because choosing a garment
checks nothing. Change (`#ff-ref-manage`, `aria-expanded`) opens a panel
(`#ff-ref-panel`) holding everything else about it: what Fynd holds for it,
**Change garment or size**, **Set as default** (or "Your default garment"),
**Remove**, whether it is remembered on this device, kept for this visit or
compared once, and the closet itself (`#ff-closet`: its count, each garment one
click to use, Default, Needs update with its **Update**, Remove, **+ Add
another** or **Use a different garment** when full). The panel is closed by
default and stays as the shopper left it across redraws. It is closed again by
Change or Escape, with focus back on Change. A redraw puts focus back on the
control that had it (`data-fkey`). A garment newly kept from the search starts
with the panel closed. A saved closet garment that needs an update is never
hidden: the line says "1 saved garment needs an update" beside Change. An item is
marked only on the server's own answer (`validateItem`): its kind isn't compared, its
exact product has no size list, or its size isn't on that list. The sizes come from
the brand's product page for an item with a brand and code, else from Fynd's record
of exactly that link (`GET ?records=1`; an id kept with the link must be that
record's own). They once came from the wardrobe anchors (`?anchors=1`), which list
approved records only: with none approved, every saved Nike, Zara or Carhartt
garment was marked "Size M isn't listed for this garment any more", record id and
all. Items carrying that mark are asked about again, once a page
(`recheckMarked`). The mark goes only when the exact product and size are
confirmed, and nothing else about the item changes. When no
garment is in use (nothing chosen yet, or the default failed its check), the
closet stays in view above the search, with its note and Update. A
signed-in shopper's saved garments get the same line and panel (the choice
between them, each one's Change on the fit profile, Add another), with one
status under the line only when the chosen one can't be compared yet. Step 2 (`#ff-step-target`, "The item you're considering") and the Compare
area are hidden in `index.html` itself. **Next** (`#ff-next`, "Next: Pick the
item you're considering →", the card's one solid primary action, at the foot of
the step 1 card) opens step 2. Its
whole bar (`#ff-next-step`) is hidden in `index.html` too, and is shown, enabled,
only once the garment can be the reference (`FindFitReference.usable()`):
measurements taken from the actual garment (its chest and at least two more), or
an exact product, in the size on its label, that Fynd's own check (POST
`?check=1`) says it holds checked garment measurements for. With nothing chosen,
a product still loading or being checked, a size label alone, or anything else
Fynd can't use, the bar stays hidden, and it hides again when the garment is let
go or changed to one Fynd can't use, and whenever step 2 is open. For a garment
kept that can't be the reference yet, step 1 itself says what is still needed
(`#ff-ref-need`, the same words as `#ff-next-note`): the chest, how many more
measurements, or that a size label alone isn't a measurement. A body-size guide
(Nike, Carhartt), a listing, or a product Fynd holds no checked measurements for
never opens step 2 on its own, and no body range is carried into the garment; the
shopper's own measurements of it do.

**Step 1's search** (`FyndSuggest.attach` with `casual` and `owned` in
`assets/find-fit-reference.js`) finds every product Fynd holds a record of, as
well as its catalogue and the checked records: "nike", "Nike Club", "FN3859",
"carhartt", "Carhartt Marquette" and "K121" find the Nike and Carhartt records,
by the same word matching as the item's search (every word the start of one of
the product's words; nothing approximate). Each match shows its name, then its
brand, category and line, with no chart kind or review status: what Fynd holds
of the garment's own measurements (verified, published but unverified, a
body-size chart only, or none) is said once it is picked. `GET ?records=1`
carries each record's own `sizes` and its whole body-size guide as `body-guide.js` `toChart`
validates and shapes it (`guide`, or null). A record picked from the list is
checked by its id as well as its link (`recordId`, used only when the link is
exactly that record's own: `chart.recordById`, as `?chart=` does), so FN3859,
whose link names no style code, is checked against its own record.

**The step 1 card, a product picked** (`drawPick`, `productHeader`,
and `bodyGuideBox` in `assets/find-fit-reference.js`). A product
picked folds the search away behind a **product header**: a 64 × 64 photo (only
the `imageUrl` Fynd's list or records already hold, an https address; nothing is
fetched or looked up for it), or an inline outline of its kind (hoodie,
sweatshirt or T-shirt) when there is none or it fails to load; its name; its
brand and style code; and **Change**, which lets the product go — its photo,
size, guide, column mark and Fynd's check of it — and brings the empty search
back. Then **"Which size is on its label?"**: the product's own sizes as pills,
only those the fit profile can keep (with none listed, its label sizes). A record
with a body-size guide and no garment measurements (readiness `none`) shows that
guide right under the pills, with no accordion: its title, "Body measurements —
the body each size fits, not the garment's own measurements.", its source and
the date it was copied, and a table with its rows down the side (size
equivalents included) and its sizes across, every value as stored ("—" where
empty), scrolling sideways in its own box with the row names held in view. Only
a guide that publishes both units has an **in | cm** filter, which shows that
unit's own rows (never a conversion); it starts on the first unit the guide
publishes. No guide, no table. A size chosen — by its pill, or by its column's
heading in the guide (a button for each size the product is sold in) — marks
its whole column, heading included, and scrolls that column into view inside the
guide's own box (at once where motion is reduced; the page never moves). The mark
survives a unit switch. Choosing a size fills only the size on its label: it
keeps nothing.

**Search and pick only (no measurement forms).** Find Fit asks for no
measurement in either step. Step 1 has no hand-entry link or area
(`#ffr-manual-link`, `#ffr-manual-area`, `#ffr-manual`), no cm | in choice
(`#ff-units-strip`, `#ffr-unit`), no flat-lay cue (`measureCue`), no chest,
length, sleeve or shoulder fields, no sleeve-construction choice, no brand,
product and fit fold, and no "sizes struck through" warning: a product's sizes
that the fit profile can't keep are simply not offered. Step 2 has no hand-entry
form (`#ff-manual`), no measurement difference preview (`#ffp`), and no
"measure more" request after a result (`#ff-measure-more`); the item card
offers none of them (`byHandButton` draws nothing where the page has no such
form). Step 2's one paste box, Paste Size Chart (`#ffi-chart-paste`), is
back: shut until **Use this item anyway** or a card whose page couldn't be
read opens it (`pasteLine`), the chart pasted there the shopper's own and
never verified. All of these still exist in the code paths that use
them elsewhere: the fit profile page, the extension, the backend, the schema and
the engine are unchanged. Step 1 shows only **Search a garment you own**, the
product found (photo or outline, name, brand, style code, Change), its size
pills (with none listed, the label sizes the fit profile keeps), its body-size
guide with the chosen size's column marked, and **Use this garment**, the one
primary button. Its kind is asked (`#ffr-type-field`) only for a product
picked that doesn't say what it is.

**Use this garment** (`useGarment`) acts only on a product picked. It waits for
Fynd's check of that exact product (POST `?check=1`; a one-click pick or a kept
garment opened again asks afresh, with its record id): while it is pending, Use
says so and keeps nothing. Then, with the size on its label chosen, two states
are kept apart:

- the check says `checked` (Fynd holds approved finished-garment measurements
  of this exact product): kept through `apply` and `commit` as before, a
  reference garment (`usable()` ok, `checked-product`), compared garment to
  garment (`compare=1`);
- anything else, whether a record not reviewed, a body-size chart only, or a
  link or listing Fynd holds no record of: kept by its label alone
  (`keepLabel`): the exact product's link, its record id where Fynd's list gave
  one, its brand, kind, size and sizing line. It never holds a measurement and
  never goes through `apply`'s measured-garment checks. This is its own state,
  `FindFitReference.labelReference()` (`record` says whether the server's check
  answered it as one of Fynd's records). `usable()` is unchanged and never ok
  for it.

Either way Use is the shopper's word that this is their garment
(`canAdvanceToStep2`), not a promise of a size (`canCompare` is the server's
answer in step 2). Step 2 opens at once (`fynd:reference-use`, heard by
`assets/find-fit-manual.js`), the item search (**Search Fynd's catalog**) is
focused, and **Comparing against: [brand] [product] · Size [X]** is
shown above it with the garment's kind as a pill (**Hoodie**), and **Change**
back to step 1 (the garment and the item stay as they were). Step 1's one-line
summary ("Your garment: …") carries the same pill. Under the search's label, a
muted hint names the best match for that kind ("Best match: another hoodie or
sweatshirt. Search by brand, product name, or style code — or paste a product link." or "…another T-shirt…"), and the
page's lead follows it too ("Compare a new hoodie or sweatshirt with one you
already own.", "Compare a new T-shirt with one you already own."). With no
garment of a known kind, both stay neutral ("Compare an item with one you
already own."). All of them are drawn from `FindFitReference.choice()` on every
`progress()` (`drawAgainst`, `drawTypeCopy` in `assets/find-fit-manual.js`),
which `fynd:reference-change` already triggers, so none can go stale. Choosing a size keeps nothing until Use is pressed. Nothing from a
body-size chart is ever copied into a garment measurement.

**Step 2's answer.** Only the server says a size, and only from its own `OK`
decision:

- A reference garment set beside an item that can be compared
  (`automatic`, or `assisted` and ticked) is compared garment to garment
  (`compare=1`). **"Recommended size: [size]"** is drawn only when the
  decision is `OK` and `resultType` is `garment-comparison`. Where both sides
  are approved records it is headed **"Verified Fit Match"** and reads
  **"Verified Recommended Size: [size]"**, with "Based on verified garment
  measurements" (`basisOf`). `FitCompare.showAnswer` itself draws no other
  result type.
- A label, set beside an item that is one of Fynd's records, asks
  `POST ?product=<item>&estimate=1` with the garment kept and the owned record's
  id, drawn by its own renderer (`FitCompare.showEstimate`, never the
  comparison renderer). **"Estimated size: [size]"** is shown only when the
  estimate was eligible, its decision is `OK`, its `resultType` is
  `body-estimate` and its recommendation leads with that size, labelled
  **"Estimated from [brand] Size [X] body-size chart"**, with its (low)
  confidence and the body-chest range used. Only body chest is used.
- While either record still lacks its approval, the same answer may carry a
  **preliminary estimate** (see "A preliminary estimate from unchecked store
  charts" below), drawn by its own renderer (`FitCompare.showPreliminary`):
  **"Best Chart Match"** over **"Size [size]"**, the largest type on the card, then one
  sentence saying what the charts show and one badge, **"Official Brand Size Guides"**.
  From two body charts the sentence gives the two published ranges ("The published
  body-chest ranges overlap: Nike Size M is 37.5–41 in, and UNIQLO Size M is 37¾–41 in.");
  from two garment charts, the measurements compared ("UNIQLO Size L is the closest chart
  match to your saved UNIQLO Size M across chest, length, and sleeve measurements.").
  Brands, sizes, values and units are the server's own, and only the spacing and dash are
  set for reading. An overlap is claimed only when the server places the middle of the owned
  range inside the size's; with a brand that gives one value per size the sentence says the
  sizes "are close". When a fit the shopper saved as theirs moved the size off that range (the
  server sends no `fit-goal-assumed`), the label is **"Chart Match for the Fit You Like"** and
  the sentence says it isn't the nearest range. If a part is missing, the range falls
  elsewhere, or a size ranked closer was passed over, the server's summary stands instead. That these are body charts, not
  garments, and predict no fit is said in **Details & limitations**. The
  figures are headed "Your size's body chart" and "This size's body chart".
- Anything else shows no size and no closest size: one headline, "No automatic
  size match yet" (the item's **View on store** stays in its header, so the
  result doesn't repeat it). This covers a decision of
  `INSUFFICIENT_DATA` or `NO_MATCH`, unapproved records whose charts can't give a
  preliminary estimate either (said in a second sentence, `.ff-unavailable-detail`), no
  chart range for the size, a wrong line or family, a label set beside an item
  that isn't one of Fynd's records, and a reference garment set beside an item
  that can't be compared (`unavailable`, `body-only`, `incomplete`).
- A label set beside a garment chart the shopper brought (pasted, or the
  extension's `#fynd-chart=…`, ticked or not) asks nothing of the server: no
  comparison and no estimate, because the chart can only be set beside the
  garment's own measurements and step 1 asks for none. Its second sentence
  (`whyNoSize`, `LABEL_ONLY_CHART`) names the two ways a measured garment
  reaches Find Fit: the Fynd extension's **Use in Find Fit**, or the garment
  saved with its measurements on the fit profile (only the fit profile, when the
  garment in use is a saved one). Tests: `test-chart-import-browser`, journeys
  A and D1.

With `approvals.json` empty, no label gets a verified size today: each gets a
preliminary estimate, or that line.

Under that line, one plain sentence says why, once (`whyNoSize` in
`assets/find-fit-manual.js`, drawn as `.ff-unavailable-why`). It is taken only
from the server's own answer (its decision and reasons, or why it wouldn't
estimate) and from what the item is: a record not yet checked by Fynd, a
body-size chart only, or no chart. Each genuine reason has its own sentence:
both charts unchecked, "We haven't checked the published size charts for both
garments yet, so we won't guess your size. You can inspect the published
measurements below."; a `NO_MATCH` decision, "None of this item's sizes meets the
current fit criteria."; a garment comparison's `INSUFFICIENT_DATA`, "These
garments don't share enough measurements taken the same way for a reliable size
recommendation." A failed request or an unavailable sizing service is never
drawn as one of these: it keeps its own error ("The comparison didn't go
through", "The size check didn't go through"). The item's card, its chart and
the page's footer don't repeat the reason.

A saved garment that publishes only its finished-garment chart, set beside a
body-size chart (Zara 00761810 and Nike FN3859), is headed "Find Your Nike Size" in place of "No automatic size match yet",
with one explanation in place of the unchecked line and the server's
`body-vs-garment` message: "Nike publishes body measurements, while your saved
Zara chart describes the finished garment. They cannot be compared directly."
(`chartsDiffer`). Where the guide has the chest finder, one more line points to it
by the words of the disclosure it is folded under: "Open “Know your chest
measurement?” below to check where your measurement falls in Nike's published
body-size ranges." It is never called a recommendation, a match or a fit. It is
drawn only for that reason code, with the server's own `reference` and `target`
charts of those kinds. Every other reason, the same two kinds the other way round
included, is headed and said as before.

Beneath the reason there may be one tip on reading the item's own chart by hand
(`TIPS` in `assets/find-fit-manual.js`, `.ff-unavailable-tip`), chosen only from
what the chart is and publishes (`FindFitItem.chartUse`): how to measure your
chest, for a body-size chart with readable chest ranges ("Measure around the fullest
part of your chest, then find the Nike size range that includes your measurement.",
which never repeats the reason above it); comparing it with a
garment of your own measured the same way, for a finished-garment chart in a
known unit whose every published measurement states its method. Single chest
values, no chest, an unstated method or an unknown unit get no tip, and neither
does a result where the server compared the two garments' own measurements. The
tip changes nothing in the server's answer or reason.

An OK garment comparison shows **Recommended size: [size]**, one short sentence
naming the garment it was set beside, and, in view, the signed difference of
each of chest, length, shoulders and sleeves that the engine compared for that
size (`.ff-diffs`, its own figures: that size minus your garment). The rest of
the calculation stays under "How Fynd calculated this". An OK body estimate is
labelled **Estimate** above **Estimated size: [size]**, with the source brand and
size, the exact body chest range used and its low confidence.

**Step 2's layout.** The garment owned is named once, by **Comparing against**
with its **Change**. The page then reads, in its own DOM order (not CSS `order`),
so the screen, the keyboard and a screen reader agree:

1. the item's one header (`#ffi-head`): its photo or outline, brand, name, kind
   and style code, where its numbers come from in plain words ("Published by
   UNIQLO", "Measurements checked by Fynd"), **View on store** (once per item,
   body-size guides included) and **Change item**. No checkmark: picking an
   item checks nothing;
2. the one result card (`#fit-result`, inside step 2), when there is a result;
3. the item's published chart and its details (`#ffi-found`).

The save offer and the purchase feedback (`#ff-after`) sit after the form,
because they hold fields and a form of their own.

Once the lookup has identified the product (any state but loading or a failed
lookup), the item search, the product-link box and the Verified Picks fold away
(`#ffi-link-box` hidden, so nothing in it can be tabbed to). **Change item**
opens them again with the item still shown; picking another product replaces it,
and **Cancel** (or Escape) closes the search and returns focus to Change item.
The inert size labels that used to sit above the tables are gone: the chart
lists the sizes, and the body-size guide's own size pills choose the column to
inspect.

A record Fynd holds that no one has checked yet is never compared, but its
published charts are shown at once, folded only on request. They are drawn by
`SizeChart.render` with `shopper: true`. Every size, value, unit, column label
and stated method appears exactly as published. Each table has one heading
("Finished-garment measurements", "Body-size chart") and one compact line beside
it: "Published by UNIQLO · Not yet checked by Fynd · Inches", from the chart's
own brand, status and unit. What it measures is not repeated under the heading;
the table's caption keeps it for assistive technology. The stated methods sit
behind **How these measurements are taken**, word for word. A finished-garment
table and a body-size table are never one table: with both, the garment's is in
view and the body's waits behind **Show body-size chart**; a body chart alone is
shown as it is. Provenance stays under **Source details**. No difference, verdict or size is
ever worked out from it, and no catalogue state ("pending review", "unverified")
is shown. When the result gives no size, the item's own chart opens by itself
(`FindFitItem.showChart`). When the server's OK estimate gives one, exactly
that size is marked on the item's published sizes. An OK garment comparison
leaves the item's figures folded, because the result carries the comparison's
own figures, and so does a preliminary answer that set a size beside the garment:
the whole chart then waits behind **View full [brand] size chart**.
A garment let go, or changed to one Fynd can't use, closes step 2 again and drops
its result; the item stays. Nothing in step 2 is taken in or compared while it is
closed (a link pasted on the page, the extension's chart, an automatic compare,
the form's submit). This only decides when step 2 opens: whether the two garments
share three compatible measurements is still the size engine's decision on the
server.

In step 2 the Compare area (`.ff-action`: its progress, Compare sizes and its
note) is shown only for an item that can be compared: `automatic` (a checked
record), `assisted` (a garment chart Fynd read or the shopper imported, even
before its tick or its kind), or `manual` once the typed item passes
`FitCandidate.readCandidate` with a chest. With no item, while a link is looked
up, and for `body-only`, `unavailable`, `incomplete`, `error` or an empty or
invalid hand entry it stays hidden. Shown is not ready: Compare sizes stays
unavailable until `itemState()` and the garment say so. Once something is typed
by hand, the item form says the first thing it still needs (`#ffc-next`, polite
live region, e.g. "To compare sizes, enter the item's chest width — every
comparison needs it."). For a hand-entered item Compare sizes is offered only
with at least three valid measurements, chest among them (`MIN_MEASURED`, the
`few` item state), and the line and note say how many more are needed; nothing is
sent on a press or Enter until the item is ready. While a step is hidden, the
cm | in choice is never left inside its form (`syncStrip`).

**The result** leads with the recommended size, then why, then each measurement
beside the garment's, then the caveats and sources. Every size's signed
differences are folded beneath. A size appears only when the server's decision
is OK, and the sources say where each side's numbers came from.

**Saving the garment** (`assets/find-fit-save.js`): after a comparison, a garment
from this visit may be saved to the fit profile, only on the shopper's explicit
yes. Saving makes it the reference, so an item found by its link is compared
again against the saved garment by itself. That re-compare clears the save box
first, so the "Saved" confirmation (`#ff-save[data-state="saved"]`) is drawn
again beside its result, once (`justSaved`). The shopper always sees that the
save went through.

**Counting the work** (`assets/fit-metrics.js`, `api/_metrics.js`,
`scripts/fit-metrics-report.js`):

- **What is counted:** anonymous daily totals of named events from a fixed list,
  plus the shopper's distinct manual inputs and the seconds to a result.
- **What is never sent:** nothing identifying, and no product, size or link.
  Nothing at all is sent under Do Not Track or Global Privacy Control.
- **The key metric:** manual inputs per successful comparison. Measured
  against `main` with the same tasks (`scripts/find-fit-walkthrough.js`;
  screenshots and tables in [`docs/find-fit-redesign/`](docs/find-fit-redesign/README.md)):
  - a returning shopper goes from 9 inputs to 2 (the link and the tick);
  - a first-time shopper goes from 15 to 7 (6 before the unit of hand-taken
    measurements was asked rather than assumed);
  - the page opens with 4 controls instead of 26.

  The 2-input flow is also asserted in `test-e2e`.

### A garment measured more than one way

Retailers measure the same dimension differently: Zara measures length from the
top of the shoulder and sleeves from the shoulder seam, as Fynd's form does;
UNIQLO measures both from the centre back of the neck. Those can't be converted,
so a garment measured only one way could never be compared with the other.

- **Alternates** (`assets/fit-profile-schema.js` `ALTERNATE_MEASURES`, profile
  version 7): a saved or this-visit garment may also keep length from the centre
  back, sleeve from the centre back, and shoulders at the broadest point — one of
  each, in its measurements' unit, each held to its own method's range. The
  garment's own measurements and methods are untouched; a version 6 profile
  upgrades with nothing changed.
- **Selection** (`api/_sizing/select-measurements.js`): before every comparison
  (Find Fit, saved garments, the extension, Search listings), the saved
  measurement taken exactly the way the product's chart measures is handed to the
  engine — the alternate where the chart uses its method, the garment's own
  otherwise. Nothing is converted or estimated, and the decision and the
  comparison read the same selected measurements. With no alternates the
  profile passes through unchanged. The engine is unchanged; the decision's
  range check now reads each value's range by the method it was taken by.
- **Asked for only when it helps:** when a comparison stops at "too few in
  common", the answer carries `measurementRequest` — only the dimensions the
  chart measures by an alternate method, and only if they would meet the
  engine's own rule (three, the chest among them). Find Fit and the extension
  show each with how to measure it, save it (`POST /api/fit-profile
  { action: "alternates" }` for a saved garment, or this visit's garment), and
  compare again; the answer then says which were used (`alternatesUsed`).
- Re-saving the same garment from a page that never showed them keeps them; a
  new unit or a different garment drops them.

### Find Fit: a size chart the shopper pastes

**Paste Size Chart** is the way in for any shop. The landing screen doesn't
link to it: the shopper copies the size chart from the product page and pastes
it into its own box in step 2 (`#ffi-chart-paste`). The box opens from **Use
this item anyway** or the paste line of a card whose page couldn't be read.
It is never offered on a held record's card or a body-size guide. A chart
pasted anywhere else on the page is not read. It is read at once on paste
(**Compare pasted chart** reads the box again after an edit). Its name is the
item's as the shopper gave it: the words they named it by, or the link they
gave or picked, whose name and brand stay. Otherwise it is "Your pasted size
chart".

*How it is read.* `assets/chart-paste.js` (UMD, tested in node):

- **The table.** The clipboard's own table (`text/html`, parsed by the
  browser's `DOMParser`, never run or fetched; merged cells repeated) where
  there is one, else the plain text: tab-separated (what a browser copies from
  a table), `|` columns, or columns two spaces apart. One-cell lines are words
  around the table, read as its own caption. Words aimed at software count for
  nothing (`chart-reading.js` `aimedAtSoftware`). A paste is bounded (20,000
  characters, 80 lines, a chart's columns).
- **The labelling** is the shared one (`assets/sizing-tables.js`
  `labelTable`), from the pasted words only. A garment chart needs its words
  to say so; a body chart stays a body chart; anything else is "not stated".
- **The unit** is the chart's own: its words, or a unit written in every
  value ("54 cm"). Only where the chart gives none does the shopper's choice
  (`#ffi-chart-unit`, "Unit: as the chart says" by default) count, as in hand
  entry. A choice at odds with the chart's own unit is refused and said, never
  chosen between. A chart in both units isn't narrowed by a choice.
- `toAnswer` turns it into the same chart answer a link lookup gives, with
  `from: 'shopper-paste'`, `not-verified`, `comparable: false`. Find Fit's item
  card reads it with `fromAnswer`, exactly as for a link or the extension.

*What happens.* A body chart is set apart (body-only, never compared). A chart
that doesn't say what it measures, the unit, a method for any measurement, or
the chest is set out as "Fynd read the chart you pasted, but can't compare it
reliably:", with one line per problem. A method comes only from the chart's own
headings and caption (`chart-reading.js` `methodSaid`); it is never guessed. A
chart whose own words say it is the garment's, in a stated unit, with a chest,
but not how each column is measured, asks the shopper instead (see *how an
imported chart is measured*, below).
Prose, or anything that isn't a size table, is said so beside the box, and
nothing changes. A garment chart with everything stated is compared at once:
the shopper supplied it, as with hand entry, so there is no "These match the
size chart" tick. The only question asked is the kind of garment, which a
pasted table doesn't give. The card says **Shopper-imported chart — pasted by
you, not verified by Fynd** and shows every value as pasted.

*What is sent.* The existing `POST /api/size-recommendation?compare=1&candidate=1`
with the whole chart, each value with provenance `source: 'shopper'` and its
column heading. The server reads it with `FitCandidate.readChart`, and
`engine.candidateRecord`, `engine.compare()` and `decision.decide()` decide, as
for hand entry: shopper-entered, never verified, its reliability held to
medium. A seam-measured sleeve or shoulder on a chart of unknown construction
is not compared. The engine, its weights, the records, approvals and the W1/W2
rules are unchanged. The pasted chart is kept only for the visit, in this tab's
sessionStorage (`fynd:find-fit:item`, below), and nothing is sent anywhere but
the comparison.

*The tick path* is unchanged: it stays for charts read from a product page (the
extension's handover, the server's own reading). A Fynd record nobody has
approved is never compared, by any path.

Tests: `test-chart-paste` (the reader, labelling, unit rules, and the real
handler: compared as shopper-entered; body and unstated charts refused;
`fynd-record` still `409`) and `test-chart-import-browser` (Chromium against the
real handler: the box step 2's and shut until opened; a chart pasted outside
it never taken in; a link Fynd can't read, its card's paste line, the pasted
chart compared by the engine as `your-candidate` to an OK, never verified;
held cards with no paste; the extension's chart labelled, compared only after
the tick). `test-find-fit-search-browser` covers Use this item anyway: the
name, brand only when exact, "Named by you", body-only and unlabelled pastes
ineligible, nothing stored, and a listing's name kept through a failed lookup.
All run on invented fixture charts. None is real retailer verification.

Not built yet: carrying a pasted chart that can't be compared into the hand-entry
form with its values filled in; reading a chart pasted as an image or a PDF;
a chart whose sizes are in more than one column (EU and US side by side) is read
by its first size column only, as everywhere else.

### Find Fit: how an imported chart is measured, said by the shopper

Most retailer charts head their columns "Chest", "Length", "Sleeve" and say
nowhere how each is taken. Fynd never guesses a method, so such a chart used to
stop at "can't be read reliably". Now, for a chart the shopper brought (pasted,
or sent by the extension) whose **own words** say it measures the finished
garment, in a stated unit, with a chest column, the item card asks.

*What is asked.* `find-fit-item.js` `fromAnswer` lists each column whose method
the chart doesn't state (`methodsAsk`), and `methodRows` shows one choice per
column: "How is “Chest” measured?". The options are the registry's methods for
that measurement (`FitCandidate.METHODS`) and **The guide doesn't say**. None is
chosen for the shopper: every row starts at "Choose…", and only their own
earlier answers are shown again (Change). The card asks them to choose what the
retailer's chart or its how-to-measure guide says, and links the product page.
**Use these** reads the chart again with the answers (`applyMethods`). Nothing
is compared until then (`methodsWanted`: no result is drawn while it waits).

*The rules that stay.* A body chart is never asked about, and no answer makes
it the garment's. Neither is a chart that only text near the table calls the
garment's (`nearbyOnly(c, { methods: false })`), nor generic headings with no
words at all (`kindOf` gives not-stated, and the card says so). A method
stated only near the table isn't the chart's own (`FyndPayload.ownMethods`): it
is asked, never taken. **The guide doesn't say** sends that column as
`not-stated`, which the engine never compares. A chest left unsaid stops the
chart, because every comparison needs one. Everything after is unchanged: at
least three measurements taken alike, the chest among them; seam measurements
not compared without the product's own construction; units; plausible ranges.
The chart is still shopper-entered and never verified, its reliability held at
medium by the engine.

*What is said.* On the card, and with every answer about that chart (OK, no
match, too few), the result says: **Measurement methods selected by you from
the retailer's information. Not independently verified by Fynd.**
(`FindFitItem.methodsBy`, `fit-compare.js` `data-basis="shopper-methods"`).
Nothing is saved on the server: the answers are the item's, for the visit.

*Plausible ranges.* `FitCandidate.rangeFor` now also checks a length or sleeve
from the centre back and shoulders at their broadest, against the Fit Profile's
own ranges for a garment measured that way (`FitProfileSchema.methodRange`, by
sleeve length; inch and centimetre bounds agree). A value outside is refused.
Every finished-garment value in Fynd's records stays accepted
(`test-find-fit-manual`). A hoodie or sweatshirt with short sleeves falls
outside the long-sleeve range, as it already did for the form's own method.

*From the extension.* Send to Find Fit sends such a chart with the product
(`confirmableInFindFit`), and says the shopper will be asked. On the chart
list, before Use chart, the one chart Find Fit could take goes with the product
only when exactly one could. With more than one, none is chosen: the product
goes alone, `chartAbsent: 'several-charts'`, and both the panel and Find Fit
say to pick one. An extension older than this site, or a site older than this
extension, reads `several-charts` as an unreadable payload.

*Kept for the visit, and the fit profile and back.* The item (its product, the
chart it brought, the shopper's method answers, its kind and its tick) is kept
in this tab's sessionStorage (`fynd:find-fit:item`, `remember`/`restore`), and
whether step 2 was open (`fynd:find-fit:step`). Back to Find Fit (a reload)
restores it without a new lookup or import, and step 2 opens again once the
garment can open it. Only states the shopper brought or looked up are kept,
never Fynd's checked record (`automatic`), which is looked up again. Back to an
already open Find Fit tab, the account and the fit profile are read again
(`find-fit-reference.js`, on `visibilitychange`). A saved garment's comparison
key includes its measurements and alternates, so measurements saved meanwhile
are compared, never the last answer reused. An item that arrives while step 1
isn't done (the extension, or a restore) is said in step 1
(`#ff-item-waiting`).

*What a recommendation needs (honest limits).* With `approvals.json` empty, a
garment kept by its label alone never gets a size against an outside chart:
the result says what such a chart needs, never an estimate. A garment saved on
the **fit profile page** with only its four seam-based measurements shares **at
most two** with an imported chart (chest and length), because seam measurements
aren't compared there. The result names what would help, from the server's own
`measurementRequest`, and where to add it: the card's **Measured another way**
(length or sleeve from the centre back, shoulders at the broadest point), or the
Fynd extension. With one of those matching how the chart measures, a signed-in
shopper's saved garment can share three, chest among them, and the engine
decides. Checked against the engine: each of the three alone gives three alike
when the chart measures it that way; a length measured another way than the
chart's, a seam sleeve on the chart, or a chest the chart doesn't explain gives
too few.

Tests: `test-extension` (`confirmableInFindFit`, `ownMethods`, `several-charts`),
`test-find-fit-manual` (the stricter ranges at every boundary, both units, real
records kept), `test-extension-browser` (a chart with unstated methods sent
before step 1: the waiting notice, rows with nothing chosen, nothing compared
before the answers and the tick, "The guide doesn't say" leaving the sleeve
out (too few, no size), the answers giving size M with the note; the chart list
sending its one eligible chart and never choosing between two), and
`test-e2e` (real accounts: a pasted chart's methods answered, a garment kept by
its label, the fit profile page saved and Back to Find Fit, the item and
answers restored, step 2 reopened, the saved measurements compared (too few,
named); then from another tab the sleeve from the centre back added on the fit
profile page's own form, the tab shown again, and size M; the sleeve updated
there, compared again on the new number; the item's sleeve answered as from the
shoulder seam, too few. Headless Chromium doesn't hide tabs, so the test
dispatches the visibility change itself. The card itself: none, one and all
three saved and kept across a reload, a value out of range and one without the
garment's own measurements refused, emptied and cleared, another saved garment
untouched. Also: generic headings and body charts never made comparable). All run on invented fixtures.
None is real retailer verification.

Not built yet: a link from Find Fit's result straight to the card's Measured
another way; converting those values when the card's unit is switched (as for
its other measurements, none are converted); reading a how-to-measure diagram
or image; telling the shopper which retailer words would settle a method.

### Find Fit: the item entered by hand

This is the fallback, behind "Can't use a link? Enter the measurements
yourself". Its kind and the cm/in choice appear only while it is open, and
neither is chosen for the shopper: until they are, Compare fit says what is
missing and sends nothing. The unit choice sits inside whichever hand-entry form
is open (this one, or your garment's measurements) and applies to both. The
brand and product name are folded away as optional.

**Find Fit** (`index.html`, `assets/find-fit-manual.js`) compares a garment the
shopper owns with one size of any item they are considering, without Fynd's
catalogue. It is laid out desktop first: on top, **What are you shopping for?**
(Hoodie or Sweatshirt — the types Fynd compares today; the type decides which
measurements are asked for and is the garment form's default) and one cm/in
choice for both garments; beneath, two balanced columns. **01 · A garment you
own** (`assets/find-fit-reference.js`: saved on the fit profile, or described for
this visit, its measurements laid flat in rows that say how the form measures
each; **Find your garment** and **Popular Wardrobe Anchors** still offer products
Fynd holds checked records for). **02 · The item you're considering**: brand and
product name (optional), the size being considered, and whichever of chest width,
shoulder width, body length and sleeve length its **finished-garment** measurement
chart gives — never a body-size chart — each with how the chart measures it,
chosen beside it from the canonical methods (`api/_sizing/methods.js`) or "The
chart doesn't say", which is never compared. Short explanations sit behind small
information buttons (`.ff-info`): opened by click, tap, Enter or Space, closed by
the same, Escape or a click elsewhere, never on hover alone; each field points at
its explanation, so a screen reader hears it either way. One wide **Compare fit**
beneath both columns looks unavailable (`aria-disabled`) and says what is missing
until both garments are there; pressed anyway, it says each problem beside its
field and sends nothing. A garment typed in but not yet kept is kept first by its
own form's checks. While a comparison runs the button is busy and can't send twice;
the result appears beneath the forms, as wide as them.
One reader, `assets/fit-candidate.js`, checks the item on the page and again on
the server: numbers above zero, a method for every value, and — where the method
is the reference form's own — the form's own plausible range (twice it for a chest
all the way around); a blank stays missing, and nothing the client sends beyond
the item's own fields is read. Switching the unit converts every value in both
forms once from what was typed (cm to a tenth, inches to a hundredth), so
switching back and forth never drifts; a kept garment opened again in the other
unit is shown converted from its own value, which it keeps until saved again. **Compare fit** sends both
(`POST /api/size-recommendation?compare=1&candidate=1`; the garment in the body,
or the signed-in shopper's saved one), and the engine sets the item beside the
garment by the existing rules: only compatible methods, at least three of four
measurements with the chest, the same weights and tolerances. The item is
`shopper-entered` — assigned by the server, never verified: compared, its
reliability held to medium as a home-measured reference's is, and said to be the
shopper's own numbers. The server's decision alone decides what is shown: a size
only when `OK`; when `NO_MATCH`, that the one size entered doesn't meet the
comparison criteria (never "the closest"); and for `INSUFFICIENT_DATA` why,
measurement by measurement. Nothing is saved unless the shopper chooses to save
their garment afterwards.

### Find Fit: a link's product preview, the same in both steps

**Product identity and sizing evidence are separate.** A product link pasted in
step 1 (the garment owned) or step 2 (the item) shows a product card at once,
whatever its chart turns out to be. One module, `assets/product-preview.js`
(UMD, also required by `api/_sizing/chart.js`), builds it the same way for both:

- **At once, from the address alone** (`fromUrl`): a title read from the path
  (numeric ids, long letter-and-digit codes, file extensions, markets, query and
  fragment dropped; `Product from <host>` when the path names nothing), the
  file endings of script pages as well as documents (`.do`, `.action`, `.jsp`,
  `.jsf`, `.cgi`…), and any path part made only of words naming a kind of page
  (`product`, `item`, `p`, `browse`, `productpage`, `detail`…). Until
  2026-12-29 a real Gap link, `/browse/product.do?pid=…`, was shown as
  "Product Do". It is now "Product from gap.com", with Gap as the shop and the
  link kept. A generic word beside a real one stays ("browse-hoodie" → "Browse
  Hoodie"). The
  retailer from Fynd's store list (`assets/brand-stores.js`) else the host, and
  **no brand** — a retailer is not the product's brand. Server-side, the only
  brand a bare address gets is from the explicit single-brand host mapping the
  sizing records already trust (`schema.js` `OFFICIAL_HOSTS`, e.g.
  `www.nike.com` → Nike).
- **Enriched only where page-access.js permits reading the page**
  (`fromHtml`): JSON-LD `Product` (single, arrays, `@graph`, several blocks,
  malformed skipped), Open Graph, `product:brand`, `twitter:*`, `<title>` and the
  canonical link. Title: Product name → `og:title` → `twitter:title` →
  `<title>` → path. Brand: Product brand → `product:brand` → host mapping →
  `null`, never `og:site_name`. Retailer: `og:site_name` → store list → host.
  Image: Product image → `og:image` → `twitter:image`, https only; `data:`,
  `javascript:`, http and tracking pixels refused. Canonical: the page's own site
  only.
- **Step 2** reads the preview from the chart lookup's own response
  (`chart.preview` on every `GET ?chart=` answer): the page is fetched once, for
  both. **Step 1** asks `GET /api/size-recommendation?preview=<link>`
  (`chart.js previewFor`, rate-limited as `sizing:preview`), which never looks
  for a chart. It reuses `fetchPage`, so it gets the same permission, robots.txt,
  SSRF and redirect checks, and it answers from a chart lookup already cached for
  the address. Not permitted (every domain, as deployed: `DOMAINS` is empty),
  refused (403, 429), an error or unreachable: the address's preview, with
  nothing else tried. Response: `{ ok: true, preview: { title, brand|null,
  retailer, image|null, url, canonicalUrl|null, sourceDomain, previewSource:
  'og_jsonld'|'url_slug', sku|null, category|null, verified: false } }`, or
  `400 { ok: false }` for an address Fynd won't take. It is a mode of the
  existing function, not a new one (the 12-function cap).
- **On the page**, `FyndProductPreview.request` asks once per link for the life
  of the page. A failed request answers null and is not retried. An answer for
  another link is never merged into a card (Step 1 checks the link, Step 2's
  lookup its `ask` counter). The card says `From external link · Not verified`
  in both steps, with the title, the brand when known, `at <retailer> · <site>`,
  View on store, and a 48px photo or the garment's outline. It stays when the
  chart can't be read, beside Paste size chart and the extension.

A preview is never sizing evidence. Nothing in it is compared, it never
creates or approves a record, and step 1 keeps the brand with the garment
only as the server's check gives it. The preview's brand is display only.
No garment kind is read from a name only the preview gave. In step 2 the
kind is then the shopper's to choose (`kindOf` in `assets/find-fit-item.js`).
In step 1 it is chosen as for any link Fynd holds no record of.

Not built yet: real-retailer enrichment, because no domain is permitted, so
production previews are URL-derived. Previews in the extension.

### Sizing charts from a product link

A product's sizing chart is drawn by `assets/size-chart.js` (the Search page's
**View sizing chart** dialog and the product page). The result is headed by the product's brand and
name, with a **View product** link to its page (the server's canonical address,
without tracking parameters). In view: each chart, what it measures (body or
finished garment), its unit, and one line on where it is from — the product's
own chart, a retailer's size guide, or the brand's general guide. When there is
no chart, a short status and reason. Everything else — the server's notes, the
market, scope and verification status, every source link and the request trace —
is under **Source details**, closed by default.
No account or fit profile is needed: `GET /api/size-recommendation?chart=<link>`
reads no profile, and only the link travels. It is rate limited per client
(`sizing:chart`, 40 per ten minutes).

`api/_sizing/chart.js` is the one place a chart is worked out:

1. **The address.** http or https; no credentials; no port but the default; a
   host name, never an address literal, `localhost`, `.local`/`.internal` names or
   `metadata.google.internal`. The connection itself uses a DNS lookup that refuses
   any non-public address (private, loopback, link-local and cloud metadata,
   carrier-grade NAT, multicast, reserved, and their IPv6 forms), so a name can't
   be pointed somewhere private between a check and the request. Tracking
   parameters (`utm_*`, `gclid`, …) and fragments are dropped. On a brand's own
   site Fynd has records for (UNIQLO, Zara, Nike…), the path names the product,
   so every query parameter is dropped too: a pasted
   `…/products/E471808-000/00?colorDisplayCode=03&sizeDisplayCode=005&utm_…` is
   read as `…/products/E471808-000/00`. Other shops keep any non-tracking query,
   since some name the product there (`product.do?pid=…`).
2. **Fynd's own record of exactly that product**, when it holds the garment's
   own measurements, is used as it stands, and nothing is read: body chart and
   finished-garment chart kept apart, every value in the brand's words and units,
   its sources, and its own verification status. A record matches only:
   - on its brand's own site;
   - by its **whole** code in the link (`schema.codeIn`): K121 is not K1210,
     E475378 is not E4753780. Zara's code follows a "p" and H&M's carries a
     three-digit colour after it;
   - in its own market, when the link names one: a US record never answers for
     a UK page.

   A record that holds **only** the brand's body chart (Nike, Carhartt, H&M
   today) doesn't stop the search. Where the brand's site permits it, the page
   is still read for the garment's own measurements; if it has them, they lead and the record's body chart follows
   in place of the page's own. If not — or where the page isn't read — the
   record answers, saying the garment's own weren't found or weren't looked for.
3. **The product page**, only where `page-access.js` permits it (its terms
   reviewed and allowing it, and its robots.txt allowing the path — see
   *Which pages may be read*; no domain is permitted today), read once:
   redirects followed by hand (at most three),
   every new address checked again; HTML only; 3 MB after decompression (gzip,
   deflate and Brotli are asked for, since large shop pages are slow
   uncompressed). One 9-second budget covers the page **and** any guides it
   links to, so a lookup can't outlast the serverless function; the shop must
   start answering within 6 seconds of it. Its `<table>`s are read
   deterministically (no model): a table counts only with a size column and at
   least one measurement column (sideways tables are turned).
4. **The size guide it links to**, when the page has no finished-garment table:
   up to two links on the same site whose words or address say "size guide",
   "size chart", "sizing"… are read the same way. Their charts are labelled
   **the retailer's size guide linked from the product page — possibly a general
   chart, not this product's own**, with the guide's own link. When the page
   had a body table of its own, only the guide's garment tables join it (a
   general guide's body chart adds nothing).
5. **Labels only**: the sizes in the product's JSON-LD, when no table was found.
6. **An official fallback** (`api/_sizing/official-charts.js`), when the page
   couldn't be read or held no chart: a brand's **general** official chart for a
   category, used only for a product listed by its code under that chart. It is
   shown as `status: 'fallback'`, `scope: 'brand-general'`,
   `verification: 'official-general'`, with the chart's label, its official
   sources, and a note saying why the page wasn't used — never as the product's
   own chart or as read live. Only body charts may be fallbacks, so a fallback is
   never comparable with a garment. An unlisted product, another market or
   another shop gets no fallback: it stays unavailable, with the page's link.
   Cached like a failure (30 minutes), so a page that answers later is read.

   Each chart file (`api/_sizing/official-charts/*.json`) holds its brand,
   market, measurement type, unit, values as published, a label, the categories
   and lines it covers, its evidence (the official product pages it was copied
   from, each tied to a sizing record, with dates), its provenance, and the
   products it is known to apply to, each with how that is known. The loader
   refuses a chart whose values disagree with any of its evidence records, that
   isn't a body chart, whose label doesn't say "not garment measurements", or
   that lists a product outside its categories or off the brand's site.

   **The one chart so far:** UNIQLO's US men's and unisex tops Body Size chart
   (chest, inches, XXS–3XL). UNIQLO publishes it identically on the Sweat
   Pullover Hoodie (E475378), Sweatshirt (E475377) and SUPIMA Cotton T-Shirt
   (E455365) pages Fynd has records for. It is listed for **E471808, the Sweat
   Oversized Pullover Hoodie**, whose page doesn't answer Fynd's requests from
   the deployment. E471808 now has its own record with both its charts, so the
   general chart is no longer shown for it. A listed product whose record has no
   body chart gets it beside the record's own chart, labelled general, never in
   its place.

   A product listed under a chart may record where else its own measurements
   were looked for (`productSize.tried`, shown under Source details). The
   loader refuses anything else there: a listed product can hold no garment
   values. Fynd's own attempts to read E471808's Product Size tab (19 October
   2026) all failed:
   - the deployed server and GitHub's runners, as above: no answer, or every
     request reset;
   - Fynd's development environment: its network policy refuses
     `www.uniqlo.com` and `image.uniqlo.com`, and its web fetch could not
     resolve the host;
   - web search: the indexed copies of this page hold only the Size Guide's
     Body Size text (chest ranges), no Product Size table;
   - no official API: UNIQLO publishes none, and Fynd doesn't call its site's
     internal commerce backend.

   Its record's values came from the supplied transcription instead (above,
   "E471808's Product Size chart is in, pending review"), never from another
   product such as the Sweat Pullover Hoodie (E475378, a different, regular-fit
   product). For any other product, the way in is the same: open the page in a
   normal browser, open Size Guide → Product Size, and read it with the Fynd
   extension; then draft a record from what it read
   (`scripts/draft-sizing-record.js`, below). When Fynd's server can't read a
   page, the Size Guide says so and points to that route.

What a table measures — **body**, **finished garment** or **not stated** — and its
unit come only from the words around it ("in" as an ordinary word is not
inches), and only the words after the table before it: a "Body size" heading
over one table never speaks for the "Product size" table that follows (the
server's `tablesOf` and the extension's `collect.js` both stop there). In a
tabbed size guide (`role="tabpanel"`), the extension reads only the panel's own
words and the name of its tab (by `aria-labelledby` or the tab's
`aria-controls`): the tab list beside the panels names every tab, so it speaks
for none.

**Every chart says where it is from** (`origin`): `fynd-record`,
`product-page`, `linked-size-guide`, `official-general`, or, from the
extension, `browser-page` / `browser-size-guide`. Each also carries its own
`verification`. When one answer holds charts from different places, each table
says where it is from and whether it was checked, in place of one caveat for
all.

**When the garment's own measurements weren't found**, the answer says so
(`productSize`) with the date it looked:
- `not-retrieved`: the page couldn't be read;
- `not-found`: the page, and any guide it links to, had none;
- `not-in-browser`: the table the extension read wasn't the garment's.

The chart drawing says it first, above any body chart: "Product measurements of
this hoodie: none found on this product's page…". Nothing is estimated from a
body chart.

A garment claim must agree with the table's columns
(`assets/sizing-tables.js`, `kindOf`):

- How it was measured ("laid flat", "from the centre back", "body width",
  "garment measurements", UNIQLO's Product Size sentence "the actual
  measurements of the product") says it is the garment. UNIQLO's Body Size
  sentence ("body size measurements that correspond with a product's size")
  stays body.
- A bare label — **"Product size"**, "Item measurements" — is not enough alone:
  the table counts as the garment only when a column is the garment's own
  geometry (a length, a width, a sleeve, the shoulders, a hem, an inseam, a
  rise, a thigh). It must also have no column that could be the wearer's:
  bust, hips or seat count only when the column itself says width, flat or
  half.
- A garment claim with height or weight is **not stated**, however it's
  worded: a chart that mixes the two can't say which each value is. A stated
  garment table ("laid flat", "garment measurements") may measure a dress's bust
  or a pair of jeans' hip.

Each kind of garment keeps the columns its page publishes: a hoodie's chest,
length, shoulders and sleeve; jeans' waist, hip, rise, thigh, leg opening and
inseam; a dress's bust, waist and length. Nothing is forced into four columns.

**How each column was measured, as the page says it.** A garment table read
from a page keeps the method words its own headings carry ("Shoulder width (seam
to seam)" → "seam to seam"; "center back"; "armpit to armpit"; "HPS"). A table
that says it was measured "laid flat" gives that to its width columns (chest,
waist, hip, thigh, hem), marked as said of the whole table. These are shown "in
the page's words" and never mapped onto the engine's methods, so they can't
start a comparison. A body chart has none. A column some sizes leave empty is
named under the table ("Not published for every size"), its cells shown as —.

Values are kept exactly as written and nothing is converted; a missing value
stays missing, and a chest-only chart stays chest-only. A chart read this way is
**not verified** and never compared: reading is not checking. Only a verified
record's finished-garment chart is compared with a fit profile (step 2), by the
engine, measurement by measurement and only where both were measured the same
way.

**From a chart read to a record:** `scripts/draft-sizing-record.js` turns the
tables Fynd actually read into a draft record in the schema's shape. It reads
from:
- a product link (`--url`: the same lookup as Find Fit, so only from a machine
  the retailer answers);
- an extension chart (`--payload`: the `#fynd-chart=` value);
- a saved answer (`--chart`).

The draft keeps:
- the product's identity, link and market as read;
- every value as its text and its number ("23 ½" → 23.5, "30 ¾ - 33" →
  30.75–33);
- body and garment tables apart;
- the page's method words (`pageSays`).

`method` and `methodSource` are left empty for a person to set from the brand's
own words. Columns the schema has no dimension for yet (a waist, an inseam) are
kept under `review.unmapped`. The draft is always `unverified` with
`review.status: "pending"`, and its remaining schema problems are printed as the
reviewer's checklist. Nothing is written into `api/_sizing/records/`, and a draft
is never loaded: `records.js` loads only the files it names.

**The garment's own measurements come first.** Every answer lists its charts
finished-garment first, then not stated, then body — from Fynd's records and
from a page alike (on a page with more than four tables, the garment's are the
ones kept). A chart from Fynd's record also says how each column was measured
(`methods`, in the engine's words: "flat, armpit to armpit", "from the centre
back", "seam to seam", "around the body"), and the chart drawing shows it under
the table, so a flat width is never read as a circumference.

An **unavailable** answer names which of these happened, and the heading says
whether the page was read at all:

| What happened | `reason` | Heading |
|---|---|---|
| The shop never started answering | `no-answer` | We couldn't read the product page |
| It answered, but the page hadn't finished arriving | `slow-page` | We couldn't read the product page |
| Refused (401, 403, 429 — never worked around) or an error status | `refused`, `http-error` | We couldn't read the product page |
| Not HTML, too big, a bad redirect, unreachable, a private address | `not-html`, `too-large`, … | We couldn't read the product page |
| The page loaded; it links a size guide that couldn't be read | `guide-unreadable` | Page read — its size guide couldn't be |
| The page loaded; it is drawn by script and held no table | `needs-script` | Page read — no sizing chart found |
| The page loaded and held no table and no readable guide | `no-chart` | Page read — no sizing chart found |

A page that loaded is never reported as slow. When it loaded, what it said about
the product is still shown — its name and brand, and its fit and fabric where its
JSON-LD gives them (`material`, or an `additionalProperty` named fit, fabric or
composition) — marked as the page's words, with no measurements. Every answer
also carries `trace`: for each address asked, the address finally read, each
redirect, the status, content type, bytes, milliseconds, and how far it got
(`connect`, `body`, `done`). The page lists it under **What Fynd tried**, so a
failure on the live site can be read off the screen.

Each answer carries the product and brand (from the page's JSON-LD), the retailer
(its `og:site_name`, or host), the market (only when the address or the page's
`og:locale` names it), whether the chart is the product's own, published on its
page, or from its linked guide, its status, and a note built from those facts
alone. It never says how a product runs. Results are cached by address: six
hours for a chart, thirty minutes for a failure.

**The fit profile, separately.** A chart is not a recommendation. Only a chart
from a **verified** record with finished-garment measurements is compared with the
shopper's saved reference (signed in, `engine.compare`, as on Compare); a chart
read live can't be, because how each measurement was taken isn't known, and a
body chart can't be set beside a garment at all — Find Fit says which.

**What has and hasn't been tried against real pages.** The tests use invented
HTML in the shapes product pages and size guides take, and Fynd's own records;
the development environment had no outbound network, so this code has not yet
read a single live retailer page. Many shops draw their size guides with script
after the page loads, or refuse automated readers; for those the honest outcome
is "unavailable". Which shops publish usable HTML tables has to be established
against real pages before retailer-specific reading is added.

### The Fynd browser extension

`extension/` is a Manifest V3 Chrome extension. Fynd's toolbar button opens
the **Fit panel** beside the product page the shopper has open. Installation,
permissions, what is sent and the tests are in
[`extension/README.md`](extension/README.md).

The extension reads; Fynd's server compares. In short:

- **When it reads the page:** only after the shopper clicks Fynd's toolbar
  button on it (`activeTab`), or Fynd's on-page button on a UNIQLO product
  page. No retailer site is granted at install.
- **The on-page button on UNIQLO (optional, a prototype):**
  - **The permission:** `https://www.uniqlo.com/*` is the manifest's one
    `optional_host_permissions` entry. It's asked for only when the shopper
    presses **Add the button on UNIQLO** in the panel, which is offered beside
    a UNIQLO page Fynd has read.
  - **The button:** while the permission is granted, `background.js`
    registers `onpage.js` for that origin (`scripting.registerContentScripts`)
    and takes it away when the permission goes. The script reads nothing. On
    a page `FyndRetailers.match` takes for a UNIQLO product it shows one
    button, fixed in a corner, in a closed shadow root.
  - **A real click** sends the worker the page's address at that click. The
    worker checks Chrome's `sender` (this extension, a top frame, UNIQLO's
    origin) and that the address, and the tab's as Chrome has it now, are the
    same UNIQLO product. It never reads `sender.url`, which Chrome leaves at
    the address the document loaded at through UNIQLO's own `pushState`
    navigation. It calls `sidePanel.open({ tabId })` before anything is
    awaited, then keeps and announces the press, with its product code,
    exactly as for the toolbar. The panel reads, isolates by window and
    compares by itself under the same rules, and only while the tab still
    shows that product (`extension/README.md`, "UNIQLO's own navigation").
  - **Turning it off:** in the panel, or by removing the site access on
    `chrome://extensions`. The worker unregisters the script and tells every
    open tab, so pages already open take their button away without a reload.
    From then on it refuses any press. A page that missed being told asks
    again when it comes back into view.
  - **A click on a button left behind, reaching a worker Chrome has just
    restarted:** the panel has to open in the click, before Chrome can be
    asked whether Fynd is still allowed.
    - A worker that **knows** access was taken back refuses the press at
      once, without asking Chrome again.
    - A worker that doesn't know yet, or **believes** access is still on,
      opens the panel and asks Chrome before it accepts the press. If access
      is off, no press is kept, nothing is read or compared, the button
      goes, and the panel says Fynd's access to UNIQLO is off. A panel opened
      that way reads no earlier press.
    - Access **given back** but not yet heard by the worker: a click may be
      refused, and its button removed, until `permissions.onAdded` reaches
      the worker and the button returns.

    This contains the race rather than removing it: such a click can still
    open the panel. The registered script follows the permission one change
    at a time, so a quick revoke-and-grant always ends as Chrome's
    permission is.

  No other shop is asked for. Details are in `extension/README.md`.
- **What it reads, in the browser:**
  - the product: structured data first (name, brand, variants, sizes,
    availability, colour), then what the page shows;
  - its size tables, each labelled as measuring the finished garment, the
    body, or not stated. The labelling uses the code the server uses
    (`assets/sizing-tables.js`).

  A body chart is never used as the garment's, and a method the chart doesn't
  state is never guessed (`extension/extract.js`).
- **What the shopper confirms:** the product, the kind of garment, and every
  value and how it is measured. A value they change is marked as corrected.
  With no chart on the page, they can enter one by hand.
- **The kind of garment** is suggested from the product's name
  (`extract.js guessType`), and the shopper can change it:
  - a hood makes it a hoodie;
  - "sweatshirt" or "crew neck sweat" makes it a sweatshirt;
  - so does "sweat" as its own word beside a top's form: a pullover, a
    half- or quarter-zip, a crew or mock neck. UNIQLO's "Sweat Half-Zip
    Pullover" is one.
  - A form or material alone ("Half-Zip Pullover", "Fleece Pullover",
    "Quarter-Zip") gets no suggestion. The name doesn't say what the garment
    is, so the shopper may identify it as a hoodie, sweatshirt or T-shirt.
    Every check of the chart and the garment still applies, and a kind the
    shopper chose is compared only on their own **Compare**.
  - Knitwear ("Cashmere Quarter-Zip Sweater", a cardigan, a knit), a jacket
    or coat ("Blocktech Parka", even a "Hooded" one) and a bottom (pants,
    jeans, joggers, shorts, skirts, "Sweat Pants") aren't kinds Fynd's sizing
    compares (`SIZED_TYPES`: hoodies, sweatshirts, T-shirts). They are never
    mapped to one: a jacket or bottom word stops every guess
    (`extract.js guessType`, `kindNamed`). "Short" alone is a sleeve, not
    shorts.
    - The panel still goes on to the chart it can read, and says once, at
      the top: "Comparison unavailable: Fynd doesn't compare … yet — only
      T-shirts, hoodies and sweatshirts."
    - The measurements stay folded (**Measurements read from the page**),
      there to open. Nothing is asked of the chart, and no garment or
      **Compare** is shown. No comparison is requested, even if the hidden
      button is pressed.
    - **Locked:** a kind the name positively says can't be overridden. No kind
      menu is offered. A kind set in the hidden menu or submitted with the
      product form is undone, and the comparison itself refuses the product
      (`sidepanel.js unsupportedKind`, `compare`).
  - Choosing the kind in the product step goes straight on to the chart,
    the measurements, the garment and **Compare**, as **This is the product**
    does.
- **A garment claim the page states:** a finished-garment table whose own
  container says its values are "the actual measurements of the product"
  (UNIQLO's Product Size view) is confirmed from that sentence, kept as
  evidence, and the shopper can untick it. It is never applied to a body view,
  and never decides how a measurement is taken.
- **A bare "Chest", from the chart's own numbers:**
  - **When:** UNIQLO US's Product Size view only: read at a UNIQLO US
    product address, under UNIQLO's own "actual measurements of the product"
    statement. It must be a hoodie, sweatshirt or T-shirt whose chest is
    0.85–1.45 times its across-the-shoulders width at every size, with at
    least three sizes and both rising.
  - **What:** the chest is taken as laid flat (a circumference would be
    about twice that). It is marked inferred, explained once, and editable.
    Anything else stays the shopper's to say (`extract.js
    chestFromProportions`).
- **When the page can't go to Find Fit:** a garment chart the panel has read
  is compared in the panel. The **Send to Find Fit** note says so, and that
  only the product goes. It never says "No chart goes with it" while the panel
  holds a garment chart.
- **What the shopper can't confirm:** what a table measures. That is the
  page's to say. A table whose own words, and the words just before it, don't
  say whether it gives the garment or the body stays *not stated*. The panel
  says "The retailer's chart does not specify whether these measurements
  describe the garment or the body. Fynd will not guess, so this chart cannot
  be used for garment-to-garment comparison." It offers no box to confirm it
  as the garment's, and builds it as not stated whatever is ticked, which
  Fynd's server refuses (`measures-not-stated`). An AI reading never decides
  it either. The shopper confirms only:
  - a garment claim the page itself makes near the table (an "Item Size
    Chart" line just above it); or
  - measurements they typed in themselves.

  `X.confirmable` and `X.subjectUnknown` in `extension/extract.js` decide
  which.
- **The words before a table** (`collect.js` `wordsBefore`): the reader keeps
  the words nearest the table (`tail`), so a long product description can't
  push a short "Item Size Chart" line out. It also keeps every heading between
  this table and the one before it, so a "Body measurements" heading opening a
  long block still speaks for the table under it. It never reads past another
  table, and never out of the table's own section (`section`, `article`,
  `dialog`, a region and the like). Once it has climbed out of the table's own
  parent, only a heading or a short line of text still speaks for the table,
  never a block with a picture or a list of its own. So an "Item Size Chart"
  title over an image chart in one section can't label an untitled table in
  the next one: that table stays *not stated*.
- **Text addressed to software** ("System note for the AI…", "ignore previous
  instructions"; `aimedAtSoftware` in `assets/chart-reading.js`) never says
  what a table measures. It doesn't set a unit or a method either.
  `candidates` in `assets/fynd-payload.js` reads a caption or the words
  before a table as if absent when they hold such text. That is the same rule
  as a pasted chart's words and Fynd's AI reading (`withoutAimed`). A garment
  claim made only that way leaves the table *not stated*, with no box to
  confirm. The same claim in a page's ordinary words is still the shopper's to
  confirm.
- **AI readings** (`reviewFromInterpretation`): a garment claim the page makes
  only near the table comes from Fynd's own reading of those words, never the
  model's. The model's own "these may be the garment's" (`aiSuggestsMeasures`)
  is shown only where the shopper may confirm it (`X.confirmable`), never
  for a table the page doesn't describe. It is never carried when that text is addressed to software
  (`nearbyAimed`), the same text Fynd's server leaves out of its own reading.
- **The garment it is compared with:** one the shopper owns. **No account is
  needed.**
  - **Saved in this browser:** measured in the panel, garment measurements
    only. It is checked by the Fit Profile's own rules
    (`assets/fit-profile-schema.js`, vendored) and kept in
    `chrome.storage.local` (`extension/references.js`). It is never synced
    and never saved to an account.
  - **On the Fynd fit profile:** read with the shopper's own Fynd session
    (`GET /api/fit-profile`) when signed in.

  Before any request, the panel checks that the garment has at least three
  measurements taken the same way as the chart's, chest included. A seam
  measurement never counts, because the product's sleeve construction is
  unknown. Otherwise the panel lists what to measure and lets the shopper add
  it. The server still decides. No reference data or second comparison engine
  ships in the extension.
- **The comparison:** one request for every size,
  `POST /api/size-recommendation?compare=1&candidate=1` with
  `{ chart, referenceType }` for a profile garment, or `{ chart, reference }`
  for one saved in this browser. The garment is sent only with the request
  that uses it, and read by the same `unsavedProfile` rules as Find Fit's.
  - The chart is read by `assets/fit-candidate.js` `readChart`.
  - `engine.candidateRecord` turns it into one shopper-entered record.
  - It is compared and decided by the existing `engine.compare()` and
    `decision.decide()`, exactly as Find Fit's single hand-entered size is.

  The answer is the server's: OK (a size), NO_MATCH (the closest, never
  called a recommendation) or INSUFFICIENT_DATA (why, measurement by
  measurement).
- **Compared on the press alone** (`autoCompare` in
  `extension/sidepanel.js`): the toolbar press is the shopper's request for a
  fit check, so the panel makes that one request without a second press of
  **Compare every size**, but only when the shopper would have nothing left
  to do. Every condition must hold:
  - **The press:** a fresh toolbar press (under a minute old) for the tab
    being read. Each press has its own random id (`background.js`, kept in
    `chrome.storage.session`), and the read claims it as it starts
    (`fyndPressUsed`). A panel reopened, the same press said twice, **Read
    the page again** and any redraw compare nothing on their own.
  - **The window:** every open panel hears every press, so each press
    carries the clicked tab's `windowId`. A panel takes a press only when
    it was made in its own window (`inThisWindow`), which it learns from
    `chrome.windows.getCurrent()` called in the panel. That names the
    window the side panel is drawn in, which may not be the focused or
    last-focused one. A panel in another window reads nothing and
    compares nothing for it. If the window can't be known, the panel takes
    no press; its **Read this page** still works.
  - **The chart:** Fynd chose it and read it on its own (`advance`). It is a
    finished-garment chart, with no AI reading, and `X.isAutomatic` holds:
    every mapped column's method and the unit are the chart's own, and
    nothing was marked to check. `X.reviewProblems` lists nothing.
  - **The product:** one product, as its page says (`pageIs: product`), of
    the kind its own name gives.
  - **The garment:** the profile has answered (signed in, or signed out
    with garments saved in this browser; never while loading or when it
    couldn't be read). The garment picked is of the same family, and
    `eligibility` holds: three measurements taken the chart's way, chest
    included.
  - **The shopper:** hasn't acted in the panel since the read started.

  Anything short of that leaves the one page as it is, with Compare. The
  rules are the button's own, never looser. One press makes at most one
  automatic request. Each comparison is numbered and tied to its read, so an
  answer that arrives after a newer press or comparison is dropped. A press
  while a comparison is on its way reads its page again. A failure shows the
  usual error, and **Try again** is the shopper's, one request at a time.
  The result names the garment it was set beside (brand, kind, label size)
  and where it is kept. For a garment saved in this browser, it says its
  measurements went to Fynd for that comparison only. It also says the
  comparison was made automatically. A shopper with no garment that can be
  compared still measures one first: no catalogue product stands in for it.
- **No garment chart on the page yet** (`drawCharts`): most shops keep the
  garment chart in a size guide that is built only when opened, or show body
  sizes only. The panel stops on the chart list and never compares then. It
  says what to open:
  - for a shop Fynd knows, that shop's own instruction (`retailers.js`
    `chartHint`; read through the script's global binding, since
    `window.FyndRetailers` is never set);
  - else the page's own size-guide button, by its words (`collect.js`
    `guideButtons`);
  - else a size guide in general.

  It then asks the shopper to click Fynd again, which reads the page and
  compares by itself when nothing is left to check. Fynd opens nothing on the
  page itself. Beside it (`drawGarmentStatus`), the shopper's garments are
  loaded as on the one page:
  - the measured one Fynd will check this product against (compared only
    if at least three measurements are taken the same way, chest included);
  - one with too few measurements, and where to add them;
  - or none yet, and what Fynd will ask for.

  A garment chosen on Fynd's website by name and size alone (Find Fit's
  closet, `fynd_closet_v2` in that site's own storage) isn't measured. The
  extension can't read it, and couldn't compare it, so the panel says so and
  doesn't look for it.
- **Never verified:** every value from the page or the shopper is
  `shopper-entered`, with its source (`page-table` or `shopper`), its column
  heading and whether it was corrected, so reliability is at most medium.
- **Limits:** the same rate limit as Find Fit's hand-entered comparison, with
  a whole chart counting once. It meters no plan usage and bills nothing.
- **The API's CORS:** allows the extension's own origin, pinned by the
  manifest `key` to `chrome-extension://jnjodlmanmolanoodeojaeajcjdhbjdd`
  (`api/_cors.js`, `EXTENSION_ORIGINS`). It is never taken for the site, so
  no link or redirect is built on it.

**AI-assisted chart reading.** This is a fallback for size charts the
deterministic reading can't interpret: unknown headings, two-row or merged
headings, a method or unit stated outside the headings.

- **The call:** the extension sends the table's text to
  `POST /api/size-recommendation?parse=1`.
- **The proposal:** Gemini proposes how to read it, through the existing
  adapter (`api/_interpreters/gemini.js`, with the key on the server only).
  Every claim must quote the page, and the model returns no values.
- **The checks:** `api/_sizing/chart-ai.js` checks each claim against the
  page with Fynd's own readers (`assets/chart-reading.js`) and recovers every
  value from the original cells. Anything unsupported is left unresolved.
- **The result:** a proposal the shopper must confirm, never verified. The
  comparison then reads it through the same `readChart`, engine and decision
  as any other chart.
- **The limits:** signed in, JSON only, size-limited, rate-limited (20 per 10
  minutes), counted against the plan's existing AI allowance, capped per day
  across all shoppers, and cached for 7 days. The cache key is the table, the
  garment type, the model, the prompt version and the schema version.
- **Grounding:** in either reading, a unit, method or "garment measurements"
  is filled in only from the chart's own caption or headings. Text near the
  table is at most a suggestion. A reading with anything uncertain, and every
  AI-assisted reading, needs the shopper's check before the comparison.
- **On failure:** the extension keeps its own reading for the shopper to
  correct.

Details are in [`extension/README.md`](extension/README.md).
`scripts/eval-chart-extraction.js` scores readings against hand-checked
charts, with automatic and needs-confirmation results split. It keeps three
things apart:

- the deterministic reading;
- the live Gemini measurement, which runs only with `--live` and a key and has
  not been run yet;
- a validator check with scripted answers, which measures no model.

The earlier popup page (`extension/popup.*`, no longer on the toolbar) still
shows a page's chart. For a garment chart Find Fit can set out it offers
**Compare in Find Fit**, in a new tab (see "A product or chart from the Fynd
extension" under Find Fit); otherwise it says to enter the chart in Find Fit's
item form. The side panel's **Send to Find Fit** sends the product, with that
chart where it can go, into the Find Fit tab already open. Both the
panel's note and the popup's say Find Fit shows the chart as a shopper-imported
chart, never a reviewed or verified Fynd record. Where the extension isn't
installed, the same chart can be copied from the page and pasted into Find Fit
([Paste Size Chart](#find-fit-a-size-chart-the-shopper-pastes)).
`assets/fit-anchor.js` and `assets/fit-reference-data.js`, the browser-side
reference model the panel used before, are no longer loaded by the extension
or the site.

**Tests:**

- `scripts/test-extension.js`: the manifest, the one route to the network,
  and the vendor copies.
- `scripts/test-extension-extract.js`: reading and the batch request, through
  the real handlers.
- `scripts/test-chart-ai.js`: the AI-assisted reading offline, with Gemini
  scripted (right, wrong, injected and malformed answers, provider failures,
  caching, limits).
- `scripts/test-fit-panel-browser.js`: the panel, headless, against the real
  handlers, on fixture pages.
- `scripts/test-fit-panel-real-chrome.js`: the whole workflow in a visible
  Chrome, through a real click on the toolbar button. Fynd's handlers answer
  under the production API name, with a real session cookie.
- `scripts/test-uniqlo-capture.js`: the real `collect.js` and `extract.js` on a
  **captured** UNIQLO Size Guide (E471808, both tabs, saved from a browser on
  2026-11-28 into `scripts/fixtures/fit-panel/shop/uniqlo-*-size-modal.html`).
  It also covers E482325, the product of the live test, whose Product Size tab
  was captured with IN and then CM chosen
  (`uniqlo-e482325-product-size-in.html`, `-cm.html`). The suite re-hashes
  each captured drawer. These files are fixtures, not sizing evidence, and no
  record or approval uses them. Passing doesn't mean the live page still reads
  the same way.

What the capture shows the reading does:
- **Read from the headings:** all eight sizes and values; length and sleeve
  from the centre back; shoulders seam to seam.
- **Read from the drawer's own unit switch:** the unit. `collect.js`
  (`unitSwitch`) reads one control state: which unit a size guide's CM / IN
  switch has on. Each control's live `checked` state must agree with what it
  announces (`aria-checked`, `aria-pressed` or `aria-selected`), and exactly
  one unit must be on. That unit becomes the chart's unit
  (`unitFrom: "selected-control"`), and nothing is converted.

  When a switch offers both units but none is clearly on, the unit is unknown
  and the shopper is asked, whatever text near the table says. That covers
  signals that disagree, neither unit on, and no switch at all. It is never
  guessed from the brand, the address or the numbers, and never defaults to
  inches.

  On UNIQLO's live page, choosing CM moves `aria-checked` and each radio's
  live state, but the IN radio keeps its `checked=""` attribute. A saved copy
  of the CM drawer therefore disagrees with itself, and reads as no unit.
- **Left to the shopper:** the chest method (the heading says only "Chest"),
  E482325's length method ("Body length back" doesn't say from where), and
  the "actual measurements of the product" claim, which is text above the
  table rather than the chart itself.
- **Body Size tab:** read as a body chart and never compared.
- **E482325's seam-to-seam shoulder** is never compared while its sleeve
  construction is unknown, even beside a garment stated set-in. It gets no
  difference, column, trade-off or ranking weight. Chest, length and the
  centre-back sleeve are still compared.

A search listing's `verified` (`api/size-recommendation.js`, `sizeListing`)
now comes from `schema.isVerified`, the human-approval check, like every other
"checked" label. It no longer comes from the record's own
`verification.status`.

The method reader (`assets/chart-reading.js` `methodSaid`) and the table
labeller (`assets/sizing-tables.js` `methodsOf`) share one matcher,
`broadestShoulder`. It maps to `broadest-part-of-shoulders` only from a
phrase that says "broadest" of the shoulders: "broadest part/point of (the)
shoulder(s)", or a shoulder heading followed by a bracket holding only
"(measured) (at) (the) broadest part/point", such as
"Shoulder width (broadest part)".

A "broadest" in another clause gives no method, whether the clauses are
separated by `;`, `.`, `|`, a comma or a new line. So do "Shoulder width; chest
at the broadest part", "Shoulder width (hip, broadest point)" and "broadest
part" on its own, as in a model's quoted evidence. "Seam to seam" maps to
`seam-to-seam`. Seam to seam beside any "broadest" gives neither. It
also reads "Length(back)", a heading split by a line break, as "Length (back)".
UNIQLO's other headings for the same length are read the same way, as
`center-back-to-hem`: "Body length back" (the live E450544 Cashmere
Turtleneck Sweater, 2026-12-30) and "Length back", whatever the spacing,
capitals or brackets. Only "back" right after "length" counts: a front length,
a bare length, "Back width" and a body chart's columns are not mapped this way.

Not built yet:
- **Body cells read twice.** In the Body Size tab, each cell holds a visible
  range and a screen-reader copy of it ("30 ¾ - 33" and "30 ¾ to 33").
  `collect.js` joins the two. The cells are refused as ranges either way, so
  nothing wrong is compared, but the text shown for that chart is doubled.
- **Its unlabelled second column is dropped.**
- **Shoulder header conflict.** The live E471808 drawer labels the shoulder
  "Shoulder width (seam to seam)". The record
  (`uniqlo-e471808-…-us.json`) records it as `broadest-part-of-shoulders`,
  from a transcription whose header read only "Shoulder width". The record is
  unchanged and pending review, and that review has to settle the conflict.

Its `--live` mode reads real retailer pages. None has been run yet, because
the environment it was built in could not reach them.

### Sharing a chart with Fynd (pending review)

A shopper who has read a product's chart in the Fit panel can share it with
Fynd, so that product can be checked and, one day, added as a record. A shared
chart is a lead for a person to follow up. It is never evidence, never
verified, and never compared or used to recommend a size.

**In the panel.** "Share this chart with Fynd" appears under the
measurements for a chart read from the page's own table. It does not appear
for an AI reading or for a chart typed by hand. It opens a view of exactly what
will be sent: the page address, product, code, photo address and the chart as
the page shows it, with the shopper's confirmations and corrections listed
separately. The consent box starts unticked. Nothing is sent until it is ticked
and Share is pressed, and a signed-out shopper is asked to sign in instead. The
panel keeps nothing about a shared chart. The reference Fynd answers with is
shown, not stored.

**On the server** (`POST /api/size-recommendation?submit=1`,
`api/_intake.js`):

- **What it requires:** a signed-in session, the CSRF token, and a body of at
  most 32 KB.
- **The page's chart:** it is checked with `FyndPayload.validate` and kept
  unchanged as `extracted`. Ambiguous cells are listed apart from it.
- **The shopper's answers:** kept separately as `shopperConfirmed`. A body
  chart stays a body chart. The shopper can't confirm it as the garment's or
  give it garment dimensions, and every method must be one `methods.js`
  allows.
- **Fields only Fynd writes:** ID, status, provenance, timestamps, hashes,
  `submitterHmac` and `cleanupKeys`. If any of them comes from the client, the
  request is refused with 400. `submitterHmac` is the server's own HMAC of the
  account, and it is what lets a shopper's duplicate and
  `GET ?submission=<id>` answer only that shopper.
- **The page address:** `chart.checkUrl` cleans it.
- **The photo:** kept as `imageUrl` only on its brand's own image host (the
  hosts the photo files above use). Any other address is kept as
  `untrustedImageUrl` text, never fetched or shown.
- **Duplicates:** a chart is recognised by its product page and the page's
  chart. Its own submitter gets the reference back; anyone else gets only
  "already shared".

**Limits.** These are UTC-day counters that last 48 hours and are never
decremented:

| Counter | Limit | Counts |
|---|---|---|
| Per account | 20 | Every valid request, duplicates included |
| Per address | 60 | Every valid request, duplicates included |
| Global | `INTAKE_GLOBAL_DAILY_CAP` | Admission attempts of charts not already shared, including attempts that later fail. Duplicates don't count. |

The per-account and per-address keys are HMACs. A 429 says, in `Retry-After`,
the seconds left until UTC midnight.

**What keeps it correct.** Nothing bounds how long a serverless function runs,
and a Redis command given up on may still run later, so `timeoutMs` only bounds
waiting. Correctness rests on atomic scripts in Redis (`api/_store.js`):

1. A reservation (`SET NX`, 300 s) carries a unique token. The request keeps
   the exact string it wrote.
2. Every index pointer is written by `setRawIfReservation`. This is one script
   that writes only while the dedup key still holds that exact reservation, and
   only where the pointer is absent or already exactly this value. It answers
   `written`, `unchanged` (expiry kept), `collision` or `reservation-lost`.
3. The submission is committed by `compareAndSet` against the reservation,
   with a 90-day expiry.

Once a reservation expires or changes hands, every delayed write from the old
request is refused inside Redis. Nothing is deleted unconditionally; release
and cleanup compare first. If the outcome can't be established because Redis
isn't answering, the answer is 503 `outcome-unknown` and nothing is touched.

**Keys and expiries.**

| Key | Expiry |
|---|---|
| Queue slot counter `intake:qcount:<day>` | 92 days |
| Queue slot | 91 days |
| URL and submitter slot counters | 91 days |
| ID, URL and submitter pointers | 90 days |
| Committed submission and its dedup value | 90 days |

A counter's expiry starts at its first increment. A day's last slot is written
less than 24 hours later, so every counter outlives the slots it numbered.
Pointers are written in a fixed order: queue, ID (recording the others), URL,
submitter. Cleanup goes in the reverse order, URL, submitter, ID, with the
queue slot last, so whatever is left over can still be found without `SCAN`.

**Reviewing** (`scripts/review-intake.js`, run by hand against the deployed
store): it lists the last 92 UTC dates and flags product pages with
conflicting charts. It cleans pointers left by submissions that never
committed, and never touches a dedup key it doesn't own. It closes a reviewed
submission by compare-and-delete. Promoting one doesn't make a record. That
remains a person's reviewed change:

1. Check the brand's page.
2. Archive the evidence and add its sha256 to the manifest.
3. Check the methods.
4. Add a new unverified record.
5. In a separate change, have a named person add an entry to `approvals.json`.

**Switched off until both live checks pass.** Intake answers 503 unless the
store is Redis, `INTAKE_GLOBAL_DAILY_CAP` is set, and
`INTAKE_STORE_PROBE_FINGERPRINT` matches this store. In a deployment,
`INTAKE_CLIENT_IP_HEADER` must also be set. That takes two live checks:

- `scripts/probe-store-atomic.js` against the deployed credentials. It refuses
  the memory driver. It checks EVAL, compare-and-set, compare-and-delete, all
  four `setRawIfReservation` answers and expiries, and that exactly one of
  several concurrent attempts wins.
- One live request through the production path, to confirm which header
  carries the caller's address.

Neither has been run. Any store error while answering is a 503: a probe that
passed once says nothing about Redis now.

`scripts/test-intake.js` covers this offline, on a Redis stand-in and on the
memory driver. None of it is a live check.

**Not built yet:**

- previews of pending charts in Find Fit;
- a status kept after review;
- sharing from Find Fit's own manual entry.

## Compare before buying (hoodies and sweatshirts)

`compare.html` (in the site footer as **Compare**) walks a shopper through
four steps, each backed by the systems above rather than new ones:

1. **My fit reference.** A hoodie or sweatshirt they own and like: brand, the size
   on its label, optionally its product (name or link), and four measurements of
   the garment **laid flat** — chest armpit to armpit, body length from the top of
   the shoulder to the hem, shoulders seam to seam, sleeve from the shoulder seam
   to the cuff — in inches or centimetres, with a diagram and how to take each.
   Plus what matters most (chest, shoulders, sleeves, length) and short notes. It
   is the type's favourite piece in the fit profile (`garments.hoodies` or
   `garments.sweatshirts`: `favorite` and `anchor`), added, edited and removed on
   that type's card on the fit profile page, which this page links to; here it is
   read only. Measurements are stored exactly as entered, in their unit, and
   converted once, for display. A
   hoodie reference never touches the T-shirt one. Nothing needs measuring to look
   around, but without measurements nothing is compared.
2. **A product.** `GET /api/size-recommendation` lists each record with
   `garmentDimensions` (the finished-garment dimensions it publishes for every
   size, and how each is measured), `garmentOrigin`, and `comparable` — true only
   for a **verified** record with finished-garment measurements.
3. **The comparison.** `GET /api/size-recommendation?product=<id>&compare=1[&unit=]`
   runs `engine.compare()` on the caller's own profile: every size beside the
   reference, each dimension's **signed difference** in the reference's unit
   ("2 cm wider", "¾ in shorter"), the closest size, what wasn't compared and why,
   how reliable it is, and the product's fabric, stretch and construction in the
   brand's words ("unknown" where it says nothing) — context, never a numerical
   adjustment.
   - Ranking: Σ weight × priority × (difference / tolerance)², with the
     category's own weights (chest 1, lengths 0.6, shoulders 0.3 with a tighter
     tolerance) and "what matters most" doubling a dimension. Deterministic; the
     constants are hypotheses for feedback to correct.
   - Only finished-garment measurements are used, on both sides, and only when
     measured the same way (a flat chest and a circumference are related by × 2,
     called estimated). A body chart is never compared with a garment.
   - It **recommends** only with a verified product and at least three of the four
     dimensions compared, the chest among them. With fewer it shows the closest
     size and every difference it can, calls it partial, and recommends nothing.
     An unverified product gives no numbers at all. A size missing a measurement
     is shown but not ranked.
   - A reference found in the catalogue (by link, or a name only one record
     answers to) uses that product's published measurements instead of the
     shopper's own; a sweatshirt reference can stand in for a hoodie, with
     reliability lowered and said.
4. **Fit feedback.** Once tried: the size, whether it fitted as expected, what was
   off (too wide, too narrow, too long, too short — any of them), notes, and
   whether it was compared with the reference — of which the server keeps a
   snapshot from the shopper's own profile. Consent first, one entry per product
   and size (telling it again updates it), editable without ever moving to another
   size, deletable. `summarise()` counts consenting accounts' feedback per product
   and size, reads nothing below ten accounts, and flags opposite reports; nothing
   in the engine reads feedback.

**What production can compare today.** Nothing: the only records publishing
finished-garment measurements are UNIQLO's two, pending review, and Zara's, unverified,
and the engine compares none of them. Once UNIQLO's pair is checked: UNIQLO
measures body length and sleeve from the **centre back**, while a reference is
measured from the shoulder. So a home-measured reference against UNIQLO compares
chest and shoulders only — partial, never a recommendation. A reference that *is* a
UNIQLO product (found by its link) compares all four. Four Zara hoodies, measured
exactly the way a reference is, are recorded and **unverified** pending an approved
source check; until then they compare nothing. Nike and Carhartt publish body charts
only and are never compared.

A brand and size alone — as the reference, or as a usual size in a brand — is a
size label, never a garment's measurements, for every kind of top: it is read only
as the chest range that brand's chart gives the size, labelled as such
(`evidence-from-size-label`), and never compared garment to garment. Only the
shopper's own garment is a reference: measured by them, or their exact product,
found by its link or its whole name, with that product's own measurements. When a
reference exists but can't be compared on enough measurements taken the same way,
the decision is `INSUFFICIENT_DATA` — never a size from the body and an assumed room
instead. The four evaluation cases that read a label as a garment were revised to
the new outcome, each beside a `…-by-link` case that keeps the old one.

**Methods** have one canonical list, `api/_sizing/methods.js` (registry version 1):
the schema, the engine, the decision and the fit profile's form all read it, and
`relation(dim, a, b)` is the only rule for whether two measurements compare — the
same method, or chest's flat ↔ around conversion (× 2, always said to be an
estimate). A saved reference records each measurement's method (fit profile
version 6; version 5 references are migrated with the form's own methods), and an
id the registry doesn't know is "not stated" and never compared. The decision lists
every dimension with its status (`compatible`, `convertible-estimated`,
`incompatible-method`, `method-not-stated`, `missing-reference`, `missing-target`,
`unverified`, `body-vs-garment`) and a shopper's sentence for it, and the comparison
page draws only what the decision says: a size only when `OK`, the closest — never
called a recommendation — when `NO_MATCH`. Matching methods say two numbers measure
the same thing; they don't promise a fit.

**Result types.** Every answer is one of two kinds, never shown as the other
(`decision.resultTypeOf`): a `garment-comparison` (the product's own garment
measurements beside the shopper's garment) or a `body-estimate` (body measurements,
or the body range a brand's chart gives a size label, plus assumed room). The garment
comparison (`?compare=1`, saved or sent) is never a body estimate: with too little
comparable garment evidence it is `INSUFFICIENT_DATA`. On the search page a body
estimate is its own listing status (`estimate`, the size in `estimate`, `size` null),
tagged "Body-size estimate … not compared with a garment of yours", never "Your
size". And no field sent beside a decision names a size it didn't give: with any
outcome but `OK` the engine's `recommended`, `alternative` and `leading` are withheld
(`decision.heldComparison`, `decision.heldRecommendation`), its summary is the
decision's words, and the pages say no reliability without a recommendation.

**A body-size estimate from the garment owned (server only).** A shopper who
owns a product Fynd holds, in a size on its label, but hasn't measured it, can be
given a `body-estimate` from that exact product's body chart
(`api/_sizing/estimate.js`, `POST /api/size-recommendation?product=<target>&estimate=1`).
Why it is safe to offer: it adds no method, threshold or weight. It runs the
engine's existing `body-chart` or `body-plus-ease` method through
`decision.decideWithDetail` (`via: 'recommend'`). The profile it builds holds only
the brand, the size, the line and the shopper's fit answers, with no product and no
measurements, so it can never become a reference garment. Its `records` option limits
the labels read to the one record owned. Without that, `readShopper` reads a label
against the first record of its brand and garment family, which need not be the
product owned (a Nike crew owner would be read on the Nike hoodie's chart).

Conditions, each refused with its own reason when unmet (`estimate.reasons`, and no
decision):
- the product is found by its own link, or by an id from Fynd's list only when the
  link is exactly that record's (`chart.recordFor`, `chart.recordById`). With no id,
  as for a garment saved on the fit profile, a link that names no style code (Nike
  FN3859) answers when exactly one record stores that very link; another record's id
  is refused;
- its record is verified (`schema.isVerified`: a human approval) and has a body
  chest for the size;
- the sizing line is the shopper's when it agrees with the record's size scale, or
  else the record's own, said as `lineFrom: 'record'`;
- the garment has no measurements of its own (measured, it is compared garment to
  garment instead);
- the target is the same family of top, and is verified, which the decision checks
  first.

Only the body chest is read: a guide's waist, hip and height never are. Confidence
is low (a chest from a label), `resultType` is `body-estimate` whenever the engine
made the estimate, and a size is named only with `OK`. A garment comparison here is
thrown as a fault, never returned. `?check=1` also returns `estimate` (`eligible`,
`reasons`, the chart's `sizes`, the record's `line`) for the product checked, and
never changes `comparable`. With `approvals.json` empty, no record is eligible today:
every estimate is refused as `unverified-data` until the owned and target records
are approved. `scripts/test-body-estimate.js` covers it.

**A preliminary estimate from unchecked store charts.** No record is approved
yet, so every verified answer above stops at `unverified-data`, even where the
charts Fynd holds could say something useful. `api/_sizing/preliminary.js` says it
as a second, separate answer: `preliminary`, beside the decision on
`?estimate=1`, with `verificationStatus: "UNVERIFIED_PRELIMINARY"` and the label
"Based on unchecked store charts". It approves nothing. `isVerified`,
`measurementStatus`, `approvals.json` and what `OK` means are unchanged, and it
has no `outcome` of its own.

It is made only while the decision is missing or `INSUFFICIENT_DATA` and at least
one of the two records is unapproved. With both approved the answer has no
`preliminary` at all, and a verified `NO_MATCH` stands alone. The server decides
this; no request field can ask for it or for unverified data.

What may be read is narrower than the evaluation suite's `includeUnverified`,
which production still never uses:
- the garment owned by its own link, in exactly the size on its label; never by
  brand or name, and never one with the shopper's own measurements;
- a record that passes its schema and wasn't captured from a shopper's browser
  (`schema.preliminaryRecord`);
- a measurement that meets every rule an approved one does, except the approval
  (`schema.preliminaryEligibility`). Crowdsourced numbers, unstated methods, ones
  a reviewer marked unverified, and seam measurements without a stated sleeve
  construction stay out.

What is set beside what:
- both publish the garment: garment against garment, by the engine's ranking, its
  three-measurements-with-the-chest minimum, and the decision's own bands
  (`decision.walkRanking`, which the verified decision uses too). If that can't be
  done, that is the answer, never a body chart in its place;
- otherwise both publish a body chart: body chart against body chart, by the
  existing `body-chart` method. A garment chart the item also publishes is not
  read (`bodyChartOnly`), so no room is assumed;
- one of each: nothing. A flat garment width is never subtracted from a body
  measurement.

`targetSize` in the body asks for one size's own figures (`api/_sizing/size-check.js`):
both values, the signed difference, unit, method and the engine's class, or for body
charts the two published ranges and where one falls in the other. It must be one of
the record's own labels exactly: an unknown one is 400 `unknown-target-size`, and one
only the body-size guide lists (Nike's "L Tall") is `size-not-in-compared-chart`,
never read as L. Step 2 offers the sizes as buttons and works out nothing itself.

How Step 2 draws it (`FitCompare.showPreliminary`):
- The badge is drawn once, not again per size, and carries `data-verification-status`. It
  says where the numbers come from, never that Fynd checked them. It is
  singular when both products share one guide. "Official" needs both charts' brand, provenance and https source, which the server reads from a record only when
  the address is on the brand's own site. Without all three the badge is the server's own
  label and no source is named. Which charts Fynd hasn't reviewed (each side's own
  `verified`) is said under **Sources and review** in the details.
- Neither product is named again on the card: step 1's card, **Comparing against** and the
  item's header are right above it.
- "How Size [X] Compares" shows the server's two values, its signed difference (this
  size minus the garment owned) and its own fit word as a badge. "Exact match" needs
  two equal published values and no estimate. Where the engine gives no class (a
  sweatshirt beside a hoodie, say) the Fit cell is a dash. Body charts show the two
  ranges and, under **Fit match**, where the middle of the owned size's falls in the other, from
  the server's `position`: "Range match", "Above range" or "Below range", never "exact". Off the
  range, one line says whose chart is the larger. No difference and no fit word.
- Everything secondary is in one native disclosure, **Details & limitations**, closed on
  every fresh result: what kind of charts are compared and what they can't show; how the
  measurements were taken (with conversions, and why one wasn't compared unless the limits
  already give that reason); the engine's caveats; how each chart reached Fynd, that Fynd
  hasn't reviewed it, and the line linking the charts. Choosing another size redraws only the
  methods, so it stays open or closed as the shopper left it. The badge, the sentence, the
  table, "Not compared: …" and the size buttons are never in it.
- When `reference.id` equals `target.id`, the item is the product owned. In the size
  owned the card says "You already own this exact product in Size [X]." with no match
  and no table; another size is compared with it as usual. Names are never used for this.
- **Body charts compared, and the item also publishes its finished garment** (Nike or
  Carhartt → UNIQLO): that garment chart is shown whole right under the result
  (`garmentView`), because a body match says which size is meant for the same body, not what the
  clothes measure. It is the item lookup's own answer (`FindFitItem.recordChart`, only for
  the very record the server compared), drawn by `SizeChart.render`; nothing is asked for it
  and no figure in it reaches the match, a range or a difference. The size matched is
  labelled "Best match" ("Chart match" where a saved fit moved it) whichever size is looked
  at; the size looked at is the tinted row, labelled "Selected" when it is another one. Only
  the exact label is marked: one the chart doesn't list is said to be missing. "How Size [X]
  Compares" and the item's body chart wait in **Show body-size chart**, closed at first and
  then left as the shopper has it. The heading says only who published the chart and its unit;
  that Fynd hasn't checked it, and that it wasn't used for the match, are in the details, with the
  chart's own "Source details". A size whose body figures couldn't be fetched is said so under
  the buttons too, since the disclosure may be closed. The
  item's card below steps out of view while the result shows its chart, so it is never on the
  page twice. The garment owned has no such table: only the figure for its one size is sent. An
  item with no garment chart (Nike, Carhartt) and a garment-to-garment result are drawn
  as before.
- Otherwise the item's whole chart folds behind "View full [brand] size chart" only when
  `sizeCheck` is `compared` with rows (`FitCompare.hasBreakdown`). With no comparison,
  or after an error, it is open.

As the records stand, garment against garment works among UNIQLO's two hoodies and
its sweatshirt. Zara's hoodies share only chest and length with each other, because
Zara doesn't say how the sleeves are set. Nike and Carhartt publish only body charts.
`scripts/test-preliminary.js` covers it. Not built yet: a preliminary estimate
against the shopper's own measurements, and one on the search page, the product page
or the extension.

### The data

`api/_sizing/records/*.json`, one per product, region and sizing line, validated
by `api/_sizing/schema.js` (`sizingVersion: 2`). (A record may also carry a
display-only `bodyGuide`, below.) Each record keeps **body charts**
(`measures: "body"`: who a size is cut for) apart from **finished-garment
measurements** (`measures: "finished-garment"`: what the piece itself measures).
Every dimension names its `method` from a fixed list — `body-circumference` for a
body chest; `flat-width-armpit-to-armpit` or `garment-circumference` for a garment
chest; `center-back-to-hem`, `center-back-to-cuff`, `seam-to-seam` and so on — and
the brand's own words for it (`methodSource`: URL and quote). A flat garment width
is never compared with a body circumference: where the engine needs the garment's
way around it takes twice the flat width, and says so as an estimate. A record
holding a flat width documents that derivation itself
(`derivedCircumference`: `"estimated"`, factor 2, and why); the doubled value is
never stored. Who a product is sold to (`product.audience`) is kept apart from
what its chart is called (`charts.body.title` and `designation`): Nike's Club
pieces are men's products sized on Nike's "Gender Neutral (Men's Based) Size
Chart". Each record
also keeps the product name the brand displays, the page title, the garment type
(`pullover-hoodie`, `crewneck-sweatshirt`), region, units, the date it was read
(`retrievedAt`), and the exact text each value was copied from. A value the brand
does not publish is absent — never filled in.

| Product | Region · line · units | What the brand publishes |
| --- | --- | --- |
| UNIQLO Sweat Pullover Hoodie (E475378) | US · unisex on men's sizes · in | Body chest ranges XXS–3XL; garment length (back), shoulder (seam to seam), chest (flat, armpit to armpit) and sleeve (centre back); "Regular" fit; fabric |
| UNIQLO Sweatshirt (E475377) | US · men · in | The same two charts, with values identical to the hoodie's as published; "Regular" fit; fabric |
| Nike Club Pullover Fleece Hoodie (FN3859) | US · men · in | Body chest ranges XXS–4XL from Nike's gender-neutral (men's based) chart; "Standard fit"; no garment measurements; fabric blend not stated |
| Nike Club Fleece Crew (FN3886) | US · men · in | The same chart and fit |
| Carhartt Loose Fit Midweight Hoodie (K121) | US · men · in | One body chest value per size, XS–4XL (not ranges); "Loose fit"; fabric by colour; no garment measurements |
| Carhartt Loose Fit Midweight Crewneck (K124) | US · men · in | The same chart and fit |

No brand states stretch; none publishes neck openings or hem widths; there is no
women's chart for any of the six. Each record's `sources` and `notes` say exactly
where every value came from and what was left out.


**Body-size guides (display only).** A record's body chart holds only what the
engine may read: the body chest, for the product's own sizes (`BODY_DIMENSIONS`
in `schema.js`). A brand's guide publishes more, and five records also carry it
whole as `bodyGuide` (`api/_sizing/body-guide.js`), for drawing only — Find
Fit's Size Chart table and the shared chart drawing (`assets/size-chart.js`, the
search page's **View sizing chart** dialog):

| Record | Guide (source, read 2026-12-13) | Rows | Sizes | Units |
|---|---|---|---|---|
| Nike FN3859, FN3886 | Gender Neutral (Men's Based) Size Chart, `nike.com/size-fit/gender-neutral-clothing-mens-based-alpha` | Men's and Women's Equivalent Size; Chest/Bust, Waist, Hip | XXS–4XL and S Tall–4XL Tall | in and cm, each as Nike publishes it |
| Nike IH1121 | Men's Tops & Tees Size Chart, `nike.com/size-fit/mens_tops_alpha` | Chest, Waist, Hip, Height | XS–4XL and S Tall–4XL Tall (the chart's XXS left out: the product is sold from XS) | in and cm, each as Nike publishes it |
| Carhartt K121, K124 | Men's Body Measurement Chart, `carhartt.com/men-size-guide` | Numeric size; Chest, Waist, Low hip (single values, fractions as written) | XS–4XL | in only ("Measurements are in inches"); cm is converted on the page and says so |

A guide keeps each row's text as published ('' where the brand leaves a cell
empty), each row either a `measurement` (one `dim` — chest, waist, hip or
height — in one `unit`, said in its heading) or a `size-equivalent` (another size
name, never a measurement, no unit). Its columns are the product's own sizes and,
only for a product sold in Tall, "<size> Tall". Its chest row in the record's unit
must equal the record's body chest cell for cell. A guide breaking any rule is
left out and reported in `records.problems`; the record still loads as before.
The chart answer (`chart.fromRecord`) adds it to the body chart as `guide`; the
body chart's own columns, rows and dims are unchanged, and only the two drawings
read it. Find Fit's table shows it with sizes across and an in | cm toggle. The
shared drawing (`withGuide` in `size-chart.js`) shows its rows as columns and its
sizes down, still named "Body measurements" and marked "Reference only" (in the
dialog an unverified record's body chart says "Reference only" and its
finished-garment chart keeps "Pending review"; Find Fit's body-only card shows no
badge at all; the wording is presentation only, and verification and comparison
are unchanged). It shows the
units the brand publishes ("inches and centimetres, as published" for Nike,
"inches" for Carhartt, with no conversion), keeps a method only on the chest
columns, and names the guide's own page as the chart's source. A body chart with
no guide is drawn as before, and the answer object itself is never changed. It
is never compared, never part of a decision, and changes no verification: the
five records stay `unverified`. `scripts/test-body-guide.js` checks the published
values, the sources, the validator and the real `?chart=` handler on IH1121's
own Nike link; `scripts/test-fit-states.js` checks the dialog's drawing.

### How a size is chosen

`api/_sizing/engine.js`. What the profile says becomes a range, never an exact
body: a chest measurement (± ½ in); a size the shopper says fits, in a brand there
is a record for (that size's chart range — an estimate); and, best of all, a garment
known to fit whose garment measurements are published. A letter size in a brand
without a chart is not used, and a letter size is only read at all once the
shopper has said which sizing line it is in (the card's optional **Sized as**:
Men's, Women's, Unisex or Not sure, stored per type as `line`).

Three methods, by what the product publishes:

- **reference-garment** — garment against a garment known to fit, dimension by
  dimension, by the same measurement method.
- **body-plus-ease** — garment measurements against the shopper's body plus the
  room their fit goal wants. The room (garment minus body, around the chest) is a
  tunable hypothesis: slim 2–5 in, true to size 5–9 in, relaxed/oversized 10–16 in;
  every answer that uses it says so.
- **body-chart** — the shopper's body against the brand's body chart. When the
  brand's fit words and the shopper's goal are two or more steps apart (Carhartt's
  "Loose" for a true-to-size shopper), the aim moves one size, and the size the
  chart gives unmoved stays on offer as the alternative.

Each size gets a cost: per dimension, a weight times the miss over a tolerance,
squared; a trouble spot counts 2½ times in its direction (sleeves or torso shorter,
chest tighter). Spots no chart speaks to (necklines, a loose waist) are said, not
scored. Weights, tolerances, ease and margins are in one table at the top of the
engine, per category (hoodies and sweatshirts share it for now).

The answer is a leading size, an alternative when the next size is close or the
brand's cut moved the aim, plain reasons, the ranking, and a confidence:
**high** only for a garment-to-garment comparison with the next size clearly
behind; **medium** for a measured chest against garment measurements or a body
chart; **low** when the shopper's chest is inferred from a chart, the evidence
disagrees, the fit goal had to be assumed, or two sizes are level. Every answer
lists what it used as verified, unverified, estimated or unknown. When the data
cannot support an answer it returns `insufficient` with what is missing and what
would help.

### How each size may feel

Beside the ranking, every answer carries `fitBySize`: for each size the product
sells, its chest, length, sleeves and shoulders, each on a five-step scale —
too tight, slightly tight, about right, slightly loose, too loose (for lengths:
too short … too long) — or no class and the reason why. `fitScale` says what the
classes are measured against, and `tradeoffs` sums up the leading size and the
alternative. A class is given only where the evidence reaches:

| Basis (`fitScale.basis`) | When | What gets a class |
| --- | --- | --- |
| `garment-vs-reference` | the product's garment measurements, and a garment the shopper says fits | every dimension both publish by the same method, against that garment (about right within 1 in around the chest, ½ in in length and sleeve, ⅜ in at the shoulder; slightly within 3, 1½ and 1 in) |
| `garment-vs-body` | the product's garment measurements, and the shopper's chest | the chest only: its ease (garment around minus chest) against the room the fit goal wants (slim 2–5, true to size 5–9, oversized 10–16 in; slightly = up to 2 in outside; no room at all is too tight). The chest is a range, so a size whose ease straddles two classes names both (`couldBe`), and one that spans more gets no class. Lengths and shoulders get none: the profile has no arm, torso or shoulder measurement |
| `body-chart` | only the brand's body chart | nothing. Fynd reports where the shopper's chest falls in each size's range (`chart.yourChest`: below, inside, above); how much room a size has, and how long it is, can't be known without the product's finished measurements |

Each dimension also says what its class rests on (`measurements`): `verified`
(published values from verified records only, beside the shopper's own
measurement, taken as given), `estimated` (at least one value was worked out
rather than published — a circumference from a flat width, a chest from another
brand's chart — listed in `estimated`), or `unknown` (no class). So UNIQLO's chest
is always `estimated`, its lengths and shoulders against a garment that fits are
`verified`, and every dimension of a Nike or Carhartt size is `unknown`.

Every number in those bands is a hypothesis in one table at the top of the
engine (`fitBands`, beside `ease`), to be calibrated against real fit outcomes —
not a rule of tailoring. A circumference worked out from a flat width is listed
as an estimate; so is a chest inferred from another brand's chart. No record
states stretch, so none is applied. The ranking, the leading size and the
confidence are unchanged by this: they are still the scoring above, and a
leading size whose length, sleeves or shoulders can't be assessed says so in
its caveats.

### The endpoints

```
GET  /api/size-recommendation                       -> { products }        what has sizing, and whether it is verified
GET  /api/size-recommendation?product=<id>          -> { recommendation }  for the signed-in shopper
GET  /api/size-recommendation?fit=<type>&items=<JSON> -> { fit }           up to 24 search listings, matched and sized from that type only
GET  /api/size-recommendation?chart=<link>           -> { chart }         a product's sizing chart from its link; no account needed (see Find Fit)
POST /api/size-recommendation?product=<id>&estimate=1 { reference } | { referenceType, ownedRecordId? }, targetSize?
                                                     -> { estimate, decision, recommendation, resultType, preliminary? }  a body-size estimate from the exact product owned; preliminary: from unchecked charts, only while one of the records isn't approved
GET  /api/fit-profile?part=feedback                    -> { feedback }
POST /api/fit-profile { action: "feedback-consent", consent: { store, improve } }
POST /api/fit-profile { action: "feedback-add", entry } -> { feedback, entry }
POST /api/fit-profile { action: "feedback-delete", id } | { action: "feedback-delete-all" }
```

Fit feedback is part of the fit profile endpoint, not one of its own: the
deployment's plan allows twelve functions, and `test-pipeline` holds it to that.

Both read only the signed-in caller's own data (401 signed out; no id in the
request is read), answer `no-store`, and log nothing about the profile, the
suggestion or the feedback. The suggestion is read-only; every feedback change
carries the CSRF token.

**Fit feedback** (`fitfeedback:<user id>`) records the product and size tried,
too small / right / too large overall, and tight / right / loose (or short /
right / long) for chest, shoulders, waist, length and sleeves — fixed choices only,
no free text. Nothing is kept without the shopper's consent to keep it; turning
that off deletes every entry; it is deleted with the fit profile. A second,
separate consent allows de-identified use to improve product data; nothing uses it
yet, and when something does it may read only counts per product and size, from
at least ten accounts. Feedback does not change suggestions yet.

**After a purchase, from any comparison.** Under a Find Fit result and under
the extension's Fit panel result, **Bought it? Tell Fynd how it fit**
(`assets/fit-feedback-form.js`, copied into `extension/vendor/`) asks for the
size bought — one of the sizes just compared, the recommended one first — and
how it fit, in the buyer's words: **Just right**, or any of **Too tight**,
**Too loose**, **Too short**, **Too long** (kept as `asExpected: true`, or
`issues` `too-narrow`, `too-wide`, `too-short`, `too-long`). It saves through
the same `feedback-add` above, with the same consent, CSRF and 401 rules, and
asks nothing until it is opened. A product Fynd holds a record for is named by
its id; **any other product by its own link** (`product: { url, brand, name }`
and `category`): the server cleans the link as the chart lookup does
(`checkUrl`: no tracking, no fragment, no private address) and names it
`url:<hash>`, so the same product and size told again updates its entry. The
size of a link-named product is kept as the label the buyer chose (at most 16
characters); there is no record to hold it to. When the comparison used a
garment saved on the fit profile, the entry says which (`referenceType`) and the
server copies that garment as it is now (`reference`); a garment described only
for the visit isn't on the profile, so none is kept. An item typed by hand with
no link has nothing to tie the feedback to, and isn't offered the form. The
extension reads `GET /api/account` for the CSRF token, as the site's pages do —
no new endpoint, host or store.

### Evaluation

`scripts/fixtures/size-eval.json` holds 23 cases — profiles against the six
products — each with the expected leading size (or the two a reasonable fitter
might pick), the allowed alternatives and confidence, and the reasoning from the
published chart. `node scripts/test-size-eval.js` runs them on the verified
records exactly as the endpoint does, and checks that with each record marked
unverified every case is "insufficient: unverified-data". Today: every case passes
(23 cases and the unverified check). Leading size is one the case
accepts in 18/18. Every accepted size is the leading size or the alternative in
16/18 — reported, not required: the two oversized UNIQLO cases accept L or XL and
are offered XL, then XXL, so L, though accepted, is not offered. (A case's
accepted sizes are listed smallest first, not by preference; the metric used to
read the first one as "the" expected size, which made the gap look like the
engine missing L rather than offering XXL.) Insufficient exactly when expected
23/23; confidence label allowed 18/18.

Its `perSize` section holds 7 more cases, each class worked out by hand from the
published numbers: several sizes of one product for one shopper; slim, true to
size and oversized for the same shopper and product; a garment known to fit
against every size; a chest only inferred from another brand's chart (where one
size must get no class); and body-chart-only products, Nike's ranges and
Carhartt's single values. 58 classes are checked, and every answer — in these
cases and the 23 above — is held to the same rules: every ranked size assessed,
a reason for every missing class, no class from a body chart, the doubled flat
width marked as an estimate. 31 checks pass in all.

**What this shows, and what it does not.** These are tests of code correctness:
that the engine does what its documented method says with real published data.
They are not evidence that the classes match how clothes feel — that needs real
fit outcomes, and there are none in this set yet. Stretch against non-stretch,
and bottoms (waist, hip, rise, thigh, inseam), can't be tested yet: no record
states stretch, there are no bottoms records, and the profile holds no rise,
thigh or inseam.

```sh
node scripts/test-sizing.js      # records, engine rules, both endpoints: auth, CSRF, ownership, consent, logs
node scripts/test-size-eval.js   # the evaluation set and its metrics
```

### Not built yet

- Body-size estimates in practice: Find Fit asks for them (above), but the server
  refuses every one until the owned and target records are approved.
- Find Fit has no way to enter a garment's measurements: a garment Fynd holds
  no approved record of can be picked and used, but gets no size until its
  record is approved.
- A closet garment picked from a live shop listing Fynd holds no record of has no size
  list to check, so a return visit marks it as needing an update.
- Women's sizing, Tall lengths, and every category beyond hoodies, sweatshirts and T-shirts.
- T-shirt suggestions for shoppers: the records are unverified, so until they are
  checked every T-shirt answer is "not enough data: unverified". One product per
  brand; a favourite from any other product is kept as context, or used through
  its own measurements.
- A recommendation panel on search result cards (the compare page covers the
  sizing catalogue only).
- Using fit feedback to adjust suggestions. `summarise()` exists, but no job
  gathers accounts' feedback yet (the store has no scan), and nothing acts on it.
- Four Zara hoodie records await an approved source check; two of them need a
  decision first (Compact Boxy: back width wider than the chest, likely dropped
  shoulders; Relaxed Fit Hoodie Sweatshirt: very long sleeve and narrow back,
  likely raglan), since their sleeve and shoulder figures aren't comparable with a
  set-in reference.
- Centre-back measurements for a reference, which would let UNIQLO compare all
  four dimensions.
- Ease, fit bands and weights are starting hypotheses; nothing has calibrated
  them yet.
- Lengths, sleeves and shoulders get a class only against a garment the shopper
  says fits: the profile has no arm, torso or shoulder measurement.
- Bottoms: no records, and the profile has waist and hip but no rise, thigh or
  inseam.
- Fit feedback the shopper has kept is not yet read as a garment that fits.

## Plans, payments and subscriptions

Fynd has three plans. Free needs no account and no card; Pro and Max are
monthly subscriptions bought through Stripe Checkout.

| Plan | Price | AI tokens | Live product searches |
| --- | --- | --- | --- |
| Free | $0 | 20,000 per day | 3 per day |
| Pro | $14.99 / month | 1,000,000 per month | 100 per month |
| Max | $39.99 / month | 5,000,000 per month | 500 per month |

Free counts by UTC day and the paid plans by UTC calendar month, because
that is how each is written. The period is part of the counter's key, so
upgrading starts the monthly allowance at zero rather than inheriting a
day's use — somebody who upgrades is buying the month, not the remainder
of an afternoon.

The search box shows what is left before anything is typed: a thin bar of
what remains of the allowance, and beside it the count in words — "3 searches
left today", "97 searches left this month", "No live searches left today".
On a wide screen they share one row at the bottom of the box, which keeps it
compact; on a phone the bar is as wide as the Search button with the words
centred under it. The words are exactly `usage.searches.remaining` and
`usage.searches.period` from `/api/account`, for the account or, signed out,
for the browser, and the bar is `remaining / limit` from the same answer; the
page knows no plan's limit and subtracts nothing. An allowance of up to ten is
drawn one step a search, so Free's three read as three; a larger one is a
single smooth fill. Whatever is left is the accent blue at every count — the
shrinking fill is the signal — an empty allowance is the bare grey track, and
no count is ever shown in a warning colour. The bar is decoration
(`aria-hidden`); the words are what assistive technology reads.

The bar is a level, not an activity: it holds still, inset on its own track.
While a search runs it and the words give way to the progress hairline along
the box's edge; when the search is over the page reads `/api/account` again
and shows the server's new count, and a screen reader hears it once after the
results. If the account cannot be read, neither bar nor number is shown.

Fynd never sees a card. The shopper types their card on Stripe's own
pages, and changing a card, switching plan, downloading an invoice and
cancelling all happen in Stripe's billing portal. There is no billing
screen in this repository, on purpose: a second place to type a card is a
second place for one to leak, and a second copy of a subscription's state
is a second thing to be wrong.

### The rule the whole design rests on

**A plan is raised or lowered by a signed Stripe webhook, and by nothing
else.**

Not by the checkout endpoint, which only opens a session. Not by the page
the shopper lands on afterwards. Not by any request a browser can make.

`/api/account` is the only endpoint the interface reads a plan from, and
it is `GET`-only — there is no write path to answer. The plan on a user
record is not a field anything assigns: `api/_users.js` recomputes it from
the stored subscription on every write, so even a call site that tried to
set one would get back the plan the subscription actually justifies.

That is what makes the success URL harmless. `?checkout=success` is worth
one sentence on screen — "confirming your payment" — and the page then
re-reads `/api/account` until the server changes its mind. Loading that
URL by hand does the same thing and finds the same answer: the plan you
actually have.

Which Stripe statuses entitle anything is one list, in `api/_plans.js`:

| Status | Plan |
| --- | --- |
| `active`, `trialing` | the plan the subscription's price maps to |
| `past_due`, `unpaid`, `incomplete`, `incomplete_expired`, `paused`, `canceled` | Free |

`past_due` being Free is deliberate: a card that stopped working stops the
paid allowance rather than running it on credit. The status is kept and
shown, so the account page says *why* — "your last payment failed, update
your card" — instead of downgrading in silence. A subscription set to
cancel at period end stays `active` until the period ends, which is what
the shopper paid for; the plan drops when Stripe says `canceled`, not when
they press the button.

### Setting it up in Stripe

All of this in **test mode** first. The deployment reports which mode it
is in, and the pricing page says so on screen.

**1. Two products, two prices.** In the Stripe dashboard, *Products → Add
product*:

| Product | Price | Billing period | Currency |
| --- | --- | --- | --- |
| Fynd Pro | 14.99 | Monthly, recurring | USD |
| Fynd Max | 39.99 | Monthly, recurring | USD |

Copy each price's id — it starts `price_`, not `prod_`. The **price** id
is what Fynd needs; the product id is not used.

**2. One webhook endpoint.** *Developers → Webhooks → Add endpoint*:

```
https://your-app.vercel.app/api/stripe-webhook
```

Subscribe it to exactly these six events:

```
checkout.session.completed
customer.subscription.created
customer.subscription.updated
customer.subscription.deleted
invoice.paid
invoice.payment_failed
```

Then copy that endpoint's **signing secret** (`whsec_…`). It is on the
endpoint's own page and is not the API key.

**3. Turn on the billing portal.** *Settings → Billing → Customer portal*,
and save it once. Until that is done, "Manage subscription" answers 502 —
the endpoint says `portal-not-configured` when Stripe gives it that
reason.

**4. A database.** Accounts, subscriptions and usage counters have to
outlive a request. Attach Vercel KV to the project (*Storage → Create →
KV*) and Vercel sets `KV_REST_API_URL` and `KV_REST_API_TOKEN` itself; an
Upstash Redis database works too, through
`UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN`.

Without one, the store falls back to memory. That is right for local
development and for the tests, and wrong for anything else: a
subscription somebody paid for would vanish when the function instance is
recycled. `/api/account` reports `storage.durable: false` and both billing
pages say so on screen.

**5. The variables.**

```sh
vercel env add STRIPE_SECRET_KEY production      # sk_test_… for now
vercel env add STRIPE_WEBHOOK_SECRET production  # whsec_…
vercel env add STRIPE_PRICE_PRO production       # price_…
vercel env add STRIPE_PRICE_MAX production       # price_…
vercel env add AUTH_SECRET production            # 32 random bytes, hex
vercel --prod                                    # redeploy so they take effect
```

Generate `AUTH_SECRET` rather than choosing it:

```sh
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Environment variables apply to the next build, not the running
deployment, so the redeploy is not optional.

**6. Check it from outside.**

```sh
./scripts/verify-billing.sh https://ai-clothes-application.vercel.app
```

It confirms an anonymous visitor is on Free with the right allowance,
that all three plans are priced and purchasable, that the deployment is
in test mode, that a webhook secret and a durable store are configured,
that `/api/checkout` refuses a caller with no account, and that
`/api/stripe-webhook` refuses both an unsigned delivery and a wrongly
signed one. It creates nothing at Stripe and charges nothing.

**7. Buy something, with a test card.** Sign up on `/account.html`, go to
`/pricing.html`, press **Get Pro**, and pay with `4242 4242 4242 4242`,
any future expiry, any CVC. You should land back on the pricing page,
see "confirming your payment" for a second or two, and then see Pro.

Stripe's CLI is the fastest way to watch the other half:

```sh
stripe listen --forward-to localhost:3000/api/stripe-webhook
stripe trigger customer.subscription.deleted
```

### Where the money and the state actually move

```
  the shopper presses "Get Pro"
        |
        v
  POST /api/checkout            plan: "pro" — a name, and nothing else.
        |                       The price is looked up server-side from
        |                       STRIPE_PRICE_PRO, so a page cannot
        |                       re-price its own checkout.
        v
  Stripe Checkout               the card is typed here, on Stripe's
        |                       domain. Fynd never receives it.
        v
  the shopper lands on /pricing.html?checkout=success
        |                       ...which grants nothing. It re-reads
        |                       /api/account and waits.
        |
  meanwhile, server to server:
        |
  POST /api/stripe-webhook      signature verified against the raw bytes
        |                       with STRIPE_WEBHOOK_SECRET
        v
  the event id is claimed       an atomic set-if-absent. A duplicate
        |                       delivery loses the claim and stops.
        v
  the price id decides the plan the account is on
        |
        v
  /api/account now says Pro, and /api/search and /api/interpret meter
  against 100 searches and 1,000,000 tokens a month
```

### Duplicate deliveries, and events that arrive out of order

Stripe delivers at least once and retries anything it did not hear a 2xx
for, so the same event arrives twice often enough to plan for. Three
separate mechanisms, because they fail in different ways:

- **The same event twice.** The event id is claimed with a set-if-absent —
  an atomic write, not a read followed by a write, so two deliveries
  landing at the same moment on two instances cannot both proceed. Ten
  simultaneous copies of one delivery apply once; `scripts/test-stripe.js`
  fires exactly that.
- **A delivery that fails halfway.** The claim is released and a 500 is
  returned, so Stripe's retry is a real attempt rather than one this
  endpoint has already promised to have handled.
- **An older event behind a newer one.** Deliveries are not ordered: a
  `created` can land after the `deleted` that followed it. Every stored
  subscription carries the timestamp of the event it came from, and an
  older one is dropped. A late `created` cannot resurrect a cancelled
  plan.

### Accounts

Fynd had no accounts before this, and the site's own copy says "no
filters, no account". That is still true for searching. An account exists
for one reason: a subscription has to belong to somebody a webhook can
find later.

- Anonymous visitors are on Free, metered per browser by an opaque device
  cookie — and, for a client that ignores cookies, by a hash of its
  address and user agent, so the allowance is not bypassed by ignoring
  `Set-Cookie`. Neither is airtight and neither needs to be: metering the
  free tier is about the API bill.
- Signing in is `email` and `password`, hashed with scrypt from node's own
  crypto, salted per password, compared in constant time. A wrong password
  and an address with no account give the same answer in the same time.
- The session is an HMAC-signed, `HttpOnly` cookie. No script on the page
  can read it, so no script can leak one. Cross-site it is
  `SameSite=None; Secure` — which is what the Pages-to-Vercel deployment
  needs — and `SameSite=Lax` when the site and the functions share an
  origin.

The Stripe customer id is stored against the user **and** indexed back to
it, because a webhook knows a customer and nothing about Fynd. The
customer is created before the checkout starts, so no event can arrive
naming a customer nothing can resolve, and a customer is never moved to a
different account.

### Why there is no `stripe` package

This repository has no build step, no `package.json` and no
`node_modules`: the site is files, and `node scripts/…` runs the tests
with nothing installed. `api/_stripe.js` calls Stripe's REST API with the
same `fetch` already used for OpenAI and the product source, and verifies
webhook signatures with `node:crypto`.

What that costs is that the request encoding and the signature scheme are
written out rather than imported. Both are small and specified, and
`scripts/test-stripe.js` covers them — signing its webhook payloads with
`crypto` directly rather than with the module that verifies them, so a
bug that made both sides agree on the wrong scheme would still fail.

### Testing it

```sh
node scripts/test-stripe.js
```

Offline, with no key, no Stripe account and no network. It drives the
real endpoints with Stripe's HTTP API stubbed at the `fetch` boundary:
signature verification and its refusals, a Pro checkout, a Max checkout, a
cancelled checkout, cancellation, cancel-at-period-end, a failed payment
and its recovery, a plan change made in the portal, duplicate and
concurrent and out-of-order deliveries, the customer mapping, the account
endpoints, and every way a browser might try to grant itself a plan.

`node scripts/test-ui.js` covers the pricing and account pages in a real
browser, including that landing on `?checkout=success` with the server
still saying Free leaves the page saying Free.

### When something is not working

| What you see | What it is |
| --- | --- |
| The pricing page says the paid plans cannot be bought here | `STRIPE_SECRET_KEY` is not set on the running deployment. Variables apply to the next build — redeploy. |
| Checkout answers 503 with `no-price-id` | `STRIPE_PRICE_PRO` or `STRIPE_PRICE_MAX` is missing. A plan with no price is never sold at some other price. |
| The checkout completes but the plan never changes | The webhook is not reaching Fynd, or is being refused. Check *Developers → Webhooks* in Stripe for the delivery and its response, then the function logs. |
| The webhook answers 400 `Raw body unavailable` | Something parsed the body before the handler saw it, so the exact bytes Stripe signed are gone. `api/stripe-webhook.js` turns body parsing off with its `config` export; a host that ignores it needs its own equivalent. |
| The webhook answers 400 `Signature verification failed` | `STRIPE_WEBHOOK_SECRET` does not match this endpoint. Test and live endpoints have separate secrets, and it is the endpoint's signing secret, not the API key. |
| The webhook answers 503 | `STRIPE_WEBHOOK_SECRET` is not set at all. |
| "Manage subscription" answers 502 `portal-not-configured` | The customer portal has not been saved once in the Stripe dashboard, per mode. |
| A plan is right and then wrong again later | No durable store: state is in memory and the instance was recycled. `verify-billing.sh` reports this. |
| Sign-in answers 503 `no-auth-secret` | `AUTH_SECRET` is missing or shorter than 16 characters. |
| Everything answers 403 | The Origin is not allowed — set `ALLOWED_ORIGIN` for a frontend on another host. See [Cross-origin access](#cross-origin-access). |
| From another origin, a signed-in action fails with "Request header field x-fynd-csrf is not allowed" in the console | The preflight answer is not listing the CSRF header. `api/_cors.js` sends it to every allowed origin; check nothing in front of the function (a proxy, a `vercel.json` header rule) is replacing `Access-Control-Allow-Headers`. |
| Signed in on the Pages site, signed out again on the next page | The browser is refusing the Vercel session cookie as third-party — Safari, Brave, Incognito. Use the Vercel copy for accounts. See [Cross-origin access](#cross-origin-access). |

The function logs name which variables the running deployment can see —
states only, never values. See `api/_env-report.js`.

### Before taking real money

- Swap `STRIPE_SECRET_KEY` for the live key, and `STRIPE_PRICE_PRO` /
  `STRIPE_PRICE_MAX` for prices created in live mode. Test-mode price ids
  do not exist in live mode.
- Add a **live-mode** webhook endpoint and use *its* signing secret. Test
  and live endpoints are separate objects with separate secrets.
- Turn the customer portal on in live mode too; it is configured per mode.
- Attach a durable store, if you have not. `verify-billing.sh` will tell
  you.
- Re-run `./scripts/verify-billing.sh` against production. It fails on a
  live key, which is what you want right up until the moment you do not.

## The product catalogue

Every product, demo or real, is normalised by `assets/products.js` into one shape:

```
id, name, brand, price, productUrl, imageUrl,
category, styles, occasions, fits, colors, sizes
```

Feeds disagree about field names, so `style`/`styles`, `color`/`colors`,
`url`/`productUrl`, `image`/`imageUrl` and similar are all accepted; `"$49.90"`
parses to a number and `"S,M,L"` to a list. Records missing a name or brand are
dropped rather than throwing, and only `http(s)` links survive.

Swapping the demo catalogue for real data is one call:

```js
Products.load(DEMO_PRODUCTS);          // this repo's demo data
Products.load('/api/products.json');   // a URL returning JSON
Products.load(() => queryDatabase());  // a function or promise
```

The interface subscribes to the store, so the Search page's matching
vocabulary rebuilds from whatever arrives. Unfamiliar colours and
garment categories fall back to neutral artwork rather than breaking.

### What a catalogue card may claim

`scripts/audit-catalog.js` re-proves every field a card shows, for every row,
from the row itself. Run it on its own to see each row's verdict
(`node scripts/audit-catalog.js`):

| Field | Proved by |
| --- | --- |
| Photo | `catalogRowIdentity` in `fetch-catalog-images.js`: its `imageEvidence`, or the listing's code in the photo's own URL |
| Price | `catalogRowPrice` in `fetch-catalog-prices.js`: a linked row may carry a price only with `priceEvidence` |
| Name | `identity.name`: the title in the store's own product record, the product's own URL slug word for word, or the listing tools that verified the row |
| Brand | `identity.brand`: the store's photo of the product filed under the brand's name, the product's URL slug opening with it, or the verifying tools |
| Link | An http(s) listing whose URL names a product by code or handle |

A brand nothing proves is `null`. It is never guessed, and the store a listing
is on is not taken to be its maker. The card then names the store's address on
its top line, which is what the card already does for a source that names no
brand. A row whose name nothing ties to its listing keeps no `identity` note.

The `sample-` rows were drafted as invented products, with invented brands
like "Northfold" and "Halden" and demo prices. They were later tied to real
listings and photos by `fetch-catalog-images.js --discover`, which kept the
invented name, brand and price. They have since been corrected from what each
row's own evidence says. `scripts/fixtures/catalog-as-drafted.js` keeps the
drafted version, only so the discovery tool's tests can run against the rows
they were written around (via `FYND_CATALOG`). The shipped catalogue is never
written by those tests.

## The demo video

The Search page carries a short film directly under the search (`#demo` in
`find-clothes.html`; it was on the home page until fit took that
place, and `scripts/record-demo.js` records on and writes to the Search page,
named once as `DEMO_PAGE`): Fynd used for four genuinely different shopping problems, one
after another, with a calm narration, in about 55 seconds. The point it makes:
you know what you want but not where to find it — describe it, and Fynd finds
it. It steps aside as soon as a real search starts, because the results take
its place.

The film is cut from one real recorded session (below). Every request, result,
photograph, price, retailer and retailer page in it is from that session; what
the film adds is what an editor and a motion designer add — framing, timing,
type, and how one moment becomes the next. Nothing in it that looks like Fynd or
a store is drawn.

| | Request typed | What the film does | Narration / caption |
| --- | --- | --- | --- |
| Opening | | a quiet field of the session's own product photographs drifts in depth; the real search field opens out of it and the homepage resolves around it | "Ever know exactly what you want, but not where to find it?" |
| Everyday | "black oversized hoodie under $80" | the request is typed for real; its words lift out of the page as type (BLACK / OVERSIZED / HOODIE / UNDER $80) and release on Search; the real results rise into place; the chosen card lifts, becomes the subject with its brand, name and price, and its frame opens onto the store's own page | "With Fynd, you just describe it." · "It searches real stores, and brings back what matches." · "Pick one, and you're right at the store." |
| Another category | "lightweight jacket for fall under $150" | the hoodie grid stays, ghosted, under the real search field floating above it; on Search the grid re-forms as jackets | |
| Hard to find | "BAPE shark hoodie under $400" | close on the field; a dark stage opens from the Search button, BAPE; the real results rise out of it; the listing on black; its store | "Even the pieces that are hard to find." |
| A particular style | "sage green linen midi dress under $120" | softer: the request's attributes in quiet type, the results settling, the dress, its store | "Down to the exact color and fabric." |
| Close | | the four requests as they were typed, then the four products they found, then the mark, then white | "Describe what you want. Fynd finds it." |

### The film

`scripts/demo-film.js` draws it, frame by frame, with a Skia canvas
(`@napi-rs/canvas`, Inter from `@fontsource/inter`) from the session footage
in `assets/demo/footage/`, and pipes the frames to ffmpeg. The camera is gentle
(pushes of a few per cent; the BAPE close-up is the strongest), moves are eased
on cubic-Bézier curves, and anything that moves is drawn with true motion blur:
several renders inside the frame's shutter, averaged. Mostly cuts and
dissolves; no glitches, whip pans or fake 3D. Holds — a moment kept on screen a
little longer so a word can be read — freeze a real frame; they never invent
one.

What it holds itself to, checked by `node scripts/test-demo-film.js`:

- 50 to 60 seconds, both shapes; the four requests, in order, each typed,
  searched, answered, one chosen and opened, one after the other;
- every frame of a store page comes from that store's window in the session,
  and stops at the last frame of the store's own page (`stores[k].until`,
  measured: the session logs leaving a few frames after the page has gone);
  the recording report says each of those pages was verified on camera, with
  no challenge or block page;
- the large product photographs are the phone session's own results frames
  (twice the pixels, and no pointer over them);
- the narration never overlaps and ends before the film does, and the closing
  type changes on the word it is set to.

Two notes on the phone film. The phone's Target page was still loading when it
was filmed, so the phone film shows the same Target page from the same
session's desktop recording. The Gap and Old Navy pages squeeze their product
titles into a one-letter column at that width; the frame starts just right of
it. Target's store-location bar (a delivery postcode) is kept out of frame in
both films.

The moments the cut is built on — the last key, the frame Search was pressed,
the first live results, the click, each store's window — are measured from the
session and written in `FORMATS` at the top of the script, with the keystrokes
the sound follows in `footage/*.keys.json` (each frame where the typed text
grows). A new recording is a new session: copy its videos (video only) and
timelines into `assets/demo/footage/` as `*.session.mp4` / `*.session.json`,
measure those moments again, and cut it.

```sh
node scripts/demo-film.js                    # both films, finished, into assets/demo
node scripts/demo-film.js --only=mobile      # one
node scripts/demo-film.js --stills=12,36.5   # PNG frames, to look at
node scripts/demo-film.js --master=DIR       # the picture only, to review
node scripts/demo-film.js --from-master=DIR  # finish from that picture
node scripts/test-demo-film.js               # the checks above
```

### The session

The session the film is cut from is recorded by `scripts/record-demo.js`: each
search, the request is typed at a person's pace, the site's own "Searching…"
state, the real results, and one product opened at its retailer — the
retailer's own page, in the new tab the link opens. A different retailer each
time wherever the results allow.

Product sources have bad minutes — offer lookups aborted at the time budget, a
search that times out — and a page that comes back one product short for that
reason says nothing about the request. So each slot, in `SEARCHES` at the top of
`scripts/record-demo.js`, gets its answer in this order:

1. its request, exactly as written;
2. the same request again, up to twice, after 3 s and then 7 s — only when the
   search endpoint's own diagnostics say the source was unsteady (offer or
   seller lookups aborted or failed, lookups out of time, the search out of
   time, a 5xx). A retry forgets the cached search and the allowance, and keeps
   the offers the provider really answered, so its time goes on the ones it did
   not. A search that simply found too little is not retried;
3. equivalent wordings of the same shopping intent, each with the same retries:
   for the hoodie, "black oversized pullover hoodie under $80", "black oversized
   hooded sweatshirt under $80" and "black baggy hoodie under $80". The
   narration stays as it is;
4. for the later three slots only, an alternative piece that is the same kind
   of problem (Levi's 501s and a Ralph Lauren cable knit behind the BAPE hoodie;
   a black satin slip dress and a vintage Burberry trench behind the linen
   dress). The later slots' narration names no request, so it is true
   whichever one runs.

Every attempt is held to every check below; nothing is lowered along the way,
and the minimum stays at four products. If no attempt passes, nothing is
written, and the run lists every attempt and why it was not used.

Every run ends with a recording report, printed and written to
`assets/demo/demo-report.json`: for each search, what was meant, what was typed,
whether it needed a retry or an equivalent wording (and why), and the product
and retailer each recording opened, then the finished lengths.

The words are spoken and shown in a thin strip along the bottom edge, so the
video reads the same with the sound off, and the same lines are its captions
track. Under the narration, a quiet score written for the video (below); no
overlays on the page, no drawn products.

### It is a real search

`scripts/record-demo.js` serves this repository locally, points the page at the
repository's own `/api/interpret` and `/api/search` handlers, and runs them with
your `.env` — the same code and the same product source the live site uses. The
products in the video are the real listings those searches return, with their
real photographs, prices and retailer links.

The script refuses to record anything less. Before a frame is recorded it
checks, in the page itself, for every search: that at least four products came
back, that they are four different products and not one repeated, that every
one is a real listing with a retailer link, and that every photograph actually
loaded at product-photo size. A request that names a brand (BAPE, Levi's, Ralph
Lauren, Burberry) is only used when at least four of its results are that brand,
and only one of those is ever clicked. Each product's retailer page is opened
off camera, under the same test the camera applies (below); a page that blocks
automated browsers, errors, comes up blank or arrives too slowly is noted, and
only products whose page did open are ever clicked. The same
photo checks run again on camera.

The searches are made once, off camera, and saved to
`assets/demo/demo-search.json`, with any request that was passed over and why.
Both recordings — desktop and the phone layout — are made from those saved
answers, so they show the same products, and `--replay` re-records from them
without searching again. The "Searching…" state on camera is the page's own,
held to about a second and a half. Each search starts from an untouched
allowance in the in-memory usage store (KV settings are dropped from the
process), so the recording never touches production state.

Every click in the video reaches its retailer's page on camera. A retailer page
is held to one test wherever it is checked — in the first pass, in a preflight
just before each recording, and on camera: it arrives within 6 seconds, is not a
block, challenge, error or blank page a moment later, and is still itself after
being held for about two seconds. The preflight opens every candidate page again
in a tab shaped like the recording's own (a phone's, for the phone layout), and
only products that passed both the first pass and the preflight may be clicked,
preferring a retailer not yet shown in the video. If a page still does not show
when its product is clicked, that click is cut from the video, the shop is not
tried again anywhere in the run, and another verified product from the same
search is taken — the search itself is kept. If no product in a search reaches
its page within three tries, nothing is written.

No retailer can stall a recording. Every step of a retailer check has a hard
limit — navigation, the page appearing, each read of the page, opening and
closing its tab — and so does each whole check (12 s) and each whole run of
checks. A page that runs out of time, or stops responding (a script holding its
main thread, say), is a failed retailer: excluded, and the next one is checked.
The preflight says so line by line: `mobile preflight 3/16: checking
shop.example`, then `mobile preflight 3/16: timed out — excluded: shop.example
(…)` or `passed — shop.example`. The video shows the retailer's
tab for 1.8 seconds once the page has arrived; the wait for it to arrive is cut,
and the page is still checked at the end of the full 2.1-second hold, after the
video has moved on, so nothing shown can be a page that failed. The check that
every product on camera is real and every photo loaded runs while the results
are looked at and the retailer's page is open, rather than holding the camera
on a still page; a failure still stops the run with nothing written. The recording report lists, per search and per layout, the product and
retailer opened, any product the preflight left out, and any click that was cut,
and ends by saying whether every click reached its retailer. The note under the
video on the
Search page, and the video's label, are rewritten by the script with the requests
and the date of the searches, since prices and stock move on after a
recording. The script prints the finished length and says so if it falls
outside 50–60 seconds.

### Recording it

On a machine with network access and your `.env.local` or `.env`
(`PRODUCT_SOURCE` and its key; `OPENAI_API_KEY` for the AI interpreter). Both
are read, `.env.local` first, so a value there wins; `--env=FILE` reads one file
instead:

```sh
npm install                       # Playwright
npx playwright install chromium   # the browser it records with
npm run demo:record               # = node scripts/record-demo.js
```

Then cut the film from the new session (**The film**, above), watch both films —
with sound, without sound, and without reading the captions — and commit
`assets/demo/` and `find-clothes.html`.

```sh
node scripts/record-demo.js --replay        # re-record from the saved searches
node scripts/record-demo.js --only=mobile   # one shape (or --only=desktop)
node scripts/record-demo.js --stills        # a PNG at every beat, no video
```

It needs ffmpeg with libx264, libvpx-vp9, AAC and Opus, and the ffprobe that
ships beside it: ffmpeg encodes, ffprobe reads durations. `FFMPEG_PATH` points
at ffmpeg; ffprobe is found next to it (`C:\ffmpeg\bin\ffmpeg.exe` gives
`C:\ffmpeg\bin\ffprobe.exe`), or set `FFPROBE_PATH` if it lives elsewhere.
On Windows (PowerShell):

```powershell
$env:FFMPEG_PATH = "C:\ffmpeg\bin\ffmpeg.exe"
npm run demo:record
```

`node scripts/test-record-demo.js` checks those paths offline. The pointer paths,
typing rhythm and pauses come from a seeded generator, the narration is fixed,
and the saved searches pin the products, so the same inputs give the same video.

How it moves: the pointer travels on gentle curves, slow at both ends, with a
small overshoot on long moves, and takes the shape the page asks for — arrow,
text cursor over the box, hand over a product. Typing has an uneven rhythm with
a beat at each space. Scrolling is a real wheel gesture on desktop and a real
touch swipe on the phone layout, where taps show as a small soft dot, the way a
phone's own screen recording shows touches. The browser draws no pointer of its
own when headless, which is the only reason one is drawn.

### The narration

The lines in `assets/demo/narration/`, spoken by Kokoro v1.0 (voice
`af_heart`), a neural text-to-speech model run offline through sherpa-onnx. Each
line has its own pace, so the lines never share one cadence, and a sentence is
never cut in two (a synthetic voice drops its pitch at the end of anything it is
given); the closing line is two sentences with a breath between them, and its
captions are two cues, each where it is heard. "Fynd" is
spoken as "Find" — the voice has no entry for the brand and would guess — while
the captions keep "Fynd". Each line is finished the way a voice recorded close to
a good microphone is: a high-pass, a little body, its slight glassiness eased, a
de-esser, gentle 2:1 compression, every line set to -19 LUFS, and the few
stressed vowels that stand far above the rest held by a look-ahead limiter.
They are committed, so recording needs no speech model.
`scripts/demo-narration.py` makes them again if a line changes:

```sh
pip install sherpa-onnx soundfile numpy
# kokoro-multi-lang-v1_0.tar.bz2 from
# https://github.com/k2-fsa/sherpa-onnx/releases/tag/tts-models, unpacked
KOKORO_DIR=/path/to/kokoro-multi-lang-v1_0 python3 scripts/demo-narration.py
```

The film uses `hook`, `describe`, `results`, `pick`, `rare`, `exact` and
`finale`. The recorder's own lines stay for its raw session videos, where
"from different retailers" is only said when the products on screen link to
more than one shop; otherwise the shorter line is used.

### The music and the mix

`scripts/demo-audio.js` writes a score for each video from that video's own
timeline — when each line is said, and when each search is typed, made,
answered and opened at its retailer — rather than laying a loop under it. Soft
pads in D, close warm voicings with ninths and elevenths, a felt-on-glass note
now and then, and a little air; no drums, no lead melody, no build. It enters
softly under the first line; gains a little texture while a search runs; lifts
when results arrive (the chord opens, three quiet notes); rises by the smallest
step at each retailer; and comes home to D under the last line, ending in
silence so the looping player starts again from silence.

The voice comes first. The music starts to fall just before each line, sits
lower under it — its brighter layers lower still, and the whole bed eased around
2.5 kHz, so the words have the range speech is understood in to themselves —
and comes back over about a second after. The movement is drawn from where the
lines are rather than by a compressor listening to them, so nothing pumps. The
voice is set to -16 LUFS (ITU BS.1770, measured on the voice), the music about
10 LU under it between lines, and a true-peak ceiling of -2 dBTP keeps the
AAC (160 kb/s stereo) and Opus (128 kb/s stereo) encodes clear of clipping. The
last line is laid in 0.4 s before the cut back to Fynd, so it can finish with
music still under it. The captions are written from where each line is actually
spoken.

For the film, the score follows the film's own timeline instead
(`planFilm`): almost nothing under the opening question; a lift as each set of
results arrives; a single soft note when a product is chosen; a change of
colour as its store opens; the BAPE reveal the one modest high point; and a
calm resolution home that ends in silence, with no flourish. A little sound
design sits under it, all quiet and all from the edit: a soft tick at every
keystroke the film shows, a low tock on Search, a click on the chosen card, and
a breath of air under the larger transitions — ducked under the voice like the
music.

Every recording writes its timeline beside the video, so the sound can be made
again without recording again — the video streams are copied, not re-encoded:

```sh
node scripts/demo-audio.js --remix                 # both videos
node scripts/demo-audio.js --remix --stems=DIR     # and the voice and music stems, to listen to
node scripts/test-demo-audio.js                    # the checks: loudness, ducking, captions
```

### What it writes

| File | | |
| --- | --- | --- |
| `fynd-demo.mp4` / `.webm` | 1280 × 800, with narration and score, stereo | wide screens |
| `fynd-demo-mobile.mp4` / `.webm` | 800 × 1440 (400 × 720 at 2×), with narration and score, stereo | 1023px and under |
| `fynd-demo{,-mobile}-poster.jpg` | | the real results, shown before playback |
| `fynd-demo{,-mobile}.vtt` | | the narration as captions, timed to where it is spoken |
| `fynd-demo{,-mobile}.timeline.json` | | the film's timeline: when each line is said, each key typed and each search made, answered, chosen and opened; what the score is written to |
| `footage/fynd-demo{,-mobile}.session.mp4` / `.session.json` | | the recorded session the film is cut from (video only), and its timeline |
| `footage/fynd-demo{,-mobile}.keys.json` | | the keystrokes in that footage |
| `demo-search.json` | | the real searches both recordings were made from, with every attempt each took |
| `demo-report.json` | | the recording report: attempts, retries, equivalents, products and retailers opened, lengths |
| `narration/*.wav`, `narration/manifest.json` | | the spoken lines |

The narrow one is the site's real mobile layout, driven in a phone-shaped window
rather than cropped from the wide one. The two swap at 1023px, the site's own
tablet breakpoint.

Two codecs, because neither one alone reaches every browser: H.264 with AAC is
the format nobody has to be asked about, except that a Chromium built without
proprietary codecs — which is what most Linux distributions ship, and what this
repository's own test browser is — cannot play it at all. VP9 with Opus covers
those and is the smaller file, so the page lists the WebM first. The page starts
the video muted, as browsers require for autoplay; the player's own controls
turn the narration on.

### What the page does with it

`assets/demo-video.js` and a short inline script in `find-clothes.html` divide the work
by when the decision has to be made.

**Before the browser acts on the markup**, in the inline script: which of the two
recordings this screen gets, at the same 1023px the stylesheet reshapes the frame
at. A `poster` attribute is fetched the moment it is
parsed, and a `<source>` swapped after the player has chosen one is ignored, so
neither can wait for a deferred file. The frame is reshaped by the same line, so
the shape and the file cannot disagree and nothing jumps. (`media` on `<source>`
would be the declarative way to do this; browsers have never agreed on it, and
the one that ignores it hands a phone the wide file.)

**After the page has finished loading**, in `assets/demo-video.js`: whether to
play. The markup says `preload="none"`, so not one byte of video is fetched until
something asks for it; an IntersectionObserver, armed on the load event, is what
asks. Waiting for the load event keeps the video behind the stylesheet, the font
and the scripts the page needs to work at all — measured, `DOMContentLoaded` and
the load event are unchanged by the video's presence, and the request for it
starts after both.

Autoplay is attempted muted, and refused autoplay is not something to predict:
`play()` rejects, and the rejection is what puts the play button on screen. Two
readings are taken before even trying — a reader who asked for less motion, and
a connection asking for fewer bytes — and both mean the button instead. The
player's own controls are always present, so the keyboard path and the screen
reader path are the browser's, not a reimplementation. The video loops, and
scrolling away pauses it; a pause the page did not ask for is the reader's, and
after one the page does not touch the video again.

## Notes

- Typeface is Inter, loaded from Google Fonts.
- The demo video on the Search page is a recording of a real search on this
  site, made by `scripts/record-demo.js`; see **The demo video** above.
- Products without an `imageUrl` — every row but the UNIQLO one — render
  generated artwork built from CSS gradients and inline SVG. Set `imageUrl` on a
  product and it renders the photo; if that photo fails to load, the artwork
  returns.
- `price` carries an amount on a linked row only where one was read off the
  retailer's own page and tied to that exact product. L.L.Bean is `84.95`, from
  the offer on its JSON-LD product record; J.Crew is `98`, read off the figure
  in `div#productPriceSelectColors-CX449NA6434` — the colour that listing had
  selected — marked as its sale price under `AU763`. UNIQLO is `null` on
  purpose and renders none: its code appears in 17 elements of the rendered
  page, all images and preload links, and no figure on it can be tied to the
  product. The sample rows carry the demo's own prices and link to nothing, so
  nothing claims they were read from a retailer.
- `imageUrl` carries a photo only where one was verified against that exact
  listing; a row left `null` keeps its drawn artwork, which is the honest state
  rather than a placeholder.
- `imageEvidence` records *how* a photo was tied to its product, and only where
  the URL cannot say so itself. UNIQLO and J.Crew carry their listing's code in
  the image URL, so no note is written. L.L.Bean requests a Scene7 asset
  (`521659_32573_41`) whose name says nothing about product `129244`; the tie
  was made by that listing's JSON-LD product record naming sku `129244`, so the
  row records it. The `defaultImage` parameter in that URL also contains the
  code, but it names Scene7's stand-in image rather than the one requested and
  is explicitly not what vouches for the photo. The note is re-proved rather
  than trusted — a recorded sku must match a code in the row's own `productUrl`
  — and `assets/products.js` drops the field before anything renders.
- `priceEvidence` records *how* a price was tied to its product, and unlike
  `imageEvidence` it is written for every price with no exception: an image URL
  can carry the product's code and speak for itself, while `84.95` carries
  nothing. L.L.Bean's names the offer on that listing's JSON-LD product record
  for sku `129244`. It is re-proved rather than trusted the same way — the
  recorded sku must match a code in the row's own `productUrl` — and it never
  reaches the interface either. A price read off a selected variant records
  both halves, `{ via: 'dom-variant-scope', code: 'AU763', variant: '…' }`: the
  listing's code is what a shipped row is re-proved against, while the variant
  names which colour was on screen when the amount was read. A price whose
  evidence cannot be written as a note is refused by `writePrice` rather than
  written without one.
- `node scripts/fetch-catalog-images.js` fills the `imageUrl` of every row that
  carries a `productUrl`, by reading the photo off the listing the row already
  links to. It tries plain HTTP first; a page that gives up nothing — no
  candidates, or a `403` from its bot check — is then opened in a real Chromium
  through Playwright, which runs the page's scripts and reports its rendered
  metadata, JSON-LD, preload links, gallery images and the photos the page
  actually loaded. A retailer that refuses a bare client gets a real browser,
  never a guessed CDN URL.

  Four gates decide what may be written: the URL came out of that page
  (**found**), its host is the retailer's rather than an aggregator or a stock
  library (**sound**), it can be tied to *this* product — the listing's code
  appears in the image URL, or the JSON-LD record supplying it names a matching
  sku, or the page declares itself canonical for the listing (**this**) — and it
  answers `200` as an image both plainly and under the deployed site's `Referer`
  (**loadable**). A photo of a similar garment on the right retailer's own CDN
  fails the third gate and is refused. Anything that fails any gate leaves the
  row `null` and keeps its artwork.

  In the browser it answers a cookie wall (accept only — nothing is rejected,
  configured or submitted) and walks the page down so a gallery that loads on
  scroll actually loads before it is read.

  `--discover` is how a row with nothing behind it becomes photographable. Most
  of the catalogue is sample rows — names invented to give the demo something to
  search — and a sample row cannot be photographed, because there is nothing to
  photograph. So the listing is **found** rather than typed in: the product
  source the app already uses (the same one that answers `/api/search`, set by
  `PRODUCT_SOURCE` and its key) is asked for real listings, its link rule
  refuses aggregators, search pages, category pages and redirectors, and every
  listing that survives is put through the same four gates as any other row.

  It is asked **more than one way**. Packing everything a row knows into one
  query sends `"white relaxed oversized minimal sporty tee everyday weekend boxy
  cotton tee"`, which is not a query anyone would type and which a shopping API
  answers with nothing — or with an error, which is what most rows reported as
  `NO SOURCE`. The row's *name* is the query, so the source is asked for that
  first, then its plural, then the name with its category, then the name with
  one word dropped (`"Midi Skirt"`, `"Pleated Skirt"`), and only last for
  everything the row knows. Widening like that is safe because the gate
  downstream takes no title's word for anything: a candidate found by `"Pleated
  Skirt"` still has to establish `midi`. A form that throws no longer ends the
  row — the next one is tried, and a row where every form failed reports
  `SOURCE FAILED` with the error, which an unconfigured source (`NO SOURCE`)
  never was. Searches cost money, so the ladder stops once something is found.

  The first that clears them all **fills three fields of the row and no others**:
  `productUrl`, `imageUrl`, and the `imageEvidence` that ties the second to the
  first. A sample row's `id`, `name`, `brand`, `price`, `category`, `style`,
  `occasion`, `fit`, `colors` and `sizes` are the demo's own — "Tailored Wool
  Coat" by Halden is what that row means, and a row renamed after whichever shop
  stocked a match is no longer the row the demo was built around, with a price
  and a category now describing a product nobody chose. The evidence is not
  optional: a photo whose URL does not carry its listing's code cannot be
  re-proved without it, so a write that has neither is refused rather than
  shipped as a row `--coverage` will call unaccounted. (`--candidate --as` is the
  other mode, a deliberate hand-driven swap where the name and brand *do* move.)

  Ahead of those four sits the gate they cannot be: whether the listing is the
  **garment the row means**. A photo can be provably this listing's own and
  still be the wrong answer — asked for Kinfield's "Fleece Sweatpant" the source
  offered Aerie's "Street Trouser", which cleared every identity gate and was
  still the wrong trousers. So each candidate's title is read as a garment
  before its page is ever fetched — type from the head noun (a "ribbed knit
  skirt" is a skirt, not a knit), family, audience, fibre, and the descriptors
  that exclude one another — and compared with the row's own reading. A
  contradiction refuses on the title and costs no request — a mini answers no
  midi, a girls' skirt answers no adult-sized row, a trouser will not become a
  sweatpant further down the page.

  A word the row states that the title merely **does not say** is a different
  matter, and is settled in two stages. A shopping title is a headline, not a
  specification: "Aerie Real Soft Jogger" is a fleece jogger or it is not, and
  the title will never say. So the title stage marks `fleece` **pending**, the
  page is fetched, and the product's own JSON-LD record, description,
  attributes and material fields are read for it. The candidate passes only
  once **every** descriptor the sample row names is established, by the title or
  by the page — nothing waives that.

  What the page may answer with is the whole question, because a page says far
  more than it sells: a "you may also like: wool midi skirts" strip would prove
  `midi` about a garment that is not for sale there. Evidence is taken only from
  the product's own structured record, the page's own meta description, and
  blocks the page itself marks as this product's description, details,
  specification or composition — and recommendation strips, carousels,
  cross-sells, breadcrumbs, navigation, headers and footers are cut out first. A
  detail block that runs into one is read up to it and no further. Evidence can
  only ever *establish* a pending descriptor; it is never read for
  contradictions, since a size chart naming every length there is would refuse a
  skirt for being available in mini.

  The check is on meaning rather than spelling: `mid-length` establishes `midi`,
  "slim" establishes a tailored row, "merino" a wool one. It stays
  one-directional where the words are not guaranteed equivalents — `cotton` does
  not establish `poplin`, and generic `lyocell` does not establish `Tencel`,
  which is one manufacturer's. Sleeve, neckline and rise are exempt throughout,
  being words a title omits without it meaning anything.
  Brand is deliberately not compared — Kinfield, Northfold and Rue Nine were
  invented for the demo, and demanding the brand back would refuse every
  correct answer there is. Every candidate's verdict is printed with its
  reason, pass or refusal, because a gate whose reasoning is invisible cannot
  be corrected. A row that
  already carries a photo is never a target, which is what keeps a verified
  photo verified, and a photo another row already wears is refused, because two
  rows in one picture is the catalogue telling a lie about one of them. Nothing
  is written without `--write`, and a re-run re-derives what it wrote.

  `--coverage` answers the question that work is aimed at: how many rows carry a
  photo, how many link to a listing, and whether each still accounts for what it
  carries. It reads the catalogue and nothing else.

  When a retailer cannot be read at all, the row's product has to change
  rather than its photo. `--candidate <productUrl> --as <row-id>` tries a
  replacement listing through the same four gates and prints the row it would
  become — name, brand, `productUrl` and `imageUrl`, every field taken off that
  page rather than typed in — and `--write` then swaps all four together, so a
  row can never point at one product and picture another.

  It reports `VERIFIED` / `NO IMAGE FOUND` / `UNREACHABLE` per row and writes
  only with `--write`. A row that fails lists every candidate it found with the
  gate that stopped it, so a failure says what to fix rather than just that
  nothing worked. A row that already carries a photo is left alone unless
  `--refresh` is passed, so a working URL is never churned; `--no-browser`
  keeps it to plain HTTP. Run it from an ordinary connection — where retailer
  hosts are refused every row reports `UNREACHABLE` and nothing is written.
  `node scripts/test-catalog-images.js` covers all four gates and the semantic
  one without a network, driving the browser path against a local server that
  refuses plain HTTP and builds its gallery in JavaScript, and offering the
  semantic gate the wrong garments on purpose — a trouser for a sweatpant, a
  dress for a skirt, a jacket for a hoodie, a tote for a sneaker — as well as
  the awkward right ones it must not refuse.
- `node scripts/fetch-catalog-prices.js` fills the `price` of every row that
  carries a `productUrl`, by reading what the listing charges off the same page
  the photo came from. Plain HTTP first, then a real Chromium for a page that
  only prices itself after its scripts run.

  Four gates decide what may be written: the figure appeared on that page
  (**found**), it reads as an amount in a currency the page itself names
  (**money**), its own DOM or its own structured record ties it to *this*
  product (**this**), and something on the page says it is the amount charged
  rather than the one it is discounted from (**charged**). The third gate is
  the one worth stating plainly: a page that declares itself canonical for the
  listing has vouched for the *page*, and a product page renders many figures,
  so canonical says nothing about which of them is the price — it is not
  provenance here the way it is for an `og:image`. What counts is a
  `data-product-id` or an `itemprop` sku on the block the figure sits in, or an
  offer on a JSON-LD product record naming a matching sku.

  Then one rule over all four: if more than one distinct amount clears every
  gate, the run fails closed. A struck-through list price, a "4 payments of", a
  free-shipping threshold and a neighbouring product's price are each refused
  by name — but two figures that both survive mean the page has not said which
  one a shopper pays, and that is not a tie to be broken by picking the lowest.

  One thing does break a tie, and only one: a group page prices every colour it
  contains, so a figure tied to the variant the page has **selected** — read off
  a checked input, an `aria-selected` swatch or the URL's own variant parameter
  — outranks one tied only to the group all of those colours belong to. A cookie
  wall is full of checked boxes with code-shaped ids, so the consent widget is
  not a place a variant can be chosen: OneTrust's `ot-group-id-C0004` is refused
  both where the page is read and again at the gate, and the inspection prints
  what it ignored rather than letting a cookie category read as a colour. That is
  specificity about *which product*, not a preference about which amount; two
  figures at the same rank that disagree still fail closed, and a structured
  offer that disagrees with the rendered page does too.

  It reports `VERIFIED` / `AMBIGUOUS` / `NO PRICE FOUND` / `UNREACHABLE` per
  row and writes only with `--write`, always with a `priceEvidence` note.
  `--explain` prints every figure with the DOM that justified or condemned it,
  and `--explain --json` emits the same as a capture file. `--refresh` re-reads
  a row that already carries a price; `--no-browser` keeps it to plain HTTP.

  Every capture names the layer it was read through. Each row carries
  `readThrough: "plain HTTP" | "browser" | "nothing"`, each row's `trail.browser`
  is either the rendered read or the reason there wasn't one, and the capture as
  a whole carries `complete` and an `incomplete` sentence. A file that never
  reached a browser reads exactly like a page that renders no price, and those
  are opposite findings — so the capture says which it is rather than leaving it
  to be inferred from an absence.

  `--inspect <productUrl>` answers the question a capture cannot: it opens one
  page in Chromium and prints every figure on it with the ancestor chain above
  it, what the element is marked as, whether it is struck through or off-screen,
  which product codes its ancestry carries, whether it sits in a
  "you-may-also-like" block, and what each gate says about it — then what the
  run would write, which for a page that has not said is nothing. It reads no
  catalogue row and changes no file. `--inspect <url> --json` gives the same
  untruncated.

  `--inspect-data <productUrl>` answers the question after that one: when no
  element on the page can be tied to the product, does the page carry the price
  anywhere else? It opens the page, then reads the scripts it shipped, the
  application state left on `window`, the JSON it fetched while building itself
  and `performance.getEntriesByType("resource")`, and reports every place where
  this listing's code and an amount are fields of the **same record** — with the
  source, the record's path, the field, the currency and the product or variant
  code that tied it. One rule makes it worth anything: a document that mentions
  `429066` somewhere and `49.90` somewhere else is not evidence, because a
  catalogue response holds fifty products. It also reports what it set aside
  (anything under a `recommend`/`related`/`carousel` key), whether the listing's
  record names colour codes and whether a second record prices one of them, and
  what the normal gates would make of all of it. It writes nothing.

  A record that clears those gates becomes an ordinary candidate, `via:
  'data-product-record'` or, through the colour chain, `via:
  'data-variant-mapping'` — judged by the same `decide()` as every DOM figure,
  so a record that disagrees with the rendered page still fails closed.

  **A payload is never the shop.** A row is written from data only where the
  shop's own commerce response carries the amount, or where the page draws it
  somewhere a shopper can see, tied to this product. A hydration blob is built
  from the same source as the schema.org beside it and inherits its staleness,
  so one agreeing with the other is one source speaking twice — UNIQLO's page
  carries `7.90` in both and charges neither.

  **Carrying the product's id is what lets a record be considered, not what
  makes it true.** Payload sources are tiered by what they are: a `commerce-api`
  response the page fetched to price itself, `app-state` it hydrated from, and
  `markup` — schema.org in a `<script type="application/ld+json">`, written for
  crawlers, which nothing on the page reads and nothing breaks when it goes
  stale. Markup may *confirm* an amount that a source the page prices from also
  carries; on its own it answers nothing. UNIQLO's `@graph` ProductGroup names
  `E429066-000` and offers `7.90` on a page that charges something else, and
  that record is perfectly well-formed — which is exactly why the id being in
  it cannot be the test. Two authoritative sources that disagree still fail
  closed.

  `--version` says what a build is: a sha256 fingerprint of the file itself, the
  commit it came from, and every mode and option it has. A mode missing from
  that list is missing from that build, which is a faster answer than reading
  the source or the commit log.

  Options are read once into a parsed shape, in both spellings (`--flag value`
  and `--flag=value`) and any case, and an unrecognised option stops the run —
  being ignored would silently make it a different command. That is not
  hypothetical: `--inspect-api=<url>` was invisible to a scan for an exact
  string, so the flag was not there, so the run fell through to the ordinary
  verifier and priced a row off the page's markup. Each diagnostic now
  announces itself (`API INSPECTION — one endpoint…`), and `--help` lists them.

  **A written price is the selected variant's.** A product with
  variant-dependent pricing has no single price — UNIQLO prices colours of one
  sweater at `7.90` and `49.90` — so the row records what the listing offers
  when it is opened, and the evidence beside it names which variant that was.
  The strongest form of that evidence is a chain, written as
  `via: 'datalayer-variant-price'`: the shop's commerce response prices one
  variant, the page's analytics event names that same variant with the same
  amount, the product and legacy ids it belongs to, and the currency, and the
  figure on screen is that amount. The note keeps every link —
  `{ via, productId, l1Id, l2Id, communicationCode, currency }` — and a shipped
  row is re-proved against the `productId`, which is the one identifier the
  listing URL itself carries.

  Every link is required, and each missing one is a refusal with a name: an
  event that names a different product contradicts the commerce record rather
  than corroborating it and lends nothing, not even its currency; an event
  sharing the currency but not the amount says what units this item's prices are
  in, not that this is one of them; another variant's price is not selected
  because nothing names its units; and an analytics event cannot corroborate
  itself into a price, since the amount has to come from the shop's own commerce
  data. Schema.org may agree with the chain and never constitutes it.

  `--datalayer <productUrl>` dumps the page's `dataLayer` ecommerce events in
  full, lists every variant its data prices — so one cheap colour among dear
  ones is visible rather than inferred — and walks the chain link by link: the
  variant the event names, the amount the commerce response carries for that
  same key, whether that record names a currency, what the event calls the
  product, and whether the figure on screen is that amount. It ends with what
  the ordinary gates make of it, using the same functions the verifier uses, and
  writes nothing.

  That chain is how a missing currency can be supplied without assuming one. A
  record carrying an amount and no units may borrow a currency from another
  record **that names the same item and carries the same amount** — an analytics
  event for variant `05437392` saying `7.9` and `USD` is the same price said
  twice, once with units. A record that names the item and a currency but not
  that amount is reported and refused: it says what units this item's prices are
  in, not that this is one of them. Markup may supply neither. The currency may
  sit one level above the record it applies to (`ecommerce.currency` covers
  `ecommerce.items[]`), and the report says where it was found and whether it
  was carried or inherited.

  `--hunt <productUrl> --find 49.90,49.9` searches everything the page loaded —
  every response it fetched, every script it shipped, every state object on
  `window` — for the amounts named and for the listing's identities, including
  the other codes the page's own records tie to them. Each hit is reported with
  its exact JSON path, the record around it, the identity fields that record
  carries, whether that identity is this listing's, and the nearest currency
  field with its path. An amount is hunted in the shapes an API may carry it
  in, so `49.90` is also looked for as `4990` in cents — which is how a
  displayed price that appears in no payload turns up. Payloads that will not
  parse are read as text, with enough context to see what surrounds the number.
  It ends by answering four questions directly: does another response carry the
  amount tied to this product, is there currency metadata elsewhere in a
  payload that has it, does page state or a shipped script hold it, and does it
  appear only in another unit. Amounts come from `--find` — nothing about what
  a product costs is built into the tool — and a hunt decides nothing, prices
  nothing and writes nothing.

  `--inspect-api <endpoint> --for <productUrl> [--codes a,b,c]` reads one API
  response the way the page reads it: fetched from inside the opened page, so
  it carries the session, cookies and origin the retailer expects. It is a
  command of its own and answers from that one response — it never falls back
  to the page, its DOM or its JSON-LD. A missing or non-http URL stops the run
  with a non-zero exit rather than quietly becoming a catalogue verification, an
  endpoint that answers with a page (a bot wall, a redirect, a 404) is reported
  as exactly that and inspected no further, and a response that is itself
  schema.org is refused rather than reported as an endpoint's answer — markup
  cannot borrow a commerce API's authority by being served through its URL.
  It joins the variant records and the price map a commerce endpoint answers
  with (`result.l2s[*]` against `result.prices[...]`), showing which identity
  joined them. It reports
  every record carrying one of the listing's codes together with an amount, the
  other identities those records name (a legacy id in the URL is often not the
  id the API keys by), the colour and display fields, every amount-looking field
  with its path, and whether the endpoint carries a selling price for each
  identity — counting amounts kept in a map keyed by variant id, which is where
  a commerce API usually puts them. `--inspect-data` additionally audits each
  markup offer: an expired `priceValidUntil`, an out-of-stock `availability`, an
  amount on a variant rather than the group, and whether anything the page
  prices from corroborates it.

  `--inspect` also searches the rendered DOM for the listing's own code and
  reports every element carrying it, with the figures inside each — because when no
  price can be tied to the product, the next question is always whether the
  page names that product anywhere. An element carrying `E429066-000` whose
  subtree holds a figure *is* the price block; the code appearing nowhere in
  the body means no figure on that page can be tied by ancestry at all, and the
  inspection says which of those two it found.
  `node scripts/test-catalog-prices.js` covers the gates without a network,
  including both live shapes: UNIQLO's single hydrated figure sitting in no
  product's block, and J.Crew's `ProductGroup AU763` publishing `offers: []`
  behind five rendered figures, four of them marked as the current price.
- The catalogue is a small sample set plus three real listings; it is not real
  inventory.
