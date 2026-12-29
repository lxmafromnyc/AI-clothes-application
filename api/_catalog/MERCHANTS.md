# Merchant-supplied catalogues

A participating merchant can give Fynd its own products directly, as an
authorized export: a CSV or JSON file of rows, Shopify's own product CSV,
or a Google Merchant Center XML feed. Fynd checks every row, shows a dry
run, and writes a catalogue snapshot and a report only when a person asks
for it. A person reviews both before anything is committed. No feed
provider, paid catalogue or website reading is involved. A merchant's
file is the only source of its products.

## What a merchant must provide

1. **Written permission** for Fynd to list its products. It should say who
   grants it, the agreement it rests on, from when, until when (or that it
   is open-ended), and which fields Fynd may show beyond the core ones:
   `images`, `colours`, `sizes`, `price`, `stock`, `description`.
   Possessing a feed is not permission. Without the written permission,
   nothing is imported.
2. **An export**, in one of these formats. The config's `feed.format` names
   which one, and any other format is refused:
   - `product-feed-rows`: Fynd's row format (below), as CSV, TSV, JSON or
     JSON Lines.
   - `shopify-csv`: Shopify's own Products → Export file, as Shopify
     writes it, in either its older or newer column layout. The merchant
     also gives its product page address with `{handle}` in it, because
     Shopify's file has no page address.
   - `google-merchant-xml`: the RSS 2.0 or Atom feed the merchant already
     sends Google Merchant Center.
   - `fynd-catalog-feed`: Fynd's structured JSON (below).
3. **Its hosts:** where its product pages and photos live (https only).

