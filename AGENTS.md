# Tooling conventions

- Keep database runtime and schema deployment in Lovable Cloud with SQL migrations and Deno Edge Functions, not a local ORM; this avoids unused duplicate tooling.
- Keep Excel compatibility tests beside the importer and generate workbook fixtures in memory with mocked writes; this verifies real parsing without touching customer orders.
- Assign immutable product slugs in a database trigger with a name-derived prefix and UUID suffix; this keeps public links stable and collision-free without modifying admin forms.
- Keep route product details in the dedicated page while retaining the original modal for quick view; this respects the limited editing scope and preserves existing callers.
- Generate the dynamic sitemap in a public read-only Edge Function and mirror the static fallback entries; this keeps product visibility server-filtered without changing storefront rendering.
- Share browser error reporting through ErrorBoundary and enforce IP quotas with a service-role-only locking RPC; this keeps global listeners lightweight and concurrent reports bounded.
- Mount the price-sync review dialog through its lazy-loaded imperative entry point; this confines host-page integration to the existing button handler while keeping preview and apply state inside the dialog.
- Keep price-history actions in their dedicated dialog and derive reversals from server logs with compare-and-set writes; this prevents client prices or later edits from being restored accidentally.
- Keep personal-coupon contact matching in a server helper with regression tests; contact matching must not be treated as verified contact ownership.
- Never create authentication users or credentials in seeds or migrations; assign protected roles only to existing manually provisioned accounts, preventing seeded credential exposure.
- Keep migration CLI dependencies development-only and introduce no ORM models; the Cloud migration tool requires its own driver without changing application queries.
- Resolve customer aliases through the shared key helper and mutate only profiles/aliases through serialized admin RPCs; one-level merges and validated phone fallback must never rewrite orders.
- Keep production aggregation and print styling within the read-only production page, with in-memory test fixtures beside it; fulfillment and legacy statuses both determine bake eligibility.
