# SEO and Schema

## name
seo-and-schema

## description
Verify SEO best practices and JSON-LD structured data for the Satyanarayan Jewellers shop. Covers titles/descriptions, OpenGraph/Twitter cards, canonical URLs, indexing/robots, sitemap entries, mobile-first and performance basics affecting SEO, and validation steps. Ensures structured data matches visible content, never fakes ratings/reviews/prices/offers, contacts/address/hours only from shop-config.js, canonical URLs follow the existing domain and trailing-slash pattern, and no secrets or API keys in client files.

## When to use
- Adding or updating meta tags (og:title, og:description, twitter:card) in index.html head
- Updating canonical URLs or sitemap entries
- Adding or modifying JSON-LD structured data in index.html
- Checking robots.txt and sitemap.xml for correct indexing controls
- Verifying mobile-first and performance basics for SEO
- Validating structured data against visible content and test assertions
- Ensuring contacts, address, hours only live in shop-config.js
- Verifying no secrets or API keys in client files

## Scope of Verification

### 1. Titles and Descriptions
- **og:title** (index.html:18): Must match visible page title and shop profile. Edits only via shop-config.js `name` field.
- **og:description** (index.html:19): Must accurately describe the page content and include relevant keywords (gold, silver, Cuttack, GST). Edits only via shop-config.js `tagline` field.
- **twitter:card** (index.html:27): Must be `summary_large_image` for product/collection pages. Must not be changed to `summary` or `player` without reviewing all card content.
- **Meta description** (if present): Should complement og:description and be within recommended length (150–160 chars).

### 2. OpenGraph and Twitter Cards
- **og:title** format: `"${shopName} — ${context}"` where shopName comes from shop-config.js and context describes the page purpose.
- **og:description** format: Describes live rates, showroom location, available features (charts, calculator, Mintu assistant), and geographic area.
- **twitter:card** content: Must be `summary_large_image`; the associated `twitter:title` and `twitter:description` should mirror og:title and og:description respectively.
- **og:image**: Should reference a valid image in `icons/` folder (e.g., `og-image.jpg`, `icon-512.png`). Never use inline base64 or data URIs.

### 3. Canonical URLs
- **Existing pattern**: `<link rel="canonical" href="https://satyanarayanjewellery.github.io/shop/" />`
- **Rule**: Canonical URLs must follow the existing domain and trailing-slash pattern: `https://satyanarayanjewellery.github.io/shop/`
- **Never**: Remove the trailing slash, change the domain, or add query parameters to the canonical URL.
- **Impact on SEO**: Canonical must match the final deployed URL after any GitHub Pages deployment. If the site moves to a custom domain, update both the canonical and the sitemap accordingly.

### 4. Indexing and Robots
- **robots.txt** (robots.txt): 
  - `Allow: /` — allow crawling of all public assets
  - `Disallow: /shop/admin/` — keep admin desk private from crawlers
  - `Allow: /shop/.well-known/security.txt` — expose security contact (RFC 9116)
  - `Sitemap: https://satyanarayanjewellery.github.io/shop/sitemap.xml` — reference the sitemap
- **Sitemap.xml** (sitemap.xml): 
  - Two entries: shop homepage (`/`) and legal.html (`/legal.html`)
  - Homepage: `changefreq: hourly`, `priority: 1.0`
  - Legal: `changefreq: yearly`, `priority: 0.4`
  - **Never**: Add new URLs without also updating the sitemap and re-verifying robots.txt
  - **Never**: Change `lastmod` format or priority values without a corresponding code change