Size labels in a feed are labels as sold. They are never read as
measurements, and they never make a product comparable. See [Sizing is
separate from listing](#sizing-is-separate-from-listing).

## What is reused

| Component | Role for a merchant |
| --- | --- |
| `import.js` | Reads the export: one row per variant (CSV, TSV, JSON array or JSON Lines), a Shopify export (`shopify.js`), a Merchant Center XML feed (`merchant-xml.js`), or the structured Fynd catalogue feed. Rows are grouped by `item_group_id`. A merchant whose config names a format has any other refused. |
| `product.js` | Checks every product: its code, name, URL, image hosts and line, and drops any field the authorization doesn't cover. |
| `sync.js` | Merges the export with the last snapshot. It refuses a malformed, truncated or mass-removing export, and any fixture. |
| `store.js` | Re-checks the committed snapshot when it loads. It refuses a fixture at the customer-facing path. |
| `search.js` | Search, filters (category, line, brand, colour, size, in stock), sorting and pages. |
| `scripts/sync-catalog.js` | The CLI, with `--merchant`. |

The merchant-specific parts are small:

- **`sources/merchant.js`:** builds a source from a merchant's config instead of code.
- **`merchants/index.js`:** the registry of listed merchants.
- **`api/_sizing/brands/merchant.js`:** serves a merchant's snapshot to Find Fit.
- **`shopify.js`:** turns a Shopify product export into the rows `import.js` reads.
- **`merchant-xml.js`:** reads a Merchant Center XML feed's items into the same rows. It is
  deliberately narrow, not a general XML parser:
  - It reads each `<item>` or `<entry>`, and each child element whose content is text or
    one CDATA section.
  - It decodes XML's five entities and numeric character references.
  - It skips a child element that holds elements of its own (`<g:shipping>`).
  - It refuses the whole file if it declares a DTD or an entity, uses any other entity, or
    doesn't declare Google's namespace.
  - It never reads attributes.

## The merchant config: `api/_catalog/merchants/<id>.json`

One reviewed file per merchant. `validateConfig` names every problem with it.

```json
{
  "format": "fynd-merchant",
  "version": 1,
  "id": "example-outfitters",
  "name": "Example Outfitters",
  "market": "US",
  "currency": "USD",
  "brands": ["Example Outfitters"],
  "productPages": { "hosts": ["www.example-outfitters.com"], "codeInPath": true },
  "imageHosts": ["images.example-outfitters.com"],
  "categories": { "Fleece": "sweatshirts-hoodies" },
  "feed": { "format": "product-feed-rows" },
  "authorization": {
    "grantedBy": "Name, role, at the merchant",
    "reference": "The agreement or written permission",
    "grantedAt": "2026-11-01",
    "expiresAt": null,
    "revokedAt": null,
    "licensedFields": ["images", "colours", "sizes", "stock"]
  }
}
```

- **`id`:** lower-case words joined by hyphens, 2–30 characters. It's both the snapshot's file name and the brand id Find Fit browses.
- **`brands`:** every brand the merchant may list. A retailer may list several. Each product names one of them, or may name none when there's only one.
- **`productPages.hosts`, `imageHosts`:** the https hosts the merchant's product pages and photos live on.
  - A page on any other host rejects its product.
  - A photo on any other host is dropped (the product stays).
  - With `codeInPath`, a page whose path doesn't carry the product code rejects its product.
- **`categories`:** optional. Maps the merchant's own category words to a Fynd category, checked before the general rules. Anything unmatched is filed under "other".
- **`feed`:** optional, but name it. `format` is the export the merchant supplies: `product-feed-rows`, `shopify-csv`, `google-merchant-xml` or `fynd-catalog-feed`. A file in any other format is refused. For `shopify-csv` only, `productUrl` is required: the product page address with `{handle}` once in its path, https, on one of `productPages.hosts`, with `codeInPath` true. For example, `"https://www.example-outfitters.com/products/{handle}"`.
- **`authorization`:** who granted the data, under what agreement, and from when to when. Nothing is imported or served outside those dates.
  - `revokedAt`: the date the merchant withdrew it, or null. From that day, the CLI refuses to import its exports (reason `revoked`), and its committed catalogue is served to no one.
  - **What takes effect by itself, and what needs a deployment.** A date already in the deployed config takes effect on that day with no change: `expiresAt`, or a `revokedAt` recorded in advance. Each request checks it, in every route: the brand menu, its search, the search across brands, a product by code, and its page.

    Anything new needs a reviewed change to `merchants/<id>.json`, deployed: a withdrawal the merchant gives today, a narrower set of licensed fields, or removing the merchant from `COMMITTED`. Until that change is live, the deployed config is the one enforced.

    A narrower licence takes the whole catalogue out of service until it is imported again (`store.js`).
  - `licensedFields` is everything beyond the core fields (code, name, URL, category, line).
  - Price and stock are kept only when licensed, and shown only for 48 hours after an import.
  - `--licensed` can narrow this list, never widen it.
- **`fixture: true`:** only for a test merchant. See [Test data never reaches customers](#test-data-never-reaches-customers).

## The export

### One row per variant (CSV, TSV, JSON array or JSON Lines)

A header row is required. `id`, `title` and `link` are required columns.

| Column | Meaning |
| --- | --- |
| `merchant` | optional; when given, must be the config's `id` |
| `brand` | one of the config's `brands` (may be empty when there is only one) |
| `id` | the variant's own ID (SKU), unique in the file |
| `item_group_id` | the product code: capital letters, digits and hyphens, 3–64 characters (`NW-HD-1001`) |
| `title` | the product name: plain text, ≤ 160 characters |
| `description` | optional, plain text, ≤ 2,000 characters (licensed: `description`) |
| `link` | the product page, https on a product-page host |
| `image_link`, `additional_image_link` | photos on an image host; the second may list several, comma-separated (licensed: `images`) |
| `product_type` | the merchant's category path, e.g. `Men > Tops > Hoodies` |
| `gender`, `age_group` | the sizing line: men, women, unisex, kids or baby |
| `color`, `color_code` | the colour's name and short code (licensed: `colours`) |
| `size` | the size label as sold: a label, never a measurement (licensed: `sizes`) |
| `price`, `sale_price` | `68.00 USD` (licensed: `price`) |
| `availability` | `in stock`, `limited`, `out of stock`, `preorder` (licensed: `stock`) |

### Shopify's own export (`shopify-csv`)

Shopify's file is turned into the rows above, then read the same way.

| Shopify column (older / newer layout) | Becomes |
| --- | --- |
| `Handle` / `URL handle` | the product: every row with the same handle. In capitals, it is the product's code (`loop-back-hoodie` → `LOOP-BACK-HOODIE`). A handle that isn't 3–64 lower-case letters, digits and hyphens refuses its product. It is never shortened or changed. |
| `Title`, `Vendor`, `Type` (else `Product Category`) | name, brand, category path |
| `Option1/2/3 Name` and `Value` | the option named Color/Colour is the colour; the one named Size is the size (a label). Other options aren't read. |
| `Variant SKU` / `SKU` | the variant's id |
| `Variant Price` / `Price`, `Variant Compare At Price` / `Compare-at price` | price, in the config's currency. A higher compare-at price makes the price a sale price. |
| `Variant Inventory Tracker`, `Qty`, `Policy` (or the newer names) | stock, only where Shopify tracks it. Above 0 is in stock. 0 or less is out of stock only when overselling is denied. Otherwise it isn't known. |
| `Image Src` / `Product image URL`, `Variant Image` / `Variant image URL` | photos, on the merchant's image hosts only |
| `Google Shopping / Gender`, `Age Group` | the line |
| `Status`, `Published` / `Published on online store` | a product that isn't active, or isn't published, is read as discontinued: never listed |
| `Body (HTML)` / `Description` | HTML: refused as markup and dropped with a note, never stripped |

Rejected rows are named by their line in Shopify's file.

### Google Merchant Center XML (`google-merchant-xml`)

Each `<item>` (or `<entry>`) is one row, its `g:` fields named as in the
row table above: `g:id`, `g:item_group_id`, `g:title`, `g:link`,
`g:image_link`, `g:additional_image_link` (repeatable), `g:product_type`,
`g:gender`, `g:age_group`, `g:color`, `g:size`, `g:price`, `g:sale_price`,
`g:availability` and `g:brand`. Any other field is ignored.

### Structured JSON

The Fynd catalogue feed (`format: "fynd-catalog-feed"`, `version: 1`) has one entry per product. Its colours, sizes and variants are given inside the entry. `source.merchant`, when given, must be the config's `id`. `complete: true` says the file lists every live product.

The fixtures in `scripts/fixtures/merchant/` are worked examples of both formats.

## What is refused, and how it's reported

- **Refused row by row, each with its reason:**
  - a row for another merchant
  - a product code not in the format
  - a second row with the same SKU
  - the same colour and size twice for one product
  - another brand for a product already seen
- **Refused product by product, naming the file rows it came from:**
  - a page off-host, or without its code
  - a name with markup
  - no sizing line
  - a brand the merchant may not list
  - a product listed twice in the structured JSON
- **Dropped with a note, keeping the product:**
  - an off-host photo
  - an unreadable price or sale price
  - any field the authorization doesn't cover
- **Refusing the whole import, so the last snapshot is kept:**
  - more than 10% of rows rejected
  - a complete export that would remove more than half the catalogue
  - an older export than the one already imported
  - an authorization that doesn't cover today

## Sizing is separate from listing

A merchant's product is listed whether or not Fynd can size it. Find Fit searches every listed merchant with Fynd's own sources in one request (`GET /api/size-recommendation?catalog=1`, `api/_sizing/brands` `browseAll`). Each merchant's answer is exactly what its own `?brand=` search answers. A product page two merchants both list is shown once, by the merchant listed first. The kept product is that merchant's own listing, with its own code, photo and link. Nothing is merged between merchants.

That search has no limit on how many brands it covers. Only its optional `ids` filter takes at most 100 ids. When the brands with a match would send more than 240 products between them, each sends its own best matches only: the same share for every brand, at least one. So every brand with a match is still in the answer, and it stays small. On one machine, 500 merchants answered in about 22 ms with 614 KB (`node scripts/bench-catalog-index.js --brand-counts …`; a local figure, not a deployment's). Sizing comes only from Fynd's sizing records, matched by brand, market and exact product code, and every size answer comes from the server's decision policy (`api/_sizing/decision.js`).

A size label is never treated as a measurement. A product with no record shows "No saved chart". Its sizing decision is `INSUFFICIENT_DATA` with reason `no-record`.

## The workflow (MVP, by hand)

1. **The merchant supplies an authorized export**, and the written permission it rests on.

2. **Write `api/_catalog/merchants/<id>.json`**, with the authorization as granted.

3. **Import it.** First check without writing anything:

   ```
   node scripts/sync-catalog.js --merchant api/_catalog/merchants/<id>.json \
     --file <export.csv> --complete --dry-run --report <id>-report.json
   ```

   The dry run reports:
   - the format it read
   - products read, rows rejected (each with its reason and its line), duplicates, products not live, and discontinued ones
   - the products it would add, update and remove, each removal with its reason
   - the licensed fields

   It prints these as plain lines and also as JSON. With `--report`, the JSON is also written to a file. Nothing else is written, and the raw export is never copied anywhere.

   **Give `--generated-at`** with the time the export was made (for example, when it was downloaded from Shopify or Merchant Center), unless it's a Fynd feed, which says so itself. A merchant's prices and stock are as old as its export, not as the sync that read it:
   - they're shown only while the export was made within the last 48 hours
   - an export that doesn't say when it was made never shows them as current, and the dry run says so
   - a generation time later than now is refused

   Then write the snapshot: run again with `--write` in place of `--dry-run`. This writes `api/_catalog/data/<id>.json` and `<id>.status.json`. Without `--write`, a run that would write there is a dry run, and says how to write it.

4. **Review the report and the snapshot's diff.** Check:
   - rejected rows and their reasons
   - the notes
   - coverage by category and line
   - a few products against the merchant's own pages

5. **List the merchant** in `api/_catalog/merchants/index.js` `COMMITTED`:

   ```js
   { config: require('./<id>.json'), committed: () => require('../data/<id>.json') }
   ```

   Then commit all three files in one reviewed pull request.

6. **Each refresh** repeats steps 3–4, with its own pull request.

## Test data never reaches customers

- **A test merchant is marked `"fixture": true`.** Its import is test data whatever the file says, and:
  - The CLI refuses to write its catalogue or status anywhere in `api/_catalog/data/`.
  - The registry refuses a fixture in `COMMITTED`.
  - The registry loads test merchants only from `FYND_TEST_MERCHANTS`, and ignores that variable in a deployment (`VERCEL` set, or `NODE_ENV=production`).
  - `store.js` refuses a fixture snapshot at the customer-facing path.
- **The fixtures themselves are clearly fake.** Their merchant and brand names start with "FIXTURE", and every host is on the reserved `.example` domain, which can never be a real site.
- **The test suite checks all of this** (`scripts/test-merchant-catalog.js`), and that no file in `api/` carries fixture data.
