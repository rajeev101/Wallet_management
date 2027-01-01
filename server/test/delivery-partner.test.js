const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const mongoose = require("mongoose");
const { MongoMemoryReplSet } = require("mongodb-memory-server");
const randomSecret = () => crypto.randomBytes(32).toString("hex");
process.env.JWT_SECRET = randomSecret();
process.env.DP_JWT_SECRET = randomSecret();
process.env.DP_ACCOUNTS = "true";
process.env.DP_ASSIGNMENT = "true";
process.env.DP_FUNDING = "true";
process.env.DP_MAX_CREDIT_INR = "1000";
process.env.DP_DAILY_CREDIT_INR = "1200";
const mailer = {};
require.cache[require.resolve("../src/services/email.service")] = { loaded: true, exports: mailer };
const app = require("../src/app");
const { Partner, Grant } = require("../src/models/deliveryPartner.model");
const User = require("../src/models/user.model");
const Wallet = require("../src/models/wallet.model");
const { digest } = require("../src/services/deviceBinding.service");
const ensureUserWallets = require("../src/utils/ensureUserWallets");
const generateToken = require("../src/utils/generateToken");
const Funding = require("../src/models/fundingAuthorization.model");
const Transaction = require("../src/models/transaction.model");
const { initializeLedger, reconcile } = require("../src/services/walletPosting.service");