### 5. JSON-LD Structured Data
- **Location**: `<script type="application/ld+json" id="store-structured-data">` in index.html head (line 37)
- **@context**: Must be `"https://schema.org"` — never change or add custom contexts.
- **@type**: Must be `"JewelryStore"` — the structured data describes the store, not individual products (product-level schema only with real positive price, see accuracy rules below).
- **name**: `"Satyanarayan Jewellers"` — sourced from shop-config.js `legalName`. Never hardcode elsewhere.
- **url**: `"https://satyanarayanjewellery.github.io/shop/"` — must match the canonical URL and deployed domain.
- **image**: `"https://satyanarayanjewellery.github.io/shop/icons/og-image.jpg"` — must reference an actual file in `icons/` folder.
- **logo**: `"https://satyanarayanjewellery.github.io/shop/icons/icon-512.png"` — must reference an actual file in `icons/` folder.
- **description**: Must describe the shop accurately and be sourced from shop-config.js `tagline`. Never fake or exaggerate capabilities.
- **PostalAddress**: 
  - `streetAddress`: `"Plot D37, Sector 7, Markat Nagar (CDA)"` — from shop-config.js address
  - `addressLocality`: `"Cuttack"` — from shop-config.js geo.locality
  - `addressRegion`: `"Odisha"` — from shop-config.js geo.region
  - `postalCode`: `"753014"` — from shop-config.js address.postalCode
  - `addressCountry`: `"IN"` — fixed, never change
- **hasMap**: Must be a Google Maps search URL for the showroom location. Format: `https://www.google.com/maps/search/?api=1&query=Satyanarayan+Jewellers%2C+Plot+D37%2C+Sector+7%2C+Markat+Nagar%2C+Cuttack+753014`
- **openingHoursSpecification**: 
  - Derived from shop-config.js `hours` object
  - Monday–Saturday: `opens "10:30"`, `closes "20:30"`
  - Sunday: `opens "11:00"`, `closes "18:00"`
  - DayOfWeek values: `["Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"]` and `"Sunday"`
  - **Never** hardcode opening hours outside shop-config.js
- **areaServed**: 
  - `{"@type":"City","name":"Cuttack"}` and `{"@type":"State","name":"Odisha"}` — from shop-config.js geo
  - **Never** hardcode areaServed outside shop-config.js
- **currenciesAccepted**: `"INR"` — fixed, from shop-config.js
- **paymentAccepted**: `"Cash, UPI, Credit Card, Debit Card, Bank Transfer"` — from shop-config.js social/payment methods
- **priceRange**: `"₹₹"` — fixed Indian price range indicator
- **sameAs**: Array of validated social/profiles URLs. Must only include real, verified URLs. Format example: `["https://whatsapp.com/channel/0029Vb9XXVnKgsNmtesNKy1A"]`
- **identifier**: 
  - `{"@type":"PropertyValue","name":"GSTIN","value":"21AFNPP7926E1ZC"}` — from shop-config.js gstin
  - **Never** omit or alter the GSTIN value
- **@id**: `"https://satyanarayanjewellery.github.io/shop/#store"` — must match the store's URL anchor pattern

### 6. Mobile-First and Performance Basics Affecting SEO
- **Mobile-first**: The shop is designed mobile-first; all meta tags and structured data must render correctly on narrow viewports (< 640px).
- **No inline base64 images**: Never use `data:` URIs for images in HTML, CSS, or JSON-LD. All images must be separate files in `icons/` or `catalog/media/`.
- **Performance**: Page weight is light; avoid heavy frameworks, inline styles, or render-blocking resources. All CSS is token-based in `admin/styles.css`; no raw hex values in components.
- **CSP compliance**: Meta tags in `index.html` head enforce Content Security Policy. Any new domain added to CSP `connect-src` must be a required domain only (no analytics, no third-party trackers).
- **Theme color**: `<meta name="theme-color" content="#070506">` — fixed, never change. Affects browser chrome on PWA install.
- **Manifest**: `manifest.webmanifest` must have `theme_color: "#070506"` and `background_color: "#070506"` matching the theme-color meta tag.

