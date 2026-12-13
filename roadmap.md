# Tooling scope

# Selected security findings

- [x] Require both contacts and reject short phone suffixes when validating personal coupons; deploy and regression-test.
- [x] Restrict login-limit reset to a verified administrator's own email; deploy and verify anonymous/invalid-session rejection.
- [ ] Verify contact ownership before personal-coupon redemption: awaiting approval for a customer-facing verification step.
- [ ] Close seeded-password finding: literal removed from source, but live password remains valid and requires administrator rotation.

# Price history and reversals

- [x] Require explicit sync modes and add guarded server-log reversals with base-price recomputation.
- [x] Add batch history, selective reversals, confirmation and filtered CSV export; wire the existing undo button.
- [x] Add only the history link and read-only last-20 section in the product editor.
- [x] Run regression checks and deploy; live admin reads/no-mode rejection/empty reversal passed, fixture-based UI and in-memory server reversal checks passed without changing customer prices.

- [x] Explicitly preserve the product-row type through sorting in AdminProductos; preview build is clean.
- [x] Remove unused Drizzle/Postgres tooling and stale dependency entries; @types/dompurify was already absent.
- [x] Verify maintained SheetJS 0.20.3 through XLSX/XLS/CSV import tests without changing the modal.
- [x] Complete and run customer grouping, promotion and product-status tests; all 33 tests pass.
- [x] Configure locked CI installation, TypeScript checks and tests before build; document setup, environment and all Edge Functions.

# Product detail URLs

- [x] Add one migration for collision-free, name-derived slugs that remain stable after creation; 109 products backfilled uniquely.
- [x] Add the public product route and page with variant/quantity/cart parity, SEOHead, Product JSON-LD and copy-link action.
- [x] Update only catalog opening handlers; preserve the original modal as fallback and quick view.
- [x] Verify a real product link, copy, reload, modal, cart quantity, mobile fit and missing-product 404; existing 33 tests pass.

# Dynamic sitemap

- [x] Add and verify a public read-only sitemap function with visible product URLs and authoritative lastmod values; live GET returns 7 static pages and 63 products.
- [x] Add the sitemap rewrite without changing existing headers; robots and fallback references are correct. The domain currently serves the 7-page fallback until this rewrite is published.
# Credential cleanup

- [x] Remove user creation from the legacy administrator migration; assign roles only to an existing user.
- [x] Audit all tracked files for literal credentials and confirm server-only secret handling; extended to hidden/untracked project files.
- [x] Document manual administrator provisioning and run regression checks; 43 tests passed.

# Customer profiles and production

- [x] Restore only the approved migration CLI dependencies.
- [x] Add admin-only customer profiles/aliases and atomic merge/phone operations; never change orders.
- [x] Add customer merge, flags, phone recovery, validated WhatsApp and backup integration; run tests and signed-in verification.
- [x] Add the read-only production page, route, sidebar entry and approved test file; verify desktop, mobile and print. Live orders are all retired; populated checks use read-only browser fixtures.
