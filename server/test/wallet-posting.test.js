const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const mongoose = require("mongoose");
const { MongoMemoryReplSet } = require("mongodb-memory-server");
require.cache[require.resolve("../src/services/email.service")] = { loaded: true, exports: {} };
const app = require("../src/app");
const User = require("../src/models/user.model");
const Wallet = require("../src/models/wallet.model");
const Transaction = require("../src/models/transaction.model");
const generateToken = require("../src/utils/generateToken");
const { initializeLedger, reconcile } = require("../src/services/walletPosting.service");

test("wallet command safety on a disposable replica", async t => {
  process.env.JWT_SECRET = randomUUID();
  const db = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  let server;
  t.after(async () => {
    if (server) await new Promise(resolve => server.close(resolve));
    await mongoose.disconnect();
    await db.stop();
  });
  await mongoose.connect(db.getUri("posting-test"));
  const users = {};
  for (const accountType of ["admin", "customer", "vendor"]) {
    const user = await User.create({
      name: "Test", accountType, email: `${accountType}@example.test`, password: randomUUID(),
      accountVerificationStatus: "verified", vendorStatus: "approved", samagra_id: "12345678",
    });
    await Wallet.create({ owner: user._id, ownerType: accountType, balance: accountType === "customer" ? 100 : 0 });
    users[accountType] = user;
  }
  await initializeLedger();
  server = app.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  const send = async (path, payload, idempotencyKey = randomUUID()) => {
    const user = path.startsWith("/admin") ? users.admin : users.customer;
    const result = await fetch(`http://127.0.0.1:${server.address().port}/api/v1${path}`, {
      method: path.startsWith("/admin/wallet/") ? "PUT" : "POST",
      headers: { Authorization: `Bearer ${generateToken(user._id, { authVersion: 0 })}`, "Content-Type": "application/json" },
      body: JSON.stringify({ ...payload, idempotencyKey }),
    });
    return { status: result.status, body: await result.json() };
  };
  const pay = (key, amount = 80) => send("/auth/pay", { vendorId: users.vendor.id, amount }, key);
  const balance = async user => (await Wallet.findOne({ owner: user._id })).balance;
  const key = randomUUID();
  assert.equal((await pay(null)).status, 400);
  assert.equal((await send("/admin/add-money", { customerId: users.customer.id, amount: 20 }, null)).status, 400);
  assert.equal((await send("/auth/wallet/request", { amount: 20 }, null)).status, 400);
  const journal = mongoose.model("WalletJournal");
  const fault = t.mock.method(journal, "create", async () => { throw new Error("Synthetic journal failure"); });
  assert.equal((await pay(key)).status, 503);
  fault.mock.restore();
  assert.equal(await balance(users.customer), 100);
  assert.equal(await balance(users.vendor), 0);
  assert.equal(await Transaction.countDocuments(), 0);
  const [first, duplicate] = await Promise.all([pay(key), pay(key)]);
  assert.equal(first.status, 200);
  assert.equal(duplicate.status, 200);
  assert.equal(duplicate.body.transaction._id, first.body.transaction._id);
  assert.equal([duplicate, first].filter(r => r.body.replayed).length, 1);
  await mongoose.disconnect();
  await mongoose.connect(db.getUri("posting-test"));
  await initializeLedger();
  assert.deepEqual((await pay(key)).body, { ...first.body, replayed: true });
  assert.equal((await pay(key, 1)).status, 409);
  assert.equal(await balance(users.vendor), 80);
  const race = await Promise.all([pay(randomUUID(), 15), pay(randomUUID(), 15)]);
  assert.deepEqual(race.map(r => r.status).sort(), [200, 400]);
  assert.equal(await balance(users.customer), 5);
  const credit = id => send("/admin/add-money", { customerId: users.customer.id, amount: 20 }, id);
  const fundKey = randomUUID();
  const credits = await Promise.all([credit(fundKey), credit(fundKey), credit(randomUUID())]);
  assert.deepEqual(credits.map(r => r.status), [200, 200, 200]);
  assert.equal(await balance(users.customer), 45);
  const request = () => send("/auth/wallet/request", { amount: 25 }, "unique-request-key");
  const requested = await request();
  assert.equal(requested.status, 201);
  assert.deepEqual((await request()).body, { ...requested.body, replayed: true });
  const review = (status, id) => send(`/admin/wallet/request/${requested.body.transaction._id}`, { status }, id);
  assert.equal((await review("approved", null)).status, 400);
  const decisions = await Promise.all([review("approved", "first-approval-key"), review("approved", "second-approval-key")]);
  assert.deepEqual(decisions.map(r => r.status).sort(), [200, 400]);
  const winner = decisions[0].status === 200 ? "first-approval-key" : "second-approval-key";
  assert.equal((await review("approved", winner)).status, 200);
  assert.equal((await review("rejected", winner)).status, 409);
  assert.equal(await balance(users.customer), 70);
  assert.deepEqual(await reconcile(), { wallets: 3, postings: 5, issues: [] });
  await Wallet.updateOne({ owner: users.customer._id }, { $inc: { balance: 1 } });
  await journal.deleteOne({ _id: first.body.transaction._id });
  await mongoose.model("WalletReceipt").deleteOne({ _id: `${users.customer.id}:${key}` });
  await Transaction.create({ type: "payment", amount: 1, status: "completed" });
  const { issues } = await reconcile();
  assert.ok(issues.some(issue => issue.startsWith("Balance mismatch")));
  assert.ok(issues.some(issue => issue.startsWith("Missing posting")));
  assert.ok(issues.some(issue => issue.startsWith("Missing receipt")));
  assert.ok(issues.some(issue => issue.startsWith("Unjournaled")));
});