### 7. Validation Steps
- **Run npm test**: Executes the full 17-file test suite (220+ tests). Must pass before any commit.
- **Check structured data rendering**: Verify `renderStoreStructuredData()` outputs correct JSON-LD from shop-config.js profile.
- **Verify og:title/og:description**: The test `test/app-improvements.test.mjs:73-74` asserts these properties exist and have correct content.
- **Verify JSON-LD addressability**: The test `test/shop-profile-and-ops.test.mjs:273-285` asserts `id="store-structured-data"`, `"openingHoursSpecification"`, `"identifier":{"@type":"PropertyValue","name":"GSTIN"}` and availability mapping exist in the HTML.
- **Verify WCAG AA compliance in admin**: `test/admin-redesign.test.mjs` enforces WCAG AA 4.5:1 in both themes (`:root` Studio Onyx and `[data-theme='light']` Showroom Ivory). No raw hex colors in admin components.
- **Verify no secrets**: Run `npm run check:syntax` to ensure no API keys or credentials in client files.
- **Verify CSP**: Ensure `connect-src` in both `index.html` and `admin/index.html` only lists required domains (WS endpoints, REST APIs, approved CDNs).
- **Verify sitemap and robots.txt**: Run manual check or grep that sitemap.xml has correct URLs and robots.txt has the right Disallow/Allow patterns.

## Accuracy Rules (Strict — CI fails if violated)

1. **Structured data must match visible content.** The JSON-LD `@type "JewelryStore"` name, address, hours, and GSTIN must exactly correspond to what is rendered on the storefront. Do not create JSON-LD that claims capabilities or locations the live site does not show.

2. **Never fake ratings, reviews, prices, or offers.** Structured data must not include `@type "Rating"`, `@type "Review"`, or any offer/price schema that is not directly derivable from `catalog/products.json` with a real positive price.

3. **Product price schema only with a real positive price — never the `₹--` fallback and never zero.** If a product's `price` is 0, NaN, or negative, no price schema should be generated. Samples (`"sample": true`) must not have a real price assigned — the `sample` field must be explicit.

4. **Contacts, address, and hours only from shop-config.js.** The JSON-LD `PostalAddress`, `areaServed`, `openingHoursSpecification`, `currenciesAccepted`, `paymentAccepted`, and `sameAs` must all be sourced from `shop-config.js`. Never hardcode these values in `index.html`, `admin/app.js`, or any other client file.

5. **Canonical URLs following the existing domain and trailing-slash pattern.** The canonical URL must be `https://satyanarayanjewellery.github.io/shop/` with the trailing slash. Never remove the trailing slash, change the domain, or add query parameters.

6. **No secrets or API keys in client files.** No Google Analytics keys, Facebook Pixel IDs, or any other third-party tracking IDs in `index.html`, `admin/app.js`, or any JavaScript served to browsers. CSP whitelist only required domains.

7. **Sitemap and robots.txt consistency.** Any URL added to sitemap.xml must be disallowable or allowable per robots.txt rules. The sitemap reference in robots.txt must point to the current sitemap location.

## How to Verify Each SEO Element

### Meta Tags
- [ ] `og:title` renders correctly from shop-config.js `name` + page context
- [ ] `og:description` renders correctly from shop-config.js `tagline` + page purpose
- [ ] `twitter:card` is `summary_large_image`
- [ ] `twitter:title` and `twitter:description` mirror og:tags when present
- [ ] Meta description (if separate from og:description) is within 150–160 chars

### Canonical URL
- [ ] `<link rel="canonical" href="https://satyanarayanjewellery.github.io/shop/" />` present in head
- [ ] Trailing slash is present
- [ ] No query parameters or domain changes

### JSON-LD Structured Data
- [ ] `@context` is `"https://schema.org"`
- [ ] `@type` is `"JewelryStore"`
- [ ] `name` matches shop-config.js `legalName`
- [ ] `url` matches deployed domain with trailing slash
- [ ] `image` and `logo` reference files that exist in `icons/` folder
- [ ] `PostalAddress` values match shop-config.js address (streetAddress, addressLocality, addressRegion, postalCode "753014", country "IN")
- [ ] `hasMap` is a valid Google Maps search URL for the showroom
- [ ] `openingHoursSpecification` derives from shop-config.js `hours`
- [ ] `areaServed` derives from shop-config.js `geo`
- [ ] `currenciesAccepted` is `"INR"`
- [ ] `paymentAccepted` matches shop-config.js social payment methods
- [ ] `priceRange` is `"₹₹"`
- [ ] `sameAs` array contains only verified social URLs
- [ ] `identifier` has `@type "PropertyValue"` with `name "GSTIN"` and value from shop-config.js `gstin`
- [ ] `@id` matches `https://satyanarayanjewellery.github.io/shop/#store`

