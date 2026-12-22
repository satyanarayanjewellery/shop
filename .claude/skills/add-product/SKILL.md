# Add Product

## name
add-product

## description
Use this skill when adding or updating jewellery products in the Satyanarayan Jewellers shop catalogue. Covers adding new pieces to `catalog/products.json`, publishing from the Admin desk, media handling, price formatting, and ensuring all catalog-related files stay in sync.

## When to use
- Adding a new jewellery piece (ring, necklace, chain, etc.) to the shop catalogue
- Updating an existing product's details (price, stock, notes)
- Publishing a draft from the Admin desk
- Ensuring product media is properly uploaded and referenced
- Verifying product data meets the test requirements

## Required Product Fields

Every product in `catalog/products.json` must have these fields:

| Field | Type | Required | Notes |
|-------|------|----------|-------|
| `id` | string | Yes | Unique identifier, 3+ chars. Format: `prod-{timestamp}-{suffix}` preferred |
| `name` | string | Yes | Product name, max 80 chars |
| `category` | string | Yes | Must be `"Gold"`, `"Silver"`, or `"Other"` |
| `purity` | string | No | e.g., `"22K 916"`, `"999"`, `"18K"` |
| `weight` | number | Yes | Weight in grams, must be > 0 |
| `makingPct` | number | No | Making charges percentage, 0-100 |
| `price` | number | Yes | Price in INR, must be > 0 |
| `priceBasis` | string | Yes | Must be `"metal_making_gst"` for published items (price includes GST + making) |
| `sku` | string | No | Stock Keeping Unit code |
| `stockStatus` | string | Yes | One of: `"in_stock"`, `"made_to_order"`, `"sold_out"` |
| `stockQty` | number | Yes | Integer ≥ 0 |
| `featured` | boolean | Yes | `true` marks a highlighted showroom pick |
| `note` | string | No | Additional notes (e.g., "Necklace", "Bangle") |
| `media` | array | Yes | At least one media object with `src`, `type`, `mime` |
| `createdAt` | string | Yes | ISO 8601 date string |
| `sample` | boolean | Yes | `false` for real inventory, `true` for demo pieces (must be explicit) |

## Price Handling

- **Contact details**: Never hardcode prices in `index.html`, `admin/app.js`, or other files. All pricing flows through `catalog/products.json`.
- **Display fallback**: The `fmtINR()` function in `index.html` returns `'₹--'` for non-finite values (zero, NaN, Infinity). Always ensure published items have a valid positive price.
- **Price basis**: For customer-facing products, `priceBasis` must be `"metal_making_gst"` (price includes GST and making charges). This matches the storefront's claim format.
- **Auto-calculated prices**: When using the Admin Auto ₹ button, the system calculates metal + making + GST and automatically sets `priceBasis` to `"metal_making_gst"`.

## Image Rules

- **Location**: All media files must be in `catalog/media/` folder
- **Format**: WebP preferred for photos, MP4/WebM for video
- **Path format**: Media entries use paths like `catalog/media/{productId}-{index}.webp`
- **Alt text**: Use the product `name` as the alt text (handled automatically by the app)
- **Size limits**: 
  - Images: 1 KB to 2 MB per file (test requirement)
  - Photos optimized to WebP during publish
- **No inline base64**: Never inline base64 images. All media must have separate files

## Contact Details

**Only edit `shop-config.js`** for any contact information:
- Phone number
- WhatsApp number  
- Email address
- Showroom address
- Business hours
- GSTIN

Never hardcode contact details in `catalog/products.json` or any other file.

## No Secrets in Client Files

- No API keys, credentials, or secrets in any JavaScript served to browsers
- CSP (Content Security Policy) whitelists only required domains
- All external resources must be from approved CDNs

## Listing, Search, and Filter Updates

Products are automatically searchable and filterable. No manual updates needed for:

### Search (customer front-end)
The search bar in `index.html` searches by:
- Product `name`
- Product `purity`
- Product `sku`
- Product `note`

### Filters (customer front-end)
- Category tabs: All, Gold, Silver, Other
- Saved: User's saved favourites (client-side, no server update needed)

### Sorting modes
- New (by `createdAt`, default)
- Name (alphabetical)
- Price-asc (lowest first, "price on request" items sort last)
- Price-desc (highest first)

### Featured products
Set `featured: true` to mark a product as a showroom highlight. The first featured product becomes the default "hero" piece.

## Service Worker Precache Requirement

Before shipping, **add any new media files to the SHELL precache** in `sw.js`:

```javascript
const SHELL = [
  './',
  './index.html',
  './shop-config.js',
  // ... existing files ...
  './catalog/media/your-image.webp',  // Add new media here
];
```

Also add to `admin/sw.js` if the admin needs offline access.

## Publishing Workflow

1. **Upload media** in Admin Upload Studio
2. **Fill product form** with all required fields
3. **Verify price** using the Auto ₹ button if needed
4. **Save as draft** or **Publish to GitHub**
5. **Clear browser cache** (or wait for new service worker version)

## Testing

After any product change, run the validation tests:

```bash
npm test
```

Key tests that validate products:
- `test/shop-profile-and-ops.test.mjs` - Validates product schema, media paths, stock quantities, and sample flags
- Media file existence and size (1KB to 2MB)
- No duplicate product IDs
- Correct date format

## Common Issues

**Q: Product doesn't appear after publishing?**
- Check browser cache or hard-refresh (Ctrl+Shift+R)
- Verify media files exist in `catalog/media/`
- Ensure product has valid `price` > 0 and `priceBasis` is correct

**Q: Price showing as ₹--?**
- Verify `price` field is a positive number
- Check `priceBasis` is `"metal_making_gst"` for customer products

**Q: Media not loading?**
- Verify the `src` path matches the actual file path
- Check file is in `catalog/media/` folder
- Ensure Web Server is running or GitHub Pages is deployed

## References
- `catalog/products.json` - Product catalogue schema
- `catalog/statutory-rates.json` - Current gold/silver rates for pricing
- `shop-config.js` - Single source of truth for contact details
- `admin/app.js` - Admin desk publishing logic
- `sw.js` / `admin/sw.js` - Service worker precache arrays