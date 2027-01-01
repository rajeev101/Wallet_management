const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const mongoose = require("mongoose");
const { MongoMemoryServer } = require("mongodb-memory-server");
const jwt = require("jsonwebtoken");
const Module = require("node:module");
const emailServicePath = require.resolve("../src/services/email.service");
const emailServiceStub = new Module(emailServicePath, module);
emailServiceStub.loaded = true;
emailServiceStub.exports = {};
require.cache[emailServicePath] = emailServiceStub;
const app = require("../src/app");
const User = require("../src/models/user.model");
const { authorizeDeviceLogin, resetDevice, digest } = require("../src/services/deviceBinding.service");
const generateToken = require("../src/utils/generateToken");
const bcrypt = require("bcryptjs");
let database;
let server;
let baseUrl;
let admin;
let adminToken;

const device = (platform = "android") => ({ id: crypto.randomUUID(), credential: crypto.randomBytes(32).toString("hex"), platform, name: "QA phone", osVersion: "14", appVersion: "1.0.2" });
const payload = info => ({ clientType: "mobile", device: info });
let nextId = 10000000;
const createUser = async (accountType = "student") => User.create({
  name: "QA account", email: `${crypto.randomUUID()}@example.test`, password: await bcrypt.hash("test-password", 4), accountType,
  student_id: accountType === "student" ? `ST${nextId++}` : undefined,
  samagra_id: accountType === "customer" ? String(nextId++) : undefined,
});
const loadUser = id => User.findById(id).select("+deviceBinding +deviceResetHistory");
async function request(path, { token, method = "GET", body } = {}) {
  const response = await fetch(`${baseUrl}${path}`, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: response.status, body: await response.json() };
}
const login = (user, info) => request("/auth/login", { method: "POST", body: { email: user.email, password: "test-password", ...(info ? payload(info) : {}) } });