test("partner funding and approval on a disposable replica", async t => {
    const db = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
    const server = app.listen(0, "127.0.0.1");
    t.after(async () => {
      await new Promise(resolve => server.close(resolve));
      await mongoose.disconnect();
      await db.stop();
    });
    await mongoose.connect(db.getUri("dp-funding-test"));
    await Promise.all([User, Partner, Grant, Funding, Wallet, Transaction].map(model => model.createIndexes()));
    await initializeLedger();
    const admin = async (name, dpAdminScopes) => {
      const user = await User.create({ name, email: `${name}@example.test`, password: randomSecret(), accountType: "admin", dpAdminScopes });
      return generateToken(user._id);
    };
    const maker = await admin("maker", ["fund", "approve", "read"]);
    const checker = await admin("checker", ["approve", "read"]);
    const other = await admin("other", []);
    const call = async (token, path, body, expected) => {
      const result = await fetch(`http://127.0.0.1:${server.address().port}/api/v1${path}`, {
        method: body ? "POST" : "GET", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await result.json();
      if (expected) assert.equal(result.status, expected, `${path}: ${data.message}`);
      return { ...data, http: result.status };
    };
    const requests = "/admin/dp/funding-authorizations";
    const partners = "/admin/delivery-partners";
    const recipient = { name: "Partner", email: "partner@example.test", phone: "+919000000002", partnerCode: "DP-02" };
    const initial = { recipient, purpose: "DP_INITIAL", amount: 1000, sourceRef: crypto.randomUUID(), reason: "Pilot float" };
    const decision = { reason: "Source verified" };
    const approve = async body => {
      const { funding } = await call(maker, requests, body, 201);
      await call(checker, `${requests}/${funding._id}/approve`, decision, 200);
      return { fundingId: funding._id, idempotencyKey: crypto.randomUUID() };
    };
    await call(other, requests, initial, 403);
    await call(maker, requests, { ...initial, amount: 0 }, 400);
    await call(maker, requests, { ...initial, amount: 1001 }, 409);
    const { funding } = await call(maker, requests, initial, 201);
    const command = { fundingId: funding._id, idempotencyKey: crypto.randomUUID() };
    const legacy = await User.collection.insertOne({
      email: "retired@example.test", accountType: "dp_reviewer", dpAdminScopes: ["approve"],
    });
    await call(generateToken(legacy.insertedId), `${requests}/${funding._id}/approve`, decision, 401);
    const queue = await call(checker, requests, undefined, 200);
    assert.equal(queue.requests[0]._id, funding._id);
    await call(maker, requests, initial, 409);
    await call(maker, partners, command, 409);
    await call(maker, `${requests}/${funding._id}/approve`, decision, 403);
    await call(checker, `${requests}/${funding._id}/approve`, decision, 200);
    const checkerFilter = { email: "checker@example.test" };
    await User.updateOne(checkerFilter, { dpAdminScopes: ["read"] });
    await call(maker, partners, command, 409);
    assert.equal(await User.exists({ email: recipient.email }), null);
    await User.updateOne(checkerFilter, { dpAdminScopes: ["approve", "read"] });
    mailer.sendMail = async () => { throw new Error("Synthetic delivery failure"); };
    const first = await call(maker, partners, command, 201);
    assert.equal(first.invitationStatus, "DELIVERY_FAILED");
    assert.equal(first.balance, 1000);
    const replay = await call(maker, partners, command, 200);
    assert.equal(replay.replayed, true);
    assert.equal(replay.transaction._id, first.transaction._id);
    await call(maker, partners, { ...command, idempotencyKey: crypto.randomUUID() }, 409);
    const conflict = await approve({ ...initial, sourceRef: crypto.randomUUID(),
      recipient: { ...recipient, email: "conflict@example.test", phone: "+919000000003" } });
    await call(maker, partners, conflict, 409);
    assert.equal(await User.exists({ email: "conflict@example.test" }), null);
    assert.equal((await Funding.findById(conflict.fundingId)).status, "APPROVED");
    assert.equal(await Wallet.countDocuments(), 1);
    const dpPath = `${partners}/${first.dpId}`;
    let grant;
    mailer.sendMail = async message => {
      assert.equal(message.to.address, recipient.email);
      grant = message.text.match(/[a-f0-9]{64}/)[0];
    };
    await call(maker, `${dpPath}/invitation`, {}, 200);
    assert.equal(await Transaction.countDocuments(), 1);
    const login = { email: recipient.email, password: "Partner-test", clientType: "mobile",
      device: { id: crypto.randomUUID(), platform: "android", credential: randomSecret() } };
    await call("", "/dp/auth/activate", { ...login, grant }, 200);
    const { token } = await call("", "/dp/auth/login", login, 200);
    const extra = () => approve({ purpose: "DP_ADDITIONAL", amount: 150, dpId: first.dpId,
      sourceRef: crypto.randomUUID(), reason: "Top up" });
    const credits = [await extra(), await extra()];
    const results = await Promise.all(credits.map(body => call(maker, `${dpPath}/credits`, body)));
    assert.deepEqual(results.map(r => r.http).sort(), [201, 409]);
    assert.equal(await Funding.countDocuments({ status: "APPROVED", purpose: "DP_ADDITIONAL" }), 1);
    assert.equal(await Transaction.countDocuments(), 2);
    assert.equal((await call(token, "/dp/wallet", undefined, 200)).balance, 1150);
    assert.equal((await call(token, "/dp/notifications", undefined, 200)).unreadCount, 2);
    assert.equal((await call(maker, `${dpPath}/wallet`, undefined, 200)).balance, 1150);
    await call(other, `${dpPath}/transactions`, undefined, 403);
    const history = await call(token, "/dp/transactions", undefined, 200);
    assert.deepEqual(history.transactions.map(row => row.purpose), ["DP_ADDITIONAL", "DP_INITIAL"]);
    assert.equal(history.transactions[0].createdBy, undefined);
    assert.equal((await call(other, "/admin/transactions", undefined, 200)).transactions.length, 0);
    await call(other, "/admin/dp/access", undefined, 403);
    assert.deepEqual((await call(checker, "/admin/dp/access", undefined, 200)).scopes, ["approve", "read"]);
    await call(other, partners, undefined, 403);
    const manager = await admin("manager", ["manage", "read"]);
    const directory = async () => (await call(manager, `${partners}?code=dp-02`, undefined, 200)).partners[0];
    const profile = await directory();
    assert.equal(profile.user._id, first.dpId);
    assert.equal(profile.user.password, undefined);
    const access = (actor, action, expectedVersion, status) =>
      call(actor, `${dpPath}/access`, { action, expectedVersion, reason: "Access review" }, status);
    await access(maker, "suspend", profile.version, 403);
    await access(manager, "suspend", profile.version, 200);
    await call(token, "/dp/me", undefined, 401);
    await access(manager, "reactivate", profile.version, 409);
    await access(manager, "reactivate", (await directory()).version, 200);
    await call(token, "/dp/me", undefined, 401);
    await call("", "/dp/auth/login", login, 200);
    await access(manager, "reset", (await directory()).version, 200);
    await call("", "/dp/auth/login", login, 401);
    const replacement = { ...login, password: "Replacement-test", device: { ...login.device, id: crypto.randomUUID() } };
    await call("", "/dp/auth/activate", { ...replacement, grant }, 200);
    const active = await call("", "/dp/auth/login", replacement, 200);
    assert.equal((await call(active.token, "/dp/wallet", undefined, 200)).balance, 1150);
    assert.equal(await Transaction.countDocuments(), 2);
    assert.deepEqual((await reconcile()).issues, []);
    await Funding.collection.updateOne({ transactionId: new mongoose.Types.ObjectId(first.transaction._id) }, { $set: { amount: 900 } });
    assert.deepEqual((await reconcile()).issues, [`Invalid DP funding ${first.transaction._id}`]);
  });
test("isolated delivery partner sessions on a disposable replica", async t => {
  const db = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  let server;
  t.after(async () => {
    if (server) await new Promise(resolve => server.close(resolve));
    await mongoose.disconnect();
    await db.stop();
  });
  await mongoose.connect(db.getUri("dp-auth-test"));
  await Promise.all([User, Partner, Grant, Wallet].map(model => model.createIndexes()));
  server = app.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  const send = async (path, body, token, method = body ? "POST" : "GET") => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/v1${path}`, {
      method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
    });
    return { status: response.status, data: await response.json() };
  };
  const identity = { name: "Partner", accountType: "delivery_partner", email: "dp@example.test",
    phone: "+919000000001", password: randomSecret() };
  const user = await User.create(identity);
  await assert.rejects(User.create({ ...identity, email: "other@example.test" }), { code: 11000 });
  const admin = await User.create({ name: "Admin", email: "admin@example.test", accountType: "admin", password: randomSecret() });
  await Partner.create({ _id: user._id, partnerCode: "DP-1", createdBy: admin._id });
  const grant = randomSecret();
  await Grant.create({ dpId: user._id, kind: "ENROLL", secretDigest: digest(grant),
    authVersion: 0, familyId: crypto.randomUUID(), expiresAt: new Date(Date.now() + 60000) });
  const device = { id: crypto.randomUUID(), credential: randomSecret(), platform: "android" };
  const credentials = { email: user.email, password: "Partner-test", clientType: "mobile", device };
  const activation = { ...credentials, grant };

  await t.test("missing wallet blocks activation without consuming the invitation or auto-repair", async () => {
    await ensureUserWallets();
    assert.equal(await Wallet.exists({ owner: user._id }), null);
    assert.equal((await send("/dp/auth/activate", activation)).status, 409);
    assert.equal((await Grant.findOne({ dpId: user._id })).state, "ISSUED");
    assert.equal((await Partner.findById(user._id)).status, "INVITED");
  });
  await Wallet.create({ owner: user._id, ownerType: user.accountType });
  await t.test("single activation and no general wallet login, recovery or session crossover", async () => {
    const results = await Promise.all([send("/dp/auth/activate", activation), send("/dp/auth/activate", activation)]);
    assert.deepEqual(results.map(result => result.status).sort(), [200, 401]);
    assert.equal((await send("/auth/login", credentials)).status, 404);
    assert.equal((await send("/auth/forgot-password", { email: user.email })).status, 404);
    const legacy = generateToken(user._id, { authVersion: 1, deviceIdHash: digest(device.id) });
    assert.equal((await send("/auth/profile", undefined, legacy)).status, 401);
    assert.equal((await send("/dp/me", undefined, generateToken(admin._id))).status, 401);
    assert.equal((await send("/dp/auth/login", { ...credentials, device: { ...device, credential: randomSecret() } })).status, 401);
  });
  const login = async () => {
    const result = await send("/dp/auth/login", credentials);
    assert.equal(result.status, 200);
    return result.data;
  };
  await t.test("expired access renews on the bound installation without a fixed session deadline", async t => {
    const first = await login();
    const refresh = { refreshToken: first.refreshToken, device, clientType: "mobile" };
    const later = Date.now() + 8 * 86400000;
    t.mock.method(Date, "now", () => later);
    const expired = await send("/dp/me", undefined, first.token);
    assert.equal(expired.status, 401);
    assert.equal(expired.data.code, "DP_ACCESS_EXPIRED");
    assert.equal((await send("/dp/auth/refresh", { ...refresh, device: { ...device, credential: randomSecret() } })).status, 401);
    const renewed = await send("/dp/auth/refresh", refresh);
    assert.equal(renewed.status, 200);
    assert.equal(renewed.data.refreshExpiresAt, null);
    assert.equal((await send("/dp/me", undefined, renewed.data.token)).status, 200);
  });
  await t.test("expired legacy grants cannot become persistent", async () => {
    const first = await login();
    await Grant.collection.updateOne({ secretDigest: digest(first.refreshToken) }, { $set: { expiresAt: new Date(0) } });
    assert.equal((await send("/dp/me", undefined, first.token)).status, 401);
    assert.equal((await send("/dp/auth/refresh", { refreshToken: first.refreshToken, device, clientType: "mobile" })).status, 401);
  });
  await t.test("rotation, family revocation and private profile", async () => {
    const first = await login();
    assert.equal((await send("/auth/profile", undefined, first.token)).status, 401);
    const profile = await send("/dp/me", undefined, first.token);
    assert.equal(profile.status, 200);
    assert.deepEqual(Object.keys(profile.data.partner).sort(), ["availability", "email", "name", "partnerCode", "phone", "status"]);
    const refresh = { refreshToken: first.refreshToken, device, clientType: "mobile" };
    const rotated = await send("/dp/auth/refresh", refresh);
    assert.equal(rotated.status, 200);
    assert.notEqual(rotated.data.refreshToken, first.refreshToken);
    assert.equal((await send("/dp/auth/refresh", refresh)).status, 401);
    assert.equal((await send("/dp/me", undefined, rotated.data.token)).status, 401);
  });
  await t.test("logout and suspension block current sessions and queued partner pushes", async t => {
    const { Expo } = require("expo-server-sdk");
    const PushDelivery = require("../src/models/pushDelivery.model");
    const { runPushWorkerOnce } = require("../src/services/push.service");
    const previous = process.env.DP_NOTIFY;
    t.after(() => {
      if (previous === undefined) delete process.env.DP_NOTIFY;
      else process.env.DP_NOTIFY = previous;
    });
    process.env.DP_NOTIFY = "true";
    const push = t.mock.method(Expo.prototype, "sendPushNotificationsAsync", async messages =>
      messages.map(() => ({ status: "ok", id: crypto.randomUUID() })));
    const register = async token => {
      const deviceToken = `ExponentPushToken[${crypto.randomUUID()}]`;
      assert.equal((await send("/dp/push/devices", { platform: "android", token: deviceToken }, token)).status, 200);
      return deviceToken;
    };
    const queue = () => PushDelivery.create({ recipient: user._id, partnerApp: true, eventKey: crypto.randomUUID(),
      deliveryEventId: new mongoose.Types.ObjectId(), title: "Delivery", body: "Test update" });
    const first = await login();
    await register(first.token);
    const pending = await queue();
    assert.equal((await send("/dp/auth/session", undefined, first.token, "DELETE")).status, 200);
    await runPushWorkerOnce();
    assert.equal((await PushDelivery.findById(pending._id)).attempts, 1);
    assert.equal(push.mock.callCount(), 0);
    assert.equal((await send("/dp/auth/refresh", { refreshToken: first.refreshToken, device, clientType: "mobile" })).status, 401);
    assert.equal((await send("/dp/me", undefined, first.token)).status, 401);
    const second = await login();
    const currentDevice = await register(second.token);
    await t.test("repeated provider failures stop after eight attempts", async t => {
      const job = await queue();
      t.mock.timers.enable({ apis: ["Date"], now: job.nextAttemptAt.getTime() });
      const outage = t.mock.method(Expo.prototype, "sendPushNotificationsAsync", async () => {
        throw new Error("Simulated provider outage");
      });
      for (const delay of [60, 120, 240, 480, 960, 1920, 3600]) {
        await runPushWorkerOnce();
        const pending = await PushDelivery.findById(job._id);
        assert.equal(pending.status, "pending");
        assert.equal(pending.nextAttemptAt.getTime() - Date.now(), delay * 1000);
        t.mock.timers.setTime(pending.nextAttemptAt.getTime());
      }
      await runPushWorkerOnce();
      t.mock.timers.tick(2 * 3600000);
      await runPushWorkerOnce();
      assert.equal(outage.mock.callCount(), 8);
      assert.ok(await PushDelivery.exists({ _id: job._id, status: "failed", attempts: 8,
        completedAt: { $type: "date" }, lockedUntil: { $exists: false }, tickets: { $size: 0 } }));
    });
    await t.test("an interrupted final attempt cannot trigger a ninth send", async () => {
      const job = await queue();
      await PushDelivery.updateOne({ _id: job._id }, {
        $set: { status: "sending", attempts: 8, lockedUntil: new Date(Date.now() + 120000) },
      });
      await runPushWorkerOnce();
      assert.ok(await PushDelivery.exists({ _id: job._id, status: "sending", attempts: 8 }));
      await PushDelivery.updateOne({ _id: job._id }, { $set: { lockedUntil: new Date(0) } });
      await runPushWorkerOnce();
      assert.equal(push.mock.callCount(), 0);
      assert.ok(await PushDelivery.exists({ _id: job._id, status: "failed", attempts: 8,
        completedAt: { $type: "date" }, lockedUntil: { $exists: false } }));
    });
    const current = await queue();
    await PushDelivery.updateOne({ _id: current._id }, {
      $set: { status: "sending", attempts: 7, lockedUntil: new Date(0) },
    });
    await runPushWorkerOnce();
    assert.ok(await PushDelivery.exists({ _id: current._id, status: "sent", attempts: 8, tickets: { $size: 1 } }));
    const messages = push.mock.calls.flatMap(call => call.arguments[0]);
    assert.deepEqual(messages.map(m => [m.to, m.data.deliveryEventId]), [[currentDevice, String(current.deliveryEventId)]]);
    const beforeSuspension = await queue();
    await Partner.updateOne({ _id: user._id }, { status: "SUSPENDED" });
    await runPushWorkerOnce();
    assert.equal((await PushDelivery.findById(beforeSuspension._id)).attempts, 1);
    assert.equal(push.mock.callCount(), 1);
    assert.equal((await send("/dp/me", undefined, second.token)).status, 401);
    assert.equal((await send("/dp/auth/login", credentials)).status, 401);
  });
});