### Sitemap and Robots
- [ ] sitemap.xml has two entries: `/` and `/legal.html`
- [ ] Homepage: `changefreq: hourly`, `priority: 1.0`
- [ ] Legal: `changefreq: yearly`, `priority: 0.4`
- [ ] `lastmod` format is `YYYY-MM-DD`
- [ ] robots.txt has `Allow: /`, `Disallow: /shop/admin/`, `Allow: /shop/.well-known/security.txt`, `Sitemap: ...`
- [ ] No new URLs added to sitemap without corresponding robots.txt update

### Mobile-First and Performance
- [ ] All meta tags render correctly on viewports < 640px
- [ ] No inline base64 images in HTML, CSS, or JSON-LD
- [ ] CSP `connect-src` only lists required domains
- [ ] `theme-color` meta is `#070506`
- [ ] Manifest `theme_color` and `background_color` are `#070506`

## Common Issues & Fixes

**Q: og:title or og:description not updating when I change shop-config.js?**
- Ensure you are editing the `name` (for title) or `tagline` (for description) field in `shop-config.js`, not hardcoding the meta tag in `index.html`. The storefront reads these from the profile object.

**Q: JSON-LD missing GSTIN or opening hours?**
- Check that `shop-config.js` has the `gstin`, `hours`, and `geo` fields populated. The JSON-LD generator reads from `SJ_SHOP` / `SJShop` global, which is populated from `shop-config.js`.

**Q: Canonical URL lost trailing slash after deployment?**
- GitHub Pages on `main` branch always preserves the trailing slash for the repo root. If you see a missing slash, check that you haven't accidentally changed the canonical tag or that a redirect rule isn't stripping it.

**Q: Structured data test says "missing field" but shop-config.js has it?**
- Run `npm test` to refresh the full HTML output. The JSON-LD is generated dynamically from `shop-config.js` at page load — a browser refresh (or `Ctrl+Shift+R`) is needed after editing the config.

**Q: sitemap.xml not reflecting new pages?**
- Add the new page URL to sitemap.xml manually, then commit. The sitemap is not auto-generated — it is a shipped asset checked into `main`.

**Q: WCAG AA failure in admin redesign test?**
- Use design tokens from `admin/styles.css` only (no raw hex). Ensure text tokens clear WCAG AA 4.5:1 in both `:root` and `[data-theme='light']`. The five-section tab bar is desktop-only (`≥1024px`); the phone renders the section launcher instead.

## How to Run the Tests

```bash
npm test
```

This runs the full 17-file test suite including:
- SEO and structured data assertions (og:title, og:description, JSON-LD)
- Sitemap and robots.txt consistency checks
- Mobile-first and performance assertions
- Admin WCAG AA 4.5:1 compliance in both themes
- No secrets or API keys in client files
- CSP domain validation
- Version sync and bump gate tests

```bash
# Run specific test files related to SEO
npx node test/app-improvements.test.mjs     # og:title, og:description, twitter:card
npx node test/shop-profile-and-ops.test.mjs # JSON-LD, structured data, contact mapping
npx node test/admin-redesign.test.mjs       # WCAG AA 4.5:1 in both themes, no raw hex
```

## Skill-Creator Reference

This skill follows the pattern of existing satyanarayan-shop, add-product, and price-desk-check skills. It was created using the `skill-creator` tool to ensure consistency with the repository's skill system.

---

### Verification Checklist (run after every SEO change)

```bash
npm test
# Verify:
# - og:title and og:description pass app-improvements.test.mjs
# - JSON-LD passes shop-profile-and-ops.test.mjs
# - Admin WCAG AA passes admin-redesign.test.mjs
# - No secrets or CSP issues via check:syntax
# - sitemap.xml and robots.txt are consistent
# - Canonical URL has trailing slash
# - No inline base64 images
# - theme-color meta is #070506
# - Manifest colors match #070506
```