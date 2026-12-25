# Wallet_management

## Explore MA-PA (Phase 2.2A)

- Install the updated server dependencies and start the API before distributing the new Expo build. Startup inserts only missing default categories from [the Explore seed](server/src/seeds/explore.js). Re-running it preserves admin edits.
- Student and Customer users open **Explore MA-PA** from the mobile dashboard. The screen reloads on focus and pull-to-refresh. The existing mobile-only sign-in policy remains unchanged. `GET /api/v1/explore/categories?channel=mobile` (or `web`) requires an authenticated Student/Customer and returns visible cards ordered by sequence, then code.
- In **Admin > Explore MA-PA > Manage Categories**, edit names, descriptions, fallback icons, public PNG artwork (non-interlaced, at most 512 KB and 512 x 512), sequence and channel visibility. Upload only public artwork: images are immutable and cacheable by content key. Lower sequence numbers appear first. Edits require a reason, a matching revision and a transaction-capable MongoDB deployment (replica set or supported sharded cluster) to save the category and audit together. Cancel and reload after an edit conflict.
- All six services start as **Coming soon**. Only Order supports mobile activation. Checkout additionally requires a wallet-enabled policy and an approved merchant.
- Run `npm run test:explore` in `server` for isolated replica-set checks, `npm run typecheck` and `npm test` in `mobile`, and `npm run build` in `admin`.

## Mobile Order catalogue and shopping cart (local only)

Production admin builds keep Order controls disabled by default. Set `VITE_ORDER_API_ENABLED=true` at build time only after deploying the transaction-capable Order API. Development builds enable these controls unless explicitly disabled. Mobile shows My orders only when the Explore API advertises `orderHistoryAvailable`.

In **Admin > Explore MA-PA > Manage Categories**, enable **Mobile** and **Active** on Order after preparing the catalogue. Students and Customers can open **Explore MA-PA > Order** to browse active categories, open product galleries, compare pack sizes and edit their cart. Paused and sold-out packs cannot be added. Disabling the parent hides access without deleting saved carts.

Authenticated routes under `/api/v1/order`: `GET /categories`, `GET /products?category=<code>&cursor=<cursor>&limit=20`, `GET /products/:code`, `GET /cart`, `PUT` or `DELETE /cart/items/:variantId`, and `DELETE /cart`. Send the cart `version` with every change and `quantity` (absolute, 1–99) and `priceVersion` for PUT. Conflicts return 409; refresh before retrying. Each buyer has one persistent cart of up to 50 distinct packs. Current prices determine the subtotal; unavailable lines are excluded and changed prices are flagged for review. No inventory is reserved, delivery charge assumed or wallet debited.

Run `npm --prefix server run test:order` for isolated replica-set tests. After the Explore parent exists, `npm --prefix server run order:seed:local` initializes the six catalogue, inventory and policy collections on the local `walletLocal` primary only (`127.0.0.1:27018`, database `cpac`). This is an explicit setup step, not an API startup migration.

The seed inserts missing Morning Nasta, Vegetables, Fruits and Daily Needs categories under `order`, preserving edits and archived rows. It does not enable Order, configure a merchant, set fees or add products. No policy means no checkout.

In **Admin > Explore MA-PA > Order Catalogue**, select a category to edit or activate it, create a draft product, upload public PNGs (up to eight, each at most 512 x 512 and 512 KB), then add a pack with a unique SKU and positive whole-INR price. Product activation requires an active category, a photo and an active pack. This does not enable customer ordering. Archiving a category disables it without deleting product history.

`OrderVariant.createWithInventory` creates the pack and zero-stock record together. Weight and volume are stored in grams and millilitres. Stock counts independently stocked packs, not shared loose stock. **Adjust stock** accepts positive counts for receipts and losses, signed corrections, or pause/resume without changing counts. **History** shows newest movements first. Reload after a conflicting edit; check history before resubmitting an uncertain adjustment.

Admin-only routes under `/api/v1/admin/order` provide categories, products, variants, inventory and movement history. Each mutation requires a reason; edits and stock adjustments require the current `version`. Adjustments use a signed `delta` and a unique `operationKey` reused for retries. Each adjustment commits its stock change, movement and audit entry together. Run `npm --prefix server run test:order` for API authorization, activation, conflicting writes, retries and rollback checks.

