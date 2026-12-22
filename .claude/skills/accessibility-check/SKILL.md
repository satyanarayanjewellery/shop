# Accessibility Check

## name
accessibility-check

## description
Verify the Satyanarayan Jewellers shop meets accessibility standards for screen readers, keyboard navigation, WCAG AA contrast, tap targets, reduced motion, zoom/reflow, aria-live regions, and dialog/focus management. Covers pre-release review, mobile usability, and validation checklist.

## When to use
- Pre-release accessibility review before committing or deploying
- Checking screen-reader labeling and keyboard reachability
- Verifying WCAG AA contrast for text and focus indicators in both themes
- Ensuring no keyboard traps, no horizontal overflow at 360px, comfortable tap targets
- Validating reduced-motion handling, aria-live regions, and dialog focus management
- Checking labelled inputs with text error messages (never color alone)
- Verifying meaningful alt text for product media

## Scope of Verification

### 1. Semantic Landmarks and Heading Order
- Page has a single `<h1>` as the top-level heading
- Heading order is sequential (h1 → h2 → h3) without skipping levels
- Landmark regions (`<header>`, `<main>`, `<nav>`, `<section>`, `<footer>`) are used correctly
- No non-semantic `<div>` elements used as headings
- Customer desk (`index.html`) and admin desk (`admin/index.html`) both have correct heading hierarchy

### 2. Keyboard Reachability and Focus Management
- All interactive elements (links, buttons, form controls) are reachable via Tab key in logical order
- No keyboard traps — Tabbing should never become stuck in one region
- Visible focus indicator is present on all focusable elements (not `outline: none`)
- Focus order follows DOM order and makes logical sense for the page layout
- Skip links are present and functional when relevant

### 3. Meaningful Alt Text for Product Media
- All product images in `catalog/products.json` have meaningful `alt` text derived from the product `name`
- Decorative images have empty `alt=""` or are handled via CSS background
- No images have missing or `alt="image"` text
- Admin upload studio preserves alt text when new media is added

### 4. Labelled Inputs with Text Error Messages (Never Color Alone)
- All form inputs have associated `<label>` elements (not just placeholder text)
- Error messages are provided as visible text, never conveyed by color alone
- Error messages are announced by screen readers (associated via `aria-describedby` or `<label>` nesting)
- Common forms: quantity inputs, SKU entry, price notes in admin

### 5. WCAG AA Contrast for Text and Focus Indicators
- Body text and heading text clear WCAG AA 4.5:1 contrast in both themes:
  - `:root` (Studio Onyx) theme
  - `[data-theme='light']` (Showroom Ivory) theme
- Focus indicators (outline or `:focus`) clear 3:1 contrast against surrounding elements
- `test/admin-redesign.test.mjs` enforces this — no raw hex colors in admin components
- All text tokens in `admin/styles.css` are design tokens, not raw hex values

### 6. Comfortable Tap Targets with No Horizontal Overflow
- Minimum tap target size is 44×44 CSS pixels for all touch targets
- No horizontal scrolling at 360px viewport width (mobile landscape)
- Navigation, buttons, and form controls have adequate padding for touch
- Menu items and section launchers do not cause overflow at narrow widths

### 7. Respectful Reduced-Motion Handling
- `prefers-reduced-motion` media query is respected
- No auto-scrolling, auto-playing carousels, or animating transitions that cannot be disabled
- `* { animation-duration: 0s !important; transition-duration: 0s !important; }` is not used globally — instead, specific elements respect the user preference
- Subtle animations have `transition-behavior: allow-animations` fallback or are reduced when `prefers-reduced-motion` is active

### 8. Zoom/Reflow to 200% Without Losing Content
- Page reflows correctly when zoomed to 200% (Ctrl + + or pinch-to-zoom)
- No content clipped, truncated, or overflowed at 200% zoom
- Horizontal scrolling does not appear at 200% zoom on 980px viewport
- Text remains readable and interactive at 200% zoom

### 9. Careful aria-live Use for Price/Status Updates
- aria-live regions are used for live price updates and status messages
- Live region politeness is set appropriately (`aria-live="polite"` for price updates, `aria-live="assertive"` for errors)
- aria-live is not overused — only regions that truly need live announcement
- Price desk updates announce new rates without disrupting ongoing screen reader reading
- No aria-live regions that announce on every render or state change

### 10. Dialog and Focus Management
- Modal dialogs (if any) trap focus within the dialog while open
- Focus returns to the triggering element when dialog is closed
- Esc key closes open modals/dialogs
- Page content behind modal is inert or hidden while dialog is open
- No dialogs that trap focus indefinitely without a way out

