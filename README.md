# Wallet_management

## Explore MA-PA (Phase 2.2A)

- Install the updated server dependencies and start the API before distributing the new Expo build. Startup inserts only missing default categories from [the Explore seed](server/src/seeds/explore.js). Re-running it preserves admin edits.
- Student and Customer users open **Explore MA-PA** from the mobile dashboard. The screen reloads on focus and pull-to-refresh. The existing mobile-only sign-in policy remains unchanged. `GET /api/v1/explore/categories?channel=mobile` (or `web`) requires an authenticated Student/Customer and returns visible cards ordered by sequence, then code.
- In **Admin > Explore MA-PA**, edit names, descriptions, fallback icons, public PNG artwork (non-interlaced, at most 512 KB and 512 x 512), sequence and channel visibility. Upload only public artwork: images are immutable and cacheable by content key. Lower sequence numbers appear first. Edits require a reason, a matching revision and a transaction-capable MongoDB deployment (replica set or supported sharded cluster) to save the category and audit together. Cancel and reload after an edit conflict.
- All six services start as **Coming soon**. Activation is blocked until each service has a registered handler and a supported app destination. No ordering, booking, payment or settlement logic is enabled by the catalogue.
- Run `npm run test:explore` in `server` for isolated replica-set checks, `npm run typecheck` and `npm test` in `mobile`, and `npm run build` in `admin`.