## Unpaid order placement (local testing)

The local demo uses **Local Test Cafe**, free delivery to **452001**, and five-minute quotes. To provision this once on the dedicated local replica after creating the test vendor, run `npm --prefix server run order:seed:local -- --demo-checkout`. This refuses to overwrite existing policy. Normal startup does not provision checkout. Do not enable production orders before refund and cancellation policy approval.

For a local replica previously using paid checkout, run `npm --prefix server run order:seed:local -- --upgrade-order-index` before restarting the API. This replaces the previous unique payment index with one covering only orders with payment IDs. Existing payments are preserved.

Verified Students and Customers choose an address and tap **Place order**. The wallet must cover the total, but no funds or inventory are moved or held. Placement saves an **UNPAID** order, consumes the quote and clears the submitted cart version atomically. The confirmation and **My orders** show the generated order ID. There is no COD or payment collection step.

Under `/api/v1/order`, use `GET/POST /addresses`, `PUT/DELETE /addresses/:id` with the current version, `POST /checkout` with `addressId`, `addressVersion` and `cartVersion`, then `POST /orders` with only `checkoutId`. Retry the same checkout ID to recover the original `orderNo` without placing a duplicate. `GET /orders` and `GET /orders/:orderNo` remain available to the owner when browsing is disabled.

In **Admin > Explore MA-PA > Orders**, search by order ID or status. Unpaid orders are read-only. Only previously paid orders with reserved stock can advance through CONFIRMED, PROCESSING and DELIVERED. `npm --prefix server run test:order` checks both flows on a disposable replica.

## Wallet posting and reconciliation

The API requires a transaction-capable MongoDB deployment. Before first startup, back up the database, stop all old writers and verify balances. Start a single API instance with admin bootstrap disabled. Startup snapshots non-zero opening balances and the count of previously completed transactions into the journal once. It does not reconstruct or certify pre-cutover history. Never run older writers alongside this version or delete the cutover marker.

`POST /auth/pay`, `POST /auth/wallet/request`, `POST /admin/add-money` and `PUT /admin/wallet/request/:id` require an `idempotencyKey` in the JSON body (16-100 letters, digits, underscores or hyphens). Upgrade clients before enabling writes. Generate one UUID per intent. Retry uncertain responses with the **same actor, key and payload**. Successful replays include `replayed: true` and the original response, not a fresh balance. Changed commands using a committed key return 409. Different keys are separate intents. Mobile retains unresolved keys in secure storage; browser retries depend on the same tab session. If storage is lost, check history before submitting again.

Balance changes, transaction status, command receipt and the two journal legs commit together with majority acknowledgement. Payments debit the payer and credit the vendor; direct and approved credits debit the external funding clearing account and credit the wallet. Pending/rejected requests do not post. Notifications run after commit and are best effort. Refunds and external cash settlement are not implemented.

Run `npm --prefix server run wallet:reconcile` against the configured database. It reads a snapshot, checks balances, postings, completed receipts and the legacy count, and exits nonzero for discrepancies or errors. Investigate discrepancies before further writes; the command never repairs data. Run `npm --prefix server run test:integration` to verify the HTTP controllers against disposable replica sets.

## Isolated MongoDB migration rehearsal

Run `npm run test:replica` from `server` with development dependencies installed. The [rehearsal](server/test/replica-rehearsal.test.js) uses `mongodb-memory-server` on temporary loopback ports (the first run may download MongoDB). It never reads the application database URI or starts the wallet API.

The test creates synthetic wallets and history, verifies standalone transaction rejection, flushes writes, stops the disposable server and copies its data files. It starts a one-member replica set on the original files, compares documents and indexes, tests rollback and competing transfers, and opens the pre-conversion copy separately to verify recovery. Restoring this copy would discard later writes; it is not a live rollback strategy.

This tests database capabilities, not production failover or atomicity of the current wallet controllers. Run `npm run test:explore` separately to exercise the existing category edit and audit transaction.
