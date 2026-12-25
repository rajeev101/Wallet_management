# Backend regression tests

`npm --prefix server test` keeps the existing Mongo-independent tests unchanged.

`npm --prefix server run test:integration` runs the wallet role and posting
suites against disposable MongoDB replica sets. Node 22 or newer is recommended.
The first run may download the MongoDB binary.

## Isolation and cleanup

- Each suite gets its own temporary loopback replica set from `mongodb-memory-server`.
- No environment file, production database connector, server startup module, or
  admin bootstrap is loaded. Existing application databases are never queried.
- Cleanup disconnects and stops the disposable replica even on assertion failure.
- Express runs in process on an ephemeral loopback port. Database models and
  HTTP routes are real; email is stubbed. The posting suite injects a journal
  failure to check rollback and deliberately introduces drift to test detection.
- Fixtures export synthetic test credentials only. Onboarding passwords, reset
  grants, and OTPs are kept in memory and never intentionally logged.

## Coverage

1. Legacy Student login and idempotent startup wallet repair preserve balances,
   including balances without completed transactions.
2. Independent Customer signup, default Student signup, and database-derived
  Student/Customer roles despite caller-supplied legacy role labels.
3. Correct wallet roles, separate owners, real unique email/owner indexes.
4. Admin-only vendor creation, public privileged signup rejection, randomized
   bcrypt-hashed onboarding passwords delivered only to the email stub.
5. Vendor list/search/activation/deactivation; inactive login, token and payment
   rejection; approved vendor discovery.
6. Email failure rollback and clean retry without orphan wallets.
7. Student/Customer top-up requests, isolated histories, admin review, rejection,
   duplicate approval rejection, direct credits and notifications.
8. QR vendor-ID payments, exact independent balances, isolated transaction
   histories, correct Customer labels and admin role lists.
9. Insufficient funds, non-vendor recipients, prohibited senders and invalid
   amounts leave wallets, transactions and notifications unchanged.
10. Authenticated password change and OTP reset enforce current passwords,
    hashed expiring grants, email binding, invalidation, attempt limits and replay
    rejection for Student, Customer and Vendor accounts.
11. Required Student IDs, exactly-eight-character alphanumeric Samagra IDs, and
  positive integer-only amounts reject direct API bypass attempts without
  changing wallets, transactions, or notifications.
12. Separate case-insensitive Student/Samagra unique indexes reject duplicate
  registrations/profile edits and concurrent case variants; same-user updates
  and separate ID namespaces remain valid.
13. Missing legacy Student IDs block financial writes until profile correction;
  historical decimal funding requests cannot be approved but can be rejected.
14. New Student/Customer registrations default to `unverified`; the barcode
  scanner's vendor lookup and payment endpoints reject unverified accounts with
  `ACCOUNT_NOT_VERIFIED` until an admin calls the verify endpoint, which is
  idempotent and admin-only. Blocked attempts leave wallets, transactions and
  notifications unchanged.

`npm --prefix server test` also runs `test/account-verification.test.js`, a
Mongo-independent unit suite covering the verification-status migration helper
and the admin verify-account controller.