## Validation Checklist (run after every accessibility change)

```bash
npm test

# Keyboard-only checks:
# - Tab through the entire customer desk (index.html)
# - Tab through the entire admin desk (admin/index.html)
# - Verify no keyboard traps at any point
# - Verify visible focus indicator on all focusable elements

# Screen-reader-label checks:
# - Verify all product images have meaningful alt text
# - Verify all form inputs have associated labels
# - Verify error messages are announced as text, not color alone
# - Verify aria-live regions announce correctly (not too verbose, not silent)

# WCAG AA contrast checks:
# - Run test/admin-redesign.test.mjs — all WCAG AA checks must pass in both themes
# - Verify no raw hex colors in admin components (design tokens only)

# Zoom/reflow check:
# - Zoom to 200% and verify no content clipping or horizontal overflow
# - Verify page layout remains intact

# Reduced-motion check:
# - Test with prefers-reduced-motion enabled (system setting or meta viewport)
# - Verify no problematic auto-animations
```

## How to Verify Each Area

### Heading Order and Landmarks
1. Run `npm test` — any heading-related test failures
2. Visually inspect: h1 → h2 → h3 hierarchy makes sense
3. Use browser accessibility inspector to check landmark regions

### Keyboard and Focus
1. Disconnect mouse, tab through entire page
2. Verify visible focus rings are present (not removed by CSS)
3. Check for any section where Tab seems to "get stuck"
4. Verify skip links work when present

### Alt Text for Product Media
1. Check each product in `catalog/products.json` has media with descriptive naming
2. Verify the app renders `alt` text from product `name` field
3. Run `npm test` — media integrity tests must pass

### Labelled Inputs and Error Messages
1. Fill out admin form, trigger validation
2. Verify error messages appear as visible text below inputs
3. Verify error messages are announced by screen reader (test with VoiceOver/NVDA)
4. Verify no error is conveyed only by changing text color

### WCAG AA Contrast
1. Run `npm test` — `test/admin-redesign.test.mjs` must pass
2. No raw hex colors in `admin/app.js` or admin components
3. All tokens in `admin/styles.css` are from the `:root` / `[data-theme='light']` design token system
4. Check `test/admin-redesign.test.mjs` for exact enforcement

### Tap Targets and No Horizontal Overflow at 360px
1. Set viewport to 360px wide (mobile landscape)
2. Verify no horizontal scrolling appears
3. Click/tap all buttons and links — they are easily reachable
4. Verify navigation menus and section launchers work at 360px

### Zoom/Reflow to 200%
1. Zoom browser to 200% (Ctrl + + until 200%)
2. Verify no content is clipped or truncated
3. Verify no horizontal scroll appears at 200% on 980px width
4. All forms, buttons, and links remain usable

### Reduced-Motion Handling
1. Enable system `prefers-reduced-motion` setting
2. Refresh page — any auto-animations should be reduced or stopped
3. Verify no continuous motion that cannot be disabled

### aria-live for Price Updates
1. Observe price desk when rates update live
2. Verify aria-live announcement is polite (not interrupting) for rate changes
3. Verify no aria-live announcements on every render cycle
4. Check that price updates don't cause unexpected focus changes

### Dialog and Focus Management
1. If modals/dialogs exist, open one
2. Verify focus is trapped within the dialog
3. Press Tab to cycle through dialog elements only
4. Press Esc to close — focus returns to triggering element

## Common Issues & Fixes

**Q: Focus indicator is invisible or removed?**
- Check `admin/styles.css` — focus styles must use design tokens, not `outline: none`
- Add a token for focus indicator if needed, never raw hex in components

**Q: Product images have missing alt text?**
- Ensure every product in `catalog/products.json` has media entries
- The app auto-generates alt from product `name` — check the rendering code

**Q: Error messages convey only by color?**
- Add visible text message below the input, not just `color: red` on the field
- Associate with `aria-describedby` or proper `<label>` nesting

**Q: Horizontal overflow at 360px?**
- Check navigation menus, modals, and any wide tables
- Ensure all containers have `max-width: 100%` or proper responsive behavior

**Q: aria-live announces too frequently or not at all?**
- Review which regions have `aria-live` and adjust politeness (`polite` vs `assertive`)
- Ensure live regions only trigger on genuine state changes, not re-renders

**Q: WCAG AA failure in admin redesign test?**
- Use design tokens from `admin/styles.css` only (no raw hex)
- Ensure text tokens clear WCAG AA 4.5:1 in both `:root` and `[data-theme='light']`
- Check `test/admin-redesign.test.mjs` for the exact enforcement