test.before(async () => {
  process.env.JWT_SECRET = crypto.randomBytes(32).toString("hex");
  database = await MongoMemoryServer.create();
  await mongoose.connect(database.getUri(), { dbName: "device-binding-tests" });
  await Promise.all([User.init(), require("../src/models/revokedToken.model").init(), require("../src/models/deviceAttempt.model").init()]);
  admin = await createUser("admin");
  adminToken = generateToken(admin._id, { authVersion: 0 });
  server = app.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}/api/v1`;
});
test.after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  await mongoose.disconnect();
  if (database) await database.stop();
});

for (const [role, platform] of [["student", "android"], ["student", "ios"], ["customer", "android"]]) {
  test(`${role} first ${platform} login binds device and hides credentials`, async () => {
    const user = await createUser(role);
    const info = device(platform);
    const result = await login(user, info);
    assert.equal(result.status, 200);
    const stored = await loadUser(user._id);
    assert.equal(stored.deviceBinding.id, info.id);
    assert.equal(stored.deviceBinding.credentialHash, digest(info.credential));
    assert.equal(stored.deviceLockEnabled, true);
    assert.ok(stored.deviceBinding.registeredAt);
    assert.ok(stored.deviceBinding.lastLoginAt);
    assert.equal(result.body.user.deviceBinding, undefined);
    assert.equal(jwt.verify(result.body.token, process.env.JWT_SECRET).deviceIdHash, digest(info.id));
  });
}

test("logout revokes only that session and preserves same-device re-login", async () => {
  const user = await createUser(); const info = device();
  const first = await login(user, info); const second = await login(user, info);
  assert.equal((await request("/auth/logout", { method: "DELETE", token: first.body.token })).status, 200);
  assert.equal((await request("/auth/profile", { token: first.body.token })).status, 401);
  assert.equal((await request("/auth/profile", { token: second.body.token })).status, 200);
  assert.equal((await loadUser(user._id)).deviceBinding.id, info.id);
  assert.equal((await login(user, info)).status, 200);
});

test("different device and spoofed UUID are blocked, audited and do not invalidate Device A", async () => {
  const user = await createUser(); const info = device(); const first = await login(user, info);
  for (const incoming of [device(), { ...device(), id: info.id }]) {
    const blocked = await login(user, incoming);
    assert.equal(blocked.status, 403); assert.equal(blocked.body.code, "DEVICE_ALREADY_REGISTERED"); assert.equal(blocked.body.token, undefined);
    assert.match(blocked.body.message, /couldn't verify/i);
    assert.doesNotMatch(blocked.body.message, /another device/i);
  }
  assert.equal((await loadUser(user._id)).deviceBinding.id, info.id);
  assert.equal((await request("/auth/profile", { token: first.body.token })).status, 200);
  const attempts = await request(`/admin/devices/${user._id}/attempts`, { token: adminToken });
  assert.equal(attempts.body.total, 2);
  assert.equal(JSON.stringify(attempts.body).includes("credential"), false);
});

test("Admin reset atomically revokes all old sessions, records history and locks the next device", async () => {
  const user = await createUser("customer"); const oldInfo = device();
  const first = await login(user, oldInfo); const second = await login(user, oldInfo);
  const before = await loadUser(user._id);
  const result = await request(`/admin/devices/${user._id}/reset`, { token: adminToken, method: "POST", body: { expectedVersion: before.authVersion, reason: "Customer replaced a broken phone" } });
  assert.equal(result.status, 200); assert.equal(result.body.code, "DEVICE_RESET_SUCCESS");
  const reset = await loadUser(user._id);
  assert.equal(reset.deviceBinding, null); assert.equal(reset.deviceLockEnabled, true);
  assert.equal(reset.deviceResetHistory[0].adminName, admin.name);
  assert.equal(reset.deviceResetHistory[0].previousDevice.credentialHash, undefined);
  for (const token of [first.body.token, second.body.token]) assert.equal((await request("/auth/profile", { token })).status, 401);
  const next = device("ios"); assert.equal((await login(user, next)).status, 200);
  assert.equal((await login(user, oldInfo)).body.code, "DEVICE_ALREADY_REGISTERED");
  assert.equal((await login(user, device())).status, 403);
  assert.equal((await loadUser(user._id)).deviceBinding.id, next.id);
  const history = await request(`/admin/devices/${user._id}/history`, { token: adminToken });
  assert.equal(history.body.history[0].reason, "Customer replaced a broken phone");
});

test("simultaneous first logins from different devices admit exactly one", async () => {
  const user = await createUser();
  const first = device(); const second = device();
  const results = await Promise.allSettled([authorizeDeviceLogin(await loadUser(user._id), payload(first)), authorizeDeviceLogin(await loadUser(user._id), payload(second))]);
  assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
  assert.equal(results.find(result => result.status === "rejected").reason.code, "DEVICE_ALREADY_REGISTERED");
});

test("simultaneous same-device registration succeeds consistently", async () => {
  const user = await createUser(); const info = device();
  const results = await Promise.all([authorizeDeviceLogin(await loadUser(user._id), payload(info)), authorizeDeviceLogin(await loadUser(user._id), payload(info))]);
  assert.equal(results[0].authVersion, results[1].authVersion);
  assert.equal((await loadUser(user._id)).authVersion, 1);
});

test("reset/login races preserve a single binding and invalidate any pre-reset token", async () => {
  const user = await createUser(); const info = device(); await login(user, info);
  const snapshot = await loadUser(user._id);
  const results = await Promise.allSettled([authorizeDeviceLogin(snapshot, payload(info)), resetDevice(snapshot, admin, "Concurrent device replacement test")]);
  assert.equal(results[1].status, "fulfilled");
  const stored = await loadUser(user._id);
  assert.equal(stored.deviceBinding, null);
  if (results[0].status === "fulfilled") {
    const token = generateToken(user._id, results[0].value);
    assert.equal((await request("/auth/profile", { token })).status, 401);
  } else assert.equal(results[0].reason.code, "AUTH_STATE_CHANGED");
});

test("unauthorized resets and stale Admin versions cannot modify bindings", async () => {
  const user = await createUser(); const result = await login(user, device());
  const path = `/admin/devices/${user._id}/reset`;
  const body = { reason: "Attempt unauthorized device reset", expectedVersion: 1 };
  assert.equal((await request(path, { method: "POST", body })).status, 401);
  assert.equal((await request(path, { method: "POST", body, token: result.body.token })).status, 403);
  assert.equal((await request(path, { method: "POST", body: { ...body, expectedVersion: 0 }, token: adminToken })).status, 409);
  assert.equal((await request(path, { method: "POST", body: { ...body, reason: "short" }, token: adminToken })).status, 400);
  assert.equal((await loadUser(user._id)).authVersion, 1);
});

test("legacy unbound browser users work until first mobile binding; no browser bypass after reset", async () => {
  const user = await createUser();
  await User.collection.updateOne({ _id: user._id }, { $unset: { authVersion: "", deviceBinding: "", deviceLockEnabled: "" } });
  const legacyToken = jwt.sign({ userId: user._id }, process.env.JWT_SECRET, { expiresIn: "7d" });
  assert.equal((await request("/auth/profile", { token: legacyToken })).status, 200);
  assert.equal((await login(user)).status, 200);
  await login(user, device());
  assert.equal((await request("/auth/profile", { token: legacyToken })).status, 401);
  assert.equal((await login(user)).body.code, "DEVICE_ALREADY_REGISTERED");
  await resetDevice(await loadUser(user._id), admin, "Legacy account device replacement");
  assert.equal((await login(user)).body.code, "MOBILE_DEVICE_REQUIRED");
});

test("reinstall/data-clear identity is rejected; multiple accounts may use one device", async () => {
  const info = device(); const first = await createUser(); const second = await createUser("customer");
  assert.equal((await login(first, info)).status, 200);
  assert.equal((await login(second, info)).status, 200);
  assert.equal((await login(first, device())).body.code, "DEVICE_ALREADY_REGISTERED");
});

test("invalid mobile metadata and wrong passwords never bind or issue tokens", async () => {
  const user = await createUser();
  for (const body of [ { clientType: "mobile" }, payload({ ...device(), platform: "web" }), payload({ ...device(), credential: "invalid" }) ]) {
    const result = await request("/auth/login", { method: "POST", body: { email: user.email, password: "test-password", ...body } });
    assert.equal(result.status, 400); assert.equal(result.body.token, undefined);
  }
  const invalidPassword = await request("/auth/login", { method: "POST", body: { email: user.email, password: "wrong-password", ...payload(device()) } });
  assert.equal(invalidPassword.status, 401);
  assert.equal((await loadUser(user._id)).deviceBinding, null);
});

test("expired tokens and absent refresh API cannot extend a revoked session", async () => {
  const user = await createUser();
  const expired = jwt.sign({ userId: user._id, authVersion: 0 }, process.env.JWT_SECRET, { expiresIn: -1 });
  assert.equal((await request("/auth/profile", { token: expired })).status, 401);
  const response = await fetch(`${baseUrl}/auth/refresh`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ refreshToken: expired }) });
  assert.equal(response.status, 404);
});

test("Admin list supports account/state filters, literal search, sorting and pagination without exposing hashes", async () => {
  const result = await request("/admin/devices?role=customer&status=locked&limit=1&page=1&sort=lastLoginAt&direction=desc", { token: adminToken });
  assert.equal(result.status, 200); assert.equal(result.body.devices.length, 1);
  assert.equal(result.body.devices[0].accountType, "customer"); assert.equal(result.body.devices[0].lockStatus, "locked");
  assert.equal(JSON.stringify(result.body).includes("credentialHash"), false);
  assert.equal((await request("/admin/devices?search=%5B", { token: adminToken })).status, 200);
  assert.equal((await request("/admin/devices?role=admin", { token: adminToken })).status, 400);
  assert.equal((await request("/admin/devices?page=-1", { token: adminToken })).status, 400);
  assert.equal((await request("/admin/devices/not-an-id", { token: adminToken })).status, 400);
});

test("Student cannot read Admin device details, history or blocked attempts", async () => {
  const user = await createUser(); const result = await login(user, device());
  for (const path of ["/admin/devices", `/admin/devices/${user._id}`, `/admin/devices/${user._id}/history`, `/admin/devices/${user._id}/attempts`]) {
    assert.equal((await request(path, { token: result.body.token })).status, 403);
  }
});

async function seedDueReceipts(count, now) {
  const PushDelivery = require("../src/models/pushDelivery.model");
  const user = await createUser();
  return PushDelivery.create(Array.from({ length: count }, () => ({
    eventKey: crypto.randomUUID(), recipient: user._id, transactionId: new mongoose.Types.ObjectId(),
    title: "Wallet", body: "Test update", status: "sent", attempts: 1, completedAt: now, nextAttemptAt: now,
    tickets: [{ token: `ExponentPushToken[${crypto.randomUUID()}]`, receiptId: crypto.randomUUID() }],
  })));
}

test("a sustained push receipt outage progresses past ten jobs and stops after expiry", async t => {
  const { Expo } = require("expo-server-sdk");
  const PushDelivery = require("../src/models/pushDelivery.model");
  const { runPushWorkerOnce } = require("../src/services/push.service");
  const now = new Date();
  const jobs = await seedDueReceipts(11, now);
  const ids = jobs.map(job => job.tickets[0].receiptId).sort();
  const filter = { _id: { $in: jobs.map(job => job._id) }, status: "sent", attempts: 1 };
  const interval = 15 * 60 * 1000;
  const day = 24 * 3600000;
  t.mock.timers.enable({ apis: ["Date"], now: now.getTime() });
  const send = t.mock.method(Expo.prototype, "sendPushNotificationsAsync", async () => []);
  const polls = [];
  t.mock.method(Expo.prototype, "getPushNotificationReceiptsAsync", async requested => {
    polls.push(...requested);
    throw new Error("Simulated sustained receipt outage");
  });

  for (const elapsed of [0, interval, day]) {
    t.mock.timers.setTime(now.getTime() + elapsed);
    await runPushWorkerOnce();
    assert.equal(polls.length, 10);
    await runPushWorkerOnce();
    assert.deepEqual(polls.splice(0).sort(), ids);
    assert.equal(await PushDelivery.countDocuments({
      ...filter, tickets: { $size: 1 }, nextAttemptAt: new Date(Date.now() + interval),
    }), jobs.length);
    t.mock.timers.tick(interval - 1);
    await runPushWorkerOnce();
    assert.equal(polls.length, 0);
  }
  t.mock.timers.tick(1);
  await runPushWorkerOnce();
  await runPushWorkerOnce();
  assert.equal(await PushDelivery.countDocuments({ ...filter, tickets: { $size: 0 } }), jobs.length);
  const count = polls.length;
  t.mock.timers.tick(interval);
  await runPushWorkerOnce();
  assert.equal(polls.length, count);
  assert.equal(send.mock.callCount(), 0);
});

test("Admin reset excludes stale push-device registrations without sending to Expo", async () => {
  const user = await createUser(); await login(user, device());
  const before = await loadUser(user._id);
  const PushDevice = require("../src/models/pushDevice.model");
  const PushDelivery = require("../src/models/pushDelivery.model");
  await PushDevice.create({ token: `ExponentPushToken[${crypto.randomUUID()}]`, owner: user._id, platform: "android", authVersion: before.authVersion, expiresAt: new Date(Date.now() + 3600000) });
  await resetDevice(before, admin, "Verify old device push revocation");
  const job = await PushDelivery.create({ eventKey: crypto.randomUUID(), recipient: user._id, transactionId: new mongoose.Types.ObjectId(), title: "Test transaction", body: "Generic wallet alert" });
  const { Expo } = require("expo-server-sdk");
  const originalSend = Expo.prototype.sendPushNotificationsAsync;
  let sent = false;
  Expo.prototype.sendPushNotificationsAsync = async () => { sent = true; throw new Error("Real push delivery is forbidden in tests"); };
  try {
    await require("../src/services/push.service").runPushWorkerOnce();
    assert.equal(sent, false);
    assert.equal((await PushDelivery.findById(job._id)).status, "sent");
  } finally { Expo.prototype.sendPushNotificationsAsync = originalSend; }
});

test("a shared phone receives only the new account's queued push after switching owners", async t => {
  const { Expo } = require("expo-server-sdk");
  const PushDelivery = require("../src/models/pushDelivery.model");
  const { runPushWorkerOnce } = require("../src/services/push.service");
  const send = t.mock.method(Expo.prototype, "sendPushNotificationsAsync", async messages =>
    messages.map(() => ({ status: "ok", id: crypto.randomUUID() })));
  const phone = device();
  const body = { token: `ExponentPushToken[${crypto.randomUUID()}]`, platform: phone.platform };
  const student = await createUser();
  const customer = await createUser("customer");
  const queue = recipient => PushDelivery.create({ eventKey: crypto.randomUUID(), recipient,
    transactionId: new mongoose.Types.ObjectId(), title: "Wallet", body: "Test update" });
  const first = await login(student, phone);
  assert.equal((await request("/auth/push/devices", { method: "POST", token: first.body.token, body })).status, 200);
  const pending = await queue(student._id);
  const second = await login(customer, phone);
  assert.equal((await request("/auth/push/devices", { method: "POST", token: second.body.token, body })).status, 200);
  // A delayed cleanup from the previous account must not remove the new registration.
  assert.equal((await request("/auth/push/devices", { method: "DELETE", token: first.body.token, body })).status, 200);
  await queue(customer._id);
  await runPushWorkerOnce();
  assert.equal((await PushDelivery.findById(pending._id)).status, "sent");
  const messages = send.mock.calls.flatMap(call => call.arguments[0]);
  assert.deepEqual(messages.map(message => [message.to, message.data.recipientId]), [[body.token, String(customer._id)]]);
});

test("buyer pushes omit queued transaction and delivery details even for pre-existing jobs", async t => {
  for (const key of ["DP_NOTIFY", "DP_ASSIGNMENT"]) {
    const previous = process.env[key];
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
    process.env[key] = "true";
  }
  const { Expo } = require("expo-server-sdk");
  const PushDevice = require("../src/models/pushDevice.model");
  const PushDelivery = require("../src/models/pushDelivery.model");
  const { runPushWorkerOnce } = require("../src/services/push.service");
  const send = t.mock.method(Expo.prototype, "sendPushNotificationsAsync", async messages =>
    messages.map(() => ({ status: "ok", id: crypto.randomUUID() })));
  for (const [role, field] of [["student", "transactionId"], ["customer", "deliveryEventId"]]) {
    const user = await createUser(role);
    const token = `ExponentPushToken[${crypto.randomUUID()}]`;
    await PushDevice.create({ owner: user._id, token, platform: "android", expiresAt: new Date(Date.now() + 3600000) });
    await PushDelivery.create({ eventKey: crypto.randomUUID(), recipient: user._id,
      [field]: new mongoose.Types.ObjectId(), title: "Private update", body: "Private details" });
    await runPushWorkerOnce();
    const messages = send.mock.calls.flatMap(call => call.arguments[0]).filter(message => message.to === token);
    assert.equal(messages.length, 1);
    assert.equal(messages[0].title, "MA-PA Wallet");
    assert.equal(messages[0].body, "Open the app to check your notifications.");
    assert.deepEqual(messages[0].data, { screen: "Notifications", recipientId: String(user._id) });
  }
});

test("a push worker recovering an interrupted send skips the persisted accepted ticket", async t => {
  const { Expo } = require("expo-server-sdk");
  const PushDevice = require("../src/models/pushDevice.model");
  const PushDelivery = require("../src/models/pushDelivery.model");
  const { runPushWorkerOnce } = require("../src/services/push.service");
  const [job] = await seedDueReceipts(1, new Date());
  const accepted = job.tickets[0];
  const remaining = `ExponentPushToken[${crypto.randomUUID()}]`;
  await PushDevice.create([accepted.token, remaining].map(token => ({
    owner: job.recipient, token, platform: "android", expiresAt: new Date(Date.now() + 3600000),
  })));
  await PushDelivery.updateOne({ _id: job._id }, {
    $set: { status: "sending", lockedUntil: new Date(0) }, $unset: { completedAt: 1 },
  });
  const receipt = crypto.randomUUID();
  const send = t.mock.method(Expo.prototype, "sendPushNotificationsAsync", async () => [{ status: "ok", id: receipt }]);
  const check = t.mock.method(Expo.prototype, "getPushNotificationReceiptsAsync", async ids =>
    Object.fromEntries(ids.map(id => [id, { status: "ok" }])));
  await runPushWorkerOnce();
  assert.deepEqual(send.mock.calls[0].arguments[0].map(message => message.to), [remaining]);
  assert.ok(await PushDelivery.exists({ _id: job._id, status: "sent", attempts: 2, lockedUntil: { $exists: false } }));
  await PushDelivery.updateOne({ _id: job._id }, { nextAttemptAt: new Date(0) });
  await runPushWorkerOnce();
  assert.deepEqual(check.mock.calls[0].arguments[0], [accepted.receiptId, receipt]);
  assert.ok(await PushDelivery.exists({ _id: job._id, tickets: { $size: 0 } }));
  assert.equal(send.mock.callCount(), 1);
});

for (const outcome of ["sent", "failed"]) {
  test(`partial push retries only the rejected device and resolves receipts when ${outcome}`, async t => {
    const { Expo } = require("expo-server-sdk");
    const PushDevice = require("../src/models/pushDevice.model");
    const PushDelivery = require("../src/models/pushDelivery.model");
    const { runPushWorkerOnce } = require("../src/services/push.service");
    const user = await createUser();
    const tokens = [0, 1].map(() => `ExponentPushToken[${crypto.randomUUID()}]`);
    await PushDevice.create(tokens.map(token => ({
      owner: user._id, token, platform: "android", expiresAt: new Date(Date.now() + 3600000),
    })));
    const job = await PushDelivery.create({ eventKey: crypto.randomUUID(), recipient: user._id,
      transactionId: new mongoose.Types.ObjectId(), title: "Wallet", body: "Test update" });
    const receipts = tokens.map(() => crypto.randomUUID());
    const batches = [];
    t.mock.method(Expo.prototype, "sendPushNotificationsAsync", async messages => {
      batches.push(messages.map(message => message.to));
      return messages.map(({ to }) => {
        if (to === tokens[1] && (batches.length === 1 || outcome === "failed")) {
          return { status: "error", details: { error: "MessageRateExceeded" } };
        }
        return { status: "ok", id: receipts[tokens.indexOf(to)] };
      });
    });
    const check = t.mock.method(Expo.prototype, "getPushNotificationReceiptsAsync", async ids =>
      Object.fromEntries(ids.map(id => [id, { status: "ok" }])));
    async function runDue() {
      await PushDelivery.updateOne({ _id: job._id }, { nextAttemptAt: new Date(0) });
      await runPushWorkerOnce();
      return PushDelivery.findById(job._id);
    }

    const pending = await runDue();
    assert.deepEqual([...batches[0]].sort(), [...tokens].sort());
    assert.equal(pending.status, "pending");
    assert.deepEqual(pending.tickets.map(ticket => [ticket.token, ticket.receiptId]), [[tokens[0], receipts[0]]]);
    const attempts = outcome === "sent" ? 2 : 8;
    let result = pending;
    for (let i = 1; i < attempts; i++) result = await runDue();
    assert.equal(result.status, outcome);
    assert.equal(result.attempts, attempts);
    assert.equal(check.mock.callCount(), 0);
    const resolved = await runDue();
    await runPushWorkerOnce();
    assert.equal(resolved.status, outcome);
    assert.equal(resolved.tickets.length, 0);
    assert.deepEqual(check.mock.calls.map(call => call.arguments[0]), [outcome === "sent" ? receipts : [receipts[0]]]);
    assert.deepEqual(batches.slice(1), Array(attempts - 1).fill([tokens[1]]));
  });
}

test("DeviceNotRegistered tickets and receipts remove only invalid devices still owned by the recipient", async t => {
  const { Expo } = require("expo-server-sdk");
  const PushDevice = require("../src/models/pushDevice.model");
  const PushDelivery = require("../src/models/pushDelivery.model");
  const { runPushWorkerOnce } = require("../src/services/push.service");
  const user = await createUser();
  const customer = await createUser("customer");
  const tokens = Array.from({ length: 4 }, () => `ExponentPushToken[${crypto.randomUUID()}]`);
  const [immediate, delayed, transferred, healthy] = tokens;
  await PushDevice.create(tokens.map(token => ({
    owner: user._id, token, platform: "android", expiresAt: new Date(Date.now() + 3600000),
  })));
  const queue = () => PushDelivery.create({ eventKey: crypto.randomUUID(), recipient: user._id,
    transactionId: new mongoose.Types.ObjectId(), title: "Wallet", body: "Test update" });
  const invalid = { status: "error", details: { error: "DeviceNotRegistered" } };
  const ids = new Map(tokens.map(token => [token, crypto.randomUUID()]));
  const send = t.mock.method(Expo.prototype, "sendPushNotificationsAsync", async messages =>
    messages.map(({ to }) => to === immediate ? invalid : { status: "ok", id: ids.get(to) }));
  const check = t.mock.method(Expo.prototype, "getPushNotificationReceiptsAsync", async requested =>
    Object.fromEntries(requested.map(id => [id, id === ids.get(healthy) ? { status: "ok" } : invalid])));

  const job = await queue();
  await runPushWorkerOnce();
  assert.deepEqual(send.mock.calls[0].arguments[0].map(message => message.to).sort(), [...tokens].sort());
  assert.deepEqual((await PushDevice.distinct("token", { owner: user._id })).sort(), [delayed, transferred, healthy].sort());
  assert.ok(await PushDelivery.exists({ _id: job._id, status: "sent", attempts: 1, tickets: { $size: 3 } }));
  assert.equal(check.mock.callCount(), 0);

  await PushDevice.updateOne({ token: transferred }, { owner: customer._id });
  await PushDelivery.updateOne({ _id: job._id }, { nextAttemptAt: new Date(0) });
  await runPushWorkerOnce();
  assert.equal(check.mock.callCount(), 1);
  assert.deepEqual([...check.mock.calls[0].arguments[0]].sort(), [delayed, transferred, healthy].map(token => ids.get(token)).sort());
  assert.equal(await PushDevice.exists({ token: delayed }), null);
  assert.ok(await PushDevice.exists({ token: transferred, owner: customer._id }));
  assert.ok(await PushDelivery.exists({ _id: job._id, attempts: 1, tickets: { $size: 0 } }));
  assert.equal(send.mock.callCount(), 1);

  await queue();
  await runPushWorkerOnce();
  assert.equal(send.mock.callCount(), 2);
  assert.deepEqual(send.mock.calls[1].arguments[0].map(message => message.to), [healthy]);
});

test("a delayed push receipt does not resend an accepted notification", async t => {
  const { Expo } = require("expo-server-sdk");
  const PushDevice = require("../src/models/pushDevice.model");
  const PushDelivery = require("../src/models/pushDelivery.model");
  const { runPushWorkerOnce } = require("../src/services/push.service");
  const user = await createUser();
  const token = `ExponentPushToken[${crypto.randomUUID()}]`;
  await PushDevice.create({ owner: user._id, token, platform: "android", expiresAt: new Date(Date.now() + 3600000) });
  const job = await PushDelivery.create({ eventKey: crypto.randomUUID(), recipient: user._id,
    transactionId: new mongoose.Types.ObjectId(), title: "Wallet", body: "Test update" });
  const receipt = crypto.randomUUID();
  const send = t.mock.method(Expo.prototype, "sendPushNotificationsAsync", async () => [{ status: "ok", id: receipt }]);
  const check = t.mock.method(Expo.prototype, "getPushNotificationReceiptsAsync", async () => ({}));
  await runPushWorkerOnce();
  assert.equal(send.mock.calls[0].arguments[0][0].to, token);
  await PushDelivery.updateOne({ _id: job._id }, { nextAttemptAt: new Date(0) });
  await runPushWorkerOnce();
  assert.equal((await PushDelivery.findById(job._id)).tickets[0].receiptId, receipt);
  check.mock.mockImplementation(async () => ({ [receipt]: { status: "ok" } }));
  await PushDelivery.updateOne({ _id: job._id }, { nextAttemptAt: new Date(0) });
  await runPushWorkerOnce();
  assert.equal(check.mock.callCount(), 2);
  assert.equal(send.mock.callCount(), 1);
  assert.equal((await PushDelivery.findById(job._id)).tickets.length, 0);
});

test("a push receipt lookup failure does not block other jobs or resend accepted notifications", async t => {
  const { Expo } = require("expo-server-sdk");
  const PushDelivery = require("../src/models/pushDelivery.model");
  const { runPushWorkerOnce } = require("../src/services/push.service");
  const now = new Date();
  const interval = 15 * 60 * 1000;
  const jobs = await seedDueReceipts(2, now);
  const ids = jobs.map(job => job.tickets[0].receiptId);
  t.mock.timers.enable({ apis: ["Date"], now: now.getTime() });
  const send = t.mock.method(Expo.prototype, "sendPushNotificationsAsync", async () => []);
  const lookups = [];
  t.mock.method(Expo.prototype, "getPushNotificationReceiptsAsync", async ([id]) => {
    if (!ids.includes(id)) return {};
    lookups.push(id);
    if (lookups.length === 1) throw new Error("Simulated receipt outage");
    return { [id]: { status: "ok" } };
  });

  await runPushWorkerOnce();
  assert.deepEqual([...lookups].sort(), [...ids].sort());
  const [retry, resolved] = lookups.map(id => jobs[ids.indexOf(id)]._id);
  assert.ok(await PushDelivery.exists({ _id: resolved, tickets: { $size: 0 } }));
  const pending = await PushDelivery.findById(retry);
  assert.equal(pending.tickets[0].receiptId, lookups[0]);
  assert.equal(pending.nextAttemptAt.getTime(), now.getTime() + interval);
  t.mock.timers.tick(interval - 1);
  await runPushWorkerOnce();
  assert.equal(lookups.length, 2);
  t.mock.timers.tick(1);
  await runPushWorkerOnce();
  assert.deepEqual(lookups.slice(2), [lookups[0]]);
  assert.ok(await PushDelivery.exists({ _id: retry, status: "sent", attempts: 1, tickets: { $size: 0 } }));
  assert.equal(send.mock.callCount(), 0);
});

test("unresolved push receipt polls every 15 minutes and expires after 24 hours without resending", async t => {
  const { Expo } = require("expo-server-sdk");
  const PushDevice = require("../src/models/pushDevice.model");
  const PushDelivery = require("../src/models/pushDelivery.model");
  const { runPushWorkerOnce } = require("../src/services/push.service");
  const user = await createUser();
  const token = `ExponentPushToken[${crypto.randomUUID()}]`;
  await PushDevice.create({ owner: user._id, token, platform: "android", expiresAt: new Date(Date.now() + 48 * 3600000) });
  const job = await PushDelivery.create({ eventKey: crypto.randomUUID(), recipient: user._id,
    transactionId: new mongoose.Types.ObjectId(), title: "Wallet", body: "Test update" });
  const receipt = crypto.randomUUID();
  const send = t.mock.method(Expo.prototype, "sendPushNotificationsAsync", async () => [{ status: "ok", id: receipt }]);
  const polls = [];
  const start = job.nextAttemptAt.getTime();
  t.mock.timers.enable({ apis: ["Date"], now: start });
  t.mock.method(Expo.prototype, "getPushNotificationReceiptsAsync", async ids => {
    if (ids.includes(receipt)) polls.push(Date.now() - start);
    return {};
  });
  await runPushWorkerOnce();
  const interval = 15 * 60 * 1000;
  const day = 24 * 3600000;
  for (const due of [interval, 2 * interval]) {
    t.mock.timers.setTime(start + due - 1);
    await runPushWorkerOnce();
    t.mock.timers.tick(1);
    await runPushWorkerOnce();
  }
  assert.deepEqual(polls, [interval, 2 * interval]);
  t.mock.timers.setTime(start + day);
  await runPushWorkerOnce();
  assert.equal(polls.at(-1), day);
  assert.equal((await PushDelivery.findById(job._id)).tickets[0].receiptId, receipt);
  t.mock.timers.tick(interval);
  await runPushWorkerOnce();
  assert.ok(await PushDelivery.exists({ _id: job._id, status: "sent", attempts: 1, tickets: { $size: 0 } }));
  const count = polls.length;
  t.mock.timers.tick(interval);
  await runPushWorkerOnce();
  assert.equal(polls.length, count);
  assert.equal(send.mock.callCount(), 1);
});

test("reading a delivery twice preserves other unread messages and other recipients' inboxes", async () => {
  const Notification = require("../src/models/notification.model");
  const student = await createUser();
  const customer = await createUser("customer");
  const { body: { token } } = await login(student, device());
  const [accepted, delivered, other] = await Notification.create([
    { recipient: student._id, type: "delivery", text: "Accepted", eventKey: crypto.randomUUID() },
    { recipient: student._id, type: "delivery", text: "Delivered", eventKey: crypto.randomUUID() },
    { recipient: customer._id, type: "delivery", text: "Customer order", eventKey: crypto.randomUUID() },
  ]);
  const inbox = () => request("/auth/notifications", { token });
  assert.equal((await inbox()).body.unreadCount, 2);
  for (let n = 0; n < 2; n++) {
    const result = await request("/auth/notifications/read", {
      method: "PUT", token, body: { ids: [accepted._id, other._id] },
    });
    assert.equal(result.status, 200);
    assert.equal(result.body.unreadCount, 1);
  }
  const rows = (await inbox()).body.notifications;
  assert.deepEqual(rows.filter(row => !row.isRead).map(row => row._id), [String(delivered._id)]);
  assert.equal((await Notification.findById(other._id)).isRead, false);
});

test("login throttles repeated invalid credentials without issuing a token", async () => {
  let last;
  for (let attempt = 0; attempt < 35; attempt += 1) {
    last = await request("/auth/login", { method: "POST", body: { email: "missing@example.test", password: "invalid-password" } });
    if (last.status === 429) break;
  }
  assert.equal(last.status, 429); assert.equal(last.body.code, "LOGIN_RATE_LIMITED"); assert.equal(last.body.token, undefined);
});