# Extension fixtures

Invented pages for the Fynd extension's tests: `scripts/test-extension-extract.js`
(in Node, through a DOM) and `scripts/test-fit-panel-browser.js` (the Fit panel
in Chromium). Every page carries a FIXTURE banner. None is a copy of a real
retailer's page, and none of their measurements is a real product's.

- `variants-hoodie.html`: structured product data (a ProductGroup with size
  variants, colour and availability), a size picker, and a garment chart in
  centimetres whose headings say how each measurement is taken. Its sleeve is
  measured from the centre back: a chart read from a page never takes the
  shopper's answer for how its sleeves are attached, so a sleeve from the
  shoulder seam would never be compared, and its seam-to-seam shoulders aren't.
- `guide-hoodie.html`: the same garment chart as `variants-hoodie.html`, but
  inside a size guide built only when its "Size guide" button is pressed, as
  many shops do. Before that, the page holds no chart.
- `html-only-tee.html`: no structured data. The name, brand and sizes come
  from what the page shows. Its chart has an ambiguous value (`21-22`) and a
  blank.
- `not-a-product.html`: an article, with no product on it.
- `name-only-product.html`: a product page that names its product (title,
  `og:title`, heading, photo, https canonical address) and says it is one
  (`og:type` product), and gives nothing else: no structured data, brand,
  sizes or chart. The panel can't read its sizing, but can send it to Find Fit
  as a product alone.
- `name-only-category.html`: a category page shaped the same way (title,
  `og:title`, heading, https address) that says it is a collection (JSON-LD
  `CollectionPage`, `og:type` website). It is never sent as a product.
- `title-only-product.html`: a product page that names its product and says
  nothing of what kind of page it is (no `og:type`, product data, brand or
  sizes). Fynd can't tell it is one product, so it is sent only once the shopper
  confirms it.
- `category-nested-products.html`: a category page whose only structured data
  is an `ItemList` with Products nested in it, with two Product microdata tiles
  and an `og:type` of product. It is a list, never a product.
- `article-product-meta.html`: an article (JSON-LD `BlogPosting`) that also
  carries one Product, an `og:type` of product and `product:` price tags. It
  is an article, never a product.
- `product-collection.html`: a collection whose only structured data is a
  `ProductCollection` with a brand and sizes. It is a list, never a product.
- `category-main-entity.html`: a category page whose `WebPage` declares an
  `ItemList` of Products as its main entity, with an `og:type` of product. It
  is a list, never a product.
- `product-category-path.html`: a product page with one Product of its own,
  kept under a `/category/` address. It is a product: an address's words never
  outweigh the page's own product.

The panel suite also uses `scripts/fixtures/fit-panel/` (a garment chart, a
body chart, an unlabelled chart and a page with no chart).

Passing these tests shows the extension works on pages shaped like these. It
doesn't show that any live retailer's page works.
