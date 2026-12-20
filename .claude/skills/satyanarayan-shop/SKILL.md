# Satyanarayan Shop

## name
satyanarayan-shop

## description
Zero-build HTML/CSS/JS GitHub Pages shop for Satyanarayan Jewellers. Handles the customer storefront, admin desk PWAs, live gold/silver price desk, and shop configuration.

## Key Points
- **Price desk**: pulls rates from multiple APIs/WS and falls back to a `₹--` placeholder when none are available.
- **Configuration**: all settings live in `shop-config.js`; never hard-code contact details in HTML.
- **PWA assets**: `manifest.webmanifest`, `sw.js`, `offline.html` – keep `offline.html` functional and update the precache arrays.
- **Mobile-first**: page weight is light, no inline base64 images, and the phone layout uses the section launcher.
- **Security**: no API keys in client files; CSP whitelist only the required domains.
- **Testing**: run `npm test` and `npm run version:bump` before committing.

## Quick Test Checklist
```bash
npm test
npm run version:bump
```
- Verify price desk loads (or shows `₹--`).
- Confirm API fallback works.
- Check mobile layout.
- Ensure Mintu assistant replies.
- Test PWA shortcuts.

## References
See `AGENTS.md` for repository guidelines and version bump rules.